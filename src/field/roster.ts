import { code, digest, inDistrict, list, need, number, object, permission, present, string, time, unique } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import { frameReady, targetAt } from "../frame/directory.js";
import type { Campaign } from "../frame/directory.js";
import { currentOwnership } from "../frame/handover.js";
import type { Handovers, Handover } from "../frame/handover.js";

export interface Shift {
  id: string;
  campaign: string;
  district: string;
  worker: string;
  start: number;
  end: number;
  capacity: number;
  mark: Mark;
}
export interface Assignment {
  id: string;
  campaign: string;
  district: string;
  target: string;
  worker: string;
  shift: string;
  assigned: Mark;
  withdrawn?: { reason: string; mark: Mark };
  completed?: Mark;
  /**
   * 归属更正交接成立后，原区派工被标记为“已随交接转出”。
   * 记录保留可追溯；它不再是当前有效派工，但切换时刻之前的晚到访问
   * 仍按当时授权受理（见 workAt）。
   */
  transferred?: { handover: string; toDistrict: string; mark: Mark };
}
export interface Packet {
  id: string;
  digest: string;
  campaign: string;
  frame: string;
  shift: string;
  worker: string;
  district: string;
  schema: string;
  issued: Mark;
  entries: { target: string; assignment: string }[];
}
export interface Roster {
  batches: Record<string,{id:string;campaign:string;district:string;hash:string;assignments:string[];stamp:Mark}>;
  shifts: Record<string, Shift>;
  assignments: Record<string, Assignment>;
  packets: Record<string, Packet>;
}
export function createShift(roster: Roster, campaign: Campaign, raw: unknown, actor: Actor, mark: Mark): Shift {
  permission(actor, "coordinator");
  const input = object(raw, "班次");
  const id = code(input.id);
  need(!roster.shifts[id], "SHIFT_EXISTS", "班次号码已使用");
  const district = code(input.district);
  present(campaign.districts[district], "调查区");
  inDistrict(actor, district);
  const worker = code(input.worker, "登记员");
  const start = time(input.start, "开始时间");
  const end = time(input.end, "结束时间");
  need(start >= Math.max(mark.when, campaign.opens) && start < end && end <= campaign.closes,
    "SHIFT_WINDOW", "班次须在可登记的未来时段");
  const capacity = number(input.capacity, "办件上限", 1, 500);
  const overlapping = Object.values(roster.shifts).some(shift =>
    shift.worker === worker && start < shift.end && shift.start < end);
  need(!overlapping, "SHIFT_OVERLAP", "登记员已有重叠班次");
  const shift = { id, campaign: campaign.id, district, worker, start, end, capacity, mark };
  roster.shifts[id] = shift;
  return shift;
}

export function shiftAt(roster: Roster, id: unknown, campaign: Campaign): Shift {
  const shift = present(roster.shifts[code(id)], "班次");
  need(shift.campaign === campaign.id, "SHIFT_SCOPE", "班次不属于当前批次");
  return shift;
}

export function liveAssignment(roster: Roster, campaign: string, target: string): Assignment | undefined {
  return Object.values(roster.assignments).find(item =>
    item.campaign === campaign && item.target === target && !item.withdrawn && !item.transferred);
}
export function shiftLoad(roster: Roster, shift: string): Assignment[] {
  return Object.values(roster.assignments).filter(item => item.shift === shift && !item.withdrawn);
}
/** 交接成立时把原归属区针对该对象的在途派工标记为转出，记录与派工历史均保留。 */
export function transferAssignments(roster: Roster, handover: Handover, stamp: Mark): Assignment[] {
  const touched: Assignment[] = [];
  for (const task of Object.values(roster.assignments)) {
    if (task.campaign === handover.campaign && task.target === handover.target &&
      task.district === handover.fromDistrict && !task.withdrawn && !task.transferred) {
      task.transferred = { handover: handover.id, toDistrict: handover.toDistrict, mark: stamp };
      touched.push(task);
    }
  }
  return touched;
}
export function assign(roster: Roster, campaign: Campaign, handovers: Handovers, raw: unknown, actor: Actor, mark: Mark): Assignment {
  permission(actor, "coordinator");
  frameReady(campaign);
  const input = object(raw, "派工");
  const id = code(input.id);
  need(!roster.assignments[id], "ASSIGN_EXISTS", "派工编号已经使用");
  const target = targetAt(campaign, input.target);
  const ownership = currentOwnership(handovers, campaign, target.id);
  inDistrict(actor, ownership.district);
  const shift = shiftAt(roster, input.shift, campaign);
  need(shift.district === ownership.district && mark.when < shift.end,
    "ASSIGN_WINDOW", "班次不覆盖对象的当前归属区域或登记时间");
  need(!liveAssignment(roster, campaign.id, target.id), "ALREADY_ASSIGNED", "该对象已有有效派工");
  need(shiftLoad(roster, shift.id).length < shift.capacity, "SHIFT_FULL", "班次名额已满");
  const assignment: Assignment = { id, campaign: campaign.id, district: ownership.district,
    target: target.id, worker: shift.worker, shift: shift.id, assigned: mark };
  roster.assignments[id] = assignment;
  return assignment;
}

