import {
  buildGatewayConnectionPlan,
  DIRECT_CHAT_ENDPOINTS,
  freeCatalogService,
  FREE_CHAT_SERVICES,
  type FreeChatService,
  type FreeModelCheck,
  type ProviderInstanceConfig,
  ProviderDriverKind,
  isAnonymousFreeModel,
  SAMP_MODELS,
  gatewayModelIds,
  gatewayPreset,
  gatewayAccountId,
  isFreeOpenRouterModel,
  REMOTE_GATEWAYS,
  resolveGatewayPresetEndpoint,
  type GatewayConnectInput,
  type CustomModelSetting,
  ProviderInstanceId,
  ServerSettingsError,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ServerSettingsService } from "../serverSettings.ts";
import { ServerConfig } from "../config.ts";

const modelMetadata = Schema.Record(Schema.String, Schema.Unknown);
const remoteModel = Schema.Struct({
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
type RemoteModel = typeof remoteModel.Type;
type NativeProvider = {
  models?: Record<string, { name?: string; [key: string]: unknown }>;
  [key: string]: unknown;
};
type NativeConfig = { provider: Record<string, NativeProvider>; [key: string]: unknown };
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
// A single vendor-specific row must not invalidate an otherwise usable catalog.
const decodeModel = Schema.decodeUnknownOption(remoteModel);
const decodeCatalog = Schema.decodeUnknownEffect(
  Schema.Struct({ data: Schema.Array(Schema.Unknown) }),
);
const decodeModels = (input: unknown) =>
  decodeCatalog(input).pipe(
    Effect.map(({ data }) => ({ data: data.flatMap((row) => Option.toArray(decodeModel(row))) })),
  );
const decodeProviderModels = Schema.decodeUnknownEffect(
  Schema.Struct({ models: Schema.Array(remoteModel) }),
);
const decodeKey = Schema.decodeUnknownEffect(Schema.Struct({ key: Schema.String }));
const decodeConnections = Schema.decodeUnknownEffect(
  Schema.Struct({
    connections: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        provider: Schema.String,
        isActive: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  }),
);
const gatewayWrites = Semaphore.makeUnsafe(1);

function textCatalog(models: readonly RemoteModel[]) {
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

function freeZenText(model: RemoteModel) {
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

const readCatalog = Effect.fn("FreeModelCatalog.readCatalog")(function* (
  baseUrl: string,
  key?: string,
) {
  const http = yield* HttpClient.HttpClient;
  return yield* http
    .get(baseUrl + "/models", key ? { headers: { Authorization: "Bearer " + key } } : {})
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(decodeModels),
      Effect.map(({ data }) => data),
      Effect.timeout("15 seconds"),
    );
});
const freeOpenRouter = () =>
  readCatalog(REMOTE_GATEWAYS["openrouter-free"].url).pipe(
    Effect.map((models) => freeTextCatalog(models).filter(({ id }) => isFreeOpenRouterModel(id))),
  );

const freeServices = Object.keys(FREE_CHAT_SERVICES) as FreeChatService[];
const decodeProbe = Schema.decodeUnknownOption(
  Schema.Struct({
    choices: Schema.Array(Schema.Struct({ message: Schema.Struct({ content: Schema.String }) })),
  }),
);

/** Only on the explicit install action. One synthetic request per free service,
 * no prompts from the workspace and no credentials, even on a redirect. */
const probeFreeService = Effect.fn("FreeModelCatalog.probeFreeService")(function* (
  service: FreeChatService,
  model: string,
) {
  const http = yield* HttpClient.HttpClient;
  const response = yield* http
    .post(DIRECT_CHAT_ENDPOINTS[service] + "/chat/completions", {
      body: HttpBody.text(
        yield* encodeJson({
          model,
          stream: false,
          max_tokens: 32,
          messages: [{ role: "user", content: "Say OK." }],
        }),
        "application/json",
      ),
    })
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        credentials: "omit",
      }),
      Effect.flatMap(
        Effect.fnUntraced(function* (result) {
          if (result.status === 429) return "limited" as const;
          if (result.status === 401 || result.status === 403) return "denied" as const;
          if (result.status < 200 || result.status >= 300) return "unavailable" as const;
          const decoded = decodeProbe(yield* result.json);
          return Option.isSome(decoded) && decoded.value.choices[0]?.message.content.trim()
            ? ("connected" as const)
            : ("unavailable" as const);
        }),
      ),
      Effect.timeout("15 seconds"),
    );
  return response;
});

