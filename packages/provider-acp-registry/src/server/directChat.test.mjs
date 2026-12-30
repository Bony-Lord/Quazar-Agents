import { it as test } from "vite-plus/test";
import * as NodeAssert from "node:assert/strict";
import {
  createGigaChat,
  checkModelReplies,
  probeChatModels,
  createAgent,
  createChatCompletion,
  directChatError,
} from "./directChat.ts";

const key = "test-key-not-a-secret";
const oauth = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth";
const chat = "https://api.giga.chat/v1/chat/completions";
const turn = { model: "GigaChat", messages: [{ role: "user", content: "hello" }] };
const success = () =>
  Response.json({ choices: [{ message: { content: "reply" }, finish_reason: "stop" }] });

test("SAMP sends the chosen model directly and explains subscription_required without forwarding server text", async () => {
  const calls = [];
  const complete = createChatCompletion({
    service: "samp",
    key,
    fetch: async (url, options) => {
      NodeAssert.equal(url, "https://api.samp.team/v1/chat/completions");
      NodeAssert.equal(options.headers.Authorization, "Bearer " + key);
      NodeAssert.equal(options.redirect, "error");
      calls.push(JSON.parse(options.body).model);
      return calls.length === 1
        ? success()
        : Response.json(
            { error: { code: "subscription_required", message: key } },
            { status: 403 },
          );
    },
  });
  NodeAssert.equal(await complete({ ...turn, model: "qwen4-35b-a3b" }), "reply");
  await NodeAssert.rejects(
    complete({ ...turn, model: "qwen3-max" }),
    (error) =>
      error.code === -32403 && error.message.includes("подписка") && !error.message.includes(key),
  );
  NodeAssert.deepEqual(calls, ["qwen4-35b-a3b", "qwen3-max"]);
  await NodeAssert.rejects(
    createChatCompletion({
      service: "samp",
      key,
      baseUrl: "https://another.invalid/v1",
      fetch: async () => NodeAssert.fail(),
    })({ ...turn, model: "qwen3-max" }),
    /адрес/u,
  );
});

test("discovers compatible catalogs, checks each model without generation and distinguishes missing endpoints", async () => {
  const calls = [];
  const result = await probeChatModels(
    { service: "custom", baseUrl: "https://team.example/v1/chat/completions" },
    key,
    new AbortController().signal,
    async (url, init) => {
      NodeAssert.equal(init.method, "GET");
      NodeAssert.equal(init.headers.Authorization, "Bearer " + key);
      NodeAssert.equal(init.redirect, "error");
      NodeAssert.equal(init.body, undefined);
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === "/v1/models") return new Response(null, { status: 404 });
      if (path === "/v1/model")
        return Response.json({
          models: [
            "one",
            { model: "vendor/two" },
            { name: "three" },
            { id: "four", available: false },
            { id: "five" },
            "one",
            "../bad",
            "embed-text",
            {},
          ],
        });
      if (path.endsWith("one")) return Response.json({ id: "one" });
      if (path.endsWith("two"))
        return Response.json({ error: { code: "model_not_allowed" } }, { status: 403 });
      if (path.endsWith("three")) return new Response(null, { status: 404 });
      return Response.json({ id: "five", available: true });
    },
  );
  NodeAssert.deepEqual(
    [...result],
    [
      ["one", "reachable"],
      ["vendor/two", "denied"],
      ["three", "unknown"],
      ["four", "denied"],
      ["five", "available"],
    ],
  );
  NodeAssert.ok(calls.includes("/v1/model/vendor%2Ftwo"));
  NodeAssert.equal(calls.length, 6);
});
test("manual and loopback probes use no ambient credentials and respect throttling", async () => {
  let count = 0;
  const ids = Array.from({ length: 15 }, (_, i) => "local-" + i);
  const statuses = await probeChatModels(
    { service: "loopback", baseUrl: "http://localhost:9000/v1" },
    key,
    new AbortController().signal,
    async (url, init) => {
      count++;
      NodeAssert.equal(init.headers.Authorization, undefined);
      NodeAssert.match(url, /localhost:9000/);
      return new Response(null, { status: 429 });
    },
    ids,
  );
  NodeAssert.equal(count, 4);
  NodeAssert.equal(statuses.size, 15);
  NodeAssert.ok([...statuses.values()].every((s) => s === "unknown"));
});
test("clears unverified free offers when a valid catalog no longer lists zero prices", async () => {
  for (const [service, id] of [
    ["kilo", "test:free"],
    ["zen", "big-pickle"],
    ["openrouter-free", "test:free"],
  ]) {
    const calls = [];
    const result = await probeChatModels(
      { service },
      service === "openrouter-free" ? key : undefined,
      new AbortController().signal,
      async (url, init) => {
        calls.push([url, init.method]);
        return Response.json({
          data: [{ id, isFree: false, pricing: { prompt: 0, completion: 1 }, available: true }],
        });
      },
    );
    NodeAssert.equal(result.size, 0);
    NodeAssert.equal(calls.length, 1);
    NodeAssert.equal(calls[0][1], "GET");
  }
  const manual = await probeChatModels(
    { service: "kilo", catalog: "manual" },
    undefined,
    new AbortController().signal,
    async () =>
      Response.json({
        data: ["selected:free", "extra:free"].map((id) => ({
          id,
          available: true,
          isFree: true,
          pricing: { prompt: 0, completion: 0 },
        })),
      }),
    ["selected:free"],
  );
  NodeAssert.deepEqual([...manual], [["selected:free", "available"]]);
});

