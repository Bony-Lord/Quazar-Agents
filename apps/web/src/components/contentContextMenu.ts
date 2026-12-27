import type { MouseEvent } from "react";
import { readLocalApi } from "~/localApi";
import { uiText } from "~/i18n/uiText";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { toastManager } from "./ui/toast";

type ContentAction = { id: string; label: string } & (
  | { run: () => void | Promise<void> }
  | { text: string | (() => string); extraFlavors?: Readonly<Record<string, string>> }
);

/** Let selections, links, media and nested menus keep their own commands. */
export async function showContentContextMenu(
  event: MouseEvent<HTMLElement>,
  actions: readonly ContentAction[],
) {
  if (event.defaultPrevented || !actions.length || !(event.target instanceof Element)) return;
  if (
    event.target.closest(
      'a, button, input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="button"], summary, img, video, audio, canvas, iframe',
    )
  )
    return;
  const selection = event.currentTarget.ownerDocument.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true))
    return;
  const api = readLocalApi();
  if (!api) return;
  event.preventDefault();
  event.stopPropagation();
  const element = event.currentTarget;
  const pos =
    event.clientX || event.clientY
      ? { x: event.clientX, y: event.clientY }
      : (() => {
          const rect = element.getBoundingClientRect();
          return { x: Math.round(rect.left), y: Math.round(rect.top) };
        })();
  let copying = false;
  try {
    // Only send menu labels and identifiers over IPC, never content or context records.
    const id = await api.contextMenu.show(
      actions.map(({ id, label }) => ({ id, label: uiText(label) })),
      pos,
    );
    const action = actions.find((item) => item.id === id);
    if (!action || !element.isConnected) return;
    if ("run" in action) {
      await action.run();
      return;
    }
    copying = true;
    const ok = await writeTextToClipboard(
      typeof action.text === "function" ? action.text() : action.text,
      "text",
      action.extraFlavors,
    );
    toastManager.add({
      type: ok ? "success" : "error",
      title: uiText(ok ? "Copied" : "Could not copy"),
    });
  } catch {
    toastManager.add({
      type: "error",
      title: uiText(copying ? "Could not copy" : "Could not complete the menu action"),
    });
  }
}

export function showMessageContextMenu(
  event: MouseEvent<HTMLElement>,
  message: {
    text: string;
    plainText?: string;
    promptLink?: string | null;
    extraFlavors?: Readonly<Record<string, string>>;
    reply?: (() => void) | null;
  },
) {
  if (!message.text.trim()) return;
  const actions: ContentAction[] = [
    {
      id: "copy",
      label: "Copy message",
      text: message.text,
      ...(message.extraFlavors ? { extraFlavors: message.extraFlavors } : {}),
    },
  ];
  const quote = message.plainText ?? message.text;
  if (quote.trim())
    actions.push({
      id: "quote",
      label: "Copy as quote",
      text: () =>
        quote
          .replace(/\r\n?/g, "\n")
          .split("\n")
          .map((line) => (line ? "> " + line : ">"))
          .join("\n"),
    });
  if (message.promptLink)
    actions.push({ id: "prompt-link", label: "Copy prompt link", text: message.promptLink });
  if (message.reply)
    actions.push({ id: "reply", label: "Reply to this response", run: message.reply });
  return showContentContextMenu(event, actions);
}
