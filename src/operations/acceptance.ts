import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Actor } from "../core/values.js";
import { digest } from "../core/values.js";
import { BookStore } from "../store/book.js";
import { serve } from "../http/server.js";
import { verifyBook } from "./verify.js";
import { handoverAcceptance } from "./handover_acceptance.js";
import {
  actors, campaign, collected, demoCampaign, end, exceptional, firstForm, north,
  northShift, northTargets, origin, south, southShift, southTargets,
} from "./example.js";

interface ResponseValue {
  value?: unknown;
  code?: string;
  replayed?: boolean;
}
interface ReturnKeys {
  items: {id:string;hash:string}[];
}
export async function acceptance() {
  let clock=origin-60_000;
  const store=new BookStore(":memory:",()=>clock);
  const listener=serve(store);
  listener.listen(0,"127.0.0.1");
  try {
    await once(listener,"listening");
    const root="http://127.0.0.1:"+(listener.address() as AddressInfo).port;
    let serial=0;
    const headers=(actor:Actor)=>({
      "x-census-user":actor.id,"x-census-role":actor.role,"x-census-districts":actor.districts.join(","),
    });
    async function post<T>(command:string,actor:Actor,data:object,status=201,key="demo-"+ ++serial):Promise<T> {
      const reply=await fetch(root+"/commands",{
        method:"POST",headers:{...headers(actor),"content-type":"application/json"},
        body:JSON.stringify({key,command,data:{campaign,...data}}),signal:AbortSignal.timeout(4000),
      });
      const json=await reply.json() as ResponseValue;
      assert.equal(reply.status,status,JSON.stringify(json));
      return (reply.status===201 ? json.value : json) as T;
    }
    const {desk,northField,southField,reviewer,publisher}=actors;
    await post("campaign.open",desk,demoCampaign);
    await post("frame.import",desk,{id:"import-n",label:"北区现场清单",fromHash:digest("north"),district:north,rows:northTargets});
    await post("frame.import",desk,{id:"import-s",label:"南区现场清单",fromHash:digest("south"),district:south,rows:southTargets});
    await post("frame.seal",desk,{});
    await post("form.publish",desk,firstForm);
    await post("shift.create",desk,northShift);
    await post("shift.create",desk,southShift);
    await post("assignment.create",desk,{id:"a1",shift:northShift.id,target:"house"});
    await post("assignment.create",desk,{id:"a2",shift:northShift.id,target:"unit"});
    await post("assignment.create",desk,{id:"a3",shift:southShift.id,target:"village"});
    const n=await post<{packet:{id:string;digest:string}}>("packet.issue",northField,
      {id:"np",shift:northShift.id,forTime:origin,targets:["house","unit"]});
    const s=await post<{packet:{id:string;digest:string}}>("packet.issue",southField,
      {id:"sp",shift:southShift.id,forTime:origin,targets:["village"]});
    clock=origin+20;
    const malformed=await post<ResponseValue>("return.ingest",northField,{
      id:"mixed",packet:n.packet.id,packetHash:n.packet.digest,rows:[
        collected("home-r","house",clock,{areaSqm:700}),
        collected("unit-r","unit",clock,{areaSqm:900}),
      ],
    },400);
    assert.equal(malformed.code,"FORM_REQUIRED");
    const southPayload={
      id:"drop-s",packet:s.packet.id,packetHash:s.packet.digest,
      rows:[exceptional("v-r","village",clock,"outside-scope","现场无该类经营活动")],
    };
    const northPayload={
      id:"drop-n",packet:n.packet.id,packetHash:n.packet.digest,rows:[
        collected("home-r","house",clock,{areaSqm:700}),
        collected("unit-r","unit",clock,{areaSqm:900,workers:0}),
      ],
    };
    const received=await post<ReturnKeys>("return.ingest",northField,northPayload,201,"upload");
    const replay=await post<ResponseValue>("return.ingest",northField,northPayload,200,"upload");
    assert.equal(replay.replayed,true);
    const other=await post<ReturnKeys>("return.ingest",southField,southPayload);
    for(const [index,item] of received.items.entries()) {
      await post("review.decide",reviewer,{id:"review-n"+index,submission:item.id,hash:item.hash,
        result:"accept",reason:"已核对合成登记材料"});
    }
    const outside=other.items[0]!;
    const withoutProof=await post<ResponseValue>("review.decide",reviewer,{
      id:"review-s",submission:outside.id,hash:outside.hash,result:"accept",reason:"复核范围",
    },409);
    assert.equal(withoutProof.code,"OUTSIDE_EVIDENCE");
    await post("review.decide",reviewer,{
      id:"review-s",submission:outside.id,hash:outside.hash,result:"accept",reason:"已核对独立凭证",
      evidence:digest("范围审核凭证"),
    });
    clock=end;
    await post("district.close",desk,{id:"north-close",district:north});
    const beforeSouth=await post<ResponseValue>("release.publish",publisher,{id:"first",label:"首期"},404);
    assert.equal(beforeSouth.code,"MISSING");
    await post("district.close",desk,{id:"south-close",district:south});
    await post("release.publish",publisher,{id:"first",label:"首期"});
    const released=await fetch(root+"/campaigns/pilot/release/first",{headers:headers(publisher)});
    const published=await released.json() as {result:{totals:{count:number;outsideScope:number;sums:{areaSqm:number}}}};
    assert.equal(released.status,200);
    assert.equal(published.result.totals.count,3);
    assert.equal(published.result.totals.outsideScope,1);
    assert.equal(published.result.totals.sums.areaSqm,1600);
    const verified=await fetch(root+"/campaigns/pilot/release/first/verify",{headers:headers(reviewer)});
    assert.equal((await verified.json() as {result:{verified:boolean}}).result.verified,true);
    assert.deepEqual(verifyBook(store.read().state),[]);
    const handover=await handoverAcceptance();
    return {总对象:3,采集失败无部分入库:true,重试回执一致:true,范围外须独立复核:true,合计平方米:1600,发布可复核:true,...handover};
  } finally {
    await new Promise<void>(resolve=>listener.close(()=>resolve()));
    store.close();
  }
}
