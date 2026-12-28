import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_APP_DISPLAY_NAME, resolveAppDisplayName } from "./appDisplayName.ts";

describe("app display name", () => {
  it("uses Quazar Agents by default", () => {
    expect(resolveAppDisplayName({})).toBe(DEFAULT_APP_DISPLAY_NAME);
  });

  it("normalizes a legacy configured name", () => {
    const legacyName = ["MT", "Code"].join(" ");
    expect(resolveAppDisplayName({ T3CODE_APP_DISPLAY_NAME: `${legacyName} (Alpha)` })).toBe(
      DEFAULT_APP_DISPLAY_NAME,
    );
  });

  it("preserves an explicitly configured non-legacy name", () => {
    expect(resolveAppDisplayName({ T3CODE_APP_DISPLAY_NAME: "T3 Code" })).toBe("T3 Code");
  });
});
