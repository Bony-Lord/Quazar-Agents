// @effect-diagnostics nodeBuiltinImport:off -- fixed native programs, argv only. No shell or renderer-supplied executable.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { DesktopSetupRequest, DesktopSetupResult } from "@t3tools/contracts";

export function githubCli(platform: NodeJS.Platform) {
  if (platform === "win32" && process.env.ProgramFiles) {
    const installed = NodePath.join(process.env.ProgramFiles, "GitHub CLI", "gh.exe");
    if (NodeFS.existsSync(installed)) return installed;
  }
  return "gh";
}

interface Command {
  program: string;
  args: string[];
  timeout: number;
  onCode?: (code: string) => void;
}
function execute({ program, args, timeout, onCode }: Command): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      program,
      args,
      {
        windowsHide: true,
        timeout,
        maxBuffer: 256 * 1024,
        encoding: "utf8",
        env: { ...process.env, GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "", NO_COLOR: "1" },
      },
      (error, stdout) => {
        if (error) reject(new Error(error.code === "ENOENT" ? "unavailable" : "failed"));
        else resolve(stdout);
      },
    );
    let pending = "",
      shown = false;
    // Show only the short-lived verification code in the native dialog. Never send
    // CLI diagnostics, auth tokens or credential-store details to the renderer.
    if (onCode)
      child.stderr?.on("data", (chunk: string) => {
        if (shown) return;
        pending = (pending + chunk).slice(-4096);
        const code = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/iu.exec(pending)?.[1];
        if (code) {
          shown = true;
          onCode(code);
        }
      });
    child.stdin?.on("error", () => {}).end();
  });
}

function accounts(raw: string) {
  const data: unknown = JSON.parse(raw);
  if (!Array.isArray(data)) throw Error("Invalid account list");
  return data.flatMap((item: unknown) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("login" in item) ||
      !("active" in item) ||
      !("state" in item) ||
      item.state !== "success" ||
      typeof item.login !== "string" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/u.test(item.login) ||
      typeof item.active !== "boolean"
    )
      return [];
    return [{ login: item.login, active: item.active }];
  });
}

export function setupCommands(run = execute, platform: NodeJS.Platform) {
  let changing = false;
  const list = async () =>
    accounts(
      await run({
        program: githubCli(platform),
        args: [
          "auth",
          "status",
          "--hostname",
          "github.com",
          "--json",
          "hosts",
          "--jq",
          ".hosts | add // []",
        ],
        timeout: 20000,
      }),
    );
  return async (
    input: DesktopSetupRequest,
    notify: (code: string) => void,
  ): Promise<DesktopSetupResult> => {
    if (changing) return { error: "busy" };
    const write = input.action !== "githubAccounts";
    if (write) changing = true;
    try {
      switch (input.action) {
        case "githubAccounts":
          return { accounts: await list() };
        case "installOllama":
        case "installGitHub": {
          if (platform !== "win32" || !process.env.LOCALAPPDATA) return { error: "unsupported" };
          const id = input.action === "installGitHub" ? "GitHub.cli" : "Ollama.Ollama";
          await run({
            program: NodePath.join(
              process.env.LOCALAPPDATA,
              "Microsoft",
              "WindowsApps",
              "winget.exe",
            ),
            args: ["install", "--source", "winget", "--exact", "--id", id, "--interactive"],
            timeout: 900000,
          });
          return {};
        }
        case "loginGitHub":
          await run({
            program: githubCli(platform),
            args: [
              "auth",
              "login",
              "--hostname",
              "github.com",
              "--git-protocol",
              "https",
              "--web",
              "--skip-ssh-key",
            ],
            timeout: 600000,
            onCode: notify,
          });
          return { accounts: await list() };
        case "switchGitHub": {
          if (!(await list()).some((account) => account.login === input.login))
            return { error: "denied" };
          await run({
            program: githubCli(platform),
            args: ["auth", "switch", "--hostname", "github.com", "--user", input.login],
            timeout: 15000,
          });
          const current = await list();
          if (!current.some((account) => account.active && account.login === input.login))
            return { error: "failed" };
          return { accounts: current };
        }
        default:
          return { error: "denied" };
      }
    } catch (error) {
      return {
        error: error instanceof Error && error.message === "unavailable" ? "unavailable" : "failed",
      };
    } finally {
      if (write) changing = false;
    }
  };
}
