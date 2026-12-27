import { describe, expect, it } from "vite-plus/test";

import { validateEndpoint } from "./local-chat-client";
import {
  apiFormatLabel,
  buildWireMessages,
  clampLocalChatHistoryLimit,
  conversationMessageCountLabel,
  conversationPreview,
  createEmptyPersistedLocalChatState,
  decodeLocalChatState,
  DEFAULT_CONVERSATION_TITLE,
  DEFAULT_LOCAL_CHAT_CONFIG,
  DEFAULT_LOCAL_CHAT_HISTORY_LIMIT,
  deriveConversationTitle,
  encodeLocalChatState,
  endpointHostLabel,
  formatRelativeTime,
  LOCAL_CHAT_HISTORY_LIMIT_MAX,
  LOCAL_CHAT_HISTORY_LIMIT_MIN,
  LOCAL_CHAT_MAX_TOKENS_MAX,
  LOCAL_CHAT_PRESETS,
  LOCAL_CHAT_SCHEMA_VERSION,
  LOCAL_CHAT_SUGGESTIONS,
  LOCAL_CHAT_TEMPERATURE_MAX,
  MAX_LOCAL_CHAT_SYSTEM_PROMPT_LENGTH,
  buildLocalChatConfigForm,
  parseHistoryLimitInput,
  parseMaxTokensInput,
  parseTemperatureInput,
  sanitizeLocalChatConfig,
  sortConversationsByRecency,
  validateLocalChatConfig,
  type LocalChatConfig,
  type LocalChatConversation,
  type PersistedLocalChatState,
} from "./local-chat-model";
import { createMemoryLocalChatStorage } from "./local-chat-storage";

const VALID_CONFIG: LocalChatConfig = {
  baseUrl: "http://127.0.0.1:11434",
  apiFormat: "ollama",
  model: "llama3.2",
  systemPrompt: "Be brief.",
  temperature: 0.7,
  maxTokens: 256,
  historyLimit: 12,
};

function message(id: string, role: "user" | "assistant", content: string, createdAt = 1) {
  return { id, role, content, createdAt } as const;
}

function conversation(
  id: string,
  updatedAt: number,
  messages: ReadonlyArray<ReturnType<typeof message>> = [],
): LocalChatConversation {
  return { id, title: `Title ${id}`, createdAt: updatedAt, updatedAt, messages };
}

describe("local chat defaults and presets", () => {
  it("defaults new configs to the OpenAI-compatible format", () => {
    expect(DEFAULT_LOCAL_CHAT_CONFIG.apiFormat).toBe("openai");
    expect(DEFAULT_LOCAL_CHAT_CONFIG.historyLimit).toBe(DEFAULT_LOCAL_CHAT_HISTORY_LIMIT);
    expect(DEFAULT_LOCAL_CHAT_CONFIG.baseUrl).toBe("");
    expect(DEFAULT_LOCAL_CHAT_CONFIG.temperature).toBeNull();
    expect(DEFAULT_LOCAL_CHAT_CONFIG.maxTokens).toBeNull();
    expect(createEmptyPersistedLocalChatState()).toEqual({
      schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
      config: DEFAULT_LOCAL_CHAT_CONFIG,
      conversations: [],
      activeConversationId: null,
    });
  });

  it("ships valid, credential-free presets and non-empty suggestions", () => {
    expect(LOCAL_CHAT_PRESETS.map((preset) => preset.id)).toEqual([
      "ollama",
      "lm-studio",
      "llama-cpp",
    ]);
    for (const preset of LOCAL_CHAT_PRESETS) {
      expect(validateEndpoint(preset.baseUrl)).toEqual({ ok: true });
      expect(preset.apiFormat === "ollama" || preset.apiFormat === "openai").toBe(true);
      expect(preset.hint.length).toBeGreaterThan(0);
    }
    expect(LOCAL_CHAT_PRESETS[0]?.apiFormat).toBe("ollama");
    expect(LOCAL_CHAT_PRESETS[1]?.apiFormat).toBe("openai");
    expect(LOCAL_CHAT_SUGGESTIONS.length).toBeGreaterThan(0);
  });

  it("labels formats and hosts", () => {
    expect(apiFormatLabel("openai")).toBe("OpenAI-compatible");
    expect(apiFormatLabel("ollama")).toBe("Ollama");
    expect(endpointHostLabel("http://127.0.0.1:11434/api/chat")).toBe("127.0.0.1:11434");
    expect(endpointHostLabel("  https://example.com/v1 ")).toBe("example.com");
    expect(endpointHostLabel("")).toBe("");
    expect(endpointHostLabel("not a url")).toBe("not a url");
  });
});

