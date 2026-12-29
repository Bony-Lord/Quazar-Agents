import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { directChatClient } from "./directChatClient.ts";
import { compactMessages, createChatCompletion, directChatError } from "./directChat.ts";

it("reports SAMP account dollars and per-model requests on success without exposing the key", async () => {
  const reports: unknown[] = [];
  const fetch = async () =>
    Response.json(
      { choices: [{ message: { content: "ok" } }] },
      {
        headers: {
          "x-seen-limit-usd": "2.50",
          "X-Seen-Remaining-Usd": "0.625",
          "x-ratelimit-limit-requests": "60",
          "x-ratelimit-remaining-requests": "55",
          "x-ratelimit-reset-requests": "12.5s",
          "x-secret": "private-value",
        },
      },
    );
  const complete = createChatCompletion({
    service: "samp",
    key: "private-value",
    fetch,
    onUsage: (report) => {
      reports.push(report);
    },
  });
  expect(
    await complete({ model: "grok-chat-fast", messages: [{ role: "user", content: "ping" }] }),
  ).toBe("ok");
  expect(reports).toEqual([
    expect.objectContaining({
      windows: expect.arrayContaining([
        expect.objectContaining({
          usedPercent: 75,
          apiQuota: { unit: "usd", limit: 2.5, remaining: 0.625, budgetScope: "account" },
        }),
        expect.objectContaining({
          modelIds: ["grok-chat-fast"],
          apiQuota: { unit: "requests", limit: 60, remaining: 55 },
        }),
      ]),
    }),
  ]);
  expect(JSON.stringify(reports)).not.toContain("private-value");
});

it("propagates a model token reset on HTTP 429 without resending the request", async () => {
  let calls = 0;
  const reports: unknown[] = [];
  const complete = createChatCompletion({
    service: "openai",
    key: "test",
    fetch: async () => {
      calls++;
      return Response.json(
        { error: {} },
        {
          status: 429,
          headers: {
            "x-ratelimit-limit-tokens": "5000",
            "x-ratelimit-remaining-tokens": "0",
            "x-ratelimit-reset-tokens": "1m2.5s",
          },
        },
      );
    },
    onUsage: (report) => {
      reports.push(report);
    },
  });
  const failure = await complete({
    model: "test-model",
    messages: [{ role: "user", content: "ping" }],
  }).catch(directChatError);
  expect(failure).toMatchObject({
    data: { resetAt: expect.stringMatching(/Z$/), modelLimit: true },
  });
  expect(reports).toMatchObject([{ windows: [{ usedPercent: 100, modelIds: ["test-model"] }] }]);
  expect(calls).toBe(1);
});

it.effect(
  "uses MT's session runtime, selects a free model, and sends no host credentials or tool metadata",
  () =>
    Effect.gen(function* () {
      const body: string[] = [];
      const reports: unknown[] = [];
      const layer = AcpSessionRuntime.layer({
        cwd: ".",
        clientInfo: { name: "mt-test", version: "1" },
        spawn: { command: "mt-must-not-run-this-executable", args: [] },
        inProcessClient: directChatClient({
          models: ["kilo-auto/free", "x/y:free"],
          api: { service: "kilo" },
          onUsage: (report) => {
            reports.push(report);
          },
          fetch: async (url, init) => {
            expect(url).toBe("https://ai-gateway.kilo.ai/api/v1/chat/completions");
            expect(init.headers).toEqual({ "Content-Type": "application/json" });
            body.push(String(init.body));
            return Response.json(
              { choices: [{ message: { content: "reply" } }] },
              {
                headers: { "x-ratelimit-limit": "100", "x-ratelimit-remaining": "99" },
              },
            );
          },
        }),
      });
      yield* Effect.gen(function* () {
        const runtime = yield* AcpSessionRuntime.AcpSessionRuntime;
        yield* runtime.start();
        yield* runtime.setSessionModel("x/y:free");
        const result = yield* runtime.prompt({ prompt: [{ type: "text", text: "hello" }] });
        expect(result.stopReason).toBe("end_turn");
      }).pipe(Effect.provide(layer));
      expect(body.map((s) => JSON.parse(s))).toEqual([
        { model: "x/y:free", messages: [{ role: "user", content: "hello" }], stream: false },
      ]);
      expect(reports).toMatchObject([
        {
          windows: [
            {
              modelIds: ["x/y:free"],
              apiQuota: { unit: "requests", limit: 100, remaining: 99 },
            },
          ],
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
);

it("retains complete pairs within budget and does not send local history with a full portable copy", () => {
  const prior = [
    { role: "user", content: "one" },
    { role: "assistant", content: "two" },
    { role: "user", content: "3" },
    { role: "assistant", content: "4" },
  ] as const;
  expect(compactMessages(prior, "hello", 7)).toEqual([
    ...prior.slice(2),
    { role: "user", content: "hello" },
  ]);
  expect(compactMessages(prior, "Context handoff (full_thread_summary): body")).toHaveLength(1);
  expect(compactMessages(prior, "untruncated", 1)).toEqual([
    { role: "user", content: "untruncated" },
  ]);
});
