import {
  ProviderSetupError,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";

export const refreshModelCatalogs = Effect.fn("refreshModelCatalogs")(function* (input: {
  readonly providers: readonly Pick<
    ServerProvider,
    "instanceId" | "enabled" | "installed" | "auth"
  >[];
  readonly instances: readonly Pick<ProviderInstance, "instanceId" | "enabled" | "refreshModels">[];
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly refreshInstance: (instanceId: ProviderInstanceId) => Effect.Effect<unknown>;
}) {
  const eligible = new Set(
    input.providers
      .filter(
        (p) =>
          p.enabled &&
          p.installed &&
          (input.instanceId
            ? p.instanceId === input.instanceId
            : p.auth.status !== "unauthenticated"),
      )
      .map((p) => p.instanceId),
  );
  // One incompatible endpoint must not prevent independent accounts from refreshing.
  yield* Effect.forEach(
    input.instances,
    (instance) => {
      const { instanceId } = instance;
      if (!instance.enabled || !instance.refreshModels || !eligible.has(instanceId))
        return Effect.void;
      return instance.refreshModels().pipe(
        Effect.andThen(() => input.refreshInstance(instanceId)),
        Effect.catch((error) =>
          input.instanceId
            ? Effect.fail(
                new ProviderSetupError({
                  instanceId,
                  operation: "refresh-models",
                  detail: error.detail,
                }),
              )
            : Effect.logDebug("Catalog refresh skipped after provider failure", { instanceId }),
        ),
      );
    },
    { concurrency: 3, discard: true },
  );
});
