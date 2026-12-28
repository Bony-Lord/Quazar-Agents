import { uiFormat, uiText } from "~/i18n/uiText";
import { useState } from "react";
import {
  gatewayServices,
  FREE_CHAT_SERVICES,
  SAMP_MODEL_TIERS,
  type EnvironmentId,
  type FreeModelCheck,
  type GatewayConnectInput,
} from "@t3tools/contracts";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { LocalModelSetup } from "./LocalModelSetup";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import {
  apiConnection,
  apiDefaults,
  existingApiAccounts,
  freeModelMatches,
  type ApiChoice,
  type ApiAccountTemplate,
  type ApiAccounts,
} from "./GatewaySettings.logic";

const choices: readonly ApiChoice[] = ["loopback", "gigachat", ...gatewayServices];
const selectStyle = "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm";

function ConnectionForm({
  choice,
  accounts,
  disabled,
  connect,
  template,
}: {
  choice: ApiChoice;
  template?: ApiAccountTemplate;
  accounts: ApiAccounts;
  disabled: boolean;
  connect: (input: GatewayConnectInput) => Promise<boolean>;
}) {
  const defaults = apiDefaults(choice);
  const existing = template ? [] : existingApiAccounts(choice, accounts);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [url, setUrl] = useState<string>(template?.url ?? defaults.url);
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState(template?.models ?? defaults.models);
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
  const draft = apiConnection({
    choice,
    accounts,
    selected,
    newId,
    name,
    models,
    apiKey,
    url,
    separate: !!template,
  });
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
          aria-label="API account"
          className={selectStyle}
          disabled={disabled}
          value={selected}
          onChange={(event) => switchAccount(event.target.value)}
        >
          <option value="">Add a separate account</option>
          {existing.map((item) => (
            <option key={item.id} value={item.id}>
              Update · {item.name}
            </option>
          ))}
        </select>
      )}
      <Input
        aria-label="Account name"
        placeholder={uiText("Name · ") + defaults.label}
        value={name}
        disabled={disabled}
        maxLength={100}
        onChange={(event) => setName(event.target.value)}
      />
      {editable ? (
        <Input
          aria-label="API URL"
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
          aria-label="API key"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          required
          value={apiKey}
          disabled={disabled}
          maxLength={2048}
          placeholder={choice === "gigachat" ? "GigaChat authorization key" : "API key"}
          onChange={(event) => setApiKey(event.target.value)}
        />
      )}
      {choice === "samp" && (
        <fieldset className="flex flex-wrap gap-1.5">
          <legend className="mb-1.5 text-xs font-medium">{uiText("SAMP tier")}</legend>
          {Object.entries(SAMP_MODEL_TIERS).map(([tier, ids]) => {
            const preset = ids.join(", ");
            const selectedTier = models === preset;
            return (
              <Button
                key={tier}
                type="button"
                size="sm"
                variant={selectedTier ? "default" : "outline"}
                aria-pressed={selectedTier}
                disabled={disabled}
                onClick={() => setModels(preset)}
              >
                {tier} · {ids.length}
              </Button>
            );
          })}
        </fieldset>
      )}
      <Input
        aria-label="Model IDs"
        value={models}
        maxLength={8192}
        disabled={disabled}
        placeholder={choice === "custom" ? "model-a, model-b" : "Models from the API catalog"}
        required={choice === "custom"}
        onChange={(event) => setModels(event.target.value)}
      />
      <div className="text-xs text-muted-foreground">
        {choice === "samp"
          ? uiText(
              "Each SAMP tier includes the tiers below. Availability varies. For 403 subscription_required, confirm your subscription in the DotAi bot.",
            )
          : choice === "custom"
            ? "Enter comma-separated model IDs. HTTPS and /chat/completions are supported."
            : choice === "gigachat"
              ? "Personal GigaChat API. Quazar Agents refreshes the access token automatically."
              : choice === "openrouter-free"
                ? "Only text models with a confirmed zero price. Requires your OpenRouter key."
                : "Enter comma-separated model IDs or leave blank to load the catalog."}
      </div>
      <p className="text-xs text-muted-foreground">
        {uiText(
          choice === "samp"
            ? "Quazar Agents reads the remaining budget from SAMP when you refresh limits and after chat requests."
            : choice === "openrouter"
              ? "Quazar Agents shows a spending cap for this key when OpenRouter reports one."
              : "After a reply, Quazar Agents shows request and token limits when the API reports them.",
        )}
      </p>
      <Button size="sm" type="submit" disabled={disabled || !draft}>
        {selected ? "Update account" : "Add account"}
      </Button>
    </form>
  );
}

const checkLabels = {
  connected: "Test passed",
  limited: "Rate limit reached (429)",
  denied: "Access denied (401/403)",
  skipped: "Skipped to preserve account settings",
  unavailable: "No usable response",
  empty: "No verified free text models",
} as const;

