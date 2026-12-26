# Context 压缩 owner

预计输入加安全余量达到自动摘要的有效水位时，启用会话前缀的默认宿主先尝试[精简旧工具正文](../../../runtime/tool-history-optimization.ts)。仅使用本会话已配对、派发成功、由原绑定核实的内置文件读取与 Shell 回执。最近三个工具批次、图片和其他工具不参与改写。按完整行复用仍在输入中的准确文件范围，原读取头和差异行保留。成功终态、无剩余页、退出码为零的结构化日志可折叠连续重复行。跨 Shell 作业引用还要求从起点一次读完、未截断且未超限。只比较至少 512 个 UTF-16 代码单元的完整输出，保留各自的命令、状态和游标，不按命令名猜测等价性。重开会话和生成摘要时复核引用目标仍有完整正文。[Shell 作业回归](../../../../test/isolated/tools/shell/unified-entry.test.ts)覆盖搜索和目录输出。按同一校准状态重估整个候选，不沿用改写前的实测基线。收益不足或仍到水位时不提交候选。后继沿已发送前缀复用；硬预算摘录使引用失效时，先恢复选中原文再应用预算。[范围与预算测试](../../../../test/isolated/context/tool-history-optimization.test.ts)和[设计取舍](../../../../../../.agents/notes/implemented/architecture/2026-12-24-tool-history-optimization.md)说明边界。

按同一校准状态估算原请求与候选的完整输入，引用和重复次数标记也计入候选。用两侧估算的差值衡量净节省，并用带实测基线的原输入投影减去候选估算作为上限。缓存命中 token 同样占据窗口，不用命中量削减收益。候选未达最低净节省或余量不足时进入原摘要判断。见[不同缓存命中量下的相同决策](../../../../../../apps/service/test/isolated/long-running-compression.test.ts)。

实际采用候选时另存 toolHistoryProjectedInputTokens，表示未改写的输入投影。优化后的成功回执给出实际 inputTokens，供核对候选估算误差。未改写请求没有同时派发，因而节省量仍是估计。沿用原有模型输入校准，不重复训练，不引入额外模型调用。

优化随业务模型请求在 decision source 中封存本地估算。轻量会话状态从同一 Run 已派发成功的 Model 和完整 assistant 消息投影出同序、独立身份的系统展示行。原消息、压缩点、选择范围、工具效果和费用记录均不改写。候选生成、失败和取消不产生完成行。

[会话前缀](../../../runtime/session-prefix.ts)按上次实际请求的执行身份对齐本次选中的原始工具回执。重置成功后，若上次请求的摘要身份（含 Fork 投影）已消失且当前选择已恢复原始历史，按恢复后的消息顺序重新构建历史段，保留原系统段。摘要窗口不变时仍核对消息身份和顺序。对已变化的展示重新计算同行区间和连续日志计数，只有生成结果和已发送内容完全相同才复用。引用关系以来源执行、目标执行和起止行保存在本次组装的结构化映射中。重新打开后从封存请求和原始回执重建，普通工具正文中的同形标记不能固定目标或证明优化。硬预算破坏引用时先恢复所选原文再重新应用预算。

[摘要组装](../../../runtime/compression.ts)仍按原始消息选择覆盖边界、保留近期组和归档图片。只有来源和所有目标都完整留在摘要输入中，才能使用已经核实的折叠结果。容量仍不足时从原始历史生成首尾摘录，再对未被截短的回执重新检查依赖。不会把近期组移进摘要、生成新的优化事件或修改摘要指令。见[真实请求回归](../../../../../../apps/service/test/isolated/long-running-compression.test.ts)和[区间与恢复回归](../../../../test/isolated/context/tool-history-optimization.test.ts)。

