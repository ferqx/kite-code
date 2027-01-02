# Client

查询会话执行根时，可信客户端可以携带原 `executionId`。指定执行时只接受原工作区和会话内可核实的目录，失败时不能改用当前项目路径。省略该字段仍查询当前执行根。

Desktop、TUI 和 CLI 按工具绑定和范围识别单一的网站或应用选项，提交原范围 ID。网站的打开和导航按同一来源的授权摘要合并，应用按同一应用授权摘要合并。不同路径或操作参数不拆卡，独立操作确认不参与。旧卡同时带单次和已核实范围时也只展示授权目标及拒绝。网站选项必须同时绑定打开与导航。无论原顺序如何，旧全站选项都不会显示或提交。

三端传入原交互校验 MCP 选项。服务或工具身份冲突时不提供批准；活动连接的签发执行、根会话或查询注册不符时不能选择该复用项。显示名称的缩短和空白规整不参与身份比较。

[审批选项](src/approval-options.ts)从已冻结的宿主策略读取 MCP 服务和操作名。解析父子交集时要求各方名称一致。工具参数、远端描述和模型文本不能提供审批身份。连接与查询使用服务冻结的原选项。已核实的 `builtin.mcp.session-connection` 只显示「允许连接」和拒绝，同一根会话同一服务身份的在途请求合并显示。根会话查看直接子任务签发的连接或共享查询时，[目录校验](src/child-task-read-grant.ts)核对可选字段 `familyRootSessionId`、操作绑定和共同只读证明。客户端按原选项身份和绑定识别后续执行，不依赖显示语言。visibleApprovalCards 只合并确实可共享的待办，优先保留已选中的原卡。不同写入和没有共享范围的请求仍独立显示。授权目录保留原目标。普通工具同样核对根会话、规则、工具与版本绑定。该字段仅用于展示和清除。

[resolveOutputFile](src/client/session-input.ts) 的可选 `slideOrigin` 回调仅供配对桌面请求 PPTX 来源提示。`outputOrigin` 用于打开、定位各格式的交付原件。两者在连接、目标与响应核实后才交付来源提示。回调缺失时沿用普通交付查询，不改变返回对象。来源提示须由宿主结合执行根、会话和文件版本核实。

[文件恢复查回](src/file-recovery-intent.ts)在原命令明确失败或取消、原恢复日志及其执行记录均为空时，可只读核对该命令对应的原 Job。仅当原 Store、会话、根命令、执行、定义、终态与未派发证明全部吻合时结算为失败。没有未派发证据仍按未知处理，不重新申请，也不授权后续会话分支。

[AgentClient.editInline](src/client/core.ts) 只向已连接的本机配对服务请求局部编辑。独立校验 Store、连接代际、取消信号与返回目标，不使用主会话 submit。成功时可从 x-kite-inline-cache 读取成对的缓存命中与输入 Token 数，缺失时不推算。返回值区分纯文字回答、澄清问题和选区变更数组。失败时解析标准 Problem 并保留错误码，让预览区区分无改动、结果无效、超时和模型不可用。

[公开入口](src/index.ts)保留导出。[客户端实例](src/client/core.ts)持有连接上下文。按请求定位[目录与文件](src/client/directory-and-files.ts)、[输入](src/client/session-input.ts)、[历史](src/client/history.ts)、[会话管理](src/client/session-management.ts)或[权限与恢复](src/client/permissions-and-recovery.ts)。

[createWorkspace](src/client/permissions-and-recovery.ts) 在用户主动添加项目时可携带 projectCommandId，首次仅信任项目。内部登记、恢复和后台工作应省略此字段。

[会话目录](src/client/directory-and-files.ts)默认仍按原登记序号分页。Native 可指定工作区和 `order: 'recent'`，按侧栏活动顺序读取，后页返传本页 `upperSeq`、`snapshotCursor` 和 `nextAfterSeq`；此模式的 `seq` 是该快照内的页位置，不是持久登记号。快照变化时从该工作区的新首页重读。也可用 `sessionIds` 精确读取至多 50 个已知会话，SDK 拒绝请求范围外的响应行；Browser 目录不公开这两个选项。

修改传输契约从 [Service schema](../../apps/service/src/http/schema/index.ts) 开始，用[生成器](../../scripts/generate-unified-api.ts)同步类型、校验器和 OpenAPI。验证见[浏览器](test/browser.test.ts)与 [SSE](test/sse.test.ts) 回归。

## 设计稿数据

[`@kite-ai/client/visualize`](src/visualize.ts)提供服务与桌面共用的纯数据校验和模板参数。版本包含对象、直接基稿、可选参考稿和所属轮次。读取通过现有扩展查询，预览中的临时调整不进入用户消息。见[服务回归](../../apps/service/test/isolated/visualize.test.ts)。

## 轨迹读取与离线回放

2026-11-09输出存在性传输／离线补充：`bun test packages/client/test/trajectory-replay.test.ts`整文件8项60断言通过，Client371文件类型检查通过；同源生成一致性检查通过，不代替实际材料或Native过程资格。

`openTrajectory/readTrajectoryEvents`核固定 upper、全 Store 扫描单调性与当前连接身份；空筛选页继续推进。`readTrajectoryEvidence`核精确事件／版本、连续分片／总长／view SHA 并在结束或取消后关闭材料 lease。原 Session Logs 继续承担其有限诊断合同。

[纯 Replay Controller](src/trajectory-replay.ts)只消费已加载的 source，播放／seek 不接 Provider、Tool 或执行权。[离线包](src/trajectory-bundle.ts)按 manifest／sections／材料摘要、路径和预算验证，缓存有界。包的完整性汇总首页以及每一页的覆盖和材料状态，缺失材料不访问 latest。[回归](test/trajectory-replay.test.ts)覆盖离线、迟到读取、固定 upper、新记录提示及损坏／缺前缀。

轨迹工作台的概述／筛选使用完整前缀轻量索引；参数、结果与公开原文继续通过准确 event/ref/contentVersion 的 Evidence 读取。`tool_input` 为原 Tool 的完整公开执行请求 JSON，typed 工具结果与压缩 metadata 由同源闭合 schema 接纳；SDK 不查询当前 Execution、模型参数、工作区文件或 URL 补历史材料。空对象、null、缺材料与拒绝读取保持独立语义，分块到原 EOF／总长／view SHA 核实后才称完整。

生成类型与同源校验保留可选第一方 `display.outputPresence`；实际分页再经共享闭合 `verifyTrajectoryPage` 验证，不以生成 decoder 对未来字段的兼容代替规范事件校验。离线包保留准确存在性及其原引用，即使正文未包含也不当成空输出；旧事件无该字段仍有效。[离线／传输回归](test/trajectory-replay.test.ts)同时覆盖 Model、Message、错误字段／计数拒绝和缺正文，不新增材料读取权或升级版本。

V1 bundle 要求可核实的原始身份，拒绝缺少来源证明的旧轨迹；材料严格绑定原 event/ref/version，错误版本或原包未包含时不访问在线来源。未来 manifest 拒绝打开，包内事件和 ref 仍走闭合校验，未知未来事件当前以读取失败保留安全边界，不把未知 attributes 或正文透传给 renderer。新增字段兼容现读端不代表所有旧闭合读端透明理解新材料种类。[兼容回归](../../apps/service/test/isolated/trajectory-workbench-compat.test.ts)覆盖超安全整数游标、完整参数 JSON、新旧事实 round-trip、错版本与未来字段拒绝；不授予 Runtime 或联网能力。

`AgentClient.traceExtensions`提供有限安装／配置／独立 grant／enable／停用／更新／卸载、固定历史任务控制、DLQ 和凭据用途绑定；写入结果未知时不自动重试。`delivery()`单独读取可信 OTel 的持久适配与远端结果，Host ACK 不作为 Collector 接收。类型与 validators 均由 Service 同源 schema 生成； [真实 HTTP 联验](../../apps/service/test/isolated/trace-http.test.ts)核原 Runtime 水位和模型调用不变。

工具参数 `tool_input` 与其他材料一样要求 manifest 声明和显式 Evidence grant；原已存数组授权不自动增加新种类，重新授权使旧 epoch 的 lease 失效。usage、timing 和原身份仍分别授权，第一方压缩 accounting 不因出现在规范事件中自动进入 Trace metadata allowlist。

冷报告恢复的专用 decoder 接受 `report_deferred`、null Run ID 与明确 reason。它是已落定的暂缓回执；CLI／TUI／Native 不因此读取不存在的 Run，也不重新提交原恢复申请。实际丢回复与冷 SQLite 路径见 [Service 回归](../../apps/service/test/isolated/job-report-resume.test.ts)。

2026-10-26，[默认 Files 恢复联验](test/isolated/file-recovery-intent-default.test.ts)完整文件1项／174断言通过。夹具固定当前 Service 封存的 read／write 绑定，从实际模型可见的文本回执读取完整 baseline；恢复意图、两个独立申请的原身份、丢失响应后的只读查询及冷态不隐式重发断言保留。Client 生产协议和恢复实现未改，这项定向结果不代替全量测试或其他平台资格。

## 消息历史增量

[AgentClient.listMessageChanges](src/index.ts)要求`message_changes`能力，GET `/v1/sessions/:id/message-changes`，查询`storeId/afterCursor/upperCursor/upperSeq?/afterSeq?/limit?`。首个候选页省略`upperSeq`时由Store只读事务取得当前序号上界，后页传回该`highWaterSeq`；`nextAfterSeq`按候选行推进，可能含已移除的ID，不能假定总等于最后一条可见消息。穷尽候选页面后才沿`nextCursor`读取下一批事件，达到`upperCursor`表示覆盖该持久事件范围，不表示SSE ACK或执行准入。普通消息变更的既有 JSON payload 可带已保存的 `updatedAt`。收集和交付变更可带 Store 核实的 `outputRunId`，旧事件和缺少原来源证明时可能省略。目录完整分页可在原快照通过核验后通知调用方其 `snapshotCursor`，用于判断随后到达的已核时间是否更晚。

异步问答的用户消息保留 `inputKind: 'interaction.answer'` 和原问题关联。可选 `answerDeliveryKind` 区分当时的 `input.steer` 与 `input.follow_up`，便于客户端在历史和增量读取中保持一致的展示。字段缺失时不能依据当前运行状态补判。

Cookie 调用者使用同一组游标和分页核验。BrowserClient 在读取服务信息时声明支持 `message_changes`，收到能力后可通过 `listMessageChanges(sessionId, input, { signal })` 读取固定游标区间。网关绑定当前 Store，浏览器传入 `afterCursor`、`upperCursor` 及可选的消息分页边界。