test("does not override fixed credentials endpoints or silently accept empty/error catalogs", async () => {
  await NodeAssert.rejects(
    probeChatModels(
      { service: "samp", baseUrl: "https://wrong.invalid" },
      key,
      new AbortController().signal,
      () => NodeAssert.fail("wrong host"),
    ),
  );
  for (const payload of [[], { data: [] }, { error: { code: "unauthorized" } }]) {
    await NodeAssert.rejects(
      probeChatModels({ service: "samp" }, key, new AbortController().signal, async () =>
        Response.json(payload),
      ),
    );
  }
});

test("personal OAuth uses only the configured issuer, renews seconds or ms expiry and never logs a key", async () => {
  let now = 1_800_000_000_000,
    renewals = 0,
    submissions = 0;
  const ids = new Set();
  const complete = createGigaChat({
    key,
    now: () => now,
    fetch: async (url, init) => {
      NodeAssert.equal(init.redirect, "error");
      if (url === oauth) {
        NodeAssert.equal(init.headers.Authorization, "Basic " + key);
        NodeAssert.equal(init.body, "scope=GIGACHAT_API_PERS");
        NodeAssert.match(init.headers.RqUID, /^[0-9a-f-]{36}$/u);
        ids.add(init.headers.RqUID);
        renewals++;
        return Response.json({
          access_token: "token" + renewals,
          expires_at: (now + 1800000) / (renewals === 1 ? 1000 : 1),
        });
      }
      NodeAssert.equal(url, chat);
      submissions++;
      NodeAssert.equal(init.headers.Authorization, "Bearer token" + renewals);
      NodeAssert.deepEqual(JSON.parse(init.body), { ...turn, stream: false });
      return success();
    },
  });
  NodeAssert.equal(await complete(turn), "reply");
  await complete(turn);
  now += 1780000;
  await complete(turn);
  await complete(turn);
  NodeAssert.deepEqual([renewals, submissions, ids.size], [2, 4, 2]);
});

