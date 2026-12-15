# Kite Code

[English](README.md) · **简体中文**

**从任务到交付，留在一个桌面工作区。**

Kite 是一个能查网页、改代码、做文件的桌面 AI 智能体。选一个项目目录、挑一个模型，告诉它你要什么结果。过程在会话里看，代码差异在侧栏审，做好的文档能直接预览和另存。

[从源码运行桌面版](#从源码运行桌面版) · [桌面使用手册](docs/handbook/clients/desktop/README.md) · [开发与发布状态](docs/active/release-control.md)

## Kite 可以帮你做什么？

| 你交给 Kite 的任务 | 你可以拿到什么 |
| --- | --- |
| **做一次技术调研。** 根据官方文档比较两个库，给出选型建议。 | 一份带来源的对比结论；浏览面板可同时打开原网页，方便核对。 |
| **修一个仓库里的问题。** 找出测试失败原因，只改必要的代码，然后复跑。 | 可审阅的文件差异和测试结果，提交前自己确认。 |
| **交付一份文件。** 把笔记整理成一页简报，或把数据做成电子表格。 | 能预览、另存的文件，之后也能从[资料空间](docs/handbook/clients/desktop/README.md#资料空间)找回。 |

按任务选择[模型提供商](docs/handbook/features/models-and-configuration.md)，自己决定 [Agent 可以做哪些操作](docs/handbook/features/tools-and-approvals.md)，需要时再接入[技能和 MCP](docs/handbook/features/extensions.md)。会话按项目组织，交付文件不用回到长聊天里翻找。

## 从源码运行桌面版

Kite Desktop 正在面向 **macOS 和 Windows** 开发。要试用当前桌面版，请从源码启动；GitHub Releases 上的旧终端预览不是当前桌面安装包。

在仓库根目录使用 **Bun 1.4.4**、**rustup** 和系统构建工具（macOS：Xcode Command Line Tools；Windows：MSVC Build Tools 和 Windows SDK）。固定工具链和排错步骤见[本地开发指南](docs/development/local-development.md)。

```bash
bun install --frozen-lockfile
bun run build
bun run desktop:dev
```

1. 在「设置 → 提供商与模型」添加模型提供商，选择一个已启用的模型。
2. 打开一个可安全试用的项目目录，新建对话，发出下面这条任务。
3. 先核对它指出的文件和命令，再决定要不要让它跑测试或改代码。

> 请阅读这个项目的 README 和测试配置。说明项目做什么、入口在哪里，并推荐一条最小的验证命令。先不要改文件，也不要执行命令。

## 继续了解

- [产品手册](docs/handbook/README.md) · [桌面浏览器](docs/handbook/clients/desktop/README.md#agent-浏览器) · [客户端能力对照](docs/handbook/capabilities.md)
- [开发文档](docs/development/README.md) · [CLI](docs/handbook/cli/README.md) · [TUI](docs/handbook/clients/tui/README.md) · [只读 Web](docs/handbook/clients/web/README.md)
