import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { BackgroundPolicySnapshot, EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEffect, useState, useRef } from "react";
import { allowThreadSound } from "../../threadNotifications";
import { projectThreadAwarenessV2, type AgentAwarenessState } from "@t3tools/shared/agentAwareness";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import {
  type AgentNotificationTransition,
  desktopNotificationEventEnabled,
  reconcileAgentNotificationStates,
  shouldSuppressBrowserNotification,
  shouldSuppressDesktopNotification,
} from "../../desktopNotifications.logic.ts";
import {
  browserNotificationDeliveryKey,
  deliverBrowserNotificationOnce,
  dismissAllBrowserNotifications,
  dismissBrowserNotification,
  getBrowserNotificationPermission,
  showBrowserAgentNotification,
} from "../../browserNotifications.ts";
import {
  getClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "../../hooks/useSettings.ts";
import { isElectron } from "../../env.ts";
import {
  readThreadShell,
  readProject,
  useAuthoritativeShellEnvironmentIds,
  useConnectedShellEnvironmentIds,
  useProjects,
  useServerConfigs,
  useThreadShells,
} from "../../state/entities.ts";
import { completionNotificationSnapshot } from "../../state/notificationPreview.ts";
import { environmentBackgroundPolicy } from "../../state/server.ts";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner.ts";
import { completionNotificationPreview } from "../../completionNotificationPreview.ts";

const COMPLETION_NOTIFICATION_QUERY_TIMEOUT_MS = 1_250;

function settleWithin<A>(promise: Promise<A>, timeoutMs: number): Promise<A | null> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    void promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      () => {
        window.clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function BrowserNotificationPolicyObserver({
  environmentId,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly onChanged: (
    environmentId: EnvironmentId,
    policy: BackgroundPolicySnapshot | null,
  ) => void;
}) {
  const result = useAtomValue(
    environmentBackgroundPolicy({
      environmentId,
      input: {},
    }),
  );
  const policy = Option.getOrNull(AsyncResult.value(result));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publish the connected environment policy to the browser notification registry.
  useEffect(() => {
    onChanged(environmentId, policy);
  }, [environmentId, onChanged, policy]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Remove the environment from the notification registry on disconnect.
  useEffect(
    () => () => {
      onChanged(environmentId, null);
    },
    [environmentId, onChanged],
  );

  return null;
}

export function DesktopNotificationCoordinator() {
  const bridge = isElectron ? window.desktopBridge?.notifications : undefined;
  const settings = useClientSettings((current) => current.desktopNotifications);
  const settingsHydrated = useClientSettingsHydrated();
  const authoritativeEnvironmentIds = useAuthoritativeShellEnvironmentIds();
  const connectedEnvironmentIds = useConnectedShellEnvironmentIds();
  const projects = useProjects();
  const threads = useThreadShells();
  const serverConfigs = useServerConfigs();
  const navigate = useNavigate();
  const loadCompletionSnapshot = useAtomQueryRunner(completionNotificationSnapshot, {
    label: "completion notification preview",
    reportFailure: false,
    reportDefect: false,
  });
  const backgroundPoliciesRef = useRef(new Map<EnvironmentId, BackgroundPolicySnapshot>());
  const [readyPolicies, setReadyPolicies] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  const previousStatesRef = useRef<ReadonlyMap<string, AgentAwarenessState | null> | null>(null);
  const previousAuthoritativeEnvironmentIdsRef = useRef<ReadonlySet<string>>(new Set());
  // Reconciliation consumes an edge once. Keep it here until the browser's same-environment
  // presence policy is ready, otherwise the first alert after load or reconnect can be lost.
  const pendingBrowserTransitionsRef = useRef(
    new Map<string, Extract<AgentNotificationTransition, { readonly type: "show" }>>(),
  );
  const notificationOperationsRef = useRef(Promise.resolve());
  const lifecycleGenerationRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Invalidate outstanding OS notification requests when this coordinator unmounts.
  useEffect(() => {
    lifecycleGenerationRef.current += 1;
    return () => {
      lifecycleGenerationRef.current += 1;
    };
  }, []);

  const enqueueNotificationOperations = useStableCallback((operation: () => Promise<void>) => {
    notificationOperationsRef.current = notificationOperationsRef.current
      .then(operation)
      .catch(() => undefined);
  });

  const activateTarget = useStableCallback(
    (target: { readonly environmentId: EnvironmentId; readonly threadId: string }) => {
      void navigate({
        to: "/$environmentId/$threadId",
        params: target,
      });
    },
  );

  const updateBackgroundPolicy = useStableCallback(
    (environmentId: EnvironmentId, policy: BackgroundPolicySnapshot | null) => {
      if (policy === null) {
        if (!backgroundPoliciesRef.current.delete(environmentId)) {
          return;
        }
      } else {
        if (backgroundPoliciesRef.current.get(environmentId) === policy) {
          return;
        }
        backgroundPoliciesRef.current.set(environmentId, policy);
      }
      setReadyPolicies(new Set(backgroundPoliciesRef.current.keys()));
    },
  );

  const projectsByKey = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project,
    ]),
  );

  const observed = threads.flatMap((thread) => {
    const project = projectsByKey.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    if (!project) {
      return [];
    }
    const target = scopeThreadRef(thread.environmentId, thread.id);
    return [
      {
        key: scopedThreadKey(target),
        target,
        state: projectThreadAwarenessV2({
          environmentId: thread.environmentId,
          project,
          thread: thread.source,
        }),
      },
    ];
  });

  const completionContexts = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      {
        assistantMessageId: thread.latestRun?.assistantMessageId ?? null,
        runId: thread.latestRun?.runId ?? null,
        // The shell already carries the newest visible message, so most
        // completions need no snapshot load for their preview.
        latestVisibleMessage: thread.source.latestVisibleMessage,
        updatedAt: thread.updatedAt,
        supportsPagination:
          serverConfigs.get(thread.environmentId)?.threadSnapshotPagination === true,
      },
    ]),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to notification clicks from the Electron bridge.
  useEffect(() => {
    if (!bridge) {
      return;
    }
    return bridge.onActivated(activateTarget);
  }, [activateTarget, bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear delivered OS and browser notifications when the preference is turned off.
  useEffect(() => {
    if (!settingsHydrated || settings.enabled) {
      return;
    }
    pendingBrowserTransitionsRef.current.clear();
    if (bridge) {
      enqueueNotificationOperations(() => bridge.dismissAll());
    } else if (!isElectron) {
      enqueueNotificationOperations(async () => dismissAllBrowserNotifications());
    }
  }, [bridge, enqueueNotificationOperations, settings.enabled, settingsHydrated]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile live thread changes with notifications already delivered to the operating system.
  useEffect(() => {
    if ((isElectron && !bridge) || !settingsHydrated) {
      return;
    }
    const reconciliation = reconcileAgentNotificationStates(previousStatesRef.current, observed, {
      previouslyAuthoritativeEnvironmentIds: previousAuthoritativeEnvironmentIdsRef.current,
      authoritativeEnvironmentIds,
    });
    previousStatesRef.current = reconciliation.next;
    previousAuthoritativeEnvironmentIdsRef.current = authoritativeEnvironmentIds;
    if (!settings.enabled) {
      pendingBrowserTransitionsRef.current.clear();
      return;
    }

    const transitions: AgentNotificationTransition[] = [];
    for (const transition of reconciliation.transitions) {
      const transitionKey = scopedThreadKey(
        transition.type === "dismiss"
          ? transition.target
          : scopeThreadRef(transition.state.environmentId, transition.state.threadId),
      );
      if (transition.type === "dismiss") {
        pendingBrowserTransitionsRef.current.delete(transitionKey);
        transitions.push(transition);
      } else if (!bridge && !readyPolicies.has(transition.state.environmentId)) {
        pendingBrowserTransitionsRef.current.set(transitionKey, transition);
      } else {
        pendingBrowserTransitionsRef.current.delete(transitionKey);
        transitions.push(transition);
      }
    }
    if (!bridge) {
      for (const [transitionKey, transition] of pendingBrowserTransitionsRef.current) {
        if (!authoritativeEnvironmentIds.has(transition.state.environmentId)) {
          pendingBrowserTransitionsRef.current.delete(transitionKey);
          continue;
        }
        if (!readyPolicies.has(transition.state.environmentId)) {
          continue;
        }
        pendingBrowserTransitionsRef.current.delete(transitionKey);
        transitions.push(transition);
      }
    }

    for (const transition of transitions) {
      const lifecycleGeneration = lifecycleGenerationRef.current;
      enqueueNotificationOperations(async () => {
        if (transition.type === "dismiss") {
          if (bridge) {
            await bridge.dismiss(transition.target);
          } else {
            dismissBrowserNotification(transition.target);
          }
          return;
        }
        if (lifecycleGenerationRef.current !== lifecycleGeneration) {
          return;
        }
        const queuedSettings = getClientSettings().desktopNotifications;
        if (!desktopNotificationEventEnabled(queuedSettings, transition.event)) {
          return;
        }
        if (bridge) {
          if (shouldSuppressDesktopNotification(document.hasFocus())) {
            return;
          }
        } else {
          if (getBrowserNotificationPermission() !== "granted") {
            return;
          }
          if (!backgroundPoliciesRef.current.has(transition.state.environmentId)) {
            pendingBrowserTransitionsRef.current.set(
              scopedThreadKey(
                scopeThreadRef(transition.state.environmentId, transition.state.threadId),
              ),
              transition,
            );
            return;
          }
          if (
            shouldSuppressBrowserNotification({
              windowFocused: document.hasFocus(),
              policy: backgroundPoliciesRef.current.get(transition.state.environmentId) ?? null,
            })
          ) {
            return;
          }
        }

        const target = scopeThreadRef(transition.state.environmentId, transition.state.threadId);
        const silent = () =>
          !getClientSettings().desktopNotifications.soundEnabled ||
          !allowThreadSound(
            readThreadShell(target),
            getClientSettings().subagentSoundsEnabled,
            transition.event !== "completion",
          );
        const transitionIsCurrent = () => {
          const currentThread = readThreadShell(target);
          if (currentThread === null) {
            return false;
          }
          const currentProject = readProject(
            scopeProjectRef(currentThread.environmentId, currentThread.projectId),
          );
          if (currentProject === null) {
            return false;
          }
          const currentAwareness = projectThreadAwarenessV2({
            environmentId: currentThread.environmentId,
            project: currentProject,
            thread: currentThread.source,
          });
          // Metadata can update while a completion preview loads. The semantic phase and turn
          // identity decide whether this notification is still current.
          return (
            currentAwareness?.phase === transition.state.phase &&
            currentAwareness.notificationVersion === transition.state.notificationVersion
          );
        };
        let completionPreview: string | null = null;
        if (transition.event === "completion" && queuedSettings.showContext) {
          const context = completionContexts.get(scopedThreadKey(target));
          const latestVisibleMessage = context?.latestVisibleMessage ?? null;
          if (latestVisibleMessage?.role === "assistant") {
            completionPreview = completionNotificationPreview({
              messages: [
                {
                  id: latestVisibleMessage.id,
                  role: latestVisibleMessage.role,
                  runId: null,
                  streaming: false,
                  text: latestVisibleMessage.text,
                },
              ],
              assistantMessageId: null,
              runId: null,
            });
          } else if (context?.supportsPagination) {
            const result = await settleWithin(
              loadCompletionSnapshot({
                environmentId: transition.state.environmentId,
                input: {
                  threadId: transition.state.threadId,
                  updatedAt: context.updatedAt,
                },
              }),
              COMPLETION_NOTIFICATION_QUERY_TIMEOUT_MS,
            );
            if (result?._tag === "Success" && Option.isSome(result.value)) {
              completionPreview = completionNotificationPreview({
                messages: result.value.value.projection.messages,
                assistantMessageId: context.assistantMessageId,
                runId: context.runId,
              });
            }
          }
        }

        if (lifecycleGenerationRef.current !== lifecycleGeneration || !transitionIsCurrent()) {
          return;
        }

        const inputBase = {
          environmentId: transition.state.environmentId,
          threadId: transition.state.threadId,
          event: transition.event,
          projectTitle: transition.state.projectTitle,
          threadTitle: transition.state.threadTitle,
        };

        if (bridge) {
          const deliverySettings = getClientSettings().desktopNotifications;
          if (
            !desktopNotificationEventEnabled(deliverySettings, transition.event) ||
            shouldSuppressDesktopNotification(document.hasFocus())
          ) {
            return;
          }
          await bridge.show({
            ...inputBase,
            ...(deliverySettings.showContext && completionPreview !== null
              ? { completionPreview }
              : {}),
            showContext: deliverySettings.showContext,
            silent: silent(),
          });
          return;
        }

        await deliverBrowserNotificationOnce(
          browserNotificationDeliveryKey({
            environmentId: transition.state.environmentId,
            threadId: transition.state.threadId,
            event: transition.event,
            version: transition.state.notificationVersion,
          }),
          () => {
            const deliverySettings = getClientSettings().desktopNotifications;
            const policy =
              backgroundPoliciesRef.current.get(transition.state.environmentId) ?? null;
            if (policy === null) {
              pendingBrowserTransitionsRef.current.set(scopedThreadKey(target), transition);
              return "suppressed";
            }
            if (
              lifecycleGenerationRef.current !== lifecycleGeneration ||
              !transitionIsCurrent() ||
              !desktopNotificationEventEnabled(deliverySettings, transition.event) ||
              shouldSuppressBrowserNotification({
                windowFocused: document.hasFocus(),
                policy,
              })
            ) {
              return "suppressed";
            }
            return showBrowserAgentNotification(
              {
                ...inputBase,
                ...(deliverySettings.showContext && completionPreview !== null
                  ? { completionPreview }
                  : {}),
                showContext: deliverySettings.showContext,
                silent: silent(),
              },
              { onActivated: activateTarget },
            );
          },
        );
      });
    }
  }, [
    bridge,
    activateTarget,
    authoritativeEnvironmentIds,
    readyPolicies,
    completionContexts,
    enqueueNotificationOperations,
    loadCompletionSnapshot,
    observed,
    settings,
    settingsHydrated,
  ]);

  if (isElectron) {
    return null;
  }

  return (
    <>
      {[...connectedEnvironmentIds].map((environmentId) => (
        <BrowserNotificationPolicyObserver
          key={environmentId}
          environmentId={environmentId}
          onChanged={updateBackgroundPolicy}
        />
      ))}
    </>
  );
}
