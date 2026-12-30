import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "./providerInstance.ts";
import * as Schema from "effect/Schema";

// Local zero-cost presets require loopback. Remote presets require HTTPS and sensitive settings.

export const OMNIROUTE_GATEWAY_ORIGIN = "http://127.0.0.1:20128";
export const OMNIROUTE_GATEWAY_BASE_URL = `${OMNIROUTE_GATEWAY_ORIGIN}/v1`;
export const LOCAL_OPENAI_COMPATIBLE_BASE_URL = "http://127.0.0.1:1234/v1";

export const REMOTE_GATEWAYS = {
  cliproxy: { label: "CLIProxyAPI", url: "http://127.0.0.1:8317/v1" },
  samp: { label: "SAMP", url: "https://api.samp.team/v1" },
  "openrouter-free": { label: "OpenRouter · Free", url: "https://openrouter.ai/api/v1" },
  "cloud-ru": {
    label: "Cloud.ru · GigaChat и другие",
    url: "https://foundation-models.api.cloud.ru/v1",
  },
  groq: { label: "Groq", url: "https://api.groq.com/openai/v1" },
  cerebras: { label: "Cerebras", url: "https://api.cerebras.ai/v1" },
  gemini: {
    label: "Google Gemini",
    url: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  nvidia: { label: "NVIDIA NIM", url: "https://integrate.api.nvidia.com/v1" },
  huggingface: { label: "Hugging Face", url: "https://router.huggingface.co/v1" },
  mistral: { label: "Mistral", url: "https://api.mistral.ai/v1" },
  openai: { label: "OpenAI", url: "https://api.openai.com/v1" },
  openrouter: { label: "OpenRouter · полный каталог", url: "https://openrouter.ai/api/v1" },
  custom: { label: "Свой сервер", url: "" },
} as const;
export type GatewayServiceId = keyof typeof REMOTE_GATEWAYS;
export const gatewayServices = Object.keys(REMOTE_GATEWAYS) as GatewayServiceId[];
export const GIGACHAT_PERSONAL_MODELS = [
  "GigaChat",
  "GigaChat-Pro",
  "GigaChat-Max",
  "GigaChat-3-Ultra",
] as const;
export const DIRECT_CHAT_ENDPOINTS = {
  kilo: "https://ai-gateway.kilo.ai/api/v1",
  zen: "https://opencode.ai/inference/openai/v1",
  gigachat: "https://api.giga.chat/v1",
} as const;
export const FREE_CHAT_SERVICES = {
  kilo: { id: "qagents-free-kilo", label: "Kilo", probe: "kilo-auto/free" },
  zen: { id: "qagents-free-zen", label: "OpenCode Zen", probe: "big-pickle" },
} as const;
export type FreeChatService = keyof typeof FREE_CHAT_SERVICES;

/** Result of the explicit one-shot connection check. Never persisted with account settings. */
export const FreeModelCheck = Schema.Struct({
  service: Schema.Literals(["kilo", "zen"]),
  status: Schema.Literals(["connected", "skipped", "empty", "limited", "denied", "unavailable"]),
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  model: Schema.optionalKey(Schema.String),
});
export type FreeModelCheck = typeof FreeModelCheck.Type;

/** Match only fixed free-catalog endpoints, including profiles saved before baseUrl was explicit. */
export function freeCatalogService(instance: ProviderInstanceConfig | undefined) {
  const config = instance?.config;
  if (
    instance?.driver !== "acpRegistry" ||
    !config ||
    typeof config !== "object" ||
    !("directChat" in config)
  )
    return undefined;
  const api = config.directChat;
  if (!api || typeof api !== "object" || !("service" in api)) return undefined;
  const { service } = api;
  if (service !== "kilo" && service !== "zen" && service !== "openrouter-free") return undefined;
  const baseUrl = "baseUrl" in api ? api.baseUrl : undefined;
  const endpoint =
    service === "openrouter-free" ? REMOTE_GATEWAYS[service].url : DIRECT_CHAT_ENDPOINTS[service];
  return baseUrl === undefined || baseUrl === "" || baseUrl === endpoint ? service : undefined;
}

export const DirectChatApi = Schema.Struct({
  catalog: Schema.optionalKey(Schema.Literals(["automatic", "manual"])),
  service: Schema.Literals(["kilo", "zen", "gigachat", "loopback", ...gatewayServices]),
  baseUrl: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
});
export type DirectChatApi = typeof DirectChatApi.Type;
export function isAnonymousFreeModel(service: FreeChatService, model: string) {
  return service === "kilo"
    ? model === "kilo-auto/free" ||
        model === "openrouter/free" ||
        model.endsWith(":free") ||
        model.endsWith("-free")
    : model === "big-pickle" || model.endsWith("-free");
}

const presetIds = [
  "omniroute",
  "local-openai-compatible",
  "remote-openai-compatible",
  "gigachat",
  "gigacode",
] as const;
export type GatewayPresetId = (typeof presetIds)[number];

export const GatewayConnectInput = Schema.Struct({
  presetId: Schema.Literals(presetIds),
  direct: Schema.optionalKey(Schema.Boolean),
  serviceId: Schema.optionalKey(Schema.Literals(gatewayServices)),
  accountId: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/u)),
  ),
  displayName: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
  baseUrl: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  models: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8192))),
  apiKey: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
});
export type GatewayConnectInput = typeof GatewayConnectInput.Type;

