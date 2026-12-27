import { useState } from "react";
import {
  gatewayServices,
  FREE_CHAT_SERVICES,
  type EnvironmentId,
  type GatewayConnectInput,
} from "@t3tools/contracts";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  apiConnection,
  apiDefaults,
  existingApiAccounts,
  type ApiChoice,
  type ApiAccounts,
} from "./GatewaySettings.logic";

const choices: readonly ApiChoice[] = ["loopback", "gigachat", ...gatewayServices];
const selectStyle = "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm";

function ConnectionForm({
  choice,
  accounts,
  disabled,
  connect,
}: {
  choice: ApiChoice;
  accounts: ApiAccounts;
  disabled: boolean;
  connect: (input: GatewayConnectInput) => Promise<boolean>;
}) {
  const defaults = apiDefaults(choice);
  const existing = existingApiAccounts(choice, accounts);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [url, setUrl] = useState<string>(defaults.url);
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState(defaults.models);
  const [newId, setNewId] = useState(() => randomUUID());
  const editable = choice === "custom" || choice === "loopback";
  const switchAccount = (id: string) => {
    const account = existing.find((item) => item.id === id);
    setSelected(id);
    setName(account?.name ?? "");
    setUrl(account?.url ?? defaults.url);
    setModels(account?.models ?? defaults.models);
    setApiKey("");
  };
  const draft = apiConnection({ choice, accounts, selected, newId, name, models, apiKey, url });
  return (
    <form
      className="flex w-full min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft || disabled) return;
        setApiKey("");
        void connect(draft).then((ok) => {
          if (!ok) return;
          switchAccount("");
          setNewId(randomUUID());
        });
      }}
    >
      {existing.length > 0 && (
        <select
          aria-label="Аккаунт API"
          className={selectStyle}
          disabled={disabled}
          value={selected}
          onChange={(event) => switchAccount(event.target.value)}
        >
          <option value="">Добавить отдельный аккаунт</option>
          {existing.map((item) => (
            <option key={item.id} value={item.id}>
              Обновить · {item.name}
            </option>
          ))}
        </select>
      )}
      <Input
        aria-label="Название аккаунта"
        placeholder={"Название · " + defaults.label}
        value={name}
        disabled={disabled}
        maxLength={100}
        onChange={(event) => setName(event.target.value)}
      />
      {editable ? (
        <Input
          aria-label="Адрес API"
          type="url"
          required
          value={url}
          disabled={disabled}
          maxLength={2048}
          placeholder="https://api.example.com/v1"
          onChange={(event) => {
            setUrl(event.target.value);
            setApiKey("");
          }}
        />
      ) : (
        <div className="break-all font-mono text-xs text-muted-foreground">{defaults.url}</div>
      )}
      {choice !== "loopback" && (
        <Input
          aria-label="Ключ API"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          required
          value={apiKey}
          disabled={disabled}
          maxLength={2048}
          placeholder={choice === "gigachat" ? "Ключ авторизации GigaChat" : "Ключ API"}
          onChange={(event) => setApiKey(event.target.value)}
        />
      )}
      <Input
        aria-label="Идентификаторы моделей"
        value={models}
        maxLength={8192}
        disabled={disabled}
        placeholder={choice === "custom" ? "model-a, model-b" : "Модели из каталога API"}
        required={choice === "custom"}
        onChange={(event) => setModels(event.target.value)}
      />
      <div className="text-xs text-muted-foreground">
        {choice === "samp"
          ? "Qwen подключается напрямую. При ошибке 403 subscription_required подтвердите подписку в боте DotAi."
          : choice === "custom"
            ? "Укажите ID моделей через запятую. Поддерживается HTTPS и /chat/completions."
            : choice === "gigachat"
              ? "Личный API GigaChat. MT обновит токен доступа автоматически."
              : choice === "openrouter-free"
                ? "Только текстовые модели с подтверждённой нулевой ценой. Нужен ваш ключ OpenRouter."
                : "Укажите ID моделей через запятую или оставьте поле пустым для загрузки каталога."}
      </div>
      <Button size="sm" type="submit" disabled={disabled || !draft}>
        {selected ? "Обновить аккаунт" : "Добавить аккаунт"}
      </Button>
    </form>
  );
}

