# 上下文统计与预算

本页负责 Core 的统计口径、基线验证与只读预测。产品承诺见[模型与配置](../../../docs/handbook/features/models-and-configuration.md)，TUI 操作见[上下文指南](../../../docs/handbook/clients/tui/guides/context-and-compaction.md)。

## 三种数值

- 累计实际用量：`Store.getSessionTokenUsage` 汇总准确当前 Store、Session 的原 Model 终态记录，包括摘要、失败、取消和未知结果中已收到的统计。输入已包含缓存，不能再次相加；每个原 Execution 只计一次。SQL 只读 usage 叶子，不受当前 View 的最近 200 项限制，不纳入继承／其他 Session 的消费。只求和合法已报告值，缺失以 `missingInputCount/missingOutputCount` 表达；全缺失或安全整数求和溢出时数量不可用，零仍有效。缓存完整且输入完整时才提供累计缓存分子。
- 最近请求实际输入：原 Execution 的 `usage.inputTokens`；本地数量不回填此字段，也不从输出、推理或累计数反推。失败和取消保留已收统计。原请求的完整本地估算单独保留。
- 下一请求上下文估算：`projectModelContext` 使用同一路由的已测量原输入，加上当前请求中新出现的消息、调用和工具结果的通用估算。原输入、工具声明和顺序必须能核实；来源尾块前的新增消息也可识别。归档图像按列表顺序比对类型和正文。删除、改写、重排、工具变化或模型不一致时，全量本地重估。输出／推理的报告数不直接相加，因为隐藏推理或未采用的输出不一定成为后续输入。

主会话、角色子会话和自定义提供商共用[分块字符特征](context-calibration/measure.ts)。[校准器](context-calibration/estimate.ts)按 Store、路由、冻结连接和上游模型隔离。无实测基线且缺少校准时，使用[通用初始参数](context-calibration/prior.ts)估计完整输入，单独处理不透明推理内容的长度。使用实测基线时只修正增量，可信历史输出仍只按原口径计入。估算包含消息 framing，不能作为账单、精确窗口证明或派发许可。

[校准状态](storage/sqlite/context-calibration.ts)随成功业务模型结算更新。24 项字符特征加 3 项规模特征用于递归最小二乘校正。仅接受已归一化的实际输入，跳过小于 512 tokens 的估算部分、比例异常、新增图片、缺少身份和不匹配的最终派发。成功业务回执的输入缺失或不可信时，只标记该连接暂时缺少统计，保留历史权重。没有有效实测基线时暂停使用这些权重和历史输出计数。重新取得可信输入后解除标记，回退期间的盲估不参与训练。没有可用统计时不凭累计或缓存字段填补。旧会话不回写。初始参数按根会话等权拟合，历史样本已用于选择算法，不能作为新模型精度保证。

每次估算在本次请求内缓存分块的计数与全部字符特征。重复出现的块每次都累加，不在请求间保留明文。

自动压缩单独使用安全余量。常规余量只作用于未实测部分，按特征不确定度和有效校准次数计算。冷启动全量估计额外参考基础字符计数，普通文本参考值增加 8%，不透明续接不放大传输字节；额外余量最多为展示值的 12%。窗口硬检查、历史占用、压缩快照和账单不加这项余量。明确超窗仍沿既有一次恢复路径处理。

## 基线与只读观察

Runtime 在普通 Loop 安全边界由最近已完成的 assistant 原 Execution 读取完整原输入，核 Store、Session、模型及原结果；按 Model Execution 结算时的配置核对冻结模型和可用的绑定摘要，包括同一 Run 内曾切换模型的情况。Core 向可信 `CompressionInput` 传 `modelId/tools/tokenBaseline/tokenProjection`。自动压缩和派发前检查共享[决策请求投影](runtime/decision-input.ts)，工具声明沿相同的会话目录、排序与 Schema 序列化。子任务容量或临近截止时间的通知进入决策估算，不额外加入摘要正文。默认 Service 在判定、准备与验证时复用同一预测。一次压缩的固定内容、尾部选择、摘要请求、替换前后验证与摘要最终派发使用同一冻结校准状态。完整替换对比不借用已删除输入的基线，展开预检按当前工具表和已核实的续接输出计算。派发前重新检查时效与最终输入，输入变化时重新计数。窗口缺省为 256K（262144 token），模型明确声明优先；默认阈值为总窗口 80%，配置 `compression.thresholdTokens` 时采用该准确 token 数覆盖比例。默认值由 Service 在实际选中模型的 Run 配置中冻结，Core 统计叶子仍不猜 Provider 容量。压缩后旧历史不再匹配时重新估算，新请求返回统计后形成新基线。摘要快照记录 `tokenAccounting/tokenProjection` 和 `automaticPolicy`，仅保存计数、阈值和出处，不复制基线正文。

