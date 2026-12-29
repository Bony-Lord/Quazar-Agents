import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import {
  DIRECT_CHAT_ENDPOINTS,
  type FreeChatService,
  gatewayModelIds,
  isAnonymousFreeModel,
  isFreeOpenRouterModel,
} from "./gatewayPresets.ts";

export type GatewayModelAccess = "unknown" | "reachable" | "available" | "denied" | "limited";

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function gatewayAccess(value: unknown): GatewayModelAccess {
  const row = object(value);
  const state = String(row.status ?? row.access ?? "").toLowerCase();
  if (
    row.available === false ||
    row.enabled === false ||
    row.accessible === false ||
    ["unavailable", "disabled", "denied", "forbidden", "not_found"].includes(state)
  )
    return "denied";
  if (["limited", "rate_limited", "quota_exceeded"].includes(state)) return "limited";
  if (row.available === true || row.accessible === true || state === "available")
    return "available";
  return "unknown";
}

/** OpenAI, OpenAI-compatible servers, and the common /model variants.
 * Keep optional vendor metadata intact for pricing and modality checks. */
export function gatewayCatalogRows(value: unknown) {
  const payload = object(value);
  const data = payload.data ?? payload.models ?? value;
  const rows = Array.isArray(data) ? data : object(data).models;
  if (!Array.isArray(rows) || rows.length > 10_000) return [];
  const seen = new Set<string>();
  const entries: Array<Record<string, unknown> & { id: string }> = [];
  for (const raw of rows) {
    const row = object(raw);
    const id = typeof raw === "string" ? raw : (row.id ?? row.model ?? row.name);
    if (typeof id !== "string" || seen.has(id) || gatewayModelIds([id])[0] !== id) continue;
    const metadata = object(row.architecture);
    const input = metadata.input_modalities ?? object(row.modalities).input;
    const output =
      metadata.output_modalities ?? row.output_modalities ?? object(row.modalities).output;
    if (
      (Array.isArray(input) && !input.includes("text")) ||
      (Array.isArray(output) && !output.includes("text")) ||
      /(?:^|[-./_])(?:embed(?:ding|dings)?|rerank(?:er)?|whisper|tts|moderation|imagen|dall-e)(?:$|[-./_])/iu.test(
        id,
      )
    )
      continue;
    seen.add(id);
    entries.push({ ...row, id });
  }
  return entries;
}

const modelMetadata = Schema.Record(Schema.String, Schema.Unknown);
export const GatewayCatalogModel = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  pricing: Schema.optionalKey(modelMetadata),
  isFree: Schema.optionalKey(Schema.Boolean),
  cost: Schema.optionalKey(modelMetadata),
  api: Schema.optionalKey(modelMetadata),
  modalities: Schema.optionalKey(
    Schema.Struct({
      input: Schema.optionalKey(Schema.Array(Schema.String)),
      output: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  architecture: Schema.optionalKey(
    Schema.Struct({
      input_modalities: Schema.optionalKey(Schema.Array(Schema.String)),
      output_modalities: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  output_modalities: Schema.optionalKey(Schema.Array(Schema.String)),
  context_length: Schema.optionalKey(Schema.Number),
  max_output_tokens: Schema.optionalKey(Schema.Number),
});
type RemoteModel = typeof GatewayCatalogModel.Type;
export const decodeGatewayModel = Schema.decodeUnknownOption(GatewayCatalogModel);

export function textCatalog(models: readonly RemoteModel[]) {
  const seen = new Set<string>();
  return models.filter((model) => {
    const modalities = model.architecture?.output_modalities ??
      model.output_modalities ??
      model.modalities?.output ?? ["text"];
    const inputs = model.architecture?.input_modalities ?? model.modalities?.input;
    if (inputs && !inputs.includes("text")) return false;
    if (
      gatewayModelIds([model.id])[0] !== model.id ||
      seen.has(model.id) ||
      /(?:^|[-./_])(?:embed(?:ding|dings)?|rerank(?:er)?|whisper|tts|moderation|imagen|dall-e)(?:$|[-./_])/iu.test(
        model.id,
      ) ||
      !modalities.length ||
      !modalities.every((kind) => kind === "text")
    )
      return false;
    seen.add(model.id);
    return true;
  });
}

const isZero = (price: unknown) =>
  price === 0 || (typeof price === "string" && /^0(?:\.0+)?$/u.test(price.trim()));

export function freeTextCatalog(models: readonly RemoteModel[]) {
  return textCatalog(models).filter(
    ({ pricing, isFree }) =>
      isFree !== false &&
      pricing &&
      isZero(pricing.prompt) &&
      isZero(pricing.completion) &&
      Object.values(pricing).every((value) => value === null || isZero(value)),
  );
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function allZero(value: unknown, depth = 0): boolean {
  if (isZero(value)) return true;
  if (depth > 4 || !isObject(value)) return false;
  const entries = Object.values(value);
  return entries.length > 0 && entries.every((child) => allZero(child, depth + 1));
}

export function freeZenText(model: RemoteModel) {
  const text = model.cost?.text;
  return (
    isAnonymousFreeModel("zen", model.id) &&
    isObject(text) &&
    isObject(text.input) &&
    isObject(text.output) &&
    isZero(text.input.price) &&
    isZero(text.output.price) &&
    allZero(model.cost) &&
    model.isFree !== false &&
    (!model.pricing || freeTextCatalog([model]).length === 1)
  );
}

export function anonymousTextCatalog(service: FreeChatService, models: readonly RemoteModel[]) {
  if (service === "kilo")
    return freeTextCatalog(models).filter(
      (model) => model.isFree === true && isAnonymousFreeModel(service, model.id),
    );
  return textCatalog(models).filter((model) => {
    const route = model.api?.["chat-completions"];
    return freeZenText(model) && isObject(route) && route.base_url === DIRECT_CHAT_ENDPOINTS.zen;
  });
}

/** Installation and explicit catalog refresh must agree on price and modality. */
export function verifiedFreeCatalogIds(
  service: FreeChatService | "openrouter-free",
  rows: readonly unknown[],
) {
  const models = rows.flatMap((row) => Option.toArray(decodeGatewayModel(row)));
  const free =
    service === "openrouter-free"
      ? freeTextCatalog(models).filter(({ id }) => isFreeOpenRouterModel(id))
      : anonymousTextCatalog(service, models);
  return new Set(free.map((model) => model.id));
}
