import type { UploadChatImageAttachment } from "@t3tools/contracts";

const width = 80;
const height = 48;
const cells = width * height;
const hintIntervalMs = 225;

export interface WindowChange {
  left: number;
  top: number;
  width: number;
  height: number;
  // Nine grid regions followed by whole-window changes.
  region: number;
}

// Video resampling can change a few distant edges even when one button
// changed. Trim sparse tails independently, then pad the visible outline.
function changeBounds(histogram: Uint16Array, count: number) {
  let first = 0;
  let last = histogram.length - 1;
  let left = Math.floor(count * 0.12);
  let right = left;
  while (left >= histogram[first]!) left -= histogram[first++]!;
  while (right >= histogram[last]!) right -= histogram[last--]!;
  const pad = Math.ceil((last - first + 1) * 0.16);
  return [Math.max(0, first - pad), Math.min(histogram.length - 1, last + pad)] as const;
}

export function changedArea(
  previous: Uint8ClampedArray,
  current: Uint8ClampedArray,
  columns = new Uint16Array(width),
  rows = new Uint16Array(height),
): WindowChange | null {
  if (
    previous.length !== cells * 4 ||
    current.length !== previous.length ||
    columns.length !== width ||
    rows.length !== height
  )
    return null;
  columns.fill(0);
  rows.fill(0);
  let count = 0;
  for (let i = 0; i < cells; i++) {
    const p = i * 4;
    const delta =
      Math.abs(previous[p]! - current[p]!) +
      Math.abs(previous[p + 1]! - current[p + 1]!) +
      Math.abs(previous[p + 2]! - current[p + 2]!);
    if (delta < 90) continue;
    const x = i % width,
      y = Math.floor(i / width);
    columns[x]!++;
    rows[y]!++;
    count++;
  }
  if (count < 5) return null;
  const [minX, maxX] = changeBounds(columns, count);
  const [minY, maxY] = changeBounds(rows, count);
  const col = Math.floor(((minX + maxX + 1) * 1.5) / width);
  const row = Math.floor(((minY + maxY + 1) * 1.5) / height);
  return {
    left: minX / width,
    top: minY / height,
    width: (maxX - minX + 1) / width,
    height: (maxY - minY + 1) / height,
    region: count > cells * 0.4 ? 9 : row * 3 + col,
  };
}

export const windowRegions = {
  ru: [
    "слева вверху",
    "вверху",
    "справа вверху",
    "слева",
    "в центре",
    "справа",
    "слева внизу",
    "внизу",
    "справа внизу",
    "во всём окне",
  ],
  en: [
    "top left",
    "top",
    "top right",
    "left",
    "center",
    "right",
    "bottom left",
    "bottom",
    "bottom right",
    "whole window",
  ],
};

// Only two tiny samples are needed. No polling, OCR, file writes or network.
export function observeWindow(
  video: HTMLVideoElement,
  onChange: (area: WindowChange) => void,
  onError: () => void,
  onSceneChange?: () => void,
) {
  const canvas = video.ownerDocument.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true, alpha: false });
  if (!context) throw new Error("Missing window sampler");
  const owner = video.ownerDocument.defaultView;
  if (!owner) throw new Error("Missing preview window");
  const columns = new Uint16Array(width);
  const rows = new Uint16Array(height);
  let previous: Uint8ClampedArray | undefined;
  let lastPaint = -Infinity;
  let handle: number | undefined;
  let pending: WindowChange | undefined;
  let timer: number | undefined;
  let stopped = false;
  const paint = () => {
    timer = undefined;
    if (stopped || !pending) return;
    lastPaint = owner.performance.now();
    const change = pending;
    pending = undefined;
    onChange(change);
  };
  const sample = () => {
    if (stopped) return;
    try {
      if (video.videoWidth && video.videoHeight) {
        context.drawImage(video, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        const area = previous && changedArea(previous, pixels, columns, rows);
        previous = pixels;
        // Retain just the newest bounds. A static desktop may never send
        // another frame after a rapid change, so flush on a one-shot timer.
        if (area) {
          // A clock or caret may merit an outline, but not a fresh model call.
          if (onSceneChange && columns.reduce((n, value) => n + value, 0) >= 64) {
            onSceneChange();
          }
          pending = area;
          if (timer === undefined) {
            const delay = lastPaint + hintIntervalMs - owner.performance.now();
            if (delay <= 0) paint();
            else timer = owner.setTimeout(paint, delay);
          }
        }
      }
      if (!stopped) handle = video.requestVideoFrameCallback(sample);
    } catch {
      onError();
    }
  };
  // A static window may not produce another frame until its first change.
  sample();
  return () => {
    stopped = true;
    owner.clearTimeout(timer);
    pending = undefined;
    if (handle !== undefined) video.cancelVideoFrameCallback(handle);
    previous = undefined;
    canvas.width = 0;
  };
}

export function windowStill(video: HTMLVideoElement, edge = 1440): UploadChatImageAttachment {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h || video.readyState < 2) throw new Error("No current frame");
  const scale = Math.min(1, edge / Math.max(w, h));
  const canvas = video.ownerDocument.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Missing frame canvas");
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
  canvas.width = 0;
  const prefix = "data:image/jpeg;base64,";
  if (!dataUrl.startsWith(prefix)) throw new Error("No JPEG encoder");
  const padding = dataUrl.endsWith("==") ? 2 : dataUrl.endsWith("=") ? 1 : 0;
  return {
    type: "image",
    name: "window.jpg",
    mimeType: "image/jpeg",
    sizeBytes: ((dataUrl.length - prefix.length) * 3) / 4 - padding,
    dataUrl,
  };
}
