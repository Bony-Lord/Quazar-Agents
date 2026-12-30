// @effect-diagnostics nodeBuiltinImport:off -- Only prepackaged desktop modules can be loaded.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import type { DesktopWebChatRequest, DesktopWebChatResult } from "@t3tools/contracts";

import type { ConnectOverCDPTransport } from "playwright-core";
import { clearWebAccount, createWebGuest } from "./embeddedView.ts";
import { webChatLanguage, webChatWindow } from "./endpoint.ts";

const active = new Map<string, number>();
const updating = new Set<string>();
const editors = new Set<string>();
type Request = {
  site: string;
  profileId: string;
  mode: "open" | "layout" | "turn" | "discover";
  input?: string | undefined;
  model?: string | undefined;
  reasoning?: string | undefined;
  conversationUrl?: string | undefined;
  attachments?: string[] | undefined;
};
type CreateGuest = (origin: string, remember: boolean) => Promise<ConnectOverCDPTransport>;

export async function configureWebChatSites(
  modulePath: string,
  input: Extract<
    DesktopWebChatRequest,
    { mode: "sites" | "addSite" | "removeSite" | "removeProfile" | "privacy" }
  >,
): Promise<DesktopWebChatResult> {
  if (
    (input.mode === "privacy" || input.mode === "removeProfile") &&
    [...active.keys()].some((key) => key.startsWith(input.profileId + "/"))
  )
    return { changed: false, error: "Закройте сайт и дождитесь завершения активных ответов." };
  if (input.mode === "removeSite" && active.has(input.profileId + "/" + input.site))
    return { changed: false, error: "Сначала закройте окно этого сайта." };
  if (updating.has(input.profileId))
    return { changed: false, error: "Профиль обновляется. Повторите попытку." };
  if (input.mode !== "sites") updating.add(input.profileId);
  try {
    // Load only the bundled module. The renderer never supplies a module or filesystem path.
    const api: {
      configureWebSites: (
        value: typeof input,
        base: undefined,
        clearSession: (site: string) => Promise<void>,
      ) => Promise<DesktopWebChatResult>;
    } = await import(NodeURL.pathToFileURL(modulePath).href);
    const result = await api.configureWebSites(input, undefined, (site) =>
      clearWebAccount(input.profileId, site),
    );
    const prefix = input.profileId + "/";
    const interactive = [...editors]
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
    return { ...result, occupied: [...new Set([...(result.occupied ?? []), ...interactive])] };
  } catch (error) {
    const message =
      error instanceof Error && !("code" in error)
        ? error.message
        : "Не удалось обновить список веб-чатов.";
    return { changed: false, error: message };
  } finally {
    if (input.mode !== "sites") updating.delete(input.profileId);
  }
}

export async function runWebChat(
  dir: string,
  request: Request,
  signal?: AbortSignal,
): Promise<DesktopWebChatResult> {
  const { site, profileId, mode } = request;
  if (updating.has(profileId))
    return { changed: false, error: "Профиль обновляется. Повторите попытку." };
  const key = profileId + "/" + site;
  const visible = mode === "open" || mode === "layout";
  const owner = visible ? webChatWindow() : undefined;
  if (visible && (!owner || editors.has(key)))
    return { changed: false, error: "Вкладка уже открыта или главное окно недоступно." };
  if (visible) editors.add(key);
  active.set(key, (active.get(key) ?? 0) + 1);
  let current: ReturnType<typeof createWebGuest> | undefined;
  const close = () => current?.close();
  try {
    const api: {
      runDesktopWebChat: (
        request: Request & { locale: "ru" | "en" },
        create: CreateGuest,
        signal?: AbortSignal,
      ) => Promise<DesktopWebChatResult>;
    } = await import(NodeURL.pathToFileURL(NodePath.join(dir, "web-assistant-desktop.mjs")).href);
    return await api.runDesktopWebChat(
      { ...request, locale: webChatLanguage() },
      async (origin, remember) => {
        signal?.throwIfAborted();
        current = createWebGuest({ owner, profileId, site, remember, origin });
        signal?.addEventListener("abort", close, { once: true });
        return current.ready();
      },
      signal,
    );
  } catch {
    return {
      changed: false,
      error: "Не удалось открыть встроенный веб-чат. Проверьте подключение и вход.",
    };
  } finally {
    signal?.removeEventListener("abort", close);
    close();
    if (visible) editors.delete(key);
    const left = (active.get(key) ?? 1) - 1;
    if (left) active.set(key, left);
    else active.delete(key);
  }
}