[自动摘要的执行记录](../../../runtime/run-tool-progress.ts)只从同一 Store、会话、当前 Run 的已配对内置回执生成。按路径、内容散列和实际行范围保留最近 64 个读取范围。观察到内容变化或成功修改后，旧范围失效。最多保留 12 个修改路径、6 个已核对原作业的 Shell 会话观察结果，内部快照不超过 32 KiB。达到压缩边界后按消息序位选择覆盖部分，近期尾部由原始消息提供。新快照只为保留的事实标记消息序位，不记录读取次数、完整调用序列或正文。已观察到的 Shell 终态不能被后续轮询改写成较新的验证。命令和文件修改分别保留观察序位，由模型结合变更范围判断是否需要复验。`changedAfter` 仅用于逐字还原旧压缩点。保留和展示 Shell 观察时都优先保留最近一条未决记录及最近一次失败或取消。未结束和结果未知的观察不能证明执行成功。

可用空间充足时，自动摘要请求和恢复后的摘要附带同一份执行记录。明细最多 2 KiB，先列至多 4 项 Shell 观察（优先保留最近失败或取消，以及最近的运行中或结果未知记录），再列文件变更和最近 8 个读取范围，放不下的整行省略。派发前预留摘要额度，原输入可用时还要低于自动水位，并保证缩减。预算不足时只尝试保留 Shell 观察，再不足就省略附加记录。旧压缩点按原顺序还原。普通业务请求不再为了注入统计而改写回执。已批准计划、用户纠正和未知执行效果仍走各自的核验路径，不从读取次数推断任务进度。

[旧分段展示](../../../runtime/receipt-check.ts)和[旧历史正文恢复](../../../runtime/covered-reads.ts)仅服务于已封存的旧压缩点，按当时的顺序、范围、原执行身份和完整性规则重建原有输入。文件检查点、规划进度和长度续接均核对完整摘要。下一次封存只继承轻量事实，不沿用旧正文引用或读取统计。见[新旧快照回归](../../../../test/isolated/context/run-tool-progress.test.ts)及[取舍](../../../../../../.agents/notes/implemented/simplification/2026-12-24-lightweight-context-evidence.md)。

[Core slot](../../../context.ts) 由宿主或一个选中的 Extension 提供 `ContextCompressor`；同时出现多个候选会明确失败。算法只返回纯请求描述与有限非秘密 snapshot，不调用 Provider。没有 `shouldCompress` 时自动触发关闭；它和 `validateExpanded` 都必须明确返回 true。可选 `validateSummary` 在实际完整回复后验证摘要，存在时也必须明确返回 true；未提供时仅证明结构完整，不能据此宣称模型窗口资格。可信宿主提供模型输入预算与可选近期额度。Core 以实际待派发消息预检摘要和后续请求。超限恢复或已知摘要输入放不下时，可在摘要请求中使用已覆盖历史的大段文本摘录；原记录、当前精确输入、工具调用参数和回执关联、focus 和算法说明完整保留。仅当实际待派发历史已经超出有效窗口时，巨大的工具正文或近期工具组可生成明确标记为不完整的临时首尾摘录，保留原执行 sourceId、toolCallId、长度及可用的已有内容引用；不会改写原工具回执或伪造读取权限。缺失中段无法从摘录恢复时不重做原效果。摘要缩短但仍超过可用输入容量时不能发布为已采用压缩点；最终模型派发前另对冻结并转换后的实际请求作本地估计检查，不满足容量时不发送。