Windows 配套桌面可以通过私有启动帧向 AgentClient 提供同一主体的回环事件端点。事件订阅及已核实子详情的状态、首窗和增量使用该端点。首窗请求需要原父会话和派发身份。选定的 Store、连接代次、游标、分页和消息范围仍沿既有校验。专用端点不可用，或旧版专用端点不提供首窗时，读取沿控制端点继续。操作准入继续由原配套 Service 裁决。 [Service 装配](../../apps/service/README.md#配套桌面的会话执行与读取) · [桌面子详情](../../apps/desktop/docs/conversation.md#大会话首次构建)

[AgentClient.readConversationWindow](src/index.ts) 使用配对 Service 的 `conversation_window` 能力。调用方提供选定上下文和固定消息上界，并可持 `nextBeforeSeq` 继续向前读。Client 检查连接代次、原 Store、会话及父会话、消息顺序与工具来源。Run、已结算审阅和创建批次均核对所属范围。该页用于构建桌面展示。完整基线仍按 `message_changes` 的持久游标追赶。

Client 用兼容请求头接收可选的首屏文件页。核对文件的 Store、来源会话和原 Run，以及展示用父 Run 与已返回消息窗口的关系。身份不符时丢弃该可选投影，正文仍按原窗口交付。旧 Service 缺少该字段时，文件继续通过独立的查阅与操作接口处理。

支持 `conversation_window_latest` 的 Service 可为首窗确定原消息水位。支持 `conversation_window_anchor` 时，调用方可在首窗请求 `anchor: 'turn'`，由 Service 按已核实的轮次输入扩展近期连续范围。Client 核对返回水位与会话状态一致，续页沿原上界和连续消息边界读取。首窗 `openingInputs` 按会话、原 Run 及封存来源与本页关联，保留仍在连续页之外的完整用户消息。

具备 `session_state` 能力时，桌面使用 `getSessionState`、`listSessionHistoryEntries` 和 `readMessageText`。轮次索引按同一序号水位翻页，正文读取按原消息序号和摘要定位。历史降级到旧能力时使用既有完整 View 与正序历史。

已通过独立历史 reader 读取正文的调用方可用 `getView(sessionId, { includeMessages: false })` 取得同一 View 的完整 Run 和执行事实。支持该选项的 Service 返回空消息列表。

生成schema校验之外，SDK核连接代次、原Store/Session、两个请求游标、返回上界、游标前进、消息严格序号、ID去重和移除冲突；十进制游标不用Number。正文追加复用消息原`id/seq`，不能用`afterSeq`替代变更游标。协议和回收后的重建归[Store owner](../agent/src/storage/README.md#消息历史变更读取)，桌面消费与连续性归[Desktop](../../apps/desktop/README.md)。旧历史API及其他客户端路径不变。[SDK回归](test/client.test.ts)覆盖错配、分页和不推进ACK，[真实HTTP](../../apps/service/test/isolated/http.test.ts)核公开消息和分页。

## 文件上传

桌面附件预览用 `readInputFileStream` 读取当前会话的准确已保存引用。SDK 核对连接、主体、范围和响应长度，调用者在原件交付前校验全部字节的 SHA-256。PDF 页读取也可提交该引用及原摘要给配对服务，避免逐页回传源文件。 [Service 预览边界](../../apps/service/README.md#办公文件交付与输入引用)

`uploadInputFile/getInputFileImport/releaseInputFileImport` 复用当前连接与 `input_files` 能力，上传传送二进制流，不将普通文件全文塞入 JSON。查回核对稳定导入 ID、Session、原 Store、subject 与完整引用；异步返回必须仍属于原连接代次。释放只作用于原准备项，不隐式取消消息或 Run。消息 `files` 的新完整引用与旧 `{name,uri}` 均由生成协议保存，SDK 不从 URI 推定权限或偷偷读取本机路径。实际持久关系归 [Agent](../agent/README.md#用户图片输入)，公开路由归 [Service](../../apps/service/README.md#会话持久文件)。

公开 `Message.createdAt` 是可选的首次记录毫秒时间，仅用于呈现；生成 schema／validator 同源接纳并保留该字段，也接纳未提供时间的旧历史。SDK 不生成时间或发起补写。[浏览器读取回归](test/browser.test.ts)核对已知与未知时间的传递；原记录与日志补齐规则归 [Store owner](../agent/src/storage/README.md#消息首次记录时间)。

## 待消费输入队列

[AgentClient](src/index.ts)提供 `getPendingInputQueue(sessionId,{storeId,afterOrder?,limit?,expectedRevision?})`、`withdrawPendingInput(sessionId,{kind:'input.withdraw',expectedStoreId,commandId,targetCommandId,expectedRevision})` 与 `reorderPendingInputs(sessionId,{kind:'input.reorder',expectedStoreId,commandId,expectedRevision,commandIds})`。三个方法要求当前 `pending_input_queue` capability，缺能力在本地拒绝；写入仍核原连接和 expected Store。请求沿生成闭合 schema 克隆，SDK 不生成或替换原 operation ID，不自动重试 POST。

队列页保原完整 Command request 及附件，序号 `orders` 为64位十进制并严格递增，`nextAfterOrder` 必须匹配本页末项；原 Store／Session 与已指定 revision 分别核验。公开列表和队列都不返回内部问题答复。答复本身可以推进 `snapshotCursor`，编辑仍以 `revision` 为准。调用者固定首 revision 穷尽页面，排序只改变后端队列，不改变历史 `Command.seq`；`result.include` 仍在读联合中占原槽。未知写入通过 `getCommand` 查询同一个原 ID，accepted 不等于 applied。[SDK 回归](test/input-queue.test.ts)与[Service HTTP 回归](../../apps/service/test/isolated/input-queue.test.ts)核真实请求、能力、闭合字段、分页、原ID查回及作用域；事务和消费资格归 [Store owner](../agent/src/storage/README.md#待消费输入的撤回与排序)。

## 普通输入的业务回执

公开 `Message.humanInput` 是只读呈现证明：`inputCommandId` 标识同一真实输入，可核实的 `publicCommandId` 关联原公开提交；`duplicateOfMessageId` 只在处理轮副本已有准确应用的业务消息时提供。字段由原 SQL 因果链生成，经同源 schema／validator 传递，不是调用者提交参数或执行授权。消费者须在本次读取内核对替代消息和原输入身份，缺项时保留原文；分页仍保原行数、序号和上界，不能按正文相同合并独立输入。实际生成与验证归 [输入 owner](../agent/src/storage/sqlite/inputs/README.md)。

[readOrdinaryCommandApplication](src/ordinary-command.ts) 只接受当前普通命令的直接回执。开始与后续输入需要一致的原命令、Store、Session 和 Run。引导需要与原目标 Run 一致。旧决定及观察回执在读取目标前拒绝。

## 图片输入

`uploadInputImage(sessionId, input, {signal?})` 要求原连接和 `input_images` 能力，经闭合生成 validator 发送明确 MIME/base64 并解码完整 `InputImage` 引用；不读取路径、不跟随图片 URL、不隐式重试上传。start/steer/follow-up 与 Message 的可选 `images` 使用同一 Service schema，正式 Command 只传元数据，原请求与业务派生回执分别核验，不因附件改变原调用查回身份；三个写入 validator 均限制每次最多 10 张，历史 Message 不因新上限而裁剪。完整历史图片读取仍复用 `readArtifact` 的准确原引用和 EOF／SHA 校验。实际协议与[真实 HTTP 测试](../../apps/service/test/isolated/input-images.test.ts)归 [Service](../../apps/service/README.md#图片输入协议)。

## 模型尝试与原工作身份

公共 Execution 可保留原 `rootWorkCommandId`／`rootWorkSeq`，以及 Model 的 `modelRetry`：准确失败前驱、从 2 开始的实际 attempt、三类已定义原因和可空 `maxAttempts`。新执行的 null 表示没有本地次数上限，历史有限数字仍可读。字段沿同一 Service schema 生成并验证；缺字段不补重试事实，不公开私有 `decisionSource`、请求正文或凭据。TUI 在同 Store／Session／Run／原工作内关联前驱，null 时不显示虚构分母；Client 不执行模型重试，也不因观察到失败重发 Command。[真实 HTTP／生成 validator 回归](../../apps/service/test/isolated/long-running-compression.test.ts)核同一 Run 的第六次尝试与 null。实际尝试与资格归 [Agent](../agent/README.md)和[模型适配器](../ai/README.md)。

`SessionView.session` 的可选 `ownerInstanceId`／`ownerGeneration` 是同一公开视图的只读事实，普通 Session DTO 不扩。客户端与已认证 ServerInfo 比较时仍绑定原 Store／Session／Workspace；不匹配只能说明当前连接无法核实活动，不能推断死亡或完成，也不是恢复／派发许可。缺字段保旧消费者的观察合同，不能补造 owner。

Native `getSessionExecutionRoot(sessionId,{storeId,workspaceId,signal?})` 读取 Service 核实的当前执行目录与 revision；请求前固定原范围，前后核连接身份，并核响应的 Store／Session／Workspace，拒绝迟到或错绑结果。revision 包含执行根 epoch，同路径退出／重新进入也不能沿用旧读取。SDK 不从原 Workspace 或历史工具消息回退推断，BrowserClient 不提供此方法；[SDK 回归](test/isolated/session-execution-root.test.ts)覆盖错范围、坏响应、取消连接与请求别名变化。

## 只读授权观察

生成 `Execution.authorization.policy` 保留 `evidenceId/reason/sourceExecutionId/checkExecutionId/requestedScope/effectiveScope`，Native 和 Browser 读取不将 `timeout_continue` 解释为批准。会话日志的 `details.policy` 保留原事件闭合 source；其中 `kind=policy` 的 ID 是策略证据，不是 Execution。缺失的历史字段不补造。字段与私密边界由[有限 DTO 回归](test/isolated/session-logs.test.ts)核验，真实 HTTP 与 Cookie Browser 传递见[Service 回归](../../apps/service/test/isolated/authorization-policy-observation.test.ts)；这些测试不代表普通客户端窗口的交互验收。

`getExecution`／`getView` 的生成 Execution 类型可带有限 `authorization`，以 `check` 保存新自动权限检查，`review` 只保留旧审核历史；人工答案保存／accepted revision 与派发事实独立保留。生成 schema／validator 同步，不新增路由、写操作或 capability；缺字段不补审批结论，批准不等于执行成功，观察不能作派发资格。当前协议与 private 字段边界归 [Service owner](../../apps/service/README.md#只读授权观察)，原实时／历史证据见[真实 HTTP／Client](../../tests/isolated/unified-agent/client-interactions.test.ts)。

## 完整已保存 Job 输出覆盖

公开纯 [ExecutionOutputPages](src/execution-output.ts)由 Native 与 Web 的按需完整 reader 共用。输入私有克隆并沿生成的可扩展 ExecutionOutputPage schema 验证，保未来字段；首 highWaterSeq 固定 H（Native 缩小过大首页时可显式提供原 H），后页 current highWater 可增长。after 从 0 开始，以所有 throughSeq 的最大值推进，严格 Decimal64 不转 Number；原 Job、连续覆盖、普通 seq 唯一及同 stream 不重叠分别核对。coalesced gap 可跨越另一个 stream 的保存内容或与其 gap 重叠，原记录全保留；droppedBytes=null 不补零。完整只表示已覆盖 H 的全部保存内容与缺口，提前空页、不推进、错误区间不能完成前缀。该 leaf 无网络、Store、Session authority 或执行操作；实际作用域、原连接及读取释放由调用者核对，[有限合同](test/execution-output.test.ts)与[Native owner](../../apps/desktop/docs/background.md#native-job-完整已保存输出)记录证据。

[getPluginReadiness](src/client/session-input.ts)默认仅读取当前工作区插件就绪状态。`warmOnly: true` 只触发后台预热，返回的空列表不代表服务离线。`refreshServerId` 用于明确刷新指定服务，不能与预热参数同时使用。两种操作均核对当前 Store 和工作区信任。

同名的项目和全局 MCP 服务有不同的来源 ID。删除项目声明时，回执中的全局候选与原目标同名、不同 ID，仍需核对各自来源。文件按名称选择，客户端提交操作时沿用观测到的来源 ID 和完整读取版本。

[MCP 管理协议 leaf](src/mcp-management.ts)公开正式 Native 设置/来源/连接/认证消费者所需的纯 DTO 与闭合 decoder：`mcp.servers`、分页 `mcp.sources`、原 connection/reconnection、source mutation、auth status/result。完整 Display envelope 有界（management 512KiB、sources 64KiB、其他 16KiB），固定 namespace/version、空 actions/artifactRefs、字段类型及原 Store/Session/Command/Execution 关系严格核验，不裁剪或接受额外秘密字段。来源六字段 `McpSourceReadSet` 与配置选择 `McpSelectionReadSet` 分离；Source/Auth 原结果不重绑跨 Store。

`McpCommandRequest`、`validateMcpCommandRequest` 与 `canonicalMcpCommandRequest` 只接受固定 select/connect/catalogue.refresh/reconnect/credential.bind/source.add/remove 和四类 Auth Action。canonical 仅去除 expectedStoreId/commandId，复用 `canonicalModelBody`；manual bind 只有 serverId、expectedReadSet、expiresAt，不接受秘密正文。解码与规范化只证明协议事实，不授予 POST、凭据、连接或 Tool 权限；没有另造 binding Query，也不递归保存此前 reconnect intent。既有 `canonicalCallerCommandRequest` 与 TUI 消费者保持独立。[纯契约测试](test/mcp-management.test.ts)核固定申请、有限真实 DTO、原身份和秘密字段反例；实际 Main/IPC、HTTP、持久恢复与 Native 入口由其 owner 验证。


MCP 原工具 metadata 的 [公共 decoder/reader](src/mcp-tools.ts)使用既有 `readArtifact`，不引入 Agent/SDK 依赖或新的 HTTP schema。`decodeMcpToolsSnapshots(QueryResponse)` 与 `decodeMcpToolsPage(QueryResponse)` 闭合两种version1 DTO及完整32KiB envelope：Session/原origin、固定scope/MIME/hash/Decimal64、连续index/nextIndex/complete互相一致，actions/artifactRefs为空。Server过滤的空页可以向前；跨请求的cursor必须由Host/消费者与原afterKey核对。

`readMcpToolDescriptor({currentStoreId,sessionId,binding,entry,signal?,readArtifact})` 接公共 Client 方法的绑定 callback，当前Store只用于admission，原originStore用于expectedReference核实际元数据。manifest≤256KiB且只读取一次，绑定原publisher/connection/generation/definition/index；按原refs顺序读所有64KiB chunks，核逐块及全文EOF/size/SHA、fatal UTF-8和JSON/schema sanity后才返回完整 `McpToolMetadata`。已接受的SDK Tool字段及原省略保留，有限label不是全文。关闭所属signal不提交业务取消或推进SSE cursor。

[真实本地HTTP测试](test/mcp-tools.test.ts)当前40/128/0，公共Artifact链完整1,115,912 bytes/18chunks，Unicode在65535 byte跨块、完整tail/optional metadata、current/origin Store分离、manifest1GET。闭合DTO、inner binding、header和真实body/EOF、repeat/skip/swap/missing/UTF-8/budget/abort反例保持零POST、cursor不变。原Artifact/CSP/extension邻接5/27/0；Agent publication与TUI实际链分别归[MCP](../agent/src/mcp/README.md)和[TUI](../ui/src/tui/README.md)，不是此受控HTTP协议fixture的证明范围。

`run.start/input.follow_up` 可携带通用 `extensionInputs:[{extensionId,definitionVersion,input}]`，即使显式空数组也必须已有 `run_extension_inputs` capability。SDK 在发送前克隆原意图并使用生成 closed schema；顺序、重复项、payload 和省略/空数组原样参与 Command 摘要，SDK 不解析 Skill 或修改版本。`input.steer` 不接受它，BrowserClient 保持只读。物理丢回复仍只查原 command ID，不重新 POST；[实际断线测试](test/isolated/extension-inputs.test.ts)同时核完整空JSON的 `invalid_response` 与任何回应前socket断开的 `network_outcome_unknown`，每个原申请实际一次POST，入参后来修改不影响完整快照。空响应后socket关闭只属收尾，不代替真正丢回应的证明。

使用 `startRun(sessionId, request)` 原会话重发时，`request.edit` 携带 `messageId`、`seq`、`expectedContextSelectionId` 和 `expectedHighWaterSeq`。水位来自会话读数 `session.nextSeq`。原附件集合和改写正文与该目标一起进入原申请摘要，结果未知时按同一 Command ID 查回。独立分支仍使用 `forkSession`。

`forkSession(sourceSessionId,{expectedStoreId,commandId,expectedContextSelectionId,boundary?,newSessionId,title,desktop?})` 要求 `context` 与 `sessions` 能力。[完整响应](test/isolated/fork.test.ts)保留命名空间报告行中的新增字段，且完整报告须与原命令回执一致。单独核对原命令时沿用八字段格式。省略边界使用当前选择的稳定完整上界，显式 `null` 选择空历史；消息 ID/seq 必须形成完整 Model/Tool 配对。为消息边界传入 `before: true` 时，SDK 核对回执上界等于该消息序号减一。回执核原 source Session/selection、新 root Session、原命令、有限 `namespaceReport` 及 `settings`（模型／思考档位、权限模式、模式来源和 revision）；权限模式只是初始 policy，不是 grant。所有入口都封存轨迹；`desktop` 只保存桌面输入区的模型／思考档位，不改变继承或封存范围。规则只来自可信宿主注册的 copy/rebuild，不从请求取得。复制不创建原 Run/Execution、授权或外部效果。`Message.originMessage` 来自 sealed Store 出处；Fork 的输出仍从原 Session/Execution 读取和验证，不改绑原 Run/hash。继承只覆盖完整轮次；部分 tool 边界轮次整体不封存，记录为 v1 自描述格式并兼容旧 `{sources,estimateExecutionId}` 与空数组。[SDK 反例](test/isolated/fork.test.ts)、[真实 namespace Fork](../../tests/isolated/unified-agent/client-fork-namespaces.test.ts)与[实际 HTTP/Native/Cookie](../../tests/isolated/unified-agent/client-fork.test.ts)覆盖回执报告不一致、原 provenance、>17MiB 原正文、冷只读零 Provider、新工作零旧效果重放。

桌面消息入口可提交 `desktop: {model?}` 设置初始模型／思考档位。会话 View 及轻量 State 的 `forkModel` 优先读取回执 `settings`，并兼容旧 `fork.desktop.model`。分支轨迹及导出的轨迹包使用 `forkSource` 保留事件的原 Session 和封存游标。估算 DTO 的 `origin` 标出实际来源 Store／Session／Run／Execution 和切点，`highWaterSeq`、selection 和累计用量仍是分支本地值。旧分支在证据可核实的情况下通过同一接口读取继承轮次。旧授权和活跃工作继续使用原作用域。

继承消息上的可选 `originMessage.completedReply` 由服务提供。它表示该消息本身是已核实的原最终回复，可用于历史切点和呈现。

Run 的可选 `compressionReset` 表示该轮来自上下文压缩点重置命令，供客户端区分维护回执与普通轮次。 [Service 投影](../../apps/service/README.md)

`renameSession(sessionId,{expectedStoreId,commandId,ifRevision,title})` 和 `deleteSession(sessionId,{expectedStoreId,commandId,ifRevision})` 是原 root Session 的 Decimal64 控制 CAS。同 ID 重试返回原提交快照，后来标题变化不覆盖旧回执。发送前克隆原意图并核 Store，响应核原 Command、Session、修订和回执快照。删除保存执行组 tombstone，`delete_requested/stopConfirmed:false` 仅为受理，旧历史仍可准确读取。断线或不可信提交回执只查询原 command ID，不自动再 POST。[实际丢回复/篡改/CAS 测试](../../tests/isolated/unified-agent/client-session-management.test.ts)另核冷只读事实。

`getWorkspace(id)` 读取当前连接的准确登记；`removeWorkspace(id,{expectedStoreId,commandId})` 冻结闭合输入并只 POST 一次，`getWorkspaceRemoval(id,commandId,{storeId})` 只核原 GET。闭合 receipt 验证原 Store／subject／Workspace／Command、非负一致计数和规范 `{kind:'workspace.remove',workspaceId}` 的完整 SHA-256；未知回复不重试。返回 `workspace_removed/stopConfirmed:false` 只表示目录移除和整组封锁，历史仍保留。[SDK 原意图与回执反例](test/isolated/workspace-removal.test.ts)核异步别名修改、错误摘要／主体／空间和伪停止确认；当前 Native 消费者与真实 HTTP 资格见 [Desktop owner](../../apps/desktop/docs/session-controls.md#native-空间批量移除)，Browser 没有此写方法。

Interaction SDK 使用生成的 `Interaction`、`InteractionPage`、`InteractionListQuery` 与 `AnswerInteractionRequest`：`listInteractions(sessionId,{storeId,afterId?,limit?,state?,origin?})`、`getInteraction(sessionId,interactionId,{storeId,origin?})` 和 `answerInteraction(presentationSessionId,interactionId,input)` 都要求准入及 `interactions` capability，列表每页最多 100 条。child 展示保留原卡绑定，回答必须选原 presentation root。只读 origin 默认 `current`，明确 `all` 才读取该 Store 实际保存的恢复记录；当前连接准入与返回原出处分别核对，不补 Fork／Include 来源后来的卡，也不改变当前回答资格。写入使用调用者固定的 expected Store、command ID 和 revision，不重绑或自动重试；回执 `answer_saved` 仅代表答案已保存，不能视为原执行获准或完成。发送计划答复时，可用 `asUserMessage: true` 明确将同一 `feedback` 原文保存为原 Run 用户消息。revision 按十进制字符串保留并校验 SQLite 64 位范围；未来响应字段保留，答案请求继续 closed，主体由 Service 宿主提供。真实配对与准入零业务请求证据位于 `tests/isolated/unified-agent/client-interactions.test.ts` 和 [SDK Interaction 测试](test/interactions.test.ts)。

`@kite-ai/client` 是可在浏览器与 Bun 使用的 HTTP/SSE SDK。业务类型与验证规则来自 Service 的唯一 schema 生成产物：[api.ts](src/generated/api.ts)、[schema.json](src/generated/schema.json) 与[静态校验函数](src/generated/validators.js)。生成器在构建时编译并封装校验函数，Client 运行时不加载 AJV 编译器、不使用 `eval` 或 `Function`，可在禁止动态代码生成的 CSP 中运行。响应仍递归保留新增字段，请求仍按 closed schema 验证；[真实 V8 回归](test/isolated/csp.test.ts)使用公共浏览器 bundle 和禁用字符串代码生成的 Node VM 核对该边界。Client 不导入 Service、Agent、AI 或本机存储实现。

[快照校验入口](src/snapshot-response.ts)只接受模型输入输出、执行输出和技能目录及文档。源码直接复用[生成的具名校验器](src/snapshot-validators.ts)。桌面生产构建从同一份生成 schema 通过[共享编译设置](../../scripts/response-validators.ts)生成对应的静态函数，保留严格字段检查和允许新增字段的各自范围。通用 HTTP 接口继续使用完整校验表，两种入口共用同一个 [ClientError](src/client-error.ts)。

静态 AJV 校验器超过普通 Biome 扫描的 1MiB 上限，常规扫描仅精确排除 `src/generated/validators.js`，不扩大到其他生成物或手写源码。[生成器](../../scripts/generate-unified-api.ts)仍用相同 JavaScript 规则和实际源大小格式化该文件；stdin 使用独立文件名以避开扫描排除。`check:unified-api` 对完整生成字节继续核漂移，schema、closed 请求、响应兼容边界和 CSP 断言均保持。

调用 `createClient({ endpoint, token, expected, bootstrap? })` 时，`expected` 必须来自启动前已经选择的 profile、API 版本、必需 capabilities 与可选 instance/build 身份。`await client.connect()` 只请求 `/v1/server`，核对身份和 bootstrap。准入成功前，业务读写和观察均被拒绝。`dataAvailability=available` 必须带有有效 Store 身份，缺失时 bootstrap/HTTP 均拒绝准入，业务读写与 SSE 不会启动。数据不可用时仍可读取已验证的服务器身份；缺少可选 capability 只限制相应调用。

`verifyConnection({signal?})` 对已经准入的原目标执行一次只读身份复核。它保留现有并发请求、观察流和已应用游标，不重新绑定身份；profile、instance、build、API 或 Store 改变均拒绝该读取。共享 Gateway 使用这个入口逐请求复核，避免重新 `connect` 中断另一个浏览器读取。显式重新 `connect` 仍释放原连接的网络请求并重新准入。

计划审核的新提交和只读历史均使用当前不带模式的答案：`plan_review` 只接受 `decision:approve|revise|deny` 和可选 `feedback`，不含 `mode`。不保留旧格式的专用读取或默认模式补齐；新提交中的旧字段明确拒绝。生成 API/schema/validator 在 `/v1` 原位同步。[合同测试](test/plan-review-contract.test.ts)核新带 mode 提交拒绝和当前不可变答案的原值读取；原命令恢复仍只查询原提交。

Native 权限管理使用可选 `permission_controls`：`getPermissionMode(sessionId,{storeId})` 读取根 Session 生效模式、当前 revision 和用户默认值；`getWorkspaceTrust(workspaceId,{storeId})` 读取宿主实际目录身份、额外读取范围摘要与当前信任事实。child 读继承准确根范围，模式写只能从根发起。权限模式仅接受 `accept_edits`、`auto`、`full`，旧 `ask` 在业务请求发送前拒绝。`setPermissionMode` 与 `setWorkspaceTrust` 接收生成的 closed request，明确携带原 Store、command ID、观察到的 revision 和用户选择；工作区两项摘要来自前一次宿主读取，不能传入路径扩大读取范围。客户端在读取或写入前后复核原连接，保持 Decimal64 精度，核实响应目标、终态回执及提交选择，不推进 SSE 游标。

桌面会话用 `getSelectionPermissions(sessionId,workspaceId,{storeId,signal})` 并行取得这两项事实，共用一对即时连接身份复核。两份响应分别验证原 Session／Workspace、Store 与修订。连接替换、取消和错范围拒绝整组发布，工作区身份缺失由调用方给出局部处理。 [组合与独立请求对照](test/isolated/permission-controls.test.ts)

仅信任项目时，客户端按空外部范围核对回执，发现的待确认 Skill 不随项目授权。显式授权外部范围时仍核对用户看到的范围摘要。

权限写入只发送一次。未收到有效回执时报告 `network_outcome_unknown`，使用 `getPermissionMutation(commandId,{storeId})` 查询原选择；SDK 不以新身份重发。CAS 冲突保留原选择，由调用者重新读取当前事实后让用户决定。未来响应字段保留，伪造 authority 字段在发送前拒绝。[真实 Client 反例](test/isolated/permission-controls.test.ts)覆盖物理断线、身份变化、错误范围、终态和超过 Number 精度的 revision；[默认宿主 SQL/HTTP 测试](../../apps/service/test/isolated/permission-http.test.ts)另验证重启后原事实、事务回执、目录替换与零执行效果。正式 CLI/TUI 与 Native 入口使用同一三策略合同，只读 BrowserClient 保持既有 GET 范围。

桌面与 TUI 共用 `approvalPolicy` 从宿主审批请求和父子策略交集读取权限范围，不从工具参数推断授权。仅显示与原执行范围一致的宿主 shellAccess 目标和网络类型，交集冲突时显示范围未确认。

可选 Native `permission_grants` 提供 `listPermissionGrants(sessionId,{storeId,afterSeq?,upperSeq?,limit?})` 和 `listAllPermissionGrants(sessionId,{storeId},{signal?})`。常规授权属于实际来源 Session，跨会话只接受[已验证的工作区 Shell 规则](src/approval-options.ts)或[绑定当前根会话的子任务只读组合](src/child-task-read-grant.ts)。两者都要核对实际工作区，显示名称不能扩大范围。新的长期 Shell 规则仅限 `git ls-remote` 分支查询。任务许可使用 `scope.task` 标记真实工作命令与序号，组合许可保留两个来源会话及其准确工具身份，父会话可查看与清除但不能消费。

每页最多 200 项，完整读取固定 upper 与原 epoch，只在全部成功后返回。目录投影保存 ruleId/contractId、scope/scopeDigest、真实消费 bindings 和原 presentation，连同原 Interaction、decision revision、来源 definition/version、inputDigest 与执行身份只读返回；私有主体与完整策略绑定不进入目录。`clearPermissionGrants(sessionId,{expectedStoreId,commandId,ifRevision})` 按原 epoch 清除该 Session 的局部授权、该根下的只读组合授权及当前工作区共享前缀；未知仍只调用 `getPermissionMutation`，不重发。成功回执明确原 Session 与新 epoch，授权新增也推进 epoch，不以目录条数推导版本。[SDK 反例](test/isolated/permission-grants.test.ts)验证 202 项两页、晚新增隔离、epoch 漂移不返回前缀、坏范围与游标、提交后坏回执及原查询唯一 POST；[真实默认 Shell](../../apps/service/test/isolated/shell-configuration.test.ts)核对独立 Tool/Job 授权、两次新 key 的真实效果和物理丢失 clear 响应。BrowserClient 不提供授权目录或写入。

SDK 提供 workspace/session 创建及列表、`startRun`、`cancelCommand`、`cancelRun`、`cancelExecution`、`cancelSession`、`listExecutionOutput`、`getView`、`getCommand`、`getRun`、`getExecution`、`listMessages` 和 `observe`；`listExtensions`、`queryExtension`、`invokeExtension` 使用通用扩展目录、只读查询与动作命令。查询输入按生成的 JSON 定义验证并限制 encoded JSON 为 8192 字节，扩展能力缺失时在本地准确拒绝对应调用。写入参数直接采用生成 request 类型：调用者为明确的新意图创建 command ID，并固定 `expectedStoreId`。SDK 不自动重试 mutation、生成新 ID 或重新绑定 Store；网络结果不明时应使用原 command ID 查询。响应允许保留未来新增字段，请求继续按生成的 closed schema 校验。取消域由调用者显式给出 run ID、execution ID 或 session 的 `includeBackground`，SDK 不猜当前 Run。取消命令回执仅代表请求已接收，实际停止须继续读取 Run/Execution 状态。`listExecutionOutput` 使用严格 Decimal64 的 `afterSeq`/`upperSeq` 和最多 200 条的分页；区间 `seq`/`throughSeq`、`droppedBytes` 字符串及裁剪区间的 null 原样保留，读取不推进 SSE 游标。Token 仅通过 Authorization header 发送。

[command-request.ts](src/command-request.ts) 的纯 `canonicalCallerCommandRequest` 验证原五类 `run.start/input.steer/input.follow_up/command.cancel/execution.cancel` 和固定 `builtin.mcp.sources` 的四种 `mcp.auth.login/refresh/clear/revoke@1` invoke，生成与 Store 一致的 canonical JSON。Auth input恰serverId与完整expectedReadSet，不接任意扩展动作。导出的 `CallerCommandRequest` 五类union保持供原Desktop consumer使用，实际需要Auth的caller沿该函数入参类型；仅排除另行绑定的 `expectedStoreId/commandId`，保留完整正文、extensionInputs、数组顺序与 Unicode。`input.steer.queuedInputCommandId` 同样进入原 canonical 摘要和完整 caller 保存，不能从重查时的当前队列重建；原子转换由 Store 核准，SDK 不把队列读取当作发送。调用者可对其 UTF-8 计算 SHA-256，与当前 Service 实际 Command 的 `requestDigest` 核对；`serverInfo.subjectId` 和 Command 的 `subjectId` 来自宿主实际主体。生成 DTO 将新增凭证标为可选，但强恢复调用者在缺少凭证时必须保持 unknown，不能用本地摘要推导已受理。摘要不是许可，也不提供重发资格。[真实 Service/SDK 测试](../../apps/service/test/isolated/caller-command-proof.test.ts)以完整多字节正文验证原五类申请、原 ID GET、原 scope/主体/摘要及只读零新 Run/Model。四类Auth的闭合摘要、错误作用域零HTTP和实际恢复由[Caller合同](../../apps/cli/test/isolated/caller-auth-contract.test.ts)及[维护合同](../../packages/agent/test/isolated/maintenance/caller-intents.test.ts)独立核验；Auth Command applied只证明原命令，成功还须原有限认证result，不提供自动重试或连接许可。

每个 Client 默认仅允许一条观察流。`observe({ onChange, cursor?, startAfter?, onReady?, sessionIds? })` 在变化应用回调完成之后才推进 `lastAppliedCursor`；ready、heartbeat 和 HTTP snapshot 不推进。`cursor` 为应用游标；reset 后先在原 Store 读取全局集合基线，再完整重读所需事实，以互斥的 `startAfter` 请求该边界之后的流。它只设置 scan 起点，保留原 ACK，未达到该起点的 ACK 不能替代下一次 EOF 重开的起点。`onReady` 在 Store、replayFloor 和全局高水位验证后等待调用者完成，可确认订阅准入，但不 ACK；失败或取消不交付后续变化。过滤 scope 的有序 checkpoint 可推进游标；更改 scope 时必须提供该 scope 自己的 checkpoint/重读基线。序列通过十进制字符串与 BigInt 保留 SQLite 64 位精度。连接重试再次核对原目标；Store 改变、游标过期或 reset 需要调用者重新读取 snapshot，不重放写入。回调失败保留此前已应用游标并结束本次观察。[实际 SDK 反例](test/client.test.ts)涵盖 >2^53 起点、无 ACK 的 ready、异步 ready 顺序、非法范围、应用失败和取消。

`Change.objectId` 按 Service 唯一 schema 保留有限不透明标识：合法扩展 namespace 的点号、record key 的斜线与 Unicode 原样通过，上界385字符；它不是路径或授权。其他 Store/Session/Command 身份校验仍用原规则。[真实 Store/Service/Client 回归](../../apps/service/test/isolated/extension-changes.test.ts)覆盖最大合法组合、非法标识和 ordinary Session 拒绝，核完整 durable events 与原 ACK、零 reset、零额外执行；生成校验器保持静态编译与 CSP 边界。

可选 `session_exports` 提供 Native 和 Cookie Browser 的四个只读阶段：`beginSessionExport`、`readSessionExportPage`、`readSessionExportText`、`verifySessionExport`。Native 显式传原 Store；Browser 使用已准入的原 page/Store，不能自报主体。manifest 封存 11 个业务 section 的 Decimal64 高水位、计数与同 Worker 读身份；页、原文本分块和最终核验必须使用这个原 manifest。新 Worker、可观察提交、缺行、范围或游标不一致均失败，不能返回成功前缀。

`exportSession(sessionId,query?,{signal?})` 按消费者拉取输出 `SessionExportFrame`，完整遍历有限页面，不设累计记录或字节截断。未知 JSON 原文本和 `fork_provenance_json` 保留，超过 64KiB 的实际 SQL 文本列通过准确字段 descriptor 原字节读取；SDK 核全文 EOF/SHA256 后才发送 `text_complete`。最终 Core 核验成功才发送 `complete`，其 `rawTextVerified:true / media:original-scope-references` 仅证明原始记录和文本，媒体保持原 scope 引用。提前关闭、网络释放、截断、错误 hash 或最终 proof 替换不会产生完成标记。该协议排除私有配置、凭据与执行权威，不是活动数据库备份，也不代替 TUI 已加载对话 Markdown 导出。[SDK 测试](test/isolated/session-export.test.ts)与[实际 HTTP/Cookie](../../tests/isolated/unified-agent/session-export.test.ts)覆盖 210 个记录、9MiB 未来原文、17MiB 原媒体、物理断线及冷只读零 Provider。

`disposeNetwork()` 中断网络读写和 SSE，保留此前确认的身份与应用游标，不发送 execution 取消命令；重新连接仍核对原 `expected`。

验证：`bun run --cwd packages/client typecheck`、`bun run --cwd packages/client build`、`bun test packages/client/test`。测试使用本机回环 HTTP 服务器与真实 fetch/SSE，覆盖身份拒绝后的零业务请求、生成 schema、写入身份、读投影、scope checkpoint、通用扩展 envelope/查询/动作、64 位游标、网络释放、Store 改变及重连拒绝；不调用真实模型或工具。


`readArtifact(sessionId,{expectedStoreId,refId,scope},{signal?})` returns `{reference:{id,mediaType,size,hash,scope},content:Uint8Array}` from authenticated binary HTTP. The exact scope and original Store are caller-selected; paths, hashes and caller subjects are never authority inputs. The browser-safe SDK checks reply identity, attachment/no-store headers, bounded full byte length and SHA-256 integrity using WebCrypto. Without explicit public-reference admission, the existing `maxResponseBytes` limit also applies to downloads (default 8 MiB). With `expectedReference:{size,mediaType,hash?}`, complete downloads use the frozen reference’s exact size rather than the JSON response budget; metadata mismatch, excess or truncated bytes, and full SHA-256 mismatch fail locally. HTTP failures retain public Problem codes. Aborting or disposing a download only releases network resources, never submits Run cancellation or advances `lastAppliedCursor`. Real paired Service tests cover Core Tool publication and exact bytes; a separate local endpoint test verifies corrupted hash, truncated size, response budget and private header transport without model calls.


`steer(sessionId,input)` 与 `followUp(sessionId,input)` 分别采用生成的 `SteerCommandRequest` 和 `FollowUpCommandRequest`，要求已准入的 `commands`、`inputs` capabilities。调用者显式保存原目标 Run/前序 Run、context selection、Store 与 command ID；SDK 不猜当前 Run，不重绑旧意图，不自动重试。正文可以为空或仅含空白，此时至少要有一张图片或一个文件。SDK 原样发送正文和附件，引用归属仍由服务端核验。见[追加输入测试](test/inputs.test.ts)。正文和引用评论合计按 UTF-8 校验最多 1 MiB，结构化引用摘录仅占传输容量，请求保持 closed。202 的 accepted 不是应用完成；后续查询原 command 的回执判断应用事实。

`startRun` 与 `followUp` 可携 `selectedSkills`，最多 256 个非空名称或配置 ID、每项最多 128 字符。字段存在时（包括 `[]`）要求原 Service 的 `run_skill_selection` 能力；缺能力在业务 POST 前拒绝。省略使用该次 Service 配置目录，空数组选择零项。SDK 在异步请求前私有复制原数组，不排序、不去重、不解析 Skill 或读取本机文件；同 ID 请求冲突由 Service/Core 核对。选择不适用于活动 Run 的 steer，也不改变权限、信任或 daemon 默认配置。[原完整选择测试](test/isolated/selected-skills.test.ts)分别用真实空JSON回应和发送任何回应前物理断线核 `invalid_response` 与 `network_outcome_unknown`，各一次POST并保完整原选择与command快照；空响应后的socket关闭仅为收尾。

`listPendingInputs(sessionId,{storeId,kind?,targetRunId?,afterSeq?,limit?})` 要求 `inputs` capability，按生成 query 校验，最多 200 条。`afterSeq` 严格校验 Decimal64 范围，待输入的原 request 与未来响应字段保留，纯读取不推进 SSE 游标。公开消息的原命令、context、input kind 与 source IDs 用于追溯应用来源。child 可展示历史，但追加输入只能从原 root 发起。

公开页保留同序列的 steer、follow-up 与待消费 `result.include`。后者只携原 selection／execution／result revision／target Run，不含文本 content，不是新的提示或写权限。生成联合与 Service schema 同步；调用者按每项原 seq 推进游标，不能因不展示 Context 纳入请求而丢弃它的分页位置。[真实 HTTP 回归](../../apps/service/test/isolated/pending-inputs.test.ts)核混合两页、完整原申请、受理与消费，以及旧 Tool 零重执行。

[SDK 准入测试](test/inputs.test.ts) 验证未准入、缺可选能力、非法 authority/content/cursor 的零业务请求以及旧 Store/目标不重绑。[真实输入集成测试](../../tests/isolated/unified-agent/client-inputs.test.ts) 用实际 Service、SQLite Worker 和固定 Model 验证接收、同 Loop 应用、精准取消、独立后续 Run、child 权限及完整输入 frame；本次两文件合计六项、158 条断言通过，无付费模型调用。


R10 SDK 提供 `getContext(sessionId,ContextQuery)`、`rewind(sessionId,SelectContextRequest)`、`includeResult(sessionId,executionId,IncludeResultRequest)`，均要求准入及可选 `context` capability。`rewind` 调用唯一 `/context/select` 入口，显式携带原 selection 和准确消息边界；include 固定原 execution/revision，不猜当前结果。请求使用生成的 closed schema，序列和 revision 保持 Decimal64，不自动重试、不重绑 Store/selection/命令。读取保留两个独立游标和未来来源字段，不推进全局 SSE cursor。

`compressContext(sessionId,{expectedStoreId,commandId,expectedContextSelectionId,focus?})` 与 `resetCompressionContext(sessionId,{expectedStoreId,commandId,expectedContextSelectionId,expectedCompressionId})` 使用同一 `context/commands` 准入和原连接身份，发送前私有克隆并验证 closed 请求。完整说明不按字符数裁剪。响应仅返回原 Command 的受理事实；实际 Run 终态、摘要记录和 reset 结果由后续准确查询核实。不可信或丢失回复显示 unknown，只查原 commandId，不自动换选择或再 POST。[默认 SDK/真实 HTTP 场景](../../apps/service/test/isolated/compression-configuration.test.ts)包含物理丢回复与完整说明，自动分支由可信宿主选择而不是 Client 配置。

公开纯 `validateRequest(name,value)` 复用构建生成的有限 closed schema，供薄入口在读取制品或创建 profile 前核对 JSON。它不联网、不赋予权限，也不能代替 Service 最终 Store、主体、CAS 或执行边界检查。

[SDK 上下文测试](test/context.test.ts) 覆盖准入/可选能力的零业务请求、closed authority、分页预算、精确序列与原意图；[真实上下文 HTTP 测试](../../tests/isolated/unified-agent/client-context.test.ts) 验证当前空闲选择和显式结果纳入。idle include applied 只表示来源保存，不表示新 Run 或外部效果重放。active include 必须携准确 `targetRunId` 与原 selection：accepted/result_queued 只代表等待原安全 checkpoint，原 Command applied 才表示已纳入；公开 Message 保留 `inputKind:result.include`。旧或缺少目标明确拒绝，不转向当前新 Run。[真实 CLI/便携 Desktop](../../apps/cli/test/context-active.test.ts)与[原意图反例](../../apps/cli/test/context-intent.test.ts)验证来源、未知只查原命令和零历史效果重放。


`readInteractionAttachment(interaction,{signal?})` 识别实际 `request.policy.check.kind=artifact`、`complete=true` 的公开 reference，旧 `policy.review` 仅兼容准确原卡片，固定原 Store、来源 Session、Interaction/revision、execution/attempt 和 reference 原 scope；不从正文、路径或 hash 猜授权。Artifact 请求使用当前已准入 Store，`expectedReference.storeId` 固定卡片的原 origin；恢复后两者分别核对。认证 HTTP 元数据核对后必须读到 EOF 并校验完整 SHA-256，再严格 UTF-8 解码。失败不生成回答，不推进 SSE cursor，不停止 Run。普通 JSON 响应预算不截断经明确 reference 准入的大正文；物理 TypedArray、字符串和可用内存限制仍存在。当前返回整份 Uint8Array，并在读取阶段保留 chunks、随后分配完整 body；不是固定内存流式展示。

[test/large-attachments.test.ts](test/large-attachments.test.ts) 使用实际 Core Auto ask_user、SQLite Worker、ArtifactStore 和 loopback Service 验证超过 17 MiB 的完整正文、scope/Session 拒绝、metadata/hash 与真实内容损坏检测，以及零 GET 执行效果。测试不会调用付费 Provider。

`@kite-ai/client/browser` 提供独立的只读 `BrowserClient`。宿主从配套页面取得 `pageIdentity`，连接同源 `/browser/v1/server`，随后读取空间、会话、view、固定上界历史和按需诊断；浏览器使用 HttpOnly Cookie，不持有 Native token。每个响应的 page header、instance/build/Store 必须与原准入一致，身份变化不重新绑定。401 续 Cookie 为 single-flight，同一过期代次只续一次，每个原 GET 最多重试一次；其他失败不重试。closed query、Decimal64 cursor、生成 schema、严格 UTF-8 和完整响应预算仍适用。

Browser 可选 `runs` 提供 `getRun(sessionId,runId,{signal?})`，固定 GET `/browser/v1/sessions/:sessionId/runs/:runId` 返回 `BrowserRunFacts`。Session、Run ID、当前 Store 与网络代次前后核对；合法恢复后的原 `originStoreId` 保留，不将出处改为当前准入。返回字段与 Browser View 的安全 Run 投影相同，配置字段明确拒绝，其他未公开扩展不进入返回；全局 additive response 兼容规则保持。缺 capability 本地拒绝，取消只释放该 GET；无通用全局 Run、query、POST、Native bearer 或配置读取。真实 Cookie／SQLite 原测试创建202个 Run，原 Run 不在最近200 View 中仍可精确读取，错 Session 拒绝且 cursor／Model／Job 不变；SDK 和 Gateway 的原完整用例归上述所属测试。

`getContext(sessionId,BrowserContextQuery,{signal?})` 使用当前选定上下文的双游标和固定上界，原 Store 由 gateway 绑定；请求不能声明 Store 或主体。`listExecutionOutput(sessionId,executionId,{afterSeq?,upperSeq?,limit?,signal?})` 只读取属于原 Session 的准确 Job，保留三种 stream、区间、字节量及 null。消费跨 stream 的 coalesced gap 时必须保留重叠区间并以本页最大 `throughSeq` 推进。两个入口分别要求 `context`、`execution_output` capability，页面切换或取消读取只释放所属网络；当前 Context 投影与 Job 输出不等于一次 Model 的实际请求或完整 Runtime event log。

`disposeNetwork()` 仅中断所属 GET/续 Cookie；`closeBrowserSession()` 先停止这些请求，再删除浏览器 Cookie 会话，均不取消 Run 或关闭 Service。网络读取和续期不推进 SSE 水位。该入口没有 mutation、SSE、配置或凭据方法。[BrowserClient 测试](test/browser.test.ts)覆盖真实 loopback HTTP 的身份、并发晚到 401、local 拒绝、预算及关闭；[实际配对](../../apps/service/test/isolated/development-web.test.ts)另核实 Core/SQLite 工作继续。

`listModelInputs(sessionId,{afterSeq?,upperSeq?,limit?,signal?})` 与 `getModelInput(sessionId,executionId,{signal?})` 需要 `model_inputs`。Native 还可显式固定 `expectedStoreId`，Browser 只使用准入的原 Store。目录逐页核准确 Store/Session、严格递增 seq、固定 upper、正常终态确认与 next cursor；`snapshotCursor` 是读时观察水位，可随活动变化。读取一个目标不能重新绑定另一调用。 Model 目录与输入／输出 Snapshot 的 `runId` 可为 null：仅用于 Core 已认证用途的 `authorization.check` 和 `session.title` 内部 Model，仍绑定原 Session、Command、root work 与目标 Execution，不补造 Run 或子 Agent。权限检查未封存请求时可列为 planned／unconfirmed，正文读取保持不可用；准备完成后原 seq 与固定上界内的分页身份不变。

完整请求入口使用 [model-input.ts](src/model-input.ts) 接收有限 stream chunks，直到成功 EOF 后核实 wire size/SHA、严格 UTF-8/JSON、静态生成 schema、原 request canonical size/SHA、requestId 与 executionId。正文不走普通 8MiB JSON 预算，取消、前缀、坏 hash 或身份都不返回成功 DTO。便利完整读取仍保留 chunks 并分配完整 bytes/字符串，受真实内存和平台表示能力限制。确认状态来自原成功回执，prepared/失败/取消不等于 Provider 接收证明；元数据保留原 adapter/settings、实际能力与来源、最终 dispatch authorization，opaque/未来/未记录事实明确 unavailable，不读取现在配置补造缺失字段。[真实 HTTP 反例](test/isolated/model-input.test.ts) 6/58 和 [实际 Core/Gateway 交接](../../tests/isolated/unified-agent/model-input.test.ts) 1/27 验证超过 17MiB 的完整消息与 schema、非法 metadata 必须取消未消费流、首块之后 producer 停住时取消/disposal 及时拒绝、历史 Rewind 后保持原请求、冷只读无 Provider/捕获/重放。

公开 `verifyModelInputSnapshot(value,signal?)` 和 `verifyModelOutputSnapshot(value,signal?)` 可供有限 IPC 的正文交接使用：先克隆原对象，静态校验 DTO、Decimal64 root work/cursor、canonical bytes/hash 和完整身份，再检查取消；调用者在 hash 等待期间修改原 alias 不能改写返回值。流读取也调用同一 verifier，不产生 renderer 专用宽松验证或 Runtime 权威。共享 [ModelInputs](../../packages/ui/src/model-input.tsx)只依赖这个公共 port，Native/Browser 均先确认敏感正文再读取。

Model 输入消息的可选 `images` 保留原 `mediaType/data`，参加完整请求的 canonical size/SHA 校验。2026-11-18 的带图历史读取失败通过补全 Service 响应 schema 和生成 DTO 修复，未放宽完整性检查。实际图片经 Core 与 Service 投影后的保真及图片篡改拒绝由 [Service 图片回归](../../apps/service/test/isolated/image-reading.test.ts)验证。

`getModelOutput(sessionId,executionId,{expectedStoreId?,signal?})` 在 Native 与 Browser 需要 `model_outputs`；Browser 只使用原准入 Store。公开 `Message.outputBody` 标明完整或不完整预览与实际字节量，全文返回原目标的 `ModelOutputSnapshot`，不会暴露内部 Artifact head。reader 复用完整 wire 验证，并通过 [model-output.ts](src/model-output.ts) 的公开 `verifyModelOutputSnapshot` 核实 canonical output hash/size、content/reasoning UTF-8 字节、状态与完整性；完整 Tool calls 只出现在成功输出，不完整前缀保持 `complete=false`。Node main/preload 可有限分块传输同一公开 snapshot，再由 renderer 用同一 verifier 完整核验，不能靠 IPC chunk 自报成功。 内部权限检查和标题 Model 没有聊天 Message，完整原输出仍由相同 reader 读取；Core 另核原用途、封存输入和完成结果证明，客户端不能按 `runId:null` 自行授予读取或执行资格。

局部取消、dispose 与关闭展示只释放所属 GET，不提交业务取消或推进 SSE cursor。[输出 Client 测试](test/isolated/model-output.test.ts) 3/31 覆盖完整正文、reasoning/calls、错误 EOF/hash/byte accounting/身份、停住的 producer 释放与零 POST；[实际 Core/Native/Cookie](../../tests/isolated/unified-agent/model-output.test.ts) 1/39 证明 17MiB 原文与冷历史只读。输入、输出和实际 settings/controls HTTP 组合 12/173 通过；这些证据不代替正式客户端与平台资格。

## 完整目录读取

自定义 HTTP 的 add 请求可包含仅指定 none 或 oauth 的 auth，以及公开证书的 DER Base64 字段 certificate。未设置认证方式时省略 auth。已手动配置证书的来源返回 manualCertificate 标记，供 Main 跳过重复信任提示。客户端不会将密钥值放进请求头配置，敏感值使用环境变量名。

Native 的用户 MCP 设置使用 `getUserMcpSettings({storeId})`、`updateUserMcpSettings(request)`、`getUserMcpOperation(commandId,{storeId})`、`cancelUserMcpOperation(commandId,{storeId})` 和 `listUserMcpTools({storeId,serverId,generation,afterIndex?})`，均支持取消读取。它们单独要求 `user_mcp_settings`，只接闭合 user DTO，不接受 Session、Workspace 或项目 scope。读写前后核连接 generation 与真实 Store；提交结果还核原 command ID、read-set 和完整 operation，网络或结果验证不确定时只报告 unknown，不自动重试。原 ID 查询／取消不创建替代操作；工具分页核同一 generation、连续 index 和准确下页 cursor。原 Session MCP SDK 方法继续服务实际运行时和历史恢复。

Native `listWorkspaceDirectory({storeId,afterSeq?,upperSeq?,limit?},{signal?})` 与 `listSessionDirectory({storeId,workspaceId?,afterSeq?,upperSeq?,snapshotCursor?,limit?},{signal?})` 返回具名页。Browser 同名方法不接受 Store，使用原文档准入身份。每页最多 200 项，序列保留 Decimal64；每次响应核 Store、冻结 upper、递增且不越界的 seq 和下一游标。未传快照约束时 snapshotCursor 是读时水位，可变化。传 Session 首 snapshotCursor 时须已有 `session_directory_activity`，每页另核相同水位，不将不同观察拼接成完整目录。

`listAllWorkspaces({signal?})`、`listAllSessions({workspaceId?,signal?})` 明确穷尽固定 upper 的所有页，没有任意总项目截断。只有完整成功才返回集合；重复 ID、范围/身份改变、游标冲突或 dispose/迟到页均失败，不发布前缀、不重绑定旧读取。原 `listWorkspaces/listSessions` 保留当前页兼容入口，不能用于完整目录或退出检查。Web 完整目录与 Native 完整退出检查应使用 listAll 方法。目录读取不执行模型、工具、恢复或 mutation，不推进 SSE 游标。

`session_directory_activity` 提供 `listAllSessionDirectory({workspaceId?,signal?})`，返回全部 `{seq,session,activity}` 项。activity 提供最后已保存消息的更新时间、准确 active／latest Run 的有限状态、排队与待输入数量，不是控制权。活动 Run 可提供 `sortAt`，桌面侧栏以此保持本轮开始时的顺序。旧服务可省略；`activity.updatedAt` 继续报告最新消息。活动 Run 还可含 `executionOwner: held/unheld/unknown`：这是 SQL 页读取后原 root 系统锁的独立观察，不属于数据库同 cursor 的快照承诺，也不证明业务终态或资源清理完成；旧 producer 可省略该字段。生成响应 schema 为旧 producer 保留 activity 可省略；已宣告能力却缺失则拒绝。完整 reader 固定首 upper 和 snapshotCursor，`directory_changed` 时丢弃整个前缀从0重读，最多三次完整扫描；持续变化明确失败，消费者保上次事实。错误水位、缺事实、取消和迟到结果均不发布前缀。旧 listAllSessions 的身份集合合同与旧服务兼容保持，不能从它的返回值推测目录活动。

[SDK 目录反例](test/directory.test.ts) 核对高于 Number 精度的固定上界、闭合输入、未来字段、错误身份/重复项、dispose 后迟到页，另核快照漂移／缺事实／坏时间和持续变化；[真实目录链路](../../tests/isolated/unified-agent/directory.test.ts) 另用实际创建的超过 200 项验证 Native/Browser 的完整身份、workspace SQL 过滤、真实事件时间与冷 readonly 读取。

目录 activity 的可选 `hasCreatedWorktree` 传递原 Session 已确认创建过 Git 工作树的历史事实；缺失保持缺失，不从 cwd、聊天文本或子会话猜测。它不表示目标仍存在，也不授予访问或执行权。生成 DTO／validator 与 Service 同源，原目录分页、身份和 snapshotCursor 合同保持。

目录条目的可选 `worktreeSource:{sessionId,workspaceId}` 传递同 Store／主体可见的唯一创建来源，供客户端只读导航。SDK 保留该字段及其缺失，不根据路径或历史标记生成关系，不新增查询或写入；原生成协议、分页与连接作用域检查保持。


Native 配置管理以可选 `configuration_management` 能力开放 `getConfiguration`、`patchConfiguration`、`repairConfiguration`、`putCredential`、`revokeCredential` 和 `getHostMutation`。可用数据读写固定原 Store 与 connection generation；只在数据不可用的诊断连接中，用户配置读允许省略 Store，坏 JSONC 保留 `raw/effective/snapshot:null` 和准确 ETag/错误。Workspace 请求只含已有 Workspace ID，没有文件路径。

写方法先私有复制并验证闭合生成输入，保原 command ID、Store 和 ETag，仅发送一次 PATCH/POST。无有效回执、物理断线、派发后取消或回执身份漂移都返回 `network_outcome_unknown`；调用者只能以原 ID 与原 Store 调用 `getHostMutation`，SDK不自动重试或覆盖 CAS。公开 HostMutation 保留 durable `originStoreId`、安全 scope/workspaceId/ifMatch；receipt 仅公开 ETag 或 opaque credential reference/persistence、有限失败码，不返回 secret、digest 或内部 safeRequest。普通 JSONC 编辑仍可保存不可路由的期望配置，后续 Run 按实际装配拒绝；Settings 选模约束另有验证契约。Browser Client 不获得配置或凭据管理方法。

[配置 SDK 测试](test/isolated/configuration.test.ts) 验证诊断/能力门禁、原 lookup、scope/CAS/kind/receipt 漂移、隐藏权威及 unsafe property path、本地零额外写入。[真实管理 HTTP 测试](../../apps/service/test/isolated/configuration-management.test.ts) 覆盖私有原意图、跨进程回执、原 Store 查询、两种已提交但无有效回执的请求、comments/unknown 保留、显式 repair 和临时凭据；[Browser 回归](../../apps/service/test/isolated/development-web.test.ts) 保持 cookie-only 只读范围。


模型设置不返回空的默认模型字段，凭据状态只核对查询指定的模型。Settings 模型操作使用 `getModelSettings(scope,{storeId,workspaceId?})` 与 `updateModelSettings(scope,{expectedStoreId,commandId,workspaceId?,expectedReadSet,operation})`。原安全观察的 readSet 不是权限；服务重算并核 CAS。`configured` 仅是 binding 配置合法性，不能当远端可用事实。readSet 为 null 时没有 Settings 写资格。SDK冻结原读取集合与单一操作，回执 `model_settings.update` 必须匹配原安全 marker；其 applied 可选 `receipt.postReadSet` 严格为完整四摘要、准确 scope 和与 etag 相等的 userEtag，只作原发布候选的后继证明，不授予自动重发。旧 applied 无证明仍兼容，其他 purpose 或 failed/unknown 携带证明均拒绝；坏 marker/丢响应为 unknown，唯一后续是原 `getHostMutation`。公开读取不提供文件路径/URL/opaque credentials；Browser 仍没有模型设置写入。`operation.kind:"effort"` 接受有限 `reasoningEffort` 或 null（清当前作用域），同样冻结原读取集合并核原 marker。目录的 `reasoningEffortSupport:"compatible_wire"` 只表示 adapter 可发送的词汇；缺元数据或 readonly reason 不得推导成可写，远端接受情况仍由实际执行决定。

用户级 `operation.kind = "contextWindow"` 按 `modelId` 更新正安全整数 `contextWindowTokens`。`operation.kind = "providerEfforts"` 按 `connectionId` 更新 `choices`，接受六档枚举的非空无重复子集。两者均用 null 清除覆盖。模型行分别提供实际上下文、原始长度和可编辑状态。连接的可选档位通过独立的 `providerEfforts` 返回，桌面对话根据连接身份取用。模型顶层 `reasoningEffortChoices` 仍表示可编码档位。客户端核对回执时匹配整个操作，包括目标身份和完整选择。


二进制 Artifact GET 的准入 Store 与原不可变引用 Store 分别校验。Service 的 `x-artifact-store-id` 来自 Runtime 实际 reference，SDK 返回 `reference.storeId` 并可通过 `expectedReference.storeId` 核原引用；恢复后的当前 Store B 读取原 A 引用时，不把 reference 重标为 B。完整 size/hash/scope 与 cursor 不推进约束保持，读取权限仍由当前宿主/Core 原链验证，不凭 hash 绕过作用域。

`createServiceLifecycleClient({endpoint,token,expected:{profile,instanceId}})` 提供独立于业务 API major/capability 与 Store 可用性的有限本机生命周期读取和关闭。目标必须在连接前选定；只接受当前 Service 的规范 127.0.0.1 HTTP 地址，不接受重定向、Cookie 或 URL 凭据。`getStatus()` 核 lifecycleVersion 和原 profile/instance，业务 major 不兼容仍可诊断；不会建立业务 Client 或创建任务。

`shutdown('if_idle'|'cancel')` 先读取并核原目标，再发送一次闭合请求。202 仅代表关闭已受理，进程退出和资源关闭由宿主另行核实；if_idle busy 保持原实例接纳。坏回执、物理丢响应或派发后取消返回 `network_outcome_unknown`，仅通过原 Client 的 `getStatus()` 核实，不自动重发、不改绑新实例。`disposeNetwork()` 只释放本 Client 网络，准入读取被释放后不能接着 POST。生命周期响应限制 64 KiB 并校验完整 UTF-8/JSON；BrowserClient 不导出该管理面。

[生命周期 SDK 隔离 HTTP 测试](test/isolated/lifecycle.test.ts)覆盖业务 major 2/数据不可用的原目标读取、错误身份/版本零 POST、busy 原错误、物理 socket 丢回复一次 POST、替换实例拒绝，以及准入期间 dispose 和超大响应。正式 daemon 目标发现、启动/重启和三平台制品仍由宿主集成负责。

`resumeJobReport(sessionId,reportCommandId,{expectedStoreId,commandId})` 是显式根Session冷报告恢复，要求独立 `job_report_resume` 能力。调用者先保存原报告及新申请身份；方法核对返回Command的Store、Session、commandId、kind和receipt原reportCommandId。网络丢回应或回执不可信只保留未知，后续使用 `getCommand` 原ID核实，不换ID自动重发。它不等同于继续对话的新run.start，也不恢复任意旧Execution或代替外部adapter核实。


`reconcileJob(sessionId, ReconcileJobRequest, {signal?})` 只向具备 `job_reconcile` 的原 Service 提交一次显式核实。请求固定原 Store、根 Session、executionId/resultRevision 与新 commandId，不接受 adapter/reference/input/owner 或用户自报结果。`decodeJobReconcileCommand` 是纯闭合回执校验器，可用于原 `getCommand` 返回值；调用者还必须匹配自己的原意图。accepted/null 不表示核实完成；verified 要求已知业务结果与 ended 监督，unresolved 不意味着未执行。坏回执和物理丢回应保持未知，只查原命令。见[协议反例](test/isolated/job-reconcile.test.ts)。


`resumeRun(sessionId,ResumeRunRequest,{signal?})` 要求实际 `run_resume` 能力。请求只含 `kind:"run.resume"/expectedStoreId/commandId/runId`，SDK 在异步准入前克隆原意图，使用 closed schema 验证并发送一次 POST；owner generation 是服务端内部边界，不属于公开请求。回执必须匹配原 Store、Session、Command 与 Run，accepted/null 不代表恢复完成。坏身份、坏回执或物理丢回复返回 `network_outcome_unknown`，只以原 ID `getCommand` 核实；`decodeRunResumeCommand` 提供纯闭合回执校验，调用者还须核自己的原身份，不自动重试或创建新 Run。[真实回环反例](test/isolated/run-resume.test.ts)核缺能力与错误身份零 POST、调用者修改 alias、closed authority、有限回执和物理断线。

`reconcileSession(sessionId,{expectedStoreId,commandId,expectedOwnerGeneration},{signal?})` 要求 `session_reconciliation` 能力，向独立 POST 提交一次原根会话状态核实。generation 仅绑定观察版本，最终锁／主体与整组事实由 Core 验证。回执区分 owner_held、unchanged 和 reconciled，成功不派发工作。

`reconcileSessionState(sessionId, { signal, lightweight, onOriginalView })` 用于 Native 选中或重连、TUI 明确选中及 CLI 继续已有会话。三个选项均可省略。默认返回完整 View。CLI 和 TUI 请求轻量核实，服务提供 `session_state` 时通过 `/state` 读取执行状态及有限的压缩信息，不附带普通消息历史。旧服务回退到 `/view`。两种路径都先读原 Session 与准确 root，以原 Store／root／generation 派生固定 commandId，提交一次后重新读原请求会话。即使 root 已结束也核其后代；空闲整组由 Core 返回 unchanged，不要求不存在的旧锁文件。失败保留原 commandId，不换 generation 自动重发；普通 GET／SSE 不调用此方法，Browser 无写入口。[SDK 回归](test/isolated/session-reconciliation.test.ts)核子目标／整组、空闲、一次 POST、错误和响应身份；状态规则归[恢复 owner](../agent/src/storage/sqlite/run-resume.README.md#会话恢复时的状态核实)。


`recoverSession(sessionId,{kind:"session.recover",expectedStoreId,commandId,decision:"interrupt"},{signal?})` 要求实际 `session_recovery` 能力，显式中断原根执行组的遗留工作。SDK 私有复制原意图，闭合请求不接受 owner、generation 或主体。回执只公开原 Store/Session、准确中断/结算/未知/取消/partial ID 集与 Decimal64 观察水位，核原 Command 和连接代次；私有 owner fence 不属于公共回执。物理丢回复、坏回执或错误身份仍为 `network_outcome_unknown`，不自动重发或转向新 Session。

`decodeSessionRecoveryCommand` 与 `decodeJobReportResumeCommand` 提供原 `getCommand` 的纯回执校验；调用者仍须核自己保存的原 ID/Store/Session 及报告目标。GET 不取得恢复所有权、不执行模型或工具。Session 中断不证明未知外部效果已经停止，也不解除它对新执行的阻挡。[SDK 协议反例](test/isolated/session-recovery.test.ts)核十类丢失/坏回执与原意图 alias；[真实 Service 强杀与物理丢回执](../../apps/service/test/isolated/session-recovery.test.ts)核原效果 ledger、partial、同 ID 幂等及零重放。


`getHostStatus({workspaceId?,sessionId?,signal?})` 通过可选 `host_status` 能力读取实际宿主诊断。原连接在 dataAvailability:unavailable 时仍能读取安全身份和宿主事实；不通过重连改变预期，也不把缺 Store 当空目录。query 使用闭合生成 schema，省略未定义 scope；返回值核原 instance/build/API/profileAccessKey、数据可用性/Store 与准确 scope，连接代次改变或身份不符局部拒绝。GET 不提交任务、改配置、建立 SSE 或推进观察游标。权限注册、Shell监督与发行/遥测事实均保持服务器定义，SDK不提升为执行许可。

[诊断Client测试](test/host-status.test.ts)核冻结query、显式undefined省略、原identity/Store/scope与局部取消，保持已有SSE/ACK。HostStatus采用有限闭合响应校验，额外字段或当前未定义资格只使本查询失败，不升级成其他业务失败，也不改变其他响应的既有可扩展读取策略。

Linux Shell 的准确 `linux_pid_namespace/linux_host_boundary_unqualified` 与 `linux_bubblewrap/host_scope_unqualified` 已进入同一生成 schema。SDK 保留尚未取得原生资格的诊断，不把资产 available 当执行许可；将该 Linux backend 的 qualification 改为已验 host_scope 会被闭合校验拒绝。读取仍绑定原连接与 scope，不推进 SSE 游标或创建业务工作。

`listUserSkills({storeId,afterId?,revision?,limit?,byteLimit?,signal?})` 经 `user_skill_catalogue` 读取 `GET /v1/config/user/skills`，返回独立闭合 `UserSkillCataloguePage`。固定 `scope:user`，无 Session／Workspace 参数或身份，来源仅可为 user，不接受 Workflow 查询或投影。消费者在第一份 revision 下穷尽分页再发布完整目录；用户配置变化、取消或连接身份变化使本次读取失败，不创建隐藏任务或自动重开。默认 Native 全局设置使用此入口，项目 Skill 的实际执行选择仍由原 Run 合同处理。

`readUserSkillDocument({storeId,skillId,skillVersion,revision,signal?})` 要求 `user_skill_document`，通过用户级只读端点取得 `UserSkillDocument`。请求与响应闭合，响应不接受路径或资源字段；共享 `verifyUserSkillDocument` 核准确Store／技能／版本／目录revision及1MiB UTF-8预算，SDK前后核连接身份。取消、旧版本或身份变化不自动重读，不推进SSE或改变执行能力；目录本身仍不附带正文。

`listSkills(workspaceId,{storeId,afterId?,revision?,limit?,byteLimit?,signal?})` 保留实际 Workspace 的 `skill_catalogue` metadata；`listAllSkills(workspaceId,{storeId,signal?})` 在第一份revision下穷尽全部页，返回同一完整page形状（complete=true/nextAfterId=null）。SDK私有复制参数，核原Store/Workspace、state一致性、严格升序和末cursor、revision及原连接代次；失败/变更不重试或重新开始目录，更不创建任务。取消和迟到读取仅影响本调用，SSE和lastAppliedCursor保持。

`SkillCataloguePage` 与HostStatus一样使用专门闭合响应schema，拒绝附加正文/路径/凭据字段；其他公共response的可扩展策略不变。available仅说明当前知识发现，不是Workflow activation、工具权限或未来版本预订；unavailable与有效空目录分别表达。单页字节预算不限制listAll的总条目数。

[verifySkillCataloguePage 与 verifyUserSkillCataloguePage](src/skill-catalogue.ts) 公开对应的纯校验入口，私有克隆输入后使用各自生成的闭合 schema，核指定 Store／revision、升序与页尾游标、state／availability；Workspace verifier 另核准确 Workspace。Native 的有限用户 IPC 页复用用户 verifier，不建立 renderer 专用宽松 decoder。两个入口的可选 nullable `source` 均拒绝附加路径；Workspace 页可携 project/user，用户页仅可携 user，origin 仍为 .agents/.kite-code/profile/configured。旧响应省略来源仍可消费，调用者不能补造它。该字段不改变知识选择、权限或目录的总条目范围。

Skill Workflow 的查询参数、投影、能力声明及执行入口已移除。目录只返回普通知识 metadata，拒绝旧 Workflow 投影，不提供激活资格。

每页读取前后通过 `verifyConnection` 核原profile/build/instance与Store；同endpoint被同Store的新实例替换也拒绝，不用原token可用性或未变化的本地generation冒充身份。调用开始即固定Store/参数，取消、身份变化或中途变更只丢本次目录，不替调用者自动重连。[Skill目录Client测试](test/skill-catalogue.test.ts)覆盖严格metadata、完整多页、scope/revision/cursor反例及替换实例零目录GET；[用户目录测试](test/user-skill-catalogue.test.ts)另核全局 GET 的完整分页、零观察游标变化，以及项目／Session／Workflow／正文／路径等越权字段的闭合拒绝。

## 固定上界的会话日志读取

Native 与 Browser `listSessionLogs(sessionId,{afterCursor,upperCursor?,limit?,signal?})` 使用生成的闭合 `SessionLogPage/Entry`，只有实际 `session_logs` capability 才可调用。Native 固定已准入 Store，Browser 只使用所属 page 的 Store 与 Cookie；query 不接受主体。optional undefined 字段省略，Decimal64、倒置边界、非法目标与 limit 在网络前拒绝；响应逐条核 scope、严格 cursor 推进、原 upper、floor/snapshot、complete 与 nextAfterCursor 一致性，以及准确 Model/execution 关联。单页流式收取不超过 512KiB，调用者仍可声明更小的通用预算；不足即报错，不发布 partial ready。

该方法不推进 SSE ACK、不自动提交/恢复业务、不把日志链接变为原 Model reader 的授权。下一页由调用者显式请求；观察取消只关闭 GET。公共纯/loopback [SDK 资格](test/isolated/session-logs.test.ts) 2/76 验证私有字段拒绝、BigInt 顺序、坏 scope/分页/Model 关联、原 query、optional undefined、流预算与 abort；真实 Store→Service→Native→Cookie→Browser 及冷默认 main 的资格归[Service owner](../../apps/service/README.md#只读会话运行日志)。


## Browser Files checkpoint 只读观察

Cookie-only Browser Client 的 `file_checkpoints` 能力由 Gateway 核对实际 `builtin.files` 的三个 version `1` Query 注册后提供。`listFileCheckpoints(sessionId,{afterKey?,limit?,signal?})`、`getFileCheckpoint(sessionId,pointId,{signal?})`、`getFileRestoreStatus(sessionId,pointId,restoreId,{signal?})` 只有 GET，没有任意 extension/action、原文件下载或恢复写入端口。参数不接受 Store/Workspace/subject；SDK绑定已准入 page 的 Store 与准确 Session，调用者仍须核选中的 Workspace。取消、页面释放与迟到响应只影响本读取。

`FileCheckpointPage`、`FileCheckpointDetail`、`FileRestoreStatus` 是闭合 DTO：外层 Store/Session/Workspace 表示当前观察，payload 中 checkpoint boundary 保存原 Store/Session/Workspace/Run/selection/trigger；Fork 的原来源不重标为当前观察。目录默认 50、最大 200，按原 keyset 严格升序；没有 frozen upper 或全目录 snapshot，满页的 nextAfterKey 可以导向末尾空页。详情包含精确路径、record revision、Artifact 引用元数据、baseline 与五种 preview status；Service 会完整校验 Artifact EOF/hash，并读取当前文件 postimage，因此读操作可能访问文件或返回 conflict/unavailable，不代表零文件读取。

恢复 status 分开保存 journal phase 与实际 carrier status。旧 v1 journal 严格保留原字段，新 v2 有必需 rootWorkSeq、nullable expected 与 confirmedPost wrapper；SDK不补 originStore、confirmedPost 或历史版本。Artifact 引用元数据没有带来媒体读取或执行授权。每个响应按通用流式字节预算完整解析，超预算拒绝，不发布截断结果。

[SDK闭合与loopback测试](test/isolated/file-checkpoints.test.ts)覆盖原来源、keyset、v1/v2/null journal、phase/carrier区别、额外私有字段、错 scope/ID、optional undefined、取消与字节预算；[真实默认 paired Service 资格](../../apps/service/test/isolated/file-checkpoint-browser.test.ts)覆盖实际两 Run checkpoint、Cookie Gateway、完整 preview、独立 Ask 后 journal、冷同 ID 查询、受保护路径/conflict/unavailable、未来 Query version 和非法 route。读取前后核 Provider、Command/Execution、change cursor 与物理 bytes，不借 mock page 代替业务资格。

## Native Files 恢复事实读取

Bearer `AgentClient` 的 `file_recovery` 能力提供四个有限方法：`listFileCheckpoints(sessionId,{afterKey?,limit?,signal?})`、`getFileCheckpoint(sessionId,pointId,{signal?})`、`getFileRestoreStatus(sessionId,pointId,restoreId,{signal?})`、`getFileCheckpointRecoveryBoundary(sessionId,pointId,{signal?})`。方法固定实际已准入Store与准确Session、完整closedDTO/Decimal64和连接代次，取消只结束读取；参数不开放任意Query/version/subject，optional undefined不发送。缺能力本地拒绝且零业务GET。

`FileCheckpointRecoveryBoundary` 是平铺current观察与selected aliases，`checkpoint`保原Store/S/W/Run/selection/trigger身份。当前boundary/trigger序列分别完整解析，先后关系严格，不能把原source seq当current alias。其存在不证明文件可恢复，不授媒体访问或Action许可。三个其他响应保原Browser共享DTO语义，journal/carrier状态不合并。[有限SDK测试](test/isolated/file-recovery.test.ts)与[实际默认Service两层Fork](../../apps/service/test/isolated/file-recovery-native.test.ts)分别提供协议和业务来源证据。普通restore Action、Fork和原Command GET保持既有接口，本片不创建持久two-leg intent或自动续发。

## 文件恢复的持久身份与显式两步

独立公开 leaf `@kite-ai/client/file-recovery-intent` 不导入 Node 或客户端宿主。`planFileRecoveryIntent`/`parseFileRecoveryIntent` 通过 WebCrypto 异步核 closed v1 metadata，冻结原 point、current Store/S/W/subject/selector、后端证明的 cut/trigger、适用的两条请求/Command/restore/newSession IDs 与准确 canonical Core SHA。两 leg phase 是唯一可变部分；raw Code 使用实际 `extension.invoke.actionId`，raw Fork 使用 `session.create.fork`，不能从 HTTP request 只删除外层 IDs 计算。metadata 解析不产生 POST 许可，SDK 不负责私有存储 I/O。

`prepareFileRecoveryLeg` 只接受明确继续、已解析原 intent 与当前实际身份/selector；其进程内 WeakMap hot permit 一次使用、不能序列化。`submitFileRecoveryLeg` 先收到持久 submitting 确认，再重新核真实 currentScope，最后最多一次原 POST；持久失败或 scope 漂移不发送请求。调用者必须在首 POST 前一次持久全部适用 IDs/digests，并提供实际 private journal 与 current GET；重新打开、关闭面板、POST/GET 丢回复和旧 Store 都不会自动 mint 新 permit 或替换 ID。

Code 的成功需原 Command 身份/subject/raw SHA/receipt 与原 v2 journal、实际 succeeded runless carrier、rootWorkSeq 和逐文件 confirmedPost 一致。Fork 的成功需原 Command、新 Session、原 selection/cut 和 closed 八字段 namespaceReport 一致，`omittedExtensionState:false` 是合法值；报告 mode 仅 copy/rebuild/omit。[共享校验](src/fork-receipt.ts)允许复制和重建各自部分省略，非对应模式的成功计数须为零，总省略标志须与各行一致。冷 `lookupFileRecoveryLeg` 只调用原 Command/status GET，缺失、malformed 或 foreign 保 unknown/read-only，不自动 POST，也不把已知终态降级。

both 的 Fork 还要求当前 `codeProof` 与实际新读 `currentDetail`：closed outer current Store/S/W、完整原 checkpoint canonical 一致、全部文件 unchanged，路径唯一且覆盖原 succeeded Code journal 的每个路径。当前公开 Schema 已验证的可选 `textChange` 可随文件详情保留；它是有界展示资料，不替代 unchanged 状态、原基线或逐文件成功证明，其他未声明字段仍拒绝。允许真实 empty journal/detail 和额外 unchanged 路径，不增加 quota 或要求等长。原 Code 历史成功不足以证明当前磁盘；外部编辑或后来 completed Run 仍可使第二步不可继续。该纯输入校验补结构与已知路径完整性，不对注入数据来源作密码学证明；实际 CLI/Native driver 使用原有限 GET，并核前后 scope/selector。最后读取至 Fork 的变化、跨文件/跨 leg 原子均不由 SDK 保证。

历史已知终态不会因读取失败降级，调用者不能据 `lookupFileRecoveryLeg` 保留的旧 succeeded phase 推造新的完整成功提示或文件数量。[CLI Host 的只读完成读取](../../apps/cli/README.md#files-三范围恢复-caller)在私有观察副本上重新核两腿的准确原证明，缺证明仍不发布完整成功；计数来自该次已核验 restore journal 的实际文件终态，不来自预览。此读取不改变 SDK 的 hot permit、显式第二步或持久身份合同。

[纯合同测试](test/isolated/file-recovery-intent.test.ts)当前 13 项 180 条断言；[真实 packaged default](test/isolated/file-recovery-intent-default.test.ts)当前 1 项 165 条断言，2026-10-04 组合 14/345/0。actual source candidate `terminal-d2889750326d67556f4f4c0034e9f0d7e99cba0a3a52780c5377fc2e00fd3003` 核三范围、独立 Ask、两次物理 POST 丢回执、一次 GET 正文丢失、冷原 GET-only、完整 364003 字节 BOM/CRLF 与真实新 inode；后续同 S distinct completed Run/selector 未变及外部编辑均阻止 Fork，零新恢复 POST、保 Code succeeded/Fork not_started。Provider 36、五个恢复 POST 各原 ID 一次、冷 cursor 512 不变；仅固定本机 loopback Provider，不代替实际 CLI/TUI/Native 窗口、独立安装或全 §35。


Provider Settings 的 `getProviderSettings({storeId})` 与 `updateProviderSettings({expectedStoreId,commandId,expectedReadSet,operation,secret?})` 属于同一可选管理能力。新建连接或给已有连接新增模型时，可以在 `operation.initialModelSettings` 中按 `modelNames` 的非重复子集给出 `name`、`enabled` 和可选的正整数 `contextWindowTokens`。SDK 发送前拒绝不属于本次模型列表的名称、重复条目，以及删除、本机登录通道和发现请求上的初始设置；服务进一步拒绝指向连接已有模型的名称。已有连接的 upsert 可用 `modelChanges` 按原路由 ID 修改模型 ID（`newName`）、别名、启停或上下文，用 `effortChoices` 设置该连接的思考档位。上下文和档位的 null 表示恢复继承值。模型设置视图可返回 `models[].alias`。新增时 `initialModelSettings` 可携带字符串 `alias`，修改时 `modelChanges` 还允许用 null 清除别名。别名仅用于显示，不改变模型绑定或有效配置摘要。修改模型 ID 会生成新路由，目标名称不得与本连接已有或本次新增的名称重复。原模型参数、快速模型和用途引用在同一写入中迁移，历史运行保持原绑定。服务核对模型归属及覆盖权限，与新增、移除和连接信息一起校验并发布同一配置。删除单个模型时可在指向已有连接的 upsert 中携带 `removeModelNames`：SDK 发送前要求非空、去重、去首尾空白后非空且不超过 256 字符、不含换行或 NUL 的精确模型名称，不能与 `modelNames` 重叠，也不能用于新建连接、删除连接、本机登录通道或发现请求；服务拒绝未知名称并在成功删除时清理匹配的默认及角色引用，Desktop Main 暂停并解绑对应的本机定时任务。SDK 保留并核原 provider marker、operation/readSet 和两个介质的 receipt；只发送一次 POST，未知只允许原 `getHostMutation`。公开 receipt 的 `opaqueRef` 仅在凭据已存时出现，可用于准确 revoke；Native renderer 投影不取得它。`canonicalConfigurationRequest(kind,input)` 是非秘密本地原意图 codec，不提供权限或网络操作，Provider journal 禁止 secret。

`startRun/followUp` 的可选 `reasoningEffort` 使用生成的八值闭集：low/medium/high/xhigh/max/ultar，另保留已有 none/minimal；它是本次原命令语义并参与 canonical 摘要。模型目录提供六档可选值，旧值仍可读取和显式提交。`steer` 可携带同样的 `modelId/reasoningEffort`，显式 `resumeRun` 可携带 `modelSelection`。SDK 按原意图校验和提交，路由由 Service 解析。远端支持由实际模型请求确认。

## 完整后台执行目录

`getExecution` 的可选 `agentSpawnDisplay` 让调用方随创建回执读取原派发的头像序号，无需先取完整目录。旧服务缺少该字段时仍可读取原回执。

`listBackgroundExecutions({storeId,workspaceId?,rootSessionId?,executionId?,afterSeq?,upperSeq?,snapshotCursor?,limit?,includeSourceTool?})` 读取公开 `/v1/background-executions` 的原 Job 目录。`listAllBackgroundExecutions({workspaceId?,rootSessionId?,includeSourceTool?,signal?})` 冻结当前连接 generation/Store，读取所有固定 Decimal64 upper 页面，并沿同一 snapshotCursor 核对。`directory_changed` 丢弃整个前缀后最多尝试3次完整扫描，两次重试前分别等待25／50ms，等待可被 AbortSignal 立即结束；持续变化明确失败，不无限重试，也不拼接不同快照的前缀。单次成功扫描无累计页数上限。返回 `BackgroundExecutionItem[]`，页面 Store 核当前准入；每项 Execution 保原 originStoreId，父 Run 与精确 child-start Run 按该原出处／root-work 核对，实际 Session/root/Workspace 保持。恢复根资格由 Store 的真实 root creator 与血缘证明决定，SDK不从旧来源推断控制许可。重复身份、错序、作用域和绑定冲突均拒绝完整结果。目录不包含 input/result/config/reference 正文，读取不发送 POST或推进ACK。 新权限检查和标题生成保存为 Model，沿该 Job 目录自然不产生 child 项，不依赖客户端隐藏。[有限 Client 测试](test/background-directory.test.ts)覆盖重扫上限、退避取消与完整身份反例；[真实 HTTP/Store](../../tests/isolated/unified-agent/background-directory.test.ts)覆盖超200原 Job、后代与公开物理恢复。

原生和 Cookie Browser 的目录 reader 均可显式请求 `includeSourceTool:true`，完整扫描的每页保持该选择。可选 `sourceTool` 含直接父工具的 ID／定义／版本，并可携带准确父 Shell 调用的 `background:true` 、从原回执验证的 `continued:true` 或内置创建子 Agent 的稳定 `agentTarget`，ID 必须等于该 Job 的 `parentExecutionId` 且不能指向自身；闭合 validator 拒绝额外正文。缺字段的旧响应仍可读，不补后台身份；来源本身不授予停止或子会话读取权。默认请求不改变既有响应结构，实际事务与来源边界见[Store owner](../agent/src/storage/README.md#跨会话原-job-目录)。

后台目录在隐藏内部 Job 前确定已扫描区间。`nextAfterSeq` 可越过最后一条可见记录，也可出现在全隐藏页。Native 和 Browser 沿同一快照继续读取，验证游标越过上次请求位置、覆盖本页可见记录，并严格低于固定上界；其他目录仍按末条可见记录验证后继。


## 终端展示的只读 metadata

同源 `Message.agentResult` 保留实际触发父续 Run 的子结果 Source ID、carrier Execution／revision、child Session／可核 Run、名称、终态与正文完整性。`Run.agentContinuationOf` 和 `Message.agentResult.parentRunId` 共同指向核实的派发轮。客户端可在会话状态先于回执到达时识别这条回复链。同批续跑可携带 `completionBatch`，只包含已接纳到本轮的报告。父原轮 active 接纳不生成独立消息。SDK 只按生成 schema 读取，不根据当前 Run 状态改判历史接纳，也不把这类系统展示消息当作用户输入或模型回复。`contentComplete:false` 只代表当前 content 未交付完整结果，完整阅读继续使用准确原任务入口。服务和持久来源证明归 [Service](../../apps/service/README.md#终端展示的新增只读字段)与 [Store](../agent/src/storage/README.md#人类工作与完成报告事务)。

根会话的空闲自动汇总若能在接纳时核实同一 Store、主体、会话及上下文选区中最新已应用的用户首消息，就在 `Run.conversationTurnId` 和 `Message.agentResult.conversationTurnId` 投影同一个用户 Turn ID。该值是开启用户轮的 Run ID。同一用户轮可包含多个按时序交付的执行段，各自保留原 Run、报告来源、授权与恢复身份。后续用户输入不会移动已接纳的汇总。旧报告或缺少可核实归属的记录可省略该字段。

同源 `Message.agentMessage` 表示已验证接收的普通 Agent 邮件，保留原 mail ID、发送 Session／Tool Execution、发送者名称与 `contentComplete`；system 消息的 content 为完整展示正文。SDK 继续沿生成 validator 读取，不猜发送者、不把邮件改成用户输入，也不重新发送邮件或启动 Run。Native 由该元数据归入原接收轮次的处理过程；来源和 Artifact 读取仍由 [Runtime owner](../agent/src/storage/README.md#统一消息接收)负责。

同源生成类型包含 Tool `toolCallId/toolInput`、实际 `compressionProgress`、模型 `connectionId`及 Files `textChange`。Files decoder 核 UTF-8、有界 preview、truncated 与实际行统计，不把展示片段当恢复 bytes；SessionLog 只放行类型／category均匹配的 `builtin.files/checkpoint/<64hex>/point`，其他动态 key 仍不可见。[Files](test/isolated/file-checkpoints.test.ts)与[SessionLog](test/isolated/session-logs.test.ts)保留原身份、分页、拒绝与零效果断言。


带有 `rootSessionId` 的 `listBackgroundExecutions` 和 `listAllBackgroundExecutions` 支持 `projection=children` 或 `projection=environment`。前者读取子任务载体，后者还包含由原 Tool 证明的后台 Shell。固定水位、主体和来源验证保持原语义。旧 Service 拒绝可选投影时，完整 reader 退回原根范围读取。

Cookie Browser 也提供 `listBackgroundExecutions` / `listAllBackgroundExecutions`，沿原 `sessions` capability 读取具名 `/browser/v1/background-executions`。浏览器只发送 Workspace/root Session/Execution 与分页条件，当前 Store 由 Gateway 注入；Store/subject authority 注入在请求前或 Gateway closed query 拒绝。完整 reader 复用有限重扫的 snapshot collector，核原执行、来源、child-start 绑定、Decimal64 上界与跨页重复；恢复来源不重标。它没有任何执行控制方法，原输出继续使用准确 Session/Execution 的 `listExecutionOutput`。对应 [Browser 反例](test/browser-background.test.ts)与[真实 Cookie 消费者](../../apps/service/test/isolated/development-web.test.ts)分别验证完整性和实际只读边界。

`getContextEstimate` 只读上下文估算，闭合查询与生成 schema 核 Store／Session／原请求身份、合法计数和测量加估算的关系。默认读取当前上下文，可复用对应回合的保存值。`atTurnEnd: "true"` 只读取该原 Model Execution 所属回合保存的结算值，缺少时返回 `context_estimate_unavailable`。调用者可显式传入 `includeBreakdown: "true"` 读取本地分项估算及有界名称。模型设置和上下文估算可通过 `includeModelBinding: "true"` 读取当前与归档模型配置的摘要。SDK 核对估算是否请求了该字段，且只在有实测基线时接受归档摘要。Client 核对该回包与查询选项、名称列表与计数的一致性。读取不修改实际用量或发起模型请求；错误不转成零或旧请求实测值。完整字段由[Service schema](../../apps/service/src/http/schema/index.ts)生成，口径见 [Core owner](../agent/src/context-estimate.README.md)。

公共 `Message.compression` 只读传递原压缩身份与 running/completed/failed/cancelled/unpublished 状态；`SessionView.compressionProgress` 可携准确摘要 Execution ID。字段由同源 Service schema 生成并校验，不消费结果或触发摘要；模型成功不等于摘要发布，缺字段不由正文或 UUID 前缀猜测。[真实 Native HTTP 回归](../../apps/desktop/test/isolated/native-transcript-dom.test.tsx)核中途摘要、后续工具、实际 Run 最终提交与冷历史。

审批答案统一为 approve + 原卡 `optionId` 或不带选项的 deny。`readApprovalOptions` 仅从服务端冻结的 `request.options` 读取选项身份和完整 presentation，拒绝缺少单次选项、重复 ID 或畸形展示；它不解析领域范围、不计算授权 ID，也不产生执行资格。CLI、共享 TUI 和 Native 使用同一个 reader，Web 保持只读。

## 精确办公文件交付

SDK 在会话首窗和产物查询中发送 `x-kite-reply-links: 1`。支持该请求的 Service 可在轮次文件上返回两个可选的 `replyKeys` 摘要，供[桌面文件卡](../../apps/desktop/src/native-reply-files.ts)匹配工作区相对路径和本机绝对路径。最终消息归档另有可选的 `replyTargetKeys`，将原消息身份及每个核验过的链接目标绑定到同一份快照。配对桌面在点击时可向 `queryOutputFiles` 传入 `runId` 和选项 `includeStagingKey`，通过 `x-kite-staging-link: 1` 读取原 Job 暂存路径的 `stagingKey`。旧服务和无来源的交付可以缺省。摘要不属于 `OutputFileTarget`，不能用于下载或放宽读取资格。

`listOutputLibrary` 在对端宣布 `output_library` 时读取已授权的跨会话产物目录。接受文件名或来源标题搜索、文件类别以及上一页的 `next`。SDK 核对连接代次和 Store。目录条目同时携带根会话与精确原产物 target，前者用于导航，后者用于原件读取。 [Service owner](../../apps/service/README.md#办公文件交付与输入引用)

`removeOutputLibraryFile` 要求 `output_library_removal`，使用精确交付 target 提交资料目录移除，并核对返回的 Store、连接代次和 target。相同请求可安全重试。 [Service owner](../../apps/service/README.md#办公文件交付与输入引用)

`output_files` 能力提供 `queryOutputFiles/resolveOutputFile/retryOutputCollection`，目标始终携带 Store、Session、fileId 和原 locator；`queryOutputFiles` 可以在对端声明 `output_file_path_keys` 时通过 `includePathKey` 请求供列表去重的路径键。对端声明 `output_file_content_hashes` 时，可独立通过 `includeContentHash` 请求 Artifact SHA-256 以匹配同名附件。普通列表排除生图工具的原图。对端声明 `generated_image_outputs` 时，`generatedImagesOnly: true` 只读取[生图交付](../agent/src/business/output-collection.README.md#生成的图片)，使用独立分页，不混入普通文件或收集进度。列表只读固定来源元数据，不递归扩展轨迹或猜测 latest。分页最多50项，已指定 Run 只展示原 Run 产物；Fork 下载沿验证后的原 Artifact Session。响应核当前连接代次、目标和引用大小/MIME，不改变原模型工具或协议版本。

`readOutputFileStream` 使用认证 Artifact HTTP 二进制流，核全部响应头和总长；调用方必须只写临时文件、增量核完整 SHA/size 后发布，并在失败、提前退出或取消时调用 cancel。SDK 不把文件整体塞进 JSON/base64，也不将 Blob 路径交给 Renderer。`prepareInputFromOutput` 复制精确选择到新合法 input import，`prepareWorkingInputs` 在命令提交前核验并绑定已有 Artifact 原件。POST 不自动重试或更换 ID，未知结果按原身份查询与重入。实际闭环与不覆写编辑行为由[真实 HTTP 回归](../../apps/service/test/isolated/output-files.test.ts)验证。

Native 本地 PDF 只读预览使用 `renderLocalPdfSnapshot`，仅允许明确回环 IP endpoint，沿现有认证、禁止重定向、连接代际与 OutputPdfPage 响应检查。快照请求不包含磁盘路径、写回授权或产物身份；服务端仍验证有界 bytes/hash、会话与 Store。它是 UI 读取适配，不是新增 Agent 工具或协议版本。

`getWebSearchSettings` 的可选 `bindingChoices` 只含从符合搜索条件的模型连接派生的标识和显示名。客户端不按模型、预设或网址自行补全候选。空列表表示没有可绑定连接，缺少字段时不推断手动绑定能力。保存时用 `webSearch: {mode: "provider", providerId}` 引用当前选项的 `id`，`searchProviders` 传空数组，不传密钥。自动和停用模式、原 readSet、命令幂等约束继续生效。可选 `testWebSearch` 可在首条业务消息前显式传 `modelId` 验证本会话连接。`derivedDeepSeek` 仅描述自动选择的备用状态，不能授权派发。[设置与 HTTP 验证](../../apps/service/test/isolated/web-search-http.test.ts)

Shell 审批只从冻结策略中的 `shellAccess` 读取文件目标，单次外部工作树创建或编辑读取 `shellWorktreeTarget` 中的动作与目标。冲突、非法或范围不符的目标不会作为已核实路径显示。TUI 和桌面端分别标注输入和输出，识别 Windows 盘符，模型参数不能替换可信目标。

Shell 审批范围从已封存策略解码，附件权限由执行身份及有效选区决定。命令输入不能自行填充授权说明。
