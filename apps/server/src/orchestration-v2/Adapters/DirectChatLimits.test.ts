// @effect-diagnostics-next-line nodeBuiltinImport:off -- Serve a real loopback response to MT's fetch client.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  ProviderSessionId,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { AcpRegistryDriver } from "@t3tools/provider-acp-registry/server";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { exhaustedUsageWindow, collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { makeTurnInput } from "./AcpAdapterV2.testkit.ts";

const decodeConfig = Schema.decodeEffect(AcpRegistryDriver.configSchema);
const decodeProvider = Schema.decodeEffect(ServerProvider);

const layer = TestProviderHost.layer({ runBackgroundWork: false }).pipe(
  Layer.provideMerge(
    Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
      resolve: () => Effect.die("Direct API must not spawn an agent"),
    }),
  ),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.live(
  "routes direct HTTP quota readings through ACP to the owning snapshot and /usage-limits",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const server = yield* Effect.acquireRelease(
        Effect.callback<NodeHttp.Server>((resume) => {
          const http = NodeHttp.createServer((request, response) => {
            calls.push(request.method + " " + request.url);
            request.resume();
            const blocked = calls.length === 2;
            response.writeHead(blocked ? 429 : 200, {
              "Content-Type": "application/json",
              "x-ratelimit-limit-tokens": "2000",
              "x-ratelimit-remaining-tokens": blocked ? "0" : "1250",
              "x-ratelimit-reset-tokens": "2m30s",
              "x-private": "test-private",
            });
            response.end(
              JSON.stringify(
                blocked
                  ? { error: { message: "test-private" } }
                  : { choices: [{ message: { content: "ok" } }] },
              ),
            );
          });
          http.once("error", (e) => resume(Effect.die(e)));
          http.listen(0, "127.0.0.1", () => resume(Effect.succeed(http)));
        }),
        (server) =>
          Effect.callback<void>((resume) => {
            server.close(() => resume(Effect.void));
            server.closeAllConnections();
          }),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        return yield* Effect.die("Loopback server unavailable");
      const instanceId = ProviderInstanceId.make("api-test");
      const config = yield* decodeConfig({
        source: "local",
        directChat: { service: "loopback", baseUrl: "http://127.0.0.1:" + address.port + "/v1" },
        customModels: ["alpha", "beta"],
      });
      const instance = yield* AcpRegistryDriver.create({
        instanceId,
        enabled: true,
        displayName: "Fixture",
        environment: [],
        config,
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd: yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped(),
      });
      const threadId = ThreadId.make("api-usage");
      const modelSelection = { instanceId, model: "alpha" };
      const runtime = yield* instance.orchestrationAdapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("direct-api"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const run = (ordinal: number) =>
        runtime
          .startTurn(
            makeTurnInput({
              threadId,
              instanceId,
              modelSelection,
              runtimePolicy,
              providerThread,
              now,
              ordinal,
            }),
          )
          .pipe(
            Effect.andThen(
              runtime.events.pipe(
                Stream.filter((e) => e.type === "turn.terminal"),
                Stream.take(1),
                Stream.runCollect,
              ),
            ),
            Effect.map((events) => events[0]),
          );
      expect((yield* run(1))?.status).toBe("completed");
      const success = yield* decodeProvider(yield* instance.snapshot.getSnapshot);
      const report = collectProviderUsageLimits(
        instanceId,
        [success],
        [],
        DateTime.toEpochMillis(now),
      );
      expect(report?.accounts[0]?.limits.windows).toMatchObject([
        {
          modelIds: ["alpha"],
          apiQuota: { unit: "tokens", remaining: 1250, limit: 2000 },
        },
      ]);
      const failed = yield* run(2);
      expect(failed).toMatchObject({
        status: "failed",
        failure: {
          class: "usage_limit",
          code: "model_rate_limit",
          resetAt: expect.stringMatching(/Z$/),
        },
      });
      const limited = yield* instance.snapshot.refresh;
      expect(exhaustedUsageWindow(limited, DateTime.toEpochMillis(now), "alpha")?.usedPercent).toBe(
        100,
      );
      expect(exhaustedUsageWindow(limited, DateTime.toEpochMillis(now), "beta")).toBeUndefined();
      expect(JSON.stringify([limited, failed])).not.toContain("test-private");
      expect(calls).toEqual(["POST /v1/chat/completions", "POST /v1/chat/completions"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
