import { expect, it } from "vite-plus/test";
import { orderedFolderRows, insertFolderRows, toggleFolderPin } from "./folderLayout";

it("keeps local pins first, stable manual order and natural order for new rows", () => {
  const rows = ["a", "b", "c", "d"];
  const pinned = toggleFolderPin("b");
  const order = orderedFolderRows(rows, String, pinned);
  expect(order).toEqual(["b", "a", "c", "d"]);
  const layout = insertFolderRows(order, ["d"], "a", false, pinned)!;
  expect(orderedFolderRows(["c", "a", "d", "new", "b"], String, layout)).toEqual([
    "b",
    "d",
    "a",
    "c",
    "new",
  ]);
  expect(toggleFolderPin("b", layout).pinned).toEqual([]);
  expect(rows).toEqual(["a", "b", "c", "d"]);
});

it("drops a selection in list order across the pin boundary and rejects self drops", () => {
  const rows = ["a", "b", "c", "d"];
  const previous = toggleFolderPin("a");
  expect(insertFolderRows(rows, ["d", "b"], "a", true, previous)).toEqual({
    order: ["a", "b", "d", "c"],
    pinned: ["a", "b", "d"],
  });
  expect(insertFolderRows(rows, ["a"], "c", false, previous)).toEqual({
    order: ["b", "a", "c", "d"],
    pinned: [],
  });
  expect(insertFolderRows(rows, ["outside"], "b", true, previous)?.order).toEqual([
    "a",
    "b",
    "outside",
    "c",
    "d",
  ]);
  expect(insertFolderRows(rows, ["b"], "b", false, previous)).toBeNull();
  expect(insertFolderRows(rows, ["b"], "missing", false, previous)).toBeNull();
});
