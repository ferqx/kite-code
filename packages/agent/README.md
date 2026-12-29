# 通用 Agent

[危险 Shell 的按需审核](src/permissions/README.md)由实际 Job 准入和 SQLite 派发复核。受信任 Auto 下，macOS 沙箱失败后的[单次恢复](src/execution-runtime/policy.ts)独立核对权限与重复执行的影响。旧通用审批模型保持退役。资源边界见 [Jobs](src/jobs/README.md)。

[Execution Runtime](src/execution-runtime/README.md)统一装配执行计划与后端，协调启动、观察、取消、端口和单次恢复。原 Job 继续持有持久身份，内核不引入宿主 I/O。

普通 Shell 和已核实的常规操作直接执行。默认 Auto 为已登记的[风险操作](src/permissions/action-risk.ts)复用同一条审核和派发链路，按执行领域选用独立材料。宿主按[权限策略](src/permissions/README.md)决定允许、询问或拒绝，实际进程由[Job](src/jobs/README.md)约束。[Store](src/storage/README.md)在派发事务中拒绝旧审批依据。

## 从一次请求定位实现

| 关心的问题 | 从这里开始 |
| --- | --- |
| 对外可用的操作、共享状态 | [Runtime 入口](src/runtime.ts)、[实例与生命周期](src/runtime/core.ts)、[调用约定](src/runtime/contracts.ts) |
| 命令如何进入执行循环 | [命令准入](src/runtime/commands.ts) → [Run 装配](src/runtime/execute-run.ts) → [Loop](src/loop.ts) → [执行分派](src/execution/dispatch/core.ts) |
| 谁核对权限、子任务和恢复 | [权限](src/permissions/README.md)、[子 Agent](src/runtime/child-agents.ts)、[恢复](src/runtime/recovery.ts)、[取消与关闭](src/runtime/shutdown.ts) |
| 状态写到哪里 | [存储边界](src/storage/README.md)、[SQLite 操作分派](src/storage/sqlite/operations/dispatch.ts)、[存储回归](test/isolated/storage/store.test.ts) |

## 执行环境

[最终回复中的交付链接](src/runtime/final-files.ts)按会话执行根解析并保存不可变快照。所有本地链接统一按目标类型和本轮创建或修改时间筛选，忽略链接标题。超过剩余字节额度的文件不影响后续较小文件的收集。历史交付索引、原生生图与旧收集器恢复见[输出管理](src/business/output-collection.README.md)。