export interface GatewayPreset {
  readonly id: GatewayPresetId;
  readonly label: string;
  readonly description: string;
  /** Existing provider instance the flow connects or reconnects. */
  readonly providerInstanceId: string;
  readonly displayName: string;
  /** `acp-agent` runs the local assistant agent; `opencode` writes a config file. */
  readonly transport: "acp-agent" | "opencode";
  readonly baseUrl: string;
  readonly dashboardUrl?: string;
  /** Provider id inside the generated OpenAI-compatible config. */
  readonly configProviderId: string;
  readonly noBilling: boolean;
}

export const GATEWAY_PRESETS = [
  {
    id: "omniroute",
    label: "OmniRoute",
    description:
      "Local OmniRoute gateway with its free chat routes. Reuses the gateway key the OmniRoute setup already stores.",
    providerInstanceId: "omniroute-free",
    displayName: "OmniRoute · free models",
    transport: "acp-agent",
    baseUrl: OMNIROUTE_GATEWAY_BASE_URL,
    dashboardUrl: `${OMNIROUTE_GATEWAY_ORIGIN}/dashboard/providers`,
    configProviderId: "omniroute",
    noBilling: true,
  },
  {
    id: "local-openai-compatible",
    label: "Local OpenAI-compatible",
    description:
      "LM Studio, Ollama, vLLM or another gateway on this computer that speaks the OpenAI chat API. Models are recorded as zero-cost.",
    providerInstanceId: "local-openai",
    displayName: "Local · OpenAI-compatible",
    transport: "opencode",
    baseUrl: LOCAL_OPENAI_COMPATIBLE_BASE_URL,
    configProviderId: "local-openai",
    noBilling: true,
  },
  {
    id: "remote-openai-compatible",
    label: "Remote OpenAI-compatible",
    description:
      "OpenAI-compatible HTTPS API. Billing depends on the selected service and account.",
    providerInstanceId: "remote-openai",
    displayName: "Remote · OpenAI-compatible",
    transport: "opencode",
    baseUrl: "",
    configProviderId: "remote-openai",
    noBilling: false,
  },
  {
    id: "gigachat",
    label: "GigaChat",
    displayName: "GigaChat · Personal",
    description: "Personal GigaChat API with renewable access tokens.",
    providerInstanceId: "gigachat",
    configProviderId: "gigachat",
    baseUrl: "https://api.giga.chat/v1",
    transport: "acp-agent",
    noBilling: false,
  },
  {
    id: "gigacode",
    label: "GigaCode CLI",
    displayName: "GigaCode CLI",
    description: "Use your installed GigaCode CLI via ACP.",
    providerInstanceId: "gigacode",
    configProviderId: "gigacode",
    baseUrl: "https://gitverse.ru/features/gigacode",
    transport: "acp-agent",
    noBilling: false,
  },
] as const satisfies readonly GatewayPreset[];

