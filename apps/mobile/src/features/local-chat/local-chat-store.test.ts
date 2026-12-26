import { describe, expect, it } from "vite-plus/test";

import type {
  LocalChatMessage,
  LocalChatResult,
  LocalChatSendOptions,
} from "./local-chat-client";
import {
  DEFAULT_LOCAL_CHAT_CONFIG,
  LOCAL_CHAT_SCHEMA_VERSION,
  type LocalChatConfig,
} from "./local-chat-model";
import { createMemoryLocalChatStorage, type LocalChatStorage } from "./local-chat-storage";
import {
  createLocalChatStore,
  type LocalChatSendFn,
  type LocalChatStore,
} from "./local-chat-store";

const READY_CONFIG: LocalChatConfig = {
  baseUrl: "http://127.0.0.1:1234/v1",
  apiFormat: "openai",
  model: "local-model",
  systemPrompt: "",
  temperature: null,
  maxTokens: null,
  historyLimit: 30,
};

type SendCall = {
  readonly baseUrl: string;
  readonly model: string;
  readonly messages: ReadonlyArray<LocalChatMessage>;
  readonly signal: AbortSignal;
  readonly options: LocalChatSendOptions | undefined;
};

type HarnessOptions = {
  readonly send?: LocalChatSendFn;
  readonly initial?: string | null;
  readonly nowRef?: { value: number };
  readonly storage?: LocalChatStorage;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createHarness(options: HarnessOptions = {}) {
  const storage = createMemoryLocalChatStorage(options.initial ?? null);
  const calls: SendCall[] = [];
  const nowRef = options.nowRef ?? { value: 1_000 };
  let idCounter = 0;
  const customSend = options.send;
  const send: LocalChatSendFn = async (baseUrl, model, messages, signal, sendOptions) => {
    calls.push({ baseUrl, model, messages, signal, options: sendOptions });
    return customSend
      ? customSend(baseUrl, model, messages, signal, sendOptions)
      : { kind: "ok", content: "Reply" };
  };
  const store: LocalChatStore = createLocalChatStore({
    storage: options.storage ?? storage,
    send,
    now: () => nowRef.value,
    createId: () => `id-${++idCounter}`,
  });
  return { store, storage, calls, nowRef, setNow: (value: number) => (nowRef.value = value) };
}

describe("local chat store hydration", () => {
  it("starts unhydrated with defaults and hydrates an empty device once", async () => {
    const base = createMemoryLocalChatStorage();
    let loads = 0;
    const storage: LocalChatStorage = {
      load: async () => {
        loads += 1;
        return base.load();
      },
      save: base.save,
      remove: base.remove,
    };
    const store = createLocalChatStore({
      storage,
      send: async () => ({ kind: "ok", content: "unused" }),
    });

    expect(store.getState()).toMatchObject({
      config: DEFAULT_LOCAL_CHAT_CONFIG,
      conversations: [],
      activeConversationId: null,
      hydrated: false,
      sendingConversationId: null,
      error: null,
      storageError: null,
    });

    await Promise.all([store.hydrate(), store.hydrate()]);
    await store.hydrate();
    expect(loads).toBe(1);
    expect(store.getState()).toMatchObject({
      config: DEFAULT_LOCAL_CHAT_CONFIG,
      conversations: [],
      activeConversationId: null,
      hydrated: true,
      storageError: null,
    });
  });

  it("restores saved config and conversations with the stored active chat", async () => {
    const saved = JSON.stringify({
      schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
      config: READY_CONFIG,
      conversations: [
        {
          id: "older",
          title: "Older",
          createdAt: 100,
          updatedAt: 100,
          messages: [{ id: "m1", role: "user", content: "Hi", createdAt: 100 }],
        },
        {
          id: "newer",
          title: "Newer",
          createdAt: 200,
          updatedAt: 300,
          messages: [
            { id: "m2", role: "user", content: "Hello", createdAt: 200 },
            { id: "m3", role: "assistant", content: "Hi!", createdAt: 300 },
          ],
        },
      ],
      activeConversationId: "older",
    });
    const { store } = createHarness({ initial: saved });

    await store.hydrate();

    const state = store.getState();
    expect(state.hydrated).toBe(true);
    expect(state.storageError).toBeNull();
    expect(state.config).toEqual(READY_CONFIG);
    expect(state.conversations.map((conversation) => conversation.id)).toEqual(["newer", "older"]);
    expect(state.activeConversationId).toBe("older");
  });

  it("resets unreadable data and reports a storage error", async () => {
    const corrupt = createHarness({ initial: "{not json" });
    await corrupt.store.hydrate();
    expect(corrupt.store.getState().hydrated).toBe(true);
    expect(corrupt.store.getState().conversations).toEqual([]);
    expect(corrupt.store.getState().config).toEqual(DEFAULT_LOCAL_CHAT_CONFIG);
    expect(corrupt.store.getState().storageError).toBe(
      "Saved local chat data could not be read and was reset.",
    );
    corrupt.store.dismissStorageError();
    expect(corrupt.store.getState().storageError).toBeNull();

    const wrongVersion = createHarness({
      initial: JSON.stringify({ schemaVersion: 999, conversations: [] }),
    });
    await wrongVersion.store.hydrate();
    expect(wrongVersion.store.getState().storageError).toBe(
      "Saved local chat data could not be read and was reset.",
    );
  });

  it("reports a read failure without crashing", async () => {
    const failingStorage: LocalChatStorage = {
      load: async () => {
        throw new Error("no access");
      },
      save: async () => {},
      remove: async () => {},
    };
    const store = createLocalChatStore({
      storage: failingStorage,
      send: async () => ({ kind: "ok", content: "unused" }),
    });
    await store.hydrate();
    expect(store.getState().hydrated).toBe(true);
    expect(store.getState().storageError).toBe(
      "Could not load saved local chat data from this device.",
    );

    const saveFailingStorage: LocalChatStorage = {
      load: async () => null,
      save: async () => {
        throw new Error("disk full");
      },
      remove: async () => {},
    };
    const saveFailing = createLocalChatStore({
      storage: saveFailingStorage,
      send: async () => ({ kind: "ok", content: "unused" }),
    });
    await saveFailing.hydrate();
    saveFailing.setConfig({ baseUrl: "http://127.0.0.1:11434" });
    await saveFailing.flush();
    expect(saveFailing.getState().storageError).toBe(
      "Could not save local chat data on this device.",
    );
    saveFailing.dismissStorageError();
    expect(saveFailing.getState().storageError).toBeNull();
  });
});

describe("local chat store configuration", () => {
  it("sanitizes config patches and persists them after hydration", async () => {
    const { store, storage } = createHarness();
    await store.hydrate();

    store.setConfig({
      baseUrl: "  http://127.0.0.1:11434  ",
      apiFormat: "ollama",
      model: "  llama3.2  ",
      systemPrompt: "Be brief.",
      temperature: 5,
      maxTokens: 0,
      historyLimit: 1,
    });
    await store.flush();

    expect(store.getState().config).toEqual({
      baseUrl: "http://127.0.0.1:11434",
      apiFormat: "ollama",
      model: "llama3.2",
      systemPrompt: "Be brief.",
      temperature: 2,
      maxTokens: 1,
      historyLimit: 2,
    });
    const saved = JSON.parse(storage.read() ?? "null") as {
      schemaVersion: number;
      config: LocalChatConfig;
    };
    expect(saved.schemaVersion).toBe(LOCAL_CHAT_SCHEMA_VERSION);
    expect(saved.config).toEqual(store.getState().config);
    expect(storage.writeCount()).toBe(1);
  });

  it("does not persist before hydration completes", async () => {
    const { store, storage } = createHarness();
    store.setConfig({ baseUrl: "http://127.0.0.1:11434" });
    await store.flush();
    expect(storage.read()).toBeNull();
    expect(store.getState().config.baseUrl).toBe("http://127.0.0.1:11434");
  });
});

describe("local chat store sending", () => {
  it("refuses to send until endpoint and model are configured", async () => {
    const { store, calls } = createHarness();
    await store.hydrate();

    await store.sendMessage("Hello");
    expect(calls).toHaveLength(0);
    expect(store.getState().error).toBe("Endpoint URL is required.");
    expect(store.getState().conversations).toEqual([]);

    store.setConfig({ baseUrl: "http://127.0.0.1:11434", apiFormat: "ollama" });
    await store.sendMessage("Hello");
    expect(calls).toHaveLength(0);
    expect(store.getState().error).toBe("Model is required.");
    expect(store.getState().conversations).toEqual([]);

    store.setConfig({ model: "llama3.2" });
    await store.sendMessage("   ");
    expect(calls).toHaveLength(0);
    expect(store.getState().conversations).toEqual([]);
  });

  it("sends a message, titles the chat from it and appends the reply", async () => {
    const { store, calls, storage, setNow } = createHarness();
    await store.hydrate();
    store.setConfig({
      ...READY_CONFIG,
      baseUrl: "  http://127.0.0.1:1234/v1  ",
      model: " local-model ",
      systemPrompt: "Be brief ",
      temperature: 0.4,
      maxTokens: 256,
    });
    await store.flush();

    setNow(5_000);
    const pending = store.sendMessage("  Hello there  ");
    expect(store.getState().sendingConversationId).not.toBeNull();
    const conversationId = store.getState().activeConversationId;
    expect(conversationId).not.toBeNull();
    expect(store.getState().conversations).toHaveLength(1);
    const started = store.getState().conversations[0]!;
    expect(started).toMatchObject({ id: conversationId, title: "Hello there", updatedAt: 5_000 });
    expect(started.messages).toEqual([
      { id: started.messages[0]!.id, role: "user", content: "Hello there", createdAt: 5_000 },
    ]);

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.baseUrl).toBe("http://127.0.0.1:1234/v1");
    expect(call.model).toBe("local-model");
    expect(call.messages).toEqual([
      { role: "system", content: "Be brief" },
      { role: "user", content: "Hello there" },
    ]);
    expect(call.options).toEqual({ apiFormat: "openai", temperature: 0.4, maxTokens: 256 });
    expect(call.signal.aborted).toBe(false);

    await pending;
    expect(store.getState().sendingConversationId).toBeNull();
    expect(store.getState().error).toBeNull();
    const finished = store.getState().conversations[0]!;
    expect(finished.id).toBe(conversationId);
    expect(finished.messages).toHaveLength(2);
    expect(finished.messages[1]).toMatchObject({
      role: "assistant",
      content: "Reply",
      createdAt: 5_000,
    });
    await store.flush();
    expect(storage.read()).toContain("Reply");

    setNow(6_000);
    await store.sendMessage("Second question");
    const next = store.getState().conversations[0]!;
    expect(next.id).toBe(conversationId);
    expect(next.title).toBe("Hello there");
    expect(next.messages.map((message) => message.content)).toEqual([
      "Hello there",
      "Reply",
      "Second question",
      "Reply",
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.messages).toEqual([
      { role: "system", content: "Be brief" },
      { role: "user", content: "Hello there" },
      { role: "assistant", content: "Reply" },
      { role: "user", content: "Second question" },
    ]);
  });

  it("respects historyLimit when building request context", async () => {
    const { store, calls } = createHarness();
    await store.hydrate();
    store.setConfig({ ...READY_CONFIG, historyLimit: 2, systemPrompt: "Sys" });

    await store.sendMessage("One");
    await store.sendMessage("Two");
    await store.sendMessage("Three");

    expect(calls[2]?.messages).toEqual([
      { role: "system", content: "Sys" },
      { role: "assistant", content: "Reply" },
      { role: "user", content: "Three" },
    ]);
  });

  it("reuses an existing empty conversation instead of creating duplicates", async () => {
    const { store } = createHarness();
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    const id = store.newConversation();
    expect(store.getState().conversations).toHaveLength(1);
    expect(store.newConversation()).toBe(id);
    expect(store.getState().conversations).toHaveLength(1);

    await store.sendMessage("First");
    expect(store.getState().conversations).toHaveLength(1);
    expect(store.getState().conversations[0]?.id).toBe(id);
    expect(store.getState().activeConversationId).toBe(id);
  });

  it("stores errors, reports thrown failures and retries without duplicating the user message", async () => {
    let attempt = 0;
    const { store, calls } = createHarness({
      send: async () => {
        attempt += 1;
        return attempt === 1
          ? {
              kind: "error",
              error: "Endpoint error (HTTP 503 Service Unavailable): overloaded",
            }
          : { kind: "ok", content: "Recovered" };
      },
    });
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    await store.sendMessage("Hello");
    expect(store.getState().error).toBe(
      "Endpoint error (HTTP 503 Service Unavailable): overloaded",
    );
    expect(store.getState().sendingConversationId).toBeNull();
    expect(store.getState().conversations[0]?.messages).toHaveLength(1);

    await store.retryLastMessage();
    expect(calls).toHaveLength(2);
    expect(store.getState().error).toBeNull();
    const conversation = store.getState().conversations[0]!;
    expect(conversation.messages).toHaveLength(2);
    expect(conversation.messages[1]).toMatchObject({
      role: "assistant",
      content: "Recovered",
    });

    await store.retryLastMessage();
    expect(calls).toHaveLength(2);
    expect(store.getState().conversations[0]?.messages).toHaveLength(2);

    const throwing = createHarness({
      send: async () => {
        throw new Error("socket closed");
      },
    });
    await throwing.store.hydrate();
    throwing.store.setConfig(READY_CONFIG);
    await throwing.store.sendMessage("Hello");
    expect(throwing.store.getState().error).toBe("socket closed");
    throwing.store.dismissError();
    expect(throwing.store.getState().error).toBeNull();
  });

  it("ignores retry when there is nothing to retry", async () => {
    const { store, calls } = createHarness();
    await store.hydrate();
    store.setConfig(READY_CONFIG);
    await store.retryLastMessage();
    expect(calls).toHaveLength(0);
    expect(store.getState().error).toBeNull();
  });

  it("blocks a second send while a reply is in flight", async () => {
    const pendingResult = deferred<LocalChatResult>();
    const { store, calls } = createHarness({ send: () => pendingResult.promise });
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    const first = store.sendMessage("First");
    await store.sendMessage("Second");

    expect(calls).toHaveLength(1);
    expect(store.getState().error).toBe("Wait for the current reply to finish or stop it first.");

    pendingResult.resolve({ kind: "ok", content: "Done" });
    await first;
    expect(store.getState().error).toBeNull();
    expect(store.getState().conversations[0]?.messages.map((message) => message.content)).toEqual([
      "First",
      "Done",
    ]);
  });

  it("stops an in-flight reply and ignores its late result", async () => {
    const pendingResult = deferred<LocalChatResult>();
    const { store, calls } = createHarness({ send: () => pendingResult.promise });
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    const first = store.sendMessage("Hello");
    const signal = calls[0]!.signal;
    expect(signal.aborted).toBe(false);

    store.stopSending();
    expect(signal.aborted).toBe(true);
    expect(store.getState().sendingConversationId).toBeNull();

    pendingResult.resolve({ kind: "ok", content: "Too late" });
    await first;
    expect(store.getState().conversations[0]?.messages).toHaveLength(1);
    expect(store.getState().error).toBeNull();
    expect(store.getState().sendingConversationId).toBeNull();
  });

  it("does not store an error for a cancelled result", async () => {
    const pendingResult = deferred<LocalChatResult>();
    const { store } = createHarness({ send: () => pendingResult.promise });
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    const first = store.sendMessage("Hello");
    pendingResult.resolve({ kind: "error", error: "Cancelled." });
    await first;
    expect(store.getState().error).toBeNull();
    expect(store.getState().sendingConversationId).toBeNull();
  });

  it("cancels the active reply when switching conversations and ignores the stale answer", async () => {
    let pendingResult: ReturnType<typeof deferred<LocalChatResult>> | null = null;
    const { store, calls } = createHarness({
      send: async () => {
        if (pendingResult !== null) return pendingResult.promise;
        return { kind: "ok", content: "Immediate" };
      },
    });
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    await store.sendMessage("First chat");
    const firstId = store.getState().activeConversationId!;
    const secondId = store.newConversation();
    expect(secondId).not.toBe(firstId);

    store.selectConversation(firstId);
    const gate = deferred<LocalChatResult>();
    pendingResult = gate;
    const pending = store.sendMessage("Pending question");
    const signal = calls[calls.length - 1]!.signal;
    expect(store.getState().sendingConversationId).toBe(firstId);

    store.selectConversation(secondId);
    expect(signal.aborted).toBe(true);
    expect(store.getState().activeConversationId).toBe(secondId);
    expect(store.getState().sendingConversationId).toBeNull();

    gate.resolve({ kind: "ok", content: "Late answer" });
    await pending;

    const firstChat = store.getState().conversations.find((conversation) => conversation.id === firstId)!;
    expect(firstChat.messages.map((message) => message.content)).toEqual([
      "First chat",
      "Immediate",
      "Pending question",
    ]);
    expect(store.getState().activeConversationId).toBe(secondId);
    expect(store.getState().error).toBeNull();
  });

  it("cancels the active reply when starting a new chat", async () => {
    const pendingResult = deferred<LocalChatResult>();
    const { store, calls } = createHarness({ send: () => pendingResult.promise });
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    const pending = store.sendMessage("Hello");
    const signal = calls[0]!.signal;
    const newId = store.newConversation();

    expect(signal.aborted).toBe(true);
    expect(store.getState().sendingConversationId).toBeNull();
    expect(store.getState().activeConversationId).toBe(newId);
    expect(store.getState().conversations).toHaveLength(2);

    pendingResult.resolve({ kind: "ok", content: "Late" });
    await pending;
    const original = store.getState().conversations.find((conversation) => conversation.id !== newId)!;
    expect(original.messages).toHaveLength(1);
  });

  it("notifies subscribers and stops after unsubscribe", async () => {
    const { store } = createHarness();
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    await store.hydrate();
    expect(notifications).toBe(1);
    unsubscribe();
    store.setConfig({ baseUrl: "http://127.0.0.1:11434" });
    expect(notifications).toBe(1);
  });
});

describe("local chat store conversation management", () => {
  it("renames, clears and deletes conversations", async () => {
    const { store, setNow } = createHarness();
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    await store.sendMessage("Original title");
    const id = store.getState().activeConversationId!;
    store.renameConversation(id, "  Renamed \n chat ");
    expect(store.getState().conversations[0]?.title).toBe("Renamed chat");
    store.renameConversation(id, "Renamed chat");
    store.renameConversation("missing", "Whatever");
    expect(store.getState().conversations).toHaveLength(1);
    expect(store.getState().conversations[0]?.title).toBe("Renamed chat");

    store.clearConversation(id);
    expect(store.getState().conversations[0]).toMatchObject({
      id,
      title: "New chat",
      messages: [],
    });
    store.clearConversation("missing");

    store.deleteConversation(id);
    expect(store.getState().conversations).toEqual([]);
    expect(store.getState().activeConversationId).toBeNull();

    await store.sendMessage("First chat");
    const firstId = store.getState().activeConversationId!;
    setNow(2_000);
    const secondId = store.newConversation();
    expect(secondId).not.toBe(firstId);

    store.selectConversation(firstId);
    expect(store.getState().activeConversationId).toBe(firstId);
    store.deleteConversation(firstId);
    expect(store.getState().conversations.map((conversation) => conversation.id)).toEqual([
      secondId,
    ]);
    expect(store.getState().activeConversationId).toBe(secondId);
  });

  it("clears a conversation while sending and drops the late reply", async () => {
    const pendingResult = deferred<LocalChatResult>();
    const { store, calls } = createHarness({ send: () => pendingResult.promise });
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    const pending = store.sendMessage("Long answer");
    const id = store.getState().activeConversationId!;
    const signal = calls[0]!.signal;

    store.clearConversation(id);
    expect(signal.aborted).toBe(true);
    expect(store.getState().sendingConversationId).toBeNull();
    expect(store.getState().conversations[0]).toMatchObject({
      id,
      title: "New chat",
      messages: [],
    });

    pendingResult.resolve({ kind: "ok", content: "Late" });
    await pending;
    expect(store.getState().conversations[0]?.messages).toEqual([]);
  });

  it("deletes all conversations and aborts the active request", async () => {
    const pendingResult = deferred<LocalChatResult>();
    const { store, calls } = createHarness({ send: () => pendingResult.promise });
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    const pending = store.sendMessage("Hello");
    const signal = calls[0]!.signal;

    store.deleteAllConversations();
    expect(signal.aborted).toBe(true);
    expect(store.getState()).toMatchObject({
      conversations: [],
      activeConversationId: null,
      sendingConversationId: null,
      error: null,
    });

    pendingResult.resolve({ kind: "ok", content: "Late" });
    await pending;
    expect(store.getState().conversations).toEqual([]);
    expect(store.getState().error).toBeNull();
  });

  it("ignores selecting an unknown conversation and clears errors when reselecting", async () => {
    const { store } = createHarness();
    await store.hydrate();
    store.setConfig(READY_CONFIG);

    await store.sendMessage("Hello");
    const id = store.getState().activeConversationId!;
    const before = store.getState();
    store.selectConversation("missing");
    expect(store.getState()).toBe(before);

    const failing = createHarness({
      send: async () => ({ kind: "error", error: "offline" }),
    });
    await failing.store.hydrate();
    failing.store.setConfig(READY_CONFIG);
    await failing.store.sendMessage("Hello");
    expect(failing.store.getState().error).toBe("offline");
    failing.store.selectConversation(failing.store.getState().activeConversationId!);
    expect(failing.store.getState().error).toBeNull();
  });
});
