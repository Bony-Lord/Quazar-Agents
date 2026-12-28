import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { NebulaScene } from "./NebulaScene";

const mock = vi.hoisted(() => ({ draw: vi.fn(), load: vi.fn() }));
vi.mock("./nebulaRenderer", () => ({
  makeSkyRenderer: async () => {
    mock.load();
    return mock.draw;
  },
}));

function chat(id: string) {
  return (
    <div key={id} data-chat-canvas style={{ position: "relative", width: 660, height: 580 }}>
      <NebulaScene mode="cinematic" draft={false} threadKey={id} scene="orbit" />
      <div className="messages-timeline-scroll" style={{ height: 360, overflow: "auto" }}>
        <div style={{ height: 5600 }} />
        <div data-code style={{ height: 50, overflow: "auto" }}>
          <div style={{ height: 400 }} />
        </div>
      </div>
    </div>
  );
}

it("retains a ready canvas through thread remounts and follows the chat scroller only", async () => {
  const style = document.createElement("style");
  style.textContent =
    "[data-chat-canvas] > [data-nebula]{display:block!important;position:absolute;inset:0} [data-nebula] canvas{width:100%;height:100%}";
  document.head.append(style);
  try {
    await using view = await render(chat("thread-a"));
    const root = () => document.querySelector<HTMLElement>("[data-chat-canvas] > [data-nebula]")!;
    await vi.waitFor(() => expect(root()?.dataset.rendering).toBe("webgl"), { timeout: 4000 });
    const canvas = root().querySelector("canvas");
    expect(canvas).not.toBeNull();
    for (let i = 0; i < 10; i++) {
      await view.rerender(chat(i % 2 === 0 ? "thread-b" : "thread-a"));
      expect(root().querySelector("canvas")).toBe(canvas);
      expect(root().dataset.rendering).toBe("webgl");
    }
    await view.rerender(chat("thread-b"));
    expect(root().querySelector("canvas")).toBe(canvas);
    expect(root().dataset.rendering).toBe("webgl");
    expect(mock.load).toHaveBeenCalledOnce();
    const list = document.querySelector<HTMLElement>(".messages-timeline-scroll")!;
    list.scrollTop = list.scrollHeight;
    const distance = () => mock.draw.mock.lastCall?.at(-1)?.distance;
    await vi.waitFor(() => expect(distance()).toBe(0), { timeout: 4000 });
    list.scrollTop -= 1300;
    await vi.waitFor(() => expect(distance()).toBeCloseTo(1300, 0), { timeout: 4000 });
    const inner = list.querySelector<HTMLElement>("[data-code]")!;
    inner.scrollTop = 100;
    inner.dispatchEvent(new Event("scroll"));
    const frame = mock.draw.mock.calls.length;
    await vi.waitFor(() => expect(mock.draw.mock.calls.length).toBeGreaterThan(frame + 2), {
      timeout: 3000,
    });
    expect(distance()).toBeCloseTo(1300, 0);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      document.dispatchEvent(new Event("visibilitychange"));
      const paused = mock.draw.mock.calls.length;
      list.scrollTop -= 1400;
      list.dispatchEvent(new Event("scroll"));
      list.scrollTop -= 900;
      list.dispatchEvent(new Event("scroll"));
      expect(mock.draw.mock.calls.length).toBe(paused);
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(distance()).toBeCloseTo(3600, 0);
    } finally {
      hidden.mockRestore();
    }
  } finally {
    style.remove();
  }
});
