import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { WebAppLinks, webApps } from "./WebAppLinks";

it("keeps explicit browser sessions separate even if private launch fails", async () => {
  const regular = vi.fn().mockResolvedValue(true);
  const incognito = vi.fn().mockResolvedValue(false);
  vi.stubGlobal("desktopBridge", { openRegularExternal: regular, openPrivateExternal: incognito });
  try {
    await using _screen = await render(<WebAppLinks disabled={false} />);
    await page.getByText("AI web apps").click();
    expect(new Set(webApps.map((app) => app.url)).size).toBe(webApps.length);
    await page
      .getByRole("button", { name: "Reopen in incognito · ChatGPT Space", exact: true })
      .click();
    expect(incognito).toHaveBeenCalledWith("https://chatgpt.com/space");
    expect(regular).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Open in browser · Gemini", exact: true }).click();
    expect(regular).toHaveBeenCalledWith("https://gemini.google.com/app");
    expect(incognito).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
