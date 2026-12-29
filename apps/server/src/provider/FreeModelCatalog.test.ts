import { expect } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  anonymousTextCatalog,
  freeTextCatalog,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ServerSettingsService } from "../serverSettings.ts";
import { ServerConfig } from "../config.ts";
import {
  installFreeModels,
  connectGatewayPreset,
  syncFreeModelCatalogs,
} from "./FreeModelCatalog.ts";

it("keeps only explicitly zero-priced text models when refreshing a mixed catalog", () => {
  const pricing = { prompt: "0", completion: "0" };
  const free = { id: "free-chat", pricing, architecture: { output_modalities: ["text"] } };
  expect(
    freeTextCatalog([
      free,
      { id: "unknown" },
      free,
      { id: "{env:KEY}", pricing },
      { id: "request-fee", pricing: { ...pricing, request: "0.1" } },
      { id: "cache-fee", pricing: { ...pricing, input_cache_read: "0.3" } },
      { id: "empty", pricing, output_modalities: [] },
      { id: "paid", pricing: { prompt: "0.002", completion: "0" } },
      { id: "dynamic-price", pricing: { prompt: "-1", completion: "-1" } },
      { id: "audio", pricing, architecture: { output_modalities: ["text", "audio"] } },
      { id: "empty-price", pricing: { prompt: "", completion: "" } },
    ]),
  ).toEqual([free]);
});

