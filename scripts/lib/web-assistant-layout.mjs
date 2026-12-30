import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

const { createHash, randomUUID } = NodeCrypto;
const { mkdir, readFile, rename, rm, writeFile } = NodeFSP;
const { createRequire } = NodeModule;
const { homedir } = NodeOS;
const { join } = NodePath;
const { setTimeout: delay } = NodeTimersPromises;

export function webProfileRoot(
  id = "web-ai",
  base = join(homedir(), ".qagents", "tools", "workspace", "web-ai"),
) {
  if (id === "web-ai") return base;
  if (
    !/^web-ai-(?:[2-9]|[1-9]\d{1,5})$/u.test(id) &&
    !/^web-ai-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(id)
  )
    throw Error("Неверный профиль веб-чата.");
  return join(base, "accounts", id);
}
export const webRoot = webProfileRoot(
  process.env.QAGENTS_WEB_AI_PROFILE ?? process.env.MT_WEB_AI_PROFILE,
);
export const layoutRoles = {
  composer: "Поле сообщения",
  submit: "Отправить",
  reply: "Текст ответа",
  busy: "Идёт ответ / Стоп",
  done: "Ответ готов",
  error: "Ошибка сайта",
  modelMenu: "Меню моделей",
  modelItem: "Пункт модели",
  reasoningMenu: "Меню рассуждения",
  reasoningItem: "Вариант рассуждения",
  file: "Прикрепить файл",
  uploading: "Идёт загрузка",
  attached: "Готовое вложение",
};

function layoutPath(site, root) {
  if (!/^[a-z][a-z0-9-]{0,40}$/u.test(site)) throw Error("Неизвестный веб-чат.");
  return join(root, site, "layout-v1.json");
}

export function validateLayout(value, origin) {
  if (value?.version !== 1 || value.origin !== origin || !value.selectors)
    throw Error("Разметка относится к другому сайту или имеет неизвестную версию.");
  const selectors = {};
  for (const role of Object.keys(layoutRoles)) {
    const css = value.selectors[role];
    if (css === undefined) continue;
    if (
      typeof css !== "string" ||
      !css.trim() ||
      css.length > 500 ||
      /[\u0000-\u001f]|>>/.test(css)
    )
      throw Error("Повреждён ориентир «" + layoutRoles[role] + "».");
    selectors[role] = css;
  }
  for (const role of ["composer", "submit", "reply"]) {
    if (!selectors[role]) throw Error("Укажите «" + layoutRoles[role] + "».");
  }
  if (!selectors.busy && !selectors.done)
    throw Error("Укажите индикатор генерации или признак готового ответа.");
  const targets = ["composer", "submit", "reply", "file", "modelMenu", "modelItem"].flatMap(
    (role) => (selectors[role] ? [selectors[role].trim()] : []),
  );
  if (new Set(targets).size !== targets.length)
    throw Error("Укажите разные элементы для ввода, отправки, ответа, файлов и выбора модели.");
  if (Boolean(selectors.modelMenu) !== Boolean(selectors.modelItem))
    throw Error("Для выбора модели укажите и меню, и пример пункта.");
  if (
    !Array.isArray(value.models) ||
    value.models.length > 80 ||
    value.models.some(
      (name) =>
        typeof name !== "string" ||
        !name.trim() ||
        name.length > 120 ||
        /[\u0000-\u001f]/u.test(name),
    )
  )
    throw Error("Не удалось проверить названия моделей.");
  const models = selectors.modelItem ? [...new Set(value.models.map((name) => name.trim()))] : [];
  if (value.defaultModel && !models.includes(value.defaultModel))
    throw Error("Выберите модель из списка этого сайта.");
  if (Boolean(selectors.reasoningMenu) !== Boolean(selectors.reasoningItem))
    throw Error("Укажите меню и вариант рассуждения.");
  if (
    value.reasoning !== undefined &&
    (!Array.isArray(value.reasoning) ||
      value.reasoning.length > 16 ||
      value.reasoning.some(
        (text) =>
          typeof text !== "string" ||
          !text.trim() ||
          text.length > 120 ||
          /[\u0000-\u001f]/u.test(text),
      ))
  )
    throw Error("Проверьте варианты рассуждения.");
  const reasoning = selectors.reasoningItem
    ? [...new Set((value.reasoning ?? []).map((name) => name.trim()))]
    : [];
  return {
    version: 1,
    origin,
    selectors,
    models,
    defaultModel: value.defaultModel || "",
    ...(reasoning.length ? { reasoning } : {}),
  };
}

