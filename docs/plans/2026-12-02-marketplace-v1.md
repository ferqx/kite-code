# Kite Marketplace V1 研发实施方案

状态：2026-12-02 用户确认，作为当前实施方案。各阶段的实际交付以手册、workspace 负责文档及验证结果为准。

## 产品范围与当前基线

Kite Marketplace 聚合已有 Agent 生态，沿用用户确认的方案 A。Marketplace 是统一商店，Marketplace Source 提供外部目录，Plugin 是安装、启用、更新、卸载的单位，Kite 支持的 Component 为包内的 MCP 和 Skill。独立 MCP 和 Skill 入店后表现为单组件逻辑插件，组合插件保留原有分组。用户可在详情独立管理 MCP 连接、授权和配置，并查看 Skill。Agent Plugins 1.0 是原生可移植包格式。Codex、Claude Code 使用各自公开格式。Kite 无需新增分发协议、独立服务、注册数据库或模型执行路径。

V1 的产品验收入口是 macOS、Windows Desktop 的「插件」。共享管理落在现有 Host 与 Service 边界，便于其他客户端后续复用。TUI、CLI、只读 Web 现有权限和产品入口沿用各自手册。Agent Loop 仍只看当前获准的 MCP 工具和 Skill。正常安装通过确定性代码运行，额外模型 Token 为零。

