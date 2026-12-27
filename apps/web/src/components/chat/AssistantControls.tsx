import { useAtom } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type OrchestrationV2ThreadProjection,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import {
  ArrowUpIcon,
  CircleStopIcon,
  MicIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  XIcon,
} from "lucide-react";
import { type Dispatch, type SetStateAction, useRef, useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { newMessageId } from "../../lib/utils";
import { resolveAgentWorkModes } from "@t3tools/shared/agentWorkProfiles";
import {
  useEnvironmentSpeechInput,
  useVoiceTranscriptionDestination,
} from "../../speech/useEnvironmentSpeechInput";
import { usePrimaryEnvironment } from "../../state/environments";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { MtAssistantSwitch } from "./MtAssistantSwitch";
import { VoiceInputSetup } from "./VoiceInputSetup";
import { assistantActivity, assistantGuidance } from "./assistantControls.logic";
import { useComputerUsePause } from "./useComputerUsePause";
import type { workPanelRunState } from "./workPanel.logic";

const sendingAtom = Atom.family((_key: string) => Atom.make(false).pipe(Atom.keepAlive));

type Props = {
  threadRef: ScopedThreadRef;
  projection: OrchestrationV2ThreadProjection;
  ru: boolean;
  runState: ReturnType<typeof workPanelRunState>;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
};

// Mounted only on the explicit Assistant tab. This surface does not capture the
// screen, change the machine's permissions or choose a voice provider on its own.
export default function AssistantControls({
  threadRef,
  projection,
  ru,
  runState,
  text,
  setText,
}: Props) {
  const { threadId, environmentId } = threadRef;
  const primary = usePrimaryEnvironment();
  const { desktopEnabled, mtAssistantActive } = useEnvironmentSettings(environmentId, (s) => ({
    desktopEnabled: s.desktopControl.enabled,
    mtAssistantActive: resolveAgentWorkModes(s, projection.thread.projectId).includes(
      "mt-assistant",
    ),
  }));
  const local =
    primary?.environmentId === environmentId && !!window.desktopBridge?.computerUsePause;
  const send = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interrupt = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [control, setControl] = useState(() => mtAssistantActive && desktopEnabled);
  const { paused, changing: changingPause, failure, changePause } = useComputerUsePause(local);
  const [sending, setSending] = useAtom(sendingAtom(scopedThreadKey(threadRef)));
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [queued, setQueued] = useState(false);
  const navigate = useNavigate();
  const destination = useVoiceTranscriptionDestination();
  // Explicit local-device consent only. Drafts never go through a cleanup model.
  const localSpeech =
    destination.cloudProvider === undefined && destination.environmentId === primary?.environmentId;
  const speech = useEnvironmentSpeechInput({
    ownerKey: "guide:" + environmentId + ":" + threadId,
    environmentId,
    projectId: projection.thread.projectId,
    cleanup: false,
    offerSetup: false,
    disabled: sending || !localSpeech,
    readDraft: () => ({
      text,
      selection: {
        start: inputRef.current?.selectionStart ?? text.length,
        end: inputRef.current?.selectionEnd ?? text.length,
      },
    }),
    commitDraft: (value, selection) => {
      setText(value);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.setSelectionRange(selection.start, selection.end);
      });
    },
  });
  const busy = runState !== "idle";
  const dispatchMode = !busy ? "auto" : queued || runState === "queued" ? "queue" : "steer";
  const pending = projection.runtimeRequests.some((request) => request.status === "pending");
  const actions = assistantActivity(projection.turnItems, ru);
  const doing = busy && actions.some((action) => action.running);
  const desktop = control && desktopEnabled && projection.thread.interactionMode !== "plan";
  const safeToSend =
    !sending &&
    !stopping &&
    !speech.blocksSubmission &&
    !pending &&
    !!text.trim() &&
    !(desktop && local && (paused !== false || changingPause || failure));
  const last = projection.messages.findLast((message) => message.role === "assistant")?.text;
  const excerpt = last
    ?.split(/(?:\x60{3,}|~{3,})mt-panel/)[0]
    ?.trim()
    .slice(-460);
  const pauseError =
    failure === "change"
      ? ru
        ? "Не удалось изменить паузу управления ПК"
        : "Could not change the desktop pause state"
      : failure === "read" && desktop
        ? ru
          ? "Не удалось проверить паузу ПК. Нажми «Пауза ПК» и затем сними паузу."
          : "Could not check the desktop pause state. Pause the PC and then resume."
        : "";
  const allow = () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const submit = async () => {
    if (!safeToSend || !allow()) return;
    setSending(true);
    setError("");
    setReceipt("");
    const original = text;
    try {
      const result = await send({
        environmentId,
        input: {
          threadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            attachments: [],
            text: assistantGuidance(original, desktop, ru, mtAssistantActive),
          },
          runtimeMode: projection.thread.runtimeMode,
          interactionMode: projection.thread.interactionMode,
          dispatchMode,
          resendAfterSocketLoss: false,
        },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      setText((current) => (current === original ? "" : current));
      setReceipt(
        dispatchMode === "queue" ? (ru ? "В очереди" : "Queued") : ru ? "Отправлено" : "Sent",
      );
    } catch {
      setError(
        ru
          ? "Команда не подтверждена. Проверь чат перед повтором."
          : "Delivery unconfirmed. Check the chat before retrying.",
      );
    }
    setSending(false);
  };
  const stop = async () => {
    if (stopping || !allow()) return;
    speech.cancel();
    setStopping(true);
    setError("");
    setReceipt("");
    // Do not wait for the provider to answer before putting the local input bridge on hold.
    const native = local && (desktop || doing) ? changePause(false) : Promise.resolve();
    try {
      const result = await interrupt({ environmentId, input: { threadId } });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      setReceipt(ru ? "Остановка запрошена" : "Stop requested");
    } catch {
      setError(ru ? "Сервер не подтвердил остановку" : "The server did not confirm the stop");
    }
    await native;
    setStopping(false);
  };
  const recording = speech.state.phase === "recording";
  const micLabel = recording
    ? ru
      ? "Закончить диктовку"
      : "Finish dictation"
    : ru
      ? "Диктовать"
      : "Dictate";
  const guideLabel = mtAssistantActive
    ? ru
      ? "Работать в MT Code"
      : "Work in MT Code"
    : ru
      ? "Управление ПК"
      : "Desktop control";
  return (
    <div data-work-part="guide">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 truncate font-medium">
          <MonitorIcon size={15} />
          {projection.thread.title}
        </span>
        <button
          type="button"
          className="shrink-0 rounded-lg bg-destructive/10 px-2.5 py-1.5 text-xs font-medium text-destructive"
          disabled={(!busy && !sending && !doing) || stopping}
          onClick={() => void stop()}
        >
          <CircleStopIcon className="mr-1 inline-block" size={14} />
          {ru ? "Стоп" : "Stop"}
        </button>
      </div>
      <MtAssistantSwitch
        environmentId={environmentId}
        projectId={projection.thread.projectId}
        ru={ru}
        disabled={sending || speech.blocksSubmission || !!text.trim()}
        onDraft={(value) => {
          setText(value);
          inputRef.current?.focus();
        }}
        onActiveChange={(active) => setControl(active && desktopEnabled)}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {desktopEnabled && projection.thread.interactionMode !== "plan" ? (
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={desktop}
              onChange={(event) => setControl(event.target.checked)}
            />
            {guideLabel}
          </label>
        ) : (
          <button
            type="button"
            className="underline"
            onClick={() => void navigate({ to: "/settings/computer-use" })}
          >
            {ru ? "Настроить управление ПК" : "Set up desktop control"}
          </button>
        )}
        {local && desktopEnabled ? (
          <button
            type="button"
            className="flex items-center gap-1"
            disabled={changingPause}
            onClick={() => {
              if (allow()) void changePause(paused === true);
            }}
          >
            {paused ? <PlayIcon size={12} /> : <PauseIcon size={12} />}
            {paused ? (ru ? "Снять паузу ПК" : "Resume PC") : ru ? "Пауза ПК" : "Pause PC"}
          </button>
        ) : null}
      </div>
      <div
        className="min-h-12 flex-1 overflow-y-auto rounded-xl border border-border bg-muted/40 p-3 text-xs"
        role="log"
      >
        <div className="mb-1.5 font-medium" role="status">
          {pending
            ? ru
              ? "Ожидается ответ в чате"
              : "Answer required in chat"
            : paused
              ? ru
                ? "Управление приостановлено"
                : "Desktop paused"
              : doing
                ? ru
                  ? "Выполняется действие"
                  : "Acting on screen"
                : busy
                  ? ru
                    ? "Агент работает"
                    : "Working"
                  : ru
                    ? "Готов к задаче"
                    : "Ready"}
        </div>
        {actions.map((action) => (
          <div key={action.id} className="flex items-center gap-2 py-1">
            <span
              className={
                action.running && busy
                  ? "size-1.5 shrink-0 rounded-full bg-primary motion-safe:animate-pulse"
                  : "size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
              }
            />
            <span className="min-w-0 flex-1 truncate">{action.label}</span>
            <span className="text-muted-foreground">{action.status}</span>
          </div>
        ))}
        {excerpt ? (
          <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed">{excerpt}</p>
        ) : (
          <p className="text-muted-foreground">
            {ru
              ? "Опиши задачу. Можно уточнять её по ходу работы. Перед отправкой проверь распознанный текст."
              : "Describe a task or guide it while it runs. Review dictated text before sending."}
          </p>
        )}
      </div>
      {error || pauseError || speech.state.error ? (
        <p role="alert" className="text-xs text-destructive">
          {error || pauseError || speech.state.error}
        </p>
      ) : null}
      {speech.preview ? (
        <p className="max-h-12 overflow-y-auto text-xs">
          {speech.preview.committed} {speech.preview.tentative}
        </p>
      ) : null}
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <textarea
          className="min-h-14 resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm"
          rows={2}
          ref={inputRef}
          value={text}
          readOnly={speech.freezesEditor}
          aria-label={ru ? "Уточнение агенту" : "Guide the agent"}
          placeholder={
            busy
              ? ru
                ? "Уточни следующий шаг…"
                : "Guide the next step…"
              : ru
                ? "Что сделать?"
                : "What should I do?"
          }
          onChange={(event) => {
            setText(event.target.value);
            setReceipt("");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
            if (event.key === "Escape" && speech.blocksSubmission) {
              event.preventDefault();
              speech.cancel();
            }
          }}
        />
        <div className="flex items-center gap-2">
          {localSpeech && speech.available ? (
            <button
              type="button"
              data-work-part="icon"
              aria-label={micLabel}
              disabled={speech.blocksSubmission && !recording}
              onClick={() => (recording ? void speech.stop() : void speech.start())}
            >
              <MicIcon size={16} className={recording ? "text-destructive" : ""} />
            </button>
          ) : (
            <button
              type="button"
              className="text-xs underline"
              onClick={() => void navigate({ to: "/settings/voice" })}
            >
              {ru ? "Локальный голос" : "Local voice"}
            </button>
          )}
          {speech.blocksSubmission ? (
            <button
              type="button"
              data-work-part="icon"
              aria-label={ru ? "Отменить диктовку" : "Cancel dictation"}
              onClick={() => speech.cancel()}
            >
              <XIcon size={14} />
            </button>
          ) : null}
          {busy ? (
            <label className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={dispatchMode === "queue"}
                disabled={runState === "queued"}
                onChange={(event) => setQueued(event.target.checked)}
              />
              {ru ? "В очередь" : "Queue"}
            </label>
          ) : null}
          <span className="ml-auto truncate text-xs text-muted-foreground" aria-live="polite">
            {receipt}
          </span>
          <button
            data-work-part="run"
            type="submit"
            disabled={!safeToSend}
            aria-label={ru ? "Отправить" : "Send"}
          >
            <ArrowUpIcon size={15} />
          </button>
        </div>
      </form>
      {speech.setup.open ? (
        <VoiceInputSetup
          environmentId={speech.transcriptionEnvironmentId}
          open={speech.setup.open}
          step={speech.setup.step}
          status={speech.status}
          model={speech.setup.model}
          language={speech.setup.language}
          downloading={speech.setup.downloading}
          error={speech.setup.error}
          onOpenChange={speech.setup.setOpen}
          onRetryCatalog={speech.setup.retryCatalog}
          onDownload={() => void speech.setup.download()}
          onCancelDownload={() => void speech.setup.cancelDownload()}
          onStartRecording={() => void speech.setup.startRecording()}
        />
      ) : null}
    </div>
  );
}
