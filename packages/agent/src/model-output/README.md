# Model 完整输出

[普通模型派发](../execution/dispatch/model.ts)可向宿主提供限本次执行的同步正文观察。仅收到普通助手正文增量时提供已拼接的文本引用，跳过压缩、图片观察与可用性投影。观察失败只结束该观察，执行退出时清理。写入仍按原通道顺序和检查点策略进行。观察层没有等待磁盘写入或客户端消费的队列，不改变工具派发、完成或取消语义。见[运行时回归](../../test/isolated/model-output/live-reasoning.test.ts)。

[中立输出链](../model-output.ts)保存实际 Model 的 text、reasoning 和原 ToolCall JSON。普通小响应继续使用 inline 字段；超过 64 KiB 时转为原 Model Execution scope 的不可变 Artifact linked segments。这个阈值只决定存储形态，不拒绝、截断或累计限制响应。每段文本最多 32 KiB JavaScript code units，JSON 精确保留跨段／跨事件的 surrogate；完整 UTF-8 字节计数按拼接后的实际文本计算，不把跨事件 emoji 算成两个替换字符。内容不作为新的权限来源。

Adapter 可在成功 `finish` 携带中立 `continuation: Json`。Core 不解释其中的 Provider 项、加密 reasoning 或调用 ID，不把它变成显示 reasoning、Tool 参数或授权来源；完整成功流才写入同一私有链的分块 continuation，保持 JSON 值。即使可见文本很短，也启用 Artifact 链，因此返回 continuation 的自定义 Runtime 必须提供 Artifact 端口；缺少能力会明确失败，不能静默丢弃状态。取消、流异常、重复调用 ID、截断工具批次及未完成压缩不建立可重放的 continuation。非空纯文本 length 按正常长任务续接保留成功的文本段与其 opaque continuation，下一次请求由新 Model Execution 发起。完整历史按原 Model scope 验证后恢复该字段，跨工具轮次和冷重开继续交给 Adapter；匹配 Provider/模型及 wire 协议由 AI owner 校验。公开输入/输出 Inspector 与 Message 不返回 opaque 内容；公共 Artifact 下载入口拒绝私有 model-body/model-output 引用，即使调用者从回执 hash 推导其 ID，内部完整读取不受影响；输入 bodyHash/bodyBytes 标识去除该私有字段后的公开 request 投影；公开输出同样先投影为 `content/reasoning/toolCalls/complete`，工具调用只保留 `id/name/arguments`，再计算 `bodyHash/bodyBytes`；内部工具名与参数映射 `ToolCall.model` 和 opaque continuation 继续保存在原记录中供模型历史展开使用。HTTP schema 与客户端接收到的正文因此与摘要一致，不扩大公开协议或放宽完整性校验。公开客户端可独立核实该投影，原完整请求及其回执 hash 在私有展开路径验证。显式恢复使用私有完整请求，不从公开 Inspector 投影重放。

超过内联阈值后，[输出写入器](../model-output.ts)立即封存已有前缀，随后合并同一频道的小分片。首个频道内容立即保存。后续累计 32 个分片或达到 32768 个 UTF-16 码元时写出。等待下一条事件时，若 16 ms 内没有新事件，主动保存尾段。消费端最多预读一条事件，写入串行完成，频道切换、工具调用、续写和正常结束均保留顺序。见[停顿与取消回归](../../test/isolated/model-output/checkpoint-stream.test.ts)。流异常时在授权仍有效的情况下尝试保存尾段，取消或进程中断只能保证已提交前缀。重复提交同一活动检查点仍核对权限和版本，消息与分段都相同时不追加修订。见[输出回归](../../test/isolated/model-output/output.test.ts)。

只有一个 producer；每次段发布和有限 Store 检查点都被 await，没有无限正文队列。Artifact 使用固定 MIME、完整 hash/size 和准确 Store/Session/subject/Execution scope。新节点封存上一准确 reference 与连续 seq；Worker 收到有限 head、计数和明确不完整的 preview，不反复收到增长全文，也不改变原 Worker 控制／正文容量。完整便利读取受真实内存与平台表示能力限制，不另造 token 或总输出预算。

