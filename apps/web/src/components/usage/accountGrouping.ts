import { uiText } from "~/i18n/uiText";
import { getI18nSnapshot } from "~/i18n/snapshot";
import {
  activeUsageWindow,
  isAccountUsageWindow,
  exhaustedUsageWindow,
  usageAccountIndex,
  usageBudgetBlock,
} from "@t3tools/shared/usageLimits";
import { quotaForecastForModel } from "@t3tools/shared/smartModelRouting";
import { DELEGATED_QUOTA_HISTORY_MS } from "@t3tools/shared/delegatedQuota";
import {
  FREE_CHAT_SERVICES,
  REMOTE_GATEWAYS,
  freeCatalogService,
  isAnonymousFreeModel,
  isFreeOpenRouterModel,
  isProviderAvailable,
  isWebChatInstance,
  type ServerProvider,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";

export type AccountGrouping = "provider" | "subscription" | "connection";
export const groupingChoices = {
  provider: "Provider",
  subscription: "Subscription",
  connection: "Connection",
} as const;
const unknown = "Unknown plan";
const tiers: Record<NonNullable<ProviderInstanceConfig["accountTier"]>, string> = {
  free: "Free",
  subscription: "Subscription",
  "paid-api": "Paid API",
  local: "Local",
  unknown,
};
const plans: Readonly<Record<string, string>> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro 200",
  prolite: "Pro 100",
  promax: "Pro 500",
  team: "Business",
  business: "Business",
  self_serve_business_prolite: "Business Premium",
  self_serve_business_usage_based: "Business",
  enterprise: "Enterprise",
  enterprise_cbp_automation: "Enterprise",
  enterprise_cbp_usage_based: "Enterprise",
  ent26: "Enterprise",
  edu: "Edu",
  edu_plus: "Edu Plus",
  edu_pro: "Edu Pro",
};
function planOf(provider: ServerProvider | undefined) {
  if (!provider || provider.auth.status === "unauthenticated") return undefined;
  // Usage updates can replace the label between full account refreshes.
  const label = provider?.auth.label?.trim().replace(/\s+subscription$/iu, "");
  if (
    label &&
    /^(?:ChatGPT (?:Free|Go|Plus|Pro(?: 100| 200| 500)?|Business(?: Premium)?|Team|Enterprise|Edu(?: Plus| Pro)?)|Claude (?:Pro|Max(?: 5x| 20x)?|Team|Enterprise)|Gemini (?:Pro|Ultra))$/iu.test(
      label,
    )
  )
    return label;
  const raw = provider.codexStatus?.account?.planType?.trim().toLowerCase();
  return raw && Object.hasOwn(plans, raw) ? "ChatGPT " + plans[raw] : undefined;
}

export function accountLabels(
  provider: ServerProvider | undefined,
  instance?: ProviderInstanceConfig,
  source?: ServerProvider,
) {
  const subscription =
    planOf(source) ?? planOf(provider) ?? uiText(tiers[instance?.accountTier ?? "unknown"]);
  const driver = provider?.driver ?? instance?.driver;
  const config = instance?.config && typeof instance.config === "object" ? instance.config : {};
  const setup = "setupMode" in config ? config.setupMode : undefined;
  const direct =
    "directChat" in config && config.directChat && typeof config.directChat === "object"
      ? config.directChat
      : undefined;
  let connection = "Other connection";
  if (driver === "codex") {
    connection =
      setup === "managed" || provider?.auth.subscriptionSharing
        ? "ChatGPT · Sharing"
        : provider?.auth.type === "apiKey" || provider?.auth.type === "api_key"
          ? "API key"
          : setup === "native" || provider?.auth.type === "chatgpt"
            ? "ChatGPT · Codex"
            : "Codex";
  } else if (isWebChatInstance(provider?.instanceId)) connection = "Web chat";
  else if (direct)
    connection = "service" in direct && direct.service === "loopback" ? "Local API" : "Direct API";
  else if (provider?.auth.type === "direct" || provider?.auth.type === "apiKey")
    connection = "Direct API";
  else if (instance?.accountTier === "local") connection = "Local";
  else if (driver === "acpRegistry") connection = "ACP agent";
  else if (driver) connection = "CLI";
  return { subscription, connection: uiText(connection) };
}

/** Group only for presentation. Provider mutation and budget keys stay unchanged. */
export function groupAccounts<T>(
  items: readonly T[],
  mode: AccountGrouping,
  describe: (item: T) => {
    provider: string;
    subscription: string;
    connection: string;
    search: string;
  },
  query = "",
) {
  const filter = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const labels = describe(item);
    const haystack = Object.values(labels).join(" ").toLocaleLowerCase();
    if (!filter.every((word) => haystack.includes(word))) continue;
    const label = labels[mode];
    const group = groups.get(label);
    if (group) group.push(item);
    else groups.set(label, [item]);
  }
  return [...groups].sort(
    ([a], [b]) =>
      Number(a === uiText(unknown)) - Number(b === uiText(unknown)) ||
      a.localeCompare(b, getI18nSnapshot().locale, { numeric: true }),
  );
}

