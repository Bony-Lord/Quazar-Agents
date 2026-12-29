import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  type EnvironmentId,
  type ModelReplyCheck,
  type ServerProvider,
} from "@t3tools/contracts";
import { useRef, useState } from "react";
import { uiFormat, uiText } from "~/i18n/uiText";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

const batchSize = 8;
const labels: Record<ModelReplyCheck["status"], string> = {
  available: "Available",
  auth: "Sign-in required",
  denied: "Unavailable",
  limited: "Model limit",
  quota: "Account limit",
  empty: "No answer text",
  unknown: "Could not verify",
};

export function ModelReplyCheckForm({
  ids,
  check,
}: {
  ids: readonly string[];
  check: (selected: string[]) => Promise<readonly ModelReplyCheck[] | undefined>;
}) {
  const [selection, select] = useState("batch:0");
  const [confirming, confirm] = useState(false);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<readonly ModelReplyCheck[] | null>();
  const locked = useRef(false);
  const start = selection.startsWith("batch:") ? Number(selection.slice(6)) : -1;
  const selected =
    start < 0 ? ids.filter((id) => id === selection.slice(6)) : ids.slice(start, start + batchSize);
  const submit = async () => {
    if (locked.current || !confirming || !selected.length) return;
    locked.current = true;
    setRunning(true);
    confirm(false);
    setResults(undefined);
    try {
      const checks = await check(selected);
      setResults(checks?.length ? checks : null);
    } catch {
      setResults(null);
    } finally {
      locked.current = false;
      setRunning(false);
    }
  };
  if (!ids.length) return null;
  return (
    <section className="mb-3 space-y-2 rounded-lg border border-border p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="h-8 min-w-0 flex-1 truncate rounded-md border border-border bg-background px-2 text-foreground"
          aria-label={uiText("Models to check")}
          value={selection}
          disabled={running || confirming}
          onChange={(event) => {
            select(event.target.value);
            setResults(undefined);
          }}
        >
          {Array.from({ length: Math.ceil(ids.length / batchSize) }, (_, i) => {
            const at = i * batchSize;
            return (
              <option key={at} value={"batch:" + at}>
                {uiFormat("Models {0}–{1} of {2}", [
                  at + 1,
                  Math.min(ids.length, at + batchSize),
                  ids.length,
                ])}
              </option>
            );
          })}
          {ids.map((id) => (
            <option key={id} value={"model:" + id}>
              {id}
            </option>
          ))}
        </select>
        {!confirming ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={running || selected.length === 0}
            onClick={() => confirm(true)}
          >
            {uiText(running ? "Checking replies…" : "Check replies")}
          </Button>
        ) : null}
      </div>
      {confirming ? (
        <div className="space-y-2">
          <p>
            {uiFormat(
              "Each model will receive a short test, without chat history. Your provider may charge for {0} requests.",
              [selected.length],
            )}
          </p>
          <p className="break-words text-muted-foreground [overflow-wrap:anywhere]">
            {selected.join(" · ")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => void submit()}>
              {uiText("Send test requests")}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => confirm(false)}>
              {uiText("Cancel")}
            </Button>
          </div>
        </div>
      ) : null}
      <div role="status">
        {results === null ? (
          <p>{uiText("Could not check replies. Refresh this account and try again.")}</p>
        ) : results ? (
          selected.map((id) => {
            const reply = results.find((row) => row.id === id);
            return (
              <div key={id} className="flex justify-between gap-2 py-0.5">
                <span className="min-w-0 [overflow-wrap:anywhere]">{id}</span>
                <span
                  className={
                    reply?.status === "available"
                      ? "shrink-0 text-success"
                      : "shrink-0 text-muted-foreground"
                  }
                >
                  {uiText(reply ? labels[reply.status] : "Not checked")}
                </span>
              </div>
            );
          })
        ) : null}
      </div>
    </section>
  );
}

export function ModelReplyChecks({
  environmentId,
  provider,
}: {
  environmentId: EnvironmentId;
  provider: ServerProvider;
}) {
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const manage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  if (!read || !operate || !manage || !provider.enabled) return null;
  const ids = provider.models
    .filter((model) => model.access !== undefined)
    .map((model) => model.slug);
  return (
    <ModelReplyCheckForm
      key={JSON.stringify([environmentId, provider.instanceId, ids])}
      ids={ids}
      check={async (checkModelIds) => {
        const result = await refresh({
          environmentId,
          input: { instanceId: provider.instanceId, checkModelIds },
        });
        return result._tag === "Success" ? result.value.modelChecks : undefined;
      }}
    />
  );
}
