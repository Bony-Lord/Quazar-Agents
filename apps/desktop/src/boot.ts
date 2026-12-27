const { app } = require("electron") as typeof import("electron");
if (
  app.isPackaged &&
  !app.commandLine.hasSwitch("js-flags") &&
  process.env.MTCODE_MEMORY_MODE !== "default"
) {
  app.commandLine.appendSwitch("js-flags", "--optimize-for-size");
}
process.env.MTCODE_IMPORT_ALL_HISTORY ??= "1";
require("./compileCache.cjs");
require("./main.cjs");
