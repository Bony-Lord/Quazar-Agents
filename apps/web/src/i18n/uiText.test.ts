import { expect, it } from "vite-plus/test";
import russian from "./translations/ru-ui.json";
import { uiText, uiFormat } from "./uiText";

it("preserves indexed substitutions and whitespace when switching between Russian and English", () => {
  const placeholders = (text: string) => (text.match(/\{\d+\}/gu) ?? []).sort().join();
  expect(
    Object.entries(russian).filter(
      ([source, translated]) =>
        !translated.trim() || placeholders(source) !== placeholders(translated),
    ),
  ).toEqual([]);
  const pattern = "Usage limits · {0}";
  expect(uiFormat(pattern, ["$&"], "en")).toBe("Usage limits · $&");
  expect(uiFormat(" " + pattern + " ", ["$&"], "ru-RU")).toBe(" Лимиты · $& ");
  const actions = ["Choose a model", "Choose a provider"].map((key) => uiText(key, "ru"));
  expect(actions[0]).toMatch(/модел/iu);
  expect(actions[1]).toMatch(/провайдер/iu);
});
