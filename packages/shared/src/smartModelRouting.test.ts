import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { quotaForRoute,rankSmartModels,routePerformance, routingTask, routingTaskText, selectSmartModel } from "./smartModelRouting.ts";
import { autoRouteFailureReason } from "./orchestrationV2ThreadError.ts";

it("distinguishes sharing, quota and transient transport failures", () => {
  const failure = { message: "failed", retryable: null };
  expect(
    autoRouteFailureReason({
      ...failure,
      class: "transport_error",
      code: "httpConnectionFailed",
      message:
        "unexpected status 403 Forbidden: The ChatGPT user is not eligible for subscription sharing.",
    }),
  ).toBe("sharing_forbidden");
  expect(
    autoRouteFailureReason({
      ...failure,
      class: "transport_error",
      code: "responseStreamDisconnected",
      message: "The model is at capacity. Please try a different model.",
    }),
  ).toBe("model_capacity");
  expect(
    autoRouteFailureReason({
      ...failure,
      class: "provider_error",
      code: "subscription_sharing_unsupported_capability",
    }),
  ).toBe("sharing_forbidden");
  expect(
    autoRouteFailureReason({
      ...failure,
      class: "usage_limit",
      code: "subscription_sharing_usage_limit_exceeded",
    }),
  ).toBe("usage_limit");
  expect(autoRouteFailureReason({ ...failure, class: "usage_limit", code: "free_limit" })).toBe(
    "free_limit",
  );
  expect(autoRouteFailureReason({ ...failure, class: "transport_error", code: "eof" })).toBe(
    "transient_eof",
  );
});

const provider = (id: string, driver: string, models: string[]): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  version: null,
  auth: { status: "authenticated", type: driver === "codex" ? "chatgpt" : "api" },
  checkedAt: "2026-11-17T00:00:00Z",
  models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
  slashCommands: [],
  skills: [],
});
const providers = [
  provider("free", "opencode", ["ovh-free/gpt-oss-20b", "ovh-free/gpt-oss-120b"]),
  provider("codex", "codex", ["gpt-6-astra", "gpt-6.1-sol"]),
  provider("paid", "opencode", ["paid/gpt-6-astra"]),
];
const input = {
  requested: { instanceId: ProviderInstanceId.make("codex"), model: "mt-auto" },
  providers,
  settings: {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      free: {
        driver: ProviderDriverKind.make("opencode"),
        enabled: true,
        accountTier: "free" as const,
      },
      codex: {
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        accountTier: "subscription" as const,
      },
      paid: {
        driver: ProviderDriverKind.make("opencode"),
        enabled: true,
        accountTier: "paid-api" as const,
      },
    },
  },
  projectId: ProjectId.make("project"),
  text: "Переведи слово hello",
  now: Date.parse("2026-11-17T00:00:00Z"),
};

it("routes bounded text helpers to the signed-in web ChatGPT only for suitable briefs", () => {
  const web = provider("web-ai", "acpRegistry", ["gemini", "chatgpt"]);
  const request = {
    ...input,
    settings: { ...input.settings, providerInstances: {
      ...input.settings.providerInstances,
      "web-ai": {driver:web.driver, routingRole:"assistant" as const, accountTier:"unknown" as const, enabled:true},
    }},
    providers:[...providers,web],
    helper: {role:"review" as const, worktree:false},
    text:"Предложи три контрпримера к тезису о стабильности цены. Ответь текстом.",
  };
  expect(selectSmartModel(request)?.selection.model).toBe("chatgpt");
  expect(selectSmartModel({...request,excludedSelections:[{instanceId:web.instanceId,model:"chatgpt"}]})?.selection.model).not.toBe("chatgpt");
  for (const change of [
    {helper:undefined},
    {helper:{role:"implementation",worktree:false}},
    {helper:{role:"research",worktree:true}},
    {providers:[{...web,auth:{status:"unauthenticated" as const}}]},
    {text:"Напиши тесты в файле src/index.ts и запусти их"},
    {text:"Переведи: password=example"},
    {text:"Review changes to the repo and verify against local files"},
    {text:"Переведи файл из C:\\Users\\local\\docs"},
    {text:"Сделай обзор сайта",images:true},
  ]){
    expect(selectSmartModel({...request,...change})?.selection.instanceId).not.toBe("web-ai");
  }
});

it("respects unexpired long resets across models and clears them on a confirmed recovery", () => {
  const refused = {instanceId:"free",model:"ovh-free/gpt-oss-20b",at:input.now-3600000,resetAt:input.now+3600000,failed:true,blockedReason:"usage_limit" as const};
  expect(selectSmartModel({...input,observations:[refused]})?.selection.instanceId).toBe("codex");
  expect(selectSmartModel({...input,observations:[refused,{instanceId:"free",model:refused.model,at:input.now-1000}]})?.selection.instanceId).toBe("free");
});

