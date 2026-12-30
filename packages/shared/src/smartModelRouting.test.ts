import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import {
  summarizeProviderUsage,
  quotaBoundary,
  quotaForRoute,
  rankSmartModels,
  routePerformance,
  routingTask,
  routingTaskText,
  selectSmartModel,
} from "./smartModelRouting.ts";
import { autoRouteFailureReason, canRecoverProviderFailure } from "./orchestrationV2ThreadError.ts";

it("distinguishes sharing, quota and transient transport failures", () => {
  const failure = { message: "failed", retryable: null };
  expect(
    autoRouteFailureReason({
      ...failure,
      class: "transport_error",
      code: "httpConnectionFailed",
      message:
        "unexpected status 403 Forbidden: The ChatGPT user is not eligible for subscription sharing.",
    }),
  ).toBe("sharing_forbidden");
  expect(
    autoRouteFailureReason({
      ...failure,
      class: "transport_error",
      code: "responseStreamDisconnected",
      message: "The model is at capacity. Please try a different model.",
    }),
  ).toBe("model_capacity");
  expect(
    autoRouteFailureReason({
      ...failure,
      class: "provider_error",
      code: "subscription_sharing_unsupported_capability",
    }),
  ).toBe("sharing_forbidden");
  expect(
    autoRouteFailureReason({
      ...failure,
      class: "usage_limit",
      code: "subscription_sharing_usage_limit_exceeded",
    }),
  ).toBe("usage_limit");
  expect(autoRouteFailureReason({ ...failure, class: "usage_limit", code: "free_limit" })).toBe(
    "free_limit",
  );
  expect(
    autoRouteFailureReason({ ...failure, class: "provider_error", code: "provider.free_limit" }),
  ).toBe("free_limit");
  expect(autoRouteFailureReason({ ...failure, class: "provider_error", code: "rate_limit" })).toBe(
    "usage_limit",
  );
  expect(autoRouteFailureReason({ ...failure, class: "transport_error", code: "eof" })).toBe(
    "transient_eof",
  );
  expect(
    autoRouteFailureReason({ ...failure, class: "transport_error", code: null, message: "EOF" }),
  ).toBe("transient_eof");
});

const provider = (id: string, driver: string, models: string[]): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  version: null,
  auth: { status: "authenticated", type: driver === "codex" ? "chatgpt" : "api" },
  checkedAt: "2026-11-17T00:00:00Z",
  models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
  slashCommands: [],
  skills: [],
});
const providers = [
  provider("free", "opencode", ["ovh-free/gpt-oss-20b", "ovh-free/gpt-oss-120b"]),
  provider("codex", "codex", ["gpt-6-astra", "gpt-6.1-sol"]),
  provider("paid", "opencode", ["paid/gpt-6-astra"]),
];
const input = {
  requested: { instanceId: ProviderInstanceId.make("codex"), model: "mt-auto" },
  providers,
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      free: {
        driver: ProviderDriverKind.make("opencode"),
        enabled: true,
        accountTier: "free" as const,
      },
      codex: {
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        accountTier: "subscription" as const,
      },
      paid: {
        driver: ProviderDriverKind.make("opencode"),
        enabled: true,
        accountTier: "paid-api" as const,
      },
    },
  },
  projectId: ProjectId.make("project"),
  text: "Переведи слово hello",
  now: Date.parse("2026-11-17T00:00:00Z"),
};

it("routes bounded text helpers to the signed-in web ChatGPT only for suitable briefs", () => {
  const web = provider("web-ai", "acpRegistry", ["gemini", "chatgpt"]);
  const request = {
    ...input,
    settings: {
      ...input.settings,
      providerInstances: {
        ...input.settings.providerInstances,
        "web-ai": {
          driver: web.driver,
          routingRole: "assistant" as const,
          accountTier: "unknown" as const,
          enabled: true,
        },
      },
    },
    providers: [...providers, web],
    helper: { role: "review" as const, worktree: false },
    text: "Предложи три контрпримера к тезису о стабильности цены. Ответь текстом.",
  };
  expect(selectSmartModel(request)?.selection.model).toBe("chatgpt");
  expect(
    selectSmartModel({
      ...request,
      excludedSelections: [{ instanceId: web.instanceId, model: "chatgpt" }],
    })?.selection.model,
  ).not.toBe("chatgpt");
  for (const change of [
    { helper: undefined },
    { helper: { role: "implementation", worktree: false } },
    { helper: { role: "research", worktree: true } },
    { providers: [{ ...web, auth: { status: "unauthenticated" as const } }] },
    { text: "Напиши тесты в файле src/index.ts и запусти их" },
    { text: "Переведи: password=example" },
    { text: "Review changes to the repo and verify against local files" },
    { text: "Переведи файл из C:\\Users\\local\\docs" },
    { text: "Сделай обзор сайта", images: true },
  ]) {
    expect(selectSmartModel({ ...request, ...change })?.selection.instanceId).not.toBe("web-ai");
  }
});

