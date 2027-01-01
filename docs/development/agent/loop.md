# 核心执行循环

[机制地图](../agent-mechanisms.md) · [设计取舍](decisions.md#失败与等待) · [精简判断](simplification.md#执行循环)

**看懂一次 Run，先分清三个问题。** 模型还有工具要用吗？这一次模型请求是否需要重发？整轮工作能结算了吗？三者分别由 [Loop](../../../packages/agent/src/loop.ts)、[模型调用](../../../packages/agent/src/runtime/loop-context.ts)和 [Run 调度](../../../packages/agent/src/runtime/execute-run.ts)判断。

**从最后一次模型响应查起。** 有工具调用就看[批次如何结算](#工具调用)。没有工具调用，先排除[需要续写或重试](#模型调用)，再看[完成条件](#完成条件)。

以“读两个文件并归纳区别”为例。假设模型一次提出两个读取请求，工具都成功，下一次回答已满足要求。此时用户发了 **1 条消息**，产生 **1 个 Run、2 次主模型请求、2 个工具调用**。两个工具并行完成也只需要一次汇总请求。没有工具的直接回答通常只请求一次。普通任务没有固定追加的意图识别或完成审核模型。这里不计压缩、视觉观察或授权审核等辅助请求。

| 阶段 | 谁决定下一步 | 什么时候继续 |
| --- | --- | --- |
| ① 接纳 | [命令入口](../../../packages/agent/src/runtime/commands.ts)核对原请求和执行者 | 新工作进入 Run，活动轮引导留在原目标 |
| ② 准备 | Runtime 接收可用输入、结果与邮箱，选择历史、来源和工具 | 需要时先压缩再重读，发送前复核当前能力与输入 |
| ③ 决策 | 模型返回文本或工具调用 | 有完整调用进④，无调用且有正文但输出到顶回②，普通回答进⑤ |
| ④ 执行 | 框架按每个调用的实际约束准入，工具产生回执 | 本批结算后带结果回②。无法保存真实结果时中止 |
| ⑤ 收尾 | Runtime 接收迟到输入并核对登记条件 | 有新信息回②，等答复或结果时停等，只有条件变化时可留在⑤重查 |
| ⑥ 结算 | [Store 事务](../../../packages/agent/src/storage/sqlite/operations/core.ts)核执行权、待处理输入、执行状态和必要条件 | 通过才记为完成。迟到输入或证据变化可使结算返回前面的对应阶段 |

主、子会话共用 `driveLoop`。直接执行、[调度器](../../../packages/agent/src/run-loop-scheduler.ts)和 [Worker](../../../packages/agent/src/storage/worker/agent-loop.ts)是运行方式。恢复可以从已保存的模型请求或响应接入，手动压缩命令单独处理。

## 上下文组装

下一次主模型请求使用当前可见的历史与来源。等待中收到引导、能力变化或来源失效，旧决定可能在派发前退出。此时要按新事实重新组装。已经派发的工具仍按原调用取结果。具体来源见[上下文管理](context.md)。

判断“为什么额外调了模型”时先看请求用途。压缩生成摘要，视觉观察处理超出单次窗口的图片，授权审核判断操作资格。这些请求不能当作主模型反复决定做同一件事。辅助模型的回答也不能代替工具操作的回执。

## 模型调用

| 看起来都像“再来一次” | 真实原因和边界 |
| --- | --- |
| 模型要继续工作 | 收到工具结果后重新决策。模型可以改变方法、解释失败或再次提出调用 |
| 回复写到一半 | 无工具且结束原因为 `length`，绑定已保存片段续写。截断时若已有工具调用或缺少正文，[执行层](../../../packages/agent/src/execution/dispatch/model.ts)按流不完整处理，不能执行该批工具。若连续截断且一直满足[重连条件](../../../.agents/notes/implemented/bug-fix/2026-12-11-continuous-model-reconnection.md)，可能反复请求模型而没有工具派发。[续写测试](../../../packages/agent/test/isolated/execution/model-length-retry.test.ts) |
| 服务连接失败 | [重连策略](../../../packages/agent/src/model-attempt.ts)要求核实原失败。符合条件的普通网络重连间隔 5 秒，无固定次数上限，可取消。仅命中 `empty_response` 分类的空回复最多尝试 6 次，含首次。例如普通无工具请求只返回空正文并以 `stop` 结束。明确认证、计费或权限拒绝不走此重连 |
| 请求装不下 | 普通请求发送前若最终预算拒绝且确认未派发，可重新规划一次。服务端明确报告上下文溢出，另有一次压缩后缩小输入的机会。图片窗口另行处理 |
| 决策依据改变 | 输入、能力或来源发生变化时刷新。运行中引导中断模型时直接重新准备，普通刷新可退避等待 |

这些路径没有共用的“全局重试次数”。区分它们时核对原模型执行 ID、是否已派发、失败分类和下一次请求的来源。原请求结果未知时不能仅凭界面没有回复推断可以重发。

## 工具调用

[Loop](../../../packages/agent/src/loop.ts)按批等待各项结算，依原调用顺序处理结果。工具实际开始和结束的顺序由[派发条件](../../../packages/agent/test/isolated/execution/tool-dispatch-admission.test.ts)决定。模型一次发出多个调用不保证它们都能立即执行。

| 观察到的事实 | 同批与下一步 |
| --- | --- |
| 工具返回普通失败 | 保存失败，模型可以读到并决定如何纠正。Loop 不自动重试该工具 |
| 人工拒绝一项普通审批 | 原调用收到拒绝，同批独立项仍须自行通过权限检查。与同一授权或成组写入绑定的操作另核关联范围 |
| 已保存工具效果未知 | 阻止本批尚未开始的后续效果，等已开始项结算。下一次模型可解释未知结果。解释成功不等于外部操作成功 |
| 结果持久化失败 | 无法建立可信回执，停止正常推进，不能编造结果进入下一次模型 |
| 用户取消整轮 | 停止新工作，按真实派发状态收尾。单项操作取消只作用于相应范围 |

[工具回执测试](../../../packages/agent/test/isolated/execution/loop-tool-results.test.ts)区分了业务失败、非法返回、结果未知、保存失败和整轮取消。在线解释和[冷接续](../../../packages/agent/src/storage/sqlite/run-resume-operations.ts)有不同条件。已记录的工具结果未知允许在线解释，不能据此自动恢复未知操作。当前 Run 仍有活动执行，或 Model、Job 结果未知时，Store 会阻止成功结算。

## 完成条件

模型给出最后一段回答后，Runtime 仍要决定是否结束。最容易误判的是把下面四种行为都算成“强制模型继续”。

| 动作 | 触发条件 | 再请求主模型吗 |
| --- | --- | --- |
| 继续回答 | 新引导、已接纳答案或可交付结果到达，原请求没读到它 | 是，同一 Run 继续 |
| 等待 | [旧版轮内问题](../../../packages/agent/src/runtime/run-inbox.ts)未答，或必要条件指定要等的 Job 尚无合格结果 | 等待本身不调用。最长 30 秒的单次等待到期只重新检查 |
| 局部复核 | 评估后相关记录发生变化，或完成工具已成功，需要重新核对条件 | 通常只重算条件。无关会话活动不能充当进展 |
| 完成扩展介入 | 登记条件未满足，扩展可提供诊断、计划评审或指定工具 | 新诊断可触发下一次请求，同一扩展最近已交付的相同键不能反复触发。计划评审在收到真实答案后继续 |

**普通 `ask_user` 不阻塞原轮。** [当前会话级问题](../../../packages/agent/src/storage/sqlite/async-questions.ts)发布后可以继续独立工作。回答到达时，活动会话把它作为引导，空闲会话开启续答，跳过只结算问题。[问答测试](../../../packages/agent/test/isolated/business/task/async-question.test.ts)覆盖回答早到和晚到两条路径。

条件无法满足、没有可执行指令也没有有效等待对象时可以明确失败。普通子任务可以在父轮结束后继续。显式等待、计划依赖与空闲父轮的后续汇总分别处理。见[完成指引](../../../packages/agent/test/isolated/execution/completion-guidance.test.ts)、[引导与审批交错](../../../packages/agent/test/isolated/execution/completion-refresh.test.ts)及[无关事件回归](../../../packages/agent/test/isolated/execution/completion-unrelated-progress.test.ts)。

成功结算符合条件的主会话时，[回复文件收集](../../../packages/agent/src/runtime/final-files.ts)从最终 Markdown 链接和图片选候选，再核对类型、本轮时间、读取权限及快照。写入成功、链接可见、已收为附件是不同事实。具体类型见[交付规则](../../handbook/features/sessions.md#回复中的文件交付)。

## 计划回执与子任务

**计划等待。** [计划扩展](../../../packages/agent/src/business/planning/validation/create-plan-extension.ts)按原执行捕获的计划标识和批准摘要筛选子任务。不同来源的慢任务不再触发 `plan_child_pending`。[完成阶段](../../../packages/agent/src/runtime/execute-run.ts)保留明确依赖、等待中的引导和子报告，不自动完成步骤。

[计划完成检查](../../../packages/agent/src/business/planning/validation/create-plan-extension.ts)对每个已完成步骤的回执只读一次 Execution，分别核对执行结果和计划来源。同一项计划条件在本次检查中复用已核实的计划指针、正文和原轮批准。各子任务仍分别核对原执行、父链和计划来源，文件变化继续阻止旧回执生效。准备纠正指令时重新取证。[回归](../../../packages/agent/test/isolated/business/planning.test.ts)分别改变结果修订和来源摘要，两者都能阻止完成。最终结算仍核对读集。

## 连续失败如何处理

旧规则曾在相同工具、相同参数连续失败五次时硬停。[后续决定](../../../.agents/notes/implemented/architecture/2026-10-29-tool-results-preserve-agent-loop.md)和[执行手册](../../handbook/features/execution.md)明确取消这个阈值。[固定模型用例](../../../packages/agent/test/isolated/execution/long-running.test.ts)中，模型连续六次请求同一失败操作，第七次收到六份回执并解释失败，Run 正常完成。六次调用均由模型提出。

目前 `ToolFailureStreak` 仍在 Loop 计数，随 Worker 同步、检查点封存和[恢复](../../../packages/agent/src/runtime/recovery.ts)校验。在初审核对的执行路径中未找到据此停止或纠正模型的分支。手册仍承诺失败序列可恢复。值得先查是否能从原回执重建同一序列，减少跨线程传递。持久记录兼容性和[中断后不重放](../../../packages/agent/test/isolated/recovery/run-resume-runtime.test.ts)须保留，不能直接删字段或恢复五次上限。
