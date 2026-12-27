import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { estimateDelegatedQuota, estimateQuota } from "./delegatedQuota.ts";

const provider = {
  driver: ProviderDriverKind.make("opencode"),
  instanceId: ProviderInstanceId.make("free"),
};
const minute = 60_000;
const start = Date.UTC(2026, 10, 21);

function task(model: string, status: "completed" | "failed" | "pending", offset: number) {
  const time = DateTime.makeUnsafe(start + offset * minute);
  return {
    origin: "app_owned" as const,
    providerInstanceId: provider.instanceId,
    model,
    status,
    result: status === "failed" ? "Free usage limit reached." : null,
    updatedAt: time,
    completedAt: status === "pending" ? null : time,
  };
}

it("estimates capacity only across a completed cycle and remembers how soon a probe succeeded", () => {
  const model = "opencode/example";
  const history = [
    task(model, "failed", 0),
    task(model, "completed", 12),
    task(model, "completed", 13),
    task(model, "failed", 14),
  ];
  expect(estimateDelegatedQuota(history, provider, model, start + 15 * minute, false)).toEqual({
    cycles: 1,
    basis: "requests",
    inFlight: 0,
    requestsPerCycle: 2,
    remaining: 0,
    recoveryMs: 12 * minute,
    retryAt: start + 26 * minute,
  });
});

it("counts an in-flight probe across OpenCode models in its pool only", () => {
  const history = [task("opencode/first", "pending", 1)];
  expect(
    estimateDelegatedQuota(history, provider, "opencode/second", start + minute, true).inFlight,
  ).toBe(1);
  expect(
    estimateDelegatedQuota(history, provider, "opencode/second", start + minute, false).inFlight,
  ).toBe(0);
  expect(
    estimateDelegatedQuota(history, provider, "ovh/second", start + minute, true).inFlight,
  ).toBe(0);
});

it("keeps a recovered allowance unknown until a success, even after the probe timer", () => {
  const model = "opencode/example";
  const history = [
    task(model, "failed", 0),
    task(model, "completed", 10),
    task(model, "failed", 11),
  ];
  expect(
    estimateDelegatedQuota(history, provider, model, start + 25 * minute, false).remaining,
  ).toBeNull();
});

it("reserves active work and uses complete token samples when a large request consumes the cycle", () => {
  const samples = [
    { at: start, outcome: "limited" },
    { at: start + 10 * minute, outcome: "success", tokens: 100 },
    { at: start + 11 * minute, outcome: "success", tokens: 100 },
    { at: start + 12 * minute, outcome: "success", tokens: 100 },
    { at: start + 13 * minute, outcome: "limited" },
    { at: start + 23 * minute, outcome: "success", tokens: 280 },
  ] as const;
  const now = start + 24 * minute;
  expect(estimateQuota(samples, now)).toMatchObject({
    remaining: 0,
    cycles: 1,
    requestsPerCycle: 3,
    basis: "tokens",
  });
  expect(
    estimateQuota(
      [...samples.slice(0, -1), { at: now, outcome: "success" }, { at: now, outcome: "active" }],
      now,
    ),
  ).toMatchObject({ remaining: 1, inFlight: 1, basis: "requests" });
  expect(estimateQuota(samples, now + 8 * 86400000)).toMatchObject({ remaining: null, cycles: 0 });
});

it("treats a known reset as authoritative and ignores non-quota failures", () => {
  const now = start + minute;
  expect(
    estimateQuota([{ at: start, outcome: "limited", resetAt: start + 120 * minute }], now).retryAt,
  ).toBe(start + 120 * minute);
  for (const result of ["EOF", "403 Forbidden: subscription sharing", "model at capacity"]) {
    expect(
      estimateDelegatedQuota([{ ...task("m", "failed", 0), result }], provider, "m", now, false)
        .retryAt,
    ).toBeNull();
  }
});
