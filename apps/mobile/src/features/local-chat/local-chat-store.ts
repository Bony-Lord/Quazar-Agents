import { useSyncExternalStore } from "react";

import {
  sendChat,
  type LocalChatMessage,
  type LocalChatResult,
  type LocalChatSendOptions,
} from "./local-chat-client";
import {
  buildWireMessages,
  createEmptyPersistedLocalChatState,
  decodeLocalChatState,
  DEFAULT_CONVERSATION_TITLE,
  DEFAULT_LOCAL_CHAT_CONFIG,
  deriveConversationTitle,
  encodeLocalChatState,
  LOCAL_CHAT_SCHEMA_VERSION,
  sanitizeLocalChatConfig,
  sortConversationsByRecency,
  validateLocalChatConfig,
  type LocalChatConfig,
  type LocalChatConversation,
  type LocalChatStoredMessage,
  type PersistedLocalChatState,
} from "./local-chat-model";
import { expoLocalChatStorage, type LocalChatStorage } from "./local-chat-storage";

export type { LocalChatConfig } from "./local-chat-model";

export type LocalChatState = {
  readonly config: LocalChatConfig;
  readonly conversations: ReadonlyArray<LocalChatConversation>;
  readonly activeConversationId: string | null;
  /** True once persisted data has been read (or reading failed). */
  readonly hydrated: boolean;
  /** Conversation currently waiting for a reply, if any. */
  readonly sendingConversationId: string | null;
  /** Transient error of the last send or retry attempt. */
  readonly error: string | null;
  /** Set while reading or writing on-device storage fails. */
  readonly storageError: string | null;
};

export type LocalChatSendFn = (
  baseUrl: string,
  model: string,
  messages: ReadonlyArray<LocalChatMessage>,
  signal: AbortSignal,
  options?: LocalChatSendOptions,
) => Promise<LocalChatResult>;

export type LocalChatStoreDeps = {
  readonly storage?: LocalChatStorage;
  readonly send?: LocalChatSendFn;
  readonly now?: () => number;
  readonly createId?: () => string;
};

export type LocalChatStore = {
  readonly getState: () => LocalChatState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly hydrate: () => Promise<void>;
  readonly flush: () => Promise<void>;
  readonly setConfig: (patch: Partial<LocalChatConfig>) => void;
  readonly newConversation: () => string;
  readonly selectConversation: (conversationId: string) => void;
  readonly renameConversation: (conversationId: string, title: string) => void;
  readonly clearConversation: (conversationId: string) => void;
  readonly deleteConversation: (conversationId: string) => void;
  readonly deleteAllConversations: () => void;
  readonly sendMessage: (text: string) => Promise<void>;
  readonly retryLastMessage: () => Promise<void>;
  readonly stopSending: () => void;
  readonly dismissError: () => void;
  readonly dismissStorageError: () => void;
};

const MAX_STORED_ERROR_LENGTH = 600;

let localIdCounter = 0;

function createLocalId(): string {
  localIdCounter = (localIdCounter + 1) % 1_000_000;
  const random = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `lc_${Date.now().toString(36)}_${localIdCounter.toString(36)}_${random}`;
}

function initialState(): LocalChatState {
  return {
    config: DEFAULT_LOCAL_CHAT_CONFIG,
    conversations: [],
    activeConversationId: null,
    hydrated: false,
    sendingConversationId: null,
    error: null,
    storageError: null,
  };
}

function replaceConversation(
  conversations: ReadonlyArray<LocalChatConversation>,
  updated: LocalChatConversation,
): ReadonlyArray<LocalChatConversation> {
  return sortConversationsByRecency(
    conversations.map((conversation) => (conversation.id === updated.id ? updated : conversation)),
  );
}

function persistedSnapshot(state: LocalChatState): PersistedLocalChatState {
  return {
    schemaVersion: LOCAL_CHAT_SCHEMA_VERSION,
    config: state.config,
    conversations: state.conversations,
    activeConversationId: state.activeConversationId,
  };
}

