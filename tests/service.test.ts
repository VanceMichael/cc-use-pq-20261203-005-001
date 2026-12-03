import test from "node:test";
import { strict as assert } from "node:assert";
import { once } from "node:events";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { actors,campaign,collected,demoCampaign,north,northShift,origin } from "../src/operations/example.js";
import { BookStore } from "../src/store/book.js";
import { runCommand } from "../src/service/commands.js";
import { serve } from "../src/http/server.js";
import { acceptance } from "../src/operations/acceptance.js";
import { eventView } from "../src/service/queries.js";
import { verifyBook } from "../src/operations/verify.js";
import { scenario } from "./setup.js";

const {desk,northField,reviewer}=actors;

test("写重试始终读回原序号，修改参数和区域权限均需新请求",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  const one=s.act("campaign.open",desk,demoCampaign,"same",0);
  assert.equal(one.sequence,1);
  assert.equal(one.replayed,false);
  const replay=s.act("campaign.open",desk,demoCampaign,"same",0);
  assert.deepEqual(replay.value,one.value);
  assert.equal(replay.replayed,true);
  assert.throws(()=>s.act("campaign.open",desk,{...demoCampaign,label:"别的批次"},"same"),{code:"REPLAY_CONFLICT"});
  assert.throws(()=>s.act("campaign.open",{...desk,districts:[north]},demoCampaign,"same"),{code:"REPLAY_CONFLICT"});
  assert.throws(()=>s.act("campaign.open",desk,{...demoCampaign,id:"other"},"later",0),{code:"STALE_SEQUENCE"});
  assert.equal(s.db.read().sequence,1);
  assert.equal(s.db.read().state.directory.campaigns.other,undefined);
});

test("第二个数据库连接读到先保留的派工，重启后原请求仍可用于查询回执",t=>{
  const folder=mkdtempSync(join(tmpdir(),"field-census-"));
  const file=join(folder,"census.sqlite");
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const s=scenario(file);
  const other=new BookStore(file,()=>origin);
  s.prep();
  const first=s.act("assignment.create",desk,{id:"first",shift:northShift.id,target:"house"},"save");
  const attempted={command:"assignment.create",data:{campaign,id:"second",shift:northShift.id,target:"house"},key:"race"};
  assert.throws(()=>runCommand(other,desk,attempted),{code:"ALREADY_ASSIGNED"});
  assert.equal(other.read().sequence,first.sequence);
  assert.equal(other.read().state.roster.assignments.second,undefined);
  other.close();
  s.db.close();
  const resumed=new BookStore(file,()=>origin);
  t.after(()=>resumed.close());
  const got=runCommand(resumed,desk,{command:"assignment.create",
    data:{campaign,id:"first",shift:northShift.id,target:"house"},key:"save"});
  assert.equal(got.replayed,true);
  assert.equal(got.sequence,first.sequence);
  const log=eventView(resumed,reviewer,campaign,north,0,20);
  assert.equal(log.items.at(-1)?.subject,"house");
  assert.equal(log.items.at(-1)?.command,"assignment.create");
  assert.equal(log.next,first.sequence);
  assert.deepEqual(verifyBook(resumed.read().state),[]);
});

test("拒收后补正整个上传时可重用请求编号，真正提交后禁止改同一编号",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.prep();
  s.assign();
  const {n}=s.issue();
  s.clock(origin+6);
  const valid=collected("answer","house",origin+6,{areaSqm:300});
  const invalid=collected("unit","unit",origin+6,{areaSqm:20});
  assert.throws(()=>s.upload("sync",northField,n,[valid,invalid],"offline"),{code:"FORM_REQUIRED"});
  assert.equal(s.db.read().state.records.deliveries.sync,undefined);
  const corrected={...invalid,answers:{areaSqm:20,workers:0}};
  const sent=s.upload("sync",northField,n,[valid,corrected],"offline");
  assert.equal(sent.value.items.length,2);
  const replay=s.upload("sync",northField,n,[valid,corrected],"offline");
  assert.equal(replay.replayed,true);
  assert.deepEqual(replay.value,sent.value);
  assert.throws(()=>s.upload("sync",northField,n,[corrected,valid],"offline"),{code:"REPLAY_CONFLICT"});
});

test("HTTP 写入错误、区域读取和日志游标走真实服务",async t=>{
  const s=scenario();
  s.prep();
  s.assign();
  const server=serve(s.db);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    s.db.close();
  });
  const root="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  const auth={"x-census-user":desk.id,"x-census-role":desk.role,"x-census-districts":north};
  const health=await fetch(root+"/health");
  assert.equal((await health.json()).ok,true);
  const result=await fetch(root+"/campaigns/pilot/district/north",{headers:auth});
  assert.equal(result.status,200);
  assert.equal((await result.json()).total,2);
  const denied=await fetch(root+"/campaigns/pilot/district/south",{headers:auth});
  assert.equal(denied.status,403);
  const log=await fetch(root+"/campaigns/pilot/events?district=north&limit=2",{headers:auth});
  const next=(await log.json()).next;
  const paged=await fetch(root+"/campaigns/pilot/events?district=north&after="+next,{headers:auth});
  const records=(await paged.json()).items;
  assert.ok(records.every((record:{sequence:number})=>record.sequence>next));
  const bad=await fetch(root+"/commands",{method:"POST",headers:{...auth,"content-type":"application/json"},body:"{"});
  assert.equal(bad.status,400);
  assert.equal((await bad.json()).code,"JSON");
  const wrongType=await fetch(root+"/commands",{method:"POST",headers:auth,body:"hello"});
  assert.equal(wrongType.status,415);
});

test("HTTP 验收包含上传回滚、范围审核、重新发布拒绝前置及来源核验",async()=>{
  const result=await acceptance();
  assert.equal(result.总对象,3);
  assert.equal(result.采集失败无部分入库,true);
  assert.equal(result.重试回执一致,true);
  assert.equal(result.范围外须独立复核,true);
  assert.equal(result.合计平方米,1600);
  assert.equal(result.发布可复核,true);
});
