import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { estimateDelegatedQuota } from "@t3tools/shared/delegatedQuota";
import { Link } from "@tanstack/react-router";
import {
  exhaustedUsageWindow,
  freshUsageWindows,
  usageAccountIds,
  providerUsageDisplaySource,
  usageWindowApplies,
} from "@t3tools/shared/usageLimits";
import { useState } from "react";
import { flushSync } from "react-dom";
import {
  isSmartModel,
  routingObservations,
  quotaForecastForModel,
  quotaForRoute,
} from "@t3tools/shared/smartModelRouting";
import {
  CODEX_LIMITS_REFRESH_INTERVAL_MS,
  canRefreshCodexLimits,
  refreshUsageLimits,
} from "@t3tools/client-runtime/state/usage";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { CodexUsageSignInDialog } from "../settings/CodexUsageSignInDialog";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useQuietThreadShell, useThreadProjection } from "../../state/entities";
import { useComposerDraftModelState, useComposerDraftStore } from "../../composerDraftStore";
import { threadHasStarted } from "../../lib/chatThreadActions";
import { selectedUsageModel } from "./QuickUsageLimits.logic";
import {
  buildUsageRing,
  stepUsageRingSelection,
  usageWindowPercentLabel,
} from "./QuickUsageLimits.ring";

