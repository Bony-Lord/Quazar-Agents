import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  observeTurn,
  saveLayout,
  readLayout,
  webModels,
  webProfileRoot,
  validateLayout,
} from "./web-assistant-layout.mjs";
import { sites, runConfiguredWebAssistant, webConversationUrl } from "./web-assistant-runner.mjs";
import { configureWebSites, markWebAccount, readWebSites } from "./web-assistant-sites.mjs";
const assert = NodeAssert.default;
const { test } = NodeTest;
const { mkdtemp, rm } = NodeFSP;
const { tmpdir } = NodeOS;
const { join } = NodePath;
const origin = "https://chatgpt.com";
const selectors = {
  composer: "#entry",
  submit: "#send",
  reply: ".reply",
  busy: "#stop",
  done: ".copy",
  modelMenu: "#model",
  modelItem: ".choice",
};
const layout = {
  version: 1,
  origin,
  selectors,
  models: ["First", "Second"],
  defaultModel: "First",
};

test("custom sites stay in one profile, require a mapping and cannot replace built-in sites", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mt-custom-sites-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profile = "web-ai-12345678-9abc-4def-8123-456789012345";
  const account = webProfileRoot(profile, root);
  const save = (url, name = "") =>
    configureWebSites({ mode: "addSite", url, name, profileId: profile }, root);
  for (const url of [
    "https://chatgpt.com/other",
    "http://chat.example",
    "file:///test",
    "javascript:alert(1)",
    "https://u:p@chat.example",
    "https://example.com/?token=s",
    "https://example.com/#auth",
    "https://chat.example\\@bad",
    "https://foo\n.example",
  ]) {
    await assert.rejects(save(url));
  }
  const added = await save("chat.example/app");
  assert.match(added.selected, /^custom-[a-f0-9]{24}$/u);
  const id = added.selected;
  assert.deepEqual(added.sites, [
    { id, name: "chat.example", url: "https://chat.example/app", mapped: false },
  ]);
  assert.deepEqual(await readWebSites(root), {});
  await assert.rejects(save("https://chat.example/other"));
  const renamed = await save("https://chat.example/app", "My AI");
  assert.equal(renamed.sites.length, 1);
  assert.equal(renamed.selected, id);
  assert.equal(renamed.sites[0].name, "My AI");
  await assert.rejects(
    configureWebSites({ mode: "removeSite", site: "chatgpt", profileId: profile }, root),
  );
  const unmapped = await runConfiguredWebAssistant(id, "do not send", {
    root: account,
    open: () => assert.fail("not configured"),
  });
  assert.equal(unmapped.status, "needs_help");
  assert.equal(unmapped.submitMayHaveHappened, false);
  const url = "https://chat.example/app";
  await saveLayout(id, url, { ...layout, origin: "https://chat.example" }, account);
  const configs = await readWebSites(account);
  assert.equal((await webModels(configs, account)).length, 3);
  assert.equal(
    webConversationUrl(id, "https://chat.example/c/first?token=redacted", configs[id]),
    "https://chat.example/c/first",
  );
  assert.equal(webConversationUrl(id, "https://other.example/c/first", configs[id]), undefined);
  const listed = await configureWebSites({ mode: "sites", profileId: profile }, root);
  assert.equal(listed.sites[0].mapped, true);
  await configureWebSites({ mode: "removeSite", site: id, profileId: profile }, root);
  assert.deepEqual(await readWebSites(account), {});
  await assert.rejects(runConfiguredWebAssistant(id, "removed", { root: account }));
  assert.equal((await save(url)).sites[0].mapped, false);
});

test("separates saved logins and model choices, resetting only one profile", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mt-chat-profiles-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = webProfileRoot("web-ai", root);
  const second = webProfileRoot("web-ai-12345678-9abc-4def-8123-456789012345", root);
  assert.notEqual(first, second);
  for (const name of ["web-ai-../a", "web-ai-", "outside", "web-ai/abc"])
    assert.throws(() => webProfileRoot(name, root));
  await saveLayout("chatgpt", origin, layout, first);
  assert.equal(await readLayout("chatgpt", origin, second), null);
  await saveLayout(
    "chatgpt",
    origin,
    { ...layout, models: ["Third"], defaultModel: "Third" },
    second,
  );
  assert.deepEqual(
    (await webModels(sites, second)).filter((m) => m.model).map((m) => m.model),
    ["Third"],
  );
  await saveLayout("chatgpt", origin, null, second);
  assert.deepEqual(await readLayout("chatgpt", origin, first), layout);
  assert.throws(() => validateLayout(layout, "https://other.invalid"));
  assert.throws(() =>
    validateLayout({ ...layout, selectors: { ...selectors, submit: "#entry" } }, origin),
  );
  assert.throws(() =>
    validateLayout({ ...layout, selectors: { ...selectors, modelMenu: "#send" } }, origin),
  );
});

