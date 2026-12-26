import {
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
  type ServerSettings,
  type OrchestrationV2ThreadProjection,
  resolveProjectProviderInstanceEnabled,
  isProviderAvailable,
  isWebChatInstance,
} from "@t3tools/contracts";
import {
  exhaustedAccountUsageWindow,
  accountUsageBudgetBlock,
  providerUsageDisplaySource,
  modelUsageWindows,
  freshUsageWindows,
  isLimitAccountVisible,
  usageAccountIds,
} from "./usageLimits.ts";
import { resolveAgentWorkModes } from "./agentWorkProfiles.ts";
import { BENCHMARK_SOURCES, DEFAULT_MODEL_BENCHMARKS, modelBenchmark } from "./modelBenchmarks.ts";
import { modelFamily } from "./model.ts";
import * as DateTime from "effect/DateTime";
import { DELEGATED_QUOTA_HISTORY_MS, estimateQuota, gatewayPool, type QuotaSample } from "./delegatedQuota.ts";
import { autoRouteFailureReason, latestRootProviderFailure, type AutoRouteFailureReason } from "./orchestrationV2ThreadError.ts";

// Terminal-Bench 4.0, Codex harness, max effort. Snapshot of the public
// leaderboard on 2026-11-17. Scores are a tie-break for code, not a generic rank.
const TERRA_OSWORLD_SOURCE = "https://openai.com/index/introducing-gpt-6-1-terra/";

/** App routing is distinct from a provider's native model named `auto`. */
export const SMART_MODEL = "mt-auto";
export const SMART_MODEL_MODES = [
  SMART_MODEL,
  "mt-auto/fast",
  "mt-auto/economy",
  "mt-auto/quality",
  "mt-auto/subscription",
] as const;
export const isSmartModel = (model: string) => SMART_MODEL_MODES.some((mode) => mode === model);
export const isTrivialRoutingTask = (text: string) =>
  text.length < 120 &&
  /^(?:(?:привет|спасибо|здравствуй|hi|hello|thanks)[!.\s]*|(?:(?:сколько будет|посчитай|вычисли|what is)\s+)?[\d\s+*/().,^=−–-]+[?!.\s]*)$/i.test(
    text.trim(),
  );

export function routingTask(text: string, images: boolean) {
  if (images) return "vision";
  if (/управля\S*\s+(?:пк|компьютер)|computer.use|нажми|мышк|click.*(?:window|button)/i.test(text))
    return "computer";
  if (
    /архитектур|доказатель|сложн|глубок\S* анализ|расслед|reason carefully|architecture|prove|proof|trade[ -]?offs|derive|root cause|обоснуй|докажи|сравни.{0,50}(?:вариант|подход)/i.test(
      text,
    ) ||
    text.length > 12_000
  )
    return "reasoning";
  if (
    /код|баг|ошибк|исправ|почин|сборк|миграци|компиля|зависимост|дебаг|депло|отлад|pull request|stack trace|build fail|fix (?:the |a )?(?:crash|test|issue|build)|pytest|docker|webpack|rustc|репозит|рефактор|тест|установ|скачай|создай\S*\s+файл|папк|перцептрон|нейросет\S*\s+на|(?:сделай|создай|разработай|напиши)\s+(?:\S+\s+){0,3}(?:приложени|программ|сайт|игр)|code|bug|refactor|implement|debug|install|download|typescript|python|C\+\+|C#|\bSQL\b|```/i.test(
      text,
    )
  )
    return "code";
  return "quick";
}

export function routingTaskText(text: string, previousUserTasks: readonly string[]): string {
  if (
    !/^(?:(?:теперь|давай|ок|please|now)[, ]+)?(?:продолжай|продолжить|дальше|итоговый|доделай|готово|заверши|да, продолжай|continue|resume|finish|go on|keep going)[.!\s]*$/i.test(
      text.trim(),
    )
  )
    return text;
  const task = previousUserTasks.findLast(
    (entry) => entry.trim() !== text.trim() && routingTask(entry, false) !== "quick",
  );
  return task ? `${task.slice(-7000)}\n\nТекущее уточнение: ${text}` : text;
}

export interface RoutingObservation {
  readonly at?: number;
  readonly resetAt?: number;
  readonly tokens?: number;
  readonly active?: boolean;
  readonly instanceId: string;
  readonly model: string;
  readonly failed?: boolean;
  readonly blocked?: boolean;
  readonly blockedReason?: AutoRouteFailureReason;
  readonly latencyMs?: number;
  readonly task?: ReturnType<typeof routingTask>;
}

