import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { resolveAgentWorkModes } from "@t3tools/shared/agentWorkProfiles";
import {
  normalizeSkillPreferences,
  orderedBuiltInSkills,
  selectBuiltInSkills,
} from "@t3tools/shared/builtInSkills";
import { ArrowDownIcon, ArrowUpIcon, ListOrderedIcon, SlidersHorizontalIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useUiLocale } from "../../i18n/uiText";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsSection } from "./settingsLayout";

type Profile = NonNullable<ServerSettings["agentPersonalization"]>;
type Order = NonNullable<ServerSettings["agentSkillPreferences"]>;
type Area = "agent-personalization" | "built-in-skills";
const blank: Profile = { name: "", language: "", detail: "auto", instructions: "" };
const defaultOrder: Order = { order: [], disabled: [] };
type Save = (
  patch: ServerSettingsPatch,
  options: { onSaved: () => void; onFailed: () => void },
) => void;

function SettingsForMachine({
  environmentId,
  area,
  ru,
}: {
  environmentId: EnvironmentId;
  area: Area;
  ru: boolean;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const update = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return (
    <AgentPreferencesForm
      settings={settings}
      area={area}
      discover={resolveAgentWorkModes(settings).includes("skills")}
      canWrite={canWrite}
      ru={ru}
      save={update}
    />
  );
}

export function AgentPreferences({ area }: { area: Area }) {
  const { environments } = useEnvironments();
  const ru = useUiLocale().startsWith("ru");
  const machines = environments.filter(
    (item) => item.connection.phase === "connected" && item.serverConfig,
  );
  const skills = area === "built-in-skills";
  const Icon = skills ? ListOrderedIcon : SlidersHorizontalIcon;
  const title = skills
    ? ru
      ? "Встроенные навыки"
      : "Built-in skills"
    : ru
      ? "Персонализация ответов"
      : "Response preferences";
  return (
    <SettingsSection
      id={area}
      title={title}
      icon={<Icon className="size-4 text-muted-foreground" />}
    >
      <p className="px-4 pb-3 text-xs leading-relaxed text-muted-foreground">
        {skills
          ? ru
            ? "Первыми применяются навыки вверху списка. Агент получает до трёх подходящих навыков. Для вызова по имени введи $ и название. Встроенные навыки обновляются вместе с Quazar Agents."
            : "Higher skills have priority. Up to three matching skills are used. Type $ and a name to select one. Built-in skills update with Quazar Agents."
          : ru
            ? "Эти настройки применяются к новым сообщениям на выбранном компьютере. Модель увидит их вместе с запросом. Оставь личные данные и ключи за пределами этого поля."
            : "Applies to new messages on this machine. Preferences are sent to the model. Leave credentials and private information out."}
      </p>
      {!machines.length ? (
        <p role="status" className="px-4 pb-3 text-sm text-muted-foreground">
          {ru
            ? "Подключись к компьютеру, чтобы изменить настройки."
            : "Connect to a machine to change settings."}
        </p>
      ) : null}
      {machines.map((machine) => (
        <div key={machine.environmentId} className="min-w-0 px-4 pb-4">
          {machines.length > 1 ? (
            <h3 className="mb-2 truncate text-sm font-medium">{machine.label}</h3>
          ) : null}
          <SettingsForMachine environmentId={machine.environmentId} area={area} ru={ru} />
        </div>
      ))}
    </SettingsSection>
  );
}

const english = {
  "skill-vetter": ["Skill review", "Check sources, scripts and permissions before installing."],
  "free-api": ["Free models", "Find free quotas and local models."],
  "agent-work": ["Agent coordination", "Divide work and check delegated results."],
  "context-mode": ["Resume work", "Keep references to evidence and pending steps."],
  "project-board": ["Project board", "Track milestones in a floating window."],
  "workspace-care": [
    "Workspace cleanup",
    "Limit temporary files and remove only disposable artifacts.",
  ],
  "skill-search": ["Skill discovery", "Check available skills and their sources."],
  "deep-dive": ["Deep verification", "Compare alternatives and reproduce failures."],
  "project-map": [
    "Project navigation",
    "Locate entry points, dependencies and nearby tests from a project map.",
  ],
  "token-budget": ["Token budget", "Reuse verified results and read only changes."],
  "qagents-guide": [
    "Using Quazar Agents",
    "Check available tools, profiles and permissions before acting.",
  ],
  "model-comparison": [
    "Model comparison",
    "Compare equivalent metrics, sources and observed tests.",
  ],
  "release-check": ["Release checks", "Verify builds, updates and artifacts before publishing."],
  "change-review": [
    "Change review",
    "Look for regressions, data loss and permission errors in a change.",
  ],
} as const;

function SkillPreview({
  priority,
  ru,
  discover,
}: {
  priority: Order;
  ru: boolean;
  discover: boolean;
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(discover);
  const local = (r: string, e: string) => (ru ? r : e);
  return (
    <details className="min-w-0 rounded-lg border border-border/70 bg-muted/20 p-3">
      <summary className="cursor-pointer select-none font-medium">
        {local("Проверить подбор навыков", "Preview skill selection")}
      </summary>
      <div className="mt-3 grid gap-2.5 text-xs">
        <label className="grid gap-1">
          <span>{local("Пример запроса", "Sample request")}</span>
          <Textarea
            rows={2}
            maxLength={6000}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={local(
              "Найди бесплатный API и проверь $context-mode",
              "Find free models with $context-mode",
            )}
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2">
            <Switch size="sm" checked={search} onCheckedChange={setSearch} />
            {local("Учесть режим поиска навыков", "Include skill discovery mode")}
          </label>
          {query && (
            <Button size="xs" type="button" variant="ghost" onClick={() => setQuery("")}>
              {local("Очистить пример", "Clear sample")}
            </Button>
          )}
        </div>
        {query.trim() && (
          <div className="grid gap-2" aria-live="polite">
            {[false, true].map((helper) => {
              const matches = selectBuiltInSkills(query, priority, search, helper);
              const label = helper
                ? local("Помощник", "Helper")
                : local("Основной агент", "Main agent");
              return (
                <div
                  key={label}
                  role="group"
                  aria-label={label}
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <span className="min-w-28 text-muted-foreground">{label}</span>
                  {matches.length ? (
                    matches.map((skill, index) => (
                      <span
                        key={skill.name}
                        data-skill={skill.name}
                        className="rounded-md border bg-background px-2 py-1 font-medium"
                      >
                        <span className="mr-1.5 text-muted-foreground tabular-nums">
                          {index + 1}
                        </span>
                        {ru ? skill.label : english[skill.name][0]}
                      </span>
                    ))
                  ) : (
                    <span className="text-muted-foreground">
                      {local("Нет совпадений", "No matches")}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <p className="leading-relaxed text-muted-foreground">
          {local(
            "Пример остаётся на устройстве. Подбор учитывает несохранённый порядок. Помощник получает только явно названные в его задании навыки без управления другими агентами.",
            "The sample stays on this device. Preview includes unsaved changes. Helpers only receive permitted skills named in their own brief.",
          )}
        </p>
      </div>
    </details>
  );
}

export function AgentPreferencesForm({
  discover = false,
  area,
  settings,
  canWrite,
  save,
  ru,
}: {
  area: Area;
  discover?: boolean;
  settings: Pick<ServerSettings, "agentPersonalization" | "agentSkillPreferences">;
  canWrite: boolean;
  save: Save;
  ru: boolean;
}) {
  const skills = area === "built-in-skills";
  const [draft, setDraft] = useState<Profile | null>(null);
  const [ranking, setRanking] = useState<Order | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "error" | "saved">("idle");
  const profile = draft ?? settings.agentPersonalization ?? blank;
  const priority =
    ranking ?? normalizeSkillPreferences(settings.agentSkillPreferences ?? defaultOrder);
  const locked = !canWrite || status === "saving";
  const dirty = skills ? ranking !== null : draft !== null;
  const ordered = orderedBuiltInSkills(priority);
  const edit = (patch: Partial<Profile>) => {
    setDraft({ ...profile, ...patch });
    setStatus("idle");
  };
  const reorder = (patch: Partial<Order>) => {
    setRanking({ ...priority, ...patch });
    setStatus("idle");
  };
  const shift = (from: number, offset: number) => {
    const order = ordered.map((item) => String(item.name));
    const [name] = order.splice(from, 1);
    if (!name) return;
    order.splice(from + offset, 0, name);
    reorder({ order });
  };
  const cancel = () => {
    setDraft(null);
    setRanking(null);
    setStatus("idle");
  };
  const persist = () => {
    if (locked || !dirty) return;
    setStatus("saving");
    const patch = skills
      ? { agentSkillPreferences: priority }
      : {
          agentPersonalization: {
            ...profile,
            name: profile.name.trim(),
            language: profile.language.trim(),
            instructions: profile.instructions.trim(),
          },
        };
    save(patch, {
      onFailed: () => setStatus("error"),
      onSaved: () => {
        cancel();
        setStatus("saved");
      },
    });
  };
  const label = ru ? "Сохранить" : "Save";
  return (
    <form
      className="flex min-w-0 flex-col gap-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        persist();
      }}
    >
      {skills && <SkillPreview priority={priority} ru={ru} discover={discover} />}
      {skills ? (
        <ol className="divide-y divide-border/60">
          {ordered.map((entry, i) => {
            const enabled = !priority.disabled.includes(entry.name);
            const [title, description] = ru
              ? [entry.label, entry.description]
              : english[entry.name];
            return (
              <li key={entry.name} className="flex min-w-0 items-center gap-2 py-2.5">
                <span className="w-4 text-center text-xs text-muted-foreground tabular-nums">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <strong className="font-medium">{title}</strong>
                    <code className="text-xs text-muted-foreground">${entry.name}</code>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{description}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {([-1, 1] as const).map((offset) => {
                    const Arrow = offset < 0 ? ArrowUpIcon : ArrowDownIcon;
                    const hint =
                      (offset < 0 ? (ru ? "Выше" : "Move up") : ru ? "Ниже" : "Move down") +
                      " · " +
                      title;
                    return (
                      <Button
                        key={offset}
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={hint}
                        title={hint}
                        disabled={locked || i + offset < 0 || i + offset >= ordered.length}
                        onClick={() => shift(i, offset)}
                      >
                        <Arrow className="size-3.5" />
                      </Button>
                    );
                  })}
                  <Switch
                    size="sm"
                    disabled={locked}
                    aria-label={title}
                    checked={enabled}
                    onCheckedChange={(value) =>
                      reorder({
                        disabled: value
                          ? priority.disabled.filter((key) => key !== entry.name)
                          : [...priority.disabled, entry.name],
                      })
                    }
                  />
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5">
              {ru ? "Как к тебе обращаться" : "Preferred name"}
              <Input
                value={profile.name}
                maxLength={80}
                disabled={locked}
                autoComplete="off"
                placeholder={ru ? "По желанию" : "Optional"}
                onChange={(event) => edit({ name: event.target.value })}
              />
            </label>
            <label className="grid gap-1.5">
              {ru ? "Язык ответа" : "Response language"}
              <Input
                value={profile.language}
                maxLength={60}
                disabled={locked}
                placeholder={ru ? "Как в сообщении" : "Match my message"}
                onChange={(event) => edit({ language: event.target.value })}
              />
            </label>
          </div>
          <fieldset disabled={locked}>
            <legend className="mb-1.5">{ru ? "Подробность" : "Detail"}</legend>
            <div className="flex flex-wrap gap-1 rounded-xl bg-muted p-1">
              {(["auto", "brief", "detailed"] as const).map((value, index) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={profile.detail === value}
                  className="flex-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs"
                  onClick={() => edit({ detail: value })}
                >
                  {(ru ? ["Авто", "Кратко", "Подробно"] : ["Auto", "Brief", "Detailed"])[index]}
                </button>
              ))}
            </div>
          </fieldset>
          <label className="flex flex-col gap-1.5">
            {ru ? "Пожелания к ответам" : "Response instructions"}
            <textarea
              disabled={locked}
              value={profile.instructions}
              maxLength={1500}
              rows={3}
              className="min-h-20 resize-y rounded-xl border border-input bg-card p-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
              placeholder={
                ru
                  ? "Например, сначала дай вывод, затем покажи команды для PowerShell."
                  : "For example, start with the answer and then show PowerShell commands."
              }
              onChange={(event) => edit({ instructions: event.target.value })}
            />
          </label>
          <div className="-mt-2 text-right text-xs text-muted-foreground tabular-nums">
            {profile.instructions.length} / 1500
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={locked}
          onClick={() => (skills ? reorder(defaultOrder) : edit(blank))}
        >
          {ru ? "По умолчанию" : "Reset"}
        </Button>
        <div className="ml-auto flex gap-2">
          {dirty ? (
            <Button type="button" variant="outline" size="sm" onClick={cancel} disabled={locked}>
              {ru ? "Отмена" : "Cancel"}
            </Button>
          ) : null}
          <Button type="submit" size="sm" disabled={locked || !dirty}>
            {status === "saving" ? (ru ? "Сохранение…" : "Saving…") : label}
          </Button>
        </div>
      </div>
      {status === "error" ? (
        <p role="alert" className="text-xs text-destructive">
          {ru
            ? "Изменения не сохранены. Черновик оставлен для повтора."
            : "Not saved. Your edits are available to retry."}
        </p>
      ) : null}
      {status === "saved" ? (
        <p role="status" className="text-xs text-muted-foreground">
          {ru
            ? "Сохранено. Настройки применятся со следующего запроса."
            : "Saved for the next request."}
        </p>
      ) : null}
      {!canWrite ? (
        <p role="status" className="text-xs text-muted-foreground">
          {ru ? "Доступно только чтение" : "Read only"}
        </p>
      ) : null}
    </form>
  );
}
