import { uiFormat, uiText } from "~/i18n/uiText";
import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { activeUsageWindow, apiQuotaLabel, formatApiQuota } from "@t3tools/shared/usageLimits";
import { getI18nSnapshot } from "~/i18n/snapshot";

export type UsageRingSize = "size-8" | "size-9" | "size-10";

export interface UsageRingLayout {
  readonly divisions: number;
  readonly size: UsageRingSize;
  readonly sizePixels: 32 | 36 | 40;
  readonly radius: 14;
  readonly strokeWidth: number;
  readonly gapDegrees: number;
}

export interface UsageRingDivision {
  readonly id: string;
  readonly window: ServerProviderUsageWindow;
  readonly label: string;
  readonly remainingPercent: number | null;
  readonly percentLabel: string;
  readonly summary: string;
  readonly known: boolean;
  readonly startAngle: number;
  readonly endAngle: number;
  /** Rotation for an SVG circle whose dash origin starts at 3 o'clock. */
  readonly rotation: number;
  readonly spanPercent: number;
  readonly trackDasharray: string;
  readonly fillDasharray: string | null;
}

export interface UsageRing {
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly divisions: readonly UsageRingDivision[];
  readonly layout: UsageRingLayout;
  readonly hasKnownValues: boolean;
  readonly summary: string;
  readonly description: string;
}

const DEFAULT_SUMMARY = "No usage data";

function usageWindowKey(window: ServerProviderUsageWindow): string {
  const id = typeof window.id === "string" ? window.id.trim() : "";
  if (id) return id;
  return `${window.kind}:${window.label}:${window.windowDurationMins ?? ""}:${window.resetsAt ?? ""}`;
}

function usageWindowRank(window: ServerProviderUsageWindow): number {
  switch (window.kind) {
    case "session":
      return window.windowDurationMins === 300 ? 0 : 1;
    case "weekly":
      return 2;
    case "monthly":
      return 3;
    default:
      return 4;
  }
}

function usageWindowLabel(window: ServerProviderUsageWindow): string {
  if (window.apiQuota) return apiQuotaLabel(window, uiText);
  if (window.kind === "weekly") return uiText("Weekly limit");
  if (window.kind === "session") {
    return window.windowDurationMins === 300 ? uiText("5-hour limit") : uiText("Session");
  }
  if (window.kind === "monthly") return window.label || uiText("Monthly limit");
  return window.label || uiText("Other limit");
}

/** Remaining quota clamped to 0..100 and rounded to tenths; null when the reading is unknown. */
export function usageRemainingPercent(window: ServerProviderUsageWindow): number | null {
  const used = window.usedPercent;
  if (typeof used !== "number" || !Number.isFinite(used)) return null;
  const remaining = 100 - Math.min(100, Math.max(0, used));
  return Math.round(remaining * 10) / 10;
}

export function formatUsagePercent(remainingPercent: number | null): string {
  return remainingPercent === null ? uiText("no data") : `${remainingPercent.toFixed(1)}%`;
}

export function usageWindowPercentLabel(window: ServerProviderUsageWindow): string {
  return formatUsagePercent(usageRemainingPercent(window));
}

