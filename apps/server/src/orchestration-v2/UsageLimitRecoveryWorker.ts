import { CommandId, MessageId, type OrchestrationV2Command } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { resolveAgentWorkModes } from "@t3tools/shared/agentWorkProfiles";
import { usageAccountIndex } from "@t3tools/shared/usageLimits";
import { holdsGoalRecovery } from "@t3tools/shared/workGoals";
import {
  MAX_QUOTA_RECOVERY_LOGINS,
  recoveryAccountPlan,
  recoveryModel,
} from "@t3tools/shared/providerAccountControl";
import { isSmartModel, smartModelPlan } from "@t3tools/shared/smartModelRouting";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    holdsGoalRecovery(thread.workGoals, thread.latestRunId) ||
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  // The projection owns the chain of failed logins. These guards cover only the gap
  // between dispatching a continuation and seeing its run in the read model.
  const switches = new Map<
    string,
    {
      runId: string;
      sent: boolean;
      rejected: Set<string>;
      refreshed: Set<string>;
    }
  >();
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      Effect.gen(function* () {
        if (
          event.type === "turn-item.updated" &&
          event.payload.type === "user_message" &&
          event.payload.createdBy === "user"
        )
          switches.delete(event.threadId);
        if (affectsLimitRecovery(event)) yield* due.invalidate;
      }),
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  if (Option.isSome(providerRegistry)) {
    yield* forkParked(
      Stream.runForEach(providerRegistry.value.streamChanges, () => due.invalidate),
    );
  }
  return Effect.fn("UsageLimitRecoveryWorker.sweep")(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const persistentByDefault = resolveAgentWorkModes(preferences).includes("persistent");
    const hasPersistentProject = Object.values(preferences.projectSettingsOverrides ?? {}).some(
      (override) => override.agentWorkModes?.includes("persistent"),
    );
    const persistenceEnabled = persistentByDefault || hasPersistentProject;
    const canSwitchAccounts = preferences.autoSwitchLimitedAccounts || persistenceEnabled;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads || preferences.autoSwitchLimitedAccounts,
      autoSwitchAccounts: canSwitchAccounts,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    // A provider probe may start a CLI. Keep probes bounded even for many failed threads.
    const refreshedThisSweep = new Set<string>();
    for (const thread of candidates) {
      if (holdsGoalRecovery(thread.workGoals, thread.latestRunId)) continue;
      const persistent =
        thread.workGoals?.mode === "persistent" &&
        thread.workGoals.runId === thread.latestRunId &&
        resolveAgentWorkModes(preferences, thread.projectId).includes("persistent");
      if (
        (preferences.autoSwitchLimitedAccounts || persistent) &&
        Option.isSome(providerRegistry)
      ) {
        const shell = yield* projections.getThreadShell(thread.id);
        if (
          shell?.status === "failed" &&
          (shell.lastErrorClass === "usage_limit" ||
            (isSmartModel(shell.modelSelection.model) &&
              (shell.lastErrorClass === "transport_error" ||
                shell.lastErrorClass === "provider_error"))) &&
          shell.latestRunId &&
          shell.latestRunId === thread.latestRunId &&
          shell.archivedAt === null &&
          shell.settledOverride !== "settled" &&
          (shell.snoozedUntil == null || DateTime.toEpochMillis(shell.snoozedUntil) <= nowMs) &&
          shell.pendingRuntimeRequest === null
        ) {
          let guard = switches.get(thread.id);
          if (guard?.runId !== shell.latestRunId) {
            if (switches.size >= 1000) switches.delete(switches.keys().next().value!);
            guard = {
              runId: shell.latestRunId,
              sent: false,
              rejected: new Set(),
              refreshed: new Set(),
            };
            switches.set(thread.id, guard);
          }
          if (guard.sent) continue;
          const providers = yield* providerRegistry.value.getProviders;
          const failedId = thread.attemptedInstanceIds?.[0] ?? shell.modelSelection.instanceId;
          const current = providers.find((provider) => provider.instanceId === failedId);
          const tried = new Set(thread.attemptedInstanceIds);
          tried.add(failedId);
          const excluded = new Set([...tried, ...guard.rejected]);
          if (shell.lastErrorClass === "usage_limit") {
            const accounts = usageAccountIndex(providers);
            for (const provider of providers) {
              if (tried.has(provider.instanceId)) {
                for (const id of accounts.ids(provider)) excluded.add(id);
              }
            }
          }
          const maxAttempts =
            shell.lastErrorClass === "usage_limit" ? MAX_QUOTA_RECOVERY_LOGINS : 4;
          const maySwitch = (thread.attemptedInstanceIds?.length ?? 1) < maxAttempts;
          const automatic = isSmartModel(shell.modelSelection.model);
          const model =
            current && recoveryModel(current, shell.modelSelection.model, thread.failedModel);
          const plan =
            maySwitch && !automatic && current && model
              ? recoveryAccountPlan(
                  current,
                  providers,
                  preferences.providerInstances,
                  model,
                  nowMs,
                  excluded,
                  { settings: preferences, projectId: shell.projectId },
                )
              : undefined;
          const alternateAccount = plan?.account;
          const request =
            automatic && maySwitch && thread.recoveryOriginRunId
              ? yield* projections.getRunMessage(thread.id, thread.recoveryOriginRunId)
              : undefined;
          const routing =
            automatic && maySwitch
              ? smartModelPlan({
                  requested: shell.modelSelection,
                  providers: providers.filter((provider) => !excluded.has(provider.instanceId)),
                  settings: preferences,
                  projectId: shell.projectId,
                  text: request?.text ?? shell.title,
                  images: request?.attachments.some((a) => a.type === "image"),
                  now: nowMs,
                  requireCodexAllowance: shell.lastErrorClass === "usage_limit",
                })
              : undefined;
          const target = routing
            ? routing.route?.selection
            : alternateAccount && model
              ? {
                  ...shell.modelSelection,
                  instanceId: alternateAccount.instanceId,
                  model,
                }
              : undefined;
          const refreshIds = plan?.refreshIds ?? routing?.refreshIds;
          if (refreshIds && !target) {
            const stale = [...refreshIds].filter((id) => !guard.refreshed.has(id));
            if (stale.length > 0) {
              const registry = providerRegistry.value;
              for (const id of stale) {
                if (refreshedThisSweep.has(id)) guard.refreshed.add(id);
              }
              const batch = stale
                .filter((id) => !refreshedThisSweep.has(id))
                .slice(0, Math.max(0, 2 - refreshedThisSweep.size));
              for (const id of batch) {
                guard.refreshed.add(id);
                refreshedThisSweep.add(id);
              }
              yield* Effect.forEach(
                batch,
                (id) =>
                  registry
                    .refreshInstance(id)
                    .pipe(Effect.timeoutOption("12 seconds"), Effect.ignoreCause({ log: true })),
                { concurrency: 2, discard: true },
              );
              // Re-read the run, user settings and measured allowances on the next
              // sweep. A stop, new message or account removal can race with the probe.
              acted = true;
              continue;
            }
          }
          if (
            target &&
            resolveProjectProviderInstanceEnabled(preferences, shell.projectId, target.instanceId)
          ) {
            const identity = `limit-switch:${thread.id}:${shell.latestRunId}:${target.instanceId}`;
            const dispatched = yield* threads
              .dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(identity),
                messageId: MessageId.make(identity),
                threadId: thread.id,
                manualContinuationOfRunId: shell.latestRunId,
                modelSelection: target,
                text: "Continue where you left off using the selected saved account. Check the latest tool results before repeating any action.",
                attachments: [],
                dispatchMode: { type: "start_immediately" },
                createdBy: "agent",
                creationSource: "server",
              })
              .pipe(
                Effect.as(true),
                Effect.catchIf(
                  (error) =>
                    error._tag === "ThreadManagementProviderInstanceDisabledError" ||
                    (error._tag === "OrchestratorDispatchError" &&
                      error.cause === Orchestrator.RECOVERY_ACCOUNT_UNAVAILABLE),
                  () => Effect.succeed(false),
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning("usage-limit.account-switch.failed", {
                    threadId: thread.id,
                    cause,
                  }).pipe(Effect.as(true)),
                ),
              );
            // Only a definitive rejection before dispatch permits another target.
            if (dispatched) guard.sent = true;
            else guard.rejected.add(target.instanceId);
            acted = true;
            continue;
          }
        }
      }
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads || persistent,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
