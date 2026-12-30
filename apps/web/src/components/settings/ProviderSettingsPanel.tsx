import { uiFormat, uiText } from "~/i18n/uiText";
import { SettingsGroup } from "./SettingsGroup";
import {
  accountLabels,
  groupAccounts,
  groupingChoices,
  type AccountGrouping,
} from "../usage/accountGrouping";
import { providerUsageDisplaySource } from "@t3tools/shared/usageLimits";
import { freeWebProfile, webProfileNumber } from "../chat/webChatProfiles";
import { WebChatControls } from "../chat/WebChatControls";
import { webSites } from "../chat/modelCatalogBrand";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { CodexUsageSignInDialog } from "./CodexUsageSignInDialog";
import { freeAccountUpdates } from "@t3tools/shared/providerAccountControl";
import { GatewaySettings } from "./GatewaySettings";
import { ModelComparison } from "./ModelComparison";
import { accountTemplate, apiDefaults, type ApiAccountTemplate } from "./GatewaySettings.logic";
import {
  type DesktopWebChatSite,
  isWebChatInstance,
  isProviderQuotaProfile,
  isManagedDriverAllowed,
  freeCatalogService,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthOrchestrationReadScope,
  AuthFilesystemWriteScope,
} from "@t3tools/contracts";
import { useEnvironmentScope, readEnvironmentScope } from "../../state/session";
import { useAtomValue } from "@effect/atom-react";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type AcpRegistryUrlAuthAction,
  isManagedSettingPath,
  type ManagedPolicySummary,
  managedRuntimeModeDenial,
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  type ProjectId,
  type ProviderInstanceConfig,
  ProviderInstanceId,
  providerGroupId,
  type RuntimeMode,
  type ServerProvider,
  resolveEnvironmentMachineKind,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import { AutoModelPool } from "./AutoModelPool";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import {
  getBackgroundActivityPresetSettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import { PlusIcon } from "lucide-react";
import { useRef, useState, type MouseEvent, type MouseEventHandler, type ReactNode } from "react";

import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
  useUpdateEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { ensureLocalApi } from "../../localApi";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { cn } from "../../lib/utils";
import { resolveAppModelSelectionState } from "../../modelSelection";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  type EnvironmentPresentation,
} from "../../state/environments";
import {
  EMPTY_SERVER_PROVIDERS,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { useEnvironmentSessionState } from "../../state/session";
import { useProjects } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import {
  ConnectionStatusDot,
  connectionPhaseDotClassName,
  connectionPhasePingClassName,
} from "../ConnectionStatusDot";
import {
  isProviderSettingsUpdateCandidate,
  isProviderUpdateActive,
  type ProviderSettingsUpdateCandidate,
} from "../ProviderUpdateLaunchNotification.logic";
import { ProviderUpdatesAction } from "../ProviderUpdatesAction";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";
import { useManagedPolicy } from "~/state/managedPolicy";
import { ExpandableText } from "./ExpandableText";
import { ProviderInstanceCard } from "./ProviderInstanceCard";
import { useSecretSources } from "./SecretSourceInput";
import { TextGeneratorsSettings } from "./TextGeneratorsSettings";
import { UsageProviderSettings } from "./UsageProviderSettings";
import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import {
  CodexSetupSection,
  CodexManagedRuntimeFields,
  AddManagedCodexAccountDialog,
} from "./CodexSetupSection";
import { readCodexSetupMode } from "./CodexSetupSection.logic";
import { providerClients } from "./providerDriverMeta";
import { searchableSetting } from "./settingsSearch";
import { CompactIdleThreadsRow } from "./SettingsPanels";
import {
  backgroundActivityOverrideSettings,
  buildProviderInstanceUpdatePatch,
  durationToSeconds,
  PROVIDER_HEALTH_INTERVAL_MIN_SECONDS,
} from "./SettingsPanels.logic";
import { ProviderHealthIntervalField } from "./ProviderHealthIntervalField";
import {
  PolicyTooltip,
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  useSettingsSearchTargetId,
} from "./settingsLayout";
import {
  buildProviderEnvironmentOptions,
  buildProviderInstanceOverridePatch,
  classifyProviderEnvironmentAccess,
  isProviderSettingsEnvironmentAvailable,
  type ProviderEnvironmentAccess,
  type ProviderOperateAccess,
  resolveRemoteOperateAccess,
  resolveSelectedProviderEnvironmentId,
} from "./ProviderSettingsPanel.logic";

function providerInstanceName(instance: ProviderInstanceConfig): string {
  return (
    instance.displayName?.trim() ||
    providerClients.get(instance.driver)?.label ||
    String(instance.driver)
  );
}

async function confirmProviderInstanceRemoval(
  question: string,
  consequence = "",
): Promise<boolean> {
  const message = `${question}\nIts saved settings, including any custom binary path, will be removed.${consequence}`;
  const confirmed = await settlePromise(() =>
    ensureLocalApi().dialogs.confirm(message, { variant: "destructive" }),
  );
  return confirmed._tag === "Success" && confirmed.value;
}

function modelListChanges(current: ReadonlyArray<string>, next: ReadonlyArray<string>) {
  const currentSet = new Set(current);
  const nextSet = new Set(next.map((model) => model.trim()).filter(Boolean));
  return [...new Set([...currentSet, ...nextSet])]
    .filter((model) => currentSet.has(model) !== nextSet.has(model))
    .map((model) => ({ model, selected: nextSet.has(model) }));
}

function providerConfigString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function ProviderSharedBinaryPath({
  value,
  disabled,
  onSave,
}: {
  readonly value: string;
  readonly disabled: boolean;
  readonly onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const path = (draft ?? value).trim();
  return (
    <SettingsRow
      title="Shared executable path"
      description="Used by accounts without their own executable path for this provider. Managed Codex uses the shared Quazar Agents binary."
      control={
        <form
          className="flex min-w-0 flex-wrap items-center justify-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (disabled || path === value) return;
            onSave(path);
          }}
        >
          <Input
            aria-label="Shared executable path"
            placeholder="Automatic"
            value={draft ?? value}
            disabled={disabled}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button size="sm" type="submit" variant="outline" disabled={disabled || path === value}>
            Save
          </Button>
        </form>
      }
    />
  );
}

const PROVIDER_SETTINGS = providerClients.definitions.map((definition) => ({
  provider: definition.driverKind,
  hasDefaultInstance: definition.hasDefaultInstance !== false,
}));

const RUNTIME_MODE_OPTIONS: ReadonlyArray<{
  readonly value: RuntimeMode;
  readonly label: string;
}> = [
  { value: "approval-required", label: "Supervised" },
  { value: "auto-accept-edits", label: "Auto-accept edits" },
  { value: "auto", label: "Auto" },
  { value: "full-access", label: "Full access" },
];

function runtimeModeLabel(mode: RuntimeMode): string {
  return uiText(RUNTIME_MODE_OPTIONS.find((option) => option.value === mode)?.label ?? mode);
}

function managedSettingDenial(
  policy: ManagedPolicySummary | undefined,
  path: string,
): string | undefined {
  return policy !== undefined && isManagedSettingPath(policy, path)
    ? `Managed by ${policy.organization}.`
    : undefined;
}

function configuredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

// Subscribe only in the label because every status push restamps all providers' checkedAt.
function ProviderLastChecked({ environmentId }: { environmentId: EnvironmentId }) {
  const serverProviders =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const lastCheckedAt =
    serverProviders.length > 0
      ? serverProviders.reduce(
          (latest, provider) => (provider.checkedAt > latest ? provider.checkedAt : latest),
          serverProviders[0]!.checkedAt,
        )
      : null;
  const lastCheckedRelative = useRelativeTimeState(lastCheckedAt);

  if (lastCheckedRelative.status === "missing") {
    return null;
  }

  if (lastCheckedRelative.status === "invalid") {
    return <span>Checked unavailable</span>;
  }

  return (
    <span>
      {lastCheckedRelative.suffix ? (
        <>
          Checked <span className="font-mono tabular-nums">{lastCheckedRelative.value}</span>{" "}
          {lastCheckedRelative.suffix}
        </>
      ) : (
        <>Checked {lastCheckedRelative.value}</>
      )}
    </span>
  );
}

function providerEnvironmentDetail(environment: EnvironmentPresentation): string {
  if (environment.entry.target._tag === "PrimaryConnectionTarget") return "Primary device";
  if (environment.relayManaged) return "T3 Connect";
  if (environment.entry.target._tag === "SshConnectionTarget") return "SSH";
  if (isDesktopLocalConnectionTarget(environment.entry.target)) return "Local device";
  return environment.displayUrl ?? "Remote device";
}

const providerCardHeightClassName =
  "@min-[48rem]/providers:h-[min(44rem,calc(100dvh-11rem))] @min-[48rem]/providers:min-h-[32rem]";

function ProviderSettingsPlaceholder({
  deviceTabs,
  icon,
  title,
  description,
  children,
}: {
  readonly deviceTabs?: ReactNode;
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <SettingsSection {...searchableSetting("providers")} variant="plain">
      {deviceTabs ? (
        <div className="flex min-h-11 min-w-0 items-center px-3 sm:px-4">{deviceTabs}</div>
      ) : null}
      <SettingsGroup
        divided={false}
        className={cn(
          providerCardHeightClassName,
          "scrollbar-gutter-both flex overflow-x-hidden overflow-y-auto",
        )}
      >
        <Empty>
          <EmptyMedia variant="icon">{icon}</EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{title}</EmptyTitle>
            <EmptyDescription>{description}</EmptyDescription>
          </EmptyHeader>
          {children ? <EmptyContent className="max-w-xl">{children}</EmptyContent> : null}
        </Empty>
      </SettingsGroup>
    </SettingsSection>
  );
}

function EnvironmentUnavailablePlaceholder({
  environment,
  access,
  deviceTabs,
}: {
  readonly environment: EnvironmentPresentation;
  readonly access: Exclude<ProviderEnvironmentAccess, { kind: "editable" | "read-only" }>;
  readonly deviceTabs?: ReactNode;
}) {
  const isLoading = access.kind === "loading";
  const title = isLoading
    ? "Loading provider settings"
    : access.kind === "error"
      ? "Could not connect to this device"
      : "Provider settings are unavailable";
  const description = isLoading
    ? access.reason === "permissions"
      ? "Checking what this session is allowed to change."
      : `Waiting for ${environment.label}'s configuration.`
    : connectionStatusTitle(environment.connection);
  const error = isLoading ? null : environment.connection.error;
  // Wedged devices can remain here indefinitely; a spinner would continuously repaint.
  return (
    <ProviderSettingsPlaceholder
      deviceTabs={deviceTabs}
      icon={
        <EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(environment.serverConfig)} />
      }
      title={title}
      description={description}
    >
      {error ? (
        <ExpandableText
          key={environment.environmentId}
          text={error}
          className="w-full text-left font-mono text-xs leading-relaxed text-muted-foreground"
        />
      ) : null}
    </ProviderSettingsPlaceholder>
  );
}