export const quotaStates = {
  ready: "Healthy",
  estimated: "Estimate available",
  low: "Low remaining quota",
  partial: "Some models",
  limited: "Usage limit reached",
  unknown: "No data",
  disabled: "Disabled",
  signIn: "Sign-in required",
  unavailable: "Unavailable",
} as const;
export type QuotaState = keyof typeof quotaStates;

export function accountQuotaStatus(profile: ServerProvider, source: ServerProvider, now: number) {
  const limits = source.usageLimits;
  const age = limits ? now - Date.parse(limits.checkedAt) : Infinity;
  const measured = age >= 0 && age < 600000 && !limits?.unavailable;
  const windows = profile.enabled
    ? (limits?.windows ?? []).filter(
        (window) =>
          activeUsageWindow(window, now) &&
          (window.observedUntil !== undefined || !limits?.unavailable),
      )
    : [];
  const global = windows.filter(isAccountUsageWindow);
  const percentages = measured
    ? global.filter((w) => !w.observedUntil).map((w) => 100 - w.usedPercent)
    : [];
  const remainingPercent = percentages.length ? Math.min(...percentages) : null;
  const history = profile.usageHistory ?? source.usageHistory;
  const forecasts = (history?.forecasts ?? []).filter(
    (f) => f.lastAt <= now && now - f.lastAt <= DELEGATED_QUOTA_HISTORY_MS,
  );
  const estimates =
    profile.enabled && remainingPercent === null
      ? forecasts
          .filter((f) => !windows.some((w) => w.observedUntil && w.id === "observed:" + f.scope))
          .map((f) => (f.retryAt !== null && f.retryAt <= now ? { ...f, remaining: null } : f))
      : [];
  const globalEstimate = estimates.find((f) => f.scope === "account");
  const limited =
    global.some((w) => w.usedPercent >= 100) ||
    limits?.zeroSpendCap ||
    !!(globalEstimate?.retryAt && globalEstimate.retryAt > now);
  const partial =
    windows.some(
      (w) => w.usedPercent >= 100 && (w.apiQuota?.unit !== "usd" || w.apiQuota.budgetScope),
    ) || estimates.some((f) => f.retryAt !== null && f.retryAt > now);
  const resetTimes = [
    ...windows.map((w) => Date.parse(w.resetsAt ?? w.observedUntil ?? "")),
    ...estimates.map((f) => f.retryAt ?? 0),
  ].filter((t) => t > now);
  const low =
    (remainingPercent !== null && remainingPercent <= 15) ||
    estimates.some((f) => f.remaining !== null && f.remaining <= 1);
  const state: QuotaState = !profile.enabled
    ? "disabled"
    : profile.auth.status === "unauthenticated"
      ? "signIn"
      : limited
        ? "limited"
        : profile.status !== "ready" || !isProviderAvailable(profile)
          ? "unavailable"
          : partial
            ? "partial"
            : low
              ? "low"
              : remainingPercent !== null || (measured && windows.length)
                ? "ready"
                : estimates.some((f) => f.remaining !== null)
                  ? "estimated"
                  : "unknown";
  return {
    state,
    remainingPercent,
    windows,
    estimates,
    measured,
    stale: !measured && windows.some((w) => !w.observedUntil),
    resetAt: resetTimes.length ? Math.min(...resetTimes) : null,
    globalEstimate,
  };
}

interface QuotaRow {
  readonly profile: ServerProvider;
  readonly source: ServerProvider;
  readonly instance?: ProviderInstanceConfig | undefined;
  readonly status?: ReturnType<typeof accountQuotaStatus>;
}

type Catalog = NonNullable<ReturnType<typeof freeCatalogService>>;
interface FreeBudget {
  readonly service: Catalog;
  readonly reports: QuotaRow[];
  readonly models: Set<string>;
  readonly ready: Set<string>;
}

/** Quota windows follow the account. A model can still be available through a
 * different account, but another alias of the same account cannot clear a block. */
