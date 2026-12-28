/** Quazar Agents retains the original distro selector, package ID and protocol for upgrades. */
import { QUAZAR_AGENTS_NAME, QUAZAR_AGENTS_REPOSITORY } from "@t3tools/shared/quazarAgents";

export type DesktopDistroId = "default" | "munim";

export interface DesktopDistroIdentity {
  readonly id: DesktopDistroId;
  readonly appId: string;
  readonly productName: string;
  readonly packageName: string;
  readonly artifactName: string;
  readonly description: string;
  readonly author: string;
  readonly updateRepository: string | undefined;
  readonly protocolSchemes: readonly string[];
  readonly protocolName: string;
  readonly linuxExecutableName: string;
  readonly linuxStartupWmClass: string;
  /** .deb control-file Maintainer. */
  readonly linuxMaintainer: string;
  readonly nsisShortcutName: string;
  readonly nsisInstallDirectoryName: string;
}

const OFFICIAL: DesktopDistroIdentity = {
  id: "default",
  appId: "com.t3tools.t3code",
  productName: "T3 Code",
  packageName: "t3code",
  artifactName: "T3-Code-${version}-${arch}.${ext}",
  description: "T3 Code desktop build",
  author: "T3 Tools",
  updateRepository: undefined,
  protocolSchemes: ["t3code", "t3code-dev"],
  protocolName: "T3 Code",
  linuxExecutableName: "t3code",
  linuxStartupWmClass: "t3code",
  linuxMaintainer: "T3 Tools <hello@t3.codes>",
  nsisShortcutName: "T3 Code",
  nsisInstallDirectoryName: "t3code",
};

const MUNIM: DesktopDistroIdentity = {
  id: "munim",
  // Keep the installed application identity for in-place upgrades and deep links.
  appId: "com.munim.mtcode",
  productName: QUAZAR_AGENTS_NAME,
  packageName: "mtcode",
  artifactName: "Quazar-Agents-${version}-${arch}.${ext}",
  description: "Quazar Agents desktop workspace for coding agents",
  author: "Bony-Lord",
  updateRepository: QUAZAR_AGENTS_REPOSITORY,
  protocolSchemes: ["mtcode", "mtcode-dev"],
  protocolName: QUAZAR_AGENTS_NAME,
  linuxExecutableName: "mtcode",
  linuxStartupWmClass: "mtcode",
  linuxMaintainer: "Bony-Lord <228292075+Bony-Lord@users.noreply.github.com>",
  nsisShortcutName: QUAZAR_AGENTS_NAME,
  nsisInstallDirectoryName: "mtcode",
};

export function resolveDesktopDistroId(
  raw: string | undefined | null = process.env.T3CODE_DESKTOP_DISTRO,
): DesktopDistroId {
  return raw?.trim() === "munim" ? "munim" : "default";
}

export function resolveDesktopDistroIdentity(
  raw: string | undefined | null = process.env.T3CODE_DESKTOP_DISTRO,
): DesktopDistroIdentity {
  return resolveDesktopDistroId(raw) === "munim" ? MUNIM : OFFICIAL;
}
