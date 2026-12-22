# Kite 插件包

[提示词能力选择](src/prompt-references.ts)在读取已提交消息时识别内容引用块与旧办公标题的边界。引文和评论不增补技能或插件，能力选择仍由原有选择记录表达。

`@kite-ai/plugins` 集中维护插件市场的内置目录、分类、接入指南、工具预览、版本化发布声明、品牌图标和详情封面。桌面目录与 Service 安装解析复用这一包；展示用的工具预览不是实时能力或权限证明。

- [目录与指南](src/catalogue/)：入口、展示文案、分类和随应用发布的预览数据。
- [Google Workspace 固定资源和只读范围](src/google-workspace.ts)：供各应用独立连接、复用一次导入的桌面配置及 OAuth 校验共用。
- 应用声明同时覆盖在售和退役条目。address 声明启用应用内地址输入，defaultUrl 提供可编辑初值。认证方式由声明固定，客户端只提交地址与必要密钥。releases 保留安装身份和原凭据槽，不能把用户地址写入发布记录。

- [标准 MCP 应用](src/catalogue/standard-mcp.ts)集中声明应用 ID、版本化 HTTPS 端点、认证方式、分类和示例。Microsoft Learn 使用 `auto`，GitBook 使用 `oauth`，Context7 使用 `bearer` 和密钥指南。目录和发布表从这份声明生成。已发布的端点、认证方式与版本须保持兼容，品牌资源和翻译沿用现有入口。
- [发布声明](src/releases.ts)：固定的插件版本与端点；声明的解析及安装仍由 Service 执行。
- [品牌资源](src/brand/)、[封面](assets/cover/)和[插件页面样式](assets/styles/)：随桌面打包，不在运行时请求外部图源。市场卡片、技能详情和连接表单沿用[桌面布局规则](../ui/README.md#模块入口)，默认 16px 根字号下的字号和间距按整数 CSS 像素设计。
- [工具预览同步脚本](scripts/sync-plugin-tools.ts)：`cd packages/plugins && bun run sync:tools`。

本包不读凭据、不发起授权、不执行工具。桌面保留窗口、React 页面及 IPC，Service 保留安装事务、账号、OAuth 和生命周期。通用 MCP 执行、技能与全局网络设置不依赖本包。

验证：`bun --cwd packages/plugins test`；客户端和服务端的接入回归仍由现有工作区负责。
