import {
  BENCHMARK_SOURCES,
  DEFAULT_MODEL_BENCHMARKS,
  parseBenchmarkPages,
} from "@t3tools/shared/modelBenchmarks";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { FetchHttpClient } from "effect/http";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

class ModelBenchmarkParseError extends Schema.TaggedError<ModelBenchmarkParseError>()(
  "ModelBenchmarkParseError",
  { cause: Schema.Defect() },
) {}

const attempts = new WeakMap<object, number>();
const maxBytes = 8_000_000;
const stale = (stamp: string, now: number) => {
  const age = now - Date.parse(stamp);
  return !Number.isFinite(age) || age < 0 || age >= 86_400_000;
};

// Stop the download itself when a public page grows beyond the parser's budget.
const boundedHtml = Effect.fn("ModelBenchmarks.readPage")(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  if (Number(response.headers["content-length"]) > maxBytes) return "";
  const decoder = new TextDecoder();
  const parts: string[] = [];
  yield* response.stream.pipe(
    Stream.runFoldEffect(
      () => 0,
      (size, bytes) => {
        const total = size + bytes.byteLength;
        if (total > maxBytes)
          return Effect.fail(new ModelBenchmarkParseError({ cause: "page too large" }));
        parts.push(decoder.decode(bytes, { stream: true }));
        return Effect.succeed(total);
      },
    ),
  );
  parts.push(decoder.decode());
  return parts.join("");
});
export const refreshModelBenchmarks = Effect.fn("ModelBenchmarks.refresh")(function* (
  force = false,
) {
  const service = yield* ServerSettingsService;
  const settings = yield* service.getSettings;
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const previous = settings.modelBenchmarkSnapshot ?? DEFAULT_MODEL_BENCHMARKS;
  const refreshCode = force || stale(previous.codingCheckedAt ?? previous.checkedAt, now);
  const refreshIndex = force || stale(previous.intelligenceCheckedAt ?? previous.checkedAt, now);
  const last = attempts.get(service);
  if (
    (!refreshCode && !refreshIndex) ||
    (!force && last !== undefined && now >= last && now - last < 900_000)
  )
    return;
  attempts.set(service, now);
  const client = yield* HttpClient.HttpClient;
  const get = (url: string) =>
    client.get(url).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        credentials: "omit",
      }),
      Effect.flatMap(boundedHtml),
      Effect.timeout("12 seconds"),
      Effect.orElseSucceed(() => ""),
    );
  const [terminal, intelligence] = yield* Effect.all(
    [
      refreshCode ? get(BENCHMARK_SOURCES.coding) : Effect.succeed(""),
      refreshIndex ? get(BENCHMARK_SOURCES.intelligence) : Effect.succeed(""),
    ],
    { concurrency: 2 },
  );
  const snapshot = yield* Effect.try({
    try: () =>
      parseBenchmarkPages(
        terminal,
        intelligence,
        DateTime.formatIso(DateTime.makeUnsafe(now)),
        previous,
      ),
    catch: (cause) => new ModelBenchmarkParseError({ cause }),
  });
  yield* service.updateSettings({ modelBenchmarkSnapshot: snapshot });
});

export const ensureModelBenchmarks = () =>
  refreshModelBenchmarks().pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.catchCause((cause) =>
      Effect.logWarning("Model benchmarks kept their last verified snapshot", {
        cause: String(cause),
      }),
    ),
  );
