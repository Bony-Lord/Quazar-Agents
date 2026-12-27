import {
  AuthSettingsWriteScope,
  MT_PROFILE_ARCHIVE_LIMIT,
  type DesktopBridge,
  type DesktopProfileSyncRequest,
  type EnvironmentId,
  type ServerSettings,
} from "@t3tools/contracts";
import { ArrowLeftRightIcon } from "lucide-react";
import { useState } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { useUiLocale } from "../../i18n/uiText";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  decryptProfile,
  encryptProfile,
  exportProfile,
  fileForProfile,
  planProfile,
  type TransferProfile,
} from "./ProfileSync.logic";
import { SettingsSection } from "./settingsLayout";

type Plan = ReturnType<typeof planProfile>;
type Props = {
  ru: boolean;
  settings: Pick<ServerSettings, "providerInstances" | "agentWorkModes" | "agentSkillPreferences">;
  sync?: DesktopBridge["syncProfile"];
  apply: (plan: Plan) => Promise<void>;
};

function downloadText(name: string, text: string) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function ProfileOnMachine({ environmentId, ru }: { environmentId: EnvironmentId; ru: boolean }) {
  const settings = useEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const update = useUpdateEnvironmentSettings(environmentId);
  if (!canWrite)
    return <p>{ru ? "Нужно право менять настройки." : "Settings write access required."}</p>;
  const apply = async ({ changes, patch }: Plan) => {
    for (const change of changes) {
      const result = await persist(change);
      if (result._tag === "Failure") throw new Error("apply");
    }
    if (Object.keys(patch).length) {
      await new Promise<void>((resolve, reject) => {
        update(patch, { onSaved: resolve, onFailed: () => reject(new Error("apply")) });
      });
    }
  };
  return (
    <ProfileSyncForm
      ru={ru}
      settings={settings}
      apply={apply}
      sync={window.desktopBridge?.syncProfile}
    />
  );
}

export function ProfileSync() {
  const { environments } = useEnvironments();
  const ru = useUiLocale().startsWith("ru");
  const machines = environments.filter(
    (item) => item.connection.phase === "connected" && item.serverConfig,
  );
  return (
    <SettingsSection
      id="profile-sync"
      title={ru ? "Перенос между компьютерами" : "Transfer between computers"}
      icon={<ArrowLeftRightIcon className="size-4 text-muted-foreground" />}
    >
      <div className="space-y-2 px-4 pb-3 text-sm">
        <p className="text-xs text-muted-foreground">
          {ru
            ? "Зашифрованный файл или личный закрытый репозиторий GitHub. Ключи, сеансы, локальные команды и личные инструкции остаются на устройстве. После переноса войди в новые аккаунты."
            : "Use an encrypted file or your own private GitHub repository. Keys, sessions, commands and personal instructions stay on this device. Sign in to new accounts after transfer."}
        </p>
        {machines.length === 0 && (
          <p>{ru ? "Подключись к компьютеру." : "Connect to a machine."}</p>
        )}
        {machines.map((machine) => (
          <details key={machine.environmentId}>
            <summary className="cursor-pointer py-1 font-medium">{machine.label}</summary>
            <ProfileOnMachine environmentId={machine.environmentId} ru={ru} />
          </details>
        ))}
      </div>
    </SettingsSection>
  );
}