describe("validateLocalChatConfig", () => {
  it("requires a valid endpoint", () => {
    expect(validateLocalChatConfig({ ...VALID_CONFIG, baseUrl: "" })).toEqual({
      ok: false,
      reason: "Endpoint URL is required.",
    });
    expect(validateLocalChatConfig({ ...VALID_CONFIG, baseUrl: "ftp://localhost" })).toEqual({
      ok: false,
      reason: "Endpoint must use http:// or https://.",
    });
  });

  it("requires a model name", () => {
    expect(validateLocalChatConfig({ ...VALID_CONFIG, model: "" })).toEqual({
      ok: false,
      reason: "Model is required.",
    });
    expect(validateLocalChatConfig({ ...VALID_CONFIG, model: "   " })).toEqual({
      ok: false,
      reason: "Model is required.",
    });
  });

  it("accepts a complete config", () => {
    expect(validateLocalChatConfig(VALID_CONFIG)).toEqual({ ok: true });
  });
});

describe("sanitizeLocalChatConfig", () => {
  it("falls back to defaults for non-objects", () => {
    expect(sanitizeLocalChatConfig(null)).toEqual(DEFAULT_LOCAL_CHAT_CONFIG);
    expect(sanitizeLocalChatConfig("nope")).toEqual(DEFAULT_LOCAL_CHAT_CONFIG);
    expect(sanitizeLocalChatConfig(42)).toEqual(DEFAULT_LOCAL_CHAT_CONFIG);
  });

  it("trims strings and rescues an unknown format", () => {
    const sanitized = sanitizeLocalChatConfig({
      baseUrl: "  http://127.0.0.1:1234/v1  ",
      apiFormat: "grpc",
      model: "  local-model ",
      systemPrompt: "  Be nice.  ",
    });
    expect(sanitized).toEqual({
      baseUrl: "http://127.0.0.1:1234/v1",
      apiFormat: "openai",
      model: "local-model",
      systemPrompt: "  Be nice.  ",
      temperature: null,
      maxTokens: null,
      historyLimit: DEFAULT_LOCAL_CHAT_HISTORY_LIMIT,
    });
  });

  it("keeps the ollama format and ignores non-string fields", () => {
    const sanitized = sanitizeLocalChatConfig({
      baseUrl: 5,
      apiFormat: "ollama",
      model: null,
      systemPrompt: 12,
    });
    expect(sanitized.baseUrl).toBe("");
    expect(sanitized.apiFormat).toBe("ollama");
    expect(sanitized.model).toBe("");
    expect(sanitized.systemPrompt).toBe("");
  });

  it("clamps numeric bounds and truncates long system prompts", () => {
    const longPrompt = "x".repeat(MAX_LOCAL_CHAT_SYSTEM_PROMPT_LENGTH + 50);
    const high = sanitizeLocalChatConfig({
      temperature: 5,
      maxTokens: 999_999,
      historyLimit: 999,
      systemPrompt: longPrompt,
    });
    expect(high.temperature).toBe(LOCAL_CHAT_TEMPERATURE_MAX);
    expect(high.maxTokens).toBe(LOCAL_CHAT_MAX_TOKENS_MAX);
    expect(high.historyLimit).toBe(LOCAL_CHAT_HISTORY_LIMIT_MAX);
    expect(high.systemPrompt).toHaveLength(MAX_LOCAL_CHAT_SYSTEM_PROMPT_LENGTH);

    const low = sanitizeLocalChatConfig({ temperature: -3, maxTokens: 0, historyLimit: 0 });
    expect(low.temperature).toBe(0);
    expect(low.maxTokens).toBe(1);
    expect(low.historyLimit).toBe(LOCAL_CHAT_HISTORY_LIMIT_MIN);
  });

  it("rounds integers and rejects non-finite numbers", () => {
    const rounded = sanitizeLocalChatConfig({ maxTokens: 10.6, historyLimit: 12.4 });
    expect(rounded.maxTokens).toBe(11);
    expect(rounded.historyLimit).toBe(12);

    const invalid = sanitizeLocalChatConfig({
      temperature: Number.NaN,
      maxTokens: Number.POSITIVE_INFINITY,
      historyLimit: Number.NaN,
    });
    expect(invalid.temperature).toBeNull();
    expect(invalid.maxTokens).toBeNull();
    expect(invalid.historyLimit).toBe(DEFAULT_LOCAL_CHAT_HISTORY_LIMIT);
  });
});

