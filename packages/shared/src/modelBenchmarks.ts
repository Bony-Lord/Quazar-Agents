import bundledSnapshot from "./modelBenchmarkSnapshot.json" with { type: "json" };

export interface ModelBenchmarkSnapshot {
  checkedAt: string;
  codingCheckedAt?: string;
  intelligenceCheckedAt?: string;
  terminalVersion: string;
  coding: readonly { model: string; score: number; harness: string; effort: string }[];
  intelligence: readonly { model: string; score: number }[];
}
export const DEFAULT_MODEL_BENCHMARKS: ModelBenchmarkSnapshot = bundledSnapshot;

export const BENCHMARK_SOURCES = {
  coding: "https://www.tbench.ai/",
  intelligence: "https://artificialanalysis.ai/leaderboards/models",
};

export function benchmarkModelId(value: string) {
  const hadEffort = /\([^)]*\)/.test(value.replace(/\(openai\)$/, ""));
  const normalized = value
    .toLowerCase()
    .replace(/\(openai\)$/, "")
    .replace(/:free$/, "")
    .split("/")
    .at(-1)!
    .replace(/^(?:claude[- ]+)?(opus|sonnet|haiku|fable)[- ]+/, "claude-$1-")
    .replace(/\s*\([^)]*\).*$/, "")
    .replace(/\s+/g, "-")
    .replace(/^(claude-(?:opus|sonnet|haiku|fable)-\d+)-(\d+)$/, "$1.$2");
  return hadEffort || /^qwen[34](?:\.\d+)?-max$/.test(normalized)
    ? normalized
    : normalized.replace(/-(max|xhigh|high|medium|low)(?:,.*)?$/, "");
}

function tableRows(html: string) {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) =>
      cell[1]!
        .replace(/<[^>]*>/g, " ")
        .replace(/&(?:amp|nbsp|#x27|quot|#39);/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    ),
  );
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function validName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 180 &&
    !/[<>\u0000-\u001f]/u.test(value)
  );
}

// The page streams the leaderboard as JSON strings in multiple Next.js chunks.
// Parse plain JSON only. No script execution or following embedded URLs.
function terminalLeaderboard(html: string) {
  const chunks: string[] = [];
  for (const match of html.matchAll(
    /<script\b[^>]*>\s*self\.__next_f\.push\(([\s\S]*?)\);?\s*<\/script>/giu,
  )) {
    const data = decodeJson(match[1]!);
    if (Array.isArray(data) && data[0] === 1 && typeof data[1] === "string") chunks.push(data[1]);
  }
  for (const line of chunks.join("").split("\n")) {
    const offset = line.indexOf('{"leaderboard":{');
    if (offset < 0) continue;
    const payload = decodeJson(line.slice(offset));
    if (!object(payload) || !object(payload.leaderboard) || !Array.isArray(payload.rows)) continue;
    const board = payload.leaderboard;
    if (
      board.package !== "terminal-bench/terminal-bench" ||
      !validName(board.id) ||
      !validName(board.title)
    )
      continue;
    const version = /^Terminal-Bench (\d+\.\d+)$/iu.exec(board.title)?.[1];
    if (!version) continue;
    const coding = payload.rows.slice(0, 2000).flatMap((row: unknown) => {
      if (
        !object(row) ||
        row.status !== "display" ||
        row.leaderboard_id !== board.id ||
        !object(row.metadata) ||
        !object(row.metrics)
      )
        return [];
      const { model_display, agent_display, reasoning_effort } = row.metadata;
      const score = row.metrics.accuracy;
      if (
        !object(model_display) ||
        !object(agent_display) ||
        !validName(model_display.label) ||
        !validName(agent_display.label) ||
        typeof score !== "number" ||
        !Number.isFinite(score) ||
        score < 0 ||
        score > 100
      )
        return [];
      return [
        {
          model: benchmarkModelId(model_display.label),
          harness: agent_display.label,
          score,
          effort: validName(reasoning_effort) ? reasoning_effort : "unknown",
        },
      ];
    });
    if (coding.length >= 5) return { version, coding };
  }
  return undefined;
}

