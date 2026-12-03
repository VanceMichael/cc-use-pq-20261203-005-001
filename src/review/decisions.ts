import { code, digest, enumeration, inDistrict, need, object, permission, present, sha, string } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import type { Campaign } from "../frame/directory.js";
import { assignmentAt } from "../field/roster.js";
import type { Roster } from "../field/roster.js";
import { returnAt } from "../field/returns.js";
import type { FieldReturn, Returns } from "../field/returns.js";

export interface Finding {
  reason: string;
  evidence: string[];
}
export interface Decision {
  id: string;
  campaign: string;
  district: string;
  target: string;
  submission: string;
  submissionHash: string;
  result: "accept" | "send-back";
  finding: Finding;
  stamp: Mark;
  hash: string;
}
export interface Review {
  decisions: Record<string, Decision>;
}
export function decide(
  reviews: Review, records: Returns, roster: Roster, campaign: Campaign,
  raw: unknown, actor: Actor, stamp: Mark,
): Decision {
  permission(actor,"reviewer");
  const data = object(raw,"审核决定");
  const entry = returnAt(records,campaign,data.submission);
  inDistrict(actor,entry.district);
  const id = code(data.id,"决定号");
  need(!reviews.decisions[id],"DECISION_EXISTS","审核决定号已被使用");
  need(entry.agent !== actor.id,"SELF_REVIEW","同一人员不得审核本人提交",403);
  need(entry.status === "pending","RETURN_STATE","只可审核待审回执");
  need(sha(data.hash,"回执摘要") === entry.hash,"RETURN_HASH","收到的回执摘要已过时");
  const assignment = assignmentAt(roster,campaign,entry.assignment);
  need(!assignment.withdrawn && !assignment.completed,"ASSIGN_CLOSED","回执对应派工已撤回或结束");
  const result = enumeration(data.result,["accept","send-back"] as const,"决定");
  const reason = string(data.reason,"审核说明");
  const chosen = data.evidence === undefined ? [] : [sha(data.evidence,"审核凭证")];
  if (entry.outcome === "outside-scope" && result === "accept") {
    need(chosen.length > 0,"OUTSIDE_EVIDENCE","认定为调查范围外时须附独立审核凭证");
  }
  if (chosen.length) {
    need(!entry.evidence.includes(chosen[0]!),"REVIEW_EVIDENCE","审核凭证不能与现场凭证相同");
  }
  const terms = {id, campaign:campaign.id,district:entry.district,target:entry.target,
    submission:entry.id,submissionHash:entry.hash,result,finding:{reason,evidence:chosen},stamp};
  const decision = {...terms,hash:digest(terms)};
  reviews.decisions[id]=decision;
  entry.status = result === "accept" ? "accepted" : "returned";
  if (result === "accept") {
    assignment.completed = stamp;
  }
  return decision;
}
export function decisionFor(reviews: Review, entry: FieldReturn): Decision | undefined {
  return Object.values(reviews.decisions).find(item => item.submission === entry.id);
}
export function approved(reviews: Review, entry: FieldReturn): Decision {
  const decision=present(decisionFor(reviews,entry),"接受决定");
  need(entry.status === "accepted" && decision.result === "accept" &&
    decision.submissionHash === entry.hash,"REVIEW_LINK","现场回执与接受决定不匹配",500);
  return decision;
}
export function discardPending(records: Returns, campaign: Campaign, id: unknown): FieldReturn {
  const item=returnAt(records,campaign,id);
  need(item.status==="pending","RETURN_STATE","只可撤回待审数据");
  item.status="withdrawn";
  return item;
}
