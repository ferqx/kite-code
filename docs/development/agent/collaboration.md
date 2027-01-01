# 多 Agent 协作

[机制地图](../agent-mechanisms.md) · [设计取舍](decisions.md#委派与汇总) · [精简判断](simplification.md#多-agent-协作)

**先看用户希望协作者收到一条信息，还是实际开始工作。** 再区分本次工作已经受理、子任务已经结束、父模型已经收到结果这三个时间点。

**从父轮追到子轮。** 用派发回执定位目标，再查[生命周期](#子-agent-生命周期)和[报告投递](#通信与等待)。父轮结束时仍有子轮运行，另查[启动恢复](recovery.md#父轮结束后仍有独立子轮)。

## 一次委派怎样完成

假设父 Agent 把“核对接口”和“检查文档”分别交给 A 和 B。A 较早完成，B 中途发来一个问题。

```text
父轮提交两次委派 → 各自取得目标与本次工作回执
    ├─ A 的子会话 → 执行 → 结算 → 完成报告
    └─ B 的子会话 → 发问题 → 继续工作 → 结算 → 完成报告
                                      ↓
父轮仍活动 → 在安全检查点接收可用消息和结果，可先收到 A
父轮已空闲 → 普通问题留在邮箱，合格的同批完成报告可启动一次汇总
有新用户输入 → 用户工作优先，符合条件的活动轮接收尚未消费的材料
```

若 B 必须得到答复才能继续，父轮又已空闲，普通消息不能保证有人马上回答。父任务应提前给足必要材料，明确阻塞时交付已核实的进展和缺口。不能仅凭“已发信”承诺协作者正在处理。父轮已接纳的报告不会再作为新报告重复消费。[完成通知测试](../../../packages/agent/test/isolated/business/task/collaboration-notifications.test.ts) · [默认 Service 汇总测试](../../../apps/service/test/isolated/task-configuration.test.ts)

## 子 Agent 生命周期

新子任务有独立会话和执行轮次，复用[同一个执行循环](loop.md)。父侧通过一个 Job 跟踪它，负责激活、观察、取消和结果交付。子 Agent 没有第二套独立的模型循环。

| 要查的问题 | 使用的身份 | 为什么需要单独保留 |
| --- | --- | --- |
| 找哪位协作者？ | 父会话中的稳定 `target`，例如 `a2` | 名字可重复，空闲后还能继续联系同一协作者 |
| 历史保存在哪里？ | 子 Session | 续作保留对话，不自动复制父会话全部历史 |
| 哪一轮在执行？ | 子 Run | 活动引导沿用原轮，空闲续作开新轮 |
| 跟踪哪一次工作？ | `work_ref` 指向父侧载体，派发标识关联具体工作和报告 | 旧轮成功不能证明新轮已完成，不能按最新一条回复猜结果 |
| 发生过什么操作？ | 原命令、Execution 与回执 | 重试和恢复时找回原操作，防止重复创建或执行 |

[工具入口](../../../packages/agent/src/extensions/task/index.ts)选择角色，[宿主](../../../packages/agent/src/extensions/host/action.ts)先查原调用回执、直接父子关系和容量，[Store](../../../packages/agent/src/storage/sqlite/child-operations.ts)登记子会话、启动命令和父侧 Job。[激活](../../../packages/agent/src/runtime/child-agents.ts)确认已有持久子 Run 后，内置创建或空闲续作才向父模型报告启动。此时首个子模型请求仍可能在等待。

| 操作 | 发生什么 | 配置与名额 |
| --- | --- | --- |
| 新建 | 新子 Session、载体和 Run | 按当前父轮与所选角色装配，先预留名额 |
| 给活动子任务续作 | 绑定当前子 Run，在安全边界接收引导 | 沿用名额，不能用新任务替换已派发效果 |
| 给空闲协作者续作 | 同一子 Session 中创建后继载体和新 Run | 按当前能力重新装配，保留原只读上限，占新名额 |
| 冷恢复 | 核实并继续原载体和检查点 | 核对原角色、模型、工具、来源和权限，重建已占名额。不能用新配置冒充旧决定 |

如果观察时子任务还在运行，提交续作时恰好正常结束，宿主核对同一前驱的结算，再决定能否启动后继。期间发生取消、未知结果或目标变化时，不能悄悄改投其他工作。之后显式针对已空闲协作者的新请求另行判断。[活动交错](../../../packages/agent/test/isolated/business/task/collaboration-immediate-dispatch.test.ts) · [新轮配置](../../../apps/service/test/isolated/child-followup-current-binding.test.ts) · [原轮恢复](../../../apps/service/test/isolated/child-followup-exact-recovery.test.ts)

## 通信与等待

| 用户意图 | 操作 | 何时产生新工作 |
| --- | --- | --- |
| “找人查一下接口” | `spawn_agent` | 创建并启动新协作者 |
| “告诉 A，接口改到月底上线” | `send_agent_message` | 普通消息只转告事实，入队不证明已读 |
| “让 A 按新日期重新核对排期” | `follow_up_agent` | 活动子轮接收引导，空闲时在原会话开新轮 |
| “A 做到哪里了” | `list_agents` | 只读状态，不消费报告、不启动任务 |
| “停止 A 现在的工作” | `interrupt_agent` | 选中受理时的活动或排队工作，停止后仍能复用协作者 |

普通消息沿直接父子关系传递，同级不能直接互发。消息先入队，原发送工具成功结算后才可收件。方向和入队时的收件人状态决定后续行为。

- **子发父。** 活动父轮在检查点接收。空闲时不单独开父轮，下一次符合条件的用户轮或汇总轮可以接收同一上下文选择下的未读来信。消息不赋予新权限，也不代替子任务完成报告。
- **父发空闲子。** 消息留在邮箱，显式续作时按已确认的范围接收。重试同一续作不会顺带接纳后来才到的消息。
- **父发活动子，确认迟到。** 若入队时已指向准确活动轮，该轮在发送回执确认之前正常结束，符合条件时可在原来的子会话补送并唤起一次。必须核对原目标和确认记录，不能复活停止的任务。[迟到补送](../../../packages/agent/src/runtime/confirmed-mail.ts) · [中断回归](../../../packages/agent/test/isolated/business/task/late-mail-resume.test.ts)

[邮箱接收](../../../packages/agent/src/runtime/run-inbox.ts)区分普通邮件和带来源的完成结果。前者传递信息，后者由原派发订阅产生，随原回执接收。默认 Service 在派发时记录合格的空闲汇总许可。没有该许可时，报告可留给符合条件的活动轮。汇总轮后续的工具操作仍按当前权限判断。查看目录、读取事件、报告已入库，都不能证明父模型已收到正文。[报告调度](../../../packages/agent/src/runtime/job-reports.ts) · [用户轮优先](../../../packages/agent/test/isolated/business/task/human-work-runtime.test.ts)

默认 Service 新轮隐藏 `wait_agent`，通过完成通知收取结果。Core 仍可服务兼容的已封存调用和显式嵌入。观察超时只结束本次等待，不能推断工作停止。旧调用能否恢复还取决于原工具和配置是否可核实。不能从接口存在就推断当前默认模型可以调用。[协作工具说明](../../../packages/agent/src/extensions/task/README.md)

## 共享资源

- **角色和模型。** 默认只有主 Agent 能新建直接子 Agent，不能递归委派。默认角色 `general` 处理通用任务，`explore` 受只读任务上限约束。角色未指定模型时继承直接父轮实际生效的模型。子任务不获得根会话的提问、浏览器和电脑交互能力。[角色测试](../../../apps/service/test/isolated/default-task-roles.test.ts) · [层级测试](../../../apps/service/test/isolated/child-single-level.test.ts)
- **上下文。** 新子会话继承创建时的执行根和已保存的指令快照，子目录按自己的工作激活。委派正文要带上必要目标、文件引用、用户决定和限制。父会话后来的回答不会自动变成子任务输入。
- **工具与授权。** Skill 以父级已选择的能力为上限。MCP 的来源选择、连接许可、实际连接和业务调用分别判断。复用会话同意不代表总会共用连接。参见[共享许可](permissions.md#主子-agent-怎样共享许可)和[技能继承测试](../../../apps/service/test/isolated/child-skill-capability-inheritance.test.ts)。
- **文件。** 两个子会话可以写同一工作区。单个模型批次内的排序不能隔离其他写入者。冲突后按已成功的部分、需要重读的部分和真正未知的效果分别处理，不整批重做。

## 并发上限、取消与恢复

默认 Service 按主会话统计已预留和正在使用的名额，`agent.maxSubagents` 默认 3。相同主会话跨轮共用占用数，各新父轮启动时读取自己的上限。不同主会话独立计算。新建或空闲续作满额时直接返回 `child_capacity_full`，不会替模型暗中排队。部分可信嵌入有按父 Run 排队的路径，不能用其用例推断默认客户端。[配置手册](../../handbook/features/models-and-configuration.md) · [容量实现](../../../packages/agent/src/runtime/capabilities.ts)

名额约束同时占用的工作数。固定模型与 SQLite 的[连续创建测试](../../../packages/agent/test/isolated/child/history-runtime.test.ts)先经历一次失败和一次取消，再完成 1,001 次工作，合计 1,003 个独立子会话复用一个名额。它验证名额回收，不代表可同时运行 1,003 个子任务。

- 父轮正常回答可以早于子任务结束。子模型写出最终答复时，仍可能有附着工作没有结算。父侧载体要等该子任务范围内的附着工作完成，独立后台 Job 有自己的生命周期。[附着与分离测试](../../../packages/agent/test/isolated/business/task/attached-job-settlement.test.ts)
- 指定子任务的停止只作用于准确范围。普通取消沿附着关系传播，根级全停、删除和服务关闭另有范围。激活前已确认未启动可以释放名额。尚不能确认是否已经启动或停止时，保留原工作等待核实。[取消手册](../../handbook/features/recovery.md#子-agent-生命周期) · [激活取消](../../../packages/agent/test/isolated/child/runtime.test.ts)
- 新子 Run 没有统一的 30 分钟截止时间，旧任务保存的期限仍需尊重。[旧测试标题](../../../packages/agent/test/isolated/child/deadline-store.test.ts)仍提到三十分钟，实际新轮断言为 `null`。工具自身的超时仍有效。
- 崩溃后先核对原回执。已确认回滚的终态写入可重试写记录，丢失答复时先查原效果，不能重启子任务来补一份报告。[终态写入](../../../packages/agent/test/isolated/child/terminal-write.test.ts) · [默认服务恢复](../../../apps/service/test/isolated/current-child-resume.test.ts)

## 邮箱与计划依据

| 范围 | 已经共享的工作 | 仍须独立核验 |
| --- | --- | --- |
| 已复用收件范围 | [邮箱收件](../../../packages/agent/src/storage/sqlite/agent-mail-operations.ts)把本次读取的 `adoption` 传给 `runPredicate`。待收检查和列表查询各自读取一次 | 保留入队与确认两个截止位置、收件人和上下文选择检查 |
| 已限定等待范围 | [计划完成检查](../../../packages/agent/src/business/planning/validation/create-plan-extension.ts)只等待能匹配本次获批计划来源的直接协作者，完成纠正也只列出匹配且未引用的成功执行 | [对照用例](../../../packages/agent/test/isolated/business/planning.test.ts)区分批准前后的同版本来源。没有步骤绑定时，不按任务名称推断同一批准下的步骤归属 |

旧报告仍有只读查询入口，不能据此推断当前每次请求都会先扫描旧报告。[现行接收](../../../packages/agent/src/runtime/job-reports.ts)要求核对邮箱版本和结果来源。
