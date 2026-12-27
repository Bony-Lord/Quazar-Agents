import type { ScopedThreadRef } from "@t3tools/contracts";
import { parseLivePanel, workProgress } from "@t3tools/shared/livePanel";
import { PanelsTopLeftIcon, ArrowUpRightIcon } from "lucide-react";
import { useUiLocale } from "../../i18n/uiText";
import { PANEL_OPEN, percent } from "./workPanel.logic";

const notProseClass = ["not", "prose"].join("-");

export function WorkPanelLink({
  code,
  threadRef,
  streaming,
}: {
  code: string;
  threadRef?: ScopedThreadRef | undefined;
  streaming: boolean;
}) {
  const panel = parseLivePanel(code);
  const ru = useUiLocale().startsWith("ru");
  if (!panel && streaming)
    return (
      <span className="text-xs text-muted-foreground" role="status">
        {ru ? "Обновление панели…" : "Updating panel…"}
      </span>
    );
  if (!panel) return <pre className="max-h-60 overflow-auto whitespace-pre-wrap">{code}</pre>;
  const progress = panel.progress ?? workProgress(panel.tasks);
  const title = panel.id === "goals" ? (ru ? "Реестр целей" : "Goal registry") : panel.title;
  return (
    <div className={[notProseClass, "my-2 flex flex-wrap items-center gap-2"].join(" ")}>
      <button
        type="button"
        data-work-part="link"
        disabled={!threadRef}
        onClick={() =>
          window.dispatchEvent(
            new CustomEvent(PANEL_OPEN, { detail: { ...threadRef, id: panel.id } }),
          )
        }
      >
        <PanelsTopLeftIcon size={15} />
        <span className="max-w-56 truncate">{title}</span>
        {progress !== null ? <b className="tabular-nums">{percent(progress)}</b> : null}
        <ArrowUpRightIcon size={13} />
      </button>
      <details className="min-w-0 max-w-full text-xs text-muted-foreground">
        <summary className="cursor-pointer">{ru ? "Снимок" : "Snapshot"}</summary>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{code}</pre>
      </details>
    </div>
  );
}
