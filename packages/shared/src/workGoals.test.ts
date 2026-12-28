import { describe, expect, it } from "vite-plus/test";
import { RunId, WorkGoals } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  livePanelsInMessage,
  parseLivePanel,
  workProgress,
  MAX_PANEL_LENGTH,
} from "./livePanel.ts";
import {
  editWorkGoals,
  finishWorkGoals,
  startWorkGoals,
  workGoalInstructions,
} from "./workGoals.ts";

const decodeGoals = Schema.decodeSync(WorkGoals);
const first = RunId.make("run1");
const start = (text = "Собрать релиз") =>
  startWorkGoals(undefined, { mode: "persistent", runId: first, text, source: "user" })!;
const panel = (revision: number, evidence?: string) => ({
  id: "goals",
  title: "Goals",
  revision,
  progress: 100,
  tasks: [
    {
      id: "g1",
      title: "Replaced",
      state: "done" as const,
      progress: 100,
      ...(evidence ? { evidence } : {}),
    },
  ],
});
const next = (board: WorkGoals) =>
  startWorkGoals(board, {
    mode: "persistent",
    source: "automatic",
    runId: RunId.make("run" + board.revision),
    text: "continue",
  })!;

describe("work goals", () => {
  it("extracts individual requests even with a multiline Quazar Agents work profile", () => {
    const board = start(
      '<mt_work_profile name="economy">\nInternal guidance\n</mt_work_profile>\n\n- First request\n- Second request',
    );
    expect(board.items.map((item) => item.title)).toEqual(["First request", "Second request"]);
  });
  it("does not mistake pasted credentials or percentages for verification", () => {
    for (const evidence of ["API_KEY=example-private-value", "100 %", "100% done"]) {
      expect(finishWorkGoals(start(), panel(1, evidence)).state).toBe("ready");
    }
  });
  it("keeps listed requests separate, redacts pasted keys and limits repeated context", () => {
    const board = start(
      "Подготовить выпуск\n1. Проверить перенос\n2. Собрать APK\n3. Проверить API с Authorization: Bearer abc1234",
    );
    expect(board.items.map((item) => item.title)).toEqual([
      "Подготовить выпуск",
      "Проверить перенос",
      "Собрать APK",
      "Проверить API с Authorization: Bearer •••",
    ]);
    expect(new Set(board.items.map((item) => item.id)).size).toBe(4);
    const batch = start(
      Array.from(
        { length: 53 },
        (_, index) => "- Задача " + (index + 1) + " с длинным уточнением ".repeat(12),
      ).join("\n"),
    );
    expect(decodeGoals(batch).items).toHaveLength(53);
    expect(workGoalInstructions(batch, first).length).toBeLessThan(12_000);
    expect(workGoalInstructions(batch, first)).toContain("Задача 53");
    expect(start("Пример\n```\n- a\n- b\n```").items).toHaveLength(1);
    expect(start('Ключ {"api_key":"sensitive-example"}').items[0]?.title).not.toContain(
      "sensitive-example",
    );
  });
  it("does not accept an oscillating percentage or a percentage-only claim as evidence", () => {
    let board = start();
    const report = (value: number) => ({
      ...panel(board.revision),
      tasks: [{ id: "g1", title: "Build", state: "working" as const, progress: value }],
    });
    for (const percent of [60, 5, 60, 5]) board = next(finishWorkGoals(board, report(percent)));
    expect(board.reason).toBe("stalled");
    expect(board.items[0]?.progress).toBe(60);
    expect(finishWorkGoals(start(), panel(1, "100%")).state).toBe("ready");
  });
  it("keeps unfinished work below 100 even after rounding", () => {
    const checked = { id: "a", title: "Run", state: "done" as const, progress: 100 };
    expect(workProgress([checked, checked, { ...checked, state: "working", progress: 99.9 }])).toBe(
      99.9,
    );
  });
  it("only accepts explicit evidence from the current revision, keeps user titles", () => {
    const initial = start();
    for (const result of [
      undefined,
      panel(0, "ok"),
      panel(1),
      { ...panel(1, "ok"), id: "other" },
    ]) {
      const board = finishWorkGoals(initial, result);
      expect(board.state).toBe("ready");
      expect(board.items[0]?.title).toBe("Собрать релиз");
    }
    const done = finishWorkGoals(initial, panel(1, "Tests passed"));
    expect(done.state).toBe("done");
    expect(decodeGoals(done).items[0]?.evidence).toBe("Tests passed");
    expect(next(done)).toEqual(done);
  });
  it("preserves earlier goals, rejects stale UI edits and recovers after manual pause", () => {
    const original = start();
    const board = startWorkGoals(original, {
      runId: first,
      text: "Добавь тесты",
      mode: "persistent",
      source: "steer",
    })!;
    expect(board.items).toHaveLength(2);
    expect(editWorkGoals(board, { revision: 1, change: { type: "remove", id: "g1" } })).toBeNull();
    const partial = finishWorkGoals(board, panel(2, "Built"));
    expect(partial.items.map((i) => i.state)).toEqual(["done", "working"]);
    const paused = editWorkGoals(partial, { revision: 3, change: { type: "pause" } })!;
    expect(next(paused)).toBe(paused);
    const resumed = editWorkGoals(paused, { revision: 4, change: { type: "resume" } })!;
    expect(next(resumed).items).toHaveLength(2);
    expect(workGoalInstructions(board, RunId.make("stale"))).toBe("");
  });
  it("stops unchanged answers and never ends verifiably moving work on a round count", () => {
    let board = start();
    for (let i = 1; i <= 21; i++) {
      const moving = {
        ...panel(board.revision),
        tasks: [{ id: "g1", title: "test", state: "working" as const, progress: i }],
      };
      board = next(finishWorkGoals(board, moving));
      expect(board.state).toBe("tracking");
    }
    for (let i = 0; i < 3; i++) board = next(finishWorkGoals(board, undefined));
    expect(board.reason).toBe("stalled");
    expect(board.state).toBe("blocked");
  });
  it("keeps actionable steps running when only one item is blocked", () => {
    const blocked = {
      ...panel(1),
      tasks: [
        {
          id: "g1",
          state: "blocked" as const,
          title: "Build",
          progress: null,
          evidence: "Needs login",
        },
      ],
    };
    expect(finishWorkGoals(start(), blocked).reason).toBe("blocked");
    const more = finishWorkGoals(start(), {
      ...blocked,
      tasks: [...blocked.tasks, { id: "unit", title: "Tests", state: "queued", progress: null }],
    });
    expect(more.state).toBe("ready");
    expect(more.items[1]?.origin).toBe("agent");
  });
  it("respects slash commands, pause, mode change, and strips credentials from titles", () => {
    expect(start("/goal off")).toBeUndefined();
    const board = start("Test api_key=SECRET and token: value");
    expect(board.items[0]?.title).not.toMatch(/SECRET|value/);
    expect(
      startWorkGoals(board, { mode: "persistent", source: "user", runId: first, text: "Стоп!" })
        ?.state,
    ).toBe("paused");
    expect(
      startWorkGoals(board, {
        mode: undefined,
        source: "automatic",
        runId: first,
        text: "Continue",
      })?.state,
    ).toBe("paused");
    expect(
      startWorkGoals(board, { mode: "persistent", source: "user", runId: first, text: "Продолжай" })
        ?.items,
    ).toHaveLength(1);
  });
});

