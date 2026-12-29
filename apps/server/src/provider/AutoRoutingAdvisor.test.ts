import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import {
  adviseAutoRouting,
  advisorPlan,
  cachedRoutingAdvice,
  compactAdvisorText,
} from "./AutoRoutingAdvisor.ts";

const gateway = ProviderInstanceId.make("omniroute-free");
const codex = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("00000000-0000-4000-8000-000000000042");
const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
const online = {
  ...DEFAULT_SERVER_SETTINGS,
  autoRoutingAdvisor: "online" as const,
  providerInstances: {
    [gateway]: {
      driver: ProviderDriverKind.make("acpRegistry"),
      enabled: true,
      accountTier: "free" as const,
      routingRole: "assistant" as const,
    },
    [codex]: {
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      accountTier: "subscription" as const,
    },
  },
};
const advisor: ServerProvider = {
  instanceId: gateway,
  driver: ProviderDriverKind.make("acpRegistry"),
  enabled: true,
  installed: true,
  status: "ready",
  version: null,
  auth: { status: "authenticated" },
  checkedAt: "2026-11-17T00:00:00Z",
  models: [model("omniroute/cfp/new-chat-free")],
  skills: [],
  slashCommands: [],
};
const input = {
  requested: { instanceId: codex, model: "qagents-auto" },
  text: "Найди причину падения сборки сервера в проекте и исправь регрессию. Прогони тесты.",
  settings: online,
  projectId,
  now: Date.parse(advisor.checkedAt),
  providers: [
    advisor,
    {
      ...advisor,
      driver: ProviderDriverKind.make("codex"),
      instanceId: codex,
      models: [model("gpt-6-astra"), model("gpt-6-luna")],
    },
  ],
};

it("defaults to offline and never forwards access secrets or a forbidden project", () => {
  for (const settings of [
    { ...DEFAULT_SERVER_SETTINGS, providerInstances: online.providerInstances },
    { ...online, autoRoutingAdvisor: "offline" as const },
    {
      ...online,
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [gateway]: { enabled: false } } },
      },
    },
  ]) {
    expect(advisorPlan({ ...input, settings })).toBeUndefined();
  }
  expect(
    advisorPlan({ ...input, text: input.text + " Authorization: Bearer abcdef-test-secret" }),
  ).toBeUndefined();
  expect(advisorPlan({ ...input, text: "1 + 1" })).toBeUndefined();
});

it("uses the actual free catalog and only discloses eligible choices without login identifiers", () => {
  const plan = advisorPlan(input);
  expect(plan?.model).toBe("cfp/new-chat-free");
  expect(plan?.choices.map((choice) => choice.model).sort()).toEqual(["gpt-6-astra", "gpt-6-luna"]);
  expect(plan?.choices.every((choice) => !choice.id.includes("codex"))).toBe(true);
  expect(advisorPlan({ ...input, excludedModels: ["gpt-6-astra", "gpt-6-luna"] })).toBeUndefined();
  expect(
    advisorPlan({
      ...input,
      providers: [
        {
          ...advisor,
          usageLimits: { checkedAt: advisor.checkedAt, windows: [], zeroSpendCap: true },
        },
        input.providers[1]!,
      ],
    }),
  ).toBeUndefined();
});

function directRequest() {
  const id = ProviderInstanceId.make("qagents-free-kilo");
  const direct = { ...advisor, instanceId: id, models: [model("kilo-auto/free")] };
  const settings = {
    ...online,
    autoRoutingAdvisor: "online-free" as const,
    providerInstances: {
      [id]: {
        ...online.providerInstances[gateway]!,
        driver: direct.driver,
        accountTier: "free" as const,
        config: { directChat: { service: "kilo", baseUrl: "https://ai-gateway.kilo.ai/api/v1" } },
      },
      [codex]: online.providerInstances[codex]!,
    },
  };
  const request = {
    ...input,
    settings,
    providers: [direct, input.providers[1]!],
    text: "Fix the failing tests " + "x".repeat(900),
  };
  return request;
}

it("uses the explicitly selected free advisor without OmniRoute and sends only bounded anonymous candidates", () => {
  const request = directRequest();
  const direct = request.providers[0]!;
  const plan = advisorPlan(request);
  expect(plan?.model).toBe("kilo-auto/free");
  const fast = model("nvidia/nemotron-3.5-lightning:free");
  const withFastModel = (candidate: typeof fast) =>
    advisorPlan({
      ...request,
      providers: [{ ...direct, models: [...direct.models, candidate] }, request.providers[1]!],
    })?.model;
  expect(withFastModel(fast)).toBe(fast.slug);
  expect(withFastModel(model("nvidia/nemotron-3.5-lightning"))).toBe("kilo-auto/free");
  const data = compactAdvisorText(plan!.task, plan!.choices, plan!.quality);
  expect(data.task).toBe("code");
  expect(JSON.stringify(data)).not.toContain("failing tests");
  expect(data.models.length).toBeLessThanOrEqual(5);
  expect(JSON.stringify(data)).not.toContain("instanceId");
  expect(advisorPlan({ ...request, text: "test api_key=test-value" })).toBeUndefined();
  expect(advisorPlan({ ...request, providers: [advisor, input.providers[1]!] })).toBeUndefined();
  expect(
    advisorPlan({
      ...request,
      providers: [{ ...direct, models: [model("paid-model")] }, input.providers[1]!],
    }),
  ).toBeUndefined();
});

