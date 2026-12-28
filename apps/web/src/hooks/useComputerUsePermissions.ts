import { useSyncExternalStore } from "react";
import type {
  DesktopBridge,
  DesktopComputerUsePermission,
  DesktopComputerUsePermissionsState,
} from "@t3tools/contracts";

type Snapshot = {
  state: DesktopComputerUsePermissionsState | null;
  checking: boolean;
  failed: boolean;
};
const empty: Snapshot = { state: null, checking: false, failed: false };
const inactive = {
  read: () => empty,
  subscribe: () => () => {},
  refresh: async () => {},
  openPermission: async (_permission: DesktopComputerUsePermission) => false,
};

function permissionSource(bridge: DesktopBridge) {
  let snapshot = empty;
  let flight: Promise<void> | undefined;
  let generation = 0;
  let timer: number | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const refresh = () => {
    if (!listeners.size) return Promise.resolve();
    if (flight) return flight;
    const id = ++generation;
    publish({ ...snapshot, checking: true, failed: false });
    flight = Promise.resolve().then(async () => {
      let timeout: number | undefined;
      try {
        const state = await Promise.race([
          bridge.getComputerUsePermissions!(),
          new Promise<never>((_, reject) => {
            timeout = window.setTimeout(
              () => reject(new Error("Desktop permissions timed out")),
              10000,
            );
          }),
        ]);
        if (generation === id) publish({ state, checking: false, failed: false });
      } catch {
        if (generation === id) publish({ ...empty, failed: true });
      } finally {
        window.clearTimeout(timeout);
        if (generation === id) flight = undefined;
      }
    });
    return flight;
  };
  const whenVisible = () => {
    if (document.visibilityState === "hidden") return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void refresh(), 100);
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (listeners.size === 1) {
      window.addEventListener("focus", whenVisible);
      document.addEventListener("visibilitychange", whenVisible);
      if (document.visibilityState !== "hidden") void refresh();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size) return;
      window.removeEventListener("focus", whenVisible);
      document.removeEventListener("visibilitychange", whenVisible);
      window.clearTimeout(timer);
      generation++;
      flight = undefined;
      snapshot = empty;
    };
  };
  return {
    read: () => snapshot,
    subscribe,
    refresh,
    openPermission: async (permission: DesktopComputerUsePermission) => {
      try {
        const opened = await bridge.openComputerUsePrivacySettings?.(permission.kind);
        if (opened && listeners.size) whenVisible();
        return !!opened;
      } catch {
        return false;
      }
    },
  };
}

// A settings overlay and the underlying chat can share one bridge. Read once
// on entry and refresh on return from OS settings, never poll every open chat.
const sources = new WeakMap<DesktopBridge, ReturnType<typeof permissionSource>>();
function sourceFor(bridge: DesktopBridge | undefined) {
  if (!bridge?.getComputerUsePermissions) return inactive;
  let source = sources.get(bridge);
  if (!source) {
    source = permissionSource(bridge);
    sources.set(bridge, source);
  }
  return source;
}
export function useComputerUsePermissions(enabled = true) {
  const bridge = enabled && typeof window !== "undefined" ? window.desktopBridge : undefined;
  const source = sourceFor(bridge);
  const snapshot = useSyncExternalStore(source.subscribe, source.read, inactive.read);
  const missing =
    snapshot.state?.permissions.filter(
      (p) => p.status !== "granted" && p.status !== "notRequired",
    ) ?? [];
  return {
    ...snapshot,
    missing,
    refresh: source.refresh,
    openPermission: source.openPermission,
    supported: source !== inactive,
  };
}
