import {
  validateEndpoint,
  type LocalChatApiFormat,
  type LocalChatMessage,
} from "./local-chat-client";

export const LOCAL_CHAT_SCHEMA_VERSION = 1;

export const DEFAULT_CONVERSATION_TITLE = "New chat";
export const LOCAL_CHAT_TEMPERATURE_MIN = 0;
export const LOCAL_CHAT_TEMPERATURE_MAX = 2;
export const LOCAL_CHAT_MAX_TOKENS_MIN = 1;
export const LOCAL_CHAT_MAX_TOKENS_MAX = 131_072;
export const LOCAL_CHAT_HISTORY_LIMIT_MIN = 2;
export const LOCAL_CHAT_HISTORY_LIMIT_MAX = 200;
export const DEFAULT_LOCAL_CHAT_HISTORY_LIMIT = 30;
export const MAX_LOCAL_CHAT_SYSTEM_PROMPT_LENGTH = 8000;
export const MAX_LOCAL_CHAT_MESSAGE_LENGTH = 16000;

export type LocalChatConfig = {
  /** Server root, e.g. `http://127.0.0.1:11434` or `http://127.0.0.1:1234/v1`. */
  readonly baseUrl: string;
  readonly apiFormat: LocalChatApiFormat;
  readonly model: string;
  readonly systemPrompt: string;
  /** `null` sends no temperature and lets the server use its default. */
  readonly temperature: number | null;
  /** `null` sends no token limit and lets the server use its default. */
  readonly maxTokens: number | null;
  /** How many recent conversation messages are sent with each request. */
  readonly historyLimit: number;
};

export type LocalChatStoredRole = "user" | "assistant";

export type LocalChatStoredMessage = {
  readonly id: string;
  readonly role: LocalChatStoredRole;
  readonly content: string;
  readonly createdAt: number;
};

export type LocalChatConversation = {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly messages: ReadonlyArray<LocalChatStoredMessage>;
};

export type PersistedLocalChatState = {
  readonly schemaVersion: typeof LOCAL_CHAT_SCHEMA_VERSION;
  readonly config: LocalChatConfig;
  readonly conversations: ReadonlyArray<LocalChatConversation>;
  readonly activeConversationId: string | null;
};

export type LocalChatConfigCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export type LocalChatNumberInputResult =
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false; readonly reason: string };

export const DEFAULT_LOCAL_CHAT_CONFIG: LocalChatConfig = {
  baseUrl: "",
  apiFormat: "openai",
  model: "",
  systemPrompt: "",
  temperature: null,
  maxTokens: null,
  historyLimit: DEFAULT_LOCAL_CHAT_HISTORY_LIMIT,
};

export type LocalChatPreset = {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly apiFormat: LocalChatApiFormat;
  readonly hint: string;
};

/** Common self-hosted servers. These are only UI shortcuts; nothing is contacted until the user asks. */
export const LOCAL_CHAT_PRESETS: ReadonlyArray<LocalChatPreset> = [
  {
    id: "ollama",
    label: "Ollama",
    baseUrl: "http://127.0.0.1:11434",
    apiFormat: "ollama",
    hint: "Ollama's native API on port 11434.",
  },
  {
    id: "lm-studio",
    label: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    apiFormat: "openai",
    hint: "OpenAI-compatible server on port 1234.",
  },
  {
    id: "llama-cpp",
    label: "llama.cpp",
    baseUrl: "http://127.0.0.1:8080/v1",
    apiFormat: "openai",
    hint: "llama-server with the OpenAI-compatible API on port 8080.",
  },
];

export const LOCAL_CHAT_SUGGESTIONS: ReadonlyArray<string> = [
  "Explain a concept in simple terms.",
  "Summarize the following text:",
  "Help me draft a short message.",
  "Brainstorm three ideas for",
];

export function createEmptyPersistedLocalChatState(): PersistedLocalChatState {
  return {
    schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
    config: DEFAULT_LOCAL_CHAT_CONFIG,
    conversations: [],
    activeConversationId: null,
  };
}

