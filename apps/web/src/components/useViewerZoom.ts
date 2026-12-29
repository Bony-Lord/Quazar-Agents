import { useEffectEvent, useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

export type ZoomPoint = { x: number; y: number };
export type ViewerZoom = "in" | "out" | "reset" | { factor: number; point: ZoomPoint };

export function nextViewerScale(
  request: ViewerZoom,
  current: number,
  min: number,
  max: number,
  step = 1.25,
): number {
  if (request === "reset") return 1;
  const factor = typeof request === "object" ? request.factor : request === "in" ? step : 1 / step;
  return Math.min(max, Math.max(min, current * factor));
}

// Keep the same point on the rendered item under the pointer. The item may be
// centred before the resize and scrollable afterwards, so use both rectangles.
export function zoomAroundItem(
  viewport: HTMLElement,
  item: HTMLElement,
  point: ZoomPoint | undefined,
  commit: () => void,
) {
  const box = viewport.getBoundingClientRect();
  const x = point?.x ?? box.left + viewport.clientWidth / 2;
  const y = point?.y ?? box.top + viewport.clientHeight / 2;
  const before = item.getBoundingClientRect();
  if (!before.width || !before.height) return;
  const u = Math.min(1, Math.max(0, (x - before.left) / before.width));
  const v = Math.min(1, Math.max(0, (y - before.top) / before.height));
  flushSync(commit);
  const after = item.getBoundingClientRect();
  viewport.scrollLeft += after.left + after.width * u - x;
  viewport.scrollTop += after.top + after.height * v - y;
}

// For scrollable text and grids, CSS zoom changes the logical size of the
// viewport while keeping DOM scroll offsets in unscaled document coordinates.
export function useScrollableZoom(ref: RefObject<HTMLElement | null>, viewportSelector?: string) {
  const [zoom, setZoom] = useState(1);
  const apply = (request: ViewerZoom) => {
    const root = ref.current;
    const viewport = viewportSelector ? root?.querySelector<HTMLElement>(viewportSelector) : root;
    if (!viewport) return;
    const next = nextViewerScale(request, zoom, 0.5, 3);
    if (zoom === next) return;
    const box = viewport.getBoundingClientRect();
    const x = typeof request === "object" ? request.point.x - box.left : box.width / 2;
    const y = typeof request === "object" ? request.point.y - box.top : box.height / 2;
    const left = viewport.scrollLeft + x / zoom;
    const top = viewport.scrollTop + y / zoom;
    flushSync(() => setZoom(next));
    viewport.scrollTo({ left: left - x / next, top: top - y / next });
  };
  useViewerZoom(ref, apply);
  return { zoom, reset: () => apply("reset") };
}

// An opaque document stays isolated. Scale the frame without changing srcDoc,
// losing form state or installing code inside the document.
export function useFrameZoom(ref: RefObject<HTMLIFrameElement | null>, enabled = true) {
  const [zoom, setZoom] = useState(1);
  useViewerZoom(ref, (request) => setZoom(nextViewerScale(request, zoom, 0.5, 2)), { enabled });
  return { zoom, setZoom };
}

// A click may leave focus in a different pane long after the pointer moved.
// :hover reflects hit-testing after scroll, layout changes and native menus
// without keeping a pointermove handler alive on every open file.
function zoomTarget() {
  const hovered = document.querySelectorAll("[data-content-zoom]:hover");
  if (hovered.length) return hovered.item(hovered.length - 1);
  // A device without a hover-capable pointer can still use a hardware keyboard.
  return matchMedia("(any-hover: hover)").matches
    ? null
    : document.activeElement?.closest("[data-content-zoom]");
}

function editingText(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, select, [role="textbox"], [role="combobox"]') !== null)
  );
}

function commandForKey(event: KeyboardEvent) {
  if (event.altKey || event.isComposing || event.defaultPrevented) return;
  switch (event.key) {
    case "+":
    case "=":
      return "in";
    case "-":
    case "_":
      return "out";
    case "0":
      return "reset";
    default:
      return;
  }
}

// Install on the viewer itself. A passive React wheel handler cannot cancel
// Chromium's page zoom. Unmodified mouse wheels keep native scrolling.
export function useViewerZoom(
  ref: RefObject<HTMLElement | null>,
  apply: (request: ViewerZoom) => void,
  options: { modal?: boolean; wheelRate?: number; enabled?: boolean; modifierOnly?: boolean } = {},
) {
  const { modal = false, wheelRate = 0.0025, enabled = true, modifierOnly = false } = options;
  const onZoom = useEffectEvent(apply);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the non-passive browser gesture handlers and native menu listener for this mounted viewport.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !enabled) return;
    const scope =
      (modal
        ? node.closest<HTMLElement>('[role="dialog"]')
        : node.closest<HTMLElement>("[data-zoom-surface]")) ?? node;
    scope.setAttribute("data-content-zoom", "");
    const wheel = (event: WheelEvent) => {
      if (event.defaultPrevented || (!event.ctrlKey && !event.metaKey) || !event.deltaY) return;
      event.preventDefault();
      const delta =
        event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1);
      const rate = event.deltaMode === 0 && Math.abs(delta) < 10 ? 0.01 : wheelRate;
      onZoom({
        factor: Math.exp(Math.max(-1, Math.min(1, -delta * rate))),
        point: { x: event.clientX, y: event.clientY },
      });
    };
    const keydown = (event: KeyboardEvent) => {
      const command = commandForKey(event);
      if (!command) return;
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        (modifierOnly || editingText(event.target) || editingText(document.activeElement))
      )
        return;
      if (zoomTarget() !== scope) return;
      event.preventDefault();
      event.stopPropagation();
      onZoom(command);
    };
    const menu = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.defaultPrevented) return;
      if (event.type === "qagents-viewer-wheel") {
        if (!(node instanceof HTMLIFrameElement) || !node.matches(":hover")) return;
      } else if (zoomTarget() !== scope) return;
      if (event.detail !== "in" && event.detail !== "out" && event.detail !== "reset") return;
      event.preventDefault();
      onZoom(event.detail);
    };
    let span = 0;
    const touch = (event: TouchEvent) => {
      const [a, b] = Array.from(event.touches);
      if (
        event.touches.length !== 2 ||
        !a ||
        !b ||
        event.defaultPrevented ||
        (event.type === "touchstart" && document.getSelection()?.isCollapsed === false)
      ) {
        span = 0;
        return;
      }
      const next = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (event.type === "touchmove" && span > 0 && next > 0 && event.cancelable) {
        event.preventDefault();
        onZoom({
          factor: next / span,
          point: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 },
        });
      }
      if (event.type === "touchstart" || span) span = next;
    };
    scope.addEventListener("wheel", wheel, { passive: false });
    node.addEventListener("touchstart", touch, { passive: true });
    node.addEventListener("touchmove", touch, { passive: false });
    node.addEventListener("touchend", touch);
    node.addEventListener("touchcancel", touch);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("qagents-viewer-zoom", menu);
    if (node instanceof HTMLIFrameElement) window.addEventListener("qagents-viewer-wheel", menu);
    return () => {
      scope.removeAttribute("data-content-zoom");
      scope.removeEventListener("wheel", wheel);
      node.removeEventListener("touchstart", touch);
      node.removeEventListener("touchmove", touch);
      node.removeEventListener("touchend", touch);
      node.removeEventListener("touchcancel", touch);
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("qagents-viewer-zoom", menu);
      if (node instanceof HTMLIFrameElement)
        window.removeEventListener("qagents-viewer-wheel", menu);
    };
  }, [ref, modal, wheelRate, enabled, modifierOnly]);
}
