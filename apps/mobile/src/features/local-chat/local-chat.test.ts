import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  extractAssistantContent,
  fetchModels,
  parseModelIds,
  resolveChatEndpoint,
  resolveModelsEndpoint,
  sendChat,
  validateEndpoint,
  type LocalChatMessage,
} from "./local-chat-client";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

type FetchHandler = (url: string, init: RequestInit) => Promise<Response>;

function installFetch(handler: FetchHandler) {
  const mock = vi.fn((input: string | URL | Request, init?: RequestInit) =>
    handler(String(input), init ?? {}),
  );
  globalThis.fetch = mock as unknown as typeof fetch;
  return mock;
}

function jsonResponse(body: unknown, init: ResponseInit = { status: 200 }): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
}

describe("local chat endpoint validation", () => {
  it("rejects an empty URL", () => {
    expect(validateEndpoint("")).toEqual({ ok: false, reason: "Endpoint URL is required." });
    expect(validateEndpoint("   ")).toEqual({ ok: false, reason: "Endpoint URL is required." });
  });

  it("rejects a non-URL string", () => {
    expect(validateEndpoint("not a url")).toEqual({
      ok: false,
      reason: "Endpoint URL is not a valid URL.",
    });
  });

  it("rejects non-http(s) protocols", () => {
    expect(validateEndpoint("ftp://localhost:11434")).toEqual({
      ok: false,
      reason: "Endpoint must use http:// or https://.",
    });
    expect(validateEndpoint("ws://localhost:11434")).toEqual({
      ok: false,
      reason: "Endpoint must use http:// or https://.",
    });
  });

  it("rejects URLs that cannot be parsed, including a bare scheme", () => {
    expect(validateEndpoint("http://")).toEqual({
      ok: false,
      reason: "Endpoint URL is not a valid URL.",
    });
    expect(validateEndpoint("http:///")).toEqual({
      ok: false,
      reason: "Endpoint URL is not a valid URL.",
    });
  });

  it("rejects embedded username or password (no secrets)", () => {
    expect(validateEndpoint("http://user:pass@localhost:11434")).toEqual({
      ok: false,
      reason: "Endpoint must not contain a username or password.",
    });
    expect(validateEndpoint("https://user@host.local/")).toEqual({
      ok: false,
      reason: "Endpoint must not contain a username or password.",
    });
  });

  it("accepts localhost http", () => {
    expect(validateEndpoint("http://localhost:11434")).toEqual({ ok: true });
  });

  it("accepts LAN and https endpoints", () => {
    expect(validateEndpoint("http://192.168.1.50:11434")).toEqual({ ok: true });
    expect(validateEndpoint("https://ollama.example.com/")).toEqual({ ok: true });
  });
});

