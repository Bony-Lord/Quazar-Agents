import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts";
import { personalizationInstructions, selectBuiltInSkills } from "@t3tools/shared/builtInSkills";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { AgentPreferencesForm } from "./AgentPreferences";
import "~/index.css";

it("keeps a failed draft, writes the edited profile and reads it on reopening", async () => {
  let stored: Pick<ServerSettings, "agentPersonalization"> = {};
  let offline = true;
  const form = () => (
    <AgentPreferencesForm
      ru
      canWrite
      settings={stored}
      area="agent-personalization"
      save={(patch, callbacks) => {
        if (offline) {
          callbacks.onFailed();
          return;
        }
        stored = patch;
        callbacks.onSaved();
      }}
    />
  );
  await using view = await render(form());
  const name = page.getByRole("textbox", { name: "Как к тебе обращаться" });
  await name.fill("  Дима ");
  await page.getByRole("textbox", { name: "Язык ответа" }).fill("Русский");
  await page.getByRole("button", { name: "Кратко" }).click();
  await page
    .getByRole("textbox", { name: "Пожелания к ответам" })
    .fill("Показывай команды для Windows");
  const save = page.getByRole("button", { name: "Сохранить" });
  await save.click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(name).toHaveValue("  Дима ");
  expect(stored).toEqual({});
  offline = false;
  await save.click();
  await view.rerender(form());
  await expect.element(name).toHaveValue("Дима");
  expect(stored.agentPersonalization).toEqual({
    name: "Дима",
    language: "Русский",
    detail: "brief",
    instructions: "Показывай команды для Windows",
  });
  expect(personalizationInstructions(stored.agentPersonalization)).toContain("Windows");
  await page.getByRole("button", { name: "По умолчанию" }).click();
  await page.getByRole("button", { name: "Отмена" }).click();
  await expect.element(name).toHaveValue("Дима");
  await page.getByRole("button", { name: "По умолчанию" }).click();
  await save.click();
  expect(personalizationInstructions(stored.agentPersonalization)).toBe("");
});

it("persists priority and excludes disabled skills from agent selection", async () => {
  const saved: ServerSettingsPatch[] = [];
  await using _view = await render(
    <AgentPreferencesForm
      ru
      canWrite
      settings={{}}
      area="built-in-skills"
      save={(patch, callbacks) => {
        saved.push(patch);
        callbacks.onSaved();
      }}
    />,
  );
  await page.getByRole("button", { name: "Выше · Бесплатные модели" }).click();
  await page.getByRole("switch", { name: "Координация агентов" }).click();
  await page.getByRole("button", { name: "Сохранить" }).click();
  const priority = saved[0]?.agentSkillPreferences;
  expect(priority?.order[0]).toBe("free-api");
  expect(
    selectBuiltInSkills("$agent-work $skill-vetter $free-api", priority).map((s) => s.name),
  ).toEqual(["free-api", "skill-vetter"]);
});

it("previews the unsaved skill selection locally without persisting the example", async () => {
  const saved: ServerSettingsPatch[] = [];
  await using _view = await render(
    <AgentPreferencesForm
      ru
      canWrite
      settings={{}}
      area="built-in-skills"
      save={(patch, callbacks) => {
        saved.push(patch);
        callbacks.onSaved();
      }}
    />,
  );
  await page.getByText("Проверить подбор навыков").click();
  const example = page.getByRole("textbox", { name: "Пример запроса" });
  await example.fill("Найди бесплатный ИИ и проверь $context-mode $agent-work");
  const lead = page.getByRole("group", { name: "Основной агент" });
  const helper = page.getByRole("group", { name: "Помощник" });
  const results = () =>
    [lead, helper].map((group) =>
      Array.from(group.element().querySelectorAll("[data-skill]"), (chip) =>
        chip.getAttribute("data-skill"),
      ),
    );
  await expect
    .poll(results)
    .toEqual([["agent-work", "context-mode", "free-api"], ["context-mode"]]);
  await page.getByRole("switch", { name: "Бесплатные модели" }).click();
  await expect.poll(results).toEqual([["agent-work", "context-mode"], ["context-mode"]]);
  expect(saved).toEqual([]);
  await page.getByRole("button", { name: "Сохранить" }).click();
  expect(saved).toHaveLength(1);
  expect(JSON.stringify(saved)).not.toContain("Найди");
  await page.getByRole("button", { name: "Очистить пример" }).click();
  await expect.element(example).toHaveValue("");
});
