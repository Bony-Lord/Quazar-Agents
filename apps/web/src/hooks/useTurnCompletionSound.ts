import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useMatches } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { allowThreadSound } from "../threadNotifications";
import { playTurnCompletionSound } from "~/audio/turnChime";
import { useClientSettings } from "./useSettings";
import { useThreadShells } from "~/state/entities";
import { isLatestRunSettled } from "~/session-logic";

export function detectNewTurnCompletions(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  previousCompletions: Readonly<Record<string, string>>,
  subagentSoundsEnabled = false,
): {
  readonly hasNewCompletion: boolean;
  readonly completedThreadKeys: readonly string[];
  readonly nextCompletions: Record<string, string>;
} {
  const nextCompletions: Record<string, string> = { ...previousCompletions };
  const completedThreadKeys: string[] = [];

  for (const thread of threads) {
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (thread.archivedAt !== null) {
      delete nextCompletions[threadKey];
      continue;
    }
    const previousState = previousCompletions[threadKey];

    const isSettled =
      isLatestRunSettled(thread.latestRun, thread.runtime) &&
      Boolean(thread.latestRun?.completedAt);

    if (!isSettled) {
      if (thread.runtime?.status === "running" || thread.latestRun?.status === "running") {
        nextCompletions[threadKey] = "running";
      }
      continue;
    }

    const completedAt = thread.latestRun?.completedAt;
    if (!completedAt) continue;

    if (previousState === undefined) {
      nextCompletions[threadKey] = completedAt;
      continue;
    }

    if (previousState !== completedAt) {
      nextCompletions[threadKey] = completedAt;
      if (allowThreadSound(thread, subagentSoundsEnabled)) completedThreadKeys.push(threadKey);
    }
  }

  return {
    hasNewCompletion: completedThreadKeys.length > 0,
    completedThreadKeys,
    nextCompletions,
  };
}

/** Chime for background finishes. The open thread already has the transcript. */
export function shouldPlayTurnCompletionChime(
  completedThreadKeys: readonly string[],
  viewedThreadKey: string | null,
): boolean {
  return completedThreadKeys.some((threadKey) => threadKey !== viewedThreadKey);
}

function useViewedThreadKey(): string | null {
  const matches = useMatches();
  for (const match of matches) {
    const params = match.params as { environmentId?: string; threadId?: string };
    if (params.environmentId && params.threadId) {
      return scopedThreadKey(
        scopeThreadRef(EnvironmentId.make(params.environmentId), ThreadId.make(params.threadId)),
      );
    }
  }
  return null;
}

export function useTurnCompletionSound(): void {
  const settings = useClientSettings();
  const threads = useThreadShells();
  const viewedThreadKey = useViewedThreadKey();
  const knownCompletionsRef = useRef<Record<string, string>>({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Play audio once per newly observed completion, including remote runs.
  useEffect(() => {
    const { completedThreadKeys, nextCompletions } = detectNewTurnCompletions(
      threads,
      knownCompletionsRef.current,
      settings.subagentSoundsEnabled,
    );
    knownCompletionsRef.current = nextCompletions;

    if (
      settings.soundNotificationsEnabled &&
      shouldPlayTurnCompletionChime(completedThreadKeys, viewedThreadKey)
    ) {
      playTurnCompletionSound();
    }
  }, [
    threads,
    settings.soundNotificationsEnabled,
    settings.subagentSoundsEnabled,
    viewedThreadKey,
  ]);
}
