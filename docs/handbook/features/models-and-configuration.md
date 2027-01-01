# 模型与配置

## 生成图片

选择本机 ChatGPT 登录或 OpenAI 连接后，可直接说“请生成一张蓝色风筝飞过湖面的水彩画”。对话模型可以调用 `generate_image`，每次按文字描述生成一张 PNG。OpenAI 的 Chat Completions 和 Responses 两种对话协议都可使用。OpenAI-compatible、DeepSeek 和 Ollama 不会自动获得这个工具。

**OpenAI 自动选择最新版。** 每次生图获准后，Kite 向当前连接查询模型目录，选择版本号最高的 GPT Image 正式版。同版本优先 Sunburst。目录新增支持的正式版本后，下次生成就能用，无需重启或刷新设置。此查询不修改模型列表或对话模型。目录不可读、超过 3 秒或没有可识别的生图型号时，默认请求 `gpt-image-2.6-sunburst`。对话模型列表的启用开关不影响生图工具的选型，也不会因生图而修改该列表。明确禁用生图工具后不调用。实际生图失败后不会换型号重试。

**本机 ChatGPT** 沿用官方登录通道的 `gpt-image-2` 请求标识，实际版本由登录账户对应的服务决定。Kite 不会借用另一个 OpenAI 连接或 API 密钥。