export function parseBenchmarkPages(
  terminal: string,
  intelligence: string,
  checkedAt: string,
  previous?: ModelBenchmarkSnapshot,
): ModelBenchmarkSnapshot {
  if (terminal.length > 8_000_000) terminal = "";
  if (intelligence.length > 8_000_000) intelligence = "";
  const embedded = terminalLeaderboard(terminal);
  const terminalVersion =
    embedded?.version ??
    /TERMINAL-BENCH\s+(\d+\.\d+)/i.exec(terminal.replace(/<[^>]*>/g, " "))?.[1];
  const coding =
    embedded?.coding ??
    tableRows(terminal).flatMap((cells) => {
      if (!validName(cells[1]) || !validName(cells[2])) return [];
      const score = /^(\d+(?:\.\d+)?)%\s*±/.exec(cells[3] ?? "");
      if (!score || Number(score[1]) > 100) return [];
      return [
        {
          model: benchmarkModelId(cells[1]),
          score: Number(score[1]),
          harness: cells[2],
          effort: /\(\s*([\w-]+)\s*\)/.exec(cells[1])?.[1] ?? "unknown",
        },
      ];
    });
  const scores = new Map<string, { model: string; score: number }>();
  for (const table of intelligence.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/giu)) {
    const rows = tableRows(table[1]!);
    const header = rows.findIndex(
      (cells) => /^model$/iu.test(cells[0] ?? "") && /intelligence index/iu.test(cells[1] ?? ""),
    );
    if (header < 0) continue;
    for (const cells of rows.slice(header + 1, header + 2001)) {
      if (!/^\d+(?:\.\d+)?$/u.test(cells[1] ?? "") || !validName(cells[0])) continue;
      const model = benchmarkModelId(cells[0]),
        score = Number(cells[1]);
      if (!model || !Number.isFinite(score) || score < 0 || score > 100) continue;
      if ((scores.get(model)?.score ?? -1) < score) scores.set(model, { model, score });
    }
  }
  const hasCode = Boolean(terminalVersion) && coding.length >= 5;
  const hasIndex = scores.size >= 5;
  if ((!hasCode && !hasIndex) || (!previous && (!hasCode || !hasIndex)))
    throw Error("Изменился формат таблицы бенчмарков. Сохранена предыдущая проверенная оценка.");
  return {
    checkedAt,
    codingCheckedAt: hasCode ? checkedAt : (previous!.codingCheckedAt ?? previous!.checkedAt),
    intelligenceCheckedAt: hasIndex
      ? checkedAt
      : (previous!.intelligenceCheckedAt ?? previous!.checkedAt),
    terminalVersion: hasCode ? terminalVersion! : previous!.terminalVersion,
    coding: hasCode ? coding : previous!.coding,
    intelligence: hasIndex ? [...scores.values()] : previous!.intelligence,
  };
}

export function modelBenchmark(slug: string, driver: string, snapshot?: ModelBenchmarkSnapshot) {
  snapshot ??= DEFAULT_MODEL_BENCHMARKS;
  const id = benchmarkModelId(slug);
  const harness = { codex: "Codex", antigravity: "Antigravity CLI", claudeAgent: "Claude Code" }[
    driver
  ];
  let coding: ModelBenchmarkSnapshot["coding"][number] | undefined;
  for (const row of snapshot.coding) {
    if (row.model !== id) continue;
    if (
      !coding ||
      (row.harness === harness && coding.harness !== harness) ||
      ((row.harness === harness) === (coding.harness === harness) && row.score > coding.score)
    )
      coding = row;
  }
  const intelligence = snapshot.intelligence.find((entry) => entry.model === id);
  return { coding, intelligence, sameHarness: Boolean(coding && harness === coding.harness) };
}
