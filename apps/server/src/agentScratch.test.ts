// @effect-diagnostics nodeBuiltinImport:off -- Tests require real hardlinks and junctions in a disposable tree.
import { ThreadId } from "@t3tools/contracts";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { provideAgentScratch, cleanupAgentScratch } from "./agentScratch.ts";

const id = ThreadId.make("import:separate/../thread");
const owner = { id, title: "Test", idle: true, lastActivity: 0 };
const day = 86_400_000;
let root: string;
let dir: string;
let file: string;
let now: number;
const later = () => now + 8 * day;
beforeEach(async () => {
  root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mt-scratch-check-"));
  now = (await NodeFSP.stat(root)).mtimeMs;
  dir = (await provideAgentScratch(root, id, now))!;
  file = NodePath.join(dir, "temp.txt");
  await NodeFSP.writeFile(file, "hello");
});
afterEach(async () => {
  await NodeFSP.rm(root, { recursive: true, force: true });
});

describe("per-thread temporary files", () => {
  it("uses a single safe location and only reclaims inactive marked outputs", async () => {
    expect(await provideAgentScratch(root, id, now)).toBe(dir);
    expect(NodePath.dirname(dir)).toBe(
      NodePath.join(await NodeFSP.realpath(root), "agent-temporary"),
    );
    const other = (await provideAgentScratch(root, ThreadId.make("other"), now))!;
    expect(other).not.toBe(dir);
    const child = NodePath.join(dir, "nested");
    await NodeFSP.mkdir(child);
    await NodeFSP.writeFile(NodePath.join(child, "extra"), "12");
    expect(await cleanupAgentScratch(root, now, 7, [owner])).toHaveLength(2);
    expect(await NodeFSP.readFile(file, "utf8")).toBe("hello");
    const result = await cleanupAgentScratch(root, later(), 7, [
      { ...owner, id: ThreadId.make("other"), idle: false },
      owner,
    ]);
    expect(result.find((entry) => entry.threadId === id)).toMatchObject({
      outcome: "removed",
      bytes: 7,
      files: 2,
    });
    await expect(NodeFSP.stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await NodeFSP.stat(other)).isDirectory()).toBe(true);
  });
  it("keeps background work, held sessions, newly written files and manually added repositories", async () => {
    for (const params of [
      { ...owner, idle: false },
      { ...owner, lastActivity: later() - day },
    ])
      expect((await cleanupAgentScratch(root, later(), 7, [params]))[0]?.outcome).toBe("kept");
    const date = later() / 1000;
    await NodeFSP.utimes(file, date, date);
    expect((await cleanupAgentScratch(root, later(), 7, [owner]))[0]?.outcome).toBe("kept");
    await NodeFSP.utimes(file, now / 1000, now / 1000);
    await NodeFSP.mkdir(NodePath.join(dir, ".git"));
    expect((await cleanupAgentScratch(root, later(), 7, [owner]))[0]?.outcome).toBe("kept");
    expect(await NodeFSP.readFile(file, "utf8")).toBe("hello");
  });
  it("never adopts an unmarked directory or follows a link", async () => {
    const outside = NodePath.join(root, "other");
    await NodeFSP.mkdir(outside);
    await NodeFSP.writeFile(NodePath.join(outside, "example"), "keep");
    await NodeFSP.symlink(outside, NodePath.join(dir, "link"), "junction");
    expect((await cleanupAgentScratch(root, later(), 7, []))[0]?.outcome).toBe("kept");
    expect(await NodeFSP.readFile(NodePath.join(outside, "example"), "utf8")).toBe("keep");
    await NodeFSP.unlink(NodePath.join(dir, ".mt-disposable-v1"));
    expect(await provideAgentScratch(root, id, now)).toBeNull();
    expect(await cleanupAgentScratch(root, later(), 7, [])).toEqual([]);
    expect(await NodeFSP.readFile(file, "utf8")).toBe("hello");
  });
  it("skips hard links, invalid retention values and mismatched markers", async () => {
    await NodeFSP.link(file, NodePath.join(root, "kept"));
    expect((await cleanupAgentScratch(root, later(), 7, [owner]))[0]?.outcome).toBe("kept");
    await NodeFSP.unlink(NodePath.join(root, "kept"));
    expect(await cleanupAgentScratch(root, later(), 0, [owner])).toEqual([]);
    await NodeFSP.writeFile(
      NodePath.join(dir, ".mt-disposable-v1"),
      "mt-disposable-v1\nsomeone else",
    );
    expect(await cleanupAgentScratch(root, later(), 7, [owner])).toEqual([]);
    expect(await NodeFSP.readFile(file, "utf8")).toBe("hello");
  });
});
