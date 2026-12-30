# 模型边界

官方 OpenAI Responses 绑定可用 `supportsDisabledTools` 声明支持禁用工具。Core 在普通自动摘要中可沿用上次请求中仍然相同的工具定义，传入 `toolChoice: 'none'`。SDK 保留声明并发送 `tool_choice: "none"`，不会绑定执行回调。未核实的连接或同时启用原生搜索时拒绝该选项。[传输测试](test/disabled-summary-tools.test.ts)核对真实 SDK 序列化与拒绝路径。

## 单次结构化输出

[SDK 绑定](src/sdk.ts)提供可选的结构化输出能力。官方 OpenAI Responses 使用严格工具并限制并行调用。匹配的官方 OpenAI Chat Completions 模型可用严格 JSON Schema。其他 Responses 和 DeepSeek 连接使用普通工具，未知 Chat Completions 连接沿用文本。调用方显式选择约束，普通会话不默认开启。模型参数仍须经调用方验证，SDK 不执行提案。调用方可为官方 OpenAI Responses 提供独立的 promptCacheKey 路由提示。见[模拟传输测试](../../apps/service/test/isolated/inline-output.test.ts)。

## 动态工具发现

[协议转换](src/tool-discovery.ts)只使用当前请求已经声明的工具定义。搜索历史用于配对和定位名称，不能提供可执行定义或扩大权限。Chat Completions 和未确认支持原生工具搜索的 Responses 使用普通函数与精简搜索回执，模型直接调用追加的定义。

[Responses 适配](src/sdk.ts)对同时支持技能指南与函数的混合目录使用普通 `search_tools` 函数，以便多次查询和翻页时保留同一名称、游标与技能结果。对不含技能分支的目录，适配器对符合绑定条件的官方 OpenAI 和 Codex 通道、支持的 GPT-5.4 及后续型号启用客户端工具搜索。模型的 `tool_search_call` 由本机执行，下一步沿原 call_id 提交 `tool_search_output`，不在顶层重复声明已装入的函数。逐次按调用 ID 配对搜索历史。连接引用、分页、部分结果、错误或已失效的定义通过普通函数历史保留。后续可转换的命中仍使用原生结果。仅在同一模型及连接绑定的原生记录提供有效的 `tsc_` 项目标识时，才回放对应的原生搜索对。普通函数历史及缺少该标识的记录保留普通格式，不能用 `call_id` 构造搜索项标识。新请求仍可声明原生搜索入口。独立的网页搜索不走该路径。

## 图片消息

