import test from "node:test";
import { strict as assert } from "node:assert";
import { digest } from "../src/core/values.js";
import { actors,byKind,campaign,collected,end,exceptional,north,northShift,origin } from "../src/operations/example.js";
import { districtStatus,formView,reviewQueue,targetHistory } from "../src/service/queries.js";
import { monitoring } from "../src/operations/monitor.js";
import { dailyReview } from "../src/review/daily_report.js";
import { verifyBook } from "../src/operations/verify.js";
import { scenario } from "./setup.js";

const {desk,northField,southField,reviewer}=actors;

test("表生效切换以采集时刻核对，混合旧表上传整体拒绝",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.prep();
  s.assign();
  const pivot=origin+500;
  s.act("form.publish",desk,{id:"v2",effectiveAt:pivot,byKind:{
    ...byKind,enterprise:byKind.enterprise.map(x=>x.metric==="workers"?{...x,min:1}:x),
  }});
  const {n}=s.issue();
  assert.equal(n.schema,"v1");
  s.clock(pivot+500);
  const first=collected("one","house",pivot-1,{areaSqm:50});
  const after=collected("two","unit",pivot,{areaSqm:300,workers:0});
  assert.throws(()=>s.upload("mixed",northField,n,[first,after]),{code:"FORM_STALE"});
  assert.deepEqual(s.db.read().state.records.entries,{});
  s.upload("valid-old",northField,n,[first]);
  const fresh=s.packet("new-p",northField,northShift.id,["unit"],pivot+500);
  assert.equal(fresh.schema,"v2");
  assert.throws(()=>s.upload("range",northField,fresh,[{...after,observed:pivot+500}]),{code:"INPUT"});
  assert.equal(formView(s.db,desk,campaign,"enterprise",pivot-1).id,"v1");
  assert.equal(formView(s.db,desk,campaign,"enterprise",pivot).metrics.find(x=>x.metric==="workers")?.min,1);
  s.upload("new",northField,fresh,[{...after,observed:pivot+500,answers:{areaSqm:300,workers:1}}]);
  assert.equal(s.db.read().state.records.entries.two?.schema,"v2");
});

test("先退回再复访，原条目与旧审核可查，新行需对应原摘要",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  const {packets}=s.basicReturns();
  s.review("send","r1","send-back");
  assert.equal(monitoring(s.db,campaign,north,desk).counts.revisit,1);
  const original=targetHistory(s.db,reviewer,campaign,"house").items[0]!;
  assert.equal(original.decision?.result,"send-back");
  assert.equal(original.entry.answers.areaSqm,200);
  s.clock(origin+80);
  const plain=collected("corrected","house",origin+80,{areaSqm:901});
  assert.throws(()=>s.upload("no-link",northField,packets.n,[plain]),{code:"REPLACEMENT_REQUIRED"});
  assert.throws(()=>s.upload("wrong-link",northField,packets.n,[{...plain,replaces:"r2"}]),{code:"REPLACEMENT_SCOPE"});
  s.upload("replacement",northField,packets.n,[{...plain,replaces:"r1"}]);
  assert.throws(()=>s.review("stale","corrected","accept",{hash:original.entry.hash}),{code:"RETURN_HASH"});
  s.review("current","corrected","accept");
  const items=targetHistory(s.db,reviewer,campaign,"house").items;
  assert.equal(items[0]?.entry.status,"returned");
  assert.equal(items[1]?.entry.replaces,"r1");
  assert.equal(items[1]?.entry.status,"accepted");
  assert.equal(districtStatus(s.db,desk,campaign,north).covered,1);
  assert.deepEqual(verifyBook(s.db.read().state),[]);
});

test("离线包在期后宽限可上传，但撤回派工不会因晚到而复生",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.prep();
  s.assign();
  const {n}=s.issue();
  s.clock(origin+200);
  s.act("assignment.withdraw",desk,{assignment:"a2",reason:"人员离队"});
  s.clock(end+500);
  const row=collected("old","unit",origin+20,{areaSqm:10,workers:8});
  assert.throws(()=>s.upload("stale",northField,n,[row]),{code:"ASSIGN_CLOSED"});
  const live=collected("within","house",end-1,{areaSqm:50});
  s.upload("valid",northField,n,[live]);
  assert.equal(s.db.read().state.records.entries.within?.observed,end-1);
  assert.throws(()=>s.upload("future",northField,n,[{...live,id:"future-r",observed:end+501}]),
    {code:"FUTURE_OBSERVATION"});
  assert.throws(()=>s.upload("out",northField,n,[{...row,observed:end}]),{code:"REGISTRY_WINDOW"});
  s.clock(end+2*86400_000);
  assert.throws(()=>s.upload("expired",northField,n,[row]),{code:"UPLOAD_EXPIRED"});
});

test("无调查结果不允许附加零指标，范围外需要另外凭证",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.prep();
  s.assign();
  const {n}=s.issue();
  s.clock(origin+10);
  const data=exceptional("off","house",origin+10,"outside-scope","实际对象不在定义范围");
  assert.throws(()=>s.upload("wrong",northField,n,[{...data,answers:{headCount:0}}]),{code:"OUTCOME_ANSWERS"});
  s.upload("correct",northField,n,[data]);
  assert.throws(()=>s.review("same","off","accept",{evidence:data.evidence[0]}),{code:"REVIEW_EVIDENCE"});
  assert.throws(()=>s.review("missing","off","accept"),{code:"OUTSIDE_EVIDENCE"});
  const decision=s.review("outside","off","accept",{evidence:digest("独立复核")});
  assert.equal(decision.replayed,false);
  const report=dailyReview(s.db,reviewer,campaign,north,origin,end);
  assert.equal(report.collected,0);
  assert.equal(report.accepted,1);
  assert.equal(report.reviews,1);
  assert.equal(dailyReview(s.db,reviewer,campaign,north,origin,origin+10).reviews,0);
});

test("待审回执需先撤回才能撤销派工，回执及查询权限保留",t=>{
  const s=scenario();
  t.after(()=>s.db.close());
  s.basicReturns();
  assert.equal(reviewQueue(s.db,reviewer,campaign,north,50).count,2);
  assert.throws(()=>s.act("assignment.withdraw",desk,{assignment:"a1",reason:"收回"}),{code:"RETURN_PENDING"});
  assert.throws(()=>s.act("return.withdraw",southField,{submission:"r1"}),{code:"DISTRICT"});
  assert.throws(()=>targetHistory(s.db,southField,campaign,"house"),{code:"DISTRICT"});
  s.act("return.withdraw",northField,{submission:"r1"});
  s.act("assignment.withdraw",desk,{assignment:"a1",reason:"代理另行安排"});
  const queue=reviewQueue(s.db,reviewer,campaign,north,50);
  assert.deepEqual(queue.items.map(x=>x.id),["r2"]);
  const result=targetHistory(s.db,northField,campaign,"house");
  assert.equal(result.items[0]?.entry.status,"withdrawn");
  assert.throws(()=>s.review("too-late","r1","accept"),{code:"RETURN_STATE"});
});