const discoverFree = (service: FreeChatService) =>
  readCatalog(DIRECT_CHAT_ENDPOINTS[service]).pipe(
    Effect.map((rows) => anonymousTextCatalog(service, rows).map((row) => row.id)),
  );

export const installFreeModels = Effect.fn("FreeModelCatalog.install")(function* () {
  const settingsService = yield* ServerSettingsService;
  const before = yield* settingsService.getSettings;
  const checks: FreeModelCheck[] = [];
  const canUpdate = (previous: ProviderInstanceConfig | undefined, service: FreeChatService) =>
    !previous ||
    (freeCatalogService(previous) === service &&
      previous.enabled &&
      previous.accountTier === "free" &&
      !previous.hidden &&
      !previous.freeAccountPaused);
  const results = yield* Effect.forEach(
    freeServices,
    (service) =>
      Effect.gen(function* () {
        const spec = FREE_CHAT_SERVICES[service];
        const instanceId = ProviderInstanceId.make(spec.id);
        const previous = before.providerInstances[instanceId];
        // Never resurrect disabled profiles or overwrite an unrelated provider.
        if (!canUpdate(previous, service))
          return { service, instanceId, status: "skipped" as const, models: [] };
        const ids = yield* discoverFree(service).pipe(Effect.orElseSucceed(() => undefined));
        if (!ids) return { service, instanceId, status: "unavailable" as const, models: [] };
        const probe = ids.includes(spec.probe) ? spec.probe : ids[0];
        if (!probe) return { service, instanceId, status: "empty" as const, models: [] };
        const status = yield* probeFreeService(service, probe).pipe(
          Effect.orElseSucceed(() => "unavailable" as const),
        );
        return {
          service,
          instanceId,
          status,
          models: [probe, ...ids.filter((id) => id !== probe)],
        };
      }),
    { concurrency: 2 },
  );

  for (const { service, instanceId, models, status } of results) {
    const outcome = { service, count: models.length, ...(models[0] ? { model: models[0] } : {}) };
    if (status !== "connected") {
      checks.push({ ...outcome, status });
      continue;
    }
    const previous = before.providerInstances[instanceId];
    const { label } = FREE_CHAT_SERVICES[service];
    const instance: ProviderInstanceConfig = previous
      ? {
          ...previous,
          config: { ...(previous.config as Record<string, unknown>), customModels: models },
        }
      : {
          driver: ProviderDriverKind.make("acpRegistry"),
          enabled: true,
          displayName: label + " · Free",
          providerGroup: label,
          accountTier: "free",
          routingRole: "assistant",
          config: {
            source: "local",
            directChat: { service, baseUrl: DIRECT_CHAT_ENDPOINTS[service] },
            customModels: models,
          },
        };
    const result = yield* settingsService
      .updateProviderInstance({ operation: "upsert", instanceId, instance }, {}, previous ?? null)
      .pipe(
        Effect.as(status),
        Effect.catchIf(
          (e) => e.operation === "stale-provider-instance",
          () => Effect.succeed("skipped" as const),
        ),
      );
    checks.push({ ...outcome, status: result });
  }
  return { ...(yield* settingsService.getSettings), freeModelChecks: checks };
});

