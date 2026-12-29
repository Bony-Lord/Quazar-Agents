/** Quazar Agents contracts for on-demand agent history alongside the agentSessions importer. */
import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** WebSocket method names kept on the `orchestration.*` namespace for wire compatibility. */
export const QAGENTS_ORCHESTRATION_WS_METHODS = {
  getAgentHistory: "orchestration.getAgentHistory",
} as const;

/** Provider history is read on demand, independently of retained thread activities. */
export const OrchestrationGetAgentHistoryInput = Schema.Struct({
  threadId: ThreadId,
  agentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  offset: NonNegativeInt,
  view: Schema.optional(Schema.Literals(["recent-tools", "latest"])),
});
export type OrchestrationGetAgentHistoryInput = typeof OrchestrationGetAgentHistoryInput.Type;

export const AgentHistoryEntry = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["tool", "file-edit", "assistant", "user", "reasoning"]),
  title: Schema.String.check(Schema.isMaxLength(500)),
  detail: Schema.String.check(Schema.isMaxLength(8000)),
  truncated: Schema.Boolean,
});
export type AgentHistoryEntry = typeof AgentHistoryEntry.Type;

export const OrchestrationGetAgentHistoryResult = Schema.Struct({
  status: Schema.Literals(["ready", "unavailable", "unsupported"]),
  entries: Schema.Array(AgentHistoryEntry).check(Schema.isMaxLength(50)),
  nextOffset: Schema.NullOr(NonNegativeInt),
  startOffset: Schema.optional(NonNegativeInt),
  message: Schema.NullOr(Schema.String),
});
export type OrchestrationGetAgentHistoryResult = typeof OrchestrationGetAgentHistoryResult.Type;

export class OrchestrationGetAgentHistoryError extends Schema.TaggedError<OrchestrationGetAgentHistoryError>()(
  "OrchestrationGetAgentHistoryError",
  { message: Schema.String },
) {}

export const QuazarOrchestrationRpcSchemas = {
  getAgentHistory: {
    input: OrchestrationGetAgentHistoryInput,
    output: OrchestrationGetAgentHistoryResult,
  },
} as const;
