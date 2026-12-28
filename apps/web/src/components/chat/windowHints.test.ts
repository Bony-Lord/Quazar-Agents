import type { DesktopSetupResult, WindowHintRequest } from "@t3tools/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { startWindowHints, type HintStatus } from "./windowHints";

function start() {
  vi.useFakeTimers();
  let resolve!: (value: DesktopSetupResult) => void;
  const promise = new Promise<DesktopSetupResult>((finish) => {
    resolve = finish;
  });
  const reply = { promise, resolve };
  const request = vi.fn((input: WindowHintRequest) =>
    input.action === "windowHint" ? reply.promise : Promise.resolve({}),
  );
  const capture = vi.fn(() => "jpeg");
  const change = vi.fn<(status: HintStatus) => void>();
  const controller = startWindowHints({ owner: globalThis, ru: true, capture, request, change });
  return { reply, request, capture, change, ...controller };
}
afterEach(() => {
  vi.useRealTimers();
});

it("samples only the stable view, never queues video, and ignores a cancelled response", async () => {
  const { request, capture, change, changed, dispose, reply } = start();
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(150);
    changed();
  }
  expect(capture).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(550);
  expect(capture).toHaveBeenCalledOnce();
  const first = request.mock.calls[0]![0];
  expect(first).toMatchObject({ action: "windowHint", jpeg: "jpeg", locale: "ru" });
  changed();
  expect(request.mock.calls[1]![0]).toEqual({
    action: "cancelWindowHint",
    requestId: first.requestId,
  });
  reply.resolve({ hint: "stale" });
  await vi.advanceTimersByTimeAsync(3800);
  expect(change).toHaveBeenLastCalledWith("waiting");
  expect(capture).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce({ hint: "new", elapsedMs: 255 });
  await vi.advanceTimersByTimeAsync(200);
  expect(change).toHaveBeenLastCalledWith({ text: "new", elapsedMs: 255 });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(capture).toHaveBeenCalledTimes(2);
  dispose();
});

it("stops after an unavailable model until a user opts in again", async () => {
  const { request, change, changed, reply, dispose } = start();
  reply.resolve({ error: "unavailable" });
  await vi.advanceTimersByTimeAsync(550);
  expect(change).toHaveBeenLastCalledWith("unavailable");
  changed();
  await vi.advanceTimersByTimeAsync(8000);
  expect(request).toHaveBeenCalledOnce();
  dispose();
});

it("releases delayed work before its first frame and on late IPC completion", async () => {
  const first = start();
  first.dispose();
  await vi.advanceTimersByTimeAsync(5000);
  expect(first.capture).not.toHaveBeenCalled();
  const next = start();
  await vi.advanceTimersByTimeAsync(600);
  next.dispose();
  next.change.mockClear();
  next.reply.resolve({ hint: "late" });
  await vi.advanceTimersByTimeAsync(6000);
  expect(next.change).not.toHaveBeenCalled();
  expect(next.request.mock.calls.map(([r]) => r.action)).toEqual([
    "windowHint",
    "cancelWindowHint",
  ]);
});
