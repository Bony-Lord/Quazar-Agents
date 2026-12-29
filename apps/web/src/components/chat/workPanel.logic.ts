import { resolveActiveThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import {
  MAX_WORK_GOALS,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ThreadProjection,
  type WorkGoal,
  type WorkGoals,
} from "@t3tools/contracts";
import { livePanelsInMessage, mergeGoalReports, type LivePanel } from "@t3tools/shared/livePanel";

export const PANEL_OPEN = "mt:show-work-panel";
export const registryTab = "goals";
export function workPanelRunState(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): "active" | "queued" | "idle" {
  if (resolveActiveThreadRun(projection)) return "active";
  return projection.runs.some((run) => run.status === "queued") ? "queued" : "idle";
}

export interface PanelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export const percent = (value: number) => value.toFixed(1) + "%";
const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(min, max), Math.max(min, value));
export function panelBounds(
  area: { width: number; height: number },
  input?: Partial<PanelBounds>,
): PanelBounds {
  const size = (n: number | undefined, fallback: number) =>
    typeof n === "number" && Number.isFinite(n) ? n : fallback;
  const usableWidth = Math.max(1, area.width - 16);
  const usableHeight = Math.max(1, area.height - 16);
  const width = clamp(size(input?.width, 376), Math.min(300, usableWidth), usableWidth);
  const height = clamp(size(input?.height, 486), Math.min(232, usableHeight), usableHeight);
  return {
    x: clamp(size(input?.x, area.width - width - 26), 8, area.width - 8 - width),
    y: clamp(size(input?.y, 68), 8, area.height - 8 - height),
    width,
    height,
  };
}

const cache = new WeakMap<OrchestrationV2ConversationMessage, LivePanel[]>();
// Only retain recent complete panels. Immutable message objects are the cache key,
// so a streaming delta invalidates one entry, never the entire chat.
export function panelsForThread(
  messages: readonly OrchestrationV2ConversationMessage[],
  board?: WorkGoals,
  rootNodeId?: string,
) {
  const panels = new Map<string, LivePanel>();
  for (
    let i = messages.length - 1;
    i >= Math.max(0, messages.length - 240) && panels.size < 8;
    i--
  ) {
    const message = messages[i]!;
    if (message.role !== "assistant") continue;
    let parsed = cache.get(message);
    if (!parsed) {
      parsed = livePanelsInMessage(message.text);
      cache.set(message, parsed);
    }
    for (let n = parsed.length - 1; n >= 0 && panels.size < 8; n--) {
      const panel = parsed[n]!;
      if (panel.id === registryTab && board) {
        if (
          board.state !== "tracking" ||
          message.runId !== board.runId ||
          panel.revision !== board.revision ||
          (message.nodeId !== null && message.nodeId !== rootNodeId)
        )
          continue;
        const newer = panels.get(registryTab);
        panels.set(registryTab, newer ? mergeGoalReports(panel, newer) : panel);
      } else if (!panels.has(panel.id)) panels.set(panel.id, panel);
    }
  }
  return panels;
}

export function visibleGoals(
  board: WorkGoals | undefined,
  filter: "all" | "open" | "done" | "blocked",
) {
  return (board?.items ?? []).filter(
    (item) =>
      filter === "all" || (filter === "open" ? item.state !== "done" : item.state === filter),
  );
}
export const goalStatus: Record<WorkGoal["state"], [string, string]> = {
  queued: ["В очереди", "Queued"],
  working: ["В работе", "Working"],
  blocked: ["Ждёт решения", "Blocked"],
  done: ["Готово", "Done"],
};
export const boardReasons: Record<NonNullable<WorkGoals["reason"]>, [string, string]> = {
  stop: ["Продолжение приостановлено", "Continuation paused"],
  permission: ["Нужен ответ или разрешение", "Answer or permission needed"],
  stalled: [
    "Три ответа без подтверждённого прогресса. Уточни задачу или продолжи вручную.",
    "Three turns without verified progress. Refine the goal or resume manually.",
  ],
  limit: [
    "Исчерпана квота. Восстановление зависит от доступных аккаунтов и времени сброса.",
    "Out of quota. Recovery depends on available accounts and reset time.",
  ],
  error: ["Проверь ошибку последнего запуска", "Check the last run error"],
  disabled: ["Режим отключён или чат отложен", "Mode disabled or chat on hold"],
  blocked: ["Для продолжения нужно решение", "A decision is needed to continue"],
  native: ["Целью управляет провайдер", "The provider owns the active goal"],
  capacity: [
    `В списке поместится до ${MAX_WORK_GOALS} целей. Убери выполненные пункты и проверь последнее сообщение.`,
    `Up to ${MAX_WORK_GOALS} goals. Clear completed items and review the last message.`,
  ],
};
