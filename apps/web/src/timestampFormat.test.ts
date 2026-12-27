import { describe, expect, it } from "vite-plus/test";

import {
  formatChatTimestampTooltip,
  formatDayAwareTimestamp,
  formatRelativeElapsed,
  formatUpcomingTimestamp,
} from "./timestampFormat";

describe("chat timestamps", () => {
  it("uses the interface language for compact ages and dates without changing the clock", () => {
    expect(formatRelativeElapsed(0, "ru")).toEqual({ value: "только что", suffix: null });
    expect(formatRelativeElapsed(60_000, "ru")).toEqual({ value: "1 мин", suffix: "назад" });
    expect(formatRelativeElapsed(3_600_000, "ru")).toEqual({ value: "1 ч", suffix: "назад" });
    expect(formatRelativeElapsed(61 * 86_400_000, "ru-RU")).toEqual({
      value: "61 д",
      suffix: "назад",
    });
    expect(formatRelativeElapsed(86_400_000, "en")).toEqual({ value: "1d", suffix: "ago" });
    const instant = new Date(2026, 6, 2, 15, 30).toISOString();
    expect(formatChatTimestampTooltip(instant, "24-hour", "ru")).toContain("2 июля 2026");
    expect(formatChatTimestampTooltip(instant, "24-hour", "en")).toContain("2nd July 2026");
  });
});

describe("timestamps in an explicit time zone", () => {
  // 23:00 UTC on July 1 is 7 PM on July 1 in New York, whatever the host zone.
  const now = Date.parse("2026-07-01T23:00:00.000Z");
  const zone = "America/New_York";

  it("picks relative days from the calendar in that zone", () => {
    expect(formatUpcomingTimestamp("2026-07-02T00:30:00.000Z", "12-hour", now, zone)).not.toMatch(
      /tomorrow/,
    );
    expect(formatUpcomingTimestamp("2026-07-02T05:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^tomorrow at /,
    );
    expect(formatDayAwareTimestamp("2026-07-01T03:30:00.000Z", "12-hour", now, zone)).toMatch(
      /^yesterday at /,
    );
  });
});
