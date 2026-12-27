// @effect-diagnostics nodeBuiltinImport:off -- Electron's Node child uses a bidirectional IPC channel.
import * as NodeChildProcess from "node:child_process";

const active = new Set<string>();

/** One profile per site. The helper owns its Chrome child and closes it on IPC disconnect. */
export async function launchWebChat(
  studioPath: string,
  site: string,
  mode: "layout" | "open",
  profileId = "web-ai",
): Promise<{ changed: boolean; error?: string }> {
  const key = profileId + "/" + site;
  if (active.has(key)) return { changed: false, error: "Окно этого веб-чата уже открыто." };
  active.add(key);
  try {
    return await new Promise<{ changed: boolean; error?: string }>((resolve, reject) => {
      const child = NodeChildProcess.fork(studioPath, [site, mode], {
        execPath: process.execPath,
        execArgv: [],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", MT_WEB_AI_PROFILE: profileId },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      let changed = false;
      let error: string | undefined;
      child.once("error", reject);
      child.on("message", (message: unknown) => {
        if (!message || typeof message !== "object") return;
        if ("changed" in message) changed = message.changed === true;
        if ("error" in message && typeof message.error === "string") error = message.error;
      });
      child.once("exit", (code) => {
        if (error || code !== 0)
          resolve({ changed: false, error: error ?? "Окно веб-чата закрылось с ошибкой." });
        else resolve({ changed });
      });
    });
  } catch {
    return { changed: false, error: "Не удалось открыть веб-чат." };
  } finally {
    active.delete(key);
  }
}
