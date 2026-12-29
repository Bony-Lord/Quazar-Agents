import { MAX_WORK_GOALS } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { historyExcerpt, historyFileLimit } from "./ProfileHistory.logic";

const user = (text: string) => ({ role: "user", streaming: false, text }) as const;
const assistant = (text: string) => ({ role: "assistant", streaming: false, text }) as const;

it("takes the latest complete exchanges in reading order without service or background messages", () => {
  const result = historyExcerpt(
    [
      user("Earlier"),
      user("Question"),
      { ...user("Internal instructions"), role: "system" },
      { ...assistant("Script"), workflowScript: true },
      { ...assistant("Partial"), streaming: true },
      assistant("Answer"),
    ],
    { items: [], next: "Verify" },
    2,
    false,
  );
  expect(result).toEqual({
    text: "Next step · Verify\n\nUser\nQuestion\n\nAssistant\nAnswer",
    count: 2,
    skipped: 0,
    limited: true,
  });
});

it("omits a whole sensitive entry, including credential URLs, plus unsafe goal context", () => {
  const result = historyExcerpt(
    [
      user('<mt_work_profile name="economy">private instructions</mt_work_profile>\n\nStart'),
      user("Use https://someone:password@example.invalid/"),
      user("Authorization: Bearer sample_value"),
      user("TOKEN=1234"),
      assistant("<qagents_work_profile>personal</qagents_work_profile>"),
      assistant("Done"),
    ],
    { items: [], next: "api_key = x" },
    12,
    true,
  );
  expect(result).toEqual({
    text: "Пользователь\nStart\n\nАссистент\nDone",
    count: 2,
    skipped: 5,
    limited: false,
  });
});

it("bounds UTF-8 bytes without cutting a multibyte response or taking older entries out of order", () => {
  const newest = "Ж".repeat(80_000);
  const result = historyExcerpt(
    [user("Skip"), user(newest), assistant(newest)],
    undefined,
    Infinity,
    true,
  );
  expect(result.text).toBe("Ассистент\n" + newest);
  expect(result.limited).toBe(true);
  expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(historyFileLimit);
});

it("omits a URL with user information in any scheme and keeps public paths and query strings", () => {
  const safe = "https://example.invalid/@public?q=test@example.invalid";
  const result = historyExcerpt(
    [
      user("See https://example-token-value@example.invalid/path"),
      assistant("postgres://app:db-password@db.example.invalid/prod"),
      user(safe),
    ],
    { items: [], next: "ssh://example-user@host.invalid" },
    10,
    false,
  );
  expect(result).toEqual({ text: "User\n" + safe, count: 1, skipped: 3, limited: false });
});

it("counts the largest valid multibyte goal header in the UTF-8 budget", () => {
  const goals = {
    items: Array.from({ length: MAX_WORK_GOALS }, (_, index) => ({
      id: String(index),
      state: "working" as const,
      title: "漢".repeat(280),
      origin: "user" as const,
      progress: null,
    })),
    next: "漢".repeat(360),
  };
  const result = historyExcerpt([user("Ж".repeat(90_000)), assistant("OK")], goals, 10, true);
  expect(result.text).toContain(goals.next);
  expect(result.text).toMatch(/Ассистент\nOK$/);
  expect(result.count).toBe(1);
  expect(result.limited).toBe(true);
  expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(historyFileLimit);
});

it("skips oversized goals and next steps without cutting the rest of the excerpt", () => {
  const title = "Я".repeat(historyFileLimit / 2);
  const result = historyExcerpt(
    [user("ok")],
    {
      items: [
        { id: "1", state: "working", title, origin: "user", progress: null },
        { id: "2", state: "done", title: "Check", origin: "user", progress: null },
      ],
      next: title,
    },
    10,
    false,
  );
  expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(historyFileLimit);
  expect(result).toEqual({
    text: "- [done] Check\n\nUser\nok",
    count: 1,
    skipped: 2,
    limited: true,
  });
});
