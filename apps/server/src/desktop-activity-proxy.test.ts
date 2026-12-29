// @effect-diagnostics nodeBuiltinImport:off -- Actual child process and local IPC, independent of Electron.
// @effect-diagnostics globalTimers:off -- This test verifies the ordering of real IPC messages.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import { describe, expect, it } from "@effect/vitest";

describe("desktop activity proxy", () => {
  it("keeps the client connected while Esc stops the helper until explicit resume", async () => {
    const name = `qagents-probe-${NodeCrypto.randomUUID()}`;
    // oxlint-disable-next-line t3code/no-global-process-runtime -- The test launches a real child using the host's IPC path syntax.
    const platform = NodeOS.platform();
    const pipe =
      platform === "win32" ? `\\\\.\\pipe\\${name}` : NodePath.join(NodeOS.tmpdir(), name);
    const phases: string[] = [];
    const warnings: string[] = [];
    let activePeer: NodeNet.Socket | undefined;
    let paused = false;
    let quiet = false;
    let rejectHeartbeat = false;
    let rejected = false;
    let allowInput: (() => void) | undefined;
    let sawPrepare: (() => void) | undefined;
    const prepared = new Promise<void>((resolve) => {
      sawPrepare = resolve;
    });
    const server = NodeNet.createServer((peer) => {
      activePeer = peer;
      NodeReadline.createInterface({ input: peer }).on("line", (line) => {
        const event = JSON.parse(line) as { id: number; phase: string; access?: string };
        phases.push(event.phase);
        const reply = () => peer.write(`${JSON.stringify({ id: event.id, ok: !paused })}\n`);
        if (quiet) {
          const ok =
            event.phase === "check" && (event.access === "read" || event.access === "list");
          peer.write(
            JSON.stringify({
              id: event.id,
              ok,
              quiet: true,
              ...(ok ? {} : { message: "wait for user" }),
            }) + "\n",
          );
        } else if (event.phase === "active" && rejectHeartbeat) {
          // A second pulse would mean the helper kept running after the refusal.
          if (rejected)
            peer.write(JSON.stringify({ event: "escape", message: "ignored the refusal" }) + "\n");
          else {
            rejected = true;
            peer.write(JSON.stringify({ id: event.id, ok: false, message: "warning lost" }) + "\n");
          }
        } else if (event.phase === "prepare") {
          warnings.push(line);
          allowInput = reply;
          sawPrepare?.();
        } else reply();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(pipe, resolve);
    });
    const fixture = `
      import { createInterface } from "node:readline";
      let ready = false;
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          console.log(JSON.stringify({ id: msg.id, result: { protocolVersion: "2024-11-05" } }));
          return;
        }
        if (msg.method === "notifications/initialized") { ready = true; return; }
        if (!ready) throw new Error("native handshake required");
        if (msg.id === 3 || msg.id === 6) { process.stderr.write("native action pending\\n"); return; }
        console.log(JSON.stringify({ id: msg.id, result: msg.params.arguments }));
      });
    `;
    const proxy = new URL("./desktop-activity-proxy.ts", import.meta.url).href;
    const child = NodeChildProcess.spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { runDesktopActivityProxy } from ${JSON.stringify(proxy)}; runDesktopActivityProxy(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(fixture)}]);`,
      ],
      {
        env: { ...process.env, QAGENTS_ACTIVITY_PIPE: pipe },
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = (id: number, name: string) =>
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } })}\n`,
      );
    try {
      child.stdin.write('{"jsonrpc":"2.0","id":0,"method":"initialize"}\n');
      expect(JSON.parse((await lines.next()).value!).id).toBe(0);
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      send(1, "get_app_state");
      expect(JSON.parse((await lines.next()).value!)).toEqual({ id: 1, result: { ocr: "never" } });
      send(2, "click");
      await prepared;
      expect(phases).toEqual(["check", "check", "prepare"]);
      expect(JSON.parse(warnings[0]!)).toMatchObject({ action: "pointer" });
      allowInput?.();
      expect(JSON.parse((await lines.next()).value!)).toEqual({ id: 2, result: {} });
      const passedToNative = new Promise<void>((resolve) =>
        child.stderr.once("data", () => resolve()),
      );
      send(3, "click");
      await new Promise<void>((resolve) => {
        sawPrepare = resolve;
      });
      allowInput?.();
      await passedToNative;
      paused = true;
      activePeer?.write('{"event":"escape"}\n');
      const stopped = JSON.parse((await lines.next()).value!);
      expect(stopped.id).toBe(3);
      expect(stopped.result.isError).toBe(true);
      send(4, "get_app_state");
      expect(JSON.parse((await lines.next()).value!)).toMatchObject({
        id: 4,
        result: { isError: true },
      });
      paused = false;
      send(5, "get_app_state");
      expect(JSON.parse((await lines.next()).value!)).toEqual({ id: 5, result: { ocr: "never" } });
      rejectHeartbeat = true;
      const nextWarning = new Promise<void>((resolve) => {
        sawPrepare = resolve;
      });
      send(6, "click");
      await nextWarning;
      allowInput?.();
      expect(JSON.parse((await lines.next()).value!)).toMatchObject({
        id: 6,
        result: { isError: true, content: [{ text: "warning lost" }] },
      });
      send(7, "get_app_state");
      expect(JSON.parse((await lines.next()).value!)).toMatchObject({
        id: 7,
        result: { ocr: "never" },
      });
      quiet = true;
      send(8, "get_app_state");
      expect(JSON.parse((await lines.next()).value!)).toMatchObject({
        id: 8,
        result: { ocr: "never", max_elements: 180 },
      });
      for (const [id, name, args] of [
        [9, "click", {}],
        [10, "get_app_state", { ocr: "always" }],
        [11, "run_steps", {}],
        [12, "new_unclassified_tool", {}],
        [13, "get_app_state", { activate: true }],
        [14, "browser_open_tab", {}],
      ] as const) {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name, arguments: args },
          }) + "\n",
        );
        expect(JSON.parse((await lines.next()).value!)).toMatchObject({
          id,
          result: { isError: true, content: [{ text: "wait for user" }] },
        });
      }
      send(15, "list_apps");
      expect(JSON.parse((await lines.next()).value!)).toMatchObject({ id: 15, result: {} });
      quiet = false;
      const next = new Promise<void>((resolve) => {
        sawPrepare = resolve;
      });
      child.stdin.write(
        '{"jsonrpc":"2.0","id":16,"method":"tools/call","params":{"name":"type_text","arguments":{"text":"sample-private-input"}}}\n' +
          '{"jsonrpc":"2.0","id":17,"method":"tools/call","params":{"name":"click","arguments":{}}}\n',
      );
      await next;
      expect(JSON.parse(warnings.at(-1)!)).toMatchObject({ action: "keyboard" });
      expect(warnings.join("")).not.toContain("sample-private-input");
      const count = warnings.length;
      // Escape during the warning, followed by immediate resume. Neither
      // the warned command nor one already queued behind it may be sent.
      activePeer?.write('{"event":"escape"}\n');
      allowInput?.();
      for (const id of [16, 17]) {
        expect(JSON.parse((await lines.next()).value!)).toMatchObject({
          id,
          result: { isError: true },
        });
      }
      expect(warnings).toHaveLength(count);
    } finally {
      child.stdin.end();
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once("exit", () => resolve());
      });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
