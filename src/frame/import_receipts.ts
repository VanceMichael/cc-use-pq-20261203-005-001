import { code, digest, inDistrict, need, object, permission, present, sha, string, unique } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import { importTargets } from "./directory.js";
import type { Campaign,Target } from "./directory.js";

export interface Intake {
  id:string;
  campaign:string;
  district:string;
  label:string;
  count:number;
  targets:string[];
  fromHash:string;
  rowHash:string;
  stamp:Mark;
}
export type Intakes=Record<string,Intake>;

export function intake(book:Intakes,campaign:Campaign,raw:unknown,actor:Actor,stamp:Mark):Intake {
  permission(actor,"coordinator");
  const data=object(raw,"名录导入");
  const id=code(data.id,"导入凭单");
  const district=code(data.district,"区域");
  inDistrict(actor,district);
  need(!book[id],"INTAKE_EXISTS","导入凭单已经使用");
  const fromHash=sha(data.fromHash,"源文件摘要");
  need(!Object.values(book).some(item=>item.campaign===campaign.id &&
    item.district===district && item.fromHash===fromHash),"INTAKE_REPEAT","同批同区的来源文件已处理");
  need(Array.isArray(data.rows) && data.rows.every(row=>object(row,"名录条目").district===district),
    "INTAKE_SCOPE","导入明细须属于对应区域",400);
  const label=string(data.label,"来源备注");
  const rows=importTargets(campaign,data.rows);
  const sorted=[...rows].sort((a,b)=>a.id.localeCompare(b.id));
  const record={id,campaign:campaign.id,district,label,count:rows.length,targets:sorted.map(row=>row.id),
    fromHash,rowHash:digest(sorted),stamp};
  book[id]=record;
  return record;
}
export function intakeList(book:Intakes,campaign:Campaign,district:string,actor:Actor) {
  permission(actor,"coordinator","reviewer");
  inDistrict(actor,district);
  present(campaign.districts[district],"调查区");
  return Object.values(book).filter(x=>x.campaign===campaign.id && x.district===district)
    .sort((a,b)=>a.stamp.when-b.stamp.when || a.id.localeCompare(b.id));
}

export function traceTarget(book:Intakes,campaign:Campaign,target:Target):Intake | undefined {
  const matching=Object.values(book).filter(row=>row.campaign===campaign.id &&
    row.district===target.district && row.targets.includes(target.id));
  need(matching.length<=1,"INTAKE_AMBIGUOUS","对象对应了多张导入凭据",500);
  return matching[0];
}

export function checkIntakeRows(campaign:Campaign,book:Intakes):{id:string;problem:string}[] {
  const issues:{id:string;problem:string}[]=[];
  for(const record of Object.values(book).filter(x=>x.campaign===campaign.id)) {
    try {
      unique(record.targets,"导入来源对象");
      const rows=record.targets.map(id=>present(campaign.targets[id],"导入对象"));
      if (record.count!==rows.length || rows.some(x=>x.district!==record.district)) {
        issues.push({id:record.id,problem:"INTAKE_COUNT"});
      }
      if (record.rowHash!==digest(rows)) {
        issues.push({id:record.id,problem:"INTAKE_HASH"});
      }
    } catch {
      issues.push({id:record.id,problem:"INTAKE_TARGETS"});
    }
  }
  return issues;
}
