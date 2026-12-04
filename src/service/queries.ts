import { code, enumeration, inDistrict, need, number, permission, present, time } from "../core/values.js";
import type { Actor } from "../core/values.js";
import { districtTargets, getCampaign, kinds, targetAt } from "../frame/directory.js";
import { currentOwnership, currentDistrictTargets, handoversForDistrict } from "../frame/handover.js";
import type { Handover } from "../frame/handover.js";
import { liveAssignment, shiftLoad } from "../field/roster.js";
import { returnAt, targetReturns } from "../field/returns.js";
import { decisionFor } from "../review/decisions.js";
import { latestSelectionFor } from "../review/selection.js";
import { effectiveForm, previewForm } from "../forms/schema.js";
import { closureFor, compareRelease, coverageFor, releaseAt } from "../release/publication.js";
import type { Book, BookStore } from "../store/book.js";

function handoverSummary(h: Handover) {
  return {
    id: h.id, status: h.status, fromDistrict: h.fromDistrict, toDistrict: h.toDistrict,
    reason: h.reason, openedAt: h.opened.at, openedBy: h.opened.who,
    confirmedAt: h.confirmed?.at, confirmedBy: h.confirmed?.who,
    settledAt: h.settled?.at, settledBy: h.settled?.who,
  };
}

