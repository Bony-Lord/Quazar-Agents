import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ModelReplyCheckForm } from "./ModelReplyChecks";

describe("explicit API reply checks", () => {
  it("only sends the batch visible at confirmation and shows incomplete results", async () => {
    const check = vi.fn(async (_ids: string[]) => [{ id: "model-0", status: "quota" as const }]);
    const ids = Array.from({ length: 10 }, (_, i) => "model-" + i);
    await using view = await render(<ModelReplyCheckForm ids={ids} check={check} />, {
      router: false,
    });
    const open = view.getByRole("button", { name: "Check replies" });
    await userEvent.click(open);
    await userEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(check).not.toHaveBeenCalled();
    await userEvent.click(open);
    await userEvent.click(view.getByRole("button", { name: "Send test requests" }));
    expect(check).toHaveBeenCalledExactlyOnceWith(ids.slice(0, 8));
    await expect.element(view.getByText("Account limit")).toBeVisible();
    await expect.element(view.getByText("Not checked").first()).toBeVisible();
  });
  it("pins an individual check to its model and distinguishes a blank reply", async () => {
    const check = vi.fn(async (_ids: string[]) => [{ id: "second", status: "empty" as const }]);
    await using view = await render(
      <ModelReplyCheckForm ids={["first", "second"]} check={check} />,
      { router: false },
    );
    await userEvent.selectOptions(view.getByRole("combobox"), "second");
    await userEvent.click(view.getByRole("button", { name: "Check replies" }));
    await userEvent.click(view.getByRole("button", { name: "Send test requests" }));
    expect(check).toHaveBeenCalledExactlyOnceWith(["second"]);
    await expect.element(view.getByText("No answer text")).toBeVisible();
  });
});