`ModelOutputReference` 是私有 Store／Core descriptor，不是公共 ArtifactRef。`Store.getModelOutputSnapshot` 在一致读里核原 Model、Run、Command、root work、subject 和 child ancestry，再封存当时准确 head。成功的原 partial Message 保留原 id/seq，原位结算为 complete；没有 partial 时才新建消息，避免已成功后仍留下另一张 incomplete 卡。result 与 Message 指向同一 head，不在 SQL 多列复制全文。最终 SQL 核实际登记 metadata 和已确认的当前检查点；正文文件读取／JSON 解析不进入派发或终态事务。

[运行时快照读取](../runtime/artifacts.ts)对未完成的分段输出复用[有界登记查询](../storage/sqlite/model-output.ts)。批量查询前先核对输出与快照的 Store、会话、主体及执行身份。同一次查询按原主体和执行范围取最多 512 段、合计最多 12 MiB 的候选引用。读取仍从已封存的 head 核对完整链、每段引用和内容。超出批量上限或存储未提供该能力时沿原链逐段核验。[并发回归](../../../../apps/service/test/isolated/multi-session-stream-load.test.ts)覆盖持续流式输出与并行快照读取。

[Trajectory Evidence](../trajectory/README.md)从原事件封存的 head／可见前缀构造私有 snapshot，复用 Runtime 的同一 `readSealedModelOutput` 及公开投影；后来完成或换 head 不升级旧游标，也不公开 continuation／内部工具映射。原完整输出回归另通过此路径读取 17 MiB；[流式回归](../../test/isolated/model-output/trajectory-evidence.test.ts)核完成后旧 prefix 字节保持、取消及零新 Model 调用。

事件 phase 与输出完整性独立：取消请求的 cancelling 和恢复后的 outcome_unknown 不能把保存前缀升成 complete，只有原 succeeded 结果提供完整输出。当前读取 Store 与封存 Model 的原出处分别校验，恢复后的旧材料继续沿原 head 和 Artifact 身份读取；不会用当前 `getModelOutputSnapshot` 替换旧事件。Tool／Job 输出、Files 预览和 Verification 材料各走 [typed Evidence owner](../trajectory/README.md)，不复用 Model 私有正文的公共 Artifact 下载权。本轮完整材料与生命周期回归结果统一记录于该 owner。

轨迹第一方输出存在性仅取同次原输出的准确计数：Artifact 使用已登记 `ModelOutputReference.contentBytes/toolCallCount/complete`，内联使用明确正文及有效工具数组；大输出的 preview 不能证明无正文或无工具。字段缺失、不完整前缀和未读取正文分别保留，不用“空字符串”统一解释。纯工具成功输出可精简展示，但原 Model 输出链、Message、正文和工具请求不删除，版本不变。

取消、远端失败或没有完整 finish 时保留已接收、成功发布的 prefix，`complete:false`；不伪造总正文，也不把完整外观的 ToolCall 当成工具授权。ToolCall JSON 可分段，但只有真实成功完整终态和全文校验后才能成为 Loop 的完整调用。尚未确认的持久前缀不自动重放 Model 或工具。Artifact 发布／确认丢失仍按真实未知处理，不把无法登记的内容冒充持久成功。

完整读取按实际原 Execution 派生 authority，逐段核 scope、连续 seq、无循环、hash/size/MIME、严格 UTF-8/闭合 JSON 与内容计数；损坏、错误 scope 或取消不返回成功前缀。历史和下一次 Model 的完整展开由 [Runtime](../runtime.ts)完成，保持原 source ID，不用当前配置、当前模型结果或摘要替代原文。HTTP/Client 的完整正文读取与便携 UI 按需展示由各自 owner 验证；私有 head 不进入公共 DTO，也不把 preview 冒充已加载全文。

同 Loop child 的大最终正文通过原父 carrier Job 的 execution-scope Artifact 返回。Runtime 核真实 carrier/child、父 Execution、原 Operation Command 主体与 root work，再发布完整 UTF-8；Job 结果只保存有限说明和中立 `modelContent` 引用。父 Model 的结果 source 仍为原 carrier/resultRevision，以低权限结果展开全文，不复制 child 历史到父 Session，也不从父 Tool Command 猜 carrier Command。这个读取／发布不创建新 child 或模型调用。[实际父子回归](../../test/isolated/model-output/child.test.ts)核 17MiB、原 carrier scope、完整 tail 与下一父请求的原 source ID；普通结果只读不会消耗第二次调用。

