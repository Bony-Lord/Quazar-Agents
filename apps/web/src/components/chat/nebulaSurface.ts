import type { SkyFrame, SkyMap } from "./nebulaJourney.logic";
import { approachDistance, skyFrame, timelineDistance } from "./nebulaJourney.logic";
import { observeResize } from "../../lib/observeResize";

type Draw = NonNullable<Awaited<ReturnType<typeof import("./nebulaRenderer").makeSkyRenderer>>>;
interface Surface {
  canvas: HTMLCanvasElement;
  controller?: AbortController | undefined;
  draw?: Draw | undefined;
  refresh?: (() => void) | undefined;
  elapsed: number;
  x: number;
  y: number;
}

// A route change may unmount the entire chat. Carry its GPU resources and
// clock across the commit, never borrowing a canvas used by another pane.
let parked: Surface | undefined;
let expiry: number | undefined;
function acquire(): Surface {
  if (parked) {
    const surface = parked;
    parked = undefined;
    window.clearTimeout(expiry);
    return surface;
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  return { canvas, elapsed: 0, x: 0, y: 0 };
}

function park(surface: Surface) {
  surface.canvas.remove();
  surface.refresh = undefined;
  parked?.controller?.abort();
  window.clearTimeout(expiry);
  parked = surface;
  expiry = window.setTimeout(() => {
    parked?.controller?.abort();
    parked = undefined;
  }, 650);
}

function loadRenderer(surface: Surface) {
  if (surface.controller) return;
  const controller = new AbortController();
  surface.controller = controller;
  void import("./nebulaRenderer")
    .then(({ makeSkyRenderer }) => makeSkyRenderer(surface.canvas, controller.signal))
    .then((draw) => {
      if (controller.signal.aborted) return;
      surface.draw = draw;
      surface.refresh?.();
    })
    .catch(() => {
      // The matching CSS composition stays usable on unsupported drivers.
      controller.abort();
    });
}

function paintStill(parent: HTMLElement, worlds: readonly HTMLElement[], frame: SkyFrame) {
  parent.style.setProperty("--sky-scroll", frame.distance + "px");
  for (const [i, node] of worlds.entries()) {
    const world = frame.worlds[i];
    if (!world) {
      node.style.display = "none";
      continue;
    }
    const kind = String(world.kind);
    const diameter = (world.kind === 0 ? 5 : 2) * world.radius;
    if (node.dataset.world !== kind) node.dataset.world = kind;
    node.style.display = "block";
    node.style.width = diameter + "px";
    node.style.transform =
      "translate3d(" +
      world.x +
      "px," +
      world.y +
      "px,0) translate(-50%,-50%) rotate(" +
      (0.32 - world.tilt) +
      "rad)";
  }
}

// Only numeric offsets for a few recently visited skies. The list restores
// its real scroll position after it has measured the conversation.
const recent = new Map<number, number>();

export function attachSky(
  parent: HTMLElement,
  map: SkyMap,
  draft: boolean,
  animated: boolean,
  getHeadroom: () => number,
) {
  const fallbacks = Array.from(parent.querySelectorAll<HTMLElement>("[data-world]"));
  const chat = parent.closest<HTMLElement>("[data-chat-canvas]");
  const motion = window.matchMedia(
    "(prefers-reduced-motion: no-preference) and (forced-colors: none) and (prefers-contrast: no-preference)",
  );
  const lifecycle = new AbortController();
  const options = { signal: lifecycle.signal, passive: true };
  const surface = animated ? acquire() : undefined;
  if (surface) parent.querySelector("[data-surface]")?.append(surface.canvas);
  let frame = 0,
    previous = 0,
    targetX = surface?.x ?? 0,
    targetY = surface?.y ?? 0;
  let width = parent.clientWidth,
    height = parent.clientHeight;
  let visible = width > 0 && height > 0;
  let pendingScroll: HTMLElement | undefined;
  let resuming = false;
  let pointer: PointerEvent | undefined;
  let distance = !draft && animated && motion.matches ? (recent.get(map.seed) ?? 0) : 0;
  let target = distance;
  let layout: SkyFrame | undefined;
  const active = () =>
    animated && visible && motion.matches && !document.hidden && !lifecycle.signal.aborted;
  function paint() {
    if (!width || !height) return;
    if (!layout || layout.distance !== distance) {
      layout = skyFrame(map, width, height, distance);
      const region = String(Math.floor(distance / 1080));
      if (parent.dataset.skyRegion !== region) parent.dataset.skyRegion = region;
    }
    if (surface?.draw && active()) {
      surface.draw(
        width,
        height,
        surface.elapsed,
        surface.x,
        surface.y,
        draft,
        getHeadroom(),
        layout,
      );
      if (!parent.hasAttribute("data-rendering")) parent.dataset.rendering = "webgl";
    } else {
      paintStill(parent, fallbacks, layout);
      parent.removeAttribute("data-rendering");
    }
  }
  function schedule() {
    if (!frame && active()) frame = requestAnimationFrame(tick);
  }
  function tick(now: number) {
    frame = 0;
    if (!active() || !surface) return;
    if (pendingScroll) {
      target = timelineDistance(pendingScroll);
      pendingScroll = undefined;
    }
    // A stationary sky needs no more than 24 fps. Only spend more frames
    // while following real movement. A CSS-only sky sleeps between scrolls.
    const moving = distance !== target;
    if (previous && now - previous < 1000 / (moving ? 60 : 24) - 1) {
      schedule();
      return;
    }
    const dt = previous ? Math.min(0.1, (now - previous) / 1000) : 1 / 60;
    previous = now;
    distance = approachDistance(distance, target, dt);
    if (surface.draw) {
      if (pointer) {
        const box = parent.getBoundingClientRect();
        const x = (pointer.clientX - box.left) / box.width - 0.5;
        const y = (pointer.clientY - box.top) / box.height - 0.5;
        if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) {
          targetX = x;
          targetY = y;
        } else center();
        pointer = undefined;
      }
      surface.elapsed += dt;
      const ease = 1 - Math.exp(-dt * 5);
      surface.x += (targetX - surface.x) * ease;
      surface.y += (targetY - surface.y) * ease;
    }
    paint();
    if (surface.draw || distance !== target) schedule();
  }
  function stop() {
    resuming = true;
    pointer = undefined;
    cancelAnimationFrame(frame);
    frame = previous = 0;
  }
  function release() {
    stop();
    if (!surface) return;
    surface.controller?.abort();
    surface.controller = undefined;
    surface.draw = undefined;
    parent.removeAttribute("data-rendering");
  }
  function refresh() {
    if (lifecycle.signal.aborted || !surface) return;
    if (!motion.matches) {
      release();
      paint();
      return;
    }
    if (!active()) {
      stop();
      return;
    }
    if (resuming) {
      // The list can move or be replaced while its pane is suspended. Paint
      // the new position immediately instead of replaying invisible scrolls.
      const list = !draft && chat?.querySelector<HTMLElement>(".messages-timeline-scroll");
      if (list) target = distance = timelineDistance(list);
      pendingScroll = undefined;
      resuming = false;
    }
    loadRenderer(surface);
    paint();
    if (surface.draw || pendingScroll || distance !== target) schedule();
  }
  const unobserve = observeResize(parent, () => {
    width = parent.clientWidth;
    height = parent.clientHeight;
    layout = undefined;
    if (!animated || !motion.matches || active()) paint();
  });
  if (!surface) {
    paint();
    return unobserve;
  }
  surface.refresh = refresh;
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    refresh();
  });
  observer.observe(parent);
  document.addEventListener("visibilitychange", refresh, options);
  motion.addEventListener("change", refresh, options);
  surface.canvas.addEventListener(
    "webglcontextlost",
    (event) => {
      event.preventDefault();
      release();
      paint();
    },
    { signal: lifecycle.signal },
  );
  surface.canvas.addEventListener("webglcontextrestored", refresh, options);
  if (!draft) {
    chat?.addEventListener(
      "scroll",
      (event) => {
        const node = event.target;
        if (!(node instanceof HTMLElement) || !node.classList.contains("messages-timeline-scroll"))
          return;
        pendingScroll = node;
        schedule();
      },
      { ...options, capture: true },
    );
    pendingScroll = chat?.querySelector<HTMLElement>(".messages-timeline-scroll") ?? undefined;
  }
  function center() {
    pointer = undefined;
    targetX = targetY = 0;
  }
  window.addEventListener("blur", center, options);
  document.addEventListener("pointerleave", center, options);
  window.addEventListener(
    "pointermove",
    (event) => {
      if (!surface.draw || !active() || event.pointerType === "touch") return;
      pointer = event;
    },
    options,
  );
  refresh();
  return () => {
    lifecycle.abort();
    observer.disconnect();
    unobserve();
    stop();
    if (!draft && motion.matches) {
      recent.delete(map.seed);
      recent.set(map.seed, target);
      if (recent.size > 16) recent.delete(recent.keys().next().value!);
    }
    parent.removeAttribute("data-rendering");
    park(surface);
  };
}
