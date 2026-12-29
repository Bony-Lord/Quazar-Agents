import type { BrowserWindow } from "electron";
import type { DesktopEnvironment } from "../app/DesktopEnvironment.ts";

let locale: "en" | "ru" = "en";
export function setWebChatLanguage(language: string) {
  locale = /^ru(?:-|$)/i.test(language) ? "ru" : "en";
}
export const webChatLanguage = () => locale;

let mainWindow: BrowserWindow | undefined;
export function setWebChatWindow(window: BrowserWindow) {
  mainWindow = window;
}
export function webChatWindow() {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
}

let endpoint: { pipe: string; secret: string } | undefined;
export function registerWebChatEndpoint(value: typeof endpoint) {
  endpoint = value;
}

let directory: string | undefined;
export const webChatDirectory = () => directory;

export function webChatBootstrap(
  env: Pick<DesktopEnvironment["Service"], "path" | "rootDir" | "resourcesPath" | "isPackaged">,
) {
  if (!endpoint) return {};
  directory = env.isPackaged
    ? env.path.join(env.resourcesPath, "qagents-web-assistant")
    : env.path.join(env.rootDir, "scripts", "lib");
  return {
    desktopWebChat: {
      ...endpoint,
      runtime: process.execPath,
      script: env.path.join(directory, "web-assistant-acp.mjs"),
    },
  };
}
