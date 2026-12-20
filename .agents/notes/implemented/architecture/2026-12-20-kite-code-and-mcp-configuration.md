# Agent Note: Kite Code 主配置与全局 MCP 服务定义

Status: implemented

## Problem

[用户配置](../../../../apps/service/src/user-configuration.ts)原先支持两种模型格式，启用状态与参数分散。[TUI 偏好](../../../../apps/kite-cli/src/preferences/index.ts)也写同一文件。[MCP 来源](../../../../packages/agent/src/config/mcp-sources.ts)原先跟随 Profile，选择使用内部 ID。用户需要跨 Profile 共享定义，未来各 Bot 独立选择资源，同时保留数据、凭据和审批隔离。

## Decision

主文件、来源、设置和运行绑定已按下述设计重构。[安装版恢复测试](../../../../tests/isolated/unified-agent/profile-mcp-restore.test.ts)已核对新 Store 恢复保留历史私有文件、不覆盖全局声明、项目和凭据重新准入。已确定 Provider 留在主文件、MCP 定义全局化、保留 Profile、统一选择语法、名称优先且支持限定来源、不兼容旧配置。现行行为见[模型与配置](../../../../docs/handbook/features/models-and-configuration.md)和[配置契约](../../../../packages/agent/src/config/README.md)。

### 文件与合并

| 作用域 | 主配置 | MCP 定义 |
| --- | --- | --- |
| 用户 | `~/.kite-code/kite-code.jsonc` | `~/.kite-code/mcp.json` |
| 项目 | `<项目根>/.kite-code/kite-code.jsonc` | `<项目根>/.kite-code/mcp.json` |

Service 统一解析用户根和规范工作区根。TUI、Desktop、设置与运行使用相同来源。文件缺失等同空对象，读取不建文件。主配置用 UTF-8 JSONC，MCP 用 UTF-8 JSON。拒绝非对象根、重复键、未知字段、显式 null 和类型错误。主文件可选 `$schema` 为编辑器 URI 字符串，默认省略，运行时不联网加载。

运行时不读取旧项目根的 `kite-agent.jsonc` 或 Profile 的 `mcp.json`，不做隐式迁移、删除或双写。新路径上的旧字段报错并保留原文件。取消顶层 provider、model、models、modelId、modelOptions、disabledModels 等旧写法、明文 apiKey 和内部哈希 ID 选择。禁止写入快照、工具版本、授权、信任标记或密钥正文。

1. 各层独立校验，按内置默认、用户、项目计算。项目主文件只可写 `$schema`、skillSources 和下表允许的 agent 字段。越界报字段路径错误。未来 Bot 可复用 agent 结构，本次不引入 Bot 层或修改系统提示词。
2. 省略继承，显式 false 生效。普通分组逐字段合并，空分组继承。每个选择器、角色目标、连接、认证都是完整单元，数组不拼接。MCP 同名定义整项遮蔽。
3. 项目资源选择只能缩小用户范围，按解析后的来源身份取交集。用户和项目均不能绕过宿主能力、权限、来源审批和凭据校验。
4. 会话显式模型选择优先于全局默认，限当前会话。请求显式参数覆盖模型默认参数，能力上限不可覆盖。运行开始时冻结有效配置，编辑影响后续运行。撤权仍立即约束调用。冷恢复发现相关配置或绑定漂移时报告 `recovery_configuration_changed`，恢复原配置或开始新任务。

为保留技能安装和设置编辑，用户与项目可另用 skillSources 数组登记来源，默认空。每项要求 id 和 path，可选 enabled、digest、options。agent.skills 只负责选择。网络组保留桌面传输使用的 proxy，默认 system，可设 direct。提供商保存的 efforts 和 searchCredential 是已有设置的连接档位和搜索分类，后者只含引用与类别。MCP 写入保留宿主生成的 _kiteSourceCreation，用于验证原操作回执。

### 用户主配置示例

示例域名、模型和路径仅说明结构。

```jsonc
{
  "ui": { "language": "system", "theme": "dark", "colorPreset": "blue", "interactionMode": "auto" },
  "providers": {
    "lab": {
      "type": "openai-compatible",
      "baseURL": "https://models.example.com/v1",
      "models": {
        "large": {
          "contextWindowTokens": 200000,
          "maxOutputTokens": 32000,
          "options": { "maxOutputTokens": 8192 }
        },
        "small": {}
      }
    }
  },
  "agent": {
    "model": "lab:large",
    "modelRoles": { "fast": { "model": "lab:small" } },
    "maxSubagents": 3,
    "compression": { "thresholdTokens": 131072 },
    "autoApproval": { "timeoutMs": 30000 },
    "tools": { "mode": "all", "exclude": ["computer.execute"] },
    "skills": { "mode": "all" },
    "mcp": { "mode": "selected", "include": ["global:github", "docs"] },
    "webSearch": { "mode": "auto" }
  },
  "network": { "webFetch": { "proxy": "auto" } }
}
```

