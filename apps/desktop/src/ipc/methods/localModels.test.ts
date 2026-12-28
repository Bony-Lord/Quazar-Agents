import { expect, it, vi } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { DesktopSetupRequest } from "@t3tools/contracts";
import { localModels } from "./localModels.ts";

const isSetupRequest = Schema.is(DesktopSetupRequest);
const model = "gemma3:1b";
const pull = { action: "pull", model, russian: false } as const;
const list = () =>
  Response.json({
    models: [{ name: model }, { name: "private" }, { name: "qwen3:8b", remote_host: "remote" }],
  });

it("limits the installer to explicitly supported actions and model IDs", () => {
  expect(isSetupRequest(pull)).toBe(true);
  for (const unsafe of [
    { ...pull, model: "../x" },
    { ...pull, model: "other:latest" },
    { action: "run" },
    { action: "switchGitHub", login: "--help", russian: false },
  ])
    expect(isSetupRequest(unsafe)).toBe(false);
});
it("streams a download, confirms the exact local model and refuses redirects", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response('{"status":"pulling","completed":42,"total":100}\n{"status":"success"}'),
    )
    .mockResolvedValueOnce(list());
  const run = localModels(send);
  expect(await run(pull)).toEqual({ models: [model] });
  expect(send).toHaveBeenNthCalledWith(
    1,
    "http://127.0.0.1:11434/api/pull",
    expect.objectContaining({ redirect: "error", body: JSON.stringify({ model, stream: true }) }),
  );
  expect(send).toHaveBeenNthCalledWith(
    2,
    "http://127.0.0.1:11434/api/tags",
    expect.objectContaining({ redirect: "error" }),
  );
  expect(await run({ action: "pullStatus" })).toEqual({});
});
it.each(['{"status":"pulling"}', '{"error":"private data"}', "bad json"])(
  "rejects incomplete or failed pulls (%s)",
  async (body) => {
    const run = localModels(async () => new Response(body));
    expect(await run(pull)).toEqual({ error: "failed" });
  },
);
it("reports progress, prevents duplicate downloads and aborts the active operation", async () => {
  const send = vi.fn<typeof fetch>(
    async (_url, init) =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(
              new TextEncoder().encode('{"status":"pulling","completed":432,"total":1000}\n'),
            );
            init?.signal?.addEventListener("abort", () => c.error(Error("cancelled")));
          },
        }),
      ),
  );
  const run = localModels(send);
  const pending = run(pull);
  await vi.waitFor(async () =>
    expect(await run({ action: "pullStatus" })).toEqual({ pulling: model, progress: 43.2 }),
  );
  expect(await run(pull)).toEqual({ error: "busy" });
  await run({ action: "cancelPull" });
  expect(await pending).toEqual({ error: "cancelled" });
  expect(send).toHaveBeenCalledOnce();
});
it("rounds current layer progress and waits for verification after a completed layer", async () => {
  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  const line = (completed: number) =>
    writer.write(
      new TextEncoder().encode(JSON.stringify({ status: "pulling", total: 400, completed }) + "\n"),
    );
  const run = localModels(async () => new Response(readable));
  const pending = run(pull);
  await line(115);
  await vi.waitFor(async () =>
    expect(await run({ action: "pullStatus" })).toEqual({ pulling: model, progress: 28.8 }),
  );
  await line(400);
  await vi.waitFor(async () =>
    expect(await run({ action: "pullStatus" })).toEqual({ pulling: model }),
  );
  await writer.close();
  expect(await pending).toEqual({ error: "failed" });
});

it("honors cancellation while confirming that Ollama installed the model", async () => {
  const verified = Promise.withResolvers<Response>();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('{"status":"success"}'))
    .mockReturnValueOnce(verified.promise);
  const run = localModels(send);
  const pending = run(pull);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  await run({ action: "cancelPull" });
  verified.resolve(list());
  expect(await pending).toEqual({ error: "cancelled" });
});

it("only runs a fixed local smoke test on installed models and returns no generated text", async () => {
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(list())
    .mockResolvedValueOnce(Response.json({ done: true, response: " OK " }))
    .mockResolvedValueOnce(list());
  const run = localModels(send);
  expect(await run({ ...pull, action: "testModel" })).toEqual({
    matched: true,
    elapsedMs: expect.any(Number),
  });
  expect(await run({ ...pull, action: "testModel", model: "qwen3:8b" })).toEqual({
    error: "unavailable",
  });
  expect(send).toHaveBeenCalledTimes(3);
});