`AgentRuntime.readContextEstimate` 是有资源生命周期的只读观察。实时投影按原 Model 输入权限展开完整所选历史，保留固定 selection/upper，复核压缩点和选择。只读观察与执行共用 Shell 完成结果的归并及有界预览，按已保存的读取位置核对，不推进命令游标。实时预测沿用已核实的压缩摘要身份重建会话前缀。新窗口确认后放弃旧窗口输入基线。保留的工具批次指向较早请求时，只有该请求包含当前压缩点的来源 ID 才能复用实测值。终态投影已经携带实测基线时，不重复返回 `lastActualInput`。来源布局沿最近已保存请求，随后配置、工具、来源或尚未提交输入仍可能使实际请求不同。工具呈现校验约束实际进入历史的工具结果。未使用工具的注册定义在 Run 结束后释放，普通回复仍可估算。Core 复用原模型请求中已经封存的工具正文，并核对既有 Store／Session／Run、调用、消息来源及不可变终态结果。估算不捕获新项目指令、不解析当前配置、不初始化 Provider、不写 Store，也不重新执行工具或调用现在的格式器。主／子 Agent 及 Run／step 工具共用该通用路径，新增工具无需登记。相同事实在运行中、结束后和重启后保持同一统计口径。缺少原请求或来源冲突时估算不可用。实时投影按 Runtime 缓存最多 4096 个以文本摘要为键的分块词元计数，总量回退与分项统计可共用。 [封存输入与事实一致性](../../../.agents/notes/implemented/bug-fix/2026-11-09-context-estimate-sealed-input-consistency.md)

轨迹中的压缩对比另由可信算法在原冻结输入／真实摘要验证时提供并在发布事务封存，详见[压缩 owner](storage/sqlite/context/compression.README.md)。`triggerBasis:'reported_baseline'` 是原基线与新增估算之和；`accounting.basis:'local-context-estimate-v1'` 的前后值使用相同本地算法，after 包括替换后完整固定来源／工具／保留输入及摘要。它们均不与压缩 Model 的 usage 混用，也不调用当前 `readContextEstimate` 回补历史缺值。会话 View／State 在同一读事务内核对当前选区的本地压缩点与发布后新增内容。发布值仍代表当前窗口时，返回有限的模型、容量及压缩后 token 数，供客户端与压缩历史同步显示。

公开查询为 `GET /v1/sessions/{id}/context/estimate?storeId=...&executionId=...`。主体来自宿主，闭合 query 不接受文件路径或回调。响应保留原请求、模型、selection、upper 和 cursor，分别提供测量／新增／总预测及累计覆盖情况；继承轮次另带可选 `origin`，消费者不得把该只读值写回分支的 `turn_context_estimate`。`includeBreakdown=true` 读取同一投影按封存工具来源、来源标识和消息角色归类的本地分项。有实测基线时按本地权重和累计取整边界分配预测总量，分项包含 MCP 工具、系统工具、系统提示词、技能、项目指令文件和会话消息。原 `other` 字段保留用于 API 兼容，新估算返回 `0`。返回数值及有界的已记录名称。显式要求绑定摘要时，也可返回该次执行所核实的模型配置身份。Client 核目标与计数关系。UI 动态预测随观察更新，不同模型的下一次选择不能继承原比例。

从旧历史重建统计时，消息投影已经核对准确原 Tool、终态、作用域及正文的封存结果。后续呈现校验复用这份证明，对原输入里没有相应独立封存结果的项目仍查原回执。 [工具结果冷读回归](../test/isolated/context/result-presentation-estimate.test.ts)

旧工具在 owner 丢失后的对账记录有时只保存结果代码，历史消息保存的是相应解释文本。重建估算时，Core 比对原执行的终态、与写入共用的解释文本及同 Store、主体、根会话的已应用对账回执，并核实该回执记录了原执行。核对成功后可采用原模型已封存的工具正文和来源。[对账历史回归](../test/isolated/recovery/run-resume-store.test.ts)

## 回合结算

