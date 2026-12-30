import { getI18nSnapshot } from "~/i18n/snapshot";
import { uiFormat, uiText } from "~/i18n/uiText";
import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import {
  CHATGPT_USAGE_URL,
  collectLimitAccounts,
  collectExternalUsageLinks,
  collectLimitNotices,
  collectLimitPools,
  cursorUsageWindowDetails,
  displayLimitWindows,
  activeUsageWindow,
  usageAccountIndex,
  formatApiQuota,
  formatResetsIn,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceRemainingPercent,
  providerUsageDisplaySource,
  isLimitAccountVisible,
  remainingPercent,
  type ResetCreditChoice,
  resetCreditChoices,
} from "@t3tools/shared/usageLimits";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { AlertTriangleIcon, ChevronDownIcon, ExternalLinkIcon, TicketIcon } from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { Link, useNavigate } from "@tanstack/react-router";
import { showContentContextMenu } from "../contentContextMenu";
import {
  accountLabels,
  groupAccounts,
  groupingChoices,
  quotaStates,
  forecastTotal,
  accountQuotaStatus,
  type QuotaState,
  type AccountGrouping,
} from "./accountGrouping";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  LimitWindows,
  PaceIcon,
  ResetCreditDialog,
  barColor,
  usePaceMark,
  useResetCredit,
} from "./UsageLimits";