export function routingObservations(
  projection: Pick<OrchestrationV2ThreadProjection,"runs"|"turnItems"|"providerTurns"> & Partial<Pick<OrchestrationV2ThreadProjection,"messages">>,
  now: number,
): RoutingObservation[] {
  const tokens = new Map<string,number|null>();
  for (const turn of projection.providerTurns) {
    const usage = turn.turnTokenUsage;
    const previous=tokens.get(turn.nodeId);
    tokens.set(turn.nodeId,previous===null || usage?.usageStatus!=="complete" ? null :
      (previous??0)+usage.inputTokens+usage.outputTokens);
  }
  const prompts = new Map((projection.messages??[]).filter(item=>item.role==="user").map(item=>[item.id,item]));
  const errors = new Map<string,Extract<OrchestrationV2ThreadProjection["turnItems"][number],{type:"error"}>[]>();
  for (const item of projection.turnItems) {
    if(item.type!=="error" || !item.runId) continue;
    const entries=errors.get(item.runId)??[];
    entries.push(item);
    errors.set(item.runId,entries);
  }
  return projection.runs.flatMap<RoutingObservation>((run)=>{
    const active = ["starting","running","waiting"].includes(run.status);
    if (!active && run.status!=="completed" && run.status!=="failed") return [];
    const at = DateTime.toEpochMillis(run.completedAt??run.startedAt??run.requestedAt);
    if(at>now || now-at>DELEGATED_QUOTA_HISTORY_MS) return [];
    const message=prompts.get(run.userMessageId);
    const failure = latestRootProviderFailure(run,errors.get(run.id)??[]);
    const reason = failure ? autoRouteFailureReason(failure) : undefined;
    const resetAt=failure?.resetAt ? Date.parse(failure.resetAt) : undefined;
    const count = run.rootNodeId ? tokens.get(run.rootNodeId) : undefined;
    return [{
      instanceId:run.providerInstanceId,model:run.modelSelection.model,at,active,
      failed:run.status==="failed",
      ...(message ? {task:routingTask(message.text,message.attachments.some(a=>a.type==="image"))}:{}),
      ...(reason ? {blockedReason:reason}:{}),
      ...(resetAt && Number.isFinite(resetAt) ? {resetAt}:{}),
      ...(count ? {tokens:count}:{}),
      ...(run.startedAt && run.completedAt ? {latencyMs:Math.max(0,at-DateTime.toEpochMillis(run.startedAt))}:{}),
    }];
  }).sort((a,b)=>b.at!-a.at!);
}

export function quotaScope(provider: Pick<ServerProvider,"driver"|"instanceId">,source:ServerProvider|undefined,model:string,now:number) {
  // A measured model-specific budget must stay separate. Otherwise, requests
  // on the same account draw from the same pool, even when a model changes.
  if(modelUsageWindows(source,model,now).some(window=>window.modelIds?.length || window.modelFamilies?.length))
    return "model:"+model;
  if(isWebChatInstance(provider.instanceId))return "site:"+model.split("/")[0];
  const pool=gatewayPool(provider.driver,model);
  return pool?"gateway:"+pool:"account";
}

export function quotaForRoute(observations:readonly RoutingObservation[],model:string, now:number,
  account?:{provider:Pick<ServerProvider,"driver"|"instanceId">;source:ServerProvider|undefined}) {
  const scope=account?quotaScope(account.provider,account.source,model,now):undefined;
  return estimateQuota(observations.flatMap<QuotaSample>(entry=>{
    if(entry.at===undefined)return [];
    if(entry.model!==model && (!account || quotaScope(account.provider,account.source,entry.model,now)!==scope))return [];
    const at=entry.at;
    if(entry.active) return [{at,outcome:"active"}];
    if(entry.blockedReason==="usage_limit" || entry.blockedReason==="free_limit")
      return [{at,outcome:"limited",...(entry.resetAt?{resetAt:entry.resetAt}:{})}];
    if(entry.failed || entry.blockedReason) return [];
    return [{at,outcome:"success",...(entry.tokens?{tokens:entry.tokens}:{})}];
  }),now);
}

function typical(values:readonly number[]){
  const sorted=values.filter(value=>Number.isFinite(value)&&value>0).sort((a,b)=>a-b);
  return sorted[Math.floor(sorted.length/2)];
}

