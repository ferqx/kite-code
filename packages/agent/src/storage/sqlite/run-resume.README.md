# 长任务的执行尝试与冷恢复

[Runtime](../../runtime.ts) 与 [Store](run-resume-operations.ts) 将持久任务意图、可替换的 Model 尝试、已确认效果及进程监督分开。显式 `run.resume` 由真实 root 创建主体接管同 Store 原 Run 及其准确子任务闭包；状态核实后的原私有边界可参与该验证，不创建替代任务树。当前 Store `formatMajor=1` 使用独立 reviewed baseline，API 保持 `/v1`。历史 major 1 的旧结构及其迁移链明确拒绝，不重建旧 Run 或补造缺失的 checker、preset 与工具行为绑定。

## 会话恢复时的状态核实

[session-reconciliation](session-reconciliation.ts) 与[公共 SQLite owner](../../sqlite.ts)提供独立 `reconcileSession`。调用者绑定原 Store、主体、root 和观察 generation；先核整个原 generation 执行组，无遗留活动／未派发边界直接 unchanged。有工作时必须真实观察并取得同一原 OS 排他锁，事务内再次 CAS 后才 fence。持有／冻结 owner 返回 owner_held；锁文件缺失／检查错误不当成死亡。核实不创建普通 owner，不调用 Provider、Tool、Job 或授权器。

| 原执行组事实 | 核实后公开状态 |
| --- | --- |
| 活动主／子 Run | interrupted、inactive，原因 owner_lost |
| 已尝试 Model | failed，保原片段与身份 |
| 已尝试但结果不明的 Tool／Job／child carrier | outcome_unknown，保原效果边界 |
| 已绑定的同文件合并编辑 | 共享审批已拒绝则全组 failed，已派发未结则全组 outcome_unknown，其余未派发项 cancelled |
| 原 owner 其他未派发的 Model／Tool／Job／排队子 carrier | cancelled，原因 owner_lost_before_dispatch，不保假队列 |
| 相关 pending／answered、尚未 accepted 的 Interaction | cancelled，保答案、revision 和 accepted decision 事实 |
| 准确关联原 child／Execution 的 accepted 启动命令 | needs_review，独立新输入不按同根关系误取消 |
| 已完成结果与已结束 Run | 保持原状态和正文 |

Desktop 配套 Service 启动后，按当前 Store 与主体分页核查仍有活动 Run 的执行组、带原恢复记录的中断 root，以及已受理但从未开始的普通输入。候选读取只发现身份，后续接管沿原 OS 锁、核实事务、配置、来源和恢复 lease；同一 Run／generation 使用稳定命令 ID。活执行者仍占锁时，在后台重读原目标等待；已受理的独立输入按原 ID 入队。已有持久终态在下一次启动保持稳定。未知且无原续作能力的工具仍保留实际结算，并沿普通输入的历史闭合边界继续接收新消息。

[启动候选](operations/dispatch.ts)按根 Session 分页。仅有子 Run 活动时，`hasActiveChild` 让[启动任务](../../runtime/recovery.ts)在没有根 Run 和排队输入时也核实整组；只有确切的根 Run 可以填入 `runId`。原根 Run 在等待时完成，仍先核实同代执行组，覆盖首次扫描之后才启动的独立子轮。核实后只按原根 Run 的当前状态判断接续资格。代次变化后放弃旧子轮标记。已完成父轮不重新执行，子轮的中断记录不单独取得接续资格。仅有待归档输出时仍由归档路径处理。[候选分页](../../../test/isolated/storage/startup-worktree.test.ts) · [强杀与持锁重试](../../../test/isolated/recovery/run-resume-group-runtime.test.ts)

仅 Desktop 父进程异常消失时，配套 Service 仍执行实际资源清理，保留可接续的 Run。已派发的中断模型尝试保留为带 partial 的失败；未派发的 Model 可继续原计划。原用户取消和已提交的效果仍按其实际事实结算。用户明确退出时，配套 Service 在目录不可用且原批次有待人工确认的网页调用、未结调用均未派发时保留该前沿，其他工作沿原取消语义清理。硬杀两进程时仍由冷核实从最后提交的事实恢复。

