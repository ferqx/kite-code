# Agent Note: 内置子 Agent 协作与实际操作分开授权

Status: implemented

## Problem

用户向已有子 Agent 交接任务时，续作和普通消息会因内容涉及后续操作而被拒。分工描述发生在执行之前，此时还没有真实文件、命令或远端调用可供核实。用户要求子 Agent 协作工具统一免审批。

## Decision

本决定取代[原委派审核决定](2026-12-29-mcp-delegation-review.md)中的内置协作部分。仅已注册的[内置 Task 调用](../../../../packages/agent/src/extensions/task/README.md)和可核实来源的对应角色派发免审批。接收方由实际投递入口验证。宿主不为审核重建协作者目录，同名扩展也不能获取这份材料。保留身份、可达范围、凭据保护和取消检查。对实际效果执行原有权限核验。该界限适用于自动和人工审批。

## Alternatives considered

- 只处理截图里的发送入口会遗漏普通消息、续作及下游角色派发中的其他审核入口。
- 按名称或所有委派类型放行会让无关扩展获得相同待遇，无法说明其是否来自本次内部协作。

## Consequences

内部协作不产生可供复用的派发审核证明。原有 MCP 证明要求保留，缺少证明时，不同执行者各自接受审核。既有审核记录仍按真实结果展示。见[协作权限回归](../../../../apps/service/test/isolated/agent-mail-permissions.test.ts)与[远端查询回归](../../../../apps/service/test/isolated/subagent-mcp-review.test.ts)。