export function ProfileSyncForm({ ru, settings, sync, apply }: Props) {
  const t = (ruText: string, enText: string) => (ru ? ruText : enText);
  const [github, setGithub] = useState(false);
  const [repository, setRepository] = useState("");
  const [password, setPassword] = useState("");
  const [accounts, setAccounts] = useState(true);
  const [preferences, setPreferences] = useState(true);
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<TransferProfile>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState<string | null>();
  const repo = repository.trim();
  const canOpen = password.trim().length >= 12 && (!github || repo.includes("/"));
  const plan = preview
    ? planProfile(
        {
          ...preview,
          accounts: accounts ? preview.accounts : [],
          ...(preferences ? {} : { preferences: {} }),
        },
        settings,
      )
    : undefined;
  const clear = () => {
    setPassword("");
    setPreview(undefined);
    setRevision(undefined);
    setError("");
    setMessage("");
  };
  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setMessage("");
    setError("");
    try {
      await action();
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : "";
      const errors: Record<string, string> = {
        owner: t("Укажи собственный репозиторий GitHub.", "Choose your own GitHub repository."),
        "private-only": t(
          "Нужен закрытый репозиторий без форка.",
          "Choose a private, non-fork repository.",
        ),
        missing: t(
          "Репозиторий не найден. Проверь имя или создай новый.",
          "Repository missing. Verify its name or create it.",
        ),
        conflict: t(
          "Версия изменилась. Сначала прочитай архив заново.",
          "The revision changed. Read the archive again first.",
        ),
        cli: t(
          "Установи GitHub CLI и войди через gh auth login.",
          "Install GitHub CLI and sign in with gh auth login.",
        ),
        github: t(
          "Проверь подключение и доступ GitHub CLI.",
          "Check your connection and GitHub CLI permissions.",
        ),
        empty: t("В репозитории пока нет архива.", "There is no archive in this repository yet."),
        file: t(
          "Выбери текст UTF-8 до 256 КиБ без секретов.",
          "Select UTF-8 text up to 256 KiB without credentials.",
        ),
        apply: t(
          "Перенос остановлен. Уже внесённые изменения сохранены. Проверь список и повтори.",
          "Transfer stopped. Previous changes were saved. Review the list and retry.",
        ),
      };
      setError(
        Object.hasOwn(errors, code)
          ? errors[code]!
          : t(
              "Проверь пароль, имя репозитория и формат архива.",
              "Check the password, repository name and archive format.",
            ),
      );
      setRevision(undefined);
    }
    setPending(false);
  };
  const request = async (input: DesktopProfileSyncRequest) => {
    if (!sync) throw new Error("cli");
    const result = await sync(input);
    if ("error" in result) throw new Error(result.error);
    return result;
  };
  const open = async (source?: File) => {
    if (source && source.size > MT_PROFILE_ARCHIVE_LIMIT) throw new Error("archive");
    const archive = source
      ? await source.text()
      : (await request({ action: "read", repository: repo })).archive;
    if (!archive) throw new Error("empty");
    const data = await decryptProfile(archive, password);
    clear();
    // The file picker unmounts while reviewing the import. Do not retain an
    // invisible attachment for the next export.
    setFile(undefined);
    setNote("");
    setAccounts(data.accounts.length > 0);
    setPreferences(Boolean(data.preferences));
    setPreview(data);
  };
  const save = async () => {
    const data = exportProfile(settings, {
      accounts,
      preferences,
      note,
      ...(file ? { file: await fileForProfile(file) } : {}),
    });
    const archive = await encryptProfile(data, password);
    if (github) {
      if (revision === undefined) {
        const current = await request({ action: "read", repository: repo });
        if (current.archive) {
          await decryptProfile(current.archive, password);
          if (!current.revision) throw new Error("archive");
          setRevision(current.revision);
          setMessage(
            t(
              "В GitHub уже есть архив. Подтверди замену текущей версии.",
              "An archive exists on GitHub. Confirm replacing the current revision.",
            ),
          );
          return;
        }
      }
      await request({ action: "write", repository: repo, archive, revision: revision ?? null });
    } else {
      downloadText("mt-profile.mt", archive);
    }
    clear();
    setMessage(
      github
        ? t("Архив сохранён в GitHub.", "Saved to GitHub.")
        : t("Начато скачивание архива.", "Archive download started."),
    );
  };
  const showAccounts = !preview || preview.accounts.length > 0;
  const showPreferences = !preview || Boolean(preview.preferences);
  return (
    <div className="pt-2">
      <fieldset disabled={pending} className="flex min-w-0 flex-col gap-3 text-sm">
        {!preview && (
          <>
            {sync && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={github}
                  onChange={(event) => {
                    clear();
                    setGithub(event.target.checked);
                  }}
                />
                {t(
                  "Использовать личный закрытый репозиторий GitHub",
                  "Use my private GitHub repository",
                )}
              </label>
            )}
            {github && (
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-40 flex-1">
                  {t("Репозиторий", "Repository")}
                  <Input
                    placeholder="owner/mt-private"
                    value={repository}
                    onChange={(event) => {
                      clear();
                      setRepository(event.target.value);
                    }}
                  />
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!repo.includes("/")}
                  onClick={() =>
                    void run(async () => {
                      await request({ action: "create", repository: repo });
                      setRevision(undefined);
                      setMessage(t("Закрытый репозиторий создан.", "Private repository created."));
                    })
                  }
                >
                  {t("Создать закрытый репозиторий", "Create private repository")}
                </Button>
              </div>
            )}
            <label>
              {t("Пароль архива · от 12 символов", "Archive password · at least 12 characters")}
              <Input
                type="password"
                autoComplete="new-password"
                maxLength={1024}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setRevision(undefined);
                  setMessage("");
                }}
              />
            </label>
            {github ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!canOpen}
                onClick={() => void run(() => open())}
              >
                {t("Прочитать из GitHub", "Read from GitHub")}
              </Button>
            ) : (
              <label>
                {t("Открыть архив", "Open archive")}
                <Input
                  type="file"
                  accept=".mt"
                  disabled={!canOpen}
                  onChange={(event) => {
                    const archive = event.target.files?.[0];
                    event.target.value = "";
                    if (archive) void run(() => open(archive));
                  }}
                />
              </label>
            )}
          </>
        )}
        <p className="font-medium">
          {preview
            ? t("Проверь перед применением", "Review before applying")
            : t("Создать архив", "Create archive")}
        </p>
        {showAccounts && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={accounts}
              onChange={(event) => setAccounts(event.target.checked)}
            />
            {t("Провайдеры и названия аккаунтов", "Providers and account names")}
          </label>
        )}
        {showPreferences && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={preferences}
              onChange={(event) => setPreferences(event.target.checked)}
            />
            {t("Режимы работы и приоритеты навыков", "Work modes and skill priorities")}
          </label>
        )}
        {preview && plan ? (
          <div className="space-y-2">
            {accounts && (
              <ul className="max-h-40 overflow-auto text-xs">
                {plan.changes.map((change) => (
                  <li key={change.instanceId} className="break-all">
                    {change.operation === "create"
                      ? t("Новый, выключен", "New, disabled")
                      : t("Обновить название", "Rename")}{" "}
                    · {change.instanceId}
                    {change.operation !== "remove" &&
                      change.instance.displayName &&
                      " · " + change.instance.displayName}
                  </li>
                ))}
                {plan.skipped.map((id) => (
                  <li key={id}>
                    {t("Пропустить", "Skip")} · {id}
                  </li>
                ))}
              </ul>
            )}
            {preferences && preview.preferences && (
              <p className="break-words text-xs text-muted-foreground">
                {t("Заменить локальные настройки", "Replace local preferences")} ·{" "}
                {[
                  ...(preview.preferences.agentWorkModes ?? []),
                  ...(preview.preferences.agentSkillPreferences?.order ?? []),
                ].join(", ")}
                {preview.preferences.agentSkillPreferences?.disabled.length
                  ? " · " +
                    t("Отключить", "Disable") +
                    " " +
                    preview.preferences.agentSkillPreferences.disabled.join(", ")
                  : ""}
              </p>
            )}
            {preview.note && (
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs">
                {preview.note}
              </pre>
            )}
            <div className="flex flex-wrap gap-2">
              {preview.note && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => downloadText("mt-context.txt", preview.note)}
                >
                  {t("Сохранить контекст", "Save context")}
                </Button>
              )}
              {preview.file && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (preview.file) downloadText(preview.file.name, preview.file.text);
                  }}
                >
                  {t("Скачать", "Download")} · {preview.file.name}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={clear}>
                {t("Закрыть", "Close")}
              </Button>
              <Button
                size="sm"
                disabled={!plan.changes.length && !Object.keys(plan.patch).length}
                onClick={() =>
                  void run(async () => {
                    await apply(plan);
                    clear();
                    setMessage(t("Настройки перенесены.", "Settings transferred."));
                  })
                }
              >
                {t("Применить выбранное", "Apply selection")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <label>
              {t("Контекст или фрагмент истории", "Context or history excerpt")}
              <Textarea
                rows={2}
                maxLength={16384}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <label>
              {t("Текстовый файл до 256 КиБ", "Text file up to 256 KiB")}
              <Input
                type="file"
                accept=".md,.txt,.csv,.log,.json"
                onChange={(event) => setFile(event.target.files?.[0])}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              {t(
                "Проверь текст и файл на наличие секретов. Пароль восстановить нельзя.",
                "Check the text and file for secrets. A lost password cannot be recovered.",
              )}
            </p>
            <Button
              size="sm"
              disabled={!canOpen || !(accounts || preferences || note || file)}
              onClick={() => void run(save)}
            >
              {github
                ? revision
                  ? t("Заменить архив в GitHub", "Replace GitHub archive")
                  : t("Записать в GitHub", "Write to GitHub")
                : t("Скачать зашифрованный архив", "Download encrypted archive")}
            </Button>
          </>
        )}
      </fieldset>
      {pending && <p role="status">{t("Обработка…", "Working…")}</p>}
      {message && (
        <p role="status" className="mt-2 text-xs">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
