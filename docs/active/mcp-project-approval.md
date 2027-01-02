# MCP 项目来源与工作区信任

状态：active

读取时机：修改工作区信任、项目 MCP 接入、配置更新或撤权时。

验证：[工作区连接与撤权](../../apps/service/test/isolated/mcp-service-pool.cases.ts)、[来源接口](../../apps/service/test/isolated/mcp-source-result.test.ts)、[项目技能](../../apps/service/test/isolated/project-skills.test.ts)。

## 批准绑定

默认 Service 为项目 MCP 和本地 Skill 使用工作区信任。桌面和终端只展示项目 MCP 目录，不提供单个来源的信任或拒绝操作。受管项目不读取、写入或迁移旧的逐来源决定。用户级来源仍按用户设置操作核实。

[连接管理器](../../apps/service/src/profile-app-connections.ts)按 Store、主体和工作区读取当前信任。工作区未获信任或信任不可核实时不启动项目服务。信任生效后，选中且启用的有效项目声明可以启动 STDIO 或连接 HTTP，变更后的配置重新核实并按当前工作区信任接入。服务配置中可能包含本地可执行程序。

## 结果确认与权限

[项目发布](../../apps/service/src/mcp-sources/workspace-publications.ts)继续核对服务身份、配置摘要、凭据与可用性。撤权退役对应工作区连接，不影响其他工作区。授权不替代[账号认证](mcp-authentication.md)、[连接检查](mcp-control-plane.md)或[工具权限](authorization.md)。Skill 保留启停、路径、角色和任务选择边界。
