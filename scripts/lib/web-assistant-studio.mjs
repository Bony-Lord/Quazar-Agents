import * as NodeURL from "node:url";
import * as NodeTimersPromises from "node:timers/promises";
import {
  layoutRoles,
  openSiteBrowser,
  readLayout,
  saveLayout,
  validateLayout,
} from "./web-assistant-layout.mjs";
import { discoverWebLayout } from "./web-assistant-discovery.mjs";
import { resolveWebSite, webConversationUrl } from "./web-assistant-runner.mjs";

const { pathToFileURL } = NodeURL;
const { setTimeout: delay } = NodeTimersPromises;

// Executed in a separate Chromium world. No Node or Playwright binding is exposed to the page.
export function mountStudio({ origin, name, roles, saved, expanded, english = false }) {
  if (location.origin !== origin || window !== window.top) return false;
  if (globalThis.qagentsLayoutStudio?.alive()) return true;
  const host = document.createElement("div");
  host.style.cssText =
    "all:initial!important;position:fixed!important;top:14px!important;right:14px!important;z-index:2147483647!important";
  host.lang = english ? "en" : "ru";
  const root = host.attachShadow({ mode: "closed" });
  const create = (tag, parent, content, cls) => {
    const node = document.createElement(tag);
    if (content) node.textContent = content;
    if (cls) node.className = cls;
    parent.append(node);
    return node;
  };
  create(
    "style",
    root,
    [
      "*{box-sizing:border-box;font:13px/1.4 system-ui,sans-serif;color:inherit}",
      ".panel{width:min(352px,92vw);max-height:calc(100vh - 28px);overflow:auto;border:1px solid #43505f;border-radius:16px;background:#151a22;color:#eaf0f9;padding:14px;box-shadow:0 12px 40px #0005;color-scheme:dark}",
      "h2{font-weight:650;font-size:15px;margin:0 auto 0 0}.bar,.actions,.role{display:flex;align-items:center;gap:6px}.actions{margin-top:10px;flex-wrap:wrap}",
      "button,select{cursor:pointer;background:#232c38;border:1px solid #364354;padding:7px 10px;border-radius:8px}button:hover,button:focus-visible{background:#324055;outline:1px solid #94afe2}button:disabled{opacity:.5;cursor:default}",
      "select{width:100%;margin-top:8px}.role{margin:4px 0}.choose{text-align:left;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mapped{color:#8de4c8}.active{background:#304c72;outline:1px solid #93bcff}.save,.pill{background:#a2e3d2;color:#162727;border-color:transparent;font-weight:650}.save:hover,.pill:hover{background:#c2f0e2}",
      ".pill{box-shadow:0 4px 24px #0003;padding:10px 14px;border:1px solid #679c8d}.note{font-size:12px;color:#b9c7d9;margin:9px 0;white-space:pre-wrap}.status{border-left:2px solid #87d6c3;padding-left:9px;color:#dcf7ee;word-break:break-word}.bad{border-color:#f79b83;color:#ffd9c9}.marker{position:fixed;pointer-events:none;border:2px solid #2094ff;border-radius:5px;background:#269cff20;box-shadow:0 0 0 1px #fff9}[hidden]{display:none!important}",
    ].join(""),
  );
  function button(parent, title, action, cls) {
    const element = create("button", parent, title, cls);
    element.type = "button";
    element.addEventListener("click", (event) => {
      if (event.isTrusted) action();
    });
    return element;
  }
  const selectors = { ...saved?.selectors };
  let models = [...(saved?.models ?? [])];
  let defaultModel = saved?.defaultModel || "";
  let reasoning = [...(saved?.reasoning ?? [])];
  let picking = "";
  let candidate = null;
  let action = null;
  const marker = create("div", root, "", "marker");
  marker.hidden = true;
  const pill = button(
    root,
    english ? "QAgents · Layout" : "QAgents · Разметка",
    () => toggle(true),
    "pill",
  );
  const panel = create("section", root, "", "panel");
  panel.setAttribute(
    "aria-label",
    english ? "Quazar Agents web chat layout" : "Разметка веб-чата Quazar Agents",
  );
  const bar = create("div", panel, "", "bar");
  create("h2", bar, "QAgents · " + name.replace(" · Веб", ""));
  const move = button(bar, "⇄", () => {
    const right = host.style.right === "14px";
    host.style.setProperty("left", right ? "14px" : "auto", "important");
    host.style.setProperty("right", right ? "auto" : "14px", "important");
  });
  move.title = english ? "Move panel" : "Переместить панель";
  const minimize = button(bar, "−", () => toggle(false));
  minimize.title = english ? "Collapse layout editor" : "Свернуть разметку";
  create(
    "p",
    panel,
    english
      ? "Choose a role, then click the corresponding page element. The click will not send anything. Required roles have a star. Assign at least one of the two indicators for the end of a reply."
      : "Выберите роль, затем нажмите на элемент сайта. Клик по нему ничего не отправит. Звёздочкой отмечены обязательные поля. Для конца ответа нужен один из двух признаков.",
    "note",
  );
  const status = create("div", panel, "", "note status");
  status.setAttribute("role", "status");
  const info = (text, error = false) => {
    status.className = "note status" + (error ? " bad" : "");
    status.textContent = text;
  };
  const top = create("div", panel, "", "actions");
  button(top, english ? "Find elements" : "Найти элементы", () => autoPick());
  button(top, english ? "Check" : "Проверить", () => verify());
  const rows = new Map();
  for (const [role, label] of Object.entries(roles)) {
    const row = create("div", panel, "", "role");
    const choose = button(row, label, () => startPick(role), "choose");
    const clear = button(row, "×", () => {
      delete selectors[role];
      if (role === "reasoningItem" || role === "reasoningMenu") reasoning = [];
      if (role === "modelItem" || role === "modelMenu") {
        models = [];
        defaultModel = "";
      }
      stopPick();
      info((english ? "Cleared “" : "Снято назначение «") + label + (english ? "”." : "»."));
    });
    clear.title = (english ? "Remove “" : "Убрать «") + label + (english ? "”" : "»");
    rows.set(role, { choose, clear });
  }
  const modelControls = create("div", panel, "", "actions");
  button(modelControls, english ? "Read model list" : "Прочитать список моделей", () => {
    if (selectors.modelItem && query(selectors.modelItem).some(visible)) collectModels();
    else {
      action = {
        kind: "discover",
        layout: { version: 1, origin, selectors, models, defaultModel, reasoning },
      };
      info(
        english
          ? "Looking for models and reasoning options…"
          : "Ищу модели и варианты рассуждения…",
      );
    }
  });
  const efforts = create("div", panel, "", "note");
  const select = create("select", panel);
  select.setAttribute("aria-label", english ? "Default model" : "Модель по умолчанию");
  select.onchange = () => {
    defaultModel = select.value;
  };
  create(
    "div",
    panel,
    english
      ? "Save the layout and close this tab. Quazar Agents uses this separate sign-in for background replies. Only files attached to the message are shared."
      : "Сохраните разметку и закройте вкладку. Для фоновых ответов Quazar Agents использует этот отдельный вход. Доступ получают только прикреплённые к сообщению файлы.",
    "note",
  );
  const footer = create("div", panel, "", "actions");
  const save = button(
    footer,
    english ? "Save" : "Сохранить",
    () => {
      if (!verify()) return;
      action = {
        kind: "save",
        layout: { version: 1, origin, selectors, models, defaultModel, reasoning },
      };
      save.disabled = true;
      info(english ? "Saving…" : "Сохраняю…");
    },
    "save",
  );
  const reset = button(footer, english ? "Reset" : "Сбросить", () => {
    if (reset.textContent !== (english ? "Confirm reset" : "Подтвердить сброс")) {
      reset.textContent = english ? "Confirm reset" : "Подтвердить сброс";
      info(
        english
          ? "Reset clears the layout and the model list. You will stay signed in."
          : "Сброс очищает разметку и список моделей. Вход на сайт сохранится.",
      );
      setTimeout(() => {
        reset.textContent = english ? "Reset" : "Сбросить";
      }, 5000);
      return;
    }
    reset.textContent = english ? "Reset" : "Сбросить";
    action = { kind: "reset" };
  });
  function refresh() {
    for (const [role, { choose, clear }] of rows) {
      const required = ["composer", "submit", "reply"].includes(role);
      choose.textContent = (selectors[role] ? "✓  " : "○  ") + roles[role] + (required ? " *" : "");
      choose.className =
        "choose" + (selectors[role] ? " mapped" : "") + (role === picking ? " active" : "");
      choose.title = selectors[role] ?? (english ? "Pick on page" : "Указать на странице");
      clear.hidden = !selectors[role];
    }
    select.replaceChildren();
    create("option", select, english ? "Current site model" : "Текущая модель сайта").value = "";
    for (const label of models) create("option", select, label).value = label;
    select.value = defaultModel;
    select.hidden = !models.length;
    efforts.textContent = reasoning.length
      ? (english ? "Reasoning · " : "Рассуждение · ") + reasoning.join(", ")
      : "";
  }
  function toggle(open) {
    stopPick();
    panel.hidden = !open;
    pill.hidden = open;
  }
  function stopPick() {
    picking = "";
    marker.hidden = true;
    candidate = null;
    refresh();
  }
  function startPick(role) {
    if (picking === role) {
      stopPick();
      info(english ? "Selection cancelled." : "Выбор отменён.");
      return;
    }
    picking = role;
    refresh();
    info(
      (english ? "Select “" : "Укажите «") +
        roles[role] +
        (english ? "”. Press Esc to cancel." : "». Esc отменяет выбор.") +
        (role === "modelItem"
          ? english
            ? " Open the site menu first."
            : " Откройте меню сайта перед выбором пункта."
          : "") +
        (role === "file"
          ? english
            ? " Select the button that opens the file picker."
            : " Выберите кнопку, которая открывает выбор файла."
          : ""),
    );
  }
  const query = (css) => [...document.querySelectorAll(css)];
  const visible = (element) =>
    element.getClientRects().length && getComputedStyle(element).visibility !== "hidden";
  const attr = (key, value) => "[" + key + "=" + CSS.escape(value) + "]";
  const stable = (value) =>
    value && value.length <= 80 && !/\d{4,}|[:@]|[a-f0-9]{12,}/iu.test(value);
  function selectorFor(element, role) {
    const tag = element.localName;
    const repeated = ["reply", "done", "error", "modelItem", "attached"].includes(role);
    const candidates = [];
    if (role === "modelItem" || role === "reasoningItem") {
      const container = element.closest('[role="listbox"],[role="menu"],[role="radiogroup"]');
      const kind = element.getAttribute("role");
      if (container && container !== element)
        candidates.push(
          attr("role", container.getAttribute("role")) + " " + (kind ? attr("role", kind) : tag),
        );
      if (kind) candidates.push(attr("role", kind));
    }
    if (!repeated && stable(element.id)) candidates.push("#" + CSS.escape(element.id));
    for (const key of [
      "data-message-author-role",
      "data-testid",
      "data-test",
      "data-role",
      "data-action",
      "itemprop",
    ]) {
      const value = element.getAttribute(key);
      if (stable(value)) candidates.push(attr(key, value));
    }
    if (role === "file" && element.matches('input[type="file"]'))
      candidates.push('input[type="file"]');
    if (role === "composer" && element.isContentEditable)
      candidates.push(tag + '[contenteditable="true"]');
    if (!["modelMenu", "modelItem", "reply", "error"].includes(role)) {
      const aria = element.getAttribute("aria-label");
      if (stable(aria)) candidates.push(tag + attr("aria-label", aria));
    }
    const classes = [...element.classList].filter(
      (value) => stable(value) && /^[a-zA-Z_][\w-]*$/u.test(value),
    );
    for (const value of classes.slice(0, 5)) candidates.push(tag + "." + CSS.escape(value));
    if (role === "modelItem" || role === "reasoningItem") {
      const parent = element.parentElement;
      if (parent && stable(parent.id))
        candidates.unshift("#" + CSS.escape(parent.id) + " > " + tag);
      if (parent && stable(parent.classList[0]))
        candidates.push("." + CSS.escape(parent.classList[0]) + " > " + tag);
    }
    const roleName = element.getAttribute("role");
    if (roleName) candidates.push(tag + attr("role", roleName));
    if (tag === "textarea" || tag.includes("-")) candidates.push(tag);
    // Model options can each have their own wrapper; prefer a selector matching siblings.
    if (role === "modelItem" || role === "reasoningItem") {
      const shared = candidates.find((css) => {
        const matches = query(css).filter(visible);
        return matches.includes(element) && matches.length > 1 && matches.length <= 80;
      });
      if (shared) return shared;
    }
    for (const css of candidates) {
      const matches = query(css);
      if (matches.includes(element) && (repeated || matches.length === 1)) return css;
    }
    const path = [];
    let current = element;
    while (current && current !== document.body && path.length < 8) {
      const parent = current.parentElement;
      if (!parent) break;
      const siblings = [...parent.children].filter(
        (other) => other.localName === current.localName,
      );
      path.unshift(
        current.localName +
          (siblings.length > 1 && !(repeated && current === element)
            ? ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")"
            : ""),
      );
      const css = path.join(" > ");
      if (query(css).length === 1 || (repeated && path.length >= 3)) return css;
      current = parent;
    }
    return path.join(" > ");
  }

  function targetFor(target, role) {
    if (
      !(target instanceof Element) ||
      target.closest(
        'input[type="password"],form:has(input[type="password"]),[autocomplete="one-time-code"]',
      )
    )
      return null;
    if (role === "composer")
      return target.closest(
        'textarea,[contenteditable="true"], input[type="text"],input:not([type])',
      );
    if (role === "modelItem" || role === "reasoningItem")
      return (
        target.closest('[role="option"],[role^="menuitem"],[role="radio"]') ||
        target.closest("button,li,[role=button]") ||
        target
      );
    if (["file", "submit", "modelMenu", "busy", "done"].includes(role))
      return (
        target.closest('button,[role="button"],label,input[type=file],input[type=submit]') || target
      );
    if (role === "reply")
      return (
        target.closest(
          '[data-message-author-role="assistant"],[data-role="assistant"],.markdown,model-response,.message-content',
        ) || target
      );
    if (role === "error") return target.closest('[role="alert"],[aria-live="assertive"]') || target;
    return target;
  }
  function collectModels() {
    if (!selectors.modelItem)
      return info(
        english
          ? "Select an option in the open menu first."
          : "Сначала укажите один пункт открытого меню.",
        true,
      );
    const labels = query(selectors.modelItem)
      .filter((element) => visible(element) && !element.matches(':disabled,[aria-disabled="true"]'))
      .map((element) =>
        (
          element.innerText?.trim() ||
          element.getAttribute("aria-label") ||
          element.textContent ||
          ""
        )
          .split(/\r?\n/u)[0]
          .replace(/\s+/gu, " ")
          .trim()
          .slice(0, 120),
      )
      .filter(Boolean);
    if (!labels.length || labels.length > 80 || labels.length !== new Set(labels).size)
      return info(
        english
          ? "Open the model menu and select an option with a unique name."
          : "Откройте меню моделей и выберите пример пункта без повторяющихся названий.",
        true,
      );
    models = labels;
    if (!models.includes(defaultModel)) defaultModel = "";
    refresh();
    info(
      (english ? "Models found — " : "Моделей найдено — ") +
        models.length +
        (english ? ". Check the list below." : ". Проверьте список ниже."),
    );
  }
  function autoPick() {
    const hints = {
      composer: ["#prompt-textarea", "textarea", '[contenteditable="true"]'],
      submit: [
        '[data-testid="send-button"]',
        'button[type="submit"]',
        'button[aria-label*="отправить" i]',
        'button[aria-label*="send" i]',
      ],
      reply: [
        '[data-message-author-role="assistant"]',
        "model-response",
        '[data-role="assistant"]',
      ],
      busy: [
        '[data-testid="stop-button"]',
        'button[aria-label*="stop generating" i]',
        'button[aria-label*="остановить" i]',
      ],
      done: ['[data-testid="copy-turn-action-button"]', 'button[aria-label="Copy response"]'],
      error: ['[role="alert"]'],
      modelMenu: [
        '[data-testid="model-switcher-dropdown-button"]',
        'button[aria-label*="model picker" i]',
      ],
      file: ['input[type="file"]'],
      uploading: ['[role="progressbar"]'],
      attached: ['[data-testid="attachment-chip"]', '[data-testid="file-preview"]'],
    };
    let count = 0;
    for (const [role, options] of Object.entries(hints)) {
      if (selectors[role]) continue;
      for (const css of options) {
        const matches = query(css).filter(
          (element) =>
            ["file", "busy", "done", "error", "uploading"].includes(role) || visible(element),
        );
        if (
          matches.length &&
          (matches.length === 1 || ["reply", "done", "error"].includes(role)) &&
          targetFor(matches[0], role)
        ) {
          selectors[role] = css;
          count++;
          break;
        }
      }
    }
    stopPick();
    info(
      (english ? "New elements found — " : "Найдено новых элементов — ") +
        count +
        (english
          ? ". Check the assignments and select the remaining elements manually."
          : ". Проверьте назначения, остальные укажите вручную."),
    );
  }
  function verify() {
    stopPick();
    const missing = ["composer", "submit", "reply"].filter((role) => !selectors[role]);
    if (missing.length) {
      info(
        (english ? "Choose these elements — " : "Укажите — ") +
          missing.map((key) => roles[key]).join(", "),
        true,
      );
      return false;
    }
    if (!selectors.busy && !selectors.done) {
      info(
        english
          ? "Select a generation indicator or a finished reply."
          : "Нужен индикатор генерации или готовый ответ.",
        true,
      );
      return false;
    }
    if (
      Boolean(selectors.modelMenu) !== Boolean(selectors.modelItem) ||
      (selectors.modelItem && !models.length)
    ) {
      info(
        english
          ? "Select the menu and a model option, then read the list."
          : "Укажите меню и пункт модели, затем прочитайте список.",
        true,
      );
      return false;
    }
    const result = [];
    for (const [key, css] of Object.entries(selectors)) {
      const matches = query(css);
      if (["composer", "submit", "modelMenu"].includes(key) && matches.filter(visible).length > 1) {
        info(
          (english ? "Multiple matches for “" : "Найдено несколько элементов «") +
            roles[key] +
            (english ? "”. Select a more specific element." : "». Выберите точнее."),
          true,
        );
        return false;
      }
      result.push(roles[key] + " — " + matches.length);
    }
    info(
      (english
        ? "Current matches (hidden elements may be missing)\n"
        : "Совпадения сейчас (скрытые элементы могут отсутствовать)\n") + result.join(" · "),
    );
    return true;
  }
  function inside(event) {
    return event.composedPath().includes(host);
  }
  window.addEventListener(
    "pointermove",
    (event) => {
      if (!picking || !event.isTrusted) return;
      candidate = inside(event) ? null : targetFor(event.target, picking);
      marker.hidden = !candidate;
      if (candidate) {
        const box = candidate.getBoundingClientRect();
        Object.assign(marker.style, {
          top: box.top + "px",
          left: box.left + "px",
          width: box.width + "px",
          height: box.height + "px",
        });
      }
    },
    true,
  );
  for (const kind of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    window.addEventListener(
      kind,
      (event) => {
        if (!event.isTrusted) return;
        if (inside(event)) {
          // Keep the site's menu open while selecting its example role.
          if (kind === "mousedown" && !event.composedPath().some((el) => el === select))
            event.preventDefault();
          return;
        }
        if (!picking) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        if (kind !== "click") return;
        const element = targetFor(event.target, picking);
        if (!element)
          return info(
            english
              ? "This field is not suitable for this role."
              : "Это поле не подходит для выбранной роли.",
            true,
          );
        const role = picking;
        const css = selectorFor(element, role);
        if (!css || css.length > 500 || !query(css).includes(element))
          return info(
            english
              ? "Unable to identify this element. Select its container."
              : "Не удалось определить элемент. Выберите его контейнер.",
            true,
          );
        selectors[role] = css;
        stopPick();
        info(
          (english ? "Selected “" : "Выбрано «") +
            roles[role] +
            (english ? "”. Matches — " : "». Совпадений — ") +
            query(css).length +
            ".",
        );
        if (role === "modelItem") collectModels();
      },
      true,
    );
  }
  window.addEventListener(
    "keydown",
    (event) => {
      if (picking && event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        stopPick();
        info(english ? "Selection cancelled." : "Выбор отменён.");
      }
    },
    true,
  );
  globalThis.qagentsLayoutStudio = {
    alive: () => host.isConnected,
    take: () => {
      const result = action;
      action = null;
      return result;
    },
    detected: (data) => {
      if (!data)
        return info(
          english
            ? "Could not read the list. Open the menu and select an option."
            : "Не удалось прочитать список. Откройте меню и укажите один из пунктов.",
          true,
        );
      Object.assign(selectors, data.selectors);
      models = data.models;
      defaultModel = data.defaultModel;
      reasoning = data.reasoning ?? [];
      refresh();
      info(
        (english ? "Models found — " : "Найдено моделей — ") +
          models.length +
          (english ? ". Reasoning options — " : ". Вариантов рассуждения — ") +
          reasoning.length +
          ".",
      );
    },
    report: (text, bad, cleared) => {
      save.disabled = false;
      if (cleared) {
        for (const key of Object.keys(selectors)) delete selectors[key];
        models = [];
        reasoning = [];
        defaultModel = "";
        refresh();
      }
      info(text, bad);
    },
  };
  document.documentElement.append(host);
  toggle(expanded);
  info(
    saved
      ? english
        ? "Saved layout loaded. You can edit any element."
        : "Загружена разметка сайта. Можно исправить любой элемент."
      : english
        ? "Sign in. Open an existing chat with a reply or start a test conversation manually."
        : "Войдите на сайт. Откройте чат с готовым ответом или создайте пробный диалог вручную.",
  );
  return true;
}