/** Create an isolated store. The app uses the module singleton below; tests build their own. */
export function createLocalChatStore(deps: LocalChatStoreDeps = {}): LocalChatStore {
  const storage = deps.storage ?? expoLocalChatStorage;
  const sendFn: LocalChatSendFn = deps.send ?? sendChat;
  const now = deps.now ?? Date.now;
  const createId = deps.createId ?? createLocalId;

  let state = initialState();
  const listeners = new Set<() => void>();
  let hydratePromise: Promise<void> | null = null;
  let persistQueue: Promise<void> = Promise.resolve();
  let requestCounter = 0;
  let activeRequest: { readonly controller: AbortController; readonly id: number } | null = null;

  const emit = (next: LocalChatState): void => {
    state = next;
    for (const listener of listeners) listener();
  };

  const queuePersist = (): Promise<void> => {
    if (!state.hydrated) return Promise.resolve();
    const serialized = encodeLocalChatState(persistedSnapshot(state));
    persistQueue = persistQueue.then(async () => {
      try {
        await storage.save(serialized);
        if (state.storageError !== null) emit({ ...state, storageError: null });
      } catch {
        if (state.storageError === null) {
          emit({ ...state, storageError: "Could not save local chat data on this device." });
        }
      }
    });
    return persistQueue;
  };

  const commit = (patch: Partial<LocalChatState>): void => {
    emit({ ...state, ...patch });
    void queuePersist();
  };

  /** Abort the in-flight request and release the sending slot immediately. */
  const cancelActiveRequest = (): boolean => {
    if (activeRequest === null) return false;
    const request = activeRequest;
    activeRequest = null;
    request.controller.abort();
    return true;
  };

  const hydrate = (): Promise<void> => {
    if (hydratePromise !== null) return hydratePromise;
    hydratePromise = (async () => {
      let next = createEmptyPersistedLocalChatState();
      let storageError: string | null = null;
      try {
        const raw = await storage.load();
        if (raw !== null) {
          let parsedJson: unknown = null;
          try {
            parsedJson = JSON.parse(raw) as unknown;
          } catch {
            parsedJson = null;
          }
          const decoded = decodeLocalChatState(parsedJson);
          if (decoded === null) {
            storageError = "Saved local chat data could not be read and was reset.";
          } else {
            next = decoded;
          }
        }
      } catch {
        storageError = "Could not load saved local chat data from this device.";
      }
      emit({
        ...state,
        config: next.config,
        conversations: next.conversations,
        activeConversationId: next.activeConversationId,
        hydrated: true,
        storageError,
      });
    })();
    return hydratePromise;
  };

  const flush = async (): Promise<void> => {
    await persistQueue;
  };

  const setConfig = (patch: Partial<LocalChatConfig>): void => {
    commit({ config: sanitizeLocalChatConfig({ ...state.config, ...patch }) });
  };

  const newConversation = (): string => {
    const current = state.conversations.find((c) => c.id === state.activeConversationId);
    const wasSending = cancelActiveRequest();
    if (current !== undefined && current.messages.length === 0) {
      if (wasSending || state.sendingConversationId !== null || state.error !== null) {
        commit({ activeConversationId: current.id, sendingConversationId: null, error: null });
      }
      return current.id;
    }
    const timestamp = now();
    const conversation: LocalChatConversation = {
      id: createId(),
      title: DEFAULT_CONVERSATION_TITLE,
      createdAt: timestamp,
      updatedAt: timestamp,
      messages: [],
    };
    commit({
      conversations: sortConversationsByRecency([conversation, ...state.conversations]),
      activeConversationId: conversation.id,
      sendingConversationId: null,
      error: null,
    });
    return conversation.id;
  };

  const selectConversation = (conversationId: string): void => {
    if (!state.conversations.some((c) => c.id === conversationId)) return;
    if (conversationId === state.activeConversationId && state.sendingConversationId === null) {
      if (state.error !== null) emit({ ...state, error: null });
      return;
    }
    cancelActiveRequest();
    commit({ activeConversationId: conversationId, sendingConversationId: null, error: null });
  };

  const renameConversation = (conversationId: string, title: string): void => {
    const nextTitle = deriveConversationTitle(title);
    let changed = false;
    const conversations = state.conversations.map((conversation) => {
      if (conversation.id !== conversationId || conversation.title === nextTitle) return conversation;
      changed = true;
      return { ...conversation, title: nextTitle };
    });
    if (!changed) return;
    commit({ conversations });
  };

  const clearConversation = (conversationId: string): void => {
    const target = state.conversations.find((conversation) => conversation.id === conversationId);
    if (target === undefined) return;
    const stopped = state.sendingConversationId === conversationId ? cancelActiveRequest() : false;
    const timestamp = now();
    const cleared: LocalChatConversation = {
      ...target,
      title: DEFAULT_CONVERSATION_TITLE,
      updatedAt: timestamp,
      messages: [],
    };
    commit({
      conversations: replaceConversation(state.conversations, cleared),
      ...(stopped || state.sendingConversationId === conversationId
        ? { sendingConversationId: null }
        : {}),
      ...(state.activeConversationId === conversationId ? { error: null } : {}),
    });
  };

  const deleteConversation = (conversationId: string): void => {
    const index = state.conversations.findIndex((c) => c.id === conversationId);
    if (index === -1) return;
    if (state.sendingConversationId === conversationId) cancelActiveRequest();
    const conversations = state.conversations.filter((c) => c.id !== conversationId);
    let activeConversationId = state.activeConversationId;
    if (activeConversationId === conversationId) {
      activeConversationId = conversations[Math.min(index, conversations.length - 1)]?.id ?? null;
    }
    commit({
      conversations,
      activeConversationId,
      sendingConversationId:
        state.sendingConversationId === conversationId ? null : state.sendingConversationId,
      error: activeConversationId === null ? null : state.error,
    });
  };

  const deleteAllConversations = (): void => {
    cancelActiveRequest();
    commit({
      conversations: [],
      activeConversationId: null,
      sendingConversationId: null,
      error: null,
    });
  };

  const runCompletion = async (
    conversationId: string,
    config: LocalChatConfig,
    wireMessages: ReadonlyArray<LocalChatMessage>,
  ): Promise<void> => {
    const controller = new AbortController();
    requestCounter += 1;
    const requestId = requestCounter;
    activeRequest = { controller, id: requestId };

    let result: LocalChatResult;
    try {
      result = await sendFn(
        config.baseUrl.trim(),
        config.model.trim(),
        wireMessages,
        controller.signal,
        {
          apiFormat: config.apiFormat,
          temperature: config.temperature,
          maxTokens: config.maxTokens,
        },
      );
    } catch (error) {
      result = {
        kind: "error",
        error:
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "Failed to reach the endpoint.",
      };
    }

    // A newer request or an explicit stop owns the store now; drop this stale result.
    if (activeRequest?.id !== requestId) return;
    activeRequest = null;
    const sendingConversationId =
      state.sendingConversationId === conversationId ? null : state.sendingConversationId;

    const target = state.conversations.find((c) => c.id === conversationId);
    if (target === undefined) {
      emit({ ...state, sendingConversationId });
      return;
    }

    if (result.kind === "ok") {
      const completedAt = now();
      const reply: LocalChatStoredMessage = {
        id: createId(),
        role: "assistant",
        content: result.content,
        createdAt: completedAt,
      };
      const updated: LocalChatConversation = {
        ...target,
        updatedAt: completedAt,
        messages: [...target.messages, reply],
      };
      emit({
        ...state,
        conversations: replaceConversation(state.conversations, updated),
        sendingConversationId,
        error: null,
      });
      void queuePersist();
      return;
    }

    if (result.error === "Cancelled.") {
      emit({ ...state, sendingConversationId });
      return;
    }

    emit({
      ...state,
      sendingConversationId,
      error: result.error.slice(0, MAX_STORED_ERROR_LENGTH),
    });
  };

  const sendMessage = async (text: string): Promise<void> => {
    const content = text.trim();
    if (content.length === 0) return;
    if (activeRequest !== null) {
      emit({ ...state, error: "Wait for the current reply to finish or stop it first." });
      return;
    }
    const configCheck = validateLocalChatConfig(state.config);
    if (!configCheck.ok) {
      emit({ ...state, error: configCheck.reason });
      return;
    }
    const config = state.config;
    const timestamp = now();
    const existing = state.conversations.find((c) => c.id === state.activeConversationId);
    let conversation: LocalChatConversation;
    let conversations: ReadonlyArray<LocalChatConversation>;
    if (existing !== undefined) {
      conversation = {
        ...existing,
        title:
          existing.messages.length === 0 ? deriveConversationTitle(content) : existing.title,
        updatedAt: timestamp,
        messages: [
          ...existing.messages,
          { id: createId(), role: "user", content, createdAt: timestamp },
        ],
      };
      conversations = replaceConversation(state.conversations, conversation);
    } else {
      conversation = {
        id: createId(),
        title: deriveConversationTitle(content),
        createdAt: timestamp,
        updatedAt: timestamp,
        messages: [{ id: createId(), role: "user", content, createdAt: timestamp }],
      };
      conversations = sortConversationsByRecency([conversation, ...state.conversations]);
    }
    const wireMessages = buildWireMessages(conversation, config);
    emit({
      ...state,
      conversations,
      activeConversationId: conversation.id,
      sendingConversationId: conversation.id,
      error: null,
    });
    void queuePersist();
    await runCompletion(conversation.id, config, wireMessages);
  };

  const retryLastMessage = async (): Promise<void> => {
    if (activeRequest !== null) return;
    const configCheck = validateLocalChatConfig(state.config);
    if (!configCheck.ok) {
      emit({ ...state, error: configCheck.reason });
      return;
    }
    const conversation = state.conversations.find((c) => c.id === state.activeConversationId);
    const last = conversation?.messages[conversation.messages.length - 1];
    if (conversation === undefined || last === undefined || last.role !== "user") return;
    const config = state.config;
    const wireMessages = buildWireMessages(conversation, config);
    emit({ ...state, sendingConversationId: conversation.id, error: null });
    await runCompletion(conversation.id, config, wireMessages);
  };

  const stopSending = (): void => {
    const stopped = cancelActiveRequest();
    if (stopped || state.sendingConversationId !== null) {
      emit({ ...state, sendingConversationId: null });
    }
  };

  const dismissError = (): void => {
    if (state.error !== null) emit({ ...state, error: null });
  };

  const dismissStorageError = (): void => {
    if (state.storageError !== null) emit({ ...state, storageError: null });
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hydrate,
    flush,
    setConfig,
    newConversation,
    selectConversation,
    renameConversation,
    clearConversation,
    deleteConversation,
    deleteAllConversations,
    sendMessage,
    retryLastMessage,
    stopSending,
    dismissError,
    dismissStorageError,
  };
}

/** App-wide store backed by the device file system. */
export const localChatStore: LocalChatStore = createLocalChatStore();

/** Subscribe a component to the local chat state. */
export function useLocalChat(): LocalChatState {
  return useSyncExternalStore(
    localChatStore.subscribe,
    localChatStore.getState,
    localChatStore.getState,
  );
}

export function useLocalChatConfig(): LocalChatConfig {
  return useLocalChat().config;
}

export function useSetLocalChatConfig(): (patch: Partial<LocalChatConfig>) => void {
  return localChatStore.setConfig;
}
