import { digest } from "../core/values.js";
import type { Actor } from "../core/values.js";
import type { Form, Requirement } from "../forms/schema.js";

export const origin=Date.UTC(2027,0,1,1);
export const hour=3_600_000;
export const end=origin+2*hour;
export const north="north";
export const south="south";
export const campaign="pilot";
export const actors={
  desk:{id:"desk1",role:"coordinator",districts:[north,south]},
  northDesk:{id:"desk-n",role:"coordinator",districts:[north]},
  southDesk:{id:"desk-s",role:"coordinator",districts:[south]},
  northField:{id:"runner1",role:"enumerator",districts:[north]},
  southField:{id:"runner2",role:"enumerator",districts:[south]},
  reviewer:{id:"checker",role:"reviewer",districts:[north,south]},
  publisher:{id:"archive",role:"publisher",districts:[north,south]},
} satisfies Record<string,Actor>;

const area:Requirement={metric:"areaSqm",label:"经营面积平方米",min:1,max:120_000,required:true};
const workers:Requirement={metric:"workers",label:"经营从业人数",min:0,max:1_000_000,required:true};
const heads:Requirement={metric:"headCount",label:"常年畜禽存栏",min:0,max:10_000,required:false};
export const byKind:Form["byKind"]={
  household:[area,heads],
  enterprise:[area,workers,heads],
  committee:[area,workers],
  township:[area,workers],
};
export const demoCampaign={
  id:campaign,label:"合成农业经营登记",opens:origin,closes:end,
  districts:[{id:north,label:"北区示例"},{id:south,label:"南区示例"}],
};
export const northTargets=[
  {id:"house",district:north,kind:"household",sector:"crop",locator:"北区虚拟路点一"},
  {id:"unit",district:north,kind:"enterprise",sector:"livestock",locator:"北区虚拟路点二"},
];
export const southTargets=[
  {id:"village",district:south,kind:"committee",sector:"support",locator:"南区虚拟路点一"},
];
export const firstForm={id:"v1",effectiveAt:origin,byKind};
export const northShift={id:"shift-n",district:north,worker:actors.northField.id,start:origin,end,capacity:2};
export const southShift={id:"shift-s",district:south,worker:actors.southField.id,start:origin,end,capacity:1};

export function collected(id:string,target:string,observed:number,answers:Record<string,number>,replaces?:string) {
  return {id,target,observed,outcome:"collected",answers,
    evidence:[digest("合成现场凭证 "+id)],replaces};
}
export function exceptional(id:string,target:string,observed:number,outcome:"absent"|"refused"|"outside-scope",reason:string) {
  return {id,target,observed,outcome,reason,evidence:[digest("合成访问结果 "+id)]};
}