export function districtStatus(store:BookStore, actor:Actor, campaignId:string, district:string) {
  permission(actor,"reviewer","coordinator","publisher");
  inDistrict(actor,district);
  const {state,sequence,now}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  const frozenTargets=districtTargets(campaign,district);
  const currentTargets=currentDistrictTargets(state.handovers,campaign,district);
  const cover=coverageFor(campaign,district,state.records,state.review,state.handovers,state.selections);
  const describe=(targetId:string) => {
    const target=present(campaign.targets[targetId],"调查对象");
    const ownership=currentOwnership(state.handovers,campaign,target.id);
    const handover=Object.values(state.handovers.items)
      .filter(h=>h.campaign===campaign.id && h.target===target.id)
      .sort((a,b)=>b.opened.at-a.opened.at || b.id.localeCompare(a.id))[0];
    const task=Object.values(state.roster.assignments).find(item=>
      item.campaign===campaign.id && item.target===target.id && item.district===district &&
      !item.withdrawn && !item.transferred) ?? liveAssignment(state.roster,campaign.id,target.id);
    const records=targetReturns(state.records,campaign.id,target.id);
    const recent=records.at(-1);
    const closed=cover.rows.find(row=>row.target===target.id);
    let status=closed ? "accepted" : recent?.status==="pending" ? "review"
      : recent?.status==="returned" ? "revisit" : task ? "assigned" : "unassigned";
    // 对原始归属区而言，已交接成立的对象不再是本区待办，只保留追溯状态。
    if (ownership.district!==district && target.district===district && handover?.status==="handed") {
      status="transferred" as typeof status;
    }
    const selection=latestSelectionFor(state.selections,campaign.id,target.id);
    return {id:target.id,kind:target.kind,sector:target.sector,locator:target.locator,status,shift:task?.shift,
      review:recent?.status==="returned" ? decisionFor(state.review,recent)?.finding.reason : undefined,
      originalDistrict:target.district,effectiveDistrict:ownership.district,
      handover:handover ? handoverSummary(handover) : undefined,
      selectedSubmission:selection?.submission};
  };
  // 本区原始名录对象（含已转出，供追溯）加上新接管的对象。
  const rows=[...frozenTargets.map(t=>describe(t.id)),
    ...currentTargets.filter(t=>t.district!==district).map(t=>describe(t.id))];
  const handovers=handoversForDistrict(state.handovers,campaign.id,district).map(h=>({
    ...handoverSummary(h), target:h.target,
    targetKind:campaign.targets[h.target]?.kind, targetLocator:campaign.targets[h.target]?.locator,
  }));
  const frozen=closureFor(state.publications,campaign.id,district);
  return {sequence,viewedAt:now,frame:campaign.sealed?.digest,covered:cover.rows.length,
    total:currentTargets.length,originalTotal:frozenTargets.length,missing:cover.missing,seal:frozen?.hash,
    items:rows,handovers};
}
export function taskQueue(store:BookStore,actor:Actor,campaignId:string) {
  permission(actor,"enumerator");
  const {state,sequence,now}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  const relevant=Object.values(state.roster.shifts).filter(x=>
    x.campaign===campaign.id && x.worker===actor.id && actor.districts.includes(x.district));
  const shifts=relevant.sort((a,b)=>a.start-b.start).map(shift=>{
    const tasks=shiftLoad(state.roster,shift.id).map(task=>{
      const target=targetAt(campaign,task.target);
      const prior=targetReturns(state.records,campaign.id,target.id).at(-1);
      return {id:task.id,target:target.id,kind:target.kind,locator:target.locator,
        completed:Boolean(task.completed),status:prior?.status,replaces:prior?.status==="returned" ? prior.id : undefined};
    });
    return {...shift,tasks};
  });
  return {sequence,now,shifts};
}
export function formView(store:BookStore,actor:Actor,campaignId:string,kindValue:unknown,atValue:unknown) {
  permission(actor,"coordinator","reviewer","enumerator");
  const {state,sequence}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  need(Object.keys(campaign.districts).some(x=>actor.districts.includes(x)),"DISTRICT","无该批次的调查权限",403);
  const kind=enumeration(kindValue,kinds,"对象类型");
  const form=effectiveForm(state.forms,campaign,time(atValue,"查询时刻"));
  return {sequence,...previewForm(form,kind)};
}
export function reviewQueue(store:BookStore,actor:Actor,campaignId:string,district:string,limit:number) {
  permission(actor,"reviewer");
  inDistrict(actor,district);
  const {state,sequence}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  present(campaign.districts[district],"调查区");
  number(limit,"查询数量",1,200);
  const list=Object.values(state.records.entries).filter(entry=>
    entry.campaign===campaign.id && entry.district===district && entry.status==="pending" && entry.agent!==actor.id)
    .sort((a,b)=>a.received.when-b.received.when || a.id.localeCompare(b.id));
  return {sequence,count:list.length,items:list.slice(0,limit)};
}
export function targetHistory(store:BookStore,actor:Actor,campaignId:string,targetId:string) {
  const {state,sequence}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  const target=targetAt(campaign,targetId);
  const ownership=currentOwnership(state.handovers,campaign,target.id);
  const chain=Object.values(state.handovers.items)
    .filter(h=>h.campaign===campaign.id && h.target===target.id)
    .sort((a,b)=>a.opened.at-b.opened.at || a.id.localeCompare(b.id));
  const partyDistricts=new Set([target.district,ownership.district,...chain.flatMap(h=>[h.fromDistrict,h.toDistrict])]);
  need(actor.districts.some(d=>partyDistricts.has(d)),"DISTRICT","当前人员无权查看该对象",403);
  const items=targetReturns(state.records,campaign.id,target.id);
  const selection=latestSelectionFor(state.selections,campaign.id,target.id);
  const handoverView=chain.map(handoverSummary);
  if (actor.role==="enumerator") {
    const owns=items.some(item=>item.agent===actor.id) || liveAssignment(state.roster,campaign.id,target.id)?.worker===actor.id;
    need(owns,"RETURN_SCOPE","不能查看其他登记员的记录",403);
    return {sequence,target,ownership,handovers:handoverView,selection,
      items:items.filter(x=>x.agent===actor.id)
      .map(entry=>({entry,decision:decisionFor(state.review,entry)}))};
  }
  permission(actor,"reviewer","coordinator");
  return {sequence,target,ownership,handovers:handoverView,selection,
    items:items.map(entry=>({entry,decision:decisionFor(state.review,entry)}))};
}

