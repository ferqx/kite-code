# Agent Note: Managed Agent Plugins STDIO

Status: implemented

## Problem

初版 [Agent Plugins 导入](2026-11-27-agent-plugins.md)可以发现本地 MCP 的声明，但只提供远程连接。Chrome DevTools 等插件因此只能使用包内技能。

## Decision

让标准 STDIO 声明进入现有工作区来源审批和连接 Job。受管安装记录保留原格式，从来源摘要匹配的包文件恢复 STDIO 声明。连接 Job 在启动端口前检查同一个安装代次的包文件，按原目录运行并提供独立、跨版本的数据目录。guardian 继续拥有本地进程，工具调用沿用独立审批。

## Alternatives considered

- 导入时启动或检查插件命令。这样会在工作区确认来源之前运行第三方进程。
- 将包内 MCP 转为自定义 MCP。这样会绕开受管版本、工作区来源决定和插件移除的约束。
- 使用 Shell 执行清单。这样会改变参数语义及本地进程所有权。Windows 使用原生拥有进程的流程，`npm` 和 `npx` 沿用既有运行时分派。

## Consequences

安装、来源决定、连接和工具调用保持各自的生命周期。用户在连接前可查看包声明的命令和参数，启动取决于宿主运行时和平台进程管理。Windows 受控回归实际验证了拒绝、批准、快照变化、建立连接及进程清理。实现边界见 [Service owner](../../../../apps/service/README.md#agent-plugins-受管来源)。