it("skips hidden profiles, quota logins and non-text models",()=>{
  const visible = providers[1]!;
  for (const candidate of [
    {...visible,hidden:true},
    provider("quota-codex","codex",["gpt-6-astra"]),
    {...visible, models:visible.models.map(model=>({...model,supportsTextGeneration:false}))},
  ])expect(selectSmartModel({...input,providers:[candidate]})).toBeNull();
});

it("keeps a sibling model eligible when a refusal matches a model-only window", () => {
  const codex = providers[1]!;
  const selection = selectSmartModel({
    ...input,
    providers: [{...codex,usageLimits:{checkedAt:codex.checkedAt,windows:[
      {kind:"weekly",id:"only",label:"Model",modelIds:["gpt-6-astra"],usedPercent:100}
    ]}}],
    observations: [{instanceId:"codex",model:"gpt-6-astra",blocked:true,blockedReason:"usage_limit"}],
  });
  expect(selection?.selection.model).toBe("gpt-6.1-sol");
});

it("avoids exhausted account and model families while keeping usable models on the same gateway", () => {
  const [free, codex] = providers;
  const gateway = {
    ...free!,
    models: provider("free", "opencode", ["ovh-free/claude-haiku", "ovh-free/gemini-flash"]).models,
    usageLimits: {
      checkedAt: free!.checkedAt,
      windows: [
        {
          id: "claude-monthly",
          label: "Claude",
          kind: "monthly" as const,
          modelFamilies: ["Claude"],
          usedPercent: 100,
        },
      ],
    },
  };
  expect(selectSmartModel({ ...input, providers: [gateway, codex!] })?.selection).toMatchObject({
    instanceId: gateway.instanceId,
    model: "ovh-free/gemini-flash",
  });
});

it("keeps arithmetic cheap and recognizes the user's perceptron app as substantial coding", () => {
  expect(routingTaskText("продолжай", ["создай приложение перцептрона", "итоговый"])).toContain(
    "создай приложение",
  );
  expect(routingTaskText("1 + 1", ["создай приложение перцептрона"])).toBe("1 + 1");
  expect(routingTask("напиши простой перцептрон на C++", false)).toBe("code");
  expect(
    routingTask("сделай приложение с визуализацией работы перцептрона и обучения", false),
  ).toBe("code");
  expect(
    selectSmartModel({
      ...input,
      text: "1 + 1",
      previous: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-astra" },
    })?.selection.instanceId,
  ).toBe("free");
  const app = selectSmartModel({
    ...input,
    text: "сделай приложение с визуализацией работы перцептрона и обучения",
    previous: { instanceId: ProviderInstanceId.make("free"), model: "ovh-free/gpt-oss-20b" },
  });
  expect(app?.selection.model).toBe("gpt-6.1-sol");
  expect(
    selectSmartModel({
      ...input,
      text: "1 + 1",
      settings: { ...input.settings, agentWorkModes: ["thinking", "research"] },
    })?.selection.instanceId,
  ).toBe("free");
  expect(
    selectSmartModel({
      ...input,
      excludedModels: ["ovh-free/gpt-oss-20b", "ovh-free/gpt-oss-120b"],
    })?.selection.instanceId,
  ).toBe("codex");
  const forbidden = selectSmartModel({
    ...input,
    advice: {
      task: "quick",
      complexity: "simple",
      preferredSelection: {
        instanceId: ProviderInstanceId.make("paid"),
        model: "paid/gpt-6-astra",
      },
      reason: "Bad advice",
    },
  });
  expect(forbidden?.selection.instanceId).toBe("free");
});

it("selects across all providers by task and preserves a healthy cached route when suitable", () => {
  expect(selectSmartModel(input)?.selection.model).toBe("ovh-free/gpt-oss-20b");
  const complex = selectSmartModel({
    ...input,
    text: "Исправь архитектуру и докажи причину ошибки",
    requested: { ...input.requested, model: "mt-auto/quality" },
  });
  expect(complex?.selection.instanceId).toBe("codex");
  expect(complex?.selection.model).toBe("gpt-6-astra");
  expect(
    selectSmartModel({
      ...input,
      previous: { instanceId: ProviderInstanceId.make("free"), model: "ovh-free/gpt-oss-20b" },
    })?.selection.model,
  ).toBe("ovh-free/gpt-oss-20b");
  expect(selectSmartModel({ ...input, images: true })?.selection.instanceId).toBe("codex");
  expect(
    selectSmartModel({
      ...input,
      providers: [{ ...providers[0]!, auth: { status: "unknown" } }, providers[1]!],
    })?.selection.instanceId,
  ).toBe("codex");
  expect(
    selectSmartModel({
      ...input,
      providers: [{ ...providers[0]!, auth: { status: "unauthenticated" } }, providers[1]!],
    })?.selection.instanceId,
  ).toBe("codex");
});

