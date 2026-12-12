# Agent Note: Agent Plugin presets and shallow Git import

Status: implemented

[Marketplace V1 取舍](../../proposed/architecture/2026-12-02-marketplace-v1-plugin-lifecycle.md)计划支持同仓库多包。现有固定提交、Worker 和原回执核对继续适用。

2026-12-03 起，产品内置精选清单和固定预设安装入口已退役。浅克隆、准确提交校验与现有安装记录仍供受管安装使用。见 [Marketplace 取舍](../../proposed/architecture/2026-12-02-marketplace-v1-plugin-lifecycle.md)。

## Problem

[初版插件导入](2026-11-27-agent-plugins.md)通过 codeload 下载内存归档。大型公开插件包会超过固定文件和归档限额，独立 GitHub 仓库也需要逐个输入和确认。

## Decision

用户选择由产品提供可安装的固定提交目录。安装由用户点击发起，并沿原 Profile 发布记录。用本机 Git 在用户配置目录浅克隆准确提交，缺少 Git 时直接下载 GitHub 归档。两条路径共享提交校验、分块读取与写入，以及同一提交身份和工作区权限。

为简化安装和卸载，每个新安装只在 `agent-plugins/<仓库名>` 保存该提交的文件与必要元数据。旧安装可以继续读取并在更新时迁移。当前仓库目录无法移走时保留原注册，已经撤下的目录可再次清理。删除允许与会话并行，历史恢复只接受仍存在且准确匹配的版本。这个决定替代[初版保留历史快照](2026-11-27-agent-plugins.md)的做法。归档检查、发布和删除通过后台 Worker 执行，避免大型包阻塞 Electron 主线程。

注册阶段用实际文件数投影进度。桌面回执恢复读取原仓库的当前记录，并在手动安装或更新时核对目标提交。暂时无法区分原操作结果时只允许读取结果，避免把回执丢失解释为注册失败并重新写入。

发现目录中的 MCP、技能和预设插件直接使用已核对的数据执行安装。独立 MCP 的添加意图包含连接，清单不足以支撑自动添加的条目留在原始快照。安装插件后仅检查原会话中已准入的远程 MCP。登录弹窗来自明确的 OAuth 要求，授权成功后继续原服务的连接。自定义来源的配置在设置中管理。

## Alternatives considered

- 始终用 codeload。用户选择优先 Git 克隆，并为未安装 Git 的客户端保留流式下载。
- 首次启动下载并启用所有内置项。用户选定只显示目录，逐项显式安装。
- 直接发布带 `.git` 的克隆工作树。发布前仍需验证提交和普通文件，避免 checkout 配置改变实际安装内容。

## Consequences

插件安装依赖可用网络和磁盘。更新仍由安装记录和用户确认控制。Windows 复核覆盖 Git 拉取、缺少 Git 时用压缩包安装 Hyperframes、发现页的安装交互、真实浏览器工具及公开文档 MCP。验收边界见[桌面文档](../../../../apps/desktop/docs/preview-and-plugins.md#native-插件设置)和[服务文档](../../../../apps/service/README.md#agent-plugins-受管来源)。