账户、套餐或自定义地址需要支持 Images 接口，可能另计费用或消耗额度。工具只提交生图描述，不自动附带会话中的图片。本次支持文生图。权限、等待和未确认结果见[生图审批](tools-and-approvals.md#生成图片)。

桌面端可在[会话里看图和另存](../clients/desktop/README.md#提示词与附件)。终端可按文件名导出原图，见 [TUI 导出](../clients/tui/guides/history-and-export.md#导出)和 [CLI 图片命令](../cli/commands.md#导出生成的图片)。

## 图片输入与模型请求

Native 的直接图片输入会把原图作为模型 user 消息的一部分交给所选 Provider；路径引用只作为文本发送。图片识别取决于实际模型和 endpoint，客户端不会把图片能力从名称或思考档位推导出来，也不把不支持图片的请求静默改为纯文本。支持格式、操作和草稿限制见[桌面输入说明](../clients/desktop/README.md#提示词与附件)。

模型选择包括 Provider 与具体模型，相同名称不代表同一请求目标。工具调用、推理深度和上下文能力取决于模型与配置。

每次模型尝试保存已收到的输入、输出、缓存命中、推理、服务端总数及原始用量明细。失败或取消不删除已经返回的统计，也不把用量当作执行成功或工具权限证明；未返回的字段保持未知，原始总数不从缺失的输入／输出拼算。旧记录不追补无法核实的用量。TUI 分别展示最近请求实际输入与下一请求上下文估算；累计实际用量保留统计覆盖情况，三者都不等于账户完整账单。

通过本机 ChatGPT 登录使用模型时，同一会话的模型请求复用缓存路由。其他会话和资料库各自使用独立路由，实际命中量以提供商返回的用量为准。

模型推理发生在模型请求内，工具目录只列可调用的工具。DeepSeek 官方 Chat Completions 连接新产生的思考正文会随模型输出明文保存。在 Desktop 对话中可展开阅读，工具调用后的后续请求也可沿同一模型绑定使用原文。桌面执行轨迹可从请求详情的「用量」查看实际返回的推理量，思考详情展示已保存的思考正文。[执行轨迹](sessions.md#执行轨迹与只读重放)

已有的官方 OpenAI Chat Completions 连接使用 `gpt-6-luna` 执行带工具的任务时，思考档位只支持「关闭」。未指定档位时 Kite 显式关闭推理。指定其他档位的请求会提示不支持，原连接协议和保存的设置保持不变。这项限制只适用于该模型的官方 Chat 连接。

模型请求归档复用相同的图片和历史正文。磁盘空间不足以保存请求时，Kite 停在派发模型前。桌面会提示先释放数据所在磁盘的空间，并核对本轮已保存的工具结果。旧归档的空间可按明确选定的 Profile [离线估算和回收](../cli/commands.md#通用开发入口离线维护)。
## 配置范围

用户主配置为 `~/.kite-code/kite-code.jsonc`，所有 Profile 共享。项目主配置为 `<项目根>/.kite-code/kite-code.jsonc`。主文件支持注释，缺失时使用默认设置。运行时不读取旧项目根文件和 Profile 里的服务定义，旧主配置需要先转换。重复键、未知字段、错误类型和越权项目字段会触发配置错误。

| 配置项 | 省略时 | 项目配置 |
| --- | --- | --- |
| `providers`、`searchProviders` | 空目录，本机登录单独发现 | 禁止 |
| `agent.maxSubagents` | 每个主会话 3 个 | 禁止 |
| `agent.compression.thresholdTokens` | 上下文窗口的 80%，受输入预算限制 | 可覆盖 |
| `agent.tools`、`agent.skills`、`agent.mcp` | all，限宿主已提供且符合准入条件的资源 | 与用户选择取交集 |
| `agent.webSearch` | mode 为 auto，亦可设为 disabled 或 provider 并填写 providerId | 禁止 |
| `network` | 模型使用系统代理策略，网页使用自动出口 | 禁止 |
| `sandbox.enabled` | Windows 沿用已有选择，尚未选择时桌面端首次启动尝试启用。开发版与正式版共享。手动编辑文件后需重启客户端，在客户端内启用则立即生效。见[沙箱服务](tools-and-approvals.md#windows-沙箱服务) | 禁止 |
| `ui` | TUI 语言 system、主题 dark、配色 blue | 禁止 |
| `skillSources` | 空数组，按 ID 登记技能目录，保留来源校验 | 可登记项目技能 |

项目省略某项时沿用用户设置。选择器必须指定模式。列表不跨层拼接，`all` 可带 `exclude`，`selected` 必须带 `include`，`none` 不带列表。空的 include 关闭该类资源。工具和技能按公开 ID 选择。保存后新运行读取新配置，已有会话保留原有工具定义冻结和调用前检查。

```jsonc
{
  "agent": {
    "tools": { "mode": "all", "exclude": ["computer.execute"] },
    "skills": { "mode": "all" },
    "mcp": { "mode": "selected", "include": ["github", "global:docs"] }
  }
}
```

MCP 服务必须支持 `2026-07-28` 的 `server/discover`，仅支持 `initialize` 的服务无法连接。Kite 只支持当前配置格式，不提供旧版配置转换工具。仍使用旧字段时，请按上面的示例重新配置模型和资源选择，并将 MCP 服务定义写入对应范围的 `mcp.json`。

### MCP 服务定义

全局 `~/.kite-code/mcp.json` 与项目 `<项目根>/.kite-code/mcp.json` 使用严格 JSON。只在此定义连接，主配置选择服务。名称区分大小写。裸名优先匹配项目，再查全局，最后查唯一同名插件。项目条目即使停用、无效或尚未批准也会遮蔽同名全局条目。限定引用 `global:名称`、`workspace:名称`、`plugin:插件ID:名称` 不回退。裸名排除所有同名项，限定排除只针对指定来源。项目和用户选择按实际来源取交集。

```json
{
  "mcpServers": {
    "github": { "type": "http", "url": "https://git.example.com/mcp", "auth": { "type": "oauth" } },
    "docs": { "type": "stdio", "command": "/opt/kite/bin/docs-mcp", "args": ["--readonly"] }
  }
}
```

- 每个服务必填 type。enabled 默认 true，timeoutMs 为 1–60000 毫秒，默认 10000。服务键用于引用。设置界面新增的服务还带有宿主生成的 `_kiteSourceCreation`，用于核对原操作回执，请保留该字段。连接权限、审批和登录绑定按 Profile 隔离，切换 Profile 可能需要重新登录。
- stdio 必填绝对路径 command，可选 args、cwd、env 和仅限全局的 envPassthrough。cwd 指定时须为绝对目录。参数和透传列表默认空，env 默认空对象，不能直接写入密钥。
- http 必填 url。全局可配置非秘密 headers、headersFromEnv。auth 缺省时沿用认证发现。显式类型支持 none、oauth，以及全局的 bearer（tokenEnv）和 credential（credentialRef）。OAuth 可指定 scopes 和 clientId，clientSecretRef 只允许全局凭据引用。禁止认证冲突和明文令牌。

例如用户选择 `global:github`，项目只选择 `github` 且有同名项目声明时，两者指向不同来源，最终不选该服务。项目同样写 `global:github` 时才选中全局来源。

TUI 在用户主文件的 ui 分组保存 language、theme 和 colorPreset。语言可选 system、zh-CN、en-US，主题可选 dark、light，配色可选 teal、blue、purple、cyan、mono。界面偏好不改变运行权限。

Provider 凭据通过实际支持的配置和认证入口维护，不在手册示例中填写真实 key。配置错误会阻止相应操作，不能静默切到另一个模型冒充成功。

模型服务明确返回 HTTP 402 时，本次请求按计费失败结束。桌面提示检查所选连接的余额或计费状态。

模型请求与提供商模型目录查询自动使用本机代理：已有 HTTP(S) 代理环境变量时保留其优先级和 `NO_PROXY` 规则；没有代理环境变量时，读取 Windows 系统手动代理或 macOS 网络代理及绕过名单，无代理时直连。通常只需开启系统代理，无须额外设置启动命令。系统自动发现支持无需认证的 HTTP/HTTPS 手动代理，不执行 PAC/WPAD；发现失败、不支持的设置或代理连接失败不会自动改走直连。`network.webFetch` 仍只配置网页工具，不改变模型出口。

系统代理在每次新模型绑定时读取，活动 Run 保留已选择的系统代理；更改设置后新运行采用新设置。新运行保存网络设置摘要，冷恢复发现变化时报告 `recovery_configuration_changed`，需恢复原设置或开始新任务；旧运行没有该摘要时不补造历史网络设置。

项目文件可在 `skillSources` 数组登记技能，每项包含 `id` 和相对项目根的 `path`，可选 `enabled` 和 `digest`。技能登记与 `agent.skills` 选择分开管理。

用户文件缺失且宿主没有其他可用模型时，模型列表为空，不猜测内置模型或改读其他文件；坏 JSONC 显示读取错误并保留原字节。相同模型名称和自定义 endpoint 仍按实际路由身份核对，不能继承其他路由的执行资格。

桌面设置的“模型提供商”打开后自动读取用户文件。已接入的连接排在前面，下方列出可添加的服务商预设。按提供商或模型名称搜索，也可通过筛选图标只看“已接入”或“更多提供商”。点整张连接卡片进入该提供商的详情页，首页不展开模型。即使只有一个模型，也先显示模型列表。模型按准确 ID 归属连接，无法归属的旧模型在“其他模型”中保留。

可编辑的连接在顶部直接显示名称、协议、地址和凭据。连接表单、思考强度和模型列表共享底部的“取消”和“保存”。修改先留在草稿，点“取消”恢复上次确认的配置，点“保存”统一提交。点右上角“×”直接关闭设置，丢弃未保存的提供商草稿。返回、按 Esc 退出编辑或切换分类时，有未保存的修改会询问是否放弃。点放大镜可组合关键词和启用状态筛选，点模型标题旁的启用数量可只看已启用模型，点标签上的叉号清除条件。筛选不影响草稿。

- **模型 ID**可在已接入连接和新增提供商的表格中直接编辑。修改已保存的 ID 时，新值不能为空或与同一连接的其他 ID 重复。保存后，后续请求使用新 ID，别名、开关和模型参数保留，相关角色引用同步更新。若本机定时任务或未结束的定时运行仍引用原 ID，需先调整任务或等待运行结束。
- **模型别名**在可编辑连接的“别名”列填写，保存后桌面模型选择器优先显示别名。可按别名或原始 ID 搜索，清空并保存可恢复原名。别名仅对该连接生效，最多 120 个字符，不能包含控制字符。角色配置和发给提供商的请求仍使用原始标识。
- **启用或禁用**直接使用每行的开关。禁用后仍可调整该模型的上下文长度。
- **上下文长度**可从选择框选取 32K 至 1M 的常用长度，也可以选择“自定义…”并输入正整数 token 数或 `128K`、`1M` 等简写。K 按 1,024 换算，M 按 1,048,576 换算。回车、点击对勾或移出输入框确认，按 Esc 取消。标有“原始值”的选项可恢复继承的长度。数值过小、无法容纳输入时需调大。该值影响后续运行的上下文估算与压缩。
- **删除模型**点击模型行尾、启用开关右侧的移除图标，选择“从列表移除”，保存后只移除该模型并清理对应的禁用记录、上下文覆盖等用户配置引用，其他模型、连接和共用思考强度保留。删除最后一个模型仍保留连接。引用处理与删除整个提供商相同。
- **思考强度**按提供商连接统一配置，至少勾选一档。“全选”恢复全部档位。同一连接下已有及以后添加的模型共用这份选择，单个模型不能单独设置档位列表。即使两条连接使用相同的服务地址，选择也互不影响。桌面对话只提供已勾选的档位，发送时只传当次选定的一档。远端是否支持由提供商决定。

没有可编辑连接表单的模型仍通过模型设置队列按顺序保存启停、上下文和思考强度。仅打开选择框、搜索、滚动和返回都不会写入配置。这里没有全局默认模型选项。宿主管理的字段只读。本机登录通道也可以统一设置思考强度、逐项调整启停和上下文，登录和目录仍由本机管理。

打开页面及保存后会核对本地配置。更新模型列表，或在允许留空的新增表单中直接保存空列表时，会查询服务商目录。本地配置读取失败时会自动重试。独立模型队列中的启停、上下文和思考强度在正常保存及后台核对期间可以继续修改。同一连接或模型下，尚未提交的同字段修改只保留最后一次选择。各项按顺序保存，切换设置分类或关闭设置时先完成已经接受的写入。连接保存与这些写入互斥。若只是等待确认上次保存结果，可以直接关闭，重开后继续核对原提交。核对只查结果，不会重新发送保存。已保存后的临时读取错误会重试对原结果的校验，校验一致才继续队列。明确失败或文件冲突时会丢弃尚未提交的选择，重新读取后可再次操作。保存保留无关注释、字段和其他模型。允许禁用任意模型，也可以全部禁用。禁用的模型从对话可选列表中移除，后续新运行不能使用，Kite 也不会自动替换成其他模型。

删除模型或提供商后，当前运行按启动时的配置继续，历史记录和会话的选模记忆保留。原模型已不可用的会话需要重新选择模型才能开始下一轮。

## 会话标题与自动审批的模型

会话自动标题和内置自动审批使用来源任务开始时选定的模型和连接。执行中的任务不会跟随输入框里的下一轮选择。标题只读取命名所需输入；生成失败保留原占位，不阻断会话。终端命令与其他已接入的风险操作分别使用独立的审核指令，共用本轮绑定的模型；拒绝或技术失败不会授权执行。显式自定义审核器不变。

桌面和 TUI 拒绝含旧 `agent.model`、`agent.modelRoles` 或 `agent.autoApproval` 的配置。原文件保留，请在当前格式的配置中选择需要的提供商，新会话单独选择模型。

## 网页网络配置

通常无需配置，`web_fetch` 默认自动适配[系统代理、Fake-IP 和特定异常 DNS 响应](tools-and-approvals.md)。网络选择在每轮运行开始时固定；更改系统或环境代理后，新运行采用新设置，活动运行继续使用原设置。冷恢复发现出口或解析策略变化时报告 `recovery_configuration_changed`，需恢复原设置或开始新任务。升级前封存的代理 Run 若没有新的自动复核策略，需开始新任务。

特殊环境可在用户级 `~/.kite-code/kite-code.jsonc` 添加 `network.webFetch`。项目 `.kite-code/kite-code.jsonc`、模型工具参数和网页内容不能选择代理、DNS 或安全例外。以下为备用配置，省略 `network.webFetch` 或设置 `"proxy": "auto"` 即恢复自动选择：

```jsonc
{
  "network": {
    "webFetch": {
      "proxy": "http://127.0.0.1:7890"
    }
  }
}
```

`proxy` 也可设为 `"direct"` 强制直连；它只控制传输出口，Fake-IP 的安全解析仍启用。地址只支持无需认证的 HTTP/HTTPS 代理，不填写用户名、密码、路径或查询参数。手动代理使用同一入口处理 HTTP/HTTPS 目标。企业网络需要指定其他可信解析服务时，可加 `"dns": {"url":"https://resolver.example/dns-query","addresses":["真实公网 IP"]}`；地址须填写该服务的公网字面 IP，URL 不含查询或片段，服务支持标准 DNS wire POST 和有效 HTTPS 证书。显式 DNS 用于所有非字面目标；全部结果仍检查私网、保留地址及地址族。

`web_proxy_connect_failed` 表示代理连接或 CONNECT 被拒绝；`web_proxy_auth_unsupported`、`web_proxy_protocol_unsupported`、`web_proxy_pac_unsupported` 分别表示不支持的认证、协议或 PAC 设置；`web_proxy_discovery_failed` 表示系统设置读取失败。`web_dns_unavailable` 表示解析失败，`web_destination_denied` 表示真实目标地址不符合公网要求，`web_tls_failed` 表示代理隧道内的目标 TLS 校验失败。先修复对应网络设置再重试；重复同一 URL 或再次批准不会解决这些失败。远端 HTTP 拒绝仍为 `web_http_failed`，与本机代理审批是不同原因。

## 自动审核配置

旧审核配置拒绝读取。普通调用无需请求审核模型。[需要自动审批的操作](tools-and-approvals.md#权限模式)使用本轮模型。历史审批保留原有状态。

## 生效与限制

模型和推理档位保存为下一次生效的选择。活动轮次当前的模型请求、子 Agent 派发和模型搜索继续沿用已生效的选择。接纳新的引导、明确恢复后开始新请求，或启动新轮次时，主 Agent 与随后启动的默认子 Agent、模型搜索使用同一生效模型。已经派发的请求和子任务按原配置结算。恢复需要接续已封存请求时，先按该请求的配置完成，再将新选择用于后续请求。已禁用的模型不能作为新选择。功能开关启用不替代授权和平台支持；默认关闭的扩展不能凭旧文档推断可运行。

在全局 `~/.kite-code/kite-code.jsonc` 的 agent 对象中设置 `"maxSubagents": 3` 可调整子 Agent 并发上限。该字段接受正安全整数，省略时为 3。每个主会话独立计算正在运行和已预留的子 Agent 名额，同一会话的不同轮次共用名额。每个新轮次在启动时读取自己的上限。该设置不限制主会话数量，所有会话的子 Agent 合计不设上限，也没有全局并发配置。修改配置后，正在运行的轮次和该轮已受理的子任务沿用原设置，同一会话开始新的任务轮次时使用新设置。有创建工具的主模型请求在尾部收到本轮上限和当前可用名额。配置值无效时，使用该配置的轮次在派发子任务时会说明原因。[创建与续作](execution.md#运行中引导与后台执行)

[V1.3 D17](../../plans/unified-agent-refactor-v1.md)明确退役旧隐式累计预算与隐藏子任务总步数。新 Run 不因累计 turn、模型请求、token、工具调用或产物字节超过旧门槛提前停止；实际 Provider 窗口、并发与明确运行策略仍约束执行。旧 Release Profile/活动 Run 的兼容转换属于历史实现，当前新数据基线不自动迁移旧用户数据。

Kite 在组装主对话请求时将前缀缓存命中放在第一位，必须保持[已发送的请求前缀](../../active/unified-agent-boundary.md)稳定。默认 Kite Service 以会话首次发出的主对话请求固定系统指令。工具定义以工作目录可用时首次发出的主对话请求为准，重开会话后沿用。即使任务启动时目录正常，发出模型请求时才不可用，临时缩减的工具列表不会限制目录恢复后的会话。新增的顶层工具要在新会话中使用。已有 MCP 入口的会话可在下一轮发现新增服务。在设置中停用工具后，旧会话的模型仍能看到工具定义，但再次调用会被拒绝。工作目录失效时，模型只看到当前仍可用的原有工具。目录恢复后，后续正常轮次重新沿用原清单。普通续聊保留已发送的用户消息、助手回复、工具调用和结果。指令文件按下述范围单独组装，其他动态上下文追加到末尾。无法核实已发送的历史顺序或工具绑定时，本次请求会在发送前停止。压缩后从摘要和保留片段继续追加，系统指令和工具定义不变。标题、审批和压缩请求使用各自的指令。

### 个人与项目指令

桌面、终端和其他默认 Kite Service 客户端共享以下规则。新会话在系统提示词之后、对话历史之前，以用户角色提供适用的指令文件。它们不会显示为你发送的聊天消息，也不能代替操作授权。

| 范围 | 文件所在目录 | 何时读取 |
| --- | --- | --- |
| 个人 | 用户配置目录，默认是 `~/.kite-code/`，同一配置目录的 Profile 共享 | 首次初始化模型上下文 |
| 项目 | 当前执行的工作区或关联工作树根目录 | 首次使用该根目录 |
| 子目录 | 从根到目标位置之间的目录 | 首次通过文件工具访问，或为 Shell 明确指定工作区内的工作目录 |

每个目录均可放置 `CLAUDE.md` 和 `AGENTS.md`，两者同时存在时都读，空文件跳过。冲突时，你当前的明确要求优先，其次是更接近目标的目录规则，项目规则优先于个人偏好。同一目录下 `AGENTS.md` 优先。Kite 会把适用范围与顺序交给模型，权限、审批等仍由运行时执行。其他产品的用户配置目录不会自动加载。

参数无效、权限拒绝、派发前取消或最终派发失败的读取不会激活目录指令。例如，首次实际派发读取 `src/ui/main.ts` 后，模型会在下一次推理时收到 `src/` 和 `src/ui/` 中适用的规则。获准写入、编辑或在指定目录执行 Shell 时，如果发现模型还没看到的新规则，Kite 会在执行前让模型重新判断。新请求仍按正常流程检查权限，可能再次需要审批。目录规则只适用于该目录及其后代。同一任务保留访问过的目录，下一轮独立任务按需重新激活。Kite 不会递归扫描仓库，也不会从聊天、搜索结果或任意 Shell 脚本推断修改目标。工作区外的文件不会触发指令加载。

会话会保存各目录首次读取的结果，包括当时没有指令文件的情况。重开、恢复或压缩后仍沿用已保存内容。即使已访问的目录被移动，同一任务仍保留原作用域的规则，不会自动将它们应用到新路径。摘要请求不单独注入这些用户级指令文件。修改、添加、删除已经检查过的指令文件后，新建会话才能看到变化。尚未访问的目录在首次访问时读取当时的内容。新建子任务会继承主会话已经保存的基础指令和子目录快照，包括当时没有指令文件的目录。子任务只在自己的操作涉及相应目录时激活规则。主会话尚未检查的目录由子任务首次访问时读取。分叉会话沿用分叉点已保存的规则。已使用用户级规则但缺少目录激活标记的旧任务，会从原模型请求恢复已确认的目录规则。更早使用系统指令的会话保留原有系统指令，切换工作树后单独提供目标工作树的根目录规则。

请使用普通 UTF-8 文件。Kite 会校验目录边界、链接和文件身份。读取失败时，请检查文件权限、编码及路径后重试。请勿在指令文件中放入密钥。

Kite 自动读取每个文件的前 64 KiB，保留完整的 UTF-8 字符。每次请求中，个人、项目和已激活目录的指令合计最多占模型上下文窗口的 10%，上限为 16,384 Token。窗口未知时使用 16,384 Token。Kite 按本地估算计入路径、格式和提示，实际模型计数可能不同。

超限时优先保留更深目录的规则，同一目录优先保留 `AGENTS.md`。剩余空间可以容纳部分正文时，Kite 保留开头并标记截断，向模型提示省略情况。请把关键规则写在文件开头。原文件不受影响，按需读取原文件仍需遵循工具权限。子任务按自己的模型窗口计算预算。

### 上下文压缩

默认 Service 在同一任务中自动压缩。压缩水位默认为模型总窗口的 80%，向上取整。例如窗口为 1,048,576 token 时，默认水位为 838,861 token。未声明窗口时按 256K（262144 token）估算。有明确输入预算时，用模型窗口减去本次输出预留和安全余量计算可用输入，自动水位最高取这个值。模型容量只接受 `contextWindowTokens`。摘要交接原目标、已完成结果和仍待处理的要求，原历史继续可查。

自动优化与自动摘要共用同一有效压缩水位。预计输入连同安全余量未达到水位时，默认 Service 保持已有请求前缀。达到水位后，先检查能否省去重复的工具正文。最近三个工具批次保留原样。更早的成功文件读取可用后续完整读取的执行引用标出同路径、同行号、内容一致的区间，差异行仍保留。已成功结束并读完的 Shell 输出可用重复次数表示连续相同的行。通过 Shell 搜索、列目录或执行其他命令时，如果两次成功执行从头到尾返回的长文本完全一致，较早的正文可改为指向后一次完整输出的引用。每次命令、执行状态和分页信息仍保留，截断或分段读取的输出不跨作业复用。优化不额外调用模型，原始记录仍可查。

默认自动摘要由模型根据任务组织，保留有用的结论并区分已核实的结果和推断。恢复时以摘要覆盖范围之后的原始消息和最新回执为准。空间允许时会附带少量已核实的文件修改、Shell 状态、读取路径和行范围。命令和文件修改各自保留观察顺序，模型可结合修改内容判断是否需要复验。历史记录只说明当时发生过什么，不能证明当前文件内容或任务完成情况。

普通工具回执不附加读取次数、目录顺序或重复提醒。新摘要不会根据提到的文件名自动拼回早期文件全文。需要核对当前实现时，模型仍可按权限重新读取。旧压缩点保留其原有展示以便验证和恢复。

优化收益按整次请求能净省的输入 token 判断，计入替代正文的引用和标记。预计必须至少节省压缩水位的 30%（最低 2,048 token），且优化后连同安全余量不超过水位的 75%。有可复用的实测输入时，Kite 以原请求投影和本地估算中较小的值核算最低节省量。即使命中缓存，输入仍占上下文窗口。费用和缓存命中量不参与选择。

只精简可以准确还原来源或重复次数的内容，不靠删除独有信息凑足节省量。达不到条件就保留原文，交给模型摘要流程处理。前后数字为估算，不能直接证明回答更准确。手动压缩和明确超限恢复仍直接使用原流程。

后续自动生成摘要时，Kite 会尽量沿用已经核实的重复区间引用和折叠日志。引用的原文必须完整出现在这一次摘要输入中。如果原文留在近期对话里、已经被截短或无法核实，Kite 会先恢复对应的原始内容，再按摘要容量决定是否截取片段。原始工具记录仍可查。

当前任务的原始要求、有效引导、父 Agent 的实际委派和显式续接的前一任务原文按来源和顺序保留。已完成的独立任务可由摘要和近期历史交接。尚待下一次模型使用的最近完整工具批次和已纳入的子 Agent 回报优先保留。必要内容和摘要接近容量时，普通近期历史和可选 Skill 资料共同让出空间，后续请求使用压缩发布时选定的额度。较新的纠正继续生效，后续执行沿用原任务的权限和次数限制。摘要交接过去事实，原始输入、工具与子 Agent 回执仍可在执行记录中查看。

官方 OpenAI Responses 自动摘要在输入预算允许时可复用前次请求中仍然相同的工具定义，以提高缓存复用机会。摘要期间禁止调用工具，实际缓存命中量以提供商回执为准。

手动和自动压缩都只将文字和可核验的来源交给摘要模型。历史图片的交付尚未确认时，仍可压缩已有文字。原图留在会话历史，当前轮仍需使用的图片连同完整工具批次留在模型窗口。摘要发布后，后续请求使用摘要和保留内容组成的新上下文。

摘要指导保留修改文件路径、已知 Agent／Run 归属、原执行回执、Shell 操作引用、验证结果和未知效果；它不保证任意多轮摘要完全保真。同一获批轮次压缩后的计划进度由运行时从原记录恢复，缺少旧操作引用和结果时，模型没有任务全量回执检索工具；只能通过已有读取工具和保留的准确引用恢复，否则报告证据不足，不能重跑效果。持久历史仍在不表示每次模型都会看到全部旧 Tool 正文；Shell 与外部编辑没有逐文件捕获时，当前文件或累计 diff 也不能证明谁修改过它们。

可在用户配置 `~/.kite-code/kite-code.jsonc` 中设置正安全整数 `agent.compression.thresholdTokens` 以覆盖默认比例，项目设置可覆盖用户设置。有效水位仍受已知可用输入限制，活动 Run 使用开始时冻结的设置。以下配置指定 131072 token 的维护水位。

```jsonc
{
  "agent": {
    "compression": {
      "thresholdTokens": 131072
    }
  }
}
```

自动摘要须实际缩小上下文。维护效果不足时，仍可用的原窗口继续执行。已知容量不足时，缩短后的请求必须满足实际输入预算。供应商明确拒绝上下文超限时，同一次模型决策最多派发一次更小的业务请求，进程恢复也沿用该记录。若摘要期间收到有效更正，先应用更正再继续压缩。必需原文与待用结果仍放不下时，Run 以容量原因结束。

自动压缩的已知失败或中断保留旧上下文，不发布半份摘要，也不永久禁用压缩；同一未变化上下文只让出一次普通决策边界，之后仍可再次触发，新增上下文也可直接重试。明确取消 Run 或子 Run 到期仍终止该次执行；存储损坏、未知派发和无法核实的发布不能冒充安全压缩失败。真实 Provider 窗口／输出能力仍约束单次请求。

点击“新增提供商”或直接选择[服务商预设](#服务商预设与套餐)可填写连接。预设只用于填表，保存前不会创建连接。同一种模板、同一地址可以添加多个独立命名的连接；修改名称、地址、协议或凭据不改变连接身份与既有模型 ID。读取设置不会改写配置文件。使用旧版顶层字段时，需先按[配置范围](#配置范围)更新文件。

新增和编辑使用相同的模型列表。新增时可点“更新模型列表”批量填入模型，或点“添加模型”在列表顶部新增一行，填写名称并选择上下文长度和启用状态；点“添加一行”可同时准备多行模型，每行独立设置名称、上下文和是否启用，确认后一次加入草稿。按名称搜索后，能逐行设置上下文长度、启用模型或移除误加的条目。更新只补充新 ID，保留已有选择。点“保存提供商配置”才会一起写入连接和模型设置。取消新增会丢弃草稿。

新增在设置内容区完成。点卡片上的“更多操作”可以直接进入同一提供商详情页编辑连接，也能发起删除。删除使用窗口级确认弹窗，正文显示受影响的关联模型数量。确认后重新核对配置和引用，受阻原因通过 Toast 反馈。删除成功后，本机引用被删模型的定时任务自动暂停并清空模型和思考档位。已暂停的任务也会解绑。任务内容、计划和历史保留，正在执行的定时运行继续。重新选择模型并保存后可手动启用。删除移除该连接、共用的思考档位选择及其模型配置，不自动选择替代模型，不撤销系统凭据库中的秘密，也不更改其他连接；旧会话的原模型选择和历史不会被改写，后续需要使用可用的明确路由。未知删除结果仍须查询同一原提交。

在已配置的提供商详情页点“更新模型列表”，Kite 使用该连接已保存的地址和凭据查询目录，去重后把新增模型放入待保存的连接草稿，默认禁用。没有新 ID 时不会保存。旧模型即使暂未出现在目录里也会保留，原开关、上下文和思考强度保持不变。本机登录通道只重新读取本机目录。“添加模型”在列表顶部打开一行，可重复点加号填写多个新模型 ID，并为每行设置上下文长度和启用状态；手动新增默认启用。保存时忽略空白行，拒绝包含非法字符、与该连接已有模型重名或在批次内重复的名称。点底部“保存”后全部新模型随本次连接一起写入，原模型保留。已有连接还可通过行尾的移除菜单删除单个模型；未知名称会被拒绝。只清理被删模型及其相关偏好和引用，其他连接与模型保持不变。新增提供商时已经列出模型，只保存列表中的 ID。允许留空的预设可以直接保存以查询目录。如果主动移除了全部条目，需先添加模型再保存。保存成功后进入该提供商详情页。新模型默认禁用，在新增行中打开的开关和选择的上下文长度会随该次保存一并生效；初始设置只接受本次新增的模型名称，已有模型的偏好仍逐项修改。现有用户文件中的 API key 只由宿主私下读取，不进入模型列表、快照或日志。更换 key 时保存到用户级系统凭据库，文件改存引用，提交后清空表单。配置可用不表示远端账户或模型已验证成功。

新建 OpenAI 连接固定使用 Responses，已有 OpenAI 连接按原协议显示，仅可查看。本机 ChatGPT 使用 Responses，由本机登录管理。DeepSeek、Ollama、其他服务商预设和自定义兼容连接均可在“API 协议”中选择 Chat Completions 或 Responses。未设置协议的旧手动配置继续使用 Chat Completions。请按实际地址支持的协议设置，可选择不代表远端一定接受。协议按连接保存，同一地址的两种协议是不同连接；Responses 失败不会自动回退或切换模型。用户 JSONC 的提供商条目可显式设置 `"protocol": "responses"`，基础地址仍填写 API 前缀（例如 `https://api.openai.com/v1`），无需追加 `/responses`。

Responses 使用原有运行、工具授权和定时任务执行链，支持流式文本、工具结果回传、多轮与取消；采用 `store: false`，用于继续推理的加密状态保存在本地私有运行记录中，不展示在输入/输出检查器。切换模型路由、地址或账户后不向新绑定回传旧加密状态。手动配置的 OpenAI 和兼容连接使用提供商 API 凭据。本地模拟服务验证不代表真实付费模型、账户权限或所有第三方 Responses 实现均已验证。

网页搜索默认跟随当前会话选用的模型连接。部分提供商可用同一把模型密钥调用搜索接口。要为所有会话指定搜索提供商，请到桌面「设置 → 工具与能力 → 网页搜索」选择已配置的连接。可用服务、账户条件和备用规则见[网页搜索](tools-and-approvals.md#网页搜索)。

providers 的键是别名，每项必填 type（openai、deepseek、ollama、openai-compatible）。可选 name、enabled、protocol、baseURL、credentialRef 和 models。兼容连接必填 baseURL。连接和模型默认启用。密钥在设置中保存，文件中仅保留凭据引用。模型键是远端模型原名，每项可设置 alias（显示别名）、enabled、contextWindowTokens、maxOutputTokens 和 options。options 支持 temperature、topP、maxOutputTokens 和 reasoningEffort。模型容量和请求输出限制分别配置。以下示例需另行配置凭据。

```jsonc
{
  "providers": {
    "openai": {
      "type": "openai",
      "protocol": "responses",
      "baseURL": "https://api.openai.com/v1",
      "models": { "gpt-5": {} }
    }
  }
}
```

每个会话独立选择模型。桌面新对话沿用本机同一数据源最近一次发送消息时使用的模型和思考档位。消息一经提交就更新记忆，即使发送失败也会保留。仅打开已有会话、切换模型或调整档位不会改变这份记忆。没有可用记录时显示“选择模型”，选定后才能发送首条消息。首次发送保存本会话的选择。再次打开已有会话时恢复自己的选择和思考档位。原选择缺失、已停用或不可用时需重新选择。活动任务继续使用启动时绑定的模型。

终端用 `/model` 选择当前会话的模型。命令行新会话用 `--model <ID>`，API 首次启动通过 `modelId` 指定。继续同一会话时可省略模型，服务会核对当前用户、会话上下文和最近的业务请求。没有可核实的选择时返回 `model_selection_required`。终端、命令行和 API 不自动使用配置文件中的旧默认值、桌面记忆或列表首项。

同一会话首次实际运行后，只能选择相同协议的模型：Responses 会话不能切到 Chat Completions，Chat 会话也不能切到 Responses。同协议内可更换模型和连接并调整推理档位；切换协议需要新建会话。首次运行前可自由选择，尚未生成 Run 的准备失败不会固定协议；已经开始但失败或取消的 Run 仍确定原协议。界面只提供同协议候选，直接 API 和外部配置变化也由服务端校验；旧历史继续可读。

桌面输入区的模型浮层按提供商分组，同一提供商下的同名模型显示路由 ID 以便区分。默认可选「轻度、中、高、极高、Max、Ultar」六档，对应请求值 `low/medium/high/xhigh/max/ultar`。若为所选模型的提供商连接勾选了部分强度，仅按上述顺序提供勾选的档位。上次选择、推荐或模型配置中的档位不在已勾选范围内时跳过该值，优先采用可用的模型配置，再使用「中」或最低可选档位。只有一档时直接显示该档。选中模型后，模型按钮和浮层底部始终显示同一具体档位。当前手动选择、该会话上次实际使用值或新对话推荐优先，其次采用模型配置；均未提供时默认「中」（medium），若目录只提供部分档位且不含中，则采用其中最低的可选档位。无需先调整滑块，发送即携带当前显示的模型ID与具体档位，不存在“未指定”状态，也不把模型服务的隐式默认当作已选值。同连接内切回已读会话时，控件先恢复该会话自己的上次确认值，再后台核对；核对期间保留标签，模型选择与发送等待新读取确认。浮层只保留模型切换与思考程度调节，不显示「配置默认」和「关闭思考」按钮；未限制档位时，旧 `none`／`minimal` 配置继续按原明确值读取和执行。

Kite 对所有模型统一传递所选的 `reasoning_effort` 参数，不按提供商、模型名称或旧 `reasoning`／`reasoningSupported` 能力标记隐藏选项或拒绝合法档位。模型服务决定是否接受、忽略或拒绝参数；拒绝时如实显示该次请求失败。桌面将已解析的具体档位显式传入本次发送；未传档位的直接API请求仍沿用模型配置或提供商默认值。桌面端在当前会话切换模型时保留正在显示的档位，包括未手动调整过的默认值。若目标模型或连接不提供该档位，优先选比它低的最高可用档位，例如从 Ultar 降到 Max。没有更低的可用档位时才按上面的规则重新解析。刷新页面后从已保存的来源恢复；桌面端另按上文保存全局新对话推荐。它随原始开始／后继输入冻结到实际请求，不写全局配置，不改变活动运行；子任务仍按自己的角色配置选择。

设置保存分别显示凭据保存与配置发布结果。配置已发布但刷新失败时可重新读取；凭据已存而配置未发布时保留各自事实。结果未知只允许显式查询原提交，关闭面板或刷新不解除等待，不会自动重发或回滚。冲突需重新读取配置后提交新的明确意图。

统一 Agent 开发链路可在兼容模型 options 中设置推理强度，并为每个执行保存实际采用值；已开始的执行保留原选择，后续执行采用新配置。可传输的选项不保证远端模型接受，拒绝会如实显示失败。完整模型发现、输入区选择和设置界面范围仍按[实施进度](../../plans/unified-agent-refactor-v1-progress.md)逐项验证。

新的统一 Agent 压缩保存实际摘要模型请求、覆盖范围和来源，保留原历史。摘要在后续输入中作为低权限历史数据使用，不授予工具或审批权限；压缩命令已受理不表示摘要已发布。重置前需确认完整展开输入可安全采用，缺少准确预检或预检拒绝时保留当前压缩点，不调用模型。开发 Native 与 TUI 的具体入口及已验证范围见[实施进度](../../plans/unified-agent-refactor-v1-progress.md)，正式入口和真实模型窗口资格单独验证。

CLI 当前拒绝 `--feature` 等已退役覆盖选项。设置操作见[TUI 设置](../clients/tui/reference/settings.md)，命令支持见[CLI 参考](../cli/commands.md)。

统计分别保留累计实际用量、最近请求实际输入和下一请求上下文估算。默认自动压缩以可核实的原请求实测输入为基线，加上新增内容的通用估算；模型／工具或已测量内容变化、重排、压缩和重置使基线无法沿用时全量重估。自定义连接按所选协议识别输入、输出及缓存字段，明确的零值有效。输入总量已包含缓存时不重复累加。字段含义不明时保留未知。内置和自定义模型都按输入内容估算，按连接和模型配置保存校准参数。提供商停止返回可信输入量时，缺少实测基线的请求改用通用估算。已有校准参数保留，取得可信输入量后恢复使用。首次使用和新模型的误差可能更大。自动压缩会额外预留空间，因此可能在显示占用达到阈值前触发。余量不计入显示用量或账单。当两轮实际使用的模型和预设一致时，设置页默认值的变化不会单独导致已保留的推理回复按加密文本大小重新估算。累计统计显示缺失覆盖情况，不等于账户完整账单。

已保存的工具结果统一按原模型实际看到的正文参与上下文估算，主Agent和子Agent共用同一口径，新增工具无需另加统计逻辑。统计数据结构保持不变，相同事实在重启前后应得到相同结果。只读估算不重新执行工具；确实缺少原请求或来源不符时保留未知，不伪造实际用量。

运行中的估算按已确认的历史与工具结果计算。Shell 已返回的完成结果不重复计入。压缩摘要替换历史后，旧窗口的输入不再用作新窗口的基线。新载入的技能、项目指令、工具和运行状态仍可能改变实际请求。每轮结算时会把可核实的上下文估算保存到该轮。服务商后续用量与先前的单项统计矛盾时，不沿用被否定的旧数值。无法核对的估算不会作为已确认的回合统计展示，回复仍可正常保存。重新进入同一会话时，上下文仍对应同一份消息和结果来源，桌面和 TUI 直接读取已保存的数字。后续回合、压缩、重置或回退可改变当前上下文，历史回合仍保留当时的统计。旧回合和无法核实的回合可能没有保存值，当前上下文仍按已知证据估算或显示未知。失败和取消保留已收到的实际用量。

桌面会话摘要的「技能」一项包含可用技能目录，以及当前上下文中的已读技能正文和参考资料。技能读取结果保存后，下一次上下文估算即可体现相关用量。重复读取的简短回执和失败提示按会话消息计入。

「MCP 工具」统计来源已核实的 MCP 工具声明，列表显示已记录的模型可调用名称。其余工具声明计入「系统工具」。桌面「系统提示词」一项合计系统引导、已进入上下文的项目指令、计划和运行状态。「会话消息」包含所选历史及其中普通工具结果。桌面顶部优先沿用可核实的模型实际输入并估算新增内容。五个分项按本地估算的比例分配该总量，包含图片的近似用量。旧记录的独立分项合计与总量不一致时会标明。

## 服务商预设与套餐

在桌面端进入 **设置 → 提供商与模型 → 新增提供商**。预设会填入名称和默认协议，提供通用服务地址或账号专属地址示例，并提示密钥来源。切换预设会清空未保存的密钥、模型列表和各项模型设置。已有连接可编辑；TUI 和 CLI 读取相同的用户配置。服务商的价格、剩余额度和账户资格以其控制台为准，Kite 不查询套餐余额，也不会在套餐失败后改走按量 API。

普通 API、预付资源包和编程订阅是三种不同的情况。以百炼为例，[通用资源包和节省计划](https://help.aliyun.com/zh/model-studio/savings-plan-and-resource-package)继续使用普通 API 的地址和 key，由百炼在结算时抵扣；Token Plan 和 Coding Plan 各有独立地址和专属 key。MiniMax M Plan 的地址与普通 API 相同，按哪种方式计费由 key 决定。

| 服务 | 普通 API | 编程套餐与限制 |
| --- | --- | --- |
| Kimi | [开放平台](https://platform.kimi.com/docs/api/chat)，中国站 `https://api.moonshot.cn/v1`，默认 Chat Completions。 | [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code/models.html)，中国站 `https://api.kimi.com/coding/v1`，默认 Responses。用 Code 控制台 key，按档位填写准确模型 ID；海外账户按官方地址修改。 |
| DeepSeek | [官方 API](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) `https://api.deepseek.com`，Chat Completions，按用量从充值或赠送余额扣减。 | 经其他平台订阅的 DeepSeek 模型使用对应平台的连接和 key，例如 OpenCode Go。 |
| 智谱 GLM | [标准 API](https://docs.bigmodel.cn/cn/api/introduction) `https://open.bigmodel.cn/api/paas/v4`，Chat Completions，手填模型 ID。 | [GLM Coding Plan](https://docs.bigmodel.cn/cn/coding-plan/quick-start) 的 Chat Completions 地址为 `https://open.bigmodel.cn/api/coding/paas/v4`，Responses 地址为 `https://open.bigmodel.cn/api/v1`。个人、团队和标准 API 新签发的 key 互不通用。官方限定使用[指定工具](https://docs.bigmodel.cn/cn/coding-plan/tool/others)，Kite 未列入，故不提供该套餐预设。 |
| 阿里云百炼（千问） | [北京地域](https://help.aliyun.com/zh/model-studio/base-url) `https://dashscope.aliyuncs.com/compatible-mode/v1`，Chat Completions，使用通用 key。 | [Token Plan 与 Coding Plan](https://help.aliyun.com/zh/model-studio/more-tools) 分别使用 `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` 和 `https://coding.dashscope.aliyuncs.com/v1`。按套餐填写专属 key 和模型 ID，仅用于交互式开发，不用于后台定时任务或批量脚本。 |
| 小米 MiMo | 按量 API `https://api.xiaomimimo.com/v1`，默认 Responses，使用 `sk-` key。从[模型目录](https://mimo.mi.com/docs/en-US/api/model/list-models-get)勾选对话模型，或手填模型 ID。 | Token Plan 默认填入中国集群地址 `https://token-plan-cn.xiaomimimo.com/v1` 和 Responses。以套餐控制台显示的 OpenAI 兼容地址为准，使用个人 `tp-` 或团队 `ttp-` key，选择或填写套餐可用的模型 ID。 |
| MiniMax | [中国站 API](https://platform.minimax.cn/docs/api-reference/text-openai-api) `https://api.minimax.cn/v1`，Chat Completions，使用按量 key，可[查询模型目录](https://platform.minimax.cn/docs/api-reference/models/openai/list-models)。 | [M Plan](https://platform.minimax.cn/docs/m-plan/other-tools) 使用同一地址和订阅 key。旧 Token Plan 的续订及升级以[官方安排](https://platform.minimax.cn/docs/m-plan/token-plan-notice)为准。 |
| 火山方舟（豆包） | [北京地域 API](https://docs.volcengine.com/docs/ark/ai-tools-other-tools) `https://ark.cn-beijing.volces.com/api/v3`，Chat Completions，手填已开通的模型或接入点 ID。 | [Coding Plan](https://docs.volcengine.com/docs/ark/coding-plan-personal-faq) 与 [Agent Plan](https://docs.volcengine.com/docs/ark/agent-plan-personal-zcode) 分别使用 `https://ark.cn-beijing.volces.com/api/coding/v3` 和 `https://ark.cn-beijing.volces.com/api/plan/v3`。按套餐使用对应 key 和官方支持的工具；Kite 未确认套餐资格，暂仅预设普通 API。 |
| Grok (xAI) | [xAI API](https://docs.x.ai/developers/quickstart) `https://api.x.ai/v1`，默认 Responses，使用 API Console key。 | Grok 或 X 客户端的会员凭据不填入此预设。 |
| OpenCode Go | Go 与 [OpenCode 按量 API](https://opencode.ai/docs/console/harnesses) 使用不同的地址。 | [Go](https://opencode.ai/docs/console/go/) 使用 `https://opencode.ai/inference/go/openai/v1` 和已订阅工作区的 API key。默认 Chat Completions，也可选 Responses。按[官方目录](https://opencode.ai/inference/go/v1/models)手填原始模型 ID，无需添加 `opencode-go/` 前缀；超额后是否扣工作区余额由 OpenCode Console 设置决定。 |

地区和套餐要与密钥一致。Kite 还预填了 [Kimi 国际站](https://www.kimi.com/en/help/kimi-code/faq)、[Z.AI](https://docs.z.ai/guides/capabilities/mcp-call)、[MiniMax 国际站](https://platform.minimax.io/docs/api-reference/text-openai-api)、[百炼中国香港、新加坡和美国](https://help.aliyun.com/zh/model-studio/base-url)、[MiMo 新加坡和欧洲集群](https://mimo.mi.com/docs/en-US/tokenplan/Token%20Plan/subscription)、[OpenCode 按量 API](https://opencode.ai/docs/console/api/inference/) 及 [BytePlus ModelArk](https://docs.byteplus.com/en/docs/ModelArk/base-url-and-authentication) 的地址。

### 其他模型预设

在「提供商与模型」搜索品牌，再选择地区或套餐。同一品牌可保存多个连接。下表列出模型连接，是否可作为独立的[网页搜索提供商](tools-and-approvals.md#网页搜索)取决于服务能否复用模型凭据直接搜索。

| 服务 | 接入说明 |
| --- | --- |
| [百度千帆](https://cloud.baidu.com/doc/qianfan-api/s/wmwbl48n4)、[腾讯混元](https://cloud.tencent.com/document/product/1729/116755)、[腾讯云 TokenHub](https://cloud.tencent.com/document/product/1823/130078)、[华为云 MaaS](https://support.huaweicloud.com/model-call-maas/model-call-021.html) | 按开通的服务和地域选择模型密钥，TokenHub 区分国内和国际站。 |
| [阶跃星辰](https://platform.stepfun.com/)、[美团 LongCat](https://longcat.chat/platform/docs/APIDocs.html)、[百川](https://platform.baichuan-ai.com/docs/medical)、[讯飞星火](https://www.xfyun.cn/doc/spark/HTTP调用文档.html) | 星火 HTTP 接口在密钥栏填写 APIPassword。 |
| [硅基流动中国站](https://docs.siliconflow.cn/docs/usercases/use-siliconcloud-in-KiloCode)及[国际站](https://www.siliconflow.com/zh-tw/blog/openai-sdk-siliconflow-compatibility-checks)、[魔搭](https://www.modelscope.cn/headlines/article/436665)、[Gitee AI](https://ai.gitee.com/topics/ai4science)、[派欧云](https://ppio.com/ai-computing/llm-api)、[SophNet](https://sophnet.com/docs/component/API.html)、[七牛云](https://developer.qiniu.com/aitokenapi/13379/real-time-ai-interface-api)、[302.AI](https://doc.302.ai/147522041e0)、[AIHubMix](https://aihubmix.com/) | 使用所在平台的访问令牌或 API key。聚合平台的密钥只用于该连接。 |
| [Anthropic Claude](https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk)、[Google Gemini](https://ai.google.dev/gemini-api/docs/openai)、[Mistral AI](https://docs.mistral.ai/inference/conversations/chat-completion)、[Cohere](https://docs.cohere.com/docs/compatibility-api)、[Upstage](https://console.upstage.ai/docs/capabilities/generate/chat) | 通过各家的 OpenAI 兼容接口接入，支持的工具和参数以该接口为准。 |
| [Perplexity](https://docs.perplexity.ai/docs/agent-api/quickstart)、[Ollama Cloud](https://github.com/ollama/ollama/blob/main/docs/api/introduction.mdx)、[Jina AI](https://jina.ai/deepsearch/) | Perplexity 默认用 Responses，填写 Agent API 的模型 ID。Ollama Cloud 需云端密钥。Jina DeepSearch 可填 `jina-deepsearch-v1`。 |
| [OpenRouter](https://openrouter.ai/developers)、[Groq](https://console.groq.com/docs/tool-use/overview)、[NVIDIA NIM](https://build.nvidia.com/z-ai/glm-5-3-flash/apireference)、[Cerebras](https://inference-docs.cerebras.ai/resources/glm-47-migration)、[Together AI](https://docs.together.ai/docs/openai-api-compatibility)、[Fireworks AI](https://docs.fireworks.ai/tools-sdks/openai-compatibility)、[SambaNova](https://docs.sambanova.ai/docs/en/integrations/vscode) | 核对该平台可调用的对话模型及完整 ID。 |
| [Hugging Face](https://huggingface.co/docs/inference-providers/tasks/chat-completion)、[DeepInfra](https://deepinfra.com/blog/qwen3-8-27b-deepinfra)、[Novita](https://novita.ai/docs/api-reference/model-apis-llm-create-chat-completion)、[Vercel AI Gateway](https://vercel.com/i/openai-compatible-api)、[Nebius](https://docs.tokenfactory.nebius.com/fine-tuning/deploy-custom-model)、[Chutes](https://chutes.ai/docs/inference/chat-completions/) | 使用具有推理调用权限的令牌，保留模型 ID 中的组织名前缀。 |
| [Amazon Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html)、[Azure OpenAI](https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle)、[Cloudflare Workers AI](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/) | Bedrock 使用 API key，默认区域为美国东部。Azure 填资源地址及部署名，Cloudflare 填带账户 ID 的地址。 |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat)、[vLLM](https://docs.vllm.ai/en/latest/getting_started/quickstart.html)、[Xinference](https://inference.readthedocs.io/en/v4.2.0/user_guide/client_api.html)、[llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)、[SGLang](https://github.com/sgl-project/sglang/blob/main/docs/docs/get-started/quickstart.mdx) | 本机预设默认不附带凭据。按实际端口调整地址，开启认证时选择填写密钥。 |

OpenAI、DeepSeek、Ollama 与自定义兼容服务仍可选。已有连接点「更新模型列表」会复用原凭据。各预设都可主动查询目录。新增表单提示可留空时，保存空列表会查询目录。其余情况请先更新列表或填写准确的模型 ID。目录接口、工具调用和账户权限由提供商决定。
