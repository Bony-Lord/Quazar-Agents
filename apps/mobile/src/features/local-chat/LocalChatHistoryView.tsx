import { useGT } from "../../i18n/I18nProvider";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { IconButton } from "../../components/ui/IconButton";
import { cn } from "../../lib/cn";
import {
  DEFAULT_CONVERSATION_TITLE,
  conversationMessageCountLabel,
  conversationPreview,
  formatRelativeTime,
  type LocalChatConversation,
} from "./local-chat-model";

export function LocalChatHistoryView(props: {
  readonly conversations: ReadonlyArray<LocalChatConversation>;
  readonly activeConversationId: string | null;
  readonly onSelect: (conversationId: string) => void;
  readonly onDelete: (conversationId: string) => void;
  readonly onDeleteAll: () => void;
  readonly onNewChat: () => void;
}) {
  const gt = useGT();
  // Read the clock once per visit; the list does not need live-updating timestamps.
  const [now] = useState(() => Date.now());

  if (props.conversations.length === 0) {
    return (
      <View className="flex-1 items-center justify-center">
        <EmptyState
          variant="plain"
          title={gt("No conversations yet")}
          detail={gt(
            "Chats you start on this device are saved here. Nothing is uploaded anywhere else.",
          )}
          action={
            <Button
              label={gt("New chat")}
              tone="primary"
              icon="plus.bubble"
              onPress={props.onNewChat}
            />
          }
        />
      </View>
    );
  }

  const confirmDeleteAll = () => {
    Dialog.confirm({
      title: gt("Delete all chats?"),
      message: gt(
        "Every local conversation on this device will be removed. This cannot be undone.",
      ),
      confirmText: gt("Delete all"),
      destructive: true,
      onConfirm: props.onDeleteAll,
    });
  };

  return (
    <ScrollView
      className="flex-1"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32 }}
    >
      <View className="gap-3">
        <View className="flex-row items-center justify-between gap-3">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt("{count, plural, one {# conversation} other {# conversations}}", {
              count: props.conversations.length,
            })}
          </Text>
          <Button
            label={gt("Delete all")}
            tone="text"
            size="compact"
            icon="trash"
            accessibilityLabel={gt("Delete all chats")}
            onPress={confirmDeleteAll}
          />
        </View>
        {props.conversations.map((conversation) => {
          const active = conversation.id === props.activeConversationId;
          const title =
            !conversation.messages.length && conversation.title === DEFAULT_CONVERSATION_TITLE
              ? gt("New chat")
              : conversation.title;
          const confirmDelete = () => {
            Dialog.confirm({
              title: gt("Delete chat?"),
              message: gt("“{title}” will be removed from this device.", {
                title,
              }),
              confirmText: gt("Delete"),
              destructive: true,
              onConfirm: () => props.onDelete(conversation.id),
            });
          };
          return (
            <View
              key={conversation.id}
              className={cn(
                "flex-row items-center gap-1 rounded-2xl border bg-card pr-1",
                active ? "border-primary" : "border-border",
              )}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Open chat {title}", { title })}
                accessibilityState={{ selected: active }}
                onPress={() => props.onSelect(conversation.id)}
                className="min-w-0 flex-1 gap-1.5 rounded-2xl px-4 py-3 active:opacity-70"
              >
                <View className="flex-row items-center gap-2">
                  <Text
                    textRole="body"
                    numberOfLines={1}
                    className="min-w-0 flex-1 font-t3-medium text-foreground"
                  >
                    {title}
                  </Text>
                  {active ? (
                    <View className="flex-row items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5">
                      <SymbolView
                        name="checkmark.circle"
                        size={12}
                        tintColorClassName="accent-primary-text"
                      />
                      <Text textRole="caption" className="font-t3-medium text-primary-text">
                        {gt("Current")}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text textRole="footnote" numberOfLines={2} className="text-foreground-muted">
                  {conversation.messages.length
                    ? conversationPreview(conversation)
                    : gt("No messages yet")}
                </Text>
                <Text textRole="caption" className="text-foreground-muted">
                  {conversationMessageCountLabel(conversation.messages.length, gt)} ·{" "}
                  {formatRelativeTime(conversation.updatedAt, now, gt)}
                </Text>
              </Pressable>
              <IconButton
                accessibilityLabel={gt("Delete {title}", { title })}
                icon="trash"
                tintColorClassName="accent-icon-muted"
                onPress={confirmDelete}
              />
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}