function summarizeFreeCatalogs(
  catalogs: ReadonlyMap<string, FreeBudget>,
  estimates: ReadonlyMap<string, number | null>,
  now: number,
) {
  const groups = new Map<
    Catalog,
    {
      models: Set<string>;
      usable: Set<string>;
      budgets: number;
      missing: number;
      remaining: number;
    }
  >();
  for (const [id, budget] of catalogs) {
    const group = groups.get(budget.service) ?? {
      models: new Set<string>(),
      usable: new Set<string>(),
      budgets: 0,
      missing: 0,
      remaining: 0,
    };
    groups.set(budget.service, group);
    group.budgets++;
    for (const slug of budget.models) group.models.add(slug);
    let usable = false;
    for (const slug of budget.ready) {
      if (
        budget.reports.some(({ profile, source }) => {
          if (source.usageLimits?.zeroSpendCap || exhaustedUsageWindow(source, now, slug))
            return true;
          const retry = quotaForecastForModel(profile, slug, now, source)?.retryAt;
          return retry != null && retry > now;
        })
      )
        continue;
      group.usable.add(slug);
      usable = true;
    }
    const estimate = estimates.get(id);
    if (!usable || estimate == null) group.missing++;
    else group.remaining += estimate;
  }
  const services = Array.from(groups, ([service, g]) => ({
    label:
      service === "openrouter-free"
        ? REMOTE_GATEWAYS[service].label
        : FREE_CHAT_SERVICES[service].label,
    models: g.models.size,
    usable: g.usable.size,
    budgets: g.budgets,
    missing: g.missing,
    remaining: g.missing === g.budgets ? null : g.remaining,
  })).sort((a, b) => a.label.localeCompare(b.label));
  return {
    services,
    models: services.reduce((sum, s) => sum + s.models, 0),
    usable: services.reduce((sum, s) => sum + s.usable, 0),
    budgets: services.reduce((sum, s) => sum + s.budgets, 0),
    missing: services.reduce((sum, s) => sum + s.missing, 0),
    remaining: services.some((s) => s.remaining !== null)
      ? services.reduce((sum, s) => sum + (s.remaining ?? 0), 0)
      : null,
  };
}

/** Forecast units are runs, even if an estimate was derived from token consumption.
 * Never add model-specific windows, percentages or repeated logins to a shared budget. */
export function forecastTotal(rows: readonly QuotaRow[], now: number) {
  const index = usageAccountIndex(rows.map((row) => row.source));
  const accounts = new Map<string, number | null>();
  const catalogEstimates = new Map<string, number | null>();
  const catalogs = new Map<string, FreeBudget>();
  for (const row of rows) {
    const { profile, source, instance } = row;
    if (
      !profile.enabled ||
      !profile.installed ||
      profile.hidden ||
      instance?.enabled === false ||
      instance?.hidden ||
      instance?.freeAccountPaused ||
      (instance?.expiresAt && Date.parse(instance.expiresAt) <= now)
    )
      continue;
    const service = freeCatalogService(instance);
    const anonymous = service === "kilo" || service === "zen";
    const key = anonymous ? service : index.key(source);
    // A keyed gateway with no stable identity can be listed but cannot add its quota.
    if (!key && !service) continue;
    const id = service ? service + ":" + (key ?? "unidentified") : key!;
    const pool = service ? catalogEstimates : accounts;
    const { state, globalEstimate: estimate } =
      row.status ?? accountQuotaStatus(profile, source, now);
    const ready =
      profile.auth.status === "authenticated" &&
      source.auth.status === "authenticated" &&
      source.enabled &&
      source.installed &&
      !source.hidden &&
      source.status === "ready" &&
      isProviderAvailable(source) &&
      profile.status === "ready" &&
      isProviderAvailable(profile) &&
      !profile.usageLimits?.zeroSpendCap;
    if (service) {
      let budget = catalogs.get(id);
      if (!budget) {
        budget = { service, models: new Set(), ready: new Set(), reports: [] };
        catalogs.set(id, budget);
      }
      budget.reports.push(row);
      for (const model of profile.models) {
        const { slug } = model;
        if (
          model.isLegacy ||
          model.supportsTextGeneration === false ||
          !(service === "openrouter-free"
            ? isFreeOpenRouterModel(slug)
            : isAnonymousFreeModel(service, slug))
        )
          continue;
        budget.models.add(slug);
        if (ready && !usageBudgetBlock(source, instance?.usagePolicy, now, slug))
          budget.ready.add(slug);
      }
    }
    if (
      !key ||
      !estimate ||
      estimate.cycles < 2 ||
      estimate.remaining === null ||
      (state !== "estimated" && state !== "low") ||
      !ready ||
      usageBudgetBlock(source, instance?.usagePolicy, now)
    ) {
      pool.set(id, null);
      continue;
    }
    const previous = pool.get(id);
    if (previous !== null) pool.set(id, Math.min(previous ?? Infinity, estimate.remaining));
  }
  const reliable = [...accounts.values()].filter((n): n is number => n !== null);
  return {
    accounts: reliable.length,
    remaining: reliable.reduce((a, b) => a + b, 0),
    free: summarizeFreeCatalogs(catalogs, catalogEstimates, now),
  };
}