it("respects unexpired long resets across models and clears them on a confirmed recovery", () => {
  const refused = {
    instanceId: "free",
    model: "ovh-free/gpt-oss-20b",
    at: input.now - 3600000,
    resetAt: input.now + 3600000,
    failed: true,
    blockedReason: "usage_limit" as const,
  };
  expect(selectSmartModel({ ...input, observations: [refused] })?.selection.instanceId).toBe(
    "codex",
  );
  expect(
    selectSmartModel({
      ...input,
      observations: [refused, { instanceId: "free", model: refused.model, at: input.now - 1000 }],
    })?.selection.instanceId,
  ).toBe("free");
});

it("skips hidden profiles, quota logins and non-text models", () => {
  const visible = providers[1]!;
  for (const candidate of [
    { ...visible, hidden: true },
    provider("quota-codex", "codex", ["gpt-6-astra"]),
    {
      ...visible,
      models: visible.models.map((model) => ({ ...model, supportsTextGeneration: false })),
    },
  ])
    expect(selectSmartModel({ ...input, providers: [candidate] })).toBeNull();
});

it("keeps a sibling model eligible when a refusal matches a model-only window", () => {
  const codex = providers[1]!;
  const selection = selectSmartModel({
    ...input,
    providers: [
      {
        ...codex,
        usageLimits: {
          checkedAt: codex.checkedAt,
          windows: [
            {
              kind: "weekly",
              id: "only",
              label: "Model",
              modelIds: ["gpt-6-astra"],
              usedPercent: 100,
            },
          ],
        },
      },
    ],
    observations: [
      { instanceId: "codex", model: "gpt-6-astra", blocked: true, blockedReason: "usage_limit" },
    ],
  });
  expect(selection?.selection.model).toBe("gpt-6.1-sol");
});

it("avoids exhausted account and model families while keeping usable models on the same gateway", () => {
  const [free, codex] = providers;
  const gateway = {
    ...free!,
    models: provider("free", "opencode", ["ovh-free/claude-haiku", "ovh-free/gemini-flash"]).models,
    usageLimits: {
      checkedAt: free!.checkedAt,
      windows: [
        {
          id: "claude-monthly",
          label: "Claude",
          kind: "monthly" as const,
          modelFamilies: ["Claude"],
          usedPercent: 100,
        },
      ],
    },
  };
  expect(selectSmartModel({ ...input, providers: [gateway, codex!] })?.selection).toMatchObject({
    instanceId: gateway.instanceId,
    model: "ovh-free/gemini-flash",
  });
});

it("keeps arithmetic cheap and recognizes the user's perceptron app as substantial coding", () => {
  expect(routingTaskText("продолжай", ["создай приложение перцептрона", "итоговый"])).toContain(
    "создай приложение",
  );
  expect(routingTaskText("1 + 1", ["создай приложение перцептрона"])).toBe("1 + 1");
  expect(routingTask("напиши простой перцептрон на C++", false)).toBe("code");
  expect(
    routingTask("сделай приложение с визуализацией работы перцептрона и обучения", false),
  ).toBe("code");
  expect(
    selectSmartModel({
      ...input,
      text: "1 + 1",
      previous: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-astra" },
    })?.selection.instanceId,
  ).toBe("free");
  const app = selectSmartModel({
    ...input,
    text: "сделай приложение с визуализацией работы перцептрона и обучения",
    previous: { instanceId: ProviderInstanceId.make("free"), model: "ovh-free/gpt-oss-20b" },
  });
  expect(app?.selection.model).toBe("gpt-6.1-sol");
  expect(
    selectSmartModel({
      ...input,
      text: "1 + 1",
      settings: { ...input.settings, agentWorkModes: ["thinking", "research"] },
    })?.selection.instanceId,
  ).toBe("free");
  expect(
    selectSmartModel({
      ...input,
      excludedModels: ["ovh-free/gpt-oss-20b", "ovh-free/gpt-oss-120b"],
    })?.selection.instanceId,
  ).toBe("codex");
  const forbidden = selectSmartModel({
    ...input,
    advice: {
      task: "quick",
      complexity: "simple",
      preferredSelection: {
        instanceId: ProviderInstanceId.make("paid"),
        model: "paid/gpt-6-astra",
      },
      reason: "Bad advice",
    },
  });
  expect(forbidden?.selection.instanceId).toBe("free");
});

