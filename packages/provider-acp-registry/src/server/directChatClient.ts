import type { DirectChatApi } from "@t3tools/contracts";
import * as AcpClient from "effect-acp/client";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import {
  type ModelAccessHandler,
  createAgent,
  createChatCompletion,
  directChatError,
} from "./directChat.ts";
import type { DirectChatUsageHandler } from "./directChatUsage.ts";

/** Reuse the normal ACP turn lifecycle without a subprocess, port, or credential-bearing config file. */
export function directChatClient(input: {
  readonly models: readonly string[];
  readonly api: DirectChatApi;
  readonly key?: string;
  readonly onUsage?: DirectChatUsageHandler;
  readonly onAccess?: ModelAccessHandler;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}) {
  return (options: AcpClient.AcpClientOptions) =>
    Layer.effect(
      AcpClient.AcpClient,
      Effect.gen(function* () {
        const incoming = yield* Queue.unbounded<Uint8Array>();
        const outgoing = yield* Queue.unbounded<Uint8Array>();
        const encoder = new TextEncoder();
        const write = (value: object) => {
          Queue.offerUnsafe(
            incoming,
            encoder.encode(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n"),
          );
        };
        const agent = createAgent({
          models: input.models,
          ...(input.onAccess ? { onAccess: input.onAccess } : {}),
          complete: createChatCompletion({
            ...input.api,
            ...(input.key ? { key: input.key } : {}),
            ...(input.onUsage ? { onUsage: input.onUsage } : {}),
            ...(input.fetch ? { fetch: input.fetch } : {}),
          }),
          notify: (sessionId, text) =>
            write({
              method: "session/update",
              params: {
                sessionId,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text },
                },
              },
            }),
        });
        yield* Effect.addFinalizer(() => Effect.sync(agent.close));
        const decodeFrame = Schema.decodeUnknownOption(
          Schema.fromJsonString(
            Schema.Struct({
              method: Schema.String,
              id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
              params: Schema.optionalKey(Schema.Unknown),
            }),
          ),
        );
        yield* Stream.fromQueue(outgoing).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach((line) =>
            Effect.sync(() => {
              if (!line) return;
              const decoded = decodeFrame(line);
              if (Option.isNone(decoded)) return;
              const frame = decoded.value;
              // Do not block the reader on a prompt. Session cancellation arrives on the same transport.
              void agent.dispatch(frame).then(
                (result) => {
                  if (frame.id !== undefined) write({ id: frame.id, result });
                },
                (error) => {
                  if (frame.id !== undefined)
                    write({ id: frame.id, error: directChatError(error) });
                },
              );
            }),
          ),
          Effect.forkScoped,
        );
        const stdio = Stdio.make({
          args: Effect.succeed([]),
          stdin: Stream.fromQueue(incoming),
          stdout: () =>
            Sink.forEach((chunk: string | Uint8Array) =>
              Queue.offer(outgoing, typeof chunk === "string" ? encoder.encode(chunk) : chunk),
            ),
          stderr: () => Sink.drain,
        });
        return yield* AcpClient.make(stdio, options);
      }),
    );
}
