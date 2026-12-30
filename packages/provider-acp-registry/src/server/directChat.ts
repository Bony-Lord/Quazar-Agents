import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import {
  DIRECT_CHAT_ENDPOINTS,
  REMOTE_GATEWAYS,
  gatewayModelIds,
  gatewayAccess,
  gatewayCatalogRows,
  verifiedFreeCatalogIds,
  type GatewayModelAccess,
  type ModelReplyCheck,
  isAnonymousFreeModel,
  isFreeOpenRouterModel,
  resolveApiEndpoint,
  type DirectChatApi,
} from "@t3tools/contracts";
import {
  directChatUsage,
  openRouterKeyUsage,
  retryAfterTime,
  type DirectChatUsageHandler,
} from "./directChatUsage.ts";
import { readChatStream, record, textParts, type ChatStreamSink } from "./directChatStream.ts";

type ChatMessage = { readonly role: "user" | "assistant"; readonly content: string };
type Turn = { readonly model: string; readonly messages: readonly ChatMessage[] };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Completion = (
  turn: Turn,
  signal?: AbortSignal,
  onReducedContext?: (accepted: readonly ChatMessage[]) => void,
  onChunk?: (text: string) => void | Promise<void>,
) => Promise<string>;

export const DIRECT_CHAT_FAILURE = {
  transport: -32007,
  emptyReply: -32422,
  accountQuota: -32428,
  rateLimit: -32429,
  contentFilter: -32451,
} as const;

class ChatFailure extends Schema.TaggedError<ChatFailure>()("DirectChatFailure", {
  code: Schema.Int,
  message: Schema.String,
  resetAt: Schema.optionalKey(Schema.String),
  modelLimit: Schema.optionalKey(Schema.Boolean),
  modelDenied: Schema.optionalKey(Schema.Boolean),
}) {}

// Keep partial output off the serialized error channel. Only the owning ACP
// session may deliver it as assistant text, before signalling the failed turn.
const partialReplies = new WeakMap<ChatFailure, { text: string; capped: boolean }>();
const REPLY_TIMEOUT_MS = 15 * 60_000;

const isChatFailure = Schema.is(ChatFailure);
const fail = (code: number, message: string, resetAt?: string, modelLimit = false): never => {
  throw new ChatFailure({
    code,
    message,
    ...(resetAt ? { resetAt } : {}),
    ...(modelLimit ? { modelLimit } : {}),
  });
};

async function readJson(response: Response) {
  return record(await readPayload(response));
}