function persistedFixture(): PersistedLocalChatState {
  return {
    schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
    config: VALID_CONFIG,
    conversations: [
      conversation("newer", 2_000, [
        message("m2", "user", "Hello", 1_500),
        message("m3", "assistant", "Hi!", 2_000),
      ]),
      conversation("older", 1_000, [message("m1", "user", "Hi", 1_000)]),
    ],
    activeConversationId: "older",
  };
}

describe("persisted state encoding and decoding", () => {
  it("round-trips encoded state", () => {
    const state = persistedFixture();
    expect(decodeLocalChatState(JSON.parse(encodeLocalChatState(state)))).toEqual(state);
  });

  it("rejects unusable payloads so callers can reset", () => {
    expect(decodeLocalChatState(null)).toBeNull();
    expect(decodeLocalChatState("text")).toBeNull();
    expect(decodeLocalChatState({ schemaVersion: 99, conversations: [] })).toBeNull();
    expect(decodeLocalChatState({ schemaVersion: LOCAL_CHAT_SCHEMA_VERSION })).toBeNull();
    expect(
      decodeLocalChatState({ schemaVersion: LOCAL_CHAT_SCHEMA_VERSION, conversations: "nope" }),
    ).toBeNull();
  });

  it("salvages valid entries and drops broken ones", () => {
    const decoded = decodeLocalChatState({
      schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
      config: { ...VALID_CONFIG, model: "  llama3.2  " },
      conversations: [
        null,
        "bad",
        { id: "", title: "No id", messages: [] },
        {
          id: "a",
          title: "   ",
          createdAt: "bad",
          updatedAt: 500,
          messages: [
            null,
            { id: "ok", role: "user", content: "Hi", createdAt: 500 },
            { id: "bad-role", role: "system", content: "Nope" },
            { id: "no-content", role: "assistant" },
          ],
        },
        {
          id: "a",
          title: "Duplicate id",
          createdAt: 999,
          updatedAt: 999,
          messages: [],
        },
        { id: "b", title: "Second", createdAt: 800, updatedAt: "bad", messages: [] },
      ],
      activeConversationId: "missing",
    });
    expect(decoded).not.toBeNull();
    expect(decoded?.config.model).toBe("llama3.2");
    expect(decoded?.conversations.map((item) => item.id)).toEqual(["b", "a"]);
    const first = decoded?.conversations[0];
    expect(first).toMatchObject({ id: "b", title: "Second", createdAt: 800, updatedAt: 800 });
    const second = decoded?.conversations[1];
    expect(second?.title).toBe(DEFAULT_CONVERSATION_TITLE);
    expect(second?.createdAt).toBe(0);
    expect(second?.updatedAt).toBe(500);
    expect(second?.messages).toEqual([{ id: "ok", role: "user", content: "Hi", createdAt: 500 }]);
    expect(decoded?.activeConversationId).toBe("b");
  });

  it("keeps a valid active conversation and handles an empty list", () => {
    const state = persistedFixture();
    const decoded = decodeLocalChatState({
      schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
      config: VALID_CONFIG,
      conversations: state.conversations,
      activeConversationId: "older",
    });
    expect(decoded?.activeConversationId).toBe("older");

    const empty = decodeLocalChatState({
      schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
      config: null,
      conversations: [],
      activeConversationId: "ghost",
    });
    expect(empty).toEqual({
      schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
      config: DEFAULT_LOCAL_CHAT_CONFIG,
      conversations: [],
      activeConversationId: null,
    });
  });
});