interface ProviderSettingsTarget {
  readonly environmentId?: EnvironmentId;
  readonly instanceId?: ProviderInstanceId;
  readonly scoped?: boolean;
  readonly environmentIds?: readonly EnvironmentId[];
  readonly projectIds?: readonly ProjectId[];
}

export function ProviderSettingsPanel(target: ProviderSettingsTarget) {
  return (
    <SettingsPageContainer className="@container/providers gap-8">
      <ProviderSettingsPanelContent
        key={`${target.environmentId ?? ""}:${target.instanceId ?? ""}`}
        {...target}
      />
    </SettingsPageContainer>
  );
}

function ProviderSettingsPanelContent(target: ProviderSettingsTarget) {
  const { environments, isReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const searchTargetId = useSettingsSearchTargetId();
  const options = buildProviderEnvironmentOptions(
    environments,
    primaryEnvironmentId,
    target.environmentIds,
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(
    target.environmentId ?? primaryEnvironmentId,
  );
  const targetEnvironmentMissing =
    target.environmentId !== undefined &&
    selectedEnvironmentId === target.environmentId &&
    !options.some((environment) => environment.environmentId === target.environmentId);
  const effectiveEnvironmentId =
    target.scoped || targetEnvironmentMissing
      ? target.environmentId
      : resolveSelectedProviderEnvironmentId(options, selectedEnvironmentId, primaryEnvironmentId);
  const selectedEnvironment =
    options.find((environment) => environment.environmentId === effectiveEnvironmentId) ?? null;
  const selectedEnvironmentCanRenderSettings =
    selectedEnvironment !== null &&
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: selectedEnvironment.connection.phase,
      hasServerConfig: selectedEnvironment.serverConfig !== null,
    });
  const searchableEnvironmentId = options.find((environment) =>
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: environment.connection.phase,
      hasServerConfig: environment.serverConfig !== null,
    }),
  )?.environmentId;
  let searchRedirectEnvironmentId: EnvironmentId | undefined;
  {
    if (
      !target.scoped &&
      (searchTargetId === searchableSetting("provider-health-check-interval").id ||
        searchTargetId === searchableSetting("usage-providers").id) &&
      !selectedEnvironmentCanRenderSettings &&
      searchableEnvironmentId !== undefined
    ) {
      searchRedirectEnvironmentId = searchableEnvironmentId;
    }
  }
  if (
    searchRedirectEnvironmentId !== undefined &&
    searchRedirectEnvironmentId !== selectedEnvironmentId
  ) {
    setSelectedEnvironmentId(searchRedirectEnvironmentId);
  }
  const onlyPrimaryDevice =
    options.length === 1 && options[0]?.entry.target._tag === "PrimaryConnectionTarget";
  const deviceTabs =
    !target.scoped && !onlyPrimaryDevice && options.length > 0 ? (
      <ScrollArea radius="none" hideScrollbars scrollFade className="h-11 min-w-0 flex-1">
        <ToggleGroup
          aria-label="Devices"
          variant="segmented"
          className="my-2"
          value={effectiveEnvironmentId ? [effectiveEnvironmentId] : []}
          onValueChange={(next) => {
            const environment = options.find((option) => option.environmentId === next[0]);
            if (environment) setSelectedEnvironmentId(environment.environmentId);
          }}
        >
          {options.map((environment) => {
            const machine = resolveEnvironmentMachineKind(environment.serverConfig);
            const detail = providerEnvironmentDetail(environment);
            const statusText = connectionStatusTitle(environment.connection);
            return (
              <Tooltip key={environment.environmentId}>
                <TooltipTrigger
                  render={
                    <Toggle value={environment.environmentId}>
                      <EnvironmentMachineIcon
                        kind={machine}
                        className="size-3.5 shrink-0"
                        aria-hidden
                      />
                      <span className="max-w-40 truncate">{environment.label}</span>
                      {environment.connection.phase !== "connected" ? (
                        <ConnectionStatusDot
                          dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                          pingClassName={connectionPhasePingClassName(environment.connection.phase)}
                        />
                      ) : null}
                      <span className="sr-only">
                        {detail}, {statusText}
                      </span>
                    </Toggle>
                  }
                />
                <TooltipPopup side="top">
                  {detail} · {statusText}
                </TooltipPopup>
              </Tooltip>
            );
          })}
        </ToggleGroup>
      </ScrollArea>
    ) : null;

  return (
    <>
      {targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          deviceTabs={deviceTabs}
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title="Device unavailable"
          description="Reconnect this device to set up its provider, or select another device."
        />
      ) : null}
      {options.length === 0 && !targetEnvironmentMissing ? (
        <ProviderSettingsPlaceholder
          icon={<EnvironmentMachineIcon kind={resolveEnvironmentMachineKind(null)} />}
          title={isReady ? "No connected devices" : "Loading devices"}
          description={
            isReady
              ? "Connect an execution environment before configuring providers."
              : "Reading connected execution environments."
          }
        />
      ) : null}

      {selectedEnvironment ? (
        <RemoteSessionGatedProviderSettings
          key={selectedEnvironment.environmentId}
          environment={selectedEnvironment}
          deviceTabs={deviceTabs}
          targetInstanceId={
            target.environmentId === undefined ||
            selectedEnvironment.environmentId === target.environmentId
              ? target.instanceId
              : undefined
          }
          projectIds={target.projectIds ?? []}
        />
      ) : null}
    </>
  );
}

function RemoteSessionGatedProviderSettings({
  environment,
  deviceTabs,
  targetInstanceId,
  projectIds,
}: {
  readonly environment: EnvironmentPresentation;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const sessionState = useEnvironmentSessionState(environment.environmentId);
  const operateAccess = resolveRemoteOperateAccess({
    session: sessionState.data,
    isPending: sessionState.isPending,
    hasError: sessionState.hasError,
  });
  return (
    <AccessGatedProviderSettings
      environment={environment}
      operateAccess={operateAccess}
      deviceTabs={deviceTabs}
      targetInstanceId={targetInstanceId}
      projectIds={projectIds}
    />
  );
}

function AccessGatedProviderSettings({
  environment,
  operateAccess,
  deviceTabs,
  targetInstanceId,
  projectIds,
}: {
  readonly environment: EnvironmentPresentation;
  readonly operateAccess: ProviderOperateAccess;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds: readonly ProjectId[];
}) {
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess,
  });
  if (access.kind !== "editable" && access.kind !== "read-only") {
    return (
      <EnvironmentUnavailablePlaceholder
        environment={environment}
        access={access}
        deviceTabs={deviceTabs}
      />
    );
  }
  return (
    <EnvironmentProviderSettings
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      readOnly={access.kind === "read-only"}
      deviceTabs={deviceTabs}
      targetInstanceId={targetInstanceId}
      projectIds={projectIds}
    />
  );
}

const NO_PROJECT_IDS: readonly ProjectId[] = [];
const NO_FAVORITES: UnifiedSettings["favorites"] = [];

