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

export async function configureWebSites(input, base) {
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
  } else if (input.mode === "removeSite") {
    if (!customId.test(input.site)) throw Error("Встроенный веб-чат нельзя убрать.");
    // Removing a listing must not delete sign-ins, layouts or conversation history.
    await NodeFSP.rm(siteFile(root, input.site), { force: true });
  } else if (input.mode !== "sites") throw Error("Неизвестная команда веб-чата.");
  const sites = [];
  for (const entry of Object.values(await readWebSites(root))) {
    const layout = await readLayout(entry.id, entry.url, root).catch(() => null);
    sites.push({ ...entry, mapped: Boolean(layout) });
  }
  return {
    changed: input.mode !== "sites",
    ...((await readWebPrivacy(root)) ? { remember: true } : {}),
    sites,
    ...(selected ? { selected } : {}),
  };
}
