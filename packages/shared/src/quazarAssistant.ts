import type { ClientSettings, ClientSettingsPatch, ServerSettings } from "@t3tools/contracts";

type Toggle = {
  [K in keyof ClientSettings]-?: ClientSettings[K] extends boolean ? K : never;
}[keyof ClientSettings];
export const assistantToggles = {
  soundNotificationsEnabled: ["Звуковые уведомления", "Notification sounds"],
  subagentSoundsEnabled: ["Звуки субагентов", "Subagent sounds"],
  showSkillsInSlashMenu: ["Навыки в меню /", "Skills in slash menu"],
  wordWrap: ["Перенос длинных строк", "Wrap long lines"],
  mathRenderingEnabled: ["Отображение формул", "Render math"],
  tabsEnabled: ["Вкладки", "Tabs"],
  threadDetailsUsageEnabled: ["Статистика использования в чате", "Usage in thread details"],
  filePreviewOnDemand: ["Загружать файлы по запросу", "Load file previews on demand"],
  fontSmoothing: ["Сглаживание шрифтов", "Font smoothing"],
  composerRichTextEnabled: ["Форматирование в редакторе", "Rich text composer"],
  speechSilenceFiltering: ["Фильтр тишины", "Filter silence"],
  speechRemoveFillerWords: ["Убирать слова-паразиты", "Remove filler words"],
} as const satisfies Partial<Record<Toggle, readonly [string, string]>>;

export const assistantPages = {
  general: ["Основные", "General"],
  appearance: ["Оформление", "Appearance"],
  chat: ["Чат", "Chat"],
  providers: ["Провайдеры и модели", "Providers and models"],
  skills: ["Навыки", "Skills"],
  voice: ["Голос", "Voice"],
  "computer-use": ["Управление ПК", "Computer use"],
  browser: ["Браузер", "Browser"],
  keybindings: ["Горячие клавиши", "Keyboard shortcuts"],
  diagnostics: ["Диагностика", "Diagnostics"],
  storage: ["Хранилище", "Storage"],
  connections: ["Подключения", "Connections"],
} as const;
export type AssistantPage = keyof typeof assistantPages;
export type AssistantKey = keyof typeof assistantToggles | "followUpBehavior";
export type AssistantPatch = Pick<ClientSettingsPatch, AssistantKey>;
export type AssistantSuggestion = { changes: AssistantPatch; open?: AssistantPage };
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// All labels, destinations and keys come from the client. Never render suggested
// markup, execute commands or forward the parsed object to the settings store.
export function parseAssistantSuggestion(code: string): AssistantSuggestion | null {
  if (code.length > 1024) return null;
  let input: unknown;
  try {
    input = JSON.parse(code);
  } catch {
    return null;
  }
  if (!record(input) || Object.keys(input).some((k) => k !== "changes" && k !== "open"))
    return null;
  const open = input.open;
  if (open !== undefined && (typeof open !== "string" || !Object.hasOwn(assistantPages, open)))
    return null;
  const raw = input.changes === undefined ? {} : input.changes;
  if (!record(raw) || Object.keys(raw).length > 5) return null;
  const changes: AssistantPatch = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "followUpBehavior") {
      if (value !== "steer" && value !== "queue") return null;
    } else if (!Object.hasOwn(assistantToggles, key) || typeof value !== "boolean") return null;
    Object.assign(changes, { [key]: value });
  }
  if (!Object.keys(changes).length && !open) return null;
  return { changes, ...(open ? { open: open as AssistantPage } : {}) };
}

export function assistantSnapshot(
  settings: Pick<ClientSettings, AssistantKey>,
  keys: AssistantPatch,
): AssistantPatch {
  return Object.fromEntries(
    (Object.keys(keys) as AssistantKey[]).map((key) => [key, settings[key]]),
  );
}

export function matchesAssistantPatch(
  settings: Pick<ClientSettings, AssistantKey>,
  expected: AssistantPatch,
) {
  return (Object.keys(expected) as AssistantKey[]).every((key) => settings[key] === expected[key]);
}