export function EnvironmentProviderSettings({
  environmentId,
  environmentLabel,
  readOnly = false,
  deviceTabs,
  targetInstanceId,
  projectIds = NO_PROJECT_IDS,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly deviceTabs?: ReactNode;
  readonly targetInstanceId?: ProviderInstanceId | undefined;
  readonly projectIds?: readonly ProjectId[];
  readonly readOnly?: boolean;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const isLocalGatewayEnvironment =
    environmentId === primaryEnvironmentId &&
    typeof window !== "undefined" &&
    window.desktopBridge !== undefined;
  const managedPolicy = useManagedPolicy(environmentId);
  // A policy that allows no provider leaves nothing to add.
  const canAddProvider =
    !readOnly && managedPolicy?.limits?.providers?.allowedDrivers?.length !== 0;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canRefreshProviders = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const supportsDirectApi = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.directChatApi === true,
  );
  const canWriteGatewayFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [connectingWeb, setConnectingWeb] = useState(false);
  const canConnectApi =
    supportsDirectApi &&
    canAddProvider &&
    canWriteSettings &&
    canWriteGatewayFiles &&
    canManageProviders &&
    isManagedDriverAllowed(managedPolicy, ProviderDriverKind.make("acpRegistry"));
  const [apiTemplate, setApiTemplate] = useState<ApiAccountTemplate>();

  const [accountGrouping, setAccountGrouping] = useState<AccountGrouping>("provider");
  const [accountSearch, setAccountSearch] = useState("");
  const updateModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);
  const toggleModelFavorite = useToggleEnvironmentModelFavorite(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  // Hide overrides on older servers that silently ignore providerInstances patches.
  const supportsProjectProviderOverrides = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.projectProviderInstanceOverrides === true,
  );
  const refreshServerProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const logoutProviderAccount = useAtomCommand(serverEnvironment.logoutProviderAccount);
  const logoutProviderAuth = useAtomCommand(serverEnvironment.logoutProviderAuth);
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const uninstallAcpRegistryManagedBinary = useAtomCommand(
    serverEnvironment.uninstallAcpRegistryManagedBinary,
    { reportFailure: false },
  );
  const acceptAcpRegistryUrlAuth = useAtomCommand(serverEnvironment.acceptAcpRegistryUrlAuth, {
    reportFailure: false,
  });
  const [isRefreshingProviders, setIsRefreshingProviders] = useState(false);
  const [isTogglingFreeAccounts, setIsTogglingFreeAccounts] = useState(false);
  const [isAddInstanceDialogOpen, setIsAddInstanceDialogOpen] = useState(false);
  const [accountDriver, setAccountDriver] = useState<ProviderDriverKind>();
  const [isAddCodexAccountOpen, setIsAddCodexAccountOpen] = useState(false);
  const [showHiddenProviders, setShowHiddenProviders] = useState(false);
  const [showHiddenAccounts, setShowHiddenAccounts] = useState(false);
  const [showProviderSettings, setShowProviderSettings] = useState(targetInstanceId === undefined);
  const [changingVisibility, setChangingVisibility] = useState(false);
  const [quickQuotaLogin, setQuickQuotaLogin] = useState<ServerProvider | null>(null);
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | null>(
    targetInstanceId ?? null,
  );
  const [updatingProviderInstanceIds, setUpdatingProviderInstanceIds] = useState<
    ReadonlySet<ProviderInstanceId>
  >(() => new Set());
  const refreshingRef = useRef(false);
  const updatingInstanceIdsRef = useRef<Set<ProviderInstanceId>>(new Set());

  const acceptUrlAuthentication = useStableCallback(
    (instanceId: ProviderInstanceId, action: AcpRegistryUrlAuthAction) => {
      void acceptAcpRegistryUrlAuth({
        environmentId,
        input: { instanceId, elicitationId: action.elicitationId },
      }).then((result) => {
        if (result._tag === "Success" && !result.value.accepted) {
          toastManager.add({
            type: "warning",
            title: "Authentication request expired",
            description: "Refresh the provider and start the authentication flow again.",
          });
          return;
        }
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: "Could not continue authentication",
            description:
              error instanceof Error ? error.message : "The authentication request expired.",
          });
        }
      });
    },
  );

  const visibleProviderSettings = PROVIDER_SETTINGS.filter(
    (providerSettings) =>
      providerSettings.provider !== "cursor" ||
      serverProviders.some(
        (provider) =>
          provider.instanceId === defaultInstanceIdForDriver(ProviderDriverKind.make("cursor")),
      ),
  );
  const resolvedBackgroundActivity = resolveServerBackgroundActivitySettings(settings);
  const providerHealthPreset = getBackgroundActivityPresetSettings(
    resolvedBackgroundActivity.profile,
  ).providerHealthRefreshInterval;
  const providerHealthRefreshIntervalSeconds = durationToSeconds(
    resolvedBackgroundActivity.providerHealthRefreshInterval,
  );
  const defaultProviderHealthRefreshIntervalSeconds = durationToSeconds(providerHealthPreset);

  const refreshProviders = () => {
    if (refreshingRef.current || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
      return;
    refreshingRef.current = true;
    setIsRefreshingProviders(true);
    void (async () => {
      const result = await refreshServerProviders({
        environmentId,
        input: { refreshModels: true, reloadSecrets: true },
      });
      refreshingRef.current = false;
      setIsRefreshingProviders(false);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        console.warn("Failed to refresh providers", {
          operation: "refresh-providers",
          environmentId,
          ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
        });
      }
    })();
  };

  const runProviderUpdate = useStableCallback(
    async (
      candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
      targetVersion?: string,
    ) => {
      if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
      // Guard re-entry with a ref; deferred state updates cannot gate dispatch.
      if (updatingInstanceIdsRef.current.has(candidate.instanceId)) {
        return;
      }
      updatingInstanceIdsRef.current.add(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => new Set(previous).add(candidate.instanceId));

      const result = await updateProvider({
        environmentId,
        input: {
          provider: candidate.driver,
          instanceId: candidate.instanceId,
          ...(targetVersion ? { targetVersion } : {}),
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: `Could not update ${PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver}`,
            description:
              error instanceof Error
                ? error.message
                : "The provider update command could not be started.",
          }),
        );
      }
      updatingInstanceIdsRef.current.delete(candidate.instanceId);
      setUpdatingProviderInstanceIds((previous) => {
        if (!previous.has(candidate.instanceId)) {
          return previous;
        }
        const next = new Set(previous);
        next.delete(candidate.instanceId);
        return next;
      });
    },
  );

  interface InstanceRow {
    readonly instanceId: ProviderInstanceId;
    /** Undefined for a default slot the user never configured. */
    readonly explicitInstance: ProviderInstanceConfig | undefined;
    readonly driver: ProviderDriverKind;
    readonly isDefault: boolean;
    readonly isDirty?: boolean;
  }

  const instancesByDriver = new Map<
    ProviderDriverKind,
    Array<[ProviderInstanceId, ProviderInstanceConfig]>
  >();
  const hiddenAccounts: InstanceRow[] = [];
  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {
    if (isProviderQuotaProfile(instance)) continue;
    const driver = instance.driver;
    if (instance.hidden) {
      hiddenAccounts.push({
        instanceId: rawId as ProviderInstanceId,
        explicitInstance: instance,
        driver,
        isDefault: rawId === defaultInstanceIdForDriver(driver),
      });
    }
    const list = instancesByDriver.get(driver) ?? [];
    list.push([rawId as ProviderInstanceId, instance]);
    instancesByDriver.set(driver, list);
  }

  const defaultSlotIdsBySource = new Set<string>(
    visibleProviderSettings.map((providerSettings) =>
      String(defaultInstanceIdForDriver(providerSettings.provider)),
    ),
  );

  const lookup = new Map(serverProviders.map((provider) => [provider.instanceId, provider]));
  const hiddenSearch = accountSearch.trim().toLowerCase();
  const matchingHiddenAccounts =
    showHiddenAccounts && hiddenSearch
      ? hiddenAccounts.filter(({ instanceId, explicitInstance, driver }) =>
          [instanceId, driver, explicitInstance?.displayName, lookup.get(instanceId)?.auth.email]
            .join(" ")
            .toLowerCase()
            .includes(hiddenSearch),
        )
      : hiddenAccounts;
  const rows: InstanceRow[] = [];
  let hiddenAccountCount = 0;
  const isVisibleInstance = (
    id: ProviderInstanceId,
    instance: ProviderInstanceConfig | undefined,
  ) => {
    const active =
      instance?.enabled ??
      lookup.get(id)?.enabled ??
      (instance !== undefined && resolveProviderInstanceEnabled(instance));
    if (active && !instance?.hidden) return true;
    if (instance !== undefined || lookup.has(id)) hiddenAccountCount++;
    return showHiddenProviders || (id === targetInstanceId && id === selectedInstanceId);
  };
  const visibleDriverKinds = new Set<ProviderDriverKind>(
    visibleProviderSettings.map((providerSettings) => providerSettings.provider),
  );

  for (const providerSettings of visibleProviderSettings) {
    const driver = providerSettings.provider;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    const explicitInstance = settings.providerInstances?.[defaultInstanceId];
    const isDirty = explicitInstance !== undefined;
    const hasDefaultSlot = providerSettings.hasDefaultInstance || explicitInstance !== undefined;
    if (hasDefaultSlot && isVisibleInstance(defaultInstanceId, explicitInstance)) {
      rows.push({
        instanceId: defaultInstanceId,
        explicitInstance,
        driver,
        isDefault: true,
        isDirty,
      });
    }
    for (const [id, instance] of instancesByDriver.get(providerSettings.provider) ?? []) {
      if (id === defaultInstanceId) continue;
      if (!isVisibleInstance(id, instance)) continue;
      rows.push({
        instanceId: id,
        explicitInstance: instance,
        driver: instance.driver,
        isDefault: false,
      });
    }
  }
  for (const [driver, list] of instancesByDriver) {
    if (visibleDriverKinds.has(driver)) continue;
    for (const [id, instance] of list) {
      if (!isVisibleInstance(id, instance)) continue;
      rows.push({
        instanceId: id,
        explicitInstance: instance,
        driver: instance.driver,
        isDefault: defaultSlotIdsBySource.has(String(id)),
      });
    }
  }

  const targetInstanceMissing =
    targetInstanceId !== undefined &&
    selectedInstanceId === targetInstanceId &&
    !rows.some((row) => row.instanceId === targetInstanceId);
  const selectedRow =
    rows.find((row) => row.instanceId === selectedInstanceId) ??
    (targetInstanceMissing ? null : (rows[0] ?? null));
  const rowGroup = (row: InstanceRow) =>
    providerGroupId(row.explicitInstance ?? { driver: row.driver });
  const providerGroups = new Map<string, InstanceRow[]>();
  for (const row of rows) {
    const id = rowGroup(row);
    const accounts = providerGroups.get(id);
    if (accounts) accounts.push(row);
    else providerGroups.set(id, [row]);
  }
  const selectedGroupId = selectedRow === null ? null : rowGroup(selectedRow);
  const selectedAccounts =
    selectedGroupId === null ? [] : (providerGroups.get(selectedGroupId) ?? []);
  const selectedProvider = selectedRow ? lookup.get(selectedRow.instanceId) : undefined;
  const selectedAccountIds = new Set(selectedAccounts.map((account) => account.instanceId));
  const selectedProviderUpdate = serverProviders.find(
    (provider) =>
      selectedAccountIds.has(provider.instanceId) && isProviderSettingsUpdateCandidate(provider),
  );
  const groupLabel = (groupId: string, row: InstanceRow) => {
    if (row.explicitInstance?.providerGroup) return row.explicitInstance.providerGroup;
    if (groupId !== row.driver) {
      return (
        providerConfigString(row.explicitInstance?.config, "agentName") ??
        row.explicitInstance?.displayName ??
        providerInstanceName({ driver: row.driver })
      );
    }
    return PROVIDER_DISPLAY_NAMES[row.driver] ?? providerInstanceName({ driver: row.driver });
  };
  const groupedDisplay = accountGrouping !== "provider" || Boolean(accountSearch.trim());
  const displayedAccounts = groupedDisplay
    ? groupAccounts(
        rows,
        accountGrouping,
        (row) => {
          const profile = lookup.get(row.instanceId);
          const source = providerUsageDisplaySource(profile, serverProviders);
          return {
            ...accountLabels(profile, row.explicitInstance, source),
            provider: groupLabel(rowGroup(row), row),
            search: [
              profile?.auth.email,
              profile?.displayName,
              row.explicitInstance?.displayName,
              row.driver,
              row.instanceId,
            ].join(" "),
          };
        },
        accountSearch,
      )
    : [];
  const hasPausedFreeAccounts =
    selectedRow !== null &&
    Object.values(settings.providerInstances).some(
      (instance) =>
        instance.driver === selectedRow.driver &&
        instance.accountTier === "free" &&
        instance.freeAccountPaused,
    );
  const freeAccountChanges =
    selectedRow === null
      ? []
      : freeAccountUpdates(settings.providerInstances, selectedRow.driver, !hasPausedFreeAccounts);

  const persistInstance = async (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
    textGenerationModelSelection?: Parameters<
      typeof buildProviderInstanceUpdatePatch
    >[0]["textGenerationModelSelection"],
  ) => {
    const { providerInstances: _providerInstances, ...patch } = buildProviderInstanceUpdatePatch({
      settings,
      instanceId,
      instance: next,
      textGenerationModelSelection,
    });
    const result = await persistProviderInstance(
      { operation: "upsert", instanceId, instance: next },
      patch,
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not update provider instance",
        description: error instanceof Error ? error.message : "The settings update failed.",
      });
    }
    return result._tag !== "Failure";
  };

  const updateInstance = useStableCallback(
    (
      instanceId: ProviderInstanceId,
      previous: ProviderInstanceConfig,
      next: ProviderInstanceConfig,
    ) => {
      const isDisabling = next.enabled === false && resolveProviderInstanceEnabled(previous);
      const shouldClearTextGen =
        isDisabling &&
        resolveAppModelSelectionState(settings, serverProviders).instanceId === instanceId &&
        readEnvironmentScope(environmentId, AuthSettingsWriteScope);
      return persistInstance(
        instanceId,
        next,
        shouldClearTextGen ? DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection : undefined,
      );
    },
  );

  const enableInstance = useStableCallback(
    (instanceId: ProviderInstanceId, next: ProviderInstanceConfig) =>
      persistInstance(instanceId, next),
  );

  const deleteInstance = useStableCallback(
    async (
      instanceId: ProviderInstanceId,
      instance: ProviderInstanceConfig,
      skipConfirm = false,
      emptyWebProfile = false,
    ) => {
      const web = instance.driver === "acpRegistry" && isWebChatInstance(instanceId);
      if (!skipConfirm) {
        const confirmed = await settlePromise(() =>
          ensureLocalApi().dialogs.confirm(
            uiFormat(
              web
                ? "Remove web profile “{0}” and clear all its site sign-ins, caches and layouts? Chat history will be kept."
                : "Remove the account “{0}” from Quazar Agents? Your chat history will be preserved. Choose another account to continue your chats.",
              [providerInstanceName(instance)],
            ),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag !== "Success" || !confirmed.value) return false;
      }
      if (web && !emptyWebProfile) {
        const launch = isLocalGatewayEnvironment && window.desktopBridge?.webChat;
        const result = launch
          ? await launch({ mode: "removeProfile", profileId: instanceId }).catch(() => undefined)
          : undefined;
        if (!result?.changed || result.error) {
          toastManager.add({
            type: "error",
            title: uiText("Could not remove the web profile"),
            description:
              result?.error ?? uiText("Open the local desktop app to remove this profile."),
          });
          return false;
        }
      }
      const updateResult = await persistProviderInstance(
        instanceId === defaultInstanceIdForDriver(instance.driver)
          ? { operation: "forgetDefault", instanceId, driver: instance.driver }
          : { operation: instance.hidden ? "removeHidden" : "remove", instanceId },
      );
      if (updateResult._tag === "Failure") {
        const error = squashAtomCommandFailure(updateResult);
        toastManager.add({
          type: "error",
          title: "Could not delete provider instance",
          description: error instanceof Error ? error.message : "The settings update failed.",
        });
        return false;
      }
      if (skipConfirm) return true;

      if (instance.driver !== ProviderDriverKind.make("acpRegistry")) return true;
      if (providerConfigString(instance.config, "source") === "local") return true;
      const agentId = providerConfigString(instance.config, "agentId");
      if (agentId === null) return true;

      // Concurrent removals race client snapshots; let the server decide whether the agent remains in use.
      const uninstallResult = await uninstallAcpRegistryManagedBinary({
        environmentId,
        input: { agentId },
      });
      if (uninstallResult._tag === "Failure" && !isAtomCommandInterrupted(uninstallResult)) {
        const error = squashAtomCommandFailure(uninstallResult);
        toastManager.add({
          type: "warning",
          title: "Provider deleted, but managed files remain",
          description: error instanceof Error ? error.message : "Managed binary cleanup failed.",
        });
      }
      return true;
    },
  );

  const resetDefaultInstance = useStableCallback(async (driverKind: ProviderDriverKind) => {
    const instanceId = defaultInstanceIdForDriver(driverKind);
    const instance = settings.providerInstances?.[instanceId] ?? { driver: driverKind };
    const turnsOff =
      resolveProviderInstanceEnabled(instance) &&
      !resolveProviderInstanceEnabled({ driver: driverKind });
    const confirmed = await confirmProviderInstanceRemoval(
      `Reset the ${providerInstanceName(instance)} provider to its defaults?`,
      turnsOff ? " It will also be turned off." : "",
    );
    if (!confirmed) return;
    const result = await persistProviderInstance({ operation: "remove", instanceId });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "Could not reset provider instance",
        description: error instanceof Error ? error.message : "The settings update failed.",
      });
    }
  });

  const writeProjectOverride = useStableCallback(
    (instanceId: ProviderInstanceId, next: boolean | undefined) => {
      updateSettings({
        projectSettingsOverrides: buildProviderInstanceOverridePatch(
          settings,
          projectIds,
          instanceId,
          next,
        ),
      });
    },
  );

  const setProviderRuntimeModeDefault = useStableCallback(
    (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode | null) => {
      updateSettings({ providerRuntimeModeDefaults: { [instanceId]: runtimeMode } });
    },
  );
  const openAddInstanceDialog = useStableCallback(() => {
    setAccountDriver(undefined);
    setIsAddInstanceDialogOpen(true);
  });
  const webAccounts = rows.filter(
    (row) => isWebChatInstance(row.instanceId) && row.driver === "acpRegistry",
  );
  const activeWebId =
    selectedRow && isWebChatInstance(selectedRow.instanceId)
      ? selectedRow.instanceId
      : (webAccounts[0]?.instanceId ?? ProviderInstanceId.make("web-ai"));
  const activeWebInstance = settings.providerInstances[activeWebId];
  const [webRevision, setWebRevision] = useState(0);
  const [pickedWeb, setPickedWeb] = useState<{
    profileId: ProviderInstanceId;
    site: string;
    custom?: DesktopWebChatSite | undefined;
  }>();
  const chosenWeb = pickedWeb?.profileId === activeWebId ? pickedWeb : undefined;
  const chosenSite = chosenWeb?.site ?? "chatgpt";
  const connectWeb = async (another = false) => {
    if (connectingWeb || !canManageProviders || readOnly || !window.desktopBridge?.webChat)
      return false;
    setConnectingWeb(true);
    try {
      const launch = window.desktopBridge.webChat;
      const webId = another
        ? ProviderInstanceId.make(
            await freeWebProfile(
              webAccounts
                .filter((row) => !row.explicitInstance?.hidden)
                .map((row) => row.instanceId),
              chosenSite,
              (profileId) => launch({ mode: "sites", profileId }),
              Object.keys(settings.providerInstances),
              chosenWeb?.custom?.url,
            ),
          )
        : activeWebId;
      const webInstance = settings.providerInstances[webId];
      if (webInstance?.hidden) throw Error(uiText("Restore the hidden web profile first."));
      const { script, runtime, error } = await launch({
        site: "chatgpt",
        mode: "setup",
      });
      if (!script || !runtime)
        throw Error(error ?? uiText("The web chat component is unavailable."));
      const prior = webInstance?.config;
      if (
        webInstance &&
        (webInstance.driver !== "acpRegistry" ||
          !prior ||
          typeof prior !== "object" ||
          !("commandArgs" in prior) ||
          !Array.isArray(prior.commandArgs) ||
          !String(prior.commandArgs[0]).endsWith("web-assistant-acp.mjs"))
      ) {
        throw Error(uiText("Another connection already uses the name web-ai."));
      }
      const next = {
        driver: ProviderDriverKind.make("acpRegistry"),
        displayName: "Web AI · " + (webProfileNumber(webId) ?? webId.slice(-6)),
        providerGroup: uiText("Web chats"),
        routingRole: "assistant" as const,
        accountTier: "unknown" as const,
        ...webInstance,
        enabled: true,
        hidden: false,
        environment: [
          ...(webInstance?.environment ?? []).filter(
            (entry) =>
              ![
                "ELECTRON_RUN_AS_NODE",
                "QAGENTS_WEB_AI_PROFILE",
                "QAGENTS_CHAT_PROVIDER",
                "MT_WEB_AI_PROFILE",
                "MT_CHAT_PROVIDER",
              ].includes(entry.name),
          ),
          { name: "ELECTRON_RUN_AS_NODE", value: "1", sensitive: false },
          { name: "QAGENTS_WEB_AI_PROFILE", value: webId, sensitive: false },
        ],
        config: {
          customModels: Object.keys(webSites),
          ...(prior && typeof prior === "object" ? prior : {}),
          source: "local",
          commandPath: runtime,
          commandArgs: [script],
        },
      };
      const saved = await persistProviderInstance({
        operation: webInstance ? "upsert" : "create",
        instanceId: webId,
        instance: next,
      });
      if (saved._tag === "Failure") throw squashAtomCommandFailure(saved);
      if (another) {
        const custom = chosenWeb?.custom;
        if (custom) {
          const added = await launch({
            mode: "addSite",
            profileId: webId,
            url: custom.url,
            name: custom.name,
          });
          if (added.error) throw Error(added.error);
        }
        setPickedWeb({ profileId: webId, site: chosenSite, custom });
      }
      setSelectedInstanceId(webId);
      if (another) {
        const opened = await launch({ mode: "open", profileId: webId, site: chosenSite });
        setWebRevision((n) => n + 1);
        if (opened.error) throw Error(opened.error);
      }
      const refreshed = await refreshServerProviders({
        environmentId,
        input: { instanceId: webId, refreshModels: true },
      });
      if (refreshed._tag === "Failure") throw squashAtomCommandFailure(refreshed);
      toastManager.add({
        type: "success",
        title: uiText("Web chats connected"),
        description: uiText("Choose a site and open the layout editor."),
      });
      return true;
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: uiText("Could not connect web chats"),
        description: cause instanceof Error ? cause.message : uiText("Check provider access."),
      });
      return false;
    } finally {
      setConnectingWeb(false);
    }
  };
  const [removingProvider, setRemovingProvider] = useState(false);
  const removeProvider = async () => {
    if (!selectedRow || selectedGroupId === null || removingProvider || readOnly) return;
    const confirmed = await settlePromise(() =>
      ensureLocalApi().dialogs.confirm(
        uiFormat(
          selectedRow.driver === "acpRegistry" && isWebChatInstance(selectedRow.instanceId)
            ? "Remove “{0}” and clear sign-ins, cache and layouts for the selected web profiles ({1})? Chat history will be kept."
            : "Remove the provider “{0}” from the list? Selected profiles: {1}. Quazar Agents will remove the selected accounts and clear the built-in profile settings. Other sign-ins, chat history and the installed application will be preserved.",
          [groupLabel(selectedGroupId, selectedRow), selectedAccounts.length],
        ),
        { variant: "destructive" },
      ),
    );
    if (confirmed._tag !== "Success" || !confirmed.value) return;
    setRemovingProvider(true);
    try {
      for (const row of selectedAccounts) {
        const instance = row.explicitInstance ?? { driver: row.driver };
        const done = await deleteInstance(row.instanceId, instance, true);
        if (!done) return;
      }
      setSelectedInstanceId(null);
    } finally {
      setRemovingProvider(false);
    }
  };

  // Resolve both entry points against the actual row. The menu may belong to
  // a different account than the one open in the settings pane.
  const addAccountAction = (row: InstanceRow) => {
    if (
      !canAddProvider ||
      !canWriteSettings ||
      !isManagedDriverAllowed(managedPolicy, row.driver)
    ) {
      return undefined;
    }
    const catalog = freeCatalogService(row.explicitInstance);
    if (catalog === "kilo" || catalog === "zen") return undefined;
    const config = row.explicitInstance?.config;
    if (
      row.driver === "acpRegistry" &&
      config &&
      typeof config === "object" &&
      "directChat" in config
    ) {
      const template = canConnectApi && accountTemplate(row.explicitInstance);
      if (!template) return undefined;
      return {
        id: "add-api" as const,
        label: uiText("Add API account"),
        open: () => setApiTemplate(template),
      };
    }
    const web = row.driver === "acpRegistry" && isWebChatInstance(row.instanceId);
    if (
      web &&
      (!isLocalGatewayEnvironment ||
        !canManageProviders ||
        !window.desktopBridge?.webChat ||
        connectingWeb)
    ) {
      return undefined;
    }
    return {
      id: "add-account" as const,
      label: uiText("Add account"),
      open: () => {
        if (web) void connectWeb(true);
        else if (row.driver === "codex") setIsAddCodexAccountOpen(true);
        else {
          setAccountDriver(row.driver);
          setIsAddInstanceDialogOpen(true);
        }
      },
    };
  };
  const selectedAddAction = selectedRow && addAccountAction(selectedRow);

  const changeAccountVisibility = async (row: InstanceRow) => {
    if (readOnly || !canManageProviders || changingVisibility) return;
    const instance = row.explicitInstance ?? { driver: row.driver };
    setChangingVisibility(true);
    try {
      if (instance.hidden) {
        const result = await persistProviderInstance({
          operation: "restoreHidden",
          instanceId: row.instanceId,
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: uiText("Could not restore the account"),
            description:
              error instanceof Error
                ? uiText(error.message)
                : uiText("The settings update failed."),
          });
        }
        return;
      }
      if (
        (await persistInstance(row.instanceId, { ...instance, hidden: true })) &&
        selectedRow?.instanceId === row.instanceId
      ) {
        setShowProviderSettings(true);
        setSelectedInstanceId(
          selectedAccounts.find((account) => account.instanceId !== row.instanceId)?.instanceId ??
            null,
        );
      }
    } finally {
      setChangingVisibility(false);
    }
  };

  const openAccountMenu = async (event: MouseEvent<HTMLButtonElement>, row: InstanceRow) => {
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const position =
      event.clientX === 0 && event.clientY === 0
        ? { x: bounds.left, y: bounds.bottom }
        : { x: event.clientX, y: event.clientY };
    const provider = lookup.get(row.instanceId);
    const instance = row.explicitInstance ?? { driver: row.driver };
    const managedLogin =
      row.driver === "codex" && readCodexSetupMode(instance.config) === "managed";
    const addAction = addAccountAction(row);
    const result = await settlePromise(() =>
      ensureLocalApi().contextMenu.show<
        "settings" | "visibility" | "limits" | "logout" | "delete" | "add-api" | "add-account"
      >(
        [
          { id: "settings", label: uiText("Account settings") },
          ...(addAction ? [{ id: addAction.id, label: addAction.label }] : []),
          {
            id: "visibility",
            label: instance.hidden ? uiText("Show account") : uiText("Hide account"),
            disabled: readOnly || changingVisibility,
          },
          ...(provider?.auth.subscriptionSharing
            ? [{ id: "limits" as const, label: uiText("Codex usage sign-in"), disabled: readOnly }]
            : []),
          ...(provider?.auth.status === "authenticated" &&
          (managedLogin || provider.accountLogin?.supportsLogout)
            ? [{ id: "logout" as const, label: uiText("Sign out"), disabled: readOnly }]
            : []),
          ...(row.explicitInstance || row.isDefault
            ? [
                {
                  id: "delete" as const,
                  label: uiText("Remove sign-in"),
                  destructive: true,
                  disabled: readOnly,
                },
              ]
            : []),
        ],
        position,
      ),
    );
    if (result._tag !== "Success") return;
    switch (result.value) {
      case "settings":
        setSelectedInstanceId(row.instanceId);
        setShowProviderSettings(false);
        break;
      case "add-account":
      case "add-api":
        if (addAction?.id === result.value) addAction.open();
        break;
      case "visibility":
        await changeAccountVisibility(row);
        break;
      case "limits":
        if (provider) setQuickQuotaLogin(provider);
        break;
      case "logout": {
        if (readOnly) return;
        const confirmed = await settlePromise(() =>
          ensureLocalApi().dialogs.confirm(
            row.isDefault && !managedLogin
              ? uiText(
                  "Sign out? If you use this account in Codex CLI, you will need to sign in there again too.",
                )
              : uiText(
                  "Sign out of this account? You will need to sign in again to send new requests.",
                ),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag !== "Success" || !confirmed.value) return;
        const request = { environmentId, input: { instanceId: row.instanceId } };
        if (managedLogin) await logoutProviderAuth(request);
        else await logoutProviderAccount(request);
        break;
      }
      case "delete":
        if (!readOnly) await deleteInstance(row.instanceId, instance);
        break;
    }
  };

  const stableUpdateModelPreferences = useStableCallback(updateModelPreferences);
  const stableToggleModelFavorite = useStableCallback(toggleModelFavorite);
  const actions: ProviderInstanceRowActions = {
    acceptUrlAuthentication,
    runProviderUpdate,
    updateInstance,
    enableInstance,
    resetDefaultInstance,
    writeProjectOverride,
    updateModelPreferences: stableUpdateModelPreferences,
    toggleModelFavorite: stableToggleModelFavorite,
    selectInstance: (id) => {
      setSelectedInstanceId(id);
      setShowProviderSettings(false);
    },
    setProviderRuntimeModeDefault,
  };
  // resolveModelPreferences falls back to a fresh `[]`; keep it stable for the rows.
  const favorites = settings.favorites.length > 0 ? settings.favorites : NO_FAVORITES;

  const representativeProjectId = projectIds[0];
  const renderProviderInstance = (row: InstanceRow, mode: "list" | "editor") => {
    const showProjectOverride =
      representativeProjectId !== undefined && supportsProjectProviderOverrides;
    return (
      <ProviderInstanceRow
        key={row.instanceId}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={row.instanceId}
        driver={row.driver}
        explicitInstance={row.explicitInstance}
        isDefault={row.isDefault}
        isDirty={row.isDirty === true}
        mode={mode}
        onAccountContextMenu={
          mode === "list" ? (event) => void openAccountMenu(event, row) : undefined
        }
        selected={
          mode === "list" && !showProviderSettings && selectedRow?.instanceId === row.instanceId
        }
        readOnly={readOnly}
        canWriteSettings={canWriteSettings}
        liveProvider={lookup.get(row.instanceId)}
        isUpdateDispatching={updatingProviderInstanceIds.has(row.instanceId)}
        showProjectOverride={showProjectOverride}
        projectOverrideValue={
          showProjectOverride
            ? settings.projectSettingsOverrides[representativeProjectId]?.providerInstances?.[
                row.instanceId
              ]?.enabled
            : undefined
        }
        projectOverrideEffectiveEnabled={
          showProjectOverride
            ? resolveProjectProviderInstanceEnabled(
                settings,
                representativeProjectId,
                row.instanceId,
              )
            : false
        }
        modelPreferences={settings.providerModelPreferences?.[row.instanceId]}
        favorites={favorites}
        providerRuntimeModeDefault={
          Object.hasOwn(settings.providerRuntimeModeDefaults, row.instanceId)
            ? settings.providerRuntimeModeDefaults[row.instanceId]
            : undefined
        }
        defaultRuntimeMode={settings.defaultRuntimeMode}
        actions={actions}
      />
    );
  };

  return (
    <>
      <SettingsSection
        {...searchableSetting("providers")}
        variant="plain"
        titleAction={
          canAddProvider ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    onClick={openAddInstanceDialog}
                    aria-label="Add provider"
                  >
                    <PlusIcon />
                  </Button>
                }
              />
              <TooltipPopup side="top">Add provider</TooltipPopup>
            </Tooltip>
          ) : null
        }
        headerAction={
          // The ghost button's padding would inset its label, so pull the text to the card edge.
          <div className="-me-2 flex min-w-0 items-center gap-2">
            <ProviderUpdatesAction />
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={isRefreshingProviders || !canRefreshProviders}
                    aria-busy={isRefreshingProviders}
                    onClick={() => void refreshProviders()}
                  >
                    <RefreshIcon refreshing={isRefreshingProviders} />
                    <span className="sr-only">Refresh provider status</span>
                    <span className="hidden min-w-0 truncate sm:inline">
                      {isRefreshingProviders ? (
                        "Refreshing providers"
                      ) : (
                        <ProviderLastChecked environmentId={environmentId} />
                      )}
                    </span>
                  </Button>
                }
              />
              <TooltipPopup side="top">Refresh provider status</TooltipPopup>
            </Tooltip>
          </div>
        }
      >
        {deviceTabs ? (
          <div className="flex min-h-11 min-w-0 items-center gap-2 px-3 sm:px-4">{deviceTabs}</div>
        ) : null}
        <SettingsRow
          title="New thread permissions"
          description="Fallback permission mode for provider instances without an override."
          managed={managedSettingDenial(managedPolicy, "defaultRuntimeMode")}
          control={
            <Select
              value={settings.defaultRuntimeMode}
              onValueChange={(value) => {
                if (
                  value === "approval-required" ||
                  value === "auto-accept-edits" ||
                  value === "auto" ||
                  value === "full-access"
                ) {
                  updateSettings({ defaultRuntimeMode: value });
                }
              }}
              disabled={readOnly}
            >
              <SelectTrigger size="sm" aria-label="Default new thread permissions">
                <SelectValue>{runtimeModeLabel(settings.defaultRuntimeMode)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {RUNTIME_MODE_OPTIONS.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    disabled={managedRuntimeModeDenial(managedPolicy, option.value) !== undefined}
                  >
                    {uiText(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        {selectedRow ? (
          <SettingsRow
            title={`Free accounts · ${providerClients.get(selectedRow.driver)?.label ?? selectedRow.driver}`}
            description="Applies to this provider on this environment. Keeps sign-ins, settings and chat history."
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={readOnly || isTogglingFreeAccounts || freeAccountChanges.length === 0}
                aria-busy={isTogglingFreeAccounts}
                onClick={async () => {
                  setIsTogglingFreeAccounts(true);
                  try {
                    for (const change of freeAccountChanges) {
                      if (!(await updateInstance(change.instanceId, change.previous, change.next)))
                        break;
                    }
                  } finally {
                    setIsTogglingFreeAccounts(false);
                  }
                }}
              >
                {hasPausedFreeAccounts ? "Resume free accounts" : "Pause free accounts"} (
                {freeAccountChanges.length})
              </Button>
            }
          />
        ) : null}
        {readOnly ? (
          <SettingsGroup divided={false} className="overflow-hidden">
            <SettingsRow
              title="Limited permissions"
              description={`This session can view ${environmentLabel}'s providers but can't change their settings.`}
            />
          </SettingsGroup>
        ) : null}
        <SettingsGroup
          divided={false}
          className={cn(
            providerCardHeightClassName,
            "overflow-hidden @min-[48rem]/providers:grid @min-[48rem]/providers:grid-cols-[17rem_minmax(0,1fr)]",
          )}
        >
          <div className="border-b border-border/60 bg-muted/10 @min-[48rem]/providers:flex @min-[48rem]/providers:min-h-0 @min-[48rem]/providers:flex-col @min-[48rem]/providers:border-r @min-[48rem]/providers:border-b-0">
            <ScrollArea
              scrollFade
              chainVerticalScroll
              className="@min-[48rem]/providers:min-h-0 @min-[48rem]/providers:flex-1"
            >
              <div className="divide-y divide-border/50">
                <div className="space-y-2 px-2.5 py-2">
                  <Input
                    type="search"
                    aria-label="Find an account"
                    placeholder="Search accounts"
                    value={accountSearch}
                    onChange={(event) => setAccountSearch(event.target.value)}
                  />
                  <select
                    className="h-8 w-full rounded-md border bg-background px-2 text-xs"
                    aria-label="Group accounts"
                    value={accountGrouping}
                    onChange={(event) => setAccountGrouping(event.target.value as AccountGrouping)}
                  >
                    {Object.entries(groupingChoices).map(([id, label]) => (
                      <option key={id} value={id}>
                        {uiText(label)}
                      </option>
                    ))}
                  </select>
                  {hiddenAccounts.length > 0 && (
                    <>
                      <button
                        type="button"
                        aria-expanded={showHiddenAccounts}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted/40 aria-expanded:bg-muted"
                        onClick={() => setShowHiddenAccounts((value) => !value)}
                      >
                        {uiFormat("Hidden accounts ({0})", [hiddenAccounts.length])}
                        <span aria-hidden>{showHiddenAccounts ? "−" : "+"}</span>
                      </button>
                      {showHiddenAccounts && (
                        <ul className="divide-y divide-border/60 rounded-md border border-border/60">
                          {!matchingHiddenAccounts.length && (
                            <li className="p-2 text-xs text-muted-foreground">
                              {uiText("No matching accounts")}
                            </li>
                          )}
                          {matchingHiddenAccounts.map((row) => {
                            const instance = row.explicitInstance!;
                            const name = providerInstanceName(instance);
                            const disabled =
                              readOnly ||
                              !canManageProviders ||
                              changingVisibility ||
                              removingProvider;
                            return (
                              <li key={row.instanceId} className="space-y-1 px-2 py-2 text-xs">
                                <div className="wrap-anywhere font-medium">{name}</div>
                                <div className="wrap-anywhere text-2xs text-muted-foreground">
                                  {lookup.get(row.instanceId)?.auth.email || row.instanceId}
                                </div>
                                {!resolveProviderInstanceEnabled(instance) && (
                                  <div className="text-2xs text-muted-foreground">
                                    {uiText("Restoring keeps this account disabled.")}
                                  </div>
                                )}
                                <div className="flex flex-wrap gap-1">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    aria-label={uiFormat("Restore {0}", [name])}
                                    disabled={disabled}
                                    onClick={() => void changeAccountVisibility(row)}
                                  >
                                    {uiText("Restore")}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost-destructive"
                                    aria-label={uiFormat("Delete {0}", [name])}
                                    disabled={disabled}
                                    onClick={async () => {
                                      setChangingVisibility(true);
                                      try {
                                        await deleteInstance(row.instanceId, instance);
                                      } finally {
                                        setChangingVisibility(false);
                                      }
                                    }}
                                  >
                                    {uiText("Delete")}
                                  </Button>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </>
                  )}
                  {hiddenAccountCount > 0 && (
                    <button
                      type="button"
                      aria-pressed={showHiddenProviders}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/40 aria-pressed:bg-muted aria-pressed:text-foreground"
                      onClick={() => setShowHiddenProviders((value) => !value)}
                    >
                      <span>Disabled and hidden profiles</span>
                      <span className="tabular-nums">{hiddenAccountCount}</span>
                    </button>
                  )}
                </div>
                {groupedDisplay && !displayedAccounts.length ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground">
                    <p>No matching accounts</p>
                    {canConnectApi && accountSearch.trim() && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {(["custom", "loopback"] as const).map((choice) => (
                          <Button
                            key={choice}
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              const { url, models } = apiDefaults(choice);
                              setApiTemplate({ choice, url, models });
                            }}
                          >
                            {choice === "custom"
                              ? "Add OpenAI-compatible API"
                              : "Connect local API"}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}
                {groupedDisplay
                  ? displayedAccounts.map(([label, accounts]) => (
                      <details open key={accountGrouping + label}>
                        <summary className="cursor-pointer bg-muted/20 px-3 py-2 text-xs font-medium">
                          {label} · {accounts.length}
                        </summary>
                        <div className="ml-3 border-l border-border/60">
                          {accounts.map((row) => renderProviderInstance(row, "list"))}
                        </div>
                      </details>
                    ))
                  : [...providerGroups].map(([groupId, members]) => (
                      <div key={groupId}>
                        <button
                          type="button"
                          className="flex w-full cursor-pointer justify-between gap-2 bg-muted/20 px-3 py-2 text-left text-xs font-medium hover:bg-muted/40"
                          aria-expanded={selectedGroupId === groupId}
                          aria-current={
                            selectedGroupId === groupId && showProviderSettings ? "true" : undefined
                          }
                          onClick={() => {
                            setSelectedInstanceId(members[0]!.instanceId);
                            setShowProviderSettings(true);
                          }}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <ProviderInstanceIcon
                              driverKind={members[0]!.driver}
                              instanceId={members[0]!.instanceId}
                              displayName={groupLabel(groupId, members[0]!)}
                              size="compact"
                            />
                            <span className="truncate">{groupLabel(groupId, members[0]!)}</span>
                          </span>
                        </button>
                        {selectedGroupId === groupId ? (
                          <div className="ml-3 border-l border-border/60">
                            {members.map((row) => renderProviderInstance(row, "list"))}
                          </div>
                        ) : null}
                      </div>
                    ))}
                {canAddProvider ? (
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-3 px-3 py-3 text-left text-sm text-muted-foreground transition-colors outline-none hover:bg-muted/25 hover:text-foreground focus-visible:bg-muted/25 focus-visible:text-foreground sm:px-4"
                    onClick={openAddInstanceDialog}
                  >
                    <PlusIcon className="size-4 shrink-0" />
                    Add provider
                  </button>
                ) : null}
              </div>
            </ScrollArea>
          </div>

          <div
            data-provider-detail
            data-space-ambient
            className="relative isolate min-w-0 @min-[48rem]/providers:min-h-0"
          >
            {selectedRow ? (
              <ScrollArea scrollFade chainVerticalScroll className="@min-[48rem]/providers:h-full">
                {/* Flat sections run dividers edge to edge and inset text like the list beside them. */}
                <div className="space-y-6 py-4">
                  {showProviderSettings ? (
                    <SettingsSection title={groupLabel(selectedGroupId!, selectedRow)}>
                      {selectedProviderUpdate ? (
                        <SettingsRow
                          title="Application updates"
                          control={
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={
                                readOnly ||
                                updatingProviderInstanceIds.has(
                                  selectedProviderUpdate.instanceId,
                                ) ||
                                isProviderUpdateActive(selectedProviderUpdate)
                              }
                              onClick={() => void runProviderUpdate(selectedProviderUpdate)}
                            >
                              Refresh
                            </Button>
                          }
                        />
                      ) : null}
                      {selectedRow.driver !== "acpRegistry" ? (
                        <ProviderSharedBinaryPath
                          key={selectedGroupId}
                          value={
                            settings.providerRuntimePreferences[selectedGroupId!]?.binaryPath ?? ""
                          }
                          disabled={readOnly}
                          onSave={(binaryPath) =>
                            updateSettings({
                              providerRuntimePreferences: {
                                [selectedGroupId!]: binaryPath ? { binaryPath } : null,
                              },
                            })
                          }
                        />
                      ) : null}
                      <SettingsRow
                        title="Manage accounts"
                        description="Select an account on the left to change its settings or sign-in."
                        control={
                          selectedAddAction ? (
                            <Button size="sm" variant="outline" onClick={selectedAddAction.open}>
                              Add account
                            </Button>
                          ) : undefined
                        }
                      />
                      <SettingsRow
                        title="Provider removal"
                        control={
                          <Button
                            size="sm"
                            variant="ghost-destructive"
                            disabled={readOnly || removingProvider}
                            onClick={() => void removeProvider()}
                          >
                            Remove provider
                          </Button>
                        }
                      />
                    </SettingsSection>
                  ) : (
                    <>
                      <SettingsSection title="Account">
                        {selectedAddAction ? (
                          <SettingsRow
                            title="Accounts"
                            description="Some providers share a sign-in unless a separate profile is configured."
                            control={
                              <Button size="sm" variant="outline" onClick={selectedAddAction.open}>
                                {selectedAddAction.label}
                              </Button>
                            }
                          />
                        ) : null}
                        {selectedRow.driver === "codex" ? (
                          <SettingsRow
                            title="Sign-in method"
                            description={
                              readCodexSetupMode(selectedRow.explicitInstance?.config) === "managed"
                                ? "ChatGPT Sharing"
                                : "Direct Codex sign-in"
                            }
                          />
                        ) : null}
                        <SettingsRow
                          title={
                            selectedRow.explicitInstance?.hidden
                              ? "Account hidden"
                              : "Account visibility"
                          }
                          description="Hidden accounts are removed from the model and usage lists. Your sign-in and chat history are preserved."
                          control={
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={readOnly || changingVisibility}
                              onClick={() => void changeAccountVisibility(selectedRow)}
                            >
                              {selectedRow.explicitInstance?.hidden
                                ? "Show account"
                                : "Hide account"}
                            </Button>
                          }
                        />
                        {selectedRow.explicitInstance?.expiresAt ? (
                          <SettingsRow
                            title="Temporary sign-in"
                            description={uiFormat("Will be removed on {0}.", [
                              new Date(selectedRow.explicitInstance.expiresAt).toLocaleString(),
                            ])}
                          />
                        ) : null}
                        {selectedRow.explicitInstance ? (
                          <SettingsRow
                            title="Remove sign-in"
                            description="Removes the sign-in from Quazar Agents. Your chat history is preserved."
                            control={
                              <Button
                                size="sm"
                                variant="ghost-destructive"
                                disabled={readOnly}
                                onClick={() =>
                                  void deleteInstance(
                                    selectedRow.instanceId,
                                    selectedRow.explicitInstance!,
                                  )
                                }
                              >
                                Remove sign-in
                              </Button>
                            }
                          />
                        ) : null}
                        {selectedProvider?.auth.subscriptionSharing ? (
                          <SettingsRow
                            title="Codex usage limits"
                            control={
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={readOnly}
                                onClick={() => setQuickQuotaLogin(selectedProvider)}
                              >
                                Connect a sign-in for usage limits
                              </Button>
                            }
                          />
                        ) : null}
                      </SettingsSection>
                      {renderProviderInstance(selectedRow, "editor")}
                    </>
                  )}
                </div>
              </ScrollArea>
            ) : (
              <div className="p-6 text-sm text-muted-foreground">
                {targetInstanceMissing
                  ? "This provider instance is no longer available on this device."
                  : "No providers configured."}
              </div>
            )}
          </div>
        </SettingsGroup>
      </SettingsSection>

      <ModelComparison
        key={environmentId}
        providers={serverProviders}
        accounts={settings.providerInstances}
        snapshot={settings.modelBenchmarkSnapshot}
      />
      <SettingsSection title="Automatic model selection">
        <AutoModelPool
          providers={serverProviders}
          settings={settings}
          disabled={readOnly || !canWriteSettings}
          onChange={updateSettings}
        />
        <SettingsRow
          title="Parallel helpers"
          description="Prefer the active model for independent tasks. Each helper receives a separate brief. Explicit choices take priority."
          control={
            <select
              className="h-8 rounded border border-border bg-background px-2 text-sm"
              aria-label="Parallel helpers"
              disabled={readOnly || !canWriteSettings}
              value={settings.parallelHelperMode ?? "profile"}
              onChange={(event) =>
                updateSettings({
                  parallelHelperMode:
                    event.target.value === "same"
                      ? "same"
                      : event.target.value === "route"
                        ? "route"
                        : "profile",
                })
              }
            >
              <option value="profile">Follow work profile</option>
              <option value="same">Prefer current model</option>
              <option value="route">Use normal routing</option>
            </select>
          }
        />

        <SettingsRow
          title="Task analysis"
          description="History stays in Quazar Agents. Kilo receives the task type and anonymized model scores. OmniRoute receives model names and up to 720 characters of the current message."
          control={
            <select
              aria-label="Task analysis"
              className="h-8 rounded border border-border bg-background px-2 text-sm"
              disabled={readOnly || !canWriteSettings}
              value={settings.autoRoutingAdvisor ?? "offline"}
              onChange={(event) =>
                updateSettings({
                  autoRoutingAdvisor:
                    event.target.value === "online"
                      ? "online"
                      : event.target.value === "online-free"
                        ? "online-free"
                        : "offline",
                })
              }
            >
              <option value="offline">Offline</option>
              <option
                value="online-free"
                disabled={
                  !(
                    settings.providerInstances[ProviderInstanceId.make("qagents-free-kilo")] ??
                    settings.providerInstances[ProviderInstanceId.make("mt-free-kilo")]
                  )?.enabled
                }
              >
                Online · Kilo Free
              </option>
              <option value="online">Online · OmniRoute</option>
            </select>
          }
        />
      </SettingsSection>
      {supportsDirectApi && (
        <GatewaySettings
          key={environmentId}
          environmentId={environmentId}
          accounts={settings.providerInstances}
          local={isLocalGatewayEnvironment}
          canConnect={canConnectApi}
          newAccount={
            apiTemplate
              ? { template: apiTemplate, close: () => setApiTemplate(undefined) }
              : undefined
          }
        />
      )}
      {isLocalGatewayEnvironment &&
      settings.providerInstances[ProviderInstanceId.make("omniroute-free")] ? (
        <SettingsSection title="OmniRoute">
          <SettingsRow
            title="Models and accounts"
            description="Browse free routes and connect accounts. The gateway starts on demand."
            control={
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void ensureLocalApi().shell.openExternal(
                    "http://127.0.0.1:20128/dashboard/providers",
                  )
                }
              >
                Open catalog
              </Button>
            }
          />
          <SettingsRow
            title="Routes"
            description="Model combinations, selection order and fallback routes."
            control={
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void ensureLocalApi().shell.openExternal(
                    "http://127.0.0.1:20128/dashboard/combos",
                  )
                }
              >
                Configure
              </Button>
            }
          />
        </SettingsSection>
      ) : null}

      {isLocalGatewayEnvironment && window.desktopBridge?.webChat ? (
        <SettingsSection title="Web providers">
          <SettingsRow
            title="Web chats in Quazar Agents"
            description="Each profile holds one account per site. Choose a site below, then add an account to sign in using the first available profile."
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={connectingWeb || !canManageProviders || readOnly || !canAddProvider}
                onClick={() => void connectWeb()}
              >
                {connectingWeb
                  ? "Connecting…"
                  : activeWebInstance
                    ? "Refresh connection"
                    : "Connect"}
              </Button>
            }
          />
          {webAccounts.length > 0 ? (
            <SettingsRow
              title="Web chat account"
              description="Each profile has its own sign-ins, conversations and site layouts."
              control={
                <div className="flex flex-wrap gap-2">
                  <select
                    aria-label="Web chat account"
                    className="h-8 max-w-48 rounded border border-border bg-background px-2 text-sm"
                    disabled={connectingWeb}
                    value={activeWebId}
                    onChange={(event) =>
                      setSelectedInstanceId(ProviderInstanceId.make(event.target.value))
                    }
                  >
                    {webAccounts.map((row) => (
                      <option key={row.instanceId} value={row.instanceId}>
                        {webProfileNumber(row.instanceId) === undefined
                          ? (row.explicitInstance?.displayName ?? row.instanceId)
                          : "Web AI · " + webProfileNumber(row.instanceId)}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={connectingWeb || !canManageProviders || !canAddProvider || readOnly}
                    onClick={() => void connectWeb(true)}
                  >
                    {uiText("Add account")} ·{" "}
                    {chosenWeb?.custom?.name ?? webSites[chosenSite]?.name}
                  </Button>
                </div>
              }
            />
          ) : null}
          <SettingsRow
            title="Site window"
            description="The @web, @layout and @models commands are available in chat."
            control={
              <WebChatControls
                key={activeWebId + "/" + webRevision}
                profileId={activeWebId}
                environmentId={environmentId}
                initialSite={chosenSite}
                onPick={(site, custom) => setPickedWeb({ profileId: activeWebId, site, custom })}
                onEmpty={
                  activeWebInstance
                    ? async () => {
                        const removed = await deleteInstance(
                          activeWebId,
                          activeWebInstance,
                          true,
                          true,
                        );
                        if (removed) {
                          setPickedWeb(undefined);
                          setSelectedInstanceId(
                            webAccounts.find((row) => row.instanceId !== activeWebId)?.instanceId ??
                              null,
                          );
                        }
                        return removed;
                      }
                    : undefined
                }
                connect={activeWebInstance?.enabled ? undefined : () => connectWeb()}
                disabled={
                  readOnly ||
                  !canManageProviders ||
                  connectingWeb ||
                  (!activeWebInstance && !canAddProvider)
                }
              />
            }
          />
          <SettingsRow
            title="Web chat assistant"
            description="Fixes the site adapter after an error. For an incorrect result, send @assistant and describe the expected reply."
            control={
              <select
                aria-label="Web chat assistant"
                className="h-8 max-w-60 rounded border border-border bg-background px-2 text-sm"
                disabled={readOnly || !canWriteSettings}
                value={JSON.stringify([
                  settings.webAssistantRepairSelection?.instanceId ?? "codex",
                  settings.webAssistantRepairSelection?.model ?? "qagents-auto",
                ])}
                onChange={(event) => {
                  const [instanceId, model] = JSON.parse(event.target.value) as [string, string];
                  updateSettings({
                    webAssistantRepairSelection: {
                      instanceId: ProviderInstanceId.make(instanceId),
                      model,
                    },
                  });
                }}
              >
                <option value={JSON.stringify(["codex", "qagents-auto"])}>
                  Auto · connected agents
                </option>
                {serverProviders
                  .filter(
                    (provider) =>
                      provider.status === "ready" &&
                      settings.providerInstances[provider.instanceId]?.routingRole !==
                        "assistant" &&
                      settings.providerInstances[provider.instanceId]?.routingRole !== "excluded" &&
                      settings.providerInstances[provider.instanceId]?.accountTier !== "paid-api",
                  )
                  .flatMap((provider) =>
                    provider.models.map((model) => (
                      <option
                        key={`${provider.instanceId}:${model.slug}`}
                        value={JSON.stringify([provider.instanceId, model.slug])}
                      >
                        {provider.displayName ?? provider.driver} · {model.name}
                      </option>
                    )),
                  )}
              </select>
            }
          />
        </SettingsSection>
      ) : null}

      <UsageProviderSettings
        key={environmentId}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        sources={settings.usageLimitSources}
        readOnly={readOnly}
      />

      {/* The server drops text generators under a provider allow-list. */}
      {managedPolicy?.limits?.providers?.allowedDrivers === undefined ? (
        <TextGeneratorsSettings
          key={`text-generators:${environmentId}`}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          providers={serverProviders}
          readOnly={readOnly}
        />
      ) : null}

      <SettingsSection title="Advanced">
        <SettingsRow
          id={searchableSetting("provider-health-check-interval").id}
          title={
            <span className="inline-flex items-center gap-1.5">
              {searchableSetting("provider-health-check-interval").title}
              <PolicyTooltip>
                This interval is configured here, then the shared Background activity policy decides
                whether provider probes may run when the timer fires. Custom intervals appear as
                Advanced in Maintenance settings.
              </PolicyTooltip>
            </span>
          }
          description={`Refresh provider status, versions, and models in the background. Set to 0 to disable. Minimum ${PROVIDER_HEALTH_INTERVAL_MIN_SECONDS} seconds.`}
          resetAction={
            providerHealthRefreshIntervalSeconds !== defaultProviderHealthRefreshIntervalSeconds ? (
              <span
                inert={!canWriteSettings}
                className={!canWriteSettings ? "opacity-50" : undefined}
              >
                <SettingResetButton
                  label="provider health check interval"
                  onClick={() =>
                    updateSettings(
                      backgroundActivityOverrideSettings(
                        settings.backgroundActivity,
                        resolvedBackgroundActivity,
                        { providerHealthRefreshInterval: undefined },
                      ),
                    )
                  }
                />
              </span>
            ) : null
          }
          control={
            <div
              inert={!canWriteSettings}
              aria-disabled={!canWriteSettings || undefined}
              className={cn(
                "flex shrink-0 items-center gap-2",
                !canWriteSettings && "opacity-50 select-none",
              )}
            >
              <ProviderHealthIntervalField
                valueSeconds={providerHealthRefreshIntervalSeconds}
                label="Provider health check interval"
                onCommit={(interval, options) =>
                  updateSettings(
                    backgroundActivityOverrideSettings(
                      settings.backgroundActivity,
                      resolvedBackgroundActivity,
                      { providerHealthRefreshInterval: interval },
                    ),
                    options,
                  )
                }
              />
              <span className="text-xs text-muted-foreground">seconds</span>
            </div>
          }
        />
        <CompactIdleThreadsRow />
      </SettingsSection>

      {isAddInstanceDialogOpen && !readOnly ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          {...(accountDriver ? { initialAccountDriver: accountDriver } : {})}
          onOpenChange={setIsAddInstanceDialogOpen}
          onCreated={setSelectedInstanceId}
        />
      ) : null}
      {quickQuotaLogin ? (
        <CodexUsageSignInDialog
          environmentId={environmentId}
          managed={quickQuotaLogin}
          onClose={() => setQuickQuotaLogin(null)}
        />
      ) : null}
      {isAddCodexAccountOpen && !readOnly ? (
        <AddManagedCodexAccountDialog
          environmentId={environmentId}
          onClose={() => setIsAddCodexAccountOpen(false)}
          onAccountCreated={(instanceId) => {
            setSelectedInstanceId(instanceId);
            setShowProviderSettings(false);
          }}
        />
      ) : null}
    </>
  );
}

interface ProviderInstanceRowActions {
  readonly acceptUrlAuthentication: (
    instanceId: ProviderInstanceId,
    action: AcpRegistryUrlAuthAction,
  ) => void;
  readonly runProviderUpdate: (
    candidate: Pick<ProviderSettingsUpdateCandidate, "driver" | "instanceId">,
    targetVersion?: string,
  ) => Promise<void>;
  readonly updateInstance: (
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly enableInstance: (
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
  ) => Promise<boolean>;
  readonly resetDefaultInstance: (driverKind: ProviderDriverKind) => Promise<void>;
  readonly writeProjectOverride: (
    instanceId: ProviderInstanceId,
    next: boolean | undefined,
  ) => void;
  readonly updateModelPreferences: ReturnType<typeof useUpdateEnvironmentModelPreferences>;
  readonly toggleModelFavorite: ReturnType<typeof useToggleEnvironmentModelFavorite>;
  readonly selectInstance: (instanceId: ProviderInstanceId) => void;
  readonly setProviderRuntimeModeDefault: (
    instanceId: ProviderInstanceId,
    runtimeMode: RuntimeMode | null,
  ) => void;
}

const NO_MODELS: ReadonlyArray<string> = [];

/** Stable props let this boundary return cached cards even when settings rebuild parent row elements. */
function ProviderInstanceRow({
  environmentId,
  environmentLabel,
  instanceId,
  driver,
  explicitInstance,
  isDefault,
  isDirty,
  mode,
  onAccountContextMenu,
  selected,
  readOnly,
  canWriteSettings,
  liveProvider,
  isUpdateDispatching,
  showProjectOverride,
  projectOverrideValue,
  projectOverrideEffectiveEnabled,
  modelPreferences,
  favorites,
  providerRuntimeModeDefault,
  defaultRuntimeMode,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly isDefault: boolean;
  readonly isDirty: boolean;
  readonly mode: "list" | "editor";
  readonly onAccountContextMenu: MouseEventHandler<HTMLButtonElement> | undefined;
  readonly selected: boolean;
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly liveProvider: ServerProvider | undefined;
  readonly isUpdateDispatching: boolean;
  readonly showProjectOverride: boolean;
  readonly projectOverrideValue: boolean | undefined;
  readonly projectOverrideEffectiveEnabled: boolean;
  readonly modelPreferences:
    | { readonly hiddenModels: ReadonlyArray<string>; readonly modelOrder: ReadonlyArray<string> }
    | undefined;
  readonly favorites: UnifiedSettings["favorites"];
  readonly providerRuntimeModeDefault: RuntimeMode | null | undefined;
  readonly defaultRuntimeMode: RuntimeMode;
  readonly actions: ProviderInstanceRowActions;
}) {
  const allProjects = useProjects();
  const managedPolicy = useManagedPolicy(environmentId);
  const secretSources = useSecretSources(environmentId);
  const acpProjects =
    mode === "editor" && liveProvider?.driver === "acpRegistry"
      ? allProjects.filter((project) => project.environmentId === environmentId)
      : undefined;
  const instance = explicitInstance ?? { driver };
  const driverOption = providerClients.get(driver);
  const updateCandidate =
    liveProvider !== undefined && isProviderSettingsUpdateCandidate(liveProvider)
      ? liveProvider
      : undefined;
  const isInstanceUpdateRunning =
    isUpdateDispatching || (liveProvider !== undefined && isProviderUpdateActive(liveProvider));
  const hiddenModels = modelPreferences?.hiddenModels ?? NO_MODELS;
  const modelOrder = modelPreferences?.modelOrder ?? NO_MODELS;
  const favoriteModels = Arr.filterMap(favorites, (favorite) =>
    favorite.provider === instanceId ? Result.succeed(favorite.model) : Result.failVoid,
  );
  const resetLabel = driverOption?.label ?? String(driver);
  const projectOverride = showProjectOverride
    ? {
        value: projectOverrideValue,
        effectiveEnabled: projectOverrideEffectiveEnabled,
        onChange: (next: boolean) => actions.writeProjectOverride(instanceId, next),
        onReset: () => actions.writeProjectOverride(instanceId, undefined),
      }
    : undefined;
  const codexSetupMode = driver === "codex" ? readCodexSetupMode(instance.config) : null;
  const recommendedVersion = liveProvider?.compatibilityAdvisory?.recommendedVersion;
  const canInstallRecommended =
    !readOnly &&
    liveProvider !== undefined &&
    Boolean(liveProvider.compatibilityAdvisory?.message) &&
    Boolean(recommendedVersion) &&
    liveProvider.versionAdvisory?.canInstallVersion === true;

  return (
    <ProviderInstanceCard
      onAccountContextMenu={onAccountContextMenu}
      environmentId={environmentId}
      secretSources={secretSources}
      acpProjects={acpProjects}
      projectOverride={projectOverride}
      onAcceptUrlAuth={
        readOnly ? undefined : (action) => actions.acceptUrlAuthentication(instanceId, action)
      }
      instanceId={instanceId}
      instance={instance}
      driverOption={driverOption}
      liveProvider={liveProvider}
      mode={mode}
      selected={selected}
      onSelect={mode === "list" ? () => actions.selectInstance(instanceId) : undefined}
      readOnly={readOnly}
      runtime={
        mode === "editor" && codexSetupMode === "managed" ? (
          <CodexManagedRuntimeFields
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
          />
        ) : undefined
      }
      canWriteSettings={canWriteSettings}
      setup={
        mode === "editor" && driver === "antigravity" ? (
          <ProviderSetupSection
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={instanceId}
            provider={liveProvider}
            binaryPath={configuredBinaryPath(instance.config)}
            authMethod={readAntigravityAuthMethod(instance.config)}
            enabled={resolveProviderInstanceEnabled(instance)}
            readOnly={readOnly}
            onEnable={() => actions.enableInstance(instanceId, { ...instance, enabled: true })}
          />
        ) : mode === "editor" && codexSetupMode === "managed" ? (
          <CodexSetupSection
            environmentId={environmentId}
            instanceId={instanceId}
            provider={liveProvider}
            mode={codexSetupMode}
            enabled={resolveProviderInstanceEnabled(instance)}
            readOnly={readOnly}
            onModeChange={(setupMode) =>
              actions.enableInstance(instanceId, {
                ...instance,
                enabled: true,
                config: {
                  ...(instance.config !== null && typeof instance.config === "object"
                    ? instance.config
                    : {}),
                  enabled: true,
                  setupMode,
                },
              })
            }
          />
        ) : mode === "editor" &&
          !readOnly &&
          liveProvider &&
          (liveProvider.setup?.canAuthenticate ||
            (liveProvider.driver === "acpRegistry" && liveProvider.installed)) ? (
          <ProviderAuthenticationSection
            key={`${environmentId}:${instanceId}`}
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={instanceId}
            provider={liveProvider}
            readOnly={readOnly}
          />
        ) : mode === "editor" &&
          !readOnly &&
          driver === "cursor" &&
          liveProvider?.setup?.canAuthenticate === false ? (
          <SettingsRow
            title="Cursor account"
            description="Using CURSOR_API_KEY. Remove it from this provider's environment to use browser sign-in."
          />
        ) : null
      }
      newThreadDefaults={
        mode === "editor" ? (
          <SettingsRow
            title="New thread permissions"
            description="Permission mode used when this provider instance is selected."
            managed={managedSettingDenial(managedPolicy, "providerRuntimeModeDefaults")}
            control={
              <Select
                value={providerRuntimeModeDefault ?? "inherit"}
                onValueChange={(value) => {
                  if (value === "inherit") {
                    actions.setProviderRuntimeModeDefault(instanceId, null);
                  } else if (
                    value === "approval-required" ||
                    value === "auto-accept-edits" ||
                    value === "auto" ||
                    value === "full-access"
                  ) {
                    actions.setProviderRuntimeModeDefault(instanceId, value);
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={`${resetLabel} new thread permissions`}>
                  <SelectValue>
                    {providerRuntimeModeDefault
                      ? runtimeModeLabel(providerRuntimeModeDefault)
                      : uiFormat("Default ({0})", [runtimeModeLabel(defaultRuntimeMode)])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="inherit">
                    {uiFormat("Default ({0})", [runtimeModeLabel(defaultRuntimeMode)])}
                  </SelectItem>
                  {RUNTIME_MODE_OPTIONS.map((option) => (
                    <SelectItem
                      key={option.value}
                      value={option.value}
                      disabled={managedRuntimeModeDenial(managedPolicy, option.value) !== undefined}
                    >
                      {uiText(option.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        ) : null
      }
      onUpdate={(next) => actions.updateInstance(instanceId, instance, next)}
      onAddAccount={undefined}
      headerAction={
        mode === "editor" && isDefault && isDirty ? (
          <SettingResetButton
            label={`${resetLabel} provider settings`}
            onClick={() => actions.resetDefaultInstance(driver)}
          />
        ) : null
      }
      hiddenModels={hiddenModels}
      favoriteModels={favoriteModels}
      modelOrder={modelOrder}
      onModelPreferencesChange={(next) => {
        const hidden = new Set(next.hiddenModels);
        void actions.updateModelPreferences({
          setModelsHidden: modelListChanges(hiddenModels, next.hiddenModels).map(({ model }) => ({
            provider: instanceId,
            model,
            hidden: hidden.has(model),
          })),
          setProviderModelOrder: { provider: instanceId, modelOrder: next.modelOrder },
        });
      }}
      onToggleFavorite={(model) => {
        void actions.toggleModelFavorite(instanceId, model);
      }}
      onFavoriteModelsChange={(next) => {
        void actions.updateModelPreferences({
          setModelFavorites: modelListChanges(favoriteModels, next).map(({ model, selected }) => ({
            provider: instanceId,
            model,
            favorite: selected,
          })),
        });
      }}
      onInstallRecommended={
        canInstallRecommended
          ? () => {
              void actions.runProviderUpdate(liveProvider, recommendedVersion ?? undefined);
            }
          : undefined
      }
      onRunUpdate={
        !readOnly && updateCandidate
          ? () => {
              if (!isInstanceUpdateRunning) void actions.runProviderUpdate(updateCandidate);
            }
          : undefined
      }
      isUpdating={isInstanceUpdateRunning}
    />
  );
}
