import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

it.effect.each(["gpt-test", "qagents-auto", "auto"])(
  "continues %s once on another saved login after quota exhaustion",
  (model) =>
    Effect.gen(function* () {
      const now = Date.parse("2026-11-16T12:00:00Z");
      yield* TestClock.setTime(now);
      const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
      const driver = ProviderDriverKind.make("codex");
      const a = ProviderInstanceId.make("account-a"),
        b = ProviderInstanceId.make("account-b");
      const candidate = {
        ...failedThread(1000, -HOUR_MS),
        id: ThreadId.make("switch-thread"),
        recoveryOriginRunId: RunId.make("run:original"),
        failedModel: "gpt-test",
        workGoals: {
          state: "blocked" as const,
          reason: "limit" as const,
          mode: "persistent" as const,
          runId: RunId.make("run:limited"),
        },
      };
      const shell = {
        ...candidate,
        title: "Translate hello",
        projectId: ProjectId.make("project"),
        modelSelection: { instanceId: a, model, options: {} },
      };
      const provider = (instanceId: ProviderInstanceId, usedPercent: number): ServerProvider => ({
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        version: null,
        checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
        auth: { status: "authenticated", email: `${instanceId}@example.com` },
        models: (model === "qagents-auto" ? ["gpt-test-mini", "gpt-6.1-sol"] : ["gpt-test"]).map(
          (slug) => ({ slug, name: slug, isCustom: false, capabilities: null }),
        ),
        skills: [],
        slashCommands: [],
        usageLimits: {
          checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
          windows: [
            {
              id: "session",
              label: "5 hours",
              kind: "session",
              usedPercent,
              resetsAt: DateTime.formatIso(DateTime.makeUnsafe(now + HOUR_MS)),
            },
          ],
        },
      });
      const runtime = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getLimitRecoveryCandidates: () =>
                Effect.succeed([
                  {
                    ...candidate,
                    id: ThreadId.make("paused"),
                    workGoals: { ...candidate.workGoals, state: "paused", reason: "stop" },
                  },
                  ...(model === "qagents-auto"
                    ? [{ ...failedThread(1000, -HOUR_MS), id: ThreadId.make("before-mode") }]
                    : []),
                  {
                    ...candidate,
                    id: ThreadId.make("restored-exhausted-chain"),
                    attemptedInstanceIds: [a, b],
                  },
                  candidate,
                ]),
              getThreadShell: (id) => Effect.succeed({ ...shell, id } as never),
              getRunMessage: (_, id) =>
                Effect.succeed(
                  id === "run:original"
                    ? ({ text: "Describe the image", attachments: [{ type: "image" }] } as never)
                    : undefined,
                ),
              getLimitRecoveryWakeAt: () => Effect.succeed(null),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                Queue.offer(dispatched, command).pipe(Effect.as(undefined as never)),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([provider(a, 100), provider(b, 10)]),
              streamChanges: Stream.never,
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                ...DEFAULT_SERVER_SETTINGS,
                autoSwitchLimitedAccounts: model !== "qagents-auto",
                ...(model === "qagents-auto"
                  ? {
                      projectSettingsOverrides: {
                        [candidate.projectId]: { agentWorkModes: ["persistent"] },
                      },
                    }
                  : {}),
                providerInstances: {
                  [a]: { driver, accountTier: "subscription" },
                  [b]: { driver, accountTier: "free" },
                },
              }),
              streamChanges: Stream.never,
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const command = yield* Queue.take(dispatched);
        assert.equal(command.type, "message.dispatch");
        if (command.type === "message.dispatch") {
          assert.equal(command.threadId, candidate.id);
          assert.equal(command.modelSelection?.instanceId, b);
          assert.equal(
            command.modelSelection?.model,
            model === "qagents-auto" ? "gpt-6.1-sol" : "gpt-test",
          );
          assert.equal(command.manualContinuationOfRunId, candidate.latestRunId);
          assert.isUndefined(command.usageLimitContinuationOfRunId);
          assert.notInclude(command.text, "sign in");
        }
        yield* TestClock.adjust("10 seconds");
        assert.equal(yield* Queue.size(dispatched), 0);
      }).pipe(Effect.provide(runtime));
    }),
);

