# Agent Note: 按父子方向选择协作工具

Status: implemented

## Problem

同一条父级补充信息可以通过两种工具发给子 Agent。普通邮件只确认入队，子 Agent 在收到前结束时，补充信息可能一直等到下一次明确派发。即使先查询子任务状态，发信时状态也可能已经变化。

## Decision

按用户确认的方向，主 Agent 联系已有子 Agent 统一用 `follow_up_agent`。受理时按原工作状态引导或续作。子 Agent 用 `send_agent_message` 回信，完成报告另行交付。主模型隐藏回信工具，但父级选中的工具集合仍保留可供子级继承的注册。运行与冷恢复共用模型目录筛选，每次恢复仍核对准确的原目录和授权。

本决定只收窄[注册归属与权限](2026-11-03-capability-descriptions-owned-registration.md)中普通发信的适用方向，并更新[通用与探索角色](2026-11-06-subagent-general-explore.md)对续作工具的可见性。准确工具身份、权限交集和[统一收件](2026-10-23-unified-message-reception.md)的来源、去重及完成通知继续适用。

## Alternatives considered

- 保留两条父发子路径，靠模型判断是否需要行动。转达新事实和要求纠正经常出现在同一条消息里，工具选择会决定子 Agent 是否继续。
- 让普通发信自动激活子级。普通发信只有内部记录权限，不能用它代替新工作的准入与审批。

## Consequences

仅转告信息也可能开启子轮、占用并发名额或需要批准。失败时保留原续作回执。旧邮箱记录仍按原来源读取，不把历史留言重新派发。实现和验证见[协作工具](../../../../packages/agent/src/extensions/task/README.md)与[权限回归](../../../../apps/service/test/isolated/agent-mail-permissions.test.ts)。