export const connectGatewayPreset = Effect.fn("FreeModelCatalog.connectGatewayPreset")(function* (
  input: GatewayConnectInput,
) {
  const service = yield* ServerSettingsService;
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* service.getSettings;
  const preset = gatewayPreset(input.presetId);
  const instanceId = gatewayAccountId(input);
  const current = settings.providerInstances[instanceId];
  const failure = (detail: string) =>
    new ServerSettingsError({
      settingsPath: config.settingsPath,
      providerInstanceId: instanceId,
      operation: "connect-gateway",
      detail,
    });
  const upsert = (instance: NonNullable<typeof current>) =>
    service.updateProviderInstance(
      { operation: "upsert", instanceId, instance },
      {},
      current ?? null,
    );

  if (input.presetId === "omniroute" && current?.driver === "acpRegistry") {
    const { freeAccountPaused: _paused, ...instance } = current;
    return yield* upsert({ ...instance, enabled: true });
  }

  const gatewayDir = path.join(config.stateDir, "gateways");
  let configPath = path.join(gatewayDir, instanceId + ".json");
  let models: string | readonly string[] | undefined =
    input.models?.trim() || (input.serviceId === "samp" ? SAMP_MODELS : undefined);
  let agent: { commandPath: string; commandArgs: string[] } | undefined;
  if (input.presetId === "omniroute") {
    const workspace = path.join(yield* HostProcess.HomeDirectory, ".mt", "tools", "workspace");
    const script = path.join(workspace, "web-assistant-acp.mjs");
    configPath = path.join(workspace, "opencode-omniroute.json");
    const node = yield* resolveCommandPath("node").pipe(Effect.orElseSucceed(() => null));
    const [agentExists, configExists] = yield* Effect.all([
      fs.exists(script),
      fs.exists(configPath),
    ]).pipe(Effect.orElseSucceed(() => [false, false]));
    if (!node || !agentExists || !configExists) {
      return yield* failure(
        "OmniRoute and its Quazar Agents agent must be installed on this computer.",
      );
    }
    agent = { commandPath: node, commandArgs: [script] };
  } else if (input.presetId === "gigacode") {
    const cli = yield* resolveCommandPath("gigacode").pipe(Effect.orElseSucceed(() => null));
    if (!cli)
      return yield* failure(
        "GigaCode CLI не найден. Установите CLI и войдите через gigacode на этом компьютере.",
      );
    agent = { commandPath: cli, commandArgs: ["--acp"] };
  } else if (input.presetId !== "gigachat") {
    const serviceId = input.serviceId ?? "custom";
    const remote = input.presetId === "remote-openai-compatible";
    const service = REMOTE_GATEWAYS[serviceId];
    const endpoint = resolveGatewayPresetEndpoint(
      input.presetId,
      input.baseUrl?.trim() || (remote ? service.url : undefined),
    );
    if (!endpoint.ok) return yield* failure(endpoint.error);
    if (remote && service.url && endpoint.endpoint.baseUrl !== service.url)
      return yield* failure("Адрес выбранного сервиса нельзя менять.");
    const key = input.apiKey?.trim();
    if (remote && (!key || /[\s\x00-\x1f{}"]/u.test(key)))
      return yield* failure("Введите ключ выбранного сервиса.");
    if (!models || serviceId === "openrouter-free") {
      if (remote && serviceId === "custom")
        return yield* failure("Укажите ID моделей своего сервера.");
      const catalog = yield* (
        serviceId === "openrouter-free"
          ? freeOpenRouter()
          : readCatalog(endpoint.endpoint.baseUrl, remote ? key : undefined).pipe(
              Effect.map(textCatalog),
            )
      ).pipe(
        Effect.mapError(() =>
          failure(
            "Не удалось получить каталог. Проверьте доступ и адрес API или укажите модели вручную.",
          ),
        ),
      );
      const requested = new Set(gatewayModelIds(input.models ?? ""));
      models = catalog
        .filter(({ id }) => !input.models?.trim() || requested.has(id))
        .slice(0, 512)
        .map(({ id }) => id);
      if (!models.length || (requested.size && models.length !== requested.size))
        return yield* failure("В доступном каталоге нет подходящих текстовых моделей.");
    }
  }

  const result = buildGatewayConnectionPlan({
    ...input,
    ...(models ? { models } : {}),
    configPath,
    ...(agent ? { agent } : {}),
  });
  if (!result.ok) return yield* failure(result.error);
  const { plan } = result;
  if (current && current.driver !== plan.providerInstance.driver) {
    return yield* failure("The gateway name is already used by a different provider.");
  }
  const save = upsert({
    ...current,
    ...plan.providerInstance,
    providerGroup:
      input.serviceId && input.serviceId !== "custom"
        ? REMOTE_GATEWAYS[input.serviceId].label
        : preset.label,
    ...(current?.routingRole ? { routingRole: current.routingRole } : {}),
  });
  const configFile = plan.configFile;
  if (!configFile) return yield* save;
  const write = (contents: string) => writeFileStringAtomically({ filePath: configPath, contents });
  return yield* gatewayWrites.withPermit(
    Effect.gen(function* () {
      const previous = yield* fs.exists(configPath).pipe(
        Effect.flatMap((exists) =>
          exists ? fs.readFileString(configPath).pipe(Effect.asSome) : Effect.succeedNone,
        ),
        Effect.mapError(() => failure("Could not read the existing local gateway configuration.")),
      );
      yield* fs.makeDirectory(gatewayDir, { recursive: true }).pipe(
        Effect.andThen(write(configFile.contents)),
        Effect.mapError(() => failure("Could not save the local gateway configuration.")),
      );
      return yield* save.pipe(
        Effect.onError(() =>
          (Option.isSome(previous)
            ? write(previous.value)
            : fs.remove(configPath, { force: true })
          ).pipe(Effect.ignore),
        ),
      );
    }),
  );
});

export const syncFreeModelCatalogs = Effect.fn("FreeModelCatalog.sync")(function* () {
  const service = yield* ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const http = yield* HttpClient.HttpClient;
  const settings = yield* service.getSettings;
  const base = path.join(home, ".mt");
  const failed: string[] = [];
  const readJson = (filename: string) =>
    fs.readFileString(filename).pipe(Effect.flatMap(decodeJson));
  const get = (url: string, headers: Record<string, string> = {}) =>
    http.get(url, { headers }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.timeout("20 seconds"),
    );
  const openRouterCatalog = yield* Effect.cached(freeOpenRouter());
  const anonymousCatalogs = {
    kilo: yield* Effect.cached(discoverFree("kilo")),
    zen: yield* Effect.cached(discoverFree("zen")),
  };
  for (const [id, instance] of Object.entries(settings.providerInstances)) {
    const source = freeCatalogService(instance);
    if (
      !source ||
      !instance.enabled ||
      instance.accountTier !== "free" ||
      instance.hidden ||
      instance.freeAccountPaused
    )
      continue;
    const instanceId = ProviderInstanceId.make(id);
    const catalog =
      source === "openrouter-free"
        ? openRouterCatalog.pipe(Effect.map((models) => models.map((m) => m.id)))
        : anonymousCatalogs[source];
    const models = yield* catalog.pipe(Effect.orElseSucceed(() => [] as string[]));
    if (!models.length) {
      failed.push(id);
      continue;
    }
    const config = instance.config as Record<string, unknown>;
    const old = config.customModels;
    if (
      Array.isArray(old) &&
      models.length === old.length &&
      models.every((model, index) => model === old[index])
    )
      continue;
    yield* service
      .updateProviderInstance(
        {
          operation: "upsert",
          instanceId,
          instance: {
            ...instance,
            config: { ...config, customModels: models },
          },
        },
        {},
        instance,
      )
      .pipe(
        Effect.catchIf(
          (e) => e.operation === "stale-provider-instance",
          () => Effect.void,
        ),
      );
  }
  const openRouterIds = Object.keys(settings.providerInstances).filter((id) =>
    /^openrouter-free(?:-[a-z0-9-]+)?$/u.test(id),
  );
  for (const id of ["kilo-free", "opencode-free", "omniroute-free", ...openRouterIds]) {
    const instanceId = ProviderInstanceId.make(id);
    const instance = settings.providerInstances[instanceId];
    const gatewayChat =
      id === "omniroute-free" &&
      instance?.driver === "acpRegistry" &&
      instance.environment?.some(
        (entry) => entry.name === "MT_CHAT_PROVIDER" && entry.value === "omniroute",
      );
    if (
      !instance?.enabled ||
      instance.hidden ||
      instance.freeAccountPaused ||
      (!gatewayChat &&
        (instance.driver !== "opencode" ||
          (instance.config as { configuredCatalogOnly?: boolean })?.configuredCatalogOnly !== true))
    )
      continue;
    const filename = instance.environment?.find((entry) => entry.name === "OPENCODE_CONFIG")?.value;
    if (typeof filename !== "string" || !path.isAbsolute(filename)) continue;
    yield* Effect.gen(function* () {
      const originalText = yield* fs.readFileString(filename);
      const native = (yield* decodeJson(originalText)) as NativeConfig;
      const existing = (
        (instance.config as { customModels?: CustomModelSetting[] })?.customModels ?? []
      ).map((model) => (typeof model === "string" ? { slug: model } : model));
      const known = new Map(existing.map((model) => [model.slug, model]));
      const customModels: CustomModelSetting[] = [];
      const replace = (providerId: string, models: readonly RemoteModel[]) => {
        if (!models.length) return;
        const provider = native.provider?.[providerId];
        if (!provider) return;
        const prior = provider.models ?? {};
        provider.models = Object.fromEntries(
          models.map((model) => [
            model.id,
            {
              ...prior[model.id],
              name: model.name ?? prior[model.id]?.name ?? model.id,
              cost: { input: 0, output: 0 },
              ...(model.context_length
                ? {
                    limit: {
                      context: model.context_length,
                      output: model.max_output_tokens ?? 4096,
                    },
                  }
                : {}),
            },
          ]),
        );
        for (const model of models) {
          const slug = `${providerId}/${model.id}`;
          customModels.push(known.get(slug) ?? { slug, name: model.name ?? model.id });
        }
      };
      if (id.startsWith("openrouter-free")) {
        const options = native.provider?.["remote-openai"]?.options as
          | { baseURL?: string }
          | undefined;
        if (
          instance.accountTier !== "free" ||
          options?.baseURL !== REMOTE_GATEWAYS["openrouter-free"].url
        )
          return;
        const catalog = yield* openRouterCatalog;
        if (!catalog.length) return yield* Effect.fail("No verified OpenRouter Free models");
        replace("remote-openai", catalog);
      } else if (id === "kilo-free") {
        const result = yield* get("https://api.kilo.ai/api/openrouter/models").pipe(
          Effect.flatMap(decodeModels),
        );
        replace("kilo-free", freeTextCatalog(result.data ?? []));
      } else if (id === "opencode-free") {
        const result = yield* get("https://opencode.ai/zen/v1/models").pipe(
          Effect.flatMap(decodeModels),
        );
        replace("opencode", textCatalog(result.data).filter(freeZenText));
        customModels.push(...existing.filter((model) => !model.slug.startsWith("opencode/")));
      } else {
        const { key } = yield* readJson(path.join(base, "omniroute", "mt-key.json")).pipe(
          Effect.flatMap(decodeKey),
        );
        const result = yield* get("http://127.0.0.1:20128/v1/models?kind=chat&prefix=alias", {
          Authorization: `Bearer ${key}`,
        }).pipe(Effect.flatMap(decodeModels));
        const models: RemoteModel[] = [...freeTextCatalog(result.data ?? [])];
        const cookie = yield* fs
          .readFileString(path.join(base, "omniroute", "setup-cookie.txt"))
          .pipe(Effect.orElseSucceed(() => ""));
        if (cookie.trim()) {
          yield* Effect.gen(function* () {
            const connections = yield* get("http://127.0.0.1:20128/api/providers", {
              cookie: cookie.trim(),
            }).pipe(Effect.flatMap(decodeConnections));
            const cloudflare = connections.connections?.find(
              (connection: { provider: string; isActive?: boolean }) =>
                connection.provider === "cloudflare-playground" && connection.isActive !== false,
            );
            if (!cloudflare) return;
            const discovered = yield* get(
              `http://127.0.0.1:20128/api/providers/${encodeURIComponent(cloudflare.id)}/models`,
              { cookie: cookie.trim() },
            ).pipe(Effect.flatMap(decodeProviderModels));
            for (const model of freeTextCatalog(discovered.models ?? [])) {
              if (
                typeof model.id === "string" &&
                !models.some((entry) => entry.id === `cfp/${model.id}`)
              )
                models.push({ ...model, id: `cfp/${model.id}` });
            }
          }).pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                failed.push("Cloudflare");
              }),
            ),
          );
        }
        replace("omniroute", models);
      }
      if (!customModels.length) return;
      if ((yield* fs.readFileString(filename)) !== originalText) return;
      const latest = (yield* service.getSettings).providerInstances[instanceId];
      if (!latest || !Equal.equals(latest, instance)) return;
      const nextText = yield* encodeJson(native);
      yield* writeFileStringAtomically({ filePath: filename, contents: nextText });
      const modelSettings = gatewayChat
        ? customModels.map((model) => (typeof model === "string" ? model : model.slug))
        : customModels;
      yield* service
        .updateProviderInstance(
          {
            operation: "upsert",
            instanceId,
            instance: {
              ...latest,
              config: {
                ...(latest.config as Record<string, unknown>),
                customModels: modelSettings,
              },
            },
          },
          {},
          latest,
        )
        .pipe(
          Effect.catch((cause) =>
            Effect.gen(function* () {
              if ((yield* fs.readFileString(filename)) === nextText) {
                yield* writeFileStringAtomically({ filePath: filename, contents: originalText });
              }
              return yield* cause;
            }),
          ),
        );
      if (id === "omniroute-free") {
        const routesPath = path.join(base, "tools", "workspace", "assistant-routes.json");
        const routes = yield* readJson(routesPath);
        if (Array.isArray(routes)) {
          const updated = [
            ...routes.filter(
              (route: { id?: string }) => !route.id?.startsWith("configured/omniroute/"),
            ),
            ...Object.keys(native.provider.omniroute?.models ?? {}).map((model) => ({
              id: `configured/omniroute/${model}`,
              endpoint: "http://127.0.0.1:20128/v1/chat/completions",
              model,
              credential: "omni-inference",
              zeroCost: true,
              domains: [
                "extraction",
                "classification",
                "draft",
                "code-draft",
                "code-review",
                "reasoning-draft",
              ],
              evidence: "catalog-only",
              confidence: "provisional",
            })),
          ];
          yield* writeFileStringAtomically({
            filePath: routesPath,
            contents: yield* encodeJson(updated),
          });
        }
      }
    }).pipe(
      Effect.catch((cause) =>
        Effect.sync(() => failed.push(id)).pipe(
          Effect.andThen(
            Effect.logWarning("Free model catalog kept its previous entries", {
              instanceId,
              reason: cause instanceof Error ? cause.name : "catalog-unavailable",
            }),
          ),
        ),
      ),
    );
  }
  if (failed.length)
    return yield* new ServerSettingsError({
      operation: "refresh-free-models",
      settingsPath: base,
      providerInstanceId: failed.join(", "),
    });
  return yield* service.getSettings;
});