it("does not route to shared Codex when the project disables it", () => {
  const result = selectSmartModel({
    ...input,
    text: "исправь ошибку в проекте Fortnite и добавь тест",
    projectId: ProjectId.make("project"),
    settings: {
      ...input.settings,
      projectSettingsOverrides: {
        [ProjectId.make("project")]: {
          providerInstances: { [ProviderInstanceId.make("codex")]: { enabled: false } },
        },
      },
    },
  });

  expect(result?.selection.instanceId).not.toBe("codex");
});

it("uses only explicitly marked subscriptions in subscription-only mode", () => {
  const autoSubscription = {
    ...input,
    requested: { ...input.requested, model: "mt-auto/subscription" },
  };
  expect(selectSmartModel(autoSubscription)?.selection.instanceId).toBe("codex");
  expect(selectSmartModel({ ...autoSubscription, escalate: true })?.selection.instanceId).toBe(
    "codex",
  );
  expect(
    selectSmartModel({
      ...autoSubscription,
      settings: { ...input.settings, providerInstances: {} },
    }),
  ).toBeNull();
});

it("skips paid, disabled, exhausted and failed routes and honors actual quota resets", () => {
  const limited = {
    ...providers[0]!,
    usageLimits: {
      checkedAt: "2026-11-17T00:00:00Z",
      windows: [
        {
          id: "session",
          label: "Session",
          kind: "session" as const,
          usedPercent: 100,
          resetsAt: "2026-11-17T01:00:00Z",
        },
      ],
    },
  };
  expect(
    selectSmartModel({ ...input, providers: [limited, providers[1]!, providers[2]!] })?.selection
      .instanceId,
  ).toBe("codex");
  expect(
    selectSmartModel({ ...input, providers: [limited], now: Date.parse("2026-11-17T02:00:00Z") })
      ?.selection.instanceId,
  ).toBe("free");
  expect(selectSmartModel({ ...input, providers: [providers[2]!] })).toBeNull();
  expect(
    selectSmartModel({ ...input, providers: [{ ...providers[0]!, enabled: false }] }),
  ).toBeNull();
  expect(
    selectSmartModel({
      ...input,
      observations: providers[0]!.models.map((model) => ({
        instanceId: "free",
        model: model.slug,
        blocked: true,
      })),
    })?.selection.instanceId,
  ).toBe("codex");
  expect(
    selectSmartModel({
      ...input,
      observations: [
        {
          instanceId: "free",
          model: "ovh-free/gpt-oss-20b",
          blocked: true,
          blockedReason: "free_limit",
        },
      ],
    })?.selection.instanceId,
  ).toBe("codex");
});

it("honors a project provider override before choosing Auto", () => {
  const fortniteProject = ProjectId.make("83b4a9a2-6f06-4dee-bf7d-55a408b523db");
  const settings = {
    ...input.settings,
    projectSettingsOverrides: {
      [fortniteProject]: {
        providerInstances: { free: { enabled: false } },
      },
    },
  };
  expect(
    selectSmartModel({ ...input, projectId: fortniteProject, settings })?.selection.instanceId,
  ).toBe("codex");
});

it("escalates to another capable model and applies work profiles without paid API fallback", () => {
  const previous = { instanceId: ProviderInstanceId.make("free"), model: "ovh-free/gpt-oss-20b" };
  const escalated = selectSmartModel({ ...input, previous, escalate: true });
  expect(escalated?.selection.model).toBe("gpt-6-astra");
  expect(
    selectSmartModel({
      ...input,
      previous,
      escalate: true,
      excludedModels: ["gpt-6-astra", "gpt-6.1-sol"],
    })?.selection.model,
  ).toBe("ovh-free/gpt-oss-120b");
  expect(
    selectSmartModel({ ...input, settings: { ...input.settings, agentWorkProfile: "thinking" } })
      ?.selection.model,
  ).toBe("gpt-6-astra");
  expect(
    selectSmartModel({ ...input, settings: { ...input.settings, agentWorkProfile: "economy" } })
      ?.selection.instanceId,
  ).toBe("free");
});

it("combines Fast and economy with stronger reasoning for a deliberate task", () => {
  const first = selectSmartModel({
    ...input,
    settings: { ...input.settings, agentWorkModes: ["fast", "economy"] },
  });
  expect(first?.selection.model).toBe("ovh-free/gpt-oss-20b");
  const deliberate = selectSmartModel({
    ...input,
    settings: { ...input.settings, agentWorkModes: ["fast", "economy", "thinking", "web"] },
  });
  expect(deliberate?.selection.model).toBe("gpt-6-astra");
});