test("renews once on explicit unauthenticated, never retries a 400, 403, 429, network ambiguity or policy stop", async () => {
  for (const [status, count] of [
    [401, 2],
    [400, 1],
    [403, 1],
    [402, 1],
    [429, 1],
    [500, 1],
    [0, 1],
    [200, 1],
  ]) {
    let sent = 0;
    const complete = createGigaChat({
      key,
      fetch: async (url) => {
        if (url === oauth)
          return Response.json({ access_token: "sensitive-token", expires_at: 4102444800000 });
        sent++;
        if (!status) throw Error(key);
        if (status === 200)
          return Response.json({
            choices: [{ message: { content: key }, finish_reason: "blacklist" }],
          });
        return new Response(key, { status, headers: { "retry-after": "60" } });
      },
    });
    await NodeAssert.rejects(complete(turn), (error) => {
      NodeAssert.doesNotMatch(error.message, /test-key|sensitive-token/);
      if (status === 429 || status === 402) {
        NodeAssert.equal(error.code, status === 402 ? -32428 : -32429);
        NodeAssert.match(directChatError(error).data.resetAt, /Z$/);
      }
      if (status === 403) NodeAssert.equal(error.code, -32403);
      if (status === 200) NodeAssert.equal(error.code, -32451);
      return true;
    });
    NodeAssert.equal(sent, count);
  }
});

test("ACP advertises models and keeps context local to the session, cancels and refuses invalid attachments", async () => {
  const answers = [],
    turns = [];
  const agent = createAgent({
    models: ["GigaChat", "GigaChat-Max"],
    notify: (...args) => answers.push(args),
    complete: async (input, signal) => {
      turns.push(input);
      if (input.messages.at(-1).content === "wait")
        await new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      return "reply";
    },
  });
  const call = (method, params = {}) => agent.dispatch({ method, params });
  const first = await call("session/new");
  const second = await call("session/new");
  const sessionId = first.sessionId;
  NodeAssert.equal(first.models.availableModels.length, 2);
  NodeAssert.equal((await call("initialize")).agentCapabilities.loadSession, false);
  await call("session/set_model", { sessionId, modelId: "GigaChat-Max" });
  const prompt = (id, text) =>
    call("session/prompt", { sessionId: id, prompt: [{ type: "text", text }] });
  await prompt(sessionId, "one");
  await prompt(sessionId, "two");
  await prompt(second.sessionId, "three");
  NodeAssert.deepEqual(
    turns.map((t) => [t.model, t.messages.length]),
    [
      ["GigaChat-Max", 1],
      ["GigaChat-Max", 3],
      ["GigaChat", 1],
    ],
  );
  await NodeAssert.rejects(call("session/prompt", { sessionId, prompt: [{ type: "image" }] }));
  const pending = prompt(sessionId, "wait");
  await call("session/cancel", { sessionId });
  NodeAssert.equal((await pending).stopReason, "cancelled");
  NodeAssert.equal(answers.length, 3);
  NodeAssert.equal(turns.length, 4);
  agent.close();
});

test("an existing session accepts newly refreshed model IDs", async () => {
  const models = ["old"];
  const turns = [];
  const agent = createAgent({
    models,
    notify: () => {},
    complete: async (turn) => {
      turns.push(turn);
      return "ok";
    },
  });
  const { sessionId } = await agent.dispatch({ method: "session/new" });
  models.splice(0, 1, "new");
  await agent.dispatch({ method: "session/set_model", params: { sessionId, modelId: "new" } });
  await agent.dispatch({
    method: "session/prompt",
    params: { sessionId, prompt: [{ type: "text", text: "hello" }] },
  });
  NodeAssert.equal(turns[0].model, "new");
  await NodeAssert.rejects(
    agent.dispatch({ method: "session/set_model", params: { sessionId, modelId: "old" } }),
  );
  agent.close();
});

