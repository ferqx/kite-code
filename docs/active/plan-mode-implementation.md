# Plan Mode 当前实现

状态：active

读取时机：修改计划模式、准确计划文件、方案审核、步骤回执、计划恢复或客户端计划交互时。

验证：`bun test packages/agent/test/isolated/business/planning.test.ts packages/agent/test/isolated/business/planning-files.test.ts packages/agent/test/isolated/business/planning-progress-view.test.ts apps/service/test/isolated/planning-configuration.test.ts`、`bun run typecheck`。这些是当前验证入口；实际通过与失败范围按本次运行结果保留，文件存在不代表全部场景或平台已取得资格。

产品定义见[计划与任务](../handbook/features/planning-and-tasks.md)与[工具和审批](../handbook/features/tools-and-approvals.md)，客户端操作见[TUI 计划指南](../handbook/clients/tui/guides/planning.md)。实现由 [Planning owner](../../packages/agent/src/business/planning/README.md)、[Service 装配](../../apps/service/README.md)及[现行八 workspace 边界](unified-agent-boundary.md)负责。

## 计划模式与独立权限

Planning 是计划模式。请求批准、Auto、Full 是工具权限模式。方案工具和经核验的当前方案文件编辑归入内部记录操作，在受信任的会话中直接执行。原 Run 的实施审阅独立向用户收集决定，获批后的 Shell、项目文件和子 Agent 操作继续核各自有效权限。

当前 Run 的计划要求由 Service 可信配置和原输入意图初始化为 `plan.required`。Model 上下文提供实际 Run 的计划批准事实及当前准确计划，不把 `disabled/pending/approved` 解释为 Agent 阶段或新授权。派发前仍由真实记录、原批准、独立 Permissions 与最终读集事务核验，不能依赖模型文字、摘要或客户端显示决定权限。

桌面普通输入对已有方案提供单轮修订能力，保存新版时由原 Planning owner 登记 `plan.required` 及准确原版本。同一次模型决策中并列的实施调用也接受计划门禁。完成边界以原版本和本轮成功写入为据接续审阅。

尚未获得所需计划批准时，只允许当前宿主核实的只读分析、计划管理以及准确计划文件修改。准确 Plan 文件的允许编辑由专用适配器保存为新 Planning 版本，不扩大为任意文件写入；其他文件、Shell 和子任务效果仍受原约束。子 Agent 按真实父委派继承计划义务和权限交集，不能用父计划批准替代自己的工具许可。

## 计划、批准与步骤事实

`write_plan`、`request_plan_review`、`update_plan_progress` 通过同一 Planning owner 管理原记录。正文、标题与步骤身份按当前工具合同校验。旧 `read_plan` 定义与回执供已有模型目录及历史兼容。

`planning.write` 每个版本以仅创建方式保存独立的 `plan-v<N>.md`，再保存不可变记录并以 CAS 更新 `plan.current`。普通文件编辑沿相同路径提交，旧正文仍由原文件和记录提供。历史 `plan.md` 保留原路径。审核绑定准确 plan ID、version、digest、原 Run 和 accepted Interaction；新版本需要独立审核。后继 Run、Fork、恢复后的新任务或相同计划 ID 不能借旧批准派发新效果。

`planning.update` 保存独立 progress revision。步骤完成必须引用该 Run 真实成功 Tool／Job 的原 Store、attempt、定义版本、input digest 与 result revision，并核它执行时捕获的准确计划来源；自报成功、未知效果、旧 Run 或旧计划回执不能替代。完成阶段重新读取完整计划、批准、progress 和原 receipt，最终事务核验后才可完成原 Run。

交互式 `/plan` 可在最后一个步骤回执写入时确认方案完成。完成候选和最终核验沿 [Planning owner](../../packages/agent/src/business/planning/README.md) 的既有条件处理。

模型提交无法核验的当前进度引用时，Planning 仅从本次已封存请求中的同轮成功回执或已封存恢复进度取得修订号。登记完成时可采用目标步骤在紧邻下一修订中进入进行中的回执，两份引用都须实际出现在该次模型请求中。原进度写入仍做 CAS，跨域及不满足交接条件的引用均拒绝。缺少可核实完成记录时，轮次返回计划进度专用失败原因，已有执行结果保留。

新建独立计划可省略版本引用，以会话当前指针的观察修订进行原子比较与交换。已有计划 ID 的修订仍需当前版本引用。新登记的交互式计划和默认流程中的实施审核，在派发有副作用的工作前核验对应获批版本已保存的开始进度。该读取加入现有派发条件读集，同一运行时记录供桌面摘要即时刷新。

稳定计划来源及批准摘要独立于实时进度。已采用同轮压缩点时，运行时按原计划、进度修订和已保存回执核实已完成步骤，将恢复的进度作为独立来源纳入正常模型请求。派发门禁核对该次模型实际收到的来源及最新记录；历史摘要和任意文本不能代替证据。压缩后的原用户要求和有效父委派仍按原来源保留。证据不足时报告未知，避免靠重跑原操作找回结果。

## 文件异常、反馈与客户端

准确计划文件与持久记录不同步、发布未完成或外部修改时，阻断新的执行效果。文件已经发布后发生记录或读取错误必须保留原结果未知与实际字节，不得宣称未写入后重投。恢复沿 pending 记录中的准确文件核对原版本和原独立权限。已占用且内容不匹配的目标保留实际字节。普通查询不重放操作。

方案审核的原 `approve/revise/deny`、实际 mode 和完整反馈交回后继 Model。Planning 保存原轮已接受的审阅，核实修订后的当前版本确由该轮成功保存。如果模型在保存新版后直接提交最终回复，现有完成边界派发原 `planning.review` 工具，等待真实决定后恢复普通执行循环。没有额外模型请求、工具审批或虚构的聊天消息。用户停止原 Run、工具被拒绝及普通问答各自沿当前 Loop 和回执合同处理。 [修订交接决定](../../.agents/notes/implemented/architecture/2026-12-06-planning-review-and-progress-handoff.md)

TUI、Native 和 Web 的实际操作入口与能力差异由各自手册负责。查看历史、客户端选择计划意图、显示旧方案或重新打开会话，都不能生成批准或回放效果。

## 历史机制

删除前的 Kernel Task、事件 reducer、PlanDocument V2、旧 `update_plan`、阶段 ceiling、专用验证工具和固定 completion guard 不定义当前实现。相关历史理由保留在[原计划生命周期](../../.agents/notes/implemented/process/2026-07-02-plan-lifecycle.md)及[旧 Shell 审批队列决定](../../.agents/notes/implemented/bug-fix/2026-08-25-shell-sandbox-durable-approval-queue.md)；它们仍有价值的准确身份、未知结果、数据保护与独立授权要求由上文和当前 owner 承接，不能据旧事件或旧 TUI 行为恢复另一套执行阶段或审批规则。
