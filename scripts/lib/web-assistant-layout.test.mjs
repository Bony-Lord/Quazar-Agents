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
import { sites } from "./web-assistant-runner.mjs";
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