test("anonymous API calls cannot inherit credentials, use redirects or change to a billed route", async () => {
  const requests = [];
  const chat = createChatCompletion({
    service: "kilo",
    fetch: async (url, init) => {
      requests.push(url);
      NodeAssert.equal(init.redirect, "error");
      NodeAssert.equal(init.headers.Authorization, undefined);
      NodeAssert.equal(JSON.parse(init.body).model, "vendor/chat:free");
      return success();
    },
  });
  await NodeAssert.rejects(chat({ ...turn, model: "vendor/paid" }));
  NodeAssert.equal(await chat({ ...turn, model: "vendor/chat:free" }), "reply");
  NodeAssert.deepEqual(requests, ["https://ai-gateway.kilo.ai/api/v1/chat/completions"]);
});
test("OpenRouter free-only and custom transport reject wrong hosts and unsafe schemes", async () => {
  for (const [service, baseUrl, model] of [
    ["openrouter-free", "https://bad.invalid/v1", "x/y:free"],
    ["custom", "http://bad.invalid", "foo"],
    ["openrouter-free", "https://openrouter.ai/api/v1", "x/y"],
  ]) {
    const complete = createChatCompletion({
      key,
      service,
      baseUrl,
      fetch: () => NodeAssert.fail("no external request allowed"),
    });
    await NodeAssert.rejects(complete({ ...turn, model }));
  }
});

test("retries a rejected context once, keeping the complete latest request and full history pairs", async () => {
  const calls = [];
  const complete = createChatCompletion({
    service: "samp",
    key,
    fetch: async (_url, init) => {
      calls.push(JSON.parse(init.body));
      return calls.length === 1
        ? Response.json(
            { error: { type: "invalid_request_error", code: "context_length_exceeded" } },
            { status: 400 },
          )
        : success();
    },
  });
  const messages = [
    { role: "user", content: "oldest" },
    { role: "assistant", content: "old reply" },
    { role: "user", content: "recent" },
    { role: "assistant", content: "recent reply" },
    { role: "user", content: "Сохрани запрос целиком!" },
  ];
  NodeAssert.equal(await complete({ ...turn, messages }), "reply");
  NodeAssert.equal(calls.length, 2);
  NodeAssert.deepEqual(calls[0].messages, messages);
  NodeAssert.deepEqual(calls[1].messages, messages.slice(2));
  NodeAssert.equal(calls[1].model, turn.model);
});

test("negotiates an explicitly unsupported stream flag per model, without leaking vendor text", async () => {
  const sent = [];
  const complete = createChatCompletion({
    service: "custom",
    key,
    baseUrl: "https://team.example/v1",
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      sent.push(body);
      return "stream" in body
        ? Response.json(
            { error: { code: "unsupported_parameter", param: "stream", message: key } },
            { status: 400 },
          )
        : success();
    },
  });
  await complete(turn);
  await complete(turn);
  await complete({ ...turn, model: "another" });
  NodeAssert.deepEqual(
    sent.map((row) => row.stream),
    [false, undefined, undefined, false, undefined],
  );
  NodeAssert.ok(sent.every((row) => !JSON.stringify(row).includes(key)));
});

test("does not resend an unknown refusal, a partial generation or a request that cannot be reduced", async () => {
  for (const [status, error, extra] of [
    [400, { code: "invalid_request_error" }],
    [400, { code: "context_length_exceeded" }],
    [400, { code: "unsupported_parameter", param: "stream" }, { usage: { total_tokens: 1 } }],
    [400, { code: "unsupported_parameter", param: "stream" }, { choices: [{}] }],
    [400, { code: "content_filter", param: "stream" }],
    [403, { code: "unsupported_parameter", param: "stream" }],
    [429, { code: "context_length_exceeded" }],
    [503, { code: "context_length_exceeded" }],
  ]) {
    let count = 0;
    const complete = createChatCompletion({
      service: "samp",
      key,
      fetch: async () => {
        count++;
        return Response.json({ error: { ...error, message: key }, ...extra }, { status });
      },
    });
    await NodeAssert.rejects(complete(turn), (cause) => !cause.message.includes(key));
    NodeAssert.equal(count, 1);
  }
  let calls = 0;
  const rejecting = createChatCompletion({
    service: "samp",
    key,
    fetch: async () => {
      calls++;
      return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 });
    },
  });
  await NodeAssert.rejects(
    rejecting({
      ...turn,
      messages: [
        ...turn.messages,
        { role: "assistant", content: "one" },
        ...turn.messages,
        { role: "assistant", content: "two" },
        ...turn.messages,
      ],
    }),
  );
  NodeAssert.equal(calls, 2);
  await NodeAssert.rejects(rejecting({ ...turn, messages: [] }));
  await NodeAssert.rejects(rejecting({ ...turn, messages: [{ role: "user", content: " " }] }));
  NodeAssert.equal(calls, 2);
});

