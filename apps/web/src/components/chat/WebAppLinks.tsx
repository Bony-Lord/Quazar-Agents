import { useUiLocale } from "~/i18n/uiText";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { webSites } from "./modelCatalogBrand";

export const webApps = [
  ...Object.values(webSites),
  { name: "Claude", url: "https://claude.ai/" },
  { name: "ChatGPT Images", url: "https://chatgpt.com/images" },
  { name: "ChatGPT Space", url: "https://chatgpt.com/space" },
  { name: "Codex", url: "https://chatgpt.com/codex" },
];

export function WebAppLinks({
  disabled,
  app,
}: {
  disabled: boolean;
  app?: { name: string; url: string };
}) {
  const ru = useUiLocale().startsWith("ru");
  const bridge = window.desktopBridge;
  if (!bridge?.openRegularExternal || !bridge.openPrivateExternal) return null;
  const links = ({ name, url }: { name: string; url: string }) => (
    <div key={url} className="flex flex-wrap items-center gap-1">
      {app ? null : <span className="mr-auto text-sm">{name}</span>}
      {([false, true] as const).map((privateWindow) => {
        const label = privateWindow
          ? ru
            ? "Перезайти инкогнито"
            : "Reopen in incognito"
          : ru
            ? "В браузере"
            : "Open in browser";
        const open = privateWindow ? bridge.openPrivateExternal : bridge.openRegularExternal;
        return (
          <Button
            key={label}
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            aria-label={label + " · " + name}
            onClick={async () => {
              if (!(await open?.(url).catch(() => false))) {
                toastManager.add({
                  type: "error",
                  title: ru ? "Не удалось открыть браузер" : "Could not open browser",
                  description: name,
                });
              }
            }}
          >
            {label}
          </Button>
        );
      })}
    </div>
  );
  return app ? (
    links(app)
  ) : (
    <details className="py-2">
      <summary className="cursor-pointer text-sm font-medium">
        {ru ? "Веб-приложения ИИ" : "AI web apps"}
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        {ru
          ? "Обычное окно использует сохранённый вход в браузере. Окна инкогнито могут делить сеанс до закрытия всех таких окон. Профиль веб-чата Quazar Agents остаётся отдельным."
          : "Regular windows use your browser login. Private windows may share a session until all are closed. Quazar Agents web chat profiles stay separate."}
      </p>
      <div className="grid gap-2">{webApps.map(links)}</div>
    </details>
  );
}
