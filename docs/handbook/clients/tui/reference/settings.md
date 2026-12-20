# TUI 设置参考

| 设置 | 入口 | 范围和生效 |
| --- | --- | --- |
| Provider / 模型 | 首次配置、`/model` | 保存期望配置。引导、明确恢复和新轮次采用新值，已派发的工作沿用原配置 |
| 推理深度 | `/effort` | 轻度、中、高、极高、Max、Ultar；对应 low/medium/high/xhigh/max/ultar，参数效果由模型服务决定 |
| 权限 | `/permissions` | 控制执行审批方式；不替代工作区信任 |
| 计划模式 | `/plan`、Shift+Tab | 控制规划阶段，与权限分开 |
| 语言 | `/language` | `system`、`zh-CN`、`en-US`；终端客户端偏好 |
| 主题 | `/theme` | teal、blue、purple、cyan、mono 配色；不改变对话数据 |
| MCP | `/mcp` | 配置范围、连接、认证按当前条目提供的操作 |

终端偏好保存在用户主文件 `~/.kite-code/kite-code.jsonc` 的 `ui` 分组，跨 Profile 共享。修改语言、主题不改变模型或权限。保存期间保留原偏好面板和已确认的选择。

配置保存失败需要修正权限或配置内容。手工编辑时保留合法 JSONC，不在共享截图或日志中暴露凭据。具体配置含义见[共享配置](../../../features/models-and-configuration.md)。

功能开关不是通用解锁方式；CLI 不接受旧的 `--feature` 覆盖入口。被禁用或未提供的能力不能仅凭旧文档启用。

## 手工配置位置与模型字段

模型配置唯一位于 `~/.kite-code/kite-code.jsonc`，切换 Profile 或工作区不会改变该位置。`/model`、`/effort` 与首次配置均修改这份用户文件；项目文件不提供模型覆盖。项目 `.kite-code/kite-code.jsonc` 中其他受支持配置仍按其范围生效。首次配置优先使用交互入口，不在项目文件中提交真实凭据。

### 模型和资源选择

模型连接位于 `providers.<别名>`，模型目录位于该连接的 `models` 对象。全局默认模型使用 `agent.model`，例如 `local:qwen3:32b`。密钥通过系统凭据库管理，文件仅保存引用。工具、技能和 MCP 选择分别位于 `agent.tools`、`agent.skills`、`agent.mcp`。字段取值和覆盖规则见[配置范围](../../../features/models-and-configuration.md#配置范围)。

仍使用旧的 `provider` 或顶层 `models[]` 时，在仓库根目录执行 `bun run config:migrate` 预览并按[一次性迁移旧配置](../../../features/models-and-configuration.md#一次性迁移旧配置)转换。

## 统一入口设置

`bun run tui:dev` 和正式 TUI 的 `/model`、`/effort`、首次配置统一使用用户级模型 API，不按 Workspace 保存。所有配置可用的模型均提供完整 effort 档位，实际请求发送 `reasoning_effort`；模型服务决定如何处理。清除 override 后以重读事实为准。操作见[模型设置](../guides/models-and-settings.md#统一-tui-的模型设置)。

统一 TUI 的 `/theme`、`/language` 保存到用户 `~/.kite-code/kite-code.jsonc` 的 ui 对象，字段分别为 `colorPreset` 和 `language`；基础 `theme` 可手工配置 dark/light。缺文件默认 blue/system/dark；非法或损坏文件不自动覆盖。每次保存使用读取时文件 revision，冲突需重读后再明确选择。显示偏好与模型配置共用主文件，保存只修改相应字段。用户主文件独立于 Profile 备份。
