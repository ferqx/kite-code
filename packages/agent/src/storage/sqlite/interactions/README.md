# Interaction Store owner

会话内原卡选择、精准 scope、单次批准区别与清除线性化由 [permission-grants owner](../permission-grants.README.md) 维护；计划审核和问题仍只提供信息，不建立工具 grant。

`requestInteraction` 在真实 Execution/attempt 上保存唯一权威请求。Session/Run、原主体、展示根和 ancestry 从实际执行组关系派生，调用者不能声明父会话或内部权限。定义、完整最终 inputDigest、policyRevision、原 source 与完整必要 refs 封存；approval 通常是 planned 阶段的派发批准或可信 owner 的单次执行确认；question 与 plan_review 是真实 dispatching/running 执行发起的信息请求，不能由尚未派发的 Tool 冒充已运行请求。请求 JSON 单份最多 32 KiB、2048 节点/16 层；一个展示根最多 64 pending 请求。Run 可在同事务进入 waiting_interaction。

唯一允许 running 阶段申请 approval 的路径是[原 Shell Job 的恢复](../../../execution-runtime/recovery-approval.ts)。[交互事务](../interaction-operations.ts)核准当前 Job、活动恢复记录、绑定摘要、原命令、输出序号和完整单次选项。首次派发保持不变。[恢复事务](../shell-review.ts)再核同一批准和原授权，从 pending 单次进入 approve_once。拒绝、取消和过期均不重跑。无可复用 grant，历史记录不提供启动权。

`answerInteraction` 仅接受准确 presentation 根、interactionId/revision 与原主体。公共 child 入口拒绝；一张子审批卡就是原 Interaction 的投影，没有第二个批准状态。expectedStoreId 在查重前核实。答案与 applied Command 回执和父/子事件同事务提交，同 ID/答案幂等，不同答案冲突。取消先提交时，迟到答案可保存为历史 cancelled 决定，但不能接纳或派发。答案回执仅表示 answer_saved。

[恢复核验](../recovery-audit-validation.ts)与创建共用原申请摘要和执行绑定。[会话授权](../task-read-group.ts)按原执行和授权范围还原宿主展示前的选项。派生单次批准须匹配由来源卡和目标卡共同确定的命令。对声称由用户单次批准的卡，只有原会话的授权记录和完整命令身份都吻合时，才能判定派生来源缺失。客户端自定义命令名称本身不决定批准来源。

Tool 或 Job 在 `planned` 且未派发时结算为取消，结算事务同时关闭原执行、尝试与输入绑定的未答审批，递增修订号并通知展示根。Shell Job 没有独立 Run ID，不能依赖父轮取消来关闭审批。写连接初始化时沿恢复索引核实旧库中已取消且从未派发的这类 Job，补齐遗漏的原审批取消。只读连接不修复数据。已答记录、其他执行及异步问题不受影响。

权限变更已使原 Tool 以 `permission_control_changed` 结束，且已证明尚未派发、未进入 adapter 时，完成事务同时取消该 Tool 与 attempt 绑定的原待批 Interaction，增加其 revision 并通知原会话与展示根。原绑定有已保存答案或其他工具的待批卡时，各自保持原记录。

计划答复可用 `asUserMessage: true` 将已有 `feedback` 同时作为原会话的用户消息。原文沿同一答复事务保存，消息归原 Run，`inputKind` 为 `interaction.answer`。sourceIds 记录原答复 Command 与原审阅 Execution。仅首次保存且原卡仍接纳答复时产生一条消息。拒绝、取消后到达的答复与幂等读取沿原事实处理。模型继续沿原工具批次排序，在工具结果之后读到已保存的用户消息。

`acceptInteractionDecision` 使用真正 root owner，核实原 Execution/attempt、owner generation、原 Store、适用取消/删除边界、来源 freshness 和当前必要记录来源/revision。仅 approval 要求 dispatch 阶段必要 evaluator 的 satisfied/waived；question 与 plan_review 不要求尚待批准的计划已满足，允许 requirements:[]，但仍核实封存 refs 与当前记录 revision/origin 未变。接纳标记是同一 Interaction 的 acceptedDecisionRevision；重复接纳无新增事件。仅 approval 决定在原 Execution 绑定该引用；同一已批准 Tool 可再请求信息，不覆盖已有 approvalBinding。Run 的全部待办已接纳后才能从 waiting_interaction 回 running。父前台正常完成不撤销既有 detached child。

