# 上下文统计与预算

本页负责 Core 的统计口径、基线验证与只读预测。产品承诺见[模型与配置](../../../docs/handbook/features/models-and-configuration.md)，TUI 操作见[上下文指南](../../../docs/handbook/clients/tui/guides/context-and-compaction.md)。

## 三种数值

- 累计实际用量：`Store.getSessionTokenUsage` 汇总准确当前 Store、Session 的原 Model 终态记录，包括摘要、失败、取消和未知结果中已收到的统计。输入已包含缓存，不能再次相加；每个原 Execution 只计一次。SQL 只读 usage 叶子，不受当前 View 的最近 200 项限制，不纳入继承／其他 Session 的消费。只求和合法已报告值，缺失以 `missingInputCount/missingOutputCount` 表达；全缺失或安全整数求和溢出时数量不可用，零仍有效。缓存完整且输入完整时才提供累计缓存分子。
- 最近请求实际输入：原 Execution 的 `usage.inputTokens`；本地数量不回填此字段，也不从输出、推理或累计数反推。失败和取消保留已收统计。原请求的完整本地估算单独保留。
- 下一请求上下文估算：`projectModelContext` 使用同一路由的已测量原输入，加上当前请求中新出现的消息、调用和工具结果的通用估算。原输入、工具声明和顺序必须能核实；来源尾块前的新增消息也可识别。归档图像按列表顺序比对类型和正文。删除、改写、重排、工具变化或模型不一致时，全量本地重估。输出／推理的报告数不直接相加，因为隐藏推理或未采用的输出不一定成为后续输入。

所有提供商共享这些接口。模型名不选择分词器；未知、自定义与 opaque 模型保留原有分块 cl100k 回退。估算包含消息 framing，不能作为账单、精确窗口证明或派发许可。

## 基线与只读观察

Runtime 在普通 Loop 安全边界由最近已完成的 assistant 原 Execution 读取完整原输入，核 Store、Session、模型及原结果；按 Model Execution 结算时的配置核对冻结模型和可用的绑定摘要，包括同一 Run 内曾切换模型的情况。Core 向可信 `CompressionInput` 传 `modelId/tools/tokenBaseline`，默认 Service 直接使用此时实际工具声明。窗口缺省为 256K（262144 token），模型明确声明优先；默认阈值为总窗口 75%，配置 `compression.thresholdTokens` 时采用该准确 token 数覆盖比例。默认值由 Service 在实际选中模型的 Run 配置中冻结，Core 统计叶子仍不猜 Provider 容量。压缩后旧历史不再匹配时重新估算，新请求返回统计后形成新基线。摘要快照记录 `tokenAccounting/tokenProjection` 和 `automaticPolicy`，仅保存计数、阈值和出处，不复制基线正文。

`AgentRuntime.readContextEstimate` 是有资源生命周期的只读观察。实时投影按原 Model 输入权限展开完整所选历史，保留固定 selection/upper，复核压缩点和选择。来源布局沿最近已保存请求，随后配置、工具、来源或尚未提交输入仍可能使实际请求不同。工具呈现校验约束实际进入历史的工具结果。未使用工具的注册定义在 Run 结束后释放，普通回复仍可估算。Core 复用原模型请求中已经封存的工具正文，并核对既有 Store／Session／Run、调用、消息来源及不可变终态结果。估算不捕获新项目指令、不解析当前配置、不初始化 Provider、不写 Store，也不重新执行工具或调用现在的格式器。主／子 Agent 及 Run／step 工具共用该通用路径，新增工具无需登记。相同事实在运行中、结束后和重启后保持同一统计口径。缺少原请求或来源冲突时估算不可用。实时投影按 Runtime 缓存最多 4096 个以文本摘要为键的分块词元计数，总量回退与分项统计可共用。 [封存输入与事实一致性](../../../.agents/notes/implemented/bug-fix/2026-11-09-context-estimate-sealed-input-consistency.md)

