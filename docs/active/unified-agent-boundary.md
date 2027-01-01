# 通用 Agent 新执行边界

桌面数据库切换仅由受信程序调用独立的[离线维护入口](../../packages/agent/src/maintenance/desktop-upgrade.ts)。普通 Store、共享服务和客户端不能越过未决切换日志打开混合结构。版本链与 SQL 固定在程序中，GitHub 更新元数据、用户目录和渲染端均不能提供迁移脚本。

默认 Service 提供有效压缩水位，Core 在正常模型请求前[批量精简可核实的重复工具正文](../../packages/agent/src/storage/sqlite/context/compression.README.md)。搜索和列目录沿用 Shell，只有经过原作业绑定核实且从头一次读完的相同输出才能跨作业引用。Core 按净节省的输入 token 和剩余空间判断是否采用，费用和命中量不参与。沿原业务请求保存前后估算，桌面从轻量会话状态显示优化结果。后续摘要只复用能从已发送请求和原始回执核实且目标仍在本次覆盖范围的引用。原始消息、工具回执、摘要发布与超限恢复边界保持独立，不增加模型调用、工具权限或协议版本。官方 OpenAI Responses 可在普通自动摘要的传输层复用已核实且未变化的工具声明，显式禁止调用，声明计入预检。

默认自动摘要的任务进度属于模型陈述，与已核实的计划步骤分开。Core 按原执行身份保留有界的文件变更、Shell 观察状态及近期读取范围，分别记录消息序位，不推断文件修改对命令结果的影响。覆盖边界之后的原始消息和回执优先。普通回执不附加读取统计，新压缩点不按文件名恢复旧正文。旧格式仅在原会话的历史验证和恢复时重建。执行事实不授予权限，不替代 Planning 审批与进度核验，也不改变工具目录。

