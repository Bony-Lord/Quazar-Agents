import { useNavigate, useRouter, type AnyRouter } from "@tanstack/react-router";

import { GUEST_PAGE_PATH } from "../../guestPage";
import { withoutAssistantCitationHash } from "../../lib/assistantCitationNavigation";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";

/** Settings and Usage open as modals over the last main-app view. */
export function isAppModalPage(pathname: string) {
  return pathname === "/settings" || pathname.startsWith("/settings/") || pathname === "/usage";
}

export function isSidebarUtilityPage(pathname: string) {
  return (
    pathname.startsWith("/projects/") || pathname === "/status" || pathname === "/pull-requests"
  );
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set(["/pair", "/connect", "/connect-agent", GUEST_PAGE_PATH]);

let mainAppHref: string | null = null;
let appModalReturnHref: string | null = null;
let appModalReturnHistoryIndex: number | null = null;
let appModalReturnThreadTarget: ThreadRouteTarget | null = null;
const MODAL_THREAD_KEY = "mt:modal-return-thread";

// Keep only the route of the chat under an open modal. Search params, quote
// text and history offsets belong to the previous document.
function restoreModalThread() {
  try {
    const path = window.sessionStorage.getItem(MODAL_THREAD_KEY);
    if (!path || !/^\/[^/?#\\]+\/[^/?#\\]+$/.test(path) || isAppModalPage(path)) return;
    const [, scope, id] = path.split("/").map(decodeURIComponent);
    if (!scope || !id || [scope, id].some((part) => part === "." || part === "..")) return;
    appModalReturnThreadTarget = resolveThreadRouteTarget(
      scope === "draft" ? { draftId: id } : { environmentId: scope, threadId: id },
    );
    mainAppHref = appModalReturnHref = path;
  } catch {
    // Missing storage or an invalid URL must not break opening Settings.
  }
}

/** Remembers where Settings, Usage, and the utility pages lead back to. */
export function startMainAppLocationTracking(router: AnyRouter): () => void {
  mainAppHref = appModalReturnHref = appModalReturnHistoryIndex = appModalReturnThreadTarget = null;
  let modalOpen = isAppModalPage(router.state.location.pathname);
  if (modalOpen) restoreModalThread();
  const record = () => {
    const { pathname } = router.state.location;
    const nextModalOpen = isAppModalPage(pathname);
    if (nextModalOpen !== modalOpen) {
      modalOpen = nextModalOpen;
      try {
        if (modalOpen && appModalReturnThreadTarget && appModalReturnHref) {
          window.sessionStorage.setItem(MODAL_THREAD_KEY, appModalReturnHref.split(/[?#]/, 1)[0]!);
        } else {
          window.sessionStorage.removeItem(MODAL_THREAD_KEY);
        }
      } catch {
        // The in-memory return path also works with storage disabled.
      }
    }
    if (modalOpen || SHELL_LESS_PATHS.has(pathname)) return;
    const href = withoutAssistantCitationHash(router.state.location.href);
    appModalReturnHref = href;
    // Only an entry that is exactly the return location can be stepped back to.
    appModalReturnHistoryIndex =
      href === router.state.location.href ? router.state.location.state.__TSR_index : null;
    appModalReturnThreadTarget = resolveThreadRouteTarget(
      router.state.matches.at(-1)?.params ?? {},
    );
    if (!isSidebarUtilityPage(pathname)) mainAppHref = href;
  };
  record();
  return router.subscribe("onResolved", record);
}

/** The thread Settings or Usage opened over, for views mounted while the modal is open. */
export function getAppModalReturnThreadTarget() {
  return appModalReturnThreadTarget;
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  return () => navigate({ href: mainAppHref ?? "/" });
}

/** Leaves Settings or Usage for the page that opened it. */
export function useCloseAppModal() {
  const navigate = useNavigate();
  const router = useRouter();
  return () => {
    const href = appModalReturnHref ?? mainAppHref ?? "/";
    const returnIndex = appModalReturnHistoryIndex ?? 0;
    const steps = router.state.location.state.__TSR_index - returnIndex;
    if (returnIndex === 0 || steps <= 0) return navigate({ href });
    // Go back to the entry before the return page and push it again: only a push drops the
    // modal's entries from forward history, and reusing the old entry avoids a duplicate stop.
    const unsubscribe = router.history.subscribe(() => {
      unsubscribe();
      void navigate({ href });
    });
    router.history.go(-(steps + 1));
  };
}
