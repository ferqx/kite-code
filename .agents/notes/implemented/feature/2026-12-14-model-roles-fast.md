# Agent Note: 模型角色与快速模型档位

Status: implemented

此决定的运行时适用范围限于历史封存任务；[新任务沿用任务模型](../simplification/2026-12-25-run-model-for-title-and-approval.md)，桌面角色设置及相关标记已删除。

## Problem

Kite 原先一次 Run 只绑定一个主模型，会话自动标题和默认自动审核也沿用该模型或来源 Run 的模型。用户希望为低风险辅助调用指定独立模型：只增加 `fast` 角色，用于会话标题与自动审批（自动审核），主对话、子 Agent、压缩摘要和模型搜索保持默认模型。约束来自现有模型链条：模型配置只来自 `~/.kite-code/kite-code.jsonc`，无内置模型目录或按名称猜测；Run 开始时封存配置快照与模型绑定摘要，恢复时核对；自动审核使用独立审核 preset、期限和失败关闭语义；同一会话首个 Run 锁定主模型协议；配置错误或模型不可用时不静默切换模型。

## Decision

- 用户配置增加闭合的 `modelRoles.fast`：只接受 `fast` 角色的 `model`、可选 `reasoningEffort` 以及可选 `purposes.sessionTitle`／`purposes.autoApproval` 覆盖；Provider 形式使用现有 `别名:模型名` 或 `{ provider, name }` 引用，装配形式填写模型 ID。配置读取时归一化为模型 ID，引用、字段或档位（含连接已启用档位规则）无效时按坏配置拒绝并保留原文件字节；`~/.kite-code/kite-code.jsonc` 仍是唯一来源，项目配置剔除 `modelRoles`。
- 快照投影冻结归一化的闭合 `modelRoles` 并纳入原 digest；字段缺省或为空时不写入该键，旧配置 digest 保持不变。Run 启动时用生效配置解析主模型与 `fast` 的默认自动审核目标，把后者作为默认自动审核的适配器、审核 preset、checker 身份与模型 ID；未配置或使用显式自定义审核器时保持原有业务模型与连接行为。
- 默认自动审核在角色或用途覆盖显式设置 `reasoningEffort` 时使用该档位，否则保留现有规则（adapter 支持时 `low`，否则省略）；仍省略 `maxOutputTokens`，期限、重试、拒绝和技术失败不执行的语义不变。审核目标不可用时的原拒绝策略已由[会话模型接替审核](2026-12-18-auto-approval-session-model.md)替代，角色校验、标题及封存规则仍适用。
- 会话自动标题从来源 Run 封存快照读取 `purposes.sessionTitle` 或 `fast` 目标及其思考强度，通过扩展后的 `titleSource` 校验目标模型绑定摘要与传输摘要；标题失败保留已有标题或占位，不阻断会话也不回退默认模型重试。用途覆盖按其完整目标解析，未写档位时不继承 `fast` 基础档位。
- 角色目标可跨 Provider 连接服务内部辅助调用，不改变会话主模型协议锁定。每次调用继续记录实际模型 ID、路由与思考强度。活动 Run 与恢复使用封存的角色配置和审核 preset，变化按既有 `recovery_configuration_changed` 规则拒绝。
- 设置 API 新增单一 `modelRole` 操作（`role: 'fast'`，值为归一化角色配置或 `null`）与 `ModelSettingsView.modelRoles` 安全事实；Provider 格式写回原始别名路由引用，装配格式保存模型 ID；本机凭据与路由身份保持宿主私有。删除仍被角色引用的连接返回 `provider_model_role_in_use` 并阻止，禁用模型允许但后续新 Run 无法使用该角色目标。
- 客户端在模型选择器显示「快速」角色徽标与用途摘要（桌面与 TUI），桌面设置侧栏新增独立「模型角色」分类，复用输入区共享的组合模型选择器编辑快速模型、思考强度与用途覆盖（模型列表顶部提供跟随上层选项，浮层挂在设置对话框内），复用同一模型设置读取端口和写入门禁；TUI 只读展示。当前行为与配置说明见[模型与配置](../../../../docs/handbook/features/models-and-configuration.md#会话标题与自动审批的模型)、[工具与审批](../../../../docs/handbook/features/tools-and-approvals.md)及 [Service owner](../../../../apps/service/README.md)。

## Alternatives considered

- 完整照搬 omp 的多角色表（`smol`、`slow`、`vision`、`plan`、`commit`、`task`、`tiny` 等）：首期只有标题和自动审批两个真实消费者，额外角色没有可观察行为且扩大配置与验证范围；因此只保留 `fast` 一个角色。
- 按 Zed／Aider 的按功能顶层键配置：无需角色概念，但用户已确认采用单一 `fast` 角色；因此在 `fast` 内以封闭的 `purposes` 支持按用途覆盖，而非新增顶层功能键或角色。
- 自动挑选廉价模型或默认回退：OpenCode 的 `small_model` 自动选择和静默回退曾掩盖配置错误，Cursor Auto 依赖服务端路由；这与仓库不猜测模型、不静默替换的原则冲突，因此保持显式目标解析与失败关闭。
- 采用 omp 的 `provider/model:effort` 字符串后缀、`@role` 别名或回退链：后缀与现有 `别名:模型名` 及带冒号的模型名有歧义，别名和回退链首期没有额外角色或已确认需求，且会增加封存与实际调用追踪复杂度；因此改用对象字段 `reasoningEffort` 和单目标解析。
- 把快速模型选择写入会话输入区：会与输入区「只选择下一轮主模型和思考强度」的语义混淆；因此角色属于全局用户配置，由设置页或配置文件修改。
- 角色页复用 `settings-card`／`settings-row` 布局、`NativeSettingsHeading`、`NativeModelSettingsFeedback`、`SettingsNavigationIcon` 的 `roles` 图标与公开组合模型选择器 `ModelEffortSelector`（补充可选继承项、对话框容器挂载与名称前缀），避免自建平行模型／档位控件和样式；模型选择器角色徽标复用共享 `Badge`。

## Consequences

- 不配置 `modelRoles` 的旧配置、旧 Run 与旧会话行为及配置 digest 不变；启用后主对话、子 Agent、压缩摘要和模型搜索继续使用默认模型。
- 将自动审核路由到快速模型会以审核能力换取成本或延迟；用户需显式配置，失败仍不批准且不自动回退，审核质量取决于所选模型与思考强度。
- `fast` 同时服务标题和自动审核；未设置 `purposes` 覆盖时两者共享目标模型，需要不同能力时需额外配置用途覆盖，配置与 UI 复杂度随之增加。
- 角色引用被禁用或删除的模型时不改写用户配置，新 Run 会明确失败直到用户改选、清除角色或恢复模型可用；删除被引用连接被阻止。
- 验证：已新增或更新配置快照、用户配置归一化、设置读写与连接删除保护、自动审核路由与失败拒绝、会话标题路由、桌面选择器与角色设置 DOM、TUI 模型面板等回归；`bun run typecheck`、`bun run check:unified-api`、`bun run check:source-size`、`bun run check:unified-agent-boundary`、`bun run check:docs` 及受影响测试通过。真实 Provider 与完整安装窗口未作为本次验证范围；`bun run lint` 有既有风格警告，未发现新增错误。