test("handles compatible text parts, but never substitutes private reasoning for an empty answer", async () => {
  for (const [body, expected] of [
    [
      {
        choices: [
          {
            message: {
              content: [
                { type: "reasoning", text: "hidden" },
                { type: "text", text: "foo" },
                { type: "text", text: " bar" },
              ],
            },
          },
        ],
      },
      "foo bar",
    ],
    [{ choices: [{ text: "legacy answer" }] }, "legacy answer"],
    [
      {
        output: [
          { type: "reasoning", content: [{ type: "output_text", text: "hidden" }] },
          { type: "message", content: [{ type: "output_text", text: "hello" }] },
        ],
      },
      "hello",
    ],
  ]) {
    const complete = createChatCompletion({
      service: "samp",
      key,
      fetch: async () => Response.json(body),
    });
    NodeAssert.equal(await complete(turn), expected);
  }
  let count = 0;
  const noAnswer = createChatCompletion({
    service: "samp",
    key,
    fetch: async () => {
      count++;
      return Response.json({
        choices: [{ finish_reason: "length", message: { content: null, reasoning_content: key } }],
      });
    },
  });
  await NodeAssert.rejects(
    noAnswer(turn),
    (cause) => !cause.message.includes(key) && cause.message.includes("лимит"),
  );
  NodeAssert.equal(count, 1);
});
test("checks replies only for explicitly selected IDs and stops on an account-wide rejection", async () => {
  const seen = [];
  const samples = [
    success(),
    Response.json({ error: { code: "model_not_allowed" } }, { status: 403 }),
    Response.json({ error: { code: "model_rate_limit_exceeded" } }, { status: 429 }),
    Response.json({
      choices: [{ message: { content: null, reasoning_content: key }, finish_reason: "length" }],
    }),
    Response.json({ error: { code: "invalid_api_key" } }, { status: 401 }),
  ];
  const checks = await checkModelReplies(
    {
      api: { service: "samp" },
      key,
      models: ["a", "b", "b", "c", "d", "e", "f"],
      fetch: async (url, init) => {
        NodeAssert.equal(url, "https://api.samp.team/v1/chat/completions");
        NodeAssert.equal(init.headers.Authorization, "Bearer " + key);
        const body = JSON.parse(init.body);
        NodeAssert.deepEqual(body.messages, [{ role: "user", content: "Respond only with OK." }]);
        NodeAssert.ok(body.max_tokens > 0 && body.max_tokens <= 128);
        seen.push(body.model);
        return samples.shift();
      },
    },
    new AbortController().signal,
  );
  NodeAssert.deepEqual(seen, ["a", "b", "c", "d", "e"]);
  NodeAssert.deepEqual(
    checks.map((row) => row.status),
    ["available", "denied", "limited", "empty", "auth"],
  );
  NodeAssert.ok(!JSON.stringify(checks).includes(key));
});

test("does not turn a general quota, gateway failure or an absent /model route into a model ban", async () => {
  for (const [code, status] of [
    [402, "quota"],
    [403, "unknown"],
    [429, "quota"],
    [502, "unknown"],
    [404, "unknown"],
  ]) {
    let count = 0;
    const checks = await checkModelReplies(
      {
        api: { service: "custom", baseUrl: "https://team.example/v1" },
        models: ["one", "two"],
        key,
        fetch: async () => {
          count++;
          return Response.json({ error: { message: key } }, { status: code });
        },
      },
      new AbortController().signal,
    );
    NodeAssert.equal(checks[0]?.status, status);
    if (status === "quota") NodeAssert.equal(count, 1);
  }
  const controller = new AbortController();
  controller.abort();
  await NodeAssert.rejects(
    checkModelReplies(
      { api: { service: "samp" }, key, models: ["one"], fetch: async () => NodeAssert.fail() },
      controller.signal,
    ),
  );
});

