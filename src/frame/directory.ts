import { code, digest, enumeration, list, need, object, present, string, time, unique } from "../core/values.js";
import type { Mark } from "../core/values.js";

export const kinds = ["household", "enterprise", "committee", "township"] as const;
export const sectors = ["crop", "forest", "livestock", "fishery", "support"] as const;
export type Kind = typeof kinds[number];
export type Sector = typeof sectors[number];
export interface District {
  id: string;
  label: string;
}
export interface Target {
  id: string;
  district: string;
  kind: Kind;
  sector: Sector;
  locator: string;
}
export interface Campaign {
  id: string;
  label: string;
  opens: number;
  closes: number;
  districts: Record<string, District>;
  targets: Record<string, Target>;
  sealed?: { digest: string; mark: Mark };
  created: Mark;
}
export interface Directory {
  campaigns: Record<string, Campaign>;
}

function parseDistrict(value: unknown): District {
  const row = object(value, "调查区");
  return {id: code(row.id), label: string(row.label, "区域名称")};
}
function parseTarget(value: unknown): Target {
  const row = object(value, "调查对象");
  return {
    id: code(row.id, "对象号码"),
    district: code(row.district, "区域编号"),
    kind: enumeration(row.kind, kinds, "对象类型"),
    sector: enumeration(row.sector, sectors, "经营行业"),
    locator: string(row.locator, "现场定位"),
  };
}

export function openCampaign(book: Directory, raw: unknown, mark: Mark): Campaign {
  const data = object(raw, "调查批次");
  const id = code(data.id);
  need(!book.campaigns[id], "CAMPAIGN_EXISTS", "调查批次已经存在");
  const opens = time(data.opens, "开始时间");
  const closes = time(data.closes, "截止时间");
  need(opens >= mark.when && opens < closes, "WINDOW", "登记时间区间无效", 400);
  const districts = list(data.districts, "区域", parseDistrict, 1, 150);
  unique(districts.map(x => x.id), "区域编号");
  const result: Campaign = {
    id, label: string(data.label, "调查名称"), opens, closes,
    districts: Object.fromEntries(districts.map(x => [x.id, x])),
    targets: {},
    created: mark,
  };
  book.campaigns[id] = result;
  return result;
}

export function getCampaign(book: Directory, id: unknown): Campaign {
  return present(book.campaigns[code(id, "批次号")], "调查批次");
}

export function importTargets(campaign: Campaign, raw: unknown): Target[] {
  need(!campaign.sealed, "FRAME_SEALED", "清查名录已冻结");
  const incoming = list(raw, "调查对象", parseTarget, 1, 1500);
  unique(incoming.map(x => x.id), "对象号码");
  const locatorKey = (target: Target) => JSON.stringify([target.district,target.locator]);
  const locators = new Set(Object.values(campaign.targets).map(locatorKey));
  for (const target of incoming) {
    need(campaign.districts[target.district], "DISTRICT", "对象所在区域未登记", 400);
    need(!campaign.targets[target.id], "TARGET_EXISTS", "对象号码已经存在");
    const scoped = locatorKey(target);
    need(!locators.has(scoped), "LOCATOR_EXISTS", "同一地区存在重复现场定位");
    locators.add(scoped);
  }
  for (const target of incoming) {
    campaign.targets[target.id] = target;
  }
  return incoming;
}

export function sealFrame(campaign: Campaign, mark: Mark) {
  need(!campaign.sealed, "FRAME_SEALED", "清查名录已经冻结");
  need(mark.when <= campaign.opens, "FRAME_WINDOW", "须在现场登记开始前冻结名录");
  const targets = Object.values(campaign.targets);
  need(targets.length > 0, "FRAME_EMPTY", "不能冻结空名录");
  for (const district of Object.keys(campaign.districts)) {
    need(targets.some(target => target.district === district), "EMPTY_DISTRICT", "区域未导入名录：" + district);
  }
  const stamp = {
    digest: digest({id: campaign.id, districts: campaign.districts, targets: campaign.targets}),
    mark,
  };
  campaign.sealed = stamp;
  return stamp;
}

export function frameReady(campaign: Campaign): string {
  return present(campaign.sealed, "清查名录冻结凭据").digest;
}
export function targetAt(campaign: Campaign, input: unknown): Target {
  return present(campaign.targets[code(input, "对象号码")], "调查对象");
}
export function registryWindow(campaign: Campaign, at: number): void {
  need(at >= campaign.opens && at < campaign.closes, "REGISTRY_WINDOW", "不在现场登记时间内");
}
export function districtTargets(campaign: Campaign, district: string): Target[] {
  present(campaign.districts[district], "调查区");
  return Object.values(campaign.targets).filter(x => x.district === district).sort((a, b) => a.id.localeCompare(b.id));
}
