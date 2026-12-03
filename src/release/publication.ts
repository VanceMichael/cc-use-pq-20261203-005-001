import { boundedSum, code, digest, inDistrict, need, object, permission, present, string } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import { districtTargets, frameReady, kinds, sectors } from "../frame/directory.js";
import type { Campaign, Kind, Sector, Target } from "../frame/directory.js";
import { targetReturns } from "../field/returns.js";
import type { Outcome, Returns } from "../field/returns.js";
import { approved } from "../review/decisions.js";
import type { Review } from "../review/decisions.js";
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

function resultFor(target: Target, campaign: Campaign, records: Returns, review: Review): Coverage | undefined {
  const results = targetReturns(records, campaign.id, target.id).filter(item => item.status === "accepted");
  need(results.length <= 1, "COVERAGE_CONFLICT", "对象存在多条有效登记：" + target.id);
  const [result] = results;
  if (!result) {
    return undefined;
  }
  const decision = approved(review, result);
  return {target:target.id,kind:target.kind,sector:target.sector,outcome:result.outcome,
    submission:result.id,decision:decision.id,returnHash:result.hash,reviewHash:decision.hash,
    schema:result.schema,answers:{...result.answers}};
}
export function coverageFor(campaign: Campaign, district: string, records: Returns, reviews: Review) {
  const rows: Coverage[] = [];
  const missing: string[] = [];
  for (const target of districtTargets(campaign,district)) {
    const result = resultFor(target,campaign,records,reviews);
    if (result) {
      rows.push(result);
    } else {
      missing.push(target.id);
    }
  }
  return {rows,missing};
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
  const current=coverageFor(campaign,district,records,reviews);
  need(!current.missing.length,"COVERAGE_OPEN","仍有未核准对象："+current.missing.slice(0,12).join("、"));
  const terms={id,campaign:campaign.id,district,frame,stamp,
    coverage:current.rows,incidents,totals:totals(current.rows)};
  const closure={...terms,hash:digest(terms)};
  publications.closures[id]=closure;
  return closure;
}

function closures(publications: Publications,campaign: Campaign,actor:Actor): Closure[] {
  const frame=frameReady(campaign);
  return Object.keys(campaign.districts).sort().map(district=>{
    inDistrict(actor,district);
    const item=present(closureFor(publications,campaign.id,district),"区域封存："+district);
    const {hash,...terms}=item;
    need(frame===item.frame && digest(terms)===hash,"CLOSURE_HASH","封存凭据与当前名录不匹配");
    const targetIds=districtTargets(campaign,district).map(item=>item.id);
    need(targetIds.join(",")===item.coverage.map(row=>row.target).join(","),
      "CLOSURE_SCOPE","区域封存对象与名录不匹配");
    return item;
  });
}
export function publish(
  publications:Publications,campaign:Campaign,raw:unknown,actor:Actor,stamp:Mark,
): Release {
  permission(actor,"publisher");
  const input=object(raw,"发布");
  const id=code(input.id,"发布编号");
  need(!publications.releases[id],"RELEASE_EXISTS","发布编号已使用");
  need(!Object.values(publications.releases).some(x=>x.campaign===campaign.id),"CAMPAIGN_PUBLISHED","批次已发布");
  const accepted=closures(publications,campaign,actor);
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
