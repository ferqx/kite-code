# Context selection and result delivery Store owner

`selectContext` is a public root-Session command with original subject, Store identity, exact current selection and committed complete message boundary CAS. It rejects an active Run, planned/dispatched/running execution or unconfirmed unknown side effect anywhere in the execution group. A boundary must already belong to the current selected history and preserve assistant/tool call pairs. The immutable new selection retains the intersection of the old selected prefix and requested boundary, plus future messages after the transaction's sequence high water. A later rewind cannot silently restore an excluded branch. Raw message history remains readable.

原会话编辑重发由 `run.start.edit` 受理。Store 在同一事务内核验已应用的普通用户消息、原附件集合、当前 selection 与序号水位，再选择目标之前的上下文并绑定本次输入。已有活动或待应用工作时拒绝操作。聊天读取、分页和轻量 View 按已生效的切点剔除旧尾部。最早的 Run 继续提供模型协议依据，退出聊天时附带 `transcriptExcluded`。底层审计记录、已完成效果和明确 Fork 的入口保留。

切点的封存工具配对检查从同一会话、切点以内的已选工具消息出发，按消息保存的来源 ID 查对应执行。只计入原 Model 的不同 call ID，并与原 Model 的已封存调用数比对。资料库中其他会话的执行数量不会扩大这次检查的读取范围。

The same transaction changes the Session pointer, suppresses old pending Job delivery as context_rewound, rejects all previously accepted work in the group and persists the context Command receipt/event. Generic work admission records its selection; final startRun also verifies that binding. New explicit commands admitted after selection may start normally. There is no automatic restart, model call, Job retry or hidden continuation in this module.

`consumeJobResult` is an owner checkpoint transaction for an exact pending Job, result revision, original Store, target Session and current selection. A child Loop may consume its own delivery under the root group owner; its original subject is derived through child.start, the actual carrier/parent/root chain, and the carrier must remain active. Ancestor cancellation, deletion and stop boundaries are rechecked; public select/include remain root-only. During an active Run the caller must identify that exact Run; idle consumption cannot pretend to attach to a Run. Cancellation/root stop and changed selection forbid automatic consumption. A consumed reference, delivery status and internal command receipt commit together. Retry returns the original source without new events or model work.

`includeResult` 是原主体对 root Session 的显式 result.include 命令，保留准确 execution/revision/origin，包括显式 restore 后原 Store 的历史结果。idle 时不带 targetRunId，仅登记后续来源，不创建 Run 或派发；同一选择下已有来源复用原 source ID。活动时必须给准确 targetRunId，原 Run、selection 与 rootWork 在受理及应用时复核；回执先为 accepted/result_queued，来源尚未 selected/resultAcceptance。Core 在同一 steer checkpoint 按服务端顺序应用为低信任结果 source；只收束未派发决定及其审批，已派发请求保持原事实。派发与完成事务的 input_pending 关闭受理竞态。显式选入不把 suppressed 改回 pending，也不重放原 Tool/Job。

新活动来源在应用事务中分配新的 Session 发布序号；受理时取得的旧 upperSeq 不会在后续分页突然包含该来源。原 source ID 和命令意图保持不变，重复应用不再分配序号或事件。

显式选入也可复用当前所选范围内已有的 automatic 来源，包括 Rewind 保留的旧来源；固定同一 selection 时，它不更改原来源行的 inclusion、seq、出处或原 `Execution.resultAcceptance`。`resultAcceptance` 观察当前 selection 的接纳，Rewind 保留旧 Source 不会把旧选择的接纳转授当前分支。已保留的 automatic 来源本身即可作为同会话后续普通轮次的低信任历史，不以技术 rootWork 相等作为全文读取条件。`getSelectedContext` 仅凭当前所选范围和冻结 upperSeq 内准确已应用的 Include 投影有效 explicit 读取资格：idle 以原 Include 命令序号为界，active 以检查点实际发布的意图消息序号为界。活动受理仍先排队，不能用早已存在的来源或 accepted 命令提前取得 explicit 资格；应用后的取消保留已发生的选入事实，尚未应用的取消不产生资格。新轮次读取历史或显式选入均不取得旧自动报告的接纳、批准或执行授权。Rewind 只排除后来 Include 时，原保留来源仍为 automatic；真正排除来源的边界才使其不可见，重查旧 Include 回执不能恢复已排除历史。

