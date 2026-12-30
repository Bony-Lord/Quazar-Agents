import type { ServerSettings } from "@t3tools/contracts";

import { stripWorkProfile } from "./workGoals.ts";

// QA also means quality assurance. Only treat it as the app alongside a product action.
const qaAppRequest =
  /(?:^|[\s,])(?:в|через|in|through|use)\s+qa\s+(?=[^.!?\n]{0,40}(?:модел|провайдер|настройк|профил|аккаунт|чат|навык|model|provider|settings|profile|account|chat|skill))|(?:настройк[а-яё]*|модел[а-яё]*|провайдер[а-яё]*|аккаунт[а-яё]*|settings|models?|providers?|accounts?)\s+(?:в|in)\s+qa(?=[\s,.!?:;]|$)/iu;

const BUILT_IN_SKILLS = [
  {
    name: "skill-vetter",
    label: "Проверка навыков",
    group: "safety",
    description: "Проверяет источник, права и скрипты до установки или обновления.",
    match: /проверь.{0,28}(?:навык|скилл)|вредоносн.{0,25}(?:скилл|навык)|vet (?:a )?skill/iu,
    instructions:
      "Inspect the pinned source before execution. Trace install hooks, subprocesses, file writes, credential reads and network destinations. Show the exact risky path and least privilege alternative. Unknown provenance stays unverified.",
  },
  {
    name: "free-api",
    label: "Бесплатные модели",
    group: "routing",
    description:
      "Ищет доступные бесплатные API, модели на компьютере и ограничения бесплатных тарифов.",
    match:
      /бесплатн.{0,30}(?:модел|нейрон|ии(?!\p{L})|api|апи)|\bfree(?:[\s-]+[a-z]+){0,2}[\s-]+(?:llms?|models?|apis?)\b/iu,
    instructions:
      "Filter configured providers by project, access, region and remaining quota. Verify pricing and reset terms from the provider. Distinguish catalog visibility from a tested reply. Never reinterpret missing prices as free or switch to paid fallback.",
  },
  {
    name: "agent-work",
    label: "Координация агентов",
    group: "execution",
    description: "Разделяет задачи, назначает ответственных и проверяет результат.",
    match: /делегир|субагент|помощник.{0,20}параллел|subagents?|delegate task/iu,
    instructions:
      "Split only independent work. Give each authorized helper files, a budget, acceptance check and stop condition. Follow its next instruction. Merge once, resolve overlaps and rerun checks. No recursive delegation or private history.",
  },
  {
    name: "context-mode",
    label: "Продолжение с последнего шага",
    group: "context",
    description: "Сохраняет последние правки, открытые вопросы и ссылки на полные результаты.",
    match:
      /переда.{0,20}контекст|контекст.{0,15}(?:потер|эконом)|сжат.{0,15}контекст|контекст.{0,20}(?:сжат|обрез)|compact context|context compaction|context mode|context handoff/iu,
    instructions:
      "After a handoff, locate the latest verified change, active job IDs, failures and pending decisions. Check live state before retrying. Recover only missing excerpts. Keep later corrections and stops. Resume with the smallest unfinished step.",
  },
  {
    name: "project-board",
    label: "Большой проект",
    group: "tracking",
    description: "Ведёт этапы, зависимости и прогресс в плавающем окне.",
    match:
      /доск.{0,12}задач|окн.{0,12}прогресс|мини.?окн|реестр.{0,12}цел|goal registry|project board|progress widget/iu,
    instructions:
      "Use one board. Turn requests into testable outcomes with stable IDs. Patch changed rows and keep confirmed results. Mark blockers with what would unblock them. Finish only with observable evidence.",
  },
  {
    name: "workspace-care",
    label: "Порядок в файлах",
    group: "storage",
    description: "Ограничивает временные файлы и удаляет только собственные ненужные артефакты.",
    match: /временны.{0,16}файл|лишни.{0,16}копи|очист.{0,18}(?:проект|папк)|clean up artifacts/iu,
    instructions:
      "Inventory outputs you created and separate them from user files. Reuse valid artifacts. Resolve paths and check links before cleanup. Keep deliverables and unique diagnostics. Leave uncertain ownership untouched.",
  },
  {
    name: "skill-search",
    label: "Подбор навыков",
    group: "discovery",
    description: "Сопоставляет задачу с установленными навыками и проверяет подходящие источники.",
    match: /найди.{0,20}(?:скилл|навык)|подбери.{0,20}(?:скилл|навык)|find (?:a )?skill/iu,
    instructions:
      "Match installed descriptions to the actual task. Read only the best fit. For a missing capability compare maintained upstream sources, permissions and examples. Explain the gap before proposing an install. Never install on discovery alone.",
  },
  {
    name: "deep-dive",
    label: "Глубокая проверка",
    group: "verification",
    description: "Проверяет альтернативные гипотезы и воспроизводит ошибки.",
    match: /глубок.{0,12}(?:проверк|разбор)|первопричин|root cause|deep dive|skydive/iu,
    instructions:
      "Reproduce the symptom before editing. Trace one failing input across boundaries. Contrast it with a working case and test a prediction that separates two plausible causes. Fix the earliest faulty step, then repeat both cases.",
  },
  {
    name: "project-map",
    label: "Навигация по проекту",
    group: "navigation",
    description: "Находит точки входа, зависимости и затронутые тесты по карте проекта.",
    match:
      /(?:больш|крупн|огромн).{0,10}(?:проект|репозитор|кодово)|карт.{0,8}(?:проект|репозитор)|\b(?:large (?:project|repo(?:sitory)?|codebase)|monorepo|map (?:the )?codebase)\b/iu,
    instructions:
      "Start at the failing surface. Follow one call through its producer, contract, consumers and nearest tests. Verify indexed paths against the working tree. Update only affected entries and record the next useful symbol.",
  },
  {
    name: "token-budget",
    label: "Экономия токенов",
    group: "efficiency",
    description: "Использует прежние результаты и перечитывает только изменения.",
    match:
      /(?:сократ|эконом|уменьш|сниз|меньше).{0,28}(?:токен|перечит)|не перечитыв|(?:token (?:budget|savings)|(?:reduce|save|fewer).{0,15}tokens|avoid re-?reading)/iu,
    instructions:
      "Keep stable instructions together. Load missing spans by path or ID. Replace repeated logs with the failing line and artifact reference. Preserve exact constraints, active job IDs and the latest verified result across compaction.",
  },
  {
    name: "qagents-guide",
    label: "Работа в Quazar Agents",
    group: "product",
    description: "Уточняет доступные инструменты, профили и разрешения перед действием.",
    match:
      /(?:^|[\s,])(?:в|через|настро[а-яё]{0,8}|use|in|configure|through|set up)\s+(?:quazar(?:\s+agents?)?|qagents|квазар(?:е|а|ом)?(?:\s+агент[а-яё]*)?|(?:mt|мт)(?:\s+(?:code|код))?)(?=[\s,.!?:;]|$)/iu,
    instructions:
      "Check the running QAgents version, project overrides and provider state. Find the actual control or supported setting. Show the smallest reversible change and confirm it by reading back. Distinguish installed behavior from source changes.",
  },
  {
    name: "model-comparison",
    label: "Сравнение моделей",
    group: "evaluation",
    description: "Сопоставляет оценки, источники и реальные проверки без вымышленных результатов.",
    match:
      /сравни.{0,22}(?:модел|нейрон|ии(?!\p{L}))|\bcompare.{0,25}\b(?:models?|llms?|benchmarks?)\b/iu,
    instructions:
      "Compare exact model variants on identical inputs, tools, output caps and scoring. Separate measured latency, cost and failures from published benchmarks. Report dates, sample size and unknowns. Keep private prompts on approved routes.",
  },
  {
    name: "release-check",
    label: "Подготовка выпуска",
    group: "delivery",
    description: "Проверяет версию, артефакты, обновление и сборку перед публикацией.",
    match:
      /(?:перед|подготов|сдела|довед|проверь).{0,22}(?:релиз|выпуск|публикаци)|\b(?:prepare|verify|before|publish|ship).{0,20}\brelease\b/iu,
    instructions:
      "Match repository, version, commit and build inputs. Test a clean install and an upgrade with isolated data. Compare artifact digests with CI. Stop on mismatches. Publish only with authorization, then verify the public files.",
  },
  {
    name: "change-review",
    label: "Проверка изменений",
    group: "review",
    description: "Проверяет изменения на регрессии, потерю данных и ошибки прав доступа.",
    match:
      /ревью.{0,16}(?:изменени|правок|кода)|(?:код|code)[ -]?review|review (?:the )?(?:diff|changes|patch)\b/iu,
    instructions:
      "Trace the diff to affected callers. Check failure, cancellation, stale state, permissions and compatibility. Rank reproducible findings by impact. Give location, triggering input and a failing check. State untested paths separately.",
  },
] as const;

