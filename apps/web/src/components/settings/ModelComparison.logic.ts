import { isSmartModel } from "@t3tools/shared/smartModelRouting";
import { gatewayModelIds, type ServerProvider } from "@t3tools/contracts";
import { benchmarkModelId, type ModelBenchmarkSnapshot } from "@t3tools/shared/modelBenchmarks";
import type { ApiAccounts } from "./GatewaySettings.logic";

type Source = Pick<ServerProvider, "instanceId" | "displayName" | "driver" | "enabled"> & {
  readonly models: ReadonlyArray<{ readonly slug: string }>;
};
type Candidate = {
  slug: string;
  driver: string;
  accountTier?: string | undefined;
  routingRole?: string | undefined;
  instanceId: string;
};

export function comparisonModels(
  providers: readonly Source[],
  accounts: ApiAccounts,
  snapshot: ModelBenchmarkSnapshot,
) {
  const rows = new Map<string, Candidate>();
  const add = (instanceId: string, name: string, driver: string, slug: string) => {
    if (!slug || isSmartModel(slug)) return;
    const account = accounts[instanceId];
    if (account?.hidden || account?.enabled === false) return;
    const candidate = {
      slug,
      driver,
      instanceId,
      accountTier: account?.accountTier,
      routingRole: account?.routingRole,
    };
    const key = slug + " · " + name;
    rows.set(
      rows.has(key) && rows.get(key)?.instanceId !== instanceId
        ? key + " (" + instanceId + ")"
        : key,
      candidate,
    );
  };
  const servers = new Map(providers.map((p) => [String(p.instanceId), p]));
  for (const p of providers) {
    if (!p.enabled) continue;
    for (const { slug } of p.models)
      add(p.instanceId, p.displayName ?? p.instanceId, p.driver, slug);
  }
  // An API connection can be saved before its first catalog refresh.
  for (const [id, account] of Object.entries(accounts)) {
    const server = servers.get(id);
    if (server?.enabled === false) continue;
    const config = account.config as { customModels?: unknown } | null;
    if (!Array.isArray(config?.customModels)) continue;
    for (const slug of gatewayModelIds(
      config.customModels.filter((v): v is string => typeof v === "string"),
    ))
      add(id, server?.displayName ?? account.displayName ?? id, account.driver, slug);
  }
  for (const entry of [...snapshot.coding, ...snapshot.intelligence]) {
    if (!rows.has(entry.model))
      rows.set(entry.model, { slug: entry.model, driver: "", instanceId: "" });
  }
  return rows;
}

export function initialComparison(rows: ReadonlyMap<string, Candidate>) {
  const a = rows.keys().next().value ?? "";
  const first = benchmarkModelId(rows.get(a)?.slug ?? "");
  return [
    a,
    [...rows].find(([, candidate]) => benchmarkModelId(candidate.slug) !== first)?.[0] ?? "",
  ] as const;
}
