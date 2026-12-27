export type LocalChatRole = "system" | "user" | "assistant";

export type LocalChatMessage = {
  readonly role: LocalChatRole;
  readonly content: string;
};

/**
 * Wire format of the chat endpoint.
 * - `openai`: OpenAI-compatible `POST /v1/chat/completions`.
 * - `ollama`: Ollama's native `POST /api/chat`.
 */
export type LocalChatApiFormat = "openai" | "ollama";

export type LocalChatResult =
  | { readonly kind: "ok"; readonly content: string }
  | { readonly kind: "error"; readonly error: string };

export type LocalChatModelsResult =
  | { readonly kind: "ok"; readonly models: ReadonlyArray<string> }
  | { readonly kind: "error"; readonly error: string };

export type LocalChatSendOptions = {
  readonly apiFormat?: LocalChatApiFormat;
  readonly temperature?: number | null;
  readonly maxTokens?: number | null;
};

const CANCELLED_ERROR = "Cancelled.";

/** Pure endpoint validation (no network). Localhost, LAN and https hosts are allowed; no passwords. */
export function validateEndpoint(
  baseUrl: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const trimmed = baseUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "Endpoint URL is required." };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Endpoint URL is not a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "Endpoint must use http:// or https://." };
  }
  if (!url.hostname || url.hostname.length === 0) {
    return { ok: false, reason: "Endpoint must include a host." };
  }
  if (url.username.length > 0 || url.password.length > 0) {
    return { ok: false, reason: "Endpoint must not contain a username or password." };
  }
  return { ok: true };
}

// The same setting drives discovery and chat. A pasted endpoint already names the
// API prefix, including any reverse proxy path or non-default version.
function resolveEndpoint(
  baseUrl: string,
  format: LocalChatApiFormat,
  target: "chat" | "models",
): string {
  const url = new URL(baseUrl.trim());
  const path = url.pathname.replace(/\/+$/, "");
  // React Native's URL implementation can expose read-only pathname and hash.
  if (format === "ollama") {
    const root = path.replace(/\/api(?:\/(?:chat|tags))?$/i, "");
    return url.origin + root + (target === "models" ? "/api/tags" : "/api/chat") + url.search;
  }
  const prefix = path.replace(/\/(?:chat\/completions|models)$/i, "");
  const root = prefix !== path || /\/v\d+$/i.test(path) ? prefix : path + "/v1";
  return url.origin + root + (target === "models" ? "/models" : "/chat/completions") + url.search;
}

/**
 * Resolve the chat completions URL from a server base URL. Accepts the bare server root,
 * an `/v1`-style prefix, or the full chat endpoint pasted by the user.
 */
export function resolveChatEndpoint(baseUrl: string, apiFormat: LocalChatApiFormat): string {
  return resolveEndpoint(baseUrl, apiFormat, "chat");
}

/** Resolve the model listing URL for the selected API format. */
export function resolveModelsEndpoint(baseUrl: string, apiFormat: LocalChatApiFormat): string {
  return resolveEndpoint(baseUrl, apiFormat, "models");
}

/** Extract model ids from either OpenAI (`{ data: [{ id }] }`) or Ollama (`{ models: [{ name }] }`). */
export function parseModelIds(json: unknown): ReadonlyArray<string> {
  const ids = new Set<string>();
  if (json === null || typeof json !== "object") return [];
  const data = (json as { readonly data?: unknown }).data;
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item === null || typeof item !== "object") continue;
      const id = (item as { readonly id?: unknown }).id;
      if (typeof id === "string" && id.trim().length > 0) ids.add(id.trim());
    }
  }
  const models = (json as { readonly models?: unknown }).models;
  if (Array.isArray(models)) {
    for (const item of models) {
      if (item === null || typeof item !== "object") continue;
      const entry = item as {
        readonly id?: unknown;
        readonly name?: unknown;
        readonly model?: unknown;
      };
      const raw =
        typeof entry.id === "string"
          ? entry.id
          : typeof entry.name === "string"
            ? entry.name
            : typeof entry.model === "string"
              ? entry.model
              : null;
      if (raw !== null && raw.trim().length > 0) ids.add(raw.trim());
    }
  }
  return [...ids].sort((left, right) => left.localeCompare(right));
}

function isAbortLike(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === "AbortError";
}

function describeFetchError(error: unknown, signal: AbortSignal | undefined): string {
  if (isAbortLike(error, signal)) return CANCELLED_ERROR;
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  return "Failed to reach the endpoint.";
}

async function readResponseText(response: Response): Promise<string> {
  try {
    if (typeof response.text === "function") return await response.text();
  } catch {
    // Fall through to an empty body when the runtime cannot read the response.
  }
  return "";
}

function extractErrorMessage(parsed: unknown): string | null {
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as {
    readonly error?: unknown;
    readonly message?: unknown;
    readonly detail?: unknown;
  };
  if (typeof record.error === "string" && record.error.trim().length > 0)
    return record.error.trim();
  if (record.error !== null && typeof record.error === "object") {
    const nested = record.error as { readonly message?: unknown };
    if (typeof nested.message === "string" && nested.message.trim().length > 0) {
      return nested.message.trim();
    }
  }
  if (typeof record.message === "string" && record.message.trim().length > 0)
    return record.message.trim();
  if (typeof record.detail === "string" && record.detail.trim().length > 0)
    return record.detail.trim();
  return null;
}

async function describeErrorResponse(response: Response): Promise<string> {
  const raw = (await readResponseText(response)).trim();
  const status = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
  if (raw.length === 0) return `Endpoint error: ${status}`;
  let detail: string | null = null;
  try {
    detail = extractErrorMessage(JSON.parse(raw) as unknown);
  } catch {
    detail = null;
  }
  const message = (detail ?? raw).replace(/\s+/g, " ").slice(0, 400);
  return `Endpoint error (${status}): ${message}`;
}

