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
  parseHistoryLimitInput,
  parseMaxTokensInput,
  parseTemperatureInput,
  validateLocalChatConfig,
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
  readonly onSave: (config: LocalChatConfig) => void;
  readonly onOpenChat: () => void;
}) {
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
  const [historyLimitText, setHistoryLimitText] = useState(() =>
    String(props.config.historyLimit),
  );
  const [models, setModels] = useState<ReadonlyArray<string>>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<FormNotice | null>(null);
  const modelsAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      const controller = modelsAbortRef.current;
      modelsAbortRef.current = null;
      controller?.abort();
    };
  }, []);

  const selectPreset = (preset: LocalChatPreset) => {
    setBaseUrl(preset.baseUrl);
    setApiFormat(preset.apiFormat);
    setModels([]);
    setModelsError(null);
    setNotice(null);
  };

  const selectFormat = (value: LocalChatApiFormat) => {
    setApiFormat(value);
    setModels([]);
    setModelsError(null);
    setNotice(null);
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
    if (model.trim().length === 0) setModel(result.models[0] ?? "");
  };

  const save = () => {
    const temperature = parseTemperatureInput(temperatureText);
    if (!temperature.ok) {
      setNotice({ tone: "danger", message: temperature.reason });
      return;
    }
    const maxTokens = parseMaxTokensInput(maxTokensText);
    if (!maxTokens.ok) {
      setNotice({ tone: "danger", message: maxTokens.reason });
      return;
    }
    const historyLimit = parseHistoryLimitInput(historyLimitText);
    if (!historyLimit.ok) {
      setNotice({ tone: "danger", message: historyLimit.reason });
      return;
    }
    const next: LocalChatConfig = {
      baseUrl: baseUrl.trim(),
      apiFormat,
      model: model.trim(),
      systemPrompt: systemPrompt.trim(),
      temperature: temperature.value,
      maxTokens: maxTokens.value,
      historyLimit: historyLimit.value ?? props.config.historyLimit,
    };
    const check = validateLocalChatConfig(next);
    if (!check.ok) {
      setNotice({ tone: "danger", message: check.reason });
      return;
    }
    props.onSave(next);
    setNotice({ tone: "success", message: "Settings saved on this device." });
  };

  const trimmedBaseUrl = baseUrl.trim();
  const endpointValid = trimmedBaseUrl.length > 0 && validateEndpoint(trimmedBaseUrl).ok;
  const chatEndpointPreview = endpointValid
    ? resolveChatEndpoint(trimmedBaseUrl, apiFormat)
    : null;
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
            Connect a server
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            Point the app at an OpenAI-compatible or Ollama server running on this device or your
            local network.
          </Text>
        </View>

        <View className="gap-2">
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            Quick setup
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {LOCAL_CHAT_PRESETS.map((preset) => (
              <Chip
                key={preset.id}
                label={preset.label}
                selected={selectedPreset?.id === preset.id}
                onPress={() => selectPreset(preset)}
                accessibilityLabel={`Use ${preset.label} preset`}
              />
            ))}
          </View>
          <Text textRole="caption" className="text-foreground-muted">
            {selectedPreset?.hint ??
              "Presets only fill in the address and format. Nothing is contacted until you send a message or load models."}
          </Text>
        </View>

        <Field
          label="API format"
          hint="Choose Ollama for /api/chat or OpenAI-compatible for /v1/chat/completions."
        >
          <SegmentedControl<LocalChatApiFormat>
            options={[
              { value: "openai", label: "OpenAI-compatible" },
              { value: "ollama", label: "Ollama" },
            ]}
            selected={apiFormat}
            onSelect={selectFormat}
          />
        </Field>

        <Field
          label="Server URL"
          hint="For example http://127.0.0.1:11434 or http://192.168.1.20:1234/v1. HTTP and HTTPS are supported."
        >
          <TextInput
            accessibilityLabel="Server URL"
            value={baseUrl}
            onChangeText={(text) => {
              setBaseUrl(text);
              setModelsError(null);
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
              Chat requests will be sent to
            </Text>
            <Text selectable textRole="caption" className="font-mono text-foreground-secondary">
              POST {chatEndpointPreview}
            </Text>
          </View>
        ) : null}

        <Field label="Model" hint="Type a model name or load the list from the server.">
          <View className="gap-2">
            <TextInput
              accessibilityLabel="Model"
              value={model}
              onChangeText={setModel}
              placeholder={apiFormat === "ollama" ? "llama3.2" : "local-model"}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
            />
            <Button
              label={loadingModels ? "Loading models…" : "Load models"}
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
              Models on this server
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {models.map((id) => (
                <Chip
                  key={id}
                  label={id}
                  selected={model.trim() === id}
                  onPress={() => setModel(id)}
                  accessibilityLabel={`Use model ${id}`}
                />
              ))}
            </View>
          </View>
        ) : null}

        {modelsError ? (
          <Notice
            tone="danger"
            icon="exclamationmark.triangle"
            message={modelsError}
            onDismiss={() => setModelsError(null)}
          />
        ) : null}

        <Field label="System prompt (optional)" hint="Sent at the start of every request from this app.">
          <TextInput
            accessibilityLabel="System prompt"
            value={systemPrompt}
            onChangeText={setSystemPrompt}
            placeholder="You are a concise, helpful assistant."
            multiline
            textAlignVertical="top"
            maxLength={MAX_LOCAL_CHAT_SYSTEM_PROMPT_LENGTH}
            className="min-h-24"
          />
        </Field>

        <View className="gap-3 rounded-2xl border border-border bg-card p-4">
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            Generation
          </Text>
          <Field
            label="Temperature (optional)"
            hint={`${LOCAL_CHAT_TEMPERATURE_MIN}–${LOCAL_CHAT_TEMPERATURE_MAX}. Leave empty to use the server default.`}
          >
            <TextInput
              accessibilityLabel="Temperature"
              value={temperatureText}
              onChangeText={setTemperatureText}
              placeholder="Server default"
              keyboardType="decimal-pad"
            />
          </Field>
          <Field
            label="Max tokens (optional)"
            hint={`Whole number from ${LOCAL_CHAT_MAX_TOKENS_MIN} to ${LOCAL_CHAT_MAX_TOKENS_MAX}. Leave empty to use the server default.`}
          >
            <TextInput
              accessibilityLabel="Max tokens"
              value={maxTokensText}
              onChangeText={setMaxTokensText}
              placeholder="Server default"
              keyboardType="number-pad"
            />
          </Field>
          <Field
            label="History length"
            hint={`How many recent messages are sent with each request (${LOCAL_CHAT_HISTORY_LIMIT_MIN}–${LOCAL_CHAT_HISTORY_LIMIT_MAX}).`}
          >
            <TextInput
              accessibilityLabel="History length"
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
              message={notice.message}
              onDismiss={() => setNotice(null)}
            />
          ) : (
            <Notice
              tone="danger"
              icon="exclamationmark.triangle"
              message={notice.message}
              onDismiss={() => setNotice(null)}
            />
          )
        ) : null}

        <View className="gap-2">
          <Button
            label="Save settings"
            tone="primary"
            icon="checkmark"
            onPress={save}
            fullWidth
          />
          <Button
            label="Go to chat"
            tone="secondary"
            icon="bubble.left.and.bubble.right"
            onPress={props.onOpenChat}
            fullWidth
          />
        </View>

        <Text textRole="caption" className="text-center text-foreground-muted">
          Settings and chats stay on this device. There is no account, API key or cloud relay:
          messages go only to the server address above. Connect only to servers you trust.
        </Text>
      </View>
    </ScrollView>
  );
}