describe("conversation helpers", () => {
  it("sorts by recency without mutating the input", () => {
    const older = conversation("older", 1);
    const newer = conversation("newer", 2);
    const input = [older, newer];
    const sorted = sortConversationsByRecency(input);
    expect(sorted.map((item) => item.id)).toEqual(["newer", "older"]);
    expect(input.map((item) => item.id)).toEqual(["older", "newer"]);
  });

  it("derives compact titles from the first message", () => {
    expect(deriveConversationTitle("  Hello \n  there  ")).toBe("Hello there");
    expect(deriveConversationTitle("   ")).toBe(DEFAULT_CONVERSATION_TITLE);
    const long = deriveConversationTitle("a".repeat(80));
    expect(long).toHaveLength(48);
    expect(long.endsWith("…")).toBe(true);
    expect(deriveConversationTitle("word ".repeat(20)).endsWith("…")).toBe(true);
  });

  it("builds wire messages with an optional system prompt and history limit", () => {
    const conv = conversation("c", 4, [
      message("1", "user", "one"),
      message("2", "assistant", "two"),
      message("3", "user", "three"),
      message("4", "assistant", "four"),
    ]);
    expect(buildWireMessages(conv, { systemPrompt: " Be brief ", historyLimit: 2 })).toEqual([
      { role: "system", content: "Be brief" },
      { role: "user", content: "three" },
      { role: "assistant", content: "four" },
    ]);
    expect(buildWireMessages(conv, { systemPrompt: "   ", historyLimit: 30 })).toHaveLength(4);
    const withBlank = conversation("d", 1, [
      message("1", "user", "one"),
      message("2", "assistant", "   "),
    ]);
    expect(buildWireMessages(withBlank, { systemPrompt: "", historyLimit: 30 })).toEqual([
      { role: "user", content: "one" },
    ]);
  });

  it("builds previews and message count labels", () => {
    expect(conversationPreview(conversation("empty", 1))).toBe("No messages yet");
    expect(conversationPreview(conversation("blank", 1, [message("m", "user", "  \n ")]))).toBe(
      "No messages yet",
    );
    expect(
      conversationPreview(conversation("short", 1, [message("m", "user", "Hello\n world")])),
    ).toBe("Hello world");
    const longPreview = conversationPreview(
      conversation("long", 1, [message("m", "assistant", "x".repeat(120))]),
    );
    expect(longPreview).toHaveLength(96);
    expect(longPreview.endsWith("…")).toBe(true);
    expect(conversationMessageCountLabel(0)).toBe("0 messages");
    expect(conversationMessageCountLabel(1)).toBe("1 message");
    expect(conversationMessageCountLabel(3)).toBe("3 messages");
  });

  it("formats relative times", () => {
    const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
    const minute = 60_000;
    const hour = 60 * minute;
    const day = 24 * hour;
    expect(formatRelativeTime(now - 30_000, now)).toBe("Just now");
    expect(formatRelativeTime(now + 5_000, now)).toBe("Just now");
    expect(formatRelativeTime(now - 5 * minute, now)).toBe("5m ago");
    expect(formatRelativeTime(now - 2 * hour, now)).toBe("2h ago");
    expect(formatRelativeTime(now - 30 * hour, now)).toBe("Yesterday");
    expect(formatRelativeTime(now - 3 * day, now)).toBe("3d ago");
    const old = new Date(2025, 0, 5, 12, 0, 0).getTime();
    expect(formatRelativeTime(old, now)).toBe("Jan 5, 2025");
  });
});

describe("settings input parsing", () => {
  it("parses optional temperature", () => {
    expect(parseTemperatureInput("")).toEqual({ ok: true, value: null });
    expect(parseTemperatureInput("   ")).toEqual({ ok: true, value: null });
    expect(parseTemperatureInput("0.7")).toEqual({ ok: true, value: 0.7 });
    expect(parseTemperatureInput("1,2")).toEqual({ ok: true, value: 1.2 });
    expect(parseTemperatureInput("0")).toEqual({ ok: true, value: 0 });
    expect(parseTemperatureInput("2")).toEqual({ ok: true, value: 2 });
    expect(parseTemperatureInput("2.1")).toEqual({
      ok: false,
      reason: "Temperature must be between 0 and 2.",
    });
    expect(parseTemperatureInput("-0.1")).toEqual({
      ok: false,
      reason: "Temperature must be between 0 and 2.",
    });
    expect(parseTemperatureInput("hot")).toEqual({
      ok: false,
      reason: "Temperature must be a number between 0 and 2.",
    });
  });

  it("parses optional max tokens", () => {
    expect(parseMaxTokensInput("")).toEqual({ ok: true, value: null });
    expect(parseMaxTokensInput("256")).toEqual({ ok: true, value: 256 });
    expect(parseMaxTokensInput("1")).toEqual({ ok: true, value: 1 });
    expect(parseMaxTokensInput("131072")).toEqual({ ok: true, value: 131072 });
    expect(parseMaxTokensInput("0")).toEqual({
      ok: false,
      reason: `Max tokens must be between 1 and ${LOCAL_CHAT_MAX_TOKENS_MAX}.`,
    });
    expect(parseMaxTokensInput("1.5")).toEqual({
      ok: false,
      reason: "Max tokens must be a whole number.",
    });
    expect(parseMaxTokensInput("many")).toEqual({
      ok: false,
      reason: "Max tokens must be a whole number.",
    });
    expect(parseMaxTokensInput("999999")).toEqual({
      ok: false,
      reason: `Max tokens must be between 1 and ${LOCAL_CHAT_MAX_TOKENS_MAX}.`,
    });
  });

  it("parses the required history limit", () => {
    expect(parseHistoryLimitInput("")).toEqual({
      ok: false,
      reason: `History length must be a whole number between ${LOCAL_CHAT_HISTORY_LIMIT_MIN} and ${LOCAL_CHAT_HISTORY_LIMIT_MAX}.`,
    });
    expect(parseHistoryLimitInput("2")).toEqual({ ok: true, value: 2 });
    expect(parseHistoryLimitInput("200")).toEqual({ ok: true, value: 200 });
    expect(parseHistoryLimitInput("1")).toEqual({
      ok: false,
      reason: `History length must be between ${LOCAL_CHAT_HISTORY_LIMIT_MIN} and ${LOCAL_CHAT_HISTORY_LIMIT_MAX}.`,
    });
    expect(parseHistoryLimitInput("201")).toEqual({
      ok: false,
      reason: `History length must be between ${LOCAL_CHAT_HISTORY_LIMIT_MIN} and ${LOCAL_CHAT_HISTORY_LIMIT_MAX}.`,
    });
    expect(parseHistoryLimitInput("5.5")).toEqual({
      ok: false,
      reason: `History length must be a whole number between ${LOCAL_CHAT_HISTORY_LIMIT_MIN} and ${LOCAL_CHAT_HISTORY_LIMIT_MAX}.`,
    });
  });

  it("clamps history limits", () => {
    expect(clampLocalChatHistoryLimit(Number.NaN)).toBe(DEFAULT_LOCAL_CHAT_HISTORY_LIMIT);
    expect(clampLocalChatHistoryLimit(1)).toBe(LOCAL_CHAT_HISTORY_LIMIT_MIN);
    expect(clampLocalChatHistoryLimit(500)).toBe(LOCAL_CHAT_HISTORY_LIMIT_MAX);
    expect(clampLocalChatHistoryLimit(12.6)).toBe(13);
  });
});