权限系统 `authorization.check` 的原始输出直接保存在唯一无 Run Model Execution；小输出保存完整正文，大输出沿原 Execution scope 的不可变 segment 链保存。Core 验到完整 EOF 后解析有限 `decision/reason`，原全文 hash、descriptor 摘要、Model ID 和答案组成[检查输出凭据](../authorization-check-output.ts)，发布到同一原 Execution scope；结果顶层保存 `authorizationCheckOutput`。SQL 复核准确 target/policy/输入绑定、prepared 请求、completed 结果独立 digest、空工具、完整 descriptor 和凭据登记，不能以 preview 授权。完整但语义无效的模型回复保留原真实完整输出，决定为 unavailable；记录篡改必须拒绝，不能变成仅人工放行。不再解析旧 `authorization.review` child/carrier proof 或旧输出凭据；仅接受新版通用检查回执。Inspector 不依赖虚构 Run 或 assistant Message。

[实际输出回归](../../test/isolated/model-output/output.test.ts)使用临时 SQLite Worker／Artifacts、固定 Model 和本地无害 Tool，验证至少 17 MiB、544 个分块进入下一次实际请求、原 source ID、唯一完整 Message、cold readonly、Unicode 与 ToolCall 参数、取消／失败 prefix、错误 scope／损坏零后续 Provider；测量真实 Store 请求参数，检查单帧有限、部分输出提交总字节不随全文平方增长。本机证据为 macOS，不建立外部付费 Provider 能力、其他平台或发行安装资格；大 child 输出 carrier 由 Runtime owner 另作实际回归。

恢复后，当前连接 Store 与原输出链出处独立校验：公开 snapshot 仍标当前 Store，私有 Store snapshot 从真实 Model/Run/Command 链封存原 `originStoreId`，每段 Artifact 仍核原出处与完整内容。读取旧历史和随后显式新 Run 的展开都通过相同完整链验证；不改写 origin，也不消费旧 planned/unknown 工作。[真实恢复回归](../../test/isolated/restored-media/read.test.ts)覆盖原大输出、大输入、Tool 正文和新 Run；[同 Loop child 回归](../../test/isolated/model-output/child.test.ts)同时核恢复后原 child/body/carrier 来源与新父 Run。

[同一输出回归](../../test/isolated/model-output/output.test.ts)另核超过单段的 opaque continuation、工具调用 ID、关闭重开后的下一用户轮、输入/输出 Inspector 不泄漏，以及不完整 finish 零工具派发和无 continuation。测试使用固定 Adapter 与本地 SQLite/Artifact，不调用付费 Provider。

[Service/Client 真实往返回归](../../../../apps/service/test/isolated/responses-loop.test.ts)覆盖带工具名与参数映射的 Responses 小输出、Chat 大输出：完整正文通过公开摘要校验，冷读保持原摘要，下一次真实 SDK 请求仍恢复原模型工具名和参数，Responses sealed continuation 继续保留，原工具效果不重放。测试使用本机受控 SSE Provider，不代表外部模型或 Native 窗口资格。

网页搜索的检索来源和正文引用使用独立、带修订的执行级 Artifact，读取时重新核对原命令主体、Session 和 Execution。公开 ModelOutput 仍只返回原有回答投影，私有续轮材料继续按原链处理。每个查询块 64 KiB、整次模型或工具 Execution 1 MiB；块内 UTF-16 范围与原文指纹一起校验。[Web Search 证据](../web-search-evidence.ts) · [跨包流程与验证](../../../../docs/development/flows/web-queries.md)

DeepSeek Chat 新产生的思考随原 Model Execution 保存，进入普通输出的 `reasoning`。完整输出的私有续接材料包含明文思考和认证值，含这类续接材料的请求仍进入私有 model-body Artifact。派发时只向匹配原绑定且声明工具的适配器交付续接材料。授权后的公开输出可读普通思考，公开模型输入和第三方轨迹不读取私有续接材料。字段核对与回传见 [AI 协议实现](../../../ai/README.md#deepseek-chat-工具续接)。
