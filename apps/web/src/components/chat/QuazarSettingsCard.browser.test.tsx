import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ThreadId,
  type ClientSettings,
  type ClientSettingsPatch,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import {
  __setClientSettingsForTests,
  __resetClientSettingsPersistenceForTests,
  getClientSettings,
  persistClientSettingsPatch,
} from "../../hooks/useSettings";
import { act, render } from "../../../test/render";
import QuazarSettingsCard from "./QuazarSettingsCard";

const f = vi.hoisted(() => ({
  active: true,
  allow: true,
  archived: false,
  fail: false,
  race: false,
  writes: vi.fn(),
}));
vi.mock(import("../../i18n/uiText"), async (original) => ({
  ...(await original()),
  useUiLocale: () => "ru",
}));
vi.mock("../../state/entities", async (original) => ({
  ...(await original<typeof import("../../state/entities")>()),
  useThreadShell: () => ({ projectId: "here", archivedAt: f.archived ? "then" : null }),
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => f.allow,
}));
vi.mock("../../hooks/useSettings", async (original) => {
  const actual = await original<typeof import("../../hooks/useSettings")>();
  return {
    ...actual,
    useEnvironmentSettings: (_: unknown, select: (value: unknown) => boolean) =>
      select({
        agentWorkModes: ["qagents-assistant"],
        projectSettingsOverrides: {
          here: { agentWorkModes: f.active ? ["qagents-assistant"] : [] },
        },
      }),
    updateClientSettings: async (patch: (current: ClientSettings) => ClientSettingsPatch) => {
      if (f.race)
        await actual.persistClientSettingsPatch({ subagentSoundsEnabled: false }, async () => {});
      await actual.persistClientSettingsUpdate(
        (current) => ({ ...current, ...patch(current) }),
        async (next) => {
          if (f.fail) throw new Error("offline");
          f.writes({
            subagentSoundsEnabled: next.subagentSoundsEnabled,
            followUpBehavior: next.followUpBehavior,
          });
        },
      );
    },
  };
});
const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
const proposal = () => (
  <QuazarSettingsCard
    code='{"changes":{"subagentSoundsEnabled":false,"followUpBehavior":"steer"},"open":"voice"}'
    threadRef={threadRef}
  />
);
function setup() {
  f.fail = f.race = f.archived = false;
  f.allow = f.active = true;
  __resetClientSettingsPersistenceForTests();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    subagentSoundsEnabled: true,
    followUpBehavior: "queue",
  });
  f.writes.mockClear();
}
it("previews, applies and undoes only selected client values on explicit clicks", async () => {
  setup();
  await using view = await render(proposal());
  await expect.element(view.getByText("Звуки субагентов")).toBeVisible();
  await expect.element(view.getByRole("button", { name: "Голос" })).toBeVisible();
  expect(f.writes).not.toHaveBeenCalled();
  await view.getByRole("button", { name: "Применить" }).click();
  expect(f.writes).toHaveBeenLastCalledWith({
    subagentSoundsEnabled: false,
    followUpBehavior: "steer",
  });
  await act(() => persistClientSettingsPatch({ wordWrap: false }, async () => {}));
  await view.getByRole("button", { name: "Отменить изменение" }).click();
  expect(f.writes).toHaveBeenLastCalledWith({
    subagentSoundsEnabled: true,
    followUpBehavior: "queue",
  });
  expect(getClientSettings().wordWrap).toBe(false);
});
it("does not overwrite a newer manual edit on undo or on a persistence retry", async () => {
  setup();
  await using view = await render(proposal());
  await view.getByRole("button", { name: "Применить" }).click();
  await act(() => persistClientSettingsPatch({ followUpBehavior: "queue" }, async () => {}));
  await expect.element(view.getByRole("button", { name: "Обновить сравнение" })).toBeVisible();
  expect(f.writes).toHaveBeenCalledTimes(1);
  await view.getByRole("button", { name: "Обновить сравнение" }).click();
  await act(() => persistClientSettingsPatch({ subagentSoundsEnabled: true }, async () => {}));
  f.race = true;
  await view.getByRole("button", { name: "Применить" }).click();
  await expect.element(view.getByRole("status")).toBeVisible();
  await expect
    .element(view.getByText("Настройки уже изменились. Проверь текущие значения."))
    .toBeVisible();
  expect(f.writes).toHaveBeenCalledTimes(1);
});
it("leaves a failed write retryable", async () => {
  setup();
  f.fail = true;
  await using view = await render(proposal());
  await view.getByRole("button", { name: "Применить" }).click();
  await expect.element(view.getByRole("alert")).toBeVisible();
  await expect.element(view.getByText("Не удалось сохранить. Попробуй ещё раз.")).toBeVisible();
  expect(f.writes).not.toHaveBeenCalled();
  f.fail = false;
  await view.getByRole("button", { name: "Применить" }).click();
  expect(f.writes).toHaveBeenCalledTimes(1);
});
it.each(["inactive", "archived", "denied"] as const)(
  "never activates a card in a %s chat",
  async (kind) => {
    setup();
    f.active = kind !== "inactive";
    f.archived = kind === "archived";
    f.allow = kind !== "denied";
    await using view = await render(proposal());
    await expect.element(view.getByRole("button", { name: "Применить" })).not.toBeInTheDocument();
    expect(f.writes).not.toHaveBeenCalled();
  },
);
