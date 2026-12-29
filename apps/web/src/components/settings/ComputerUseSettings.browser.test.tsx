import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";
import { ComputerUsePausedNotice } from "../chat/ComputerUsePausedNotice";
import { useComputerUsePause } from "../chat/useComputerUsePause";
import { ComputerUseSettings } from "./ComputerUseSettings";
import { useComputerUsePermissions } from "../../hooks/useComputerUsePermissions";

const f = vi.hoisted(() => ({ ru: true, canEdit: true, save: vi.fn(), enabled: true }));
vi.mock(import("../../i18n/uiText"), async (original) => ({
  ...(await original()),
  useUiLocale: () => (f.ru ? "ru" : "en"),
}));
vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  usePrimarySettings: (select: (settings: unknown) => unknown) =>
    select({
      ...DEFAULT_UNIFIED_SETTINGS,
      desktopControl: { ...DEFAULT_UNIFIED_SETTINGS.desktopControl, enabled: f.enabled },
    }),
  usePrimarySettingsAvailable: () => true,
  useUpdatePrimarySettings: () => f.save,
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => f.canEdit,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: () => "local",
  usePrimaryEnvironment: () => ({ environmentId: "local", label: "Local" }),
}));

function setup(ru = true) {
  f.ru = ru;
  f.canEdit = true;
  f.save.mockReset();
  f.enabled = true;
  let notify = (_paused: boolean) => {};
  const permissions = {
    platform: "darwin",
    permissions: [
      { kind: "accessibility", status: "granted", label: "Accessibility" },
      { kind: "screenRecording", status: "granted", label: "Screen Recording" },
    ],
    chromeExtension: {
      status: "missing",
      detail:
        "Native host registered, load the unpacked extension from /opt/qagents/agent in chrome://extensions",
    },
  };
  const bridge = {
    getComputerUsePermissions: vi.fn(async () => permissions),
    computerUsePause: vi.fn(async (action?: boolean | "pause") => action === "pause"),
    computerUseQuiet: vi.fn(async (enabled?: boolean) => enabled ?? false),
    onComputerUsePauseChange: (update: typeof notify) => {
      notify = update;
      return () => {};
    },
    openComputerUsePrivacySettings: vi.fn(async () => false),
    installChromeExtension: vi.fn(async () => ({ ok: true, detail: "ok" })),
  };
  return { bridge, permissions, notify: (paused: boolean) => notify(paused) };
}

