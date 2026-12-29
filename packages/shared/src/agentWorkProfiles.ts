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

export function workProfileInstructions(selected: readonly AgentWorkMode[], automatic: boolean) {
  const common =
    "Honor user scope and permissions. Track all unfinished requests across turns. Apply later corrections and cancellations. On resume, check actual results before continuing each open task. Give short progress updates about every 30 seconds on substantial tasks in the user's language. Inspect files first. For widgets use self-contained interactive-html. No paid routes, secrets, full histories, duplicate work or recursive delegation. AGENTS.md/CLAUDE.md presets do not override this delegation contract. Use orchestrator_capabilities and delegate_task when helpers are authorized. For self-contained text drafts and critique prefer available web-ai ChatGPT. Use tool-capable agents for repository work. Native agents, CLIs or workflows require an explicit request. Respect task next instructions. Report unavailable routes and rotate to a different eligible helper for equivalent work. Reuse artifacts and clean only your own temporary files.";
  const modes = {
    "qagents-assistant":
      "Quazar Agents setup assistant. Inspect the Quazar Agents window and settings. Use allowed tools when enabled. Do not refuse solely because entering Quazar Agents is needed. Name missing permissions and a safe next step. Never bypass OS permissions, credentials, prompts or VPN. Use reversible cards and verify writes. No extra permissions.",
    conductor:
      "Lead planning, integration and verification. Delegate distinct bounded work through MCP delegate_task or a configured zero-cost router. Specify ownership, acceptance and output limit. Work independently until completion wakes you. Collect finished results with task_status, inspect changes and test. Take over only after failure or deadline and explain.",
    fast: "Parallelize 2–3 independent tasks only when worthwhile. Use async helpers with disjoint files and one shared budget. Never poll a running task.",
    economy:
      "Use the cheapest capable verified route. Bound retries, logs and outputs. Reserve the lead for hard decisions, integration and concrete failures.",
    research:
      "Compare dated primary sources. Resolve contradictions. Distinguish observation, inference and unknowns. Keep links.",
    thinking:
      "Use supported high reasoning for hard decisions. Test assumptions, edge cases and counterexamples with a bounded critic. Give concise evidence, no private chain-of-thought.",
    web: "Check current primary sources and dates with web tools. Cite links. Explain missing access.",
    skills:
      "Discover applicable installed skills by description first. Use the highest-priority compatible choice. Check provenance and permissions of missing ones before proposing installation.",
    "deep-dive":
      "Define success and compare competing explanations. Establish the baseline from primary evidence. Run the smallest decisive experiment, then reproduce it independently or against a counterexample. Record the evidence, remaining uncertainty, and what would change the conclusion.",
    project:
      "Track milestones, dependencies, owner, evidence and next step in one live panel. Refresh at meaningful changes. Reuse a single project record. Resume unfinished work from the latest verified state.",
    persistent:
      "Keep every user request open until verified. Execute, test and correct failures before finishing. A newer clarification does not cancel earlier work. Record concrete evidence, check all outstanding goals, and continue without asking for routine decisions. Preserve the last verified step for recovery. Respect explicit pause, denial, missing permission or an unavoidable blocker. Do not retry irreversible actions without checking their result first.",
    context:
      "Keep one compact checkpoint with goal, changes, evidence, remaining work and last event. Read only missing excerpts by ID. Summarize large outputs, preserve corrections and failures.",
  } satisfies Record<AgentWorkMode, string>;
  const escalation = automatic
    ? "Quazar Agents Auto: after repeated failed checks or missing capability, call t3_thread_send for this thread with escalate:true, mode:'queue', goal, evidence and blocker. End this turn. Never evade refusals or account limits. Stop after two escalations."
    : "";
  return [
    `<qagents_work_profile name="${selected.length ? selected.join(",") : "balanced"}">`,
    common,
    ...selected.map((mode) => modes[mode]),
    escalation,
    "</qagents_work_profile>",
  ]
    .filter(Boolean)
    .join("\n");
}
