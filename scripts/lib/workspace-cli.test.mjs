import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

NodeTest.test(
  "workspace tools run through the upgraded profile link without running on import",
  async (t) => {
    const parent = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "qagents-workspace-"));
    const link = NodePath.join(parent, ".qagents");
    t.after(async () => {
      await NodeFSP.unlink(link).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      await NodeFSP.rmdir(parent);
    });
    await NodeFSP.symlink(import.meta.dirname, link, "junction");
    for (const [file, usage] of [
      ["project-map.mjs", /Use update --root/],
      ["history-archive.mjs", /Use archive, compact/],
      ["economical-router.mjs", /Use --domain/],
      ["web-assistant-runner.mjs", /Usage: web-assistant-runner/],
    ]) {
      // No arguments should hit usage validation, never a provider or the user's data.
      const result = NodeChildProcess.spawnSync(process.execPath, [NodePath.join(link, file)], {
        windowsHide: true,
        encoding: "utf8",
        timeout: 15_000,
      });
      NodeAssert.ifError(result.error);
      NodeAssert.equal(result.status, 1, file);
      NodeAssert.match(result.stderr, usage);
      NodeAssert.equal(result.stdout, "");
      await import("./" + file);
    }
  },
);
