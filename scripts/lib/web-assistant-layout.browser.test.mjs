import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { openSiteBrowser, readLayout, runLayoutTurn, webModels } from "./web-assistant-layout.mjs";
import { connectStudio } from "./web-assistant-studio.mjs";
import { runConfiguredWebAssistant, sites } from "./web-assistant-runner.mjs";
import { configureWebSites, readWebSites } from "./web-assistant-sites.mjs";

const assert = NodeAssert.default;
const { mkdtemp, rm, writeFile } = NodeFSP;
const { tmpdir } = NodeOS;
const { join } = NodePath;
const { test } = NodeTest;

const html = `<!doctype html><meta charset="utf-8">
  <style>[hidden]{display:none!important}body{width:440px;margin:20px}button,textarea{display:block;margin:8px;min-height:28px}</style>
  <button id="picker" data-testid="model-switcher-dropdown-button">Small</button>
  <div id="options" role="listbox" hidden>
    <div id="small-wrapper"><button role="option">Small</button></div>
    <div id="big-wrapper"><button role="option">Big</button></div>
    <div id="disabled-wrapper"><button role="option" disabled>Disabled</button></div>
  </div>
  <div data-message-author-role="assistant">older answer</div>
  <button data-testid="copy-turn-action-button">Copy</button>
  <textarea id="prompt-textarea"></textarea>
  <input id="upload" type="file" multiple hidden>
  <progress role="progressbar" hidden></progress>
  <button id="send" data-testid="send-button">Send</button>
  <button id="busy" data-testid="stop-button" hidden>Stop</button>
  <div role="alert" hidden></div>
  <script>
    window.sends=[];
    picker.onclick=()=>options.hidden=!options.hidden;
    for(const entry of options.querySelectorAll('[role=option]'))entry.onclick=()=>{
      picker.textContent=entry.innerText;
      options.hidden=true;
    };
    upload.onchange=()=>{
      const bar=document.querySelector("progress");
      bar.hidden=false;
      window.finishUpload=()=>{bar.hidden=true;};
    };
    send.onclick=()=>{
      sends.push([picker.innerText,document.querySelector("textarea").value,upload.files[0]?.name]);
      if(window.siteFailure){
        const notice=document.querySelector('[role=alert]');
        notice.hidden=false;
        notice.textContent=window.siteFailure;
        return;
      }
      busy.hidden=false;
      const reply=document.createElement("div");
      reply.dataset.messageAuthorRole="assistant";
      reply.textContent="half";
      document.body.append(reply);
      window.finishAnswer=()=>{
        reply.textContent="answer complete";
        busy.hidden=true;
        const copy=document.querySelector("[data-testid=copy-turn-action-button]").cloneNode(true);
        document.body.append(copy);
        history.pushState({},"","/c/test-thread?tracking=removed");
      };
      if(window.instant) window.finishAnswer();
    };
  </script>`;

// Click the isolated panel through Chromium's accessibility tree, with a trusted pointer.
async function clickStudio(page, label) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    // Both the site and the editor have a Send button. Only click editor controls.
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const insideEditor = (node) => {
      for (let parent = byId.get(node.parentId); parent; parent = byId.get(parent.parentId)) {
        if (parent.role?.value === "region" && parent.name?.value.includes("Quazar Agents"))
          return true;
      }
      return false;
    };
    const button = nodes.find(
      (node) =>
        node.role?.value === "button" && node.name?.value.includes(label) && insideEditor(node),
    );
    assert.ok(button, "Missing control: " + label);
    const target = { backendNodeId: button.backendDOMNodeId };
    await cdp.send("DOM.scrollIntoViewIfNeeded", target);
    const {
      model: { content: box },
    } = await cdp.send("DOM.getBoxModel", target);
    await page.mouse.click((box[0] + box[4]) / 2, (box[1] + box[5]) / 2);
  } finally {
    await cdp.detach();
  }
}