export function assignmentAt(roster: Roster, campaign: Campaign, id: unknown): Assignment {
  const found = present(roster.assignments[code(id)], "派工");
  need(found.campaign === campaign.id, "ASSIGN_SCOPE", "派工不属于此批次");
  return found;
}

export function withdraw(roster: Roster, campaign: Campaign, input: Record<string, unknown>, actor: Actor, mark: Mark) {
  permission(actor, "coordinator");
  const task = assignmentAt(roster, campaign, input.assignment);
  inDistrict(actor, task.district);
  need(!task.withdrawn && !task.completed, "ASSIGN_CLOSED", "派工已经撤回或结束");
  task.withdrawn = {reason: string(input.reason, "撤回原因"), mark};
  return task;
}

export function issuePacket(roster: Roster, campaign: Campaign, schema: string, raw: unknown, actor: Actor, mark: Mark): Packet {
  permission(actor, "enumerator");
  const data = object(raw, "登记包");
  const id = code(data.id, "包号");
  need(!roster.packets[id], "PACKET_EXISTS", "包号已经使用");
  const shift = shiftAt(roster, data.shift, campaign);
  inDistrict(actor, shift.district);
  need(actor.id === shift.worker && mark.when < shift.end, "SHIFT_OWNER", "只可领取本人尚可登记的班次", 403);
  const targetIds = list(data.targets, "包内对象", x => code(x), 1, 300);
  unique(targetIds, "包内对象");
  const entries = targetIds.map(target => {
    const task = present(liveAssignment(roster, campaign.id, target), "有效派工");
    need(task.shift === shift.id && !task.completed, "PACKET_ASSIGNMENT", "对象不在本班可登记派工中");
    return {target, assignment: task.id};
  });
  const payload = {id, campaign: campaign.id, frame: frameReady(campaign), shift: shift.id,
    worker: shift.worker, district: shift.district, schema, issued: mark, entries};
  const packet = {...payload, digest: digest(payload)};
  roster.packets[id] = packet;
  return packet;
}

export function packetFor(roster: Roster, campaign: Campaign, id: unknown, hash: unknown, actor: Actor): Packet {
  permission(actor, "enumerator");
  const packet = present(roster.packets[code(id)], "调查包");
  inDistrict(actor, packet.district);
  need(packet.campaign === campaign.id && packet.worker === actor.id, "PACKET_SCOPE", "调查包不属于当前人员或批次", 403);
  need(hash === packet.digest && packet.frame === frameReady(campaign), "PACKET_DIGEST", "调查包版本或指纹不符");
  return packet;
}
export function workAt(roster: Roster, campaign: Campaign, packet: Packet, target: string, observed: number): Assignment {
  const row = present(packet.entries.find(item => item.target === target), "包内对象");
  const assignment = assignmentAt(roster, campaign, row.assignment);
  const shift = shiftAt(roster, assignment.shift, campaign);
  need(!assignment.withdrawn && !assignment.completed, "ASSIGN_CLOSED", "原派工已撤回或结束");
  if (assignment.transferred) {
    // 交接切换时刻是授权分界：切换前完成的访问晚到仍按原区授权受理，
    // 切换后的访问不得再走原区旧包。
    need(observed < assignment.transferred.mark.when,
      "HANDOVER_AFTER_SWITCH", "归属切换后的访问不能再使用原区旧包受理");
  }
  need(observed >= Math.max(shift.start, packet.issued.when, assignment.assigned.when) && observed < shift.end,
    "OBSERVATION_TIME", "采集时间未落在领取后的有效班次");
  return assignment;
}
