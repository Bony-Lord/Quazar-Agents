import { EnvironmentId, ThreadId, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render, stubGlobal } from "../../../test/render";
import AssistantControls from "./AssistantControls";
import { ComputerUsePausedNotice } from "./ComputerUsePausedNotice";
import { workPanelRunState } from "./workPanel.logic";

const f = vi.hoisted(() => ({
  command: vi.fn(async (_value: unknown) => ({ _tag: "Success" })),
  cancel: vi.fn(),
  allow: true,
  save: vi.fn(),
  setupMode: false,
  cloud: false,
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => f.allow,
  useEnvironmentScope: () => f.allow,
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironment: () => ({ environmentId: "local" }),
}));
vi.mock("../../state/threads", () => ({
  threadEnvironment: { startTurn: "send", interruptTurn: "stop" },
}));
vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => f.command,
}));
vi.mock("../../hooks/useSettings", () => ({
  useEnvironmentSettings: (_id: string, select: (settings: unknown) => unknown) =>
    select({
      desktopControl: { enabled: true },
      agentWorkModes: f.setupMode ? ["mt-assistant", "persistent"] : ["persistent"],
    }),
  useUpdateEnvironmentSettings: () => f.save,
  getClientSettings: () => ({}),
  subscribeClientSettings: () => () => {},
  updateClientSettings: vi.fn(),
}));
vi.mock("./VoiceInputSetup", () => ({ VoiceInputSetup: () => null }));
vi.mock("../../speech/useEnvironmentSpeechInput", () => ({
  useVoiceTranscriptionDestination: () => ({
    environmentId: "local",
    cloudProvider: f.cloud ? "external" : undefined,
  }),
  useEnvironmentSpeechInput: (input: {
    commitDraft: (text: string, selection: { start: number; end: number }) => void;
  }) => ({
    available: true,
    state: { phase: "idle" },
    setup: { open: false },
    cancel: f.cancel,
    start: () => input.commitDraft("проверь", { start: 7, end: 7 }),
  }),
}));
const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("t1") };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((fulfill, fail) => {
    resolve = fulfill;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function Harness({
  pending = false,
  busy = true,
  queuedOnly = false,
}: {
  pending?: boolean;
  busy?: boolean;
  queuedOnly?: boolean;
}) {
  const [text, setText] = useState("");
  const projection = {
    thread: { title: "Тест", runtimeMode: "approval-required", interactionMode: "default" },
    runs: busy ? [{ status: queuedOnly ? "queued" : "running" }] : [],
    messages: [],
    runtimeRequests: pending ? [{ status: "pending" }] : [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  return (
    <AssistantControls
      threadRef={threadRef}
      projection={projection}
      ru
      runState={workPanelRunState(projection)}
      text={text}
      setText={setText}
    />
  );
}
function setup() {
  f.command.mockClear();
  f.allow = true;
  f.cloud = false;
  f.setupMode = false;
  f.save.mockClear();
}
it("dictation never sends automatically and the user can steer, enqueue and stop desktop work", async () => {
  setup();
  const pause = vi.fn(async (action?: boolean | "pause") => action === "pause");
  using _bridge = stubGlobal("desktopBridge", { computerUsePause: pause });
  await using view = await render(<Harness />);
  await view.getByRole("button", { name: "Диктовать" }).click();
  const draft = view.getByRole("textbox");
  await expect.element(draft).toHaveValue("проверь");
  expect(f.command).not.toHaveBeenCalled();
  const send = view.getByRole("button", { name: "Отправить" });
  await send.click();
  expect(f.command).toHaveBeenLastCalledWith({
    environmentId: "local",
    input: expect.objectContaining({
      threadId: "t1",
      dispatchMode: "steer",
      resendAfterSocketLoss: false,
      message: expect.objectContaining({ text: "проверь" }),
    }),
  });
  await expect.element(draft).toHaveValue("");
  await view.getByRole("checkbox", { name: "В очередь" }).click();
  await view.getByRole("checkbox", { name: "Управление ПК" }).click();
  await draft.fill("продолжай");
  await send.click();
  expect(f.command).toHaveBeenLastCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        dispatchMode: "queue",
        message: expect.objectContaining({ text: expect.stringContaining("Управление ПК") }),
      }),
    }),
  );
  await view.getByRole("button", { name: "Стоп" }).click();
  expect(pause).toHaveBeenCalledWith("pause");
  expect(f.command).toHaveBeenLastCalledWith({ environmentId: "local", input: { threadId: "t1" } });
  await draft.fill("потом");
  await expect.element(send).toBeDisabled();
  await view.getByRole("button", { name: "Снять паузу ПК" }).click();
  expect(pause).toHaveBeenCalledWith(true);
  await expect.element(send).toBeEnabled();
});
it("keeps a second message behind a queued run even without an active run to steer", async () => {
  setup();
  await using view = await render(<Harness queuedOnly />);
  await view.getByRole("textbox").fill("после первой задачи");
  await view.getByRole("button", { name: "Отправить" }).click();
  expect(f.command).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ input: expect.objectContaining({ dispatchMode: "queue" }) }),
  );
  await expect.element(view.getByText("В очереди", { exact: true })).toBeVisible();
});

