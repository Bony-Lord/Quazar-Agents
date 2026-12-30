import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AcpRegistryOperationError,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { AcpRegistrySettings } from "../settings.ts";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as AcpRegistryRuntimeCoordinator from "./AcpRegistryRuntimeCoordinator.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import {
  AcpRegistryDriver,
  applyAcpRegistryAvailableCommands,
  applyAcpRegistryLiveConfiguration,
  buildCheckedAcpRegistrySnapshot,
  checkAcpRegistryProviderReadiness,
  checkAcpRegistryProviderStatus,
} from "./driver.ts";
import { normalizeAcpRegistryLiveConfiguration } from "./probe.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const identity = {
  instanceId: ProviderInstanceId.make("acpRegistry_test"),
  displayName: "Test ACP",
  accentColor: undefined,
  continuationKey: "acpRegistry:instance:acpRegistry_test",
};
const noSessionManagement = {
  canList: false,
  canLoad: false,
  canResume: false,
  canLogout: false,
  canDelete: false,
  canConfigureProviders: false,
} as const;

function catalogWithInspection(
  inspection: AcpRegistrySupport.AcpRegistryInspection,
): AcpRegistrySupport.AcpRegistryCatalog["Service"] {
  return {
    search: () => Effect.die("unused search"),
    prepare: () => Effect.die("unused prepare"),
    inspect: () => Effect.succeed(inspection),
    resolve: () => Effect.die("unused resolve"),
    uninstallManagedBinary: () => Effect.die("unused uninstall"),
  };
}