轨迹中的压缩对比另由可信算法在原冻结输入／真实摘要验证时提供并在发布事务封存，详见[压缩 owner](storage/sqlite/context/compression.README.md)。`triggerBasis:'reported_baseline'` 是原基线与新增估算之和；`accounting.basis:'local-context-estimate-v1'` 的前后值使用相同本地算法，after 包括替换后完整固定来源／工具／保留输入及摘要。它们均不与压缩 Model 的 usage 混用，也不调用当前 `readContextEstimate` 回补历史缺值。会话 View／State 在同一读事务内核对当前选区的本地压缩点与发布后新增内容。发布值仍代表当前窗口时，返回有限的模型、容量及压缩后 token 数，供客户端与压缩历史同步显示。

公开查询为 `GET /v1/sessions/{id}/context/estimate?storeId=...&executionId=...`。主体来自宿主，闭合 query 不接受文件路径或回调。响应保留原请求、模型、selection、upper 和 cursor，分别提供测量／新增／总预测及累计覆盖情况；继承轮次另带可选 `origin`，消费者不得把该只读值写回分支的 `turn_context_estimate`。`includeBreakdown=true` 读取同一投影按封存工具来源、来源标识和消息角色归类的本地分项。该分项与 Provider 报告基线独立，包含 MCP 工具、系统工具、系统提示词、技能、项目指令文件和会话消息。原 `other` 字段保留用于 API 兼容，新估算返回 `0`。返回数值及有界的已记录名称。显式要求绑定摘要时，也可返回该次执行所核实的模型配置身份。Client 核目标与计数关系。UI 动态预测随观察更新，不同模型的下一次选择不能继承原比例。

从旧历史重建统计时，消息投影已经核对准确原 Tool、终态、作用域及正文的封存结果。后续呈现校验复用这份证明，对原输入里没有相应独立封存结果的项目仍查原回执。 [工具结果冷读回归](../test/isolated/context/result-presentation-estimate.test.ts)

## 回合结算

普通 Run 从 Loop 已组装的业务 Model 请求建立一次投影，沿用相同消息的计数。模型和工具批次结算后重新核对选区、压缩点和原游标，只读取统计上界之后新增的消息及结果来源。已测量的原输入仍可核实时，新增内容计入本地估算。摘要、图像观察和独立内部 Model 保留各自统计。正常完成、失败或取消从已有投影封存最后一个已派发业务 Model 的统计。终态事务核对身份、选区与历史变化，并补入同一事务新增的未派发工具回执。无法核实的投影保持不可用，原 Run 照常结算。实际用量沿原 Execution 保存。 [Loop 计数](turn-context-accounting.ts) · [SQLite 记录](storage/README.md) · [设计取舍](../../../.agents/notes/implemented/architecture/2026-12-10-incremental-turn-context.md)

默认查询先核当前 Store、会话主体与原 Execution。当前窗口仍匹配时，返回 Loop 的当前投影或保存的节点统计、最新游标及累计用量。Rewind 可复用相同消息与结果范围的已保存节点。自动压缩沿用本轮已经读入的文本和可核实的普通工具结果计数，手动压缩后的新任务可复用先前同选区保存的展开计数。压缩后将展开视图的本地分项与实际压缩视图分别保存，后续轮次从已核实的节点增加后缀。回退取消原压缩时使用展开值，已压缩的 `atTurnEnd=true` 仍读取原值。旧回合与缺少等价呈现证据的结果，包括某些自定义工具格式或图片，沿原证据只读重建。缺少可核证据时返回 `context_estimate_unavailable`。

统计只增加完整消息与已纳入结果。普通命令、取消回执和待接纳的后继输入只推进序号。统计读取期间发生的新消息最多补读一次后缀，已计入内容失效时撤下当前投影。停止事务补写的工具回执与模型读取使用同一拒绝及失败呈现，以保存实际进入上下文的统计。已发现缺少展开证据的前缀会记录这一事实，后续轮次沿同一前缀跳过重复探查。

