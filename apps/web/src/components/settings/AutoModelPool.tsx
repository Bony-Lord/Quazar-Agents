import { useState } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { isWebChatInstance, type ServerProvider, type ServerSettings } from "@t3tools/contracts";
import { indexAutoModelPool, isAutoModelCandidate } from "@t3tools/shared/smartModelRouting";
import { isLimitAccountVisible } from "@t3tools/shared/usageLimits";

type Pool = NonNullable<ServerSettings["autoModelPool"]>;
type Props = {
  providers: readonly ServerProvider[];
  settings: Pick<ServerSettings, "providerInstances" | "autoModelPool">;
  disabled: boolean;
  onChange: (patch: { autoModelPool: Pool }) => void;
};

const PAGE_SIZE = 80;
const EMPTY_POOL: Pool = [];

export function AutoModelPool({ providers, settings, disabled, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const pool = settings.autoModelPool ?? EMPTY_POOL;
  const selected = indexAutoModelPool(pool);
  const remove = (id: string, slug: string) =>
    onChange({ autoModelPool: pool.filter((p) => p.instanceId !== id || p.model !== slug) });
  const accounts = new Map(
    providers
      .filter((p) => isLimitAccountVisible(p) && !settings.providerInstances[p.instanceId]?.hidden)
      .map((p) => [p.instanceId, p]),
  );
  const search = query.trim().toLowerCase();
  // Avoid mounting or even filtering long model catalogs in a closed settings section.
  const groups = [];
  let matches = 0;
  if (open) {
    for (const provider of accounts.values()) {
      const accountMatches =
        !search ||
        provider.instanceId.toLowerCase().includes(search) ||
        provider.displayName?.toLowerCase().includes(search);
      const models = [];
      for (const model of provider.models) {
        if (!isAutoModelCandidate(model)) continue;
        if (
          !accountMatches &&
          !model.name.toLowerCase().includes(search) &&
          !model.slug.toLowerCase().includes(search)
        )
          continue;
        if (++matches <= visibleCount) models.push(model);
      }
      if (models.length) groups.push({ provider, models });
    }
  }

  return (
    <div className="grid min-w-0 gap-2 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Auto model pool</strong>
        <button
          type="button"
          className="rounded border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
          disabled={disabled || !pool.length}
          onClick={() => onChange({ autoModelPool: [] })}
        >
          Use all eligible models
        </button>
      </div>
      <p className="text-xs text-muted-foreground">
        Select one model or a pool. An empty list allows all eligible models. Project permissions,
        roles and limits still apply.
      </p>
      {pool.length > 0 && (
        <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
          {pool.map(({ instanceId, model }) => {
            const provider = accounts.get(instanceId);
            return (
              <button
                type="button"
                key={JSON.stringify([instanceId, model])}
                className="max-w-full truncate rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-xs hover:bg-primary/20 disabled:opacity-50"
                disabled={disabled}
                onClick={() => remove(instanceId, model)}
              >
                <span className="sr-only">Remove from pool</span>{" "}
                {provider?.displayName ?? instanceId} · {model} <span aria-hidden="true">×</span>
              </button>
            );
          })}
        </div>
      )}
      <details
        className="min-w-0 rounded-md border border-border p-2"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer">
          <span>Choose accounts and models</span> · {pool.length}
        </summary>
        {open && (
          <>
            <input
              type="search"
              className="my-2 h-8 w-full rounded border border-border bg-background px-2"
              placeholder="Search accounts and models"
              aria-label="Search accounts and models"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setVisibleCount(PAGE_SIZE);
              }}
            />
            {pool.length >= 256 && (
              <p className="pb-2 text-xs text-muted-foreground" role="status">
                Pool limit reached. Remove a model to add another.
              </p>
            )}
            <div className="max-h-60 overflow-y-auto">
              {groups.length === 0 && (
                <p className="p-2 text-xs text-muted-foreground" role="status">
                  No matches found.
                </p>
              )}
              {groups.map(({ provider, models }) => {
                const { instanceId } = provider;
                const config = settings.providerInstances[instanceId];
                const helperOnly =
                  config?.routingRole === "assistant" ||
                  (provider.driver === "acpRegistry" && isWebChatInstance(instanceId));
                return (
                  <fieldset key={instanceId} className="mb-2 min-w-0">
                    <legend className="break-all text-xs font-medium text-muted-foreground">
                      {provider.displayName && provider.displayName !== instanceId && (
                        <>{provider.displayName} · </>
                      )}
                      {instanceId}
                    </legend>
                    {models.map((m) => {
                      const checked = selected.get(instanceId)?.has(m.slug) ?? false;
                      const restricted =
                        config?.routingRole === "excluded" ||
                        config?.accountTier === "paid-api" ||
                        m.supportsTextGeneration === false;
                      const unavailable =
                        !provider.enabled ||
                        !provider.installed ||
                        provider.status !== "ready" ||
                        provider.auth.status !== "authenticated" ||
                        m.access === "limited" ||
                        m.access === "denied" ||
                        config?.freeAccountPaused;
                      return (
                        <label
                          key={m.slug}
                          className="flex min-w-0 cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-muted"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled || (!checked && (restricted || pool.length >= 256))}
                            onChange={() =>
                              checked
                                ? remove(instanceId, m.slug)
                                : onChange({
                                    autoModelPool: [...pool, { instanceId, model: m.slug }],
                                  })
                            }
                          />
                          <Tooltip>
                            <TooltipTrigger render={<span className="min-w-0 flex-1 truncate" />}>
                              {m.name || m.slug}
                            </TooltipTrigger>
                            <TooltipPopup>{m.slug}</TooltipPopup>
                          </Tooltip>{" "}
                          {restricted ? (
                            <span className="text-xs text-muted-foreground">
                              Excluded from Auto
                            </span>
                          ) : unavailable ? (
                            <span className="text-xs text-muted-foreground">
                              Currently unavailable
                            </span>
                          ) : helperOnly ? (
                            <span className="text-xs text-muted-foreground">Text helpers only</span>
                          ) : null}
                        </label>
                      );
                    })}
                  </fieldset>
                );
              })}
              {matches > visibleCount && (
                <button
                  type="button"
                  className="w-full rounded border border-border p-1.5 text-xs hover:bg-muted"
                  onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
                >
                  <span>Show more models</span> · {matches - visibleCount}
                </button>
              )}
            </div>
          </>
        )}
      </details>
    </div>
  );
}
