# Additional input Store owner

`input.steer` 的可选 `queuedInputCommandId` 是精确原 pending `input.follow_up` 的显式转换：Store 同事务核原 Store／Session／subject、前驱／selection、完整正文及附件；准入允许省略选择或只携带普通发送的闭合 builtin.planning revision 标记。明确 Plan、其他扩展输入和 Skill 选择须沿原 follow-up 处理。撤下队列项与保存新 steer 在同一事务提交。重复的新 ID 回原回执。若正常结束事务先提交，原 follow-up 按原顺序继续派发。Native 复用原五类 caller journal，回执丢失仅查询新 steer 的准确 ID。

Closed public command kinds are `input.steer` and `input.follow_up`. Steer requires text or valid image/file attachments, exact targetRunId and current contextSelectionId. Follow-up requires text or valid image/file attachments, exact afterRunId (null only without a current Run), current contextSelectionId and optional modelId/reasoningEffort. Inputs belong to the public root Session; original subject is checked from the actual Session creator and steer Run command. Child public input is rejected rather than granting a second group authority. Bodies reject unexpected keys; each nonblank content is bounded at 1 MiB and never silently truncated. There is no old eight-input queue threshold.

Admission preserves command ID, request digest and server sequence. Steer inherits its original Run rootWorkCommandId/seq and cannot drift to a newer Run. The public follow-up remains the immutable input command and creates its own ordinary Run; local cancellation of the preceding Run does not expand to that new intent, while root full stop covers its accepted sequence. expectedStoreId precedes idempotency. Exact contextSelection is checked both at admission and application, and never replaced with the current branch during a late retry.

公共输入保留原文与有效 `images/files` 元数据；纯附件也可构成普通输入。附件名称、路径和正文只作为低信任资料，不能产生停止、批准或权限。模型历史按准确图片引用读取原字节，文件引用只追加低权限资料说明，不改写持久正文。首条命名沿普通业务生命周期保存原文兜底，与输入分类无关。[图片回归](../../../../test/isolated/artifacts/input-images.test.ts)核原请求、实际 Model 输入及附件名称不施控。

follow-up 保存可信宿主的完整 Run configuration，与 root `startRun` 一致，不对配置副本单独施加 1 MiB 上限；公开输入正文与 Worker 队列背压仍遵守各自限制。重复应用已 applied 的原 Command 返回同一回执和 Run，不覆盖原配置。非 Workflow SQLite 测试覆盖超过 1 MiB 的配置、准确尾部和冷重开读取。

`applyInput` is an owner-only short transaction, not a Loop. Steer appends one user message to its original active Run, preserves sourceIds/originCommandId/inputKind/contextSelectionId, and saves an applied receipt. 用户引导在当前前台 Tool 批次全部收尾后应用；普通 planned Tool 或任一 dispatching/running Tool 使 Store 返回 `input_tools_pending`，不取消调用或审批。唯一完成治理例外要求同一原 Run、可信持久来源 `decision_source_json.kind=completion_decision`、`state=planned` 且 `dispatched=0`；旧调用退休、旧卡取消和引导应用在同一事务提交。缺失／未知来源和 Tool 参数自报不获得资格，其他活动 Tool 也不能被该例外掩盖。完成治理退休沿原低信任 `execution_result` user 消息格式，不生成没有 assistant 调用的 tool 回执。未派发 Model 仍按原恢复证明退休。已派发请求保留真实派发事实。显式 `result.include` 保留自己的旧决定失效与配对结果合同，不因普通引导改变权限。 A waiting Run returns to running only when no other unresolved Interaction remains. Return supersededExecutionIds is bounded at 4096.

[控制观察](../../../runtime/commands.ts)和普通模型的成功结算事务共用 [steeredRunPredicate](../pending-input-queue.ts)。只有当前根会话、Store、活动 Run 和选择匹配的已接纳引导才能触发中断。观察回调绑定具体请求，取消只传给该次本地模型流。支持原生引导的宿主可临时保留同一步骤的推理连接。只有按顺序应用输入并重新通过派发检查后，才可向该连接追加新引导。收到工具调用、服务商可能执行搜索、图片专用请求、压缩和溢出恢复不参与。被替代的模型以 `cancelled` 和 `model_interrupted_by_steer` 结算后，原 Run 读取新输入并重新请求。原输出可审计，公开会话查询过滤对应的未完成片段，增量读取经 `message.updated` 返回 `removedIds`。其他中断保留原有显示。

