import { ChromeIcon, AgentCursorIcon } from "./browserBrandIcons";
import {
  MonitorIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  GlobeIcon,
  SquareArrowOutUpRightIcon,
} from "lucide-react";
import { useState } from "react";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type DesktopComputerUsePermission,
  type DesktopComputerUsePermissionsState,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type DesktopControlSettings } from "@t3tools/contracts/settings";
import { useComputerUsePermissions } from "../../hooks/useComputerUsePermissions";
import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { useUiLocale } from "../../i18n/uiText";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { ComputerUseMoreBrowsers } from "./ComputerUseMoreBrowsers";
import { ComputerControlSummary } from "./ComputerControlSummary";
import {
  SettingResetButton,
  SettingRowTitle,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { APP_DISPLAY_NAME, APP_BASE_NAME } from "../../branding";

const permissionLabels = {
  granted: ["Разрешено", "Granted"],
  denied: ["Нет разрешения", "Not granted"],
  notDetermined: ["Нужно подтверждение", "Approval needed"],
  notRequired: ["Не требуется в этой системе", "Not required on this platform"],
  unknown: ["Не удалось проверить", "Unknown"],
} as const;
type ChromeStatus = DesktopComputerUsePermissionsState["chromeExtension"];
const chromeLabels = {
  installed: ["Установлено", "Installed"],
  missing: ["Нет расширения", "Extension missing"],
  unknown: ["Статус неизвестен", "Unknown"],
} as const;
function AccessBadge({
  status,
  children,
}: {
  status: DesktopComputerUsePermission["status"] | ChromeStatus["status"];
  children: string;
}) {
  const ok = status === "granted" || status === "installed";
  const warn = status === "denied" || status === "notDetermined" || status === "missing";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full bg-muted px-2 py-0.5 text-2xs font-medium",
        ok && "bg-success/10 text-success",
        warn && "bg-warning/10 text-warning",
      )}
    >
      <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
      {children}
    </span>
  );
}
const names = {
  accessibility: ["Универсальный доступ", "Accessibility"],
  screenRecording: ["Запись экрана", "Screen Recording"],
} as const;
const defaults = DEFAULT_UNIFIED_SETTINGS.desktopControl;
export function ComputerUseSettings() {
  const desktop = usePrimarySettings((s) => s.desktopControl);
  const save = useUpdatePrimarySettings();
  const primary = usePrimaryEnvironmentId();
  const canEdit = useEnvironmentScope(primary, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(primary, AuthOrchestrationOperateScope);
  const ru = useUiLocale().startsWith("ru");
  const lang = ru ? 0 : 1;
  const onDesktop = typeof window !== "undefined" && !!window.desktopBridge;
  const { state, missing, checking, failed, supported, refresh, openPermission } =
    useComputerUsePermissions();
  const [manage, setManage] = useState(false);
  const [prompt, setPrompt] = useState<DesktopComputerUsePermission | null>(null);
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [saving, setSaving] = useState<keyof DesktopControlSettings | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const chrome = state?.chromeExtension;
  const readOnly = !canEdit || !!saving;
  const change = (key: keyof DesktopControlSettings, value: boolean) => {
    if (readOnly || desktop[key] === value) return;
    setSaving(key);
    setSaveFailed(false);
    // Patch only the control that changed. Another window may edit its siblings.
    save(
      { desktopControl: { [key]: value } },
      {
        onSaved: () => setSaving(null),
        onFailed: () => {
          setSaving(null);
          setSaveFailed(true);
        },
      },
    );
  };
  const reset = (key: keyof DesktopControlSettings, label: string) =>
    desktop[key] !== defaults[key] ? (
      <SettingResetButton
        label={label}
        tooltip={ru ? "Сбросить" : "Reset to default"}
        disabled={readOnly}
        onClick={() => change(key, defaults[key])}
      />
    ) : null;
  const toggle = (key: keyof DesktopControlSettings, label: string) => (
    <Switch
      aria-label={label}
      aria-busy={saving === key}
      checked={desktop[key]}
      disabled={readOnly || (!desktop.enabled && key !== "enabled")}
      onCheckedChange={(value) => change(key, Boolean(value))}
    />
  );
  const showPermission = async () => {
    if (!prompt || opening) return;
    setOpening(true);
    const opened = await openPermission(prompt);
    setOpening(false);
    setOpenFailed(!opened);
    if (opened) setPrompt(null);
  };
  const enableLabel = ru ? "Разрешить управление ПК" : "Enable Computer Use";
  const pointerLabel = ru ? "Указатель агента" : "Agent cursor overlay";
  const browserLabel = ru ? "Управление Google Chrome" : "Enable Google Chrome browser control";
  return (
    <SettingsPageContainer>
      <SettingsSection
        id="computer-use"
        variant="plain"
        title={ru ? "Управление компьютером" : "Computer Use"}
        icon={<MonitorIcon />}
      >
        <ComputerControlSummary
          enabled={desktop.enabled}
          desktop={onDesktop}
          canOperate={canOperate}
          ru={ru}
          checking={supported && !state && !failed}
          permission={!supported || failed || missing.length > 0}
        />
      </SettingsSection>
      <SettingsSection title={ru ? "Приложения" : "Apps"}>
        <SettingsRow
          id={searchableSetting("computer-use-enabled").id}
          title={enableLabel}
          serverScoped
          settingKeys={["desktopControl"]}
          description={
            ru
              ? "Разрешает агенту читать окна, нажимать кнопки и вводить текст в приложениях."
              : "Let the agent inspect windows, click and type in desktop apps."
          }
          resetAction={reset("enabled", enableLabel)}
          control={toggle("enabled", enableLabel)}
        />
        <SettingsRow
          id={searchableSetting("computer-use-agent-cursor").id}
          serverScoped
          settingKeys={["desktopControl"]}
          title={
            <SettingRowTitle icon={<AgentCursorIcon className="size-5" />}>
              {pointerLabel}
            </SettingRowTitle>
          }
          description={
            ru
              ? "Показывает действия агента отдельным курсором, не двигая твою мышь."
              : "Show the agent’s pointer without moving your mouse."
          }
          resetAction={reset("agentCursorEnabled", pointerLabel)}
          control={toggle("agentCursorEnabled", ru ? pointerLabel : "Show agent cursor overlay")}
        />
        {saveFailed ? (
          <p role="alert" className="px-3 py-2 text-sm text-destructive">
            {ru
              ? "Не удалось сохранить. Проверь подключение."
              : "Could not save. Check the connection."}
          </p>
        ) : null}
      </SettingsSection>
      <SettingsSection title={ru ? "Браузер" : "Browser"} icon={<GlobeIcon />}>
        <SettingsRow
          id={searchableSetting("computer-use-browser").id}
          serverScoped
          settingKeys={["desktopControl"]}
          title={
            <SettingRowTitle icon={<ChromeIcon className="size-5" />}>
              Google Chrome
            </SettingRowTitle>
          }
          description={
            ru
              ? "Расширение работает в отдельной группе вкладок Chrome с текущим входом."
              : "Use a dedicated tab group in your signed-in Chrome profile."
          }
          status={
            chrome ? (
              <AccessBadge status={chrome.status}>{chromeLabels[chrome.status][lang]}</AccessBadge>
            ) : undefined
          }
          resetAction={reset("browserControlEnabled", browserLabel)}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setManage(true)}>
                {ru ? "Настроить" : "Manage"}
              </Button>
              {toggle("browserControlEnabled", browserLabel)}
            </div>
          }
        />
        <ComputerUseMoreBrowsers />
      </SettingsSection>
      {onDesktop ? (
        <SettingsSection
          title={ru ? "Системные разрешения" : "System permissions"}
          icon={<ShieldCheckIcon />}
          headerAction={
            supported ? (
              <Button size="sm" variant="ghost" disabled={checking} onClick={() => void refresh()}>
                <RefreshCwIcon className={cn("size-3.5", checking && "motion-safe:animate-spin")} />
                {ru ? "Проверить" : "Check again"}
              </Button>
            ) : undefined
          }
        >
          {state?.permissions.map((p) => {
            const access = p.kind === "accessibility";
            const search = searchableSetting(
              access ? "computer-use-accessibility" : "computer-use-screen-recording",
            );
            return (
              <SettingsRow
                key={p.kind}
                id={search.id}
                title={names[p.kind][lang]}
                description={
                  access
                    ? ru
                      ? "Нажатия, ввод текста и чтение элементов окна."
                      : "Clicks, typing and inspecting controls in other apps."
                    : ru
                      ? "Снимки отдельных окон или экрана."
                      : "Capture a window or display."
                }
                status={
                  <AccessBadge status={p.status}>{permissionLabels[p.status][lang]}</AccessBadge>
                }
                control={
                  state.platform === "darwin" && missing.includes(p) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      onClick={() => {
                        setOpenFailed(false);
                        setPrompt(p);
                      }}
                    >
                      {ru ? "Настроить" : "Open Settings"}{" "}
                      <SquareArrowOutUpRightIcon className="size-3.5" />
                    </Button>
                  ) : undefined
                }
              />
            );
          })}
          {!state ? (
            <p
              role={failed ? "alert" : "status"}
              className="px-4 py-3 text-sm text-muted-foreground"
            >
              {!supported
                ? ru
                  ? `Обнови ${APP_DISPLAY_NAME} для проверки прав.`
                  : `Update ${APP_DISPLAY_NAME} to check permissions.`
                : failed
                  ? ru
                    ? "Не удалось прочитать разрешения. Повтори проверку."
                    : "Could not read system permissions. Check again."
                  : ru
                    ? "Проверяем разрешения…"
                    : "Checking permissions…"}
            </p>
          ) : null}
        </SettingsSection>
      ) : null}
      {manage ? (
        <BrowserSetup
          ru={ru}
          chrome={chrome}
          onClose={() => setManage(false)}
          enabled={canOperate && desktop.enabled && desktop.browserControlEnabled}
          refresh={refresh}
        />
      ) : null}
      <Dialog
        open={prompt !== null}
        onOpenChange={(open) => {
          if (!open) setPrompt(null);
        }}
      >
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{prompt ? names[prompt.kind][lang] : ""}</DialogTitle>
            <DialogDescription>
              {ru
                ? `В настройках конфиденциальности macOS включи доступ для ${APP_BASE_NAME} и вернись сюда. Статус обновится автоматически.`
                : `In macOS Privacy & Security, enable ${APP_BASE_NAME} and return here. The status will refresh automatically.`}
            </DialogDescription>
          </DialogHeader>
          {openFailed ? (
            <DialogPanel>
              <p role="alert" className="text-sm text-destructive">
                {ru
                  ? "Открой системные настройки вручную."
                  : "Could not open System Settings. Open them manually."}
              </p>
            </DialogPanel>
          ) : null}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              {ru ? "Отмена" : "Cancel"}
            </DialogClose>
            <Button type="button" disabled={opening} onClick={() => void showPermission()}>
              {ru ? "Открыть настройки" : "Open System Settings"}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SettingsPageContainer>
  );
}

