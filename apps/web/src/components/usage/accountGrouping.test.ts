import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {accountLabels,groupAccounts} from "./accountGrouping";

const provider = (driver:string,id="sample"):ServerProvider=>({
  instanceId:ProviderInstanceId.make(id),driver:ProviderDriverKind.make(driver),
  enabled:true,installed:true,version:null,status:"ready",auth:{status:"authenticated"},
  checkedAt:"2026-01-01T00:00:00.000Z",models:[],slashCommands:[],skills:[],
});

describe("multi-account grouping",()=>{
  it("uses the real plan from the quota source while keeping the main login type",()=>{
    const parent=provider("codex");
    const source={...provider("codex","quota-sample"),codexStatus:{account:{type:"chatgpt",planType:"plus"}}};
    expect(accountLabels(parent,{driver:parent.driver,accountTier:"subscription",config:{setupMode:"managed"}},source))
      .toEqual({subscription:"ChatGPT Plus",connection:"ChatGPT · Sharing"});
    expect(accountLabels({...parent,auth:{...parent.auth,type:"chatgpt",label:"ChatGPT Pro 100 Subscription"}}))
      .toEqual({subscription:"ChatGPT Pro 100",connection:"ChatGPT · Codex"});
    expect(accountLabels({...parent,displayName:"Plus",auth:{...parent.auth,label:"pro@example.test"}}).subscription).toBe("Тариф неизвестен");
  });
  it("does not mistake free API or separate web profiles for CLI accounts",()=>{
    const api=provider("acpRegistry");
    expect(accountLabels(api,{driver:api.driver,accountTier:"free",config:{directChat:{service:"kilo"}}})).toEqual({subscription:"Бесплатный",connection:"Прямой API"});
    expect(accountLabels(provider("acpRegistry","web-ai-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")).connection).toBe("Веб-чат");
    expect(accountLabels(api,{driver:api.driver,config:{directChat:{service:"loopback"}}}).connection).toBe("Локальный API");
  });
  it("searches all labels, preserves profiles in a group and puts unknown plans last",()=>{
    const rows=["first","second","other"];
    const describe=(search:string)=>({provider:"OpenAI",subscription:search==="other"?"Тариф неизвестен":"Plus",connection:"ChatGPT",search});
    expect(groupAccounts(rows,"subscription",describe)).toEqual([["Plus",["first","second"]],["Тариф неизвестен",["other"]]]);
    expect(groupAccounts(rows,"connection",describe,"Plus SECOND")).toEqual([["ChatGPT",["second"]]]);
  });
});
