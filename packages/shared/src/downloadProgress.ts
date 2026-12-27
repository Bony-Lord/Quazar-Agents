/** Keep the last tenth for a finished transfer. Unknown sizes use an indeterminate bar. */
export function downloadPercent(
  transferred: number | undefined,
  total: number | undefined,
  reported?: number,
): number | null {
  if (total !== undefined && Number.isFinite(total) && total > 0 && transferred !== undefined) {
    if (!Number.isFinite(transferred) || transferred < 0) return null;
    if (transferred >= total) return 100;
    // Scale integer byte counts before division so 28.75% rounds up to 28.8%.
    return Math.min(999, Math.round((transferred * 1000) / total)) / 10;
  }
  const value = reported;
  if (
    value === undefined ||
    !Number.isFinite(value) ||
    value < 0 ||
    (value === 0 && total !== undefined && !(total > 0))
  )
    return null;
  return value >= 100 ? 100 : Math.min(99.9, Math.round(value * 10) / 10);
}
