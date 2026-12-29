// @effect-diagnostics nodeBuiltinImport:off - pre-ready distro resolution reads the packaged package.json synchronously before app services exist.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  LEGACY_QUAZAR_APP_ALPHA_NAME,
  LEGACY_QUAZAR_APP_DEV_NAME,
  QUAZAR_AGENTS_NAME,
} from "@t3tools/shared/quazarAgents";

export type DesktopDistroId = "default" | "munim";

// Renderer and OAuth URLs stay on t3code://app. The installed OS handler owns thread links.
export function resolveThreadDeepLinkScheme(input: {
  readonly distroId: DesktopDistroId;
  readonly isDevelopment: boolean;
}): string {
  const scheme = input.distroId === "munim" ? "qagents" : "t3code";
  return input.isDevelopment ? `${scheme}-dev` : scheme;
}

export interface RuntimeDesktopDistro {
  readonly id: DesktopDistroId;
  readonly baseName: string;
  readonly userDataDirName: string;
  readonly legacyUserDataDirName: string;
  readonly defaultHomeDirName: string;
  readonly appUserModelId: string;
  readonly linuxDesktopEntryName: string;
  readonly linuxWmClass: string;
}

function readPackagedDistro(appPath: string | undefined): DesktopDistroId | null {
  if (!appPath) return null;
  try {
    const raw = NodeFS.readFileSync(NodePath.join(appPath, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as { t3DesktopDistro?: string };
    if (pkg.t3DesktopDistro === "munim") return "munim";
  } catch {
    // unpackaged / missing
  }
  return null;
}

export function resolveRuntimeDesktopDistroId(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly appPath?: string | undefined;
  readonly isDevelopment: boolean;
}): DesktopDistroId {
  if (input.env.T3CODE_DESKTOP_DISTRO?.trim() === "munim") return "munim";
  if (!input.isDevelopment) {
    const packaged = readPackagedDistro(input.appPath);
    if (packaged) return packaged;
  }
  return "default";
}

export function resolveRuntimeDesktopDistro(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly appPath?: string | undefined;
  readonly isDevelopment: boolean;
}): RuntimeDesktopDistro {
  const id = resolveRuntimeDesktopDistroId(input);
  if (id === "munim") {
    return {
      id,
      baseName: QUAZAR_AGENTS_NAME,
      userDataDirName: input.isDevelopment ? "qagents-dev" : "qagents",
      legacyUserDataDirName: input.isDevelopment
        ? LEGACY_QUAZAR_APP_DEV_NAME
        : LEGACY_QUAZAR_APP_ALPHA_NAME,
      defaultHomeDirName: ".qagents",
      appUserModelId: input.isDevelopment ? "dev.toicy.qagents.dev" : "dev.toicy.qagents",
      linuxDesktopEntryName: input.isDevelopment ? "qagents-dev.desktop" : "qagents.desktop",
      linuxWmClass: input.isDevelopment ? "qagents-dev" : "qagents",
    };
  }
  return {
    id,
    baseName: "T3 Code",
    userDataDirName: input.isDevelopment ? "t3code-dev" : "t3code",
    legacyUserDataDirName: input.isDevelopment ? "T3 Code (Dev)" : "T3 Code (Alpha)",
    defaultHomeDirName: ".t3",
    appUserModelId: input.isDevelopment ? "com.t3tools.t3code.dev" : "com.t3tools.t3code",
    linuxDesktopEntryName: input.isDevelopment ? "t3code-dev.desktop" : "t3code.desktop",
    linuxWmClass: input.isDevelopment ? "t3code-dev" : "t3code",
  };
}

/**
 * The product name for messages the user reads, resolved from the running
 * build. Main-process code that only needs a name (an error dialog, a keyring
 * hint) can call this instead of threading DesktopEnvironment through.
 */
export function desktopAppDisplayName(
  env: NodeJS.ProcessEnv = process.env,
  appPath: string | undefined = process.resourcesPath
    ? NodePath.join(process.resourcesPath, "app.asar")
    : undefined,
): string {
  return resolveRuntimeDesktopDistro({
    env,
    ...(appPath === undefined ? {} : { appPath }),
    isDevelopment: false,
  }).baseName;
}

/**
 * Do this before Electron or the server opens any databases. Existing worktrees,
 * native logins and Chrome's unpacked extension have absolute paths. Give the
 * same files a new entry point rather than moving a live SQLite database.
 * Fresh installations never create historical paths. A current profile wins.
 */
export function prepareQuazarProfiles(home: string, appData: string) {
  function connect(parent: string, current: string, previous: string) {
    const source = NodePath.join(parent, previous);
    const destination = NodePath.join(parent, current);
    if (!NodeFS.statSync(source, { throwIfNoEntry: false })?.isDirectory()) return;
    if (NodeFS.lstatSync(destination, { throwIfNoEntry: false })) return;
    try {
      NodeFS.symlinkSync(
        source,
        destination,
        HostProcess.Platform.defaultValue() === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      // A simultaneous launch may establish the same link first.
      if (
        (error as NodeJS.ErrnoException).code !== "EEXIST" ||
        !NodeFS.statSync(destination, { throwIfNoEntry: false })?.isDirectory()
      )
        throw error;
    }
  }
  connect(home, ".qagents", ".mt");
  connect(appData, "qagents", "mt");
}