### 顶层与界面

ui、providers、searchProviders、agent、network 均为可选对象，默认 {}。空目录无手写条目，宿主发现的资源仍按各自准入规则处理。下文除必填和条件必填外均可省略。

| ui 字段 | 值 | 缺省 |
| --- | --- | --- |
| language | system、zh-CN、en-US | system |
| theme | dark、light | dark |
| colorPreset | 1–64 字符的配色名 | blue |
| interactionMode | accept_edits、auto、full | auto，仅作交互偏好，不授予权限 |

沿用 TUI 偏好，客户端只消费支持的字段，保存时保留其他客户端设置。

### providers 与模型

别名、搜索 ID、MCP 服务键均区分大小写，匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`。模型键为非空原始名，可含冒号与斜杠。引用只按首个冒号拆分 `别名:模型名`。沿用[统一用户模型来源](../../implemented/architecture/2026-10-15-single-user-configuration.md)的全局边界。

| providers.&lt;别名&gt; 字段 | 类型和默认值 |
| --- | --- |
| type | 必填。openai、deepseek、ollama、openai-compatible。后者映射内部 compatible |
| name / enabled | 非空展示名默认取别名。布尔值默认 true，false 使整个目录不可选 |
| protocol | chat-completions 或 responses，默认 chat-completions，受适配器校验 |
| baseURL | openai 默认 `https://api.openai.com/v1`，deepseek 默认 `https://api.deepseek.com/v1`，ollama 默认 `http://localhost:11434/v1`，兼容类型必填。禁止用户信息、查询和片段 |
| credentialRef | 默认无，格式为 credential: 后接 UUID。OpenAI、DeepSeek 使用前须有有效绑定，其他按服务要求。缺失标记待认证，不借用其他 Profile |
| models | 键为模型名，值为对象。默认 {}，不自动启用远程目录 |

| models.&lt;模型名&gt; 字段 | 类型和默认值 |
| --- | --- |
| enabled | 布尔值默认 true，与 Provider 启用值取逻辑与 |
| contextWindowTokens | 正安全整数，默认未知。仅压缩估算使用 262144 |
| maxOutputTokens | 正安全整数，默认未知，表示能力上限 |
| options | 默认 {}。下列参数省略时均不发送额外值，使用适配器或模型默认 |
| options.temperature / topP | 有限数，分别为 0–2、0–1，并满足适配器限制 |
| options.maxOutputTokens | 正安全整数，不超过已知上限。容量元数据本身不生成请求参数 |
| options.reasoningEffort | 字符串，限[模型设置](../../../../packages/agent/src/config/model-settings.ts)和适配器共同支持的档位 |

保留键 providers.codex 仅允许 enabled、efforts 和 models，模型由宿主发现，协议固定 responses。模型仅允许 enabled、contextWindowTokens、options，不允许文件定义连接。缺少本地登录时保留偏好并标为不可用。

### agent 字段与覆盖

| 字段 | 缺省与限制 | 项目可写 |
| --- | --- | --- |
| model | 可用的会话选择优先。未配置时按别名、模型名升序选首个启用且可用的手写模型，再考虑宿主本地模型。无候选时提示配置。显式目标失效时提示重新选择，不静默换账号 | 否 |
| modelRoles.fast | 默认无，标题和默认审核跟随当前会话模型。存在时必须有 model，可选 reasoningEffort 和 purposes | 否 |
| modelRoles.fast.purposes | 默认 {}。仅 sessionTitle、autoApproval 两个目标，每个必须有 model，可选 reasoningEffort，格式同上。用途目标整项优先于 fast | 否 |
| maxSubagents | 正安全整数，默认 3，按主会话限制并发及预留名额 | 否 |
| compression.thresholdTokens | 正安全整数。默认 ceil(上下文窗口 × 0.8)，缺窗口时为 209716。显式和默认值都受可用输入预算限制 | 可，项目值覆盖 |
| autoApproval.timeoutMs | 整数 1–2147483647，默认 30000。单请求期限，整个审核最多两倍期限，不改变审核授权 | 可，项目值覆盖 |
| tools | 默认 all，候选仅为当前宿主可选的内置工具 | 可，取交集 |
| skills | 默认 all，候选仅为已发现且准入的技能 | 可，取交集 |
| mcp | 默认 all，候选仅为已启用、已准入且认证条件满足的服务，不触发自动授权 | 可，取交集 |
| webSearch | 默认 {"mode":"auto"}，详见下表 | 否 |

