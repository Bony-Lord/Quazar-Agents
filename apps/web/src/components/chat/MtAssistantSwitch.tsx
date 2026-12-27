import { AuthSettingsWriteScope, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import { resolveAgentWorkModes } from "@t3tools/shared/agentWorkProfiles";
import { BotIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentScope } from "../../state/session";

export function MtAssistantSwitch({
  environmentId,
  projectId,
  ru,
  disabled,
  onDraft,
  onActiveChange,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  ru: boolean;
  disabled: boolean;
  onDraft: (text: string) => void;
  onActiveChange?: (active: boolean) => void;
}) {
  const modes = useEnvironmentSettings(environmentId, (settings) =>
    resolveAgentWorkModes(settings, projectId),
  );
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const active = modes.includes("mt-assistant");
  const save = useUpdateEnvironmentSettings(environmentId);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const toggle = () => {
    if (!canEdit || saving) return;
    setSaving(true);
    setFailed(false);
    const agentWorkModes = active
      ? modes.filter((mode) => mode !== "mt-assistant")
      : [...modes, "mt-assistant" as const];
    save(
      projectId
        ? { projectSettingsOverrides: { [projectId]: { agentWorkModes } } }
        : { agentWorkModes },
      {
        onSaved: () => {
          setSaving(false);
          onActiveChange?.(!active);
        },
        onFailed: () => {
          setSaving(false);
          setFailed(true);
        },
      },
    );
  };
  const example = ru
    ? "Помоги настроить MT Code. Оставь звук основного чата, отключи звуки субагентов и покажи, где менять тему."
    : "Help me set up MT Code. Keep main chat sounds, mute subagents and show me where to change themes.";
  return (
    <div className="space-y-1.5 rounded-lg border border-border/75 bg-muted/30 px-2.5 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <BotIcon size={15} />
          MT Code Assistant
        </span>
        <button
          type="button"
          className="rounded-full border border-border bg-background px-2 py-1 font-medium aria-checked:border-primary/40 aria-checked:bg-primary/10 aria-checked:text-primary disabled:opacity-60"
          role="switch"
          aria-label="MT Code Assistant"
          aria-checked={active}
          disabled={!canEdit || saving}
          onClick={toggle}
        >
          {saving ? "…" : active ? (ru ? "Вкл." : "On") : ru ? "Выкл." : "Off"}
        </button>
      </div>
      <div className="text-muted-foreground">
        {projectId
          ? ru
            ? "Для всех чатов проекта. "
            : "For all project chats. "
          : ru
            ? "Для этой среды. "
            : "For this environment. "}
        {ru
          ? "Помогает понять и настроить MT Code. При включённом Computer Use может работать в окне MT Code после проверки разрешений."
          : "Understand and configure MT Code. With Computer Use enabled, it can work in the MT Code window after checking permissions."}
      </div>
      {failed ? (
        <span role="alert">{ru ? "Не удалось сохранить режим." : "Could not save this mode."}</span>
      ) : null}
      {active ? (
        <button
          type="button"
          disabled={disabled || saving}
          className="text-left font-medium text-primary underline-offset-2 hover:underline disabled:opacity-60"
          onClick={() => onDraft(example)}
        >
          {ru
            ? "Вставить пример про звуки и оформление"
            : "Draft an example for sounds and appearance"}
        </button>
      ) : null}
    </div>
  );
}
