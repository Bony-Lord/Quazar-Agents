import type { DesktopSkillUpdateRequest, DesktopSkillSubscription } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import { SkillSubscriptions } from "./SkillSubscriptions";
import "~/index.css";

it("requires a separate review and explicit auto update opt-in, keeps untrusted content as text", async () => {
  const source = "https://github.com/example/tools/blob/main/notes/SKILL.md";
  const onSaved = vi.fn();
  const installed: DesktopSkillSubscription[] = [];
  const manageSkills = vi.fn(async (req: DesktopSkillUpdateRequest) => {
    const preview = {
      source,
      name: "notes",
      digest: "123",
      content: "<b>Human review</b>",
      findings: req.action === "check" ? ["Подозрительная строка"] : [],
    };
    if (req.action === "preview" || req.action === "check") return { installed, preview };
    if (req.action === "install")
      installed.push({
        source,
        name: "notes",
        digest: req.digest,
        automatic: req.automatic,
        status: "Установлен",
        checkedAt: 1,
      });
    return { installed };
  });
  using _bridge = stubGlobal("desktopBridge", { manageSkills });
  await using view = await render(<SkillSubscriptions onSaved={onSaved} />);
  await view.getByRole("textbox").fill(source);
  await view.getByRole("button", { name: "Проверить", exact: true }).click();
  await expect.element(view.getByText("<b>Human review</b>")).toBeVisible();
  expect(view.container.querySelector("b")).toBeNull();
  expect(onSaved).not.toHaveBeenCalled();
  const automatic = view.getByRole("checkbox");
  await expect.element(automatic).not.toBeChecked();
  await automatic.click();
  await view.getByRole("button", { name: "Установить эту версию" }).click();
  expect(manageSkills).toHaveBeenLastCalledWith({
    action: "install",
    source,
    digest: "123",
    automatic: true,
  });
  expect(onSaved).toHaveBeenCalledTimes(1);
  await view.getByRole("button", { name: "Проверить версию" }).click();
  await expect.element(view.getByRole("alert")).toBeVisible();
  await expect
    .element(view.getByRole("button", { name: "Установить эту версию" }))
    .not.toBeInTheDocument();
});
