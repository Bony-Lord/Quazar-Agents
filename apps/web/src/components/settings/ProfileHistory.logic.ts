import type { OrchestrationV2ConversationMessage, WorkGoals } from "@t3tools/contracts";

import { stripWorkProfile } from "@t3tools/shared/workGoals";

type Entry = Pick<
  OrchestrationV2ConversationMessage,
  | "role"
  | "text"
  | "streaming"
  | "notification"
  | "workflowScript"
  | "idleCompaction"
  | "senderThreadId"
  | "linkedSender"
  | "delegatedCompletion"
  | "scheduledTaskId"
>;

export const historyFileLimit = 256 * 1024;
const encode = new TextEncoder();
const unsafeText =
  /(?:\b(?:sk-[\w-]{8,}|gh[pousr]_|github_pat_|AKIA[A-Z\d]{16}|eyJ[\w-]{10,}\.)|-----BEGIN [\w ]*PRIVATE KEY-----|:\/\/[^\s/?#@]+@|\b(?:bearer|basic)\s+[\w+/=.-]{8,}|(?:password|passwd|passphrase|пароль|secret|token|authorization|cookie|api[_-]?key)["']?\s*[:=]|<(?:qagents_work_profile|mt_work_profile|environment_context|system_instruction|developer_instructions)\b|\0)/iu;

const stateNames = {
  done: "Готово",
  queued: "В очереди",
  working: "В работе",
  blocked: "Приостановлено",
};

export function historyExcerpt(
  messages: readonly Entry[],
  goals: Pick<WorkGoals, "items" | "next"> | undefined,
  limit: number,
  ru: boolean,
) {
  let skipped = 0;
  let count = 0;
  let limited = false;
  let bytes = 0;
  const lines: string[] = [];
  const appendGoal = (prefix: string, value: string) => {
    if (unsafeText.test(value)) {
      skipped++;
      return;
    }
    const line = prefix + value;
    const length =
      (lines.length ? 1 : 0) +
      (line.length > historyFileLimit ? line.length : encode.encode(line).length);
    if (bytes + length > historyFileLimit) {
      limited = true;
      skipped++;
      return;
    }
    lines.push(line);
    bytes += length;
  };
  if (goals) {
    for (const item of goals.items) {
      appendGoal("- [" + (ru ? stateNames[item.state] : item.state) + "] ", item.title);
    }
    if (goals.next) {
      appendGoal(ru ? "Следующий шаг · " : "Next step · ", goals.next);
    }
  }
  const header = lines.join("\n");
  const entries: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (
      m.role === "system" ||
      m.streaming ||
      m.notification ||
      m.workflowScript ||
      m.idleCompaction ||
      m.senderThreadId ||
      m.linkedSender ||
      m.delegatedCompletion ||
      m.scheduledTaskId ||
      !m.text.trim()
    )
      continue;
    if (count >= limit) {
      limited = true;
      break;
    }
    // Never cut a message in the middle or include private fragments around a redaction.
    const text =
      m.text.length > historyFileLimit
        ? ""
        : (m.role === "user" ? stripWorkProfile(m.text) : m.text).trim();
    if (!text || unsafeText.test(text)) {
      skipped++;
      continue;
    }
    const label =
      m.role === "assistant" ? (ru ? "Ассистент" : "Assistant") : ru ? "Пользователь" : "User";
    const line = label + "\n" + text;
    const length = encode.encode(line).length + (bytes ? 2 : 0);
    if (bytes + length > historyFileLimit) {
      limited = true;
      break;
    }
    entries.push(line);
    bytes += length;
    count++;
  }
  return {
    text: [header, ...entries.reverse()].filter(Boolean).join("\n\n"),
    count,
    skipped,
    limited,
  };
}
