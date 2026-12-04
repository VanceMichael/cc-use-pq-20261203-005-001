# 农业现场登记台账

清查协调员导入分区名录、留存来源凭单和分配登记任务。登记员领取离线工作包，回来后上送现场回执。审核员按现场回执逐项核对，协调员处理未结的现场异常。登记期结束后按区封存，发布员汇总成可复核的发布件。

服务只读取本机台账。演示对象、地点、指标和凭证全部为合成数据。名录填写现场定位的代号即可，示例无需姓名、电话、身份证号或真实地理坐标。凭证只记录摘要，文件本体由登记单位保管。

## 运行

需要 Node.js 22.16 或以上版本。按锁文件准备开发依赖后，使用以下入口：

```sh
npm run build
npm test
npm run acceptance
PORT=3030 npm start -- ./field.sqlite
```

验收在本机临时服务中实际办理缺项退回、离线上送、审核、两个区域封存和汇总，并另有一套跨区归属更正交接验收（双方确认、晚到旧访、旧包切换拦截、双源选定、两区不重复计数）。正式服务只监听回环地址，参数可指定台账路径和端口，也支持通过 `PORT` 设置端口。SQLite 保存当前状态、写请求回执及操作编号。用 `node --disable-warning=ExperimentalWarning dist/src/cli.js verify ./field.sqlite` 可核对来源摘要和各阶段引用。生产高并发部署前要评估整体台账大小与一次提交时的读写开销。

## 本机服务契约

业务请求通过可信本机调用端发起。角色分为 `coordinator`、`enumerator`、`reviewer`、`publisher`。接入网关时由网关认证并设置 `X-Census-User`、`X-Census-Role`、`X-Census-Districts`，客户端原始同名头应被覆盖。`GET /health` 无需业务身份。

办理接口为 `POST /commands`，JSON 字段为 `command`、`data`、`key` 和可选的 `expected` 序号。重发相同请求号、相同数据和同一权限范围可读回原回执，换成不同业务请求要用新的号。每个成功写入占用一个全局递增序号，失败请求不占序号。

- `campaign.open` 输入批次编号、名称、登记起止时间和区划。随后 `frame.import` 以区域为单位登记 `id,district,label,fromHash,rows`，`rows` 每项带 `id,district,kind,sector,locator`。全部区域导入后，`frame.seal` 冻结名录。在新系统中所有对象号码都是批次内唯一号码。
- `form.publish` 为登记对象类型配置字段及版本生效时刻。对象类型为 `household`、`enterprise`、`committee`、`township`。指标为 `areaSqm`、`headCount`、`workers`。每条指标配置包含 `metric,label,min,max,required`，其中前者用于实际回传键名。
- `shift.create` 登记班次、区域、人员与上限。可通过 `assignment.create` 派工，或先 `POST /assignment-preview` 检查多对象和班次，再用预览的摘要执行 `assignment.batch`。撤回有待审核回执的派工前，应先处理原回执。
- `packet.issue` 以 `id,shift,forTime,targets` 领取离线工作包。`return.ingest` 以 `id,packet,packetHash,rows` 上传，任何一行不合法都不入库。行需有 `id,target,observed,outcome,evidence`，可报 `collected`、`absent`、`refused` 或 `outside-scope`。填报带 `answers`，未填报说明 `reason`。现场采集取该时刻生效的表，宽限到现场结束后两天。介于两个版本的离线采集分别使用相应工作包。
- `review.decide` 以 `id,submission,hash,result,reason` 接受或退回回执。认定范围外需附独立凭证摘要 `evidence`。同一派工的复访在新行填写 `replaces`，已退回旧回执可查看。
- `incident.open`、`incident.claim`、`incident.note`、`incident.resolve` 用于现场异常。接手有截止时间，未结案件阻止对应区域封存。提供手工处理说明，坐标或来访事实仍须由正常登记和审核提交。
- 归属更正交接处理“入口在甲区、实际经营在乙区”的清查归属错误。冻结名录中对象的 `district` 始终是原始清查归属且不改写，`handover.open` 由原归属区协调员以 `id,target,toDistrict,reason` 发起（`toDistrict` 也可用 `district` 表达），`handover.accept` 由接管区协调员以 `id` 确认；`handover.reject`（接管区）与 `handover.cancel`（原归属区）可终结在办交接。交接成立时刻是授权分界：成立前原区派工与工作包仍可追溯，成立时原区在途派工标记 `transferred`；南区在此之前不能派新工，之后才能用南区班次为同一对象派工、领新包。北区在切换前完成、切换后才传回的回执，只要采集时刻早于交接确认时刻，仍按原区工作包与班次授权受理，并在回执上记录所属交接；切换时刻之后的旧包行以 `HANDOVER_AFTER_SWITCH` 整包拒绝。跨交接的两区候选回执按授权阶段并存，晚到旧回执不会覆盖南区已有的访问。审核员用 `handover.select`（`id,target,submission,hash,reason`；也接受以 `handover` 单号定位）选定唯一一份已接受回执作为接管区封存覆盖；选定原区旧访即“确认沿用”，改选以最新选定为准。存在 `proposed` 交接时两区都不能封存；任一区域已封存后不能再发起或确认交接。封存覆盖按交接后的当前归属枚举对象，因此同一对象在一次发布中只计入接管区一次。命令别名 `ownership.correct`/`ownership.transfer`/`handover.create`、`handover.confirm`/`ownership.confirm`、`handover.decline`、`handover.withdraw`、`handover.choose`/`handover.adopt`/`coverage.select` 与主命令等价。
- 全区对象有接受回执、现场异常办结且登记期结束才可 `district.close`。所有区域封存后，`release.publish` 产生一次发布。小计保留各类访问结果和每个指标有效数，未采集以空白表示，实际零值保留为零。

查询以 `/campaigns/{campaign}` 开头。用 `/district/{district}`、`/monitor/{district}`、`/tasks`、`/review/{district}` 查看分区进度、临期待办和审核队列；`/district` 与 `/monitor` 的每个对象带 `originalDistrict`、`effectiveDistrict` 和交接摘要，原归属区对已转出对象报 `transferred` 并保留在列表中，响应另含本区相关交接。用 `/handovers/{district}`（`/handover/{district}`、`/ownership/{district}` 同义）查询涉及本区的交接单、两区全部候选回执（含审核决定）与当前选定。用 `/target/{id}`、`/return/{id}`、`/events` 查看可授权材料和操作记录；`/target/{id}` 返回当前归属、完整交接链与选定记录，交接双方区域人员均可查看。用 `/intakes/{district}`、`/assignment-batches/{district}`、`/incidents/{district}` 追溯来源与处置。班次或审核期间汇总由 `/attendance/{district}`、`/review-report/{district}` 提供。用 `/release/{id}`、`/release/{id}/verify`、`/export/{id}`、`/provenance/{id}/{district}` 查看汇总、校验、CSV 和有权查看的分区出处；封存覆盖中的跨区沿用行带 `sourceDistrict` 与 `selection` 引用。时间均为毫秒时间戳，区间左闭右开。