it("selects across all providers by task and preserves a healthy cached route when suitable", () => {
  expect(selectSmartModel(input)?.selection.model).toBe("ovh-free/gpt-oss-20b");
  const complex = selectSmartModel({
    ...input,
    text: "Исправь архитектуру и докажи причину ошибки",
    requested: { ...input.requested, model: "mt-auto/quality" },
  });
  expect(complex?.selection.instanceId).toBe("codex");
  expect(complex?.selection.model).toBe("gpt-6-astra");
  expect(
    selectSmartModel({
      ...input,
      previous: { instanceId: ProviderInstanceId.make("free"), model: "ovh-free/gpt-oss-20b" },
    })?.selection.model,
  ).toBe("ovh-free/gpt-oss-20b");
  expect(selectSmartModel({ ...input, images: true })?.selection.instanceId).toBe("codex");
  expect(
    selectSmartModel({
      ...input,
      providers: [{ ...providers[0]!, auth: { status: "unknown" } }, providers[1]!],
    })?.selection.instanceId,
  ).toBe("codex");
  expect(
    selectSmartModel({
      ...input,
      providers: [{ ...providers[0]!, auth: { status: "unauthenticated" } }, providers[1]!],
    })?.selection.instanceId,
  ).toBe("codex");
});

it("does not route to shared Codex when the project disables it", () => {
  const result = selectSmartModel({
    ...input,
    text: "исправь ошибку в текущем проекте и добавь тест",
    projectId: ProjectId.make("project"),
    settings: {
      ...input.settings,
      projectSettingsOverrides: {
        [ProjectId.make("project")]: {
          providerInstances: { [ProviderInstanceId.make("codex")]: { enabled: false } },
        },
      },
    },
  });

  expect(result?.selection.instanceId).not.toBe("codex");
});

it("uses only explicitly marked subscriptions in subscription-only mode", () => {
  const autoSubscription = {
    ...input,
    requested: { ...input.requested, model: "mt-auto/subscription" },
  };
  expect(selectSmartModel(autoSubscription)?.selection.instanceId).toBe("codex");
  expect(selectSmartModel({ ...autoSubscription, escalate: true })?.selection.instanceId).toBe(
    "codex",
  );
  expect(
    selectSmartModel({
      ...autoSubscription,
      settings: { ...input.settings, providerInstances: {} },
    }),
  ).toBeNull();
});

it("skips paid, disabled, exhausted and failed routes and honors actual quota resets", () => {
  const limited = {
    ...providers[0]!,
    usageLimits: {
      checkedAt: "2026-11-17T00:00:00Z",
      windows: [
        {
          id: "session",
          label: "Session",
          kind: "session" as const,
          usedPercent: 100,
          resetsAt: "2026-11-17T01:00:00Z",
        },
      ],
    },
  };
  expect(
    selectSmartModel({ ...input, providers: [limited, providers[1]!, providers[2]!] })?.selection
      .instanceId,
  ).toBe("codex");
  expect(
    selectSmartModel({ ...input, providers: [limited], now: Date.parse("2026-11-17T02:00:00Z") })
      ?.selection.instanceId,
  ).toBe("free");
  expect(selectSmartModel({ ...input, providers: [providers[2]!] })).toBeNull();
  expect(
    selectSmartModel({ ...input, providers: [{ ...providers[0]!, enabled: false }] }),
  ).toBeNull();
  expect(
    selectSmartModel({
      ...input,
      observations: providers[0]!.models.map((model) => ({
        instanceId: "free",
        model: model.slug,
        blocked: true,
      })),
    })?.selection.instanceId,
  ).toBe("codex");
  expect(
    selectSmartModel({
      ...input,
      observations: [
        {
          instanceId: "free",
          model: "ovh-free/gpt-oss-20b",
          blocked: true,
          blockedReason: "free_limit",
        },
      ],
    })?.selection.instanceId,
  ).toBe("codex");
});

