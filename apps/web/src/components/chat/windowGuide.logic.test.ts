import { describe, expect, it } from "vite-plus/test";
import { changedArea } from "./windowGuide.logic";

const blank = new Uint8ClampedArray(80 * 48 * 4);
function block(pixels: Uint8ClampedArray, x: number, y: number, w: number, h: number) {
  for (let row = y; row < y + h; row++) {
    for (let col = x; col < x + w; col++) pixels[(row * 80 + col) * 4 + 1] = 192;
  }
}

describe("window change localization", () => {
  it("keeps the active corner despite twenty distant changed pixels on static edges", () => {
    const pixels = blank.slice();
    block(pixels, 60, 3, 17, 11);
    block(pixels, 3, 1, 17, 1);
    block(pixels, 30, 1, 1, 1);
    block(pixels, 4, 43, 1, 1);
    block(pixels, 38, 46, 1, 1);
    const change = changedArea(blank, pixels);
    expect(change?.region).toBe(2);
    expect(change!.left).toBeGreaterThan(0.65);
    expect(change!.height).toBeLessThan(0.45);
  });
  it("ignores tiny jitter, finds a small edit in every region and bounds the result", () => {
    const pixels = blank.slice();
    block(pixels, 0, 0, 2, 2);
    expect(changedArea(blank, pixels)).toBeNull();
    for (let i = 0; i < 9; i++) {
      const target = blank.slice();
      block(target, [0, 38, 77][i % 3]!, [0, 23, 46][Math.floor(i / 3)]!, 3, 2);
      const change = changedArea(blank, target)!;
      expect(change.region).toBe(i);
      expect(change.left).toBeGreaterThanOrEqual(0);
      expect(change.top).toBeGreaterThanOrEqual(0);
      expect(change.left + change.width).toBeLessThanOrEqual(1);
      expect(change.top + change.height).toBeLessThanOrEqual(1);
    }
    expect(changedArea(blank, pixels.fill(255))).toEqual({
      region: 9,
      left: 0,
      top: 0,
      width: 1,
      height: 1,
    });
  });
});
