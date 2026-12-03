import { boundedSum, inDistrict, need, permission, present, time } from "../core/values.js";
import type { Actor } from "../core/values.js";
import { getCampaign } from "../frame/directory.js";
import type { Decision } from "./decisions.js";
import type { BookStore } from "../store/book.js";

interface Counters {
  accepted:number;
  sentBack:number;
  collected:number;
  visits:number;
  returnCodes:Record<string,number>;
}
function count(decisions:Decision[],observations:Record<string,{outcome:string}>):Counters {
  const result:Counters={accepted:0,sentBack:0,collected:0,visits:0,returnCodes:{}};
  const reasons=new Map<string,number>();
  for(const entry of decisions) {
    const observed=present(observations[entry.submission],"审结现场登记");
    result.visits++;
    if(entry.result==="accept") {
      result.accepted++;
      if(observed.outcome==="collected") {
        result.collected++;
      }
    } else {
      result.sentBack++;
      reasons.set(observed.outcome,(reasons.get(observed.outcome)??0)+1);
    }
  }
  result.returnCodes=Object.fromEntries([...reasons].sort(([a],[b])=>a.localeCompare(b)));
  return result;
}
export function dailyReview(store:BookStore,actor:Actor,campaignId:string,district:string,fromValue:number,toValue:number) {
  permission(actor,"coordinator","reviewer");
  inDistrict(actor,district);
  const from=time(fromValue,"报告起点");
  const to=time(toValue,"报告终点");
  need(from<to,"REPORT_WINDOW","报告时间区间无效",400);
  const {sequence,state}=store.read();
  const campaign=getCampaign(state.directory,campaignId);
  present(campaign.districts[district],"报告区域");
  const selected=Object.values(state.review.decisions).filter(entry=>entry.campaign===campaign.id &&
    entry.district===district && from<=entry.stamp.when && entry.stamp.when<to);
  const byReview=new Map<string,Decision[]>();
  for(const item of selected) {
    const bucket=byReview.get(item.stamp.who)??[];
    bucket.push(item);
    byReview.set(item.stamp.who,bucket);
  }
  const items=[...byReview].sort(([a],[b])=>a.localeCompare(b)).map(([reviewer,items])=>({
    reviewer,...count(items,state.records.entries),
  }));
  const earliest=selected.reduce<number|null>((found,item)=>
    found===null ? item.stamp.when : Math.min(found,item.stamp.when),null);
  return {sequence,campaign:campaign.id,district,from,to,earliest,items,
    reviews:boundedSum(items.map(item=>item.visits)),...count(selected,state.records.entries)};
}
