import { useAtom } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type OrchestrationV2AppThread,
  type OrchestrationV2RunStatus,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { newMessageId, newThreadId } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { launchPeers, validAssignments, type PeerStatus } from "./peerTeam.logic";

type Receipt = { id: ThreadId; title: string; status: PeerStatus };
const teamAtom = Atom.family((_key: string) =>
  Atom.make<readonly Receipt[] | "busy" | null>(null).pipe(Atom.keepAlive),
);
const states = {
  unconfirmed: ["Создание не подтверждено", "Creation unconfirmed"],
  ready: ["Создан, без запуска", "Created, not started"],
  unknown: ["Проверь доставку", "Check delivery"],
  sent: ["Отправлено", "Sent"],
  queued: ["В очереди", "Queued"],
  preparing: ["Подготовка", "Preparing"],
  starting: ["Запуск", "Starting"],
  running: ["В работе", "Working"],
  waiting: ["Ожидает", "Waiting"],
  completed: ["Готово", "Completed"],
  interrupted: ["Остановлен", "Interrupted"],
  failed: ["Ошибка", "Failed"],
  cancelled: ["Отменён", "Cancelled"],
  rolled_back: ["Откачен", "Rolled back"],
} satisfies Record<PeerStatus | OrchestrationV2RunStatus, [string, string]>;

function PeerRow({
  receipt,
  threadRef,
  ru,
}: {
  receipt: Receipt;
  threadRef: ScopedThreadRef;
  ru: boolean;
}) {
  const ref = scopeThreadRef(threadRef.environmentId, receipt.id);
  const peer = useQuietThreadShell(ref);
  const navigate = useNavigate();
  const status = peer?.latestRun?.status ?? receipt.status;
  return (
    <button
      type="button"
      className="flex w-full items-center justify-between gap-2 rounded-lg border p-2 text-left hover:bg-accent disabled:opacity-70"
      disabled={!peer}
      onClick={() =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) })
      }
    >
      <span className="truncate">{peer?.title ?? receipt.title}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{states[status][ru ? 0 : 1]}</span>
    </button>
  );
}

export default function PeerTeam({
  thread,
  threadRef,
  ru,
}: {
  thread: OrchestrationV2AppThread;
  threadRef: ScopedThreadRef;
  ru: boolean;
}) {
  const [tasks, setTasks] = useState(["", ""]);
  const [report, setReport] = useState(false);
  const [team, setTeam] = useAtom(teamAtom(scopedThreadKey(threadRef)));
  const create = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });
  const send = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const { environmentId } = threadRef;
  const allow = () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const member = (index: number) => (ru ? "Агент " : "Agent ") + String.fromCharCode(65 + index);
  const start = async () => {
    if (team || !allow() || !validAssignments(tasks)) return;
    const peers = tasks.map((task, i) => ({ id: newThreadId(), task, title: member(i) }));
    const { projectId, modelSelection, runtimeMode, interactionMode, branch, worktreePath } =
      thread;
    setTeam("busy");
    const statuses = await launchPeers({
      peers,
      main: threadRef.threadId,
      ru,
      report,
      create: async ({ id, title }) =>
        allow() &&
        (
          await create({
            environmentId,
            input: {
              threadId: id,
              projectId,
              title,
              modelSelection,
              runtimeMode,
              interactionMode,
              branch,
              worktreePath,
            },
          })
        )._tag === "Success",
      send: async ({ id }, text) =>
        allow() &&
        (
          await send({
            environmentId,
            input: {
              threadId: id,
              message: { messageId: newMessageId(), role: "user", attachments: [], text },
              modelSelection,
              runtimeMode,
              interactionMode,
              dispatchMode: "auto",
              resendAfterSocketLoss: false,
            },
          })
        )._tag === "Success",
    });
    setTeam(peers.map(({ id, title }, i) => ({ id, title, status: statuses[i]! })));
    if (statuses.every((value) => value === "sent")) setTasks(["", ""]);
  };
  return (
    <section
      className="flex min-h-0 flex-col gap-3 overflow-y-auto p-3 text-xs"
      aria-label={ru ? "Команда агентов" : "Agent team"}
    >
      {team === "busy" ? (
        <div role="status">{ru ? "Создаю чаты…" : "Creating chats…"}</div>
      ) : team ? (
        <>
          {team.map((item) => (
            <PeerRow key={item.id} receipt={item} threadRef={threadRef} ru={ru} />
          ))}
          {team.some((item) => item.status !== "sent") && (
            <p role="alert">
              {ru
                ? "Не все запуски подтверждены. Проверь чаты до повторной отправки."
                : "Some starts were not confirmed. Check the chats before retrying."}
            </p>
          )}
          <button
            type="button"
            className="self-start underline"
            onClick={() => {
              setTasks(["", ""]);
              setTeam(null);
            }}
          >
            {ru ? "Новая команда" : "New team"}
          </button>
          <p className="text-muted-foreground">
            {ru
              ? "Чаты работают независимо. Открывай их для уточнений и остановки."
              : "Chats run independently. Open each chat to steer or stop it."}
          </p>
        </>
      ) : (
        <>
          <p className="break-words text-muted-foreground">
            {ru
              ? "Чаты используют одну папку и права этого чата. Раздели работу по файлам. Агенты с поддержкой инструментов Quazar Agents могут писать друг другу. Каждый запуск расходует лимит."
              : "These chats share this workspace and permissions. Split tasks by file. Agents with Quazar Agents tools can message one another. Each run uses quota."}
          </p>
          <strong className="break-all">
            {thread.modelSelection.instanceId} · {thread.modelSelection.model}
          </strong>
          {tasks.map((task, i) => (
            <label key={member(i)} className="grid gap-1">
              <span>{member(i)}</span>
              <textarea
                value={task}
                rows={2}
                maxLength={4000}
                className="min-h-12 w-full resize-y rounded-md border bg-background p-2"
                onChange={(event) =>
                  setTasks(tasks.map((old, j) => (i === j ? event.target.value : old)))
                }
                placeholder={ru ? "Отдельная задача" : "Distinct assignment"}
              />
            </label>
          ))}
          <div className="flex gap-4">
            {tasks.length < 4 && (
              <button type="button" className="underline" onClick={() => setTasks([...tasks, ""])}>
                {ru ? "+ Агент" : "+ Agent"}
              </button>
            )}
            {tasks.length > 2 && (
              <button
                type="button"
                className="underline"
                onClick={() => setTasks(tasks.slice(0, -1))}
              >
                {ru ? "Убрать последнего" : "Remove last"}
              </button>
            )}
          </div>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={report}
              onChange={(event) => setReport(event.target.checked)}
            />
            {ru
              ? "Передавать итоги в этот чат. Это может запустить новый ответ."
              : "Send results to this chat. This can start a new turn."}
          </label>
          <button
            type="button"
            disabled={!validAssignments(tasks)}
            className="rounded-lg bg-primary px-3 py-2 font-medium text-primary-foreground disabled:opacity-50"
            onClick={() => void start()}
          >
            {ru ? "Запустить чаты" : "Start chats"} · {tasks.length}
          </button>
        </>
      )}
    </section>
  );
}
