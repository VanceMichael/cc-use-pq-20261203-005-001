import { boundedSum, code, digest, inDistrict, need, object, permission, present, string } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import { currentDistrictTargets, handedHandoverFor } from "../frame/handover.js";
import type { Handovers } from "../frame/handover.js";
import { frameReady, kinds, sectors } from "../frame/directory.js";
import type { Campaign, Kind, Sector, Target } from "../frame/directory.js";
import { targetReturns } from "../field/returns.js";
import type { Outcome, Returns, FieldReturn } from "../field/returns.js";
import { approved } from "../review/decisions.js";
import type { Review } from "../review/decisions.js";
import { latestSelectionFor } from "../review/selection.js";
import type { Selections } from "../review/selection.js";
import type { Answers } from "../forms/schema.js";

export interface Coverage {
  target: string;
  kind: Kind;
  sector: Sector;
  outcome: Outcome;
  submission: string;
  decision: string;
  returnHash: string;
  reviewHash: string;
  schema: string;
  answers: Answers;
  /** 生效回执的实际授权区域；跨区沿用时与封存区不同。 */
  sourceDistrict?: string;
  /** 对应的归属更正交接。 */
  handover?: string;
  /** 审核员选定记录（存在跨区候选时）。 */
  selection?: string;
}
export interface GroupTotal {
  count: number;
  collected: number;
  absent: number;
  refused: number;
  outsideScope: number;
  sums: Answers;
  observed: Answers;
}
export interface Closure {
  id: string;
  campaign: string;
  district: string;
  frame: string;
  stamp: Mark;
  coverage: Coverage[];
  incidents: {id:string;target:string;sig:string;stamp?:Mark}[];
  totals: GroupTotal;
  hash: string;
}
export interface Release {
  id: string;
  campaign: string;
  label: string;
  frame: string;
  stamp: Mark;
  districts: { district: string; closure: string; digest: string; totals: GroupTotal }[];
  totals: GroupTotal;
  byKind: Record<Kind, GroupTotal>;
  bySector: Record<Sector, GroupTotal>;
  hash: string;
}
export interface Publications {
  closures: Record<string, Closure>;
  releases: Record<string, Release>;
}

function coverageFrom(
  target: Target, result: FieldReturn, review: Review,
  extra: { handover?: string; selection?: string },
): Coverage {
  const decision = approved(review, result);
  return {
    target: target.id, kind: target.kind, sector: target.sector, outcome: result.outcome,
    submission: result.id, decision: decision.id, returnHash: result.hash, reviewHash: decision.hash,
    schema: result.schema, answers: { ...result.answers },
    sourceDistrict: result.district, handover: extra.handover ?? result.handover, selection: extra.selection,
  };
}

/**
 * 解析对象在当前归属区封存中的唯一生效回执：
 * 1. 审核员已选定来源时以选定记录为准（可选中跨区旧访，即接管区确认沿用）；
 * 2. 交接成立但尚未选定时，只自动采纳接管区本阶段的接受回执，
 *    原区切换前的旧访必须经选定才能沿用；
 * 3. 无交接时维持“至多一条接受回执”的原不变量。
 */