test("does not restore discarded context on the next turn or reduce another session's budget", async () => {
  const calls = [];
  const agent = createAgent({
    models: [turn.model],
    notify: () => {},
    complete: createChatCompletion({
      service: "samp",
      key,
      fetch: async (_url, init) => {
        const { messages } = JSON.parse(init.body);
        calls.push(messages.map((message) => message.content));
        if (calls.length === 3)
          return Response.json({ error: { code: "context_length_exceeded" } }, { status: 400 });
        return success();
      },
    }),
  });
  const start = async () => (await agent.dispatch({ method: "session/new", params: {} })).sessionId;
  const ask = (sessionId, text) =>
    agent.dispatch({
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text }] },
    });
  const first = await start();
  for (const text of ["old-1", "old-2", "new-3", "new-4"]) await ask(first, text);
  NodeAssert.deepEqual(calls[3], ["old-2", "reply", "new-3"]);
  NodeAssert.deepEqual(calls[4], ["new-3", "reply", "new-4"]);
  const second = await start();
  for (const text of ["one", "two", "three"]) await ask(second, text);
  NodeAssert.deepEqual(calls.at(-1), ["one", "reply", "two", "reply", "three"]);
  agent.close();
});

test("replaces only an explicitly rejected probe token cap, without an unbounded generation", async () => {
  const calls = [];
  const checks = await checkModelReplies(
    {
      api: { service: "samp" },
      key,
      models: ["sample"],
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        calls.push(body);
        return "max_tokens" in body
          ? Response.json(
              { error: { code: "unsupported_parameter", param: "max_tokens" } },
              { status: 400 },
            )
          : success();
      },
    },
    new AbortController().signal,
  );
  NodeAssert.deepEqual(checks, [{ id: "sample", status: "available" }]);
  NodeAssert.equal(calls.length, 2);
  const { max_tokens, ...first } = calls[0];
  NodeAssert.equal(max_tokens, 128);
  NodeAssert.deepEqual(calls[1], { ...first, max_completion_tokens: 128 });
});

test("SAMP preserves partial text, signals the token cap and keeps just the current profile", async () => {
  const calls = [],
    shown = [];
  const agent = createAgent({
    models: ["glm-5.3"],
    complete: createChatCompletion({
      service: "samp",
      key,
      fetch: async (_, init) => {
        calls.push(JSON.parse(init.body).messages);
        return calls.length === 1
          ? Response.json({
              choices: [{ finish_reason: "length", message: { content: "Начало" } }],
            })
          : success();
      },
    }),
    notify: (_, text) => shown.push(text),
  });
  const { sessionId } = await agent.dispatch({ method: "session/new" });
  const send = (text) =>
    agent.dispatch({
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text }] },
    });
  const header = '<qagents_work_profile name="context">obsolete</qagents_work_profile>\n\n';
  NodeAssert.equal((await send(header + "Вопрос")).stopReason, "max_tokens");
  NodeAssert.deepEqual(shown, ["Начало"]);
  NodeAssert.equal(calls.length, 1);
  NodeAssert.equal((await send("Продолжи")).stopReason, "end_turn");
  NodeAssert.deepEqual(
    calls[1].map((m) => m.content),
    ["Вопрос", "Начало", "Продолжи"],
  );
  NodeAssert.equal(
    (
      await send(
        header + "Context handoff (full_thread_summary, delta_since_target_last_seen). New",
      )
    ).stopReason,
    "end_turn",
  );
  NodeAssert.equal(calls[2].length, 1);
});

