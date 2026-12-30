import { EnvironmentId, ThreadId, RunId, type WorkGoals } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { WorkPanelView } from "./WorkPanel";
import { panelBounds } from "./workPanel.logic";
import "~/index.css";

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("chat"),
};
const board: WorkGoals = {
  mode: "persistent",
  state: "tracking",
  runId: RunId.make("run"),
  revision: 3,
  unchanged: 0,
  continuations: 1,
  items: [
    {
      id: "g1",
      title: "Собрать установщик",
      origin: "user",
      state: "done",
      progress: 100,
      evidence: "Пройдены тесты сборки",
    },
    {
      id: "g2",
      title: "Проверить обновление и перенос настроек",
      origin: "user",
      state: "working",
      progress: 44.6,
    },
    {
      id: "test",
      title: "Проверить мобильную версию",
      origin: "agent",
      state: "queued",
      progress: null,
    },
  ],
  next: "Запустить проверку миграции",
};
const onChange = vi.fn(async () => {});
const options = {
  threadRef,
  board,
  panels: new Map(),
  busy: true,
  ru: true,
  canEdit: true,
  onChange,
};

it("keeps the assistant tab and private draft separate by chat and environment", async () => {
  sessionStorage.removeItem("qagents:work:environment:guidance");
  const panelFor = (environment: string, chat: string) => (
    <WorkPanelView
      {...options}
      key={environment + ":" + chat}
      threadRef={{ environmentId: EnvironmentId.make(environment), threadId: ThreadId.make(chat) }}
      renderControls={(draft, update) => (
        <textarea
          aria-label="Уточнение агенту"
          value={draft}
          onChange={(event) => update(event.target.value)}
        />
      )}
    />
  );
  await using view = await render(panelFor("environment", "guidance"));
  const nav = page.getByRole("navigation", { name: "Панели" });
  await nav.getByRole("button", { name: "Ассистент" }).click();
  const field = page.getByRole("textbox", { name: "Уточнение агенту" });
  await field.fill("проверить локально");
  await nav.getByRole("button", { name: "Цели" }).click();
  await expect.element(page.getByRole("textbox")).toHaveValue("");
  await nav.getByRole("button", { name: "Ассистент" }).click();
  await expect.element(field).toHaveValue("проверить локально");
  expect(JSON.stringify(sessionStorage)).not.toContain("проверить локально");
  expect(JSON.stringify(localStorage)).not.toContain("проверить локально");
  await view.rerender(panelFor("environment", "other"));
  await expect.element(field).not.toBeInTheDocument();
  await nav.getByRole("button", { name: "Ассистент" }).click();
  await expect.element(field).toHaveValue("");
  await field.fill("другая задача");
  await view.rerender(panelFor("remote", "guidance"));
  await nav.getByRole("button", { name: "Ассистент" }).click();
  await expect.element(field).toHaveValue("");
  await view.rerender(panelFor("environment", "guidance"));
  await expect.element(field).toHaveValue("проверить локально");
  await view.rerender(
    <WorkPanelView
      {...options}
      threadRef={{ ...threadRef, threadId: ThreadId.make("guidance") }}
      canEdit={false}
    />,
  );
  await expect.element(field).not.toBeInTheDocument();
});

