import type { IpcRenderer, WebFrame } from "electron";

/** Runs only in the trusted window preload. Background Web AI turns never start a watcher. */
export function installWebChatSidebar(
  ipc: Pick<IpcRenderer, "on" | "send">,
  frame: Pick<WebFrame, "getZoomFactor">,
  channel: string,
) {
  let stop: (() => void) | undefined;
  ipc.on(channel, (_event, enabled: boolean) => {
    stop?.();
    stop = undefined;
    if (!enabled) return;

    let gap: Element | null = null;
    let wrapper: Element | null = null;
    let last: number | undefined;
    const report = () => {
      // The gap animates to zero while the fixed sidebar itself keeps its full width.
      // WebContentsView coordinates use device-independent units, not physical pixels.
      const edge = Math.round((gap?.getBoundingClientRect().right ?? 0) * frame.getZoomFactor());
      if (edge === last) return;
      last = edge;
      ipc.send(channel, edge);
    };
    const sizes = new ResizeObserver(report);
    const bind = () => {
      const next = document.querySelector('[data-slot="sidebar-wrapper"]');
      if (wrapper !== next) {
        children.disconnect();
        wrapper = next;
        if (wrapper) children.observe(wrapper, { childList: true });
      }
      const target =
        wrapper?.querySelector(
          ':scope > [data-slot="sidebar"][data-side="left"] > [data-slot="sidebar-gap"]',
        ) ?? null;
      if (target !== gap) {
        sizes.disconnect();
        gap = target;
        if (gap) sizes.observe(gap);
      }
      report();
    };
    // Watch only direct layout children. Streaming chat messages do not affect the inset.
    const children = new MutationObserver(bind);
    window.addEventListener("resize", bind);
    bind();
    stop = () => {
      window.removeEventListener("resize", bind);
      children.disconnect();
      sizes.disconnect();
    };
  });
}
