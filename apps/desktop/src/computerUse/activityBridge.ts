// @effect-diagnostics nodeBuiltinImport:off -- The private local pipe is shared with a standalone stdio child.
// @effect-diagnostics globalTimers:off -- Timers manage the warning, idle delay and overlay fade.
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodeReadline from "node:readline";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { app, BrowserWindow, globalShortcut, screen, systemPreferences } from "electron";
import type { ComputerUseAppearance } from "@t3tools/contracts";
import {
  COMPUTER_USE_PAUSE_STATE_CHANNEL,
  COMPUTER_USE_QUIET_STATE_CHANNEL,
} from "../ipc/channels.ts";

import {
  activityAction,
  activityCopy,
  activityOverlayHtml,
  activityOverlayUpdate,
  type ActivityAction,
  type ActivityPhase as Phase,
} from "./activityOverlay.ts";

export const COMPUTER_WARNING_MS = 650;
export const COMPUTER_IDLE_MS = 2300;
const LEASE_MS = 4000;
const windows = new Map<number, BrowserWindow>();
const windowLoads = new Map<number, Promise<void>>();
const peers = new Set<NodeNet.Socket>();
const leases = new Map<NodeNet.Socket, ReturnType<typeof setTimeout>>();
let state: Phase | null = null;
let currentAction: ActivityAction = "other";
let appearance: ComputerUseAppearance = { mode: "dark", accent: "#b3b3b3" };
let motion = true;
let finish: ReturnType<typeof setTimeout> | undefined;
let warning: Promise<void> | undefined;
let controlRevision = 0;
let windowAnalysis: AbortController | undefined;
let paused = false;
let escRegistered = false;
let stopMarker: string | undefined;
let quietMarker: string | undefined;
let quiet = false;

function refreshAppearance() {
  if (!state || quiet) return;
  const script = activityOverlayUpdate(state, currentAction, appearance, motion);
  for (const window of windows.values()) {
    // Theme changes never open a window or renew permission to control input.
    if (!window.isDestroyed() && window.isVisible()) {
      void window.webContents.executeJavaScript(script).catch(() => {});
    }
  }
}

export function setComputerUseAppearance(next: ComputerUseAppearance) {
  if (appearance.mode === next.mode && appearance.accent === next.accent) return;
  appearance = next;
  refreshAppearance();
}

export function setComputerUseMotion(enabled: boolean) {
  if (motion === enabled) return;
  motion = enabled;
  refreshAppearance();
}

// A pending OS picker cannot be used after Escape, even after a quick resume.
export function windowSelectionGuard() {
  const revision = controlRevision;
  return () => !!stopMarker && !paused && !quiet && revision === controlRevision;
}

export function isComputerUseQuiet() {
  return quiet;
}

// Invalidate outstanding local analysis even if the user immediately resumes.
export function windowHintSignal(): AbortSignal | undefined {
  if (!stopMarker || paused || quiet) return;
  return (windowAnalysis ??= new AbortController()).signal;
}

function canInspectWithoutPrompt() {
  // Query existing accessibility consent without opening a permission dialog.
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Native accessibility consent is host-specific.
  if (NodeOS.platform() !== "darwin") return true;
  try {
    return systemPreferences.isTrustedAccessibilityClient(false);
  } catch {
    return false;
  }
}

function cancelInput(message: string) {
  controlRevision++;
  windowAnalysis?.abort();
  windowAnalysis = undefined;
  warning = undefined;
  for (const lease of leases.values()) clearTimeout(lease);
  leases.clear();
  const event = JSON.stringify({ event: "escape", message }) + "\n";
  for (const peer of peers) if (!peer.destroyed) peer.write(event);
}

export function setComputerUseQuiet(enabled: boolean) {
  if (!quietMarker) throw new Error("Computer control is not ready");
  if (enabled === quiet) return;
  if (enabled) {
    NodeFS.mkdirSync(NodePath.dirname(quietMarker), { recursive: true });
    NodeFS.writeFileSync(quietMarker, "quiet\n");
  } else NodeFS.rmSync(quietMarker, { force: true });
  quiet = enabled;
  if (enabled) {
    cancelInput(activityCopy().quiet);
    if (finish) clearTimeout(finish);
    closeOverlay();
  }
  publishFlag(COMPUTER_USE_QUIET_STATE_CHANNEL, quiet);
}

