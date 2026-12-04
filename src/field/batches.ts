import { CensusError, code, digest, inDistrict, list, mark, need, object, permission, unique } from "../core/values.js";
import type { Actor } from "../core/values.js";
import { getCampaign, targetAt } from "../frame/directory.js";
import { assign, shiftAt } from "./roster.js";
import { ensureWritable } from "../release/publication.js";
import type { ActionResult,Book,BookStore } from "../store/book.js";

interface Item {
  id:string;
  target:string;
  shift:string;
}
interface Proposed {
  index:number;
  target:string;
  shift:string;
  available:boolean;
  code?:string;
  message?:string;
}
function rows(input:unknown) {
  const items=list(input,"批量派工申请",value=>{
    const row=object(value,"派工申请");
    return {id:code(row.id),target:code(row.target),shift:code(row.shift)} satisfies Item;
  },1,300);
  unique(items.map(row=>row.id),"派工号码");
  unique(items.map(row=>row.target),"对象");
  return items;
}
function calculate(state:Book,actor:Actor,data:Record<string,unknown>,at:number) {
  permission(actor,"coordinator");
  const campaign=getCampaign(state.directory,data.campaign);
  const district=code(data.district,"调查区");
  inDistrict(actor,district);
  ensureWritable(state.publications,campaign,district);
  const items=rows(data.rows);
  const isolated=structuredClone(state.roster);
  const report=items.map((item,index):Proposed=>{
    const target=targetAt(campaign,item.target);
    need(target.district===district,"BATCH_SCOPE","批量派工仅能包含对应区域的数据",400);
    const shift=shiftAt(isolated,item.shift,campaign);
    need(shift.district===district,"BATCH_SCOPE","所选班次不属于当前区域",400);
    try {
      assign(isolated,campaign,state.handovers,item,actor,mark(actor,at));
      return {index,target:item.target,shift:item.shift,available:true};
    } catch (error) {
      if (!(error instanceof CensusError)) {
        throw error;
      }
      return {index,target:item.target,shift:item.shift,available:false,code:error.code,message:error.message};
    }
  });
  const hash=digest({campaign:campaign.id,district,items,report});
  return {campaign,district,items,report,hash};
}
export function previewBatch(store:BookStore,actor:Actor,raw:unknown) {
  const data=object(raw,"批量派工");
  const {state,now,sequence}=store.read();
  const {campaign,district,report,hash}=calculate(state,actor,data,now);
  return {sequence,campaign:campaign.id,district,report,hash,canApply:report.every(item=>item.available)};
}
export function applyBatch(state:Book,actor:Actor,data:Record<string,unknown>,at:number):ActionResult {
  const {campaign,district,items,report,hash}=calculate(state,actor,data,at);
  need(hash===data.hash,"BATCH_CHANGED","批量派工报价单已过时，请重新预览");
  const conflict=report.find(item=>!item.available);
  need(!conflict,"BATCH_UNAVAILABLE",conflict?.message??"批量派工不成立");
  const id=code(data.id,"派工批号");
  need(!state.roster.batches[id],"BATCH_EXISTS","派工批号已使用");
  const assignments=items.map(item=>assign(state.roster,campaign,state.handovers,item,actor,mark(actor,at)).id);
  state.roster.batches[id]={id,campaign:campaign.id,district,hash,assignments,stamp:mark(actor,at)};
  return {value:state.roster.batches[id],event:{campaign:campaign.id,district,subject:id}};
}
export function batchHistory(store:BookStore,actor:Actor,campaignId:string,district:string){
  permission(actor,"coordinator","reviewer");
  inDistrict(actor,district);
  const {state,sequence}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  const batches=Object.values(state.roster.batches).filter(row=>row.campaign===campaign.id && row.district===district)
    .sort((a,b)=>a.stamp.when-b.stamp.when || a.id.localeCompare(b.id));
  const items=batches.map(batch=>{
    const assignments=batch.assignments.map(id=>state.roster.assignments[id]).filter(x=>x!==undefined);
    return {...batch,withdrawn:assignments.filter(x=>x.withdrawn).map(x=>x.id),
      completed:assignments.filter(x=>x.completed).map(x=>x.id)};
  });
  return {sequence,items};
}
