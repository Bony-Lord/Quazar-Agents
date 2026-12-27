import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts";
import { BENCHMARK_SOURCES, DEFAULT_MODEL_BENCHMARKS } from "@t3tools/shared/modelBenchmarks";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ServerSettingsService } from "../serverSettings.ts";
import { refreshModelBenchmarks } from "./ModelBenchmarks.ts";

const aa =
  "<table><tr><th>Model</th><th>Intelligence Index</th></tr>" +
  Array.from(
    { length: 6 },
    (_, i) => "<tr><td>Model " + i + "</td><td>" + (10 + i) + "</td></tr>",
  ).join("") +
  "</table>";
const now = "2026-12-26T14:00:00.000Z";
const old = "2026-12-22T14:00:00.000Z";

it.effect(
  "refreshes only the stale source and coalesces updates without making every model selection browse both sites",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(now));
      const requests: string[] = [];
      const snapshots: ServerSettings[] = [];
      let settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        modelBenchmarkSnapshot: {
          ...DEFAULT_MODEL_BENCHMARKS,
          checkedAt: now,
          codingCheckedAt: now,
          intelligenceCheckedAt: old,
        },
      };
      const layer = Layer.mock(ServerSettingsService)({
        getSettings: Effect.sync(() => settings),
        updateSettings: (patch) =>
          Effect.sync(() => {
            if (patch.modelBenchmarkSnapshot)
              settings = { ...settings, modelBenchmarkSnapshot: patch.modelBenchmarkSnapshot };
            snapshots.push(settings);
            return settings;
          }),
      });
      const client = HttpClient.make((request) => {
        requests.push(request.url);
        return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(aa)));
      });
      yield* Effect.gen(function* () {
        yield* Effect.all([refreshModelBenchmarks(), refreshModelBenchmarks()], { concurrency: 2 });
        yield* refreshModelBenchmarks();
        expect(requests).toEqual([BENCHMARK_SOURCES.intelligence]);
        expect(snapshots).toHaveLength(1);
        expect(settings.modelBenchmarkSnapshot?.coding).toBe(DEFAULT_MODEL_BENCHMARKS.coding);
        expect(settings.modelBenchmarkSnapshot?.intelligence).toHaveLength(6);
        expect(settings.modelBenchmarkSnapshot?.intelligenceCheckedAt).toBe(now);
      }).pipe(Effect.provide(layer), Effect.provideService(HttpClient.HttpClient, client));
    }),
);

it.effect(
  "does not commit or retry a malformed feed on every turn, and can retry just that feed after cooldown",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(now));
      const requests: string[] = [];
      let writes = 0;
      let healthy = false;
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        modelBenchmarkSnapshot: {
          ...DEFAULT_MODEL_BENCHMARKS,
          checkedAt: old,
          codingCheckedAt: now,
          intelligenceCheckedAt: old,
        },
      };
      const layer = Layer.mock(ServerSettingsService)({
        getSettings: Effect.succeed(settings),
        updateSettings: () =>
          Effect.sync(() => {
            writes++;
            return settings;
          }),
      });
      const client = HttpClient.make((request) => {
        requests.push(request.url);
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(healthy ? aa : "<html>retry later</html>"),
          ),
        );
      });
      yield* Effect.gen(function* () {
        yield* refreshModelBenchmarks().pipe(Effect.ignore);
        yield* refreshModelBenchmarks();
        expect(requests).toEqual([BENCHMARK_SOURCES.intelligence]);
        expect(writes).toBe(0);
        healthy = true;
        yield* TestClock.adjust("16 minutes");
        yield* refreshModelBenchmarks();
        expect(requests).toEqual([BENCHMARK_SOURCES.intelligence, BENCHMARK_SOURCES.intelligence]);
        expect(writes).toBe(1);
      }).pipe(Effect.provide(layer), Effect.provideService(HttpClient.HttpClient, client));
    }),
);