it("avoids a second network request for a single option, repeated logins or a private task", () => {
  const only = { ...input.providers[1]!, models: [model("gpt-6-astra")] };
  const backup = { ...only, instanceId: ProviderInstanceId.make("backup") };
  expect(advisorPlan({ ...input, providers: [advisor, only] })).toBeUndefined();
  expect(advisorPlan({ ...input, providers: [advisor, only, backup] })).toBeUndefined();
  for (const text of [
    'Debug {"access_token": "private-value"} and explain',
    "Review C:\\Users\\local\\project\\secret.env",
    "Fix /home/dev/acme/src/index.ts",
    "Переведи: пароль от аккаунта — private-value",
    "Review contact@example.org and summarize",
    "Explain this trace: https://example.org/a?auth=private-value",
    "Переведи слово hello",
  ])
    expect(advisorPlan({ ...input, text })).toBeUndefined();
});

it("respects the advisor account's own predicted headroom and reset", () => {
  const held = {
    scope: "account",
    cycles: 2,
    successes: 12,
    tokens: 400,
    tokenSamples: 3,
    lastAt: input.now - 3000,
    inFlight: 1,
    requestsPerCycle: 6,
    remaining: 0,
    recoveryMs: 600000,
    retryAt: input.now + 50000,
    basis: "requests" as const,
  };
  const request = {
    ...input,
    providers: [
      { ...advisor, usageHistory: { forecasts: [held], performance: [] } },
      input.providers[1]!,
    ],
  };
  expect(advisorPlan(request)).toBeUndefined();
  expect(advisorPlan({ ...request, now: input.now + 51000 })).toBeDefined();
});

it.effect(
  "uses anonymous online advice without sharing user text, model aliases or sending duplicate queries",
  () =>
    Effect.gen(function* () {
      const base = directRequest();
      const privateAlias = "internal-team-alias";
      const request = {
        ...base,
        providers: [
          base.providers[0]!,
          {
            ...base.providers[1]!,
            models: [model(privateAlias), model("gpt-6-astra"), model("gpt-6-luna")],
          },
        ],
        text: "Fix the failing tests for a confidential Acme prototype",
        messageId: "routing-original",
      };
      const choice = advisorPlan(request)!.selections[0]!;
      const calls: Request[] = [];
      const send = (current: typeof request) =>
        adviseAutoRouting(current).pipe(
          Effect.provideService(FetchHttpClient.Fetch, async (url, init) => {
            calls.push(new Request(url, init));
            return Response.json({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      task: "computer",
                      complexity: "complex",
                      preferredModel: "m0",
                      reason: "untrusted",
                      parallelTasks: ["never trust"],
                    }),
                  },
                },
              ],
            });
          }),
        );
      const result = yield* send(request);
      expect(result?.preferredSelection).toEqual(choice);
      expect(result?.task).toBe("code");
      expect(result?.reason).not.toContain("untrusted");
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe("https://ai-gateway.kilo.ai/api/v1/chat/completions");
      expect(calls[0]!.headers.get("authorization")).toBeNull();
      expect(calls[0]!.redirect).toBe("error");
      expect(calls[0]!.credentials).toBe("omit");
      const body = yield* Effect.promise(() => calls[0]!.text());
      expect(JSON.parse(body)).toMatchObject({
        max_tokens: 96,
        reasoning: { effort: "none" },
      });
      for (const value of [
        "Acme",
        privateAlias,
        "confidential",
        "qagents-free-kilo",
        projectId,
        request.messageId,
      ])
        expect(body).not.toContain(value);
      expect(body.length).toBeLessThan(990);
      expect(cachedRoutingAdvice(request.messageId)).toBeUndefined();
      const second = yield* send({
        ...request,
        text: "Fix the failing tests for a different product",
        messageId: "routing-next",
      });
      expect(second?.preferredSelection).toEqual(choice);
      expect(calls).toHaveLength(1);
      const paused = yield* send({
        ...request,
        providers: [request.providers[0]!, { ...request.providers[1]!, enabled: false }],
      });
      expect(paused).toBeUndefined();
      expect(calls).toHaveLength(1);
      yield* send({ ...request, now: request.now + 600_000 });
      expect(calls).toHaveLength(2);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "returns to the local choice on an unlisted answer, service failure or rate limit and respects Retry-After",
  () =>
    Effect.gen(function* () {
      const request = {
        ...directRequest(),
        text: "Prove an architecture invariant and explain the consequences",
        messageId: "test-retry",
      };
      let calls = 0;
      const run = (delta: number) =>
        adviseAutoRouting({ ...request, now: request.now + delta }).pipe(
          Effect.provideService(FetchHttpClient.Fetch, async () => {
            calls++;
            if (calls === 1)
              return Response.json({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        task: "reasoning",
                        complexity: "complex",
                        preferredModel: "external-paid",
                        reason: "x",
                        parallelTasks: [],
                      }),
                    },
                  },
                ],
              });
            if (calls === 2) return new Response("unavailable", { status: 503 });
            if (calls === 3)
              return new Response("rate limited", {
                status: 429,
                headers: { "retry-after": "720" },
              });
            return Response.json({ choices: [{ message: { content: " m0\n" } }] });
          }),
        );
      expect(yield* run(0)).toBeUndefined();
      expect(yield* run(120_000)).toBeUndefined();
      expect(yield* run(121_000)).toBeUndefined();
      expect(calls).toBe(2);
      expect(yield* run(240_000)).toBeUndefined();
      expect(yield* run(600_000)).toBeUndefined();
      expect(calls).toBe(3);
      expect((yield* run(961_000))?.preferredSelection).toBeDefined();
      expect(calls).toBe(4);
    }).pipe(Effect.provide(NodeServices.layer)),
);
