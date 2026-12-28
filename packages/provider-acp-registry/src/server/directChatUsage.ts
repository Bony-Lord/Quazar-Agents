import type {
  DirectChatApi,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { activeUsageWindow } from "@t3tools/shared/usageLimits";

type Unit = NonNullable<ServerProviderUsageWindow["apiQuota"]>["unit"];
export type DirectChatUsageHandler = (report: ServerProviderUsageLimits) => Promise<void> | void;
type DirectChatReading = ServerProviderUsageLimits & { readonly clearedId?: string };

const DAY = 86_400_000;
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

function amount(value: unknown): number | undefined {
  if (typeof value === "string" && value.length <= 40 && /^\d+(?:\.\d+)?$/u.test(value.trim()))
    value = Number(value);
  return typeof value === "number" && value >= 0 && value <= Number.MAX_SAFE_INTEGER
    ? value
    : undefined;
}

function futureTime(timestamp: number, now: number) {
  return timestamp > now && timestamp <= now + 32 * DAY ? iso(Math.ceil(timestamp)) : undefined;
}

export function retryAfterTime(value: string | null, now: number) {
  if (!value) return undefined;
  const seconds = amount(value);
  return futureTime(seconds !== undefined ? now + seconds * 1000 : Date.parse(value), now);
}

// OpenAI/Groq use durations, other gateways return epoch seconds, milliseconds or ISO 8601.
function resetTime(value: string | null, now: number) {
  if (!value || value.length > 64) return undefined;
  const n = amount(value);
  if (n !== undefined) return futureTime(n >= 1e12 ? n : n >= 1e9 ? n * 1000 : now + n * 1000, now);
  if (/^\d{4}-\d\d-\d\dT/iu.test(value)) return futureTime(Date.parse(value), now);
  const factors = { d: DAY, h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  let elapsed = 0;
  let index = 0;
  for (const match of value.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/gu)) {
    if (match.index !== index) return undefined;
    index += match[0].length;
    elapsed += Number(match[1]) * factors[match[2] as keyof typeof factors];
  }
  return index === value.length ? futureTime(now + elapsed, now) : undefined;
}

function quotaWindow(input: {
  id: string;
  label: string;
  unit: Unit;
  budgetScope?: NonNullable<ServerProviderUsageWindow["apiQuota"]>["budgetScope"];
  limit: unknown;
  remaining: unknown;
  now: number;
  model?: string | undefined;
  reset?: string | undefined;
  duration?: number | undefined;
}): ServerProviderUsageWindow[] {
  const { unit, model, reset, duration } = input;
  const limit = amount(input.limit);
  const remaining = amount(input.remaining);
  if (
    !limit ||
    remaining === undefined ||
    remaining > limit ||
    (unit !== "usd" && (!Number.isInteger(remaining) || !Number.isInteger(limit)))
  )
    return [];
  return [
    {
      id: input.id + (model ? ":" + model : ""),
      kind: "other",
      label: input.label,
      ...(model ? { modelIds: [model] } : {}),
      observedAt: iso(input.now),
      apiQuota: {
        unit,
        limit,
        remaining,
        ...(input.budgetScope ? { budgetScope: input.budgetScope } : {}),
      },
      usedPercent:
        remaining === 0 ? 100 : Math.min(99.99999999999999, (1 - remaining / limit) * 100),
      ...(reset ? { resetsAt: reset } : {}),
      ...(duration ? { windowDurationMins: duration } : {}),
    },
  ];
}

const rateUnits = [
  ["requests", "requests", "Requests"],
  ["tokens", "tokens", "Tokens"],
  ["input-tokens", "inputTokens", "Input tokens"],
  ["output-tokens", "outputTokens", "Output tokens"],
] as const;

function fixedWindow(headers: Headers) {
  const rate = headers.get("ratelimit");
  const policy = headers.get("ratelimit-policy");
  if (!rate || !policy || rate.length > 200 || policy.length > 200) return undefined;
  const current = /^"([^"]+)";\s*r=(\d+);\s*t=(\d+)$/iu.exec(rate);
  const cap = /^(?:"fixed window";\s*)?"([^"]+)";\s*q=(\d+);\s*w=(\d+)$/iu.exec(policy);
  if (!current || !cap || current[1] !== cap[1]) return undefined;
  const seconds = Number(cap[3]);
  if (seconds <= 0 || seconds > (32 * DAY) / 1000 || Number(current[3]) > seconds) return undefined;
  return {
    limit: cap[2],
    remaining: current[2],
    reset: current[3]!,
    duration: seconds % 60 === 0 ? seconds / 60 : undefined,
  };
}

