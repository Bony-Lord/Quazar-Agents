import type {
  ChatAttachment,
  ModelSelection,
  OrchestrationV2ThreadProjection,
  ThreadTokenUsageSnapshot,
  OrchestrationV2ContextHandoff,
  OrchestrationV2HistoricalMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";

import * as Config from "effect/Config";

export const DEFAULT_HANDOFF_TOKEN_CAP = 16_000;
const HANDOFF_BYTE_CAP = 64_000;
export const handoffTokenCapConfig = Config.Int("T3CODE_CONTEXT_HANDOFF_TOKEN_CAP").pipe(
  Config.withDefault(DEFAULT_HANDOFF_TOKEN_CAP),
  Config.map((value) => Math.max(1_024, Math.min(HANDOFF_BYTE_CAP, value))),
);

// Only accepted roots with matching native identity count; row reuse must not revive old usage.
export function latestNativeContextUsage(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts" | "runs">,
  providerThread: OrchestrationV2ProviderThread,
) {
  const nativeId = providerThread.nativeThreadRef?.nativeId;
  if (nativeId === undefined) return undefined;
  const attempts = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  let latest:
    | {
        usage: ThreadTokenUsageSnapshot;
        modelSelection: ModelSelection;
        reportedAt: string;
      }
    | undefined;
  for (const turn of projection.providerTurns) {
    if (
      turn.providerThreadId !== providerThread.id ||
      turn.runAttemptId === null ||
      !turn.tokenUsage
    )
      continue;
    const attempt = attempts.get(turn.runAttemptId);
    if (
      attempt?.nativeThreadId !== nativeId ||
      attempt.providerThreadId !== providerThread.id ||
      attempt.rootNodeId !== turn.nodeId
    )
      continue;
    const run = runs.get(attempt.runId);
    if (!run || (latest && latest.reportedAt >= turn.tokenUsage.updatedAt)) continue;
    latest = {
      usage: {
        usedTokens: turn.tokenUsage.usedTokens,
        ...(turn.tokenUsage.maxTokens != null && turn.tokenUsage.maxTokens > 0
          ? { maxTokens: turn.tokenUsage.maxTokens }
          : {}),
      },
      modelSelection: run.modelSelection,
      reportedAt: turn.tokenUsage.updatedAt,
    };
  }
  return latest;
}

/** Native occupancy survives selection changes; the previous model window and compaction threshold do not. */
export function contextUsageForHandoff(input: {
  readonly sameNativeThread: boolean;
  readonly sameSelection: boolean;
  readonly reuseTelemetry: boolean;
  readonly previousUsage: ThreadTokenUsageSnapshot | null | undefined;
  readonly knownModelWindow?: number | undefined;
}): ThreadTokenUsageSnapshot | null {
  if (!input.sameNativeThread || input.previousUsage == null) return null;
  if (input.sameSelection) return input.previousUsage;
  const reportedMax =
    input.previousUsage.maxTokens != null && input.previousUsage.maxTokens > 0
      ? input.previousUsage.maxTokens
      : undefined;
  const maxTokens = input.reuseTelemetry ? reportedMax : (input.knownModelWindow ?? reportedMax);
  return {
    usedTokens: input.previousUsage.usedTokens,
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

export function attachmentTokenAllowance(attachments: ReadonlyArray<ChatAttachment>): number {
  // Without image metadata, estimate 8k tokens; original-resolution/custom models may exceed this.
  // https://developers.openai.com/api/docs/guides/image-cost-calculator
  // https://platform.claude.com/docs/en/build-with-claude/vision
  return attachments.reduce(
    (sum, attachment) => sum + (attachment.type === "image" ? 8_192 : 4_096),
    0,
  );
}

// Stored history is mostly prose and tool output, about four UTF-8 bytes per token.
export function estimateTextTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text) / 4);
}

// One UTF-8 byte per token keeps the new turn and imported history pessimistic.
export function handoffBudget(input: {
  readonly tokenCap: number;
  readonly userText: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly nativeContextEstimate: number;
  readonly modelContextWindow?: number | undefined;
}): number {
  const usage = input.providerThread.contextUsage;
  const window = Math.min(
    input.modelContextWindow ?? usage?.maxTokens ?? 128_000,
    usage?.maxTokens ?? Infinity,
    usage?.autoCompactThreshold ?? Infinity,
  );
  const native = usage?.usedTokens ?? input.nativeContextEstimate;
  const current =
    Buffer.byteLength(JSON.stringify(input.userText)) + attachmentTokenAllowance(input.attachments);
  // Small windows would otherwise reserve all of themselves for work.
  const workReserve = Math.min(Math.max(16_000, Math.ceil(window / 4)), Math.ceil(window / 2));
  return Math.max(
    0,
    Math.min(
      input.tokenCap,
      // Cap imported history only; adapters own attachment transport limits.
      HANDOFF_BYTE_CAP,
      window - native - current - workReserve,
    ),
  );
}

