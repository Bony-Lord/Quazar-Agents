import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { directChatClient } from "./directChatClient.ts";
import { compactMessages } from "./directChat.ts";

it.effect(
  "uses MT's session runtime, selects a free model, and sends no host credentials or tool metadata",
  () =>
    Effect.gen(function* () {
      const body: string[] = [];
      const layer = AcpSessionRuntime.layer({
        cwd: ".",
        clientInfo: { name: "mt-test", version: "1" },
        spawn: { command: "mt-must-not-run-this-executable", args: [] },
        inProcessClient: directChatClient({
          models: ["kilo-auto/free", "x/y:free"],
          api: { service: "kilo" },
          fetch: async (url, init) => {
            expect(url).toBe("https://ai-gateway.kilo.ai/api/v1/chat/completions");
            expect(init.headers).toEqual({ "Content-Type": "application/json" });
            body.push(String(init.body));
            return Response.json({ choices: [{ message: { content: "reply" } }] });
          },
        }),
      });
      yield* Effect.gen(function* () {
        const runtime = yield* AcpSessionRuntime.AcpSessionRuntime;
        yield* runtime.start();
        yield* runtime.setSessionModel("x/y:free");
        const result = yield* runtime.prompt({ prompt: [{ type: "text", text: "hello" }] });
        expect(result.stopReason).toBe("end_turn");
      }).pipe(Effect.provide(layer));
      expect(body.map((s) => JSON.parse(s))).toEqual([
        { model: "x/y:free", messages: [{ role: "user", content: "hello" }], stream: false },
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
);

it("retains complete pairs within budget and does not send local history with a full portable copy", () => {
  const prior = [
    { role: "user", content: "one" },
    { role: "assistant", content: "two" },
    { role: "user", content: "3" },
    { role: "assistant", content: "4" },
  ] as const;
  expect(compactMessages(prior, "hello", 7)).toEqual([
    ...prior.slice(2),
    { role: "user", content: "hello" },
  ]);
  expect(compactMessages(prior, "Context handoff (full_thread_summary): body")).toHaveLength(1);
  expect(compactMessages(prior, "untruncated", 1)).toEqual([
    { role: "user", content: "untruncated" },
  ]);
});
