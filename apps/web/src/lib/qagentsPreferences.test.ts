import { expect, it, vi } from "vite-plus/test";
import { migrateQagentsPreferences } from "./qagentsPreferences";

function storage(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  return {
    get length() {
      return values.size;
    },
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    clear: () => values.clear(),
    values,
  };
}

it("moves only the application's preferences, keeping panel visibility per tab and thread", () => {
  const localStorage = storage({
    "mtcode:computer-view-settings": '{"remoteControl":false}',
    "mtcode:work-panel:layout:v1": '{"width":564}',
    "mtcode.connect-provider": "t3",
    "mt-code.sky-location.v1": '{"name":"Old"}',
    "qagents.sky-location.v1": '{"name":"New"}',
    "mtcode:unrelated": "leave alone",
  });
  const sessionStorage = storage({
    "mtcode:work:environment:1": "open",
    "mtcode:work:environment:2": "closed",
    "qagents:work:environment:2": "open",
  });
  migrateQagentsPreferences({ localStorage, sessionStorage });
  expect(Object.fromEntries(localStorage.values)).toEqual({
    "qagents:computer-view-settings": '{"remoteControl":false}',
    "qagents:work-panel:layout:v1": '{"width":564}',
    "qagents.connect-provider": "t3",
    "qagents.sky-location.v1": '{"name":"New"}',
    "mtcode:unrelated": "leave alone",
  });
  expect(Object.fromEntries(sessionStorage.values)).toEqual({
    "qagents:work:environment:1": "open",
    "qagents:work:environment:2": "open",
  });
  localStorage.removeItem("qagents.sky-location.v1");
  migrateQagentsPreferences({ localStorage, sessionStorage });
  expect(localStorage.getItem("qagents.sky-location.v1")).toBeNull();
});

it("survives blocked storage and keeps the original value if the new copy cannot be written", () => {
  const localStorage = storage({ "mtcode.connect-provider": "t3" });
  const sessionStorage = storage({ "mtcode:work:environment:1": "open" });
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  migrateQagentsPreferences({ localStorage, sessionStorage });
  expect(localStorage.getItem("mtcode.connect-provider")).toBe("t3");
  expect(sessionStorage.getItem("qagents:work:environment:1")).toBe("open");
  const blocked = {
    get localStorage(): Storage {
      throw new Error("denied");
    },
    get sessionStorage(): Storage {
      throw new Error("denied");
    },
  };
  expect(() => migrateQagentsPreferences(blocked)).not.toThrow();
});
