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
    ).toBe("Unknown plan");
  });
  it("does not mistake free API or separate web profiles for CLI accounts", () => {
    const api = provider("acpRegistry");
    expect(
      accountLabels(api, {
        driver: api.driver,
        accountTier: "free",
        config: { directChat: { service: "kilo" } },
      }),
    ).toEqual({ subscription: "Free", connection: "Direct API" });
    expect(
      accountLabels(provider("acpRegistry", "web-ai-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"))
        .connection,
    ).toBe("Web chat");
    expect(
      accountLabels(api, { driver: api.driver, config: { directChat: { service: "loopback" } } })
        .connection,
    ).toBe("Local API");
  });
  it("searches all labels, preserves profiles in a group and puts unknown plans last", () => {
    const rows = ["first", "second", "other"];
    const describe = (search: string) => ({
      provider: "OpenAI",
      subscription: search === "other" ? "Unknown plan" : "Plus",
      connection: "ChatGPT",
      search,
    });
    expect(groupAccounts(rows, "subscription", describe)).toEqual([
      ["Plus", ["first", "second"]],
      ["Unknown plan", ["other"]],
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
it("keeps a spending cap from hiding available requests on a mixed API account", () => {
  const budget = {
    id: "api:openrouter:key:usd",
    kind: "other",
    label: "Key budget",
    usedPercent: 100,
    apiQuota: { unit: "usd", limit: 10, remaining: 0, budgetScope: "openrouterPaid" },
  } as const;
  const requests = {
    ...budget,
    id: "api:openrouter:requests:vendor/b:free",
    label: "Requests",
    usedPercent: 20,
    modelIds: ["vendor/b:free"],
    apiQuota: { unit: "requests", limit: 100, remaining: 80 },
  } as const;
  const api = provider("acpRegistry");
  const usageLimits = { checkedAt: api.checkedAt, windows: [budget, requests] };
  expect(accountQuotaStatus(api, { ...api, usageLimits }, now)).toMatchObject({
    state: "partial",
    remainingPercent: null,
  });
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

const freeChatRow = (
  id: string,
  service: "kilo" | "zen" | "openrouter-free",
  models: readonly string[],
  update: Partial<ServerProvider> = {},
) => {
  const profile: ServerProvider = {
    ...provider("acpRegistry", id),
    models: models.map((slug) => ({ slug, name: slug, isCustom: true, capabilities: null })),
    usageHistory: { forecasts: [forecast], performance: [] },
    ...update,
  };
  return {
    ...account(profile),
    instance: {
      driver: profile.driver,
      accountTier: "free" as const,
      config: { directChat: { service } },
    },
  };
};

it("counts usable text routes apart from known runs, and shares anonymous blocks across duplicate profiles", () => {
  const models = ["alpha:free", "beta:free"];
  const first = freeChatRow("a", "kilo", models, {
    usageLimits: {
      checkedAt: a.checkedAt,
      windows: [
        {
          id: "one",
          label: "One",
          kind: "other",
          modelIds: ["alpha:free"],
          usedPercent: 100,
          resetsAt: new Date(now + 5_000).toISOString(),
        },
      ],
    },
  });
  const alias = freeChatRow("b", "kilo", models);
  const unsupported = freeChatRow("z", "zen", [], {
    models: [
      { slug: "big-pickle", name: "Inactive", isCustom: false, capabilities: null, isLegacy: true },
      {
        slug: "vector-free",
        name: "Embedding",
        isCustom: false,
        capabilities: null,
        supportsTextGeneration: false,
      },
      { slug: "paid", name: "Paid", isCustom: false, capabilities: null },
    ],
  });
  const result = forecastTotal([alias, first, unsupported], now).free;
  expect(result).toMatchObject({ models: 2, usable: 1, budgets: 2, missing: 2, remaining: null });
  expect(result.services).toContainEqual({
    label: "Kilo",
    models: 2,
    usable: 1,
    budgets: 1,
    missing: 1,
    remaining: null,
  });
  expect(forecastTotal([first, alias], now + 5_001).free).toMatchObject({
    usable: 2,
    models: 2,
    budgets: 1,
    remaining: 4,
  });
});

it("keeps live free routes separate from signed out, estimated cooldowns and independent logins", () => {
  const expired = freeChatRow("expired", "zen", ["big-pickle"], {
    auth: { status: "unauthenticated" },
  });
  const first = freeChatRow("first", "openrouter-free", ["org/m:free"], {
    auth: { status: "authenticated", email: "a@example.test" },
  });
  const second = freeChatRow("second", "openrouter-free", ["org/m:free"], {
    auth: { status: "authenticated", email: "b@example.test" },
  });
  const modelHold = freeChatRow("kilo", "kilo", ["a:free", "b:free"], {
    usageHistory: {
      forecasts: [{ ...forecast, scope: "model:a:free", remaining: 0, retryAt: now + 5_000 }],
      performance: [],
    },
  });
  expect(forecastTotal([expired, first, second, modelHold], now).free).toMatchObject({
    models: 4,
    usable: 2,
    budgets: 4,
    remaining: 8,
    missing: 2,
  });
  const budgetHold = {
    ...first,
    instance: { ...first.instance, usagePolicy: { sessionMaxUsedPercent: 90 } },
  };
  expect(forecastTotal([budgetHold], now).free).toMatchObject({
    models: 1,
    usable: 0,
    remaining: null,
  });
  expect(forecastTotal([budgetHold, second], now).free).toMatchObject({
    models: 1,
    usable: 1,
    remaining: 4,
  });
  expect(forecastTotal([modelHold], now + 5_001).free.usable).toBe(2);
});

it("groups expired Plus with Free and ignores the last plan after logout", () => {
  const snapshot = {
    ...provider("codex"),
    codexStatus: { account: { type: "chatgpt", planType: "plus" } },
    auth: { status: "authenticated", label: "ChatGPT Free Subscription", type: "chatgpt" },
  } satisfies ServerProvider;
  expect(accountLabels(snapshot).subscription).toBe("ChatGPT Free");
  expect(
    accountLabels({
      ...snapshot,
      auth: { ...snapshot.auth, status: "unauthenticated" },
    }).subscription,
  ).toBe("Unknown plan");
});