const PRESETS_BY_ID = new Map<GatewayPresetId, GatewayPreset>(
  GATEWAY_PRESETS.map((preset) => [preset.id, preset]),
);

export function gatewayPreset(id: GatewayPresetId): GatewayPreset {
  const preset = PRESETS_BY_ID.get(id);
  if (!preset) throw new Error(`Unknown gateway preset '${id}'.`);
  return preset;
}

export function isGatewayPresetId(value: string): value is GatewayPresetId {
  return PRESETS_BY_ID.has(value as GatewayPresetId);
}

export interface GatewayEndpoint {
  /** Base URL without a trailing slash, e.g. `http://127.0.0.1:20128/v1`. */
  readonly baseUrl: string;
  readonly origin: string;
}

export type GatewayEndpointResult =
  | { readonly ok: true; readonly endpoint: GatewayEndpoint }
  | { readonly ok: false; readonly error: string };

/** Gateways on this machine only: no LAN address, tunnel or remote host. */
export function isLoopbackGatewayHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/u, "");
}

function normalizePathname(pathname: string): string {
  const withoutSlashes = trimTrailingSlashes(pathname);
  return withoutSlashes === "" ? "" : withoutSlashes;
}

function endpointFromUrl(url: URL): GatewayEndpoint {
  const path = normalizePathname(url.pathname);
  return {
    baseUrl: `${url.origin}${path}`,
    origin: url.origin,
  };
}

/** Accepts only an absolute http(s) URL without credentials or query. When `allowRemoteHost` is false, the host must be loopback. */
export function normalizeGatewayBaseUrl(
  input: string,
  allowRemoteHost = false,
): GatewayEndpointResult {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: "Enter the gateway URL." };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: "Enter a full http:// or https:// URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "The gateway URL must use http:// or https://." };
  }
  if (allowRemoteHost && url.protocol !== "https:")
    return { ok: false, error: "Remote APIs require HTTPS." };
  if (url.username || url.password) {
    return { ok: false, error: "Do not put credentials in the gateway URL." };
  }
  if (url.search || url.hash) {
    return { ok: false, error: "The gateway URL cannot include a query or fragment." };
  }
  if (!allowRemoteHost && !isLoopbackGatewayHost(url.hostname)) {
    return {
      ok: false,
      error: "This preset connects only to a gateway on this computer (localhost).",
    };
  }
  return { ok: true, endpoint: endpointFromUrl(url) };
}

/**
 * Resolves the preset endpoint, pinning OmniRoute to its local origin and
 * filling in the usual `/v1` suffix when the user pasted only an origin.
 */
export function resolveGatewayPresetEndpoint(
  presetId: GatewayPresetId,
  input?: string,
): GatewayEndpointResult {
  const preset = gatewayPreset(presetId);
  const allowRemote =
    presetId === "remote-openai-compatible" || presetId === "gigachat" || presetId === "gigacode";
  const normalized = normalizeGatewayBaseUrl(input?.trim() || preset.baseUrl, allowRemote);
  if (!normalized.ok) return normalized;
  if (
    (preset.id === "gigachat" || preset.id === "gigacode") &&
    normalized.endpoint.baseUrl !== preset.baseUrl
  )
    return { ok: false, error: "The service endpoint is fixed." };
  if (preset.id === "omniroute") {
    if (normalized.endpoint.origin !== OMNIROUTE_GATEWAY_ORIGIN) {
      return {
        ok: false,
        error: `OmniRoute runs at ${OMNIROUTE_GATEWAY_ORIGIN}. Start it there or choose the local OpenAI-compatible preset.`,
      };
    }
    return {
      ok: true,
      endpoint: { ...normalized.endpoint, baseUrl: OMNIROUTE_GATEWAY_BASE_URL },
    };
  }
  const baseUrl = normalized.endpoint.baseUrl.replace(/\/(?:models?|chat\/completions)$/iu, "");
  const path = baseUrl.slice(normalized.endpoint.origin.length);
  if (path === "") {
    return {
      ok: true,
      endpoint: { ...normalized.endpoint, baseUrl: `${normalized.endpoint.origin}/v1` },
    };
  }
  return { ok: true, endpoint: { ...normalized.endpoint, baseUrl } };
}

