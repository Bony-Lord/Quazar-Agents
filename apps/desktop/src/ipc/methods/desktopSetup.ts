import { DesktopSetupRequest, DesktopSetupResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ElectronWindow } from "../../electron/ElectronWindow.ts";
import { ElectronDialog } from "../../electron/ElectronDialog.ts";
import { DesktopAppSettings } from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { setupCommands } from "./setupCommands.ts";
import { localModels, localWindowHints } from "./localModels.ts";
import { windowHintSignal } from "../../computerUse/activityBridge.ts";

import { DesktopEnvironment } from "../../app/DesktopEnvironment.ts";
let setup: ReturnType<typeof setupCommands> | undefined;
const models = localModels();
const hints = localWindowHints();

export const desktopSetup = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.DESKTOP_SETUP_CHANNEL,
  payload: DesktopSetupRequest,
  result: DesktopSetupResult,
  handler: Effect.fn("desktop.ipc.setup")(function* (input, event) {
    const main = yield* (yield* ElectronWindow).main;
    if (
      !event ||
      Option.isNone(main) ||
      main.value.webContents.id !== event.sender.id ||
      event.senderFrame !== main.value.webContents.mainFrame ||
      !(yield* (yield* DesktopAppSettings).get).localEnvironmentEnabled
    )
      return { error: "denied" as const };
    if (input.action === "windowHint" || input.action === "cancelWindowHint") {
      return yield* Effect.promise(() => hints(input, windowHintSignal()));
    }
    const { platform } = yield* DesktopEnvironment;
    const programs = (setup ??= setupCommands(undefined, platform));
    if (input.action === "githubAccounts")
      return yield* Effect.promise(() => programs(input, () => {}));
    if (!("russian" in input) || input.action === "testModel")
      return yield* Effect.promise(() => models(input));
    const ru = input.russian;
    const t = (russian: string, english: string) => (ru ? russian : english);
    const message =
      input.action === "switchGitHub"
        ? t(
            "Сменить активный аккаунт GitHub CLI для всех программ на ",
            "Switch the active GitHub CLI account for all apps to ",
          ) +
          input.login +
          "?"
        : input.action === "loginGitHub"
          ? t(
              "Войти в GitHub CLI через браузер? Активный аккаунт CLI может измениться.",
              "Sign in to GitHub CLI in your browser? This may change the active CLI account.",
            )
          : input.action === "pull"
            ? t(
                "Скачать модель Ollama на этот компьютер? ",
                "Download this Ollama model to this computer? ",
              ) + input.model
            : t("Установить через WinGet? ", "Install using WinGet? ") +
              (input.action === "installGitHub" ? "GitHub CLI" : "Ollama");
    const dialog = yield* ElectronDialog;
    const answer = yield* dialog
      .showMessageBox(
        {
          type: "question",
          title: "Quazar Agents",
          message,
          buttons: [t("Отмена", "Cancel"), t("Продолжить", "Continue")],
          defaultId: 0,
          cancelId: 0,
        },
        main.value,
      )
      .pipe(Effect.orElseSucceed(() => ({ response: 0 })));
    if (answer.response !== 1) return { error: "cancelled" as const };
    if (input.action === "pull") return yield* Effect.promise(() => models(input));
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    return yield* Effect.promise(() =>
      programs(input, (code) => {
        void run(
          dialog
            .showMessageBox(
              {
                type: "info",
                title: "GitHub CLI",
                message: t(
                  "Введите этот код только на github.com/login/device",
                  "Enter this code only on github.com/login/device",
                ),
                detail: code,
                buttons: ["OK"],
              },
              main.value,
            )
            .pipe(Effect.ignore),
        );
      }),
    );
  }),
});
