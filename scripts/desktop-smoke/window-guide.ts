// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Playwright runs the menu timeout inside Electron without the test runner's imports.
import type { ElectronApplication, Locator, Page } from "playwright-core";

// Exercise Chromium's real user-gesture and frame checks. Substitute only
// the list of sources, then dismiss the menu without granting access.
async function checkPicker(app: ElectronApplication, button: Locator) {
  const fixture = await app.evaluateHandle(({ desktopCapturer, Menu }) => {
    const saved = desktopCapturer.getSources;
    const popup = Menu.prototype.popup;
    const name = "Synthetic preview source";
    const opened = Promise.withResolvers<void>();
    const state = {
      opened: opened.promise,
      requested: false,
      shown: false,
      restore() {
        desktopCapturer.getSources = saved;
        Menu.prototype.popup = popup;
      },
    };
    desktopCapturer.getSources = async (options) => {
      state.requested =
        options.types.length === 1 &&
        options.types[0] === "window" &&
        options.thumbnailSize?.width === 0 &&
        options.thumbnailSize.height === 0 &&
        options.fetchWindowIcons === false;
      return [{ id: "window:0:0", name } as Awaited<ReturnType<typeof saved>>[number]];
    };
    Menu.prototype.popup = function (options) {
      if (!this.items.some((item) => item.label === "1. " + name)) return popup.call(this, options);
      state.shown = true;
      opened.resolve();
      options?.callback?.();
    };
    return state;
  });
  try {
    await button.click();
    // The trigger can still be visible while the renderer dispatches the
    // request. Wait for the native callback before checking cancellation.
    const result = await fixture.evaluate(async (state) => {
      const timeout = Promise.withResolvers<void>();
      const timer = setTimeout(timeout.resolve, 8000);
      try {
        await Promise.race([state.opened, timeout.promise]);
        return { requested: state.requested, shown: state.shown };
      } finally {
        clearTimeout(timer);
      }
    });
    if (!result.requested || !result.shown) {
      const pageState = await button.page().evaluate(() => ({
        focused: document.hasFocus(),
        visibility: document.visibilityState,
        phase: document.querySelector("[data-window-guide]")?.getAttribute("data-window-guide"),
      }));
      throw new Error("Missing native picker " + JSON.stringify({ ...result, ...pageState }));
    }
    await button.waitFor({ timeout: 8000 });
  } finally {
    await fixture.evaluate((state) => state.restore());
    await fixture.dispose();
  }
}

// Use a generated canvas, never the tester's screen, microphone or windows.
// Include capture cadence, sampling and the React commit in the delay.
export async function checkWindowGuide(app: ElectronApplication, page: Page, screenshot: string) {
  const panel = page.getByRole("dialog", {
    name: /^(Goal registry|Реестр целей|Assistant|Ассистент)$/,
  });
  if (!(await panel.isVisible())) await page.locator('[data-work-part="trigger"]').first().click();
  await panel.getByRole("button", { name: /^(Assistant|Ассистент)$/ }).click();
  const preview = panel.getByRole("button", { name: /^(Preview one window|Показать одно окно)$/ });
  await preview.waitFor({ timeout: 8000 });
  await checkPicker(app, preview);
  await page.evaluate(() => {
    const source = document.createElement("canvas");
    source.width = 480;
    source.height = 270;
    const context = source.getContext("2d")!;
    context.fillStyle = "#182337";
    context.fillRect(0, 0, 480, 270);
    for (let i = 0; i < 5; i++) {
      context.fillStyle = i === 1 ? "#647ec3" : "#374c73";
      context.fillRect(16, 20 + i * 50, 100, 30);
      context.fillStyle = "#526381";
      context.fillRect(140, 24 + i * 50, 180 - i * 16, 16);
    }
    const stream = source.captureStream(10);
    Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
      configurable: true,
      value: async () => stream,
    });
    Reflect.set(document, "mtGuideFixture", { stream, context });
  });
  try {
    await preview.click();
    const attach = panel.getByRole("button", { name: /^(Attach frame|Прикрепить кадр)$/ });
    await attach.waitFor({ timeout: 10000 });
    const delays = await page.evaluate(async () => {
      const fixture = Reflect.get(document, "mtGuideFixture") as {
        context: CanvasRenderingContext2D;
      };
      const root = document.querySelector("[data-window-guide]")!;
      const delays: number[] = [];
      for (let i = 0; i < 7; i++) {
        await new Promise<void>((done) => window.setTimeout(done, 340));
        const start = performance.now();
        const index = i % 2 === 0 ? 2 : 8;
        fixture.context.fillStyle = i % 4 < 2 ? "#32e3d5" : "#182337";
        fixture.context.fillRect(360, index === 2 ? 16 : 194, 100, 60);
        const changes: string[] = [];
        await new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            observer.disconnect();
            const video = root.querySelector("video")!;
            const stats = video.getVideoPlaybackQuality();
            reject(
              new Error(
                "No matching change hint for " +
                  index +
                  " on pass " +
                  i +
                  ", hints " +
                  changes.join(",") +
                  ", frames " +
                  stats.totalVideoFrames +
                  ", state " +
                  video.readyState +
                  ", hidden " +
                  document.hidden,
              ),
            );
          }, 3000);
          const observer = new MutationObserver(() => {
            changes.push(
              root.querySelector("[data-changed-region]")?.getAttribute("data-changed-region") ??
                "-",
            );
            if (!root.querySelector('[data-changed-region="' + index + '"]')) return;
            window.clearTimeout(timer);
            observer.disconnect();
            resolve();
          });
          observer.observe(root, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["data-changed-region"],
          });
        });
        delays.push(Math.round(performance.now() - start));
      }
      return delays;
    });
    await attach.click();
    await panel.getByRole("img", { name: /Frame in draft|Кадр в черновике/ }).waitFor();
    await page.screenshot({ path: screenshot });
    const guide = panel.locator("[data-window-guide]");
    if (!(await guide.evaluate((root) => root.scrollWidth <= root.clientWidth + 1)))
      throw new Error("Window preview overflows the guide");
    await panel.getByRole("button", { name: /^(Pause PC|Пауза ПК)$/ }).click();
    await guide.waitFor({ state: "detached" });
    const stopped = await page.evaluate(() => {
      const fixture = Reflect.get(document, "mtGuideFixture") as { stream: MediaStream };
      return fixture.stream.getTracks().every((track) => track.readyState === "ended");
    });
    if (!stopped) throw new Error("The video track survived pause");
    await panel.getByRole("button", { name: /^(Resume PC|Снять паузу ПК)$/ }).click();
    await preview.waitFor();
    if (
      await panel.locator("video").evaluate((v) => v instanceof HTMLVideoElement && !!v.srcObject)
    )
      throw new Error("Unexpected automatic restart");
    await panel.getByRole("button", { name: /^(Goals|Цели)$/ }).click();
    await page.keyboard.press("Escape");
    return delays;
  } finally {
    await page.evaluate(() => {
      const fixture = Reflect.get(document, "mtGuideFixture") as { stream: MediaStream };
      for (const track of fixture.stream.getTracks()) track.stop();
      Reflect.deleteProperty(document, "mtGuideFixture");
      Reflect.deleteProperty(navigator.mediaDevices, "getDisplayMedia");
    });
  }
}