it("honors a project provider override before choosing Auto", () => {
  const restrictedProject = ProjectId.make("00000000-0000-4000-8000-000000000042");
  const settings = {
    ...input.settings,
    projectSettingsOverrides: {
      [restrictedProject]: {
        providerInstances: { free: { enabled: false } },
      },
    },
  };
  expect(
    selectSmartModel({ ...input, projectId: restrictedProject, settings })?.selection.instanceId,
  ).toBe("codex");
});

it("escalates to another capable model and applies work profiles without paid API fallback", () => {
  const previous = { instanceId: ProviderInstanceId.make("free"), model: "ovh-free/gpt-oss-20b" };
  const escalated = selectSmartModel({ ...input, previous, escalate: true });
  expect(escalated?.selection.model).toBe("gpt-6-astra");
  expect(
    selectSmartModel({
      ...input,
      previous,
      escalate: true,
      excludedModels: ["gpt-6-astra", "gpt-6.1-sol"],
    })?.selection.model,
  ).toBe("ovh-free/gpt-oss-120b");
  expect(
    selectSmartModel({ ...input, settings: { ...input.settings, agentWorkProfile: "thinking" } })
      ?.selection.model,
  ).toBe("gpt-6-astra");
  expect(
    selectSmartModel({ ...input, settings: { ...input.settings, agentWorkProfile: "economy" } })
      ?.selection.instanceId,
  ).toBe("free");
});

it("combines Fast and economy with stronger reasoning for a deliberate task", () => {
  const first = selectSmartModel({
    ...input,
    settings: { ...input.settings, agentWorkModes: ["fast", "economy"] },
  });
  expect(first?.selection.model).toBe("ovh-free/gpt-oss-20b");
  const deliberate = selectSmartModel({
    ...input,
    settings: { ...input.settings, agentWorkModes: ["fast", "economy", "thinking", "web"] },
  });
  expect(deliberate?.selection.model).toBe("gpt-6-astra");
});

it("prefers headroom over an online suggestion and permits a single uncertain route", () => {
  const model = "ovh-free/gpt-oss-20b";
  const first = provider("free", "opencode", [model]);
  const second = provider("second", "opencode", [model]);
  const request = {
    ...input,
    providers: [first, second],
    settings: {
      ...input.settings,
      providerInstances: {
        ...input.settings.providerInstances,
        second: input.settings.providerInstances.free,
      },
    },
    observations: [
      {
        instanceId: "free",
        model,
        at: input.now - 26 * 60000,
        blockedReason: "free_limit",
        failed: true,
      },
      { instanceId: "free", model, at: input.now - 16 * 60000 },
      { instanceId: "free", model, at: input.now - 15 * 60000 },
      {
        instanceId: "free",
        model,
        at: input.now - 14 * 60000,
        blockedReason: "free_limit",
        failed: true,
      },
      { instanceId: "free", model, at: input.now - 3 * 60000 },
    ],
    advice: {
      task: "quick",
      complexity: "simple",
      preferredSelection: { instanceId: first.instanceId, model },
      reason: "preferred",
    },
  } as const;
  expect(selectSmartModel(request)?.selection.instanceId).toBe("second");
  expect(selectSmartModel({ ...request, providers: [first] })?.reason).toContain("≈ 1");
  const measured = {
    ...first,
    usageLimits: {
      checkedAt: first.checkedAt,
      windows: [{ id: "current", label: "Current", kind: "session" as const, usedPercent: 3 }],
    },
  };
  expect(
    selectSmartModel({ ...request, providers: [measured, second] })?.selection.instanceId,
  ).toBe("free");
});

