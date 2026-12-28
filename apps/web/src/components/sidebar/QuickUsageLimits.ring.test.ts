import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildUsageRing,
  distinctUsageWindows,
  formatUsagePercent,
  stepUsageRingSelection,
  usageRemainingPercent,
  usageRingLayout,
  usageWindowPercentLabel,
  usageWindowSummary,
} from "./QuickUsageLimits.ring";

const now = Date.parse("2026-12-23T12:00:00Z");

function usageWindow(
  overrides: Partial<ServerProviderUsageWindow> = {},
): ServerProviderUsageWindow {
  return {
    id: "primary",
    kind: "session",
    label: "Primary",
    windowDurationMins: 300,
    usedPercent: 25,
    ...overrides,
  };
}

function dash(visible: number): string {
  const value = Math.min(100, Math.max(0, Math.round(visible * 1000) / 1000));
  if (value >= 100) return "100 100";
  if (value <= 0) return "0 100";
  return `${value} ${Math.round((100 - value) * 1000) / 1000}`;
}

describe("quick usage ring readings", () => {
  it("reads exact API balances alongside percentages, separately for each model and unit", () => {
    const dollars = usageWindow({
      id: "samp",
      label: "SAMP budget",
      kind: "other",
      usedPercent: 75,
      apiQuota: { unit: "usd", limit: 2.5, remaining: 0.625 },
    });
    const tokens = usageWindow({
      id: "tokens",
      label: "Tokens",
      kind: "other",
      usedPercent: 50,
      windowDurationMins: 1,
      modelIds: ["my-model"],
      apiQuota: { unit: "tokens", limit: 800, remaining: 400 },
    });
    const ring = buildUsageRing([dollars, tokens], now);
    expect(ring.summary).toContain("$0.625 / $2.50");
    expect(ring.summary).toContain("25.0%");
    expect(ring.summary).toContain("Tokens per minute · my-model");
    expect(ring.summary).toContain("400 / 800");
  });
  it("rounds remaining quota to tenths, clamps ranges, and reports unknown readings", () => {
    expect(usageRemainingPercent(usageWindow({ usedPercent: 27.25 }))).toBe(72.8);
    expect(usageRemainingPercent(usageWindow({ usedPercent: 33.33 }))).toBe(66.7);
    expect(usageRemainingPercent(usageWindow({ usedPercent: 0 }))).toBe(100);
    expect(usageRemainingPercent(usageWindow({ usedPercent: 100 }))).toBe(0);
    expect(usageRemainingPercent(usageWindow({ usedPercent: 150 }))).toBe(0);
    expect(usageRemainingPercent(usageWindow({ usedPercent: -5 }))).toBe(100);
    expect(formatUsagePercent(66.7)).toBe("66.7%");
    expect(usageWindowPercentLabel(usageWindow({ usedPercent: 0 }))).toBe("100.0%");
    expect(usageWindowPercentLabel(usageWindow({ usedPercent: 100 }))).toBe("0.0%");

    const unknown = usageWindow({ usedPercent: Number.NaN });
    expect(usageRemainingPercent(unknown)).toBeNull();
    expect(usageWindowPercentLabel(unknown)).toBe("no data");
    expect(usageWindowSummary(unknown)).toBe("5-hour limit · no data");
    expect(
      usageRemainingPercent(usageWindow({ usedPercent: undefined as unknown as number })),
    ).toBeNull();
  });

  it("keeps each active distinct window once in quota order", () => {
    const raw = [
      usageWindow({ id: "monthly", kind: "monthly", label: "Месячный лимит", usedPercent: 20 }),
      usageWindow({ id: "credits", kind: "other", label: "Кредиты", usedPercent: 55.5 }),
      usageWindow({ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 40 }),
      usageWindow({ id: "primary", kind: "session", usedPercent: 27.25 }),
      usageWindow({
        id: "six-hour",
        kind: "session",
        label: "6-часовой",
        windowDurationMins: 360,
        usedPercent: 50,
      }),
      usageWindow({ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 90 }),
      usageWindow({
        id: "expired",
        kind: "other",
        observedUntil: new Date(now).toISOString(),
        usedPercent: 10,
      }),
      usageWindow({ id: "invalid-expiry", kind: "other", observedUntil: "not-a-date" }),
      usageWindow({
        id: "still-observed",
        kind: "other",
        label: "Другой лимит",
        observedUntil: new Date(now + 1).toISOString(),
        usedPercent: 10,
      }),
    ];

    const ordered = distinctUsageWindows(raw, now);
    expect(ordered.map((window) => window.id)).toEqual([
      "primary",
      "six-hour",
      "weekly",
      "monthly",
      "credits",
      "still-observed",
    ]);
    expect(ordered.find((window) => window.id === "weekly")?.usedPercent).toBe(40);

    const ring = buildUsageRing(raw, now);
    expect(ring.divisions.map((division) => division.id)).toEqual(
      ordered.map((window) => window.id),
    );
    expect(ring.divisions.map((division) => division.label)).toEqual([
      "5-hour limit",
      "Session",
      "Weekly limit",
      "Месячный лимит",
      "Кредиты",
      "Другой лимит",
    ]);
  });

  it("lets a fresh duplicate survive after an expired copy of the same window", () => {
    const revived = distinctUsageWindows(
      [
        usageWindow({
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 100,
          observedUntil: new Date(now - 1).toISOString(),
        }),
        usageWindow({ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 40 }),
      ],
      now,
    );
    expect(revived).toHaveLength(1);
    expect(revived[0]?.usedPercent).toBe(40);
  });

  it("handles unknown and all-expired readings without inventing quota", () => {
    const unknown = buildUsageRing(
      [usageWindow({ usedPercent: undefined as unknown as number })],
      now,
    );
    expect(unknown.divisions).toHaveLength(1);
    expect(unknown.divisions[0]).toMatchObject({
      id: "primary",
      known: false,
      remainingPercent: null,
      percentLabel: "no data",
      fillDasharray: null,
      trackDasharray: "100 100",
    });
    expect(unknown.hasKnownValues).toBe(false);
    expect(unknown.summary).toBe("5-hour limit · no data");

    const mixed = buildUsageRing(
      [
        unknown.windows[0]!,
        usageWindow({ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 20 }),
      ],
      now,
    );
    expect(mixed.hasKnownValues).toBe(true);
    expect(mixed.divisions[0]?.fillDasharray).toBeNull();
    expect(mixed.divisions[1]?.summary).toBe("Weekly limit · 80.0% remaining");

    const none = buildUsageRing(
      [usageWindow({ id: "expired", observedUntil: new Date(now - 1000).toISOString() })],
      now,
    );
    expect(none.divisions).toEqual([]);
    expect(none.hasKnownValues).toBe(false);
    expect(none.summary).toBe("No usage data");
    expect(none.description).toBe("No usage data");
    expect(none.layout).toMatchObject({ divisions: 0, size: "size-8", radius: 14 });
  });
});

