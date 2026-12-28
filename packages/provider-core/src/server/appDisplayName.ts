/**
 * The product name this server belongs to, for messages a user reads.
 *
 * The desktop passes its brand to the backend. Standalone servers use the fork name.
 *
 * @module provider-core/server/appDisplayName
 */

import { QUAZAR_AGENTS_NAME } from "@t3tools/shared/quazarAgents";

export const DEFAULT_APP_DISPLAY_NAME = QUAZAR_AGENTS_NAME;
const legacyBaseName = ["MT", "Code"].join(" ");

export function resolveAppDisplayName(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = env.T3CODE_APP_DISPLAY_NAME?.trim();
  if (!configured || configured.length === 0) return DEFAULT_APP_DISPLAY_NAME;
  return configured === legacyBaseName || configured.startsWith(`${legacyBaseName} (`)
    ? DEFAULT_APP_DISPLAY_NAME
    : configured;
}

/** "<Provider> is disabled in <App> settings." */
export function providerDisabledMessage(
  providerLabel: string,
  env?: Record<string, string | undefined>,
): string {
  return `${providerLabel} is disabled in ${resolveAppDisplayName(env)} settings.`;
}
