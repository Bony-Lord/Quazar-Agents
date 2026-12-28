import * as Electron from "electron";
import { activityCopy } from "./activityOverlay.ts";
import { windowSelectionGuard } from "./activityBridge.ts";

const owners = new WeakMap<Electron.WebContents, Electron.BrowserWindow>();
export function registerWindowPickerOwner(window: Electron.BrowserWindow) {
  owners.set(window.webContents, window);
}

export function isWindowPickerOwner(contents: Electron.WebContents) {
  return owners.has(contents);
}

// Only the app's main frame and its sandboxed work panel may ask. Source names
// are used by the native menu only, never by renderer IPC, chat or telemetry.
export async function chooseWindow(
  request: Electron.DisplayMediaRequestHandlerHandlerRequest,
  trustedOrigin: (origin: string) => boolean,
): Promise<Electron.Streams> {
  const frame = request.frame;
  if (!frame || !trustedOrigin(request.securityOrigin)) return {};
  const contents = Electron.webContents.fromFrame(frame);
  const window = contents && owners.get(contents);
  if (!contents || !window) return {};
  const allowed = windowSelectionGuard();
  const valid = () =>
    allowed() &&
    !window.isDestroyed() &&
    !contents.isDestroyed() &&
    contents.mainFrame === frame &&
    !frame.detached;
  if (!valid() || !window.isFocused()) return {};
  const sources = await Electron.desktopCapturer.getSources({
    types: ["window"],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false,
  });
  if (!valid() || !window.isFocused()) return {};
  const windows = sources.filter((source) => source.id.startsWith("window:") && source.name.trim());
  if (!windows.length) return {};
  const text = activityCopy();
  return await new Promise<Electron.Streams>((resolve) => {
    const menu = Electron.Menu.buildFromTemplate([
      { label: text.choose, enabled: false },
      { type: "separator" },
      ...windows.map((source, index) => ({
        label:
          `${index + 1}. ` +
          source.name
            .replace(/[\r\n\t\u202a-\u202e\u2066-\u2069]/g, " ")
            .slice(0, 100)
            .replaceAll("&", "&&"),
        click: () => resolve(valid() ? { video: source } : {}),
      })),
      { type: "separator" },
      { label: text.cancel, click: () => resolve({}) },
    ]);
    menu.popup({ window, callback: () => resolve({}) });
  });
}