for (const kind of ["built-in", "custom"])
  test(`configure a ${kind} web chat by pointing, then use its saved model, file and completion markers in a separate background turn`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "mt-chat-test-"));
    const site =
      kind === "custom"
        ? (
            await configureWebSites(
              { mode: "addSite", url: "https://assistant.example/chat", name: "Test Chat" },
              root,
            )
          ).selected
        : "chatgpt";
    const config = sites[site] ?? (await readWebSites(root))[site];
    const open = async () => {
      const context = await openSiteBrowser(site, { root, headless: true });
      await context.setOffline(true);
      await context.route("**/*", (route) =>
        route.request().isNavigationRequest()
          ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html })
          : route.abort(),
      );
      return context;
    };
    let context;
    t.after(async () => {
      await context?.close();
      await rm(root, { recursive: true, force: true });
    });
    context = await open();
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(config.url);
    const english = kind === "custom";
    const studio = await connectStudio(page, site, { root, locale: english ? "en" : "ru" });
    await studio.tick();
    assert.equal(await page.evaluate(() => typeof globalThis.qagentsLayoutStudio), "undefined");
    await clickStudio(page, english ? "Find elements" : "Найти элементы");
    await clickStudio(page, english ? "Send" : "Отправить");
    await page.locator("#send").click();
    assert.deepEqual(await page.evaluate(() => window.sends), []);
    await page.locator("#picker").click();
    await clickStudio(page, english ? "Model option" : "Пункт модели");
    await page.locator("[role=option]").nth(1).click();
    await clickStudio(page, english ? "Save" : "Сохранить");
    await studio.tick();
    assert.equal(studio.changed(), true);
    const layout = await readLayout(site, config.url, root);
    assert.ok(layout.selectors.busy && layout.selectors.uploading && layout.selectors.error);
    assert.deepEqual(layout.models, ["Small", "Big"]);
    const entries = await webModels({ [site]: config }, root);
    assert.equal(entries.length, 3);
    assert.equal(entries[2].model, "Big");
    await studio.close();
    await page.reload();
    const file = join(root, "example.txt");
    await writeFile(file, "local fixture");
    const turn = runLayoutTurn(page, {
      layout,
      input: "Read this file",
      model: "Big",
      attachments: [file],
      poll: 20,
      timeout: 5000,
    });
    const beforeFinish = turn.then((result) => assert.fail(JSON.stringify({ layout, result })));
    await Promise.race([page.waitForFunction(() => !!window.finishUpload), beforeFinish]);
    assert.deepEqual(await page.evaluate(() => window.sends), []);
    await page.evaluate(() => window.finishUpload());
    await Promise.race([page.waitForFunction(() => !!window.finishAnswer), beforeFinish]);
    assert.deepEqual(await page.evaluate(() => window.sends), [
      ["Big", "Read this file", "example.txt"],
    ]);
    await page.evaluate(() => window.finishAnswer());
    assert.equal((await turn).answer, "answer complete");
    await page.reload();
    await page.evaluate(() => {
      document.querySelector("#upload").onchange = () => {};
    });
    const ignored = await runLayoutTurn(page, {
      layout,
      input: "Do not send",
      attachments: [file],
      uploadTimeout: 250,
      poll: 20,
      timeout: 1000,
    });
    assert.equal(ignored.status, "needs_help");
    assert.equal(ignored.submitMayHaveHappened, false);
    assert.equal(ignored.attachmentTransferMayHaveStarted, true);
    assert.deepEqual(await page.evaluate(() => window.sends), []);
    await page.reload();
    await page.evaluate(() => {
      window.instant = true;
    });
    const { done: _unused, ...busyOnly } = layout.selectors;
    const instant = await runLayoutTurn(page, {
      layout: { ...layout, selectors: busyOnly },
      input: "Quick",
      poll: 60,
      timeout: 4000,
    });
    assert.equal(instant.status, "completed", instant.reason);
    assert.equal(instant.answer, "answer complete");
    await page.reload();
    await page.evaluate(() => {
      window.siteFailure = "HTTP 400 Bad Request";
    });
    const result = await runLayoutTurn(page, {
      layout,
      input: "Reject me",
      poll: 20,
      timeout: 1000,
    });
    assert.equal(result.status, "needs_help");
    assert.equal(result.siteError, "HTTP 400 Bad Request");
    assert.equal(result.submitMayHaveHappened, true);
    assert.equal(await page.evaluate(() => window.sends.length), 1);
    await context.close();
    context = undefined;
    const reply = await runConfiguredWebAssistant(site, "Next message", {
      root,
      model: "Big",
      open: async () => {
        const background = await open();
        await background.addInitScript(() => {
          window.instant = true;
        });
        return background;
      },
    });
    assert.equal(reply.status, "completed", reply.reason);
    assert.equal(reply.answer, "answer complete");
    assert.equal(reply.conversationUrl, new URL(config.url).origin + "/c/test-thread");
  });
