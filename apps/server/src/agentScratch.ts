// @effect-diagnostics nodeBuiltinImport:off -- Directory identities, link counts and single-entry removals must be checked together.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import type { StorageCleanupReportEntry, ThreadId } from "@t3tools/contracts";

const markerName = ".mt-disposable-v1";
const rootName = "agent-temporary";
const keyFor = (threadId: string) =>
  NodeCrypto.createHash("sha256").update(threadId).digest("hex").slice(0, 32);
const safeDirectory = async (dir: string) => {
  const info = await NodeFSP.lstat(dir);
  return (
    info.isDirectory() &&
    !info.isSymbolicLink() &&
    NodePath.resolve(await NodeFSP.realpath(dir)) === NodePath.resolve(dir)
  );
};
async function readOwner(dir: string) {
  const marker = NodePath.join(dir, markerName);
  const info = await NodeFSP.lstat(marker);
  if (!info.isFile() || info.nlink !== 1 || info.size > 1024) return null;
  const value = await NodeFSP.readFile(marker, "utf8");
  if (!value.startsWith("mt-disposable-v1\n")) return null;
  const owner = value.slice("mt-disposable-v1\n".length);
  return owner && keyFor(owner) === NodePath.basename(dir) ? owner : null;
}

// A turn started during a sweep must wait for its own directory only.
const inUse = new Map<string, Promise<void>>();
async function acquire(dir: string) {
  while (inUse.has(dir)) await inUse.get(dir);
  let unlock!: () => void;
  inUse.set(
    dir,
    new Promise<void>((resolve) => {
      unlock = resolve;
    }),
  );
  return () => {
    inUse.delete(dir);
    unlock();
  };
}

// One directory per thread. An existing unmarked path is never adopted.
export async function provideAgentScratch(stateDir: string, threadId: ThreadId, nowMs: number) {
  const base = await NodeFSP.realpath(stateDir);
  const root = NodePath.join(base, rootName);
  await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await safeDirectory(root))) return null;
  const dir = NodePath.join(root, keyFor(threadId));
  const release = await acquire(dir);
  try {
    const created = await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await safeDirectory(dir))) return null;
    const marker = NodePath.join(dir, markerName);
    if (created) {
      await NodeFSP.writeFile(marker, "mt-disposable-v1\n" + threadId, { flag: "wx", mode: 0o600 });
    } else {
      if ((await readOwner(dir).catch(() => null)) !== threadId) return null;
      const now = nowMs / 1000;
      await NodeFSP.utimes(marker, now, now);
    }
    return dir;
  } finally {
    release();
  }
}

type Owner = { id: ThreadId; title: string; idle: boolean; lastActivity: number };
type Entry = { file: string; size: number; mtime: number; ino: number; dir: boolean };
async function eligibleEntries(dir: string, before: number) {
  const result: Entry[] = [];
  let count = 0;
  const device = (await NodeFSP.lstat(dir)).dev;
  const inspect = async (file: string, depth: number): Promise<boolean> => {
    if (++count > 10_000 || depth > 32 || /^(?:\.git|\.svn|\.hg)$/i.test(NodePath.basename(file)))
      return false;
    const info = await NodeFSP.lstat(file);
    if (info.isSymbolicLink() || info.dev !== device || info.mtimeMs >= before) return false;
    if (info.isDirectory()) {
      if (!(await safeDirectory(file))) return false;
      for (const child of await NodeFSP.readdir(file)) {
        if (!(await inspect(NodePath.join(file, child), depth + 1))) return false;
      }
    } else if (!info.isFile() || info.nlink !== 1) return false;
    result.push({
      file,
      size: info.size,
      mtime: info.mtimeMs,
      ino: info.ino,
      dir: info.isDirectory(),
    });
    return true;
  };
  return (await inspect(dir, 0)) ? result : null;
}

export async function cleanupAgentScratch(
  stateDir: string,
  now: number,
  days: number,
  threads: readonly Owner[],
) {
  const entries: StorageCleanupReportEntry[] = [];
  if (!Number.isInteger(days) || days < 1 || days > 3650) return entries;
  const before = now - days * 86_400_000;
  const root = NodePath.join(await NodeFSP.realpath(stateDir), rootName);
  if (!(await safeDirectory(root).catch(() => false))) return entries;
  const owners = new Map<string, Owner>(threads.map((t) => [t.id, t]));
  for (const name of await NodeFSP.readdir(root)) {
    if (!/^[a-f0-9]{32}$/.test(name)) continue;
    const dir = NodePath.join(root, name);
    const release = await acquire(dir);
    let owner: Owner | undefined;
    let files = 0,
      bytes = 0;
    const report = (outcome: StorageCleanupReportEntry["outcome"], reason: string) => {
      entries.push({
        kind: "agent-temporary",
        outcome,
        reason,
        path: dir,
        projectPath: null,
        threadId: owner?.id ?? null,
        threadTitle: owner?.title ?? null,
        bytes: files ? bytes : null,
        files: files || null,
      });
    };
    try {
      if (!(await safeDirectory(dir))) continue;
      const id = await readOwner(dir).catch(() => null);
      if (!id) continue;
      owner = owners.get(id);
      if (owner && (!owner.idle || owner.lastActivity >= before)) {
        report("kept", "Чат активен или ещё не истёк срок хранения");
        continue;
      }
      const candidates = await eligibleEntries(dir, before);
      if (!candidates || (await readOwner(dir)) !== id) {
        report("kept", "Есть недавние изменения, ссылки или защищённые файлы");
        continue;
      }
      const marker = NodePath.join(dir, markerName);
      // Keep the ownership marker until all ordinary entries have been removed.
      const stamp = await NodeFSP.lstat(marker);
      if (stamp.mtimeMs >= before) continue;
      for (const item of candidates) {
        if (item.file === marker || item.file === dir) continue;
        const info = await NodeFSP.lstat(item.file);
        if (
          info.ino !== item.ino ||
          info.isSymbolicLink() ||
          !(await safeDirectory(NodePath.dirname(item.file)))
        )
          throw new Error("changed");
        if (item.dir) await NodeFSP.rmdir(item.file);
        else {
          if (
            !info.isFile() ||
            info.nlink !== 1 ||
            info.size !== item.size ||
            info.mtimeMs !== item.mtime
          )
            throw new Error("changed");
          await NodeFSP.unlink(item.file);
          files++;
          bytes += item.size;
        }
      }
      if (
        (await NodeFSP.readdir(dir)).length !== 1 ||
        (await readOwner(dir)) !== id ||
        (await NodeFSP.lstat(marker)).mtimeMs !== stamp.mtimeMs
      )
        throw new Error("changed");
      await NodeFSP.unlink(marker);
      await NodeFSP.rmdir(dir);
      report("removed", "Удалены временные файлы агента");
    } catch {
      report("failed", "Каталог изменился или занят. Очистка остановлена");
    } finally {
      release();
    }
  }
  return entries;
}
