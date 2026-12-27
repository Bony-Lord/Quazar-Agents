import {
  activeUsageWindow,
  usageAccountIndex,
  usageBudgetBlock,
} from "@t3tools/shared/usageLimits";
import { DELEGATED_QUOTA_HISTORY_MS } from "@t3tools/shared/delegatedQuota";
import {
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
  provider: "Провайдер",
  subscription: "Подписка",
  connection: "Подключение",
} as const;
const unknown = "Тариф неизвестен";
const tiers: Record<NonNullable<ProviderInstanceConfig["accountTier"]>, string> = {
  free: "Бесплатный",
  subscription: "Подписка",
  "paid-api": "Платный API",
  local: "Локальный",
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
  const raw = provider?.codexStatus?.account?.planType?.trim().toLowerCase();
  if (raw && Object.hasOwn(plans, raw)) return "ChatGPT " + plans[raw];
  const label = provider?.auth.label?.trim().replace(/\s+subscription$/iu, "");
  if (
    label &&
    /^(?:ChatGPT (?:Free|Go|Plus|Pro(?: 100| 200| 500)?|Business(?: Premium)?|Team|Enterprise|Edu(?: Plus| Pro)?)|Claude (?:Pro|Max(?: 5x| 20x)?|Team|Enterprise)|Gemini (?:Pro|Ultra))$/iu.test(
      label,
    )
  )
    return label;
  return undefined;
}

export function accountLabels(
  provider: ServerProvider | undefined,
  instance?: ProviderInstanceConfig,
  source?: ServerProvider,
) {
  const subscription =
    planOf(provider) ?? planOf(source) ?? tiers[instance?.accountTier ?? "unknown"];
  const driver = provider?.driver ?? instance?.driver;
  const config = instance?.config && typeof instance.config === "object" ? instance.config : {};
  const setup = "setupMode" in config ? config.setupMode : undefined;
  const direct =
    "directChat" in config && config.directChat && typeof config.directChat === "object"
      ? config.directChat
      : undefined;
  let connection = "Другое подключение";
  if (driver === "codex") {
    connection =
      setup === "managed" || provider?.auth.subscriptionSharing
        ? "ChatGPT · Sharing"
        : provider?.auth.type === "apiKey" || provider?.auth.type === "api_key"
          ? "Ключ API"
          : setup === "native" || provider?.auth.type === "chatgpt"
            ? "ChatGPT · Codex"
            : "Codex";
  } else if (isWebChatInstance(provider?.instanceId)) connection = "Веб-чат";
  else if (direct)
    connection =
      "service" in direct && direct.service === "loopback" ? "Локальный API" : "Прямой API";
  else if (provider?.auth.type === "direct" || provider?.auth.type === "apiKey")
    connection = "Прямой API";
  else if (instance?.accountTier === "local") connection = "Локальный";
  else if (driver === "acpRegistry") connection = "Агент ACP";
  else if (driver) connection = "CLI";
  return { subscription, connection };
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
      Number(a === unknown) - Number(b === unknown) || a.localeCompare(b, "ru", { numeric: true }),
  );
}

export const quotaStates = {
  ready: "В норме",
  estimated: "Есть прогноз",
  low: "Мало осталось",
  partial: "Часть моделей",
  limited: "Лимит исчерпан",
  unknown: "Нет данных",
  disabled: "Выключен",
  signIn: "Нужен вход",
  unavailable: "Недоступен",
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
  const global = windows.filter(
    (w) => !w.modelIds?.length && !w.providerIds?.length && !w.modelFamilies?.length,
  );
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
    windows.some((w) => w.usedPercent >= 100) ||
    estimates.some((f) => f.retryAt !== null && f.retryAt > now);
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
}

/** Forecast units are runs, even if an estimate was derived from token consumption.
 * Never add model-specific windows, percentages or repeated logins to a shared budget. */
export function forecastTotal(rows: readonly QuotaRow[], now: number) {
  const index = usageAccountIndex(rows.map((row) => row.source));
  const accounts = new Map<string, number | null>();
  const catalogs = new Map<string, number | null>();
  const models = new Set<string>();
  for (const { profile, source, instance } of rows) {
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
    if (service) {
      for (const { slug } of profile.models) {
        if (
          service === "openrouter-free"
            ? isFreeOpenRouterModel(slug)
            : isAnonymousFreeModel(service, slug)
        ) {
          models.add(service + "/" + slug);
        }
      }
    }
    // A keyed gateway with no stable identity can be listed but cannot add its quota.
    if (!key && !service) continue;
    const id = key ?? "unidentified:" + service;
    const pool = service ? catalogs : accounts;
    const { state, globalEstimate: estimate } = accountQuotaStatus(profile, source, now);
    if (
      !key ||
      !estimate ||
      estimate.cycles < 2 ||
      estimate.remaining === null ||
      (state !== "estimated" && state !== "low") ||
      profile.auth.status !== "authenticated" ||
      source.auth.status !== "authenticated" ||
      !source.enabled ||
      !source.installed ||
      source.status !== "ready" ||
      !isProviderAvailable(source) ||
      usageBudgetBlock(source, instance?.usagePolicy, now) ||
      (service &&
        !profile.models.some(({ slug }) =>
          service === "openrouter-free"
            ? isFreeOpenRouterModel(slug)
            : isAnonymousFreeModel(service, slug),
        ))
    ) {
      pool.set(id, null);
      continue;
    }
    const previous = pool.get(id);
    if (previous !== null) pool.set(id, Math.min(previous ?? Infinity, estimate.remaining));
  }
  const reliable = [...accounts.values()].filter((n): n is number => n !== null);
  const known = [...catalogs.values()].filter((n): n is number => n !== null);
  return {
    accounts: reliable.length,
    remaining: reliable.reduce((a, b) => a + b, 0),
    free: {
      models: models.size,
      budgets: catalogs.size,
      missing: catalogs.size - known.length,
      remaining: known.length ? known.reduce((a, b) => a + b, 0) : null,
    },
  };
}
