import type { UnifiedSettings } from "@t3tools/contracts/settings";

type Preset = UnifiedSettings["nebulaScene"];
export interface SkyMap {
  seed: number;
  style: number;
}
export interface SkyWorld {
  slot: number;
  x: number;
  y: number;
  radius: number;
  kind: number;
  tilt: number;
  phase: number;
}
export interface SkyFrame {
  map: SkyMap;
  distance: number;
  worlds: SkyWorld[];
}

// Stable, local variation. No history, message content or thread IDs are cached.
export function skyMap(threadKey: string, preset: Preset): SkyMap {
  let seed = 0;
  for (let i = 0; i < threadKey.length; i++)
    seed = (Math.imul(seed, 31) + threadKey.charCodeAt(i)) | 0;
  const style =
    preset === "auto"
      ? Math.floor(sample(seed, 1) * 4)
      : { orbit: 0, tide: 1, copper: 2, veil: 3 }[preset];
  return { seed, style };
}

function sample(seed: number, channel: number) {
  let x = seed + Math.imul(channel, 0x9e3779b1);
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

export function timelineDistance(
  element: Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">,
) {
  const max = Math.max(0, element.scrollHeight - element.clientHeight);
  const position = Math.min(max, Math.max(0, max - element.scrollTop));
  return position < 1 ? 0 : position;
}

// Work in cells relative to the bottom. Prepending messages above the visible
// area leaves the composition unchanged. Only neighbouring cells can enter the
// view, so both CPU and uniform storage stay bounded for very large histories.
export function skyFrame(map: SkyMap, width: number, height: number, distance: number): SkyFrame {
  const { seed, style } = map;
  const offset = distance / 1080;
  const start = Math.floor(offset - 1.35);
  const scale = Math.min(210, width * (width < 500 ? 0.185 : 0.155), height * 0.178);
  const worlds: SkyWorld[] = [];
  for (let slot = start; slot < start + 4; slot++) {
    const id = seed + Math.imul(slot, 0x27d4eb2d);
    const major = slot % 2 === 0;
    const radius = scale * (major ? 0.81 + 0.24 * sample(id, 2) : 0.28 + 0.3 * sample(id, 2));
    const y = height * (0.298 + (offset - slot) * 0.505 + (sample(id, 3) - 0.5) * 0.062);
    const margin = radius * 1.82 + 12;
    if (y + margin < 0 || y - margin > height) continue;
    const pair = Math.ceil(slot / 2);
    const flip = sample(seed + Math.imul(pair, 0x7f4a7c15), 4) < 0.26;
    const right = major !== flip;
    const inset = width * ((major ? 0.15 : 0.19) + sample(id, 5) * 0.115);
    // Cycle through all materials, but vary their order between groups.
    const stride = 1 + Math.floor(sample(seed, 8 + Math.floor(slot / 5)) * 4);
    const kind = (((slot * stride) % 5) + 5 + style) % 5;
    worlds.push({
      slot,
      x: right ? width - inset : inset,
      y,
      radius,
      kind,
      tilt: (sample(id, 6) - 0.5) * 0.72 + (kind === 0 ? 0.3 : 0),
      phase: sample(id, 7) * Math.PI * 2,
    });
  }
  return { map, distance, worlds };
}

export function approachDistance(current: number, next: number, dt: number) {
  const delta = next - current;
  // Don't fly through thousands of messages after a search jump or restoration.
  if (Math.abs(delta) > 3200 || Math.abs(delta) < 0.25) return next;
  return current + delta * (1 - Math.exp(-dt * 17));
}
