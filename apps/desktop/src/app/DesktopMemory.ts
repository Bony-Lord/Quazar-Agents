// Keep these options on the packaged renderer and backend only. NODE_OPTIONS
// would also affect provider processes and the user's terminal sessions.
export function desktopMemoryFlags(
  packaged: boolean,
  platform: NodeJS.Platform,
  mode: string | undefined,
): readonly string[] {
  if (!packaged || mode === "default") return [];
  if (platform !== "win32") return ["--optimize-for-size"];
  // Frequent collections can interrupt input and animation on large Windows profiles.
  if (mode !== "compact") return [];
  return [
    "--optimize-for-size",
    "--memory-saver-mode",
    "--max-semi-space-size=2",
    "--memory-reducer-delay-ms=1200",
    "--gc-memory-reducer-start-delay-ms=2000",
  ];
}

export function configureDesktopMemory(
  commandLine: Pick<Electron.CommandLine, "hasSwitch" | "appendSwitch">,
  packaged: boolean,
  platform: NodeJS.Platform,
  mode: string | undefined,
) {
  const flags = desktopMemoryFlags(packaged, platform, mode);
  if (flags.length === 0) return;
  if (!commandLine.hasSwitch("js-flags")) commandLine.appendSwitch("js-flags", flags.join(" "));
}
