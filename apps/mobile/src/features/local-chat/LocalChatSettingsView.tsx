import { localChatNotice } from "./local-chat-notice";
import { useGT } from "../../i18n/I18nProvider";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { Notice } from "../../components/ui/Notice";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import {
  fetchModels,
  resolveChatEndpoint,
  validateEndpoint,
  type LocalChatApiFormat,
} from "./local-chat-client";
import {
  DEFAULT_LOCAL_CHAT_HISTORY_LIMIT,
  LOCAL_CHAT_HISTORY_LIMIT_MAX,
  LOCAL_CHAT_HISTORY_LIMIT_MIN,
  LOCAL_CHAT_MAX_TOKENS_MAX,
  LOCAL_CHAT_MAX_TOKENS_MIN,
  LOCAL_CHAT_PRESETS,
  LOCAL_CHAT_TEMPERATURE_MAX,
  LOCAL_CHAT_TEMPERATURE_MIN,
  MAX_LOCAL_CHAT_SYSTEM_PROMPT_LENGTH,
  buildLocalChatConfigForm,
  type LocalChatConfig,
  type LocalChatPreset,
} from "./local-chat-model";

type FormNotice = {
  readonly tone: "success" | "danger";
  readonly message: string;
};

function Field(props: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-1.5">
      <Text textRole="footnote" className="font-t3-medium text-foreground">
        {props.label}
      </Text>
      {props.children}
      {props.hint ? (
        <Text textRole="caption" className="text-foreground-muted">
          {props.hint}
        </Text>
      ) : null}
    </View>
  );
}