describe("buildLocalChatConfigForm", () => {
  const validFields = {
    baseUrl: "  http://192.168.1.20:11434  ",
    apiFormat: "ollama" as const,
    model: " llama3.2 ",
    systemPrompt: "  Be brief.  ",
    temperatureText: "0,7",
    maxTokensText: "",
    historyLimitText: "30",
  };

  it("builds a trimmed, validated config from raw form fields", () => {
    const result = buildLocalChatConfigForm(validFields);
    expect(result).toEqual({
      ok: true,
      config: {
        baseUrl: "http://192.168.1.20:11434",
        apiFormat: "ollama",
        model: "llama3.2",
        systemPrompt: "Be brief.",
        temperature: 0.7,
        maxTokens: null,
        historyLimit: 30,
      },
    });
  });

  it("returns the first field problem instead of a config", () => {
    expect(buildLocalChatConfigForm({ ...validFields, temperatureText: "9" })).toEqual({
      ok: false,
      reason: "Temperature must be between 0 and 2.",
    });
    expect(
      buildLocalChatConfigForm({ ...validFields, maxTokensText: "abc", temperatureText: "1" }),
    ).toEqual({ ok: false, reason: "Max tokens must be a whole number." });
    expect(
      buildLocalChatConfigForm({
        ...validFields,
        historyLimitText: "",
        temperatureText: "1",
        maxTokensText: "",
      }),
    ).toEqual({
      ok: false,
      reason: `History length must be a whole number between ${LOCAL_CHAT_HISTORY_LIMIT_MIN} and ${LOCAL_CHAT_HISTORY_LIMIT_MAX}.`,
    });
  });

  it("rejects a missing model or endpoint like the chat itself would", () => {
    expect(buildLocalChatConfigForm({ ...validFields, model: "   " })).toEqual({
      ok: false,
      reason: "Model is required.",
    });
    expect(buildLocalChatConfigForm({ ...validFields, baseUrl: "not a url" })).toEqual({
      ok: false,
      reason: "Endpoint URL is not a valid URL.",
    });
  });
});

describe("memory local chat storage", () => {
  it("loads, saves and removes values while counting writes", async () => {
    const storage = createMemoryLocalChatStorage();
    expect(await storage.load()).toBeNull();
    expect(storage.read()).toBeNull();
    await storage.save("first");
    await storage.save("second");
    expect(await storage.load()).toBe("second");
    expect(storage.read()).toBe("second");
    expect(storage.writeCount()).toBe(2);
    await storage.remove();
    expect(await storage.load()).toBeNull();
    expect(storage.read()).toBeNull();

    const seeded = createMemoryLocalChatStorage("seed");
    expect(await seeded.load()).toBe("seed");
    expect(seeded.writeCount()).toBe(0);
  });
});
