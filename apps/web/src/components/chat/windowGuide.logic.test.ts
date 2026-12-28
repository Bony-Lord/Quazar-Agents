import { describe, expect, it, vi } from "vite-plus/test";
import { changedArea, observeWindow } from "./windowGuide.logic";

const blank = new Uint8ClampedArray(80 * 48 * 4);
function block(pixels: Uint8ClampedArray, x: number, y: number, w: number, h: number) {
  for (let row = y; row < y + h; row++) {
    for (let col = x; col < x + w; col++) pixels[(row * 80 + col) * 4 + 1] = 192;
  }
}

describe("window change localization", () => {
  it("publishes the final region of a quick burst without waiting for another video frame and discards it on stop", () => {
    vi.useFakeTimers();
    try {
      let callback: (() => void) | undefined;
      const pixels = blank.slice();
      const canvas = {
        getContext: () => ({ drawImage: () => {}, getImageData: () => ({ data: pixels.slice() }) }),
      };
      const video = {
        videoWidth: 480,
        videoHeight: 270,
        ownerDocument: { createElement: () => canvas, defaultView: globalThis },
        requestVideoFrameCallback: (next: () => void) => {
          callback = next;
          return 1;
        },
        cancelVideoFrameCallback: () => {
          callback = undefined;
        },
      } as unknown as HTMLVideoElement;
      const seen: number[] = [];
      const fail = vi.fn();
      const onSceneChange = vi.fn();
      const stop = observeWindow(video, (change) => seen.push(change.region), fail, onSceneChange);
      const change = (x: number, y: number) => {
        vi.advanceTimersByTime(75);
        block(pixels, x, y, 6, 6);
        callback!();
      };
      change(3, 3);
      change(36, 21);
      change(69, 39);
      expect(seen).toEqual([0]);
      vi.advanceTimersByTime(100);
      expect(seen).toEqual([0, 8]);
      expect(onSceneChange).not.toHaveBeenCalled();
      block(pixels, 10, 4, 18, 19);
      change(66, 2);
      expect(onSceneChange).toHaveBeenCalledOnce();
      stop();
      vi.advanceTimersByTime(500);
      expect(seen).toEqual([0, 8]);
      expect(fail).not.toHaveBeenCalled();
      expect(callback).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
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