/** Splits comma- or newline-separated model ids, dropping blanks and duplicates. */
export function gatewayModelIds(input: string | readonly string[]): readonly string[] {
  const tokens = typeof input === "string" ? input.split(/[\n,]+/u) : input;
  const seen = new Set<string>();
  const models: string[] = [];
  for (const token of tokens) {
    const id = token.trim();
    if (
      !/^[~\w][\w.:+@/-]{0,239}$/u.test(id) ||
      id.includes("..") ||
      Object.hasOwn(Object.prototype, id) ||
      id === "prototype" ||
      seen.has(id)
    )
      continue;
    seen.add(id);
    models.push(id);
  }
  return models;
}

export interface CompatibleGatewayConfig {
  readonly $schema: string;
  readonly provider: Readonly<
    Record<
      string,
      {
        readonly npm: string;
        readonly name: string;
        readonly options: { readonly baseURL: string; readonly apiKey: string };
        readonly models: Readonly<
          Record<
            string,
            { readonly name: string; readonly cost?: { readonly input: 0; readonly output: 0 } }
          >
        >;
      }
    >
  >;
}

/** Only substitute a key in the child process. The generated JSON is never a credential store. */
export function buildCompatibleGatewayConfig(input: {
  readonly presetId: GatewayPresetId;
  readonly baseUrl: string;
  readonly models: readonly string[];
  readonly serviceId?: GatewayServiceId;
}): CompatibleGatewayConfig {
  const preset = gatewayPreset(input.presetId);
  const remote = input.presetId === "remote-openai-compatible";
  const free = !remote || input.serviceId === "openrouter-free";
  return {
    $schema: "https://opencode.ai/config.json",
    provider: {
      [preset.configProviderId]: {
        npm: "@ai-sdk/openai-compatible",
        name: preset.label,
        options: {
          baseURL: input.baseUrl,
          apiKey: remote ? "{env:QAGENTS_GATEWAY_API_KEY}" : "local",
        },
        models: Object.fromEntries(
          gatewayModelIds(input.models).map((id) => [
            id,
            { name: id, ...(free ? { cost: { input: 0 as const, output: 0 as const } } : {}) },
          ]),
        ),
      },
    },
  };
}

function isAbsolutePath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/u.test(value) || value.startsWith("/") || value.startsWith("\\\\");
}

export interface GatewayConnectionInput {
  readonly catalog?: "automatic" | "manual";
  readonly presetId: GatewayPresetId;
  readonly direct?: boolean;
  readonly accountId?: string;
  readonly serviceId?: GatewayServiceId;
  /** Defaults to the preset endpoint. */
  readonly baseUrl?: string;
  readonly models?: string | readonly string[];
  readonly displayName?: string;
  /** Absolute path the environment uses for `OPENCODE_CONFIG`. */
  readonly configPath?: string;
  /** API key for the remote OpenAI-compatible endpoint. */
  readonly apiKey?: string;
  /** Absolute command provided by the server, never by the client. */
  readonly agent?: {
    readonly commandPath: string;
    readonly commandArgs?: readonly string[];
  };
}