export function historicalMessage(
  item: OrchestrationV2TurnItem,
): OrchestrationV2HistoricalMessage | null {
  let text: string;
  switch (item.type) {
    case "user_message":
    case "assistant_message":
      text = item.text;
      break;
    case "command_execution": {
      const output = item.output ?? "";
      text = [
        `Command: ${item.input}`,
        `Exit code: ${item.exitCode ?? "unknown"}`,
        output.length <= 2400
          ? output
          : `${output.slice(0, 800)}\n[Output excerpt; read the source item for the full log.]\n${output.slice(-1200)}`,
      ].join("\n");
      break;
    }
    case "error":
      text = item.failure.message;
      break;
    case "run_interrupt_result":
      text = item.message;
      break;
    case "file_change":
      text = `File change: ${item.changes?.length ? item.changes.map((change) => change.path).join(", ") : item.fileName}`;
      break;
    case "proposed_plan":
      text = item.markdown;
      break;
    default:
      return null;
  }
  return {
    role: item.type === "user_message" ? "user" : "assistant",
    text,
    threadId: item.threadId,
    runId: item.runId,
    itemId: item.id,
    providerThreadId: item.providerThreadId,
    status: item.status,
    kind: item.type,
  };
}

function renderHistoricalMessage(message: OrchestrationV2HistoricalMessage): string {
  return `[Historical ${message.role}; ${message.kind}; thread=${message.threadId}; item=${message.itemId}; status=${message.status}${message.runStatus === undefined ? "" : `; run-status=${message.runStatus}`}${message.excerpt ? "; partial" : ""}]\n${message.text}`;
}

export function historyResponseItems(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
) {
  return [
    { type: "message", role: "user", content: [{ type: "input_text", text: context }] },
    ...messages.map((message) => ({
      type: "message",
      role: message.role,
      content: [
        {
          type: message.role === "user" ? "input_text" : "output_text",
          text: renderHistoricalMessage(message),
        },
      ],
    })),
  ];
}

export function renderHistory(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
): string {
  return [context, ...messages.map(renderHistoricalMessage)].join("\n\n");
}

const jsonByteLength = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function historyCost(
  messages: ReadonlyArray<OrchestrationV2HistoricalMessage>,
  context: string,
): number {
  return (
    Math.max(
      jsonByteLength(historyResponseItems(messages, context)),
      jsonByteLength(renderHistory(messages, context)),
    ) + 256
  );
}

// Full omitted IDs remain in handoff metadata. Only recent references need prompt space.
const MAX_LISTED_OMITTED_ITEMS = 4;

function messageCost(message: OrchestrationV2HistoricalMessage) {
  return Math.max(
    jsonByteLength(historyResponseItems([message], "")[1]) + 1,
    jsonByteLength(renderHistoricalMessage(message)) + 4,
  );
}

function fitHistoryAnchor(message: OrchestrationV2HistoricalMessage, budget: number) {
  if (message.text.length <= budget && messageCost(message) <= budget) return message;
  const marker = "\n[… middle omitted, recover by item ID …]\n";
  let low = 32;
  let high = Math.min(message.text.length - 1, budget);
  let result: OrchestrationV2HistoricalMessage | undefined;
  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    const head = Math.floor(length / 3);
    const text =
      message.text.slice(0, head).replace(/[\uD800-\uDBFF]$/, "") +
      marker +
      message.text.slice(head - length).replace(/^[\uDC00-\uDFFF]/, "");
    const candidate = { ...message, text, excerpt: true as const };
    if (messageCost(candidate) <= budget) {
      result = candidate;
      low = length + 1;
    } else high = length - 1;
  }
  return result;
}

