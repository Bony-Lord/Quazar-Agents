import type { FolderLayout } from "../../uiStateStore";

export function orderedFolderRows<T>(
  rows: readonly T[],
  key: (row: T) => string,
  layout?: FolderLayout,
) {
  if (!layout) return rows;
  const pinned = new Set(layout.pinned);
  const position = new Map(layout.order.map((id, index) => [id, index]));
  return rows.toSorted((a, b) => {
    const left = key(a);
    const right = key(b);
    return (
      Number(pinned.has(right)) - Number(pinned.has(left)) ||
      (position.get(left) ?? Infinity) - (position.get(right) ?? Infinity)
    );
  });
}

export function insertFolderRows(
  rows: readonly string[],
  moving: readonly string[],
  target: string,
  after: boolean,
  layout?: FolderLayout,
): FolderLayout | null {
  const keys = new Set(moving);
  if (!keys.size || keys.has(target) || !rows.includes(target)) return null;
  const order = rows.filter((key) => !keys.has(key));
  const pinned = new Set(layout?.pinned);
  const toMove = [
    ...rows.filter((key) => keys.has(key)),
    ...moving.filter((key) => !rows.includes(key)),
  ];
  for (const key of toMove) {
    if (pinned.has(target)) pinned.add(key);
    else pinned.delete(key);
  }
  order.splice(order.indexOf(target) + Number(after), 0, ...toMove);
  return { order, pinned: [...pinned] };
}

export function toggleFolderPin(key: string, layout?: FolderLayout): FolderLayout {
  const pinned = new Set(layout?.pinned);
  if (pinned.has(key)) pinned.delete(key);
  else pinned.add(key);
  return { pinned: [...pinned], order: layout?.order ?? [] };
}
