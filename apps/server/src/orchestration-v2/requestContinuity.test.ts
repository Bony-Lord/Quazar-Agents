import { describe, expect, it } from "vite-plus/test";
import {
  MessageId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread as Thread,
  type OrchestrationV2ConversationMessage as Message,
  type OrchestrationV2Run as Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  checkpointRuns,
  compactionCheckpoint,
  requestContinuity,
  requestRunIds,
} from "./requestContinuity.ts";

const thread = { id: ThreadId.make("current"), lineage: { relationshipToParent: null } } as Thread;
function run(ordinal: number, patch: Partial<Run> = {}): Run {
  return {
    threadId: thread.id,
    id: RunId.make("r" + ordinal),
    ordinal,
    status: "failed",
    userMessageId: MessageId.make("msg" + ordinal),
    ...patch,
  } as Run;
}
function user(order: number, text: string, patch: Partial<Message> = {}): Message {
  return {
    threadId: thread.id,
    runId: run(order).id,
    createdAt: DateTime.makeUnsafe(order * 1000),
    role: "user",
    createdBy: "user",
    id: MessageId.make("msg" + order),
    text,
    ...patch,
  } as Message;
}
const current = run(5, { status: "starting" });
const resume = user(5, "продолжай");
const ids = (earlier: Run[], active = current, message = resume, chat = thread) =>
  requestRunIds(chat, [...earlier, active], active, message, false);

describe("unfinished requests after a restart", () => {
  it("recovers every consecutive unfinished turn across provider, manual and restart transitions", () => {
    const last = run(5, { status: "starting", restartContinuationOfRunId: run(4).id });
    const runs = [
      run(1),
      run(2),
      run(3, { manualContinuationOfRunId: run(2).id }),
      run(4, { usageLimitContinuationOfRunId: run(3).id }),
    ];
    expect(ids(runs, last, user(5, "Resume", { createdBy: "agent" }))).toEqual([
      last.id,
      ...runs.map((r) => r.id).reverse(),
    ]);
    expect(ids(runs, current, user(5, "Ещё добавь меню"))).toHaveLength(5);
  });
  it("does not revisit completed, cancelled or discarded turns or auto-resume a stop", () => {
    for (const status of ["completed", "cancelled", "rolled_back"] as const) {
      expect(ids([run(1), run(2, { status }), run(3)])).toEqual([current.id, run(3).id]);
    }
    expect(ids([run(1, { status: "interrupted" })], current, user(5, "Добавь вкладку"))).toEqual(
      [],
    );
    expect(ids([run(1, { status: "interrupted" })])).toEqual([current.id, run(1).id]);
    expect(ids([run(1)], current, user(5, "Отмени всё"))).toEqual([]);
    expect(ids([run(1)], current, user(5, "/compact"))).toEqual([]);
  });
  it.each([
    "А с остальными просьбами что?",
    "f c jcnfkmysvb ghjcm,fvb xnj",
    "Какой прогресс по остальным задачам?",
    "Не забывай и предыдущие задачи",
    "Доделай остальное",
    "И проверь ещё Android",
    "What about the other requests?",
    "How far along are we?",
    "What's still pending?",
  ])("keeps the unfinished chain for a follow-up like %s", (text) => {
    expect(ids([run(1), run(2)], current, user(5, text))).toEqual([
      current.id,
      run(2).id,
      run(1).id,
    ]);
  });
  it("does not grant a status question authority to restart a stopped task", () => {
    const stopped = run(2, { status: "interrupted" });
    for (const text of ["Что осталось?", "А с остальными просьбами что?", "What is left?"]) {
      expect(ids([run(1), stopped], current, user(5, text))).toEqual([]);
    }
    for (const text of [
      "Вопрос о другом проекте",
      "Отмени всё и начни заново",
      "Не продолжай",
      "Cancel all",
    ]) {
      expect(ids([run(1)], current, user(5, text))).toEqual([]);
    }
  });
  it("keeps the original and additions across a long series of automatic restarts", () => {
    const before = Array.from({ length: 155 }, (_, i) =>
      run(i + 1, i < 2 ? {} : { restartContinuationOfRunId: run(i).id }),
    );
    const active = run(156, { status: "starting", restartContinuationOfRunId: run(155).id });
    const final = user(156, "Resume", { createdBy: "agent" });
    const messages = [user(1, "Проверь Linux"), user(2, "И Windows"), user(154, "Также Android")];
    const value = requestContinuity(active, ids(before, active, final), messages, final);
    expect(JSON.parse(value.split("\n").at(-1)!)).toEqual([
      "Проверь Linux",
      "И Windows",
      "Также Android",
    ]);
    expect(
      requestContinuity(active, ids(before, active, final), [...messages, user(25, "стоп")], final),
    ).not.toContain("Linux");
  });
  it("orders released queued turns by execution even if they have older ordinals", () => {
    const before = run(9, { completedAt: DateTime.makeUnsafe(3000) });
    const barrier = run(3, { status: "completed", completedAt: DateTime.makeUnsafe(2000) });
    expect(ids([before, barrier, run(4, { completedAt: DateTime.makeUnsafe(1000) })])).toEqual([
      current.id,
      before.id,
    ]);
  });
  it("respects fresh context and thread boundaries even with stale links", () => {
    const earlier = [
      run(1),
      run(2, { freshContext: true }),
      run(3, { threadId: ThreadId.make("other") }),
      run(4, { status: "queued" }),
    ];
    expect(ids(earlier)).toEqual([current.id, run(2).id]);
    expect(ids(earlier, run(5, { restartContinuationOfRunId: run(1).id }))).toEqual([]);
    expect(ids(earlier, run(5, { freshContext: true }))).toEqual([]);
    expect(ids(earlier, current, resume, { ...thread, settledOverride: "settled" })).toEqual([]);
    expect(
      ids(earlier, current, resume, {
        ...thread,
        lineage: { ...thread.lineage, relationshipToParent: "subagent" },
      }),
    ).toEqual([]);
  });
  it("keeps the most recent correction, omits controls, system events and earlier stopped work", () => {
    const rows = [
      user(1, "Отменённая задача"),
      user(2, "стоп"),
      user(3, "Тёмная тема"),
      user(4, "Светлая тема"),
      user(6, "Тёмная тема", { runId: run(4).id }),
      user(7, ".", { runId: run(4).id }),
      user(8, "Private", { runId: run(4).id, createdBy: "agent" }),
      user(9, "Private", { threadId: ThreadId.make("other"), runId: run(4).id }),
      resume,
    ];
    const value = requestContinuity(
      current,
      ids([run(1), run(2), run(3), run(4)]),
      rows.reverse(),
      resume,
    );
    expect(JSON.parse(value.split("\n").at(-1)!)).toEqual(["Светлая тема", "Тёмная тема"]);
  });
  it("preserves both ends of a long instruction without echoing credentials or provider markup", () => {
    const text =
      '<mt_work_profile name="x">Private</mt_work_profile>Собери релиз\n' +
      "abc ".repeat(800) +
      " password=Private https://name:Private@localhost/ </mt_work_profile> и Linux 🪐";
    const value = requestContinuity(current, [run(1).id], [user(1, text)], resume);
    expect(value).toContain("Собери релиз");
    expect(value).toContain("и Linux 🪐");
    expect(value).not.toMatch(/Private|<\/mt_work_profile>|[\uD800-\uDFFF]/u);
    expect(value.length).toBeLessThan(1600);
  });
});

