import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import ProfileHistory from "./ProfileHistory";
import "~/index.css";

const earlier = vi.hoisted(() => vi.fn());

vi.mock("../../state/entities", () => ({
  useVisibleThreadShells: () =>
    ["visible", "another-device", "child", "archived"].map((id) => ({
      id,
      title: id,
      updatedAt: "2026-03-02T00:00:00Z",
      environmentId: id === "another-device" ? "other" : "local",
      archivedAt: id === "archived" ? "2026-03-02" : null,
      lineage: { relationshipToParent: id === "child" ? "subagent" : "root" },
    })),
}));
vi.mock("../../state/threads", async () => {
  const Option = await import("effect/Option");
  return {
    threadEnvironment: { loadEarlierHistory: {} },
    useEnvironmentThread: () => ({
      status: "live",
      error: Option.none(),
      history: { hasMoreHistory: true, loading: false },
      data: Option.some({
        thread: {
          workGoals: {
            items: [{ state: "working", title: "Check installer" }],
            next: "Open package",
          },
        },
        messages: [
          { text: "Test it", role: "user" },
          { text: "token=private", role: "assistant" },
          { text: "Done", role: "assistant" },
        ],
      }),
    }),
  };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => earlier }));

it("shows only eligible chats, loads older history on demand and transfers reviewed text only", async () => {
  const append = vi.fn();
  const attach = vi.fn();
  await using view = await render(
    <ProfileHistory
      ru={false}
      environmentId={EnvironmentId.make("local")}
      noteSpace={20}
      canAttach={false}
      append={append}
      attach={attach}
    />,
  );
  const choose = view.getByRole("combobox", { name: "Conversation" });
  const el = choose.element() as HTMLSelectElement;
  expect([...el.options].map((option) => option.value)).toEqual(["", "visible"]);
  await choose.selectOptions("visible");
  await view.getByRole("button", { name: "Load earlier messages" }).click();
  expect(earlier).toHaveBeenCalledWith({ environmentId: "local", input: { threadId: "visible" } });
  await view.getByRole("checkbox", { name: /Include goals/ }).click();
  await view.getByRole("button", { name: "Review before transfer" }).click();
  const field = view.getByRole("textbox", { name: /Review and remove/ });
  await expect
    .element(field)
    .toHaveValue(
      "- [working] Check installer\nNext step · Open package\n\nUser\nTest it\n\nAssistant\nDone",
    );
  await expect
    .element(view.getByRole("status"))
    .toHaveTextContent("Only the latest part of the chat is included.");
  const button = view.getByRole("button", { name: "Append to context" });
  await expect.element(button).toBeDisabled();
  await expect.element(view.getByRole("button", { name: "Attach as file" })).toBeDisabled();
  expect(append).not.toHaveBeenCalled();
  await field.fill("Only send this");
  await button.click();
  expect(append).toHaveBeenCalledWith("Only send this");
  expect(attach).not.toHaveBeenCalled();
});
