import { expect, it } from "vite-plus/test";
import { buildGatewayConnectionPlan, ProviderDriverKind } from "@t3tools/contracts";
import { apiConnection, existingApiAccounts } from "./GatewaySettings.logic";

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
const first = buildGatewayConnectionPlan(apiConnection(base)!);
if (!first.ok) throw new Error("Missing test preset.");
const accounts = {
  "api-samp": first.plan.providerInstance,
  "api-samp-second": { ...first.plan.providerInstance, displayName: "Work" },
};

it("pins the service URL and offers to add another account by default", () => {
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

it("keeps local requests keyless, avoids overwriting older OpenCode accounts and rejects missing custom models", () => {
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
  expect(apiConnection({ ...base, choice: "custom" })).toBeUndefined();
  expect(apiConnection({ ...base, choice: "custom", models: "qwen3-max" })).toMatchObject({
    baseUrl: base.url,
    models: "qwen3-max",
  });
  expect(apiConnection({ ...base, apiKey: "  " })).toBeUndefined();
});
