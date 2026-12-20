# Agent Note: 交互计划允许只读对话结束

Status: implemented

## Problem

桌面 `/plan` 中的一句问候触发了原 Run 的计划完成纠正。实际记录只有一个用户申请，两次模型调用都只回复了问候，原 Run 最终以 `necessary_condition_unsatisfied` 结束。用户于 2026-12-06 确认计划模式应允许直接问答或澄清，仍要求实施先审批，并明确要求去掉额外模型轮次。

## Decision

默认宿主为显式 `/plan` 的新 Run 封存交互完成规则。该规则仅在当前原轮完成时使用，依赖完整执行闭包和同一事务核验。未开始方案写入、审核、进度更新，且没有派发准入失败和未结算执行时，原回复可完成本轮。实际方案和实施继续使用准确审核、权限、步骤回执及最终条件。交互计划不发完成纠正模型请求。宿主的严格 `requirePlan`、既存原记录和继承的父义务按原规则恢复。

## Alternatives considered

- 每次 `/plan` 都要求形成实施方案并追加纠正请求。实际问候反例会重复回复并失败，违背用户确认的问答与调用次数要求。
- 识别输入关键词或另请模型分类。关键词不能证明真实执行，另一次分类调用也与用户要求冲突。当前执行记录已经足以判断是否进入实施路径。

## Consequences

用户模式和派发批准的关系继续沿[业务审批决定](2026-11-07-extension-initiated-business-approval.md)。普通桌面和 TUI 的行为归[计划手册](../../../../docs/handbook/features/planning-and-tasks.md)，可信条件与实际回归归[Planning owner](../../../../packages/agent/src/business/planning/README.md)。
