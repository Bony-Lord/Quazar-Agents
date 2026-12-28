import { useSyncExternalStore } from "react";
import type { DesktopBridge } from "@t3tools/contracts";

type InputState = {
  value: boolean | null;
  changing: boolean;
  failure: "read" | "change" | null;
};
type Flag = "pause" | "quiet";
const initial: InputState = { value: null, changing: false, failure: null };
const inactive = {
  read: () => initial,
  subscribe: () => () => {},
  change: async (_next?: boolean) => {},
};

// One native subscription per flag for settings, composer and floating panel.
// An event invalidates any older read or write, including its timeout.
function createFlag(
  request: (next?: boolean) => Promise<boolean>,
  observe?: (listener: (next: boolean) => void) => () => void,
) {
  let snapshot = initial;
  let unsubscribe: (() => void) | undefined;
  let pending: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: InputState) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const cancel = () => {
    pending?.();
    pending = undefined;
  };
  const change = async (next?: boolean) => {
    if (!listeners.size) return;
    cancel();
    let timer: number | undefined;
    let invalidate!: () => void;
    const interrupted = new Promise<void>((resolve, reject) => {
      invalidate = resolve;
      timer = window.setTimeout(() => reject(new Error("Desktop did not respond")), 8000);
    });
    pending = invalidate;
    const writing = next !== undefined;
    publish(writing ? { ...snapshot, changing: true, failure: null } : initial);
    try {
      const value = await Promise.race([interrupted, request(next)]);
      if (pending !== invalidate) return;
      if (typeof value !== "boolean" || (writing && value !== next))
        throw new Error("Unconfirmed computer control setting");
      publish({ ...initial, value });
    } catch {
      if (pending === invalidate) publish({ ...initial, failure: writing ? "change" : "read" });
    } finally {
      window.clearTimeout(timer);
      if (pending === invalidate) pending = undefined;
    }
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (listeners.size === 1) {
      unsubscribe = observe?.((value) => {
        cancel();
        publish({ ...initial, value });
      });
      void change();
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
  return { read: () => snapshot, subscribe, change };
}

const sources = new WeakMap<DesktopBridge, Partial<Record<Flag, ReturnType<typeof createFlag>>>>();
function sourceFor(bridge: DesktopBridge | undefined, flag: Flag) {
  if (!bridge) return inactive;
  let pair = sources.get(bridge);
  if (!pair) {
    pair = {};
    sources.set(bridge, pair);
  }
  if (flag === "pause") {
    const call = bridge.computerUsePause;
    if (!call) return inactive;
    return (pair.pause ??= createFlag(
      (next) => (next === undefined ? call() : call(next ? "pause" : true)),
      bridge.onComputerUsePauseChange,
    ));
  }
  const call = bridge.computerUseQuiet;
  if (!call) return inactive;
  return (pair.quiet ??= createFlag(
    (next) => (next === undefined ? call() : call(next)),
    bridge.onComputerUseQuietChange,
  ));
}

function useInputFlag(enabled: boolean, flag: Flag) {
  const source = sourceFor(
    enabled && typeof window !== "undefined" ? window.desktopBridge : undefined,
    flag,
  );
  const state = useSyncExternalStore(source.subscribe, source.read, inactive.read);
  return { ...state, supported: source !== inactive, change: source.change };
}

export function useComputerUsePause(enabled = true) {
  const { value, change, ...state } = useInputFlag(enabled, "pause");
  return {
    ...state,
    paused: value,
    refreshPause: () => change(),
    changePause: (resume: boolean) => change(!resume),
  };
}

export function useComputerUseQuiet(enabled = true) {
  const { value, change, ...state } = useInputFlag(enabled, "quiet");
  return {
    ...state,
    quiet: value,
    refreshQuiet: () => change(),
    changeQuiet: (next: boolean) => change(next),
  };
}