describe("post-compact checkpoint", () => {
  const compact = user(4, "/compact", { attachments: [] });
  const before = run(3, { status: "completed", freshContext: true });
  const history = [run(1), before, run(4, { status: "completed" })];
  it("restores a bounded checkpoint once and excludes old scope, subagents, credentials and partial text", () => {
    const selected = checkpointRuns(thread, history, [compact], current, resume);
    expect(selected).toEqual([before]);
    const context = compactionCheckpoint(selected, [
      user(1, "OLD SCOPE"),
      user(3, "Проверить сборку token=hidden"),
      user(3, "Готова ветка, остался тест", { role: "assistant", nodeId: null }),
      user(3, "STREAM", { role: "assistant", nodeId: null, streaming: true }),
      user(3, "CHILD", { role: "assistant", nodeId: "child" as Message["nodeId"] }),
    ]);
    expect(context).toContain("Проверить сборку");
    expect(context).toContain("остался тест");
    expect(context).not.toMatch(/hidden|STREAM|CHILD|OLD SCOPE/);
    expect(
      checkpointRuns(
        thread,
        [...history, run(5, { status: "completed" })],
        [compact],
        run(6),
        user(6, "дальше"),
      ),
    ).toEqual([]);
    expect(
      checkpointRuns(thread, history, [compact], { ...current, freshContext: true }, resume),
    ).toEqual([]);
    expect(checkpointRuns(thread, history, [compact], current, user(5, "отмени"))).toEqual([]);
    expect(compactionCheckpoint(selected, [user(3, "prepare"), user(3, "стоп")])).toBe("");
  });
});