私有 `session_reconciliation` 已纳入当前 baseline，每个 root 最多保一个版本化 checkpoint，绑定原 Store、结算 Command、fence generation、组 Run、Session control／selection／stop、业务命令边界、准确原行与结算后完整摘要。闭合字段、版本、scope、唯一身份和 digest 均验证。普通 View 读取真实结算状态，不把 running 隐藏在公共投影。仅标题重命名不改变执行边界：校验原 v1 checkpoint 时按同 Store／主体、已落定且控制修订连续的 rename 命令扣除其准确修订增量；不重写 checkpoint，也不忽略其他控制、选择、停止或删除变化。

显式 `run.resume` 预检／准备页仅在 SQL savepoint 临时叠加原 frontier，读后 rollback；最终 commit 在同一外层事务核 lease、结算行摘要及全部原恢复条件，通过后才还原并交普通 owner。未声明安全 continuation 的 unknown 仍拒绝，已确认效果不重放。显式放弃、取消、相关新工作或选择漂移使边界失效；旧 generation 不能再写。恢复 lease 的准确 generation 变化同步 snapshot，普通读不写入；原 accepted decision 不清除。

恢复预检从同一份原前沿读取未消费的 Interaction 和关联执行。桌面先行状态核实后，Runtime 仍可用该私有快照核对原网页审批，直到提交恢复时原子还原原卡片。零派发的同批 Tool 因目录不可用而结束时，终态事务结束其准确关联且未消费的审批，保留已有答案。公开读取继续呈现当前持久状态。

