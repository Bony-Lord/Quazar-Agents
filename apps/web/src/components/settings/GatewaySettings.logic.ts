import {
  gatewayAccountId,
  gatewayModelIds,
  GIGACHAT_PERSONAL_MODELS,
  LOCAL_OPENAI_COMPATIBLE_BASE_URL,
  REMOTE_GATEWAYS,
  SAMP_MODELS,
  type GatewayConnectInput,
  type GatewayServiceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";

export type ApiChoice = GatewayServiceId | "gigachat" | "loopback";
export type ApiAccounts = Readonly<Record<string, ProviderInstanceConfig>>;

export function apiDefaults(choice: ApiChoice) {
  if (choice === "loopback")
    return { label: "Локальный API", url: LOCAL_OPENAI_COMPATIBLE_BASE_URL, models: "" };
  if (choice === "gigachat")
    return {
      label: "GigaChat",
      url: "https://api.giga.chat/v1",
      models: GIGACHAT_PERSONAL_MODELS.join(", "),
    };
  return { ...REMOTE_GATEWAYS[choice], models: choice === "samp" ? SAMP_MODELS.join(", ") : "" };
}

function target(choice: ApiChoice): GatewayConnectInput {
  if (choice === "loopback") return { presetId: "local-openai-compatible", direct: true };
  if (choice === "gigachat") return { presetId: "gigachat", direct: true };
  return { presetId: "remote-openai-compatible", serviceId: choice, direct: true };
}

export function existingApiAccounts(choice: ApiChoice, accounts: ApiAccounts) {
  const prefix = gatewayAccountId(target(choice));
  return Object.entries(accounts).flatMap(([id, instance]) => {
    if ((id !== prefix && !id.startsWith(prefix + "-")) || instance.driver !== "acpRegistry")
      return [];
    const config = instance.config as {
      directChat?: { service?: string; baseUrl?: string };
      customModels?: unknown;
    };
    if (config?.directChat?.service !== choice) return [];
    return [
      {
        id,
        name: instance.displayName || id,
        url: config.directChat.baseUrl ?? apiDefaults(choice).url,
        models: Array.isArray(config.customModels)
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
  name: string;
  models: string;
  apiKey: string;
  url: string;
}): GatewayConnectInput | undefined {
  const { choice, accounts, selected } = input;
  const preset = target(choice);
  const base = gatewayAccountId(preset);
  const isNew = selected === "";
  if (!isNew && !existingApiAccounts(choice, accounts).some((account) => account.id === selected))
    return undefined;
  const accountId = isNew
    ? accounts[base]
      ? input.newId
      : undefined
    : selected.slice(base.length + 1);
  if (isNew && accountId && accounts[base + "-" + accountId]) return undefined;
  const apiKey = input.apiKey.trim();
  if (choice !== "loopback" && !apiKey) return undefined;
  const url =
    choice === "custom" || choice === "loopback" ? input.url.trim() : apiDefaults(choice).url;
  const models = input.models.trim();
  if (!url || (choice === "custom" && !models)) return undefined;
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