[延迟估算读取](runtime/artifacts.ts)先查询待结算记录，有记录时等待原计算，再统一读取已保存值。提交事务同时保存结果和删除待结算记录，读取跨过提交时仍能取得已发布的结果。[回归](../../../apps/service/test/isolated/context-token-estimate.test.ts)在两次查询之间完成真实 SQLite 提交。

结算重建可合并旧 Run 中与捕获值一致的计划副本，并保留最后一条已核实的子任务容量通知。核对持久历史与来源后才使用原封存顺序。普通 Responses 的同一回复可含多段摘要和加密推理，核实原输出回执后按可见内容和原输出中的较大值计一次。历史回复的输出校准使用实际执行的 modelBindingDigest 和完整冻结模型。相同执行预设可对应不同的设置页默认值。contextTokenModelBindingDigest 继续用于设置页绑定与整份输入基线校验。旧记录双方都缺少执行摘要时保留原核验规则。未知元数据与未核实输出保守估算。只读估算缓存失效后沿原选择重算，不改写历史请求或压缩回执。

普通 Run 的完成、失败或取消结算沿最后一个已派发且有可核实终态的业务 Model 生成统计。摘要、图像观察和独立内部 Model 不充当该回合的锚点。预先计算的投影随终态事务封存，事务再次核对原身份、选区及计算期间有无相关历史变更。缺少所需证据或同时发生了相关变更时，原回合照常结算。同步和延迟保存均复核非负安全整数、基线加增量、分项合计与原 Execution 的实测输入。缺少实测时只允许本地估算，实时观察的最后一次用量不能保存为该回合预测。同步核验失败时跳过估算，不改变 Run 结果。延迟核验失败时保留待结算记录，可重新计算。读取历史和分支继承时再次核对，旧版独立分项无需与总量相等。回合估算是展示数据，实际模型用量仍由原 Execution 保有。 [SQLite 记录与迁移](storage/README.md) [设计取舍](../../../.agents/notes/implemented/bug-fix/2026-12-08-save-turn-context-estimates.md)

默认查询先核当前 Store、会话主体与原 Execution。当前窗口还对应同一选区和历史时，返回保存的分项和总量及最新观察游标。后续有新增 Model 用量时，当前查询另取完整累计值。新消息、压缩、重置、显式纳入和回退会使保存值退出当前预测，实时投影仍可沿原证据重建。旧回合默认使用实时投影。指定 `atTurnEnd=true` 时，仅返回该原 Execution 所属回合保存的游标、选区及结算统计。后续操作不改写这份历史统计，缺少时返回 `context_estimate_unavailable`。

所有入口的 Fork 分支对**完整继承轮次**的已保存结算直接返回只读值。`TurnContextEstimate.origin` 标出实际来源 Store／Session／Run／Execution 和切点。默认查询只有在切点最终回复缺少保存值时，才沿初始选区、原 Model Execution 和封存轮次上界做只读投影。`atTurnEnd=true` 只读保存值。投影采用原请求的来源、容量与实测基线，历史范围取分支切点。分支 rewind、selection 变化或所需来源证据不可用时，继承统计返回 `context_estimate_unavailable`。`highWaterSeq`、selection 和 `cumulativeUsage` 仍是分支本地值。投影结束再次核对分支证据。原模型输入的直接读取仍按原 Session 准入。

后台结果接续可以在界面归入原对话回合，同时拥有独立 Run。接续回复使用自己结算时保存的统计，原回复仍可查询其先前的统计。 [冷恢复接续回归](../test/isolated/business/task/collaboration-cold-report.test.ts)

技能分项计入封存来源中的目录、正文和参考资料，以及选定历史中实际携带技能正文或参考资料的工具结果。`readContextEstimate` 复用历史重建时读取的执行记录，核对原 `builtin.skills` 绑定、成功派发、消息关联和正文一致性。结果保存后即可归类，正文移入封存来源后按实际呈现位置计入。重复读取回执、正文移入来源后的简短通知和失败结果仍按会话消息计入。该归类共用同一份重建请求与 token 计数，总量仍沿原预测口径。