明确发送新的独立任务或公开后续输入时，后端先通过只读准入核对原 Store、主体、root、前驱与上下文，再自动核实遗留 owner。活 owner 不被抢占，正常 owner 交接的 CAS 变化有限重读；已落定原回执直接返回。旧快照的 `input.steer` 也先校验原目标并核实 owner；核实使原目标终结时准确拒绝，不能改为新任务或闭合旧 frontier。核实后，[Runtime](../../runtime.ts)核完整原 Model 输出与准确 Tool call，提供私有历史证明；[新任务受理](reconciliation-admission.ts)在原 accept／human-register 事务中复核 checkpoint、generation 和原 owner 已释放，原子回退系统中断未提交的 Model Step，将真实执行事实投影进新轮次；人工停止仍补齐其准确配对，再退休旧边界。新轮次使用当前输入与权限，原 Tool／Job 的未知结算保持。证据漂移仍拒绝，公共请求不能提供这项证明。会话重新核实后，已受理且从未启动的普通输入沿原 Command ID 完成同样的历史闭合与调度，GET 仍只读。存在历史未知时，只有准确的待派发普通输入可取得新轮次的 owner，旧独立 Action 仍留在原恢复边界。显式放弃恢复的只读观察与写事务使用同一组活动执行，校验可结算的工具消息。[同文件合并编辑](recovery/README.md#同文件合并编辑)在核实原共享审批或派发后，按原执行逐项保存回执。其他已尝试但结果未知的工具保留原执行和未知状态，显式中断不提前合成回执。后续新输入使用原执行的结果未知事实摘要，不重放，也不补造同组缺失的 Tool 消息。[真实协议回归](../../../test/isolated/recovery/history-followup-runtime.test.ts)核 inline／sealed 原输出、直接新任务、一次新效果、原消息配对、同 ID 幂等和旧 Run 不再接续。

备份保存 checkpoint；恢复成新 Store 删除全部 checkpoint，旧来源不借它执行。GC 随准确 root 范围删除，安全导出白名单排除私有表。当前 bundle 只携带当前 baseline，不接纳历史 0001／0002／0003 链。此机制证明原 owner 已释放和持久边界，不证明任意外部进程／副作用结束。

[真实任务组 SIGKILL](../../../test/isolated/recovery/run-resume-group-runtime.test.ts)核多子、排队、原审批的结算与同身份接续；[Store 反例](../../../test/isolated/recovery/run-resume-store.test.ts)核 held／缺锁、漂移、unknown、回滚和安全边界。[Native 实际交接](../../../../../apps/desktop/test/isolated/native-session-reconciliation.test.ts)核 Service／Client／Controller、冷读与零重放。持久取舍见[Note](../../../../../.agents/notes/implemented/architecture/2026-10-22-session-state-reconciliation.md)。

## 恢复协议

[审批历史核验](recovery-audit-validation.ts)区分仍待处理的交互和已结束的工具。恢复按 Run 关联读取交互和执行。每张待批和已答卡都要按[创建时的字段](interaction-operations.ts)验证原申请摘要、尝试、输入、策略、必要引用和决策来源。桌面压缩的执行输入随原执行一起读取，先按[执行链接和正文摘要](request-bodies.ts)还原。状态核实暂时还原原卡时，审计记录与刚核实的已提交行摘要比对。批准后执行成功、明确失败或已取消时，另核派发证明。人工拒绝可能在接纳前就结算，须另核未派发、未进入适配器和原拒绝结果。按原任务索引一次读取答复命令，逐卡核实主体、请求摘要、完整请求和回执。重复答复只能证明同一张卡。已结算的审批不再进入等待集合。见[原回执与损坏反例](../../../test/isolated/recovery/run-resume-store.test.ts)和[混合压缩输入与查询计划](../../../test/isolated/recovery/run-resume-audit.test.ts)。

只读预检核原身份、控制状态、事务恢复证明及当前可恢复 frontier。宿主取得同一 root OS 锁，增加唯一 generation，以受限准备 lease 保留执行权。Runtime 沿父到子核原 spawning Model 的完整工具目录及 capability snapshot，重建可信动态工具 ceiling、原配置、权限交集和 record read-set；全部成功后，最终事务核原组摘要、配置、选择、取消与 fence，才交给普通 owner。失败不部分交接或调用 Provider。

子任务目录从实际 live carrier 和原 parent Execution 链闭合，只加载仍需监督的节点与必要祖先；不遍历已结束的全部子任务正文。准确 `child-start-{carrier}`、原 Command、root work、配置、reference 和 Session/Run 关系进入组摘要，不以最新 Session Run 或有限 View 猜关系。非所选任务的其他 live/unknown 工作仍阻止接管。

| 持久事实 | 恢复动作 |
| --- | --- |
| planned Model 尚未派发且原来源仍一致 | 复用完整封存请求与原 Execution |
| 根 Run 普通 Model 尚未派发且只发生可重组的内容变化 | 核准入、根目录和无派生效果后退役原尝试，使用同一 Run 保存唯一后继的原请求谱系 |
| Model 从未派发，因已应用 steer 被准确取消替代 | 核原 Command／Message／应用回执与 superseded IDs，使用当前历史创建新请求，原取消尝试不重放 |
| Model running/dispatching，或最后一次 failed/incomplete，且没有派生 Tool/Job | 保留 partial 和旧身份；原子结束未闭合尝试，下一请求创建新 Execution 与 retry lineage |
| 完整 Model 与已结算 Tool | 使用完整输出和准确原结果，不重发模型段或已确认效果 |
| 父轮已确认发信，活动子轮先正常结束，消息尚未接收 | 只为原前沿内已确认的在途消息交接执行归属。[交接](../../runtime/confirmed-mail.ts)核原目标、实际接收记录和当前权限，沿原命令唤醒同一子会话，不重发消息。[强杀恢复](../../../test/isolated/business/task/late-mail-resume.test.ts) |
| 同一 Step 一项工具已被单独取消，其他工具仍待批 | [恢复分页](run-resume-operations.ts)按原 Store、会话和主体查找取消命令。[Runtime](../../runtime/recovery.ts)核对原 Model、调用参数、准确单项回执和零派发、零尝试事实，再按原依赖关系继续独立的待批项。原执行和审批卡身份保持，不能从结果文案推断单项取消。[重开回归](../../../../../apps/service/test/isolated/single-operation-cancellation.test.ts) |
| 自动压缩准备后中断、完整摘要尚未发布 | 从未派发的摘要结算为未派发，已尝试的摘要保留原结果。原窗口接续时跳过一次自动压缩，使用上个已发布点或原上下文。选入新消息后照常评估压缩 |
| 业务 Model 已明确超限，超限恢复摘要已准备但尚未发布 | 保存原裁决与摘要执行事实，接续时以原超限报错结束，避免重复申请摘要或再次派发已知超限的业务窗口 |
| 压缩已经发布 | 沿原 selected 点读取，不因恢复重复摘要 |
| child queued / dispatching 但尚未激活 | 原 carrier 继续普通槽位和激活事务；不重复登记 child |
| child 已激活 / 已结束但 carrier 未结算 | 原 Loop 继续 / 只承接原结果；原 Run 与 deadline 不变 |
| Tool 提前声明并封存版本化 continuation 合同 | 仅调用可信定义的 `resume`，保留原执行与操作 key；不调用旧 `execute` |
| 普通 Tool 或外部 Job 的效果不明 | 拒绝自动重放，保留核实边界 |

`task.execute` 的 continuation 复用 immutable OperationRef 与幂等创建，再观察准确原 carrier。Core 不按业务工具名称放行；版本须同时匹配原封存来源、Run manifest 和当前可信实现。未声明的旧调用没有这项资格。子审批继续原 Interaction/Execution/attempt，并重新经过当前权限。Auto reviewer 的特殊活动闭包没有据此取得一般 worker 恢复资格。

已应用 steer 可在旧 planned Model 取消后、新请求尚未保存前遇到进程退出。引导替代分支要求准确 `superseded_by_user_input`、从未派发且无派生效果，并核原 Run／selection、steer digest、完整 Message 和应用回执确实包含该 Execution。父到子 steer 另复核真实 sender／carrier 与父子来源。恢复从当前历史读取已应用原文，创建新 Model。

可重组内容变化使用独立的私有退役证明。Store 在当前已接管的 owner 世代核原恢复回执、最新 planned Model、原配置与封存输入、当前根、取消及无派生效果，保存原尝试的取消结果。首个后继计划必须携带准确 `contextRefreshOf`，计划事务只让同一证明领用一次。全量与增量恢复审计核原证明和后继关系。两次提交之间重启会继续准备，后继已保存时恢复其准确身份。该分支适用于已验证的根普通业务请求。供应商重连、超限减量、摘要、图片和原生搜索沿各自原恢复资格计数。 [实际进程退出回归](../../../test/isolated/recovery/run-resume-repeated-runtime.test.ts)

若原请求准备退役时已有队首用户引导，Store 在同一事务按原输入合同应用引导，并将未派发请求结算为由已应用引导替代。Runtime 从同一 Run 的新历史准备下一请求。后继尚未封存时退出，Store 的引导替代证明保留同根同源项目 Skill 的预派发恢复资格。已派发后继的冷接续根据原 Model 封存的 Skill 来源核对当前同根同源内容。已参与决策的项目 Skill 必须与封存正文摘要一致。仅出现在目录中的未固定项目 Skill 用实际可见目录核验。原 Run 配置、其他能力、授权和接管 CAS 仍按已封存事实核对。 [默认 Service 冷重启回归](../../../../../apps/service/test/isolated/run-resume.test.ts)

队首为已受理的 `result.include` 时，Store 保存原内容退役证明。新请求组装前，Runtime 沿已有输入队列按顺序应用原结果及后续引导。收到结果后再次冷开仍用原结果身份与版本，同一退役证明只保存一个后继。

Host 在父 Loop 重入前把全部原操作登记到同一 operation 目录，共同启动 barrier 之后才进入观察，防止 ensure 再启动 queued carrier。恢复和普通执行共用 Run binding lease、Job 观察、ChildSlots、取消域与 disposer。父 Run 先结束时，已受理的直接子 Agent 与普通后台 Job 监督仍持有配置；恢复后的根任务交回同一个持 owner 的普通任务泵，后台 Job 继续运行期间，同会话新人类任务可以执行。原执行及其配置清理由 Host 原目录持有，包含恢复后按当前权限新建的普通后台 Job；全部落定才允许释放 root owner，终态子只读结果也释放其配置。普通及恢复路径统一在 owner 释放前核 Host 监督寿命和清理失败；晚到 disposer 失败保留原 root 锁并停止调度，不以 terminal ledger 代替清理确认。已有持久期限的子 Run 在离线期间不暂停计时，已经超期先取消结算，零新模型调用。

## 持久 continuation 与历史成本

有Artifact宿主的新Model在原 `decision_source_json` 封存version3 continuation：原Run/selection、[完整来源请求增量链](../../source-request-journal.ts)的准确链头和同工具相同参数失败streak。每批只发布首次出现的完整输入，后续Model/摘要/重试不重复保存累计输入；压缩不清除早期请求。恢复按原顺序完整核链的Artifact metadata/hash/size、Store/Session/subject/Workspace/Run、重复输入与无环关系；可信Model封存链头不由Provider opaque continuation或扩展Artifact提供。热Model共享Core冻结值，host每次capture得到独立输入副本；现行captureBatch仍保一个完整准确集合，不承诺常量RSS。

内联来源集合使用版本 2，增量归档使用版本 3。两者都保留原失败计数。旧格式拒绝恢复。

新封存额外保存本次来源组装的历史上界。接续准确 Model 时，只按上界、封存请求的目录范围和 Skill 身份恢复原来源，继续核对当前可用内容及原摘要。缺少上界的封存请求拒绝继续执行。原决策之后已完成的读取从下一次新业务决策开始纳入，保留原 Tool 回执和先后顺序。

原 Model 已成功并产生待处理的内置 Skill 读取时，Core 核原 Tool 注册、Run 配置和能力后接续原调用。知识适配器按目标来源核验读取，同批其他待派发 Tool 在实际派发时复核原决策的来源。当批次含已经派发的可接续 Tool 时，先完整核验原检查点。已完成调用沿用原回执。[冷恢复回归](../../../test/isolated/recovery/source-discovery-resume.test.ts)核对项目指令更新后原 Skill 继续读取，同批旧文件写入保持未派发。

这里的 Core continuation 与 Adapter 的 opaque continuation 分属不同字段。尚未派发 Model 的恢复读取经过原 scope/hash 核验的私有完整请求，不能使用已移除 opaque 字段的公开 Inspector 投影；中断或失败尝试仍创建新的 Execution，并从完整已确认历史恢复 Adapter 状态。公开 Inspector、reviewer 语义历史继续不暴露此私有字段。[真实强杀回归](../../../test/isolated/recovery/run-resume-runtime.test.ts)覆盖带大 opaque 状态的 planned/running/failed 边界、原效果只执行一次及恢复前后的公开投影。

继续提示的 `completionGuidance` 也封在原 Core continuation：每个真实扩展最近一次成功投递的 key，以及本轮待投递的 extensionId／key／sourceDigest。恢复只读取这份 Core 标记指向的原 completion 来源，严格核原 Run／Session、真实扩展、正文和摘要，不从任意相似 JSON 推测已消费。只有原业务 Model 已 succeeded 且通过后续原完整输入／输出核验，才补记本轮投递；planned、failed、running、部分输出和摘要 Model 均不消费。静态与按 Run 装配的扩展采用同一真实注册集合。它不授予权限、不满足业务 requirement，不改变既有 checkpoint 版本或 Store 格式。[定向强杀回归](../../../test/isolated/execution/completion-guidance.test.ts)分别核待派发与已成功边界、多个 owner、压缩和错误来源拒绝。

业务 Tool 的顶层 `stop_work` 控制不新增恢复扫描或 checkpoint：原成功结果、配对消息和准确 root work 的取消在同一最终事务提交，失败则整体回滚。原取消事务已经封存准确命令、受影响 Run 和 attached 传播；恢复沿这些持久取消事实结束原轮次，不准备新的 Model 或重跑 Tool。原 Tool 保持 succeeded，取消请求不冒充已停止、回滚或消除未知；detached 与后续新工作保持原边界。无 Run 的 Action、Job 结果和远端业务 JSON 不因此获得停止其他工作的能力。

SQL 的[事务证明](recovery-audit.ts)由普通 Store 写事务维护。持久 trigger 登记每次 Execution/Interaction 的 OLD/NEW Run 与准确 key，包括无 change_event 的外部 SQL 和关闭递归 trigger 时的 REPLACE 身份冲突；failed Model 的效果依赖、原 Command/Session/child 身份及交互资格也会失效。业务提交前核验已结算执行的增量，保存完整行摘要和资格问题，并推进受保护的单调序号。交互的资格还依赖独立写入的答复命令。写事务记录交互行摘要和缺失的身份，恢复事务统一核验当前交互及其依赖。活动 Execution 不重复保存正文摘要，恢复时独立完整检查当前前沿；活动写入同样推进序号，不能绕过最终 CAS。同一 WAL 事务提交或回滚业务与证明，不提前 ACK；没有相关变更的事务无需认证。正常压缩、checkpoint、关闭和重开不使已认证历史失效。原 Run 正式删除时派生证明及队列同事务清理，不改变删除准入或其他 ledger 记录。

冷读在同一只读事务核证明及尚未认证的增量，再按索引读取实际 live 前沿、最后 Model、待答或已答的交互和原子接管所需的真实任务树。记录过审计问题的交互必须与原行摘要相符，再由相同的交互核验决定是否可接续。未知 Tool/Job 始终按实际状态阻挡；删除或跨 Run 移走已登记身份留下不合格记录。原来源和 Model 大正文仍在准确作用域内完整核 scope/hash，证明不代替配置、审批、当前权限、原 generation、取消或最终 CAS。新的 bindingDigest 绑定版本、当前 Run/selection 及单调审计序号；历史任一列变化使旧申请失效，改回原字节也不倒退序号。连接内 data_version/total_changes 缓存只加速重复准备，不承担跨进程证明。

证明的信任边界是原 private profile、闭合 SQL schema 与受控写事务。客户端或模型不能提交证明；证明写门只在认证事务内开启并在 COMMIT 前关闭。当前 baseline 自建库即包含证明与写门，不从旧迁移链补认证。缺证据、未知协议或 schema cookie 失效沿原完整 canonical 审计回退，不默认证为安全。失效/旧来源证明退出增量认证并压实队列，后续普通写入不会反复积压其旧历史；它们仍须完整审计，未知事实保留在原 ledger。

健康证明的恢复审计成本由当前前沿、未认证增量与待核实的交互及答复决定，索引查找仍有 B-tree 对数成本；实际 live 树、当前完整来源和既有 continuation 格式重建保各自必要成本。没有清理原历史、重标身份、扩大重试或新增任务额度。失效证明的安全回退仍可能线性，不能据此宣称任意损坏下的固定恢复时延。

steer 替代的 cancelled Model 还依赖后来保存的原 Command receipt／Message。恢复即使复用健康 Execution audit，也按原 Run 索引重验这些取消项的完整证明，避免只认证 Execution 本身而漏掉依赖损坏；这部分成本随实际被替代的 Model 数量增长，不另设累计次数门槛，也不把它们恢复为活动执行。

## 证据与限制

[单 Run](../../../test/isolated/recovery/run-resume-runtime.test.ts)、[任务组](../../../test/isolated/recovery/run-resume-group-runtime.test.ts)及[连续强杀](../../../test/isolated/recovery/run-resume-repeated-runtime.test.ts)使用所属子进程真实 SIGKILL、实际 SQLite 和独立效果 ledger。任务组覆盖后台必需等待、前台 continuation、多个直接子 Agent、排队、激活前、已完成子、原审批、超期与配置冲突，以及直接子 Agent 的普通后台 Job 对配置 lease、新输入和清理所有权的保持；未知效果和组漂移另明确使用 SQL 故障注入。原 Run/Execution、结果与 deadline 断言分别判断，不把 accepted 当完成。

[增量审计](../../../test/isolated/recovery/run-resume-audit.test.ts)在真实冷重开后比较 100 和 10000 条已认证 SQL 历史，另配同等数量的已结束子任务，两种规模在相同的 planned 或 running 前沿读取的 SQL 结果行数相同，并核末次 Model、效果依赖与活动状态索引。另用 256 张已结算审批卡核对答复查询次数、索引选择、重复答复和缺失或损坏的证据。受控 SQL 容量夹具的耗时只作本机测量。它另用所属子进程实际 SIGKILL 卡在证明已写、COMMIT 前/后，核业务与证明共同回滚/提交；真实 SQL 证明失败回滚原 Run 激活与回执。历史坏正文、坏来源、删除/跨 Run、unknown、旧 failed Model 新效果、无通知变化和 CAS 均有反例。

[格式回归](../../../test/isolated/recovery/run-resume-audit-migration.test.ts)核当前基线的 cold readonly 使用原已保存证明、原字节不变，以及旧 major、错误 checksum、未知迁移在 writer 准入前拒绝。[完整历史](../../../test/isolated/recovery/run-resume-history.test.ts)保全部原身份分页和未在 frontier 中的漂移；[Store](../../../test/isolated/recovery/run-resume-store.test.ts)保事务回滚、原审批及接管。[Windows 维护与包内 leaf](../../../test/isolated/maintenance/windows.test.ts)是对应平台的 Worker／资产／备份恢复和 GC 验证入口，本次未重新授予 Windows 平台资格。当前证据不代表实际持续数周、任意外部效果恢复、物理存储损坏认证或全部平台资格。

[steer 后强杀回归](../../../test/isolated/recovery/run-resume-steering.test.ts)在真实 applyInput 提交、新 Model 尚未 plan 的窗口 SIGKILL，核人类与父到子 group 接续、原文恰好一次和旧请求零重放。坏 receipt／正文／sender、双 Agent marker 缺失、已派发、unknown、错误输入和父取消均拒绝；另在后继 Model 已创建后损坏更早取消项的 receipt，证明健康 audit 缓存不能掩盖依赖变化。

持久取舍见[执行尝试与监督恢复 Note](../../../../../.agents/notes/implemented/architecture/2026-10-16-durable-continuations-and-group-recovery.md)。

增量审计的持久取舍见[事务恢复证明 Note](../../../../../.agents/notes/implemented/architecture/2026-10-16-incremental-recovery-certificates.md)。
