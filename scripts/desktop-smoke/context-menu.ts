// @effect-diagnostics globalTimers:off -- The timeout runs inside Electron's main process.
import type { ElectronApplication, Locator } from "playwright-core";

// Inspect only the menu opened for this fixture. Dismiss without executing
// commands or changing the machine's clipboard, even on a failed assertion.
export async function checkNativeMenu(
  app: ElectronApplication,
  target: Locator,
  labels: string[],
  timeout: number,
) {
  const fixture = await app.evaluateHandle(({ Menu }) => {
    const saved = Menu.prototype.popup;
    const opened = Promise.withResolvers<string[]>();
    Menu.prototype.popup = function (options) {
      opened.resolve(this.items.map((item) => item.label).filter(Boolean));
      options?.callback?.();
    };
    return {
      opened: opened.promise,
      restore() {
        Menu.prototype.popup = saved;
      },
    };
  });
  try {
    await target.click({ button: "right", timeout });
    const actual = await fixture.evaluate(async ({ opened }, ms) => {
      const expired = Promise.withResolvers<string[]>();
      const timer = setTimeout(() => expired.resolve([]), ms);
      try {
        return await Promise.race([opened, expired.promise]);
      } finally {
        clearTimeout(timer);
      }
    }, timeout);
    const missing = labels.filter((label) => !actual.includes(label));
    if (missing.length) throw new Error(`Missing native actions: ${missing.join(", ")}`);
  } finally {
    await fixture.evaluate(({ restore }) => restore());
    await fixture.dispose();
  }
}