describe("quick usage ring geometry", () => {
  it("adapts size, gap, and stroke width to division count at a constant radius", () => {
    expect(usageRingLayout(0)).toMatchObject({
      divisions: 0,
      size: "size-8",
      sizePixels: 32,
      radius: 14,
      gapDegrees: 0,
      spanDegrees: 0,
      strokeWidth: 2.7,
    });
    expect(usageRingLayout(1)).toMatchObject({
      divisions: 1,
      size: "size-8",
      sizePixels: 32,
      radius: 14,
      gapDegrees: 0,
      spanDegrees: 360,
      strokeWidth: 2.7,
    });
    expect(usageRingLayout(2)).toMatchObject({
      size: "size-8",
      sizePixels: 32,
      radius: 14,
      gapDegrees: 24,
      spanDegrees: 156,
      strokeWidth: 2.7,
    });
    expect(usageRingLayout(3)).toMatchObject({
      size: "size-9",
      sizePixels: 36,
      radius: 14,
      gapDegrees: 22,
      strokeWidth: 2.5,
    });
    expect(usageRingLayout(3).spanDegrees).toBeCloseTo(98);
    expect(usageRingLayout(4)).toMatchObject({
      size: "size-9",
      sizePixels: 36,
      radius: 14,
      gapDegrees: 22,
      strokeWidth: 2.5,
    });
    expect(usageRingLayout(4).spanDegrees).toBeCloseTo(68);
    expect(usageRingLayout(5)).toMatchObject({
      size: "size-10",
      sizePixels: 40,
      radius: 14,
      gapDegrees: 16,
      strokeWidth: 2.2,
    });
    expect(usageRingLayout(8)).toMatchObject({
      size: "size-10",
      sizePixels: 40,
      radius: 14,
      gapDegrees: 14,
      strokeWidth: 1.9,
    });
    for (const count of [0, 1, 2, 3, 4, 5, 8, 12]) {
      expect(usageRingLayout(count).radius).toBe(14);
    }
  });

  it("draws equal divisions on one radius and fills each from its start clockwise", () => {
    const ring = buildUsageRing(
      [
        usageWindow({ id: "primary", usedPercent: 40 }),
        usageWindow({ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 100 }),
        usageWindow({ id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 25 }),
      ],
      now,
    );
    const spanPercent = (ring.layout.spanDegrees / 360) * 100;
    const [session, weekly, monthly] = ring.divisions;
    const first = session!;
    const second = weekly!;
    const third = monthly!;

    expect(ring.layout).toMatchObject({ divisions: 3, radius: 14, gapDegrees: 22 });
    expect(new Set(ring.divisions.map((division) => division.trackDasharray)).size).toBe(1);
    expect(first.startAngle).toBeCloseTo(-90 + ring.layout.gapDegrees / 2);
    expect(first.rotation).toBeCloseTo(first.startAngle);
    expect(second.startAngle).toBeCloseTo(
      first.startAngle + ring.layout.spanDegrees + ring.layout.gapDegrees,
    );
    expect(third.startAngle).toBeCloseTo(
      second.startAngle + ring.layout.spanDegrees + ring.layout.gapDegrees,
    );
    expect(third.endAngle).toBeCloseTo(270 - ring.layout.gapDegrees / 2);
    for (const division of ring.divisions) {
      expect(division.endAngle - division.startAngle).toBeCloseTo(ring.layout.spanDegrees);
      expect(division.spanPercent).toBeCloseTo(spanPercent);
      expect(division.trackDasharray).toBe(dash(spanPercent));
    }

    expect(first).toMatchObject({
      known: true,
      remainingPercent: 60,
      percentLabel: "60.0%",
      summary: "5-hour limit · 60.0% remaining",
      fillDasharray: dash(spanPercent * 0.6),
    });
    expect(second).toMatchObject({
      known: true,
      remainingPercent: 0,
      percentLabel: "0.0%",
      fillDasharray: null,
    });
    expect(third.fillDasharray).toBe(dash(spanPercent * 0.75));
    expect(ring.hasKnownValues).toBe(true);
    expect(ring.summary).toBe(
      "5-hour limit · 60.0% remaining · Weekly limit · 0.0% remaining · Monthly · 75.0% remaining",
    );
    expect(ring.description).toBe(
      "5-hour limit · 60.0% remaining. Weekly limit · 0.0% remaining. Monthly · 75.0% remaining",
    );
  });

  it("uses a full circumference for one window, with empty and full edge cases", () => {
    const partial = buildUsageRing([usageWindow({ usedPercent: 40 })], now);
    expect(partial.layout).toMatchObject({
      divisions: 1,
      gapDegrees: 0,
      spanDegrees: 360,
      radius: 14,
    });
    expect(partial.divisions[0]).toMatchObject({
      startAngle: -90,
      endAngle: 270,
      rotation: -90,
      trackDasharray: "100 100",
      fillDasharray: "60 40",
      percentLabel: "60.0%",
    });

    const empty = buildUsageRing([usageWindow({ usedPercent: 100 })], now);
    expect(empty.divisions[0]?.fillDasharray).toBeNull();
    expect(empty.divisions[0]?.known).toBe(true);

    const full = buildUsageRing([usageWindow({ usedPercent: 0 })], now);
    expect(full.divisions[0]?.fillDasharray).toBe("100 100");
  });
});

