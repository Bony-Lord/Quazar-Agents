import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AGENT_WORK_PROFILES, resolveAgentWorkModes } from "@t3tools/shared/agentWorkProfiles";
import {
  BotIcon,
  BrainIcon,
  GlobeIcon,
  MicroscopeIcon,
  MoonIcon,
  PiggyBankIcon,
  ZapIcon,
  NetworkIcon,
  SlidersHorizontalIcon,
  SearchIcon,
  LayersIcon,
  ListChecksIcon,
  BookMarkedIcon,
  RotateCwIcon,
  CheckIcon,
} from "lucide-react";
import { useState } from "react";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Button } from "../ui/button";
import { useUiLocale } from "../../i18n/uiText";

const icons = {
  "qagents-assistant": BotIcon,
  conductor: NetworkIcon,
  fast: ZapIcon,
  economy: PiggyBankIcon,
  research: MicroscopeIcon,
  thinking: BrainIcon,
  web: GlobeIcon,
  skills: SearchIcon,
  "deep-dive": LayersIcon,
  project: ListChecksIcon,
  context: BookMarkedIcon,
  persistent: RotateCwIcon,
};

const english = {
  "qagents-assistant": [
    "Quazar Assistant",
    "Set up Quazar Agents in chat. Preview changes and see how to undo them.",
  ],
  conductor: ["Conductor", "Assign independent work to helpers and verify their results."],
  fast: ["Fast", "Run independent tasks in parallel."],
  economy: ["Economy", "Use the lowest-cost capable model."],
  research: ["Research", "Check primary sources and conflicting evidence."],
  thinking: ["Deep thinking", "Check assumptions and edge cases."],
  web: ["Web search", "Find current sources and cite them."],
  skills: ["Find skills", "Discover relevant skills and inspect their permissions."],
  "deep-dive": ["Deep dive", "Compare hypotheses and verify with an experiment."],
  project: ["Project", "Track milestones, dependencies and progress in a floating panel."],
  context: ["Compact context", "Keep the latest checkpoint and limit tool output."],
  persistent: [
    "Persistent",
    "Keep a goal registry. Continue until verified, paused or blocked. Recover from quota limits.",
  ],
} as const;

export function AgentWorkProfilePicker({
  environmentId,
  projectId,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | null;
  readonly disabled: boolean;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const russian = useUiLocale().startsWith("ru");
  const modes = resolveAgentWorkModes(settings, projectId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [pending, setPending] = useState<ReturnType<typeof resolveAgentWorkModes> | null>(null);
  const [pendingKeepAwake, setPendingKeepAwake] = useState<boolean | null>(null);
  const selected = pending ?? modes;
  const keepAwake = pendingKeepAwake ?? settings.keepAwakeWhileAgentsWork;
  const saving = pending !== null || pendingKeepAwake !== null;
  const heading = russian ? "Режимы работы" : "Work modes";
  const labels = AGENT_WORK_PROFILES.filter((mode) => selected.includes(mode.id)).map((mode) =>
    russian ? mode.label : english[mode.id][0],
  );
  const saveModes = (next: typeof modes) => {
    setPending(next);
    updateSettings(
      projectId
        ? { projectSettingsOverrides: { [projectId]: { agentWorkModes: next } } }
        : { agentWorkModes: next },
      { onSaved: () => setPending(null), onFailed: () => setPending(null) },
    );
  };
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant={selected.length ? "secondary" : "ghost"}
            aria-label={heading}
            title={labels.join(", ") || heading}
            disabled={disabled}
            className="shrink-0"
          />
        }
      >
        <SlidersHorizontalIcon className="size-4" />
        <span className="hidden max-w-24 truncate @lg:inline">
          {labels[0] ?? (russian ? "Режимы" : "Modes")}
        </span>
        {selected.length > 1 ? (
          <span className="text-xs tabular-nums">+{selected.length - 1}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="end"
        width="lg"
        padding="compact"
        className="max-w-[calc(100vw-1.5rem)]"
      >
        <div className="flex items-center justify-between px-2 pb-2">
          <PopoverTitle>{heading}</PopoverTitle>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={saving || !selected.length}
            onClick={() => saveModes([])}
          >
            {russian ? "Снять все" : "Clear all"}
          </Button>
        </div>
        <p className="px-2 pb-2 text-xs text-muted-foreground">
          {projectId
            ? russian
              ? "Выбор режимов действует для всех чатов этого проекта."
              : "Mode selections apply to all chats in this project."
            : russian
              ? "Режимы по умолчанию для этой среды."
              : "Default modes for this environment."}
        </p>
        <div
          className="max-h-[min(56dvh,30rem)] overflow-y-auto overscroll-contain"
          role="group"
          aria-label={heading}
        >
          {AGENT_WORK_PROFILES.map(({ id, label, description }) => {
            const Icon = icons[id];
            const [name, detail] = russian ? [label, description] : english[id];
            const checked = selected.includes(id);
            return (
              <button
                key={id}
                type="button"
                aria-pressed={checked}
                disabled={saving}
                className="flex w-full items-start gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-accent aria-pressed:bg-primary/8"
                onClick={() =>
                  saveModes(checked ? selected.filter((mode) => mode !== id) : [...selected, id])
                }
              >
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{name}</span>
                  <span className="block text-xs leading-relaxed text-muted-foreground">
                    {detail}
                  </span>
                </span>
                {checked ? <CheckIcon className="mt-0.5 size-4 text-primary" /> : null}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="mt-2 flex w-full items-center gap-3 border-t border-border px-2.5 pt-3 pb-1 text-left text-sm"
          aria-pressed={keepAwake}
          disabled={saving}
          onClick={() => {
            setPendingKeepAwake(!keepAwake);
            updateSettings(
              { keepAwakeWhileAgentsWork: !keepAwake },
              {
                onSaved: () => setPendingKeepAwake(null),
                onFailed: () => setPendingKeepAwake(null),
              },
            );
          }}
        >
          <MoonIcon className="size-4 text-muted-foreground" />
          <span className="flex-1">
            {russian ? "Не давать ПК уснуть во время работы" : "Keep awake while agents work"}
          </span>
          {keepAwake ? <CheckIcon className="size-4 text-primary" /> : null}
        </button>
      </PopoverPopup>
    </Popover>
  );
}
