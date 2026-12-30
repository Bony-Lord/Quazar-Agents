// Offline integration check. Run with node apps/desktop/scripts/web-chat-smoke.cjs.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");

if (!process.versions.electron) {
  const { spawnSync } = require("node:child_process");
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "qa-web-smoke-"));
  try {
    for (const phase of ["seed", "verify"]) {
      const env = {
        ...process.env,
        QA_WEB_SMOKE: userData,
        QA_WEB_PHASE: phase,
        HOME: userData,
        USERPROFILE: userData,
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.QAGENTS_WEB_AI_PROFILE;
      const run = spawnSync(require("electron"), ["--user-data-dir=" + userData, __filename], {
        windowsHide: true,
        env,
        timeout: 65000,
        encoding: "utf8",
      });
      if (run.error) {
        console.log(run.stdout?.slice(-1400), run.stderr?.slice(-1200));
        throw run.error;
      }
      console.log(run.stdout?.slice(-1400));
      if (run.status !== 0) throw Error((run.stderr || "Electron failed").slice(-1800));
    }
  } finally {
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  }
} else {
  const { app, BrowserWindow, session } = require("electron");
  process.on("uncaughtException", (error) => {
    console.error(error.stack);
    app.exit(1);
  });
  process.on("unhandledRejection", (error) => {
    console.error(error);
    app.exit(1);
  });
  const dir = process.env.QA_WEB_SMOKE;
  if (!dir || !path.basename(dir).startsWith("qa-web-smoke-"))
    throw Error("Run the isolated smoke check with Node.");
  assert.equal(os.homedir(), dir, "The smoke test needs an isolated home");
  app.setPath("userData", dir);
  app
    .whenReady()
    .then(async () => {
      setTimeout(() => {
        console.error(
          "Timed out",
          require("electron")
            .webContents.getAllWebContents()
            .map((c) => c.getURL().slice(0, 40)),
        );
        app.exit(1);
      }, 48000);
      const { webPartition } = await import("../src/webChat/embeddedView.ts");
      const { runWebChat, configureWebChatSites } = await import("../src/webChat/launchWebChat.ts");
      const { setWebChatWindow } = await import("../src/webChat/endpoint.ts");
      const lib = path.resolve(__dirname, "../../../scripts/lib");
      const settings = (input) =>
        configureWebChatSites(path.join(lib, "web-assistant-sites.mjs"), input);
      const { webModels, webRoot } = await import("../../../scripts/lib/web-assistant-layout.mjs");
      const { sites } = await import("../../../scripts/lib/web-assistant-runner.mjs");
      const { installWebChatSidebar } = await import("../src/webChat/sidebarInset.ts");
      const { WEB_CHAT_SIDEBAR_CHANNEL } = await import("../src/ipc/channels.ts");
      const preload = path.join(dir, "sidebar-preload.cjs");
      fs.writeFileSync(
        preload,
        `const { ipcRenderer, webFrame } = require("electron");
         (${installWebChatSidebar.toString()})(ipcRenderer, webFrame, ${JSON.stringify(WEB_CHAT_SIDEBAR_CHANNEL)});`,
      );
      const owner = new BrowserWindow({
        show: false,
        width: 1920,
        height: 840,
        useContentSize: true,
        enableLargerThanScreen: true,
        webPreferences: { preload, backgroundThrottling: false },
      });
      await owner.loadURL(
        "data:text/html," +
          encodeURIComponent(`<!doctype html><style>body{margin:0}#bar{width:254px}</style>
            <div data-slot="sidebar-wrapper" style="display:flex">
              <div data-slot="sidebar" data-side="left">
                <div data-slot="sidebar-gap" id="bar"></div><div data-app-sidebar></div>
              </div><main data-slot="sidebar-inset" style="flex:1"></main>
            </div>`),
      );
      setWebChatWindow(owner);
      assert.ok(webRoot.startsWith(dir + path.sep));
      const profileId = "web-ai",
        site = "chatgpt";
      const second = "web-ai-12345678-9abc-4def-8123-456789012345";
      const page = String.raw`<html><meta charset="utf-8"><style>[hidden]{display:none!important}</style>
      <button id="pick" data-testid="model-switcher-dropdown-button" aria-expanded="false">Small</button>
      <div id="list" role="listbox" hidden><div><button role="option">Small</button></div><div><button role="option">Big</button></div><button role="option" disabled>Blocked</button></div>
      <button id="effort" data-testid="reasoning-effort" aria-expanded="false">Low</button>
      <div id="efforts" role="listbox" hidden><button role="option">Low</button><button role="option">High</button></div>
      <textarea id="prompt-textarea"></textarea><button id="send" data-testid="send-button">Send</button>
      <button id="busy" hidden data-testid="stop-button">Stop</button>
      <script>
      for(const [menu,items] of [[pick,list],[effort,efforts]]){
        const toggle=open=>{items.hidden=!open;menu.setAttribute("aria-expanded",String(open));};
        menu.onclick=()=>toggle(items.hidden);
        for(const child of items.querySelectorAll("button"))child.onclick=()=>{menu.textContent=child.textContent;toggle(false);};
        addEventListener("keydown",event=>{if(event.key==="Escape") toggle(false);});
      }
      send.onclick=()=>{
        busy.hidden=false;
        const prompt=document.querySelector("textarea").value;
        if(prompt==="slow"){localStorage.setItem("pending-turn","yes");return;}
        if(prompt==="remember")localStorage.setItem("test-login","saved");
        const reply=document.createElement("div");reply.dataset.messageAuthorRole="assistant";
        reply.textContent=[localStorage.getItem("test-login")||"guest",pick.innerText,effort.innerText,document.querySelector("textarea").value].join("|");
        document.body.append(reply);
        const copy=document.createElement("button");copy.dataset.testid="copy-turn-action-button";copy.textContent="Copy";document.body.append(copy);
        busy.hidden=true;
      }
      </script></html>`;
      for (const id of [profileId, second])
        for (const remember of [true, false]) {
          const partition = webPartition(id, site, remember);
          const scoped = session.fromPartition(partition, { cache: false });
          assert.equal(scoped.isPersistent(), remember);
          scoped.protocol.handle("https", (request) => {
            assert.equal(new URL(request.url).origin, "https://chatgpt.com");
            return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
          });
        }
      const run = (mode, id, extra = {}, signal) =>
        runWebChat(lib, { mode, site, profileId: id, ...extra }, signal);
      if (process.env.QA_WEB_PHASE === "verify") {
        const restored = await Promise.all([
          run("turn", profileId, { input: "private" }),
          run("turn", second, { input: "restored" }),
        ]);
        assert.deepEqual(
          restored.map((x) => x.answer ?? x.error),
          ["guest|Small|Low|private", "saved|Small|Low|restored"],
        );
        assert.equal(
          (await settings({ mode: "privacy", remember: false, profileId: second })).changed,
          true,
        );
        const clean = await run("turn", second, { input: "incognito" });
        assert.equal(clean.answer, "guest|Small|Low|incognito");
        console.log(
          "PASS private session discarded, saved session restored across launches and isolated on toggle",
        );
        app.quit();
        return;
      }
      assert.equal(
        (await settings({ mode: "privacy", remember: true, profileId: second })).remember,
        true,
      );
      const opened = run("open", profileId);
      opened.catch((error) => console.error(error.stack));
      for (let i = 0; i < 140; i++) {
        if ((await webModels({ chatgpt: sites.chatgpt }, webRoot)).length >= 7) break;
        await delay(80);
      }
      assert.equal(BrowserWindow.getAllWindows().length, 1);
      const children = owner.contentView.children;
      assert.equal(children.length, 2);
      const checkFrame = async (label) => {
        const left = Math.round(
          (await owner.webContents.executeJavaScript(
            "document.querySelector('main').getBoundingClientRect().left",
          )) * owner.webContents.getZoomFactor(),
        );
        const { width, height } = owner.getContentBounds();
        const aligned = () =>
          owner.contentView.children.every((view) => {
            const rect = view.getBounds();
            return rect.x === left && rect.x + rect.width === width;
          });
        for (let i = 0; i < 50 && !aligned(); i++) await delay(20);
        for (const [i, view] of owner.contentView.children.entries()) {
          const rect = view.getBounds();
          assert.equal(rect.x, left, label + ": view " + i + " starts at the sidebar edge");
          assert.equal(rect.x + rect.width, width, label + ": no gap on the right");
          if (i !== 1) assert.equal(rect.y + rect.height, height, label + ": full height");
        }
        console.log("PASS", label, "window", width, "left", left);
      };
      await checkFrame("initial Web AI");
      assert.deepEqual((await settings({ mode: "sites", profileId })).occupied, [site]);
      for (const mode of ["removeProfile", "removeSite"])
        assert.equal((await settings({ mode, profileId, site })).changed, false);
      await owner.webContents.executeJavaScript(
        "document.querySelector('#bar').style.width='368px'",
      );
      await checkFrame("dragged sidebar");
      owner.setContentSize(1000, 690);
      await checkFrame("narrow window");
      owner.webContents.setZoomFactor(1.25);
      await checkFrame("zoomed interface");
      await owner.webContents.executeJavaScript("document.querySelector('#bar').style.width='0px'");
      await checkFrame("hidden sidebar");
      owner.webContents.setZoomFactor(1);
      await owner.webContents.executeJavaScript(
        "document.querySelector('#bar').style.width='254px'",
      );
      await checkFrame("reopened sidebar");
      assert.equal(
        await children[1].webContents.executeJavaScript("document.querySelector('a').title"),
        "Back",
      );
      assert.equal((await webModels({ chatgpt: sites.chatgpt }, webRoot)).length, 7);
      await children[0].webContents.executeJavaScript("localStorage.setItem('test-login','first')");
      const results = await Promise.all([
        run("turn", profileId, { model: "Big", reasoning: "High", input: "alpha" }),
        run("turn", profileId, { model: "Small", reasoning: "Low", input: "beta" }),
        run("turn", second, { input: "gamma" }),
      ]);
      assert.deepEqual(
        results.map((r) => r.answer ?? r.reason),
        ["first|Big|High|alpha", "first|Small|Low|beta", "guest|Small|Low|gamma"],
      );
      // Wait until one site has accepted its prompt before cancelling just that guest.
      const controller = new AbortController();
      const slow = run("turn", profileId, { input: "slow" }, controller.signal);
      const other = run("turn", second, { input: "remember" });
      const started = () =>
        children[0].webContents.executeJavaScript("localStorage.getItem('pending-turn')");
      for (let attempt = 0; attempt < 125 && !(await started()); attempt++) await delay(80);
      assert.equal(await started(), "yes");
      assert.equal((await settings({ mode: "privacy", remember: true, profileId })).changed, false);
      controller.abort();
      assert.equal((await slow).answer, undefined);
      assert.equal((await other).answer, "saved|Small|Low|remember");
      session.fromPartition(webPartition(second, site, true)).flushStorageData();
      await children[1].webContents
        .executeJavaScript("document.querySelector('a:last-child').click()")
        .catch(() => {});

      assert.equal((await opened).changed, true);
      assert.equal(owner.contentView.children.length, 0);
      assert.equal(owner.webContents.ipc.listenerCount(WEB_CHAT_SIDEBAR_CHANNEL), 0);

      const { setWebChatLanguage } = await import("../src/webChat/endpoint.ts");
      setWebChatLanguage("ru-RU");
      const layout = run("layout", profileId);
      layout.catch((error) => console.error(error.stack));
      for (let i = 0; i < 50 && owner.contentView.children.length < 2; i++) await delay(80);

      assert.equal(owner.contentView.children.length, 2);
      const editor = owner.contentView.children[0].webContents;
      const editorReady = () =>
        editor
          .executeJavaScript(
            "document.documentElement.querySelector(':scope > div')?.offsetWidth > 0",
          )
          .catch(() => false);
      for (let i = 0; i < 125 && !(await editorReady()); i++) await delay(80);
      assert.equal(await editorReady(), true, "layout editor was not mounted");
      await checkFrame("layout editor");
      assert.equal(
        await owner.contentView.children[1].webContents.executeJavaScript(
          "document.querySelector('a').title",
        ),
        "Назад",
      );
      assert.equal(
        await owner.contentView.children[0].webContents.executeJavaScript(
          "localStorage.getItem('test-login')",
        ),
        "first",
      );

      owner.contentView.children[0].webContents.close();
      await layout;
      assert.equal(owner.contentView.children.length, 0);
      const partitions = [site, "gemini"].flatMap((key) =>
        [false, true].map((saved) => session.fromPartition(webPartition(profileId, key, saved))),
      );
      for (const scoped of partitions)
        await scoped.cookies.set({ url: "https://example.invalid", name: "test", value: "seed" });
      const removed = await settings({ mode: "removeSite", profileId, site });
      assert.deepEqual(removed.occupied, []);
      assert.deepEqual(
        await Promise.all(
          partitions.map(async (scoped) => (await scoped.cookies.get({ name: "test" })).length),
        ),
        [0, 0, 1, 1],
      );
      console.log("PASS removed only the selected site in both privacy modes");
      console.log(
        "PASS embedded site, editor, 7 choices, 2 accounts, 3 parallel replies, selective cancellation, cleanup",
      );
      app.quit();
    })
    .catch((error) => {
      console.error(error.stack);
      app.exit(1);
    });
}