export function usageWindowSummary(window: ServerProviderUsageWindow): string {
  const percent = usageRemainingPercent(window);
  const amount = formatApiQuota(window, getI18nSnapshot().locale);
  return [
    usageWindowLabel(window),
    amount,
    percent === null ? uiText("no data") : uiFormat("{0}% remaining", [percent.toFixed(1)]),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Keeps non-expired windows, drops duplicate ids (first fresh reading wins), and orders them
 * 5h, other sessions, weekly, monthly, then provider-specific windows.
 */
export function distinctUsageWindows(
  windows: readonly ServerProviderUsageWindow[],
  now: number,
): readonly ServerProviderUsageWindow[] {
  const seen = new Set<string>();
  const active: Array<{
    readonly window: ServerProviderUsageWindow;
    readonly index: number;
    readonly rank: number;
  }> = [];
  windows.forEach((window, index) => {
    if (!activeUsageWindow(window, now)) return;
    const key = usageWindowKey(window);
    if (seen.has(key)) return;
    seen.add(key);
    active.push({ window, index, rank: usageWindowRank(window) });
  });
  active.sort((left, right) => left.rank - right.rank || left.index - right.index);
  return active.map((entry) => entry.window);
}

export function usageRingLayout(count: number): UsageRingLayout {
  const divisions = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  const sizePixels: 32 | 36 | 40 = divisions <= 2 ? 32 : divisions <= 4 ? 36 : 40;
  const size: UsageRingSize =
    sizePixels === 32 ? "size-8" : sizePixels === 36 ? "size-9" : "size-10";
  const strokeWidth =
    divisions <= 2 ? 2.7 : divisions <= 4 ? 2.5 : divisions <= 6 ? 2.2 : divisions <= 8 ? 1.9 : 1.6;
  // Round caps extend each end by half the stroke, so the raw gap includes room for both caps.
  const baseGap =
    divisions <= 1
      ? 0
      : divisions === 2
        ? 24
        : divisions <= 4
          ? 22
          : divisions <= 6
            ? 16
            : divisions <= 8
              ? 14
              : 11;
  const gapDegrees = divisions <= 1 ? 0 : Math.min(baseGap, (360 / divisions) * 0.5);
  return { divisions, size, sizePixels, radius: 14, strokeWidth, gapDegrees };
}

/** Minutes a session-shaped window stands in for when the reading omits its duration. */
const SESSION_BASE_MINUTES = 300;
/** Share for a window whose kind or time window is unknown: a deterministic middle ground. */
const DEFAULT_WEIGHT = 2;
// Keep every arc readable at 32px, even when the real windows differ by orders of magnitude.
const MIN_WEIGHT = 0.5;
const MAX_WEIGHT = 6;

/**
 * Arc share for a window: the kind sets the tier (session < weekly < monthly) and the
 * time window scales within a tier. Unknown or missing kinds get a fixed default so the
 * layout stays deterministic across renders.
 */
export function usageWindowWeight(window: ServerProviderUsageWindow): number {
  const minutes =
    typeof window.windowDurationMins === "number" &&
    Number.isFinite(window.windowDurationMins) &&
    window.windowDurationMins > 0
      ? window.windowDurationMins
      : null;
  const weight =
    window.kind === "session"
      ? (minutes ?? SESSION_BASE_MINUTES) / SESSION_BASE_MINUTES
      : window.kind === "weekly"
        ? 3
        : window.kind === "monthly"
          ? 6
          : window.kind === "other" && minutes !== null
            ? minutes / SESSION_BASE_MINUTES
            : DEFAULT_WEIGHT;
  return Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, weight));
}

function roundDash(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function dashArray(visiblePercent: number): string {
  const visible = Math.min(100, Math.max(0, roundDash(visiblePercent)));
  if (visible >= 100) return "100 100";
  if (visible <= 0) return "0 100";
  return `${visible} ${roundDash(100 - visible)}`;
}

export function buildUsageRing(
  windows: readonly ServerProviderUsageWindow[],
  now: number,
): UsageRing {
  const ordered = distinctUsageWindows(windows, now);
  const layout = usageRingLayout(ordered.length);
  const weights = ordered.map((window) => usageWindowWeight(window));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const availableDegrees = Math.max(0, 360 - layout.gapDegrees * ordered.length);
  // Each division takes its weighted share of the arc left between the gaps.
  const spans = weights.map((weight) =>
    totalWeight > 0 ? (availableDegrees * weight) / totalWeight : 0,
  );
  let cursor = -90 + layout.gapDegrees / 2;
  const divisions = ordered.map((window, index): UsageRingDivision => {
    const remainingPercent = usageRemainingPercent(window);
    const known = remainingPercent !== null;
    const spanDegrees = spans[index] ?? 0;
    const startAngle = cursor;
    const endAngle = startAngle + spanDegrees;
    cursor = endAngle + layout.gapDegrees;
    const spanPercent = (spanDegrees / 360) * 100;
    const fillPercent = (spanPercent * (remainingPercent ?? 0)) / 100;
    return {
      id: usageWindowKey(window),
      window,
      label: usageWindowLabel(window),
      remainingPercent,
      percentLabel: formatUsagePercent(remainingPercent),
      summary: usageWindowSummary(window),
      known,
      startAngle,
      endAngle,
      rotation: startAngle,
      spanPercent,
      trackDasharray: dashArray(spanPercent),
      fillDasharray:
        remainingPercent !== null && remainingPercent > 0 ? dashArray(fillPercent) : null,
    };
  });
  const summaries = divisions.map((division) => division.summary);
  return {
    windows: ordered,
    divisions,
    layout,
    hasKnownValues: divisions.some((division) => division.known),
    summary: summaries.length > 0 ? summaries.join(" · ") : uiText(DEFAULT_SUMMARY),
    description: summaries.length > 0 ? summaries.join(". ") : uiText(DEFAULT_SUMMARY),
  };
}

export function stepUsageRingSelection(
  ids: readonly string[],
  current: string | null,
  key: "ArrowLeft" | "ArrowRight",
): string | null {
  const count = ids.length;
  if (count === 0) return null;
  const index = current === null ? -1 : ids.indexOf(current);
  if (index < 0) return key === "ArrowLeft" ? (ids[0] ?? null) : (ids[count - 1] ?? null);
  const delta = key === "ArrowRight" ? 1 : count - 1;
  return ids[(index + delta) % count] ?? null;
}