export function GatewaySettings({
  environmentId,
  accounts,
  canConnect,
  local,
}: {
  environmentId: EnvironmentId;
  accounts: ApiAccounts;
  canConnect: boolean;
  local: boolean;
}) {
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: true });
  const [choice, setChoice] = useState<ApiChoice>("samp");
  const [pending, setPending] = useState<"install" | "refresh" | "connect" | null>(null);
  const [notice, setNotice] = useState("");
  const disabled = !canConnect || pending !== null;
  const run = async (
    action: "install" | "refresh" | "connect",
    gatewayConnection?: GatewayConnectInput,
  ) => {
    if (disabled) return false;
    setPending(action);
    setNotice("");
    try {
      const result = await update({
        environmentId,
        input: {
          patch: {},
          ...(gatewayConnection
            ? { gatewayConnection }
            : action === "install"
              ? { installFreeModels: true }
              : { refreshFreeModels: true }),
        },
      });
      if (result._tag !== "Success") return false;
      if (action === "install") {
        const instances: ApiAccounts = result.value.providerInstances;
        const summary = Object.entries(FREE_CHAT_SERVICES).map(([service, { label, id }]) => {
          const account = instances[id];
          const config = account?.config as {
            directChat?: { service?: string };
            customModels?: unknown;
          };
          const count =
            config?.directChat?.service === service && Array.isArray(config.customModels)
              ? config.customModels.length
              : 0;
          return (
            label +
            " · " +
            (account?.enabled && !account.hidden && !account.freeAccountPaused && count
              ? count + " в каталоге"
              : "недоступен")
          );
        });
        setNotice(summary.join("   /   "));
      } else
        setNotice(
          action === "connect"
            ? "Подключение сохранено. Выберите модель в чате."
            : "Каталоги обновлены.",
        );
      return true;
    } finally {
      setPending(null);
    }
  };
  return (
    <SettingsSection title="Модели и API">
      <SettingsRow
        title="Бесплатные модели в один клик"
        serverScoped
        description="MT запросит каталоги Kilo и OpenCode Zen без ключа и отправит «Say OK». Подключатся текстовые модели ответивших сервисов. Лимиты меняются. Сервисы могут сохранять запросы."
        control={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={disabled} onClick={() => void run("install")}>
              {pending === "install" ? "Проверяем доступ…" : "Подключить бесплатно"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void run("refresh")}
            >
              {pending === "refresh" ? "Обновляем…" : "Обновить каталоги"}
            </Button>
          </div>
        }
      />
      <SettingsRow
        title="Прямой API"
        serverScoped
        description="Текстовый чат без фоновых шлюзов. У каждого аккаунта отдельный ключ. Тарифы определяет сервис. Аккаунты с неизвестной ценой доступны для ручного выбора."
        control={
          <div className="flex w-full min-w-0 flex-col gap-2 sm:w-80">
            <select
              aria-label="Сервис API"
              className={selectStyle}
              value={choice}
              disabled={disabled}
              onChange={(event) => {
                setChoice(event.target.value as ApiChoice);
                setNotice("");
              }}
            >
              {choices.map((id) => (
                <option key={id} value={id}>
                  {apiDefaults(id).label}
                </option>
              ))}
            </select>
            <ConnectionForm
              key={choice}
              accounts={accounts}
              disabled={disabled}
              choice={choice}
              connect={(input) => run("connect", input)}
            />
          </div>
        }
      />
      {notice && (
        <div role="status" className="px-3 py-2 text-sm text-muted-foreground">
          {notice}
        </div>
      )}
      {local && (
        <SettingsRow
          title="Установленные программы"
          serverScoped
          description="Подключить уже установленный GigaCode CLI или локальный OmniRoute."
          control={
            <div className="flex flex-wrap gap-2">
              {(["gigacode", "omniroute"] as const).map((presetId) => (
                <Button
                  key={presetId}
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => void run("connect", { presetId })}
                >
                  {presetId === "gigacode" ? "GigaCode CLI" : "OmniRoute"}
                </Button>
              ))}
            </div>
          }
        />
      )}
    </SettingsSection>
  );
}
