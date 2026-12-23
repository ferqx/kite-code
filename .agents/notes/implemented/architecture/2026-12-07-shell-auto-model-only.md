# Agent Note: Auto Shell 以自动审核批准为最终决定

Status: implemented

## Problem

Windows 已安装客户端的一次本地会话有 11 条申请完整文件范围的 Shell。默认审核全部判为普通风险并通过，原装 Git Bash 仍因独立的当前用户进程确认逐条弹卡。其他 Shell 后端也曾把高风险分类转给人工。用户确认 Auto 下只由既有安全分类器或自动审核决定能否执行。

## Decision

真实内置 Shell 的 Auto 策略只消费明确模型批准。已有分类器直放的调用沿用原准入。保存的审核分类和结果继续可读，通用审批层把 Shell 的 ask_user 结算为未获批准。实际原装 Git Bash 在审核材料及最终权限证明中保有当前 Windows 用户的文件及网络范围。

本决定部分替代 [Git Shell 的受限工作区执行](2026-11-28-git-shell-auto-verified-reads.md)中的 Auto 人工确认，以及 [Shell 风险事实与审批策略分工](2026-11-04-shell-risk-review-facts.md)中的默认 Shell 人工转交和人工范围复用。受限副本、事实准备、冻结的审核合同、准确派发和显式请求批准模式继续沿各原 owner。

## Alternatives considered

- 仅移除原装 Git Bash 的第二次确认。其他 Auto Shell 高风险仍会转人工，无法满足统一规则。
- 改写风险指引或风险输出格式。审批去向由当前权限策略决定，原有分类、派生结果和冷历史有保留价值。

## Consequences

原装 Git Bash 仍使用当前用户令牌，自动审核针对该真实范围。受限范围、工作区信任、硬拒绝、组合权限和派发证明仍决定可执行的边界。旧人工同命令授权不能满足 Auto 的审核要求。新策略修订使尚未派发的旧卡失去批准资格。

行为和验证归 [授权手册](../../../../docs/handbook/features/tools-and-approvals.md)、[权限 owner](../../../../packages/agent/src/permissions/README.md)及 [Windows 执行边界](../../../../docs/active/windows-shell-sandbox.md)。

后续[任务授权审核](2026-12-15-shell-task-authorization.md)调整了任务输入、风险决定与单次人工转交。执行事实、硬边界和自动批准后不重复确认继续适用。

[取消模型审批的设计](./2026-12-22-deterministic-authorization.md)针对新执行，本文仍解释原审核决定与历史记录。