it("keeps an explicit Codex model on Codex and checks combined screen and tool needs", () => {
  const anti = provider("antigravity", "antigravity", ["claude-sonnet"]);
  const settings = {
    ...input.settings,
    providerInstances: {
      ...input.settings.providerInstances,
      antigravity: { driver: anti.driver, enabled: true, accountTier: "subscription" as const },
    },
  };
  const codex = providers[1]!;
  const automatic = {
    ...input,
    settings,
    requested: { instanceId: codex.instanceId, model: "auto" },
    text: "Prove the architecture root cause",
    advice: {
      task: "code" as const,
      complexity: "complex" as const,
      preferredSelection: { instanceId: anti.instanceId, model: "claude-sonnet" },
      reason: "external recommendation",
    },
  };
  expect(selectSmartModel({ ...automatic, providers: [anti, codex] })?.selection.instanceId).toBe(
    "codex",
  );
  expect(selectSmartModel({ ...automatic, providers: [anti] })).toBeNull();
  for (const unavailable of [
    { ...codex, status: "error" as const },
    { ...codex, auth: { status: "unauthenticated" as const } },
    { ...codex, enabled: false },
    {
      ...codex,
      usageLimits: {
        checkedAt: codex.checkedAt,
        windows: [{ id: "session", label: "Session", kind: "session" as const, usedPercent: 100 }],
      },
    },
  ]) {
    expect(selectSmartModel({ ...automatic, providers: [anti, unavailable] })).toBeNull();
  }
  for (const project of ["MT", "Fortnite"]) {
    const projectId = ProjectId.make(project);
    const withProject = (enabled: boolean) => ({
      ...automatic,
      projectId,
      providers: [anti, codex],
      settings: {
        ...settings,
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { codex: { enabled } } },
        },
      },
    });
    expect(selectSmartModel(withProject(false))).toBeNull();
    expect(selectSmartModel(withProject(true))?.selection.instanceId).toBe("codex");
  }
  expect(
    selectSmartModel({
      ...input,
      settings,
      providers: [anti],
      requested: { instanceId: providers[1]!.instanceId, model: "gpt-6-astra" },
    }),
  ).toBeNull();
  const vision = provider("free", "opencode", ["vision-mini"]);
  expect(
    selectSmartModel({
      ...input,
      providers: [vision],
      images: true,
      text: "Нажми кнопку в окне приложения",
    }),
  ).toBeNull();
  expect(
    routingTask("Разберись, почему после миграции падает сборка, почини и прогони проверки", false),
  ).toBe("code");
  expect(routingTask("Compare the tradeoffs and derive a rigorous proof", false)).toBe("reasoning");
  expect(routingTaskText("теперь доделай", ["Почини сборку сервера"])).toContain("сборку");
});

it("charges launches to the common gateway even if each request changes the model", () => {
  const provider = providers[0]!;
  const samples = [
    {
      instanceId: "free",
      model: "ovh-free/a",
      at: input.now - 1200000,
      failed: true,
      blockedReason: "free_limit",
    },
    { instanceId: "free", model: "ovh-free/a", at: input.now - 900000 },
    { instanceId: "free", model: "ovh-free/b", at: input.now - 870000 },
    { instanceId: "free", model: "ovh-free/c", at: input.now - 860000 },
    {
      instanceId: "free",
      model: "ovh-free/a",
      at: input.now - 800000,
      failed: true,
      blockedReason: "free_limit",
      resetAt: input.now + 900000,
    },
    { instanceId: "free", model: "ovh-free/b", at: input.now - 210000 },
    { instanceId: "free", model: "ovh-free/c", at: input.now - 150000, active: true },
    { instanceId: "free", model: "other/a", at: input.now - 60000 },
  ] as const;
  expect(
    quotaForRoute(samples, "ovh-free/z", input.now, { provider, source: provider }),
  ).toMatchObject({ cycles: 1, remaining: 1, inFlight: 1, retryAt: null });
  expect(
    quotaForRoute(samples, "other/a", input.now, { provider, source: provider }).remaining,
  ).toBeNull();
  expect(
    rankSmartModels({ ...input, providers: [provider], observations: samples }).candidates,
  ).toHaveLength(2);
});

