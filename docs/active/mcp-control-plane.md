# MCP 连接、查询与客户端状态

状态：active

读取时机：调整连接生命周期、重连、目录查询或客户端状态时。

验证：[管理与目录](../../apps/service/test/isolated/mcp-management.test.ts) · [冷重连](../../apps/service/test/isolated/mcp-cold-reconnect.test.ts) · [TUI 目录](../../apps/cli/test/mcp-retained-directory.test.ts)

默认 Service 在[装配](../../apps/service/src/configuration/create-configuration.ts)中为用户设置和[已安装应用及项目](../../apps/service/src/profile-app-connections.ts)分配同一 Manager。各服务独立启动，握手和工具发现不占用其他服务的启动额度。目录代次和常驻 scope 属于唯一发布者。项目 MCP 按当前工作区信任自动接入，见[工作区信任](mcp-project-approval.md)。撤销信任时退役该工作区的连接。读取用户来源时按已完成的设置操作、主体和有效配置匹配，手动断开后冷启动不重连。工作区移除时结束该工作区槽位。停止未证实不得替换。

[当步选择](../../apps/service/src/mcp-configuration.ts)核实服务、原声明摘要、主体、账号、目录代次和调用角色。每个业务调用有自己的 Execution、取消信号与授权，RPC 不自动重放。公共连接免除跨会话借用，Auto 普通工具审核边界见[授权合同](authorization.md#跨模式决策与复用)。应用安装仍须保持[凭据隔离](mcp-authentication.md)。[两会话实测](../../apps/service/test/isolated/mcp-service-pool.cases.ts)验证相同来源只发现一次。

用户来源和项目来源已经就绪且传输意外结束得到确认后，延迟 1 秒尝试一次恢复。替代连接在 60 秒内再次结束时停止主动恢复。手动断开、移除项目和撤权会撤销待恢复的连接。HTTP 不要求常驻套接字。无论何种传输，均不重发原业务请求。见[工作区回归](../../apps/service/test/isolated/mcp-workspace-pool.test.ts)。

桌面恢复当前项目、选择项目或打开项目会话时后台预热。Service 复核工作区信任，按 Store、工作区、主体和服务复用连接。工作区配置变更仅替换发生变化的连接，撤下旧目录后只等同一身份清理成功。关闭整个工作区、退出或卸载时仍须确认对应的资源回收。项目来源启动失败后，相同配置在 60 秒内不随模型步骤重复启动。没有周期轮询，后续激活可重试，配置变化和用户明确刷新的目标插件服务可提前重试。普通状态读取不触发连接。桌面预热请求不读取插件凭据列表，Service 独立核验工作区和各服务的授权。慢关闭期间仅保留最新的替换请求，收到旧实例的停止确认后才可发布替代实例。

会话不等待连接、目录发现或旧实例退出。匹配的搜索使用当步已发布的目录，失效或过期时在后台刷新，同一来源的并发刷新合并。先复核步骤对应的目录代次，旧步骤不启动额外刷新，也不加入正在进行的刷新。当前缺失的工具可在后续步骤自然出现，不补发原任务。实际调用仍核对当前定义、授权和目录代次，过期时只等待目标自身的复核。见[连接隔离](../../apps/service/test/isolated/mcp-workspace-pool.test.ts)和[目录回归](../../packages/agent/test/isolated/mcp/mcp.test.ts)。

以下原会话连接管理合同保留给未装配受管来源的独立宿主与历史记录。

当前MCP生命周期、原catalogue、Source、强制重连与最终wire准入由[Agent MCP owner](../../packages/agent/src/mcp/README.md)承担，可信来源/transport装配归[Service](../../apps/service/README.md)，共享TUI与薄Caller分别归[UI](../../packages/ui/src/tui/README.md)和[CLI](../../apps/cli/README.md)。原Query不恢复transport或许可，独立Action/Job沿同一Execution；恢复与发布不变量见[当前跨包合同](mcp-config-management.md#强制重连的来源发布与恢复边界)。

当前HTTP OAuth由[认证边界](mcp-authentication.md)维护：四个普通Auth Action与原结果Query复用一个Vault/Broker和实际Workspace协调器，认证成功与connect/reconnect分别证明；401不自动打开浏览器或重放。Source Remove的声明发布与owned credentialCleanup分别保存。原Caller资产条件v13保身份与字节，不引入第二管理Runtime。

查询原连接时保留 Store、会话、服务、配置摘要、原执行和目录代次。已保存的工具描述只证明原目录内容，不能代替活连接。读取和刷新都核对连接发布结果，刷新另核原连接执行 ID。重连时按原申请和实际生效的连接分别确认；传输结果未知时查询原命令，不自动重复连接或调用。

目录查询不取得新许可，不暴露凭据或完整传输配置。认证、授权、实际启动与关闭分别核实，不能根据状态图标推断远端操作已停止。平台、取消与持续运行验证范围见[交付进度](../plans/unified-agent-refactor-v1-progress.md)。
