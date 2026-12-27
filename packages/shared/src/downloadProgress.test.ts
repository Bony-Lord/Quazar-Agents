import { expect, it } from "vite-plus/test";
import { downloadPercent } from "./downloadProgress.ts";

it("reports tenths from bytes and reserves 100% for completion", () => {
  expect(downloadPercent(0, 100)).toBe(0);
  expect(downloadPercent(123, 1000, 12)).toBe(12.3);
  expect(downloadPercent(28_750_000, 100_000_000)).toBe(28.8);
  expect(downloadPercent(99_999, 100_000)).toBe(99.9);
  expect(downloadPercent(100, 100)).toBe(100);
  expect(downloadPercent(110, 100)).toBe(100);
  expect(downloadPercent(undefined, undefined, 51.62)).toBe(51.6);
});

it("keeps indeterminate progress distinct from a measured zero", () => {
  expect(downloadPercent(undefined, 100)).toBeNull();
  expect(downloadPercent(40, 0)).toBeNull();
  expect(downloadPercent(0, 0, 0)).toBeNull();
  expect(downloadPercent(-1, 100)).toBeNull();
  expect(downloadPercent(Number.NaN, 100)).toBeNull();
  expect(downloadPercent(1, Infinity)).toBeNull();
});
