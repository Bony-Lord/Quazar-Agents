import { useAtom } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  isDelegatedAppThread,
  MAX_WORK_GOALS,
  type OrchestrationV2ThreadProjection,
  type ScopedThreadRef,
  type WorkGoalAction,
  type WorkGoals,
} from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { workProgress, type LivePanel } from "@t3tools/shared/livePanel";
import { Atom } from "effect/reactivity";
import {
  CircleIcon,
  CheckIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  ListChecksIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import { useUiLocale } from "../../i18n/uiText";
import { preferenceKeys } from "../../lib/qagentsPreferences";
import { useThreadProjection } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { finishWorkGoals } from "@t3tools/shared/workGoals";
import { interactiveHtmlDocument } from "./InteractiveHtmlBlock";
import { WorkPanelFrame } from "./WorkPanelFrame";
import {
  boardReasons,
  goalStatus,
  PANEL_OPEN,
  panelsForThread,
  percent,
  registryTab,
  visibleGoals,
  workPanelRunState,
} from "./workPanel.logic";
import "./workPanel.css";

const emptyMessages: OrchestrationV2ThreadProjection["messages"] = [];
const AssistantControls = lazy(() => import("./AssistantControls"));
const controlsTab = "@controls";
const PeerTeam = lazy(() => import("./PeerTeam"));
const teamTab = "@team";
// Private text stays in the window's registry, including while its chat is unmounted.
const guidanceAtom = Atom.family((_key: string) => Atom.make("").pipe(Atom.keepAlive));
const selectedTabAtom = Atom.family((_key: string) =>
  Atom.make<string | null>(null).pipe(Atom.keepAlive),
);
const emptyTasks: LivePanel["tasks"] = [];
const stateLabels = {
  tracking: ["В работе", "Working"],
  ready: ["Ожидает запуска", "Ready"],
  paused: ["Пауза", "Paused"],
  blocked: ["Ждёт решения", "Needs attention"],
  done: ["Завершено", "Completed"],
} as const;

export function WorkPanel({ threadRef }: { threadRef: ScopedThreadRef }) {
  const projection = useThreadProjection(threadRef)?.projection;
  const ru = useUiLocale().startsWith("ru");
  const canEdit = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const update = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const messages = projection?.messages ?? emptyMessages;

  if (!projection || projection.thread.lineage.relationshipToParent === "subagent") return null;
  const board = projection.thread.workGoals;
  const panels = panelsForThread(
    messages,
    board,
    projection.runs.find((run) => run.id === board?.runId)?.rootNodeId ?? undefined,
    projection.nodes,
  );
  const runState = workPanelRunState(projection);
  return (
    <WorkPanelView
      key={scopedThreadKey(threadRef)}
      threadRef={threadRef}
      board={board}
      panels={panels}
      ru={ru}
      busy={runState !== "idle"}
      team={
        canEdit &&
        !isDelegatedAppThread(projection.thread) &&
        projection.thread.archivedAt === null &&
        projection.thread.deletedAt === null ? (
          <Suspense fallback={<div role="status">{ru ? "Подключение…" : "Connecting…"}</div>}>
            <PeerTeam thread={projection.thread} threadRef={threadRef} ru={ru} />
          </Suspense>
        ) : null
      }
      renderControls={
        canEdit && projection.thread.archivedAt === null && projection.thread.deletedAt === null
          ? (text, setText) => (
              <Suspense
                fallback={
                  <div role="status" className="p-3">
                    {ru ? "Подключение…" : "Connecting…"}
                  </div>
                }
              >
                <AssistantControls
                  text={text}
                  setText={setText}
                  threadRef={threadRef}
                  projection={projection}
                  ru={ru}
                  runState={runState}
                />
              </Suspense>
            )
          : null
      }
      canEdit={
        canEdit && projection.thread.archivedAt === null && projection.thread.deletedAt === null
      }
      onChange={async (change) => {
        const result = await update({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            workGoalAction: { revision: board?.revision ?? 0, change },
          },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      }}
    />
  );
}

type Change = WorkGoalAction["change"];
type Props = {
  threadRef: ScopedThreadRef;
  board: WorkGoals | undefined;
  panels: ReadonlyMap<string, LivePanel>;
  ru: boolean;
  busy: boolean;
  team?: ReactNode;
  renderControls?:
    | ((draft: string, setDraft: Dispatch<SetStateAction<string>>) => ReactNode)
    | null;
  canEdit: boolean;
  onChange: (change: Change) => Promise<void>;
};
function savedOpen(key: string) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function WorkPanelView({
  threadRef,
  board,
  panels,
  ru,
  busy,
  canEdit,
  onChange,
  renderControls,
  team,
}: Props) {
  const index = ru ? 0 : 1;
  const title = ru ? "Реестр целей" : "Goal registry";
  const threadKey = scopedThreadKey(threadRef);
  const storageKey = preferenceKeys.panelVisibility + threadKey;
  const [visibility, setVisibility] = useState(() => savedOpen(storageKey));
  const [selected, setSelected] = useAtom(selectedTabAtom(threadKey));
  const [filter, setFilter] = useState<"all" | "open" | "done" | "blocked">("all");
  const [draft, setDraft] = useState("");
  const [guidance, setGuidance] = useAtom(guidanceAtom(threadKey));
  const [editing, setEditing] = useState<{ id: string; revision: number } | null>(null);
  const [removal, setRemoval] = useState<{ id: string; revision: number } | null>(null);
  const revision = board?.revision ?? 0;
  const confirm = removal?.revision === revision ? removal.id : null;
  const setConfirm = (id: string | null) => setRemoval(id ? { id, revision } : null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [custom, setCustom] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const extra = Array.from(panels.values()).filter((panel) => panel.id !== registryTab);
  const hasRegistry = !!(board?.items.length || board?.pendingRunIds?.length);
  const defaultTab = hasRegistry ? registryTab : (extra[0]?.id ?? registryTab);
  const teamLabel = ru ? "Команда" : "Team";
  const controlLabel = ru ? "Ассистент" : "Assistant";
  const tab =
    selected &&
    (selected === registryTab ||
      (selected === controlsTab && renderControls) ||
      (selected === teamTab && team) ||
      panels.has(selected))
      ? selected
      : defaultTab;
  const registry = tab === registryTab;
  const panel = panels.get(tab);
  const open =
    visibility === "open" ||
    (visibility === null && ((hasRegistry && board?.state !== "done") || extra.length > 0));
  const show = (value: boolean) => {
    const choice = value ? "open" : "closed";
    setVisibility(choice);
    try {
      sessionStorage.setItem(storageKey, choice);
    } catch {
      /* session-only preference */
    }
    if (!value) trigger.current?.focus();
  };
  // Synchronizes externally dispatched panel-open events with the selected panel state.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes the window event with React state
  useEffect(() => {
    const reveal = (event: Event) => {
      const info = (event as CustomEvent<ScopedThreadRef & { id: string }>).detail;
      if (info?.threadId !== threadRef.threadId || info.environmentId !== threadRef.environmentId)
        return;
      setSelected(info.id);
      setVisibility("open");
      setFilter("all");
      try {
        sessionStorage.setItem(storageKey, "open");
      } catch {
        /* optional */
      }
    };
    window.addEventListener(PANEL_OPEN, reveal);
    return () => window.removeEventListener(PANEL_OPEN, reveal);
  }, [threadRef.threadId, threadRef.environmentId, storageKey, setSelected]);
  // A partial plan is visible immediately. Only the server can commit its revision.
  const report = registry && board?.state === "tracking" ? panels.get(registryTab) : undefined;
  const preview =
    board && report && report.revision === board.revision ? finishWorkGoals(board, report) : board;
  const stored = new Set(board?.items.map((item) => item.id));
  const all = registry ? (preview?.items ?? emptyTasks) : (panel?.tasks ?? emptyTasks);
  const items = registry ? visibleGoals(preview, filter) : all;
  const done = all.filter((item) => item.state === "done").length;
  const planning = registry && !!preview?.pendingRunIds?.length;
  const progress = planning
    ? null
    : ((!registry ? panel?.progress : undefined) ?? workProgress(all));
  const summary = progress === null ? "" : percent(progress);
  const active = board?.state === "tracking" || board?.state === "ready";
  const status = board?.state ? stateLabels[board.state][index] : ru ? "Новая цель" : "New goal";
  const next = registry ? preview?.next : panel?.next;
  const label =
    tab === teamTab
      ? teamLabel
      : tab === controlsTab
        ? controlLabel
        : registry
          ? title
          : (panel?.title ?? title);
  const submit = async (change: Change) => {
    if (!canEdit || pending) return;
    if (change.type === "rename" && editing?.revision !== revision) {
      setError(
        ru
          ? "Список изменился. Скопируйте черновик и снова откройте цель для редактирования."
          : "The list changed. Copy your draft and reopen the goal to edit it.",
      );
      return;
    }
    setError("");
    setPending(true);
    try {
      await onChange(change);
      if (change.type === "add" || change.type === "rename") {
        setDraft("");
        setEditing(null);
        setFilter("all");
      }
      setConfirm(null);
    } catch {
      setError(
        ru
          ? "Не удалось сохранить. Проверь актуальный список и подключение."
          : "Could not save. Check the current list and connection.",
      );
    } finally {
      setPending(false);
    }
  };
  const cancelEdit = () => {
    setDraft("");
    setEditing(null);
    setError("");
  };
  const actionTitle = active
    ? ru
      ? "Приостановить автопродолжение. Текущий ответ сохранится."
      : "Pause continuation after this turn."
    : ru
      ? "Запустить работу по открытым целям в этом чате"
      : "Start work on pending goals in this chat";
  const editable = canEdit && registry;
  const blocked = all.filter((item) => item.state === "blocked").length;
  const registryItems = preview?.items ?? emptyTasks;
  const count = registryItems.filter((item) => item.state === "done").length;
  return (
    <>
      <button
        data-work-part="trigger"
        ref={trigger}
        type="button"
        onClick={() => show(!open)}
        aria-label={title}
        aria-expanded={open}
        aria-description={
          title +
          (hasRegistry
            ? " / " +
              status +
              (registryItems.length ? " / " + count + "/" + registryItems.length : "")
            : "")
        }
        data-state={board?.state}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setSelected(registryTab);
          show(true);
        }}
      >
        <ListChecksIcon size={16} />
        {registryItems.length ? (
          <span>
            {count}/{registryItems.length}
          </span>
        ) : extra.length ? (
          <span>{extra.length}</span>
        ) : null}
      </button>
      {open ? (
        <WorkPanelFrame
          title={label}
          ru={ru}
          summary={summary}
          active={active}
          onClose={() => show(false)}
        >
          {extra.length > 0 || renderControls || team ? (
            <nav data-work-part="tabs" aria-label={ru ? "Панели" : "Panels"}>
              {[
                { id: registryTab, title: ru ? "Цели" : "Goals" },
                ...(renderControls ? [{ id: controlsTab, title: controlLabel }] : []),
                ...(team ? [{ id: teamTab, title: teamLabel }] : []),
                ...extra,
              ].map((p) => (
                <button
                  type="button"
                  key={p.id}
                  aria-label={p.title}
                  aria-pressed={p.id === tab}
                  onClick={() => {
                    setSelected(p.id);
                    setCustom(false);
                  }}
                >
                  {p.title}
                </button>
              ))}
            </nav>
          ) : null}
          {tab === teamTab ? (
            team
          ) : tab === controlsTab ? (
            renderControls?.(guidance, setGuidance)
          ) : (
            <>
              <section data-work-part="progress">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div data-work-part="caption">
                      {registry ? status : ru ? "Панель агента" : "Agent panel"}
                      {all.length > 0 ? (
                        <span>
                          {" "}
                          · {done} / {all.length}
                        </span>
                      ) : null}
                    </div>
                    {summary ? (
                      <strong>{summary}</strong>
                    ) : (
                      <strong data-work-part="none">{ru ? "Нет оценки" : "No estimate"}</strong>
                    )}
                  </div>
                  {editable && (all.length > done || planning) ? (
                    <button
                      data-work-part="run"
                      type="button"
                      aria-description={actionTitle}
                      disabled={pending || (!active && busy)}
                      onClick={() => void submit({ type: active ? "pause" : "resume" })}
                    >
                      {active ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
                      {active ? (ru ? "Пауза" : "Pause") : ru ? "Продолжить" : "Resume"}
                    </button>
                  ) : null}
                  {!registry && panel?.html && all.length > 0 ? (
                    <button data-work-part="run" type="button" onClick={() => setCustom(!custom)}>
                      {custom ? (ru ? "Задачи" : "Tasks") : ru ? "Виджет" : "Widget"}
                    </button>
                  ) : null}
                </div>
                {progress !== null ? (
                  <div
                    data-work-part="track"
                    role="progressbar"
                    aria-label={label}
                    aria-valuenow={progress}
                  >
                    <div style={{ width: progress + "%" }} />
                  </div>
                ) : null}
                {registry && board?.reason ? (
                  <p role="status" data-work-part="reason">
                    {boardReasons[board.reason][index]}
                  </p>
                ) : null}
                {planning ? (
                  <p role="status" data-work-part="reason">
                    {active
                      ? ru
                        ? "Модель составляет план задач…"
                        : "The model is planning the work…"
                      : ru
                        ? "План ещё не составлен."
                        : "The plan is still pending."}
                  </p>
                ) : null}
                {!registry && panel?.goal ? <p data-work-part="reason">{panel.goal}</p> : null}
                {registry && active && board?.mode === "project" ? (
                  <p data-work-part="reason">
                    {ru ? "Отслеживание без автозапуска" : "Tracking only"}
                  </p>
                ) : null}
              </section>
              {registry && all.length > 0 ? (
                <div data-work-part="filters">
                  {(["all", "open", "done", "blocked"] as const).map((f) => (
                    <button
                      type="button"
                      key={f}
                      aria-pressed={filter === f}
                      onClick={() => setFilter(f)}
                    >
                      {
                        {
                          all: ru ? "Все" : "All",
                          open: ru ? "Открыты" : "Open",
                          done: ru ? "Готово" : "Done",
                          blocked: ru ? "Ждут" : "Blocked",
                        }[f]
                      }
                      {f === "blocked" && blocked ? " " + blocked : null}
                    </button>
                  ))}
                  {editable && done > 0 ? (
                    <button
                      className="ml-auto"
                      type="button"
                      aria-label={ru ? "Убрать выполненные" : "Clear completed"}
                      onClick={() => setConfirm("*")}
                    >
                      <CheckCheckIcon size={16} />
                    </button>
                  ) : null}
                </div>
              ) : null}
              {confirm && editable ? (
                <div data-work-part="confirm">
                  <span className="truncate">
                    {confirm === "*"
                      ? ru
                        ? "Убрать выполненные?"
                        : "Clear completed?"
                      : ru
                        ? "Удалить цель?"
                        : "Remove goal?"}
                  </span>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      void submit(
                        confirm === "*" ? { type: "clearDone" } : { type: "remove", id: confirm },
                      )
                    }
                  >
                    {ru ? "Убрать" : "Remove"}
                  </button>
                  <button type="button" onClick={() => setConfirm(null)}>
                    {ru ? "Отмена" : "Cancel"}
                  </button>
                </div>
              ) : null}
              {!registry && panel?.html && (custom || !all.length) ? (
                <iframe
                  title={panel.title}
                  data-work-part="iframe"
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  srcDoc={interactiveHtmlDocument(panel.html)}
                />
              ) : (
                <div data-work-part="list">
                  {items.map((item) => (
                    <div key={item.id} data-work-part="item" data-state={item.state}>
                      <button
                        type="button"
                        disabled={!editable || pending || !stored.has(item.id)}
                        data-work-part="check"
                        aria-pressed={item.state === "done"}
                        aria-label={
                          (item.state === "done"
                            ? ru
                              ? "Вернуть в работу "
                              : "Reopen "
                            : ru
                              ? "Завершить "
                              : "Complete ") + item.title
                        }
                        onClick={() =>
                          void submit({
                            type: "set",
                            id: item.id,
                            state: item.state === "done" ? "queued" : "done",
                          })
                        }
                      >
                        {item.state === "done" ? <CheckIcon size={13} /> : <CircleIcon size={15} />}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div data-work-part="item-title">{item.title}</div>
                        <div data-work-part="meta">
                          {editable && stored.has(item.id) ? (
                            <label data-work-part="state">
                              {goalStatus[item.state][index]}
                              <ChevronDownIcon size={11} />
                              <select
                                value={item.state}
                                aria-label={(ru ? "Статус " : "Status ") + item.title}
                                disabled={pending}
                                onChange={(e) =>
                                  void submit({
                                    type: "set",
                                    id: item.id,
                                    state: e.target.value as typeof item.state,
                                  })
                                }
                              >
                                {Object.entries(goalStatus).map(([key, text]) => (
                                  <option key={key} value={key}>
                                    {text[index]}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : (
                            <span>{goalStatus[item.state][index]}</span>
                          )}
                          {item.progress !== null && item.state !== "done" ? (
                            <span>{percent(item.progress)}</span>
                          ) : null}
                        </div>
                        {item.evidence ? <p data-work-part="note">{item.evidence}</p> : null}
                      </div>
                      {editable && stored.has(item.id) ? (
                        <div data-work-part="tools">
                          <button
                            type="button"
                            data-work-part="icon"
                            aria-label={ru ? "Изменить" : "Edit"}
                            onClick={() => {
                              setDraft(item.title);
                              setEditing({ id: item.id, revision });
                              setError("");
                              setConfirm(null);
                              inputRef.current?.focus();
                            }}
                          >
                            <PencilIcon size={13} />
                          </button>
                          <button
                            type="button"
                            data-work-part="icon"
                            aria-label={ru ? "Удалить" : "Remove"}
                            onClick={() => setConfirm(item.id)}
                          >
                            <Trash2Icon size={13} />
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                  {!items.length && !planning ? (
                    <div data-work-part="empty">
                      <ListChecksIcon size={24} />
                      <b>
                        {all.length
                          ? ru
                            ? "Здесь пока пусто"
                            : "No matches"
                          : ru
                            ? "Что нужно сделать?"
                            : "What needs doing?"}
                      </b>
                      {!all.length && registry ? (
                        <span>
                          {ru
                            ? "Добавьте цель ниже или включите режим «До завершения». Новые задачи появятся здесь."
                            : "Add a goal below or enable Persistent in work modes to capture new requests."}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
              {next ? (
                <div data-work-part="next">
                  <b>{ru ? "Дальше" : "Next"}</b> {next}
                </div>
              ) : null}
              {error ? (
                <div className="mx-4 text-xs text-destructive" role="alert">
                  {error}
                </div>
              ) : null}
              {editable ? (
                <form
                  data-work-part="add"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const value = draft.trim();
                    if (value)
                      void submit(
                        editing
                          ? { type: "rename", id: editing.id, title: value }
                          : { type: "add", title: value },
                      );
                  }}
                >
                  <input
                    ref={inputRef}
                    value={draft}
                    maxLength={280}
                    onChange={(e) => setDraft(e.target.value)}
                    aria-label={
                      editing
                        ? ru
                          ? "Изменить цель"
                          : "Edit goal"
                        : ru
                          ? "Новая цель"
                          : "New goal"
                    }
                    placeholder={
                      editing
                        ? ru
                          ? "Изменить цель"
                          : "Edit goal"
                        : ru
                          ? "Добавить цель…"
                          : "Add a goal…"
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && (editing || draft)) {
                        event.preventDefault();
                        cancelEdit();
                      }
                    }}
                  />
                  {editing ? (
                    <button
                      type="button"
                      data-work-part="icon"
                      aria-label={ru ? "Отмена" : "Cancel"}
                      onClick={cancelEdit}
                    >
                      <XIcon size={14} />
                    </button>
                  ) : null}
                  <button
                    type="submit"
                    data-work-part="icon"
                    disabled={
                      pending || !draft.trim() || (!editing && all.length >= MAX_WORK_GOALS)
                    }
                    aria-label={
                      editing ? (ru ? "Сохранить" : "Save") : ru ? "Добавить цель" : "Add goal"
                    }
                  >
                    {editing ? <CheckIcon size={16} /> : <PlusIcon size={16} />}
                  </button>
                </form>
              ) : null}
            </>
          )}
        </WorkPanelFrame>
      ) : null}
    </>
  );
}
