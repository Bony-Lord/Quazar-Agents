import { useLayoutEffect, useRef } from "react";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { observeResize } from "../../lib/observeResize";
import { skyMap } from "./nebulaJourney.logic";
import { attachSky } from "./nebulaSurface";

export function NebulaScene({
  mode,
  draft,
  threadKey,
  scene,
}: {
  mode: UnifiedSettings["nebulaEffects"];
  draft: boolean;
  threadKey: string;
  scene: UnifiedSettings["nebulaScene"];
}) {
  const host = useRef<HTMLDivElement>(null);
  const { seed, style } = skyMap(threadKey, scene);
  const headroom = useRef(0);
  // The project name can wrap, and a growing prompt lifts the whole stack.
  // Measure only on layout changes and share the limit with the still scene.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fit the decorative planet to the remaining sky above the draft, without re-rendering the chat.
  useLayoutEffect(() => {
    if (!draft || mode === "off") return;
    const scene = host.current;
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
  useLayoutEffect(() => {
    const root = host.current;
    if (mode === "off" || !root) return;
    return attachSky(root, { seed, style }, draft, mode === "cinematic", () => headroom.current);
  }, [mode, draft, seed, style]);
  if (mode === "off") return null;
  return (
    <div
      aria-hidden="true"
      className="hidden"
      ref={host}
      data-nebula={mode}
      data-scene={style}
      data-sky={draft ? "draft" : "chat"}
    >
      <span data-orbit="far" />
      <span data-orbit="near" />
      {draft ? (
        <span data-orbit="planet" />
      ) : (
        <span data-orbit="voyage">
          <span data-world="" />
          <span data-world="" />
          <span data-world="" />
          <span data-world="" />
        </span>
      )}
      <span data-surface="" />
      <span data-orbit="stars" />
      <span data-orbit="meteor" />
      <span data-orbit="meteor" />
    </div>
  );
}
