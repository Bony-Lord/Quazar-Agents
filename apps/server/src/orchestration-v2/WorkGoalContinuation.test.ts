import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Acceptance tests never call a live provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layer = Layer.merge(
  ProjectionStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "qagents-goals" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: SqlitePersistence.layerMemory,
      runEffectWorker: false,
      agentWorkModes: ["persistent"],
    },
  ),
);

const create = Effect.fn("test.create")(function* (threadId: ThreadId) {
  const orchestrator = yield* OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    threadId,
    commandId: CommandId.make("create:" + threadId),
    projectId: ProjectId.make("project:mt"),
    title: "Release",
    modelSelection: { instanceId, model: "gpt-5.1-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("start:" + threadId),
    threadId,
    messageId: MessageId.make("message:" + threadId),
    text: "Собери и проверь",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  });
  const projection = yield* orchestrator.getThreadProjection(threadId);
  assert.equal(projection.thread.workGoals?.runId, projection.runs[0]?.id);
  assert.equal(projection.thread.workGoals?.state, "tracking");
  assert.deepEqual(projection.thread.workGoals?.items, []);
  assert.deepEqual(projection.thread.workGoals?.pendingRunIds, [projection.runs[0]!.id]);
  return orchestrator;
});

const complete = Effect.fn("test.complete")(function* (
  threadId: ThreadId,
  state: "done" | "working" | "none",
  recovery = false,
  terminal: "completed" | "failed" = "completed",
) {
  const sink = yield* EventSinkV2;
  const orchestrator = yield* OrchestratorV2;
  const projection = yield* orchestrator.getThreadProjection(threadId);
  const run = projection.runs.findLast((item) => item.status !== "queued")!;
  const goals = projection.thread.workGoals!;
  const now = yield* DateTime.now;
  const messageNode = NodeId.make("native-message:" + run.id);
  const text =
    state === "none"
      ? "I'm done."
      : "Report\n\x60\x60\x60mt-panel\n" +
        JSON.stringify({
          id: "goals",
          revision: goals.revision,
          tasks: [{ id: "g1", title: "Release", state, evidence: "Build verified", progress: 40 }],
        }) +
        "\n\x60\x60\x60";
  const events: OrchestrationV2DomainEvent[] = [
    {
      id: EventId.make("answer:" + run.id),
      type: "message.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: {
        id: MessageId.make("answer:" + run.id),
        threadId,
        runId: run.id,
        nodeId: recovery ? messageNode : run.rootNodeId,
        role: "assistant",
        createdBy: "agent",
        creationSource: "provider",
        attachments: [],
        text,
        streaming: false,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      id: EventId.make("end:" + run.id),
      type: "run.updated",
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: { ...run, status: terminal, startedAt: now, completedAt: now },
    },
  ];
  if (recovery) {
    events.unshift({
      id: EventId.make("message-node:" + run.id),
      type: "node.updated",
      nodeId: messageNode,
      threadId,
      runId: run.id,
      occurredAt: now,
      payload: {
        ...projection.nodes.find((node) => node.id === run.rootNodeId)!,
        id: messageNode,
        parentNodeId: run.rootNodeId,
        kind: "assistant_message",
        status: "completed",
        countsForRun: false,
        completedAt: now,
      },
    });
    // Simulate a process stopping after a committed terminal but before the subscriber ran.
    const store = yield* ProjectionStore.ProjectionStoreV2;
    for (const event of events) yield* store.apply(event);
    yield* orchestrator.resumeQueuedRuns;
    yield* orchestrator.resumeQueuedRuns;
  } else {
    yield* sink.writeWithEffects({ events, effects: [] });
    yield* TestClock.adjust("1 second");
  }
  return yield* orchestrator.getThreadProjection(threadId);
});

it.effect.each([false, true])(
  "continues an unfinished run exactly once and closes verified work, recovery=%s",
  (recovery) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("goals:" + recovery);
      yield* create(threadId);
      const continued = yield* complete(threadId, "working", recovery);
      assert.lengthOf(continued.runs, 2);
      assert.equal(continued.thread.workGoals?.continuations, 1);
      assert.equal(continued.thread.workGoals?.items[0]?.progress, 40);
      assert.equal(continued.thread.workGoals?.runId, continued.runs[1]?.id);
      assert.equal(continued.messages.at(-1)?.createdBy, "agent");
      const final = yield* complete(threadId, "done");
      assert.equal(final.thread.workGoals?.state, "done");
      assert.lengthOf(final.runs, 2);
    }).pipe(Effect.provide(layer)),
);

it.effect("pausing beats a late answer, an explicit resume reopens it once", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("goals:pause");
    const orchestrator = yield* create(threadId);
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      threadId,
      commandId: CommandId.make("pause"),
      workGoalAction: { revision: 1, change: { type: "pause" } },
    });
    const held = yield* complete(threadId, "none");
    assert.lengthOf(held.runs, 1);
    assert.equal(held.thread.workGoals?.state, "paused");
    const request = {
      type: "thread.metadata.update",
      threadId,
      commandId: CommandId.make("resume"),
      workGoalAction: { revision: 2, change: { type: "resume" } },
    } as const;
    yield* orchestrator.dispatch(request);
    yield* orchestrator.dispatch(request);
    yield* TestClock.adjust("1 second");
    const resumed = yield* orchestrator.getThreadProjection(threadId);
    assert.lengthOf(resumed.runs, 2);
    assert.equal(resumed.thread.workGoals?.state, "tracking");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "lets a queued request run first, keeping the previous goal without an extra continuation",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("goals:queued");
      const orchestrator = yield* create(threadId);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("followup"),
        threadId,
        messageId: MessageId.make("later"),
        text: "Сверь хеши",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "queue_after_active" },
      });
      const after = yield* complete(threadId, "working");
      assert.lengthOf(after.runs, 2);
      assert.deepEqual(
        after.thread.workGoals?.items.map((item) => item.title),
        ["Release"],
      );
      assert.deepEqual(after.thread.workGoals?.pendingRunIds, [after.runs[1]!.id]);
      assert.equal(after.thread.workGoals?.runId, after.runs[1]?.id);
      assert.equal(after.thread.workGoals?.continuations, 0);
      assert.equal(after.thread.workGoals?.items[0]?.progress, 40);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "keeps unplanned runs recoverable after three empty reports without inventing goals",
  () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("goals:stall");
      yield* create(threadId);
      yield* complete(threadId, "none");
      yield* complete(threadId, "none");
      const held = yield* complete(threadId, "none");
      assert.lengthOf(held.runs, 3);
      assert.equal(held.thread.workGoals?.reason, "stalled");
      assert.deepEqual(held.thread.workGoals?.items, []);
      assert.deepEqual(held.thread.workGoals?.pendingRunIds, [held.runs[0]!.id]);
    }).pipe(Effect.provide(layer)),
);

it.effect.each([false, true])(
  "retains reported milestones and pending requests on failure, recovery=%s",
  (recovery) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("goals:partial-failure:" + recovery);
      yield* create(threadId);
      const result = yield* complete(threadId, "working", recovery, "failed");
      assert.equal(result.thread.workGoals?.state, "blocked");
      assert.equal(result.thread.workGoals?.revision, 2);
      assert.equal(result.thread.workGoals?.items[0]?.progress, 40);
      assert.deepEqual(result.thread.workGoals?.pendingRunIds, [result.runs[0]!.id]);
      assert.lengthOf(result.runs, 1);
    }).pipe(Effect.provide(layer)),
);