describe("live panels", () => {
  const fence = "\x60\x60\x60";
  const block = (data: unknown) =>
    fence + "mt-panel\n" + JSON.stringify(data) + "\n" + fence + "\n";
  it("keeps last complete snapshot per id and ignores examples and partial output", () => {
    const text = block(panel(1)) + block(panel(2)) + block(panel(3)).slice(0, -4);
    expect(livePanelsInMessage(text).map((p) => p.revision)).toEqual([2]);
    expect(
      livePanelsInMessage(fence + "\x60markdown\n" + block(panel(1)) + fence + "\x60"),
    ).toEqual([]);
    expect(livePanelsInMessage("> " + block(panel(1)))).toEqual([]);
  });
  it("rejects duplicated ids, malformed or oversized input and clamps estimated progress", () => {
    expect(parseLivePanel("[]")).toBeNull();
    expect(parseLivePanel(" ".repeat(MAX_PANEL_LENGTH) + JSON.stringify(panel(2)))).toBeNull();
    expect(
      parseLivePanel(
        JSON.stringify({ ...panel(1), tasks: [...panel(1).tasks, ...panel(1).tasks] }),
      ),
    ).toBeNull();
    expect(workProgress([])).toBeNull();
    expect(
      workProgress([...panel(1).tasks, { id: "s", title: "s", state: "working", progress: 31 }]),
    ).toBe(65.5);
  });
});

it("isolates a fresh context and invalidates reports and edits addressed to the old list", () => {
  const previous = start("Private");
  for (const mode of ["persistent", undefined] as const) {
    const next = startWorkGoals(previous, {
      runId: RunId.make("fresh"),
      mode,
      source: "fresh",
      text: "First task here",
    })!;
    expect(next.revision).toBeGreaterThan(previous.revision);
    expect(next.items.map((item) => item.title)).toEqual(mode ? ["First task here"] : []);
    expect(next.continuations).toBe(0);
    expect(workGoalInstructions(next, RunId.make("fresh"))).not.toContain("Private");
    expect(
      editWorkGoals(next, { revision: previous.revision, change: { type: "pause" } }),
    ).toBeNull();
    expect(decodeGoals(next)).toEqual(next);
  }
});
