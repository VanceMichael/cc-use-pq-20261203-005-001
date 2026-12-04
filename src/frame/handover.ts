import { code, digest, inDistrict, need, object, permission, present, string } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import { frameReady, targetAt } from "./directory.js";
import type { Campaign, Target } from "./directory.js";
import { ensureWritable } from "../release/publication.js";
import type { Publications } from "../release/publication.js";

/**
 * 归属更正交接。
 *
 * 冻结名录（campaign.targets[*].district）是清查时的原始归属，永不改写，
 * 因此 frame 指纹、导入凭单哈希和既有封存引用始终成立。现场登记期间发现
 * “入口在甲区、实际经营在乙区”时，由原归属区协调员发起、接管区协调员确认，
 * 交接成立后 currentOwnership 才返回接管区；交接单本身与双方办理痕迹长期可查。
 */
export type HandoverStatus = "proposed" | "handed" | "rejected" | "cancelled";

export interface HandoverParty {
  who: string;
  at: number;
  note?: string;
}
export interface Handover {
  id: string;
  campaign: string;
  target: string;
  /** 原始清查归属，等于冻结名录中该对象的 district。 */
  fromDistrict: string;
  /** 接管区。 */
  toDistrict: string;
  reason: string;
  status: HandoverStatus;
  opened: HandoverParty;
  /** 接管区确认时刻；交接在此刻成立，也是新旧访问授权的分界。 */
  confirmed?: HandoverParty;
  /** reject / cancel 的终结办理痕迹。 */
  settled?: HandoverParty;
  digest: string;
}
export interface Handovers {
  items: Record<string, Handover>;
}

function party(input: Record<string, unknown>, stamp: Mark, label: string): HandoverParty {
  const note = input.note === undefined ? undefined : string(input.note, label + "说明", 800);
  return note === undefined ? { who: stamp.who, at: stamp.when } : { who: stamp.who, at: stamp.when, note };
}

export function rehashHandover(item: Handover): string {
  const { digest: _digest, ...body } = item;
  return digest(body);
}

export function handoverAt(book: Handovers, campaign: Campaign, id: unknown): Handover {
  const item = present(book.items[code(id, "交接单号")], "归属交接单");
  need(item.campaign === campaign.id, "HANDOVER_SCOPE", "交接单不属于此批次");
  return item;
}

export function handedHandoverFor(book: Handovers, campaignId: string, targetId: string): Handover | undefined {
  return Object.values(book.items)
    .filter(item => item.campaign === campaignId && item.target === targetId && item.status === "handed")
    .sort((a, b) => (b.confirmed?.at ?? 0) - (a.confirmed?.at ?? 0) || b.id.localeCompare(a.id))[0];
}

export function openHandoversForTarget(book: Handovers, campaignId: string, targetId: string): Handover[] {
  return Object.values(book.items).filter(item =>
    item.campaign === campaignId && item.target === targetId &&
    (item.status === "proposed" || item.status === "handed"));
}

/** 仍在办理中、会阻止相关区域封存的交接（任一当事区）。 */
export function pendingHandoversForDistrict(book: Handovers, campaignId: string, district: string): Handover[] {
  return Object.values(book.items).filter(item => item.campaign === campaignId &&
    item.status === "proposed" && (item.fromDistrict === district || item.toDistrict === district))
    .sort((a, b) => a.opened.at - b.opened.at || a.id.localeCompare(b.id));
}

export function handoversForDistrict(book: Handovers, campaignId: string, district: string): Handover[] {
  return Object.values(book.items)
    .filter(item => item.campaign === campaignId && (item.fromDistrict === district || item.toDistrict === district))
    .sort((a, b) => a.opened.at - b.opened.at || a.id.localeCompare(b.id));
}

export interface Ownership {
  /** 当前登记归属（交接成立后为接管区，否则为原始清查归属）。 */
  district: string;
  /** 冻结名录中的原始清查归属。 */
  originalDistrict: string;
  handover?: Handover;
  switchedAt?: number;
}

export function currentOwnership(book: Handovers, campaign: Campaign, targetId: string): Ownership {
  const target = present(campaign.targets[targetId], "调查对象") as Target;
  const handover = handedHandoverFor(book, campaign.id, targetId);
  if (handover) {
    return {
      district: handover.toDistrict,
      originalDistrict: handover.fromDistrict,
      handover,
      switchedAt: handover.confirmed?.at,
    };
  }
  return { district: target.district, originalDistrict: target.district };
}

/** 按当前归属枚举区域内对象；无交接时与冻结名录的区域集合完全一致。 */
export function currentDistrictTargets(book: Handovers, campaign: Campaign, district: string): Target[] {
  present(campaign.districts[district], "调查区");
  return Object.values(campaign.targets)
    .filter(target => currentOwnership(book, campaign, target.id).district === district)
    .sort((a, b) => a.id.localeCompare(b.id));
}

