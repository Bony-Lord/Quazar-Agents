import { EnvironmentId, ThreadId, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import AssistantControls from "./AssistantControls";

const f = vi.hoisted(() => ({
  command: vi.fn(async (_value: unknown) => ({ _tag: "Success" })),
  cancel: vi.fn(),
  allow: true,
  cloud: false,
}));
vi.mock("../../state/session", () => ({
  readEnvironmentScope: () => f.allow,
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
  useEnvironmentSettings: () => true,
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
function Harness({ pending = false, busy = true }: { pending?: boolean; busy?: boolean }) {
  const [text, setText] = useState("");
  const projection = {
    thread: { title: "Тест", runtimeMode: "approval-required", interactionMode: "default" },
    runs: busy ? [{ status: "running" }] : [],
    messages: [],
    runtimeRequests: pending ? [{ status: "pending" }] : [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  return (
    <AssistantControls
      threadRef={threadRef}
      projection={projection}
      ru
      busy={busy}
      text={text}
      setText={setText}
    />
  );
}
function setup() {
  f.command.mockClear();
  f.allow = true;
  f.cloud = false;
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
  await send.click();
  expect(f.command).not.toHaveBeenCalled();
  f.allow = true;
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