function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  return (
    <span
      role="img"
      aria-label={`Account ${accountInitials(email)}`}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

function AccountAvatar({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

function AccountName({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.displayName) return <span className={className}>{account.displayName}</span>;
  if (account.email) {
    return (
      <span className={cn("inline-flex min-w-0 items-center", className)}>
        <AccountChip email={account.email} />
      </span>
    );
  }
  return (
    <span className={className}>
      {providerClients.get(account.driver)?.label ?? String(account.driver)}
    </span>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 text-foreground tabular-nums">{children}</span>
    </div>
  );
}

function SegmentPopover({
  account,
  window,
  reset,
  now,
  redeem,
  onRedeem,
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const remaining = remainingPercent(window);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now);
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const choices =
    redeem && account.redeem && account.limits.resetCredits?.availableCount
      ? resetCreditChoices(account.limits.resetCredits, account.redeem.input, now, true)
      : [];
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} />
          <span className="truncate">
            {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
          </span>
        </span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel="Toggle account email visibility"
            revealTooltip="Click to reveal email"
            hideTooltip="Click to hide email"
            className="w-fit"
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? <Row label="Plan">{account.plan}</Row> : null}
        {where ? (
          <Row label={account.environments.length > 0 ? "Signed in" : "Via"}>{where}</Row>
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row label="Left">{remaining}%</Row>
        {window.resetsAt ? (
          <Row label="Resets">
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now)}
            {resetsIn ? ` · ${resetsIn.replace("resets in ", "in ")}` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? <Row label="Even pace">{timeLeft}% left by now</Row> : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label="Restores">+{reset.restoresPercent}% of pool</Row>
        ) : null}
      </div>
      {choices.length > 0 && redeem ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-muted-foreground">
          {choices.map((choice) => (
            <span key={choice.key} className="flex items-center gap-3">
              <span className="tabular-nums">{choice.summary}</span>
              {choice.availableCount > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busy || !redeem.canManageProviders}
                  className="ms-auto"
                  onClick={() => onRedeem(choice)}
                >
                  {redeem.busy ? "Using…" : choice.actionLabel}
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every segment on the page shares one popover, so hovering or clicking another
 * segment moves it instead of opening a second one. The payload is the segment
 * it currently describes.
 */
type SegmentPayload = Omit<Parameters<typeof SegmentPopover>[0], "now" | "onRedeem">;
const SegmentPopoverContext = createContext<ReturnType<
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  now,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly now: number;
}) {
  const available = pools.some((pool) =>
    displayLimitWindows(pool).some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // The trigger is gone, so the popup has nothing to anchor to: an exit transition would
  // slide it to the viewport origin. Unmount it outright, which also clears Base UI's
  // active-trigger bookkeeping so the segment can open again when it comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        now={now}
        onRedeem={(choice) => {
          handle.close();
          payload.redeem?.confirm(choice);
        }}
      />
    </PopoverPopup>
  );
}

/**
 * The confirm is a sibling of the popover, not a child: dialogs stack under
 * popovers, and the popover closes as the confirm opens.
 */
function PoolSegment({
  account,
  ...props
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly refillPercent: number;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  return account.redeem ? (
    <RedeemableSegment account={account} redeemAt={account.redeem} {...props} />
  ) : (
    <SegmentTriggers account={account} redeem={null} {...props} />
  );
}

function RedeemableSegment({
  redeemAt,
  ...props
}: Omit<Parameters<typeof SegmentTriggers>[0], "redeem"> & {
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
}) {
  const redeem = useResetCredit(redeemAt.environmentId);
  return (
    <>
      <SegmentTriggers redeem={redeem} {...props} />
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
      {/* The popover closed before the confirm, so progress and the outcome need a home outside it. */}
      {redeem.busy || redeem.status ? (
        <span role="status" className="col-span-full text-xs text-muted-foreground">
          <AccountName account={props.account} className="font-medium text-foreground" />{" "}
          {redeem.busy ? "Using reset credit…" : redeem.status}
        </span>
      ) : null}
    </>
  );
}

function SegmentTriggers({
  account,
  window,
  reset,
  redeem,
  refillPercent,
  color,
  now,
  index,
  showAccountName,
}: SegmentPayload & {
  readonly refillPercent: number;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  const popover = use(SegmentPopoverContext) ?? undefined;
  const payload: SegmentPayload = { account, window, reset, redeem };
  const remaining = remainingPercent(window);
  const timeLeft = paceRemainingPercent(window, now);
  const [segmentRef, paceMark] = usePaceMark(timeLeft);
  const resetsIn = formatResetsIn(window, now);
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  return (
    <>
      <PopoverTrigger
        handle={popover}
        payload={payload}
        openOnHover
        render={
          <button
            ref={segmentRef}
            type="button"
            style={{ gridColumn: index, gridRow: 1, ...paceMark?.gappedTrack }}
            aria-label={`${account.displayName ?? (account.email ? accountInitials(account.email) : account.driver)}: ${remaining}% left${resetsIn ? `, ${resetsIn}` : ""}${timeLeft === null ? "" : `, ${timeLeft}% of the window left`}${credits ? `, ${credits} reset ${credits === 1 ? "credit" : "credits"} banked` : ""}`}
            className="relative h-5 min-w-0 cursor-pointer rounded-md bg-muted text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[popup-open]:ring-1 data-[popup-open]:ring-inset data-[popup-open]:ring-border @2xl/pool:h-8"
          />
        }
      >
        <div aria-hidden className="absolute inset-0 overflow-hidden rounded-md">
          {/* Clipped inside the rounded clip so the bar's own corners keep their antialiasing. */}
          <div className="absolute inset-0" style={paceMark?.gap}>
            <div
              aria-hidden
              className="absolute inset-y-0 left-0 rounded-md opacity-35"
              style={{ width: `${remaining}%`, backgroundColor: color }}
            />
            {remaining < 100 && reset && refillPercent > 0 ? (
              <div
                aria-hidden
                className="absolute inset-y-0 right-0 opacity-20"
                style={{
                  width: `${Math.min(100 - remaining, refillPercent)}%`,
                  backgroundImage: `repeating-linear-gradient(135deg, ${color} 0 1px, transparent 1px 5px)`,
                }}
              />
            ) : null}
          </div>
        </div>
        {paceMark ? (
          <span
            aria-hidden
            className="absolute inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={paceMark.tick}
          />
        ) : null}
        <span
          aria-hidden
          className="absolute inset-0 flex items-center justify-center overflow-hidden rounded-md text-3xs leading-none font-semibold text-foreground/80 tabular-nums @2xl/pool:hidden"
        >
          {index}
        </span>
        <div className="relative hidden h-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-2 text-xs @2xl/pool:flex">
          {showAccountName ? (
            <AccountName
              account={account}
              className="min-w-0 truncate font-medium text-foreground"
            />
          ) : null}
          {/* A single-account bar repeats the headline percentage. */}
          {showAccountName ? (
            <span className="shrink-0 font-semibold text-foreground tabular-nums">
              {remaining}%
            </span>
          ) : null}
          {resetsIn || credits ? (
            <span className="ms-auto flex min-w-0 items-center gap-1.5 overflow-hidden rounded-sm bg-background/85 px-1.5 py-0.5 text-2xs whitespace-nowrap text-foreground tabular-nums">
              {resetsIn?.replace("resets in ", "↻ ") ?? ""}
              {credits ? (
                <>
                  {resetsIn ? (
                    <span aria-hidden className="text-muted-foreground">
                      ·
                    </span>
                  ) : null}
                  <span aria-hidden className="inline-flex items-center gap-0.5 font-semibold">
                    <TicketIcon className="size-3" aria-hidden />
                    {credits}
                  </span>
                </>
              ) : null}
            </span>
          ) : null}
        </div>
      </PopoverTrigger>
      <LegendRow payload={payload} color={color} now={now} index={index} />
    </>
  );
}

function LegendRow({
  payload,
  color,
  now,
  index,
}: {
  readonly payload: SegmentPayload;
  readonly color: string;
  readonly now: number;
  readonly index: number;
}) {
  const popover = use(SegmentPopoverContext) ?? undefined;
  const { account, window } = payload;
  const remaining = remainingPercent(window);
  const resetsIn = formatResetsIn(window, now);
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  return (
    <PopoverTrigger
      handle={popover}
      payload={payload}
      style={{ gridColumn: "1 / -1", gridRow: index + 1 }}
      render={<Button variant="ghost" size="compact" />}
      className="min-w-0 @2xl/pool:hidden"
    >
      <span className="relative inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-3xs leading-none font-semibold text-foreground/80 tabular-nums">
        <span
          aria-hidden
          className="absolute inset-0 rounded-sm opacity-35"
          style={{ backgroundColor: color }}
        />
        <span className="sr-only">Segment </span>
        <span className="relative">{index}</span>
      </span>
      <AccountName account={account} className="min-w-0 truncate font-medium text-foreground" />
      <span className="shrink-0 font-semibold text-foreground tabular-nums">{remaining}%</span>
      <span className="ms-auto flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
        {resetsIn?.replace("resets in ", "↻ ") ?? ""}
        {credits ? (
          <>
            {resetsIn ? <span aria-hidden>·</span> : null}
            <span
              aria-hidden
              className="inline-flex items-center gap-0.5 font-semibold text-foreground"
            >
              <TicketIcon className="size-3" aria-hidden />
              {credits}
            </span>
            <span className="sr-only">
              {credits} reset {credits === 1 ? "credit" : "credits"} banked
            </span>
          </>
        ) : null}
      </span>
    </PopoverTrigger>
  );
}

function PoolBar({
  pool,
  color,
  now,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
}) {
  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));
  return (
    <div className="@container/pool min-w-0">
      <div
        className="grid gap-x-1 gap-y-1"
        style={{ gridTemplateColumns: `repeat(${pool.columns.length}, minmax(0, 1fr))` }}
      >
        {pool.columns.map((member, position) =>
          member.window ? (
            <PoolSegment
              key={member.account.key}
              account={member.account}
              window={member.window}
              reset={restores.get(member.account.key)}
              refillPercent={member.refillPercent}
              color={normalizeProviderAccentColor(member.account.accentColor) ?? color}
              now={now}
              index={position + 1}
              showAccountName={pool.columns.length > 1}
            />
          ) : (
            <div
              key={member.account.key}
              style={{ gridColumn: position + 1, gridRow: 1 }}
              className="flex h-5 min-w-0 items-center justify-center gap-1.5 overflow-hidden rounded-md border border-dashed border-border text-3xs whitespace-nowrap text-muted-foreground @2xl/pool:h-8 @2xl/pool:justify-start @2xl/pool:px-2 @2xl/pool:text-xs"
            >
              <AccountName
                account={member.account}
                className="hidden min-w-0 truncate @2xl/pool:inline-flex"
              />
              <span className="truncate">
                {pool.kind === "monthly" && member.account.limits.zeroSpendCap
                  ? "$0 cap"
                  : "No data"}
              </span>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function PoolWindowCard({
  pool,
  color,
  now,
  label,
  description,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly label?: string | null | undefined;
  readonly description?: string | undefined;
}) {
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  return (
    <div className="grid items-center gap-x-6 gap-y-3 rounded-lg border border-border/60 p-4 md:grid-cols-[11rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-1">
        {label !== null ? (
          <span className="text-sm font-medium text-foreground">{label ?? pool.label}</span>
        ) : null}
        <span className="flex items-baseline gap-2">
          <span className="text-3xl font-semibold text-foreground tabular-nums">
            {pool.columns.length > 1 ? "≈" : ""}
            {pool.remainingPercent}%
          </span>
          <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <span>{pool.columns.length > 1 ? "estimated left" : "left"}</span>
            {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
          </span>
        </span>
        {nextRefill && pool.columns.length > 1 ? (
          <div className="flex min-w-0 flex-col text-xs text-muted-foreground">
            <AccountName account={nextRefill.member.account} className="min-w-0 truncate" />
            <span className="tabular-nums">
              +{nextRefill.restoresPercent}% of pool
              {" · "}
              {formatResetsIn(nextRefill.member.window, now)}
            </span>
          </div>
        ) : null}
      </div>
      <PoolBar pool={pool} color={color} now={now} />
      {description ? (
        <p className="text-xs text-muted-foreground md:col-span-2">{description}</p>
      ) : null}
    </div>
  );
}

function PoolSection({
  pool,
  now,
  listed,
}: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly listed: ReadonlySet<LimitPoolMember["window"]>;
}) {
  const color = barColor(pool.driver);
  const windows = displayLimitWindows(pool).filter((entry) => {
    const member = entry.members[0];
    if (!member || member.window.apiQuota) return false;
    // Keep aggregate views, external readings and interactive reset controls.
    return (
      entry.members.length > 1 || !!member.account.limits.resetCredits || !listed.has(member.window)
    );
  });
  const apiAccounts = pool.accounts.flatMap((account) => {
    const readings = account.limits.windows.filter(
      (window) => window.apiQuota && !listed.has(window) && activeUsageWindow(window, now),
    );
    return readings.length ? [{ account, readings }] : [];
  });
  if (!apiAccounts.length && !windows.length) return null;
  const label =
    apiAccounts.length && !windows.length
      ? uiText("API limits")
      : (providerClients.get(pool.driver)?.label ?? String(pool.driver));
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ProviderInstanceIcon
          driverKind={pool.driver}
          displayName={label}
          indicatorBackground="var(--background)"
          className="size-5"
          iconClassName="size-4 text-foreground/80"
        />
        {label}
      </h2>
      {apiAccounts.map(({ account, readings }) => (
        <div key={account.key} className="min-w-0 space-y-2 rounded-xl border px-3.5 py-3">
          <AccountName account={account} className="min-w-0 truncate text-sm font-medium" />
          <LimitWindows
            compact
            driver={account.driver}
            accentColor={account.accentColor}
            windows={readings}
            now={now}
          />
        </div>
      ))}
      {windows.map((window) => {
        const details =
          pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool) : undefined;
        return (
          <PoolWindowCard
            key={`${window.kind}:${window.id}`}
            pool={window}
            color={color}
            now={now}
            label={details?.label}
            description={details?.description}
          />
        );
      })}
    </section>
  );
}

type AccountLimitRow = {
  readonly instance: import("@t3tools/contracts").ProviderInstanceConfig | undefined;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly profile: ServerProvider;
  readonly source: ServerProvider;
  readonly subscription: string;
  readonly connection: string;
  readonly provider: string;
};

function accountLimitRows(presentations: Parameters<typeof collectLimitAccounts>[0]) {
  const rows: AccountLimitRow[] = [];
  for (const [environmentId, { entry, serverConfig }] of presentations) {
    const providers = serverConfig?.providers ?? [];
    const profiles = providers.filter(
      (provider) => provider.installed && isLimitAccountVisible(provider),
    );
    const resolved = profiles.map((profile) => ({
      profile,
      source: providerUsageDisplaySource(profile, providers) ?? profile,
    }));
    const aliases = new Set(
      resolved.flatMap(({ profile, source }) => (profile === source ? [] : [source.instanceId])),
    );
    for (const { profile, source } of resolved) {
      if (aliases.has(profile.instanceId)) continue;
      const instance = serverConfig?.settings?.providerInstances[profile.instanceId];
      rows.push({
        environmentId,
        environmentLabel: entry.target.label,
        profile,
        source,
        instance,
        ...accountLabels(profile, instance, source),
        provider:
          instance?.providerGroup ??
          providerClients.get(profile.driver)?.label ??
          String(profile.driver),
      });
    }
  }
  return rows;
}

// Keep the actionable connection for each quota. A missing identity is never a display name match.
function distinctAccounts(rows: readonly AccountLimitRow[]) {
  const index = usageAccountIndex(rows.map((row) => row.source));
  const accounts = new Map<string, AccountLimitRow>();
  for (const row of rows) {
    const { source, environmentId } = row;
    const limits = source.usageLimits;
    const unkeyedApi =
      !limits?.credentialFingerprint &&
      (source.auth.type === "apiKey" ||
        source.auth.type === "api_key" ||
        limits?.windows.some((w) => w.apiQuota));
    const identity = unkeyedApi ? null : index.key(source);
    const key = identity ?? JSON.stringify([environmentId, source.instanceId]);
    const previous = accounts.get(key);
    if (!previous || compareAccount(row, previous) > 0) accounts.set(key, row);
  }
  return [...accounts.values()];
}

function compareAccount(a: AccountLimitRow, b: AccountLimitRow) {
  const score = ({ profile, source }: AccountLimitRow) =>
    Number(profile.enabled) * 4 +
    Number(!!source.usageLimits?.windows.length && !source.usageLimits.unavailable) * 2 +
    Number(profile.auth.status === "authenticated");
  return (
    score(a) - score(b) ||
    Date.parse(a.source.usageLimits?.checkedAt ?? a.source.checkedAt) -
      Date.parse(b.source.usageLimits?.checkedAt ?? b.source.checkedAt)
  );
}

const ruPlurals = new Intl.PluralRules("ru");

function runCount(count: number) {
  if (getI18nSnapshot().locale !== "ru") return count + (count === 1 ? " run" : " runs");
  const form = ruPlurals.select(count);
  return count + " " + (form === "one" ? "запуск" : form === "few" ? "запуска" : "запусков");
}

function quotaColor(state: QuotaState) {
  if (state === "low" || state === "partial") return "bg-warning";
  if (state === "limited" || state === "signIn" || state === "unavailable") return "bg-destructive";
  if (state === "ready" || state === "estimated") return "bg-success";
  return "bg-muted-foreground/50";
}

function ForecastList({
  estimates,
  now,
}: {
  readonly estimates: ReturnType<typeof accountQuotaStatus>["estimates"];
  readonly now: number;
}) {
  if (!estimates.length) return null;
  const rows = estimates.map((f) => {
    const target =
      f.scope === "account" ? uiText("Entire account") : f.scope.replace(/^[^:]+:/u, "");
    const text =
      f.retryAt !== null
        ? f.retryAt > now
          ? uiText("Checking again in ") +
            Math.max(1, Math.ceil((f.retryAt - now) / 60000)) +
            uiText(" min")
          : uiText("Waiting for availability confirmation")
        : f.remaining === null
          ? uiText("Not enough data for a forecast")
          : uiText("Remaining ≈ ") + runCount(f.remaining);
    return (
      <div key={f.scope} className="space-y-1 rounded-md bg-muted/40 px-2.5 py-2 text-xs">
        <div className="flex flex-wrap justify-between gap-1">
          <span className="min-w-0 break-all font-medium">{target}</span>
          <span className="tabular-nums">{text}</span>
        </div>
        {f.remaining !== null && f.requestsPerCycle && f.retryAt === null ? (
          <div className="h-1 overflow-hidden rounded-full bg-muted-foreground/15" aria-hidden>
            <div
              className={cn(
                "h-full rounded-full",
                f.remaining <= 1 ? "bg-warning" : "bg-primary/70",
              )}
              style={{ width: Math.min(100, (100 * f.remaining) / f.requestsPerCycle) + "%" }}
            />
          </div>
        ) : null}
        <div className="text-muted-foreground tabular-nums">
          {f.cycles
            ? uiText("Estimate ") +
              (f.basis === "tokens" ? uiText("by tokens") : uiText("by requests")) +
              uiText(" · cycles ") +
              f.cycles +
              (f.cycles < 2 ? uiText(" · limited data") : "") +
              " · "
            : ""}
          Completed in 7 days {f.successes}
          {f.tokenSamples > 0
            ? " · " +
              (f.tokenSamples < f.successes ? "≥ " : "") +
              f.tokens.toLocaleString(getI18nSnapshot().locale) +
              uiText(" tokens")
            : ""}
          {f.inFlight ? uiText(" · active ") + f.inFlight : ""}
        </div>
      </div>
    );
  });
  return (
    <div className="space-y-1.5">
      {rows.slice(0, 2)}
      {rows.length > 2 ? (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Other quotas · {rows.length - 2}
          </summary>
          <div className="mt-1.5 space-y-1.5">{rows.slice(2)}</div>
        </details>
      ) : null}
    </div>
  );
}

/** Share only aggregate numbers. Names, addresses, environment IDs and custom model labels stay local. */
function accountSummary(status: ReturnType<typeof accountQuotaStatus>) {
  const lines = ["Quazar Agents · " + uiText(quotaStates[status.state])];
  const amounts = status.windows.flatMap((window) => {
    const amount = formatApiQuota(window, getI18nSnapshot().locale);
    return amount ? [uiText(window.label) + " · " + amount] : [];
  });
  if (amounts.length) {
    lines.push(...amounts);
  } else if (status.remainingPercent !== null) {
    lines.push(
      uiText("Account balance ") +
        status.remainingPercent.toLocaleString(getI18nSnapshot().locale, {
          maximumFractionDigits: 1,
        }) +
        "%",
    );
  } else if (status.globalEstimate?.remaining != null && !status.globalEstimate.retryAt) {
    lines.push(uiText("Account forecast ≈ ") + runCount(status.globalEstimate.remaining));
  } else if (status.stale) {
    lines.push(uiText("Stale data"));
  }
  if (status.resetAt !== null) {
    lines.push(
      uiText("Next quota reset or check · ") +
        new Date(status.resetAt).toLocaleString(getI18nSnapshot().locale),
    );
  }
  return lines.join("\n");
}

function AccountLimitList({
  accounts,
  now,
  showEnvironment,
}: {
  readonly accounts: readonly AccountLimitRow[];
  readonly now: number;
  readonly showEnvironment: boolean;
}) {
  const navigate = useNavigate();
  return (
    <ul className="divide-y divide-border/60 border-t px-3.5">
      {accounts.map(
        ({
          environmentId,
          environmentLabel,
          profile,
          source,
          subscription,
          connection,
          provider,
        }) => {
          const limits = source.usageLimits;
          const status = accountQuotaStatus(profile, source, now);
          const { windows, estimates } = status;
          const name = resolveProviderInstanceDisplayName(profile);
          const externalUsage = profile.usageLimits?.externalUsage;
          return (
            <li
              key={`${environmentId}:${profile.instanceId}`}
              className="space-y-2 py-3"
              onContextMenu={(event) =>
                void showContentContextMenu(event, [
                  {
                    id: "settings",
                    label: "Open account settings",
                    run: () =>
                      navigate({
                        to: "/settings/providers",
                        search: { environmentId, instanceId: profile.instanceId },
                      }),
                  },
                  {
                    id: "summary",
                    label: "Copy usage summary",
                    text: () => accountSummary(status),
                  },
                ])
              }
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <Link
                  to="/settings/providers"
                  search={{ environmentId, instanceId: profile.instanceId }}
                  className="min-w-0 break-words text-sm font-medium hover:underline"
                >
                  {name}
                </Link>
                <span className="ms-auto inline-flex items-center gap-1.5 text-xs">
                  <span className={cn("size-1.5 rounded-full", quotaColor(status.state))} />
                  {uiText(quotaStates[status.state])}
                </span>
                <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {subscription}
                </span>
                <span className="text-xs text-muted-foreground">
                  {provider} · {connection}
                </span>
                {showEnvironment ? (
                  <span className="text-xs text-muted-foreground">{environmentLabel}</span>
                ) : null}
              </div>
              {status.stale ? (
                <div className="text-xs text-muted-foreground">Latest readings are stale</div>
              ) : null}
              {windows.length > 0 ? (
                <LimitWindows
                  compact
                  driver={profile.driver}
                  accentColor={profile.accentColor}
                  windows={windows.map((window) => ({
                    ...window,
                    label:
                      window.kind === "weekly"
                        ? uiText("Week")
                        : window.windowDurationMins === 300
                          ? uiText("5 hours")
                          : window.label,
                  }))}
                  now={now}
                />
              ) : estimates.length ? null : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    {!profile.enabled
                      ? "Provider disabled"
                      : limits?.unavailable?.reason === "probeFailed"
                        ? "Could not refresh usage limits"
                        : profile.driver === "acpRegistry" && limits?.unavailable?.message
                          ? uiText(limits.unavailable.message)
                          : "Numeric limits are not available yet"}
                  </span>
                  {externalUsage ? (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      onClick={() => void ensureLocalApi().shell.openExternal(externalUsage.url)}
                    >
                      View usage <ExternalLinkIcon className="size-3.5" aria-hidden />
                    </Button>
                  ) : null}
                </div>
              )}
              <ForecastList estimates={estimates} now={now} />
            </li>
          );
        },
      )}
    </ul>
  );
}

function AllProviderLimits({
  accounts,
  total,
  showEnvironment,
  now,
}: {
  readonly accounts: readonly AccountLimitRow[];
  readonly total: ReturnType<typeof forecastTotal>;
  readonly showEnvironment: boolean;
  readonly now: number;
}) {
  const [by, setBy] = useState<AccountGrouping>("subscription");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | QuotaState>("all");
  const [sort, setSort] = useState("attention");
  const [limit, setLimit] = useState(24);
  const rows = accounts.map((row) => ({
    ...row,
    status: accountQuotaStatus(row.profile, row.source, now),
    name: resolveProviderInstanceDisplayName(row.profile),
  }));
  const [open, setOpen] = useState(true);
  const priority: Record<QuotaState, number> = {
    low: 0,
    limited: 1,
    partial: 2,
    signIn: 3,
    unavailable: 4,
    ready: 5,
    estimated: 6,
    unknown: 7,
    disabled: 8,
  };
  const counts = new Map<QuotaState, number>();
  for (const row of rows) counts.set(row.status.state, (counts.get(row.status.state) ?? 0) + 1);
  const matching = groupAccounts(
    rows.filter((row) => filter === "all" || row.status.state === filter),
    by,
    (row) => ({
      provider: row.provider,
      subscription: row.subscription,
      connection: row.connection,
      search: [
        row.name,
        row.profile.auth.email,
        row.environmentLabel,
        uiText(quotaStates[row.status.state]),
        row.profile.instanceId,
      ].join(" "),
    }),
    query,
  );
  const count = matching.reduce((n, [, accounts]) => n + accounts.length, 0);
  let available = limit;
  const groups = [];
  for (const [label, accounts] of matching) {
    if (available <= 0) break;
    const items = [...accounts]
      .sort((a, b) => {
        const result =
          sort === "reset"
            ? (a.status.resetAt ?? Infinity) - (b.status.resetAt ?? Infinity)
            : sort === "remaining"
              ? (a.status.remainingPercent ?? Infinity) - (b.status.remainingPercent ?? Infinity)
              : sort === "name"
                ? 0
                : priority[a.status.state] - priority[b.status.state];
        return result || a.name.localeCompare(b.name, getI18nSnapshot().locale, { numeric: true });
      })
      .slice(0, available);
    available -= items.length;
    groups.push({ label, items, total: accounts.length });
  }
  const choose = (state: QuotaState | "all") => {
    setFilter(state);
    setOpen(true);
    setLimit(24);
  };
  const reset = () => {
    setQuery("");
    choose("all");
    setSort("attention");
  };
  if (!rows.length) return null;
  return (
    <section className="space-y-3" aria-label="Account overview">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">
          Accounts <span className="ps-1 tabular-nums text-muted-foreground">{rows.length}</span>
        </h2>
        {total.accounts > 0 ? (
          <span className="text-xs tabular-nums text-muted-foreground">
            Estimate for {total.accounts} accounts · ≈ {runCount(total.remaining)}
            <span className="block">
              Based on independent accounts with at least two cycles of history. Usage varies by
              task.
            </span>
          </span>
        ) : null}
      </div>
      {total.free.budgets > 0 ? (
        <section
          aria-label="Free catalogs"
          className="rounded-lg border border-border/70 px-3 py-2 text-xs tabular-nums"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-medium">Free catalogs</h3>
            {total.free.remaining !== null && total.free.missing > 0 ? (
              <span className="text-muted-foreground">Known balance</span>
            ) : null}
            <span>
              {total.free.remaining === null
                ? "Remaining usage is unknown"
                : `≈ ${runCount(total.free.remaining)}`}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 text-muted-foreground">
            <span>Models in catalogs {total.free.models}</span>
            <span>No known restrictions {total.free.usable}</span>
            <span>
              No estimate {total.free.missing} of {total.free.budgets}
            </span>
          </div>
          <p className="mt-1 text-muted-foreground">
            Shared quotas count once. Estimates use at least two usage cycles. The number of text
            models does not guarantee any remaining requests.
          </p>
          <details className="mt-2">
            <summary className="cursor-pointer">By service</summary>
            <ul className="mt-1 divide-y divide-border/60">
              {total.free.services.map((service) => (
                <li
                  key={service.label}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-1.5"
                >
                  <span className="font-medium">{service.label}</span>
                  <span className="text-muted-foreground">
                    Unrestricted {service.usable} of {service.models}
                  </span>
                  <span>
                    {service.remaining === null
                      ? "No forecast"
                      : uiFormat("Forecast ≈ {0}{1}", [
                          runCount(service.remaining),
                          service.missing > 0 ? uiText(" for some accounts") : "",
                        ])}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {(["all", ...Object.keys(quotaStates)] as const).map((value) => {
          const state = value as QuotaState | "all";
          const n = state === "all" ? rows.length : counts.get(state);
          if (!n) return null;
          return (
            <button
              key={state}
              type="button"
              aria-pressed={filter === state}
              onClick={() => choose(filter === state ? "all" : state)}
              className={cn(
                "inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs hover:bg-muted focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring",
                filter === state && "bg-muted font-medium",
              )}
            >
              {state !== "all" ? (
                <span className={cn("size-1.5 rounded-full", quotaColor(state))} />
              ) : null}
              {state === "all" ? "All" : uiText(quotaStates[state])}{" "}
              <span className="tabular-nums text-muted-foreground">{n}</span>
            </button>
          );
        })}
      </div>
      <LimitDisclosure label="Show usage limits for all providers" open={open} onChange={setOpen}>
        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 px-3.5 py-3 [&_select]:h-8 [&_select]:max-w-full [&_select]:rounded-md [&_select]:border [&_select]:bg-background [&_select]:px-2 [&_select]:text-xs">
          <input
            type="search"
            aria-label="Search accounts"
            placeholder="Name, email, plan, or provider"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(24);
            }}
            className="h-8 min-w-0 flex-1 basis-52 rounded-md border bg-background px-2 text-sm"
          />
          <select
            aria-label="Group usage limits"
            value={by}
            onChange={(event) => {
              setBy(event.target.value as AccountGrouping);
              setLimit(24);
            }}
          >
            {Object.entries(groupingChoices).map(([id, label]) => (
              <option key={id} value={id}>
                {uiText(label)}
              </option>
            ))}
          </select>
          <select
            aria-label="Account status"
            value={filter}
            onChange={(event) => choose(event.target.value as QuotaState | "all")}
          >
            <option value="all">All statuses</option>
            {Object.entries(quotaStates).map(([id, label]) => (
              <option key={id} value={id}>
                {uiText(label)}
              </option>
            ))}
          </select>
          <select aria-label="Sort accounts" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="attention">Important first</option>
            <option value="reset">Next reset</option>
            <option value="remaining">Lowest balance</option>
            <option value="name">By name</option>
          </select>
          {query || filter !== "all" || sort !== "attention" ? (
            <Button variant="ghost-muted" size="xs" onClick={reset}>
              Reset filters
            </Button>
          ) : null}
        </div>
        {!groups.length ? (
          <p className="px-3.5 pb-3 text-sm text-muted-foreground">No matching accounts</p>
        ) : null}
        {groups.map(({ label, items, total }) => (
          <details open key={by + label} className="border-t border-border/60">
            <summary className="cursor-pointer bg-muted/30 px-3.5 py-2 text-sm font-medium">
              {label} <span className="ms-1 text-xs text-muted-foreground">{total}</span>
            </summary>
            <AccountLimitList accounts={items} now={now} showEnvironment={showEnvironment} />
          </details>
        ))}
        {count > limit ? (
          <div className="flex justify-center border-t p-2">
            <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + 24)}>
              More {Math.min(count - limit, 24)} of {count - limit}
            </Button>
          </div>
        ) : null}
      </LimitDisclosure>
    </section>
  );
}

function LimitDisclosure({
  label,
  children,
  open,
  onChange,
}: {
  readonly open?: boolean;
  readonly onChange?: (value: boolean) => void;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="rounded-xl border">
      <Collapsible {...(open === undefined ? {} : { open, onOpenChange: onChange })}>
        <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-xl p-3.5 text-start text-sm font-medium hover:bg-muted/40 focus-visible:outline-ring">
          <ChevronDownIcon
            className="size-4 shrink-0 -rotate-90 text-muted-foreground transition-transform group-data-panel-open:rotate-0"
            aria-hidden
          />
          {label}
        </CollapsibleTrigger>
        <CollapsiblePanel animate={false}>{children}</CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

export function UsageLimitsPooled({
  presentations,
  allPresentations = presentations,
  now,
}: {
  readonly presentations: Parameters<typeof collectLimitAccounts>[0];
  readonly allPresentations?: Parameters<typeof collectLimitAccounts>[0];
  readonly now: number;
}) {
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const profiles = accountLimitRows(allPresentations);
  const accounts = distinctAccounts(profiles);
  const listed = new Set(
    accounts.flatMap(({ profile, source }) => accountQuotaStatus(profile, source, now).windows),
  );
  const namesBySource = new Map<string, string>(
    accounts.map(
      ({ environmentId, profile, source }) =>
        [
          `${environmentId}:${source.instanceId}`,
          resolveProviderInstanceDisplayName(profile),
        ] as const,
    ),
  );
  const pools = collectLimitPools(
    collectLimitAccounts(presentations).map((account) => {
      const name = namesBySource.get(account.key);
      return name ? { ...account, displayName: name } : account;
    }),
    now,
  );
  const notices = collectLimitNotices(presentations);
  const externalLinks = collectExternalUsageLinks(presentations);
  return (
    <div className="flex flex-col gap-5">
      <AllProviderLimits
        accounts={accounts}
        total={forecastTotal(profiles, now)}
        showEnvironment={allPresentations.size > 1}
        now={now}
      />
      {!accounts.length &&
      pools.length === 0 &&
      notices.length === 0 &&
      externalLinks.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Accurate subscription data is not available in the selected environments yet.
        </p>
      ) : null}
      <SegmentPopoverContext value={segmentPopover}>
        {pools.map((pool) => (
          <PoolSection key={pool.driver} pool={pool} now={now} listed={listed} />
        ))}
      </SegmentPopoverContext>
      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={pools}
              now={now}
            />
          ) : null
        }
      </Popover>
      {externalLinks.map((link) => (
        <section
          key={link.url}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              {link.url === CHATGPT_USAGE_URL ? (
                <p className="text-xs text-muted-foreground">
                  View usage in ChatGPT with your connected account.
                </p>
              ) : link.message ? (
                <p className="max-w-xl text-xs text-muted-foreground">{link.message}</p>
              ) : null}
            </div>
          </div>
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
          >
            Manage usage
            <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </section>
      ))}
      <LimitNotices notices={notices} />
    </div>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice} className="break-words">
          {notice}
        </AlertTitle>
      ))}
    </Alert>
  );
}
