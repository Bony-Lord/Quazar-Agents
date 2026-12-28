import { expect, it, vi } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { DesktopSetupRequest, WINDOW_HINT_MODEL } from "@t3tools/contracts";
import { localWindowHints } from "./localModels.ts";

const isSetupRequest = Schema.is(DesktopSetupRequest);
const frame = {
  action: "windowHint",
  locale: "en",
  jpeg: "/9j/AAAA",
  requestId: "test-1",
} as const;
const metadata = { details: { format: "gguf" }, capabilities: ["completion", "vision"] };
const reply = { done: true, message: { content: "  Example.\n Try again.  " } };

it("checks local vision capability before sending each frame and returns only a plain hint", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(Response.json(reply))
    .mockResolvedValueOnce(Response.json({ ...metadata, remote_model: "other" }));
  const run = localWindowHints(request);
  const permission = new AbortController().signal;
  expect(await run(frame, permission)).toEqual({
    hint: "Example. Try again.",
    elapsedMs: expect.any(Number),
  });
  expect(await run(frame, permission)).toEqual({ error: "unavailable" });
  expect(request.mock.calls.map(([url]) => url)).toEqual(
    ["show", "chat", "show"].map((path) => "http://127.0.0.1:11434/api/" + path),
  );
  for (const [, init] of request.mock.calls) expect(init?.redirect).toBe("error");
  expect(JSON.parse(String(request.mock.calls[0]![1]?.body))).toEqual({ model: WINDOW_HINT_MODEL });
  const body = JSON.parse(String(request.mock.calls[1]![1]?.body));
  expect(body).toMatchObject({ model: WINDOW_HINT_MODEL, stream: false, think: false });
  expect(body.messages[1].images).toEqual([frame.jpeg]);
});

it("denies missing permission, malformed images and excessive frame sizes without calling Ollama", async () => {
  const send = vi.fn<typeof fetch>();
  const run = localWindowHints(send);
  const permit = new AbortController();
  expect(await run(frame, undefined)).toEqual({ error: "denied" });
  expect(await run({ ...frame, jpeg: "https://example.test/x" }, permit.signal)).toEqual({
    error: "denied",
  });
  permit.abort();
  expect(await run(frame, permit.signal)).toEqual({ error: "denied" });
  expect(send).not.toHaveBeenCalled();
  expect(isSetupRequest(frame)).toBe(true);
  expect(isSetupRequest({ ...frame, jpeg: "A".repeat(1_000_001) })).toBe(false);
});

it.each([
  { remote_host: "cloud" },
  { remote_model: "shadow" },
  { capabilities: ["completion"] },
  { details: { format: "remote" } },
])("never forwards images to aliases or non-vision models (%o)", async (info) => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ...metadata, ...info }));
  expect(await localWindowHints(send)(frame, new AbortController().signal)).toEqual({
    error: "unavailable",
  });
  expect(send).toHaveBeenCalledOnce();
  expect(String(send.mock.calls[0]![1]?.body)).not.toContain(frame.jpeg);
});

it.each(["pause", "close"] as const)(
  "cancels the in-flight request on %s and discards late answers",
  async (reason) => {
    const response = Promise.withResolvers<Response>();
    const entered = Promise.withResolvers<void>();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(metadata))
      .mockImplementationOnce(() => {
        entered.resolve();
        return response.promise;
      });
    const permission = new AbortController();
    const run = localWindowHints(send);
    const pending = run(frame, permission.signal);
    await entered.promise;
    const signal = send.mock.calls[1]![1]?.signal;
    expect(await run({ ...frame, requestId: "other" }, permission.signal)).toEqual({
      error: "busy",
    });
    await run({ action: "cancelWindowHint", requestId: "other" }, permission.signal);
    expect(signal?.aborted).toBe(false);
    if (reason === "pause") permission.abort();
    else await run({ action: "cancelWindowHint", requestId: frame.requestId }, undefined);
    expect(signal?.aborted).toBe(true);
    // Resuming should not wait for a cancelled transport to settle.
    send.mockResolvedValueOnce(Response.json(metadata)).mockResolvedValueOnce(Response.json(reply));
    expect(await run({ ...frame, requestId: "fresh" }, new AbortController().signal)).toMatchObject(
      {
        hint: "Example. Try again.",
      },
    );
    response.resolve(Response.json(reply));
    expect(await pending).toEqual({ error: "cancelled" });
  },
);

it("rechecks permission between capability detection and the frame upload", async () => {
  const permission = new AbortController();
  const send = vi.fn<typeof fetch>().mockImplementation(async () => {
    permission.abort();
    return Response.json(metadata);
  });
  expect(await localWindowHints(send)(frame, permission.signal)).toEqual({ error: "cancelled" });
  expect(send).toHaveBeenCalledOnce();
});

it("rejects an empty or unfinished reply even when Ollama reports HTTP success", async () => {
  for (const data of [
    { done: true, message: { content: "  " } },
    { ...reply, done: false },
    { ...reply, done_reason: "length" },
  ]) {
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(Response.json(data));
    expect(await localWindowHints(send)(frame, new AbortController().signal)).toEqual({
      error: "failed",
    });
  }
});
