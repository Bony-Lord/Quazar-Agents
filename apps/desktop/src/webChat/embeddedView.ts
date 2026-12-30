// @effect-diagnostics globalTimers:off -- Electron owns the guest and its native events.
import {
  WebContentsView,
  session,
  type BrowserWindow,
  type WebContents,
  type Session,
} from "electron";
import type { ConnectOverCDPTransport } from "playwright-core";
import { WEB_CHAT_SIDEBAR_CHANNEL } from "../ipc/channels.ts";
import { createCdpRelayConnection } from "../preview/CdpRelay.ts";
import { webChatLanguage } from "./endpoint.ts";

const initialized = new WeakSet<Session>();
export function webPartition(profileId: string, site: string, remember: boolean) {
  return (remember ? "persist:" : "") + "qa-web-" + profileId + "-" + site;
}

export async function clearWebAccount(profileId: string, site: string) {
  // Either privacy mode may have been used for the same login.
  for (const remember of [false, true]) {
    const scoped = session.fromPartition(webPartition(profileId, site, remember), { cache: false });
    await scoped.clearStorageData();
    await scoped.clearCache();
    await scoped.clearAuthCache();
    await scoped.cookies.flushStore();
  }
}

/** CDP stays inside the desktop process. There is no debug port and no page preload. */
function guestTransport(guest: WebContents): ConnectOverCDPTransport {
  const debuggerApi = guest.debugger;
  debuggerApi.attach("1.3");
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    debuggerApi.removeListener("message", event);
    if (!guest.isDestroyed() && debuggerApi.isAttached()) debuggerApi.detach();
    transport.onclose?.();
  };
  const relay = createCdpRelayConnection(
    {
      send: (method, params, sessionId) => debuggerApi.sendCommand(method, params, sessionId),
      receivesScreencast: () => false,
      ackScreencastFrame: () => {},
      targetId: async () =>
        (await debuggerApi.sendCommand("Target.getTargetInfo")).targetInfo.targetId,
      title: () => guest.getTitle(),
      url: () => guest.getURL() || "about:blank",
      userAgent: () => guest.getUserAgent(),
      setDownloadDirectory: () => {},
    },
    (raw) => {
      if (!closed) transport.onmessage?.(JSON.parse(raw));
    },
    close,
  );
  const event = (_: unknown, method: string, params: unknown, id?: string) =>
    relay.event(method, params, id);
  const transport: ConnectOverCDPTransport = {
    send: (message) => relay.receive(JSON.stringify(message)),
    close,
  };
  debuggerApi.on("message", event);
  debuggerApi.once("detach", close);
  guest.once("destroyed", close);
  return transport;
}

const safePage = (raw: string) => {
  const url = URL.parse(raw);
  return !!url && url.protocol === "https:" && !url.username && !url.password;
};