Follow-up application waits for its exact predecessor to become inactive and for the Session to have no foreground Run. An ordinary follow-up creates one new Run, message and original Command receipt atomically. For internal answer deliveries already queued by the same ask_user call, the first activation can consume consecutive siblings with the same subject, Store, Session, selection and predecessor. Each answer retains its own message and applied receipt. The transaction never waits for a missing answer or skips another queued input. Retries return the same history. Applied steer retries likewise return the original Run/message even after that Run finished, without copying input into a later Run. startRun only accepts run.start and cannot bypass follow-up conditions or overtake an earlier queued follow-up. Earlier noncancelled inputs apply in server order.

[异步回答](../async-questions.ts)在同一事务保存原回答和投递命令。保存回执的 `deliveryTargetRunId` 表示引导所指的活动 Run，普通续答为 `null`。历史读取通过原回答命令、提问工具执行、已应用的投递回执和实际消息核对 `answerDeliveryKind`。同批续答可以共用一个 Run，不能只根据消息在轮次里的位置推断类型。缺少对应关系时省略展示字段。回答正文及来源保持原值。

`markDispatching` 对原模型前台批次 Tool 允许 accepted steer 保持排队，不把引导当派发拒绝；真实授权、交互、取消和来源门禁继续核对。完成治理 Tool 则复用 Model 的输入门禁，在最终派发事务拒绝未消费的定向引导，防止批准之后的新输入漏过最后检查。若派发先提交，Runtime 将 `input_tools_pending` 视作暂缓消费，保留原输入顺序，等待真实调用结算；不拒绝引导，也不重放旧效果。Model 派发与 completed `finishRun` 仍拒绝未消费的定向引导，Core 必须先应用／拒绝该输入、重读消息后继续。 Admission after completed finish rejects the original target and preserves the client's opportunity to keep its draft. The Store does not claim that message application means a Model incorporated it; actual Model execution source IDs prove that fact.

完成调用在资源等待中仍使用同一输入检查点与 freshness，不需要先取得资源才退休。旧卡如果已接纳 `same_command`，退休事务同时只撤销该卡派生的 grant 并推进权限 epoch，避免取消卡留下无法验证的活动授权；原答案与已接纳 revision 保留，未接纳的旧卡仍为 null。准确 scope 和批准证明归[授权 owner](../permission-grants.README.md)。