const englishLayoutRoles = {
  composer: "Message field",
  submit: "Send",
  reply: "Reply text",
  busy: "Generating / Stop",
  done: "Reply complete",
  error: "Site error",
  modelMenu: "Model menu",
  modelItem: "Model option",
  reasoningMenu: "Reasoning menu",
  reasoningItem: "Reasoning option",
  file: "Attach file",
  uploading: "Uploading",
  attached: "Attachment ready",
};

export async function connectStudio(
  page,
  site,
  { expanded = true, root, onSaved, locale = "ru" } = {},
) {
  const english = locale === "en";
  const config = await resolveWebSite(site, root);
  const origin = new URL(config.url).origin;
  const cdp = await page.context().newCDPSession(page);
  let contextId;
  let changed = false;
  async function evaluate(expression) {
    const response = await cdp.send("Runtime.evaluate", {
      expression,
      contextId,
      returnByValue: true,
    });
    if (response.exceptionDetails)
      throw Error(
        english ? "Page changed during setup." : "Страница изменилась во время настройки.",
      );
    return response.result.value;
  }
  async function tick() {
    if (new URL(page.url()).origin !== origin) {
      contextId = undefined;
      return;
    }
    if (
      !contextId ||
      !(await evaluate("globalThis.qagentsLayoutStudio?.alive()").catch(() => false))
    ) {
      const { frameTree } = await cdp.send("Page.getFrameTree");
      const world = await cdp.send("Page.createIsolatedWorld", {
        frameId: frameTree.frame.id,
        worldName: "mt-web-layout-v1",
      });
      contextId = world.executionContextId;
      const saved = await readLayout(site, config.url, root).catch(() => null);
      const data = {
        origin,
        name: config.name,
        roles: english ? englishLayoutRoles : layoutRoles,
        saved,
        expanded,
        english,
      };
      await evaluate("(" + mountStudio.toString() + ")(" + JSON.stringify(data) + ")");
      return;
    }
    const request = await evaluate("globalThis.qagentsLayoutStudio.take()");
    if (!request) return;
    if (request.kind === "discover") {
      const current = request.layout;
      const mapped =
        current.selectors.composer &&
        current.selectors.submit &&
        current.selectors.reply &&
        (current.selectors.done || current.selectors.busy);
      const data = await discoverWebLayout(page, site, origin, mapped ? current : undefined).catch(
        () => null,
      );
      await evaluate("globalThis.qagentsLayoutStudio.detected(" + JSON.stringify(data) + ")");
      return;
    }
    const reset = request.kind === "reset";
    let message = reset
      ? english
        ? "Layout disabled."
        : "Разметка отключена."
      : english
        ? "Layout saved. Close the tab to refresh the model list."
        : "Разметка сохранена. Закройте вкладку, чтобы обновить список моделей.";
    let failed = false;
    try {
      const layout = reset ? null : validateLayout(request.layout, origin);
      await saveLayout(site, config.url, layout, root);
      changed = true;
      onSaved?.(layout);
    } catch (error) {
      message = error.code
        ? english
          ? "Could not save the layout to disk."
          : "Не удалось записать разметку на диск."
        : error.message;
      failed = true;
    }
    await evaluate(
      "globalThis.qagentsLayoutStudio.report(..." +
        JSON.stringify([message, failed, reset && !failed]) +
        ")",
    );
  }
  return { tick, changed: () => changed, close: () => cdp.detach().catch(() => {}) };
}