// Ship the product map with the assistant. Match locally, never echo a prompt,
// machine path, account name, provider configuration or credential into it.
const productHelp = [
  [
    /модел|провайдер|аккаунт|подписк|лимит|тариф|provider|model|account|api|quota|limit|sharing/iu,
    "Settings > Providers and models (providers). Add provider for a connection, Add account for another login. Group by Subscription or Connection, include hidden accounts to restore one. /model opens the picker and refreshes catalogs. A catalog entry does not prove access. Check project enablement, account and usage before routing. Source: settings/ProviderSettingsPanel.tsx, settings/GatewaySettings.tsx, chat/ModelPickerContent.tsx, usage/accountGrouping.ts.",
  ],
  [
    /web|сайт|браузер|веб|разметк|инкогнито|browser|layout|cookie/iu,
    "Web AI: select the account and site, Open to sign in, Layout to map controls and read models. Verify the intended profile. Browser settings and Computer use permissions are separate. Source: chat/WebChatControls.tsx, scripts/lib/web-assistant-layout.mjs.",
  ],
  [
    /сон|сна|усну|энерг|фон|power|awake|sleep|background/iu,
    "General > Background activity. keepAwakeWhileAgentsWork is host-scoped, active during work with a grace period. Display blanking, closing the lid and manual sleep are separate. Source: settings/SettingsPanels.tsx, apps/server/src/background/KeepAwake.ts.",
  ],
  [
    /целе|цел[ьи]|задач|реестр|панел|профил|режим|persistent|work mode|panel|goal|project/iu,
    "Composer > Work modes > Project or Persistent. The work panel has goals, pause/resume and assistant controls. Completion requires evidence. Source: chat/AgentWorkProfilePicker.tsx, chat/WorkPanel.tsx, packages/shared/src/workGoals.ts.",
  ],
  [
    /навык|скилл|skill|агент|agent|команд/iu,
    "Settings > Skills (skills) manages built-in skill priority and availability. Work profiles are separate from sign-in and model options. Source: settings/AgentPreferences.tsx, packages/shared/src/builtInSkills.ts.",
  ],
  [
    /масштаб|шрифт|цвет|оформлен|zoom|theme|font|shortcut|клавиш/iu,
    "Appearance (appearance) controls visual preferences. Check the focused zoom surface and Keybindings (keybindings) before changing settings. Source: settings/SettingsPanels.tsx.",
  ],
] as const;

export function assistantProductMap(request: string) {
  const relevant = productHelp.filter(([match]) => match.test(request.slice(-5000))).slice(0, 3);
  if (!relevant.length) return "";
  return [
    "Quazar Agents navigation for this build. Component paths are relative to apps/web/src/components unless rooted at apps, packages or scripts. Use sources only in a verified Quazar Agents checkout. Check the live client for version differences.",
    ...relevant.map(([, text]) => text),
  ].join("\n");
}

export function quazarAssistantInstructions(
  settings: ServerSettings,
  platform: string,
  project: boolean,
  request = "",
) {
  const overview = {
    host: platform,
    modeScope: project ? "project" : "environment",
    desktopControlConfigured: settings.desktopControl.enabled,
    providerUpdateChecks: settings.enableProviderUpdateChecks,
    keepAwakeWhileAgentsWork: settings.keepAwakeWhileAgentsWork,
    onlineRouting: settings.autoRoutingAdvisor ?? "offline",
    backgroundActivity: settings.backgroundActivity.profile,
  };
  return [
    assistantProductMap(request),
    "Quazar Agents settings at turn start " +
      JSON.stringify(overview) +
      ". Server and client may be different devices. Check available tools before acting.",
    "For an app setup request, inspect the Quazar Agents window and settings with allowed tools when available, then explain the effect in the user's language. Do not refuse only because entering Quazar Agents is needed. If Computer Use is configured, use it for the Quazar Agents window after checking the current state. If it is unavailable, state the exact missing permission or capability and continue with a reversible settings card or precise manual step. Never bypass OS permissions, credentials, security prompts or VPN controls. For client settings offer a fenced qagents-settings JSON card e.g. " +
      '{"changes":{"subagentSoundsEnabled":false},"open":"chat"}' +
      ". Both fields optional, at least one required. Only the user applies it and can undo. Never claim a card changed anything. No commands or secrets.",
    "Up to 5 boolean changes: " +
      Object.keys(assistantToggles).join(", ") +
      ". Also followUpBehavior can be steer (update active work) or queue (next turn).",
    "open selects a Settings page: " +
      Object.keys(assistantPages).join(", ") +
      ". For other changes use the relevant page with short steps or authorized first-party tools. Verify writes, preserve unrelated preferences. Use Work modes in the composer for Persistent, Project and Quazar Assistant. The work panel holds goals and assistant controls. Enabling this mode does not turn on the microphone or desktop access.",
  ]
    .filter(Boolean)
    .join("\n");
}