用途覆盖省略强度时不继承 fast 的强度。标题使用目标模型参数，审核支持时用 low，否则省略。禁用审核目标时沿用会话模型，标题目标不可用则保留原标题。自定义审核器不读取该角色。未知角色模型引用或不支持的档位报错。参见[模型角色](../../implemented/feature/2026-12-14-model-roles-fast.md)。

### 搜索和网络

| 字段 | 默认值与约束 |
| --- | --- |
| agent.webSearch.mode | auto 按[搜索路由](../../../../apps/service/src/web-search-configuration.ts)匹配已声明默认模型的可用账号，无唯一目标则不可用，禁止靠模型列表顺序选择付费账号。disabled 关闭，provider 固定目标 |
| agent.webSearch.providerId | 仅 provider 模式必填，为 searchProviders 键。失效不换账号。宿主自动发现的搜索连接由设置保存为具名项 |
| searchProviders.&lt;id&gt;.name | 非空展示名，默认取 id |
| adapter | 每项必填，deepseek-search、perplexity-search 或 openai-search |
| connection | 必填对象。kind 必填，provider 只配必填 providerAlias 引用模型提供商，dedicated 必填 baseURL 和 credentialRef，按适配器校验端点及当前 Profile 凭据 |
| modelId / maxResults | openai-search 必填远端 modelId，禁止 maxResults。另两类只允许 maxResults，整数 1–10，默认 5 |
| network.webFetch.proxy | auto 跟随系统，direct 强制直连，或无认证的 HTTP(S) 代理地址。默认 auto。仅影响网页工具，不改变模型网络 |
| network.webFetch.dns | 省略沿用自动安全解析。指定时必填 HTTPS url 与非空公网 IP 数组 addresses。禁止查询、片段及私网绕过 |

例如以下片段按别名使用已定义且支持对应搜索的账号。

```jsonc
{
  "searchProviders": {
    "search": { "adapter": "deepseek-search", "connection": { "kind": "provider", "providerAlias": "ds" } }
  },
  "agent": { "webSearch": { "mode": "provider", "providerId": "search" } }
}
```

### 统一选择器

[用户配置源](../../../../apps/service/src/user-configuration.ts)把资源规则与模型等装配值分开交给[配置解析](../../../../apps/service/src/configuration/resolve-settings.ts)。同一键名在文件里表示选择条件，在宿主装配里可能表示实际定义，混合会导致覆盖含义不清。新增限制层可以继续对稳定 ID 或已解析的 MCP 来源取交集，无需让每个调用点理解文件结构。每次准入复核都使用新读取的配置，避免复用过期授权。

显式提供 tools、skills、mcp 时必须填写 mode，空对象无效。列表是非空字符串组成的数组，精确匹配，拒绝重复文本、空白项和通配符。引用工具与技能的公开稳定 ID，MCP 使用下述名称。选择不定义资源路径、内容摘要或权限。

| mode | include | exclude | 结果 |
| --- | --- | --- | --- |
| all | 禁止 | 可选，默认 [] | 候选减排除项。新准入资源自动纳入 |
| selected | 必填，允许 [] | 禁止 | 仅指定项，空数组等于 none |
| none | 禁止 | 禁止 | 空集，新资源也不加入 |

未知但语法合法的引用保留并在设置中标注未找到，include 不产生可用项，exclude 在来源出现时生效。多个引用解析为同一身份时去重。入口选择不会绕开现有会话工具定义冻结及调用前复核。

### mcp.json

唯一顶层字段 mcpServers 默认 {}。键是服务名，值按 type 选择下面一种结构。

```json
{
  "mcpServers": {
    "github": {
      "type": "http",
      "url": "https://git.example.com/mcp",
      "auth": { "type": "oauth", "scopes": ["read"] }
    },
    "docs": {
      "type": "stdio",
      "command": "/opt/kite/bin/docs-mcp",
      "args": ["--readonly"],
      "timeoutMs": 10000
    }
  }
}
```

