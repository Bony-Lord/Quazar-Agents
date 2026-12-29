import type { ServerProviderUsageWindow } from "@t3tools/contracts";

import { uiFormat } from "~/i18n/uiText";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { buildUsageRing, type UsageRingSize } from "../sidebar/QuickUsageLimits.ring";

/** A window whose observation has lapsed reads as reached, not as data. */
export function usageWindowsExhausted(windows: readonly ServerProviderUsageWindow[]): boolean {
  return windows.some((window) => window.observedUntil !== undefined);
}

/**
 * The one ring shared by every surface that shows the same provider limit windows:
 * sidebar, composer banner, usage page and thread details. One ring per group — never
 * one per row — with the unknown and exhausted states drawn inside the same design.
 */
export function UsageRingMark({
  windows,
  now,
  size = "size-9",
  exhausted = false,
  className,
}: {
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly now: number;
  readonly size?: UsageRingSize;
  /** Tints the ring and centres the mark without leaving the ring design. */
  readonly exhausted?: boolean;
  readonly className?: string | undefined;
}) {
  const ring = buildUsageRing(windows, now);
  const empty = ring.divisions.length === 0;
  const summary = exhausted ? uiFormat("Usage limit reached · {0}", [ring.summary]) : ring.summary;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={summary}
            tabIndex={0}
            className={cn(
              "inline-flex shrink-0 cursor-default outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              size,
              className,
            )}
          />
        }
      >
        <svg className="size-full" viewBox="0 0 36 36" fill="none" aria-hidden>
          {empty ? (
            <circle
              cx="18"
              cy="18"
              r={ring.layout.radius}
              stroke="currentColor"
              strokeWidth={ring.layout.strokeWidth}
              className="text-muted-foreground/40"
            />
          ) : (
            ring.divisions.map((division) => (
              <g
                key={division.id}
                transform={`rotate(${division.rotation} 18 18)`}
                className={exhausted ? "text-warning" : undefined}
              >
                <circle
                  cx="18"
                  cy="18"
                  r={ring.layout.radius}
                  pathLength="100"
                  stroke="currentColor"
                  strokeWidth={ring.layout.strokeWidth}
                  strokeLinecap="round"
                  strokeDasharray={division.trackDasharray}
                  opacity={0.3}
                />
                {division.fillDasharray ? (
                  <circle
                    cx="18"
                    cy="18"
                    r={ring.layout.radius}
                    pathLength="100"
                    stroke="currentColor"
                    strokeWidth={ring.layout.strokeWidth}
                    strokeLinecap="round"
                    strokeDasharray={division.fillDasharray}
                  />
                ) : null}
              </g>
            ))
          )}
          {exhausted || !ring.hasKnownValues ? (
            <text
              x="18"
              y="23"
              textAnchor="middle"
              fill="currentColor"
              className={exhausted ? "text-base font-bold text-warning" : "text-base font-semibold"}
            >
              {exhausted ? "!" : "?"}
            </text>
          ) : null}
        </svg>
      </TooltipTrigger>
      <TooltipPopup side="top">{summary}</TooltipPopup>
    </Tooltip>
  );
}
