import type { ThreadId } from "@t3tools/contracts";

export interface PeerAssignment {
  readonly id: ThreadId;
  readonly title: string;
  readonly task: string;
}

export type PeerStatus = "unconfirmed" | "ready" | "sent" | "unknown";

export function validAssignments(tasks: readonly string[]) {
  const clean = new Set(tasks.map((task) => task.trim().replace(/\s+/gu, " ").toLowerCase()));
  return tasks.length >= 2 && tasks.length <= 4 && clean.size === tasks.length && !clean.has("");
}

function brief(
  own: PeerAssignment,
  peers: readonly PeerAssignment[],
  main: ThreadId,
  report: boolean,
  ru: boolean,
) {
  // IDs are routing data. A peer only receives the work assigned to it.
  const roster = JSON.stringify({
    self: own.id,
    main,
    peers: peers
      .filter((peer) => peer.id !== own.id)
      .map((peer) => ({ id: peer.id, title: peer.title })),
  });
  const instructions = ru
    ? "Работай как равноправный участник команды Quazar Agents в общей папке. Выполняй только свою задачу. Не создавай агентов и не перезаписывай чужие изменения. Если доступен t3_thread_send, можно отправить участнику из списка необходимое уточнение или результат (mode: auto). Не отвечай на простое подтверждение и не пересылай сообщения по кругу. Не передавай секреты или переписку. Если отправка недоступна, оставь результат здесь."
    : "Work as an equal Quazar Agents teammate in a shared workspace. Only do your assignment. Do not start agents or overwrite others’ work. If t3_thread_send is available, you may send a necessary question or finding to a listed peer (mode: auto). Do not acknowledge acknowledgements or relay messages in a loop. Keep secrets and chat history private. If sending is unavailable, leave the result here.";
  const delivery = report
    ? ru
      ? "Один раз передай короткий проверенный итог в основной чат main через t3_thread_send, если доступно."
      : "Use t3_thread_send if available to send one concise verified result to main."
    : ru
      ? "Не пиши в основной чат main."
      : "Do not send messages to main.";
  return [instructions, delivery, roster, "", own.task.trim()].join("\n");
}

export async function launchPeers(input: {
  readonly peers: readonly PeerAssignment[];
  readonly main: ThreadId;
  readonly report: boolean;
  readonly ru: boolean;
  readonly create: (peer: PeerAssignment) => Promise<boolean>;
  readonly send: (peer: PeerAssignment, message: string) => Promise<boolean>;
}) {
  const { peers, main } = input;
  if (
    !validAssignments(peers.map((peer) => peer.task)) ||
    new Set([main, ...peers.map((peer) => peer.id)]).size !== peers.length + 1
  )
    throw new Error("Invalid peer group");
  // Resolve every address before any turn can send to it. Do not resubmit on
  // a lost receipt. The user can open every confirmed chat to recover.
  const created = await Promise.allSettled(peers.map(async (peer) => input.create(peer)));
  const status: PeerStatus[] = created.map((result) =>
    result.status === "fulfilled" && result.value ? "ready" : "unconfirmed",
  );
  if (status.includes("unconfirmed")) return status;
  const sent = await Promise.allSettled(
    peers.map(async (peer) => input.send(peer, brief(peer, peers, main, input.report, input.ru))),
  );
  return sent.map((result): PeerStatus =>
    result.status === "fulfilled" && result.value ? "sent" : "unknown",
  );
}
