import type { DesktopAppBranding } from "@t3tools/contracts";
import { QUAZAR_AGENTS_NAME, QUAZAR_AGENTS_REPOSITORY } from "@t3tools/shared/quazarAgents";
import {
  formatAppDisplayName,
  formatDisplayedAppVersion,
  resolveHostedAppChannelLabel,
  resolveWebAppStageLabel,
} from "./branding.logic";

function readInjectedDesktopAppBranding(): DesktopAppBranding | null {
  if (typeof window === "undefined") {
    return null;
  }

  return window.desktopBridge?.getAppBranding() ?? null;
}

const legacyBaseName = ["MT", "Code"].join(" ");
const normalizeLegacyBrandName = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === legacyBaseName || trimmed.startsWith(`${legacyBaseName} (`)
    ? QUAZAR_AGENTS_NAME
    : trimmed;
};
const rawInjectedDesktopAppBranding = readInjectedDesktopAppBranding();
const injectedDesktopAppBranding = rawInjectedDesktopAppBranding
  ? {
      ...rawInjectedDesktopAppBranding,
      baseName:
        normalizeLegacyBrandName(rawInjectedDesktopAppBranding.baseName) ?? QUAZAR_AGENTS_NAME,
      displayName:
        normalizeLegacyBrandName(rawInjectedDesktopAppBranding.displayName) ?? QUAZAR_AGENTS_NAME,
    }
  : null;
const hostedAppChannel = import.meta.env.VITE_HOSTED_APP_CHANNEL?.trim().toLowerCase();

export const HOSTED_APP_CHANNEL =
  hostedAppChannel === "latest" || hostedAppChannel === "nightly" ? hostedAppChannel : null;
export const HOSTED_APP_CHANNEL_LABEL = resolveHostedAppChannelLabel(HOSTED_APP_CHANNEL);
export const APP_BASE_NAME =
  normalizeLegacyBrandName(
    injectedDesktopAppBranding?.baseName ?? import.meta.env.VITE_APP_BASE_NAME,
  ) ?? QUAZAR_AGENTS_NAME;
export const APP_HAS_UPDATE_TRACKS = APP_BASE_NAME !== QUAZAR_AGENTS_NAME;

const resolvedStageLabel =
  injectedDesktopAppBranding?.stageLabel ??
  import.meta.env.VITE_APP_STAGE_LABEL?.trim() ??
  resolveWebAppStageLabel({
    hostedAppChannel: APP_HAS_UPDATE_TRACKS ? HOSTED_APP_CHANNEL : null,
    development: import.meta.env.DEV,
  });

export const APP_STAGE_LABEL =
  !APP_HAS_UPDATE_TRACKS && resolvedStageLabel === "Nightly"
    ? import.meta.env.DEV
      ? "Dev"
      : "Beta"
    : resolvedStageLabel;
export const APP_DISPLAY_NAME =
  normalizeLegacyBrandName(
    injectedDesktopAppBranding?.displayName ?? import.meta.env.VITE_APP_DISPLAY_NAME,
  ) ??
  (APP_HAS_UPDATE_TRACKS
    ? formatAppDisplayName({ baseName: APP_BASE_NAME, stageLabel: APP_STAGE_LABEL })
    : APP_BASE_NAME);
export const APP_VERSION = import.meta.env.APP_VERSION || "0.0.0";
export const APP_DISPLAY_VERSION = formatDisplayedAppVersion({
  version: APP_VERSION,
  stripNightlyPrerelease: !APP_HAS_UPDATE_TRACKS,
});
export const APP_GITHUB_REPOSITORY = QUAZAR_AGENTS_REPOSITORY;
export const DESKTOP_DOWNLOAD_URL = `https://github.com/${APP_GITHUB_REPOSITORY}/releases/latest`;
export const MOBILE_APP_URL = !APP_HAS_UPDATE_TRACKS
  ? `https://github.com/${APP_GITHUB_REPOSITORY}/releases`
  : "https://t3.codes/mobile";
