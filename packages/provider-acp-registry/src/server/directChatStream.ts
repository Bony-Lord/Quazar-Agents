export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function textParts(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => {
      const { type, text } = record(part);
      return (type === "text" || type === "output_text") && typeof text === "string" ? text : "";
    })
    .join("");
}

export type ChatStreamSink = {
  readonly signal: AbortSignal | undefined;
  readonly notify: ((text: string) => void | Promise<void>) | undefined;
};

// An SSE event may span several reads, and a single read may contain many
// events. Bound the wire data separately from the text retained in history.
async function* eventData(body: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  signal?.addEventListener("abort", cancel, { once: true });
  let pending = "";
  let bytes = 0;
  let fields: string[] = [];
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      bytes += value?.byteLength ?? 0;
      if (bytes > 32 * 1024 * 1024) return;
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split(/\r\n|\n|\r(?!$)/u);
      pending = lines.pop() ?? "";
      if (done && pending) lines.push(pending.replace(/\r$/u, ""));
      if (pending.length > 2 * 1024 * 1024) return;
      for (const line of lines) {
        if (line === "" && fields.length) {
          yield fields.join("\n");
          fields = [];
        } else if (line.startsWith("data:")) {
          fields.push(line.slice(line[5] === " " ? 6 : 5));
        }
      }
      if (done) {
        if (fields.length) yield fields.join("\n");
        break;
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

/** Adapt just choice zero to the same finish checks as a JSON response.
 * A dropped connection never implies success. Never forward provider
 * diagnostics, reasoning, tool arguments or a different choice as text. */
export async function readChatStream(
  body: ReadableStream<Uint8Array>,
  sink?: ChatStreamSink,
): Promise<Record<string, unknown>> {
  let text = "";
  let finish: string | null = null;
  let failure: unknown;
  const events = eventData(body, sink?.signal);
  try {
    for await (const data of events) {
      sink?.signal?.throwIfAborted();
      if (!data.trim()) continue;
      if (data.trim() === "[DONE]") {
        finish = "stop";
        break;
      }
      const payload = record(JSON.parse(data));
      if (payload.error != null) {
        failure = record(payload.error).code;
        break;
      }
      // Some gateways end with a status-only chunk followed by [DONE].
      // That marker closes the stream even when generation was interrupted.
      const detail = record(payload.incomplete_details).reason;
      const interrupted =
        detail === "content_filter" || detail === "max_output_tokens"
          ? detail
          : ["incomplete", "failed", "cancelled"].includes(String(payload.status))
            ? "error"
            : null;
      if (!Array.isArray(payload.choices)) {
        if (interrupted) {
          finish = interrupted;
          break;
        }
        if (payload.usage != null) continue;
        break;
      }
      const choice = payload.choices.map(record).find((c) => (c.index ?? 0) === 0);
      if (!choice) {
        if (!interrupted) continue;
        finish = interrupted;
        break;
      }
      const delta = record(choice.delta);
      if (
        (Array.isArray(delta.tool_calls)
          ? delta.tool_calls.length > 0
          : delta.tool_calls != null) ||
        delta.function_call != null
      ) {
        finish = "tool_calls";
        break;
      }
      const reason = choice.finish_reason;
      if (
        interrupted === "content_filter" ||
        (typeof reason === "string" && ["content_filter", "safety", "blacklist"].includes(reason))
      ) {
        finish = "content_filter";
        break;
      }
      const chunk = textParts(delta.content) || textParts(choice.text);
      if (chunk) {
        if (text.length + chunk.length > 4 * 1024 * 1024) break;
        await sink?.notify?.(chunk);
        sink?.signal?.throwIfAborted();
        // A failed consumer may already have displayed the chunk. Never
        // replay an unacknowledged write via the non-streaming fallback.
        text += chunk;
      }
      if (interrupted && !["length", "max_tokens", "max_output_tokens"].includes(String(reason))) {
        finish = interrupted;
        break;
      }
      if (reason != null && reason !== "") {
        finish = typeof reason === "string" ? reason : "error";
        break;
      }
    }
  } catch {
    // Includes transport errors and malformed/truncated UTF-8 or JSON.
    sink?.signal?.throwIfAborted();
  }
  return {
    choices: [{ message: { content: text }, finish_reason: finish }],
    ...((!text && typeof failure === "string") || failure === "content_filter"
      ? { error: { code: failure } }
      : {}),
  };
}
