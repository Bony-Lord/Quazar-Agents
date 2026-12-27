import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { scanSkillText, SKILL_MAX_BYTES, MAX_SKILL_FINDINGS } from "@t3tools/shared/skillSafety";

export const inspectSkillDirectory = Effect.fn("SkillSafety.inspectDirectory")(function* (
  entryPoint: string,
  content: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.dirname(entryPoint);
  const findings = scanSkillText(content);
  const queue = [{ directory: root, depth: 0 }];
  let total = 0;
  let count = 0;
  const review = (file: string, reason: string) =>
    findings.push({ file, line: 1, severity: "review", reason });
  const realRoot = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => ""));
  if (!realRoot || path.basename(entryPoint).toLowerCase() !== "skill.md") {
    review(path.basename(entryPoint), "Проверен только текст навыка");
    return findings;
  }
  while (queue.length) {
    const { directory, depth } = queue.shift()!;
    const entries = yield* fs
      .readDirectoryEntries(directory)
      .pipe(Effect.orElseSucceed(() => null));
    if (!entries) {
      review(path.relative(root, directory) || ".", "Каталог недоступен");
      continue;
    }
    for (const entry of entries) {
      const file = path.join(directory, entry.name);
      const relative = path.relative(root, file);
      if (file === entryPoint) continue;
      if (++count > 120 || findings.length >= MAX_SKILL_FINDINGS) {
        review(relative, "Предел проверки достигнут, часть файлов пропущена");
        return findings;
      }
      if (entry.type !== "File" && entry.type !== "Directory") {
        review(relative, "Ссылка или специальный файл не прочитан");
        continue;
      }
      const real = yield* fs.realPath(file).pipe(Effect.orElseSucceed(() => ""));
      const inside = path.relative(realRoot, real);
      if (
        !real ||
        !inside ||
        inside === ".." ||
        inside.startsWith(".." + path.sep) ||
        path.isAbsolute(inside)
      ) {
        review(relative, "Путь выходит за границы навыка");
        continue;
      }
      if (entry.type === "Directory") {
        if (depth < 4) queue.push({ directory: file, depth: depth + 1 });
        else review(relative, "Вложенный каталог пропущен");
        continue;
      }
      if (/\.(?:png|jpe?g|gif|webp|ico|woff2?)$/i.test(file)) continue;
      const info = yield* fs.lstat(file).pipe(Effect.orElseSucceed(() => null));
      if (
        !info ||
        info.type !== "File" ||
        Number(info.size) > SKILL_MAX_BYTES ||
        (total += Number(info.size)) > 1_048_576 ||
        /\.(?:exe|dll|so|jar|zip|bin|wasm|pyd|node)$/iu.test(file)
      ) {
        review(relative, "Двоичный, недоступный или слишком большой файл");
        continue;
      }
      const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => null));
      if (text === null) review(relative, "Не удалось прочитать файл");
      else findings.push(...scanSkillText(text, relative));
    }
  }
  return findings;
});