export function QuickUsageLimits({ onOpenUsage }: { readonly onOpenUsage: () => void }) {
  const minute = useNowMinute();
  const [openedAt, setOpenedAt] = useState(0);
  const now = Math.max(Date.parse(minute + "Z"), openedAt);
  const [open, setOpen] = useState(false);
  const [quotaLogin, setQuotaLogin] = useState<{
    environmentId: EnvironmentId;
    managed: ServerProvider;
  } | null>(null);
  const [segment, setSegment] = useState<string | null>(null);
  const target = useThreadRouteTarget();
  const threadRef = target?.kind === "server" ? target.threadRef : null;
  const thread = useQuietThreadShell(threadRef);
  const detail = useThreadProjection(threadRef);
  const activeRun = detail?.projection.runs.find((run) => run.id === thread?.runtime?.activeRunId);
  const runIsActive =
    activeRun !== undefined &&
    ["preparing", "queued", "starting", "running", "waiting"].includes(activeRun.status);
  const draftTarget = target?.kind === "draft" ? target.draftId : threadRef;
  const draft = useComposerDraftModelState(draftTarget);
  const draftEnvironmentId = useComposerDraftStore((state) =>
    target?.kind === "draft" ? state.getDraftThread(target.draftId)?.environmentId : undefined,
  );
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const selection = selectedUsageModel(
    draft,
    detail?.projection.thread.modelSelection ?? thread?.modelSelection,
    threadHasStarted(thread),
    activeRun?.modelSelection,
    runIsActive,
  );
  const environmentId = draftEnvironmentId ?? threadRef?.environmentId;
  const automatic = selection !== undefined && isSmartModel(selection.model);
  const providers = environmentId
    ? presentations.get(environmentId)?.serverConfig?.providers
    : undefined;
  const provider =
    selection && !automatic
      ? providers?.find(
          (entry) => entry.instanceId === selection.instanceId && entry.enabled && entry.installed,
        )
      : undefined;
  const source = providerUsageDisplaySource(provider, providers ?? []);
  const limits = source?.usageLimits;
  const accountEstimate =
    open && provider && selection
      ? quotaForecastForModel(provider, selection.model, now, source)
      : null;
  const helperEstimate =
    open && provider && selection && !accountEstimate
      ? estimateDelegatedQuota(
          detail?.projection.subagents ?? [],
          provider,
          selection.model,
          now,
          false,
        )
      : null;
  const ids =
    open && provider && !accountEstimate ? usageAccountIds(providers ?? [], provider) : null;
  const primaryEstimate =
    ids && selection && detail && provider
      ? quotaForRoute(
          routingObservations(detail.projection, now, providers).filter((entry) =>
            ids.has(entry.instanceId),
          ),
          selection.model,
          now,
          { provider, source },
        )
      : null;
  const estimate =
    accountEstimate ??
    (primaryEstimate && (primaryEstimate.cycles > 0 || primaryEstimate.retryAt !== null)
      ? primaryEstimate
      : helperEstimate);
  const hasFreshUsage = !!selection && freshUsageWindows(source, selection.model, now).length > 0;
  const estimatedRetry =
    estimate?.retryAt !== null && estimate?.retryAt !== undefined && estimate.retryAt > now
      ? new Date(estimate.retryAt).toLocaleString("ru-RU", { hour: "2-digit", minute: "2-digit" })
      : null;
  const ring = buildUsageRing(
    (limits?.windows ?? []).filter(
      (window) => !selection || usageWindowApplies(window, selection.model),
    ),
    now,
  );
  const windows = ring.windows;
  const exhausted = exhaustedUsageWindow(source, now, selection?.model) !== undefined;
  const ringDescription = exhausted ? `Лимит исчерпан. ${ring.description}` : ring.description;
  const selectedDivision =
    segment === null ? undefined : ring.divisions.find((division) => division.id === segment);
  const name =
    provider?.displayName ??
    (provider?.driver === "codex" ? "Codex" : provider?.driver) ??
    (automatic ? "Авто · все провайдеры" : "Лимиты");
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const canRefresh =
    !!environmentId &&
    !!source &&
    presentations.get(environmentId)?.connection.phase === "connected";
  const liveCodex = canRefreshCodexLimits(source);
  const refreshCurrentLimits = () => {
    if (!canRefresh || !environmentId || !source) return;
    void refreshUsageLimits(
      environmentId,
      () => refreshProviders({ environmentId, input: { instanceId: source.instanceId } }),
      true,
      liveCodex ? source.instanceId : undefined,
    ).catch(() => {});
  };
  useLiveRefresh(
    () => {
      if (document.visibilityState === "visible") refreshCurrentLimits();
    },
    {
      enabled: canRefresh && liveCodex,
      key: JSON.stringify(["quick-codex-limits", environmentId, source?.instanceId]),
      intervalMs: CODEX_LIMITS_REFRESH_INTERVAL_MS,
      refreshOnShow: true,
    },
  );
  const refresh = (open: boolean) => {
    setOpen(open);
    if (!open) return;
    setOpenedAt(() => Date.now());
    refreshCurrentLimits();
  };
  return (
    <SidebarMenuItem className="shrink-0">
      <Popover open={open} onOpenChange={refresh}>
        <Tooltip disabled={open}>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <SidebarMenuButton
                    size="icon"
                    className="overflow-visible"
                    aria-label={`Лимиты · ${name}`}
                    aria-description={ringDescription}
                    onBlur={() => setSegment(null)}
                    onPointerLeave={() => setSegment(null)}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                      const next = stepUsageRingSelection(
                        ring.divisions.map((division) => division.id),
                        segment,
                        event.key,
                      );
                      if (next === null) return;
                      event.preventDefault();
                      setSegment(next);
                    }}
                  >
                    <svg
                      className={`${ring.layout.size} overflow-visible`}
                      viewBox="0 0 36 36"
                      fill="none"
                      aria-hidden
                    >
                      {exhausted ? (
                        <circle
                          cx="18"
                          cy="18"
                          r={ring.layout.radius}
                          stroke="currentColor"
                          strokeWidth={ring.layout.strokeWidth}
                          className="text-warning"
                        />
                      ) : (
                        ring.divisions.map((division) => {
                          const hovered = segment === division.id && !open;
                          return (
                            <g key={division.id} transform={`rotate(${division.rotation} 18 18)`}>
                              <circle
                                cx="18"
                                cy="18"
                                r={ring.layout.radius}
                                pathLength="100"
                                stroke="transparent"
                                strokeWidth="11"
                                strokeDasharray={division.trackDasharray}
                                onPointerEnter={() => setSegment(division.id)}
                                onPointerLeave={() =>
                                  setSegment((current) =>
                                    current === division.id ? null : current,
                                  )
                                }
                              />
                              <g className="pointer-events-none transition-opacity duration-150 motion-reduce:transition-none">
                                <circle
                                  cx="18"
                                  cy="18"
                                  r={ring.layout.radius}
                                  pathLength="100"
                                  stroke="currentColor"
                                  strokeWidth={ring.layout.strokeWidth}
                                  strokeLinecap="round"
                                  strokeDasharray={division.trackDasharray}
                                  opacity={hovered ? 0.5 : 0.3}
                                />
                                {division.fillDasharray ? (
                                  <circle
                                    cx="18"
                                    cy="18"
                                    r={ring.layout.radius}
                                    pathLength="100"
                                    stroke="currentColor"
                                    strokeWidth={ring.layout.strokeWidth}
                                    strokeLinecap="round"
                                    strokeDasharray={division.fillDasharray}
                                  />
                                ) : null}
                              </g>
                            </g>
                          );
                        })
                      )}
                      {exhausted || !ring.hasKnownValues ? (
                        <text
                          x="18"
                          y="23"
                          textAnchor="middle"
                          fill="currentColor"
                          className={
                            exhausted
                              ? "text-base font-bold text-warning"
                              : "text-base font-semibold"
                          }
                        >
                          {exhausted ? "!" : "?"}
                        </text>
                      ) : (
                        <path
                          d="M18 13.5 L22.5 18 L18 22.5 L13.5 18 Z"
                          fill="currentColor"
                          opacity="0.8"
                        />
                      )}
                    </svg>
                  </SidebarMenuButton>
                }
              />
            }
          />
          <TooltipPopup side="top">
            {selectedDivision
              ? selectedDivision.summary
              : exhausted
                ? "Лимит исчерпан"
                : ring.summary}
          </TooltipPopup>
        </Tooltip>
        {open ? (
          <PopoverPopup side="top" align="start" width="md" aria-label="Лимиты аккаунта">
            <div className="space-y-1 text-xs">
              <div className="flex items-center gap-2 text-sm font-medium">
                {provider ? (
                  <ProviderInstanceIcon
                    driverKind={provider.driver}
                    displayName={name}
                    size="compact"
                  />
                ) : null}
                {name}
              </div>
              {selection ? (
                <div className="break-all text-muted-foreground">{selection.model}</div>
              ) : null}
              {provider?.auth.email ? (
                <div className="text-muted-foreground">{provider.auth.email}</div>
              ) : null}
              {source !== provider ? (
                <div className="text-muted-foreground">
                  Источник лимитов: {source?.displayName ?? "Codex"}
                </div>
              ) : null}
              {runIsActive &&
              activeRun &&
              activeRun.modelSelection.instanceId !== selection?.instanceId ? (
                <div className="text-muted-foreground">
                  Текущий запуск:{" "}
                  {providers?.find(
                    (entry) => entry.instanceId === activeRun.modelSelection.instanceId,
                  )?.displayName ?? activeRun.modelSelection.instanceId}
                </div>
              ) : null}
              {windows.length === 0 ? (
                <div>
                  {automatic
                    ? "Авто выберет модель при отправке запроса."
                    : provider?.auth.subscriptionSharing
                      ? "MT Code пока не получил числовые лимиты для этого аккаунта."
                      : "Провайдер не передаёт числовые лимиты."}
                </div>
              ) : (
                windows.map((window) => (
                  <div key={window.id}>
                    <div>
                      {window.kind === "weekly"
                        ? "Недельный лимит"
                        : window.kind === "session"
                          ? window.windowDurationMins === 300
                            ? "5 часов"
                            : "Сессия"
                          : window.label}
                      {window.observedUntil === undefined
                        ? `: осталось ${usageWindowPercentLabel(window)}`
                        : ": лимит исчерпан"}
                    </div>
                    {window.resetsAt && Number.isFinite(Date.parse(window.resetsAt)) ? (
                      <div className="text-muted-foreground">
                        Сброс:{" "}
                        {new Date(window.resetsAt).toLocaleString("ru-RU", {
                          day: "numeric",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </div>
                    ) : null}
                  </div>
                ))
              )}
              {estimate && !hasFreshUsage && !exhausted ? (
                <div className="space-y-1 border-t border-border pt-2 text-muted-foreground">
                  <div>
                    {accountEstimate
                      ? "Оценка по всем чатам аккаунта за 7 дней"
                      : estimate === primaryEstimate
                        ? "Оценка по запросам в этом чате"
                        : "Оценка по помощникам в этом чате"}
                  </div>
                  {estimate.remaining !== null ? (
                    <div>
                      Осталось ≈ {estimate.remaining} запусков ·{" "}
                      {estimate.basis === "tokens" ? "по расходу токенов" : "по числу запросов"} ·
                      циклов: {estimate.cycles}
                      {estimate.remaining <= 1 ? (
                        <div className="text-warning">Высокий риск исчерпания лимита</div>
                      ) : null}
                    </div>
                  ) : (
                    <div>
                      {estimatedRetry
                        ? "Провайдер сообщил о лимите."
                        : estimate.retryAt !== null
                          ? "Восстановление ещё не подтверждено."
                          : "Недостаточно данных для прогноза."}
                    </div>
                  )}
                  {estimate.inFlight > 0 ? <div>Активных запусков: {estimate.inFlight}</div> : null}
                  {estimate.recoveryMs !== null ? (
                    <div>
                      В прошлых циклах первый успех через ≈{" "}
                      {Math.ceil(estimate.recoveryMs / 60_000)} мин.
                    </div>
                  ) : null}
                  {estimatedRetry ? <div>Следующая проба с {estimatedRetry}</div> : null}
                </div>
              ) : null}
              <div className="flex flex-wrap justify-end gap-1 border-t border-border pt-2">
                {provider && environmentId ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    render={
                      <Link
                        to="/settings/providers"
                        search={{ environmentId, instanceId: provider.instanceId }}
                      />
                    }
                  >
                    Настройки аккаунта
                  </Button>
                ) : null}
                {provider?.auth.subscriptionSharing &&
                environmentId &&
                !windows.some((window) => window.observedUntil === undefined) ? (
                  <>
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() => {
                        setOpen(false);
                        setQuotaLogin({ environmentId, managed: provider });
                      }}
                    >
                      Войти для лимитов Codex
                    </Button>
                    <ChatGptUsageButton size="xs" />
                  </>
                ) : null}
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => {
                    flushSync(() => setOpen(false));
                    onOpenUsage();
                  }}
                >
                  Все лимиты
                </Button>
              </div>
            </div>
          </PopoverPopup>
        ) : null}
      </Popover>
      {quotaLogin ? (
        <CodexUsageSignInDialog {...quotaLogin} onClose={() => setQuotaLogin(null)} />
      ) : null}
    </SidebarMenuItem>
  );
}