/** Completion and observed cost are evidence of reliability and work performed,
 * never a quality score or a price quote. Require repeated comparable tasks. */
export function routePerformance(history:readonly RoutingObservation[],task:ReturnType<typeof routingTask>){
  const comparable=history.filter(entry=>entry.task===task && !entry.active && (!entry.blockedReason || entry.blockedReason==="provider_error") && !entry.blocked)
    .sort((a,b)=>(b.at??0)-(a.at??0)).slice(0,12);
  const successful=comparable.filter(entry=>!entry.failed);
  if(successful.length<3)return undefined;
  const tokens=successful.flatMap(entry=>entry.tokens?[entry.tokens]:[]);
  const durations=successful.flatMap(entry=>entry.latencyMs?[entry.latencyMs]:[]);
  return {completed:successful.length,attempts:comparable.length,
    tokens:tokens.length>=3?typical(tokens):undefined, latencyMs:durations.length>=3?typical(durations):undefined};
}

export interface SmartRoutingInput {
  readonly helper?: {readonly role?:string | undefined; readonly worktree:boolean} | undefined;
  readonly requested: ModelSelection;
  readonly providers: readonly ServerProvider[];
  readonly settings: ServerSettings;
  readonly projectId: ProjectId;
  readonly text: string;
  readonly images?: boolean | undefined;
  readonly now: number;
  readonly previous?: ModelSelection | undefined;
  readonly observations?: readonly RoutingObservation[];
  readonly escalate?: boolean;
  readonly excludedModels?: readonly string[];
  readonly excludedSelections?: readonly ModelSelection[];
  readonly advice?:
    | {
        readonly task: ReturnType<typeof routingTask>;
        readonly complexity: "simple" | "medium" | "complex";
        readonly preferredSelection?: ModelSelection | undefined;
        readonly reason: string;
      }
    | undefined;
}
export function containsRoutingSecret(text:string) {
  return /authorization\s*:|bearer\s+\S+|(?:api[_-]?key|password|token|secret|пароль|cookie)\s*[:=]|-----BEGIN [\w ]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_)[\w-]{12,}|[a-z][\w+.-]*:\/\/[^\s/:]+:[^\s@]+@/i.test(text);
}

