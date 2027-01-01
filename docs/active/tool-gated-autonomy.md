# 工具可见性、授权与执行

状态：active

读取时机：调整工具装配、模型工具声明、原调用派发、完成条件或子任务权限时。

验证：当前正式链路使用 `bun test packages/agent/test/isolated/permissions/policy.test.ts packages/agent/test/isolated/permissions/shell-scoped-permissions.test.ts apps/service/test/isolated/web-permissions.test.ts packages/agent/test/isolated/execution/authorization-check.test.ts`、`bun run typecheck`。

模型工具按[可信装配](../../apps/service/src/configuration/create-run-binding.ts)和原轮配置选入。声明、参数、实际权限、派发与结果核验分别负责不同事实。修改工具行为时核对暴露给模型的描述和 schema，遵守[工具及系统提示词变更规则](../../AGENTS.md)。不允许用模型自报结果、历史可见性或目录声明代替真实执行凭据。

子任务发信只提交消息，不申请父会话续轮。空闲父会话按已有的完成订阅接收同批结果，仍须核实原委派、当前历史和接续资格。[核实报告来源](../../apps/service/src/planning-configuration.ts)时，普通消息回执不能替代已接纳的完成报告。用户输入、停止与结果未知的处理规则保持不变。

正式 CLI/TUI/Native、Service 和唯一 Agent 使用请求批准（`accept_edits`）、自动审核（`auto`）、完全访问（`full`）三策略，旧 raw `ask` 输入与持久控制明确拒绝。Shell 的单次 filesystem/network 请求由最终接纳的权限快照决定实际范围；未知脚本不取得“已证明只读”资格，默认范围由 OS 拦截越界，失败不自动扩权重放。Auto 的 `ask_user` 是审核决定中的人工回退，普通 `ask_user` 工具仍只提供信息，不构成第四种权限。

当前行为与验证归[工具手册](../handbook/features/tools-and-approvals.md)、[Service](../../apps/service/README.md#默认-shell-装配)、[Jobs](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)和[授权溯源](authorization.md#新运行的宿主授权与危险-shell-审核)。下面保留旧 Kernel/SAQ 的机制与仍适用理由；其中旧 phase、`uncertainEffects` 与 Full 人工确认矩阵不用于推导新正式 Shell 权限，平台与资源门禁保持独立。

工具调用必须先保存完整响应。等待后重新核对来源和授权。普通失败交回模型处理，效果未知时先核实原调用，不以新请求绕过。见[工具执行与调度](../development/agent/tools.md)、[完成条件](../development/agent/loop.md#完成条件)和[存储读集](../../packages/agent/src/storage/sqlite/requirements/README.md)。
