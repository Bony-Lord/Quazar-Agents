// @effect-diagnostics nodeBuiltinImport:off -- Exclusive hard links, constrained rename and file digests protect existing installations.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import {
  DesktopSkillSubscription,
  type DesktopSkillUpdateRequest,
  type DesktopSkillUpdateResult,
} from "@t3tools/contracts";
import { scanSkillText, SKILL_MAX_BYTES } from "@t3tools/shared/skillSafety";
import * as Schema from "effect/Schema";

type Location = { readonly homeDirectory: string; readonly stateDir: string };
type Change = DesktopSkillUpdateRequest | { action: "due" };
const digest = (bytes: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const validName = (name: string) =>
  /^[a-z0-9][a-z0-9-]{0,62}$/.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(name);
const decode = Schema.decodeUnknownSync(Schema.Array(DesktopSkillSubscription));
const LIMIT = 24;
const DAY = 86_400_000;
class Problem extends Schema.TaggedError<Problem>()("SkillUpdateError", {
  message: Schema.String,
}) {}
const problem = (message: string) => new Problem({ message });
const isProblem = Schema.is(Problem);
const message = (error: unknown) =>
  isProblem(error)
    ? error.message
    : "Не удалось сохранить навык. Проверьте права на каталог и доступ к сети.";

function githubSource(source: string) {
  const match =
    /^https:\/\/github\.com\/([a-z0-9_-]+)\/([a-z0-9_.-]+)\/blob\/([a-z0-9_.-]+)\/((?:[a-z0-9_+.-]+\/)*SKILL\.md)$/i.exec(
      source,
    );
  if (
    !match ||
    source.length > 512 ||
    !source.endsWith("/SKILL.md") ||
    source.split("/").some((part) => part === "." || part === "..") ||
    /[\r\n]/.test(source)
  )
    throw problem("Нужна ссылка на SKILL.md публичного репозитория github.com, без параметров.");
  return "https://raw.githubusercontent.com/" + [match[1], match[2], match[3], match[4]].join("/");
}

async function download(source: string, fetcher: typeof fetch) {
  const raw = githubSource(source);
  let response: Response;
  try {
    response = await fetcher(raw, {
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw problem("Источник недоступен. Проверьте ссылку и сеть.");
  }
  if (!response.ok || !response.body)
    throw problem("GitHub вернул HTTP " + response.status + ". Локальная версия сохранена.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > SKILL_MAX_BYTES) throw problem("Файл больше 256 КБ.");
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const content = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  const meta = /^---\r?\n([\s\S]{1,8192}?)\r?\n---[ \t]*\r?\n([\s\S]+)$/.exec(content);
  const header = meta?.[1] ?? "";
  const name = /^name:[ \t]*["']?([a-z0-9-]+)["']?[ \t]*\r?$/m.exec(header)?.[1] ?? "";
  if (
    !validName(name) ||
    !meta?.[2]?.trim() ||
    !/^description:[ \t]*\S/m.test(header) ||
    header.match(/^name:/gm)?.length !== 1
  )
    throw problem("Некорректный SKILL.md. Нужны name, description и текст инструкции.");
  const findings = scanSkillText(content).map((f) => "Строка " + f.line + " · " + f.reason);
  // We support markdown-only skills. Never fetch sidecars, run setup hooks or grant tools.
  if (
    /^(?!name:|description:)[\w-]+\s*:/m.test(header) ||
    /(?:^|[\s(\x60])(?:\.\/)?(?:scripts|assets|references)\//im.test(content)
  )
    findings.push(
      "Навык требует дополнительные файлы или особые разрешения. Установите вручную после проверки.",
    );
  return { source, content, name, digest: digest(content), findings };
}

async function ensureDirectory(dir: string, create: boolean) {
  if (create)
    await NodeFSP.mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
  const info = await NodeFSP.lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw problem("Каталог навыка подменён ссылкой.");
}
async function inspect(file: string, expected: string) {
  const info = await NodeFSP.lstat(file);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.nlink !== 1 ||
    info.size > SKILL_MAX_BYTES ||
    digest(await NodeFSP.readFile(file)) !== expected
  )
    throw problem("Локальная версия изменена. Обновление не применено.");
}

async function apply(
  loc: Location,
  preview: Awaited<ReturnType<typeof download>>,
  previous: DesktopSkillSubscription | undefined,
) {
  if (preview.findings[0]) throw problem(preview.findings[0]);
  if (previous && (previous.name !== preview.name || previous.source !== preview.source))
    throw problem("Сменилось имя или источник. Требуется отдельная установка.");
  const agents = NodePath.join(loc.homeDirectory, ".agents");
  const skills = NodePath.join(agents, "skills");
  const dir = NodePath.join(skills, preview.name);
  const file = NodePath.join(dir, "SKILL.md");
  await ensureDirectory(agents, !previous);
  await ensureDirectory(skills, !previous);
  if (!previous) {
    try {
      await NodeFSP.mkdir(dir, { mode: 0o700 });
    } catch {
      throw problem("Каталог уже занят. Чужие навыки не перезаписываются.");
    }
    try {
      await NodeFSP.writeFile(file, preview.content, { flag: "wx", mode: 0o600 });
    } catch (error) {
      await NodeFSP.rmdir(dir).catch(() => {});
      throw error;
    }
    return "Установлен";
  }
  await ensureDirectory(dir, false);
  const entries = await NodeFSP.readdir(dir);
  if (entries.length !== 1 || entries[0] !== "SKILL.md")
    throw problem("Состав каталога изменён. Проверьте локальные файлы.");
  await inspect(file, previous.digest);
  if (previous.digest === preview.digest) return "Актуальная версия";
  const pending = NodePath.join(dir, ".qagents-" + NodeCrypto.randomUUID());
  const backup = pending + ".previous";
  await NodeFSP.writeFile(pending, preview.content, { flag: "wx", mode: 0o600 });
  try {
    await NodeFSP.rename(file, backup);
    try {
      await inspect(backup, previous.digest);
      // A newer manual write must win even if it races the install.
      await NodeFSP.link(pending, file);
    } catch (error) {
      // Restore only if the original path is still free. Never rename over a concurrent edit.
      try {
        await NodeFSP.link(backup, file);
      } catch {
        throw problem(
          "Не удалось вернуть навык на прежнее место. Предыдущий файл сохранён рядом с навыком.",
        );
      }
      await NodeFSP.unlink(backup);
      throw error;
    }
    await NodeFSP.unlink(backup);
  } finally {
    await NodeFSP.unlink(pending).catch(() => {});
  }
  return "Обновлён";
}
async function subscriptions(file: string) {
  try {
    const info = await NodeFSP.lstat(file);
    if (!info.isFile() || info.size > 128 * 1024) throw new Error();
    const list = decode(JSON.parse(await NodeFSP.readFile(file, "utf8")));
    if (
      list.length > LIMIT ||
      list.some((s) => !validName(s.name) || !/^[a-f0-9]{64}$/.test(s.digest))
    )
      throw new Error();
    return [...list];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw problem("Не удалось прочитать список подписок. Файлы оставлены без изменений.");
  }
}

export function makeSkillUpdates(fetcher: typeof fetch = fetch, now: () => number = Date.now) {
  let queue = Promise.resolve();
  async function run(loc: Location, request: Change): Promise<DesktopSkillUpdateResult> {
    const file = NodePath.join(loc.stateDir, "skill-updates-v1.json");
    let installed: DesktopSkillSubscription[] = [];
    try {
      installed = await subscriptions(file);
      if (request.action === "list") return { installed };
      if (request.action === "preview")
        return { installed, preview: await download(request.source, fetcher) };
      if (request.action === "install") {
        const preview = await download(request.source, fetcher);
        if (preview.digest !== request.digest)
          throw problem("Версия изменилась после просмотра. Проверьте файл ещё раз.");
        const index = installed.findIndex((i) => i.name === preview.name);
        if (index === -1 && installed.length >= LIMIT) throw problem("Разрешено до 24 подписок.");
        const status = await apply(loc, preview, installed[index]);
        installed[index === -1 ? installed.length : index] = {
          name: preview.name,
          source: preview.source,
          digest: preview.digest,
          automatic: request.automatic,
          checkedAt: now(),
          status,
        };
      } else if (request.action === "due") {
        let dirty = false;
        for (const [index, current] of installed.entries()) {
          if (!current.automatic || now() - current.checkedAt < DAY) continue;
          dirty = true;
          try {
            const preview = await download(current.source, fetcher);
            const status = await apply(loc, preview, current);
            installed[index] = { ...current, checkedAt: now(), status, digest: preview.digest };
          } catch (e) {
            installed[index] = { ...current, checkedAt: now(), status: message(e) };
          }
        }
        if (!dirty) return { installed };
      } else {
        const index = installed.findIndex((s) => s.name === request.name);
        const current = installed[index];
        if (!current) throw problem("Подписка уже отключена.");
        if (request.action === "check")
          return { installed, preview: await download(current.source, fetcher) };
        if (request.action === "unlink") installed.splice(index, 1);
        else installed[index] = { ...current, automatic: request.enabled };
      }
      await NodeFSP.mkdir(loc.stateDir, { recursive: true, mode: 0o700 });
      const tmp = file + "." + NodeCrypto.randomUUID();
      await NodeFSP.writeFile(tmp, JSON.stringify(installed), { flag: "wx", mode: 0o600 });
      try {
        await NodeFSP.rename(tmp, file);
      } finally {
        await NodeFSP.unlink(tmp).catch(() => {});
      }
      return { installed };
    } catch (error) {
      return { installed, error: message(error) };
    }
  }
  return (loc: Location, request: Change) => {
    const next = queue.then(() => run(loc, request));
    queue = next.then(
      () => {},
      () => {},
    );
    return next;
  };
}
export const skillUpdates = makeSkillUpdates();
