import { useGT } from "../../i18n/I18nProvider";
import { useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction } from "../../components/ui/AppBar.types";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useHardwareBack } from "../../lib/backHandler";
import { LocalChatChatView } from "./LocalChatChatView";
import { LocalChatHistoryView } from "./LocalChatHistoryView";
import { LocalChatSettingsView } from "./LocalChatSettingsView";
import { apiFormatLabel, endpointHostLabel } from "./local-chat-model";
import { localChatStore, useLocalChat, type LocalChatConfig } from "./local-chat-store";

type LocalChatMode = "chat" | "settings" | "history";

/**
 * Local-chat screen with three internal modes: the conversation, server settings and chat
 * history. Hardware back returns to the conversation first and then leaves the screen.
 */
export function LocalChatRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const state = useLocalChat();
  const [mode, setMode] = useState<LocalChatMode>("chat");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrate the native conversation store when the local chat route opens.
  useEffect(() => {
    void localChatStore.hydrate();
  }, []);

  useHardwareBack(Platform.OS === "android" && mode !== "chat", () => {
    setMode("chat");
    return true;
  });

  const goBack = () => {
    if (mode !== "chat") {
      setMode("chat");
      return;
    }
    if (navigation.canGoBack()) navigation.goBack();
  };

  const newChat = () => {
    localChatStore.newConversation();
    setMode("chat");
  };

  const selectConversation = (conversationId: string) => {
    localChatStore.selectConversation(conversationId);
    setMode("chat");
  };

  /** Persist the config and report the storage error, if any, so failures stay on the form. */
  const saveConfig = async (config: LocalChatConfig): Promise<string | null> => {
    localChatStore.setConfig(config);
    await localChatStore.flush();
    const storageError = localChatStore.getState().storageError;
    if (storageError !== null) localChatStore.dismissStorageError();
    return storageError;
  };

  const modelLabel =
    state.config.model.trim().length > 0 ? state.config.model.trim() : gt("No model yet");
  const endpointLabel = endpointHostLabel(state.config.baseUrl);
  const title =
    mode === "settings"
      ? gt("Local chat settings")
      : mode === "history"
        ? gt("Chat history")
        : gt("Local chat");
  const subtitle =
    mode === "settings"
      ? gt("Runs on this device")
      : mode === "history"
        ? undefined
        : endpointLabel.length > 0
          ? `${modelLabel} · ${gt(apiFormatLabel(state.config.apiFormat))} · ${endpointLabel}`
          : gt("Chat without a PC");

  const actions: ReadonlyArray<AppBarAction> =
    mode === "chat"
      ? [
          { accessibilityLabel: gt("New chat"), icon: "plus.bubble", onPress: newChat },
          {
            accessibilityLabel: gt("Chat history"),
            icon: "clock",
            onPress: () => setMode("history"),
          },
          {
            accessibilityLabel: gt("Local chat settings"),
            icon: "gearshape",
            onPress: () => setMode("settings"),
          },
        ]
      : mode === "history"
        ? [
            { accessibilityLabel: gt("New chat"), icon: "plus.bubble", onPress: newChat },
            {
              accessibilityLabel: gt("Local chat settings"),
              icon: "gearshape",
              onPress: () => setMode("settings"),
            },
          ]
        : [];

  return (
    <KeyboardAvoidingView automaticOffset behavior="height" className="flex-1 bg-sheet">
      <AppBar title={title} subtitle={subtitle} onBack={goBack} actions={actions} />
      <ScreenContent surface="sheet">
        {mode === "settings" ? (
          <LocalChatSettingsView
            config={state.config}
            onSave={saveConfig}
            onOpenChat={() => setMode("chat")}
          />
        ) : mode === "history" ? (
          <LocalChatHistoryView
            conversations={state.conversations}
            activeConversationId={state.activeConversationId}
            onSelect={selectConversation}
            onDelete={(conversationId) => localChatStore.deleteConversation(conversationId)}
            onDeleteAll={() => localChatStore.deleteAllConversations()}
            onNewChat={newChat}
          />
        ) : (
          <LocalChatChatView
            state={state}
            onOpenSettings={() => setMode("settings")}
            onSend={(text) => {
              void localChatStore.sendMessage(text);
            }}
            onStop={() => localChatStore.stopSending()}
            onRetry={() => {
              void localChatStore.retryLastMessage();
            }}
            onDismissError={() => localChatStore.dismissError()}
            onDismissStorageError={() => localChatStore.dismissStorageError()}
          />
        )}
      </ScreenContent>
    </KeyboardAvoidingView>
  );
}