test("waits for new text, a completion marker and stable output, even during long streaming pauses", () => {
  const before = {
    errors: 0,
    error: "",
    count: 1,
    text: "old",
    done: 1,
    busy: false,
    uploading: false,
  };
  const observe = observeTurn(before, selectors);
  const partial = { ...before, count: 2, text: "first half" };
  for (let i = 0; i < 8; i++) assert.equal(observe(partial), null);
  assert.equal(observe({ ...partial, busy: true }), null);
  assert.equal(observe({ ...partial, text: "new", busy: true }), null);
  assert.equal(observe({ ...partial, done: 2, text: "new" }), null);
  assert.equal(observe({ ...partial, done: 2, text: "new" }), null);
  assert.deepEqual(observe({ ...partial, done: 2, text: "new" }), { answer: "new" });
  assert.deepEqual(observe({ ...partial, errors: 1, error: "limit" }), { error: "limit" });
});

test("waits for the configured done marker even when the stop button blinks", () => {
  const initial = { count: 1, text: "old", done: 1, busy: false, errors: 0, error: "" };
  const observe = observeTurn(initial, selectors);
  const partial = { ...initial, count: 2, text: "partial" };
  observe({ ...partial, busy: true }, 0);
  for (let i = 1; i <= 5; i++) assert.equal(observe(partial, 1000 * i), null);
  const busyOnly = observeTurn(initial, { busy: "#stop" });
  for (const ms of [0, 350, 700, 1100])
    assert.equal(busyOnly({ ...partial, sawBusy: true }, ms), null);
  assert.deepEqual(busyOnly({ ...partial, sawBusy: true }, 2100), { answer: "partial" });
});

test("interactive logins reserve a slot without a saved layout and cleanup stays local", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "qa-slots-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const profileId = "web-ai-2";
  const root = webProfileRoot(profileId, base);
  const cleared = [];
  const configure = (mode, site) =>
    configureWebSites({ mode, profileId, site }, base, async (id) => cleared.push(id));
  await markWebAccount("chatgpt", base);
  await markWebAccount("chatgpt", root);
  await markWebAccount("chatgpt", root);
  await markWebAccount("gemini", root);
  assert.deepEqual((await configure("sites")).occupied, ["chatgpt", "gemini"]);
  await assert.rejects(
    configureWebSites({ mode: "removeSite", profileId, site: "chatgpt" }, base, async () => {
      throw Error("cannot clear");
    }),
  );
  assert.deepEqual((await configure("sites")).occupied, ["chatgpt", "gemini"]);
  assert.deepEqual((await configure("removeSite", "chatgpt")).occupied, ["gemini"]);
  assert.deepEqual(cleared, ["chatgpt"]);
  await assert.rejects(configure("removeSite", "../accounts"));
  await configure("removeSite", "gemini");
  await assert.rejects(NodeFSP.stat(root), { code: "ENOENT" });
  assert.deepEqual(
    (await configureWebSites({ mode: "sites", profileId: "web-ai" }, base)).occupied,
    ["chatgpt"],
  );
  await markWebAccount("glm", root);
  await configureWebSites({ mode: "removeProfile", profileId: "web-ai" }, base);
  assert.deepEqual((await configure("sites")).occupied, ["glm"]);
});

test("removes a legacy browser login but preserves chats and other site logins", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "qa-legacy-web-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const profileId = "web-ai-2";
  const root = webProfileRoot(profileId, base);
  const settings = (mode, site) => configureWebSites({ mode, profileId, site }, base);
  for (const dir of ["chatgpt/browser", "gemini/browser", "sessions"]) {
    await NodeFSP.mkdir(join(root, dir), { recursive: true });
    await NodeFSP.writeFile(join(root, dir, "data"), "saved");
  }
  assert.deepEqual((await settings("sites")).occupied, ["chatgpt", "gemini"]);
  assert.deepEqual((await settings("removeSite", "chatgpt")).occupied, ["gemini"]);
  await assert.rejects(NodeFSP.stat(join(root, "chatgpt")), { code: "ENOENT" });
  assert.equal(await NodeFSP.readFile(join(root, "gemini/browser/data"), "utf8"), "saved");
  await settings("removeProfile");
  assert.equal(await NodeFSP.readFile(join(root, "sessions/data"), "utf8"), "saved");
});

test("does not clear another site's browser through a redirected directory", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "qa-linked-web-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const browser = join(base, "gemini/browser");
  await NodeFSP.mkdir(browser, { recursive: true });
  await NodeFSP.mkdir(join(base, "chatgpt"));
  await NodeFSP.symlink(browser, join(base, "chatgpt/browser"), "junction");
  const request = { mode: "removeSite", profileId: "web-ai", site: "chatgpt" };
  await assert.rejects(configureWebSites(request, base), /Путь к данным/);
  assert.ok((await NodeFSP.stat(browser)).isDirectory());
});
