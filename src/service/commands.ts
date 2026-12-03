import { code, inDistrict, list, mark, need, number, object, permission, present, time } from "../core/values.js";
import type { Actor } from "../core/values.js";
import { getCampaign, openCampaign, sealFrame } from "../frame/directory.js";
import { intake } from "../frame/import_receipts.js";
import { openIncident, claimIncident, addIncidentNote, resolveIncident, openForDistrict } from "../field/incidents.js";
import type { Campaign } from "../frame/directory.js";
import { applyBatch } from "../field/batches.js";
import { assign, assignmentAt, createShift, issuePacket, shiftAt, withdraw } from "../field/roster.js";
import { ingest, returnAt, targetReturns } from "../field/returns.js";
import { effectiveForm, publishForm } from "../forms/schema.js";
import { decide, discardPending } from "../review/decisions.js";
import { incidentClosureEvidence } from "../operations/monitor.js";
import { closeDistrict, ensureWritable, publish } from "../release/publication.js";
import type { ActionResult, Book, Change } from "../store/book.js";
import type { BookStore } from "../store/book.js";

interface RequestContext {
  state: Book;
  actor: Actor;
  at: number;
  data: Record<string,unknown>;
}
type Handler = (context: RequestContext) => ActionResult;

function scoped(c:RequestContext):Campaign {
  return getCampaign(c.state.directory,c.data.campaign);
}
function action(campaign:string, district:string, subject:string, value:unknown):ActionResult {
  return {value,event:{campaign,district,subject}};
}
const commands: Record<string,Handler> = {
  "campaign.open"(c) {
    permission(c.actor,"coordinator");
    const requested=list(c.data.districts,"调查区",row=>code(object(row,"调查区").id),1,150);
    for (const district of requested) {
      inDistrict(c.actor,district);
    }
    const current=openCampaign(c.state.directory,c.data,mark(c.actor,c.at));
    return action(current.id,"",current.id,current);
  },
  "frame.import"(c) {
    permission(c.actor,"coordinator");
    const campaign=scoped(c);
    const district=code(c.data.district,"调查区");
    inDistrict(c.actor,district);
    const receipt=intake(c.state.intakes,campaign,c.data,c.actor,mark(c.actor,c.at));
    return action(campaign.id,district,receipt.id,receipt);
  },
  "frame.seal"(c) {
    permission(c.actor,"coordinator");
    const campaign=scoped(c);
    for (const district of Object.keys(campaign.districts)) {
      inDistrict(c.actor,district);
    }
    return action(campaign.id,"",campaign.id,sealFrame(campaign,mark(c.actor,c.at)));
  },
  "form.publish"(c) {
    permission(c.actor,"coordinator");
    const campaign=scoped(c);
    for (const district of Object.keys(campaign.districts)) {
      inDistrict(c.actor,district);
    }
    const form=publishForm(c.state.forms,campaign,c.data,mark(c.actor,c.at));
    return action(campaign.id,"",form.id,form);
  },
  "shift.create"(c) {
    const campaign=scoped(c);
    ensureWritable(c.state.publications,campaign,code(c.data.district));
    const shift=createShift(c.state.roster,campaign,c.data,c.actor,mark(c.actor,c.at));
    return action(campaign.id,shift.district,shift.id,shift);
  },
  "assignment.create"(c) {
    const campaign=scoped(c);
    const shift=shiftAt(c.state.roster,c.data.shift,campaign);
    ensureWritable(c.state.publications,campaign,shift.district);
    const task=assign(c.state.roster,campaign,c.data,c.actor,mark(c.actor,c.at));
    return action(campaign.id,task.district,task.target,task);
  },
  "assignment.batch"(c) {
    return applyBatch(c.state,c.actor,c.data,c.at);
  },
  "assignment.withdraw"(c) {
    permission(c.actor,"coordinator");
    const campaign=scoped(c);
    const task=assignmentAt(c.state.roster,campaign,c.data.assignment);
    inDistrict(c.actor,task.district);
    ensureWritable(c.state.publications,campaign,task.district);
    const records=targetReturns(c.state.records,campaign.id,task.target);
    need(!records.some(row=>row.status==="pending" && row.assignment===task.id),
      "RETURN_PENDING","应先办理该任务上的待审核回执");
    withdraw(c.state.roster,campaign,c.data,c.actor,mark(c.actor,c.at));
    return action(campaign.id,task.district,task.target,task);
  },
  "packet.issue"(c) {
    const campaign=scoped(c);
    const shift=shiftAt(c.state.roster,c.data.shift,campaign);
    ensureWritable(c.state.publications,campaign,shift.district);
    const forTime=time(c.data.forTime,"领包适用时刻");
    need(forTime>=Math.max(c.at,shift.start) && forTime<shift.end,"PACKET_TIME","适用时刻需在本班的未来时间");
    const form=effectiveForm(c.state.forms,campaign,forTime);
    const packet=issuePacket(c.state.roster,campaign,form.id,c.data,c.actor,mark(c.actor,c.at));
    const tasks=packet.entries.map(entry=>{
      const target=present(campaign.targets[entry.target],"调查对象");
      return {id:target.id,kind:target.kind,sector:target.sector,locator:target.locator};
    });
    return action(campaign.id,packet.district,packet.id,{packet,form,tasks});
  },
  "return.ingest"(c) {
    const campaign=scoped(c);
    const packet=present(c.state.roster.packets[code(c.data.packet)],"登记包");
    ensureWritable(c.state.publications,campaign,packet.district);
    const received=ingest(c.state.records,c.state.roster,c.state.forms,campaign,c.data,c.actor,mark(c.actor,c.at));
    const items=received.returns.map(id=> {
      const row=present(c.state.records.entries[id],"回执");
      return {id,hash:row.hash,target:row.target};
    });
    return action(campaign.id,packet.district,received.id,{delivery:received,items});
  },
  "return.withdraw"(c) {
    permission(c.actor,"enumerator");
    const campaign=scoped(c);
    const row=returnAt(c.state.records,campaign,c.data.submission);
    inDistrict(c.actor,row.district);
    need(row.agent===c.actor.id,"RETURN_SCOPE","只能撤回本人待审回执",403);
    ensureWritable(c.state.publications,campaign,row.district);
    return action(campaign.id,row.district,row.target,discardPending(c.state.records,campaign,row.id));
  },
  "review.decide"(c) {
    const campaign=scoped(c);
    const row=returnAt(c.state.records,campaign,c.data.submission);
    ensureWritable(c.state.publications,campaign,row.district);
    const decision=decide(c.state.review,c.state.records,c.state.roster,campaign,c.data,c.actor,mark(c.actor,c.at));
    return action(campaign.id,row.district,row.target,decision);
  },
  "incident.open"(c) {
    const campaign=scoped(c);
    const issue=openIncident(c.state.incidents,c.state.roster,campaign,c.data,c.actor,mark(c.actor,c.at));
    ensureWritable(c.state.publications,campaign,issue.district);
    return action(campaign.id,issue.district,issue.id,issue);
  },
  "incident.claim"(c) {
    const campaign=scoped(c);
    const issue=claimIncident(c.state.incidents,campaign,c.data,c.actor,mark(c.actor,c.at));
    ensureWritable(c.state.publications,campaign,issue.district);
    return action(campaign.id,issue.district,issue.id,issue);
  },
  "incident.note"(c) {
    const campaign=scoped(c);
    const issue=addIncidentNote(c.state.incidents,c.state.roster,campaign,c.data,c.actor,mark(c.actor,c.at));
    ensureWritable(c.state.publications,campaign,issue.district);
    return action(campaign.id,issue.district,issue.id,issue);
  },
  "incident.resolve"(c) {
    const campaign=scoped(c);
    const issue=resolveIncident(c.state.incidents,campaign,c.data,c.actor,mark(c.actor,c.at));
    ensureWritable(c.state.publications,campaign,issue.district);
    return action(campaign.id,issue.district,issue.id,issue);
  },
  "district.close"(c) {
    const campaign=scoped(c);
    permission(c.actor,"coordinator");
    const district=code(c.data.district);
    inDistrict(c.actor,district);
    need(!openForDistrict(c.state.incidents,campaign.id,district).length,"OPEN_INCIDENT","区域仍有待处理现场异常");
    const closure=closeDistrict(c.state.publications,campaign,c.state.records,c.state.review,c.data,c.actor,mark(c.actor,c.at),
      incidentClosureEvidence(c.state,campaign,district));
    return action(campaign.id,closure.district,closure.id,{id:closure.id,hash:closure.hash,totals:closure.totals});
  },
  "release.publish"(c) {
    const campaign=scoped(c);
    const result=publish(c.state.publications,campaign,c.data,c.actor,mark(c.actor,c.at));
    return action(campaign.id,"",result.id,result);
  },
};
export function runCommand(store:BookStore,actor:Actor,input:unknown) {
  const request=object(input,"请求");
  need(typeof request.command==="string" && Object.hasOwn(commands,request.command),
    "COMMAND","未知办理操作",400);
  const command=request.command;
  const handler=present(commands[command],"办理操作");
  const data=object(request.data,"办理数据");
  const change:Change={command,data,actor,key:code(request.key,"请求编号"),
    expected:request.expected===undefined ? undefined : number(request.expected,"序号",0,Number.MAX_SAFE_INTEGER)};
  return store.apply(change,(state,at)=>handler({state,at,actor,data}));
}
