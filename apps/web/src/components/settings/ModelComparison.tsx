import type { ServerProvider } from "@t3tools/contracts";
import {
  BENCHMARK_SOURCES,
  DEFAULT_MODEL_BENCHMARKS,
  modelBenchmark,
  type ModelBenchmarkSnapshot,
} from "@t3tools/shared/modelBenchmarks";
import { modelInsights } from "@t3tools/shared/modelInsights";
import { useId, useState } from "react";
import { useUiLocale } from "../../i18n/uiText";
import type { ApiAccounts } from "./GatewaySettings.logic";
import { comparisonModels, initialComparison } from "./ModelComparison.logic";

interface Props {
  providers: readonly ServerProvider[];
  accounts: ApiAccounts;
  snapshot?: ModelBenchmarkSnapshot | undefined;
}

export function ModelComparison(props: Props) {
  const ru = useUiLocale().startsWith("ru");
  const [open, setOpen] = useState(false);
  return (
    <details
      className="min-w-0 rounded-xl border bg-card/30"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
        {ru ? "Сравнить модели" : "Compare models"}
      </summary>
      {open && <ComparisonBody {...props} />}
    </details>
  );
}

function ComparisonBody({ providers, accounts, snapshot = DEFAULT_MODEL_BENCHMARKS }: Props) {
  const locale = useUiLocale();
  const ru = locale.startsWith("ru");
  const id = useId();
  const rows = comparisonModels(providers, accounts, snapshot);
  const [choices, setChoices] = useState<readonly string[]>(() => initialComparison(rows));
  const unknown = ru ? "Нет данных" : "No data";
  return (
    <div className="@container/compare min-w-0 space-y-3 px-4 pb-4 text-xs">
      <p className="text-muted-foreground">
        {ru
          ? "Выберите модель из списка или введите точный ID, включая свой API. Сравнение использует опубликованные результаты. Запросы к моделям не отправляются."
          : "Choose a model or enter its exact ID, including a custom API model. This uses published results and sends no model requests."}
      </p>
      <datalist id={id}>
        {[...rows.keys()].map((key) => (
          <option key={key} value={key} />
        ))}
      </datalist>
      <div className="grid gap-3 @min-[28rem]/compare:grid-cols-2">
        {choices.map((key, i) => {
          const candidate = rows.get(key);
          const slug = candidate?.slug ?? (key.includes(" · ") ? "" : key.trim());
          const { coding, intelligence, sameHarness } = modelBenchmark(
            slug,
            candidate?.driver ?? "",
            snapshot,
          );
          const tags = candidate?.instanceId
            ? modelInsights({ ...candidate, snapshot, locale }).tags.slice(0, 2)
            : [];
          const name = i === 0 ? "A" : "B";
          return (
            <section key={name} className="min-w-0 space-y-3 rounded-lg bg-muted/40 p-3">
              <label className="block font-medium">
                {ru ? "Модель " : "Model "}
                {name}
                <input
                  list={id}
                  type="search"
                  autoComplete="off"
                  maxLength={420}
                  value={key}
                  className="mt-1.5 block h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm"
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) =>
                    setChoices(
                      choices.map((choice, index) => (i === index ? event.target.value : choice)),
                    )
                  }
                />
              </label>
              {tags.length > 0 && (
                <p className="break-words text-muted-foreground">{tags.join(" · ")}</p>
              )}
              <dl className="grid gap-3" aria-live="polite">
                <div>
                  <dt className="text-muted-foreground">
                    Terminal-Bench {snapshot.terminalVersion}
                  </dt>
                  <dd className="mt-1 break-words font-medium tabular-nums">
                    {coding ? coding.score + "%" : unknown}
                  </dd>
                  {coding && (
                    <>
                      <dd className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: Math.min(100, Math.max(0, coding.score)) + "%" }}
                        />
                      </dd>
                      <dd className="mt-1 break-words text-muted-foreground">
                        {coding.harness}
                        {coding.effort !== "unknown" && " · " + coding.effort}
                        {candidate?.instanceId &&
                          !sameHarness &&
                          (ru ? " · другая среда теста" : " · different test environment")}
                      </dd>
                    </>
                  )}
                </div>
                <div>
                  <dt className="text-muted-foreground">AA Intelligence Index</dt>
                  <dd className="mt-1 font-medium tabular-nums">
                    {intelligence?.score ?? unknown}
                  </dd>
                </div>
              </dl>
            </section>
          );
        })}
      </div>
      <p className="text-muted-foreground">
        {ru
          ? "Terminal-Bench показывает долю выполненных задач в терминале. Индекс AA объединяет несколько тестов. Результаты зависят от версии, инструментов и режима."
          : "Terminal-Bench measures the share of terminal tasks completed. The AA index combines several tests. Results depend on the version, tools and settings."}
      </p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        <a className="underline" href={BENCHMARK_SOURCES.coding} target="_blank" rel="noreferrer">
          Terminal-Bench · {(snapshot.codingCheckedAt ?? snapshot.checkedAt).slice(0, 10)}
        </a>
        <a
          className="underline"
          href={BENCHMARK_SOURCES.intelligence}
          target="_blank"
          rel="noreferrer"
        >
          Artificial Analysis ·{" "}
          {(snapshot.intelligenceCheckedAt ?? snapshot.checkedAt).slice(0, 10)}
        </a>
      </div>
    </div>
  );
}
