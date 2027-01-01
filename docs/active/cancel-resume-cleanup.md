# 取消、接续与工具调用清理

状态：active

读取时机：调整用户停止、进程退出、原轮恢复或历史工具结果配对时。

验证：[写锁竞争](../../packages/agent/test/isolated/execution/cancel-writer-wait.test.ts) · [停止归属](../../packages/agent/test/isolated/execution/stopped-tools.test.ts) · [强杀恢复](../../packages/agent/test/isolated/recovery/history-followup-runtime.test.ts)

[当前运行恢复](../../packages/agent/src/storage/sqlite/run-resume.README.md)仅接受原 Store 的当前执行快照。内联版本 2 和增量归档版本 3 保留原失败计数和来源约束。旧版快照明确拒绝接续，原文件保留。

当前统一 Runtime 的人工拒绝与停止入口分别见[授权](authorization.md)和[取消与恢复](../handbook/features/recovery.md)。异步 ToolContext 在最终持久派发前准备，适配器入口再核对本地取消。SQLite 在同一 Store 的命令 ID 准入后才通知 Runtime 停止本机目标，持久事务记录原 Command 和实际受影响的 Run。正常结算和冷恢复从已提交的完整模型回复补齐确认未执行的调用。已停批次按模型输出和调用身份验证，普通恢复继续核原参数。先保存的审批拒绝优先结算，已有回执和未知效果按原证据处理。[写锁回归](../../packages/agent/test/isolated/execution/cancel-writer-wait.test.ts)核同 ID 冲突及重复请求，[Responses 回归](../../apps/service/test/isolated/responses-loop.test.ts)核停止后立即提交和回执顺序，[强杀回归](../../packages/agent/test/isolated/recovery/history-followup-runtime.test.ts)核首个 SDK 请求中的原 ID、坏参数工具和两种审批先后顺序。

子任务已获调度名额，仍可能在激活事务中被取消。仅在[启动方确认没有创建子轮](../../packages/agent/src/lifecycle.README.md)时，执行器才可按未启动释放资源。原事务结果未确认、已有运行句柄或工具副作用未知时，仍按原执行记录核实停止和清理。

独立工具先完成后仍会留下原答复。[历史审批核验](../../packages/agent/src/storage/sqlite/recovery-audit-validation.ts)在同一事务内关联读取审批和执行，按创建时的摘要核实原申请，按原任务核实答复命令、决定修订和回执。未决和已结算的审批都要通过核验。已完成或已拒绝的操作保留原结果。其余未决调用沿原身份恢复。

客户端断开、请求停止、实际资源收尾和持久终态分别核实。取消不撤销已确认效果。无法确认外部操作结果时禁止自动重放。默认核实与显式中断产生的历史记录见[工具历史](../../packages/agent/src/storage/sqlite/recovery/README.md)，不同启动顺序下的接管见[执行组恢复](../development/agent/recovery.md#父轮结束后仍有独立子轮)。
