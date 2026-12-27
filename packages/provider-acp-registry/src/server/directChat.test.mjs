import { it as test } from "vite-plus/test";
import * as NodeAssert from "node:assert/strict";
import {
  createGigaChat,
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
      error.code === -32403 && error.message.includes("DotAi") && !error.message.includes(key),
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