工具声明以原封存注册的扩展归属分类。未重命名的历史请求按定义 ID 和版本核实。完整的公开声明按封存顺序对应。公开声明省略隐藏定义时，只有相同封存版本的候选都属于 MCP 才计入 MCP 工具。其余声明计入系统工具。MCP 展开项使用封存请求中的可调用名称。捕获来源中的计划、运行状态，以及原业务请求末尾封存的内核子 Agent 并发状态，计入系统提示词。并发状态用于核对原实测基线，读取时沿用封存值。项目指令和技能保留各自的来源归类。分项合计等于同一请求的总预测，含消息与声明的固定开销。分项始终是估算，不能反推服务商的逐类用量。桌面将项目指令与系统提示词的估算合并展示。当前选择的模型配置和归档 Run 的模型配置可核实为同一个时，顶部占用采用已报告输入基线。图片按本地尺寸近似计数。

## 验证

[通用工具结果冷读](../test/isolated/context/result-presentation-estimate.test.ts)覆盖任意Run／step工具无注册器冷读、当前格式器变化不重解释原正文、原结果正文／终态／来源冲突拒绝，以及metadata字段不变和冷读前后计数相等；[子Loop](../../../apps/service/test/isolated/child-configuration.test.ts)核每步使用子会话实际工具与预算，完成后只读估算不增加Provider调用。

[纯投影与累计反例](../test/context/context-projection.test.ts)核插入、来源／历史／工具／模型失效、零、缺失和溢出；[真实 Core、SQLite、HTTP 与冷只读](../../../apps/service/test/isolated/context-token-estimate.test.ts)核实测改变压缩决策、零防止旧全量估算误触发、未知模型、缺失统计、三种数值及 205 次真实本地模型调用超过有限 View 后的完整累计。付费 Provider 与其他平台资格不由这些夹具推导。

同一回归覆盖多回合各自的统计、失败和停止时已收到的用量、重连后采用同回合最后的请求、运行中缺少结算值、主体隔离、回退使当前值更新及旧值保持。冷读和会话改名后的夹具拒绝任何原模型输入读取，以验证复用路径确实跳过重建。

[技能统计回归](../../../apps/service/test/isolated/skill-compression-window.test.ts)逐步核对读取保存、正文转入来源、参考资料保留在工具结果、重复和失败读取，以及关闭后使用原数据重算。[桌面摘要交接回归](../../../apps/desktop/test/isolated/native-context-usage-dom.test.tsx)核对等待、迟到和恢复期间同一「技能」行的数值更新。

### 受管图片窗口的只读边界

所选 `view_images` 历史在统计时只核原 Artifact metadata，不重新读取 PNG，不派发观察 Model，也不写投递回执。只读预测沿准确已封存请求的真实图片投影；后续历史出现尚无对应封存投影的图片时返回 `context_estimate_unavailable`，不把未知图像当成零输入。已记录的请求及其累计统计仍按原 Execution 读取，不把分片请求的用量相加后称为单次上下文。

手动和自动压缩将选定历史投影为文字和已核验的来源信息。同一路由仍可使用已确认的低信任观察资料。缺少当前路由回执时，摘要可使用已核验的归档定位，交付保持未确认。Service 已核对同一摘要目标与真实内建工具时，过去全部序位成功的证明可提供历史状态。摘要不携带原像素、旧路由或旧路由的私有观察笔记，也不写视觉回执。手动压缩的直接附件和其他工具图片只读取必要的历史资料，原图留在历史。自动压缩将当前轮尚待确认的图片与完整工具批次保留在覆盖区之后，普通模型调用沿原图片交付机制处理。摘要准备、派发和发布沿用来源和选区复核。

归档目录标记随发布保留，后续显式视觉问题可沿当前权限列目录并复看原序位。展开压缩前历史仍需经原 validator 检查。不能证明展开窗口所需的交付条件时保留已发布的上下文。子任务结果归集只需原消息及工具证据。

[图片上下文回归](../test/isolated/artifacts/image-context-projection.test.ts)使用真实 Runtime、SQLite 和 Artifact 层核对统计、手动压缩和重置，确认摘要没有视觉派发或回执。[图片兼容回归](../test/isolated/artifacts/cross-transport-text-compression.test.ts)覆盖未确认的序位、不同传输、直接附件、自动压缩保留待用批次，以及冷重开和二次摘要后的原件复看。

[新 Store 恢复回归](../test/isolated/artifacts/restored-image-window.test.ts)执行备份和恢复。可核验的旧图片以原来源参与摘要，旧回执保持原 Store 出处。当前任务可显式复看，沿原授权重新交付。原工具绑定无法核验时仍返回 `image_source_unverified`。恢复后的 Inspector 沿原快照读取历史。
