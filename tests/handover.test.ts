import test from "node:test";
import { strict as assert } from "node:assert";
import type { Actor } from "../src/core/values.js";
import { actors, campaign, collected, end, north, northShift, origin, south, southShift } from "../src/operations/example.js";
import { districtStatus, handoverList, handoverQuery, targetHistory } from "../src/service/queries.js";
import { monitoring } from "../src/operations/monitor.js";
import { verifyBook } from "../src/operations/verify.js";
import { handoverAcceptance } from "../src/operations/handover_acceptance.js";
import { exportRelease } from "../src/release/export.js";
import { scenario } from "./setup.js";

const { desk, northField, southField, reviewer, publisher, northDesk, southDesk } = actors;

/** 南区班次容量在示例里为 1 且 village 已占；交接后新派工使用同登记员之外的新班次。 */
function southAltShift(s: ReturnType<typeof scenario>): Actor {
  const runner: Actor = { id: "runner-s2", role: "enumerator", districts: [south] };
  s.act("shift.create", desk, { id: "shift-s2", district: south, worker: runner.id, start: origin, end, capacity: 4 });
  return runner;
}

test("归属更正须两区办理：未成立前南区不能接手，成立后同号可查且派工切换", t => {
  const s = scenario();
  t.after(() => s.db.close());
  s.prep();
  s.assign();
  const southAlt = southAltShift(s);
  s.clock(origin + 100);

  const opened = s.act<{ status: string; fromDistrict: string }>("handover.open", northDesk, {
    id: "h1", target: "house", toDistrict: south, reason: "入口在北区，实际经营在南区",
  });
  assert.equal(opened.value.status, "proposed");
  assert.equal(opened.value.fromDistrict, north);

  // 交接未成立：南区协调员对仍归北区的对象无权派工；北区协调员无权确认接管。
  assert.throws(() => s.act("assignment.create", southDesk,
    { id: "a4-bad", shift: southShift.id, target: "house" }), { code: "DISTRICT" });
  assert.throws(() => s.act("handover.accept", northDesk, { id: "h1" }), { code: "DISTRICT" });

  // 北区待办仍把 house 当作本区在办对象，并挂着在办交接。
  const northLive = monitoring(s.db, campaign, north, northDesk);
  const houseLive = northLive.items.find(item => item.id === "house");
  assert.equal(houseLive?.state, "in-shift");
  assert.equal(houseLive?.handover?.status, "proposed");
  assert.equal(northLive.handovers.length, 1);

  // 南区协调员确认后交接成立。
  s.clock(origin + 200);
  const accepted = s.act<{ status: string; confirmed?: { at: number } }>("handover.accept", southDesk, { id: "h1", note: "南区接手" });
  assert.equal(accepted.value.status, "handed");
  assert.equal(accepted.value.confirmed?.at, origin + 200);

  // 南区现在可以为同一对象派新工；旧北区派工标记转出但记录保留。
  const task = s.act<{ district: string }>("assignment.create", southDesk,
    { id: "a4", shift: "shift-s2", target: "house" }).value;
  assert.equal(task.district, south);
  const state = s.db.read().state;
  assert.equal(state.roster.assignments.a1?.transferred?.handover, "h1");
  assert.equal(state.roster.assignments.a1?.transferred?.mark.when, origin + 200);
  assert.deepEqual(verifyBook(state), []);

  // 同一对象号码在接管区可查全链，权限按交接双方开放。
  const history = targetHistory(s.db, southDesk, campaign, "house");
  assert.equal(history.target.id, "house");
  assert.equal(history.ownership.district, south);
  assert.equal(history.ownership.originalDistrict, north);
  assert.equal(history.handovers[0]?.id, "h1");
  assert.throws(() => handoverList(s.db, northField, campaign, north), { code: "ROLE" });
  assert.equal(handoverList(s.db, southDesk, campaign, south).items[0]?.id, "h1");
  void southAlt;

  // 两区视图都能说明最终归属与原始归属。
  const northStatus = districtStatus(s.db, northDesk, campaign, north);
  assert.equal(northStatus.total, 1); // 北区当前只剩 unit
  assert.equal(northStatus.originalTotal, 2);
  assert.equal(northStatus.items.find(item => item.id === "house")?.status, "transferred");
  assert.equal(northStatus.items.find(item => item.id === "house")?.effectiveDistrict, south);
  const southStatus = districtStatus(s.db, southDesk, campaign, south);
  assert.equal(southStatus.total, 2); // village + house
  assert.equal(southStatus.items.find(item => item.id === "house")?.effectiveDistrict, south);
  assert.equal(monitoring(s.db, campaign, north, desk).counts.transferred, 1);
});

