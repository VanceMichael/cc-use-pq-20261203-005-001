import test from "node:test";
import { strict as assert } from "node:assert";
import { digest } from "../src/core/values.js";
import { actors,campaign,demoCampaign,end,north,northShift,northTargets,origin,south,southTargets } from "../src/operations/example.js";
import { previewBatch,batchHistory } from "../src/field/batches.js";
import { monitoring,attendance } from "../src/operations/monitor.js";
import { verifyBook } from "../src/operations/verify.js";
import { taskQueue } from "../src/service/queries.js";
import { scenario } from "./setup.js";

const {desk,northField,southField,reviewer}=actors;

test("导入失败不占用凭单，完整导入后名录和源凭单都可回查",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.act("campaign.open",desk,demoCampaign);
  const badRows=[northTargets[0]!,{...northTargets[1],locator:northTargets[0]!.locator}];
  const before=s.db.read().sequence;
  assert.throws(()=>s.intake(north,badRows),{code:"LOCATOR_EXISTS"});
  const failed=s.db.read();
  assert.equal(failed.sequence,before);
  assert.deepEqual(failed.state.intakes,{});
  assert.deepEqual(failed.state.directory.campaigns.pilot?.targets,{});
  s.intake(north,northTargets);
  assert.throws(()=>s.intake(north,northTargets,"different-id"),{code:"INTAKE_REPEAT"});
  assert.throws(()=>s.act("frame.seal",desk,{}),{code:"EMPTY_DISTRICT"});
  s.intake(south,southTargets);
  s.act("frame.seal",desk,{});
  const read=s.db.read().state;
  assert.equal(read.intakes["i-north"]?.fromHash,digest(northTargets));
  assert.deepEqual(read.intakes["i-north"]?.targets,["house","unit"]);
  assert.throws(()=>s.intake(north,[{...northTargets[0],id:"late",locator:"新增地址"}],"late"),{code:"FRAME_SEALED"});
  assert.deepEqual(verifyBook(read),[]);
});

test("未覆盖区域的协调员不能创建批次或为其导入对象",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  const regional={...desk,districts:[north]};
  assert.throws(()=>s.act("campaign.open",regional,demoCampaign),{code:"DISTRICT"});
  s.act("campaign.open",desk,demoCampaign);
  assert.throws(()=>s.act("frame.import",regional,{
    id:"a",district:south,rows:southTargets,label:"区外",fromHash:digest("a"),
  }),{code:"DISTRICT"});
  assert.throws(()=>s.act("frame.import",desk,{
    id:"b",district:north,rows:southTargets,label:"不符",fromHash:digest("b"),
  }),{code:"INTAKE_SCOPE"});
  assert.equal(Object.keys(s.db.read().state.intakes).length,0);
});

test("批量派工预览看到最大容量，失去名额后不执行部分写入",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.prep();
  const data={campaign,district:north,rows:[
    {id:"draft1",target:"house",shift:northShift.id},
    {id:"draft2",target:"unit",shift:northShift.id},
  ]};
  const preliminary=previewBatch(s.db,desk,data);
  assert.equal(preliminary.canApply,true);
  s.act("assignment.create",desk,{id:"winner",target:"unit",shift:northShift.id});
  const state=s.db.read();
  assert.throws(()=>s.act("assignment.batch",desk,{id:"b1",hash:preliminary.hash,...data}),{code:"BATCH_CHANGED"});
  assert.equal(s.db.read().sequence,state.sequence);
  assert.equal(s.db.read().state.roster.assignments.draft1,undefined);
  const denied=previewBatch(s.db,desk,data);
  assert.deepEqual(denied.report.map(x=>[x.available,x.code]),[[true,undefined],[false,"ALREADY_ASSIGNED"]]);
  s.act("assignment.withdraw",desk,{assignment:"winner",reason:"计划改动"});
  const ready=previewBatch(s.db,desk,data);
  s.act("assignment.batch",desk,{id:"b1",hash:ready.hash,...data});
  const history=batchHistory(s.db,reviewer,campaign,north);
  assert.deepEqual(history.items[0]?.assignments,["draft1","draft2"]);
  assert.deepEqual(history.items[0]?.completed,[]);
  assert.deepEqual(verifyBook(s.db.read().state),[]);
});

test("同人冲突班次、跨区班次和错误领包都被拦下",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.prep();
  assert.throws(()=>s.act("shift.create",desk,{
    ...northShift,id:"extra",start:origin+1,
  }),{code:"SHIFT_OVERLAP"});
  assert.throws(()=>s.act("assignment.create",desk,{id:"wrong",target:"village",shift:northShift.id}),
    {code:"ASSIGN_WINDOW"});
  s.assign();
  assert.throws(()=>s.packet("wrong",southField,northShift.id,["house"]),{code:"DISTRICT"});
  assert.throws(()=>s.packet("extra",northField,northShift.id,["house","house"]),{code:"DUPLICATE"});
  assert.throws(()=>s.packet("extra",northField,northShift.id,["house"],end),{code:"PACKET_TIME"});
  assert.equal(taskQueue(s.db,northField,campaign).shifts[0]?.tasks.length,2);
  assert.equal(taskQueue(s.db,southField,campaign).shifts[0]?.tasks[0]?.target,"village");
});

test("工期概览区分预定、进行和到期，班次统计反映已撤回",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.prep();
  s.assign();
  const pre=monitoring(s.db,campaign,north,desk);
  assert.equal(pre.counts.scheduled,2);
  s.clock(origin);
  const live=monitoring(s.db,campaign,north,desk);
  assert.equal(live.counts["in-shift"],2);
  s.act("assignment.withdraw",desk,{assignment:"a2",reason:"安排别组走访"});
  const staffing=attendance(s.db,campaign,north,desk,origin,end);
  assert.equal(staffing.withdrawals,1);
  assert.equal(staffing.rows[0]?.retained,1);
  s.clock(end);
  const finished=monitoring(s.db,campaign,north,desk);
  assert.equal(finished.counts.expired,1);
  assert.equal(finished.counts.unassigned,1);
  assert.throws(()=>monitoring(s.db,campaign,north,southField),{code:"ROLE"});
});