it("uses the median of comparable measured work, keeps model and task identities and avoids an expensive outlier", () => {
  const first = "ovh-free/first",
    second = "ovh-free/second";
  const history = [
    ...[900, 200, 170, 26000].map((tokens) => ({
      instanceId: "free",
      model: second,
      tokens,
      task: "quick" as const,
    })),
    ...[12000, 11000, 15000].map((tokens) => ({
      instanceId: "free",
      model: first,
      tokens,
      task: "quick" as const,
    })),
    { instanceId: "free", model: second, tokens: 50000, task: "code" as const },
  ];
  expect(
    routePerformance(
      history.filter((x) => x.model === second),
      "quick",
    )?.tokens,
  ).toBe(900);
  expect(routePerformance(history, "code")).toBeUndefined();
  const result = selectSmartModel({
    ...input,
    providers: [provider("free", "opencode", [first, second])],
    observations: history,
  });
  expect(result?.selection.model).toBe(second);
  expect(result?.reason).toContain("900 токенов");
});

it("separates account quota, gateway pools, site limits and explicit model refusals", () => {
  const codex = providers[1]!;
  expect(quotaBoundary(codex, "gpt-6-astra", { message: "Rate limit reached" })).toBe("account");
  expect(
    quotaBoundary(codex, "gpt-6-astra", { message: "Usage limit reached for model gpt-6-astra" }),
  ).toBe("model:gpt-6-astra");
  expect(quotaBoundary(providers[0]!, "other/chat", { message: "free plan limit reached" })).toBe(
    "gateway:other",
  );
  expect(
    quotaBoundary(provider("web-ai", "acpRegistry", []), "chatgpt/small", {
      message: "Free limit reached",
    }),
  ).toBe("site:chatgpt");
  expect(
    quotaBoundary(provider("mt-kilo", "acpRegistry", []), "org/chat:free", {
      message: "Free model quota reached.",
    }),
  ).toBe("account");
  const giga = provider("gigachat-a", "acpRegistry", []);
  expect(quotaBoundary(giga, "GigaChat-2-Pro")).toBe(quotaBoundary(giga, "GigaChat-Pro"));
  expect(quotaBoundary(giga, "GigaChat-2-Pro")).not.toBe(quotaBoundary(giga, "GigaChat-Max"));
  expect(
    quotaBoundary(giga, "GigaChat-2-Pro", {
      code: "account_quota",
      message: "Account balance exhausted",
    }),
  ).toBe("account");
});

it("uses cross-thread history once, including work in flight and observed task costs, without leaking prompts", () => {
  const now = input.now;
  const codex = providers[1]!;
  const model = "gpt-6-astra";
  const sample = {
    instanceId: "codex",
    model,
    task: "quick" as const,
    tokens: 190,
    latencyMs: 2200,
  };
  const limited = { ...sample, blockedReason: "usage_limit" as const, failed: true };
  const success = [1, 2, 3, 4].map((t) => ({ ...sample, at: now - (10 - t) * 60000 }));
  const stats = summarizeProviderUsage(
    codex,
    [
      { ...limited, at: now - 600000 },
      ...success,
      { ...limited, at: now - 200000 },
      { ...sample, at: now - 100000 },
      { ...sample, model: "gpt-6.1-sol", at: now - 5000, active: true },
      { ...sample, instanceId: "other", at: now - 4000 },
      { ...sample, at: now - 8 * 86400000 },
    ],
    now,
  );
  expect(stats.forecasts).toMatchObject([
    {
      scope: "account",
      cycles: 1,
      remaining: 2,
      inFlight: 1,
      requestsPerCycle: 4,
      successes: 5,
      tokens: 950,
    },
  ]);
  expect(stats.performance).toMatchObject([
    { model, task: "quick", completed: 5, attempts: 5, tokens: 190, latencyMs: 2200 },
  ]);
  const withStats = { ...codex, usageHistory: stats };
  const candidates = rankSmartModels({
    ...input,
    providers: [withStats],
    observations: success,
  }).candidates;
  expect(candidates.find((c) => c.model.slug === model)).toMatchObject({
    estimate: { remaining: 2 },
    performance: { tokens: 190 },
  });
  const held = summarizeProviderUsage(
    codex,
    [{ ...limited, at: now - 1000, resetAt: now + 1000 }],
    now,
  );
  expect(selectSmartModel({ ...input, providers: [{ ...codex, usageHistory: held }] })).toBeNull();
  expect(
    selectSmartModel({ ...input, providers: [{ ...codex, usageHistory: held }], now: now + 2000 }),
  ).not.toBeNull();
});

