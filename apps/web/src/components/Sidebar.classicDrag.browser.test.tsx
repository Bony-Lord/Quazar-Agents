import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("drags a thread in the classic sidebar without opening the folder drop overlay", async () => {
  await page.viewport(1400, 900);
  const [first, second] = [threadWithHistory("visible", 1), threadWithHistory("movable", 1)];
  using _environment = installFakeEnvironment([first, second]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: false,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const row = page.getByTestId("sidebar-row-card").filter({ hasText: second.title });
  await expect.element(row).toBeVisible();
  const pointer = (type: string, x: number, y: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
    });
  using _release = {
    [Symbol.dispose]: () => document.dispatchEvent(pointer("pointerup", -100, 100)),
  };
  // The shift guard drops presses on newly positioned rows. Wait only for a
  // press that actually reached the row, then perform exactly one drag.
  const pressed = vi.fn();
  await vi.waitFor(
    async () => {
      const element = row.element();
      const bounds = element.getBoundingClientRect();
      element.addEventListener("pointerdown", pressed, { capture: true, once: true });
      await act(() => {
        element.dispatchEvent(pointer("pointerdown", bounds.x + 10, bounds.y + 10));
        if (pressed.mock.calls.length) {
          document.dispatchEvent(pointer("pointermove", bounds.x + 30, bounds.y + 10));
        } else {
          element.dispatchEvent(pointer("pointercancel", bounds.x + 10, bounds.y + 10));
        }
      });
      element.removeEventListener("pointerdown", pressed, true);
      expect(pressed).toHaveBeenCalledOnce();
    },
    { timeout: 2500 },
  );
  await vi.waitFor(() => {
    expect(row.element().closest("li")?.className).toContain("z-20");
  });
  expect(document.body.textContent).not.toContain("Drag to a folder");
  expect(document.querySelectorAll("[data-folder-target]")).toHaveLength(0);
});
