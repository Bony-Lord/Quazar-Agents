import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ServerSettingsError } from "@t3tools/contracts";
import {
  QAGENTS_DESKTOP_PROFILE,
  qagentsDesktopProfileEnv,
} from "@t3tools/shared/munimComputerUse";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import { claudeDesktopMcpServerConfig, resolveEnabledDesktopMcp } from "./desktopMcpLaunch.ts";

describe("resolveEnabledDesktopMcp", () => {
  it.effect("omits the MCP when Computer Use is disabled", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "munim-computer-use-enabled-",
      });
      const binaryPath = `${baseDir}/munim-computer-use`;
      yield* fileSystem.writeFileString(binaryPath, "binary");
      yield* fileSystem.chmod(binaryPath, 0o755);

      const resolved = yield* resolveEnabledDesktopMcp().pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Environment, {
          QAGENTS_DESKTOP_MCP_PATH: binaryPath,
        }),
        Effect.provide(ServerSettings.layerTest({ desktopControl: { enabled: false } })),
      );

      assert.equal(resolved, undefined);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("passes env when agent cursor or browser control is off", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "munim-computer-use-enabled-",
      });
      const binaryPath = `${baseDir}/munim-computer-use`;
      yield* fileSystem.writeFileString(binaryPath, "binary");
      yield* fileSystem.chmod(binaryPath, 0o755);

      const resolved = yield* resolveEnabledDesktopMcp().pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Environment, {
          QAGENTS_DESKTOP_MCP_PATH: binaryPath,
        }),
        Effect.provide(
          ServerSettings.layerTest({
            desktopControl: {
              enabled: true,
              agentCursorEnabled: false,
              browserControlEnabled: false,
            },
          }),
        ),
      );

      assert.isDefined(resolved);
      assert.equal(resolved?.path, binaryPath);
      // Always under Quazar Agents's identity, plus QAgents-prefixed tunables for the toggles.
      assert.deepEqual(resolved?.env, [
        { name: "COMPUTER_USE_PROFILE", value: qagentsDesktopProfileEnv().COMPUTER_USE_PROFILE },
        { name: "QAGENTS_DESKTOP_AGENT_CURSOR_TASK_FADE_SECS", value: "1" },
        { name: "QAGENTS_DESKTOP_AGENT_CURSOR", value: "0" },
        { name: "QAGENTS_DESKTOP_BROWSER", value: "0" },
      ]);
      assert.equal(QAGENTS_DESKTOP_PROFILE.name, "qagents-desktop");
      assert.deepEqual(QAGENTS_DESKTOP_PROFILE.nativeHostNames, ["dev.toicy.qagents.desktop"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("omits the MCP when settings cannot be read", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "munim-computer-use-enabled-",
      });
      const binaryPath = `${baseDir}/munim-computer-use`;
      yield* fileSystem.writeFileString(binaryPath, "binary");
      yield* fileSystem.chmod(binaryPath, 0o755);

      const settingsError = new ServerSettingsError({
        settingsPath: `${baseDir}/settings.json`,
        operation: "read-file",
        cause: "boom",
      });
      const failingService = {
        start: Effect.void,
        ready: Effect.void,
        getSettings: Effect.fail(settingsError),
        updateSettings: () => Effect.fail(settingsError),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.succeed(Stream.empty),
      };

      const resolved = yield* resolveEnabledDesktopMcp().pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Environment, {
          QAGENTS_DESKTOP_MCP_PATH: binaryPath,
        }),
        Effect.provideService(ServerSettings.ServerSettingsService, failingService as never),
      );

      assert.equal(resolved, undefined);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("claudeDesktopMcpServerConfig", () => {
  it("always sends an args array so Claude's setMcpServers can connect it", () => {
    assert.deepStrictEqual(
      claudeDesktopMcpServerConfig({ path: "/opt/qagents/munim-computer-use", env: [] }),
      {
        type: "stdio",
        command: "/opt/qagents/munim-computer-use",
        args: [],
      },
    );
    assert.deepStrictEqual(
      claudeDesktopMcpServerConfig({
        path: "/opt/qagents/munim-computer-use",
        env: [{ name: "QAGENTS_DESKTOP_BROWSER", value: "0" }],
      }),
      {
        type: "stdio",
        command: "/opt/qagents/munim-computer-use",
        args: [],
        env: { QAGENTS_DESKTOP_BROWSER: "0" },
      },
    );
  });
});
