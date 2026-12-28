import { expect, it } from "vite-plus/test";
import {
  buildGatewayConnectionPlan,
  gatewayModelIds,
  SAMP_MODEL_TIERS,
  resolveGatewayPresetEndpoint,
} from "./gatewayPresets.ts";

const remote = {
  presetId: "remote-openai-compatible",
  serviceId: "custom",
  baseUrl: "https://example.org/api",
  configPath: "/tmp/example.json",
  models: "openai/gpt, other:free",
  apiKey: "test-key-not-a-secret",
} as const;

it("isolates accounts and keeps the key and invented zero cost out of remote configs", () => {
  const result = buildGatewayConnectionPlan({ ...remote, accountId: "work" });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.plan.providerInstanceId).toBe("remote-openai-work");
  expect(result.plan.noBilling).toBe(false);
  expect(result.plan.providerInstance.accountTier).toBe("paid-api");
  expect(result.plan.providerInstance.environment).toContainEqual({
    name: "MT_GATEWAY_API_KEY",
    value: remote.apiKey,
    sensitive: true,
  });
  expect(result.plan.configFile?.contents).toContain("{env:MT_GATEWAY_API_KEY}");
  expect(result.plan.configFile?.contents).not.toContain(remote.apiKey);
  expect(result.plan.configFile?.contents).not.toContain('"cost"');
});

it("rejects insecure, redirected or malformed presets before using a credential", () => {
  expect(resolveGatewayPresetEndpoint("remote-openai-compatible", "http://example.org/v1").ok).toBe(
    false,
  );
  for (const patch of [
    { apiKey: "" },
    { accountId: "../x" },
    { serviceId: "groq" as const },
    { models: "{env:KEY}" },
  ]) {
    expect(buildGatewayConnectionPlan({ ...remote, ...patch }).ok).toBe(false);
  }
  expect(gatewayModelIds("a/b:c, foo, foo, __proto__, {file:/bad}, ../test, {env:KEY}")).toEqual([
    "a/b:c",
    "foo",
  ]);
});

it("keeps a dedicated free-only OpenRouter endpoint pinned and forbids paid slugs", () => {
  const free = {
    ...remote,
    serviceId: "openrouter-free",
    baseUrl: "https://openrouter.ai/api/v1",
  } as const;
  expect(buildGatewayConnectionPlan({ ...free, models: "vendor/paid" }).ok).toBe(false);
  const result = buildGatewayConnectionPlan({
    ...free,
    models: "vendor/chat:free,openrouter/free",
  });
  expect(result.ok && result.plan.providerInstance.accountTier).toBe("free");
  expect(result.ok && result.plan.providerInstanceId).toBe("openrouter-free");
});

it("uses the ACP transport and scoped credentials for GigaChat and the installed GigaCode CLI", () => {
  const agent = { commandPath: "/bin/gigacode", commandArgs: ["--acp"] };
  const cli = buildGatewayConnectionPlan({ presetId: "gigacode", agent });
  expect(cli.ok && cli.plan.providerInstance).toMatchObject({
    driver: "acpRegistry",
    config: { source: "local", ...agent },
  });
  const chat = buildGatewayConnectionPlan({
    presetId: "gigachat",
    agent: { commandPath: "/bin/node", commandArgs: ["/bin/gigachat-acp.mjs"] },
    apiKey: remote.apiKey,
    accountId: "me",
  });
  expect(chat.ok && chat.plan.providerInstance.environment).toContainEqual({
    name: "MT_GIGACHAT_KEY",
    value: remote.apiKey,
    sensitive: true,
  });
  expect(chat.ok && chat.plan.models).toContain("GigaChat-3-Ultra");
  expect(chat.ok && chat.plan.configFile).toBe(null);
});

it("keeps SAMP account keys separate, uses MT's own client and never opts unknown billing into Auto", () => {
  const input = {
    presetId: "remote-openai-compatible",
    serviceId: "samp",
    direct: true,
    apiKey: remote.apiKey,
  } as const;
  for (const accountId of [undefined, "second"]) {
    const result = buildGatewayConnectionPlan({ ...input, ...(accountId ? { accountId } : {}) });
    expect(result.ok && result.plan).toMatchObject({
      providerInstanceId: accountId ? "api-samp-second" : "api-samp",
      configFile: null,
      noBilling: false,
      providerInstance: {
        driver: "acpRegistry",
        routingRole: "excluded",
        accountTier: "unknown",
        config: {
          source: "local",
          customModels: [
            "deepseek-v4.1-flash-1017",
            "glm-5.3",
            "glm-5.3-flash",
            "deepseek-v4-flash",
            "grok-chat-fast",
            "grok-4.7",
          ],
          directChat: { service: "samp", baseUrl: "https://api.samp.team/v1" },
        },
        environment: [{ name: "MT_GATEWAY_API_KEY", sensitive: true, value: remote.apiKey }],
      },
    });
  }
  let prior: readonly string[] = [];
  for (const [tier, count] of [
    ["C", 6],
    ["B", 15],
    ["A", 19],
    ["S", 22],
  ] as const) {
    const ids = SAMP_MODEL_TIERS[tier];
    expect(ids.slice(0, prior.length)).toEqual(prior);
    expect(gatewayModelIds(ids)).toHaveLength(count);
    prior = ids;
  }
  const explicit = buildGatewayConnectionPlan({ ...input, models: "qwen4-35b-a3b, qwen3-max" });
  expect(explicit.ok && explicit.plan.models).toEqual(["qwen4-35b-a3b", "qwen3-max"]);
  expect(buildGatewayConnectionPlan({ ...input, baseUrl: "https://another.invalid/v1" }).ok).toBe(
    false,
  );
});
