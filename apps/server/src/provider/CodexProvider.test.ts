import { assert, it } from "@effect/vitest";

import {
  applyPreferredCodexDefaultModel,
  buildCodexInitializeParams,
  codexCustomEndpoint,
  codexRoutesSpendNativeQuota,
  mapCodexStatus,
  mapCodexModelCapabilities,
  type CodexAppServerProviderSnapshot,
} from "./CodexProvider.ts";

it("advertises form elicitation support to Codex App Server sessions", () => {
  assert.deepStrictEqual(buildCodexInitializeParams().capabilities, {
    experimentalApi: true,
    mcpServerOpenaiFormElicitation: true,
  });
});

it("projects Codex account and rate-limit snapshots into provider status", () => {
  const snapshot = {
    account: {
      account: {
        type: "chatgpt",
        email: "dev@example.com",
        planType: "plus",
      },
      requiresOpenaiAuth: false,
    },
    rateLimits: {
      snapshot: {
        planType: "codex",
        primary: {
          usedPercent: 24,
          resetsAt: 1_781_654_400,
          windowDurationMins: 300,
        },
        secondary: {
          usedPercent: 12,
          resetsAt: null,
          windowDurationMins: null,
        },
      },
      resetCredits: null,
    },
    version: "1.0.0",
    models: [],
    skills: [],
  } satisfies CodexAppServerProviderSnapshot;

  assert.deepStrictEqual(mapCodexStatus(snapshot), {
    account: {
      type: "chatgpt",
      email: "dev@example.com",
      planType: "plus",
    },
    rateLimits: {
      limitName: "codex",
      primary: {
        usedPercent: 24,
        resetsAt: 1_781_654_400,
        windowDurationMins: 300,
      },
      secondary: {
        usedPercent: 12,
        resetsAt: null,
        windowDurationMins: null,
      },
    },
  });
});

it("offers Persistent for Astra 6.3 only when the selected account advertises it", () => {
  const options = (efforts: string[]) =>
    mapCodexModelCapabilities({
      id: "gpt-6.3-astra",
      model: "gpt-6.3-astra",
      displayName: "GPT-6.3 Astra",
      description: "",
      hidden: false,
      isDefault: false,
      defaultReasoningEffort: "medium",
      supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
        reasoningEffort,
        description: "",
      })),
    }).optionDescriptors?.find((descriptor) => descriptor.id === "reasoningEffort");
  const current = ["low", "medium", "high", "xhigh", "max", "ultra"];
  const extended = options([...current, "persistent"]);
  const standard = options(current);
  assert.strictEqual(extended?.type, "select");
  assert.strictEqual(standard?.type, "select");
  if (extended?.type !== "select" || standard?.type !== "select") return;
  assert.deepStrictEqual(extended.options.at(-1), { id: "persistent", label: "Persistent" });
  assert.deepStrictEqual(
    standard.options.map((option) => option.id),
    current,
  );
});

it("maps current Codex model capability fields", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "super-high",
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    availableAccessPrograms: { cyber: ["standard", "daybreakBlue"] },
    defaultServiceTier: "flex",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "Lower latency responses.",
      },
      {
        id: "flex",
        name: "Flex",
        description: "Lower-cost asynchronous routing.",
      },
    ],
    supportedReasoningEfforts: [
      {
        description: "Maximum reasoning",
        reasoningEffort: "super-high",
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [{ id: "super-high", label: "super-high", isDefault: true }],
      currentValue: "super-high",
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard" },
        {
          id: "priority",
          label: "Fast",
          description: "Lower latency responses.",
        },
        {
          id: "flex",
          label: "Flex",
          description: "Lower-cost asynchronous routing.",
          isDefault: true,
        },
      ],
      currentValue: "flex",
    },
    {
      id: "cyberAccessProgram",
      label: "Cyber Access",
      type: "select",
      options: [
        { id: "standard", label: "Standard", isDefault: true },
        { id: "daybreakBlue", label: "Daybreak Blue" },
      ],
      currentValue: "standard",
    },
  ]);
});

it("uses standard routing when the catalog has no default service tier", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["fast"],
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "1.5x speed, increased usage",
      },
      {
        id: "ultrafast",
        name: "Ultrafast",
        description: "The fastest available responses for latency-sensitive work.",
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "priority",
          label: "Fast",
          description: "1.5x speed, increased usage",
        },
        {
          id: "ultrafast",
          label: "Ultrafast",
          description: "Even faster, more expensive",
        },
      ],
      currentValue: "default",
    },
  ]);
});

