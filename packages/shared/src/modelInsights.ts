import { isSmartModel } from "./smartModelRouting.ts";
import { isWebChatInstance } from "@t3tools/contracts";
import type { ModelBenchmarkSnapshot } from "./modelBenchmarks.ts";
import { BENCHMARK_SOURCES, DEFAULT_MODEL_BENCHMARKS, modelBenchmark } from "./modelBenchmarks.ts";

export function modelInsights(input: {
  locale?: string;
  slug: string;
  driver: string;
  instanceId: string;
  accountTier?: string | undefined;
  routingRole?: string | undefined;
  snapshot?: ModelBenchmarkSnapshot | undefined;
}) {
  const ru = (input.locale ?? "ru").startsWith("ru");
  const t = (russian: string, english: string) => (ru ? russian : english);
  const { slug, driver, instanceId, accountTier, routingRole } = input;
  if (isSmartModel(slug))
    return {
      tags: [t("Все провайдеры", "All providers"), t("По задаче", "Task-based")],
      detail: t(
        "Авто выбирает конкретную модель перед запуском. При усложнении агент может передать задачу следующей модели.",
        "Auto selects a model at launch and can hand off more complex tasks to another model.",
      ),
    };
  const local = accountTier === "local" || slug.startsWith("ollama-local/");
  const web = isWebChatInstance(instanceId);
  const snapshot = input.snapshot ?? DEFAULT_MODEL_BENCHMARKS;
  const measured = modelBenchmark(slug, driver, snapshot);
  const tags = [
    local
      ? t("Локальная", "Local")
      : web
        ? t("Веб", "Web")
        : accountTier === "free"
          ? t("Бесплатный доступ", "Free access")
          : accountTier === "subscription" || driver === "codex"
            ? t("Подписка", "Subscription")
            : t("Облачная", "Cloud"),
  ];
  if (routingRole === "assistant" || web) tags.push(t("Помощник", "Assistant"));
  else tags.push(t("Агент", "Agent"));
  if (measured.coding) tags.push(`${t("Код", "Coding")} · TB ${measured.coding.score}%`);
  if (measured.intelligence)
    tags.push(`${t("Рассуждения", "Reasoning")} · AA ${measured.intelligence.score}`);
  if (driver === "codex" && slug === "gpt-6.1-terra")
    tags.push(t("Управление ПК", "Desktop control"), t("Изображения", "Images"));
  else if (/gemini|claude|gpt-[56]|vision|(?:^|[-_/])vl(?:[-_/]|$)/i.test(slug))
    tags.push(t("Изображения", "Images"));
  if (!measured.coding && /coder|code|qwen|deepseek/i.test(slug))
    tags.push(t("Профиль: код", "Likely fit for coding"));
  const evidence = [
    measured.coding
      ? `Terminal-Bench ${snapshot.terminalVersion}: ${measured.coding.score}%, ${measured.coding.harness}, effort=${measured.coding.effort}, ${t("проверено", "checked")} ${(snapshot.codingCheckedAt ?? snapshot.checkedAt).slice(0, 10)}. ${BENCHMARK_SOURCES.coding}`
      : t(
          "Сопоставимого результата Terminal-Bench для этой версии нет.",
          "No comparable Terminal-Bench result for this version.",
        ),
    measured.intelligence
      ? `AA Intelligence Index: ${measured.intelligence.score}, ${t("лучший опубликованный режим, проверено", "best published setting, checked")} ${(snapshot.intelligenceCheckedAt ?? snapshot.checkedAt).slice(0, 10)}. ${BENCHMARK_SOURCES.intelligence}`
      : t(
          "Сопоставимого AA Intelligence Index нет.",
          "No comparable AA Intelligence Index result.",
        ),
    t(
      "Результаты зависят от режима, инструментов и поставщика. Профиль оценивается по семейству модели.",
      "Results vary by mode, tools and provider. Suggested uses are estimates based on the model family.",
    ),
    web
      ? t(
          "Веб-адаптер передаёт текст и код. Сайт открывается отдельно.",
          "The web adapter sends text and code. The site opens separately.",
        )
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { tags, detail: evidence };
}
