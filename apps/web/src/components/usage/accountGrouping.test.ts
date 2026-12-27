import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { accountLabels, groupAccounts, accountQuotaStatus, forecastTotal } from "./accountGrouping";

const provider = (driver: string, id = "sample"): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});

describe("multi-account grouping", () => {
  it("uses the real plan from the quota source while keeping the main login type", () => {
    const parent = provider("codex");
    const source = {
      ...provider("codex", "quota-sample"),
      codexStatus: { account: { type: "chatgpt", planType: "plus" } },
    };
    expect(
      accountLabels(
        parent,
        { driver: parent.driver, accountTier: "subscription", config: { setupMode: "managed" } },
        source,
      ),
    ).toEqual({ subscription: "ChatGPT Plus", connection: "ChatGPT · Sharing" });
    expect(
      accountLabels({
        ...parent,
        auth: { ...parent.auth, type: "chatgpt", label: "ChatGPT Pro 100 Subscription" },
      }),
    ).toEqual({ subscription: "ChatGPT Pro 100", connection: "ChatGPT · Codex" });
    expect(
      accountLabels({
        ...parent,
        displayName: "Plus",
        auth: { ...parent.auth, label: "pro@example.test" },
      }).subscription,
    ).toBe("Тариф неизвестен");
  });
  it("does not mistake free API or separate web profiles for CLI accounts", () => {
    const api = provider("acpRegistry");
    expect(
      accountLabels(api, {
        driver: api.driver,
        accountTier: "free",
        config: { directChat: { service: "kilo" } },
      }),
    ).toEqual({ subscription: "Бесплатный", connection: "Прямой API" });
    expect(
      accountLabels(provider("acpRegistry", "web-ai-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"))
        .connection,
    ).toBe("Веб-чат");
    expect(
      accountLabels(api, { driver: api.driver, config: { directChat: { service: "loopback" } } })
        .connection,
    ).toBe("Локальный API");
  });
  it("searches all labels, preserves profiles in a group and puts unknown plans last", () => {
    const rows = ["first", "second", "other"];
    const describe = (search: string) => ({
      provider: "OpenAI",
      subscription: search === "other" ? "Тариф неизвестен" : "Plus",
      connection: "ChatGPT",
      search,
    });
    expect(groupAccounts(rows, "subscription", describe)).toEqual([
      ["Plus", ["first", "second"]],
      ["Тариф неизвестен", ["other"]],
    ]);
    expect(groupAccounts(rows, "connection", describe, "Plus SECOND")).toEqual([
      ["ChatGPT", ["second"]],
    ]);
  });
});

const now = Date.parse("2026-01-01T00:00:00Z");
const account = (profile: ServerProvider) => ({ profile, source: profile });
const forecast = {
  scope: "account",
  cycles: 3,
  successes: 13,
  tokens: 4210,
  tokenSamples: 11,
  inFlight: 1,
  basis: "requests" as const,
  recoveryMs: 60000,
  lastAt: now - 10000,
  remaining: 4,
  requestsPerCycle: 10,
  retryAt: null,
};
const a = {
  ...provider("codex", "first"),
  auth: { status: "authenticated" as const, email: "abc@example.test" },
  usageHistory: { forecasts: [forecast], performance: [] },
};
it("deduplicates quota aliases and never treats an unavailable estimate or percentage as a request balance", () => {
  const alias = { ...a, instanceId: ProviderInstanceId.make("alias") };
  const b = {
    ...provider("codex", "b"),
    auth: { status: "authenticated" as const, email: "another@example.test" },
    usageHistory: a.usageHistory,
  };
  const measured = {
    ...provider("codex", "m"),
    usageLimits: {
      checkedAt: a.checkedAt,
      windows: [{ kind: "weekly" as const, label: "week", usedPercent: 88, id: "1" }],
    },
    usageHistory: a.usageHistory,
  };
  expect(forecastTotal([a, alias, b, measured].map(account), now)).toMatchObject({
    accounts: 2,
    remaining: 8,
  });
  expect(accountQuotaStatus(measured, measured, now)).toMatchObject({
    state: "low",
    remainingPercent: 12,
    estimates: [],
  });
  expect(accountQuotaStatus(a, a, now).state).toBe("estimated");
  expect(accountQuotaStatus({ ...a, enabled: false }, a, now).state).toBe("disabled");
  expect(accountQuotaStatus(a, a, now + 8 * 86400000).state).toBe("unknown");
});
it("does not report spendable requests for a temporarily unavailable provider", () => {
  const offline = { ...a, availability: "unavailable" as const };
  expect(forecastTotal([account(offline), { profile: offline, source: a }], now).remaining).toBe(0);
  expect(accountQuotaStatus(offline, a, now).state).toBe("unavailable");
});
it("distinguishes a limited model from the whole account, including a reset while the page is open", () => {
  const partial = {
    ...a,
    usageHistory: {
      ...a.usageHistory,
      forecasts: [{ ...forecast, scope: "model:one", remaining: 0, retryAt: now + 50 }],
    },
  };
  expect(accountQuotaStatus(partial, partial, now).state).toBe("partial");
  const denied = {
    ...a,
    usageHistory: {
      ...a.usageHistory,
      forecasts: [{ ...forecast, remaining: 0, retryAt: now + 50 }],
    },
  };
  expect(accountQuotaStatus(denied, denied, now).state).toBe("limited");
  expect(accountQuotaStatus(denied, denied, now + 51).state).toBe("unknown");
  const warning = {
    ...a,
    usageHistory: { ...a.usageHistory, forecasts: [{ ...forecast, remaining: 0 }] },
  };
  expect(accountQuotaStatus(warning, warning, now).state).toBe("low");
  expect(forecastTotal([partial, denied, warning].map(account), now).remaining).toBe(0);
});