export function LocalChatSettingsView(props: {
  readonly config: LocalChatConfig;
  /** Persists the config and resolves with an error reason, or `null` on success. */
  readonly onSave: (config: LocalChatConfig) => Promise<string | null>;
  readonly onOpenChat: () => void;
}) {
  const gt = useGT();
  const [baseUrl, setBaseUrl] = useState(() => props.config.baseUrl);
  const [apiFormat, setApiFormat] = useState<LocalChatApiFormat>(() => props.config.apiFormat);
  const [model, setModel] = useState(() => props.config.model);
  const [systemPrompt, setSystemPrompt] = useState(() => props.config.systemPrompt);
  const [temperatureText, setTemperatureText] = useState(() =>
    props.config.temperature === null ? "" : String(props.config.temperature),
  );
  const [maxTokensText, setMaxTokensText] = useState(() =>
    props.config.maxTokens === null ? "" : String(props.config.maxTokens),
  );
  const [historyLimitText, setHistoryLimitText] = useState(() => String(props.config.historyLimit));
  const [models, setModels] = useState<ReadonlyArray<string>>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<FormNotice | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const modelsAbortRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the in-flight model discovery request when the settings view closes.
  useEffect(() => {
    return () => {
      const controller = modelsAbortRef.current;
      modelsAbortRef.current = null;
      controller?.abort();
    };
  }, []);

  const resetDiscovery = () => {
    const active = modelsAbortRef.current;
    modelsAbortRef.current = null;
    active?.abort();
    setLoadingModels(false);
    setModels([]);
    setModelsError(null);
    setNotice(null);
  };

  const selectPreset = (preset: LocalChatPreset) => {
    resetDiscovery();
    setBaseUrl(preset.baseUrl);
    setApiFormat(preset.apiFormat);
  };

  const selectFormat = (value: LocalChatApiFormat) => {
    resetDiscovery();
    setApiFormat(value);
  };

  const loadModels = async () => {
    const endpointCheck = validateEndpoint(baseUrl);
    if (!endpointCheck.ok) {
      setModelsError(endpointCheck.reason);
      return;
    }
    const previous = modelsAbortRef.current;
    modelsAbortRef.current = null;
    previous?.abort();
    const controller = new AbortController();
    modelsAbortRef.current = controller;
    setLoadingModels(true);
    setModelsError(null);
    const result = await fetchModels(baseUrl, apiFormat, controller.signal);
    if (modelsAbortRef.current !== controller) return;
    modelsAbortRef.current = null;
    setLoadingModels(false);
    if (result.kind === "error") {
      if (result.error !== "Cancelled.") setModelsError(result.error);
      return;
    }
    setModels(result.models);
    if (result.models.length === 0) {
      setModelsError("The server returned no models.");
      return;
    }
    setModel((current) => current.trim() || result.models[0] || "");
  };

  /**
   * Validate the form, persist it, then run `onSaved`. Any failure keeps the user on
   * this form with the reason shown, so "Go to chat" cannot discard edited settings.
   */
  const submit = async (onSaved: () => void) => {
    if (submitting) return;
    const built = buildLocalChatConfigForm({
      baseUrl,
      apiFormat,
      model,
      systemPrompt,
      temperatureText,
      maxTokensText,
      historyLimitText,
    });
    if (!built.ok) {
      setNotice({ tone: "danger", message: built.reason });
      return;
    }
    setSubmitting(true);
    setNotice(null);
    try {
      const failure = await props.onSave(built.config);
      if (failure !== null) {
        setNotice({ tone: "danger", message: failure });
      } else {
        onSaved();
      }
    } catch (error) {
      setNotice({
        tone: "danger",
        message: error instanceof Error ? error.message : "Could not save settings on this device.",
      });
    }
    setSubmitting(false);
  };

  const save = () => {
    void submit(() => setNotice({ tone: "success", message: "Settings saved on this device." }));
  };

  const goToChat = () => {
    void submit(props.onOpenChat);
  };

  const trimmedBaseUrl = baseUrl.trim();
  const endpointValid = trimmedBaseUrl.length > 0 && validateEndpoint(trimmedBaseUrl).ok;
  const chatEndpointPreview = endpointValid ? resolveChatEndpoint(trimmedBaseUrl, apiFormat) : null;
  const selectedPreset = LOCAL_CHAT_PRESETS.find(
    (preset) => preset.apiFormat === apiFormat && preset.baseUrl === trimmedBaseUrl,
  );

  return (
    <ScrollView
      className="flex-1"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 40 }}
      keyboardShouldPersistTaps="handled"
    >
      <View className="gap-5">
        <View className="gap-1.5">
          <Text textRole="headline" className="font-t3-bold text-foreground">
            {gt("Connect a server")}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt(
              "This app includes no model. Run an OpenAI-compatible or Ollama server on your computer, then connect to it below.",
            )}
          </Text>
        </View>

        <View className="gap-2">
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            {gt("Quick setup")}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {LOCAL_CHAT_PRESETS.map((preset) => (
              <Chip
                key={preset.id}
                label={preset.label}
                selected={selectedPreset?.id === preset.id}
                onPress={() => selectPreset(preset)}
                accessibilityLabel={gt("Use {name} preset", { name: preset.label })}
              />
            ))}
          </View>
          <Text textRole="caption" className="text-foreground-muted">
            {gt(selectedPreset?.hint ?? "Presets only fill in the address and format.")}{" "}
            {gt("Requests start only when you load models or send a message.")}
          </Text>
        </View>

        <Field
          label={gt("API format")}
          hint={gt("Choose Ollama for /api/chat or OpenAI-compatible for /v1/chat/completions.")}
        >
          <SegmentedControl<LocalChatApiFormat>
            options={[
              { value: "openai", label: gt("OpenAI-compatible") },
              { value: "ollama", label: "Ollama" },
            ]}
            selected={apiFormat}
            onSelect={selectFormat}
          />
        </Field>

        <Field
          label={gt("Server URL")}
          hint={gt(
            "On a phone, use your computer's LAN address (http://192.168.1.20:11434). 127.0.0.1 reaches only the phone itself; the Android emulator needs 10.0.2.2, while iOS Simulator can use 127.0.0.1.",
          )}
        >
          <TextInput
            accessibilityLabel={gt("Server URL")}
            value={baseUrl}
            onChangeText={(text) => {
              resetDiscovery();
              setBaseUrl(text);
            }}
            placeholder="http://127.0.0.1:1234/v1"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            inputMode="url"
            returnKeyType="done"
          />
        </Field>

        {chatEndpointPreview ? (
          <View className="gap-1 rounded-2xl border border-border-subtle bg-card px-3.5 py-3">
            <Text textRole="caption" className="font-t3-medium text-foreground-muted">
              {gt("Chat requests will be sent to")}
            </Text>
            <Text selectable textRole="caption" className="font-mono text-foreground-secondary">
              POST {chatEndpointPreview}
            </Text>
          </View>
        ) : null}

        <Field label={gt("Model")} hint={gt("Type a model name or load the list from the server.")}>
          <View className="gap-2">
            <TextInput
              accessibilityLabel={gt("Model")}
              value={model}
              onChangeText={setModel}
              placeholder={apiFormat === "ollama" ? "llama3.2" : "local-model"}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
            />
            <Button
              label={loadingModels ? gt("Loading models…") : gt("Load models")}
              tone="secondary"
              size="compact"
              icon="arrow.clockwise"
              loading={loadingModels}
              disabled={loadingModels}
              onPress={() => void loadModels()}
            />
          </View>
        </Field>

        {models.length > 0 ? (
          <View className="gap-2">
            <Text textRole="caption" className="font-t3-medium text-foreground-muted">
              {gt("Models on this server")}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {models.map((id) => (
                <Chip
                  key={id}
                  label={id}
                  selected={model.trim() === id}
                  onPress={() => setModel(id)}
                  accessibilityLabel={gt("Use model {id}", { id })}
                />
              ))}
            </View>
          </View>
        ) : null}

        {modelsError ? (
          <Notice
            tone="danger"
            icon="exclamationmark.triangle"
            message={localChatNotice(gt, modelsError)}
            onDismiss={() => setModelsError(null)}
          />
        ) : null}

        <Field
          label={gt("System prompt (optional)")}
          hint={gt("Sent at the start of every request from this app.")}
        >
          <TextInput
            accessibilityLabel={gt("System prompt")}
            value={systemPrompt}
            onChangeText={setSystemPrompt}
            placeholder={gt("You are a concise, helpful assistant.")}
            multiline
            textAlignVertical="top"
            maxLength={MAX_LOCAL_CHAT_SYSTEM_PROMPT_LENGTH}
            className="min-h-24"
          />
        </Field>

        <View className="gap-3 rounded-2xl border border-border bg-card p-4">
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            {gt("Generation")}
          </Text>
          <Field
            label={gt("Temperature (optional)")}
            hint={gt("{min}–{max}. Leave empty to use the server default.", {
              min: LOCAL_CHAT_TEMPERATURE_MIN,
              max: LOCAL_CHAT_TEMPERATURE_MAX,
            })}
          >
            <TextInput
              accessibilityLabel={gt("Temperature")}
              value={temperatureText}
              onChangeText={setTemperatureText}
              placeholder={gt("Server default")}
              keyboardType="decimal-pad"
            />
          </Field>
          <Field
            label={gt("Max tokens (optional)")}
            hint={gt("Whole number from {min} to {max}. Leave empty to use the server default.", {
              min: LOCAL_CHAT_MAX_TOKENS_MIN,
              max: LOCAL_CHAT_MAX_TOKENS_MAX,
            })}
          >
            <TextInput
              accessibilityLabel={gt("Max tokens")}
              value={maxTokensText}
              onChangeText={setMaxTokensText}
              placeholder={gt("Server default")}
              keyboardType="number-pad"
            />
          </Field>
          <Field
            label={gt("History length")}
            hint={gt("How many recent messages are sent with each request ({min}–{max}).", {
              min: LOCAL_CHAT_HISTORY_LIMIT_MIN,
              max: LOCAL_CHAT_HISTORY_LIMIT_MAX,
            })}
          >
            <TextInput
              accessibilityLabel={gt("History length")}
              value={historyLimitText}
              onChangeText={setHistoryLimitText}
              placeholder={String(DEFAULT_LOCAL_CHAT_HISTORY_LIMIT)}
              keyboardType="number-pad"
            />
          </Field>
        </View>

        {notice ? (
          notice.tone === "success" ? (
            <Notice
              icon="checkmark.circle"
              message={localChatNotice(gt, notice.message)}
              onDismiss={() => setNotice(null)}
            />
          ) : (
            <Notice
              tone="danger"
              icon="exclamationmark.triangle"
              message={localChatNotice(gt, notice.message)}
              onDismiss={() => setNotice(null)}
            />
          )
        ) : null}

        <View className="gap-2">
          <Button
            label={gt("Save settings")}
            tone="primary"
            icon="checkmark"
            onPress={save}
            loading={submitting}
            disabled={submitting}
            fullWidth
          />
          <Button
            label={gt("Go to chat")}
            tone="secondary"
            icon="bubble.left.and.bubble.right"
            onPress={goToChat}
            loading={submitting}
            disabled={submitting}
            fullWidth
          />
        </View>

        <Text textRole="caption" className="text-center text-foreground-muted">
          {gt(
            "Settings and chats stay on this device. Messages go directly to the selected server. Connect only to servers you trust.",
          )}
        </Text>
      </View>
    </ScrollView>
  );
}
