// @effect-diagnostics nodeBuiltinImport:off -- Electron's Node child uses a bidirectional IPC channel.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import type { DesktopWebChatRequest, DesktopWebChatResult } from "@t3tools/contracts";

const active = new Set<string>();

export async function configureWebChatSites(
  modulePath: string,
  input: Extract<DesktopWebChatRequest, { mode: "sites" | "addSite" | "removeSite" }>,
): Promise<DesktopWebChatResult> {
  if (input.mode === "removeSite" && active.has(input.profileId + "/" + input.site))
    return { changed: false, error: "Сначала закройте окно этого сайта." };
  try {
    // Load only MT's bundled module. The renderer never supplies a module or filesystem path.
    const api: { configureWebSites: (value: typeof input) => Promise<DesktopWebChatResult> } =
      await import(NodeURL.pathToFileURL(modulePath).href);
    return await api.configureWebSites(input);
  } catch (error) {
    const message =
      error instanceof Error && !("code" in error)
        ? error.message
        : "Не удалось обновить список веб-чатов.";
    return { changed: false, error: message };
  }
}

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