function BrowserSetup({
  ru,
  chrome,
  enabled,
  onClose,
  refresh,
}: {
  ru: boolean;
  chrome: ChromeStatus | undefined;
  enabled: boolean;
  onClose: () => void;
  refresh: () => Promise<void>;
}) {
  const [result, setResult] = useState<{ ok: boolean; detail: string } | null>(null);
  const [running, setRunning] = useState(false);
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const install = async () => {
    if (!enabled || running || !bridge?.installChromeExtension) return;
    setRunning(true);
    setResult(null);
    try {
      setResult(await bridge.installChromeExtension());
    } catch {
      setResult({ ok: false, detail: "" });
    } finally {
      setRunning(false);
      void refresh();
    }
  };
  const path = chrome?.detail.match(
    /load the unpacked extension from (.+) in chrome:\/\/extensions/i,
  )?.[1];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !running) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Google Chrome</DialogTitle>
          <DialogDescription>
            {ru
              ? `Расширение ${APP_DISPLAY_NAME} работает в своей группе вкладок. Автоматическая установка откроет Chrome и выполнит шаги ниже.`
              : `The ${APP_DISPLAY_NAME} extension uses its own group of tabs. Automatic setup opens Chrome and performs the steps below.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ol className="list-decimal space-y-3 pl-4 text-sm">
            <li>
              {ru ? "Включи режим разработчика на странице " : "Turn on Developer mode at "}
              <code>chrome://extensions</code>.
            </li>
            <li>
              {ru
                ? "Нажми «Загрузить распакованное расширение» и выбери папку из комплекта приложения."
                : "Click Load unpacked and select the folder bundled with the desktop app."}
              <code className="mt-1 block select-text break-all rounded-lg bg-muted p-2 text-xs">
                {path ?? "munim-computer-use/chrome-extension"}
              </code>
            </li>
            <li>
              {ru ? "Проверь идентификатор расширения." : "Check the extension ID."}
              <code className="mt-1 block select-text break-all text-xs">
                kgdolgnijopbghhomnblabjkmjhnoage
              </code>
            </li>
          </ol>
          {chrome ? (
            <div className="mt-3">
              <AccessBadge status={chrome.status}>
                {chromeLabels[chrome.status][ru ? 0 : 1]}
              </AccessBadge>
            </div>
          ) : null}
          {result ? (
            <div
              className={cn("mt-3 text-sm", !result.ok && "text-destructive")}
              role={result.ok ? "status" : "alert"}
            >
              {result.ok
                ? ru
                  ? "Установка выполнена. Проверь статус расширения."
                  : "Setup finished. Check the extension status."
                : ru
                  ? "Не удалось установить расширение. Попробуй ручную настройку."
                  : "Could not install the extension. Try the manual steps."}
              {result.detail ? (
                <details className="mt-1 text-xs">
                  <summary>{ru ? "Подробности" : "Details"}</summary>
                  <p className="break-words">{result.detail}</p>
                </details>
              ) : null}
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button disabled={running} type="button" variant="outline" />}>
            {ru ? "Закрыть" : "Close"}
          </DialogClose>
          {bridge?.installChromeExtension && chrome?.status !== "installed" ? (
            <Button type="button" disabled={running || !enabled} onClick={() => void install()}>
              {running
                ? ru
                  ? "Установка…"
                  : "Adding to Chrome…"
                : ru
                  ? "Установить в Chrome"
                  : "Add to Chrome for me"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
