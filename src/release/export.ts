import { boundedSum, canonical, digest, inDistrict, need, permission, present } from "../core/values.js";
import type { Actor } from "../core/values.js";
import type { Campaign } from "../frame/directory.js";
import { kinds, sectors } from "../frame/directory.js";
import type { GroupTotal, Publications, Release } from "./publication.js";
import { compareRelease, releaseAt } from "./publication.js";

export const exportSchema="field-census-csv-1";
type GroupName="district"|"kind"|"sector"|"total";
export interface ExportRow {
  type:GroupName;
  id:string;
  summary:GroupTotal;
}
const keys=["areaSqm","headCount","workers"] as const;
const headers=[
  "分组","分组标识","名录对象","已填报","未遇见","拒访","范围外",
  ...keys.flatMap(metric=>[metric+"合计",metric+"有效数"]),
];
function rowValues(row:ExportRow):(string|number)[] {
  const s=row.summary;
  return [
    row.type,row.id,s.count,s.collected,s.absent,s.refused,s.outsideScope,
    ...keys.flatMap(k=>[s.sums[k]??"",s.observed[k]??""]),
  ];
}
function csvCell(x:string|number):string {
  const text=String(x);
  const safe=/^[=+@\-\t\n\r]/.test(text) && typeof x==="string" ? "'"+text : text;
  return /[\n\r,",]/.test(safe) ? '"' + safe.replaceAll('"','""') + '"' : safe;
}
export function exportRows(release:Release):ExportRow[] {
  return [
    ...release.districts.map(item=>({type:"district" as const,id:item.district,summary:item.totals})),
    ...kinds.map(id=>({type:"kind" as const,id,summary:release.byKind[id]})),
    ...sectors.map(id=>({type:"sector" as const,id,summary:release.bySector[id]})),
    {type:"total",id:release.campaign,summary:release.totals},
  ];
}
function assertSums(rows:GroupTotal[],base:GroupTotal) {
  for (const field of ["count","collected","absent","refused","outsideScope"] as const) {
    need(boundedSum(rows.map(row=>row[field]))===base[field],
      "EXPORT_TOTAL","分组与发布总量不相等："+field,500);
  }
  for (const field of ["sums","observed"] as const) {
    for (const metric of keys) {
      need(boundedSum(rows.map(row=>row[field][metric]??0))===(base[field][metric]??0),
        "EXPORT_TOTAL","分组指标支持数量或合计有误："+metric,500);
    }
  }
}
export function exportRelease(publications:Publications,campaign:Campaign,id:string,actor:Actor) {
  const release=releaseAt(publications,campaign,id,actor);
  const result=compareRelease(publications,release);
  need(result.verified,"RELEASE_HASH","发布件无法通过出处核验");
  assertSums(release.districts.map(x=>x.totals),release.totals);
  assertSums(Object.values(release.byKind),release.totals);
  assertSums(Object.values(release.bySector),release.totals);
  const rows=exportRows(release);
  const csv=[headers,...rows.map(rowValues)].map(row=>row.map(csvCell).join(",")).join("\r\n")+"\r\n";
  const metadata={schema:exportSchema,release:release.id,campaign:release.campaign,releaseHash:release.hash,
    rowCount:rows.length,format:"UTF-8, CRLF",deliveredAt:release.stamp.when};
  const checksum=digest({metadata,csv});
  return {metadata,csv,checksum};
}
export function provenance(publications:Publications,campaign:Campaign,releaseId:string,district:string,actor:Actor) {
  permission(actor,"coordinator","reviewer","publisher");
  inDistrict(actor,district);
  const release=present(publications.releases[releaseId],"发布件");
  need(release.campaign===campaign.id,"RELEASE_SCOPE","发布件不属于此批次");
  const link=present(release.districts.find(x=>x.district===district),"发布区域");
  const closure=present(publications.closures[link.closure],"区域封存");
  const {hash,...body}=closure;
  need(digest(body)===hash && hash===link.digest && closure.frame===release.frame,
    "CLOSURE_HASH","区域封存与发布件指纹不符");
  return {release:release.id,closure:closure.id,verified:true,frame:closure.frame,stamp:closure.stamp,
    totals:closure.totals,coverage:closure.coverage.map(({target,outcome,submission,decision,returnHash,reviewHash,schema})=>
      ({target,outcome,submission,decision,returnHash,reviewHash,schema}))};
}
export function compareExports(first:ReturnType<typeof exportRelease>,second:ReturnType<typeof exportRelease>) {
  return {sameRelease:first.metadata.releaseHash===second.metadata.releaseHash,
    identical:canonical(first)===canonical(second)};
}