export function selectHistory(input: {
  readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
  readonly coverage: string;
  readonly omittedItems?: number;
  readonly omittedItemIds?: ReadonlyArray<string>;
  readonly budget: number;
}) {
  const messages = input.messages;
  const selected = new Map<number, OrchestrationV2HistoricalMessage>();
  const partialIds = new Set<string>(
    messages.filter((message) => message.excerpt).map((message) => message.itemId),
  );
  const priorOmittedIds = (input.omittedItemIds ?? []).filter((id) => !partialIds.has(id));
  const omittedList = (ids: ReadonlyArray<string>, total: number) =>
    ids.length === 0
      ? ""
      : ` Omitted item IDs, newest last: ${ids.join(", ")}.${total > ids.length ? ` ${total - ids.length} older omitted items are not listed.` : ""}`;
  const priorDuplicates = (input.omittedItemIds?.length ?? 0) - priorOmittedIds.length;
  const maxOmitted = Math.max(0, (input.omittedItems ?? 0) - priorDuplicates) + messages.length;
  // Reserve room for the widest IDs so the final list cannot exceed it; cap it at an eighth of the budget.
  const widestIds = [...priorOmittedIds, ...messages.map((message) => message.itemId)]
    .toSorted((a, b) => b.length - a.length)
    .slice(0, MAX_LISTED_OMITTED_ITEMS);
  while (
    widestIds.length > 0 &&
    jsonByteLength(omittedList(widestIds, maxOmitted)) > input.budget / 8
  )
    widestIds.pop();
  const contextFor = (count: number, omitted: number, omittedIds: ReadonlyArray<string>) =>
    `${input.coverage}\nSelected ${count} items; omitted ${omitted} items.${omittedList(widestIds.length === 0 ? [] : omittedIds.slice(-widestIds.length), omitted)} Historical context only. Reconcile all unfinished user requests, oldest first, against later corrections and verified results. An extra request is not a reset. Never revive cancelled or finished work. Attachments and native state are not replayed.`;
  let remaining =
    input.budget -
    // Reserve both counters and the ID list at maximum width so the final context cannot exceed the budget.
    historyCost([], contextFor(messages.length, maxOmitted, widestIds));
  const tryAdd = (index: number, anchorBudget?: number) => {
    const message = messages[index];
    const previous = selected.get(index);
    if (
      message === undefined ||
      (previous && (!previous.excerpt || message.excerpt || anchorBudget !== undefined))
    )
      return;
    const candidate =
      anchorBudget === undefined ? message : fitHistoryAnchor(message, anchorBudget);
    const previousCost = previous ? messageCost(previous) : 0;
    if (!candidate || candidate.text.length > remaining + previousCost) return;
    const cost = messageCost(candidate) - previousCost;
    if (cost > remaining) return;
    selected.set(index, candidate);
    remaining -= cost;
  };
  const anchors = [
    ...new Set([
      messages.findLastIndex((message) => message.role === "user"),
      messages.length - 1,
      messages.findLastIndex((message) => message.kind === "assistant_message"),
    ]),
  ].filter((index) => index >= 0);
  const original = messages.findIndex((message) => message.role === "user");
  if (
    original >= 0 &&
    !anchors.includes(original) &&
    messages[original]!.text.length < remaining / 5 &&
    messageCost(messages[original]!) <= remaining / 5
  )
    anchors.push(original);
  // A steering restart reuses the run ID but replaces the main message pointer.
  // Reserve space for its earlier instructions and failed turns before tool output.
  // Never rely on a terminal run status alone as authorization to redo its work.
  const earlier: number[] = [];
  const other: number[] = [];
  const lastUserRun = messages[anchors[0] ?? -1]?.runId;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (
      message.role !== "user" ||
      anchors.includes(index) ||
      message.runStatus === "rolled_back" ||
      message.runStatus === "cancelled" ||
      message.runStatus === "queued" ||
      !message.text.trim() ||
      message.text.trimStart().startsWith("/")
    )
      continue;
    if (
      (lastUserRun != null && message.runId === lastUserRun) ||
      (message.runStatus !== undefined && message.runStatus !== "completed")
    ) {
      earlier.push(index);
    } else other.push(index);
  }
  const reserve = earlier.length + other.length === 0 ? 0 : Math.floor(remaining * 0.4);
  // Fit short anchors first so a large log cannot crowd out the latest decision.
  const costs = new Map(
    anchors.map((index) => {
      const message = messages[index]!;
      return [index, message.text.length > remaining ? Infinity : messageCost(message)];
    }),
  );
  anchors.sort((a, b) => costs.get(a)! - costs.get(b)!);
  for (const [position, index] of anchors.entries()) {
    const allowance = Math.floor((remaining - reserve) / (anchors.length - position));
    tryAdd(index, Math.max(Math.min(remaining, 480), allowance));
  }
  // Give short middle requests a chance before a single large paste. Unused space
  // upgrades excerpts to whole messages in the final pass, in priority order.
  for (const group of [earlier, other]) {
    for (const [position, index] of group.entries()) {
      if (remaining < 100) break;
      tryAdd(
        index,
        Math.min(remaining, Math.max(640, Math.floor(remaining / (group.length - position)))),
      );
    }
  }
  for (const index of anchors) tryAdd(index);
  tryAdd(original);
  for (let index = messages.length - 1; index >= 0; index--) tryAdd(index);
  const omittedItemIds = messages
    .filter((_, index) => !selected.has(index) || selected.get(index)?.excerpt)
    .map((message) => message.itemId);
  const ordered = [...selected].sort(([a], [b]) => a - b).map(([, message]) => message);
  const complete = ordered.filter((message) => !message.excerpt).length;
  const omittedItems = maxOmitted - complete;
  return {
    messages: ordered,
    omittedItemIds,
    context: contextFor(complete, maxOmitted - complete, [...priorOmittedIds, ...omittedItemIds]),
    omittedItems,
  };
}

export function handoffCoverage(input: {
  readonly threadId: string;
  readonly coveredRunOrdinals: OrchestrationV2ContextHandoff["coveredRunOrdinals"];
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
}): string {
  return [
    `Provider context handoff. Thread: ${input.threadId}. Covered app runs: ${input.coveredRunOrdinals.from}-${input.coveredRunOrdinals.to}.`,
    `Source item range: ${input.items.at(0)?.id ?? "none"} through ${input.items.at(-1)?.id ?? "none"}.`,
    `Recover missing text if needed via t3_thread_read({threadId:"${input.threadId}",view:"activity",itemId:"<item ID>",maxCharsPerItem:4000}). For partial items use the item's thread and nextTextOffset as textOffset. No tool calls are replayed.`,
  ].join("\n");
}