describe("endpoint resolution", () => {
  it("only replaces the path and preserves query parameters on versioned servers", () => {
    expect(
      resolveModelsEndpoint("https://host.local/a/v2/chat/completions?version=1#note", "openai"),
    ).toBe("https://host.local/a/v2/models?version=1");
    expect(resolveChatEndpoint("http://models", "openai")).toBe(
      "http://models/v1/chat/completions",
    );
  });

  it.each([
    ["openai", "/vendor/v1/chat/completions", "/vendor/v1/models"],
    ["openai", "/proxy/chat/completions", "/proxy/models"],
    ["ollama", "/proxy/api/chat", "/proxy/api/tags"],
  ] as const)(
    "uses the same server prefix for %s chat and model discovery at %s",
    (format, chat, models) => {
      const root = "http://localhost:1234";
      expect(resolveModelsEndpoint(root + chat + "/", format)).toBe(root + models);
      expect(resolveChatEndpoint(root + models + "/", format)).toBe(root + chat);
    },
  );

  it("resolves Ollama chat endpoints", () => {
    expect(resolveChatEndpoint("http://localhost:11434", "ollama")).toBe(
      "http://localhost:11434/api/chat",
    );
    expect(resolveChatEndpoint("http://localhost:11434/", "ollama")).toBe(
      "http://localhost:11434/api/chat",
    );
    expect(resolveChatEndpoint("http://localhost:11434/api", "ollama")).toBe(
      "http://localhost:11434/api/chat",
    );
    expect(resolveChatEndpoint("http://localhost:11434/api/chat", "ollama")).toBe(
      "http://localhost:11434/api/chat",
    );
  });

  it("resolves OpenAI-compatible chat endpoints", () => {
    expect(resolveChatEndpoint("http://localhost:1234", "openai")).toBe(
      "http://localhost:1234/v1/chat/completions",
    );
    expect(resolveChatEndpoint("http://localhost:1234/v1", "openai")).toBe(
      "http://localhost:1234/v1/chat/completions",
    );
    expect(resolveChatEndpoint("https://host.local/v2/", "openai")).toBe(
      "https://host.local/v2/chat/completions",
    );
    expect(resolveChatEndpoint("http://localhost:1234/v1/chat/completions", "openai")).toBe(
      "http://localhost:1234/v1/chat/completions",
    );
  });

  it("resolves model listing endpoints for both formats", () => {
    expect(resolveModelsEndpoint("http://localhost:11434", "ollama")).toBe(
      "http://localhost:11434/api/tags",
    );
    expect(resolveModelsEndpoint("http://localhost:11434/api", "ollama")).toBe(
      "http://localhost:11434/api/tags",
    );
    expect(resolveModelsEndpoint("http://localhost:11434/api/tags", "ollama")).toBe(
      "http://localhost:11434/api/tags",
    );
    expect(resolveModelsEndpoint("http://localhost:1234", "openai")).toBe(
      "http://localhost:1234/v1/models",
    );
    expect(resolveModelsEndpoint("http://localhost:1234/v1", "openai")).toBe(
      "http://localhost:1234/v1/models",
    );
    expect(resolveModelsEndpoint("http://localhost:1234/v1/models", "openai")).toBe(
      "http://localhost:1234/v1/models",
    );
  });
});

describe("parseModelIds", () => {
  it("reads OpenAI data ids, deduplicated and sorted", () => {
    expect(
      parseModelIds({
        object: "list",
        data: [{ id: "beta" }, { id: "alpha" }, { id: "alpha" }, { id: "  " }, null, {}],
      }),
    ).toEqual(["alpha", "beta"]);
  });

  it("reads Ollama model names", () => {
    expect(
      parseModelIds({
        models: [{ name: "llama3.2:latest" }, { model: "qwen2.5" }, { id: "mistral" }],
      }),
    ).toEqual(["llama3.2:latest", "mistral", "qwen2.5"]);
  });

  it("returns an empty list for unexpected payloads", () => {
    expect(parseModelIds(null)).toEqual([]);
    expect(parseModelIds("nope")).toEqual([]);
    expect(parseModelIds({})).toEqual([]);
  });
});

describe("extractAssistantContent", () => {
  it("reads Ollama message content and legacy response text", () => {
    expect(extractAssistantContent({ message: { content: "Hi" } }, "ollama")).toBe("Hi");
    expect(extractAssistantContent({ response: "Legacy" }, "ollama")).toBe("Legacy");
    expect(extractAssistantContent({ message: { content: "   " } }, "ollama")).toBeNull();
    expect(extractAssistantContent({}, "ollama")).toBeNull();
  });

  it("reads OpenAI-compatible content strings, parts, refusals and legacy text", () => {
    expect(
      extractAssistantContent({ choices: [{ message: { content: "Hello" } }] }, "openai"),
    ).toBe("Hello");
    expect(
      extractAssistantContent(
        { choices: [{ message: { content: [{ type: "text", text: "Hel" }, { text: "lo" }] } }] },
        "openai",
      ),
    ).toBe("Hello");
    expect(
      extractAssistantContent(
        { choices: [{ message: { content: null, refusal: "No" } }] },
        "openai",
      ),
    ).toBe("No");
    expect(extractAssistantContent({ choices: [{ text: "Legacy" }] }, "openai")).toBe("Legacy");
    expect(extractAssistantContent({ choices: [] }, "openai")).toBeNull();
    expect(extractAssistantContent(null, "openai")).toBeNull();
  });
});

