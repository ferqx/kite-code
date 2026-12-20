# Agent Note: 会话目录复用原状态与封存事件时间

Status: implemented

旧 Task 工具、专用 required-result 与显式 after_turn 执行的保留决定，已由[退役决定](2026-11-02-retire-legacy-task.md)部分取代；当前六工具、通用 Operation、独立 Session、准确来源和安全／恢复边界继续适用。

2026-10-22：其中“所有 Core 事件均推进目录时间”的决定被[消息时间修正](../bug-fix/2026-10-22-session-message-activity-time.md)部分替代。以下原取舍保留历史原因；当前时间只取 `message.updated`。状态摘要、只读观察、分页一致性、未知时间及无新增 schema 的理由继续适用。

## Problem

原 PC 侧栏需要全局会话的运行／待输入状态和更新时间排序。当前选择的 view 不能证明未打开会话的状态，Run 开始／完成时间也不能覆盖无 Run 的改名等实际变化。重构已经固定 Store baseline 与维护格式；客户端读取不应为了展示创建另一份运行权威或修改数据格式。

## Decision

在原 Session 目录的同一只读事务提供有限 activity：准确 active Run 优先、否则 latest Run 的原 ID/status/isActive/必需结果等待，未取消且越过停止边界的 accepted 新运行，以及同主体当前 Store 的 pending presentation Interaction 数量。时间只取该 Session 最后 Core event 已封存的 `kite.session-log@1.occurredAt`；未知／缺席／损坏时间保持 null，不补写旧历史。原日志封存决定与导航资格继续适用，见[原 Note](2026-10-03-bounded-session-log-observation.md)。

公共 HTTP 响应保持 additive，宣告 `session_directory_activity` 的服务必须提供真实摘要。新的完整 SDK reader 固定 upper 与 snapshotCursor，冲突丢弃全部前缀，最多三次扫描后明确失败。旧身份集合 API 的兼容合同保留。目录成功只表示这一观察完整，不 ACK、恢复或授予执行权。

持久 `isActive/running` 只证明原 Run 尚未结算，不能证明原执行者仍在。2026-10-21 补充活动 Run 的可选 `executionOwner`：SQL 页返回后只读观察原 root 的既有系统排他锁，held／unheld／unknown 与原状态分开。Native 在 unheld／unknown 时保留历史并提示待核实，停止正常转圈。观察不创建锁文件、不修改数据库；没有恢复或清理权限。原同事务 activity 和时间事实保持，新增锁观察不声称同一事务快照。

2026-12-09 补充 Desktop 运行期间的排序。`activity.run.sortAt` 取同一 Run 与原命令的发起消息时间，旧记录可用已保存的 Run 开始时间。侧栏运行期间沿用该值，缺少两种时间时保持未知，结算后沿用 `activity.updatedAt`。普通消息仍推进 `activity.updatedAt`，搜索与其他客户端可继续使用它。两个时间在同一原目录快照只读投影。

正式 Native 复用原 Sidebar 的排序、时间格式与提示，不复制展示组件。Main 的全局目录读取与选中 view 分别持有生命周期，SSE ready/change 合并触发 GET；断线/reset/读取失败保上次事实并撤去当前活动标记，迟到读取按 attach／Store／epoch 拒绝。切换会话不停止原任务，detach 只停止所属读取。

正式 Web 同样复用完整 Browser activity reader及公共UI的原Tooltip。只排序已封存事件时间、null置后、tie保分配顺序；完整已读集合按5／+10展示。目录与选择正文分别读取，显式刷新／可见性恢复重读已展开空间；失败标明原事实、隐藏／已核bfcache暂停释放所属GET，发布另核同步暂停与实际可见性。缺能力或摘要明确失败，不以旧身份reader、所选view或当前clock补齐。该消费者迁移不改变上面的Core／SDK／存储决定。

## Alternatives considered

- 只映射当前选择的 view：不能表示其他会话的运行或待输入；以同快照公共目录提供全局事实。
- 用读取时钟或 Run 时间填更新时间：阅读会改变排序，或漏掉无 Run 的改名；复用实际最后 Core 事件时间。
- 增加 Session 时间列或借扩展记录保存第二份 clock：需要格式准入／备份兼容变化，并重复已经持久的信息；本次不修改 baseline、Store major 或维护资产。
- 固定分配 upper 后直接拼接活动页：并发变化会制造不存在的全局组合；同 cursor 验证，持续变化明确失败。
- 目录和当前正文共用刷新等待：慢目录会挡住原阅读；分别持有读取，失败保事实。

- 继续把旧 `isActive` 当作执行者存活：原进程退出而终态未保存时会无限转圈；追加独立、可未知的原锁观察，保留未结算事实。
- 读取时自动结算／恢复原 Run：锁释放不能证明外部资源和副作用已收尾；不让展示观察取得写权限。
- 缺少运行开始时间时曾考虑沿用最新消息时间。工具和回复写入会重新改变运行中会话的位置，保留未知排序时间可让刷新和重开都得到一致的顺序。

## Consequences

没有第二个执行索引或新增 I/O clock。旧历史缺少时间时不承诺可恢复；将来若实施事件物理清理，必须保留活 Session 最后更新时间依据或明确缺席，不能在清理后改用当前时钟。目录只提供元数据，完整输出／取消／审批仍沿原身份端口。

当前实际 SQLite／HTTP、Native／Browser SDK、原 Sidebar DOM 与源码外 macOS Native 窗口已经验证，准确输入、原失败及资格边界归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-全局会话状态与时间排序)；Web完整目录及本机IAB的限定证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11web-完整工作区与会话目录)。这项决定不证明完整 PC／installed／跨平台或 V1.3 退出。当前实现由[Store owner](../../../../packages/agent/src/storage/README.md#目录分页)、[Client owner](../../../../packages/client/README.md#完整目录读取)、[Native owner](../../../../apps/desktop/docs/session-controls.md#native-项目会话目录)与[Web owner](../../../../apps/web/README.md)维护。
