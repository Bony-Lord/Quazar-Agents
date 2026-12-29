import { configureDesktopMemory } from "./app/DesktopMemory.ts";

const { app } = require("electron") as typeof import("electron");
configureDesktopMemory(
  app.commandLine,
  app.isPackaged,
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Electron switches must be set before loading the compile cache and the Effect runtime.
  process.platform,
  process.env.QAGENTS_MEMORY_MODE ?? process.env.MTCODE_MEMORY_MODE,
);
process.env.QAGENTS_IMPORT_ALL_HISTORY ??= process.env.MTCODE_IMPORT_ALL_HISTORY ?? "1";
require("./compileCache.cjs");
require("./main.cjs");
