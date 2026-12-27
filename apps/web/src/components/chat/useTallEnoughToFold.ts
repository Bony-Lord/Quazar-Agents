import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

// The folds clip with `max-h-44`, which is 11rem.
const FOLDED_HEIGHT_REM = 11;

/**
 * Put `ref` on the unclipped content inside a fold. `tallEnough` is true when that content is at
 * least twice the folded height, so opening a fold always at least doubles what was on screen.
 */
export function useTallEnoughToFold(enabled = true) {
  const ref = useRef<HTMLDivElement>(null);
  const [tallEnough, setTallEnough] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the fold depends on the rendered height, which only the DOM knows
  useLayoutEffect(() => {
    const content = ref.current;
    if (!enabled || !content) return;
    const measure = (height: number) => {
      const remPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setTallEnough(height >= FOLDED_HEIGHT_REM * 2 * remPx);
    };
    if (typeof ResizeObserver === "undefined") {
      measure(content.offsetHeight);
      return;
    }
    // The shared observer flushes before paint and avoids a forced layout per new message.
    return observeResize(content, ([entry]) => {
      if (entry) measure(entry.borderBoxSize?.[0]?.blockSize ?? content.offsetHeight);
    });
  }, [enabled]);
  return { ref, tallEnough: enabled && tallEnough };
}