function render(next: Phase, action: ActivityAction = "other"): Promise<void> {
  state = next;
  currentAction = action;
  const displays = screen.getAllDisplays();
  if (!displays.length) return Promise.reject(new Error("No display for the warning"));
  const drawing = displays.map(async (display) => {
    let window = windows.get(display.id);
    if (!window || window.isDestroyed()) {
      window = new BrowserWindow({
        ...display.bounds,
        frame: false,
        transparent: true,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        hasShadow: false,
        resizable: false,
        movable: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      window.setIgnoreMouseEvents(true);
      window.setAlwaysOnTop(true, "screen-saver");
      windows.set(display.id, window);
      const load = window.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(activityOverlayHtml)}`,
      );
      windowLoads.set(display.id, load);
    }
    await windowLoads.get(display.id);
    if (window.isDestroyed() || windows.get(display.id) !== window || state === null) {
      throw new Error("Warning window closed");
    }
    await window.webContents.executeJavaScript(
      activityOverlayUpdate(state, currentAction, appearance, motion),
    );
    if (window.isDestroyed() || windows.get(display.id) !== window) {
      throw new Error("Warning window closed");
    }
    if (!window.isVisible()) window.showInactive();
  });
  return Promise.all(drawing).then(() => {});
}

function warningVisible(): boolean {
  const displays = screen.getAllDisplays();
  // A monitor can be disconnected or its overlay can disappear between
  // commands. A stale "active" phase alone must not renew an input lease.
  return (
    displays.length > 0 &&
    displays.every(({ id }) => {
      const window = windows.get(id);
      return (
        window && !window.isDestroyed() && window.isVisible() && !window.webContents.isCrashed()
      );
    })
  );
}

function closeOverlay(): void {
  controlRevision++;
  warning = undefined;
  for (const window of windows.values()) if (!window.isDestroyed()) window.destroy();
  windows.clear();
  windowLoads.clear();
  state = null;
  if (escRegistered) globalShortcut.unregister("Escape");
  escRegistered = false;
}
function end(phase: "done" | "stopped"): void {
  if (finish) clearTimeout(finish);
  void render(phase).catch(() => {});
  finish = setTimeout(closeOverlay, 900);
}
function release(peer: NodeNet.Socket): void {
  const lease = leases.get(peer);
  if (!lease) return;
  clearTimeout(lease);
  leases.delete(peer);
  if (leases.size || paused || !state || state === "done") return;
  if (finish) clearTimeout(finish);
  // Keep the action readable through quick sequences. The input lease has
  // already ended, and a new command never waits for this visual transition.
  const settleMs = 360;
  finish = setTimeout(() => {
    void render("waiting").catch(() => {});
    finish = setTimeout(() => end("done"), COMPUTER_IDLE_MS - settleMs);
  }, settleMs);
}
function keepAlive(peer: NodeNet.Socket): void {
  const lease = leases.get(peer);
  if (lease) clearTimeout(lease);
  leases.set(
    peer,
    setTimeout(() => release(peer), LEASE_MS),
  );
}
function publishFlag(channel: string, value: boolean): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.webContents.isDestroyed()) {
      window.webContents.send(channel, value);
    }
  }
}
export function pauseComputerUse(): void {
  if (paused) return;
  paused = true;
  if (stopMarker) {
    try {
      NodeFS.mkdirSync(NodePath.dirname(stopMarker), { recursive: true });
      NodeFS.writeFileSync(stopMarker, "paused\n");
    } catch {
      /* In-memory pause still applies. */
    }
  }
  cancelInput(activityCopy().paused);
  publishFlag(COMPUTER_USE_PAUSE_STATE_CHANNEL, paused);
  if (state) end("stopped");
}
export function resumeComputerUse(): void {
  if (stopMarker) NodeFS.rmSync(stopMarker, { force: true });
  paused = false;
  publishFlag(COMPUTER_USE_PAUSE_STATE_CHANNEL, paused);
}
export function isComputerUsePaused(): boolean {
  return paused;
}

function createActivityEndpoint() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- The standalone helper speaks a named pipe on Windows and a Unix socket elsewhere.
  if (NodeOS.platform() === "win32") {
    return { pipe: `\\\\.\\pipe\\qagents-computer-${NodeCrypto.randomUUID()}` };
  }
  // A mode-0700 directory keeps the socket private. Unix sockets can silently
  // truncate long paths, particularly under a macOS temporary directory.
  const temp = NodeOS.tmpdir();
  const base = NodePath.isAbsolute(temp) && Buffer.byteLength(temp) < 80 ? temp : "/tmp";
  const directory = NodeFS.mkdtempSync(NodePath.join(base, "qagents-cu-"));
  return { pipe: NodePath.join(directory, "ipc"), directory };
}

export function startComputerActivityBridge(): void {
  let endpoint: ReturnType<typeof createActivityEndpoint>;
  try {
    endpoint = createActivityEndpoint();
  } catch {
    // Keep the proxy enabled but unreachable instead of running the helper
    // directly if a private local endpoint cannot be created.
    process.env.QAGENTS_ACTIVITY_PIPE = `/qagents-cu-unavailable-${NodeCrypto.randomUUID()}/ipc`;
    return;
  }
  const { pipe, directory } = endpoint;
  process.env.QAGENTS_ACTIVITY_PIPE = pipe;
  const restored = app.whenReady().then(() => {
    const home = app.getPath("userData");
    process.env.QAGENTS_COMPUTER_CONTROL_DIR = home;
    stopMarker = NodePath.join(home, "computer-use.paused");
    quietMarker = NodePath.join(home, "computer-use.quiet");
    paused ||= NodeFS.existsSync(stopMarker);
    quiet = NodeFS.existsSync(quietMarker);
  });
  const server = NodeNet.createServer((peer) => {
    peers.add(peer);
    peer.on("error", () => {});
    peer.once("close", () => {
      peers.delete(peer);
      release(peer);
    });
    NodeReadline.createInterface({ input: peer, crlfDelay: Infinity }).on("line", (line) => {
      if (line.length > 4096) {
        peer.destroy();
        return;
      }
      void (async () => {
        await restored;
        let request: { id?: number; phase?: string; access?: string; action?: unknown };
        try {
          request = JSON.parse(line);
        } catch {
          return;
        }
        const send = (ok: boolean, message?: string) => {
          if (!peer.destroyed)
            peer.write(
              `${JSON.stringify({ id: request.id, ok, message, quiet: quiet || undefined })}\n`,
            );
        };
        if (paused) {
          send(false, activityCopy().paused);
          return;
        }
        if (quiet) {
          const allowed =
            request.phase === "check" &&
            (request.access === "metadata" ||
              request.access === "list" ||
              (request.access === "read" && canInspectWithoutPrompt()));
          send(allowed, allowed ? undefined : activityCopy().quiet);
          return;
        }
        if (request.phase === "check") {
          send(true);
          return;
        }
        if (request.phase === "waiting") {
          release(peer);
          send(true);
          return;
        }
        if (request.phase !== "prepare" && request.phase !== "active") {
          send(false);
          return;
        }
        if (request.phase === "active" && !leases.has(peer)) {
          send(false, activityCopy().failed);
          return;
        }
        if (!escRegistered) {
          try {
            escRegistered = globalShortcut.register("Escape", pauseComputerUse);
          } catch {
            escRegistered = false;
          }
        }
        if (!escRegistered) {
          send(false, activityCopy().unavailable);
          return;
        }
        if (finish) clearTimeout(finish);
        keepAlive(peer);
        const revision = controlRevision;
        if (!warning && (!state || state === "done" || state === "stopped")) {
          const pending = render("prepare")
            .then(() => new Promise<void>((resolve) => setTimeout(resolve, COMPUTER_WARNING_MS)))
            .finally(() => {
              if (warning === pending) warning = undefined;
            });
          warning = pending;
        }
        // A quick resume must never allow an action that was pending at Esc.
        const current = () =>
          revision === controlRevision && !paused && !peer.destroyed && leases.has(peer);
        try {
          if (warning) await warning;
          if (!current()) {
            send(false, activityCopy().paused);
            return;
          }
          if (!warningVisible()) throw new Error("Warning is no longer visible");
          const action =
            request.phase === "active" ? currentAction : activityAction(request.action);
          if (state !== "active" || action !== currentAction) await render("active", action);
          if (current() && !warningVisible()) throw new Error("Warning lost during activation");
          send(current());
        } catch {
          if (revision === controlRevision) {
            // A failed warning must not turn into a waiting state that skips
            // the next warning. Drop the failed windows and require a retry.
            for (const lease of leases.values()) clearTimeout(lease);
            leases.clear();
            closeOverlay();
          }
          send(false, activityCopy().failed);
        }
      })().catch(() => peer.destroy());
    });
  });
  const removeEndpoint = () => {
    if (!directory) return;
    try {
      // Node unlinks its socket on close. Remove only our empty directory.
      NodeFS.rmdirSync(directory);
    } catch {
      // The OS may already have removed the temporary directory.
    }
  };
  server.once("close", removeEndpoint);
  server.on("error", removeEndpoint);
  server.listen(pipe).unref();
  app.once("will-quit", () => {
    windowAnalysis?.abort();
    closeOverlay();
    if (finish) clearTimeout(finish);
    for (const lease of leases.values()) clearTimeout(lease);
    for (const peer of peers) peer.destroy();
    server.close();
  });
}
