import { code, digest, inDistrict, need, object, permission, present, sha, string } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import type { Campaign } from "../frame/directory.js";
import { handedHandoverFor } from "../frame/handover.js";
import type { Handovers } from "../frame/handover.js";
import { approved } from "./decisions.js";
import type { Review } from "./decisions.js";
import { returnAt } from "../field/returns.js";
import type { Returns } from "../field/returns.js";

/**
 * 同一对象跨区交接后可能同时存在两区的可信现场回执。
 * 审核员在此选定唯一一份作为接管区封存覆盖的生效来源；
 * 选定记录本身带摘要并可被核验，历史选定（改选）按时间保留最新一条。
 */
export interface CoverageSelection {
  id: string;
  campaign: string;
  target: string;
  handover: string;
  submission: string;
  submissionHash: string;
  reason: string;
  by: Mark;
  digest: string;
}
export interface Selections {
  items: Record<string, CoverageSelection>;
}

export function latestSelectionFor(book: Selections, campaignId: string, targetId: string): CoverageSelection | undefined {
  return Object.values(book.items)
    .filter(item => item.campaign === campaignId && item.target === targetId)
    .sort((a, b) => b.by.when - a.by.when || b.id.localeCompare(a.id))[0];
}

export function selectCoverage(
  selections: Selections, reviews: Review, records: Returns, handovers: Handovers,
  campaign: Campaign, raw: unknown, actor: Actor, stamp: Mark,
): CoverageSelection {
  permission(actor, "reviewer");
  const data = object(raw, "来源选定");
  const id = code(data.id, "选定号");
  need(!selections.items[id], "SELECTION_EXISTS", "来源选定号已经使用");
  const targetId = code(data.target ?? data.targetId, "对象号码");
  const handover = present(handedHandoverFor(handovers, campaign.id, targetId),
    "已由双方办结的归属更正交接");
  inDistrict(actor, handover.toDistrict);
  const submissionId = data.submission ?? data.submissionId ?? data.return ?? data.returnId;
  const entry = returnAt(records, campaign, submissionId);
  need(entry.target === targetId, "SELECTION_SCOPE", "选定回执不属于该对象");
  const hashValue = data.hash ?? data.returnHash;
  need(sha(hashValue, "回执摘要") === entry.hash, "RETURN_HASH", "收到的回执摘要已过时");
  need(entry.status === "accepted", "SELECTION_STATE", "只能选定已经审核接受的回执");
  const decision = approved(reviews, entry);
  need(decision.result === "accept" && decision.submissionHash === entry.hash,
    "SELECTION_LINK", "回执缺少有效的接受决定");
  need(entry.district === handover.fromDistrict || entry.district === handover.toDistrict,
    "SELECTION_SOURCE", "选定回执不属于交接双方区域的现场授权");
  const reason = string(data.reason, "选定说明", 800);
  const terms = {
    id, campaign: campaign.id, target: targetId, handover: handover.id,
    submission: entry.id, submissionHash: entry.hash, reason, by: stamp,
  };
  const selection: CoverageSelection = { ...terms, digest: digest(terms) };
  selections.items[id] = selection;
  return selection;
}
