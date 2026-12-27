export function sidebarInsertIndicatorClass(insertSide: "before" | "after" | undefined) {
  return insertSide === "before"
    ? "shadow-[inset_0_2px_var(--primary)]"
    : insertSide === "after"
      ? "shadow-[inset_0_-2px_var(--primary)]"
      : undefined;
}
