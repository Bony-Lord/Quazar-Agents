import { activateControl, validateLayout, visibleModels } from "./web-assistant-layout.mjs";

const builtIns = {
  chatgpt: {
    composer: "#prompt-textarea",
    submit: '[data-testid="send-button"]',
    reply: '[data-message-author-role="assistant"]',
    busy: '[data-testid="stop-button"]',
    done: '[data-testid="copy-turn-action-button"]',
  },
  gemini: {
    composer: 'rich-textarea [contenteditable="true"], .ql-editor[contenteditable="true"]',
    submit: 'button.send-button,button[aria-label="Send message"]',
    reply: "model-response",
    busy: 'button.stop-button,button[aria-label*="Stop response"]',
    done: "model-response copy-button",
  },
  qwen: {
    composer: "textarea.message-input-textarea,textarea#chat-input,textarea",
    submit: 'button[class*="send-button"],.send-button,[data-testid="send-button"]',
    reply: '.qwen-chat-message-assistant,.chat-message-assistant,[data-role="assistant"]',
    busy: '.stop-button,button[aria-label*="Stop"]',
  },
  deepseek: {
    composer: "textarea",
    submit:
      '[role="button"][aria-label="Send"],button[aria-label="Send"],[data-testid="send-button"]',
    reply: '.ds-markdown,[data-role="assistant"]',
    busy: '[aria-label*="Stop"],[data-testid="stop-button"]',
  },
  glm: {
    composer: "#chat-input,textarea",
    submit: 'button#send-message-button,button[aria-label="Send message"]',
    reply: '.chat-assistant,.response-message,[data-role="assistant"]',
    busy: 'button[aria-label*="Stop"],#stop-button',
  },
  grok: {
    composer: 'textarea,[contenteditable="true"][role="textbox"]',
    submit: 'button[aria-label="Submit"],button[aria-label="Send"]',
    reply: '.response-content-markdown,[data-testid="assistant-message"]',
    busy: 'button[aria-label*="Stop"]',
  },
};

export function builtInWebLayout(site, origin) {
  if (!Object.hasOwn(builtIns, site)) return null;
  return { version: 1, origin, selectors: { ...builtIns[site] }, models: [], defaultModel: "" };
}

const modelMenus = [
  '[data-testid="model-switcher-dropdown-button"]',
  '[data-testid="model-selector"]',
  '[data-testid*="model-switcher"]',
  'button[aria-label*="model" i]',
  'button[aria-label*="модел" i]',
  '[data-testid*="model-picker"]',
  "button.model-selector",
  '[role="combobox"][aria-label*="model" i]',
  'button[aria-haspopup="listbox"][class*="model"]',
  '[class*="model-selector"][role="button"]',
  'button[aria-haspopup="menu"][class*="model"]',
  'button[aria-haspopup="menu"][data-test-id*="model"]',
  'button[data-test-id="bard-mode-menu-button"]',
  ".model-selector button",
  ".model-switcher button",
];
const reasoningMenus = [
  '[data-testid="reasoning-effort"]',
  '[data-testid*="thinking-time"]',
  '[data-testid*="reasoning-selector"]',
  'button[aria-label*="reasoning" i]',
  'button[aria-label*="thinking time" i]',
  'button[aria-label*="размышл" i]',
  'button[aria-label*="рассужд" i]',
];
const optionSelectors = [
  '[role="listbox"] [role="option"]',
  '[role="menu"] [role="menuitemradio"]',
  '[role="menu"] [role="menuitem"]',
  '[role="radiogroup"] [role="radio"]',
  '[role="menu"] [role="option"]',
  '[role="menu"] [role="radio"]',
  '[role="option"]',
  '[role="menuitemradio"]',
  '[data-testid^="model-switcher-"]:not([aria-haspopup])',
  '[data-testid^="model-option"]',
  '[data-test-id*="mode-option"]',
  "[data-model-id]",
  '[role="listbox"] button',
  '[role="menu"] button',
];
const unsafe =
  /(?:upgrade|subscribe|manage|pricing|billing|more models|settings|customize|learn more|purchase|buy |try pro|подпис|купить|настройк|платёж|платеж|улучшить|обновить тариф|другие модели|подробнее)/iu;

