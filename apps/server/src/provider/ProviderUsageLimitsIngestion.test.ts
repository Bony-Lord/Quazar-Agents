import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { readUsageObservations } from "./ProviderUsageLimitsIngestion.ts";

it.effect(
  "uses bounded persisted root runs, including activity from other chats, without reading message bodies into a provider snapshot",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = Date.parse("2026-12-25T13:00:00Z");
      const at = "2026-12-25T12:50:00.000Z";
      const old = "2026-11-25T12:50:00.000Z";
      for (const [idx, status] of [
        "completed",
        "failed",
        "waiting",
        "completed",
        "cancelled",
      ].entries()) {
        const run = "r" + idx,
          thread = "t" + idx,
          date = idx === 3 ? old : at;
        const payload = {
          modelSelection: { instanceId: "codex", model: "gpt-test" },
          rootNodeId: "root",
          userMessageId: "u" + idx,
          startedAt: date,
        };
        yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,completed_at,payload_json)
      VALUES(${run},${thread},1,'codex','codex',${status},${date},${status === "waiting" ? null : date},${JSON.stringify(payload)})`;
        yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,role,streaming,created_at,updated_at,payload_json,search_text)
      VALUES(${"u" + idx},${thread},'user',0,${at},${at},'{}','Fix the tests for PRIVATE_PROJECT')`;
      }
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts(attempt_id,thread_id,run_id,attempt_ordinal,root_node_id,provider,provider_instance_id,provider_thread_id,status,payload_json) VALUES('a','t0','r0',1,'root','codex','codex','pt','completed','{}')`;
      for (const [i, node] of ["root", "child", "root"].entries()) {
        const usage = {
          turnTokenUsage: { inputTokens: 100, outputTokens: 20, usageStatus: "complete" },
        };
        yield* sql`INSERT INTO orchestration_v2_projection_provider_turns(provider_turn_id,thread_id,provider_thread_id,node_id,run_attempt_id,ordinal,status,payload_json)
      VALUES(${"p" + i},'t0','pt',${node},'a',${i + 1},'completed',${JSON.stringify(usage)})`;
      }
      for (const [i, node] of ["root", "child"].entries()) {
        const failure = {
          class: "usage_limit",
          message: node === "root" ? "Rate limit reached" : "Model-specific quota",
          code: null,
          retryable: false,
          resetAt: "2026-12-25T16:00:00.000Z",
        };
        yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,run_id,node_id,ordinal,type,status,updated_at,payload_json)
      VALUES(${"err" + i},'t1','r1',${node},${i + 1},'error','failed',${at},${JSON.stringify({ failure })})`;
      }
      const rows = yield* readUsageObservations(now);
      expect(rows).toHaveLength(3);
      expect(JSON.stringify(rows)).not.toContain("PRIVATE_PROJECT");
      expect(rows.find((r) => r.id === "r0")).toMatchObject({
        instanceId: "codex",
        model: "gpt-test",
        tokens: 240,
        task: "code",
      });
      expect(rows.find((r) => r.id === "r1")).toMatchObject({
        scope: "account",
        blockedReason: "usage_limit",
        resetAt: Date.parse("2026-12-25T16:00:00Z"),
      });
      expect(rows.find((r) => r.id === "r2")?.active).toBe(true);
      yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed',completed_at=${at} WHERE run_id='r2'`;
      const changed = yield* readUsageObservations(now, ["r2"]);
      expect(changed).toHaveLength(1);
      expect(changed[0]?.active).toBe(false);
      expect(yield* readUsageObservations(now + 8 * 86400000)).toEqual([]);
    }).pipe(
      Effect.provide(SqlitePersistence.layerMemory.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
);