test("incomplete responses are never reported as a successful turn or replayed", async () => {
  for (const payload of [
    { choices: [{ finish_reason: "max_output_tokens", message: { content: "partial" } }] },
    { choices: [{ finish_reason: "timeout", message: { content: "partial" } }] },
    { choices: [{ finish_reason: "unexpected_eof", message: { content: "partial" } }] },
    {
      choices: [
        { finish_reason: "stop", message: { content: "partial", tool_calls: [{ id: "pending" }] } },
      ],
    },
    {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output_text: "partial",
    },
    { choices: [{ finish_reason: "max_tokens", message: { content: "partial" } }] },
    { choices: [{ finish_reason: "error", message: { content: "partial" } }] },
    { status: "failed", output_text: "partial" },
    { choices: [{ finish_reason: null, message: { content: "partial" } }] },
  ]) {
    let calls = 0;
    const complete = createChatCompletion({
      service: "samp",
      key,
      fetch: async () => {
        calls++;
        return Response.json(payload);
      },
    });
    await NodeAssert.rejects(complete(turn), /прерван|лимит|заверш/i);
    NodeAssert.equal(calls, 1);
  }
});

function eventStream(chunks) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const data of chunks)
          controller.enqueue(typeof data === "string" ? new TextEncoder().encode(data) : data);
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
  );
}

const delta = (content, finish_reason = null) =>
  "data: " +
  JSON.stringify({
    choices: [{ index: 0, delta: { content }, finish_reason }],
  }) +
  "\r\n\r\n";

async function openStreamAgent(fetch, notify) {
  const agent = createAgent({
    models: ["sample"],
    complete: createChatCompletion({ service: "samp", key, fetch }),
    notify,
  });
  const { sessionId } = await agent.dispatch({ method: "session/new" });
  return {
    prompt: (text) =>
      agent.dispatch({
        method: "session/prompt",
        params: { sessionId, prompt: [{ type: "text", text }] },
      }),
    cancel: () => agent.dispatch({ method: "session/cancel", params: { sessionId } }),
  };
}

test("SAMP streams split UTF-8 once, excludes reasoning and keeps a single history pair", async () => {
  const text =
    ": keepalive\r\n\r\n" +
    'data: {"choices":[{"index":0,"delta":{"reasoning_content":"private"}}]}\n\n' +
    delta("План 🪐") +
    delta(" готов", "stop") +
    'data: {"choices":[]}\n\ndata: [DONE]\n\n';
  const calls = [],
    shown = [];
  const agent = await openStreamAgent(
    async (_, init) => {
      calls.push(JSON.parse(init.body));
      return calls.length === 1
        ? eventStream(Array.from(new TextEncoder().encode(text), (x) => Uint8Array.of(x)))
        : success();
    },
    (_, chunk) => shown.push(chunk),
  );
  NodeAssert.equal((await agent.prompt("Раз")).stopReason, "end_turn");
  NodeAssert.equal(calls[0].stream, true);
  NodeAssert.equal(shown.join(""), "План 🪐 готов");
  NodeAssert.equal((await agent.prompt("Два")).stopReason, "end_turn");
  NodeAssert.deepEqual(
    calls[1].messages.map((m) => m.content),
    ["Раз", "План 🪐 готов", "Два"],
  );
});

test("SAMP retains a partial stream on EOF, malformed data or output limit without resubmitting", async () => {
  for (const [tail, capped] of [
    ["", false],
    ["data: {bad json}\n\ndata: [DONE]\n\n", false],
    [delta("", "length") + "data: [DONE]\n\n", true],
    [
      `data: {"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"choices":[]}\n\ndata: [DONE]\n\n`,
      true,
    ],
    [
      `data: {"status":"incomplete","choices":[{"index":0,"finish_reason":"length"}]}\n\ndata: [DONE]\n\n`,
      true,
    ],
    [`data: {"status":"failed","choices":[]}\n\ndata: [DONE]\n\n`, false],
    [
      `data: {"status":"cancelled","choices":[{"index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`,
      false,
    ],
    ["data: " + JSON.stringify({ error: { message: key } }) + "\n\n", false],
  ]) {
    const calls = [],
      shown = [];
    const agent = await openStreamAgent(
      async (_, init) => {
        calls.push(JSON.parse(init.body));
        return calls.length === 1 ? eventStream([delta("Начало"), tail]) : success();
      },
      (_, chunk) => shown.push(chunk),
    );
    if (capped) NodeAssert.equal((await agent.prompt("Раз")).stopReason, "max_tokens");
    else
      await NodeAssert.rejects(
        agent.prompt("Раз"),
        (error) =>
          !JSON.stringify(directChatError(error)).includes(key) &&
          /заверш|прерван/u.test(error.message),
      );
    NodeAssert.equal(calls.length, 1);
    NodeAssert.equal(shown.join(""), "Начало");
    await agent.prompt("Продолжи");
    NodeAssert.deepEqual(
      calls[1].messages.map((m) => m.content),
      ["Раз", "Начало", "Продолжи"],
    );
  }
});