it("floats, filters, edits, pauses, minimizes and restores a live goal registry", async () => {
  sessionStorage.removeItem("qagents:work:environment:chat");
  await using view = await render(<WorkPanelView {...options} />);
  const registry = page.getByRole("dialog", { name: "Реестр целей" });
  await expect.element(registry).toBeVisible();
  await expect.element(registry.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "48.2");
  await registry.getByRole("button", { name: "Готово", exact: true }).click();
  await expect.element(registry.getByText("Пройдены тесты сборки")).toBeVisible();
  await expect.element(registry.getByText("Проверить мобильную версию")).not.toBeInTheDocument();
  await registry.getByRole("button", { name: "Все", exact: true }).click();
  await registry.getByRole("textbox").fill("Сверить хеши");
  await userEvent.keyboard("{Enter}");
  expect(onChange).toHaveBeenCalledWith({ type: "add", title: "Сверить хеши" });
  await registry.getByRole("button", { name: "Пауза" }).click();
  expect(onChange).toHaveBeenCalledWith({ type: "pause" });
  await registry.getByRole("button", { name: "Свернуть" }).click();
  await expect.element(registry.getByRole("progressbar")).not.toBeInTheDocument();
  await registry.getByRole("button", { name: "Развернуть" }).click();
  const x = registry.element().getBoundingClientRect().x;
  await registry.getByRole("button", { name: "Реестр целей", exact: true }).click();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(() => registry.element().getBoundingClientRect().x).toBeLessThan(x);
  await view.rerender(
    <WorkPanelView
      {...options}
      board={{ ...board, state: "blocked", reason: "stalled" }}
      busy={false}
    />,
  );
  await expect.element(registry.getByText("Три ответа", { exact: false })).toBeVisible();
  await registry.getByRole("button", { name: "Продолжить" }).click();
  expect(onChange).toHaveBeenCalledWith({ type: "resume" });
  await registry.getByRole("button", { name: "Закрыть окно" }).click();
  await expect.element(registry).not.toBeInTheDocument();
  await view.rerender(<WorkPanelView {...options} board={{ ...board, state: "paused" }} />);
  await expect.element(registry).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Реестр целей", exact: true }).click();
  await expect.element(registry.getByRole("button", { name: "Продолжить" })).toBeVisible();
});

it("keeps a stale rename draft without applying it to a newer revision", async () => {
  sessionStorage.removeItem("qagents:work:environment:chat");
  const save = vi.fn(async () => {});
  await using view = await render(<WorkPanelView {...options} onChange={save} />);
  const registry = page.getByRole("dialog", { name: "Реестр целей" });
  await registry.getByRole("button", { name: "Изменить" }).first().click();
  await registry.getByRole("textbox").fill("Локальная правка");
  await view.rerender(
    <WorkPanelView {...options} onChange={save} board={{ ...board, revision: 4 }} />,
  );
  await registry.getByRole("button", { name: "Сохранить" }).click();
  expect(save).not.toHaveBeenCalled();
  await expect.element(registry.getByRole("textbox")).toHaveValue("Локальная правка");
  await expect.element(registry.getByText(/Список изменился/)).toBeVisible();
});

it("does not show 100% from an old plan while waiting for a follow-up plan", async () => {
  sessionStorage.removeItem("qagents:work:environment:chat");
  const pending = { ...board, items: board.items.slice(0, 1), pendingRunIds: [board.runId!] };
  await using _view = await render(<WorkPanelView {...options} board={pending} />);
  const registry = page.getByRole("dialog", { name: "Реестр целей" });
  await expect.element(registry.getByText("Модель составляет план задач…")).toBeVisible();
  await expect.element(registry.getByRole("progressbar")).not.toBeInTheDocument();
  await expect.element(registry.getByText("Собрать установщик")).toBeVisible();
});

it("displays updated custom HTML only in a script-only sandbox", async () => {
  sessionStorage.removeItem("qagents:work:environment:chat");
  const panel = { id: "status", title: "Build", tasks: [], progress: 24, html: "<p>First</p>" };
  await using view = await render(
    <WorkPanelView {...options} board={undefined} panels={new Map([[panel.id, panel]])} />,
  );
  const registry = page.getByRole("dialog", { name: "Build" });
  await expect.element(registry).toBeVisible();
  const frame = registry.element().querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toEqual("allow-scripts");
  expect(frame.srcdoc).toContain("connect-src 'none'");
  await view.rerender(
    <WorkPanelView
      {...options}
      board={undefined}
      panels={new Map([[panel.id, { ...panel, html: "<p>Updated</p>", progress: 60 }]])}
    />,
  );
  await expect.element(registry.getByText("60.0%")).toBeVisible();
  expect(frame.srcdoc).toContain("Updated");
  expect(frame.srcdoc).not.toContain("First");
});

it("keeps a saved layout usable after switching to a small screen", () => {
  expect(
    panelBounds({ width: 320, height: 270 }, { width: 800, height: 600, x: 1200, y: -100 }),
  ).toEqual({ width: 304, height: 254, x: 8, y: 8 });
});