桌面端[引用草稿](../../apps/desktop/docs/input-and-startup.md#引用草稿与提交)由 Native 管理。共享 UI 负责标签与普通附件共排，插件包识别能力列表的结束位置。Agent 沿原用户消息及文件通道接收正文、原文和评论。桌面发送前按完整消息估算 100,000 token 上限。Client、Service 和 Store 通过[共享输入额度](../../packages/trajectory/src/input-budget.ts)区分用户文字与传输内容。引用块不建立文件访问权限，不能替代来源验证、工具授权或工作输入准备。系统提示词、工具和公开协议版本未改变。

桌面主会话的[交互设计稿](../../apps/service/README.md#会话交互设计稿)由服务绑定单个 `visualize` 工具。Agent 的[常驻查询](../../packages/agent/README.md#会话内设计稿的能力边界)只暴露查询身份与定义，不把工具追加到旧 Run。版本索引、产物和执行证据随会话保存，检索使用可见历史，独立于模型压缩摘要。[分支设计稿](../../apps/service/src/visualize/fork.ts)按当前主体核验已复制的工具消息和已完成回复，沿原执行的实际授权读取不可变材料。分支不继承原执行权限，续稿始终写在当前会话。[数据契约](../../packages/client/src/visualize.ts)不包含模型生成的代码，桌面以[受限 iframe](../../apps/desktop/docs/conversation.md#交互设计稿)呈现。[设计稿图片复制](../../apps/desktop/docs/input-and-startup.md#原消息复制与标题栏缩放)仅经当前主帧的本机剪贴板端口交付有界位图，不引入屏幕读取或新的模型能力。计划讨论只产生会话内记录，项目写入仍需原有授权。

[图片生成](../../apps/service/README.md#图片生成)通过当前 OpenAI 或本机登录通道连接发起独立的受权网络工具调用。提供商、凭据、请求路径由宿主绑定，主模型只提交文字描述。获准后 OpenAI 按同一连接的目录选择最新生图型号，目录查询不携带提示词，本机登录通道沿用登录通道的专用标识。拒绝零派发，每次最多一次生图 POST，未知结果不重放。[原图交付](../../packages/agent/src/business/output-collection.README.md#生成的图片)在工具成功事务中登记原 Execution 的不可变 PNG，沿既有 HTTP 文件和 Artifact 范围提供给[桌面](../../apps/desktop/docs/conversation.md#生成图片)及[终端](../../apps/cli/README.md#生成图片的导出)。生成图片归入文件库，在会话正文直接展示。首屏和后续普通文件列表均在分页前排除该类交付，图片导出使用单独的查询条件，沿用相同准入与原图引用。图片不自动成为后续视觉输入。原工具和协议版本保持。

[配套桌面正文预览](../../apps/desktop/docs/conversation.md#实时正文与持久记录)只在同一模型执行的已观察助手行中展示公开正文。临时文本不写入历史缓存、不推进变更游标，不能作为复制、上下文、派发或恢复证明。Service 和 Main 在原配对连接内按准确来源读取，窗口选择或读取资格变化会淘汰迟到结果。依据见[按帧展示决定](../../.agents/notes/implemented/architecture/2026-12-20-desktop-reply-preview.md)。

配套 Desktop 的执行、检查点和取消以 Run 为边界。Windows Electron 使用[异步循环调度](../../packages/agent/src/run-loop-scheduler.ts)，保留每个 Run 的独立上下文，只有已授权的物理存档工作才借用文件 Worker。线程同一时刻只服务一个 Run，所有在途操作结清后可复用。模型上下文仍归 Service，文件登记仍由原 Store 核实并提交。其他平台保留独立 Agent Loop Worker。主、子会话沿各自的只读 SQLite 队列读取，已核对的 Session 层级可直接路由后续游标。参与展示的 Agent 使用各自的 Web Worker 准备消息和 Markdown，主、子消息树由同一窗口 Renderer 提交布局和交互。子详情的已读正文、分组和锚点沿原会话身份展示。 [Service 调度](../../apps/service/README.md#配套桌面的会话执行与读取) · [Desktop 接入](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)

专属 Loop 线程失联或文件线程丢失未确认的操作时，取消受影响 Run 的在途主机效果，由原 Service 等结算并释放许可。只读 SQLite Worker 退出后，在确认终止和原租约释放后重建同 Store 的连接。SQLite 写入失联按原回执恢复。已绑定的子详情可以通过独立已提交事件宿主冷读窗口和按原游标续读。 [读取与回收](../../packages/agent/src/storage/README.md#桌面会话读队列) · [独立读宿主](../../apps/service/src/desktop-event-host.ts)

展示 Worker 各自管理所属会话的有界等待、取消和空闲回收。主子模型历史准备使用独立 WAL 读队列。Windows Electron 配套 Service 的主子会话、模型历史、估算和事件宿主的子详情共享一个只读 Worker。子详情使用独立 WAL 连接和[共用消息投影](../../packages/agent/src/runtime/conversation-observation.ts)，不创建执行 Runtime。Service 子连接空闲回收时保留事件宿主的读取能力。每条连接单独排队，批量读取通过原生异步查询交错执行。单路关闭等待连接释放及端口分离，宿主失联时各路按原 Store 身份独立恢复。Service 在核实估算输入后，用共享有界计算 Worker 执行纯分词和分类，给压缩计算优先取得下一位置。Windows 配套桌面的[事件宿主](../../apps/service/src/desktop-event-host.ts)独占一条原生异步 SQLite 只读连接。取消后已投递的事件扫描仍等待原生回调和事务清理，其他 Worker 读请求仍等待回执或线程退出。权限、Provider 和工具效果沿原宿主，写入由单一 SQLite writer 提交。 [Desktop 生命周期](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情) · [Service 生命周期](../../apps/service/README.md#配套桌面的会话执行与读取)

Native 的只读执行观察沿原 bounded View／snapshotCursor 独立发布，完整权限／交互／活动目标准入仍由原完整 Snapshot 提供。两者不能混合成新的操作证明；Run／Execution 或相关控制变化必须撤销旧准确目标。投影按连接 generation、Store、Session、Workspace、viewSelection 和 historyEpoch 隔离，更高 cursor 可表达同 Run 的明确恢复；终态不等待辅助读取，活动动画仍需准确热 owner 资格。实现候选及当前有限验证归 [Desktop owner](../../apps/desktop/docs/trajectory.md#执行观察与操作准入)，不新增公开协议版本或业务 writer。

执行在派发前取消时，[交互存储](../../packages/agent/src/storage/sqlite/interactions/README.md)在同一事务关闭对应的未答审批。桌面主进程中断后，父轮可能继续，已取消的 Shell Job 不能再接收批准。恢复后的新调用仍需取得自己的派发依据。

本机目录不可用时，桌面项目行的灰显来自本机目录观察。已有根会话沿原身份提交普通输入、手动压缩和权限模式修改。已保存附件通过原会话绑定及摘要核验读取。网页审批沿原工具请求、审批和当前权限派发。[轻量会话状态](../../packages/agent/src/storage/README.md#当前会话视图)为未派发的待批网页调用保留经核实的内置工具身份。桌面据此核对原卡，派发仍由服务复核权限。冷恢复从同一已验证的原执行前沿读取未消费审批，只为原待派发的内置网页读取和独立搜索重建绑定。同一批次未派发的其他调用按原身份记录目录不可用，已派发的未结调用仍走原恢复校验。实际项目文件、Shell 和依赖工作区的 MCP 效果仍需验证原目录与权限。[Service owner](../../apps/service/README.md#配置准备清理交接)

已持久受理的子派发激活时验证原决策来源、配置读集及当前权限，父轮接收引导产生的输入版本变化只约束受理前的旧决策。针对排队派发的续作在原子 Run 激活时接纳，普通 Agent 邮件沿准确收件范围并保留入队与实际接纳的区别。已知取消可按持久续轮回执进入同批汇总，未知效果继续保留恢复边界。Desktop 显示本次派发任务并在现有子会话内定位准确报告。产品入口及真实样本归[执行手册](../handbook/features/execution.md)与[桌面实测](../../tests/e2e/live/model/collaboration-codex-native-cases.md)。

模型选择沿输入或明确恢复命令提交。活动引导在原前台批次结束后和原输入同事务生效。恢复已封存调用仍核原配置，新的请求到达检查点后才应用恢复命令的选择。Store 保存切换前的私有配置及发布位置，使后台派发冷恢复能按准确原父工具核对。权限、已派发工作和未知效果仍由原身份与恢复证据决定。[执行 owner](../../packages/agent/README.md) · [Service 验证](../../apps/service/test/isolated/run-resume.test.ts)

默认 Service 不对各模型请求加本机并发许可。同一会话的执行顺序、模型配置封存和准确原授权不变，组装历史、Shell／浏览器、故障恢复继续走各自的边界。只有显式配置的嵌入宿主保留原模型许可池及独立标题队列。[模型并发及回归](../../apps/service/README.md#模型请求并发)记录本机合成验证，不外推 Provider 吞吐。

已准入模型执行的 Store 与会话通过独立流选项传递给 Adapter。固定 ChatGPT 登录连接结合本机登录来源派生缓存路由，子会话按自身执行身份隔离。派生值作用于 HTTP 请求头，模型正文和业务授权继续沿原输入与执行凭据。具体绑定归 [Service owner](../../apps/service/README.md#本机凭据与模型绑定)。

默认 Service 的单会话子任务上限由 Runtime 在新轮次启动时封存。实际派发按原父 Run 上限在所属主会话内预留名额。恢复重建配置时保留原值，较早的记录沿用原清单中的子任务上限。本机运行时恢复已受理的原 carrier 时重新计入容量，仍由原恢复与取消规则结算。子任务占用数是运行时状态，模型输入中的状态随原请求封存。[Task owner](../../packages/agent/src/extensions/task/README.md)

本地图片读取由[Files owner](../../packages/agent/src/tools/files/README.md#图片读取)的 `files.view_images@1` 承担：原权限／路径／附件选择先约束全字节读取，固定严格解码程序只收字节，不收用户路径或 Provider 状态；固定子程序和启动环境隔离目录 preload 与别名配置。Windows 原 Job owner 提供512MiB和单进程限制，取消后核原 wait／tree；退出无法确认时结算 unknown、保 owner／图片名额并拒绝后续读取，不无限等待缺失证明。监督进程隔离崩溃与资源，不把它称为文件／网络 OS 沙箱。Service 在启动时校验处理资产及 native 依赖；其他平台资格独立核实。

普通预览文件与交付使用各自的文件读取边界。预览成功不授予归档权限。

图片结果保存原 Execution 的不可变 Artifact，沿既有 `modelImages` 与两协议交接，当前运行、历史、Fork和冷读保原出处；单次批次只对该准确版本接纳最多10张／每张8MiB／整批16MiB，其他工具仍为4张；批次先约束完整有序路径及输入原件revision，串行读取并在全部解码成功后才交付视觉结果，已归档本地图及其授权复看按 32 MiB 原 PNG 单帧预算交付，不再以会话总量拒绝；分段不伪造原工具调用或重复其效果。当前权限、未知投递、供应商明确拒绝与可恢复证据见[完整正文 owner](../../packages/agent/src/model-body/README.md#工具视觉结果)。不修改其他图片入口。Native 的计数、缩略图和折叠从准确原成功回执派生，窗口预览缓存不承担历史保存或授权。上传原件与实际视觉结果均沿原 Blob／引用／显式无引用 GC，不新增会过期的历史图片缓存；原协议和既有工具版本保持。

**Kite 主对话请求的缓存约束**。在主对话请求组装中，前缀缓存命中是第一优先级。所有客户端、Service、Core 和模型适配器都必须保持同一会话、同一历史分支已发送的请求前缀。任何功能新增、配置变更、重构或性能优化都不得破坏以下规则。

- 以首次派发的主对话请求为准，固定全部系统消息和内置技能目录。公开工具定义及其序列化顺序取首次工作目录可用的主对话请求，首轮目录缺失时只临时展示可用工具。重开会话继续沿用首份。新增工具只在新会话出现。在设置中停用工具或技能时保留原声明，按当前权限拒绝新的调用或读取。工作区不可用时按下文会话前缀规则临时收窄工具表，保留原有顺序。缓存内容不能授予执行权限。
- 复核已有决策时，运行时通过 `revalidateOnly` 区分复核和新一步能力发现。复核使用已有应用连接，不能为普通工具派发重新启动应用发现。实际插件调用仍校验当前来源和授权。
- 动态 MCP 工具不进入系统消息和固定工具列表。允许发现时，首轮提供 `search_tools`，普通工具在获得声明后直接调用。`call_tool` 仅接受资源和提示词引用。常用工具直接公开。搜索在本步已选的内置、插件和 MCP 工具中进行，仅将匹配且仍可用的延迟定义追加到后续模型请求。本地工具搜索和已选服务列表通过宿主只读权限检查后直接执行，不请求人工或模型审核。连接、远端目录和实际调用仍须解析到当前真实定义并独立授权。来源、资源与提示词目录按类型路由，普通工具搜索不得提前枚举资源或提示词。可选的 `server_name` 只在当步仍可用的会话来源中先精确解析，再允许唯一的大小写无关匹配，单独提供时列出该服务的工具，与 `query` 一起提供时仅在该服务内筛选，重名或无匹配均不得回退到全局搜索。普通提及只附上匹配的服务名称和连接状态作为用户数据，不替代明确引用或授权。工具翻页绑定会话、检索条件和有序匹配身份，失效时不重新连接。目录引用必须由原始回执核验。每个新 Run 重新选择当前工作区获准使用的来源，每一步核对当前发布。恢复原步骤仍核对原来源与摘要，子任务不得扩大继承范围。默认 Service 新会话不向模型公开连接工具。首次搜索可以在原连接及 Job 审批通过后建立一个准确来源的连接，模型历史保留原搜索参数。后续远端操作独立授权。
- 历史只追加。已发送的用户消息、助手回复、工具调用与结果必须保留原内容、角色、顺序和调用配对。全局、工作区与目录指令是系统之后单独投影的作用域来源，按当前 Run 激活，变化时允许该区域之后的缓存重新计算。其他动态信息只能写入末尾尚未发送的用户级消息，发送后即成为历史。不得将当前时间、工作目录、运行状态或最新配置回填到已有前缀。
- 上下文压缩只允许将历史窗口替换为摘要和保留片段，系统消息和工具定义保持不变。以压缩后的窗口为新起点继续追加。标题、审批和压缩等独立请求使用自己的指令，不得改写主对话前缀。
- 涉及请求组装或传输的改动必须用连续请求验证实际发出的工具定义和历史前缀，覆盖受影响的续聊、重开、开关切换和压缩路径。出现违反上述规则的差异时不得通过验收。提供商报告的命中率仅作观测，不能替代前缀一致性验证。见[工具呈现](../../packages/agent/src/model-tools.README.md)和[会话回归](../../apps/service/test/isolated/skill-selection.test.ts)。

模型请求的私有分块布局由 Core 持有，原调用正文、回执的长度与 SHA、Store／Session／主体边界均通过完整重建复核。Service 与 Client 继续消费同一公共正文。Profile 离线回收保留原调用证据，可接续逐份转换；备份、恢复和 GC 共用物理分块引用闭包。 [正文 owner](../../packages/agent/src/model-body/README.md) · [离线回收 owner](../../packages/agent/src/maintenance/README.md#模型请求归档的分批回收)

Native 会话完成提醒的已读记录由[桌面私有 SQLite](../../apps/desktop/docs/session-controls.md#native-项目会话目录)保存，Store／Session／Run 与终态仅作本机呈现依据，不是业务 receipt 或执行 authority。renderer 的 `session.markRead` 仍须原主 frame／generation、准确选择与 Main 已观察终态，写入不修改 Runtime、会话消息时间、Run、审批或命令，不授予 Service 写权；原业务 Store／公开工具协议版本保持。

[应用与自定义 MCP](../../apps/service/src/mcp-connection-manager.ts)共享连接生命周期和认证选择，各自保留授权主体、请求校验和执行边界。自定义 HTTP 可以显式声明无需认证或 OAuth。HTTPS 默认执行证书校验，旧指纹和手动导入的证书不提供额外信任。只有桌面用户在当前 Profile 和 Store 显式开启跳过校验时，应用和自定义 MCP 可忽略目标证书验证。代理与 OAuth 不继承此设置，来源无权声明该例外。

[服务级来源证据](mcp-config-management.md)用于连接、工具调用、结果确认及子任务交接。子任务续派按本次工作重新核对父子身份和可继承的来源。恢复已开始的工作必须重现原选择、模型和有效传输。原配置写入与重连的并发控制不变。

标准 MCP 应用沿用已安装应用的来源核验与连接所有权。自动认证的匿名连接可以在握手后获得安装回执，不能据此推导持有凭据、工作区批准或工具执行权限。只有用户明确发起的连接可以转入交互授权；登录续连不重放业务工具。见 [Service](../../apps/service/README.md)。

应用表单由安装声明决定认证方式。地址和密钥同版本保存，不按应用名称选择协议或转换 REST。[Service](../../apps/service/README.md)仅对已核验安装的应用账号连接和工具预览允许用户明确指定的本机回环地址直连，端口限 1024–65535。域名解析到回环、内网目标、公开预览及普通自定义 MCP 均不继承该权限。回环 HTTPS 遵守同一证书开关，不自动降级。

默认 Service 的模型代理选择归 [Service owner](../../apps/service/README.md)，不下沉到 AI／Core 或客户端。新 Run 的 `snapshot.modelTransport.digest` 只绑定宿主代理环境与系统选择的摘要；恢复前变化拒绝，旧无字段记录不追补。代理传输不改变模型请求、权限、工具身份、未知结果或零重放边界，也不把模型自动代理推广到 MCP 网络准入。

无工具普通对话的空回复由 Agent 在原 Model Execution 结算时分类，沿原轮次以已确认关闭的尝试重试。Desktop 从持久诊断显示重试状态。旧轮只在完整历史证明正文和工具结果均为空时补充提示，保留原执行终态。[Agent owner](../../packages/agent/README.md) · [桌面手册](../handbook/clients/desktop/README.md#提示词与附件)

Responses 成功结束时的正文核对在 AI 适配器完成。验证过的流式缺口沿原 `text_delta` 补齐，冲突沿原不完整传输失败进入 Agent 恢复。Core 和客户端按既有消息身份保存和展示同一条回复。[AI owner](../../packages/ai/README.md#responses-协议) · [恢复手册](../handbook/features/recovery.md)

Windows Electron Node 配套 Service 持有模型上下文估算线程，并在就绪回执后启动。启动自检分别核实统计和压缩计算。估算调度保留至关停，计算线程在无工作且队列为空 60 秒后退出。新 Run 与需要重新计算的估算可提前预热，正常回收期间的工作保留至原线程退出后派发。自检失败后注销后台计算，后续请求使用 Core 本地估算，关闭服务时可取消自检。Core 使用同一估算算法，执行 Loop 的依赖边界保持纯计算。待处理输入和 Job 结果的首次读取只生成候选，Store 在原消费位置复核 Job 水位，原消费和派发事务保持权威。 [Service 生命周期](../../apps/service/README.md#生命周期性能测量) · [Store 检查点](../../packages/agent/src/storage/sqlite/context/README.md)

批量 `web_fetch` 共享一个原 Tool Execution，每项使用独立请求 scope、输入下标审计和正文 Artifact。历史绑定恢复的版本边界见[默认 Web Fetch 装配](../../apps/service/README.md#默认-web-fetch-装配)。 同源范围授权经过既有 Store 核验，由 Core 只向已派发 Tool 传实际采用的范围或明确无范围授权；不作为 Job、Model 或输入身份。受范围约束的 Web 跳转在 DNS 前禁止越过精确来源，宿主的地址、准入和审计继续独立生效。

普通 `web_fetch` 的默认代理 DNS 复核策略封存于 `snapshot.web.transport`，冷恢复在凭据和派发前核对。由 Agent 对已授权的单跳确认目标与解析器选中同一代理，再按 [Web owner](../../packages/agent/src/tools/web-fetch/README.md) 的候选规则复核；DNS 服务只取得域名，目标 socket 仍依赖新响应的全候选公网检查与原持久审计。

Web 初始 DNS 复用只在一个 Tool Execution 内将已验证候选从同源 robots 交给正文初始请求，二者各自核准入、取消和 socket 前持久审计。重定向重新解析；Service 通过原 Web 快照核对新运行语义和冷恢复。

模型绑定的连接池按实际请求延迟创建，并限定在原绑定内。普通 Run、标题 model-only 绑定和模型目录查询由各自 owner 关闭连接池。关闭封住该绑定的新请求并复用原清理结果。原 AbortSignal 继续负责活跃请求取消，连接池关闭不冒充业务取消、成功或完整进程退出。代理选择、摘要字节和恢复拒绝仍用原规则；不共享其他绑定的连接，不因连接失败改出口或重放。具体接线与真实本地网络回归归[Service owner](../../apps/service/README.md#模型连接池与原取消恢复边界)。

默认 SDK 模型请求失败的重连判断复用[AI 边界](../../packages/ai/README.md)的分类。明确 HTTP 401／402／403 的认证、计费或权限拒绝直接结算。未知网络错误不因缺少系统code而退出重连路径。Runtime 仍必须核原 Model Execution 已失败并关闭，以及来源与派发资格。重连的等待和终止语义见[共享恢复手册](../handbook/features/recovery.md)。含历史工具图像的模型请求也沿用这条链，但只在明确限流拒绝或连接未建立且尚无输出时重连，每次派发复核原窗口。此分类不赋予客户端重发权，不把取消、本地历史校验、未知效果或未确认关闭转换为可重试证明，协议与持久格式保持。

Native异常提示沿已观察的原Run生成展示Alert，不写入聊天历史或补造Tool事实；具体原因不足时明确保留未知并给出检查建议。失败／异常中断且同Turn没有已核实最终回复时，过程默认展开且外层不设高度上限，用户阅读选择仍优先。Alert与折叠只是展示，不能覆盖原准确终态、签发重试或恢复权；执行／协议／持久格式保持，当前展示和验证归[UI owner](../../packages/ui/README.md)。

模型启停的串行后继证明沿 [Service](../../apps/service/README.md#native-provider-与下一次模型绑定) → 原 [HostMutation journal](../../packages/agent/src/storage/sqlite/host-mutations-README.md) → [Client](../../packages/client/README.md) → [Native Main](../../apps/desktop/docs/planning-and-settings.md#native-提供商与模型设置) 交接。仅已应用的模型更新可附完整 `postReadSet`，它绑定原发布候选与实际 ETag；Main 只有在同一热提交、完整 scope 和后续 GET 四字段一致时才生成后继观察。该证明不授权重放、跨身份续写或跳过 CAS；失败、未知、外部变化和冷 journal 不恢复旧队列。renderer 的正常连续交互、同模型合并和关闭设置后后台保存只管理未派发意图，不取消或修改活动 Run 的封存配置。管理页的异常自动恢复只执行GET或原HostMutation ID的结果查询，包含当前Store冷未决项；普通GET不能解除unknown或恢复已丢弃尾部。明确暂态网络错误可重试原afterCommandId校验，只有原scope与proof仍一致才能继续已接受队列。恢复不重发POST、密钥、原secret或远端发现，也不修改活动Run。模型目录只决定可用范围。所有模型均可启停，新运行仍须使用已启用且configured的路由，原模型禁用时须重新选择。活动Run及其后续模型请求继续按原封存配置运行，不因该偏好更新取消或重绑定。

内置 [computer-use](../../packages/agent/src/skills/README.md) 由 Agent 将平台说明和通用步骤合成一份知识文档。原生程序由 [Service 构建](../../apps/service/scripts/build-desktop-assets.ts)分发，Agent 提供技能说明和独立的 [computer.execute](../../packages/agent/src/tools/computer.ts)。Windows x64 桌面端的[技能](../../packages/agent/assets/skills/computer-use/windows.md)依赖 `computer.execute`。Service 为每次调用创建独立的 [QuickJS WASM 环境](../../apps/service/src/windows-computer-executor.ts)，[原生适配器](../../packages/agent/src/tools/windows-computer.ts)直接启动校验过的程序，不提交 Shell Job。Windows 浏览器脚本也使用[独立 WASM 环境](../../apps/service/src/windows-browser-executor.ts)，通过配对通道访问获准的 Electron 页面。macOS 计算机脚本与浏览器脚本共享进程隔离实现，使用各自的宿主 API 和独立进程。非 Windows 宿主在校验程序后允许桌面技能依赖 `shell.execute`，各平台都须与本轮工具和调用者能力相交。macOS 桌面操作通过电脑工具的内部 Job [按应用授权](authorization.md#内置桌面应用操作)，普通 Shell 不增加系统服务访问权限，技能开关不能隔离系统桌面。目录读取不会启动原生程序或请求辅助功能授权。

Native MCP／Skills 全局设置沿[独立用户 API](../../apps/service/README.md#http-oauth-与原认证结果)读取用户配置，不获取当前 Session／Workspace、扫描项目或创建隐藏实体。Skills 目录读取 metadata，本地技能导入与用户安装项卸载由桌面 Main 在固定用户目录内处理；MCP 使用现有 HostMutation 的闭合 user marker 与明确 user transport owner 管理认证和设置连接，协议白名单不执行工具。原 Session Action、来源批准与实际 Tool／Job 权限保持，DB7 以显式记录版本保原 ID 的只读恢复，冷启动不重 POST。当前产品范围归[桌面手册](../handbook/clients/desktop/README.md)，长期理由归[用户级设置决定](../../.agents/notes/implemented/architecture/2026-10-24-user-global-extension-settings.md)。

批量工具准入可由宿主提供已知资源身份。同批独立 MCP 连接只等待各自的先行操作，不能跨越未知依赖，授权仍由最终派发核实。轻量会话状态为有原父执行的运行中 Job 提供派发位，不附加命令正文或完整授权。手动压缩不会重启已派发的后台 Job。原始 Shell 回执离开可见窗口后，按选中的压缩边界和已交付记录恢复游标及退出信息。

Runtime 按实际持有资源的根会话保留清理失败。同根不重放，其他根仍可接收、调度和恢复。共享资源故障仍作用于整个实例，关闭检查汇总全部未确认清理。取消与常规轮询共用原命令和执行身份的批量观察，停止请求不依赖无关命令正文。

Native 消息历史在完整基线之后，可按 `message_changes` 能力用持久 `change_event` 游标接续。消息序号只标记顺序。SSE 目标游标唤醒读取，基线取自同一 View，只有整批候选页完成后才按原消息 ID 原子合并并推进已处理游标。同窗口重新打开会话时，Main 独立核实其已读完整基线、当前选择和观察 epoch 后，才允许 Renderer 接续旧快照。缓存回收、连接失效和超预算读数沿原完整分页恢复。正常正文事件跳过 View 全读，Run、权限及执行事实独立核验，元数据变化仍覆盖展示依赖。消息可带内联思考的字节数，思考详情按原执行身份读取。

桌面配对 Service 以 `conversation_window` 提供同一 SQLite 读取事务中的有界消息页和关联展示证据。Client 校验原 Store、会话、选定上下文、父子身份、页游标和原消息与执行的关系。Main 仅把核实后的展示事实交给 Renderer。窗口的快照游标记录取数时点，完整基线和变更的覆盖仍由原持久游标负责。恢复、授权和操作分别使用各自的原入口。[Desktop](../../apps/desktop/docs/conversation.md#大会话首次构建) · [Store](../../packages/agent/src/storage/README.md#消息历史变更读取)

主、子会话共用窗口身份校验、持久变更批次校验和消息合并。窗口与会话状态中的可选 `Execution.mcpDisplay` 仅供展示，工具标题按 `title`、`annotations.title`、原名的顺序选择，身份校验始终使用原名。展示信息由[原执行和 Run 快照](../../packages/agent/src/storage/sqlite/mcp-display.ts)核实，不作为调用、授权或恢复依据。窗口读取水位与续读游标来自同一会话状态。可基于已核实的目录项并行读取窗口及当前身份，发布前按原 View 的水位或准确子派发核实。展示范围根据已核实的页边界和缓存连续前缀确定，随可读消息保存。首个主会话窗口已覆盖固定水位时直接发布完整基线。子详情可在控制复核期间发布已覆盖起点的只读窗口。正文续读发布已覆盖的变更批次，独立于完整历史、目录和工具权限复核。来自较早水位的完整快照接管时保留已应用的正文变更。游标失效保留已读内容并重新校准。[Desktop](../../apps/desktop/docs/conversation.md#大会话首次构建)

主、子首窗可在固定消息水位按原 Run 的开场输入扩展连续读取范围。开场输入和连续页覆盖独立表达。父会话重新选择期间，Main 可为当前连接及当前选中根开放准确派发的子首窗和游标读取。每次申请都向 Service 核父会话与载体身份，跨代次的读取释放原作用域。原模型全文沿 Main 绑定派发、上下文选择及消息身份的有限读取接管。目录、文件、Fork 和执行权限沿各自当前观察核对。[Desktop](../../apps/desktop/docs/conversation.md#大会话首次构建)

Windows 配套 Service 的普通可搬移模型流在[网络线程池](../../apps/service/src/desktop-model-pool.ts)中按请求独立控制派发、取消和背压，多路可共享物理线程。清理超时的线程隔离至同伴结算；线程失联由各自原 owner 处理，线程池不得重发已派发请求。每路从原派发获得精确绑定的正文提交端口。该端口沿唯一 SQLite writer 核对当前 owner、原 Run、执行和已提交前缀，关闭和取消沿原身份失效。已提交通知和已绑定的子详情增量通过只读宿主续读。Run 终态提交和派生估算分别结算。模型历史和估算各自的只读队列核实所选原始分块与归档引用，文件读取沿原完整性校验。 [配套 Service](../../apps/service/README.md#配套桌面的会话执行与读取) · [未完设计](../plans/2026-12-11-desktop-conversation-critical-path.md)

Web 经 Cookie 网关取得当前 View 并核实归属和读取资格后，可先展示该会话上次已核实的完整历史。随后读取有界变更，或在完整读取预计请求更少时重新建立基线。更新后的历史在核完全部分页后发布，失败或撤权按当前读取结果处理。旧网关沿用完整分页校验。TUI 保持原读取路径。完整合同和实际证据归[Store](../../packages/agent/src/storage/README.md#消息历史变更读取)、[Client](../../packages/client/README.md#消息历史增量)、[Native](../../apps/desktop/README.md)及[Web](../../apps/web/README.md)。

支持 `session_state` 时，Native 从轻量快照取得历史观察水位，独立分批读取完整时间线和后继持久变更。Renderer 后台自动恢复同一会话的读取，当前权限、停止与提交仍由原准入读取决定。超大旧正文通过原消息的分块读取。Web／TUI 继续使用各自的读取路径。

会话 View 和轻量状态中的可选 `forkOrigin` 来自分支已应用的创建请求和回执，只提供直接来源及历史切点。Native 通过当前 Store 的目录核实导航资格。已封存消息继续按各自的来源读取。[字段与回归](../../apps/service/README.md#消息历史变更协议)

Service 为新派发封存同批续跑及批次状态资格。父回复结束后，Core 依准确派发关系观察直属工作。已受理的直接续作可把原工作和后继父轮关联，合格报告在相关派发结算后进入同一个空闲续轮，每份跨原父轮接纳的报告各自核对原配置及交付许可。默认 Service 的新许可在派发时封存，可复用于原报告交付。续轮工具仍核当前权限。活动父轮依原检查点接收，旧快照保持原策略。子终态和父结果接纳分别投影。公共 Run 与子结果沿接纳证明保留派发身份、实际结果来源及续轮身份。Runtime 提示子模型以最终回复交付报告，普通协作消息承载需要对端处理的工作信息。Store 用续轮启动时间投影接纳顺序，Desktop 子详情读取绑定原载体、会话和持久消息身份。跨层取舍见[迟到子结果交付](../../.agents/notes/implemented/bug-fix/2026-11-16-late-agent-result-delivery.md)，桌面读口归 [Native owner](../../apps/desktop/docs/planning-and-settings.md#内部模型调用与子-agent)。

附件原件由 Artifact Store 保存。宿主通过[资源绑定](../../packages/agent/src/runtime/artifacts.ts)提供项目外的只读文件路径，按活动执行身份重新授权。macOS 的扩展名地址由 Artifact Store 在原件所在分片中生成，同一内容不产生第二份字节。同一项目不共享其他会话的输入权限。资源不会参与项目复制、写回或 Git 变更。

[最终回复文件关联](../../packages/agent/src/runtime/final-files.ts)读取主会话成功收尾时的完整助手正文，排除引用块、删除线和代码。普通本地 Markdown 链接和图片先按解码后目标文件名的扩展名筛选，使用[交付类型规则](../handbook/features/sessions.md#回复中的文件交付)。不符合条件的链接不占候选名额，也不触发宿主读取。宿主统一用受控句柄核验创建或最后写入时间是否落在本轮，未命中时不读正文。链接标题不影响候选顺序、文件类型或时间核验。按规范路径和文件身份去重后才计入交付配额。Agent 把本次可用的字节数传给宿主，超额时只跳过该文件，继续核对后续候选。每个已核验的链接按原消息和实际目标关联，单个路径解析失败不阻塞完成。桌面点击按原轮次唯一匹配并重新准入产物。文件字节可以提前暂存，只有成功完成事务才共同登记会话引用和交付记录。被取消、被追加输入替代或失败的尝试不会留下可读的会话引用。

[Service](../../apps/service/src/file-checkpoint-configuration.ts)复核受信任的执行根、文件权限和身份。Store 在成功完成 Run 的事务中复核最终消息、模型执行和不可变引用。文件时间无法证明文件作者，也不授予额外权限。内置写入和编辑的快照引用保存在执行记录中，不作为内容引用回传给模型。完成事务重新核对执行根和信任、模式版本。拒绝过时授权下的整批文件，保留正常回复。核对本轮项目修订记录中的原文件身份和基线摘要，排除隔离写入失败后未改变的旧文件。

以下 Shell 暂存和项目副本规则保留给历史收集器。默认 Service 已取消单次 Job 自动交付。
普通 macOS 离线工作区调用的[附件隔离](../../packages/agent/src/execution-runtime/README.md)单独按当前选择和 Job 身份执行。默认 Service 已取消单次 Job 自动交付。以下输出暂存说明仅适用于旧收集器。
[Store](../../packages/agent/src/storage/sqlite/output-collection.ts)在当前 Shell Job 的原始作用域内查找同轮项目副本的版本约束。Service 负责已准入文件的内容核验。成功交付可附带显示用路径摘要，[桌面宿主](../../apps/desktop/src/native-reply-files.ts)仅对原会话、原轮次的已核实文件卡排序。正文不参与交付授权、版本替代或快照解析。

工具反馈不成为执行权威：[Shell leaf](../../packages/agent/src/tools/shell.README.md)仅在可确定的本地引用缺失预查返回 failed，Store 读取异常及派发后未知仍保守结算。内部文件查询的过滤、预览与当前页跳过范围归 [Files owner](../../packages/agent/src/tools/files/README.md)，不恢复已退役的模型检索工具，也不能放宽原路径、权限及恢复约束。公开预设说明来自实际注册目录，准确只读 definition/version 白名单与父能力交集保持；[行为合同](../../packages/agent/src/model-context.ts)只指导推进、取证和交付，不新增完成状态、自动重放或额外审批。Runtime 仍以原 Command/Run、真实派发和必要条件作为权威。

普通 Files 的确定缺失由[原读取 owner](../../packages/agent/src/tools/files-tools.ts)及[外部读取适配器](../../packages/agent/src/tools/external-file-reads.ts)返回 `outcome:succeeded/details.exists:false`，没有正文或基线；只包住实际目标读取，Artifact 发布、私有引用、权限拒绝与取消失败不被通用 `ENOENT` 转成缺失。[Service 最终 Files 装配](../../apps/service/src/file-checkpoint-configuration.ts)统一模型说明和 path 文案，保留输入 schema 语义、定义版本及当前模式下的准确外写授权，不让附件说明覆盖普通外部读取范围。[模型错误呈现](../../packages/agent/src/tool-failure-presentation.ts)只用已知公开原因生成英文解释，保原调用出处、审批和未知事实；[补充原因表](../../packages/agent/src/tool-failure-causes.ts)不改变分类或授权。原 stdout／stderr、MCP 业务数据与非英文业务正文不因移除解释中的内部执行术语而被翻译或裁剪，原持久回执仍完整保存。产品表现归[工具手册](../handbook/features/tools-and-approvals.md)，验收边界与取舍见[缺失观察及工具反馈记录](../../.agents/notes/implemented/bug-fix/2026-11-05-ordinary-missing-file-and-readable-tool-feedback.md)。

Files 的 observation 沿原 Tool 结果交给 [Agent 子取证预览](../../packages/agent/README.md)。child 结果预览核准确 Run／Session／Store 与配对 Tool 原执行身份，保完整原记录、正文及显式遗漏，不跨后续 Run 借证据。准确失败的子结果也保已取得的工具观察和 已保存的 Shell 模型输出段，兼容带两流预览的旧回执，原效果与失败状态不互相覆盖；不认识的证据限定保原完整 Source，不因错误简化丢失。工具数据和预览不能证明语义正确、全局不存在、实际调用可达或新增授权，不参与完成条件、重复失败计数或派发控制。Core 不按具体文件工具 ID 改写完成条件，不按搜索／读取次数注入收束提醒，不新增业务表、第二个 Loop 或完成评审模型；上述准确图像版本识别仅用于请求展开的资源预算。

会话文件沿 Native 字节准备 → Service 流式导入 → Store 原消息事务绑定 → Files 精确对象权限 → Artifact／模型结果交接。Blob、可变工作文件和可重建缓存职责分开；会话路径不扩大 Shell／普通外部文件工具的 Profile 权限。Plan 文件编辑经原 Planning Action 保存新版本，文件事实不能替代原 Run／版本批准。PDF 页图由准确 Tool Execution 的不可变 Artifact 进入中立 tool 消息，协议视觉载体不产生人类授权。跨介质发布保留 pending／unknown；备份 v20 保存最新实际工作文件和明确缺失，恢复生成新 Store。详细合同分别归 [Files](../../packages/agent/src/tools/files/README.md)、[Planning](../../packages/agent/src/business/planning/README.md)、[维护](../../packages/agent/src/maintenance/README.md)和 [AI](../../packages/ai/README.md#图片消息)。

[Office 工作区](../../packages/office/README.md)负责办公技能、资源和 OfficeCLI 发行资产。Agent 构建时接入资源，运行时通过[内置和外置技能共用的加载器](../../packages/agent/src/skills/loader.ts)管理技能身份、资源 ID 和访问检查，随包程序仍由宿主核对启动身份。Office 只依赖本包和 Node 标准库，AI 和 Loop 不引用 Office。构建入口只供资产准备使用。

Desktop 办公文件预览仍由 Main 校验当前会话、文件及源版本。交付列表的内容识别只提供类型提示，Main 核验原件身份或完整快照后，按内容选择预览。大 PDF 在隔离帧内向 Main 请求当前已授权文件的字节区间，普通页接口沿用原来源校验。OOXML 在沙箱逐项核对容器结构和实际解压长度。 [类型识别边界](../../packages/agent/src/business/output-collection.README.md#存储与读取)文件卡的系统打开入口只接受原产物目标，Main 验证当前窗口和准入，按支持的文件格式将独立校验副本交给系统应用。沙箱 iframe 的资源地址仅绑定本次预览和准确子帧，取消／替换撤销资源资格。宿主将命中预览的触控板缩放增量单向传给该帧，接收侧核对直属父窗口，缩放只改变预览比例。选区只作描述证据，明确发送仍走可信输入和原命令身份。 [预览机制与验证](../../apps/desktop/docs/preview-and-plugins.md#预览工具栏与修改请求)

用户消息的普通附件经 Main 核对原消息和附件身份后预览。配对 Service 可按已保存附件的原会话引用和摘要为 Desktop 生成 PDF 页图，沿用附件读取主体和范围。该读取只返回派生页图及文字层。 [附件私有存储边界](private-artifact-storage.md)

Plan 切回先前 ID 时仅从同 Session 已封存版本解析该目标文件，核原登记、摘要与实际基线，再沿原 publication／current CAS 保存新版本；不因文件存在而覆盖或恢复旧批准。Service 上传正文 reader 归现有 HTTP 关闭取消域，原 admission 持有至调用结算；关闭触发的提前结束不构成完整上传，已进入发布的原调用不因关闭重放。准确失败窗口与回归分别归上述 Planning owner 及 [Service owner](../../apps/service/README.md)。

Service 的最终 listener 关闭位于 Runtime、已接纳 HTTP 资源、正文流及 Artifact/Store 全部结算之后；客户端未消费的已完成响应不继续保活进程。该传输收尾不替代原 Job 停止证明，不提前结束读取或发布，也不释放失败 drain 的资源。实现与真实背压回归归 [Service owner](../../apps/service/README.md)，取舍归[原子关闭决定](../../.agents/notes/implemented/architecture/2026-10-02-atomic-service-shutdown.md)。

消息的可选 `createdAt` 沿 [Store](../../packages/agent/src/storage/README.md#消息首次记录时间) → [Service 同源 schema](../../apps/service/src/http/schema/index.ts) → 生成 Client → [Native](../../apps/desktop/src/native-presentation.ts) → 共享 UI 传递，只表达原消息首次记录时间。流式与 Fork 保留来源，旧历史缺少可靠原时间时保持未知；该元数据不进入模型内容，不授权读取、写入或恢复，也不改变原 Command／Run 身份与消息次序。

Native 编辑重发在 Main 固定原 Store、Session、上下文选择、历史修订与目标消息，并沿持久 `run.start` 提交。Store 核验用户原消息、原附件及目标之前的切点，受理只保存命令，创建 Run 时在一个写事务中更新原会话选择并保存替代消息。新输入沿用切点当时有效的摘要或重置，并使用本次确认的模型及思考档位。桌面用量只在归档请求与当前模型配置标识匹配时采用实测基线。旧轮次与效果可用于审计。显式 Fork 继续创建独立会话。 [桌面接入](../../apps/desktop/docs/input-and-startup.md#真实输入消息的唯一展示) · [压缩状态](../../packages/agent/src/storage/sqlite/context/compression.README.md)

压缩点重置通过原命令身份给公开 Run 提供只读标记，Native 沿保留的重置回执核对结果。聊天计时与活动摘要只接收普通对话轮次。 [压缩显示](../../packages/agent/src/storage/sqlite/context/compression.README.md)

[桌面轮次恢复展示](../../apps/desktop/docs/input-and-startup.md#普通客户端与测试诊断)以原 Run 终态及范围已核实的 Model 重试执行为依据。重新加载时撤下前一次阅读的临时说明卡，原终态和重连行沿原身份读取。近期 View 窗口之外的重连沿现有轨迹和原执行读取补入。该读取只恢复呈现，保持原模型请求、取消及恢复的授权边界。

新普通输入沿原 Command 直接进入当前主 Agent，不创建分类 Run、判定回复或派生输入；`input.steer/input.follow_up` 保持准确目标与队列规则。旧历史消息的 `humanInput` 只读证明沿 [SQL 输入 owner](../../packages/agent/src/storage/sqlite/inputs/README.md) → Service 同源 schema／生成 Client → [Native](../../apps/desktop/docs/input-and-startup.md#真实输入消息的唯一展示)交接。原 public/raw/processing/decision/business 与准确已应用 Message／Run 共同证明同一次输入，不以相同正文或 ID 前缀猜测；消息分页保原行和原序号。Native 仅在当前读取存在准确替代消息时合并处理副本，首次占位沿原公开提交 ID 交接，独立同文和未决输入保留。呈现证明不参与权限、业务准入或恢复授权。

待消费输入队列沿 [Store](../../packages/agent/src/storage/README.md#待消费输入的撤回与排序) → [Runtime](../../packages/agent/README.md#人类输入工作选择与可靠结果) → [Service](../../apps/service/README.md#待消费输入队列协议) → [Client](../../packages/client/README.md#待消费输入队列) → [Native](../../apps/desktop/docs/session-controls.md#原运行中消息队列)交接。公开输入列表和队列在分页前排除内部答复，答复的入队与消费不单独改变公开编辑版本。执行端仍按原目标接收答复。持久 `pending_order` 与原不可变 `seq` 分开，真实消费使用前者；原 request、附件、digest 和历史出处不重写，`result.include` 保原槽。`pending_input_queue` 是单独能力，精确 `input.withdraw/input.reorder` 只变更原根、原主体尚未消费的合法集合，revision CAS 与单调变更计数阻止过期及 ABA；撤回不等于取消 Run／Execution。Main 只接受已观察 ID，不接 renderer 自报请求或 Store；首次写入前保存原意图，未知只查询同 ID。编辑已确认撤回后才交付普通 draft，交付 ack 前可显式查原操作取回原文，重开不重发、不恢复队列或自动覆盖草稿。事务、生成协议、私有DB11与实际验证分别由上述 owner 维护，UI 排序或持久 journal 都不签发新的执行或审批权。

用户直接图片沿 [Native](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入) → [Service](../../apps/service/README.md#图片输入协议) → [Agent](../../packages/agent/README.md#用户图片输入) → [AI](../../packages/ai/README.md#图片消息)交接。Native 的单一“添加文件”入口以实际 File 自动分流；沙箱 preload 仅从磁盘 File 解析路径，不接受字符串路径读取或隐式获取正文。Native 只暂存用户交付的受限字节；每次新输入最多 10 张图片，由窗口、Native 提交、HTTP 与 Agent 受理独立核实，旧历史不裁剪；普通文件选择以独立 `files` 名称／URI 元数据进入原 Command 和 Message，不改写正文，Runtime 只在模型历史组装时追加低权限路径文本，不把路径授给新 I/O 接口。HTTP 上传先核真实身份／作用域，原 Artifact 发布后才返回稳定引用；输入事务核全部元数据，模型历史完整读回原图，SQL 基线保持。图片只映射为 Chat Completions／Responses 的内联 Base64，不隐式获取远程 URL、不上传到公网存储或引入 Anthropic Messages；读取不取得执行权限。已发布正文沿既有备份／Fork／保留边界，未知 Command 只查原结果。公开能力 `input_images`、可选引用字段和生成协议由 Service owner 维护，Web 不增加写入入口。

状态：active

[按需审核](authorization.md)由默认宿主在实际 Tool 或 Job 的权限交集中完成。危险 Shell 与其他工具共用执行准入、模型连接和派发复核，各自限定注册身份、事实与审核指令。macOS 运行时的第二次启动必须由原宿主确认首次进程停止并独立核权，不能从轮询、持久记录或新宿主取得启动能力。Loop 不接入文件、网络或模型审批 I/O，实际执行和恢复沿原 Store 与 Job。

[Execution Runtime](../../packages/agent/src/execution-runtime/README.md)是宿主内部模块。Loop 只使用既有 Job 接口。派发层通过有限回调连接[协调器](../../packages/agent/src/execution-runtime/coordinator.ts)，权限与进程后端保留原主子会话范围。浏览器、MCP 和 Git 共享进程监督原语，各自核实进程树与资源释放。

附件元数据随原普通 Command 和准确 Message 保存；补充及新轮次不改写正文或静默丢失图片／文件。旧 public/raw/decision/business 链只供历史兼容。附件路径和图片内容是低信任资料，不能产生停止或批准；Store／Session／subject、请求摘要及实际应用回执分别核验。稳定 child 的管理核真实直接父子和当前工具授权，后续普通父轮次可以接纳原 child 的具名结果；Source/consume/ack 保准确来源与目标，不以技术 rootWork 相等代替权限。

实际创建父续 Run 的 child 结果才投影为独立公共 Message，须沿原 Source／carrier／revision、consume 和 idle report 回执核对真实目标 Run 的创建来源；原 active 接纳后来结束也不补气泡，不能用 Run 当前活动状态猜历史时机。投影不另写普通消息造成模型双重接收，展示名称和正文不取得人类输入或执行授权；大型结果预览必须明确完整性。具体证明与分页由 [Store owner](../../packages/agent/src/storage/README.md#人类工作与完成报告事务)维护。

内置子 Agent 创建工具的[单条执行读取](../../packages/agent/src/storage/README.md#跨会话原-job-目录)可携带 `agentSpawnDisplay`。Desktop 核对原派发和子会话后直接渲染历史头像。目录继续负责动态状态和详情导航，头像序号不作为操作依据。

后台 Job 目录的来源观察沿 [Store](../../packages/agent/src/storage/README.md#跨会话原-job-目录) → [Service](../../apps/service/README.md#后台目录的来源投影) → [Client](../../packages/client/README.md) → [Native](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情) 交接。`includeSourceTool:true` 只公开同原 Session／Store／root work 的直接父 Tool ID／定义／版本及有限的 Shell 启动事实。持久回执证明父 Tool 交回数字会话且原 Job 尚活动时，目录可投影继续执行的事实。 内置创建子 Agent 的原 carrier 可提供创建命令生成的稳定目标，供 Desktop 在续派回执前显示已核实的接收者名称。Desktop 的后台 Shell 列表依据准确父 Tool 的显式后台请求和已实际运行的 Job，普通数字会话续读继续服务原工具行。默认响应保持原闭合结构，来源缺失和取消边均不授予后台身份。工具正文和授权材料不进入来源投影。该观察不扩大读取或停止 authority，不改原 Job、取消和冷恢复边界。

[权限 owner](../../packages/agent/src/permissions/README.md)和宿主按当前模式、工具行为及作用域判断实际操作。可批准的缺口交给用户。Loop 不选择审核算法。工具包导出实际执行定义和可信行为，宿主静态登记并封存准确 kind／id／version、contractRef／configurationDigest。Tool.execute/resume 与 Job 生命周期不变。旧 `authorization.check` 和 `authorizationCheck` 只保留历史读取和拒绝旧写入所需的兼容语义，不再签发执行权限。

[统一 v1 回执](../../packages/agent/src/authorization-check-output.ts)在完整 EOF、stop、零 ToolCall 后由选中解释器产生。Worker 核目标／attempt／inputDigest、Run 冻结行为、sealed input、完整 ModelOutput 和私有 owner 来源，再消费通用 answer。默认 Shell 复用 Core 任务来源并单独封存有界上下文。仅可信登记的 Shell 审核行为取得这份材料，审核模型请求转交时仍需真实人工决定。同会话精确命令和同用户同工作区持久前缀只免去重复人工确认，须同时核对新的审核依据和原授权。默认 Shell 的超时停止要求进入原检查，截止后禁止成功结算、人工兜底或派发依据。准确父 Tool→自身 Job 复用原审核或有效批准；macOS 请求批准的准确附着 Shell 复核原 Tool 的默认人工批准，不重复出卡，范围与最终派发约束见[授权契约](authorization.md)。旧超时依据仍可按原合同读取。具体边界归 [Store owner](../../packages/agent/src/storage/README.md#只读授权观察)。

统一 options／optionId 和结构化 grant 复用原 Interaction 接纳和 markDispatching 事务。消费核对具体授权签发序号与撤销状态，Session epoch 保留给目录和清除操作，领域范围由 Shell／Files／worktree owner 提供，所有参与策略精确 AND 稳定绑定。当前硬限制、独立 checker、必要条件、控制、owner 与每次真实文件／Git 条件继续核；worktree 固定 commit／父锚点失配零 mutation且不能降级单次。当前 Store major=1 与本轮独立 reviewed baseline 在 preflight 拒绝不匹配的历史结构，不转换或改写旧用户库；公开 API 保持 `/v1` 原位替换审批字段，旧格式 reader／双答案不进入新版路径。原通用执行、取消和 unknown 零重放合同保持。验证归[非内置格式](../../packages/agent/test/isolated/execution/tool-behavior-review.test.ts)、[grant owner](../../packages/agent/src/storage/sqlite/permission-grants.README.md)与[worktree 实际桥](../../packages/agent/test/isolated/execution/worktree-authorization.test.ts)。

[模型工具投影](../../packages/agent/src/model-tools.README.md)在 Agent 的实际 `ModelAdapter` 边界完成：内部 ModelRequest／ToolCall 保留原定义 ID/version 和规范参数，leaf 的纯 `ToolDefinition.model` 仅描述公开名、声明字段映射与隐藏资格。完整模型调用先按本轮准确目录校验、转回内部参数，再进入原来源、权限、资源、计划、派发与终态链路；未知工具、坏参数和碰撞不得形成效果。声明字段可转 snake_case，任意业务 JSON 与动态 MCP 原 schema/arguments 不改写；baseline、操作 key 和去重身份保留。持久 `ToolCall.model` 保存原公开名称、MCP 调用目标名、精简字段路径及必要错误，后继模型历史不借当前定义重解释原调用；`metadata.context.toolSurface` 封存当时公开工具，公开 Inspector 使用该原快照并保持既有完整正文与 scope 核验。旧名称不增加新调用别名。恢复继续核对原封存目录与能力快照。常规 Service 的新父轮目录包含 `spawn_agent/send_agent_message/follow_up_agent/list_agents/interrupt_agent`，按原邮箱完成通知续跑。内置 `task.events@1` 由 Service 从新模型目录隐藏，原 Run 恢复时遵循原封存目录和恢复校验。原本可见时，无参等待父轮已派发的直接子工作，`dispatch_ids` 选择所需派发，`timeout_ms` 有限观察父邮箱。Runtime 按原会话和上下文续读，位置取自已提交且有对应工具消息的回执。跨层实现归 [Execution](../../packages/agent/src/execution/index.ts)、[Model metadata](../../packages/agent/src/model-snapshot.ts)和上述 owner，具体验证以本轮实际测试范围为准。

Agent 的共享系统来源由[Kite 基础模板及授权与审批规则](../../packages/agent/src/prompts/agent-contract.md)和[静态 Shell 指导](../../packages/agent/src/working-environment.ts)组装。动态环境使用独立用户角色来源。Service 提供当前执行根、已核实的 Git 检出与分支、可读的权限模式及可信装配选出的 Shell 方言与解释器版本，Shell 派发仍核独立的执行和授权事实。普通 Shell 创建工作树不改变会话执行根。逐次指定的 `workdir` 和 Files 绝对路径各自按原权限核验，不能继承受管工作树授权。Runtime 从当前执行根代次的已选历史提取目录线索，由 Service 核验 Git 归属。[环境快照](../../packages/agent/src/runtime/environment-context.ts)独立于固定系统指令，不作为权限或切换依据。调整固定提示词及其组装须取得用户明确准许。工作树失败和文件冲突的恢复指引随对应工具回执给出。文件身份、基线或文字匹配冲突通过普通工具结果返回模型，不结束当前 Run，也不触发自动重放。见[同轮冲突回归](../../apps/service/test/isolated/file-conflict-continuation.test.ts)。 [系统提示组装](../../packages/agent/src/model-context.ts) [工作树回执](../../packages/agent/src/tools/git-worktree/README.md#记录与恢复) [文件回执](../../packages/agent/src/tools/files-tools.ts)

Shell 不接受图形执行参数。专用电脑操作由固定程序按已核实的应用身份执行，保留 Job 监督与取消。 [授权](authorization.md) · [执行边界](execution-boundary.md) · [设计取舍](../../.agents/notes/implemented/architecture/2026-12-10-macos-gui-shell-auto-review.md)

可信宿主或历史绑定向模型提供 `wait_agent` 时，按派发等待在原父 Run 与原 Tool 内执行。无参时 Store 按原等待决策的 Model 完成水位，核实同 Run 的创建及启动新子轮的继续任务，返回准确 carrier。Host 核实原接收资格，Store 保留原接纳事务及该范围的已提交观察位置。等待期间的部分成功由客户端读取原记录，主模型持续休眠。轻量会话视图从封存 Model 提供准确的创建批次和原 Tool 绑定，供 Desktop 在回执抵达前定位同一组。Desktop 从原 Tool 输入、无参等待的实时 Store 投影与准确保存回执取得只读派发事实，按同一父轮的创建组呈现。冷读沿原 Store 事件顺序展示已核实的完成，操作仍由原 Tool 与 Job 的权限决定。工具目录冻结、运行取消及原邮箱接纳边界沿当前契约。普通邮箱观察的十进制游标只定位调用者当前邮箱事件，历史内部游标的格式和恢复见 [Task owner](../../packages/agent/src/extensions/task/README.md#完成通知与观察)。[Desktop 创建组投影](../../apps/desktop/src/native-agent-groups.ts)

Runtime 按实际子会话在其模型系统输入中标明角色，按 `target: "parent"` 解析直接父会话。普通邮件的模型输入使用 Runtime 核实的顶层 `sender` 和原 `content`。父发子仅提供父级关系和正文。子发父另提供发送者名称、父会话内的创建序号及原来源字段。模型请求封存实际投影，公开会话使用独立的原正文和发送者投影。[父子共享系统提示](../../packages/agent/src/model-context.ts)说明字段的宿主位置及正文引用的权限边界。序号及身份核实归[存储 owner](../../packages/agent/src/storage/README.md)。

模型的文件、正文、计划与 MCP 参数引用只定位原回执，不携带授权。原 Tool 的 owner 从其准确 Model 已封存的 toolBindings 核验，包含后续 Step 才加入的工具；同时核原 Store／Session／Run、实际定义及结果修订。宿主直接调用沿原冻结注册核验，不按当前目录猜旧身份。公开模型 inputSchema 可收窄内部 Tool 合同，但 Core 最终仍核原输入及业务 owner；统一 Browser 的真实内部步骤继续保显式 key／代次，模型不能借内部字段绕过其公开 Schema。当前 Tool／Job、Store 与 API 版本保持，具体引用、MCP hint 和未知结果零重放合同归各 owner。

工具错参的具体反馈只描述本次选中公开 Schema 的约束，不改变原拒绝与派发事实，详见[投影 owner](../../packages/agent/src/model-tools.README.md)。[Planning owner](../../packages/agent/src/business/planning/README.md)绑定本次进度 Tool 的真实 Run；[Web owner](../../packages/agent/src/tools/web-fetch/README.md)将宿主执行回执与页面数据分开，[MCP 来源 owner](../../apps/service/README.md)对模型使用准确 `server_id`。上述身份不从模型自报、显示名或外部正文推导，不授予跨 Run／子 Agent 的权限，原 Actions、reader、计划版本 CAS 与独立审批核验保持。

任务授权审核只沿发起准确操作的业务 Model 已保存来源取得问卷答复及早前用户原文。问卷事实须绑定真实接纳、已完成的原工具与会话主体。早前原文只提供任务背景，已有拒绝及持久检查保留当时的输入和决定。原权限、真实人工批准和最终派发仍沿各自证明核验。[权限 owner](../../packages/agent/src/permissions/README.md)

当前版本子 Agent 的同身份续作与冷恢复仍核真实 carrier、原配置、Model／工具／权限／Source，以及完整父子 Tool／Job 身份；原审批、能力快照与指纹不能因恢复而放宽。不重建升级前旧角色目录、不转换旧 Task 声明，也不通过每 Run 替换旧 factory 获得兼容执行资格。已完成历史继续按原身份只读保留，不清库、不改写；新的会话输入使用当前装配，不授予旧执行重放权限。负责实现与当前测试归[Task owner](../../packages/agent/src/extensions/task/README.md)及[Service owner](../../apps/service/README.md)。

同 Session 当前 selection／upperSeq 内已接纳的结果保留为普通会话的低信任历史，不按技术 rootWork 隔离后续输入，也不由可读历史取得旧执行授权。复用既有 automatic Source 的显式 Include 另按所选范围和冻结水位核应用证明；active 的 explicit 资格以真实检查点发布为界，不把 queued 当作采用，也不改写旧 Source 或旧自动报告接纳。Rewind fence、原配置、批准和执行权限独立保持，Service/Client 不从历史 Source 或展示状态推导新授权。完整读取、取消与快照合同归 [Context owner](../../packages/agent/src/storage/sqlite/context/README.md)，业务输入与选择归 [输入 owner](../../packages/agent/src/storage/sqlite/inputs/README.md)。

Extension 通过 `lifecycle.onRunStart/onRunEnd/onModelStart/onModelEnd` 观察原 Run/Model 事实；Model start 在派发准入 ACK 和取消复核后发布，Run start 在激活 ACK 后发布，end 以已提交终态为准。Model 使用实际冻结 Step 的注册，Run 使用原 Run 绑定。通知是有限冻结投影，不提供 SQL、owner、正文、Provider raw、operations 或资源句柄；权限、必要条件和完成 CAS 继续独立执行。有限观察队列可以丢通知，异常局部停用，不持 Run lease/permit、不参与执行成功或关闭判定。Run 终态与 Job 实际停止/资源释放保持分离；普通读取和重复原 Command 不重放，恢复只观察本次推进到的 Model 边界和新到达的 Run 终态，不补发原 Run start。需要可靠后续业务仍须登记原受控意图。当前接口、执行图、压力与真实 SQLite/恢复证据归[Agent 生命周期 owner](../../packages/agent/README.md#生命周期扩展)及[生命周期观察决定](../../.agents/notes/implemented/architecture/2026-10-18-settled-lifecycle-observers.md)。

Run 扩展的 lifecycle.beforeRun/beforeRunComplete 仍在显式任务启动前／正常完成前选择自身普通 Action，内部 child／自动 Job report 不递归进入；通用钩子和普通 Action 围栏保持。默认命名改为 beforeRun 短 Action 登记一个 detached Job；准确原 Command／首 Run 激活后经受限 runInternalModel 生成，原 Run 正式成功后在同 Job 执行内部元数据 CAS。不创建 child Session／Run，不投递标题正文／Job 结果到业务聊天或邮箱。独立许可／配置绑定保持权限 ceiling 相交、许可前后授权及原 inputDigest／controlReads 最终核验；内部 Model 不替换主恢复 checkpoint。

自动标题不推进 execution controlRevision，公共 rename 保持原 CAS／递增，准确 Command 锚点保护手动同名 ABA。只有完整默认 fallback Action→稳定 detached operation→Job→内部 Model 证明可取得命名效果域；已关闭／发布的准确命名 unknown 不成为普通 owner 门槛，普通 Shell／自报用途无此资格。冷 acquire 在 frontend 物理根锁排除旧 supervisor 后关闭准确遗留资格，普通恢复门禁失败整体回滚；原 unknown 不改写。真实 Provider／配置释放未确认继续由宿主持有，局部标题 disposer 不置普通 preparationCleanupFailed，drain 不假装结束。Service 核原封存模型／路由和当前 ceiling；无新公共 DTO、版本升级或重放入口。Service 协议检查只读原首 Run，保配置／digest／历史 wrapper 校验，不物化消息或执行全集。首条输入撤回的冷接管中，已入库的命名 Action 可留内部 Job，标题模型和发布仍以合法原 Run 为前提。 [冷接管回归记录](../../packages/agent/src/storage/README.md#首条输入撤回后的冷接管)

当前证据及启动预算、故障组合与全过程的限定范围归[Agent](../../packages/agent/README.md#入口与职责)、[Storage](../../packages/agent/src/storage/README.md#session-标题写入)、[Service](../../apps/service/README.md#默认装配与业务规则归属)和[独立命名决定](../../.agents/notes/implemented/architecture/2026-11-09-detached-session-title-metadata.md)。

Windows daemon 的可信装配可借用本进程已经完成准入的原 live artifact owner，绑定 proof、entry、executable 与 build；借用未归还、关闭开始、复制或伪造均拒绝。新的实际进程仍独立取得锁/原文件 pin 并全量核验，不向 startup JSON、配置或 HTTP 增加借用能力。原 HANDLE 内容事实和批量私有复制不改变 Files 授权、维护 EX、精确取消或关闭未知保资源的合同。实现归 [Service owner](../../apps/service/README.md)和 [platform owner](../../packages/agent/src/platform/README.md)，取舍归[闭包成本决定](../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)。

Model 用量通过 [AI 中立事件](../../packages/ai/src/index.ts)的独立 `usage` 快照交接，完整 finish 与工具派发仍分别核实。[Agent Execution](../../packages/agent/src/execution/index.ts)在成功、失败、取消结果中保留已收输入／输出、缓存、推理、原服务端总数及 `usage.raw`；只保存响应中的用量叶子，不复制 headers、凭据或其他原响应。未收到、无效或旧记录未保存的测量保持未知，原始明细不生成授权或执行成功。TUI 同原请求优先显示实测输入，缺失才用本地估算；完整 Model 输入身份与冻结容量仍独立核实，累计统计不代替当前上下文。既有 JSON result 承载新增可选字段，SQL baseline 与公开 HTTP schema 保持。当前接口、限制和实测范围归 [AI](../../packages/ai/README.md)、[Agent](../../packages/agent/README.md)和 [CLI Host](../../apps/cli/README.md)。 Native 可在长历史分页期间从固定上界的近期消息核实原模型回复。只有原执行、选定上下文和持久游标一致的只读估算才进入摘要与圆环。Core 可复用本地分块计数，公开统计字段保持。

AI 按连接协议归一化原始用量，缓存读写和推理明细保留在所属总量内。历史回复只在原会话、选区与实际执行配置核实后用原输出校准。Core 共用冻结路由、实测基线与增量估算，Service 压缩复用 Core 在决策边界生成的预测。Store 在模型成功结算时按冻结配置保存校准参数，Core 只向自动压缩判断提供额外余量，展示和实际用量独立。派发时再次核对实际工具与历史，模型适配器的协议编码及远端计数仍有差异。普通 Run 的上下文估算在结算时绑定原业务 Model、选区与会话，并随终态事务保存。Service 观察按原 Model 输入主体和身份准入。相同窗口可读取数字和有界名称，历史或选择变化后重新走封存来源核验。保存和重读均核对回合计数与原执行的实测输入。统计核验失败不改变原 Run 结果。回合统计不会参与执行准入、授权、重试或恢复派发。 [Core 统计边界](../../packages/agent/src/context-estimate.README.md#回合结算)

Fork 在建立新根时初始化自己的权限模式，消息入口还可保存初始模型选择。切点内完整轮次授予分支只读资格，祖先证据沿用已封存的游标上界。旧快照仅在原回执、选择、消息复制和游标可核实时投影继承历史。旧审批事实可以阅读，审批回答、可复用授权和执行准入继续使用实际根的记录。分支的上下文估算验证原切点，实际累计用量独立查询。轨迹的来源核验覆盖首页与分页，桌面和导出包保留各页发现的证据缺口。[Core Fork 边界](../../packages/agent/src/storage/sqlite/context/README.md) · [Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-会话管理与分支)

Workspace Files 模型工具在 [Files owner](../../packages/agent/src/tools/files/README.md#模型工具路径)按可信固定根把项目内绝对路径转换为相对路径，转换发生在原 IO／检查点 capture 前；原调用及审批保存完整原参数。底层相对路径和原目录对象约束、独立外部文件授权保持。Native 对退役工具记录只保通用 ID、状态和原结果展示，不为旧目录调用补默认路径或授予文件动作；原持久记录与导出保持。

默认 Agent 的 Files、Shell 和搜索均使用现有授权策略。Service 不向工具注入 Profile、协调目录、浏览器、运行资产或 `.git` 路径清单。普通 Profile 文件和已登记的附件按准确对象区分。Shell 的权限范围和操作系统执行限制不变，受管 `rg` 查询保留调用方参数。

外部文件授权摘要、派发复查和读取 baseline 共用 [Files 原生身份](../../packages/agent/src/tools/files/README.md#工作区外文件与当前模式授权)；Windows 的 volume／128-bit FileID 不与 Node stat 身份混比。派发在实际已锚定的父目录对象上重核，目标或父对象替换继续拒绝；严格 owner／单链接、准确原参数和外部文件排除 Workspace 检查点的合同保持。

普通宿主默认选择外部只读 `files.read_path`，供文件引用和准确绝对路径任务使用；没有默认增加外部写入或编辑工具。此项只补齐 Model 工具目录，仍由原权限和原生对象边界决定准确目标能否读取，不扩工作区工具根或读取外部项目说明。最小嵌入配置与显式禁用保持，当前装配与验证归 [Service owner](../../apps/service/README.md#默认装配与业务规则归属)。

Files 的原生 I/O 沿 [Node-API owner](../../packages/agent/native/files/README.md)统一；cap-std 提供能力对象和读写，官方 SDK 补齐 Windows 原 HANDLE／完整 FileID／DACL／发布与关闭未知。Tool、Loop、检查点格式和授权接口不变；固定资产先核平台、CPU、ABI、hash 和无 symlink／单链接，缺失不回退。正式 Service 将 `filesNativeAssets()` 的加载器和整个 companion 加入普通／外部 Files 与恢复保护，包含 Full；位置不来自 Model／HTTP／JSONC。其他原生 owner 不随此切换。

客户端测试专用的调试入口、诊断展示和辅助控件只允许由隔离测试夹具或明确测试制品开启，dev 与 prod 客户端必须关闭。公开启动参数、环境变量、URL 或环境名不提供开启资格；TUI 普通入口拒绝 `--test-ui-diagnostics`，Native 的开发与正式 renderer 将测试常量固定为 false，组件传入 true 也不能覆盖该值。测试目录的入口可向可信 host 显式传 `testDiagnostics:true`，测试 Native 可单独构建诊断制品；共享 Desktop context 默认关闭，不再按 `NODE_ENV=development` 增加技术详情。测试诊断只控制展示，不改变公共请求、身份、原申请持久化、审批与取消权，也不跳过制品完整验证。普通界面仍保未知／失败／未确认清理、完整业务结果和用户明确的原内容检查；移植原 Ink 的纯 Header／Footer／面板不能恢复旧 provider 或执行 authority。负责实现归 [TUI](../../packages/ui/src/tui/README.md#原-ink-展示与明确测试诊断)与 [Desktop](../../apps/desktop/docs/input-and-startup.md#普通客户端与测试诊断)。

[Agent 权限模块](../../packages/agent/src/permissions/README.md)统一默认三策略、执行的 builtin effect 分类、计划/恢复审批约束、可信宿主可选的 Task 后续汇报策略，以及 Shell 命令分析、摘要和最终批准范围。Service 只装配可信事实与执行工厂、处理公开接口和身份；原 Loop/Execution 接口与审批生命周期保持。申请 after-turn 许可时，由 Agent 核原 role/source/root work、取消／删除和当前信任。默认许可随已受理派发封存，历史及显式复核策略保留交付检查。Planning 装配直接调用 Agent 工厂和原状态 reader，旧单次转发层退役。静态边界检查沿真实 export/barrel 拒绝权限模块反向依赖 Service，并拒绝 Service 自有解析依赖及原策略／范围／after-turn／Planning 工厂实现；Core／SQL 的激活、报告应用及最终 CAS 保独立 owner，正式制品仍须验证实际 Agent entry 与资产闭包。

Native 的明确普通输入在 Main 内按 Session 绑定的 Workspace 准备当前读取授权，不显示独立范围确认；准备使用原权限 observation、trust revision、目录身份和读取范围摘要 CAS，以及原权限 journal。未知或过期观察不继续输入，切换主体／Store／Session／项目不把旧申请改绑；打开历史和状态核实不自动授予范围，审批模式及工具硬上限独立。负责实现与回归归 [Desktop owner](../../apps/desktop/docs/session-controls.md#原会话输入区权限与停止)。

Native累计缓存用量沿已观察Message的原Model Execution只读取得：成功结果、准确原Session／Run／content、实际cached字段及token范围须核实；封存副本按原Store／Execution去重，不查询来源Run后来状态。恢复在当前Store的旧Store结果仅接纳终态出处，foreign active拒绝。有限IPC只收已观察Message ID与阅读scope，关闭／切会话只释放所属GET；用量不成为权限、执行状态或完整正文证明。组件继续复用原Composer，当前实现与证据归[Native owner](../../apps/desktop/docs/session-controls.md#原输入区累计缓存命中率)，Core／生成HTTP／持久格式保持。

必要业务义务通过[范围登记与最终 read-set 核对](../../packages/agent/src/storage/sqlite/requirements/README.md)实现。可信 initializer 在首个 Execution 前只创建当前 Run namespace 的不可变 executable 元数据；普通 Tool 追加义务，不得撤回已封存 refs。当前 boundary 和只读关联记录由 Core 提供，派发/完成事务核对准确原 Store、revision 和 related-record CAS，缺实现或未知判定值拒绝。普通 runless Tool/Job 从实际父封存 refs，准确重放和晚登记不改变旧快照；进程内评估与最终事务使用同一原引用，既有配置 lease 保持。嵌套 mutation 的最终检查沿原 Store/Session/root work 的真实父链核归属，不扩大外国或未知执行的资格。

原结果自动报告也保留这个边界：`applyJobReport` 在实际 source/carrier/afterTurn 应用事务中复制父 requirements 到新 report Run，不重新登记外国 Run refs。默认 Service 只通过实际原 report Command/receipt、source Execution、父 config、已知 result revision、root work 和主体关系读取原 Planning 批准；任意同 Session 新 Run 不获得例外。历史 receipt 的来源 digest 按原实际 Execution/批准 Run 重建，当前 inactive Run 的信息贡献保持 `approval:null`。各 owner 与真实资格见[Service](../../apps/service/README.md)和[Planning](../../packages/agent/src/business/planning/README.md)。

专用自动 mutation 验证、五个 validation 工具和强制完成检查已退役。Core 的通用 mutation/completion governance 扩展端口与历史事实格式保持；默认宿主不再注册专用验证钩子、checker 或 waiver。计划批准和真实回执进度仍由 [Planning owner](../../packages/agent/src/business/planning/README.md)维护。

Extension 的业务 Context 贡献只接收 scoped read projections，Core 检查 namespace 和有限格式，并强制以 user 数据呈现；来源没有累计数量额度。公开执行证明仅提供准确 identity、attempt、定义、参数摘要、结果 revision 和原来源 id/digest；信息 receipt 另行核实原 Interaction 的 accepted revision，不替代工具授权。配置文件、正文、展示卡和调用者自报证明不能生成这些权威事实。

文件变更阅读继续沿原 Message 的唯一 source Execution 和准确原 Run/Store/结果 revision，不以 tool call 名称或模型参数关联。普通 Files 可保存有版本的中立 `details.fileChange`，由实际已验证 preimage 与确认 postimage 生成；只限展示预算，不改完整文件或 Model 内容合同。Main 只给当前已读 scope 的成功 File receipt 建立有限观察，缺预览明确不可读；单次操作差异不从恢复预览或当前磁盘重建。[桌面轮次汇总](../../apps/desktop/docs/conversation.md#本轮文件变更)另由 Main 按原执行身份核验检查点前像和末次交付快照，只有版本连续才计算净差异。Renderer 沿当前观察 ID 请求有界预览。点击文件名仅在已有 Git 变更列表中定位，不获得任意快照读取权。编辑器跳转另核当前登记项目的物理根、目标普通文件和原 frame，不从历史来源继承另一 Workspace 的文件范围。当前实现与证据见 [Files owner](../../packages/agent/src/tools/files/README.md#逐操作文件变更预览)和 [Native owner](../../apps/desktop/docs/conversation.md#原文件变更面板与编辑器)。Core 和生成 HTTP schema 保持。当前 Native 另外提供只读 Git 工作区观察：Main 经认证的无 Origin 请求读取当前会话执行根，Service 核 Store／Session／Workspace、持久 epoch 与物理目录身份；Client 核响应身份和连接代次。该查询不改变会话归属或执行目录。本机登记项目的变更计数与分支在目录初始化后由 Main 异步读取并按目录复用，只有与 Service 确认的执行根匹配时才进入会话摘要。本机 Native 会话选择在返回首屏状态前有界等待执行根与分支准备，读取复用登记目录的观察。分支先于隔离状态扫描，右侧刚核实的未提交状态可更新摘要文件数。变更页的分支和提交范围沿同一执行根租约准入。分支须在 Main 枚举的本地 ref 中，提交须在当前 HEAD 的已加载历史中。Main 将比较基准固定到对象 ID，并用独立文件观察 ID 读取有限正文。查看比较结果不写 Git，也不触发网络取回。预读沿用受保护目录和私有 Git 环境检查。重开右侧变更页时按原会话和已核实的执行根版本保留已读文件树，正文仍须用新读取 ID。右侧详情由 Main 核实实际仓库根和有限文件 ID，读取前后核根版本，执行根变更事件使旧列表与正文立即失效；失败不回退来源 Workspace。此观察独立于上述成功操作历史，不将工作区改动归因 Agent。扩大到仓库根前检查受保护目录；状态与按需正文有独立容量、取消和期限，不开放 renderer 任意路径或 Git mutation。检查 Windows 系统级 LFS 的实际适用路径时，同样使用不载入源 Git 过滤器命令的私有环境。实现与限制由同一 Native owner 维护。

Native 摘要默认使用当前执行根。普通本机会话可按 Shell 或 Files 写入回执定位同仓关联工作树。Main 复核登记和目录身份，以当前选择范围内的只读标识绑定摘要、差异和打开目录操作。该标识不切换执行根、不改变写入权限。默认首发工作树位于客户端私有目录下时，摘要的 Git 读取限于当前绑定的物理检出和它的 Git 指针。首发已接纳的原会话可通过私有桌面通道核实来源和原创建工作树，由右侧面板按两份独立作用域读取 Git 差异。该通道绑定原 Store、主体、会话及持久归属，逐侧核真实目录身份及 Git 登记，并只交付 Git 只读观察。Git 索引、对象及共享管理目录继续沿原保护检查。打开文件夹使用摘要的已核实目录。 [Native owner](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情) · [首发 owner](../../apps/service/README.md#会话执行工作树)

Native 长历史的近期预览沿已核实的 Main 选择读取，完整历史仍负责发布增量续读游标。子 Agent 的近期预览沿原执行和父子会话准入，携带有界正文和原轮次展示事实。完整子历史的大回包在 Renderer Worker 校验传输及各 Model 正文摘要，解码后由读者复核作用域、原消息和正文身份再发布。 [Native 历史 owner](../../apps/desktop/docs/conversation.md#大会话首次构建) · [子详情 owner](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)

正文通知沿当前父作用域路由至准确的子详情读者。目录与正文各自刷新，目录的根范围投影在 Service 的 SQLite Worker 内完成。需要完整 Run 和执行事实的子详情可独立读取省略正文的 View。恢复、内容与操作资格分别沿原作用域核实。 [桌面 owner](../../apps/desktop/docs/conversation.md#大会话首次构建) · [目录 owner](../../packages/agent/src/storage/README.md#跨会话原-job-目录)

会话文件编辑的 Native 私有文件元数据可附已验证的预览增删行数。该统计从成功回执的有界预览提取，差异正文继续使用原按需读取。统计不改变公开 HTTP schema、原 Tool 版本或编辑器准入。

Native Files 恢复读取将当前 Store 准入与原 Run/Execution 出处分开：plain 原 Message 沿准确原 Run 核 Execution，sealed Fork 严格沿封存原 Session/Run/Store，不从当前 Run 补空来源。GET 原 Run 只核固定身份，不用其后来状态限制已有成功 Files；观察封存原定义、revision 和完整结果的固定摘要，detail/open 再核，同 revision 换绑也拒绝。普通 Markdown 只命名当前文件，有原 Run 时核出处，无 Run 的原用户消息仍沿当前准入的源 View 同项目和物理目标；不能据此取得文件贡献或执行权。完整原结果摘要不额外持久保存正文，实际恢复/冷读与安全范围归上述 Native owner。

桌面文件检查点、手动恢复与公共扩展动作仅由隔离测试制品的诊断侧栏展示。普通窗口不装配该侧栏。查询原文件恢复时，只有失败或取消的准确命令、无恢复日志及完全吻合的原执行未派发证据同时存在，才能将审批前终止的操作结算为失败。含代码的恢复仍需独立审批，两步申请仍以代码已成功及当前文件复核为分支前置。

Native 消息路径仍受当前已读 Message／viewSelection／history epoch 与登记 Workspace 约束，封闭应用枚举和项目内普通文件由 Main 复核；一般 Markdown 路径只命名当前文件，不生成 File receipt／贡献证明。真实 Files 的工具行路径另由原 Execution 定义与成功结果核实，旧完整历史不依赖有界 View 执行列表。原组件接入与常规设置归 [Native owner](../../apps/desktop/docs/conversation.md#原消息文件路径与常规摘要)，生成 API、Core 和私有存储格式保持。

Native 普通工具 metadata 由已读 Message 的唯一 source Execution 沿生成 Client GET 核原身份、tool kind、终态、outcome 与准确 content，不借 Message complete 或重复 callId 判成功。当前活动工具只取同 Store／会话／活动 Run 的已观察 Execution；停止申请与终态分开。请求目标仅作文本，不取得 Files receipt 或宿主动作；未知名称／版本不借旧 UI 分类解释。同一阅读身份的普通事件刷新沿 Main 已验证原视图保留 metadata／消息文件读取，明确选择、reset或Store变化仍撤销。所有所属读取沿当前 generation／viewSelection／history epoch 释放，限定产品行为与证据归 [Native owner](../../apps/desktop/docs/conversation.md#原工具过程与结果阅读)。

Native Shell卡片沿既有metadata读取有界命令分片，完整拼齐并核准确Tool输入后才作为原命令展示；运行中读取仅接受当前Main已观察、同Store／Session活动Run的Tool ID，不能用renderer自报ID跨范围读取。原Tool输入不以Model或receipt完成为前置，可见原调用冲突仍撤销展示资格；准确Job引用与原结果证明后才投影真实输出和完成状态。子详情仅在现有exact-child快照与原分页内提供相同输入展示，不扩主会话读取scope或后台目录／控制DTO。live与当前原receipt的presentationKey仅保持DOM及阅读选择，原消息ID仍负责读取与操作，不从展示别名取得执行、停止或文件权限。分片失败、未知版本及无法核实结果保原文，受理、等待超时和停止请求不解释为Job成功；具体来源、预算和验证由上述Native owner维护。

Native 的原轮次 UI 消费准确公共 Run，不从 Message complete 推最终回复或终态。超出有界 View 的 Run metadata 只由当前已观察、未封存的 Message ID 分批32项经当前 Client GET，核原 Run／Session、Store 连接和阅读scope；已恢复在当前 Store 的 foreign terminal 保原出处仅供展示，foreign active 不取得活动或控制权。Fork／Include 的 `originMessage` 不查询来源 Run 后来的状态。默认 ask_user v1 回执须核原成功 Execution／准确结果，问题来自唯一原 Model call，历史页缺该调用时可使用同一原 Execution 中匹配 `toolCallId` 的参数；信息取消独立于 Run。原 UI slots 只提供布局、聚合和阅读控制，完整回复复制只接受原 reader 当前已验证并显示的正文，不引入新 Core／HTTP／SQL／持久 UI 格式。实际范围归 [Native owner](../../apps/desktop/docs/conversation.md#原轮次阅读聚合与问答回执)。

Web 与 Native 共用 UI 纯回复资格投影，沿完整已读、同准确 Run／Session 的未封存助手消息核最终回复。Web 显式整轮正文范围按原 seq 合并普通正文，Native 显式最终段范围保桌面手册、排除同轮工具前说明；各自复制范围内非零 body-backed 段须由当前完整 reader 提供，不从预览、Tool 参数／结果或 child 补齐。Web 的有限 View 外 Run 仅经固定 Cookie GET `/browser/v1/sessions/:sessionId/runs/:runId` 和 `runs` capability 读取同 View 的安全 metadata，核 Session／Run／当前 Store，保合法恢复 origin；配置／token 不公开。关闭／隐藏／暂停／stale 撤销读取或复制资格，Fork／Include 不借来源 Run 后来的状态；没有新增 Core／SQL／执行权限或持久正文缓存。当前边界分别归 [Web owner](../../apps/web/README.md)与 [Native owner](../../apps/desktop/docs/conversation.md#原轮次阅读聚合与问答回执)。

恢复后的普通 Fork Message 出处由 Core 的原 sealed SQL 与绑定 Command／Run 的固定 Store 证明，当前 Store 只承担准入。私有 `getMessageOrigin.originStoreId` 可缺省，明确绑定缺失拒绝；Service 不给无证明的普通预览补当前 Store。Native 原工具回执须有原 Execution Store、准确 Session／Run、终态及完整结果匹配；封存原请求还须同一原 Store，唯一已观察 Model call 才可提供问题。封存回执和 Model 用量不 GET 来源 Run 后来状态，原 UI 展示不提供回答或授权 authority。当前活动／控制入口仍独立核当前 Store 和实际 Run；公共 DTO、SQL／维护及私有 UI 格式保持。Core、投影与 installed 问答的准确范围归[Store owner](../../packages/agent/src/storage/README.md#原-message-的恢复出处)及上述 Native owner。

读取时机：修改新 Agent 的 Store/执行/模型接口、目标 HTTP schema、跨包依赖或过渡调用者时。

Native 原大Model正文将当前连接Store与封存出处分别核实。Service从真实sealed Message的私有output head保原Store；Main只接已观察Message的原Model／Session／Run／originStoreId，所属GET核准确Execution后再读Core完整snapshot，以当前Store验证原链、完整性与字节数。该资格不从renderer字段、来源Run后来状态或Store ID相等推导，不重绑origin、不补发旧工作。共享组件由具备原来源证明的Native和Web提供 `canReadRestoredOrigin`，缺省foreign限制保持。Web现有Cookie/Core reader在一致读事务核原Execution/Run/Command/rootWork/Model Message和private output head，Browser核当前准入及完整EOF/hash；页面仍核准确封存Session/Run/Execution/UTF-8长度与完整性，不从有限View猜来源或新增普通查询权限。Core／API schema／持久格式不变，准确范围归[Native owner](../../apps/desktop/docs/planning-and-settings.md#恢复后封存-model-正文)及[Web owner](../../apps/web/README.md#原-model-输出全文)。

当前无origin且尚无工具调用的未完成原Message可接纳同Store／Session／Run／Execution的已核正文前进：旧预览为真实内容前缀、UTF8字节不倒退且确有追加或完成。Native Main的live preview只来自自己已观察副本，renderer不供应许可；完整SDK、EOF、SHA、UTF8、当前阅读scope与取消继续核。已complete或封存origin不走此前进分支，仍精确匹配原摘要；真正身份冲突、改写、缩短、终态和传输错误不吞。该只读呈现修复不改变IPC字段、Tool／协议版本、Core结果或执行权；取舍与验证归[正文前进决定](../../.agents/notes/implemented/bug-fix/2026-10-29-live-model-output-projection.md)。

验证：`bun run test:unified-agent`、`bun run check:unified-agent-boundary`、`bun run test:runtime:node`，实际运行范围见[实施证据](../plans/unified-agent-refactor-v1-progress.md)和[Node 回归](../../tests/README.md#electron-node-运行时回归)。

总体设计按[V1.3](../plans/unified-agent-refactor-v1.md)实施。当前根 formal/default/CI 调度使用[工作区清单](../../scripts/runtime-workspaces.ts)；新链路不包装旧 Host/Kernel/State，不双写旧数据、不自动 fallback。除 `apps/kite-cli` 历史源码外，其他旧架构模块及其独占测试已删除；保留目录不具有运行依赖闭包，不进入正式产物或默认调度。旧实现与原验证证据通过删除前固定 revision 追溯。各能力完整保真、平台与 §35 最终退役仍须实际证据，静态退出不代表总体完成。

正式命令/CI 中 `bun test` 明确列出的 `*.test/spec.*` 文件必须存在，包含 `--cwd` 解析后的输入；缺失由 [workspace 守卫](../../scripts/check-unified-workspaces.ts)以 `formal-test-file-missing` 拒绝。此检查不把 build 尚未生成的输出当测试输入，不改变运行预算、选择范围或原资格要求。

质量作业、提交 hook 和 pre-release architecture 统一通过该 workspace 守卫执行一次默认源码及正式消费入口的边界检查；独立 `check:unified-agent-boundary`／`check:core-boundary` 仍可诊断。合并结果保留 source-boundary 拒绝、覆盖计数、pending 与未完成发布资格提示，不将源码缺失或计算夹具当作实际运行通过。`tsconfig.typecheck.json` 按清单聚合根项目和各工作区，每份配置独立生效；清单守卫拒绝漏项、重复、越界及额外配置，文件和失败路径验证归[测试体系](../../tests/README.md#类型检查)。

依赖解析只在一次守卫调用内缓存工作区 manifest 和候选文件的存在／类型／实际路径；不缓存跨入口策略的通过结论，不忽略条件导出的任何分支，也不沿越界链接继续寻找替代源码。下一次调用重新读取，包括新增／删除文件、清单修改及目录链接换向；原来源、循环依赖与 CLI 专属例外保持。quality 显式准备 Web 资产，缺失导出仍拒绝；禁用安装脚本只适用于该静态作业，不放宽运行时或发布的原生资产要求。相关[负例与冷安装记录](../../tests/README.md#质量作业冷安装与边界缓存)不表示三平台运行或发布资格。

[执行调度](../../packages/agent/src/execution/resources.ts)只按模型与进程容量分配槽位。Tool、Action 和 Job 不再申请 Runtime、Session 或 Workspace 串行锁。旧的 `resources.serial` 只作兼容读取。文件占用等已知失败作为工具结果交回模型，不能确认副作用时保留结果未知。会话所有权、存储事务和 MCP 凭据更新的协调独立。

单一 Loop 的完整 Model 工具批次沿现有资源并行调度，每项原输入、权限与决策来源独立核实。内置 Files 对同批读取、写入和编辑按[目标路径排序](../../packages/agent/src/runtime/file-call-order.ts)，在申请执行资源前等待同路径前项结算，恢复时已结算项也会释放后继。独立 Worker 结算通知回到宿主，Worker 退出时未派发的文件依赖随批次取消。连续文件调用按就绪顺序准入，只有各权限层都能核实原生目标且无相互依赖时，已获准的独立文件操作才能先于待批项执行。同文件合并编辑以首项代表整批的共同目标，能和其他文件的独立调用互相先行，仍沿用整批审批与逐项结算。共同缺失的目录先等前项结算。非文件调用仍隔开文件段。等待资源时切换模式重新核对当前授权和原物理目标，时间戳不参与调度身份判定。单项编辑以当前精确匹配为准，整文件覆盖仍核模型已见的版本。两者分别执行权限检查。人工／自动拒绝、工具失败、adapter 异常及已保存的 unknown 作为准确 ToolResult 交回下一 Model；单项拒绝只结算该项，unknown 保留对后继效果的限制，已启动调用先完成原结算，不取消整 Run。非法工具返回的快照／序列化失败仍属于adapter结果边界，保守结算原unknown；后续只使用独立纯JSON，不执行返回对象中的getter／toJSON。下一模型可以说明失败与未知，不能重投效果或换工具绕过拒绝；回复 completed 不解决原 unknown。用户明确取消仍停止；原终态保存失败或 authority 损坏不能编造消息继续。Run 收口与 lease release 等待全部已启动调用，真正持久化失败保原错误。显式接续复用非前缀的已结算结果，只有已声明的内部 continuation 可恢复监督，普通未知效果不能自动重放。当前实现与验证归[Agent owner](../../packages/agent/README.md#同一-step-的并行工具批次)及[工具结果决定](../../.agents/notes/implemented/architecture/2026-10-29-tool-results-preserve-agent-loop.md)。

[`ai`](../../packages/ai/README.md)拥有中立模型协议与独立 SDK 适配 leaf；[`agent`](../../packages/agent/README.md)拥有单一 Loop、具名 Store 操作、执行意图/派发/回执、精确取消与显式本地中断。普通扩展只得到受范围限制的调用身份、自有记录和有限 operations，不能写 SQL、owner 或 Runtime 完成事实。Store 是宿主边界，不能作为便利对象传入扩展。Action 不虚构模型 Run，Query 不触发模型、工具或恢复。

HTTP Change 的 `objectId` 读取契约与 Store 事件生产者一致：不透明通知标识上界385字符，覆盖128字符扩展 namespace、分隔符和256字符自有 key，包括点号、斜线和 Unicode。它不解释为路径或执行身份，普通 Store/Session/Command ID 约束不变。Service schema、生成 Client validator 与 OpenAPI 同源；[真实回归](../../apps/service/test/isolated/extension-changes.test.ts)核持久事件逐条抵达、ready 不 ACK、最终原水位 ACK、零 reset 与零额外执行。

SQLite Worker 持有唯一所属连接；业务事实和变化通知同事务。profile/Session 协调锁位于可替换 profile 外，取得 OS 锁后更新 owner generation，正常释放先复查并清空持久 owner。无损 64 位游标与消息顺序不使用 JS Number。未知外部效果不自动重放；失败取消请求不能停止未经授权的对象，真实存储故障只允许对本 owner 已核实句柄执行收缩性停止。

Run 仍活动且真实取消标记已保存时，公开 Run/view、Session 和后台目录由[Store 共用投影](../../packages/agent/src/storage/README.md#当前会话视图)一致返回 `cancelling`。Service 传递这一事实；取消受理与监督停止仍独立。正式 TUI 此时使用原 Run/selection 的公共 follow-up，后继启动继续由原事务与 Runtime 决定。

Store 在原条数与完整 frame 字节上限内投递，容量不足时调用方先等待，关键控制预留与 Worker 公平调度保持；等待后重核 owner/lease，不自动重投未知写入。关闭同步封门并排空此前调用。Operation 唤醒仍最多 64 个活动登记，容量等待使用原绝对期限、准确 abort 和关闭拒绝。具体容量与[验收](../../packages/agent/README.md#同一-step-的并行工具批次)归 Agent owner；生产者等待不代替整个 Runtime 的 RSS 或完整资源门禁。

正常空闲交接使用原 owner 的有限 dispatch 观察，核 Store、instance/generation、准确 Session 并与 acquire/release 共用组阻塞条件。旧空列表与释放之间新接受的本 Session 工作，没有未结算执行时沿同一 generation 继续；已取消工作有限释放后退出，其他 Session 保持原调度。真实 unknown/cold active 不借 accepted 新命令解除，观察不取得 owner 或恢复权。[Store owner](../../packages/agent/src/storage/README.md)与[确定性交接测试](../../packages/agent/test/isolated/execution/owner-handoff.test.ts)负责准确范围。

Shell 归档仅沿宿主持久确认的成功 producer、暂存目录登记和当前归档 attempt 进入派发。其他操作的终态未知不妨碍该文件归档，原未知事实和普通派发门禁保持。桌面冷开仅调度该范围内的待归档工作，继续核 Store、主体、物理 owner、取消及权限。 [归档 owner](../../packages/agent/src/business/output-collection.README.md)

扩展业务人答与工具许可分别接纳。question/plan_review 的请求前 `informationPermission` 保持原文，答后使用当前权限和当前 controlReads 核接纳；只有当前控制 CAS 冲突有限重读同一已存答案，不重建卡、调用模型或固定等待。计划批准不选择工具模式，三模式均人答。工具 owner 另可在 planned、资源前沿原 approval once 发起单次执行确认；准确当前调用与事前封闭步骤可消费原证明，仍独立核硬条件、取消、来源、实际父链和 SQL 唯一消费。未支持的独立权限挑战直接失败，不以第二卡或 checker 等待补足。负责实现与边界见[权限](../../packages/agent/src/permissions/README.md)、[Interaction](../../packages/agent/src/storage/sqlite/interactions/README.md)及[Planning](../../packages/agent/src/business/planning/README.md)。

根与 child 使用同一个 Loop 与执行器，根执行组拥有一个 OS owner/generation；child 配置只能选择固定宿主绑定及父允许的工具。每 Run 的定义与来源封存，后台 operation 保留该绑定 lease 直到真实监督终止。Skills/MCP 内容不授予权限；默认 MCP 连接须在普通持久派发之后，不能在配置解析时提前启动。

自动审批模式下，内置浏览器在打开或明确导航到未获准的网站时要求站点许可。后续操作不进入模型审核或单次人工审批。实际派发仍绑定当前网页和观察代次。Agent 只提供当前代次的被动凭据，Service 区分元素、弹窗、截图和键盘动作，Main 在派发时核对实际目标。窗口保护层失效不改变旧操作结论，后续独立接管按[桌面浏览器边界](../../apps/desktop/docs/browser.md)重新建立保护。

浏览器停止时，只有原子命令在同一 Store、主体、会话、扩展、操作键和父执行下明确记为 `cancelled_before_apply` 且没有执行记录，才可确认它在执行前取消。仅缺少执行记录不能证明已取消。已派发操作仍以原执行终态为准。只读网页快照在写入意图或回执时遇到所属信号的明确取消，返回取消，不将读取误报为未确认输入。写入网页的动作不适用此判断。浏览器脚本执行器停止未确认时继续占用原名额。当前 Runtime 所有脚本名额均因此不可回收时，唤醒并拒绝尚未启动的请求，不释放进程许可，不重放原操作。

Core 为内置 `shell.command@1` 跳过历史描述符中的 `process` 许可，不再维护逐会话 Shell 队列；历史绑定和恢复仍使用原冻结描述符。通用 `processConcurrency` 只约束使用此许可的非 Shell 任务。精确 Job 授权、取消和关闭未知仍按原执行标识核对，不为未知副作用重新派发。权限等待可以复用 Runtime 从 Store 读取的原变更页，收到控制变化后仍按当前原事实核对授权。[执行资源与 Shell](../../packages/agent/src/jobs/README.md)

数字 Shell 续读由扩展宿主在原 Store、会话、主体和操作引用范围内观察。持久变更用于唤醒读端，输出页、结算状态及进程停止证明来自原持久记录。读端等待到期只结算这次读取，Job 生命周期继续由原进程 owner 负责。 [Shell 续读契约](../../packages/agent/src/tools/shell.README.md)

普通 Agent 新建只允许主会话到直接子会话。Core 子模型目录不公布准确内置创建工具，Host 原 Operation 新建入口再核持久来源 Session；静态配置、自定义工具及 Full 不越过此边界。同一次执行先查原受理回执，直接协作者的消息、观察、停止和续作不借新建限制失效；Tool→Job 的普通内部嵌套不是再创建子 Agent。完整行为与回归归[协作 owner](../../packages/agent/src/extensions/task/README.md)。

普通内置创建和同一子会话的空闲续作不经过子任务槽，直接到原载体的 Run 启动入口，启动回执以该 Run 的持久证据为准。活动续作的消息引导绑定原 Run。若受理前原 Run 刚正常结束，原载体成功结算且仍是最新工作，可由同一子会话的新轮承接。可信宿主的独立预约、模型和工具资源调度、审批及未知效果恢复沿各自入口。Desktop 依真实接纳记录关联父续轮，用户从原子任务行读取原指令和结果。

可信 runless Action/Tool 的 child 仍核宿主精确角色、模型与实际父工具上限。MCP 空目录只有在真实无 Run 祖先、原 Command/准备摘要和 child carrier/manifest 闭合时，才保存 `parentRunId:null` 血缘供后代验证；它不生成 source read-set、连接或凭据许可。省略真实父 Run 不能制造这种血缘，非空来源与篡改证明继续拒绝。装配与准确拒绝证据归[Service owner](../../apps/service/README.md)。

长期执行不设主 Run 总期限、累计用量、来源数量或隐式 Shell 总超时。暂时性模型故障只在已确认关闭的原失败之后重连。现有 `maxAttempts:null` 表示无本地次数上限，`attempt` 与 `previousExecutionId` 保留实际计数及原失败前驱。每次暂时性传输失败结算后，[Runtime](../../packages/agent/src/model-attempt.ts) 在原取消域内等待 5 秒再派发。显式冷恢复保留计数，已准备的原尝试按原身份接管，旧有限上界和空回复的有限重试记录继续可读。Service 通过既有授权观察字段提供 Model 重试是否已派发的证据。Desktop 根据派发事实在原轮次追加一条重连记录。失败原因仅来自已确认的实际失败。AI 提供有限错误分类，Execution 保存脱敏枚举，Desktop 将其映射为原 Turn 内的易读原因和建议。原日志、地址及错误对象留在诊断边界内。新子 Run 无固定总时限。完整纯文本的 Provider 长度分段继续同一 Run，截断工具批次不派发，截断摘要不发布。默认 Service 在原 Loop 安全边界进行可重复自动压缩，已知失败不永久关闭后续压缩；存储／来源／取消／unknown 不由重试机制放宽。实现与验证归[Agent](../../packages/agent/README.md)、[AI](../../packages/ai/README.md)和[Desktop](../../apps/desktop/docs/input-and-startup.md#普通客户端与测试诊断)。

恢复交接后、重新进入循环前已确认取消时，[Runtime](../../packages/agent/src/runtime/recovery.ts)只为已核验检查点中派发未结的原工具调用写入结果未知的配对消息，沿用原 owner 及执行 ID。未派发调用由原停止事务结算，子任务按各自记录收尾。[并发恢复与取消](../../packages/agent/test/isolated/recovery/run-resume-group-runtime.test.ts)

[历史恢复取证](../../packages/agent/src/storage/sqlite/recovery/README.md)只在同一次合并读取返回的工具历史与停止批次之间复用同一模型执行的完整输出。分开读取的 Store 各自取证，写事务仍核对原绑定和当前效果。

原 Run 的冷恢复将持久意图、可替换 Model 尝试、已确认结果与进程监督分开。纯 Model 无派生效果时可关闭旧 running/failed 尝试并重试；自动压缩在发布前中断时，原窗口接续跳过一次自动摘要，沿用上个已发布点或原窗口。选入新内容可重新触发压缩。恢复工具批次时按原调用结算，新响应按当前依赖和资源独立调度。已知原窗口超限且对应减量摘要未发布时以原超限结束。所选父子树在同一 root lease 下准备全部绑定并原子交接，只有提前封存的可信 Tool continuation 可接回原操作；普通外部未知效果仍需核实。原 ID、结果、审批、子期限与失败序列事实保持，失败序列不再作为 Run 取消条件。正常 Store 事务以闭合增量迁移维护恢复证明，首次冷读只核前沿/增量和必要来源；同格式恢复资产进入包内构建并校验身份。当前 Store 为 formatMajor 1，已有 Profile 的本轮 schemaChecksum 在打开 SQLite 前核验，数据库完整 schema/checksum 仍独立校验；历史 major 1 旧结构不能借相同编号通过，不迁移或清空原库；公开 HTTP 保持 `/v1`。协议、真实强杀与成本边界归[恢复 owner](../../packages/agent/src/storage/sqlite/run-resume.README.md)。

扩展完成条件可沿原必要条件等待准确Job receipt的接纳，包括Job已终态、原显式纳入尚未被原Run消费的阶段。nested Tool登记与Runtime／Store等待均核实际有界父链、Store／Session／root work、namespace、不可变记录revision与当前selection，不猜当前active Run、不借终态抢先派发模型。自定义业务记录不进入Task默认operation_result自动消费；原change cursor／取消／期限继续负责等待。Browser实际人工继续复用此接缝，准确实现与受控边界归[Browser owner](../../packages/agent/src/tools/browser/README.md#异步人工交接候选未发布)，不新增工具或协议版本。

同工具、相同 JSON 参数的失败序列仅作为原事实跨完成检查与安全接续保留，不再在五次后主动取消 Run；计数不是执行许可或资源配额。原计数读取接受非负安全整数，超过五次的当前封存值不能误判为恢复损坏。Core 确认未派发且因上下文／能力刷新退回的调用继续只等待重新决策；扩展自报的详情不能取得该豁免。热执行与恢复均使用准确 Core dispatch 事实，不重放原工具。真实 SIGKILL 回归在七次失败后接续，准确新增一次失败并由模型正常说明结束；旧 legacy checkpoint 兼容与出处核验保留。当前 owner 与历史部分替代范围见[Agent owner](../../packages/agent/README.md)及[工具结果决定](../../.agents/notes/implemented/architecture/2026-10-29-tool-results-preserve-agent-loop.md)。

桌面端默认主任务的[项目技能发现](../../apps/service/src/configuration/create-run-binding.ts)允许在主动搜索、诊断和按 ID 加载时核实本轮新增的项目目录。原有配置和当前配置的 ID 与路径都受保护。这些读取不追加入选快照，不改变系统消息、工具定义或继承与恢复的范围。

单次 Skill 选择属于原 `run.start/input.follow_up` Command，不属于 daemon 启动状态。HTTP/Client 只传递有限数组并核 `run_skill_selection`；该能力来自 Runtime 的显式 resolver 支持声明。Core 保持请求摘要与幂等，只由 Service 解析当前可信目录。子配置继承真实父 Run 封存的准确配置 ID，名称不重新匹配，缺失父 marker 或目录项拒绝；Runtime 沿同原 Store/Session/rootWork 的有限实际执行链提供最近父 Run，不猜当前活动 Run。Skill 选择不增加工具、可信 root 或权限，冷历史与原回执只读不重新装配。 无祖先 Run 的 Action 在原派发 scope 捕获实际静态宿主绑定；后代仍按这个集合和原权限限制，不能回退到后来每 Run 配置中的更大工具目录。

可信 child fresh resolver 使用 Store 中的实际 Workspace 与父 Step 范围；父子权限为准确调用的交集，Ask 与 Review 同时适用时必须保留两份实际 proof。新 child 与 Root 都无默认总期限。原来已有期限时，timer 与 SQL 最后派发核同一依据。期限信号独立于在途取消写入停止 Runtime 的本地工作，最终 Run 结算仍等待准确取消与作用域核验。attached 取消、已激活独立 child 与 detached Job 的域分别核实，迟到事实不授权新工作。原 operation key 的历史查回不重新装配或恢复执行。

[Task](../../packages/agent/src/extensions/task/README.md) 的目录按真实 carrier/Operation Command 查询有界摘要，固定 Decimal64 上界与每页最多 200 项，不拉取正文、不重新 ensure。精确 interrupt 在最终事务核原 Store、主体、直接 child、carrier 和当前 targetRunId，不能因旧 Run 结束就转向后来新 Run。wait-any 使用持久变化唤醒与真实目标事实，已存在审批或准确 child ancestry 下的卡片也可早醒；普通 operation wait 继续等待终态。

首次激活前已取消的稳定 child 只有在 Store 证明原 carrier 从未派发、原 `child.start` 已准确拒绝且 Session 没有真实前驱 Run 时，才由显式 `follow_up_agent` 创建新 carrier 和真实首次 `child.start`。私有证明随新命令封存，activation、邮件采用、冷恢复及跨层读取共用核验；原取消、Session 创建血缘与普通 Run 后继合同不改写。同工作原委派只作已取消背景，新指令优先；换工作不继承旧指令或邮件，旧 queued 引导不恢复。已派发、unknown、缺失或不符的来源不获新资格，不以空 Run 绑定绕过恢复门禁。准确机制与验证入口归 [Store owner](../../packages/agent/src/storage/README.md#子-agent-的首次激活复用)与 [Task owner](../../packages/agent/src/extensions/task/README.md#后台工作消息和引导)。

QueueOnly 邮件以原 `agent.message` Command 和 sender Execution scope 的完整私有 Artifact 保存，sender 的实际成功结算与接收资格同事务提交；失败、取消、未知或未确认不形成成功邮件。idle send 零 Run/Model，普通后来人类工作不自动采用。显式 child follow-up 的原 ensure 事务封存邮件 seq 与成功 sender completed cursor 双上界，原 key 重试不能扩大集合；每页 50 封的实际接收最终核目标 Run/selection、carrier、主体、原 Store 和 stop/delete。邮件原未绑定 intent 不改写为新 targetRunId，保存准确 receivedRunId/selection；下一 Model 只按真实 receivedMessage/source proof 完整展开。Rewind 资格属于准确目标 Session selection，根选择变化不伪称 child 选择也改变。普通 child completion 将有限订阅与 idle 自动授权分开保存；同一父会话 active 接纳沿原活动 Run 权限，idle 续轮核对派发许可。历史及显式策略仍可在交付时复核授权。nested 与 follow-up 保原 child deadline，report 不递归授权；冷缺绑定 needs_review/零 Provider。报告按准确结果键在同一事务选最终 Run、创建独立 Source、consume receipt 和 ack，多个完成可进入同一 R，不要求每个 report 都是 R.origin。提交后返回丢失只查回原 Run/Source。旧 Task 工具与显式 after_turn 执行入口已删除，仅接受当前 agent_completion 邮箱订阅。

普通输入直接由原公共 Command 进入当前主 Agent；不生成独立 raw/归属决定/处理轮，也不按正文自动暂停、继续或改选工作。steer 在准确活动 Run 的安全边界应用，队列等准确前驱结束，新轮次使用当前显式模型配置。旧记录与明确控制只保兼容，旧 processing 恢复在 scope/恢复校验后且加载配置前拒绝。准确取消、停止、root stop、Rewind、unknown 和 fence 仍有效，具体归[输入 owner](../../packages/agent/src/storage/sqlite/inputs/README.md)。

用户输入与 Agent 通信由 Runtime 同一串行接收入口汇合，仍分别保留独立用户指令与低信任 inbox 的来源和权限语义。新 `agent_completion` 将原唯一结果 Command 封存为 typed 邮箱项，经现有邮箱查询／接收／水位去重。原 Source、准入回执和父续 Run origin 保持，不另建队列或复制正文。活动轮接纳与 idle 续跑共用该收件入口。空闲续跑等原父轮和有准确续作关系的相关直属派发结算，再接纳合格结果。公开回执按实际接纳证明投影成员，桌面以原 Source 在实际自动续轮开场显示一条通知。续跑仍核原配置、准确报告许可和用户队列优先。批次待接纳计数与等待状态沿同一次结果接纳封存。旧快照和非 Agent Job 沿原协议。具体事务与兼容边界归 [Store owner](../../packages/agent/src/storage/README.md#统一消息接收)。

根会话的空闲自动汇总在报告接纳事务内，按同一选区最新已应用的用户首消息封存用户 Turn ID。原派发、报告执行段和用户 Turn 分别保留身份，Store 经可选的 `Run.conversationTurnId` 与 `Message.agentResult.conversationTurnId` 投影同一份已核实归属。客户端沿实际时间接续该轮。Native 可先从已核实的汇总 Run 得知应收起哪一轮的复制行，通知和汇总正文仍由原历史读取接管。这个只读关系不参与模型输入、派发准入、取消或恢复授权。 [服务协议](../../apps/service/README.md#终端展示的新增只读字段)

普通收件的公开 `Message.agentMessage` 由 Runtime 核原邮箱回执、发送 Tool／主体／父子关系、接收 Message／Run／selection 和原 Artifact 后只读投影；system 展示携真实发送者及完整正文，未核实来源或正文明确不可读。Service／Client 同源 schema 只交付这些展示事实，Native 复用原过程和 MessageItem，保原 Run 分组，不创建额外输入、Source、轮次或授权。物理内部占位和模型上下文的低信任装配保持独立，邮件内容不能取得用户或工具执行身份。

首输入的本地标题兜底独立于业务准入。可信宿主在 public/raw 耐久保存后、解释修订捕获前，通过受限 metadata 接点复用标题模块的 rename CAS；它不成为新的业务生命周期、事件总线或执行许可，解释轮仍零业务 Action。原输入、初始控制、空历史、保留的注册锚点和手动改名均须可核。后续标题 AI 只沿准确 public/raw/decision/business 链，在实际业务正常完成前执行；元数据失败不改变原输入的业务结果。当前负责入口归[Agent](../../packages/agent/README.md)与[Service](../../apps/service/README.md)。

所属根当前 applied 权限模式通过持久 `permission.mode` revision 交给直接子 Agent 策略、待审批/审核与资源等待、最终 SQL 派发；收紧和放宽均在原准确动作上重新判断，不共享兄弟/新轮批准，不因 Full 解除工具硬上限和主会话 Planning 约束；只读子角色的 Shell 继承普通权限，角色任务指导不另成禁写保证。旧卡片追加失效事实而停用，原请求/答案保留；on* 通知不是可靠唤醒依据。当前权限读取失败阻挡新效果。协议与实际强杀/模式竞争证据归[授权契约](authorization.md#v13-授权与历史记录)及[权限 owner](../../packages/agent/src/permissions/README.md)。

可信 `readStepCapabilities` 在安全 Step 只选择缓存定义，Model 的实际工具版本与非秘密目录事实独立保存。旧未派发调用在目录变化后失效，下一模型请求同时更新 schema；已派发任务保留原 scope 和 lease。新版本 Tool 的自有 namespace 从准确成功 Model 的实际请求/绑定与原工作身份核实，不能靠调用者声明或替换旧 Run manifest 获得；真正执行仍走独立权限和最终派发事务。

Agent Browser 沿原 Tool／browser.session Job／Query／Action 保持所属Session与未知操作合同。原生所有权按平台由Linux PID namespace或macOS独占launchd coalition提供；Native侧栏只观察最新帧，切会话不取消Job。平台、资产、预算、准确停止及本轮真实证据归[Browser owner](../../packages/agent/src/tools/browser/README.md)，不改变公开API或Tool版本，也不把手动网页标签变成Agent执行权。

Native 网页条件等待沿原浏览器 Tool、Action 和页面 Job 保持执行。页面变化仅提示宿主重新观察，不能创建新轮次、扩大授权、重放输入或替用户确认。等待条件、截止与停止归 [Browser](../../packages/agent/src/tools/browser/README.md) 和 [Service](../../apps/service/README.md#受管-browser-默认装配)。

Native 结构化 Browser 的进程槽归实际页面 Job，模型操作沿活动 Run 保管观察与元素身份。固定地址观察批次经原 Tool Host 依序派发，具备导航能力，使用原导航约束且只恢复已封存的工具目录。准确任务页的网址和导航代次用于核对快照及截图，并作为下一项导航的内部输入，由 Main 在实际派发前核对。相同租约内经配对确认未派发的页面变化可以结束批次，原子操作回执仍照常记录。任务终态沿 `browser.session` Job 释放控制。macOS Desktop 的导航和观察代码批次另以 `browser.code_session` Job 保管代码 worker 和它的进程槽。两种批次共用准确页面准入、租约和原操作回执，代码允许派发的方法由宿主校验。

MCP 的 resources/prompts、live-only `mcp.catalogue.refresh` 均是普通 Tool/Action，绑定准确原 connection Job/key/configDigest/generation，read/get 再核成功目录 Execution 与 descriptor digest。刷新不冷连接、不变更原 connection 记录；新 schema 在下一安全 Step 生效。HTTP 凭据在首个目录请求发送前被拒绝时，可按传输提供的未发送证明结算为明确失败。已经派发的请求和独立 Tool 调用仍遵循原有结果边界。runless 调用从真实 Session/Workspace 核当前 selected-server 后才委托外部权限，宽权限不能跳过来源范围。独立 `builtin.mcp.management` 的 `mcp.servers` Query 与 `mcp.server.select` Action 只管理 trusted programmatic registry 的选择；真实六字段 read-set/Workspace identity 与 HostMutation 保原未知回执。默认原始来源、项目批准与认证绑定按[来源提案](../../.agents/notes/proposed/architecture/2026-10-03-scoped-default-mcp-sources.md)继续实施，OAuth原认证合同归[认证边界](mcp-authentication.md)，Native完整设置由[Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-mcp-完整设置)维护；完整浏览器/vault和平台资格仍按实际验收核对。

公开 HTTP DTO 的来源为[Service schema](../../apps/service/src/http/schema/index.ts)，生成到 Client 目录与 OpenAPI；领域/SQL记录通过明确投影连接，不能直接成为 renderer 契约。桌面轮次文件卡和会话摘要使用默认输出列表，省略可选的路径分组键和原 Artifact SHA-256。预览仍沿原 Store、Session 和准确交付记录定位。正式客户端切换完成前，HTTP/Client 的交付只覆盖证据记录的切片。新的连接必须核对启动前选择的目标与必需接口，Store 写身份仍在各自事务内核对。

完整后台目录沿公开 `BackgroundExecutionPage` 投影原主体根会话树与准确来源 Command；当前 Store 用于准入与快照，Execution／Command／Run 保持原 origin。旧来源只在原 root creator 已证明恢复的根内接纳，真实 source／root-work 与不可变 child-start／carrier／Workspace 血缘在分页前核实；多次恢复保期间各原 Store。私有 input/result/configuration 不进入 DTO。固定 Execution 分配上界与同一 Store change cursor，跨页变化整份重读，有限 `getView` 不承担完整目录。原父 Run 从实际执行父链定位，准确 child Run 从原 child-start Command 定位，不能改投当前 active Run。

Native 会话窗口共享当前 Profile 的配套 Service。每个 Root 的主帧、窗口、可信 renderer URL 和读取观察独立核实。目录操作绑定已核实的 Store、Workspace 和根 Session。同一来源的会话操作在 Main 共享原意图和待确认门禁，关闭窗口只注销所属观察，存活窗口按原命令查询。布局是 Main 的本机显示偏好。Markdown 剪贴板写入只沿目标的公开对话读取，在正文与范围核实后由可信 Main 执行。详见[桌面会话管理](../../apps/desktop/docs/planning-and-settings.md#native-会话管理与分支)。

会话首屏输出文件投影仅携带源身份、已核实的卡片元数据和分页位置。SQLite 用已认证主体在消息窗口的同一水位读取。Main 按选中范围及文件展示观察管理缓存，原件范围、当前准入和文件操作仍由原调用路径在实际使用时核对。 [桌面读取](../../apps/desktop/docs/conversation.md#大会话首次构建)

Native 全局总览的[后台 Main](../../apps/desktop/electron/background.ts)登记完整公开观察，独立于选中会话；有限 IPC 只指定已观察原执行。停止前 fresh 核同原身份／代次／状态，内部 [caller prepare](../../apps/desktop/electron/caller-journal.ts)只为准确 `execution.cancel` 保存实际后代 Session、根、原主体和 Workspace，普通选中根门禁及冷 GET-only 合同保持。完整原输出复用固定 H，子日志核原载体和固定消息上界／完整 ModelOutput。close/reset只释放 GET，原 Task/Run/Job 的业务状态由 Service/Core 决定；当前源 Store与恢复为新Store的兼容范围分别按[owner](../../apps/desktop/docs/background.md#native-跨会话后台总览)和[实施进度](../plans/unified-agent-refactor-v1-progress.md)核验。

TUI 当前 Session 的[后台 reader](../../packages/ui/src/tui/executions.ts)分别封存当前准入 Store 与快照中原 Job 的 origin/definition/version；恢复历史可读但停止资格仍要求当前出处。完整 child 正文沿实际 carrier/父链及原 Message/Model Execution/Run 证明出处，公共 snapshot 表示当前 Store，封存阅读不借来源 Run 后来的状态改写结果。发布前复核原身份、Model revision 与 child selection；关闭或切选择只释放所属 GET。正式 CLI host 接真实 getRun，公共 API/SQL/Artifact 合同未改变；当前消费者范围及实际恢复证据归[TUI owner](../../packages/ui/src/tui/README.md)和[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-tui-后台任务完整读取)，不代替完整平台/维护或阶段退出。

Native 项目技能摘要由配对 Service 根据当前 Store 的已登记工作区读取，适用于插件页和会话引用候选。配对身份只取自服务启动配置。目录读取沿用当前根目录和技能来源校验，独立于会话执行授权，不写入信任记录。显式撤销、外部读取范围变化和外部权限管理仍按[权限管理](../../apps/service/src/permission-management.ts)核验。非配对服务仍要求有效工作区授权。项目技能管理由 [Native Main](../../apps/desktop/electron/caller/project-skill.ts) 核实工作区登记、配置和目录身份。渲染端不能指定文件路径。修改复用工作区配置写入，删除仅在用户确认和登记移除回执核实后将匹配的技能目录移入系统废纸篓。

Native 全局 Skills 目录经 [Main 的有限 reader](../../apps/desktop/electron/skill-catalogue-reads.ts)和公开 `UserSkillCataloguePage`。Main 固定实际attach generation与Store，不接收Session／Workspace或执行authority，open立即登记所属取消域，不排在另一个刷新之后；原 read ID 的 close/next 不能重绑或关闭后复活读取。Main 保留原 revision/cursor，每页 128KiB，renderer 复用公共闭合 verifier 并在穷尽全部页后发布，没有累计条目截断。有限 source 仅为配置位置分类，目录不传路径、正文或授权；独立 `user_skill_document` 预览只接受Store、技能、正文版本和目录revision，沿同一可信用户来源返回最多1MiB UTF-8正文，不接受路径或资源。Main固定实际attach generation／Store并以独立read ID取消，关闭、替换及迟到不影响继任读取；Client和Renderer均核闭合身份。缺执行依赖可供人阅读说明，原模型加载与资源读取门禁保持，正文不进入模型或执行链；目录和页面关闭不创建 Run、改变 SSE 水位或提交业务取消。本地技能由 Native Main 通过目录选择器取得用户选定的目录，在固定用户根内发布。打开、定位与卸载只接收用户安装项 ID 和已读正文版本。Main 核对固定根内的真实目标后，按操作将 `SKILL.md` 交给默认应用、在文件管理器中显示，或将技能目录移入系统废纸篓或回收站。内置技能没有该准入身份。安装和卸载结果通过同源目录重读确认，后续任务使用 Service 的真实技能绑定。实际交付与平台证据归 [Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-skills-只读目录)。

用户级技能开关由配对 Desktop 私有请求绑定实际 Store、完整用户目录 revision 和技能 ID，在 Service 的同一用户配置内写入。包内技能与 MCP 的开关绑定当前受管安装记录，按原 SQLite 发布事务核对。开关改变工作区和新任务可选择的组件，权限与执行校验仍由原各 owner 决定。实现归 [用户目录](../../apps/service/README.md#同源-skill-知识目录)与 [受管来源](../../apps/service/README.md#agent-plugins-受管来源)。

[技能目录](../../apps/service/src/skill-catalogue.ts)按当前宿主能力、用户工具选择和适用的项目限制判断技能依赖是否满足。桌面端的[引用搜索和发送前复核](../../apps/desktop/electron/caller/references.ts)只接受已启用且可用的技能。引用不授予网页或电脑控制权限。

[本实例生命周期](../../packages/agent/src/lifecycle.README.md)以同步真实 busy 检查与封门实现 if_idle；status 采样不授权稍后的关闭。已受理准备、owner 接管、后台 operation 和未完成 cleanup 参与同一边界，重复关闭共用完成 Promise。只收束本实例真实拥有的工作，不因保存 command ID 就取消另一 Service 已接管的命令。普通 GET 不算执行 busy，但最终 Store 关闭等待原读取资源排空；Service 的窄 beforeResourceClose 回调先封最后业务资源入口再排空。未确认停止或清理失败保留原资源、profile 锁及诊断 HTTP，状态为 drain_failed，不伪造 completed。

长期运行与改动规范：累计已完成的会话、执行、消息和已关闭资源不能成为正常 Loop 的准入配额；同时活跃资源、单页、单批和实际未知结果可以有明确界限。正常竞争通过可取消的背压、分页或流式读取恢复进展，不能把部分扫描当全集，不能盲目重放已提交或未知效果。新功能、重构与升级必须核获取→等待→释放顺序，不新增全局锁来掩盖拥塞；短SQL事务和内部互斥不得跨 await 等待模型、用户或子资源，不持父许可等待获取子许可，清理不能互相等待。Session/Profile的OS所有权和执行permit按原实际寿命持有，不能以避免等待为由提前归还；确需同步时用运行证据核顺序、取消、关闭、异常释放和无循环等待。确认结束的热对象、许可和原生句柄及时回收，未知仍保准确 owner/generation 和证明。验收覆盖累计千次 child/reviewer、超过连接旧配额的完整关闭/重连、产物饱和恢复、精确取消、崩溃恢复和任务完成后的零新派发；加速回归不能代数天数周 soak。当前负责实现与证据归[Agent](../../packages/agent/README.md)、[Store](../../packages/agent/src/storage/README.md)、[MCP](../../packages/agent/src/mcp/README.md)和[Artifact](../../packages/agent/src/artifacts/README.md)。

独立 Native `/v1/lifecycle` 与 `/v1/lifecycle/shutdown` 用 lifecycleVersion 和原 profile/instance 核对目标，业务 API 不兼容或 Store 不可用不阻断有限诊断。无 Origin 的 bearer 请求才可进入，Browser gateway 不暴露；202 仅为受理，成功资源关闭及所属进程退出另行确认。公共 Lifecycle Client 丢回复后只查询原实例，不自动重发或改绑。成功 HTTP 关闭明确结束 runner 自己的父管道读取；普通网络退出仍不等于父死亡。理由见[原子关闭决定](../../.agents/notes/implemented/architecture/2026-10-02-atomic-service-shutdown.md)；正式 daemon 目标发现与 CLI 切换尚未由此完成。

MCP 的完整 schema 编译及参数／结果校验继续由所属 Worker 负责。Worker 使用确切声明的受支持方言，未知方言不发布工具目录。取消和关闭须核真实退出，计算缓存不缓存授权，不授效果重放。Workflow 编译 Worker 已随执行能力退役。Files 与 Artifact 的完整读取、分片摘要、原 size/hash/scope 和发布 CAS 保持。

[`client`](../../packages/client/README.md)只依赖生成 schema 和网络能力；[`ui`](../../packages/ui/README.md)消费公开投影、React 与便携展示控件，不知道参考扩展业务。SSE 的 ready/heartbeat 不推进 cursor；变化应用成功后确认，过滤范围的 checkpoint 只来自一致页。快照页不代表全局事件应用成功，切换 scope 需要相应水位。reset 后先冻结原 Store 的全局集合基线，再完整重读所需事实；SDK `startAfter` 仅设置重开 scan 起点，保留原 ACK，不将单对象 snapshotCursor 冒充全局应用。validated `onReady` 可确认流准入并等待应用准备，仍不 ACK；正常 EOF 且 ACK 尚未到达重读基线时沿原起点重开。原 Store 改变、读取失败或未完成时不解除对应写门禁，也不重发业务意图。

受管 Agent Browser 的命令行依赖与对应平台包由同一版本约束，应用内脚本和原生程序的授权入口保持独立。受管 Agent Browser 沿 [Service 默认装配](../../apps/service/README.md#受管-browser-默认装配) → [Agent Browser Extension／Controller](../../packages/agent/src/tools/browser/README.md) → 原 `browser.session` Job 与进程监督，Native 沿既有 Extension Query／Action 和 Main 已核实 scope 观察／操作。兼容独立浏览器由原进程 owner 管理；Native 普通页候选由 Main 持有同一 WebContentsView，只有经准确许可取得的租约才能自动化。两条路径不新增模型 Loop、Core 业务表或 renderer 控制旁路。`browser.view` 只读且不启动资源；网页、renderer、工具参数不能提供 Session authority、原生路径、CDP 或登录状态文件。宿主禁用是权限硬上限，Full 模式和 JSONC 不能解除。

Windows x64 和 macOS 桌面端只公开 `browser_execute`，脚本中的页面操作沿原 Tool／Job／Main 页面授权执行。模型只持有任务范围内的页面、当前元素或截图引用，授权仍由准确 Run、Page、代次、控制权和原结果链核验。已确认释放的页面凭原 Main 身份重新绑定；同址页互不替代。首次导航效果未知时，只有原清理与页身份均核实才可取得新只读观察。已派发效果未知与取消分别保留。正式 PNG 沿原 Artifact／modelImages 通道交付。维护细节和资格见 [Browser owner](../../packages/agent/src/tools/browser/README.md) 与 [Desktop owner](../../apps/desktop/docs/browser.md#统一浏览器入口候选2026-10-28)。

[桌面脚本接口](../../packages/agent/src/tools/browser/executor/script-browser.ts)经内部结构化操作访问[已绑定文档](../../apps/service/src/browser-script/page-driver.ts)。子框架读取、控件检查、等待、受限无障碍检查、工具声明发现、下载等待及 PDF 均属读取，不计入已发送输入。截图比较使用本次执行的图像，裁剪、标注、差异遮罩、整页和压缩图不产生指针权限。子框架输入、多文件上传、单页调度、独立窗口、网站工具调用和取消分别按实际效果检查，单次确认后按实际派发记账。网站工具调用要求新页单独启用和逐次确认，结果与取消只接受原控制中的短期句柄。文件路径、交付原字节和原生对象留在相应宿主，脚本只收元数据。[电脑操控方法](../../packages/agent/src/tools/browser/executor/computer-methods.ts)只开放两个平台各自可用的受限接口，原生命令、窗口变更的逐次审核和对象身份由宿主负责。新增操作不改变公开工具版本、历史恢复或执行核心依赖。 [临时流程](../../packages/agent/src/tools/browser/script-flows.ts)复用既有子操作，不持久化字段值或授权。主动关页需要 Main 返回原实例销毁证据。[本次电脑操作记录](../../packages/agent/src/tools/computer-trace.ts)按脚本隔离，导出由原执行发布。独立测试页不注册到模型工具或普通客户端。

同源子页面的回执等待只组合已有的原文档观察与可取消等待。Windows 已核实编辑后的表单按钮由[本机表单模块](../../packages/agent/src/tools/windows-computer-form.ts)在同一轮次和窗口内短时防重，记录留在进程内，不作为授权凭据或业务成功证明。

[批次执行](../../packages/agent/src/tools/browser/script-batch.ts)复用执行记录、单页操作、验证和取消链。读写进度按会话保存，仅宿主持有记录修订号和去重摘要。并发读取不创建新控制租约，不向解释器暴露主进程身份或原生能力。

[共用批次记录](../../packages/agent/src/tools/batch-journal.ts)只依赖执行上下文提供的会话记录和取消信号，不进入执行循环。浏览器继续使用原 browser-code 记录，桌面通过 builtin.shell 注册独立的 computer-batch 记录。修订号条件写入、提交前预留、回执摘要、只读复查和分段汇总共用实现，平台授权与原生引用仍由各自宿主持有。

电脑按钮的原生送达、同窗口观察和业务结果分别记录。Host 只将已核实实例的关联信息交给界面。只有相同 Run、应用和窗口实例下，独立完整只读观察开始于原按钮操作结算之后才可标记后续复查。旧记录缺少可信请求顺序时不推断，禁止混用不同时间来源。

对正常释放且显式选中的保留标签，Main 私有通道按准确 Store、Session、pageId、incarnation 读取当前网址与标题。此次读取无页面控制权，Service 只刷新该身份的候选描述，再以新核实的网址提交原 existing-only 准入。Main 继续在授权与取得租约时核对实际页面，随后执行新快照。授权期间再次变址时，只有配对的未派发回执和预约清理均已确认，才可按原身份重读并在确有变址时再准入一次。按网址普通打开和先前结果未知的恢复继续使用各自的原约束。

在受控 Native 标签，Main [按网页分派对话框](../../apps/desktop/electron/browser/page-dialogs.ts)，沿当前页面、租约、导航代次和单次 `dialogRef` 作答。手动页保留 Electron 的原处理器。脚本收到 `dialogOpened` 时先交付该事实，不对暂停的页面追加快照或继续批量填表。[输入操作](../../apps/service/src/browser-script/input-dialog.ts)等待原始输入回执，允许对当前弹框作出明确选择。响应丢失不得重放，未答的原生回调在撤权时只允许取消。仅在原框拒绝事件和原页面身份都确认后，Main 才给出 `dismissedDialogRef`，服务核对未答的引用，并继续等待原通道释放。此路径不产生新的页面授权，也不提供代填口令或确认第三方账号授权的能力。

桌面浏览器复用上述原子操作和租约。在[沙箱解释器](../../packages/agent/src/tools/browser/executor/script-browser.ts)中打包开发依赖 `@babel/parser` 以识别作用域和末尾表达式。普通构建的执行器不包含此解析器。[Service 驱动](../../apps/service/src/browser-script/page-driver.ts)直接使用 Main 私有页面通道，脚本不可传入调试命令、执行目标或页面代码。私有 `cdp` 请求可附带 `expectedNavigation`，[Main](../../apps/desktop/electron/browser-page-host.ts)在异步预检结束与实际派发之间核对导航代次。若前一部分输入已经派发，后续拒绝不能消除其效果未知状态。普通客户端继续沿原有驱动和工具目录执行。

桌面端的 [browser.execute](../../packages/agent/src/tools/browser/execute.ts) 使用私有回执 `details.browserTask` 表示任务标识、原页实例标识及 `active`、`handoff`、`finish`、`ended` 四种状态。仅在取得页面控制后产生。成功和失败回执的 `confirmedInputs` 只汇总本次调用由宿主确认已派发的输入动作名，排除无变化的勾选，不包含参数，不能证明业务成功。脚本返回值保留在 `value` 内。遇到验证或回跳异常时，执行器阻止该页输入和截图。成功返回且没有待核实的已列标签时按相同路径交还，确认失败不得标记为已交还。列出的候选不授予访问其他标签的权限。桌面[消息事实](../../apps/desktop/electron/tool-message-fact.ts)核实原始执行与成功交还记录，排除脚本返回值和页面文本。脚本在确认释放后发生错误时，需同时有宿主的 `releaseConfirmed` 和成功交还记录才保留终态，错误与未知效果不会被覆盖。`ended` 表示批量条件未满足、对话框未响应或新窗口被拦截后结束。没有任务且已确认操作列表为空的脚本只标记为未接手网页，不能决定新卡的位置，失败仍按原行显示。[会话展示](../../packages/ui/src/desktop/browser-task-groups.ts)始终按轮次区分卡片。`handoff` 允许用户手动处理，只有所属轮次仍在进行且保留原页时显示等待。本轮结束、唯一待处理原页被关闭或最后一个已交还的标签被关闭时立即显示「已结束」。`handoffPage` 只在已核实的 `handoff` 回执中引用本任务 `pages` 内的唯一待处理原页。它只用于用户点击卡片后的定位，不向脚本返回或授予控制。仅清理仍持有的网页不能证明任务成功，只有核实 `finish` 才能显示「已完成」。页面跳转或用户操作不会自行唤起模型。新一轮使用同一原网页的操作也会进入本轮新卡。同一轮的连续任务共用一张卡，原有接手和交还回执保持独立。网页任务已交还且中间出现引导、正文或其他工具时，新的网页任务另行分组。无关引导不改变控制和等待状态。[交还检查](../../packages/agent/src/tools/browser/script-handoff.ts)仅以本次决策可见、交还后已应用的用户继续指令允许重新观察最近交还的一组原页。展示标识不提供授权或页面访问，恢复仍通过新任务精确绑定、当前观察和原控制校验。日常客户端未改用脚本装配，工具和协议版本保持原值。

Native浏览器的navigate／url／title沿原transport改由Main-owned driver处理：真实WebContents是页面状态与导航权威，Service用原nativeResult互斥／inflight／取消和闭合六字段回执核对原lease、pageId、incarnation及navigation。Main只派发一次原始Page.navigate并等本次主框架真实就绪；原观察门禁仍拒跨文档，派发前拒绝与派发后unknown分别保存。Native capture metadata也共用Main事实，回调留在可信Host。现有Rust语义读取、独立浏览器、统一Browser API、Agent Loop和审批豁免保持；没有添加新的公开工具或提升协议版本。源合同、理由与实际资格归上述Browser／Service／Desktop owner。

Native网页注释只在已解码、身份绑定的冻结帧上做本地历史上下文选择，不隐式handoff，不把静态ref当作当前Runtime事实或操作授权。私有草稿保存原prompt与有界annotation metadata，像素归原image owner；公开输入仍使用既有content＋images，由共享纯投影和Main原草稿proof／CAS核对，不新增Core或Tool协议。unknown保留原申请，确认只消费准确版本；临时图片身份冷重开不可复用。具体实现和限制归[Desktop owner](../../apps/desktop/docs/conversation.md#agent-浏览器观察与人工操作)。

`browser.open` 通过原 operations.ensure 绑定准确 key／URL 和 Job 申请；其余 Tool／人工 Action 先保存准确输入摘要的 pending 意图，再派发。已完成同 key 可重读，遗留 pending、输入冲突、发送后丢回应／取消／超时不能重放或换 key 重试。人工接管先撤销新的模型操作资格并更换 generation，等待原在途操作边界后以新页面观察交接；上游 pause、CLI 退出、侧栏隐藏均不是进程树停止证明。资源和未知 owner 保留到真实整树及本地句柄清理确认；停止不回滚网站效果。普通 fill 值进入原 Tool／Action 的耐久会话历史，不是凭据安全通道，不能用临时 Profile 或仅保存最新画面推导秘密不留存。

当前独立原生监督实现 Linux PID namespace 与 macOS 独占 launchd coalition；Windows 明确 unavailable，Linux 真实 Chrome／Electron 联调仍待资格，macOS 本机和正式制品资格分别按 Browser owner 核实。沙箱预查拒绝上游会自动 no-sandbox 的宿主；PID namespace 只证明进程所有权。原生同时准入、生命周期、NDJSON、帧与私有目录采样停止预算归上述 Browser owner；目录采样不是 OS 硬配额，不能保证无超调，也没有禁用自动站点下载。Native 的观察可见性、准确引用和草稿交接归[Desktop owner](../../apps/desktop/docs/conversation.md#agent-浏览器观察与人工操作)；界面与替身测试不能授予原生平台资格。

Native 会话浏览器的手动导航由桌面窗口直接处理。Agent 复用该页时仍须通过[普通页面控制租约](#普通页面控制租约待审分支2026-10-27)。Main 的封闭浏览器 IPC 只接受当前主窗口准确 mainFrame／renderer URL，地址和有限几何校验后为网页创建隔离的 WebContentsView。标签数量不参与创建或同 scope 恢复的准入。网页使用独立内存 session、无应用 preload、无 Node／webview／权限申请，不继承应用 Cookie、业务 IPC 或文件打开资格；顶层导航只支持 HTTP／HTTPS，仅资源类型为 WebSocket 的无凭据 ws／wss 请求可作为网页子资源通过；下载及外部协议导航仍拒绝。关闭普通或已交还的标签和最终窗口退出销毁准确原页；会话变化、Root重载／崩溃只撤旧呈现和观察，Main中的页面寿命独立。Renderer HMR使用同document单调presentation revision，Root重载取得新Caller generation、fresh scope及原页观察；旧引用和坐标不能复用，页面身份不凭URL或选中tab推断。Main／Service重启分别核实际进程与资源，不继承网页存在证明。显示metadata不构成authority。整页Root重建只可持有Main签发的有界只读显示候选：保留真实原Native表面时强制输入屏障，新树保整窗量测但在准确原槽、新Caller scope及新witness接管前不可操作；取消或几何不符先撤页再揭示。它不携lease、元素／图像引用，也不向模型或Service恢复旧操作资格。当前实现、测试及平台限制见 [Desktop owner](../../apps/desktop/docs/conversation.md#会话标签页与内置浏览器)，原 Files reader 继续核独立 scope。

正式 Native 已复用 [UI 的原桌面展示层](../../packages/ui/README.md#原桌面展示层)，SessionPage、侧栏、消息区、输入框、右侧栏与样式由纯展示 owner 维护；[Desktop adapter](../../apps/desktop/src/native-presentation.ts)只映射实际公共事实。有限宿主 slot 接原完整正文与写入回调，打开右侧工具不卸载消息区。旧 Host/Runtime/私有存储没有迁入此层。声明的 CSS export 必须解析到实际仓库资产，缺失、越界与旧目标仍拒绝；CSS 不作为 TypeScript 执行模块，实际编译资产闭包另由候选 manifest 和窗口验收证明。显式 UI 构建脚本属于 I/O 宿主，UI source 经 export/import 到达该脚本时仍按便携依赖检查；不存在整个 UI workspace 的 I/O 豁免。

原 PC 环境信息卡与只读 child 详情复用已有后台 reader／durable caller。全局总览与当前根环境各持独立 Main 观察；环境范围来自实际 controller snapshot，renderer 的有限 surface 不提供根／Session／路径。选中根变化释放环境 GET 和旧停止资格，全局观察保持；目录刷新不扩大已固定 child 日志读取范围。最近一份完整同根观察仅定位准确 child 的只读接纳候选，覆盖目录替换在途及 Main 发布／正常关闭后 Renderer 尚未提交的交接窗口；仍须两次重新核实际后端血缘。停止和输出仅用当前观察；失败、未完成取消、reset、scope 变化或超过上一代则撤销旧候选。展示缓存不持 observation 或原提交意图，子详情不改变 Main 阅读根、不恢复写权，准确 stop 与完整正文核验仍沿[Native owner](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)。observer reset 取消旧全局目录 GET 时，所有共同等待者得到明确观察失效，页面等待新状态；真实 GET 失败不被吞掉。

活动 Native child 阅读复用全局 change 失效信号，不建立第二条执行流。有限私有游标只描述同 context selection 中已验证的完整消息前缀；Main 重核当前父范围和子绑定，变化时全量回退，每次尾部仍有固定上界和完整 EOF／hash 核验。重进与显式刷新完整校准，缓存不能替代当前父目录对子成员的确认。主子切换只取消所属 GET／IPC lease并拒迟到发布，暂停隐藏父阅读，不提交取消任务；有界缓存只持展示数据、有限的已停用 DOM 和计入预算的已核验图片，不保留活跃订阅或操作资格；Native 的 [KeepAlive owner](../../apps/desktop/README.md)在重新准入前只读显示原树，公共 reader 由 Native adapter 显式控制当前读取与正文通知，不依赖独立 UI bundle 共享私有 Context。公开 Service／Core API 与持久格式保持。

多个根并发时，全局SSE和ACK保持完整，当前根失效路由与全局目录修订分开。Main已验证目录的后代Session索引仅选择需要重读的事实，不授读取或停止权；新Session创建保守重核当前环境，换根／reset清除。Controller替换选择时取消旧GET链，Renderer state仅有一个在途和一个最新后继，共享目录的child等待可独立取消。同选择metadata刷新不撤销既有只读范围，原metadata／EOF写门禁仍独立；完整后台目录持续变更最多3次扫描后明确失败，不无限保留读取。

Native在已验证Model正文发布前，可由静态Worker运行UI公开固定Markdown纯计算；不读取业务数据或获得网络、文件、执行权限。准确原文／任务身份、有限队列及当前display owner隔离计算，HTTP／IPC EOF资源在计算前释放；新formatted批完成前保留旧已验证正文。主线程继续原HTML／图片／链接安全处理，prepared树不能授正文读取或写入资格。超全局语法缓存预算的树只归活动展示批，inactive snapshot缓存不成为其长期owner；参数及实际窗口资格归[Native owner](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)。

正文取消信号从Runtime的中立Artifact端口传递到原reader/publisher，排队取消不查询Store；它不成为业务取消。Artifact保留8个活动操作并限制读取占用，正式票据数和已知排队载荷预算保持有界；额外调用等待共享容量，字节便利发布按原调用时语义私有封存，不持writer/目录句柄等待。close拒绝未入正式队列者并等待临时snapshot清理，排空此前已接纳工作；正常拥塞不取得Model或发布重放权。未知原生关闭保Profile authority并明确失败。引用授权、EOF／hash／size和不可变文件核实保持，参数、惰性source计量限制与真实压力证据分别归[Artifact](../../packages/agent/src/artifacts/README.md)及[Service](../../apps/service/README.md#多主子会话流与读取压力)。

Task carrier成功继续要求原child的attached效果域结算，child Model／Run已结束不代表排队或运行中的Shell已结束。Runtime在该边界用可信Store的准确owner／carrier快照与同事务cursor等待原变更，detached保持独立，最终成功／unknown仍由原SQLite事务复核。准确持久取消与本地读取／计算中断分别处理，不以信号本身伪造已停止，不重新执行Model或Shell；负责合同及修复验证归[Task](../../packages/agent/src/extensions/task/README.md)与[child Store](../../packages/agent/src/storage/sqlite/child/README.md)。

全局 PC 目录复用原 Sidebar 展示，公共 `session_directory_activity` 从同 Store／主体的只读事务提供准确 Run／pending 和最后已保存对话消息的更新时间。SDK 只有穷尽同 upper／snapshotCursor 后才发布，变化丢弃前缀、持续变化明确失败；没有新增 Store schema 或第二个运行索引。Native 全局读取与选中会话正文／草稿分别管理。正文 SSE 唤醒原范围的只读增量。带有同一持久记录的有效时间时，可以更新已核实目录项的排序。目录结果按快照游标接管，缺少时间或范围证明时沿原 GET 核对。Files 收集和交付变更可以带 Store 核实的原 Run ID。Native 只据此缩小列表校准范围，文件及来源仍沿原主体和权限读取。迟到读取按原 attach／Store／epoch 拒绝，失败保上次目录并标明。没有目录事实时不从当前选择推造其他会话状态，目录成功不 ACK 或授予执行／审批权；owner 见[Store](../../packages/agent/src/storage/README.md#目录分页)、[Client](../../packages/client/README.md#完整目录读取)与[Native](../../apps/desktop/docs/session-controls.md#native-项目会话目录)。

[设置中的归档](../../apps/desktop/docs/session-controls.md#会话归档)只按当前 Store 的归档标记读取有效根会话的展示字段。归档与取消归档只更新本机布局，不改变服务会话状态、执行权或 Profile 备份内容。删除须由 Main 核对目标、显示独立确认并沿用原会话删除命令。

桌面首发通过原创建命令绑定唯一的首条 `run.start`。两个公开会话目录只在同 Store／主体／会话下该命令应用后纳入新会话。精确读取和权限／附件准备沿原 Session 范围。未确认结果沿原标识查询。实现见 [Service owner](../../apps/service/README.md)和 [Desktop owner](../../apps/desktop/docs/session-controls.md#native-项目会话目录)。

Native 只将涉及目录投影的已知变化交给目录核对。已知 Artifact 注册和 Job 输出事件继续计入 SSE 游标。真实文件交付刷新所属视图，待批、生命周期终态、无法识别的事件和断线续读仍沿原准入与目录核对。 [目录 owner](../../apps/desktop/docs/session-controls.md#native-项目会话目录)

同一目录的可选 `activity.hasCreatedWorktree` 只读投影原 Session 原生 worktree 创建稳定成功记录，Native 侧栏不展示该字段。它不证明实时路径存在、不迁移 cwd，不从 child／Fork 或消息文本推造；后续移除不擦除已发生的创建。生成 schema／Client 保持字段可选，省略不补造标记，原目录快照和执行准入边界不变；具体来源归上述 Store owner 与[Worktree owner](../../packages/agent/src/tools/git-worktree/README.md)。

macOS 只读 Git 查询通过[已核验的关联工作树登记](../../packages/agent/src/permissions/workspace-shell-read.ts)绑定共享 Git 目录。[进程隔离](../../packages/agent/src/jobs/host-preparation.ts)复核目录身份并仅附加只读权限，不向普通文件读取开放共享目录，不增加相邻检出权限。本任务通过 Shell 获批并成功创建的检出只有在[同会话创建记录](../../packages/agent/src/storage/sqlite/worktree-ownership.ts)与现场身份一致时，才可作为该次只读命令的核验根。会话执行根保持不变。

macOS 受管创建仅在原父工具与派发 Job、封存请求、稳定目标及仓库身份一致时增加目标写入能力。显式路径、普通 Shell 和删除操作不继承。普通 Shell 可按[授权边界](authorization.md)为单次创建独立申请准确目标，不改变会话执行根。冷启动首次工作区读取保留原系统前缀，当前执行目录及其根指令随工作区更新追加。[创建授权](../../packages/agent/src/permissions/managed-worktree.ts) · [冷恢复](../../apps/service/test/isolated/worktree-read-recovery.test.ts)

显式 `git_worktree use/exit` 仅提交当前 Session 的可信执行根，保原 Workspace 归属及工具版本。Host 核真实 linked worktree／来源根、目标目录身份和授权摘要；Store 在原成功 Tool 终态事务内 CAS epoch 与不可变历史，同一 Model 响应只能含该 Tool。下一 step 的 Files、Shell、权限、指令源、检查点一起切换；原 Model 恢复读原封存 epoch，已派发 Job 保旧绑定及 lease。父子权限交集不变，新 child／Fork 继承准确派发根，既有子会话不迁移。创建通知、任意 workdir 与阅读导航都不授切根权；退出不删除文件。私有 host binding 不进入通用扩展写入；`session.execution_root` 控制读在最终派发和提交事务复验。实现、验证和平台限制分别归[Service owner](../../apps/service/README.md#会话执行工作树)、[Store](../../packages/agent/src/storage/README.md)与[Worktree](../../packages/agent/src/tools/git-worktree/README.md)。

工作树仓库发现受已授权执行根约束。切换复核同时使用源与目标的 Git 登记和真实目录身份。普通文件快速读取及实际操作使用同一会话根身份核验，Windows 在原生句柄固定目录期间读取当前 Runtime 使用的目录身份。 [仓库边界](../../packages/agent/src/tools/git-worktree/README.md) [文件身份](../../packages/agent/src/tools/files/README.md#windows-workspace-文件源码)

`read_file` 提供工程文本及 CSV、TSV 原文的分页与基线，范围外格式在读取正文前提示「不支持该文件格式读取」。受管 Shell 按执行身份只读访问已绑定文档，PDF 页图经显式 `view_images` 进入后续模型。私有原件解析、附件绑定和原生路径校验分别在原 owner 核实。桌面编辑重发只提交原已保存附件对应的新输入标识；Store 以原消息和历史切点核验附件再关联同一原件，Service 按新命令核验原件绑定。普通输入和上传权限不变。 [文件范围](../../packages/agent/src/tools/files/README.md) [文档读取](../../packages/agent/src/tools/documents/README.md#pdf-读取渲染与交付)

Worktree 新失败的可选分类由实际失败阶段产生，仍属于原版本1回执，不改变输入、权限或 Job 身份。spawn 失败与明确访问拒绝、Git 非零退出分开，旧 generic 不追溯猜测；清理未确认保主因与原 mutation。Native 仅从准确原消息／Execution／Run 注册投影有限可读说明，完整配置不进入展示 IPC。默认模型指导不得因错误码猜用户拒绝、自动扩权或换 key／参数／工具重放；原稳定记录、未知效果只查原 Job 的恢复合同保持，当前范围与验证归[Worktree owner](../../packages/agent/src/tools/git-worktree/README.md)。

返回来源会话与退出当前执行工作树分别表达：Native 只将明确“返回来源项目／会话”和同名按钮作为本地导航，刷新目录、核当前选择代次后复用原 select，保草稿和原任务，不提交业务输入或改变执行根。原目录可选 `worktreeSource` 只按同 Store／主体可见、唯一且完整的原生稳定 create 关系给出来源 Session／Workspace；它不证明实时路径或派发资格。“退出工作树”及英文 exit／leave 意图不再被 Renderer 拦截，沿当前 Session 普通输入和原执行边界处理；`git_worktree.exit` 只回原工作区，不删除目录、清理登记或改 refs。Auto 下准确 worktree Tool 及其有证明的内部 Job 不走审核，手动、父子／Planning 上限、原申请范围和最终派发检查保持；普通 Shell 不继承该免审。当前实现与实际范围分别归[Native owner](../../apps/desktop/README.md)和[权限 owner](../../packages/agent/src/permissions/README.md#git-worktree-的准确权限)。

Native 在已核实 Store／Session 选择后，只有准确的 `workspace_identity_unavailable` 可转为内部 `workspaceUnavailable`，保留保存的消息、原 Model 输出与只读 Context，并撤下该轮权限事实和依赖目录的新执行资格。网络、主体或 Store 身份失败不沿此路径降级；恢复后重新读取实际目录身份及信任，不重发原任务。该状态不授予执行或文件访问权，具体读取／控制分离及验证由[Desktop owner](../../apps/desktop/docs/session-controls.md#native-项目会话目录)负责。

正式[Web目录](../../apps/web/README.md)也消费同一完整Browser摘要，按最后对话消息更新时间排序与分批展示，原Tooltip仅承载详情。未读数量／未知时间不补造，读取失败明确保上次事实；Refresh与可见性／已核bfcache恢复只触发GET。页面同步暂停标志、原signal和实际document可见性共同约束数据／错误发布，迟到读取不得更新暂停页；目录成功与所选会话Run执行继续分离。原身份便利reader的兼容用途保持，公共Core／生成API／Store格式没有变化。

Web 后台目录复用现有 `BackgroundExecutionQuery/Page`，仅增加 Cookie Gateway 的具名 GET `/browser/v1/background-executions`；Store 由已准入 Gateway 注入，浏览器不能提交 Store 或主体 authority。Browser 固定网络代次与完整目录水位，核执行、所属 Session／root／Workspace、原 Run 和实际 child 关系后发布；准确子会话链接只切换阅读。完整输出沿已有 Job reader 和固定上界覆盖校验，隐藏、暂停、关闭及切会话只释放所属读取。目录序号不冒充输出水位，成功终态不冒充清理确认，缺少公开事实时明确不可用；没有新增 Core schema、监督模型或执行操作。负责实现与验证归 [Web](../../apps/web/README.md)、[Client](../../packages/client/README.md)及 [Gateway](../../apps/service/README.md)。

原模型浮层接受宿主提供的准确 ID、名称与合法请求档位，再回调原选择；不根据 Provider 或模型能力标记隐藏思考调节。当前 Service 对所有配置可用模型提供 low/medium/high/xhigh/max/ultar 六档并透传，宿主稀疏列表只表示可编码的选择，远端效果由模型服务决定。Native catalogue、原作用域、Session route、临时 effort 与就绪判定仍归 Desktop，详见 [UI owner](../../packages/ui/README.md#原桌面展示层)及 [Native owner](../../apps/desktop/docs/planning-and-settings.md#native-provider-与下一次模型选择)。展示重用不扩大公共管理或运行权限。

定时任务页复用公共表单，由Desktop Main持久化并按宿主时钟和任务的时区绑定调度，具体运行边界见下文“Desktop 本地定时任务”。UI不自行调度、调用模型或提供未实现的通知入口。页面导航与原 Session 的读取/写入意图分别管理，晚创建回执不能抢占后来页面；返回原会话不以持久草稿覆盖未保存原文。负责实现与当前验收归 [Native owner](../../apps/desktop/docs/background.md#native-定时任务)，不增加 Service 能力或执行权限。

Native [新对话 Main](../../apps/desktop/electron/conversation.ts)只编排现有创建、私有草稿、permission controller、caller journal 与 input caller。全局准备模型只读观察独立于选中 Session，不授予 Settings 写权限；准备页选择 Workspace 只查询同代次／Store 已观察规范目录的 Git，有限结果不含路径或控制句柄。选择本地分支时立即核实际根／HEAD／脏文件、全部活动工作和 trusted Main 的 Profile／制品保护根，不重启 Service。放弃改动只接受 Main 发起的全局确认框决定，普通 renderer 不能传入确认标志。确认后重新核对权限、任务、分支及文件状态，清理限定在已核实的未跟踪文件，不清理忽略文件。热首次链的原创建身份与新输入 Command 分别固定，权限 controller 不接管阅读选择；额外宿主 read scopes 仍需明确确认。私有原草稿在创建 POST 前保存，输入 journal 在输入 POST 前保存；未知创建／权限／输入仅原 GET，冷行不授予续写资格。UI 的等待消息按实际原 Command，或 sourceIds 加准确原 Run 证明接管，不从文本推导来源。公开 API、私有 SQLite 格式与运行授权保持。已保存草稿的消费与原回执同事务提交；选中草稿读取可带本进程有界、非持久的准确消费凭据，仅用于诊断保存的修订核对，不把其他写入者的空正文视作本次消费，也不授予命令执行权。负责行为和限定验证见 [Native owner](../../apps/desktop/docs/session-controls.md#native-新对话准备与首次发送)。

[桌面存储页](../../apps/desktop/src/native-storage-settings.tsx)仅展示用量。[配套服务内部统计](../../apps/service/src/desktop-storage-usage.ts)按当前 Store 与主体匹配可见资料及受管工作树，向桌面返回汇总数值和不完整标记，不传递内容哈希或路径。[管理删除](../../apps/desktop/electron/caller/storage.ts)由 Main 按当前 Store 核实目标并取得独立确认。归档聊天沿用目录删除。工作树删除只接受原创建命令或配置目录内发现的 Git 工作树身份摘要及核验摘要。[配套服务](../../apps/service/src/desktop-startup-worktree-coordinator.ts)在弹窗前核对目标身份和会话占用，确认后重新定位目标并复核占用、文件树和双向登记。仅设置页的删除允许丢弃普通本地文件，仍须通过路径检查。[Store](../../packages/agent/src/storage/README.md#当前会话执行根)保留首发状态并隔离删除期间的执行根登记。联动删除只针对原创建会话，预约核会话版本与空闲状态，运行中的其他会话占用仍阻止移除。仅 Git 成功回执允许在移除结算事务内删除会话。仅当前窗口同 Store 同代次的联动删除可按用户明确选择免重复提示，仍须核验。未知结果不重放。此入口不向模型、普通客户端或外部路径授予删除能力。

Native 首发工作树在 [Main](../../apps/desktop/electron/conversation-worktree.ts)保全明确发送意图，由具备对应私有能力的[配套 Service](../../apps/service/src/desktop-startup-worktree-coordinator.ts)监管 Git 和补偿。Store 在 Git 开始前发表会话目录与已发送的用户消息。移交前的候选根只限本次首发准备，模型上下文等待实际 Run。Store 原子提交当前执行根、准确首条输入受理与尝试所有权移交，提交后由原 Runtime 启动首轮并接管同一消息。默认工作树目录由配套 Service 在首次提交时读取当前 Store 的偏好并核实，原目标随该次尝试封存。取消和冷恢复均核原尝试、目录与主体。普通工具、公开命令和模型协议沿原版本。[Store 执行根与事务](../../packages/agent/src/storage/README.md#当前会话执行根)

桌面首发的 Git 命令详情沿原尝试的私有回执读取。展示使用同一工作进程的命令参数构造及原目录核验事实。配套 Service 在执行中只读观察原门闩的有界快照，为同一主体的桌面界面提供输出。配套 Service 在核实原进程状态后保存输出和实际退出码；快照更新不参与归属或结果裁决。[会话执行工作树](../../apps/service/README.md#会话执行工作树)

创建中切换到当前项目与工作树根移交在同一 Store 事务边界竞争。切换决定绑定原尝试和唯一的续发 Command。续发沿已登记的项目根和原授权准备附件，Runtime 沿原消息 ID 接管。Git 清理继续由原门闩监管。已移交的工作树会话保持原输入和执行根。[配套 Service](../../apps/service/README.md#会话执行工作树)

已确认创建失败后，Native 在同一会话以准确失败记录和当前草稿修订启动原项目续发。当前正文和附件使用新的消息身份，通过原项目续发的同一持久准入，先前失败的消息继续作为历史保存。[Native owner](../../apps/desktop/docs/session-controls.md#native-新对话准备与首次发送)

首发工作树失败时，已发表的用户消息及其已核验的附件保留在会话历史中。失败消息的内部状态只提供历史读取资格。它不会被新 Run 接管，也不进入重发的模型上下文。移交前的主动取消仍撤回原消息。Main 报告的准备失败只作用于原预留尝试，Store 按原修订核对。[配套 Service](../../apps/service/README.md#会话执行工作树)

首发起始会话确认后，私有草稿归实际 Session。附件移转核准确原工作树命令，只转移仍匹配该次冻结记录的附件。新对话导航和另一会话的首发独立于旧尝试的回执和资源回收。工作树后台驱动按原命令归属，真实 Git 写入仍由仓库锁保护。不同会话的停止请求各自绑定原命令。重发沿原 Store／Workspace／Session 校验上一尝试的已确认结果及当前草稿修订。旧尝试在失败或取消确认后继续在后台停止和回收，新命令立即保存自己的用户消息并分配独立目标。详见 [Native owner](../../apps/desktop/docs/session-controls.md#native-新对话准备与首次发送)。

工作树重发的草稿消费沿现有 Main 私有修订和命令回执完成。Renderer 在切换会话后继续按原 Session 和 Command 跟踪已提交快照，避免把它写回草稿。后续编辑独立保留。详见 [Native owner](../../apps/desktop/docs/session-controls.md#native-新对话准备与首次发送)。

桌面首发只派发具备私有门闩能力的 Git 工作进程。目录归属以原尝试实际记录的物理身份为准。旧尝试封存原创建门闩后，如果只剩无法核实归属的目录或 Git 登记，Service 持久记录保留原因并以原失败或取消结束。保留路径未获得当前执行根或删除资格。[配套 Service](../../apps/service/README.md#会话执行工作树)

[会话前缀](../../packages/agent/src/runtime/session-prefix.ts)按当前 Run 选择内置计划工具。工作区失效时按步骤快照收窄首份工具表，恢复待审批网页调用时只呈现所需网页工具；预算和派发使用相同筛选。恢复正常范围后仍用原有绑定。普通设置开关不触发这项例外。模型可见性不授予执行权限。计划尚在运行且存在直接子任务时，先等待同轮原任务，再按原执行 ID 提示核对尚未使用的回执。未取得有效结果不得自动完成。

Files 与 Checkpoint 使用会话执行根、epoch 和物理身份。工作树创建入口和 epoch 不决定文件读取规则。免审切换与受管删除只认同项目、同路径和物理身份相符的创建记录，删除还要求受管分配。配置目录内的文件遵循普通路径授权，首发记录仍用于原尝试的恢复和清理。[配套 Service](../../apps/service/README.md#会话执行工作树)

Windows x64 首发 worker 由固定守护进程通过 Windows Job 监管。进程启动前固定作业归属，宿主断开后守护进程仍持有原作业并保存停止证据。清理前复核原启动记录、Git 登记与实际目录身份，未登记的空目录也只按原分配身份删除。[配套 Service](../../apps/service/README.md#会话执行工作树)

只读浏览器通过 [Service gateway](../../apps/service/src/development-web.ts)、独立 Cookie [BrowserClient](../../packages/client/src/browser.ts)与[Web](../../apps/web/README.md)连接。Native token、配置和文件路径停留在可信宿主；browser finite GET 不获得执行权限。page 还封存有限资产的完整 hash；page/instance/build/Store 变化拒绝原读取，Cookie 续期/关闭不改变 Runtime 生命周期。逐请求 `verifyConnection` 只核实原身份，不重置共享 Native 读取或 SSE。校验函数从唯一 HTTP schema 在构建时生成，浏览器保留禁止动态代码生成的 CSP。Web 当前按固定上界穷尽历史后核对一致 view，仅可见且实际 isActive 的选择会话轮询；最后快照与错误/过期状态分开，跨选择迟到响应不发布。按需 Context/output 使用原 selection 或准确 Session/Job 范围，不等于实际 Model 请求和完整 Runtime events。根开发 `web:dev` 已使用独立新 profile 与配对子进程；正式入口和完整 Web 页面资格仍按进度记录。

Native 的已保存 Job 读取只从当前实际 kind=job 详情进入；Main 在 GET 前核原观察并同步登记 read ID，fresh Execution 与每页前后 Service 身份分别复核。只读 lease 绑定原 Store/Session/Workspace/Execution、attach/viewSelection/historyEpoch，有限 IPC 页与自适应缩页仍保首次 H；公共 Client 纯覆盖规则由 Native/Web 共用，保持跨 stream gap 与普通内容全部可见，只有覆盖 H 才发布完整保存事实。关闭、折叠、切换、reset 和冷读不取得取消、恢复或重执行 authority。默认 macOS producer 已核真实普通 Job/全树停止及 cold 原输出零重放；这些消费者资格不外推其他平台或全局发布，实际负责与验证归 [Native owner](../../apps/desktop/docs/background.md#native-job-完整已保存输出)。

[Model 输入检查器](../../packages/agent/src/model-body/README.md)按准确 Session/Execution 读取持久请求，目录为固定上界的 Decimal64 keyset，每页最多 200 项。Core 在一致读快照核对原 Store、Command/subject、Run、rootWork 与 child carrier；全文只从原 sealed input 或原 scope Artifact 展开，不取当前 Context、Tool catalogue 或 Provider 配置。每个新请求还封存 actual adapter/provider family、支持的 settings、实际 capability/version/digest 和来源顺序；最后派发的 authorization/controlReads 独立持久保存。兼容适配器的有限 reasoningEffort 传入实际 SDK Provider options，并以相同冻结值记录原 settings；未知值或不透明绑定在 I/O 前拒绝，远端支持资格仍独立验证。opaque、未记录或未来 metadata 明确 unavailable，不用现在配置补齐。Service/Browser 通过完整流传输，Client 核实 EOF、wire size/hash、原请求 canonical size/hash 和准确目标后才发布；大正文不受普通 JSON 便利预算裁剪。共享 UI ModelInputs 经公共 port 供 Web/Native 使用，用户确认后才读正文；日志导航只打开原 Execution 的确认，不隐式 GET。隐藏、关闭、未卸载的 Store/Session 选择变化均取消所属读取并清除正文。只有成功终态标记成功确认，其余持久请求不冒充 Provider 已接收。

[完整 Model 输出](../../packages/agent/src/model-output/README.md)以原 Execution scope 的不可变 linked segments 保存，单段有限且不反复写全部 growing prefix。成功提升原 partial Message 为完整消息；失败/取消保留不完整前缀，截断 Tool arguments 不成为实际调用。下一 Model 核原成功 Execution/Message 和完整链后取得全文；child 大结果由原父 carrier scope 的完整 Artifact 与原 source ID 返回，父不导入 child 历史。公开 `outputBody` 仅为有限摘要；Native/Browser 具名 readonly GET 提供原 snapshot，Client 完整核 EOF、wire/body hash、字节量、状态和身份。UI/Web 显式全文读取只在当前视图保留，关闭/隐藏/切换取消所属 GET。正式 TUI 的主会话/Fork 同样区分当前读取 Store 和原 Model 出处，沿公共 Core 来源证明核原 Session/Run/Execution 与 Message 输出摘要；Ctrl+O 完整读取同时保存正文和 reasoning，完成后的思考保持收起，已加载导出仍包含原文；切 Session/dispose 取消所属读取。普通 Web 对话按手册不展示 raw reasoning。 DeepSeek Chat 私有工具续接以原助手执行和实际连接绑定，含续接的短输入也只保存私有正文引用；公开检查器与一般轨迹不输出原私有字段。

公共 `getView` 的 Run/Execution 显示投影使用同 Session 最近200个身份与全部未结束／原unknown身份的并集，去重并保原顺序；不以 lifetime前200项隐藏当前工作。它仍是有限历史与当前事实的投影，不充当完整历史目录，读取不会推进业务或恢复authority。完整Message与输出继续分别分页，当前类型和执行权没有新owner。负责合同与实际长会话证据见[Store owner](../../packages/agent/src/storage/README.md#当前会话视图)。

[Native Desktop](../../apps/desktop/README.md)的 Electron Main 持有预选 Profile、配套 Service、公共 Native Client 与原意图。配套 Service 使用当前 Electron 的 Node 模式，开发和制品的运行时选择沿[Desktop owner](../../apps/desktop/README.md)核对。renderer 只有封闭有限 IPC。原 window/webContents/mainFrame/actual document、generation、CSP/sandbox 与请求预算本地核实。Main 只向同一个已完成真实准入的 paired Client 交接一次初次许可；消费、detach、网络释放或关闭撤销该许可，缓存 serverInfo 不替代后续身份核验。main 的 Model input/output GET 共用最多一个当前 body lease，通过不超过 64KiB IPC chunks 传同一公共 snapshot；renderer 使用公共 Client verifier 核完整结果。视图 detach、refresh 或读取取消不提交业务 cancel，不关闭所属 Service。私有草稿与未知创建 intent 在明确选定的 profile 下保存，发布前核原 Store/CAS/路径，冷重开只查询原创建回执，不第二 POST；损坏和硬链接保留原字节并拒绝。完整目录穷尽固定 upper，超过 200 项仍核每页身份。完整历史同样固定原 Store/Session/selection 与顺序上界，累计数量和字节不构成截断门槛；单 IPC 预算不足时缩小同一 cursor 页面。切换取消所属 GET，迟到页不发布；读取失败保留已有历史并撤销写操作资格。[分页侧栏冷启动](../../apps/desktop/docs/input-and-startup.md#原启动页与初始化重试)且没有已应用游标时，Main 在恢复选择和读取目录前先取原 Store 的全局目录基线。SSE reset 也先取原 Store 全局目录基线，再重读所需事实。`startAfter` 只定扫描起点，`onReady` 确认连接，二者都不推进 ACK。模式/trust 已用真实窗口键盘、丢响应原查询和实际 CAS 核对。桌面不暴露授权目录读取、清除或原清除回执查询 IPC，共享 Client 接口保持不变；旧入口切换、其余完整管理、安装与平台资格仍按证据判断。

Native 正文里的本机文件链接由用户点击后交给 Main。Main 使用当前会话、原消息／Run 和可信 frame 准入，解析项目内外的可读普通文件，复核规范路径上的私有保护根。预览绑定会话与文件身份，仅当前可编辑 PPTX 画布允许用户在核验源文件身份、权限和摘要后保存到本机 .pptx 原路径，发现冲突时转为另存新文件，代码文件使用固定编辑器入口。默认打开和定位交付文件时，Main 通过配对 Service 的 `x-kite-output-origin` 复核来源，仅当前主会话原路径的最新交付优先交给系统处理。历史版本或无法核实时仍交付独立副本。对当前主会话交付的 PPTX，配对 Service 可按请求通过 x-kite-slide-origin 返回经生产执行和工作区身份核验的相对来源。该信息不授予写权限。桌面 Main 单独核对会话、执行根、路径保护和版本摘要。工作区内容与归档不同时，只有核验来源的同名最新交付能用工作区快照打开和保存；旧交付保持归档版本。写入仍以实际打开的快照摘要为基准。该能力限于桌面交互，Service 的工具授权、文件变更回执和产物记录沿原契约。 [桌面路径入口](../../apps/desktop/docs/conversation.md#原消息文件路径与常规摘要)

桌面 [Inline AI](../../apps/service/src/inline-ai.ts) 仅在配对 Service 提供独立编辑请求。沿用文件访问资格、当前 Store 和父会话作用域校验、模型权限及网络策略。会话用于准入和读取模型偏好，不接入 Run、Agent 工具、消息、历史正文或输入草稿。独立请求可声明普通编辑 `propose_changes` 和高级样式 `propose_design`。两者只接收受限结构化数据，不接受模型提供的 XML，不注册执行器。工具模式下只有一次完整且未混入正文的提案能进入选区校验，拒绝并行调用和截断结果。除选区外，模型可收到[受限文档参考](../../packages/trajectory/src/inline-ai.ts)，包括其他页的文字摘录和样式；该数据不授予额外目标的编辑权限。服务将含义明确的返回格式差异归一化，按原选区校验全部目标，拒绝越界或重复对象。独立模型请求仅复用当前浮层的路由标识和有界上下文，保持主会话前缀与用量独立。可信浮层在内存中持有最多四轮已完成的局部交流，关闭即清空，退出进程后不恢复。指令、问答和摘要不进入 Kite 数据库、日志或文档撤销历史。回答和澄清只以纯文本展示。客户端仅在原选区仍有效时应用[受限变更](../../packages/trajectory/src/inline-ai.ts)，模型不获得写文件能力。

Native 本地草稿可在同一根会话的 View 刷新期间使用 Main 已确认的 Store、选择和观察代次读取或按原修订保存。观察重置、换代或换会话会撤销上一份范围。观察到当前会话删除时，正文草稿的原会话关联立即失效，迟到的 View 不恢复关联；私有原草稿保留。输出附件仍按当前 View 核业务来源。冷重开只查原输入回执，Main 已提交的精确清空凭据用于移除 Renderer 中未改动的原草稿。该读取和保存路径不授予重新发送或其他业务操作的权限。 [Native 草稿边界](../../apps/desktop/docs/planning-and-settings.md#native-普通问题与页面草稿)

Native 的[单次 Plan 入口与审核](../../apps/desktop/docs/planning-and-settings.md#native-计划入口与完整审核)只传原 Run 的闭合意图与准确 Interaction 回答；完整正文由原 card/Artifact identity、EOF/hash/UTF-8 和 Main 当前视图传输证明共同约束。普通同范围刷新仅保仍 actual offered 的已完成 key，真实重选或观察 epoch reset 同时撤销 Main/renderer 正文资格；反馈草稿按原身份保留；计划答案只使用当前无 mode 合同，不保留旧 mode 专用读取分支。Planning 的实际 ToolResult 传递原 revise/deny/approve 与反馈，信息回执不授予 Tool 权限、不替新版本审核。已派发 review 取消后的真实 unknown 保留，原 Run cancelled 不冒充该调用已知 cancelled；正常退出仍核未知提示与所属进程清理。实际 OS dialog、其余管理、平台与整体 P5 资格各自核对，不从组件或单窗推导。

显式 run/report/interrupt 的 caller journal 在首次 POST 前持久保存原请求：CLI/TUI 是私人有限 `ui/recovery.json@1`，Native 的 `recovery_intents` 保留原 v2 合同，当前私人 SQLite v3 另承载完整普通 caller intents。坏文件、满槽、坏身份或无 profile-use 时零 POST；冷 submitting/accepted 只查询原命令，不换 Store/Session、不自动驱逐或重发。Native 私有库对已被后续提交取代的启动拒绝按[普通输入记录规则](../handbook/features/recovery.md#开发统一调用者的普通申请恢复)回收。UI/renderer 没有文件或执行权，关闭/切换仅释放读取。维护 closed manifest v5 白名单保存上述恢复 journal、准确 Desktop v1/v2/v3 一致副本及完整普通申请 callerIntents.v1；原 closed v2/v3/v4 reader 的字段和物理路径白名单各自保持，不能将 DB3 标为旧 schema；恢复新 Store 不重标旧申请。理由与实测限制见[持久恢复申请记录](../../.agents/notes/implemented/architecture/2026-10-03-durable-caller-recovery-intents.md)。原 Session 中断事务已用准确 private proof/full ModelOutput reader关闭未派发取消 Tool 的原历史；attempted/跨Store unknown仍保阻挡，同ID原receipt零重读/写入。真实同Session SDK/PTY与sealed/CAS/unknown关联107/1307通过，取舍见[修复记录](../../.agents/notes/implemented/bug-fix/2026-10-03-interruption-settles-original-tool-history.md)。

共享 TUI 的[恢复面板](../../packages/ui/src/tui/README.md)区分原生控制键批次与 literal bracketed paste：批次中的 Ctrl+C 只取消所属读取，Ctrl+L 完全忽略；粘贴中的控制字节不触发恢复或查询。原申请由自动观察只读核对，原 GET 取消后的迟到结果不发布；原 POST 结果仍按原身份保存，取消读取不撤销业务效果。不新增 HTTP、执行权限或 journal 结构；历史输入边界与当前替代范围见[恢复输入决定](../../.agents/notes/implemented/bug-fix/2026-10-06-recovery-native-controls-and-literal-paste.md)，当前客户端验证见 TUI owner。

默认 Service 的个人、项目和子目录指令是带来源的用户级上下文，不提供授权。宿主按会话冻结各目录首次观察，Run 的目录激活记录独立于原始工具输入，按执行根身份和 epoch 隔离。子会话创建时复制父会话已保存的作用域快照，独立激活目录。自动读取每文件最多 64 KiB。业务请求、压缩替代窗口校验与历史展开共用当前模型的指令预算。子会话按自身窗口重新分配，封存请求与旧系统前缀保持原样。派发提交或因新指令主动刷新决策时激活目录，同批调用各自核对原决策来源。恢复从封存来源、摘要检查点和该批已确认的工具调用重建范围。压缩按原始执行根 epoch 区分同参调用，只有已发布的摘要可以切换到裁剪后的日志头。恢复通过指令区域边界和来源身份识别旧模板，不改写原有系统前缀。见[指令边界](../../packages/agent/README.md)。Model 的其他来源请求与来源在同一检查点冻结，单个 Tool 复核原请求集加本次准确输入。显式配置目录来源的宿主继续遵循可信只读发现、原模型证据和后续刷新合同。扩展来源、未知工具及副作用不获得只读例外。

完成治理刷新只允许原 Run 中可信持久来源为 `completion_decision`、仍 planned 且未派发的 Tool 随引导原子退休，旧审批失效；新准备、新参数和新审批保各自身份。资源等待沿原输入检查点与 freshness 退出旧等待，不抢占其他工作持有的资源。退休在同事务撤销准确旧卡派生的会话授权，保留答案与已接纳历史，不清其他授权。最终派发事务阻止旧完成决定越过已受理引导；若派发先提交，则按真实效果结算并暂缓输入，不取消已开始调用或重放未知效果。普通模型工具批次的完整收尾合同保持。准确资格、消息格式和回滚边界归[输入 Store owner](../../packages/agent/src/storage/sqlite/inputs/README.md)。

来源新鲜度由宿主采集真实决策输入。模型路径刷新后重新决定；Action 保留旧 attempt 后重新准备与重新授权。批准、资源许可与来源检查都不能代替最终具名事务中的取消、owner、版本和业务条件复核；FS 与 SQLite 的非原子边界不被描述为全局原子保证。

默认宿主的模式与工作区信任来自原 Store、用户主体及准确根 Session/Workspace 的持久控制事实。Native 管理接口只保存用户明确选择，按已观察 revision 执行 CAS；工作区目录与额外读取范围的身份由宿主重新计算，不能由 JSONC、Git 元数据或客户端路径替代。桌面和本地 CLI、TUI 主动添加项目时，Service 按真实目录统一选择工作区。并发首次添加共用同一 ID，首次信任只写入尚无决定的项目，重加不能覆盖撤销。原有和新增的可信项目均可使用已装配的 Shell，命令沿用当前模式的授权流程。[项目授权](../../apps/service/src/permission-management.ts)沿用有效工作区 ID 绑定的规范路径，不比较历史设备号和 inode。移除后旧授权不再参与控制读取、写入或派发；同一路径重新添加使用新 ID。普通首发不另行确认信任。目录和父路径不得被链接重定向，进行中的操作仍校验实际目录身份及权限修订。profile 技能目录的额外读取授权只约束关联 Skill，确认时仍核对范围摘要与 revision，执行时不改写会话前缀。Session 当前模式和用户默认值分别保存；恢复后旧 Store 的控制行不获得当前派发权。原 `getSession` 只读取有限 Session 元数据，权限读取不拉取历史正文。默认每次授权携准确 mode/default/trust revision，派发事务用原 Command 主体复核；人类审批仍保留该读集，父子 AND 合并相同 kind/scope/revision，冲突读集拒绝派发，已提交的撤销不能在授权与 SQL 派发之间被忽略。在途效果按实际取消能力处理，撤销不改写此前成功事实。便携 Desktop/UI 与 CLI 控制回执保留用户原选择，未知只查原命令、不重发；组件释放不停止 Service。same_command 授权保存真实来源 Session/subject/Store/Workspace、definition/version、原 Interaction/决定版本与完整 input 或可信 command digest；当前 policy 必须继续提供该范围，最终 markDispatching 复核 grant epoch 与 mode/trust/必要条件读集。清除仅作用准确 Session，并保存原 mutation 回执；新授权也推进 epoch。默认 Shell digest 来自实际宿主环境/资产与命令，不由 Model/JSONC 提供。正式入口和平台资格仍按进度单独登记。

Interaction 只有实际发起 Session 的权威请求，父展示与回答引用同一 ID。展示根与 ancestry 来自 Store，HTTP 不接收内部接纳或自报主体。答案保存后仍须原 owner 接纳并在派发事务核对绑定；`requestInput` 的 question 只提供信息。有限原 schema 的 oneOf/anyOf 分支及准确非空白 pattern `\\S` 沿同一节点、深度与关键字预算，由 Core 校验实际 JSON 自身字段，其他正则仍拒绝；DOM/TUI 共用中立的有限原 schema 解析，无法完整保留约束时明确回退 JSON。默认问卷的闭合 object 与 const:null 只构成普通信息答案：null 由 leaf 返回取消信息，同一 Run 继续，不调用业务取消。Native 页面草稿按完整原身份保留，pending 页缺席不清理，仅准确 accepted 回执或观察到替代／终态清原键；Native 普通待答问题与主输入各自保留草稿和提交路径。新的普通 `ask_user` 只发布持久问题并返回发布回执，待答不锁定 Native 主输入。同次多题在一个事务内发布，题号与原工具回执绑定；每题独立答复或跳过，不等待同批其他题。实际回答沿原卡及决定身份接纳；异步跳过在原事务结算对应卡，不创建用户输入或续答。活动轮按引导规则接收实际回答。原轮结束后在同一会话启动续答，不重放旧工具。首个续答启动事务可同时接收同次提问、同一前驱和选择下连续入队的其他回答，逐条保存命令回执和消息。普通输入与 Store 回执关联原回答的内部续答在未显式选模型时沿用[当前会话模型偏好](../../apps/service/README.md#会话模型协议)，保存回答本身不能证明消息已投递。该内部投递不进入公开草稿队列；普通信息不授予工具权限。旧同步交互、批准和计划审阅保留原等待及接纳约束。提交后 Native 收起卡片，并沿原答案 Command 在后台查询准确回执。Renderer 的关闭或切页不等同于保存成功，真实 Tool 失败仍由原执行写入结果。计划实施、跳过和自由文字回复通过原计划 Interaction 提交。实施与计划卡的文字答复可带 `asUserMessage`，Store 在同一答复事务把原文保存为原 Run 的用户消息。消息的来源绑定原答复 Command 与原审阅 Execution。用户消息进入原模型上下文，计划版本和正文证明仍沿原 `interaction.answer` 接纳与实际执行校验。页面行为归[问答 owner](../../apps/desktop/docs/planning-and-settings.md#native-普通问题与页面草稿)和[计划 owner](../../apps/desktop/docs/planning-and-settings.md#native-计划入口与完整审核)。默认普通 [ask_user](../../packages/agent/src/tools/ask-user/README.md)由 leaf 解释原 ID／闭合自由对象为文案，Service 的根选择、child 排除和可信零效果事实不提供其他 Tool grant。选项标题不替代内部值，自定义输入不扩大 schema 或权限，完整答案仍沿原 interaction.answer；边界归[Interaction owner](../../packages/agent/src/storage/sqlite/interactions/README.md)。Artifact 的 Core 端口保持中立，实际内容授权、不可变发布和二进制交付分别由 leaf 与 Service/Client 负责；知道 hash 或 renderer 路径不能代替原 scope。

普通 `ask_user` 的新问题在省略 `options` 或传空数组时只接收闭合 `{text}`，客户端沿原 schema 直接显示输入框。有选项时接受字符串标签和原有带说明的对象，建议三个，数量不再限定为 3–4 个；客户端保留自定义输入。模型可对选项题逐题设置 `multiple: true`，省略或传 `false` 时保持单选。单选提交原选项 ID，多选提交非空、无重复的原选项 ID 数组。两种模式均可提交 `{text}` 单独作答。多选也可在该对象中携带按同一约束校验的 `choices`，合并预设选项与自定义原文。Core 按请求所带 schema 校验并保存原值；异步回答在保存时按当前会话是否存在活动 Run 确定投递方式，有活动 Run 时作为引导，空闲时作为普通后续输入。已保存消息的 `inputKind` 保持 `interaction.answer`，可核实的 `answerDeliveryKind` 表示当时的投递方式，仅用于展示。旧同步 Tool 结果继续使用原格式。原模型调用可用 `recommended: true` 显式标记选项。leaf 在原问题的 `request.recommendedOptions` 中保存题目 ID 与选项 ID 的映射。桌面与 TUI 仅用此映射显示推荐，选项顺序、原文、已保存问题的答案校验和接纳身份沿原合同。旧问题的默认首项后缀仅在可作答界面剥离，原记录完整保留。字段与验证见[问答工具 owner](../../packages/agent/src/tools/ask-user/README.md)。

[完整 Model 正文](../../packages/agent/src/model-body/README.md)把 Tool summary 和原 Artifact 全文一起交给实际 Model；大请求、来源与 Auto 审核使用准确原 scope 的不可变正文和有限持久 header。Provider 前完整核实并展开，成功 Model 保存实际 inputBodyHash。最终 SQL 事务仅核 metadata/原绑定与真实执行 proof，不读取正文或调用 Provider。支持分块归档的宿主对超过 16 KiB 的普通模型请求提前使用正文引用，其余宿主沿用 64 KiB 阈值。路由不裁剪任务或来源；Worker 有限队列和控制预留保持。Auto 专用 carrier 的 planned-parent 准入只能由具名 Store 方法提供，公开 snapshot 不生成豁免；审查是同 Loop 的一个无 Tool Model，文本自报引用不授予权限。审核历史只包含明确的语义消息字段，Provider 私有 continuation 不进入审核普通正文、后续审核历史或公开 Inspector；原私有请求仍在原 scope 完整验证，投影不替代原 carrier／payload 绑定证明。大请求的人工回退附件需要客户端实际完整加载资格，不能把引用展示当作已经审阅全文。

TUI 直接引导在模型设置服务暂不可用时，可不带模型覆盖字段提交给原活动轮。显式会话选模和未核实生效的推理档位变更仍需先读取设置。原目标、上下文选择和提交身份不变。[终端回归](../../apps/cli/test/isolated/tui-active-input-host.test.ts)

根会话的 steer 可中断原活动 Run 正在等待、思考或输出文字的普通模型请求。只取消该请求，保留执行证据，从公开对话撤下对应的未完成片段。重新请求前按持久顺序接收引导。若已收到工具调用，等整批前台 Tool 收尾，排队、审批等待及资源等待工具不被引导退休；follow-up 保留独立命令及原前驱。`queuedInputCommandId` 将准确 pending follow-up 原子转为独立 steer，原请求、正文与附件可追溯。正式 Native 的普通计划修订标记只用于后继 Run，允许转为原活动轮的引导。若正常结束事务先提交，Main 核对原 Command 和 Run 后保留原 follow-up 的派发。丢回执只读准确原命令，已派发调用保留原决策。模型输入取当前上下文选择，分别穷尽消息与结果引用的固定上界分页。合法 pending delivery 仅由原执行 owner 在准备模型请求时消费，完成游标保存在执行事实中，不依赖可裁剪通知。idle 或只读查询不创建模型请求。Rewind 核实整个执行组，原子隔离旧 pending 并保留历史；显式 include 只增加准确原来源，不重跑、不恢复旧交付。子内部结果与父 carrier 结果保持各自 Session 范围，实际模型请求记录准确 source IDs。

一次本地模型尝试的结束与远端推理连接的释放由不同层负责。Core 只提供当前步骤的有效期、已应用的纯文本引导和中断通知。Service 仅对满足条件的官方 OpenAI Responses 请求保留连接，在后继请求验证后发送 `response.steer`。收到与原响应匹配的后继 `response.created` 才能接收新输出。确认不明时禁止自动重发。Chat Completions 和正文输出期间使用当前上下文重新请求。任何路径都不把中断片段写成后续模型输入，也不放宽工具批次或 Store 派发约束。见 [Service](../../apps/service/README.md) 和 [SDK](../../packages/ai/README.md)。

孤儿执行已核实结算后的 Rewind，在同一事务核准确 checkpoint、owner／generation 与全组已结算事实后退休旧接续边界，保留已结算历史并保存新选择。新普通输入继续经过当前权限与 unknown fence；旧 Run 不因 checkpoint 退休取得恢复资格。任一校验或事务失败保持原 checkpoint 和选择，具体实现与强杀回归归 [Store owner](../../packages/agent/src/storage/README.md)。

Context 只读准入核当前 Store，`resultSources.originStoreId` 则保留真实原 Execution 的出处，离线恢复后两者可以不同。Core 在同一读事务核当前 Session／selection／高水位，再核来源的准确 Execution／revision／origin；TUI 与 Web 聚合沿这个合同保留完整结果，不重标来源或扩大执行权。原双游标、其他 Session、重复记录和选择／上界漂移守卫保持，真实恢复与消费者范围见 [CLI owner](../../apps/cli/README.md)和[Web owner](../../apps/web/README.md#按需只读诊断)。

正式 TUI 的 Context／Session 原申请查询消费已封存完整 intent，固定原 Store、Session、Command 与请求体，不依赖当前选择或首次 POST 回复缓存。UI 关闭、换选择或切会话只撤销该 GET 的读取和展示资格；公共 Client 的原 Command／维护 Run 身份校验保持。只读结果不触发 Fork 导航、删除后继或业务取消，也不授予跨 Store 执行权。当前入口、生命周期内记录与验证范围归 [TUI owner](../../packages/ui/src/tui/README.md)和[CLI owner](../../apps/cli/README.md)，不扩展公共 API、私有存储格式或冷启动发现承诺。

恢复后的显式 `result.include` 是当前 Store 的新上下文命令，原结果出处无需等于当前准入。正式 Native 从当前观察核准确已终态 suppressed Job、revision、Session／Workspace／selection 和活动目标；正式 TUI 核当前 snapshot/view 的 Store 与所选 Session、原 Execution/终态/revision 和准确 active Run。两者沿公共 Client 由 Core 写入事务核原 subject、delivery target Session；结果引用保原 Store，idle 只登记来源，活动受理仍等待原 checkpoint。它不改原 delivery、不重放 Job，自动 consume 的当前 origin／owner／selection／stop 限制保持。当前消费者和真实恢复范围分别归 [Native owner](../../apps/desktop/README.md)与[TUI owner](../../packages/ui/src/tui/README.md)。

活动结果 include 固定原 Store/selection/targetRunId/Execution/resultRevision，accepted/result_queued 只表示等待原 checkpoint。checkpoint 与 steer 同序原子保存完整 source/message/receipt，新 publication seq 使原冻结 upper 不获得后来隐藏来源；旧已派发 Model 不改写，未派发旧计划/审批失效，取消保持零纳入。任务 wait-any可因新输入早醒，普通 operation wait仍等终态；只读目录与来源不触发执行。

每次 Fork 都建立独立根会话。新的 `session.create` 保存直接来源的 selection 和切点。来源可以是原会话或既有分支，历史不复制 Run、Execution、owner 或 grant；完整轮次的 Run 只按原身份封存为只读轨迹证据。SQL 出处链核 creator、subject、role、status、source 和 parts，公开 `originMessage` 与正文使用原范围。可信 omit/copy/rebuild 在构造时封存，最终同事务核 namespace 键集、revision、raw、origin、selection，并发布 Session、消息和回执。`readForkRecordSources` 仍是要求 live source stamps 的 records 观察。Native 的会话写入等待状态按 Store 和来源 Session 归属，其他会话可独立写入，未知结果只查原命令。[桌面入口](../../apps/desktop/docs/planning-and-settings.md#native-会话管理与分支)

显式`sourceReads:'declared'`可由纯rebuild规则声明有限actual execution/ref或已封存subset。Host核Tool实际Model闭包、全文/媒体EOF，最终SQL核主／子会话的活动Run以及准确来源的终态、metadata与ref proof。未结算或未知的声明来源只省略依赖它的重建。当前anchor的`openForkSourceProjection`只在callback生命周期内读精确原Execution/Run/Model/媒体与完整selected aliases。Action bindings由最终SQL自动复核，Ask后drift零adapter。派生provenance普通CAS保留，执行资格仍由原权限规则决定。 [Fork owner](../../packages/agent/src/extensions/fork/README.md) · [实施取舍](../../.agents/notes/implemented/architecture/2026-12-11-fork-active-turn-admission.md)

Session rename/delete 为原 root creator 的 Decimal64 控制 CAS。原命令返回保存的提交快照，不用当前标题替换旧回执。删除同事务保存整组 tombstone、真实 deletedAt、停止边界，Runtime 只通知其实际拥有对象停止。`delete_requested/stopConfirmed:false` 保留未确认与 unknown，目录隐藏不等于物理清理或撤回外部效果。Native 左栏按 Main 已核对的目录行和新鲜 view 接纳改名、删除，复用该 CAS；同窗口的未知回执只查询原 Command。第二 Runtime 删除及 HTTP 丢回复见 Agent/Client 证据。Workspace 批量移除现一次事务核所有根主体并保存整组 tombstone、停止边界与现有 metadata 中闭合原 receipt；目录隐藏、迟到新工作拒绝，不逐条等待。Native 默认保留的原生确认后先持久保存原申请，仅 POST 一次；冷申请与 unknown 只具原 Store／主体／Workspace／Command GET 资格。空间和单会话执行组的正文清理沿显式离线维护，存活Fork及其他未清理会话的真实关系依赖保留来源；安装维护和完整恢复资格仍未闭合，负责实现与证据见[Store owner](../../packages/agent/src/storage/sqlite/session-management/README.md)和[Native owner](../../apps/desktop/docs/session-controls.md#native-空间批量移除)。

[原始 Session 导出](../../packages/agent/src/storage/sqlite/export/README.md)通过 begin/page/text/final verify 冻结同 Worker 的 root/主体/Store、全局 cursor、data_version 与 11 个 section 完整高水位/计数。每个短只读事务复核原 manifest；可观察提交、换 Worker、缺行、范围错误或取消均不发布完成标记，不持跨请求生产事务。未知内容与 provenance 保原文本；仅实际文本列 descriptor 提供准确 byte-range，不扫描 payload 推授权。SDK 核每页完整性与全文 EOF/hash，最后 Core proof 成功才发布 records/text completion；Artifact 仅保原 scope 引用，媒体核验、数据库备份和文件原子发布另由各自 owner 负责。

Context 压缩为单选可信算法 slot，通过同一 Loop 的记录 Model Execution 保存完整输入、覆盖范围与摘要出处；提交前原上下文仍有效。后续输入使用带原 source ID 的低权限摘要，原历史、Model/Artifact 引用和 contextSelectionId 不因压缩改标。手动压缩的显式模型选择保存在原 Command，由 Service 解析到本次 Run。原命令重试复用原选择，自动压缩沿活动 Run 的绑定。人工完成与摘要 publication 同一最终事务。公开历史与 View 只从准确的已发布压缩点附上可选前后 token 估算。自动失败保留旧选择，未变化的输入不立即无限重试。重置须由原 slot 对完整展开输入和当前工具定义明确预检，缺少或拒绝预检保留活动点并且零 Provider。普通 Service 以冻结模型显式配置的输入预算和本地估算作默认预检，独立于自动压缩水位。slot 的实际摘要校验、目录 fingerprint、来源新鲜度、取消与必要条件仍在发布前核对，不把结构完整当作已知模型窗口安全。HTTP/Client 只保存原受理意图，真实终态查原 Run。查询未知回执时只读取原 Command。Session View／State 可同时提供当前选区仍适用的已发布压缩后估算，Store 在同一读事务核对活动压缩点、原模型及新增上下文。Desktop 用该数值同步圆环与压缩历史，后续消息进入上下文后再使用当前预测。Desktop 在用户明确重复原手动压缩且服务核实原申请缺失或派发失败时，经当前选区核验，以原 ID 和原请求再次提交。默认 pure 算法和实际 SDK 子场景见[Service owner](../../apps/service/README.md)。

公共 Message 的 `compression` 来自同 Session/Run 的实际 Model 与 snapshot，区分已发布、失败、取消和未发布。摘要 Model 正文只作为压缩证据，普通最终回复须等待 Run 完成。手动压缩在摘要消息保存之前失败时，公开历史沿准确原 Command 与终态 Run 派生失败行和原因。Desktop 在压缩时点击引导发送会确认原队列后继输入，空闲后自动开启新一轮。Runtime 拒绝将已排队输入转换成同一活动压缩 Run 的引导，Service 返回已确认冲突，Main 将这一回执显示为稍后发送。默认维护水位受本次已知可用输入限制；仍可用的原窗口允许继续。明确的供应商 token 超限使用单次缩短恢复，通常传输问题沿既有重连路径。

Native 允许明确发起的手动压缩继续使用含有旧 Shell 读取待核实记录的上下文。Core 核同 Store、根会话、旧轮次终态和内置 `shell.read@1` 绑定，保留原事实与其核对流程。其他未知执行和会话恢复前沿仍按原门禁反馈。桌面收到实际拒绝原因后在原操作反馈中显示。手动摘要派发后的已识别模型故障保存在原 Run，桌面在该压缩行显示对应原因。 [压缩 owner](../../packages/agent/src/storage/sqlite/context/compression.README.md) · [Native owner](../../apps/desktop/README.md)

历史图片的投递回执用于普通业务请求，压缩只依赖可核验的历史与来源投影。自动压缩保留当前轮仍需交付的图片及完整调用批次。摘要提交后有效窗口切换到摘要及其保留消息，旧图和实际交付状态沿原记录读取。 [图片投影 owner](../../packages/agent/src/context-estimate.README.md#受管图片窗口的只读边界)

标准压缩分别保存摘要覆盖序号和输入冻结序号。实际发布前按冻结序号核对新 Message 与已纳入结果。Runtime 保留经 Command、应用回执或父子出处核实的当前任务原文和显式前驱原文。Tool 调用和配对结果共同处于覆盖区或尾部，尚待消费的已纳入结果留在尾部。较早独立任务由摘要和近期历史交接，模型先接收摘要和需保留的出处，再接收未覆盖尾部。用量预测使用同一投影。冻结序号与保留证明留在 Core，公共 SelectedContext 保持原合同。 [压缩 owner](../../packages/agent/src/storage/sqlite/context/compression.README.md)

Native 原压缩／重置查询沿原 Command receipt 使用公共精确 Run reader；当前 View 只承担实际 scope 准入，有限近期 Run 目录的缺项不抹除原执行。调用者核原 Run／Store／Session／Command，原受理与执行状态分开，GET 失败不替换已核事实或触发新的执行；具体入口与验证归[Native owner](../../apps/desktop/README.md)。公共 API、Store 格式和原维护写入门禁保持。

Native 同 Session 的压缩原输入入口沿当前准入 Store 读取准确原 Model Execution，恢复前后的 Store ID 不必相等；原压缩卡出处和 Core 的原 Execution／Run／Command／root-work 主体证明保持。实际父回调只选择原调用，敏感确认后由既有完整 reader 核 EOF／bytes／SHA 和当前选择；关闭或切换释放所属读取。跨 Session 封存卡不扩大当前 Inspector scope，压缩／重置与旧来源执行门禁不由阅读放宽；当前行为和证据归[Native owner](../../apps/desktop/README.md)。

TUI 未提交文本由可信 CLI 宿主保存到所选 profile 的 `ui/tui.json`，共享 UI 仅通过有限 draft port 读写原身份文本。独立宿主 profile-use lease 持续至最后保存与UI关闭，Service死亡不释放；短写锁由 Agent/profile-access 固定用途提供。成功受理仅清除原编辑版本，CAS冲突/格式损坏保原磁盘与本地输入，正常退出保存失败保持编辑器。`/drafts`与`/draft <id>`只读原已保存记录，恢复后的旧Store草稿不重绑、不自动发送。

[TUI 已加载文本导出](../../packages/ui/src/tui/export.ts)冻结当前原 Store/Session 与展示正文；完整正文只使用已经验证加载的内容，未读正文保预览并标明不完整，不额外读取或执行。可信 CLI 宿主从已选择 profile 推导配置目录，以0600独占创建唯一 Markdown 文件，UI 不提供路径；迟到结果不发布到新会话。

共享 TUI 主 Composer 对普通文字加一个尾 CR 的合并 native 输入，先保存原草稿再沿原 Return 处理；候选按更新后的 token 核对，待完成文件引用不发送，第一次补全后仍需另一次提交。literal bracketed paste 独立保原 CRLF/Ctrl，不触发该提交；准确目标、stale/unknown 与持久申请仍由原 controller/host 门禁拥有。实现与有限实际 Ink/导出 PTY 范围由 [TUI owner](../../packages/ui/src/tui/README.md)维护。

[显式离线备份](../../packages/agent/src/maintenance/README.md)单独取得数据单元外稳定 profile-use 排他锁。Core与Desktop原DB/实际WAL完整配对复制至本次私有scratch，SQL只打开副本；每次复制及SQL前后核原配对presence、完整proof和实体，缺失副文件保持缺失，scratch不进入发布树。SQLite候选与引用媒体完整核验后才发布ready；当前清单按独立时间采集原config字节和经闭合格式验证的Desktop UI一致副本，保原草稿/创建身份，不承诺跨介质同一瞬间原子。独立凭据vault、未采集宿主私有资产和协调锁不包含，配置原文自身可能含敏感内容，保持私有权限；TUI真实未提交文本亦按v1闭合JSON采集，保原Store/Workspace/Session、Decimal64和完整文本，不重绑旧草稿。源码/leaf与完整包备份已验证；Worker在释放profile使用锁前必须严格关闭SQLite及其缓存语句，普通close不足以证明数据库文件不再变化。私有副本不放宽关闭/排他边界，也不证明非合作外部writer被阻止；恢复与平台资格仍按实施进度记录。

Native 的 `configuration_management` 通过公共 Client 固定原 Store/generation、命令与 CAS，只发一次 mutation；丢回应和无效回执只按原 ID 查询。持久 HostMutation 仅投影安全 scope/workspace/ifMatch/opaque结果，不返回秘密或内部 request digest。无 Runtime 的诊断连接只允许用户配置读取并保留错误；Browser 不增加管理权。Native 模型面板由 main 冻结观察并固定 user scope，renderer 只有安全模型事实，专门模型设置 API 服务端验证启禁/default、有效配置及原读取集，普通 JSONC 保存仍允许暂时不可路由的期望配置。Native 写入消费者已在真实两模型窗口验证旧轮次A/下一轮次B、物理回执丢失一次POST/原GET、原读取集冲突与冷读零额外Model；main固定原scope/readSet，renderer不取得内部配置权威。后续完整 Native Provider/下一次模型能力已接公共四family设置与显式空名称发现，见[Native owner](../../apps/desktop/docs/planning-and-settings.md#native-provider-与下一次模型选择)。发现只证明目标列表响应，不代表远端可执行资格。Native 只锁定 OpenAI 和本机登录通道的协议。已保存 OpenAI 的协议在 Main 和 Service 均核实，未显式更改的旧绑定保持原值。DeepSeek 和 Ollama 与 compatible 一样可选择 Chat Completions 或 Responses，沿相同模型配置、快照、会话协议和 AI 适配器执行。该选择不扩大原搜索、图像和本机授权范围。

显式恢复生成新 Store，旧origin与已完成receipt保留，备份中的未完成工作不得自动执行。切换全程持同一外部排他锁，先保存原目录再发布候选；未完成journal阻止普通入口建库。核实完成/回退必须匹配观察restoreId/digest及准确目录内容/Store，不能靠路径存在猜测。已交付publication和七个强杀窗口；新 Store 准入和封存原来源现分别校验，原 Model/Artifact/压缩/child/Fork/导出完整读取及新明确 Run 已经真实恢复复验；旧来源执行和新引用发布守卫保持。离线 CLI 直接调用维护 leaf，准确 Store 和明确数据回退确认不可省略，journal 核实另需原 ID/digest/decision；不启动 Service/Provider。配置/Desktop UI采集已由真实owner及携资产的强杀窗口验证；Node独立使用锁的真实窗口已核Service强杀后仍busy、所属UI退出/Node强杀后释放、其他profile不受影响；TUI原文资产及七个强杀窗口已纳入验证；显式GC持同一外置排他锁，核原Store与私有数据库副本；副本源证明结束后，单个SQL事务清理过宽限且无未结束／未知／待核对工作的已移除Workspace正文，保留原删除边界、Command去重／receipt与执行终态。空间外关系依赖拒绝，原通知正文删除同时提高replay floor；独立 `historyCollection@1` 经可选Session DTO说明清理，不改变原Workspace receipt。当前Core页与WAL收尾后，再清全量hash／实体核实的无引用过期附件；未结束和其他空间引用保留，私有草稿与项目文件不修改。DB8 原 Workspace 申请仅由 closed manifest v17 采集／恢复，不扩大旧 grammar。单会话root组也按相同宽限与终态规则清理，来源依赖保留向祖先传播，全部符合条件的删除链可同批清理；独立 `sessionHistoryCollection@1` 映射root清理时间，经既有DTO说明结果。当前namespace未删除，原历史祖先tombstone仍允许sealed只读，已清理来源拒绝；不继承执行权。安装版维护、引擎和平台资格继续闭合，不能据目录切换成功宣称完整恢复。[维护owner](../../packages/agent/src/maintenance/README.md)维护准确范围。

[Desktop DB15 与备份清单 v21](../../packages/agent/src/maintenance/README.md#desktop-db15-与-manifest-v21)沿原 Profile 排他权采集准确私有库和工作文件证明。私有 DB/WAL 副本结算后保留原 rowid、队列申请、已读轮次、附件草稿及 BLOB。恢复沿原 journal 切换，Desktop 记录保原 Store、Session、阶段与修订。新 Store 的执行、审批和重放仍由当前身份门禁控制。旧版本在读取或恢复之前拒绝，不改写原文件。

[私有 UI 使用锁](../../.agents/notes/implemented/architecture/2026-10-02-private-ui-profile-use-lock.md)由 Main 持有。POSIX 的一次性 Electron Node helper 在继承的原 fd 上取得 shared flock，只关闭自己的副本。Windows 由原生访问模块持有并验证原 Profile HANDLE。SQLite 关闭成功后才释放使用权，失败留锁。维护或 journal 拒绝时保留现有私有库。实际进程退出与各平台验证见[Desktop owner](../../apps/desktop/README.md)。

正式Terminal与开发daemon通过Service私有有限socket／Windows pipe交换bootstrap，业务与关闭仍用公共HTTP Client；不把native发现协议暴露为公共业务carrier。paired/daemon共用一次Store/Runtime装配，父EOF策略分别保持；目标子进程只读SQLite预检在旧实例停止前执行。Windows父launcher和实际Daemon各持自身完整candidate使用权，原native关闭未知保原owner／诊断并保活；实际边界与各平台待验范围归[Service owner](../../apps/service/README.md)，CLI惰性资产与原实例一次关闭归[CLI owner](../../apps/cli/README.md)。CLI run/resume与TUI的显式`--server`经私有宿主发现后固定原实例、profile与Workspace，连接失败不启动替代；共享close仅disposeNetwork，TUI独立草稿lease保持至UI退出。公共Client/UI不引入native发现依赖，Windows实际安装整链与完整平台／全部调用者迁移资格仍未完成；设计依据见[私有bootstrap Note](../../.agents/notes/implemented/architecture/2026-10-02-daemon-private-bootstrap.md)。

原shutdown后的PID/start暂时uncertain仅延续既有有界只读观察，成功仍需真实dead证明；持续不明、drain_failed及超时不授替代启动、强杀或endpoint清理权。最初发现、reservation与kernel身份分类保持，公共Lifecycle Client仍只一次POST；检查窗口含末次HTTP等待而非硬实时期限。真实Job消费者及受控观察反例归[CLI owner](../../apps/cli/README.md)与上述Note。

TUI 模型设置同样通过专门公共 API，固定 user scope 和原读取集，统一读写 ~/.kite-code/kite-code.jsonc，不按 Profile/Workspace 覆盖；UI 只得到有限 default/enabled/effort 操作及安全模型 metadata，不取得配置索引或凭据。effort 的有限 enum/null 纳入原 HostMutation marker 和幂等冲突校验；支持字段表示 compatible 适配器 wire 能力，不能推导远端模型支持。清除只影响所选 scope，保留配置 options 的既有整组覆盖语义；原 Run 冻结值不变。Native 通过封闭 `settings.models.contextWindow` 按原模型 ID 提交上下文长度，通过 `settings.models.providerEfforts` 按原连接 ID 统一提交可选思考强度子集。两者都绑定当前用户观察。Main 核对可写范围，Service 解析实际配置路径并验证候选，Store 只接纳 user scope 的有限字段。窗口沿原能力影响后续运行，档位子集只过滤桌面对话，模型请求仍使用单个档位。此入口不接收默认模型、采样、凭据或任意配置路径。详见[服务端配置](../../apps/service/README.md#native-provider-与下一次模型绑定)。

已有根Session `job.report` 的显式冷恢复使用专门 `resumeJobReport` 和 `job.report.resume` 申请；不把读取、普通新Run resolver或adapter reconcile当作恢复。原父manifest、真实source/result、Store/subject/selection/取消与当前afterTurn授权在原子应用前复核。公开HTTP只传原report ID和新command ID，完整配置来自持久父Run及可信恢复resolver。`applyJobReport.started` 分辨本次新建与历史Run查回，只有前者进入唯一Loop；绑定资源通过实际Run及后代lease最终释放。外部Job reconcile使用下述独立受限恢复所有权与监督证据，不能通过此报告入口解除unknown执行限制。原绑定、幂等与资源释放取舍见[冷报告恢复Note](../../.agents/notes/implemented/architecture/2026-10-02-explicit-cold-job-report-recovery.md)。

显式 `job.reconcile` 在派发前封存的恢复manifest和原reference之上取得独立purpose的root OS lease；该lease不能用于普通owner写入。可信新核实授权与当前控制读集在查询前/归档时复核，原扩展/adapter/配置必须精确重建，缺失时局部拒绝。查询只追加带adapter_reconcile来源的Command证明，不改原Execution/resultRevision/旧Context引用，不调用start/observe或旧Run；pending旧delivery抑制以阻断日后隐式消费。只有准确原Job、Store、root和revision的已知结果+ended证明能解除该Job对普通owner的阻挡，其他unknown及独立Fork/Rewind门禁保持。原关联/恢复配置保留私有，公开请求和原始导出中的Command只含身份摘要；结果与证据仍按明确原作用域校验。[存储owner](../../packages/agent/src/storage/README.md)与[Runtime owner](../../packages/agent/README.md)维护实现和验证范围。

上述追加证明与历史引用取舍见[Job核实Note](../../.agents/notes/implemented/architecture/2026-10-02-append-only-job-reconciliation.md)；它与原报告冷恢复具有不同目的，不替代原报告绑定要求。

[桌面配套 Service 启动](../../apps/service/src/process-service.ts)按根 Session 核实仍有活动 Run 的组，包括父轮已完成且只剩独立子轮的情况。子轮只提供核实依据，不成为根 Run 接续目标。锁仍被持有时不结算。即使首次扫描只看到父轮，等待期间它也可能派发子轮再结束。确认失主后先核实同代执行组，保留父轮终态及未确认效果。[启动恢复约定](../../packages/agent/src/storage/sqlite/run-resume.README.md#会话恢复时的状态核实)

同 Store 活动根 Run 的显式 run.resume 仍使用独立准备 lease 与公开原身份，准确重建原配置后原子接管其实际 child 闭包，进入唯一 Loop。子权限、记录读取、取消、selection、generation 与组摘要均在交接前核验。外部 Job reconcile 的追加证明、旧审核 child 闭包和任意 runless 效果没有获得一般恢复资格；已结算权限检查只按准确原目标交接 fencing 与 proof，不重跑检查或生成新授权；具体[协议与限制](../../packages/agent/src/storage/sqlite/run-resume.README.md)由 owner 维护。

长 Run 不以累计来源请求或已完成 Execution 数量终止。新 Model 封存版本化 continuation，恢复来源请求和同工具失败 streak，当前 Tool 批次按原顺序结算；旧记录仍完整历史重建。首次 SQL 流式审计保持原摘要；同一 SQLite 未变化快照可复用，任意写入均使其失效，最终 CAS 和未知效果守卫不放宽。完整历史首次成本仍线性，独特来源和实际资源资格仍需分别测量，见[恢复 owner](../../packages/agent/src/storage/sqlite/run-resume.README.md)。

原检查点与初始化三态的理由仍见[原决定](../../.agents/notes/implemented/architecture/2026-10-02-durable-run-resume-checkpoints.md)，执行尝试、组监督及验证快照的扩展取舍见[当前决定](../../.agents/notes/implemented/architecture/2026-10-16-durable-continuations-and-group-recovery.md)；两者均不授予任意外部闭包重放资格。

[内置协作](../../packages/agent/src/extensions/task/README.md)的六个工具和对应的角色派工免除本次协作审批，真实目标、执行者权限和子操作的独立审批继续生效。文件批次按可核实的路径与创建依赖准入，获批的独立项可先执行。前项实际完成的创建证明可供同一步读审核核对，保留签发模型时的原始历史和用户限制。

[单项取消](../../packages/agent/src/permissions/README.md)在热态与恢复后均核验原命令、原执行和未派发证据。独立文件与已核实的观察调用按原依赖继续。桌面通过[原审批身份和私有提交记录](../../apps/desktop/docs/session-controls.md)区分发送前失败、已发未确认和停止终态。MCP 来源审查在允许提交前先查回同库的未决管理操作。已确认的普通父子消息在原子轮正常结束后才到达时，按[原邮箱与稳定后继](../../packages/agent/src/extensions/task/README.md#后台工作消息和引导)交接一次。

[知识目录](../../packages/agent/src/skills/README.md)以当前任务的首次绑定为准。审核技术失败保留未执行和无决定的事实。生图请求前验证本地处理能力，最终回复文件暂存失败只按原授权和相同版本补交。原操作及其快照、[交付结果](../../packages/agent/src/business/output-collection.README.md)分别记录。

[同文件合并编辑](../../packages/agent/src/storage/sqlite/recovery/README.md#同文件合并编辑)按原调用结算。状态核实保留共同审批的拒绝决定和一次派发覆盖的所有未知结果。显式中断或普通新输入结束恢复资格时，原对话逐项保存可证实的回执。未完整提交的步骤只向后续模型提供真实结果摘要，标明每项编辑与同一物理写入的关系。摘要不提供授权或重放资格。

原根执行组的显式 `session.recover(decision:"interrupt")` 也只接受原 Store/Session、申请 ID 与认证主体。Service 读取当前或同 ID 原持久请求的内部 generation，Core 的原 OS 锁及 Store fencing 保持唯一权威；HTTP/SDK 不接收或返回 owner lease/generation。公开 Command 查询投影与写回执一致，只保留准确原 ID 集、partial 和 Decimal64 水位。可能产生效果的调用保持 unknown，不因 applied 回执获得重放或普通 owner 资格；GET 只读。真实 Tool/Model 强杀、原 ledger、同 ID 与物理丢回执证据归[Service](../../apps/service/README.md#显式遗留执行组中断)与[Client](../../packages/client/README.md)。

宿主诊断由Service实际默认配置装配提供独立readonly source，process-service从Runtime参数拆出，通过闭合HostStatus HTTP/Client传递；不重建旧App Control/carrier。source与实际Shell资产检查共用真实校验；默认macOS可信host选择coalition/Seatbelt闭合tuple，Linux准确报告namespace／Bubblewrap及显式unqualified资格，显式POSIX仍报告group/none。诊断选择不冒称GET已执行全树验证，API注册不授授权。数据不可用仍可读安全身份，权限/信任只读当前主体的准确scope，缺权威局部unavailable。未绑定发行manifest保持production:null，未配置exporter保持禁用，不从buildId/JSONC推导。CLI状态保原Workspace信任检查，只有显式trust才独立mutation，诊断GET零业务写入；TUI保持HTTP与SSE独立状态和切换读取代次。当前scope归[Service](../../apps/service/README.md)、[Client](../../packages/client/README.md)、[CLI](../../apps/cli/README.md)与[TUI](../../packages/ui/src/tui/README.md)；正式制品资格仍由实际发布验证证明。

有限诊断与执行授权分离的理由、接口闭合成本和当前资格见[宿主诊断Note](../../.agents/notes/implemented/architecture/2026-10-02-host-diagnostics-from-assembly.md)。

Skill知识目录属于Service宿主：公共只读目录和实际Run装配共用配置ID、canonical目标、正文version/digest及能力检查。单条坏项不阻未选择它的任务，显式选择和父原继承失效必须局部拒绝，不能静默换成同名项或扩大目录。目录metadata闭合，不外泄路径/正文/凭据；完整分页按原Store/Workspace/主体/信任与完整内容revision，变更后拒绝续页而不拼混。读取不启动Provider、Run、MCP或脚本；TUI面板的读取成功不能清SSEunknown。知识目录和单Run selectedSkills不替代旧Workflow activation/inline/fork/output/verification；Workflow 执行已退役。

终端显示偏好由 CLI host 读写用户主文件 `~/.kite-code/kite-code.jsonc` 下的 `ui`，共享 UI 仅接收有限已确认值和单字段 CAS 保存 port。`/theme`、`/language` 仅写对应偏好字段，不提交业务 Command，不依赖 SSE freshness；更新呈现 context 保原 Session、草稿、审批和完整输出。原 profile shared authority 必须在读写发布时仍有效，文件由现有 configuration leaf 提供锁与原子发布；全局主文件不随 Profile 备份恢复。具体实现与失败行为由 [CLI owner](../../apps/cli/README.md#开发-tui-显示偏好) 负责。

Native 原启动页的进入条件只消费当前 attach generation 与已经核实的首屏完整目录，不成为执行授权。初始化的明确重试只替换旧观察，Main 原 detach 释放所属读取和选择；迟到旧代次不进入新页面。已进入后的断线保留原内容和草稿，未知业务提交仍按原命令核实，不因重试启动页获得重放或 Service 控制资格。共享 UI、Core、公开 API 与私有格式保持；当前范围与分层证据归[Native owner](../../apps/desktop/docs/input-and-startup.md#原启动页与初始化重试)。

Native 原主题属于窗口 Host。preload 的固定主题端口只传暗／亮／系统枚举，Main 在同一同步调用内核准确窗口、主 frame、renderer URL 和闭合 payload 后更新原外观引擎与底色；它没有 Store／Session／generation 或路径参数，不打开业务 caller，不取得服务或执行权。renderer 的本机偏好和 media 监听沿原 Hook，Main 的 updated 监听由窗口 closed 释放；业务观察和持久提交保持原边界。当前实现与实际 macOS 首次／冷读范围见[Native owner](../../apps/desktop/docs/input-and-startup.md#原主题与窗口背景联动)。

Native 原消息复制与标题栏缩放同属窗口 Host。preload 只提供固定文本复制／无参数缩放端口，Main 在宿主动作前核当前窗口、准确主 frame、renderer URL 和闭合 payload；复制保原 1 MiB UTF-8 上限，超限失败、不截断，缩放只按实际窗口状态切换。端口不取得 Store／Session／Service 或执行 authority，正文是否完整及当前可复制仍归原共享 UI／原 reader。失败不重发业务或丢弃草稿；实现与分层验证归[Native owner](../../apps/desktop/docs/input-and-startup.md#原消息复制与标题栏缩放)。

macOS 侧栏与普通文本的原生右键菜单归窗口宿主。侧栏 IPC 只接受原窗口主帧的菜单显示字段与位置，图标标识限于预设集合。Main 从构建时内嵌的图标中选择模板图像并指定编辑角色，不接受页面传入的图片或路径。选择结果回到原操作所属页面重新核对，菜单本身不授予文件、会话或执行权限。附件预览内容不接入系统右键菜单。Office 和 PDF 继续由预览隔离世界定位目标并显示「请求修改」，网页和文档没有新增 IPC。 [macOS 右键菜单](../../apps/desktop/docs/input-and-startup.md#macos-原生右键菜单)

Windows 顶栏菜单同属窗口 Host。有限 IPC 只接受应用菜单和四个分类枚举、窗口内整数位置与页面可操作标记，Main 在原准确窗口／主 frame／renderer URL 校验后按真实缩放打开原生下拉；该标记不授予业务权限。文件项及三个固定快捷键只返回既有页面动作，renderer 复核当前启动、mutation 与退出状态后调用原 controller。编辑与窗口角色不打开 Service caller；隐藏和退出继续沿原生命周期，设置、目录选择及登记仍由原业务端口授权。当前实现与 Windows 有限窗口验证归[Native owner](../../apps/desktop/docs/input-and-startup.md#windows-顶栏菜单)，Core、公开 API 与私有格式保持。

Native 明确退出的活动检查只读完整公共目录与 View；两秒超时仅撤销本次 GET，不能把未回答当无活动，也不撤销其他观察。普通窗口隐藏／激活不停止 Service。活动或未知时最多一次确认，空闲直接关闭界面；确认后 Main 在任何清理 await 前销毁原窗口，macOS 同时隐藏应用与 Dock，禁止激活或迟到启动重新展示。最后窗口关闭不提前结束原 Main；启动、在途重载与资源仍由原 owner 在后台收束，没有默认二十秒强杀。清理完成才退出0，清理失败沿准确 child 句柄处理并退出1，不追加提示。紧急退出不发现其他 PID，不给卸载或普通读取强杀资格。配对 launcher close 与实际退出状态分别核实，非零退出仍为失败；窗口消失不证明清理和取消成功，未知执行保持原事实，正常清理顺序和双层制品使用权不放宽；实现与有限故障／实际窗口范围见[Native owner](../../apps/desktop/docs/input-and-startup.md#原窗口关闭与退出收尾)。

Main 通过原固定 channel 的闭合生命周期通知撤销 renderer 旧读取的展示归属；它不增加业务请求或执行权。确认前暂停自动刷新，取消后沿同一 generation 恢复状态／目录／选择和原草稿读取，不重新 attach 或提交业务。确认前的展示撤销不提前 close／detach caller，也不消除真实当前错误或已提交 mutation 的未知回执；确认后窗口及其页面／browser view 销毁，原 caller 与 Service 仍由 Main 在后台沿原顺序关闭，不追加收尾提示。原 frame 身份与退出资源门禁保持。

Native 启动诊断只来自本次所属 Service 的闭合私有 stderr 帧，经 paired launcher 重建后由 Main 持有；通用错误不变造有效报告。保存沿两个无 payload 的固定 host IPC，renderer 不提供报告或路径，Main 只写系统对话框选定的新文件，等待后复核当前 frame／窗口／报告。重试清除前次资格，保存不打开业务 caller、不修改 Store、不获得执行或恢复 authority；当前实现与范围见[Native owner](../../apps/desktop/docs/input-and-startup.md#原启动诊断保存)和[Service owner](../../apps/service/README.md)。

默认 Service 的项目来源目标选择只接受原 Workspace 内路径；越界 Files 输入不触发外部项目说明读取，仍由 Files 原边界以普通 Tool 失败返回，原 Run 可以继续解释。根说明不可读或内部目标来源不安全仍失败关闭，不能把来源错误普遍降级为可忽略。实现与验证归 [Service owner](../../apps/service/README.md)及其 [拒绝回归](../../apps/service/test/isolated/assembly-file-denial.test.ts)，未扩大文件授权。

2026-10-26 已删除其余旧架构 workspace；仅保留 `apps/kite-cli` 的历史源码，且其运行依赖闭包已移除。当前构建、测试与正式入口仍只选择[正式工作区清单](../../scripts/runtime-workspaces.ts)中的模块，删除决定见[取舍](../../.agents/notes/implemented/architecture/2026-10-26-remove-legacy-modules-retain-kite-cli.md)。旧源码删除不代替现有平台、资源、恢复或发布门禁。

## 授权观察与执行资格

[授权目录](../../apps/service/src/http/schema/contracts.ts)向根会话返回子任务签发的 MCP 共享查询许可时，使用可选的 `familyRootSessionId` 标识可查看与撤销的根。客户端核服务、定义、只读范围及工作区。该投影不改变原会话、范围摘要或执行资格，旧许可没有该标记时不得升级。

桌面 Shell 的 Tool 和 Job 各自持有授权决定。符合直通条件的只读请求在各自派发时核对已读取的控制版本，等待资源、出现审核或审批时仍走对应的重新确认路径。Store 可只返回执行身份、交互关联与当前约束，执行确认或授权继承需要的原始证据仍按原绑定读取。参见[存储边界](../../packages/agent/src/storage/README.md#只读授权观察)和[派发回归](../../packages/agent/test/isolated/execution/tool-dispatch-admission.test.ts)。

Native 的通用交互历史沿原公共只读页核相同 snapshotCursor、准确来源／展示关系和 EOF；明确 `origin=all` 只读该 Store 实际保存的恢复记录，默认当前查询与旧 origin 写入守卫保持；当前准入和原卡／附件出处分别核对，不补 Fork／Include 祖先后来的记录。它不建立新的原卡回答观察。完整历史附件与当前审批分别持有 reader／loaded proof，前者不能授权后者；关闭、刷新或切范围只释放所属读取。记录与受理、执行成功分开，当前接口的变化拒绝与恢复限制归 [Native owner](../../apps/desktop/docs/session-controls.md#原交互记录只读历史)。

公共 Execution 的可选 `authorization` 是同一读取内的有限原事实，分别保自动审查、人工答案保存／受理与派发；它不携私有请求、主体、owner、完整审查或上下文，不进入执行 grant。历史 observer 可忽略当前可变取消／上下文，但仍验证原身份、purpose、完整原输出和 Artifact proof；原授权默认路径继续核全部当前条件，见 [Store owner](../../packages/agent/src/storage/README.md#只读授权观察)。Native 复用原审批组件，附件资格和提交仍归原 InteractionCard／Client；封存 Message 不借来源 Execution 后来的审批补历史，准确客户端范围见 [Desktop owner](../../apps/desktop/docs/session-controls.md#原审批面板与授权观察)。

Native 原 Composer 的当前会话模式选择沿既有 permission observation；Full 确认以阅读身份撤销。停止沿原持久 Caller 的 `command.cancel`，只目标已核实当前活动 Run 的原开始 Command，未知申请保原身份；控制与只读授权标签分别拥有资格。当前职责与窗口范围见 [Native owner](../../apps/desktop/docs/session-controls.md#原会话输入区权限与停止)，没有新增执行端口或持久格式。

TUI 权限保存的原结果与显示归属分别持有：当前 Store 的 mode/grants 按原 Session、trust 按实际 Workspace，全范围未决项阻止新写；关闭、切会话或重开只撤销旧读取的展示资格，迟到结果仍归原意图。原查询以 map 已核事实为基线，同 ID 最新请求持有结果更新资格，网络未知不降级已核终态。此 map 仅当前 controller 生命周期，不成为权限 authority 或跨进程 journal；原完整观察/CAS和公共权限接口保持，当前实现与验证范围见 [TUI owner](../../packages/ui/src/tui/README.md)。

TUI 用户模型/effort 设置按准确 Store+user scope 保存和查询原意图，来源 Session 与本次展示归属分开，跨会话和 Workspace 保留原 ID 查询；未核实的用户模型写阻止竞争新写。modelRead/generation/原 panel 与原 ID 共同核展示，map 的最新同 ID 请求核结果更新；已核终态不因失联降级，活动 Run 仍用原配置。Model/Permission 仅复用原结果选择，scope、公共完整 read-set/CAS 与安全 marker 分别保持；没有新增 authority、持久格式或 Service 判断，当前完整行为归 [TUI owner](../../packages/ui/src/tui/README.md)。

项目 Skill 的冷恢复核对原模型实际收到的内容。Service 只重新捕获原决策已加载的项目正文，按同一来源核对目录说明、资源路径和正文。未加载项继续以封存目录为准。详见[恢复装配](../../apps/service/src/configuration/create-run-binding.ts)和[冷恢复回归](../../apps/service/test/isolated/run-resume.test.ts)。

## Skill Workflow 退役

2026-11-02 按用户确认完整退役。正式宿主不装配原六工具、契约编译器、核验／补偿 Job、fork 激活或 manual 目录；客户端激活入口移除。旧输入在 Provider 前拒绝，历史和未知结果保持可读，不自动续跑或重放。普通 Skill 知识、通用 Planning、MCP 与原执行权限不变，验证归[Service 退役回归](../../apps/service/test/isolated/tool-retirement.test.ts)。旧配置仍是维护格式中的不透明原字节资产，不据此取得执行资格或修改格式版本。

专用外部文件工具同时移除，外部路径只读接入原 `read_file`，修改使用 Shell。外部读取复用统一权限，按请求和实际路径检查授权，不生成编辑基线、不检查单链接数、不在 Tool 内重复核父子授权链；Workspace 编辑和私有附件／plan／output 的范围与恢复合同保持。路径规则不承诺识别同一文件的所有硬链接别名，具体交付归[Files owner](../../packages/agent/src/tools/files/README.md#工作区外文件与当前模式授权)。

## 新终端候选边界

`release:terminal` 将八个运行 workspace、实际 npm 图、固定 Electron 分发和全部宿主资产封存在独立候选，完整 manifest 身份交给 CLIServiceArtifact 与客户端准入。安装发布 current/previous 指针，已经运行的 CLI/TUI/Service 固定原 candidate；独立 daemon 的 artifact lease 不依赖启动 CLI 存活。归档、目录持久化、卸载白名单与平台限制由[终端 owner](../../apps/cli/docs/terminal-release.md)完整维护。制品锁不取得 Profile 或业务权限；unsigned SHA 只证明完整性，真实沙箱、发布者身份及旧正式入口退役仍须原有资格。

Service 与 CLI 现在共用 [runtime-assets](../../apps/service/src/runtime-assets.ts) 的唯一完整 tree verifier。trusted launcher 的私有 pipe 只传闭合 candidate root/manifest SHA/kind；实际 Service 独立取得 shared lease、核 build/entrypoint/executable 后才使用该制品。运行时身份与文件授权分开，制品根不生成 Files 禁止访问的目录，Model/JSONC/HTTP 不能提供该证明。Runtime、Workspace FD、readers/stream 全部确认关闭才释放，失败保持原资源与 listener。实际 public builder→default native paired/daemon、CLI 父退出后 live busy/stop 后 free 的 1/23 资格归 [Service owner](../../apps/service/README.md)；不能只从 parent wrapper 正常存活推定 child 已持有完整资产的使用权。

## 完整申请与事件观察

Native 公共扩展由固定 Main／IPC及原共享表单／PublicView消费，冻结当前完整准入与阅读选择，完整EOF后才可调用已读定义或原结果动作。通用Query与阅读不提交Command；刷新、关闭及切换撤销动作观察，保旧完整结果只读。动作沿原caller首次持久意图与一次热权利，未知和冷记录仅查原Command，generic caller.submit不能绕过扩展观察；受理与准确Execution终态分开。只在Native局部union接公共ExtensionCommandRequest，CLI／TUI原五类不扩大。申请写入 DB15，备份由清单 v21 收集。恢复到新 Store 不改绑或重放。实施与格式分别归[Native](../../apps/desktop/docs/planning-and-settings.md#native-公共扩展完整能力)、[maintenance](../../packages/agent/src/maintenance/README.md#desktop-db15-与-manifest-v21)，持续理由归[决定](../../.agents/notes/implemented/architecture/2026-10-09-native-public-extension-callers.md)；完整阶段与旧writer资格按原退出门禁核对。 普通会话面板为已注册公共扩展提供表单。内置操作沿专用入口，面板仅提供当前计划和交互设计的内置只读查询。

桌面计划进度通过固定 Main 读口调用 Planning 的只读 Extension Query。Main 从同一已核实根会话确定主体和范围，Planning 校验原 Run、批准版本及持久步骤，renderer 只接收展示字段。运行中和已结束轮次的读口共用认证和作用域复核，计划审批和 Tool 派发继续使用各自的原证明。见 [Planning owner](../../packages/agent/src/business/planning/README.md) 和 [Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-计划入口与完整审核)。

普通 CLI/TUI 的原五类 Work/精确取消先在 host 的 `ui/caller-intents.json@1`，Native 则在 Node 私人 SQLite v3 中封存完整闭合请求、原 Store/Workspace/Session/subject、精确目标、规范摘要与独立草稿版本。各自 128 槽/16MiB，单次计划输入和 UTF-8／CRLF 正文完整保留、不以 draft 或 hash 替代；首次 POST 权利仅属于成功 durable prepare 的当前进程 hot intent，任何既有或冷记录都只按原 Command GET 核实，不能重授该内存权利。缺元数据、错完整 intent、坏文件或容量不足不获得补发权。applied/cancel_requested 分别表示命令受理或取消请求，不能冒充 Run/Job 完成。维护 v5 只验证结构与实际文件 proof，不代替 Service 回执、不重算业务权威或重标恢复后的原 scope。CLI 实际独立 argv/main/shared、TUI PTY 和 Native Node/Electron/main+Service 强杀/丢回复的证据各自归 [caller 决定](../../.agents/notes/implemented/architecture/2026-10-03-complete-caller-command-intents.md)，一种客户端的通过不替代另一种。

当前CLI/TUI的同一Caller文件另接四种固定普通Auth invoke，原完整身份、durable prepare、冷GET与容量合同继续适用；Native五类DTO和DB不扩展。实际Caller资产含Auth时选择closed维护v13，旧v2–v12请求grammar及物理白名单保持。认证复用既有CredentialVault/Broker与实际WorkspaceSerialLocks，效果不进新journal；当前Source/read-set用于新申请，历史只核原C/E与finalization。完整边界归[MCP认证](mcp-authentication.md)及[维护owner](../../packages/agent/src/maintenance/README.md)，此处不把Auth saved、connection ready和Tool许可合成一个结果。

五类 Native caller 使用 DB15；人类答案使用独立 `answer_intents`，不扩展五类DTO。首次POST前FULL提交完整原scope/subject/Interaction/请求与canonical SHA，冷Main只有原GET；accurate interaction.answer applied/answer_saved、原target/decision revision+1/subject/requestSHA才能确认。旧附件证明和授权不随journal恢复。维护closed v7只接准确DB5的整份一致SQLite，独立行验证和新Store恢复保旧字节/身份，旧v2–v6白名单不扩大，coverage.profileComplete:false/vault排除保持。实现、实际双Main与离线资产证据归[原答案决定](../../.agents/notes/implemented/architecture/2026-10-04-original-human-answer-intent-assets.md)、[Desktop](../../apps/desktop/README.md)和[维护owner](../../packages/agent/src/maintenance/README.md#原人类答案请求的独立离线资产)。

MCP 选择另用 CLI host 私有 `ui/mcp-selection-intents.json@1`，普通五类 caller/答案/Files 格式不扩展。首次 POST 仅由短锁内冲突/容量/完整身份核验和原子发布后的 hot prepare 授权；保存或冷列表均只恢复未知意图。原 GET 核 subject、Store、Command/request、准确 Execution 与原 HostMutation，不依赖当前目录或物理 Workspace；fresh 写入仍核当前 scope/read-set。维护 closed v8 仅为实际存在的新文件扩展准确资产字段与物理白名单，旧 v2–v7 原合同保留；独立 Agent codec 验完整字节和内部身份，不恢复热权利或重绑恢复后的新 Store。真实冷 Host、键盘与 PTY、离线字节/cold Node 的证据分别归[CLI owner](../../apps/cli/README.md#tui-mcp-目录与配置选择)和[维护 owner](../../packages/agent/src/maintenance/README.md#mcp-选择意图的独立离线资产)，不相互替代平台或完整管理资格。

会话日志由 Store 的原 mutation transaction 写入有限私有 metadata；status/time 属于发生时，cursor 决定顺序。既有 ChangeEvent payload/public SSE shape 保持，未来或坏 envelope 不泄露私有 wrapper。只读页固定 actual upper，精确 root creator/Session/Store 与 Decimal64 保留边界，最多 200/512KiB；无 payload、配置、凭据或 owner。Service 绑定 trusted source，Native/Browser 各核原身份，Web 仅按需读并保 stale。Model 导航只核实际原 input/ref 的绑定，仍需原 typed reader 独立确认，不产生 grant。实现与分层真实证据归[Core 日志](../../packages/agent/src/storage/sqlite/session-logs.README.md)、[Service](../../apps/service/README.md#只读会话运行日志)、[Client](../../packages/client/README.md#固定上界的会话日志读取)和[Web](../../apps/web/README.md#按需-runtime-logs)。

Files完整原字节原语由独立[checkpoint leaf](../../packages/agent/src/business/file-checkpoints/README.md)捕获原Tool/Model/Run选择、完整preimage和实际postimage，当前Store观察与原Source保持各自身份。Files rebuild封存完整业务时间线与有限来源，selected aliases决定目标资格，未selected后像只作连续性证明；v2 restore/effect ledger记录真实新inode或confirmed missing，旧v1只读不回填。准确failed Job与完整空ledger共同证明的零效果失败保为no-op证据，pending/partial/unknown继续拒绝；任何一次性批准都不复制。默认两层Fork、code恢复后更早点、A→B、same-S selector及Web闭合只读都有实际资格。独立Action的人类Ask与通用[group/context/record/projection最终SQL](../../packages/agent/src/storage/README.md)不承诺跨文件/两leg原子；CLI/TUI/Native三种范围与组合unknown持久caller仍按已确认设计实施。

SDK、Native、CLI 与文件恢复使用[同一份分叉报告校验](../../packages/client/src/fork-receipt.ts)。复制、重建可部分省略，成功计数须符合模式，总省略标志与报告一致。SDK 允许完整响应与原回执中一致的新增字段。独立回执仍按八字段核对，文件恢复要求实际报告。按指定消息之前分叉时，原命令回执的切点取消息序号减一。

Files 检查点分叉保留选中原消息的附件来源。宿主核验输入资源的记录参加原事务的漂移检查，并在分叉回执中报告省略。恢复核验经封存的原消息别名和原模型调用重建附件路径、比对完整已封存的输入与来源 ID，原会话删除后仅保留这条精确的历史读取能力。[Files 检查点](../../packages/agent/src/business/file-checkpoints/README.md) · [Service 回归](../../apps/service/test/isolated/file-checkpoint-fork.test.ts)

通用 Action 的 prepare 固定原完整 contextRevision 与 scoped records/missing/list；用户 Ask 后只能重新核当前 quiescence，不替换原上下文和读集。final dispatch SQL 先核实际 root/descendants safety 再核原 context，carrier 在 dispatching/running/unknown 持续封闭新效果。adapter 的合法写入消耗原 absence 后不再将其当最终提交前条件，child 则独立核当前权限/来源/必要条件。真实竞态及独立 unseen extension 证明分别归 [Store owner](../../packages/agent/src/storage/README.md)和[取舍](../../.agents/notes/implemented/architecture/2026-10-03-guarded-actions-pin-original-context-and-group.md)，不推导所有外部 IO 可原子化。

runless 后代只沿有限真实 Execution/Command 链继承原 provenance；准确封存的新版权限检查可观察其 planned target，但不取得原 Action collector/guard 或目标派发权。旧 `authorization.review` child 的解析、上下文排除、ownership 交接及派发适配已移除；新版检查继续核完整执行组、原上下文与最终批准证明，不能以后来静止状态洗掉原上下文。完整条件与实际负例由上述 Store owner 维护。

大权限检查输出的批准事实来自原完整 ModelOutput，Core 在同一 captured descriptor 验 EOF 后发布原 Model scope 的有限不可变答案凭据；final SQL 核完整 descriptor 摘要、该凭据登记、原请求与完成结果 digest 及准确目标绑定。小内联结果同样绑定原输入、成功 stop、空工具和完整原正文；未知或无效决定不能授权。不保留旧审核 carrier／回执 reader，不迁造旧记录为新检查。私有 head 不进入公共 DTO，preview 不作为全文答案；冷只读不重新读 graph 或启动模型，独立人工 Ask 仍需原证明。模型材料区分实际执行者、策略贡献来源与原指令来源，只改变当前送审表达，不改写原父子策略或已封存检查，不生成新的授权事实；投影及其边界归[权限 owner](../../packages/agent/src/permissions/README.md)。跨包边界与实际负例归[输出 owner](../../packages/agent/src/model-output/README.md)及[Store owner](../../packages/agent/src/storage/README.md)。

## MCP 原 metadata 的跨包读取

只读详情由 Agent 的 `mcp.server.status` 提供准确原 connection Job、当前 holder／代次及已读取的能力数量；未知或代次不符保持 null，不发远端 list／connect。Service 的 `mcp.server.locations` 只按当前完整 Source/read-set 交付固定真实配置位置和摘要，不读取秘密或解释权限。CLI 完整分页读取 live catalogue，并核相同 Scope、来源、游标与唯一 key 后才发布；UI 只消费这些有限显示事实，详情不进入配置 CAS 或授权依据。具体字段和证据归 [Agent MCP](../../packages/agent/src/mcp/README.md)与[Service](../../apps/service/README.md)。

MCP adapter 同步 frozen metadata getter与原可执行 catalogue共享同一代次。真实connect/refresh Tool或Action保存准确原SDK Tool到自身publisher scope immutable chunks/manifest/pages/root，Worker只保有限pointer；Query封存原record/generation/indexDigest，不连接、发现、读vault或派发。publisher已保存结果与source value全等，原connection command/parent/inputDigest和新source key分别绑定，Artifact再核原scope/hash/size。不是以sourceRecordKey单独证明writer，也不重构私有bootstrap Job正文。

公共Client闭合32KiB Query并一次manifest后逐块核完整EOF/size/SHA、fatal UTF-8/JSON/schema，完整SDK字段及省略保留；currentStore负责admission，旧originStore负责Artifactmetadata，恢复不重标来源或恢复grant。TUI/CLI只接该公共Query/reader，以原Session/Workspace/read generation+ownAbort隔离迟到，页面/长字段不裁成complete前缀，metadata查看零业务POST/cancel。当前两Query使用现有整组安全观察器作主体准入；累计已完成Session/Message/Part完整流式核实，实际活跃或未确认安全域仍有界，不以截断历史授予读取。owner与有限实际证据见[MCP](../../packages/agent/src/mcp/README.md)、[Client](../../packages/client/README.md)、[TUI](../../packages/ui/src/tui/README.md)和[CLI](../../apps/cli/README.md#tui-mcp-目录与配置选择)。

## MCP 原连接申请与当前 live

显式连接仍是普通 `builtin.mcp/mcp.connect@1` 与实际独立connection Job，不因配置available、Command accepted或历史ready获得执行许可。有限 `mcp.connection@1` 沿当前Store/Session/subject的整组安全准入，只核准确原Action、operation Job与parent；原活跃/未确认安全域及Worker/result上限保持，累计完成历史不承担8192门槛。Action kind=job、namespaced definition与实际bare Job definition分别核版本、inputDigest、origin/ref/root-work。16KiB Display只投有限身份、phase、原ready和当前live/currentGeneration/created，warm复用保原Job，holder unavailable投null generation而保原ready，detached失败不宣称零效果。

UI只持可选connection port和原读取代次；Host用公开完整Workspace目录、实际canonical identity和原完整observed核新申请。独立 `ui/mcp-connection-intents.json@1` 只在durable prepare成功的热调用允许首次POST；冷或既有intent只原GET，Store+Session+Server未知冲突不借新key绕过。subject/Store不等在HTTP前拒绝，关闭/切scope只abort所属reader，晚到结果归原intent但不覆盖后来选择。maintenance v9保原资产bytes/身份/phase，旧v8闭合格式不扩，不恢复热权限。实际Query、Host、A→B原GET前拒绝、普通审批与源码外TUI范围见[Agent](../../packages/agent/src/mcp/README.md#原连接申请的有限事实)、[CLI](../../apps/cli/README.md#tui-mcp-显式连接与原申请)、[UI](../../packages/ui/src/tui/README.md#mcp-显式连接与原申请)和[maintenance](../../packages/agent/src/maintenance/README.md#mcp-连接申请的独立离线资产)。

## 未提交普通 Action 与同 owner 重调度

准确原Action的最终结果提交失败时，Command.applied只保原受理事实。Runtime每个accepted普通Command前由Store短事务观察原receipt主Execution仍planned/dispatching/running的真实身份，停止本Session普通派发并保accepted请求；重复同instance owner与后台onActivity不绕过。该观察不恢复owner、补result或重派原effect，不把合法detached Job当未提交Action，也不改变已持久terminal outcome_unknown的原恢复边界。原GET和owned关闭继续，合同与[真实故障测试](../../packages/agent/test/isolated/execution/action-result-boundary.test.ts)由[Store owner](../../packages/agent/src/storage/README.md#未提交普通-action-的串行边界)维护。

已登记根 Session 的合法 hot detached operation 持有原 owner 时，空命令列表继续保留有限 intake轮询；peer新接纳的同根Session Action仍由原 pump核上述守卫，再返回实际子操作引用。资源等待只延迟 Job启动，不借 intake推进放宽permit、generation或cold恢复。实现、确定性空轮询/peer顺序与本机实际Shell资格由[Runtime owner](../../packages/agent/README.md)维护，跨 child Session未据此取得新资格。

第八/九/十一轮与首次有限诊断曾在原30s用例期限内超时，需精确监督本次owned child退出。两条真实fixture改为直接await同一个原五秒waiter、再断言实际wait_timeout后通过，正常SQLite回复与owned close均确认；Runtime/SQLite生产、业务断言和期限保持。这个对照限定在两条fixture的pending Promise匹配入口，纯timer和Worker对照未复现，底层原因仍未知。真实失败、监督清理边界和复验保在总体进度。

## 当前发布与资格工具

根 `agent/tui/prod:tui` 固定完整新 Terminal，`desktop` 固定完整 Native，`server` 显式复用新默认 daemon/Web。正式工作区的 build/typecheck 与统一默认计划共用同一发现源；root 仅有限脚本安全测试及新公开制品场景。静态守卫检查 root/workspace scripts、递归 aliases、CI run 与实际 import 闭包，包含四个标准/Native CLI/TUI entry；计算模块的 fixture 仍记 pending，不把静态检查当运行资格。

Terminal 与 Native 的 Core Store 选择候选内固定的 SQLite 3.53.4 动态库，核对摘要和实际 source ID。选择在 Store、维护与 Worker 开库前生效，选定资产损坏则拒绝开库。Desktop 私有库由 Electron Main 使用内置 `node:sqlite` 打开。本地构建和测试使用 Bun。 [SQLite owner](../../packages/agent/src/sqlite-engine.README.md)Windows ordinary Workspace 配置与 private Profile/协调/数据库角色分开，既有 ACL 不自动修复；实际 native Windows 仍待 CI 证据。三平台 workflow 保原检查名称、固定 Bun/action、源 head 与 clean-source 约束。平台诊断、bounded soak 和源码外制品通过均不等于完整 Shell/confinement、正式 soak 或发布者认证；formal verifier 保持拒绝缺资格。当前边界见[release control](release-control.md)、[Terminal owner](../../apps/cli/docs/terminal-release.md)与[Native owner](../../apps/desktop/docs/native-release.md)。

Native Provider/Model 的完整设置消费者由 Main 冻结原观察，热秘密只传一次公共 Provider POST；原非秘密申请先落 Desktop DB15，再允许本次提交，冷记录只显式原 GET。Service/Core composite marker 固定原 readSet/operation/身份，vault保存与JSONC发布分别保留已知/未知结果；stored-unpublished 的原 revoke handle 只向认证SDK开放，renderer不获该authority。新模型默认禁用。创建连接或给已有连接新增模型时，可按明确的新增模型名称附带 `initialModelSettings`，只指定启用状态与可选上下文长度；指向已有模型的名称在创建意图前拒绝。已有连接的 upsert 可用 `modelChanges` 按原路由 ID 修改模型 ID（`newName`）、别名、启停或上下文，用 `effortChoices` 设置该连接的思考档位。上下文和档位的 null 表示恢复继承值。模型设置视图可返回 `models[].alias`。新增时 `initialModelSettings` 可携带字符串 `alias`，修改时 `modelChanges` 还允许用 null 清除别名。别名仅用于显示，不改变模型绑定或有效配置摘要。修改模型 ID 会生成新路由，目标名称不得与本连接已有或本次新增的名称重复。原模型参数、快速模型和用途引用在同一写入中迁移，历史运行保持原绑定。服务核对模型归属及覆盖权限，与新增、移除和连接信息一起校验并发布同一配置。已有连接可用 `removeModelNames` 精确删除单个模型：仅接受已有连接 upsert 中的非空、去重、精确名称且不与 `modelNames` 重叠，未知名称在修改前拒绝。Service 清理被删模型的角色引用。Desktop Main 在私有原意图中保存同 Store 受影响的模型 ID，成功后暂停并解绑本机任务，保留已有运行快照。结果待确认期间不启动相应任务，原查询可幂等完成解绑。它们和原连接属于同一请求、原结果核对和配置发布，保留其他连接，完整目录不按 512 项裁切。桌面对新增和已有连接都支持一次填写多行手动模型名称及各自上下文/启用状态，并在模型列表逐行删除。输入区每 Session 的下一次 model／临时 effort 经原命令进入冻结 Run 快照，active steer 保持文本语义、child 自选 preset。新任务的来源 Run 模型同时绑定标题和内置审批；旧角色配置拒绝读取或恢复。详见[Service owner](../../apps/service/README.md#native-provider-与下一次模型绑定)、[维护 owner](../../packages/agent/src/maintenance/README.md#desktop-db15-与-manifest-v21)。macOS默认OSvault/受控loopback真实Native窗口已验，尚不外推生产远端、MCP窗口或其他平台。

Google Workspace 首次连接仅在 [Service 用户 MCP 管理器](../../apps/service/src/user-mcp-management.ts) 的当前异步操作中预览待连接来源。普通读取、其他会话与工具目录看不到临时来源。预览沿用原凭据绑定、登录和工具清单核验，准备就绪后才按原读取版本写入用户配置。取消、未就绪或写入冲突不发布新来源，已保存的服务沿原重连流程处理。

Native MCP 的 renderer通过固定IPC提交有限参数，Main固定真实观察、完整Source read-set和原Store/subject/Session/Workspace身份。来源、认证、连接与Tool授权分别核实；原非秘密申请在第一次POST前FULL保存，冷/foreign只读不重发，迟到GET不能把已确认终态降级。[当前清单](../../packages/agent/src/maintenance/README.md#desktop-db15-与-manifest-v21)保原声明、决定、引用与UI资产，恢复后的来源准入仍核当前Store和物理scope。UI保存的意图不成为Core或Host权威。可信loopback/公开证书测试装配须在制品构建前固定并入摘要，不进入普通配置/环境，不放宽默认浏览器、Vault或权限。

终端原 Ink UI 在 `packages/ui/src/tui/ink` 保留纯展示算法，正式／开发宿主均只消费新 Client 事实。只读 planning progress、compression phase、Tool call/input、Files 文本预览与 point 日志时间补齐原界面所需来源；不引入 UI 权限规则、旧 Runtime、第二 Store 或派发 fallback。Source 与完整性仍由 Agent／Service／Client 核实，UI 聚合不授予执行或恢复资格。实现与验证范围归 [TUI owner](../../packages/ui/src/tui/README.md#原-ink-展示与明确测试诊断)。

`SessionView.session` 的可选 owner 实例／generation 来自同一原 Store 视图，普通 Session DTO 不扩。Host 绑定当前已认证 Service 实例供 UI 限定活动显示；不同 owner 只表示当前连接无法核实，原任务仍可能在另一执行者运行，不证明死亡或终态，不产生恢复、取消或派发权。缺字段旧消费者保原观察合同，当前正式消费者沿同源 Client decoder 使用事实；同 Scope 的历史／完整正文与原未知状态保持，见 [Service](../../apps/service/README.md#终端展示的新增只读字段)、[Client](../../packages/client/README.md#模型尝试与原工作身份)和上述 TUI owner。

## 三项 token 口径

Core 分离累计实际用量、最近请求实际输入与下一请求上下文预测。新增只读 Store usage 聚合只取本 Store／Session 原 Model 终态，覆盖缺失保留未知，读取不写入；不受有限 View 截断。跨包 `CompressionInput` 传实际工具及经 scope／路由核验的测量基线；纯投影在原输入被改写、移除或换工具时全量回退。已测输入与新增估算不会伪装成新的 Provider 统计或派发资格。Service、Client 与 TUI 的只读预测保准确原请求和 selection/upper，不捕获新来源、不初始化模型。完整接口与验证归[Core owner](../../packages/agent/src/context-estimate.README.md)。Core复用原模型请求中已经封存的工具正文，并核对既有Store／Session／Run、调用、消息来源及不可变终态结果；不新增metadata字段，不改变统计数据结构，不重新执行工具或调用现在的格式器。主／子Agent及Run／step工具共用该通用路径，新增工具无需登记。相同事实在运行中、结束后和重启后保持同一统计口径；确实缺少原请求或来源冲突时才不可估算。

Native普通输入区可经已有Tool Message read lease读取该预测的有限数值，入口为 toolMessages.contextUsage：只接一个当前已观察的完整原助手Message ID，核Store／Session／Run／Model、正文和当前context selection，响应只含模型及输入／窗口数字；切换、历史重置或退出取消所属读取，不开放测试Context正文面板或任何写权限。圆环按当前输入估算除以完整窗口绘制，不使用缓存命中率、累计输入或API的可用输入预算比例；模型切换和未知容量不能继承旧窗口。Main与Renderer边界及验证归[Native owner](../../apps/desktop/docs/session-controls.md#输入区上下文占用)。

## Desktop 界面语言

桌面端的[界面语言](../handbook/clients/desktop/README.md#界面语言)是本机显示偏好。渲染器、主进程和预加载脚本共用[语言注册表](../../packages/i18n/src/locale.ts)，主进程和渲染器通过[桌面语言包](../../packages/i18n/src/resources.ts)查找界面文案。[窗口同步](../../apps/desktop/electron/native-language-host.ts)校验发送窗口、主帧、应用页面和语言白名单，只传偏好与解析后的区域标识。设置页可请求更改，主窗口负责持久化，宿主收到匹配的写入回执或核实实际存储值后才发布选择。超时核对不重复写入，旧回执不能覆盖新选择。其他查看器不能写入。审批内容由应用内词典按原请求身份展示，切换语言不提交决定，不改变请求、执行资格、模型提示词或历史记录。

## Desktop 本地定时任务

Desktop Main在应用存续期内触发本地定时任务，定时任务保存在 DB15，备份使用清单 v21。Main 决定系统时区绑定。Renderer 可提交固定时区，省略时跟随系统。新任务只补最近一次错过的运行。保存时不接受 Renderer 指定补跑策略，旧任务原有的跳过策略由 Main 在编辑时保留。绑定变化只重算当前 Store 中跟随系统的未来安排，冻结运行快照和外来Store不改写；Agent业务执行仍只由普通Session创建与run.start拥有。无项目任务沿用普通会话。关联项目时可选择独立工作树，分支查询不改变新对话的项目或检出。每次运行按冻结快照中的本地分支名或当时的 HEAD 复用配对 Service 的首发预留与检出，核实完成后才派发原请求，分支失效或建树失败不回退原目录。每次新Session，运行前持久稳定原身份与完整快照。快照中的可选任务权限由Desktop在启动前使用普通Service会话权限接口设置，仅绑定该根会话。DB10备份校验读取原任务和快照中的权限，旧数据缺省保留服务默认。无项目任务的空工作区标识同样随快照保留。新运行登记共享无项目工作区身份，旧运行继续按原会话身份校验既有工作区；冷恢复只读取原会话与结算。未知及冷恢复只查询原申请，不恢复POST权利；新Store不retag原任务，也不自动重放。权限、审批、Agent baseline与schema保持。精确实现和验证归[Desktop owner](../../apps/desktop/docs/background.md#native-定时任务)与[maintenance DB10合同](../../packages/agent/src/maintenance/README.md#desktop-db15-与-manifest-v21)。

任务可选`reasoningEffort`与准确Model ID一起进入私有保存和每次运行快照，经原`run.start.reasoningEffort`传递并进入原请求摘要；保存前按当前模型目录核档位。任务无此字段时不造覆盖，原摘要不变；编辑后的值不重写已派发快照。DB15 与清单 v21 校验受控可选枚举，原字节预算、坏行拒绝、新Store及冷零POST规则保持，不提升格式或API版本。

### 显式模型协议与私有 continuation

[尝试关系](../../packages/agent/src/model-attempt.ts)核对前驱、次数、上限和原失败。热重试与冷接续保留已知的提供商原因。只有宿主中断时，轨迹记录前驱与次数，省略原因。HTTP 现有的 modelRetry 要求有原因，不能将宿主中断投影为提供商错误。桌面与终端使用[同一判定](../../packages/ui/src/model-retry.ts)，缺失关系时不推断替代。

Web Search 的原生搜索由现有模型请求执行，普通搜索沿 Tool 审批链执行。一次请求绑定一个已获准的账户和路线。可以证明发送前未派发时才沿原规则重试，已交给服务端但结果未确认的查询不会自动改用其他提供商或在重开时补发。富证据使用原 Execution 的 Artifact 权限，`web_search_evidence` 读取重新核主体、Session 与 Store。公开 ModelOutput 和 Trajectory 使用原合同。各项 SDK、SQLite、Service、客户端与真实账户验收分别见 [Web Search 流程](../development/flows/web-queries.md)。

自动模式优先将已选用户模型连接匹配到固定的官方搜索接口，复用同一账户，独立请求只提交查询和检索参数。无匹配时，Responses 沿用已选模型连接的服务端搜索，Chat Completions 沿用用户已有的官方 DeepSeek 备用搜索。用户可通过 `web_search_settings` 手动绑定 Service 列出的独立搜索连接。手动模式只开放普通搜索，不同时声明模型内搜索。Service 核对原账户来源、凭据引用和配置修订，连接失效时不自动替换。模型、项目、子任务和旧独立搜索配置均不能指定新的付费账户。[Service 配置](../../apps/service/README.md#网页搜索与模型配置)

普通搜索无每轮次数上限。外部派发前按原 Tool Execution 登记去重，历史预留也继续阻止其对应执行被重派。实现和历史记录兼容见[普通网页搜索](../../packages/agent/src/tools/web-search/README.md)。

默认宿主的 OpenAI/compatible 连接可显式选择 Responses；未指定时使用 Chat Completions。协议冻结在实际 Run 绑定与公开非秘密 metadata 中；定时任务继续复用同一选择和 Agent Loop，不另建模型执行器。Responses 由官方 SDK 传输，单次零内部重试、`store:false`，错误不回退其他协议。开场事件里的空消息只用于匹配消息身份，已流出的正文仍须与后续可核验的完整正文一致。

加密推理状态与 SDK assistant parts 只作为不透明 continuation，沿已有私有 ModelOutput Artifact 链保存、恢复并传回匹配的 endpoint/provider/model/账户/header/路由绑定；它不授予工具执行权限，也不作为用户可见消息或 Inspector 正文。取消、流异常、截断工具批次及未完成压缩不提交可重放状态；非空纯文本 length 仍按长任务续接保存原文本段与其私有 continuation，由下一 Model Execution 继续。技术契约与测试见 [AI owner](../../packages/ai/README.md) 和 [ModelOutput owner](../../packages/agent/src/model-output/README.md)。

官方 DeepSeek Chat 新的思考正文沿普通模型输出交付。续接使用原模型绑定和认证值核对明文思考、原执行和工具调用。当前会话授权可读思考正文，私有续接数据只交付匹配绑定的适配器。[AI owner](../../packages/ai/README.md#deepseek-chat-工具续接)

纯文本 length 后的可重试失败重新准备当前来源时，不得丢失原 Loop 续写指令或复用过期全量请求。临时尾项只在同原 Store/Run/工作/Command 的成功 length 输出与新历史唯一原正文核对后恢复，不增加权限。若当前已发布摘要准确覆盖原正文，则核同 selection 覆盖上界与原输出证明后退役尾项，只用新摘要，不回灌旧历史；错属或无法核对时拒绝继续。具体实现和回归归 [Agent owner](../../packages/agent/README.md)。

私有或兼容模型服务的诊断由 AI 适配器从有依据的错误响应提取，经限定长度及敏感信息过滤后随原失败 Model 保存。轻量会话状态按原执行身份投影 `modelFailure.providerMessage`，桌面和 TUI 在原轮次消费此事实。重连、容量恢复和权限判断由结构化信号决定。 [AI owner](../../packages/ai/README.md) · [恢复手册](../handbook/features/recovery.md)

Core 用同一选区与历史上界读取已提交 Skill 回执，核 Store、主体、Run、工具及执行根。同批内置 Skill 读取核自己的实际来源。默认 Service 的可信原生工作区普通读取核原 Model／Tool、实际路由、工作根及目标适用的项目指令。写入、受保护分支与未证实的绑定继续复核完整原决策来源。最终 Store 权限、取消与必要条件仍按原派发合同。

Service 依据实际注册的知识源资格签发系统级内置 Skill 目录。项目、用户和插件目录只作为 `skills.search` 的结果按需披露。工具发现与技能发现同时启用时，新会话通过 `search_tools` 的 `type=skill` 分派，否则沿用独立技能入口。技能搜索不加载可执行定义，不能改变既有系统消息或顶层工具定义。按当前 Run 的选择、子任务继承范围和启用状态过滤。Agent 核目录的来源身份、范围与角色，新请求封存实际提供的目录。装配和验证归 [Service](../../apps/service/README.md#同源-skill-知识目录)。

默认客户端的 Service 按用户串行校验和发布内置技能，按应用内置清单在安装包首次启动、开发版技能内容变化或校验失败时全量替换 `skills/.system/`，技能直接按名称分目录，内置系统目录来源在现有会话前缀封存规则下提供 `directory`。目录只能定位已注册来源，不能注册工具、变更启用状态或授予执行权限。[发布与更新](../../apps/service/README.md#同源-skill-知识目录)由 Service 管理。

本地技能只解析 [SKILL.md 入口](../../packages/agent/src/skills/entry.ts)的 YAML 头部。配套文件按真实路径读取，沿用 [Agent 文本分页](../../packages/agent/src/tools/files/text-window.ts)。

成功执行 `load_skill` 后，[Service](../../apps/service/src/skill-directories.ts) 将技能目录绑定到当前 Run。已启用的文件工具可读写、编辑该目录，普通外部路径、Shell 和远端资源权限独立。旧的专用工具回执保留历史来源，不生成虚拟文件路径。[Service 知识目录](../../apps/service/README.md#同源-skill-知识目录)

Windows 受限 Git Bash 与 PowerShell 在 accept_edits 下由附着的 shell.command 承担实际进程审批，父工具仍受权限上限约束。新 Run 加载安装技能取得 Markdown 说明和固定脚本的资源引用，沿用现有文件与 Shell 工具及各自的权限。脚本不增加工具或授予文件、网络权限。禁止内建技能安装 CLI。桌面市场独立发布。个人安装默认使用用户目录，项目安装按明确请求写入项目的 `.kite-code/skills/`。Service 只读发现项目技能，显式配置优先，沿用目录信任和加载权限。会话核对安装文件，失败时保留无法确认归属的内容。不再注册或恢复对话安装和登记工具。历史执行不重放。[技能安装与恢复](../../apps/service/README.md#桌面技能安装与历史注册)

新 Run 的模型目录移除 `propose_mcp_source`。桌面端通过「插件」页新增自定义 MCP，项目配置入口不变。已封存 `mcp.source.register` v1 的原 Run 不再恢复，连接和工具调用仍独立核验。[MCP 来源装配](../../apps/service/README.md#自定义-mcp-表单与启动配置)

受管插件的共享资料仅沿原 Run 绑定的安装快照取得。技能内引用和原安装清单均须命中，真实文件必须处于同一包根内并通过原始字节摘要校验。装配已核对路径时沿既有 Skill 知识角色提供给后续请求。普通项目和用户技能不取得插件包根的读取资格。[Service owner](../../apps/service/README.md#同源-skill-知识目录)

接续首先核准确原封存请求。根任务普通 Model 的可证未派发、无派生效果和同源内容变化可持久退役该尝试，原 Run 最多保存一个对应后继。退役切点已有受理引导时，同一事务应用原引导。后继完成后，工具仍沿实际成功 Model 的 Step、原调用和已封存 Skill 内容确认恢复资格。上下文超限的减量派发、摘要发布与已确认工具效果沿各自独立证明。 [恢复 owner](../../packages/agent/src/storage/sqlite/run-resume.README.md) · [压缩 owner](../../packages/agent/src/storage/sqlite/context/compression.README.md)

活动 Run 目录的 `executionOwner: held/unheld/unknown` 仍是只读锁观察，SQL 与锁观察各有时点；GET/SSE 不写状态。Native 选中或重连、TUI 明确选中和 CLI 继续已有会话时，独立调用受 capability 控制的会话核实接口；TUI 观察流重连只读校准，不重复核实写入。Core 按原 Store、主体、root、generation 复核整组并取得准确原 OS 排他锁后，原子 fence 并保存 owner 丢失状态：活动 Run 中断，已尝试 Model 失败，Tool／Job 效果不明保 unknown，原未派发工作和未被接纳的交互结束等待。已完成结果、答案与 accepted decision 保持。私有 checkpoint 保原安全恢复边界；核实本身零派发。Desktop 配套 Service 启动在后台复用原 Run 接续，按原作用域、执行权、配置和副作用证明接管。活 owner 保持执行，待核实效果继续留在原轮次。普通新任务和后续输入也在 Runtime 中先校验准确原请求，再自动走相同核实与历史闭合；已落定回执不触发额外生命周期写入。客户端的可恢复读取和原申请查询在后台退避重试，不在会话消息外追加异常文字或临时核对操作；失败或证据不足保留原消息及后端准入限制，未知效果不成为成功或清理证明。历史未知效果保留在原 Execution。旧 owner 释放并核实无活动执行后，原会话可用准确的普通输入建立新轮次。已受理但从未启动的普通输入在独立核实后沿原 ID 调度，旧 Tool／Job 和未核实的独立 Action 保留原恢复边界。完整协议与维护规则归[恢复 owner](../../packages/agent/src/storage/sqlite/run-resume.README.md#会话恢复时的状态核实)，取舍见[决定](../../.agents/notes/implemented/architecture/2026-10-22-session-state-reconciliation.md)。

配套 Service 的普通 launcher close 等待原 child 的真实 drain／退出；取消、原 Run／Execution／Job 终态与 owned 资源关闭先于成功退出，不再默认5秒强杀。SIGINT／SIGTERM 与普通父 EOF 沿原取消收尾。Desktop 明确退出先向原 Service 发起正常关闭；仅 Desktop 父进程异常消失时，在完成实际资源清理后保留可冷接续的 Run，由新配套 Service 启动时接续。启动读取可取消，已开始的装配仍保到其真实关闭。明确 hard timeout／强退及准入失败回收只触及本次 child，不能提供终态或清理证明。Native Main 的菜单退出、信号与父通道事件共用同一停止意图；明确退出不等待活动检查或确认，先关闭可见界面，最多4秒沿原owner等待实际drain，未完成则终止准确自有Service并结束Main，整个退出不超过5秒。超时强退不提供终态或清理成功证明，不以隐藏界面代替资源释放。实际边界与回归归[Service owner](../../apps/service/README.md)、[Native owner](../../apps/desktop/docs/input-and-startup.md#原窗口关闭与退出收尾)和[正常退出决定](../../.agents/notes/implemented/bug-fix/2026-10-21-paired-graceful-exit.md)。

桌面Markdown扩展属于[UI派生展示](../../packages/ui/README.md#markdown-消息内容)：Native Worker只复用纯GFM／CJK强调兼容／公式语法，renderer负责KaTeX排版、代码高亮及受限Mermaid绘图，不取得网络、文件或业务IPC权限。图表使用本地库、strict模式及SVG image，不挂载生成事件或放宽CSP；错误／超限保留原文。消息内标题／脚注跳转仅命中当前消息，图表暂停、缓存记账和窗口隐藏沿原Activity资源边界；完整正文身份、复制资格与业务恢复仍由原owner核验。
## 普通页面控制租约待审分支（2026-10-27）

固定Renderer的绘制前同步量测也用于准确祖先分隔线处于active的实际拖动；稳定布局仍沿原异步单在途合并。同步准入退休旧异步反馈，原scope／frame／token／revision及几何检查保持，不由拖动授予页面控制或恢复旧观察。瞬时跨surface边缘差与具体平台资格归Desktop owner，不把同步IPC完成视为系统物理同帧。

普通网页加载失败的浏览器错误页只消费Main核验的当前失败状态及有界kind／单行ERR_名称，不接收日志、异常栈或远端HTML作为应用展示。Root错误页不替换原生文档、失败历史或页面身份，不授Agent文档就绪、导航成功、截图freshness或控制权。显式重新加载仍经原准确id／scope／控制门禁，普通HTTP错误正文继续由站点呈现；TLS、正常首帧与取消／未知约束保持。实现与限定验证归[Desktop owner](../../apps/desktop/docs/browser.md#浏览器加载失败页2026-11-03)。

普通网页文档及首帧展示等待由引擎与准确展示生命周期结束，不设应用独立倒计时；慢页不能仅因12秒／2秒经过而变为display failed。文档／Root／scope／几何失效、撤页及销毁仍取消准确等待和订阅，不复活旧帧或授页面控制；Agent操作期限和观察／输入证明不因此改变。

Windows右栏分隔线与拖拽中的把手由Main的普通原生View随准确Page几何绘制，Root只交付有界装饰位置、尺寸及主题颜色；通过同一scope／Root frame／文档token／revision和panel投影校验才采用。静止DOM把手继续接收真实输入，原生把手只在Root分隔线已捕获的active拖拽期间显示，结束、撤页、隐藏及销毁均撤下；不增WebContents、截图、Agent输入转发或授权。完整工具栏、键盘和可访问性仍归Root，原生装饰不是页面已显示、模型观察或控制凭据。实际实现与Windows限定过程证据归[Desktop owner](../../apps/desktop/docs/browser.md#固定-renderer-布局收敛2026-11-02)。

当前固定Renderer路径在Windows首帧准备时，仅临时关闭准确原页的backgroundThrottling，以便被完整Root覆盖的BaseWindow子视图实际绘制；成功、失败、取消或展示身份退休时恢复原策略。显示仍须当前文档、完整原生帧、Root覆盖及原scope／frame／token／revision／几何检查，不能以临时后台绘制、DOM-ready或URL授予模型观察或控制。Renderer按实际标题栏和内容框CSS边距提供自洽量测，旧窗口／DOM混合尺寸不成为新anchor。现有layout几何与工具版本保持；实现与Windows限定证据归[Desktop owner](../../apps/desktop/docs/browser.md#固定-renderer-布局收敛2026-11-02)。

2026-10-31 的 macOS 原生分栏候选只改变 Desktop 展示所有权：Main 通过公开 `BaseWindow + WebContentsView` 组合限定 Root 自身物理边界，固定 UI viewport 只作用于准确自有 Root，不进入 Agent 页面 registry、Tool 或 Service 端口。browser-live中的窗口事件与Renderer量测由同一controller入口计算最终几何并做输出差分；host不另订阅resize，Root viewport按准确文档／连接环境去重，几何相同不省权限、绑定或原回执。现有controller的真实native resize回调可在旧Root尺寸ACK未返回时向同一writer提交当前不同尺寸，普通Renderer来源仍单在途合并；准确当前请求、Root frame与metricsEpoch约束完成，旧完成／拒绝不影响继任，当前失败仍安全撤下。该尺寸ACK不能代替Page绘制或操作许可，稳定async量测不生成或复用旧Root绘制证明。未托管浏览器的Root由自身原生resize回调同步跟随全窗尺寸，避免普通双击缩放也等待浏览器布局队列；已托管Root仍由controller保物理裁剪，不被该全宽路径覆盖。prepared的hosted页直接在原生resize回调中沿唯一布局入口跟随，旧坐标先失效并取消尚未执行的bootstrap任务；启动及未托管恢复继续排队。浏览器scope从NativeCaller逐次读取窄内存投影，与完整state共享同一选中快照及失败边界，不为四元组读取无关UI提交记录，也不缓存authority；原持久记录与派发完整性校验保持。稳定hosted的正向量测经同一布局channel异步校准，Renderer仅保一个在途请求并在完成后重测当前DOM；首次绑定与兼容路径仍同步。Main在变更呈现证明前核当前几何、准确active／visible页、已有presentation、scope与Chrome binding，异步调用不能首次显示或复活已撤页；hide及scope变化不等待旧正向量测，迟到回复不接管新树。右栏的实际折叠可见性随实时layout通知撤销，完成通知另行确认用户关闭意图；已验收Renderer显式hide退休旧drawn证明，迟到Chrome ready不得复活旧呈现，内部suspend／bootstrap交接仍保各自证明。原生连续预测独立保存受约束后的尺寸历史，新验收量测重置预测，不能充作Renderer观察或输入proof。已加载页的原位切换只保同scope／Root环境下的物理宿主，新目标轮换wire身份并重新确认，旧目标输入与迟到事件不沿用；inactive Pane只保资料，不安装或撤销下一次呈现。同viewport的短期旧live页只在已ready原生输入屏障下保留，逻辑旧proof仍退休；目标自身单次完整帧仅作UI就绪门，不展示或供模型观察，超时／身份／几何变化按单次key清理，原Run与控制租约不转移。用户切页与当前页关闭可先准备准确既有目标自身单次完整帧（100ms准备、ready最多1500ms采纳），独立key及单在途读取不授模型观察／租约；真实close仍立即销毁，准备目标不依赖已关闭源继续存活。Root聚合提交中间缺失端口的发布而立即拒旧动作，继任正快照先于同commit的close派发；同id导航、旧页loading或关闭不自动等同宿主几何失效，新ACK／量测与原scope边界保持。工具栏DOM仅按Root scope复用，实际页id仍进入动作binding；页面loading／hasPage／能力事实不因fresh ACK暂缺而被清空，交互暂停仍禁按钮与提交，真实控制限制保留。不同页清旧编辑与待提交、同页几何保IME，失焦旧input及旧unknown不接管新目标。首次发送前的手动网页使用Root本地草稿owner，不借当前旧Session、不预建Session或注册/arm Agent页面；正式Session restore/能力边界保持。Main核准确Root frame/epoch、draft token、页面和展示revision，草稿只恢复本owner的已有页面清单；同document保token，Root重建时按准确token重新核绑定，旧proof退休且revision floor保留，不导航/刷新或重放。草稿与正式会话沿同一原生Chrome/Root裁剪和Page双帧交接呈现，采用后的尺寸校准复用异步入口。Chrome展示owner可为Root本地draft，但Agent页面scope仍只接受真实Session；显式Root展示context及单调revision约束当前显示意图，不补造Caller、lease或模型观察。首次从完整Root转入原生网页时，Root绘制确认仅完成量测，不授网页已呈现；Main先确认现有原生Chrome宿主的完整右栏loading帧，再准Root内部绘制证明；目标Page预备在Root之上、该宿主之下，真实文档与自身首帧及fresh Root ACK完成后裁剪Root，再恢复稳定Page在Root之下的层序并将Chrome缩回工具栏。准确同页同尺寸可复用原生资源并用输入屏障保护live画面，但新wire、Root证明和Page帧仍重新取得，资源描述不能授租约或模型观察。准备不取得Agent lease或生成模型观察，旧scope／frame／token／revision及超时、停止和关闭均撤销；失败保留原页，不刷新、新建或重放导航。合并Main调用与CDP完成均不构成系统像素同帧提交证明。独立浏览器标签／工具栏 Renderer 使用专属受限 preload，只收有界纯展示快照并发送封闭 UI 事件；Root 仍为唯一 tab model、权限观察及业务处理器。Main 核实际页对象、scope、attachment、revision、单调序号及一次性确认，未知派发不重发；已解析但展示owner失效的菜单请求只取消，来源校验、畸形输入及真实Native失败仍保留。菜单局部反馈不构成网页错误或撤销呈现的依据，也不授控制能力；真正网页、scope与权限门禁保持。独立宿主没有 NativeBridge、Service caller、任意代码、CDP 或网页认证能力。工具／协议版本及原网页与控制租约身份保持。当前源码、状态切换、原型反例与冻结制品资格归[Desktop owner](../../apps/desktop/docs/browser.md#macos-原生分栏与浏览器工具栏2026-10-31)，不能用本段设计边界补造连续画面验收。

窗口hide／minimize撤下Page、释放Host展示及尚未转交的准备，并使旧截图坐标代次失效；Page与控制租约仍独立保留。普通取消不封为加载失败，只有真实准备失败沿原有限报告隔离。整页loading仅用于无既有shell且Root完整的冷入口，已有裁剪shell／换页交接不能因新绑定暂未ready而被重建。Main统一按Host当前已验收context／intent核对准确原页、实际窗口与交接事实；show／restore／focus只是核对触发，不授目标或控制权。发现呈现不一致先退休旧drawn／截图／anchor，再通过仅含准确id／owner／key的私有通知请求Root新revision／现量测bootstrap，不依赖DOM可见性事件；隐藏时待本次通知可消费，非hosted路径保兼容。当前交接忙碌不抢占，同环境失败不轮询或自激重试，旧回执及Host ready不复活旧证明；未知目标不从active／URL推断。稳定native resize仍走原同步几何入口，不刷新／新建网页、转移租约或重放业务。准确Chrome当前frame发出的合法旧rendered回执仅作为失效观察丢弃，不更新新绑定证明或触发绘制；发送方与封闭格式错误仍拒绝，不能用日志过滤代替该边界。首个URL采用在完整副本之外还等待准确Page自己的当前完整原生绘制帧，沿同一取消／超时及fresh ACK，不凭非空图片、DOM-ready或白／灰像素判断内容已显示；该帧不保存／展示，也不授模型观察或系统跨surface原子保证。

返回Root的关闭交接是短期UI事实，不是Agent授权：Main绑定原Page对象/token、Root frame/epoch、展示owner/context、几何和一次性key，关闭前废旧截图坐标、禁止输入和异步旧布局。原生Chrome保留原顶部条带；准确null意图后仅将同一View收小为覆盖nonce的保守矩形，不能安全估算则保原strip，原receipt坐标及授权不变。目标Root完整nonce帧及随后清除nonce的完整非透明帧按同一有序订阅确认后，Main才隐藏并真实销毁原页、撤下条带。UI卸载期间仅准确closing事实可将未销毁live页保于Root下并由原生盾保护；逻辑presentation/active已清，截图坐标仍失效，取消同步撤临时像素与盾，不能借此扩到跨scope保页或把visible当lease。scope/context、Root、页面或尺寸变化取消准确准备；旧key、迟到帧和重复完成不能触发关闭。未知关闭只读核当前页，不重发。该帧证据不成为模型观察，不保存或展示旧截图，也不证明系统各surface原子提交。

下述已发布的受管Browser与手动WebContentsView隔离合同尚未整体替代。当前未提交分支按用户要求尝试统一页面owner，新增Main与paired Service之间的临时私有单页控制通道；公共Tool/Protocol版本和原权限判断保持；Runtime新增的受信只读work资格接缝不授予派发权，renderer不取得endpoint/target/任意JS控制。Job只拥有daemon/provider与租约，不拥有共享renderer；光标和工具卡片不提供操作权限。历史的冻结备注、异步 Agent 请求人工及主动交接已有代码/mock；最终Native资格仍未取得，不可发布。通用可信Action定义可显式声明有限runControl，活动owner下只串行派发该类控制响应，完整鉴权与未知清理门禁保持，且禁止创建新工作/Question；普通Action队列不变。Browser请求记录和有限响应Job仍归扩展，人工明确响应才用既有result.include向准确活动原Run投递一次，不伪造输入或复活旧Run。准确源码与mock范围归[Desktop候选](../../apps/desktop/docs/browser.md#普通页面控制租约候选2026-10-27未发布)，长期理由归[proposed Note](../../.agents/notes/proposed/architecture/2026-10-27-native-page-control-lease.md)。

配套 Service 在私有页面申请中携带按原执行归属核实的任务 Run。Main 在取得准确页面租约后记录本机展示顺序，按原 Store 和会话提供任务关联和受限网站图标。Root 通过独立的私有展示通道获取有界的网页预览及相对指针位置。Main 在取帧前后核对当前窗口、发送方、会话选择、原页面、文档和任务，浏览器状态通知不携带预览。预览只在本机内存中保留，不传给模型，不提供网站操作证明、截图坐标引用或授权。任务持有页面时，标签上的 × 只撤下呈现，停止仍走原会话取消流程。卡片只恢复同轮仍存活的原页。窗口记住隐藏标签，本机按会话保留已显示卡片的轮次标识。历史会话还可从主进程核实的工具回执恢复已结束轮次的只读卡片。共享 UI 只接收是否有网页操作的标记。这些展示记录不能授予页面权限、恢复控制或重放操作。普通 Agent 操作期间允许用户直接输入和导航。撤权未完成或状态未知时保留输入屏障，全局模态继续独立拦截用户输入。页面或文档改变时旧观察和在途结果仍按原身份核实。详见[桌面实现](../../apps/desktop/docs/browser.md#后台网页与会话卡片)及[决定](../../.agents/notes/implemented/feature/2026-12-12-background-browser-tabs.md)。

Desktop Main 持有待选的新窗口目标和原生菜单的选择权。待选目标随准确原标签和文档代次保留，面板隐藏期间也可记录。实际执行核对当前人工控制、已呈现原标签、精确会话或本地草稿及文档代次。当前标签的显式导航使用准确待选 HTTP(S) 地址，独立子窗口由原生菜单发放一次性许可并由原网页重新发起。子窗只使用现有 Electron 浏览分区及网页权限，业务页按站点原生回调收到状态，下一轮继续按原页身份核对并读取新观察。 [Desktop owner](../../apps/desktop/docs/browser.md#网页授权子窗口)

Native首次页面授权候选在原browser.open Tool内先取得既有持久Question的原接受事实，才创建browser.session；Tool执行许可与自然语言不替代页面/登录状态授权。Main短期许可固定原请求、页面与选择stamp，原Job通过真实父链消费一次，不扫描别页；提交丢ACK只查询同requestId，取消只清理原未消费许可。私有通道与扩展记录承载该接线，不增公共工具输入、版本或业务表。准确实现与替身验证边界归[Desktop候选](../../apps/desktop/docs/browser.md#普通页面控制租约候选2026-10-27未发布)，旧unknown不因本次修复改写。

## Trajectory 与 Trace 独立消费者边界

Shell 启动由宿主按前后台用途等待，默认续读由 Execution Runtime 在原 Job 上持续等待，受管服务就绪或确认自定义后台进程监听时可返回。监听事实不授予访问权限。补充输入可中断等待，显式等待到期不停止命令。内部等待分段、普通进度和模型预算内的存储分页都不单独触发模型请求。普通 Shell 的 1 MiB 输出保留预算覆盖原 Job 的头尾及省略区间。Store 沿原输出事件顺序发布稳定前缀，原终态前追加省略记录和保留的尾部，公开游标继续读取已发布记录。模型输出预算应用于 `exec_command` 和 `poll_command` 保存并发送给模型的同一输出段。桌面工具卡复用该段，模型副本可将已完成且无剩余页的连续相同行折叠为一行和出现总数。旧回执走原预算投影。Main 在原工具消息核验时准备延迟 Shell 输出，桌面展开直接呈现。完整读取游标仍绑定原 Job 的有界输出记录。采集和呈现的当前合同归 [Jobs owner](../../packages/agent/src/jobs/README.md) 与 [Shell tools](../../packages/agent/src/tools/shell.README.md)。

[Trajectory](../../packages/trajectory/README.md)与[Trace SDK](../../packages/trace-extension-sdk/README.md)是明确新增的两个 workspace，根清单共十包。纯协议保存闭合事件／Evidence／完整性、固定上界分页、原来源身份和确定性投影；SDK公共入口只承担有限消费、broker context与明确ACK／reject，不提供通用CAS／outbox。纯入口不导入Agent、SQLite、Provider、React、Electron或宿主网络／文件I/O；SDK本地打包叶与guest入口分别检查。

[原事务事实／Reader](../../packages/agent/src/trajectory/README.md)仍由原Runtime Store拥有，公开分页每页短事务重新准入，无跨页lease；typed材料按原事件／版本授权，Shell沿原截断预览。备份恢复保原来源，旧格式与缺口不推测完整，Blob ref／GC生命周期不因轨迹改变。

工作台仍是只读消费者：完整前缀投影持安全规范事件／ref及有限时间、usage、压缩 metadata，正文与私有 binding 不进入索引；UI 按首次出现顺序、真实父级和本地组合过滤派生行，不重排并行因果或通过筛选获得新范围。原 Tool 执行参数用独立 `tool_input` typed 材料，Job 程序、Model 私有请求和恢复清单不沿该通道公开；结果 presentation 受原定义／版本白名单约束。事件、Projector、工具定义和 bundle 版本未为展示改造递增，旧 V1 缺字段保持可读／缺失，新材料与未来未知内容按[共享协议](../../packages/trajectory/README.md)和当前读端闭合校验处理。

[Service TraceHost](../../apps/service/src/trace-extensions/README.md)是独立消费者，不进入业务ExtensionHost，不持原Store事务或跨库生命周期lease。授权／consumer queue与独立QuickJS进程负责第三方，可信[OTel adapter](../../apps/service/src/trace-integrations/opentelemetry/README.md)拥有私有去重／open-span／spool，持久接受与远端发送分开。源删除只影响未复制事实／未读材料，不撤销安全副本或回退ACK；任务取消与当前grant继续约束未来外发。无默认正文、身份或隐式Full继承，运营观测约束另见[隐私边界](observability-privacy-operations.md)。

## Agent Plugins 的来源边界

应用连接沿用插件注册。桌面端在主侧栏的「插件」页安装和管理插件及技能，设置只展示列表和切换启用状态。桌面 Main 根据 [Kite 内置清单](../../packages/plugins/src/releases.ts)的条目 ID [解析](../../apps/service/src/agent-marketplace-apps.ts)固定 HTTPS 服务，发布和重开时均按条目与准确版本复验安装内容。每个应用的连接声明从 `0.1.0` 独立编号，与客户端、MCP 协议和第三方服务版本分开。预览期旧记录仅按内置的准确 revision 识别，不能作为新安装来源。普通升级只能选择本机随包声明的最新稳定版本，回退绑定当前注册的上一份准确快照。连接配置或认证方式变化时拒绝直接切换，未知较新版本不提供运行能力，也不覆盖原注册。Web 内容、客户端输入和外来包不能为内置应用指定端点、凭据或认证方式。安装记录只提供已核验版本的来源许可。内置应用使用[桌面配对服务](mcp-authentication.md)管理本配置全局共享的账号，安装、登录、清除和撤销均不需要工作区或会话。账号绑定实际安装实例、服务及固定端点。同一凭据版本的连接验证结果可跨项目复用。桌面卡片按账号与插件就绪状态显示连接，切换会话不触发重连。同一 Store、工作区内的受管插件连接可由其他会话复用。调用方须独立选中相同服务并匹配来源与配置摘要。工具调用和审批归调用方，连接 Job、撤销和停止证明仍归原持有者。工作区拒绝、普通认证 Action、MCP 连接和工具权限仍按原边界生效。其他受管安装继续核对原快照，来源不再提供候选时保留原版本。

会话、受管插件与独立用户设置只通过 `server/discover` 连接支持 `2026-07-28` 的服务。[桌面会话目录](../../apps/service/src/plugin-catalogue.ts)经配对服务核对原 Store、工作区、会话、信任与就绪条件，只访问原受管连接。安装和更新预览只按当前检查标识、版本和已声明的技能名读取候选包正文，不能启用、试用或发布技能。内置远程账号在启动和授权后按 Store 和安装实例独立发现工具。全局引用只标识插件，不授予项目访问权或工具调用权。未授权的内置应用详情仅按版本展示随包工具目录，不发送匿名请求，也不向会话注册工具或技能。授权后，详情优先读取会话目录。已授权的内置应用没有活动目录时，可用[账号工具预览](../../apps/service/src/plugin-account-tools.ts)通过固定 HTTPS 端点短时读取工具名称、说明和读写提示。预览不接受工作区、会话、任意端点或工具参数，不发布可执行目录，也不写入会话就绪状态。桌面预览中的 MCP Skills 列表和正文分别由用户触发，只能选择本次清单中的不透明 ID。目录、来源、版本、授权或连接失效时不能复用原读取。预览不修改已封存技能、模型提示或工具可用范围。

默认 Run 的[统一技能搜索](../../apps/service/src/skill-search.ts)可从当前步骤已选中的在线 MCP 来源读取技能目录。`load_skill` 只按当前 Run 的清单与文件标识读取。目录和单文件分别派发既有 MCP 资源 Action，沿用原权限、审批、取消和来源检查。并发查询只在独立授权后共享同一 Run 与连接的在途目录，每页重新核验来源。只有实际返回的匹配项进入可加载范围。已派发且无法确认结果的调用保留未知状态。远端正文作为外部工具结果保留，不能取得系统指令身份、文件免审或执行权限，连接变化不改写已发前缀。[协议与内容核验](../../packages/agent/src/mcp/README.md)

桌面会话的 `@` 菜单只提供可用引用。带 MCP 的插件须在当前工作区至少有一个已启用且就绪的服务，内置应用还须已授权。授权和连接由插件详情负责，设置窗口不接收连接路由或草稿插入请求。实际发送仍按就绪组件与当前注册核验引用。见[桌面插件](../../apps/desktop/docs/preview-and-plugins.md#native-插件设置)。

更新确认页的 MCP 变化由 Main 根据原登记和准备后的候选计算。Renderer 只得到组件名、前后可用传输类型和凭据声明变化标记。实际端点路径、启动参数和凭据材料沿各自可信边界使用。确认更新后仍须经新版本的来源确认及连接审批。[确认页实现](../../apps/desktop/docs/preview-and-plugins.md#native-插件设置)

配对 Service 在 SQLite 写事务前分段验证 Marketplace 更新和回退的完整候选，摘要和路径核验覆盖 Skill 配套资源。提交时重新检查当前与候选身份、候选文件树的原属性及已封存清单摘要。检查失败或提交前确认取消时保留原版本，后续连接和执行仍需独立许可。验证与实际边界见 [Service owner](../../apps/service/README.md#agent-plugins-受管来源)。

Registry 固定 HTTPS 端点的受支持标头可使用专属系统凭据。配对 Desktop 的[私有 Service 路由](../../apps/service/src/registry-mcp-credentials.ts)核对 Store、工作区、会话和当前启用来源。来源记录只保留经验证的标头名称。凭据组按 Profile、Store、插件与服务器、安装实例、完整端点和准确标头集合一次保存，Renderer 读回存在状态。保存、轮换及清除均独立于 MCP 命令、来源确认和工具许可。已准入的连接 Job 冻结当前材料版本，授权 HTTP 发送前复核来源、材料及完整标头集合，拒绝重定向和新的旧版本派发。已发出的请求仍按原连接语义处理。

本地 Registry 环境变量的材料按准确安装内容保存在独立 Vault 槽。来源层仅持有名称和材料版本，材料变更使旧来源观察失效。已经准入的 STDIO Job 最后核对来源和材料，将应用环境经 guardian 私有帧交给该制品的固定启动器。固定启动器为依赖安装另建环境，完成入口校验后才给最终应用传入整组值。Service 在原 guardian 确认结束后回收自己拥有的安装目录。协议、工具定义及持久过程证据沿原边界。[Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

固定 Registry 启动器的依赖或入口错误只采用准备阶段保留的退出值。已有 guardian 停止证据确认原启动器结束后，连接执行器才采用该原因并沿原 Action 和 Job 返回。最终应用的退出不会作为准备失败。结果未知、取消及普通 STDIO 源继续沿原连接语义。[Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

受管插件的安装状态与目录独立，以原子当前记录选择固定内容。Skill 已封存的精确路径可读到保留的不可变版本。停用和卸载会阻止新来源选择与连接，重新启用、版本更新及变更受管运行镜像均不能沿用失效的 MCP 来源许可。配对 Service 的插件更新与恢复在选中 Store 的短写事务内核对候选元数据摘要，再切换准确版本指针。活动 Run、待处理 Command 和未收束执行继续阻止切换。仅豁免由本进程生命周期确证、SQLite 复验身份的所选插件空闲连接 Job，原 scope 先封住新请求，发布后事务外停止并核对原持久结果。未知结果保留原隔离。新工作以同一 Store 写入准入。完整边界与验证见 [Service owner](../../apps/service/README.md#agent-plugins-受管来源)。

停用插件与切换包内组件在写锁内核对原 Store 和准确注册并保存开关，活动任务可继续。若停用了 MCP，原连接范围在写入前隔离，确认写入后由原生命周期核实连接关闭。卸载在写锁内核对目标安装并隔离该插件的新连接，锁外停止其持有的连接，再持锁复验准确注册后撤下安装。其他任务与连接继续各自运行。停止未知时保留原注册和原连接隔离。移除后的 Worker 清理已撤下的确切目录和运行数据。凭据及来源许可仍采用各自原入口。[Service owner](../../apps/service/README.md#agent-plugins-受管来源)

插件导入属于桌面 Host 配置。直接导入的 GitHub 插件包采用 Agent Plugins 1.0，独立 Skill 经其校验入口发布。原 Run 的封存引用绑定受管插件的确切内容与技能相对位置。当前工作只可选择经校验、已安装并启用的 Skill。插件 MCP 核对安装许可及工作区决定，连接和工具调用分别授权。停用或卸载会阻止原绑定进入新的连接和工具派发。显式更新保留插件的启用状态，新版本重新核对来源许可。用户独立配置和原回执的历史读操作各自受原来源管理。[Service owner](../../apps/service/README.md#agent-plugins-受管来源)

本机 Git 不可用或拉取失败时，桌面宿主可使用 GitHub 归档取得仓库内容。指定提交在两条路径中均须核对，取得文件后仍执行同一包校验和发布流程。包内容和 Renderer 无法提供 Git 配置或凭据。见 [Service owner](../../apps/service/README.md#agent-plugins-受管来源)。

包内 STDIO 使用既有本地 MCP 生命周期。导入和来源确认只保存配置与决定，已准入的连接 Job 复核安装快照后才交给 guardian。启动时提供原包根及独立的数据目录，继续沿准确工作区来源和独立工具权限处理派发。

Registry 的本地应用参数由配对 Service 核对固定分发、准确安装实例与当前工作区后整组保存。缺必填项时只投影待配置的来源。已保存值影响工作区读集和运行摘要，原审批不能授权修改后的启动。宿主以有界结构化参数组装固定版本的应用 argv，不借参数修改下载器或环境。具体配置、回退和验证归 [Service owner](../../apps/service/README.md#agent-plugins-受管来源)。

受管 Registry 的固定 Node、npm 和 uv 从已验证的制品库存选取。确认准备 Python 只授权在 Profile 校验并发布固定解释器。私有操作按原 Store、会话、工作区、插件版本和服务器身份重新核对，准备前后的工作区来源授权按原 Store 语义复核。隐式解释器下载关闭，连接 Job 准入后校验解包材料和绝对启动态，随后仍由 guardian 和原工具审批控制。目录与 Renderer 只取得用户所需的结果与分发元数据。[Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

注册进度是原桌面操作的展示事实，按代次、Store、工作区和操作 ID 投影。已安装结果来自原仓库当前记录。核对操作只读，回执缺失或记录无法读取时不能作为再次写入的依据。

桌面 Main 核对插件操作的选择范围，插件 Worker 读取归档、发布同名仓库目录或清理已移除的文件。发出写入后，Main 在关闭时等待原操作结算。卸载允许与会话执行并行，新查找按当前注册生效，执行中的原绑定仍走原权限和结果核验。文件占用时根据当前注册是否撤下反馈删除结果。历史封存技能只能读取仍存在的准确版本。[存储与恢复](../../apps/service/README.md#插件本地目录)
