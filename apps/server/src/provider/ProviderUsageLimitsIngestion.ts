import {
  OrchestrationV2ProviderFailure,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderUsageHistory,
  type ServerProvider,
} from "@t3tools/contracts";
import { DELEGATED_QUOTA_HISTORY_MS } from "@t3tools/shared/delegatedQuota";
import { autoRouteFailureReason } from "@t3tools/shared/orchestrationV2ThreadError";
import {
  quotaBoundary,
  routingTask,
  summarizeProviderUsage,
  type RoutingObservation,
} from "@t3tools/shared/smartModelRouting";
import { usageAccountIndex } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as Registry from "./ProviderRegistry.ts";

const maxRuns = 2048;
const decodeFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2ProviderFailure),
);
type Observation = RoutingObservation & {
  readonly id: string;
  readonly at: number;
  readonly requestedAt: number;
};
interface Row {
  readonly id: string;
  readonly instance: string;
  readonly driver: string;
  readonly model: string | null;
  readonly status: string;
  readonly occurred: string;
  readonly requested: string;
  readonly started: string | null;
  readonly taskText: string | null;
  readonly media: string | null;
  readonly failure: string | null;
  readonly tokens: number | null;
}

/** The bounded rowid scan is used once at startup. Updates only revisit changed primary keys.
 * No agent messages, tools, attachments or history bodies are retained in the in-memory cache. */
