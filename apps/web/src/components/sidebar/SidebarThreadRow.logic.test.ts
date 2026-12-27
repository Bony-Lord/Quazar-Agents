import { expect, it } from "vite-plus/test";

import { sidebarInsertIndicatorClass } from "./SidebarThreadRow.logic";

it("shows the insertion edge for card and folder drag targets", () => {
  expect(sidebarInsertIndicatorClass("before")).toBe("shadow-[inset_0_2px_var(--primary)]");
  expect(sidebarInsertIndicatorClass("after")).toBe("shadow-[inset_0_-2px_var(--primary)]");
  expect(sidebarInsertIndicatorClass(undefined)).toBeUndefined();
});
