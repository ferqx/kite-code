# Agent Note: 按 Agent 独立分配四个 Shell 槽

Status: implemented

## Problem

[主与子 Agent 分槽](2026-12-09-child-shell-process-capacity.md)解决了主命令占满时子 Shell 无法运行的问题。同类 Agent 仍会相互占槽，两个同根的子 Agent 也可能只看到对方在运行。用户明确要每个 Agent 分别有四个名额。

## Decision

内置 `shell.command@1` 按持久 Job 原 Session ID 取得槽位。每个根会话及每个子会话有独立的四槽队列。新轮次和核实后的原工作恢复仍属于原 Session。模型或客户输入不提供槽位标识。Browser 和其他普通 process Job 使用原通用队列。Shell 槽位随原 Job 的确认清理释放，排队取消仅撤回该操作的等待。没有活动或等待时释放对应 Session 的队列。

## Alternatives considered

- 保留按主、子分组，扩大子组容量。同类 Agent 仍可阻塞对方，不能兑现每个 Agent 的四个名额。
- 按根工作组分配。同一个父 Agent 与它的子 Agent 会再次竞争，兄弟子 Agent 的队列也无法分开。
- 按 Run 或单命令分配。同一个 Agent 的后台 Shell 可以跨轮存活，使用新组会让它在自己的旧命令仍在运行时超过四个名额。

## Consequences

同时占用的 Shell 槽数取决于活动 Agent 数量。每个 Agent 自己饱和时按队列等待，其他 Agent 可使用自己的槽。资源槽管理的是受管 Job；实际派发授权、工作区相关访问约束、进程树监督和清理依然沿原入口。通用进程槽和子 Agent 的派工上限属于其他约束。当前范围和验证由 [Jobs owner](../../../../packages/agent/src/jobs/README.md) 和 [执行边界](../../../../docs/active/unified-agent-boundary.md)维护。