export async function readLayout(site, url, root = webRoot) {
  const raw = await readFile(layoutPath(site, root), "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return raw === null ? null : validateLayout(JSON.parse(raw), new URL(url).origin);
}

export async function saveLayout(site, url, value, root = webRoot) {
  const path = layoutPath(site, root);
  if (value === null) return rm(path, { force: true });
  const layout = validateLayout(value, new URL(url).origin);
  await mkdir(join(root, site), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, JSON.stringify(layout, null, 2), { flag: "wx", mode: 0o600 });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export function layoutModelId(site, model) {
  return site + "/" + createHash("sha256").update(model).digest("hex").slice(0, 16);
}

export async function webModels(sites, root = webRoot) {
  const entries = [];
  for (const [site, config] of Object.entries(sites)) {
    entries.push({ modelId: site, name: config.name, site });
    // A damaged layout must not disable every other provider on startup.
    const layout = await readLayout(site, config.url, root).catch(() => null);
    for (const model of layout?.models ?? []) {
      entries.push({
        modelId: layoutModelId(site, model),
        name: config.name + " · " + model,
        site,
        model,
      });
    }
    for (const reasoning of layout?.reasoning ?? []) {
      for (const model of layout.models.length ? layout.models : [undefined]) {
        entries.push({
          modelId: layoutModelId(site, JSON.stringify([model, reasoning])),
          name: [config.name, model, "Рассуждение · " + reasoning].filter(Boolean).join(" · "),
          site,
          model,
          reasoning,
        });
      }
    }
  }
  return entries;
}

export function browserEngine() {
  const require = createRequire(import.meta.url);
  // Release resources carry the same Playwright runtime as the desktop preview.
  for (const path of [
    "./playwright-core",
    "playwright-core",
    "../../apps/desktop/node_modules/playwright-core",
  ]) {
    try {
      return require(path).chromium;
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  throw Error("Компонент веб-чатов не установлен. Обновите Quazar Agents.");
}

export async function openSiteBrowser(
  site,
  { headless, root = webRoot, engine = browserEngine() } = {},
) {
  layoutPath(site, root);
  const directory = join(root, site, "browser");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const channel of ["chrome", "msedge"]) {
    try {
      return await engine.launchPersistentContext(directory, {
        channel,
        headless,
        acceptDownloads: false,
        viewport: null,
        chromiumSandbox: true,
        ...(headless ? { serviceWorkers: "block" } : {}),
        args: ["--no-default-browser-check", "--disable-session-crashed-bubble"],
        timeout: 25_000,
      });
    } catch (error) {
      if (/singleton|profile.*(?:use|locked)|ProcessSingleton/i.test(error.message))
        throw Error(
          "Этот веб-чат уже открыт. Закройте окно сайта или дождитесь ответа и повторите.",
          { cause: error },
        );
      if (channel === "msedge" || !/not found|doesn't exist|not installed/i.test(error.message))
        throw Error(
          "Не удалось открыть отдельное окно Chrome или Edge. Проверьте установку браузера и закройте другое окно этого веб-чата.",
          { cause: error },
        );
    }
  }
}

export const modelLabel = (element) =>
  (element.innerText?.trim() || element.getAttribute("aria-label") || element.textContent || "")
    .split(/\r?\n/u)[0]
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 120);

export async function visibleModels(page, selector) {
  const items = page.locator("css=" + selector).filter({ visible: true });
  const models = [];
  const count = await items.count();
  if (count > 80) throw Error("Выбрано слишком много пунктов. Уточните разметку меню моделей.");
  for (let index = 0; index < count; index++) {
    const item = items.nth(index);
    if (!(await item.isEnabled())) continue;
    const label = await item.evaluate(modelLabel);
    if (label) models.push({ label, item });
  }
  return models;
}

const embeddedPages = new WeakSet();
export function markEmbeddedPage(page) {
  embeddedPages.add(page);
}

// Hidden WebContents do not reliably run animation frames. Activate the exact
// mapped element after rechecking the document, rather than clicking a coordinate.
export async function activateControl(page, locator, origin) {
  if (!embeddedPages.has(page)) return locator.click({ timeout: 4000 });
  await locator.evaluate((element, expected) => {
    if (
      location.origin !== expected ||
      !element.isConnected ||
      !element.getClientRects().length ||
      getComputedStyle(element).visibility === "hidden" ||
      element.closest(':disabled,[aria-disabled="true"],a,form:has(input[type=password])') ||
      !(element instanceof HTMLElement)
    )
      throw Error("Элемент веб-чата недоступен.");
    element.click();
  }, origin);
}

async function chooseModel(page, selectors, model, check, origin) {
  if (!model) return;
  if (!selectors.modelMenu || !selectors.modelItem)
    throw Error("Разметьте меню моделей и один из его пунктов.");
  const menu = page.locator("css=" + selectors.modelMenu).filter({ visible: true });
  await menu.waitFor({ state: "visible" });
  if ((await menu.evaluate(modelLabel)) === model) return;
  check();
  await activateControl(page, menu, origin);
  const options = page.locator("css=" + selectors.modelItem).filter({ visible: true });
  await options.first().waitFor({ state: "visible" });
  const found = (await visibleModels(page, selectors.modelItem)).filter(
    (entry) => entry.label === model,
  );
  if (found.length !== 1)
    throw Error("Модель «" + model + "» недоступна или её название повторяется. Обновите список.");
  check();
  await activateControl(page, found[0].item, origin);
  for (let i = 0; i < 36; i++) {
    check();
    if ((await menu.isVisible()) && (await menu.evaluate(modelLabel)) === model) return;
    if (
      (await options.count()) &&
      (await found[0].item.isVisible()) &&
      (await found[0].item.evaluate(modelLabel)) === model &&
      (await found[0].item.evaluate((el) =>
        el.matches('[aria-selected="true"],[aria-checked="true"],[data-state="checked"]'),
      ))
    ) {
      await page.keyboard.press("Escape");
      return;
    }
    await delay(120);
  }
  throw Error("Сайт не подтвердил выбор модели «" + model + "». Запрос не отправлен.");
}

// Observe before clicking. A short upload or a synchronous answer can start
// and finish within the same Playwright action, between any two polls.
async function watchSignals(page, selectors, origin, roles) {
  return page.evaluateHandle(
    ({ selectors, origin, roles }) => {
      if (location.origin !== origin) throw Error("Адрес веб-чата изменился.");
      const seen = {};
      const selected = roles.filter((role) => selectors[role]);
      const visible = (element) =>
        element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
      const snapshot = (mutations = []) => {
        for (const role of selected) {
          if (seen[role]) continue;
          const css = selectors[role];
          if ([...document.querySelectorAll(css)].some(visible)) {
            seen[role] = true;
            continue;
          }
          // A pre-existing Stop button may be shown and hidden in one JS task.
          // An initially hidden indicator alone is never evidence of a transition.
          if (
            mutations.some(
              (record) =>
                record.type === "attributes" &&
                record.attributeName === "hidden" &&
                record.oldValue === null &&
                record.target.matches(css) &&
                record.target.hidden,
            )
          )
            seen[role] = true;
        }
      };
      const observer = new MutationObserver(snapshot);
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["hidden", "aria-hidden", "class", "style", "data-state"],
        attributeOldValue: true,
      });
      return { read: () => ({ ...seen }), stop: () => observer.disconnect() };
    },
    { selectors, origin, roles },
  );
}

async function stopWatching(monitor) {
  if (!monitor) return;
  await monitor.evaluate((watcher) => watcher.stop()).catch(() => {});
  await monitor.dispose().catch(() => {});
}

function inspectOutput({ selectors, origin }) {
  if (location.origin !== origin) throw Error("Адрес веб-чата изменился.");
  const visible = (role) => {
    if (!selectors[role]) return [];
    return [...document.querySelectorAll(selectors[role])].filter(
      (element) =>
        element.getClientRects().length && getComputedStyle(element).visibility !== "hidden",
    );
  };
  const replies = visible("reply");
  const reply = replies.at(-1);
  const errors = visible("error");
  const completed = visible("done");
  return {
    count: replies.length,
    text: (reply?.innerText || reply?.textContent || "").trim().slice(0, 200_001),
    error: (errors.at(-1)?.innerText || errors.at(-1)?.textContent || "").trim().slice(0, 500),
    errors: errors.length,
    done: completed.length,
    attached: visible("attached").length,
    busy: visible("busy").length > 0,
    uploading: visible("uploading").length > 0,
  };
}

// A quiet gap in the stream is not evidence that the site finished the turn.
export function observeTurn(before, selectors) {
  let sawBusy = false;
  let sawDoneClear = false;
  let last = "";
  let stable = 0;
  let stableSince = 0;
  return (state, now = Date.now()) => {
    if (state.errors > before.errors || (state.error && state.error !== before.error))
      return { error: state.error || "На сайте появилась ошибка." };
    if (state.busy || state.sawBusy) sawBusy = true;
    if (!state.done) sawDoneClear = true;
    const fresh =
      state.count > before.count || (state.count === before.count && state.text !== before.text);
    const completed = selectors.done
      ? state.done > before.done || (sawDoneClear && state.done > 0)
      : sawBusy && !state.busy;
    if (!fresh || !completed || state.busy || state.uploading || !state.text) {
      stable = 0;
      return null;
    }
    if (state.text.length > 200_000)
      return { error: "Ответ слишком длинный. Откройте веб-чат, чтобы прочитать его целиком." };
    if (!stable || last !== state.text) stableSince = now;
    stable = last === state.text ? stable + 1 : 1;
    last = state.text;
    return stable >= 3 && (selectors.done || now - stableSince >= 2000)
      ? { answer: state.text }
      : null;
  };
}

async function attachFiles(page, selector, files, check, onTransfer) {
  if (!selector) throw Error("Укажите «Прикрепить файл» в режиме разметки.");
  const target = page.locator("css=" + selector);
  if ((await target.count()) !== 1)
    throw Error("Не удалось однозначно определить поле для файлов.");
  const direct = await target.evaluate((element) => element.matches('input[type="file"]'));
  if (direct) {
    if (files.length > 1 && !(await target.evaluate((element) => element.multiple)))
      throw Error("Этот сайт принимает по одному файлу.");
    check();
    onTransfer();
    await target.setInputFiles(files);
  } else {
    check();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 5000 }),
      activateControl(page, target, new URL(page.url()).origin),
    ]);
    if (files.length > 1 && !chooser.isMultiple())
      throw Error("Этот сайт принимает по одному файлу.");
    if (chooser.page() !== page || (await chooser.element().ownerFrame()) !== page.mainFrame())
      throw Error("Форма прикрепления принадлежит другой странице.");
    check();
    onTransfer();
    await chooser.setFiles(files);
  }
}

