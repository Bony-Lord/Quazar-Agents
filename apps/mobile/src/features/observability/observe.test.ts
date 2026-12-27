import { afterEach, expect, it, vi } from "vite-plus/test";

const extra = vi.hoisted(() => ({
  eas: {} as { projectId?: string },
  relay: { url: "https://relay.example.test" },
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra } } }));
vi.mock("expo-observe", () => {
  throw new Error("Native Observe cannot start without an EAS project ID");
});

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

it.each([undefined, "", "  "])(
  "starts without loading native Observe when the EAS project ID is %j",
  async (projectId) => {
    extra.eas = projectId === undefined ? {} : { projectId };
    vi.stubGlobal("__DEV__", false);
    const enablePromiseRejectionTracker = vi.fn();
    vi.stubGlobal("HermesInternal", { enablePromiseRejectionTracker });
    const observe = await import("./observe");
    expect(observe.crashReportingAvailable).toBe(false);
    expect(enablePromiseRejectionTracker).not.toHaveBeenCalled();
    await observe.setCrashReportsEnabled(true);
    expect(() => observe.reportRenderError(new Error("render failed"))).not.toThrow();
  },
);
