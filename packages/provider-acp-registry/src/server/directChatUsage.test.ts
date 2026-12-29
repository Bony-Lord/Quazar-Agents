import { describe, expect, it, vi } from "vite-plus/test";
import { ServerProviderUsageLimits } from "@t3tools/contracts";
import { activeUsageWindow, formatApiQuota } from "@t3tools/shared/usageLimits";
import * as Schema from "effect/Schema";
import { createChatCompletion, directChatError, probeDirectChatUsage } from "./directChat.ts";
import { directChatUsage, mergeDirectChatUsage, retryAfterTime } from "./directChatUsage.ts";

const now = Date.parse("2026-12-28T07:00:00Z");
const decode = Schema.decodeSync(ServerProviderUsageLimits);
const read = (headers: Record<string, string>, model = "alpha", at = now) =>
  directChatUsage(new Headers(headers), "custom", model, at);
const dollarHeaders = { "x-seen-limit-usd": "1.5", "x-seen-remaining-usd": "0.375" };
const sample = { model: "grok-chat-fast", messages: [{ role: "user" as const, content: "ping" }] };

describe("direct API quotas", () => {
  it("only accepts complete, finite, consistent pairs from trusted SAMP headers", () => {
    const report = directChatUsage(new Headers(dollarHeaders), "samp", undefined, now);
    expect(decode(report)).toEqual(report);
    expect(report.windows[0]?.modelIds).toBeUndefined();
    expect(report.windows[0]?.resetsAt).toBeUndefined();
    expect(formatApiQuota(report.windows[0]!, "en-US")).toEqual("$0.375 / $1.50");
    expect(read(dollarHeaders).windows).toEqual([]);
    for (const [limit, remaining] of [
      ["0", "0"],
      ["", "0"],
      ["4", ""],
      ["1", "-1"],
      ["1", "2"],
      ["nan", "0"],
      ["2", "1.2.3"],
      ["20", "1e0"],
      ["Infinity", "0"],
      ["2", "1, 0"],
    ]) {
      expect(
        directChatUsage(
          new Headers({ "x-seen-limit-usd": limit!, "x-seen-remaining-usd": remaining! }),
          "samp",
          undefined,
          now,
        ).windows,
      ).toEqual([]);
    }
    expect(read({ "x-ratelimit-limit-requests": "12" }).windows).toEqual([]);
    expect(
      read({ "x-ratelimit-limit-tokens": "12", "x-ratelimit-remaining-tokens": "3.2" }).windows,
    ).toEqual([]);
  });

  it("keeps a small, positive USD balance distinct from exhaustion", () => {
    const [window] = directChatUsage(
      new Headers({ "x-seen-limit-usd": "1000000000", "x-seen-remaining-usd": "0.000000001" }),
      "samp",
      undefined,
      now,
    ).windows;
    expect(window!.usedPercent).toBeLessThan(100);
    expect(formatApiQuota(window!, "en-US")).toContain("<$0.00000001");
  });

  it("keeps Groq requests per day separate from tokens per minute and reads fractional durations", () => {
    const report = directChatUsage(
      new Headers({
        "x-ratelimit-limit-requests": "14400",
        "x-ratelimit-remaining-requests": "14370",
        "x-ratelimit-reset-requests": "2m59.56s",
        "x-ratelimit-limit-tokens": "18000",
        "x-ratelimit-remaining-tokens": "17997",
        "x-ratelimit-reset-tokens": "7.66s",
      }),
      "groq",
      "demo",
      now,
    );
    expect(decode(report).windows).toMatchObject([
      {
        windowDurationMins: 1440,
        resetsAt: "2026-12-28T07:02:59.560Z",
        apiQuota: { unit: "requests", remaining: 14370 },
      },
      {
        windowDurationMins: 1,
        resetsAt: "2026-12-28T07:00:07.660Z",
        apiQuota: { unit: "tokens", remaining: 17997 },
      },
    ]);
  });

  it("supports simultaneous time buckets and separate input/output limits without exposing arbitrary headers", () => {
    const report = read({
      "anthropic-ratelimit-input-tokens-limit": "300",
      "anthropic-ratelimit-input-tokens-remaining": "200",
      "anthropic-ratelimit-input-tokens-reset": "2026-12-28T07:01:00Z",
      "anthropic-ratelimit-output-tokens-limit": "150",
      "anthropic-ratelimit-output-tokens-remaining": "90",
      "x-ratelimit-limit-requests-minute": "60",
      "x-ratelimit-remaining-requests-minute": "21",
      "x-ratelimit-limit-requests-day": "8000",
      "x-ratelimit-remaining-requests-day": "123",
      "x-ratelimit-remaining-private": "super-private",
    });
    expect(report.windows).toHaveLength(4);
    expect(new Set(report.windows.map((w) => w.id)).size).toBe(4);
    expect(report.windows.map((w) => w.apiQuota?.unit)).toEqual([
      "requests",
      "requests",
      "inputTokens",
      "outputTokens",
    ]);
    expect(report.windows[2]?.resetsAt).toBe("2026-12-28T07:01:00.000Z");
    expect(JSON.stringify(report)).not.toContain("private");
  });

  it("accepts only matching structured rate limit policies and keeps policy names private", () => {
    const headers = {
      ratelimit: '"api";r=47;t=27',
      "ratelimit-policy": '"fixed window";"api";q=500;w=300',
    };
    expect(read(headers).windows).toMatchObject([
      {
        apiQuota: { limit: 500, remaining: 47, unit: "requests" },
        windowDurationMins: 5,
        resetsAt: "2026-12-28T07:00:27.000Z",
      },
    ]);
    expect(read({ ...headers, ratelimit: '"other";r=47;t=27' }).windows).toEqual([]);
  });

  it("normalizes timestamps and Retry-After, rejects malformed or implausible resets", () => {
    const reset = (value: string) =>
      read({ "x-ratelimit-limit": "60", "x-ratelimit-remaining": "4", "x-ratelimit-reset": value })
        .windows[0]?.resetsAt;
    const timestamp = "2026-12-28T07:01:00.000Z";
    for (const value of [
      "60",
      "1m",
      "59s1000ms",
      String((now + 60_000) / 1000),
      String(now + 60_000),
      timestamp,
    ])
      expect(reset(value)).toBe(timestamp);
    expect(retryAfterTime("Mon, 28 Dec 2026 07:01:00 GMT", now)).toBe(timestamp);
    for (const invalid of ["60s text", "bogus", "0", "-1", "1.5e9", "45d", "9999999999999999"])
      expect(reset(invalid)).toBeUndefined();
  });

  it("merges per model, rejects an older reading, keeps the original observation time and removes expired data", () => {
    const meter = (remaining: string, model: string, time: number) =>
      read({ "x-ratelimit-limit": "20", "x-ratelimit-remaining": remaining }, model, time);
    const fresh = meter("4", "alpha", now);
    const first = mergeDirectChatUsage(fresh, meter("8", "alpha", now - 1000));
    expect(first).toEqual(fresh);
    const second = mergeDirectChatUsage(first, meter("10", "beta", now + 500000));
    expect(second.windows).toHaveLength(2);
    expect(second.windows[0]?.observedAt).toBe(fresh.checkedAt);
    expect(activeUsageWindow(second.windows[0]!, now + 600000)).toBe(false);
    expect(mergeDirectChatUsage(second, meter("3", "beta", now + 610000)).windows).toHaveLength(1);
  });

  it("queries only allowlisted read-only budget endpoints, never personal servers or an overridden URL", async () => {
    const signal = new AbortController().signal;
    const fetch = vi.fn(async () =>
      Response.json({
        data: {
          limit: 10,
          limit_remaining: 3.75,
          limit_reset: "monthly",
          usage: 170,
          balance: 5000,
          label: "private-label",
        },
      }),
    );
    for (const api of [
      { service: "custom" },
      { service: "loopback" },
      { service: "kilo" },
      { service: "openrouter-free" },
      { service: "samp", baseUrl: "https://another.invalid/v1" },
    ] as const)
      expect(await probeDirectChatUsage(api, "test-secret", signal, fetch)).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    const report = await probeDirectChatUsage(
      { service: "openrouter" },
      "test-secret",
      signal,
      fetch,
    );
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "https://openrouter.ai/api/v1/key",
      expect.objectContaining({ method: "GET", redirect: "error", credentials: "omit" }),
    );
    expect(report?.windows).toMatchObject([
      {
        label: "Monthly key budget",
        usedPercent: 62.5,
        apiQuota: { unit: "usd", limit: 10, remaining: 3.75 },
      },
    ]);
    expect(JSON.stringify(report)).not.toMatch(/test-secret|private-label|balance|5000/);
  });

  it("treats a 429 with exhausted SAMP USD as account-wide and respects Retry-After", async () => {
    const reports: ServerProviderUsageLimits[] = [];
    const complete = createChatCompletion({
      service: "samp",
      key: "test",
      fetch: async () =>
        Response.json(
          { error: {} },
          {
            status: 429,
            headers: {
              ...dollarHeaders,
              "x-seen-remaining-usd": "0",
              "retry-after": "61",
              "x-ratelimit-limit-requests": "60",
              "x-ratelimit-remaining-requests": "0",
            },
          },
        ),
      onUsage: (report) => {
        reports.push(report);
      },
    });
    const failure = await complete(sample).catch(directChatError);
    const report = reports[0]!;
    expect(failure).toMatchObject({ code: -32428, data: { resetAt: report.windows[0]?.resetsAt } });
    expect(report.windows[0]?.modelIds).toBeUndefined();
    expect(Date.parse(report.windows[0]!.resetsAt!) - Date.parse(report.checkedAt)).toBe(61000);
  });

  it("does not publish an invalid login response or turn observer failure into a second request", async () => {
    const onUsage = vi.fn(() => {
      throw Error("broken UI");
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "subscription_required" } },
          { status: 403, headers: dollarHeaders },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content: "good" } }] }, { headers: dollarHeaders }),
      );
    const complete = createChatCompletion({ service: "samp", key: "test", fetch, onUsage });
    await expect(complete(sample)).rejects.toMatchObject({ code: -32403 });
    expect(onUsage).not.toHaveBeenCalled();
    expect(await complete(sample)).toBe("good");
    expect(onUsage).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