进程在最后一个 Model 响应落盘后崩溃时，冷恢复可直接续用该响应。若原轮次仍以这个 Model 结算且进程内统计已丢失，恢复从封存请求和当前历史补建一次，再由原终态事务核实并保存。旧压缩记录缺少可复用的展开统计时，业务请求沿已压缩窗口派发。展开统计的全历史重建留给需要它的只读查询。

所有入口的 Fork 分支对**完整继承轮次**的已保存结算直接返回只读值。`TurnContextEstimate.origin` 标出实际来源 Store／Session／Run／Execution 和切点。分支回退到同一份已封存的统计节点时，复用该节点，回退排除的轮次不提供当前统计。默认查询在切点最终回复缺少保存值时，沿初始选区、原 Model Execution 和封存轮次上界做只读投影。`atTurnEnd=true` 读取保存值。投影采用原请求的来源、容量与实测基线，历史范围取分支切点。证据不可用时返回 `context_estimate_unavailable`。`highWaterSeq`、selection 和 `cumulativeUsage` 是分支本地值。投影结束再次核对分支证据。原模型输入的直接读取仍按原 Session 准入。

后台结果接续可以在界面归入原对话回合，同时拥有独立 Run。接续回复使用自己结算时保存的统计，原回复仍可查询其先前的统计。 [冷恢复接续回归](../test/isolated/business/task/collaboration-cold-report.test.ts)

技能分项计入封存来源中的目录、正文和参考资料，以及选定历史中实际携带技能正文或参考资料的工具结果。`readContextEstimate` 复用历史重建时读取的执行记录，核对原 `builtin.skills` 绑定、成功派发、消息关联和正文一致性。结果保存后即可归类，正文移入封存来源后按实际呈现位置计入。重复读取回执、正文移入来源后的简短通知和失败结果仍按会话消息计入。该归类共用同一份重建请求与 token 计数，总量仍沿原预测口径。

工具声明以原封存注册的扩展归属分类。未重命名的历史请求按定义 ID 和版本核实。完整的公开声明按封存顺序对应。公开声明省略隐藏定义时，只有相同封存版本的候选都属于 MCP 才计入 MCP 工具。其余声明计入系统工具。MCP 展开项使用封存请求中的可调用名称。捕获来源中的计划、运行状态，以及原业务请求末尾封存的内核子 Agent 并发状态，计入系统提示词。并发状态用于核对原实测基线，读取时沿用封存值。项目指令和技能保留各自的来源归类。API 分项合计等于同一请求的本地文本估算，包含消息与声明的固定开销。桌面将项目指令与系统提示词的估算合并展示。当前选择的模型配置和归档 Run 的模型配置可核实为同一个时，顶部占用采用已报告输入基线。图片内容没有通用视觉 token 估值。

## 验证

[通用工具结果冷读](../test/isolated/context/result-presentation-estimate.test.ts)覆盖任意Run／step工具无注册器冷读、当前格式器变化不重解释原正文、原结果正文／终态／来源冲突拒绝，以及metadata字段不变和冷读前后计数相等；[子Loop](../../../apps/service/test/isolated/child-configuration.test.ts)核每步使用子会话实际工具与预算，完成后只读估算不增加Provider调用。

[纯投影与累计反例](../test/context/context-projection.test.ts)核插入、来源／历史／工具／模型失效、零、缺失和溢出；[真实 Core、SQLite、HTTP 与冷只读](../../../apps/service/test/isolated/context-token-estimate.test.ts)核实测改变压缩决策、零防止旧全量估算误触发、未知模型、缺失统计、三种数值及 205 次真实本地模型调用超过有限 View 后的完整累计。付费 Provider 与其他平台资格不由这些夹具推导。

同一回归覆盖多回合各自的统计、失败和停止时已收到的用量、重连后采用同回合最后的请求、运行中缺少结算值、主体隔离、回退使当前值更新及旧值保持。冷读和会话改名后的夹具拒绝任何原模型输入读取，以验证复用路径确实跳过重建。

