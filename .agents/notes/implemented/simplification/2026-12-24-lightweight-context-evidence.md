# Agent Note: 区分上下文恢复与任务进度

Status: implemented

## Problem

固定回放明确要求多轮读取相同文件。正常轮换也会产生大量非连续读取标记。模型曾经准确报告偏差却未完成规定步骤，因此读取次数和顺序不能单独证明通用编程任务的完成度。按摘要路径恢复历史正文也可能重复引入旧内容。

## Decision

部分取代[工具历史优化](../architecture/2026-12-24-tool-history-optimization.md)中面向普通请求的读取计数、顺序注入和自动全文恢复。保留其阈值、收益判定、近期批次保护、内容复用和中断恢复。普通工具结果不再附加统计。新自动摘要保留受限的读取范围、变更与命令观察状态。普通任务由同一次摘要调用交接必要结论和依据，沿用压缩点的提交和恢复。摘要不规定章节或操作计数，模型按任务组织信息。只记录命令和文件变更各自的序位，避免将无关文件的后续修改解释为验证失效。有限容量内优先保留最近的失败和未决观察。模型陈述没有计划批准或执行回执的效力。保留事实的消息序位用于辨别覆盖边界和命令之后的改动，不能用来推导完整操作次数。需要原文时按当前权限获取。旧快照的完整展示仍是校验依据。

普通任务沿用摘要交接和近期回执，不再增加独立的 update_plan 清单。两套步骤记录可能产生不一致的完成声明。正式计划仍由 [Planning](../../../../packages/agent/src/business/planning/README.md) 核对已批准版本与执行回执，使用 update_plan_progress 更新进度。普通任务不因此获得正式计划工具。见[工具目录回归](../../../../apps/service/test/isolated/plan-tool-visibility.test.ts)。

## Alternatives considered

增量注入能减少重复字段，但仍须维护目录分段、次数和顺序，且不能确定用户的验收条件。按文件名和读取频率排序可以减少部分复读，却无法证明历史正文仍是当前实现。按次数强制提醒或自动纠正还会误伤明确要求的批量操作和测试复核。

## Consequences

后续模型可能需要重新读取必要代码。保留原始执行记录、任务要求、已批准的计划和真实工具权限，不新建完成门槛。分别验证[历史展示和新快照](../../../../packages/agent/test/isolated/context/run-tool-progress.test.ts)、[压缩后的实际写入](../../../../apps/service/test/isolated/long-running-compression.test.ts)和[中断恢复](../../../../apps/service/test/isolated/tool-history-interruption.test.ts)。真实任务质量与固定回放效率分开评估，见[模型评测说明](../../../../tests/e2e/live/model/README.md#工具反馈与任务质量)。
