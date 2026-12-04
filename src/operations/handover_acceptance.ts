import { strict as assert } from "node:assert";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Actor } from "../core/values.js";
import { digest } from "../core/values.js";
import { BookStore } from "../store/book.js";
import { serve } from "../http/server.js";
import { verifyBook } from "./verify.js";
import { actors, byKind, end, origin, north, south } from "./example.js";

export const handoverCampaign = "ho";
const at = (offset: number) => origin + offset;

const hoDistricts = [
  { id: north, label: "北区示例" },
  { id: south, label: "南区示例" },
];
const hoNorthTargets = [
  { id: "gate", district: north, kind: "enterprise" as const, sector: "livestock" as const,
    locator: "北区入口路点-实际经营在南区" },
  { id: "stall", district: north, kind: "household" as const, sector: "crop" as const,
    locator: "北区路点-摊点" },
];
const hoSouthTargets = [
  { id: "market", district: south, kind: "committee" as const, sector: "support" as const,
    locator: "南区自有路点" },
];

interface PostReply<T> { status: number; code?: string; value: T; json: Record<string, unknown> }

/**
 * 归属更正交接的全链路 HTTP 验收：
 * 两区协调员分别发起/确认；未成立前南区不能派工；切换后旧包新访问被拒；
 * 切换前的北区晚到访问按实际采集时刻授权受理；两区候选并存时审核员选定唯一生效；
 * 两区封存与一次发布不重复计数；最终台账核验无发现。
 */
