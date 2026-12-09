# Agent Note: 子 Agent Shell 独立进程容量

Status: implemented

主、子两组的容量划分已由[逐 Agent Shell 槽](2026-12-09-per-agent-shell-process-capacity.md)取代。原始排队原因、持久 Job 身份和清理边界继续适用。

## Problem

同一 Runtime 内，长时间运行的主会话 Shell 会用完共享 process 槽。子 Agent 可以已经进入自己的计时窗口、完成模型选择并计划好 Shell Job，却仍要等待主会话归还槽。窗口切换和模型首字节耗时无法解释这种排队。运行在同一根进程组的子任务仍要受原权限、代次和清理监督约束。

## Decision

根 Shell 与既有通用 process Job 使用原 `processConcurrency`。Runtime 给内置 `shell.command` 的子会话 Job 增加独立的 `childShellConcurrency`，默认是根容量与 4 中的较小值。默认 Runtime 的原通用容量和子 Shell 容量各为 4。执行器按持久 Operation 的内置 Shell 归属、Job 原会话和根 owner 判定资源域，重复读取、恢复和取消沿原事实。独立池中，所有子 Shell 共同遵循容量与等待顺序。

## Alternatives considered

- 只提高共享容量或给子任务更高优先级。主任务仍可先占所有槽，改优先级也无法腾出已运行的进程。
- 为每个子 Agent 建独立池。并行子 Agent 数增加时，进程数量随会话扇出，内存和清理压力缺少同一 Runtime 的固定上界。
- 将所有子 Operation 移入新池。Browser 的双进程协调及其他通用资源合同也会迁移，现有读取和执行合同会改变。

## Consequences

默认 Runtime 最多同时占用 4 个通用 process 槽和 4 个子 Shell 槽。单池饱和可以产生等待，跨池 Shell 无须等另一池释放。原 Job 所属范围、派发授权、取消和清理仍由执行器持有。容量为 1+1 的回归覆盖两池独立、两个根所属子任务仍共享子池、普通子 Job 保留原通用槽及准确取消。当前实际行为和可复验入口归 [Jobs owner](../../../../packages/agent/src/jobs/README.md) 与 [执行边界](../../../../docs/active/unified-agent-boundary.md)。
