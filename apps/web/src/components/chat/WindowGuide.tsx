import { CameraIcon, MonitorUpIcon, XIcon } from "lucide-react";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { UploadChatImageAttachment } from "@t3tools/contracts";
import { useStableCallback } from "../../hooks/useStableCallback";
import { observeWindow, windowRegions, windowStill, type WindowChange } from "./windowGuide.logic";

type Props = {
  ref: Ref<{ stop: () => void }>;
  ru: boolean;
  sending: boolean;
  frame: UploadChatImageAttachment | null;
  onFrame: (frame: UploadChatImageAttachment | null) => void;
};

export function WindowGuide({ ref, ru, sending, frame, onFrame }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const session = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<"off" | "selecting" | "live" | "failed">("off");
  const [area, setArea] = useState<WindowChange | null>(null);
  const [snapshotFailed, setSnapshotFailed] = useState(false);
  const stop = useStableCallback((failed = false) => {
    session.current?.abort();
    session.current = null;
    onFrame(null);
    setArea(null);
    setSnapshotFailed(false);
    setPhase(failed ? "failed" : "off");
  });
  useImperativeHandle(ref, () => ({ stop }), [stop]);
  // The same component lives in both the main window and a portal. Bind
  // visibility, Escape and media requests to the actual owning document.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release live tracks and document listeners on pause, unmount or a portal change.
  useLayoutEffect(() => {
    const doc = video.current?.ownerDocument;
    if (!doc) return;
    const visibility = () => {
      if (doc.hidden && session.current) stop();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && session.current) stop();
    };
    const close = () => stop();
    doc.addEventListener("visibilitychange", visibility);
    doc.addEventListener("keydown", escape, true);
    doc.defaultView?.addEventListener("pagehide", close);
    return () => {
      doc.removeEventListener("visibilitychange", visibility);
      doc.removeEventListener("keydown", escape, true);
      doc.defaultView?.removeEventListener("pagehide", close);
      session.current?.abort();
      session.current = null;
      onFrame(null);
    };
  }, [stop, onFrame]);

  const start = async () => {
    const target = video.current;
    if (!target || session.current) return;
    const owner = target.ownerDocument.defaultView;
    if (!owner || target.ownerDocument.hidden) return;
    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;
    setPhase("selecting");
    try {
      const stream = await owner.navigator.mediaDevices.getDisplayMedia({
        video: { width: { max: 1440 }, height: { max: 1080 }, frameRate: { ideal: 8, max: 10 } },
        audio: false,
      });
      const tracks = stream.getTracks();
      const release = () => {
        for (const track of tracks) track.stop();
      };
      // The chooser may finish after a pause, thread switch or unmount.
      if (signal.aborted) {
        release();
        return;
      }
      const track = stream.getVideoTracks()[0];
      const surface = track?.getSettings().displaySurface;
      if (
        !track ||
        track.readyState !== "live" ||
        tracks.length !== 1 ||
        (surface && surface !== "window")
      ) {
        release();
        stop(true);
        return;
      }
      let cancelSample: (() => void) | undefined;
      let fade: number | undefined;
      const startup = owner.setTimeout(() => stop(true), 8000);
      signal.addEventListener(
        "abort",
        () => {
          owner.clearTimeout(startup);
          cancelSample?.();
          owner.clearTimeout(fade);
          target.srcObject = null;
          release();
        },
        { once: true },
      );
      track.addEventListener("ended", () => stop(), { signal });
      target.srcObject = stream;
      await target.play();
      owner.clearTimeout(startup);
      if (signal.aborted) return;
      cancelSample = observeWindow(
        target,
        (change) => {
          setArea(change);
          owner.clearTimeout(fade);
          fade = owner.setTimeout(() => setArea(null), 1500);
        },
        () => stop(true),
      );
      // The first sample is synchronous and may already have stopped the stream.
      if (signal.aborted) {
        cancelSample();
        return;
      }
      setPhase("live");
    } catch (error) {
      if (!signal.aborted) stop((error as Error)?.name !== "AbortError");
    }
  };
  const live = phase === "live";
  const selecting = phase === "selecting";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the live preview and frame controls in view while the draft stays pinned.
  useLayoutEffect(() => {
    if (!live) return;
    const surface = video.current?.closest<HTMLElement>("[data-window-guide]");
    const body = surface?.closest<HTMLElement>("[data-guide-body]");
    if (surface && body) {
      body.scrollTop += surface.getBoundingClientRect().top - body.getBoundingClientRect().top;
    }
  }, [live]);
  const location = area ? windowRegions[ru ? "ru" : "en"][area.region] : null;
  return (
    <section
      data-window-guide={phase}
      className="shrink-0 rounded-xl border border-border bg-background/80 px-2.5 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        {live || selecting ? (
          <>
            <span className="inline-flex items-center gap-1.5 font-medium">
              <span className="size-1.5 rounded-full bg-success" />
              {live
                ? ru
                  ? "Окно · локально"
                  : "Window · local"
                : ru
                  ? "Выбери окно…"
                  : "Choose a window…"}
            </span>
            <button
              type="button"
              className="rounded-md px-2 py-1 text-destructive hover:bg-destructive/10"
              onClick={() => stop()}
            >
              {ru ? "Закрыть просмотр" : "Stop preview"}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md py-1 text-left font-medium hover:text-primary"
            onClick={() => void start()}
          >
            <MonitorUpIcon size={15} />
            {ru ? "Показать одно окно" : "Preview one window"}
          </button>
        )}
      </div>
      <div className={live ? "mt-1 flex justify-center" : "hidden"}>
        <div className="relative min-w-0 overflow-hidden rounded-md">
          <video
            ref={video}
            className={frame ? "block max-h-20 max-w-full" : "block max-h-28 max-w-full"}
            muted
            playsInline
            aria-label={ru ? "Выбранное окно" : "Selected window"}
          />
          {area ? (
            <span
              data-changed-region={area.region}
              aria-hidden="true"
              className="pointer-events-none absolute rounded border-2 border-warning bg-warning/10 ring-1 ring-foreground/50"
              style={{
                left: area.left * 100 + "%",
                top: area.top * 100 + "%",
                width: area.width * 100 + "%",
                height: area.height * 100 + "%",
              }}
            />
          ) : null}
        </div>
      </div>
      {live ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-1">
          <span className="text-2xs text-muted-foreground" data-window-hint="">
            {location
              ? ru
                ? "Изменения " + location
                : "Changed · " + location
              : ru
                ? "Нет изменений"
                : "No changes"}
          </span>
          <button
            type="button"
            className="flex items-center gap-1 rounded-md bg-muted px-2 py-1.5 font-medium hover:bg-accent disabled:opacity-50"
            disabled={sending}
            onClick={() => {
              try {
                if (!video.current || !session.current) return;
                onFrame(windowStill(video.current));
                setSnapshotFailed(false);
              } catch {
                onFrame(null);
                setSnapshotFailed(true);
              }
            }}
          >
            <CameraIcon size={13} />
            {frame
              ? ru
                ? "Заменить кадр"
                : "Replace frame"
              : ru
                ? "Прикрепить кадр"
                : "Attach frame"}
          </button>
        </div>
      ) : null}
      {frame && live ? (
        <div className="mt-2 flex items-center gap-2 rounded-md bg-muted p-1.5">
          <img
            className="max-h-16 w-20 object-contain"
            src={frame.dataUrl}
            alt={ru ? "Кадр в черновике" : "Frame in draft"}
          />
          <span className="min-w-0 flex-1 text-2xs">
            {ru
              ? "Этот кадр получит модель при отправке сообщения."
              : "This frame will go to the model when you send the message."}
          </span>
          <button
            type="button"
            className="shrink-0 p-1"
            aria-label={ru ? "Убрать кадр" : "Remove frame"}
            onClick={() => onFrame(null)}
          >
            <XIcon size={14} />
          </button>
        </div>
      ) : (
        <p className="mt-1 text-2xs leading-snug text-muted-foreground">
          {ru
            ? "Без записи и звука. Модель увидит только кадр, который ты прикрепишь и отправишь."
            : "No recording or audio. The model sees only a frame you attach and send."}
        </p>
      )}
      {phase === "failed" || snapshotFailed ? (
        <p role="alert" className="mt-1 text-destructive">
          {snapshotFailed
            ? ru
              ? "Не удалось получить кадр. Повтори попытку."
              : "Could not capture the frame. Try again."
            : ru
              ? "Просмотр не начался. Выбери окно ещё раз и проверь доступ к экрану."
              : "Preview unavailable. Choose a window again and check screen permissions."}
        </p>
      ) : null}
    </section>
  );
}
