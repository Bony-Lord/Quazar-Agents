import { expect, it, vi } from "vite-plus/test";

it("waits for the saved language, then keeps the latest complete catalog during switches", async () => {
  vi.resetModules();
  let language = "en";
  let changed = () => {};
  let finishHydration!: () => void;
  const hydration = new Promise<void>((resolve) => {
    finishHydration = resolve;
  });
  let release!: () => void;
  const slowCatalog = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.doMock("../hooks/useSettings", () => ({
    getClientSettings: () => ({ language }),
    ensureClientSettingsHydrated: () => hydration,
    subscribeClientSettings: (notify: () => void) => {
      changed = notify;
    },
  }));
  vi.doMock("gt-react", () => ({
    initializeGTSPA: () => {},
    getTranslationsSnapshot: async (locale: string) => {
      if (locale === "fr") await slowCatalog;
      return { [locale]: locale === "es" ? {} : { key: "translated" } };
    },
  }));
  const documentElement = { lang: "en" };
  vi.stubGlobal("document", { documentElement });
  vi.stubGlobal("navigator", { languages: ["en-US"] });
  vi.stubGlobal("window", { desktopBridge: { getPreferredSystemLanguages: () => ["ru-RU"] } });
  try {
    const { startI18n, whenLocaleReady } = await import("./runtime");
    const { getI18nSnapshot } = await import("./snapshot");
    startI18n();
    const initial = whenLocaleReady().then(() => getI18nSnapshot());
    language = "system";
    changed();
    finishHydration();
    const first = await initial;
    expect(first.locale).toBe("ru");
    expect(Object.keys(first.translations.ru ?? {})).not.toHaveLength(0);
    expect(documentElement.lang).toBe("ru");
    language = "fr";
    changed();
    const pending = whenLocaleReady();
    language = "en";
    changed();
    await whenLocaleReady();
    release();
    await pending;
    expect(documentElement.lang).toBe("en");
    language = "es";
    changed();
    await whenLocaleReady();
    expect(getI18nSnapshot().locale).toBe("en");
  } finally {
    vi.unstubAllGlobals();
    vi.doUnmock("../hooks/useSettings");
    vi.doUnmock("gt-react");
    vi.resetModules();
  }
});
