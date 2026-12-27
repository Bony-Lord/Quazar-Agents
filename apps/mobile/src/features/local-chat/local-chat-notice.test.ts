import { expect, it, vi } from "vite-plus/test";
import en from "../../i18n/translations/en.json";
import ru from "../../i18n/translations/ru.json";
import {
  conversationMessageCountLabel,
  formatRelativeTime,
  LOCAL_CHAT_PRESETS,
  LOCAL_CHAT_SUGGESTIONS,
  type ChatTranslator,
} from "./local-chat-model";
import { localChatNotice } from "./local-chat-notice";

const catalog = new Map(
  Object.entries(en).map(([id, value]) => [value, ru[id as keyof typeof ru]]),
);
const translate: ChatTranslator = (value, variables) => {
  const template = catalog.get(value);
  if (!template) throw new Error("Missing Russian translation for " + value);
  return template.replace(/\{(\w+)\}/gu, (_, key: string) => String(variables?.[key]));
};

it("keeps English and Russian placeholders aligned and covers all presets and prompts", () => {
  const variables = (value: string) => [...value.matchAll(/\{(\w+)[,}]/gu)].map((m) => m[1]).sort();
  expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
  for (const [source, target] of catalog) {
    expect(variables(target), source).toEqual(variables(source));
  }
  for (const text of [
    ...LOCAL_CHAT_SUGGESTIONS,
    ...LOCAL_CHAT_PRESETS.map((preset) => preset.hint),
  ]) {
    expect(translate(text)).toMatch(/[а-я]/iu);
  }
});

it("translates validation and history labels while preserving diagnostic text", () => {
  expect(localChatNotice(translate, "Model is required.")).toBe("Укажите модель.");
  expect(localChatNotice(translate, "Max tokens must be between 1 and 131072.")).toContain(
    "131072",
  );
  const detail = 'HTTP 503: {"id":"{model}"}';
  expect(localChatNotice(translate, "Endpoint error: " + detail)).toBe(
    "Ошибка сервера — " + detail,
  );
  expect(localChatNotice(translate, detail)).toBe(detail);
  expect(formatRelativeTime(0, 5 * 60_000, translate)).toBe("5 мин назад");
  expect(formatRelativeTime(0, 30 * 60 * 60_000, translate)).toBe("Вчера");
  const lookup = vi.fn(translate);
  expect(conversationMessageCountLabel(22, lookup)).toContain("few {# сообщения}");
  expect(lookup).toHaveBeenCalledWith(expect.any(String), { count: 22 });
});
