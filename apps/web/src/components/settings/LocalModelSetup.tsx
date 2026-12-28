import { useEffect, useState } from "react";
import {
  LOCAL_MODEL_IDS,
  WINDOW_HINT_MODEL,
  type DesktopSetupRequest,
  type GatewayConnectInput,
} from "@t3tools/contracts";
import { useUiLocale } from "~/i18n/uiText";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { apiConnection, existingApiAccounts, type ApiAccounts } from "./GatewaySettings.logic";

const endpoint = "http://127.0.0.1:11434/v1";
type Model = (typeof LOCAL_MODEL_IDS)[number];

export function LocalModelSetup({
  accounts,
  disabled,
  connect,
}: {
  accounts: ApiAccounts;
  disabled: boolean;
  connect: (input: GatewayConnectInput) => Promise<boolean>;
}) {
  const ru = useUiLocale().startsWith("ru");
  const t = (russian: string, english: string) => (ru ? russian : english);
  const [installed, setInstalled] = useState<readonly string[]>();
  const [pending, setPending] = useState<DesktopSetupRequest>();
  const [progress, setProgress] = useState<number>();
  const [notice, setNotice] = useState("");
  const [scores, setScores] = useState<Partial<Record<Model, string>>>({});
  const bridge = window.desktopBridge;
  const setup = bridge?.desktopSetup;
  const busy = disabled || !!pending;
  const choices = {
    "gemma3:1b": {
      size: t("≈ 806 МБ", "≈ 806 MB"),
      description: t(
        "Короткие ответы и пересказ. Для сложных задач по коду лучше выбрать модель крупнее.",
        "Short answers and summaries. Prefer a larger model for complex coding tasks.",
      ),
    },
    "qwen2.5-coder:3b": {
      size: t("≈ 1,9 ГБ", "≈ 1.9 GB"),
      description: t(
        "Дополнение и объяснение кода. Проверяйте изменения в нескольких файлах тестами.",
        "Code completion and explanations. Test changes spanning multiple files.",
      ),
    },
    [WINDOW_HINT_MODEL]: {
      size: t("≈ 1,9 ГБ", "≈ 1.9 GB"),
      description: t(
        "Локальные подсказки для выбранного окна. Включаются в помощнике. Мелкий текст и детали модель может прочитать неверно.",
        "Local hints for one window. Turn them on in the assistant. Small text and details may be misread.",
      ),
    },
    "qwen3:8b": {
      size: t("≈ 5,2 ГБ", "≈ 5.2 GB"),
      description: t(
        "Диалог и рассуждение. Требует больше памяти, на процессоре может работать медленно.",
        "Chat and reasoning. Uses more memory and can be slow on CPU.",
      ),
    },
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- poll the native download only while its progress is visible
  useEffect(() => {
    if (!setup || pending?.action !== "pull") return;
    let live = true;
    let timer: number;
    const poll = () => {
      void setup({ action: "pullStatus" })
        .then((data) => {
          if (live && data.pulling === pending.model) setProgress(data.progress);
        })
        .catch(() => undefined)
        .finally(() => {
          if (live) timer = window.setTimeout(poll, 1000);
        });
    };
    timer = window.setTimeout(poll, 1000);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [setup, pending]);
  if (!setup) return null;
  const run = async (input: DesktopSetupRequest) => {
    if (busy) return;
    setPending(input);
    setNotice("");
    setProgress(undefined);
    try {
      const data = await setup(input);
      if (data.error === "cancelled") {
        setNotice(t("Отменено", "Cancelled"));
        return;
      }
      if (data.error === "busy") {
        setNotice(t("Уже идёт загрузка.", "A download is in progress."));
        return;
      }
      if (data.error) throw Error(data.error);
      if (data.models) setInstalled(data.models);
      if (input.action === "installOllama")
        setNotice(
          t(
            "Запустите Ollama и нажмите «Проверить установку».",
            "Start Ollama and click Check installation.",
          ),
        );
      if (input.action === "testModel" && data.elapsedMs !== undefined) {
        const result =
          (data.matched ? t("Ответ OK", "Replied OK") : t("Другой ответ", "Unexpected response")) +
          " · " +
          data.elapsedMs +
          t(" мс", " ms");
        setScores((old) => ({ ...old, [input.model]: result }));
      }
    } catch {
      if (input.action === "listModels") setInstalled(undefined);
      setNotice(
        t(
          "Проверьте, запущена ли Ollama, и свободное место на диске. Для загрузки нужен интернет.",
          "Check that Ollama is running and there is enough disk space. Downloads require internet access.",
        ),
      );
    } finally {
      setPending(undefined);
    }
  };
  const existing = existingApiAccounts("loopback", accounts);
  const add = async (model: Model) => {
    if (busy) return;
    const draft = apiConnection({
      choice: "loopback",
      accounts,
      selected: "",
      newId: randomUUID(),
      separate: true,
      name: "Ollama · " + model,
      models: model,
      url: endpoint,
      apiKey: "",
    });
    if (draft && (await connect(draft)))
      setNotice(
        t("Модель подключена. Выберите её в чате.", "Connected. Select the model in chat."),
      );
  };
  return (
    <details className="min-w-0 px-3 py-3 text-sm sm:px-4">
      <summary className="cursor-pointer font-medium">
        {t("Локальные модели · Ollama", "Local models · Ollama")}
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        {t(
          "Скачивание требует интернета. Чат и тест работают через 127.0.0.1:11434. Время первого ответа включает загрузку модели в память. Это проверка запуска, а не оценка качества.",
          "Downloads require internet access. Chat and tests use 127.0.0.1:11434. First response time includes loading the model into memory. This test checks startup only.",
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void run({ action: "listModels" })}
        >
          {t("Проверить установку", "Check installation")}
        </Button>
        {bridge.getClientPlatform?.() === "win32" && installed === undefined && (
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void run({ action: "installOllama", russian: ru })}
          >
            {t("Установить Ollama", "Install Ollama")}
          </Button>
        )}
        <a
          target="_blank"
          rel="noreferrer"
          className="self-center text-xs underline"
          href="https://ollama.com/download"
        >
          {t("Сайт Ollama", "Ollama downloads")}
        </a>
      </div>
      {installed && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t(
            "Ollama доступна. Установлено из списка",
            "Ollama is running. Installed from this list",
          )}{" "}
          · {installed.length}/{LOCAL_MODEL_IDS.length}
        </p>
      )}
      {LOCAL_MODEL_IDS.map((model) => {
        const ready = installed?.includes(model);
        const connected = existing.some(
          (a) =>
            a.url === endpoint &&
            a.models.split(", ").includes(model) &&
            accounts[a.id]?.enabled &&
            !accounts[a.id]?.hidden,
        );
        const pulling = pending?.action === "pull" && pending.model === model;
        return (
          <div
            key={model}
            className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3"
          >
            <div className="min-w-0 flex-1 basis-52">
              <a
                target="_blank"
                rel="noreferrer"
                className="font-medium underline"
                href={"https://ollama.com/library/" + model}
              >
                {model}
              </a>
              <span className="ml-2 text-xs text-muted-foreground">{choices[model].size}</span>
              <p className="mt-1 text-xs text-muted-foreground">{choices[model].description}</p>
              {scores[model] && (
                <p role="status" className="mt-1 text-xs">
                  {scores[model]}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {pulling ? (
                <>
                  <span className="text-xs">
                    {progress === undefined
                      ? t("Обработка файлов…", "Processing files…")
                      : t("Текущий файл", "Current file") +
                        " · " +
                        progress.toLocaleString(ru ? "ru" : "en", {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        }) +
                        "%"}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    onClick={() =>
                      void setup({ action: "cancelPull" }).catch(() =>
                        setNotice(t("Не удалось отменить", "Could not cancel")),
                      )
                    }
                  >
                    {t("Отменить", "Cancel")}
                  </Button>
                </>
              ) : ready ? (
                <>
                  <Button
                    size="sm"
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run({ action: "testModel", model, russian: ru })}
                  >
                    {t("Проверить", "Test")}
                  </Button>
                  <Button
                    size="sm"
                    type="button"
                    disabled={busy || connected}
                    onClick={() => void add(model)}
                  >
                    {connected ? t("Подключено", "Connected") : t("Подключить", "Connect")}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={busy || !installed}
                  onClick={() => void run({ action: "pull", model, russian: ru })}
                >
                  {t("Скачать", "Download")}
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {(pending || notice) && (
        <p role="status" className="mt-2 text-xs">
          {pending ? t("Выполняется…", "Working…") : notice}
        </p>
      )}
    </details>
  );
}
