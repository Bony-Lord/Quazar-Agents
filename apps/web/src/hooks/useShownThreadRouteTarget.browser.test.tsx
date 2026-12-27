import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import {
  startMainAppLocationTracking,
  useCloseAppModal,
} from "../components/sidebar/mainAppLocation";
import { useShownThreadRouteTarget } from "./useShownThreadRouteTarget";

function ShownThread() {
  const { shownTarget } = useShownThreadRouteTarget();
  const closeModal = useCloseAppModal();
  const label =
    shownTarget === null
      ? "none"
      : shownTarget.kind === "server"
        ? shownTarget.threadRef.threadId
        : shownTarget.draftId;
  return (
    <>
      <output>{label}</output>
      <button type="button" onClick={() => void closeModal()}>
        Close
      </button>
      <Outlet />
    </>
  );
}

function createAppRouter(initialPath: string) {
  const rootRoute = createRootRoute({ component: ShownThread });
  const threadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "$environmentId/$threadId",
  });
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "settings" });
  const draftRoute = createRoute({ getParentRoute: () => rootRoute, path: "draft/$draftId" });
  const settingsGeneralRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: "general",
  });
  const usageRoute = createRoute({ getParentRoute: () => rootRoute, path: "usage" });
  const newRoute = createRoute({ getParentRoute: () => rootRoute, path: "new" });
  return createRouter({
    routeTree: rootRoute.addChildren([
      threadRoute,
      draftRoute,
      settingsRoute.addChildren([settingsGeneralRoute]),
      usageRoute,
      newRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

describe("useShownThreadRouteTarget", () => {
  it.each([
    ["/env-1/import%3Acodex%3Aone", "import:codex:one"],
    ["/draft/unsent", "unsent"],
  ])(
    "returns to %s after reloading the modal, then clears the return address",
    async (path, label) => {
      {
        const router = createAppRouter(path);
        await router.load();
        using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
        // Use the real route params and a fresh router for each document.
        await using screen = await render(<RouterProvider router={router} />, { router: false });
        await expect.element(screen.getByRole("status")).toHaveTextContent(label);
        await act(() => router.navigate({ to: "/settings/general" }));
        await vi.waitFor(() =>
          expect(router.state.resolvedLocation?.pathname).toBe("/settings/general"),
        );
      }
      {
        const router = createAppRouter("/settings/general");
        await router.load();
        using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
        // Closing after a reload must work even with no previous history entry.
        await using screen = await render(<RouterProvider router={router} />, { router: false });
        await expect.element(screen.getByRole("status")).toHaveTextContent(label);
        await userEvent.click(screen.getByRole("button", { name: "Close" }));
        await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe(path));
      }
      const router = createAppRouter("/usage");
      await router.load();
      using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
      // A direct link in a new document must not resurrect the previous conversation.
      await using screen = await render(<RouterProvider router={router} />, { router: false });
      await expect.element(screen.getByRole("status")).toHaveTextContent("none");
    },
  );

  it("keeps the thread that opened Settings or Usage shown until the user leaves for another page", async () => {
    const router = createAppRouter("/env-1/thread-a");
    await router.load();
    // The hook reads thread params and modal paths from real routes, which the default router lacks.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    const shown = screen.getByRole("status");
    await expect.element(shown).toHaveTextContent("thread-a");

    await act(() => router.navigate({ to: "/settings/general" }));
    await expect.element(shown).toHaveTextContent("thread-a");

    await act(() => router.navigate({ to: "/usage" }));
    await expect.element(shown).toHaveTextContent("thread-a");

    await act(() => router.navigate({ href: "/env-1/thread-b" }));
    await expect.element(shown).toHaveTextContent("thread-b");

    await act(() => router.navigate({ to: "/new" }));
    await expect.element(shown).toHaveTextContent("none");

    await act(() => router.navigate({ to: "/settings/general" }));
    await expect.element(shown).toHaveTextContent("none");
  });

  it("shows the thread behind Settings when it mounts while Settings is already open", async () => {
    const router = createAppRouter("/env-1/thread-a");
    await router.load();
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    await router.navigate({ to: "/settings/general" });

    // The hook reads thread params and modal paths from real routes, which the default router lacks.
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    await expect.element(screen.getByRole("status")).toHaveTextContent("thread-a");
  });
});