/** 两区按各自区域查询涉及本区的交接单、全部候选来源与当前选定。 */
function decorateHandover(
  h: Handover, state: Book, campaign: ReturnType<typeof getCampaign>,
) {
  const target = campaign.targets[h.target];
  const candidates = targetReturns(state.records, campaign.id, h.target).map(entry => ({
    id: entry.id, district: entry.district, handover: entry.handover, assignment: entry.assignment,
    packet: entry.packet, agent: entry.agent, observed: entry.observed, received: entry.received,
    outcome: entry.outcome, status: entry.status, hash: entry.hash, answers: entry.answers, reason: entry.reason,
    decision:(()=>{const decision=decisionFor(state.review,entry);
      return decision ? {id:decision.id,result:decision.result,stamp:decision.stamp,by:decision.stamp.who} : undefined;})(),
  }));
  const selection = latestSelectionFor(state.selections, campaign.id, h.target);
  return {
    ...handoverSummary(h),
    target: target ? {id:target.id,kind:target.kind,sector:target.sector,locator:target.locator} : {id:h.target},
    ownership: currentOwnership(state.handovers, campaign, h.target),
    candidates,
    selection: selection ? {id:selection.id,submission:selection.submission,submissionHash:selection.submissionHash,
      reason:selection.reason,by:selection.by,digest:selection.digest} : undefined,
  };
}

export function handoverList(store:BookStore,actor:Actor,campaignId:string,districtInput:string) {
  permission(actor,"coordinator","reviewer");
  const district=code(districtInput,"调查区");
  inDistrict(actor,district);
  const {state,sequence,now}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  present(campaign.districts[district],"调查区");
  const items=handoversForDistrict(state.handovers,campaign.id,district)
    .map(h=>decorateHandover(h,state,campaign));
  return {sequence,now,district,items};
}

/**
 * `/handovers/{key}`：key 为区域时返回该区相关交接列表；
 * key 为交接单号时返回单张交接的来源与选定详情。
 */
export function handoverQuery(store:BookStore,actor:Actor,campaignId:string,keyInput:string) {
  const key=code(keyInput,"交接单或调查区");
  const {state,sequence,now}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  const single=state.handovers.items[key];
  if (single && single.campaign===campaign.id) {
    permission(actor,"coordinator","reviewer","publisher");
    const parties=[single.fromDistrict,single.toDistrict];
    need(actor.districts.some(d=>parties.includes(d)),"DISTRICT","当前人员无权查看该交接单",403);
    return {sequence,now,mode:"detail" as const,item:decorateHandover(single,state,campaign)};
  }
  const list=handoverList(store,actor,campaignId,keyInput);
  return {mode:"list" as const,...list};
}
export function returnDetail(store:BookStore,actor:Actor,campaignId:string,id:string) {
  const {state,sequence}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  const entry=returnAt(state.records,campaign,id);
  inDistrict(actor,entry.district);
  permission(actor,"reviewer","coordinator","enumerator");
  if (actor.role==="enumerator") {
    need(actor.id===entry.agent,"RETURN_SCOPE","只能查看自己的回执",403);
  }
  return {sequence,entry,decision:decisionFor(state.review,entry)};
}
export function releaseView(store:BookStore,actor:Actor,campaignId:string,id:string,verify:boolean) {
  const {state,sequence}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  const result=releaseAt(state.publications,campaign,id,actor);
  return {sequence,result:verify ? compareRelease(state.publications,result) : result};
}
export function eventView(store:BookStore,actor:Actor,campaignId:string,district:string,after:number,limit:number) {
  permission(actor,"reviewer","coordinator","publisher");
  const {state,sequence}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  if (district) {
    present(campaign.districts[code(district)],"调查区");
    inDistrict(actor,district);
  } else {
    for (const id of Object.keys(campaign.districts)) {
      inDistrict(actor,id);
    }
  }
  const events=store.history(campaign.id,district,after,limit);
  return {sequence,items:events,next:events.at(-1)?.sequence ?? after};
}