`markDispatching` 对普通审批绑定的 Execution 强制核实该 Interaction 当前 answered、准确 accepted revision、approve 决定、原 definition/input/source/refs 与 authorization.revision 等于封存 policyRevision。单独 allowed:true 无法绕过请求，旧答案不能复制给新参数/attempt。question 与 plan_review 都只提供信息，不建立授权 binding；它们的 accepted ID 不能传给 markDispatching 当作另一执行的许可。计划 approve/deny/revise 与反馈是原业务记录的输入，由业务 evaluator 按准确计划版本和摘要保存，答案不携带权限 mode，也不能替代 HostPolicy 或必要完成条件。Core 仍负责当前权限判断、工具执行和真实结果；Store 不另建 Workflow Loop。

信息请求将完整请求时 `informationPermission` 原字节封存于原 Interaction。回答后 Core 仅重新计算原 Execution 的当前权限；硬拒绝不接纳，allowed／需 approval／需 check 都只说明可接纳信息，不执行 reviewer，也不为下一效果续签权限。`acceptInteractionDecision` 同时核原 stamp 未被替换，并用独立 `currentInformationPermission.controlReads` 在当前事务做 CAS；不比较等待前后的 stamp 相等。仅 `information_permission_control_changed` 可触发最多三次即刻重新观察和接纳同一已保存答案，不重投问题、二次人答、调用模型或固定等待；原身份、source、requiredRefs、版本、取消或其他错误仍立即失败。接纳不新增授权 binding，不覆盖此前准确 Tool 的批准。[信息权限回归](../../../../test/isolated/execution/information-permissions.test.ts)与[Store 安全回归](../../../../test/isolated/storage/execution-safety.test.ts)维护该边界。

可信 owner 的单次执行确认是另一条 approval 路径。Core 在申请执行资源前按实际注册行为封存 owner capability／contract／configuration、准确 Execution／attempt／inputDigest、确认 requestDigest 及至多16个有唯一 key 的封闭 Job 步骤；只提供 once 选项，不产生 scope grant。当前硬拒绝保留，每个需批准／检查的策略须明确支持消费该 owner 确认；普通 callback、question／plan_review receipt 或模型结果不能声明这项资格。祖先仍持有资源时立即报 `execution_confirmation_resources_held`；普通信息请求持有执行槽、serial 或继承资源时立即报 `interaction_execution_resource_held`，不暂停活跃 lease 等人答。

Core 先取得当前权限决定和原 Execution，硬拒绝不调用 owner 准备声明。原卡批准后，同一活跃 Execution 只保留其原确认 proof；资源排队后的模式刷新保留该人答事实，清除旧审核／权限缓存，再独立核当前策略，不重做声明、不重弹卡或重入 reviewer。原调用 proof 必须回到原卡并保留准确 interactionId／decisionRevision；封闭 Job 的 stepKey proof 不能冒充自身的 Interaction 绑定。执行收尾仍清除原内存事实。

最终派发由 `verifyExecutionConfirmation` 核原 approval 卡、accepted revision／once 答案、完整 binding、真实注册 owner、原定义／输入／attempt、Store／Session／root work／owner generation、source 及必要 refs。直接封闭 Job 还须证明父执行已派发且处于 `dispatching/running/succeeded`、同主体与准确 `operation.job`、附着取消、原 key／定义／完整输入，且相同步骤没有其他已派发执行；准确已登记的封闭 Job 排队后可在父成功时继续派发，父失败、取消或未知不取得此资格。同一原调用的幂等读取不增加第二次派发。错 key、参数漂移、额外或 detached Job、重复步骤、兄弟调用、后来 Run 和其他 scope 均不借此放行。没有 `executionConfirmation` proof 时仍走原审批核验，带确认的原卡不能降成普通 approval 证明；其余派发权限／来源／控制与必要条件检查保持。[执行确认回归](../../../../test/isolated/execution/execution-confirmation.test.ts)覆盖当前声明与 SQL 反例；这些文件的存在不代表已取得真实模型或客户端验收资格。

