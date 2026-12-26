import { isWebChatInstance, type ServerProvider, type ProviderInstanceConfig } from "@t3tools/contracts";

export type AccountGrouping = "provider" | "subscription" | "connection";
export const groupingChoices = {provider:"Провайдер", subscription:"Подписка", connection:"Подключение"} as const;
const unknown = "Тариф неизвестен";
const tiers: Record<NonNullable<ProviderInstanceConfig["accountTier"]>, string> = {
  free:"Бесплатный", subscription:"Подписка", "paid-api":"Платный API", local:"Локальный",unknown,
};
const plans:Readonly<Record<string,string>> = {
  free:"Free", go:"Go", plus:"Plus", pro:"Pro 200", prolite:"Pro 100", promax:"Pro 500",
  team:"Business",business:"Business",self_serve_business_prolite:"Business Premium",self_serve_business_usage_based:"Business",
  enterprise:"Enterprise",enterprise_cbp_automation:"Enterprise",enterprise_cbp_usage_based:"Enterprise",
  ent26:"Enterprise", edu:"Edu", edu_plus:"Edu Plus",edu_pro:"Edu Pro",
};
function planOf(provider:ServerProvider|undefined) {
  const raw=provider?.codexStatus?.account?.planType?.trim().toLowerCase();
  if (raw && Object.hasOwn(plans,raw)) return "ChatGPT "+plans[raw];
  const label=provider?.auth.label?.trim().replace(/\s+subscription$/iu,"");
  if (label && /^(?:ChatGPT (?:Free|Go|Plus|Pro(?: 100| 200| 500)?|Business(?: Premium)?|Team|Enterprise|Edu(?: Plus| Pro)?)|Claude (?:Pro|Max(?: 5x| 20x)?|Team|Enterprise)|Gemini (?:Pro|Ultra))$/iu.test(label))
    return label;
  return undefined;
}

export function accountLabels(
  provider: ServerProvider | undefined,
  instance?: ProviderInstanceConfig,
  source?:ServerProvider,
) {
  const subscription=planOf(provider) ?? planOf(source) ?? tiers[instance?.accountTier ?? "unknown"];
  const driver=provider?.driver ?? instance?.driver;
  const config=instance?.config && typeof instance.config==="object" ? instance.config : {};
  const setup="setupMode" in config ? config.setupMode : undefined;
  const direct="directChat" in config && config.directChat && typeof config.directChat==="object"
    ? config.directChat : undefined;
  let connection = "Другое подключение";
  if (driver==="codex") {
    connection=setup==="managed" || provider?.auth.subscriptionSharing ? "ChatGPT · Sharing"
      : provider?.auth.type==="apiKey" || provider?.auth.type==="api_key" ? "Ключ API"
      : setup==="native" || provider?.auth.type==="chatgpt" ? "ChatGPT · Codex" : "Codex";
  } else if (isWebChatInstance(provider?.instanceId)) connection="Веб-чат";
  else if (direct) connection="service" in direct && direct.service==="loopback" ? "Локальный API":"Прямой API";
  else if (provider?.auth.type==="direct" || provider?.auth.type==="apiKey") connection="Прямой API";
  else if (instance?.accountTier==="local") connection="Локальный";
  else if (driver==="acpRegistry") connection="Агент ACP";
  else if(driver) connection="CLI";
  return {subscription,connection};
}

/** Group only for presentation. Provider mutation and budget keys stay unchanged. */
export function groupAccounts<T>(
  items:readonly T[],
  mode:AccountGrouping,
  describe:(item:T)=>{ provider:string;subscription:string;connection:string;search:string },
  query="",
) {
  const filter=query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const groups=new Map<string,T[]>();
  for (const item of items) {
    const labels=describe(item);
    const haystack=Object.values(labels).join(" ").toLocaleLowerCase();
    if(!filter.every(word=>haystack.includes(word)))continue;
    const label=labels[mode];
    const group=groups.get(label);
    if(group) group.push(item);
    else groups.set(label,[item]);
  }
  return [...groups].sort(([a],[b])=>Number(a===unknown)-Number(b===unknown)||a.localeCompare(b,"ru",{numeric:true}));
}