export function directChatUsage(
  headers: Headers,
  service: DirectChatApi["service"],
  model: string | undefined,
  now: number,
  retryAt?: string,
): DirectChatReading {
  const windows: ServerProviderUsageWindow[] = [];
  if (service === "samp") {
    const remaining = headers.get("x-seen-remaining-usd");
    windows.push(
      ...quotaWindow({
        id: "api:samp:usd",
        label: "SAMP budget",
        unit: "usd",
        budgetScope: "account",
        limit: headers.get("x-seen-limit-usd"),
        remaining,
        now,
        reset: amount(remaining) === 0 ? retryAt : undefined,
      }),
    );
  }
  // The models endpoint can have its own rate limit. Never attribute it to completions.
  if (model) {
    const read = (prefix: string, suffix: string, unit: Unit, label: string, duration?: number) => {
      const remaining = headers.get(prefix + "remaining" + suffix);
      if (remaining === null) return;
      const reset = resetTime(headers.get(prefix + "reset" + suffix), now);
      windows.push(
        ...quotaWindow({
          id: "api:" + service + ":" + unit + (duration ? ":" + duration : ""),
          label,
          unit,
          limit: headers.get(prefix + "limit" + suffix),
          remaining,
          now,
          model,
          duration,
          reset: amount(remaining) === 0 ? (retryAt ?? reset) : reset,
        }),
      );
    };
    for (const [name, unit, label] of rateUnits) {
      const groq = service === "groq";
      read(
        "x-ratelimit-",
        "-" + name,
        unit,
        label,
        groq && unit === "requests" ? 1440 : groq && unit === "tokens" ? 1 : undefined,
      );
      read("anthropic-ratelimit-" + name + "-", "", unit, label);
      if (unit === "requests" || unit === "tokens") {
        for (const [suffix, minutes] of [
          ["minute", 1],
          ["hour", 60],
          ["day", 1440],
        ] as const)
          read("x-ratelimit-", "-" + name + "-" + suffix, unit, label, minutes);
      }
    }
    read("x-ratelimit-", "", "requests", "Requests");
    read("ratelimit-", "", "requests", "Requests");
    const policy = fixedWindow(headers);
    if (policy) {
      windows.push(
        ...quotaWindow({
          ...policy,
          id: "api:" + service + ":requests:fixed",
          unit: "requests",
          label: "Requests",
          now,
          model,
          reset: resetTime(policy.reset, now),
        }),
      );
    }
  }
  // Some endpoints expose both legacy and modern names for one counter.
  return { checkedAt: iso(now), windows: [...new Map(windows.map((w) => [w.id, w])).values()] };
}

export function openRouterKeyUsage(
  data: Record<string, unknown>,
  now: number,
): DirectChatReading | undefined {
  const id = "api:openrouter:key:usd";
  // Only an explicit null means this key has no spending cap. Missing fields are not a reset.
  if (data.limit === null && data.limit_remaining == null)
    return { checkedAt: iso(now), windows: [], clearedId: id };
  const period = data.limit_reset;
  const label =
    period === "daily"
      ? "Daily key budget"
      : period === "weekly"
        ? "Weekly key budget"
        : period === "monthly"
          ? "Monthly key budget"
          : "Key budget";
  const windows = quotaWindow({
    id,
    label,
    unit: "usd",
    budgetScope: "openrouterPaid",
    limit: data.limit,
    remaining: data.limit_remaining,
    now,
  });
  return windows.length ? { checkedAt: iso(now), windows } : undefined;
}

/** A response is a sparse reading for one model. Keep the timestamps of other meters. */
export function mergeDirectChatUsage(
  previous: ServerProviderUsageLimits | undefined,
  report: DirectChatReading,
): ServerProviderUsageLimits {
  const checkedAt =
    previous && previous.checkedAt > report.checkedAt ? previous.checkedAt : report.checkedAt;
  const now = Date.parse(checkedAt);
  const entries = new Map<string, ServerProviderUsageWindow>();
  for (const window of [...(previous?.windows ?? []), ...report.windows]) {
    if (window.id === report.clearedId && (window.observedAt ?? checkedAt) <= report.checkedAt)
      continue;
    if (!activeUsageWindow(window, now)) continue;
    const existing = entries.get(window.id);
    if (!existing || (existing.observedAt ?? "") <= (window.observedAt ?? ""))
      entries.set(window.id, window);
  }
  return { checkedAt, windows: [...entries.values()] };
}
