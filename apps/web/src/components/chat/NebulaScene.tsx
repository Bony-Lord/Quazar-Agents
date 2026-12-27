import { useEffect, useLayoutEffect, useRef } from "react";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { observeResize } from "../../lib/observeResize";

type Effects = UnifiedSettings["nebulaEffects"];

function animate(canvas: HTMLCanvasElement, getHeadroom: () => number) {
  const parent = canvas.parentElement;
  if (!parent) return;
  const motion = window.matchMedia(
    "(prefers-reduced-motion: no-preference) and (forced-colors: none) and (prefers-contrast: no-preference)",
  );
  const lifecycle = new AbortController();
  const options = { signal: lifecycle.signal, passive: true };
  let context: AbortController | undefined;
  let render: Awaited<ReturnType<typeof import("./nebulaRenderer").makeSkyRenderer>>;
  let frame = 0,
    previous = 0,
    elapsed = 0,
    x = 0,
    y = 0,
    targetX = 0,
    targetY = 0;
  let visible = false;
  const active = () => visible && motion.matches && !document.hidden && !lifecycle.signal.aborted;

  const tick = (now: number) => {
    frame = 0;
    if (!active() || !render) return;
    frame = requestAnimationFrame(tick);
    // Keep shader work bounded on high-refresh and high-density monitors.
    if (previous && now - previous < 1000 / 30 - 1) return;
    const dt = previous ? Math.min(0.1, (now - previous) / 1000) : 0;
    previous = now;
    elapsed += dt;
    const ease = 1 - Math.exp(-dt * 5);
    x += (targetX - x) * ease;
    y += (targetY - y) * ease;
    const w = parent.clientWidth,
      h = parent.clientHeight;
    if (!w || !h) return;
    render(w, h, elapsed, x, y, parent.dataset.sky === "draft", getHeadroom());
    if (!parent.hasAttribute("data-rendering")) parent.dataset.rendering = "webgl";
  };

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    previous = 0;
  }
  function release() {
    stop();
    context?.abort();
    context = undefined;
    render = undefined;
    parent?.removeAttribute("data-rendering");
  }
  function refresh() {
    if (!motion.matches) {
      release();
      return;
    }
    if (!active()) {
      stop();
      return;
    }
    if (render) {
      if (!frame) frame = requestAnimationFrame(tick);
      return;
    }
    if (context) return;
    const current = new AbortController();
    context = current;
    void import("./nebulaRenderer")
      .then(({ makeSkyRenderer }) => makeSkyRenderer(canvas, current.signal))
      .then((renderer) => {
        if (current.signal.aborted || !renderer) return;
        render = renderer;
        refresh();
      })
      .catch(() => {
        // CSS keeps a complete scene if the driver or chunk is unavailable.
        current.abort();
      });
  }
  function center() {
    targetX = 0;
    targetY = 0;
  }
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    refresh();
  });
  observer.observe(canvas);
  document.addEventListener("visibilitychange", refresh, options);
  motion.addEventListener("change", refresh, options);
  canvas.addEventListener(
    "webglcontextlost",
    (event) => {
      event.preventDefault();
      release();
    },
    { signal: lifecycle.signal },
  );
  canvas.addEventListener("webglcontextrestored", refresh, options);
  window.addEventListener("blur", center, options);
  document.addEventListener("pointerleave", center, options);
  window.addEventListener(
    "pointermove",
    (event) => {
      if (!render || !active() || event.pointerType === "touch") return;
      const box = canvas.getBoundingClientRect();
      if (
        event.clientX <= box.left ||
        event.clientX >= box.right ||
        event.clientY <= box.top ||
        event.clientY >= box.bottom
      ) {
        center();
        return;
      }
      targetX = (event.clientX - box.left) / box.width - 0.5;
      targetY = (event.clientY - box.top) / box.height - 0.5;
    },
    options,
  );
  return () => {
    lifecycle.abort();
    observer.disconnect();
    release();
  };
}

export function NebulaScene({ mode, draft }: { mode: Effects; draft: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const headroom = useRef(0);
  // The project name can wrap, and a growing prompt lifts the whole stack.
  // Measure only on layout changes and share the limit with the still scene.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fit the decorative planet to the remaining sky above the draft, without re-rendering the chat.
  useLayoutEffect(() => {
    if (!draft || mode === "off") return;
    const scene = canvas.current?.parentElement;
    const stack = scene?.parentElement?.querySelector("[data-chat-composer-stack]");
    if (!scene || !stack) return;
    const headline = stack.querySelector("h1") ?? stack;
    const fit = () => {
      const gap = headline.getBoundingClientRect().top - scene.getBoundingClientRect().top;
      headroom.current = Math.max(0, Math.floor(gap) - 16);
      scene.style.setProperty("--sky-headroom", `${headroom.current}px`);
    };
    fit();
    return observeResize([scene, stack, headline], fit);
  }, [draft, mode]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the canvas animation, media listeners and GPU resources only while this scene is mounted.
  useEffect(() => {
    if (mode !== "cinematic" || !canvas.current) return;
    return animate(canvas.current, () => headroom.current);
  }, [mode]);
  if (mode === "off") return null;
  return (
    <div
      aria-hidden="true"
      className="hidden"
      data-nebula={mode}
      data-sky={draft ? "draft" : "chat"}
    >
      <span data-orbit="far" />
      <span data-orbit="near" />
      <span data-orbit="planet" />
      <canvas ref={canvas} width="1" height="1" />
      <span data-orbit="stars" />
      <span data-orbit="meteor" />
      <span data-orbit="meteor" />
    </div>
  );
}