// Text-only ACP helpers receive just the brief. They cannot inspect the workspace.
function allowsTextHelper({helper,text,images}:SmartRoutingInput) {
  if (!helper || helper.worktree || images || text.length>6000 ||
      helper.role==="implementation" || helper.role==="test" || containsRoutingSecret(text)) return false;
  if (/(?:[A-Za-z]:[\\/]|(?:^|\s)(?:\.{0,2}\/|~\/)|\b[\w.-]+\/[\w./-]+\.\w+|\b(?:git|repository|repo|files?|workspace|shell|tool[s]?|terminal|browse|search the web|run tests?|patch|edit|commit)\b|файл|репозит|команд[ауые]|терминал|исходник|открой|запусти|выполни|поищи|в интернете|внеси правк|в проекте)/iu.test(text))return false;
  return /перевед|перевод|предложи|сформулируй|напиши текст|отредактируй текст|резюм|сократи|классифи|выдели|перечисли|крити[кч]|контрпример|ответь текстом|объясни|сравни|оцени|\b(?:summari[sz]e|translate|classify|draft|extract|brainstorm|critique|explain|counterexamples?|rewrite|suggest|list|compare)\b/iu.test(text);
}
export function rankSmartModels(input: SmartRoutingInput) {
  const textHelper=allowsTextHelper(input);
  const modes = resolveAgentWorkModes(input.settings, input.projectId);
  const trivial = isTrivialRoutingTask(input.text) && !input.images;
  const thinking = modes.includes("thinking") || modes.includes("deep-dive");
  const deliberate = thinking || modes.includes("research") || modes.includes("project");
  const fast =
    !input.escalate && (modes.includes("fast") || input.requested.model === "mt-auto/fast");
  const economy =
    !input.escalate && (modes.includes("economy") || input.requested.model === "mt-auto/economy");
  const textTask = routingTask(input.text,false);
  const localTask = input.images ? "vision" : textTask;
  const detectedTask = localTask === "quick" && input.advice ? input.advice.task : localTask;
  const substantialCode =
    detectedTask === "code" &&
    /приложени|гиперпараметр|визуализац|репозит|проект|архитектур|разработ|рефактор|application|repository|project|refactor/i.test(
      input.text,
    );
  const quality =
    input.escalate === true ||
    (!trivial && deliberate) ||
    detectedTask === "reasoning" ||
    input.advice?.complexity === "complex" ||
    substantialCode ||
    input.requested.model === "mt-auto/quality";
  const benchmarkSnapshot = input.settings.modelBenchmarkSnapshot ?? DEFAULT_MODEL_BENCHMARKS;
  const task = !trivial && deliberate && detectedTask === "quick" ? "reasoning" : detectedTask;
  const previousFamily = input.previous ? modelFamily(input.previous.model) : undefined;
  const candidates = input.providers
    .flatMap((provider) => {
      const config = input.settings.providerInstances[provider.instanceId];
      const tier = config?.accountTier;
      const web = isWebChatInstance(provider.instanceId) && provider.driver==="acpRegistry";
      if (config?.routingRole === "excluded" || ((web || config?.routingRole === "assistant") && !textHelper)) return [];
      if (
        !provider.enabled || !isLimitAccountVisible(provider) || config?.hidden ||
        !isProviderAvailable(provider) ||
        !provider.installed ||
        provider.status !== "ready" ||
        provider.auth.status !== "authenticated" ||
        config?.freeAccountPaused ||
        (config?.expiresAt !== undefined && Date.parse(config.expiresAt)<=input.now) ||
        !resolveProjectProviderInstanceEnabled(
          input.settings,
          input.projectId,
          provider.instanceId,
        ) ||
        tier === "paid-api" ||
        (tier !== "free" &&
          !web &&
          tier !== "local" &&
          tier !== "subscription" &&
          !(provider.driver === "codex" && provider.auth.type === "chatgpt") &&
          provider.driver !== "antigravity") ||
        (input.requested.model === "mt-auto/subscription" && tier !== "subscription")
      )
        return [];
      const source = providerUsageDisplaySource(provider, input.providers);
      const ids=usageAccountIds(input.providers,provider);
      const history=(input.observations??[]).filter(entry=>ids.has(entry.instanceId) &&
        (entry.at===undefined || (entry.at<=input.now && input.now-entry.at<=DELEGATED_QUOTA_HISTORY_MS)));
      const latest=history.filter(entry=>entry.at===undefined || input.now-entry.at<30*60_000);
      const pools=new Map<string,string>();
      const scopeFor=(model:string)=>{
        const cached=pools.get(model);
        if(cached!==undefined)return cached;
        const scope=quotaScope(provider,source,model,input.now);
        pools.set(model,scope);
        return scope;
      };
      const estimates=new Map<string,ReturnType<typeof quotaForRoute>>();
      const lastSuccess=new Map<string,number>();
      for(const entry of history){
        if(!entry.at || entry.active || entry.failed || entry.blockedReason || entry.blocked)continue;
        for(const key of ["selection:"+entry.instanceId+"/"+entry.model,scopeFor(entry.model)])
          lastSuccess.set(key,Math.max(entry.at,lastSuccess.get(key)??0));
      }
      const blocked=history.filter(entry=>{
        if(entry.blocked!==undefined) return entry.blocked;
        if(!entry.failed || entry.at===undefined) return false;
        const quota=entry.blockedReason==="usage_limit" || entry.blockedReason==="free_limit";
        const until=quota && entry.resetAt ? entry.resetAt : entry.at+(entry.blockedReason==="sharing_forbidden"?30:entry.blockedReason==="transient_eof"?1:5)*60_000;
        const key=quota?scopeFor(entry.model):"selection:"+entry.instanceId+"/"+entry.model;
        return input.now<until && (lastSuccess.get(key)??0)<=entry.at;
      });
      if (provider.usageLimits?.zeroSpendCap || source?.usageLimits?.zeroSpendCap) return [];
      return provider.models.flatMap((model) => {
        if (
          input.excludedModels?.includes(model.slug) ||
          input.excludedSelections?.some(
            (selection) =>
              selection.instanceId === provider.instanceId && selection.model === model.slug,
          ) ||
          (input.escalate &&
            input.previous?.instanceId === provider.instanceId &&
            input.previous.model === model.slug)
        )
          return [];
        const slug = model.slug.toLowerCase();
        if (
          isSmartModel(slug) ||
          /^(auto|default|antigravity-default)$/.test(slug) ||
          model.isLegacy || model.supportsTextGeneration===false ||
          accountUsageBudgetBlock(
            provider,
            input.providers,
            input.settings,
            input.now,
            model.slug,
          ) ||
          exhaustedAccountUsageWindow(provider, input.providers, input.now, model.slug)
        )
          return [];
        const recent=latest.filter(entry=>entry.model===model.slug);
        const pool=scopeFor(model.slug);
        if(blocked.some(entry=>{
          if(entry.blockedReason==="sharing_forbidden")return entry.instanceId===provider.instanceId;
          if(entry.model===model.slug)return true;
          if(entry.blockedReason!=="usage_limit" && entry.blockedReason!=="free_limit")return false;
          return pool===scopeFor(entry.model);
        }))return [];
        const multimodal = /vl|vision|gemma-?3|gemma3|qwen3\.[56]|gemini|gpt-[56]|claude/.test(
          slug,
        );
        if (task === "vision" && !multimodal) return [];
        if ((task === "computer" || textTask==="computer") && provider.driver !== "codex" && provider.driver !== "antigravity")
          return [];
        const local = tier === "local" || /ollama/.test(slug);
        const free = tier === "free" || local;
        const small = /(?:^|[/:_-])(?:[1-9]|1\d|20)b\b|luna|haiku|flash|mini|small|lightning/.test(
          slug,
        );
        const strong = /astra|opus|pro\b|120b|397b|deepseek|glm|kimi|big-pickle|sol|terra/.test(
          slug,
        );
        let priority = task === "quick" ? (small ? 60 : 25) : strong ? 65 : small ? 20 : 45;
        if (task === "code" && /codex|terra|sol|coder|qwen|deepseek|big-pickle/.test(slug))
          priority += 20;
        if (task === "reasoning" && /astra|opus|pro\b|120b|397b/.test(slug)) priority += 20;
        if (task === "vision" && multimodal) priority += 20;
        const benchmark = modelBenchmark(slug, provider.driver, benchmarkSnapshot);
        const codeScore = task === "code" ? benchmark.coding?.score : undefined;
        // A model evaluated in a different agent is useful evidence, with lower confidence.
        // Unknown models keep a neutral prior; their names never become benchmark scores.
        const measured =
          task === "code"
            ? codeScore
            : task === "reasoning"
              ? benchmark.intelligence?.score
              : undefined;
        if (measured !== undefined)
          priority = 40 + measured * 0.8 - (task === "code" && !benchmark.sameHarness ? 8 : 0);
        const testedComputerUse =
          task === "computer" && provider.driver === "codex" && slug === "gpt-6.1-terra";
        if (testedComputerUse) priority += 22;
        if (!quality && free) priority += task === "code" ? 28 : 20;
        if (local && task !== "quick" && measured === undefined) priority -= 15;
        if (fast) priority += quality ? (small && strong ? 8 : 0) : small ? 35 : -15;
        if (economy) priority += quality ? (free && strong && measured!==undefined && measured>=45 ? 12 : 0) : free ? 35 : -15;
        if (web && slug==="chatgpt") priority += 105;
        if (input.escalate && previousFamily && modelFamily(model.slug) === previousFamily)
          priority += 8;
        const measuredWindows = freshUsageWindows(source, model.slug, input.now);
        const remaining =
          measuredWindows.length > 0
            ? Math.min(...measuredWindows.map((window) => 100 - window.usedPercent))
            : null;
        if(remaining===null && !estimates.has(pool))
          estimates.set(pool,quotaForRoute(history,model.slug,input.now,{provider,source}));
        const estimate = remaining===null ? estimates.get(pool)! : null;
        if(estimate?.retryAt && estimate.retryAt>input.now) return [];
        const lowHeadroom=remaining!==null ? remaining<=(quality?15:5) :
          estimate?.remaining!=null && estimate.remaining<=(quality?2:1);
        if (remaining !== null) priority -= Math.max(0, 30 - remaining);
        else if(estimate) {
          priority-=Math.min(24,estimate.inFlight*12);
          if(estimate.remaining===0)priority-=60;
          else if(lowHeadroom)priority-=32;
          else if(estimate.retryAt!==null)priority-=18;
        }
        if (
          input.previous?.instanceId === provider.instanceId &&
          input.previous.model === model.slug
        )
          priority += task === "quick" ? 12 : 8;
        priority -= Math.min(60,recent.filter((observation) => observation.failed && observation.blockedReason!=="usage_limit" && observation.blockedReason!=="free_limit").length * 30);
        const performance=routePerformance(history.filter(entry=>entry.model===model.slug),task);
        if(performance){
          const reliability=performance.completed/performance.attempts;
          priority+=(reliability-.75)*(quality?10:24);
          if(reliability>=.8 && performance.tokens && (!quality || economy))
            priority+=Math.max(-8,Math.min(8,Math.log2(2500/performance.tokens)*(economy?4:2)));
        }
        const latency = performance?.latencyMs ?? recent.find(
          (observation) => observation.latencyMs !== undefined,
        )?.latencyMs;
        if (latency !== undefined) priority -= Math.min(fast && !quality ? 35 : 12, latency / 3000);
        return [
          { provider, model, priority, free, local, remaining, estimate,lowHeadroom,codeScore, testedComputerUse,performance },
        ];
      });
    })
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        a.provider.instanceId.localeCompare(b.provider.instanceId) ||
        a.model.slug.localeCompare(b.model.slug),
    );
  return {candidates,task,thinking,trivial,quality,fast,economy,benchmarkSnapshot};
}

