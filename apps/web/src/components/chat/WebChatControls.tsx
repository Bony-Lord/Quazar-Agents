import { uiText } from "~/i18n/uiText";
import { type ProviderInstanceId, type EnvironmentId } from "@t3tools/contracts";
import { GlobeIcon, MousePointerClickIcon } from "lucide-react";
import { useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { WebAppLinks } from "./WebAppLinks";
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
            title: uiText("Layout saved"),
            description: uiText("Model list updated."),
          });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: uiText("Could not open the web chat"),
        description:
          error instanceof Error
            ? error.message
            : uiText("Check your Chrome or Edge installation."),
      });
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {!compact ? (
        <select
          aria-label="Web chat site"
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
        title={uiText("Open ") + config.name + uiText(" in a separate window")}
        aria-label={uiText("Open ") + config.name}
        disabled={disabled || pending}
        onClick={() => void open("open")}
      >
        <GlobeIcon className="size-4" />
        {compact ? null : "Open"}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={compact ? "ghost" : "outline"}
        title={uiText("Map page elements ") + config.name}
        aria-label={uiText("Layout ") + config.name}
        disabled={disabled || pending}
        onClick={() => void open("layout")}
      >
        <MousePointerClickIcon className="size-4" />
        {compact ? null : "Layout"}
      </Button>
      {compact ? null : <WebAppLinks disabled={disabled} app={config} />}
      {pending && !compact ? (
        <span className="text-xs text-muted-foreground">Close the site window after setup</span>
      ) : null}
    </div>
  );
}
