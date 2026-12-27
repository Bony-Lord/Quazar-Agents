import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import {
  DIRECT_CHAT_ENDPOINTS,
  REMOTE_GATEWAYS,
  gatewayModelIds,
  isAnonymousFreeModel,
  isFreeOpenRouterModel,
  resolveGatewayPresetEndpoint,
  type DirectChatApi,
} from "@t3tools/contracts";

type ChatMessage = { readonly role: "user" | "assistant"; readonly content: string };
type Turn = { readonly model: string; readonly messages: readonly ChatMessage[] };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Completion = (turn: Turn, signal?: AbortSignal) => Promise<string>;

export const DIRECT_CHAT_FAILURE = {
  accountQuota: -32428,
  rateLimit: -32429,
  contentFilter: -32451,
} as const;

class ChatFailure extends Schema.TaggedError<ChatFailure>()("DirectChatFailure", {
  code: Schema.Int,
  message: Schema.String,
  resetAt: Schema.optionalKey(Schema.String),
}) {}

const isChatFailure = Schema.is(ChatFailure);
const fail = (code: number, message: string, resetAt?: string): never => {
  throw new ChatFailure({ code, message, ...(resetAt ? { resetAt } : {}) });
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

async function readJson(response: Response) {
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
    return record(JSON.parse(text + decoder.decode()));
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
      -32007,
      "Соединение с API прервано. Не удалось подтвердить отправку. Автоповтор отключён.",
    );
  }
}

async function answer(
  response: Response,
  service?: DirectChatApi["service"],
  now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
) {
  const payload = await readJson(response);
  const code = record(payload.error).code;
  const choice = record(Array.isArray(payload.choices) ? payload.choices[0] : undefined);
  if (response.status === 401) return fail(-32401, "HTTP 401. Требуется действующий ключ API.");
  if (response.status === 403 && service === "samp" && code === "subscription_required")
    return fail(
      -32403,
      "SAMP требует подписку на канал и чат DotAi. Подтвердите её в боте кнопкой «Я подписался».",
    );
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
  if (code === "PROMOTION_MODEL_LIMIT_REACHED")
    return fail(DIRECT_CHAT_FAILURE.rateLimit, "Free model quota reached.");
  if (response.status === 429 || response.status === 402) {
    const retryAfter = response.headers.get("retry-after");
    const retryAt =
      retryAfter && /^\d+$/.test(retryAfter.trim())
        ? now + Number(retryAfter) * 1000
        : Date.parse(retryAfter ?? "");
    const resetAt =
      retryAt > now && retryAt <= now + 86_400_000
        ? DateTime.formatIso(DateTime.makeUnsafe(retryAt))
        : undefined;
    const accountQuota = response.status === 402 || code === "insufficient_quota";
    return fail(
      accountQuota ? DIRECT_CHAT_FAILURE.accountQuota : DIRECT_CHAT_FAILURE.rateLimit,
      `HTTP ${response.status}. ${accountQuota ? "Account quota reached." : "Rate limit reached."}`,
      resetAt,
    );
  }
  if (!response.ok)
    return fail(
      -32603,
      "API вернул HTTP " + response.status + ". Проверьте адрес, параметры и размер запроса.",
    );
  const text = record(choice.message).content;
  if (typeof text !== "string" || !text.trim())
    return fail(-32603, "API не вернул текстовый ответ.");
  return text;
}

/** A renewable personal token lives only in the owning provider session. */
export function createGigaChat(input: {
  key: string;
  fetch?: Fetch;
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
        180000,
      );
      if (response.status !== 401 || i > 0) return answer(response, undefined, now());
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
  input: DirectChatApi & { key?: string; fetch?: Fetch },
): Completion {
  const { service, key } = input;
  if (service === "gigachat")
    return createGigaChat({ key: key ?? "", ...(input.fetch ? { fetch: input.fetch } : {}) });
  return async (turn, signal) => {
    const anonymous = service === "zen" || service === "kilo";
    const local = service === "loopback";
    const fixed = anonymous
      ? DIRECT_CHAT_ENDPOINTS[service]
      : local
        ? ""
        : REMOTE_GATEWAYS[service].url;
    const endpoint = resolveGatewayPresetEndpoint(
      local ? "local-openai-compatible" : "remote-openai-compatible",
      input.baseUrl || fixed,
    );
    if (
      !endpoint.ok ||
      (fixed && endpoint.endpoint.baseUrl !== fixed) ||
      (anonymous && !isAnonymousFreeModel(service, turn.model)) ||
      (service === "openrouter-free" && !isFreeOpenRouterModel(turn.model)) ||
      gatewayModelIds([turn.model])[0] !== turn.model
    )
      return fail(-32602, "Неподходящий адрес API или модель.");
    if (!anonymous && !local && !key) return fail(-32401, "Введите ключ API.");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (!anonymous && !local && key) headers.Authorization = "Bearer " + key;
    const response = await post(
      input.fetch ?? globalThis.fetch,
      endpoint.endpoint.baseUrl + "/chat/completions",
      headers,
      JSON.stringify({ ...turn, stream: false }),
      signal,
      180000,
    );
    return answer(response, service);
  };
}

interface History {
  model: string;
  messages: ChatMessage[];
  active?: AbortController;
}

export function compactMessages(
  history: readonly ChatMessage[],
  text: string,
  max = 16000,
): ChatMessage[] {
  // Retain full pairs. Never trim a new instruction or duplicate a portable handoff.
  const current: ChatMessage = { role: "user", content: text };
  if (text.startsWith("Context handoff (full_thread_summary)")) return [current];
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

export function createAgent(options: {
  models: readonly string[];
  complete: Completion;
  notify: (id: string, text: string) => void | Promise<void>;
}) {
  const models = gatewayModelIds(options.models);
  const sessions = new Map<string, History>();
  const dispatch = async (frame: unknown) => {
    const { method, params } = record(frame);
    const { sessionId, modelId, prompt } = record(params);
    if (method === "initialize")
      return {
        protocolVersion: 1,
        agentInfo: { name: "mt-direct-chat", version: "1" },
        agentCapabilities: { loadSession: false },
        authMethods: [],
      };
    if (method === "session/new") {
      const id = SecureRandom.uuidV4Unsafe();
      const model = models[0];
      if (!model) return fail(-32602, "Нет доступных моделей.");
      sessions.set(id, { model, messages: [] });
      return {
        sessionId: id,
        models: {
          currentModelId: model,
          availableModels: models.map((modelId) => ({ modelId, name: modelId })),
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
      if (typeof modelId !== "string" || !models.includes(modelId))
        return fail(-32602, "Модель недоступна.");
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
    const messages = compactMessages(session.messages, text);
    const controller = new AbortController();
    session.active = controller;
    try {
      const answer = await options.complete({ model: session.model, messages }, controller.signal);
      controller.signal.throwIfAborted();
      await options.notify(sessionId, answer);
      session.messages = [...messages, { role: "assistant" as const, content: answer }].slice(-24);
      return { stopReason: "end_turn" };
    } catch (error) {
      if (controller.signal.aborted) return { stopReason: "cancelled" };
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
        ...(error.resetAt ? { data: { resetAt: error.resetAt } } : {}),
      }
    : { code: -32603, message: "Ошибка обработки прямого запроса к API." };
}
