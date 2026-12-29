import { expect, it } from "vite-plus/test";
import { benchmarkModelId, modelBenchmark, parseBenchmarkPages } from "./modelBenchmarks.ts";
import { modelInsights } from "./modelInsights.ts";

it("matches exact model versions and does not assign a sibling's benchmark", () => {
  expect(benchmarkModelId("GPT-6.1 Sol ( max )")).toBe("gpt-6.1-sol");
  expect(benchmarkModelId("Claude Opus 5.5 Max, Default Fallback")).toBe("claude-opus-5.5");
  expect(benchmarkModelId("Qwen3.8-Max-0902 (max)")).toBe("qwen3.8-max-0902");
  expect(benchmarkModelId("Qwen4 Max")).toBe("qwen4-max");
  expect(modelBenchmark("ovh-free/Qwen3.6-27B", "opencode").intelligence).toBeUndefined();
  expect(modelBenchmark("opencode/glm-5.3", "opencode").sameHarness).toBe(false);
});

it("rejects broken or unrelated remote tables rather than publishing invented rankings", () => {
  expect(() =>
    parseBenchmarkPages("<html>down</html>", "<html>down</html>", "2026-11-17"),
  ).toThrow();
});

it("distinguishes local deployment, free access and unknown model strengths", () => {
  const local = modelInsights({
    slug: "ollama-local/qwen3.5:4b",
    driver: "opencode",
    instanceId: "opencode-free",
    accountTier: "free",
  });
  expect(local.tags).toContain("Локальная");
  expect(local.detail).toContain("результата Terminal-Bench");
  const auto = modelInsights({ slug: "qagents-auto", driver: "codex", instanceId: "codex" });
  expect(auto.tags).toContain("Все провайдеры");
  expect(auto.tags).not.toContain("Подписка");
  const english = modelInsights({
    slug: "ollama-local/local-model",
    driver: "opencode",
    instanceId: "local",
    locale: "en-US",
  });
  expect(english.tags).toContain("Local");
  expect(english.detail).not.toMatch(/[а-яё]/iu);
});

it("extracts the streamed Terminal-Bench board and keeps the best result per matching agent", () => {
  const rows = ["Codex", "Other", "Codex", "CLI", "CLI", "CLI"].map((label, index) => ({
    leaderboard_id: "tb",
    status: "display",
    metadata: {
      model_display: { label: index < 3 ? "Model A" : "Model " + index },
      agent_display: { label },
      reasoning_effort: "high",
    },
    metrics: { accuracy: [55, 97, 61, 44, 43, 35][index] },
  }));
  const record = JSON.stringify({
    leaderboard: {
      title: "Terminal-Bench 4.1",
      package: "terminal-bench/terminal-bench",
      id: "tb",
    },
    rows: [
      ...rows,
      { ...rows[0], status: "hidden" },
      { ...rows[0], leaderboard_id: "other" },
      { ...rows[0], metrics: { accuracy: 101 } },
    ],
  });
  const html = ["1:" + record.slice(0, 200), record.slice(200) + "\n"]
    .map((chunk) => "<script>self.__next_f.push(" + JSON.stringify([1, chunk]) + ")</script>")
    .join("");
  const aa =
    "<table><tr><th>Model</th><th>Artificial Analysis Intelligence Index</th></tr>" +
    Array.from(
      { length: 6 },
      (_, i) => "<tr><td>Model " + i + "</td><td>" + (10 + i) + "</td></tr>",
    ).join("") +
    "</table>";
  const current = parseBenchmarkPages(html, aa, "2026-12-10");
  expect(current.coding).toHaveLength(6);
  expect(modelBenchmark("model-a", "codex", current).coding?.score).toBe(61);
  expect(modelBenchmark("model-a", "other", current).coding?.score).toBe(97);
  const updated = parseBenchmarkPages("", aa, "2026-12-12", current);
  expect(updated.coding).toEqual(current.coding);
  expect(updated.codingCheckedAt).toBe("2026-12-10");
  expect(updated.intelligenceCheckedAt).toBe("2026-12-12");
  const third = parseBenchmarkPages(
    html,
    aa.replace("Intelligence Index", "Cost"),
    "2026-12-13",
    updated,
  );
  expect(third.intelligenceCheckedAt).toBe("2026-12-12");
  expect(third.codingCheckedAt).toBe("2026-12-13");
  expect(() =>
    parseBenchmarkPages("", aa.replace("Intelligence Index", "Cost"), "2026-12-14", third),
  ).toThrow();
});
