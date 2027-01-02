# 工具执行与调度

[机制地图](../agent-mechanisms.md) · [设计取舍](decisions.md#并发与授权) · [精简判断](simplification.md#工具执行)

同一条模型回复能产生多项并发工作，下一次模型请求仍要等本批原调用都有可信回执。

定位阻塞时，先对照[四种身份](#toolactionjob-与-execution)，再查[派发过程](#一次调用如何落地)。卡在审批时转到[权限与审批](permissions.md)，派发后被打断时看[逐个调用决定下一步](recovery.md#逐个调用决定下一步)。

## Tool、Action、Job 与 Execution

| 名称 | 回答的问题 | 例子 |
| --- | --- | --- |
| [Tool](../../../packages/agent/src/execution/dispatch/tool.ts) | 模型提出了哪项调用，应该收到哪份结果？ | `read_file` 可以直接返回内容。`exec_command` 可以返回仍在运行的命令句柄 |
| [Action](../../../packages/agent/src/execution/dispatch/action.ts) | 客户端、宿主或扩展要求执行哪项业务操作？ | `extension.invoke` 先只读准备，再按准备结果执行，也可登记子操作 |
| [Job](../../../packages/agent/src/execution/dispatch/job.ts) | 谁启动、观察、停止和清理需要持续监督的工作？ | Shell 命令、独立宿主的 MCP 连接、承载子 Run 的工作 |
| [Execution](../../../packages/agent/src/storage/types.ts) | 这次操作依据什么请求，派发过吗，结果如何？ | Store 中的一次执行记录。类型有 `model`、`tool`、`job` |

这四者没有固定的逐级调用顺序。Tool 可以直接完成，也可以登记 Job。Action 有[独立的业务事件和结算](../../../packages/agent/src/storage/sqlite/extension-operations.ts)，底层复用没有 Run ID 的 `job` 记录。只看这个字段无法断定启动过进程。

例如模型要求执行一条耗时命令。[Shell 工具](../../../packages/agent/src/tools/shell.ts)先核参数，再按操作标识登记命令 Job。工具返回句柄后，模型可以用它查询原任务。命令仍可能在运行。要核实成功，需看该 Job 的终态和退出信息。重新提交命令可能产生第二次效果。

**Shell 在哪个入口解析参数？** `shell.execute` 先按执行规则解析，启动 Job 时复用这次结果。独立的 `shell.launch` 仍按自己的参数规则解析。非法参数在登记操作和写入句柄前失败，两入口保留各自的错误反馈。Job 授权和原记录恢复各自核对对应的输入。观察等待到期可返回句柄，执行期限到期则要请求停止原 Job。[两入口与非法参数](../../../packages/agent/test/isolated/tools/shell/shell.test.ts) · [前后台执行](../../../packages/agent/test/isolated/tools/shell/unified-entry.test.ts) · [期限与取消](../../../packages/agent/test/isolated/tools/shell/foreground.test.ts)

## 一次调用如何落地

```text
完整模型回复 → 按原 callId 识别定义、参数和来源 → 保存执行意图
              ↓
     核对权限与依赖，必要时等人答复或审核
              ↓
     取得所需资源 → 复核当前事实 → Store 提交派发
              ↓
     调用实际工具 → 验证并保存结果 → 与原调用配对
              ↓
     整批结算 → 模型按原调用顺序读取结果
```

[共同准入](../../../packages/agent/src/execution/dispatch/core.ts)允许准备和审核交错进行。图中是关键依赖，具体顺序因工具而异。`planned` 表示已经登记，`dispatching` 表示已提交派发依据，均不能证明外部效果成功。进程恰在派发边界中断时要核实原操作。

## 并发与调度

| 等待原因 | 什么条件允许下一项继续 | 不能从中推断什么 |
| --- | --- | --- |
| 普通调用按序准入 | 默认有序策略下，前项已提交派发，或有可信的未派发结算后，后项可以继续检查 | 不必等所有前项运行完。并发准备也不保证可以同时产生效果 |
| 文件依赖 | 同一目标要等前项结算。可确认独立的操作可以先审核、先执行 | 路径字符串不同仍可能指向同一文件，或必须创建同一上级目录 |
| 独立宿主同批 MCP 连接 | 符合条件的新 `mcp.connect` 按 `serverId` 分开。相同服务等前项完成，不同服务可并行。独立读取核实权限后可越过连接等待，未分类调用仍等待前项 | 同批调度不能代替[跨入口连接协调](../../../packages/agent/src/mcp/lifecycle/create-registry.ts)和当前权限 |
| 宿主容量 | 声明进程槽的工作等进程许可。模型槽由宿主选择是否限制。普通授权等待不占用该操作的执行槽 | 默认内置 Shell、常驻 MCP 连接没有统一挤进同一个进程池。标题、子任务名额还有各自规则 |
| 工具结果写入 | 同一来源模型的 `finishTool` 最多并行处理两份结算，避免大结果集中写入 | 这里的 2 不是整批工具的执行并发上限 |

例如，模型依次要求写 A、写 B、读 B。A 等审批，B 已获准且与 A 独立。B 可以先写完，读 B 随后取得新内容，A 仍在等。用户之后拒绝 A，B 的结果保留。若 A 和 B 需要同一缺失父目录，后项先等前项，再核实目录创建后的真实状态。

[批次入口](../../../packages/agent/src/runtime/loop-context.ts) · [准入顺序](../../../packages/agent/src/execution/tool-dispatch-admission.ts) · [路径依赖](../../../packages/agent/src/runtime/file-call-order.ts) · [独立文件实测](../../../apps/service/test/isolated/independent-file-dispatch.test.ts) · [MCP 并行连接](../../../apps/service/test/isolated/mcp-parallel-connect.test.ts)

## 调度与权限的交接

调度器决定哪一项可以先尝试，权限判断决定这项操作能否真正派发。授权等待期间目标可能变化，见[一次操作经历哪些判断](permissions.md#一次操作经历哪些判断)。

## 沙箱与文件访问

[执行环境](../../../packages/agent/src/execution-runtime/README.md)约束实际后端和进程。[文件工具](../../../packages/agent/src/tools/files/README.md)分别保护新建、覆盖和编辑。新建要求目标不存在，覆盖核对完整基线，编辑按当前正文匹配并在发布前核版本。同批排序无法阻止其他进程写入。冲突回到模型，[同轮可以继续](../../../apps/service/test/isolated/file-conflict-continuation.test.ts)。

同文件的**顺序执行**和**合并编辑**是两件事。前者保证读取与写入的先后关系。后者只在常规在线路径筛选连续、同路径的 2 至 32 项合法编辑候选，仍须核实同一物理目标、共同基线、逐项效果与授权范围。默认 Service 的 Auto 路径不采用这项合并。确认没有派发且无法证明等价时，才可回到逐项处理。恢复不能把可能已发布的组拆开重做。[分组规则](../../../packages/agent/src/file-edit-batch-plan.ts) · [中断回归](../../../packages/agent/test/isolated/recovery/file-edit-batch-history.test.ts)

## 取消与超时

| 观察到的情况 | 后续行为 |
| --- | --- |
| 原项被准确取消且确认未派发 | 在可以证明独立的范围内释放等待，仍保留后面依赖不明的限制。整轮停止作用范围更大 |
| Job 已启动后请求停止 | 沿原句柄取消并观察终态。确认进程停止也不表示此前写入已经撤销 |
| Shell 观察等待到期 | 可以交还当前句柄，执行期限另行控制。继续观察原任务，无需重新启动 |
| 已派发而结果未知 | 阻止本批后续未开始的效果，核实在途调用。可保存未知回执供解释，不能自动重放 |
| 结果写入失败 | 停止正常推进，不能编造成功或失败回执补齐历史 |
| 恢复时同批一项成功、另一项尚未派发 | 按原调用逐项接续。已完成项保留原回执，剩余项重新核对接续资格 |

[单项取消](../../../packages/agent/test/isolated/execution/pending-operation-cancel.test.ts) · [Job 外部核实](../../../packages/agent/test/isolated/recovery/job-reconcile-runtime.test.ts) · [并行接续](../../../packages/agent/test/isolated/recovery/parallel-resume-runtime.test.ts) · [取消手册](../../handbook/features/recovery.md)

判断“是不是自动重试了”时，先查是否出现第二次真实派发。控制版本变化可使未派发项重新准入。[Action](../../../packages/agent/src/extensions/host/core.ts)在确认尚未调用适配器且上下文失效时最多再准备一次。普通工具失败由模型决定下一步。受管 macOS Shell 的[单次恢复策略](../../../packages/agent/src/execution-runtime/policy.ts)另需核对首个进程、重复效果及权限，不能推广到所有工具。

## 恢复限制只作用于原批

[批次入口](../../../packages/agent/src/runtime/loop-context.ts)用本次调用数组与原响应中的数组判断是否正在接回原批。原批按检查点核对已结算调用；同一 Run 的新响应重新按文件依赖、只读资格和 MCP 服务分组调度。

[强杀回归](../../../packages/agent/test/isolated/recovery/parallel-resume-runtime.test.ts)先让旧批一项已完成、一项未派发，再接续原轮。新批中，一个只读操作挂起时另一项能完成，不同 MCP 服务的连接能逆序批准和完成。旧批已完成项只执行一次。

## 目标与结果怎样核验

| 范围 | 已经共享的工作 | 仍须独立核验 |
| --- | --- | --- |
| 已合并单次目标准备内的模型读取 | [同文件编辑](../../../packages/agent/src/execution/dispatch/tool.ts)逐项准备后再次核对整组。[Service](../../../apps/service/src/file-checkpoint-configuration.ts)在每次回调内复用原模型执行记录。两项编辑加一次整组验证的[对照](../../../apps/service/test/isolated/full-external-files.test.ts)中，每次回调读取原模型由 3 次降为 1 次 | 每次回调独立观察权限和目录。保留整组差异统计及根、目标身份和基线复核。同路径同内容换成新文件时不能沿用原组，审批后仍需复核 |
| 已合并结果引用校验 | [统一派发](../../../packages/agent/src/execution/dispatch/core.ts)先校验模型正文的引用形式与 UTF-8 编码声明，再分别按原作用域核验引用。正文单列，附件按原列表计数，上限 64。同一 Run 内，单个结果的图片、正文和附件只在第一次需要时查原 Command，复用其 Store、会话和主体。各组共用本次结算已核实的[原引用](../../../packages/agent/src/runtime/core.ts)。只有 Store、会话、主体、引用 ID、作用域类型与 ID、媒体类型和大小全部一致才省去再次查询 | Tool 先核验图片，Action 和 Job 保留各自的图片拒绝码及结算方式。[附件边界与错误顺序](../../../packages/agent/test/isolated/artifacts/context.test.ts)验证正文加 64 个相同附件只查一次，下一次执行重新查。错误编码、伪造元数据和跨作用域引用仍拒绝。Job [冷恢复](../../../packages/agent/src/runtime/resume.ts)仍按合计数量检查并读取正文 |

### MCP 连接核验

[公共连接](../../../apps/service/src/mcp-connection-manager.ts)不创建会话 Job，也不保活命令轮询。已选目录按 Run 投影，调用进入同一 Adapter 的请求队列。获取名额后核对原执行和当前授权，随后确认原工具及目录代次。独立取消仅作用于当前 RPC。资源和提示词在当前消费者的目录里解析目标，内容读取继续核对原列表回执。历史回执不能恢复已退出的连接。见[跨包合同](../../active/mcp-control-plane.md)。

下列 Job 操作仍适用于独立宿主与原记录。

 [刷新](../../../packages/agent/src/mcp/lifecycle/create-connections.ts)和[资源及提示读取](../../../packages/agent/src/mcp/lifecycle/create-mcp-extension.ts)每次调用 `verifyLiveConnection` 核对发布、配置、连接记录、目录代次和实际执行。同一次同步核验只取一份目录判断代次和可用性，等待后仍需重新核对。仅刷新要求请求的 `connectionExecutionId` 匹配。读取仍先处理 Skill 分支。各入口单独核对已有结果，在调用前使用当时仍有效的连接范围。[TUI 资源和提示目录](../../../apps/cli/test/mcp-retained-directory.test.ts)查询前后分别核对会话与工作区身份，两次都不请求历史消息。[刷新回归](../../../apps/service/test/isolated/mcp-management.test.ts)和[资源及提示回归](../../../apps/service/test/isolated/mcp-resources-prompts.test.ts)核对拒绝原因与远端调用次数。