describe("acpRegistrySnapshotReadiness", () => {
  it("treats a live empty command advertisement as an authoritative replacement", () => {
    const provider = buildCheckedAcpRegistrySnapshot({
      ...identity,
      settings: decodeSettings({ agentId: "test-agent" }),
      checkedAt: "2026-08-13T10:00:00.000Z",
      inspection: {
        status: "ready",
        agentId: "test-agent",
        version: "1.0.0",
        distribution: "npx",
        documentationUrl: "https://example.test/agent/setup",
      },
      probe: {
        probe: {
          instanceId: identity.instanceId,
          ready: true,
          icon: null,
          authMethods: [],
          models: [],
          currentModelId: null,
          configOptions: [],
          sessionManagement: noSessionManagement,
        },
        slashCommands: [{ name: "stale" }],
        skills: [{ name: "stale-skill", path: "stale", enabled: true }],
      },
    });

    const replaced = applyAcpRegistryAvailableCommands(
      provider,
      Option.some({ slashCommands: [], skills: [] }),
    );
    expect(replaced.slashCommands).toEqual([]);
    expect(replaced.skills).toEqual([]);
    expect(applyAcpRegistryAvailableCommands(provider, Option.none()).slashCommands).toEqual([
      { name: "stale" },
    ]);
    expect(provider.iconUrl).toBe(
      "https://cdn.agentclientprotocol.com/registry/v1/latest/test-agent.svg",
    );
    expect(provider.setup).toMatchObject({
      canAuthenticate: false,
      documentationUrl: "https://example.test/agent/setup",
    });
  });

  it("keeps authentication unknown when an agent permits a discovery session before sign-in", () => {
    const snapshot = buildCheckedAcpRegistrySnapshot({
      ...identity,
      settings: decodeSettings({ agentId: "test-agent" }),
      checkedAt: "2026-08-13T10:00:00.000Z",
      inspection: {
        status: "ready",
        agentId: "test-agent",
        version: "1.0.0",
        distribution: "binary",
      },
      probe: {
        probe: {
          instanceId: identity.instanceId,
          ready: true,
          icon: null,
          authMethods: [{ id: "browser", name: "Browser", description: null, type: "agent" }],
          models: [],
          currentModelId: null,
          configOptions: [],
          sessionManagement: noSessionManagement,
        },
        slashCommands: [],
        skills: [],
      },
    });
    expect(snapshot.auth.status).toBe("unknown");
    expect(snapshot.setup?.canAuthenticate).toBe(true);
    expect(
      applyAcpRegistryLiveConfiguration(
        snapshot,
        { models: [], currentModelId: null, configOptions: [] },
        [],
      ).auth.status,
    ).toBe("unknown");
  });

  it("overlays live configuration without dropping probe-owned session capabilities", () => {
    const provider = buildCheckedAcpRegistrySnapshot({
      ...identity,
      settings: decodeSettings({ agentId: "test-agent" }),
      checkedAt: "2026-08-13T10:00:00.000Z",
      inspection: {
        status: "ready",
        agentId: "test-agent",
        version: "1.0.0",
        distribution: "npx",
      },
      probe: {
        probe: {
          instanceId: identity.instanceId,
          ready: true,
          icon: null,
          authMethods: [],
          models: [{ id: "probe-model", name: "Probe model", description: null }],
          currentModelId: "probe-model",
          configOptions: [],
          sessionManagement: {
            canList: true,
            canLoad: true,
            canResume: true,
            canLogout: true,
            canDelete: true,
            canConfigureProviders: true,
          },
        },
        slashCommands: [],
        skills: [],
      },
    });

    expect(
      applyAcpRegistryLiveConfiguration(
        provider,
        {
          models: [{ id: "live-model", name: "Live model", description: null }],
          currentModelId: "live-model",
          configOptions: [],
        },
        [],
      ),
    ).toMatchObject({
      auth: { status: "unknown", canLogout: true },
      nativeSessions: { canList: true, canLoad: true, canResume: true },
      models: [{ slug: "live-model", isDefault: true }],
    });

    expect(
      applyAcpRegistryLiveConfiguration(
        provider,
        { models: [], currentModelId: null, configOptions: [] },
        [],
      ).models,
    ).toEqual(provider.models);

    const liveOptions = [
      {
        id: "effort",
        label: "Effort",
        type: "select" as const,
        options: [{ id: "high", label: "High" }],
        currentValue: "high",
      },
    ];
    expect(
      applyAcpRegistryLiveConfiguration(
        provider,
        { models: [], currentModelId: null, configOptions: liveOptions },
        [],
      ).models,
    ).toMatchObject([
      {
        slug: "probe-model",
        isDefault: true,
        capabilities: { optionDescriptors: [{ id: "effort", currentValue: "high" }] },
      },
    ]);

    // Session configOptions describe the current model only.
    const sharedMode = {
      id: "mode",
      label: "Mode",
      type: "select" as const,
      options: [{ id: "ask", label: "Ask" }],
      currentValue: "ask",
    };
    const twoModelList = [
      { id: "glm", name: "GLM", description: null },
      { id: "opus", name: "Opus", description: null },
    ];
    const afterGlm = applyAcpRegistryLiveConfiguration(
      provider,
      {
        models: twoModelList,
        currentModelId: "glm",
        configOptions: [...liveOptions, sharedMode],
        modelOptionIds: ["effort"],
      },
      [],
    );
    const twoModels = afterGlm.models;
    expect(twoModels.find((model) => model.slug === "glm")).toMatchObject({
      capabilities: { optionDescriptors: [{ id: "effort" }, { id: "mode" }] },
    });
    expect(
      twoModels.find((model) => model.slug === "opus")?.capabilities?.optionDescriptors ?? [],
    ).toEqual([sharedMode]);
    // A later session on another model keeps the options learned for this one.
    const afterOpus = applyAcpRegistryLiveConfiguration(
      afterGlm,
      {
        models: twoModelList,
        currentModelId: "opus",
        configOptions: [{ ...liveOptions[0]!, id: "thinking" }, sharedMode],
        modelOptionIds: ["thinking"],
      },
      [],
    ).models;
    expect(afterOpus.find((model) => model.slug === "glm")).toMatchObject({
      capabilities: { optionDescriptors: [{ id: "mode" }, { id: "effort" }] },
    });
    expect(afterOpus.find((model) => model.slug === "opus")).toMatchObject({
      capabilities: { optionDescriptors: [{ id: "thinking" }, { id: "mode" }] },
    });

    // Other models take the levels they advertise in `_meta`.
    const effort = {
      id: "effort",
      name: "Effort",
      category: "thought_level",
      type: "select" as const,
      currentValue: "high",
      options: [{ value: "high", name: "High" }],
    };
    const advertised = applyAcpRegistryLiveConfiguration(
      provider,
      normalizeAcpRegistryLiveConfiguration([effort], undefined, {
        currentModelId: "opus",
        availableModels: [
          { modelId: "opus", name: "Opus" },
          {
            modelId: "haiku",
            name: "Haiku",
            _meta: { reasoningEfforts: [{ value: "low", label: "Low" }], reasoningEffort: "low" },
          },
          { modelId: "glm", name: "GLM", _meta: { supportsReasoningEffort: false } },
        ],
      }),
      [],
    ).models.map((model) => model.capabilities?.optionDescriptors ?? []);
    expect(advertised).toEqual([
      [{ ...liveOptions[0]!, role: "reasoning" }],
      [
        {
          ...liveOptions[0]!,
          role: "reasoning",
          options: [{ id: "low", label: "Low" }],
          currentValue: "low",
        },
      ],
      [],
    ]);
  });

  it("projects discovery without claiming authentication when no login methods are advertised", () => {
    const snapshot = buildCheckedAcpRegistrySnapshot({
      ...identity,
      settings: decodeSettings({
        agentId: "test-agent",
        customModels: [" custom-model ", "gpt-discovered"],
      }),
      checkedAt: "2026-08-13T10:00:00.000Z",
      inspection: {
        status: "ready",
        agentId: "test-agent",
        version: "1.0.0",
        distribution: "npx",
      },
      probe: {
        probe: {
          instanceId: identity.instanceId,
          ready: true,
          icon: null,
          authMethods: [],
          models: [{ id: "gpt-discovered", name: "GPT Discovered", description: null }],
          currentModelId: "gpt-discovered",
          configOptions: [],
          sessionManagement: noSessionManagement,
        },
        slashCommands: [{ name: "plan", description: "Create a plan", input: { hint: "topic" } }],
        skills: [{ name: "workspace-skill", path: "acp://skill/workspace-skill", enabled: true }],
      },
    });

    expect(snapshot.auth).toEqual({ status: "unknown", canLogout: false });
    expect(snapshot.supportsTextGeneration).toBe(false);
    expect(
      snapshot.models.map(({ slug, name, isCustom, isDefault }) => ({
        slug,
        name,
        isCustom,
        isDefault,
      })),
    ).toEqual([
      {
        slug: "gpt-discovered",
        name: "GPT Discovered",
        isCustom: false,
        isDefault: true,
      },
      {
        slug: "custom-model",
        name: "custom-model",
        isCustom: true,
        isDefault: undefined,
      },
    ]);
    expect(snapshot.slashCommands).toEqual([
      { name: "plan", description: "Create a plan", input: { hint: "topic" } },
    ]);
    expect(snapshot.skills).toEqual([
      { name: "workspace-skill", path: "acp://skill/workspace-skill", enabled: true },
    ]);
  });

  it("keeps a default model only when the agent advertises none", () => {
    const snapshot = buildCheckedAcpRegistrySnapshot({
      ...identity,
      settings: decodeSettings({ agentId: "test-agent" }),
      checkedAt: "2026-08-13T10:00:00.000Z",
      inspection: {
        status: "ready",
        agentId: "test-agent",
        version: "1.0.0",
        distribution: "uvx",
      },
      probe: {
        probe: {
          instanceId: identity.instanceId,
          ready: true,
          icon: null,
          authMethods: [],
          models: [],
          currentModelId: null,
          configOptions: [],
          sessionManagement: noSessionManagement,
        },
        slashCommands: [],
        skills: [],
      },
    });

    expect(snapshot.models.map((model) => model.slug)).toEqual(["default"]);
    expect(snapshot.models[0]?.isDefault).toBe(true);
  });

  it.each(["registry", "local"] as const)(
    "reports failed authentication after successful %s inspection",
    (source) => {
      const snapshot = buildCheckedAcpRegistrySnapshot({
        ...identity,
        settings: decodeSettings({
          source,
          ...(source === "local" ? { commandPath: "test-agent" } : { agentId: "test-agent" }),
          authMethodId: "grok-login",
        }),
        checkedAt: "2026-08-13T10:00:00.000Z",
        inspection: {
          status: "ready",
          agentId: "test-agent",
          version: source === "local" ? null : "1.0.0",
          distribution: source === "local" ? "local" : "binary",
        },
        probeError: new AcpRegistryOperationError({
          reason: "authentication_failed",
          message: "Login required.",
          authMethods: [
            {
              id: "api-key",
              name: "API key",
              description: null,
              type: "env_var",
            },
            {
              id: "grok-login",
              name: "Log in with Grok",
              description: null,
              type: "agent",
            },
          ],
        }),
      });

      expect(snapshot).toMatchObject({
        installed: true,
        version: source === "local" ? null : "1.0.0",
        status: "warning",
        setup: { canAuthenticate: true },
        auth: {
          status: "unauthenticated",
          type: "agent",
          label: "Log in with Grok",
        },
        message: 'Sign in in provider settings using "Log in with Grok".',
      });
    },
  );

  it.effect("runs the disposable probe only after local inspection is ready", () =>
    Effect.gen(function* () {
      const settings = decodeSettings({ agentId: "test-agent" });
      const environment = { PATH: "/provider/bin" };
      let receivedEnvironment: NodeJS.ProcessEnv | undefined;
      const snapshot = yield* checkAcpRegistryProviderStatus(
        {
          ...identity,
          settings,
          cwd: "/workspace",
          environment,
        },
        (input) =>
          Effect.sync(() => {
            receivedEnvironment = input.environment;
            return {
              probe: {
                instanceId: identity.instanceId,
                ready: true as const,
                icon: null,
                authMethods: [],
                models: [{ id: "agent-model", name: "Agent Model", description: null }],
                currentModelId: "agent-model",
                configOptions: [],
                sessionManagement: noSessionManagement,
              },
              slashCommands: [{ name: "review" }],
              skills: [],
            };
          }),
      ).pipe(
        Effect.provideService(
          AcpRegistrySupport.AcpRegistryCatalog,
          catalogWithInspection({
            status: "ready",
            agentId: "test-agent",
            version: "1.0.0",
            distribution: "npx",
          }),
        ),
      );

      expect(receivedEnvironment).toEqual({ ...environment, MISE_OFFLINE: "1" });
      expect(snapshot).toMatchObject({
        auth: { status: "unknown" },
        models: [{ slug: "agent-model" }],
        slashCommands: [{ name: "review" }],
        skills: [],
      });
    }),
  );

  it.effect("publishes concrete local readiness before background ACP discovery", () =>
    Effect.gen(function* () {
      const snapshot = yield* checkAcpRegistryProviderReadiness({
        ...identity,
        settings: decodeSettings({ agentId: "test-agent" }),
        environment: { PATH: "/provider/bin" },
      }).pipe(
        Effect.provideService(
          AcpRegistrySupport.AcpRegistryCatalog,
          catalogWithInspection({
            status: "ready",
            agentId: "test-agent",
            version: "1.0.0",
            distribution: "npx",
          }),
        ),
      );

      expect(snapshot).toMatchObject({
        installed: true,
        status: "ready",
        version: "1.0.0",
        auth: { status: "unknown" },
        message: "Checking ACP authentication, models, and commands in the background...",
      });
    }),
  );
});