Selection metadata and immutable result references reuse context_snapshot. References point to the original terminal execution fact rather than duplicating large result bodies or creating standalone Provider tool-result messages. Core formats result sources with their actual source IDs. Context selection lookup uses the real Drizzle schema/query path; transactions and bounded selection queries use explicit prepared SQLite statements.

`getSelectedContext` is a consistent read snapshot. It returns the current selection, complete selected messages, selected result sources and a Session sequence high water. A caller paginating must keep contextSelectionId and upperSeq fixed and exhaust both independent message/source cursors. New later messages and references belong to the next snapshot. Defaults are 50 messages, 50 sources and 1 MiB body budget, with finite maxima of 200/100/8 MiB. An individual fact exceeding the selected budget produces context_item_too_large instead of falsely claiming a complete truncated result. Raw listMessages remains history-only.

Shell 通过 `workingInputsOnly` 查询当前模型选区中完整的用户消息，跨轮保留可见附件并跳过结果来源分页。Runtime 再核对 Store、会话、主体和已绑定的导入引用，Shell 不继承其他会话的目录权限。见[选区读取](../context-selection-operations.ts)和[附件引用解析](../../../runtime/artifacts.ts)。

For root Session pages in `getModelContext` and `getExpandedContext`, [input evidence reads](../input-proof-page.ts) batch the page's original Commands, Runs and first user messages in the existing SQLite read transaction. Input verification uses the same page snapshot. Fork origins and delegated inputs continue through their original proof paths. Model pages also check Part support in the page query and apply that check to the same eligible messages during projection.

Runtime 的 `modelMessages` 另在新 Model 请求内说明当前 Store／Session 其他 interrupted／cancelled／failed Run 的人类输入已属历史，不由旧输入本身取得新轮次授权。该投影核准确原 Message／Command／Run 的主体、Session 和 origin Store，不改本轮输入、原正文、Source、附件或 SQL seq；旧终态不证明副作用未发生或可以重试。原已封存 Model intent 和完整输入检查保持不变，新增说明随本次 Model 请求冻结；它不是扩展 ContextSource，也不声称由扩展来源 freshness 自动覆盖。Fork 的 `runId:null` 及外 origin Store 恢复历史保持已封存读取语义，不能用来源 Run 后来 resume／cancel 的状态改写。真实 SQLite 回归见[中断历史输入](../../../../test/isolated/context/interrupted-history.test.ts)。

系统中断、失败和放弃遗留 owner 恢复时，[Model Step 回退](../model-step-rollback.ts)在原结算事务内复用 Message 元数据，原始正文、Execution 与真实审批不变；未完整提交的 assistant/tool 协议组退出选区，存在真实执行事实时在原 assistant 序号提供一份紧凑结果投影。没有真实事实的组不再补造未执行消息。完整 Step、精确 resume 及人工停止合同保持；选区、压缩重建、Fork 读同一投影，不改数据库结构。