export const readUsageObservations = Effect.fn("ProviderUsageHistory.read")(function* (
  now: number,
  ids?: readonly string[],
  providers: readonly ServerProvider[] = [],
) {
  if (ids && ids.length === 0) return [];
  const sql = yield* SqlClient.SqlClient;
  const since = DateTime.formatIso(DateTime.makeUnsafe(now - DELEGATED_QUOTA_HISTORY_MS));
  const selected = ids
    ? sql`r.run_id IN ${sql.in(ids)}`
    : sql`r.rowid IN (SELECT rowid FROM orchestration_v2_projection_runs ORDER BY rowid DESC LIMIT ${maxRuns})`;
  const rows = yield* sql<Row>`
    SELECT r.run_id AS id,r.provider_instance_id AS instance,r.provider AS driver,r.status,
      json_extract(r.payload_json,'$.modelSelection.model') AS model,
      COALESCE(r.completed_at,r.requested_at) AS occurred, r.requested_at AS requested,
      json_extract(r.payload_json,'$.startedAt') AS started,
      substr(m.search_text,1,1000) AS taskText,
      CASE WHEN json_valid(m.payload_json) THEN json_extract(m.payload_json,'$.attachments[0].type') END AS media,
      CASE WHEN r.status='completed' THEN (
        SELECT CASE WHEN count(*)=count(CASE
          WHEN json_extract(p.payload_json,'$.turnTokenUsage.usageStatus')='complete'
          THEN json_extract(p.payload_json,'$.turnTokenUsage.inputTokens')+json_extract(p.payload_json,'$.turnTokenUsage.outputTokens') END)
          THEN sum(json_extract(p.payload_json,'$.turnTokenUsage.inputTokens')+json_extract(p.payload_json,'$.turnTokenUsage.outputTokens')) END
        FROM orchestration_v2_projection_provider_turns p
        WHERE p.run_attempt_id IN (SELECT a.attempt_id FROM orchestration_v2_projection_run_attempts a WHERE a.run_id=r.run_id)
          AND p.node_id=json_extract(r.payload_json,'$.rootNodeId') AND json_valid(p.payload_json)
      ) END AS tokens,
      CASE WHEN r.status='failed' THEN (
        SELECT json_extract(e.payload_json,'$.failure') FROM orchestration_v2_projection_turn_items e
        WHERE e.thread_id=r.thread_id AND e.run_id=r.run_id AND e.type='error' AND e.status='failed'
          AND e.node_id IS json_extract(r.payload_json,'$.rootNodeId') AND json_valid(e.payload_json)
        ORDER BY e.updated_at DESC,e.ordinal DESC,e.turn_item_id DESC LIMIT 1
      ) END AS failure
    FROM orchestration_v2_projection_runs r
    LEFT JOIN orchestration_v2_projection_messages m ON m.message_id=json_extract(r.payload_json,'$.userMessageId')
      AND m.thread_id=r.thread_id AND m.role='user'
    WHERE ${selected} AND r.status IN ('completed','failed','waiting','running','starting')
      AND COALESCE(r.completed_at,r.requested_at)>=${since} AND json_valid(r.payload_json)
    ORDER BY r.rowid ASC`;
  const known = new Map<string, ServerProvider>(providers.map((p) => [p.instanceId, p]));
  return rows.flatMap<Observation>((row) => {
    const at = Date.parse(row.occurred);
    if (
      !row.instance ||
      !row.model ||
      !Number.isFinite(at) ||
      at > now ||
      now - at > DELEGATED_QUOTA_HISTORY_MS
    )
      return [];
    const failure = row.failure ? Option.getOrUndefined(decodeFailure(row.failure)) : undefined;
    const reason = failure ? autoRouteFailureReason(failure) : undefined;
    const active = row.status !== "completed" && row.status !== "failed";
    const started = row.started ? Date.parse(row.started) : NaN;
    const provider = known.get(row.instance) ?? {
      instanceId: ProviderInstanceId.make(row.instance),
      driver: ProviderDriverKind.make(row.driver),
    };
    return [
      {
        id: row.id,
        instanceId: row.instance,
        model: row.model,
        at,
        active,
        requestedAt: Date.parse(row.requested),
        failed: row.status === "failed",
        ...(row.taskText ? { task: routingTask(row.taskText, row.media === "image") } : {}),
        ...(reason ? { blockedReason: reason } : {}),
        ...(reason === "usage_limit" || reason === "free_limit"
          ? { scope: quotaBoundary(provider, row.model, failure) }
          : {}),
        ...(failure?.resetAt ? { resetAt: Date.parse(failure.resetAt) } : {}),
        ...(row.tokens && Number.isSafeInteger(row.tokens) && row.tokens > 0
          ? { tokens: row.tokens }
          : {}),
        ...(!active && Number.isFinite(started) && started < at ? { latencyMs: at - started } : {}),
      },
    ];
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* Registry.ProviderRegistry;
    const publish = registry.setUsageHistory;
    if (!publish) return;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const history = new Map<string, Observation>();
    // Subscribe before the first read so a run finishing while the snapshot loads cannot be missed.
    const changes = orchestrator.streamDomainEvents.pipe(
      Stream.map((event) => {
        if (event.type === "run.created" || event.type === "run.updated") return event.payload.id;
        if (event.type === "turn-item.updated" && event.payload.type === "error")
          return event.payload.runId ?? undefined;
        if (event.type === "thread.deleted") return null;
        return undefined;
      }),
      Stream.filter((id) => id !== undefined),
    );
    // A login can finish hydrating after the initial SQL read. Ignore our own summary updates.
    const identities = registry.streamChanges.pipe(
      Stream.map((providers) =>
        providers
          .map((p) =>
            [
              p.instanceId,
              p.driver,
              p.auth.email,
              p.auth.workspaceId,
              p.auth.profileId,
              p.usageLimits?.credentialFingerprint,
              p.usageHistorySince,
            ].join("\0"),
          )
          .join("\n"),
      ),
      Stream.changes,
      Stream.map(() => false as const),
    );
    const refresh = Effect.fn("ProviderUsageHistory.refresh")(function* (
      updates: readonly (string | null | false)[],
    ) {
      const now = yield* Clock.currentTimeMillis;
      const providers = yield* registry.getProviders;
      const ids = updates.includes(null)
        ? undefined
        : [...new Set(updates.filter((v): v is string => typeof v === "string"))];
      const rows = yield* readUsageObservations(now, ids, providers);
      if (!ids) history.clear();
      else for (const id of ids) history.delete(id);
      for (const row of rows) history.set(row.id, row);
      const boundaries = new Map<string, number>(
        providers.map((p) => [
          p.instanceId,
          p.usageHistorySince ? Date.parse(p.usageHistorySince) : 0,
        ]),
      );
      const byAccount = new Map<string, Observation[]>();
      for (const [id, entry] of history) {
        if (history.size > maxRuns || entry.at < now - DELEGATED_QUOTA_HISTORY_MS) {
          history.delete(id);
          continue;
        }
        if (entry.requestedAt < (boundaries.get(entry.instanceId) ?? 0)) continue;
        const group = byAccount.get(entry.instanceId);
        if (group) group.push(entry);
        else byAccount.set(entry.instanceId, [entry]);
      }
      const result = new Map<string, ProviderUsageHistory>();
      const summaries = new Map<string, ProviderUsageHistory>();
      const accounts = usageAccountIndex(providers);
      for (const provider of providers) {
        const ids = accounts.ids(provider);
        const key = [...ids].sort().join("\0");
        let summary = summaries.get(key);
        if (!summary) {
          const samples = [...ids].flatMap((id) => byAccount.get(id) ?? []);
          if (!samples.length) continue;
          summary = summarizeProviderUsage(provider, samples, now, ids);
          summaries.set(key, summary);
        }
        if (summary.forecasts.length || summary.performance.length)
          result.set(provider.instanceId, summary);
      }
      yield* publish(result);
    });
    yield* forkParked(
      Stream.merge(Stream.merge(changes, identities), Stream.make(null)).pipe(
        Stream.groupedWithin(96, "150 millis"),
        Stream.runForEach((batch) =>
          refresh(batch).pipe(
            Effect.catchCause(() => Effect.logWarning("Could not refresh provider usage history")),
          ),
        ),
        Effect.catchCause(() => Effect.logWarning("Provider usage history stream stopped")),
      ),
    );
  }),
);
