import { ClientSettingsSchema } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { setActivityLanguage } from "../../computerUse/activityOverlay.ts";
import { setComputerUseMotion } from "../../computerUse/activityBridge.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopSnapShot from "../../snapShot/DesktopSnapShot.ts";
import { setWebChatLanguage } from "../../webChat/endpoint.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const applyDesktopLanguage = Effect.fnUntraced(function* (language: string) {
  let resolved = language;
  if (language === "system") {
    const app = yield* ElectronApp.ElectronApp;
    const preferred = yield* app.preferredSystemLanguages;
    resolved = preferred[0] ?? "en";
  }
  setActivityLanguage(resolved);
  setWebChatLanguage(resolved);
});

export const getClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CLIENT_SETTINGS_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(ClientSettingsSchema),
  handler: Effect.fn("desktop.ipc.clientSettings.get")(function* () {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const settings = Option.getOrNull(yield* clientSettings.get);
    yield* applyDesktopLanguage(settings?.language ?? "en");
    setComputerUseMotion(!settings || settings.nebulaEffects === "cinematic");
    return settings;
  }),
});

export const setClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CLIENT_SETTINGS_CHANNEL,
  payload: ClientSettingsSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.clientSettings.set")(function* (settings) {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
    yield* clientSettings.set(settings);
    yield* applyDesktopLanguage(settings.language);
    setComputerUseMotion(settings.nebulaEffects === "cinematic");
    yield* snapShot.configure(settings);
  }),
});
