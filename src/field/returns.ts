import { code, digest, enumeration, list, need, number, object, present, sha, string, time, unique } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import { registryWindow, targetAt } from "../frame/directory.js";
import type { Campaign } from "../frame/directory.js";
import { effectiveForm, formAt, validateAnswers } from "../forms/schema.js";
import type { Answers, Forms } from "../forms/schema.js";
import { packetFor, workAt } from "./roster.js";
import type { Assignment, Roster } from "./roster.js";

export type Outcome = "collected" | "absent" | "refused" | "outside-scope";
export type ReturnStatus = "pending" | "accepted" | "returned" | "withdrawn";
export interface FieldReturn {
  id: string;
  campaign: string;
  district: string;
  target: string;
  assignment: string;
  packet: string;
  schema: string;
  agent: string;
  observed: number;
  received: Mark;
  evidence: string[];
  outcome: Outcome;
  reason?: string;
  answers: Answers;
  replaces?: string;
  status: ReturnStatus;
  hash: string;
}
export interface Delivery {
  id: string;
  campaign: string;
  packet: string;
  mark: Mark;
  returns: string[];
  total: number;
}
export interface Returns {
  entries: Record<string, FieldReturn>;
  deliveries: Record<string, Delivery>;
}
const outcomes = ["collected", "absent", "refused", "outside-scope"] as const;

export function returnAt(records: Returns, campaign: Campaign, id: unknown): FieldReturn {
  const item = present(records.entries[code(id, "回执编号")], "现场回执");
  need(item.campaign === campaign.id, "RETURN_SCOPE", "回执不属于此批次");
  return item;
}

export function targetReturns(records: Returns, campaign: string, target: string): FieldReturn[] {
  return Object.values(records.entries).filter(row => row.campaign === campaign && row.target === target)
    .sort((a,b) => a.received.when - b.received.when || a.id.localeCompare(b.id));
}

function transition(records: Returns, campaign: Campaign, assignment: Assignment, raw: unknown): string | undefined {
  const existing = targetReturns(records, campaign.id, assignment.target);
  need(!existing.some(entry => entry.status === "pending" || entry.status === "accepted"),
    "RETURN_ACTIVE", "该对象已有待审核或生效的现场回执");
  if (raw === undefined) {
    need(!existing.some(item => item.status === "returned" && item.assignment === assignment.id),
      "REPLACEMENT_REQUIRED", "复访须明确关联被退回的回执");
    return undefined;
  }
  const predecessor = returnAt(records, campaign, raw);
  need(predecessor.target === assignment.target && predecessor.assignment === assignment.id && predecessor.status === "returned",
    "REPLACEMENT_SCOPE", "可以重交本派工已退回的回执");
  need(!existing.some(row => row.replaces === predecessor.id), "REPLACEMENT_USED", "该回执已有复访记录");
  return predecessor.id;
}

export function ingest(
  records: Returns, roster: Roster, forms: Forms, campaign: Campaign,
  raw: unknown, actor: Actor, mark: Mark,
): Delivery {
  const body = object(raw, "上传包");
  const packet = packetFor(roster, campaign, body.packet, body.packetHash, actor);
  const id = code(body.id, "上传批号");
  need(!records.deliveries[id], "DELIVERY_EXISTS", "上传批号已登记");
  const incoming = list(body.rows, "包内回执", x => object(x, "回执"), 1, 300);
  unique(incoming.map(x => code(x.id)), "回执编号");
  unique(incoming.map(x => code(x.target)), "对象");
  const form = formAt(forms, campaign, packet.schema);
  const updates: FieldReturn[] = [];
  for (const row of incoming) {
    const resultId = code(row.id, "回执编号");
    const target = targetAt(campaign, row.target);
    need(!records.entries[resultId], "RETURN_EXISTS", "回执编号已使用");
    const observed = time(row.observed, "采集时间");
    need(observed <= mark.when, "FUTURE_OBSERVATION", "采集时刻晚于收件时刻");
    registryWindow(campaign, observed);
    const grace = 2 * 24 * 60 * 60 * 1000;
    need(mark.when < campaign.closes + grace, "UPLOAD_EXPIRED", "离线上传宽限已经结束");
    const assignment = workAt(roster, campaign, packet, target.id, observed);
    const effective = effectiveForm(forms, campaign, observed);
    need(effective.id === form.id, "FORM_STALE", "现场采集时间对应的表已变化，应重新领取");
    const outcome = enumeration(row.outcome, outcomes, "访问结果");
    const evidence = list(row.evidence, "现场凭证", x => sha(x, "凭证摘要"), 1, 12);
    unique(evidence, "现场凭证");
    const replaces = transition(records, campaign, assignment, row.replaces);
    if (replaces) {
      need(observed >= present(records.entries[replaces], "原回执").observed,
        "REPLACEMENT_TIME", "复访不能早于此前采集");
    }
    const reason = outcome === "collected" ? undefined : string(row.reason, "未填报原因");
    const answers = outcome === "collected" ? validateAnswers(form, target.kind, row.answers) : {};
    if (outcome !== "collected") {
      need(row.answers === undefined || Object.keys(object(row.answers, "指标数据")).length === 0,
        "OUTCOME_ANSWERS", "未填报结果不能保留数量", 400);
    }
    number(evidence.length, "凭证数", 1, 12);
    const terms = {
      id: resultId, campaign: campaign.id, district: target.district, target: target.id,
      assignment: assignment.id, packet: packet.id, schema: form.id, agent: actor.id,
      observed, received: mark, outcome, reason, answers, evidence, replaces,
    };
    updates.push({...terms, status:"pending", hash:digest(terms)});
  }
  for (const entry of updates) {
    records.entries[entry.id] = entry;
  }
  const delivery = {id, campaign: campaign.id, packet: packet.id, mark,
    returns: updates.map(row => row.id), total: updates.length};
  records.deliveries[id] = delivery;
  return delivery;
}
