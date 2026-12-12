# Agent Note: 自动汇总复用子任务派发许可

Status: implemented

## Problem

默认 Service 先确认子任务的自动汇总许可，接纳报告时再次判断当前信任。跨父轮同批的部分报告可能已经完成却因第二次检查继续排队。父模型曾同时收到剩余数为零和继续等待的状态。

## Decision

默认策略在派发事务验证并封存可复用的许可。实际交付核原 Tool、载体、报告版本和作用域，并按用户输入优先、停止、选择、期限和未知结果的既有约束接纳。许可只覆盖本次报告与对应汇总轮，续轮的工具由当前策略单独授权。批次剩余数与等待状态在报告接纳时从同一份状态计算。

## Alternatives considered

- 保留默认的二次授权，只调整被拒报告的汇总文案。用户明确选择让已获准子任务的报告沿原许可自动交付。
- 在接纳时从工具执行权推导汇总资格。工具与报告有各自的权限范围，派发事务能够记录明确的报告许可。

## Consequences

工作区信任变化后，具有新许可的原报告可以继续汇总。历史许可和显式复核策略保留各自的原交付约束。证据见[默认 Service 回归](../../../../apps/service/test/isolated/default-after-turn.test.ts)和[跨轮与批次回归](../../../../packages/agent/test/isolated/business/task/collaboration-notifications.test.ts)。本决定部分替代[父轮结束后的子结果交付](2026-11-16-late-agent-result-delivery.md)的默认交付授权时机，保留原来源、界面入口和事务去重的理由。
