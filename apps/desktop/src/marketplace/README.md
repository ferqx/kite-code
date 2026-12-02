# 桌面发现目录

Kite 按发布者原始材料核对推荐。GitHub 快照记录条目用途、来源链接、接入条件、核对日期及仓库 Stars 的计数范围。技能合集中的每项都有独立的原始 `SKILL.md`，法律条目同时记录案件或领域、法域及用途。仓库 Stars 用于推荐的内部排序。发现页的目录和筛选无须网络。

当前随包收录 92 项 GitHub 推荐，包含 33 个 MCP 和 59 项技能，来源仓库核对时均超过 5,000 Stars。发现页展示可自动添加的 18 个 MCP，包含 8 个官方 Streamable HTTP 固定地址、1 个本机固定地址和 9 个已知 STDIO 启动配置。需要从自己的应用或实例获取专用 MCP 地址的服务通过自定义 MCP 添加。50 项技能已核对 Skills.sh 下载中的 `SKILL.md` 与 GitHub 原文件，可直接安装。浏览目录不下载、不安装，也不连接外部服务。

固定地址包括 Firecrawl 的无密钥服务和 Activepieces、Baserow、NocoDB 的云端项目入口。点击添加后，Kite 尝试初始化，发现认证要求时提示登录。Penpot 使用本机默认地址，需要本机服务已启动。Crawl4AI 的 SSE 和 WebSocket 入口、Excalidraw 的 MCP Apps 编辑保留在原始快照备查。 [Firecrawl](https://github.com/firecrawl/firecrawl-mcp-server#hosted-mcp-keyless-free-tier) · [Activepieces](https://www.activepieces.com/docs/mcp/overview) · [Baserow](https://baserow.io/docs/testing/mcp-test-plan#1-connect-an-mcp-client) · [NocoDB](https://nocodb.com/docs/mcp) · [Penpot](https://help.penpot.app/mcp/#connect-your-mcp-client) · [Crawl4AI](https://docs.crawl4ai.com/core/self-hosting/#connecting-via-mcp) · [Excalidraw](https://github.com/excalidraw/excalidraw-mcp#install)

[GitHub 精选](github-curated.json)由[目录解析器](../native-market-catalog.ts)投影到发现页。发现页的安装和删除复用原 MCP 配置、技能和插件注册入口。MCP 连接沿原审批流程。推荐更新独立于已配置的 MCP 和已安装的技能。[目录测试](../../test/native-market-catalog.test.ts) · [设置 DOM 回归](../../test/isolated/native-plugins-settings-dom.test.tsx)。

## Agent Plugins 内置条目

[内置清单](../native-agent-plugin-presets.ts)保存公开仓库、复核提交和用途。添加条目时核对仓库根目录的 Agent Plugins 1.0 清单、Kite 可加载的组件以及本机和服务依赖。点击安装后按固定提交拉取，已安装的条目在原设置中管理。目录浏览使用随包数据。

## 推荐图标

[发现页](../native-plugin-storefront.tsx)按条目类型显示图标。MCP 使用官网标识的线条，技能使用 Agent Skills 官网六边形。[样式](../native-plugin-storefront.css)沿用输入框 `@` 引用的蓝色和紫色前景及底色，统一圆角和边框。插件包使用书本。图标随渲染器构建，浏览目录时只读取本地资源。

| 对应推荐 | 素材来源 |
| --- | --- |
| MCP 图标 | Model Context Protocol 项目的[官网 SVG](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/favicon.svg)，文档素材按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权，保留原线条，移除底块并按主题调整线条颜色 |
| 技能图标 | Agent Skills 项目的[官网 SVG](https://github.com/agentskills/agentskills/blob/main/docs/favicon.svg)，文档素材按 [CC BY 4.0](https://github.com/agentskills/agentskills/blob/main/docs/LICENSE) 授权，显示颜色随主题调整 |

## Cline 插件包

[随包摘录](cline-catalog.json)保留原 Cline v1 快照中的 16 条 `plugin` 记录。原快照生成于 2026-09-18T20:15:28.359Z，2026-11-28 核对的原始 SHA-256 为 `187ebe2b130e25f261a805cc5930a19e275ece2c34ab21bd9df966a566b9848c`。[原始 v1 目录](https://cline.github.io/marketplace/catalog.json)。

目录元数据采用 Apache-2.0，© 2026 Cline Bot Inc. [许可证](cline-LICENSE.txt)。[解析器](../native-cline-catalog.ts)只接收插件包，使用条目标题、简介、用途和发布者链接。补充包来源时保留许可证，核对上游快照及实际包数，并复验筛选和来源详情。
