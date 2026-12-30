import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { readLayout, webProfileRoot, webRoot } from "./web-assistant-layout.mjs";

// Only the desktop settings editor writes these files. An address always maps to the
// same isolated browser directory, even when its display name changes.
const customId = /^custom-[a-f0-9]{24}$/u;
const suffix = ".site.json";
const siteFile = (root, id) => NodePath.join(root, id + suffix);

function siteDefinition(input) {
  const raw = typeof input?.url === "string" ? input.url.trim() : "";
  const url = URL.parse(/^https:\/\//iu.test(raw) ? raw : "https://" + raw);
  if (
    !raw ||
    raw.length > 2048 ||
    /[\\?#\s\u0000-\u001f\u007f]/u.test(raw) ||
    (/^[a-z][a-z0-9+.-]*:/iu.test(raw) &&
      !/^https:\/\//iu.test(raw) &&
      !/^[^/:]+:\d+(?:\/|$)/u.test(raw)) ||
    !url ||
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.href.length > 2048
  )
    throw Error("Укажите HTTPS-адрес веб-чата без пароля, параметров и фрагмента.");
  const name = (typeof input.name === "string" ? input.name.trim() : "") || url.hostname;
  if (name.length > 70 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw Error("Укажите короткое название сайта без управляющих символов.");
  const id =
    "custom-" + NodeCrypto.createHash("sha256").update(url.href).digest("hex").slice(0, 24);
  return { id, name, url: url.href };
}

export async function readWebSite(id, root = webRoot) {
  if (!customId.test(id)) return undefined;
  try {
    const raw = await NodeFSP.readFile(siteFile(root, id), "utf8");
    const config = siteDefinition(JSON.parse(raw));
    return config.id === id ? config : undefined;
  } catch {
    // Missing or malformed site configuration must never fall back to another browser.
    return undefined;
  }
}

export async function readWebSites(root = webRoot) {
  const names = await NodeFSP.readdir(root).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const sites = {};
  for (const file of names.sort()) {
    if (!file.endsWith(suffix)) continue;
    const entry = await readWebSite(file.slice(0, -suffix.length), root);
    if (entry) sites[entry.id] = entry;
  }
  return sites;
}

export async function readWebPrivacy(root) {
  return NodeFSP.readFile(NodePath.join(root, "remember-login"), "utf8").then(
    (text) => text === "yes",
    () => false,
  );
}

export const webSiteUrls = {
  chatgpt: "https://chatgpt.com/",
  gemini: "https://gemini.google.com/app",
  qwen: "https://chat.qwen.ai/",
  deepseek: "https://chat.deepseek.com/",
  glm: "https://chat.z.ai/",
  grok: "https://grok.com/",
};
const builtins = Object.keys(webSiteUrls);
const marker = (root, site) => NodePath.join(root, site + ".account");

// Opening the interactive guest reserves a login even when the editor saves no layout.
// Never infer occupancy from a background request or from a partition created by cleanup.
export async function markWebAccount(site, root) {
  if (!builtins.includes(site)) return; // A custom site's listing already reserves it.
  await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
  await NodeFSP.writeFile(marker(root, site), "", { mode: 0o600 });
}

async function occupiedSites(root) {
  const names = await NodeFSP.readdir(root).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const result = names
    .filter((name) => name.endsWith(suffix))
    .map((name) => name.slice(0, -suffix.length))
    .filter((id) => customId.test(id));
  for (const site of builtins) {
    if (names.includes(site + ".account")) result.push(site);
    else if (names.includes(site)) {
      // Older Playwright profiles can have a saved login without a layout.
      const files = await NodeFSP.readdir(NodePath.join(root, site));
      if (files.includes("layout-v1.json") || files.includes("browser")) result.push(site);
    }
  }
  return result;
}

async function removeEmptyDirectory(dir) {
  await NodeFSP.rmdir(dir).catch((error) => {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  });
}

// Old standalone Web AI kept a dedicated Chromium user-data directory per
// site. Reject redirects outside this exact path before clearing any data.
async function checkWebDirectory(base, dir) {
  const resolved = await NodeFSP.realpath(dir).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!resolved) return false;
  const relative = NodePath.relative(base, dir);
  if (NodePath.relative(await NodeFSP.realpath(base), resolved) !== relative)
    throw Error("Путь к данным веб-чата изменён. Проверьте профиль.");
  return true;
}

export async function configureWebSites(input, base, clearSession) {
  const root = webProfileRoot(input.profileId, base);
  let selected;
  if (input.mode === "privacy") {
    const file = NodePath.join(root, "remember-login");
    if (input.remember === true) {
      await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(file, "yes", { mode: 0o600 });
    } else await NodeFSP.rm(file, { force: true });
  } else if (input.mode === "addSite") {
    const entry = siteDefinition(input);
    // A different start path on the same origin must not create another login slot.
    const origin = new URL(entry.url).origin;
    const duplicate =
      Object.values(webSiteUrls).some((url) => new URL(url).origin === origin) ||
      Object.values(await readWebSites(root)).some(
        (other) => other.id !== entry.id && new URL(other.url).origin === origin,
      );
    if (duplicate)
      throw Error("Для этого сайта уже есть аккаунт. Выберите его и добавьте аккаунт.");
    selected = entry.id;
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    const filename = siteFile(root, entry.id);
    const temp = filename + "." + NodeCrypto.randomUUID() + ".tmp";
    try {
      await NodeFSP.writeFile(temp, JSON.stringify(entry), { flag: "wx", mode: 0o600 });
      await NodeFSP.rename(temp, filename);
    } finally {
      await NodeFSP.rm(temp, { force: true });
    }
  } else if (input.mode === "removeSite" || input.mode === "removeProfile") {
    const occupied = await occupiedSites(root);
    if (input.mode === "removeSite" && !occupied.includes(input.site))
      throw Error("Нет такого аккаунта в профиле.");
    const targets =
      input.mode === "removeProfile" ? [...new Set([...builtins, ...occupied])] : [input.site];
    const profiles = webProfileRoot("web-ai", base);
    const browsers = [];
    await checkWebDirectory(profiles, root);
    for (const id of targets) {
      const dir = NodePath.join(root, id);
      const browser = NodePath.join(dir, "browser");
      if ((await checkWebDirectory(profiles, dir)) && (await checkWebDirectory(profiles, browser)))
        browsers.push(browser);
    }
    // Clear the exact partitions before dropping their only reference. Do not remove
    // the base recursively: it also contains other accounts and conversation data.
    for (const id of targets) await clearSession?.(id);
    for (const browser of browsers) await NodeFSP.rm(browser, { recursive: true, force: true });
    for (const id of targets) {
      const dir = NodePath.join(root, id);
      await NodeFSP.rm(NodePath.join(dir, "layout-v1.json"), { force: true });
      await removeEmptyDirectory(dir);
      await NodeFSP.rm(customId.test(id) ? siteFile(root, id) : marker(root, id), { force: true });
    }
    if (!(await occupiedSites(root)).length) {
      await NodeFSP.rm(NodePath.join(root, "remember-login"), { force: true });
      await removeEmptyDirectory(root);
    }
  } else if (input.mode !== "sites") throw Error("Неизвестная команда веб-чата.");
  const sites = [];
  for (const entry of Object.values(await readWebSites(root))) {
    const layout = await readLayout(entry.id, entry.url, root).catch(() => null);
    sites.push({ ...entry, mapped: Boolean(layout) });
  }
  return {
    changed: input.mode !== "sites",
    occupied: await occupiedSites(root),
    ...((await readWebPrivacy(root)) ? { remember: true } : {}),
    sites,
    ...(selected ? { selected } : {}),
  };
}
