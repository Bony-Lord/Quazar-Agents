import { ProviderDriverKind, type ServerProviderUsageWindow } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { LimitWindows } from "./UsageLimits";

const now = Date.parse("2026-12-23T12:00:00Z");

function usageWindow(
  overrides: Partial<ServerProviderUsageWindow> = {},
): ServerProviderUsageWindow {
  return {
    id: "primary",
    kind: "session",
    label: "Primary",
    windowDurationMins: 300,
    usedPercent: 40,
    ...overrides,
  };
}

it("shows one weighted ring per window group and keeps the numeric rows instead of bars", async () => {
  await using screen = await render(
    <LimitWindows
      driver={ProviderDriverKind.make("codex")}
      now={now}
      windows={[
        usageWindow({ usedPercent: 40 }),
        usageWindow({ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 20 }),
        usageWindow({ id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 90 }),
      ]}
    />,
  );

  // One ring for the group, never one per row.
  const rings = screen.container.querySelectorAll('[role="img"]');
  expect(rings).toHaveLength(1);
  const ring = rings[0]!;
  expect(ring.getAttribute("aria-label")).toContain("5-hour limit · 60.0% remaining");
  expect(ring.getAttribute("aria-label")).toContain("Weekly limit · 80.0% remaining");
  expect(ring.getAttribute("aria-label")).toContain("Monthly · 10.0% remaining");

  // The rows keep the real remaining percentages as text.
  const text = screen.container.textContent ?? "";
  expect(text).toContain("60% left");
  expect(text).toContain("80% left");
  expect(text).toContain("10% left");

  // No competing bar meters for these limits.
  expect(screen.container.querySelectorAll("svg")).toHaveLength(1);
  expect(screen.container.querySelectorAll('[style*="width"]')).toHaveLength(0);

  // Weighted arcs: the weekly track takes a wider share than the 5-hour session.
  const tracks = [...ring.querySelectorAll("circle")]
    .map((circle) => circle.getAttribute("stroke-dasharray"))
    .filter((_, index) => index % 2 === 0);
  expect(tracks).toEqual(["8.167 91.833", "24.5 75.5", "49 51"]);
});

it("keeps unknown and exhausted readings inside the same ring design", async () => {
  await using screen = await render(
    <LimitWindows
      driver={ProviderDriverKind.make("codex")}
      now={now}
      windows={[
        usageWindow({ usedPercent: Number.NaN }),
        usageWindow({
          id: "reached",
          kind: "other",
          label: "Reaches",
          observedUntil: new Date(now + 60_000).toISOString(),
        }),
      ]}
    />,
  );

  // Still exactly one ring, with both states drawn inside it.
  expect(screen.container.querySelectorAll("svg")).toHaveLength(1);
  const ring = screen.container.querySelector('[role="img"]')!;
  expect(ring.getAttribute("aria-label")).toContain("Usage limit reached");
  expect(ring.getAttribute("aria-label")).toContain("no data");
  const text = screen.container.textContent ?? "";
  expect(text).toContain("Usage limit reached");
});
