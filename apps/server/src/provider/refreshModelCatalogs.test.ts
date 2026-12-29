import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import * as Effect from "effect/Effect";
import { refreshModelCatalogs } from "./refreshModelCatalogs.ts";

function fixture() {
  const calls: string[] = [];
  const refreshed: string[] = [];
  const instances = ["broken", "disabled", "missing", "signed-out", "second", "third"].map((id) => {
    const instanceId = ProviderInstanceId.make(id);
    return {
      instanceId,
      enabled: id !== "disabled",
      refreshModels: () =>
        Effect.gen(function* () {
          calls.push(id);
          if (id === "broken")
            return yield* new ProviderDriverError({
              driver: ProviderDriverKind.make("acpRegistry"),
              instanceId,
              detail: "offline",
            });
        }),
    };
  });
  const providers = instances.map(({ instanceId, enabled }) => ({
    instanceId,
    enabled,
    installed: instanceId !== "missing",
    auth: {
      status:
        instanceId === "signed-out" ? ("unauthenticated" as const) : ("authenticated" as const),
    },
  }));
  return {
    calls,
    refreshed,
    input: {
      instances,
      providers,
      refreshInstance: (id: ProviderInstanceId) =>
        Effect.sync(() => {
          refreshed.push(id);
        }),
    },
  };
}

it.effect("refreshes each connected account once despite a failing first catalog", () =>
  Effect.gen(function* () {
    const { calls, refreshed, input } = fixture();
    yield* refreshModelCatalogs(input);
    expect(calls.sort()).toEqual(["broken", "second", "third"]);
    expect(refreshed.sort()).toEqual(["second", "third"]);
  }),
);

it.effect("reports a focused failure without touching other accounts", () =>
  Effect.gen(function* () {
    const { calls, refreshed, input } = fixture();
    const error = yield* Effect.flip(
      refreshModelCatalogs({ ...input, instanceId: ProviderInstanceId.make("broken") }),
    );
    expect(error).toMatchObject({
      instanceId: "broken",
      operation: "refresh-models",
      detail: "offline",
    });
    expect(calls).toEqual(["broken"]);
    expect(refreshed).toEqual([]);
  }),
);