it("keeps a confirmed pause when the initial desktop read arrives late", async () => {
  setup();
  const initial = deferred<boolean>();
  const pause = vi.fn((action?: boolean | "pause") =>
    action === undefined ? initial.promise : Promise.resolve(action === "pause"),
  );
  using _bridge = stubGlobal("desktopBridge", { computerUsePause: pause });
  await using view = await render(<Harness />);
  await view.getByRole("checkbox", { name: "Управление ПК" }).click();
  await view.getByRole("textbox").fill("проверить окно");
  await view.getByRole("button", { name: "Пауза ПК", exact: true }).click();
  const resume = view.getByRole("button", { name: "Снять паузу ПК" });
  await expect.element(resume).toBeVisible();
  await act(async () => initial.resolve(false));
  await expect.element(resume).toBeVisible();
  await expect.element(view.getByRole("button", { name: "Отправить" })).toBeDisabled();
});

it("honors a newer native pause while a resume request is in flight", async () => {
  setup();
  const resume = deferred<boolean>();
  let notify!: (value: boolean) => void;
  using _bridge = stubGlobal("desktopBridge", {
    computerUsePause: (action?: boolean) => (action ? resume.promise : Promise.resolve(true)),
    onComputerUsePauseChange: (listener: typeof notify) => {
      notify = listener;
      return () => {};
    },
  });
  await using view = await render(<Harness />);
  const button = view.getByRole("button", { name: "Снять паузу ПК" });
  await button.click();
  await act(async () => {
    notify(false);
    notify(true);
    resume.resolve(false);
  });
  await expect.element(view.getByRole("status")).toHaveTextContent("Управление приостановлено");
});

it("keeps the send lock when the assistant is reopened before confirmation", async () => {
  setup();
  const pending = deferred<{ _tag: string }>();
  f.command.mockReturnValueOnce(pending.promise);
  await using view = await render(<Harness key="first" />);
  const draft = view.getByRole("textbox");
  const send = view.getByRole("button", { name: "Отправить" });
  await draft.fill("задача");
  await send.click();
  await view.rerender(<Harness key="reopened" />);
  await draft.fill("новая задача");
  try {
    await expect.element(send).toBeDisabled();
  } finally {
    await act(async () => pending.resolve({ _tag: "Success" }));
  }
  await expect.element(send).toBeEnabled();
  await expect.element(draft).toHaveValue("новая задача");
  expect(f.command).toHaveBeenCalledOnce();
});

it("keeps the chat pause notice when Escape supersedes an earlier resume", async () => {
  setup();
  const resume = deferred<boolean>();
  let notify!: (value: boolean) => void;
  using _bridge = stubGlobal("desktopBridge", {
    computerUsePause: (action?: boolean) => (action ? resume.promise : Promise.resolve(true)),
    onComputerUsePauseChange: (listener: typeof notify) => {
      notify = listener;
      return () => {};
    },
  });
  await using view = await render(<ComputerUsePausedNotice />);
  await view.getByRole("button", { name: "Resume" }).click();
  await act(async () => {
    notify(false);
    notify(true);
    resume.resolve(false);
  });
  await expect.element(view.getByRole("status")).toHaveTextContent("Computer control paused");
});

it("explains an unavailable initial pause status without allowing desktop control", async () => {
  setup();
  using _bridge = stubGlobal("desktopBridge", {
    computerUsePause: vi.fn().mockRejectedValueOnce(new Error("IPC unavailable")),
  });
  await using view = await render(<Harness />);
  await view.getByRole("checkbox", { name: "Управление ПК" }).click();
  await view.getByRole("textbox").fill("проверить окно");
  await expect.element(view.getByRole("button", { name: "Отправить" })).toBeDisabled();
  await expect
    .poll(() => view.getByRole("alert").element().textContent)
    .toContain("Не удалось проверить");
  await view.getByRole("checkbox", { name: "Управление ПК" }).click();
  await expect.element(view.getByRole("button", { name: "Отправить" })).toBeEnabled();
});

