# 子 Agent 协作

[子 Agent MCP 权限与连接复用](../../../../../docs/plans/2026-12-30-subagent-mcp-permissions.md)的角色上限由 Service 在来源选择与派发时执行。默认 general 继承父任务已选的有效来源，可以独立请求宿主连接。首次发现按[动态定义规则](../../mcp/README.md#同轮申请和子任务借用)核验，已发布工具仍受原定义约束。

本模块只注册六个当前工具，没有旧 Task 工具、别名或执行兼容入口。产品行为归[执行手册](../../../../../docs/handbook/features/execution.md)，运行证据归[测试 owner](../../../test/isolated/business/task/README.md)。

| 模型名称 | 内部 ID | 行为 |
| --- | --- | --- |
| `spawn_agent(task_name,message,agent_type?)` | `task.spawn` | 创建并启动子 Run，返回稳定 `target` 和原派发标识 |
| `send_agent_message(message,target?)` | `task.message` | 给直接协作者或直接父级转告事实、交接信息或阻塞问题。入队仅表示受理，子任务来信不启动父轮 |
| `follow_up_agent(target,message)` | `task.follow_up` | 用户要求原子 Agent 实际工作时直接提交，消息包含具体工作和新材料。在安全边界引导活动子 Run，或让空闲协作者在原 Session 开始新轮 |
| `wait_agent` | `task.events` | 冻结的旧父轮与可信嵌入仍可使用。无参等待当前父轮已派发的直接子工作，`dispatch_ids` 等待所选派发，`timeout_ms` 有限观察父邮箱 |
| `list_agents()` | `task.list` | 用单行文本列出每个直接子 Agent 的名称、稳定目标和当前状态 |
| `interrupt_agent(target)` | `task.interrupt` | 取消受理时原事务选中的活动或排队工作 |

六个定义均保持 v1。工厂为 `createTaskExtension({roles, defaultRole?, presets?})`；模型不能传内部 key、Run、selection、配置 ID、权限或 detached。`task_name` 只作显示，不参与身份、去重或授权。旧工具及 `role/resultDisposition/after_turn` 参数不再可用。

创建工具的说明区分简短的 `task_name`、完整任务 `message` 和可选角色 `agent_type`。字段均在顶层。准确匹配把任务内容误放进 `parameters` 的调用时，校验拒绝会指出缺失的顶层 `message` 和改正方式。原调用保留为未派发，模型可明确重提失败任务。

常规 Service 在新模型目录中隐藏 `wait_agent`，子结果沿原完成通知处理。已封存该工具的父轮按原 Tool 调用等待。无参调用从该决策时已提交的本父 Run 派发中选择范围，包含创建和启动新子轮的继续任务。传非空、去重的 `dispatch_ids` 选择确切派发，省略超时。只传 `timeout_ms` 时沿普通邮箱观察。宿主核原 Store、主体、父会话、协作者和 Operation，原 Model 决策与准确 Tool 参数随执行保存。

父任务等待子任务时，连续且仅包含消息正文更新的变更只推进等待游标。出现游标缺口、其他事件或原复核期限到达时，仍从 Store 核实完成、邮件与输入。

## 身份、权限和预设

同一模型步骤先启动 general 子任务再批准父连接时，[委派边界](../../runtime/child-agents.ts)可以核对[原工具归属](../../execution/definition-owner.ts)，只接纳此前未发布、已选来源的首次真实目录。原父已有的目录继续作为上限。该例外不允许换工作区、换来源、替换执行函数或扩大 explore 的角色。

`target` 由所属父会话的准确目录锚点派生。同一协作者多轮复用 target，每次新轮使用独立 `dispatch_id`。宿主按直接父子关系、Store 与主体解析，实际停止与续派由原事务选择工作。底层 Session、WorkRef 和原调用回执仍持久保存。

`work_ref` 是原 carrier Execution ID 的无损短表示，不重复编码 child、Command、key 等可抄错字段。通用 Host 从原 `operation.agent` Command 与原 Store Operation 记录核得 `PublicExecution.operationRef`，再由现有 `readAgent` 核直接父子及控制权；不查“最新工作”、不纠正相近 ID。引用核验全部只读，失败返回 `invalid_work_reference`；写命令在该阶段明确 `accepted:false`，不会把尚未调用的命令误称为接纳未知。实际受理后的丢回执仍保持未知。

角色来自可信宿主注册。新默认只有 `general`、`explore`。模型省略 `agent_type` 或传入 `general` 都选择通用协作者，公开字段由宿主投影为内部 `preset`。旧 `worker/code/plan/review` 不作为新默认目录别名。通用协作者的具体实现、测试、规划或审查职责由父任务正文说明；`explore` 保持只读任务指导与收缩工具集合。父子默认共享工作区，没有 fresh／fork 参数或新的任务模板。[roles.ts](roles.ts)核准确 extension owner、ID 与版本；未知定义、同名自定义工具、未来版本和写入不能借角色名称取得资格。描述帮助选择，不替代冻结定义、父子权限和当前工具交集。

委派正文须保留完成子任务所需的准确目标、字段或标识符、内容转换、一次性效果与 fallback 条件；不能用“按用户要求”代替子模型未收到的正文。已接受的选项按实际含义传达，自由文本按任务所需保留；只把相关信息写进准确目标的委派或续作，不自动复制父会话问答或普通消息。由主模型决定哪些事实与子任务有关，Runtime 不以标号、关键字或内容语义授予权限。父级按原任务比对实际关键交付，已有原文和回执直接比较，只有影响结论的缺口才补读取。成功读到文件、child 正常结束或自报完成不等于内容满足要求；审批事实只在决定允许分支时核对，不为收尾机械追加历史读取或报告。

[主 Agent 的委派指引](../../prompts/child-agent-naming.md)要求保留决定子任务的准确文件或脚本引用及其用途；不复制全文或无关历史，不因委派获得额外权限。子任务名称保持简短，用户指定的名称原样保留。

[通用子 Agent 指引](../../prompts/child-agent.md)适用于通用和只读角色：仅在行动依赖引用文件的要求或脚本实际效果时，建议自行核对与任务有关的部分；已有足够证据时不要求重复读取或固定工具顺序。指引区分委派、文件证据与真实授权，不修改审核、沙箱或父子权限。受阻时继续独立且获授权的工作，最终回复交代完成、证据和缺口；不绕过拒绝、不重复效果未知的操作。只读预设继续附加原有角色约束。已经封存系统前缀的子会话继续使用原指引；新版指引从新子会话生效，不重写历史或回放任务。

三个文件检索工具已移除，分析角色通过准确的 `shell.execute@1`／`shell.launch@1` 查询。默认 Service 将角色工具集、[子任务执行上限](../../../../../apps/service/src/child-permissions.ts)与父当前权限相交。根会话使用 Full 时，子 Shell 仍从工作区范围开始。`explore` 只接受宿主实际提供的离线只读查询，前后台及实际 Job 均核身份、命令摘要和范围。无可用只读执行器、请求写回、原生执行、GUI 或 Shell 联网时拒绝，不靠许可扩大角色权限。只有可核实的普通读取与复合查询走现有查询执行器。受保护凭据路径和远程修改不开放。文本与图片沿用各自适配器已解析的实际外部目标，任一成员命中[保护路径](../../permissions/file-path-hazards.ts)时整批拒绝。只读 Shell 编译器同时核实显式路径、链接目标和普通文件的链接数。宿主编译的 rg 在用户筛选条件后加上凭据文件排除项，递归 grep 不能使用该只读例外。文件名检查不能识别任意源码或历史记录里的凭据内容。只读指导沿用原配置冻结，角色上限不依赖模型遵从指导。

[默认角色回归](../../../../../apps/service/test/isolated/default-task-roles.test.ts)核工具交集，[指导输入回归](../../../../../apps/service/test/isolated/child-readonly-guidance.test.ts)核实际子模型输入。[受限查询与写回](../../../../../apps/service/test/isolated/shell-configuration.test.ts)覆盖 macOS 三档根模式，[附加边界](../../../../../apps/service/test/isolated/child-permissions.test.ts)核外部文本、混合图片批次、链接、目录检索、子进程与后台网络拒绝，[Windows 检索回归](../../../../../apps/service/test/isolated/shell-search-configuration.test.ts)单独核受限查询。

`general` 的模型工具来自父当前选中集合，继续去除根专属创建、邮箱等待、`ask_user`、内置浏览器和计算机操控。动态搜索与历史恢复不重新开放这些控制能力；普通文件、Shell 和 Web Fetch 按现有权限工作。`explore` 在原准确只读绑定外增加 `builtin.task/task.message@1`、`builtin.shell/shell.stop@1`、`builtin.web/web_fetch@1`；每项仍需当前父集合及准确定义支持，不补 `task.list/follow_up/interrupt`。子 Agent 发给父级的消息成功入队即返回原回执，不等待收件确认，也不单独触发父级续轮；子 Agent 的模型目录和实际内置调用入口均不开放 `task.events@1`，主 Agent 保留观察能力。内部静态注册不授予子模型调用资格。Shell 停止须核原句柄与真实终态，受管网页读取沿用网络禁令。`explore` 的网页读取在工作区和 Full 下需要准确访问许可，Auto 单独核对委派与请求，站点许可不扩展到 Shell。

同一协作者在空闲时显式续作保留稳定身份与原任务的只读上限，使用当前父 Run、当前角色和实际授权重新装配新 Run。续作先核原规划绑定的 readOnlyTask 布尔值和只读来源是否一致。原角色证据缺失或冲突时，在装配新一轮工具之前停止。当前父工具收窄、来源或普通配置形态变化不会让新轮回退到历史权限；撤销能力从新目录移除，其他合法工作可以继续。[Runtime](../../runtime.ts)重读并核准确 carrier、Store、直接父子及根会话关系，再向 [Service](../../../../../apps/service/src/child-configuration.ts)提供可信宿主输入，调用者不能伪造。原 Run 冷恢复才要求重建原封存角色／Model、工具与 Source，仍核当前实际授权；配置不匹配、未知效果或原回执不可核实均不自动重跑。

已完成 Model 的待执行工具批次恢复时，Runtime 逐字比较原工具目录、能力快照和指纹，并核原 Source；owner、版本、schema 或说明变化均不能通过声明转换放行。原 Model 请求和已保存效果不改写、不重放。[真实冷恢复回归](../../../test/isolated/recovery/child-message-resume.test.ts)核当前版本的原 Model、审批与唯一效果，以及目录和快照漂移拒绝。

子 Agent 不提供升级前旧角色目录、旧 Task factory 或工具声明的兼容重建。已完成历史保留原身份、正文和结果，可只读查看；不能据此要求旧 Run 或子任务跨版本继续执行，也不把它们自动改成新角色。当前完整父子 Tool／Job 身份仍比较 description、schema、resources 等，不因 owner／版本相同而放宽。

默认 `explore` 的静态角色不增加整组 MCP 工具。宿主在 `mcpSources.http` 同时登记隔离端点和 `readBindings`，父任务已明确同意同一工作下的连接借用，且父目录、定义版本、模型接收者一致时，Service 才投影局部 `search_tools` 和获准的匿名 HTTP 查询。业务授权另核。没有登记的服务、仅有 `readOnlyHint` 的声明、写入和通用执行、独立连接启动、远端技能及资源入口均不进入该投影。Planning 仍受自身限制。

只读适配器限定为宿主逐项登记的工具、参数和修订。步骤快照记录摘要，实际调用再核参数。该绑定下的结果最多 16 个纯文本块、合计 8192 字节；敏感内容、图片、附件、结构化结果和错误正文在创建产物前拦截。子会话结果不会因共享连接自动变为父会话或兄弟的可读产物。[三档与越界回归](../../../../../apps/service/test/isolated/mcp-child-reads.test.ts)覆盖父轮自然结束、取消、登记变化和投影过滤。

当前协作者的明确 follow-up 产生新的 MCP 因果 lineage，仍须由真实新父 Run／Execution 派生；仅该新轮比较时排除顶层 `inheritance`，原选中 server、scope、scopeDigest 和 readSet 必须相等，实际 Source／执行仍核完整持久 lineage。冷恢复原轮不使用该例外。完整装配归[Service owner](../../../../../apps/service/README.md)。

根 ask_user 不下放，只有主 Agent 可以新建直接子 Agent。Core 的子模型目录按真实 Session 去除准确内置 `task.spawn@1`；模型目录和新建准入分别核验，内部工具注册不授予创建权限。Host 在原回执查询之后、准备新配置之前核持久会话关系，子会话通过普通 `operations.ensure` 申请新 Agent 时明确拒绝。该限制独立于三种审批模式，静态配置或自定义工具不能扩大创建层级；普通 Tool→自身 Job 不受影响。精确原回执和直接协作者的消息、观察、停止与续作沿原路径处理，不把新建限制加到共用配置 resolver。原因与取舍见[单层委派决定](../../../../../.agents/notes/implemented/bug-fix/2026-11-05-single-level-agent-delegation.md)，回归归[Core](../../../test/isolated/child/single-level.test.ts)及[Service](../../../../../apps/service/test/isolated/child-single-level.test.ts)。合法 Planning 工具仍由 Service 核原父冻结身份和当前注册后装配，显式禁用仍拒绝。child 有自己的会话文件上下文，不从父路径字符串继承可写目录或计划授权。实际效果仍核原 requirements、parent AND current permission 与准确取消边界。

## 后台工作、消息和引导

`applyAgentCommand` 在 Store 写事务内先查原调用回执，再核唯一 carrier、Store、主体、直接父子、来源和控制关系。活动续作以 `input.steer` 绑定当前子 Run，当前前台批次结算后接收。空闲续作用 `ensureAgent` 建唯一后继 carrier，复用子 Session，以当前父 Run 和角色装配新配置。内置创建和空闲续作确认该载体已有持久子 Run 后，才向父模型返回实际启动。默认 Service 在持久受理前按原父 Run 封存的上限预留所属主会话的名额，满额返回 `accepted:false`／`child_capacity_full`。历史 queued 引导在原 carrier 激活时交付。未启用单会话计数的可信嵌入宿主保留原每父轮调度与显式预约入口。[配置与实际请求回归](../../../../../apps/service/test/isolated/task-configuration.test.ts)

Host 在续作接纳时核对原工作身份。若事务发现刚观察的子 Run 已正常结束，等同一 carrier 的原结算并确认正常后，在同一 Session 启动后继 Run。原工作取消、结果未知或最新 carrier 已变化时，使用实际错误。历史首次激活前已取消且可证明未派发的 child 可复用 Session，证明由[首次激活 owner](../../storage/sqlite/child-first-activation.ts)核验，旧引导留在原 carrier。

父级发现原范围内可纠正的具体剩余工作时，可对同一 child 明确 follow-up，传准确差异与待修部分，保留已成功效果和一次性限制，不重启整项任务。idle 普通消息仍只排队；需继续工作才明确 follow-up。本次当前工作和完整结果核验后即可正常结束；真实拒绝、未知效果和缺授权时保留实际未完成事实。此指导不新增自动续作循环、完成闸门或业务格式校验器。

[迟到消息](../../runtime/confirmed-mail.ts)只处理已承诺发给活动子轮的内置 `task.message`。发送成功时，原轮仍活动就由原检查点收件。原轮正常结束且未收件时，沿当前角色、权限和容量准备同一子会话的后继轮。实际启动和[收件](../../storage/sqlite/agent-mail-operations.ts)复核原发送者、原接收轮、已完成的载体、选择与停止状态。消息正文仍由原 Artifact 核验，保留父级来源和低信任身份。并发消息由同一后继轮逐封接收。若前一封唤起的轮次也已结束，仍可按原轮来源继续。原发送意图为空闲投递时保留原双水位约束。

发送已提交但调度前退出时，原父轮接续只交接已确认、未收取的原消息，复用原控制命令身份。旧轮已收、失败、已停止和来源变化时不补发。见[投递回归](../../../test/isolated/business/task/collaboration-surface/messages.cases.ts)、[强杀续作](../../../test/isolated/business/task/late-mail-resume.test.ts)、[权限撤销后接收](../../../../../apps/service/test/isolated/child-followup-current-binding.test.ts)及[投递取舍](../../../../../.agents/notes/implemented/architecture/2026-10-23-unified-message-reception.md)。

发信工具沿用[公共工具绑定规则](../../model-tools.ts)。保存的归属、版本和内外两份声明必须与当前工具匹配。声明不符时该工具不可用，原请求和回执保持原样。见[会话恢复回归](../../../test/isolated/context/session-prefix.test.ts)。

子任务来信由活动父轮在检查点接收。主会话空闲时，已确认的信件等待下一个合格父轮，可与[同批完成通知](../../../test/isolated/business/task/collaboration-notifications.test.ts)一起交付。问题本身不申请续轮，也不结算子任务。

普通消息持久排队。使用 `send_agent_message` 发给父级时，省略 `target` 与显式 `target: "parent"` 等价，按原子任务的执行归属定位并核验直接父会话。主 Agent 必须指定直接子 Agent，缺少或无效目标不会入队；同级不能直发。Store 在入队事务内记录实际活动父轮，已确认且未收的邮件可由同一选择下的后继父轮接收。父发子邮件优先交给入队时的活动子轮。空闲入队的邮件在明确续作时同时核对入队和发送确认的截止位置。已绑定活动子轮的在途邮件按上文的迟到规则接收。Runtime 为子模型提供角色说明。父发子的模型邮件携带 `sender.relation: "parent"` 和 `content`。子发父携带 `sender.relation: "child"`、发送者 `name` 和按父会话首次委派顺序分配的 `ordinal`，以及原邮件和发送执行的来源字段。模型消息保留原 source IDs。公开会话显示原正文和发送者名称。[双向模型输入回归](../../../test/isolated/business/task/mailbox.test.ts)

[默认权限装配](../../../../../apps/service/src/permission-configuration.ts)只为真实内置 `builtin.task@1` 注册的六个 v1 工具标记协作免审。默认选择与角色可用性检查共享[内置工具清单](../../permissions/capabilities.ts)。协作者目录用于定位收件人，不参与委派审核。创建已注册的子角色、发信、续作、查询、等待和中断无需另行人工批准或模型审核。旧派发回执、旧审核结果和历史等待仍按原身份读取。未注册角色、伪造的同名工具、失信的工作区和明文凭据不获得豁免。续作不携带实际执行许可。收件关系、工作区信任、现有工具范围及独立权限上限仍在原入口核验。[普通发信权限回归](../../../../../apps/service/test/isolated/agent-mail-permissions.test.ts)

协作者用最终回复交付完整报告。子角色提示将只读探索的结论、证据和局限放入最终回复。父级需要在报告前答复阻塞问题、处理交接或明确要求中途更新时，可发普通消息。原 carrier 生成结果邮件，父会话在当前或后继活动 Run 的安全检查点接收。有限邮箱观察沿当前范围续读，空超时只结束本次观察。

子 Agent 的 [Worktree Tool](../../tools/git-worktree/README.md)在原创建稳定成功后，用同一通用持久消息操作通知 parent，正文带准确路径、HEAD、分支及原 Tool/Job 出处。父收到后向原任务中需要路径的直接 child 转发；运行中用现有消息，idle 且确需续作时用 follow-up。就绪邮件不同于整项 child 完成，不等整项任务结束才发送；入队不表示父已读，也不自动全员广播。`general` 指导说明使用准确路径，通知不改变 cwd 或编辑范围，多个可写 child 的原并行能力保持。

child Run 结束后，carrier 仍须等待该 child 范围的 Model、Tool 和 attached Job，包含排队 Job；detached Job 保持独立。inspectChildSettlement 在短读事务内取得 pending 与 change cursor，Runtime 用原 ChangeWaits 等待，不持 SQLite 事务或额外模型槽。最终 settlement 再核准确事实，unknown 不冒充停止或成功。后台 Shell 继续使用独立 Job 生命周期，不依赖 Task 结果义务。

## 完成通知与观察

spawn 和 idle follow-up 封存 `agent_completion` 订阅。默认 Service 的 `AfterTurnPolicy` 在派发时核验并封存报告的自动续轮许可。合格报告沿准确原派发使用该许可，续轮工具按当前权限独立授权。历史许可和未声明复用派发许可的可信策略继续执行各自的交付核验。无空闲续轮许可的报告由符合资格的活动轮在安全检查点接收。未知结果、停止和选择变化沿原恢复边界核验。[Service 批次回归](../../../../../apps/service/test/isolated/task-configuration.test.ts)

派发受理回执要求父 Agent 继续独立工作，在只差子结果时简短回复进度并结束本轮。新常规轮的空闲续跑由原批次终态驱动，已封存逐份策略的轮次继续按原规则接续。模型用 `list_agents` 寻找已知子 Agent 或回答具体状态问题。向准确子目标成功发信时，模型投影在 `accepted` 和 `delivery` 之外说明邮件只入队。若原用户要求实际工作，模型可对同一目标提交单独的 `follow_up_agent`。发信仍核当前权限，已保存的原回执与封存模型输入继续按原身份读取。等待期间不轮询、催收尾或追读子会话日志。完成通知由宿主发出，不能代替用户回答或批准。续跑资格仍由宿主和原结果记录判定。

新创建的成功回执标出尚待报告，指导主 Agent 在报告齐备前只给进展，并让余下派工对准用户要求的工作。组内结果接纳把原派发、已核实的任务和相关引导随 Source 封存。接纳时从同一批派发状态计算尚待接纳的结果数和是否仍需等待，包括可接纳的已确认取消。模型按各 Source 接纳时保存的事实解读报告，汇总的显示位置与报告范围独立。 [接纳范围回归](../../../test/isolated/business/task/collaboration-notifications.test.ts)

`accepted`、`state` 和 `mode` 描述受理时的事实。按派发等待复用 Host 的 ChangeWaits、Store 的准确状态和同一 Run 的安全检查点。正常部分成功时继续等，全部终态、选中工作失败／取消／效果未知、可接纳的普通邮件或准确输入时返回。接收模型沿原邮箱消费报告。中间读取只观察已保存事实，等待推进位置随最终工具与消息事务提交。主模型在空等期间不请求 Provider。取消沿原信号，冷续跑沿已有 Tool recovery 核对原身份与冻结目录。

`timeout_ms` 控制本次有限邮箱观察的时长，零立即读取。Runtime 以准确工作集合或全邮箱区分自动位置，同一集合不受参数顺序影响。旧内部显式游标仍可读，落在保留范围外的自动观察显示历史缺口。无目标的有限观察沿固定目录上界分页检查协作者。 [范围和分页回归](../../../test/isolated/extensions/agent-events-pagination.test.ts) · [原父轮收齐结果回归](../../../test/isolated/business/task/collaboration-notifications.test.ts)

`list_agents` 按首次创建 Command 的不可变 seq 每个 Session 只列一次，follow-up 沿用原锚点。模型读到的目录是一行一个子 Agent，例如 `产品文档 [a2] — idle · succeeded`。方括号内的稳定目标可用于后续联系，当前派发有终态才附结果状态。完整任务、引导和报告沿原协作来源读取，内置目录直接用原状态页生成，不展开报告 Artifact。目录明细保留原派发和最近终态引用。内部过滤核原归属，按 Decimal64 固定上界分页，超出调用结果范围时在文本末尾标记。游标绑定原 Store／Session、查询与过滤，最长 4096 字符。

错误只公开有限 code/message/next_action。写命令 accepted:true/false/null 区分有证明、明确未受理和不可核实；未知不自动换身份重放。只读取消不误报回执未知。需要父／人类答复的 child 发送完整问题后交回待决结果，列明已完成／未完成事实；父级取得答复后可用原协作者续作。

公开错误的 `message` 按准确类别说明参数、位置、目标、权限、恢复或回执问题，并区分 `accepted:false` 的明确未受理与 `accepted:null` 的可能已受理。`next_action` 保留原机器值。观察失败或取消不会停止子任务。[协作表面回归](../../../test/isolated/business/task/collaboration-surface.test.ts)核实际模型目录、回执提交前后的读取、目标隔离、SQLite 重启续读及无权读取拒绝。[目录与邮箱回归](../../../test/isolated/business/task/collaboration-observation.test.ts)核事件过期后的自动续读。[兼容回归](../../../test/isolated/extensions/agent-events-pagination.test.ts)核旧显式位置的解码和失效说明。

创建或明确续作前的配置准备失败不等于受理回执丢失。Host 仅在准备失败、排除取消与清理未确认，并再次核对准确身份没有已受理回执后，提供内部可信的准备失败标记；模型得到 `accepted:false`／`preparation_failed` 和有限英文原因，说明本次没有启动新工作或投递新引导，既有协作者仍可能独立运行或完成。并发同身份已受理时返回原引用／回执；回执读取失败、身份不符、清理未确认或受理后异常仍保留原未知／恢复语义，不按异常 code 猜测未受理，也不换身份重放。[准备失败回归](../../../test/isolated/business/task/preparation-failure.test.ts)核创建和续作的实际下一模型输入、并发唯一受理、持久受理后丢响应、既有子结果保真和私有异常隔离。保留的通用 `sendAgentInput` 扩展接口继续沿自己的原回执合同，不由当前六工具的错误说明推导新恢复资格。

禁止子会话新建的可信拒绝公开为 `permission_denied`／`ask_parent_to_delegate`，英文说明只有主 Agent 可以创建协作者，不引导切换角色或审批模式重试。只有内部未受理资格与准确原因同时命中才使用该说明；任意同码 Store 异常不提供此证明。[创建拒绝反馈](../../../test/isolated/business/task/creation-denied-feedback.test.ts)核原 call/source 进入下一模型及同码后置异常继续未知。

成功结果及历史可安全读取的失败结果可包含宿主从准确 Tool 回执封存的 details.evidence。失败不撤销此前成功的工具；原失败原因和状态保留，失败结果不采用半成品助手回答作为完成报告。失败历史不可读时只缺失预览，不推断零动作；取消和未知路径不增加历史读取。工具统计、来源版本和有界原文供父级核验，child 总结不能替换事实；接纳成功也不证明结论正确。完整正文和独立核查仍由原 Source、Artifact 与权限合同保障。

实际冻结的内置 Shell 注册及原 Tool→Job 归属匹配时，预览另附命令、请求权限、真实 Job 状态／退出码和有限 stdout／stderr。实际执行范围仅在已有派发记录提供时呈现；请求范围不冒充实际范围，缺输出不表示零输出，截断和省略明确标记。原 Tool／Job 若保存了审核决定、人类答案接纳或策略依据，只附其有限状态／决定／依据类型，不复制风险理由、私有证明或任务授权结论；没有这些事实时省略，不能从已派发、Full 或超时继续伪造模型批准。它与文件观察共用有界预览预算，不公开进程私有信息，也不推断任务合规、服务是否监听或业务已完成。[执行记录宿主接口](../../business/execution-evidence/README.md)保留，父模型通过完成通知取得原报告正文。`list_agents` 只提供目录状态。

## 实现与验证边界

本 leaf 使用普通受控 Operation。公开 Extension 的 ensure/wait/readAgent/sendAgentInput、邮箱和 wait-any 是通用扩展合同，继续服务当前工具及第三方扩展；它们不是旧 Task 兼容层。通用 Requirement／Planning 审批也保留。旧 Task records/conditions、resultRequirement、专用 mandatory-result 等待、status-only 结算及客户端 Required results 状态均已移除。

旧 resultRequirement 参数在 Host／Store 明确拒绝，不会忽略旧义务后悄悄开始工作。持久取舍及旧决定的部分替代归[退役决定](../../../../../.agents/notes/implemented/architecture/2026-11-02-retire-legacy-task.md)。

[六工具](../../../test/isolated/business/task/collaboration-surface.test.ts)、[邮件](../../../test/isolated/business/task/mailbox.test.ts)、[idle 接纳](../../../test/isolated/business/task/mail-adoption.test.ts)、[问题与引导](../../../test/isolated/business/task/question-loop.test.ts)、[attached Job](../../../test/isolated/business/task/attached-job-settlement.test.ts)和[执行组恢复](../../../test/isolated/recovery/run-resume-group-runtime.test.ts)分别核实际 Core／SQLite／模型输入和失败边界。旧 Task 测试夹具已删除，不能用历史工具测试替代当前接口验收。工具、存储与 native runner 版本未因本次移除升级。

根临时 effort 与子配置的实际跨轮边界及普通 Desktop 的失败修复、续作、取消恢复观察归[Service owner](../../../../../apps/service/README.md)。受控回归不代替真实模型任务质量或其他平台发布资格。

`general` 可以用 `git_worktree create` 进入新工作树，或用 Shell 创建持久工作树，核实目录后逐次传入 `workdir` 和绝对文件路径。通知不迁移接收者的 cwd，也不新增编辑权限。`explore` 可使用该工具的 list；Service 在实际授权入口拒绝其 create/remove。