it("marks the most preferred available model as default", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-terra", name: "GPT-5.6-Terra", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(
    models.map((model) => ({ slug: model.slug, isDefault: model.isDefault })),
    [
      { slug: "gpt-5.6-terra", isDefault: true },
      { slug: "gpt-5.4", isDefault: undefined },
    ],
  );
});

it("ranks qualified Codex models while preserving their wire ids", () => {
  const models = applyPreferredCodexDefaultModel([
    {
      slug: "openai.gpt-5.6-luna",
      name: "Luna",
      isCustom: false,
      isDefault: true,
      capabilities: null,
    },
    { slug: "openai.gpt-5.6-sol", name: "Sol", isCustom: false, capabilities: null },
  ]);
  assert.deepStrictEqual(
    models.filter((model) => model.isDefault).map((model) => model.slug),
    ["openai.gpt-5.6-sol"],
  );
});

it("ignores custom models that shadow a preferred slug", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-sol", name: "gpt-5.6-sol", isCustom: true, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(models.find((model) => model.isDefault)?.slug, "gpt-5.4");
});

it("reports native quota only for an OpenAI login on a native route", () => {
  const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
  const hub = {
    model_provider: "hub",
    model_providers: { hub: { base_url: "https://hub.example.com/v1" } },
  };
  const cases = [
    ["default route", chatgpt, true, {}, true],
    ["openai base url", chatgpt, true, { openai_base_url: "https://chatgpt.com/x" }, true],
    ["openai proxy url", chatgpt, true, { openai_base_url: "https://proxy.example.com" }, false],
    ["custom provider", chatgpt, true, hub, false],
    ["unknown provider id", chatgpt, true, { model_provider: "missing" }, false],
    ["unreadable config", chatgpt, true, null, false],
    ["login not required", chatgpt, false, {}, false],
    ["api key", { type: "apiKey" }, true, {}, false],
  ] as const;
  for (const [name, account, requiresOpenaiAuth, config, expected] of cases) {
    assert.strictEqual(
      codexRoutesSpendNativeQuota({ account, requiresOpenaiAuth }, config),
      expected,
      name,
    );
  }
  // The custom endpoint is what a usage-limit hub is matched against.
  assert.strictEqual(codexCustomEndpoint(hub), "https://hub.example.com");
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "http://127.0.0.1:8317/v1" }),
    "http://127.0.0.1:8317",
  );
  assert.strictEqual(codexCustomEndpoint({ openai_base_url: "https://chatgpt.com/x" }), undefined);
  assert.strictEqual(codexCustomEndpoint({}), undefined);
});

it("prefers the current subscription over a cached login and tolerates missing plans", () => {
  for (const [cached, reported, expected] of [
    ["plus", "free", "free"],
    ["free", "plus", "plus"],
    ["pro", "unknown", "pro"],
    ["team", "unrecognized", "team"],
    ["plus", null, "plus"],
  ] as const) {
    const status = mapCodexStatus({
      account: {
        account: { type: "chatgpt", email: "a@example.test", planType: cached },
        requiresOpenaiAuth: true,
      },
      rateLimits: { snapshot: { planType: reported }, resetCredits: null },
      version: "1.0.0",
      models: [],
      skills: [],
    });
    assert.strictEqual(status.account?.planType, expected);
  }
});

it("uses the account quota instead of taking the subscription from a model-specific window", () => {
  const snapshot = {
    account: {
      account: { type: "chatgpt", email: "a@example.test", planType: "plus" },
      requiresOpenaiAuth: true,
    },
    rateLimits: {
      snapshot: { limitId: "codex_bengalfox", planType: "pro" },
      rateLimitsByLimitId: { codex: { planType: "free" } },
      resetCredits: null,
    },
    version: "1.0.0",
    models: [],
    skills: [],
  } satisfies CodexAppServerProviderSnapshot;
  assert.strictEqual(mapCodexStatus(snapshot).account?.planType, "free");
  assert.strictEqual(
    mapCodexStatus({
      ...snapshot,
      rateLimits: { ...snapshot.rateLimits, rateLimitsByLimitId: {} },
    }).account?.planType,
    "plus",
  );
});
