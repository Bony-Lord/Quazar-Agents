import { localChatNotice } from "./local-chat-notice";
import { useGT } from "../../i18n/I18nProvider";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View, type ScrollViewInstance } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import {
  LOCAL_CHAT_SUGGESTIONS,
  MAX_LOCAL_CHAT_MESSAGE_LENGTH,
  endpointHostLabel,
  validateLocalChatConfig,
  type LocalChatConfig,
  type LocalChatStoredMessage,
} from "./local-chat-model";
import type { LocalChatState } from "./local-chat-store";

function MessageBubble(props: { readonly message: LocalChatStoredMessage }) {
  const gt = useGT();
  if (props.message.role === "user") {
    return (
      <View className="items-end">
        <View className="max-w-[88%] rounded-2xl rounded-br-md bg-user-bubble px-4 py-2.5">
          <Text selectable textRole="body" className="text-user-bubble-foreground">
            {props.message.content}
          </Text>
        </View>
      </View>
    );
  }
  return (
    <View className="items-start">
      <View className="max-w-[92%] rounded-2xl rounded-bl-md border border-border bg-card px-4 py-2.5">
        <Text selectable textRole="body" className="text-foreground">
          {props.message.content}
        </Text>
        <View className="mt-1.5 flex-row justify-end">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Copy reply")}
            hitSlop={8}
            onPress={() => copyTextWithHaptic(props.message.content)}
            className="flex-row items-center gap-1 rounded-full px-2 py-1 active:opacity-60"
          >
            <SymbolView name="doc.on.doc" size={13} tintColorClassName="accent-icon-muted" />
            <Text textRole="caption" className="font-t3-medium text-foreground-muted">
              {gt("Copy")}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function PendingBubble() {
  const gt = useGT();
  return (
    <View className="items-start">
      <View className="flex-row items-center gap-2 rounded-2xl rounded-bl-md border border-border bg-card px-4 py-3">
        <AppActivityIndicator colorClassName="accent-icon-muted" />
        <Text textRole="body" className="text-foreground-muted">
          {gt("Thinking…")}
        </Text>
      </View>
    </View>
  );
}

function WelcomePanel(props: {
  readonly config: LocalChatConfig;
  readonly onPickSuggestion: (suggestion: string) => void;
}) {
  const gt = useGT();
  const host = endpointHostLabel(props.config.baseUrl);
  return (
    <View className="items-center gap-4 py-8">
      <View className="size-16 items-center justify-center rounded-3xl bg-secondary">
        <SymbolView
          name="bubble.left.and.bubble.right"
          size={28}
          tintColorClassName="accent-primary-text"
        />
      </View>
      <View className="gap-1.5">
        <Text textRole="title" className="text-center font-t3-bold text-foreground">
          {gt("Chat without a PC")}
        </Text>
        <Text textRole="footnote" className="text-center text-foreground-muted">
          {gt("Replies come from {model} at {host}. Messages go straight to that server.", {
            model: props.config.model,
            host,
          })}
        </Text>
      </View>
      <View className="w-full gap-2 pt-2">
        <Text textRole="caption" className="font-t3-medium text-foreground-muted">
          {gt("Try asking")}
        </Text>
        {LOCAL_CHAT_SUGGESTIONS.map((example) => {
          const suggestion = gt(example);
          return (
            <Pressable
              key={suggestion}
              accessibilityRole="button"
              accessibilityLabel={suggestion}
              onPress={() => props.onPickSuggestion(suggestion)}
              className="flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3 active:opacity-70"
            >
              <Text textRole="footnote" className="min-w-0 flex-1 text-foreground">
                {suggestion}
              </Text>
              <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-muted" />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function LocalChatChatView(props: {
  readonly state: LocalChatState;
  readonly onOpenSettings: () => void;
  readonly onSend: (text: string) => void;
  readonly onStop: () => void;
  readonly onRetry: () => void;
  readonly onDismissError: () => void;
  readonly onDismissStorageError: () => void;
}) {
  const gt = useGT();
  const { state } = props;
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const bottomInset = keyboardVisible ? 8 : Math.max(insets.bottom, 12);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [draft, setDraft] = useState("");

  if (!state.hydrated) {
    return (
      <View className="flex-1 items-center justify-center">
        <AppActivityIndicator colorClassName="accent-icon-muted" />
      </View>
    );
  }

  const configCheck = validateLocalChatConfig(state.config);
  if (!configCheck.ok) {
    return (
      <View className="flex-1">
        {state.storageError ? (
          <View className="px-4 pt-4">
            <Notice
              tone="danger"
              icon="exclamationmark.triangle"
              message={localChatNotice(gt, state.storageError)}
              onDismiss={props.onDismissStorageError}
            />
          </View>
        ) : null}
        <View className="flex-1 items-center justify-center">
          <EmptyState
            variant="plain"
            title={gt("Set up local chat")}
            detail={gt(
              "This app has no built-in model. Connect to an Ollama or OpenAI-compatible server you run yourself. No account or cloud needed.",
            )}
            action={
              <Button
                label={gt("Open settings")}
                tone="primary"
                icon="gearshape"
                onPress={props.onOpenSettings}
              />
            }
          />
        </View>
      </View>
    );
  }

  const conversation =
    state.conversations.find((candidate) => candidate.id === state.activeConversationId) ?? null;
  const messages = conversation?.messages ?? [];
  const isSending =
    state.sendingConversationId !== null && state.sendingConversationId === conversation?.id;
  const lastMessage = messages[messages.length - 1];
  const canRetry =
    !isSending &&
    state.sendingConversationId === null &&
    lastMessage !== undefined &&
    lastMessage.role === "user";
  const canSend = draft.trim().length > 0 && !isSending;

  const handleSend = () => {
    const content = draft.trim();
    if (content.length === 0 || isSending) return;
    props.onSend(content);
    setDraft("");
  };

  return (
    <View className="flex-1">
      <ScrollView
        ref={scrollRef}
        className="flex-1"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 24 }}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          scrollRef.current?.scrollToEnd({ animated: true });
        }}
      >
        {messages.length === 0 && !isSending ? (
          <WelcomePanel config={state.config} onPickSuggestion={setDraft} />
        ) : (
          <View className="gap-3">
            {messages.map((message) => (
              <MessageBubble key={message.id} message={message} />
            ))}
            {isSending ? <PendingBubble /> : null}
          </View>
        )}
      </ScrollView>
      <View
        className="gap-2 border-t border-border-subtle bg-sheet px-4 pt-3"
        style={{ paddingBottom: bottomInset }}
      >
        {state.storageError ? (
          <Notice
            tone="danger"
            icon="exclamationmark.triangle"
            message={localChatNotice(gt, state.storageError)}
            onDismiss={props.onDismissStorageError}
          />
        ) : null}
        {state.error ? (
          <View className="gap-2">
            <Notice
              tone="danger"
              icon="exclamationmark.triangle"
              message={localChatNotice(gt, state.error)}
              onDismiss={props.onDismissError}
            />
            {canRetry ? (
              <View className="self-start">
                <Button
                  label={gt("Try again")}
                  tone="secondary"
                  size="compact"
                  icon="arrow.clockwise"
                  onPress={props.onRetry}
                />
              </View>
            ) : null}
          </View>
        ) : null}
        <View className="flex-row items-end gap-2">
          <TextInput
            accessibilityLabel={gt("Message")}
            multiline
            value={draft}
            onChangeText={setDraft}
            placeholder={gt("Message…")}
            maxLength={MAX_LOCAL_CHAT_MESSAGE_LENGTH}
            className="max-h-36 min-h-12 min-w-0 flex-1 rounded-3xl py-3"
          />
          {isSending ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Stop generating")}
              onPress={props.onStop}
              className="size-12 items-center justify-center rounded-full bg-foreground active:opacity-70"
            >
              <SymbolView name="stop.fill" size={18} tintColorClassName="accent-screen" />
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Send message")}
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              onPress={handleSend}
              className={cn(
                "size-12 items-center justify-center rounded-full active:opacity-70",
                canSend ? "bg-primary" : "bg-subtle-strong",
              )}
            >
              <SymbolView
                name="arrow.up"
                size={20}
                tintColorClassName={
                  canSend ? "accent-primary-foreground" : "accent-foreground-muted"
                }
              />
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
}
