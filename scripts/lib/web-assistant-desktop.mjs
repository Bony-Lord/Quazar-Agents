import * as NodeNet from "node:net";
import {
  browserEngine,
  markEmbeddedPage,
  readLayout,
  saveLayout,
  webProfileRoot,
} from "./web-assistant-layout.mjs";
import { markWebAccount, readWebPrivacy } from "./web-assistant-sites.mjs";
import { resolveWebSite, runConfiguredWebAssistant } from "./web-assistant-runner.mjs";
import { openWebStudio } from "./web-assistant-studio.mjs";
import { discoverWebLayout, builtInWebLayout } from "./web-assistant-discovery.mjs";

// The local desktop process owns every WebContents. Only this narrow request
// and its answer cross the pipe, never a browser context or a CDP transport.
export function desktopWebRequest(request, signal, env = process.env) {
  signal?.throwIfAborted();
  const pipe = env.QAGENTS_WEB_AI_PIPE;
  const token = env.QAGENTS_WEB_AI_TOKEN;
  if (!pipe || !token) throw Error("Нет подключения к встроенному Web AI.");
  return new Promise((resolve, reject) => {
    const socket = NodeNet.connect(pipe);
    let response = "";
    const abort = () => socket.destroy();
    signal?.addEventListener("abort", abort, { once: true });
    socket.once("connect", () =>
      socket.write(
        JSON.stringify({ ...request, profileId: env.QAGENTS_WEB_AI_PROFILE ?? "web-ai", token }) +
          "\n",
      ),
    );
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      response += chunk;
      if (response.length > 1_500_000) socket.destroy();
      if (!response.includes("\n")) return;
      try {
        const value = JSON.parse(response);
        if (value.error) reject(Error(value.error));
        else resolve(value);
      } catch {
        reject(Error("Неверный ответ Web AI."));
      }
      socket.end();
    });
    socket.once("error", () => reject(Error("Встроенный Web AI недоступен.")));
    socket.once("close", () => {
      signal?.removeEventListener("abort", abort);
      reject(
        signal?.reason ??
          Error("Связь с Web AI прервалась. Проверьте сайт перед повторной отправкой."),
      );
    });
  });
}

export async function runDesktopWebChat(request, createGuest, signal, base) {
  const { site, profileId, mode, conversationUrl } = request;
  const root = webProfileRoot(profileId, base);
  const config = await resolveWebSite(site, root);
  const origin = new URL(config.url).origin;
  const remember = await readWebPrivacy(root);
  signal?.throwIfAborted();
  const transport = await createGuest(origin, remember);
  const browser = await browserEngine().connectOverCDP(transport, {
    isLocal: true,
    noDefaults: true,
    timeout: 15000,
  });
  const context = browser.contexts()[0];
  const open = async () => context;
  let changed = false;
  try {
    if (!context?.pages()[0]) throw Error("Встроенная вкладка недоступна.");
    markEmbeddedPage(context.pages()[0]);
    const saved = await readLayout(site, config.url, root);
    if (mode === "turn") {
      const layout = saved ?? builtInWebLayout(site, origin);
      if (!layout)
        return {
          status: "needs_help",
          mapped: true,
          stage: "setup",
          reason: "Укажите элементы в разметке этого сайта.",
        };
      return await runConfiguredWebAssistant(site, request.input, {
        open,
        root,
        signal,
        layout,
        conversationUrl,
        model: request.model,
        reasoning: request.reasoning,
        attachments: request.attachments,
      });
    }
    const discover = async (page) => {
      const layout = await discoverWebLayout(page, site, origin, saved, signal);
      if (!layout || JSON.stringify(layout) === JSON.stringify(saved) || signal?.aborted) return;
      // Do not overwrite another editor's more recent manual changes.
      if (JSON.stringify(await readLayout(site, config.url, root)) !== JSON.stringify(saved))
        return;
      await saveLayout(site, config.url, layout, root);
      changed = true;
    };
    if (mode === "discover") {
      const page = context.pages()[0];
      await page.goto(config.url, { waitUntil: "domcontentloaded", timeout: 20000 });
      await discover(page);
      return { changed };
    }
    const edited = await openWebStudio(site, {
      expanded: mode === "layout",
      locale: request.locale,
      conversationUrl,
      signal,
      root,
      open,
      beforeMount: async (page) => {
        // A failed navigation must not consume a login slot. Redirects to a
        // sign-in page do count, even before a layout can be discovered.
        await markWebAccount(site, root);
        if (mode === "open") await discover(page).catch((error) => request.onDiagnostic?.(error));
      },
    });
    return { changed: changed || edited };
  } finally {
    await browser.close().catch(() => {});
  }
}