| 通用字段 | 类型和缺省值 |
| --- | --- |
| name | 非空展示名，默认取键，修改不影响引用 |
| type | 必填 stdio 或 http，不猜测，不混用两类字段 |
| enabled | 布尔值默认 true。false 停用该来源，选择器不能重新开启 |
| timeoutMs | 整数 1–60000，默认 10000，沿用[MCP 适配器](../../../../packages/agent/src/mcp/index.ts)调用预算。移除 timeout 和无明确运行语义的 required |

| stdio 字段 | 类型和缺省值 |
| --- | --- |
| command | 必填，展开后为绝对可执行文件路径，不通过 shell 解释 |
| args | 字符串数组，默认 []，最多 128 项 |
| cwd | 绝对目录，默认不指定，由宿主按运行边界确定 |
| env | 非秘密字符串映射，默认 {}，禁止代理和运行时注入变量 |
| envPassthrough | 仅全局，环境变量名数组，默认 []，仅允许宿主显式供应的值。与 env 同名报错，不继承整个进程环境 |

沿用[来源校验](../../../../packages/agent/src/config/mcp-sources.ts)。可展开的 command、args、cwd、env 值和 url 仅识别 `${NAME}`，使用宿主限定的非秘密变量。无默认值语法，缺失或空值使该条不可用。

| http 字段 | 类型和缺省值 |
| --- | --- |
| url | 必填 HTTP(S) 地址，继续应用端点和网络安全校验 |
| headers | 仅全局，非秘密请求头字符串映射，默认 {} |
| headersFromEnv | 仅全局，请求头到宿主环境变量名的映射，默认 {}。与 headers 按大小写无关比较，禁止重复、保留头和认证冲突 |
| certificate | 仅全局 HTTPS，单张公开 X.509 DER 证书的规范 Base64，默认使用系统信任 |
| auth | 缺省沿用受控认证发现。若已配置环境请求头则使用显式环境方式，禁止自动叠加认证。显式对象必须有 type |

| auth.type | 其余字段 |
| --- | --- |
| none | 无，关闭自动发现。可与非冲突的 headersFromEnv 共用 |
| bearer | 仅全局，必填 tokenEnv 环境变量名，替代旧 bearerTokenEnv |
| credential | 仅全局，必填 credentialRef，固定 Authorization Bearer，绑定由当前 Profile 管理 |
| oauth | scopes 默认 []，clientId 默认由发现或注册取得，clientSecretRef 默认无且仅全局可用，必须为凭据引用。项目只允许公开参数，需独立批准和登录 |

headersFromEnv 非空时禁止 bearer、credential、oauth。声明不能指定 Profile、写入 OAuth 令牌或自行声明 trust、tools、enabledTools、disabledTools。沿用[新增服务校验](../../../../packages/agent/src/config/mcp-entry.ts)的秘密、头名、变量名及大小限制。用户文件中的凭据引用仅标识待绑定资源，当前 Profile 无绑定时要求配置，禁止跨 Profile 查找。

### MCP 名称与项目覆盖

- `github` 按精确键查项目，再查全局。项目存在同名条目时整项遮蔽，即使停用、未审批、认证缺失或校验失败也不回退。项目文件整体不可解析时阻断该工作区 MCP 解析，防止误用全局服务。
- `global:github` 和 `workspace:github` 只查指定文件。目标缺失不回退。无项目时 workspace 引用不可用。插件服务保留独立身份，可用 `plugin:<插件ID>:<服务键>` 明确指定。插件 ID 使用已登记的规范 ID，从右侧拆分服务键。裸名无文件定义且唯一匹配插件时才解析到插件，歧义要求限定来源。
- all 对同名普通服务只取默认可见项，保留独立准入的插件项。用户 selected 可显式选被遮蔽的全局来源。项目 all 在用户已选集合上执行排除，不丢失用户显式选中的限定来源。裸名 exclude 排除该键的所有来源，限定 exclude 只排除指定来源。用户与项目同时显式选中同名不同来源时交集为空。两层允许同名多来源并存时，界面和调用按限定身份区分。
- 用户限定全局定义不能把权限带给项目声明。内部身份必须包含来源类型、规范路径或插件身份和服务键，按来源内容、当前 Profile、Store、工作区及有效绑定复核。若现有协议无法区分同名多来源，实施前应拒绝歧义，不能只用名称哈希合并或自行升级协议。

### 项目覆盖示例

接上文用户主配置与全局 MCP 示例，假定项目也定义了 docs 和 github，均已获准。

```jsonc
{
  "agent": {
    "compression": { "thresholdTokens": 96000 },
    "tools": { "mode": "all", "exclude": ["files.write"] },
    "mcp": { "mode": "selected", "include": ["github", "docs"] }
  }
}
```

