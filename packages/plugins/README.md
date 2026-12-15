# Kite 插件包

`@kite-ai/plugins` 集中维护插件市场的内置目录、分类、接入指南、工具预览、版本化发布声明、品牌图标和详情封面。桌面目录与 Service 安装解析复用这一包；展示用的工具预览不是实时能力或权限证明。

- [目录与指南](src/catalogue/)：入口、展示文案、分类和随应用发布的预览数据。
- [Google Workspace 固定资源和只读范围](src/google-workspace.ts)：供各应用独立连接、复用一次导入的桌面配置及 OAuth 校验共用。
- [发布声明](src/releases.ts)：固定的插件版本与端点；声明的解析及安装仍由 Service 执行。
- [品牌资源](src/brand/)、[封面](assets/cover/)和[插件页面样式](assets/styles/)：随桌面打包，不在运行时请求外部图源。
- [工具预览同步脚本](scripts/sync-plugin-tools.ts)：`cd packages/plugins && bun run sync:tools`。

本包不读凭据、不发起授权、不执行工具。桌面保留窗口、React 页面及 IPC，Service 保留安装事务、账号、OAuth 和生命周期。通用 MCP 执行、技能与全局网络设置不依赖本包。

验证：`bun --cwd packages/plugins test`；客户端和服务端的接入回归仍由现有工作区负责。
