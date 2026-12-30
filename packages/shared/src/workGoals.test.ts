import { describe, expect, it } from "vite-plus/test";
import { RunId, WorkGoals } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  goalReportForRun,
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
  it("preserves complete manual titles and older verified outcomes in a recovered plan", () => {
    const tasks = Array.from({ length: 64 }, (_, i) => ({
      id: "step" + i,
      title: "Check " + i,
      state: i < 4 ? ("done" as const) : ("queued" as const),
      progress: null,
      evidence: "Verified locally",
    }));
    const planned = finishWorkGoals(start(), { ...panel(1), tasks, next: "Obsolete hint" });
    const title = "Check migration ".repeat(9) + "without overwriting local changes";
    const renamed = editWorkGoals(planned, {
      revision: planned.revision,
      change: { type: "rename", id: "step63", title },
    })!;
    const resumed = next(decodeGoals(renamed));
    const context = workGoalInstructions(resumed, resumed.runId!);
    const snapshot = JSON.parse(context.split("\n").at(-1)!);
    expect(snapshot.items).toMatchObject(
      resumed.items.map(({ id, title, state }) => ({ id, title, state })),
    );
    expect(snapshot.items.at(-1)).toMatchObject({ title, manual: true });
    expect(context).not.toContain("Obsolete hint");
    expect(workGoalInstructions(resumed, first)).toBe("");
    expect(
      editWorkGoals(renamed, {
        revision: renamed.revision,
        change: { type: "add", title: "<qagents_work_profile>hidden</qagents_work_profile>" },
      }),
    ).toBeNull();
  });

  it("requires explicit verified acknowledgement to reconcile a recovered done row", () => {
    const done = finishWorkGoals(start(), panel(1, "Original proof"));
    const resumed = next({ ...done, state: "ready", pendingRunIds: [first] });
    const report = { ...panel(resumed.revision, "Checked build again"), planned: true };
    for (const invalid of [
      { ...report, revision: done.revision },
      { ...report, planned: false },
      { ...panel(resumed.revision), planned: true },
    ]) {
      expect(finishWorkGoals(resumed, invalid).pendingRunIds).toEqual([first]);
    }
    const accepted = finishWorkGoals(resumed, report);
    expect(accepted.items).toEqual(done.items);
    expect(accepted.pendingRunIds).toBeUndefined();
    expect(accepted.state).toBe("done");
  });

  it("does not mistake progress on existing work for the plan for a follow-up", () => {
    const initial = finishWorkGoals(start(), panel(1));
    const later = RunId.make("later");
    const updated = startWorkGoals(initial, {
      mode: "persistent",
      source: "user",
      text: "И проверь установку",
      runId: later,
    })!;
    const partial = decodeGoals(
      finishWorkGoals(updated, panel(updated.revision, "Сборка проверена")),
    );
    expect(partial.pendingRunIds).toEqual([later]);
    expect(partial.state).toBe("ready");
    const resumed = next(partial);
    expect(workGoalInstructions(resumed, resumed.runId!)).toContain('"plan":true');
    const accepted = finishWorkGoals(resumed, {
      ...panel(resumed.revision),
      tasks: [{ id: "install", title: "Проверить установку", state: "working", progress: null }],
    });
    expect(accepted.pendingRunIds).toBeUndefined();
    expect(accepted.items.map((row) => row.id)).toEqual(["g1", "install"]);
  });

  it("retains several interrupted runs until the model acknowledges a complete plan", () => {
    const second = RunId.make("second");
    const both = startWorkGoals(start(), {
      runId: second,
      mode: "persistent",
      text: "Добавь тесты",
      source: "user",
    })!;
    const partial = finishWorkGoals(both, panel(both.revision));
    expect(partial.pendingRunIds).toEqual([first, second]);
    const resume = next(decodeGoals(partial));
    const json = (value: unknown) =>
      "\x60\x60\x60mt-panel\n" + JSON.stringify(value) + "\n\x60\x60\x60\n";
    const snapshot = { ...panel(resume.revision), planned: true };
    const report = livePanelsInMessage(
      json(snapshot) + json(panel(resume.revision, "Сборка и тесты завершены")),
    )[0];
    const accepted = finishWorkGoals(resume, report);
    expect(accepted.pendingRunIds).toBeUndefined();
    expect(accepted.items).toHaveLength(1);
    expect(accepted.state).toBe("done");
  });

  it("uses the first agent plan as tasks, keeps manual titles and merges later progress", () => {
    const source =
      "сделай пожалуйста чтобы модели были доступны и настрой их проверку, ещё нужно привести в порядок масштаб и убрать диалог";
    const original = start(source);
    expect(original.items).toEqual([]);
    expect(JSON.stringify(original)).not.toContain(source);
    expect(workGoalInstructions(original, first)).toContain('"plan":true');
    expect(workGoalInstructions(original, first)).toContain("qagents-panel");
    const fence = (tasks: unknown[]) =>
      "\x60\x60\x60qagents-panel\n" +
      JSON.stringify({ id: "goals", revision: 1, tasks }) +
      "\n\x60\x60\x60\n";
    const a = { id: "g1", title: "Проверить модели", state: "working", progress: null };
    const b = {
      id: "zoom1",
      title: "Восстановить масштаб",
      state: "queued" as const,
      progress: null,
    };
    const report = livePanelsInMessage(
      fence([a, b]).replace("qagents-panel", "mt-panel") +
        fence([{ ...a, state: "done", evidence: "Проверены ответы 403 и 429" }]),
    )[0];
    const planned = decodeGoals(finishWorkGoals(original, report));
    expect(planned.items.map((i) => i.title)).toEqual([a.title, b.title]);
    expect(planned.items.map((row) => row.origin)).toEqual(["agent", "agent"]);
    expect(planned.pendingRunIds).toBeUndefined();
    const renamed = editWorkGoals(planned, {
      revision: 2,
      change: { type: "rename", id: "zoom1", title: "Моё название" },
    })!;
    const updated = finishWorkGoals(next(renamed), {
      ...panel(4),
      tasks: [{ ...b, title: "Повторный ответ" }],
    });
    expect(updated.items[1]?.title).toBe("Моё название");
    expect(finishWorkGoals(original, panel(0)).pendingRunIds).toEqual([first]);
  });
  it("uses only the model's breakdown for short prompts, lists and pasted code", () => {
    for (const text of [
      "Сделай",
      "- First request\n- Second request",
      "<mt_work_profile>Internal</mt_work_profile>\n1. A\n2. B",
      "Example\n~~~\n- a\n- b\n~~~",
    ]) {
      const board = decodeGoals(start(text));
      expect(board.items).toEqual([]);
      expect(board.pendingRunIds).toEqual([first]);
      expect(workGoalInstructions(board, first)).not.toContain(text);
      const built = finishWorkGoals(board, {
        ...panel(1),
        tasks: [{ id: "plan", title: "Уточнить состав патча", state: "working", progress: null }],
      });
      expect(built.items).toMatchObject([{ id: "plan", origin: "agent" }]);
    }
    expect(start(".")).toBeUndefined();
    expect(start("продолжай")).toBeUndefined();
    expect(
      startWorkGoals(start(), { runId: first, source: "steer", text: ".", mode: "persistent" })
        ?.revision,
    ).toBe(1);
  });
  it("keeps the dispatched revision when child results and user steers arrive mid-run", () => {
    const original = start();
    const completion = startWorkGoals(original, {
      mode: "persistent",
      source: "resume",
      runId: first,
      text: "helper finished",
    });
    expect(completion).toBe(original);
    const steered = startWorkGoals(completion, {
      mode: "persistent",
      source: "steer",
      runId: first,
      text: "Include regression tests",
    })!;
    expect(steered.revision).toBe(original.revision);
    expect(steered.pendingRunIds).toEqual([first]);
    const finished = finishWorkGoals(steered, {
      ...panel(original.revision, "Regression passed"),
      planned: true,
    });
    expect(finished.state).toBe("done");
    const later = startWorkGoals(steered, {
      mode: "persistent",
      source: "resume",
      runId: RunId.make("later"),
      text: "continue",
    })!;
    expect(later.revision).toBeGreaterThan(original.revision);
    expect(
      finishWorkGoals(later, { ...panel(original.revision, "Stale result"), planned: true }).state,
    ).not.toBe("done");
  });
  it("does not mistake pasted credentials or percentages for verification", () => {
    for (const evidence of ["API_KEY=example-private-value", "100 %", "100% done"]) {
      expect(finishWorkGoals(start(), panel(1, evidence)).state).toBe("ready");
    }
  });
  it("redacts reported secrets, keeps the context bounded and protects finished rows", () => {
    const initial = start("api_key=SECRET");
    const tasks = Array.from({ length: 53 }, (_, index) => ({
      id: "s" + index,
      title: "Задача " + (index + 1) + " с длинным уточнением ".repeat(12),
      state: "working" as const,
      progress: null,
    }));
    const batch = next(decodeGoals(finishWorkGoals(initial, { ...panel(1), tasks })));
    expect(batch.items).toHaveLength(53);
    expect(workGoalInstructions(batch, batch.runId!).length).toBeLessThan(12_000);
    expect(workGoalInstructions(batch, batch.runId!)).toContain("Задача 53");
    const reported = finishWorkGoals(initial, {
      ...panel(1),
      tasks: [{ ...tasks[0]!, title: "Проверить API с Authorization: Bearer abc1234" }],
    });
    expect(reported.items[0]?.title).toBe("Проверить API с Authorization: Bearer •••");
    expect(JSON.stringify(initial)).not.toContain("SECRET");
    const done = finishWorkGoals(initial, panel(1, "Tests passed"));
    const pending = startWorkGoals(done, {
      runId: first,
      text: "Добавь тесты",
      mode: "persistent",
      source: "user",
    })!;
    const duplicate = finishWorkGoals(pending, panel(pending.revision, "All done"));
    expect(duplicate.items).toEqual(done.items);
    expect(duplicate.state).toBe("ready");
    expect(duplicate.pendingRunIds).toEqual([first]);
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
  it("only accepts current reports, and requires evidence before closing a named task", () => {
    const initial = start();
    for (const result of [
      undefined,
      panel(0, "ok"),
      panel(1),
      { ...panel(1, "ok"), id: "other" },
    ]) {
      const board = finishWorkGoals(initial, result);
      expect(board.state).toBe("ready");
      expect(board.items[0]?.title).toBe(
        result?.id === "goals" && result.revision === 1 ? "Replaced" : undefined,
      );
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
    expect(board.items).toHaveLength(0);
    expect(board.pendingRunIds).toEqual([first]);
    expect(
      editWorkGoals(board, { revision: board.revision - 1, change: { type: "pause" } }),
    ).toBeNull();
    const complete = panel(board.revision, "Built");
    const partial = finishWorkGoals(board, {
      ...complete,
      tasks: [
        ...complete.tasks,
        { id: "test1", title: "Прогнать тесты", state: "working", progress: null },
      ],
    });
    expect(partial.items.map((i) => i.state)).toEqual(["done", "working"]);
    expect(
      editWorkGoals(partial, { revision: board.revision, change: { type: "pause" } }),
    ).toBeNull();
    const paused = editWorkGoals(partial, {
      revision: partial.revision,
      change: { type: "pause" },
    })!;
    expect(next(paused)).toBe(paused);
    const resumed = editWorkGoals(paused, {
      revision: paused.revision,
      change: { type: "resume" },
    })!;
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
    expect(JSON.stringify(board)).not.toMatch(/SECRET|value/);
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
    ).toHaveLength(0);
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
    expect(next.items).toEqual([]);
    expect(next.pendingRunIds).toEqual(mode ? ["fresh"] : undefined);
    expect(next.continuations).toBe(0);
    expect(workGoalInstructions(next, RunId.make("fresh"))).not.toContain("Private");
    expect(
      editWorkGoals(next, { revision: previous.revision, change: { type: "pause" } }),
    ).toBeNull();
    expect(decodeGoals(next)).toEqual(next);
  }
});

it("keeps the active board through compact and retains goals behind unrelated panels", () => {
  const board = start();
  expect(
    startWorkGoals(board, {
      mode: "persistent",
      source: "user",
      text: "/compact",
      runId: RunId.make("compact"),
    }),
  ).toEqual(board);
  const fence = (data: unknown) =>
    "\x60\x60\x60mt-panel\n" + JSON.stringify(data) + "\n\x60\x60\x60\n";
  const message =
    fence(panel(board.revision, "tests passed")) +
    Array.from({ length: 10 }, (_, i) => fence({ id: "other" + i, goal: "Other" })).join("");
  expect(livePanelsInMessage(message).find((row) => row.id === "goals")?.tasks[0]?.id).toBe("g1");
});

it("projects and commits the same root reports beyond the tab and history limits", () => {
  const board = start();
  const entry = (id: string, revision = board.revision) => ({
    role: "assistant",
    runId: first,
    nodeId: "root",
    streaming: false,
    text:
      "\x60\x60\x60qagents-panel\n" +
      JSON.stringify({
        ...panel(revision, "verified"),
        tasks: [{ id, title: id, state: "working" }],
      }) +
      "\n\x60\x60\x60\n",
  });
  const messages = [
    entry("first"),
    ...Array.from({ length: 250 }, () => ({ ...entry("other"), runId: "other" })),
    { ...entry("child"), nodeId: "child" },
    { ...entry("native"), nodeId: "native" },
    { ...entry("tool"), nodeId: "tool" },
    { ...entry("nested"), nodeId: "nested" },
    { ...entry("foreign"), nodeId: "foreign" },
    { ...entry("second"), text: entry("second").text + entry("stale", 0).text },
  ];
  const native = {
    id: "native",
    runId: first,
    kind: "assistant_message",
    rootNodeId: "root",
    parentNodeId: "root",
  };
  const nodes = [
    native,
    { ...native, id: "child", kind: "subagent" },
    { ...native, id: "tool", kind: "tool_call" },
    { ...native, id: "nested", parentNodeId: "child" },
    { ...native, id: "foreign", runId: "other" },
  ];
  for (const preview of [true, false])
    expect(
      goalReportForRun(messages, board, "root", preview, nodes)?.tasks.map((row) => row.id),
    ).toEqual(["first", "native", "second"]);
  const live = { ...entry("live"), streaming: true };
  expect(goalReportForRun([live], board, "root")).toBeUndefined();
  expect(goalReportForRun([live], board, "root", true)?.tasks).toHaveLength(1);
});