确认 binding 的 `requestDigest` 同时约束实际展示的 `policy.confirmation`，不能仅保留 binding 标记而更换正文。inline 正文由 Gate 与最终 SQL 各自计算摘要；完整 Artifact 正文沿原 scope／注册／完整 hash／UTF-8／JSON 读取核验后再核确认正文，SQL 独立核该原封装的不可变登记元数据，不在事务内读文件。可信 Store 边界故障注入分别核 inline／Artifact 篡改零效果，并在 Gate 观察被遮蔽的反例中核最终 SQL 仍拒绝；这证明独立守卫的必要性，不代表普通扩展可写 Store。

question 可带 `request.schema`，其有限 JSON schema 支持 type/properties/required/additionalProperties/items/enum/const、oneOf/anyOf、数值及长度/数组上下界、title/description，最多 256 schema 节点/12 层。`uniqueItems: true` 仅允许在 `items.type` 为 `string` 且 `maxItems` 为 1–32 的有界数组上，供多选答案核对原 ID 的唯一性。组合须为非空数组，每个分支计入同一预算并递归核对白名单。Ajv 分别执行恰好一项或至少一项匹配，const/enum 始终验证原值。pattern 仅接受准确 `\\S`，用于默认普通问题的非空白字符串约束，在保存前拒绝空白并保持原卡 pending/revision。$ref、其他 pattern、format、allOf 和未知关键字仍拒绝，避免外部 I/O 和无界正则。答案短事务按原 schema 检验。所有答案最多 32 KiB。plan_review 可带有界 feedback。无 schema 的问题答案保持 bounded JSON。

Ajv 使用 `ownProperties:true`，必填与属性校验只读取实际 JSON 自身字段，继承的 constructor/toString 不满足 required；明确自身同名字段仍按原值检验。当前 Ajv 编译器排除 properties 中的 `__proto__`，因此 schema 准入明确拒绝该自身属性和 required 中的同名键，包括组合分支内的声明；不能发布一张缺字段会通过、真实字段反而无法回答的卡。此有限拒绝与选项组合的取舍见[普通问题原 schema 与答案](../../../../../../.agents/notes/implemented/architecture/2026-10-06-original-question-schema-forms.md)。

get/listInteractions 纯查询、同快照、有界 ID keyset，真实 child 和准确展示 root 可读取同一事实。分页不会将整个 group 历史塞入事件。普通重开不自动执行；Worker 丢失后已保存答案可读，显式 recovery 仍按原恢复承诺收束未派发调用并 fence，不能借批准自动接管。恢复/取消保留原 answer/source/input。

原只读查询可明确选择 `origin:'all'`，读取该 Store 实际保存、属于准确来源 Session 或 presentation root 的恢复历史；默认 `origin:'current'` 仍只返回当前 Store 的卡，当前待回答观察保持原资格。`expectedStoreId` 始终核当前准入，返回 `originStoreId` 保原出处；不查 Fork／Include 来源后来的 Interaction，也不把原批准、答案或附件读取升级为新 Store 的执行权。get 和 list 都核同一读事务及 Session，all 保原 keyset、页上限和 snapshotCursor；SQL baseline、写入与接纳守卫不变。离线恢复原本将旧 pending 卡标为 cancelled，历史展示该真实取消状态，并保原请求与已保存决定。

