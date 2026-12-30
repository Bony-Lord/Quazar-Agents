import { expect, it } from "vite-plus/test";
import { buildGatewayConnectionPlan, ProviderDriverKind } from "@t3tools/contracts";
import {
  apiConnection,
  apiDefaults,
  existingApiAccounts,
  accountTemplate,
  freeModelMatches,
} from "./GatewaySettings.logic";

const base = {
  choice: "samp",
  accounts: {},
  selected: "",
  newId: "second",
  name: "",
  models: "",
  apiKey: "example-key",
  url: "https://another.invalid/v1",
} as const;
const first = buildGatewayConnectionPlan({ ...apiConnection(base)!, models: ["from-catalog"] });
if (!first.ok) throw new Error("Missing test preset.");
const accounts = {
  "api-samp": first.plan.providerInstance,
  "api-samp-second": { ...first.plan.providerInstance, displayName: "Work" },
};

it("requests SAMP's catalog by default instead of assuming a tier", () => {
  expect(apiDefaults("samp").models).toBe("");
  expect(apiConnection(base)).not.toHaveProperty("models");
});

it("searches only active free catalogs by service and model, even with multiple profiles", () => {
  const instance = {
    driver: ProviderDriverKind.make("acpRegistry"),
    enabled: true,
    accountTier: "free",
    config: {
      directChat: { service: "kilo" },
      customModels: ["demo/alpha:free", "other:free", "paid"],
    },
  } as const;
  const catalog = {
    one: instance,
    two: instance,
    hidden: { ...instance, hidden: true },
    paused: { ...instance, freeAccountPaused: true },
    off: { ...instance, enabled: false },
    paid: { ...instance, accountTier: "paid-api" as const },
    foreign: {
      ...instance,
      config: {
        ...instance.config,
        directChat: { service: "kilo", baseUrl: "https://example.invalid" },
      },
    },
    ...accounts,
  };
  expect(freeModelMatches(catalog, "  alpha KILO ")).toEqual([
    { service: "Kilo", model: "demo/alpha:free" },
  ]);
  expect(freeModelMatches(catalog, "")).toHaveLength(2);
  expect(freeModelMatches(catalog, "paid")).toEqual([]);
  expect(
    freeModelMatches(
      {
        hidden: catalog.hidden,
        paused: catalog.paused,
        off: catalog.off,
        foreign: catalog.foreign,
      },
      "",
    ),
  ).toEqual([]);
});

it("pins the service URL and offers to add another account by default", () => {
  expect(apiConnection({ ...base, separate: true })?.accountId).toBe("second");
  expect(
    apiConnection({ ...base, separate: true, selected: "api-samp", accounts }),
  ).toBeUndefined();
  expect(apiConnection(base)).toMatchObject({
    direct: true,
    serviceId: "samp",
    baseUrl: "https://api.samp.team/v1",
  });
  expect(existingApiAccounts("samp", accounts).map((x) => x.id)).toEqual([
    "api-samp",
    "api-samp-second",
  ]);
  expect(existingApiAccounts("groq", accounts)).toEqual([]);
  expect(
    apiConnection({ ...base, accounts: { "api-samp": accounts["api-samp"] } })?.accountId,
  ).toBe("second");
  expect(apiConnection({ ...base, accounts })).toBeUndefined();
  expect(apiConnection({ ...base, accounts, selected: "api-samp-second" })?.accountId).toBe(
    "second",
  );
  expect(apiConnection({ ...base, accounts, selected: "api-samp" })).not.toHaveProperty(
    "accountId",
  );
  expect(apiConnection({ ...base, accounts, selected: "api-samp-deleted" })).toBeUndefined();
  expect(
    apiConnection({ ...base, accounts, selected: "api-samp", choice: "groq" }),
  ).toBeUndefined();
});

it("keeps local requests keyless, avoids overwriting older OpenCode accounts and allows custom API discovery", () => {
  const local = apiConnection({
    ...base,
    choice: "loopback",
    url: "http://localhost:11434/v1",
    accounts: { "local-openai": { driver: ProviderDriverKind.make("opencode") } },
  });
  expect(local).toMatchObject({
    accountId: "second",
    direct: true,
    presetId: "local-openai-compatible",
  });
  expect(local).not.toHaveProperty("apiKey");
  expect(apiConnection({ ...base, choice: "custom" })).toMatchObject({ baseUrl: base.url });
  expect(apiConnection({ ...base, choice: "custom", models: "qwen3-max" })).toMatchObject({
    baseUrl: base.url,
    models: "qwen3-max",
  });
  expect(apiConnection({ ...base, apiKey: "  " })).toBeUndefined();
});

it("copies only non-secret API choices into a separate account, never the existing credentials", () => {
  const custom = {
    driver: ProviderDriverKind.make("acpRegistry"),
    displayName: "Private",
    config: {
      directChat: { service: "custom", baseUrl: "https://team.example/v1" },
      customModels: ["a", "b"],
      env: { API_KEY: "old" },
    },
  };
  expect(accountTemplate(custom)).toEqual({
    choice: "custom",
    url: "https://team.example/v1",
    models: "a, b",
  });
  expect(
    accountTemplate({
      ...custom,
      config: {
        directChat: { service: "custom", baseUrl: "https://team.example/v1?token=redacted" },
      },
    }),
  ).toBeUndefined();
  expect(
    accountTemplate({
      ...custom,
      config: { directChat: { service: "loopback", baseUrl: "https://remote.example/v1" } },
    }),
  ).toBeUndefined();
  for (const service of ["kilo", "zen", "not-a-service"])
    expect(accountTemplate({ ...custom, config: { directChat: { service } } })).toBeUndefined();
  expect(
    accountTemplate({
      ...custom,
      config: { directChat: { service: "samp", baseUrl: "https://wrong.example/v1" } },
    })?.url,
  ).toBe("https://api.samp.team/v1");
});

it("passes the selected local proxy port and key to the direct connection", () => {
  const url = "http://localhost:9001/v1";
  expect(apiConnection({ ...base, choice: "cliproxy", url })).toMatchObject({
    direct: true,
    serviceId: "cliproxy",
    baseUrl: url,
    apiKey: base.apiKey,
  });
});
