import { useSyncExternalStore } from "react";
import type { DesktopBridge } from "@t3tools/contracts";

type PauseState = {
  paused: boolean | null;
  changing: boolean;
  failure: "read" | "change" | null;
};
const initial: PauseState = { paused: null, changing: false, failure: null };
const inactive = {
  read: () => initial,
  subscribe: () => () => {},
  refreshPause: async () => {},
  changePause: async (_resume: boolean) => {},
};

// Settings, the composer and the floating assistant can all be mounted in a
// renderer. Only the current request may confirm the shared native state.
function pauseSource(bridge: DesktopBridge) {
  let snapshot = initial;
  let unsubscribe: (() => void) | undefined;
  let pending: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: PauseState) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const cancel = () => {
    pending?.();
    pending = undefined;
  };
  const run = async (action?: "pause" | "resume") => {
    if (!listeners.size || !bridge.computerUsePause) return;
    cancel();
    let timer: number | undefined;
    let invalidate!: () => void;
    const interrupted = new Promise<void>((resolve, reject) => {
      invalidate = resolve;
      timer = window.setTimeout(() => reject(new Error("Desktop did not respond")), 8000);
    });
    pending = invalidate;
    publish(action ? { ...snapshot, changing: true, failure: null } : initial);
    try {
      const paused = await Promise.race([
        interrupted,
        action
          ? bridge.computerUsePause(action === "pause" ? "pause" : true)
          : bridge.computerUsePause(),
      ]);
      if (pending !== invalidate) return;
      if (typeof paused !== "boolean" || (action && paused !== (action === "pause")))
        throw new Error("Unconfirmed desktop pause");
      publish({ ...initial, paused });
    } catch {
      if (pending === invalidate) publish({ ...initial, failure: action ? "change" : "read" });
    } finally {
      window.clearTimeout(timer);
      if (pending === invalidate) pending = undefined;
    }
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (listeners.size === 1) {
      unsubscribe = bridge.onComputerUsePauseChange?.((paused) => {
        cancel();
        publish({ ...initial, paused });
      });
      void run();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      unsubscribe?.();
      unsubscribe = undefined;
      cancel();
      snapshot = initial;
    };
  };
  return {
    read: () => snapshot,
    subscribe,
    refreshPause: () => run(),
    changePause: (resume: boolean) => run(resume ? "resume" : "pause"),
  };
}
const sources = new WeakMap<DesktopBridge, ReturnType<typeof pauseSource>>();
function sourceFor(bridge: DesktopBridge | undefined) {
  if (!bridge?.computerUsePause) return inactive;
  let source = sources.get(bridge);
  if (!source) {
    source = pauseSource(bridge);
    sources.set(bridge, source);
  }
  return source;
}
export function useComputerUsePause(enabled = true) {
  const source = sourceFor(
    enabled && typeof window !== "undefined" ? window.desktopBridge : undefined,
  );
  const state = useSyncExternalStore(source.subscribe, source.read, inactive.read);
  return {
    ...state,
    supported: source !== inactive,
    refreshPause: source.refreshPause,
    changePause: source.changePause,
  };
}
