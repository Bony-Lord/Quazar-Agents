import {
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ProviderDriverKind,
  type ModelSelection,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerSettings,
  type ProjectId,
  resolveProjectProviderInstanceEnabled,
  isProviderAvailable,
} from "@t3tools/contracts";
import {
  exhaustedAccountUsageWindow,
  remainingPercent,
  modelUsageWindows,
  accountUsageBudgetBlock,
  providerUsageDisplaySource,
  isLimitAccountVisible,
} from "./usageLimits.ts";

import {
  quotaForecastForModel,
  rankSmartModels,
  isSmartModel,
  type SmartRoutingInput,
} from "./smartModelRouting.ts";

/** Recheck the proposed switch immediately before dispatch. Discovery, login or policy may have changed. */
export function canUseRecoverySelection(
  input: SmartRoutingInput,
  failedId: string,
  target: ModelSelection,
) {
  if (target.instanceId === failedId) return false;
  if (isSmartModel(input.requested.model))
    return rankSmartModels(input).candidates.some(
      ({ provider, model }) =>
        provider.instanceId === target.instanceId && model.slug === target.model,
    );
  const current = input.providers.find((provider) => provider.instanceId === failedId);
  if (!current || target.model !== input.requested.model || input.requested.instanceId !== failedId)
    return false;
  const excluded = new Set(
    input.providers.filter((p) => p.instanceId !== target.instanceId).map((p) => p.instanceId),
  );
  return !!availableAccountForModel(
    current,
    input.providers,
    input.settings.providerInstances,
    target.model,
    input.now,
    excluded,
    { settings: input.settings, projectId: input.projectId },
  );
}

/** Prefer a verified numeric allowance. Fall back only to a recent, repeated pattern on a distinct login. */
export function availableAccountForModel(
  current: ServerProvider,
  providers: readonly ServerProvider[],
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  model: string,
  now: number,
  excluded: ReadonlySet<string> = new Set(),
  scope?: { settings: ServerSettings; projectId: ProjectId },
): ServerProvider | undefined {
  const priorities = new Map<ServerProvider, number>();
  return providers
    .filter((provider) => {
      const config = instances[provider.instanceId];
      const source = providerUsageDisplaySource(provider, providers) ?? provider;
      const limits = source.usageLimits;
      const windows = modelUsageWindows(source, model, now).filter(
        (window) => !window.observedUntil,
      );
      const measured =
        !!limits &&
        !limits.unavailable &&
        windows.length > 0 &&
        now >= Date.parse(limits.checkedAt) &&
        now - Date.parse(limits.checkedAt) < 5 * 60_000;
      const forecast = quotaForecastForModel(provider, model, now, source);
      if (forecast?.retryAt && forecast.retryAt > now) return false;
      if (
        !measured &&
        (!forecast ||
          forecast.cycles < 2 ||
          forecast.remaining === null ||
          forecast.remaining < 2 ||
          now - forecast.lastAt > 60 * 60_000 ||
          (!provider.auth.email && !provider.auth.profileId && !limits?.credentialFingerprint))
      )
        return false;
      priorities.set(
        provider,
        measured
          ? 100 + Math.min(...windows.map(remainingPercent))
          : Math.min(99, forecast?.remaining ?? 0),
      );
      const chatGptAccount =
        provider.driver === "codex" &&
        (provider.auth.type === "chatgpt" || provider.auth.subscriptionSharing === true);
      return (
        provider.instanceId !== current.instanceId &&
        provider.driver === current.driver &&
        !excluded.has(provider.instanceId) &&
        provider.enabled &&
        isLimitAccountVisible(provider) &&
        !config?.hidden &&
        (!config?.expiresAt || Date.parse(config.expiresAt) > now) &&
        provider.installed &&
        provider.status === "ready" &&
        provider.auth.status === "authenticated" &&
        isProviderAvailable(provider) &&
        (config?.accountTier === "free" ||
          config?.accountTier === "subscription" ||
          (chatGptAccount &&
            (config?.accountTier === undefined || config.accountTier === "unknown"))) &&
        !config?.freeAccountPaused &&
        config?.routingRole !== "excluded" &&
        config?.routingRole !== "assistant" &&
        (!scope ||
          (resolveProjectProviderInstanceEnabled(
            scope.settings,
            scope.projectId,
            provider.instanceId,
          ) &&
            !accountUsageBudgetBlock(provider, providers, scope.settings, now, model))) &&
        (config === undefined || resolveProviderInstanceEnabled(config)) &&
        provider.models.some(
          (entry) =>
            entry.slug === model &&
            entry.access !== "denied" &&
            entry.access !== "limited" &&
            !entry.isLegacy &&
            entry.supportsTextGeneration !== false,
        ) &&
        !limits?.zeroSpendCap &&
        !provider.usageLimits?.zeroSpendCap &&
        !exhaustedAccountUsageWindow(provider, providers, now, model) &&
        (!current.auth.email ||
          provider.auth.email?.toLowerCase() !== current.auth.email.toLowerCase()) &&
        (!current.usageLimits?.credentialFingerprint ||
          limits?.credentialFingerprint !== current.usageLimits.credentialFingerprint) &&
        (!current.auth.profileId ||
          current.auth.email !== undefined ||
          provider.auth.profileId !== current.auth.profileId)
      );
    })
    .sort((a, b) => (priorities.get(b) ?? 0) - (priorities.get(a) ?? 0))[0];
}

export function freeAccountUpdates(
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  driver: ProviderDriverKind,
  paused: boolean,
): ReadonlyArray<{
  instanceId: ProviderInstanceId;
  previous: ProviderInstanceConfig;
  next: ProviderInstanceConfig;
}> {
  return Object.entries(instances).flatMap<{
    instanceId: ProviderInstanceId;
    previous: ProviderInstanceConfig;
    next: ProviderInstanceConfig;
  }>(([id, instance]) => {
    if (instance.driver !== driver || instance.accountTier !== "free") return [];
    if (paused) {
      if (!resolveProviderInstanceEnabled(instance) || instance.freeAccountPaused) return [];
      return [
        {
          instanceId: ProviderInstanceId.make(id),
          previous: instance,
          next: { ...instance, enabled: false, freeAccountPaused: true },
        },
      ];
    }
    if (!instance.freeAccountPaused) return [];
    const { freeAccountPaused: _paused, ...rest } = instance;
    return [
      {
        instanceId: ProviderInstanceId.make(id),
        previous: instance,
        next: { ...rest, enabled: true },
      },
    ];
  });
}
