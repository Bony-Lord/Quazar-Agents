import type { DesktopSkillUpdateRequest, DesktopSkillUpdateResult } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

export function SkillSubscriptions({ onSaved }: { onSaved: () => void }) {
  const manage = window.desktopBridge?.manageSkills;
  const [result, setResult] = useState<DesktopSkillUpdateResult>({ installed: [] });
  const [source, setSource] = useState("");
  const [automatic, setAutomatic] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the desktop-managed inventory once on mount and ignore a reply after leaving the page.
  useEffect(() => {
    if (!manage) return;
    let current = true;
    void manage({ action: "list" })
      .then((data) => {
        if (current) {
          setResult((previous) =>
            previous.preview || previous.installed.length ? previous : data,
          );
          if (data.error) setError(data.error);
        }
      })
      .catch(() => {
        if (current) setError("Не удалось прочитать список подписок.");
      });
    return () => {
      current = false;
    };
  }, [manage]);
  if (!manage) return null;
  const run = async (req: DesktopSkillUpdateRequest) => {
    if (pending) return;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const next = await manage(req);
      setResult(next);
      if (next.error) {
        setError(next.error);
        return;
      }
      if (next.preview) {
        setAutomatic(
          next.installed.find((sub) => sub.source === next.preview?.source)?.automatic ?? false,
        );
        setSource(next.preview.source);
      }
      if (req.action === "install") {
        onSaved();
        setSource("");
        setNotice(
          "Файл сохранён в ~/.agents/skills. Откройте новый диалог, чтобы агент увидел изменения.",
        );
      }
      if (req.action === "unlink") setNotice("Подписка отключена. Файл навыка остался на месте.");
    } catch {
      setError("Нет ответа от приложения. Проверьте подключение.");
    } finally {
      setPending(false);
    }
  };
  const preview = result.preview;
  return (
    <section
      className="mx-3 mb-3 space-y-3 rounded-xl border border-border p-3 text-sm sm:mx-4"
      aria-label="Обновление навыков"
    >
      <div className="flex items-center gap-2 font-medium">
        <DownloadIcon className="size-4 text-muted-foreground" />
        Обновление навыков
      </div>
      <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
        Вставьте ссылку на отдельный SKILL.md в публичном репозитории GitHub. MT проверит текст и
        покажет его до установки. Скрипты и дополнительные файлы не скачиваются.
      </p>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void run({ action: "preview", source: source.trim() });
        }}
      >
        <Input
          nativeInput
          type="url"
          required
          maxLength={512}
          value={source}
          disabled={pending}
          placeholder="https://github.com/owner/repo/blob/main/notes/SKILL.md"
          aria-label="Ссылка на SKILL.md"
          className="min-w-36 flex-1"
          onChange={(event) => {
            setSource(event.target.value);
            setNotice("");
            setError("");
            if (preview) setResult({ installed: result.installed });
          }}
        />
        <Button type="submit" size="sm" variant="outline" disabled={pending || !source.trim()}>
          Проверить
        </Button>
      </form>
      {pending ? (
        <p role="status" className="text-xs">
          Проверяем…
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {preview ? (
        <div className="space-y-2 rounded-lg bg-muted/50 p-3">
          <strong>{preview.name}</strong>{" "}
          <code className="text-xs text-muted-foreground">{preview.digest.slice(0, 12)}</code>
          <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-xs">
            {preview.content}
          </pre>
          {preview.findings.length ? (
            <div role="alert" className="space-y-1 text-xs text-destructive">
              <p>Установка остановлена</p>
              {preview.findings.map((reason) => (
                <p key={reason}>{reason}</p>
              ))}
            </div>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">
                Совпадений с опасными шаблонами нет. Проверьте текст самостоятельно. Включайте
                автоматическую замену только для доверенного автора.
              </p>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={automatic}
                  onChange={(event) => setAutomatic(event.target.checked)}
                  disabled={pending}
                />
                Автоматически применять проверенные обновления раз в сутки
              </label>
              <Button
                type="button"
                size="sm"
                disabled={pending}
                onClick={() =>
                  void run({
                    action: "install",
                    source: preview.source,
                    digest: preview.digest,
                    automatic,
                  })
                }
              >
                Установить эту версию
              </Button>
            </>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => setResult({ installed: result.installed })}
          >
            Закрыть
          </Button>
        </div>
      ) : null}

      {result.installed.map((sub) => (
        <div key={sub.name} className="space-y-1.5 border-t border-border/70 pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <strong className="min-w-0 break-all text-sm">{sub.name}</strong>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={sub.automatic}
                disabled={pending}
                onChange={(event) =>
                  void run({ action: "automatic", name: sub.name, enabled: event.target.checked })
                }
              />
              Автообновление
            </label>
            <Button
              type="button"
              className="ml-auto"
              size="xs"
              variant="outline"
              disabled={pending}
              onClick={() => void run({ action: "check", name: sub.name })}
            >
              <RefreshCwIcon className="size-3" />
              Проверить версию
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => void run({ action: "unlink", name: sub.name })}
            >
              Отписаться
            </Button>
          </div>
          <p className="break-all text-muted-foreground">{sub.source}</p>
          <p className="text-muted-foreground">
            {new Date(sub.checkedAt).toLocaleString()} · {sub.status} · {sub.digest.slice(0, 12)}
          </p>
        </div>
      ))}
    </section>
  );
}