function readTextPart(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const part of value) {
    if (typeof part === "string") {
      parts.push(part);
      continue;
    }
    if (part === null || typeof part !== "object") continue;
    const text = (part as { readonly text?: unknown }).text;
    if (typeof text === "string") parts.push(text);
  }
  const joined = parts.join("");
  return joined.length > 0 ? joined : null;
}

/** Extract assistant message content from an Ollama or OpenAI-compatible response body. */
export function extractAssistantContent(
  json: unknown,
  apiFormat: LocalChatApiFormat,
): string | null {
  if (json === null || typeof json !== "object") return null;
  if (apiFormat === "ollama") {
    const message = (json as { readonly message?: unknown; readonly response?: unknown }).message;
    if (message !== null && typeof message === "object") {
      const content = (message as { readonly content?: unknown }).content;
      const text = readTextPart(content);
      if (text !== null && text.trim().length > 0) return text;
    }
    const legacy = (json as { readonly response?: unknown }).response;
    if (typeof legacy === "string" && legacy.trim().length > 0) return legacy;
    return null;
  }

  const choices = (json as { readonly choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const choice = choices[0];
  if (choice === null || typeof choice !== "object") return null;
  const record = choice as {
    readonly message?: unknown;
    readonly text?: unknown;
  };
  if (record.message !== null && typeof record.message === "object") {
    const message = record.message as { readonly content?: unknown; readonly refusal?: unknown };
    const content = readTextPart(message.content);
    if (content !== null && content.trim().length > 0) return content;
    if (typeof message.refusal === "string" && message.refusal.trim().length > 0) {
      return message.refusal;
    }
  }
  if (typeof record.text === "string" && record.text.trim().length > 0) return record.text;
  return null;
}

function buildChatBody(
  model: string,
  messages: ReadonlyArray<LocalChatMessage>,
  apiFormat: LocalChatApiFormat,
  options: LocalChatSendOptions,
): Record<string, unknown> {
  const temperature =
    typeof options.temperature === "number" && Number.isFinite(options.temperature)
      ? options.temperature
      : null;
  const maxTokens =
    typeof options.maxTokens === "number" &&
    Number.isInteger(options.maxTokens) &&
    options.maxTokens > 0
      ? options.maxTokens
      : null;
  if (apiFormat === "ollama") {
    const providerOptions: Record<string, number> = {};
    if (temperature !== null) providerOptions.temperature = temperature;
    if (maxTokens !== null) providerOptions.num_predict = maxTokens;
    return {
      model,
      messages,
      stream: false,
      ...(Object.keys(providerOptions).length > 0 ? { options: providerOptions } : {}),
    };
  }
  return {
    model,
    messages,
    stream: false,
    ...(temperature !== null ? { temperature } : {}),
    ...(maxTokens !== null ? { max_tokens: maxTokens } : {}),
  };
}

/**
 * Send one chat turn (non-streaming, abortable via `signal`).
 * Defaults to Ollama's `/api/chat` for backwards compatibility; pass `apiFormat: "openai"`
 * for OpenAI-compatible servers.
 */
export async function sendChat(
  baseUrl: string,
  model: string,
  messages: ReadonlyArray<LocalChatMessage>,
  signal: AbortSignal,
  options: LocalChatSendOptions = {},
): Promise<LocalChatResult> {
  const endpointCheck = validateEndpoint(baseUrl);
  if (!endpointCheck.ok) return { kind: "error", error: endpointCheck.reason };
  const trimmedModel = model.trim();
  if (trimmedModel.length === 0) return { kind: "error", error: "Model is required." };
  if (signal.aborted) return { kind: "error", error: CANCELLED_ERROR };

  const apiFormat = options.apiFormat ?? "ollama";
  const url = resolveChatEndpoint(baseUrl, apiFormat);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(buildChatBody(trimmedModel, messages, apiFormat, options)),
    });
  } catch (error) {
    return { kind: "error", error: describeFetchError(error, signal) };
  }

  if (!response.ok) {
    return { kind: "error", error: await describeErrorResponse(response) };
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (error) {
    if (isAbortLike(error, signal)) return { kind: "error", error: CANCELLED_ERROR };
    return { kind: "error", error: "Endpoint returned an invalid response." };
  }

  const content = extractAssistantContent(json, apiFormat);
  if (content === null) {
    return { kind: "error", error: "Endpoint returned no message content." };
  }
  return { kind: "ok", content };
}

/** Fetch the list of model ids from the server (GET only, no secrets attached). */
export async function fetchModels(
  baseUrl: string,
  apiFormat: LocalChatApiFormat,
  signal: AbortSignal,
): Promise<LocalChatModelsResult> {
  const endpointCheck = validateEndpoint(baseUrl);
  if (!endpointCheck.ok) return { kind: "error", error: endpointCheck.reason };
  if (signal.aborted) return { kind: "error", error: CANCELLED_ERROR };

  let response: Response;
  try {
    response = await fetch(resolveModelsEndpoint(baseUrl, apiFormat), {
      method: "GET",
      signal,
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    return { kind: "error", error: describeFetchError(error, signal) };
  }

  if (!response.ok) {
    return { kind: "error", error: await describeErrorResponse(response) };
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (error) {
    if (isAbortLike(error, signal)) return { kind: "error", error: CANCELLED_ERROR };
    return { kind: "error", error: "Endpoint returned an invalid response." };
  }
  return { kind: "ok", models: parseModelIds(json) };
}
