import { expect, it } from "vite-plus/test";
import { skyFrame, skyMap } from "./nebulaJourney.logic";
import { makeSkyRenderer } from "./nebulaRenderer";

it("draws distinct skies, retraces scroll positions and releases the WebGL buffers", async () => {
  const canvas = document.createElement("canvas");
  // The headless test runner can expose only a software WebGL context.
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false });
  if (!gl) {
    expect(gl).toBeNull();
    return;
  }
  const controller = new AbortController();
  try {
    const draw = await makeSkyRenderer(canvas, controller.signal);
    expect(draw).toBeTypeOf("function");
    function sample(preset: "orbit" | "tide" | "copper" | "veil", distance: number) {
      draw!(240, 216, 0, 0, 0, false, 0, skyFrame(skyMap("fixture", preset), 240, 216, distance));
      const data = new Uint8Array(4 * canvas.width * canvas.height);
      gl!.readPixels(0, 0, canvas.width, canvas.height, gl!.RGBA, gl!.UNSIGNED_BYTE, data);
      expect(gl!.getError()).toBe(gl!.NO_ERROR);
      let brightness = 0;
      for (let i = 0; i < data.length; i += 4) brightness += data[i]! + data[i + 1]! + data[i + 2]!;
      return brightness;
    }
    const start = sample("orbit", 0);
    expect(start).toBeGreaterThan(canvas.width * canvas.height);
    const skies = new Set([
      start,
      sample("tide", 0),
      sample("copper", 0),
      sample("veil", 0),
      sample("orbit", 1200),
    ]);
    expect(skies.size).toBe(5);
    expect(sample("orbit", 0)).toBe(start);
  } finally {
    controller.abort();
  }
  expect(canvas.width).toBe(1);
  expect(canvas.height).toBe(1);
});
