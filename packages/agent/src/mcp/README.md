# MCP leaf

Native 用户设置通过 [management-transport](management-transport.ts)使用明确的 `owner:user` binding：原 Store、subject、HostMutation command／requestDigest、server、scopeId 与配置摘要，不伪造 Session／Execution。原 `createMcpStdioTransportPort` 继续只接受 Session Job binding；`createUserMcpStdioTransportPort` 是独立显式入口，共用真实 guardian 与停止证明。用户端口只允许 initialize、工具目录与必要协议控制，拒绝工具调用、资源、prompt 和 Task 执行。Linux／Darwin 的原所属进程证据保明确 owner；冷记录不重标 Session。实际用户管理归[Service owner](../../../../apps/service/README.md#http-oauth-与原认证结果)，新的分支不代证其他平台资格。

普通工具在搜索命中后由运行时核对当前定义，下一次请求声明完整参数结构。模型按实际声明直接调用。精简回执包含准确的 `name`、来源、最多 240 个字符的描述、可选标题和 `next_step`，按需工具带 `loading: on_demand`，不重复输入结构，也不把内部的可用性标记交给模型。无匹配、来源尚未连接及结果不完整分别给出处理方式。模型协议适配见[工具发现](../../../ai/README.md#动态工具发现)。

默认 Service 通过[会话前缀](../runtime/session-prefix.ts)固定搜索和调用入口。动态工具只按需进入搜索结果及后续工具声明。允许发现时即使没有 MCP 来源也公开 `search_tools`。`call_tool` 只用于已启用的资源读取与提示词获取。来源、工具、资源、提示词按类型选择。工具搜索单独传 `server_name` 时，先按原名，再按忽略大小写后的唯一名称解析为已选来源 ID，首次连接成功和命中缓存时均按该来源列出工具。可叠加 `query` 和 `limit`，可按准确工具名或来源过滤。普通工具搜索不调用资源和提示词目录。连接和目录刷新由宿主管理。内置声明字段投影为 snake_case，远端 prompt arguments 等开放参数保持原 key。动态远端工具的模型名称为 `mcp_<server>_<remote>_<hash8>`，server／remote 片段清理并限制长度、hash 绑定原 server ID 与远端工具名，完整公开名不超过 64 字符；内部 ID/version、原远端 schema 和 RPC arguments 不改写。搜索结果的 `modelName` 对应可直接调用的函数名，原 definition 和 descriptor 事实仍保留；发现名称不授予执行权限。

connect 只接受 `server_id`，宿主稳定意图绑定原连接。后续模型调用只复制 `connection_ref/resource_ref/prompt_ref`；引用为单个不透明短字符串，只定位原执行与原 descriptor 序号，不重复编码 server、连接 key、配置摘要和代次。当前 UUID 执行的连接引用26字符、资源／prompt引用31字符。Service 准入用原成功回执读取 server，再核当前选择；真正派发前仍由 leaf 核原 Store／Session／Run、实际 owner、结果修订、完整 binding 和准确 descriptor。其他 Tool 的同名业务字段不进入这条引用读取路径。动态 Tool 的 owner 以原已完成 Model 的冻结 `toolBindings` 为准，不因初始 Run 目录尚无该动态定义而误拒绝，也不借今日目录证明历史归属。原回执的派生 `modelBinding` 不授予权限；可信 Actions 继续使用其显式领域合同。

[tools-search](tools-search.ts)只搜索本步已选目录。内置工具使用模型实际看到的参数与名称，MCP 工具保留来源显示名、内部定义 ID 和完整远端名称的检索能力。[统一排序](../runtime/tool-discovery.ts)支持分词后部分命中、名称优先和精确筛选。不从截短的模型名重建远端名称，同名远端工具保留各自来源、定义和可调用名，并继续按服务名及剩余查询词排序。统一搜索有已验证匹配项时，可以返回 matched 和 complete=false，附上未能检查的来源与省略数。此时只加载返回的定义，保留不完整提示。目录不完整且无有效项时仍返回失败。工具与来源目录有各自的游标。工具分页返回匹配总数、本页数量和续页位置，按会话、条件、待连接来源和匹配项身份顺序校验游标。已加载状态不改变顺序。统一搜索先排序再按默认 5、最多 20 项分页，256 KiB 响应预算、来源新鲜度、Run／Session 绑定和取消检查保持；[搜索回归](../../test/isolated/mcp/interactive-discovery.test.ts)覆盖上述名称、长名尾部、同名来源、结果限制与失败边界。不连接或重新发现，也不把 annotations 当权限。实际选中连接的[资源来源](resource-model-source.ts)只投影有限原身份及 generation，标明不是 authority；Model 动态选入原 resources.list/read，实际读取仍核完整目录 Execution、descriptor digest 和目标 URI。TUI 依据同 Scope 的不可变资源收据展示 URI，资源正文留在正式 Model 结果，不进入普通目录卡片。

[provider-action](provider-action.ts)给真实父 Tool 提供普通 nested Action 的有限端口。Store 原子核父执行、Actor、root work、所属 Run 与取消关系，热装配保相同权限；冷记录仅观察、不得重建默认执行。OAuth 执行仍在正式 Action／HTTP port，连接、来源批准和认证各自独立核实。

原目录工具描述查看已完成 connect/refresh、[公共 Client](../../../client/README.md)与[暖/冷 TUI](../../../ui/src/tui/README.md)的有限实际链路，普通 Model Tool refresh 与公共备份恢复 A→B 后的原 metadata 读取均已实际验证；整体 V1.3 继续实施。查看不授予执行能力或完整管理中心资格。

强制暖连接重连已实施：[共享输入类型](reconnection-types.ts)闭合独立Action的准确原carrier/Job/ref与当前Source/static replacement，[实施决定](../../../../.agents/notes/implemented/architecture/2026-10-05-forced-mcp-reconnection-and-original-outcomes.md)保存非原子停止/建立、持久发布和原申请的取舍。此前23个目标主任务、源码外80×24整例及545文件/441主任务完整默认分别通过；最新建立失败的持久收尾修复及13项受影响任务见下文。真实冻结输入、当前完整默认失败、历史红与未覆盖范围见[总体进度](../../../../docs/plans/unified-agent-refactor-v1-progress.md)。普通connect继续暖复用；当前 OAuth/续期与来源增删边界见下文。持续 Soak、真实系统浏览器、OAuth PTY、三平台和完整 V1.3 继续分别验收。

[createMcpAdapter](index.ts) 是显式可选协议适配器，没有第二 Runtime。import/factory 不 spawn、连接或读取旧配置；配置选择一个稳定 server ID 和 stdio（绝对 command/cwd、明确 args/env）或 HTTP URL/headers。凭据由宿主显式注入，adapter 不发现全局凭据、打开认证浏览器或打印远端错误正文。

[连接适配器](index.ts)统一使用官方 MCP TypeScript SDK v2。`@modelcontextprotocol/client` 提供客户端、传输接口和协议类型，`@modelcontextprotocol/core` 校验 STDIO 消息、工具描述和 [Task 回执](tasks.ts)。任务创建、轮询、结果和取消分别按原请求的响应结构校验。资源与提示目录使用逐页请求，由 Kite 在读取下一页前检查条目数、页数和重复游标，见[目录读取回归](../../test/isolated/mcp/reads.test.ts)。

会话连接和受管插件连接启用 `auto` 协商。先探测 `server/discover`，支持 `2026-07-28` 和旧版 `initialize`。STDIO 复用同一条已接纳通道，旧端沉默时不再启动一个进程。拒绝授权或发现失败不会绕过原错误重复派发工具。现代服务未声明 tools 时跳过 `tools/list`。独立用户设置连接仍沿用原协议路径。[协议兼容回归](../../test/isolated/mcp/plugin-catalogue.test.ts)对两类连接分别核对 `2024-10-07` 到 `2025-11-25` 的五个旧修订版，另对受管插件核对新版协商。测试验证握手顺序、实际选定的版本、目录权限和单次工具调用。

[插件目录](plugin-catalogue.ts)按原连接、安装和目录代次绑定快照。工具页从已有描述中读取，每页最多 32 项。会话目录与[内置账号预览](../../../../apps/service/src/plugin-account-tools.ts)共用 `describePluginTool`，只返回名称、限长说明和读写提示。提示不承担权限判断。账号预览不会创建 Agent 目录快照或读取远端技能。只有现代服务同时声明资源和 [MCP Skills 扩展](https://skills.extensions.modelcontextprotocol.io/specification/beta/skills)后才能读取远端技能。用户请求列表时通过 `skills/list` 读取元数据。选中后用对应快照和标识经 `skills/get` 复验声明，最后通过 `resources/read` 只取技能入口。固定资源校验摘要和长度，动态入口标记未验证，正文限制为 1 MiB。列表中的无效项只报告数量，所有页合计受连接的目录项上限约束，且最多 1024 项。刷新技能列表、替换目录或连接失效时清空旧选择，读取期间沿用原连接的请求计数、取消与来源核对。预览结果不会向模型注册。

运行时通过[技能读取器](skill-reader.ts)使用同一 SDK。只有选中的现有连接同时具备现代协议、resources 和 Skills 扩展时才投影读取能力。步骤装配不发送技能 RPC。[技能资源操作](lifecycle/skill-actions.ts)仅在原父工具调用下执行准确匹配的一次性嵌套 Action。列表使用 `mcp.resources.list`，正文及单个配套文件分别使用 `mcp.resources.read`。每项都等待独立授权，校验当前连接、来源、凭据和执行归属后交付结果。拒绝时不发送对应 RPC。普通资源读取与桌面预览不消费此路径。

同一 Store、会话、Run 和连接代次的并发目录请求仅在各自通过授权并派发后共享尚未完成的读取。每个调用保留独立执行记录和取消信号，最后一个调用取消时才中止共享请求。每页 `skills/list` 发送前重新核对来源、凭据、连接代次和取消状态，逐页累计条目及字节预算，SDK 在合并后检查跨页重复 URI。请求发出后未收到确认的超时、断线或取消保留 `outcome_unknown`，已收到的摘要不匹配记录为校验失败。[并发与结果回归](../../test/isolated/mcp/skill-actions.test.ts)读取先经 `skills/get` 核对原清单，再通过 `resources/read` 获取本次指定的文本。固定文件由 SDK 核验摘要和长度，入口同时核对 frontmatter。动态清单仅允许读取入口，标记未验证。单文件上限为连接预算和 1 MiB 中较小者。[服务回归](../../../../apps/service/test/isolated/mcp-resources-prompts.test.ts)覆盖独立拒绝、清单漂移、损坏、动态入口和连续模型请求。[协议回归](../../test/isolated/mcp/plugin-catalogue.test.ts)

`scope(scopeId)` 只建立引用。`snapshotTools()` 才按需连接并读取有界目录，返回冻结的 `ToolDefinition[]`，由宿主在下一安全装配边界注册进相同 UnifiedExecution。定义 ID 绑定 server/远端名称；版本摘要绑定配置与完整 descriptor。再次 snapshot 产生新版本，不修改旧定义或自动热替换 Runtime。旧定义保留原 input/output schema 和连接以便历史说明；目录版本变化或失效后，旧定义调用在 wire 前以 `mcp_catalogue_stale` 明确拒绝，不切换到新实现。工具移除不销毁旧快照或历史。

外部 schema 的完整 Ajv 编译和 input/output 校验在 [schema Worker](schema-worker.ts) 内执行，Service 线程不执行远端正则或生成校验代码。每个 scope 的准确 catalogue 拥有独立纯计算 Worker；发布目录前等待全部原 schema 编译完成。校验使用本次原参数／结果，保留相同 Ajv 配置和 schema，异步 schema 也等待其完整结果，不能把 Promise 当批准。计算排队、固定资产读取／SHA、编译与本次校验共用从调用入口开始的原 MCP 绝对 deadline，Tool 校验沿原 signal；同 Worker 的取消、超时、目录失效或释放会结算全部相关请求，并由 [owned-worker](../platform/process/owned-worker.ts) 确认原线程退出。预 wire 失败保持零 RPC，已 wire 的校验失败或取消仍为 unknown，不自动重发。清理未确认保留原失败，不能转成业务成功。

Worker 是纯 schema 缓存，不持有 Model/process 资源许可。一秒空闲后释放原 Worker；后续新请求可重新核原资产并编译同一 catalogue，不能借编译缓存绕过原连接、generation 或宿主准入。source 和 built 入口均只选择构建后的 `mcp/schema-worker.js` 与 SHA-256 文件，无 TS 运行 fallback；[资产选择器](schema-validation.ts) 导出 worker/checksum 及 owned preload/modules 供宿主保护和制品 inventory。运行期间无效 schema 或缺失／不匹配资产失败关闭，不能回退到 Service 同步校验。

同一目录可包含 Draft 7 与显式声明的 JSON Schema 2020-12。Worker 按每份 schema 的 `$schema` 选择内置 Ajv 实例，省略声明时沿用原 Draft 7。未知方言和编译失败继续拒绝发布目录。Windows 受管 Memory 2.2.2 的 9 个工具输入和输出使用显式 2020-12，实际通过 Worker 编译和目录读回。见[混合方言回归](../../test/isolated/mcp/schema-worker.test.ts)和[市场连接证据](../../../../apps/service/README.md#agent-plugins-受管来源)。

UnifiedExecution 在规划工具调用和提出审批前，通过已注册的准确 Tool 对象使用原目录 Worker 校验参数。实际派发仍在 adapter 内复核原目录与调用参数。外部 schema 的方言和对象归属始终随目录保留。受控回归用 Draft 2020-12 的 `dependentRequired` 约束证明无效输入没有工具审批或网络请求。Windows 实包 Memory 2.2.2 的 `read_graph` 在明确批准前零调用，批准后一次并读回结果。[执行回归](../../test/isolated/mcp/lifecycle.test.ts) · [真实包证据](../../../../apps/service/README.md#agent-plugins-受管来源)

工具执行不重试，不替调用者重新绑定远端连接。取消只让本地请求停止等待；MCP cancellation notification、断连、HTTP 失败和超时都不是远端已停止的证据，可能已派发的无确认结果返回 `outcome_unknown` 与 `remoteStopConfirmed:false`。有效 MCP `isError` 作为远端失败事实保存。输出 schema 由原快照验证；异常输出也不冒充已知零效果。普通宿主权限、输入验证与持久派发仍属于 UnifiedExecution，外部描述不扩权。

工具声明输出结构时，仅缺失 `structuredContent` 或值不符合声明才判为输出校验失败。`false`、`0`、空字符串和 `null` 都按实际值校验。同步调用与远端 Task 的 `content` 和存在的 `structuredContent` 一并交给模型，避免结构化错误仅留在 details 或空 text 被误读为空结果。远端 failed／cancelled 的 `statusMessage` 归属明确地保留为远端数据，终态不证明此前作用已回滚；unknown 说明可能已发送、仍运行或已有作用，不得重投。工具搜索遇来源失效或匹配 descriptor 超过原预算时保留可用匹配并返回 `complete:false`，明确不完整而非“无匹配”，不扩大预算或暴露省略的 schema。[失败回归](../../test/isolated/mcp/failure-feedback.test.ts)用真实 SDK 内存 RPC／Runtime／SQLite 核下一 Model 的完整结构化原因及原身份。普通 detached Task 终态在 idle 保 pending、不主动开 Model；下一活动检查点或普通 Run 由原 result Source 送达，测试核 idle 零请求、原 Job 一次及完整原因消费。

多个 scope 共享一条连接。`release()` 幂等，只废弃本 scope 的后续调用；其他 scope 继续使用。最后一个 scope 等有界在途请求结束后关闭连接。`close()` 是明确宿主关闭整个 adapter 的动作，不能把一个页面卸载当全局 close。失联后，只有下一次显式目录/读取操作可建立新连接；既有工具调用不会自动重连重发。

[连接生命周期](lifecycle.ts)的 `readyTimeoutMs` 从普通权限获准、原 Job 发布 Entry 后开始，覆盖 transport open 与目录发现，不把人工审批等待误当服务启动失败。原 Job 终态观察沿有界 `operations.wait` 继续等待，拒绝与取消及时结算；父连接取消、宿主关闭或实际启动超时只取消原 operation，取消受理仍不等于停止证明。未确认的 opening 保留 quarantine，迟到 handle 必须收束而不能发布 ready。detached 连接的未打开证明要求 `runId:null`，并继续核原 Store、Session、parent、root work、definition 与完整输入摘要；没有 Entry/port 才能生成 unopened handle，错身份或真实打开后无法证明停止仍保 unknown。[生命周期回归](../../test/isolated/mcp/lifecycle.test.ts)在真实 Runtime/SQLite 与本地协议夹具验证延迟批准、拒绝、取消后迟到批准、启动超时迟到 handle、准确 detached 来源与篡改反例，不代替真实模型或 Native stdio 验收。

已核实的受管 Registry npm／PyPI 来源可在可信解析中获得 60 秒启动时限，供获准的连接等待依赖、完成 SDK 初始化和读取目录使用。guardian 准入、启动确认和后续 RPC 各自使用原有限时限。启动时限只在原 Job 进入打开阶段后生效，取消仍收束同一个 operation。[生命周期回归](../../test/isolated/mcp/lifecycle.test.ts)覆盖超过普通时限的初始化、批准前零连接，以及后续 Tool 超时保持未知结果。

可信 HTTP 端口可在创建传输之前证明 DNS 解析失败、候选地址被拒绝或首次绑定时刷新授权已明确失效。Core 只在 scoped HTTP `open` 的私有调用边界接受[这类证明](errors.ts)，沿原未打开连接的持久终态提供明确失败。普通错误、取消、未确认打开以及迟到句柄仍按各自生命周期处理。见[来源回归](../../../../apps/service/test/isolated/mcp-source-configuration.test.ts)和[凭据绑定回归](../../../../apps/service/test/isolated/mcp-http-oauth-ownership.test.ts)。

连接 Job 不占 Shell 的短任务 process slot，避免空闲长连接耗尽普通执行许可。连接自身的 key、scope、权限、原 Job 监督和真实 stop 证明保持独立；移除共享槽位声明不授予 wire 权限，也不把未知停止当成释放。[资源组合回归](../../test/isolated/resources/serial.test.ts)使用实际 MCP/Shell factory 和资源管理器验证长连接持有期间 Shell 与另一连接可继续申请，而普通 Shell 的并发上限与等待取消仍生效。

Marketplace 切换时，[连接生命周期](lifecycle.ts)可为可信配对宿主同步保留准确的旧连接。它只接受该插件在当前 Store 和工作区内已经就绪、原来源版本匹配、当前没有网络请求且没有其他切换或停止在途的连接。保留使同一连接范围暂停发起新请求或建立连接。发布明确失败时可撤销保留，原连接继续使用。发布成功后，原生命周期在事务外停止准确的旧传输，最多等待两秒取得原清理通知，再读回持久的停止证明。未知停止和缺少证明继续保留原范围；用户显式建立连接时会复核原停止，随后沿当前来源的审批流程。真实 Core 回归覆盖错误版本、另一会话连接仍可用、在途请求、原停止记录延迟与未知停止。[生命周期回归](../../test/isolated/mcp/lifecycle.test.ts) · [Store 发布门禁](../storage/README.md#marketplace-发布与任务接纳)

Marketplace 卸载按 Store 和插件 ID 隔离新连接、在途开启和后续传输派发，并停止该插件持有的连接，包括仍引用旧版本的所属连接。停止以原连接 Job 的持久终态和传输证明为准。隔离持续至 Service 完成注册撤下或确定原操作无法继续，失败后仍保留停止结果未知的原连接隔离。其他插件的连接继续使用各自的 scope，已发出的远程调用不因传输关闭而推定结果。[生命周期回归](../../test/isolated/mcp/lifecycle.test.ts)

停用插件或包内单个 MCP 时，按原 Store、安装代次和服务器身份隔离目标连接，包括正在处理请求或正在打开的连接。开关发布后，尚未打开的原接纳失效，已打开的目标由原生命周期停止并核实原 Job 的持久结果。关闭未确认时保留该连接范围的隔离。远端请求和会话按实际结果各自结算。[生命周期回归](../../test/isolated/mcp/lifecycle.test.ts) · [Service 装配](../../../../apps/service/README.md#agent-plugins-受管来源)

已确认ended的连接仅在Core dispose成功、且transition不再引用原holder时回收Entry；精确ticket释放同时断开holder/newEntry回链，并只在live仍指向该原对象时删除。旧dispose不能删除新连接，unknown、未确认停止和publication quarantine仍保原owner/proof。512只约束同时保留的实际热资源，不成为已关闭历史连接总数门槛。[完整生命周期回归](../../test/isolated/mcp/completed-lifetimes.test.ts)分别通过514次真实本机connect/stop和514次reconnect，并核原冷历史proof可读且零新RPC；没有据此取得数周soak或其他平台资格。

具名只读接口为 `listResources`、`readResource(uri)`、`listPrompts` 和 `getPrompt(name,args)`。结果是远端来源数据，不自动成为 system instruction 或 executable Action。调用与认证失败局部返回；错误 server 不影响历史读取或无 MCP 的普通 Agent。

默认单消息/HTTP response body 1 MiB（可配置至 64 MiB）、目录最多 1024 项/32 页、每连接在途请求 16、最多再排队 512 个，排队与请求分别默认限时 10 秒。排队期间可取消，释放作用域或关闭连接适配器会撤销对应等待，连接断开时立即结束该连接上尚未派发的排队请求并返回 `mcp_catalogue_stale`，取得名额后再核对连接状态；scope 与 stdio 排队写入也有上限。重复分页 cursor、超限和无效帧准确拒绝，不静默裁剪有效目录。HTTP 长 SSE response 达到总 body 上限会终止该连接，不能据此确认远端 effect。stdlib [bounded transport](transport.ts) 不使用 SDK 的无界 stdio ReadBuffer；后台排空 stderr，不转发未处理日志或秘密。stdio close 清本 adapter 拥有的直接客户端进程，不宣称取消远端工作或 POSIX 后代监督资格。

[stdio/HTTP 真实本机测试](../../test/isolated/mcp/mcp.test.ts)覆盖按需连接、scope 共享/释放、目录更新/移除的快照版本、资源/Prompt、取消/失联未知事实、有界 frame/目录/请求，以及实际 UnifiedExecution 的权限与持久 provenance。全部模型为固定本机 fixture。完整 OAuth/credential UI、远端 tasks/reconcile、默认配置装配和发行资格仍由相应 owner/计划处理；直接 adapter 默认对 required tasks 返回明确不支持；普通 lifecycle 的 live Task Job 适配见下文，不伪造完整 task 平台。

[完整包制品回归](../../../../tests/isolated/unified-agent/built-package.test.ts)按 Agent manifest 全部入口在同一次 build 构建，生成 Worker/guardian 资产后，从源码树外逐一导入并实际执行 SQLite、Shell、Skills 与 MCP。AI 也独立构建，不链接 workspace source alias；外部 npm 依赖复用已安装模块。该证据验证当前制品布局与执行定位，不代替独立安装、签名或跨平台发行资格。


默认 Service 的搜索携带 `query` 和可选 `server_id`。首次搜索触发连接时沿 `mcp.connect` 校验并启动 Job，从同一次发布取得匹配项和 `connection_ref`。已有连接使用原只读搜索路径。资源和提示词的目录请求复制该引用。读取时将 `resource_ref` 或 `prompt_ref` 作为 `name`，提示词参数默认为空对象。来源目录用 cursor，搜索呈现唯一 callable 名与原输入 Schema；远端 Tool 的业务参数不改。引用核原成功回执、实际 owner、Store/Session、修订、原连接和准确 descriptor；动态加入的工具从其原 Model 持久 toolBindings 核归属，不要求它出现在 Run 最初目录，也不借当前目录恢复旧身份。

宿主把模型连接意图保存到原 namespace；新的无 key 模型连接请求优先观察准确的活动连接。原连接成功、原 Job 已确认停止且配置未变时，按原 Store、Session、服务、父执行和回执核验后，持有连接票据并按原意图 revision 更新为新 key，重新提交独立审批的 Job。新建失败时仅在未尝试启动或已核验未打开、已停止的情况下，按待处理意图的 revision 恢复原意图。如启动失败先于后台停止确认，下一次明确连接请求可从原失败回执取出准确 Job 引用，复核父执行、原工作序号、配置与最终停止证据后再申请。只读恢复、旧 key、旧引用或停止结果未知均不触发重连。原连接回执能核实时，配置摘要漂移返回 `mcp_source_stale`，保留旧连接及原引用。用户明确重连产生的实际替代连接可被后续 connect 观察，不能将旧引用改绑到它。模型收到 `mcp_historical_connection_unavailable` 时，工具失败呈现会引导用户在客户端 MCP 设置连接或重连，原结果码、连接意图和后续调用准入保持。内部管理 Action 保当前显式 key 合同。来源准入从不透明引用提取的 hint 只用于收窄选择；原引用仍封存在输入，派发前核原回执与完整配置／代次，hint 不授予权限。

## 当前 HTTP OAuth 与原申请

[OAuth provider](oauth-provider.ts) 复用 host 的一个 CredentialVault owned scope，持久 tokens/client information/discovery state 及新 tokenRevision；PKCE/state 仅在当前 flow。保留本机 v1 记录和旧注册信息。保存与冷读取按相同的官方 MCP SDK v2 schema 和 [Bearer 校验规则](../../../../docs/active/mcp-authentication.md)检查，最多 8000 字符。[凭据回归](../../test/isolated/mcp/oauth-provider.test.ts)覆盖三段式访问令牌的原样读回、刷新后旧凭据失效及非法字符拒绝。原生保存开始后发生取消或失败时保留结果未知状态。现有 [Broker](credentials.ts) 的 `issueOwned` 仅接可信 private resolver，实际 header 前复核原连接全部 identity 与 tokenRevision；旧 handle 不因新登录而取得新材料。

显式 Login/Refresh/Clear/Revoke、callback、真实网络策略和 OS opener 归 [Service owner](../../../../apps/service/README.md)与[认证 active](../../../../docs/active/mcp-authentication.md)。Adapter 不获得 SDK authProvider/finishAuth 或自动401重试；恢复已有凭据与临近过期 refresh 不打开浏览器或注册，认证成功与新连接独立申请，旧 Tool/Task 不重放。Source Remove 保声明发布与准确 owned cleanup 两个结果，manual共享引用不删除。

普通失败 connect 的 quarantine 仅在原 parent/Job 完整身份、严格 stopped/unopened 终态和同一 Entry ended 后可解除，await后再核原 ticket/epoch/ref/digest；stop未知、迟到handle、reconnection持久化及发布隔离保持。[lifecycle](../../test/isolated/mcp/lifecycle.test.ts)新增真实 child terminal 提交屏障、stop unknown、坏 parent 和另一 Session 隔离；[reconnection](../../test/isolated/mcp/reconnection.test.ts)继续核 stop/late-handle/CAS/final-publication fence。完整默认与平台证明按[进度](../../../../docs/plans/unified-agent-refactor-v1-progress.md)，不从旧测试的不覆盖范围推导当前缺失或资格。

## 纯缓存与最终准入

`scope.getCachedTools()` 同步读取已发布的冻结定义，空缓存返回空数组；它不连接、不发现目录、不调用工具。`adapter.getCatalogue()` 同步投影 `{serverId, configDigest, generation, available, definitions:[{id,version}]}`，不含 transport 正文。scope 的缓存定义仍绑定自身 lease，释放一个 scope 不使其他 scope 的当前定义失效。adapter 没有脱离 scope 的可执行定义入口。工具元数据按已发布的目录对象弱引用缓存，刷新产生的新目录重新计算。连接是否可用仍逐次读取。投影按定义 ID 索引并核版本，Service 仅按已注册的工具对象复用冻结的审核提示，注册范围与实际派发检查不复用。

`adapter.getToolsMetadata()` 同步返回同一个已验证 frozen cache 的 `{serverId,configDigest,generation,available,tools:[{definitionId,definitionVersion,descriptor}]}`。descriptor 是完整原 SDK Tool，保留已接受字段和省略语义；getter 零 I/O，没有可执行 handle。`getCatalogue()` 从这个同代快照投影 IDs/versions，refresh capture 在执行成功尾部同步封存，避免 await 返回后换代。

## 原工具 metadata 的不可变保存与查看

[tools-metadata.ts](tools-metadata.ts) 只在实际 connect/refresh Tool 或 Action 封存原 descriptor，按自己的 publisher Execution scope 发布 64 KiB chunks、manifest、32项 index pages 和 root。非执行 snapshot record 只保存有限 origin/pointer/availability，单独 content type 不污染原连接目录；全文不进入普通 ToolResult 或 Worker record。发布失败保原真实连接/刷新事实并保存 unavailable；record 回执未确认时返回原不确定，Query 不补发布。相同原 key 的已有事实不按当前 cache 或新 publisher 重新发布。

`mcp.tools.snapshots@1` 和 `mcp.tools@1` 都是同 builtin.mcp namespace 的只读 Query，完整 display envelope≤32 KiB、每页≤32项。明确选择原 record/generation，续页固定原 indexDigest；不连接、不查凭据、不调用远端、不授 Tool grant。只实读原 index，缺失/损坏/scope/hash/size不等则 unavailable 或有限失败。当前 live/generation 单独投影，旧 snapshot 不改标。

`sourceRecordKey` 不单独证明 writer。读取核实际 publisher 已保存 result（去 metadata pointer 及派生 connection_ref/modelBinding 后与完整 source value 全等）、原输入 digest/版本/Session/Store，以及真实 connection command/parent/root-work；原 operation key A 与合法复用时的新 source key B 分别绑定，不依赖可变 A head。Artifact 再核实际 publisher scope。私有 bootstrap 的 Job 全文不由公共 Execution 投影重建。直接 Query 使用已有只读 `readExecutionGroupSafety` 核当前 Store/Session/subject，完整流式检查累计已完成Session/Message/Part；实际活跃和未确认安全域仍有明确边界，历史不被截断成安全证明。当前实现与回归归[Store owner](../storage/README.md#累计执行组观察)，原metadata封存、私有正文和引用资格理由继续见[原决定](../../../../.agents/notes/implemented/architecture/2026-10-05-original-mcp-tool-metadata-artifacts.md)。

[实际 metadata 测试](../../test/isolated/mcp/tools-metadata.test.ts) 当前13/952/0：真实 SQLite/Artifact/local SDK peer，65工具、3,660,270 bytes/56chunks全文等价、两代刷新与冷 removed-server，普通 Model Tool connect/refresh、自身 publisher scope、fork/foreign、物理缺失/损坏/256KiB node、缺 Artifact host、发布失败、SQL commit 后丢回执、非法预览及 warm B复用A。公共 maintenance 实际 create/inspect/restore 生成新 Store B，当前 B 准入仍核原 A snapshot/index/descriptor，旧 expected A 与 foreign subject 拒绝；冷读取零新增 RPC/Model/publish/cursor，历史不产生 Tool grant。当前原六邻接28/301/0；完整 Client与真实80×24消费者分别归对应 owner，不由本片推导三平台/全部累计阈值资格。

### Query、节点与工程上限

两 Query 的 version 1 输入及 display payload 闭合，actions/artifactRefs 为空。`mcp.tools.snapshots@1` 输入 `{serverId?,afterKey?,limit?:1..32}`；原 `recordKey` 排序前进，Server 筛选可以产生带下一 key 的空页，Host 核跨请求严格前进。`mcp.tools@1` 输入 `{recordKey,generation,indexDigest?,afterIndex?:0..16384,limit?:1..32}`，第一页可省略 digest，后页固定原 digest；连续 entries/nextIndex 必须推进到原 toolCount，只有原尾部 complete。按完整 envelope 的 UTF-8 字节自适应减行，单条不能装入时有限失败。

`Origin={originStoreId,sessionId,serverId,configDigest,connectionExecutionId,publisherExecutionId,generation}` 保历史原 Store；当前 Store 仅用于读取准入。`ContentRef={id,scope:{kind:'execution',id:publisherExecutionId},mediaType,size,hash}` 使用实际 ArtifactWriter ID，size 为 Decimal64，hash 为小写 SHA-256。JSON MIME 为 `application/json; charset=utf-8`，正文块为 `application/octet-stream`。snapshot key 为 `tools/<SHA256(publisherExecutionId)>`，content type 为 `builtin.mcp.tools.snapshot@1`；available 保存完整 root，unavailable 只有有限 reason、index=null。完整公开 DTO 与原 descriptor reader 归[Client](../../../client/README.md)。

树节点采用 canonical UTF-8 JSON；`InternalRef={id,size,hash}`，各节点保原 origin，父 ref 核真实子 bytes：

```text
root = {kind:'mcp_tools_index',version:1,origin,sourceRecordKey,
        toolCount,itemsPerPage:32,pages:InternalRef[]}
page = {kind:'mcp_tools_index_page',version:1,origin,startIndex,
        toolCount,entries:Entry[]}
manifest = {kind:'mcp_tool_descriptor',version:1,origin,toolIndex,
            definitionId,definitionVersion,descriptorHash,descriptorBytes,
            chunks:InternalRef[]}
```

root 原字节 SHA 即 indexDigest，节点不含自身 digest。Entry 的 label 最多120个 JS code units、必须完整 UTF-16并标明是否截短；name 全文保在原 descriptor。manifest 只读一次，chunks 除最后一块外恰64 KiB、最后1–64 KiB，允许 UTF-8跨块；完整 EOF/size/hash/fatal UTF-8/JSON/schema核验后才返回完整 SDK Tool，保原 accepted 字段及省略。

| 范围 | 上限与超限行为 |
| --- | --- |
| 原工具数量 | adapter 准入最多16384项 |
| 单 descriptor | 最多2048个64 KiB chunks |
| 整树 Artifact | chunks/manifests/pages/root合计65536个 |
| JSON 节点 | 每个256 KiB；全部 index/manifest JSON合计64 MiB |
| snapshot record | 8 KiB，不携全文 |
| Query | 完整32 KiB envelope，每页最多32项 |

超限使整份 metadata unavailable，不截断为 complete。顺序发布与读取不扩大 Worker pending/ordinary/control 预算；部分 Artifact 未形成完整 root 不构成可用快照。metadata自身的工程极限、实际活跃安全域及恢复失败/异常清理窗口没有因有限成功例取得全部资格；正常累计历史观察沿Store流式合同。

显式生命周期 owner 调用 `invalidateCatalogue()` 立即提升代次并清缓存，同时封存原 schema Worker 并异步确认退出，不连接或发送 RPC；随后只能通过显式 `scope.snapshotTools()` 连接/刷新。完整 descriptor 内容变化发布新代次；未变化的同连接刷新保留代次。刷新期间发生失效/断连会拒绝该旧刷新，不能恢复已失效目录。低层 adapter 本身不订阅通知自动连接；下文的显式 lifecycle 将其已发现目录投影给 Runtime 的下一安全 Step。

目录替换只先收束原已发布目录的 schema Worker，不关闭另一份尚未发布的候选。候选从定义绑定、完整 schema 准备到最终 publication 都有准确清理归属，准备失败或迟到的败者在返回前关闭自身 Worker。清理完成后的新鲜度复核与 publication 在同一同步边界完成，Tool 与 required-task Job 的原 ticket closure 成对发布，不被候选覆盖；若取消或来源变化已使原 validators 退休却无法发布，则立即清空仍属于本次原代的缓存，等待候选实际清理，不再展示可用的失效工具。显式重新发现可以恢复同内容的目录；旧工具仍不能重放。并发候选的败者只收束自身，不废弃胜者；退出未确认继续保留失败和原资源。[发布边界回归](../../test/isolated/mcp/schema-publication.test.ts)使用实际 schema Worker 与内存 SDK peer，覆盖取消、来源漂移、并发胜负、迟到准备、同内容恢复、required-task 成对绑定和未确认清理；本机结果不代证其他平台的原生退出证明。

每次 Tool 调用先克隆并冻结准确参数。输入 schema、字节检查与实际 RPC 使用同一个快照；调用者在 wire 准入等待期间修改原对象，不改变已绑定调用。新调用的非法 schema 或超界输入在发送前局部失败。

可选 `admitToolCall(binding,{signal})` 是可信宿主最后准入回调，收到冻结的 server/scope/configDigest/catalogueGeneration/definitionId/definitionVersion。leaf 在等待回调之前与之后复核 lease、连接和目录，最终检查与实际 `tools/call` 之间没有额外 await；旧等待调用拒绝时保存 `adapterAttempted:false`。宿主拒绝的任意错误正文不会透传。该回调不替代 UnifiedExecution 的持久批准，也不使当前直接 child stdio 或默认 fetch 取得合格 process/network/DNS/proxy 边界资格。配置摘要固定于 factory；配置改变应由宿主失效/释放旧 adapter 并新建，不能原地改 transport。

本机回归新增纯缓存零启动/零调用、宿主准入等待期间目录变化零旧 RPC、显式刷新新版本、共享 scope 释放隔离。默认配置装配、可信 transport ports、OAuth 与 tasks 仍未由本切片实现。

## 持久连接 Job 与下一 Step 目录

`createMcpLifecycle({servers, transportPort?, readyTimeoutMs?})` 返回 `extension`、`readStepCapabilities(input)` 和 `close()`。bootstrap Extension ID 为 `builtin.mcp`，提供连接 Tool `mcp.connect`（默认 Service 新会话仅在内部使用）及内部管理 Action（输入 `{serverId,key}`）、只读 Query `mcp.catalogue` 和每个 server 的连接 Job。factory、Query 与 Step 缓存读取均不连接；只有已持久派发的 Job `start` 能调用显式注入的 `transportPort.open` 并发现目录。缺少可信 port 时连接请求局部返回 `mcp_transport_unavailable`，不启动 Job，也不降级到直接 stdio/fetch。

连接 Job 按原 Store、Session、server 登记，Job version 绑定固定配置摘要。普通来源保持会话隔离。受管插件允许同一 Store 和工作区内的其他会话读取同一插件及服务器的活动目录。内置账号应用使用[配对 Service 的独立连接](../../../../apps/service/src/profile-app-connections.ts)，没有原会话和连接 Job。宿主在步骤装配时只交付匹配安装实例的可用适配器。并发等待建连最多三秒，等待结束后握手可在后台继续。步骤按自身来源选择和配置摘要投影工具、搜索及审批元数据，快照只记录后台连接标识和本次调用方。停止消费不关闭共享连接。其他受管插件由会话持有连接。当前 Run 独立选中相同来源且原始条目和配置摘要匹配时，[步骤能力](lifecycle/create-lifecycle.ts)可复用该连接。调用归当前会话，快照另记原连接会话。停止、发布隔离及凭据检查沿用原持有者。[跨会话回归](../../test/isolated/mcp/lifecycle.test.ts)Job.start 还复核 factory 私有 bootstrap staging，不能从任意 Job input 自报 Store scope 获得连接；这个保护不替代 Core 权限。`mcp.connect` 使用普通 `operations.ensure` 创建 detached Job，并等待真实 ready 通知；ready 后由普通 execution 的 `records.write` 保存有限非秘密目录、原 Store 与实际 operation ref。相同原 key/当前 live ref 重试返回原事实，不重新连接；冷启动或只读历史没有 live handle，同 key 明确不可恢复，不依据 record 自动重连。不同 parent 的 warm reuse也保留原 operation ref，不制造新的 ensure 关系。Query 返回 `{items,nextAfterKey}`，按 record key 分页（每页最多 100）；历史目录与当前 `live` 状态分别呈现。

`readStepCapabilities({command:{originStoreId},session:{id}})` 只投影本 factory 实际 live scope 的缓存，返回 `{extensions,toolIds,snapshot}`。这些是 additional definitions：远端 Extension ID 为 `builtin.mcp.remote.<serverId>`，版本绑定目录 generation，Tool ID/完整 schema/版本保持原 adapter 快照。宿主在下一安全 Model checkpoint 合入其原有 Tool IDs，不应把 bootstrap/global Extension 重复注册。Service 只接纳与当前 Store、Session、Run 和目录代次一致、能从原注册定义取得服务名与工具名的远端工具。名称随原审批保存，桌面不靠实时工具列表猜测；匹配不到的调用不会进入审批或发出 RPC。等待中的旧目录调用仍由 adapter 在 wire 前复核固定 generation/configDigest/definitionVersion，失效后零旧 RPC；目录变化不改历史 Model 或已派发事实。

`readToolReviewMetadata(tool)` 只接受本 lifecycle 在上述 live scope 已发布的准确 ToolDefinition 对象，从对象身份绑定的原 descriptor 读取名称、描述、annotations 与 input schema，不接受克隆对象／同名定义，不返回 transport URL、headers、env 或 vault。它是元数据读取而非执行准入；过期对象的历史描述不授予当前执行。Service 再按[权限材料边界](../permissions/mcp-tool-context.ts)生成有界、不完整、明确不可信的审核投影，原 Step 返回形状及 Tool schema/version 不变。名称／描述和参数名本身可能含任意远端内容，当前无全局机密识别器；不能声称这些字段已脱敏。审核最终仍核当前目录和原调用，不借描述改变来源、Session 或 configDigest。

`transportPort.open(binding,{signal})` 收到真实 Job execution、原 Store、Session、配置摘要和固定 transport configuration，返回 SDK transport、`stop()` 与 `stopped` supervision 通知；可选 `readProcessEvidence()` 只交接所属进程的有限事实。宿主负责 process/network/credential 准入；配置与凭据应在可信边界选定，秘密不进入目录记录或 Step snapshot。未知停止会立即废弃缓存，但 Job 保持待确认，不冒充释放资源或远端 Tool 已停止；`stopped: ended` 只证明本 transport 生命周期结束。ready 等待超时只使本连接请求失败，不伪造 Job 已停止。关闭请求在 open 尚未返回时保留；迟到 owned handle 必须先停止，不能重新连接或发布目录，停止未确认仍保留原 Job 待核实。取消/关闭仅作用于已知 owned handle，另一 Session 连接保持隔离。工厂最多 32 个 server、512 个连接/启动记录，ready 等待有界至 60 秒。

[真实 Core 生命周期测试](../../test/isolated/mcp/lifecycle.test.ts)与[adapter 回归](../../test/isolated/mcp/mcp.test.ts)组合 17 pass / 192 assertions，覆盖 SQLite Job/receipt 先于本机 HTTP 网络、实际 compatible Model 下一 Step 看见远端 Tool、纯 Query/cache 零 I/O、精确 Session 取消、冷历史不恢复、迟到 open 的已确认/未知停止、参数快照和 idle Action/warm 重试零额外 Model/连接。[默认 Service 装配](../../../../apps/service/src/mcp-configuration.ts)已接入可信 server 选择与纯缓存 Step 投影。此组合中的注入 port 只有本机 fixture 资格；下文独立 port 的实际证据分别记录。低层 adapter 的显式独立连接能力不等于 lifecycle 的生产准入。

[Service 冷后显式新连接](../../../../apps/service/test/isolated/mcp-cold-reconnect.test.ts)补充真实两次 process 生命周期：冷 bootstrap 后历史 GET 零额外 I/O，旧 key/refresh 拒绝；新 key 经新 Action/connection Job 两次原 Ask 后使用新目录，真实新 Tool 效果一次，来源漂移在新批准等待中阻止连接。当前1项65断言通过，原 connection record、operation ref 与旧 Tool 保留；同 Profile/Store 不授自动重连或旧批准。它使用公开默认工厂和源码外 Host、auth:none 与 pinned loopback，正常关闭及具体限制归[Service owner](../../../../apps/service/README.md)和[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#冷后显式新-mcp-连接的公共链)，不扩大为完整冷恢复或三平台资格。

## 原连接申请的有限事实

`builtin.mcp` 的只读 `mcp.connection@1` Query 由 [connection-query.ts](connection-query.ts) 实现，输入闭合为 `{executionId,serverId,key}`。它沿现有 `readExecutionGroupSafety` 核当前 Store、Session 与主体，累计已完成历史沿Store完整流式观察，实际活跃安全域保持有界；读取准确原 Action、其准确 operation Job 及原 parent，不读取整组 Execution 正文或完整 catalogue Query 再裁剪。既有 `getExecution` 会加载准确原 Action result，仍受原 Worker/result 上限；当前 live callback 读取既有缓存 projection，不声称内部完全没有 definitions 处理。

完整 `builtin.mcp.connection@1` DisplayContent envelope≤16KiB，actions/artifactRefs为空。有限 payload 保存当前准入 Store、原 Session、Action 与 Job 身份、phase、准确六字段 operationRef、原 ready、当前 live/currentGeneration、created 和有限 reason。本 Runtime 的无模型 Action 保存为 kind=job，definition 为 `builtin.mcp/mcp.connect@1`；connection Job 的 definition 是 `mcp.source.connection@1`，或准确 static `mcp.connection.<serverId>` 及原 configDigest。原 inputDigest、origin Store/Command、真实 parent、root-work和版本均核对，不以 record key 单独证明关系。

原成功结果的完整 definitions 数量只投为 toolCount，不输出定义正文；真实 ready 与长寿命 Job running 可以同时成立。created=true 要求完整 operation key `connection/<serverId>/<rawKey>` 和 connection.parentExecutionId 同时归当前 Action，warm复用保留原Job/ref并显示created=false。当前 holder unavailable、停止等待或停止unknown时，live=false、currentGeneration=null，原ready事实保持。planned/dispatching/running为pending；失败且明确adapterAttempted=false、无operationRef才可分类零连接失败。

普通建立失败另保存当次冻结的 `configDigest`；仅原父 Action 的 closed failed 结果恰含 `operationRef/configDigest/ready:false/stopConfirmed:false`，并且准确新建 Job 已有原持久终态、完整 parent/ref/Store/Session/root-work 及下述停止证明时，Query 返回 failed／`mcp_connection_not_established`，ready=null、live=false、currentGeneration=null。缺 digest 的旧失败、warm borrowed Job、未提交终态、未知停止、坏结果或错误 parent 仍 unknown；不按当前来源补猜。Query不发布记录、不修补目录、不连接、不读vault或调用Model。

[实际 Query 测试](../../test/isolated/mcp/connection-query.test.ts)当前3项106断言通过，含真实SQLite/local MCP的新建、warm复用、冷removed-source、400工具长schema、错input/ref/版本、detached失败和受控stop barrier/unknown。停止原红例live=false但generation仍2保留，修后两窗口均原ready不变且generation=null、零额外RPC/cursor。普通请求的公共Host原Command核验和实际键盘资格归[CLI](../../../../apps/cli/README.md#tui-mcp-显式连接与原申请)，读取事实不恢复执行许可。

## 显式 stdio guardian port

公共 MCP leaf 导出 [createMcpStdioTransportPort](stdio-port.ts)、`McpStdioPortOptions`、`McpStdioPortError`、`mcpStdioGuardianAsset()` 和显式 `mcpStdioLinuxAssets()`，只读类型另含 `McpStdioWindowsEvidence`／`McpStdioLinuxEvidence`。宿主固定完整 server 配置、监管运行时和业务命令的绝对路径、cwd、env 名单与必要的 `admit(binding,{signal})`；import/factory 不读取文件或 spawn，显式资产 locator 只定位构建资产。`open` 在真实 Job 派发后核实原 Store/Session/execution/configDigest/scope，并调用可信最后准入，之后才启动本平台私有 owner。该 port 不自动发现用户凭据或继承环境；秘密、proxy、loader 和 runtime 注入 env 名称被拒绝。准入回调仍须核实实际 SQL Job identity、当前授权及宿主执行资格。

同一已打包stdio guardian资产也供[Darwin Browser owner](../tools/browser/README.md)复用原生程序监督：独立Browser启动分支、nonce与launchd label保持各自所有权，不创建或借用MCP连接／Tool权限。Browser显式启用64KiB组合输出停止门槛；普通MCP未提供该可选门槛时继续原stdout frame与stderr预算。

guardian 使用有界 JSON-RPC frame、控制队列、排队写和 stderr 排空。macOS 的正式 port 以 Service 直接 ChildProcess 作为 broker，经[私有 launchd 通道](../platform/process/darwin-launchd-supervisor.ts)启动新的 guardian。当前 Desktop Service 用同一 Electron 的 Node 模式运行监管程序。用户配置的实际 MCP server 运行时仍按已准入的绝对命令和 argv 决定。可信宿主可选绝对 `controlBase`，默认 Service 固定选原 Profile coordination，未指定的独立装配使用系统 temp base。每次创建原0700目录、固定 `com.kitecode.mcp.<UUID>` 标签及本用户 domain；秘密握手核准确 guardian PID 后才派发业务配置，command／args／env 不进入 argv。该后端独立取得[原 guardian 的 exclusive resource coalition](../platform/process/darwin-owned-coalition.ts)，不借用 Shell 的权限或 coalition，也不增加文件／网络沙箱。fork／exec／setsid／orphan 后代在本次所有权内。

自然 leader 退出、明确取消和父 EOF／SIGKILL共用一次 closing。停止仅对原 coalition 成员用 pidversion audit token 发 TERM／必要KILL，不再向已回收根的数值 PGID 发信号。完整树为空须原 guardian unique／pidversion／coalition 前后一致、内核 task count=1及原 server 的实际 ChildProcess exit／reap；PID 枚举只选成员，不能证明空树。broker 另核准确 label absence、原 dev／ino目录清理和 guardian 原身份 absence 后才交付本 transport `ended`。缺失、容量满、漂移、失联或清理失败保 `unknown`，`remoteToolStopConfirmed:false` 保持。认证前 broker 被强杀且尚无业务时，guardian 连接失败只在原独占 count=1仍成立时清理原目录并撤销自己的准确标签；此路径不补造 server 或 terminal。

[stdio-process-evidence.ts](stdio-process-evidence.ts) 的 closed v2 `McpStdioProcessEvidence` 覆盖 `mcp-owned-coalition`，绑定原 Store／Session／execution／server／scope／configDigest 和真实 owner PID。broker 是 Service 的直接子进程，保存实际 parent-observed exit／reap；server 是 launchd guardian 的直接子进程，保存 guardian 观察的实际 exit／reap。launchd guardian 保存真实 PPID=1／微秒出生和 kernel 终态，exit 保 null，不把 label 消失写成 reap。coalition 保存原 id／unique／pidversion、启动 count1、终态 count1／processTreeStopped及准确 label／domain／registrationRemoved。旧 closed v1 `guardian-and-server-only`保留其原两进程、PPID和exit语义，可冷读，不补授新树证明。两个内部类型按准确 coverage 命名为 `McpStdioGuardianServerEvidence`／`McpStdioOwnedCoalitionEvidence`；公共 union、持久 v1—v4 version／字段和严格 decoder 保持，类型名不形成另一个运行分支或架构策略例外。

证据沿原 nonce／sequence 私有控制帧交接，两层 sequence 连续核对；terminal不能替换 ready 的原 PID／birth／label。port 的同步 getter 返回复制并递归冻结的数据；[lifecycle](lifecycle.ts)在原 Job progress／terminal details 写入前重核全部绑定与 owner。没有 getter保原字段；throw／非法只记有限 `ownedProcessesUnavailable`，不改变原监督事实。未生成出生或 exit时保 null／unavailable，error／pipe EOF 不充作 reap；原生读取失败仅在 kill0 返回 ESRCH时确认 absent。codec拒额外字段、外域身份、reap后alive或非法count；配置、nonce和秘密不入收据。

macOS coalition 后端已有运行证据；Windows／Linux 已接下述独立原 Job／namespace 源码，仍缺实际平台资格。本次所属后代停止不承诺阻止网络或由其他外部 owner代启动的 daemon，也不证明整个Runtime资源、CPU／内存限制或跨平台资格。[原 stdio 整文件](../../test/isolated/mcp/stdio-port.test.ts)保全部原7整例、断言和期限；原自然退出例实际核 detached grandchild 的出生／PPID1／不同PGID及外部进程树仍存活。实际结果和启动失败记录归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10正式-mcp-完整所属进程树与旧组路径退役)。持久取舍归[决定记录](../../../../.agents/notes/implemented/architecture/2026-10-10-macos-mcp-owned-coalition.md)。

Agent manifest 的资产构建脚本[build-assets.ts](build-assets.ts)生成 `dist/mcp/stdio-guardian.js`、`dist/mcp/windows-stdio-guardian.js`、纯计算 `dist/mcp/schema-worker.js` 及其 SHA-256 文件。Darwin 前者仍担任 private broker或明确的launchd guardian，Windows 只选后者；`mcpStdioGuardianAsset()`只定位同包原 `.js`，缺资产失败，不回退 `.ts`。[源码树外包整例](../../../../tests/isolated/unified-agent/built-package.test.ts)沿真实 Model／SDK执行一次 Tool、原 Session取消、三角色及树证明、维护 A→B后原完整结果／输出冷读零重放。[installed默认Service恢复链](../../../../tests/isolated/unified-agent/profile-mcp-restore.test.ts)沿新Store明确连接、Session取消、Service退出及cold GET，独立libproc核出生和PPID，保原Job／输出／cursor及Model0。正式默认caller已切换到此后端；旧stdio negative-PGID停止路径已删除，Shell原组／held-root合同另行保留。以上实际 macOS 资格不外推下方 Windows 源码。

启动准备失败与完整 transport 停止分别核对：原目录已经归 broker，listen／plist／bootstrap 失败须保首因并收尾，bootstrap 回复未确认不证明未登记；准确控制关闭及标签清理规则归[共享 platform owner](../platform/README.md#shell-guardian-与-macos-confinement)。本机原 stdio 七整例、共享 Shell 和独立源码树外默认 Source／SDK Tool／取消／Service退出／维护恢复消费者已按本轮完整文件验收，准确失败与证据见[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-stdio-完整连接与正常退出)。公开连接／RPC取消／原 Session stop／cold零重放合同保持，旧 negative-PGID 路径仍退役；该有限 macOS 闭合不代整体 MCP、Win／Linux、RSS 或阶段资格。

后续完整默认暴露原bootstrap夹具marker的准备竞争：直接写JSON时文件已可见，父级只等存在即parse可能读到未写完内容。只将真实launchd guardian的同一私有目录marker改为完整临时文件写完后rename发布；原父读取、broker／guardian出生身份、bootstrap登记、真实EOF／SIGKILL、准确后代停止与无关进程存活、标签移除、unknown和全部期限／断言保持。生产port／guardian／公开协议未变，准确新失败与原七整例／完整默认收束归[后续进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)，不扩展未证marker风险矩阵或外推平台资格。

## Windows stdio 所属 Job

用户自定义声明的命名环境传递由 Service 的私人 `environment {names,resolve}` 端口在原连接准入之后装配，await 后重核取消与 freshness；仅允许列出的名字，拒绝额外键、覆盖 literal env、NUL、预算超限及 proxy／loader/runtime 注入。原配置摘要绑定声明，环境实际值只写入所属 guardian 的私有启动帧，不进持久绑定或证据。项目来源不能使用该环境权限，用户级最小系统变量和明确引用范围归[Service owner](../../../../apps/service/README.md#自定义-mcp-表单与启动配置)。没有回退到直接无监督 spawn。

受管 Registry 的必填应用环境使用同一可信晚绑定端口。当前制品内的[固定启动器](registry-local-launcher.ts)只读已声明的值，使用明确且独立的环境安装依赖，在核对固定包入口后将该组值交给最终应用。安装器和应用进程均属于同一个现有 guardian，Service 使用原停止证明回收该连接的安装目录。[Service 负责文档](../../../../apps/service/README.md#agent-plugins-受管来源)

[Windows guardian](windows-stdio-guardian.ts)使用内部[原生 owned-child](../platform/process/windows-owned-child.ts)：无名非继承 Job／KILL_ON_JOB_CLOSE，suspended CreateProcessW 与准确三 stdio HANDLE_LIST，Assign 原 process HANDLE 后才 Resume。超出 CreateProcessW 工作目录长度的路径使用系统提供的短路径，并在启动前核对两者指向同一目录。该 leaf 不依赖旧 runtime-host／Rust runner，不接受 caller SID／ACL／HANDLE，不提供 Shell sandbox。只覆盖原 Job 成员，外部系统 broker 代启动的工作和远端 Tool 效果另保未知边界。

配置仍由原 Source／SQL connection Job／bootstrap 私有事实选定，准入和 freshness 在 await 后及每次 wire 前复核。Windows 要求绝对 `.exe`、完整 argv／cwd 与明确 env；`.cmd`／`.bat` 返回 `mcp_stdio_executable_unsupported`，不发现 COMSPEC／PATH。Node／Bun executable 加脚本 argv 保原声明。guardian 与业务分别只继承所需管道，秘密和 env 不进 argv／证据。stdin 是私有 first-instance named pipe 的有限 overlapped write；cancel 后保原 buffer／event 到真实 completion，stdout／stderr 在停止后继续完整排空 EOF。

自然根退出、cancel、parent EOF 共用准确 closing。只有原 root 实际 wait／exit code、原 Job ActiveProcesses=0、所有 I/O completion 与原 pipe／thread／process／Job HANDLE 确认关闭才报告业务资源关闭。开始已创建资源后失败返回 `WindowsOwnedChildStartError.cleanup`，guardian 先等原 cleanup，unknown 时保 native owner／keeper，不把同步 throw 当成零资源。parent 另外用实际 spawn PID 的原 observation HANDLE／FILETIME 绑定 ready 自报出生；实际 guardian exit＋close、原对象 dead 和 `observationClosed=true` 都确认后才 `ended`。原 startup 和 grace＋4000ms stop 预算保持，超时保存首个 unknown，迟到证明不改写为成功。

私有Job owner新增成员只读观察与 `terminationRequested` 后，guardian的ready／terminal显式投影原v1 owner结构和job两字段；公共closed v3严格语法、Soak交接及cold证据不接收该私有新增字段。原完整port／codec文件保所有断言，本机有限结果仍不代Windows原生资格。

closed v3／`windows-job-members` 保原六字段 binding、owner、guardian 原出生／reap／观察关闭、server 原 wait 和 Job 空树；不存 native HANDLE、command、env、路径或 secret。旧 Darwin v1／v2 严格分支未拓宽，纯 decoder 与 cold GET 不加载 FFI、不构建 owner、不重连。v3 的 `closed` 只描述 guardian 内 business owner，parent 原观察对象另由 `observationClosed` 明确表达，不能只凭前者宣称 transport 完成。

[有限 owner 控制流](../../test/isolated/jobs/windows-owned-child.test.ts)与[port／codec](../../test/isolated/mcp/windows-stdio-port.test.ts)在本机验证 private ABI mock、原 binding、startup／cancel／closeUnknown；真实 Windows 用例保原平台 skip，尚未执行。[正式封装消费者](../../../../apps/service/test/isolated/mcp-source-packaged-default.test.ts)核两个 guardian 进入完整候选、默认 Profile 来源→原 SQL Job→Tool→Session cancel→cold 原 C／E／完整 output 零 Provider／RPC，并在 Windows 分支要求 v3／原 FILETIME／空树／observationClosed。本机实际 macOS 成功只证明该邻接与封装消费，Windows Job／HANDLE／pipe、installed 版本切换／维护恢复和全部正式客户端资格仍待既定实机验证，当前不得宣布平台或阶段退出。持久取舍归[Windows Note](../../../../.agents/notes/proposed/architecture/2026-10-10-windows-mcp-job-ownership.md)。

## Linux stdio 所属 namespace

[Linux transport](linux-stdio-port.ts)使用独立[direct-program owner](../platform/process/linux-owned-program.ts)和固定[原生 init](../../native/linux-stdio-init.c)。可信 Bubblewrap 建立 user／PID namespace、init为PID1，原宿主文件与设备、网络保持；原 command／argv／cwd／env直接execve，MCP不消费Shellmode／`-c`／文件或网络沙箱规则。fd0为真实业务stdin，fd3为私有控制，fd4以`KITEMCP1`交接完整配置，字段／严格UTF-8／NUL／EOF／原close有界核验；配置、环境和路径不入argv或冷证据。业务只继承0／1／2，清capability后执行。

Service持原wrapper、SCM credentials、init／root pidfd和namespace FD，以原birth／父链／NSpid映射核namespace→P→held root→G交接。stdout按SDK帧完整UTF-8解析，stderr、启动队列和pending write保持既有有限预算。`writeStdin(bytes,beforeWrite?)`在ready等待之后同步执行可信来源／原binding／signal复核，随后直接入队，中间零await；失效保零RPC。cancel使用独立控制，不等待业务写；取消诱发的合法EPIPE／stream-close仍使原write拒绝，由严格停止合取决定owner结果。

只有原root WNOWAIT／waitpid／raw status一致、namespace ECHILD、init／root原pidfd死亡、wrapper实际exit0／close／双EOF、stdin及配置真实关闭、pending write收束和全部原FD确认关闭才`ended`。启动清理unknown交回原facade，首unknown强持owner与证据、迟到terminal不升级。closed v4／`mcp-owned-pid-namespace`核原六字段scope和这些有限事实；[纯decoder](linux-stdio-process-evidence.ts)不加载FFI／读`/proc`／重开FD／连接，旧v1／v2／v3语义保持。

unknown-owner的固定stderr诊断与Shell init共用相同的准确长度／EINTR／短写错误边界；原无限等待、零完成receipt与FORTIFY／Werror保持，见[诊断与构建验证](../jobs/README.md#linux-宿主与严格补偿源码)。

Linux构建脚本生成并核x64／arm64 ELF `dist/mcp/linux-stdio-init`；显式`mcpStdioLinuxAssets()`定位本包原资产及canonical Bubblewrap，没有源码或安装机编译fallback。正式[Service assembler](../../../../apps/service/src/process-service.ts)沿原Source选择它；[来源工厂](../../../../apps/service/src/mcp-source-configuration.ts)在明确资产装配、resolve／admit／最后wire边界核原完整字节／EOF／devino／mode／mtime／ctime。原资产FD关闭unknown保首错与原对象、不重试，内部Profile门禁接现有装配cleanup及beforeResourceClose，阻正常Store／Profile／candidate释放，cleanup不依赖freshness。

[owner整文件](../../test/isolated/mcp/linux-owned-program.test.ts)、[SDK／cold整文件](../../test/isolated/mcp/linux-stdio-port.test.ts)和[Service新FD整文件](../../../../apps/service/test/isolated/mcp-linux-source-assets.test.ts)仅证明本机private ABI mock、完整原RPC、wire漂移零入队、取消写错误及关闭／unknown控制流。[正式封装整例](../../../../apps/service/test/isolated/mcp-source-packaged-default.test.ts)保原180s／12s、Mac／Windows断言，Linux分支要求真正构建资产、原namespace host身份、完整终态和cold原C／E／output／cursor、零Provider／RPC。Linux native owner和正式整链缺compiler／Bubblewrap或真实失败必须失败；只有非Linux条件skip。实际Linux、installed版本／维护及全部客户端资格仍待重构后验收，本机macOS邻接不代其资格；持久边界归[Linux MCP提案](../../../../.agents/notes/proposed/architecture/2026-10-10-linux-mcp-owned-pid-namespace.md)。

[Service HTTP port](../../../../apps/service/src/mcp-http-port.ts)提供另一显式 trusted transport：完整 DNS 候选核验、socket 地址 pinning、原 Host/TLS servername、禁止 redirect/proxy 继承和有界取消/关闭。秘密 headers 由宿主注入，不进入 lifecycle 固定配置或目录；仍必须提供真实 Job 准入。它与 stdio port 的资格分别验证，不能由低层 adapter 的默认 fetch 推导。

公共 `./mcp` leaf 同时导出纯 `decodeMcpStdioProcessEvidence`；冷消费者只解码原记录，不调用原生观察、signal 或 spawn。正式 port 在 READY 私有帧的 broker PID／parent／birth 验证后实际读取其内核状态，保存当时的 alive／reused／absent／unavailable；不再固定写 unavailable，也不由出生记录推定仍存活。原 terminal 的实际 exit／close／reap 和 guardian exit:null 合同保持。

三平台[原完整 Soak 的 stdio 场景](../../../../tests/fixtures/unified-agent/soak/mcp-owned-stdio.ts)现均接默认 `mcp.json` Source、Core 准入和 connection Job：真实 SDK 依次调用 sources.list、connect 和原远端 Tool，server exit7 后原 Tool 保 outcome_unknown。连接 Job 归独立 operation.job Command、runId:null；connect／call Tool 沿原用户 Run，身份取自真实 Store Execution。原 progress／terminal 经公开 decoder 和[有限交接校验](../../../../scripts/runtime/unified-soak-mcp-handoff.ts)核同平台、binding、原 ready→terminal 身份：macOS v2 三角色／coalition，Windows v3 原 FILETIME／root wait／Job0／guardian 实际 reap 与观察关闭，Linux v4 原 namespace／init-root 身份、root wait7／raw1792、wrapper exit0／双 EOF／FD全闭。cold 公共 GET 保三个完整 Execution、两个原 Command、Run、全部 Job 输出和 View，所属 Store 补核公开 DTO 不包含的原 reference；cursor 与 Provider 次数不增长。

[原场景调用者](../../../../tests/fixtures/unified-agent/soak/cases.ts)已删除非macOS直接stdio adapter诊断回退，原四项行为断言迁入同一正式Source；HTTP catalogue drift／release保持。compiled probe只定位父runner同候选的built guardian、实际运行时及Linux init，不源码回退或现场编译，缺资产或owner失败保原失败。`cleanupConfirmed`须原Source完整关闭及相邻fixture关闭均确认，原生unknown不被旧adapter关闭覆盖。报告中出现交接即核全部point；formal还拒绝缺原Job交接，旧无字段CI只保诊断范围。当前Mac有限运行证据不代Win/Linux原生及installed资格。报告只授予原 MCP connection Job 的有限证据，完整资源资格归[Runtime 边界](../../../../docs/active/runtime-resilience-qualification.md)。

## 连接 transport 凭据 broker

[createMcpCredentialBroker](credentials.ts) 使用明确注入的 `vault.resolve(credentialRef)`，factory 和 `issue` 不读 vault、不联网。`issue` 只供可信宿主签发 process-local opaque `McpCredentialRef`：私有 registry 绑定 profile、原 Store、canonical Workspace、Session、原 connection Job、配置 source/revision、server/configDigest、auth profile/policy revision，以及 purpose、expiry 和 revocation revision。已知字段封闭且有界；复制任意 DTO 或未知 ref 不能建立 registry 绑定。当前 closed purpose 仅为 `mcp.http`，含义是连接 transport 的 Bearer 认证，不是远端 Tool/Task 的逐操作授权，也不是 OAuth flow。最多 512 个 handle（宿主可明确调整至 4096），过期/撤销条目在显式签发时回收；新 broker/process 不能恢复旧 handle。

`withHeaders(ref,use,callback)` 冻结本次准确 ref/identity，在 vault lookup 前后及 callback 使用点复核范围、期限、撤销和 signal。lookup 等待可由取消及时结束；迟到 backend 返回不再调用 callback。只有可信 callback 临时接收 Authorization header，秘密不进入配置、目录摘要、Store、snapshot、result、诊断或日志。非法 header material 和 backend/callback 异常只返回有限错误码。JavaScript 字符串与已交给 HTTP 实现的副本无法保证清零，不能宣称固定 secret 驻留时长。

`revoke(ref)` 立即阻断这个 handle 的新解析和挂起解析，不会收回已有 header 或已发送请求，也不自动关闭另一 Session 的连接。撤销 broker handle 与删除底层 vault credential 的范围不同；显式删除共享底层 credential 会影响所有依赖它的未来解析。底层可靠持久化/跨进程撤销仍是注入 backend 的契约，本次只使用临时 vault，未验证 OS keychain。

[Service HTTP port](../../../../apps/service/src/mcp-http-port.ts) 的可信 `servers[].credential={broker,bind}` 在原持久 connection Job 准入后，从实际 SQL Job/Session/Workspace 和可信 source 固定 ref/identity。port 再核对 Store、Session、Job、server/configDigest，拒绝同时提供 raw Authorization/Cookie 的歧义配置；每次真实 pinned socket 前重新物化凭据。请求 signal、本 owned transport 关闭和有限 timeout 共同约束等待，关闭后迟到解析不会创建 socket。旧式可信 host headers 路径仍存在，它不能被本 broker 的资格自动覆盖。该接入不代替普通 Core permission、不允许 JSONC 自报 Workspace/source/purpose，也未接默认配置共享 vault；OAuth 和远端 tasks/reconcile 不由凭据接入本身完成。

[broker 测试](../../test/isolated/mcp/credentials.test.ts)与[真实 SQLite/HTTP 测试](../../../../apps/service/test/isolated/mcp-credentials.test.ts)核实签发零 lookup、每项 identity/purpose/expiry/revision 拒绝、挂起撤销/取消零迟到使用、真实持久 approval card 未批准与失效凭据零请求、两 Session 隔离、已收到请求保留真实成功事实，以及准确 Session 取消关闭 transport 后零迟到 RPC。与原 [HTTP port 测试](../../../../apps/service/test/isolated/mcp-http-port.test.ts)组合在 macOS/Bun 1.4.2 实际执行通过：11 pass、112 assertions。使用固定模型、临时 SQLite/vault 和本机假协议端点，不涉及用户凭据、真实 OAuth 登录、付费接口或新的 TLS/三平台资格。

默认宿主装配接受原 `McpLifecycleOptions` 对象或可信同步 `McpHostFactory({profile,credentialVault})`。`createDefaultProcessConfiguration` 先创建一个 vault，再将同一实例交给 factory 和 configuration management；factory 收到冻结的选定 profile，只构造生命周期与可信 port，不应在批准/持久 Job 派发前读取秘密或联网。JSONC 仍只能选择宿主白名单 server ID/版本，不能提供 factory、credential binding、URL/header/env 或权限。factory 可通过可信已打开 Store 的闭包查询原 Job/Session/canonical Workspace/source 并签发 handle，不需要额外 Runtime 管理协议。未配置该可信 factory 的默认 main 不发现 MCP 或认证环境。

[默认共享 vault 回归](../../../../apps/service/test/isolated/default-mcp-credentials.test.ts)在 macOS/Bun 1.4.2 实际通过（2 pass、35 assertions）：真实默认 compatible SDK Model 提出普通 `mcp.connect`、connection Job 派发后连接，下一 Step 读取真实远端 schema 并完成 RPC；配置管理 put/revoke 与 broker 共用临时 backend，A 凭据撤销阻止 A 未来请求，独立 B 凭据仍可完成新 RPC；已成功记录不改标。持久 Ask card 等待时凭据读取/MCP socket 为零，manager 在挂起 lookup 中撤销阻止迟到 RPC，views/管理回执不含秘密。该证据没有接真实 OS keychain、OAuth、远端 tasks 或通用逐操作权限服务。


## Resources / Prompts 的普通持久执行面

`builtin.mcp` 提供 `mcp.resources.list`、`mcp.resources.read`、`mcp.prompts.list`、`mcp.prompts.get` 四个普通 Tool 和同名 Action，版本均为 `1`。它们与 connect、remote Tool、Task 分别授权，默认 metadata 为 `effects:['external']`、`safeRead:false`；远端 readOnlyHint、连接审批或目录结果不能授予其他操作权限。Action 复用普通 Extension invoke/Job 记录，Query 复用现有 public Extension 通道，没有新增 SDK 私有端口。

四项公共输入固定 `{serverId,connectionKey,configDigest,generation}`。`connectionKey` 来自原 connect 输入，digest/generation 来自实际连接目录。read 另需 `{catalogueExecutionId,descriptorDigest,uri}`；get 另需 `{catalogueExecutionId,descriptorDigest,name,arguments}`，arguments 为有限字符串 map。Store、Session、Run、请求 Execution 与连接 operation identity 从原 Context/SQL 事实取得，不能由输入自报。lifecycle 核实实际原 connection record、live entry、原 connection Execution/version 和完整 operation ref；无原连接、跨 Session/Store、fork/import provenance 或旧版本在 wire 前拒绝，不以历史重连。

list 保存原目录 Execution 对应的不可变 data record，目标 descriptor 的 SHA-256 使用 canonical JSON，避免 SQL projection 重排对象键改变摘要。read/get 核实同 scope 下真实成功的原 list Execution、Run/input digest、配置/generation、目录与 descriptor；URI/name 变化、错误目录引用、缺 required 参数或未声明参数拒绝调用。原输入克隆冻结；审批等待期间调用者修改原对象不改变持久请求或 wire。资源 response 的 contents URI 必须仍是原请求 URI，矛盾结果保留 unknown。目录版本只保证捕获的本地 generation；没有资源/提示通知刷新或未通知的远端变化探测，新 list 是新的普通执行。

leaf 的 `scope.captureRead(expectedGeneration).execute(request,{signal})` 只捕获已有 client 与 connection/catalogue generation；它不调用 lazy `connection()`。每个分页 RPC 和 read/get RPC 前作最后 freshness/signal 检查，无 await 后切换 client。wire 前失败/取消明确没有 adapter attempt；wire 后断线、超时、取消、schema/预算问题保留原 Execution 的 unknown，不重发、不伪造远端停止。原 frame/body、item/page、并发和 timeout 上限继续适用；聚合目录也受整体 body 上限约束。

成功结果保存原 binding、请求、目录或完整结果/原 artifact 引用，Query `mcp.resources`、`mcp.prompts` 输入 `{serverId?,afterKey?,limit?}`，按原 record key 返回有限窗口及 `nextAfterKey`。列表记录同时提供 raw descriptors 与对应 canonical digests。Query 只读持久数据与本进程 live availability，冷启动为 `live:false`，零连接、Model、凭据或 RPC；未知执行不会制造成功缓存。记录写入的 `executable:true` 仅要求 Core 核验原 namespace/Store 写入资格，远端正文仍是 data，Query 不生成 executable Action。

完整正文封装为 `source:'external_mcp_data'` 的普通 Tool 消息。Prompt 的 description、多条 messages、原 role 和全部 content 保留为远端低信任数据；不会成为 system instruction、自动注入提示或赋予权限。超过 8192 bytes 的完整 JSON body 经原 Execution scope artifact 发布，并通过 `modelContent` 完整 EOF/hash 验证进入 Model；缺 ArtifactWriter 时明确 unknown，不用摘要冒充完整正文。Resource text/blob、URI 与 MIME 同样保留为数据，不按远端 URI 打开额外文件或 fetch。ArtifactStore 由正常 Service process 装配提供。 旧版资源／提示词完整 JSON artifact 仍可通过原 Execution ID 分页读取；显式 `image_index` 从经核验的原外部数据 envelope 中选择 resource contents 或 prompt message 的原始图片块，仅发送对应有界原图，不发送编码文本；无效索引、格式、scope 或 MIME 明确失败且不重调远端服务。

[leaf 回归](../../test/isolated/mcp/reads.test.ts)覆盖无 live capture 零连接、原 generation 失效、捕获参数、不重连、取消前零 wire，以及实际返回 body/item 预算拒绝。[默认 Service 回归](../../../../apps/service/test/isolated/mcp-resources-prompts.test.ts)使用固定 compatible SDK、临时 SQLite/ArtifactStore、真实 pinned HTTP 与 macOS owned stdio guardian，覆盖四项普通 Tool 的完整 Model 流程、独立 Action deny/Ask、原目录与参数绑定、跨 scope/旧版本拒绝、cold Query 零 I/O、wire 前后取消和完整低信任 Prompt。它不资格化 OAuth、用户 server 管理、资源模板、sampling/elicitation 或三平台 stdio 发行。

## Live 远端 Task 与普通 Job

[live Task adapter](tasks.ts) 将已连接目录中的 `execution.taskSupport=required` 工具登记为普通 Tool 与对应 `<toolId>.task` Job；直接 adapter 默认仍拒绝此模式，lifecycle 明确启用并通过 `getCachedJobs()` 纯缓存投影提供额外 Job 定义。版本封存真实 transport 配置摘要、原 descriptor、Task adapter 版本 `1` 与服务器公布的 Task capabilities；旧目录版本不能在准入等待后换成新定义。普通 Tool 权限与普通 Job 权限分别执行，连接认证、远端 annotation 和目录发现不产生授权。

Tool 通过原范围 `operations.ensure` 创建 detached Job，只返回原 OperationRef 和已调度事实。Job 输入包含实际 arguments 与固定 binding，供独立授权核对；私有票据还绑定原 Session/Store 与捕获参数，最多保留 512 项待启动票据。仅在真实 Job dispatch 之后，`start` 才再次执行准入/版本复核并发出一次 task-form `tools/call`。真实 taskId 连同原 Store、Session、Job execution、server/config/catalogue/definition 及协议 capabilities 保存为普通 Job reference。响应丢失不重发启动，获得 taskId 不表示任务成功。

任务票据只允许原会话使用一次。参数按 JSON 值核对，对象键顺序无关，数组顺序、嵌套值和绑定信息必须一致。调度请求与私有参数分别保存副本。校验前后及读取原执行记录后检查取消，尚未调度时记录 `adapterAttempted: false`。

唯一普通 Job observer 使用官方 SDK 协议 schema 查询 `tasks/get` 与 `tasks/result`；可取消等待将远端 poll hint 限定为最多 250ms，避免 SDK 默认不可取消的长 timer。completed 之后还须核实真实结果及固定 outputSchema；failed/cancelled 使用真实 Task 状态。`input_required` 不触发 sampling/elicitation 或自造回答，明确保留未知事实；失联、错误结果及未知 Task 不成为成功。取消只发送原 taskId，`cancelled` 才确认 stopped，working 回执仅 requested，断连接不代表远端停止。已结束或已确认停止的 Task 释放 connection lease；未确认停止的关联保留到明确关闭 adapter，不从未知状态推导释放。

[协议反例测试](../../test/isolated/mcp/tasks.test.ts)使用官方 SDK 内存 transport，验证缓存零 I/O、等待准入时目录变化拒绝旧 RPC、Tool/Job 精确版本、参数捕获、scope 释放后的原 Task lease 和丢失 handle 不重发。这是协议证据，不是网络/进程资格。[真实 HTTP/Core 测试](../../../../apps/service/test/isolated/mcp-tasks.test.ts)使用临时 SQLite、固定 Model 与受控本机 pinned HTTP，验证 durable dispatch 先于 task 创建、独立 Task Job 持久审批卡未批准/取消零创建 RPC、父 Run 结束后继续、另 Session 停止不关闭原 Task、真实结果/错误结果、取消/未知和只读重开零网络。新增协议 2 pass / 22 assertions 与真实 HTTP/Core 6 pass / 51 assertions；包含既有目录、生命周期、凭据和 pinned HTTP 的受影响组合为 38 pass / 412 assertions。

此适配只覆盖 live 非交互远端 Task，未实现 OAuth 自动登录、sampling/elicitation、冷启动 reconcile 或任务接管。缺 live handle 明确 unavailable，不从持久 reference 自动 reconnect/restart；显式冷恢复仍需 Core 的合法 owner 入口。HTTP connection transport 的凭据 purpose 仍为 `mcp.http`，不声称远端 Tool/Task 逐操作认证。已有 transport/frame/目录预算、完整大内容链路及跨平台资格边界继续分别按对应 owner 记录。


[默认 Service Task 装配测试](../../../../apps/service/test/isolated/default-mcp-tasks.test.ts)通过正式 compatible SDK、本机 pinned HTTP 和临时 SQLite 验证同一 Run 首轮 connect、下一 Model 获取固定 Task schema、普通 Task Job 的真实 reference/终态，以及父 Run completed 后仍继续。独立 Task Job 在 Ask 下产生持久审批卡：connection 与 Tool 的 Full 授权不代替它，未批准/原卡取消均零 task 创建 RPC。新的 Run 移除 server 选择后零新 Task RPC；未知 server 在 Provider 前拒绝，原 Task 历史不重放。纯 catalogue Query 不调用 Model 或 socket。这里的 mode/trust 来自显式可信宿主 `readPolicy` fixture，不冒称新的权限管理 UI 已由本测试资格化。

[Service MCP configuration](../../../../apps/service/src/mcp-configuration.ts)同时登记 captured Task Job 与远端 Tool 的 kind-specific metadata：同实际版本、`effects:['unknown']`、`safeRead:false`，不从 annotations 自授权。`select.listCapabilities()` 仅返回当前选择的实际 bootstrap/connection 与缓存动态定义；顶层 `listCapabilities()` 仅返回实际静态注册，二者均不连接或更新目录。额外 Task Job input 的 server/configDigest 必须匹配当前 Run 的固定选择；未知或旧版本 remote 定义局部拒绝。新 Run 的选择变化不重写已经派发 Task 的原关联。这些纯列表供默认权限 owner 构造实际 allowed 集合，Model 授权不代替 Tool/Job 授权。新增默认测试 4 pass / 34 assertions；与原默认 MCP、权限和共享凭据装配组合为 14 pass / 164 assertions。

## 普通 Server 选择与 live 工具目录刷新

首次目录请求交给 HTTP 传输后，若凭据检查在发送前拒绝且传输提供明确证明，刷新以凭据不可用收尾。已经开始网络请求、已有目录分页或缺少未发送证明时，仍保留未确认结果。关闭原连接后可用当前凭据新建连接。工具调用的结算规则独立于目录刷新。

Service 的显式 host 工厂 [createMcpManagement](../../../../apps/service/src/mcp-management.ts) 返回普通 Extension `builtin.mcp.management`、可信 capability 描述及 allowed 表项目。`runtime: () => runtime` 在实际 Action/Query 时晚绑定，factory 不读取 Store、配置、凭据或连接。宿主提供准确原 Store/Session/canonical Workspace 范围的同步 registry supplier，有限 registry 只含稳定 ID、config digest、transport kind、source kind/ID/revision 和独立 `admitted` 事实；外部宽权限不能代替 source 准入。此目录不接受或注册用户 URL/command/env/auth，不实现 OAuth，也不替代正式客户端管理面。

只读 Query `mcp.servers`（输入 `{}`）返回当前可信注册项、selected 状态、范围和六字段 `readSet`：`userEtag`、`workspaceEtag`、`explicitDigest`、`registryDigest`、`registryRevision`、`scopeDigest`。它读真实配置和 host facts，零连接、credential lookup 与 Model。`scopeDigest` 绑定原 Store/Session/Workspace 路径和 dev/ino；另一个 Session 即使文件 ETag 相同也不能重用来源快照。

Service 的专用只读 `mcp.server.locations` v1 Query 另提供已核实的固定配置文件位置，完整合同归 [Service MCP owner](../../../../apps/service/README.md)。它保留原 Store／Session／Workspace／readSet 绑定，核当前来源 path digest，只返回 Profile／Workspace 的固定 `mcp.json` 位置或明确 `null`，不开放任意路径、配置正文或执行权。配置位置是客户端展示事实，不修改 `mcp.servers` 的 canonical 选择快照。

[lifecycle.ts](lifecycle.ts) 的只读 `mcp.server.status` v1 Query 输入 `{}`，从实际 `readExecutionGroupSafety()` 取得 Store／Session 身份，只观察同范围的 owned live entry，并复核原 Job 的 ID、kind、definition ID／version 和实际状态。返回有限连接状态、原错误码及能力数量；连接中不冒充已 ready，未知停止不冒充已结束。工具数量来自实际当前 catalogue；资源／提示词仅统计已保存、同 Store／Session／connection Execution／configDigest／generation 的 list 记录。尚未读取、没有对应记录或同代记录计数存在歧义时返回 `null`，明确表示未知，不能当作零项。记录读取期间若 owned entry 或 catalogue generation／availability 变化，就不拼接两代事实。Query 不创建连接、不调用远端 list、不读凭据、不调用 Model，也不赋予 Tool 或 Job 权限。

正式 CLI 的 [MCP Host](../../../../apps/cli/host/tui-mcp.ts)按 `mcp.catalogue.nextAfterKey` 读取完整历史目录，每页核原 Store／Session／operation ref／configDigest，拒绝重复 key、坏游标和错误 live 来源；后页失败或取消时不把首批 live 集合发布成完整观察。Server 详情集中展示这些有限状态和数量，未知保持未知；认证状态只采用客户端已核实的准确原认证 Command／Execution 与当前来源绑定，不用查看目录探测凭据。[生命周期测试](../../test/isolated/mcp/lifecycle.test.ts)核真实 dispatched Job 的连接中、已连接／工具数量、未读资源数量、另一 Session 隔离及原查询零 I/O；[CLI Host](../../../../apps/cli/test/isolated/tui-mcp-host.test.ts)和 [UI 详情](../../../ui/test/tui/mcp.test.tsx)分别验证完整分页来源与正常可见信息。这些只读展示不替代下述独立来源批准、普通连接审批、认证及强制重连合同。

普通 Action `mcp.server.select` v1 输入 `{serverId,enabled,scope:'user'|'workspace',expectedReadSet}`。实际身份来自原 Execution/Command/Session/Workspace，不来自输入。新 [配置选择 leaf](../config/mcp-selection.ts) 复用原 JSONC 文件锁、ETag CAS 与 publication 校验，在锁内再次读取完整 source/explicit/registry，保留 comments 与未知字段。更高优先级来源已声明同项时拒绝低优先级选择。动作有独立写权限；deny、Ask 等待期间任何准确 source 漂移均零写入。内部 HostMutation ID 固定为 `mcp-select-<actualExecutionId>`，主体及 Store 保持实际事实，复用原 `config.user.write`/`config.workspace.write` journal；Action 结果保留 mutation 回执与原执行绑定。文件发布与 SQLite journal 不是同一事务，发布后回执失败返回原 ID 的 unknown/pending，仅查原事实，不自动重试、清除未知或宣称 applied。选择不修改当前 Run manifest 或原连接。

普通 Tool/Action `mcp.catalogue.refresh` v1 输入 `{serverId,connectionKey,connectionExecutionId,configDigest,generation}`，复核原 connection record、operation ref、实际原 Job 身份和当前 live Entry。`scope.captureRefresh(generation)` 只捕获已存在 client/cache，每一实际 `tools/list` RPC 前最后复核准确连接、scope、catalogue generation 和 signal，不调用 lazy `snapshotTools()` 或自动恢复。目录有界完整读取并通过原 schema/definition 校验后才发布；变化提高代次，未变化保留代次。下一安全 Step 披露实际新 schema，旧 Tool/read/refresh 捕获在 wire 前准确拒绝；移除工具不删除旧执行历史。另一 Session 的原连接和目录保持。

取消在 wire 前返回已知 cancelled，派发后的取消、超时或异常保持 unknown，零重试、无成功刷新记录。成功刷新单独保存 `refresh/<actualExecutionId>`，绑定原 input digest、原 Store/Session/Run、connection operation ref、原 connection record revision、前后 generation 和有限定义 projection；原 connection record 不覆盖。持久记录失败使本目录失效并保持 unknown。`mcp.catalogue` 的原历史 projection 与可选 `currentCatalogue` 分别展示，冷读取没有 current live catalogue，也不依据历史自动连接；同 Session/server 后来的新连接只附着其自身 operation ref，不把新目录投影到旧连接 record。

[Service 实际管理资格](../../../../apps/service/test/isolated/mcp-management.test.ts)通过公共 Client Query/Action HTTP 通道、真实 SQLite/JSONC、临时 Bearer vault、固定 compatible SDK、本机 pinned HTTP 和 owned stdio，核对完整来源 CAS、独立 deny/Ask、错误原连接 ID、Model Tool 与普通 Action 刷新、新下一 Step schema、其他 Session 保持、取消前后、原 pending mutation unknown 和冷历史零 IO。[选择锁内 race](../../test/isolated/mcp/selection.test.ts)及[旧 capture 拒绝](../../test/isolated/mcp/reads.test.ts)分别验证文件 publication 与 adapter 最后 wire 边界。默认 Service 已由 owner 接线本管理 Extension 与可信 host registry，真实默认 registered/empty 两分支经 Client 验证；默认 process 的原始来源装配由 Service source owner 接线；当前 OAuth/续期和正式 TUI 管理入口由各 owner 实施并独立验收；这组较早管理测试不证明它们，真实系统浏览器、OAuth PTY 与跨平台资格仍待取得。


## Scoped raw source connections

[私有来源 leaf](../config/mcp-sources.ts)读取选定 Profile 的 `mcp.json` 和实际 canonical Workspace 的 `.kite-code/mcp.json`；[配置 owner](../config/README.md)定义完整 ETag、项目遮蔽、可信变量、approval/auth binding metadata 与锁内 CAS。MCP Runtime 不读旧 home，不使用 ambient env，不接受 raw 配置中的自报授权。raw、归一化 transport 和安全 registry 摘要独立保存；`source.admitted` 只表示来源装配资格。

[Service source factory](../../../../apps/service/src/mcp-source-configuration.ts)以晚绑定的实际 Runtime 读取 Store/Session/Workspace/Execution；仅明确注入的Linux原生资产在装配时核完整只读seal，用户来源／凭据与transport仍不在构造时读取或执行。Host 的一般 JSONC 命名选择只收窄已 admitted 来源；字段 absent 默认选 raw enabled 来源，显式空集合选择零项。静态 programmatic registration 保持原 Job；动态来源统一使用 `mcp.source.connection@1`，避免与合法 programmatic ID `source` 对应的 `mcp.connection.source` 冲突。持久 Job input 只含 safe server/config/capture digest、原 Store、key、bootstrap ID、实际父 Execution ID/input digest，不含 URL、command/env、Bearer ref 或 private source。

自动审核下，新的 Run 为动态 STDIO 来源的同一次已批准连接建立所有者证明。父 Tool 与实际派生的打开连接 Job 具有相同的保守外部／未知效果，精确匹配原父执行、来源选择、捕获配置、启动事实及当前连接票据时，通过现有持久父审核证据完成最终授权，不重复请求模型审核。证明不可用、来源改动、不同工作或用户拒绝时继续原独立审核或停止；后续远程 Tool 的权限不继承。已封存且缺少此合同的旧 Run 保留原审核路径。


`builtin.mcp.sources` 注册一次。普通 `mcp.sources.list` Tool 和只读 `mcp.sources` Query 公开分页 safe ID/name/transport/摘要及局部 unavailable code，不连接、不取凭据；目录不是 grant。Host 可将原 Run 冻结 selected metadata 作为低信任 user ContextSources 贡献，首次 Model 可见 safe ID，而实际 list/connect/Job/wire 仍独立检查原 capture。未 bind Runtime 的 standalone 装配使用纯 `unboundSelection`：原实际 command/session/workspace 形成零 selected、`readSet:null`，不读文件、不猜原 source 或 granted 权限。坏 source、热漂移或 unavailable Query 不启动恢复；无 selected source 的普通 Model 没有 raw MCP 文件恢复依赖。

普通 Actions `mcp.source.approve` 与 `mcp.credential.bind` 要求原 server/readSet（bind 另含有限 expiry），始终产生实际独立 Question，并核 Store 中原 answered Interaction、accepted revision、subject、原 request 和原 Execution。宽 policy 不代替用户决定。准确 source/approval/binding locks 内 CAS 后，通过独立内部 HostMutation ID 保存原 receipt；文件/SQLite publication 非原子，unknown 只保原 ID，不自动重做。长期来源批准和 credential binding 绑定 Profile+Store+canonical Workspace/source/server/auth-profile/purpose，允许同 Workspace 后续 Session 重用来源事实；每次 Tool/Job 的 Session/Run/Execution 权限仍独立核验。保存 proof 的原 Session 不重标，恢复至新 Store 不自动重绑。

source resolver 冻结私有 server/port，来源变化使旧 Run/连接/捕获局部失败，下一 Run 才捕获新来源。实际普通 source Job 存在并获得独立许可后，才可解析 Broker/vault 或 opening port。HTTP 在 vault 前、异步 DNS 后及真实 socket 前，stdio 在异步 admission 后 guardian spawn 前、start request 与 RPC stdin.write 前同步复查 source read-set/signal；清理写入不受 stale hook 阻断。adapter cached capabilities 在来源失效时撤下，不能阻断无关普通 Tool/Model，也不能 lazy reconnect。文件复查与不合作编辑器后的 rename/socket/spawn 不宣称 OS 原子。

已发布的主会话用户 STDIO 连接，只在接受原已派发同步 Tool 的、经 SDK 解码和 schema 校验的回包时，允许同一有效用户来源文档的 ETag 因无关条目变化而不同。仍核原 holder、目录代次、signal、原来源及当下选择、作用域、工作区及批准／凭据等其余读集；无法证实则保留结果未知。它不更新原 Run 快照，不改变目录、准入或任何后续 RPC，也不重发。见[原响应隔离回归](../../../../apps/service/test/isolated/mcp-published-tool-result.test.ts)。

[Service source 资格](../../../../apps/service/test/isolated/mcp-source-configuration.test.ts)覆盖实际公共 Client/HTTP、SQLite、临时 vault、固定 compatible SDK、owned stdio：安全目录/首 Model、项目遮蔽、实际批准/绑定与伪 proof 拒绝、独立 Job deny/Ask、原 Run 漂移和下一 Run、完整低信任 Prompt artifact、DNS/vault barrier 零 wire、cold metadata 和 unknown 原事实保持。[stdio admission barrier](../../test/isolated/mcp/stdio-port.test.ts)核实际 SQLite Job 与 source 变更后零 guardian startup ledger，原未知 Job及 drain refusal 保留。此资格不声明 OAuth、完整 raw 编辑界面或跨平台 stdio。

Service source factory 的 `deriveChildSelection` 在 resolver 阶段封存父原选择与完整来源 read-set、安全 parent Run/Execution/root-work 身份；当时不产生 child ID。实际 child 激活后，可信 host observer 核实际 Session/Run/Command/carrier、完整 child configuration 与父原 snapshot，才独立派生 child 内存 binding。父 snapshot 和 Session digest 不重标；同 Workspace 的长期来源批准可复用，但 child connect Tool 和 source Job 仍各自核独立权限，Core 继续按父子 policy AND。最后 transport hook 同时保原 parent/child 来源和批准/auth/root 字节检查。[delegated source 资格](../../../../apps/service/test/isolated/mcp-source-delegated.test.ts)核真实独立连接/效果、两次原用户 Ask、独立 denial、捕获后漂移零额外连接、错误 scope/template 与真实双 Workspace 派生拒绝。父原 catalogue 尚未包含远端 schema 时，child 引入新 Tool 仍由 Core 动态上界准确拒绝。默认 worker 的固定 role wrapper 只从 `snapshot.configuration.mcp.sources` 读取原封存选择，普通 root 从 `snapshot.mcp.sources` 读取；不展开任意层次。真实 carrier 从持久 `child.start` Command 的原 `parentExecutionId` 精确读取，再核全部 activation/配置关系。[默认 child 资格](../../../../apps/service/test/isolated/mcp-source-default-child.test.ts)的一层正向与 deny/source drift/cold-parent schema 场景通过真实默认策略、SDK 持久 Ask、SQLite 和 owned HTTP，核 child Tool/Job 分别批准、效果一次及父原完整 read-set 不变。当前执行只允许主 Agent 创建直接子 Agent；来源链校验不授予下一层创建权限。默认 child 整文件5项201断言覆盖 root／child 独立连接、5张准确审批卡、远端效果一次和原完整 read-set/schema，保留拒绝、漂移及冷读检查。公开 child 冷恢复的支持范围不由热执行结果扩大。

## 强制重连、持久发布与原事实

[lifecycle](lifecycle.ts)的普通 `builtin.mcp/mcp.reconnect@1` Action 接收[完整 closed input](reconnection-types.ts)。target 绑定准确 carrier Execution/key、六字段原 operation ref、真实 connection Job、config digest 和观察 generation；carrier 可为 warm B 引用 Job A，也可为准确上一 R，不序列化递归历史。replacement 独立选择当前 Source capture 或 factory 固定 static config，不能互换或从旧 Run snapshot 推导新配置。

同 factory 的 Store+Session+Server 私有 ticket 绑定实际 holder、epoch/ref、原 R inputDigest 和 Job bootstrap。stop 前的拒绝保旧连接；实际 owned stop 与旧 Job 的持久 transportStopped 证明之后才 ensure 新 Job。新 Job 与 R 的普通许可独立，process slot=1仍可前进。held/unknown stop、未确认阶段 CAS、迟到 open 或缺原证明保持 fence，不从 Action 返回、目录 ready 或 finally 推导热可用。

新建立或私有preflight失败时，ready拒绝可能早于真实Job终态提交。父R沿准确原 `newOperationRef`、原signal和既有timeout执行普通 `operations.wait`，再用原完整parent/ref/input/Store/root-work及严格stopped/unopened证明分类；局部failure/ended状态只限定等待路径，不证明停止。新holder仍live但ready阶段或发布持久化失败时保持unknown和quarantine，不等待它将来停止。等待失败或超时仍unknown；新Job后来结算也不追改原R终态。

新目录 staged ready 后仍保 publishing ticket。Step、最终 Tool/Task wire、warm connect、后续重连、refresh 和 Resource/Prompt 准入都从原 R 实际 succeeded result、完整 catalogue/ref、inputDigest、Store/Session/root-work 与新 Job parent 证明确认发布。Query 先核完整成功事实，再 await 准确 holder 的发布证明；它不凭公共 phase 清票，冷 ready/live=false仍合法。callback保留在 holder 上，后续证明漂移继续拒绝。

ensure已保存原 Job、但 `new_planned` CAS 或 preflight失败且 owned port 尚未打开时，只可由私有 ensure ticket和真实 Job/ref/input/parent 身份返回 unopened supervision handle。observe保存准确 ended/failed及transportStopped，不能把自报 bootstrap、已打开或迟到 handle当作零 port；缺私有绑定保持原拒绝。该 leaf收尾不修改通用 Execution 终态规则。

[reconnection-proof](reconnection-proof.ts)与[query](reconnection-query.ts)把 stage视为索引，独立核实际旧停止、新 Job与完整原结果。`mcp.reconnection@1` input恰 `{executionId}`，closed envelope≤16KiB，actions/artifactRefs为空；oldStop.confirmed、ready、live/currentGeneration独立。历史读取零 Source、Workspace文件、vault、transport、Model、补record或cursor推进。已有 connection Query与metadata publisher只新增准确 R parent/catalogue 分支，普通 C证明不放宽。

审批或权限拒绝是否发生在建立连接之前，由原持久执行的派发观察、未调用 adapter 的结果及结构化拒绝事实共同证明；人类拒绝还须核同一执行绑定的已保存拒绝答案与原执行失败，保存拒绝不等于接纳批准。[Host 投影](../extensions/host.ts)只从 Store 提供必要观察，不接受 adapter 结果自报授权。公开英文说明只供展示，不作机器状态判断；已派发、未知结果或缺少可信原证明时，远端同名错误码和相同文字都不能证明连接未启动。[证明反例](../../test/isolated/mcp/reconnection-proof.test.ts)与[真实重连回归](../../test/isolated/mcp/reconnection.test.ts)覆盖这些边界。

停止结果消费者接受原两字段 `transportStopped:true/remoteToolStopConfirmed:false`，以及 lifecycle 已发布的两种准确第三字段：`ownedProcesses` 必须通过原 v1—v4 closed codec 并绑定原 Store／Session／Job／server／scope／configDigest，`ownedProcessesUnavailable` 只接受固定不可用原因。额外字段、两个观察字段并存或错绑定仍拒绝；原 Job 终态、definition/version、operation ref、resultRevision 和相应完整 resultDigest 继续独立核对。`confirmedStop`、`stoppedOrUnopened` 共用准确停止解码，覆盖旧连接停止、普通失败建立的隔离释放、失败 replacement 原 Query 和普通 connection 原 Query。replacement 核新配置摘要，不能套用旧 target；观察字段不代替 `transportStopped:true`。冷读取不要求当前 reader PID、不观察 OS，也不补授远端停止或全 Runtime 资源资格。

此前只迁移旧连接 `confirmedStop`，普通失败建立和失败 replacement 的两字段消费者仍拒绝真实 macOS owned 停止；普通失败结果缺冻结摘要也使原 connection Query 不能分类。真实红和修复后 [lifecycle](../../test/isolated/mcp/lifecycle.test.ts)、[reconnection](../../test/isolated/mcp/reconnection.test.ts)、[proof](../../test/isolated/mcp/reconnection-proof.test.ts)、[connection Query](../../test/isolated/mcp/connection-query.test.ts) 原四文件34项／666断言通过；提交屏障内仍unknown、准确停止后独立新连接、冷失败Query零重放和原严格反例保持。实际默认 macOS stdio 的失败建立、原 Query、新连接、完整 descriptor 与下一 Model 独立 Tool Ask／一次效果见 [Service 测试](../../../../apps/service/test/isolated/mcp-source-default-configuration.test.ts)。正常连接／刷新／重连、取消和正常退出复用仍适用的源码外 Native 整窗口证据；当前完整回归和限制归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-失败建立与完整连接恢复)。

[真实 Core 及故障用例](../../test/isolated/mcp/reconnection.test.ts)、[纯协议反例](../../test/isolated/mcp/reconnection-proof.test.ts)、[真实 HTTP Host](../../../../apps/cli/test/isolated/tui-mcp-reconnection-host.test.ts)与[物理丢回执](../../../../apps/cli/test/isolated/tui-mcp-reconnection-recovery.test.ts)分别验证其断言。当前13项受影响原任务并发4全部通过，73例2120断言，3979个regular输入及Git前后保持；真实新Job终态提交屏障先复现父R过早unknown，修后屏障内pending、提交后failed且零新initialize。受控两秒等待超时保原unknown，迟到真实failed不改原R；原ready阶段/最终结果提交故障继续核live与发布隔离。此前545文件/441主任务完整默认属于当时冻结输入，最新第十九轮完整默认仍失败；有限组、源码外整例与whole各有独立范围，准确SHA见总体进度。未提交 Action 的串行门禁故障、直接await原waiter的匹配入口对照、正常关闭和历史红保在总体进度，底层停滞原因未知。上述本机资格不证明持续 Soak、远端停止或三平台。

### 有界 MCP 结果交付

远端工具、Task、资源读取以及提示词结果不再将完整大正文自动展开到每一轮 Model 历史。普通结果在较小的内联范围内保留数据与失败状态；超限时保存原操作的完整可读正文 Artifact，并返回 `read_mcp_result` 所需的原执行和 Artifact 标识。该工具仅在原 Store/Session、已派发执行及真实 MCP 所属定义证明成立时读取原结果，不重新发起远端 RPC。正文分页最多 3072 UTF-16 code units，不改变原操作的授权和结果。远端失败或结果未确认依然不代表副作用回滚。

协议实际 image/embedded image blocks 解码为原 MIME 和字节的 scoped Artifact；当前成功 Tool 可原生携带最多 4 个、总计 16 MiB 且各不超过 8 MiB 的图片。同一新 Model 请求的 MCP 历史原图合计也限 16 MiB（base64 wire 约 22.4 MB），优先最近结果，旧图不读取正文；其余有效图片 Artifact 仍有原执行和 ID，符合单图限制时可按需重新视觉输入。只读历史统计按封存请求核原图哈希，不重新打开被省略的原图。异步 Task 先保存 Artifact，读工具以当前执行的已验证原图交付。任意 structuredContent 不提升为图片；其他超长数据仅通过分页读取。旧结果保留原持久化记录，新 Model 历史不自动复发超限正文；旧的原执行可按需要读取，历史 Inspector 仍按原封存请求观察。无 Artifact 能力、非法图片或发布失败明确说明不可用，不能假装完整输出。
