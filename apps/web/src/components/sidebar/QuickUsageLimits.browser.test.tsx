import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { QuickUsageLimits } from "./QuickUsageLimits";

it("closes the compact limits panel before opening all limits", async () => {
  const onOpenUsage = vi.fn(() => {
    expect(document.querySelector('[aria-label="Account limits"]')).toBeNull();
  });
  await using screen = await render(
    <SidebarProvider>
      <QuickUsageLimits onOpenUsage={onOpenUsage} />
    </SidebarProvider>,
  );
  await screen.getByRole("button", { name: "Usage limits · Usage limits" }).click();
  await page.getByRole("button", { name: "All usage limits" }).click();
  expect(onOpenUsage).toHaveBeenCalledOnce();
  await expect
    .element(page.getByRole("button", { name: "All usage limits" }))
    .not.toBeInTheDocument();
});