[4,000 条消息的定向回归](../../../apps/service/test/isolated/context-token-estimate.test.ts)通过真实桌面取消请求、主进程统计读取、HTTP 和 SQLite 核对模型响应、工具结果、正常回合终态、停止回合终态以及 Fork 与 Rewind 节点的计数。断言这些统计路径不重新读取全历史或原模型封存输入，并将保存分项和总量与独立重算对照。Windows 上以受控模型独立运行三次，从桌面开始准备取消到模型收到信号为 68–95 ms，到原轮次写入终态为 142–188 ms，终态后桌面读取统计为 12–18 ms。三次均读到 24,000 tokens，与独立重算的总量和分项一致。

同一文件验证纯文本与未经转换的普通工具结果跨压缩后的展开统计，包括从已保存节点继续增量、原会话与分支回退和独立重算。后缀读取竞态用例在读取回复后提交另一条选中消息，验证两段连续范围内各计一次。停止时没有派发的工具、前后两种审批顺序以及原批次的真实 SDK 回执分别由[执行回归](../test/isolated/execution/stopped-tools.test.ts)与 [Responses 回归](../../../apps/service/test/isolated/responses-loop.test.ts)核实。

[进程崩溃恢复回归](../test/isolated/recovery/run-resume-runtime.test.ts)验证响应已落盘时恢复原 Run，按原 Model ID 读取结算统计。 [长历史与旧压缩回归](../../../apps/service/test/isolated/context-token-estimate.test.ts)覆盖桌面读取实际停止的轮次、读操作计数和旧压缩记录的首次派发顺序。

[技能统计回归](../../../apps/service/test/isolated/skill-compression-window.test.ts)逐步核对读取保存、正文转入来源、参考资料保留在工具结果、重复和失败读取，以及关闭后使用原数据重算。[桌面摘要交接回归](../../../apps/desktop/test/isolated/native-context-usage-dom.test.tsx)核对等待、迟到和恢复期间同一「技能」行的数值更新。

### 受管图片窗口的只读边界

所选 `view_images`／`reinspect_images` 历史在统计时只核原 Artifact metadata，不重新读取 PNG，不派发观察 Model，也不写投递回执。只读预测沿准确已封存请求的真实图片投影；后续历史出现尚无对应封存投影的图片时返回 `context_estimate_unavailable`，不把未知图像当成零输入。已记录的请求及其累计统计仍按原 Execution 读取，不把分片请求的用量相加后称为单次上下文。

手动和自动压缩将选定历史投影为文字和已核验的来源信息。同一路由仍可使用已确认的低信任观察资料。缺少当前路由回执时，摘要可使用已核验的归档定位，交付保持未确认。Service 已核对同一摘要目标与真实内建工具时，过去全部序位成功的证明可提供历史状态。摘要不携带原像素、旧路由或旧路由的私有观察笔记，也不写视觉回执。手动压缩的直接附件和其他工具图片只读取必要的历史资料，原图留在历史。自动压缩将当前轮尚待确认的图片与完整工具批次保留在覆盖区之后，普通模型调用沿原图片交付机制处理。摘要准备、派发和发布沿用来源和选区复核。

归档目录标记随发布保留，后续显式视觉问题可沿当前权限列目录并复看原序位。展开压缩前历史仍需经原 validator 检查。不能证明展开窗口所需的交付条件时保留已发布的上下文。子任务结果归集只需原消息及工具证据。

[图片上下文回归](../test/isolated/artifacts/image-context-projection.test.ts)使用真实 Runtime、SQLite 和 Artifact 层核对统计、手动压缩和重置，确认摘要没有视觉派发或回执。[图片兼容回归](../test/isolated/artifacts/cross-transport-text-compression.test.ts)覆盖未确认的序位、不同传输、直接附件、自动压缩保留待用批次，以及冷重开和二次摘要后的原件复看。

[新 Store 恢复回归](../test/isolated/artifacts/restored-image-window.test.ts)执行备份和恢复。可核验的旧图片以原来源参与摘要，旧回执保持原 Store 出处。当前任务可显式复看，沿原授权重新交付。原工具绑定无法核验时仍返回 `image_source_unverified`。恢复后的 Inspector 沿原快照读取历史。