[真实恢复 HTTP／Client／Main 回归](../../../../../../tests/isolated/unified-agent/client-interactions.test.ts)核问题、计划反馈、child 审批、取消与完整原审批附件，首次及冷只读保原 Store／请求／答案／accepted revision；当前查询空、旧卡回答拒绝、Fork 不补后来来源记录、完整元数据／hash／EOF和零新水位／Model 分别核对。客户端实际窗口资格归 [Native owner](../../../../../../apps/desktop/docs/session-controls.md#原交互记录只读历史)。

真实 SQLite tests 位于 test/isolated/storage/interactions.test.ts，覆盖双卡分页、根投影/child direct answer 拒绝、父先完成 detached child、同答案命令幂等、request/answer 触发器回滚、cancel-before-answer、Worker 重开与恢复 fencing、参数/来源/policy/计划变化、必要 refs 缺评估与 stale revision、信息请求在未满足必要计划时仍可接纳但最终派发/完成保持拒绝、信息接纳不覆盖已批准 Tool 绑定、计划信息迟到取消历史、question schema、INT64 revision overflow 整体回滚和接纳重试零事件。此叶子不访问旧用户数据，不调用模型或执行工具。

完整人工审批的原展示请求超过卡片的 32 KiB、2048 节点或 16 层预算时，可信 Core sealer 将完整 `{policy,options,definitionId,definitionVersion,input}`（owner 执行确认另保留原 `executionConfirmation` binding）canonical JSON 发布为原 Execution scope 的不可变 Artifact。卡片保留定义、原 inputDigest、原冻结选项和完整正文摘要，并复用已有 `policy.review:{kind:'artifact',complete:true,reference}` 公共附件协议；不是正文前缀或另一种批准。每个原 Execution 的附件 ID 独立，同内容不会借另一 Execution 的引用取得读取资格。原 Execution.input、Interaction.inputDigest、policy revision、source、required refs、答案命令和 accepted revision 保持原身份。

可信 private verifier 在实际接纳和最终授权路径核原 Artifact 登记、scope、完整 hash/size、严格 UTF-8/JSON 和当前准确 input/定义/人工 policy；同 revision 更换人工 policy 也不能复用旧正文。读取或完整性失败零 adapter 效果；原卡预算和有限 SQL/Worker 传输保持，未配置 Artifact 的宿主明确不可提供这条大正文路径。批准后仍由原 Interaction/权限/来源/必要条件的最终事务判定派发，附件全文与普通人类信息回答都不扩大执行权限。

[完整人工卡测试](../../../../test/isolated/execution/approval-body.test.ts)使用真实 SQLite、原 scope Artifact 与固定 Model，核超过 240 KiB 的原 input、70 KiB policy 的完整末尾、独立重复调用附件、准确原卡回答、同 revision policy 漂移及正文损坏零效果。实际客户端复用完整附件读取协议，其各自展示/回答资格由客户端 owner 记录；这些 Core 断言不代表三平台或完整 V1.3 资格。

Auto 检查回退人工的完整公开请求使用 `policy.check` 和独立 `authorization-check-request-` 引用。准确原 Interaction/request digest、原 target/attempt/input/source/policy、当前 `authorization.check` 的完整 requestBody 与 Artifact 登记、scope、hash 在原链核实。保留的 `model-body-` 公共附件资格验证也只消费新版检查 proof，不读取旧 child 审核回执。它只开放真实原卡的公开请求，不放行 Model 输入、来源、元数据或输出；pending、已答与取消历史读取均不执行接纳或恢复。具体正文与真实冷 HTTP／改绑拒绝证据见[Model 正文 owner](../../../model-body/README.md)。

根会话普通内置 `ask_user` 发布卡时保存准确的 Session、原 Run、Tool 及原模型决策，工具返回只确认发出。新版异步卡（`information-async-question-2`）在原轮自然完成后仍可答，不阻止轮次完成，也不计为会话阻塞。同一调用的新多题由单个写事务发布，每条独立卡仍使用原问题与回答合同。接受前核实原成功 Tool 回执绑定同一个题号和交互 ID。旧卡不迁移，子 Agent、插件、计划审查和权限审批保留原合同。

首次有效的非空回答在保存原 Interaction 和答复回执的事务内分派唯一一条输入：有活动轮次用现有 `input.steer`，否则用同一会话的 `input.follow_up`。采纳输入时核原答复、Tool 的成功发布回执和原卡身份，写入一条 `interaction.answer` 消息并记录 accepted revision。答案和写入引用原输入与原执行；重复提交不启动第二条输入。仅已提交的引导继续使用现有输入顺序和安全边界，不使未答卡成为派发或完成条件。显式停止的原轮不会因旧卡答复重新运行；正常完成的原轮也不重放。新异步卡的 null 跳过在该事务直接记录 accepted revision，不创建输入或唤起 Run。问题与答复不是权限批准。
