import { code, digest, enumeration, inDistrict, list, need, object, permission, present, sha, string, time, unique } from "../core/values.js";
import type { Actor, Mark } from "../core/values.js";
import { targetAt } from "../frame/directory.js";
import type { Campaign } from "../frame/directory.js";
import { currentOwnership } from "../frame/handover.js";
import type { Handovers } from "../frame/handover.js";
import { assignmentAt, liveAssignment } from "./roster.js";
import type { Roster } from "./roster.js";

export const categories = ["location", "schedule", "contact", "return"] as const;
export type Category = (typeof categories)[number];
type State = "open" | "assigned" | "resolved";
interface Note {
  body: string;
  hashes: string[];
  stamp: Mark;
}
interface Referral {
  coordinator: string;
  deadline: number;
  assigned: Mark;
}
export interface Incident {
  id: string;
  campaign: string;
  district: string;
  target: string;
  assignment: string;
  /** 若异常针对跨区交接对象，记录交接单以便追溯。 */
  handover?: string;
  kind: Category;
  opened: Note;
  status: State;
  comments: Note[];
  referrals: Referral[];
  resolution?: { code: "visited" | "clarified" | "reschedule"; note: Note };
}
export interface Incidents {
  items: Record<string, Incident>;
}

function note(input: Record<string, unknown>, stamp: Mark): Note {
  const hashes = input.hashes === undefined ? [] : list(input.hashes, "附件摘要", x=>sha(x,"摘要"),0,10);
  unique(hashes,"附件摘要");
  return {body:string(input.note,"异常说明",800),hashes,stamp};
}
function incidentAt(book:Incidents,campaign:Campaign,id:unknown):Incident {
  const found=present(book.items[code(id,"异常单编号")],"异常单");
  need(found.campaign===campaign.id,"INCIDENT_SCOPE","此异常不属于该批次");
  return found;
}
export function openIncident(
  book:Incidents,roster:Roster,handovers:Handovers,campaign:Campaign,raw:unknown,actor:Actor,stamp:Mark,
):Incident {
  permission(actor,"enumerator","coordinator");
  const input=object(raw,"现场异常");
  const id=code(input.id,"异常编号");
  need(!book.items[id],"INCIDENT_EXISTS","异常编号已使用");
  const target=targetAt(campaign,input.target);
  const ownership=currentOwnership(handovers,campaign,target.id);
  inDistrict(actor,ownership.district);
  const task=present(liveAssignment(roster,campaign.id,target.id),"对象现场派工");
  if(actor.role==="enumerator") {
    need(task.worker===actor.id,"ASSIGN_OWNER","非当前派工登记员",403);
  }
  const category=enumeration(input.kind,categories,"异常类型");
  need(!Object.values(book.items).some(x=>x.campaign===campaign.id && x.target===target.id &&
    x.kind===category && x.status!=="resolved"),"INCIDENT_ACTIVE","该对象已有同类未处理问题");
  const initial=note(input,stamp);
  const issue:Incident={id,campaign:campaign.id,district:ownership.district,target:target.id,
    assignment:task.id,handover:ownership.handover?.id,kind:category,opened:initial,status:"open",comments:[],referrals:[]};
  book.items[id]=issue;
  return issue;
}
export function claimIncident(book:Incidents,campaign:Campaign,raw:unknown,actor:Actor,stamp:Mark):Incident {
  permission(actor,"coordinator");
  const input=object(raw,"异常接手");
  const issue=incidentAt(book,campaign,input.id);
  inDistrict(actor,issue.district);
  need(issue.status!=="resolved","INCIDENT_CLOSED","异常已结案");
  const previous=issue.referrals.at(-1);
  need(!previous || previous.deadline<=stamp.when,
    "INCIDENT_OWNED","另一名协调员已在处理此异常");
  const deadline=time(input.deadline,"接手截止时间");
  need(deadline>stamp.when && deadline<=stamp.when+7*86_400_000,
    "INCIDENT_DEADLINE","接手时间应在七天以内",400);
  issue.referrals.push({coordinator:actor.id,deadline,assigned:stamp});
  issue.status="assigned";
  return issue;
}
function currentContact(issue:Incident,at:number):Referral {
  const current=present(issue.referrals.at(-1),"当前接手记录");
  need(issue.status==="assigned" && at<current.deadline,"INCIDENT_INACTIVE","该异常没有有效接手人");
  return current;
}
export function addIncidentNote(
  book:Incidents,roster:Roster,campaign:Campaign,raw:unknown,actor:Actor,stamp:Mark,
):Incident {
  permission(actor,"enumerator","coordinator");
  const input=object(raw,"异常回复");
  const issue=incidentAt(book,campaign,input.id);
  inDistrict(actor,issue.district);
  need(issue.status!=="resolved","INCIDENT_CLOSED","异常已结案");
  if(actor.role==="enumerator") {
    const task=assignmentAt(roster,campaign,issue.assignment);
    need(task.worker===actor.id && !task.withdrawn,"ASSIGN_OWNER","仅原派工的有效登记员能补充现场资料",403);
  } else {
    need(currentContact(issue,stamp.when).coordinator===actor.id,
      "INCIDENT_OWNER","只有当前接手协调员可以回复",403);
  }
  need(issue.comments.length<80,"INCIDENT_LIMIT","该异常回复过多");
  issue.comments.push(note(input,stamp));
  return issue;
}
export function resolveIncident(
  book:Incidents,campaign:Campaign,raw:unknown,actor:Actor,stamp:Mark,
):Incident {
  permission(actor,"coordinator");
  const input=object(raw,"异常结案");
  const issue=incidentAt(book,campaign,input.id);
  inDistrict(actor,issue.district);
  need(currentContact(issue,stamp.when).coordinator===actor.id,"INCIDENT_OWNER","须由当前接手协调员结案",403);
  const result=enumeration(input.resolution,["visited","clarified","reschedule"] as const,"处置结果");
  need(result!=="visited" || issue.kind!=="location" || issue.comments.some(x=>x.hashes.length),
    "INCIDENT_PROOF","已解决定位异常需补交定位凭证");
  issue.resolution={code:result,note:note(input,stamp)};
  issue.status="resolved";
  return issue;
}
export function openForDistrict(book:Incidents,campaign:string,district:string) {
  return Object.values(book.items).filter(issue=>issue.campaign===campaign && issue.district===district &&
    issue.status!=="resolved").map(issue=>({id:issue.id,target:issue.target,kind:issue.kind}));
}
export function incidentView(book:Incidents,roster:Roster,campaign:Campaign,actor:Actor,district:string,now:number) {
  permission(actor,"coordinator","enumerator","reviewer");
  inDistrict(actor,district);
  present(campaign.districts[district],"调查区");
  const rows=Object.values(book.items).filter(issue=>issue.campaign===campaign.id && issue.district===district)
    .filter(issue=>actor.role!=="enumerator" || roster.assignments[issue.assignment]?.worker===actor.id)
    .map(issue=>{
      const contact=issue.referrals.at(-1);
      return {...issue,overdue:issue.status==="assigned" && (contact?.deadline ?? 0)<=now};
    });
  return rows.sort((a,b)=>a.opened.stamp.when-b.opened.stamp.when || a.id.localeCompare(b.id));
}
export function incidentFingerprint(issue:Incident):string {
  return digest({assignment:issue.assignment,opened:issue.opened,referrals:issue.referrals,
    comments:issue.comments,resolution:issue.resolution});
}