function firstCode(data: Record<string, unknown>, keys: string[], label: string): string {
  for (const key of keys) {
    if (data[key] !== undefined) {
      return code(data[key], label);
    }
  }
  return code(undefined, label);
}

/**
 * 协调员发起归属更正。发起方必须是对象的原始清查归属区；
 * 两区都已封存后不再受理新的更正，避免封存覆盖与发布件出现两套归属。
 */
export function openHandover(
  book: Handovers, publications: Publications, campaign: Campaign,
  raw: unknown, actor: Actor, stamp: Mark,
): Handover {
  permission(actor, "coordinator");
  frameReady(campaign);
  const data = object(raw, "归属更正");
  const id = code(data.id, "交接单号");
  need(!book.items[id], "HANDOVER_EXISTS", "交接单号已经使用");
  const target = targetAt(campaign, data.target ?? data.targetId);
  const toDistrict = firstCode(data,
    ["toDistrict", "targetDistrict", "newDistrict", "destinationDistrict", "to", "destination", "district"], "接管区");
  present(campaign.districts[toDistrict], "接管区未在批次中登记");
  const fromDistrict = target.district;
  if (data.fromDistrict !== undefined) {
    need(code(data.fromDistrict, "原归属区") === fromDistrict, "HANDOVER_FROM", "原归属区必须与冻结名录一致");
  }
  need(toDistrict !== fromDistrict, "HANDOVER_SAME", "接管区不能与原始清查归属相同");
  inDistrict(actor, fromDistrict);
  ensureWritable(publications, campaign, fromDistrict);
  ensureWritable(publications, campaign, toDistrict);
  need(!openHandoversForTarget(book, campaign.id, target.id).length,
    "HANDOVER_ACTIVE", "该对象已有在办或已成立的归属更正");
  const reason = string(data.reason ?? data.note ?? data.description, "更正原因", 800);
  const record: Handover = {
    id, campaign: campaign.id, target: target.id, fromDistrict, toDistrict, reason,
    status: "proposed", opened: party(data, stamp, "发起"),
    digest: "",
  };
  record.digest = rehashHandover(record);
  book.items[id] = record;
  return record;
}

/** 接管区协调员确认接手：双方交接至此成立，归属切换时刻取确认戳。 */
export function acceptHandover(
  book: Handovers, campaign: Campaign, raw: unknown, actor: Actor, stamp: Mark,
): Handover {
  permission(actor, "coordinator");
  const data = object(raw, "交接确认");
  const id = firstCode(data, ["id", "handover", "handoverId"], "交接单号");
  const item = handoverAt(book, campaign, id);
  need(item.status === "proposed", "HANDOVER_STATE", "交接单不在待接管确认状态");
  inDistrict(actor, item.toDistrict);
  item.status = "handed";
  item.confirmed = party(data, stamp, "交接确认");
  item.settled = undefined;
  item.digest = rehashHandover(item);
  return item;
}

/** 接管区拒绝更正，交接不成立，对象仍归原始区。 */
export function rejectHandover(
  book: Handovers, campaign: Campaign, raw: unknown, actor: Actor, stamp: Mark,
): Handover {
  permission(actor, "coordinator");
  const data = object(raw, "交接拒绝");
  const id = firstCode(data, ["id", "handover", "handoverId"], "交接单号");
  const item = handoverAt(book, campaign, id);
  need(item.status === "proposed", "HANDOVER_STATE", "交接单不在待确认状态");
  inDistrict(actor, item.toDistrict);
  item.status = "rejected";
  item.settled = party({ note: data.reason ?? data.note }, stamp, "拒绝");
  need(item.settled.note !== undefined, "HANDOVER_REASON", "拒绝交接须说明原因");
  item.digest = rehashHandover(item);
  return item;
}

/** 原归属区在接管区确认前撤回更正。 */
export function cancelHandover(
  book: Handovers, campaign: Campaign, raw: unknown, actor: Actor, stamp: Mark,
): Handover {
  permission(actor, "coordinator");
  const data = object(raw, "交接撤回");
  const id = firstCode(data, ["id", "handover", "handoverId"], "交接单号");
  const item = handoverAt(book, campaign, id);
  need(item.status === "proposed", "HANDOVER_STATE", "交接单不在待确认状态");
  inDistrict(actor, item.fromDistrict);
  item.status = "cancelled";
  item.settled = party({ note: data.reason ?? data.note }, stamp, "撤回");
  need(item.settled.note !== undefined, "HANDOVER_REASON", "撤回交接须说明原因");
  item.digest = rehashHandover(item);
  return item;
}