it("does not bypass pending approvals, send through stale permissions, or route voice to the cloud", async () => {
  setup();
  f.cloud = true;
  await using view = await render(<Harness pending />);
  await expect.element(view.getByRole("button", { name: "Диктовать" })).not.toBeInTheDocument();
  await view.getByRole("textbox").fill("сохрани");
  const send = view.getByRole("button", { name: "Отправить" });
  await expect.element(send).toBeDisabled();
  f.allow = false;
  await view.rerender(<Harness busy={false} />);
  await expect.element(send).toBeDisabled();
  expect(f.command).not.toHaveBeenCalled();
  f.allow = true;
  await view.rerender(<Harness busy />);
  await view.rerender(<Harness busy={false} />);
  f.command.mockRejectedValueOnce(new Error("network"));
  await send.click();
  await expect
    .poll(() => view.getByRole("alert").element().textContent)
    .toBe("Команда не подтверждена. Проверь чат перед повтором.");
  await expect.element(view.getByRole("textbox")).toHaveValue("сохрани");
  await send.click();
  expect(f.command).toHaveBeenLastCalledWith(
    expect.objectContaining({ input: expect.objectContaining({ dispatchMode: "auto" }) }),
  );
});

it("MT mode preserves existing modes and prepares a local example without starting an action", async () => {
  setup();
  f.setupMode = true;
  using _bridge = stubGlobal("desktopBridge", {});
  await using view = await render(<Harness busy={false} />);
  const toggle = view.getByRole("switch", { name: "MT Code Assistant" });
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await view.getByRole("button", { name: "Вставить пример про звуки и оформление" }).click();
  await expect.element(view.getByRole("textbox")).toHaveValue(expect.stringContaining("MT Code"));
  expect(f.command).not.toHaveBeenCalled();
  await toggle.click();
  expect(f.save).toHaveBeenCalledWith({ agentWorkModes: ["persistent"] }, expect.anything());
  f.setupMode = false;
});

it("MT mode enables the MT Code window path and adds app-specific guidance", async () => {
  setup();
  f.setupMode = true;
  using _bridge = stubGlobal("desktopBridge", {});
  await using view = await render(<Harness busy={false} />);
  const control = view.getByRole("checkbox", { name: "Работать в MT Code" });
  await expect.element(control).toBeChecked();
  await view.getByRole("textbox").fill("настрой MT Code");
  await view.getByRole("button", { name: "Отправить" }).click();
  expect(f.command).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        message: expect.objectContaining({
          text: expect.stringContaining("Режим MT Code Assistant"),
        }),
      }),
    }),
  );
  const call = f.command.mock.calls[0]?.[0] as { input: { message: { text: string } } } | undefined;
  expect(call?.input.message.text).toContain("Не отказывай");
  f.setupMode = false;
});

it("explains an in-flight pause query and retries a read without resuming desktop input", async () => {
  setup();
  const read = deferred<boolean>();
  const pause = vi
    .fn()
    .mockImplementationOnce(() => read.promise)
    .mockResolvedValueOnce(false);
  using _bridge = stubGlobal("desktopBridge", { computerUsePause: pause });
  await using view = await render(<Harness busy={false} />);
  await view.getByRole("checkbox", { name: "Управление ПК" }).click();
  await view.getByRole("textbox").fill("заполни форму");
  const send = view.getByRole("button", { name: "Отправить" });
  await expect.element(send).toBeDisabled();
  await expect.element(view.getByRole("button", { name: "Пауза ПК" })).toBeEnabled();
  expect(view.getByRole("log").element().textContent).toContain("Проверяем паузу ПК");
  await act(async () => read.reject(new Error("offline")));
  await view.getByRole("button", { name: "Проверить снова" }).click();
  await expect.element(send).toBeEnabled();
  expect(pause.mock.calls).toEqual([[], []]);
  expect(f.command).not.toHaveBeenCalled();
});
it("offers a read-only retry if the inline notice cannot read the pause state", async () => {
  setup();
  const pause = vi.fn().mockRejectedValueOnce(new Error("IPC")).mockResolvedValueOnce(true);
  using _bridge = stubGlobal("desktopBridge", { computerUsePause: pause });
  await using view = await render(<ComputerUsePausedNotice />);
  await view.getByRole("button", { name: "Retry" }).click();
  await expect.element(view.getByRole("button", { name: "Resume" })).toBeVisible();
  expect(pause.mock.calls).toEqual([[], []]);
});
it("disables local control and pause in a chat without operate scope", async () => {
  setup();
  f.allow = false;
  const pause = vi.fn().mockResolvedValue(true);
  using _bridge = stubGlobal("desktopBridge", { computerUsePause: pause });
  await using view = await render(<Harness />);
  await expect.element(view.getByRole("button", { name: "Снять паузу ПК" })).toBeDisabled();
  await expect.element(view.getByRole("checkbox", { name: "Управление ПК" })).toBeDisabled();
  await expect.element(view.getByRole("button", { name: "Стоп" })).toBeDisabled();
  expect(pause.mock.calls).toEqual([[]]);
});
