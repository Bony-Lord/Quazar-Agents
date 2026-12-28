import { DesktopSkillUpdateRequest, DesktopSkillUpdateResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { skillUpdates } from "../../skills/skillUpdates.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
export const manageSkills = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.MANAGE_SKILLS_CHANNEL,
  payload: DesktopSkillUpdateRequest,
  result: DesktopSkillUpdateResult,
  handler: Effect.fn("desktop.ipc.skills.manage")(function* (request, event) {
    const main = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (!event || Option.isNone(main) || event.sender.id !== main.value.webContents.id)
      return { installed: [], error: "Доступно только из главного окна Quazar Agents." };
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.promise(() => skillUpdates(environment, request));
  }),
});