const fakeAgentSource = `
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } });
  } else if (method === "session/new") {
    const modelIds = JSON.parse(readFileSync(process.argv[2], "utf8"));
    send({
      id,
      result: {
        sessionId: "probe-session",
        models: {
          currentModelId: modelIds[0],
          availableModels: modelIds.map((modelId) => ({ modelId, name: modelId })),
        },
      },
    });
    send({
      method: "session/update",
      params: {
        sessionId: "probe-session",
        update: { sessionUpdate: "available_commands_update", availableCommands: [] },
      },
    });
  } else {
    send({ id, result: {} });
  }
});
`;

const driverLayer = TestProviderHost.layer({ runBackgroundWork: false }).pipe(
  Layer.provideMerge(AcpRegistryRuntimeCoordinator.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(driverLayer, { excludeTestServices: true })("AcpRegistryDriver", (it) => {
  it.effect(
    "checks a bounded selection on one account without allowing stale model ids or background generation",
    () =>
      Effect.gen(function* () {
        const instance = yield* AcpRegistryDriver.create({
          instanceId: identity.instanceId,
          displayName: "Team",
          enabled: true,
          environment: [{ name: "MT_GATEWAY_API_KEY", value: "test-only", sensitive: true }],
          config: decodeSettings({
            source: "local",
            directChat: { service: "custom", baseUrl: "https://team.example/v1" },
            customModels: ["alpha", "beta"],
          }),
        }).pipe(
          Effect.provideService(
            AcpRegistrySupport.AcpRegistryCatalog,
            catalogWithInspection({ status: "unconfigured" }),
          ),
        );
        const request = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }))
          .mockResolvedValueOnce(
            Response.json({ error: { code: "model_not_found" } }, { status: 404 }),
          )
          .mockResolvedValueOnce(
            Response.json({ error: { code: "invalid_api_key" } }, { status: 401 }),
          );
        yield* Effect.addFinalizer(() => Effect.sync(() => request.mockRestore()));
        expect(instance.checkModelReplies).toBeDefined();
        yield* Effect.flip(instance.checkModelReplies!(["alpha", "old"]));
        expect(request).not.toHaveBeenCalled();
        const checks = yield* instance.checkModelReplies!(["alpha", "beta"]);
        expect(checks.map((row) => row.status)).toEqual(["available", "denied"]);
        expect((yield* instance.snapshot.getSnapshot).models.map((m) => m.access)).toEqual([
          "available",
          "denied",
        ]);
        expect((yield* instance.snapshot.getSnapshot).auth.status).toBe("authenticated");
        yield* instance.checkModelReplies!(["alpha"]);
        const stale = yield* instance.snapshot.getSnapshot;
        expect(stale.auth.status).toBe("unauthenticated");
        expect(stale.status).not.toBe("ready");
        expect(stale.models[0]?.access).not.toBe("denied");
        expect(request).toHaveBeenCalledTimes(3);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refreshes free catalogs without admitting priced or unpriced models on a familiar suffix",
    () =>
      Effect.gen(function* () {
        const instance = yield* AcpRegistryDriver.create({
          instanceId: identity.instanceId,
          displayName: "Kilo",
          enabled: true,
          environment: [],
          config: decodeSettings({
            source: "local",
            directChat: { service: "kilo" },
            customModels: ["old:free"],
          }),
        }).pipe(
          Effect.provideService(
            AcpRegistrySupport.AcpRegistryCatalog,
            catalogWithInspection({ status: "unconfigured" }),
          ),
        );
        const request = vi
          .spyOn(globalThis, "fetch")
          .mockRejectedValue(new Error("unexpected request"))
          .mockResolvedValueOnce(
            Response.json({
              data: [
                {
                  id: "new:free",
                  isFree: true,
                  pricing: { prompt: 0, completion: "0.0" },
                  available: true,
                },
                { id: "old:free", isFree: true, pricing: { prompt: 0, completion: 1 } },
                { id: "unverified:free", isFree: true },
              ],
            }),
          );
        yield* Effect.addFinalizer(() => Effect.sync(() => request.mockRestore()));
        yield* instance.refreshModels!();
        expect((yield* instance.snapshot.getSnapshot).models.map((m) => m.slug)).toEqual([
          "new:free",
        ]);
        expect(request).toHaveBeenCalledOnce();
        expect(request).toHaveBeenCalledWith(
          "https://ai-gateway.kilo.ai/api/v1/models",
          expect.objectContaining({ method: "GET", headers: { Accept: "application/json" } }),
        );
      }),
  );

  it.effect("refreshes the owning SAMP catalog and retains it on failure", () =>
    Effect.gen(function* () {
      const instance = yield* AcpRegistryDriver.create({
        instanceId: identity.instanceId,
        displayName: "SAMP",
        enabled: true,
        environment: [{ name: "QAGENTS_GATEWAY_API_KEY", value: "test-only", sensitive: true }],
        config: decodeSettings({
          source: "local",
          directChat: { service: "samp" },
          customModels: ["old"],
        }),
      }).pipe(
        Effect.provideService(
          AcpRegistrySupport.AcpRegistryCatalog,
          catalogWithInspection({ status: "unconfigured" }),
        ),
      );
      const request = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ data: [{ id: "new-one" }, { id: "new-two" }] }))
        .mockResolvedValueOnce(Response.json({ id: "new-one" }))
        .mockResolvedValueOnce(Response.json({ error: "denied" }, { status: 403 }))
        .mockResolvedValueOnce(Response.json({ error: "denied" }, { status: 403 }));
      yield* Effect.addFinalizer(() => Effect.sync(() => request.mockRestore()));
      expect(instance.refreshModels).toBeDefined();
      yield* instance.refreshModels!();
      expect((yield* instance.snapshot.getSnapshot).models.map((model) => model.slug)).toEqual([
        "new-one",
        "new-two",
      ]);
      expect((yield* instance.snapshot.getSnapshot).models.map((model) => model.access)).toEqual([
        "reachable",
        "denied",
      ]);
      yield* Effect.flip(instance.refreshModels!());
      expect((yield* instance.snapshot.getSnapshot).models.map((model) => model.slug)).toEqual([
        "new-one",
        "new-two",
      ]);
      expect(request).toHaveBeenCalledWith(
        "https://api.samp.team/v1/models",
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: "Bearer test-only" }),
        }),
      );
    }),
  );
  it.effect(
    "recovers SAMP after transient authorization errors only on a fresh catalog, requiring a new confirmed reply",
    () =>
      Effect.gen(function* () {
        const instance = yield* AcpRegistryDriver.create({
          instanceId: identity.instanceId,
          displayName: "SAMP",
          enabled: true,
          environment: [{ name: "QAGENTS_GATEWAY_API_KEY", value: "test-only", sensitive: true }],
          config: decodeSettings({
            source: "local",
            directChat: { service: "samp" },
            customModels: ["alpha"],
          }),
        }).pipe(
          Effect.provideService(
            AcpRegistrySupport.AcpRegistryCatalog,
            catalogWithInspection({ status: "unconfigured" }),
          ),
        );
        const request = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(
            Response.json({ error: { code: "invalid_api_key" } }, { status: 401 }),
          )
          .mockResolvedValueOnce(new Response("", { status: 503 }))
          .mockResolvedValueOnce(Response.json({ data: [{ id: "alpha" }] }))
          .mockResolvedValueOnce(new Response("<html>Proxy error</html>", { status: 403 }))
          .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }));
        yield* Effect.addFinalizer(() => Effect.sync(() => request.mockRestore()));
        yield* instance.checkModelReplies!(["alpha"]);
        expect((yield* instance.snapshot.getSnapshot).auth.status).toBe("unauthenticated");
        yield* Effect.flip(instance.refreshModels!());
        expect((yield* instance.snapshot.getSnapshot).auth.status).toBe("unauthenticated");
        yield* instance.refreshModels!();
        const refreshed = yield* instance.snapshot.getSnapshot;
        expect(refreshed.auth.status).toBe("unknown");
        expect(refreshed.models[0]?.access).toBe("unknown");
        yield* instance.checkModelReplies!(["alpha"]);
        expect((yield* instance.snapshot.getSnapshot).auth.status).toBe("authenticated");
        expect(request).toHaveBeenCalledTimes(5);
      }).pipe(Effect.scoped),
  );
  it.effect("becomes ready after discovering models for an empty SAMP catalog", () =>
    Effect.gen(function* () {
      const instance = yield* AcpRegistryDriver.create({
        instanceId: identity.instanceId,
        displayName: "SAMP",
        enabled: true,
        environment: [{ name: "QAGENTS_GATEWAY_API_KEY", value: "test-only", sensitive: true }],
        config: decodeSettings({
          source: "local",
          directChat: { service: "samp" },
          customModels: [],
        }),
      }).pipe(
        Effect.provideService(
          AcpRegistrySupport.AcpRegistryCatalog,
          catalogWithInspection({ status: "unconfigured" }),
        ),
      );
      const request = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ data: [{ id: "new" }] }))
        .mockResolvedValueOnce(Response.json({ id: "new" }));
      yield* Effect.addFinalizer(() => Effect.sync(() => request.mockRestore()));
      expect((yield* instance.snapshot.getSnapshot).status).toBe("warning");
      yield* instance.refreshModels!();
      expect((yield* instance.snapshot.getSnapshot).status).toBe("ready");
    }),
  );
  it.effect(
    "loads SAMP limits with the owning key only on refresh and keeps the configured catalog",
    () =>
      Effect.gen(function* () {
        const instance = yield* AcpRegistryDriver.create({
          instanceId: identity.instanceId,
          displayName: "SAMP",
          enabled: true,
          environment: [{ name: "QAGENTS_GATEWAY_API_KEY", value: "test-only", sensitive: true }],
          config: decodeSettings({
            source: "local",
            directChat: { service: "samp" },
            customModels: ["qwen4-35b-a3b", "qwen3-max"],
          }),
        }).pipe(
          Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, {
            ...catalogWithInspection({ status: "unconfigured" }),
            inspect: () => Effect.die("unexpected registry probe"),
            resolve: () => Effect.die("unexpected child process"),
          }),
        );
        const request = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(
            Response.json(
              { data: [] },
              {
                headers: {
                  "x-seen-limit-usd": "1.25",
                  "x-seen-remaining-usd": "0.5",
                  "x-ratelimit-limit-requests": "100",
                  "x-ratelimit-remaining-requests": "0",
                },
              },
            ),
          )
          .mockRejectedValue(new Error("network error"));
        yield* Effect.addFinalizer(() => Effect.sync(() => request.mockRestore()));
        expect((yield* instance.snapshot.getSnapshot).usageLimits?.windows).toHaveLength(0);
        const snapshot = yield* instance.snapshot.refresh;
        expect(request).toHaveBeenCalledExactlyOnceWith(
          "https://api.samp.team/v1/models",
          expect.objectContaining({
            method: "GET",
            headers: expect.objectContaining({ Authorization: "Bearer test-only" }),
            redirect: "error",
            credentials: "omit",
          }),
        );
        expect(snapshot.usageLimits?.windows).toMatchObject([
          { usedPercent: 60, apiQuota: { unit: "usd", limit: 1.25, remaining: 0.5 } },
        ]);
        expect((yield* instance.snapshot.refresh).usageLimits).toEqual(snapshot.usageLimits);
        expect(snapshot.models.map((model) => model.slug)).toEqual(["qwen4-35b-a3b", "qwen3-max"]);
        expect(snapshot.status).toBe("ready");
        expect(snapshot.auth.status).toBe("unknown");
        expect(JSON.stringify(snapshot)).not.toContain("test-only");
      }),
  );
  it.effect(
    "keeps a budget through a partial response and removes a cap only on explicit removal",
    () =>
      Effect.gen(function* () {
        const instance = yield* AcpRegistryDriver.create({
          instanceId: identity.instanceId,
          displayName: "OpenRouter",
          enabled: true,
          environment: [{ name: "QAGENTS_GATEWAY_API_KEY", value: "test-only", sensitive: true }],
          config: decodeSettings({
            source: "local",
            directChat: { service: "openrouter" },
            customModels: ["test/model"],
          }),
        }).pipe(
          Effect.provideService(
            AcpRegistrySupport.AcpRegistryCatalog,
            catalogWithInspection({ status: "unconfigured" }),
          ),
        );
        const request = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValueOnce(Response.json({ data: { limit: 20, limit_remaining: 0 } }))
          .mockResolvedValueOnce(Response.json({ data: { limit: 20 } }))
          .mockResolvedValueOnce(Response.json({ data: { limit: null, limit_remaining: null } }))
          .mockResolvedValueOnce(Response.json({ data: { limit: 30, limit_remaining: 25 } }))
          .mockRejectedValue(new Error("Unexpected request"));
        yield* Effect.addFinalizer(() => Effect.sync(() => request.mockRestore()));
        const first = (yield* instance.snapshot.refresh).usageLimits;
        expect(first?.windows[0]?.apiQuota?.remaining).toBe(0);
        expect((yield* instance.snapshot.refresh).usageLimits).toEqual(first);
        expect((yield* instance.snapshot.refresh).usageLimits?.windows).toEqual([]);
        expect((yield* instance.snapshot.refresh).usageLimits?.windows[0]?.apiQuota).toEqual({
          unit: "usd",
          limit: 30,
          remaining: 25,
          budgetScope: "openrouterPaid",
        });
      }),
  );
  it.effect("drops cached and session-reported models when its caches are invalidated", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "acp-driver-" });
      const agentPath = path.join(directory, "agent.mjs");
      const modelsPath = path.join(directory, "models.json");
      yield* fileSystem.writeFileString(agentPath, fakeAgentSource);
      yield* fileSystem.writeFileString(modelsPath, JSON.stringify(["old-model"]));
      const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;

      const instance = yield* AcpRegistryDriver.create({
        instanceId: identity.instanceId,
        displayName: identity.displayName,
        enabled: true,
        environment: [],
        config: decodeSettings({ agentId: "test-agent" }),
      }).pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, {
          ...catalogWithInspection({
            status: "ready",
            agentId: "test-agent",
            version: "1.0.0",
            distribution: "npx",
          }),
          resolve: () =>
            Effect.succeed({
              distribution: "npx" as const,
              spawn: { command: process.execPath, args: [agentPath, modelsPath] },
            }),
        }),
      );
      const modelSlugs = instance.snapshot.streamChanges.pipe(
        Stream.map((snapshot) => snapshot.models.map((model) => model.slug)),
      );
      const waitForModels = (expected: ReadonlyArray<string>) =>
        modelSlugs.pipe(
          Stream.filter((slugs) => slugs.join() === expected.join()),
          Stream.runHead,
        );

      const probed = yield* waitForModels(["old-model"]).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* instance.snapshot.refresh;
      yield* Fiber.join(probed);
      yield* coordinator.publishLiveConfiguration(
        identity.instanceId,
        normalizeAcpRegistryLiveConfiguration([], undefined, {
          currentModelId: "old-model",
          availableModels: [{ modelId: "old-model", name: "old-model" }],
        }),
      );
      yield* fileSystem.writeFileString(modelsPath, JSON.stringify(["old-model", "new-model"]));

      const refreshed = yield* waitForModels(["old-model", "new-model"]).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* instance.invalidateCaches ?? Effect.void;
      yield* instance.snapshot.refresh;
      expect(Option.isSome(yield* Fiber.join(refreshed))).toBe(true);
    }),
  );

  it.effect("keeps options learned for each model across a refresh", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "acp-driver-" });
      const agentPath = path.join(directory, "agent.mjs");
      const modelsPath = path.join(directory, "models.json");
      yield* fileSystem.writeFileString(agentPath, fakeAgentSource);
      yield* fileSystem.writeFileString(modelsPath, JSON.stringify(["model-a", "model-b"]));
      const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;

      const instance = yield* AcpRegistryDriver.create({
        instanceId: identity.instanceId,
        displayName: identity.displayName,
        enabled: true,
        environment: [],
        config: decodeSettings({ agentId: "test-agent" }),
      }).pipe(
        Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, {
          ...catalogWithInspection({
            status: "ready",
            agentId: "test-agent",
            version: "1.0.0",
            distribution: "npx",
          }),
          resolve: () =>
            Effect.succeed({
              distribution: "npx" as const,
              spawn: { command: process.execPath, args: [agentPath, modelsPath] },
            }),
        }),
      );
      const effortBySlug = (snapshot: ServerProvider) =>
        snapshot.models
          .map(
            (model) =>
              `${model.slug}:${(model.capabilities?.optionDescriptors ?? []).map((option) => option.id).join("+")}`,
          )
          .join();
      const waitFor = (expected: string) =>
        instance.snapshot.streamChanges.pipe(
          Stream.filter((snapshot) => effortBySlug(snapshot) === expected),
          Stream.runHead,
        );
      const session = (currentModelId: string) =>
        normalizeAcpRegistryLiveConfiguration(
          [
            {
              id: "effort",
              name: "Effort",
              category: "thought_level",
              type: "select",
              currentValue: "high",
              options: [
                { value: "low", name: "Low" },
                { value: "high", name: "High" },
              ],
            },
          ],
          undefined,
          {
            currentModelId,
            availableModels: [
              { modelId: "model-a", name: "model-a" },
              { modelId: "model-b", name: "model-b" },
            ],
          },
        );

      const probed = yield* waitFor("model-a:,model-b:").pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* instance.snapshot.refresh;
      yield* Fiber.join(probed);
      const learned = yield* waitFor("model-a:effort,model-b:effort").pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* coordinator.publishLiveConfiguration(identity.instanceId, session("model-b"));
      yield* coordinator.publishLiveConfiguration(identity.instanceId, session("model-a"));
      yield* Fiber.join(learned);

      yield* instance.snapshot.refresh;
      expect(effortBySlug(yield* instance.snapshot.getSnapshot)).toBe(
        "model-a:effort,model-b:effort",
      );
    }),
  );
});