Runtime 的统一接收检查点同时汇合本轮用户输入和 Agent 邮箱。用户输入保留原入口和顺序，在完整前台工具批次之后进入下一次模型请求；普通 Agent 消息和最终结果只作为低信任资料接收，不能获得用户引导或审批权限。最终派发和完成门禁共用邮箱 pending 判定，核本轮可接收的 typed result；未来轮的用户排队输入不阻止本轮读取子结果。完整事务与旧协议兼容归[统一消息接收](../../README.md#统一消息接收)。

Cancelling an accepted input rejects it as cancelled_before_apply and produces zero messages/Run. Cancelling the exact original Run also closes its registered steer inputs without cancelling independent follow-up work. Application rejects stopped targets, changed context, wrong Store/subject/generation and cancelled commands; Core explicitly rejects stale accepted commands so they cannot spin pending. Pure listPendingInputs uses a consistent snapshot and bounded lossless sequence keyset; it does not consume or rewrite state.

Real SQLite tests in test/isolated/storage/inputs.test.ts cover twelve steer commands, ordering/pagination, pairing and untouched dispatched requests, live question preservation, cancel-before-apply, finish/admission races and no target drift, two queued follow-ups/foreground uniqueness and no startRun bypass, original context/subject/Store/owner/child scope, actual message transaction faults, new-Run rollback, INT64 sequence exhaustion and readonly >2^53 keysets. No user profiles, compatibility migration, workflow tables or model calls are introduced by this leaf.

Private Agent input admission is a separate owner-only finite path. The actual dispatched sender Tool, namespace, subject, original Store and exact direct-child carrier are derived from stored facts. `acceptAgentInput` seals sender/carrier columns for steer; public child acceptCommand remains root-only. `ensureAgentFollowUp` reuses the original child Session without changing its creation command, creates a new carrier and new input.follow_up command, and binds exact predecessor Run/context/configuration/source. Activation applies that input in the same transaction only after the predecessor is terminal and the Session has no active Run. Final cancellation/owner/source checks remain authoritative; cold reads never start work. A carrier ending before activation settles its accepted child command instead of leaving an invisible pending input.

Public Runtime `listPendingInputs` checks the expected Store and rejects child Sessions with group_root_required. The trusted child Loop reads Store pending inputs directly and only sees sealed Agent-origin commands. The internal child read needed for safe checkpoints does not expand the public additional-input surface; child execution/history projections remain independently readable.

活动显式结果选入复用同一输入 checkpoint：`result.include` 封准确原 Run/selection/result revision，owner-only `applyInput(kind=result_include)` 按 steer 顺序保存一条明确选入意图和低信任来源引用。列表的 steer 过滤同时观察这些定向意图；公共 child 输入仍拒绝。pending 引用不形成新的选入或接纳；应用、planned Tool 配对终态、审批收束和回执同事务。复用已有来源也须经过该检查点，并证明原来源仍在当前所选范围；应用消息的发布序号决定新的显式读取资格，不修改原来源和自动接纳事实。精确 Run 取消覆盖它，未应用的单独取消不产生来源，已应用选入保留为历史，不触碰原 Tool/Job。


Public root run.start and input.follow_up accept the optional string enum reasoningEffort: none|minimal|low|medium|high|xhigh|max. It remains part of the original immutable Command request and canonical digest. Steer rejects both model and effort choices; it never changes the original Run configuration. Core validates this closed intent without knowing Provider support; Service freezes supported effective settings before a new Run. [Actual HTTP selection tests](../../../../../../apps/service/test/isolated/run-model-selection.test.ts) verify original Command, wire and recovery configuration.

## 真实输入与工作选择

普通 `run.start` 与追加输入一样，在原消息事务内保存准确 `originCommandId`，并保留 `sourceIds`。公开历史及冷读直接返回原提交身份，客户端不必等待独立 Run View 才能接管投递占位；不按正文去重，不修改已有历史或增加业务执行。真实输入回归见[Store 输入测试](../../../../test/isolated/storage/inputs.test.ts)。

普通输入直接沿原 `run.start/input.steer/input.follow_up` → 普通 Run/Message → Model/Tool 执行链。Runtime 不生成 `human.input`、`human.input.decision` 或无工具解释轮，也不按正文做 pause/stop/continue/replace 的预处理。引导使用原活动 Run，排队输入等前驱终态后单独应用；相同正文的新 Command 不去重，单个 Command 重试只返回原回执。[真实 Runtime 回归](../../../../test/isolated/business/task/human-work-runtime.test.ts)核请求次数、SQL 记录、输入顺序、队列撤回与冷读取。

rootWork ID/seq 是准确执行因果，不作为普通会话新消息的自然语言归属。当前授权父 Tool 可管理已有直接 child；child 的 queued 引导仍绑定该 child 原 carrier 的因果，而源 Tool 保准确当前父执行。新轮次采用当前显式模型配置，旧 Run、旧工具和未知效果不因正文“继续”而恢复。

`agent_completion` 进入同一父 Session 的当前活动 Run 时保原 carrier rootWork、result revision 和 Source；目标 Run 可以属于后续普通输入。Source/consume/ack 的准确目标和同 Store/selection 证明必须全部成立。idle 接收者不能抢先于已经受理的普通输入；活动接收不被排队用户消息阻塞。[报告事务回归](../../../../test/isolated/business/task/collaboration-report-transactions.test.ts)核 SQL 故障、丢响应与队列优先。

当前 Store 只接受直接输入。预检、打开和备份检查拒绝遗留输入、解释决定或由其衍生的报告资格与续轮。已存在的原文件保留。[预检回归](../../../../test/isolated/storage/preflight.test.ts)覆盖只读、写入和原文件完整性。[输入来源验证](../compression-inputs.ts)沿原命令、Run、主体与消息核对，重复正文可作为独立消息保存。