test("a failed delivery must not cause another attempt to deliver a streamed fragment", async () => {
  const writes = [];
  const agent = await openStreamAgent(
    async () => eventStream([delta("начало"), delta("конец", "stop")]),
    (_, chunk) => {
      writes.push(chunk);
      throw new Error("consumer closed");
    },
  );
  await NodeAssert.rejects(agent.prompt("start"));
  NodeAssert.deepEqual(writes, ["начало"]);
});

test("a streamed output cap preserves the partial result and reports the cap, even before DONE", async () => {
  const shown = [];
  const agent = await openStreamAgent(
    async () => eventStream([delta("текст", "max_output_tokens"), "data: [DONE]\n\n"]),
    (_, text) => shown.push(text),
  );
  NodeAssert.equal((await agent.prompt("start")).stopReason, "max_tokens");
  NodeAssert.deepEqual(shown, ["текст"]);
});

test("SAMP delivers before EOF and cancellation discards further data", async () => {
  let closed = false;
  const shown = [];
  const agent = await openStreamAgent(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(delta("первая")));
          },
          cancel() {
            closed = true;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
    (_, chunk) => {
      shown.push(chunk);
      void agent.cancel();
    },
  );
  NodeAssert.equal((await agent.prompt("Начать")).stopReason, "cancelled");
  NodeAssert.deepEqual(shown, ["первая"]);
  NodeAssert.equal(closed, true);
});

test("an HTTP 524 is a gateway timeout, not a bad prompt, exhausted quota or lost credential", async () => {
  let count = 0;
  const access = [];
  const complete = createChatCompletion({
    service: "samp",
    key,
    fetch: async () => {
      count++;
      return new Response(key, { status: 524 });
    },
  });
  const agent = createAgent({
    models: ["sample"],
    complete,
    notify: () => NodeAssert.fail(),
    onAccess: async (_, state) => {
      access.push(state);
    },
  });
  const { sessionId } = await agent.dispatch({ method: "session/new" });
  await NodeAssert.rejects(
    agent.dispatch({
      method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "hello" }] },
    }),
    (error) => {
      const report = directChatError(error);
      return (
        /524.*(врем|ожидан)/iu.test(report.message) &&
        !report.message.includes(key) &&
        !report.message.includes("параметры")
      );
    },
  );
  NodeAssert.equal(count, 1);
  NodeAssert.deepEqual(access, []);
});

test("CLIProxyAPI isolates a 503 from the next model on the same connection", async () => {
  const calls = [];
  const complete = createChatCompletion({
    service: "cliproxy",
    key,
    fetch: async (url, options) => {
      NodeAssert.equal(url, "http://127.0.0.1:8317/v1/chat/completions");
      NodeAssert.equal(options.headers.Authorization, "Bearer " + key);
      const { model } = JSON.parse(options.body);
      calls.push(model);
      return model === "busy" ? Response.json({}, { status: 503 }) : success();
    },
  });
  await NodeAssert.rejects(complete({ ...turn, model: "busy" }), /503.*busy/);
  await complete({ ...turn, model: "ready" });
  NodeAssert.deepEqual(calls, ["busy", "ready"]);
});