| 条件 | 有效结果 |
| --- | --- |
| 上述配置 | 模型仍为 lab:large。压缩水位取 96000 并受实际预算限制。工具同时排除 computer.execute 和 files.write |
| 项目同时声明 github 和 docs | 用户选全局 github、项目 docs。项目选项目 github、项目 docs。交集只有项目 docs |
| 项目选择改为 global:github 和 docs | 交集为全局 github、项目 docs，两项分别验证授权 |
| 项目 docs 未审批 | docs 不可用，不改连全局 docs。其他已准入的选中项仍可用 |
| 项目省略 mcp / 设置 selected 加空 include | 前者保留用户选择，后者关闭本项目全部 MCP |
| 全局 github 删除 | global:github 标注缺失，永不改连项目 github |
| 项目设置 providers 或 network | 拒绝配置，展示文件和字段路径，不写盘、不启动受影响的新运行 |

### 写入、失败和恢复

设置编辑沿用读取版本比对、OS 锁和原子发布，保留未编辑字段及 JSONC 注释。全局 MCP 锁必须由用户文件路径决定，跨 Profile 串行。冲突要求重读，写入结果未知时先核实原操作，禁止盲目重试。解析失败不得以空配置覆盖原文。主文件错误阻断依赖配置的操作，保留设置修复入口。MCP 文件级错误阻断相关目录解析，单条服务错误仅隔离该条。客户端显示路径、字段和可恢复原因，不回显密钥。

Profile 继续保存会话、审批、连接、认证绑定和运行数据。全局声明独立于 Profile 备份恢复，恢复单个 Profile 不覆盖其他 Profile 共用文件。保留[原备份决定](../../implemented/architecture/2026-10-07-profile-mcp-configuration-assets.md)的私有资产保护与恢复后重新准入，调整声明归属。旧配置不兼容不等于放宽历史数据保护。

### 显式离线迁移

跨设备升级时可从源码仓库运行[一次性迁移命令](../../../../apps/service/scripts/migrate-configuration.ts)。预览只解析本机配置，显式 `--apply` 才能导入当前设备旧凭据并发布。全局与项目分别执行，已有全局服务文件优先。旧凭据库与独立来源文件保持原状，原地替换前保存私有原文备份，备份可能含明文。每个文件分别比较版本和原子写入，主文件先于服务声明。凭据、授权和登录态不经 Git 同步。[隔离迁移测试](../../../../apps/service/test/isolated/configuration-migration.test.ts)核对预览、重复执行、并发修改、来源隔离与错误保留。

## Alternatives considered

- 启动时静默改写可能把错误 Profile 的服务提升到全局，也会在普通读取时访问系统凭据库。显式迁移允许升级时自动转换一次，日常解析保持单一格式。

- 独立 providers.json 能独立分发模型目录，但增加文件间同步。用户选择主文件保留 providers。
- 纯数组短，但无法同时明确表达未来新增资源是否自动加入和排除规则，采用统一选择器。
- 所有引用强制写来源更明确，但普通配置冗长。默认名称，必要时限定来源。
- 项目直接替换整套选择会重新打开用户排除的能力，采用作用域交集。代价是项目不能自行扩大全局白名单。

## Consequences

全局修改对同一用户目录的所有 Profile 生效。新增 all 候选、裸名遮蔽、凭据不可用和恢复时的配置变化都可能改变可用资源。全局与项目同名服务具有不同 ID，选择器按来源身份取交集，授权与凭据继续独立校验。

### 已验证范围

[配置回归](../../../../apps/service/test/isolated/configuration-document.test.ts)覆盖跨 Profile 读取与写入冲突、旧路径忽略、同名来源交集、项目越权、默认模型和命名搜索。[设置写入](../../../../apps/service/test/isolated/configuration-management.test.ts)和[MCP 来源](../../../../packages/agent/test/isolated/config/mcp-sources.test.ts)分别验证保存和来源准入。

[macOS 原生窗口](../../../../apps/desktop/test/isolated/native-model-settings-electron.test.ts)以隔离用户目录和本机测试服务验证活动轮次保持原模型、丢失回执后查询原操作、过期保存被拒、切换模型和地址后下一轮实际生效。通过窗口新增并停用 MCP，下一轮查询为空。重新启用并重启 Electron 和 Service 后，主文件与 MCP 文件原文保持不变，首轮按名称检索并实际调用一次工具。未以此推断其他操作系统、远端账号或发布制品的行为。
