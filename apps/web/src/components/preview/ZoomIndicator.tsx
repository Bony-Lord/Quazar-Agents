import { useEffect, useRef, useState } from "react";
import { RotateCcwIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { uiText } from "~/i18n/uiText";
import { cn } from "~/lib/utils";

const HIDE_AFTER_MS = 1500;
const ZOOM_EPSILON = 0.001;

interface Props {
  zoomFactor: number;
  normalFactor?: number;
  onReset?: () => void;
}

export function ZoomIndicator({ zoomFactor, normalFactor = 1, onReset }: Props) {
  const normal = Math.abs(zoomFactor - normalFactor) < ZOOM_EPSILON;
  const [visible, setVisible] = useState(!normal);
  const wasNonNormalRef = useRef(!normal);
  const timerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stay visible while zoom differs from normal and hide shortly after returning to normal.
  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!normal) {
      wasNonNormalRef.current = true;
      // oxlint-disable-next-line react/set-state-in-effect -- Reveal immediately when zoom leaves the normal level; the hide is timer-driven after returning to normal.
      setVisible(true);
      return;
    }
    if (!wasNonNormalRef.current) return;
    wasNonNormalRef.current = false;
    timerRef.current = window.setTimeout(() => {
      setVisible(false);
      timerRef.current = null;
    }, HIDE_AFTER_MS);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [normal]);

  if (!visible) return null;

  const percent = `${Math.round(zoomFactor * 100)}%`;

  return (
    <div
      data-zoom-indicator=""
      className={cn(
        "pointer-events-none absolute top-3 right-3 z-30 flex select-none items-center gap-1 rounded-full border border-border/70 bg-popover/95 py-1 pr-1 pl-2.5 text-xs font-medium text-foreground shadow-md/10 backdrop-blur",
      )}
    >
      <span className="tabular-nums">{percent}</span>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-label={uiText("Reset zoom")}
              disabled={normal || !onReset}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onReset?.();
              }}
              className="pointer-events-auto inline-flex size-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            />
          }
        >
          <RotateCcwIcon aria-hidden="true" className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup>{uiText("Reset zoom")}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