test("切换前晚到旧访按访问时授权受理，切换后旧包被拒；审核选定唯一生效并只封存发布一次", t => {
  const s = scenario();
  t.after(() => s.db.close());
  s.prep();
  s.assign();
  const southAlt = southAltShift(s);
  const northHousePacket = s.packet("hn-house", northField, northShift.id, ["house"]);
  const northUnitPacket = s.packet("hn-unit", northField, northShift.id, ["unit"]);
  const southVillagePacket = s.packet("hs-village", southField, southShift.id, ["village"]);

  s.clock(origin + 50);
  s.act("handover.open", northDesk, { id: "h1", target: "house", toDistrict: south, reason: "归属更正" });
  s.clock(origin + 60);
  s.act("handover.accept", southDesk, { id: "h1" });

  // 切换时刻之后的访问走旧包：拒绝且整包不入库。
  s.clock(origin + 200);
  assert.throws(() => s.upload("bad-after", northField, northHousePacket,
    [collected("r-bad", "house", origin + 70, { areaSqm: 10, headCount: 0 })]),
    { code: "HANDOVER_AFTER_SWITCH" });
  assert.equal(s.db.read().state.records.entries["r-bad"], undefined);

  // 切换前（origin+40 < 切换点 origin+60）完成的访问晚到：受理为北区授权的候选。
  const late = s.upload("d-late-n", northField, northHousePacket,
    [collected("rN", "house", origin + 40, { areaSqm: 200, headCount: 0 })]);
  const rnHash = late.value.items[0]!.hash;
  assert.equal(s.db.read().state.records.entries.rN?.district, north);
  assert.equal(s.db.read().state.records.entries.rN?.handover, "h1");

  // 南区接手新访问（新班次、新登记员、新包）。
  s.act("assignment.create", southDesk, { id: "a4", shift: "shift-s2", target: "house" });
  const southHousePacket = s.packet("hs-house", southAlt, "shift-s2", ["house"], origin + 200);
  s.clock(origin + 210);
  const fresh = s.upload("d-late-s", southAlt, southHousePacket,
    [collected("rS", "house", origin + 205, { areaSqm: 300, headCount: 2 })]);
  const rsHash = fresh.value.items[0]!.hash;

  // 其余两个原生对象也完成登记，使两区都能封存。
  s.upload("d-unit", northField, northUnitPacket,
    [collected("rU", "unit", origin + 205, { areaSqm: 701, workers: 8 })]);
  s.upload("d-village", southField, southVillagePacket,
    [collected("rV", "village", origin + 205, { areaSqm: 1, workers: 1 })]);

  s.review("vN", "rN", "accept");
  s.review("vS", "rS", "accept");
  s.review("vU", "rU", "accept");
  s.review("vV", "rV", "accept");

  // 审核员看到两份候选；只有南区权限的审核员不能替南区选定。
  const view = handoverList(s.db, reviewer, campaign, south);
  const h1 = view.items.find(item => item.id === "h1")!;
  assert.equal(h1.candidates.length, 2);
  const detail = handoverQuery(s.db, reviewer, campaign, "h1");
  assert.equal(detail.mode, "detail");
  if (detail.mode === "detail") {
    assert.equal(detail.item.id, "h1");
    assert.equal(detail.item.candidates.length, 2);
  }
  assert.throws(() => handoverQuery(s.db, { ...southDesk, districts: ["east"] }, campaign, "h1"),
    { code: "DISTRICT" });
  assert.throws(() => s.act("handover.select", { ...reviewer, districts: [north] }, {
    id: "sel-bad", target: "house", submission: "rN", hash: rnHash, reason: "越区",
  }), { code: "DISTRICT" });

  // 先选定北区旧访沿用，再改选南区新访，最后改回旧访；最新选定为准。
  s.act("handover.select", reviewer, { id: "sel1", target: "house", submission: "rN", hash: rnHash, reason: "可沿用" });
  s.act("handover.select", reviewer, { id: "sel2", target: "house", submission: "rS", hash: rsHash, reason: "改用新访" });
  s.act("handover.select", reviewer, { id: "sel3", target: "house", submission: "rN", hash: rnHash, reason: "仍沿用旧访" });
  const afterSelect = handoverList(s.db, reviewer, campaign, south);
  assert.equal(afterSelect.items.find(item => item.id === "h1")?.selection?.submission, "rN");

  s.clock(end);
  const northClose = s.act<{ totals: { count: number } }>("district.close", desk, { id: "cn", district: north }).value;
  const southClose = s.act<{ totals: { count: number } }>("district.close", desk, { id: "cs", district: south }).value;
  assert.equal(northClose.totals.count, 1); // unit
  assert.equal(southClose.totals.count, 2); // house(选定 rN) + village
  const southClosure = s.db.read().state.publications.closures.cs!;
  const houseCoverage = southClosure.coverage.find(row => row.target === "house")!;
  assert.equal(houseCoverage.submission, "rN");
  assert.equal(houseCoverage.sourceDistrict, north);
  assert.equal(houseCoverage.selection, "sel3");
  assert.ok(!southClosure.coverage.some(row => row.submission === "rS"));

  const released = s.act<{ totals: { count: number; sums: Record<string, number> } }>("release.publish", publisher, { id: "p1", label: "交接发布" }).value;
  assert.equal(released.totals.count, 3);
  assert.equal(released.totals.sums.areaSqm, 701 + 200 + 1);
  assert.deepEqual(verifyBook(s.db.read().state), []);

  // 导出 CSV 的南区分组只含接管后的两个对象，沿用的北区旧值计入南区且零值保留。
  const exported = exportRelease(s.db.read().state.publications,
    s.db.read().state.directory.campaigns[campaign]!, "p1", publisher);
  const southCsvRow = exported.csv.split("\r\n").find(line => line.startsWith("district,south,"));
  assert.equal(southCsvRow, "district,south,2,2,0,0,0,201,2,0,1,1,1");

  // 篡改选定记录摘要必须被核验发现。
  const tampered = structuredClone(s.db.read().state);
  tampered.selections.items.sel3!.reason = "被篡改的选定说明";
  const findings = verifyBook(tampered);
  assert.ok(findings.some(f => f.code === "SELECTION_HASH" && f.subject === "sel3"));
});

