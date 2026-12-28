// @effect-diagnostics nodeBuiltinImport:off -- Electron main contacts only the fixed loopback Ollama API.
import {
  LOCAL_MODEL_IDS,
  type DesktopSetupRequest,
  type DesktopSetupResult,
} from "@t3tools/contracts";
import { downloadPercent } from "@t3tools/shared/downloadProgress";

const base = "http://127.0.0.1:11434/api/";
type Json = Record<string, unknown>;

function decode(line: string): Json {
  const value: unknown = JSON.parse(line);
  if (!value || typeof value !== "object" || "error" in value)
    throw Error("Invalid Ollama response");
  return value as Json;
}

async function readJson(response: Response, maxBytes: number): Promise<Json> {
  if (!response.ok || !response.body) throw Error("Ollama not available");
  const reader = response.body.getReader();
  const text = new TextDecoder();
  let body = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return decode(body + text.decode());
      maxBytes -= value.byteLength;
      if (maxBytes < 0) throw Error("Ollama response too large");
      body += text.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function localModels(request: typeof fetch = fetch) {
  let active: { model: string; abort: AbortController; progress?: number } | undefined;
  const list = async () => {
    const data = await readJson(
      await request(base + "tags", {
        redirect: "error",
        signal: AbortSignal.timeout(3500),
      }),
      2_000_000,
    );
    const models = data.models;
    if (!Array.isArray(models)) throw Error("Invalid model list");
    return LOCAL_MODEL_IDS.filter((id) =>
      models.some(
        (item: unknown) =>
          typeof item === "object" &&
          item !== null &&
          "name" in item &&
          item.name === id &&
          !("remote_host" in item) &&
          !("remote_model" in item),
      ),
    );
  };
  return async (input: DesktopSetupRequest): Promise<DesktopSetupResult> => {
    if (input.action === "pullStatus")
      return active
        ? {
            pulling: active.model,
            ...(active.progress === undefined ? {} : { progress: active.progress }),
          }
        : {};
    if (input.action === "cancelPull") {
      active?.abort.abort();
      return {};
    }
    if (input.action === "listModels") {
      try {
        return { models: await list() };
      } catch {
        return { error: "unavailable" };
      }
    }
    if (input.action !== "testModel" && input.action !== "pull") return { error: "denied" };
    if (!LOCAL_MODEL_IDS.includes(input.model)) return { error: "denied" };
    if (active) return { error: "busy" };
    const { model } = input;
    const abort = new AbortController();
    const pulling = input.action === "pull";
    const options = {
      redirect: "error" as const,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(pulling ? 3_600_000 : 120_000)]),
    };
    try {
      if (!pulling) {
        if (!(await list()).includes(model)) return { error: "unavailable" };
        const started = performance.now();
        const data = await readJson(
          await request(base + "generate", {
            ...options,
            body: JSON.stringify({
              model,
              prompt: "Reply only with OK.",
              stream: false,
              ...(model === "qwen3:8b" ? { think: false } : {}),
              options: { temperature: 0, num_predict: 16 },
            }),
          }),
          65536,
        );
        if (data.done !== true || typeof data.response !== "string") return { error: "failed" };
        return {
          elapsedMs: Math.round(performance.now() - started),
          matched: data.response.trim() === "OK",
        };
      }
      active = { model, abort };
      const response = await request(base + "pull", {
        ...options,
        body: JSON.stringify({ model, stream: true }),
      });
      if (!response.ok || !response.body) return { error: "failed" };
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "",
        success = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          buffer += done ? "\n" : value;
          if (buffer.length > 1_000_000) throw Error("Ollama response too large");
          const lines = buffer.split("\n");
          buffer = lines.pop()!;
          for (const line of lines) {
            if (!line.trim()) continue;
            const data = decode(line);
            success = data.status === "success";
            // Ollama reports one layer at a time. A finished layer is followed
            // by other files, verification and an update to the local catalog.
            const progress = downloadPercent(
              typeof data.completed === "number" ? data.completed : undefined,
              typeof data.total === "number" ? data.total : undefined,
            );
            if (progress === null || progress === 100 || success) delete active.progress;
            else active.progress = progress;
          }
          if (done) break;
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      if (abort.signal.aborted) return { error: "cancelled" };
      if (!success) return { error: "failed" };
      const models = await list();
      if (abort.signal.aborted) return { error: "cancelled" };
      return models.includes(model) ? { models } : { error: "failed" };
    } catch {
      return { error: abort.signal.aborted ? "cancelled" : "failed" };
    } finally {
      if (active?.abort === abort) active = undefined;
    }
  };
}
