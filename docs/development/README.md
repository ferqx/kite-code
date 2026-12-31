# 开发入口

[产品手册](../handbook/README.md)与用户确认的需求定义预期。根构建、默认测试与 CI 使用[十个正式 workspace](../../scripts/runtime-workspaces.ts)。[通用 Agent 方案](../plans/unified-agent-refactor-v1.md)的开发交付范围和仍未通过的发布门禁见[验证边界](../plans/unified-agent-refactor-v1-progress.md)。

`apps/` 放客户端和本机服务，`packages/` 放共用协议、执行与界面。`native/` 放原生后端，`scripts/` 放构建、检查和发布工具，`tests/` 放跨包测试和共享夹具。单包回归放在对应 workspace 的 `test/` 下。保留的历史源码 [apps/kite-cli](../../apps/kite-cli/README.md) 已无运行依赖，当前命令行入口在 [apps/cli](../../apps/cli/README.md)。[保留范围与原因](../../.agents/notes/implemented/architecture/2026-10-26-remove-legacy-modules-retain-kite-cli.md)

## 当前模块与职责

| 模块 | 职责与入口 |
| --- | --- |
| [Trajectory](../../packages/trajectory/README.md) | 纯事件／Evidence／分页和可靠消费协议、运行时验证与确定性投影 |
| [Trace SDK](../../packages/trace-extension-sdk/README.md) | 有限消费接口、ACK 与本地 bundle 模板 |
| [AI](../../packages/ai/README.md) | 中立模型流与明确 SDK adapter |
| [Office](../../packages/office/README.md) | 内置办公技能、资源校验与 OfficeCLI 平台资产 |
| [Agent](../../packages/agent/README.md) | 唯一 Loop、Execution/Job、[独立权限模块](../../packages/agent/src/permissions/README.md)、业务记录、扩展及 I/O owner leaves |
| [Client](../../packages/client/README.md) | 公开 HTTP/SSE 准入、原身份与未知回执查询 |
| [UI](../../packages/ui/README.md) | 便携显示、公共表单与 TUI 组件 |
| [Service](../../apps/service/README.md) | 默认可信装配、HTTP/SSE、paired/daemon 与只读 gateway |
| [CLI/TUI](../../apps/cli/README.md) | 薄调用者、持久原意图、显式开发宿主及安装前门 |
| [Desktop](../../apps/desktop/README.md) | 可移植调用者与 Electron main/preload/renderer |
| [Web](../../apps/web/README.md) | 只读浏览器与敏感内容二次确认 |

运行、默认测试和真实 PTY 命令见[本地开发](local-development.md)与[测试体系](../../tests/README.md)。源码运行默认选择已构建 Terminal 候选；显式 `cli:dev`、`tui:dev`、`web:dev` 使用独立 development profile。发行和安装归[发布边界](../active/release-control.md)、[Terminal owner](../../apps/cli/docs/terminal-release.md)与[Native owner](../../apps/desktop/docs/native-release.md)。

## 源码组织与命名