export async function openWebStudio(
  site,
  {
    expanded = true,
    conversationUrl,
    signal,
    root,
    open = openSiteBrowser,
    onReady,
    beforeMount,
    locale = "ru",
  } = {},
) {
  const config = await resolveWebSite(site, root);
  signal?.throwIfAborted();
  const english = locale === "en";
  const context = await open(site, { headless: false, root });
  const close = () => context.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });
  try {
    signal?.throwIfAborted();
    const page = context.pages()[0] ?? (await context.newPage());
    const studio = await connectStudio(page, site, { expanded, root, locale });
    await page
      .goto(webConversationUrl(site, conversationUrl, config) ?? config.url, {
        waitUntil: "domcontentloaded",
        timeout: 40_000,
      })
      .catch(() => {
        throw Error(
          english
            ? "Could not open the site. Check your internet connection."
            : "Сайт не открылся. Проверьте подключение к интернету.",
        );
      });
    await beforeMount?.(page);
    onReady?.();
    while (!page.isClosed()) {
      signal?.throwIfAborted();
      try {
        await studio.tick();
      } catch (error) {
        if (page.isClosed()) break;
        if (!/context|frame|target closed|страница изменилась|page changed/iu.test(error.message))
          throw error;
      }
      await delay(450, undefined, { signal });
    }
    await studio.close();
    return studio.changed();
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  process.on("disconnect", () => controller.abort());
  try {
    const changed = await openWebStudio(process.argv[2], {
      expanded: process.argv[3] !== "open",
      signal: controller.signal,
      onReady: () => process.send?.({ ready: true }),
    });
    process.send?.({ changed });
  } catch (error) {
    if (!controller.signal.aborted) {
      const message = error.message.split("\n")[0].slice(0, 320);
      if (process.send) process.send({ error: message });
      else console.error(message);
      process.exitCode = 1;
    }
  } finally {
    if (process.connected) process.disconnect();
  }
}
