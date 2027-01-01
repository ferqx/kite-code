# MCP 连接、查询与客户端状态

状态：active

读取时机：调整连接生命周期、重连、目录查询或客户端状态时。

验证：[管理与目录](../../apps/service/test/isolated/mcp-management.test.ts) · [冷重连](../../apps/service/test/isolated/mcp-cold-reconnect.test.ts) · [TUI 目录](../../apps/cli/test/mcp-retained-directory.test.ts)

当前MCP生命周期、原catalogue、Source、强制重连与最终wire准入由[Agent MCP owner](../../packages/agent/src/mcp/README.md)承担，可信来源/transport装配归[Service](../../apps/service/README.md)，共享TUI与薄Caller分别归[UI](../../packages/ui/src/tui/README.md)和[CLI](../../apps/cli/README.md)。原Query不恢复transport或许可，独立Action/Job沿同一Execution；恢复与发布不变量见[当前跨包合同](mcp-config-management.md#强制重连的来源发布与恢复边界)。

当前HTTP OAuth由[认证边界](mcp-authentication.md)维护：四个普通Auth Action与原结果Query复用一个Vault/Broker和实际Workspace协调器，认证成功与connect/reconnect分别证明；401不自动打开浏览器或重放。Source Remove的声明发布与owned credentialCleanup分别保存。原Caller资产条件v13保身份与字节，不引入第二管理Runtime。

查询原连接时保留 Store、会话、服务、配置摘要、原执行和目录代次。已保存的工具描述只证明原目录内容，不能代替活连接。读取和刷新都核对连接发布结果，刷新另核原连接执行 ID。重连时按原申请和实际生效的连接分别确认；传输结果未知时查询原命令，不自动重复连接或调用。

目录查询不取得新许可，不暴露凭据或完整传输配置。认证、授权、实际启动与关闭分别核实，不能根据状态图标推断远端操作已停止。平台、取消与持续运行验证范围见[交付进度](../plans/unified-agent-refactor-v1-progress.md)。
