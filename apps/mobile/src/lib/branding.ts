import Constants from "expo-constants";
import { QUAZAR_AGENTS_NAME } from "@t3tools/shared/quazarAgents";

type BrandingExtra = {
  readonly distroId?: unknown;
  readonly productName?: unknown;
  readonly connectProductName?: unknown;
  readonly scheme?: unknown;
  readonly schemeDev?: unknown;
  readonly schemePreview?: unknown;
};

function brandingExtra(): BrandingExtra {
  const extra = Constants.expoConfig?.extra;
  if (!extra || typeof extra !== "object") return {};
  return (extra as { branding?: BrandingExtra }).branding ?? {};
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** Product name shown in UI. */
export function getProductName(): string {
  return (
    readString(brandingExtra().productName) ??
    readString(Constants.expoConfig?.name)?.replace(/\s+(Dev|Preview)$/, "") ??
    "T3 Code"
  );
}

/** Connect product name. */
export function getConnectName(): string {
  return (
    readString(brandingExtra().connectProductName) ?? `${getProductName().split(" ")[0]} Connect`
  );
}

/** Auth / pairing client label sent to the environment. */
export function getMobileClientLabel(): string {
  return `${getProductName()} Mobile`;
}

/** Production deep-link scheme. */
export function getAppScheme(): string {
  return readString(brandingExtra().scheme) ?? "t3code";
}

export function getAppSchemeDev(): string {
  return readString(brandingExtra().schemeDev) ?? `${getAppScheme()}-dev`;
}

export function getAppSchemePreview(): string {
  return readString(brandingExtra().schemePreview) ?? `${getAppScheme()}-preview`;
}

/** First word of the product name for wordmark slots. */
export function getBrandMark(): string {
  return getProductName().split(" ")[0] ?? "T3";
}

/** The Quazar symbol is followed by the full name. Other wordmarks include the first word. */
export function getBrandLabel(): string {
  const product = getProductName();
  if (product === QUAZAR_AGENTS_NAME) return product;
  const parts = product.split(" ");
  return parts.slice(1).join(" ") || "Code";
}
