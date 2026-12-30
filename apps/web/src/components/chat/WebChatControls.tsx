import { uiText } from "~/i18n/uiText";
import type {
  DesktopWebChatRequest,
  DesktopWebChatSite,
  ProviderInstanceId,
  EnvironmentId,
} from "@t3tools/contracts";
import { GlobeIcon, MousePointerClickIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { webSites } from "./modelCatalogBrand";

type WebChatProps = {
  environmentId: EnvironmentId;
  profileId: ProviderInstanceId;
  model?: string;
  disabled?: boolean;
  onEmpty?: (() => Promise<boolean>) | undefined;
  onPick?: ((site: string, custom?: DesktopWebChatSite) => void) | undefined;
  initialSite?: string;
  connect?: (() => Promise<boolean>) | undefined;
};

export function WebChatControls(props: WebChatProps) {
  // An editor, an outstanding request and a custom site's URL belong to one login.
  return <WebChatProfile key={JSON.stringify([props.environmentId, props.profileId])} {...props} />;
}

function WebChatProfile({
  environmentId,
  model,
  profileId,
  disabled = false,
  connect,
  onEmpty,
  onPick,
  initialSite,
}: WebChatProps) {
  const [remember, setRemember] = useState(false);
  const [picked, setPicked] = useState(initialSite ?? "chatgpt");
  const [occupied, setOccupied] = useState<readonly string[]>([]);
  const [pending, setPending] = useState(false);
  const [custom, setCustom] = useState<readonly DesktopWebChatSite[]>([]);
  const [edit, setEdit] = useState<"add" | "remove" | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: true });
  const site = model?.split("/")[0] ?? picked;
  const compact = model !== undefined;
  const needSites = !compact || site.startsWith("custom-");
  const launch = typeof window !== "undefined" ? window.desktopBridge?.webChat : undefined;
  const siteRevision = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to the current desktop profile's site list while the controls need it. A completed edit supersedes an older read.
  useEffect(() => {
    if (!launch || !needSites) return;
    const revision = ++siteRevision.current;
    void launch({ mode: "sites", profileId })
      .then((result) => {
        if (revision !== siteRevision.current) return;
        if (result.error) setError(result.error);
        setCustom(result.sites ?? []);
        setOccupied(result.occupied ?? []);
        setRemember(result.remember === true);
      })
      .catch(() => {
        if (revision === siteRevision.current) setError(uiText("Could not load web chats."));
      });
    return () => {
      siteRevision.current++;
    };
  }, [launch, needSites, profileId]);
  const added = custom.find((entry) => entry.id === site);
  const config = added ?? webSites[site];
  if (!launch) return null;
  if (!config) return error ? <p role="alert">{error}</p> : null;
  const reload = async () =>
    refresh({ environmentId, input: { instanceId: profileId, refreshModels: true } });
  const changeSite = async (
    input: Extract<DesktopWebChatRequest, { mode: "addSite" | "removeSite" }>,
  ) => {
    if (pending || disabled) return;
    setPending(true);
    setError("");
    try {
      if (input.mode === "addSite") {
        const url = URL.parse(/^https:\/\//iu.test(input.url) ? input.url : "https://" + input.url);
        const builtin = Object.entries(webSites).find(
          ([, value]) => new URL(value.url).origin === url?.origin,
        );
        if (builtin) {
          setPicked(builtin[0]);
          onPick?.(builtin[0]);
          setEdit(null);
          setError(uiText("This site is already available. Open it or add an account."));
          return;
        }
        if (connect && !(await connect())) return;
      }
      const result = await launch(input);
      if (result.error || !result.sites) {
        setError(result.error ?? uiText("Could not update web chats."));
        return;
      }
      siteRevision.current++;
      setCustom(result.sites);
      setOccupied(result.occupied ?? []);
      const next = result.selected ?? "chatgpt";
      setPicked(next);
      onPick?.(
        next,
        result.sites.find((entry) => entry.id === next),
      );
      setRemember(result.remember === true);
      setEdit(null);
      setName("");
      setUrl("");
      if (input.mode === "removeSite" && result.occupied?.length === 0 && onEmpty) {
        if (!(await onEmpty())) setError(uiText("Could not remove the empty profile."));
        return;
      }
      await reload();
    } catch {
      setError(uiText("Could not update web chats."));
    } finally {
      setPending(false);
    }
  };
  const changePrivacy = async (remember: boolean) => {
    if (pending || disabled) return;
    setPending(true);
    setError("");
    siteRevision.current++;
    try {
      const result = await launch({ mode: "privacy", profileId, remember });
      if (result.error) {
        setError(result.error);
        return;
      }
      setRemember(result.remember === true);
      if (result.sites) setCustom(result.sites);
      if (result.occupied) setOccupied(result.occupied);
    } catch {
      setError(uiText("Could not change the sign-in preference."));
    } finally {
      setPending(false);
    }
  };
  const open = async (mode: "open" | "layout") => {
    if (pending || disabled) return;
    setPending(true);
    setError("");
    try {
      if (connect && !(await connect())) return;
      const result = await launch({ site, mode, profileId });
      if (result.error) throw Error(result.error);
      if (!compact && (!added || result.changed)) {
        const listed = await launch({ mode: "sites", profileId });
        if (listed.error) throw Error(listed.error);
        siteRevision.current++;
        if (listed.sites) setCustom(listed.sites);
        if (listed.occupied) setOccupied(listed.occupied);
        setRemember(listed.remember === true);
      }
      if (result.changed) {
        const updated = await reload();
        if (updated._tag !== "Failure")
          toastManager.add({
            type: "success",
            title: uiText(mode === "layout" ? "Layout saved" : "Web chat"),
            description: uiText("Model list updated."),
          });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: uiText("Could not open the web chat"),
        description:
          error instanceof Error ? error.message : uiText("Check the web chat connection."),
      });
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {!compact ? (
        <select
          aria-label={uiText("Web chat site")}
          className="h-8 max-w-56 rounded-md border border-border bg-background px-2 text-sm"
          disabled={pending || disabled}
          value={picked}
          onChange={(event) => {
            setPicked(event.target.value);
            onPick?.(
              event.target.value,
              custom.find((entry) => entry.id === event.target.value),
            );
            setEdit(null);
            setError("");
          }}
        >
          {Object.entries(webSites).map(([id, entry]) => (
            <option key={id} value={id}>
              {entry.name}
            </option>
          ))}
          {custom.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name} · {new URL(entry.url).hostname}
            </option>
          ))}
        </select>
      ) : null}
      {!compact && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || pending}
          onClick={() => {
            setEdit("add");
            setError("");
          }}
        >
          {uiText("Add site")}
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        variant={compact ? "ghost" : "outline"}
        title={uiText("Open ") + config.name + uiText(" inside Quazar Agents")}
        aria-label={uiText("Open ") + config.name}
        disabled={disabled || pending}
        onClick={() => void open("open")}
      >
        <GlobeIcon className="size-4" />
        {compact ? null : uiText("Open")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant={compact ? "ghost" : "outline"}
        title={uiText("Map page elements ") + config.name}
        aria-label={uiText("Layout ") + config.name}
        disabled={disabled || pending}
        onClick={() => void open("layout")}
      >
        <MousePointerClickIcon className="size-4" />
        {compact ? null : uiText("Layout")}
      </Button>
      {!compact && (
        <div className="w-full space-y-1 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={remember}
              disabled={disabled || pending}
              onChange={(event) => void changePrivacy(event.target.checked)}
            />
            {uiText("Keep this account signed in after restarting")}
          </label>
          <p className="text-muted-foreground">
            {uiText(
              remember
                ? "Sites use a separate saved profile. Sign in here once."
                : "Incognito. Sign-in is shared only within this account and site until you quit the app.",
            )}
          </p>
        </div>
      )}
      {!compact && (added || occupied.includes(site)) && !edit && (
        <>
          <Button
            type="button"
            size="sm"
            variant="ghost-destructive"
            disabled={disabled || pending}
            onClick={() => setEdit("remove")}
          >
            {uiText("Remove site")}
          </Button>
          {added ? (
            <p className="w-full break-all text-xs text-muted-foreground">{added.url}</p>
          ) : null}
          {added ? (
            <p className="w-full text-xs text-muted-foreground">
              {added.mapped
                ? uiText("Layout saved")
                : uiText(
                    "Open Layout, sign in and mark the chat controls before sending a message.",
                  )}
            </p>
          ) : null}
        </>
      )}
      {!compact && edit === "add" && (
        <form
          className="mt-1 grid w-full min-w-0 gap-2 rounded-md border border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (url.trim())
              void changeSite({ mode: "addSite", profileId, name: name.trim(), url: url.trim() });
          }}
        >
          <label className="grid gap-1 text-xs">
            {uiText("Web chat URL")}
            <Input
              required
              type="text"
              inputMode="url"
              maxLength={2048}
              value={url}
              placeholder="https://chat.example.com/"
              autoComplete="off"
              disabled={pending || disabled}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
          <label className="grid gap-1 text-xs">
            {uiText("Site name (optional)")}
            <Input
              maxLength={70}
              value={name}
              disabled={pending || disabled}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            {uiText(
              "Use the HTTPS start page without sign-in tokens. The site has its own browser profile.",
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={pending || disabled || !url.trim()}>
              {uiText("Save site")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setEdit(null);
                setUrl("");
                setName("");
                setError("");
              }}
            >
              {uiText("Cancel")}
            </Button>
          </div>
        </form>
      )}
      {!compact && edit === "remove" && (added || occupied.includes(site)) && (
        <div className="mt-1 w-full space-y-2 rounded-md border border-border p-3">
          <p className="text-sm">
            {config.name} ·{" "}
            {uiText(
              "Remove this site and clear its sign-in, cache and layout? An empty profile will be removed. Chat history will be kept.",
            )}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost-destructive"
              disabled={pending || disabled}
              onClick={() => void changeSite({ mode: "removeSite", profileId, site })}
            >
              {uiText("Confirm removal")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setEdit(null);
                setError("");
              }}
            >
              {uiText("Cancel")}
            </Button>
          </div>
        </div>
      )}
      {!compact && error && (
        <p role="alert" className="w-full text-xs text-destructive">
          {error}
        </p>
      )}
      {pending && !compact ? (
        <span className="text-xs text-muted-foreground">
          {uiText("Close the web chat tab after setup")}
        </span>
      ) : null}
    </div>
  );
}