Desktop 配套 Service 在当前 Electron 的 Node 模式中运行 Core。开发构建与测试继续使用 Bun。运行时适配位于 SQLite Worker、系统进程与 I/O 端口，Agent 的执行、授权和恢复语义仍由原入口负责。当前格式的 Store 不在正常启动扫描历史外键；[存储边界](src/storage/README.md#trajectory-事实格式与一次性边界)区分普通打开、迁移、备份和恢复。 [Service](../../apps/service/README.md) · [SQLite 引擎](src/sqlite-engine.README.md) · [桌面启动恢复候选](src/storage/README.md#桌面启动恢复候选) · [原生平台端口](src/platform/README.md)

Windows Electron 配套桌面使用[按 Run 调度的异步循环](src/run-loop-scheduler.ts)，由原所有者调用[共用 Loop](src/loop.ts)。等待模型或工具时不占用独立的 Loop Worker。其他配套平台沿用[专属线程](src/run-loop-thread.ts)。两条路径都保留原请求、恢复检查点、动态模型选择、长度续接和工具调用身份。Tool 授权、批次准入和结算沿原绑定，已封存的回执按原身份交给恢复流程。取消沿 Run 的信号传给在途批次，退出前等待已派发的效果结算。 [独立执行与恢复回归](test/isolated/execution/run-loop-thread.test.ts)

Windows 配套桌面的文件 Worker 通过[已保存工具调用的描述符校验](src/tool-call-model.ts)读取模型输出，无需加载工具注册与 AJV 编译器。实际模型工具定义和参数校验仍由执行宿主负责。[线程构建回归](test/isolated/execution/run-loop-thread.test.ts)

Windows 配套桌面的文件 Worker 执行已核实引用的存档整读、在内存准入内的块发布及分段模型请求归档。文件线程只在有物理工作时由 Run 独占，所有已投递操作收到回执后才能移交，短暂空闲超过两秒即回收。ArtifactStore 持有准入预算和原 Store 作用域，线程核对物理路径、安全描述符、完整字节及摘要，整读以可转移字节返回。SQLite 写入端拿到原物理发布结果后独立核验并登记引用。线程丢失时拒绝未确认的文件工作，受影响 Run 沿既有失败与清理门禁处理。流式读取及超过内存准入而落盘的发布仍由原 ArtifactStore 路径管理。 [ArtifactStore](src/artifacts.ts) · [文件执行](src/storage/worker/run-file-effects.ts) · [存档回归](test/isolated/artifacts/stream.test.ts)

默认命名使用一个受管detached Job和[自动标题元数据事务](src/storage/README.md#session-标题写入)，独立于主Run完成和业务模型额度；标题写入不推进执行控制修订，未知、原收据和真实清理各沿准确来源收口。当前职责与验证见[入口与职责](#入口与职责)，持久取舍见[独立命名决定](../../.agents/notes/implemented/architecture/2026-11-09-detached-session-title-metadata.md)。

[Trajectory owner](src/trajectory/README.md)已接原业务事务的不可变历史事实、固定上界的无状态分页及 typed Evidence；模型输入／输出、Files 原 receipt、Job 有界预览均按原版本读取，恢复保原来源。Service 的独立 Trace 消费不进入业务 ExtensionHost；原生命周期通知与 Session Logs 保持各自合同。

已确认的本地请求准备失败直接结束当前模型尝试。业务 Run 和 Execution 记录相同的构建、序列化或解析失败码，审核保留对应技术原因，不能因此切换审核模型或授权工具。服务明确拒绝回退的原文时记录 `model_request_format_rejected`，不重发该请求。网络重连次数不因上述分类改变。默认 SDK 的普通模型请求与传输失败取得重连资格。明确 HTTP 401／402／403 分别以认证失败、计费失败或权限拒绝结束。失败分类与诊断净化归[AI owner](../ai/README.md)。自定义Adapter的未分类异常仍不能替代已确认关闭的重试证明。[模型重连](src/model-attempt.ts)由 Runtime 在原已确认失败、关闭和来源资格保持的 Model Execution 之后按固定间隔重试。首次请求另计，每次失败结算后等待 5 秒再派发下一次请求。重试记录使用 `maxAttempts:null`，携带实际次数和已失败的前驱。取消能中断等待和在途请求。空回复仍沿有限的回复重试结算，旧有限上界记录仍可读。显式冷恢复沿原计数继续，已准备的原尝试保持原执行身份。失败的 Model Execution 保存 AI 边界提供的有限 `modelFailure.detail` 和可选 `providerMessage`。会话状态只投影有界诊断，客户端可在原轮次呈现真实失败。诊断属于执行显示事实。[模型回归](test/isolated/execution/model-attempt.test.ts)核第五次恢复、固定间隔等待中停止、原前驱与部分工具零效果。物理断流和公开投影归[Service回归](../../apps/service/test/isolated/responses-loop.test.ts)。带历史图片的业务请求与独立观察复用同一重试次数和关闭核验，可重试的明确拒绝及中断结果约束见[工具视觉结果](src/model-body/README.md#工具视觉结果)。

模型流的独立选项携带本次已准入执行的 Store 与会话身份。子 Agent 使用自己的会话，内部模型与审核重试使用各自原 Execution 的范围。这个范围由 [SDK Adapter](../ai/README.md) 用于本机 ChatGPT 的缓存路由，模型输入及执行授权继续各自封存。

2026-10-26，本轮失败修复已通过12份受影响 Agent 完整测试文件。普通输入的 Run、Model 和来源直接绑定原 Command；内部权限模型使用 `authorization.check`，不再把它算作子 Agent／业务 Run。原 Action 来源继承用当前 ensure／prepare／dispatch 检查链核对目标、输入、策略与模型身份，损坏后仍要求零派发事件；Files 协作从实际模型文本回执读取完整 baseline，保留真实 CAS 冲突、结果未知、取消、串行资源与恢复不重放断言。真实恢复 PTY 已核原 Session 和准确历史。此为受影响范围的定向资格，不代表全仓或跨平台验收。

无工具的普通对话收到 `stop`、没有可读正文也没有调用时，[执行层](src/execution/index.ts)将该 Model Execution 结算为失败，保留用量。Runtime 复用同一轮次的原尝试前驱和重试上限。空尝试的私有续接内容不进入后续 Model 输入。原生搜索、图像交付、上下文压缩和人类输入解释继续沿各自的完成规则处理。[真实 Responses 回归](../../apps/service/test/isolated/responses-loop.test.ts)

会话附件、输出文件和 Plan 当前文件已接入；机制与验证见 [Files](src/tools/files/README.md)、[Planning](src/business/planning/README.md)和[维护](src/maintenance/README.md)。客户端过程与发行资格分别归 [Desktop](../../apps/desktop/README.md)和 [Terminal](../../apps/cli/docs/terminal-release.md)，不从单项测试推定完整安装或其他平台资格。

原后台 Job 目录可显式请求直接父 Tool 的有限只读来源，供 Desktop 区分后台启动与前台执行；默认响应、取消边与 Job 生命周期保持。[Store owner](src/storage/README.md#跨会话原-job-目录)维护事务范围、敏感字段排除及冷恢复证据。

## 工具反馈与任务质量

Shell Tool 负责提交，Job 负责启动进程。两者独立授权。默认宿主的只读调用若无需资源或审批等待，且具备执行根、信任和两级模式版本，可在本次授权后直接进入派发检查。提交前仍核对上下文、必要条件和取消状态，Store 在同一事务核对控制版本。需要等待、人工确认、模型审核、授权复用或自定义策略时保留独立复核。

仅包含不同路径的内置文件读取和 Shell 执行的批次可并行核对权限。各层策略一致确认只读后，后项不必等待前项完成派发。Windows 原生 Shell 的只读交接标记只用于工具调度，Job 仍独立进行权限、审批与沙箱核对。同路径、恢复和混合写入批次保留既有顺序。仅注册子任务准入的 Job 等待相应名额。无资源队列且无子任务准入的 Job 不创建资源等待监听，仍执行派发前的授权核对。

默认 Service 通过 [SessionPrefix](src/runtime/session-prefix.ts) 复用首份主请求的系统消息和常驻工具定义，按当前分支接续已发送的消息。工作区失效时按步骤快照临时过滤原工具表，正常轮次仍能复用原始绑定。内置计划工具按当前 Run 选择，前一轮没有计划也能进入新计划，退出后不保留额外工具。无法按原顺序匹配前缀时以 `session_prefix_mismatch` 停止发送，缺失首份工具表或绑定时以 `session_prefix_unavailable` 停止恢复。压缩后以摘要和保留片段继续追加。执行仍核对当前绑定和授权。工作树切换时，当前目录和对应根指令随用户角色的目录更新一起追加。冷恢复若已有封存前缀，首次文件读取校验也恢复原前缀，不以局部读取初始化系统段。

模型返回采用[独立呈现边界](src/model-tools.README.md#结果呈现)：工作区读取集中呈现关键事实及范围，成功 child Source 前置原文证据再给完整报告；原 Store、消息与 Artifact 保持不变。实际呈现先进入预算、压缩及输入封存，未知版本或形状保留原格式。该变化的固定模型配对效果与剩余语义错误由任务质量 owner 记录，不改变完成状态或权限。

[Schema 编译缓存](src/schema-cache.ts)复用现有有界 JSON 内容键，避免每个 Run 的不可变匿名 Schema 克隆被长寿命 Ajv 强引用。Tool／Extension 校验保原对象身份和 `allErrors:true`；只有深冻结且不含命名／引用／方言／锚点的纯 JSON 才进入独立编译器 LRU，其余保原共享 registry。Model 校验继续原内容与私有副本语义。具体边界与[回归](test/isolated/execution/schema-cache.test.ts)归[模型工具校验 owner](src/model-tools.README.md#字段转换规则)。缓存不保存输入、策略或授权，也不改变最终派发核验。

[默认模型合同](src/model-context.ts)为主、子 Agent 提供已授权工作推进、可纠正失败、当前入口与可达调用链研究、父结果验收和收束指导。直接回答与适度交付前置，证据规则用于判断而非逐项打印成报告；委派不把约束扩展为额外报告任务。它保留原始要求、来源、压缩与未知结果约束，不添加业务完成状态或第二个 Loop。代码与符号存在不构成当前执行路径证明，子报告不因已接纳而成为正确性或权限证明。

父模型的普通新请求只在实际工具目录含模型可见的内置 `task.spawn@1` 时装配独立的短命名指引。父模型通过已有 `task_name` 提交真实名称，原事务将其保存为子会话标题。续作使用同一个子会话。恢复已封存的模型请求和工具批次时，Runtime 依据原来源清单决定本批是否装配该指引，由可信代码重建内容，再照常核对完整来源和工具目录。随后新产生的模型请求使用当前规则。[命名指引](src/model-context.ts) · [Runtime 装配和恢复](src/runtime.ts) · [子会话标题写入](src/storage/sqlite/child-operations.ts)

明确带模型选择的引导在原 Run 的安全检查点生效。Store 在应用引导的事务中保存新的配置，留下原派发所需的私有配置出处。显式恢复先接续已封存请求及工具，到了首个新模型请求前才应用恢复时的选择。旧后台派发继续持有自己的绑定，冷恢复通过准确的原执行核对该绑定。[Service 模型回归](../../apps/service/test/isolated/run-model-selection.test.ts) · [Service 恢复回归](../../apps/service/test/isolated/run-resume.test.ts)

配置了 `readMaxConcurrentSubagents` 的 Runtime 启动新轮次时封存 `globalChildCapacity`。主模型请求末尾的 `user` 运行状态报告本轮上限和实时可用名额。派发按原父 Run 的上限在所属主会话内预留容量，跨轮次计数，其他会话互不占用。尾消息随准确请求封存，恢复该请求时复用原输入，后续新请求按同一上限重新计算可用名额。[子任务受理](src/extensions/task/README.md) · [Runtime 装配](src/runtime.ts)

2026-11-20，macOS arm64／Bun 1.4.4，`4ef87391a` 加工作树。Service 请求、协作和冷恢复回归覆盖指引用于父模型、原样保存长短名称、续作沿用标题及拒绝无关漂移。用变更前后的 Runtime 分别封存待审批的创建请求，断进程后由当前 Runtime 恢复，原模型输入保留，每个请求只创建一次，后续新请求取得命名指引。Chrome 夹具用 10 条乱序回执核对中英文名称和长名的单行呈现及第 10 项键盘入口。[Service 请求回归](../../apps/service/test/isolated/task-configuration.test.ts) · [协作回归](test/isolated/business/task/collaboration-surface.test.ts) · [冷恢复回归](test/isolated/recovery/child-message-resume.test.ts) · [桌面回归](../../apps/desktop/test/isolated/native-session-navigation-dom.test.tsx)

现有 DeepSeek 连接的三次父模型首请求样本分别返回「桌面测试入口」「服务端测试入口」、「API Review」「Packaging Review」和用户指定的「兼容性验证与产品架构联合审阅专用协作者」。五个名称均按原值受理并写入标题。取名之后的模型回复和子任务使用受控夹具。较早的完整循环抽样在 12 次真实请求后以父轮失败结束，保留该次结果与此处取名样本的验证范围。

Git 工作树错误指导以[原工具分类](src/tools/git-worktree/README.md)和 mutation／Job 事实区分启动、权限与命令失败；`spawn EPERM/EACCES` 不证明用户拒绝，旧 generic 无元数据不猜原因。不得换 key、参数或工具重复尝试，部分／未知效果及未确认清理只观察原证据；此为模型指导，稳定操作记录另行保证原 key 不重放。

同一默认合同区分退出与删除：工具 `exit` 仅将当前 Session 的执行根切回原逻辑 Workspace，保留工作树、分支、文件和历史，不调用 remove 或 Shell 清理；客户端仅导航则不产生执行根切换。明确具体目标的删除意图才可进入 remove，Auto 的工作树免审批不新增任务授权；客户端的实际本地导航归[Native owner](../../apps/desktop/README.md)。

审批可在模型视窗外处理，调用成功或未见提示不能证明“无审批”；内部步骤复用也不是整项操作免审批。合同要求仅按原证据报告来源／次数，缺少证据时不作该结论，不新增审批或权限规则。该指导来自 Worktree 真实父子报告与原两张卡矛盾的实际失败；[模型验证](../../tests/e2e/live/model/README.md#git-工作树与直接子-agent)保留原样本及修后资格。

Planning 只表示计划模式，不定义 Agent 的 planning/building 阶段。模型观察中的 `plan_requirement` 表达准确原 Run 的计划批准事实；真实 `plan.required`、准确版本／原批准与独立工具权限仍在派发和完成边界核验。步骤 progress 与稳定计划来源独立保存。[压缩后的派发检查](src/business/planning/README.md#计划与真实来源)核封存模型请求中由运行时恢复的计划进度或相关原执行结果，原操作引用或结果不可见时按需读当前任务执行证据，不为找结果重跑效果。

工具异常与审批回执的模型可读说明归[结果呈现](src/model-tools.README.md#结果呈现)：原调用、回执和机器状态保留，明确未派发、失败、取消与效果未知分别解释。实际业务原因及部分效果由各工具 owner 提供，通用呈现不公开私有 details 或签发授权。

[取证观察](src/tool-observations.ts)把 Files 工具的准确查询、文件版本和读取窗口作为低信任数据供决策使用。搜索在原结果中说明字面匹配、分页和未检查范围，读取附当前窗口的原文预览，完整 Artifact 正文保持。Agent 不根据搜索／读取次数注入额外收束提醒、不设累计额度或新完成判定；研究方法由共用合同说明，实际判断仍需任务证据。次数型提醒只作过隔离实验，未保留为默认机制，其收益与局限见[任务质量 owner](../../tests/e2e/live/model/README.md#工具反馈与任务质量)。

成功子结果及历史可安全读取的失败子结果沿原 carrier 的 `details.evidence` 携带当前 child Run 的工具结果摘要和取证预览，原完整报告正文不改写。宿主核实际 execution、call、Session／Run／Store 后记录身份，observation 仍是具名工具数据；同一 child 的后续 Run 不混用旧取证。`reportVerification:not_verified` 明确整份子报告尚未被核验，这是原结果的数据说明而非新业务状态；父级只采用逐项查实的主张，不能把核对当前路径扩张为整份报告与原文完全一致。预览保留最多 64 种工具统计，观察正文总量最多 32 KiB，lookup 使用较小的 8 KiB 阈值为 inspection 留出空间；`toolCallsOmitted/observationsOmitted` 明示省略，完整回执仍在原执行历史。`coverage:selected_history` 不证明全部历史或已压缩工作。父级须核对决定答案的入口／配置与实现连接；该材料不证明语义正确、调用可达或未发生其他动作。自动结果 Source 保原不可变结果及接纳身份；目录中的纯结果正文不另冒充取证包。

[观察负例](test/isolated/context/tool-observations.test.ts)和[子结果取证](test/isolated/business/task/child-tool-evidence.test.ts)覆盖准确范围、同子会话后续轮、原文片段以及累计超过 19 MiB 原观察的正常结算。真实模型的当前／历史实现干扰、错误子报告采纳与收束证据归[任务质量 owner](../../tests/e2e/live/model/README.md#工具反馈与任务质量)；固定模型验证不保证任意模型的语义判断。

[Shell owner](src/tools/shell.README.md)在本地引用明确缺失的预查处返回失败；[Files owner](src/tools/files/README.md)维护文件读改写、内部目录检索 API、模型有界预览及不完整范围；[Task owner](src/extensions/task/README.md)从注册目录生成实际开放角色说明。原 Core 派发事实、失败与未知结果记录和 [required 条件](src/storage/sqlite/requirements/README.md)保持，普通反馈不能解除真实 unknown。行为质量沿[任务级真实模型验证](../../tests/e2e/live/model/README.md)单独检验，不以固定模型或工具成功回执代替研究结论正确。

设计原因、备选与代价保存在[工具反馈与任务质量决定](../../.agents/notes/implemented/architecture/2026-10-23-agent-feedback-and-task-quality.md)。模型指导已实施，真实样本中仍有冗长和超出证据的表述；机械执行断言与全文质量分别说明，不能据工具全部成功宣称模型结论全部正确。

## Git 工作树工具

[Worktree owner](src/tools/git-worktree/README.md)维护 `builtin.shell/git.worktree@1` 的 `list/create/remove/use/exit`、原 `shell.command` 可信 worker、冻结意图/原 ref 观察、保守删除和平台限制。创建本身不迁移 Session 执行根，显式 `use/exit` 仅在成功 Tool 终态提交时切换当前 Session 的可信根 epoch；同 key 不重发已接纳变更。工具、Runtime 和协议既有版本保持。[隔离验证](test/isolated/tools/git-worktree/README.md)与[Service链路](../../apps/service/test/isolated/git-worktree-configuration.test.ts)分别核故障边界和实际装配，完整平台/发行资格单独判断。

## 会话内设计稿的能力边界

[RuntimeOptions](src/runtime/contracts.ts)允许宿主为单轮注册的工具单独提供常驻查询。[Runtime](src/runtime/core.ts)只复制身份和查询定义，拒绝重复的常驻扩展身份。查询不改变原有 Run 的扩展、工具、权限或恢复清单。工具的实际注册和版本仍需通过 Run 绑定。

[桌面可视化](../../apps/service/README.md#会话交互设计稿)的历史读取从当前会话的 ReadContext 开始。[宿主](src/extensions/host/read.ts)只给内置可视化扩展绑定本次请求的 Store 与主体，分支材料由服务沿已封存的来源核验。[工具所有者](src/execution/definition-owner.ts)沿原始派发时的绑定确认。工具重试仅检查[当前轮次同一所有者的回执](src/extensions/host/core.ts)，受管材料不作为通用附件向模型回放。权限和计划分别由[能力映射](src/permissions/capabilities.ts)与[计划校验](src/business/planning/README.md)约束。

## 生成图片

[生图工具与原图交付](src/business/output-collection.README.md#生成的图片)使用原有执行级 Artifact 和会话交付记录，生成图保留在文件库并独立列给图片导出入口，模型侧只收简短回执。授权与连接选择归[默认 Service](../../apps/service/README.md#图片生成)。选择独立工具和原始字节交付的原因见[生图决定](../../.agents/notes/implemented/feature/2026-12-12-provider-image-generation.md)。

## 本地图片读取

默认宿主注册 `builtin.files/files.view_images@1`，模型入口 `view_images({paths:[...]})` 一次1至10张，兼容单图`path`；两者互斥，整批PNG最多16MiB，失败不交付部分图片。它复用 Files 作用域、权限及完整字节读取，在受监督独立进程严格解码后发布原 Execution 的 PNG `modelImages`；下一次请求、冷历史和 Fork 继续使用现有 Tool/Artifact/ModelInput 链，既有工具和协议版本保持。[Files owner](src/tools/files/README.md#图片读取)维护格式、处理和资源预算、本地持久目录、实际性能及平台范围；[Model body](src/model-body/README.md#工具视觉结果)维护准确来源和请求累计预算。读取权限不因排队或缓存变成长期授权。

## 用户图片输入

普通文件附件通过 start/steer/follow-up 的可选 `files` 保存最多 128 个附件，原消息正文保持用户原文。新上传沿 Artifact 流式发布原件，[当前基线](src/storage/migrations/0001-baseline.sql)保存稳定导入 ID、准确 Store／Session／subject 与引用；消息准入事务同时核验并绑定，释放与绑定互斥。原件不另复制到 `inputs/`。模型只得到可按需读取的准确定位信息，Files 在读取时反查所选消息来源并校验完整字节；同 hash 不代表相同访问权。旧 `{name,uri}` 保持路径引用，不后台读取或迁移。文本、PDF 页读取及输出文件见 Files owner；[输入文件测试](test/isolated/artifacts/input-files.test.ts)覆盖删源、错会话、稳定重试与释放和绑定的竞态。

[Runtime.uploadInputImage](src/runtime.ts)先按准确 Store/Session/subject 核作用域，再校验 PNG、JPEG、WebP、GIF 的 canonical base64、格式头和单张 16 MiB 限制，以既有 Artifact owner 发布不可变 session 引用；不接收路径或 URL。`run.start/input.steer/input.follow_up` 的可选 `images` 是名称与完整引用，同次新输入最多 10 张、总量最多 64 MiB；受理事务先核数量，再比对原登记元数据，不能跨会话借用、改写 hash 或凭空声明引用。

用户消息 source JSON 保存元数据，不把 base64 填进文本／SQL 消息正文；SQL baseline 不变。[模型历史组装](src/runtime.ts)核原用户消息出处，完整读取并验证原 Artifact 后才构建中立 `ModelMessage.images`。后续轮次、Fork 和冷重开沿原引用读取；缺失或损坏失败，不静默遗漏图片。原 ModelInput 的私有快照包含真实图片数据。上下文本地估算仍只是文本近似，图片用量以 Provider 已返回的实际统计为准，不补造图像 token。

附件沿原普通 Command/Message 保存元数据、摘要与正文；引导、队列和后继轮次保完整引用。纯附件也可受理，图片或文件名中的文字不成为停止或批准。旧 public/raw/decision/business 链仅供历史审计，新输入不派生第二条业务命令。

[真实 SQLite/Artifact 测试](test/isolated/artifacts/input-images.test.ts)核纯图片输入、后继轮次、Fork、冷重开、错 scope／hash 与 URL 拒绝。持久取舍见[图片引用决定](../../.agents/notes/implemented/architecture/2026-10-18-user-image-input-references.md)，HTTP 与 Native 准入分别归各 owner。

正式构建先清理本包 `dist`，拒绝链接目录，避免已删除入口和旧 split chunk 随制品残留；随后内联[声明的普通 JS 依赖](scripts/bundled-dependencies.ts)，包括独立 Web extraction Worker 的 Readability/Turndown。keyring、Files Node-API、tree-sitter WASM 与 jsdom 动态资源仍沿原外部资产闭包核验。生成物扫描、原许可全文及精确资源复制归 [Terminal owner](../../apps/cli/docs/terminal-release.md)，不改变权限或 Worker 生命周期。Windows 制品原 HANDLE 的类型/大小/身份、完整字节/SHA 和私有批量复制边界归 [platform owner](src/platform/README.md)。

`@kite-ai/agent` 正在按 [V1.3](../../docs/plans/unified-agent-refactor-v1.md)实施。当前支持显式装配模型、外部工具、Action/Query、一个默认 Loop 与具名 Store；[Service](../../apps/service/README.md)、[Client](../client/README.md)和[通用 UI](../ui/README.md)已通过真实 HTTP/SSE 联验。正式 Terminal 已消费通用 TUI。2026-10-26 已按用户要求删除其他旧架构模块，仅保留无运行依赖闭包的 `apps/kite-cli` 历史源码；客户端、资源及正式发布资格仍按实际门禁核对。已完成范围和未运行场景见[实施证据](../../docs/plans/unified-agent-refactor-v1-progress.md)。

公共当前会话视图保留最近的有限 Run/Execution 历史及原未结束／未知工作，长会话不会因最早200项投影而丢失当前 Run或较早的 live Job。查询只反映原事实，不改变取消和恢复资格；精确范围与真实长会话验收由[Store owner](src/storage/README.md#当前会话视图)维护。

## 入口与职责

2026-11-10，Windows x64／Bun1.4.4，本次命名、资源、元数据、owner交接、普通执行围栏和恢复15份完整文件共196项／2024断言通过；其中Runtime命名43项／477断言、发布24项／144断言。备份替换Store及旧reader兼容性归[Storage](src/storage/README.md#session-标题写入)。这些定向通过不覆盖下述原全量失败。本机原始证据已缺失。

默认子 Agent 为 `general／explore`。常规 Service 新父轮通过完成通知接收子任务结果。`wait_agent` 仅可用于已封存为可见的父轮或显式选择该工具的可信嵌入父轮，子 Agent 不开放此工具。工具、任务指导及共享工作区边界归 [Task owner](src/extensions/task/README.md)。[Runtime](src/runtime.ts)保留同身份续作与冷恢复，严格核对父子 Tool／Job 身份和权限。空闲续作以当前父级授权和角色开启新 Run；当前工具目录和模型绑定可更新，历史快照不提供执行授权。原 Model 请求与冻结 Source 的严格核验属于原 Run 恢复。冷恢复只在原 Store／child Session／carrier／root work 全部核准后，向 Host resolver 提供冻结的 `originalRun`；原 initializer 不重跑，计划等 Host 绑定必须使用该原身份。不重建升级前旧角色目录或转换旧工具声明；定义变化时明确拒绝，不能用同名角色或历史快照扩大当前权限。已完成历史保持原身份只读，不清库、不改写；默认装配归 [Service owner](../../apps/service/README.md)。

[扩展契约](src/extensions/index.ts)的 `lifecycle.beforeRun/beforeRunComplete` 分别在显式任务输入的启动前与正常完成前选择本 namespace 的已注册 Action。Core 在模型配置解析前、最终完成 CAS 前按注册顺序调度普通真实 Action；内部 child 激活和自动 Job report 不进入这两个业务钩子。稳定 Command ID 去重，完成重试和冷读不重复执行，失败保留 Action 自身结果，不替代主 Run 的业务结果。Action 继续通过原受控 operations 请求子执行；`resultDelivery:caller` 仅将普通 child 的自动交付标为调用扩展所有，实际状态、结果与取消证据保持。省略时保留原会话投递；它不能与必要结果义务或 after-turn 自动报告组合。[生命周期测试](test/isolated/execution/run-lifecycle.test.ts)与[结果交付测试](test/isolated/child/result-delivery.test.ts)验证这些通用合同，并核实未安装命名扩展时空标题及控制修订保持不变。

默认装配不限制本地模型请求的并发数：不同会话的主对话、子 Agent、自动审核、压缩、独立图像观察、声明模型槽的工具及标题均不因本地模型许可排队。[可信宿主](src/runtime/contracts.ts)显式设置 modelConcurrency 时，保留原共享模型许可池及独立标题队列。Provider 限流、单会话顺序、授权、取消、调用期限及非模型资源不变。[资源回归](test/isolated/resources/serial.test.ts)和[审核回归](test/isolated/execution/authorization-check-concurrency.test.ts)分别验证容量和独立审核。

[会话命名扩展](src/business/session-title/index.ts)已切换为 beforeRun 短 Action 登记一个 detached generate Job，不再从 beforeRunComplete 调用远端命名。fallback 与意图由内部事务原子保存，不推进 execution controlRevision。Job 经[原事实协调](src/business/session-title/operation.ts)复用 Store 变更唤醒，绑定原 Command 的首 Run；激活／配置封存后并行生成，模型退出并释放配置后轻量等待该原 Run 正式 completed，再于同 Job 原子发布或关闭。不创建 child Session／Run，不占子 Agent 槽；内部 Model 不进入聊天正文或主恢复 checkpoint，准确默认 Job 的结果抑制为 internal_metadata，不投递业务邮箱。

受限 runInternalModel 保留宿主／所选模型 ceiling 相交、许可前后授权及最终 SQL controlReads。输入只有标题说明、最多8192码点原文和空工具；标题10码点、输出32KiB，约10秒调用取消从真正 Provider 入口计时。默认标题不排模型许可。仅在宿主显式设置 modelConcurrency 时，保留旧队列：至多4个独立许可，较低配置取较低值，每个许可最多7个等待，排队最多8秒。此时队列超时／溢出结算原未派发 Model 并关闭本次资格，不重试或消耗实际调用预算。已结束模型的无 finish／finish 后事件等协议失败关闭本次标题资格，保留首条用户消息的截取兜底，不阻碍正常 drain；停止未确认／标题 disposer 失败仍保准确 unknown／真实资源，不置普通 preparationCleanupFailed，也不阻同实例下一轮；Runtime drain 等真实调用，失败 disposer 不重放。

2026-11-09，Windows x64／Bun1.4.4，4a527742c 加当前工作树：[完整命名 Runtime](test/isolated/execution/session-title-generation.test.ts)宿主43项／479断言通过。含并发1标题挂起而主 Run／下一轮 completed、单 Job、标题先退出释放配置后等原成功、主 checkpoint 隔离、来源／权限／取消／unknown、局部 disposer 与 drain；另核已提交丢回复、原调用仍活且首次查空、明确 SQL 回滚均只提交一次发布，过载9个来源只放弃1次且所有业务继续。完整[资源回归](test/isolated/resources/serial.test.ts)7项／41断言核当时的默认／较低／较高业务额度的标题上限、业务许可独立、取消和真实8秒排队退出。当前默认不再设置上述本机标题许可。Service／测量归[Service owner](../../apps/service/README.md#生命周期性能测量)，事务和只读收据归[Storage owner](src/storage/README.md#session-标题写入)。同机短／长热态启动达到原固定预算，进程冷启动和Native限定过程已补；本机开发证据、未取得的资格与设计理由分别以各owner和下述决定为准。

2026-11-10 审查补验：内部 Model 接管时保留准确原 owner，迟到 disposer 不从已经退休的 live Job 反查 authority。上述 Runtime 整文件44项／495断言通过；新增组合先复现 Provider 忽略取消、Job 转 unknown 后迟到清理失败仍可被另一 Store 接管，修复后同实例后续业务可完成，失败 drain 保持 Store 可读及原物理 owner，另一 Store 无法取得新 owner，disposer 不重放。

首条普通输入的标题兜底由启动前 Action 的原子 claim 保存，配置失败、首轮失败和空白仍保原文兜底，手动名称优先。Store 与 Desktop 首发占位共用 [`fallbackSessionTitle`](../trajectory/src/session-title.ts)。新输入不调用旧分类流程或捕获分类修订；保留的 sessionInputMetadata 接点及 raw／decision／clarification 收据只服务准确历史来源解析。已发布／关闭的尝试不重开，历史读取不补发命名。

Desktop 给会话绑定 `firstInputCommandId` 时，Store 按原输入、当前 owner 和稳定 Action Command ID 核验内部启动前 Action。首条输入应用前，会话在目录中保持隐藏，普通命令受理拒绝提交同 ID 的内部动作。[Service 标题回归](../../apps/service/test/isolated/session-title.test.ts)核首发的标题与业务 Run，[目录回归](test/isolated/storage/directory-owner-observation.test.ts)核首次准入和已登记动作的重复调用。

原全量429任务为342通过／87失败，整体返回1；完整文件摘要2563pass／450fail／183skip，Browser execute在已失败后的清理挂起中终止，故该摘要不是含其全部用例的完整总数。85个失败文件对照中，449个当前失败名称有448个HEAD同名失败；唯一独有名称所在协作整文件宿主复验11项／239断言通过。私有路径、平台、旧断言及原生构建限制保留，不能把名称交集当作原因全部一致。维护资产夹具不创建Runtime或调度命名，其超时后原生构建错误不构成本次命名路径的通过证据。本机原始证据已缺失。

千次顺序子轮次在当前工作树达到原250秒时限；HEAD曾以原测试在228.44秒通过，随后同缓存路径、同依赖及原生资产的未改原测试中，HEAD和当前非TUI源码均达到250秒。前600次SQL累计接近，尚无稳定当前独有差异；不放宽时限、不授予千次耗时资格。诊断不替代原测试。本机原始证据已缺失。

[统一执行](src/execution/index.ts)和[InteractionGate](src/execution/interactions.ts)区分业务信息与单次执行确认。`requestInteractionWithReceipt(question/plan_review)` 保存请求时完整 `informationPermission`，模式变化不取消原业务卡；接纳原答案前只计算原 Execution 的当前权限，硬拒绝仍拒绝，需人工或需审核只允许接纳信息，不因此启动审核或授予效果。当前控制读集的 SQL CAS 变化最多触发三次即刻重新观察；不重投卡、重复人答、调用模型或加入固定等待，其他身份、来源、版本、取消冲突不重试。持有自身执行槽、serial 资源或继承资源的执行请求信息时立即失败；业务等待须使用不持这些资源的定义，不自动暂停或释放活跃 lease。[信息回归](test/isolated/execution/information-permissions.test.ts)维护这些交错及资源边界。

可信定义 owner 可通过[执行确认声明](src/execution-confirmation.ts)在资源申请前要求本次执行的人类确认。当前权限的硬拒绝和独立策略仍有效；只有明确消费该 owner 确认的策略挑战，才由原 once 回答覆盖准确 Tool／Action 及声明中至多16个封闭自身 Job 步骤，不再重复该挑战的人工卡或审核。原定义、输入、attempt、owner 和有限步骤在最终 SQL 派发再次核实，步骤不能复制给兄弟调用、后来 Run 或其他 scope；问题／计划回答不取得这项资格，也不批准计划后的其他工具。[执行确认回归](test/isolated/execution/execution-confirmation.test.ts)维护三模式、模式切换、独立策略、取消和篡改反例；最终事务归 [Interaction owner](src/storage/sqlite/interactions/README.md)。

准备声明沿 Gate 已读取的真实 Execution，在当前硬拒绝之后才调用 owner；普通 Model／无声明 Tool 不额外读取一次执行投影。同一执行已接受的确认事实在资源排队或权限刷新后复用，当前权限与原展示材料仍重新核验；不把原批准策略当作现在的派发资格。AND／父子策略的各方来源以本次决定对象绑定，不依赖可选 snapshot，详见[权限 owner](src/permissions/README.md)。

- [根入口](src/index.ts)：`createRuntime`，import 不打开资源。Runtime 的短命令受理与异步运行分开；模型和工具等待不占控制入口。
- [扩展入口](src/extensions/index.ts)：具版本 Tool/Action/Query、JSON schema、公开内容 envelope 与有限操作。扩展只获得当前 Session、自有 namespace 的记录 CAS、公开 Run/Execution 和受控子工具；不取得 SQL、owner 或完整运行状态。
- [权限策略与 Shell 授权](src/permissions/README.md)：独立 `@kite-ai/agent/permissions` 与 `/permissions/shell`，统一三策略、权限约束、Shell AST/危险拒绝、摘要和最终 scope；Service 只注入宿主事实，Loop 保持通用授权接口。
- [计算机控制](src/tools/computer.ts)通过 `computer_execute` 运行单次隔离脚本。[Windows 适配器](src/tools/windows-computer.ts)按应用和脚本审核后直接调用随包程序。macOS 桌面动作逐项经过[应用授权](../../docs/active/authorization.md#内置桌面应用操作)，原生任务由现有 Shell Job 负责。
- [Agent Browser](src/tools/browser/README.md)：普通 Tool／Job／Query／Action、统一 `browser.execute` 与受 Job 监督的隔离持续环境；Native 新默认单入口按每次 API 沿原 Operations 权限执行，正式 PNG 复用工具图片合同。全局内置 `browser-use` 由 [Skills](src/skills/README.md)提供；固定后端、Linux／macOS 监督和旧显式配置保留，执行器当前仅 macOS 合格宿主可用，普通填写不适用于凭据。真实客户端资格归 Desktop owner。
- [普通问题入口](src/tools/ask-user/README.md)：`@kite-ai/agent/ask-user` 的纯工厂通过原 `requestInput` 提供 1–3 题、原选项和自由回答，并将原答案解释为模型与历史文案；默认选择及 child 禁用归 Service。
- [计划审阅与进度入口](src/business/planning/README.md)：真实用户计划审阅、来源绑定的步骤回执和唯一 Loop。专用验证工具、自动检查、checker 与 waiver 已退役。
- [宿主执行记录](src/business/execution-evidence/README.md)：保留 Runtime／Store scoped 历史查询，不再注册独立模型工具；缺失引用时不得重放效果。
- [Store 端口](src/storage/port.ts)：宿主使用的具名查询和事务；[记录](src/storage/types.ts)保存业务事实，非完整内存 State。
- [上下文选择与结果](src/storage/sqlite/context/README.md)：当前选择、完整历史和准确结果引用分开保存；双游标读取固定同一选择与顺序上界。
- [Profile 入口](src/profile.ts)：`selectProfile({dataRoot, profile})` 只读确定规范 data-root、逻辑名称与稳定 `profileAccessKey`，供 launcher 在启动前固定目标；import 与选择均不创建目录、取得锁或打开数据库。
- [离线维护入口](src/maintenance/README.md)负责显式备份、恢复和 GC。当前 Desktop DB11–13 的完整私有资产由 [manifest v21](src/maintenance/README.md#desktop-db1113-与-manifest-v21)承载。维护连接或句柄关闭未确认时，保留原资源、临时目录与 Profile 排他权至宿主实际退出。 [定时任务的离线校验](src/maintenance/desktop-schedules.ts)同时核对任务和运行快照的固定时区、错过处理和工作树选项。调度仍归 Desktop Main。
- [Profile 使用权入口](src/platform/README.md)供 SQLite 等宿主显式取得共享使用权。Electron Node 宿主调用原生锁端口，Desktop 的可信一次性 helper 可把同一锁交给 Main 持有的继承 fd。纯身份入口只做规范路径和 Profile 标识解析。
- [制品使用权入口](src/artifact-access.ts)：显式候选 shared/exclusive OS 使用锁，import 不 acquire，不授予 Profile/Store/执行权限；终端安装器与运行中的宿主共享此协议。
- [资源入口](src/resources.ts)：`createWorkspaceSerialLocks(profile)` 显式建立同 profile/Workspace 的共享 OS 串行键后端，宿主注入 Runtime；import 不打开资源，普通扩展不取得锁对象。
- [执行资源](src/execution/resources.ts)发布冻结总容量，经 `ToolContext.resourceCapacity` 可信注入；它不是当前空闲量或授权。默认内置 Browser 的代码解释器和页面会话不占通用进程槽，也没有固定的全局执行环境／活动会话上限；每个 Session 仍独占其解释器和控制权，未确认清理时拒绝替换原 Session 的解释器。显式复用通用进程池的宿主仍要求至少 2 个进程槽。
- [进程只读观察入口](src/process-observation.ts)：可信宿主在实际启动后显式读取原 PID 的 PPID、微秒出生和 kernel 状态；import 不加载 native 库，冷 decoder 不观察当前进程。观察不授予 spawn、信号、后代枚举或所有权，具体交接由 Shell／MCP／Service OAuth owner 保存。
- [SQLite 入口](src/sqlite.ts)：显式打开新 profile、一个专用 Worker；macOS 的解析／Store 原 Worker 收尾通过[平台 owner](src/platform/README.md)等待原 Mach 权终态和准确释放，再交接原锁。具体字段和事务由[基线迁移](src/storage/migrations/0001-baseline.sql)、[具名操作](src/storage/sqlite/operations.ts)维护；三端与完整资源门禁仍按进度保留。

Windows 桌面 [Shell 偏好和会话绑定](src/storage/sqlite/desktop-shell.ts)使用私有宿主记录。偏好按 Store 保存，实际后端在原会话创建或 Fork 事务内写入。该绑定随原根会话读取，与模型输入、公开扩展记录及 Fork 扩展快照隔离。恢复为新 Store 时按新 Store 读取默认偏好，已保存的会话绑定随数据保留。后端和权限验证归 [Service owner](../../apps/service/README.md#默认-shell-装配)。
- [Store 目录](src/storage/README.md)：原 Store 与实际 root 创建主体的有限 keyset 分页；Workspace 保持认证 profile 范围，空 Workspace 不依赖 Session 才可见。
- [唯一 Loop](src/loop.ts)：只使用模型/输入/执行契约；工具参数只有在完整模型响应保存后才能派发。
- [模型工具表面](src/model-tools.README.md)：leaf 用纯 `ToolDefinition.model` 声明公开名称与字段，UnifiedExecution 在任意 ModelAdapter 边界统一投影、校验并转回原内部输入；内部定义身份与权限继续准确绑定，完整baseline和操作key由宿主管理。历史只记录原公开名称及精简字段映射，Inspector 使用封存的实际工具表面，不从今天目录重建；具体名称表、opaque JSON 与隐藏工具边界归该 owner。
- [来源入口](src/sources.ts)：宿主显式配置的项目指令适配器，根 import 不读取文件。按可信目标链读取 AGENTS.md/CLAUDE.md 的实际内容摘要，相关新增、修改、删除进入派发前复核。具体 factory 的 disposer 与知识读取作用域保原文件资源到关闭确认；纯 `ContextSources` 及来源身份保持。
- [文件入口](src/files.ts)与[普通文件 Tools](src/tools/files/README.md)：显式 Workspace 的目录 FD、完整内容基线与精确修改；行读取、glob、查询分页保留明确范围。大正文使用完整 Artifact，显式分页继续保留选择范围。
- [Files 原生模块](native/files/README.md)：固定 cap-std／napi-rs 的 Node-API 能力 owner，官方 SDK 补齐 Windows 完整身份、句柄发布及关闭未知；build 携带固定原生资产，运行期无编译或旧 FFI 回退。
- [Artifact 入口](src/artifacts/README.md)：不可变文件先发布，再事务登记原 Store、主体、Session 与准确授权 scope；相同 hash 不授予其他 scope 读取资格。
- [完整 Model 正文与实际输入检查](src/model-body/README.md)：原产物正文与大 Model/Auto 请求以准确 scope 的不可变 Artifact 交接，Provider 前完整展开并核实 hash；只读原 Execution 请求及固定上界调用目录不捕获现在来源、不初始化 Provider，Worker 仍使用有限传输。
- [上下文显示估算](src/context-estimate.ts)：独立 `@kite-ai/agent/context-estimate` 纯函数，按[冻结模型与估算规则](src/context-estimate.README.md)计数消息、调用与工具 Schema。已保留的推理输出按实际执行配置核对原始回执。回合估算在保存与冷读取时均核对实测来源及计数关系。自动压缩预检和发送前检查共用[决策输入](src/runtime/decision-input.ts)，历史重建与实际执行共用 Shell 完成记录处理。每次估算按不拆 Unicode scalar 的最多 1024 个 UTF-16 code unit 分块，完整计入全部原字符；短文本保持原计数，长文本块边界允许近似差异。单次最多 128 块的局部缓存避免连续重复大段触发 BPE 病态耗时，调用结束不保留文本。取舍见[估算分块](../../.agents/notes/implemented/bug-fix/2026-10-15-context-estimate-bounded-tokenization.md)。最近请求显示优先取准确原请求已返回的输入统计，该 leaf 提供缺失时的独立本地估算；容量只接原冻结模型的明确窗口／输出预算，不猜容量、不修改请求或取得派发资格，累计 Provider 用量不代替当前请求大小。
- [Model 用量结算](src/execution/index.ts)消费独立 `usage` 快照，在成功、失败和取消结果中保存已收统计及原始明细；用量不授予成功终态或 Tool 派发资格。未收到的字段仍未知，无 SQL baseline／公开 HTTP schema 变更。真实 SDK→Core→SQLite→冷只读的[回归](test/isolated/execution/model-usage.test.ts)核四种结算；算法与取舍归 [AI owner](../ai/README.md)及[用量决定](../../.agents/notes/implemented/bug-fix/2026-10-16-provider-token-accounting.md)。
- [完整 Model 输出](src/model-output/README.md)：原 Execution linked segments 的完整 EOF、历史展开与 child 正文；私有 reviewer 另封存有限答案凭据，最终 Store 只核原 descriptor 和不可变登记，不以 preview 代替全文。
- [Task 入口](src/extensions/task/README.md)与[Shell Tools](src/tools/shell.README.md)：可信角色和原 Job 的普通控制工具，使用同一受控 operations；容量、输入与实际执行资格由 owner 记录。
- [Shell Jobs](src/jobs/README.md)：Windows Git Bash 同摘要冷准备通过跨进程锁串行发布两份闭包和清单，竞争者取得锁后完整重核，不覆盖损坏文件；显式 POSIX、macOS host／confined 和 Linux host／confined 的可信资产、执行范围与原进程结束证明；正式 verifier 已接准确只读 Profile Skill 来源，Linux 原生资格仍缺。
- [Web Fetch 入口](src/tools/web-fetch/README.md)：普通 `web_fetch` Tool、逐跳资源准入与真实 DNS/socket 绑定，惰性使用已构建的无执行能力解析 Worker；大正文保留完整 Artifact。
- [配置入口](src/config/README.md)：JSONC 评论保留与短锁 CAS、分层解析、脱敏封存、opaque credential refs 和惰性 OS backend。默认 Service 的每 Run 解析由 Service owner 负责。
- [Skills](src/skills/README.md)与[MCP](src/mcp/README.md)：摘要发现、按需正文/资源与具有版本的普通 Tool 快照。受管插件复用原 MCP 连接向可信宿主提供按需的工具目录与远端技能预览。默认会话从已选中的活动连接按需搜索 MCP 技能，目录和单文件分别走原有资源授权，内容作为外部工具结果返回。[内置账号工具预览](../../apps/service/src/plugin-account-tools.ts)由 Service 单独读取，只复用工具摘要转换。leaf import 不连接远端或启动进程。
- Skill Workflow 执行已退役，普通 [Skill 知识](src/skills/README.md) 保留；[退役边界](src/business/skill-workflow/README.md)保留历史导航。

未提交普通Action的结果不以Command.applied视为完成；同Session后续普通派发须继续核原receipt主Execution。准确Store/owner观察、合法detached Job与未提交Action的区分，以及真实最终提交故障测试归[Store owner](src/storage/README.md#未提交普通-action-的串行边界)。

MCP强制重连的建立失败收尾由[MCP leaf](src/mcp/README.md#强制重连持久发布与原事实)沿原operation有界等待真实Job终态，再核完整停止证明。运行中新holder的发布失败继续隔离；超时或迟到结算不追改原unknown，通用Execution与Query合同保持。

新执行由[权限策略](src/permissions/README.md)和[派发前复核](src/execution/interactions.ts)决定。旧策略的 check 不能取得执行权，原审核记录只供追溯。模型重试不再参与授权。

自动审批定位嵌套扩展 Action 时，原始调用和准备后的参数分别由独立摘要绑定。Runtime 只沿经校验的原父 Tool 查找行为清单，并核对 Store、Session、原命令与派发回执；父子关系或任一摘要不符时仍拒绝。这个关联不替代 Action 本身的审批，也不允许借用其他 Run 的授权。

## 生命周期扩展

生命周期入口只有一层 `Extension.lifecycle: LifecycleHooks`。`Run` 指一次持久任务执行，`Model` 指其中一次模型尝试；Agent 实例可以经历多次 Run，每个 Run 可以调用多次 Model。命名区分两种合同：`before*` 选择由 Runtime 等待的普通业务 Action，`on*Start/on*End` 订阅只读事件。用词参考 [OpenAI RunHooks](https://openai.github.io/openai-agents-python/ref/lifecycle/) 的 start/end 事件与 [LangChain middleware](https://docs.langchain.com/oss/javascript/langchain/middleware/custom) 的执行阶段；两者并非统一行业协议，不把异步通知冒充可修改状态的 before/after middleware。

| 时点 | Extension 入口 | 能力与执行边界 |
| --- | --- | --- |
| 显式任务输入准备前 | `lifecycle.beforeRun` | `run.start/input.follow_up` 配置解析前，纯选择自身全局注册的 Action；实际业务经过原权限、取消与 operation key |
| 新 Run 激活后 | `lifecycle.onRunStart` | Run 保存成功后发布；内部 child 和自动 report 的新 Run 同样可观察，原 Run 恢复不重发 start |
| 模型输入准备与派发前复核 | `context.capture/captureBatch` | 从自有 namespace 的只读投影贡献带来源的 `user` 数据；可能因刷新、重试多次读取 |
| Model 派发准入后 | `lifecycle.onModelStart` | 原派发已确认且取消已复核，在进入 adapter 前发布；权限拒绝或派发前取消不发 start |
| Model 结果提交后 | `lifecycle.onModelEnd` | 只读观察实际成功、失败、取消或未知结果；每个重试 Execution 保留自己的身份与结果 revision |
| 显式输入的 Run 正常完成前 | `lifecycle.beforeRunComplete` | 必要条件已满足后、最终成功 CAS 前选择普通 Action；不是完成事实，也不替代必要条件 |
| Run 终态提交后 | `lifecycle.onRunEnd` | 只读观察实际完成、失败、取消或中断；不等同于后台工作结束或资源 disposer 完成 |

所有回调均可省略。两个前置回调接收冻结的 `RunBoundaryEvent`，返回 `LifecycleAction` 或 null；启动前的 `run` 为 null，完成前为原活动 Run。只从全局注册扩展选 Action，按注册顺序逐个选择并等待执行，不提供 `next()`、可包裹的 Loop 或重试控制。内部 `child.start` 和自动 `job.report` 不执行这两个钩子，避免 Action 创建的 child 再从完成钩子递归创建 child；子任务的正常 Tool/Action/Job 能力继续通过原 operations 工作。恢复不重跑启动前 Action，完成前仍按原命令身份去重。

四个观察回调接收 [ModelStartedEvent/ModelSettledEvent/RunStartedEvent/RunSettledEvent](src/extensions/lifecycle.ts) 的冻结有限事实，包括来源 Store/Session/Run/Command、稳定 `eventId`；Model 另含原 Execution、定义与 attempt，Model 结束事件另含结果 revision 和标准用量；结束事件均含实际状态。缺失用量为 null，不推算 total；不提供请求、响应、reasoning、凭据、Provider raw 或内部 owner。详细结果继续通过宿主原 scope 的读取契约取得，事件身份本身不授予读取或执行权。

正常路径由 Runtime 平铺推进，虚线表示发布通知，不等待回调完成：

```mermaid
flowchart TD
    Input[显式任务输入] --> Before[beforeRun：顺序执行普通 Action]
    Before --> Activate[解析配置并保存新 Run]
    Activate -.-> RunStart[onRunStart]
    Activate --> Context[准备上下文与当前 Step]
    Context --> Admit[权限、必要条件和派发复核]
    Admit -.-> ModelStart[onModelStart]
    Admit --> Model[调用 Model adapter]
    Model --> Commit[提交 Model 结果]
    Commit -.-> ModelEnd[onModelEnd]
    Commit --> Decision{工具或继续模型？}
    Decision -->|需要| Tools[普通 Tool / Job]
    Tools --> Context
    Decision -->|完成候选| Conditions[核实必要完成条件]
    Conditions --> Complete[beforeRunComplete：顺序执行普通 Action]
    Complete --> Finish[最终完成 CAS]
    Finish -.-> RunEnd[onRunEnd]
```

失败或取消直接保存实际终态后发布结束事件；Model 准入失败可以只有 end，没有 start。最终完成 CAS 若发现新输入或义务变化，会回到原 Loop 或完成核对，前置业务 Action 不因此重发。内部 child 复用相同 Run/Model 主链，省略图中的两个业务钩子；自动 report 从创建新 Run 开始。context 是可重复的来源捕获，不另叠一条修改同一模型输入的 beforeModel 转换链。

Model 的 start/end 均绑定该次实际冻结 Step；Run 的 start/end 均绑定初始 Run 配置，不随后来 Step 或其他 Session 的目录替换。通知仅在原事实或准入 ACK 可确认时发布；配置拒绝无 Run 时不制造事件，完成 CAS 重试不重复发布。冷读和重复原 Command 不重放；恢复只发布本次推进到的 Model 边界和新到达的 Run 终态。已有必要条件与 completion governance 继续负责成功终态，观察回调不能更改已提交结果或创建受控工作。

[观察队列](src/extensions/lifecycle.ts)按同一 callback 的发布顺序交付，最多保留128个在途/排队通知，每个 callback 最多16个排队项；超出丢弃新通知，异常只停用对应 callback。不同 callback 独立推进，不承诺彼此完成顺序，也不采用 middleware 的反向退栈顺序。start 表示事件发布边界，回调可能稍后才执行。执行和 Runtime 关闭不等待观察 Promise，不为其保留 Run lease、permit 或 Store；关闭丢弃待交付通知。进程内同步阻塞不能由此抢占，也不构成恶意代码隔离。需要保证发生的后续业务仍通过原 Action/Job/必要条件登记，不依赖通知必达或 exactly-once。

[真实 SQLite 回归](test/isolated/extensions/lifecycle-observers.test.ts)覆盖开始/结束 ACK 屏障、注册顺序、child 无业务钩子重入、成功/失败/取消/拒绝、模型重试、原 Run/Step 版本绑定、冻结与脱敏、慢/异常观察和冷读零重放；[真实进程退出后的恢复](test/isolated/extensions/lifecycle-recovery.test.ts)核原 Run start 与已结算 Model 不重发；[队列测试](test/lifecycle-observers.test.ts)核有限压力、交付顺序和关闭丢弃。旧 `runLifecycle.prepare` 迁移至两个 before 回调；曾使用的 `afterModel/afterRun` 统一为 `onModelEnd/onRunEnd`，不保留双入口。原 `before_start/before_complete` 持久 Command key 及 `model.settled/run.settled` 事实身份保持稳定。设计边界见[生命周期观察决定](../../.agents/notes/implemented/architecture/2026-10-18-settled-lifecycle-observers.md)。

## 当前执行与恢复边界

配套桌面的模型历史页可以随选中消息携带同一 SQLite 读取快照中的有限执行事实。Core 按原序取回工具正文和模型输出，使用所属的历史或估算只读队列核原注册引用，文件读取继续核验完整分块链。同一个 Run 内，经过当次身份复核的原分段输出和工具正文可复用已经验证过的字节。终态用量估算从单独持久的原输入、选择和消息水位查回。 [组装与终态回填](src/runtime.ts) · [Store](src/storage/README.md#消息历史变更读取) · [Windows 模型流](../../apps/service/README.md#配套桌面的会话执行与读取)

Runtime 的公共 admission 方法由同一个 `accountEntry` 同步封门并计入关闭等待；方法体不重复同一首行 `runtime_draining`。异步等待后的复核、控制与只读入口、私有回调及不同错误码保持各自职责。原生命周期、Fork 和恢复验收及保留理由见[默认主链精简决定](../../.agents/notes/implemented/simplification/2026-10-11-service-agent-default-composition.md)。

创建与命令写入核对原 `expectedStoreId`，同一 ID/语义返回原事实，内容冲突拒绝。普通 `run.start`／`input.follow_up` 先经 Store 的只读 `validateCommandAdmission` 核原身份、前驱及上下文，再在后端自动核实遗留 owner；原 OS 锁仍被持有时不抢占。正常 owner 交接的 generation 变化最多重读三次，孤儿组按既有协议结算；完整原 Tool 历史闭合后才受理新工作，不依赖客户端的手动恢复入口。原 ID 冲突先拒绝，已落定回执不触发核实，真实 unknown 和权限边界保持。`input.steer` 同样核实读后丢失的 owner；准确原目标已终结则拒绝为 `input_target_stopped`，不改请求种类、不指向新 Run，也不替代新任务关闭旧 frontier。统一执行先保存意图和派发依据，再调用真实适配器；权限、取消与必要依据在派发边界复查。已派发工具没有可核实结果时保留 `outcome_unknown`，不以普通异常推断没有外部效果。模型不完整响应不能启动工具。

`run.start` 与公开 `input.follow_up` 的可选 `selectedSkills` 保存原有限数组并进入请求摘要，Core 不解析名称或读取 Skill 文件。宿主须同时提供 `resolveRunConfiguration` 和显式 `supportsSelectedSkills:true`；未支持时原 Command 持久拒绝，零 resolver/Model/Tool，历史同 ID 仍先核原摘要。省略与空数组是不同意图，活动 steer 不能改变此项。默认 Service 的目录解析、子任务实际 ID 继承与快照由 [Service owner](../../apps/service/README.md)负责。

同两种命令的 `extensionInputs` 是通用 `{extensionId,definitionVersion,input}` 原始意图数组，保留顺序、重复项以及省略与空数组的区别；Core 不解析扩展 payload。只有 resolver 与 `supportsExtensionInputs:true` 同时存在才支持，否则原 Command 持久拒绝且零 resolver/Model。活动 steer 不支持此字段。宿主负责具体版本与输入验证，initializer 在首次 Model 前只创建必要元数据，动态 requirement 自动绑定注册 Extension 的判定器；缺实现不能降为普通提示。

启动器用 `@kite-ai/agent/profile` 的 `selectProfile` 固定预期身份；SQLite 打开复用同一解析，再校验私有目录、no-follow 路径并取得协调锁。尚不存在的 data-root 从现存祖先规范化，profile 数据单元替换不改变外部协调键。选择结果不授予读写或锁权限。

新数据使用显式 `dataRoot/profile` 下的 `core.db`，不会发现或导入旧 Kite 文件。协调锁位于数据单元外，Session 的 OS 锁先于持久 owner generation；正常释放复查命令与活动工作。空列表读取后、实际释放前新接受的准确 Session 命令，在原执行组没有未结算工作时由同一 generation 继续处理；有限宿主观察与 acquire/release 共用阻塞条件，不赋予恢复权，详见[Store owner 边界](src/storage/README.md)。普通重启读取原业务结果；遗留在途/未知工作限制相关执行，不自动接管或重跑。SQLite 内容、回执和变化通知在同一事务提交，网络观察不参与完成条件。

`cancelCommand` 与 `cancelWork` 在短事务中核对原主体、Session 和准确目标；取消从指定 Command/Run/Execution 的实际执行 seed 沿 attached 边传播，父终态不隐藏活跃后代，detached sibling 不被局部取消扩大。普通 Tool 的 execution cancel 不标记其共享 Run Command。Session 全量停止写持久根工作边界阻止迟到因果派发，后来明确新顶层工作仍可开始；foreground-only 停止只覆盖当前 Run 与 attached 后代。受理回执为 `cancel_requested`，不冒充停止确认，也不覆盖真实终态。

Model 的实际 Store 派发事务以 `cancelled_before_dispatch` 拒绝时，原未派发尝试收束为 `cancelled`，不等待本地 abort 通知到达。输入、授权、条件等派发前钩子或已派发 Provider 的同名错误仍是原失败；原错误、执行身份、资源释放和零适配器派发事实保持。[确定性控制回归](test/isolated/execution/control.test.ts)覆盖持久取消与通知交错及这些拒绝边界，真实多会话流式负载继续核取消隔离与全部终态。

接收实例最多保留 256 个待派发 Session，以 250ms 起测间隔等待正常 owner 交接；本 owner 从持久 Command/Execution 观察精确取消，再停止自己的对应句柄。取得安全派发边界失败后停止该 Session 的自动轮询，Command 查询显示带本实例身份的局部 `dispatchFailure`，不改写持久完成事实，也不隐式恢复或重放；其他 Session 可继续，准确取消仍可用。冻结 owner 不被抢占，网络订阅释放不参与这条路径。Worker 按控制/正文/查询加权调度，预留控制容量；可选 `onTiming` 观察实际排队、SQL 和 COMMIT，观察异常不能影响提交。

已登记的根 Session 仍有本实例 hot operation 时，空 accepted 列表不删除其轮询登记；peer Service 后接纳的准确根 Session Command 继续交给原 owner 的 pump。后台 Job 等待 process/Workspace permit 不阻止主 Action 返回，但不允许第二 Job提前启动。原 generation、未提交 Action、cold/unknown和关闭守卫仍在现有派发路径核实；不扫描全 profile，也未取得跨 child Session 的新 intake 资格。[确定性交接测试](test/isolated/execution/owner-handoff.test.ts)在首个命令前安装真实空控制轮询屏障，核两个 Store/Runtime、原 owner 排他锁、同 generation、planned Job和各启动一次；当前 5 tests / 36 assertions，原[真实 Shell Service](../../tests/isolated/unified-agent/shell-service.test.ts)四场景 / 51 assertions通过。取舍与原 idle 交接边界见[同一 Note](../../.agents/notes/implemented/bug-fix/2026-10-03-idle-owner-intake-keeps-original-generation.md)。

受控 Job 先按稳定 operation key 原子登记 Command 与 planned Execution，applied 回执只表示创建，实际 handle 由 `markRunning` 保存。普通 Tool 的 namespace 从原 Run 或准确成功 Model 的实际定义绑定核实；后者还核对 Model 请求中的工具版本、同 Store/Session/rootWork 和原 Run，受控无 Run 子操作核对有限父执行链。namespace 资格不替代实际工具授权。Job 继承来源、根工作和必要业务约束。attached/detached 只改变局部父取消边，根工作停止与删除仍有效。终态与目标 Session/contextSelection 的 pending 或 suppressed 投递事实同事务保存，不自动续轮或调用模型。

Job.start 的可选只读 `dispatchAuthorization` 来自资源等待后的最终 decision，仅在原 `markDispatching` 事务接受权限与 controlReads 后交付。Core 克隆 revision/namespace/version/data；人工批准和自动批准保留原 decision snapshot，包括实际 childPermissions 的父子交集树。它是通过派发边界的宿主执行范围元数据，不是新 grant，不覆盖硬门禁或取消。默认 macOS／Linux Shell 与正式 verifier 消费各自实际定义的全部原策略交集；Core 不认识 Shell mode/路径含义。

本地子 Agent 通过固定宿主 `childConfigurations` 与普通 `operations.ensure({request:{kind:'agent',configurationId,input}})` 登记。默认 Service 在原子创建 child Session、Command 与 carrier Job 前预留所属主会话的名额，未启用此设置的嵌入宿主沿所选的原调度策略。子 Run 激活后复用同一个 `executeRun/defaultLoop`。父 Tool 等待子工作不持有模型槽；主会话可以创建多个直接子 Agent，子会话不能继续新建下一层。Host 在准确原回执查回后、配置准备前按持久 Session 关系拒绝新建；子模型目录同步去除准确内置创建工具，直接协作者的管理仍核准确原调用身份。普通 Tool→Job 嵌套及其许可不受此 Agent 层级限制影响。子 Tools/Jobs/namespace 不得超过实际父 Step 允许范围，准确调用执行父子 policy 交集；Ask 与 Review 同时适用时保留双 proof。可信 fresh resolver 使用真实 Store Workspace，新 carrier 重新解析绑定；其 `records.forExtension(id).get(key)` 只读实际父 Session 已绑定 namespace，Host 自动封存有限完整投影 digest/read-set，在 carrier 创建及 child activation 的原事务复核，缺失读取也参与 CAS。getter 随 resolver 结束关闭，不交给 Model/HTTP；空读集不为 runless 工作虚构祖先 Run。同原 key 的冷热查回不重新解析或启动。后台 Job 真正结束后才释放原 binding lease。后台 child 完成前保留根执行组 OS owner；精确取消按 attached 关系传播，根停止仍阻止迟到后代。真实 child SIGKILL 恢复保留原 scope、partial、执行身份与未知效果，不自动重新调用模型或工具。

可信宿主的 `readRunExtensionRecord({sessionId,runId,extensionId,key})` 只观测准确当前 Store、实际 Run manifest 所含 namespace 的原记录，拒绝外部 origin/fork provenance；返回 clone/freeze。它属于 Runtime 的普通只读资源生命周期，不取得执行 owner、不初始化 Provider，也不增加 HTTP 或 Model 能力。Service 可由原 immutable activation anchor 读取最低审批，不能用模型输入或有限当前视图猜权限。

普通 Task 的模型表面由[六工具 owner](src/extensions/task/README.md)维护，默认通用 child 异步受理并在 carrier ensure 事务保存有限 `agent_completion` 订阅，不让模型选择 required/background/after_turn。稳定 Agent 以 child Session 为身份，每轮仍有准确 carrier、Run、配置、结果 revision 和取消范围。已受理 child 满槽时保留准确 planned carrier，等槽位后在激活前重核当前权限；后续普通父输入不因 selected-work 使它暂缓，准确停止、取消及旧控制仍核验；具体边界和回归由同一六工具 owner 维护。旧 Task 工具、参数、专用 required-result 义务及显式 after_turn 执行已删除；通用受控 Operation、当前邮箱订阅与 Planning 条件保留，没有旧工具兼容入口。

child 在实际激活时持久保存 `deadlineAt=startedAt+1_800_000`，根 Run 的 `deadlineAt=null`。Runtime 计时器与 SQL 最后派发使用同一固定期限，到期按真实 Run 提交取消并停止 attached 域；已激活独立 child 与 detached Job 保持自己的适用域。迟到 partial、终态或 unknown 可以保存，不能启动新工作。没有公开短期限或累计 token/Tool/attempt 额度。 子 Run 离实际期限不足五分钟时，新的普通模型请求尾部提示该真实期限和组装时的剩余时间；根 Run、不临近期限和已封存请求不补此提示。提示参与原输入预算，估算重用原已保存内容而非重算历史倒计时，不改变取消逻辑或提供新权限。期限 owner 与真实持续等待证据见[child README](test/isolated/child/README.md)。

审批与问题的权威事实由[Interaction 事务](src/storage/sqlite/interactions/README.md)保存。宿主权限判断可返回 `approval`，Core 在获取 Tool/Job 资源前登记准确参数、定义版本、policy revision、来源和必要 refs；等待不持有该执行资源。超过有限卡预算的完整人工请求由可信 sealer 发布到准确原 Execution scope Artifact，有限卡复用 `policy.review` 完整附件协议；接受及最终授权均核原内容与当前准确 policy/input，卡预算不扩大，正文不截断。根入口回答保存同一请求的答案，实际 owner 复核当前权限和新鲜度后接纳，`markDispatching` 还要求准确决定引用。子请求从真实 ancestry 派生根展示投影，公开 child 入口不能直接回答。人工明确拒绝只拒绝该准确调用，不提交整 Run／Command 取消；原失败交给后续模型，批准、接纳和执行是不同事实。`ToolContext.requestInput` 登记当前已派发 attempt 的有界问题，使用实际每 Run permission binding 与 control-read stamp，schema 校验和接纳后返回信息，不获得其他执行权限；等待期间 stamp 漂移拒绝接受，迟到答案保留历史而不复活取消的工作。

纯 [ask_user](src/tools/ask-user/index.ts) 区分准确执行取消与整 Run 取消：只认相同本执行 signal.reason 的已定义取消代码，或 [InteractionGate](src/execution/interactions.ts) 从已保存、准确同 Scope 的 cancelled Question 生成的类型化证据。该叶返回真实取消信息并让同 Run 继续；空答案取消和整 Run Ctrl+C 保原行为，foreign／错误 kind／未确认的 abort 不借此变成成功。Core 通用已尝试适配器的 unknown 分类不变，不能将无副作用问答的有限证据推广到文件、Shell 或网络效果。

自动审核属于权限系统，宿主选择 `authorizationCheck` 模型绑定和[可信工具行为](src/tool-behavior.ts)。准确定义对象及 kind／id／version 共同登记，普通 Extension、MCP 或模型参数不能提供可信回调。权限策略返回通用 allowed／approval／check；`check.behavior` 明确所选解释器，AND 只保全体一致的行为。Shell owner 准备命令和受限文件证据，Core 绑定任务与有界对话，Shell owner 解释风险、授权程度、范围匹配和理由，Files／worktree owner 计算有限范围；Loop 与 Interaction 不按工具名选择本次审批算法。原 Tool.execute/resume 与 Job 生命周期继续执行和恢复。

Core 保存原 Session 的 `authorization.check` Command 和无 Run Model，复用模型派发、取消与总预算。完整 EOF、stop、零 ToolCall 后调用原可信解释器，把原输出及通用 answer 封成[统一回执 v1](src/authorization-check-output.ts)；内联和 Artifact 使用同一绑定合同。Worker 只核原目标／attempt／inputDigest、Run 行为、封存请求、完整输出和私有 owner 来源，不装配回调或重新解析领域风险。新版冷读只读封存结果，缺回执、错绑定、输出不足、取消及迟到结果都不能批准。总预算涵盖等待、准备、排队与全部有界审批尝试，耗尽未派发结束，不产生超时继续、材料批准或会话 grant。准确父 Tool→自身 Job 的复用由 owner 提供通用 parent proof，SQL 核真实父链与两方输入摘要；独立调用、独立 checker 和人工上限保持。新版 grant、撤销与最终消费归[权限 owner](src/permissions/README.md)及[grant SQL](src/storage/sqlite/permission-grants.README.md)，完整行为／冷读证据归[非内置格式回归](test/isolated/execution/tool-behavior-review.test.ts)与[原审核回归](test/isolated/execution/authorization-check.test.ts)。

[输入事务](src/storage/sqlite/inputs/README.md)区分准确活动 Run 的 `input.steer` 与独立 `input.follow_up`。Core 在安全检查点按持久顺序应用 steer，尚未派发的旧模型或符合条件的完成治理调用沿用 `superseded_by_user_input`。正在输出的普通模型请求可以在原轮内中断，已开始的工具批次保留原参数、来源和真实结果。最终派发与 Run 完成事务复查 pending 输入，完成附近到达的 steer 仍继续同一个 Run。follow-up 保留自己的命令和原 afterRun 关系，不因后来工作或原 Run 取消而换目标；单独取消未应用输入不会生成消息。公开 child 输入目前仍限制在宿主受控路径，完整业务追加消息继续按方案实施。

[主循环](src/runtime/loop-context.ts)为一次模型步骤限定引导的有效期。[模型派发](src/execution/dispatch/model.ts)只把这个步骤中已应用的 `input.steer` 来源对应的用户纯文本交给可选的传输控制器。中断旧流后仍按正常流程重新核对选择、生成请求和登记新尝试。宿主可在此期间保留推理连接。未确认的原生引导按模型失败收尾，不参与连接重试。

有序工具派发接收 Core 独立的真实 dispatched 事实；未派发且被新输入取代的取消正常释放顺序，不将同 Run 误终止，也不把扩展自报的取消当成资格。完成治理工具在真实未派发的上下文／能力／输入变化后重新走 Model 与条件边界，重新准备 directive，不复用旧输入。治理准备前冻结输入／能力／来源，准备后和最终派发仍核同一依据；完成评估期间到达的 steer 先进入新模型，不拿旧 unsatisfied 结束 Run。条件评估仅对 Core 实际观察到的读集版本冲突让出调度后重读；最终完成证明失效时仅核本 Run 实际观察的义务／记录／执行安全版本是否推进，不以全局事件当作进展；[无关会话回归](test/isolated/execution/completion-unrelated-progress.test.ts)防止静态失效义务反复重评。扩展抛出的同名错误、真实拒绝、已派发故障及未知效果仍如实处理。[有序派发](test/isolated/execution/tool-dispatch-admission.test.ts)与[完成检查](test/isolated/execution/completion-refresh.test.ts)分别覆盖这些边界。

模型请求使用当前选择的完整消息与结果来源，按两个独立游标穷尽固定上界，不从屏幕历史或通知推断输入。每次准备模型请求前，原 owner 按真实完成游标分页消费合法 pending Job；消费引用、delivery 与内部回执同事务保存。完成游标保存在执行事实中，裁剪通知后仍可查；已派发模型不被后来结果改写，idle 结果不触发模型。child 同 Loop 消费自己的内部结果，根上下文只消费 carrier 的公开终态。结果以低信任 `user` 数据和准确、唯一的 source ID 呈现，保留原 execution/revision/Store。

准备模型请求时，SQLite 在同一只读快照返回待处理输入和 Job 结果的首批候选。Runtime 依次应用待处理输入、旧报告、邮箱，再在原 Job 消费位置复核 Store 水位。水位相同时复用首批候选，水位变化时在复核的同一快照重读首批候选和上下文选择。Job 仍按完成游标分页，消费与模型派发各自使用原事务复核。 [SQLite 上下文](src/storage/sqlite/context/README.md) · [竞态回归](test/isolated/context/result-checkpoints.test.ts)

空闲根 Session 的 Rewind 核实整个执行组及完整消息/工具配对，保留原历史并原子抑制旧 pending；当前选择只保留所选旧前缀及后续新消息，重复回退不会恢复已排除分支。已消费且保留在选择范围内的结果继续使用原 source ID。显式 include 保存新的选入意图及原结果出处，不重跑工具、不恢复 suppressed delivery、不启动模型；活动 Run 的新 include 当前返回 `input_busy`。完整 Fork、压缩、自动续轮及活动输入整合继续按进度表推进。

无模型 Action 使用 `runId=null` 的受控 Job，子工具仍经过同一个 UnifiedExecution。普通子 Tool 的未结算事实阻止父 Action 成功；已创建的 Job 由独立执行身份继续监督，父 Action 可以保存启动调用的真实结果。可执行扩展记录首次保存时由宿主记录原 Store 来源；同 operation key 的绑定包含定义、参数、主体和父取消关系。恢复来源缺失或不可核实时拒绝新增执行。Query 只得到只读投影，查询不会调用模型或启动恢复。 Action 在实际派发 scope 捕获宿主已注册的不可变 tools/jobs/extensions 与原权限、必要条件及审查绑定；后代沿原 scope 使用同一集合，并通过 Runtime 资源租约保持到所属监督终止。真正无祖先 Run 的 child 可使用可信角色，但仍须满足这组父能力，不能从每 Run 配置增加 Action 未注册的工具。

模型来源变化时旧工具不派发，唯一 Loop 的下一次请求看到刷新后的实际指令。无模型 Action 的旧未派发 freshness attempt 先结算，最多重新准备一次并重新授权新的执行 ID，原 Command 输入与旧来源保持不变；`preparingNextAttempt` 回执随事务提交，等待者不能把旧 attempt 的失败当作原命令最终完成。再变化或重新准备失败保留明确失败/需核实。文件系统复查与 SQLite、外部 I/O 不是原子事务。

主 Run 的来源请求按定义及完整输入语义摘要保留，`ContextSources.captureBatch` 在检查点接收全部原请求；未提供时仍逐项调用 `capture`。Core 与 Extension 不设来源数量额度，仍核格式、namespace、同 ID 摘要一致与准确 Session。默认项目来源完整读取全部适用指令，不设目标／目录／字节额度；nofollow、原文件实体、范围和 UTF-8 校验保持。批量理由见[完整来源捕获 Note](../../.agents/notes/implemented/architecture/2026-10-10-complete-checkpoint-source-capture.md)，当前长期执行取舍见[持续执行决定](../../.agents/notes/implemented/architecture/2026-10-15-long-running-agent-continuation.md)。

扩展completion条件可等待准确Job的结果接纳；Job本身终态不等于原Run已收到该结果。nested Tool登记要求时沿可信实际父链定位原Run，Runtime与Store在等待事务重核同Store／Session／root work、namespace、记录revision与selection；不能拿当前active Run补绑。自定义业务记录不恢复已退役Task的operation_result消费，等待沿原change cursor／取消／期限，不新增Loop或公共字段。当前[Browser人工receipt](src/tools/browser/README.md#异步人工交接候选未发布)按此保持原任务直到实际相关回应接纳；当前Task默认仍沿 `agent_completion` 邮箱交付，不登记旧专用结果义务。本次合并的[准确receipt等待](test/isolated/storage/condition-result-wait.test.ts)与[人工交接Runtime](test/isolated/browser/human-async-runtime.test.ts)分别核不可变等待证明和同Run实际回应、取消与未知边界，真实Native范围另核。

唯一 Loop 的主 Run 无总期限或累计额度，子 Run 激活后固定 30 分钟，包含等待后代的时间。暂时性 Model 失败沿本页模型重连规则继续等待和尝试，保留原失败 Execution 血缘并响应取消。长度截断的纯文本作为真实响应段保留并继续，截断工具批次零派发，摘要长度截断不发布。来源／能力变化可反复重新准备。完成治理不以重复诊断 key 代替当前必要条件核验。Shell 只有明确 `timeoutMs` 才有单次总期限。

子轮次的持久期限到达时，Runtime 启动原 `deadline-${runId}` 取消并立即向该轮本地执行发送停止信号。轮次异常路径等待同一取消写入后再结算。停止的部分回复、已保存工具结果与仍未知的副作用保留原事实。[期限回归](test/isolated/child/deadline-runtime.test.ts)持有实际 SQLite 取消写入，核本地 Model 已退出，而原轮次仍等待取消事务；释放后核原请求和准确期限原因。

长度续写请求遇到可重试 Provider 失败时，Runtime 仍从当前持久历史、真实人类补充、权限、工具和 Host Sources 重新准备，只恢复 Loop 的准确临时续写尾项。该尾项须绑定同 Store/Session/Run/工作/原 Command 的成功纯文本 length Execution；完整原输出与新历史中的唯一原 assistant 正文一致才允许追加。若当前已发布压缩已准确覆盖该原 assistant，则验证同 selection 的覆盖上界、原正文或完整 descriptor 及当前真实摘要后退役旧尾项，沿新摘要继续，不把旧正文灌回窗口。无效证明拒绝继续，普通重试不增加尾项，也不把失败尝试的部分文本加入上下文。[长度后重试回归](test/isolated/execution/model-length-retry.test.ts)核超过64KiB原 Artifact、真实 Tool、人类补充及 Source/权限刷新和错工作反例。

Tool 的 `failed`、人工／自动拒绝、adapter 抛异常与 `outcome_unknown` 必须先结算原 Execution 和配对消息，再作为原 call 的准确结果交给下一 Model；不以 Tool 异常或同参连续五次失败结束 Loop，也不新增自动重试。已调用 adapter 后抛异常仍保守保存 unknown，不宣称没有效果。[执行边界](src/execution/index.ts)在adapter catch内建立一次独立纯JSON快照，拒绝循环、BigInt、非有限值、accessor和可执行toJSON，且不运行getter／toJSON；非法返回以 `outcome_unknown / invalid_tool_result` 配对交回，后续校验、status、content与持久结果只用该快照。原失败序列按实际 dispatch 标记记录，来源／能力准备失效不冒充已派发失败；该记录不再是 Run 取消条件。明确用户取消仍停止，无法保存原终态或 authority／Store 损坏仍失败关闭，Loop 不编造结果。[Loop 真实回归](test/isolated/execution/loop-tool-results.test.ts)、[长任务回归](test/isolated/execution/long-running.test.ts)与[原 Run 接续](test/isolated/recovery/run-resume-runtime.test.ts)核原配对、五次以后正常解释、零自动重放及持久边界；决定与历史替代范围见[工具结果与 Loop](../../.agents/notes/implemented/architecture/2026-10-29-tool-results-preserve-agent-loop.md)。

[模型失败呈现](src/tool-failure-presentation.ts)只把工具拥有的解释整理为简洁英文，区分失败、取消、明确未执行与未知；[已知公开原因表](src/tool-failure-causes.ts)补参数和当前状态的原因，不授予重试、不从机器码推断效果，也不公开任意私有 Error。解释不使用内部 Run／Session／Job／carrier／dispatch 词汇代替原因；stdout／stderr、MCP 业务数据和非英文原业务正文保真，原完整错误码、身份、审批及恢复事实仍归持久回执。普通 Files 确定缺失是 `succeeded/exists:false` 的读取观察，不走失败呈现；私有文件、权限、损坏及未知保持原分类。固定 [Runtime 交接回归](test/isolated/execution/public-failure-causes.test.ts)核代表裸码到下一 Model 的解释及原始业务正文保留，不证明真实模型任务稳定完成。

非法返回增量先在真实Runtime／SQLite得到7类红例，修后完整Loop结果16项133断言通过，保留原Store终态trigger失败与用户cancel语义。合法inline／artifact模型呈现3项77断言、正式PNG到下一Model1项9断言通过；formatter原仅一组调用的旧预期因Loop继续第三Model而失效，现精确核两组成功历史，失败结果仍不进入formatter。受影响的并行、派发、长任务、授权、Browser执行／页面／人工、Files与Task共10文件独立进程复验为146通过、0失败、1项Windows专用跳过、1678断言，Agent类型通过；固定模型与受控adapter不代证付费模型或Native客户端资格。

普通来源发现与旧依据变化分别处理。[文件工具工厂](src/tools/files-tools.ts)仅为 read/list/glob/search 提供可信 `ToolDefinition.contextDiscovery=read_only`；Core 冻结原 Model 的 source requests，各 Tool 用原请求集加本次准确输入复核，不混入同批兄弟刚引入的目标。只有宿主捕获的低权限项目指令新增、原模型全部来源仍不变时，合格只读调用可以继续；下一 Model 同时取得新指令与真实结果，不追溯改写旧 Model。未知工具、扩展自报同 kind 和不透明来源没有该资格。[混合批次回归](test/isolated/context/tool-batch-freshness.test.ts)验证正常四项各一次及旧来源改写／删除保守拒绝；[真实 SIGKILL 恢复](test/isolated/recovery/source-discovery-resume.test.ts)核原 response 和下一 Model planned 两个边界，四个读取不重放。

[模型上下文组装](src/model-context.ts)统一普通请求、压缩请求和展开校验的来源位置。默认宿主通过 `agentContractSource` 将[固定基础指令](src/prompts/agent-contract.md)与[静态 Shell 使用指导](src/working-environment.ts)组装为 `agent:contract`。提示模板随 Agent 构建内嵌。Kite 固定模板沿用 Codex 的自主执行原则，明确任务完成、验证、工作树和压缩恢复规则。简单任务可直接回答，长任务按关键进展反馈。提问、技能加载和工具发现按 Kite 实际提供的工具与参数执行。各工具组合共用同一模板，末尾追加 Kite 的授权与审批规则。模板中的工具引用不注册工具，也不授予权限。调整系统提示内容或组装前，须取得用户对该次变更的[明确准许](../../AGENTS.md#自主推进与授权)。 不改写已封存的模型输入；若升级后的系统合同与仍待恢复派发的原来源不符，继续按原规则拒绝该恢复，不重新执行已派发的效果。

[环境快照](src/runtime/environment-context.ts)由宿主提供事实，[渲染器](src/working-environment.ts)将其转义后组装为用户角色的 `agent:environment` 来源。每次新决策按宿主本地日期和时区生成 `<environment_context>`，提供 `current_date`、`timezone`、`platform`、`project_root`。有对应事实时附 `shell`、`windows_user_locale`、`ripgrep_version`、`git_branch` 和 `permission_mode`。默认执行目录与登记项目不同时附 `cwd`。同仓独立检出附 `git_worktree_root`。省略字段不从旧快照继承。项目指令、计划和子任务观察继续独立捕获。原会话保留首个系统前缀，新快照不改写旧请求。

[会话前缀](src/runtime/session-prefix.ts)复用相同快照，变化后追加完整新快照。Shell 按启动顺序跟踪真实 Job，文件写入按当前会话与执行根代次核对发布回执。压缩仅为目录恢复保存原工具执行标识，下一次调用重新核对回执与 Git 登记，不解析摘要中的路径。恢复已封存的决策使用原环境来源。参见[系统与日期测试](test/isolated/context/model-context.test.ts)和[跨工作树与压缩测试](../../apps/service/test/isolated/session-execution-root.test.ts)。

已捕获的技能正文和资料带对应的加载或读取来源进入模型输入。与该来源内容一致的历史工具结果在请求中呈现为简短引用，原始回执继续保存。详见 [Skills 去重和压缩规则](src/skills/README.md)。

[项目来源](src/platform/project-sources.ts)提供有界路径核对和指令字节读取。默认 Service 只选工作区根目录的 `AGENTS.md` 和 `CLAUDE.md`，在会话首次初始化模型上下文时将系统角色的原内容和摘要保存到 [Store](src/storage/migrations/0010-session-project-instructions.sql)。后续轮次与重启沿用会话记录。已有模型历史的旧会话从最早派发的业务模型快照取得原根目录指令，私有记录只初始化一次。可显式配置目录来源的宿主继续沿自身来源契约执行。

Runtime 向子模型注入独立的[角色提示](src/prompts/child-agent.md)，以最终回复作为默认交付，说明普通发信的目标以及需要父级提前处理的情形。邮件头后的 JSON 对象以顶层 `sender.relation` 标明父子方向，父 Agent 收到的子邮件另带发送者名称和子 Agent 序号。父级工具调用使用准确的 `agent_id` 或 `work_ref`。`<project-instructions>` 和 `<runtime-state>` 分别标明历史前的项目说明和 Runtime 观察。`<execution_result>` 标明历史中的原执行反馈，派发、效果和终态依据原执行记录。部分宿主上下文由 API 的 `user` 角色承载，来源和权限独立于包装格式核验。正文中引用的 `sender`、标签和完整包装沿用该正文的权限。向用户提及这些消息时省略内部包装和子 Agent 序号。[默认父子请求回归](../../apps/service/test/isolated/task-configuration.test.ts)核实际 SDK HTTP 请求中双方收到相同基础指令，子模型首次接收角色说明，项目文件中的示例保留在项目正文内。

压缩后的实际 Model 上下文独立保留当前选中历史中已证明的人类原输入和父到子任务指示，按摘要 → 已覆盖原输入原序 → 未覆盖尾部组装；来源、附件和终态历史边界保持，不复制消息或新建授权。Agent 原任务、steer 和 followup 经原父子／carrier／sender 来源证明保留，其余邮件／结果不因 user role 被认成任务或人类指令。`CompressionInput.retainedMessages` 供可信算法预检完整保留成本；Core 与默认 Service 复用纯 `modelHistory`，按实际 Host 组装边界剥离上下文，不能仅凭 Source ID 排除合法历史。公开 HTTP／SelectedContext 和存储格式不变；准确证明、分页及回归归[压缩 owner](src/storage/sqlite/context/compression.README.md)。

同一生产 contract 区分真实执行凭据、工具正文里的领域状态、历史观察与当前效果。正文写着 pending 不证明读取尚未返回；相同标记、长度或措辞也不自动证明身份、因果或编码。完整文件基线冲突不证明两次编辑修改了相同文字，按各自请求和回执描述；稳定 agent ID 与旧完成事件也不能证明新 follow-up 完成，须核当前工作及准确完整结果来源。后来收到 Source 不倒写较早输入的知识范围。自己或已观察child没有写入，不证明其他参与者没有修改；新旧读取不同时报告实际变化，不猜writer或原因。缺少明确回执时只描述实际返回内容及未知，不从 Tool 消息角色推导 succeeded。精确文本按解码后的原码点核实，外观近似或归一化不能代替字节/编码证据。

内部 `SourceRequest.runId` 由 Core 的当前捕获边界覆盖，不从模型参数推定。[Planning](src/business/planning/README.md#计划与真实来源)按实际 Run 与原批准证明贡献动态 phase；来源位置和描述均不授执行权，权限与业务必要条件仍独立核验。该合同不改变 HTTP schema、Store 格式或旧数据基线。来源／组装／压缩回归见 [model-context](test/isolated/context/model-context.test.ts)与[生产 Prompt 原旅程](../../tests/tui-system/scenarios/prompt-contract-v2-production.test.ts)。

`resolveRunConfiguration` 在新 Run 激活前解析实际模型与工具选择，原子保存脱敏配置和准确 Tool 版本；旧 Run 继续使用自己的绑定。宿主可返回每 Run 的 `extensions/sources/dispose`，Core 复制并冻结 schema、资源声明及定义集合；模型目录、自有 namespace 和子操作使用同一绑定。后台 Job 保留该绑定 lease，最后一个真实任务结束后才释放资源，新 Run 的定义或来源不会替换旧任务。未知或重复选择在模型调用前局部拒绝，只有实际清理成功才释放失败准入资源；准备清理双失败通过 `ConfigurationPreparationCleanupError` 保原错误及资源并阻止关闭，具体五个接收点和可信producer合同归[生命周期owner](src/lifecycle.README.md)。权限请求明确区分 model/tool/job，模型权限不会因同名 Tool 被复用。普通 Tool 的 progress 合并为一个待写点，以 100ms 起测间隔写入，单点最多 32 KiB；终态前排空。观察写入失败记录在真实结果中，不把已知效果改写为未知或再次执行。

宿主可选 `readStepCapabilities` 在每个 Model 安全边界读取可信范围，固定额外 extensions、所选 tools、对应 `sources/permissions/conditions/toolBehaviors` 和最多 64 KiB 的非秘密 snapshot；全局注册由 Runtime 加入，调用者不能重复它们。同一范围的来源捕获与权限、必要条件、工具行为一并选择，不能以新目录配旧范围描述。Step 权限只作为原 Run 权限（包括宿主独立 wrapper）的附加交集，不能替换或跳过原上界；相同 policy 对象只调用一次。宿主 Run 策略必须依据请求的真实绑定描述当前文件与 Shell 范围，不能用冻结旧 cwd 误拦合法切换。工具派发顺序只取原 Run manifest，Step 的可选声明不会改变调度，也不会因外层 wrapper 未复制该字段而拒绝整个 Run。子能力刷新先应用原 binding 的 `modelHiddenToolIds`，再核父冻结定义完整身份，新权限仍与原父权限取交集。[默认子角色回归](../../apps/service/test/isolated/child-skill-capability-inheritance.test.ts)核实际 worker 启动与后续模型目录。实际 Model 保存准确 `toolBindings`、`toolBehaviorBindings` 与 `capabilitySnapshot`，不会重写初始 Run manifest。行为绑定保留显式空数组；审核与 owner execution-confirmation 均沿真实 Tool/Job 祖先核原成功 Model 的范围、调用和绑定，而不是今天的根或初始 Run digest。Artifact 输出在原 Model 成功结果中另封无正文的 `modelToolCalls`（调用 id/name 与 canonical input digest）；Store 核完整 descriptor、数量、唯一 id 与准确调用，不能让后建 Tool 自证原 Model 授权。动态根缺失或错配原行为证明拒绝，旧无动态根 Model 才可沿原 Run manifest。审批或资源等待期间目录或工具行为绑定变更使尚未派发的旧调用进入 `capability_refresh_required`，下一 Model 重新选择能力。已登记的 `web_fetch` 或 `web.search` 审批可以在宿主确认原目录缺失后继续。Core 核对原工具、调用和待决审批，最终派发继续校验原输入和权限读集；后续模型步骤使用当前能力。模型准入的有限刷新同时重建工具目录。已派发 Job 的 scope、来源和实现保持原绑定。定义版本和行为 digest 标识实现；宿主负责让整个 Run 的 disposer 保留所有在途 Step 的注册和回调资源，最后一个 Job lease 释放后再清理，不能在激活新 Step 时关闭旧资源。

可信 `executionRoot` 与 `snapshot.executionRoot` 必须相同，Core 复核实际 Session、逻辑 Workspace 和 Store 历史 epoch，并将它封入 Model/Tool 原 decision source；Tool 另封完整原 Model 的 `toolBatchSize`，普通子 Job 沿原父 source 继承。首次未激活的 epoch 0 允许可信 host 补全真实目录 identity，Store 其他字段仍必须匹配；已存历史 identity 不能改写。显式恢复时，Core 仅从已核验的原 Model 提供冻结 `originalSnapshot`，宿主据此选原范围，下一新 Model 再选择当前范围。恢复不能把今天的 active 根冒充旧 Model 的根，也不改变稳定 workspaceId。Query/历史读取不调用该回调，回调不能建立连接或执行工具。验证归 [step bindings](test/isolated/extensions/step-bindings.test.ts)、[child bindings](test/isolated/child/bindings.test.ts)与[冷恢复](test/isolated/recovery/run-resume-group-runtime.test.ts)。

Core 只依赖中立 `ArtifactContentStore` 端口；Tool/Action 以当前 execution 与稳定 key 发布，Query/prepare 只能读取原 subject/scope。终态声明的 Artifact refs 必须再次核实实际 Store、scope 和元数据；效果发生后伪造引用保留未知结果。真实内容下载由 Service/Client 的二进制协议负责，不通过 renderer 路径或 hash 自授权。

工作目录不可用时，可信宿主可以为根 Run 原检查点中等待审批的内置网页读取和独立搜索重建绑定。Core 核对完整模型输出、原 Tool 和未消费的原审批记录，只为匹配准确内置定义的网页审批恢复派发能力。同批次其他未派发的调用在原 call ID 下记录目录不可用和零派发。已派发未结的调用继续走完整恢复校验。恢复保留原 Run 清单和原网页审批修订。派发按当前权限判定核对原输入、审批请求以及模式、信任和逻辑根读集，并继续走原审批接纳和派发事务。已完成模型请求及工具结果沿用原记录。[隔离进程回归](../../apps/service/test/isolated/web-approval-recovery.test.ts)

冷恢复只在准确原网页调用上还原同来源授权的修订，要求当前许可提供同一范围、工具绑定及审核条件。后续请求使用当前权限判定重新核对授权，Store 仍核原审批、作用域和接受修订。Runtime 受理关闭时立即封住新的派发事务，等待目录和检查点核对的工作沿准确的暂停或取消原因退出。[关闭竞态回归](test/isolated/execution/parallel-tools.test.ts)

[恢复交接取消](src/runtime/recovery.ts)沿已核实的原检查点结算。如果新执行者接管后、进入循环前发现本轮已在取消，已派发且缺少结果的工具按原调用保存一次未知结果，未派发的调用仍由停止事务处理。子任务保留自己的取消和结算记录。[交接回归](test/isolated/recovery/run-resume-group-runtime.test.ts)

显式 `resumeRun` 接续仍活动的同 Store 根 Run，支持原 `run.start/input.follow_up` 的三个持久边界：原 Model 派发前、完整 Model 的工具序列、完成判定。只读 `verifyRunResume` 核原身份和安全状态，再通过独立 `RunResumeLease` 封存检查点；准确重建原配置并复核选择、取消与 generation 后，才转成普通 owner，进入同一个 `executeRun/defaultLoop`。HTTP 的 generation 由 Service 内部派生，Core 可信入口仍要求准确 CAS。原 planned Model 使用完整封存请求，原 planned Tool 保留执行身份与审批，已完成调用跳过；完整无工具 stop 回复进入完成门禁，纯文本 length 段保留原响应并继续原任务。原 Model 输入/输出及大正文都从原作用域完整核验，不用预览重建参数；length 段含调用或没有有效正文不能取得恢复资格。

累计已完成历史不以4096条拒绝接续。Store 在正常业务事务内维护增量审计证明；健康证明的首次冷读按索引核当前前沿和未认证变更，不扫描累计已认证历史。旧库一次性升级和失效证明仍完整审计回退。未变化的实际 SQLite 快照可跨准备阶段复用，任何写入使其失效。新 Model 在原来源封存版本化 continuation，用于恢复当前来源请求和原失败序列；失败序列不是次数型取消条件；大 checkpoint 沿原 sourceBody Artifact 完整核验。[模型来源封存](src/runtime/model-storage.ts)在来源超过 64 KiB 时将完整正文存入 Artifact，仍在模型请求记录中保留有序的 `sourceIds`，供 SQLite 核对自动审核所需的会话来源。旧记录仍完整分页重建，不把有限 View 当全集；实际成本和未知边界见[冷恢复协议](src/storage/sqlite/run-resume.README.md)。

有 Artifact 宿主时，continuation v3 以[来源请求增量链](src/source-request-journal.ts)引用每批首次出现的完整输入；后续 Model、摘要和重试只封存链头及准确失败 streak，不重复写入整个累计请求集。恢复完整核原 Artifact/hash、Store/Session/subject/Run、顺序和无环关系；v1/v2仍按原格式读取，无 Artifact 的小型 Core 保v2。热 Model 只共享 Core 已冻结请求，宿主每次捕获拿独立输入副本；压缩不丢弃早期新鲜性依据。[真实128轮回归](test/isolated/context/source-request-journal.test.ts)核增量保存量、全部原输入、宿主修改隔离及非法引用，原SIGKILL恢复回归继续核不重放。完整 `captureBatch` 现行合同仍要求保留一个准确输入集合；这里消除重复副本和累计重复封存，不承诺常量RSS。

扩展 `completionGovernance` 的继续提示按每个真实 owner 最近成功投递的 key 去重，同一事实不能反复触发付费续答。提示仍走原 Model 来源，Core 在既有 continuation 内封存各 owner 最近 key 及待投递来源摘要；Model 成功且完整输出后才消费，准备、未派发、失败和部分输出不冒充已投递。冷恢复核原 Run／Session、真实扩展、来源正文与摘要，并沿原输入／输出完整性检查恢复；压缩不重新开启同一诊断。新事实换 key，新 Run 独立处理；没有会话轮数配额或新批准状态。重复提示被略过后，原 required 条件仍独立判定，未批准计划不能变成已完成。[通用继续提示回归](test/isolated/execution/completion-guidance.test.ts)覆盖多 owner、新事实、压缩、派发前刷新和真实强杀恢复。

实际业务 Run 的成功 Tool 可由 owner 返回顶层 `control:{kind:'stop_work'}`，要求保存这次简短结果并停止原工作。SQL 在原 `finishExecution` 事务内先保存成功 Tool 和配对消息，再复用原取消事务 body；取消目标从真实 Execution 和 root Command 的 Store／Session／subject／rootWork／seq 核定，不接受结果自报目标。Runtime 随后观察既有取消事实，不再续答 Model。冷恢复不能看到仅有停止结果而缺取消的中间状态，仍沿原取消与清理路径结算。原已完成结果、未知效果和 detached 边保持；新消息不借用旧停止回执。Job、无 Run 的 Action 和 MCP 业务正文中的同名字段只是数据，不解释为该控制。Planning 在原人答 deny 后主动使用此能力，普通权限拒绝及 revise 不改变语义。[子 Agent 回归](test/isolated/child/stop-work.test.ts)核准确根工作、附着兄弟、独立任务、新输入与旧回执隔离。

Run 的初始化三态与原 selection 保持。明确 root 接续可在同一 OS 锁/generation 下原子接管所选 Run 的活动 child 树，沿原配置、权限交集、carrier 与截止时间继续；queued、激活前、已结束子结果、原审批和通用受控 Operation 共用普通监督与唯一 Loop。纯 Model 中断结束旧尝试并创建新请求；自动压缩在发布前中断时，接续原 Run 跳过摘要重试，沿用上个已发布点或原上下文。原请求已知超限且没有可用减量结果时以原超限结束。普通工具和外部 Job 的未知效果、半完成任意 initializer、无法重建的绑定继续拒绝；受限 continuation 合同不按工具名称放行。资源和证明边界归[协议 owner](src/storage/sqlite/run-resume.README.md)。

恢复会话的 `reconcileSession` 在取得原 root 系统排他锁并复核整个执行组后，保存主／子 Run 中断、未派发工作取消及已尝试调用的失败／未知状态。准确结果和身份保持，不调用模型、工具或后台任务。私有 checkpoint 保安全边界，供之后明确 `run.resume` 完整核验并接续；公共 View 不保 running。活 owner 不抢占，检查失败不伪造中断；[恢复 owner](src/storage/sqlite/run-resume.README.md#会话恢复时的状态核实)完整维护状态、CAS、失效和维护规则。

显式 `recoverSession(decision='interrupt')` 取得原 Session OS 锁并 fencing，原子中断遗留 Run、保留 partial 和原执行来源。可证明未派发的同 Store 计划取消；可能产生效果的工具/Job 保持 `outcome_unknown`，不会重做启动。该入口不返回普通执行 owner，未知仍限制该 Session；其他 Session 可继续。已有持久根报告的显式冷恢复由 `resumeJobReport` 和专门 `resolveRecoveryRunConfiguration` 负责，详细资格与生命周期见 [Task owner](src/extensions/task/README.md)。外部 adapter 的显式核实见下方“显式 Job 外部核实”；原适配器必须提供可靠查询能力。离线备份恢复由 maintenance owner 单独负责。

Job 输出与终态分开保存：单 chunk 32 KiB，内容的 JSON 编码与固定行开销共用 1 MiB 保留预算；每 stream 至多一个合并丢失区间。生产方主动丢弃只关闭该 stream 的保留尾部，其他 stream 仍可使用剩余总预算；任何丢失与总预算耗尽分别记录。独立 64 位高水位不依赖输出行是否保留。每页先确定最多 200 条正常行的上界，再合入与该页相交的至多三条 gap；裁剪区间返回准确 `throughSeq` 和无法精确归属时的 null 字节量。跨 stream 的 gap 可以重叠并包含别的 stream 正常行，消费方保留各条事实并以本页最大 `throughSeq` 推进。纯读取不写回截断结果，终态不受输出预算限制。

当前资源支持 Runtime/Session 单串行键与单类别槽位。显式 Workspace 后端用稳定 profile 协调区覆盖同 profile、同 Workspace 身份、同 key 的多个 Service；未注入后端时 Workspace 请求仍明确拒绝，不宣称不同 profile 对同一磁盘目录全局互斥。后端等待数与字节有界，取消移除候补；close 拒绝新申请、取消候补并等待活动许可正常释放，期间保留 profile 使用锁，不提前释放执行许可。持有资源的 Action 不能再嵌套获取子操作许可，明确返回不支持。Shell、child、Interaction、输入与结果选择已通过所列本机切片；完整权限/计划/Context、默认 MCP、备份维护、全量客户端与三平台发行资格继续按进度表推进。

MCP 连接 Job 的生命周期可能覆盖整个会话，不占普通 Shell 的短任务 process slot；连接身份、scope admission 和真实停止证明仍归[MCP owner](src/mcp/README.md)。Workspace permit 仅在实际解锁成功后归还；失败保原 permit 的准确重试权并使等待中的 close 明确失败，不能标记成功或无限等待。Profile 解锁也先确认再标 closed；关闭失败后封住新 acquire，准确剩余清理可以重试。[原生故障回归](test/isolated/resources/workspace-release-fault.test.ts)验证 workspace/profile 两级锁真实仍 busy、无候补越过及重试后的维护准入。

长期使用按历史累计与当前活动分别处理。Run 执行安全观察完整流式核历史及递归成员并增量计算原 revision，成功历史不再有4096条总量门槛；实际未确认的工具／Job 集合仍保有限安全诊断，不能以截断列表授予安全。Session/Run/Execution取消在原单事务中分页解析完整域，子树去重并核 root/Workspace，取消不再因256个历史子会话或4096项历史而被拒绝。child 创建不再按 root 的累计 Session 数拒绝，实际并发、父子资源顺序、权限、generation 和每 Run 30 分钟截止保持。[成功历史](test/isolated/storage/run-execution-safety-history.test.ts)、[完整取消](test/isolated/storage/cancellation-history.test.ts)和[真实子任务累计](test/isolated/child/history-runtime.test.ts)分别核这些边界，短时加速回归不代表已经运行数天或数周。

Runtime/Session 的 [串行资源 owner](src/execution/resources.ts)只保留仍有 holder 或 waiter 的原 Semaphore。最后许可归还或没有取得许可的取消结束后，核空闲和 Map 中的原对象身份再删除键；handoff 继续保留预留许可，迟到重复 release 不能删除同 key 的新 owner。serial→slot 获取和逆序释放保持，未确认 Job 仍保留其原 permit。

内置 Shell Job 不再使用逐会话或 Runtime 共用的并发槽，可信宿主显式设置的 `processConcurrency`（默认取可用逻辑处理器数的一半与内存限额的整 GiB 数中的较小值，向下取整且至少为 1）也不限制 Shell。该参数仍管理使用该资源的非 Shell 任务。默认内置浏览器不占此额度。跨轮次仍按持久 Job 的原会话和执行标识处理授权、取消与清理。[Shell 并行与资源隔离回归](test/isolated/tools/shell/process-capacity.test.ts)

[真实串行资源回归](test/isolated/resources/serial.test.ts)沿公共 Runtime／SQLite 完成普通 Tool 的完整结果、第二 Run 取消后的原 unknown 事实和冷只读原 View／metadata／cursor，另用同一原 owner 核排队取消、独立键、handoff、旧 release 与新 owner。空闲索引归还不代表原 RSS 或整个 Runtime 资源资格。

必要义务由[requirements owner](src/storage/sqlite/requirements/README.md)负责持久登记。普通 Tool 只能在自己的 namespace 和实际 Run 追加 refs；可信 initializer 在首个 Execution 前使用 `forExtension().records.create` 建立有界的不可变元数据，再由 Store 封存原来源。首个计划执行即关闭该创建窗口。派发与完成读取持久的当前 refs；后台 Job 保留创建时快照及原 permissions/conditions lease。原 Store seal、准确记录 revision 与 satisfied/waived 判定是必要条件，未封存或缺实现不能靠兼容路径放行。

`NecessaryConditions` 获得准确当前 boundary 和有限的 `forRequirement` 只读范围。关联 executable 记录的读取或缺失自动形成 CAS read-set，最终事务核对原 namespace、Session、revision 和 Store；业务判定文字不能代替这些事实。公开 Execution 证明包含原身份、attempt、定义、input digest、result revision 和实际决策来源的 id/digest，不包含 owner 或来源正文。已接纳的 question/plan_review 可返回准确原 receipt，并可从同 Session 的只读 Interaction 核实；信息决定不能充当 Tool approval。

`Extension.context.capture` 只接收本 namespace 的只读投影，来源 ID 必须属于该 Extension；Core 强制将其作为 `user` 数据加入实际模型输入。显式宿主项目指令仍保留自身放置位置。来源身份、格式和数量在 Model I/O 前检查，大正文通过准确 scope Artifact 完整交接，传输阈值不裁剪实际来源；变化使旧 Tool 决策失效，下一 Model 才取得新来源。Query 和普通历史读取不会调用贡献回调、模型或工具。

可选 `Extension.context.captureBatch` 接收该检查点同一 Session 的全部完整请求及一个只读 context；全部 Session scope 在贡献回调前核实，返回最多 128 个自有 namespace 来源，Core 强制 `user` 并核总唯一来源。未选择批量回调的扩展保持逐项捕获；Planning 的批量贡献只在当前检查点读取一次真实计划，不跨检查点缓存。[扩展回归](test/isolated/extensions/context-contributions.test.ts)核完整不同输入、下一检查点刷新、scope/namespace/数量和冲突拒绝，原单项贡献合同保持。

## 人类输入、工作选择与可靠结果

[Runtime](src/runtime.ts) 的 `submitCommand` 直接保存并派发原 `run.start/input.steer/input.follow_up`，不调用独立输入分类器、不生成 `human.input/decision` 或处理 Run。普通 Loop 理解当前用户要求并决定必要工具；没有额外的判定回复。`input.steer` 可在等待普通模型首字、思考和正文输出时中断该请求，在原 Run 消费新输入后重新请求。已有前台 Tool 时先等整批收尾（含排队和审批等待）。`input.follow_up` 等准确前驱结束；新轮次使用用户本次明确配置，旧 Run 不复活。原文、附件、公开 Command ID 和实际 Run 直接对应。运行中引导先直接回应新输入，再继续必要工具；自动压缩保留原输入来源，过期摘要不越过新引导发布。三类真实模型验证归[引导与压缩验收](../../tests/e2e/live/model/README.md#运行中引导与自动压缩)。[输入 owner](src/storage/sqlite/inputs/README.md)维护准入、配对与取消细节。

`modelMessages` 在新 Model 输入中为当前 Store／Session 其他已中断、取消或失败轮次的人类输入追加准确生命周期说明：原输入是完整历史，本身不是待办或本轮授权；不能从终态推定副作用未发生或允许重试。说明由真实 Message／Command／Run 及主体、Session、原 Store 关系证明，不按正文判断任务。当前 Run（包括显式 `run.resume`）的输入保持普通指令；本次明确输入仍可授权新的工作。原 Message／Source、SQL 顺序、附件、tool call 配对及已封存 Model intent 不改写，不新增公开消息或分类模型。Fork 已封存历史及外 origin Store 的恢复历史不读取来源 Run 后来的可变状态重新解释；完整输入检查和回归边界见[上下文 owner](src/storage/sqlite/context/README.md)。

尚未消费的输入由 `getPendingInputQueue/withdrawPendingInput/reorderPendingInputs` 经原 Store 管理，消费持久顺序而非重排前的 seq。`result.include` 保固定槽，撤回只移除准确 pending 输入，不停止 Run；编辑撤回成功后进入普通 draft，用户自行重交。[Store 队列 owner](src/storage/README.md#待消费输入的撤回与排序)维护 revision、防 ABA、原操作 ID 和竞争事务。

工作编号仍表示真实执行因果，不再根据普通消息生成 selected-work 控制或阻止同会话下一轮联系自己的子 Agent。稳定 child 的 follow-up/message/interrupt 核当前已派发父 Tool、namespace、Store/主体、直接父子关系、准确 carrier 与取消边界；不能由文本或 `workRelation` 获取权限。旧暂停、停止、替换以及真实取消、Rewind、unknown 的原安全事实继续核验。

`executeRun` 的消息检查点与 idle pump 共用 `applyJobReport`。原 carrier/result revision/Store、目标 Session/selection、结果 Source、consume 和 ack 同事务核验；`agent_completion` 可接入同一父会话的后续活动 Run，不要求技术 rootWork 相同。实际 Source 保原执行出处并以低信任内容呈现。已有普通用户输入先于 idle 报告新建轮次；活动父 Run 仍接纳结果，避免等待 child 时被队列阻塞。历史 Tool results 按原 call 顺序配对，不因通知到达而使合法批次失效。

提交后返回丢失只查回原已应用 Run/Source/resultAcceptance。默认 Service 在派发时封存自动汇总许可，符合资格的原报告可开启空闲父会话的后续 Run。Runtime 核原配置租约、派发许可和期限，续轮的工具权限独立校验。批次待接纳计数及等待状态来自同一接纳快照。缺少资格的结果仍可等待后继活动轮接收。邮件携带问题只在准确 result 已被该 Run 消费且原 carrier/mail 来源成立时关联。

旧 `human.input/decision`、呈现去重证明及已封存业务链仅供历史读取和准确回执兼容。旧 queued processing 在 pump 中拒绝为 `input_processing_removed`，旧活动 processing 的恢复在原 scope/恢复校验后、加载模型配置前拒绝；读取不调用模型。历史控制不自动重算，普通新输入不被旧 unresolved/selected-work 阻塞。取舍及旧决定的部分替代见[直接会话输入](../../.agents/notes/implemented/architecture/2026-10-22-direct-conversation-input.md)。

验证由[普通输入与队列](test/isolated/business/task/human-work-runtime.test.ts)、[热冷模型配置](test/isolated/business/task/collaboration-config-continuation.test.ts)、[通知](test/isolated/business/task/collaboration-notifications.test.ts)、[报告事务与丢响应](test/isolated/business/task/collaboration-report-transactions.test.ts)、[稳定协作工具](test/isolated/business/task/collaboration-surface.test.ts)、[旧处理记录真实 SIGKILL](test/isolated/recovery/human-input-processing-crash.test.ts)、[历史 SQL](test/isolated/storage/human-work-control.test.ts)与[父子问答](test/isolated/business/task/question-loop.test.ts)核对应断言；真实 Electron 的首次、同文重交及冷重开归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#真实输入消息的唯一展示)。这些受控模型证据不替代付费 Provider 或其他平台资格。

2026-10-22，macOS arm64／Bun 1.4.2，历史终态投影的[真实 SQLite／SIGKILL 回归](test/isolated/context/interrupted-history.test.ts)4 项／70 断言通过，含 applied steer、内部 user 结果对照、文件附件、原文同值的新输入、完整 ModelInput 冷读与显式 resume；[历史继续](test/isolated/recovery/history-followup-runtime.test.ts)及[原 Run 接续](test/isolated/recovery/run-resume-runtime.test.ts)另 55 项／820 断言通过。全 context 为 77 项通过／8 项失败；八个旧回执 `businessCommandId` 或 automatic Source 预期失败均在隔离 HEAD `77f6d108` 的原 runtime／原测试中同断言复现，不记为通过。对照仅重定向相对 imports 并复用未变依赖，不是完整独立 HEAD checkout。准确 SHA、红绿、原失败与完整日志保存在 `dist/acceptance/session-anomalies-live-20261022-03.json.workspace/evidence/backend-context`。同次真实模型窗口的效果、顺序与冷开零重放证据归[Desktop owner](../../apps/desktop/docs/input-and-startup.md#普通客户端与测试诊断)，不由确定性模型测试代证。

上述 context 八项旧预期已在当前直接输入契约下修正：本目录完整 85 项／2070 断言、普通输入与结果交付四文件 27 项／267 断言通过，未修改 Agent／Store 生产源码。准确分类、保留及新增的断言、原失败与本次日志见[context 测试 owner](test/isolated/context/README.md)。

用户引导与 Agent 通信在 Runtime 的 `receivePendingInputs` 串行检查点汇合。子 Agent 普通消息和最终结果复用同一邮箱，结果保留原 Source 与条件续跑；当前事务、旧报告兼容及验证入口见 [统一消息接收](src/storage/README.md#统一消息接收)。

父轮的原模型目录开放内置 `task.events` 时，可在 Host 显式等待原派发。正常部分成功由同一父 Run 继续观察，全部结算、发生需处理的异常结果或收到需处理的原输入时返回。状态只读快照仅在原 Model 绑定证明内置等待工具时传递其有限公开参数。 [Task owner](src/extensions/task/README.md#完成通知与观察)

[引导组合边界回归](test/isolated/execution/steering-boundaries.test.ts)核真实首个内容 delta 之后连续两次打断、旧片段的增量撤下与审计保留、排队与思考中断的区别、完成事务与迟到原目标、human steer 与子最终结果两种到达顺序、引导已应用后停止／结果竞争、等待问题时的引导与准确／迟到答复，以及 Runtime 对重排、撤回后的实际消费。后继请求核完整原文和原 Command 来源，已派发效果不改写，停止与冷读不复活，邮件不能取得引导或批准权限。压缩、SIGKILL、引用资料、附件及多层委派的组合入口归 [压缩 owner](src/storage/sqlite/context/compression.README.md)。

[完成边界回归](test/isolated/execution/completion-refresh.test.ts)核可信 `completion_decision` 的未派发 Tool 在 Store 原事务内随新引导退休，原 Run 重新读取输入并准备准确新参数；普通模型工具批次仍完整收尾。迟到允许只保存到已取消的旧卡；新卡、原 revision 与准确调用保持 pending，零额外 Model 和工具效果。只有新卡获得自己的准确批准，原 Run 才能完成；实际执行授权和 interaction binding 均须指向新卡，不能从旧答复借权。最终派发事务也核尚未消费的引导；若旧调用先派发，引导暂缓至原效果结算，actual unknown 仍以 `operation_unverifiable` 收束且不重放。完成治理的结果保留原低信任 user 信封，没有孤立 tool 回执；事务与直接 Store 防线归[输入 owner](src/storage/sqlite/inputs/README.md)。

同一回归另用真实串行资源锁核已批准完成调用在锁仍占用时接纳 steer、退出旧等待并重新请求审批，普通前台工具则保留原调用直至资源释放。已接纳的范围选项卡退休后只保原答案与接纳历史，其派生 grant 同事务撤销；参数相同的新调用也能正常重新授权，不能借旧卡取得批准。

短模型输出的首个非空正文 delta 立即保存 partial，包含先前已有 reasoning 且距上次保存不足100ms的情况；后续增量按[共享保存条件](src/model-checkpoint.ts)合并。已保存前缀每增加 1024 个 UTF-16 码元，间隔从 100 ms 起增加 100 ms，最长 1 秒。收到新增内容时检查间隔，新增达到 32768 个码元立即保存，`firstOutput` 继续表示原首频道。否则在首字后网络暂停时，客户端可能一直只读到 reasoning 并显示思考状态。[真实 Runtime／SQLite 首正文回归](test/isolated/execution/model-content-progress.test.ts)在首字已被消费、没有 finish 和后续事件的准确暂停点，核实际 Message、`readModelOutput`、后续节流和最终完整正文；纯正文对照不重复保存首段。

Runtime 公开 `listMessages/getView` 对已接收普通邮件只读验证原 Command、发送 Tool、接收 Run／selection 与 Artifact，沿 system 消息交付 `agentMessage` 来源和完整正文。物理占位及原模型低信任输入不改写；来源或正文损坏明确不可读。Native 在原接收轮次的处理过程中展示发送者与正文，不把内部占位当用户消息，也不新增分段或独立邮件气泡。实际证明和冷读回归由上述 Store owner 维护。

已落定 Tool unknown 与解释 Run 的完成分别判断：SQLite `finishRun` 只对准确 `run_id` 内已落定的 Tool unknown 允许解释 Run 正常完成，不改原结果、revision、引用或未知效果；同范围仍活动的执行及 Model／Job unknown 继续阻挡完成。nested Job 的实际监督、permit、binding 与冷恢复门禁仍归原 Job owner，不从回复 completed 推导资源已停止或原效果已解决。

## 同一 Step 的并行工具批次

Skill 回执与 Model 历史共享冻结上界，成功提交后进入下一份请求。同批独立内置 Skill 和由默认宿主证明的同根普通文件读取，按实际目标复核。其他 Tool 保留完整来源门及最终派发事务。[Skill 回执](src/context-skill-receipts.ts) · [冷接续和退役证明](src/storage/sqlite/run-resume.README.md)

工具批次以实际成功的 Model Execution 及其 Step 为归属。重连和减量准备各保存原尝试，成功后的工具、Skill 回执和冷恢复从同一结算行取得 Step。历史归属无法核实时沿原恢复拒绝边界处理。[成功后派发和冷重启回归](test/isolated/recovery/run-resume-runtime.test.ts)

默认产品权限通过可信配置 `toolDispatchOrder: model` 按声明顺序准入同批工具。前项等待人工决定时，后项继续排队。Worker 和进程内循环均在调用结算后释放同文件等待。Worker 退出时未派发的等待响应取消，已开始的宿主操作仍需结算。同批内置文件读取、写入和编辑按[目标路径排队](src/runtime/file-call-order.ts)，前项结算后再执行同路径后项。连续文件调用中，同路径后项就绪后再排队，其他路径可先执行。非文件调用仍按原顺序准入。人工拒绝只结算当前调用，后项继续各自的权限检查。该策略以原冻结 Run 配置为准并参与恢复核对。自定义 Permissions 可使用独立并行准入，仍遵循同一结算规则。

[唯一 Loop](src/loop.ts)在完整 Model 回复后并行推进该批工具。Runtime 在任何工具派发前按原声明顺序登记全部 source requests，各调用冻结自己的完整输入、来源和 bindings，再沿现有权限、freshness、串行键与槽位检查执行。各工具可以先后落库。Loop 等整批调用完成结算，再发出下一次 Model 请求，按原调用顺序交回全部配对回执。自动审核拒绝由原工具返回权限失败，后续调用各自核对权限。已保存的未知结果会停止本批后续派发，已启动调用继续结算，Run 可继续解释结果。后发的持久化或 authority 失败仍终止推进，并报告独立失败。同一 abort reason 按一次失败记录。

Message 和 Execution 保留实际保存顺序。modelMessages 排除未完成 Model 消息，只在同一 assistant 的结果位置按原 call ID 配对完整 Tool 结果。恢复保 planned A 与 settled B 的混合边界；B 不重放，A 保原身份与审批。提前封存的可信 continuation 可接回仍在监督的内部操作；普通有副作用 Tool、外部 Job 和 unknown 不能由此自动重试。

除上述同路径文件调用外，原模型声明顺序不建立工具之间的执行依赖。同一串行键保护共享业务登记/证据与派发，按实际取得许可的队列互斥，不承诺按模型声明顺序取得许可；确需因果先后时先等待登记落定，再发依赖调用。后来新增义务只加强未来边界，不能倒溯修改已合法派发的效果。最终派发仍重读当前持久 refs，并由 SQL 复核全部已登记义务。[原义务整文件](test/isolated/execution/requirements.test.ts)为这两个相同准入路径的依赖工具声明同一 Session key，保留原拒绝/waiver/准确来源断言。

业务来源同样以实际派发边界为准。[原来源整文件](test/isolated/extensions/context-contributions.test.ts)中两例要求先更新自有记录，再阻止旧模型决策的依赖效果；这些共享记录的工具明确声明同一 Session key，freshness 在取得资源后重新捕获并比较原完整来源。精确 Store 时序已证明无资源声明时效果派发和回调先于记录写入提交，不能倒溯把它定为漏读更新。原 scope/namespace、不同输入、完整来源、拒绝效果和冷读零回调断言保持。

[并行整例](test/isolated/execution/parallel-tools.test.ts)覆盖真实乱序完成、原审批拒绝与持有清理、后发 SQLite 终态保存失败；[真实强杀接续](test/isolated/recovery/parallel-resume-runtime.test.ts)核混合检查点的原 Run、原审批、完整结果和冷读取零重放。持久取舍见[并行工具决定](../../.agents/notes/implemented/architecture/2026-10-11-parallel-tool-batches-and-result-order.md)。这些局部能力不替代完整 Runtime 资源或平台资格。

SQLite Store 在投递 Worker 前等待原容量，普通请求最多 224 条/14 MiB，必要控制和终态最多 256 条/16 MiB，按完整 frame 计字节；单个超限请求仍明确拒绝。等待只登记 FIFO ticket及字节元数据，参数留在调用方，不另建正文队列；两类都可准入时，连续最多4次关键请求后给普通请求一次机会，各类保持FIFO。等待后重核本机 owner/recovery lease，关键控制预留和 Worker 的控制/正文/查询调度保持。ACK 释放容量，投递失败归还槽位，Worker 失败拒绝已投递与等待调用；已投递写入不自动重试。close 同步封住新调用，排空此前进入 Store 的调用后才关闭连接。[真实 Worker 背压验证](test/isolated/storage/backpressure.test.ts)与[原 Worker 硬门禁](test/isolated/storage/queue.test.ts)分别覆盖宿主准入和 Worker 容量边界。

Operation 等待共享持久变化水位，最多 64 个活动 wake registration，额外调用先 FIFO 等待容量；从原调用开始的绝对超时覆盖排队与活动期，取消保留准确原因，close 拒绝两类等待。每次 poll 只读当前登记快照的一页最多 200 条通知，新获槽位由下一页核实，通知不替代 Job 终态。[原 201 Tool/101 detached Job 整例](test/isolated/context/selection-runtime.test.ts)保全部结果、selection/rewind 与零重放断言，[容量等待验证](test/isolated/execution/change-waits.test.ts)核上限、进度和收尾。生产者等待仍占其调用内存，这些边界不授整个 Runtime 内存或资源观测资格。

## 验证

可信宿主的有限 Runtime 生命周期入口见[lifecycle owner](src/lifecycle.README.md)：同步实际 busy 检查与 `if_idle` 封门、原实例取消/drain、同一关闭完成 Promise，以及 Service 在最终资源关闭前的排空回调。纯观察不制造 busy；未确认 Job 或清理失败保留真实 handle/permit 与 Store/profile 资源，不宣称成功退出。该入口不实现 daemon 发现或第二个任务管理器。

[真实两进程闭环](../../tests/isolated/unified-agent/persistence.test.ts)将外部计数工具编译到临时独立目录，执行后关闭进程，新进程只读查同一结果且计数不增。固定模型与无害计数器不调用付费 Provider。存储测试位于[test](test)，架构检查通过 `bun run check:unified-agent-boundary`。

[独立未见 label-station](../../tests/isolated/unified-agent/evolution-unseen-sample.test.ts)以公开 `extensions`、Runtime、SQLite/Store 入口注册普通 Tool/Action/Query，自有 resource 和 namespace CAS 回执，不修改 Loop/Session/schema/router。源码外真实通用 UI 点击、HTTP、受控 Tool 两次效果、读回与再次操作1项67断言通过，Action/Tool 拒绝均零效果、Model/Run为零；12个列明核心/公开基线 hash 保持原值。独立包声明依赖，测试使用已安装 npm 模块而非新 npm 安装；本机有限 E01/E02/E03/E14 的 Evolution Record、原 ID 和未验证范围归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-04mcp-冷原申请备份-v8-与未见扩展样本)，不把它作为全部演进或发行资格。

[自动拒绝分流决定](../../.agents/notes/implemented/bug-fix/2026-10-25-automatic-rejection-preserves-authorized-work.md)保留自动拒绝只作用于准确未派发目标及原因交回的取舍；其中人工 deny 结束原工作与五次同参失败硬退出部分由[2026-10-29 决定](../../.agents/notes/implemented/architecture/2026-10-29-tool-results-preserve-agent-loop.md)部分替代。人工 deny 仍停止同批未开始兄弟，但不是 `cancelRun/cancelCommand`。`agentContractSource` 要求只读分析不制造项目占位或报告，拒绝不授权更换工具／路径重试同一效果；该指引不授派发权限，也不保证模型永不误调用。

[授权审查回归](test/isolated/execution/authorization-check.test.ts)使用真实 SQLite 与固定模型核实单次批准、无效输出/失败人工回退、策略及来源变化零效果、精准取消、资源内禁止等待、单子 Agent 槽位内审查和冷 planned 事实只读；冷读取证明不自动派发，不代替真实进程强杀恢复资格。

真实强杀探针和显式中断测试位于[test/isolated/recovery](test/isolated/recovery)，来源与重新准备位于[test/isolated/context](test/isolated/context)。跨平台、实际安装制品、外部 adapter 核实窗口与完整客户端资格分开记录；局部测试通过不代表整个重构已完成。

[完整包制品回归](../../tests/isolated/unified-agent/built-package.test.ts)按实际manifest同次构建当前28个公开入口及其运行资产，准确核全部key→built路径；新增 `sqlite-engine` 提供宿主固定引擎选择，`windows-path-security`提供惰性Windows私有路径leaf，不由本机import推导Windows syscall资格。源码树外实际运行Worker/SQL、Shell、文件、Skills、MCP guardian、默认web_fetch解析Worker与完整Artifact及Service/Client认证读取；外部npm复用已安装模块，不代表独立安装或三平台发行。本轮1项73断言通过，含完整MCP／Workflow计算Worker的实际built定位、SHA及缺失资产拒绝、公开异步Workflow编译器与原同步结果一致、输出schema、原skill-workflow.jsonc字节/摘要和准确无Desktop manifest v5的备份恢复。自建stdio生命周期先核default恰有一个同id再显式替换，其他default extensions保留；重复定义拒绝不放宽。原child20s/test30s期限、全部源外消费者与guardian无源码fallback保持。旧21入口/54断言只属于当时窗口，相关红日志保留。

此前加入 maintenance 的18入口1/48与 profile-access 的19入口1/49只证明当时范围，包含v2原配置字节/摘要、原媒体/Store出处和新Store核对，零额外业务执行。源文件变化按Worker严格关闭SQLite缓存语句修复；恢复后 Artifact 读取曾混用当前 Store 与原来源，现分别校验当前 Store 准入、完整原执行链与原引用。当前源码外包继续通过实际 HTTP/Client 在新 Store 读取原 Artifact 全文，保留原 Store/hash/字节，冷读取零 Model。

持久 mode/trust 权限决定使用有限 `controlReads`，不能只在宿主 authorize 时读取。真实 original subject、root Session、Workspace 和当前 Store 由 Execution/Command 派生，最终 markDispatching 同事务核对 session mode、user default 和 workspace trust 的准确 revision；审批和自动 review 返回必须保留这些 proof。批准后撤销或更新会在 adapter 前拒绝，不能由 human approval 擦除撤销资格。`getSession` 提供有限只读 Session 查询，权限范围读取不需拉取完整历史。事务入口与 journal 说明见[宿主控制 owner](src/storage/sqlite/host-mutations-README.md)。

公共入口在 manifest 的同一次 Bun build 中使用 `--splitting` 共享领域类定义。SQLite leaf 从 Worker 回执重建的 `AgentError` 必须与根入口、storage 入口相同，否则 Service 的实际类判定会把 `command_conflict` 错投影为通用 503。完整包测试从源码树外核构造器身份、真实 Worker 错误和 HTTP 409，并继续实际执行 Worker、Shell/MCP guardian、Web parser 与备份，验证共享 chunk 后资产定位仍正确。此构建修复不以错误对象自报 code 放宽识别，也不代替正式发行资格。

## 显式 Job 外部核实

`reconcileJob({expectedStoreId,commandId,subjectId,sessionId,executionId,expectedResultRevision})` 以根 Session 为公开范围，取得独立、固定原 Job 的恢复 lease 后查询原适配器。`JobDefinition.recovery` 声明非秘密恢复配置与版本，Core 在实际派发前封存 adapter/extension/schema/resources/配置；缺原关联、缺 manifest 或原实现不能复现时局部不可核实，不调用 start。静态注册定义可精确比对，动态定义只能由专门 `resolveRecoveryJobConfiguration` 恢复；该工厂不替代普通 Run resolver，也不创建模型。

可信 `authorizeJobReconcile` 默认缺省拒绝，在恢复工厂前及实际查询前核当前权利；它批准的是新核实命令，不复用旧 Interaction、grant 或旧 Job 的派发批准。适配器只获得原关联与只读原执行身份/input，不获得 operations 或执行能力。结果分别说明实际业务事实及原外部任务监督是否结束；查询失败、仍运行或未知不能当作未执行。

核实追加独立 `job.reconcile` Command，原 Execution 的 status/result/resultRevision 和已有 Context 引用不改写。只有准确原 revision 的已知结果与 ended 监督证明共同成立，才解除这个 Job 对普通 owner 的阻挡；其他 unknown、Fork/Rewind 的独立门禁保持。旧 pending delivery 标为 suppressed/explicit_reconciliation，防止下一轮自动消费旧未知结果；已消费历史保留，不启动旧 after_turn。重复原命令只读回执，查询中或崩溃遗留 accepted 不自动再次查询，也不进入普通 Run 调度。精确取消新核实命令会中止它自己的查询等待；原 Job 的取消历史不因此改变。

Store 的锁与事务见[存储 owner](src/storage/README.md)。[Runtime 实测](test/isolated/recovery/job-reconcile-runtime.test.ts)与[真实强杀子进程](test/isolated/recovery/job-reconcile-crash-child.ts)分别验证冷 ledger 查询、权限/版本/关闭反例和实际崩溃；不代表 Shell/MCP 已具备冷核实或任意 Run 恢复完成。

## 宿主观察资产与文件恢复原语

[维护 owner](src/maintenance/README.md)保留 strict manifest v5 的完整 ordinary caller 文件与准确 Desktop DB3；实际包含独立 `ui/file-recovery-intents.json@1` 或 Desktop DB4 时使用 closed v6。DB4 只在原四表上增加准确 `file_recovery_intents(intent_id,state)`，所有旧格式的字段、SQL 和物理白名单保持原契约。ordinary caller 的原 PK/scope/subject/phase/draft、完整 body/request SHA 和文件恢复两 leg 的准确 Core SHA/全局 Command 唯一分别验证；内部坏结构或非法 UTF8 不能由重算外层 proof 掩盖。恢复生成新 Store 保完整原请求、point、Plan/draft、scope 与各自 phase，不取得热 permit、不自动 POST。本机当前新资产 4/67、完整六文件维护 51/677 分别通过，包含真实 Node DB4 冷读零 HTTP 与既有实际 SIGKILL 窗口；详细证据见 owner。`profileComplete:false`、跨介质非瞬时原子、凭据/vault 排除与完整平台/安装资格的边界保留。

准确 Desktop DB5 的整份一致人类答案资产使用 closed v7。实际存在独立 MCP 选择 journal 时使用 closed v8，继承原资产并新增准确 `mcpSelectionIntents`；Agent 自有 codec 独立核完整原请求、Store/subject/read-set、两 SHA、phase 与128/16MiB，不依赖 CLI/UI/Client。恢复保原完整字节与身份，冷 reader foreign Store 零 HTTP，不授予 POST/readproof。新资产4项99断言、当前完整维护8文件59项850断言通过，包含 DB5/v8 和旧版本邻接；真实 Port 的同 Profile 冷 receipt 查回由 CLI owner 另验，Node 纯 codec reader 不替代它。完整契约见[原 MCP 资产 owner](src/maintenance/README.md#mcp-选择意图的独立离线资产)。

[会话日志](src/storage/sqlite/session-logs.README.md)由现有 change_event 的私有有限 envelope 记录当时 metadata，原公开 payload/SSE 不变。`@kite-ai/agent/storage` 提供有限 `readSessionLogs`，精确原主体和 Store/Session，固定 Decimal64 上界；observer AbortSignal 不进入 Worker，也不取消业务。实际原 Model 导航只验证现有 immutable binding，不读取全文或授予权限；Core 最后 subject 三文件 14/231 与原邻接/恢复媒体证据分开记录，HTTP/SDK/UI 各由其 owner 提供消费资格。

[Files](src/tools/files/README.md)公开可信完整`readBytes/restore/remove`，保原Workspace、finite maxBytes与发布后unknown。独立[checkpoint leaf](src/business/file-checkpoints/README.md)捕获原preimage/Model消费边界，跨Fork保存完整业务snapshot并通过通用private readonly来源核未选后像；restore v2保存实际新inode与逐文件effect ledger，旧v1只读不回填。Core不识别Files ID，仅提供通用group/context/records/projection最终SQL约束和actual Run派生的[原selection观察](src/storage/sqlite/context/README.md)。默认跨Fork、A→B和同Session selector变化、Web有限只读均有实际资格；CLI/TUI/Native三个恢复范围与组合unknown caller继续实施，不能用底层手动组合替代产品交付。

## 终端只读展示来源

[执行器](src/execution/index.ts)按同一自适应节奏同时保存 small reasoning 和 content；失败保留实际前缀，未完整 Tool 参数仍不派发。optional reasoning 使用原 JSON message bytes，不改 DDL／format／备份合同，完整 reader 仍核原 scope／hash。Runtime 仅对实际压缩 Session 临时保存 preparing／summarizing／validating，公开 View 按原 active Run／Store投影，finally 清除；冷状态不造阶段。[真实 reasoning](test/isolated/model-output/live-reasoning.test.ts)及[压缩进度](test/isolated/context/compression-progress.test.ts)覆盖这两项来源。

上下文的累计实际用量、最近请求实际输入与下一请求预算分别核对。普通回合结算时计算并保存可核实的估算，当前窗口未变时从该记录读取。实时重建复用封存输入的工具正文，核对原执行、不可变终态和消息来源。主／子 Loop 与 step 工具共用同一路径。Core 基线、完整累计 SQL、只读预测 API 与压缩交接归[上下文统计与预算](src/context-estimate.README.md)。

正式运行使用[字符特征](src/context-calibration/measure.ts)和[校准器](src/context-calibration/estimate.ts)，在模型结果提交时保存数值参数。[回归](test/isolated/context/calibration-persistence.test.ts)核对重开与连接隔离。[离线拟合](scripts/context-calibration/prior.ts)和[回放参数库](scripts/context-calibration/store.ts)仅用于离线验证，不打开生产数据库。

活动Run的有限可信控制Action与只读work资格候选见[生命周期](src/lifecycle.README.md#活动run的有限控制响应候选)。它保留原owner和正常鉴权，禁止新工作，普通Action仍串行；不是新的Browser业务内核或通用并发入口。异步人工请求的耐久记录/响应Job/result.include来源和失效政策归[Browser owner](src/tools/browser/README.md#异步人工交接候选未发布)。

## 办公制作与交付

内置[办公技能与资源](src/tools/documents/README.md)提供 OfficeCLI 的 Word、Excel、PPT 技能以及现有 PDF 技能。任务通过既有 Shell 使用当前环境的 `officecli` 或 PDF helper，沿原模型工具定义。[Shell 输出收集](src/business/output-collection.README.md)在生产者确实结束后独立归档不可变文件，保留原 Run 和文件身份。列举、预览、保存与继续修改沿现有文件接口。

输入继续使用原合法input import；[宿主工作副本](src/tools/input-working-files.ts)在命令提交前复制到工作区，Store登记映射并在原输入绑定事务标记bound。模型只看到该工作路径；同command/import重入复用原记录，不覆盖已绑定副本，历史Blob始终只读。此端口由宿主注入，Runtime不导入native文件实现。[安全回归](test/isolated/tools/input-working-files.test.ts)验证路径/链接、Unicode名称、partial/hash失败与绑定后保留编辑。

分支继续执行时，Runtime 通过当前选择内的消息副本逐层核对来源，沿原绑定读取附件元数据。源会话删除后，已有分支仍可使用尚保留的所选来源。新读取经分支自己的权限和实际文件核验；原会话的工作副本准备记录及审批均由原会话持有。[分支继续与恢复回归](../../apps/service/test/isolated/file-checkpoint-fork.test.ts)

Shell Job 授权与启动共用由 Core 从命令记录绑定的 rootWorkCommandId。它仅用于关联当前任务的受管地址，不从模型参数恢复。参见[权限实现](src/permissions/README.md)。
