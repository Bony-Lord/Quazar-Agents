import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import type * as Electron from "electron";
import { displayMediaRoutes } from "../window/displayMedia.ts";
import { chooseWindow, isWindowPickerOwner, registerWindowPickerOwner } from "./chooseWindow.ts";

const f = vi.hoisted(() => ({
  contents: vi.fn(),
  menu: vi.fn(),
  sources: vi.fn(),
  revision: 0,
}));
vi.mock("electron", () => ({
  Menu: { buildFromTemplate: f.menu },
  webContents: { fromFrame: f.contents },
  desktopCapturer: { getSources: f.sources },
}));
vi.mock("./activityBridge.ts", () => ({
  windowSelectionGuard: () => {
    const revision = f.revision;
    return () => revision === f.revision;
  },
}));

function fixture() {
  let dispatch!: NonNullable<Parameters<Electron.Session["setDisplayMediaRequestHandler"]>[0]>;
  const session = {
    setDisplayMediaRequestHandler: vi.fn((handler: typeof dispatch) => {
      dispatch = handler;
    }),
  } as unknown as Electron.Session;
  const frame = {} as Electron.WebFrameMain;
  const contents = { isDestroyed: () => false, mainFrame: frame };
  const host = { isDestroyed: () => false, isFocused: () => true, webContents: contents };
  registerWindowPickerOwner(host as unknown as Electron.BrowserWindow);
  f.contents.mockReset().mockReturnValue(contents);
  f.sources.mockReset().mockResolvedValue([
    { id: "screen:1", name: "Desktop" },
    { id: "window:1", name: "A&B\nEditor" },
  ]);
  f.menu.mockReset();
  const routes = displayMediaRoutes(session);
  routes.chooseWindow = (request) => chooseWindow(request, (origin) => origin === "t3code://app");
  const request = (patch: Partial<Electron.DisplayMediaRequestHandlerHandlerRequest> = {}) =>
    new Promise<Electron.Streams | null>((resolve) =>
      dispatch(
        {
          userGesture: true,
          videoRequested: true,
          audioRequested: false,
          frame,
          securityOrigin: "t3code://app",
          ...patch,
        },
        resolve,
      ),
    );
  return { request, routes, session, frame, host };
}

describe("explicit assistant window sharing", () => {
  it("does not enumerate sources for background, nested, foreign, or audio requests", async () => {
    const { request, host } = fixture();
    expect(isWindowPickerOwner(host.webContents as Electron.WebContents)).toBe(true);
    expect(isWindowPickerOwner({} as Electron.WebContents)).toBe(false);
    for (const patch of [
      { userGesture: false },
      { audioRequested: true },
      { videoRequested: false },
      { frame: null },
      { securityOrigin: "https://site.invalid" },
      { frame: {} as Electron.WebFrameMain },
    ]) {
      expect(await request(patch)).toEqual({});
    }
    host.isFocused = () => false;
    expect(await request()).toEqual({});
    f.contents.mockReturnValue({ mainFrame: host.webContents.mainFrame });
    expect(await request()).toEqual({});
    expect(f.sources).not.toHaveBeenCalled();
  });

  it("offers only windows and cannot grant a choice after Escape or cancellation", async () => {
    const { request } = fixture();
    let clicked = false;
    let cancel = true;
    f.menu.mockImplementation((items: Electron.MenuItemConstructorOptions[]) => ({
      popup: ({ callback }: { callback: () => void }) => {
        if (!cancel) {
          if (!clicked) f.revision++;
          clicked = true;
          const choose = items[2]!.click as () => void;
          choose();
        }
        callback();
      },
    }));
    expect(await request()).toEqual({});
    cancel = false;
    expect(await request()).toEqual({});
    expect(await request()).toEqual({ video: { id: "window:1", name: "A&B\nEditor" } });
    expect(f.menu.mock.calls[0]![0].map((item: { label?: string }) => item.label)).toContain(
      "1. A&&B Editor",
    );
    expect(f.menu.mock.calls[0]![0]).toHaveLength(5);
    expect(f.sources).toHaveBeenCalledWith({
      types: ["window"],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    });
  });

  it("keeps the tab recorder isolated and rejects simultaneous window pickers", async () => {
    const { session, request, frame, routes } = fixture();
    expect(displayMediaRoutes(session)).toBe(routes);
    expect(session.setDisplayMediaRequestHandler).toHaveBeenCalledOnce();
    routes.recording = () => ({ video: frame });
    expect(await request({ userGesture: false })).toEqual({ video: frame });
    routes.recording = () => ({});
    expect(await request()).toEqual({});
    expect(f.sources).not.toHaveBeenCalled();
    routes.recording = () => undefined;
    let finish!: () => void;
    f.menu.mockReturnValue({
      popup: ({ callback }: { callback: () => void }) => {
        finish = callback;
      },
    });
    const pending = request();
    expect(await request()).toEqual({});
    expect(f.sources).toHaveBeenCalledOnce();
    finish();
    expect(await pending).toEqual({});
  });
});
