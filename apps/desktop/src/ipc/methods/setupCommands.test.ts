import { expect, it, vi } from "vite-plus/test";
import { setupCommands } from "./setupCommands.ts";

const notify = vi.fn();
const profile = JSON.stringify([
  { login: "work", active: true, state: "success", tokenSource: "secret" },
  { login: "--flag", active: false, state: "success" },
  { login: "old", active: false, state: "error" },
]);
it("only returns authenticated account names and rejects unlisted switches", async () => {
  const send = vi.fn().mockResolvedValue(profile);
  const run = setupCommands(send, "win32");
  expect(await run({ action: "githubAccounts" }, notify)).toEqual({
    accounts: [{ login: "work", active: true }],
  });
  expect(await run({ action: "switchGitHub", login: "old", russian: false }, notify)).toEqual({
    error: "denied",
  });
  expect(send.mock.calls.every(([call]) => call.args[1] === "status")).toBe(true);
});
it("checks that the selected account became active", async () => {
  const send = vi.fn().mockResolvedValue(profile.replace('"active":true', '"active":false'));
  const run = setupCommands(send, "win32");
  expect(await run({ action: "switchGitHub", login: "work", russian: false }, notify)).toEqual({
    error: "failed",
  });
  expect(send.mock.calls[1]?.[0].args).toEqual([
    "auth",
    "switch",
    "--hostname",
    "github.com",
    "--user",
    "work",
  ]);
});
it("uses the browser login and never echoes CLI errors", async () => {
  const send = vi.fn().mockRejectedValue(Error("sensitive diagnostic"));
  const run = setupCommands(send, "win32");
  expect(await run({ action: "loginGitHub", russian: false }, notify)).toEqual({ error: "failed" });
  expect(send.mock.calls[0]?.[0].args).toContain("--web");
  expect(notify).not.toHaveBeenCalled();
});
it("uses only the official package identifiers on Windows", async () => {
  const send = vi.fn().mockResolvedValue("");
  vi.stubEnv("LOCALAPPDATA", "C:/Users/test/AppData/Local");
  try {
    const run = setupCommands(send, "win32");
    for (const action of ["installGitHub", "installOllama"] as const)
      expect(await run({ action, russian: false }, notify)).toEqual({});
    expect(send.mock.calls.map(([cmd]) => cmd.args[5])).toEqual(["GitHub.cli", "Ollama.Ollama"]);
    expect(
      await setupCommands(send, "linux")({ action: "installOllama", russian: false }, notify),
    ).toEqual({ error: "unsupported" });
  } finally {
    vi.unstubAllEnvs();
  }
});