export async function handoverAcceptance(): Promise<Record<string, unknown>> {
  let clock = origin - 60_000;
  const store = new BookStore(":memory:", () => clock);
  const listener = serve(store);
  listener.listen(0, "127.0.0.1");
  try {
    await once(listener, "listening");
    const root = "http://127.0.0.1:" + (listener.address() as AddressInfo).port;
    let serial = 0;
    const headers = (actor: Actor) => ({
      "x-census-user": actor.id, "x-census-role": actor.role, "x-census-districts": actor.districts.join(","),
    });
    const northRunner: Actor = { id: "ho-run-n", role: "enumerator", districts: [north] };
    const southRunner: Actor = { id: "ho-run-s", role: "enumerator", districts: [south] };

    async function post<T>(command: string, actor: Actor, data: object, expected = 201): Promise<PostReply<T>> {
      const key = "ho-key-" + ++serial;
      const reply = await fetch(root + "/commands", {
        method: "POST", headers: { ...headers(actor), "content-type": "application/json" },
        body: JSON.stringify({ key, command, data: { campaign: handoverCampaign, ...data } }),
        signal: AbortSignal.timeout(4000),
      });
      const json = await reply.json() as Record<string, unknown>;
      assert.equal(reply.status, expected,
        JSON.stringify({ command, expected, got: reply.status, json }));
      return { status: reply.status, code: json.code as string | undefined, value: json.value as T, json };
    }
    async function getJson<T>(path: string, actor: Actor): Promise<{ status: number; body: T }> {
      const reply = await fetch(root + path, { headers: headers(actor), signal: AbortSignal.timeout(4000) });
      return { status: reply.status, body: await reply.json() as T };
    }
    const collectedRow = (id: string, target: string, observed: number, answers: Record<string, number>) => ({
      id, target, observed, outcome: "collected" as const, answers, evidence: [digest("ho-evidence-" + id)],
    });
    const ingest = async (id: string, actor: Actor, packet: { id: string; digest: string }, rows: object[], expected = 201) =>
      post<{ items: { id: string; hash: string }[] }>("return.ingest", actor,
        { id, packet: packet.id, packetHash: packet.digest, rows }, expected);
    const review = async (id: string, submission: string, hash: string) =>
      post("review.decide", actors.reviewer,
        { id, submission, hash, result: "accept", reason: "已核对合成登记材料与来源" });

    // ---- 批次、名录、冻结、表、班次、派工、旧离线包（登记开始前办妥）----
    await post("campaign.open", actors.desk, {
      id: handoverCampaign, label: "归属更正交接演练", opens: origin, closes: end, districts: hoDistricts,
    });
    await post("frame.import", actors.desk, {
      id: "ho-import-n", district: north, label: "北区现场清单", fromHash: digest("ho-north"), rows: hoNorthTargets,
    });
    await post("frame.import", actors.desk, {
      id: "ho-import-s", district: south, label: "南区现场清单", fromHash: digest("ho-south"), rows: hoSouthTargets,
    });
    await post("frame.seal", actors.desk, {});
    await post("form.publish", actors.desk, { id: "ho-v1", effectiveAt: origin, byKind });
    await post("shift.create", actors.northDesk, {
      id: "ho-shift-n", district: north, worker: northRunner.id, start: origin, end, capacity: 4,
    });
    await post("shift.create", actors.southDesk, {
      id: "ho-shift-s", district: south, worker: southRunner.id, start: origin, end, capacity: 4,
    });
    await post("assignment.create", actors.northDesk, { id: "ho-a-gate", shift: "ho-shift-n", target: "gate" });
    await post("assignment.create", actors.northDesk, { id: "ho-a-stall", shift: "ho-shift-n", target: "stall" });
    await post("assignment.create", actors.southDesk, { id: "ho-a-market", shift: "ho-shift-s", target: "market" });
    const northPacket = (await post<{ packet: { id: string; digest: string } }>("packet.issue", northRunner,
      { id: "ho-pn", shift: "ho-shift-n", forTime: origin, targets: ["gate", "stall"] })).value.packet;
    const marketPacket = (await post<{ packet: { id: string; digest: string } }>("packet.issue", southRunner,
      { id: "ho-ps-market", shift: "ho-shift-s", forTime: origin, targets: ["market"] })).value.packet;

    // ---- 发现归属错误：北区发起两笔更正 ----
    clock = at(1000);
    await post("handover.open", actors.northDesk, {
      id: "ho-h-gate", target: "gate", toDistrict: south,
      reason: "经营点入口在北区路点，实际经营地点应由南区登记",
    });
    await post("handover.open", actors.northDesk, {
      id: "ho-h-stall", target: "stall", toDistrict: south,
      reason: "摊点入口与定位均在交接边界另一侧，实际经营在南区",
    });

    // 交接未成立：南区协调员对仍属北区的对象没有办理权限；
    // 即便是两区协调员，用南区班次派给该对象也会被归属/班次窗口拦下。
    const prematureForbidden = await post("assignment.create", actors.southDesk,
      { id: "ho-a-gate-s-bad", shift: "ho-shift-s", target: "gate" }, 403);
    assert.equal(prematureForbidden.code, "DISTRICT");
    const premature = await post("assignment.create", actors.desk,
      { id: "ho-a-gate-s-bad2", shift: "ho-shift-s", target: "gate" }, 409);
    assert.equal(premature.code, "ASSIGN_WINDOW");

    // 北区待办仍按原归属展示在途派工与在办交接。
    const northMonitorBefore = await getJson<{
      counts: Record<string, number>;
      items: { id: string; state: string; handover?: { status: string } }[];
      handovers: { id: string; status: string }[];
    }>("/campaigns/ho/monitor/north", actors.northDesk);
    assert.equal(northMonitorBefore.status, 200);
    const gateBefore = northMonitorBefore.body.items.find(item => item.id === "gate");
    assert.equal(gateBefore?.state, "in-shift");
    assert.equal(gateBefore?.handover?.status, "proposed");
    assert.equal(northMonitorBefore.body.handovers.length, 2);

    // 只有接管区（南区协调员）能确认；北区协调员越权被拒。
    const northAcceptDenied = await post("handover.accept", actors.northDesk, { id: "ho-h-gate" }, 403);
    assert.equal(northAcceptDenied.code, "DISTRICT");

    // ---- 双方办完交接：南区确认，归属切换时刻 T=origin+1100 ----
    clock = at(1100);
    const acceptedGate = await post<{ id: string; status: string; confirmed?: { at: number } }>("handover.accept",
      actors.southDesk, { id: "ho-h-gate", note: "南区确认接手 gate" });
    assert.equal(acceptedGate.value.status, "handed");
    assert.equal(acceptedGate.value.confirmed?.at, clock);
    await post("handover.accept", actors.southDesk, { id: "ho-h-stall", note: "南区确认接手 stall" });

    // 切换后的访问不能再用北区旧包办理（采集时刻晚于切换时刻），整包不入库。
    clock = at(1200);
    const afterSwitch = await ingest("ho-drop-bad", northRunner, northPacket,
      [collectedRow("ho-bad-r", "gate", at(1200), { areaSqm: 10, workers: 1 })], 409);
    assert.equal(afterSwitch.status, 409);
    assert.equal(afterSwitch.code, "HANDOVER_AFTER_SWITCH");

    // 切换前已完成的 gate 访问晚到：按实际采集时刻（origin+500 < 切换点）由北区旧包受理。
    clock = at(1300);
    const gateLegacy = await ingest("ho-drop-n-gate", northRunner, northPacket,
      [collectedRow("ho-rn-gate", "gate", at(500), { areaSqm: 1200, workers: 6 })]);
    const rnGateHash = gateLegacy.value.items[0]!.hash;

    // 南区接手 gate 的新访问：新派工、新工作包。
    await post("assignment.create", actors.southDesk, { id: "ho-a-gate-s", shift: "ho-shift-s", target: "gate" });
    const gateSouthPacket = (await post<{ packet: { id: string; digest: string } }>("packet.issue", southRunner,
      { id: "ho-p-s-gate", shift: "ho-shift-s", forTime: at(1300), targets: ["gate"] })).value.packet;

    // 南区先接手 stall 并完成新访问。
    await post("assignment.create", actors.southDesk, { id: "ho-a-stall-s", shift: "ho-shift-s", target: "stall" });
    const stallSouthPacket = (await post<{ packet: { id: string; digest: string } }>("packet.issue", southRunner,
      { id: "ho-p-s-stall", shift: "ho-shift-s", forTime: at(1300), targets: ["stall"] })).value.packet;
    clock = at(1450);
    const stallSouth = await ingest("ho-drop-s-stall", southRunner, stallSouthPacket,
      [collectedRow("ho-rs-stall", "stall", at(1400), { areaSqm: 300 })]);
    const rsStallHash = stallSouth.value.items[0]!.hash;

    // 南区已访问 stall 之后，北区切换前的旧访晚到：作为并存候选受理，不覆盖南区回执。
    clock = at(1600);
    const stallLegacy = await ingest("ho-drop-n-stall", northRunner, northPacket,
      [collectedRow("ho-rn-stall", "stall", at(600), { areaSqm: 400, headCount: 12 })]);
    const rnStallHash = stallLegacy.value.items[0]!.hash;

    // 南区 gate 新访与南区自有 market 访问上传。
    const gateSouth = await ingest("ho-drop-s-gate", southRunner, gateSouthPacket,
      [collectedRow("ho-rs-gate", "gate", at(1400), { areaSqm: 980, workers: 4 })]);
    const rsGateHash = gateSouth.value.items[0]!.hash;
    const marketReply = await ingest("ho-drop-m", southRunner, marketPacket,
      [collectedRow("ho-rm", "market", at(1450), { areaSqm: 50, workers: 2 })]);
    const rmHash = marketReply.value.items[0]!.hash;

    // ---- 审核：五份回执分别在各自授权区通过 ----
    clock = at(1700);
    await review("ho-rv-n-gate", "ho-rn-gate", rnGateHash);
    await review("ho-rv-s-stall", "ho-rs-stall", rsStallHash);
    await review("ho-rv-n-stall", "ho-rn-stall", rnStallHash);
    await review("ho-rv-s-gate", "ho-rs-gate", rsGateHash);
    await review("ho-rv-m", "ho-rm", rmHash);

    // ---- 审核员看到两区来源并选定唯一生效一份 ----
    clock = at(1800);
    await post("handover.select", actors.reviewer, {
      id: "ho-sel-gate", target: "gate", submission: "ho-rs-gate", hash: rsGateHash,
      reason: "南区接管后的新访数据完整，选定为 gate 唯一生效登记",
    });
    await post("handover.select", actors.reviewer, {
      id: "ho-sel-stall", target: "stall", submission: "ho-rn-stall", hash: rnStallHash,
      reason: "北区切换前实地访问凭证齐全，交南区确认沿用为 stall 生效登记",
    });
    const northOnlyReviewer = { ...actors.reviewer, districts: [north] };
    const selectDenied = await post("handover.select", northOnlyReviewer, {
      id: "ho-sel-bad", target: "gate", submission: "ho-rn-gate", hash: rnGateHash, reason: "越区选定",
    }, 403);
    assert.equal(selectDenied.code, "DISTRICT");

    // 交接查询：南区看到两笔交接、各两份候选来源与当前选定。
    const handoverView = await getJson<{
      items: { id: string; status: string; candidates: unknown[]; selection?: { submission: string } }[];
    }>("/campaigns/ho/handovers/south", actors.southDesk);
    assert.equal(handoverView.status, 200);
    assert.equal(handoverView.body.items.length, 2);
    for (const item of handoverView.body.items) {
      assert.equal(item.candidates.length, 2, "两笔交接都应有南北两份候选");
    }
    const gateView = handoverView.body.items.find(item => item.id === "ho-h-gate")!;
    const stallView = handoverView.body.items.find(item => item.id === "ho-h-stall")!;
    assert.equal(gateView.selection?.submission, "ho-rs-gate");
    assert.equal(stallView.selection?.submission, "ho-rn-stall");
    const northHandoverView = await getJson<{ items: unknown[] }>("/campaigns/ho/handovers/north", actors.northDesk);
    assert.equal(northHandoverView.body.items.length, 2);

    // 同一对象号码在接管区仍可查全链。
    const stallHistory = await getJson<{
      ownership: { district: string; originalDistrict: string };
      handovers: unknown[]; items: unknown[];
    }>("/campaigns/ho/target/stall", actors.southDesk);
    assert.equal(stallHistory.status, 200);
    assert.equal(stallHistory.body.ownership.district, south);
    assert.equal(stallHistory.body.ownership.originalDistrict, north);
    assert.equal(stallHistory.body.handovers.length, 1);
    assert.equal(stallHistory.body.items.length, 2);

    // 两区待办/覆盖视图：北区当前归属集合为空但保留 transferred 追溯；南区覆盖 3 个对象。
    const northStatus = await getJson<{ total: number; originalTotal: number; covered: number; items: { id: string; status: string }[] }>(
      "/campaigns/ho/district/north", actors.northDesk);
    assert.equal(northStatus.body.total, 0);
    assert.equal(northStatus.body.originalTotal, 2);
    assert.equal(northStatus.body.covered, 0);
    assert.ok(northStatus.body.items.every(item => item.status === "transferred"));
    const southStatus = await getJson<{
      total: number; covered: number; missing: string[];
      items: { id: string; selectedSubmission?: string }[];
    }>("/campaigns/ho/district/south", actors.southDesk);
    assert.equal(southStatus.body.total, 3);
    assert.equal(southStatus.body.covered, 3);
    assert.deepEqual(southStatus.body.missing, []);
    assert.equal(southStatus.body.items.find(item => item.id === "gate")?.selectedSubmission, "ho-rs-gate");
    assert.equal(southStatus.body.items.find(item => item.id === "stall")?.selectedSubmission, "ho-rn-stall");

    const northMonitor = await getJson<{ counts: Record<string, number> }>("/campaigns/ho/monitor/north", actors.northDesk);
    assert.equal(northMonitor.body.counts.transferred, 2);
    const southMonitor = await getJson<{ counts: Record<string, number> }>("/campaigns/ho/monitor/south", actors.southDesk);
    assert.equal(southMonitor.body.counts.covered, 3);

    // ---- 登记期结束：两区分别封存，交接已全部办结，不再有 HANDOVER_PENDING ----
    clock = end;
    const northClose = await post<{ id: string; totals: { count: number } }>("district.close", actors.northDesk,
      { id: "ho-close-n", district: north });
    assert.equal(northClose.value.totals.count, 0);
    const southClose = await post<{ id: string; totals: { count: number; sums: Record<string, number> } }>("district.close",
      actors.southDesk, { id: "ho-close-s", district: south });
    assert.equal(southClose.value.totals.count, 3);
    assert.equal(southClose.value.totals.sums.areaSqm, 980 + 400 + 50);
    assert.equal(southClose.value.totals.sums.workers, 4 + 2);

    // 封存后不能再发起或确认交接，也不能重复封存。
    const closedHandover = await post("handover.open", actors.desk, {
      id: "ho-h-late", target: "market", toDistrict: north, reason: "封存后才发现",
    }, 409);
    assert.equal(closedHandover.code, "DISTRICT_CLOSED");
    const reclose = await post("district.close", actors.southDesk, { id: "ho-close-s-2", district: south }, 409);
    assert.equal(reclose.code, "DISTRICT_CLOSED");

    // ---- 一次发布：三个对象只计一次，选定值进入南区小计 ----
    const release = await post<{
      id: string; totals: { count: number; sums: Record<string, number> };
      districts: { district: string; totals: { count: number; sums: Record<string, number> } }[];
    }>("release.publish", actors.publisher, { id: "ho-release", label: "归属更正交接发布件" });
    assert.equal(release.value.totals.count, 3);
    assert.equal(release.value.totals.sums.areaSqm, 1430);
    const northDistrictTotal = release.value.districts.find(item => item.district === north)!;
    const southDistrictTotal = release.value.districts.find(item => item.district === south)!;
    assert.equal(northDistrictTotal.totals.count, 0);
    assert.equal(southDistrictTotal.totals.count, 3);
    assert.equal(southDistrictTotal.totals.sums.areaSqm, 1430);

    const verified = await getJson<{ result: { verified: boolean } }>(
      "/campaigns/ho/release/ho-release/verify", actors.reviewer);
    assert.equal(verified.body.result.verified, true);

    const findings = verifyBook(store.read().state);
    assert.deepEqual(findings, []);

    return {
      双方交接成立才切换: true,
      未成立前南区派工被拦: premature.code === "ASSIGN_WINDOW",
      越权确认被拒: northAcceptDenied.code === "DISTRICT",
      切换后旧包新访被拒: afterSwitch.code === "HANDOVER_AFTER_SWITCH",
      晚到旧访按访问时授权受理: gateLegacy.status === 201 && stallLegacy.status === 201,
      两区候选并存可查: handoverView.body.items.every(item => item.candidates.length === 2),
      审核员选定唯一生效: gateView.selection?.submission === "ho-rs-gate" && stallView.selection?.submission === "ho-rn-stall",
      两区封存不重复计数: release.value.totals.count === 3 && northDistrictTotal.totals.count === 0,
      发布面积合计: release.value.totals.sums.areaSqm ?? 0,
      发布可复核: verified.body.result.verified,
      台账核验无发现: findings.length === 0,
    };
  } finally {
    await new Promise<void>(resolve => listener.close(() => resolve()));
    store.close();
  }
}