`Runtime.compressContext` 受理原 Store、主体、root Session、selection 和 commandId。若携带模型与思考档位，两字段参与原命令摘要，作为新压缩轮次的配置输入。它创建普通有来源的 Run，在原 `defaultLoop`/`UnifiedExecution` 内调用实际记录的 Model，可执行工具目录为空。官方 OpenAI Responses 的普通自动摘要在同一模型已验证的前次工具目录与当前投影完全一致、包含定义仍符合输入预算时，可在传输层附上禁用的定义。原请求的工具绑定仍为空，封存的 toolSurface 保留实际声明，decision source 记录 toolChoice 为 none。拒绝工具调用，不开启原生搜索。手动摘要、超限恢复及未确认支持的适配器沿用空目录。完整请求、结果 Artifact 和独立 usage 沿已有 Model ledger 保存。自动触发在原 Run 的下一 Model 安全边界调用同一实现；不创建第二 Loop 或收费调度器。可信 Context 贡献先捕获，压缩后以低信任 `user` 摘要供原 Loop 使用，必要完成策略仍在普通候选完成边界生效。内部 checkpoint 说明仅用于生成本次摘要，不写成业务 Message 或变更原 Command；静态 contract 明确后继按原任务与原授权继续，摘要不能把维护期的“只作摘要／不调用工具”变成业务限制。压缩改变模型窗口，不重置执行历史；带来源的 checkpoint 承接过去步骤，不是新的回执、当前状态证明或权限。原 Tool 交换退出窗口不表示动作未发生，也不允许重放已完成、尤其原任务限定一次的操作；证据仍未知时保留未知，必要核验超出原限制时说明缺口。默认算法的具体维护提示与实际 SDK 回归归 [Service owner](../../../../../../apps/service/README.md)。