it("does not suppress the sibling model after a model-specific refusal even without measured windows", () => {
  const codex = providers[1]!;
  const entry = {
    instanceId: "codex",
    model: "gpt-6-astra",
    at: input.now - 5000,
    failed: true,
    blockedReason: "usage_limit" as const,
    scope: "model:gpt-6-astra",
  };
  expect(
    selectSmartModel({ ...input, providers: [codex], observations: [entry] })?.selection.model,
  ).toBe("gpt-6.1-sol");
});

it("can automatically continue only a confirmed temporary failure or quota, never policy, auth, invalid input or an ambiguous delivery", () => {
  const base = {
    class: "provider_error" as const,
    retryable: null,
    code: null,
    message: "Request failed",
  };
  for (const failure of [
    base,
    { ...base, code: "content_filter" },
    { ...base, code: "400", retryable: true },
    { ...base, code: "403" },
    { ...base, class: "transport_error" as const, message: "may have been sent", retryable: false },
    { ...base, code: "eof", class: "transport_error" as const, retryable: false },
    { ...base, code: "account_deactivated", message: "Account access disabled" },
  ])
    expect(canRecoverProviderFailure(failure)).toBe(false);
  for (const failure of [
    { ...base, code: "subscription_sharing_user_not_eligible" },
    { ...base, code: "eof", class: "transport_error" as const },
    { ...base, code: "503", retryable: true },
    { ...base, class: "usage_limit" as const, code: "free_limit", retryable: false },
  ])
    expect(canRecoverProviderFailure(failure)).toBe(true);
});

it("only newer measurements of the affected budget lift a held route, in thread and across chats", () => {
  const now = input.now;
  const codex = providers[1]!;
  const model = "gpt-6-astra";
  const sibling = "gpt-6.1-sol";
  const limited = {
    instanceId: "codex",
    model,
    at: now - 5000,
    resetAt: now + 3600000,
    failed: true,
    blockedReason: "usage_limit" as const,
  };
  const check = (scope: string, modelIds: string[] | undefined, age: number, local: boolean) => {
    const row = { ...limited, scope };
    const measured = {
      ...codex,
      usageLimits: {
        checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now - age)),
        windows: [
          {
            id: "current",
            label: "Current",
            kind: "session" as const,
            usedPercent: 7,
            ...(modelIds ? { modelIds } : {}),
          },
        ],
      },
      ...(!local ? { usageHistory: summarizeProviderUsage(codex, [row], now) } : {}),
    };
    return rankSmartModels({ ...input, providers: [measured], observations: local ? [row] : [] })
      .candidates.map((c) => c.model.slug)
      .sort();
  };
  for (const local of [false, true]) {
    expect(check("account", undefined, 1000, local)).toEqual([model, sibling].sort());
    expect(check("account", undefined, 9000, local)).toEqual([]);
    expect(check("account", [model], 1000, local)).toEqual([]);
    expect(check("model:" + model, undefined, 1000, local)).toEqual([sibling]);
    expect(check("model:" + model, [model], 1000, local)).toEqual([model, sibling].sort());
  }
});

it("accounts for repeated unsuccessful tasks without mistaking quota refusals for quality signals", () => {
  const failed = [1, 2, 3, 4].map((t) => ({
    instanceId: "free",
    model: "ovh-free/gpt-oss-20b",
    at: input.now - t * 3600000,
    failed: true,
    task: "quick" as const,
  }));
  expect(routePerformance(failed, "quick")).toMatchObject({
    attempts: 4,
    completed: 0,
    tokens: undefined,
  });
  expect(
    routePerformance(
      failed.map((o) => ({ ...o, blockedReason: "usage_limit" as const })),
      "quick",
    ),
  ).toBeUndefined();
  const free = provider("free", "opencode", ["ovh-free/gpt-oss-20b"]);
  const worse = { ...free, usageHistory: summarizeProviderUsage(free, failed, input.now) };
  const fallback = provider("codex", "codex", ["gpt-6-luna"]);
  expect(selectSmartModel({ ...input, providers: [worse, fallback] })?.selection.instanceId).toBe(
    "codex",
  );
});

