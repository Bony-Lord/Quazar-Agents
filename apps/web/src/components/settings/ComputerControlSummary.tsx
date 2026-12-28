import { MonitorIcon, PauseIcon, PlayIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import { useComputerUsePause, useComputerUseQuiet } from "../chat/useComputerUsePause";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";

type ControlPhase =
  | "off"
  | "remote"
  | "unsupported"
  | "checking"
  | "failed"
  | "paused"
  | "quiet"
  | "permission"
  | "ready";
const copy = {
  off: [
    "Управление выключено",
    "Control is off",
    "Включи управление ниже, чтобы агент мог работать в приложениях.",
    "Enable control below to let an agent work in apps.",
  ],
  remote: [
    "На другом компьютере",
    "Remote computer",
    "Управление и разрешения доступны в настольном Quazar Agents на этом компьютере.",
    "Open Quazar Agents on the host computer to review access and pause input.",
  ],
  unsupported: [
    "Нужно обновление",
    "Update required",
    "Обнови настольное приложение для управления паузой.",
    "Update the desktop app to use pause and resume.",
  ],
  checking: [
    "Проверяем доступ…",
    "Checking access…",
    "Ждём ответ настольного приложения.",
    "Waiting for the desktop app.",
  ],
  failed: [
    "Нет ответа от приложения",
    "Status unavailable",
    "Проверь состояние ещё раз. Проверка не возобновляет ввод.",
    "Retry to check the status. This will not resume input.",
  ],
  quiet: [
    "Только чтение окон",
    "Window reading only",
    "Без переключения окон, ввода, снимков и запросов разрешений. Если нужен доступ, агент дождётся ответа в чате.",
    "No switching windows, input, screenshots or permission prompts. The agent will wait for your reply in chat.",
  ],
  paused: [
    "Ввод приостановлен",
    "Input paused",
    "Агент не может нажимать кнопки или печатать. Работа в чате продолжается.",
    "The agent cannot click or type. Chat work can continue.",
  ],
  permission: [
    "Проверь разрешения",
    "Review permissions",
    "Проверь системные разрешения ниже. Ввод можно приостановить в любой момент.",
    "Review system permissions below. You can still pause computer input.",
  ],
  ready: [
    "Управление разрешено",
    "Control allowed",
    "Агент может работать в приложениях по твоей просьбе.",
    "The agent can work in apps when you ask.",
  ],
} as const;

export function ComputerControlSummary({
  enabled,
  desktop,
  canOperate,
  ru,
  permission,
  checking,
}: {
  enabled: boolean;
  desktop: boolean;
  canOperate: boolean;
  ru: boolean;
  permission: boolean;
  checking: boolean;
}) {
  const { paused, changing, supported, failure, refreshPause, changePause } = useComputerUsePause(
    enabled && desktop,
  );
  const focus = useComputerUseQuiet(desktop);
  const phase: ControlPhase = !enabled
    ? "off"
    : !desktop
      ? "remote"
      : !supported
        ? "unsupported"
        : failure || focus.failure
          ? "failed"
          : paused === true
            ? "paused"
            : focus.quiet
              ? "quiet"
              : paused === null || checking || (focus.supported && focus.quiet === null)
                ? "checking"
                : permission
                  ? "permission"
                  : "ready";
  const info = copy[phase];
  const positive = phase === "ready" || phase === "quiet";
  const attention = phase === "permission" || phase === "paused" || phase === "failed";
  const title = info[ru ? 0 : 1];
  const resume = paused === true;
  return (
    <div
      data-computer-control={phase}
      className="relative overflow-hidden rounded-2xl border border-border bg-card px-4 py-4 text-card-foreground sm:px-5"
    >
      <div className="flex flex-wrap items-center gap-3">
        <div
          className={cn(
            "flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground",
            positive && "bg-success/10 text-success",
            attention && "bg-warning/10 text-warning",
          )}
        >
          {resume ? (
            <PauseIcon aria-hidden className="size-5" />
          ) : (
            <MonitorIcon aria-hidden className="size-5" />
          )}
        </div>
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              aria-hidden
              className={cn(
                "size-1.5 rounded-full bg-muted-foreground/60",
                positive && "bg-success",
                attention && "bg-warning",
              )}
            />
            {desktop
              ? ru
                ? "Этот компьютер"
                : "This computer"
              : ru
                ? "Удалённая среда"
                : "Remote environment"}
          </div>
          <h2 className="mt-1 text-lg font-semibold leading-snug tracking-tight" role="status">
            {title}
          </h2>
        </div>
        {supported && enabled ? (
          <Button
            type="button"
            size="sm"
            variant={resume ? "default" : "outline"}
            onClick={() => void (failure ? refreshPause() : changePause(resume))}
            disabled={changing || (!failure && !canOperate)}
          >
            {failure ? <RefreshCwIcon /> : resume ? <PlayIcon /> : <PauseIcon />}
            {changing
              ? ru
                ? "Меняем…"
                : "Updating…"
              : failure
                ? ru
                  ? "Проверить снова"
                  : "Retry"
                : resume
                  ? ru
                    ? "Возобновить ввод"
                    : "Resume input"
                  : ru
                    ? "Пауза ввода"
                    : "Pause input"}
          </Button>
        ) : null}
      </div>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{info[ru ? 2 : 3]}</p>
      {focus.supported ? (
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/70 pt-3">
          <div className="min-w-0">
            <div className="text-sm font-medium">{ru ? "Не беспокоить" : "Do Not Disturb"}</div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {ru
                ? "На этом компьютере. Останавливает активный ввод и отключает уведомления Quazar Agents. Доступны названия окон и текст через уже выданные разрешения."
                : "On this computer. Stops active input and mutes Quazar Agents notifications. Only window titles and accessible text with existing permissions are available."}
            </p>
          </div>
          {focus.failure ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void focus.refreshQuiet()}
            >
              {ru ? "Проверить режим" : "Check mode"}
            </Button>
          ) : (
            <Switch
              aria-label={ru ? "Не беспокоить" : "Do Not Disturb"}
              checked={focus.quiet === true}
              aria-busy={focus.changing}
              disabled={!canOperate || focus.changing || focus.quiet === null}
              onCheckedChange={(value) => void focus.changeQuiet(Boolean(value))}
            />
          )}
        </div>
      ) : null}
      {desktop && enabled && supported && !focus.quiet ? (
        <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t border-border/70 pt-3 text-xs leading-relaxed text-muted-foreground">
          <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-foreground">
            Esc
          </kbd>
          <span className="min-w-0 flex-1 basis-40">
            {!canOperate
              ? ru
                ? "Нет прав для управления вводом."
                : "No permission to control input."
              : ru
                ? "Приостанавливает ввод. Для завершения задачи нажми «Стоп» в чате."
                : "Pauses input. Use Stop in chat to interrupt the task."}
          </span>
        </div>
      ) : null}
    </div>
  );
}