export function FreeModelCatalog({
  accounts,
  checks,
}: {
  accounts: ApiAccounts;
  checks: readonly FreeModelCheck[];
}) {
  const [query, setQuery] = useState("");
  const matches = freeModelMatches(accounts, query);
  if (!checks.length && !matches.length && !query) return null;
  return (
    <div className="min-w-0 space-y-2 px-3 py-2 text-sm">
      {checks.length > 0 && (
        <div role="status" className="space-y-1">
          {checks.map(({ service, status, count, model }) => (
            <div className="flex flex-wrap items-baseline gap-x-2" key={service}>
              <span className="font-medium">{FREE_CHAT_SERVICES[service].label}</span>
              <span
                className={
                  status === "limited" || status === "denied"
                    ? "text-warning"
                    : "text-muted-foreground"
                }
              >
                {uiText(checkLabels[status])}
              </span>
              {model && <span className="break-all text-xs text-muted-foreground">{model}</span>}
              {count > 0 && (
                <span className="text-xs text-muted-foreground">
                  {uiFormat("{0} in the catalog", [count])}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {(matches.length > 0 || query) && (
        <details>
          <summary className="cursor-pointer font-medium">
            {uiText("Search connected free models")}
          </summary>
          <Input
            type="search"
            className="my-2"
            aria-label={uiText("Filter free models")}
            placeholder={uiText("Model or service name")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <p className="mb-1 text-xs text-muted-foreground">
            {matches.length
              ? uiFormat("{0} matches. Choose a model in the chat. Availability can change.", [
                  matches.length,
                ])
              : uiText("No matching free models.")}
          </p>
          <ul className="max-h-52 overflow-y-auto">
            {matches.map(({ service, model }) => (
              <li
                key={service + "/" + model}
                className="flex flex-wrap justify-between gap-x-2 py-1 text-xs"
              >
                <span className="select-text break-all font-mono">{model}</span>
                <span className="text-muted-foreground">{service}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function GatewaySettings({
  environmentId,
  accounts,
  canConnect,
  newAccount,
  local,
}: {
  environmentId: EnvironmentId;
  accounts: ApiAccounts;
  canConnect: boolean;
  newAccount?: { readonly template: ApiAccountTemplate; readonly close: () => void } | undefined;
  local: boolean;
}) {
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: true });
  const [choice, setChoice] = useState<ApiChoice>("samp");
  const [pending, setPending] = useState<"install" | "refresh" | "connect" | null>(null);
  const [notice, setNotice] = useState("");
  const [checks, setChecks] = useState<readonly FreeModelCheck[]>([]);
  const disabled = !canConnect || pending !== null;
  const run = async (
    action: "install" | "refresh" | "connect",
    gatewayConnection?: GatewayConnectInput,
  ) => {
    if (disabled) return false;
    setPending(action);
    setNotice("");
    if (action !== "connect") setChecks([]);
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
        setChecks(result.value.freeModelChecks ?? []);
        if (!result.value.freeModelChecks) setNotice(uiText("Catalogs updated."));
      } else
        setNotice(
          action === "connect"
            ? uiText("Connection saved. Choose a model in the chat.")
            : uiText("Catalogs updated."),
        );
      return true;
    } finally {
      setPending(null);
    }
  };
  return (
    <SettingsSection title="Models and APIs">
      {canConnect && newAccount && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) newAccount.close();
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                Add account · {apiDefaults(newAccount.template.choice).label}
              </DialogTitle>
              <DialogDescription>
                A separate profile will be created. Your current account and its settings will be
                preserved.
              </DialogDescription>
            </DialogHeader>
            <div className="px-6 pb-6">
              <ConnectionForm
                choice={newAccount.template.choice}
                template={newAccount.template}
                accounts={accounts}
                disabled={disabled}
                connect={async (input) => {
                  const ok = await run("connect", input);
                  if (ok) newAccount.close();
                  return ok;
                }}
              />
            </div>
          </DialogPopup>
        </Dialog>
      )}
      <SettingsRow
        title="Free models in one click"
        serverScoped
        description="Quazar Agents will request the Kilo and OpenCode Zen catalogs without a key and send “Say OK”. It will connect text models from services that respond. Limits vary. Services may store requests."
        control={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={disabled} onClick={() => void run("install")}>
              {pending === "install" ? "Checking access…" : "Connect for free"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => void run("refresh")}
            >
              {pending === "refresh" ? "Refreshing…" : "Refresh catalogs"}
            </Button>
          </div>
        }
      />
      <FreeModelCatalog accounts={accounts} checks={checks} />
      {local && canConnect && (
        <LocalModelSetup
          accounts={accounts}
          disabled={disabled}
          connect={(input) => run("connect", input)}
        />
      )}
      <SettingsRow
        title="Direct API"
        serverScoped
        description="Text chat without background gateways. Each account has its own key. The service sets the rates. Accounts with unknown prices can be selected manually."
        control={
          <div className="flex w-full min-w-0 flex-col gap-2 sm:w-80">
            <select
              aria-label="API service"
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
          title="Installed applications"
          serverScoped
          description="Connect an existing GigaCode CLI or a local OmniRoute installation."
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
