import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { resolveAgentWorkModes } from "@t3tools/shared/agentWorkProfiles";
import {
  type AssistantKey,
  type AssistantPatch,
  type AssistantSuggestion,
  assistantPages,
  assistantToggles,
  assistantSnapshot,
  matchesAssistantPatch,
  parseAssistantSuggestion,
} from "@t3tools/shared/quazarAssistant";
import { ArrowRightIcon, CheckIcon, SlidersHorizontalIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import {
  updateClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
  useEnvironmentSettings,
} from "../../hooks/useSettings";
import { useUiLocale } from "../../i18n/uiText";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";

export default function QuazarSettingsCard({
  code,
  threadRef,
}: {
  code: string;
  threadRef: ScopedThreadRef;
}) {
  const thread = useThreadShell(threadRef);
  const allowed = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const active = useEnvironmentSettings(threadRef.environmentId, (s) =>
    resolveAgentWorkModes(s, thread?.projectId).includes("qagents-assistant"),
  );
  const proposal = parseAssistantSuggestion(code);
  if (!proposal || !active || !allowed || !thread || thread.archivedAt || thread.deletedAt)
    return <pre className="overflow-auto text-xs">{code}</pre>;
  return (
    <SettingsPreview
      key={JSON.stringify([threadRef.environmentId, threadRef.threadId, code])}
      proposal={proposal}
    />
  );
}

function valueLabel(value: boolean | "steer" | "queue" | undefined, ru: boolean) {
  switch (value) {
    case "queue":
      return ru ? "В очередь" : "Queue";
    case "steer":
      return ru ? "Уточнить сейчас" : "Steer";
    case true:
      return ru ? "Вкл." : "On";
    case false:
      return ru ? "Выкл." : "Off";
    default:
      return ru ? "Нет данных" : "Unknown";
  }
}
function SettingsPreview({ proposal: { changes, open } }: { proposal: AssistantSuggestion }) {
  const ru = useUiLocale().startsWith("ru");
  const lang = ru ? 0 : 1;
  const settings = useClientSettings();
  const ready = useClientSettingsHydrated();
  const navigate = useNavigate();
  const [undo, setUndo] = useState<AssistantPatch | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<"conflict" | "save" | null>(null);
  const keys = Object.keys(changes) as AssistantKey[];
  const same = matchesAssistantPatch(settings, changes);
  const changed = !!undo && !same;
  const apply = async () => {
    if (!ready || pending || changed || (!undo && same)) return;
    const before = assistantSnapshot(settings, changes);
    const stale = new Error("Settings changed");
    setFailure(null);
    setPending(true);
    try {
      await updateClientSettings((current) => {
        // Functional patches run again if a second client update wins the race.
        if (!matchesAssistantPatch(current, before)) throw stale;
        return undo ?? changes;
      });
      setUndo(undo ? null : before);
    } catch (error) {
      setFailure(error === stale ? "conflict" : "save");
    } finally {
      setPending(false);
    }
  };
  return (
    <section
      data-qagents-settings=""
      className="my-2 max-w-md space-y-3 rounded-xl border border-border bg-card p-3 text-sm text-card-foreground"
    >
      <div className="flex items-center gap-2 font-medium">
        <SlidersHorizontalIcon className="size-4" />
        Quazar Assistant
      </div>
      {keys.length ? (
        <>
          <div className="text-xs text-muted-foreground">
            {ru ? "Настройки на этом устройстве для всех чатов" : "Device settings for all chats"}
          </div>
          <dl className="divide-y divide-border">
            {keys.map((key) => (
              <div key={key} className="flex flex-wrap items-center justify-between gap-1 py-1.5">
                <dt className="min-w-0 break-words">
                  {key === "followUpBehavior"
                    ? ru
                      ? "Сообщения во время работы"
                      : "Messages while running"
                    : assistantToggles[key][lang]}
                </dt>
                <dd className="flex items-center gap-1.5 text-xs">
                  {ready && settings[key] !== changes[key] ? (
                    <>
                      <span className="text-muted-foreground">{valueLabel(settings[key], ru)}</span>
                      <ArrowRightIcon className="size-3" />
                    </>
                  ) : null}
                  <span className="font-medium">{valueLabel(changes[key], ru)}</span>
                  {ready && settings[key] === changes[key] ? (
                    <CheckIcon className="size-3.5" />
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
          {changed || failure === "conflict" ? (
            <p role="status" className="text-xs">
              {ru
                ? "Настройки уже изменились. Проверь текущие значения."
                : "Settings have changed. Review the current values."}
            </p>
          ) : failure ? (
            <p role="alert" className="text-xs text-destructive">
              {ru ? "Не удалось сохранить. Попробуй ещё раз." : "Could not save. Try again."}
            </p>
          ) : null}
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {keys.length ? (
          changed ? (
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => {
                setUndo(null);
                setFailure(null);
              }}
            >
              {ru ? "Обновить сравнение" : "Refresh preview"}
            </Button>
          ) : (
            <Button
              size="sm"
              type="button"
              disabled={!ready || pending || (!undo && same)}
              onClick={() => void apply()}
            >
              {pending ? (
                "…"
              ) : undo ? (
                <>
                  <Undo2Icon className="size-3.5" />
                  {ru ? "Отменить изменение" : "Undo change"}
                </>
              ) : same ? (
                ru ? (
                  "Уже настроено"
                ) : (
                  "Already set"
                )
              ) : ru ? (
                "Применить"
              ) : (
                "Apply"
              )}
            </Button>
          )
        ) : null}
        {open ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void navigate({ to: `/settings/${open}` })}
          >
            {assistantPages[open][lang]} <ArrowRightIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>
    </section>
  );
}
