import { describe, expect, it } from "vite-plus/test";
import { assistantActivity, assistantGuidance } from "./assistantControls.logic";

describe("floating assistant", () => {
  it("shows a bounded chronological view without leaking arguments, titles or provider strings", () => {
    const actions = Array.from({ length: 6 }, (_, index) => ({
      type: "dynamic_tool",
      id: "a" + index,
      toolName: "mcp__mt_desktop__click",
      status: "completed" as const,
      title: "private title",
      arguments: "private text",
    }));
    const result = assistantActivity(
      [
        ...actions,
        {
          type: "dynamic_tool",
          id: "b",
          toolName: "mcp__qagents-desktop__browser_type_text",
          status: "running",
        },
        {
          type: "dynamic_tool",
          id: "c",
          toolSurface: "computer",
          toolName: "private-new-tool",
          status: "interrupted",
        },
        { type: "dynamic_tool", id: "d", toolName: "unknown__click", status: "failed" },
      ],
      true,
    );
    expect(result.map((a) => a.id)).toEqual(["a3", "a4", "a5", "b", "c"]);
    expect(result[3]).toMatchObject({ label: "Ввод текста", running: true });
    expect(result[4]).toMatchObject({ status: "Прервано", running: false, label: "Управление ПК" });
    expect(JSON.stringify(result)).not.toContain("private");
  });
  it("only requests desktop help when selected, preserving the original instruction", () => {
    expect(assistantGuidance("  fix this ", false, false)).toBe("fix this");
    expect(assistantGuidance("  ", true, false)).toBe("");
    expect(assistantGuidance("ввод", true, true)).toContain("ввод\n\nУправление ПК");
    expect(assistantGuidance("check", true, false)).toContain("Respect permissions");
    const reading = assistantGuidance("inspect", true, false, false, true);
    expect(reading).toContain("ocr=never");
    expect(reading).not.toContain("Desktop control.");
  });
});