async function readMenu(page, origin, menuHint, itemHint, candidates, signal) {
  const valid = () => {
    signal?.throwIfAborted();
    if (new URL(page.url()).origin !== origin) throw Error("Сайт сменил адрес.");
  };
  valid();
  const locator = (css) => page.locator("css=" + css).filter({ visible: true });
  const menus = [...new Set([menuHint, ...candidates].filter(Boolean))];
  const options = [...new Set([itemHint, ...optionSelectors].filter(Boolean))];
  let trigger;
  for (const css of menus) {
    const menu = locator(css);
    if ((await menu.count()) !== 1 || !(await menu.isEnabled())) continue;
    const label = await menu.evaluate(
      (element) => element.getAttribute("aria-label") || element.innerText || "",
    );
    if (
      unsafe.test(label) ||
      (await menu.evaluate((element) =>
        Boolean(
          element.closest("a,form:has(input[type=password]),[aria-disabled=true]") ||
          element.matches('button[type="submit"],input[type=submit]'),
        ),
      ))
    )
      continue;
    trigger = css;
    break;
  }
  if (!trigger) return;
  const control = locator(trigger);
  const expanded =
    (await control.getAttribute("aria-expanded")) === "true" ||
    Boolean(itemHint && (await locator(itemHint).count()));
  if (
    !expanded &&
    (await locator('[role="listbox"],[role="menu"],[role="dialog"][aria-modal="true"]').count())
  )
    return;
  if (!expanded) {
    valid();
    await activateControl(page, control, origin);
  }
  try {
    await locator(options.join(","))
      .first()
      .waitFor({ state: "visible", timeout: 1800 })
      .catch(() => {});
    valid();
    for (const css of options) {
      if (!(await locator(css).count())) continue;
      const rows = await visibleModels(page, css);
      const labels = rows.map(({ label }) => label).filter((label) => !unsafe.test(label));
      if (!labels.length || labels.length !== new Set(labels).size) continue;
      return { menu: trigger, item: css, labels };
    }
  } finally {
    if (!expanded && !page.isClosed() && new URL(page.url()).origin === origin) {
      if ((await control.count()) === 1 && (await control.getAttribute("aria-expanded")) === "true")
        await activateControl(page, control, origin);
      else await page.keyboard.press("Escape").catch(() => {});
    }
  }
}

// Only exact, visible menu entries become selectable. No chat messages, other
// pages, or HTTP response bodies are inspected while discovering a site's UI.
export async function discoverWebLayout(page, site, origin, saved, signal) {
  const base = saved ?? builtInWebLayout(site, origin);
  if (!base || new URL(page.url()).origin !== origin) return null;
  const selectors = { ...base.selectors };
  await page
    .locator(
      "css=" + [selectors.modelMenu, ...modelMenus, ...reasoningMenus].filter(Boolean).join(","),
    )
    .filter({ visible: true })
    .first()
    .waitFor({ state: "visible", timeout: 3000 })
    .catch(() => {});
  const choices = await readMenu(
    page,
    origin,
    selectors.modelMenu,
    selectors.modelItem,
    modelMenus,
    signal,
  );
  const efforts = await readMenu(
    page,
    origin,
    selectors.reasoningMenu,
    selectors.reasoningItem,
    reasoningMenus,
    signal,
  );
  if (!choices && !efforts) return null;
  if (choices) Object.assign(selectors, { modelMenu: choices.menu, modelItem: choices.item });
  if (efforts)
    Object.assign(selectors, { reasoningMenu: efforts.menu, reasoningItem: efforts.item });
  const models = choices?.labels ?? base.models;
  return validateLayout(
    {
      ...base,
      selectors,
      models,
      reasoning: efforts?.labels ?? base.reasoning,
      defaultModel: models.includes(base.defaultModel) ? base.defaultModel : "",
    },
    origin,
  );
}