先找上表中的模块，再从对应 README 进入源码和测试。公开入口负责装配和导出，在相邻目录按职责维护实现。例如 [Runtime](../../packages/agent/src/runtime.ts) 的命令分派在 [runtime/commands.ts](../../packages/agent/src/runtime/commands.ts)。[大套件](../../tests/README.md#用例结构)在原测试入口组织夹具和分组。

- [Biome](../../biome.json) 检查 JS 和 TS 命名。文件使用 `kebab-case`，JSX 和 TSX 组件可以用 `PascalCase`。函数、参数和局部变量用 `camelCase`，类型和组件用 `PascalCase`，常量可用 `CONSTANT_CASE`。外部字段、协议键和自动生成的 API 保留原拼写。
- `bun run lint` 同时执行命名和[行数检查](../../scripts/check-source-size.ts)。单个文本文件最多 2,000 行，包含测试、文档和生成接口。二进制文件与包管理器维护的 `bun.lock`、`Cargo.lock` 除外。按职责拆分源文件，生成物从对应生成器调整。
- `bun run check:source-size` 覆盖 Git 已跟踪和未忽略的新文件。`bun run check:source-size --staged` 只读本次暂存快照。提交钩子检查暂存内容，CI 检查全仓。

## 从产品问题进入实现

排查已有问题时，优先从受影响客户端的正常入口复现，使用与症状有关的平台和运行方式。用最小可重现的操作核对偏差发生在哪一步。界面问题观察症状出现前后，执行问题沿原请求核对受理、派发或结算。多个入口应呈现同一事实时，核对各自实际读取的来源、版本或切点。

无法使用原环境时，可用隔离数据走同一入口。若只能用夹具复现，说明正常入口上仍待核实的环节。已有实际执行记录按[验证细则](../../.agents/skills/document-before-commit/references/validation.md)复用。

| 用户目标或症状 | 产品定义 | 当前负责模块与验证入口 |
| --- | --- | --- |
| 提交任务、运行中引导或排队后续输入 | [执行与结果](../handbook/features/execution.md) | [Office](../../packages/office/README.md) | 内置办公技能、资源校验与 OfficeCLI 平台资产 |
| [Agent](../../packages/agent/README.md)、[Service](../../apps/service/README.md)、[CLI/TUI](../../apps/cli/README.md)；核原 Command/Run 与真实终态 |
| 切换会话、历史串入后来选择 | [会话与历史](../handbook/features/sessions.md) | [Client](../../packages/client/README.md)、[UI TUI](../../packages/ui/src/tui/README.md)、[Desktop](../../apps/desktop/README.md)；核 scope、观察 generation 和读取取消 |
| 模型选择、权限或配置与实际请求不同 | [模型与配置](../handbook/features/models-and-configuration.md)、[工具和授权](../handbook/features/tools-and-approvals.md) | [Service configuration](../../apps/service/src/configuration.ts)、[配置契约](../../packages/agent/src/config/README.md)、[AI](../../packages/ai/README.md)；活动配置与保存偏好分别核对，模型角色见模型与配置手册 |
| 审批、问题或计划答复没有继续原工作 | [工具和授权](../handbook/features/tools-and-approvals.md)、[计划](../handbook/features/planning-and-tasks.md) | [Office](../../packages/office/README.md) | 内置办公技能、资源校验与 OfficeCLI 平台资产 |
| [Agent](../../packages/agent/README.md)、[Client](../../packages/client/README.md)、对应客户端 owner；核原 Interaction/attempt/决定版本 |
| 取消后仍运行、未知结果或冷恢复 | [取消与恢复](../handbook/features/recovery.md) | [新执行边界](../active/unified-agent-boundary.md)、Agent/Service owner；核实际资源、取消域、原申请与零重放 |
| Context 压缩、Fork 或 Files 三范围恢复 | [模型与配置](../handbook/features/models-and-configuration.md)、[会话](../handbook/features/sessions.md)、[恢复](../handbook/features/recovery.md) | [Office](../../packages/office/README.md) | 内置办公技能、资源校验与 OfficeCLI 平台资产 |
| [Agent](../../packages/agent/README.md)、[Files](../../packages/agent/src/business/file-checkpoints/README.md)、[CLI/TUI](../../apps/cli/README.md)；受理与实际 publication/Job 完成分开 |
| MCP、Skills 或 Workflow | [扩展](../handbook/features/extensions.md) | [Office](../../packages/office/README.md) | 内置办公技能、资源校验与 OfficeCLI 平台资产 |
| [Agent](../../packages/agent/README.md)、[Service](../../apps/service/README.md)；目录、授权、实际装配及平台支持分别核对 |
| 自然语言操控 Native 浏览器、授权/接管、统一执行与截图 | [桌面浏览器](../handbook/clients/desktop/README.md#agent-浏览器) | [实施方案](../plans/2026-10-28-browser-computer-use.md)为已确认设计；[Desktop](../../apps/desktop/README.md)、[Browser](../../packages/agent/src/tools/browser/README.md)、[Service](../../apps/service/README.md)记录实际；全局内置技能与统一入口候选已实现，修后完整实机验收仍在进行 |
| Web 内容或敏感正文读取异常 | [Web](../handbook/clients/web/README.md) | [Web owner](../../apps/web/README.md)、[Client](../../packages/client/README.md)、[Service gateway](../../apps/service/src/development-web.ts)；只读不授予控制权限 |
| 制品启动、安装登记、SQLite 或宿主退出 | [服务生命周期](../handbook/server/lifecycle.md)、[Desktop](../handbook/clients/desktop/README.md) | [发布边界](../active/release-control.md)、Terminal/Native owner；核完整闭包、实际引擎与所属 lease |

普通局部修复先读负责 owner、相关源码和测试；跨层行为再读对应手册及[新执行边界](../active/unified-agent-boundary.md)。生产 consumer 不能依赖旧 Host/Kernel/State writer/carrier；源码、根/workspace 命令和 CI 均由独立守卫核对。测试证明实际断言，不以 build 或 fixture 代替平台和发行资格。

## 架构学习与历史追溯

[架构总览](architecture.md)、[workspace 依赖表](architecture/dependencies.md)、[拓扑](architecture/topology.md)及流程/子系统均按当前十 workspace 定位。旧实现与证据通过固定 revision 保留历史追溯；适用的安全与发布约束继续由当前 owner 和 active 维护。

[执行、后台子 Agent 与审批交互图](prototypes/execution-observability/README.md)提供当前流程推演和代表性真实测试日志的离线 HTML 查看。

追溯时区分静态 import、进程拓扑与请求/事件/提交时序；客户端缓存始终不能成为业务 authority。不得从旧计划、Note 状态或历史测试通过推导当前能力。

## 文档与验证维护

[客户端状态反馈与交互验收](subsystems/clients.md#状态反馈规范)。

[Windows 工作树清理](worktree-safety.md)说明依赖联接风险、只读检查及归档前后文件保全。

[文档同步](documentation.md) · [有效计划](../plans/README.md) · [Agent Notes](../../.agents/notes/README.md) · [测试体系](../../tests/README.md)。

局部任务沿实际 producer/consumer 扩读；影响映射提供核对候选，不要求整批文档产生 diff。阶段交付按[文档同步 Skill](../../.agents/skills/document-before-commit/SKILL.md)核对实际变化、产品与技术文档、必要验证和剩余范围。
