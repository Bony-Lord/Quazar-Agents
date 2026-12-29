import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useState } from "react";

import { useVisibleThreadShells } from "../../state/entities";
import { threadEnvironment, useEnvironmentThread } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { historyExcerpt, historyFileLimit } from "./ProfileHistory.logic";

type Props = {
  environmentId: EnvironmentId;
  ru: boolean;
  noteSpace: number;
  canAttach: boolean;
  append: (value: string) => void;
  attach: (file: File) => void;
};

export default function ProfileHistory(props: Props) {
  const { environmentId, ru } = props;
  const [query, setQuery] = useState("");
  const [threadId, setThreadId] = useState<ThreadId | null>(null);
  const title = query.trim().toLowerCase();
  const threads = useVisibleThreadShells()
    .filter(
      (row) =>
        row.environmentId === environmentId &&
        row.archivedAt === null &&
        row.lineage.relationshipToParent !== "subagent" &&
        row.title.toLowerCase().includes(title),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const selected = threads.find((row) => row.id === threadId);
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border p-3 text-xs">
      <label>
        {ru ? "Найти чат на этом компьютере" : "Find a chat on this machine"}
        <Input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setThreadId(null);
          }}
        />
      </label>
      <label className="min-w-0">
        {ru ? "Диалог" : "Conversation"}
        <select
          className="block h-8 w-full truncate rounded-md border bg-background px-2"
          value={selected?.id ?? ""}
          onChange={(event) =>
            setThreadId(threads.find((row) => row.id === event.target.value)?.id ?? null)
          }
        >
          <option value="">
            {threads.length
              ? ru
                ? "Выбери чат"
                : "Choose chat"
              : ru
                ? "Нет совпадений"
                : "No matches"}
          </option>
          {threads.slice(0, 100).map((row) => (
            <option key={row.id} value={row.id}>
              {row.title} · {row.updatedAt.slice(0, 10)}
            </option>
          ))}
        </select>
      </label>
      {threads.length > 100 && (
        <p>
          {ru
            ? "Показаны 100 последних. Для остальных уточни поиск."
            : "Showing 100 recent chats. Refine the search to see others."}
        </p>
      )}
      {selected && <HistorySelection key={selected.id} {...props} threadId={selected.id} />}
    </div>
  );
}

function HistorySelection({
  environmentId,
  threadId,
  ru,
  ...actions
}: Props & { threadId: ThreadId }) {
  const t = (a: string, b: string) => (ru ? a : b);
  const [limit, setLimit] = useState(12);
  const [includeGoals, setIncludeGoals] = useState(false);
  const [draft, setDraft] = useState<ReturnType<typeof historyExcerpt>>();
  const state = useEnvironmentThread(environmentId, threadId);
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier history for profile transfer",
    reportFailure: false,
  });
  const projection = Option.getOrUndefined(state.data);
  if (state.status === "deleted" || Option.isSome(state.error)) {
    return <p role="alert">{t("Не удалось открыть чат.", "Could not open this chat.")}</p>;
  }
  if (!projection || state.status !== "live")
    return <p role="status">{t("Загружаю чат…", "Loading chat…")}</p>;
  if (draft)
    return <HistoryReview ru={ru} {...actions} initial={draft} reset={() => setDraft(undefined)} />;
  const goals = projection.thread.workGoals;
  return (
    <>
      <label>
        {t("Сообщения", "Messages")}
        <select
          className="ml-2 h-8 rounded-md border bg-background px-2"
          value={limit}
          onChange={(event) => setLimit(Number(event.target.value))}
        >
          {[4, 12, 50].map((n) => (
            <option key={n} value={n}>
              {t("Последние", "Last")} {n}
            </option>
          ))}
          <option value={-1}>{t("Все загруженные", "All loaded")}</option>
        </select>
      </label>
      {goals?.items.length ? (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={includeGoals}
            onChange={(event) => setIncludeGoals(event.target.checked)}
          />
          {t("Добавить цели и следующий шаг", "Include goals and next step")}
        </label>
      ) : null}
      {state.history.hasMoreHistory && (
        <Button
          size="sm"
          variant="outline"
          disabled={state.history.loading}
          onClick={() => void loadEarlier({ environmentId, input: { threadId } })}
        >
          {t("Загрузить предыдущие сообщения", "Load earlier messages")}
        </Button>
      )}
      {state.history.error && (
        <p role="alert">
          {t("Не удалось загрузить часть истории.", "Could not load part of the history.")}
        </p>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={state.history.loading}
        onClick={() => {
          const excerpt = historyExcerpt(
            projection.messages,
            includeGoals ? (goals ?? undefined) : undefined,
            limit < 0 ? Infinity : limit,
            ru,
          );
          setDraft({ ...excerpt, limited: excerpt.limited || state.history.hasMoreHistory });
        }}
      >
        {t("Просмотреть перед переносом", "Review before transfer")}
      </Button>
    </>
  );
}

function HistoryReview({
  initial,
  reset,
  ru,
  noteSpace,
  canAttach,
  append,
  attach,
}: Omit<Props, "environmentId"> & {
  initial: ReturnType<typeof historyExcerpt>;
  reset: () => void;
}) {
  const [text, setText] = useState(initial.text);
  const bytes = new TextEncoder().encode(text).length;
  const t = (a: string, b: string) => (ru ? a : b);
  return (
    <>
      <p>
        {t("Реплик", "Messages")} · {initial.count}.{" "}
        {t(
          "Пропущено из-за размера или возможных секретов",
          "Skipped for size or potential secrets",
        )}{" "}
        · {initial.skipped}.
      </p>
      {initial.limited && (
        <p role="status">
          {t(
            "Включена только последняя часть чата.",
            "Only the latest part of the chat is included.",
          )}
        </p>
      )}
      <label>
        {t(
          "Проверь и убери личные данные. Вложения не включены.",
          "Review and remove private information. Attachments are excluded.",
        )}
        <Textarea
          rows={7}
          maxLength={historyFileLimit}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <p>
        {text.length} / {noteSpace}{" "}
        {t("символов для контекста", "characters available for context")} ·{" "}
        {Math.ceil(bytes / 1024)} / 256 {t("КиБ для файла", "KiB for a file")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={reset}>
          {t("Назад", "Back")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!text.trim() || text.length > noteSpace}
          onClick={() => append(text)}
        >
          {t("Добавить к контексту", "Append to context")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAttach || !text.trim() || bytes > historyFileLimit}
          onClick={() => attach(new File([text], "QAgents-history.txt", { type: "text/plain" }))}
        >
          {t("Приложить файлом", "Attach as file")}
        </Button>
      </div>
      {!canAttach && (
        <p>
          {t(
            "В архиве уже есть файл. Удали его, чтобы приложить историю.",
            "Remove the existing file before attaching history.",
          )}
        </p>
      )}
    </>
  );
}
