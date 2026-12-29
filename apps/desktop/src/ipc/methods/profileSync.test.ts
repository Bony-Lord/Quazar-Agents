import { expect, it, vi } from "vite-plus/test";
import { readProfileAccount, syncProfile } from "./profileSync.ts";

const repository = "Alice/qagents.private";
const repo = { name: "qagents.private", private: true, fork: false, owner: { login: "alice" } };
const archive = "qagents1." + "A".repeat(22) + "==." + "B".repeat(16) + "." + "C".repeat(64);
const revision = "b".repeat(40);
const file = {
  type: "file",
  encoding: "base64",
  content: Buffer.from(archive).toString("base64"),
  sha: revision,
};
const read = { action: "read" as const, repository };
const write = { action: "write" as const, repository, archive, revision };
function fixture(...responses: unknown[]) {
  return vi.fn(async (_method: string, _path: string, _body?: unknown) => {
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  });
}
it("reads only the signed-in owner's private, non-fork, fixed-path archive", async () => {
  for (const entry of [
    { ...repo, private: false },
    { ...repo, fork: true },
    { ...repo, name: "different" },
    { ...repo, owner: { login: "Bob" } },
  ]) {
    const api = fixture({ login: "alice" }, entry, file);
    expect(await syncProfile(read, api)).toEqual({ error: "private-only" });
    expect(api).toHaveBeenCalledTimes(2);
  }
  const api = fixture({ login: "alice" }, repo, file);
  expect(await syncProfile(read, api)).toEqual({ revision, archive });
  expect(api.mock.calls[2]).toEqual([
    "GET",
    "repos/Alice/qagents.private/contents/qagents-sync/v1.qagents",
  ]);
});
it("never changes account, runs a shell or forwards arbitrary paths and raw settings", async () => {
  const api = fixture({ login: "bob" });
  for (const bad of [
    "Alice/../secrets",
    "x/a?x=y",
    "alice/a.git",
    "-R",
    "alice/.",
    "alice/a\n",
    "alice/a/extra",
  ]) {
    expect(await syncProfile({ ...read, repository: bad }, api)).toEqual({ error: "invalid" });
  }
  expect(await syncProfile({ ...write, archive: '{"token":"plain"}' }, api)).toEqual({
    error: "invalid",
  });
  expect(api).not.toHaveBeenCalled();
  expect(await syncProfile(write, api)).toEqual({ error: "owner" });
  expect(api).toHaveBeenCalledTimes(1);
});
it("creates only on user action and never writes when a repository or file is missing", async () => {
  const api = fixture({ login: "Alice" }, repo);
  expect(await syncProfile({ action: "create", repository }, api)).toEqual({ revision: null });
  expect(api.mock.calls[1]).toEqual([
    "POST",
    "user/repos",
    { name: "qagents.private", private: true, auto_init: true },
  ]);
  const legacy = fixture({ login: "Alice" }, repo, null, file);
  expect(await syncProfile(read, legacy)).toEqual({ revision: null, archive });
  expect(legacy.mock.calls[3]).toEqual([
    "GET",
    "repos/Alice/qagents.private/contents/mtcode-sync/v1.mt",
  ]);
  expect(await syncProfile(read, fixture({ login: "Alice" }, repo, null, null))).toEqual({
    revision: null,
  });
  expect(await syncProfile(read, fixture({ login: "Alice" }, null))).toEqual({ error: "missing" });
});
it("sends a compare-and-swap revision, never retries a stale write, and omits sha only for new archives", async () => {
  for (const base of [revision, null]) {
    const api = fixture({ login: "Alice" }, repo, { content: { sha: "e".repeat(40) } });
    expect(await syncProfile({ ...write, revision: base }, api)).toEqual({
      revision: "e".repeat(40),
    });
    expect(api.mock.calls[2]).toEqual([
      "PUT",
      "repos/Alice/qagents.private/contents/qagents-sync/v1.qagents",
      {
        message: "Update encrypted Quazar Agents profile",
        content: file.content,
        ...(base ? { sha: base } : {}),
      },
    ]);
  }
  const conflict = fixture({ login: "Alice" }, repo, new Error("409"));
  expect(await syncProfile(write, conflict)).toEqual({ error: "conflict" });
  expect(conflict).toHaveBeenCalledTimes(3);
});
it("rejects links, raw or oversized remote data, and does not display process diagnostics", async () => {
  for (const bad of [
    { ...file, type: "symlink" },
    { ...file, content: "Zg==" },
    { ...file, size: 9999999 },
    { ...file, sha: "" },
  ]) {
    expect(await syncProfile(read, fixture({ login: "alice" }, repo, bad))).toEqual({
      error: "invalid",
    });
  }
  expect(await syncProfile(write, fixture(new Error("sensitive path")))).toEqual({
    error: "github",
  });
});

it("reads only the active login without creating or changing a repository", async () => {
  const api = fixture({ login: "Alice", email: "private@example.org" });
  expect(await readProfileAccount(api)).toEqual({ login: "Alice" });
  expect(api.mock.calls).toEqual([["GET", "user"]]);
  expect(await readProfileAccount(fixture({ login: "../other" }))).toEqual({ error: "github" });
  expect(await readProfileAccount(vi.fn().mockRejectedValue(new Error("cli")))).toEqual({
    error: "cli",
  });
});