function resolveCoverage(
  target: Target, campaign: Campaign, records: Returns, reviews: Review,
  handovers: Handovers, selections: Selections,
): Coverage | undefined {
  const handover = handedHandoverFor(handovers, campaign.id, target.id);
  const selection = latestSelectionFor(selections, campaign.id, target.id);
  if (selection) {
    const result = present(records.entries[selection.submission], "选定的现场回执");
    need(result.campaign === campaign.id && result.target === target.id,
      "SELECTION_SCOPE", "选定回执与封存对象不符");
    need(result.hash === selection.submissionHash && result.status === "accepted",
      "SELECTION_LINK", "选定来源的摘要或状态已失效");
    return coverageFrom(target, result, reviews, { handover: selection.handover, selection: selection.id });
  }
  if (handover) {
    const current = targetReturns(records, campaign.id, target.id)
      .filter(item => item.status === "accepted" && item.district === handover.toDistrict);
    need(current.length <= 1, "COVERAGE_CONFLICT",
      "接管区存在多条有效登记，请审核员选定唯一生效来源：" + target.id);
    const [result] = current;
    return result ? coverageFrom(target, result, reviews, { handover: handover.id }) : undefined;
  }
  const results = targetReturns(records, campaign.id, target.id).filter(item => item.status === "accepted");
  need(results.length <= 1, "COVERAGE_CONFLICT", "对象存在多条有效登记：" + target.id);
  const [result] = results;
  return result ? coverageFrom(target, result, reviews, {}) : undefined;
}
export function coverageFor(
  campaign: Campaign, district: string, records: Returns, reviews: Review,
  handovers: Handovers = { items: {} }, selections: Selections = { items: {} },
) {
  const rows: Coverage[] = [];
  const missing: string[] = [];
  for (const target of currentDistrictTargets(handovers, campaign, district)) {
    const result = resolveCoverage(target, campaign, records, reviews, handovers, selections);
    if (result) {
      rows.push(result);
    } else {
      missing.push(target.id);
    }
  }
  return { rows, missing };
}
export function totals(rows: Coverage[]): GroupTotal {
  const sums: Answers = {};
  const observed: Answers = {};
  for (const row of rows) {
    for (const metric of ["areaSqm","headCount","workers"] as const) {
      const value = row.answers[metric];
      if (value !== undefined) {
        sums[metric] = boundedSum([sums[metric] ?? 0,value]);
        observed[metric] = (observed[metric] ?? 0) + 1;
      }
    }
  }
  return {
    count:rows.length,
    collected:rows.filter(row=>row.outcome==="collected").length,
    absent:rows.filter(row=>row.outcome==="absent").length,
    refused:rows.filter(row=>row.outcome==="refused").length,
    outsideScope:rows.filter(row=>row.outcome==="outside-scope").length,
    sums,observed,
  };
}
export function closureFor(publications: Publications,campaign: string,district: string): Closure | undefined {
  return Object.values(publications.closures).find(x=>x.campaign===campaign && x.district===district);
}
export function ensureWritable(publications: Publications,campaign: Campaign,district: string): void {
  need(!closureFor(publications,campaign.id,district),"DISTRICT_CLOSED","该区域已封存");
}
export function closeDistrict(
  publications: Publications,campaign: Campaign,records: Returns,reviews: Review,
  raw:unknown,actor:Actor,stamp:Mark,incidents:Closure["incidents"],
  handovers: Handovers = { items: {} }, selections: Selections = { items: {} },
): Closure {
  permission(actor,"coordinator");
  const input=object(raw,"分区封存");
  const id=code(input.id,"封存凭据编号");
  const district=code(input.district,"区域");
  inDistrict(actor,district);
  ensureWritable(publications,campaign,district);
  need(!publications.closures[id],"CLOSURE_EXISTS","封存编号已使用");
  need(stamp.when>=campaign.closes,"CLOSE_EARLY","须等现场登记期结束后封存");
  const frame=frameReady(campaign);
  const current=coverageFor(campaign,district,records,reviews,handovers,selections);
  need(!current.missing.length,"COVERAGE_OPEN","仍有未核准对象："+current.missing.slice(0,12).join("、"));
  const terms={id,campaign:campaign.id,district,frame,stamp,
    coverage:current.rows,incidents,totals:totals(current.rows)};
  const closure={...terms,hash:digest(terms)};
  publications.closures[id]=closure;
  return closure;
}

function closures(publications: Publications, handovers: Handovers, campaign: Campaign, actor:Actor): Closure[] {
  const frame=frameReady(campaign);
  return Object.keys(campaign.districts).sort().map(district=>{
    inDistrict(actor,district);
    const item=present(closureFor(publications,campaign.id,district),"区域封存："+district);
    const {hash,...terms}=item;
    need(frame===item.frame && digest(terms)===hash,"CLOSURE_HASH","封存凭据与当前名录不匹配");
    const targetIds=currentDistrictTargets(handovers,campaign,district).map(item=>item.id);
    need(targetIds.join(",")===item.coverage.map(row=>row.target).join(","),
      "CLOSURE_SCOPE","区域封存对象与当前归属名录不匹配");
    return item;
  });
}
export function publish(
  publications:Publications,handovers:Handovers,campaign:Campaign,raw:unknown,actor:Actor,stamp:Mark,
): Release {
  permission(actor,"publisher");
  const input=object(raw,"发布");
  const id=code(input.id,"发布编号");
  need(!publications.releases[id],"RELEASE_EXISTS","发布编号已使用");
  need(!Object.values(publications.releases).some(x=>x.campaign===campaign.id),"CAMPAIGN_PUBLISHED","批次已发布");
  const accepted=closures(publications,handovers,campaign,actor);
  const all=accepted.flatMap(item=>item.coverage);
  const terms={
    id,campaign:campaign.id,frame:frameReady(campaign),label:string(input.label,"发布名称"),stamp,
    districts:accepted.map(item=>({district:item.district,closure:item.id,digest:item.hash,totals:item.totals})),
    totals:totals(all),
    byKind:Object.fromEntries(kinds.map(kind=>[kind,totals(all.filter(row=>row.kind===kind))])) as Release["byKind"],
    bySector:Object.fromEntries(sectors.map(sector=>[sector,totals(all.filter(row=>row.sector===sector))])) as Release["bySector"],
  };
  const release={...terms,hash:digest(terms)};
  publications.releases[id]=release;
  return release;
}
export function releaseAt(publications:Publications,campaign:Campaign,raw:unknown,actor:Actor):Release {
  permission(actor,"publisher","coordinator","reviewer");
  const release=present(publications.releases[code(raw)],"发布件");
  need(release.campaign===campaign.id,"RELEASE_SCOPE","发布件不属于此批次");
  for (const item of release.districts) {
    inDistrict(actor,item.district);
  }
  return release;
}
export function compareRelease(publications:Publications,release:Release) {
  const {hash,...terms}=release;
  const corrupt=release.districts.filter(row=>{
    const closure=publications.closures[row.closure];
    if (!closure) {
      return true;
    }
    const {hash:seal,...material}=closure;
    return seal!==row.digest || digest(material)!==seal;
  }).map(x=>x.district);
  const verified=digest(terms)===hash && !corrupt.length;
  return {id:release.id,verified,corrupt,hash};
}