export function selectSmartModel(input:SmartRoutingInput): { selection: ModelSelection; reason: string; alternatives: number } | null {
  if(!isSmartModel(input.requested.model)) return null;
  const {candidates,task,thinking,trivial,quality,fast,economy,benchmarkSnapshot}=rankSmartModels(input);
  const best = candidates[0];
  const preferred = input.advice?.preferredSelection;
  const advised = candidates.find(
    (candidate) =>
      candidate.provider.instanceId === preferred?.instanceId &&
      candidate.model.slug === preferred.model,
  );
  const target =
    advised && best && (!advised.lowHeadroom || best.lowHeadroom) && advised.priority >= best.priority - (quality ? 8 : 16) ? advised : best;
  if (!target) return null;
  const reasoningOption =
    thinking && !trivial
      ? target.model.capabilities?.optionDescriptors?.find(
          (option) =>
            option.type === "select" &&
            (option.role === "reasoning" ||
              ["reasoningEffort", "effort", "reasoning", "thought_level"].includes(option.id)),
        )
      : undefined;
  const effort =
    reasoningOption?.type === "select"
      ? (fast || economy ? ["high", "xhigh", "max"] : ["max", "xhigh", "high"]).find((value) =>
          reasoningOption.options.some((choice) => choice.id === value),
        )
      : undefined;
  const evidence =
    target.codeScore !== undefined
      ? `; Terminal-Bench ${benchmarkSnapshot.terminalVersion}, лучший опубликованный режим: ${target.codeScore}% (${BENCHMARK_SOURCES.coding}); проверено ${(benchmarkSnapshot.codingCheckedAt??benchmarkSnapshot.checkedAt).slice(0, 10)}`
      : target.testedComputerUse
        ? `; опубликована оценка OSWorld 2.1 (${TERRA_OSWORLD_SOURCE})`
        : "";
  const stats=target.performance;
  const localEvidence=stats
    ? `. В этом чате завершено ${stats.completed} из ${stats.attempts} похожих запусков${stats.tokens?`, медиана ${stats.tokens} токенов`:""}`
    : "";
  const taskLabel = {
    quick: "короткая задача",
    code: "работа с кодом",
    reasoning: "сложная задача",
    vision: "изображения",
    computer: "управление ПК",
  }[task];
  return {
    selection: {
      instanceId: target.provider.instanceId,
      model: target.model.slug,
      ...(reasoningOption && effort
        ? { options: [{ id: reasoningOption.id, value: effort }] }
        : {}),
    },
    reason: `${taskLabel}; ${target.local ? "локальная модель" : target.free ? "бесплатный маршрут" : "подключённая подписка"}; ${target.remaining !== null ? `остаток квоты ${Math.round(target.remaining)}%` : target.estimate?.remaining!=null ? `по истории осталось ≈ ${target.estimate.remaining} запусков (циклов: ${target.estimate.cycles})` : "недостаточно данных о квоте"}; выбор из ${candidates.length} доступных маршрутов${evidence}${localEvidence}${advised === target && input.advice ? `; совет нейророутера: ${input.advice.reason}` : ""}`,
    alternatives: candidates.length,
  };
}
