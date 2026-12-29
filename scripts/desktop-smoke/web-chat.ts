// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- CLI smoke test of the packaged ACP process and Electron guest.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { DesktopBridge } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type { ElectronApplication, Page } from "playwright-core";

/** Exercise the real preload, IPC handler, bundled scripts and embedded guest.
 * The unique, in-memory partition serves only a local page. No login is used. */
export async function checkEmbeddedWebChat(app: ElectronApplication, page: Page, home: string) {
  const uuid = await SecureRandom.SecureRandom.pipe(
    Effect.flatMap((random) => random.uuidV4()),
    Effect.provide(NodeCrypto.layer),
    Effect.runPromise,
  );
  const profileId = "web-ai-" + uuid;
  const setup = await page.evaluate(async () => {
    const chat = (window as Window & { desktopBridge?: DesktopBridge }).desktopBridge?.webChat;
    if (!chat) throw Error("Web AI is missing from the preload.");
    return chat({ mode: "setup", site: "chatgpt" });
  });
  if (!setup.runtime || !setup.script || setup.error) throw Error("Missing packaged Web AI agent.");
  const frame = JSON.stringify({ jsonrpc: "2.0", method: "initialize", params: {}, id: 1 });
  const reply = NodeChildProcess.execFileSync(setup.runtime, [setup.script], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      HOME: home,
      USERPROFILE: home,
      QAGENTS_CHAT_PROVIDER: "",
      QAGENTS_WEB_AI_PROFILE: profileId,
      QAGENTS_WEB_AI_TOKEN: "",
      QAGENTS_WEB_AI_PIPE: "",
    },
    input: frame + "\n",
    timeout: 15_000,
    windowsHide: true,
    encoding: "utf8",
  });
  const response = JSON.parse(reply);
  if (response.id !== 1 || response.result?.protocolVersion !== 1)
    throw Error("The packaged Web AI agent failed to initialize.");
  const fixture = await app.evaluateHandle(({ session, webContents }, id) => {
    const isolated = session.fromPartition("qa-web-" + id + "-chatgpt", { cache: false });
    if (isolated.isPersistent()) throw Error("Unexpected saved Web AI session.");
    isolated.protocol.handle("https", (request) => {
      if (new URL(request.url).origin !== "https://chatgpt.com")
        return new Response(null, { status: 403 });
      return new Response('<html><body><textarea id="test-site"></textarea></body></html>', {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });
    const guest = () => webContents.getAllWebContents().find((item) => item.session === isolated);
    return {
      async check() {
        for (let i = 0; i < 180; i++) {
          const current = guest();
          if (current?.getURL().startsWith("https://chatgpt.com/")) {
            const ready = await current.executeJavaScript(
              "!!document.querySelector('#test-site') && document.querySelector('html > div')?.offsetWidth > 0",
            );
            if (ready) {
              current.close();
              return;
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw Error("The packaged Web AI layout editor did not appear.");
      },
      clean() {
        guest()?.close();
        isolated.protocol.unhandle("https");
      },
    };
  }, profileId);
  try {
    await Promise.all([
      page.evaluate(async (id) => {
        const chat = (window as Window & { desktopBridge?: DesktopBridge }).desktopBridge?.webChat;
        if (!chat) throw Error("Web AI is missing from the preload.");
        const result = await chat({ mode: "layout", site: "chatgpt", profileId: id });
        if (result.error || result.changed) throw Error(result.error || "Unexpected layout edit.");
      }, profileId),
      fixture.evaluate((handle) => handle.check()),
    ]);
  } finally {
    await fixture.evaluate((handle) => handle.clean());
    await fixture.dispose();
  }
}
