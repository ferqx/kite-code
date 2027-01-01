# 输入与会话

[机制地图](../agent-mechanisms.md) · [设计取舍](decisions.md#输入与交付) · [精简判断](simplification.md#输入与会话)

界面回显、服务端受理、输入应用、模型实际收到和工作完成是五个不同的时点。

先看[投递目标](#follow-up--steer)，再用原 Command 查[受理与应用](#一条输入怎样到达模型)。已应用但界面不对时，核对[历史选择](#消息与历史)和[刷新状态](#刷新断线和读取失败)。

## Session / Run

| 身份 | 用来回答 | 例子 |
| --- | --- | --- |
| Store、Workspace、Session | 哪份数据、哪个工作区、哪段对话？ | 切到 B 会话以后，A 的迟到回执仍归 A，不能清除 B 的草稿 |
| Command | 用户提交的是哪一次意图？ | 两次主动发送相同文字可以产生两个命令。丢失回执时沿用原 ID 查询 |
| Run | 哪轮工作在进行？ | 一轮可以请求模型多次。运行中引导不另开一轮 |
| Context selection | 本次输入依据哪一段有效历史？ | 编辑或回退改变当前选择。旧页面的操作不能自动套用新历史 |
| Message / Execution | 对话中保存了什么，实际执行了什么？ | 工具回执与模型调用按来源配对，消息存在不代表工具已成功 |

创建会话确定工作区、主体、会话身份和初始历史选择。第一次业务输入另有原命令。普通输入直接交给业务 Agent，不单独调用意图分类模型，也不会仅凭正文里出现“先停一下”就提交取消命令。[会话手册](../../handbook/features/sessions.md) · [普通输入测试](../../../packages/agent/test/isolated/business/task/human-work-runtime.test.ts)

## Follow-up / Steer

| 用户意图 | 命令 | 受理后的行为 |
| --- | --- | --- |
| 在空闲会话开始工作 | `run.start` | 应用时创建自己的 Run |
| “这轮结束后再检查一下” | `input.follow_up` | 记录准确前驱 `afterRunId` 和历史选择，等会话可执行后按队列顺序开新轮 |
| “这轮就按新条件继续” | `input.steer` | 绑定 `targetRunId` 与历史选择，在原轮安全检查点应用。目标已停止时可返回 `input_target_stopped`，不能自行改投后续 Run |

以一条“再检查一下测试”为例，后继输入不打断当前回答，原轮结束后按队列顺序开新轮。同轮引导可以让符合条件的旧模型流退出并结合新信息重新回答。二者是用户对时机的选择，不能按文字内容相似就合并。

**各客户端的发送入口有差异。**

- [Desktop](../../handbook/clients/desktop/README.md#运行中排队与引导) 在活动轮普通发送时先排队。对可引导条目点「引导发送」才申请转换。明确选择计划或 Skill 的输入保留为后继。压缩期间桌面保留原队列项并显示「稍后发送」。
- [正式 TUI](../../../apps/cli/host/tui.tsx)沿用[控制器](../../../packages/ui/src/tui/controller/commands.ts)的目标判断。普通文本在可引导的活动轮进入同轮，包括等待后台结果时。取消期间保留准确前驱，排入后继。[输入手册](../../handbook/clients/tui/guides/input-and-queue.md) · [终端投递回归](../../../apps/cli/test/isolated/tui-active-input-host.test.ts)
- SDK 调用方明确选择 [steer 或 followUp](../../../packages/client/src/client/session-management.ts)。Web 的只读历史入口不负责发送新工作。子任务由父级通过[协作入口](collaboration.md#通信与等待)续作，不能直接套用根会话输入权限。

## 一条输入怎样到达模型

```text
本地草稿 → 固定目标和原命令 → 发出请求 → 服务端受理
                                           ↓
                后继等前驱结束 / 引导等当前轮可接收
                                           ↓
         保存对应消息及应用回执 → 组装模型请求 → 工具与模型执行 → Run 结算
```

| 看到的状态 | 已有证据 | 接下来查什么 |
| --- | --- | --- |
| 刚发送，界面已有文字 | 客户端可能只做了本地回显 | 有没有原命令的服务端回执 |
| HTTP 202 或 `accepted` | 原命令已受理 | 是否在等前驱、工具批次、资源或当前执行者 |
| `applied` | 已应用到准确 Run。新轮核原始命令，引导核目标轮次 | 下一次实际模型请求是否已包含新材料 |
| 模型已拿到输入 | 可以结合新条件作决定 | 看实际回答、工具回执和整轮终态 |
| 回执未知 | 本地无法证明成功或拒绝 | 用原身份查询。不能把未知等同于没有发送 |

[终端原申请](../../../apps/cli/host/caller-port.ts)和[桌面原申请](../../../apps/desktop/electron/caller-journal.ts)在首次提交前记录身份与请求。已存在的同 ID 记录不重新取得提交资格。断线、进程退出或原查询暂时找不到记录时，不用新 ID 重发。普通 GET 只读。[公共应用回执](../../../packages/client/src/ordinary-command.ts)还会核对 Run 归属，防止把其他会话的成功误认成这次成功。

[Runtime](../../../packages/agent/src/runtime/commands.ts)先核同一 ID 是否与原请求一致，再决定是否需要协调遗留执行者。[Store](../../../packages/agent/src/storage/sqlite/operations/core.ts)在事务里再次核对，处理并发提交。同一身份、同一请求返回原事实，异文冲突拒绝。原命令仍是 `accepted` 时可以继续调度，不能用重复 POST 冒充只读查询。[丢回执及重启测试](../../../apps/desktop/test/isolated/native-caller-journal-host.test.ts) · [服务端原命令证明](../../../apps/service/test/isolated/caller-command-proof.test.ts)

## 引导何时能打断工作

| 到达时点 | 原工作如何处理 |
| --- | --- |
| 普通根模型还在思考或输出文本，尚无完整工具调用 | 可中断当前模型流，撤下未完成输出并保留审计。Run 保持原身份。最后一段文字到达与提交终态之间仍会核对输入 |
| 已有完整前台工具批次，包括正在审批或等资源 | 按原参数和权限结算该批，随后接收引导。后台 Shell 和子任务可继续 |
| 处于摘要、图片处理或服务商原生搜索等阶段 | 使用各自安全边界，不能推定立即中断。直接提交引导与把已有队列项转为引导是不同入口 |
| 正在完成检查 | 新输入可使未派发的完成指令失效，已派发操作仍须核实结果 |
| 原轮已经结束 | 直接引导不改投。桌面转换若未成功且原轮正常结束，原后继仍可按原序消费 |

根会话的引导可带当前选定的模型和推理档位，作用于接纳后的下一次请求。可信子轮引导不接受这两个覆盖字段。已派发调用保留原选择。TUI 普通引导遇到设置读取返回 `503 service_unavailable` 时，在没有显式会话选模且无需应用新的思考档位时沿用原轮绑定。恢复默认档位已保存且原轮同一模型没有档位覆盖时也可沿用。仍按原会话、选择与草稿版本提交，身份或提交结果不明时不自动重发。[输入层说明](../../../packages/agent/src/storage/sqlite/inputs/README.md) · [准入校验](../../../packages/agent/src/storage/sqlite/input-operations.ts) · [同轮切换测试](../../../apps/service/test/isolated/run-model-selection.test.ts)

同轮继续也不保证复用同一条模型连接。服务商原生引导需核对原响应、历史、工具等依据。传输层“已接收更新”不能证明已经提交后继响应。丢失确证时不能自动重放。[流式引导](../../../apps/service/test/isolated/responses-steering.test.ts) · [批次与终态交错](../../../packages/agent/test/isolated/execution/steering-boundaries.test.ts) · [中断恢复](../../../packages/agent/test/isolated/recovery/run-resume-steering.test.ts)

## 队列、撤回与显示

- **调序**只改变待处理位置 `pending_order`，保留原命令创建顺序 `seq`。跨页读取和修改必须核同一队列版本，防止旧页面覆盖新顺序。
- **撤回**只对尚未消费的输入生效。与消费并发时由事务确定谁先完成，不取消整个 Run。**编辑排队消息**先确认撤回，再把可恢复材料放回原会话草稿，由用户决定是否重新发送。
- **转为引导**以新的命令 ID 引用原后继。Store 在同一事务中核对原文、附件、目标和选择，撤下原后继并接纳引导。失败时不应丢掉原消息。历史先于队列刷新到达时，[桌面合并逻辑](../../../apps/desktop/src/native-input-queue.ts)用两份命令之间的关联防止旧条目闪回。
- **回答补充问题**由保存答案的事务决定投给活动轮还是开启续答。内部答复不供用户当作普通队列项撤回。相同文字由用户自己输入时仍是普通消息，不能靠匹配正文判断来源。

[队列事务测试](../../../packages/agent/test/isolated/storage/inputs.test.ts) · [桌面队列 DOM 测试](../../../apps/desktop/test/isolated/native-input-queue-dom.test.tsx) · [切会话与草稿测试](../../../apps/cli/test/isolated/tui-finishing-input-host.test.ts)

## 刷新、断线和读取失败

[控制器](../../../packages/ui/src/tui/controller/session.ts)在执行或准入快照刷新期间仍限制写入。只有观察状态为 unknown 才显示观察失联。观察正常但执行或准入读取失败时，[模型](../../../packages/ui/src/tui/model-panel.tsx)与[执行面板](../../../packages/ui/src/tui/execution-panel.tsx)显示会话状态不可用，按 R 重读，恢复前不提交写入。[终端恢复回放](../../../apps/cli/test/isolated/tui-recovery-host.test.ts)核对审批与恢复过程，[观察回归](../../../packages/ui/test/tui/observation.test.tsx)分别覆盖刷新、断线和重连。

## 消息与历史

| 操作 | 作用对象 | 不随之发生的事 |
| --- | --- | --- |
| 打开历史、查询回执 | 读取已保存内容 | 只读查询不派发工具 |
| 重新选中会话并核实执行状态 | 核对原执行者和执行代次，必要时结算遗留工作。可能唤醒原来已受理的普通输入 | 不自动重做已派发或结果未知的效果 |
| 编辑历史消息并重发 | 在当前会话中把原消息之前的切点与替代输入一起提交。未结算工作可能阻止编辑 | 失败不应先移除旧历史，不回滚磁盘文件 |
| 回退上下文 | 在同一 Session 改变后续请求选择的历史 | 不删除原审计事实，不是文件恢复 |
| 分叉 Fork | 从选定边界创建新根会话，保留符合条件的历史与扩展资料。通常共享实际工作目录 | 不继承原活动执行、待投递工作和审批许可。分叉本身不请求模型 |
| 原轮接续 Resume | 按原 Run、配置和检查点继续可核实的工作 | 不把中断操作当作用户新任务 |
| 桌面归档与恢复归档 | 修改本机侧栏归档标记 | 不删除服务端记录、不恢复中断执行 |
| 删除会话 | 服务端标记删除、阻止新工作并请求停止相关执行 | 收到删除回执不表示所有进程已停止，也不证明历史数据已物理清除 |

[会话状态核实](../../../packages/agent/src/runtime/recovery.ts) · [编辑与选择](../../../packages/agent/src/storage/sqlite/context-selection-operations.ts) · [分叉](../../../packages/agent/src/storage/sqlite/fork-operations.ts) · [桌面归档](../../../apps/desktop/docs/session-controls.md#会话归档) · [会话管理测试](../../../packages/agent/test/isolated/storage/session-management.test.ts)

## 仅附件输入与公开队列

**输入是否有效。** 对普通引导和后继，[SDK](../../../packages/client/src/client/core.ts)、[HTTP](../../../apps/service/src/http/schema/contracts.ts) 与 [Store](../../../packages/agent/src/storage/sqlite/input-operations.ts) 都允许非空白正文、图片、文件中的任一项。仅有附件时仍传 `content` 字符串，保留空白、原附件顺序和原目标。全空或只有空数组仍在 SDK 发送前拒绝。服务端继续核验附件归属，描述性文件路径不授予读取权限。桌面队列里能否“引导发送”另按[控件条件](../../../apps/desktop/src/native-input-queue.ts)判断。[SDK 请求对照](../../../packages/client/test/inputs.test.ts) · [纯图片后继](../../../apps/service/test/isolated/input-images.test.ts) · [纯文件引导](../../../apps/service/test/isolated/pending-inputs.test.ts)

**什么变化会使旧版本失效。** 例如用户排队了 B，随后回答了当前轮 A 的问题。只要 B 仍未被消费且公开队列没有其他变化，用户可以沿用回答前的版本撤回 B。答案仍按原身份到达 A。即使会话事件游标已经推进，也不必因为内部投递刷新后再撤回。

| 读取或操作 | 判断依据 |
| --- | --- |
| 公开的 `/inputs` 与 `/input-queue` | 在分页前排除带可信答复标记的内部命令。用户自己输入相同 JSON 仍是普通消息 |
| 分页、撤回与调序 | [公开版本](../../../packages/agent/src/storage/sqlite/pending-input-queue.ts)结合成员、顺序、请求摘要和变更计数。按保存答案时建立的投递关联，扣除内部命令的入队和离队增量。真实调序后再调回仍使旧版本失效 |
| 执行端接收与唤醒 | 读取完整待处理集合。活动轮接收引导，空闲会话发起续答，跳过问题不生成投递。公开编辑不能撤回内部答案 |

[真实问答与撤回](../../../packages/agent/test/isolated/business/task/async-question.test.ts) · [调序与消费竞争](../../../packages/agent/test/isolated/storage/inputs.test.ts)

## 分叉回执如何核对

[共享客户端](../../../packages/client/src/fork-receipt.ts)按原选择核对切点。指定消息之前的切点是该消息序号减一。复制或重建可以部分省略，报告中只有对应模式的成功数可以非零，任一行有省略就应设置总省略标志。[真实服务回归](../../../apps/desktop/test/isolated/native-fork-history.test.ts)同时覆盖 Native 和 CLI。[SDK](../../../packages/client/test/isolated/fork.test.ts)允许响应行增加字段，仍逐项验证已知事实并核对完整报告和原命令回执相同。独立读取原命令时保留八字段格式，[文件恢复](../../../packages/client/src/file-recovery-intent.ts)仍须取得实际报告。
