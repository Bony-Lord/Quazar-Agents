import {
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ProviderDriverKind,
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
} from "./usageLimits.ts";

/** A different saved login, same driver and model, with a fresh known allowance. */
export function availableAccountForModel(
  current: ServerProvider,
  providers: readonly ServerProvider[],
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  model: string,
  now: number,
  excluded: ReadonlySet<string> = new Set(),
  scope?: {settings:ServerSettings; projectId:ProjectId},
): ServerProvider | undefined {
  return providers
    .filter((provider) => {
      const config = instances[provider.instanceId];
      const limits = provider.usageLimits;
      const chatGptAccount =
        provider.driver === "codex" &&
        (provider.auth.type === "chatgpt" || provider.auth.subscriptionSharing === true);
      return (
        provider.instanceId !== current.instanceId &&
        provider.driver === current.driver &&
        !excluded.has(provider.instanceId) &&
        provider.enabled &&
        provider.installed &&
        provider.status === "ready" &&
        provider.auth.status === "authenticated" &&
        isProviderAvailable(provider) &&
        (config?.accountTier === "free" ||
          config?.accountTier === "subscription" ||
          (chatGptAccount &&
            (config?.accountTier === undefined || config.accountTier === "unknown"))) &&
        !config?.freeAccountPaused &&
        config?.routingRole !== "excluded" && config?.routingRole !== "assistant" &&
        (!scope || (resolveProjectProviderInstanceEnabled(scope.settings,scope.projectId,provider.instanceId)
          && !accountUsageBudgetBlock(provider,providers,scope.settings,now,model))) &&
        (config === undefined || resolveProviderInstanceEnabled(config)) &&
        provider.models.some((entry) => entry.slug === model && !entry.isLegacy) &&
        limits !== undefined &&
        !limits.unavailable &&
        !limits.zeroSpendCap &&
        modelUsageWindows(provider, model, now).some(
          (window) => window.observedUntil === undefined,
        ) &&
        now - Date.parse(limits.checkedAt) >= 0 &&
        now - Date.parse(limits.checkedAt) < 5 * 60_000 &&
        !exhaustedAccountUsageWindow(provider, providers, now, model) &&
        (!current.auth.email ||
          provider.auth.email?.toLowerCase() !== current.auth.email.toLowerCase()) &&
        (!current.usageLimits?.credentialFingerprint ||
          limits.credentialFingerprint !== current.usageLimits.credentialFingerprint) &&
        (!current.auth.profileId ||
          current.auth.email !== undefined ||
          provider.auth.profileId !== current.auth.profileId)
      );
    })
    .sort(
      (a, b) =>
        Math.min(100, ...modelUsageWindows(b,model,now).map(remainingPercent)) -
        Math.min(100, ...modelUsageWindows(a,model,now).map(remainingPercent)),
    )[0];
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