export interface GatewayConnectionPlan {
  readonly presetId: GatewayPresetId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly endpoint: GatewayEndpoint;
  readonly models: readonly string[];
  readonly noBilling: boolean;
  readonly providerInstance: ProviderInstanceConfig;
  /** Generated config to write at `configPath`, or null for OmniRoute. */
  readonly configFile: { readonly contents: string } | null;
}

export type GatewayConnectionResult =
  | { readonly ok: true; readonly plan: GatewayConnectionPlan }
  | { readonly ok: false; readonly error: string };

/** Use the same endpoint policy for discovery, saved accounts and each request. */
export function resolveApiEndpoint(
  preset: GatewayPresetId,
  service: GatewayServiceId,
  input?: string,
): GatewayEndpointResult {
  if (preset !== "remote-openai-compatible") return resolveGatewayPresetEndpoint(preset, input);
  const target = REMOTE_GATEWAYS[service];
  if (service === "cliproxy")
    return resolveGatewayPresetEndpoint("local-openai-compatible", input?.trim() || target.url);
  const result = resolveGatewayPresetEndpoint(preset, input?.trim() || target.url);
  if (result.ok && target.url && result.endpoint.baseUrl !== target.url)
    return { ok: false, error: "The selected service has a fixed API endpoint." };
  return result;
}

export function gatewayAccountId(input: GatewayConnectionInput) {
  const id =
    input.presetId === "remote-openai-compatible" && input.serviceId && input.serviceId !== "custom"
      ? input.serviceId === "openrouter-free"
        ? "openrouter-free"
        : "api-" + input.serviceId
      : gatewayPreset(input.presetId).providerInstanceId;
  return ProviderInstanceId.make(input.accountId ? id + "-" + input.accountId : id);
}

export function isFreeOpenRouterModel(id: string) {
  return id === "openrouter/free" || /^[~\w.-]+\/[\w.+-]+:free$/u.test(id);
}

/**
 * Builds everything the server needs to connect a preset: the provider
 * instance to upsert and, for the local preset, the config file contents.
 * The caller writes `configFile` to `configPath` before upserting.
 */