it("prefers headroom over an online suggestion and permits a single uncertain route", () => {
  const model = "ovh-free/gpt-oss-20b";
  const first = provider("free","opencode",[model]);
  const second = provider("second","opencode",[model]);
  const request = {
    ...input,providers:[first,second],
    settings:{...input.settings,providerInstances:{...input.settings.providerInstances,second:input.settings.providerInstances.free}},
    observations: [
      {instanceId:"free",model,at:input.now-26*60000,blockedReason:"free_limit",failed:true},
      {instanceId:"free",model,at:input.now-16*60000},
      {instanceId:"free",model,at:input.now-15*60000},
      {instanceId:"free",model,at:input.now-14*60000,blockedReason:"free_limit",failed:true},
      {instanceId:"free",model,at:input.now-3*60000},
    ],
    advice:{task:"quick", complexity:"simple",preferredSelection:{instanceId:first.instanceId,model},reason:"preferred"}
  } as const;
  expect(selectSmartModel(request)?.selection.instanceId).toBe("second");
  expect(selectSmartModel({...request,providers:[first]})?.reason).toContain("≈ 1");
  const measured = {...first,usageLimits:{checkedAt:first.checkedAt, windows:[{id:"current",label:"Current",kind:"session" as const,usedPercent:3}]}};
  expect(selectSmartModel({...request,providers:[measured,second]})?.selection.instanceId).toBe("free");
});

it("keeps an explicit Codex model on Codex and checks combined screen and tool needs", () => {
  const anti = provider("antigravity","antigravity",["claude-sonnet"]);
  const settings = {...input.settings,providerInstances:{...input.settings.providerInstances,antigravity:{driver:anti.driver,enabled:true,accountTier:"subscription" as const}}};
  expect(selectSmartModel({...input,settings,providers:[anti],requested:{instanceId:providers[1]!.instanceId,model:"gpt-6-astra"}})).toBeNull();
  const vision = provider("free","opencode",["vision-mini"]);
  expect(selectSmartModel({...input,providers:[vision],images:true,text:"Нажми кнопку в окне приложения"})).toBeNull();
  expect(routingTask("Разберись, почему после миграции падает сборка, почини и прогони проверки",false)).toBe("code");
  expect(routingTask("Compare the tradeoffs and derive a rigorous proof",false)).toBe("reasoning");
  expect(routingTaskText("теперь доделай",["Почини сборку сервера"])).toContain("сборку");
});

it("charges launches to the common gateway even if each request changes the model",()=>{
 const provider=providers[0]!;
 const samples=[
  {instanceId:"free",model:"ovh-free/a",at:input.now-1200000,failed:true,blockedReason:"free_limit"},
  {instanceId:"free",model:"ovh-free/a",at:input.now-900000},
  {instanceId:"free",model:"ovh-free/b",at:input.now-870000},
  {instanceId:"free",model:"ovh-free/c",at:input.now-860000},
  {instanceId:"free",model:"ovh-free/a",at:input.now-800000,failed:true,blockedReason:"free_limit",resetAt:input.now+900000},
  {instanceId:"free",model:"ovh-free/b",at:input.now-210000},
  {instanceId:"free",model:"ovh-free/c",at:input.now-150000,active:true},
  {instanceId:"free",model:"other/a",at:input.now-60000},
 ] as const;
 expect(quotaForRoute(samples,"ovh-free/z",input.now,{provider,source:provider})).toMatchObject({cycles:1,remaining:1,inFlight:1,retryAt:null});
 expect(quotaForRoute(samples,"other/a",input.now,{provider,source:provider}).remaining).toBeNull();
 expect(rankSmartModels({...input,providers:[provider],observations:samples}).candidates).toHaveLength(2);
});

it("uses the median of comparable measured work, keeps model and task identities and avoids an expensive outlier",()=>{
 const first="ovh-free/first",second="ovh-free/second";
 const history=[...([900,200,170,26000].map(tokens=>({instanceId:"free",model:second,tokens,task:"quick" as const}))),
   ...[12000,11000,15000].map(tokens=>({instanceId:"free",model:first,tokens,task:"quick" as const})),
   {instanceId:"free",model:second,tokens:50000,task:"code" as const}];
 expect(routePerformance(history.filter(x=>x.model===second),"quick")?.tokens).toBe(900);
 expect(routePerformance(history,"code")).toBeUndefined();
 const result=selectSmartModel({...input,providers:[provider("free","opencode",[first,second])],observations:history});
 expect(result?.selection.model).toBe(second);
 expect(result?.reason).toContain("900 токенов");
});
