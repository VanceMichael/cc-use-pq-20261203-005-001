import { BookStore } from "../src/store/book.js";
import { runCommand } from "../src/service/commands.js";
import { digest } from "../src/core/values.js";
import type { Actor } from "../src/core/values.js";
import {
  actors,campaign,collected,demoCampaign,firstForm,north,northShift,northTargets,origin,
  south,southShift,southTargets,
} from "../src/operations/example.js";
import type { Packet } from "../src/field/roster.js";
import type { FieldReturn } from "../src/field/returns.js";

export function scenario(path=":memory:") {
  let clock=origin-500;
  let sequence=0;
  const db=new BookStore(path,()=>clock);
  const {desk,northField,southField,reviewer}=actors;
  function act<T=unknown>(command:string,actor:Actor,data:object,key="k-"+ ++sequence,expected?:number){
    const out=runCommand(db,actor,{command,data:{campaign,...data},key,expected});
    return {...out,value:out.value as T};
  }
  function intake(district:string,rows:object[],id="i-"+district) {
    return act("frame.import",desk,{id,label:"原始清查名录",fromHash:digest(rows),district,rows});
  }
  function prep() {
    act("campaign.open",desk,demoCampaign);
    intake(north,northTargets);
    intake(south,southTargets);
    act("frame.seal",desk,{});
    act("form.publish",desk,firstForm);
    act("shift.create",desk,northShift);
    act("shift.create",desk,southShift);
  }
  function assign() {
    act("assignment.create",desk,{id:"a1",shift:northShift.id,target:"house"});
    act("assignment.create",desk,{id:"a2",shift:northShift.id,target:"unit"});
    act("assignment.create",desk,{id:"a3",shift:southShift.id,target:"village"});
  }
  function packet(id:string,actor:Actor,shift:string,targets:string[],forTime=origin) {
    return act<{packet:Packet}>("packet.issue",actor,{id,shift,targets,forTime}).value.packet;
  }
  function issue() {
    return {
      n:packet("p1",northField,northShift.id,["house","unit"]),
      s:packet("p2",southField,southShift.id,["village"]),
    };
  }
  function upload(id:string,actor:Actor,p:Packet,rows:object[],key?:string) {
    return act<{items:{id:string;hash:string;target:string}[]}>("return.ingest",actor,
      {id,packet:p.id,packetHash:p.digest,rows},key);
  }
  function basicReturns() {
    prep();
    assign();
    const packets=issue();
    clock=origin+70;
    const north=upload("d1",northField,packets.n,
      [collected("r1","house",clock,{areaSqm:200,headCount:0}),collected("r2","unit",clock,{areaSqm:701,workers:8})]);
    const south=upload("d2",southField,packets.s,[collected("r3","village",clock,{areaSqm:1,workers:1})]);
    return {packets,north,south};
  }
  function review(id:string,entry:string,result:"accept"|"send-back",extras:object={}) {
    const original=db.read().state.records.entries[entry] as FieldReturn;
    return act("review.decide",reviewer,{id,submission:entry,hash:original.hash,result,reason:"核对记录",...extras});
  }
  return {db,act,intake,prep,assign,issue,packet,upload,basicReturns,review,
    clock:(value:number)=>{clock=value;}};
}
