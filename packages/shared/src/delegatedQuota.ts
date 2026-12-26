import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export const DELEGATED_QUOTA_HISTORY_MS = 7 * 24 * 60 * 60_000;
export const DELEGATED_QUOTA_COOLDOWN_MS = 5 * 60_000;
export const QUOTA_FAILURE =
  /(?:free[-_ ]limit|free-models-per-min|usage_limit_exceeded|(?:free|usage|plan|account)\s+limit\s+(?:was\s+|has\s+been\s+)?(?:reached|exceeded)|(?:quota|rate[ -]?limit)\s+(?:was\s+|has\s+been\s+)?(?:reached|exceeded|exhausted))/i;

export type DelegatedQuotaEstimate = {
  readonly cycles: number;
  readonly basis: "tokens" | "requests";
  readonly inFlight: number;
  readonly remaining: number | null;
  readonly requestsPerCycle: number | null;
  readonly recoveryMs: number | null;
  readonly retryAt: number | null;
};

export function gatewayPool(driver: string, model: string) {
  if (driver !== "opencode") return null;
  const prefix = model.split("/")[0];
  return prefix && model.includes("/") ? prefix : null;
}

export function estimateDelegatedQuota(
  tasks: ReadonlyArray<
    Pick<
      OrchestrationV2Subagent,
      | "origin"
      | "providerInstanceId"
      | "modelSelection"
      | "model"
      | "status"
      | "result"
      | "updatedAt"
      | "completedAt"
    >
  >,
  provider: Pick<ServerProvider, "driver" | "instanceId">,
  model: string,
  now: number,
  sharedGateway: boolean,
): DelegatedQuotaEstimate {
  const pool = sharedGateway ? gatewayPool(provider.driver, model) : null;
  const matches = tasks.filter((task) => {
    if (task.origin !== "app_owned" || task.providerInstanceId !== provider.instanceId)
      return false;
    const slug = task.modelSelection?.model ?? task.model;
    if (!sharedGateway || slug === null) return slug === model;
    return pool === null || gatewayPool(provider.driver, slug) === pool;
  });
  return estimateQuota(matches.flatMap<QuotaSample>((task) => {
    const at = DateTime.toEpochMillis(task.completedAt ?? task.updatedAt);
    if(isOrchestrationV2WorkActive(task.status)) return [{at,outcome:"active"}];
    if(task.status === "completed") return [{at,outcome:"success"}];
    if(task.status === "failed" && QUOTA_FAILURE.test(task.result ?? "")) return [{at,outcome:"limited"}];
    return [];
  }),now);
}

export interface QuotaSample {
  readonly at: number;
  readonly outcome: "active" | "success" | "limited";
  readonly tokens?: number;
  readonly resetAt?: number;
}

const quantile = (values: number[], fraction: number) =>
  values.sort((a,b)=>a-b)[Math.floor((values.length-1)*fraction)] ?? null;

export function estimateQuota(history: readonly QuotaSample[], now: number): DelegatedQuotaEstimate {
  const samples = history.filter(({at})=>at<=now && now-at<=DELEGATED_QUOTA_HISTORY_MS).sort((a,b)=>a.at-b.at);
  const cycles: {requests:number; tokens:number|null}[] = [];
  const recovery: number[] = [];
  let inFlight=0;
  let failure: QuotaSample|undefined;
  let requests=0;
  let spent:number|null=0;
  const sizes:number[]=[];
  for(const sample of samples) {
    if(sample.outcome==="active"){inFlight++;continue;}
    if(sample.outcome==="limited"){
      if(failure && requests>0) cycles.push({requests,tokens:spent});
      failure=sample;
      requests=0;
      spent=0;
      continue;
    }
    // Before the first refusal the beginning of the cycle is unknown.
    if(!failure || sample.at<=failure.at) continue;
    if(requests===0) recovery.push(sample.at-failure.at);
    requests++;
    if(sample.tokens && sample.tokens>0 && Number.isFinite(sample.tokens)){
      if(spent!==null) spent+=sample.tokens;
      sizes.push(sample.tokens);
    }else spent=null;
  }
  const recent=cycles.slice(-6);
  const requestsPerCycle=quantile(recent.map(cycle=>cycle.requests),0.25);
  const recoveryMs=quantile(recovery.slice(-6),0.75);
  const retryAt=failure && !requests
    ? failure.resetAt && failure.resetAt>failure.at ? failure.resetAt
      : failure.at+Math.max(DELEGATED_QUOTA_COOLDOWN_MS,Math.min(recoveryMs??0,60*60_000))
    : null;
  let remaining=requestsPerCycle===null ? null : retryAt!==null
    ? retryAt>now ? 0 : null
    : Math.max(0,requestsPerCycle-requests-inFlight);
  const tokenBudget=quantile(recent.flatMap(({tokens})=>tokens===null?[]:[tokens]),0.25);
  const typical=quantile(sizes.slice(-12),0.75);
  let basis:DelegatedQuotaEstimate["basis"]="requests";
  if(remaining!==null && requests>0 && spent!==null && typical && tokenBudget){
    const byTokens=Math.max(0,Math.floor((tokenBudget-spent)/typical)-inFlight);
    if(byTokens<remaining){remaining=byTokens;basis="tokens";}
  }
  return {
    cycles:recent.length,basis,inFlight,remaining,requestsPerCycle,recoveryMs,
    retryAt,
  };
}
