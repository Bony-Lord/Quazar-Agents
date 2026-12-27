import { type ProviderInstanceId, type EnvironmentId } from "@t3tools/contracts";
import { GlobeIcon, MousePointerClickIcon } from "lucide-react";
import { useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { webSites } from "./modelCatalogBrand";

export function WebChatControls({
  environmentId,
  model,
  profileId,
  disabled = false,
}: {
  environmentId: EnvironmentId;
  profileId: ProviderInstanceId;
  model?: string;
  disabled?: boolean;
}) {
  const [picked, setPicked] = useState("chatgpt");
  const [pending, setPending] = useState(false);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: true });
  const site = model?.split("/")[0] ?? picked;
  const config = webSites[site];
  if (!config || typeof window === "undefined" || !window.desktopBridge?.webChat) return null;
  const compact = model !== undefined;
  const open = async (mode: "open" | "layout") => {
    const launch = window.desktopBridge?.webChat;
    if (!launch || pending) return;
    setPending(true);
    try {
      const result = await launch({ site, mode, profileId });
      if (result.error) throw Error(result.error);
      if (result.changed) {
        const updated = await refresh({
          environmentId,
          input: { instanceId: profileId, refreshModels: true },
        });
        if (updated._tag !== "Failure")
          toastManager.add({
            type: "success",
            title: "Разметка сохранена",
            description: "Список моделей обновлён.",
          });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Не удалось открыть веб-чат",
        description:
          error instanceof Error ? error.message : "Проверьте установку Chrome или Edge.",
      });
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {!compact ? (
        <select
          aria-label="Сайт веб-чата"
          className="h-8 rounded-md border border-border bg-background px-2 text-sm"
          disabled={pending || disabled}
          value={picked}
          onChange={(event) => setPicked(event.target.value)}
        >
          {Object.entries(webSites).map(([id, entry]) => (
            <option key={id} value={id}>
              {entry.name}
            </option>
          ))}
        </select>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant={compact ? "ghost" : "outline"}
        title={"Открыть " + config.name + " в отдельном окне"}
        aria-label={"Открыть " + config.name}
        disabled={disabled || pending}
        onClick={() => void open("open")}
      >
        <GlobeIcon className="size-4" />
        {compact ? null : "Открыть"}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={compact ? "ghost" : "outline"}
        title={"Разметить элементы " + config.name}
        aria-label={"Разметка " + config.name}
        disabled={disabled || pending}
        onClick={() => void open("layout")}
      >
        <MousePointerClickIcon className="size-4" />
        {compact ? null : "Разметка"}
      </Button>
      {pending && !compact ? (
        <span className="text-xs text-muted-foreground">Закройте окно сайта после настройки</span>
      ) : null}
    </div>
  );
}
