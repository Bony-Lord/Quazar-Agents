import {
  ComputerUseAppearanceSchema,
  DesktopChromeExtensionInstallResultSchema,
  DesktopComputerUsePermissionsStateSchema,
  DesktopComputerUsePrivacyPaneSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  openComputerUsePrivacySettings as openPrivacySettings,
  readComputerUsePermissions,
} from "../../computerUse/permissions.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { installChromeExtensionNow } from "../../computerUse/chromeExtensionSetup.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import {
  isComputerUsePaused,
  isComputerUseQuiet,
  setComputerUseAppearance,
  setComputerUseQuiet,
  pauseComputerUse,
  resumeComputerUse,
} from "../../computerUse/activityBridge.ts";

export const computerUseAppearance = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.COMPUTER_USE_APPEARANCE_CHANNEL,
  payload: ComputerUseAppearanceSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.computerUse.appearance")(function (appearance) {
    return Effect.sync(() => setComputerUseAppearance(appearance));
  }),
});

export const computerUseQuiet = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.COMPUTER_USE_QUIET_CHANNEL,
  payload: Schema.Union([Schema.Boolean, Schema.Undefined]),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.computerUse.quiet")(function (enabled) {
    return Effect.sync(() => {
      if (enabled !== undefined) setComputerUseQuiet(enabled);
      return isComputerUseQuiet();
    });
  }),
});

export const computerUsePause = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.COMPUTER_USE_PAUSE_CHANNEL,
  payload: Schema.Union([Schema.Boolean, Schema.Literal("pause")]),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.computerUse.pause")(function (resume) {
    return Effect.sync(() => {
      if (resume === "pause") pauseComputerUse();
      else if (resume) resumeComputerUse();
      return isComputerUsePaused();
    });
  }),
});

export const getComputerUsePermissions = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_COMPUTER_USE_PERMISSIONS_CHANNEL,
  payload: Schema.Undefined,
  result: DesktopComputerUsePermissionsStateSchema,
  handler: Effect.fn("desktop.ipc.computerUse.getComputerUsePermissions")(function () {
    return Effect.sync(() => readComputerUsePermissions());
  }),
});

export const openComputerUsePrivacySettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_COMPUTER_USE_PRIVACY_SETTINGS_CHANNEL,
  payload: DesktopComputerUsePrivacyPaneSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.computerUse.openComputerUsePrivacySettings")(function* (pane) {
    return yield* Effect.promise(() => openPrivacySettings(pane));
  }),
});

export const installChromeExtension = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.INSTALL_CHROME_EXTENSION_CHANNEL,
  payload: Schema.Undefined,
  result: DesktopChromeExtensionInstallResultSchema,
  handler: Effect.fn("desktop.ipc.computerUse.installChromeExtension")(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.promise(() => installChromeExtensionNow(environment.stateDir));
  }),
});
