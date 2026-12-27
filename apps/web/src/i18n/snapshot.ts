import type { getTranslationsSnapshot } from "gt-react";
import { DEFAULT_LOCALE } from "./locales";

// The build injects uiText into translated components, including the toasts
// used by settings. Reading the current locale must never load settings.
type LocaleTranslations = Awaited<ReturnType<typeof getTranslationsSnapshot>>;
interface I18nSnapshot {
  readonly locale: string;
  readonly translations: LocaleTranslations;
}

const listeners = new Set<() => void>();
let snapshot: I18nSnapshot = { locale: DEFAULT_LOCALE, translations: { [DEFAULT_LOCALE]: {} } };

export function publishLocale(locale: string, translations: LocaleTranslations) {
  if (snapshot.locale === locale && snapshot.translations[locale] === translations[locale]) return;
  snapshot = { locale, translations: { ...translations } };
  document.documentElement.lang = locale;
  for (const listener of listeners) listener();
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getI18nSnapshot(): I18nSnapshot {
  return snapshot;
}