async function readPayload(response: Response): Promise<unknown> {
  // A bad proxy can return an HTML login page, an arbitrary error or a huge body.
  const reader = response.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder();
  let total = 0,
    text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 4 * 1024 * 1024) return fail(-32603, "Слишком большой ответ API.");
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (isChatFailure(error)) throw error;
    return {};
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function post(
  fetcher: Fetch,
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal | undefined,
  timeout: number,
) {
  const deadline = AbortSignal.timeout(timeout);
  try {
    return await fetcher(url, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      credentials: "omit",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
  } catch {
    signal?.throwIfAborted();
    return fail(
      DIRECT_CHAT_FAILURE.transport,
      "Соединение с API прервано. Не удалось подтвердить отправку. Автоповтор отключён.",
    );
  }
}

export async function probeDirectChatUsage(
  api: DirectChatApi,
  key: string,
  signal: AbortSignal,
  fetcher: Fetch = globalThis.fetch,
) {
  const service = api.service;
  if (!key || (service !== "samp" && service !== "openrouter")) return undefined;
  const url = REMOTE_GATEWAYS[service].url;
  if (api.baseUrl && api.baseUrl !== url) return undefined;
  const response = await fetcher(url + (service === "samp" ? "/models" : "/key"), {
    method: "GET",
    headers: { Authorization: "Bearer " + key, Accept: "application/json" },
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  const now = DateTime.toEpochMillis(DateTime.nowUnsafe());
  if (response.ok && service === "openrouter") {
    const data = (await readJson(response)).data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
    return openRouterKeyUsage(record(data), now);
  }
  await response.body?.cancel().catch(() => {});
  if (service !== "samp" || (!response.ok && response.status !== 429)) return undefined;
  return directChatUsage(
    response.headers,
    service,
    undefined,
    now,
    response.status === 429 ? retryAfterTime(response.headers.get("retry-after"), now) : undefined,
  );
}

/** Read metadata only. A successful GET is not proof that a completion would succeed. */
export async function probeChatModels(
  api: DirectChatApi,
  key: string | undefined,
  signal: AbortSignal,
  fetcher: Fetch = fetch,
  pinned?: readonly string[],
) {
  const { service } = api;
  if (service === "gigachat") throw Error("OAuth required.");
  const local = service === "loopback";
  const anonymous = service === "kilo" || service === "zen";
  const endpoint = resolveApiEndpoint(
    local ? "local-openai-compatible" : "remote-openai-compatible",
    local || anonymous ? "custom" : service,
    api.baseUrl || (anonymous ? DIRECT_CHAT_ENDPOINTS[service] : undefined),
  );
  if (
    !endpoint.ok ||
    (anonymous && endpoint.endpoint.baseUrl !== DIRECT_CHAT_ENDPOINTS[service]) ||
    (!local && !anonymous && !key)
  )
    throw Error("Invalid API endpoint or missing credential.");
  const base = endpoint.endpoint.baseUrl;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (!local && !anonymous && key) headers.Authorization = "Bearer " + key;
  const get = (path: string, abort: AbortSignal) =>
    fetcher(base + path, {
      method: "GET",
      headers,
      redirect: "error",
      credentials: "omit",
      signal: abort,
    });
  const result = new Map<string, GatewayModelAccess>();
  let path = "/models";
  if (pinned?.length && !anonymous && service !== "openrouter-free") {
    for (const id of gatewayModelIds(pinned)) result.set(id, "unknown");
  } else {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    let response = await get(path, timeout);
    if (response.status === 404 || response.status === 405) {
      await response.body?.cancel().catch(() => {});
      path = "/model";
      response = await get(path, timeout);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Error("Model catalog HTTP " + response.status);
    }
    const rows = gatewayCatalogRows(await readPayload(response));
    const verified =
      anonymous || service === "openrouter-free"
        ? verifiedFreeCatalogIds(service, rows)
        : undefined;
    const included = pinned?.length ? new Set(pinned) : undefined;
    for (const row of rows) {
      if ((included && !included.has(row.id)) || (verified && !verified.has(row.id))) continue;
      result.set(row.id, gatewayAccess(row));
    }
    // A real catalog with no verified offers must retire old free entries.
    // Transport errors and malformed catalogs still leave the previous list intact.
    if (verified && rows.length && !result.size) return result;
  }
  if (!result.size) throw Error("No valid models in API catalog.");
  const pending = Array.from(result)
    .filter(([, state]) => state === "unknown")
    .map(([id]) => id);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  let next = 0;
  let throttled = false;
  async function check() {
    while (!deadline.aborted && !throttled && next < pending.length) {
      const id = pending[next++]!;
      try {
        const response = await get(
          path + "/" + encodeURIComponent(id),
          AbortSignal.any([deadline, AbortSignal.timeout(3500)]),
        );
        const payload = await readJson(response);
        const info = record(payload.data ?? payload);
        const code = record(payload.error).code;
        if (response.status === 429) {
          throttled = true;
          if (code === "model_rate_limit_exceeded") result.set(id, "limited");
        } else if (
          (response.status === 403 && (service !== "samp" || Object.keys(payload).length > 0)) ||
          code === "model_not_found" ||
          code === "model_not_allowed"
        ) {
          result.set(id, "denied");
        } else if (response.ok && (info.id ?? info.model) === id) {
          const access = gatewayAccess(info);
          result.set(id, access === "unknown" ? "reachable" : access);
        }
        // Unimplemented detail endpoints often return 404, HTML or the entire list.
      } catch {
        signal.throwIfAborted();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, check));
  signal.throwIfAborted();
  return result;
}

// Accept text-bearing response shapes. In particular, reasoning-only output
// is not a user-visible reply and must not enter the history of the next turn.
function completionText(payload: Record<string, unknown>, choice: Record<string, unknown>): string {
  const chat = textParts(record(choice.message).content) || textParts(choice.text);
  if (chat.trim()) return chat;
  if (typeof payload.output_text === "string") return payload.output_text;
  if (!Array.isArray(payload.output)) return "";
  return payload.output
    .map((part) => {
      const row = record(part);
      return row.type === "message" && (row.role == null || row.role === "assistant")
        ? textParts(row.content)
        : "";
    })
    .join("");
}

// Only modify a request when the provider explicitly rejected it before
// generation. A proxy error, partial result or policy decision is final.
function correctionForRejection(payload: Record<string, unknown>) {
  if (
    payload.usage != null ||
    payload.choices != null ||
    payload.output != null ||
    payload.output_text != null ||
    payload.id != null
  )
    return;
  const error = record(payload.error);
  const code = error.code ?? error.type;
  if (
    code === "context_length_exceeded" ||
    code === "context_window_exceeded" ||
    code === "prompt_too_long"
  )
    return "context";
  if (code === "unsupported_parameter" || code === "unknown_parameter") {
    if (error.param === "stream") return "stream";
    if (error.param === "max_tokens") return "probe-cap";
  }
  return;
}

async function answer(
  response: Response,
  service: DirectChatApi["service"],
  model: string,
  onUsage?: DirectChatUsageHandler,
  now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
  decoded?: Record<string, unknown>,
  stream?: ChatStreamSink,
) {
  const blocked = response.status === 429 || response.status === 402;
  const retryAt = blocked ? retryAfterTime(response.headers.get("retry-after"), now) : undefined;
  const report = directChatUsage(response.headers, service, model, now, retryAt);
  if (onUsage && report.windows.length && (response.ok || blocked)) {
    // A disconnected observer must not turn a completed request into a retry.
    await Promise.resolve()
      .then(() => onUsage(report))
      .catch(() => {});
  }
  const isStream =
    response.ok && /^text\/event-stream(?:;|$)/iu.test(response.headers.get("content-type") ?? "");
  const payload =
    decoded ??
    (isStream && response.body
      ? await readChatStream(response.body, stream)
      : await readJson(response));
  const code = record(payload.error).code;
  const choice = record(Array.isArray(payload.choices) ? payload.choices[0] : undefined);
  if (response.status === 401) return fail(-32401, "HTTP 401. Требуется действующий ключ API.");
  if (
    [400, 403, 404].includes(response.status) &&
    [
      "model_not_allowed",
      "model_not_found",
      "unsupported_model",
      "unknown_model",
      "model_not_available",
      "subscription_required",
    ].includes(String(code))
  ) {
    throw new ChatFailure({
      code: -32403,
      modelDenied: true,
      message:
        code === "subscription_required"
          ? "HTTP 403. Для этой модели требуется действующая подписка у провайдера."
          : "Модель недоступна на этом аккаунте. Обновите список моделей.",
    });
  }
  if (
    ["blacklist", "content_filter", "safety"].includes(String(choice.finish_reason)) ||
    code === "content_filter"
  )
    return fail(
      DIRECT_CHAT_FAILURE.contentFilter,
      "The provider's content filter stopped the request.",
    );
  if (response.status === 403)
    return fail(-32403, "HTTP 403. The provider denied access to this API or model.");
  if (blocked || code === "PROMOTION_MODEL_LIMIT_REACHED") {
    const exhausted = report.windows.filter((window) => window.apiQuota?.remaining === 0);
    const accountQuota =
      response.status === 402 ||
      code === "insufficient_quota" ||
      exhausted.some((window) => !window.modelIds);
    const modelLimit =
      !accountQuota &&
      (code === "PROMOTION_MODEL_LIMIT_REACHED" ||
        code === "model_rate_limit_exceeded" ||
        exhausted.some((window) => window.modelIds?.includes(model)));
    const resetAt =
      retryAt ??
      exhausted
        .flatMap((w) => (w.resetsAt && Boolean(w.modelIds) === modelLimit ? [w.resetsAt] : []))
        .sort()
        .at(-1);
    return fail(
      accountQuota ? DIRECT_CHAT_FAILURE.accountQuota : DIRECT_CHAT_FAILURE.rateLimit,
      code === "PROMOTION_MODEL_LIMIT_REACHED"
        ? "Free model quota reached."
        : `HTTP ${response.status}. ${accountQuota ? "Account quota reached." : "Rate limit reached."}`,
      resetAt,
      modelLimit,
    );
  }
  if (response.status === 400 && correctionForRejection(payload) === "context")
    return fail(
      -32602,
      "HTTP 400. Запрос превышает окно контекста. Сократите вложенный текст или выберите модель с большим контекстом.",
    );
  if (response.status === 503)
    return fail(
      DIRECT_CHAT_FAILURE.transport,
      "HTTP 503. Модель " +
        model +
        " временно недоступна на этом сервере. Попробуйте другую модель или повторите позже.",
    );
  if ([408, 504, 524].includes(response.status))
    return fail(
      DIRECT_CHAT_FAILURE.transport,
      "HTTP " +
        response.status +
        ". Истекло время ожидания ответа API. Запрос мог быть отправлен. Автоповтор отключён.",
    );
  if (!response.ok)
    return fail(
      -32603,
      "API вернул HTTP " + response.status + ". Проверьте адрес, параметры и размер запроса.",
    );
  const text = completionText(payload, choice);
  const reason = choice.finish_reason;
  const detail = record(payload.incomplete_details).reason;
  const capped =
    reason === "length" ||
    reason === "max_tokens" ||
    reason === "max_output_tokens" ||
    detail === "max_output_tokens";
  const { tool_calls, function_call } = record(choice.message);
  const toolsPending =
    (Array.isArray(tool_calls) ? tool_calls.length > 0 : tool_calls != null) ||
    function_call != null ||
    reason === "tool_calls" ||
    reason === "function_call";
  // Some compatible gateways omit finish_reason in complete JSON envelopes.
  // An explicit null, unknown stop code or outstanding tool request is not a
  // completed answer. A stream without a terminal event carries null.
  const complete =
    reason === undefined ||
    reason === "stop" ||
    reason === "end_turn" ||
    reason === "stop_sequence" ||
    reason === "eos" ||
    reason === "completed";
  if (detail === "content_filter")
    return fail(
      DIRECT_CHAT_FAILURE.contentFilter,
      "The provider's content filter stopped the request.",
    );
  if (!text.trim() && capped)
    return fail(
      DIRECT_CHAT_FAILURE.emptyReply,
      "Модель исчерпала лимит ответа до выдачи текста. Увеличьте лимит ответа или выберите другую модель.",
    );
  if (
    capped ||
    !complete ||
    toolsPending ||
    payload.error != null ||
    (payload.status !== undefined &&
      ["incomplete", "failed", "cancelled", "in_progress", "queued"].includes(
        String(payload.status),
      ))
  ) {
    const error = new ChatFailure({
      code: DIRECT_CHAT_FAILURE.transport,
      message: capped
        ? "Достигнут лимит ответа. Попросите продолжить с последней строки."
        : "API не подтвердил завершение ответа. Автоповтор отключён.",
    });
    if (text.trim() && !payload.error && !toolsPending) partialReplies.set(error, { text, capped });
    throw error;
  }
  if (!text.trim()) return fail(DIRECT_CHAT_FAILURE.emptyReply, "API не вернул текстовый ответ.");
  return text;
}

/** A renewable personal token lives only in the owning provider session. */
export function createGigaChat(input: {
  key: string;
  fetch?: Fetch;
  onUsage?: DirectChatUsageHandler;
  now?: () => number;
}): Completion {
  const now = input.now ?? Date.now;
  const fetcher = input.fetch ?? globalThis.fetch;
  let bearer = "";
  let expires = 0;
  let queue = Promise.resolve();
  const complete: Completion = async (turn, signal) => {
    signal?.throwIfAborted();
    if (!input.key) return fail(-32401, "Нужен ключ авторизации GigaChat API.");
    for (let i = 0; i < 2; i++) {
      if (!bearer || expires < now() + 60000) {
        const token = await post(
          fetcher,
          "https://ngw.devices.sberbank.ru:9443/api/v2/oauth",
          {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            RqUID: SecureRandom.uuidV4Unsafe(),
            Authorization: "Basic " + input.key,
          },
          "scope=GIGACHAT_API_PERS",
          signal,
          20000,
        );
        const data = await readJson(token);
        if (!token.ok || typeof data.access_token !== "string" || !data.access_token)
          return fail(
            -32401,
            "GigaChat не выдал токен. Проверьте личный ключ и доступность сервиса.",
          );
        bearer = data.access_token;
        const timestamp = Number(data.expires_at);
        expires = Number.isFinite(timestamp)
          ? timestamp < 1e12
            ? timestamp * 1000
            : timestamp
          : now() + 25 * 60000;
      }
      const response = await post(
        fetcher,
        DIRECT_CHAT_ENDPOINTS.gigachat + "/chat/completions",
        { "Content-Type": "application/json", Authorization: "Bearer " + bearer },
        JSON.stringify({ ...turn, stream: false }),
        signal,
        REPLY_TIMEOUT_MS,
      );
      if (response.status !== 401 || i > 0)
        return answer(response, "gigachat", turn.model, input.onUsage, now());
      await response.body?.cancel().catch(() => {});
      bearer = "";
    }
    return fail(-32401, "GigaChat не принял ключ.");
  };
  return (turn, signal) => {
    const operation = queue.then(() => complete(turn, signal));
    queue = operation.then(
      () => {},
      () => {},
    );
    return operation;
  };
}

export function createChatCompletion(
  input: DirectChatApi & {
    key?: string;
    fetch?: Fetch;
    onUsage?: DirectChatUsageHandler;
    checkOnly?: boolean;
  },
): Completion {
  const { service, key } = input;
  if (service === "gigachat") return createGigaChat({ ...input, key: key ?? "" });
  const withoutStream = new Set<string>();
  return async (turn, signal, onReducedContext, onChunk) => {
    const anonymous = service === "zen" || service === "kilo";
    const local = service === "loopback";
    const endpoint = resolveApiEndpoint(
      local ? "local-openai-compatible" : "remote-openai-compatible",
      local || anonymous ? "custom" : service,
      input.baseUrl || (anonymous ? DIRECT_CHAT_ENDPOINTS[service] : undefined),
    );
    if (
      !endpoint.ok ||
      (anonymous && endpoint.endpoint.baseUrl !== DIRECT_CHAT_ENDPOINTS[service]) ||
      (anonymous && !isAnonymousFreeModel(service, turn.model)) ||
      (service === "openrouter-free" && !isFreeOpenRouterModel(turn.model)) ||
      gatewayModelIds([turn.model])[0] !== turn.model
    )
      return fail(-32602, "Неподходящий адрес API или модель.");
    if (!anonymous && !local && !key) return fail(-32401, "Введите ключ API.");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (!anonymous && !local && key) headers.Authorization = "Bearer " + key;
    const messages = turn.messages;
    if (
      !Array.isArray(messages) ||
      messages.at(-1)?.role !== "user" ||
      messages.some(
        (message) =>
          (message?.role !== "user" && message?.role !== "assistant") ||
          typeof message.content !== "string" ||
          !message.content.trim(),
      )
    ) {
      return fail(
        -32602,
        "Для отправки нужны непустые текстовые сообщения и последний запрос пользователя.",
      );
    }
    const stream =
      !input.checkOnly &&
      (service === "samp" ||
        (!!onChunk && (local || service === "custom" || service === "cliproxy")));
    const readReply = (response: Response) =>
      answer(response, service, turn.model, input.onUsage, undefined, undefined, {
        signal,
        notify: onChunk,
      });
    const send = (chat: readonly ChatMessage[], omitStream: boolean, cap = "max_tokens") => {
      signal?.throwIfAborted();
      return post(
        input.fetch ?? globalThis.fetch,
        endpoint.endpoint.baseUrl + "/chat/completions",
        headers,
        JSON.stringify({
          model: turn.model,
          messages: chat,
          ...(input.checkOnly ? { [cap]: 128 } : {}),
          ...(omitStream ? {} : { stream }),
        }),
        signal,
        REPLY_TIMEOUT_MS,
      );
    };
    const omitStream = withoutStream.has(turn.model);
    let response = await send(messages, omitStream);
    if (response.status === 400) {
      const payload = await readJson(response);
      const correction = correctionForRejection(payload);
      if (correction === "stream" && !omitStream) {
        response = await send(messages, true);
        if (response.ok) withoutStream.add(turn.model);
      } else if (correction === "probe-cap" && input.checkOnly) {
        response = await send(messages, omitStream, "max_completion_tokens");
      } else if (
        correction === "context" &&
        messages.length >= 3 &&
        messages.every(
          (message, index) => message.role === (index % 2 === 0 ? "user" : "assistant"),
        )
      ) {
        // Remove the oldest half of the completed pairs. Never shorten the
        // new instruction or an attached context handoff to fit a window.
        const reduced = messages.slice(2 * Math.ceil((messages.length - 1) / 4));
        const retry = await send(reduced, omitStream);
        const reply = readReply(retry);
        onReducedContext?.(reduced);
        return reply;
      } else {
        return answer(response, service, turn.model, input.onUsage, undefined, payload);
      }
    }
    return readReply(response);
  };
}

/** Only a user-confirmed, bounded probe may generate text. No thread,
 * transcript, tools or user prompt are passed. Stop at an account error. */
export async function checkModelReplies(
  input: {
    api: DirectChatApi;
    key: string | undefined;
    models: readonly string[];
    fetch?: Fetch;
    onUsage?: DirectChatUsageHandler;
  },
  signal: AbortSignal,
): Promise<readonly ModelReplyCheck[]> {
  const ids = gatewayModelIds(input.models);
  if (
    !ids.length ||
    input.models.length > 8 ||
    input.models.some((id) => !ids.includes(id)) ||
    input.api.service === "gigachat"
  )
    return fail(-32602, "Invalid model check.");
  const complete = createChatCompletion({
    ...input.api,
    ...(input.key ? { key: input.key } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
    ...(input.onUsage ? { onUsage: input.onUsage } : {}),
    checkOnly: true,
  });
  const result: ModelReplyCheck[] = [];
  const budget = AbortSignal.timeout(60_000);
  for (const id of ids) {
    signal.throwIfAborted();
    if (budget.aborted) break;
    try {
      await complete(
        { model: id, messages: [{ role: "user", content: "Respond only with OK." }] },
        AbortSignal.any([signal, budget, AbortSignal.timeout(20_000)]),
      );
      result.push({ id, status: "available" });
    } catch (error) {
      signal.throwIfAborted();
      const status = isChatFailure(error)
        ? error.code === -32401
          ? "auth"
          : error.modelDenied
            ? "denied"
            : error.modelLimit
              ? "limited"
              : error.code === DIRECT_CHAT_FAILURE.accountQuota ||
                  error.code === DIRECT_CHAT_FAILURE.rateLimit
                ? "quota"
                : error.code === DIRECT_CHAT_FAILURE.emptyReply
                  ? "empty"
                  : "unknown"
        : "unknown";
      result.push({ id, status });
      if (status === "auth" || status === "quota" || status === "unknown") break;
    }
  }
  return result;
}

interface History {
  model: string;
  messages: ChatMessage[];
  contextChars?: number;
  active?: AbortController;
}

// Strip only generated leading blocks from previous turns, never the active
// request, quoted examples, or arbitrary tags in the body of a message.
function historyContent(text: string) {
  return text.replace(
    /^(?:<(qagents|mt)_work_profile name="[^"\r\n]+">[\s\S]*?<\/\1_work_profile>\r?\n)+\r?\n/u,
    "",
  );
}

export function compactMessages(
  history: readonly ChatMessage[],
  text: string,
  max = 16000,
): ChatMessage[] {
  // Retain full pairs. Never trim a new instruction or duplicate a portable handoff.
  const current: ChatMessage = { role: "user", content: text };
  if (/^Context handoff \(full_thread_summary(?:,|\))/u.test(historyContent(text)))
    return [current];
  const remaining = Math.max(0, max - text.length);
  let length = 0,
    start = history.length;
  for (let i = history.length - 2; i >= 0; i -= 2) {
    length += (history[i]?.content.length ?? 0) + (history[i + 1]?.content.length ?? 0);
    if (length > remaining) break;
    start = i;
  }
  return [...history.slice(start), current];
}

export type ModelAccessHandler = (
  model: string,
  access: GatewayModelAccess | "unauthenticated",
) => Promise<void>;

export function createAgent(options: {
  onAccess?: ModelAccessHandler;
  models: readonly string[];
  complete: Completion;
  notify: (id: string, text: string) => void | Promise<void>;
}) {
  const models = () => gatewayModelIds(options.models);
  const sessions = new Map<string, History>();
  const dispatch = async (frame: unknown) => {
    const { method, params } = record(frame);
    const { sessionId, modelId, prompt } = record(params);
    if (method === "initialize")
      return {
        protocolVersion: 1,
        agentInfo: { name: "qagents-direct-chat", version: "1" },
        agentCapabilities: { loadSession: false },
        authMethods: [],
      };
    if (method === "session/new") {
      const id = SecureRandom.uuidV4Unsafe();
      const available = models();
      const model = available[0];
      if (!model) return fail(-32602, "Нет доступных моделей.");
      sessions.set(id, { model, messages: [] });
      return {
        sessionId: id,
        models: {
          currentModelId: model,
          availableModels: available.map((modelId) => ({ modelId, name: modelId })),
        },
      };
    }
    const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (!session || typeof sessionId !== "string") return fail(-32602, "Неизвестный сеанс.");
    if (method === "session/cancel" || method === "session/close") {
      session.active?.abort();
      if (method === "session/close") sessions.delete(sessionId);
      return {};
    }
    if (session.active) return fail(-32602, "Дождитесь окончания текущего ответа.");
    if (method === "session/set_model") {
      if (typeof modelId !== "string" || !models().includes(modelId))
        return fail(-32602, "Модель недоступна.");
      if (session.model !== modelId) delete session.contextChars;
      session.model = modelId;
      return {};
    }
    if (method !== "session/prompt") return fail(-32601, "Метод не поддерживается.");
    if (
      !Array.isArray(prompt) ||
      prompt.some((item) => record(item).type !== "text" || typeof record(item).text !== "string")
    )
      return fail(-32602, "Этот API принимает только текст. Выберите модель с поддержкой файлов.");
    const text = prompt
      .map((item) => String(record(item).text))
      .join("\n")
      .trim();
    if (!text) return fail(-32602, "Введите текст запроса.");
    if (!models().includes(session.model))
      return fail(-32602, "Модель больше недоступна. Обновите список.");
    const messages = compactMessages(session.messages, text, session.contextChars);
    const controller = new AbortController();
    session.active = controller;
    try {
      let accepted: readonly ChatMessage[] = messages;
      let streamed = false;
      let interruption: { error: ChatFailure; capped: boolean } | undefined;
      const answer = await options
        .complete(
          { model: session.model, messages },
          controller.signal,
          (reduced) => {
            accepted = reduced;
          },
          async (chunk) => {
            controller.signal.throwIfAborted();
            await options.notify(sessionId, chunk);
            streamed = true;
          },
        )
        .catch((error: unknown) => {
          if (!isChatFailure(error)) throw error;
          const partial = partialReplies.get(error);
          if (!partial) throw error;
          interruption = { error, capped: partial.capped };
          return partial.text;
        });
      controller.signal.throwIfAborted();
      if (!interruption || interruption.capped)
        await options.onAccess?.(session.model, "available").catch(() => {});
      controller.signal.throwIfAborted();
      if (!streamed) await options.notify(sessionId, answer);
      if (accepted !== messages) {
        // Estimate a local budget without tokenizing or sending another request.
        // Leave room for short prompts after one very large rejected message.
        const size = (list: readonly ChatMessage[]) =>
          list.reduce((n, m) => n + m.content.length, 0);
        session.contextChars = Math.max(size(accepted), Math.floor(size(messages) / 2));
      }
      const history = accepted.slice(0, -1);
      const content = historyContent(text).trim() || text;
      session.messages = [
        ...history,
        { role: "user" as const, content },
        { role: "assistant" as const, content: answer },
      ].slice(-24);
      if (interruption && !interruption.capped) throw interruption.error;
      return { stopReason: interruption ? "max_tokens" : "end_turn" };
    } catch (error) {
      if (controller.signal.aborted) return { stopReason: "cancelled" };
      if (isChatFailure(error) && error.code === -32401) {
        await options.onAccess?.(session.model, "unauthenticated").catch(() => {});
      } else if (isChatFailure(error) && (error.modelDenied || error.modelLimit)) {
        await options
          .onAccess?.(session.model, error.modelLimit ? "limited" : "denied")
          .catch(() => {});
      }
      throw error;
    } finally {
      delete session.active;
    }
  };
  return {
    dispatch,
    close: () => {
      for (const session of sessions.values()) session.active?.abort();
      sessions.clear();
    },
  };
}

export function directChatError(error: unknown) {
  return isChatFailure(error)
    ? {
        code: error.code,
        message: error.message,
        ...(error.resetAt || error.modelLimit
          ? {
              data: {
                ...(error.resetAt ? { resetAt: error.resetAt } : {}),
                ...(error.modelLimit ? { modelLimit: true } : {}),
              },
            }
          : {}),
      }
    : { code: -32603, message: "Ошибка обработки прямого запроса к API." };
}