describe("sendChat", () => {
  const messages: ReadonlyArray<LocalChatMessage> = [{ role: "user", content: "Hello" }];

  it("posts to /api/chat by default and returns assistant content", async () => {
    const fetchMock = installFetch(async () =>
      jsonResponse({ model: "llama3.2", message: { role: "assistant", content: "Hi there!" } }),
    );

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "ok", content: "Hi there!" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:11434/api/chat");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      "Content-Type": "application/json",
      Accept: "application/json",
    });
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(body).toEqual({ model: "llama3.2", messages, stream: false });
  });

  it("strips a trailing slash from the base URL", async () => {
    const fetchMock = installFetch(async () =>
      jsonResponse({ message: { role: "assistant", content: "ok" } }),
    );

    await sendChat("http://localhost:11434/", "llama3.2", messages, new AbortController().signal);

    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://localhost:11434/api/chat");
  });

  it("maps temperature and max tokens into Ollama options", async () => {
    const fetchMock = installFetch(async () =>
      jsonResponse({ message: { role: "assistant", content: "ok" } }),
    );

    await sendChat("http://localhost:11434", "llama3.2", messages, new AbortController().signal, {
      apiFormat: "ollama",
      temperature: 0.4,
      maxTokens: 64,
    });

    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as Record<
      string,
      unknown
    >;
    expect(body.options).toEqual({ temperature: 0.4, num_predict: 64 });
  });

  it("posts to /v1/chat/completions for the OpenAI-compatible format", async () => {
    const fetchMock = installFetch(async () =>
      jsonResponse({ choices: [{ message: { role: "assistant", content: "Hello!" } }] }),
    );

    const result = await sendChat(
      "http://localhost:1234/v1",
      "local-model",
      messages,
      new AbortController().signal,
      { apiFormat: "openai", temperature: 0.7, maxTokens: 128 },
    );

    expect(result).toEqual({ kind: "ok", content: "Hello!" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:1234/v1/chat/completions");
    expect(JSON.parse(init?.body as string)).toEqual({
      model: "local-model",
      messages,
      stream: false,
      temperature: 0.7,
      max_tokens: 128,
    });
  });

  it("omits optional generation fields when they are not set", async () => {
    const fetchMock = installFetch(async () =>
      jsonResponse({ choices: [{ message: { content: "ok" } }] }),
    );

    await sendChat(
      "http://localhost:1234/v1",
      "local-model",
      messages,
      new AbortController().signal,
      {
        apiFormat: "openai",
        temperature: null,
        maxTokens: null,
      },
    );

    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      model: "local-model",
      messages,
      stream: false,
    });
  });

  it("returns a formatted error for non-ok HTTP responses", async () => {
    installFetch(async () =>
      jsonResponse(
        { error: { message: "model 'missing' not found" } },
        { status: 404, statusText: "Not Found" },
      ),
    );

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      new AbortController().signal,
    );

    expect(result).toEqual({
      kind: "error",
      error: "Endpoint error (HTTP 404 Not Found): model 'missing' not found",
    });
    if (result.kind === "error") expect(result.error).toContain("404");
  });

  it("falls back to plain text and status when the error body is not JSON", async () => {
    installFetch(
      async () => new Response("upstream exploded", { status: 502, statusText: "Bad Gateway" }),
    );

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      new AbortController().signal,
    );

    expect(result).toEqual({
      kind: "error",
      error: "Endpoint error (HTTP 502 Bad Gateway): upstream exploded",
    });
  });

  it("formats an empty error body without a detail suffix", async () => {
    installFetch(
      async () => new Response("", { status: 500, statusText: "Internal Server Error" }),
    );

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      new AbortController().signal,
    );

    expect(result).toEqual({
      kind: "error",
      error: "Endpoint error: HTTP 500 Internal Server Error",
    });
  });

  it("returns an error for invalid JSON", async () => {
    installFetch(async () => new Response("not json", { status: 200 }));

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "error", error: "Endpoint returned an invalid response." });
  });

  it("returns an error when content is missing", async () => {
    installFetch(async () => jsonResponse({ message: { role: "assistant" } }));

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "error", error: "Endpoint returned no message content." });
  });

  it("returns a cancelled error when the request is aborted mid-flight", async () => {
    const abortError = new Error("The operation was aborted.");
    abortError.name = "AbortError";
    installFetch(async () => Promise.reject(abortError));

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "error", error: "Cancelled." });
  });

  it("does not call fetch when the signal is already aborted", async () => {
    const fetchMock = installFetch(async () => jsonResponse({}));
    const controller = new AbortController();
    controller.abort();

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      controller.signal,
    );

    expect(result).toEqual({ kind: "error", error: "Cancelled." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a network error when fetch fails", async () => {
    installFetch(async () => Promise.reject(new TypeError("Failed to fetch")));

    const result = await sendChat(
      "http://localhost:11434",
      "llama3.2",
      messages,
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "error", error: "Failed to fetch" });
  });

  it("rejects invalid endpoints and empty models without fetching", async () => {
    const fetchMock = installFetch(async () => jsonResponse({}));
    const signal = new AbortController().signal;

    expect(await sendChat("ftp://localhost", "m", messages, signal)).toEqual({
      kind: "error",
      error: "Endpoint must use http:// or https://.",
    });
    expect(await sendChat("http://localhost:11434", "   ", messages, signal)).toEqual({
      kind: "error",
      error: "Model is required.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchModels", () => {
  it("lists models from an OpenAI-compatible server", async () => {
    const fetchMock = installFetch(async () =>
      jsonResponse({ object: "list", data: [{ id: "local-model" }] }),
    );

    const result = await fetchModels(
      "http://localhost:1234/v1",
      "openai",
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "ok", models: ["local-model"] });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:1234/v1/models");
    expect(init?.method).toBe("GET");
    expect(init?.headers).toMatchObject({ Accept: "application/json" });
  });

  it("lists models from an Ollama server", async () => {
    const fetchMock = installFetch(async () =>
      jsonResponse({ models: [{ name: "llama3.2:latest" }, { name: "qwen2.5" }] }),
    );

    const result = await fetchModels(
      "http://localhost:11434",
      "ollama",
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "ok", models: ["llama3.2:latest", "qwen2.5"] });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://localhost:11434/api/tags");
  });

  it("returns endpoint errors", async () => {
    installFetch(async () =>
      jsonResponse({ error: "unauthorized" }, { status: 401, statusText: "Unauthorized" }),
    );

    const result = await fetchModels(
      "http://localhost:11434",
      "ollama",
      new AbortController().signal,
    );

    expect(result).toEqual({
      kind: "error",
      error: "Endpoint error (HTTP 401 Unauthorized): unauthorized",
    });
  });

  it("returns an invalid response error for bad JSON", async () => {
    installFetch(async () => new Response("oops", { status: 200 }));

    const result = await fetchModels(
      "http://localhost:11434",
      "ollama",
      new AbortController().signal,
    );

    expect(result).toEqual({ kind: "error", error: "Endpoint returned an invalid response." });
  });

  it("returns validation, network and cancellation errors without throwing", async () => {
    const fetchMock = installFetch(async () => Promise.reject(new TypeError("Failed to fetch")));

    expect(await fetchModels("not a url", "openai", new AbortController().signal)).toEqual({
      kind: "error",
      error: "Endpoint URL is not a valid URL.",
    });
    expect(
      await fetchModels("http://localhost:1234/v1", "openai", new AbortController().signal),
    ).toEqual({ kind: "error", error: "Failed to fetch" });

    const controller = new AbortController();
    controller.abort();
    expect(await fetchModels("http://localhost:1234/v1", "openai", controller.signal)).toEqual({
      kind: "error",
      error: "Cancelled.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