export function validateLocalChatConfig(config: LocalChatConfig): LocalChatConfigCheck {
  const endpoint = validateEndpoint(config.baseUrl);
  if (!endpoint.ok) return endpoint;
  if (config.model.trim().length === 0) {
    return { ok: false, reason: "Model is required." };
  }
  return { ok: true };
}

export function apiFormatLabel(apiFormat: LocalChatApiFormat): string {
  return apiFormat === "ollama" ? "Ollama" : "OpenAI-compatible";
}

export function clampLocalChatHistoryLimit(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LOCAL_CHAT_HISTORY_LIMIT;
  return Math.min(
    LOCAL_CHAT_HISTORY_LIMIT_MAX,
    Math.max(LOCAL_CHAT_HISTORY_LIMIT_MIN, Math.round(value)),
  );
}

export function endpointHostLabel(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (trimmed.length === 0) return "";
  try {
    const url = new URL(trimmed);
    return url.host.length > 0 ? url.host : trimmed;
  } catch {
    return trimmed;
  }
}

function decodeTemperature(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(LOCAL_CHAT_TEMPERATURE_MAX, Math.max(LOCAL_CHAT_TEMPERATURE_MIN, value));
}

function decodeMaxTokens(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(
    LOCAL_CHAT_MAX_TOKENS_MAX,
    Math.max(LOCAL_CHAT_MAX_TOKENS_MIN, Math.round(value)),
  );
}

function decodeHistoryLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_LOCAL_CHAT_HISTORY_LIMIT;
  }
  return clampLocalChatHistoryLimit(value);
}

/** Coerce arbitrary stored or patched data into a valid config, applying safe bounds. */
export function sanitizeLocalChatConfig(raw: unknown): LocalChatConfig {
  if (raw === null || typeof raw !== "object") return DEFAULT_LOCAL_CHAT_CONFIG;
  const record = raw as Record<string, unknown>;
  const apiFormat: LocalChatApiFormat =
    record.apiFormat === "ollama"
      ? "ollama"
      : record.apiFormat === "openai"
        ? "openai"
        : DEFAULT_LOCAL_CHAT_CONFIG.apiFormat;
  return {
    baseUrl:
      typeof record.baseUrl === "string"
        ? record.baseUrl.trim()
        : DEFAULT_LOCAL_CHAT_CONFIG.baseUrl,
    apiFormat,
    model: typeof record.model === "string" ? record.model.trim() : DEFAULT_LOCAL_CHAT_CONFIG.model,
    systemPrompt:
      typeof record.systemPrompt === "string"
        ? record.systemPrompt.slice(0, MAX_LOCAL_CHAT_SYSTEM_PROMPT_LENGTH)
        : DEFAULT_LOCAL_CHAT_CONFIG.systemPrompt,
    temperature: decodeTemperature(record.temperature),
    maxTokens: decodeMaxTokens(record.maxTokens),
    historyLimit: decodeHistoryLimit(record.historyLimit),
  };
}