立项时 Desktop 已提供 Agent Plugins 1.0 公开 GitHub 根包导入、固定提交的仓库预设、本地推荐目录、独立 MCP 与 Skill 添加，以及后台 Worker。发现页当前按 MCP、技能和插件区分条目。受管仓库当前按仓库名发布并支持旧市场 ID 记录，更新会切换安装代次。现有工作区来源审批、MCP 登录与 guardian、Skill 封存、未知写回执核对必须继续有效。目标中的外部市场源、统一商店、跨格式包、同仓库多插件和生命周期完整性需要分别交付和验证。见[桌面当前行为](../handbook/clients/desktop/README.md#插件)、[桌面实现](../../apps/desktop/README.md#native-插件设置)、[Service 存储与装配](../../apps/service/README.md#agent-plugins-受管来源)。

## 市场源与只读适配器

| 市场源 | 优先级 | 上游与适配规则 |
| --- | --- | --- |
| Claude Code | P0 | [公开索引](https://raw.githubusercontent.com/anthropics/claude-plugins-official/main/.claude-plugin/marketplace.json)。识别 `.claude-plugin/marketplace.json`。支持市场相对目录、GitHub、Git URL、Git subdirectory。处理 `strict`、`metadata.pluginRoot`、条目内联组件和显式重命名。npm 插件包、HTTPS Archive 分发留作后续，Command 分发暂不支持。见 [Claude Code 市场文档](https://code.claude.com/docs/en/plugins/create-marketplace)。 |
| MCP Registry | P0 | [官方 API](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/api/official-registry-api.md)。读取 `/v0.1/servers`，跟随 `metadata.nextCursor`，按服务名聚合版本，按需读取版本列表和具体版本。每个服务一个逻辑插件，HTTP、npm、PyPI 分发作为同一条目的安装选项。 |
| 用户自定义 | P0 Git | 用户可添加 Git 市场并自动识别格式，无需选 Codex 或 Claude。保留 ref、索引路径、启用状态。自定义 Registry 复用对应适配器与输入校验。 |
| Cline | P1 | [公开目录](https://cline.github.io/marketplace/catalog.json)。`plugin` 适配包，`skill`、`mcp` 包装为单组件插件。只从支持的结构化字段确定分发，不能执行 `install.command`。无法确定分发时给出兼容性诊断。 |
| 独立 Skills | ClawHub、skills.sh | 标准 Agent Skill 的整个目录是单组件逻辑插件的内容，包括脚本、资料和资源。ClawHub 支持分页目录、搜索和固定版本安装，skills.sh 通过搜索发现 GitHub 仓库中的技能。 |
| Kite Official | P1 | V1 先随包发布默认目录快照。独立仓库、静态镜像及同步节奏按后续阶段推进。 |

内置来源表示由 Kite 提供入口。Codex 内置源已退役，自定义 Git 继续识别 Codex 索引格式。收录、Stars 和格式兼容均不等于审核、信任或运行验证。

MCP Registry 的目录 API 提供服务版本和分发元数据。通过目录安装的服务继续沿用 MCP 连接及工具调用。npm 和 PyPI 提供本地应用包，受支持的远程声明提供 Streamable HTTP 地址。[MCP Registry 官方介绍](https://modelcontextprotocol.io/registry/about) · [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

`MarketplaceSource` 描述稳定 ID、名称、适配器类型及 `git`、`http` 或 `local` 位置，位置可带 ref、索引路径。已知源保留 `enabled`、`builtin`、最近同步时间和 revision。适配器只负责识别、获取目录与解析分发对象，对应 `detect`、`fetchCatalog`、`resolve` 职责。目录同步、检索与详情读取不安装插件、不运行 Shell、不启动 MCP，也不发布 Skill。

## 对象、格式与数据交接

| 对象 | 责任与关键信息 |
| --- | --- |
| `MarketplaceEntry` | 可发现的目录条目，携带 `sourceId`、`upstreamId`、`name`、可选展示元数据、`package` 或 `virtual` 与 `PluginDistribution`。可携带分类、标签、作者、主页、仓库、图标、版本。尚未解析的 `componentTypes` 保持未知。 |
| `PluginDistribution` | 可定位的分发候选。Git 含仓库、ref、commit、插件目录。Local 含路径。Registry 含 URL、服务名与版本。独立 Skill 含仓库、目录、ref、commit。包分发与包内 MCP 的软件安装及启动是两层职责。 |
| `ResolvedPlugin` | 准备后的包身份、名称、版本、格式、组件根目录、MCP、Skill 及包校验诊断。保留准确候选与授权证据。 |
| `InstalledPlugin` | 现有受管记录的扩展或独立用户配置的只读投影。包括来源、条目、版本、revision、启用、安装时间、更新时间、分发与实际数据位置。独立配置继续由原 MCP/Skill owner 持有。 |

商店条目按 `sourceId + ":" + upstreamId` 标识。不同来源的同名插件分别保留。若能核实源码、包范围与来源一致，界面可以合并显示并保留选源。某个组合插件包含已存在的 MCP 时仍保留组合插件的生命周期。市场插件的存储和来源身份必须区分同仓库的不同包路径，旧仓库根包的安装与已保存引用继续按原证据读回。

| 格式 | Manifest | Skill | MCP |
| --- | --- | --- | --- |
| [Agent Plugins 1.0](https://agent-plugins.org/) | 根 `plugin.json` | `skills/` | `mcp.json` |
| Codex | `.codex-plugin/plugin.json` | `skills/`、声明路径 | `.mcp.json` 等受支持声明 |
| Claude | `.claude-plugin/plugin.json` 或符合上游规则的目录条目 | `skills/`、声明路径与受支持内联配置 | `.mcp.json` 与受支持内联配置 |
| 逻辑插件 | 宿主管理记录 | 完整原 Skill 目录 | 结构化分发选项与运行配置 |

根 `plugin.json` 优先按 Agent Plugins 1.0 严格验证，校验失败立即拒绝整个原生包。只在原生入口缺失时尝试兼容格式。保留原始文件及完整配套目录，单个可选组件失败可隔离。只有原规范或可信兼容解析器明确允许的变量与路径映射生效。沿用 `PLUGIN_ROOT`、`PLUGIN_DATA` 以及可安全对应的兼容占位符。Marketplace 只导入 MCP 和 Skill。Commands、Subagents、Hooks、Apps 和 LSP 等宿主功能均忽略，Hooks 禁止执行。兼容性评估与用户提示只针对 MCP 和 Skill。

兼容状态区分 `unknown`、`compatible`、`partial`、`unsupported`。已解析组件能被宿主处理时才显示兼容。真实运行验证单独记录，因为可解析的 Skill 正文仍可能依赖其他宿主的工具。

## 本地优先目录

首次打开使用随包快照，后续优先呈现每个来源近期有效的本地目录，超过 24 小时独立后台刷新。当前来源读取失败时可重试。完整校验后按源原子替换，失败与断网保留有效缓存，单源失败与移除不改变其他来源或已安装插件。提交、时间、版本与可见错误按来源归属。详情按需读取对应提交的 Manifest 和 MCP、Skill 元数据，完整包在安装意图后下载。目录缓存不携带认证凭据。`catalog.json` 的用途是宿主缓存、离线快照或可选镜像，第三方没有采用它的义务。

## 安装、更新、恢复与权限

安装依序解析、下载或准备逻辑记录、校验、原子发布、注册能力。商店中的一次安装操作覆盖这些步骤。遇到多种可用分发时需要用户选择，检查出的版本变化时需要核对新版本。复用现有 Host 的准备回执和 Worker。结果未知时读回准确的原记录。安装状态包括 `not-installed`、`installing`、`installed`、`failed`，运行状态包括 `disabled`、`ready`、`needs-config`、`degraded`、`error`。已注册但缺少配置或凭据时保持 `installed + needs-config`，配置和连接继续走原工作区入口。经核验的插件注册同时提供当前配置内的包内 MCP 来源许可。连接和工具调用分别核对当前工作区、安装和权限。

- Git 包固定准确提交和目录。远程 MCP 建立逻辑记录和连接配置。本地 npm、PyPI 采用结构化包标识、版本、启动参数及可取得的校验值，复用宿主可信 Node 与现有进程管理。Python 缺失时由用户授权准备。禁止商店数据拼接 Shell 指令。逻辑插件不需要伪造上游包或生成公开 Manifest。
- 文件先进入暂存位置。拒绝绝对路径、父路径、符号链接、重解析点和解包逃逸。原包只保存校验后的可用内容。Git 使用隔离环境、核对提交及包目录，沿用现有 Worker 与普通文件边界。取消、退出、并发安装和丢失回执必须可判定；真正未知时只核对原意图，避免重复发布。
- 发布前对比原版本和候选来源、运行入口及权限。权限扩大或来源变化须再次确认。市场同步不能触发自动更新。更新或运行验证失败保留或恢复原有效版本、数据和凭据。正在执行的会话应在安全边界切换，避免失去正在使用的 MCP 或准确封存的 Skill。新连接不能继承不属于新安装代次的来源批准。
- 整包禁用或卸载阻止新的能力暴露。卸载支持选择保留数据。旧引用的读回继续遵守准确身份和现有恢复边界。市场源删除仅影响商店发现。手动添加 MCP、手动导入 Skill 以本地逻辑插件投影展示并操作原记录，不迁移原文件或凭据。Kite 内置能力和工作区自动发现 Skill 仍走原入口。
- 浏览、详情和准备不执行第三方代码。启动本地 MCP 明确显示软件来源、命令和运行权限，复用现有工作区许可及 guardian。只传受限环境，真实进程隔离能力按平台如实说明。远程 MCP 连接明确地址与数据传输，依现有 OAuth 或凭据流程管理。API Key、OAuth Token 无法进入目录、日志或模型上下文。Skill 脚本遵循现有 Shell 权限。

## 桌面操作与网络可用性

主侧栏「插件」直接打开商店目录，已安装列表统一在「设置 → 插件」管理。「添加插件」沿用原弹窗，提交后通过直接导入入口校验并安装符合 Agent Plugins 1.0 的 GitHub 仓库根包。来源是商店的一级选择。Claude Code 展示完整目录。MCP Registry、ClawHub 和 skills.sh 提供一页预览，预览和搜索结果复用[原有九类用途](../../apps/desktop/src/native-cline-catalog.ts)及其顺序。skills.sh 按这些用途提供主题搜索，自定义来源按关键词搜索。滚到搜索结果末尾自动读取后续页面。搜索与内部分页限定在当前来源内，目录按 Plugin 展示。Kite 精选、Anthropic Skills 和 Codex 的内置清单已退役。详情呈现来源、版本、组件、兼容状态、权限或下一步配置。整包生命周期操作共用固定区域。实际错误就近反馈，离线保留目录与选择，刷新、切换、关闭、重开和异常恢复时保持用户输入与阅读位置。独立 MCP、Skill 配置沿原编辑与连接能力提供。没有宿主依赖编排界面或新增一级导航。

中国大陆网络验收包括离线快照、最后有效目录、可信 Git 镜像和用户代理配置、用户选择的 npm Registry 与 uv/PyPI 镜像、受管 Node 复用、授权后准备 Python、远程连接真实失败原因与对应第三方登录流程。无法下载与无法连接分别反馈。浏览不会使用发布方自带的任意命令作为网络恢复手段。

## 阶段与模块交接

| 阶段 | 实施与退出条件 |
| --- | --- |
| 1. 统一插件数据模型 | 核对现有受管包和独立配置。分离目录、准备、安装身份。原插件和手动配置可用，旧记录继续精确读取。 |
| 2. 目录与市场源 | 现有 Service owner 承担读取、适配、缓存，可信 Desktop Host 按 Profile 管理。Claude Code 实际目录、自定义格式检测、每源隔离及离线读取可复验。 |
| 3. 兼容包加载 | Service 解析 Agent Plugins、Codex、Claude 的原始包与组件。支持相对目录、外部仓库和内联声明。可验证的 Skill、MCP 进入原 Runtime，详情说明这两类组件的导入问题。 |
| 4. 生命周期 | Worker 与现有安装记录负责发布、启停、更新、回滚、卸载和恢复。现有会话不因大型操作阻塞或版本切换而失效。安装过程无模型请求。 |
| 5. Registry 和逻辑插件 | MCP Registry 分页与 HTTP、npm、PyPI 分发，共用单插件管理界面和现有连接／凭据流程。支持独立 Skill 的完整目录和手动条目投影。 |
| 6. 桌面体验与真实验收 | 核对目录与插件设置的入口、搜索与来源状态。完成 macOS、Windows、离线、并发会话与实际公开插件安装使用证据。 |

P0 覆盖统一模型、原生与两种兼容包、Claude Code、Registry、自定义 Git、两类组件、三种 MCP 分发、缓存、启停更新卸载。已接入的独立 Skills 市场包括 ClawHub 和 skills.sh。P1 保留 Cline 和独立 Kite 市场仓库。发布资格与本机开发验证分别据实记录。

## 验收

| 领域 | 具体用例 |
| --- | --- |
| 市场源（6） | 实读 Claude Code、完整 Registry 分页、自动检测自定义 Git、单源失败隔离、断网读取有效缓存、旧配置移除退役源并保留安装。 |
| 兼容（6） | 原生 1.0、Codex 的 Skill/MCP、Claude 的 Manifest/内联组件、独立 MCP、完整独立 Skill、清楚显示不支持组件。 |
| 生命周期（7） | 安装零模型调用、重复安装唯一、缺凭据待配置、更新失败恢复、删市场保留安装、禁用或卸载后无新能力、更新不打断原任务。 |
| 安全（5） | 浏览零第三方执行、路径／符号链接逃逸被拦截、凭据隔离、本地执行前明确确认来源和权限、更新权限变化重新确认。 |
| 真实产品（6） | macOS 的 npm/PyPI/HTTP、Windows 的 npm/PyPI/HTTP、准确安装失败原因、安装时会话可用、手动配置兼容、UI 搜索筛选与状态同步。 |

建议首批以至少 20 个可安装公开插件覆盖纯 Skill、纯 MCP、组合、缺凭据、缺运行环境和不支持组件。按原测试入口保留来源、平台、安装耗时、模型用量、安装和实际运行结果，分别统计安装成功和工具调用成功。实机观察缓存到刷新、确认到持久记录、失败与重试、禁用/更新与原会话、选中项与输入位置的完整过程。脚本通过与平台产品通过分别记录。

交付事实同步[扩展手册](../handbook/features/extensions.md)、[桌面手册](../handbook/clients/desktop/README.md#插件)、[Desktop owner](../../apps/desktop/README.md#native-插件设置)、[Service owner](../../apps/service/README.md#agent-plugins-受管来源)及[执行与权限边界](../active/unified-agent-boundary.md#agent-plugins-的来源边界)。单阶段完成后将其事实和证据归入对应负责文档，剩余目标继续沿本方案推进。

## 仍需完成的验收与实施

真实公开市场分页、Windows 隔离交互和大缓存 Worker 计时已归入对应负责文档。Windows 已在两个空依赖缓存 Profile 中，分别使用随包 Node/npm 和显式准备的固定 Python 连接真实 Registry 包。两个分发均在独立审批后调用一次真实工具。固定 HTTPS 远程 Registry 的受支持单项及多项凭据已接入系统凭据库，Windows 已核对原生整组写入、跨进程冷读及清除。

Windows 已验证活动 Run 阻止切换、健康且空闲的所选插件连接在显式更新或回退后停止，以及新版失败后确认恢复。实窗保留原数据、凭据与草稿，两个版本都重新确认来源并主动连接。Git 代理已通过 Windows 实际 Git 和受控 CONNECT 验证。远程 HTTP 已能区分确知的 DNS 解析失败及目标地址拒绝。实窗在受控 HTTPS 验证了多项凭据的填写、单独审批、连接及清除。Windows 宿主对公开 Registry 和三个公开 MCP 域名的默认解析均只返回现有策略会拒绝的地址。证据见 [Desktop 负责文档](../../apps/desktop/README.md#native-插件设置)和 [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)。

本地 npm/PyPI 安装后支持受管的必填普通应用参数及受支持的应用环境变量。保存与清除均核对原会话、安装实例和版本。改动后仍须重新批准来源和连接。只接受秘密命令行参数或复杂远程模板的分发保持待配置。Windows 的公开 HTTP 成功连接及业务调用、macOS 的 HTTP／npm／PyPI 安装及业务调用仍待实机验收。签名制品的安装、跨代码升级、跨平台网络与 Beta 资格分别验收。

Registry 详情已补齐按需读取公开版本列表。目录缓存和当前候选继续使用各自的原版本。Windows 的目录 Worker 与实窗验证了按需读取、暂缓响应和切换详情时丢弃迟到结果，以及请求失败后重开仍能读到原缓存。Registry 更新使用原安装的完整 HTTPS 端点或 npm／PyPI 包名匹配唯一候选，目标缺失或歧义时保持现行版本。三种分发的匹配、确认和发布均经真实 Store 定向回归。[Desktop 负责文档](../../apps/desktop/README.md#native-插件设置) · [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

受管安装记录已补齐首次安装和版本切换时间。活动记录在发布成功时带上对应时间，历史安装时间缺失时继续保持未知。更新确认页同时展示来源和 MCP 配置变化。相关行为沿用原安装和更新审批入口。[Service 记录](../../apps/service/README.md#agent-plugins-受管来源) · [桌面确认页](../handbook/clients/desktop/README.md#插件)

包含上述两项修复的 Windows x64 未签名候选已重新构建，完成制品闭包和归档摘要核验。同一归档已组装为未签名的 Windows x64 离线 `KiteDesktopSetup.exe`，安装包摘要已复算。安装、启动和退出的既有实窗证据仍记录在各自的准确候选下。[候选与安装包记录](../../apps/desktop/docs/native-release.md#构建与安装)

受控 HTTPS 的 Windows 实窗业务调用已通过。连接获得独立批准后读回工具目录，业务审批前零调用，批准后仅一次原工具请求。核对了远端响应等待、原持久工具结果和窗口完整回复。新增复核的 Exa 与 Cloudflare 文档端点在该 Windows 网络仍返回保留地址段。公网成功连接及工具调用继续待验收。[Desktop 实窗过程](../../apps/desktop/README.md#native-插件设置) · [Service 运行证据](../../apps/service/README.md#agent-plugins-受管来源)

修复了来源确认尚未答复时退出，重开后原操作持续未知的情况。对实际 Windows 旧回执的只读核对确认原 Job 已取消、Question 未答且无来源发布。另在 Windows 实窗从原卡等待正常退出，重开同一 Profile 自动读到已取消，恢复来源确认按钮，没有重新提交申请或连接。[Desktop 负责文档](../../apps/desktop/README.md#native-插件设置) · [Service 历史证据](../../apps/service/README.md#项目来源决定的有限历史事实)

真实 Codex OpenAI Developers 固定提交的清单校验发现，兼容 MCP 的 `cwd: "."` 曾导致组件缺失。修复后从原文件解析出该包的 Skill 和 STDIO MCP，执行继续沿原权限链。更新及恢复旧版在配对 Service 的分段扫描中校验所有候选资源，最终提交前再次检查原候选文件树与清单。真实 Service 和 SQLite 的回归在验证尚未结束时成功读取原会话，取消保留现行版本，并在重新提交后发布。新增 AWS Knowledge 公开端点的普通 Windows 解析仍返回保留地址，Kite 原 HTTP 端口在请求发出前拒绝。[Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源) · [AWS 官方端点](https://awslabs.github.io/mcp/servers/aws-knowledge-mcp-server/)

Windows 实窗已验证后台安装与会话并行。暂缓原 Worker 派发时关闭详情，回到同一会话完成一轮本地合成模型请求并保存下一条草稿。释放派发后，商店与已安装列表均读回准确的唯一版本，原详情未自动打开，草稿保持。[Desktop 实窗过程](../../apps/desktop/README.md#native-插件设置)

后台安装、兼容包解析和发布完整性的七个定向测试文件共 120 项通过。包含这些修复的 Windows 未签名候选已通过制品自检及实际安装启动。退出时原 Main 和配对 Service 已结束，整个 Job 的自然退出与该候选的受管卸载仍未取得证据。[Windows 候选与已取得的验收](../../apps/desktop/docs/native-release.md#构建与安装)

已核对 macOS arm64 上游 Node／npm、uv／uvx 与固定 Python 的归档摘要、Mach-O 架构及预期路径。CPython 使用实际解析器核对完整保留文件的树摘要。macOS 平台的安装、连接和业务仍需实际装配和运行。[Native 发行证据](../../apps/desktop/docs/native-release.md#macos-dmg)

Windows 实窗通过受控 npm 包核对安装、保存、重开、清除及批准后传入的实际参数。另一次配对 Service 验收在受控 Registry 声明下配置真实 Time PyPI 包。独立工具审批后得到所配置的时区。[Desktop 负责文档](../../apps/desktop/README.md#native-插件设置) · [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

同一未签名 Windows 桌面候选经正式归档安装后，原配对 Service 也分别完成了真实 npm Memory 和 PyPI Time 的审批、业务调用及所属进程树回收。两个安装试验均使用核验过的预热包缓存。业务运行经已安装制品完成，目标 Registry 声明与模型由本机夹具提供。[Windows 安装](../../apps/desktop/docs/native-release.md#构建与安装) · [业务验收](../../apps/service/README.md#agent-plugins-受管来源)

Windows 实窗通过受控 npm 包核对应用环境的遮罩、整组读回、独立审批、安装进程隔离、最终应用取值和清除后重开。退出后核对原 Job 取消和安装目录回收。PyPI 通过配对私有 HTTP、真实 guardian、固定解释器和已缓存的官方 wheel 验证同一配置边界，并经业务批准运行真实 Time 工具。[Desktop 负责文档](../../apps/desktop/README.md#native-插件设置) · [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

Windows 实窗完成分页目录刷新、回到原会话、重新打开商店的连续观察。已加载列表与阅读位置随同原搜索及筛选恢复。更新和回退在候选元数据失效时保留现行版本。Windows 未签名桌面专用候选已验证制品闭包、归档安装以及从稳定前门打开商店、搜索和正常退出。签名安装及跨代码升级资格仍待验证。[Desktop 负责文档](../../apps/desktop/README.md#native-插件设置) · [Native 安装证据](../../apps/desktop/docs/native-release.md#构建与安装) · [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

同一 Windows 未签名归档已在一次隔离流程中验证商店、正常菜单退出、整个进程树关闭与受管卸载。实际不同代码的桌面专用候选也已沿原 Setup 替换入口完成旧版到开发候选及重装旧版，隔离 Core 数据保持。跨代码窗口冷读从三个隔离旧版安装起步，稳定前门均在可用窗口出现前退出，日志记录 Crashpad 未连接。正式签名及跨代码窗口冷读资格仍待取得。公开 Registry、Microsoft Learn、DeepWiki 和 Context7 的 Windows 默认解析复核均只返回 `198.18.0.0/15` 与 `2001:2::/48` 的地址，仍被原远程连接网络规则拒绝。[Native 安装证据](../../apps/desktop/docs/native-release.md#构建与安装) · [HTTP 端口](../../apps/service/src/mcp-http-port.ts)

另一个不同代码的历史 Windows 候选已有已知会话。将其隔离 Core 副本交给当前已安装制品的配对 Service 后，单向冷读核对了原 Store、会话、消息、终态 Run、原 Command 和实际执行输出，全程零模型重放。[Windows 冷读](../../apps/desktop/docs/native-release.md#构建与安装)

另一经校验的干净旧候选 `c80e5f5ec` 在 Windows 可启动原 Main、配对 Service 并绘制原生窗口。限时内仍停留在 Kite 启动画面，窗口会话和跨代码往返冷读继续待验收。[Windows 安装及窗口证据](../../apps/desktop/docs/native-release.md#构建与安装)

该前版窗口夹具预建了前版尚未支持的 `0004` Profile。另用实际安装制品让前版自行写入 `0003` 后，当前配对 Service 成功迁移并冷读原会话和完整执行结果。迁移后的 Profile 由前版明确拒绝，文件保持。当前版本再次读取同一数据时零模型重放。[Windows 迁移与恢复证据](../../apps/desktop/docs/native-release.md#构建与安装)

相同 `0004` 基线的 Windows 本机窗口往返已通过。独立干净前版 `bf7a91dd2` 与未签名开发候选经原 Setup 依次安装、升级、重装前版。两个版本分别在实际窗口发送一轮本地合成请求，重装前版后仍可读到两轮原消息、完整执行输出和新版草稿。冷读未重放模型。三个窗口和配对 Service 正常退出，受管卸载保留原数据库。正式签名和发布资格仍待验证。[Windows 同基线实窗证据](../../apps/desktop/docs/native-release.md#构建与安装)

Windows 实窗验证了固定启动器的依赖准备失败。在来源和连接分别批准后，安装器夹具确实开始并失败，guardian 确认所属 Job 结束后，界面给出对应的镜像和网络提示。原草稿和插件配置保留，重新打开详情不自动重试。[Desktop 负责文档](../../apps/desktop/README.md#native-插件设置) · [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

Windows 实窗另验证了选择删除运行数据时的文件占用。注册撤下后，原详情保留清理失败与阅读位置，返回或冷重开商店均不再显示已安装。Store 在占用解除后清理旧数据才允许发布，冷重开仅看到新安装。撤下的来源已无法用于新的工具派发。早期候选曾在连接待批准时拒绝停用。当前候选允许任务进行期间保存开关，关闭目标 MCP 的结果独立核对。实际卸载继续使用空闲门禁。[Desktop 负责文档](../../apps/desktop/README.md#native-插件设置) · [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

Windows 配对 Service 以真实 STDIO 进程验证了先确认进程树停止的实际卸载。卸载后的文件与数据由原 Worker 清理，另一已就绪连接保持运行。早期先停止再停用的路径见 Service 的历史证据。此前被旧连接记录阻塞的同一 Windows Profile 也已通过冷重开后的受管连接复验。五条历史回执逐字节保持，只有明确操作与独立批准后才出现新的连接 Job。[Desktop 负责文档](../../apps/desktop/README.md#native-插件设置) · [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

Windows 实窗已完成从已批准来源重新连接到选择保留数据并卸载的全过程，观察到原 Job 停止后才撤下注册。当前开关的实窗覆盖任务运行中保存、原会话继续及后续任务。另一次切换会话后提交来源问卷时出现一次答复无法确认，原问卷未写入答复，待定位点击时的前置拒绝。[Desktop 实窗证据](../../apps/desktop/README.md#native-插件设置)

来源确认卡现已在保留视图时暂缓答复，重新核对当前会话后恢复按钮。回归验证了陈旧期间没有提交，以及答复确认后刷新失败时原卡持续禁用。最终 Windows 实窗复验前一会话保留连接、切回目标会话、答复一次，再观察到按钮禁用直至原卡消失。原失败的精确 IPC 错误码仍未取得。[Desktop 实窗与回归](../../apps/desktop/README.md#native-插件设置)

Windows 未签名候选的原安装版配对 Service 已通过随包运行时启动真实 Memory MCP 2.2.2。读出 9 个工具后，单独批准 `read_graph` 并完成一次调用，退出后核对原 Job 的进程树全部结束。本项使用隔离 Profile 和本机模型夹具。[Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)