export function createWebGuest(input: {
  owner?: BrowserWindow | undefined;
  profileId: string;
  site: string;
  remember: boolean;
  origin: string;
}) {
  const { owner, site, profileId, remember, origin } = input;
  const partition = webPartition(profileId, site, remember);
  const isolated = session.fromPartition(partition, { cache: false });
  if (!initialized.has(isolated)) {
    initialized.add(isolated);
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.on("will-download", (event) => event.preventDefault());
  }
  const guestOptions = {
    session: isolated,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    backgroundThrottling: false,
  };
  const siteView = new WebContentsView({ webPreferences: guestOptions });
  const guest = siteView.webContents;
  const toolbar = owner
    ? new WebContentsView({
        webPreferences: {
          partition: "qa-web-controls",
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      })
    : undefined;
  const popups: WebContentsView[] = [];
  let ended = false;
  let collapsed = false;
  let sidebarEdge = 0;
  const active = () => popups.at(-1)?.webContents ?? guest;
  const resize = () => {
    if (ended || owner?.isDestroyed()) return;
    const bounds = owner?.getContentBounds() ?? { width: 1050, height: 840 };
    const x = Math.max(0, Math.min(sidebarEdge, bounds.width - 1));
    const width = Math.max(1, bounds.width - x);
    const y = owner ? 80 : 0;
    toolbar?.setBounds({
      x: collapsed ? Math.max(x, bounds.width - 260) : x,
      y: 36,
      width: collapsed ? Math.min(width, 260) : width,
      height: 44,
    });
    for (const view of [siteView, ...popups]) {
      view.setBounds({ x, y, width, height: Math.max(1, bounds.height - y) });
      view.setVisible(!collapsed);
    }
  };
  const onSidebar = (event: Electron.IpcMainEvent, edge: unknown) => {
    if (
      !owner ||
      ended ||
      owner.isDestroyed() ||
      event.senderFrame !== owner.webContents.mainFrame ||
      typeof edge !== "number" ||
      !Number.isSafeInteger(edge) ||
      edge < 0 ||
      edge >= owner.getContentBounds().width ||
      edge === sidebarEdge
    )
      return;
    sidebarEdge = edge;
    resize();
  };
  const remove = (view: WebContentsView) => {
    // Electron clears the view's webContents before emitting "destroyed".
    const contents = view.webContents;
    if (owner && !owner.isDestroyed()) owner.contentView.removeChildView(view);
    if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
  };
  const close = () => {
    if (ended) return;
    ended = true;
    owner?.removeListener("resize", resize);
    owner?.removeListener("closed", close);
    if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed()) {
      const host = owner.webContents;
      host.removeListener("did-start-loading", close);
      host.ipc.removeListener(WEB_CHAT_SIDEBAR_CHANNEL, onSidebar);
      if (host.ipc.listenerCount(WEB_CHAT_SIDEBAR_CHANNEL) === 0) {
        host.send(WEB_CHAT_SIDEBAR_CHANNEL, false);
      }
    }
    for (const popup of popups.splice(0)) remove(popup);
    if (toolbar) remove(toolbar);
    remove(siteView);
  };
  function bindPage(contents: WebContents) {
    const guard = (event: Electron.Event, url: string) => {
      if (!safePage(url) || (!owner && new URL(url).origin !== origin)) event.preventDefault();
    };
    contents.on("will-navigate", guard);
    contents.on("will-redirect", guard);
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.on("before-input-event", (event, key) => {
      if (key.type === "keyDown" && (key.control || key.meta) && key.key.toLowerCase() === "w") {
        event.preventDefault();
        if (contents === guest) close();
        else contents.close();
      }
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (!owner || ended || popups.length >= 2 || (!safePage(url) && url !== "about:blank"))
        return { action: "deny" };
      return {
        action: "allow",
        overrideBrowserWindowOptions: { webPreferences: guestOptions },
        createWindow: (options) => {
          const popup = new WebContentsView({
            webPreferences: { ...options.webPreferences, ...guestOptions },
          });
          popups.push(popup);
          owner.contentView.addChildView(popup);
          bindPage(popup.webContents);
          popup.webContents.once("destroyed", () => {
            const i = popups.indexOf(popup);
            if (i !== -1) popups.splice(i, 1);
            if (!owner.isDestroyed()) owner.contentView.removeChildView(popup);
            if (!ended && !active().isDestroyed()) active().focus();
          });
          resize();
          return popup.webContents;
        },
      };
    });
    const display = () => {
      if (
        ended ||
        !toolbar?.webContents ||
        toolbar.webContents.isDestroyed() ||
        contents !== active()
      )
        return;
      const host = URL.parse(contents.getURL())?.host || new URL(origin).host;
      // The toolbar is trusted, never render a remote page's title or URL query as HTML.
      void toolbar.webContents
        .executeJavaScript("document.querySelector('strong').textContent=" + JSON.stringify(host))
        .catch(() => {});
    };
    contents.on("did-navigate", display);
    contents.on("did-navigate-in-page", display);
  }
  bindPage(guest);
  guest.once("destroyed", close);
  guest.once("render-process-gone", close);
  const ready = async () => {
    if (owner && toolbar) {
      owner.on("resize", resize);
      owner.once("closed", close);
      owner.webContents.once("did-start-loading", close);
      owner.webContents.ipc.on(WEB_CHAT_SIDEBAR_CHANNEL, onSidebar);
      owner.webContents.send(WEB_CHAT_SIDEBAR_CHANNEL, true);
      owner.contentView.addChildView(siteView);
      owner.contentView.addChildView(toolbar);
      toolbar.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      toolbar.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        const action = URL.parse(url)?.pathname;
        if (action === "/close") {
          if (popups.length) active().close();
          else close();
        } else if (action === "/back" && active().navigationHistory.canGoBack())
          active().navigationHistory.goBack();
        else if (action === "/reload") active().reload();
        else if (action === "/toggle") {
          collapsed = !collapsed;
          resize();
          if (!collapsed) active().focus();
        }
      });
      const locale = webChatLanguage();
      const ru = locale === "ru";
      const privacy = remember
        ? ru
          ? "Вход сохраняется"
          : "Stay signed in"
        : ru
          ? "Инкогнито"
          : "Incognito";
      const html = `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
        <style>*{box-sizing:border-box}body{display:flex;align-items:center;margin:0;padding:5px 10px;height:44px;gap:8px;font:13px system-ui;background:#191c25;color:#fafaff;overflow:hidden}
        strong{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}a{padding:5px 10px;border-radius:6px;color:inherit;text-decoration:none;background:#303541;font-size:16px}a:hover,a:focus{background:#565f75}span{color:#b4c8ee;white-space:nowrap}@media(max-width:450px){span,.wide{display:none}}</style>
        <a class="wide" href="https://controls.invalid/back" title="${ru ? "Назад" : "Back"}">←</a><a class="wide" href="https://controls.invalid/reload" title="${ru ? "Обновить" : "Reload"}">↻</a>
        <strong>${new URL(origin).host}</strong><span>${privacy} · ${profileId === "web-ai" ? "Web AI 1" : /^web-ai-\d+$/u.test(profileId) ? "Web AI " + profileId.slice(7) : profileId.slice(-6)}</span>
        <a href="https://controls.invalid/toggle" title="${ru ? "Свернуть или развернуть" : "Collapse or expand"}">↕</a><a href="https://controls.invalid/close" title="${ru ? "Закрыть" : "Close"}">✕</a>`;
      await toolbar.webContents.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    }
    resize();
    await guest.loadURL("about:blank");
    return guestTransport(guest);
  };
  return { ready, close };
}