本地 `view_images` 复用原中立 tool 图像合同和两种 SDK 编码；AI 不读取它的路径，也没有新增协议或转换版本。[默认 Service 联验](../../apps/service/test/isolated/image-reading.test.ts)将真实 Runtime/Artifact 产生的两个视觉结果交给 SDK，核原调用配对与完整PNG字节。实际模型识别、严格解码和本地保存归[Files owner](../agent/src/tools/files/README.md#图片读取)。

中立 `ModelMessage.images` 为 user 输入或原 tool 结果提供明确 MIME 的 base64 图像，不接受 URL，支持 PNG、JPEG、WebP、GIF。AI 不读取本地路径或远程图片；[SDK adapter](src/sdk.ts)将 user 图像映射为 SDK file parts。tool 页图保留原工具调用／结果配对：Responses 在原 tool output 内编码文件数据；Chat Completions 的 tool reply 只能承载文字，因此在整组工具回复之后追加明确注明调用 ID、非人类请求／批准的视觉载体。中立持久历史仍是 tool 来源，不新增人类 Command 或 Run。本轮不接 Anthropic Messages，真实视觉支持由 Provider 决定。转换版本随此变化更新，旧历史与原适配器元数据保持原值。

[受控请求测试](test/input-images.test.ts)实际捕获两种协议的图片字节和文字，并核 URL 拒绝；不根据模型名称猜图片能力，真实支持仍由所选 Provider 决定。Artifact 引用、来源校验和历史图片读回归 [Agent owner](../agent/README.md#用户图片输入)。

2026-10-24，Windows x64／Bun1.4.3、主仓库 `60a2d984c` 加当前改动，`bun test packages/ai/test/input-images.test.ts` 整文件10项100断言通过。Chat Completions／Responses 的受控 HTTP 400 视觉拒绝响应，核实际 SDK 请求保留准确工具调用、结果和页图配对，只发送一次请求，返回 `model_transport_failed` 且不泄漏供应商错误正文；没有成功事件、纯文本降级或协议重试。此负例验证本地错误合同，不冒充真实外部供应商拒绝资格。

[浏览器工具图像回归](test/browser-tool-images.test.ts)通过真实 Agent Runtime 取得两个并行工具各自的 PNG Artifact，再捕获 Responses 与 Chat Completions 的完整请求，核准确调用配对、字节及非人类批准标记；视觉拒绝只发一次请求、不降级。浏览器复用既有 `ToolResult.modelImages` 合同，本次未升级协议或转换版本；真实外部模型是否看到及理解页面另按 [Desktop owner](../../apps/desktop/docs/browser.md#统一浏览器入口候选2026-10-28)验收。

构建使用 Bun splitting 内联[明确声明的 SDK 普通 JS 依赖](bundled-dependencies.ts)，中立入口与 SDK 入口仍独立导出。Terminal 打包扫描全部生成模块，拒绝声明已内联的残余 bare import，并保存安装声明图的原 package manifest 摘要与许可全文；不改变实际 Provider 尝试、取消或用量合同。跨包打包取舍归[Windows 闭包成本决定](../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)。

`@kite-ai/ai` 负责可移植的模型请求、流事件、用量和取消类型，不负责 Session、Run、执行权限、持久化或 HTTP。导入这个包不打开资源。完整模型响应是否可以派发工具由 Agent Loop 决定；不完整响应不能作为执行授权。

`ModelAttemptError` 的 `empty_response` 诊断表示请求已结束而普通对话缺少正文。该分类由 Agent 的执行层在实际运行条件下设定。SDK 适配器继续交付原 Provider 终态。

`createFixedModel` 保存请求副本并消费显式响应序列，不发起网络调用、不重试，也不隐式生成 finish 事件。这个本地适配器用于确定性测试。

可选入口 `@kite-ai/ai/sdk` 通过 `createSdkModelAdapter` 绑定显式 SDK LanguageModels。每次流请求只有一次 Provider 尝试，使用 `maxRetries: 0` 和 `stepCountIs(1)`。工具声明不带执行回调；完整调用在 finish 后交给 Agent Loop 授权。消息正文、assistant 工具调用与配对工具结果映射到 SDK 消息。来源 ID、请求 ID 和定义版本仍作为宿主出处保留在原中立请求中；凭据与 Provider 绑定配置不会成为 ModelRequest 字段或流事件。

Adapter 的流选项可携带宿主核实的 Store 与会话身份。只有固定 ChatGPT endpoint 上显式绑定的本机登录使用这些字段，在派发时结合登录来源摘要派生 `session-id` 请求头。派生值仅用于 HTTP 缓存路由，模型请求正文、适配器配置快照和私有历史绑定各沿原合同。

`createCompatibleModelBinding` 是接受显式 endpoint、模型和私有凭据的宿主工厂，直到流请求开始才建立连接。兼容用量转换保留缺失测量：未知输入/输出 token 数为 `null`，缺失的可选计数不输出。遇到过滤或未知终态原因、不完整调用、传输错误或缺少 Provider finish 的流时，适配器明确失败；不伪造 stop、不重试，也不执行工具。它抑制 SDK 错误日志，交付公开失败分类。兼容服务提供可展示的错误时，额外保留有限的状态、错误码和短消息。真实 AbortSignal 传递到 HTTP 传输。

适配器用 Chat Completions 的 `tool_calls[].index` 和 Responses 的 `output_index` 确定模型调用顺序。SDK 即使先收到后项的工具名称或完成事件，也在完整批次验证后按原索引交给 Agent Loop。索引冲突或缺少配对时，整批以不完整模型响应结束。重送 Responses 历史时，适配器按原 `toolCalls` 映射已保存的工具片段并保留 Provider 标识。Agent 同顺序交回配对回执。[Chat Completions 请求回归](test/sdk.test.ts)覆盖延迟名称与索引冲突，[Responses 请求回归](../../apps/service/test/isolated/responses-loop.test.ts)核乱序到达、工具实际结算和请求里的调用／回执顺序。

[用量转换](src/usage.ts)从 SDK raw chunk 读取 Chat Completions 的 `usage` 或 Responses 的 `response.usage`。优先使用当前协议的输入、输出及明细，兼容另一套字段和网关别名。只接收非负安全整数，明确的 0 优先于别名。读取缓存依次取明细 `cached_tokens`、`prompt_cache_hit_tokens`、`cache_read_input_tokens`、顶层 `cached_tokens`。写入缓存取明细 `cache_write_tokens`、`cache_creation_input_tokens` 或顶层 `cache_write_tokens`，记为 `cacheWriteInputTokens`。已知输入不足时优先保留合法的读取量，舍弃超出剩余输入的写入量。推理量取明细或顶层 `reasoning_tokens`，不得超过已知输出。默认缓存与推理均已包含在总量中。Chat 的可见输出与推理只有在原始总量准确证明二者分列时才合并。仅有 input_tokens 别名和独立缓存桶时，必须能由总量验证包含关系，否则保留未知。`totalTokens` 只取服务端 `total_tokens`，完整原 `usage` 存于 `raw`，保留冲突值、cache miss 和多模态等额外字段。外部 SDK Model 沿用 SDK 明确提供的用量字段。

中立 `usage` 事件是单次请求的最新统计快照，与 `finish` 独立。流中后报的有效字段（包括 0）优先，缺项沿用同一次请求中未被新总量否定的测量。后续总量小于先前单侧计数，或新快照在该字段明确给出无法核实的值时，该侧恢复未知。输入或输出改变时不沿用对应的旧明细和旧总量。兼容网关分帧发送输入、输出、缓存明细与总量时，在同一请求内保留相关计数字段，按协议重新核对缓存是否已包含。显式无效的缓存和推理明细撤销此前同类值。快照不相加，`raw` 只保留最近一次非空原始对象。没有协议用量时保持未知，不能用 SDK 缺省零补齐。Agent 可在失败／取消时保留已经收到的快照；重复快照不累计为多次请求，工具仍须完整合法 `finish` 才能进入原授权流程。未收到的最终统计无法补造，也不承诺账单完整性。[SDK 本机 HTTP](test/sdk.test.ts)、[数值反例](test/usage.test.ts)及[真实 SQLite／冷读取](../agent/test/isolated/execution/model-usage.test.ts)分别核末尾空 choices、原始明细／总数、旧别名、未知与 0、取消／失败后的已收用量及零额外派发。持久取舍见[用量记录决定](../../.agents/notes/implemented/bug-fix/2026-10-16-provider-token-accounting.md)。

这个公开工厂名称中的 `Compatible` 表示 OpenAI-compatible 外部协议。下述命名分类是已删除旧守卫的历史说明；当前边界由新 workspace 守卫维护。[架构命名检查](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/scripts/pre-release-architecture-policy.ts)只按该源码路径与完整符号分类；其他路径的同名实体、历史兼容名和版本化实体仍遵循原门禁。

测试使用带测试凭据的本地模拟 HTTP endpoint，证明传输映射与每次流尝试只发一个网络请求；不建立生产 Provider 兼容性、可用性或付费模型行为资格。

SDK 的 `kite.sdk.messages` 转换版本在 Chat Completions 为5、Responses 为7：内部 `files.read` 等 Tool ID 在发送前转为最多64字符的 ASCII 函数名，只含字母、数字、下划线与连字符。合法原名保持；其他名称替换非法字符并在截短后分配不碰撞的后缀，先保留当前声明及完整历史中的合法名称。声明、assistant 历史调用与配对结果使用同一请求内映射，完成的 Provider 调用还原原 ID 后才交给 Core；不改写原请求、ModelInput 或持久历史。转换由 [sdk.ts](src/sdk.ts)负责，不依赖模型名称推测能力。范围及不重命名 Core ID 的取舍见[工具名决定](../../.agents/notes/implemented/bug-fix/2026-10-16-compatible-tool-names.md)。

可信 Responses binding 的函数工具显式发送 `strict:false`，原 schema 的 `required` 和非 nullable 可选字段保持。按 [OpenAI function calling 合同](https://developers.openai.com/api/docs/guides/function-calling#strict-mode)，省略该值会尝试把 schema 归一化为严格模式；这可能使条件性可选参数被要求补齐。SDK 保留已有工具的可选、互斥和分支语义，Agent 仍按原公开 schema 验证参数并执行原权限检查。Chat Completions 的 wire 和私有 continuation envelope 版本保持。原 [Responses 回归](test/responses.test.ts)经实际 SDK 和合成 fetch 核 手动连接与只读本机连接的 `strict:false`、原 schema 及省略 PDF 字段的两轮调用；真实 Native 文件读取证据归 [Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-provider-与下一次模型选择)。

上述为任意中立调用者的协议编码规则；当前 Agent 内置工具在交给任意 Adapter 前，已由 [Agent 工具表面](../agent/src/model-tools.README.md)转换为 `read_file` 等公开名称和参数。Agent 的公开 ModelInput/历史重建归该 owner；AI 不重复维护内置工具的语义命名表。

[SDK 严格端点测试](test/sdk.test.ts)拒绝非法声明及历史函数名，核带点、中文、超长、名称碰撞、原 ID 回传与输入不变；[普通 paired 宿主测试](../../apps/service/test/isolated/configuration.test.ts)使用真实八个默认工具，严格校验请求名称、执行真实文件读取，再带原工具历史完成第二次请求。修复前两项均实际复现失败；原先宽松模拟端点允许带点名称，不能证明真实 Provider 请求合同成立。

2026-10-16 在 Windows x64／Bun 1.4.2 的本次修复工作树，经用户明确授权向 DeepSeek 官方 deepseek-v4-flash 发送两次对照，均仅“你好”及原失败请求中的八个工具定义，不含原系统／项目上下文或 reasoning_effort。两份实际请求只有函数名不同：六个旧名称不合语法时返回400／invalid_request_error，转换后返回200且完整流结束；不执行工具，不改用户配置。该有限实测确认工具名缺陷和修复效果，不证明真实文件工具执行、其他模型或全部 Provider 兼容性；详细计数和证据限制见上述决定。

[本地请求准备](src/model-request-preparation.ts)在交付传输前按构建、序列化、解析区分固定错误码。SDK 保留带明确标记的错误和直接包装它的无状态码调用异常。内置 Responses 和 Chat Completions 为每次调用独立记录进入传输的边界。进入传输前失败才额外核对输入是否可序列化，避免正常调用重复编码。原文回退后明确收到 HTTP 415 时使用 `ModelRequestFormatError`，与尚未发送的本地错误分开。观察请求体时先解码副本，原请求不变。诊断不携带载荷、凭据或底层异常。普通异常名称、异常文本和未知传输错误不能作为未发送证明。

[ModelAttemptError](src/model-attempt.ts)对模型请求及传输失败默认提供重连资格，不再依赖已知系统错误码或 SDK 的 `isRetryable` 白名单；明确 HTTP 401／402／403 分别以认证失败、计费失败或权限拒绝立即结算；真实 HTTP 413 单独成为非普通重连类型 `ModelRequestLimitError`（固定 kind/status，无原错误正文、URL、headers 或 cause），交给宿主决定有界请求重规划，不重复发送同一超限请求。不从错误文字推断 413，429、5xx 与普通断连仍走原重连合同。不从远端正文、错误文字或缺失状态猜权限拒绝。请求前的本地历史校验、取消和响应完整性校验保持各自边界。可选`detail`仍只接受固定枚举，从真实HTTP状态或有界cause链的已知系统code提取超时、拒绝连接、域名解析、传输中断、频率受限及服务不可用；新增覆盖网络断开／不可达及Bun连接别名，可信绑定的远端错误信封和明确的纯文本 HTTP 响应可以提供单行 `providerMessage`，用于原会话诊断，最长 512 个 UTF-16 单位。适配器过滤已知凭据、链接、控制字符和可识别的请求回显，仅提取可展示字段。原 HTTP 错误信封、异常对象与连接元数据留在适配器边界。重连资格与超限判断继续使用结构化信号。SDK 每次仍是零内部重试；[Agent](../agent/README.md)在真实原 Execution 已失败、关闭及来源资格保持时决定下一尝试，记录新的执行与实际前驱。Runtime 对暂时性连接故障在每次失败结算后等待固定 5 秒重连。部分工具调用不派发，取消、未知结果及无法证明关闭的尝试不成为自动重试边界。Provider 的 `length` 原样交付 Core，由 Core 区分纯文本续接、截断工具批次和不可发布的截断摘要；AI 包不自行续轮。用户确认的默认策略与取舍见[重连决定](../../.agents/notes/implemented/bug-fix/2026-11-05-default-model-reconnection.md)。

HTTP 400 或兼容供应商的流内拒绝在尚无模型输出、未使用供应商原生搜索且携带结构化 `context_length_exceeded` 时抛出 `ModelContextOverflowError`。已经开始输出的流继续按原失败边界结算。Core 将明确的 token 超限与普通重连分别记录，并对同一决策进行一次通过预检的缩短恢复。 [明确超限回归](../../apps/service/test/isolated/agent-context-window.test.ts)

验证：`bun test packages/ai/test/` 和 `bun run --cwd packages/ai typecheck`。

2026-11-05，Windows x64／Bun1.4.4，`0211e6590` 加默认重连修复：新增回归对照原源码28项中16项失败，覆盖未分类传输异常、网络断开及非权限HTTP错误；修复后AI全目录、Agent重连、Service Responses完整链路及Native轮次共152项／2291断言通过，AI／Agent／Desktop类型检查通过。两协议核未知Error与非Error拒绝、流读取失败、400／404／409／422默认重连及401／403只请求一次；Service核结构化错误和400连续5次失败后第5次重连恢复、物理断流耗尽和准确取消，未完成工具零派发。末次补核SDK整文件64项／382断言，过滤及未知结束原因同样标记为未完整响应并可重连；相邻Runtime与Native证据沿上述范围复用。本机隔离Provider不证明真实公网断网或安装制品资格。

`createSdkModelAdapter` 可选接受按模型划分的 `presets` 映射，字段包括 `temperature`、`topP`、`maxOutputTokens` 和有限的 `reasoningEffort`。绑定时校验、复制并冻结条目；支持的数值传递给那一次实际 SDK Provider 请求。不支持的字段和非法数值在任何尝试前拒绝。这个仅供宿主使用的绑定使中立 ModelRequest 不包含凭据或可变配置，同时保留 Tool 描述。默认 Service 装配为每个新 Run 选择新绑定，并在生效快照中记录同样的受支持非秘密选项。


`ModelAdapter.describeRequest` 是可选同步纯描述端口，只返回实际绑定的非秘密 Adapter、Provider family/model、请求 settings 和转换版本；不进行 I/O，也不引入 Agent 类型。SDK Adapter 使用冻结的实际 presets，记录单次请求的 `maxRetries:0`、`maxSteps:1` 和消息转换设置。只有 `createCompatibleModelBinding` 真实构建的模型提供已知 Provider family/model；任意外部 SDK 对象或不透明 Adapter 明确不可用，不猜对象属性或以当前配置补齐历史。不记录 endpoint、凭据、header、credentialRef 或宿主路径。[纯描述与真实 SDK 请求测试](test/request-snapshot.test.ts)用注入的本地传输核对设置一致、零描述请求和 caller 修改不影响绑定。

推理强度的 `reasoningEffortLevels` 为 `low/medium/high/xhigh/max/ultar` 六档；完整 `reasoningEfforts` 另保留 none/minimal，供已有配置、历史与显式 API 请求使用。Ultar/ultar 是用户明确指定的名称和值，不自动改写为 ultra 或 max。只有本厂构建的兼容模型绑定接受这项 preset；不透明 SDK Model 在任何 I/O 前返回 `model_reasoning_effort_unsupported`。Chat Completions 通过 `providerOptions.openaiCompatible.reasoningEffort` 传为实际 `reasoning_effort`；Responses 通过 `providerOptions.openai.reasoningEffort` 与 `forceReasoning` 传为 `reasoning.effort`，纯描述和原 Execution settings 保存相同冻结值；未配置时不发送该字段。这些值表示适配器的编码范围，不是远端模型发现或支持保证，远端拒绝按实际单次请求失败处理，不切换模型、不去参数重发。普通模型请求收到 HTTP 401、402 或 403 时返回对应固定原因，且不复制服务端错误正文。

[SDK 请求](test/sdk.test.ts)逐值核对真实本机 HTTP、绑定后 caller 改值不影响请求、未知值/不透明绑定拒绝；[配套 Service](../../apps/service/test/isolated/configuration.test.ts)核对活动旧 Run 与后续新 Run 的实际 low/high 请求和公开历史 ModelInput。2026-10-02 与 Core metadata/Native-Browser inspector 组合29项、239断言通过；不证明生产 Provider 或设置面板资格。


默认宿主显式传入 `provider` 时，绑定的公开 family 按对应工厂与显式配置确定，兼容默认是 `openai-compatible`，与实际 endpoint/model 同时冻结；不会从模型名称猜 family。四类默认仍走明确单次 SDK compatible Chat Completions transport；OpenAI 与 compatible 可显式选择 Responses，凭据和 endpoint 不进入公开 metadata。Service 的[真实 HTTP 四路请求](../../apps/service/test/isolated/run-model-selection.test.ts)与 [Native 原 ModelInput/wire 验收](../../apps/desktop/test/isolated/native-provider-bundle.test.ts)核对绑定、临时 effort 和 child preset；不据此宣称生产 Provider 全部语义兼容。


## DeepSeek Chat 工具续接

官方 DeepSeek Chat 连接的 `deepseek-flash`、`deepseek-v4-flash`、`deepseek-v4-pro` 将新收到的 `reasoning_content` 原样发到普通思考流。已完成回复的非空思考还作为明文续接数据保留。下一请求带工具时，SDK 核对上下文中的原助手回复和原工具调用批次，再回传完整字段。此前仅回答问题的助手消息同样适用。无工具请求省略该字段。[DeepSeek 思考模式协议](https://api-docs.deepseek.com/guides/thinking_mode/#tool-calls)

续接限于精确官方端点、连接、密钥和模型。适配器用 HKDF 派生 HMAC 密钥，核对原思考正文、助手执行、可见正文和有序工具调用。密钥轮换、账户切换、上下文改写或工具配对不完整时，仅使用普通对话历史。普通输出保存的思考可由获准的会话读取，续接凭据仍由私有通道保存。超过 4 MiB 的续接正文使该次响应失败，已收到的思考前缀沿普通失败记录保存。旧密文仅在原绑定续接时解密，旧消息不回填思考。[真实 SDK 线协议测试](test/deepseek-continuation.test.ts)和[冷启动与检查器测试](../../apps/service/test/isolated/deepseek-continuation.test.ts)使用合成传输。

## Responses 协议

`createCompatibleModelBinding({ protocol: 'responses', ... })` 显式使用官方 `@ai-sdk/openai` 的 `.responses(modelId)`；省略协议继续走既有 Chat Completions。SDK 固定 `4.0.19`，匹配现有 `ai@7.0.19` 的 Provider v4 契约，避免无关 SDK 升级。它复用原 Adapter 和 Agent Loop，不手写 SSE、不引入第二执行循环，也不回退其他协议。OpenAI、compatible、DeepSeek 和 Ollama 的显式 Responses 绑定均使用相同协议适配器。本机登录通道凭据绑定固定为 Responses。切换协议不会自动开启官方专属能力，远端是否接受由实际端点决定。

每次请求保持 `maxRetries:0`、一个 SDK step 和真实 AbortSignal；Responses 设 `store:false` 并请求 `reasoning.encrypted_content`。显式 effort 同时启用 SDK `forceReasoning`，使第三方模型别名不被 SDK 名称推断静默忽略。公开 settings 保存实际协议，Responses 消息转换版本为 6。缺失 API key 不读取环境中的 OpenAI key。Provider 错误保留有限公开错误码；可能包含历史内容的 Responses SDK warning details 只保留通用诊断。

[模型流控制](src/index.ts)的可选 `steering` 仅供宿主传输使用，不序列化到消息或 continuation。官方 OpenAI Responses 的普通请求可通过 `steeringFetch` 使用同一步骤内的 WebSocket。服务端搜索、独立结构化请求与禁用工具请求保持原传输。宿主将已核对的响应事件交回 SDK，只有完整 finish 能提供后续可用的推理项。

Chat Completions 不发送 `response.steer`。官方 OpenAI Chat 不接受函数参数对象根上的 `oneOf` 等组合约束。[SDK](src/sdk.ts)保留属性和必填字段，将这些约束连同原条件放入始终匹配的 `if` 对应的 `then`。本地参数验证仍使用原定义，其他端点保留原表示。

完整 finish 的 SDK assistant content（包括 encrypted reasoning、summary 和 function call 的原 call ID）成为 `ModelEvent.finish.continuation`；[Agent 私有输出](../agent/src/model-output/README.md)以现有分段 Artifact 链保存并在多轮及冷恢复后回传。该 JSON 带协议、版本、路由 ID 和 endpoint/provider/model/凭据/header 绑定 SHA-256，不包含原始连接数据。本机凭据的可信私有工厂另接纳认证来源与完整账户／主体身份的稳定摘要，代替会轮换的 bearer；同账户新 token 与冷重建保留原 encrypted reasoning，endpoint、模型、账户 header 或来源变化仍隔离。此选项仅供已核验的本机凭据绑定，普通 Provider 保持原凭据绑定。绑定变化不回放旧 opaque state，仍映射普通 assistant/tool 历史。私有 envelope 保持 version 1；回放其中 tool-call 时按准确 call ID 从原 Core toolCalls 取内部名称，再用当前请求映射编码，避免工具集合变化后旧 wire 名碰撞。encrypted reasoning、summary 和 Provider metadata 保持原值，不重写既有 Artifact；缺少匹配原调用在网络前拒绝。取消、错误、截断工具批次和未完成工具输入不发布可执行调用或私有 continuation；非空纯文本 `length` 由 Core 沿原 Run 续接，并保留该次封存的 reasoning。SDK 不执行工具。自定义 Runtime 必须提供 Artifact port 才能保存 continuation。公开 Inspector 和消息正文不展示此状态。

[Responses HTTP 测试](test/responses.test.ts)覆盖流式文本/推理、usage、工具结果配对、三轮历史、无可见 summary 的 encrypted reasoning、绑定隔离、取消、错误与未完成调用，以及旧 v1 continuation/新碰撞集合、原 Artifact 不变和八档 effort（含 ultar）的别名 wire；[Service 完整 wire](../../apps/service/test/isolated/responses-loop.test.ts)以真实 SQLite/Client/HTTP 核三轮工具、并行分片、冷 continuation 与新增合法工具名碰撞、反复物理断流跨过五次退避后在固定间隔恢复、断流期间明确取消、纯文本 length 续接与零重复工具效果；[默认配置](../../apps/service/test/isolated/configuration.test.ts)验证 JSONC 路由；[定时任务集成](../../apps/desktop/test/scheduled-task-runner.test.ts)验证固定模型与 Responses mock 都复用普通 Service 运行链。所有 Provider 请求均为本地模拟服务，未验证真实付费调用。

普通 Responses 的 `response.output_item.added` 只登记消息 ID 和位置，即使状态为 `completed`，也不将其初始内容认作终稿。适配器从 `response.output_item.done` 和 `response.completed` 读取结束正文，在成功结束前按输出顺序核对 SDK 已发的正文和结束事件中的完整 assistant 正文。可信前缀只追加缺失尾部，冲突在交付工具调用和 finish 前归类为 `stream_incomplete`。缺少完整正文证据的兼容流沿用 SDK 输出。补齐时，下一请求使用已保存的完整正文与原配对工具历史，因为 SDK 私有 continuation 可能仍缺正文。原生搜索仍由专用校验器核对引用与搜索执行证据。[适配器回归](test/responses.test.ts)模拟开头空占位、缺失片段、正文只见于结束事件和正文冲突。[Service 回归](../../apps/service/test/isolated/responses-loop.test.ts)在结束事件前核对流式前缀，并核对同一消息补齐、冷读和下一次请求的正文。

[模型尝试诊断](src/model-attempt.ts)区分未收到终态、输出身份冲突、正文冲突和工具参数未结束。它们仍由 Runtime 按原失败原因和副作用记录决定是否重试。诊断不复制请求正文。

官方语义参考：[OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create)、[stateless reasoning](https://developers.openai.com/api/docs/guides/reasoning)、[AI SDK OpenAI provider](https://ai-sdk.dev/providers/ai-sdk-providers/openai)。

文件认证和固定端点绑定由 [Service 本机凭据](../../apps/service/README.md#本机凭据与模型绑定)负责，AI 复用 SDK Responses 的单次流与工具编码。2026-10-24 在 macOS arm64／Bun 1.4.2、`2ab0a991e` 加当时工作树上，以本机 `gpt-6.1-sol` 发出一次无工具、无仓库上下文的最小文字探测，收到 HTTP 200、完整文本与 `stop`。完整工具链采用受控传输，由 [Service 集成测试](../../apps/service/test/isolated/codex-connection.test.ts)核验。

## 原生 Web Search

Service/Agent 冻结实际路由并在授权后才向中立请求附上 `nativeWebSearch`。OpenAI 主模型请求的原生搜索校验精确官方 API 端点、显式 API key、Responses、模型及所需推理设置。适配器接受 `gpt-6.2-astra`、默认／low／medium／high 的 `gpt-5`，以及未指定推理强度的 `gpt-6-luna`。Luna 的其他强度或相似模型名保留未知状态；原生搜索须在当前连接完成观察到搜索的资格测试。逐查询审批使用普通工具路线。

独立搜索使用已验证的本机登录和固定的 Responses 端点。请求携带唯一的 `web_search` 工具和自动工具选择，按同一次流实际观察到的搜索终态判定成功。请求遵循该端点的参数约束，沿用 60 秒时限和 2 MiB 流式响应上限。[Service 回归](../../apps/service/test/isolated/codex-connection.test.ts)

受信宿主也可为当前已配置的 Responses 连接创建专用的逐查询搜索绑定。该绑定只接受单次独立查询请求，使用当前端点和模型，拒绝重定向。兼容服务使用自动工具选择，按同样的搜索事件确认成功。普通主模型请求仍沿原生搜索的资格和权限条件。[OpenAI Responses 的 `web_search`](https://developers.openai.com/api/docs/guides/tools-web-search?api-mode=responses) · [OpenAI 与兼容端点回归](../../apps/service/test/isolated/web-search-native-binding.test.ts)

真实 SDK 以 `store:false` 宣告服务端工具，本地同名函数独立改名、复原；只有本地调用交回 Agent。搜索开始、结束、已检索 URL 和正文引用分别观察，失败／不完整不是成功。正文位置必须对应实际输出块；两个可能的字符单位产生不同可行锚点时只保留链接。原生 v2 私有历史按输出索引保存，并把工具 dialect、回传序列化器和原有连接身份一起散列；存储、账户、模型、搜索模式或文本投影不匹配时使用普通对话。它不是 ModelOutput 或 Trajectory 的新格式。

可选原生搜索的 Responses 流只有在同一次响应明确以 `incomplete_details.reason=max_output_tokens` 结束，并能逐项核对完整输出时，才将纯文本片段以 `length` 交给 Agent 续写。当前支持一个非空助手文本块，前面可有仅含元数据或加密内容、摘要为空的推理项。原始流和 SDK 的可见文本必须一致；缺少终态、出现工具或引用、身份或内容矛盾、超出核验范围均保留原来的中断处理。续写保存普通助手文本，并将本轮已核验的加密推理留在原提供商的私有历史中；相同账户、模型与原生搜索绑定再次获准时才回传。之前已完成的搜索继续按原绑定恢复。[SDK 流测试](test/web-search.test.ts)

`ai@7.0.19` 与 `@ai-sdk/openai@4.0.96` 的 Provider V4 类型不能直接互换。保留锁定的 4.0.19，借用 Bun 既有补丁机制，仅回移上游 [无状态搜索历史](https://github.com/vercel/ai/commit/6aedb07c54c2af2ce6b7b50825f3d1be0e98c12c) 与 4.0.91 的 failed/incomplete 处理到已发布的 ESM 入口，见[补丁](patches/openai-4.0.19-web-search.patch)。SDK、主模型、宿主不得因未见首事件重提可能收费的搜索。独立 OpenAI 后端只提交当前查询、短指令及一个强制搜索工具；最多 2000 输出 token、4 次服务端工具、60 秒、2 MiB 流式读取，未知费用不估算。[HTTP/SSE 测试](test/web-search.test.ts)覆盖真实编码、重开请求体及首包前／搜索后断连的实际 POST 次数。没有用真实账户作资格验证。