test("在办交接阻止两区封存；拒绝后归属恢复，原区可正常封存发布", t => {
  const s = scenario();
  t.after(() => s.db.close());
  s.basicReturns();
  s.review("rv1", "r1", "accept");
  s.review("rv2", "r2", "accept");
  s.review("rv3", "r3", "accept");

  s.clock(origin + 100);
  s.act("handover.open", northDesk, { id: "h1", target: "house", toDistrict: south, reason: "待核实" });

  s.clock(end);
  assert.throws(() => s.act("district.close", desk, { id: "cn", district: north }), { code: "HANDOVER_PENDING" });
  assert.throws(() => s.act("district.close", desk, { id: "cs", district: south }), { code: "HANDOVER_PENDING" });

  // 南区拒绝：交接不成立，对象仍归北区。
  s.act("handover.reject", southDesk, { id: "h1", reason: "核实后经营点仍在北区" });
  assert.equal(s.db.read().state.handovers.items.h1?.status, "rejected");
  assert.equal(districtStatus(s.db, northDesk, campaign, north).total, 2);

  s.act("district.close", desk, { id: "cn", district: north });
  s.act("district.close", desk, { id: "cs", district: south });
  const released = s.act<{ totals: { count: number } }>("release.publish", publisher, { id: "p1", label: "拒绝后发布" }).value;
  assert.equal(released.totals.count, 3);
  assert.deepEqual(verifyBook(s.db.read().state), []);
});

test("撤回后可重新发起；别名命令与主命令等价；封存后更正被拒", t => {
  const s = scenario();
  t.after(() => s.db.close());
  s.prep();
  s.assign();
  s.clock(origin + 10);

  s.act("handover.open", northDesk, { id: "h1", target: "house", toDistrict: south, reason: "先发起" });
  s.act("handover.cancel", northDesk, { id: "h1", reason: "材料不齐撤回" });
  assert.equal(s.db.read().state.handovers.items.h1?.status, "cancelled");

  // 撤回后允许就同一对象重新发起并办结。
  s.act("handover.open", northDesk, { id: "h2", target: "house", toDistrict: south, reason: "重新更正" });
  s.act("handover.accept", southDesk, { id: "h2" });

  // 别名：ownership.correct（用 district 表达接管区）+ handover.confirm。
  s.act("ownership.correct", northDesk, { id: "h3", target: "unit", district: south, reason: "别名发起" });
  s.act("handover.confirm", southDesk, { id: "h3" });
  const state = s.db.read().state;
  assert.equal(state.handovers.items.h3?.status, "handed");
  assert.equal(state.roster.assignments.a2?.transferred?.handover, "h3");

  // 北区当前归属对象已清空，可先封存空覆盖；封存后再发起更正被封存守卫拒绝。
  s.clock(end);
  s.act("district.close", desk, { id: "cn-empty", district: north });
  assert.throws(() => s.act("handover.open", desk,
    { id: "h4", target: "village", toDistrict: north, reason: "封存后" }), { code: "DISTRICT_CLOSED" });
  assert.deepEqual(verifyBook(s.db.read().state), []);
});

test("别名命令与异名载荷键同样办理交接", t => {
  const s = scenario();
  t.after(() => s.db.close());
  s.prep();
  s.assign();

  // transfer.open + targetId/to 异名键，由原归属区（北区）协调员发起。
  const opened = s.act<{ id: string; status: string; toDistrict: string }>("transfer.open", northDesk, {
    id: "h9", targetId: "house", to: south, description: "异名载荷兼容",
  });
  assert.equal(opened.value.id, "h9");
  assert.equal(opened.value.status, "proposed");
  assert.equal(opened.value.toDistrict, south);

  // handover.complete 别名由接管区确认。
  const accepted = s.act<{ status: string }>("handover.complete", southDesk, { handoverId: "h9" });
  assert.equal(accepted.value.status, "handed");
  assert.equal(s.db.read().state.roster.assignments.a1?.transferred?.handover, "h9");

  // 未知命令仍然拒绝。
  assert.throws(() => s.act("nope.command", desk, {}), { code: "COMMAND" });
});

test("交接全链路 HTTP 验收脚本的各项判定全部成立", async t => {
  const summary = await handoverAcceptance();
  for (const [key, value] of Object.entries(summary)) {
    if (typeof value === "boolean") {
      assert.equal(value, true, key);
    }
  }
  assert.equal(summary["发布面积合计"], 1430);
});
