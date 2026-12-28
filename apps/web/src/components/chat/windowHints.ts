import type { DesktopSetupResult, WindowHintRequest } from "@t3tools/contracts";
import { randomUUID } from "../../lib/utils";

export type HintStatus =
  | "waiting"
  | "reading"
  | "unavailable"
  | "failed"
  | { text: string; elapsedMs?: number };

type Options = {
  owner: Pick<Window, "performance" | "setTimeout" | "clearTimeout">;
  ru: boolean;
  capture: () => string;
  request: (data: WindowHintRequest) => Promise<DesktopSetupResult>;
  change: (status: HintStatus) => void;
};

// A single preview owns both the debounce and the in-flight response. Neither
// a late IPC reply nor its cancellation may affect the next preview.
export function startWindowHints({ owner, ru, capture, request, change }: Options) {
  let stopped = false;
  let timer: number | undefined;
  let active: string | undefined;
  let earliest = 0;
  const cancel = () => {
    owner.clearTimeout(timer);
    timer = undefined;
    if (active) {
      const requestId = active;
      active = undefined;
      void request({ action: "cancelWindowHint", requestId }).catch(() => undefined);
    }
  };
  const dispose = () => {
    stopped = true;
    cancel();
  };
  const read = async () => {
    timer = undefined;
    if (stopped) return;
    const requestId = randomUUID();
    active = requestId;
    earliest = owner.performance.now() + 4000;
    change("reading");
    try {
      const result = await request({
        action: "windowHint",
        requestId,
        locale: ru ? "ru" : "en",
        jpeg: capture(),
      });
      if (active !== requestId) return;
      if (!result.error && result.hint) {
        change({
          text: result.hint,
          ...(result.elapsedMs !== undefined ? { elapsedMs: result.elapsedMs } : {}),
        });
      } else {
        stopped = true;
        change(result.error === "unavailable" ? "unavailable" : "failed");
      }
    } catch {
      if (active === requestId) {
        stopped = true;
        change("failed");
      }
    } finally {
      if (active === requestId) active = undefined;
    }
  };
  const changed = () => {
    if (stopped) return;
    cancel();
    change("waiting");
    timer = owner.setTimeout(() => void read(), Math.max(550, earliest - owner.performance.now()));
  };
  changed();
  return { changed, dispose };
}