export function buildGatewayConnectionPlan(input: GatewayConnectionInput): GatewayConnectionResult {
  const preset = gatewayPreset(input.presetId);
  const remote = preset.id === "remote-openai-compatible";
  const serviceId = input.serviceId ?? "custom";
  if ((input.serviceId && !remote) || !Object.hasOwn(REMOTE_GATEWAYS, serviceId))
    return { ok: false, error: "Unknown API service." };
  if (
    input.accountId !== undefined &&
    (!/^[a-z0-9][a-z0-9-]{0,47}$/u.test(input.accountId) ||
      preset.id === "omniroute" ||
      preset.id === "gigacode")
  )
    return { ok: false, error: "Invalid account identifier." };
  const fixedService = remote && serviceId !== "custom" ? REMOTE_GATEWAYS[serviceId] : null;
  if (serviceId === "cliproxy" && !input.direct)
    return { ok: false, error: "CLIProxyAPI requires a direct connection." };
  const endpoint = resolveApiEndpoint(preset.id, serviceId, input.baseUrl);
  if (!endpoint.ok) return endpoint;
  const configPath = input.configPath?.trim() ?? "";
  if (
    ((!input.direct && preset.transport === "opencode") || preset.id === "omniroute") &&
    !isAbsolutePath(configPath)
  )
    return { ok: false, error: "Choose an absolute config file path for this gateway." };
  const key = input.apiKey?.trim();
  if ((remote || preset.id === "gigachat") && (!key || /[\s\x00-\x1f{}"]/u.test(key)))
    return { ok: false, error: "Enter the API key for this account." };
  const models = gatewayModelIds(
    input.models ?? (preset.id === "gigachat" ? GIGACHAT_PERSONAL_MODELS : []),
  );
  if (
    (remote || preset.id === "local-openai-compatible" || preset.id === "gigachat") &&
    !models.length
  )
    return { ok: false, error: "Enter a valid chat model identifier." };
  const displayName = input.displayName?.trim() || fixedService?.label || preset.displayName;
  const instanceId = gatewayAccountId(input);
  const free = remote && serviceId === "openrouter-free";
  if (free && !models.every(isFreeOpenRouterModel))
    return { ok: false, error: "Choose only OpenRouter Free models." };

  if (preset.id === "gigachat" || (input.direct && preset.transport === "opencode")) {
    const personal = preset.id === "gigachat";
    const directChat: DirectChatApi = {
      ...(input.catalog ? { catalog: input.catalog } : {}),
      service: personal ? "gigachat" : remote ? serviceId : "loopback",
      baseUrl: endpoint.endpoint.baseUrl,
    };
    return {
      ok: true,
      plan: {
        presetId: preset.id,
        providerInstanceId: instanceId,
        displayName,
        endpoint: endpoint.endpoint,
        models,
        noBilling: free || (!remote && !personal),
        configFile: null,
        providerInstance: {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          accountTier: free
            ? "free"
            : personal || serviceId === "samp"
              ? "unknown"
              : remote
                ? "paid-api"
                : "local",
          displayName,
          routingRole: (remote && !free) || personal ? "excluded" : "assistant",
          environment:
            key && (remote || personal)
              ? [
                  {
                    name: personal ? "QAGENTS_GIGACHAT_KEY" : "QAGENTS_GATEWAY_API_KEY",
                    value: key,
                    sensitive: true,
                  },
                ]
              : [],
          config: { source: "local", directChat, customModels: [...models] },
        },
      },
    };
  }
  if (preset.transport === "opencode") {
    const config = buildCompatibleGatewayConfig({
      presetId: preset.id,
      baseUrl: endpoint.endpoint.baseUrl,
      models,
      serviceId,
    });
    return {
      ok: true,
      plan: {
        presetId: preset.id,
        providerInstanceId: instanceId,
        displayName,
        endpoint: endpoint.endpoint,
        models,
        noBilling: !remote || free,
        providerInstance: {
          driver: ProviderDriverKind.make("opencode"),
          enabled: true,
          accountTier: !remote ? "local" : free ? "free" : "paid-api",
          routingRole: "assistant",
          displayName,
          environment: [
            { name: "OPENCODE_CONFIG", value: configPath, sensitive: false },
            ...(remote && key
              ? [{ name: "QAGENTS_GATEWAY_API_KEY", value: key, sensitive: true }]
              : []),
          ],
          config: {
            configuredCatalogOnly: true,
            customModels: models.map((id) => `${preset.configProviderId}/${id}`),
          },
        },
        configFile: { contents: JSON.stringify(config, null, 2) },
      },
    };
  }

  const commandPath = input.agent?.commandPath.trim() ?? "";
  if (!isAbsolutePath(commandPath)) {
    return { ok: false, error: "Choose the local agent executable." };
  }
  const cli = preset.id === "gigacode";

  return {
    ok: true,
    plan: {
      presetId: preset.id,
      providerInstanceId: instanceId,
      displayName,
      endpoint: endpoint.endpoint,
      models,
      noBilling: preset.noBilling,
      providerInstance: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        accountTier: cli ? "unknown" : "local",
        routingRole: cli ? "agent" : "assistant",
        displayName,
        environment: cli
          ? []
          : [
              { name: "OPENCODE_CONFIG", value: configPath, sensitive: false },
              { name: "QAGENTS_CHAT_PROVIDER", value: "omniroute", sensitive: false },
            ],
        config: {
          source: "local",
          commandPath,
          commandArgs: [...(input.agent?.commandArgs ?? [])],
          ...(cli ? {} : { customModels: models.map((id) => `${preset.configProviderId}/${id}`) }),
        },
      },
      // The OmniRoute catalog sync owns this file; never overwrite the gateway setup.
      configFile: null,
    },
  };
}
