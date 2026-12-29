import {
  GripHorizontalIcon,
  Maximize2Icon,
  MinusIcon,
  PanelTopOpenIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { isElectron } from "../../env.ts";
import { preferenceKeys } from "../../lib/qagentsPreferences";
import { createPortal } from "react-dom";
import { panelBounds, type PanelBounds } from "./workPanel.logic";

const layoutKey = preferenceKeys.panelLayout;
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
function savedBounds() {
  try {
    return panelBounds(
      viewport(),
      JSON.parse(window.localStorage.getItem(layoutKey) ?? "{}") as PanelBounds,
    );
  } catch {
    return panelBounds(viewport());
  }
}

export function WorkPanelFrame({
  title,
  ru,
  children,
  onClose,
  summary,
  active,
}: {
  title: string;
  ru: boolean;
  children: ReactNode;
  onClose: () => void;
  summary: string;
  active: boolean;
}) {
  const [bounds, setBounds] = useState(savedBounds);
  const [small, setSmall] = useState(false);
  const drag = useRef<{
    mode: "move" | "size";
    x: number;
    y: number;
    rect: PanelBounds;
    pointerId: number;
  } | null>(null);
  const [host, setHost] = useState<Window | null>(null);
  const pip = (
    window as Window & {
      documentPictureInPicture?: {
        requestWindow: (options: { width: number; height: number }) => Promise<Window>;
      };
    }
  ).documentPictureInPicture;
  const [error, setError] = useState(false);
  // Keep the panel inside the viewport when the browser window changes size.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes the panel with the window resize event
  useEffect(() => {
    const resize = () => setBounds((old) => panelBounds(viewport(), old));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  // Release the picture-in-picture window when its document is hidden or the component unmounts.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes the React resource lifetime with the external window
  useEffect(() => {
    if (!host) return;
    const onPageHide = () => setHost(null);
    host.addEventListener("pagehide", onPageHide);
    return () => {
      host.removeEventListener("pagehide", onPageHide);
      if (!host.closed) host.close();
    };
  }, [host]);
  // Keep the picture-in-picture document's theme and language synchronized with the main document.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes an external document through a MutationObserver
  useEffect(() => {
    if (!host) return;
    const copyTheme = () => {
      const root = host.document.documentElement;
      root.setAttribute("class", document.documentElement.className);
      root.setAttribute("style", document.documentElement.style.cssText);
      const { themeId } = document.documentElement.dataset;
      if (themeId) root.setAttribute("data-theme-id", themeId);
      else root.toggleAttribute("data-theme-id", false);
      root.setAttribute("lang", document.documentElement.lang);
      const heading = host.document.querySelector("title");
      if (heading) heading.replaceChildren(title);
    };
    copyTheme();
    const observer = new MutationObserver(copyTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme-id", "lang"],
    });
    return () => observer.disconnect();
  }, [host, title]);

  const pop = async () => {
    if (host) {
      setHost(null);
      return;
    }
    if (!isElectron && !pip) return;
    setError(false);
    try {
      const win = isElectron
        ? window.open(
            "about:blank",
            "qagents-work-panel",
            "popup,width=" + Math.round(bounds.width) + ",height=" + Math.round(bounds.height),
          )
        : await pip?.requestWindow({ width: bounds.width, height: bounds.height });
      if (!win) {
        setError(true);
        return;
      }
      win.document.title = title;
      for (const node of document.querySelectorAll('style, link[rel="stylesheet"]'))
        win.document.head.appendChild(node.cloneNode(true));
      setSmall(false);
      setHost(win);
    } catch {
      setError(true);
    }
  };

  const update = (next: PanelBounds, save: boolean) => {
    const clamped = panelBounds(viewport(), next);
    setBounds(clamped);
    if (save) {
      try {
        window.localStorage.setItem(layoutKey, JSON.stringify(clamped));
      } catch {
        /* Optional. */
      }
    }
  };
  const handlers = (mode: "move" | "size") => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (host || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        mode,
        x: event.clientX,
        y: event.clientY,
        rect: bounds,
        pointerId: event.pointerId,
      };
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      const start = drag.current;
      if (!start || start.pointerId !== event.pointerId) return;
      const dx = event.clientX - start.x,
        dy = event.clientY - start.y;
      update(
        start.mode === "move"
          ? { ...start.rect, x: start.rect.x + dx, y: start.rect.y + dy }
          : { ...start.rect, width: start.rect.width + dx, height: start.rect.height + dy },
        false,
      );
    },
    onLostPointerCapture: () => {
      drag.current = null;
      update(bounds, true);
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (host || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 40 : 10;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      update(
        mode === "move"
          ? { ...bounds, x: bounds.x + dx, y: bounds.y + dy }
          : { ...bounds, width: bounds.width + dx, height: bounds.height + dy },
        true,
      );
    },
  });
  const buttonTitle = small ? (ru ? "Развернуть" : "Expand") : ru ? "Свернуть" : "Minimize";
  const windowTitle = host
    ? ru
      ? "Встроить в чат"
      : "Dock in chat"
    : ru
      ? "Открыть поверх окон"
      : "Open always on top";
  return createPortal(
    <section
      role="dialog"
      aria-label={title}
      data-work-part="window"
      data-compact={small ? "true" : "false"}
      data-popout={!!host}
      data-active={active}
      style={
        host
          ? { inset: 0, width: "100%", height: "100%" }
          : {
              left: bounds.x,
              top: bounds.y,
              width: bounds.width,
              height: small ? "auto" : bounds.height,
            }
      }
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.defaultPrevented) onClose();
      }}
    >
      <div data-work-part="title">
        <button
          type="button"
          data-work-part="move"
          {...handlers("move")}
          aria-description={ru ? "Переместить окно стрелками или мышью" : "Drag or use arrows"}
          onDoubleClick={() => update(panelBounds(viewport()), true)}
        >
          <GripHorizontalIcon size={16} />
          <span className="truncate">{title}</span>
        </button>
        {small ? <span data-work-part="summary">{summary}</span> : null}
        {(isElectron || pip) && !small ? (
          <button
            data-work-part="icon"
            type="button"
            aria-label={windowTitle}
            onClick={() => void pop()}
          >
            <PanelTopOpenIcon size={14} />
          </button>
        ) : null}
        {!host ? (
          <button
            data-work-part="icon"
            type="button"
            aria-label={buttonTitle}
            onClick={() => setSmall((value) => !value)}
          >
            {small ? <Maximize2Icon size={13} /> : <MinusIcon size={15} />}
          </button>
        ) : null}
        <button
          type="button"
          data-work-part="icon"
          aria-label={ru ? "Закрыть окно" : "Close window"}
          onClick={onClose}
        >
          <XIcon size={15} />
        </button>
      </div>
      {!small && error ? (
        <div role="alert" className="px-4 text-xs text-destructive">
          {ru
            ? "Отдельное окно недоступно в этом приложении"
            : "A separate window is unavailable in this client."}
        </div>
      ) : null}
      {!small ? children : null}
      {!small && !host ? (
        <button
          type="button"
          data-work-part="resize"
          {...handlers("size")}
          aria-label={ru ? "Изменить размер окна" : "Resize window"}
        />
      ) : null}
    </section>,
    host?.document.body ?? document.body,
  );
}
