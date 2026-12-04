import { boundedSum, code, inDistrict, need, permission, present, time } from "../core/values.js";
import type { Actor } from "../core/values.js";
import { districtTargets, getCampaign } from "../frame/directory.js";
import type { Campaign,Target } from "../frame/directory.js";
import { currentOwnership, currentDistrictTargets, handoversForDistrict } from "../frame/handover.js";
import type { Assignment,Shift } from "../field/roster.js";
import type { FieldReturn } from "../field/returns.js";
import { decisionFor } from "../review/decisions.js";
import { closureFor } from "../release/publication.js";
import { incidentFingerprint } from "../field/incidents.js";
import type { Book,BookStore } from "../store/book.js";

type QueueState="unassigned"|"scheduled"|"in-shift"|"expired"|"pending"|"revisit"|"covered"|"transferred";
interface Item {
  id:string;
  kind:Target["kind"];
  sector:Target["sector"];
  state:QueueState;
  shift?:string;
  deadline?:number;
  issue?:string;
  effectiveDistrict?:string;
  originalDistrict?:string;
  handover?:{id:string;status:string;toDistrict:string;confirmedAt?:number};
}
function inForce(task:Assignment,asOf:number):boolean {
  return task.assigned.when<=asOf && (!task.withdrawn || task.withdrawn.mark.when>asOf);
}
function statusAt(snapshot:Book,row:FieldReturn,at:number) {
  const decision=decisionFor(snapshot.review,row);
  if (decision && decision.stamp.when<=at) {
    return decision.result==="accept" ? "covered" : "revisit";
  }
  // A withdrawal does not store a timestamp on the return itself. This view
  // only reports the current head, where its presence is already known.
  return row.status==="withdrawn" ? undefined : "pending";
}
function indexBy<T>(rows:T[],key:(row:T)=>string):Map<string,T[]> {
  const result=new Map<string,T[]>();
  for(const row of rows){
    const k=key(row);
    const group=result.get(k)??[];
    group.push(row);
    result.set(k,group);
  }
  return result;
}
function stateFor(
  snapshot:Book,target:Target,assignment:Assignment|undefined,shift:Shift|undefined,
  returns:FieldReturn[],at:number,
):Item {
  const base={id:target.id,kind:target.kind,sector:target.sector};
  const current=returns.filter(row=>row.received.when<=at).sort((a,b)=>
    b.received.when-a.received.when || b.id.localeCompare(a.id));
  const settled=current.find(row=>statusAt(snapshot,row,at)==="covered");
  if(settled) {
    return {...base,state:"covered",shift:assignment?.shift};
  }
  const latest=current.find(row=>row.status!=="withdrawn");
  if(latest && statusAt(snapshot,latest,at)==="pending") {
    return {...base,state:"pending",shift:assignment?.shift,issue:latest.id};
  }
  if(!assignment || !shift) {
    return {...base,state:"unassigned"};
  }
  if(shift.end<=at) {
    return {...base,state:"expired",shift:shift.id,deadline:shift.end};
  }
  if(latest && latest.assignment===assignment.id && statusAt(snapshot,latest,at)==="revisit") {
    return {...base,state:"revisit",shift:shift.id,deadline:shift.end,issue:latest.id};
  }
  const state=at>=shift.start ? "in-shift" : "scheduled";
  return {...base,state,shift:shift.id,deadline:shift.end};
}
const queueOrder:Record<QueueState,number>={
  expired:0,revisit:1,unassigned:2,pending:3,"in-shift":4,scheduled:5,covered:6,transferred:7,
};
function handoverTag(state:Book, campaign:Campaign, targetId:string, district:string): Item["handover"] {
  const h=Object.values(state.handovers.items)
    .filter(item=>item.campaign===campaign.id && item.target===targetId)
    .sort((a,b)=>b.opened.at-a.opened.at || b.id.localeCompare(a.id))[0];
  if (!h) {
    return undefined;
  }
  return {id:h.id,status:h.status,toDistrict:h.toDistrict,confirmedAt:h.confirmed?.at};
}
export function monitoring(store:BookStore,campaignId:string,districtInput:string,actor:Actor) {
  permission(actor,"coordinator","reviewer");
  const district=code(districtInput);
  inDistrict(actor,district);
  const {state,sequence,now}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  const frozenTargets=districtTargets(campaign,district);
  const incomingTargets=currentDistrictTargets(state.handovers,campaign,district)
    .filter(target=>target.district!==district);
  const assignments=Object.values(state.roster.assignments).filter(item=>
    item.campaign===campaign.id && item.district===district && inForce(item,now) && !item.transferred);
  const relevant=Object.values(state.records.entries).filter(item=>
    item.campaign===campaign.id && item.district===district);
  const byTarget=indexBy(relevant,row=>row.target);
  const byAssignment=new Map(assignments.map(item=>[item.target,item]));
  const describe=(target:Target):Item=>{
    const ownership=currentOwnership(state.handovers,campaign,target.id);
    const tag=handoverTag(state,campaign,target.id,district);
    const base={id:target.id,kind:target.kind,sector:target.sector,
      effectiveDistrict:ownership.district,originalDistrict:target.district,handover:tag};
    // 原始区视角：交接已成立的对象转出本区待办，仅保留可追溯状态。
    if (target.district===district && ownership.district!==district && tag?.status==="handed") {
      return {...base,state:"transferred"};
    }
    const assignment=byAssignment.get(target.id);
    return { ...base, ...stateFor(state,target,assignment,assignment ? state.roster.shifts[assignment.shift] : undefined,
      byTarget.get(target.id)??[],now) };
  };
  const items=[...frozenTargets.map(describe),...incomingTargets.map(describe)]
    .sort((a,b)=>queueOrder[a.state]-queueOrder[b.state] ||
      (a.deadline??Number.MAX_SAFE_INTEGER)-(b.deadline??Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
  const grouped=indexBy(items,row=>row.state);
  const counts=Object.fromEntries(Object.keys(queueOrder).map(key=>[key,grouped.get(key)?.length??0]));
  const pending=Object.values(state.incidents.items).filter(issue=>
    issue.campaign===campaign.id && issue.district===district && issue.status!=="resolved")
    .map(issue=>({id:issue.id,target:issue.target,kind:issue.kind,hash:incidentFingerprint(issue)}));
  const handovers=handoversForDistrict(state.handovers,campaign.id,district).map(h=>({
    id:h.id,target:h.target,status:h.status,fromDistrict:h.fromDistrict,toDistrict:h.toDistrict,
    openedAt:h.opened.at,confirmedAt:h.confirmed?.at,reason:h.reason,
  }));
  return {sequence,now,counts,items,pending,handovers,district,sealed:closureFor(state.publications,campaign.id,district)?.hash};
}

export function attendance(store:BookStore,campaignId:string,district:string,actor:Actor,fromValue:number,toValue:number) {
  permission(actor,"coordinator");
  inDistrict(actor,district);
  const from=time(fromValue,"报告开始");
  const to=time(toValue,"报告结束");
  need(from<to,"WINDOW","报告开始须早于结束",400);
  const {state,sequence}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  present(campaign.districts[district],"调查区");
  const roster=Object.values(state.roster.shifts).filter(shift=>
    shift.campaign===campaign.id && shift.district===district && shift.start<to && shift.end>from);
  const scoped=Object.values(state.roster.assignments).filter(x=>x.campaign===campaign.id && x.district===district);
  const byShift=indexBy(scoped,x=>x.shift);
  const rows=roster.map(shift=>{
    const assignments=byShift.get(shift.id)??[];
    const completed=assignments.filter(x=>x.completed && x.completed.when>=from && x.completed.when<to);
    const withdrawals=assignments.filter(x=>x.withdrawn && x.withdrawn.mark.when>=from && x.withdrawn.mark.when<to);
    return {id:shift.id,worker:shift.worker,start:Math.max(from,shift.start),end:Math.min(to,shift.end),
      capacity:shift.capacity,completed:completed.length,withdrawals:withdrawals.length,retained:assignments.filter(x=>!x.withdrawn).length};
  }).sort((a,b)=>a.start-b.start || a.id.localeCompare(b.id));
  return {sequence,from,to,rows,completed:boundedSum(rows.map(row=>row.completed)),
    withdrawals:boundedSum(rows.map(row=>row.withdrawals))};
}

export function incidentClosureEvidence(state:Book,campaign:Campaign,district:string){
  const selected=Object.values(state.incidents.items).filter(issue=>issue.campaign===campaign.id &&
    issue.district===district && issue.status==="resolved");
  return selected.sort((a,b)=>a.id.localeCompare(b.id)).map(issue=>({
    id:issue.id,target:issue.target,sig:incidentFingerprint(issue),stamp:issue.resolution?.note.stamp,
  }));
}
