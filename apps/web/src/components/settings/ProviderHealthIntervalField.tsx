import * as Duration from "effect/Duration";
import { IntervalSecondsField } from "./IntervalSecondsField";
import {
  normalizeProviderHealthIntervalSeconds,
  PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
} from "./SettingsPanels.logic";

interface ProviderHealthIntervalFieldProps {
  readonly valueSeconds: number;
  /** Field name for the accessible labels, e.g. "Provider health interval". */
  readonly label: string;
  readonly onCommit: (interval: Duration.Duration, options: { onFailed: () => void }) => void;
}

// Normalize on commit so typing a partial value cannot turn off health checks.
export function ProviderHealthIntervalField({
  valueSeconds,
  label,
  onCommit,
}: ProviderHealthIntervalFieldProps) {
  const stepperLabel = label.charAt(0).toLowerCase() + label.slice(1);

  return (
    <IntervalSecondsField
      value={valueSeconds}
      label={stepperLabel}
      min={0}
      step={PROVIDER_HEALTH_INTERVAL_STEP_SECONDS}
      normalize={normalizeProviderHealthIntervalSeconds}
      onCommit={(seconds, options) => onCommit(Duration.seconds(seconds), options)}
    />
  );
}
