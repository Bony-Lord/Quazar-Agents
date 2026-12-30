import { uiText } from "~/i18n/uiText";
import {
  gatewayAccountId,
  gatewayServices,
  normalizeGatewayBaseUrl,
  gatewayModelIds,
  FREE_CHAT_SERVICES,
  freeCatalogService,
  isAnonymousFreeModel,
  isFreeOpenRouterModel,
  GIGACHAT_PERSONAL_MODELS,
  LOCAL_OPENAI_COMPATIBLE_BASE_URL,
  REMOTE_GATEWAYS,
  type GatewayConnectInput,
  type GatewayServiceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";

export type ApiChoice = GatewayServiceId | "gigachat" | "loopback";
export type ApiAccounts = Readonly<Record<string, ProviderInstanceConfig>>;

export function freeModelMatches(accounts: ApiAccounts, query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const matches = new Map<string, { service: string; model: string }>();
  for (const account of Object.values(accounts)) {
    if (
      !account.enabled ||
      account.hidden ||
      account.freeAccountPaused ||
      account.accountTier !== "free"
    )
      continue;
    const source = freeCatalogService(account);
    if (!source) continue;
    const service =
      source === "openrouter-free"
        ? REMOTE_GATEWAYS[source].label
        : FREE_CHAT_SERVICES[source].label;
    const config = account.config as { customModels?: unknown };
    if (!Array.isArray(config.customModels)) continue;
    for (const model of gatewayModelIds(
      config.customModels.filter((v): v is string => typeof v === "string"),
    )) {
      if (
        source === "openrouter-free"
          ? !isFreeOpenRouterModel(model)
          : !isAnonymousFreeModel(source, model)
      )
        continue;
      const key = service + " " + model;
      if (terms.every((term) => key.toLowerCase().includes(term)))
        matches.set(key, { service, model });
    }
  }
  return [...matches.values()];
}

export function apiDefaults(choice: ApiChoice) {
  if (choice === "loopback")
    return { label: uiText("Local API"), url: LOCAL_OPENAI_COMPATIBLE_BASE_URL, models: "" };
  if (choice === "gigachat")
    return {
      label: "GigaChat",
      url: "https://api.giga.chat/v1",
      models: GIGACHAT_PERSONAL_MODELS.join(", "),
    };
  const gateway = REMOTE_GATEWAYS[choice];
  const label =
    choice === "custom"
      ? uiText("OpenAI-compatible API")
      : choice === "openrouter"
        ? uiText("OpenRouter · Full catalog")
        : choice === "cloud-ru"
          ? uiText("Cloud.ru · GigaChat and others")
          : gateway.label;
  return { label, url: gateway.url, models: "" };
}

function target(choice: ApiChoice): GatewayConnectInput {
  if (choice === "loopback") return { presetId: "local-openai-compatible", direct: true };
  if (choice === "gigachat") return { presetId: "gigachat", direct: true };
  return { presetId: "remote-openai-compatible", serviceId: choice, direct: true };
}

export interface ApiAccountTemplate {
  readonly choice: ApiChoice;
  readonly url: string;
  readonly models: string;
}

// The destination is a new account. Do not copy secret references, environment
// variables, provider arguments, login names or workspace-specific permissions.
export function accountTemplate(
  instance: ProviderInstanceConfig | undefined,
): ApiAccountTemplate | undefined {
  if (instance?.driver !== "acpRegistry") return undefined;
  const config = instance.config as
    | {
        directChat?: { service?: unknown; baseUrl?: unknown; catalog?: unknown };
        customModels?: unknown;
      }
    | undefined;
  const service = config?.directChat?.service;
  const choice =
    service === "gigachat" || service === "loopback"
      ? service
      : gatewayServices.find((id) => id === service);
  if (!choice) return undefined;
  const defaults = apiDefaults(choice);
  let url: string = defaults.url;
  if (choice === "loopback" || choice === "custom" || choice === "cliproxy") {
    const value = config?.directChat?.baseUrl ?? defaults.url;
    if (typeof value !== "string") return undefined;
    const normalized = normalizeGatewayBaseUrl(value, choice === "custom");
    if (!normalized.ok) return undefined;
    url = normalized.endpoint.baseUrl;
  }
  return {
    choice,
    url,
    models:
      config?.directChat?.catalog === "automatic"
        ? ""
        : Array.isArray(config?.customModels)
          ? gatewayModelIds(
              config.customModels.filter((v): v is string => typeof v === "string"),
            ).join(", ")
          : defaults.models,
  };
}

export function existingApiAccounts(choice: ApiChoice, accounts: ApiAccounts) {
  const prefix = gatewayAccountId(target(choice));
  return Object.entries(accounts).flatMap(([id, instance]) => {
    if ((id !== prefix && !id.startsWith(prefix + "-")) || instance.driver !== "acpRegistry")
      return [];
    const config = instance.config as {
      directChat?: { service?: string; baseUrl?: string; catalog?: string };
      customModels?: unknown;
    };
    if (config?.directChat?.service !== choice) return [];
    return [
      {
        id,
        name: instance.displayName || id,
        url: config.directChat.baseUrl ?? apiDefaults(choice).url,
        models:
          config.directChat.catalog === "automatic"
            ? ""
            : Array.isArray(config.customModels)
              ? gatewayModelIds(
                  config.customModels.filter((v): v is string => typeof v === "string"),
                ).join(", ")
              : "",
      },
    ];
  });
}

/** Only an explicitly selected account can be overwritten. Discard any
 * credentials and URL fields belonging to a different service. */
export function apiConnection(input: {
  choice: ApiChoice;
  accounts: ApiAccounts;
  selected: string;
  newId: string;
  separate?: boolean;
  name: string;
  models: string;
  apiKey: string;
  url: string;
}): GatewayConnectInput | undefined {
  const { choice, accounts, selected } = input;
  const preset = target(choice);
  const base = gatewayAccountId(preset);
  const isNew = selected === "";
  if (input.separate && (!isNew || !input.newId)) return undefined;
  if (!isNew && !existingApiAccounts(choice, accounts).some((account) => account.id === selected))
    return undefined;
  const accountId = isNew
    ? input.separate || accounts[base]
      ? input.newId
      : undefined
    : selected.slice(base.length + 1);
  if (isNew && accountId && accounts[base + "-" + accountId]) return undefined;
  const apiKey = input.apiKey.trim();
  if (choice !== "loopback" && !apiKey) return undefined;
  const url =
    choice === "custom" || choice === "loopback" || choice === "cliproxy"
      ? input.url.trim()
      : apiDefaults(choice).url;
  const models = input.models.trim();
  if (!url) return undefined;
  const displayName =
    input.name.trim() ||
    (isNew && accountId ? apiDefaults(choice).label + " · " + accountId.slice(0, 6) : "");
  return {
    ...preset,
    ...(accountId ? { accountId } : {}),
    ...(displayName ? { displayName } : {}),
    baseUrl: url,
    ...(models ? { models } : {}),
    ...(choice === "loopback" ? {} : { apiKey }),
  };
}
