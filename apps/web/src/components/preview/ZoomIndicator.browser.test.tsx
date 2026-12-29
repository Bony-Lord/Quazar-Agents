import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, fakeTimers, render } from "../../../test/render";
import { ZoomIndicator } from "./ZoomIndicator";

describe("ZoomIndicator", () => {
  it("stays hidden at normal zoom, then shows the percent and a working reset while zoomed", async () => {
    const onReset = vi.fn();
    await using screen = await render(<ZoomIndicator zoomFactor={1} onReset={onReset} />, {
      // A bare indicator; nothing here navigates.
      router: false,
    });
    expect(screen.container.querySelector("[data-zoom-indicator]")).toBeNull();

    await screen.rerender(<ZoomIndicator zoomFactor={1.25} onReset={onReset} />);
    const indicator = screen.container.querySelector("[data-zoom-indicator]");
    expect(indicator?.textContent).toContain("125%");
    const reset = screen.getByRole("button", { name: "Reset zoom" });
    await expect.element(reset).toBeEnabled();
    await userEvent.click(reset);
    expect(onReset).toHaveBeenCalledOnce();
  });

  it("lingers briefly after returning to normal, then hides unless zoomed again", async () => {
    const onReset = vi.fn();
    await using screen = await render(<ZoomIndicator zoomFactor={2} onReset={onReset} />, {
      // A bare indicator; nothing here navigates.
      router: false,
    });
    using _timers = fakeTimers();

    await screen.rerender(<ZoomIndicator zoomFactor={1} onReset={onReset} />);
    expect(screen.container.querySelector("[data-zoom-indicator]")?.textContent).toContain("100%");
    await expect.element(screen.getByRole("button", { name: "Reset zoom" })).toBeDisabled();
    await act(() => vi.advanceTimersByTime(1499));
    expect(screen.container.querySelector("[data-zoom-indicator]")).not.toBeNull();

    // Zooming again before the timer fires cancels the pending hide.
    await screen.rerender(<ZoomIndicator zoomFactor={2} onReset={onReset} />);
    await act(() => vi.advanceTimersByTime(1500));
    expect(screen.container.querySelector("[data-zoom-indicator]")?.textContent).toContain("200%");

    await screen.rerender(<ZoomIndicator zoomFactor={1} onReset={onReset} />);
    await act(() => vi.advanceTimersByTime(1500));
    expect(screen.container.querySelector("[data-zoom-indicator]")).toBeNull();
  });

  it("treats a custom normal factor as 100% for visibility", async () => {
    await using screen = await render(<ZoomIndicator zoomFactor={0.5} normalFactor={0.5} />, {
      // A bare indicator; nothing here navigates.
      router: false,
    });
    expect(screen.container.querySelector("[data-zoom-indicator]")).toBeNull();

    await screen.rerender(<ZoomIndicator zoomFactor={0.75} normalFactor={0.5} />);
    expect(screen.container.querySelector("[data-zoom-indicator]")?.textContent).toContain("75%");
  });
});
