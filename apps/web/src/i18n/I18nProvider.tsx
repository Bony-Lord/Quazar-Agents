import { GTProvider } from "gt-react";
import { useSyncExternalStore, type ReactNode } from "react";

import { persistGTLocale } from "./runtime";
import { getI18nSnapshot, subscribeI18n } from "./snapshot";

const reloadToSetting = (state: { readonly locale: string }) => persistGTLocale(state.locale);

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  const { locale, translations } = useSyncExternalStore(subscribeI18n, getI18nSnapshot);
  return (
    <GTProvider locale={locale} translations={translations} _reload={reloadToSetting}>
      {children}
    </GTProvider>
  );
}
