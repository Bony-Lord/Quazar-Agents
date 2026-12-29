import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as KeepAwake from "./KeepAwake.ts";

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

describe("KeepAwake.holdInDesktopOrProcess", () => {
  it.effect("prefers the server-owned inhibitor until interrupted", () =>
    Effect.gen(function* () {
      const transitions = yield* Queue.unbounded<boolean>();
      const hold = KeepAwake.holdInDesktopOrProcess(
        "win32",
        () => Effect.die("unexpected desktop request"),
        Effect.acquireRelease(Queue.offer(transitions, true), () =>
          Queue.offer(transitions, false),
        ).pipe(Effect.andThen(Effect.never), Effect.scoped),
      );
      const fiber = yield* Effect.forkScoped(hold);
      expect(yield* Queue.take(transitions)).toBe(true);
      expect(yield* Queue.size(transitions)).toBe(0);
      yield* Fiber.interrupt(fiber);
      expect(yield* Queue.take(transitions)).toBe(false);
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );

  it.effect("uses desktop as a fallback if the server inhibitor fails on Windows", () =>
    Effect.gen(function* () {
      let commands = 0;
      const fallback = Effect.sync(() => {
        commands++;
      });
      yield* KeepAwake.holdInDesktopOrProcess("win32", undefined, fallback);
      yield* KeepAwake.holdInDesktopOrProcess(
        "linux",
        () => Effect.die("not a Windows desktop"),
        fallback,
      );
      const transitions = yield* Queue.unbounded<boolean>();
      const hold = KeepAwake.holdInDesktopOrProcess(
        "win32",
        (enabled) => Queue.offer(transitions, enabled).pipe(Effect.asVoid),
        Effect.fail("inhibitor failed"),
      );
      const fiber = yield* Effect.forkScoped(hold);
      expect(yield* Queue.take(transitions)).toBe(true);
      yield* Fiber.interrupt(fiber);
      expect(yield* Queue.take(transitions)).toBe(false);
      expect(
        yield* Effect.flip(
          KeepAwake.holdInDesktopOrProcess(
            "win32",
            () => Effect.fail("desktop failed"),
            Effect.fail("process failed"),
          ),
        ),
      ).toBe("process failed");
      expect(commands).toBe(2);
    }),
  );
});