it.effect("disallows redirects on both authenticated catalog URLs when /models is absent", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "samp-catalog-" });
    const requests: string[] = [];
    const connected = yield* connectGatewayPreset({
      presetId: "remote-openai-compatible",
      serviceId: "samp",
      direct: true,
      apiKey: "fixture-key",
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest(DEFAULT_SERVER_SETTINGS),
          Layer.mock(ServerConfig)({
            stateDir,
            settingsPath: path.join(stateDir, "settings.json"),
          } as never),
        ),
      ),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request, _url, _signal, fiber) => {
          requests.push(request.url);
          expect(request.headers.authorization).toBe("Bearer fixture-key");
          expect(Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect).toBe(
            "error",
          );
          if (request.url.endsWith("/models")) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(null, { status: 404 })),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                data: [{ id: "model-one" }, { id: "model-two" }],
              }),
            ),
          );
        }),
      ),
    );
    expect(requests).toEqual(["https://api.samp.team/v1/models", "https://api.samp.team/v1/model"]);
    expect(connected.providerInstances[ProviderInstanceId.make("api-samp")]?.config).toMatchObject({
      customModels: ["model-one", "model-two"],
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("connects a loopback gateway and rejects a remote endpoint without changing it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "mt-local-gateway-" });
    const configPath = path.join(stateDir, "gateways", "local-openai.json");
    yield* Effect.gen(function* () {
      const connected = yield* connectGatewayPreset({
        presetId: "local-openai-compatible",
        baseUrl: "http://127.0.0.1:1234/v1",
        models: "qwen3, gemma3",
      });
      expect(connected.providerInstances[ProviderInstanceId.make("local-openai")]).toMatchObject({
        driver: "opencode",
        accountTier: "local",
        config: { customModels: ["local-openai/qwen3", "local-openai/gemma3"] },
        environment: [{ name: "OPENCODE_CONFIG", value: configPath }],
      });
      const saved = yield* fs.readFileString(configPath);
      expect(saved).toContain("http://127.0.0.1:1234/v1");
      const denied = yield* Effect.flip(
        connectGatewayPreset({
          presetId: "local-openai-compatible",
          baseUrl: "https://outside.invalid/v1",
          models: "qwen3",
        }),
      );
      expect(denied.operation).toBe("connect-gateway");
      expect(yield* fs.readFileString(configPath)).toBe(saved);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest(DEFAULT_SERVER_SETTINGS),
          FetchHttpClient.layer,
          Layer.mock(ServerConfig)({
            stateDir,
            settingsPath: path.join(stateDir, "settings.json"),
          } as never),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "refreshing a catalog preserves every other provider and the target connection settings",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "mt-free-catalog-" });
      const filename = path.join(home, "catalog.json");
      yield* fs.writeFileString(
        filename,
        JSON.stringify({ provider: { "kilo-free": { models: { old: { name: "Old" } } } } }),
      );
      const codex = {
        driver: ProviderDriverKind.make("codex"),
        enabled: true as const,
        accountTier: "subscription" as const,
      };
      const kilo = {
        driver: ProviderDriverKind.make("opencode"),
        enabled: true as const,
        accountTier: "free" as const,
        environment: [{ name: "OPENCODE_CONFIG", value: filename, sensitive: false }],
        config: {
          configuredCatalogOnly: true,
          binaryPath: "preserved-executable",
          customModels: ["kilo-free/old"],
        },
      };
      const program = Effect.gen(function* () {
        const result = yield* syncFreeModelCatalogs();
        expect(Object.keys(result.providerInstances).sort()).toEqual(["codex", "kilo-free"]);
        expect(result.providerInstances[ProviderInstanceId.make("codex")]).toEqual(codex);
        const refreshed = result.providerInstances[ProviderInstanceId.make("kilo-free")];
        expect(refreshed?.environment).toEqual(kilo.environment);
        expect(refreshed?.config).toMatchObject({
          binaryPath: "preserved-executable",
          configuredCatalogOnly: true,
        });
        expect(refreshed?.config).toMatchObject({
          customModels: [{ slug: "kilo-free/new-free", name: "New free" }],
        });
      });
      yield* program.pipe(
        Effect.provide(
          ServerSettingsService.layerTest({
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: {
              [ProviderInstanceId.make("codex")]: codex,
              [ProviderInstanceId.make("kilo-free")]: kilo,
            },
          }),
        ),
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({
                  data: [
                    { id: "new-free", name: "New free", pricing: { prompt: "0", completion: "0" } },
                  ],
                }),
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "discovers free OpenRouter models once per refresh for two accounts and never posts a prompt",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "mt-openrouter-" });
      let queries = 0;
      const getApi = HttpClient.make((request) => {
        expect(request.url).toBe("https://openrouter.ai/api/v1/models");
        expect(request.method).toBe("GET");
        expect(request.headers.authorization).toBeUndefined();
        queries++;
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({
              data: [
                { id: "company/model:free", pricing: { prompt: "0", completion: "0" } },
                { id: "company/billed", pricing: { prompt: "0", completion: "0" } },
                { id: "company/paid:free", pricing: { prompt: "0", completion: "1" } },
                {
                  id: "company/request:free",
                  pricing: { prompt: "0", completion: "0", request: "1" },
                },
              ],
            }),
          ),
        );
      });
      yield* Effect.gen(function* () {
        for (const accountId of ["one", "two"]) {
          const result = yield* connectGatewayPreset({
            presetId: "remote-openai-compatible",
            serviceId: "openrouter-free",
            apiKey: "test-only",
            accountId,
          });
          const instance =
            result.providerInstances[ProviderInstanceId.make("openrouter-free-" + accountId)];
          expect(instance?.config).toMatchObject({
            customModels: ["remote-openai/company/model:free"],
          });
          const text = yield* fs.readFileString(
            path.join(stateDir, "gateways", "openrouter-free-" + accountId + ".json"),
          );
          expect(text).not.toContain("test-only");
        }
        const refreshed = yield* syncFreeModelCatalogs();
        expect(Object.keys(refreshed.providerInstances)).toHaveLength(2);
        expect(queries).toBe(3);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ServerSettingsService.layerTest(DEFAULT_SERVER_SETTINGS),
            Layer.mock(ServerConfig)({
              stateDir,
              settingsPath: path.join(stateDir, "settings.json"),
            } as never),
          ),
        ),
        Effect.provideService(HostProcess.HomeDirectory, stateDir),
        Effect.provideService(HttpClient.HttpClient, getApi),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps local discovery on loopback and sends a key only to the selected service", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "mt-endpoints-" });
    const requests: string[] = [];
    const getApi = HttpClient.make((request) => {
      requests.push(request.url);
      expect(request.headers.authorization).toBe(
        request.url.startsWith("https://") ? "Bearer test-key" : undefined,
      );
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({
            data: [{ id: "chat" }, { id: "embed-text" }, { id: "tts-1" }, { id: "chat" }],
          }),
        ),
      );
    });
    yield* Effect.gen(function* () {
      yield* Effect.flip(
        connectGatewayPreset({
          presetId: "remote-openai-compatible",
          serviceId: "groq",
          apiKey: "test-key",
          baseUrl: "https://wrong.invalid/v1",
        }),
      );
      yield* Effect.flip(
        connectGatewayPreset({
          presetId: "local-openai-compatible",
          baseUrl: "http://example.org/v1",
        }),
      );
      yield* connectGatewayPreset({
        presetId: "remote-openai-compatible",
        serviceId: "custom",
        baseUrl: "https://example.org/v1",
        apiKey: "test-key",
      });
      const local = yield* connectGatewayPreset({ presetId: "local-openai-compatible" });
      expect(
        local.providerInstances[ProviderInstanceId.make("local-openai")]?.config,
      ).toMatchObject({ customModels: ["local-openai/chat"] });
      const remote = yield* connectGatewayPreset({
        presetId: "remote-openai-compatible",
        serviceId: "groq",
        apiKey: "test-key",
      });
      expect(remote.providerInstances[ProviderInstanceId.make("api-groq")]?.config).toMatchObject({
        customModels: ["remote-openai/chat"],
      });
      expect(requests).toEqual([
        "https://example.org/v1/models",
        "http://127.0.0.1:1234/v1/models",
        "https://api.groq.com/openai/v1/models",
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest(DEFAULT_SERVER_SETTINGS),
          Layer.mock(ServerConfig)({
            stateDir,
            settingsPath: path.join(stateDir, "settings.json"),
          } as never),
        ),
      ),
      Effect.provideService(HttpClient.HttpClient, getApi),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("allows only compatible zero-cost public chat models with an explicit tariff", () => {
  const kilo = { id: "test:free", isFree: true, pricing: { prompt: "0", completion: "0" } };
  const zen = {
    id: "big-pickle",
    modalities: { input: ["text"], output: ["text"] },
    cost: { text: { input: { price: 0, cache: { read: 0 } }, output: { price: 0 } } },
    api: { "chat-completions": { base_url: "https://opencode.ai/inference/openai/v1" } },
  };
  expect(
    anonymousTextCatalog("kilo", [
      kilo,
      { ...kilo, id: "normal" },
      { ...kilo, id: "fee:free", pricing: { ...kilo.pricing, fee: 2 } },
      { ...kilo, id: "disabled:free", isFree: false },
      { ...kilo, id: "unknown:free", pricing: {} },
    ]),
  ).toEqual([kilo]);
  expect(
    anonymousTextCatalog("zen", [
      zen,
      { id: "a-free" },
      { ...zen, id: "z-free", api: {} },
      { ...zen, id: "b-free", cost: { ...zen.cost, other: 1 } },
      { ...zen, id: "c-free", modalities: { output: ["image"] } },
      {
        ...zen,
        id: "d-free",
        cost: { text: { input: { price: 0, cache: { write: 1 } }, output: { price: 0 } } },
      },
    ]),
  ).toEqual([zen]);
});

it.effect(
  "installs working services without a key or CLI and refreshes without new prompts or touching other accounts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "mt-public-" });
      const requests: string[] = [];
      const getApi = HttpClient.make((request) => {
        expect(request.headers.authorization).toBeUndefined();
        requests.push(request.method + " " + request.url);
        const kilo = request.url.includes("kilo.ai");
        const data = kilo
          ? [
              { id: "kilo-auto/free", isFree: true, pricing: { prompt: "0", completion: "0" } },
              { id: "test:free", isFree: true, pricing: { prompt: 0, completion: 0 } },
              null,
              { id: "no-price:free" },
            ]
          : [
              {
                id: "big-pickle",
                cost: { text: { input: { price: 0 }, output: { price: 0 } } },
                api: {
                  "chat-completions": { base_url: "https://opencode.ai/inference/openai/v1" },
                },
              },
            ];
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            request.method === "GET"
              ? Response.json({ data })
              : kilo
                ? Response.json({ choices: [{ message: { content: "OK" } }] })
                : Response.json({ error: { code: "FreeUsageLimitError" } }, { status: 429 }),
          ),
        );
      });
      const main = ProviderInstanceId.make("codex");
      const id = ProviderInstanceId.make("qagents-free-kilo");
      const existing = { driver: ProviderDriverKind.make("codex"), enabled: true };
      yield* Effect.gen(function* () {
        const settings = yield* installFreeModels();
        expect(settings.freeModelChecks).toEqual([
          { service: "kilo", status: "connected", count: 2, model: "kilo-auto/free" },
          { service: "zen", status: "limited", count: 1, model: "big-pickle" },
        ]);
        expect(settings.providerInstances[main]).toEqual(existing);
        expect(settings.providerInstances[id]).toMatchObject({
          driver: "acpRegistry",
          accountTier: "free",
          routingRole: "assistant",
          config: {
            directChat: { service: "kilo" },
            customModels: ["kilo-auto/free", "test:free"],
          },
        });
        expect(
          settings.providerInstances[ProviderInstanceId.make("qagents-free-zen")],
        ).toBeUndefined();
        const refreshed = yield* syncFreeModelCatalogs();
        expect(refreshed.providerInstances[id]).toEqual(settings.providerInstances[id]);
        expect(requests.filter((s) => s.startsWith("POST"))).toHaveLength(2);
        const service = yield* ServerSettingsService;
        const manual = {
          ...settings.providerInstances[id]!,
          config: {
            source: "local",
            directChat: { service: "kilo", catalog: "manual" },
            customModels: ["test:free"],
          },
        };
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: id,
          instance: manual,
        });
        expect((yield* syncFreeModelCatalogs()).providerInstances[id]).toEqual(manual);
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: id,
          instance: { ...settings.providerInstances[id]!, enabled: false },
        });
        const checkedAgain = yield* installFreeModels();
        expect(checkedAgain.freeModelChecks.map((entry) => entry.status)).toEqual([
          "skipped",
          "limited",
        ]);
        expect(yield* service.getSettings).not.toHaveProperty("freeModelChecks");
        expect((yield* service.getSettings).providerInstances[id]?.enabled).toBe(false);
        expect(requests.filter((s) => s.startsWith("POST") && s.includes("kilo.ai"))).toHaveLength(
          1,
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ServerSettingsService.layerTest({
              ...DEFAULT_SERVER_SETTINGS,
              providerInstances: { [main]: existing },
            }),
            Layer.mock(ServerConfig)({
              stateDir,
              settingsPath: stateDir + "/settings.json",
            } as never),
          ),
        ),
        Effect.provideService(HostProcess.HomeDirectory, stateDir),
        Effect.provideService(HttpClient.HttpClient, getApi),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
