import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { modelBenchmark } from "@t3tools/shared/modelBenchmarks";
import { comparisonModels, initialComparison } from "./ModelComparison.logic";

it("keeps duplicate accounts distinct, includes custom APIs before refresh and preserves missing scores", () => {
  const snapshot = {
    checkedAt: "2026-01-02",
    terminalVersion: "1.0",
    coding: [{ model: "alpha", score: 0, effort: "medium", harness: "CLI" }],
    intelligence: [{ model: "beta", score: 32 }],
  };
  const driver = ProviderDriverKind.make("acpRegistry");
  const base = {
    driver,
    displayName: "Lab",
    enabled: true,
    models: [{ slug: "alpha" }, { slug: "qagents-auto" }],
  };
  const rows = comparisonModels(
    [
      { ...base, instanceId: ProviderInstanceId.make("a") },
      { ...base, instanceId: ProviderInstanceId.make("b") },
    ],
    {
      custom: { driver, config: { customModels: ["lab/other", "lab/other", null] } },
      hidden: { driver, hidden: true, config: { customModels: ["hidden-test"] } },
      disabled: { driver, enabled: false, config: { customModels: ["disabled-test"] } },
    },
    snapshot,
  );
  expect([...rows.keys()]).toEqual([
    "alpha · Lab",
    "alpha · Lab (b)",
    "lab/other · custom",
    "alpha",
    "beta",
  ]);
  expect(initialComparison(rows)).toEqual(["alpha · Lab", "lab/other · custom"]);
  expect(modelBenchmark("lab/other", "", snapshot).intelligence).toBeUndefined();
  expect(modelBenchmark("alpha", "", snapshot).coding?.score).toBe(0);
});