it("reflects Escape, checks the result of resume and never confirms a failed change", async () => {
  const { bridge, notify } = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using view = await render(<ComputerUseSettings />);
  await expect.element(view.getByText("Управление разрешено")).toBeVisible();
  await act(async () => notify(true));
  await expect.element(view.getByText("Ввод приостановлен")).toBeVisible();
  bridge.computerUsePause.mockRejectedValueOnce(new Error("offline"));
  await view.getByRole("button", { name: "Возобновить ввод" }).click();
  await expect.element(view.getByText("Нет ответа от приложения")).toBeVisible();
  await view.getByRole("button", { name: "Проверить снова" }).click();
  await expect.element(view.getByText("Управление разрешено")).toBeVisible();
  await view.getByRole("button", { name: "Пауза ввода" }).click();
  await expect.element(view.getByText("Ввод приостановлен")).toBeVisible();
  expect(bridge.computerUsePause.mock.calls).toEqual([[], [true], [], ["pause"]]);
});
it("keeps local quiet viewing separate from the pause and remotely synced switches", async () => {
  const { bridge } = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using view = await render(<ComputerUseSettings />);
  const mode = view.getByRole("switch", { name: "Не беспокоить" });
  await expect.element(mode).toBeEnabled();
  await mode.click();
  await expect.element(mode).toBeChecked();
  await expect.element(view.getByText("Только чтение окон")).toBeVisible();
  expect(f.save).not.toHaveBeenCalled();
  expect(bridge.computerUsePause.mock.calls).toEqual([[]]);
  await mode.click();
  await expect.element(mode).not.toBeChecked();
  expect(bridge.computerUseQuiet.mock.calls).toEqual([[], [true], [false]]);
});
it("writes just one field, shows a rejected save and keeps the remaining switches unchanged", async () => {
  const { bridge } = setup(false);
  using _bridge = stubGlobal("desktopBridge", bridge);
  f.save.mockImplementation((_patch: unknown, actions: { onFailed: () => void }) =>
    actions.onFailed(),
  );
  await using view = await render(<ComputerUseSettings />);
  await view.getByRole("switch", { name: "Show agent cursor overlay" }).click();
  expect(f.save).toHaveBeenCalledWith(
    { desktopControl: { agentCursorEnabled: false } },
    expect.anything(),
  );
  await expect.element(view.getByText("Could not save. Check the connection.")).toBeVisible();
  await expect.element(view.getByRole("switch", { name: "Enable Computer Use" })).toBeChecked();
});
it("keeps Chrome setup explicit and makes the bundled extension path available", async () => {
  const { bridge } = setup(false);
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using view = await render(<ComputerUseSettings />);
  await view.getByRole("button", { name: "Manage" }).click();
  await expect.element(page.getByText("/opt/qagents/agent")).toBeVisible();
  expect(bridge.installChromeExtension).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Add to Chrome for me" }).click();
  expect(bridge.installChromeExtension).toHaveBeenCalledTimes(1);
});
it("does not offer input on a disabled host and fits a narrow Russian settings pane", async () => {
  const { bridge } = setup();
  f.enabled = false;
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using view = await render(
    <div style={{ width: 340, height: 650 }}>
      <ComputerUseSettings />
    </div>,
  );
  await expect.element(view.getByText("Управление выключено")).toBeVisible();
  await expect.element(view.getByRole("switch", { name: "Указатель агента" })).toBeDisabled();
  expect(bridge.computerUsePause).not.toHaveBeenCalled();
  const panel = view.container.querySelector<HTMLElement>("[data-settings-page-scroll]")!;
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);
});
it("handles an OS settings failure in the permission dialog and allows a second attempt", async () => {
  const { bridge, permissions } = setup(false);
  permissions.permissions[1]!.status = "denied";
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using view = await render(<ComputerUseSettings />);
  await view.getByRole("button", { name: "Open Settings" }).click();
  await page.getByRole("button", { name: "Open System Settings" }).click();
  await expect
    .element(page.getByText("Could not open System Settings. Open them manually."))
    .toBeVisible();
  expect(bridge.openComputerUsePrivacySettings).toHaveBeenCalledWith("screenRecording");
});
function Reader({ enabled }: { enabled: boolean }) {
  const { state, failed, refresh } = useComputerUsePermissions(enabled);
  return (
    <button type="button" onClick={() => void refresh()}>
      {failed ? "retry" : (state?.platform ?? "idle")}
    </button>
  );
}
it("does not probe in a normal chat and shares concurrent permission reads", async () => {
  const { bridge } = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using view = await render(<Reader enabled={false} />);
  expect(bridge.getComputerUsePermissions).not.toHaveBeenCalled();
  await view.rerender(
    <>
      <Reader enabled />
      <Reader enabled />
    </>,
  );
  await expect.poll(() => view.container.textContent).toBe("darwindarwin");
  expect(bridge.getComputerUsePermissions).toHaveBeenCalledTimes(1);
  bridge.getComputerUsePermissions.mockRejectedValueOnce(new Error("IPC"));
  await view.getByRole("button", { name: "darwin" }).first().click();
  await expect.poll(() => view.container.textContent).toBe("retryretry");
  await view.getByRole("button", { name: "retry" }).first().click();
  await expect.poll(() => view.container.textContent).toBe("darwindarwin");
  expect(bridge.getComputerUsePermissions).toHaveBeenCalledTimes(3);
});

it("synchronizes three controls over one subscription and forgets state after disconnect", async () => {
  const { bridge, notify } = setup(false);
  const subscribe = vi.spyOn(bridge, "onComputerUsePauseChange");
  using _bridge = stubGlobal("desktopBridge", bridge);
  function Probe() {
    const { paused } = useComputerUsePause();
    return <span>{paused === null ? "Reading" : paused ? "Probe paused" : "Probe ready"}</span>;
  }
  await using view = await render(
    <>
      <ComputerUseSettings />
      <ComputerUsePausedNotice />
      <Probe />
    </>,
  );
  await expect.element(view.getByText("Probe ready")).toBeVisible();
  expect(subscribe).toHaveBeenCalledOnce();
  expect(bridge.computerUsePause).toHaveBeenCalledOnce();
  await act(async () => notify(true));
  for (const label of ["Probe paused", "Input paused", "Computer control paused"]) {
    await expect.element(view.getByText(label, { exact: true })).toBeVisible();
  }
  await view.getByRole("button", { name: "Resume", exact: true }).click();
  await expect.element(view.getByText("Probe ready")).toBeVisible();
  await expect.element(view.getByText("Input paused")).not.toBeInTheDocument();
  expect(bridge.computerUsePause.mock.calls).toEqual([[], [true]]);
  await view.rerender(<div />);
  let confirm!: (paused: boolean) => void;
  bridge.computerUsePause.mockReturnValueOnce(
    new Promise<boolean>((resolve) => {
      confirm = resolve;
    }),
  );
  await view.rerender(<Probe />);
  await expect.element(view.getByText("Reading")).toBeVisible();
  await act(async () => confirm(true));
  await expect.element(view.getByText("Probe paused")).toBeVisible();
});
