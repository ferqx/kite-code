# 跨包契约目录

从[机制地图](../agent-mechanisms.md)了解一轮工作，从[架构](../architecture.md)定位实现，从[设计取舍](../agent/decisions.md)查找理由。修改跨包行为时，按影响范围选读下列契约。

## 服务与客户端

- [通用 Agent 新执行边界](../../active/unified-agent-boundary.md)
- [本机 Service 与会话生命周期](../../active/app-server-local-runtime.md)
- [Service API 与客户端契约](../../active/agent-api-contract.md)
- [运行时执行权与信任边界](../../active/runtime-authority-boundary.md)
- [工作区信任与额外读取范围](../../active/workspace-trust.md)

## 执行、权限与恢复

判断一轮工作能否结束，先看[完成条件](../agent/loop.md#完成条件)和[持久化核验](../../../packages/agent/src/storage/sqlite/requirements/README.md)。

- [授权溯源 / Authorization Traceability](../../active/authorization.md)
- [工具可见性、授权与执行](../../active/tool-gated-autonomy.md)
- [工作区文件与检查点边界](../../active/file-reading-shared-boundary.md)
- [Plan Mode 当前实现](../../active/plan-mode-implementation.md)
- [模型 Provider 边界](../../active/model-provider-boundary.md)
- [取消、接续与工具调用清理](../../active/cancel-resume-cleanup.md)

## MCP 连接与授权

- [MCP 配置来源与变更](../../active/mcp-config-management.md)
- [MCP 项目配置审批门禁](../../active/mcp-project-approval.md)
- [MCP 凭据与 HTTP OAuth](../../active/mcp-authentication.md)
- [MCP 连接、查询与客户端状态](../../active/mcp-control-plane.md)
- [MCP 传输、调用与结果](../../active/mcp-runtime-governance.md)

## 存储、日志与隐私

- [私有制品、原始正文与交付](../../active/private-artifact-storage.md)
- [会话日志与隐私](../../active/session-logging-policy.md)
- [SQLite Runtime Log 只读查询](../../active/sqlite-runtime-log-query.md)
- [本地无正文 Observability 与运营边界](../../active/observability-privacy-operations.md)

## 执行环境与平台支持

- [Production execution boundary contract](../../active/execution-boundary.md)
- [Production execution platform support](../../active/execution-platform-support.md)
- [Shell 工具平台兼容性](../../active/shell-platform-compatibility.md)
- [Windows Shell 沙箱：direct restricted-token 与已审批当前用户联网](../../active/windows-shell-sandbox.md)

## 验证与发布

历史验收只覆盖当时的候选和环境。局部测试通过不能授予发布资格，也不能放宽必需验证、授权或未知结果处置要求。

- [开源候选版本控制](../../active/release-control.md)
- [单维护者开源首发规则](../../active/open-source-first-release.md)
- [Runtime 韧性与 bounded soak 资格门禁](../../active/runtime-resilience-qualification.md)
