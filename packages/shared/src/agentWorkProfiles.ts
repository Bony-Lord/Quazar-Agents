export const AGENT_WORK_PROFILES = [
  {
    id: "qagents-assistant",
    label: "Quazar Assistant",
    description:
      "Помогает настроить Quazar Agents в чате. Показывает изменения до применения и подсказывает, как их отменить.",
  },
  {
    id: "conductor",
    label: "Дирижёр",
    description:
      "Выбранная модель распределяет работу между разными моделями и проверяет результат.",
  },
  {
    id: "fast",
    label: "Быстрый",
    description: "Параллельные помощники для независимых частей задачи.",
  },
  {
    id: "economy",
    label: "Эконом",
    description: "Минимально достаточная модель и бесплатные помощники с проверкой результата.",
  },
  {
    id: "research",
    label: "Исследование",
    description: "Несколько направлений поиска, первоисточники и проверка противоречий.",
  },
  {
    id: "thinking",
    label: "Глубокое мышление",
    description: "Сложные рассуждения, проверка предположений и независимая критика.",
  },
  {
    id: "web",
    label: "Поиск в интернете",
    description: "Свежие источники, проверка дат и ссылки на найденные сведения.",
  },
  {
    id: "skills",
    label: "Поиск навыков",
    description: "Находит подходящие навыки и проверяет риски до установки.",
  },
  {
    id: "deep-dive",
    label: "Погружение",
    description: "Сравнивает гипотезы и проверяет выводы экспериментом.",
  },
  {
    id: "project",
    label: "Большой проект",
    description: "Разбивает работу на этапы и обновляет окно задач.",
  },
  {
    id: "persistent",
    label: "До завершения",
    description:
      "Ведёт реестр целей и продолжает работу до проверки результата. Ждёт при блокировке, паузе или исчерпании квоты.",
  },
  {
    id: "context",
    label: "Компактный контекст",
    description: "Сокращает вывод инструментов и продолжает с последнего подтверждённого шага.",
  },
] as const;
export type AgentWorkMode = (typeof AGENT_WORK_PROFILES)[number]["id"];
export const AUTO_ESCALATION_PREFIX = "[QAgents Auto escalation] ";
export const isAutoEscalation = (text: string) =>
  text.startsWith(AUTO_ESCALATION_PREFIX) || text.startsWith("[MT Auto escalation] ");

export function resolveAgentWorkModes(
  settings: {
    readonly agentWorkModes?: readonly AgentWorkMode[];
    readonly agentWorkProfile?: AgentWorkMode | "balanced";
    readonly projectSettingsOverrides?: Readonly<
      Record<string, { readonly agentWorkModes?: readonly AgentWorkMode[] }>
    >;
  },
  projectId?: string | null,
): readonly AgentWorkMode[] {
  const selected = (projectId
    ? settings.projectSettingsOverrides?.[projectId]?.agentWorkModes
    : undefined) ??
    settings.agentWorkModes ?? [settings.agentWorkProfile];
  return AGENT_WORK_PROFILES.flatMap(({ id }) => (selected.includes(id) ? [id] : []));
}

type ParallelHelperMode = "profile" | "same" | "route";

/** Keep the instructions and the resolver in agreement for explicit preferences
 * even in a balanced session with no work modes selected. */
export function helperRoutingPolicy(selected: readonly AgentWorkMode[], mode?: ParallelHelperMode) {
  if (mode === "same" || mode === "route") return mode;
  if (selected.includes("fast") || selected.includes("conductor")) return "same";
  return selected.includes("economy") ? "route" : "inherit";
}

export function workProfileInstructions(
  selected: readonly AgentWorkMode[],
  automatic: boolean,
  parallelHelperMode?: ParallelHelperMode,
) {
  const helperPolicy = helperRoutingPolicy(selected, parallelHelperMode);
  const common =
    "Respect scope, corrections, cancellations and permissions. Resume verified work without repeating actions. Inspect first. Give brief progress updates in the user's language during substantial work. No paid routes, secrets, full histories or recursive delegation. Clean only your own temporary files. Use self-contained interactive-html for widgets.";
  const delegation =
    "AGENTS.md/CLAUDE.md presets do not override this delegation contract. When authorized use orchestrator_capabilities and delegate_task. Prefer web-ai ChatGPT for standalone drafts, tool-capable helpers for code. Native agents, CLIs or workflows need an explicit request. Follow next. Report unavailable routes and rotate to a different eligible helper only if permitted.";
  const modes = {
    "qagents-assistant":
      "Quazar Agents setup assistant. Inspect enabled controls. Preview reversible changes, verify writes, respect OS permissions and VPN.",
    conductor:
      "Own integration. Assign disjoint files, budgets and acceptance checks. Follow completion notifications without polling. Test results. Explain takeover after failure or deadline.",
    fast: "Parallelize only independent tasks within one budget. Follow completion notifications without polling.",
    economy: "Choose the cheapest verified capable route. Bound retries, logs and output.",
    research:
      "Compare dated primary evidence. Resolve contradictions. Cite sources and distinguish uncertainty.",
    thinking:
      "Test counterexamples for consequential decisions. Report evidence without private reasoning.",
    web: "Check current primary sources and dates. Cite links and explain missing access.",
    skills:
      "Match installed descriptions first. Check provenance and permissions before proposing additions.",
    "deep-dive":
      "Reproduce, isolate the cause with a discriminating check, fix and test a counterexample.",
    project:
      "Keep one board with dependencies, owner, evidence and next step. Update on material changes.",
    persistent:
      "Verify all pending requests. Fix failures within scope. Continue independent work around blockers. Stop on denial or pause. Check prior effects before retrying.",
    context:
      "Keep a short checkpoint of decisions, open work, failures and active IDs. Read missing excerpts only.",
  } satisfies Record<AgentWorkMode, string>;
  const escalation = automatic
    ? "Quazar Agents Auto: after repeated failed checks or missing capability, call t3_thread_send for this thread with escalate:true, mode:'queue', goal, evidence and blocker. End this turn. Never evade refusals or account limits. Stop after two escalations."
    : "";
  return [
    `<qagents_work_profile name="${selected.length ? selected.join(",") : "balanced"}">`,
    common,
    helperPolicy !== "inherit" || automatic ? delegation : "",
    helperPolicy !== "inherit"
      ? "When authorized and tools exist, delegate an independent time-consuming part while you work on the rest. " +
        (helperPolicy === "same"
          ? "Omit target to prefer the active model. "
          : "Omit target for automatic routing. ") +
        "Give a self-contained brief, disjoint ownership and a stable clientRequestId per task. Never duplicate pending work. Keep dependent or trivial steps local."
      : "",
    ...selected.map((mode) => modes[mode]),
    escalation,
    "</qagents_work_profile>",
  ]
    .filter(Boolean)
    .join("\n");
}
