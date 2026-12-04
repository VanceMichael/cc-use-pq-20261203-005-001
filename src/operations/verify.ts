import { checkIntakeRows } from "../frame/import_receipts.js";
import { currentDistrictTargets } from "../frame/handover.js";
import { digest } from "../core/values.js";
import { targetReturns } from "../field/returns.js";
import type { FieldReturn } from "../field/returns.js";
import type { Campaign } from "../frame/directory.js";
import type { Book } from "../store/book.js";

export interface Finding {
  campaign:string;
  subject:string;
  code:string;
}
function verifyFrame(campaign:Campaign):boolean {
  return !campaign.sealed || campaign.sealed.digest===digest({
    id:campaign.id,districts:campaign.districts,targets:campaign.targets});
}
export function verifyBook(state:Book):Finding[] {
  const output:Finding[]=[];
  const shifts=Object.values(state.roster.shifts);
  const assignments=Object.values(state.roster.assignments);
  const packets=Object.values(state.roster.packets);
  const returns=Object.values(state.records.entries);
  const decisions=Object.values(state.review.decisions);
  const closures=Object.values(state.publications.closures);
  function flag(ok:unknown,campaign:string,subject:string,code:string):void {
    if (!ok) {
      output.push({campaign,subject,code});
    }
  }
  for (const campaign of Object.values(state.directory.campaigns)) {
    const id=campaign.id;
    flag(verifyFrame(campaign),id,id,"FRAME_HASH");
    for (const issue of checkIntakeRows(campaign,state.intakes)) {
      output.push({campaign:id,subject:issue.id,code:issue.problem});
    }
    for (const target of Object.values(campaign.targets)) {
      flag(campaign.districts[target.district],id,target.id,"TARGET_DISTRICT");
      // 当前有效派工（未撤回、未随交接转出）每对象至多一条；
      // 交接转出的原区派工作为历史保留，不参与重叠判定。
      const liveAssigned=assignments.filter(x=>x.campaign===id && x.target===target.id &&
        !x.withdrawn && !x.transferred);
      flag(liveAssigned.length<=1,id,target.id,"ASSIGNMENT_OVERLAP");
      const allTask=assignments.filter(x=>x.campaign===id && x.target===target.id);
      const results=targetReturns(state.records,id,target.id);
      // 跨区交接后，原区阶段与接管区阶段的候选回执可以并存；
      // 同一授权阶段内待审/生效回执仍至多一条。
      const eraGroups=new Map<string,FieldReturn[]>();
      for (const row of results) {
        const key=row.handover ? "ho:"+row.handover+":"+row.district : "plain:"+row.district;
        const group=eraGroups.get(key) ?? [];
        group.push(row);
        eraGroups.set(key,group);
      }
      for (const group of eraGroups.values()) {
        const active=group.filter(x=>x.status==="accepted" || x.status==="pending");
        flag(active.length<=1,id,target.id,"RETURN_OVERLAP");
      }
      for (const task of allTask.filter(x=>x.completed)) {
        const linked=results.filter(x=>x.assignment===task.id && x.status==="accepted");
        flag(linked.length===1,id,task.id,"COMPLETE_WITHOUT_ACCEPT");
      }
    }
    for (const shift of shifts.filter(x=>x.campaign===id)) {
      const load=assignments.filter(x=>x.shift===shift.id && !x.withdrawn);
      flag(load.length<=shift.capacity,id,shift.id,"OVER_CAPACITY");
      flag(load.every(x=>x.worker===shift.worker && x.district===shift.district && x.campaign===id),id,shift.id,"SHIFT_SCOPE");
    }
  }
  for (const packet of packets) {
    const {digest:hash,...terms}=packet;
    flag(hash===digest(terms),packet.campaign,packet.id,"PACKET_HASH");
    flag(state.directory.campaigns[packet.campaign]?.sealed?.digest===packet.frame,
      packet.campaign,packet.id,"PACKET_FRAME");
    flag(state.forms.versions[packet.schema]?.campaign===packet.campaign,packet.campaign,packet.id,"PACKET_FORM");
    for (const row of packet.entries) {
      const task=state.roster.assignments[row.assignment];
      flag(task?.target===row.target && task.campaign===packet.campaign &&
        task.shift===packet.shift && task.worker===packet.worker,packet.campaign,packet.id,"PACKET_ASSIGNMENT");
    }
  }
  for (const row of returns) {
    const {hash,status,...terms}=row;
    flag(hash===digest(terms),row.campaign,row.id,"RETURN_HASH");
    const packet=state.roster.packets[row.packet];
    flag(packet?.entries.some(x=>x.target===row.target && x.assignment===row.assignment) &&
      packet.worker===row.agent,row.campaign,row.id,"RETURN_PACKET");
    if (status==="accepted" || status==="returned") {
      const votes=decisions.filter(x=>x.submission===row.id);
      flag(votes.length===1 && votes[0]?.submissionHash===hash &&
        votes[0].result===(status==="accepted" ? "accept" : "send-back"),row.campaign,row.id,"RETURN_REVIEW");
    }
    if (row.replaces) {
      const parent=state.records.entries[row.replaces];
      flag(parent?.target===row.target && parent.assignment===row.assignment &&
        parent.status==="returned",row.campaign,row.id,"RETURN_PREDECESSOR");
    }
  }
  for (const decision of decisions) {
    const {hash,...terms}=decision;
    flag(hash===digest(terms) && state.records.entries[decision.submission]?.hash===decision.submissionHash,
      decision.campaign,decision.id,"DECISION_LINK");
  }
  for (const closure of closures) {
    const {hash,...terms}=closure;
    flag(hash===digest(terms),closure.campaign,closure.id,"CLOSURE_HASH");
    const closureCampaign=state.directory.campaigns[closure.campaign];
    flag(closureCampaign?.sealed?.digest===closure.frame,
      closure.campaign,closure.id,"CLOSURE_FRAME");
    if (closureCampaign && closureCampaign.districts[closure.district]) {
      const expected=currentDistrictTargets(state.handovers,closureCampaign,closure.district).map(item=>item.id);
      flag(expected.join(",")===closure.coverage.map(item=>item.target).join(","),
        closure.campaign,closure.id,"CLOSURE_SCOPE");
    }
    for (const item of closure.coverage) {
      flag(state.records.entries[item.submission]?.hash===item.returnHash &&
        state.review.decisions[item.decision]?.hash===item.reviewHash,closure.campaign,closure.id,"CLOSURE_LINK");
    }
  }
  const handoverGroups=new Map<string,typeof state.handovers.items[string][]>();
  for (const handover of Object.values(state.handovers.items)) {
    const {digest:hash,...terms}=handover;
    flag(hash===digest(terms),handover.campaign,handover.id,"HANDOVER_HASH");
    const campaign=state.directory.campaigns[handover.campaign];
    flag(Boolean(campaign),handover.campaign,handover.id,"HANDOVER_CAMPAIGN");
    if (!campaign) {
      continue;
    }
    const target=campaign.targets[handover.target];
    flag(Boolean(target),handover.campaign,handover.id,"HANDOVER_TARGET");
    flag(handover.fromDistrict===target?.district,handover.campaign,handover.id,"HANDOVER_ORIGIN");
    flag(Boolean(campaign.districts[handover.fromDistrict]) &&
      Boolean(campaign.districts[handover.toDistrict]) &&
      handover.fromDistrict!==handover.toDistrict,handover.campaign,handover.id,"HANDOVER_DISTRICT");
    if (handover.status==="handed") {
      flag(Boolean(handover.confirmed),handover.campaign,handover.id,"HANDOVER_CONFIRM");
      for (const task of assignments.filter(x=>x.campaign===handover.campaign && x.target===handover.target &&
        x.district===handover.fromDistrict && x.transferred)) {
        flag(task.transferred?.handover===handover.id && task.transferred.toDistrict===handover.toDistrict &&
          handover.confirmed?.at===task.transferred.mark.when,handover.campaign,task.id,"TRANSFER_LINK");
      }
    } else if (handover.status==="proposed") {
      flag(!handover.confirmed && !handover.settled,handover.campaign,handover.id,"HANDOVER_STATE");
    } else {
      flag(Boolean(handover.settled) && !handover.confirmed,handover.campaign,handover.id,"HANDOVER_STATE");
    }
    const groupKey=handover.campaign+"|"+handover.target;
    const group=handoverGroups.get(groupKey) ?? [];
    group.push(handover);
    handoverGroups.set(groupKey,group);
  }
  for (const group of handoverGroups.values()) {
    flag(group.filter(h=>h.status==="proposed").length<=1,group[0]!.campaign,group[0]!.target,"HANDOVER_DUPLICATE");
    flag(group.filter(h=>h.status==="handed").length<=1,group[0]!.campaign,group[0]!.target,"HANDOVER_DUPLICATE");
  }
  for (const selection of Object.values(state.selections.items)) {
    const {digest:hash,...terms}=selection;
    flag(hash===digest(terms),selection.campaign,selection.id,"SELECTION_HASH");
    const handover=state.handovers.items[selection.handover];
    flag(Boolean(handover) && handover?.campaign===selection.campaign && handover?.target===selection.target &&
      handover.status==="handed",selection.campaign,selection.id,"SELECTION_LINK");
    const entry=state.records.entries[selection.submission];
    flag(Boolean(entry) && entry?.campaign===selection.campaign && entry?.target===selection.target &&
      entry.hash===selection.submissionHash && entry.status==="accepted",
      selection.campaign,selection.id,"SELECTION_RETURN");
    const vote=decisions.find(item=>item.submission===selection.submission);
    flag(Boolean(vote) && vote?.result==="accept" && vote?.submissionHash===selection.submissionHash,
      selection.campaign,selection.id,"SELECTION_REVIEW");
  }
  for (const release of Object.values(state.publications.releases)) {
    const {hash,...terms}=release;
    flag(hash===digest(terms),release.campaign,release.id,"RELEASE_HASH");
    flag(release.districts.every(item=>state.publications.closures[item.closure]?.hash===item.digest),
      release.campaign,release.id,"RELEASE_LINK");
  }
  return output.sort((a,b)=>a.campaign.localeCompare(b.campaign) || a.subject.localeCompare(b.subject) || a.code.localeCompare(b.code));
}