function decodeStoredMessage(raw: unknown): LocalChatStoredMessage | null {
  if (raw === null || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  if (record.role !== "user" && record.role !== "assistant") return null;
  if (typeof record.content !== "string") return null;
  const createdAt =
    typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
      ? record.createdAt
      : 0;
  return { id: record.id, role: record.role, content: record.content, createdAt };
}

function decodeStoredConversation(raw: unknown): LocalChatConversation | null {
  if (raw === null || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  const rawTitle = typeof record.title === "string" ? record.title.trim() : "";
  const title = rawTitle.length > 0 ? rawTitle : DEFAULT_CONVERSATION_TITLE;
  const createdAt =
    typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
      ? record.createdAt
      : 0;
  const updatedAt =
    typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : createdAt;
  const messages: LocalChatStoredMessage[] = [];
  if (Array.isArray(record.messages)) {
    for (const entry of record.messages) {
      const message = decodeStoredMessage(entry);
      if (message !== null) messages.push(message);
    }
  }
  return { id: record.id, title, createdAt, updatedAt, messages };
}

/**
 * Decode a persisted local chat payload. Returns `null` when the payload is structurally
 * unusable (wrong schema version or corrupted), so callers can reset and tell the user.
 * Valid entries inside an otherwise readable payload are salvaged.
 */
export function decodeLocalChatState(raw: unknown): PersistedLocalChatState | null {
  if (raw === null || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== LOCAL_CHAT_SCHEMA_VERSION) return null;
  if (!Array.isArray(record.conversations)) return null;
  const conversations: LocalChatConversation[] = [];
  const seenIds = new Set<string>();
  for (const entry of record.conversations) {
    const conversation = decodeStoredConversation(entry);
    if (conversation === null || seenIds.has(conversation.id)) continue;
    seenIds.add(conversation.id);
    conversations.push(conversation);
  }
  const sorted = sortConversationsByRecency(conversations);
  const storedActiveId =
    typeof record.activeConversationId === "string" ? record.activeConversationId : null;
  const activeConversationId =
    storedActiveId !== null && seenIds.has(storedActiveId)
      ? storedActiveId
      : (sorted[0]?.id ?? null);
  return {
    schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
    config: sanitizeLocalChatConfig(record.config),
    conversations: sorted,
    activeConversationId,
  };
}

export function encodeLocalChatState(state: PersistedLocalChatState): string {
  return JSON.stringify({
    schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
    config: state.config,
    conversations: state.conversations,
    activeConversationId: state.activeConversationId,
  });
}

/** Sort conversations newest first without mutating the input. */
export function sortConversationsByRecency(
  conversations: ReadonlyArray<LocalChatConversation>,
): ReadonlyArray<LocalChatConversation> {
  return [...conversations].sort(
    (left, right) => right.updatedAt - left.updatedAt || right.createdAt - left.createdAt,
  );
}

/** Turn the first user message into a compact conversation title. */
export function deriveConversationTitle(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return DEFAULT_CONVERSATION_TITLE;
  const maxLength = 48;
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Recent messages plus the optional system prompt, ready for the chat endpoint. */
export function buildWireMessages(
  conversation: LocalChatConversation,
  config: Pick<LocalChatConfig, "systemPrompt" | "historyLimit">,
): ReadonlyArray<LocalChatMessage> {
  const limit = clampLocalChatHistoryLimit(config.historyLimit);
  const recent = conversation.messages.slice(-limit);
  const wire: LocalChatMessage[] = [];
  const systemPrompt = config.systemPrompt.trim();
  if (systemPrompt.length > 0) {
    wire.push({ role: "system", content: systemPrompt });
  }
  for (const message of recent) {
    if (message.content.trim().length === 0) continue;
    wire.push({ role: message.role, content: message.content });
  }
  return wire;
}

export function conversationPreview(conversation: LocalChatConversation): string {
  const last = conversation.messages[conversation.messages.length - 1];
  if (last === undefined) return "No messages yet";
  const normalized = last.content.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return "No messages yet";
  const maxLength = 96;
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

export type ChatTranslator = (text: string, values?: Record<string, string | number>) => string;

export function conversationMessageCountLabel(count: number, gt?: ChatTranslator): string {
  if (gt) return gt("{count, plural, one {# message} other {# messages}}", { count });
  return count === 1 ? "1 message" : `${count} messages`;
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Compact age label for history rows. */
export function formatRelativeTime(timestamp: number, now: number, gt?: ChatTranslator): string {
  const elapsed = Math.max(0, now - timestamp);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (elapsed < minute) return gt?.("Just now") ?? "Just now";
  if (elapsed < hour) {
    const count = Math.floor(elapsed / minute);
    return gt?.("{count}m ago", { count }) ?? `${count}m ago`;
  }
  if (elapsed < day) {
    const count = Math.floor(elapsed / hour);
    return gt?.("{count}h ago", { count }) ?? `${count}h ago`;
  }
  if (elapsed < 2 * day) return gt?.("Yesterday") ?? "Yesterday";
  if (elapsed < 7 * day) {
    const count = Math.floor(elapsed / day);
    return gt?.("{count}d ago", { count }) ?? `${count}d ago`;
  }
  const date = new Date(timestamp);
  const month = MONTH_NAMES[date.getMonth()] ?? "";
  if (gt)
    return gt("{month} {day}, {year}", {
      month: gt(month),
      day: date.getDate(),
      year: String(date.getFullYear()),
    });
  return `${month} ${date.getDate()}, ${date.getFullYear()}`;
}

/** Parse the optional temperature field (0–2, decimal comma accepted). */
export function parseTemperatureInput(text: string): LocalChatNumberInputResult {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed.length === 0) return { ok: true, value: null };
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { ok: false, reason: "Temperature must be a number between 0 and 2." };
  }
  if (value < LOCAL_CHAT_TEMPERATURE_MIN || value > LOCAL_CHAT_TEMPERATURE_MAX) {
    return { ok: false, reason: "Temperature must be between 0 and 2." };
  }
  return { ok: true, value };
}

/** Parse the optional max-tokens field (positive integer). */
export function parseMaxTokensInput(text: string): LocalChatNumberInputResult {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  const value = Number(trimmed);
  if (!Number.isInteger(value)) {
    return { ok: false, reason: "Max tokens must be a whole number." };
  }
  if (value < LOCAL_CHAT_MAX_TOKENS_MIN || value > LOCAL_CHAT_MAX_TOKENS_MAX) {
    return {
      ok: false,
      reason: `Max tokens must be between ${LOCAL_CHAT_MAX_TOKENS_MIN} and ${LOCAL_CHAT_MAX_TOKENS_MAX}.`,
    };
  }
  return { ok: true, value };
}

/** Parse the history limit field (integer 2–200). */
export function parseHistoryLimitInput(text: string): LocalChatNumberInputResult {
  const trimmed = text.trim();
  const value = Number(trimmed);
  if (trimmed.length === 0 || !Number.isInteger(value)) {
    return {
      ok: false,
      reason: `History length must be a whole number between ${LOCAL_CHAT_HISTORY_LIMIT_MIN} and ${LOCAL_CHAT_HISTORY_LIMIT_MAX}.`,
    };
  }
  if (value < LOCAL_CHAT_HISTORY_LIMIT_MIN || value > LOCAL_CHAT_HISTORY_LIMIT_MAX) {
    return {
      ok: false,
      reason: `History length must be between ${LOCAL_CHAT_HISTORY_LIMIT_MIN} and ${LOCAL_CHAT_HISTORY_LIMIT_MAX}.`,
    };
  }
  return { ok: true, value };
}

export type LocalChatConfigFormResult =
  | { readonly ok: true; readonly config: LocalChatConfig }
  | { readonly ok: false; readonly reason: string };

/**
 * Validate the settings form into a complete config, or return the first problem found.
 * Shared by "Save settings" and "Go to chat" so leaving the form always persists the
 * edited values and never hides a validation error.
 */
export function buildLocalChatConfigForm(fields: {
  readonly baseUrl: string;
  readonly apiFormat: LocalChatApiFormat;
  readonly model: string;
  readonly systemPrompt: string;
  readonly temperatureText: string;
  readonly maxTokensText: string;
  readonly historyLimitText: string;
}): LocalChatConfigFormResult {
  const temperature = parseTemperatureInput(fields.temperatureText);
  if (!temperature.ok) return temperature;
  const maxTokens = parseMaxTokensInput(fields.maxTokensText);
  if (!maxTokens.ok) return maxTokens;
  const historyLimit = parseHistoryLimitInput(fields.historyLimitText);
  if (!historyLimit.ok) return historyLimit;
  const config: LocalChatConfig = {
    baseUrl: fields.baseUrl.trim(),
    apiFormat: fields.apiFormat,
    model: fields.model.trim(),
    systemPrompt: fields.systemPrompt.trim(),
    temperature: temperature.value,
    maxTokens: maxTokens.value,
    historyLimit: historyLimit.value ?? DEFAULT_LOCAL_CHAT_HISTORY_LIMIT,
  };
  const check = validateLocalChatConfig(config);
  if (!check.ok) return check;
  return { ok: true, config };
}
