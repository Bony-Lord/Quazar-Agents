// @effect-diagnostics nodeBuiltinImport:off - single bounded GitHub CLI invocation in Electron main.
import { githubCli } from "./setupCommands.ts";
import * as NodeChildProcess from "node:child_process";
import {
  DesktopProfileSyncRequest,
  DesktopProfileSyncResult,
  QAGENTS_PROFILE_ARCHIVE_LIMIT,
  QuazarProfileArchive,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

type GitHub = (
  method: "GET" | "PUT" | "POST",
  endpoint: string,
  body?: unknown,
) => Promise<unknown>;

function github(home: string, platform: NodeJS.Platform): GitHub {
  return (method, endpoint, body) =>
    new Promise((resolve, reject) => {
      const args = ["api", "--hostname", "github.com", "--include", "--method", method, endpoint];
      if (body !== undefined) args.push("--input", "-");
      const child = NodeChildProcess.execFile(
        githubCli(platform),
        args,
        {
          cwd: home,
          windowsHide: true,
          encoding: "utf8",
          timeout: 25_000,
          maxBuffer: 1_300_000,
          env: {
            ...process.env,
            GH_PROMPT_DISABLED: "1",
            GH_NO_UPDATE_NOTIFIER: "1",
            GH_PAGER: "",
          },
        },
        (error, stdout) => {
          const status = /^HTTP\/\S+ (\d{3})\b/u.exec(stdout)?.[1];
          if (status === "404" && method === "GET") return resolve(null);
          if (error || !status?.startsWith("2")) {
            reject(new Error(error?.code === "ENOENT" ? "cli" : (status ?? "github")));
            return;
          }
          try {
            const header = stdout.match(/\r?\n\r?\n/u);
            if (!header || header.index === undefined) throw new Error("github");
            resolve(JSON.parse(stdout.slice(header.index + header[0].length)));
          } catch {
            reject(new Error("github"));
          }
        },
      );
      // The CLI can exit before it reads stdin (e.g. no login). Its exit status is authoritative.
      child.stdin?.on("error", () => {}).end(body === undefined ? undefined : JSON.stringify(body));
    });
}
const isRequest = Schema.is(DesktopProfileSyncRequest);
const isArchive = Schema.is(QuazarProfileArchive);
const isUser = Schema.is(Schema.Struct({ login: Schema.String }));
const isRepo = Schema.is(
  Schema.Struct({
    name: Schema.String,
    private: Schema.Literal(true),
    fork: Schema.Literal(false),
    owner: Schema.Struct({ login: Schema.String }),
  }),
);
const revision = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u));
const isFile = Schema.is(
  Schema.Struct({
    type: Schema.Literal("file"),
    encoding: Schema.Literal("base64"),
    content: Schema.String.check(Schema.isMaxLength(960_000)),
    sha: revision,
    size: Schema.optionalKey(
      Schema.Number.check(Schema.isLessThanOrEqualTo(QAGENTS_PROFILE_ARCHIVE_LIMIT)),
    ),
  }),
);
const isPut = Schema.is(Schema.Struct({ content: Schema.Struct({ sha: revision }) }));

export async function syncProfile(
  request: DesktopProfileSyncRequest,
  api: GitHub,
): Promise<DesktopProfileSyncResult> {
  if (!isRequest(request) || /\.git$/iu.test(request.repository)) return { error: "invalid" };
  const [owner, name] = request.repository.split("/");
  if (!owner || !name) return { error: "invalid" };
  const repoPath = "repos/" + request.repository;
  const path = repoPath + "/contents/qagents-sync/v1.qagents";
  try {
    const user = await api("GET", "user");
    if (!isUser(user) || user.login.toLowerCase() !== owner.toLowerCase())
      return { error: "owner" };
    const repo =
      request.action === "create"
        ? await api("POST", "user/repos", { name, private: true, auto_init: true })
        : await api("GET", repoPath);
    if (repo === null) return { error: "missing" };
    if (
      !isRepo(repo) ||
      repo.owner.login.toLowerCase() !== owner.toLowerCase() ||
      repo.name.toLowerCase() !== name.toLowerCase()
    )
      return { error: "private-only" };
    if (request.action === "create") return { revision: null };
    if (request.action === "write") {
      // Omitting sha can only create. Never re-read and overwrite on a conflict.
      const result = await api("PUT", path, {
        message: "Update encrypted Quazar Agents profile",
        content: Buffer.from(request.archive).toString("base64"),
        ...(request.revision ? { sha: request.revision } : {}),
      });
      return isPut(result) ? { revision: result.content.sha } : { error: "github" };
    }
    const current = await api("GET", path);
    // Import older archives read-only. The first save creates the new path
    // without a SHA so a concurrent migration cannot be overwritten.
    const result =
      current === null ? await api("GET", repoPath + "/contents/mtcode-sync/v1.mt") : current;
    if (result === null) return { revision: null };
    if (!isFile(result)) return { error: "invalid" };
    const archive = Buffer.from(result.content, "base64").toString("utf8");
    return isArchive(archive)
      ? { revision: current === null ? null : result.sha, archive }
      : { error: "invalid" };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "cli") return { error: "cli" };
    if ((code === "409" || code === "422") && request.action === "write")
      return { error: "conflict" };
    return { error: "github" };
  }
}

export const profileSync = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PROFILE_SYNC_CHANNEL,
  payload: DesktopProfileSyncRequest,
  result: DesktopProfileSyncResult,
  handler: Effect.fn("desktop.ipc.profile.sync")(function* (request) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.promise(() =>
      syncProfile(request, github(environment.homeDirectory, environment.platform)),
    );
  }),
});

export async function readProfileAccount(
  api: GitHub,
): Promise<{ login: string } | { error: "cli" | "github" }> {
  try {
    const user = await api("GET", "user");
    if (isUser(user) && /^[a-z0-9][a-z0-9_-]{0,99}$/iu.test(user.login))
      return { login: user.login };
  } catch (error) {
    if (error instanceof Error && error.message === "cli") return { error: "cli" };
  }
  return { error: "github" };
}

export const profileGitHubAccount = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PROFILE_GITHUB_ACCOUNT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Union([
    Schema.Struct({ login: Schema.String }),
    Schema.Struct({ error: Schema.Literals(["cli", "github"]) }),
  ]),
  handler: Effect.fn("desktop.ipc.profile.account")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.promise(() =>
      readProfileAccount(github(environment.homeDirectory, environment.platform)),
    );
  }),
});