同文件合并编辑只有一次物理派发。核实原模型调用或封存清单、全组执行身份、共同摘要及成功或未知结果后，投影逐项保留原调用 ID、执行 ID、实际派发标志和主调用执行 ID。长输入按路径、查找与替换字段分别摘录。缺少成员或原证据不匹配时，不增加关联输入。详见[批次恢复](../recovery/README.md#同文件合并编辑)和[投影反例](../../../../test/isolated/storage/human-work-handoff.test.ts)。

一次 Model 历史重建复用同一原 Command 的读取，助手回复仍逐条核实原执行和封存正文。每次重建独立读取，进入下一页或处理下一条消息前检查取消信号。子 Agent 截止时，剩余历史扫描可随信号退出，终态仍等待原取消事务结算。

`listPendingJobResults` is a pure read using actual execution.finished cursors persisted as execution.completed_cursor in the same terminal transaction. Pending delivery remains authoritative when disposable notification rows are trimmed; listing does not depend on their continued existence. It returns at most 100 lean terminal pending references for the exact delivery target Session. Freeze upperCursor at highWaterCursor and advance afterCursor by completion facts, never execution IDs; a lower ID completing later remains visible at the next checkpoint. snapshotCursor reports the read's actual Store high water. Wrong Store, invalid INT64 cursor or cursor ahead of committed history rejects without writes. Consumption remains a separate owner transaction, so concurrent consumers must check its final receipt.

`readPendingRunIntake` uses a single read transaction for the first pending-input and Job-result pages under the original Session owner. The model checkpoint applies inputs and mailbox items before Job results. At the original Job consumption point, `refreshPendingRunJobResults` reads the current Store cursor. A matching cursor confirms the prefetched page. A changed cursor returns a fresh first page and selection from the same transaction. This includes completions committed after the mailbox read. Later pages retain the confirmed completion upper cursor. Consumption and dispatch use their original validation transactions.

Real temporary SQLite tests in test/isolated/context/store.test.ts cover before/after startup suppression, immutable source provenance, repeated rewind, retained raw history, whole-group child/unknown qualification, public/owner scope checks, real trigger rollback for selection/include/consume, restored Store origin, read-only reopen, two-Worker completion pagination after notification pruning, child-owned consumption, JSON-expanded legal input budgets and Provider call pairing. compression 和完整恢复资格仍不由此基础声明完成；after_turn 由独立因果汇报路径维护。

[active-include.test.ts](../../../../test/isolated/context/active-include.test.ts) 以真实 Core/SQLite、已派发固定 Model 与准确审批卡证明旧请求不变、下一 Model 的唯一完整低信任 source、原 Tool 零重放和精确取消。store.test.ts 的真实触发器覆盖应用来源、消息、superseded 状态与回执整体回滚；旧 Run 目标不漂移，尚未应用的引用不构成 resultAcceptance。

An exact registered operation-result completion ref may consume known terminal status suppressed solely by execution_cancel while its original parent Run/current selection/root work remain valid. That narrow path preserves suppressed delivery and includes only a status-only settlement source; ordinary suppressed Jobs, root stop/delete and rewound context remain ineligible. The separate requiredDiagnostic path accepts only an exact outcome_unknown fact as one status-only low-trust diagnosis source: it leaves delivery unchanged, is excluded from Execution.resultAcceptance and never satisfies the obligation. Original command IDs/revisions make both retries idempotent. Runtime does not route required unknown facts through ordinary full-body automatic delivery. Real result-requirements Store tests cover wrong Store/context/root stop and replay without writes; actual Task Core tests distinguish known cancelled settlement from unknown diagnostics.


`forkSession` 是原主体对 root Session 的具名 `session.create` 因果命令。它在同一事务核对 Store、原选择、稳定边界及来源根会话和子会话的活动 Run。省略 boundary 采用当前 selected 高水位，null 为空历史，准确 messageId/seq 采用已选且保持完整 Tool 配对的前缀。大 Model 输出通过持久 toolCallCount 与真实 Tool execution/message 来源核实配对，不从正文预览猜调用。新 root Session 没有原 Run/Execution、owner、审批、grant 或 pending delivery。没有内部 namespacePlan 的直接 Store 调用保持默认省略，回执 omittedExtensionState:true；Runtime 则按可信宿主登记的 copy/rebuild/omit 规则准备完整 namespaceReport，未登记的实际记录默认 omit。标记如实反映报告中是否有省略，没有来源记录时报告为空、omittedExtensionState:false。通用生命周期及原子派生见 [Fork owner](../../../extensions/fork/README.md)，不据此声明所有业务 namespace 已有规则。

多次 Fork 使用直接来源会话的已选历史和本地切点。每一代的 `rootSessionId` 等于自己的 ID，`parentSessionId` 为空。创建回执记录直接来源，历史消息和附件保留经核实的原始出处。各会话的后续写入、选择变化和删除按各自根身份生效。

`checkedForkHistoryCut` 在 namespace 读取和最终写事务中应用同一个运行状态条件。来源主会话或任意后代有 `run.is_active=1` 时拒绝所有切点。其他执行状态参与各自来源核验。后台 Job、待处理命令与历史未知结果不会阻止 Fork。Rewind、文件恢复及其他操作各自核验执行组。 [活动主轮与未知 Job](../../../../test/isolated/context/fork.test.ts) · [活动子轮与后台 Job](../../../../test/isolated/context/store.test.ts)

所有入口的 Fork 都写[历史封存](../fork-history.ts)。`desktop` 携带初始模型／思考档位。事务从来源根的有效模式初始化分支自己的模式记录，并在创建回执记录 `settings`（模型／思考档位、模式、模式来源和来源 revision）。只有原 Run 的全部消息按序号和原消息 ID 进入分支时，才封存该轮次。来源会话自己的 Run 封存到 `run.finished` 游标，祖先 Run 沿用父分支已经封存的上界。分支累计用量、活动 View、待投递操作、审批和 grant 仍按各自根会话。

新记录使用自描述 v1 `{format:'kite.fork-history',version:1,cutSeq,sources,...}`，最多 256 个来源 Run 和 64 KiB，超限使创建事务回滚。旧格式的 Fork 来源记录明确拒绝。

轨迹按本会话及每个封存来源会话的索引范围读取，每个事件再核对所属 Run 和该轮次的封存上界。首页摘要核对继承事件的原 Store、Session、Run 和游标。对应出处无法核实时，已核实的其他事件保持可读，覆盖状态显示未知。原始会话导出保留快照和 Fork 来源字段，轨迹包同时保留事件和各页报告的完整性。[真实 SQLite 回归](../../../../test/isolated/context/fork-history.test.ts)覆盖错误运行出处、旧选区损坏后恢复以及分页前后一致。

边界带 `before: true` 时，Store 核验同一条已选消息，采用其序号减一作为上界。消息、已纳入结果、压缩记录及扩展状态准备共用这个上界和配对校验，原普通包含式边界继续适用于完整消息切点。

编辑重发在原会话受理 `run.start` 后，只有创建 Run 和保存替代用户消息的写事务才发布切换。该事务复核待应用输入的原选择和高水位，使用 [历史谱系](../context-lineage.ts) 恢复切点时已生效的摘要或重置。准备失败和替代消息写入失败都不会发布切换。新 Run 的选择证明绑定原受理命令和同事务的切点命令。 [提交边界取舍](../../../../../../.agents/notes/implemented/architecture/2026-12-08-conversation-edit-commit-boundary.md)

复制的历史消息保存 SQL 私有原 message 链，Store 从原创建命令和相同主体核实每个链接、Part 和来源；调用者 JSON 或已知 hash 不能授予跨 Session 读取。Core 在新的明确 Run 中以此证明读取原 Artifact 完整正文，原 scope/Store/subject/Execution 保持不变，不重新绑定 blob 引用或执行原操作。已选且已消费/explicit 的结果仅复制不可变来源引用；未接纳的结果不会自动出现。重复 Fork 返回原回执，selection/边界或 title 改变拒绝。未来 Part 格式按原样保留可读历史，但新的 Model 输入拒绝 fork_content_unsupported，不能把未知格式转换成可执行资格。

[fork.test.ts](../../../../test/isolated/context/fork.test.ts) 使用真实临时 SQLite/Core 和固定 Model，覆盖原正文进入下一次输入、精确配对、原 namespace 省略、真实触发器整体回滚、同 ID 零新事件、原 scope 授权、readonly 重开零 Model/效果、已知失败结果的唯一低信任来源、空/已排除边界、未来格式和实际未知 Job/活动组拒绝。Session rename/delete 由独立管理模块负责；扩展 copy/rebuild 的可信登记和原子派生见 [lifecycle owner](../../../extensions/fork/README.md)。

[压缩 owner](compression.README.md) 维护单选纯算法 slot、同 Loop 的真实 Model 摘要、原范围/Artifact 来源、原子发布与窗口预检 reset；它保留历史及 selection，查询不触发收费。


`readOriginalRunSelection({expectedStoreId, sessionId, subjectId, runId})` 是可信宿主的只读观察，不是 HTTP 或普通 Extension ReadContext 权限。实际原 Run 的 immutable selection pin 和原 Command 的主体、Session、origin Store、input pin 必须相等；当前观察仍核 expectedStoreId，离线恢复保留原 origin，不把历史来源重标为新 Store。

观察返回 `{selection, highWaterSeq}`。selection 来自同 Session 的实际 selection snapshot，核对原 context.select/Fork producer 的请求摘要、闭合回执、边界与 ranges；highWaterSeq 是本次短读事务的 Session 分配水位，不声称冻结旧 Message 正文。历史正文仍由宿主按原 trigger 上界与当前所选分支资格分别验证。producer 曾生成但 snapshot 缺失、未来游标、foreign scope、破坏的 pin/receipt 均拒绝，不用当前选择猜旧选择。

当前 Fork 的创建回执还包含初始权限模式及来源，桌面请求可携带模型设置。读取原选区时与创建端共用桌面设置校验，权限模式及来源只接受协议规定的字符串，并核对设置字段并比对请求中的模型与推理力度，旧回执仍按原结构验证。设置仅记录创建时的选择，历史图片重新检查仍要求原选区和原始来源证明。见[原选区回归](../../../../test/isolated/storage/original-run-selection.test.ts)和[历史图片回归](../../../../test/isolated/artifacts/selected-image-source.test.ts)。

初始 root selection 没有 snapshot；只有原 session.create、原 Run/Command pin 与该 Session 首次 context.select 的实际前序关系能证明 implicit tail0/ranges[]。Fork 初始 selection 必须有实际 Fork receipt 和同 Session snapshot。递归原 selection 证明最多 64 层、1 MiB snapshot metadata、每个 ranges 最多 256；按精确 producer 查询，不设置累计 Session 历史数量额度。方法不写事件、不取得 owner、不启动 Model 或执行工作。

[original-run-selection.test.ts](../../../../test/isolated/storage/original-run-selection.test.ts) 使用实际 SQLite/Worker，验证初始与全保留 select 的历史 pin、Fork 初始 snapshot 缺失、破坏 producer/未来数据/foreign scope，以及真实离线 A→B restore 后 readonly 原身份和零读取游标变化；它不替代默认 Files 恢复端到端资格。


## 普通协作结果的工作范围

普通 `agent_completion` 的 `applyJobReport` 复用同一 consume 事务，按准确 carrier、原执行因果与接收 Run 保存独立 `result_ref` 和 ack；后续普通父 Run 可以采用原 child 的多份结果，Source 不要求 receiver Run.origin 等于各自 report。Runtime 组装普通 Model 时展开当前 selection／upperSeq 内已接纳的完整结果来源，不按技术 rootWork 隔离同 Session 的历史。历史可读不等于重新接纳或恢复旧操作；新结果交付仍核原 Store、主体、selection、result revision 及适用的 after-turn 授权，不能从正文或已有 Source 推定新的派发许可。显式 Include 与已验证 Fork 继续保留准确出处和封存边界。

[普通继续热冷配置](../../../../test/isolated/business/task/collaboration-config-continuation.test.ts)核当前明确配置／权限、原公开 Command 与新 Run 的准确关系，以及旧 Run 不被重开；[多结果通知](../../../../test/isolated/business/task/collaboration-notifications.test.ts)核 C1/C2 同 R 的独立 Source 和 actual prepared 输入。邮件携带问题只关联该 Source，不宣称邮件 received/prepared；范围由[父子闭环](../../../../test/isolated/business/task/question-loop.test.ts)核实。

Model 投影只调整配对呈现：同一 assistant call batch 的准确 Tool results 按原调用顺序紧接 assistant，后来的用户/结果 Source 保持彼此原顺序排在其后。SQL 原始 seq 与完整历史不改写；[Service 单槽计划回归](../../../../../../apps/service/test/isolated/default-after-turn.test.ts)验证实际SDK在更新计划期间接纳child结果后，下一Model的精确call/result配对及完整低信任Source。