手动压缩受理与创建 Run 前核对原执行组的恢复边界。只有当前 Store、同一根会话内、原轮次已结束且原配置绑定内置 Shell 的 `shell.read@1` 可保留待核实结果并继续压缩。原 Tool、Run 和结果记录仍保留，客户可按原身份核对。其他未知执行返回具体原因。已有会话恢复前沿、活跃工作及受保护操作仍沿各自核验。该派发资格仅用于明确申请的手动压缩。 [执行组 owner](../../README.md#正常-owner-空闲交接) · [真实 Native／HTTP 回归](../../../../../../apps/desktop/test/isolated/native-compression-historical-shell.test.ts)

手动压缩失败保存对应 Run 原因。公开会话历史、轻量 View 和增量读取沿已受理的原 Command 与终态 Run 恢复状态。存在准确的摘要 Model 消息时，读取原压缩消息和已保存原因。摘要消息缺失时，在原 Command 序位投影一条只读状态行，冷重开仍可读取。状态行只用于展示，已发布压缩点按原事务决定，后续可显式申请重试。 [冷历史回归](../../../../../../apps/desktop/test/isolated/native-compression-history.test.tsx)

[具名 SQL](../compression-operations.ts) 在原 `context_snapshot` 保存 pending 描述、已发布压缩点和 reset marker。压缩记录引用原 Store/Session、准确 Model Execution/Run、selection、摘要覆盖上界 `coveredThroughSeq`、输入冻结上界 `inputHighWaterSeq` 和前一个压缩点。覆盖区只通过前一个压缩点及同一 selection 的已覆盖前缀递进。旧记录缺少输入冻结上界时使用原覆盖上界。原消息、配对 Tool 结果及原 Artifact 都保留。仅真实 assistant 消息且其 source 指向压缩 Model Execution 时属于压缩历史；合法 User 的 sourceId/commandId 与 Model UUID 相同不能据字符串碰撞排除。pending/失败/取消压缩结果不能混入 selected 请求。没有新增所选消息或来源时拒绝再次收费，focus 不能绕过这个检查。未知 Part kind/version 保留历史，但压缩不能解释它。

最终提交重新核对 owner/generation、原命令取消、group stop/delete、准确 selection、实际成功 Model/完整无 Tool 调用输出、原压缩点和实际 Message/result_ref 读集。共享 Session 序号也用于 Command 受理，准确排队且尚未应用的 follow-up 不改变原压缩输入，不能仅因其分配序号拒绝发布。输入冻结上界之后除准确同 Session/Run、assistant、原 Model 来源的完整摘要外，任何新增 Message 或已纳入 result_ref 仍导致冲突；pending input 不冒充已纳入来源。手动摘要发布与 Run completion（包括必要义务/read-set 最终复核）同事务；任一触发器失败完整回滚。自动成功压缩后的普通工作仍可独立失败，不能把后一业务失败改写为压缩未发生。压缩不增加 `contextSelectionId`。

默认覆盖点留出同一当前 Run 尚待模型使用的最新 Tool 调用及配对结果，以及在最后一次业务回复后纳入的真实结果。已覆盖输入按经过核实的当前 Run 或显式前驱关系保留。同 Store、同会话已中断、取消或失败的原输入经独立来源校验后，仍以带终态和原归属的历史进入模型。子 Agent 的原输入真实性校验独立于是否保留在当前窗口。已完成的独立任务可从原历史查询。可选近期尾部按完整交互组计费，必要正文、后继来源和摘要预留接近容量时，可将普通近期历史与可选已覆盖 Skill 资源的共享额度降到零。选中的额度随原压缩点持久化，摘要校验、后续请求与冷恢复使用同一额度。旧压缩点缺少该字段时使用模型配置的原默认额度。历史结果摘录只用于生成摘要，业务窗口和恢复以实际封存的来源和结果为准。

图片归档和压缩使用不同的判定。压缩只把历史文字、可用的观察资料和已核验的归档定位用于摘要。当前轮待用的图片和所配对整组工具消息留在自动压缩覆盖区之后，由普通模型输入组装继续交付。已发布的摘要与保留的消息组成后续上下文。原图片仍按原出处可读。 [图片投影 owner](../../../context-estimate.README.md#受管图片窗口的只读边界)

供应商在无模型输出时明确返回上下文超限，Core 保存失败的原决策和一次缩短恢复的谱系。实际发出的下一业务请求须通过已知容量预检，并按同一完整本地估算小于被拒请求。容量预检与维护触发复用同一经过核实的投影口径。普通维护失败不占用本次超限恢复。摘要期间有新输入使原候选失效时，先应用更正，再重新组装摘要；只派发一次减量业务请求。冷恢复根据摘要发布和实际派发事实选择安全的续作边界。 [Provider 超限回归](../../../../../../apps/service/test/isolated/agent-context-window.test.ts)

可信 `prepare` 可另返有限 `measurement`，可选 `validateSummaryReport` 可对同一冻结输入及真实 summary 返回 accepted／accounting；旧 `validateSummary` 的 boolean 合同继续独立生效，拒绝不能被报告覆盖。Store 在原 begin／commit 事务校验闭合结构和安全整数；pending 原观察记录 `adopted:false`，只有上述发布事务成功才写 `adopted:true` 和可选 `accounting:{basis:'local-context-estimate-v1',beforeTokens,afterTokens}`。before／after 使用同一种本地估算，分别计算对应窗口的来源、实际工具目录和保留输入。after 使用发布前复核的后继来源及摘要替换后的完整估算。会话消息展示使用已发布记录，基线及增量均合法且相加等于触发值时（本地估算要求基线为零）以触发值显示压缩前用量，否则沿用原本地对比。轨迹与存储保留同口径原值。触发的 `triggerTokens/triggerBasis/measuredInputTokens/estimatedInputTokens/thresholdTokens` 另记，`reported_baseline` 表示原实测基线加新增估算，Model usage 又是独立的实际摘要调用消费。

没有可信统计报告的旧／自定义算法保留缺值，不用当前 Session、Provider usage 或字符数补造；pending、失败、取消、验证拒绝及完整但未采用的候选均不能展示为已释放的窗口。同一原 Model 的前缀和完整输出继续保留，各次尝试按原 compression／Execution 身份独立；发布 `context.compressed` 同事务封存准确 `model_output` checkpoint，摘要读取只输出原公开 content／complete，不暴露 reasoning。先前 Model 事实的 `adopted:false` 不追改。公开 SelectedContext 的 CompressionRecord 可选 `compression` 与 Trajectory model／context attributes 共用闭合合同，不升级协议版本。

[真实 Core 回归](../../../../test/isolated/context/compression.test.ts)核旧 boolean callback、报告接受／拒绝／非法计数和原发布事务；[事实回归](../../../../test/isolated/storage/trajectory-flow.test.ts)核人工／自动、原触发口径、Model 未采用与 Context 已采用的区别、准确摘要和后来业务变化后的旧版本。纯算法同口径及实际 SDK 传输分别由[Service 窗口回归](../../../../../../apps/service/test/isolated/compression-window.test.ts)和[压缩 HTTP 回归](../../../../../../apps/service/test/isolated/compression-configuration.test.ts)覆盖，不宣称任意 Provider 的精确 tokenizer 或压缩质量。

自动压缩的已知 Provider 或纯算法失败，在原 Model 的 Store/Session/Run/generation、压缩身份与成功或失败终态可核实时保留旧上下文并继续原工作。单独取消自动摘要 Execution 也可沿旧上下文继续，但必须同时核实际摘要为 cancelled、持久取消时间存在、结果码为 `execution_cancel_requested`，并保上述完整身份；Provider 自报相同错误码且没有准确持久取消证明时拒绝降级。手动压缩、SQL 写入失败、无法核实的 dispatch/unknown、整个 Run 取消和未知 Part 不走这个降级。最近失败的完整输入指纹只让出一次普通决策边界，随后清除；相同上下文以后仍可再次压缩，新增输入或显式手动操作可直接重试，不能形成永久禁用或尝试额度。长度截断的摘要仍视为失败，不将部分摘要发布。`getModelContext` 和 `getExpandedContext` 在只读快照内核支持的 Part 格式；普通历史查询仍保留未知原事实。压缩 Model 的历史消息不能成为普通配对边界或 Fork 的可执行来源。

`Runtime.resetCompressionContext` 封原 selection 与 `expectedCompressionId`（无活动点为 null）。存在活动点时，可信 slot 必须对完整展开历史、Context 贡献及当前模型可见工具执行 `validateExpanded` 窗口预检；没有实现、拒绝、取消或并发输入均保原点。清点与管理 Run 完成在同事务核准确高水位/CAS，保全部历史与 selection，零 Provider；无活动点是明确 noop。新工作在随后正常安全边界读取恢复的所选历史，不读取压缩 Model 的历史消息。

Store 使用原命令 ID、Session 和 origin Store 核对管理 Run，向会话 View 和单条 Run 提供 `compressionReset`。该只读事实也适用于冷读取中已保存的重置结果。桌面沿原操作回执显示维护结果，普通聊天时间轴不为该 Run 合成回复计时。

Fork 按实际分叉上界读取该时刻有效的压缩点和重置记录。原会话内编辑重发同样以目标消息序号减一为上界，只沿用目标之前已生效的摘要或重置。多次编辑按已核实的前序 selection 与切点查找记录，后续发布的摘要留在审计记录中。再次 Fork 时，若当前切点尚未出现本分支的压缩或重置记录，Store 沿核实的分叉谱系查找各祖先在该切点当时生效的状态。每一步受原分叉上界约束，遇到已生效的摘要、重置标记或新的 Rewind selection 时即可停止。压缩状态查找校验实际经过的创建回执并检测循环；纯文本历史分叉可继续越过读取其他封存材料时的谱系深度上限。公开历史 Context 查询与 Fork 使用同一个压缩状态选择规则。已封存分支的历史切点可返回按该次查询作用域投影的摘要，重置命令始终复核当前已发布记录。上界内没有活动摘要时，新分支读取所选原消息和来源。继承的 SQL 引用保持原 `originSessionId/originCompressionId`、Model/Run/Artifact scope，不复制 blob 授权或原执行资格。`getCompressionOrigin` 根据真实创建命令/主体及 SQL 原记录验证链接；Model 输入从原 Model 的完整结果读取正文，调用者知道 hash 或伪造 JSON 不授予读取权。单独 Rewind 清除活动压缩点。编辑重发按目标切点恢复压缩状态。readonly 查询不会压缩、reset、获取 owner、重新 capture 来源或调用 Provider。

`getModelContext` 在同 selection／冻结高水位下，额外保留已覆盖的真实人类 `run.start/input.steer/input.follow_up` 及父到子 `child.start/input.steer/input.follow_up` 原 Message。[输入来源判定](../compression-inputs.ts)核原 Command 摘要、应用回执、主体、Run、附件与 sealed Fork 原链；下行委派另核真实父子／root、sender Tool、carrier Job、原配置和输入，首次激活复用 sealed proof。不能只凭 user role、正文、`inputKind` 或相同 UUID 取得资格。Agent 任务保原 sourceIds 且不取得 `humanInput` 身份；损坏 Agent marker 不能降级成人类输入。普通邮件、显式结果选入和 Tool／结果资料不成为保留任务。私有返回字段 `retainedInputMessageIds` 只标记本页实际核实的输入，不表示用户授权；公开 SelectedContext、SQL 格式及原历史不变。跳过无资格旧候选仍推进原 seq 游标，Part／byte 和 Fork 读取限制保持。

Runtime 先放摘要，再按原序合并被覆盖的用户／父 Agent 任务原输入和本 Run 已证实的 Skill 回执，最后接未覆盖尾部。Skill 回执沿原 Tool Message 与成功、已派发 Execution 核对同一 Store／Session／主体／Run／selection 和冻结高水位，再核工具归属，使用原执行来源作为历史资料。已覆盖的供应商 assistant 与 Tool 协议消息随覆盖退出窗口。用量预测复用同一选取和排序，无需重新捕获来源。实体消息及原 sourceIds 保持。已取消／中断／失败 Run 的原输入保留其历史边界，保留不变成重新提交或新授权。默认静态 contract 明确原任务要求和较新纠正优先于派生摘要，并保持根用户限制。`CompressionInput.retainedMessages` 将实际保留内容交给可信纯算法，默认 Service 将其算入固定成本和真实摘要后预检；不足以腾出窗口时明确失败，不新增静默裁剪额度。Core 和默认 Service 复用 `modelHistory`，只剥离实际宿主组装的前后上下文，合法输入与宿主同 ID 甚至同正文也不被误删或误算为宿主资料。[引导回归](../../../../test/isolated/context/compression-steering.test.ts)以遗漏／错误旧要求的摘要核后续实际请求、同 Run 两次压缩及取消历史；[人类输入 Store 回归](../../../../test/isolated/storage/context-compression-inputs.test.ts)核原身份、分页、Fork／Rewind 和冷读；[父到子任务 Store 回归](../../../../test/isolated/storage/context-compression-agent-inputs.test.ts)核真实三类投递、两次压缩／冷读及坏来源、伪装普通邮件负例；[宿主来源碰撞回归](../../../../test/isolated/context/model-context-source-identity.test.ts)核实际摘要及后续请求的完整原引导。

默认摘要指导保留修改路径、已知 Agent／Run 归属、成功执行 receipt 引用、Shell 操作 key、验证结果与未知效果；它们是帮助后续找回原证据的背景，不是新的变更台账。普通 Tool 历史退出模型窗口后仍在原执行记录中，但不会因此自动重新提供；Shell 与外部编辑不具有 Files checkpoint 的逐文件前后像。当同轮采用已保存的压缩点时，Runtime 将已核实的计划进度带进正常模型请求，不再提供模型可调用的全任务回执检索工具；原引用和结果均丢失时只能报告证据不足，按准确操作引用找回结果，不为找结果重跑操作，也不能把当前文件或累计 `git diff` 归因为自己修改。摘要的语义仍依赖模型；默认校验不证明这些事实全部保真。

`getExpandedContext` 在同一页附相同私有输入证明，不改变其完整消息集、重复处理或分页。旧失败／取消／中断子任务的初始委派及后续指示在实际请求与 expanded 预检中均包装为带原 Agent 来源的历史，不把保留解释成当前待办；[真实 Runtime 回归](../../../../test/isolated/context/compression-agent-history.test.ts)核三类输入、顺序、完整正文和两种投影一致。父 Tool 与自身原 Command／Run、子 Command 与自身 Run／carrier 的 work 链分别核实，不要求父的新工作等于子旧工作；现有明确跨父 Turn 的合法输入仍可保留。length 重试直接使用模型组装过程标记的真实摘要，并核原类型、完整正文和 sourceIds，合法输入即使与摘要同 ID、同正文也不造成重复摘要误判，见[重试回归](../../../../test/isolated/execution/model-length-retry.test.ts)。

2026-10-23，macOS arm64／Bun 1.4.2，原 HEAD `8a8458800` 加本次工作树：Core八整文件59项／832断言、默认Service七整文件38项／531断言、Native三整文件17项／458断言通过；八workspace typecheck、同源API、架构边界、测试归属、Biome及文档检查通过。实际大正文恢复整例另通过，原≥17MiB摘要／媒体来源仍可核实。真实模型自动压缩及普通窗口的独立原引导、最新纠正、阶段截图和冷开证据归[Native owner](../../../../../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)。确定性测试证明请求完整性和边界；本机真实模型测试证明该次实际响应遵循要求，不外推任意Provider或完整发布资格。

[真实测试](../../../../test/isolated/context/compression.test.ts) 使用私有临时 SQLite、固定 Model、实际 Artifact 和 SQL 触发器：手动/自动记录与来源顺序、slot 冲突、原权限拒绝、完整 ≥17MiB 摘要/Fork/cold readonly、损坏正文零下一 Provider、失败/取消/新输入、最终 Run rollback、无新消息和安全/不安全 reset。另有完整大 focus/算法说明、可信摘要拒绝、自动失败保旧输入及相同输入去重、新输入重试、SQL 失败不降级和未知 Part 零下一 Provider 的断言。默认算法、具体模型窗口策略和 HTTP/CLI/TUI 装配由上层独立验证，不能据这些 Core 测试宣称所有模型窗口策略均已实现。

恢复后的压缩读取核当前 Store 准入，并独立核原压缩记录、真实成功 Model Execution/Run、原 Command/rootWork/child 来源链；原 `originStoreId` 不改成当前连接。恢复后显式新 Run 使用原完整摘要，冷读取不会压缩或重放。实际备份/恢复和新请求证据见[恢复正文回归](../../../../test/isolated/restored-media/read.test.ts)。发布/reset/commit 的当前 Store 与 owner/CAS 条件保持。

原 `RunRecord.contextSelectionId` 读取具名 Run 创建事务保存的不可变 selection，后续 Session 切换不重标旧 Run。普通 Model/Tool Execution 的 `contextSelectionId` 是结果交付字段，可为 null，不能将它当成原 Model 请求的 selection。实际[typed 来源碰撞测试](../../../../test/isolated/storage/context-compression-history-source.test.ts)先重现 User 被错误排除，再通过原 selected context、完整 sealed Model input、实际 Provider 请求与 Fork 内再次压缩核实修复；它与 compression/fork/lifecycle/restored-media 的五文件 31/429 邻接保持真实 ≥17MiB 原媒体资格。此证据不替代默认 Service 的 checkpoint 摘要递归证明。

排队 Command 与实际输入的最终事务边界由稳定 commit barrier 验证：摘要完整后仅受理 follow-up，Messages 不变时压缩与后继 Run 都完成，后继 Provider 实际收到完整摘要；两个独立 SQL writer 对照分别添加真实 Message/result_ref，均拒绝发布、保原上下文且零下一 Provider。compression/source collision/restored-media 三文件本机 24 tests/298 assertions；实际 TUI 与其他平台仍需对应消费者证据。

自动压缩冷恢复使用统一的[长任务恢复协议](../run-resume.README.md)：未闭合 Model 尝试保留 partial 并保存中断结果，完整但未提交摘要仍属 pending，不成为 selected 上下文；接续原轮次时跳过未发布的摘要，用旧已发布点或原上下文继续。已经核实原请求超限且减量摘要尚未发布时，原轮次以 `model_context_overflow` 结束。压缩 Model 同样封存来源请求和工具失败 streak 的 continuation。首次在摘要期间退出、再次在后继业务请求准备前退出后，第三进程仍可恢复同一 Run，跳过旧摘要，原工具效果只发生一次，见[真实多次强杀](../../../../test/isolated/recovery/run-resume-repeated-runtime.test.ts)。这不重放任意半完成初始化或外部效果，也不把测试等同于数周运行资格。

[公开引导交错回归](../../../../test/isolated/context/compression-steering-boundaries.test.ts)从 `submitCommand(input.steer)` 贯通摘要成功、Provider 失败、校验拒绝、真实摘要取消与整 Run 取消，核旧摘要不因 pending 更正发布、后继原文一次及发布后的新相反纠正。引用式引导的原文保留不意味着资料全文永久保留；同例使用真实 Files 工具在原允许次数内找回摘要遗漏的随机事实，不以固定最终文本证明模型遵循。[真实压缩强杀与引导恢复](../../../../test/isolated/recovery/run-resume-compression-steering.test.ts)核摘要成功未发布、已发布未派发业务两个切点，冷读零调用，显式接续保原 Run／引导来源和已成功工具，unknown 对照仍拒绝。

[附件、跨页与直接子 Agent 回归](../../../../test/isolated/context/steering-payload-tree.test.ts)从真实图片 Artifact、公开 active steer、205 条原引导及 主 Agent 与两个直接子 Agent 的真实 producer 进入两次压缩与实际后继模型组装。核图片原字节／引用、文件低权限引用、空正文附件、原序／来源各一次，跨会话借图与超限拒绝，冷读预算不足不截断；直接父任务保留且不获得人类权限，兄弟引导被拒绝；双向普通邮件及最终结果仍为低信任资料。隔离页大小1对照覆盖被排除页继续推进；Runtime 多消息例仍使用生产200条分页。
跨多次压缩的 Skill 回填复用同一已提交回执及选区证明。仍在原协议窗口里的 Tool 结果保留调用 ID，当前正文变更时该 Tool 槽投影为原读取提示，现行资料以用户级来源呈现。查询原 Tool 结果仍取得原字节。明确超限才取得一次减量派发资格，只有自由文本的供应商错误保留可展示诊断和原重连语义。 [Skill owner](../../../skills/README.md) · [私有 Provider 对照](../../../../../../apps/service/test/isolated/agent-context-window.test.ts)

## 会话消息中的压缩身份

Runtime 在发布 preparing 热进度前分配本次 Model Execution ID，后续 `beginCompression` 沿用该身份。`getView` 在第一个 await 前克隆当时热进度，使较早 Store 快照跨越摘要发布与 public 投影时仍携带原观察，避免旧消息快照和已清除的热进度同时缺席。新快照中的真实 SQL 终态继续优先；热观察不持久化、不证明发布，也不扩大执行权。[真实交接回归](../../../../test/isolated/context/compression.test.ts)阻挡 preparing 与 Store View 返回，待压缩完成后再放行，核稳定 Execution 身份、旧观察完整与新发布事实分别成立。

[只读显示投影](../compression-display.ts)从准确 assistant Message、同 Session/Run 的 Model Execution 和原压缩 snapshot 推导 `MessageRecord.compression`，不信任 Message 自报字段或 UUID 前缀。只有已发布 snapshot 显示 completed。存在有效原统计时，同一投影附上发布时封存的 `accounting`，供 View 和历史显示前后估算。Model succeeded 但未发布为 unpublished，失败／取消保原事实。User source 碰撞不获得压缩身份。没有新增 SQL 表、迁移或恢复权限；Fork 的公共消息沿原只读出处传递标记。Native 用准确 Run／Model 进度门控从排队后继输入转换为当前轮引导，并在结束后显示原维护结果。Runtime 在受理带原队列 ID 的引导前复核目标 Run 的活动压缩，竞争时原队列保留为后继输入。公共直接引导仍遵循原冻结输入与过期摘要防护。压缩摘要永不作为最终回复。实际[进度与冷历史回归](../../../../test/isolated/context/compression-progress.test.ts)覆盖原归属、已发布、未发布、失败、取消与零新 Model；公共传输和最终回复资格归 [Service](../../../../../../apps/service/README.md)与 [Native](../../../../../../apps/desktop/README.md)。
