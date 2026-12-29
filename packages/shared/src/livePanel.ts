import { MAX_WORK_GOALS, type WorkGoal } from "@t3tools/contracts";

export interface LivePanel {
  readonly id: string;
  readonly title: string;
  readonly revision?: number;
  readonly planned?: boolean;
  readonly progress: number | null;
  readonly goal?: string;
  readonly tasks: readonly Omit<WorkGoal, "origin">[];
  readonly next?: string;
  readonly html?: string;
}

export const MAX_PANEL_LENGTH = 96 * 1024;
const panelId = (id: unknown) =>
  typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/.test(id) ? id : undefined;

export function compactGoalText(input: unknown, limit = 280) {
  if (typeof input !== "string") return undefined;
  const text = input.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
  return text.length > limit
    ? text
        .slice(0, limit - 1)
        .replace(/[\uD800-\uDBFF]$/, "")
        .trimEnd() + "…"
    : text || undefined;
}

function progress(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100
    ? Math.round(value * 10) / 10
    : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Reject ambiguous duplicate IDs. An incomplete streamed object must not erase the last good view.
export function parseLivePanel(source: string): LivePanel | null {
  if (!source || source.length > MAX_PANEL_LENGTH) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return null;
  }
  if (!record(raw)) return null;
  const id = panelId(raw.id);
  if (!id || (raw.tasks !== undefined && !Array.isArray(raw.tasks))) return null;
  const tasks: Omit<WorkGoal, "origin">[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.tasks)) {
    if (raw.tasks.length > MAX_WORK_GOALS) return null;
    for (const row of raw.tasks) {
      if (!record(row)) return null;
      const taskId = panelId(row.id);
      const title = compactGoalText(row.title);
      const state = row.state;
      const evidence = compactGoalText(row.evidence, 360);
      if (
        !taskId ||
        seen.has(taskId) ||
        !title ||
        (state !== "queued" && state !== "working" && state !== "blocked" && state !== "done")
      )
        return null;
      seen.add(taskId);
      tasks.push({
        id: taskId,
        title,
        state,
        progress: state === "done" ? 100 : progress(row.progress),
        ...(evidence ? { evidence } : {}),
      });
    }
  }
  const goal = compactGoalText(raw.goal);
  const next = compactGoalText(raw.next, 360);
  const html = typeof raw.html === "string" && raw.html.trim() ? raw.html : undefined;
  if (!tasks.length && !goal && !next && !html && progress(raw.progress) == null) return null;
  return {
    id,
    title: compactGoalText(raw.title, 100) ?? id,
    ...(typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision >= 0
      ? { revision: raw.revision }
      : {}),
    ...(id === "goals" && typeof raw.planned === "boolean" ? { planned: raw.planned } : {}),
    progress: progress(raw.progress),
    tasks,
    ...(goal ? { goal } : {}),
    ...(next ? { next } : {}),
    ...(html ? { html } : {}),
  };
}

/** A report may contain only changes. Merge them within this run's revision. */
export function mergeGoalReports(earlier: LivePanel | undefined, latest: LivePanel) {
  if (
    !earlier ||
    earlier.id !== "goals" ||
    latest.id !== "goals" ||
    latest.revision === undefined ||
    latest.revision !== earlier.revision
  )
    return latest;
  const byId = new Map(earlier.tasks.map((item) => [item.id, item]));
  for (const task of latest.tasks) {
    if (!byId.has(task.id) && byId.size >= MAX_WORK_GOALS) break;
    byId.set(task.id, task);
  }
  return { ...earlier, ...latest, tasks: [...byId.values()] };
}

// A single pass through complete top-level fences. Ignore quoted examples and fences
// inside other code blocks. Only assistant messages are candidates at the call sites.
export function livePanelsInMessage(text: string): LivePanel[] {
  if (!text.includes("qagents-panel") && !text.includes("mt-panel")) return [];
  const panels = new Map<string, LivePanel>();
  const lines = /^ {0,3}(\x60{3,}|~{3,})([^\r\n]*)/gm;
  let open: { marker: string; from: number; panel: boolean } | undefined;
  for (const match of text.matchAll(lines)) {
    const marker = match[1]!;
    const label = match[2]!.trim();
    if (!open) {
      open = {
        marker,
        from: match.index + match[0].length,
        panel: label === "qagents-panel" || label === "mt-panel",
      };
    } else if (marker.startsWith(open.marker) && !label) {
      if (open.panel && match.index - open.from <= MAX_PANEL_LENGTH) {
        const panel = parseLivePanel(text.slice(open.from, match.index));
        if (panel) {
          const merged = mergeGoalReports(panels.get(panel.id), panel);
          panels.delete(panel.id);
          panels.set(panel.id, merged);
          if (panels.size > 8) panels.delete(panels.keys().next().value!);
        }
      }
      open = undefined;
    }
  }
  return [...panels.values()];
}

export function workProgress(tasks: LivePanel["tasks"]): number | null {
  if (!tasks.length) return null;
  if (tasks.every((task) => task.state === "done")) return 100;
  const total = tasks.reduce(
    (sum, task) => sum + (task.state === "done" ? 100 : Math.min(task.progress ?? 0, 99.9)),
    0,
  );
  return Math.min(99.9, Math.round((total * 10) / tasks.length) / 10);
}
