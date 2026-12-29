import {
  CommandId,
  MessageId,
  isOrchestrationV2WorkActive,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type RunId,
  type ThreadId,
  type WorkGoals,
} from "@t3tools/contracts";
import { livePanelsInMessage, mergeGoalReports, type LivePanel } from "@t3tools/shared/livePanel";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { finishWorkGoals, hasUnfinishedGoals, pauseWorkGoals } from "@t3tools/shared/workGoals";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { isActiveRun } from "./CommandPolicy.ts";
import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";

type Send = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;

function goalContinuationMessage(threadId: ThreadId, board: WorkGoals): Send {
  const identity = "qagents-goals:" + threadId + ":" + board.revision;
  const russian = board.items.some((item) => /[а-яё]/i.test(item.title));
  return {
    type: "message.dispatch",
    commandId: CommandId.make(identity),
    messageId: MessageId.make(identity),
    threadId,
    createdBy: "agent",
    creationSource: "server",
    attachments: [],
    text: russian
      ? "Продолжи с последнего проверенного шага. Проверь оставшиеся цели и обнови реестр."
      : "Continue from the last verified step. Check outstanding goals and update the registry.",
    dispatchMode: { type: "start_immediately" },
  };
}

// Invoked with the existing per-thread dispatch lock. Persist the checkpoint BEFORE
// starting another turn. If the process dies between these writes, startup replays
// only the ready revision. The send and the new tracking revision commit together.
export function makeWorkGoalContinuation<E, F>(dependencies: {
  readonly store: Pick<ProjectionStoreV2Shape, "getThreadRecords" | "getThreadShell">;
  readonly enabled: (thread: OrchestrationV2AppThread) => Effect.Effect<boolean>;
  readonly write: (thread: OrchestrationV2AppThread, board: WorkGoals) => Effect.Effect<void, E>;
  readonly send: (command: Send) => Effect.Effect<unknown, F>;
}) {
  const { store, enabled, write, send } = dependencies;
  return Effect.fn("WorkGoals.reconcile")(function* (threadId: ThreadId, endedRunId?: RunId) {
    const { thread } = yield* store.getThreadRecords(threadId, []);
    const current = thread.workGoals;
    if (
      !current ||
      (current.state !== "tracking" && current.state !== "ready") ||
      (endedRunId && current.runId !== endedRunId) ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.lineage.relationshipToParent === "subagent"
    )
      return;
    const { runs, subagents, runtimeRequests } = yield* store.getThreadRecords(threadId, [
      "runs",
      "subagents",
      "runtimeRequests",
    ]);
    const latest = latestExecutedRun(runs);
    if (runs.some(isActiveRun)) return;
    let board = current;
    if (board.state === "tracking") {
      if (!latest || latest.id !== board.runId) return yield* write(thread, pauseWorkGoals(board));
      if (latest.status === "failed") {
        const { turnItems } = yield* store.getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: ["error"],
          turnItemRunIds: [latest.id],
        });
        const failure = latestRootProviderFailure(latest, turnItems);
        // UsageLimitRecoveryWorker owns account changes and resets.
        return yield* write(thread, {
          ...board,
          state: "blocked",
          revision: board.revision + 1,
          reason: failure?.class === "usage_limit" ? "limit" : "error",
        });
      }
      if (latest.status !== "completed") return yield* write(thread, pauseWorkGoals(board));
      const { messages } = yield* store.getThreadRecords(threadId, ["messages"], {
        messageRoles: ["assistant"],
        messageRunIds: [latest.id],
      });
      const report = messages
        .filter(
          (message) =>
            message.role === "assistant" &&
            message.runId === latest.id &&
            !message.streaming &&
            (message.nodeId === null || message.nodeId === latest.rootNodeId),
        )
        .flatMap((message) => livePanelsInMessage(message.text))
        .filter((panel) => panel.id === "goals" && panel.revision === current.revision)
        .reduce<LivePanel | undefined>(mergeGoalReports, undefined);
      board = finishWorkGoals(board, report);
      yield* write(thread, board);
    }
    if (board.state !== "ready" || !hasUnfinishedGoals(board)) return;
    if (
      runs.some((run) => run.status === "queued") ||
      subagents.some(
        (task) =>
          isOrchestrationV2WorkActive(task.status) ||
          task.completionDelivery?.state === "pending" ||
          task.completionDelivery?.state === "claimed",
      )
    )
      return;
    if (
      thread.interactionMode === "plan" ||
      thread.settledOverride === "settled" ||
      (thread.snoozedUntil != null &&
        DateTime.toEpochMillis(thread.snoozedUntil) >
          DateTime.toEpochMillis(yield* DateTime.now)) ||
      (board.mode !== "manual" && !(yield* enabled(thread)))
    ) {
      return yield* write(thread, pauseWorkGoals(board, "disabled"));
    }
    if (runtimeRequests.some((request) => request.status === "pending"))
      return yield* write(thread, pauseWorkGoals(board, "permission"));
    const shell = yield* store.getThreadShell(threadId);
    if (shell?.goal && shell.goal.status !== "complete")
      return yield* write(thread, pauseWorkGoals(board, "native"));
    yield* send(goalContinuationMessage(threadId, board)).pipe(
      Effect.catch((cause) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("Could not start goal continuation", {
            threadId,
            revision: board.revision,
            cause,
          });
          // A failed receipt can follow a committed send. Never overwrite newer state.
          const { thread: after } = yield* store.getThreadRecords(threadId, []);
          if (after.workGoals?.revision === board.revision && after.workGoals.state === "ready")
            yield* write(after, pauseWorkGoals(board, "error"));
        }),
      ),
    );
  });
}
