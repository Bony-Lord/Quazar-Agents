import { DEFAULT_SERVER_SETTINGS,ProjectId,ProviderDriverKind,ProviderInstanceId,type ServerProvider } from "@t3tools/contracts";
import {expect, it} from "vite-plus/test";
import {advisorPlan, compactAdvisorText} from "./AutoRoutingAdvisor.ts";

const gateway=ProviderInstanceId.make("omniroute-free");
const codex=ProviderInstanceId.make("codex");
const projectId=ProjectId.make("83b4a9a2-6f06-4dee-bf7d-55a408b523db");
const model=(slug:string)=>({slug,name:slug,isCustom:false,capabilities:null});
const online={
  ...DEFAULT_SERVER_SETTINGS,
  autoRoutingAdvisor:"online" as const,
  providerInstances:{
    [gateway]:{driver:ProviderDriverKind.make("acpRegistry"),enabled:true,accountTier:"free" as const,routingRole:"assistant" as const},
    [codex]:{driver:ProviderDriverKind.make("codex"),enabled:true,accountTier:"subscription" as const},
  }
};
const advisor: ServerProvider={
  instanceId:gateway,driver:ProviderDriverKind.make("acpRegistry"),enabled:true,installed:true,status:"ready",
  version:null,auth:{status:"authenticated"},checkedAt:"2026-11-17T00:00:00Z",
  models:[model("omniroute/cfp/new-chat-free")],skills:[],slashCommands:[]
};
const input={
  requested:{instanceId:codex,model:"mt-auto"},
  text:"Найди причину падения сборки сервера в проекте и исправь регрессию. Прогони тесты.",
  settings:online,projectId,
  now:Date.parse(advisor.checkedAt),
  providers:[advisor,{...advisor,driver:ProviderDriverKind.make("codex"),instanceId:codex,models:[model("gpt-6-astra"),model("gpt-6-luna")]}],
};

it("defaults to offline and never forwards access secrets or a forbidden project",()=>{
  for(const settings of [{...DEFAULT_SERVER_SETTINGS,providerInstances:online.providerInstances},{...online,autoRoutingAdvisor:"offline" as const},
    {...online,projectSettingsOverrides:{[projectId]:{providerInstances:{[gateway]:{enabled:false}}}}}]){
    expect(advisorPlan({...input,settings})).toBeUndefined();
  }
  expect(advisorPlan({...input,text:input.text+" Authorization: Bearer abcdef-test-secret"})).toBeUndefined();
  expect(advisorPlan({...input,text:"1 + 1"})).toBeUndefined();
});

it("uses the actual free catalog and only discloses eligible choices without login identifiers",()=>{
  const plan=advisorPlan(input);
  expect(plan?.model).toBe("cfp/new-chat-free");
  expect(plan?.choices.map(choice=>choice.model).sort()).toEqual(["gpt-6-astra","gpt-6-luna"]);
  expect(plan?.choices.every(choice=>!choice.id.includes("codex"))).toBe(true);
  expect(advisorPlan({...input,excludedModels:["gpt-6-astra","gpt-6-luna"]})).toBeUndefined();
  expect(advisorPlan({...input,providers:[{...advisor,usageLimits:{checkedAt:advisor.checkedAt,windows:[],zeroSpendCap:true}},input.providers[1]!]})).toBeUndefined();
});

it("uses the explicitly selected free advisor without OmniRoute and sends only bounded anonymous candidates",()=>{
  const id=ProviderInstanceId.make("mt-free-kilo");
  const direct={...advisor,instanceId:id,models:[model("kilo-auto/free")]};
  const settings={...online,autoRoutingAdvisor:"online-free" as const,providerInstances:{
    [id]:{...online.providerInstances[gateway]!,driver:direct.driver,accountTier:"free" as const,
      config:{directChat:{service:"kilo",baseUrl:"https://ai-gateway.kilo.ai/api/v1"}}},
    [codex]:online.providerInstances[codex]!,
  }};
  const request={...input,settings,providers:[direct,input.providers[1]!],text:"Fix the failing tests "+"x".repeat(900)};
  const plan=advisorPlan(request);
  expect(plan?.model).toBe("kilo-auto/free");
  const data=compactAdvisorText(request.text,plan!.choices);
  expect(data.task.length).toBeLessThanOrEqual(300);
  expect(data.models.length).toBeLessThanOrEqual(5);
  expect(JSON.stringify(data)).not.toContain("instanceId");
  expect(advisorPlan({...request,text:"test api_key=test-value"})).toBeUndefined();
  expect(advisorPlan({...request,providers:[advisor,input.providers[1]!]})).toBeUndefined();
  expect(advisorPlan({...request,providers:[{...direct,models:[model("paid-model")]},input.providers[1]!]})).toBeUndefined();
});