export type SkillPreferences = ServerSettings["agentSkillPreferences"];
export function personalizationInstructions(value: ServerSettings["agentPersonalization"]) {
  if (!value) return "";
  const parts = [
    value.name.trim() && "Address me as " + value.name.trim(),
    value.language.trim() && "Preferred language " + value.language.trim(),
    value.detail !== "auto" && "Answer detail " + value.detail,
    value.instructions.trim(),
  ].filter(Boolean);
  return parts.length
    ? "User preferences, subordinate to the current request and permissions · " +
        JSON.stringify(parts).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e")
    : "";
}
const skillName = (name: string) => (name === "mt-guide" ? "qagents-guide" : name);

/** Profiles and queued requests can still contain the pre-rename skill ID. */
export function normalizeSkillPreferences(
  preferences: NonNullable<SkillPreferences>,
): NonNullable<SkillPreferences> {
  const normalize = (names: readonly string[]) => [...new Set(names.map(skillName))];
  if (!preferences.order.includes("mt-guide") && !preferences.disabled.includes("mt-guide")) {
    return preferences;
  }
  return { order: normalize(preferences.order), disabled: normalize(preferences.disabled) };
}

export function orderedBuiltInSkills(preferences: SkillPreferences) {
  const order = preferences && normalizeSkillPreferences(preferences).order;
  const ranks = new Map(order?.map((name, index) => [name, index]));
  return [...BUILT_IN_SKILLS].sort(
    (a, b) => (ranks.get(a.name) ?? 100) - (ranks.get(b.name) ?? 100),
  );
}
// A code sample or quoted conversation can mention skills the current request
// never asked to use. Work line by line so an unclosed fence stays excluded.
function requestProse(text: string) {
  if (!/[\x60~>]/u.test(text)) return text;
  let fence: string | undefined;
  const prose: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
    } else if (marker) {
      fence = marker;
    } else if (!line.trimStart().startsWith(">")) {
      prose.push(line.replace(/`[^`\n]*`/gu, " "));
    }
  }
  return prose.join("\n");
}

// Plan substantial requests in this turn. Auto-selection never enables persistent execution.
function needsProjectBoard(text: string) {
  if (
    /(?:без|не (?:делай|показывай|составляй))\s+(?:план|панел|окон|доск)|\b(?:no|without|skip|do not show)\s+(?:a |the )?(?:plan|progress panel|board|widget)\b/iu.test(
      text,
    )
  )
    return false;
  const actions = text.match(
    /(?:^|[\s,;])(?:добавь|исправь|сделай|разберись|проверь|запусти|собери|подготовь|перенеси|настрой|сравни|напиши|обнови|реализуй|создай|покажи|выпусти|протестируй|установи|add|implement|fix|investigate|build|test|verify|migrate|prepare|configure|publish|compare|create|update|install|deploy|run|write)(?=[\s,.!?:;]|$)/giu,
  );
  if (!actions) return false;
  if (actions.length >= 3 || (text.length >= 600 && actions.length >= 2)) return true;
  return (text.match(/^\s*(?:[-*•]|\d{1,3}[.)])\s+\S/gmu)?.length ?? 0) >= 3;
}

export function selectBuiltInSkills(
  text: string,
  preferences: SkillPreferences,
  discover = false,
  delegated = false,
) {
  const request = stripWorkProfile(text);
  if (request.trimStart().startsWith("/")) return [];
  const prose = requestProse(request);
  if (!prose.trim()) return [];
  const requested = new Set<string>();
  for (const match of prose.matchAll(/(?:^|[\s([{"'«])\$([a-z0-9-]+)(?=$|[\s.,!?;:)\]}"'»])/giu)) {
    requested.add(skillName(match[1]!.toLowerCase()));
  }
  const normalized = preferences && normalizeSkillPreferences(preferences);
  const available = orderedBuiltInSkills(normalized).filter(
    (entry) => !normalized?.disabled.includes(entry.name),
  );
  // A helper gets only skills explicitly named in its own brief. Coordination,
  // discovery and the live project board belong to the parent thread.
  const explicit = available.filter(
    (entry) =>
      requested.has(entry.name) &&
      (!delegated || !["execution", "discovery", "tracking"].includes(entry.group)),
  );
  if (delegated) return explicit.slice(0, 3);
  // Do not classify a skill-like path or an unknown $name as prose.
  const tail = prose.slice(-6000).replace(/(?:https?:\/\/\S+|\$[\w-]+)/giu, " ");
  const automatic = available.filter(
    (entry) =>
      !requested.has(entry.name) &&
      (entry.match.test(tail) ||
        (entry.name === "qagents-guide" && qaAppRequest.test(tail)) ||
        (discover && entry.name === "skill-search") ||
        (entry.name === "project-board" && needsProjectBoard(tail))),
  );
  const groups = new Set<string>();
  return [...explicit, ...automatic]
    .filter((entry) => {
      if (groups.has(entry.group)) return false;
      groups.add(entry.group);
      return true;
    })
    .slice(0, 3);
}

const LIVE_PANEL_INSTRUCTION =
  'For live project status emit a fenced qagents-panel block with one complete JSON object, e.g. {"id":"work","title":"Release","progress":42.5,"goal":"Ship","tasks":[{"id":"a","title":"Test","state":"working","progress":20}],"next":"Verify"}. States: queued, working, blocked, done. Reuse id to replace the snapshot. Optional html contains self-contained HTML/CSS/JS for a custom sandboxed view. No external resources or credentials.';
export function builtInSkillInstructions(
  text: string,
  preferences: SkillPreferences,
  options: { discover: boolean; project: boolean; delegated: boolean; goalRegistry?: boolean },
) {
  const selected = selectBuiltInSkills(text, preferences, options.discover, options.delegated);
  const panel =
    !options.delegated &&
    !options.goalRegistry &&
    (options.project || selected.some((entry) => entry.name === "project-board"));
  return [
    ...(selected.length
      ? [
          "Apply relevant skills in order within user permissions.",
          ...selected.map((entry) => "$" + entry.name + " · " + entry.instructions),
        ]
      : []),
    ...(panel ? [LIVE_PANEL_INSTRUCTION] : []),
  ].join("\n");
}
