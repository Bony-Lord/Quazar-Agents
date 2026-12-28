// @effect-diagnostics nodeBuiltinImport:off -- The private local pipe is shared with a standalone stdio child.
// @effect-diagnostics globalTimers:off -- Timers manage the warning, idle delay and overlay fade.
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodeReadline from "node:readline";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { app, BrowserWindow, globalShortcut, screen } from "electron";
import { COMPUTER_USE_PAUSE_STATE_CHANNEL } from "../ipc/channels.ts";

import {
  activityCopy,
  activityOverlayHtml,
  activityOverlayUpdate,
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
let finish: ReturnType<typeof setTimeout> | undefined;
let warning: Promise<void> | undefined;
let controlRevision = 0;
let paused = false;
let escRegistered = false;
let stopMarker: string | undefined;

function render(next: Phase): Promise<void> {
  state = next;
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
    await window.webContents.executeJavaScript(activityOverlayUpdate(state));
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
  if (lease) clearTimeout(lease);
  leases.delete(peer);
  if (leases.size || paused || !state || state === "done") return;
  if (finish) clearTimeout(finish);
  void render("waiting").catch(() => {});
  finish = setTimeout(() => end("done"), COMPUTER_IDLE_MS);
}
function keepAlive(peer: NodeNet.Socket): void {
  const lease = leases.get(peer);
  if (lease) clearTimeout(lease);
  leases.set(
    peer,
    setTimeout(() => release(peer), LEASE_MS),
  );
}
function publishPause(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.webContents.isDestroyed()) {
      window.webContents.send(COMPUTER_USE_PAUSE_STATE_CHANNEL, paused);
    }
  }
}
export function pauseComputerUse(): void {
  if (paused) return;
  controlRevision++;
  warning = undefined;
  paused = true;
  if (stopMarker) {
    try {
      NodeFS.mkdirSync(NodePath.dirname(stopMarker), { recursive: true });
      NodeFS.writeFileSync(stopMarker, "paused\n");
    } catch {
      /* In-memory pause still applies. */
    }
  }
  for (const lease of leases.values()) clearTimeout(lease);
  leases.clear();
  const message = JSON.stringify({ event: "escape", message: activityCopy().paused });
  for (const peer of peers) if (!peer.destroyed) peer.write(message + "\n");
  publishPause();
  if (state) end("stopped");
}
export function resumeComputerUse(): void {
  if (stopMarker) NodeFS.rmSync(stopMarker, { force: true });
  paused = false;
  publishPause();
}
export function isComputerUsePaused(): boolean {
  return paused;
}

function createActivityEndpoint() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- The standalone helper speaks a named pipe on Windows and a Unix socket elsewhere.
  if (NodeOS.platform() === "win32") {
    return { pipe: `\\\\.\\pipe\\mtcode-computer-${NodeCrypto.randomUUID()}` };
  }
  // A mode-0700 directory keeps the socket private. Unix sockets can silently
  // truncate long paths, particularly under a macOS temporary directory.
  const temp = NodeOS.tmpdir();
  const base = NodePath.isAbsolute(temp) && Buffer.byteLength(temp) < 80 ? temp : "/tmp";
  const directory = NodeFS.mkdtempSync(NodePath.join(base, "mt-cu-"));
  return { pipe: NodePath.join(directory, "ipc"), directory };
}

export function startComputerActivityBridge(): void {
  let endpoint: ReturnType<typeof createActivityEndpoint>;
  try {
    endpoint = createActivityEndpoint();
  } catch {
    // Keep the proxy enabled but unreachable instead of running the helper
    // directly if a private local endpoint cannot be created.
    process.env.MTCODE_ACTIVITY_PIPE = `/mt-cu-unavailable-${NodeCrypto.randomUUID()}/ipc`;
    return;
  }
  const { pipe, directory } = endpoint;
  process.env.MTCODE_ACTIVITY_PIPE = pipe;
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
        let request: { id?: number; phase?: string };
        try {
          request = JSON.parse(line);
        } catch {
          return;
        }
        const send = (ok: boolean, message?: string) => {
          if (!peer.destroyed) peer.write(`${JSON.stringify({ id: request.id, ok, message })}\n`);
        };
        if (paused) {
          send(false, activityCopy().paused);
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
          if (state !== "active") await render("active");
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
  void app.whenReady().then(() => {
    stopMarker = NodePath.join(app.getPath("userData"), "computer-use.paused");
    paused ||= NodeFS.existsSync(stopMarker);
  });
  app.once("will-quit", () => {
    closeOverlay();
    if (finish) clearTimeout(finish);
    for (const lease of leases.values()) clearTimeout(lease);
    for (const peer of peers) peer.destroy();
    server.close();
  });
}
