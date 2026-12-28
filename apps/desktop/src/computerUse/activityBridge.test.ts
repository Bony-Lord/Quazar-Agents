// @effect-diagnostics nodeBuiltinImport:off -- Connect to the actual local IPC endpoint with a disposable userData path.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

const desktop = vi.hoisted(() => ({
  home: "",
  quit: () => {},
  escape: () => {},
  allowShortcut: true,
  failNextLoad: false,
  loseDisplay: false,
  phases: [] as string[],
}));
vi.mock("electron", () => ({
  app: {
    whenReady: async () => {},
    getPath: () => desktop.home,
    once: (_key: string, handler: () => void) => {
      desktop.quit = handler;
    },
  },
  screen: { getAllDisplays: () => (desktop.loseDisplay ? [] : [{ id: 1, bounds: {} }]) },
  globalShortcut: {
    register: (_key: string, onEscape: () => void) => {
      desktop.escape = onEscape;
      return desktop.allowShortcut;
    },
    unregister: () => {},
  },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
    visible = false;
    destroyed = false;
    setIgnoreMouseEvents() {}
    setAlwaysOnTop() {}
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
    showInactive() {
      this.visible = true;
    }
    isVisible() {
      return this.visible;
    }
    async loadURL() {
      if (desktop.failNextLoad) {
        desktop.failNextLoad = false;
        throw new Error("display went away");
      }
    }
    webContents = {
      isCrashed: () => false,
      executeJavaScript: async (script: string) => {
        desktop.phases.push(/dataset.phase="(\w+)"/.exec(script)?.[1] ?? "");
      },
    };
  },
}));

import {
  isComputerUsePaused,
  resumeComputerUse,
  startComputerActivityBridge,
} from "./activityBridge.ts";
import { activityCopy, activityOverlayUpdate, setActivityLanguage } from "./activityOverlay.ts";

describe("computer control warning", () => {
  it("uses the chosen language for every overlay phase and error", () => {
    setActivityLanguage("ru-RU");
    expect(activityOverlayUpdate("active")).toContain("Агент управляет компьютером");
    expect(activityCopy().unavailable).toContain("Esc занят");
    setActivityLanguage("en");
    for (const phase of ["prepare", "active", "waiting", "done", "stopped"] as const) {
      expect(activityOverlayUpdate(phase)).not.toMatch(/[а-яё]/i);
    }
    expect(activityCopy().paused).toContain("paused");
  });

  it("blocks on missing Esc and failed display, and invalidates a pending action across a quick resume", async () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mt-activity-test-"));
    desktop.home = home;
    const marker = NodePath.join(home, "computer-use.paused");
    const previous = process.env.MTCODE_ACTIVITY_PIPE;
    let peer: NodeNet.Socket | undefined;
    try {
      NodeFS.writeFileSync(marker, "paused\n");
      startComputerActivityBridge();
      const socket = NodeNet.createConnection(process.env.MTCODE_ACTIVITY_PIPE!);
      peer = socket;
      await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.once("connect", resolve);
      });
      const lines = NodeReadline.createInterface({ input: socket })[Symbol.asyncIterator]();
      const read = async () => JSON.parse((await lines.next()).value!);
      const send = (id: number, phase = "prepare") =>
        socket.write(JSON.stringify({ id, phase }) + "\n");
      expect(isComputerUsePaused()).toBe(true);
      send(1, "check");
      expect(await read()).toMatchObject({ id: 1, ok: false, message: activityCopy().paused });
      resumeComputerUse();
      expect(NodeFS.existsSync(marker)).toBe(false);
      desktop.allowShortcut = false;
      send(2);
      expect(await read()).toMatchObject({ id: 2, ok: false, message: activityCopy().unavailable });
      desktop.allowShortcut = true;
      desktop.failNextLoad = true;
      send(3);
      expect(await read()).toMatchObject({ id: 3, ok: false, message: activityCopy().failed });
      send(4);
      await vi.waitFor(() => expect(desktop.phases).toContain("prepare"));
      desktop.escape();
      expect(NodeFS.existsSync(marker)).toBe(true);
      resumeComputerUse();
      expect(await read()).toMatchObject({ event: "escape" });
      expect(await read()).toMatchObject({ id: 4, ok: false });
      expect(desktop.phases).not.toContain("active");
      send(5);
      expect(await read()).toEqual({ id: 5, ok: true });
      expect(desktop.phases).toEqual(["prepare", "stopped", "prepare", "active"]);
      desktop.loseDisplay = true;
      send(6, "active");
      expect(await read()).toMatchObject({ id: 6, ok: false });
      desktop.loseDisplay = false;
      send(7);
      expect(await read()).toEqual({ id: 7, ok: true });
      expect(desktop.phases.slice(-2)).toEqual(["prepare", "active"]);
    } finally {
      desktop.loseDisplay = false;
      peer?.destroy();
      desktop.quit();
      if (previous === undefined) delete process.env.MTCODE_ACTIVITY_PIPE;
      else process.env.MTCODE_ACTIVITY_PIPE = previous;
      NodeFS.rmSync(marker, { force: true });
      NodeFS.rmdirSync(home);
    }
  });
});
