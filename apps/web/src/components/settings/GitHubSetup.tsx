import type { DesktopSetupRequest, DesktopSetupResult } from "@t3tools/contracts";
import { useState } from "react";
import { Button } from "../ui/button";

export function GitHubSetup({
  ru,
  onAccount,
}: {
  ru: boolean;
  onAccount: (login: string) => void;
}) {
  const [accounts, setAccounts] = useState<DesktopSetupResult["accounts"]>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const bridge = window.desktopBridge;
  const setup = bridge?.desktopSetup;
  if (!setup) return null;
  const t = (russian: string, english: string) => (ru ? russian : english);
  const run = async (input: DesktopSetupRequest) => {
    if (pending) return;
    setPending(true);
    setNotice("");
    try {
      const data = await setup(input);
      if (data.error === "cancelled") return;
      if (data.error) throw Error(data.error);
      if (input.action === "installGitHub") {
        setNotice(
          t(
            "GitHub CLI установлен. Войдите через браузер.",
            "GitHub CLI installed. Sign in with your browser.",
          ),
        );
        return;
      }
      const list = data.accounts ?? [];
      setAccounts(list);
      const active = list.find((account) => account.active);
      if (active) onAccount(active.login);
      else setNotice(t("Войдите в GitHub через браузер.", "Sign in to GitHub in your browser."));
    } catch {
      setNotice(
        t(
          "Проверьте установку GitHub CLI, вход и соединение. После установки может потребоваться перезапуск Quazar Agents.",
          "Check GitHub CLI, your login and connection. After installation, you may need to restart Quazar Agents.",
        ),
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <Button
        size="sm"
        type="button"
        variant="outline"
        disabled={pending}
        onClick={() => void run({ action: "githubAccounts" })}
      >
        {t("Аккаунты GitHub CLI", "GitHub CLI accounts")}
      </Button>
      <Button
        size="sm"
        type="button"
        variant="outline"
        disabled={pending}
        onClick={() => void run({ action: "loginGitHub", russian: ru })}
      >
        {t("Войти в GitHub", "Sign in to GitHub")}
      </Button>
      {bridge.getClientPlatform?.() === "win32" ? (
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => void run({ action: "installGitHub", russian: ru })}
        >
          {t("Установить GitHub CLI", "Install GitHub CLI")}
        </Button>
      ) : (
        <a
          className="text-sm underline"
          target="_blank"
          rel="noreferrer"
          href="https://cli.github.com/"
        >
          {t("Скачать GitHub CLI", "Download GitHub CLI")}
        </a>
      )}
      {accounts?.length ? (
        <div className="flex w-full flex-wrap gap-1">
          {accounts.map(({ login, active }) => (
            <Button
              type="button"
              size="sm"
              key={login}
              variant={active ? "default" : "outline"}
              disabled={pending}
              aria-pressed={active}
              onClick={() =>
                active ? onAccount(login) : void run({ action: "switchGitHub", login, russian: ru })
              }
            >
              {login}
            </Button>
          ))}
        </div>
      ) : null}
      {(pending || notice) && (
        <p className="w-full text-xs text-muted-foreground" role="status">
          {pending ? t("Ожидание GitHub CLI…", "Waiting for GitHub CLI…") : notice}
        </p>
      )}
    </div>
  );
}
