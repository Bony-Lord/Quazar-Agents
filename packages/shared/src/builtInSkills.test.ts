import { expect, it } from "vite-plus/test";
import {
  orderedBuiltInSkills,
  builtInSkillInstructions,
  selectBuiltInSkills,
} from "./builtInSkills.ts";

const names = (text: string, delegated = false) =>
  selectBuiltInSkills(text, undefined, false, delegated).map((skill) => skill.name);

it("recognizes the product name and old requests without turning generic QA into a skill", () => {
  for (const text of [
    "Configure Quazar Agents",
    "Как в QAgents?",
    "Настрой Квазар",
    "Как в QA подключить модель?",
    "Open settings in QA",
    "В Квазаре поменять профиль",
    "$mt-guide",
    "$qagents-guide",
    "in Quazar Agents",
  ]) {
    expect(names(text)).toEqual(["qagents-guide"]);
  }
  expect(names("Use QA testing")).toEqual([]);
  expect(names("Проверь регрессию в QA и передай в отдел QA")).toEqual([]);
  expect(names("Configure QA automation for a browser")).toEqual([]);
  expect(selectBuiltInSkills("$qagents-guide", { order: [], disabled: ["mt-guide"] })).toEqual([]);
  expect(selectBuiltInSkills("$mt-guide", { order: [], disabled: ["qagents-guide"] })).toEqual([]);
});

it("uses direct requests first, applies local priorities and caps a prompt at three groups", () => {
  const request =
    "Проверь навык. Найди бесплатный ИИ и покажи ($DEEP-DIVE), $context-mode: затем $workspace-care.";
  expect(names(request)).toEqual(["context-mode", "workspace-care", "deep-dive"]);
  const selected = selectBuiltInSkills(request, {
    order: ["workspace-care", "free-api"],
    disabled: ["deep-dive"],
  });
  expect(selected.map((s) => s.name)).toEqual(["workspace-care", "context-mode", "free-api"]);
  expect(names("Предложи бесплатный ИИ.")).toEqual(["free-api"]);
});

it("does not execute quoted examples, commands, inline snippets or an unclosed fence as skills", () => {
  const example = [
    "> $agent-work Найди бесплатные модели",
    "Поправь `$free-api` в справке.",
    "~~~text",
    "$deep-dive",
    "~~~",
    "$context-mode",
    "```",
    "$workspace-care",
  ].join("\n");
  expect(names(example)).toEqual(["context-mode"]);
  expect(names("  /compact $free-api")).toEqual([]);
  expect(names("example.com/$free-api test$agent-work $context-mode-long")).toEqual([]);
});

it("does not transfer coordination, project state or auto-selected skills to a helper", () => {
  const text = "$agent-work $skill-search $project-board $context-mode Найди бесплатный API";
  expect(names(text, true)).toEqual(["context-mode"]);
  const instructions = builtInSkillInstructions(text, undefined, {
    delegated: true,
    project: true,
    discover: true,
  });
  expect(instructions).toContain("$context-mode ·");
  expect(instructions).not.toMatch(
    /qagents-panel|\$(?:free-api|agent-work|project-board|skill-search)/u,
  );
  expect(selectBuiltInSkills("обычный текст", undefined, true).map((s) => s.name)).toEqual([
    "skill-search",
  ]);
});

it("starts a compact plan for independent steps, without treating pasted instructions as a request", () => {
  const request = "Подготовь выпуск\n1. Исправь очередь\n2. Добавь тест\n3. Проверь сборку";
  expect(names(request)).toContain("project-board");
  expect(
    names(
      "Implement the import, migrate existing data, then test the results and publish a report.",
    ),
  ).toContain("project-board");
  expect(names("Install the update")).toEqual([]);
  expect(names("Список\n- яблоки\n- лимоны\n- груши")).toEqual([]);
  expect(names("Без плана и панелей. " + request)).not.toContain("project-board");
  expect(names("No progress panel. " + request)).not.toContain("project-board");
  expect(names("~~~\n" + request + "\n~~~")).toEqual([]);
  expect(names("<qagents_work_profile>\n" + request + "\n</qagents_work_profile>\nhello")).toEqual(
    [],
  );
  expect(names("<mt_work_profile>\n" + request + "\n</mt_work_profile>\nhello")).toEqual([]);
  expect(names(request, true)).toEqual([]);
  expect(
    selectBuiltInSkills(request, { order: [], disabled: ["project-board"] }).map(
      (entry) => entry.name,
    ),
  ).toEqual(["release-check"]);
  const options = { delegated: false, project: true, discover: false };
  expect(builtInSkillInstructions(request, undefined, options)).toContain("qagents-panel");
  expect(
    builtInSkillInstructions(request, undefined, { ...options, goalRegistry: true }),
  ).not.toContain("qagents-panel");
});

it("applies compact navigation and verification guidance only to matching requests", () => {
  expect(names("Разберись в большом проекте и сократи расход токенов")).toEqual([
    "project-map",
    "token-budget",
  ]);
  expect(names("Как в Quazar Agents подключить модель?")).toEqual(["qagents-guide"]);
  expect(names("Compare model benchmarks for local models")).toEqual(["model-comparison"]);
  expect(names("Проверь сборку перед релизом")).toEqual(["release-check"]);
  expect(names("Do a code review of the diff")).toEqual(["change-review"]);
  expect(names("https://example.org/project-map/release-check")).toEqual([]);
});

it("selects each built-in on demand without leaking disabled instructions", () => {
  const skills = orderedBuiltInSkills(undefined);
  expect(skills).toHaveLength(14);
  expect(new Set(skills.map((row) => row.instructions)).size).toBe(skills.length);
  for (const skill of skills) {
    const request = "$" + skill.name;
    expect(names(request)).toEqual([skill.name]);
    expect(skill.instructions.length).toBeLessThan(300);
    expect(selectBuiltInSkills(request, { order: [], disabled: [skill.name] })).toEqual([]);
  }
  expect(names("После compact context потерялась задача")).toContain("context-mode");
  expect(names("Почини реестр целей")).toContain("project-board");
  expect(names("Identify the root cause")).toContain("deep-dive");
});
