# MCP 项目配置审批门禁

状态：active

读取时机：修改项目来源、审批记录、连接启动或决定恢复时。

验证：当前来源与授权验证见 `apps/service/test/isolated/mcp-credentials.test.ts`、`apps/service/test/isolated/default-mcp-credentials.test.ts`、`packages/agent/test/isolated/maintenance/mcp-source-approval-intents.test.ts`，以及 `bun run check:pre-release-architecture`、`bun run typecheck`、`bun run check:docs`。

## 批准绑定

项目声明保存后仍须独立审查。展示决定所需的服务器名称、传输和命令或 HTTP 来源，避免展示环境值、请求头、参数、凭据与 URL 私有部分。稍后决定不产生批准。只有准确来源问题的明确答复才能保存批准或拒绝。已批准另一来源、同名服务器或另一个工作区都不能替代。

[配置记录](../../packages/agent/src/config/README.md#private-mcp-sources-and-approval-metadata)在 Profile 的 `mcp-approvals.json` 保存决定，绑定范围、来源、服务器、原始条目和传输摘要。认证绑定另存。写入前在锁内复核原来源与决定，配置变化不沿用不匹配的批准。存储损坏或身份无法核实时不覆盖、不建连。

## 结果确认与权限

[桌面工作区来源审查](../../apps/desktop/electron/mcp-settings.ts)按原命令查询结果。目录显示已配置、本地日志阶段或另一个会话的答复都不能单独证明该命令已结束。结果未确认时保留原记录，不重发命令。审查结束后，另一个来源仍须独立确认。

[TUI 来源决定与恢复](mcp-config-management.md#项目来源决定与历史读取)按原申请核实。重开、重复提交或结果未知时只查询原结果。来源批准不授予工具调用、工作区权限或对远端声明的信任。实际连接与派发分别核对[认证](mcp-authentication.md)、[连接](mcp-control-plane.md)和[调用](mcp-runtime-governance.md)。

来源独立审批的取舍见[项目配置审批决定](../../.agents/notes/implemented/feature/2026-07-15-project-mcp-local-approval.md)。