describe("quick usage ring keyboard selection", () => {
  it("preserves the two-window mapping and cycles through every division", () => {
    const two = buildUsageRing(
      [
        usageWindow({ id: "primary" }),
        usageWindow({ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 100 }),
      ],
      now,
    );
    const ids = two.divisions.map((division) => division.id);
    expect(stepUsageRingSelection(ids, null, "ArrowLeft")).toBe("primary");
    expect(stepUsageRingSelection(ids, null, "ArrowRight")).toBe("weekly");
    expect(stepUsageRingSelection(ids, "primary", "ArrowRight")).toBe("weekly");
    expect(stepUsageRingSelection(ids, "weekly", "ArrowRight")).toBe("primary");
    expect(stepUsageRingSelection(ids, "primary", "ArrowLeft")).toBe("weekly");
    expect(stepUsageRingSelection(ids, "weekly", "ArrowLeft")).toBe("primary");

    const three = ["a", "b", "c"];
    expect(stepUsageRingSelection(three, null, "ArrowLeft")).toBe("a");
    expect(stepUsageRingSelection(three, null, "ArrowRight")).toBe("c");
    expect(stepUsageRingSelection(three, "a", "ArrowRight")).toBe("b");
    expect(stepUsageRingSelection(three, "c", "ArrowRight")).toBe("a");
    expect(stepUsageRingSelection(three, "a", "ArrowLeft")).toBe("c");
    expect(stepUsageRingSelection(three, "missing", "ArrowRight")).toBe("c");
    expect(stepUsageRingSelection([], null, "ArrowRight")).toBeNull();
  });
});