it.effect.each([
  "stale",
  "still-stale",
  "exhausted-after-refresh",
  "manual-retry",
  "delayed-projection",
  "four-distinct-logins",
  "target-rejected",
  "dispatch-uncertain",
  "pause-during-refresh",
  "disabled-during-refresh",
  "account-removed-during-refresh",
  "new-run-during-refresh",
  "missing-measurement",
  "auto-stale",
  "auto-still-stale",
  "auto-exhausted-after-refresh",
  "auto-stale-budget",
  "stale-budget",
  "auto-reached-budget",
  "reached-budget",
] as const)("recovers a limited account without duplicate sends (%s)", (scenario) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(nowMs);
    const driver = ProviderDriverKind.make("codex");
    const a = ProviderInstanceId.make("limited");
    const b = ProviderInstanceId.make("alternate");
    const c = ProviderInstanceId.make("spare");
    const candidate = failedThread(1_000, -HOUR_MS);
    let runId = RunId.make("first");
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const refreshes: string[] = [];
    const sent: string[] = [];
    const interrupted = scenario.endsWith("-during-refresh");
    const automatic = scenario.startsWith("auto-");
    const stale =
      !scenario.endsWith("reached-budget") &&
      (automatic ||
        interrupted ||
        [
          "stale",
          "still-stale",
          "exhausted-after-refresh",
          "missing-measurement",
          "stale-budget",
        ].includes(scenario));
    const spareEnabled = ["delayed-projection", "target-rejected", "dispatch-uncertain"].includes(
      scenario,
    );
    const provider = (
      instanceId: ProviderInstanceId,
      usedPercent: number,
      old = false,
    ): ServerProvider => ({
      instanceId,
      driver,
      installed: true,
      enabled: true,
      status: "ready",
      version: null,
      checkedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
      auth: { status: "authenticated", type: "chatgpt", email: instanceId + "@example.com" },
      models: [{ slug: "gpt-test", name: "Test", isCustom: false, capabilities: null }],
      skills: [],
      slashCommands: [],
      usageLimits: {
        checkedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - (old ? 660_000 : 0))),
        windows: [
          {
            id: "session",
            kind: "session",
            label: "Session",
            usedPercent,
            resetsAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs + HOUR_MS)),
          },
        ],
      },
    });
    const snapshots = () =>
      [
        provider(a, 100),
        scenario === "missing-measurement" && !refreshes.length
          ? { ...provider(b, 10), usageLimits: undefined }
          : provider(
              b,
              scenario.endsWith("exhausted-after-refresh") && refreshes.length ? 100 : 10,
              stale && (refreshes.length === 0 || scenario.endsWith("still-stale")),
            ),
        provider(c, 40, stale),
      ].filter(
        (p) =>
          p.instanceId !== b ||
          scenario !== "account-removed-during-refresh" ||
          refreshes.length === 0,
      );
    const runtime = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Effect.succeed([
                {
                  ...candidate,
                  latestRunId: runId,
                  recoveryOriginRunId: runId,
                  attemptedInstanceIds:
                    scenario === "four-distinct-logins" ? [a, "d", "e", "f"] : [a],
                },
              ]),
            getThreadShell: () =>
              Effect.succeed({
                ...candidate,
                latestRunId: runId,
                title: "Test",
                ...(refreshes.length && scenario === "pause-during-refresh"
                  ? { snoozedUntil: DateTime.makeUnsafe(nowMs + HOUR_MS) }
                  : {}),
                ...(refreshes.length && scenario === "new-run-during-refresh"
                  ? { latestRunId: RunId.make("newer") }
                  : {}),
                modelSelection: { instanceId: a, model: automatic ? "qagents-auto" : "gpt-test" },
              } as never),
            getRunMessage: () => Effect.undefined,
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              Effect.gen(function* () {
                if (command.type === "message.dispatch") {
                  sent.push(
                    command.manualContinuationOfRunId + "/" + command.modelSelection?.instanceId,
                  );
                  if (
                    command.modelSelection?.instanceId === b &&
                    (scenario === "target-rejected" || scenario === "dispatch-uncertain")
                  ) {
                    return yield* new Orchestrator.OrchestratorDispatchError({
                      commandId: command.commandId,
                      commandType: command.type,
                      cause:
                        scenario === "target-rejected"
                          ? Orchestrator.RECOVERY_ACCOUNT_UNAVAILABLE
                          : "delivery unknown",
                    });
                  }
                }
                return undefined as never;
              }),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.fromQueue(events) }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.sync(snapshots),
            refreshInstance: (id) =>
              Effect.sync(() => {
                refreshes.push(id);
                return snapshots();
              }),
            streamChanges: Stream.never,
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.sync(() => ({
              ...DEFAULT_SERVER_SETTINGS,
              autoSwitchLimitedAccounts:
                scenario !== "disabled-during-refresh" || refreshes.length === 0,
              autoResumeLimitedThreads: false,
              snoozeLimitedThreads: false,
              providerInstances: {
                [a]: { driver, accountTier: "subscription" },
                [b]: {
                  driver,
                  accountTier: "free",
                  ...(scenario.endsWith("budget")
                    ? {
                        usagePolicy: {
                          sessionMaxUsedPercent: scenario.endsWith("reached-budget") ? 10 : 80,
                        },
                      }
                    : {}),
                },
                [c]: { driver, accountTier: spareEnabled ? "free" : "paid-api" },
              },
            })),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      yield* TestClock.adjust("10 seconds");
      if (scenario === "manual-retry") {
        runId = RunId.make("manual");
        yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
        yield* TestClock.adjust("10 seconds");
      }
      assert.deepEqual(refreshes, stale ? [b] : []);
      assert.deepEqual(
        sent,
        scenario === "manual-retry"
          ? ["first/alternate", "manual/alternate"]
          : scenario === "target-rejected"
            ? ["first/alternate", "first/spare"]
            : interrupted ||
                scenario.endsWith("still-stale") ||
                scenario.endsWith("exhausted-after-refresh") ||
                scenario.endsWith("reached-budget")
              ? []
              : ["first/alternate"],
      );
    }).pipe(Effect.provide(runtime));
  }),
);

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    projectId: ProjectId.make("project"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("respects a manual pause even with an automatic reset already scheduled", () => {
    const failed = failedThread(6 * HOUR_MS, HOUR_MS);
    const thread = {
      ...failed,
      workGoals: { mode: "persistent", state: "paused", reason: "stop", runId: failed.latestRunId },
    } as const;
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(
      limitRecoveryCommand(
        {
          ...thread,
          limitRecovery: {
            runId: failed.latestRunId!,
            resetAt: failed.usageLimitResetAt!,
            autoResume: true,
            snooze: false,
          },
        },
        true,
        nowMs,
      ),
    );
  });
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("arms a reset that is exactly 24 hours overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("does not arm a reset that is 24 hours and 1ms overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS + 1);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
  });
});
