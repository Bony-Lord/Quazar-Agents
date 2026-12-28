import type { SkyConditions, SkyPhase, SkyWeather } from "./skyConditions";

export type { SkyConditions, SkyPhase, SkyWeather } from "./skyConditions";
export const SKY_PHASES: readonly SkyPhase[] = ["dawn", "day", "dusk", "night"];
export const SKY_WEATHER: readonly SkyWeather[] = [
  "clear",
  "cloudy",
  "rain",
  "snow",
  "fog",
  "storm",
];
export const isLocalSky = (selection: string) =>
  selection === "local-day-night" || selection === "local-weather";
const title = (value: string) => value[0]!.toUpperCase() + value.slice(1);
export const SKY_OPTIONS = SKY_PHASES.flatMap((phase) =>
  SKY_WEATHER.map((weather) => ({
    value: `sky-${phase}-${weather}`,
    label: `${title(phase)} · ${title(weather)}`,
    phase,
    weather,
  })),
);

// The sidebar may repaint every minute. Keep the system icon stable between coarse changes.
export function skyIconConditions(conditions: SkyConditions): SkyConditions {
  const step = Math.abs(conditions.sun) < 16 ? 2 : 10;
  const round = (value: number, by: number) => Math.round(value / by) * by;
  return {
    ...conditions,
    sun: round(conditions.sun, step),
    sunAzimuth: conditions.sunAzimuth < 180 ? 90 : 270,
    moon: null,
    low: round(conditions.low, 0.25),
    mid: round(conditions.mid, 0.25),
    high: round(conditions.high, 0.25),
    intensity: round(conditions.intensity, 0.5),
    fog: round(conditions.fog, 0.5),
    wind: 10,
    seed: 0,
  };
}

export const skyIconKey = (conditions: SkyConditions) => {
  const icon = skyIconConditions(conditions);
  return [
    icon.sun,
    icon.sunAzimuth,
    icon.low,
    icon.mid,
    icon.high,
    icon.precipitation,
    icon.intensity,
    icon.thunder,
    icon.fog,
  ].join("|");
};
