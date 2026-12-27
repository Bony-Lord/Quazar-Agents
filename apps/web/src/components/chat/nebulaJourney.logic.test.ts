import { describe, expect, it } from "vite-plus/test";
import { approachDistance, skyFrame, skyMap, timelineDistance } from "./nebulaJourney.logic";

describe("space scene", () => {
  it("uses the same locations on the way back without repeating every screen", () => {
    const map = skyMap("chat A", "orbit");
    const at = (d: number) => skyFrame(map, 960, 760, d).worlds;
    const first = at(0);
    expect(first.length).toBeGreaterThan(1);
    expect(at(3600)).not.toEqual(first);
    expect(at(0)).toEqual(first);
    expect(at(0)).not.toEqual(skyFrame(skyMap("chat B", "orbit"), 960, 760, 0).worlds);
    const types = new Set<number>();
    for (let d = 0; d < 10800; d += 180) for (const w of at(d)) types.add(w.kind);
    expect(types.size).toBe(5);
  });
  it("remains bounded and continuous at cell boundaries even far into a long chat", () => {
    for (const preset of ["auto", "orbit", "tide", "copper", "veil"] as const) {
      const map = skyMap("isolated", preset);
      for (const [w, h] of [
        [320, 501],
        [920, 780],
        [3840, 1250],
      ] as const) {
        for (const n of [1, 3, 121, 36000]) {
          const a = skyFrame(map, w, h, 1080 * n - 0.01).worlds;
          const b = skyFrame(map, w, h, 1080 * n + 0.01).worlds;
          expect(b.length).toBeLessThanOrEqual(4);
          const visible = a.filter((world) => world.y >= 0 && world.y < h);
          expect(visible.length).toBeGreaterThan(0);
          for (const planet of visible) {
            const after = b.find((x) => x.slot === planet.slot);
            expect(after?.x).toBe(planet.x);
            expect(after?.kind).toBe(planet.kind);
            expect(Math.abs(after!.y - planet.y)).toBeLessThan(0.02);
          }
        }
      }
    }
  });
  it("ignores prepended history, elastic overscroll and large restoration jumps", () => {
    const distance = (scrollHeight: number, scrollTop: number) =>
      timelineDistance({ scrollHeight, scrollTop, clientHeight: 700 });
    expect(distance(1000, 190)).toBe(distance(5000, 4190));
    expect(distance(1000, 380)).toBe(0);
    expect(distance(1000, -123)).toBe(300);
    expect(approachDistance(20, 9050, 0.03)).toBe(9050);
    expect(approachDistance(20, 220, 0.03)).toBeGreaterThan(20);
    expect(approachDistance(20, 220, 0.03)).toBeLessThan(220);
  });
});
