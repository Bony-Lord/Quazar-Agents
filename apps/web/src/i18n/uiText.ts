import { useSyncExternalStore } from "react";
import russian from "./translations/ru-ui.json";
import { getI18nSnapshot, subscribeI18n } from "./snapshot";

const locale = () => getI18nSnapshot().locale;
const dictionary: Readonly<Record<string, string>> = russian;
export function useUiLocale(): string {
  return useSyncExternalStore(subscribeI18n, locale, locale);
}
export function uiText(source: string, language = locale()): string {
  if (!language.startsWith("ru")) return source;
  if (Object.hasOwn(dictionary, source)) return dictionary[source]!;
  const key = source.trim();
  return key !== source && Object.hasOwn(dictionary, key)
    ? source.replace(key, () => dictionary[key]!)
    : source;
}
export function uiFormat(source: string, values: readonly unknown[], language = locale()): string {
  return uiText(source, language).replace(/\{(\d+)\}/g, (match, index: string) =>
    Number(index) < values.length ? String(values[Number(index)]) : match,
  );
}