it("chooses verified efficient alternatives only within the measured difficulty band", () => {
  const cheap = provider("free", "codex", ["economical-v1"]);
  const premium = provider("codex", "codex", ["precise-v1"]);
  const run = (score: number, completed: number, mode = "mt-auto") =>
    selectSmartModel({
      ...input,
      text: "Implement this project and run its integration tests",
      requested: { ...input.requested, model: mode },
      providers: [
        {
          ...cheap,
          usageHistory: {
            forecasts: [],
            performance: [
              {
                task: "code",
                model: "economical-v1",
                attempts: 8,
                completed,
                lastAt: input.now - 1000,
                tokens: 600,
              },
            ],
          },
        },
        premium,
      ],
      settings: {
        ...input.settings,
        providerInstances: {
          ...input.settings.providerInstances,
          [cheap.instanceId]: { ...input.settings.providerInstances.free, driver: cheap.driver },
        },
        modelBenchmarkSnapshot: {
          checkedAt: cheap.checkedAt,
          terminalVersion: "4.1",
          intelligence: [],
          coding: [
            { model: "economical-v1", score, harness: "Codex", effort: "high" },
            { model: "precise-v1", score: 82, harness: "Codex", effort: "high" },
          ],
        },
      },
    });
  expect(run(79, 8)?.selection.instanceId).toBe("free");
  expect(run(79, 8)?.reason).toContain("600");
  expect(run(79, 4)?.selection.instanceId).toBe("codex");
  expect(run(45, 8, "mt-auto/economy")?.selection.instanceId).toBe("codex");
  expect(run(79, 8, "mt-auto/quality")?.selection.instanceId).toBe("codex");
  expect(run(79, 8, "qagents-auto/quality")?.selection.instanceId).toBe("codex");
});

it("separates everyday text from engineering requests in Russian and English", () => {
  for (const text of [
    "Fix failing tests in our service and verify the patch",
    "Trace a regression after deploying the new schema",
    "Напиши бота на Go и проверь его работу",
    "Собери APK под Android",
    "Покрой модуль юнит-тестами",
    "Create a browser extension and run it locally",
  ])
    expect(routingTask(text, false), text).toBe("code");
  for (const text of [
    "What is a zip code?",
    "Summarize this code of conduct",
    "Какой почтовый код у города?",
    "Переведи на японский слово ошибка",
    "Translate 'fix the build' to Russian",
  ])
    expect(routingTask(text, false), text).toBe("quick");
});

it("restricts Auto and helpers to selected account/model pairs even during escalation", () => {
  const pin = { instanceId: providers[1]!.instanceId, model: "gpt-6.1-sol" };
  const other = { instanceId: providers[0]!.instanceId, model: "ovh-free/gpt-oss-20b" };
  const single = { ...input, settings: { ...input.settings, autoModelPool: [pin] } };
  expect(selectSmartModel(single)?.selection).toMatchObject(pin);
  expect(selectSmartModel({ ...single, helper: { worktree: false } })?.selection).toMatchObject(
    pin,
  );
  expect(selectSmartModel({ ...single, excludedSelections: [pin] })).toBeNull();
  expect(selectSmartModel({ ...single, escalate: true, previous: pin })).toBeNull();
  expect(
    selectSmartModel({ ...single, providers: [provider("other", "codex", [pin.model])] }),
  ).toBeNull();
  expect(
    selectSmartModel({
      ...single,
      settings: { ...single.settings, autoModelPool: [pin, other] },
      excludedSelections: [pin],
    })?.selection,
  ).toMatchObject(other);
  expect(
    selectSmartModel({
      ...single,
      settings: {
        ...single.settings,
        autoModelPool: [{ instanceId: providers[2]!.instanceId, model: "paid/gpt-6-astra" }],
      },
    }),
  ).toBeNull();
  expect(
    selectSmartModel({
      ...single,
      settings: { ...single.settings, autoModelPool: [other] },
      requested: { instanceId: pin.instanceId, model: "auto" },
    })?.selection.instanceId,
  ).toBe(pin.instanceId);
  expect(
    selectSmartModel({ ...single, settings: { ...single.settings, autoModelPool: [] } }),
  ).toEqual(selectSmartModel(input));
});
