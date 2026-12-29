import { act, render } from "../../../test/render";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import PreviewImageContent from "./PreviewImageContent";

const src =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="100%" height="100%" fill="blue"/></svg>',
  );

function view() {
  return (
    <div style={{ width: 400, height: 360, display: "flex", flexDirection: "column" }}>
      <input aria-label="Outside" />
      <PreviewImageContent src={src} name="blue.svg" />
    </div>
  );
}

function pinch(target: HTMLElement, type: string, span: number) {
  const touches = [0, 1].map(
    (identifier) =>
      new Touch({
        target,
        identifier,
        clientX: 120 + span * identifier,
        clientY: 130,
      }),
  );
  return target.dispatchEvent(new TouchEvent(type, { touches, bubbles: true, cancelable: true }));
}

it("keeps the image point under the cursor and lets native scrolling and outside keyboard input through", async () => {
  await using screen = await render(view());
  const image = screen.container.querySelector("img")!;
  const button = image.closest("button")!;
  const viewport = button.parentElement!.parentElement!;
  const input = screen.container.querySelector("input")!;
  await vi.waitFor(() => expect(image.width).toBe(368));
  const rect = image.getBoundingClientRect();
  const clientX = rect.left + rect.width * 0.6;
  const clientY = rect.top + rect.height * 0.4;
  const wheel = (ctrlKey: boolean) =>
    image.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: -300,
        ctrlKey,
        clientX,
        clientY,
      }),
    );
  expect(wheel(false)).toBe(true);
  await act(() => expect(wheel(true)).toBe(false));
  expect(image.width).toBeGreaterThan(700);
  expect(viewport.scrollLeft).toBeGreaterThan(0);
  expect(viewport.scrollTop).toBeGreaterThan(0);
  const larger = image.getBoundingClientRect();
  expect(Math.abs(larger.left + larger.width * 0.6 - clientX)).toBeLessThan(1);
  expect(Math.abs(larger.top + larger.height * 0.4 - clientY)).toBeLessThan(1);
  expect(viewport.clientWidth).toBe(400);
  const reset = () =>
    window.dispatchEvent(
      new CustomEvent("qagents-viewer-zoom", { detail: "reset", cancelable: true }),
    );
  input.focus();
  await userEvent.hover(input);
  expect(reset()).toBe(true);
  expect(
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }),
    ),
  ).toBe(true);
  expect(image.width).toBeGreaterThan(700);
  button.focus();
  await userEvent.hover(image);
  await act(() => expect(reset()).toBe(false));
  expect(image.width).toBe(368);
  expect(viewport.scrollTop).toBe(0);
  expect(viewport.scrollLeft).toBe(0);
  await act(() =>
    expect(
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: "+", bubbles: true, cancelable: true }),
      ),
    ).toBe(false),
  );
  expect(image.width).toBe(460);
  expect(screen.container.querySelector("[data-zoom-indicator]")?.textContent).toContain("38%");
  await userEvent.click(screen.getByRole("button", { name: "Reset zoom" }));
  expect(image.width).toBe(368);
});

it("routes shortcuts and menu zoom by pointer across two viewers and the surrounding app", async () => {
  await using screen = await render(
    <div style={{ display: "flex", width: 800 }}>
      {view()}
      {view()}
    </div>,
  );
  const [left, right] = screen.container.querySelectorAll("img");
  const input = screen.container.querySelector("input")!;
  await vi.waitFor(() => expect([left?.width, right?.width]).toEqual([368, 368]));
  const button = left!.closest("button")!;
  button.focus();
  const menu = () =>
    window.dispatchEvent(
      new CustomEvent("qagents-viewer-zoom", { detail: "in", cancelable: true }),
    );
  const key = () =>
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "+", ctrlKey: true, cancelable: true, bubbles: true }),
    );
  await userEvent.hover(right!);
  expect(document.activeElement).toBe(button);
  await act(() => expect(menu()).toBe(false));
  expect([left!.width, right!.width]).toEqual([368, 460]);
  await act(() => expect(key()).toBe(false));
  expect([left!.width, right!.width]).toEqual([368, 575]);
  await userEvent.hover(input);
  expect(document.activeElement).toBe(button);
  expect(menu()).toBe(true);
  expect(key()).toBe(true);
  expect([left!.width, right!.width]).toEqual([368, 575]);
  input.focus();
  await userEvent.hover(left!);
  expect(
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }),
    ),
  ).toBe(true);
  await act(() => expect(menu()).toBe(false));
  expect([left!.width, right!.width]).toEqual([460, 575]);
});

it("zooms a two-finger gesture while preserving an active text selection", async () => {
  await using screen = await render(view());
  const image = screen.container.querySelector("img")!;
  await vi.waitFor(() => expect(image.width).toBe(368));
  const selection = document.getSelection()!;
  selection.selectAllChildren(screen.container.querySelector(".tabular-nums")!);
  try {
    expect(selection.isCollapsed).toBe(false);
    pinch(image, "touchstart", 80);
    expect(pinch(image, "touchmove", 160)).toBe(true);
    expect(image.width).toBe(368);
  } finally {
    selection.removeAllRanges();
  }
  pinch(image, "touchstart", 80);
  await act(() => expect(pinch(image, "touchmove", 160)).toBe(false));
  expect(image.width).toBe(736);
});
