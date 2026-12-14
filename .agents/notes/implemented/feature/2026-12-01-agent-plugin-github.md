# Agent Note: GitHub 插件的浅克隆与本地目录

Status: implemented

## Problem

[初版插件导入](2026-11-27-agent-plugins.md)通过 codeload 下载内存归档。大型公开插件包会超过固定文件和归档限额，独立 GitHub 仓库也需要逐个输入和确认。

## Decision

用户明确选择公开 GitHub 仓库后，用本机 Git 在受控目录浅克隆。缺少 Git 或克隆失败时下载 GitHub 归档。两条路径共享提交校验、分块读取与写入，以及同一提交身份和工作区权限。

直接导入的仓库在 `agent-plugins/<仓库名>` 保存单份提交的普通文件与必要元数据。旧安装可读，更新时迁移。目录无法移走时保留注册，已经撤下的目录可再次清理。删除允许与会话并行，历史恢复只接受仍存在且准确匹配的版本。归档检查、发布和删除通过后台 Worker 执行，避免大型包阻塞 Electron 主线程。

注册阶段用实际文件数投影进度。桌面回执恢复读取原仓库的当前记录，并在手动安装或更新时核对目标提交。暂时无法区分原操作结果时只允许读取结果，避免把回执丢失解释为注册失败并重新写入。

## Alternatives considered

- 始终用 codeload。用户选择优先 Git 克隆，并为未安装 Git 的客户端保留流式下载。
- 直接发布带 `.git` 的克隆工作树。发布前仍需验证提交和普通文件，避免 checkout 配置改变实际安装内容。

## Consequences

GitHub 导入依赖可用网络和磁盘。更新由安装记录和用户确认控制。Windows 曾复验 Git 拉取和缺少 Git 时用归档安装。见[桌面文档](../../../../apps/desktop/docs/preview-and-plugins.md#native-插件设置)和[服务文档](../../../../apps/service/README.md#agent-plugins-受管来源)。
