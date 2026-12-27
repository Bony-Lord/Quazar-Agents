import { resolveLocale } from "@t3tools/client-runtime/locales";
import { getTranslationsSnapshot } from "gt-react";

import {
  ensureClientSettingsHydrated,
  getClientSettings,
  subscribeClientSettings,
  updateClientSettings,
} from "../hooks/useSettings";
import { initializeI18n } from "./initializeI18n";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import { getI18nSnapshot, publishLocale } from "./snapshot";
import russian from "./translations/ru.json";

type LocaleTranslations = Awaited<ReturnType<typeof getTranslationsSnapshot>>;

const loadedTranslations: LocaleTranslations = { ...getI18nSnapshot().translations, ru: russian };
const pendingLoads = new Map<string, Promise<void>>();
let requestedLocale = DEFAULT_LOCALE;
let initialSettings = Promise.resolve();
let activeLoad = Promise.resolve();

function loadLocale(locale: string): Promise<void> {
  if (locale in loadedTranslations) return Promise.resolve();
  let load = pendingLoads.get(locale);
  if (!load) {
    // GT resolves a failed load to an empty catalog. Leave it uncached: English renders now
    // and the next request retries.
    load = getTranslationsSnapshot(locale)
      .then((loaded) => {
        const translations = loaded[locale];
        if (translations && Object.keys(translations).length > 0) {
          loadedTranslations[locale] = translations;
        }
      })
      .catch(() => undefined)
      .finally(() => pendingLoads.delete(locale));
    pendingLoads.set(locale, load);
  }
  return load;
}

function activateLocale(locale: string): void {
  if (requestedLocale !== locale) return;
  publishLocale(loadedTranslations[locale] ? locale : DEFAULT_LOCALE, loadedTranslations);
}

function applyLanguageSetting(): void {
  const language = getClientSettings().language;
  // Packaged Electron pins navigator.languages to en-US. Regional formats are separate.
  const system = SUPPORTED_LOCALES.includes(language)
    ? []
    : (window.desktopBridge?.getPreferredSystemLanguages?.() ?? []);
  const locale = resolveLocale(
    language,
    [...system, ...navigator.languages],
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
  );
  if (locale === requestedLocale && getI18nSnapshot().locale === locale) return;
  requestedLocale = locale;
  if (loadedTranslations[locale]) {
    activeLoad = Promise.resolve();
    activateLocale(locale);
  } else {
    activeLoad = loadLocale(locale).then(() => activateLocale(locale));
  }
}

/** GT's own locale setters write the saved setting, which stays the only source of truth. */
export function persistGTLocale(locale: string): void {
  void updateClientSettings({ language: locale });
}

export function startI18n(): void {
  initializeI18n(persistGTLocale);
  subscribeClientSettings(applyLanguageSetting);
  initialSettings = ensureClientSettingsHydrated().then(applyLanguageSetting, applyLanguageSetting);
}

/** Resolve the first render against the saved setting, even if a route loads first. */
export async function whenLocaleReady(): Promise<void> {
  await initialSettings;
  let pending;
  do {
    pending = activeLoad;
    await pending;
  } while (pending !== activeLoad);
}
