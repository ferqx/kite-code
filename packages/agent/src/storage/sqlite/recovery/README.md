# 显式中断与原 Tool 历史

[recovery-operations](../recovery-operations.ts) 在原 root Session OS 锁和 generation 复核下，把本次未终态执行、active Run、Interaction、消息、事件与 recovery receipt 放在同一事务中。原同 command 回执先于锁和全文读取返回；重查不追加消息、不增加 change cursor，也不重新派发。

已派发的内置 `git.worktree` 单次 use／exit 只有成功终态事务能发布新执行根。默认会话核实和显式中断共用[结果判定](../recovery-outcome.ts)。核对原模型调用及未发布事实后，将切换记为取消并配对原调用，保留旧执行根。显式中断在结算时写入原 Tool 回执，默认核实先记录取消，接纳新输入时再写入回执。即使整步回退，原始历史仍保留这条回执，后续模型选区只保留中断摘要。[准备前后及幂等回归](../../../../test/isolated/storage/session-execution-root.test.ts)覆盖两种入口。创建、删除及其他未确认的外部效果继续沿用原恢复规则。

原始消息和后续模型选区分别核实。显式中断和直接发送新任务共用[历史结算](../recovery-history.ts)。先保存有依据的原调用结果，再判断整步是否完整。完整的成功或失败组沿原协议进入模型请求，其余组按[中断步骤](../context/README.md)投影，避免向 SDK 发送悬空调用。仅完成计划的普通 Tool 在 Execution 留下取消事实。

Runtime 在同一次 SQLite 读取中取得工具候选和已请求停止的模型批次，两组共用同一份还原后的边界。同一会话的同一模型执行同时出现在两组中时，[Runtime](../../../runtime/recovery.ts)复用已读取的完整输出。工具证明逐项核对调用 ID、定义和参数摘要，停止证明仍核对原 Run 与完整性并保留调用顺序。仅支持分开读取的 Store 仍按原顺序独立取证。[外置输出与分读对照](../../../../test/isolated/recovery/file-edit-batch-history.test.ts)单轮停止只查该轮。以上观察都不替代写事务内对当前记录的复核。

[私有 history reader](../recovery-history.ts) 核对本次待恢复、同 Store、有 Run 的候选 Tool、原 Model 和唯一完整 assistant message。显式中断包括可准确取消的调用、未发布的切换及下述共享编辑的全部成员。核实后直接受理新输入还检查其他已尝试调用。它复用 recovery 原有的本次操作闭包上限：最多 4096 个未终态 Execution、active Run 或 partial message，观察使用 4097 项判断越界。这不是累计 Session/Run 历史额度，不扫描已终态历史，也不以视图窗口推断完整性。观察端口不取得 owner、不派发，未向 Extension 或 HTTP 暴露。

普通 inline 调用在 SQL 内核对 Model/Tool 的原 Store、Session、Run、origin Command、root work、原 call ID/name/完整参数 digest，及 assistant 与 Model result 一致。封存 ModelOutput 的完整调用由 [Runtime](../../../runtime.ts) 沿既有原 Store/主体/Execution 的 immutable reference、hash 和媒体完整 reader 读取；读取失败直接拒绝中断提交。完整正文和 arguments 不复制到新的 Worker 请求，也没有新的正文截断或传输额度。

Runtime 重建原请求字段，丢弃 caller 自报私有 proof。Worker 只传有限 metadata/ref/digest；最终 recovery 事务独立重读当前绑定、原 result revisions 和 immutable ref，核准完整目标 proof 集合才采用。观察之后绑定或目标集合发生变化时，拒绝并保持原字节、消息、事件和回执。该 proof 仅证明原调用历史，不提供权限、takeover 或恢复派发授权。

人工停止的原 Model 调用取消 Tool 结果使用准确 `callId` 和 `sourceIds:[原Execution]`。系统中断或遗留 owner 放弃恢复时，未提交的原 Model Step 在同一事务回退模型选区，不为仅有计划或根本未建立的调用补造回执。原已派发结果和审批事实保持，未能确认效果的记录仍为 unknown。`completion_decision` 沿正常 terminal 语义保存低信任 user execution result；runless Tool、Job 和 Model 不生成虚构的 assistant Tool 结果。其他效果无法核实或跨 Store 的 Tool 仍保存 `outcome_unknown`。缺少完整 Model 调用证明时，普通已派发工具仍能以未知结果结束显式中断。原 unknown 阻挡条件和原 Execution ID/revision 不放宽。准确取消候选缺少完整原调用绑定时不补猜调用或成功结果。

## 同文件合并编辑

[批次恢复](../file-edit-batch-recovery.ts)在任何成员结算前核对原模型、封存成员、输入摘要和执行归属。只有原主调用已绑定共同审批或已派发，才逐项结算。共享审批已确认拒绝时全组保留 `approval_denied`，后续停止不覆盖拒绝。未派发且未拒绝时全组取消。派发后未结算时全组保持未知，仅主调用有派发事实，当前磁盘内容不证明原写入成功。

独立状态核实只保存执行结果和可接续边界。显式中断或新输入受理时，核实原调用后按批次成员顺序写入原 `toolCallId`、唯一执行来源和真实结果正文。原先仅保存通用取消的开放检查点，须复核原记录、结算后摘要及完整旧结果才能按共同审批结算。已经关闭的历史和已返回的命令回执保持不变。只有部分计划、没有共享审批或派发的候选组不因此获得消息。

[重开与混合工具测试](../../../../test/isolated/recovery/file-edit-batch-history.test.ts)核对两次重开、重复命令、部分计划和停服期间并存的未知工具。[Service 进程测试](../../../../../../apps/service/test/isolated/full-external-files.test.ts)核对待批、保存拒绝、拒绝后停止、发布前后及第三个调用未启动时的强杀恢复。取舍见[会话状态核实](../../../../../../.agents/notes/implemented/architecture/2026-10-22-session-state-reconciliation.md)。

## 验证范围

[Store 测试](../../../../test/isolated/recovery/history-followup.test.ts) 验证准确取消、真实 unknown 仍拒绝 owner 接管、completion decision/runless Action→Tool 的消息区别、观察后 revision 漂移、同 command 幂等和故障回滚零半消息。[真实进程测试](../../../../test/isolated/recovery/history-followup-runtime.test.ts) 使用所属子进程 SIGKILL、本机实际 SDK Provider，核 inline 与完整大正文 ModelOutput 的原 Session 后继、原媒体损坏零提交、caller proof 不被采用及原回执零全文重读。[owned Service/PTY 测试](../../../../test/isolated/recovery/history-followup-owned-service.test.ts) 通过显式制品 SHA、独立 profile 和实际 80×24 PTY，在原 Session 中断后提交新输入，独立普通 Ask 批准后只执行新 Tool 一次；原取消 Tool 保持取消。

当前资格是 macOS 本机开发制品、mock Provider 和所属隔离 profile，不代表生产 Provider、安装制品或其他平台。已由旧实现提交的 recovery receipt 不自动回填历史；原 receipt 重查仍严格只读。