export async function runLayoutTurn(
  page,
  {
    layout,
    input,
    attachments = [],
    model,
    reasoning,
    signal,
    timeout = 180_000,
    poll = 450,
    uploadTimeout = 45_000,
  },
) {
  const { selectors, origin } = layout;
  let stage = "open";
  let submitMayHaveHappened = false;
  let attachmentTransferMayHaveStarted = false;
  let monitor;
  const check = () => {
    signal?.throwIfAborted();
    if (page.isClosed() || new URL(page.url()).origin !== origin)
      throw Error("Адрес сайта изменился. Откройте веб-чат и проверьте вход.");
  };
  const state = () => page.evaluate(inspectOutput, { selectors, origin });
  const visible = (role) => page.locator("css=" + selectors[role]).filter({ visible: true });
  page.setDefaultTimeout(7500);
  try {
    check();
    if ((!input.trim() && !attachments.length) || input.length > 24_000)
      throw Error("Введите сообщение до 24 000 символов или прикрепите файл.");
    if (model && !layout.models.includes(model))
      throw Error("Выбранная модель исчезла из разметки сайта.");
    stage = "composer";
    const field = visible("composer");
    await field.waitFor({ state: "visible", timeout: 15_000 });
    check();
    const canWrite = () =>
      field.evaluate(
        (element, expectedOrigin) =>
          location.origin === expectedOrigin &&
          (element.matches('textarea, input[type="text"], input:not([type])') ||
            element.isContentEditable) &&
          !element.closest('form:has(input[type="password"]),[autocomplete="one-time-code"]') &&
          !(element.isContentEditable ? element.innerText : element.value)?.trim(),
        origin,
      );
    if (!(await canWrite())) throw Error("В поле уже есть черновик или выбрано неподходящее поле.");
    const initial = await state();
    if (initial.busy || initial.uploading)
      throw Error("Веб-чат ещё занят. Дождитесь окончания операции.");
    stage = "model";
    await chooseModel(page, selectors, model || layout.defaultModel, check, origin);
    if (reasoning) {
      if (!layout.reasoning?.includes(reasoning))
        throw Error("Выбранный вариант рассуждения недоступен.");
      await chooseModel(
        page,
        { modelMenu: selectors.reasoningMenu, modelItem: selectors.reasoningItem },
        reasoning,
        check,
        origin,
      );
    }
    check();
    if (attachments.length) {
      stage = "attachments";
      if (!selectors.uploading && !selectors.attached)
        throw Error("Укажите «Готовое вложение» или «Идёт загрузка» в режиме разметки.");
      if (initial.attached) throw Error("В черновике уже есть вложения. Проверьте веб-чат.");
      monitor = await watchSignals(page, selectors, origin, ["uploading"]);
      await attachFiles(page, selectors.file, attachments, check, () => {
        attachmentTransferMayHaveStarted = true;
      });
    }
    stage = "fill";
    check();
    if (!(await canWrite())) throw Error("Поле ввода изменилось. Проверьте разметку.");
    if (input) {
      check();
      await field.fill(input);
      const echoed = await field.evaluate((element) =>
        element.isContentEditable ? element.innerText : element.value,
      );
      const normalized = (value) =>
        value
          .replace(/\r\n?/gu, "\n")
          .replace(/\u00a0/gu, " ")
          .trim();
      if (normalized(echoed) !== normalized(input))
        throw Error("Чат принял не весь текст. Отправка отменена.");
    }
    stage = attachments.length ? "attachments" : "submit";
    const submit = visible("submit");
    const deadline = Date.now() + (attachments.length ? uploadTimeout : 8000);
    let readySince = 0;
    let before;
    for (;;) {
      check();
      before = await state();
      if (before.errors > initial.errors || (before.error && before.error !== initial.error))
        return {
          status: "needs_help",
          stage,
          reason: "Сайт сообщил об ошибке.",
          siteError: before.error,
          submitMayHaveHappened,
          attachmentTransferMayHaveStarted,
        };
      const confirmed =
        !attachments.length ||
        (selectors.attached
          ? before.attached === attachments.length
          : (await monitor.evaluate((watcher) => watcher.read())).uploading);
      if (
        confirmed &&
        !before.busy &&
        !before.uploading &&
        (await submit.count()) === 1 &&
        (await submit.isEnabled())
      ) {
        readySince ||= Date.now();
        if (!attachments.length || Date.now() - readySince >= 800) break;
      } else readySince = 0;
      if (Date.now() >= deadline)
        throw Error(
          !confirmed
            ? "Сайт не подтвердил загрузку вложений. Уточните разметку и проверьте черновик."
            : "Вложение ещё загружается или кнопка отправки недоступна.",
        );
      await delay(150, undefined, { signal });
    }
    stage = "submit";
    await stopWatching(monitor);
    monitor = await watchSignals(page, selectors, origin, ["busy"]);
    check();
    submitMayHaveHappened = true;
    await activateControl(page, submit, origin);
    stage = "answer";
    const observe = observeTurn(before, selectors);
    const end = Date.now() + timeout;
    do {
      check();
      const signals = await monitor.evaluate((watcher) => watcher.read());
      const result = observe({ ...(await state()), sawBusy: signals.busy });
      if (result?.error)
        return {
          status: "needs_help",
          stage: "site",
          reason: "Сайт сообщил об ошибке.",
          siteError: result.error,
          submitMayHaveHappened,
          attachmentTransferMayHaveStarted,
        };
      if (result?.answer)
        return {
          status: "completed",
          answer: result.answer,
          conversationUrl: page.url(),
          verified: false,
          model: model || layout.defaultModel,
        };
      await delay(poll, undefined, { signal });
    } while (Date.now() < end);
    throw Error("Сайт не подтвердил окончание нового ответа. Проверьте ответ в окне веб-чата.");
  } catch (error) {
    signal?.throwIfAborted();
    // Playwright diagnostics can include prompt text, local paths and complete DOM excerpts.
    const reason =
      /^(?:locator\.|page\.|elementHandle\.|browserContext\.|frame\.|fileChooser\.)|Call log:|Timeout \d+ms/u.test(
        error.message,
      )
        ? "Элемент недоступен. Проверьте вход и разметку сайта."
        : error.message.slice(0, 400);
    return {
      status: "needs_help",
      stage,
      reason,
      submitMayHaveHappened,
      attachmentTransferMayHaveStarted,
    };
  } finally {
    await stopWatching(monitor);
  }
}

export async function runMappedWebAssistant({
  site,
  url,
  layout,
  signal,
  root,
  open = openSiteBrowser,
  ...options
}) {
  signal?.throwIfAborted();
  if (new URL(url).origin !== layout.origin || !layout.origin.startsWith("https://"))
    throw Error("Разметка относится к другому сайту.");
  const context = await open(site, { headless: true, root });
  const close = () => context.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });
  try {
    signal?.throwIfAborted();
    const page = context.pages()[0] ?? (await context.newPage());
    await context.route("**/*", (route) => {
      const request = route.request();
      if (request.isNavigationRequest() && new URL(request.url()).origin !== layout.origin)
        return route.abort();
      return route.fallback();
    });
    page.on("popup", (popup) => void popup.close().catch(() => {}));
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {
      throw Error("Не удалось открыть веб-чат. Проверьте сеть и вход на сайте через «Открыть».");
    });
    if (new URL(page.url()).origin !== layout.origin) throw Error("Адрес веб-чата изменился.");
    return await runLayoutTurn(page, { ...options, layout, signal });
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}
