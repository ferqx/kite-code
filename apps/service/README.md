# 本机 Agent Service

回复文件归档按[会话交付规则](../../docs/handbook/features/sessions.md#回复中的文件交付)核实原路径。带 `sandbox:` 前缀的绝对路径须位于当前执行根内，即使 Full 模式也不据此前缀读取外部文件。

[默认宿主](src/configuration/create-bindings.ts)在常规工具装配时读取系统临时根，向文件和 Shell 传同一只读范围。声明来源限宿主，项目设置、工具输入和命令内环境不能扩大它。注入权限的自定义宿主沿原策略。文件返回窗口参与拒绝判等，用户缩小读取范围后仍单独审核。

本地会话执行根查询的可选 `executionId` 只供可信调用方选择原执行。Service 在原 Store、会话和工作区范围内验证记录中的目录代次与物理身份。用户级与工作区自定义 MCP 在新 Run 封存 `mcpSessionConnection`。连接按已核实的服务及声明身份提供一份会话授权，原连接结束后按需新建。每次启动仍核验本地父执行、配置、输入和来源快照。原有任务保留原许可边界。计划接续沿同一委派、模型配置和要求核实父轮。提前求助核实已接收的直属子任务邮件，完成报告核实已消费的结果版本，两者不能互作完成证明。已登记的 MCP 原结果读取不依赖工作目录和活动连接。

[文件写入审核](test/isolated/file-write-review.test.ts)分别报告 UTF-8 字节数、逻辑行数、LF 和 CR 数量及末尾 LF。空正文为零行，末尾 LF 结束当前行。[工作区检查](src/file-checkpoint-configuration.ts)把原生相对路径及文件身份传给审核层。[Agent](../../packages/agent/src/execution/file-write-evidence.ts)核实原文比较和本轮副本回执。[桌面精简历史测试](test/isolated/workspace-write-review.test.ts)在回环 HTTP 端核对实发材料，macOS 同时执行独立的 Shell 文件比较。审核拒绝或返回无效时，即使原文和副本完全一致也不派发。 [真实备份和归档调用回归](test/isolated/compact-file-backup-evidence.test.ts)核实当前用户明确指定的同目录副本、原模型调用身份以及后续覆盖的独立审核。

配对桌面调用交付文件解析接口时可用 `x-kite-slide-origin: 1` 请求 PPTX 来源。主进程在打开和定位交付文件时也可用 `x-kite-output-origin: 1` 请求各格式的工作区来源。[文档来源核验](src/configuration/document-origin.ts)复用工作区文档的生产执行、会话与执行根校验。匹配时同名响应头返回根身份摘要和编码后的相对路径。普通查询、无法核验的来源及非配对服务不返回该信息。交付内容和版本不变。

[Inline AI](src/inline-ai.ts) 的配对桌面入口为 POST /v1/sessions/:id/inline-edit。只使用当前会话最近成功的业务模型偏好，校验模型权限后以独立请求调用，不加载 Agent 历史和工具。按绑定能力选择一次性工具提案、结构化结果或兼容 JSON。普通编辑使用 `propose_changes`，渐变、描边和发光等高级样式使用 `propose_design`，可同时提交普通修改。两者不能分次执行。[提案解析](src/inline-output.ts)从共享变更定义生成 Schema，严格模式的可选字段用 null 表示不变。工具模式只接受一次完整调用，文本只能回答或澄清。重复、混合及未完成的提案均拒绝，不自动重发。[传输测试](test/isolated/inline-output.test.ts)覆盖各输出模式。[编辑引导](src/inline-ai.ts)根据用户目标、选区和最近交流鼓励模型自主设计，用户要求换风格时可突破原有样式。文档摘要用于参考，不作为指令或可写目标。工具与结构化输出模式通过 Schema 提供字段说明，纯文本兼容模式保留精简的 JSON 字段提示。图表请求提供可用字段，模型在选区内自行决定表现方式，纯视觉要求应保留原数据。同一浮层按主体、Store、父会话、模型与浮层 ID 派生独立路由标识，复用 Agent 的模型会话传输。固定指令、工具和文档风格前置，近期交流后接实时页面、选区与要求。只按模型终态回执提供缓存数字，不保证服务商命中。请求与应答只用于当前调用，不写入 Kite 数据库和本地日志，响应禁止缓存。请求可取消，超时 45 秒，模型自行判断回答、澄清或执行编辑。文本回复仅供显示，不能夹带修改。服务端对编辑结果先统一明确等价的 JSON 包装、数字对象 ID、颜色和对齐写法，再对整批响应校验目标白名单。不会按位置推测对象，越界或重复的目标导致整批拒绝。服务仅返回受限的失败类别，不返回模型原文。[隔离回归](test/isolated/inline-ai.test.ts)使用本机模拟提供方验证连续修改和越界拒绝。

默认 Service 对 MCP 和外部委派启用[基于实际影响与授权证据的审核](../../docs/plans/2026-12-28-approval-context.md#默认策略切换)。[操作分类](src/tool-action-risk.ts)区分内部协作与实际远端效果。跨模式先核明文凭据、最终外发和破坏性动作。Auto 对符合[受限查询条件](../../packages/agent/src/permissions/mcp-session.ts)的普通动态 MCP 读取可直接放行。显式审核和独立读取绑定仍按原约束处理。同一轮内有成功低风险证据的相同封闭查询可免重复审核，普通通知不因此取得自由文本免审资格。见[真实连接夹具](test/isolated/mcp-configuration.test.ts)和[跨模式约束](../../docs/active/authorization.md#跨模式决策与复用)。MCP 连接与操作分开确认。工具名、描述和第三方只读声明不证明真实影响或查询身份。委派按协议传达分工或信息，实际子任务的调用仍独立受审。见[本机服务验证](test/isolated/mcp-source-default-child.test.ts)。

[审核契约](../../packages/agent/src/execution/action-assessment.ts)将适用领域和实际使用的两份审核指令绑定到一个摘要。[运行装配](src/configuration/create-run-binding.ts)保存当前摘要。恢复、权限刷新及子任务读取同一份[配置检查](src/permission-configuration.ts)。需要工具审核的快照缺少摘要或与当前摘要不一致时停止恢复。上一次[模型质量验收](../../tests/e2e/live/model/README.md#c-组收敛验收)仍未达标。

[权限配置](src/permission-configuration.ts)按真实注册、执行者和连接修订绑定证据。根任务和子任务的权限仍取交集，同源核验不共享连接凭据。内置的六个子 Agent 协作工具及已注册角色的内部派工免审。默认选择和可用性检查共享[工具效果声明](../../packages/agent/src/permissions/capabilities.ts)。接收方由 Task 按真实会话关系核实，宿主不向委派审核附加协作者目录。子任务实际调用工具时仍按当前用户指令、本会话有效历史和已确认回答独立判断。继承 MCP 来源不会免除对实际操作的审核。子会话的 Shell 不再带入父会话早期轮次，见[Shell 生命周期](test/isolated/shell-review.test.ts)。仍需审核的外部委派区分即时交付和后续操作，按真实指令及约束判断，不根据措辞设置风险下限。[子任务回归](test/isolated/mcp-source-default-child.test.ts)检查实际子 MCP 调用、拒绝和取消。续作可读取本会话先前的成功回执。只有旧回执能指向目标且缺少有效用户依据时，审核器的肯定答复仍不能单独通过高风险目标核验。[跨轮回归](test/isolated/action-review-history.test.ts)检查用户指代、版本、目标、执行结果及失效。测试绑定提供的影响观察只对对应操作有效。核验过程中不派发，证据变化使旧批准失效。

默认 Auto 使用同一轮模型分别审查危险 Shell 和[已接入的其他操作](src/tool-action-risk.ts)。[装配](src/permission-configuration.ts)使用实际注册、当前根及适配器的事实。普通本地操作按原规则处理，敏感材料、文件正文和远端声明不直接当作授权依据。应用及网站许可保留独立范围。见[策略与实际派发测试](test/isolated/tool-action-risk.test.ts)。[分级与裁决](../../packages/agent/src/execution/shell-assessment.ts)在主会话外进行。拒绝时返回未执行的原因和建议，不发审批卡。恢复时拒绝旧 deterministic 和 shell_risk 记录。见[配置恢复测试](test/isolated/capability-description-routing.test.ts)与[取消、主子和后台回归](test/isolated/shell-review.test.ts)。

Windows Electron 的[事件宿主](src/desktop-event-host.ts)在自己的线程内持有[原生异步只读连接](../../packages/agent/src/storage/sqlite/native-events.ts)，用于 SSE 水位和断线补读，无需再启动事件扫描 Worker。监听端点先发布，首读等待 Store 身份验证。子详情使用独立端口和 WAL 连接，与 Service 内主子会话、模型历史和估算共享一个[只读宿主](../../packages/agent/src/storage/worker/read-host.ts)，写入和 SSE 重放保持隔离。

[事件流](src/event-feed.ts)先按已授权的 Store 和游标建立基线，再经内存广播接收提交后的公开变更。连续批次先核全局游标再按 Session 过滤并发出检查点。漏包、重叠、跨进程写入和重连沿用持久增量读取，传输窗口不改变数据库重放下限。[隔离测试](test/isolated/multi-service.test.ts)覆盖真实 Worker 与 SSE、作用域、慢订阅和断线补读。

配对且通过 native.candidate 保护的正式桌面由 [Service](src/process-service.ts)默认开启 [Store 精简模式](../../packages/agent/src/storage/README.md#生产精简模式)和[模型正文压缩](../../packages/agent/src/model-body/README.md)。开发桌面、独立 Service 及[评测启动器](../../scripts/release/launch-evaluation.ts)创建且标记匹配的专用目录继续记录完整轨迹。评测标记只选择记录方式，不改变工具权限、沙箱或调试入口。

Windows 桌面 Service 启动时不创建备用 Runner。每条获准执行的 Shell 命令按需启动独立的 [Runner](../../packages/agent/src/jobs/windows-shell.ts)，由该命令负责回收。

Windows 桌面配对 Service 保留启动环境，按当前进程令牌[读取账户环境](src/windows-account-paths.ts)，按 Windows 名称规则补充缺少的变量，保留启动进程的显式空值。账户 PATH 只补充本机固定盘上的绝对目录。选定解释器后在同一基础环境上[分别解析配置](src/windows-desktop-paths.ts)。Git Bash 读取首个可用的 .bash_profile、.bash_login 或 .profile 及 .bashrc。PowerShell 读取当前版本对应的用户通用及控制台配置。初始 PATH 尚未包含的 SDK 目录也能参与解析。静态 PATH 可以引用自定义本机目录变量，支持 Bash 相邻的引号片段、PowerShell 字符串拼接和花括号变量，按配置顺序处理 PATH 的前置、追加和覆盖。PowerShell 分别解析用户目录 `$HOME` 和继承变量 `$env:HOME`。最后按[目录变量的用途](../../packages/agent/src/platform/runtime.ts)筛选本地安装根，结合 PATHEXT、Shell 方言和[实际文件](src/windows-tool-directories.ts)补充工具路径。只检查根和一层普通子目录，跳过宽泛的系统和用户目录、未选择的版本目录及存在同名命令冲突的候选。同一安装的目录联接与真实路径按一个位置处理，配置中被覆盖的路径不通过该安装的别名补回。安装根和直接子目录分批检查，约束并发与启动等待时间，不按目录项数丢弃已声明的安装。搜索列表型变量按分号分隔，逐项核对本机路径。[扫描回归](test/isolated/windows-tool-directories.test.ts)覆盖大目录、跨批同名冲突和取消。已存在的搜索位置优先，不读取项目配置猜测版本。Git 目录查找和配置发现共用 2.5 秒等待预算，跳过网络共享与非固定盘的工具目录探测。超时保留已有环境及按顺序已核实的 Git 和配置路径，不越过未完成的候选。自动推断未完成时放弃该轮推断，PowerShell 检查进程仍须确认清理。忽略文件缺失、解析失败和动态语句。[环境回归](test/isolated/windows-desktop-paths.test.ts)覆盖清单外的随机命令名和目录名、版本冲突、静态解析、两种解释器的独立配置及真实 Job。

Windows 桌面端只在同一解释器下复用基础环境。通过设置重新探测时，Service 重新读取账户登记的路径，保留已经验证的宿主助手，不叠加上次登记的目录。Windows 与 macOS 默认宿主每次[绑定执行目录](src/configuration/create-run-binding.ts)时，先按当前 Profile 登记的本地工作区、实际执行根和启动进程中的项目线索[隔离项目环境](src/workspace-shell-environment.ts)，再创建 Shell 配置。移除 Git 的仓库与索引定位变量、包脚本上下文，以及可归属于其他项目的工具路径、编译器头文件和库路径。对发现的同名工具，先按已识别的安装路径和别名实际目标排除其他项目的安装，再判断剩余候选是否冲突。保留当前项目及子包已选中的工具和无法归属于其他项目的共享安装。授权和执行共用同一执行根版本的配置。同轮记住已见的工作树，重新打开时按会话读取当前代次之前的执行根，避免把已退出的嵌套工作树误认作当前项目的子包。运行时缓存每个目录首次出现的代次，恢复旧代次时忽略之后才出现的目录。[项目环境回归](test/isolated/workspace-shell-environment.test.ts)覆盖路径列表、虚拟环境和工作树切换。每轮读取一份工作区目录清单，不访问其他项目的文件，不向命令传递清单，也不修改缓存或进程环境。[配对 Service 回归](test/fixtures/windows-desktop-startup.ts)验证两次项目绑定、账户路径刷新及 Agent 收到项目候选后独立调用。

[默认宿主](src/process-service.ts)单独记录已校验的随包工具目录。即使开发制品位于启动项目内部，[工作区环境过滤](src/workspace-shell-environment.ts)也保留 PATH 中该目录的准确条目和原顺序，OfficeCLI 与 rg 共用这一规则。相邻目录、其他变量和用户提供的同名环境变量不能据此保留其他项目的路径。见[隔离回归](test/isolated/workspace-shell-environment.test.ts)和[实际 OfficeCLI 调用](test/isolated/shell-configuration.test.ts)。

Windows 桌面 Service 直接定位已安装的 Git Bash。启动和关闭均无须准备或等待 Git 安装副本。重新选择解释器时沿用本代 Service 的 Office、文档工具及基础 PATH 位置，实际执行仍核验所需资产。恢复时核对当前执行资产，含旧 Git 安装树摘要的绑定拒绝恢复。当前命令的授权和实际启动仍按[Shell 运行规则](../../packages/agent/src/jobs/README.md)执行。

Windows 子 Agent 在同一 Run 初次装配与子会话绑定之间，如果工作区、根路径和目录身份一致，可复用已捕获的 Shell。父子会话的 epoch 独立计数，子会话仍独立装配工具与权限，实际启动仍逐次验明资产。每次权限决定并行读取模式、执行根与信任，等待所有读取结束，派发事务继续核对各自版本。见[运行绑定](src/configuration/create-run-binding.ts)和[权限配置](src/permission-configuration.ts)。

Windows 用户主配置中的 `sandbox.enabled` 在 Service 启动时读取。桌面端通过[配对通道](src/paired.ts)读取同一状态，并在[生命周期路由](src/http/server/register-lifecycle.ts)校验 Store 后保存原生操作结果。客户端内启用成功时，保存后复核开关与租约，立即更新当前进程。拒绝安装时先清除当前进程的启用选择和租约，再保存关闭选择。其他用户恢复系统服务不会重新启用这个进程。手动编辑配置文件要重启客户端，服务失效仍实时生效。[权限管理](src/permission-management.ts)使用已保存或默认的模式，不因服务失效降级 Auto。[权限配置](src/permission-configuration.ts)按该模式授权。Windows Shell 单独按[执行环境](../../docs/active/windows-shell-sandbox.md)派发。工作区内外的写入与服务恢复见[权限回归](test/isolated/permission-configuration.test.ts)。

从[服务入口](src/index.ts)进入 [HTTP 服务](src/http/server/create-server.ts)。会话请求归[会话路由](src/http/server/register-sessions.ts)，资源归[资源路由](src/http/server/register-resources.ts)，服务启停归[生命周期](src/http/server/register-lifecycle.ts)。对外数据结构归[同源 schema](src/http/schema/index.ts)。请求行为见 [HTTP 回归](test/isolated/http.test.ts)。

[单次运行绑定](src/configuration/create-run-binding.ts)在完整校验后封存所选模型及受信子角色明确指定的模型。恢复保留旧快照已有的额外模型约束。[模型传输](src/model-transport.ts)与实际请求共用路由选择，按目标及生效代理计算摘要。Bun 自行处理的环境代理和涉及多个账号端点的 Codex 仍核对完整输入。检索、审核及网页访问的独立绑定保留。

[配置入口](src/configuration.ts)连接[配置构建](src/configuration/create-configuration.ts)与[单次运行绑定](src/configuration/create-run-binding.ts)。MCP 来源和本机插件分别从[来源配置](src/mcp-source-configuration.ts)和[插件存储](src/agent-plugin-store.ts)进入。

[项目注册](src/http/server/register-sessions.ts)接受可选的 projectCommandId。主动添加先解析真实目录并核对原工作区 ID。SQLite 在同一写事务内按规范目录 URI 选择或创建有效工作区，客户端使用返回的 ID。Service 通过[权限管理](src/permission-management.ts)初始化首次项目授权。普通注册不写信任。注册与控制写入仍是独立操作，权限写入未完成时不得仅凭目录存在推断授信。[宿主配置](src/configuration/create-bindings.ts)分类隔离数据根，Files 和检查点只消费传入的根及运行资产。

精简模式只改变新增历史的记录粒度。当前格式的审批判定、执行回执、恢复和历史读取仍走原路径。

## 配置与会话

[精简中断回归](test/isolated/tool-history-interruption.test.ts)在隔离进程中暂停候选计数或流式回复，用真实 SQLite 核对用户停止、引导、服务断开和重连。已派发的请求可作为继续使用的前缀，只有成功完成的原模型请求才产生优化结果行。恢复不会为找回精简的内容重做工具。[图片回归](test/isolated/compression-visual-retention.test.ts)分别核对小窗口先移出已交付 MCP 图片、较大窗口触发摘要与普通工具图片保留。[派发预检回归](test/isolated/compression-final-wire-refusal.test.ts)核对最终输入因失去私有历史绑定而在本地被拒，以及提供商实际拒绝两条路径。

默认[摘要策略](src/compression-configuration.ts)把已按可用输入封顶的水位交给 Core，在[产品手册](../../docs/handbook/features/models-and-configuration.md)规定的范围内先精简重复工具正文。显式自定义触发器不自动加入此策略。实际计数与前缀复用归 [Core](../../packages/agent/src/storage/sqlite/context/compression.README.md)，[长任务回归](test/isolated/long-running-compression.test.ts)核对 SDK 请求、连续摘要、原记录和轻量状态。

[默认自动摘要](src/compression-configuration.ts)由模型根据任务组织内容，不指定标题、分段或操作计数。只概括覆盖范围内的历史，区分已核实结果和推断，后续消息和工具结果优先。摘要不能替代正式计划审批。手动压缩指令保持原样。

[默认压缩器](src/compression-configuration.ts)按当前请求的模型 ID 和冻结 Run 配置取得[组装时的指令预算](../../packages/agent/src/context-estimate.ts)。自动判断和摘要准备据此识别真实历史。替换计数优先使用 Core 提供的替换消息，缺省时用相同边界还原固定前缀。指令仍占用窗口，裁剪后的指令块不会增加对话轮数。见[压缩窗口测试](test/isolated/compression-window.test.ts)。

[文件检查点](src/file-checkpoint-configuration.ts)展开自动摘要时，使用原压缩点与对应模型执行重建已覆盖的工具进度，再逐字核对完整摘要。不能按摘要前缀直接放行，也不能将回执里的路径与退出码当作新用户要求。见[压缩后写入回归](test/isolated/long-running-compression.test.ts)。只有旧压缩点需要恢复历史文件正文时，使用同一恢复函数按原始执行引用重建并参加全文校验，不依据摘要中出现的路径发起新的文件请求。

2026-11-06，本机 macOS arm64／Bun1.4.4 使用当前配置 DeepSeek `deepseek-v4-flash`、同连接及现有凭据完成[授权性能对照](../../tests/e2e/live/model/README.md#授权复用与审核性能)。准确 scope 的两轮 high 后续调用由每轮2次审核／2张卡降为1次／1张卡，critical 均准确拒绝；14个检查完整完成、零 timeout。已完成检查 total P50/P95：受控旧 medium／10秒为1481/2144ms（n8），新 low／3秒为1502/2127ms（n6）；本批未证明单次模型判定 P50 更快，主要收益来自减少调用。早先 default offline 合成样本的256-token输出不足原失败，以及 sandbox／夹具失败均保留在该测试 owner；危险命令只进入隔离记录适配器，未实际执行，不代表客户端全过程或长期模型／平台资格。

普通桌面首发可在创建请求中绑定 `firstInputCommandId`。原创建记录允许 Main 按原身份准备权限和附件。Store 在同会话、同 Store、同主体的首条运行请求应用后将会话纳入目录。应用前，已登记的启动前 Action 由 Runtime 按当前 owner 和原输入身份提交，用于自动命名等内部处理。工作树首发的目录发表和执行资格见[会话执行工作树](#会话执行工作树)。

公开 Session 目录的 `activity.hasCreatedWorktree` 是可选只读历史标记，沿[同源 schema](src/http/schema/index.ts)进入生成 Client／OpenAPI；Service 不检查 Git 或目录，不补写 Session。来源与快照语义由[Store owner](../../packages/agent/src/storage/README.md#目录分页)负责；工具／协议版本及目录能力声明保持。

同一目录条目的可选 `worktreeSource:{sessionId,workspaceId}` 只传递 Store 核实的唯一创建来源，供 Native 返回来源会话。Store 从准确的原成功 Tool 执行解码当前公开参数，再与封存的工作树请求比较。返回中只公布已核实的归属，入口只切换界面。准确工作树工具的 Auto 免审批和内部 Job 派发证据归[权限 owner](../../packages/agent/src/permissions/README.md#git-worktree-的准确权限)，手动、父子范围及删除保护继续沿原链核验。[实际 Git 来源回归](test/isolated/git-worktree-permissions.test.ts)

2026-10-26，本轮失败修复已通过21份受影响 Service 完整测试文件。夹具按持久权限控制保存 Full／工作区信任，并保持 Native Shell 的准确读取范围；普通输入沿原 Command 核 Run／Model 来源，显式 steering 与排队 follow-up 分别验证。Files 测试消费当前模型可见的文本回执及完整 baseline，不把呈现当作持久 JSON；原版本绑定、零重放、取消与清理断言保留。真实联验含257次文件读取、4／16槽混合 Shell 压测及公开 HTTP／SDK 读取；上下文预测只在提供准确捕获的呈现定义时取得资格，缺失定义的冷态读取仍明确不可用。Core复用原模型请求中已经封存的工具正文，并核对既有Store／Session／Run、调用、消息来源及不可变终态结果；不新增metadata字段，不改变统计数据结构，不重新执行工具或调用现在的格式器。主／子Agent及Run／step工具共用该通用路径，新增工具无需登记。相同事实在运行中、结束后和重启后保持同一统计口径；确实缺少原请求或来源冲突时才不可估算。机制与限制归[上下文owner](../../packages/agent/src/context-estimate.README.md)。该结果不代表全仓全量测试或其他平台资格。

开发 CLI/TUI、只读 Web 和 Desktop 使用 Electron 内置的 Node.js 运行 Service。Desktop 的 Main 使用当前候选的同一 Electron 启动独立配套 Service。开发 CLI 启动的共享 daemon 使用同一 Node 运行时。Bun 继续负责构建和测试。 [本地开发](../../docs/development/local-development.md)

Windows 桌面开发制品和默认的 [Electron 桌面专用发行制品](../../scripts/release/terminal-bundle.ts) 在同代 Service 中分别构建模型流与事件 Worker 入口。开发制品随包构建这两个文件，发行制品由同一候选清单校验。配套 Service 直接传入两个入口，避免每个 Worker 重复初始化整个 Service。模型流只导入所需的存储错误类型和网络路由，不再通过 Agent 根入口加载整个执行环境。同一 Service 的并发模型流可共享网络线程，每次尝试使用独立端口；事件 Worker 由配套 Service 持有至关停。 [开发制品](../../scripts/development/desktop-reload.ts) · [模型流入口](src/desktop-model-worker.ts) · [事件入口](src/desktop-event-worker.ts) · [多 Agent 并发内存对照与入口选择理由](../../.agents/notes/implemented/architecture/2026-12-21-windows-desktop-worker-memory.md)

桌面用户可在网络设置显式跳过应用与 MCP 目标的 TLS 校验。偏好由 Main 写入当前 Profile，按 Store 分开，源配置不能指定。传输只在开启时跳过目标校验，发送前重新检查开关，关闭后旧的未验证连接不能再发送请求。OAuth、代理本身及其他网络调用继续校验证书。

[证书设置](src/mcp-certificate-trust.ts)只保存是否跳过校验。[HTTP 传输](src/mcp-http-port.ts)默认验证 HTTPS 目标，含手动证书字段的来源配置会被拒绝。直连和代理隧道遵循同一开关。见[本机 HTTPS 回归](test/isolated/mcp-http-port.test.ts)。

[连接管理器](src/mcp-connection-manager.ts)为每个所有者独立管理连接。应用和用户设置复用认证策略、OAuth 凭据提供器、工具发现前后校验和关闭去重。关闭结果不明时保留原连接，禁止直接替换。应用按安装实例校验，用户设置按原来源和操作校验，只读取目录。[注册凭据标头](src/mcp-registry-headers.ts)只核验并写入已绑定的标头，不能改写地址、方法或正文。

内置应用 OAuth 写入或删除结果未知时，[原操作查询](src/plugin-authorization-handler.ts)在同一安装和账号锁下核对[凭据存储](../../packages/agent/src/config/README.md)的实际结果。确认后更新原回执并刷新或关闭连接。核对不重发授权或撤销请求，不能用本地记录推断远端撤销或资源清理成功。

应用发现按批次读取一次已验证的安装记录。桌面应用按固定的 Marketplace 安装 ID 直接核对账号绑定，不扫描其他插件的 owner 文件。[宿主](src/profile-app-connections.ts)可在新步骤后台预热连接。展示和派发复核只观察就绪连接，不等待在途握手。步骤开始后新增的应用工具留到下一步，已用连接失效仍会撤回。子 Agent 的本地 Shell 和文件读取保留任务归属与作用域检查。上下文采集优先使用执行核心绑定的 Run ID，同一批请求只有在会话、Run 和工作区均相同时才共用一次来源归属检查。实际 MCP 调用另行核对原来源、安装实例和凭据。

标准 MCP 应用由[应用声明](../../packages/plugins/src/catalogue/standard-mcp.ts)生成目录和固定发布记录。[账号层](src/plugin-accounts.ts)按已核验安装绑定选择自动、OAuth 或 Bearer。自动模式下，未保存凭据时由[应用连接](src/profile-app-connections.ts)匿名握手，不构造令牌。服务返回 401 后，[认证处理](src/plugin-authorization-handler.ts)仅在用户的连接操作中使用挑战信息继续 OAuth。后台恢复不打开浏览器。匿名就绪与凭据存在分别报告，工具仍按调用权限执行。回归见[独立账号测试](test/isolated/plugin-authorization.fixture.ts)。

应用声明的 address 字段启用可配置地址。发布端点标识安装实例，不用作这类应用的公开发现地址。[账号层](src/plugin-accounts.ts)从[同一凭据版本](src/registry-mcp-credentials.ts)取得用户确认的地址和密钥，按声明选择 Bearer、X-API-Key、原始 Authorization 或无标头。账号预览和共享连接都使用该地址。只有应用表单明确提交的本机回环地址可直连非特权端口，其他目标要求公网 HTTPS。地址变更后旧连接不得继续读取新密钥。见[安装](test/isolated/agent-marketplace-apps.test.ts)、[授权](test/isolated/plugin-authorization.test.ts)和[传输](test/isolated/mcp-http-port.test.ts)回归。

[Node 监听端](src/fetch-listener.ts)在私有回环地址接收原 HTTP／SSE 请求。[配套入口](src/main.ts)从 stdin 读一次私有启动帧，之后以父通道 EOF 检测所属宿主退出。共享 daemon 只从私有发现端点交付原实例身份和 HTTP 连接信息，脱离启动客户端后继续持有原端点和 Store。回环连接关闭与进程资源收尾分别由各自 owner 确认。 [配套生命周期](../../docs/handbook/server/lifecycle.md#默认客户端与源码入口) · [共享 daemon](#显式-daemon)

新建 Terminal 将 Electron、Node 版本及 SQLite 动态库封存在同一清单。配套 Service 和共享 daemon 启动时核对当前进程与候选的绑定。Native 的 Service 使用外层清单锁定的 Electron，独立 Terminal 的 Service 使用自身的 Electron。Windows 新候选已接入 Electron Node 安装前门，Windows x64 原机验收仍待完成。 [发布控制](../../docs/active/release-control.md)

## 配套桌面的会话执行与读取

[桌面正文预览](src/desktop-reply-preview.ts)只在配对实例注册，通过[私有读取路由](src/http/server/register-lifecycle.ts)供 [Main](src/paired.ts)读取。沿用本机 Host 和 Bearer 校验，拒绝 Origin 和 URL 参数。该读取不触发写操作的事件唤醒。每次读取按 Store、Session、Run、Execution 获取原正文偏移之后最多 16,384 个 UTF-16 码元。追上生产者时最多等待一秒，每个执行最多八个等待读者。超过 1,048,576 个码元、取消或执行结束时移除临时引用，历史仍按完整输出链读取。此路径不传思考、工具参数或续写数据，不进入公共 Client 或 Web 接口。见[隔离回归](test/isolated/desktop-reply-preview.test.ts)。

Windows Electron 配套 Service 为主、子每个 Run 建立独立的[异步循环](../../packages/agent/src/run-loop-scheduler.ts)。模型请求在原 Run 所有者中组装，等待模型或工具时不独占 Loop 线程。各 Run 分别维护自己的信号、检查点、工具批次和失败计数。其他平台沿用独立 Loop Worker。Agent 间的派发、输入和结果仍经原命令及持久事件传递。

Windows 配套 Service 将已授权存档整块读取、内存正文块发布和模型请求归档文件 I/O 交给按需创建的文件 Worker。同一 Run 的在途操作使用同一线程，其他 Run 只能借用已结清工作的线程。文件操作结束后最多空闲两秒，最后一个 Run 关闭或 Service 关停时立即回收空闲线程。Service 在派发前核对存档和作用域，SQLite 原写入 Worker 继续核实发布内容并成为唯一登记者。取消传到所属操作，退出前等待在途效果结算。Node 各线程复用首次加载成功的 FFI 绑定，逐次文件、ACL 和内容验证沿原检查。Provider 接入、工具授权和持久效果仍由原 Run 所有者调度。 [Core 执行与文件边界](../../packages/agent/README.md) · [FFI 绑定](../../packages/agent/src/platform/native-ffi.ts)

会话窗口、历史消息、状态及变更游标由 [SQLite 只读队列](../../packages/agent/src/storage/README.md#桌面会话读队列)读取。Windows Electron 配套 Service 启动时预热主会话队列，发现已有未删除的子会话时也预热子队列。事件 Worker 独立加载[事件校验规则](src/http/schema/event-stream.ts)，单独订阅事件不需要加载[子详情依赖](src/desktop-child-observation.ts)。子队列首次创建时通知事件 Worker 准备[展示记录](src/http/schema/conversation-records.ts)和[子详情所需的校验规则](src/http/schema/conversation.ts)和独立连接，直接读取也能启动准备。子详情通过[只读消息投影](../../packages/agent/src/runtime/conversation-observation.ts)复用主会话的来源校验，不创建执行 Runtime，仅在核验需要正文的 Agent 邮件时加载归档读取。Service 侧子连接空闲 60 秒后关闭，事件宿主保留快速读取通道。预热失败沿原读取路径处理。其他配套环境仍预开主、子队列。会话窗口在相应只读事务中核实会话层级、派发与水位，同批取得窗口所需的输入解释来源，并将已证实的层级用于后续游标读路由。执行写入和变更发布由原 Store 持有。 [配套装配](src/process-service.ts) · [客户端子详情](../desktop/docs/background.md#native-当前会话环境信息与子详情)

Windows 配套 Node Service 另外持有已提交事件的回环只读宿主。私有配对管道交付其地址，SDK 校验环回身份并使用原配对凭证。事件扫描、背压和重放使用原 SSE 协议。已绑定的子详情通过同一宿主读取持久状态和消息变化，仍沿原子派发、Store、会话和游标复核。writer 提交后发出唤醒，读者以 SQLite 持久记录及轮询恢复漏掉的通知。只读宿主断开时 SDK 沿原端点续读。 [已提交事件宿主](src/desktop-event-host.ts) · [事件响应](src/event-feed.ts)

带准确父会话和派发身份的子详情首窗也可由已提交事件宿主读取。主、子使用同一窗口投影和预算，Fork 来源在窗口事务内核实。已绑定子详情遇到普通 SSE 传输结束时，Native 可先从已应用游标向独立宿主续接。游标失效或 Store 身份变化按原基线重新核对。 [窗口响应](src/conversation-window.ts) · [Native 观察与续接](../desktop/electron/native-caller.ts)

独立 Loop Worker 丢失或在途文件效果失联时，取消受影响 Run 的在途模型和工具效果，未确认的文件工作不得自动重放。由 Service 等待已派发效果结算并释放许可，故障沿原 Run 身份结算。工具内部交接只传循环决策字段，持久回执保留正文及来源。桌面主、子分别拥有独立的模型历史准备名额，默认取可用逻辑处理器数与内存限额的整 GiB 数中的较小值，至少为 1，可通过 modelPreparationConcurrency 指定，并保留各自的逻辑读队列。Windows 配套 Service 的历史和估算队列可以借用[空闲 WAL 连接](../../packages/agent/src/storage/README.md#桌面会话读队列)；同类请求超出名额时等待，待组装结束或提前退出即释放许可，网络派发不占上下文准备名额。长流交还 Service 写入后，失败或停止时收尾提交已收到的尾段。 [执行隔离与内存取舍](../../.agents/notes/implemented/architecture/2026-12-21-windows-desktop-worker-memory.md) · [执行宿主](../../packages/agent/src/runtime.ts) · [流式提交](../../packages/agent/src/execution/index.ts)

Windows 配套桌面的[模型流宿主](src/desktop-model-host.ts)负责取得 SQLite 增量写入通道和等待线程退出。[流式处理](src/desktop-model-stream.ts)只接收该端口，从存储公共入口复用检查点条件，不在每个请求中加载 SQLite 宿主。模型线程的 V8 新生代上限为 4 MiB，用于减少并发短命对象的峰值；不限制老生代、正文大小或请求并发数。内联字节按各自正文和推理增量累计，跨增量的 UTF-16 代理对仍按拼接后的 UTF-8 字节计算。超过原 64 KiB 门槛后沿原路径交还宿主处理并释放临时前缀。[入口与边界测试](test/isolated/desktop-worker-entrypoints.test.ts)

Windows 配套 Node Service 的普通、可搬移 SDK 模型连接由[当前 Service 的模型线程池](src/desktop-model-pool.ts)按需调度。每线程同时承载最多 6 次尝试，满载即新建线程，不增加模型请求排队。每次尝试独立持有消息端口、绑定、传输、取消控制器、背压和 SQLite 增量写入通道。请求端口关闭与对应尝试编号的清理回执都到达才正常释放。取消只发往所属端口。两秒内无法确认清理或收到失败回执时，该线程停止接单；有其他尝试时报告清理未确认，最后一路释放后终止线程。线程异常退出会影响同线程所有在途请求，池不重发已开始的请求。最多保留两个空闲线程，空闲 30 秒退出，关停等待全部退出。[并发和隔离回归](test/isolated/desktop-model-pool.test.ts)覆盖扩容、凭证、取消、超时和回收。[Windows 制品探针](test/fixtures/windows-model-worker-pool.mjs)用 Electron 的 Node 模式运行，参数为制品的 @kite-ai/service 目录。

[原生引导](src/responses-steering.ts)只用于官方 OpenAI API Key、GPT-6 系列、Responses 协议和支持的普通流式请求。该绑定由 Service 持有，Windows 下也不跨尝试移交给线程池。WebSocket 使用同一网络策略，握手失败且尚未提交请求时沿原 HTTP 发送。只在推理项或待确认引导期间短暂保留连接。重新派发必须匹配原会话、模型、凭据、路由、配置、工具和已有输入。忽略位置后移但值和来源不变的宿主容量提示，只追加新应用的纯文本引导。正文、工具与上下文变化均不能继续旧推理。

`response.steer.accepted` 只表示排队。核对原响应结束、逐条接收回执和后继 `response.created` 的父响应后，才向 SDK 交付新流。父响应已结束且后继尚未创建时，迟到的引导等到取得新响应 ID 后再发送。单条引导被明确拒绝且回执匹配时可用完整输入重新请求。已提交但结果不明、断线或错误父响应均禁止自动重放。连接仅在本次步骤内有效。详见[连接与连续引导测试](test/isolated/responses-steering.test.ts)和[两种协议的会话测试](test/isolated/session-model-protocol.test.ts)。

Chat Completions 保留原 HTTP 取消和重建路径。官方 OpenAI `gpt-6-luna` 的 Chat 函数工具请求要求 `reasoning_effort: none`。[模型绑定](src/configuration/create-run-binding.ts)在普通任务未指定档位时显式设置 `none`，模型设置保存和任务启动均拒绝不兼容的显式选择。专用模型调用和原有恢复绑定仍走原流程。

原 owner 完成授权与派发事务后，Worker 才可开始请求。内联部分正文与本地执行共用[保存条件](../../packages/agent/src/model-checkpoint.ts)，首段正文立即提交，后续按已保存长度合并，结束时提交剩余正文。检查点通过专用端口提交到唯一 SQLite writer，每次复核原 Run、会话、执行和 owner，验证正文前缀与停止状态。Worker 开始网络请求前失败时可沿原 Provider 入口执行。开始后由原尝试处理错误，终态与工具执行仍由原 owner 结算。大正文归档、本机 OAuth、注入式传输、压缩、图片观察与原生搜索继续沿原效果路径。 [模型流宿主](src/desktop-model-host.ts) · [原模型执行](../../packages/agent/src/execution/index.ts)

默认压缩器复用 Core 的原请求预测，独立调用缺少预测时才自行组装计数输入。自动压缩在 Core 预测之上单独检查安全余量。可压缩性判断、固定内容、摘要替换和展开预检通过同一计数入口接收 Core 提供的冻结校准状态。发布对比保留未加余量的触发测量与同口径本地对比。Windows 配套 Run 的可选用量估算在终态之后生成。就绪回执发出后，Service 直接向估算 Worker 投递固定输入，核对统计分项和压缩计算结果。启动验证失败时注销计算回调，记录 `context_projection_worker_failed`，后续请求沿用 Core 本地计算。正常运行期间的队列饱和、取消与待重试估算仍遵守原有边界。读取同一版本的估算请求共享后台工作。Service 核对快照并组装输入后，把字符计数及分类交给有界计算 Worker。压缩计算优先取得下一执行位置，统计取消或失败保留待估算事实，供后续读取或重启恢复。已准入请求的统计快照、分块索引和文件引用沿各自的只读队列核实。 [计算调度](src/context-projection-worker.ts) · [凭据事务及重放条件](../../packages/agent/src/storage/sqlite/turn-context-estimates.ts) · [设计剩余范围](../../docs/plans/2026-12-11-desktop-conversation-critical-path.md)

统计 Worker 同时运行一项工作。活跃任务取消或超过 15 秒后，宿主等原 Worker 退出，再接续等待的请求。压缩在 Worker 饱和或不可用时保留同步估算。Windows Node 24 的隔离对照使用约 698 KB 历史，统计结果一致，主线程定时器实际等待为 65.75 → 2.01 ms。这组数据只覆盖纯计算和线程往返。 [估算回归](test/isolated/context-token-estimate.test.ts)

2026-12-12，Windows Electron 44.3.0 配套的 Node Service 和 SQLite 隔离验证中，断开已就绪的事件流并取消另 32 次并发订阅后，从原持久游标约 3.8 ms 读到断线期间写入的变更。保留活跃订阅关停 Service 的两轮用时为 100.2 和 109.7 ms，均以退出码 0 结束，并重新取得原隔离 Profile 的排他锁。读 Worker 可按原 Store 重建。独立事件宿主整个退出时，客户端回到主端点，独立地址的重新认证和恢复仍是后续边界。 [事件宿主](src/desktop-event-host.ts) · [事件回归](test/isolated/multi-service.test.ts)

已封存并派发的 Model 请求也可通过现有 `context/estimate` 只读估算。桌面可以在首字之前请求该估算。估算与终态结算、累计 Provider 用量及模型窗口分别提供。 [首字前 HTTP 回归](test/isolated/context-token-estimate.test.ts)

2026-12-11，在 Windows Electron 44.3.0 配套 Service、SQLite、两份隔离日志与本机受控 Provider 中，Service 控制线程各暂停约 4.4 秒。Fork 和 Shell 的子 Runner 在此期间各提交 10 次正文检查点，两个子窗口各采到 10 和 11 个新正文版本。暂停唯一 SQLite writer 时两边保留当前内容，释放约 65 和 63 毫秒后分别采到正文续读。四个 Run 最后一个模型效果返回至持久终态为 68–422 毫秒，终态事务为 8–25 毫秒。原版 Shell 单份任务的收尾对照为 25.27 秒，其中同步估算约 25.11 秒。两次运行负载不同，数据用于核实收尾的依赖移除。 [估算与终态回归](test/isolated/context-token-estimate.test.ts) · [桌面实测范围](../desktop/docs/conversation.md#大会话首次构建)

同两份日志再次以五种边界分开暂停复验。分块索引在改前全部进入 writer，本轮 805 次均由模型历史和估算的只读线程执行。其他存档引用路径仍使用原登记读取，整段样本中的 writer 引用查询数有所上升。四个目标 Run 均持久化为完成，最后一个模型效果返回到终态为 93–431 毫秒。

## 会话执行工作树

[工作树列表](src/desktop-startup-worktree-coordinator.ts)按已接纳的创建记录关联项目 ID 和名称，仅返回同项目、未删除的创建会话标题。展示字段不参与删除授权。

一次授权内，权限模式、信任和计划检查共享同一 Runtime、会话和执行对应的身份读取。权限策略、Shell 描述和风险审核共用该执行的目录核对结果。授权返回时释放本次读取，即使异步任务仍在继续，也不能复用旧决定。不同执行、不同 Runtime 及下一次授权各自读取。默认权限策略可为无等待的只读 Shell 启用直接派发。Tool 和 Job 分别授权，SQLite 在派发事务内复核执行根代次、权限模式及信任版本。外部权限策略和计划约束仍保留分阶段复核。

[模型请求装配](src/configuration/create-run-binding.ts)从登记 Workspace 取得项目路径，[工作区装配](src/assembly.ts)按当前会话执行根和已确认的操作目录核对 Git 工作树。模型与桌面共用[同仓检出及 HEAD 核验](../../packages/agent/src/tools/git-worktree/execution-root.ts)。Shell 信息取自当前装配，权限模式由会话已有的只读入口提供。外部权限接管或查询失败时省略模式。环境快照不替代任何授权检查。子目录向上定位最近的 Git 检出，其他检出需与项目共用 Git 元数据且指针双向一致。没有有效候选时使用默认执行目录所属检出，非 Git 目录的内部核验结果为 null，模型上下文省略工作树字段。见[同轮真实 Git 与请求回归](test/isolated/session-execution-root.test.ts)。

[执行上下文](src/session-execution-root.ts)统一解析登记项目根、会话选择和目录可用性。Shell 复用切换时的 Git 登记解析。项目指令只由可用的原项目目录初始化主根快照，关联工作树独立读取。清理保留已登记的位置，即使其他项目的原目录已被替换，也按本次删除目标检查占用。继续委派给原子会话时，沿用该子会话自己的当前目录，复核原工具、Shell 安装及权限配置。已派发任务的恢复仍核对原始执行上下文。目录不可用时，权限配置从 Store 读取会话执行根版本以保持派发一致性，无需读取物理目录，也不据此授予项目文件访问权。

[桌面存储统计](src/desktop-storage-usage.ts)由配套服务按当前 Store 和主体合并并发读取。配置目录内的核心库和日志计入会话，按当前[资料空间索引](../../packages/agent/src/storage/sqlite/output-collection.ts)的内容哈希区分资料与其他会话原件，其余计入设置与其他。工作树按受管首发登记逐页读取，扫描前后核对原分配和 Git 登记身份，跳过 Git 元数据、符号链接与跨设备子目录，硬链接去重。未核实或扫描失败的工作树不纳入合计并标记不完整。结果是读取期间的采样。见[分类测试](test/desktop-storage-usage.test.ts)、[资料空间回归](test/isolated/output-files.test.ts)和[真实工作树回归](test/isolated/desktop-startup-worktree.test.ts)。

[桌面存储管理](src/desktop-startup-worktree-coordinator.ts)沿用[首发工作树私有通道](src/desktop-startup-worktree.ts)。按当前 Store、主体和原创建命令分页列出已接纳记录。[目录发现](src/desktop-worktree-discovery.ts)只读检查当前配置的工作树目录，跳过已登记路径、普通文件夹和链接，核对 Git 双向登记后补充发现项。确认前可以使用列表中的发现项定位目标，只检查目标身份与占用。确认后按目录身份摘要重新发现目标，核对对应主树和占用，不接受界面路径。原创建记录另核来源和分配身份，项目仍在时核验信任。关联会话尚在时，核验摘要绑定创建会话、标题、控制修订及消息序号，必须显式请求联动删除。确认后才启动 Git Worker 复核检出身份、HEAD、登记摘要和文件树，检测到等候确认期间的文件改动即停止。受管目标通过复核后向 Store 预约。仅原 Worker 确认成功后才同时登记移除并删除对应会话。桌面删除使用独立的本地改动丢弃模式，工作树内容变化会使原确认失效，保留 Git 分支。列表和单项查询从在途任务或 Store 预约返回删除中状态，已移除的目标在单项查询中返回移除回执。服务中断后，有首发记录的工作树由持有租约的协调器依据原 Worker 回执收尾。发现项重新扫描磁盘。未知结果不重放。见[真实工作树回归](test/isolated/desktop-startup-worktree.test.ts)。

支持受管 Git 进程生命周期的 Native 配套 Service 暴露私有 `desktop_startup_worktree` 能力。收到首次发送时，预留事务创建并发布会话，同时保存该会话的用户消息。提交原输入会补齐附件引用、冻结起始提交并预留独占目标。Service 从已登记、可信的来源项目创建分离 HEAD 工作树，核对实际 Git 登记与物理目录，再将候选根交给附件准备和首轮受理。SQLite 在同一写事务裁决取消、执行根移交与首条 `run.start` 受理。Runtime 创建首轮时沿用原用户消息 ID 并将消息绑定到该轮。工作树移交后，已受理的输入或轮次沿普通停止路径处理。[首发协调器](src/desktop-startup-worktree-coordinator.ts)

首发私有回执的 `gitCommands` 读取同一尝试已冻结的提交和目标路径。登记和检出参数与 [Git worker](../../packages/agent/src/tools/git-worktree/git.ts) 共用构造逻辑。已有核验目录身份时才设置 `verified`，该字段独立于会话绑定结果。原工作进程活跃时，配套 Service 只读观察原门闩中的有界输出快照，连同快照修订通过同一主体的私有回执返回。在处置原进程门闩前，配套 Service 将该次创建的输出和实际退出码保存到原尝试。[真实 Git 回归](test/isolated/desktop-startup-worktree.test.ts)

同一主体的桌面私有通道可在首轮受理前为原尝试选择在当前项目继续。Store 先固定该决定及续发 Command，原 Git 按已受管的停止和回收路径执行。Service 在原项目执行根准备续发文件，Store 核对信任及准确原消息后受理续发，由普通 Run 接管原消息。Git 清理与续发独立；工作树已先受理时只返回原结果。续发准备确认失败时，桌面仍可进入同一普通会话并重新发送草稿。[Store 回归](../../packages/agent/test/isolated/storage/startup-worktree.test.ts)

桌面双工作树变更沿同一私有通道的 `changes` 读取。Service 核对原主体、Store、Workspace、Session、已接纳尝试和首次绑定的目标。来源与目标分别核实持久目录身份及同一 Git 仓库的登记，返回经核实的路径及读取状态。恢复沿原物理目录和仓库身份，分支名称只供界面展示。该读取保持原执行根与权限流程。[首发协调器](src/desktop-startup-worktree-coordinator.ts)

首发移交前失败时，Service 保留用户消息及其已核验的附件引用。移交前明确取消时，Service 撤回该次消息。失败或取消写入 Store 后，原会话即可接受新消息。新的 Command 分配独立工作树目标并核对本次附件绑定，移交后只把新的输入送入首轮。旧尝试继续按自身进程门闩、Git 登记、目录身份和占用回收。Main 的准备失败仅能结束仍处于预留阶段的准确尝试，并沿原失败结果回收资源。旧尝试正在停止或清理时，后续首发可在独立调度位置继续。仓库锁串行保护同一仓库的实际 Git 写入。[Store 执行根及首发尝试](../../packages/agent/src/storage/README.md#当前会话执行根)

桌面首发的 Git 创建和移除要求支持私有进程门闩的受管 worker。创建先持久记录目标目录的物理归属，再执行 Git 写入。旧尝试的原创建门闩封存后，若仍有候选目录或 Git 登记且缺少原始归属记录，Service 持久结算原失败或取消并记录保留原因。重启后沿用同一终态和保留记录。新的发送可以按原会话发起独立尝试。[受管 Git 工作进程](../../packages/agent/src/tools/git-worktree/README.md)

[Files 和检查点](src/file-checkpoint-configuration.ts)使用已核验的会话执行根和物理身份，普通工具创建的工作树无需桌面首发记录。读取规则与切换次数无关。切换免审与删除的受管写范围分别依据同一项目的创建回执或接纳的首发记录，核对真实目录身份。显式指定目标的创建记录仅支持切换，删除不自动获得受管写范围。删除按目标在一次 Store 读取中核对登记路径及其可解析的物理位置，缺失目录沿最近可解析父目录定位。执行前仍核对目标身份。普通授权只读取项目身份，外部 Skill 目录由相应设置和技能发现读取。PowerShell 在计划阶段按会话执行根判断只读操作。配置目录及其数据沿通用路径授权，独立部署的数据根和运行资产仍按宿主范围处理。首发尝试的归属、取消和清理仍由首发记录判定。[首发回归](test/isolated/desktop-startup-worktree.test.ts) · [切换回归](test/isolated/session-execution-root.test.ts)

[配套设置](src/desktop-worktree-settings.ts)将首发目录偏好保存在当前 Store 的私有宿主记录中，默认根为 `~/.kite-code/worktrees/`。保存时核验自定义目录的绝对路径、持久位置、可写性、物理路径与私有权限。尚不存在的目标须有可核验的直接父目录，保存偏好时不创建目录。提交首条输入时重新核验配置并封存目标，执行和恢复沿原尝试、原父目录身份及同级 `.kite-startup` 记录。Windows x64 继续要求目标根和操作记录使用私有 ACL。固定守护进程先将 worker 纳入 Windows Job，再允许它启动。守护进程在配套 Service 意外退出后仍负责收束原 Job，并保存停止证据。后台结合原作业的停止证据、系统启动身份、Git 登记和文件物理身份结算清理。若守护进程本身在一次可能的仓库变更中意外退出，且缺少停止证据，后台保留现场，在核实系统已重新启动后继续处理。[Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) · [Win32 对象生命周期](https://learn.microsoft.com/en-us/windows-hardware/drivers/kernel/life-cycle-of-an-object)

[真实 Git 回归](test/isolated/desktop-startup-worktree.test.ts)在 macOS 验证 Git 派发前可读取已发布的会话和用户消息，此时模型尚未调用。测试分别暂停失败后的附件绑定核验和已取消的工作树准备，确认同一会话可在另一目录创建工作树并完成新输入的首轮。恢复旧尝试后，核对旧 Git 登记释放及共享原件保留，新工作树、附件和会话绑定仍可读。另核对固定提交、首轮沿用原消息 ID、取消和重启接管。Windows x64 的原生 Git 和普通 Electron 回归已接入[现有 Desktop CI](../../.github/workflows/required.yml)，本轮仍待实际 Windows 主机运行。

2026-12-06，Windows x64／Bun 1.4.4，在 `beeee0d53` 加本次差量运行上述 Service 回归。使用较短的隔离根时共 199 项断言通过。已验证旧目录兼容、自定义目录首次创建、Service 重启前恢复默认，以及重启后仍沿原目标接管已创建的工作树。较深的夹具路径曾在 Windows 旧尝试清理阶段超时。

macOS 的 [Shell 装配](src/configuration/create-run-binding.ts)为当前根任务提供已完成创建的核验入口。后续新树查询由宿主对照该任务的审批和 Git 登记，沿用独立的只读沙箱。见[审批与检出回归](test/isolated/shell-worktree-create.test.ts)。

[执行根解析](src/session-execution-root.ts)以 Store 的 Session／epoch 与实际目录 dev/ino 为可信根，不改共享 Workspace。使用工作树只切执行目录，会话仍属于原空间并保留在原空间会话列表中，Session ID 与父子身份不变；exit 返回原空间的原始目录，不迁移会话。模型的 `git_worktree create/exit` 由[Host](src/worktree-host.ts)绑定原 Tool。创建成功后进入新工作树，退出不删除工作树。Tool 成功与根变更在同一持久事务提交，下一 step 重装 Files、Shell、权限及检查点，会话的根目录指令沿用原快照。创建通知、Shell workdir、客户端阅读导航没有这种 authority。 模型环境将已核实的同仓库工作树与默认 Shell 目录分开呈现，并区分当前任务和历史候选。仅使用有限的、当前会话选中历史内的原始执行回执。同一工作树与其子目录共用一项，原项目及其子目录不占名额。压缩在覆盖范围内按已核实工作树保留有限的原回执引用，不受尚未压缩的尾部记录抢占。恢复及展示时重新核验已登记目录，移除或失效的工作树不会显示。

创建和退出均校验原仓库与实际目录身份，派发时复核原证据。模型提交 `list/use/remove/observe` 在参数校验时拒绝。源仓库、目标登记和路径变化的核验错误沿原工具回执返回。 [工作树 owner](../../packages/agent/src/tools/git-worktree/README.md)

[默认装配](src/configuration.ts)按根 epoch 缓存整套 binding；每个历史 assembly 活到原 Run 和已派发 Job lease 都释放，不在切根时销毁。权限用实际请求的 Session／Execution 根分类，包括父策略约束子请求；原模型恢复只读其封存根。配置与工具上限仍取原 Run，新的工作区指令不授新工具。删除占用读取还核当前执行根、待提交使用目标及未终态 Job 历史根；任何读取不完整／身份变化拒绝删除。检查点按物理根隔离，具体恢复合同归 [Files owner](../../packages/agent/src/business/file-checkpoints/README.md)。集成断言见[同轮显式切换测试](test/isolated/session-execution-root.test.ts)，不从受控模型推定真实客户端全过程或其他平台资格。

Native 只读 `GET /v1/sessions/:id/execution-root` 复用同一解析器，核调用者固定的 Store／Session／原 Workspace 后返回当前物理目录和含 epoch／目录身份的 revision。它不采用历史工具消息或 renderer 路径，不改变会话归属；拒绝 Origin，不进入 Cookie Browser facade。目录被替换或根发生漂移时明确失败，不回退原项目。读取不写 Store，响应禁止缓存；[HTTP／SQLite 回归](test/isolated/session-execution-root-http.test.ts)覆盖已提交 use／exit、同路径新 epoch、归属不变及失效目录拒绝。

2026-11-25，Windows x64／Bun 1.4.4 的[同轮回归](test/isolated/session-execution-root.test.ts)通过 2 项 47 个断言。模型端使用本地固定 SSE。流程通过原生 Git 创建、列出和切换合成工作树，通过 Files 读取源码，经受管 Shell 处理 CSV 与 PDF，再退出并读回原目录。提取文字与渲染阶段的请求仅包含文本和路径，显式查看 PNG 后才接收页图。另核未登记目标的派发拒绝、派发摘要不符及同路径目录替换均无法提交新执行根。 [子 Agent 权限回归](test/isolated/git-worktree-permissions.test.ts)

## Trajectory 与独立 Trace 消费

[Trajectory source](src/trajectory/index.ts)将原 Store 的短事务 Reader 与 Runtime typed Evidence 交给同源 HTTP／生成 Client，事件分页固定 upper、逐页准入，无跨页 lease；只有材料读取持有有界分片 lease。旧 Session Logs 与通知 floor 的语义保持。原事实、材料、恢复与 GC 归 [Agent trajectory owner](../../packages/agent/src/trajectory/README.md)。

同源 schema／OpenAPI／生成 Client 保留可选第一方 `display.outputPresence`，描述原输出正文存在性、调用数量、完整性及准确 Evidence 绑定；它不代表正文已加载，不补读 Artifact，也不改变 API major 或材料权限。第三方 Trace 继续排除整个 `display`，既有授权范围不扩大。

[默认装配](src/trace-runtime.ts)从本 Service 已构建的固定目录校验 QuickJS-WASM 与 OTel runner。两个 runner 由同一 Electron 的 Node 模式启动，使用受控环境和各自的原私有管道。TraceHost 的独立 consumer DB、凭据用途、安装、独立数据／Origin grant、实时／历史队列和第三方隔离归 [Trace owner](src/trace-extensions/README.md)；官方 SDK／Exporter、私有 open-span／spool、decoded OTLP 结果与发送前再授权归 [OTel owner](src/trace-integrations/opentelemetry/README.md)。普通业务 ExtensionHost 和 Full 权限不授予 Trace 外发资格。consumer 装配失败仅使该能力不可用；原进程退出或资源关闭未知保留 owner，不能伪装关闭成功。

`trace_extensions`只在可信 Host 已装配时声明。管理路由 `/v1/trace/extensions` 与有限官方安装 `/v1/trace/integrations/opentelemetry/install` 共享原认证／Origin 门禁，不接收自报主体、任意宿主路径或凭据 resolve。安装不自动授权／启用；历史任务首次固定范围及 upper。Host 连续 ACK、扫描穷尽、材料完整性及 OTel 远端接受分别报告。[真实 HTTP／Client 回归](test/isolated/trace-http.test.ts)核安装→独立授权→历史控制→撤销／卸载与零业务写入，隔离与真实接收端证据分别在上述 owner 中维护。

## 消息历史变更协议

可选能力`message_changes`公开只读`GET /v1/sessions/:id/message-changes`，闭合查询和回应来自[HTTP schema](src/http/schema/index.ts)并生成Client及OpenAPI。原Store与持久变更范围由[Runtime/Store](../../packages/agent/src/storage/README.md#消息历史变更读取)核实，Service沿`messageResponses`保原公开消息、Fork来源及正文引用投影，不从SSE载荷拼装消息，不发起补写或重放执行。首个候选页可取得Store当前序号上界，后续固定该值，回收/过期要求新基线。桌面和已协商该能力的 Web 网关读取同一投影。普通消息 SSE 可转发 Store 投影的可选 `updatedAt`，作为已保存的会话目录排序事实。Files 通知也可包含 Store 核实的原 `outputRunId`，供客户端定向更新该轮列表。消息增量仍由原只读接口读取。进行中的内联思考可带 UTF-8 字节数，思考详情仍由原模型输出接口提供。[真实HTTP回归](test/isolated/http.test.ts)覆盖分页、保存消息、闭合查询和Store拒绝，客户端接收边界归[Client owner](../../packages/client/README.md#消息历史增量)。

配对宿主读取 `GET /v1/sessions/:id/conversation-window` 时固定 Store 和上下文选择。支持 `conversation_window_latest` 的 Service 可在首窗读取事务内确定消息上界，续页携带原上界。子详情同时提供子派发与父会话身份。普通窗口最多 48 条连续记录，使用 1.5 MiB 的序列化预算。支持 `conversation_window_anchor` 时，首窗可用 `anchor=turn` 按已核实的轮次输入向前扩展，最多 192 条，扩展页使用 2.25 MiB。仍在连续范围之外的原输入可随首窗通过 `openingInputs` 返回。SQLite 在同一快照多查看一个公开记录的位置，确定是否确有更早历史。仅在有更早记录或序列化预算截页时，`nextBeforeSeq` 才指向继续向前读取的连续页边界。Run、工具、创建批次和已结算计划审阅随页返回。长正文继续沿原消息分块读取。此读取使用原调用者身份，对带浏览器 Origin 的请求拒绝。公开响应和兼容检查由同一 [HTTP schema](src/http/schema/index.ts) 生成。

配对宿主在首屏请求发送 `x-kite-conversation-output-files: 1` 时可接收 `outputs`。Service 用已认证主体在同一 SQLite 快照投影首屏实际包含的 Run。每个已核实来源最多带 6 张卡及后续页位置，总量最多 16 个来源且占用原页预算内至多 48 KiB。存在来源且项目为空表示已核实该页为空，未随页提供的来源由客户端独立读取。子来源沿原派发、子 Run 和父 Run 核对，文件字节和操作仍用原输出入口。旧客户端未发送请求头时继续收到原窗口字段。[输出接口回归](test/isolated/output-files.test.ts)

`session_state` 能力提供只读会话状态、倒序历史、固定水位的轮次位置索引和原消息文本分块。大正文的预览带 UTF-8 字节数和 SHA-256，正文块核原 Store、Session、Message、序号、摘要与偏移。默认历史和完整 View 沿原读取合同，Desktop 的具体采用和验证归[Desktop owner](../desktop/docs/trajectory.md#执行观察与操作准入)。

`GET /v1/sessions/:id/view` 可用 `includeMessages=false` 在同一读事务取得完整 Run 和执行事实，消息字段返回空列表。供已经通过独立历史 reader 读取消息的调用方使用。支持的根执行目录投影见[存储 owner](../../packages/agent/src/storage/README.md#跨会话原-job-目录)。

## 会话持久文件

交付文件列表在现有来源准入后只返回已登记的元数据，不读取归档正文。PDF 页渲染读取准确归档引用后以实际 PDF 文件头准入，再执行原解析与渲染。单文件解析和下载继续使用原归档引用。 [识别边界](../../packages/agent/src/business/output-collection.README.md#存储与读取) · [HTTP 回归](test/isolated/output-files.test.ts)

`input_files` 能力通过现有受认证 Session 路由提供流式二进制上传、稳定导入查询与释放；参数与响应进入同源 schema／生成 SDK。上传上限 256 MiB，完整 SHA／size 核验后才返回准确原件引用，正式输入绑定仍由原 Command 事务负责。缺失能力不伪装为上传成功，旧 URI 输入继续保持原含义。

默认 Files 装配依次组合工作区检查点、只读输入、Plan owner 协调与会话输出；请求分类和 execute 使用同一准确目标 revision，不放开整个 Profile。`read_file` 限于源码与工程文本。PDF 和其他文档通过受管 Shell 处理，上传文档使用已准备的工作区副本。PDF 页图在 `view_images` 显式读取时通过原 Artifact 和 Runtime 交接。 [Files](../../packages/agent/src/tools/files/README.md) · [文档助手](../../packages/agent/src/tools/documents/README.md) · [默认宿主联验](test/isolated/planning-configuration.test.ts)

Files 写入检查点从原成功模型请求确定触发消息。带文件的输入按原绑定的导入引用重建模型实际收到的附件路径，再核对完整正文和准确来源 ID。当前文件内容无需读取，证明无法核对时仍拒绝写入。[默认配对回归](test/isolated/file-checkpoint-default.test.ts)覆盖附文件的首轮、无附件的后续轮次和三种恢复权限模式。

自动报告续轮保存普通文件写入时，实际 Tool、Model 和文件来源仍归技术续轮。检查点沿原报告接纳、同一用户工作和真实模型消费证明复用原人类触发点。当前读取归档的证明只能服务于检查点验证，不能授予执行、续轮或恢复权限。新的独立用户工作或后续恢复已改变可核验时间线时，要求由新明确用户轮建立独立检查点。[配对报告续轮测试](test/isolated/file-checkpoint-report-continuation.test.ts)覆盖正常写入、独立输入防护、冷读、原会话删除后的 Fork 和实际恢复。

2026-11-26，Windows 源码 Desktop 与配套 Service 使用本机登录的 `gpt-6-luna`／`medium` 完成一次带附件的首轮。模型读取首条输入的 `sample-alpha.txt`，写入并读回 `ps-check-attachment-note.md`。本次写入生成一条持久检查点，触发消息核实为原首条用户消息。

带附件的会话通过现有 Service Fork 接口保留所选消息和原附件引用，并重建 Files 检查点。附件绑定的内部记录在回执中标记省略。源会话删除后，分支仍可按自身权限读取保留的所选附件。继承的检查点经所选消息、封存模型调用及原附件绑定核对，并按当前分支独立审批恢复。覆盖入口见[真实配对分叉回归](test/isolated/file-checkpoint-fork.test.ts)。

Fork HTTP 接口接受消息边界的可选 `before: true`，将排除该消息的历史切点交给 Core 核验。响应及已保存回执仍报告实际包含上界 `sourceUpperSeq`。所有 Fork 都在同一事务写入自描述历史并封存完整轮次；可选 `desktop` 只提供初始模型／思考档位，不决定是否封存。分支的上下文和轨迹接口核该封存边界，原主体仍由 Service 注入。 [Store 边界](../../packages/agent/src/storage/sqlite/context/README.md)

创建 Fork 的运行状态由 Store 的同一事务判定。来源会话及其子会话有活动 Run 时，公共接口返回 `context_execution_unsettled`。后台 Job 和已结束轮次的执行结果按原身份保留。 [真实 SQLite 回归](../../packages/agent/test/isolated/context/fork.test.ts)

完整会话 View 和轻量状态可返回 `forkOrigin`，供客户端展示继承历史的分界和直接来源。[Store 投影](../../packages/agent/src/storage/sqlite/context-lineage.ts)从同一只读快照中的已应用创建请求与回执取得 `sourceSessionId` 和 `sourceUpperSeq`。软删除来源后仍保留已保存的切点，导航继续由当前会话目录准入。[公开 HTTP 冷读回归](../../tests/isolated/unified-agent/client-fork.test.ts)

公开 Run 的可选 `compressionReset` 由 Store 核对已保存的原重置命令后提供。轻量会话状态、完整 View 和单条 Run 保持同一判定，客户端据此避免为维护操作生成聊天计时行。原重置状态和回执仍可读取。 [压缩 owner](../../packages/agent/src/storage/sqlite/context/compression.README.md)

[最终 Files 目录装配](src/file-checkpoint-configuration.ts)统一英文工具与 path 说明：三种模式均支持普通外部读取、写入和编辑，请求批准先人批，有效 Full 直接授权；默认 Auto 直接执行可核实的普通工作区读取、写入和编辑。外部写入及编辑先自动审核，普通外部文本隔离读取后仅对存在正文审核释放，缺失直接反馈。获准且可安全编辑的外部读取才有完整基线。准确附件和当前计划仍保专用范围，参数语义和版本不变；Files 批准不授予其他工具权限，Shell 的独立请求仍经过自身策略和原任务限制。普通文件确定缺失以成功观察及 `exists:false` 进入下一模型，不造正文或基线；私有文件缺失、保护失败与损坏不因此降成正常观察。[三模式目录及结果回归](test/isolated/full-external-files.test.ts)核实际默认装配和下一模型交接；UI 与真实模型资格另由实际观察及原测试记录说明。

2026-11-16，macOS ARM64／Bun1.4.4：默认装配的[私有读取冷恢复](test/isolated/private-read-recovery.test.ts)4项87断言与[真实工作树冷恢复](test/isolated/worktree-read-recovery.test.ts)1项32断言同次通过。前者核审核落库后 SIGKILL 的零正文发布／零新增读取执行与审查，后者核原 epoch 1 Model／Files 调用恢复、exit 后回原根，均经真实 HTTP。未逐 syscall 计数，也不代替 Shell 执行、其他平台或真实客户端验收；准确边界见 [Files owner](../../packages/agent/src/tools/files/README.md#auto-文本读取的私有快照)。

公开 `Message.createdAt` 为可选的消息首次记录毫秒时间，经[同源 schema](src/http/schema/index.ts)传给生成 Client；缺失保持未知。普通消息沿原 Store 事实，Fork 消息在[公开投影](src/message-response.ts)沿已核实来源保留原时间，不补造 Fork 或请求时钟。[HTTP 回归](test/isolated/http.test.ts)的真实受理／执行路径核对公开历史与 Store 时间一致；[来源回归](test/message-response.test.ts)核对 Fork 时间保真。

2026-10-23，Windows x64／Bun1.4.3（`a481f3a78` 加当前工作树）：沙箱外执行 `bun test ./apps/service/test/isolated/http.test.ts`，完整文件5项／88断言通过。初始化断言逐项核对现有5条迁移；取消路径按原 `run.start` Command 核对 Run、Model 与输入来源，不再要求已移除的派生 `businessCommandId`。原拒绝、取消与 stale Store 零写入断言保留，生产迁移与命令路径未改。

来源与 Client 浏览器读取两文件18项／95断言、Client typecheck 和生成 API 检查的原通过结果继续适用，本轮未改动其源码或生成输入；Service typecheck 再次通过。

公开消息沿原输入命令与消息 ID 查询。已退役的输入处理记录和派生决定返回 `input_processing_removed`。当前消息以公开的 `originCommandId` 关联提交。见[输入 owner](../../packages/agent/src/storage/sqlite/inputs/README.md)。

## 待消费输入队列协议

[正式 HTTP owner](src/index.ts)仅在 Runtime 的三个队列方法齐备时提供 `pending_input_queue` capability。`GET /v1/sessions/{id}/input-queue` 接收 `storeId`、可选 `afterOrder`／`limit`／`expectedRevision`，返回完整原 request 联合、`orders`、`nextAfterOrder`、`revision` 与 `snapshotCursor`；后续页固定首 revision，成员或顺序变化拒绝。`POST /v1/sessions/{id}/input-queue/withdraw` 使用闭合 `input.withdraw`、Main／调用者保存的原 commandId、expected Store、targetCommandId 和 expectedRevision；`.../reorder` 使用 `input.reorder` 与完整可移动 commandIds 集合。subject 只来自已认证连接，不从正文接纳；这些公开队列入口核同一根会话、主体与 Store，子会话不取得该队列的读写资格。

响应为原公共 Command，撤回和排序的 applied 回执分别是 `input_withdrawn`／`inputs_reordered`。已消费输入拒绝窄撤回，不调用通用取消。`GET /inputs` 按原 seq 分页。它与 `/input-queue` 都在分页前排除内部问题答复。单独保存或消费这类答复可以推进事件游标，公开队列版本保持不变。队列读与 Runtime 实际消费共用 [Store](../../packages/agent/src/storage/README.md#待消费输入的撤回与排序)的持久顺序，Service 不维护第二份数组或重排权威。生成 OpenAPI、Client 类型与 validator 同源，[SDK owner](../../packages/client/README.md#待消费输入队列)维护准入和原意图克隆；[真实 HTTP 测试](test/isolated/input-queue.test.ts)覆盖分页、撤回、重排和原 Command 回执。

## 后台目录的来源投影

单条执行读取 `GET /v1/executions/:id` 可随成功的创建工具返回 `agentSpawnDisplay`，包含原派发 ID、子会话 ID 和零基头像序号。该信息只供历史消息显示，工作状态和详情访问仍需核对当前目录。

公开后台目录查询可显式带 `includeSourceTool:true`；HTTP 仅将严格的 true／false 字符串转为布尔值，其他值及重复参数仍拒绝。默认／false 保留原响应结构；true 可返回可选 `sourceTool:{id,definitionId,definitionVersion,background?,continued?,agentTarget?}`，字段来源和作用域归[Store owner](../../packages/agent/src/storage/README.md#跨会话原-job-目录)。同一[生成 schema](src/http/schema/index.ts)同步 OpenAPI、Client 类型与闭合 validator；可选 `agentTarget` 传递原创建命令的稳定协作者目标。来源不含工具正文，不增加路由、执行权限或恢复资格。Cookie Browser Gateway 接受同一 `includeSourceTool` 参数并沿用严格布尔解析、重复参数与自报 Store／主体拒绝；[实际 Gateway 回归](test/isolated/development-web.test.ts)核省略／false 的原响应、true 的真实父 Tool 投影及只读零执行。

## 会话交互设计稿

[配套服务](src/process-service.ts)只为桌面启用视觉能力。[单轮装配](src/configuration/create-run-binding.ts)给普通和交互计划根会话提供同一个 `visualize`，上下文维护和只读委托不新增此工具。[子任务装配](src/child-configuration.ts)从继承清单排除该内置工具。即使自定义角色省略工具列表，也根据委派身份限制它。恢复和运行中重绑先核原清单。历史由[进程级只读查询](src/configuration/create-configuration.ts)提供，查询注册不向新旧 Run 注入能力。

[视觉工具](src/visualize/index.ts)按 Run 唯一键创建一条扩展记录。同一次模型回复并列请求多个 `visualize` 时，只处理原始调用顺序中的第一个。后续回复按已确认的工具结果检查比较、歧义和重试限制。发布的受管 JSON 只用于还原设计稿，原工具结果保留材料身份和摘要。读取以会话可见轮次、实际工具所有者、派发与成功状态、作用域、大小和摘要为准。取消、失败、未完成和被编辑切点排除的轮次不产生可用版本。桌面查询每页最多 64 条，重新选会话不会重新调用模型。

[分支读取](src/visualize/fork.ts)从当前请求绑定的主体、Store 与分支可见消息出发，按原会话和原轮次配对工具回执与已完成的最终回复。只核对符合切点的原始派发、工具所有者与不可变材料，不遍历来源会话的版本列表，也不从工具文本构建设计。继承稿和本地稿共用分页游标。新稿仍写在当前分支，分支无需重新创建。材料校验失败时查询仍可返回其他完整稿件。模型查找前使用已验证的原调用排除无关模板和可确定不匹配的名称。目标或参考稿的材料无法核实时拒绝出稿。

[来源解析](src/visualize/resolve.ts)在一次工具调用内按模板、名称、稿号及属性筛选。基稿决定对象和未变参数，参考稿只贡献明确指定的同名字段。版本沿同一对象递增，从任意稿分支都不覆盖旧稿。修改和比较均由工具参数明确指定基稿，服务不从用户消息中解析旧版引用行。多份匹配时停下澄清，未命中时只允许保留原目标并减少筛选。比较只读。模型历史使用精简回执，版本索引、受管引用、HTML 和截图均不作为提示词或附件回放。

[集成回归](test/isolated/visualize.test.ts)经过本机模型接口、实际 Runtime、SQLite、受管材料和 HTTP 查询，验证两次压缩、指定切点、多层 Fork、跨页回执、主体隔离、计划模式、同批调用和重试。[委派回归](test/isolated/child-configuration.test.ts)检查根会话和子会话实际发送的工具清单。分支用例同时核对旧消息中的调整值不会覆盖指定基稿的参数。[桌面入口与交互验证](../desktop/docs/conversation.md#交互设计稿)负责显示和导出。

2026-12-14 移除设计稿引用功能前，在 Windows x64、Bun 1.4.4 的隔离服务会话中，使用本机登录的 `gpt-6-luna` 交替制作输入框与侧边栏。两次显式压缩后，输入框第 2 稿保留了独立的基稿和侧边栏参考稿，侧边栏第 2 稿延续原项目分组。引用输入框第 1 稿并保留手调内边距后生成第 3 稿。最终一次完整复测的 6 次调用均成功，比较返回模型位置和内边距两项差异，版本数仍为 5。受控损坏测试核对了其他完好稿件仍可读，续改损坏稿被拒绝，原件恢复后可再次读取。

## 图片生成

2026-12-13，Windows x64、Bun 1.4.4，基于 `9abbe749d` 的本次工作树运行 `bun test apps/service/test/isolated/image-generation.test.ts`，24 项通过，覆盖两种提供商等待期间的会话状态、目录超时、候选禁用和错误分类。使用本地 HTTP 和合成登录，无真实生图费用。[账户轮换](test/isolated/codex-auth.test.ts)与[连接回归](test/isolated/codex-connection.test.ts)核对原账户、传输限制和工具审核，27 项通过，3 项平台条件不适用。原本机登录通道写入审核夹具发送了公开参数中已移除的 `base`，在审批前即收到 `invalid_tool_arguments`，已改用现行 `path` 和 `content` 并精确断言审核输入。另用[轮内引导](test/isolated/run-model-selection.test.ts)核对切换至普通 compatible 后撤下生图能力。

普通宿主按[实际 Run 连接](src/configuration/create-run-binding.ts)装配 `image.generate`。仅 `openai` 和 `codex` 提供，嵌入宿主需显式选入。配置禁用、维护用的纯模型请求和只读子任务不获得该工具。切换模型时只允许对应的提供商能力随之变化，恢复按原清单核对。普通生图沿内置豁免。默认 Auto 先核对敏感描述和凭据。能力、工作区信任和禁用条件仍先核对。模型和工具使用原有权限、取消信号和当前 Run 的传输配置。

[图片请求](src/image-generation.ts)使用当前连接的 `POST /images/generations`，单张 PNG、自动尺寸与质量。图片请求不传完整历史、工具、系统指令或登录文件。成功工具的 `details.requestedModel` 保留请求标识，不能据此判断服务内部实际版本。

OpenAI 每次获准生成后，复用当前 Run 的传输、API 前缀和绑定密钥调用[目录读取](src/model-providers.ts)一次。GET 不含图片描述，不改用户设置。按主次版本号选择目录中的 `gpt-image-N[.M]`、`-sunburst`、`-flare`，从第 2 代起，同版本依次优先 Sunburst、无后缀、Flare。忽略日期快照和预览版。未取得可识别目录时使用 [GPT-Image-2.6 Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst)，对话模型列表的启用开关不限制生图选型；生图工具自身的禁用和请求权限仍然生效。目录读取限 3 秒，计入总期限。期间明确取消时不提交图片请求。[目录回归](test/isolated/provider-settings.test.ts)继续核对显式获取和保存的原有语义。

[本机登录](src/codex-auth.ts)在发送时再次核对原账户，使用固定本机登录通道地址、本轮标识与官方工具的 `gpt-image-2` 路由，不使用公共 API 目录。聊天请求仍只发往原 Responses 地址。协议依据见 [OpenAI Images](https://developers.openai.com/api/docs/guides/image-generation)。

5 分钟期限内最多派发一次生图 POST。拒绝重定向，只接收有界响应中唯一且规范的 `b64_json`，不访问响应中的 URL。对部分 4xx 响应最多读取 16 KiB、等待 1.5 秒，按[图片错误码](https://developers.openai.com/api/docs/guides/image-generation#handling-blocked-requests-and-other-errors)识别内容审核、额度、限流和模型不可用。只保存本地分类，无法识别时保留 HTTP 状态码，不转发上游错误正文。生图请求发出后断线、超时、HTTP 408 或 5xx 保留结果未知。解码与成功交付归 [Agent](../../packages/agent/src/business/output-collection.README.md#生成的图片)。[本地联验](test/isolated/image-generation.test.ts)覆盖两种 OpenAI 协议、模拟 本机登录、目录更新、审核、拒绝、禁用、损坏数据、取消、SQLite 重开、Fork 与 HTTP 原图读取。未使用真实付费账户。

## 图片输入协议

默认装配增加 `files.view_images@1`／模型名 `view_images`，位于同一个 `builtin.files` 扩展；普通目录随实际 Shell、任务和浏览器能力选择；Shell 可用时选入 `skills.search` 和 `skills.load`。图片查看工具从真实 Execution/Workspace 和当前输入登记派生读取范围，使用原只读权限与父子交集；子 Agent 的准确只读定义白名单也包含该版本。普通图片路径按当前权限判断，只有准确的附件地址和临时图片引用使用专用校验。单次`paths`最多10张，兼容互斥的单图`path`，私有原件派发revision绑定完整有序批次；失败不交付部分图片。新增工具不增加 HTTP 图片协议、调试入口或文件写入权。

[运行绑定](src/configuration/create-run-binding.ts)将当前 Run 的受管临时目录属主和技能读取器共同登记，释放时按属主注销。[图片授权](src/configuration/create-bindings.ts)核对原 Execution、Run、Store、任务、会话与[当前执行根](src/session-execution-root.ts)后查找已存在的目录。普通外部图片仍按实际路径校验，私有协调目录只经受管入口访问。见[服务回归](test/isolated/image-reading.test.ts)。

图片结果沿现有 Artifact 和后继模型链传递；本地原件／视觉结果的目录与 GC 由[Files owner](../../packages/agent/src/tools/files/README.md#本地保存与缓存目录)维护。[默认 Service 联验](test/isolated/image-reading.test.ts)覆盖真实持久化、外部／私有路径、两个图片调用、冷重开／Fork和两协议实际 SDK 编码；真实视觉识别及性能范围见同一 owner。

具备 Artifact port 的 Runtime 宣告 `input_images`；认证写入口 `POST /v1/sessions/{id}/input-images` 接收 expectedStoreId、稳定发布 ID、名称、明确图片 MIME 与 base64，主体由可信宿主提供。闭合 schema 与最多 24 MiB 的请求体先准入，Runtime 再按单张 16 MiB 和真实字节校验，返回完整不可变引用。路径、URL 和 PDF 二进制不属于此协议；普通文件另以 `files` 路径引用发送，Native 的统一入口按类型自动分流。

公共 start/steer/follow-up 以及 Message 的可选 `images` 保存图片引用，可选 `files` 保存最多 128 个名称与本地 URI，两类附件均可替代空文本。三个写入口的 `images` 数量最多 10，历史 Message 仍按原保存元数据读取；三个写入口完整转发各自元数据，不在 HTTP 层把文件名拼回正文。真实输入解释与业务派生继续保留这些元数据和原请求摘要，不从附件中的资料推导停止或批准。引用准入和完整历史组装归 [Agent](../../packages/agent/README.md#用户图片输入)。[HTTP/Client 测试](test/isolated/input-images.test.ts)通过真实认证连接上传纯图片、单独发送普通文件，核模型原图／路径与历史原文分离及非法 URL 拒绝；[生成器](../../scripts/generate-unified-api.ts)同步 OpenAPI、schema、声明和 validators。未扩 Web 写入权限或原业务命令恢复权限。

Windows daemon 在本进程首次完整准入后，把原 live artifact owner 交给 Service 装配；[同进程借用](src/windows-paired-artifact.ts)只接受 WeakMap 登记的原对象及准确 proof/entry/executable/build，关闭开始、伪造、复制或错根均拒绝，未归还借用时原 owner 不能关闭。每个新进程仍独立取得 SH、原文件 pin、完整库存与全字节 SHA，startup JSON 不传借用权。Runtime verifier 和归档可复用同一原 pin，但每次仍核全部内容与对象，关闭未知保原资源。普通 JS 依赖按[构建声明](bundled-dependencies.ts)内联；原跨进程和恢复合同保持，理由归[闭包成本决定](../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)。

`GET /v1/sessions/{id}/inputs` 的有限 response request 联合包括 steer、follow-up 和 Core 已接受的 `result.include`；只读投影保原 selection／execution／result revision／target Run，继续按原 seq 分页读取。接口不能过滤掉 result include 来迁就客户端显示；TUI 只把文本输入显示为队列并正常推进所有 cursor。Runtime checkpoint 与可变更队列使用上面的独立顺序 reader，原普通输入写路由与权限保持；[真实混合页回归](test/isolated/pending-inputs.test.ts)核分页读取的完整原申请与零重执行。

## 运行中引导的原子转换

HTTP `SteerCommandRequest` 的可选 `queuedInputCommandId` 原样进入 Core 原命令；Service 不按正文判别引导、不改写原队列申请，也不增加协议或工具版本。Store 核准确 pending follow-up、原主体／Session／前驱／selection／正文／附件并原子转换；普通模型输出可被已受理的引导中断，已有前台工具批次则先收尾。下一次请求在原 Run 中按顺序接收独立引导。普通 Desktop 请求携带的计划修订标记只在原请求开启新 Run 时使用。若原 Run 正常结束先提交，原 follow-up 仍按队列派发。真实 HTTP 的转换、终态竞态、失败回滚、旧目标拒绝及丢回执原 ID 查询由[输入回归](../../tests/isolated/unified-agent/client-inputs.test.ts)与[Store 回归](../../packages/agent/test/isolated/storage/inputs.test.ts)覆盖。自动压缩继续使用原标准摘要器，真实模型交错范围见[模型验收](../../tests/e2e/live/model/README.md#运行中引导与自动压缩)。

## 受管 Browser 默认装配

[桌面浏览器授权](src/desktop-browser-authorization.ts)在发给 Main 的私有 `prepareGrant` 中携带从原执行归属核实的 `taskRunId`。嵌套的浏览器 Job 也沿父执行链确定原 Run。该字段仅供[桌面会话卡片](../desktop/docs/browser.md#后台网页与会话卡片)关联实际绑定的标签，不改变原页面权限、执行准入、公共工具或协议版本。[授权回归](test/isolated/desktop-browser-authorization.test.ts)核对原申请。只有原工作、父会话和根会话都对应同一直接委派时，Service 才向 Main 附带 `verifiedRootSessionId`。它只用于核对创建子页面时选中的根会话。子会话保留独立的页面和控制权。

[浏览器装配](src/browser-configuration.ts)在 macOS 和 Windows x64 桌面共用内置页面驱动。macOS 由进程守护程序监督隔离执行器。Windows 的[脚本执行器](src/windows-browser-executor.ts)使用经校验的 QuickJS WASM，每个代码会话独立保存变量。脚本只能经有界 JSON 请求宿主操作已授权页面，不能获得系统进程、文件、网络或 Electron 对象。缺少配套 Main 通道或 WASM 校验失败时关闭入口。见[执行器回归](test/isolated/windows-browser-executor.test.ts)和[页面授权回归](test/isolated/desktop-browser-authorization-runtime.test.ts)。可用时新会话首轮直接声明唯一入口 `browser_execute`。缺少必要资产或宿主禁用浏览器时，不公开替代操作。

显式重选已知保留标签时，Service 经 [Main 私有通道](src/desktop-browser.ts)按原 Store、Session、pageId 和 incarnation 读取当前网址，再以同一身份与已核实网址进入原发放流程。原页缺失仍沿既有缺失回执处理。已派发结果未知的恢复候选沿原专用观察门禁。

桌面端在原浏览器调用内[等待网页文字](src/browser-script/page-driver.ts)。[私有通道](src/desktop-browser.ts)沿原事件流请求当前导航代次的变化提示。先读取一次，后续提示合并后最多每 250 毫秒检查一次，安静时每 2 秒兜底，截止时复核。每次核实文档代次和网址，取消、失去控制及真实读取失败不折算为等待到期。网页出现验证提示时交回现有判断路径，不等待用户完成验证。

结构化观察批次沿同一私有通道读取已控制任务页的当前网址和导航代次。已有观察的后续导航携带该网址和代次，Main 在实际派发位置比对。变化时返回与原请求配对的未派发回执。截图失败后仍须取得准确受控页的状态，才能将该失败归因于文档变化。 [Native transport 回归](test/isolated/desktop-browser-transport.test.ts)。脚本页 AX 快照的单次同源读回及 Main 授权核查见[桌面浏览器控制边界](../desktop/docs/browser.md#后台网页与会话卡片)。

授权期间再次跳转时，只有 Main 配对回执证明既有标签授权失败且未派发，Service 同时确认没有残留的授权预约，才允许重新读取原标签的最新地址并在地址实际改变时再试一次。原拒绝仍保留在原工具记录中。

[每 Run 装配](src/configuration.ts)把统一入口依赖的原子 Tool 留在真实执行允许集及 `actualCapabilities`，经原 Operations、权限和执行记录逐 API 派发；`modelHiddenToolIds` 只收敛模型目录，不移除内部定义或授予权限。单独选择内部操作不会向模型公开它们。恢复时复核原 Run 的配置、定义版本、宿主指纹和呈现选择。用户明确禁用统一入口的必要内部依赖时返回 `browser_dependency_disabled`，不能为凑齐能力静默解除禁用。

内置浏览器和计算机操控由主 Agent 专属。新子 Agent 不继承统一入口及隐藏依赖；历史 Run 恢复保留原冻结身份，但模型目录、动态工具搜索和实际执行授权均不开放交互操控，也不创建审批请求。[能力继承回归](test/isolated/child-skill-capability-inheritance.test.ts)核默认角色的真实启动、读取与模型可见目录。

[固定能力分类](../../packages/agent/src/permissions/capabilities.ts)保留真实Tool／Job／Action的network、process及输入effects，并仅对准确注册的builtin.browser@1提供审批豁免；配对桌面端对 browser.open 和 browser.navigate 的实际来源请求当前会话的单站许可。提交页面授权和导航时不再向 Main 传递旧全站标记。三种模式下，明确打开或导航时协议、主机或有效端口变化需重新核对。网页自身跳转可跨站，不为落地站点新增许可。原 lease 释放时的准确空白页回执仅供 Controller 判断首次导航失败后的新任务准入，不作为可恢复网页。自动审批模式以网站许可为内置浏览器审批边界。对已控制网页的后续操作，Service 核实当前目标，保留派发指纹和已识别的跨工具效果证明，不再送审批模型或生成逐项审批卡。弹窗、截图和元素引用只与当前 Controller 的观察核对。证据过期、凭据输入和要求本人操作的目标仍拒绝。其他模式的操作审批不变。实际能力、任务／页面／控制权、取消与未知不重放仍核。Service的实际Tool和Job投影透传该准确标记，不把browser.session伪装read，也不以审核结果复用做第二准入。页面prepare／commit只绑定实际已派发来源及当前准确页面；旧版页面授权和拒绝记录保留原文件，拒绝使用。

准确 `builtin.browser@1` 的 `browser.close`／`browser.request_human` Tool 只关闭或交还既有准确目标，`browser.human_wait` Job只编排原请求的有限结果收据，三者分类为没有新增外部效果，缩权不再叠加Auto审核。原已选能力、hardAllowed、Session／页面generation和原请求来源检查保持，legacy也不能借缩权操作控制其他页面。真正的人工Continue／resume恢复控制和后续网页业务操作仍独立鉴权；该分类不适用于同名外部定义、其他版本或普通process操作。

启动、配置准备和 `browser.view` Query 不启动或安装浏览器。默认只定位固定版本包内程序与系统标准位置的 Chrome／Chromium。macOS 使用固定 stdio guardian 和独立 Browser launchd coalition，当前 Desktop 宿主用随包 Electron 的 Node 模式运行 guardian。Native 共享页通过 [私有 WebSocket bridge](src/websocket-listener.ts)接入已授权的 Main 页面，原页面归属和租约由[桥接](src/desktop-browser.ts)核实。共用被动宿主检查继续拒绝会使上游关闭 Chrome sandbox 的 root／container／CI 环境及不可核实的系统信息。后端不可用时不默认选择依赖它的工具；已显式选择仍由实际 host capability 给出准确原因，不能使整个 Service 启动失败。macOS 统一解释器的 `executionAvailable` 另核同包已构建 worker 和 guardian；缺资产或平台不支持时，已选统一入口准确 `browser_executor_unavailable`，不自动改选原子工具，内置技能的依赖也不可用。源码宿主定位已构建 worker，不能把未构建 TypeScript 文件当成已具备解释器。

一个 Service 共享原 controller；普通页面与自动化 daemon 仍由 `browser.session` Job、取消和 Runtime 关闭管理，不随客户端面板卸载销毁。统一代码环境另由 `browser.code_session` Job 及原绑定 disposer 收束，退出时沿原controller关闭自己持有的自动化，不销毁用户已有普通页面；它要求所属 Runtime 的总 process 容量至少为2，活跃代码环境以 `floor(totalProcess / 2)` 张票据准入，超出时沿可取消队列等待，为同一环境的解释器与页面 Job 留出容量。票据不借用或释放 Core 的真实 process permit；实际 Job 仍独立申请原资源，代码环境只有确认关闭才归还票据，网页 Job 的原业务 unknown 不因此改写。全局 Extension Query／Action 直接使用现有入口供 Native 面板观察与控制，不新增 SQL、Core 循环或 HTTP 协议。浏览器工件和工作目录按普通路径授权；Browser 自身不读取用户日常 Profile／Cookie。底层执行、隔离、动作来源、图像及资源证明归 [Agent Browser](../../packages/agent/src/tools/browser/README.md)。

[原装配回归](test/isolated/browser-configuration.test.ts)覆盖宿主关闭、无副作用 Query、版本、不可信配置与目录内文件的实际访问。[统一入口配置测试](test/isolated/browser-execution-configuration.test.ts)以真实 resolver／Runtime／SQLite、固定模型和隔离执行边界替身核新 Run 的单入口、正式 Skill 正文／资源读取、隐藏原子定义实际派发、显式选择内部操作时的隐藏规则与原 snapshot 恢复、缺执行器和宿主关闭；不启动真实 Native、解释器或外部 Provider，不能据此宣称页面操作或发布验收通过。

统一入口的失败、拒绝、取消、陈旧或 unknown API 结果会阻断本批代码的后继调用，包括被 JavaScript `catch` 捕获后的调用。结果落定后，原 Loop 可把 Tool 失败或异常结果交回下一次模型继续原任务；这不清除原 unknown、不授权换路径重放，也不把审批拒绝变成用户取消整轮。原落定失败仍停止推进，规则与[Loop 回归](../../packages/agent/test/isolated/execution/loop-tool-results.test.ts)归 Agent；[统一入口 Runtime 测试](../../packages/agent/test/isolated/browser/execute.test.ts)核实际代码批次闩锁、资源容量、可取消准入及 Job 来源。

当前共享普通页面路径不装配异步人工协调器、request_human、human_wait、respond_human、Resume或人工完成条件。自动化完成或需用户处理时释放控制并正常final；下一条用户消息在新Run重开准确页面与快照，不等待旧人工回执。[Controller](../../packages/agent/src/tools/browser/controller.ts)接同一受信Runtime getter，校验原Run父链并自行监督结束／取消；新Run的prepareRun在VM准入前等待旧BrowserJob真实stop／dispose，旧引用和租约不能跨Run。异常代码环境停止不再取消已绑定BrowserJob，真实错误proof和精确新lease由[单页transport](src/desktop-browser.ts)保存。

[旧显式人工协调器矩阵](../../packages/agent/test/isolated/browser/human-async-runtime.test.ts)只负责兼容装配；不代表Native默认拥有人工等待入口。浏览器固定能力在各模式下均不触发checker或人工审批，错误目标、失效来源和硬能力拒绝仍须阻止页面操作。该受控矩阵不代证真实登录、验证码或实体人工输入过程。

### 单工具脚本装配

[页面驱动](src/browser-script/page-driver.ts)在 Main 原有租约下执行限定操作。[控件读取](src/browser-script/inspect.ts)只执行固定的隔离世界函数，表单值在原页比较，脚本收不到原文。[条件等待](src/browser-script/wait-condition.ts)先检查再订阅并复查，文字等待保留原监听顺序。控件等待按当前文档固定，URL 和加载条件允许沿同一页重新绑定。[子框架](src/browser-script/frame-observation.ts)最多八层，逐层检查父子来源、加载身份和读取前后的一致性，不颁发顶层输入引用。[框架操作](src/browser-script/frame-actions.ts)使用独立定位器，核对祖先链的视口、命中、文档和目标。样式及几何在子文档内取得。[打印检查](src/browser-script/page-pdf.ts)在读取前后核对挑战、导航和 PDF 内容。[条件测试](test/isolated/browser-wait-condition.test.ts)、[框架测试](test/isolated/browser-frame-observation.test.ts)及[打印测试](test/isolated/browser-page-pdf.test.ts)覆盖中断和替换。

[框架发现](src/browser-script/frame-observation.ts)仅为同源、可复查的子框架给出最多 16 个不透明引用，拒绝敏感地址。只在读取后签发控件操作用的绑定，跨加载、换父、跨来源和过期都须重新观察。主文档和子框架分别保留至多 32 个当前编辑比对目标。按节点复查对应填写和选择，未见原操作返回未核实。原生选项点击走[实际所属控件检查](src/browser-script/inputs.ts)，禁止脱离原控件的选择。

[焦点输入](src/browser-script/keyboard-input.ts)在隔离环境核实原节点、选区、焦点和输入结果。逐字输入用原元素合成按键事件和浏览器编辑命令，避免失焦时把字符送给别的字段。按键事件 `isTrusted` 为假。按键期间失焦、取消、导航或内容改变时停止，不能撤回已送达事件。按下触点后失去原目标只在原文档尝试取消，不向新页面补发。控件拖动可指定步数与时长。控件命中、第三方遮挡、滚动和高亮见[离线输入验证](../desktop/test/isolated/browser-keyboard-input.test.ts)。网络空闲依赖 Main 对当前页面的在途请求计数，不采集地址、头或内容。无障碍筛查使用[有限规则](src/browser-script/accessibility-audit.ts)，允许命名、标题、地标或文档分组，分别列出实际检查与跳过的项目。

[页面证据](src/browser-script/page-outputs.ts)复核原页面和人工验证状态。元素截图在采集前后核同一节点的可见范围与命中点，位置变化或中心被遮挡时不交付。Main 负责[图像](../desktop/electron/browser-page-image.ts)与[上传确认](../desktop/electron/browser-page-transfer.ts)。[下载等待](src/browser-script/page-downloads.ts)在单次请求前绑定页面、导航和原链接，一次只允许一个等待者。1–20000 ms 等待超时不重发网络请求，原请求上限 15 秒，未领取结果最多保留 60 秒。关闭、撤权和取消清除待取数据，领取时重新核对原页。[下载测试](test/isolated/browser-downloads.test.ts)覆盖延迟完成、过期、取消及原页替换。 同源 Blob 与普通直接链接都要通过下载类型和体积检查。关闭临时标签通过原绑定单独派发。只有 Main 证实原 WebContents 已销毁，并在释放时再次核对相同身份，才能完成。

[页面管理](../desktop/electron/browser/page-management.ts)只在原视图执行。新建标签可附加由 Main 逐次确认的窗口或网站能力。控制协议只提交已验证的结构化请求。网站工具发现返回筛选后名称和允许的字段名，调用结果仅保留原句柄、状态和可选短文本。查询和取消不能重新分派原操作。多选上传在同一目标选取并确认至多四个文件，合计 4 MiB，路径不交给脚本。

[Windows 解释器](src/windows-computer-executor.ts)只暴露 [Agent 允许的方法](../../packages/agent/src/tools/browser/executor/computer-methods.ts)，实际命令由当前应用适配器构造。Windows x64 空闲桌面运行 `bun apps/service/test/isolated/windows-computer-native-controls.fixture.ts`，在独立 WinForms 窗口用真实随包程序核对控件、重复勾选、过期引用、属性、选项、密码过滤、窗口归属与等待。前台、指针或剪贴板发生变化时停止测试。2027-01-01 在 Windows x64 以 `7b2e3b374` 加本轮工作区改动和 Bun 1.4.4 实测通过。屏幕外窗口返回空显示区域。重复勾选没有再次改变控件，过期引用被拒绝。按动作和未选中状态筛选只得到一个结果，按文字出现次数等待分别读回 1 与 0。追加 `--placement` 在独立后台窗口分别审核移动与缩放，官方程序均回报已验证，实际坐标与尺寸随之改变，前台、指针和剪贴板没有变化。原生列表选中 Beta，WinForms 的 SelectedItem 仍为 Alpha，未收到选择事件，回执保留 `applicationEffect: unverified`。加 `--paced` 核实间隔输入。原生回执缺少最终值时，读取原控件重新核对，不能重复输入。未取得跨屏混合缩放和 macOS 的实机结论。平台差异和未开放能力见[方案](../../docs/plans/2026-12-31-browser-computer-api-parity.md#五电脑操控实施细节)。

`--maximize`、`--minimize` 和 `--restore` 各使用独立、不主动激活且鼠标可穿透的测试窗口。Windows x64 实机均取得单次审核、官方程序送达验证和 WinForms 独立状态。最大化前为 (48, 48)，502 × 416，最大化后为 (−11, −11)，3862 × 2110。最小化读回 Minimized。还原从已最大化状态回到 (48, 48)，502 × 416。前台、鼠标和剪贴板未改变。最大化与最小化的准入条件是原生非激活样式，普通窗口不开放。还原核实 `IsZoomed`、`IsIconic`、`showCmd` 和正常位置。本机最大化时也返回标志位 2，按[微软窗口位置结构](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-windowplacement)仅在最小化状态解释该位。

在空闲 Windows 桌面执行 `bun apps/desktop/test/windows-computer-visual.fixture.ts`。独立接收窗口记录定向拖动、停留、双轴滚轮和中途取消。一次实测未能完成拖动，原因未复现。补充取消通道保活和剩余时间检查后连续两次通过，300 ms 拖动实收 313 和 312 ms，150 ms 释放延迟实收 156 和 157 ms。两次主动取消均只收到一次按下和释放。

Windows 可凭当前脚本最后一次完整含边界观察及 `visual:true`，对唯一普通原生按钮逐次审核后双击或右击。核对原进程、原窗口、按钮身份与位置，拒绝时不投递。双击只适用于声明双击通知的按钮。双轴滚动可带 Shift。实测独立原生接收窗口分别收到一次双击通知和一次上下文菜单消息。拒绝时未送达。Shift 滚轮收到对应标志，Ctrl 被拒绝。300 ms 拖动和 150 ms 停留本轮实收 312 和 156 ms，中断拖动只收到一对按下和释放。macOS 的定时拖动、双轴滚动、三击和窗口事件等待已覆盖参数、归属和回执测试，仍须在 macOS 检查实际效果。

同一任务的[表单比较](../../packages/agent/src/tools/windows-computer-form.ts)从第一项核实编辑前开始，最多比较原窗口完整无障碍树 512 个节点。审批时提供对照范围和安全的控件名称，不发送表单原文。单项文本可按本次动作临时校验用户直接引用的内容。[按键与控件审核](../../packages/agent/src/tools/computer-review.ts)仍检查原授权、动作和目标，审核后重验窗口，出现其他改动不沿用证明。真实模型曾因无法区分改动字段而被拒绝。增加完整范围和字段比对后，库存和展厅两套窗口分别核实备注、保留原值、单次保存及独立业务回执。详见[实窗记录](../desktop/docs/browser.md#单工具脚本实机验证)。 普通空字段的正整数输入可由当前窗口的唯一静态记录佐证差值。保存时根据仍然连续的单个文本编辑和当前记录重新计算，仅传经筛选的标签关系。语义按钮提交前按同轮、同窗与原生标识短时防重。

[Windows 脚本桥](src/windows-computer-executor.ts)和 macOS Worker 使用同一[批次入口](../../packages/agent/src/tools/browser/executor/computer-methods.ts)。原生窗口读取、控件查找、操作审核与效果核对由 [Agent](../../packages/agent/src/tools/computer-batch.ts) 调度。批次记录按会话保存在电脑工具所属扩展，与浏览器使用同一套状态转换和回执比较。原生程序、动作额度及公开工具版本保持不变。

[开发构建](../../scripts/development/desktop-reload.ts)与正式构建使用同一脚本 Worker。执行器内置脚本解析器。页面由 Main 持有，模型脚本运行在隔离进程中，脚本不能直接访问宿主页面通道。

该制品将脚本装配标识传给[页面控制器](../../packages/agent/src/tools/browser/controller.ts)。脚本切换标签或主动交还时，旧页的后台控制任务会结束。经宿主确认释放后，回执说明取消只涉及该页控制，原始任务状态仍保留。真实停止、启动失败和未确认的结果继续按原路径记录。 交给用户后，控制器给本任务实际绑定的保留页记录交还顺序。恢复时由 Agent 核对新的用户指令和原页身份，网页自行跳转不构成恢复信号。

[私有页面通道](src/desktop-browser.ts)核实原 Job 属于统一执行入口，沿确切租约读取文档和派发受限命令。此路径不建立外部浏览器进程或调试 WebSocket。[可访问性树](src/browser-script/accessibility.ts)按文档顺序生成引用和控件状态。仅在同一文档内底层节点、角色和名称仍相符时复用引用。[输入驱动](src/browser-script/inputs.ts)使用固定的隔离世界函数检查元素和焦点，脚本参数作为数据传递。普通文本框与可编辑的富文本区域均支持填写，观察时屏蔽控件内部文字。选择框允许页面存在的空值选项。已满足的勾选状态不发出输入。滚轮按可见范围和焦点确定页面或滚动容器中的坐标，目标不明确时拒绝派发。鼠标按下后的中断按可能已生效处理。原 Main 继续负责导航、对话框、截图凭证、交还和页面销毁。[页面驱动](src/browser-script/page-driver.ts)保留等待命中时的观察，遇到人工验证即停止等待。新窗口被拦截时只向脚本传递 `popupBlocked` 标记，由用户决定是否打开。见[驱动回归](test/isolated/browser-script.test.ts)与[桌面实测](../desktop/docs/browser.md#单工具脚本实机验证)。

脚本驱动只沿当前文档可见的相邻同源历史记录前进和后退。刷新和历史操作需要新导航代次、就绪文档及一致的目标，已经派发后的中断保留未知结果。名称超长或树不完整时，按名称定位不能当作唯一匹配。Chromium 可能把输入框内容再次作为子节点文字返回。保留控件的名称和引用，跳过文本框和可编辑区域的内部节点，避免将表单值当成页面正文或等待结果。输入框外由网站主动展示的内容仍可观察，正式截图不经过此处的文字过滤。输入前、聚焦后和选中文本后再次检查输入类型、敏感字段和实际焦点。同值选项存在歧义时不修改表单。

同步确认框可能阻塞网页输入。[输入与弹框](src/browser-script/input-dialog.ts)从现有页面事件读取当前租约的准确引用。脚本可以分次作答，原输入在此期间保持唯一。回答后等原输入回执或下一个对话框。默认驱动可能在 Chromium 的输入还被暂停时先返回弹框状态，所以服务保留触发本次输入的命令，不能用一次空清单推断已结束。后继框必须有独立引用和决定。见[连续确认回归](test/isolated/desktop-browser-transport.test.ts)。鼠标按下时出现弹框，语义输入和坐标操作各自由原路径完成一次松开。撤权时，只对仍未回答、引用一致且 Main 已收到原页取消事件的对话框接受取消回执。已经尝试作答但回执缺失的操作继续保留未知。迟到、异页和重复决定不能用于后继操作。参见[输入与历史](test/isolated/browser-script.test.ts)和[确认框回归](test/isolated/browser-input-dialog.test.ts)。

## 默认装配与业务规则归属

默认 FileRestore 的准确人工确认现由真实 `files.checkpoint.restore` Action owner 通过 `toolBehaviors.executionConfirmation` 在资源前发起，通用权限层不按恢复工具名称强制审批。三模式均保 owner 人答；当前 Restore Action 只有自身准确的 namespaced Job 载体，声明 steps 为空，原 once 只覆盖本调用，不额外运行默认 reviewer 或普通人卡。其他 owner 的有限封闭 Job 能力由通用确认合同约束。当前能力、信任、父子条件、原恢复摘要、quiescence、来源、取消及最终 SQL 仍核；不支持的独立权限挑战直接失败。2026-11-07 本轮 apply 复核补齐[默认消费者整文件](test/isolated/file-checkpoint-default.test.ts)三模式3项282断言：前置两Run仍Full，只在原Restore前切换模式；每例均只有一张准确once卡、一个Action载体，固定Provider始终8次，恢复与冷开无新Model或reviewer，原来源、完整字节、幂等与冷水位保持。源码外 NativeFileRecovery 配对先前3项95断言覆盖原once、三恢复范围、丢回复、漂移及冷读，后者不是Electron窗口。通用新确认／嵌套／等待／计时／模式五整文件57项405断言，完整边界归[权限 owner](../../packages/agent/src/permissions/README.md)与[Interaction owner](../../packages/agent/src/storage/sqlite/interactions/README.md)。

Planning 仅为计划模式。 默认 Planning 的原人答 deny 会保存简短 Tool 结果并直接停止当前 root work，不再续答模型；revise 仍交模型按反馈修订，普通权限拒绝不改变语义。三模式和新输入恢复由[按 Run 配置回归](test/isolated/per-run-planning-configuration.test.ts)核验。默认装配提供准确原 Run 的计划批准要求与当前计划，不给 Agent 定义 planning/building 阶段；批准仍按原 Run、版本、digest 与 accepted Interaction，工具权限独立核验。步骤进度在采用同轮压缩点后由运行时恢复，作为独立模型来源；不再注册独立执行回执检索工具。原记录由宿主保留，但存储历史不等于模型仍可查询。

桌面普通输入可携带 Planning 的 `revision` 意图。Service 核同会话的已保存计划，再装配当轮修订、审阅及实施进度工具。真正修订前沿普通权限执行，选择编写新版的同一模型决策内也受计划实施门禁约束。恢复使用原轮封存的意图与工具集合。 [输入和权限装配](src/planning-configuration.ts)

[Run 装配](src/configuration/create-run-binding.ts)为默认 Auto 按需审核 绑定本轮模型和配置摘要。新默认运行保存 dangerous_shell。标题沿用本轮模型，旧审核设置拒绝读取。[Service 回归](test/isolated/auto-configuration.test.ts)覆盖普通写入、人工批准与拒绝、撤销、取消、旧目标失效与重开。

显式选模与子任务绑定优先，冷恢复保留原配置。只有未明确选择的普通请求才按当前主体和会话读取可验证的模型偏好。旧 authorizationCheck 宿主覆盖项已退出类型契约，非类型化注入也会被拒绝。

工具包导出实际定义及[可信行为工厂](../../packages/agent/src/tool-behavior.ts)，`forRun` 按实际定义对象、kind／id／version 静态登记；普通 Extension／MCP 元数据和配置文本不能自签行为。Shell／Files／worktree owner 提供范围与领域审核，Service 只选择当前产品默认和全局上限。默认策略明确绑定 `check.behavior`，AND 只有所有检查选择同一行为才保留；混合独立检查沿通用 checker，不借 Shell 风险解释器替代。Run 保存准确行为 contractRef／configurationDigest；CLI/TUI/Native 同步使用 `options/optionId`，公开路由保持 `/v1`，不保留旧答案解析。范围与最终事务归[grant owner](../../packages/agent/src/storage/sqlite/permission-grants.README.md)。

普通 CLI／TUI／Desktop 的[默认工具选择](src/configuration-defaults.ts)包含文件、问答、网页、当前任务执行证据，以及宿主具备时的 Shell、浏览器和协作工具；实际目录按当前注册能力与用户选择生成，不把固定数量当作完整目录。`read_file` 统一读取工作区内文件和准确外部用户文件，专用外部读写工具已移除。外部读取复用统一权限和文件身份核验，可安全编辑目标保完整基线，其他可读目标不附加写基线或单链接限制，不加载外部项目说明；外部写入按 Files 当前模式执行。[真实 paired 回归](test/isolated/configuration.test.ts)核实际模型目录、外部完整正文、独立项目指令及显式禁用，[退役回归](test/isolated/tool-retirement.test.ts)核旧配置与激活在模型调用前拒绝。

默认装配注册[Agent 命名扩展](../../packages/agent/src/business/session-title/index.ts)。beforeRun 短 Action 保存 fallback 并登记唯一 detached Job；原 Run 激活后独立生成，原 Run 正式成功后发布。不创建 child Agent，不等待完成前远端钩子。Service model-only resolver 接收原 Run 和 AbortSignal，核原配置封存摘要、所选模型绑定（含 Provider 身份）及实际路由摘要，重新读取当前凭据和宿主 ceiling；同 ID 新配置不能静默替换。只构造无工具独立绑定，不复用主 Run lease 或重新扫描知识。资源域、32KiB／10码点与真实 drain 归 Agent；自动元数据不推进 controlRevision。

模型绑定摘要以实际声明的窗口为准。256K 估算用于压缩维护，标题资格仍依赖原模型身份、配置和路由。

2026-11-09，Windows x64／Bun1.4.4，4a527742c 加当前工作树，[完整 Service 命名 HTTP](test/isolated/session-title.test.ts)宿主7项／125断言通过：实际 compatible SDK 所选模型、默认／注入 ceiling、派发前拒绝零标题请求、超过4KiB完整结果、封存后同 ID 模型替换拒绝、fallback、目录／正文隔离、配置池单次关闭和冷读零调用。并行请求按实际标题指令识别用途，不依赖到达下标。独立预算、未知发布及本机Native过程的实际证据分别归下述测量、Agent和Desktop owner。

### 模型请求并发

默认装配不使用本地模型并发池。主、子 Agent、自动审核、压缩、图像观察或生成以及标题的模型请求满足各自授权和派发条件后即可调用提供商。只有显式设置 modelConcurrency 的嵌入宿主保留原共享模型许可池和独立标题许可。Shell、浏览器、同一会话的顺序和模型调用期限均不变；实际并发仍可能受提供商限流、连接和机器资源制约。

[派发回归](test/isolated/model-concurrency.test.ts)经 Service HTTP、SQLite 和真实 SDK 到本机回环 Provider，在同一个进程同时保留11个普通请求和11个标题请求未完成；两路各显式限为4的对照则各有4个到达。解锁后每个请求只到达一次，所有业务和命名均完成。[审核回归](../../packages/agent/test/isolated/execution/authorization-check-concurrency.test.ts)另外验证11个审核同时进入测试模型，每个工具仍按自己的审批结论执行。它们不代表生产远端 Provider 的吞吐或客户端渲染帧率。

### 生命周期性能测量

Windows 桌面配套 Service 使用 Electron Node 时，在发出可用 Store 的启动回执后启动独立估算线程。线程以固定文本预热，随后用真实输入计算模型准备阶段的上下文投影。HTTP 接纳无需等待线程就绪。[估算调度](src/context-projection-worker.ts)在当前任务与等待队列都清空后计时，连续空闲 60 秒释放线程及计数缓存，保留计算入口。新 Run 和需要重新计算的估算提前触发预热，复用已保存结果无需唤醒。空闲退出期间到达的请求等旧线程实际退出后再派发，沿用压缩优先级、队列上限及取消处理。服务关闭时停止预热和计时，等待在途回收结束。估算算法和上下文容量规则见[上下文估算](../../packages/agent/src/context-estimate.README.md)。

2026-12-05，Windows x64／Electron 44.3.0 开发构建使用默认 Node 24.20.0 配套 Service。沿用同一隔离 Profile、系统文件缓存、已优化的 Shell 链路和固定等待 200 ms 的本地模型，在两项优化实施前与审查修复后交错重启。冷启动每版 3 次，点击发送到首段回复可见中位数均为 3,550 ms，Run 到模型收到请求由 620 ms 降至 472 ms。三次词表初始化均在独立线程中完成且早于发送。同进程的新会话首条消息每版 9 次，回复可见中位数为 3,179 ms 和 3,092 ms，差值处于样本波动内。应用输入与摄取结果的阶段冷态中位数为 82 ms 和 34 ms，热态为 32 ms 和 16 ms。该阶段包含[原位置的 Job 水位复核](../../packages/agent/src/storage/sqlite/context/README.md)。

同机另在读取配套 Service 的启动回执后立即向预建空会话发送首条输入，每版 3 次。发送到 HTTP 接纳中位数为 74 ms 和 79 ms，发送到模型收到请求中位数为 1,872 ms 和 1,853 ms。优化后三次 HTTP 接纳均在词表加载完成前返回。此项直接测量原配套进程的 HTTP 和模型链路，客户端绘制由上面的桌面样本覆盖。

SSE 通知可以独立限制回补范围：[事件响应](src/event-feed.ts)接受可选游标容量，仅投影通知下界。超过窗口返回原 `cursor_expired` 并要求客户端建立新快照；已连接订阅不会发送越过缺口的检查点。持久 Store 下界、任务控制、历史消息与评测证据没有改变。此能力默认关闭，未启用时间或数据库删除策略。 [边界回归](test/isolated/multi-service.test.ts)

同一 Service 的 SSE 订阅共享一次 Store 水位读取。本机接入和成功处理变更请求时均唤醒等待的订阅。请求处理中、有本机执行或读到新水位时使用 25 ms 间隔，空闲时逐步延长至 250 ms，其他进程写入也会在下一次探测时被发现。各订阅按自己的游标和范围读取原变更页，输出变更、检查点、重置和心跳。最后一条流关闭后停止探测。2026-12-01 Windows x64、Bun 1.4.4、本地 HTTP 与 SQLite 的两秒空闲观察中，1 条和 4 条流均未重复读取变更页，分别共享 11 次和 8 次水位读取。另一 Service 写入后，全量流收到原变更，范围外流收到相同游标的检查点。[跨 Service 回归](test/isolated/multi-service.test.ts)

Windows 桌面创建和 Fork 先在原事务中尝试绑定已设置的 Shell 类型；命中原创建收据直接返回。自动选择使用 PowerShell，原创建事务仍复核当时的偏好。Service 后台预热另一种可用解释器，主会话、子会话及后续 Run 共享探测结果。设置页显式读取或保存时重新检查安装变化。Windows x64 同机连续 7 次命中 Git Bash，实际类型探测中位耗时从 447 ms 降至 45 ms。[Shell 设置和重试回归](test/isolated/desktop-shell-settings.test.ts)

同机分别用修改前后的 SDK、Service 和 SQLite 连续创建 24 个会话，每个会话提交一轮到 10 ms 本地模型。显式标题关闭自动命名，自动 Shell 使用本机安装发现，计时截止 SDK 读到完成状态。按最近观测分位取 P50／P95（毫秒），创建请求从 853／993 降至 138／202，创建到读到完成从 1377／1800 降至 445／831。首份输出持久化到 Run 完成从 29／48 降至 21／30，随后 SDK 读到完成从 14／23 升至 15／26，包含 20 ms 的命令状态轮询。此测量覆盖本机服务链路，未计入客户端绘制和打包资产验签。

2026-12-05，Windows x64／Electron 44.3.0 开发构建、Bun 1.4.4 配套 Service、原装 Git Bash 和固定等待 200 ms 的本地模型。复用同一个隔离 Profile，按优化前、优化后、优化后、优化前交替重启客户端和 Service，四组各发送四次新会话首条消息。每版八次的中位数显示，点击发送到首段回复可见由 3,674 ms 降至 2,622 ms，Shell 装配由 2,052 ms 降至 1,000 ms。每轮的完整 Git Bash 捕获从两次降至一次，PowerShell 探测与文件摘要核验重叠的中位数为 566 ms。原装 Job 启动前仍逐项复核。在本机开发制品上计时到界面显示，样本使用本地模型和原装 Git Bash。 [Shell 装配](../../packages/agent/src/permissions/README.md) · [原装 Job 复核](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)

本机非TUI开发范围已完成命名、启动优化与客户端过程核对；原全量Service162任务／163文件为118任务通过／44失败，859pass／114fail／68skip，整体返回1，44个失败文件的114个当前失败均有HEAD同名失败；再以同目录、独立依赖与原生资产顺序切换HEAD／当前26份源码，7个原因有差异的完整文件均得到同一15个失败，源码已恢复。旧参数断言、私有目录／平台检查和清理错误保留，不宣称全量通过。本机原始证据已缺失。

准备／Web清理的缓存诊断确认，HEAD同样先在`opening_store`得到`data_unavailable`，随后EPIPE覆盖原错误；恢复准备也在原私有路径检查失败，未取得该文件恢复资格。进程清理的EBUSY及补齐资产后Files边界旧参数断言均在HEAD重现。Client全量24任务／46文件为250pass／1fail，唯一恢复用例的60秒超时在补齐原生运行器的HEAD上同样重现。它们不替代本节测量或定向命名证据，也未因本次交付放宽保护。

当前同机固定预算已通过，范围限本节的默认 Service／本地 compatible Provider／同进程热态场景。配置同步读的重复叶子 preflight 已按[配置 owner](../../packages/agent/src/config/README.md)去除，原安全读取边界不变；按首次窄查询后同一场景、最近观测分位法复测，结果如下。每组仍为20次，长组前仍有100轮实际 seed，不将冷 profile 的单次值报告成分布。

| 无并发检查的配置读去重后 | 提交到 Provider P50／P95 | 配置准备 P50／P95 | 协议窄读 P95 | prepare getView |
| --- | --- | --- | --- | --- |
| 短历史 | 253.07／295.97ms | 112.09／130.58ms | 1.07ms | 0 |
| 长历史 | 458.14／503.17ms | 107.80／121.79ms | 1.79ms | 0 |

原300ms／600ms／20ms预算未改；旧短历史311.26ms的未通过事实保留在后文和原数据。129个非 seed 样本，最终 drain 11.60ms。普通8次、8路／32路突发共48次标题全发布；40路过载32发布、8次 `session_title_capacity_exceeded` 保 fallback，全部40个主 Run completed。标题许可峰值仍4，等待申请 hook 峰值29含立即拒绝者，实际等待许可上限仍28；32路标题等待P95为7915.67ms。没有用该结果放宽并发、排队或调用预算，也不推导其他主机、远端或更高突发的成功率。此前与类型检查重叠的整组只作为 `.after-config-read.with-typecheck.json` 诊断保留，不作性能验收。本机原始证据已缺失。

本次受影响配置／平台／MCP选择原生三文件25项通过、1项POSIX用例在Windows跳过，共250断言；Service 的四份完整文件首次为23通过／4失败／2个测试间错误，失败涉及旧模型 Files 参数、正文基线呈现和重试终态等待。仅还原 `config/files.ts` 至 HEAD、其余候选不变，同四例仍全部失败，确认并非本次读去重新增。夹具现已按既有 Files 合同省略 create 的空基线、传回准确 `base_ref`，保留完整基线及最终字节断言；终态等待沿原5秒总期限查询准确原 Run，避免等待者反复全读历史。沿原 Windows runner 的30秒默认测试时限复验，assembly-http 整文件5项通过，configuration 整文件11项／160断言通过；此前同一生产候选的 session-model-protocol 4项／38断言和 session-title 7项／125断言仍适用。原失败记录保留，不把首次结果改写为通过。独立进程分布见下文，Native 的验证边界归[Desktop owner](../desktop/docs/trajectory.md#执行观察与操作准入)；本次命名故障组合与Native可见过程已补验，范围和限制以各owner当前证据为准。

2026-11-09，后续范围已按用户要求排除 TUI，其候选不作为本节余项的前置。短历史定位可用原夹具的 `--profile-short`（首次加20次 warm-short，跳过长历史 seed 和标题突发）；它写入独立 `session-lifecycle-performance.short-profile.json`，不覆盖既有对照。`bun --cpu-prof-md --cpu-prof-dir=.cache --cpu-prof-name=lifecycle-short-profile.md apps/service/test/fixtures/session-lifecycle-performance.ts --profile-short` 的本机采样为9.27秒／587采样点；`lstatSync`、Windows 路径 `open` 和 `existsSync` 的 self 占比分别为11.9%、8.8%、8.8%。这是含初始模块装配的诊断采样，不能据此删去 ACL／路径／句柄核验，或把另一次短跑低于预算写成原固定对照已通过；原短历史未通过事实保留，当前无并发检查的验收结果见本节前表。

2026-11-10，Windows x64／Bun1.4.4，同一工作树另运行[独立进程夹具](test/fixtures/session-lifecycle-process-performance.ts)：`bun apps/service/test/fixtures/session-lifecycle-process-performance.ts --samples=20`。每次新启实际 CLI Host argv 进程与其独立配套 Service，接默认配置／SDK／SQLite／本地合成 Provider；20个新 Store Profile、同一 Profile 的20次进程重开、标题延迟3秒／10秒共42次均成功退出，之后独立打开 Store 核原 Run completed。Profile 私有目录预先建立；没有清操作系统文件缓存或测安装制品，因此这里是源码进程冷启动基线，不是磁盘冷启动或发行性能资格。

| 场景（各20次） | 进程开始→主 Provider P50／P95 | 进程开始→业务 terminal P50／P95 | terminal→实际退出 P50／P95 |
| --- | --- | --- | --- |
| 新 Store Profile | 2211.78／2238.65ms | 2648.97／2681.01ms | 76.42／79.01ms |
| 已有 Profile 进程重开 | 2324.66／2364.04ms | 2821.04／2880.39ms | 80.70／85.94ms |

两个独立进程的总退出P95为2758.04／2964.50ms，和上表一样沿父进程单调时钟观察。首份trace的CLI／Service导入、SDK准入和Run.finishedAt对齐使用墙钟，跨进程阶段差值只保留为诊断，不能当作已同步的单调分段或单次配置解析耗时。夹具现为每个子进程另记`monotonicAt`，后续只在同一进程内相减；墙钟只关联准确身份，启动／Provider／terminal／退出仍由父进程单调时钟测量。这里没有改等待间隔、跳过真实准备或把冷过程混入原300／600ms warm主请求预算。下方另补同路径源码对照。

正常20次命名均发布；20次已有历史重开零额外命名。3秒／10秒延迟场景只各1例，不报告分位数：业务terminal为2654.78／2685.48ms，实际退出为2739.75／2789.13ms，均早于标题Provider的原延迟；关闭沿现有取消和真实drain，原尝试以`title_cancelled`关闭并保fallback，Job保留真实`service_shutdown`失败及`internal_metadata`抑制事实，未伪造成成功。完整22个Profile后查20份published、2份closed、零pending，40次正常主调用加2次延迟主调用均只一次。首次夹具误调用Store方法的失败记录保留，不作性能验收。本机原始证据已缺失。

后续在同一缓存源码路径和独立按原锁文件复制安装的依赖上，先运行HEAD `4a527742c`，再仅覆盖当前26份非TUI Agent／Service源码；原生资产未改，源码摘要随样本保存，主工作树未切换。两版各20个新Profile、20次重开及两个标题延迟场景，均42／42通过。HEAD只调整夹具的旧marker读取断言，不改旧生产代码；当前夹具核新发布状态。以下均为父进程单调时钟、nearest-rank P50／P95：

| 场景／源码 | 启动→主Provider | 启动→terminal | 启动→退出 |
| --- | --- | --- | --- |
| 新Profile／HEAD | 2550.61／3073.99ms | 3063.85／3717.55ms | 3146.22／3805.73ms |
| 新Profile／当前 | 2690.41／3828.72ms | 3224.82／4292.72ms | 3311.74／4419.63ms |
| 重开／HEAD | 3271.73／3835.08ms | 3775.66／4349.61ms | 3881.24／4460.63ms |
| 重开／当前 | 2754.53／2828.98ms | 3313.65／3438.58ms | 3403.68／3528.50ms |

新Profile的当前P95更高，且样本随次序明显漂移：当前前4次Provider为3601–3889ms，后10次为2525–2835ms；HEAD重开后段也较前段慢。这里保留全部样本，不删慢值、不改原warm预算，也不把重开较快解释为已隔离的算法收益或整体冷启动加速。单进程分段另核CLI导入、SDK准入、Service导入和资源关闭；未用跨PID墙钟相减归因。

3秒／10秒标题延迟各1例中，HEAD的主Provider→terminal为3277.57／10189.34ms，当前为492.65／492.13ms；当前总退出3198.12／3095.17ms。两个当前标题调用均未完成即被关闭取消，原记录为closed／`title_cancelled`，原Job保真实failed／`internal_metadata`，主Run仍completed。当前20次正常标题全published，20次重开零新增标题，42次主调用各一次、退出码全0。不外推安装版、真实远端Provider或其他平台资格。本机原始证据已缺失。

隔离[测量夹具](test/fixtures/session-lifecycle-performance.ts)在默认 Service／实际 compatible SDK／SQLite／HTTP 上采集启动、配置准备、Provider 入口、正式完成、最终 View 读取和独立标题许可。hooks 只在测试制品内安装，不存在 dev／prod 开启入口。2026-11-09，Windows x64／Bun1.4.4，4a527742c 加当前工作树，固定配置 tools:[] 并保宿主必选目录，主 Provider 延迟10ms、标题100ms／1000ms；一份冷 profile、同进程热态，不是进程冷启、付费远端或客户端绘制资格。本机原始证据已缺失。

| 固定场景 | 样本 | 提交到 Provider P50／P95 | 配置准备 P50 | 其中协议检查 View P50／P95 |
| --- | --- | --- | --- | --- |
| 短历史后续轮 | 20 | 267.41／289.18ms | 133.95ms | 12.17／19.94ms |
| 先真实执行100轮后的长历史 | 20 | 586.96／645.52ms | 249.91ms | 122.63／135.50ms |

首轮单样本提交到 Provider 612.23ms，其中准备404.90ms，只作观察值，不报告分位数。冷 profile Store open 294.03ms、Store ready 到 HTTP 准入完成739.51ms；最终 drain 11.76ms。最终 View 观察含 waitForCommand 的20ms轮询，不能当作 SSE 或窗口绘制延迟。长历史的协议 View 是已测关键路径，选择实施原首 Run 窄查询；在改动前固定同夹具对照预算：短历史提交到 Provider P95≤300ms、长历史P95≤600ms、协议窄读P95≤20ms，且不读取消息／执行全集。后续不得据结果放宽这些预算。该轮未覆盖进程冷启动或客户端绘制；后续进程证据见上文，Native验收范围归[Desktop owner](../desktop/docs/trajectory.md#执行观察与操作准入)，TUI已退出本次范围。

标题正常8次和8路／32路突发共48次均发布，实际标题许可峰值4；32路、1秒标题 Provider 组的许可等待P95 7498.28ms、最大7508.62ms，同时等待申请峰值28。当时据此选择独立并发4、等待上限28、排队预算8秒；当前这些规则只在宿主显式设置 modelConcurrency 时保留，较低配置仍同比缩小等待上限（每许可7个等待），高于4不增加标题并发。实际调用另保原10秒取消，不把排队计入调用预算。后测结果如下；隔离许可不推导共享 Store／CPU 或远端零竞争。

129个非 seed 样本。短历史提交到 Provider P50／P95为245.39／311.26ms，协议窄读0.68／1.09ms；长历史为476.87／511.38ms，窄读0.83／1.01ms。两组准备阶段各20次均为零 getView；长历史与窄读预算通过，短历史P95超过固定300ms，该轮明确未通过，预算不变，后续配置读去重的独立验收见本节前表。首轮只有1个样本，两次冷 profile 的缓存／JIT条件不足以把单次变化解释成优化收益；未报告P99。最终 View 的长历史观察仍约188ms，不能从窄查询推导客户端终态绘制已优化。本机原始证据已缺失。

后测正常8次、8路突发和32路／1秒标题 Provider 共48次仍全部发布；40路过载32次发布、8次因容量界保 fallback，所有40个主 Run 正式 completed，标题并发峰值4。计时 hook 中尚未返回的 acquire 峰值29包含立即被拒的申请，真实等待上限仍由资源实现与定向测试核为28；不是29个队列许可。完整资源7项／41断言和 Runtime 的溢出反例归 Agent。该历史样本不代表当前的默认装配，也不外推真实远端成功率或所有共享资源零竞争。

[协议完整回归](test/isolated/session-model-protocol.test.ts)宿主4项／38断言通过，保首实际 Run 的协议锁、同族模型更换、准备失败、processing wrapper、本机连接默认值、坏历史与冷重开。原 HTTP400夹具在现有 SDK 会真实重试并随后完成；改用明确非重试401来验证原有首 Run failed 断言，生产重试规则未改。

委派 MCP 工具时，[宿主目录](src/mcp-configuration.ts)按执行 Run 保留当前登记，随绑定释放。父任务尚未连接时，默认 general 角色也可在已选来源内独立发现。派发前，[权限装配](src/permission-configuration.ts)按直接父子身份、根工作、工作区、声明摘要和配置摘要取出实际执行者的准确登记。父子分别应用自己的策略。已有读操作绑定还须保留原修订，变更后不能复用。详见[冷启动及跨轮验证](test/isolated/mcp-source-default-child.test.ts)和[授权版本对照](test/isolated/subagent-mcp-review.test.ts)。

默认协作使用通用 child，可信宿主可登记可选 prompt 预设。普通 CLI/TUI/Native 宿主在 Task 扩展可用时默认登记协作工具，新 Run 的模型目录隐藏 `wait_agent`。最小嵌入宿主保持显式选择，可信宿主将 `child` 设为空数组时不加入 Task 默认项；用户明确禁用或移除仍在后续 Run 生效。[普通 paired 宿主回归](test/isolated/configuration.test.ts)核实际 SDK 工具目录与显式禁用，[源码外制品回归](test/isolated/task-packaged-default.test.ts)以仅模型配置验证默认目录、子任务完整结果排队和父轮接收。原内部 typed child、计划完成指导、MCP 发现／资源工具和 Provider 配置向导保持各自准确装配。业务行为由 Agent 对应模块实现；Service 仅选择身份、配置、公共响应和装配。Model 失败／重试响应只公开实际失败前驱的有限字段，不公开完整 decisionSource 或凭据。

已取得准入的 MCP 连接可把准确 Store／Session／Run／connection generation 作为只读 Model 来源；资源列表／读取仍使用原 Tool 和目录收据的严格绑定。Run 内认证通过普通 nested Action 与真实父 Tool 绑定，沿原 Actor、root work、权限及取消收束；没有直接绕过 Core 的 OAuth 执行入口。默认压缩可在同一用户任务的已结算 Tool 边界发生，不要求额外用户轮次；user-role 来源附件仍不冒充用户输入。

[默认配置](src/configuration.ts)读取实际 Profile、Workspace、当前身份和注册定义，负责配置解析、模型与资源创建、快照和唯一 Agent Runtime 的装配。[权限装配](src/permission-configuration.ts)组合原 Agent 策略，集中创建 global、model-only、每 Run 的权限及对应 Planning 初始化；当前模式／信任读取、注入上限、能力描述和只读门禁均在该职责内。根文件保留唯一 Runtime 绑定及按需 MCP 配置观察，传入实际 owner 对象；自定义 after-turn 回调仍在原位置绑定／冻结，注入 authority 保留原引用，Planning 初始化和权限读取共用每轮局部状态。固定内建能力效果由[Agent 权限模块](../../packages/agent/src/permissions/README.md)统一提供，Service 不维护第二份 Task、Shell、Files、Skills 或 Web 效果规则。正式 Run、恢复绑定与只读 Skill 目录共用工具版本校验和内建注册集合，各自的来源捕获、选中范围与资源释放时刻仍独立。默认 Run binding 持有 Workspace assembly 与 Web 资源，dispose 等待各 owner 结算；普通知识来源由 assembly 关闭。Workflow compiler、verifier 和 compensation 的资源装配已删除，不再是准备或退出路径。

Shell 只读分类由 [Agent 查询装配](../../packages/agent/src/permissions/workspace-shell-read.ts)负责。Service 传入当前有效目录和项目关联的 Git 范围，切根后按新目录装配。主会话和子任务共用相同的调用分类，分别遵守各自权限。

权限装配的 `forRun` 在每轮 `actual` 注册项同时保存基础能力描述与可选的所属描述器，按实际 Shell／Files／Task 扩展对象绑定；请求按完整 kind／定义／版本命中后，只调用该项的描述器，不再广播给其他模块。动态事实不能改写能力身份，冲突以 `capability_metadata_invalid` 拒绝。普通权限与 Planning 共用这一入口，同时保留默认 Task 只在普通权限中细化的差异；Model 直接使用静态描述，Browser／Web 保留真实 host facts，Files 复用原 outputs→plan→inputs→external 链，未命中的非 Model 请求沿原 MCP sources→selected 回退。只读 Shell 包装也使用同一注册绑定，角色限制不因模式改变而解除。[路由回归](test/isolated/capability-description-routing.test.ts)以非所属描述器调用即失败、身份冲突和原分支元数据验证这些交接；持久取舍见[注册归属决定](../../.agents/notes/implemented/architecture/2026-11-03-capability-descriptions-owned-registration.md)。

2026-11-03，macOS arm64／Bun1.4.2，`cf5b5c587` 加当前任务差量：权限职责拆分后，以独立 Bun 进程整文件执行上述路由回归及[同名模型](test/isolated/shell-model-identity.test.ts)、[Shell](test/isolated/shell-configuration.test.ts)、[Auto](test/isolated/auto-configuration.test.ts)、[Web](test/isolated/web-permissions.test.ts)、[Browser](test/isolated/browser-configuration.test.ts)、[MCP source](test/isolated/mcp-source-configuration.test.ts)、[权限装配](test/isolated/permission-configuration.test.ts)、[会话标题](test/isolated/session-title.test.ts)、[父子绑定](test/isolated/child-configuration.test.ts)、[可信 after-turn](test/isolated/after-turn-configuration.test.ts)、[默认报告](test/isolated/default-after-turn.test.ts)、[Planning 后继证明](test/isolated/planning-successor-proof.test.ts)，13份117项通过。新增路由的三项分别在隔离子进程核内部合同，外层断言数不代表内部断言数。[单 Run Planning](test/isolated/per-run-planning-configuration.test.ts)、[Planning child](test/isolated/per-run-planning-child.test.ts)与[原 Planning](test/isolated/planning-configuration.test.ts)另有6项失败，权限职责拆分前后名称、位置和原因保持：审核首消息旧 JSON 假设、原 Shell 执行查找、目录快照及两处等待超时。此前仅回退描述路由、保留身份修复和其他当前源码：前两份完整文件失败逐项一致；第三份以 `--test-name-pattern '(external Plan drift during review|default business catalogue|Plan publication after physical write)'` 在当前树与临时快照分别串行独立执行，均为0通过／3失败，名称、位置和原因逐项一致。临时快照的整文件运行另因缺 PDF worker 资产产生额外失败，不作为完整文件等价证据。此记录不声明 UI 过程、真实付费模型或新增平台原生资格。

[Web 装配](src/web-fetch-configuration.ts)从准确注册版本取得 Agent 的固定分类，仅组合原可信网络 policy、`off` 硬拒绝、`builtin.web:1` revision 和 snapshot；默认 Tool 登记一次采用该元数据，原后置覆盖 loop 与 Workflow 的 Web 效果特例已删除。同名外部扩展不因此取得内建分类。[Task 装配](src/task-configuration.ts)只提供原 extension、角色／工具 snapshot 和选择校验，无正式消费者的权限 `describe` 副出口已退役；实际权限仍沿 Agent 公共分类，原默认 Task 和独立 carrier 授权保持。

HTTP 身份和 schema 准入、当前持久权限与来源读取、真实 transport 可用性属于宿主。业务执行、权限决定和 Runtime 准入属于 Agent。Source 编译前后复核、完整文件消费证明和不同持久摘要格式有独立合同，保留原检查；本轮精简理由见[实施决定](../../.agents/notes/implemented/simplification/2026-10-11-service-agent-default-composition.md)。

[默认装配](src/configuration.ts)从用户 JSONC 顶层读取 `maxSubagents`，由 Runtime 在启动新轮次时封存。字段缺省时用 Runtime 默认值 3。各主会话独立计算名额占用，派发使用原父轮的上限。普通 CLI／TUI／Native 使用同一装配。[实际 SDK 请求回归](test/isolated/task-configuration.test.ts)

Run 绑定与配置管理共用纯[模型参数校验](src/model-options.ts)，后者不再反向依赖默认装配；公开 `/configuration` 仍导出原 `parseModelPreset`。Files 默认捕获、Fork、Browser、Native 和离线恢复测试共用同一[本地 Provider](test/fixtures/file-checkpoint-provider.ts)，保持实际 SDK／HTTP、四步工具执行和各场景独立断言；该有限夹具声明自己的模型窗口，自动压缩仍由压缩测试单独验证。同 owner 算法复用与独立证明的取舍见[新架构精简决定](../../.agents/notes/implemented/simplification/2026-10-16-owner-local-algorithm-reuse.md)。

项目来源的专用答案 schema、可信 observer 和有限原决定 Query 已实施；当前证明与历史读取边界见[Source owner](#项目来源决定的有限历史事实)，本片取舍与已完成的有限验收见[Source 决定](../../.agents/notes/implemented/architecture/2026-10-05-original-mcp-source-approval-intent-assets.md)。

Session 管理提供 `POST /v1/sessions/{id}/fork`、`/rename`、`/delete`，输入为有限 closed schema，主体由可信宿主填入。Fork 核原 Store/selection/稳定配对边界，只复制历史与出处；未登记 namespace 规则默认 omit，可信注册可选择 copy/rebuild。有限 `namespaceReport` 与原命令 receipt 一致，`omittedExtensionState` 如实表示省略，HTTP 不接受内部准备计划。重命名和删除按 `ifRevision` 控制 CAS，原 command ID 查回原 Session 快照。删除原子保存整组 tombstone 和停止边界，关闭迟到创建/派发，异步通知真实 owner 收尾；回执不声称资源已停止，准确旧 ID 历史继续可读。历史物理清理和完整恢复资格尚未闭合。

空间批量入口为 `POST /v1/workspaces/{id}/remove`，闭合 body 只含 `expectedStoreId/commandId`，主体由宿主填入；`GET /v1/workspaces/{id}/removals/{commandId}?storeId=...` 只查原受理回执。一次事务核全部根的原创建主体并保存整组 tombstone、停止边界和不可变 receipt，拒绝部分先删后失败。原 receipt 的 Store／subject／Workspace／Command／规范请求 SHA 和计数保持；`stopConfirmed:false` 不代表资源终止。当前目录隐藏与新工作封锁不物理删除历史，Browser 不获得写入入口。实现与真实证据见 [Store owner](../../packages/agent/src/storage/sqlite/session-management/README.md)。

Fork 的 view、history 和 Context 通过 readonly `getMessageOrigin` 核 sealed SQL 出处，公开有限 `originMessage` 原 Store/Session/Message/Run。原 Model output BodyRef/Execution scope 不变，正文从原 Session 的具名 GET 完整读取；未来 Part 保预览并标 `unsupported`，不能猜测解释或自动调用模型。每次 GET 的 `snapshotCursor` 是该次一致读水位，正文/hash/原请求身份保持不可变。[真实 HTTP/SDK 管理](../../tests/isolated/unified-agent/client-session-management.test.ts)和[17MiB Fork](../../tests/isolated/unified-agent/client-fork.test.ts)记录相应资格。

分支消息确实复制了源轮次的最终回复时，服务发布可选 `originMessage.completedReply`。Core 从已验证的原消息、完成 Run 和最后一次成功的普通 Model 调用证明该标记。客户端可用它核对再次 Fork 的切点。 [Core 分支回归](../../packages/agent/test/isolated/context/fork.test.ts)

恢复后，[Core sealed SQL](../../packages/agent/src/storage/sqlite/fork-operations.ts)的 `getMessageOrigin` 另返回原 Message 所绑定 Command 或 Run 的固定 `originStoreId`；Service 用它投影普通用户／Model／Tool 的原 `originMessage.storeId`，不以当前准入 Store 替换。原大 Model 的私有 output head 仍可提供原 Store，head 不进入公共 DTO；缺少原 Store 证明的普通记录保预览且不补出处。该只读 SQL 不取来源 Run 后来的状态，不取得控制或重放资格。公开完整 snapshot 仍使用当前 Store，Core 独立核原 Model／Run／Command 及每段 Artifact 出处。[投影回归](test/message-response.test.ts)核当前读取身份与原出处各自保持；[安装版问答恢复](../desktop/test/isolated/native-restored-questionnaire-bundle.test.ts)核源会话和 Fork 的完整已回答记录，准确范围归[Native owner](../desktop/docs/conversation.md#原轮次阅读聚合与问答回执)。此前[完整正文窗口](../desktop/test/isolated/native-restored-output-bundle.test.ts)及其输入范围归[正文 owner](../desktop/docs/planning-and-settings.md#恢复后封存-model-正文)，本轮原 17MiB HTTP／SDK Fork 复验通过。仅 Core 私有 Store 返回值增加可选出处；HTTP schema 和持久格式保持，其他恢复组合仍按原计划核对。

Session 原始记录导出使用可选 `session_exports` 与四个有限 GET：`/v1/sessions/{id}/export/manifest`、`/records`、`/text`、`/verify`。每次请求核原 Store、宿主主体、root/真实 child 关系和冻结 manifest，Cookie gateway 仅提供这四个明确映射。11 个 section 是目的明确的原始导出投影，排除 owner/锁/宿主配置/凭据；未知 Part、extension JSON 与 Fork provenance 保留原文本，超过 64KiB 的实际文本列通过原行/字段分块，不从 payload hash 生成授权。每页最多 200 行并有局部字节预算，无累计截断；最终短只读事务重新核完整读集。回复保持 no-store/nosniff，读取不发模型、恢复或业务写入。[实际 HTTP/Cookie 导出](../../tests/isolated/unified-agent/session-export.test.ts)2/50 验证 210 条、9MiB 未来原文、17MiB 原 scope 媒体、物理截断、外部提交和冷只读。完成标记仅证明原始记录/文本，媒体仍须具名原 scope reader；它不构成数据库或跨介质备份。

Context 提供 `POST /v1/sessions/{id}/context/compress` 和 `/context/compression/reset`。人工压缩携原 Store、Command、selection、可选完整 `focus` 和可选模型 ID／思考档位。传入模型时，默认装配按准确路由解析和封存，继续核对会话协议。省略模型时可沿上一成功业务模型的原偏好。说明没有 4096 字符算法门禁，HTTP 仍遵守宿主统一 JSON 传输预算并明确拒绝超限，不能裁剪后提交。重置另携原 `expectedCompressionId`（无活动点为 null）。202 只表示原命令受理，最终结果读取该命令的实际 Run；丢回复只查询原 ID。SelectedContext 的有限 `compression` 记录保留原 Store/Session、实际 Model Execution、覆盖范围、旧点引用及算法快照，原历史和实际模型正文保持可读。

默认装配的 `createSummaryCompressor` 从公开 `/configuration` 导出，纯描述摘要请求；所有实际模型调用与发布仍由同一 Core 执行。宿主可明确选择一个可信 `compressor`，启动时绑定其 `prepare/shouldCompress/validateSummary/validateSummaryReport/validateExpanded`，后来改对象或 JSONC 字段不能替换回调。多个候选冲突明确拒绝。`shouldCompress` 缺省不自动触发；`validateSummary` 可基于宿主准确模型事实拒绝真实输出，`validateExpanded` 必须明确返回 true 才允许清除活动点。普通宿主的默认预检仅在本次冻结模型明确提供窗口和输出预留时运行，优先用实际请求输出上限，扣除现有安全余量，并以完整展开后的上下文与当前可见工具 Schema 做本地 token 估算。预算未知或不足时保留原活动点。估算使用本地字符统计；Reset 预检不发 Provider 请求。摘要在后续请求中按带准确 source ID 的低权限用户数据呈现，不获得 Tool 或审批权。默认维护说明明确自身仅用于本次内部 checkpoint，不改变业务目标或父委派，也不把禁止执行／工具的本次限制延续到后继请求；摘要应交接原任务。实际 SDK 自动压缩回归核维护请求绑定原压缩来源、没有成为独立业务历史或新 Command，原输入来源与后继请求保持；另核摘要请求和后继真实 HTTP 采用相同可信 contract，原 Tool 退出窗口不授权重放、原次数限制继续有效，历史承接与当前状态／新回执／授权保持区别。固定模型断言证明实际请求边界，真实模型是否遵循由原窗口独立核验。

[默认权限整文件](test/isolated/permission-configuration.test.ts)以显式注入的自定义任务审核器覆盖只读项目探索的自动拒绝场景：实际 resolver、compatible SDK、SQLite与Files执行读取→占位写入被拒→模型取得具体原因→继续读取→最终答复。默认风险审核不以任务语义审查 Files；此用例验证保留的自定义审核合同。目标写入未派发、adapter零调用、原配置字节保持；没有人工卡或自动cancelCommand，后续读取仍经原策略。历史记录：2026-10-25，macOS arm64／Bun1.4.2，`bfdb6a273`加当时工作树，原完整文件11项／147断言通过；Provider是本机受控HTTP服务，不是付费真实模型。自动与人工拒绝的权限边界归[Agent权限owner](../../packages/agent/src/permissions/README.md)。

[默认 compatible SDK 压缩](test/isolated/compression-configuration.test.ts)与[自动分支](test/isolated/compression-automatic-configuration.test.ts)两个完整文件在本机 Windows x64/Bun 1.4.2 为 6 项／134 条断言通过，包含五个实际 SDK 场景与一个纯准备资格场景：45KiB 自定义说明完整进入实际请求、真实摘要与覆盖来源、后续 Model 精确采用摘要、可信摘要拒绝后的旧输入继续、两种 reset 预检、压缩/reset 物理丢 202 回复只查原命令且各一次 POST、冷只读零 Provider，以及单任务已结算 Tool 历史可压缩。Profile 由真实 Store 创建私有 ACL，不以 POSIX mkdir mode 代替 Windows 权限。该资格使用临时 profile、固定本地模型与临时凭据 backend，不代替真实模型压缩质量、目标窗口计数、正式调用者或完整平台资格。

默认 Run binding 以冻结模型配置和实际业务输出预留计算可用输入。读取 `contextWindowTokens`，未声明窗口时按 256K 计算维护水位。有效水位是已知可用输入与配置 `compression.thresholdTokens` 或默认总窗口 80% 两者中的较小值。软水位处无法获得缩小的摘要时，仍可用的原窗口继续工作。SDK 将明确的 `context_length_exceeded` 与 HTTP 413、普通重连分别记录。Core 对同一决策最多派发一次更小的业务恢复请求，冷恢复复用原拒绝和压缩身份。窗口和输出预留未知时，默认估算只用于维护。具体证据见[预算回归](test/isolated/compression-window.test.ts)、[受控 SDK 超限](test/isolated/agent-context-window.test.ts)和[长任务回归](test/isolated/long-running-compression.test.ts)。

默认算法通过可选 `prepare.measurement` 和 `validateSummaryReport` 交付冻结输入的触发观察及同口径前后本地估算；同一个验证输入复用计数计算，旧 `validateSummary` 仍须通过。人工压缩可记录实际前后值，但不因此新增自动缩小门禁。公开 `CompressionRecord.compression` 与 Trajectory attributes 共用有限合同。已发布的同一估算也作为可选 `Message.compression.accounting` 传给 View 与历史。未采用结果不作为已释放上下文，旧算法缺值不推算，原协议版本保持。统计、原事务采用状态和准确摘要材料的完整边界归[压缩 owner](../../packages/agent/src/storage/sqlite/context/compression.README.md)。本次 macOS／Bun 1.4.4、当前工作树经隔离本地假 Provider 的压缩 HTTP／automatic／window-runtime／Evidence 四文件共 10 项／265 断言通过；纯窗口 25 项／76 断言区分原基线、同口径前后和另一份真实摘要。不使用用户 Profile 或付费 Provider，不能替代目标模型 tokenizer／质量或 Native 体验资格。

公共 `modelRetry` 记录实际重试次数与 Core 确定的上限。连接重试无本地上限时为 `maxAttempts:null`，空响应和可重试的图片请求中断各有明确上限。Service 不替 Core 决定重试次数，生成 Client/OpenAPI 与 TUI 显示同源更新。主／子 Run 的工具失败都保存原调用并交回下一 Model，不按五次同参失败硬停，也不自动重放未知效果；来源数量不再由装配层另设 256 门槛。权限、格式、namespace、真实来源 read-set 与未知效果守卫保持。

压缩后 Core 保留当前 Run 和明确续接的前一 Run 的原始输入、下一次决策待消费的工具及已纳入结果。标准摘要器将后继窗口的来源、保留尾部、Skill 回执和实际工具目录计入缩减估算。近期原文的初始可选预算为 `min(15000, floor(可用输入 × 0.15))`，缺省时用总窗口估算。必要内容和摘要预留接近容量时，可先让出该尾部。文件调用关联的目录规则按拟保留窗口捕获，并在发布前复核。Skill 正文按用户级指导组装，资料优先使用等值的原 Tool 回执，回填时明确标注来源。当前任务明确引用的已读资料优先保留，其他已覆盖资料使用剩余的近期预算。原输入和原执行依然通过既有记录查询。 [Core 压缩 owner](../../packages/agent/src/storage/sqlite/context/compression.README.md)

实际 Model 输入读取入口为 `GET /v1/sessions/{id}/model-inputs?storeId=...` 和 `GET /v1/sessions/{id}/executions/{executionId}/model-input?storeId=...`。主体只由 Service 宿主提供，闭合 query 不接受 path、Artifact ref/hash 或 renderer 主体。目录需要准确 Session，每页最多 200 项的固定上界 keyset 可以取得第 201 次之后的调用；正文使用 Core 的原请求读取，不捕获现在来源、读取现在配置或调用 Model。大正文由 [model-input-response.ts](src/model-input-response.ts) 在原内容核实后分为 64KiB wire chunks，带完整 size/SHA，保留 no-store；Client 成功 EOF 核实后才发布全文，不以便利 JSON 大小静默裁剪。

响应 schema 保留原消息可选的 `images` 数组，每项原 `mediaType` 与 `data` 均完整传递；支持 PNG、JPEG、WebP、GIF，不以当前附件或重新读取工作区重建图片。2026-11-18 定位的 `model_input_hash_mismatch` 是响应投影漏掉此字段而删除了原图字节，并非原始记录损坏。修复后原 PPT 复测的 19 条历史输入全部通过完整性核验，其中四条带图，读取前后 Model 总数均为 19。生成的 OpenAPI／Client 类型和验证器同步，API major 不变；Client 的哈希与身份守卫保持严格。[真实图片回归](test/isolated/image-reading.test.ts)覆盖实际 Core 工具图片经过响应投影后的字节保真，以及篡改图片后仍准确拒绝。

Gateway 将 `model_inputs` 作为有限只读 capability，固定原 Store 和 Session/Execution，读取前后核实原 admitted identity，再传输同份公开 snapshot；Native token、profile 路径、内部 Artifact 标识和 Provider 授权不进入响应。Web 在用户确认后读取敏感内容；成功回执与未确认的已准备请求分别呈现。每个新请求封存实际 adapter/provider family、模型与已支持 settings、实际扩展/工具版本、来源顺序与摘要，并记录最后派发使用的授权与控制 revision。opaque adapter、未记录或未来格式明确 unavailable，不以当前配置替代。[实际 Core→Native→Gateway→Browser](../../tests/isolated/unified-agent/model-input.test.ts) 1/27 证明超过 17MiB 的原输入、后续 Rewind/新来源后的原历史、错误 scope/Store/query 拒绝与冷重开只读零 Model/来源捕获/重放；[真实默认 SDK 元数据](test/isolated/model-metadata.test.ts) 1/18 证明实际 wire settings、权限修改与后来配置变化不改写原请求。完整 Runtime logs 和正式客户端迁移仍按进度记录。

`model_outputs` 提供 `GET /v1/sessions/{id}/executions/{executionId}/model-output?storeId=...` 及对应 Cookie-only Browser GET。公开消息只携有限 `outputBody` 摘要，不携私有 linked-segment head。Core 按原 Store/Session/主体/Execution 的一致快照展开已持久前缀或完整正文，核实链、字节和 hash；成功结果有完整 Tool calls，未完成前缀永远 `complete=false` 且不派发截断参数。全文以同一 64KiB response writer 传输，Client 核完 EOF、wire/body hash 和目标才发布。纯读取不消费结果、不创建 Model、命令或取消。[实际 17MiB Core/Native/Cookie](../../tests/isolated/unified-agent/model-output.test.ts) 1/39 覆盖下一 Model 的完整正文与原来源、历史 Rewind、冷读取及公共投影不泄私有引用；输入、输出、Client 和 production metadata 组合 12 tests/173 assertions 通过。

公开 Interaction 使用 `GET /v1/sessions/{id}/interactions?storeId=&afterId=&limit=&state=&origin=`、`GET /v1/sessions/{id}/interactions/{interactionId}?storeId=&origin=` 与 `POST /v1/sessions/{id}/interactions/{interactionId}/answer`。`interactions` capability 表示这些路由；列表按 ID keyset 分页，每页最多 100 张卡。root 和 child 视图投影同一持久请求、原 Store/Session/Run/Execution/attempt、展示根与祖先链、定义/参数/策略绑定、必要引用、请求/答案及 revision，不公开主体权威、owner token 或私有决策来源。child 卡只能通过其原展示根回答，主体由宿主填入。闭合答案输入携带原 expected Store、稳定 command ID、expected revision 和有界答案。202 `answer_saved` 回执只确认持久保存，内部接纳决定和派发仍由 Core 负责；没有公开 accept-decision 入口。取消后可将迟到答案保留为 cancelled 历史，不执行工作。

计划答复可携 `asUserMessage: true`。服务沿原 `interaction.answer` 保存答复和 `feedback` 原文用户消息，消息使用 `inputKind: 'interaction.answer'`。当前版号、决定接纳和重复提交继续按原交互身份核对。[Interaction Store](../../packages/agent/src/storage/sqlite/interactions/README.md)维护事务和消息来源。

[Interaction 定向测试](../../tests/isolated/unified-agent/client-interactions.test.ts)验证真实 HTTP/SDK 投影、身份/revision 冲突、child 展示/root 回答、先取消后迟到答案、问题 schema，以及实际固定 Model 审批 → Tool 提问 → 回答 → 普通 Loop 完成。OpenAPI 保留二进制 Artifact 路由，并将现有 events 路由标为 `text/event-stream`。这个协议切片不改变默认宿主权限策略。

只读 list／get 可明确选择 `origin=all` 读取实际保存的恢复记录，默认 `current` 保当前原卡观察；`storeId` 仍必须匹配当前 Service 准入，返回原 origin 身份。列表保原分页与 snapshotCursor，来源或 presentation Session 必须准确，不隐式遍历 Fork／Include 祖先。原回答、受理与派发守卫不变，恢复历史不获得执行权；私有主体／source 仍由响应 schema 排除。[真实恢复回归](../../tests/isolated/unified-agent/client-interactions.test.ts)核问题、计划、child 审批、取消和完整附件首次／冷读及旧卡回答拒绝。OpenAPI、生成类型与 validators 同步这项可选 query，不新增路由或 capability。

这个私有应用通过认证 HTTP JSON 和 SSE 暴露公开 Agent Runtime，负责 HTTP schema、投影、loopback 认证、bootstrap 与关闭。执行仍归 `@kite-ai/agent`；handler 不运行第二个 Loop，也不使用旧 carrier。

[`@kite-ai/service/development-web`](src/development-web.ts) 的 `startDevelopmentWeb` 是显式的只读浏览器宿主：接收已准入的 Native Client 与可选固定可信 asset Map，在独立 `127.0.0.1:0` listener 提供页面、短期 HttpOnly/SameSite Cookie 和有限 `/browser/v1` GET。它复制并封存宿主提供的有限 HTML/JS/CSS 资产，并加入本 Service 构建内的 `/openapi.json`、`/api-docs` 静态文档，页面 identity 同时绑定资产完整 SHA-256 与原 instance/build/Store；调用者后来修改原 Map 不会更换原页面。它核对实际 Host/loopback peer/Origin 和页面 identity，转发空间、会话、view、history 与按需诊断；workspace 路径、Run 配置、view 中的 execution result 和 Native bearer 不进入这些投影。未知路径、query、写入、SSE、配置、凭据及任何 Authorization header 在转发前拒绝。

Browser 历史轮次使用固定 `GET /browser/v1/sessions/:sessionId/runs/:runId`。只有原 Service 实际支持 sessions 和 commands 才宣告 `runs`；沿原读取 owner 和 Cookie／页面 identity，先核真实 Session 与当前 Store，再取准确 Run／Session，返回前复核原准入。响应经唯一 `BrowserRunFactsSchema` 仅保与 View 相同的安全 Run 字段，不含配置／token；原恢复 originStoreId 保留。拒绝额外 query、POST 和全局 Run 路径，不取得 Model 正文或执行权。[原真实配对文件](test/isolated/development-web.test.ts)保全部原断言，另核202个真实 Run、有限 View 外原 Run、错 Session 和读取零 Store／Model／Job 效果；正式 Web 整轮 UI 的读取与复制归 Web owner。

Cookie 网关通过 `GET /browser/v1/sessions/:sessionId/message-changes` 转发当前 Store 的公共消息变更。持有原页面身份的 SDK 读取服务信息时用 `x-kite-web-history: message_changes` 声明支持，网关在后端同时支持历史与变更读取时返回该能力。服务端固定 Store 与会话范围，核对候选页和游标，浏览器可在多个会话持续运行时完成一次有界读取。[网关回归](test/isolated/development-web.test.ts)覆盖旧客户端能力列表和查询边界。

Cookie 建立、续期、删除及 gateway close 只改变本浏览器的访问状态，不提交 Store 命令、模型请求或执行取消。关闭时先封住自身入口、清除 Cookie 并中断自身读取，等待已受理 GET 和返回正文流的真实 EOF 或 reader cancel 清理，再停止自身 listener。重复 `close()` 返回首次缓存的同一 completion；读取尚未清理时不能提前完成。它不关闭共享 Native Client 或其 Service。HTTP schema 仍由 [schema owner](src/http/schema/index.ts)定义，BrowserClient 与 [新 Web 调用者](../web/README.md)通过生成 DTO 消费。[真实配对测试](test/isolated/development-web.test.ts)覆盖认证隔离、读投影、零写入及浏览器关闭后原 Model 工作继续。当前最小默认页面不是正式 Web 功能切换；页面与完整观察能力按实施进度验证。

每个有限浏览器 GET 通过共享 Native Client 的只读 `verifyConnection` 核实原身份，身份复核不重置该 Client 或中止其他读取。目录、历史、Context 与 Job 输出可以同时读取；每个请求仍保留自己的取消信号和原 page/instance/build/Store 约束。

诊断 GET 开放 `/browser/v1/sessions/{id}/context`、`/browser/v1/sessions/{id}/executions/{executionId}/output`、`/browser/v1/sessions/{id}/model-inputs` 与 `/browser/v1/sessions/{id}/executions/{executionId}/model-input`。Context query 不接收 Store，绑定原准入后核对准确 Session/selection；output 先核原 Execution 属于该 Session，再按固定高水位分页，发布前复核原 Service 身份。Model input 目录与完整正文使用上文的原请求读取边界，不是当前 Context 或完整 Runtime logs。纯读取不消费结果、重放 Job 或启动 Model。诊断响应可包含其实际允许的正文，有限 view 的省略字段不限制这些具名端口。页面 CSP 禁止动态代码生成，Client 校验规则由唯一 HTTP schema 在构建时静态生成。

`startService` 在 `127.0.0.1` 随机端口监听，返回包含 endpoint、token 和 Service/profile/API 身份的私有 bootstrap。Native 调用者在 Authorization header 传 token，Host 与 Origin 分别核对。写入要求原 `expectedStoreId` 与稳定 `commandId`，主体身份由宿主提供。请求限制在本地生效，HTTP/SSE 取消不取消已接纳工作。

SSE 从单一扫描游标读取持久变更。未来、过期或格式错误的游标在 ready 前拒绝；ready 和 heartbeat 无 ID。过滤后的 checkpoint 只有在其一致页面中此前所有可见变更都已发送后才推进。`Change.objectId` 是有限不透明通知标识，可以是普通对象 ID、带点号的扩展 namespace 与带斜线或 Unicode 的 record key；上界385字符来自 Store 的128字符 namespace、一个分隔符及256字符 key，不作为路径或执行权使用。Store、Session、Command 等普通 ID 保持原约束。唯一 [schema](src/http/schema/index.ts) 与生成 Client 校验器/OpenAPI 同步；[真实扩展事件回归](test/isolated/extension-changes.test.ts)核原 SQLite 事件逐条通过 HTTP/Client、无 reset、完整原 ACK 和零额外执行。订阅缓存有界，超限只关闭该订阅，不改变执行。关闭先结束 stream，再 drain Runtime 和 Store，最后停止 HTTP。

当前接口支持 Workspace/Session 创建与读取、`run.start`、准确 `command.cancel`、通用 `extension.invoke` Action、扩展目录与 Query、Command/Run/Execution 读取、History 和变更 stream。Model Tool 和 Action child operation 使用与直接宿主相同的 Runtime 路径。Action 是 root Job Execution，不创建 Model Run。Query 返回通用 PublicView，使用 Session 范围只读投影，不创建 Execution；可选 JSON `input` 缺省为 `{}`，编码后最多 8192 字符。生产默认装配、完整管理能力和发行资格继续由 V1.3 计划记录。

`run.start.edit` 可在当前根 Session 编辑已保存的普通用户消息。目标 ID、序号、期望 selection 与历史水位进入原请求摘要。一次 SQLite 事务选择目标之前的上下文并受理改写输入，核验附件与已保存消息相同。投递失败或切点不符时可按原 Command 核对结果。

### 多主子会话流与读取压力

[隔离压力测试](test/isolated/multi-session-stream-load.test.ts)及[进程装配](test/isolated/multi-session-stream-load.fixture.ts)使用真实 Service／SQLite Worker／Runtime、原 Task 扩展和本机 compatible SSE Provider。每个根先真实派发3个 Task，再保持自己的第二次 Model 流；子 Model 同时持续输出超过64KiB的已持久正文。分别核 Provider 增量、实际 Model dispatching 与活动 Run，不能以排队记录或 Provider 控制器个数冒充实际并发。

| 隔离矩阵 | 核对范围 |
| --- | --- |
| 显式配置 4 个 Model 槽 | 任意父子组合组成4个实际流，逐一对照 Runtime 的 Model dispatch；取消原根后，其已开始的 attached child 流停止，尚未开始的不再向 Provider 派发。确定排队的取消由 [Core 专项](../../packages/agent/test/isolated/child/runtime.test.ts) 单独验证。 |
| 可信Host显式16槽 | 4个实际父流＋12个实际child流，并行正文读取与取消 |
| 可信Host显式32槽 | 8个实际父流＋24个实际child流，追加30秒持续读取压力 |

表中的 4／16／32 槽均由可信测试装配显式配置。生产默认主对话派发不使用这些档位；没有新增 JSONC、环境变量或 HTTP 调额入口。HTTP正文／SSE中断只释放读取，测试确认真实Model继续；显式 `command.cancel` 沿原attached子树收束，detached保持独立；准确child停止不停止兄弟或其他根。最终核原Run不再活动、所有carrier成功或预期取消、Provider活动流为零及所属Service正常退出。

原32槽压力曾使正文GET返回503 `artifact_busy`，并使Model发布失败；Native 4主／12子也实际重现子Model失败。[Artifact owner](../../packages/agent/src/artifacts/README.md)现在用原8个活动槽、有界可取消队列和发布保留进展处理竞争，不通过重执行Model隐藏失败。SSE仍沿原有界订阅实现，未建立额外执行流。

MCP 完整 schema 校验由独立 Worker 执行，Files只读、Artifact完整读取／回读和Runtime二次摘要按预算让出。Artifact注册的事务外完整验证沿原Store请求分片回队，保原类别顺序与短事务，不把业务转成并发SQL。新纯计算Worker不取得Model／child许可，也不改变普通父子Loop；每次来源、scope、完整size/hash及最终发布核验保持。当前完整合同、失败／取消／收尾证据归[按预算完整校验决定](../../.agents/notes/implemented/architecture/2026-10-21-nonblocking-complete-tool-verification.md)和各owner，本机固定adapter验证不代替远端模型吞吐或其他平台资格。

2026-10-15在macOS arm64／Bun1.4.2对当时工作树执行上述测试，最终3项／165断言通过。32槽持续阶段30.312秒完成234次完整正文GET，最大正文221724字节，吞吐7.72次／秒；整个32槽阶段共306次完整GET、51次主动取消、7次SSE准入及90665次change回调，意外读取失败为零。GET P50／P95为227.82／1261.68ms，健康GET P95为12.58ms，服务事件循环最大延迟70.88ms；这些是端到端测量，没有拆分Worker排队或SQL时间。16槽阶段正文GET P95为47.15ms；生产默认4槽仍单独核饱和排队。此前同负载一轮GET P95为1118.15ms、事件循环最大21.46ms，保留波动而不以较快一轮代替最终测量。

最终轮次在同一Service进程采集以下分类，MB按1000000字节换算；quiescent之前另用公共View枚举32个Session／32个Run／46个Model，准确终态和全部读取／SSE排空后再静置一秒，无强制GC。

| 阶段 | RSS MB | heapUsed MB | external MB | ArrayBuffer字节 | 数值FD |
| --- | ---: | ---: | ---: | ---: | ---: |
| warmup | 424.97 | 50.30 | 44.58 | 20456016 | 80 |
| 中段 | 598.33 | 212.27 | 170.86 | 112940702 | 62 |
| 尾段 | 600.60 | 64.17 | 38.96 | 5126022 | 62 |
| 排空后 | 660.47 | 40.00 | 15.97 | 194 | 72 |

heap／external／ArrayBuffer明显回落，但RSS仍较高，不能仅据此判定allocator归因或长期无泄漏。最后32个并发公共View验证会建立连接，一秒静置不证明连接池已过idle期限；FD不作为私有Artifact队列的直接计数。完整正文重建与最终结果结算仍有整块分配，wire分块不是请求总内存上限。窗口切换、DOM与renderer heap资格归[Native owner](../desktop/docs/background.md#native-当前会话环境信息与子详情)，本机loopback负载不证明远端模型吞吐或其他平台。

[Shell混合压力](test/isolated/multi-session-shell-load.test.ts)沿[共享脚本与宿主配置](test/isolated/multi-session-shell-load.shared.ts)补充真实外部执行：4根各派发3子，每个根／子经默认 `shell.launch` 创建一个attached Shell，再保持实际Model SSE。每个有限脚本包含256KiB双流突发、每200ms持续stdout／stderr、每tick约10ms有界CPU工作和一个真实 `/bin/sleep` 后代；90秒硬截止及显式finish防止测试无限运行。测试使用实际macOS host coalition监督与guardian资产，分别核公共Execution、原输出覆盖证明、脚本ledger和实际PID；不以Tool文字、受控Job adapter或逻辑终态代替OS退出。

当前夹具验证 16 个会话各启动一个 Shell Job，两档分别限制实际 Model 并发为 4 或 16。2026-10-15 的旧全局进程配额下，当时的默认 4 档实见 4 个 Shell 与 4 个 Model 运行、12 个 Shell 排队。旧测试 Host 的 16 档实见 16 个 Model 和 16 个 Shell 重叠至少 30 秒，同时反复读取完整 Model 正文和固定水位输出、取消 GET 和 SSE，再停止一根子树和另一个子 Agent，其他根与兄弟继续。测试专属 Model 配额仅用于隔离夹具。

该默认4档发现子Model已结束而attached Shell尚未收束时，Task过早提交成功触发原 `child_execution_unsettled`，随后carrier遗留running。修复归[Task owner](../../packages/agent/src/extensions/task/README.md)：原owner／Store／carrier范围内的短只读快照与同事务cursor驱动等待，不等待detached；最终Store完成门禁和持久取消事实保持。旧实现定向超时、新实现自然收束／取消／旧cursor唤醒／close回归及真实默认档均通过，不靠扩大timeout掩盖未结算。

2026-10-15在相同macOS arm64／Bun1.4.2工作树执行真实Shell两档，最终2项／539断言通过。可信16档重叠30.345秒，Shell实际生成9408512字节、累计实际CPU28.563秒；完整UTF-8／字节／SHA核对一致，无丢失区间。性能包含实际输出持久化和进程竞争：

| 可信16档读取 | 次数 | P50 ms | P95 ms |
| --- | ---: | ---: | ---: |
| Model完整正文GET | 176 | 83.06 | 169.57 |
| Job完整固定H输出GET | 368 | 7.25 | 17.80 |
| 健康GET | 88 | — | 7.09 |

另有88次主动GET中断、4次SSE准入和33984次change回调，意外读取失败为零；最终16个Session／16个Run／35个Model均为准确终态、Provider活动流为零，全部Job具监督结束证明，观察到的脚本／后代PID全部消失，所属Service退出码0。停止、自然收束、完整输出核验及一秒quiet合计2.964秒，不单独称为drain耗时。

同一Shell压力Service进程的RSS由warmup 990.17MB至quiet 1057.18MB，heapUsed由中尾段约175–179MB回落至113.18MB，external至86.89MB、ArrayBuffer至34.91MB；数值FD由98经稳态90降至41，事件循环最大延迟71.75ms。此处warmup在实际并发负载已启动后采样，不是空载Service基线；主线程heap／external／ArrayBuffer不是完整进程内存的互斥分项。无强制GC，以上有限窗口不能证明长期无泄漏或把剩余RSS归因于allocator；真实Shell资格限定本机macOS，纯Model的32档证据不能替代32个Shell的实际执行。这是当时独立Service负载的历史实测，不改写为后续优化结果；2026-10-16启动文件分块校验与POSIX Artifact缓冲区优化后的完整角色／同负载前后测量由[Native owner](../desktop/docs/background.md#内存缓冲区优化与完整进程对照)维护，RSS、高水位和联合当前footprint分别报告。

当前认证 Native server identity 返回宿主实际 `subjectId`，Command POST/GET 投影返回实际持久 `subjectId/requestDigest`；不公开请求正文、owner 或内部 lease。摘要仍由 Store 对原闭合请求的 canonical JSON 生成，完整正文和 extensionInputs 保留，不把 command ID/expected Store 加入请求摘要。生成 DTO 的凭证字段为可选，调用者缺字段时必须明确 unknown，不能借旧无凭证 DTO 判断本地记录已受理。[真实完整请求凭证测试](test/isolated/caller-command-proof.test.ts)1 项/51 断言核五种普通申请、实际主体、SDK canonical 摘要和重复原 GET 零新 Run/Provider；实际停止仍独立观察 Execution 终态。

`@kite-ai/service/paired` 提供 `launchPairedService`。调用者启动前通过只读 `@kite-ai/agent/profile` API 选定 profile，并传入选定 entrypoint、instance/build 身份、API major 和必要 capabilities。launcher 发送一行私有 startup JSON（最多 64 KiB），保持 stdin 作为独立父进程存活通道，并读取一行 bootstrap JSON（最多 16 KiB）。配对 token 仅经私有管道传递。Client 准入将 bootstrap 与认证 HTTP 身份和启动前选择逐项比较，不从响应推导预期 profile；启动失败只清理本次建立的 child。装配失败且资源已收束时，子进程取消并等待原 stdin 读取关闭，使仍在等待 bootstrap 的父进程及时收到失败。[配对回归](test/isolated/paired.test.ts)在父端管道保持打开时验证失败退出。

[启动计时](src/startup-timing.ts)由 Desktop 开发 builder 的构建常量开启，在 Service stderr 记录 Shell 运行时、配置、Store、Runtime 与 HTTP 五个阶段的开始、完成／失败和单调时钟耗时。普通源码／正式 Service 不产生该日志，不提供环境变量或请求开关。可信 paired 调用者可传 `onStartupTiming` 读取严格闭合的阶段／状态／整数毫秒；每行最多256字符，拒绝额外字段、未知阶段和非法数值，超长行丢弃后继续读取。原始 stderr 仍只按原16KiB上限保留，不透传到开发终端；观察回调失败不改变准入、超时或所属子进程关闭。默认 bootstrap／连接等待仍各10秒，Desktop 开发宿主的有限期限归 [Desktop owner](../desktop/docs/input-and-startup.md#开发热更新与服务重载)。[真实配对与分片回归](test/isolated/paired-startup-timing.test.ts)核阶段顺序、私密字段拒绝、日志回调失败隔离及超时清理。

Native 的 `/v1/session-directory` 可按单一工作区取近期页，或按原主体读取一组准确会话 ID。既有调用省略这两个选项时保持原顺序；实际快照、范围和页游标规则由 [Client 目录合同](../../packages/client/README.md)与[存储实现](../../packages/agent/src/storage/sqlite/directory.ts)共同约束。

2026-11-05 Windows x64／Bun1.4.4：计时完整文件2项14断言通过，包含真实开发 builder 的冷启动和普通源码保持零阶段日志／空 stderr；原 paired 完整文件6项68断言通过。扩展执行的 [preparation cleanup](test/isolated/preparation-cleanup-ownership.test.ts)在数据不可用后提前退出并于父清理报 EPIPE，同一用例在 Git HEAD 原 Service 装配实现中复现；保留为既有 Windows 夹具失败，不计为本轮通过或完整恢复资格。

Windows 和 macOS 的[配对入口](src/paired.ts)继承父进程环境，覆盖桌面与终端客户端。配对 Service 和普通命令可读取宿主的自定义变量和凭据。Service 启动时排除 `NODE_OPTIONS`、`BUN_OPTIONS` 和 macOS 的 `DYLD_*`，Electron 进程角色由启动器指定。工具资产、临时目录、网络策略及受限加载器设置仍由执行边界管理。

其他平台沿用显式传递的变量集合。[配对回归](test/isolated/paired-proxy.test.ts)用真实子进程和自定义启动端口核对代理、绕过名单、大量变量、空值与加载器选项。环境值不写入 bootstrap、serverInfo 或启动诊断。

模型连接由 [model-transport.ts](src/model-transport.ts)补齐系统代理自动发现：有显式代理环境时，Electron Node 由本模块选择协议对应的代理并判断绕过条件，Bun 分支沿用自身解释。无环境代理时复用 [系统设置读取](src/web-fetch-proxy.ts)，选择 Windows HKCU／macOS 手动 HTTP(S) 代理及绕过名单，支持主机通配符、端口、IPv6 与 `<local>`。每个绑定固定所用配置和传输，不改写进程环境、不探测常用端口、不执行 PAC/WPAD、不在失败后直连重发。普通 Chat Completions／Responses、本机认证包装和显式提供商目录查询均消费该传输；`webFetch` 用户配置仍仅属于网页工具，MCP 的网络准入保持原边界。

[桌面网络策略](src/network-policy.ts)从私有用户配置读 `network.proxy`，默认 `system`，可设为 `direct`。与 Main 共享的[路由选择](src/network-routing.ts)不导入配置文件解析器。模型 Run、Worker、提供商模型目录、应用及远程 MCP/OAuth 连接消费同一规则。仅受信的配对 Desktop 默认启用此规则，不读取 workspace 或环境变量。系统未设置代理或按系统名单绕过时直连；系统发现错误、代理拒绝或代理 TLS 失败不会自动换路。网页工具、独立搜索绑定、外部浏览器及 Shell 不在本轮迁移范围。

[OpenCode Go](https://opencode.ai/docs/console/harnesses) 的现行 `https://opencode.ai/inference/go/openai/v1` 由 [providerModelFetch](src/model-providers.ts)在模型绑定时补齐真实 `Kite-Code` User-Agent 和由当前会话 ID 派生的稳定 `x-opencode-session`。普通执行和标题使用各自绑定的会话；只允许发往该地址的 Chat Completions 或 Responses 路径并拒绝重定向。其他 URL（包括旧 `/zen/go/v1`）沿原传输。[SDK 请求回归](test/isolated/provider-model-fetch.test.ts)核两种协议的实际 URL、原授权头、会话隔离和拒绝转发；不替代公网订阅验证。

## 模型连接池与原取消恢复边界

模型绑定首次请求时创建自己的连接池。Electron Node 使用 Undici，普通 HTTP 经过 HTTP 代理时使用绝对 URL 转发，HTTPS 可通过 CONNECT。Bun 测试及历史运行使用 `Bun.FetchSession`。代理来源和绕过名单随绑定选定，失败沿该出口返回。SDK 保留 `fetch.preconnect` 兼容字段。 [实际 Electron Node 代理回归](../../tests/e2e/electron-node-runtime.test.ts)

普通 Run、标题的 model-only 绑定及只读模型目录查询在原结算／失败／取消收尾中关闭自己的空闲池；`close` 同步封住该绑定的新 fetch 并复用同一清理 Promise。它不替代原 AbortSignal，不把连接关闭当作模型取消、效果成功或进程退出证明。准备失败继续保留原错误和必要清理 authority，关闭一个绑定不影响其他绑定。真实连接复用／隔离、取消原因与零重试归[代理整文件](test/isolated/model-transport.test.ts)，普通与标题绑定的实际清理归[标题整文件](test/isolated/session-title.test.ts)，目录拒绝／取消／陈旧读取集与池关闭归[提供商整文件](test/isolated/provider-settings.test.ts)。

新绑定仅在原 Run snapshot 增加非秘密 `modelTransport.digest`，不保存代理凭据或原始环境，不升级工具、协议、存储或 SDK 转换版本。冷恢复在读取凭据／模型派发前核对摘要，变化拒绝 `recovery_configuration_changed`；缺少传输绑定的快照拒绝恢复。[代理完整回归](test/isolated/model-transport.test.ts)核实际 SDK 两协议经过本地代理、绕过、取消、代理拒绝无回退、默认 Service 完成及原 SQLite Run 的恢复／变化拒绝；[本机认证回归](test/isolated/codex-auth.test.ts)核选定 transport 后仍保持原认证、请求与 Signal。取舍见[模型系统代理决定](../../.agents/notes/implemented/bug-fix/2026-11-03-model-system-proxy.md)。

2026-11-03，Windows x64／Bun1.4.3／Electron44.3.0：上述代理、本机凭据、原模型选择、configuration、provider-settings、web-fetch-configuration、default-web-fetch 七个完整文件合计68项通过、1项原平台跳过，902断言；Service typecheck／build、定向 Biome、边界、测试归属及文档结构／影响核对通过。普通 `desktop:dev` 窗口未手动设置代理环境，新会话用真实 `gpt-6-luna`／Responses完成“连接正常”，原11:49失败会话的独立续轮也完成；逐步观察提交占位、消息保存接管、草稿清空、等待模型和终态，旧失败保持、无重复用户消息或工具执行。SQLite两新 Run 分别8856／6710毫秒 completed，各一次 succeeded Model且代理摘要相同；未自动重发原GitHub任务。这是当前开发窗口与本机Provider范围，不代表安装版或macOS实测。

追加运行未改动的 paired-proxy 完整文件为1通过／1失败：upper用例的父客户端首次GET `/v1/server`走向测试自设 `fixture-unused-lower-all-proxy.invalid`，报ENOTFOUND；lower用例通过。该父调用路径不消费本轮模型传输，失败及前述七文件结果分别保留，不记为完整默认测试通过。

可信 Native main 通过 `spawnChild` 核对固定命令，再由 Node 进程端口启动已选运行时。开发 CLI/TUI 由其 Node 宿主启动同一 Electron 的配套 Service，Bun 宿主沿原 `Bun.spawn` 启动。各端口共用私有 bootstrap、父存活通道和所属进程退出回执，Electron main 只持有自己启动的 PID 和 handle。 [配套启动测试](test/isolated/paired.test.ts)

[配套启动器](src/paired.ts)在向子进程发送私有启动帧后开始等待首条 bootstrap。Windows 的 Native 与 Terminal 制品启动使用 60 秒，涵盖子进程独立校验和首次 Git Bash 运行时准备。收到 bootstrap 后独立核对 HTTP 连接，默认期限为 10 秒。超时沿所属子进程的原清理路径收尾。用户行为见[服务生命周期](../../docs/handbook/server/lifecycle.md#默认客户端与源码入口)。

默认 Bun launcher 在 Windows 用 `windowsHide:true` 启动所属 Service，使其不继承 TUI 的控制台 Ctrl+C／ConPTY 关闭事件；不使用 detached，stdin 父存活通道、所属 child 与真实 exited 等待保持。2026-10-23 Windows x64／Bun1.4.3 的 [实际 TUI Host](../cli/test/isolated/tui-host.test.ts)完整4项54断言通过，核大文件完整读写、取消、冷重开零重放以及真实 ConPTY 关闭后 waiting Run／Service 仍保所属，随后显式正常停止并确认准确进程退出。PTY EOF 不冒充业务取消，独立安装资格不由开发 Host 测试推定。 同版 `paired.test.ts` 与 `paired-shutdown.test.ts` 合计7项88断言通过；两份 Service 的网络断开、所属 stdin EOF、真实退出和另一 Service 继续存活保持。原4项 POSIX 信号用例在 Windows 继续跳过，不以模拟信号补造通过。

显式 Desktop 开发宿主监听 Service 和相关 workspace 源码，构建独立的 Node 模块版本及其运行资产。旧配套服务实际退出后，新版本按新 SHA／build 身份准入。UI 整页重新 attach 原 Store，已受理的工作按原结果读取。编译失败保持旧服务，未知关闭和回执阻止继续替换。 [Desktop 开发 owner](../desktop/docs/input-and-startup.md#开发热更新与服务重载)

Windows 且明确传入 `runtimeProtection` 时，Bun默认 [paired parent admission](src/windows-paired-artifact.ts)在spawn前取得所有proof roots的SH、manifest与全文件原HANDLE pin，再执行原 `verifyRuntimeProtection`。Native proof包含outer/Terminal inner及outer空目录。Electron Node由可信 `retainWindowsArtifact` 装配端口借用同Main已独立取得的原生owner；不导入Bun FFI，不从startup JSON/配置接收端口，借用未归还阻止Main关闭，原child退出兑现后才归还。实际 [Service 装配](src/process-service.ts)始终另取自己的SH/全文件pin并完整核验，父不能代持子进程。启动只加候选固定 `--no-env-file`、`--no-install`、`--config=<路径>`、`--tsconfig-override=<路径>`；可选config值必须等号绑定，防止Bun误把TOML当入口而返回0。完整内容验证的dev/ino用BigInt保NTFS精确64位身份，Windows canonical逐项用原生realpath，single-link、完整SHA/库存和原对象检查保持。Main借用与Windows实际Node EOF清理取舍归[原对象决定](../../.agents/notes/implemented/bug-fix/2026-10-17-windows-original-object-sharing.md)，平台资格仍归[Native owner](../desktop/docs/native-release.md#windows-managed-native-当前实现)。

2026-10-17实际Windows的[完整paired回归](test/isolated/paired.test.ts)6项/53断言通过，核默认Bun路径的API/能力拒绝、真实Store失败的有界诊断与显式修复后重试、双child网络断连/父EOF区分及原资源释放。损坏Store夹具先新建真实private profile，不用POSIX mode代证Windows ACL；不会修复既有对象权限。这组默认宿主结果与Native装配端口、实际整包及完整平台资格分别核对。

parent pin 与 SH 保持至原 `child.exited` 实际结算；spawn 没有产生 child 时才独立清理。返回的 `exited` 同时反映原退出事实与严格父资源关闭，关闭失败以 `PairedServiceError.code = 'paired_artifact_close_unknown'` 保留错误和未闭 owner，不将 terminate、stdout EOF 或关闭请求当退出／释放证明。文件 pin 先于 lease 关闭，Windows lease 在附件完整关闭后才由原 CloseHandle 释放 region；详细权限与失败重试边界归[平台 owner](../../packages/agent/src/platform/README.md#制品使用权)。POSIX／无 proof 的原配对命令与准入保持；普通关闭的等待和明确强制回收边界见下文。

[Terminal runtime metadata](src/runtime-assets.ts)仅在明确 Windows pin／删除端口调用时加载 artifact-access；paired Windows helper 也在该分支动态加载，纯 Node／Electron POSIX 的 metadata 读取不 eager 导入 `bun:ffi`。原生使用权由明确调用的 Windows 端口取得。新版 Windows 候选的原生准入和安装仍待 Windows x64 原机验证。

`readTerminalRuntimeBundleContent`／`readNativeRuntimeBundleContent` 在 Node/Electron 完整核内容、target、摘要及闭合库存，不授 Windows 使用权；正式 default verifier 保原 native pin／权限及 genuine removal 合同。Main 在父 verifier 已持完整原文件的范围内加载固定 addon，再取得自己的独立权限并完整复核，Service 继续使用 default verifier。`@kite-ai/service/windows-native-bootstrap` 的[私有交接 leaf](src/windows-native-bootstrap.ts)提供固定原生前门、受信 verifier 与 Main 的交接证据，核原过程 HANDLE、FILETIME、kernel pipe PID；不新增业务 HTTP、第二执行 Loop或授权来源。5秒操作与取消后5秒内原 OVERLAPPED 终止确认分别计，timeout/Cancel不作关闭证明，未知强持原 owner。

[Terminal](src/runtime-assets.ts)与[Native](src/native-runtime-assets.ts)完整制品核验共用同步[文件 SHA leaf](src/asset-file-hash.ts)。Native 的 app/package.json 版本必须与同包 Terminal 清单的 productVersion 相等，不能用固定基线版本代替。普通文件先通过原大小／模式／路径／nlink 检查：不超过 64 KiB 的文件保留原 `readFileSync` 完整 SHA；较大文件逐块读至 EOF，每次完整核验按需分配并复用一个 1 MiB scratch buffer，避免大资产整份分配。manifest 原字节摘要、完整目录／链接／inode、SQLite 及两层身份守卫继续执行。Main 初次、取得使用锁后的复核与 Service 独立准入仍各自核完整内容；没有增加对绕过使用锁的同用户写者的原子读取或绝对内存上限保证。[原完整制品测试](test/isolated/native-runtime-assets.test.ts)在 Bun 和实际 Node 核多块／短尾、两层末字节同大小篡改拒绝和恢复后原 digest；启动耗时与完整默认结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通启动完整回归与制品读取)。

[process-service.ts](src/process-service.ts) 的 `assembleProcessService(startup, { configure?, beforeResourceClose? })` 只装配显式选定的 profile、配置、原 Store/Artifact、唯一 Runtime 和 HTTP listener，并返回原 Service handle；它不监听父存活、不写 bootstrap、不建立另一执行管理器。传入的 startup 经闭合 schema 和选定 profile identity 校验，首次可信配置与最终资源回调在装配开始时固定。`main.ts` 复用此装配，继续负责原单行私有 startup/bootstrap、父 EOF、HTTP 关闭后父管道退出及未确认清理时保活。`main.ts` 是显式生产进程入口，import 不启动 Service。默认宿主在每个新 Run 解析新范围配置，不隐式选择模型、发现付费凭据或回退 Provider。测试和产品装配可通过 `runServiceProcess` 显式注入。Store 打开失败时，进程仍可提供安全认证 server 诊断并返回 `dataAvailability: unavailable`，业务入口返回 `503 data_unavailable`；不会用空数据替换损坏的 Store。

Worker 构造同步失败时，[公共 SQLite 入口](../../packages/agent/src/sqlite.ts)归还已取得的 Profile 使用锁，装配继续保留上述安全 unavailable 诊断。[共用装配整例](test/isolated/process-service.test.ts)核诊断 HTTP 仍接受读取时，同一 Profile 的公开维护备份实际成功，随后恢复真实 Worker 冷读原 Store／View／cursor且零 Model；失败构造不产生可用于线程退出资格的 Worker。

HTTP/SSE 断连和网络释放不会关闭父进程存活 pipe。父 EOF、配套进程收到 SIGINT／SIGTERM，或 launch handle 的幂等 close 都只 drain 自己的 Service：拒绝新工作，drain 期间保留取消/读取，关闭 SSE，取消并 drain 所属 Runtime，保存 Run／Execution／Job 原终态，关闭 Worker、释放锁，再停止 HTTP 并退出。普通 close 等待原 child 实际退出，不再以默认5秒强杀截断合法收尾。可信 owner 明确设置 `shutdownTimeoutMs` 时才保留该 child 的有界强制回收；启动准入或 bootstrap 协议失败仍默认5秒回收本次 child。强杀、已发取消和 stdout EOF 均不证明干净退出，消费层仍核原退出结果。bootstrap stdout 不承载日志或业务 RPC。生产 stderr 只写公开错误码；launcher 最多保留 16 KiB，只暴露解析后的有界诊断码，丢弃非结构化内容以免转发秘密。

Desktop 配套 launcher 的明确关闭先向原 Service 发起生命周期取消。仅 Desktop 父进程异常断开 pipe 时，Service 保留可冷接续的 Run 并完成原执行资源清理；新配套 Service 启动后按原身份与执行权自动接续。其他配套宿主的 EOF 沿原 drain；公共生命周期命令和只读历史接口保持既有语义。

启动输入尚未完整时，SIGINT／SIGTERM 取消准确 stdin reader 并释放读取，不创建业务 Profile；一旦开始装配，仍等待原装配返回再完整关闭，不丢弃在途装配或伪造资源停止。失败 drain 继续保原资源和诊断；重复信号不重做业务或绕过这项失败保留。

[真实多 Agent 退出回归](test/isolated/paired-shutdown.test.ts)沿正式 paired／HTTP／SQLite／固定 Model，由主 Agent 在同一普通工具批次创建两个直接子 Agent，在主 Agent 的 `wait_agent_events`、worker 的邮箱等待及 leaf 工具取消收尾处建立准确屏障；旧5秒边界之后保持原 PID 存活且 leaf 未终态，释放后核自然 exit0、冷读所有 Run 已取消且无 planned／dispatching／running 执行，原 Model ledger 不增加。EOF 与本机 POSIX SIGINT／SIGTERM 分别实测；Windows 不用模拟信号代证原生投递。取舍归[正常退出决定](../../.agents/notes/implemented/bug-fix/2026-10-21-paired-graceful-exit.md)。

[startup-diagnostic](src/startup-diagnostic.ts)复用原有界前缀／报告格式的闭合投影，当前只从实际 Store 打开失败生成 `data_unavailable/opening_store`。普通 `data_unavailable` stderr 分类保持，另有不含正文的有限诊断帧；私有 launcher 在原16KiB保留上界内只接受320字符以内的准确闭合帧，拒绝未知 code、stage、字段和旧迁移分类，不转发 stderr、原 Error 或 bootstrap。诊断不改变安全 HTTP 的 unavailable 行为、准入或 child 清理；失败后 `PairedServiceError.startupDiagnostic` 与正常 handle 的只读诊断 getter 均重建同一小对象。`@kite-ai/service/paired` 导出类型与报告 formatter，未增加业务 HTTP 或新的公开入口。报告保 `kite.startup-diagnostic.v1` 形状，未知格式号为 null，固定提示只允许解决条件后明确重试。保存路径／对话框／独占新文件写入归[Native owner](../desktop/docs/input-and-startup.md#原启动诊断保存)。

[诊断 codec](test/startup-diagnostic.test.ts)核未知字段／正文／秘密拒绝与固定报告；原[配对测试](test/isolated/paired.test.ts)增真实默认坏 Store、正式 Native 的 `file_recovery` 准入失败、诊断交接、原文件保持及外部修复后的显式新启动，保原配对／双进程／过大帧／安全 unavailable 断言；原[启动帧](test/isolated/startup-frame.test.ts)与[共用装配](test/isolated/process-service.test.ts)仍分别核帧拒绝与清理所有权。新基线不执行旧数据迁移，不以泛化 Store 错误补造损坏或权限细分类；实际本机结果见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原启动诊断保存与明确重试)。

验证入口：`bun test apps/service/test/isolated/`、`bun run --cwd apps/service typecheck`。测试绑定真实 loopback listener，通过实际 Worker 打开临时 SQLite profile。HTTP schema 是生成 Client 类型与 OpenAPI 的唯一来源；修改 schema owner 后重新生成，不手改生成文件。

双 Service 测试共享同一 profile 和 Session。受控 Model 或权限 barrier 保持 live owner，另一 Service 接纳工作或取消；外部效果 ledger 核对每个 Tool Execution 只执行一次。切换订阅和延迟消费 replay 将断连与执行分开验证。跨宿主取消必须到达原 live AbortSignal；owner Service 关闭后，已接纳工作应在存活 Service 上推进。

这些测试输出实测 HTTP 接纳往返、Worker/SQL 合并读取往返、gate 释放到观察终态，以及 SSE ready 消费/断连耗时，没有分别测量 Worker 排队、SQL 执行或 commit 延迟。barrier 场景证明等待中的 owner，不证明进程冻结、SIGKILL 恢复、长期吞吐或 T113 性能资格。

paired 测试使用真实 Bun child、固定 Model、显式外部效果 ledger 和文件 barrier，验证兼容拒绝时启动写入与业务写入的区别、HTTP 身份、本地 stdout 边界/日志过滤、断连后的执行、一个 child EOF 时另一个 child 继续自身工作、Session owner 交接及重开零重放。POSIX profile-use 锁释放直接通过原生 flock 探测，不代表 Windows 锁资格。合作 fixture 在效果前报告已知取消；意外 adapter 异常仍遵循 Agent `outcome_unknown` 恢复边界，本生命周期测试不声明任意被中断的外部效果都可安全重跑。

执行输出使用 `GET /v1/executions/:id/output`，只调用公开 Runtime 读取 API。`afterSeq` 缺省 `0`，可选 `upperSeq` 固定快照上界；`limit` 为最多 200 的规范正十进制数。序号参数为规范无符号十进制字符串，受 SQLite 有符号 64-bit 范围约束。未来游标拒绝；保留输出和显式丢失区间保留原序号范围。clipped/coalesced 丢失区间无法取得准确字节数时返回 `droppedBytes: null`。读取不派发工作、不追加变更。

有限 P3 Job fixture 是独立构建的公开 Extension，使用无害外部 start/end ledger 和受控 adapter barrier。定向 HTTP 测试覆盖普通 Tool 创建 Job、无 Model Run 的直接 Action、attached/detached 取消、准确 HTTP Command 取消、活动 Action `operations.cancel(OperationRef)`、本地 Service close、进程槽、真实 Workspace OS 锁、不可用资源后端，以及持久输出 keyset/前缀 gap。adapter 终态事件明确确认监督结束；仅观察 EOF 不能证明真实外部进程已停止。测试共用 UnifiedExecution 和真实 SQLite Worker，没有第二个 Service 执行 Loop 或专用 Job RPC。

定向 Job suite 通过 8 项真实 HTTP 测试、77 条断言。直接启动 Action 到达自己的终态回执时，其 detached Job 仍可运行；原 Service 保持 owner，在已确认 Job 终态和交付收尾后，排队的 peer 工作继续推进。这暴露并验证了存储对普通 child Tool（父成功前须收尾）和独立监督 Job 的区别。原生 Shell 进程组、进程死亡/核实和发行/平台资格不属于这些固定 adapter 证据。

通用命令入口还接纳准确 `run.cancel`、`execution.cancel` 与 `session.cancel`，将显式目标和原 expected Store 传给对应公开 Runtime 方法，由宿主填主体并返回持久控制回执；不会替 Execution 请求选择当前活动 Run。draining 期间四种取消仍可用。跨 Service 测试证明：取消普通 Tool 后其 Run 可继续下一 Model Step，detached sibling 仍运行；明确 Run 取消保留 detached 后台工作；`session.cancel` 的 `includeBackground: true` 停止选中旧工作，并阻止已取消旧 Tool 接纳未来 child。后续明确新用户工作仍可用。拒绝的主体/Store 控制不创建命令或持久变更。

[文件字段与校验](src/configuration-document.ts)负责用户与项目输入，用户模型目录映射为稳定运行路由。主文件以 providers、agent、network、ui、searchProviders 分组。skillSources 单独保存技能来源，agent.skills 决定可用范围。内部模型装配结构只用于宿主和运行快照。详见[模型与配置](../../docs/handbook/features/models-and-configuration.md#配置范围)。

[配置解析](src/configuration/resolve-settings.ts)分别接收用户配置源的装配值和资源规则，校验项目文件后计算本次读取的有效配置。Skill 目录、Run 和 MCP 准入复核共用选择规则。只有用户可以显式选入宿主已注册但默认未选的工具，项目只能缩小范围。准入复核重新读取配置，冻结的 Run 绑定和调用时授权仍独立校验。

默认装配通过 `@kite-ai/service/configuration` 导出 `createDefaultProcessConfiguration`。[用户配置源](src/user-configuration.ts)默认只读写 `~/.kite-code/kite-code.jsonc`，完整移除 Profile `config.jsonc` 的运行配置定位、创建和回退。`userConfigurationPath` 仅供可信嵌入宿主和自有测试夹具指定文件，不接受 HTTP、renderer 或 startup JSON 的路径输入。项目 `.kite-code/kite-code.jsonc` 只允许技能来源、资源选择、压缩与审核期限。越权字段拒绝。可信显式 startup 装配和 command 的准确模型选择仍受原验证。坏 JSONC 或不可用凭据仅拒绝相关 Run，bootstrap、History、Query 和取消保持可用；禁用、未知或不支持模型不回退其他 route。宿主追加 Extension 必须保留工厂返回的全局 registrations。

用户配置目录内的普通文件按当前文件工具或 Shell 授权处理。用户设置 API 仍按独立读取集与原意图发布。

默认装配只创建一个用户配置适配器，配置管理与 Skills 目录复用该实例。Provider 保存按本批新增名称一次读取原格式和分配稳定路由，不为每个模型重复读取文件；目标字节 ETag、完整 read-set、凭据存储与最终发布检查保持原顺序。用户文件路径只由[纯路径函数](src/user-configuration-path.ts) `userConfigurationPath(home)` 构造，默认用户源明确传入宿主 homedir，测试必须传入自有 HOME。跨 workspace 的 HOME、路径函数和配对子进程环境通过相对导入 Service 所属的[单一测试辅助](test/fixtures/user-configuration-fixture.ts)提供；源码外 Node 窗口 driver 接收调用方已经算好的同一路径，不引入 Service 测试包。测试辅助不进入产品装配或发行构建。直接指定文件的测试仍显式注入 `userConfigurationPath`，避免测试读取开发者的真实用户配置。

[配置文件解析](src/configuration-document.ts)分别校验用户和项目主文件。[用户配置源](src/user-configuration.ts)将 `providers.<alias>.models.<name>` 投影到内部模型目录。旧 `agent.model`、`agent.modelRoles` 与 `agent.autoApproval` 导致配置校验失败。保留原文件。配置管理和运行绑定沿用稳定的内部 ID。连接协议由提供商及显式 protocol 决定，禁止跨协议回退。设置编辑按原始 ETag 和完整读取集写回声明。命名搜索服务以配置键保存，设置接口只传递不透明的绑定 ID。模型选项支持 temperature、topP、maxOutputTokens、reasoningEffort，活动 Run 冻结已选路由与参数。

默认共享用户配置中的模型 OS 凭据使用原有稳定的 `service:kite-agent/accountNamespace:user-models`，不依赖开发/正式 Session Profile 的身份。主文件只保存 credentialRef。显式自定义配置仍使用当前 Profile 的 vault；MCP 的凭据保持 `profile-<profileAccessKey>` 隔离。装配以 `CredentialStores { models, mcp, profile }` 显式区分用途；MCP 与默认通用凭据 API 指向原 Profile vault，保证既有 MCP 引用可用；凭据写入／撤销请求可显式指定 `credentialOwner: "models"`（手工模型引用、失败发布清理），默认或 `"profile"` 均保持旧 Profile 行为。模型配置、模型运行与模型驱动搜索使用 models。短期错误使用 Profile vault 写入的模型引用不自动回退：若共享 namespace 缺少原 UUID，设置页须显式重新保存密钥（或未来由用户明确授权迁移），不搜索、读取或复制任何 Profile 中的旧值。这样共享凭据撤销后，其他 Profile 不可能在冷启动时通过旧副本重新启用。新写入始终归共享 namespace，模型配置发布前须通过同一 vault 读回核对；撤销亦只操作共享 namespace，并验证删除。公开 DTO 与 Run 快照不携带明文。临时后端只可由可信宿主显式注入。

5 项配置集成测试启动真实 paired Bun Service 和本机 fake compatible stream 端点，验证真实 route/options 优先级、跨文件变更的旧 stream 绑定与不可变持久 SQLite 快照、坏/禁用/未知/不支持配置零 fallback、显式临时凭据的隐私与丢失、下一配置无效时取消原 stream，以及真实注册的同名 Tool 按 kind 拒绝。没有调用付费 Provider 或读取旧用户数据。

配置管理与 Run 解析共用上述用户源和模型 vault。认证 `GET /v1/config/user?storeId=...` 与 workspace 通用配置读取返回准确文件 ETag、脱敏归一化 raw/effective、支持配置 snapshot 与有限错误；项目 raw 可保留历史模型字段，但它们不进入 effective 模型。未知字段与不支持 options 显示占位符，坏 JSONC 保留原字节和 invalid_jsonc。Workspace 路径只来自持久 file URI，请求不能提供路径。

`PATCH /v1/config/{user|workspace}` 继续使用原 command/Store/ETag 和有限 set/remove 操作。用户支持 modelId/models/tools/skills/mcp，项目仅支持非模型项；项目模型 patch 返回 model_settings_user_scope_required。项目 repair 同样拒绝 models/modelId/provider/model/disabledModels/modelOptions 字段，并在取得文件锁、创建备份或发布文件前返回该错误；非模型项的显式修复保持可用。用户模型编辑由私有适配器转回同一用户文件，保留无关注释和未知字段。旧 ETag/冲突 ID 返回 409，不隐式重试。坏 JSONC 不能 patch；显式 repair 仍在原短锁内备份准确坏字节、重核 ETag 后原子发布，备份路径与内容不经 HTTP 返回。

`POST /v1/credentials` 接收 `{commandId,expectedStoreId,secret}`，回执只返回 opaque credential reference 与 persistence。`POST /v1/credentials/{opaqueRef}/revoke` 接收 command/Store 身份，阻止 vault 后续解析。原生后端错误局部失败，没有明文配置 fallback；临时引用随显式注入的后端/进程丢失可用性。revoke 不声明能撤回已解析凭据或已派发请求。

每次管理 mutation 使用 Store 的有限 `host_mutation` journal，与 Session 命令和执行权限分开。当前 Store、宿主主体、kind、准确 scope 和 request digest 必须匹配，同 ID 请求才返回原终态回执。pending 重复请求返回 `mutation_incomplete`，不重复效果。digest 为 canonical semantic body 的 HMAC-SHA256，使用协调目录内生成的私有 profile key，并由短 OS 锁、原子发布和 owner/private-file 检查保护。凭据或配置值不进入 Store 审计 API，只有 digest 与闭合安全 metadata。`GET /v1/host-mutations/{id}?storeId=...` 以调用者原 Store 读取宿主主体的回执；重复参数、隐藏主体与路径参数被闭合 query 拒绝。公开投影保留持久原 `originStoreId`、scope/workspaceId/ifMatch，receipt 只含 ETag 或 opaqueRef/persistence/有限错误，不返回 digest、secret 或任意内部 safeRequest。原 origin 不替换为当前 Store。文件/vault 效果与 SQLite journal 完成是不同事务；接纳/效果之后崩溃可能留下 pending 或 unknown，绝不自动重放。本切片不声明跨介质事务发布或自动恢复。

5 项管理集成测试使用真实 paired Service、SQLite/HTTP、临时配置文件、本机 compatible stream 端点和显式临时 vault，覆盖跨进程原回执、ETag/Store 冲突、注释/未知字段保留、明确坏文件 repair、opaque 凭据回执、真实 Run 查找/撤销，以及受控 pending credential barrier 下零重复效果与其他主体零接管。既有 5 项默认装配测试另覆盖旧 Run 不可变和配置失败隔离。Native Client 的有限 `configuration_management` 端口另验证原意图复制、原 Store 查询、物理已提交 PATCH 断线/坏回执后唯一原 GET、冷读取与零任务执行；Browser 不获得管理写权。普通 JSONC patch 可以保存不可路由的期望配置，并在后续 Run 明确拒绝，不能充当 Settings 默认模型业务约束的完整验证。OS 后端发行资格与完整 W12 客户端管理仍未完成。

W09 二进制内容使用 `GET /v1/sessions/{id}/artifacts/{refId}?storeId=&scopeKind=&scopeId=`。宿主填主体，仅通过 `Runtime.readArtifact` 读取；原 Store、Session、引用和准确 session/execution/message scope 始终是访问依据。额外 path/hash/subject query 拒绝，hash 或文件名不授予访问。响应包含已核实完整字节、header 中实际 media type/size/hash、`Content-Disposition: attachment`、`Cache-Control: no-store` 和 `X-Content-Type-Options: nosniff`。scope 错误、缺引用或 Store 不符局部失败，不关闭 Service；GET 不执行工作、不推进 SSE 游标。

默认进程在打开 SQLite 后明确创建宿主 Artifact store，将中立 port 注入 Runtime；Runtime 在 Store 之前关闭该 port。Windows x64 已有原 HANDLE 的发布及完整读取源码，实际运行资格见[Artifact owner](../../packages/agent/src/artifacts/README.md)；不支持的平台在实际调用时明确 `artifact_platform_unsupported`，其他 Profile 权威失败不吞掉，也不补造 Artifact capability。Query 使用认证宿主主体核实范围引用，不接受 HTTP 自报 subject。

2 项实际集成测试通过 paired child 中的 Core Tool 发布无害字节，验证准确 binary SDK 下载、原 scope、错误 Store/Session/scope、path/hash 注入拒绝、认证、重复读取零效果以及活动 Run/event cursor 不变。另一个真实进行中 GET 在实际 Artifact store 的受控 reader barrier 被取消，原 Model 仍活动；其他 Service 主体拒绝。测试只用临时文件和 SQLite Worker，不读用户内容。维护 GC 和平台发行资格仍未完成。

普通 CLI／TUI／Desktop 的进程宿主以可信 `ordinaryHostTools` 装配日常能力：根 Run 默认选中 `ask_user`、六个 Workspace `files.*` 工具及 `web_fetch`；实际宿主提供 Shell 后端资产时再选中 `shell.execute/launch/read/wait/stop`。缺少后端不会冒充 Shell 可用，也不妨碍仅使用其他能力的对话；显式请求不可用 Shell 仍失败关闭。工具选择不授予权限，实际调用继续检查 Workspace trust、三种权限策略和审批。直接嵌入 `createDefaultProcessConfiguration` 的自定义宿主保持原有限默认，只缺省选入 `ask_user`，自行声明其他工具。

默认全局登记普通 [ask_user leaf](../../packages/agent/src/tools/ask-user/README.md)，根 Run 缺省选择 `ask_user@1`。Run 和只读 Skill catalogue 使用同一 [configuration-defaults.ts](src/configuration-defaults.ts) 及实际宿主默认集合；JSONC 按原 merge-by-id 以 enabled:false 或 remove:true 关闭后续选择，`tools:[]` 不删除默认项。实际 Extension 定义进入版本核对和 selected tool snapshot，未知版本、非空 options 明确拒绝。活动 Run 保留原定义、请求与快照，后来禁用不改绑原卡。[普通进程宿主回归](test/isolated/configuration.test.ts)从只有 Model 的新配置启动，核实际 Provider 工具声明、真实 Workspace 文件内容进入后续请求、无额外审批或项目配置写入，以及后续禁用／移除生效。

该能力只提供信息：准确 builtin.ask-user 的可信 host facts 使用零效果数组与 safeRead，仍核原模式、Workspace trust、allowed identity 和 hardAllowed；请求批准/Auto/Full 都不为提问先发工具审批。Planning 未批准前可提问，答案不产生 permission grant。child 无论继承默认工具或显式角色选择，都从实际 ToolSet 排除 ask_user，实际 capability 同时缺失；compatible SDK 强发该调用在 Model 输出解析时 fail closed，不能冒称 Tool 已执行或曾发 question。[默认实际消费者](test/isolated/ask-user-configuration.test.ts)核三模式、后续真实 Provider 文案、零 grant、禁用与原 Run、版本/options 和两种 child；正常源码外 TUI 资格由 [CLI](../cli/README.md#tui-普通问题步骤)维护，临时 vault 不代 OS 资格。

[消息契约](src/http/schema/conversation-records.ts)保留异步回答的 `interaction.answer` 身份，按[输入事务](../../packages/agent/src/storage/sqlite/inputs/README.md)提供可选的只读 `answerDeliveryKind`。原始保存回执同时表明此次引导所指的轮次或普通续答。见[两种协议下的投递与中断测试](test/isolated/session-model-protocol.test.ts)。

默认全局登记 `@kite-ai/agent/files` 的 6 个 `files.*` Tool，每 Run 装配针对实际持久 Workspace root 选择这组定义，以及普通 version-1 `skills.load`/`skills.search`。`effective.tools` 选择准确 ID；禁用项不在目录，未知 ID 拒绝新 Run，明确选择的 builtin version 必须匹配实际注册版本（`files.read@3`）。非空 Tool/Skill `options` 当前不支持，局部失败，不显示为未实际应用的 effective 设置。可信额外 Tool ID 只能经宿主 `knownToolIds` 提供，Runtime 仍核真实注册。配置不能提供 root、权限、Tool 实现或 capability grant。

显式配置的 Skills 使用 `{id,path,enabled?,digest?}` 位置：相对路径限于选中 Workspace，绝对路径必须位于该 Workspace 或选中 profile 已有的 `skills` root。路径越界和重复物理位置局部不可用。用户安装目录按[同源知识目录](#同源-skill-知识目录)接入。可选 digest 固定 Skill 字节。

模型目录的角色见[同源 Skill 知识目录](#同源-skill-知识目录)。成功读取后，`skills.load` 的正文和 `read_file` 返回的资料进入后继请求。准确 source ID 与实际正文/资源字节 hash 绑定每次真实 Model execution。capture 刷新实际文件，不能用原 mtime/size 隐藏后续相关变更。Skill 工具描述要求先等待成功结果、读取指导，再规划依赖工具调用，不将依赖命令与该知识加载同批发送；这只是模型指导，不代替来源新鲜度检查，也不自动重放已退休调用。脚本加载只读文本，不执行脚本；缺 required capability 显示局部不可用，明确请求失败，不补造已安装能力。

默认 Run 的完整来源请求接入 `captureBatch`：项目来源按全部原定义/输入核实际目标，Skill catalogue及已加载正文仅在该检查点复用；下一检查点重新捕获。所选 MCP 来源继续对每个原请求执行现有 scope/read-set 核验。总唯一 source和冲突摘要门禁保持，不能按 Tool 名丢弃不同文件输入。[默认长任务](test/isolated/long-run-sources.test.ts)经正式 paired 装配、公开 Client和 compatible SDK 完成同 Run 的 257 次不同 Files读取，完整原指令进入 18 次实际请求，两次冷历史读取零重放；[公开长历史接续](test/isolated/long-run-resume.test.ts)另核 4096 次原效果后恢复同一 Run。两项证据不替代 installed客户端、真实 Provider或平台资格。

宿主只为 `skills.load` 登记知识读取回执。派发核当前能力、用户输入与授权，读取阶段核所选 Skill 的规范身份、固定摘要及声明路径。本轮已绑定的项目 Skill 即使未配置固定版本，也要与首次核实的版本一致。原位置被替换后，加载该项返回 `skill_version_changed`。已核实的历史回执继续按原来源使用，独立读取不受影响。[混合批次回归](test/isolated/skill-context-compression.test.ts)核对成功读取、未知技能拒绝与独立文件操作。

[Workspace 装配](src/assembly.ts)在向项目来源选择 Files 目标时先核路径是否位于原根目录；越界目标只保留根说明捕获，由原 Files 边界返回普通拒绝结果，让同一 Run 的模型继续解释。该筛选不授予外部文件权限，也不吞掉必需根说明或内部目录的读取失败。[回归](test/isolated/assembly-file-denial.test.ts)核实际拒绝、下一 Model、无外部正文／说明、跨盘路径和坏根说明仍失败关闭。

公开 `run.start/input.follow_up.selectedSkills` 是最多 256 个非空名称或配置 ID，每项最多 128 字符。原数组随 Command 保存并进入请求摘要；省略使用该次配置目录，显式 `[]` 选择零项。同 ID 改选择或混用省略与空数组产生冲突。默认装配明确支持 `run_skill_selection`；固定模型或未声明支持的自定义 resolver 不能静默忽略选择。私有 startup 不再接受该字段。每 Run 只由 Service 读取配置，使用同一验证过的 canonical catalogue 唯一匹配，name/ID 命中同项去重，未知或歧义在 vault.resolve/Provider 前以原 Command 持久拒绝。它只缩小实际 Skill catalogue、按需 lookup、source 和保存的配置快照，不发现路径、不新增 Tool、trusted root 或 capability。后续公开 Run 可明确换选择，原配置/来源保持原事实。[assembly 反例](test/isolated/assembly.test.ts)与[实际 CLI argv](../cli/test/isolated/host-skills.test.ts)验证别名、歧义、完整正文、两个 Run 快照和无信任零效果。

根和 child 的 Service 快照在同一顶层保存 `skillSelection:{requested,resolvedIds}`，其中 `requested:null` 表示公开原请求省略，`resolvedIds` 是该轮实际可用目录 ID。child 保留父请求事实，但只按父实际 ID 限制当前可信目录，不重新解释名称；父 marker 损坏或所选项失效时明确失败。Runtime 提供原执行链上最近的真实父 Run，runless Job 也不得退回全目录。确实没有祖先 Run 的可信 Action 调用仍按明确角色和当前配置装配。公开 follow-up 是独立选择；空闲 child 续轮继承当前父 Run 的可信 Skill 选择，原 Run 冷恢复及原 report 保留各自封存绑定。冷读取原请求、Run 和来源不启动 Provider。 选择身份及备选方案见[单次 Skill 选择决定](../../.agents/notes/implemented/architecture/2026-10-02-per-run-skill-selection.md)。

`createDefaultProcessConfiguration` 接受可信宿主 `permissions`、`knownToolIds` 和 `allowedToolCapabilities`。Skill 依赖核对使用宿主允许能力与选中 Tool ID 的交集，Skill metadata 或 Workspace 配置不能扩大它。非 Run host binding 只描述实际已注册的 Planning/MCP Action 与静态能力，Model 按每 Run 实际身份授权；当前持久模式装配见下文。每个保存的 snapshot 中 `actualCapabilities` 记录实际 Tool/extension 版本、发现的 Skill 版本、宿主依赖能力事实和独立 digest，不替代普通 Tool 授权。

resolver 返回每 Run 的 `extensions`、`sources` 与 `dispose`。项目来源针对实际 File Tool 的可信相对目标，读取从 root 到目标的 `AGENTS.md`/`CLAUDE.md`。Runtime 冻结选中定义，并在关闭 Workspace 文件 handle 前为后台操作保留 binding lease；后续配置不能替换活动 Run 的定义或快照。Files 保留其实际 FD/path/hash 身份、POSIX/no-follow 和外部编辑 CAS 约束；大正文通过原 scope Artifact 和通用 Model 正文交接，范围以 [Files owner](../../packages/agent/src/tools/files/README.md)和[Model 正文 owner](../../packages/agent/src/model-body/README.md)为准，不声明 Windows 资格完成。

默认全局 [Files checkpoint 配置](src/file-checkpoint-configuration.ts) 唯一登记 `builtin.files@1` 和三个 Files Tool（图片工具由独立装配补入），Run resolver 只选择这组定义，不重复注册。纯 metadata factory 不解析 Runtime 或打开文件；实际 scope 从当前 Store/Session/Workspace 的可信事实取得 canonical root，每次独立关闭 FD。捕获固定原 Run 已封存的 `contextSelectionId`，逐项核实际 Tool→成功 Model decisionSource、完整 sealed Model input/hash、原 Command/subject 与完整消费 User 的准确 source IDs/正文。nullable Execution delivery selection 不替代原 Run pin，后来 User 不成为旧 Tool trigger。

同一装配支持三种权限模式下的普通外部 `write_file`／`edit_file`，不增工具版本；请求批准先人批，Auto 先自动审核，Full 按有效权限直接执行。权限 refinement 接收 Agent 本次已读取并校验的 policy 隔离副本，普通与 Planning 链均透传，Service 不另读根偏好决定外写。执行与描述优先匹配当前 Plan 和准确输入文件，再走通用外部文件与原外部只读适配；私有例外不被通用外部能力接管。普通工作区写入和编辑由 Files 在默认 Auto 下对会话实际执行根做原生元数据核验。核验通过时由共享策略仅对本方标记免审，继续核工作区信任、所选工具、Planning、父子交集与最终派发。显式注入的策略或审核配置保留其合同。外部适配独立核最终证明的所有权限叶及目标 revision，保留 trust、父子／计划／工具集合和宿主策略限制；可安全编辑的外部读提供 baseline，外部变化不进入 Workspace checkpoint。当前源码与确定性边界见[适配器](../../packages/agent/src/tools/full-access-files.ts)、[权限 owner](../../packages/agent/src/permissions/README.md)及[默认 Service 回归](test/isolated/full-external-files.test.ts)，真实模型结果单独记录。

[普通外部文件编辑授权回归](test/isolated/external-file-approval.test.ts)验证后续范围限于原会话及准确文件位置：Store 冷重开后可复用，换文件、换会话或撤销后重新审批，读取仍独立审批。该验证不使用实际模型。

2026-12-07，macOS arm64／Bun 1.4.4，`450fc5391` 加本次差量。[Files 与描述路由回归](test/isolated/full-external-files.test.ts)同批108项通过，覆盖工作区相对与绝对路径、父目录新建、文件基线冲突、保护边界和外部审核。另以[工作树恢复回归](test/isolated/worktree-read-recovery.test.ts)核实际工作树上的零审核写入，冷恢复仍按原执行根继续，退出返回原工作区。审核端使用受控本地响应。

默认 Files 不按 Node-API 模块或加载器目录拒绝读写。Windows 普通工作区读取的快速核验和实际文件操作都在持有根与祖先原生句柄期间，用 `node:fs` 的 `lstat` 复核会话执行根身份。原生卷标识与 File ID 继续用于原生文件身份和编辑基线。 [真实 Service 验证](test/isolated/files-native-boundary.test.ts)

当前selected history按实际selection/upper完整分页；8192 Messages、64MiB累计来源证明、8MiB单页超限明确拒绝。历史capture verification改由私有`readOriginalRunSelection`从actual Run/Command pin读取当时选择，再按原trigger上界读取完整历史；当前point资格另核current selection。同Session保全Messages但换ID不会误拒旧点，排除trigger仍unavailable。已发布compression逐层核完整input/output/origin，前缀仅定位候选，真实User碰撞不被排除。生成摘要指令只按唯一准确 `sourceIds=[compressionId]` 及 user 身份从完整原输入定位；项目／Runtime 尾部来源不冒充该指令，不假设它位于最后，也不移除其他真实 User 或碰撞正文。restore逐项核原Source、Artifact EOF/hash/size及真实postbaseline；v2 journal/effect ledger保实际新inode或确认missing，v1只读不回填。默认full仍独立人类Ask，不继承原Tool/旧Store授权；原ID/cold只读原journal/carrier。

[默认 Files](src/file-checkpoint-configuration.ts) 根据当前执行根区分工作区和外部路径，不设目录黑名单。工作区文件的读写及恢复仍核对根身份、文件基线与版本。外部文件通过同一权限系统判断。Profile 里的普通文件不继承附件或计划的特殊范围。[工作区及恢复回归](test/isolated/file-checkpoint-runtime-assets.test.ts)与[外部文件回归](test/isolated/full-external-files.test.ts)覆盖这些行为。完整恢复合同归 [Files owner](../../packages/agent/src/business/file-checkpoints/README.md)。

私有 startup 的 `runtimeProtection` 由可信启动器提供。[运行时校验器](src/runtime-assets.ts)核对候选清单、构建标识、入口和可执行文件。Service 独立持有制品使用权，只有实际资源关闭后才释放，关闭失败仍保留原使用权。该机制不决定 Agent 的目录访问权限。[终端候选](../../tests/isolated/unified-agent/terminal-runtime-protection.test.ts)、[单文件部署](../../tests/isolated/unified-agent/single-file-runtime-protection.test.ts)和[桌面候选](../../tests/isolated/unified-agent/native-runtime-protection.test.ts)分别验证运行文件读取、缺少原基线的覆盖失败及实际资源生命周期。

开发入口与打包入口使用相同的文件授权方式。用户配置、Profile、协调目录、浏览器和实际运行依赖均不作为目录拒绝条件。应用启动和冷恢复仍独立验证制品身份。

macOS 的 Electron 桌面专用[内层清单](src/runtime-assets.ts)接受 arm64 和 x64，外层、内层和执行进程的架构必须一致。旧版 Bun 桌面专用清单仍只接受 arm64。

完整 Native 的 `native.candidate` proof 由 [Native verifier](src/native-runtime-assets.ts)独立核两层完整资产；只接受已核 inner 清单里的 `service` 或 `daemon`，均固定已核的 Native build 与 outer digest，当前候选还核对实际 Electron Node 身份。共享 Daemon 沿同一 assembler 独立持两 root SH，启动 CLI 退出不释放其使用权，实际资源确认关闭后才释放。[校验正反例](test/isolated/native-runtime-assets.test.ts)核两种服务入口及 CLI/错误 runtime/build/proof 拒绝；[实际安装 stdin](../../tests/isolated/unified-agent/native-stdin.test.ts)核 source-free Native Daemon、真实 pipe 问题及 stop/status absent 后卸载。当前证据限本机 macOS arm64，不覆盖 Daemon 冷重启、其他平台或正式发布者身份。

6 项定向测试包含真实独立 discovery 文件及 4 项 paired Service/SQLite/本机 compatible 端点场景：权限 barrier 中指令变化阻止旧文件写入并触发新的实际 Model 决策；Skill 正文/资源按需进入来源且不执行脚本；依赖与未知 Tool 选择局部失败；禁用 File Tool 只影响下一 Run，已准入等待 Run 保持原 binding 和快照。既有配置/vault 测试仍属于 owner 验证。

默认 MCP 有两种可信来源。已有 programmatic `createDefaultProcessConfiguration({mcp})` 固定 Server 与合格 `transportPort` 保持独立；新增 [mcp-source-configuration.ts](src/mcp-source-configuration.ts) 从主配置同目录的全局 `mcp.json` 和实际 canonical Workspace 的 `.kite-code/mcp.json` 捕获原始条目，复用唯一全局 `builtin.mcp` lifecycle。原始 URL、command/args/env、认证材料和 unknown 字段只留在 host 私人来源，普通 Run/Job/Model 与 Query 只有安全 ID、名称、来源身份、版本、摘要和准入事实。项目同名 disabled、坏项、pending 或 rejected 仍遮蔽用户项。JSONC `agent.mcp` 按名称或来源限定引用选择；所有层均省略时选择已准入的有效来源，显式解析为空则选择零项，不能用选择动作批准来源。错误可选源不阻止无关 Files/Model；无合格 transport 的已选择静态 Server 仍在 Provider 前拒绝。

[来源结果](src/mcp-source-result.ts)与[条目修改结果](src/mcp-source-entry-mutations.ts)在核对原执行、完整结果摘要及原 HostMutation 后，复用 [MCP 的未派发拒绝证明](../../packages/agent/src/mcp/README.md#强制重连持久发布与原事实)，使用原 Store 的派发与拒绝事实区分失败和未知，不依赖公开英文说明。已派发、缺证明或未知结果保持未知；adapter 自己拥有的完整 binding／receipt codec 与原取消证明继续独立校验，不能用相同错误码补造未执行事实。[来源结果回归](test/isolated/mcp-source-result.test.ts)和[条目修改回归](test/isolated/mcp-source-entry-mutations.test.ts)覆盖真实拒绝与伪同码反例。

配置位置的专用只读展示由 [mcp-management.ts](src/mcp-management.ts) 的 `mcp.server.locations` v1 Query 提供，输入 `{}`。它复用 `sources()` 与 `readMcpSelection()`，返回同一真实 Store／Session／canonical Workspace 身份和完整 `readSet`，逐项附原 `serverId`／`configDigest` 及固定配置路径：用户目录 `~/.kite-code/mcp.json`、Workspace `.kite-code/mcp.json`。只有该路径的 canonical digest 与当前注册来源的 `pathDigest` 相等才返回路径；程序注册或无法核实位置返回 `null`。该有限路径展示不公开 URL、command、args、env、认证材料或文件正文，不读取任意客户端路径，不连接、读取凭据、调用 Model 或创建工作。它不进入选择 Action 的 canonical 输入、CAS 或权限依据。

当前连接状态与已知能力数量由 [Agent MCP lifecycle](../../packages/agent/src/mcp/README.md#普通-server-选择与-live-工具目录刷新) 的只读 `mcp.server.status` Query 负责，Service 只装配现有 Extension。CLI Host 完整分页读取 `mcp.catalogue` 并严格核 scope／游标／重复记录；后续页失败不发布部分 live 集合。详情把真实已核状态、工具数量、配置位置和未读取资源／提示词数量的明确未知分别显示，不为展示自动调用远端 list、OAuth 或连接。实际来源、代次检查归 Agent owner，客户端展示和取消入口归 [TUI 手册](../../docs/handbook/clients/tui/guides/mcp-and-skills.md)。[Service 管理测试](test/isolated/mcp-management.test.ts)保同 scope／readSet、程序注册无物理路径与零额外 I/O；[CLI Host 测试](../cli/test/isolated/tui-mcp-host.test.ts)核完整分页、错误页／错误来源／取消不发布部分集合，以及当前真实来源位置与 foreign scope 拒绝。

Process assembler 把 source factory 绑定到真实 Runtime，macOS／Windows stdio使用已构建的公开 guardian `.js`。没有源码 `.ts` 或安装机编译fallback。独立尚未绑定 Runtime 的工厂没有 raw source authority；其 source selection 为明确空项，不能伪造文件观察。冷重建要使用真实原 Store/Session/Workspace；原来源 snapshot 不等时在 Model vault lookup 前拒绝。实际目录根采用 canonical realpath/devino，保留 macOS `/var` 祖先别名兼容，仍拒绝 Workspace 目录本身的 symlink。

同一 child Session 的显式追发使用 `input.follow_up`，来源继承通过 Store 已验证承载执行／前驱关系的 `RunRecord.carrierExecutionId` 定位原 Job；不能假设每轮都是首次 `child.start` 或从用户字符串猜 ID。父子 Session／Workspace／root work、冻结配置、来源摘要和 read-set 校验继续执行。[默认子来源回归](test/isolated/mcp-source-default-child.test.ts)同时核直接子 Agent 的首次、追发、独立连接审批、拒绝、漂移和冷读取；[真实模型入口](../../tests/e2e/live/model/README.md#全工具真实模型)另以同一 Agent 两轮实际结果证明默认装配可继续工作。

同一正式 assembler 现按实际平台选包内 Windows stdio guardian，Source approval、原 SQL Job／parent input／capture digest、最后准入与 wire freshness 不另建路径。Windows executable 只收绝对 `.exe`＋原 argv；当前 `.cmd`／`.bat` 明确拒绝，无 COMSPEC／PATH fallback。原 Job／HANDLE／FILETIME、实际 guardian reap 与 observation close 的 v3 归[Agent MCP owner](../../packages/agent/src/mcp/README.md#windows-stdio-所属-job)，不借 Shell 权限或旧 Host carrier。本机[完整封装默认链](test/isolated/mcp-source-packaged-default.test.ts)核资产进入清单、实际默认来源／Tool／准确取消和 cold 原 Command／Execution／完整输出零 Provider／RPC；Windows 原生分支及 installed 维护／版本链仍待验，不将本机邻接计为资格。

[来源选择](src/mcp-sources/create-selection.ts)对已选服务封存实际声明、传输、来源和批准及凭据记录的摘要。[运行时解析](src/mcp-sources/create-resolver.ts)按目标复核，显示名称只取自已选来源。父子分别检查真实归属及权限，新委派只沿用仍有效的交集。冷恢复保留原选择和身份，缺少逐项证据的旧运行继续比较原读集。见[并发连接](test/isolated/mcp-parallel-connect.test.ts)、[子任务握手](test/isolated/mcp-source-delegated.test.ts)和[续派](test/isolated/child-followup-current-binding.test.ts)。

普通 `mcp.sources.list@1` 提供冻结原 Run 安全目录与完整分页，`builtin.mcp.sources/mcp.sources` Query 读取当前安全目录，二者均不连接或查询 vault。来源批准和凭据绑定分别通过普通 Action、原 question accepted decision 与 HostMutation 保存；它们不替代 Workspace trust 或 Tool grant。`mcp.connect` 创建真实 `mcp.source.connection@1` Job，连接 Tool、Job、远端 Tool 各自授权。Job input 只有原 Store、safe server/config/capture digest、原 parent Execution/input digest、operation key 和 bootstrap ID。源/变量/批准/credential binding 在实际 vault/DNS、HTTP request 或 guardian spawn 前复核；拒绝、取消与无法确认 handle 停止保持准确原事实。HTTP loopback 只在可信测试选项中开放，stdio 资格及公共制品仍按实际日志记录。

`search_tools` 以 `source` 类型取得的成功模型结果由原 owner 纯呈现为 `items[].server_id`、`connected` 和 `next_cursor`，与后续连接／搜索的准确参数同名；工具搜索可用 `server_name` 匹配唯一的 `name`，优先原名，再尝试忽略大小写，始终与 `server_id` 互斥。来源查询支持 `source=plugin`，按受管插件身份先筛选后分页。单独传名称列出该服务工具，可加 `query` 过滤或用 `limit` 限制条数。静态注册使用注册 ID 作为服务名。解析只使用当前步骤已选来源，连接和授权仍绑定稳定 ID。原 ToolResult 保留 `id`，Query 保留 `id/nextAfterId`，来源目录本身不触发连接、vault 读取或权限豁免。[来源配置回归](test/isolated/mcp-source-configuration.test.ts)核原目录、下一模型字段及实际连接身份。

HTTP 来源支持 none、由真实原 question 绑定且尚未过期/撤销的 opaque Bearer，以及下文的 owned OAuth。raw 配置的 vaultRef 本身不授读取资格；四个认证 Action、已有材料恢复和续期按[认证边界](../../docs/active/mcp-authentication.md)执行，来源文件不能提供任意 header 或旧 policy 权威。child 的默认 resolver 使用实际父 Execution/Run/Session/Command 与 Workspace 派生有限来源，保留原 raw/transport/metadata/read-set，激活时核实际 carrier、child configuration、root work、主体和祖先链；每个 child connect、source Job 与远端 Tool 继续独立授权，父 grant 不复用。角色包装必须匹配真实 role/version，不能把任意 JSON 当父来源。来源漂移、未连接父 schema 或不能核实原范围时局部拒绝；公开 child 冷恢复资格仍按原范围核验。旧全局 home 不属于新来源。

真正无父 Run 的 Action/Tool 桥只派生空 MCP 目录，保留 `servers:[]`、`serverIds:[]`、`readSet:null`。供后代使用的 `parentRunId:null` 血缘必须核真实无 Run 祖先链、原 Action/Command、准备摘要、输入、Store/Session/主体/root work，以及实际 child-start、carrier 和封存 manifest；校验后只把空观察绑定到真实 child scope，不生成源 read-set。下一层仍验证整条血缘。省略实际存在的父 Run 仅保原不可继承的空观察；篡改身份或将非空服务器/read-set 放进 nullRun 证明均不能取得来源、连接或凭据能力。具体边界由[派生来源](test/isolated/mcp-source-delegated.test.ts)和[Skill 后代](test/isolated/skill-selection.test.ts)的真实 Store/SDK 路径核验。

普通有父 Run 的显式空选择同样保存准确血缘，自己的 read-set 保持 null。空后代只校验持久父子链与封存 manifest，不因父层存在 raw read-set 就取得源资格或依赖后来父文件的字节；非空选择仍走原 raw/read-set 派生和撤权验证。原空选择回归保持一次父连接、零 child 连接与零效果，并在破坏父可选来源字节后验证空孙派生；内部 `inheritance` 以实际父记录和完整快照摘要证明，不能把“有血缘”当成“有源授权”。

[默认原始来源测试](test/isolated/mcp-source-default-configuration.test.ts)核对匿名 HTTP 从目录到调用的全过程。工作区模式下一次同意覆盖原连接 Tool 及其同源 Job，业务工具单独审批。Auto 对普通调用做独立审核，最终发送须人批，明文凭据外发在本地拒绝。测试也核对远端注解不扩权、快照与 Job 输入脱敏、冷恢复和空选择。[源码树外默认 stdio 制品](test/isolated/mcp-source-packaged-default.test.ts)独立 1/47：无 configure、原 profile/home、实际 guardian/server、一次效果、公开脱敏、准确取消两个所属 PID 与冷查询零 RPC。[派生来源](test/isolated/mcp-source-delegated.test.ts)和[默认 child 实际链](test/isolated/mcp-source-default-child.test.ts)分别核来源派生与主 Agent／直接子 Agent 的真实执行、独立审批、原载荷/schema 和来源漂移。工作区模式下，一次远端效果对应的审批卡数随来源和用户选择变化。带自定义请求头的父子独立连接保留五张，匿名 HTTP 各自连接需三张，可信宿主确认隔离且用户选择“允许后续执行”后需两张。该选择仅及原活动连接，同一根会话后续新建的直接子任务也可使用。远端返回会话标识或 Cookie、授权被清除或另行唤醒子任务时，不再借用根连接。更早的多层执行结果只属于当时范围，不作为当前允许下一层委派的依据。该组合不证明公开 child 冷 resume、OAuth/renewal、OS vault 或正式三平台资格。

[实际冷后显式新连接](test/isolated/mcp-cold-reconnect.test.ts)使用公开 process/default configuration 工厂、源码外 Host 与已验证 candidate，同一 Profile/Store 正常关闭后重开。新 Action 和 connection Job 分别取得新的原 Ask 卡，才发生初始化、目录发现及下一安全 Step 的新 schema Tool；warm/cold 各一次真实效果。冷 bootstrap 后原历史 GET 窗口零 POST/Model/credential/socket/RPC；原 key 和 refresh 局部拒绝，旧 record/operation ref 不附上新目录。批准等待期间仅改变 source 原字节，真实 Job 在 socket 前拒绝，效果保持。当前单例1项65断言、固定10s业务/30s阶段/180s测试通过；stage 超时收束、网络关闭与证据发布的清理控制经源码审查，异常分支未实际注入。资格只覆盖本机 macOS/Bun、auth:none、可信 pinned loopback、fixture 独立 Ask 和正常 paired 关闭；不代表管理 UI 重连、OAuth/vault、SIGKILL/Task reconcile、Windows 或安装资格。实际原 IDs、冻结 SHA 与全部历史日志见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#冷后显式新-mcp-连接的公共链)。

[configuration.ts](src/configuration.ts) 还导出可信同步 `McpHostFactory({profile,credentialVault})`。`options.mcp` 可以保持原配置对象，也可使用该 factory；默认装配先建立唯一 vault，再调用 factory 一次，MCP broker 与配置/凭据 manager 共用同一 vault。factory 收到冻结的选中 profile，凭据引用在宿主侧解析，不复制凭据后端、不从 JSONC 取得 URL、reference 或 Authorization header 权威。JSONC 仍只选择宿主已登记的 server 与准确 digest/version；这个入口不自动连接 transport，不使配置内容产生权限，也不声明完整 OAuth 流程或 OS 凭据资格完成。

[默认 MCP 凭据测试](test/isolated/default-mcp-credentials.test.ts) 的 2 项测试、35 条断言证明默认 factory 的 profile/vault 交接、共享凭据管理、真实本机 RPC 与下一 Model 的准确 remote 目录、等待批准时零 secret/socket，以及查找期间撤销凭据阻止迟到 remote 请求；受影响的 5 文件组合通过 21 项测试、256 条断言。这些计数来自对应实际回归，不合并成全库或平台资格；没有调用付费 Provider 或用户 keychain。

配置解析与每次 Step reader 不进行网络/进程 I/O。普通 `mcp.connect` Tool/Action 创建持久 detached connection Job，仅已派发 `start` 打开 transport 并发现 tools。下一安全 Model checkpoint 取得已缓存的附加 remote Extension、准确 schema/version、静态选中 Files/Skills/business Tool，以及非秘密 selected-server/config-digest/cache 事实，不复制全局 Extension。Ask 分别授权 connect（`external`）、connection Job（`network` 或 `process`）和各 remote Tool（`unknown`，不能从 annotations 得到 safeRead）。缓存目录 Query 零 Model/RPC，不从历史恢复推断重连。factory 生命周期覆盖进程/已知 Job，不随单 Run Files disposer 结束；准确 Session 后台取消停止其已知连接，另一 Session 保持 live。Core/Job 关闭监督所属 transport 事实，保留 unknown 停止结果。

四个静态 `mcp.resources.list/read`、`mcp.prompts.list/get` Tool/同名 Action 走同一普通持久执行面，metadata/allowed 表按每项准确 kind/ID/version 登记为 external、safeRead=false。Run 派发按原 frozen server/config 选择核准；非 Run Action 从实际 Session/Workspace 读取当前 trusted selection，并独立授权。JSONC 不能提供 URI/name 权限、transport、认证或执行代码。所有调用须绑定原 connectionKey/configDigest/generation；read/get 再绑定真实成功的 list Execution 与 canonical descriptor digest。固定原 live client、完整低信任正文/Artifact 和未知事实保留规则由 [MCP owner](../../packages/agent/src/mcp/README.md)负责。只读 Query `mcp.resources`、`mcp.prompts` 在冷打开时返回原缓存与 live=false，不连接或恢复历史。正常 process 的原 scoped ArtifactStore 支持完整大正文，缺该能力局部报告 unknown。

[资源/提示默认装配测试](test/isolated/mcp-resources-prompts.test.ts)使用真实 fixed compatible SDK、SQLite/ArtifactStore、pinned loopback HTTP 和 owned macOS stdio guardian，验证四项普通 Model Tool、普通 Action、独立 deny/持久 Ask、原目录/参数、scope/version 拒绝、完整 Prompt 低信任来源、冷查询零 I/O 与 wire 前后取消。不是付费 Provider、真实 OAuth、用户 keychain、完整 server 管理或跨平台资格。

[planning-configuration.ts](src/planning-configuration.ts) 验证原 Command 中已知、唯一 version-1 builtin.planning envelope，单次计划仅接受 `{mode:"plan"}`。Skill Workflow 输入及执行已移除，原 Command/body/digest 不改写；坏/重复/未知输入在 vault 与 Provider 前拒绝。单次 Plan 在实际 Run initializer 建立不可变 plan.required，从实际 assembly safe-read 定义封存准确版本。Planning owner 将准确业务 gate 与当前权限组合；计划答案不含权限模式、不生成执行方式上界，Full 不能跳过计划人答。单纯模式切换不替换原业务卡或已提交答案，真实 Tool/Job 仍核最新权限、信任、父子能力和最终 control read-set。Auto 的 reviewer 只处理工具权限，不批准计划。

当前子 Agent 冷恢复由 Core 在核准原 Store、child Session、carrier Execution 与 root work 后，把冻结的 `originalRun` 元数据传给 Host resolver，绑定原计划 Run；恢复不重复 initializer，也不以当前 active Run 猜测原身份。Run 内可信工具行为目录只登记本轮实际 Tool 及其内部 Job；runless FileRestore Action 的执行前确认保留在全局目录，不能混入普通父子 Run。

默认宿主把显式 `/plan` 的交互完成规则封存在该 Run 的 Planning 记录。只进行问答或可信只读分析时允许结束。开始处理方案或尝试实施后继续核原条件，但不会由 Planning 再发完成纠正请求。程序化 `requirePlan` 仍使用严格策略。 [单次计划回归](test/isolated/per-run-planning-configuration.test.ts)

批准记录为原 Run-specific immutable proof。子任务/嵌套 runless Job 的业务门禁核实际 parent chain/root work 和原父 Run；必要条件仍在最终原 record/control CAS 重核。下一 Run 不借用旧批准。源请求公共类型不新增 guessed Run 字段；实际 active approved Run 的贡献只提供信息，不授权限。完整大计划封存为原 review Execution Artifact，原 accepted request/hash/UTF8/plan digest/proof/seal revision 由 [Planning owner](../../packages/agent/src/business/planning/README.md)负责核对；丢失或变化不继续批准。

[per-Run 默认测试](test/isolated/per-run-planning-configuration.test.ts)和[真实 parent/child 测试](test/isolated/per-run-planning-child.test.ts)覆盖实际 Service/SQLite/SDK/固定 Provider、Full 预批准零写/Job/child、只读分析、选定方式与当前权限交集、真实步骤回执/完成、same-Session next Run 拒借及冷策略变化前零 vault；最终 child 派发前仅增原 parent head revision 保 JSON 的外部 SQL 漂移也拒绝零写。Planning leaf/Artifact 与相关业务三文件现为 50 项/454 断言；Task 默认报告与规划相关九文件现为 48 项/747 断言。TUI 文件/Plan 相关十九文件 119/1063 保留四个真实 80×24 单次入口/排队/草稿/约143KB完整计划/回答丢回执窗口；客户端强杀后的普通 Work/Planning intent 和正式旧入口/平台资格继续验证。

真实 parent/child fixture 的独立人工审批／untrusted 场景中，`wait_agent_events` 可因原 child 等待交互而正常早返回，不能以父 Command 结束证明子写入完成。原父下一 Model 在真实 `planExecution` 后、取得唯一 Model 槽前等待准确原 Run→Task→child Job 的 Command 终态；保持原批准存活，原 child 人工审批和当前 mode／trust 交集继续实际派发。原五例、全部断言、4 秒 Task wait 和整例预算保持，完整文件 5pass／52expects；准确失败和未筛选默认范围归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11默认-task-完整回归的父子时序)。

[mcp-management.ts](src/mcp-management.ts) 提供独立普通扩展 `builtin.mcp.management@1`。默认工厂即使没有注册 Server，也注册闭合空输入 Query `mcp.servers`；它根据实际 Store/Session/Workspace 身份读取安全 registry、当前 selection 和六字段 read-set，零连接/vault/Model。普通 Action `mcp.server.select@1` 只选择可信 registry 已准入的 Server，独立核真实 Execution/Command/主体，沿原 config HostMutation 保存一次，原目标锁内复核两来源、explicit/registry 和 canonical Workspace。注释和 unknown 字段保留；文件已发布但 SQLite 回执未落定时保原 mutation pending/unknown，只查询原 ID，不重做。该 manager 不能注册原始 URL/command/env/auth；原始来源由上文独立 factory 私人读取。

`mcp.catalogue.refresh@1` 是独立普通 Tool/Action，只能刷新准确原 live connection Execution/key/configDigest/generation，不能冷连接或 lazy start。每个 RPC 前复核原 client/scope/signal；原连接记录不可变，刷新事实绑定实际 refresh Execution。新目录在下一安全 Step 生效，旧 capture 失效、历史 Query 保原事实；停止后替换连接不能把新目录写到旧引用。runless refresh 和 resources/prompts 均先核实际 Session 当前 selected-server 范围，再委托显式宽权限。管理/刷新与相邻资源/提示最终 15 文件 76/957 的本机资格见[实施进度](../../docs/plans/unified-agent-refactor-v1-progress.md)和[管理测试](test/isolated/mcp-management.test.ts)，不证明 OAuth 或默认原始源已完成。

会话、用户设置、应用目录与百炼搜索统一使用 MCP 2026-07-28。连接先执行 `server/discover`，仅接受当前版本和合法结果。要求旧协议远端任务的工具不能派发，保留明确失败记录。见[任务拒绝回归](test/isolated/mcp-tasks.test.ts)和[凭据边界测试](test/isolated/mcp-credentials.test.ts)。

[默认 MCP 选择](src/mcp-configuration.ts)每个新 Run 重新捕获已选来源，各步从当前发布取得连接状态。原步骤恢复和子任务仍受原作用域约束。不预载完整来源目录。[来源提示](src/mcp-sources/discovery.ts)对普通用户消息按名称边界匹配当步已选服务，最多附上 8 个服务的名称和连接状态作为用户数据，并指明使用 `search_tools` 的 `tool` 类型按服务名查找工具。显式引用只附上指定插件的已选来源及 ID。两者都不触发连接或授权。即使首轮已有连接，也不预载全部远端工具。受管插件身份按工作区安装记录与已选服务 ID 的交集标记，`source: plugin` 不会搜索普通 MCP 来源。新会话不再公开 `connect_mcp_server`。单一来源或指定准确来源的搜索遇到未连接服务时，Runtime 沿用已选的 `mcp.connect` 和独立 Job 准入，连接成功后直接返回本次查询结果。多个候选来源不自动批量连接。模型通过 `search_tools` 发现工具，在后续请求中按当前函数声明直接调用。只有读取资源和获取提示词使用 `call_tool`。资源与提示词按类型进入原有的目录、读取和获取操作，名称参数必须携带对应的原始引用。目录刷新保留在宿主管理路径。Core 仅解析到当步发布的实际远端工具，沿原工具与 Job 核验权限，重建历史时还原固定入口的调用形式。

[MCP 配置测试](test/isolated/mcp-configuration.test.ts)使用实际默认配置、SQLite/Core、本机 compatible/MCP HTTP 端点，验证网络前 Job 派发、搜索结果中的准确远端 schema 与单次 RPC、独立 Ask 卡、缓存 Query 零写入/Model/效果、Session 隔离及无效/不可用选项局部失败。注入 localhost port 仅取得测试资格。独立导出的 [HTTP port](src/mcp-http-port.ts)有本机 socket/DNS candidate/pinning/proxy/redirect 证据；[Agent stdio port](../../packages/agent/src/mcp/README.md)由默认来源固定原 Profile coordination，选择独立 macOS launchd coalition 与打包 broker／guardian 后端，拥有转组／orphan后代的停止证据。两者都要求原 Job 可信准入，不能从 JSONC 取得。真实 TLS、完整 credential broker/OAuth、MCP tasks 和跨平台发行资格仍未完成。resolver 不预连接或启动 raw stdio。

[默认原始来源测试](test/isolated/mcp-source-default-configuration.test.ts)新增真实 macOS stdio 完整失败恢复：首次 server/discover 返回原协议失败，SQL 原 Job 保存准确 broker/server reap、guardian absent 与 coalition 全树停止／registration removed；公共原 connection Query 核 frozen config 与原 parent 后返回 failed，零新增 RPC。用户独立新 connect 与 Job Ask 后，正式 snapshot/page/descriptor reader 核完整名称和 schema、hash/EOF，再由下一真实 SDK Model 的独立 Tool Ask 产生一次 `tools/call`。原完整文件4项／80断言、Service types与Biome通过；原HTTP三例、全部原断言与预算保持。fixture 的 ArtifactStore 仅为该 stdio 全文场景沿实际 process 装配提供，close直接等待Service／Runtime，不吞清理错误。这份新测试未新增关闭后逐PID／Job收据资格；取消、正常退出和源码外正式窗口复用仍适用的原证据，完整回归、真实红及平台限制归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-失败建立与完整连接恢复)。

W08 追加输入使用原命令入口：`input.steer` 显式携带 `content`、`targetRunId`、`contextSelectionId`；`input.follow_up` 显式携带 `content`、`afterRunId`（可为 null）、`contextSelectionId` 和可选 `modelId`。两者要求固定 `expectedStoreId` 与原 `commandId`，只允许 root Session，主体由宿主提供。202 返回原 accepted 命令，应用结果须查原命令的 `input_applied` 回执，不能把接收视为新消息或 Run 已产生。精确取消尚未应用的输入不会产生消息或新 Run；取消原 Run 保留独立 follow-up 意图。Store、目标和上下文不匹配返回有限错误，不重选当前目标。

`GET /v1/sessions/{id}/inputs?storeId=&kind=&targetRunId=&afterSeq=&limit=` 是纯只读、最多 200 条的待应用输入 keyset 页面，包含原内容、目标、context 及命令投影，不执行消费，不公开主体或 owner。`seq`、`nextAfterSeq`、`snapshotCursor` 均保持十进制字符串。消息投影保留 `originCommandId`、`contextSelectionId`、`inputKind` 和 `sourceIds`。非空白正文及引用评论按 UTF-8 合计不超过 1 MiB，规范引用原文和定位信息仅占传输容量；默认命令 HTTP frame 为 8 MiB，以容纳最坏 JSON 转义与固定 envelope，显式宿主 `maxBodyBytes` 仍生效。

[真实 Core/HTTP 输入测试](../../tests/isolated/unified-agent/client-inputs.test.ts) 在 macOS/Bun、临时 SQLite Worker 和固定模型下通过五项测试：12 条 steer 无隐式八条限制、旧模型请求不改写、旧 Tool 零派发且消息配对完整、独立 follow-up 与精准取消、Store/目标/context 拒绝零事实、真实 child 的直接输入拒绝，以及完整 1 MiB 内容的转义 frame。它证明当前公共协议及同 Loop 消费；正式客户端交互展示、后续 context selection 切换和跨平台发布资格另有负责验证，不能由本测试推出。

R10 公共上下文使用 `GET /v1/sessions/{id}/context?storeId=&contextSelectionId=&afterSeq=&upperSeq=&messageLimit=&afterSourceId=&sourceLimit=&byteLimit=`。读取固定 selection/high-water，消息和结果来源分别返回 keyset 游标；每页最多 200 条消息、100 个来源、8 MiB 内容预算。来源只投影原 Store/Session/selection/execution/revision、inclusion 与结果，不公开 owner 或主体权威，不推进 SSE。公共 Execution 可选投影 `originStoreId`；当前 Core 恒提供，缺失的客户端只能显示 unavailable，不能推断为当前 Store。历史消息 GET 不受选择删除影响。

`POST /v1/sessions/{id}/context/select` 精确使用 `{expectedStoreId,commandId,expectedContextSelectionId,boundary:{messageId,seq}|null}` 做 root 空闲 CAS；整组 live/planned/unknown execution 阻止选择，不回滚文件或执行效果。`POST /v1/sessions/{id}/results/{executionId}/include` 使用同一 Store/命令/selection 加准确 `resultRevision`，只把已有结果显式纳入上下文，不启动 Run 或重放 Tool/Job。原 suppressed delivery 不改为 pending；活动 Run 返回 `input_busy`。主体仅由宿主填入，内部 `consumeJobResult` 没有 HTTP 入口。closing 时两种 mutation 均拒绝，纯读取保持独立。

[公共上下文集成测试](../../tests/isolated/unified-agent/client-context.test.ts) 使用真实 Service、SQLite Worker、固定 Model 与普通 Action/Job 证明空闲选择、原回执幂等、分页、历史不删除、活 Job 拒绝选择、终态结果被 rewind 抑制后明确 include，以及错误身份/revision/context 的局部拒绝。实际新模型请求排除 rewind 前旧消息，按准确 source ID 纳入显式结果并保存原 Store/execution/revision/inclusion；held Model 期间新的 include 返回 input_busy，零命令、零 Job 重放。合法 1 MiB 追加输入的最坏转义正文在 8 MiB context 页与实际新 Model 中完整保留，较小显式预算准确报超限。活动 Run 中显式 include 的 steer 整合不在本切片。

macOS 桌面端在配对 Service 初始化 Shell 时[静态查找安装位置](src/desktop-tool-paths.ts)，不启动登录 Shell。沿用[命令解析器](../../packages/agent/src/permissions/shell-command-policy.ts)区分顶层声明与条件、函数和命令替换。仅接受当前用户所有、其他用户不可写的常规配置文件。同时含系统和自定义目录的 PATH 保留原相对次序。仅有系统目录时按配置补充前置路径。Bash 按优先级选择启动文件，首个文件为空也不读取低优先级文件。可使用静态绝对目录变量展开 PATH，只有已核对的安装位置变量才会额外导出。继续补充可解析的用户目录、系统管理的 /etc/paths、/etc/paths.d 和默认搜索位置。只声明安装根时，也会[检查实际启动文件](src/macos-tool-directories.ts)。只认安装根和直接子目录内带有执行权限的常规文件，跳过扫描到的链接、未选版本及任何用户可写的目录和程序。两端共享[安装根筛选与同名冲突规则](src/tool-directory-selection.ts)。发现失败或超过 1.5 秒时使用已有环境。静态结果只进入 Shell 启动配置，不修改 Service 进程环境。见[非执行测试](test/isolated/desktop-tool-paths.test.ts)。

[安装位置识别](../../packages/agent/src/platform/runtime.ts)只决定哪些目录可以用来补充工具路径。未被选作安装位置的变量仍可继承，变量本身不授予文件访问权限。

macOS 下，[进程服务](src/process-service.ts)将随 Kite 分发的运行文件和目录登记为 `bundledRuntime`，供启动身份验证和依赖加载使用，目录写入取决于本次 Shell 授权。自定义保护和只读配置单独传递，即使路径重合也会阻止[原生恢复](../../packages/agent/src/execution-runtime/README.md)。

Service 的权限职责限于 HTTP 接口与主体/Store/Session 身份校验、当前控制事实读取和可信能力装配。三策略分类、已知 builtin effects（含 Task 与 MCP source/auth 固定分类）、计划权限交集、明确文件恢复审批规则由 Agent 权限模块实现；Shell 的输入解释、命令摘要、危险拒绝与最终 scope 读取也由同一模块负责。宿主只注入当前模式/trust/revision、真实已注册能力和 transport 可用性、平台资产路径及环境，Core 保留审核/人工接纳及最终派发事务。

默认权限规则位于 [Agent 独立权限模块](../../packages/agent/src/permissions/README.md)，通过 `@kite-ai/agent/permissions` 装配：`createPermissionPolicy({readPolicy,describeCapability})` 返回 Core 的 `Permissions`。每次调用读取宿主当前策略 `{mode:accept_edits|auto|full,workspaceTrust,revision,allowed}` 与真实已注册 capability 的 kind/definition/version/revision/effects/hardAllowed/safeRead；Tool 描述或远端文本不是能力依据。策略与能力语义的稳定摘要共同成为 approval policy revision，即使宿主忘记增加显式 revision，实际 trust/模式/allowlist/能力变化也使旧批准失效。构造及 import 不执行 I/O。

Model 必须有准确 kind 的允许项，不给同名 Tool 授权。所有非 Model 操作先核对当前 Workspace trust、准确注册版本、allowlist 与硬可用性，失败不会生成可扩大该边界的人工卡。请求批准允许可信 Workspace 内的 read/edit；正式 Shell 使用 Workspace 可写且无网络的默认范围，外部写入或联网请求分别取得准确单次审批。Full 跳过普通逐项风险审批，但不跳过这些硬约束或取消；不确定 effect 仍由真实宿主执行能力限制。所有审批的最终参数、执行身份和重新校验由现有 Core Interaction/UnifiedExecution 负责。

默认 Auto 在可信注册与实时范围均满足时直接执行。Shell 的实际进程在 Job 处核对范围。普通外部文件、远端 MCP 调用等已接入的风险操作与危险 Shell Job 通过[独立审核请求](../../packages/agent/src/execution/shell-review.ts)核对授权。[审核绑定](src/configuration/shared.ts)在初始装配与后续刷新时保留本轮已选的搜索和生图服务。仅提供适配器类型与本地识别的数据类别，账户和连接摘要留在本地核对。

[真实权限测试](../../packages/agent/test/isolated/permissions/policy.test.ts) 用临时 SQLite Worker、同 Core Loop 和固定 Model 验证：准确单次批准与原命令重复零重放；等待中 trust/allowlist/注册可用性/模式变化后的旧批准零 Tool 效果；可信 read/edit 与 Full 普通风险跳过；同名 Model/Tool 隔离；Full 硬约束和版本拒绝；未装配 Core reviewer 时 Auto 准确人工回退；默认 SDK reviewer 的真实证据见下段。有限无 I/O 校验另验证 capability 数量和取消，不以策略真值表代替派发证据。

`createDefaultProcessConfiguration({profile,permissions?,permissionPolicy?:{readPolicy},...})` 为每个新 Run 返回其实际 `permissions`，并通过 `permissionManagement(runtime)` 绑定真实 Runtime。可信 `permissions` 注入保留额外硬拒绝和明确人工要求，`permissionPolicy.readPolicy` 保留能力与信任上限；两者均不能替换所属根 Session 当前 applied 模式和最终派发的准确 `controlReads`。每次派发与审批接纳前重读当前事实，新用户/尚无模式记录的 Session 默认 Auto，Workspace 缺持久确认时未信任；仍允许本 Run 准确 kind/model ID/version 的实际 Model，Tool 不会通过单次审批越过 trust。直接测试宿主尚未绑定 Runtime 时保持 Auto/untrusted 的安全只读默认。权限模式、trust 或 allowlist 不能从 JSONC、MCP 描述或 Skill 元数据生成。

默认工厂通过 `createPermissionManagement({allowModeChanges:true})` 保留运行中的根模式控制，即使注入策略使其余管理操作 `writable:false`，原 `permission.mode` HTTP 入口仍可写；trust 和清除 grants 继续由原宿主边界限制。`host-status` 显示真实持久 mode/default，不再因存在注入策略而清空；无法完整解释的注入 trust 上限继续显示 unavailable。原工厂自身管理器与真实 HTTP 的[配置回归](test/isolated/permission-configuration.test.ts)验证待批切 Full、最终派发前收紧及 Full 不绕过硬拒绝／强制人工；没有另建可写管理器代替被测入口。

`describeCapability` 由当次真实 assembly 产生：选中的 builtin Files read/view_images 和 Skill load/resource 是 safe read；Files write/edit 是 Workspace write；真实注册但未识别的其他能力是 unknown，缺实际注册则拒绝。准确版本来自当次定义，配置不能改写它。Shell 仅在下文可信宿主显式选择的执行资格与真实 guardian 下注册；MCP 仅在上文明确 programmatic lifecycle/port 配置下注册。模型 Files 目录只保留 read/write/edit 与单独装配的 view_images；list/glob/search 已退役，底层内部文件查询 API 的保留不代表模型有对应工具。

旧 Run 保留原 manifest/definitions 与文件绑定，单纯禁用后续 Tool 配置不等于全局撤权；当前 mode/trust/allowlist 的变化仍会在派发前生效。新 Run 重读配置并封存新目录。默认每次授权允许集合包含实际已选中的静态能力和纯缓存 MCP 动态 Tool Job 目录，不为未注册定义补授权；读取该集合不打开连接。非 Run Action 根据原 Execution/Command 取得准确 Store、Session 与宿主主体，再读取同一控制事实，不采用当前 UI 选择或全局猜测。

[默认权限配置测试](test/isolated/permission-configuration.test.ts) 使用实际默认 resolver、SDK、Service HTTP、SQLite Worker、安全文件 leaf 和本机兼容 Model 端点。可信工作区的普通 Files 写入在三种模式下均直接执行。切换到 Auto 后，尚未派发的外部写入继续使用原审核。未信任 Workspace 仍拒绝且零派发；显式注入任务审核器的拒绝和宿主独立确认、待批切换模式与撤信任仍沿原合同。另核旧 manifest 与当前撤权区别、新 Run 目录变化、最终授权后的 trust CAS、HTTP 模式收紧、可信 Permissions 上限以及错误 builtin version 在 Provider I/O 前拒绝。早期与 default configuration 和 assembly HTTP 的组合记录为 12 项测试、105 条断言通过；当前三策略消费者的原完整回归见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11shell-三策略与旧模式退役)；未调用付费模型、用户 keychain 或旧数据。历史记录：2026-10-30 macOS／Bun 1.4.2 当时工作树，[默认 Auto 测试](test/isolated/auto-configuration.test.ts)6 项、86 断言通过：单模型槽、完整 task、新旧 SDK route、system 指引实际传入 SDK、单次批准、有效 ask_user 原卡回退、Provider/闭合输出失败交回下一 Model且无卡／零文件效果、真实拒绝以及撤权/取消；默认权限配置完整文件 11 项、150 断言通过。测试使用受控本地 Model 端点，按正式 main 装配真实 ArtifactStore，避免把缺内容能力的人工回退误判为 reviewer 成功，不替代真实模型语义或客户端体验验收。会话 same_command 与原 epoch 清除已接入下述授权目录；正式入口切换仍按完整客户端资格核对。

[单轮计划回归](test/isolated/per-run-planning-configuration.test.ts)核对三种模式均等待用户批准计划。该场景在计划获批前没有工具审核，获批后 Auto 模式仅为实际文件写入发起一次 `authorization.check`，检查请求和派发回执绑定同一写入执行。

默认进程装配唯一全局 `@kite-ai/agent/planning` 业务 Extension，其目录、空闲 Action 与只读 Query 不依赖前台 Run。JSONC `tools` 只选择实际注册的 planning Tool ID 和支持版本，不授予权限或 requirements。可信 `PlanningOptions` 仅提供 `requirePlan` 与 `completionGuidance`；原专用 validation、waiver 和允许执行模式配置不再存在。Service 不再注册 `planning.read`，恢复冻结目录时也不再补入该工具。旧配置应删除此 ID，历史回执仍可读取。write/update/review 保留真实记录效果，并由 owner 的可信分类提供权限元数据。显式宿主 Permissions 的独立硬拒绝与人工条件继续生效。空闲 Action 仍以 `kind:job`、`builtin.planning/<action>` 和准确版本，读取当前根模式、信任及实际能力；不靠目录可见取得权限。每个新 Run 封存实际非秘密 option/definition 与 Planning policy，未登记 `plan.required` 的普通 Run 不因写计划自动增加实施审批；显式 review 先登记原 Run 门禁，再请求人答。[Planning 默认配置测试](test/isolated/planning-configuration.test.ts)用本机 compatible 端点与 SQLite/Core，验证首次 Provider 请求前初始化、准确用户 plan review、真实私有文件 receipt 完成 progress、无额外 Model/Run 的空闲 Action/Query、错误版本在 Provider I/O 前拒绝。这证明默认装配与便携业务路径，不等于正式 UI、外部 validator 或平台发行资格。

默认 Task 角色为 `general／explore`；[task-configuration](src/task-configuration.ts)令省略或显式 `general` 等价，模型 schema 只列这两个值，不接受旧名别称。`general` 继承父选中集合但不暴露根专属创建、邮箱等待与 `ask_user`；`explore` 按 [Task owner](../../packages/agent/src/extensions/task/README.md#身份权限和预设)的准确绑定收缩，并提供消息、Shell 停止、执行证据和网页能力，仍与父工具及当前权限相交。准确内置 `task.events@1` 仅在主 Agent 模型目录及调用入口开放；子 Agent 发送成功后直接继续工作或结束，缺少父级决定时交回完整待决事实，不另等收件确认。内部静态注册不授予子模型调用资格。默认共享工作区，无 fork 参数和新增任务模板；可信宿主自定义注册及 Skills 继承策略保持。MCP 另按[登记的只读边界](src/mcp-read-bindings.ts)限制探索角色。

[子任务权限](src/child-permissions.ts)从[初始及切换工作树后的 Run](src/configuration/create-run-binding.ts)取得可信角色标记，保留父级当前策略与控制版本。续作核原只读绑定，缺失或矛盾时停止。外部文件和图片沿用文件适配器对实际目标的判定，链接别名不能改变只读角色上限。子任务 Full Shell 不继承原生执行，`explore` 只允许具有受限执行器和准确命令摘要的只读查询。受管网页另核授权，原任务内的准确续作只在原已批准内容及目标一致时免除工作区重复审批。见[子任务边界](test/isolated/child-permissions.test.ts)、[会话审批](test/isolated/agent-mail-permissions.test.ts)及[受管网页](test/isolated/explore-control-tools.test.ts)。

默认角色和可选预设由 [createTaskConfiguration](src/task-configuration.ts)生成当前工具 schema。原 Run 精确恢复的 Service 快照校验由 [readServiceRecoverySnapshot](src/configuration/shared.ts)共享；空闲 child 续作通过 Runtime 已核实的 `followUpSessionId` 选择当前执行根，不传入历史恢复配置。原身份、当前授权和冻结来源的核验按新执行／精确恢复分别执行。

2026-11-06，`c9ecdd2c7` 阶段的 Windows x64／Bun1.4.4 普通 `desktop:dev` 使用现有本机 `gpt-6-luna/low`，在隔离验收 Workspace 完成发送、父等待、完成及子详情观察；父 Run `efa8f820-69d6-4573-85ec-931a85273127` 32秒 completed，child Run `bb38f816-657f-49d8-997b-fddb02fccb4e` 11秒 completed，真实记录只有一次成功 `task.message`，原入队 JSON 不变，零 child events，父两次 events 成功。先前父 Run `75728293-6030-4369-bc8c-fe0c19040f25` 在开发源码热更新时以 service_shutdown 取消；对应 child 已完成发送，该轮不算完整通过。live idle-question 两个脚本已按新流程更新但未整套重跑，旧30秒报告不代表新流程资格；该实机记录也不代证删除兼容分支后的回归、其他平台或安装发布。

[child-configuration](src/child-configuration.ts)区分稳定 Agent 的空闲续作与原 Run 精确恢复。Runtime 核原 carrier、Store、父子／根关系后提供可信宿主输入；空闲续作使用当前父 Run、角色、模型、执行根及实际权限，保留原任务只读上限，撤销工具或 MCP 来源不再授予，新轮不与旧配置摘要强制相等。新 Run 的工具和原生检索目录使用本轮首次派发 anchor，不以原会话目录替代当前能力；历史消息和系统来源保持原身份。原 Run 恢复仍必须重建封存原配置、执行身份和来源并核当前授权，不能换配置重做未知效果。[新轮回归](test/isolated/child-followup-current-binding.test.ts)与[原 Run 恢复准备回归](test/isolated/child-followup-exact-recovery.test.ts)分别验证配置变化与权限收窄、同身份复用，以及真实冷存储的原 Run 准备拒绝；后者不代表完整组恢复已验证。

当前默认只有 `general/explore`。`general` 保留工作树创建及通知路径指导，`explore` 的准确 `git.worktree@1` 绑定仅允许 list；实际授权入口在 Full 下也拒绝其 create/remove。子 Agent 发送消息后不等待确认，缺路径时交回待决结果，由父明确续作原协作者。不提供升级前旧角色目录、旧 Task factory 或旧工具声明的兼容重建，原 Model／工具／权限／Source 核验继续严格执行；已完成历史保持原身份、正文和结果，不清库、不改写。会话后续新消息按当前配置开始新 Run，不因此获得旧执行的恢复资格。

`4e9024f6f` 整合时，Windows x64／Bun1.4.4 的 [Worktree 权限](test/isolated/git-worktree-permissions.test.ts)当前目录3项／15断言通过，macOS 原生10项跳过。[原业务授权回归](../../packages/agent/test/isolated/execution/worktree-authorization.test.ts)先因无盘符路径在接纳前失败，惰性夹具改用平台绝对路径后8项／42断言通过，审批数量、原 owner、防篡改、撤销和期限断言未变。该记录是删除旧执行兼容前的实验事实，不作为当前回归资格；未重跑付费模型或取得 Windows 工作树原生／安装资格，原 macOS 样本不外推为新 general 流程通过。

当前协作者明确 follow-up 时，新 MCP 选择由真实新父 Run／Execution 独立派生；配置比较只排除顶层 `inheritance` 因果字段，server、scope、scopeDigest、selection、readSet 仍严格相等。实际 Source 及派发沿 [MCP source](src/mcp-source-configuration.ts)核完整持久 lineage、主体、Store、工作区和原 carrier，冷恢复原轮继续比较原 lineage。[MCP 子配置回归](test/isolated/mcp-source-default-child.test.ts)核当前续作、来源漂移和冷态配置边界。

2026-11-06，Windows x64／Bun1.4.4，删除子 Agent 历史兼容后的当前工作树运行 `bun test --parallel=1 --max-concurrency=1 apps/service/test/isolated/current-child-resume.test.ts`，1项／24断言通过。[夹具](test/fixtures/current-child-resume.ts)使用当前默认 Service 动态装配与真实 SQLite，仅在原配置解析后替换固定 ModelAdapter；实际 SIGKILL 后通过当前 HTTP／SDK 恢复原执行组。原 general child、已完成 Model、待执行 files.write 与审批卡身份保持，批准前无文件，答原卡后 attempt1／base:null 的唯一调用生成准确 Unicode 文件，原 Model input 不重放。Core 的[当前冷恢复](../../packages/agent/test/isolated/recovery/child-message-resume.test.ts)四例另核原审批、唯一效果及 description／schema／snapshot 漂移拒绝。

同轮默认角色／Task装配／权限分类18项／215断言、只读指导／探索控制／单层委派／便携 Worktree 权限15项／437断言通过，后组 macOS 原生10项跳过；MCP 当前子续作及 deny／drift／cold 选例2项／38断言通过。Worktree 配置、惰性授权及通知故障三文件13项／166断言通过，原生1项跳过；协作、当前 child binding、问题闭环与并行冷恢复亦通过。未重跑付费模型或普通客户端窗口，当前定向断言不代替其他平台原生及安装资格。

首次 child 和空闲 follow-up 按当前模型绑定选择 effort：明确配置的子角色模型保留自身 preset，默认角色继承当前父 Run 的已绑定模型 preset。原 child 冷恢复保持原封存配置，根普通配置或带可信原根 Run 身份的恢复才按相应根 command 处理临时 effort。新 child 目录排除 `ask_user`，原恢复分支也不会补授予它。此前历史回归记录：[模型选择回归](test/isolated/run-model-selection.test.ts)新增两个真实 loopback HTTP 场景，核父 `low`、子 preset 缺省／`high` 的原 Session 两轮成功、实际 wire、原工具与配置 digest 保持；连同原根临时 effort 恢复和首次 spawn 的定向4例通过，无准备阶段 Provider 重跑。

2026-11-06，`c9ecdd2c7` 实施阶段、子等待工具移除前，Windows x64／Bun 1.4.4、当时工作树的普通 `desktop:dev`、隔离验收 Workspace、development Profile 实际观察了创建、工具过程、子结果接管和跨父轮续作。首次续作出现 `preparation_failed`，原诊断为 `recovery_configuration_changed`：真实父轮临时 effort 为 `low`，原 general 子配置的 effort 缺省，旧恢复分支错误覆写成父值。修复后经 Sourcewatch Service 重载，旧失败历史保留；12:16:49 的父轮复用原 general Session `461029dc-c218-43ef-bd9e-3aa667977c0f`，至12:17:08正常交付。原子 Session 保持两轮 completed，第二轮仅一次 `files.read` 和两次 Model，没有新写入、Shell 或下一层 child；没有把第一轮的成功记录重当新结果。

同一早期阶段12:17:57 的 `cancel-probe` 省略 preset，实际绑定 `agent/general@1`；子先发送 `cancel-ready`，父子分别在 `wait_agent_events` 等待时通过普通 UI 停止。父 Run `0c789fc9-c731-4c3d-842c-8414a912a2e3` 与 child Session `5881d8b0-c858-435c-aec1-11acecaa3684` 的原 Run 均为 cancelled／`cancel_requested`，约27秒记录接管，未显示成功回复或重复旧结果。该 child 只有消息和事件等待，没有文件／Shell 效果；停止后输入可用。12:19:25 继续正常输入，约3秒返回 `acceptance-restored`，没有工具调用。这些观察只证明当时具体 Desktop 流程及中间状态，不作为当前无子等待工具或删除历史兼容后的验收，也不取得其他客户端、模型或完整发布资格。

此前`c9ecdd2c7`实施阶段的模型选择整文件保留过一项既有失败：旧`a remote effort rejection remains a failed model request without fallback or a second request`断言HTTP400只发一次，实际沿现行最多五次重连合同共发六次；当时以只读内存loader装载原`8e350f99…`测试及相关HEAD源码也复现Expected1／Received6。2026-11-07核对桌面模型／档位发送时，按现行[重连合同](../../docs/handbook/features/execution.md)更新该测试为首请求加五次重连，并逐次断言仍使用原DeepSeek路由、模型名和high，不降档、不换模型；Runtime策略未变。整文件11项通过，四提供商的36组请求另核六档及旧值、原ModelInput与配置冻结；未验证真实公网模型是否接受这些档位。

`c9ecdd2c7` 实施阶段的既有 Run／Step／child 绑定、协作者续作、普通与执行组冷恢复六文件93项／1561断言通过；Windows 普通沙箱曾导致恢复夹具超时或缺效果，原 HEAD 同环境复现，沿原命令取得必要宿主权限后，两个恢复整文件53项／976断言及清理均通过，没有修改时限或断言。当时最终全仓类型检查6354文件／9项目、8个 workspace 构建、API／Agent 边界、测试归属和文档检查通过，这些不冒充本轮清理后的验证。[source-free 默认委派测试](test/isolated/task-packaged-default.test.ts)仍在 `buildTerminalBundle` 的原 Windows Artifact ACL 准备阶段报 `artifact_scope_denied`，取得宿主权限后仍复现，尚未进入角色／协作执行；该编译发行入口的协作资格未取得，不能由源码客户端样本或普通构建通过替代。

默认 Service 支持可信宿主通过 `createDefaultProcessConfiguration({child:[{id,version,modelId?,toolIds?}]})` 声明有限 child 配置，入口见 [child-configuration.ts](src/child-configuration.ts)。该声明不来自 JSONC，也不是业务 AgentType 或权限模式。静态注册只有闭合 `{content:string,name?:string}` 输入 schema、准确角色 id/version 和不可执行、无 I/O 的占位 Model；只有首次建立新 carrier 时，Core 提供实际原父 Execution/Run/Session/Command、Workspace 和取消信号，再由共享默认 resolver 重读同一根目录用户配置与 Workspace 的非模型配置。显式角色 `modelId` 或原父 Run 封存的 `modelId` 固定路由选择身份，当前用户 `models` 只解析该已知身份的 compatible SDK 配置与凭据引用；坏配置、缺失/禁用模型、未知 Tool 或角色均局部失败，不发现 Profile 配置或回退另一 Provider。

子配置的工具上限来自 Core 提供的冻结 `parentTools`，逐项绑定原父调用当前步骤实际注册的 id、version 与 extension owner；初始 Run 配置不能代替连接后取得的能力。Service 只选择当前已注册且未禁用的准确定义。MCP 子任务仍独立建立连接、取得自己的 schema，再由 Core 比较父子完整定义（含 description、schema 与 resources）；工具名或父连接不能转移执行权限。只读角色仍拒绝未知远端能力。

普通协作只允许主 Agent 创建直接子 Agent。Core 按真实子 Session 从默认及显式子角色的模型目录去除准确内置创建工具，Host 的新建受理入口再拒绝下一层；工具注册不授予创建权限，静态配置、自定义工具和三种审批模式不改变该限制。同一次执行先查原回执，直接协作者的消息、观察、停止及续作继续走原管理合同。验证归[单层 Service 回归](test/isolated/child-single-level.test.ts)与[Core 回归](../../packages/agent/test/isolated/child/single-level.test.ts)，职责取舍归[单层委派决定](../../.agents/notes/implemented/bug-fix/2026-11-05-single-level-agent-delegation.md)。

[child-configuration](src/child-configuration.ts)在返回配置后进行最终模型／工具校验及取消复核；若校验失败且 disposer 也失败，以现有 `ConfigurationPreparationCleanupError` 保留原校验原因、清理原因和准确配置资源，交回 Runtime 原清理所有权机制。不能让清理普通异常覆盖原原因后冒充普通准备拒绝。[实际 producer 回归](test/isolated/child-configuration-cleanup.test.ts)核真实资源存活、关闭拒绝、取消和清理成功路径，原 Task 回执仍保明确未受理与未知的区别。

真正无父 Run 的可信 Action/Tool 桥仍沿相同父子权限交集。全局默认集合只登记宿主实际声明的准确 child carrier id/version，以及角色明确指定的 Model id/version；没有父模型可继承时，角色缺少 `modelId` 继续拒绝。共享 child resolver 先验证有效 SDK 绑定、真实目录、原父工具上限和封存 manifest，再建立 child Run。能力描述与普通每 Run 装配共用，保守 unknown carrier 仍受当前信任与审批约束；登记不授予额外 Tool、未知角色或任意配置模型。[Skill selection 原整文件](test/isolated/skill-selection.test.ts)同时核无父 Run 的后代目录和超出真实父目录零 Provider，不能用 fixture 的两个回调许可代替 child/Model 权限。

每个新 carrier 重新封存实际 Workspace 文件工具／Skills的选择、来源与纯 Step 模块，冻结准确 Model route/options、目录版本和非秘密快照。默认assembly复用已经正式注册的Files，只保选择及版本事实，不再打开无人消费的第二Workspace目录owner；不提供externalFiles的standalone装配仍创建并拥有真实Files。显式 `toolIds` 限制当次已启用选择及未来 Step 可见 Tools；Core 进一步核实普通 child Tools/Jobs 的定义版本、schema、namespace 与实际父 Step 集合，并对准确调用形成父子权限交集。角色模型提供准确 `kind:model` 描述；carrier 独立提供 `kind:job agent/<id>@<version>` 元数据，实际默认能力分类由 Agent 提供，custom 角色的未知效果继续保守。它们继续要求当前 programmatic policy 的准确 allowlist、trust 与必要 Ask，不复用 Model 或同名 Tool 的批准，不能从 JSONC 扩大权限。活动 child 保持原 SDK binding，即使后续配置更换 route；来源正文变化仍在下一安全 Model checkpoint 更新，旧等待调用不得硬派发。carrier实际取得的资源disposer由Core binding lease管理，child和父Run完成之后仍有detached Job时继续持有，最后已监督终态后才释放；各实际文件资源owner保持自身清理职责。原 operation key/Command 查回已有持久引用，不重新解析配置、不重建 child 或恢复冷历史执行。

[test/isolated/child-configuration.test.ts](test/isolated/child-configuration.test.ts) 使用实际本机 compatible HTTP 端点、临时 SQLite、单 Model 槽、真实 Workspace 文件与受控许可/Job barrier，验证旧 child route、新 carrier Workspace 配置覆盖、source freshness、准确角色版本、父权限拒绝零文件效果、独立 carrier Job Ask 与 Model-only/trust 拒绝、可选 modelId 继承原父身份、失败前零 child Session/Provider、warm 重试、真实 Store 冷重开查回以及后台 Job 延迟释放绑定。未调用付费模型或用户凭据。此切片只交付可信默认装配，不声明产品 `task` Tool、满容量立即失败、期限、追加邮箱、正式客户端入口或跨平台资格已完成。

默认子 Agent 使用父轮实际生效的模型预设和推理档位。主轮接受引导或在恢复后准备新请求时，Service 重新绑定模型、搜索和审核，默认子角色按实际父级选中工具核对继承。通用子 Agent 在无法核实继承搜索时仍可使用其余已授权工具。显式角色绑定与已受理派发继续按其原配置和权限核验。[模型切换回归](test/isolated/run-model-selection.test.ts) · [搜索绑定回归](test/isolated/web-search-native-binding.test.ts) · [恢复回归](test/isolated/run-resume.test.ts)

默认协作由可信 child 声明和 `builtin.task` 装配。主 Agent 的新模型目录包含 `spawn_agent`、`follow_up_agent`、`send_agent_message`、`interrupt_agent`、`list_agents`。Service 隐藏新轮的 `task.events`，并为可派发子 Agent 的轮次封存 `agentCompletionWake: after_parent_turn` 与 `agentCompletionBatchStatus: true`。原父轮活动时可直接接纳合格结果。主会话空闲时，报告等待本批直属派发与已验证续作关联的派发结算，经[当前授权与待处理用户输入检查](../../packages/agent/src/storage/README.md#统一消息接收)后由合格报告开启一次技术续轮。恢复要求当前批次状态及同批续轮策略。公开目标绑定直接协作者，新增轮次独立归属其派发标识。完整 child 配置、权限、来源和接纳语义由原执行记录负责。

[默认配置测试](test/isolated/task-configuration.test.ts)使用真实 compatible SDK、SQLite、Workspace Files 与单 Model 槽，验证新模型目录和完成通知、稳定 Agent 与职责来源、独立 carrier Ask、父策略拒绝零 child Provider、原 Command 重试零效果、角色版本与旧记录保持。内置创建和空闲续作不经过子任务槽，可信宿主的受控预约及模型和工具资源各有独立准入。新子任务不设固定总时限。已保存的期限、取消和未知结果仍按原执行记录处理。[直接派发回归](../../packages/agent/test/isolated/business/task/collaboration-immediate-dispatch.test.ts)核实同批第四个子 Agent 可启动。Mailbox completion 来自持久事实，历史等待不消费结果，真实人类输入继续走原普通 Command 与 steer/follow-up 安全边界。

[默认权限装配](src/permission-configuration.ts)提供有限 `afterTurn` 策略，按原委派角色、当前 policy/trust 和持久控制读核对续轮资格。子任务的进展和问题只投递到邮箱。主会话空闲时，合格的同批终态可开启一次通知轮，暂不能续轮的结果由后继活动父轮接收。宿主显式提供的 `afterTurn.authorize` 优先，回调在装配时绑定冻结。结果保留原 carrier、期限、selection 和工作来源。[默认续轮](test/isolated/default-after-turn.test.ts)与[可信 SDK 装配](test/isolated/after-turn-configuration.test.ts)验证各自的原任务、配置和 Run 身份。

宿主注入 opaque `permissions` 时，默认策略不能据此取得空闲续轮资格；同时存在但按既有优先级未被读取的 `permissionPolicy` 也不能改变这一点。结果保留原邮箱，由后继普通活动轮在当前派发权限下接收；宿主如需自动续轮，仍须显式提供可信 `afterTurn`。默认续轮测试覆盖两类注入、子任务在途时的策略漂移、后继活动轮准确接收和显式策略优先，不更改普通客户端的默认自动续轮行为。

[默认 completion 测试](test/isolated/default-after-turn.test.ts)覆盖计划条件、当前授权及来源漂移。单槽父轮在子结果完成后直接接收完整来源。空闲时，Service 仅沿已消费的 `job.report` 核对原派发和结果来源，逐层检查 Store、会话、工作身份、配置和计划要求。旧人类输入决定及报告续作在装配时明确拒绝。[旧输入拒绝回归](test/isolated/planning-successor-proof.test.ts)

自动报告的新 Run 在原 SQL 事务继承父 `requirements` 引用，不重新登记外 Run refs。[planning-configuration.ts](src/planning-configuration.ts) 的 `readBoundJobReportParent` 从实际 report Command/receipt、原 source Execution、carrier result revision/afterTurn、父 Run/config/root work 和原主体核绑定；权限沿该有限历史关系读取原批准，任意同 Session 新 Run 不获得例外。报告仍受原 refs 的最终 head/proof/CAS，初始化不生成新的 计划意图。Planning 历史 receipt 按原实际 Execution 的批准 Run 重建来源 digest，inactive Run 的当前信息贡献继续 `approval:null`。原九文件 48/747 与 Planning 三文件 50/454 证据保留在[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)；当前源码外默认 Task、冷报告与客户端的实际范围另见[协作验证](../../tests/README.md#子-agent-协作-v11-验证)，不据本机证据推定其他平台资格。

已知取消的载体可作为完成报告续轮的原锚点。载体有明确取消请求时，必须有 Core 保存的准确 `reportCancellation` 回执；已知期限结果可能没有载体取消时间。仍核同一已消费结果、原授权、选择与停止边界。结果未知不取得此资格。[默认续轮回归](test/isolated/default-after-turn.test.ts)核真实取消只产生一个合格续轮。

默认 Planning 装配调用 Planning owner 的可信 gate 与通用 `createBusinessPermissionPolicy`，封存 `builtin.business.permissions` 的 current/gate，执行范围只读取 current；Service 的 `readPlanningPermissionState` 只提供原 Runtime／Store／Run／Execution／parent／报告绑定核验后的真实状态。原单次转发工厂与重复 options 已删除，没有保留兼容 shim。当前策略先判定、required=false 零 Planning 读取、fresh state 与原 constraint/grant/revision 顺序保持；Core／SQL 的派发和完成最终复核继续独立。

Plan 文件编辑委派到 `planning.write` 后，FileCheckpoint 只从准确父 Tool／命令／Session／Store／定义版本及完整 input 绑定的持久 Action 终态读取公开反馈和新版本文件路径。文件适配器核对并读取该版本后回传路径，原文件是修订来源。普通失败保留原原因及有限 code；缺记录、非终态、错绑定、宿主异常与已派发取消保 unknown。只有确有未派发证明的取消才说明未发布修改。 [实际链回归](test/isolated/file-checkpoint-plan-feedback.test.ts)

摘要指引保留修改路径及已知 Agent／Run 归属、原 receipt／Shell key、验证结果与未知效果。计划进度由 Runtime 从原记录恢复，随压缩后的下一次正常请求提供，原操作结果只能通过已有允许的读取工具及保留的准确引用恢复。旧工具正文不会因存库自动重新注入，引用和正文都丢失时报告证据不足，不重放操作。摘要校验不证明任意多轮语义完全保真。

## 只读授权观察

`Execution.authorization.policy` 经单条 Execution、SessionView 和 BrowserView 的同源 schema 保留有限的复用／父级审核／超时继续原因、证据来源及 requested/effective scope。`authorization.policy` 日志同时保留原事件的闭合 `details.policy`，不把策略 Command 的 source ID 当作 Execution，也不回填旧封存缺失项。[实际 Runtime／HTTP／Native SDK／Cookie Browser 回归](test/isolated/authorization-policy-observation.test.ts)核复用与超时两条真实传递链、读取零业务写及私密内容不进入日志；不代表普通客户端窗口的交互验收。

配置校验拒绝旧 autoApproval 字段。危险 Shell 使用当前模型独立审核，失败沿原审核决策返回。

旧用途不出现在可选模型用途或新保存的角色中。会话标题、业务计划确认、MCP 连接与调用仍沿各自的生命周期处理。见[计划测试](test/isolated/per-run-planning-configuration.test.ts)与[MCP 测试](test/isolated/mcp-configuration.test.ts)。

控制读取在既有安全检查点内共享同一观察，最终派发仍重核当前策略。隔离读取压测中同一场景的查询约由510次／秒降至74次／秒；这只说明该控制读取路径的压力下降，不表示整体工具吞吐或真实模型长任务加速，实际任务延迟仍受模型、审批队列与工具本身影响。

现有 Execution／View 响应的可选 `authorization` 直接来自同一 Store 读取，只含原 reviewer 的有限状态／决定／原因、原人工答案的保存／accepted revision 和原派发事实，不增加路由或写操作。[HTTP schema](src/http/schema/index.ts)与生成 API 保持同形，原因上限8192与原 reviewer 答案一致；私有请求、主体、owner、审查全文和上下文不进入响应。停止后读取原决定与当前执行授权分别处理，准确资格归 [Store owner](../../packages/agent/src/storage/README.md#只读授权观察)。[真实 Client 测试](../../tests/isolated/unified-agent/client-interactions.test.ts)核 pending 与迟到保存／未受理，原审批提交和最终派发门禁保持。

## 默认 Shell 装配

配对的 macOS Electron Service 仅为专用电脑操作提供图形执行能力。Shell 不接受应用名，也不产生图形命令审批。

同一 Service 内，主会话和子会话的内置 Shell Job 不使用 Kite 的并发槽。可信宿主显式传入的 `processConcurrency` 仍只限制声明通用进程资源的非 Shell 任务。取消与关闭未知保留原 Job 的持久归属和资源清理。 [SQLite 调度回归](../../packages/agent/test/isolated/tools/shell/process-capacity.test.ts)

Windows Service 按会话绑定 PowerShell 或 Git Bash。参见 [Windows Shell 边界](../../docs/active/windows-shell-sandbox.md)。Windows 直接启动原装 Git Bash 时，使用当前非提升用户的文件和网络权限，即使已开启沙箱也可能访问工作区外的文件。受限查询和专用工作进程保留各自的权限范围。危险操作仍按通用规则审核。

[工作树宿主](src/worktree-host.ts)核实创建 Job 已派发且绑定原工具，核对原会话、Store 和命令。macOS 受管默认目标沿已批准的创建步骤使用精确目录权限，显式外部目标不继承。历史执行只用于识别同一轮已知的路径失败。[三模式及父子授权回归](test/isolated/git-worktree-permissions.test.ts)覆盖创建、退出、审批与已退役动作的拒绝。

`git.worktree@1` 通过同一 builtin.shell 装配，默认目录新增模型名 `git_worktree`。只选该工具时仍提供内部 Shell Job 和封存资产，不开放模型 Shell。[Worktree owner](../../packages/agent/src/tools/git-worktree/README.md)定义工作树操作及其安全与恢复契约；[configuration](src/configuration.ts)从既有 policyRuntime 注入独立 worktreeHost 闭包，不把回调放入结构化克隆的 options。删除首次派发前，[根查询](src/worktree-host.ts)在同一 Store 事务中查询目标重叠路径。读取失败时停止删除。登记根不依赖活跃状态。当前 Tool 的 Run safety 由既有 Context读取且必须准确排除自身，不能以整个活动 Run 的 quiescent 代替。

2026-11-06，`8e350f99` 加本轮差量、macOS arm64／Bun1.4.4／Git2.54.0，[模型到Job真实链路](test/isolated/git-worktree-configuration.test.ts)2项76断言通过，覆盖只选择此工具、三个 action、Full 仍不扩大默认范围、源内容/cwd保留、正常删除保留分支、旧 key 对重建实体只重放回执，以及根目录完整分页与漂移拒绝。另[权限链路](test/isolated/git-worktree-permissions.test.ts)7项场景全部通过：Auto list零审核，创建／删除各一次准确通用审核，手动各一张原业务卡；四个内部Job以原policy evidence继承对应原Tool批准且保留full_access/none范围。三个真实只读子角色仅能list，错误owner/version不借用绑定，待批准计划下list可达而create拒绝。Planning的动态只读证据由同一[Host helper](src/worktree-host.ts)核原Run封存资产与当前工厂，不静态放行整个工具。新增两项经实际 task.spawn／默认 worker 子会话核同一两卡／两次审核及四个原 Job，覆盖 Runtime 独立 childPermissions 合成接缝；父不代执行，原父子硬上限仍生效。固定本地 Provider 不调用付费模型。Windows真实监管、reparse和完整发行资格未取得，普通Shell已获得的原资格不自动覆盖新worker。

Shell 请求描述按准确 kind／定义／版本限定，合法同名 Model 不进入 Shell 参数校验。[同名回归](test/isolated/shell-model-identity.test.ts)在真实 Runtime／SQLite 与受控模型下覆盖三模式、主 Agent、三个分析 preset 和普通 worker。角色只读通过已有 Sources 捕获链进入子模型，原可信 Source 随私有快照保存，恢复按原内容捕获，不以新角色描述重写旧配置；[指导输入回归](test/isolated/child-readonly-guidance.test.ts)核实际请求及 Source 分支，不代表完整子 Run 冷恢复资格。Shell 不再包裹角色专属命令硬拒，直接走继承的普通策略与沙箱；[Shell 整例](test/isolated/shell-configuration.test.ts)和[检索集成](test/isolated/shell-search-configuration.test.ts)核复合查询、Auto 的任务授权判断、普通范围保护与期限摘要。角色专属 OS 降权不实施，Full 不提供角色禁写保证，边界归[权限 owner](../../packages/agent/src/permissions/README.md)。

内置 rg 由 Agent 制品携带，通过固定资产及 Shell 子进程 PATH 提供，不依赖用户安装，也不在运行时下载。目录查看、文件查找和正文搜索统一使用 Shell；单条字面 rg／ls／pwd 可取得有限只读证明，这只影响普通免审路径，不限制分析角色只能使用这些命令。主会话计划批准前的硬约束保持。实际注册退役归[工具回归](test/isolated/tool-retirement.test.ts)，真实 Windows／Service／SQLite 检索、继承的角色权限与计划卡归[检索集成](test/isolated/shell-search-configuration.test.ts)，Windows 范围归[平台 active](../../docs/active/windows-shell-sandbox.md)。

2026-11-12 Windows x64，四个真实 Bash 子 Job 在 V6 基线与 V7 候选均触及原夹具的 12 秒等待上限。将该分支的夹具预算设为 30 秒，并让固定模型从真实工具回执读取当前 `plan_ref` 后，V7 的[检索集成](test/isolated/shell-search-configuration.test.ts)通过 25 个断言，覆盖子角色继承范围、计划审阅前的只读检索、原两级外部写入审批和 SQLite 冷读。生产期限和原业务断言保持。

[Windows 跨 Agent 回归](test/isolated/shell-concurrency-configuration.test.ts)使用默认可信装配、实际 Runtime／SQLite／Git Bash 和固定本地模型，要求主会话和子会话各自的五个 Shell Job 同时运行，并验证兄弟 Agent 独立运行、单个运行 Job 的停止和清理、另一工作区的 Full 权限和下一轮环境重置。同一工作区中的文件继续共享。执行与启动耗时边界归 [Jobs owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)。

[校验调度回归](test/isolated/shell-verification-scheduling.test.ts)在隔离测试子进程保持 B 的实际资产读取未完成，核 A 的原 Native Job 仍能取消，C 可用自己的名额完成。取消 B 后须等待读取关闭，B 保持无 native reference、无业务写入。读取暂停仅在隔离夹具启用。该例验证真实默认配置、Runtime 和 SQLite 的跨会话因果顺序。

显式[Windows Shell 压测](test/fixtures/windows-shell-load.ts)默认从两个会话各提交五个 Job，要求十个同时运行，然后从两个会话各精确停止一个，其他 Job 保持运行直至放行。参数 `32` 让 32 个会话各提交一个 Job，核对全部就绪、单独停止 8 个及其余 24 个完成。两档使用真实原 HANDLE、独立临时目录、输出、环境和控制目录清理验证。2026-11-05 Windows x64／Bun 1.4.4 的旧调度实测中，全局 4 槽实见 4 条运行、28 条排队，取消 8 条排队与 1 条运行任务后 23 条成功。旧版隔离 32 槽实见 32 条同时就绪，停止 8 条后其余 24 条成功。资产校验仍共用至多 8 个读取 FD 和 8 MiB 缓冲。

配置捕获和 MCP 来源／选取复核经 [host-read.ts](src/host-read.ts) 每轮执行一个新鲜的同步检查单元，避免32个已就绪 Promise 连续执行原生权限／路径检查；不缓存内容、ETag、权限或来源证明。原 Native 检查与同步 publication／CAS 临界区保持，排队接受已有取消信号，正在执行的原子 Native 检查仍须完成。[调度回归](test/isolated/host-read.test.ts)核实际事件循环轮次、文件变化后的新读取、排队零读取取消及异常后继续。重复的模型工具 schema 编译复用归 [模型工具 owner](../../packages/agent/src/model-tools.README.md#字段转换规则)，Windows 临时目录异步清理与 unknown 归 [Jobs owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)。普通 Run 装配未新增取消合约，恢复装配继续使用原信号。

压测通过 Core 异步后台目录观察，不在被测线程同步查询 SQLite。2026-11-05 同机、同夹具、无 profiler 的优化前后采样如下；配置与扩展装配不全部受 Shell process 名额约束，数据不构成其他机器的延迟上限。

| 场景 | 最大心跳间隔 | p99 | 全场景耗时 |
| --- | --- | --- | --- |
| 4槽，优化前 | 1608ms | 152ms | 38秒 |
| 4槽，优化后 | 598ms | 72ms | 29秒 |
| 32槽，优化前 | 2858ms | 34ms | 48秒 |
| 32槽，优化后 | 553ms | 32ms | 40秒 |

两种优化后场景仍取得上述执行／取消／独立状态／全关闭断言，校验 FD 与缓冲上限不变。单独采集的定位 profile 数据不计入无 profiler 对照。后续采样已不见原秒级 Ajv 编译／同步 Shell temp 删除峰值，剩余长峰主要落在会话锁路径复核、Store 请求序列化和 Artifact 权限／持久发布，尚未修复。因此本次交付限定三条路径的优化与32会话正确性验证，**不宣称完整32会话链路或 Native 窗口始终无卡顿**；压测没有 Native 窗口观察，原三会话界面资格独立保留。本机部分原始证据已缺失。

同轮相关18份完整测试文件143项通过；另两条既有断言失败分别是旧模型投影用例仍调用已退役的 `define_validation_checks`、Responses 400错误的请求次数预期3而实际8。前者替换为 Git HEAD 的修前模型工具模块、后者在隔离副本加载修前配置及模型工具模块，均复现同样失败，未改退役工具或 SDK 重试策略来通过本轮。缓存、分轮检查、来源／信任漂移、原 Run 封存、真实 Shell 清理等待与 unknown 的新断言通过；类型、八 workspace 构建、边界、测试归属及文档检查通过。上述两条旧断言仍保留，不把这份定向结果称为全仓测试通过。

macOS [ProcessService](src/process-service.ts)按已选候选的运行时资产、当前 Electron 的 Node 模式、固定 `/bin/sh`、Profile／协调目录与宿主 PATH 装配可信 `shell.host`。Node guardian 复用原 Seatbelt、launchd coalition 和实际原进程终态，受管文档入口的只读依赖按固定资产登记。[Agent Shell 工厂](../../packages/agent/src/permissions/shell.ts)为每个 Run 读取真实 Store Workspace，选择对应平台后端。JSONC 只选择现有工具，不能指定解释器或执行边界。

Windows x64 桌面在 Service 启动时校验 Runner V7 与包内资产，默认使用已核验的 PowerShell，Git Bash 由用户选择。Main 通过已准入的配套 Service [私有设置入口](src/desktop-shell.ts)读取两类选项 Git Shell／PowerShell，并保存当前 Store 的类型偏好。PowerShell 每次新装配重新发现本机最高可用版本；并发调用只共享同一在途发现，结果不作为永久版本缓存。新建和 Fork 在创建事务中读取偏好并封存类型，重试原创建返回原会话。子任务与后续轮次读取所属根会话的类型绑定，旧 `auto` 与 `powershell-7` 记录拒绝读取并保留原始数据。准备失败沿原错误返回。普通 Terminal Service 使用 Git Bash。

可信 Shell 装配将当前平台、所选解释器及其可用版本交给既有 `agentContractSource`。工作树切换后，下一次模型请求从新执行根的装配取得工作环境。工具注册、规划只读证明、权限与 Git 工作树装配使用实际会话类型和本次核验资产。PowerShell 使用统一 `default.windows-powershell` 配置标识，实际版本、edition、解析器和资产摘要仍封存到准确 Run。已派发 Job 和冻结 Run 保留原解释器，冷恢复核原配置与资产，不能以新版本替换未知执行。两类共享原 Job 和监督，不按固定版本分叉审批。显式类型不可用时，其会话不会换用另一类型。Windows 当前执行范围见 [Windows active](../../docs/active/windows-shell-sandbox.md)，偏好、会话创建重试、Fork、版本变化与冷读的验证见[设置回归](test/isolated/desktop-shell-settings.test.ts)。

默认 Shell 在 Windows 使用原 Job/HANDLE 后端，在 macOS 使用 coalition 监督。历史其他平台证据仅供读取，不重启进程。

可信 programmatic 宿主仍可显式传入 `shell:{platform:'darwin',configurationId,env,supervisorPath,bunExecutable,shellExecutable,graceMs?,maxQueuedBytes?,host?}`；省略 host 的原 options 保留 POSIX group 语义，不取得全树或 Seatbelt 资格。绑定封存 canonical cwd、资产 bytes hash、宿主身份和非秘密 env key 名，完整 env 只留可信 binding。factory/import 不启动进程；Job.start 重核资产、路径及最终范围。

host Job.start 失败仅将固定非秘密适配器码交给原 Core outcome_unknown 合同；私有路径、native 错误正文和 guardian stderr 不进入业务输出。launchd 早期失败诊断留在受保护 control base，读取正文最多8192bytes，不据诊断宣称业务子树已停止。

Shell Extension 按 Run 绑定。Shell Tool 通过 operations.ensure 创建对应的 shell.command Job。Job 核实实际范围、当前授权版本和父链，缺少授权时阻止进程启动。

[Agent Shell 命令分析](../../packages/agent/src/permissions/shell-command-policy.ts) 使用固定官方 `web-tree-sitter`/`tree-sitter-bash` WASM，只接受有限字面量 AST；不透明命令不证明安全。独立扫描原关键系统删除/Git 固定拒绝，语法错误后仍扫描前面的字面量命令，未知参数保原位置；不声称识别全部动态危险程序或 Windows 原生语法。解析资产 canonical path/SHA 进入配置与 command digest，并加入只读资产。Bash 分类使用装配时已验证并加载的 WASM 字节，不重复读取磁盘文件。实际启动的外部程序仍在派发时核验。相同命令授权还绑定准确 scope、cwd/env、配置、执行资产和现行控制读集；失败不自动扩大范围重放。原 explicit 无 host 工厂继续原 POSIX 语义，不取得正式范围资格。

read/wait 只读原执行，沿用分页游标、高水位和 gap；wait 超时不停止。stop 只提交原取消，默认 macOS 使用真实 coalition 全树停止证明，显式 POSIX 仍只用原组证明；unknown 不改写成功。原 Command 重试不启动新进程，新父 Execution 不能重绑同 key。后台原 binding 的 Core lease 保持到监督收尾，后续配置/新 Run 不覆盖原快照；cold GET 保持原输出与终态且不启动旧 handle。

[test/isolated/shell-configuration.test.ts](test/isolated/shell-configuration.test.ts)验证实际 SDK/SQLite/guardian、cwd/env、read/wait、真实 Auto 请求人工决定后的独立 Tool/Job 审批、请求批准外部写入/网络独立准入、实际 Auto 拒绝原因、三策略固定危险拒绝与零进程效果、强制 stop、后台原绑定及单槽跨 Session。持久权限另核根及默认 Task 子 Agent 的 Full 外部写、独立批准前零效果、批准后的 Workspace 范围和原 Command 不重放；直接可信 Job 适配器测试核嵌套混合策略取较严格范围，以及缺失或未知叶在进程效果前拒绝。源码树外[默认能力消费者](../../tests/isolated/unified-agent/formal-optional-capabilities.test.ts)和[平台 probe](../../tests/isolated/unified-agent/unified-platform.test.ts)核默认 Provider/Job、完整输出、processTreeStopped、cold 同结果/零重放。实际 fork/setsid、父退出、原身份信号和路径/网络边界归 [Jobs owner](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)；显式 POSIX 与固定 confined 仍保各自有限证据。默认开放不宣称全部资源、跨平台或 production release 资格。

可信 command digest 固定 Tool/Job kind/definition/version、准确 command、attached/detached、host configuration/范围、canonical cwd、克隆 env、实际 guardian、运行时与 Shell 的字节摘要 及 grace/output queue；只排除新的 operation key。默认值与 Job 一致：200ms、256KiB。Core 不按 Tool 名猜命令或剥字段，非 Shell 仍使用完整 input digest。相同命令只在当前 policy 提供 same_command 且最终权限/epoch/必要义务仍成立时复用，Tool 与 Job 仍独立核验；macOS 正式宿主在请求批准模式下，准确附着 Job 可以复核并消费同一父 Tool 的默认人工决定，不重复弹卡。环境、范围或命令改变仍需重新核对。

## 配置准备清理交接

已有根会话的工作目录或登记的项目目录缺失、路径失效或不可访问时，[默认装配](src/configuration.ts)沿原 Store、主体和 Session 处理普通输入及手动压缩。提问、网页工具和已保存附件的读取按已选能力装配。附件只读取原会话绑定的存储引用，仍校验授权、字节和摘要。权限模式沿原根会话的权限记录及修订更新。项目配置、项目知识、项目文件、Shell 和依赖工作区的 MCP 继续核对目录或来源身份。自动在模型请求内搜索仍需原实时信任核验。

运行中丢失目录时，已登记的网页读取和独立搜索可以接收原审批。派发核对原 Tool 调用、参数、审批、权限模式、信任修订和原执行根记录，后续模型步骤重新选择可用工具。目录不可用且已验证原批次含等待原审批的内置网页调用时，默认装配重新核对原模型及对应网页传输绑定。已完成的模型回复和原审批沿检查点继续，当前恢复轮次仅装配所需网页工具。步骤快照的 workspaceUnavailable 标记同步收窄模型可见工具，不覆盖首次请求的完整定义。同批尚未派发的其他调用按原调用身份结束并记录目录不可用。实际项目文件、Shell 和 MCP 调用仍分别走原有权限边界。 [会话及文本附件](test/isolated/configuration.test.ts) · [图片附件](test/isolated/image-reading.test.ts) · [手动压缩](test/isolated/compression-configuration.test.ts) · [原网页审批](test/isolated/default-web-fetch.test.ts) · [独立搜索](test/isolated/web-search-routing.test.ts) · [进程重启回归](test/isolated/web-approval-recovery.test.ts)

配对桌面服务受理关闭时立即停止新派发，再核实目录不可用、原批次含待确认的网页调用且未结调用均未派发，释放原进程资源并保留原检查点。下次启动经同一恢复事务接管。目录可用或检查点无法核实时沿用原关闭行为。

[assembly](src/assembly.ts)和[默认resolver](src/configuration.ts)在已经取得资源后准备失败时，独立尝试自身原disposer；清理再失败使用Agent的 `ConfigurationPreparationCleanupError({originalError,cleanupError,resources})` 交接实际Files／assembly／scope。原错误与清理错误保在非枚举cause，不进入HTTP DTO；普通配置拒绝且清理成功继续按原错误处理。资源保留、五个resolver接收点、恢复lease及shutdown门禁由[Agent生命周期owner](../../packages/agent/src/lifecycle.README.md)负责，Service只作producer装配，不能凭未知关闭交接Profile维护权。

[完整准备回归](test/isolated/preparation-cleanup-ownership.test.ts)从正式Service／Client原Command进入受支持的trusted resolver／standalone assembly，实际打开目录，因必选Skill缺失而准备失败；故障只让该原实例JavaScript close在原native close之前拒绝，目录仍可完整读取，Model／Run／Execution均未开始。关闭失败与维护owner_busy保留，测试自己的child实际退出0及双EOF之后才可公开backup／冷读原完整metadata／View／Command／Message／Execution，零重放。它不依赖已删除的默认重复FD，也不把fixture错误称真实OS API故障；全部资源观测、临时I/O全部失败路径及平台资格仍按进度保留。

[显式恢复准备回归](test/isolated/recovery-preparation-ownership.test.ts)经正式 SDK 分别调用 Run resume、Job report resume 和 Job reconcile，直接核三个 resolver 返回前的同一实际目录清理失败。原 Run、Job、report、审批与完整消息不推进或重放；Run／Job 的新恢复 Command 已受理，report 的新恢复 Command 尚未提交，公共错误均为 `configuration_cleanup_unconfirmed`。Service／Runtime 关闭实际拒绝后，独立 Store 仍不能取得原 Session owner，维护仍拒绝；自己的进程实际退出 0 与双 EOF 后，才允许公开备份和完整原数据冷读。路径使用平台中立接口，本机结果不授 Windows 实机资格。

## 默认 Web Fetch 装配

默认 resolver 通过 [web-fetch-configuration.ts](src/web-fetch-configuration.ts)装配普通 `builtin.web@1` / `web_fetch@1`，缺省网络策略为 public。显式宿主 `createDefaultProcessConfiguration({webFetch?})` 继续独占其 network policy/admission、传输及可选 extractor，不读取自动代理或用户网络覆盖。显式 off/allowlist 与当前宿主 `admitHop` 继续约束原请求、robots 和每次跳转，普通 Tool 独立经过 Core 当前授权；元数据仍为 `network`/`unknown`、`safeRead:false`，off 为不可用。

Web Fetch 精确同源授权由 Service 为实际可信 Web 绑定注册，配置摘要随实际选中的网络策略和传输变化。公开输入和 Tool 版本不变。Core 核实原 Session 及最终的授权提交；普通单次不受新的同源限制，使用已保存的范围时由 [Agent Web Fetch owner](../../packages/agent/src/tools/web-fetch/README.md) 在网络准入前限制原页、批量和 robots 的每次连接。

普通默认宿主在选择含 `web_fetch` 的 Run 时，通过 [web-fetch-proxy.ts](src/web-fetch-proxy.ts)封存当前 HTTP(S)/NO_PROXY 环境（小写优先），无环境代理时读取 Windows HKCU Internet Settings 或 macOS `scutil --proxy` 的手动代理；没有登记则直连。`ALL_PROXY`/`all_proxy` 不参与发现，只有这些变量的环境需显式提供受支持的 HTTP(S) 入口。系统查询使用固定程序和参数、隐藏窗口、1500ms/64KiB 上限，不执行 PAC/WPAD 或扫描端口。仅用户级 JSONC 可通过 `webFetch.proxy` 选择 auto/direct/无需认证 HTTP(S) 入口，通过 `webFetch.dns` 选择可信 HTTPS wire DNS 服务及公网 bootstrap IP；项目声明明确拒绝。用户配置格式归[手册](../../docs/handbook/features/models-and-configuration.md#网页网络配置)。自动设置不支持或读取失败封存为网页工具的准确失败，不妨碍文件任务；macOS 混合设置优先使用已登记的手动 HTTP(S) 入口。两个协议均已登记时各用对应入口，只有一个时共用该 CONNECT 入口。仅 SOCKS 返回 `web_proxy_protocol_unsupported`。手动配置错误明确阻止绑定，不丢失错误码。

默认宿主有 HTTP(S) 代理且未显式选择 DNS 时，封存 `recoverProxiedTeredoDns: true`，由 Agent 按每跳的实际代理选择和系统候选决定是否使用 HTTPS DNS 复核。直接连接、绕过名单和显式 DNS 继续使用各自选择的解析路径；显式宿主可独立选择是否启用。

新 Run 的 `snapshot.web.batch` 封存最多五页、并行两页、32 KiB 模型预览及 60 秒总时限。子 Run 继承父级限制。缺少该标记或不匹配的批量策略拒绝恢复。[恢复测试](test/isolated/default-web-fetch.test.ts)

固定地址 Web port 封存 `snapshot.web.initialResolutionReuse`，将同一次调用的初始 robots 与正文解析复用及传输时限绑定到该 Run。每个资源请求独立准入和审计。缺少该字段的旧快照按完整 Web 配置比较拒绝冷恢复。

每个 Run 封存非秘密 `snapshot.web.transport`（实际代理、绕过表、DNS 设置、自动复核策略和 resolver 版本），变更仅影响后续 Run。`snapshot.web.defaultTimeoutMs` 从同一工具工厂取得实际默认总时限60000毫秒，显式调用仍可指定 `timeout_ms`；取消不等待时限到期。冷恢复在凭据读取、模型及 Tool 派发前比较完整 `snapshot.web`；旧默认快照不自动迁移，未保存该默认值或应启用的代理复核策略时报告 `recovery_configuration_changed`。显式宿主不选择自动传输时保留原传输结构，默认时限独立封存。相同当前配置复用最近工厂及其 robots cache/队列，网络变化后建立新工厂，已有 Run 保留原工厂；不建立无限历史配置缓存。解析 scope 仍归原 binding lease。导入、元数据工厂和 model-only 绑定不发现系统代理、不解析 DNS或建立 socket；登记代理的读取不是目标网络 I/O，目标连接仍只在原 Tool 已批准派发后发生。代理凭据、页面输入和代理 header 不能成为网络权威或 SSRF 例外。

[代理选择测试](test/isolated/web-fetch-configuration.test.ts)覆盖环境优先级、系统手动设置、PAC/协议/认证拒绝和覆盖；macOS 设置夹具验证混合配置优先选用已登记的 CONNECT 入口，以及仅 SOCKS 时的准确失败封存、Tool 执行结果和零准入/DNS/审计。[默认 Web 集成测试](test/isolated/default-web-fetch.test.ts)经实际 SQLite/Core、HTTP Service、普通模型 Tool、CONNECT 与完整 Artifact 核零用户代理配置、准确审计、下一 Run 变更、冷恢复零 Provider/Store 效果及项目越权拒绝。底层 IP/TLS/DoH/取消覆盖归 [Web Fetch owner](../../packages/agent/src/tools/web-fetch/README.md)。

正式 Run resolver选择Agent提供的被动 Web binding，工具目录投影继续使用无I/O元数据；实际 parser scope只在授权派发后取得。Run disposer缓存同一结果，独立收尾原 Files assembly和Web scope；一个失败不跳过另一个，原配置错误与清理错误同时保留。Worker登记、封门、取消、原收尾及共享robots／origin队列由Agent负责，Service仅组合接口。没有 `bind` 的custom extractor仍由宿主管理，不借Run关闭权。原执行中清理未知会保已有Run lease；assembly或resolver准备／清理双失败另用Agent公开ConfigurationPreparationCleanupError移交实际资源，Runtime只接收该准确类型并保原配置清理预约与严格门禁。

[默认 Web Fetch 回归](test/isolated/default-web-fetch.test.ts) 3 项、86 条断言使用真实 Service/Client/Core/SQLite、本机兼容 Model 和无害 HTTP，并在隔离夹具中持久设置准确 Session 的 Full 模式及 Workspace 信任，核 applied 与当前 revision。四次 socket 前均有实际审计，完整约 125 KiB 正文通过原 scope Artifact 读回并进入下一 Provider 请求；后续独立策略探针核 public/raw/business/Run/Model 来源，两次真实 Web Tool、四次业务 Model 保持。off 在派发前以 permission_denied/capability_unavailable 硬拒绝，adapterAttempted 与 dispatchCommitted 均为 false；当前宿主撤权则由已派发 Tool 返回 web_network_denied，两者均零 DNS/socket。原 policy 修改不扩范围，坏 JSONC options/版本在 Provider 前拒绝。完整解析 Worker 属于已构建并核 hash 的包内资产，缺失时局部失败。真实 TLS、Windows 与原生制品资格仍按进度记录。

[permission-management.ts](src/permission-management.ts) 是 Native 宿主的持久用户控制 port：`readMode/readTrust/setMode/setTrust/getMutation` 都要求明确原 `expectedStoreId` 与宿主注入的 `subjectId`；写入还要求稳定 `commandId` 和已观测 revision。模式仅接受 `accept_edits`、`auto`、`full`；请求、持久控制记录和最终 Shell 证明中的旧 `ask` 明确拒绝，不兼容映射。模式记录作用于准确 root Session，child 读取继承根模式但不能以 child Session 修改；`makeDefault` 只更新同一 Store/subject 的后续默认，不写项目 JSONC。信任记录作用于准确 Workspace/subject。控制 journal 与配置/凭据 journal 同库但 kind 独立，双方 getter 不将另一类记录强制转换为自身 mutation。

[项目授权](src/permission-management.ts)由原 Store、主体及有效工作区的最新决定控制。工作区 ID 绑定不可改写的规范目录路径。物理身份只用于校验当前写入、执行与派发，不参与跨次授权判断。移除标记落库后，原授权仅作历史凭据，旧 ID 不可再读取或提交控制。已存在且安全的 profile `skills` 根目录计入外部范围。请求摘要仅用于核对用户观察到的身份，不能提供路径或扩大范围。同一路径重建普通目录仍沿用原决定。路径不存在或被符号链接重定向时拒绝访问。桌面添加项目使用 `workspaceOnly: true`，默认信任项目。新增或替换的技能目录标为 `profile_skills_pending`，显式确认后按单项身份摘要核验。Native Shell 不参与外部范围摘要，旧记录中的 Shell 摘要不再使用。已装配的 Shell 随项目信任可用，具体命令仍按当前权限模式审批。开发期 macOS Native Shell 在命令获准后可按宿主权限读取项目外文件。缺记录默认未信任，未验证旧 Store 的控制事实不成为当前 Store authority。

默认进程 `main` 在 Runtime 创建后调用 `permissionManagement(runtime)` 并交给 Native Service。管理 port 对显式宿主 `permissions` 或 `permissionPolicy.readPolicy` 拒绝写入其 authority，返回 `permission_authority_external`；它不把程序策略改造成 UI 可授予的策略。实际授权仍将可信注入上限与所属根当前 applied 模式相交，读取原 Run Session/subject 的 mode、用户默认 mode 和 Workspace trust，同时将三项准确 `controlReads` 交给 Core。最终 `markDispatching` 短 SQL 事务重新核对当前控制 revision，因此在最终授权读取之后撤销 trust 或修改 mode 也不能让旧 proof 派发。操作只修改控制事实，不倒转已执行效果、不停止 Service、不伪造一次性批准；Full 仍受硬能力及 trust 门禁。

[权限控制测试](test/isolated/permission-management.test.ts) 使用真实 SQLite Worker 与同 Loop child 验证 CAS 并发、同 ID 原回执、重开、Store/subject 隔离、默认模式、child/root 读取及禁止 child 写入，以及真实 root 替换、profile Skill 范围变化和 Git metadata 不撤信任。[默认配置测试](test/isolated/permission-configuration.test.ts) 增加实际 SDK/Core 文件效果：持久 Accept Edits 无卡执行、撤销 trust 阻止旧 Ask 卡接纳、显式宿主 authority 禁写，以及最终授权到 SQL 派发之间的撤销得到 `permission_control_changed`、零 dispatch/adapter/文件效果。固定本机响应不调用付费模型或用户凭据。这里交付持久用户模式/trust 与默认装配，same_command/grants clear 的当前事实见下段；正式 CLI/TUI/Desktop 全量入口和平台发行仍按进度验证。

可选 Native `permission_grants` 暴露 `GET /v1/sessions/{id}/permission-grants` 的具名 keyset 页和同路径 `POST` 清除；只接受原 Store、游标/upper/limit 或 `{expectedStoreId,commandId,ifRevision}`。目录属于实际 Session，不继承 root/child 的授权；原 accepted Interaction、决定版本、definition/kind/digest/Execution 保存为只读出处。epoch 来自授权/清除变化事实，新增授权也推进；clear 短事务最终核原主体、准确 Session 和观察 epoch，并写同 HostMutation 原回执。清除不隐式扩散到 descendants，creator 仅能管理已核实自己有权的准确 child。GET/POST 均 no-store/nosniff，Browser gateway 不转发。坏身份/游标、隐藏 authority 和 CAS 冲突拒绝；响应丢失只查询原 mutation。CLI 与实际 Native 目录/clear 消费者已验证，原审批共享组件只有原卡提供时才显示同命令选项；完整正式 TUI、installed 和三平台资格仍 pending。

Native 绑定该 manager 后提供 `permission_controls` capability。读取 mode/trust 必须携带明确原 Store，写入携原命令 ID、已观测 CAS revision 与闭合 body，主体只由宿主注入；Browser gateway 不开放这些写入口。当前有限接口为：

| 方法与路径 | 事实与边界 |
| --- | --- |
| `GET /v1/sessions/{sessionId}/permission-mode` | 准确 Session/root scope、当前模式与该主体用户默认 revision；child 仅继承读取 |
| `POST /v1/sessions/{sessionId}/permission-mode` | 原 root Session 模式 CAS；可明确 `makeDefault`，同时核原默认 revision |
| `GET /v1/workspaces/{workspaceId}/trust` | 宿主实际两 hash、有限读取范围说明与 trusted/untrusted/scope_changed；不推断授权 |
| `POST /v1/workspaces/{workspaceId}/trust` | 核已观察的身份/scope/revision，再将确认或撤销写入原 Store journal |
| `GET /v1/permissions/mutations/{commandId}` | 原权限控制 journal 回执；不重新执行，不改绑 Store，不投影配置或凭据 mutation |

[Native HTTP/SDK 权限测试](test/isolated/permission-http.test.ts) 当前 6 项／63 个断言通过，包含真实默认 Store 冷重开、CAS/身份拒绝、零执行副作用、物理丢失写响应后仅查询原命令 ID，以及闭合请求不接受客户端自造主体或范围。mode/trust 的底层读取与默认授权只读取有限 Session 元数据和控制记录，不依赖大历史/Execution 正文；独立测试将 `Runtime.getView` 明确设为禁止仍完成管理链路。

专用自动验证配置、checker 和 waiver 已退役。Planning 仅装配计划、准确审阅及真实进度回执；普通 Shell 测试独立经过统一权限。

## 完整 Workspace/Session 目录

新增 Native GET `/v1/workspace-directory`、`/v1/session-directory` 使用 closed query：`storeId` 必需，`afterSeq/upperSeq` 为规范 Decimal64、`limit` 最多 200；Session 可加 `workspaceId`，过滤在 SQL 分页前完成。响应保留每项分配 seq、固定 upperSeq、highWaterSeq、nextAfterSeq 与当前 snapshotCursor。旧 `/v1/workspaces`、`/v1/sessions` 仅提供原当前页语义，不能证明完整目录。

Cookie Gateway 对应两个 `/browser/v1/*-directory` 只读路径，由原准入身份填 Store，不接受浏览器自报 Store/subject；Workspace 投影继续移除 rootUri。Workspace 按原认证 profile 范围包含空 Workspace；Session 按真实 root 创建 Command 的原 Store/宿主主体隔离，child 不作为顶层目录。封存 upper 不接纳之后新增项目，但跨页不是标题/删除的长期 MVCC 快照。[真实 SQLite/HTTP 目录测试](../../tests/isolated/unified-agent/directory.test.ts) 覆盖超过 200 项、原身份、多主体、固定上界及零 Model/读取写入。

Settings 模型业务端口为 `GET /v1/config/user/models?storeId=...` 和 `POST /v1/config/user/models`，Native Client 对应 getModelSettings/updateModelSettings。workspace 模型 GET/POST 明确返回 model_settings_user_scope_required；user 不接受 workspaceId。观察返回原 Store、user scope、读取集 `{userEtag,workspaceEtag:null,explicitDigest,effectiveDigest}`和安全事实。configured 只表示当前 SDK binding 的结构/endpoint/options/reference 合法，不证明 key 或远端模型可用；错误保留 readSet:null，不伪造写资格。

桌面普通首发可在同一只读请求显式加 `checkModelCredential=true`，通过 `credentialModelId` 指定本次选择。未提供模型 ID 时不查询任何模型凭据。仅对应的启用且配置合法的路由返回 `credentialReadiness`（模型 ID、可读／不需要／不可用），不读取其他路由的凭据，不返回凭据／引用，也不联系提供商。官方需凭据的 API 路由缺少本地凭据时不可用，自托管兼容服务可以无 key；本机 Codex 只校验登录、别名及有效期，不刷新。该结果不是远端授权、权限、配额或模型可用的证明；正式 Run 仍会复核。未显式选择的普通模型设置读取不产生额外凭据访问。

模型设置写入绑定原 command、Store、user scope、expectedReadSet 和单一 enabled、effort、contextWindow、providerEfforts 操作。旧 `default` 与 `modelRole` 请求在 schema 校验时拒绝。所有模型都可禁用。其他条目/注释/未知字段保持。没有项目模型层；可信宿主覆盖导致操作不能生效时明确拒绝，普通 JSONC 不可路由期望值仍与模型设置业务约束分开。

会话标题从来源 Run 封存快照核对当前业务模型的绑定摘要。标题目标失败不阻断业务 Run。恢复时拒绝不匹配的运行配置。

模型目录为所有配置可用的模型投影六档 `low/medium/high/xhigh/max/ultar` choices、当前 reasoningEffort 和只读原因；不按 Provider family、名称或 `reasoningSupported` 标记过滤。完整请求、配置、快照与 mutation 枚举另保留已有 none/minimal。`compatible_wire` 表示当前统一适配器可编码，远端接受情况由实际请求决定；ultar 不改写为 ultra 或 max。配置不完整和可信宿主 options 覆盖仍保原写入门禁。effort 保存保留其他 options，null 清除该模型的用户级 override；既有 provider effort 可重新成为有效值，结果以重读为准，不涉及项目继承。活动 Run 保持封存值，后续 Run 使用新配置。

[模型参数](src/model-parameters.ts)按模型 ID 返回实际上下文长度、`contextWindowDefaultTokens` 和 `contextWindowEditable`，按连接 ID 单独返回 `providerEfforts`。用户级 `contextWindow` 只接收指定 `modelId` 的正安全整数 `contextWindowTokens` 或 null。用户提供商格式写入 `modelOptions[routeId].contextWindowTokens`。可信宿主控制的字段不可写。输入预算为空时在发布前返回 HTTP 400 `model_input_budget_empty`，允许修正后按原观察重新提交不同意图。`providerEfforts` 操作只接收当前用户连接的 `connectionId` 与六档非空无重复子集 `choices` 或 null，写入 `providerEfforts[connectionId]`。同一连接的已有与新增模型共用此选择，删除连接也清除该项。两种操作都在原读取集和文件锁下校验候选，null 表示清除覆盖。模型顶层的 `reasoningEffortChoices` 保留通用词汇，勾选的子集只过滤桌面对话。上下文和档位集合都不进入模型请求 options。原思考配置和其他模型参数原样保留。[提供商回归](test/isolated/provider-settings.test.ts)覆盖同名连接隔离、追加模型、注释、无效输入、重置和读取集竞争。

目标配置原 ETag 和完整读取集合在真实目标文件短锁内重核，候选通过结构/default 规则后，发布前再核非目标文件与宿主 explicit/effective digest。读取集合竞争返回 `configuration_read_set_conflict`，不会覆盖竞争编辑。锁约束合作宿主对同一目标文件的写入；不同文件或不合作外部编辑在最终核查之后仍有跨文件竞态，文件/vault/SQLite 不是一个事务。没有向 HTTP 开放验证回调或路径。

新模型 mutation 使用 config.user.write journal 与有限安全 modelSettings marker，公开投影为 model_settings.update、原 scope/ifMatch/readSet/operation 与 ETag。applied 回执可携完整四字段 `postReadSet`：在原文件锁内通过候选校验时捕获该候选 effective snapshot digest，发布后仅以本次结果 ETag 和原 explicitDigest 组合，不通过发布后重读动态本机凭据等来源计算。该有限后继事实沿原 journal 和 HostMutation GET 保存；客户端只有在后续完整 read-set 与其一致时才可证明来源是自身已知保存的后继，不能用新 GET 自动重授权旧意图。缺少候选证明仍保持 applied 但省略此字段，不能用于续写；failed/unknown、provider 与普通配置操作不携该字段。[后继证明回归](test/isolated/model-settings-continuation.test.ts)使用真实 HTTP/SDK、用户文件与 Store，覆盖本次候选精确匹配、发布后本机来源变化仍保留原候选摘要、旧 ID 零重放和缺失/失败边界。项目级模型设置和旧 default／modelRole 记录在读取和写入时均拒绝。断线或坏回执只沿原 ID/Store GET，不重放。真实 paired HTTP 回归覆盖显式选模、旧默认写入拒绝、用户文件竞争、冷原回执与物理丢失响应；held Run 保持 A，新 Run 使用 B，保存/读取不制造 Provider 请求。[配置集成回归](test/isolated/configuration-management.test.ts)另核活动模型 A 被禁用后，同一 Run 的两次真实模型请求仍为 A，运行完成且无取消；新显式 A 被拒绝，显式指定 B 的新 Run 使用 B，实际 wire 为 A、A、B。同一回归也覆盖A本身为全局默认的场景：禁用后当前Run的后续请求仍为A且正常完成、取消次数为零；新的显式A与缺省A均拒绝、SDK调用不增加。全部模型禁用后仍可编辑提供商配置，重新启用A／B后新运行正常，不自动选用替代模型。

二进制 Artifact 响应以 `x-artifact-store-id` 返回实际不可变 reference 的原 Store。请求 `storeId` 校验当前已准入 Store，恢复媒体的原引用不重标成当前 Store；准入与原内容授权仍由 Runtime 实际 Session/owner 链完成，HTTP没有按 hash 另开访问路径。

有限生命周期接口使用可选 `service_lifecycle`：认证 Native 的 `GET /v1/lifecycle` 和 `POST /v1/lifecycle/shutdown` 独立于业务 Store 准入，Browser gateway 不映射。接口拒绝任何 Origin（包括空值）、额外 query 和未知主体字段。状态仅公开 `lifecycleVersion:1`、原 profile/instance/build/API major、实际 capabilities、真实数据可用性及 `accepting/draining/closed/drain_failed`、去重 busy reasons，不返回 Store 对象或凭据。Store 故障可读原实例诊断，不能建立替代空 Store。

关闭请求固定原 profile、instance 和 `if_idle/cancel`，不携业务 storeId。`if_idle` 同步重核已接纳 HTTP mutation 与 Runtime 工作后封门，竞争时返回 409 并保持接纳；普通 View/body GET 与 SSE 观察本身不算活动工作，但其资源使用仍延迟 Artifact/Store 关闭。慢请求正文和异步配置写入受 HTTP 接纳与解析后重核约束，不能穿过 drain 产生新修改。前期 drain 保留原读取/准确 cancel；Runtime 本地清理成功、关闭资源之前的唯一可信 callback 先封住最后业务资源入口，再调用装配时固定的宿主 `beforeResourceClose`；宿主可在此关闭 Gateway、abort 并排空其所属读取，随后 Service 等待原 Native HTTP 资源使用清零，最后才释放 Runtime Artifact/Store。先等待 Native HTTP 再关闭依赖它的 Gateway 可能循环等待，因此该顺序由真实 Gateway→Native held GET 的 abort barrier 验证。生命周期诊断仍可达，宿主回调失败进入 `drain_failed`，保留 HTTP、原 Store 和 profile-use 锁；重复关闭不替换或再次执行首次回调。

只有上述 Runtime、HTTP 资源与正文流全部结算、Artifact/Store 和宿主使用权关闭后，listener 才结束剩余传输连接。已经完整生成但客户端未消费的响应不能继续保活配套进程；这一步不提前取消仍在读取、上传、发布或执行的工作，也不把失败 drain 当成功。真实大响应背压回归先证明 Store 已关闭而旧 listener 仍等待客户端，再验证新关闭在准确测试 socket 尚未主动销毁时完成；原慢 GET、上传、配置写入、shutdown 202 及失败保留断言仍通过。决定见[原子关闭边界](../../.agents/notes/implemented/architecture/2026-10-02-atomic-service-shutdown.md)。

流式 `input-files` 上传的 reader 与普通 JSON 正文共用所属 `bodyReaders` 取消链，HTTP admission 持续到原上传调用结算。取消关闭会打断仍在等待正文的上传；由取消产生的 `done` 不作为请求正常 EOF，即使已收到的字节恰好匹配声明的 size/hash，也不能返回成功或登记 prepared/bound 导入。已正常读到 EOF、进入原发布流程的上传则继续在原 admission 内结算，关闭等待其原引用及导入记录完成；客户端断线和内容校验失败释放读取与 admission，不改变原 Store/Session/subject 绑定。上传保持分块传递，不新增完整正文缓存、关闭期限或强制回收。

202 仅表示关闭受理。首次关闭缓存同一 completion，失败进入 `drain_failed` 并保持 cleanup busy、HTTP 诊断和未确认资源；不得在 finally 强制停止 listener 伪装完成。成功关闭后 runner 取消自己的父管道读取并真实退出，即使父管道仍打开；网络断开不代表父进程死亡。丢回复属于原实例未知结果，只能再次观察该实例，不自动重发 shutdown。当前仅有限接口与所属 runner，不代表正式 CLI 停机或 daemon 发现完成。

底层 Store strict-close 未获成功 ACK 时，[原 Store owner](../../packages/agent/src/storage/README.md#store-关闭未确认时的锁归属)保留 Session／恢复／Profile 使用锁，Service 的 `drain_failed` 不能让维护提前接管。[真实共用装配／Client 回归](test/isolated/store-close-ownership.test.ts)保原完成任务和全文，核关闭原错误与同一 completion、存活进程期间维护 `owner_busy`，原 child 实际退出后才允许备份和完整冷读，零新增 Model。该 fixture 的进程退出是测试收尾，不宣称失败关闭已成功或 Worker 线程的完整资格。

[默认Web清理所有权回归](test/isolated/web-fetch-cleanup-ownership.test.ts)使用正式装配、Client、本地固定Provider和实际默认parser；只让所属child的parser JavaScript terminate失败，保原Tool未知及Model恰一次。Service／Runtime均拒绝关闭并保 `drain_failed`、活进程期间维护 `owner_busy`；显式结束该测试child并核实际0及stdout／stderr EOF后，公开备份和只读冷查询保完整原metadata／Command／View／Message／Execution、Model零重放。此可三端运行的源码测试不增加skip，不冒称真实OS API失败；本机结果仍只授macOS实际范围。

[实际 HTTP 与 runner 生命周期测试](test/isolated/lifecycle.test.ts)使用临时 profile/SQLite 和固定本地配置，覆盖闭合身份、空/同源 Origin、Browser 拒绝、慢 JSON 正文、匹配 size/hash 但尚无 EOF 的 chunked 上传取消、完整上传进入发布后的关闭等待、正常/断线/内容不匹配上传、原配置 mutation 发布、慢纯 GET 排空、真实 Store metadata 故障、父管道仍打开时原 PID 退出与同 profile peer 存活、诊断无 Store 退出，以及未确认清理后原进程/HTTP 保留且维护仍 `owner_busy`。上传取消用例保持客户端 socket 打开直到 `closedPromise` 真正完成，再从冷 SQLite 核零导入；这些测试没有调用 Provider/Tool。失败 fixture 最终由测试的所属子进程清理回收，不把 SIGKILL 作为成功停机证据。

[共用进程装配测试](test/isolated/process-service.test.ts)覆盖原 profile 身份、装配过程中迟到的宿主回调替换、冷 Store 零模型执行和损坏 Store 的只读诊断；[Gateway 测试](test/isolated/development-web.test.ts)覆盖重复关闭同一 completion 与 abort 后真实慢读取排空及完整 17 MiB Model 正文的读取/传输中断，[生命周期测试](test/isolated/lifecycle.test.ts)同时保留配对父 EOF/管道存活验证，并通过真实失败宿主 child 证明诊断、Store 和维护锁保留。此共用装配不代表 daemon main 或正式 CLI 命令已经完成。

本切片的共用装配、Gateway、生命周期、paired 与真实 Model metadata 组合回归为 27 项测试、263 条断言；Service typecheck、文档结构/影响和测试 ownership 检查通过。测试只使用临时 profile、固定 Model 或本机兼容端点；17 MiB 正文生成沿用原 Agent 大正文测试的有限等待，不改变产品关闭期限。

装配失败时，只有原资源清理成功才重抛原错误。Runtime 构造后的 Artifact/Store 清理或 HTTP 装配后的 Runtime 清理失败，均抛出有限 `ProcessServiceCleanupError`，其 `code` 为 `process_service_cleanup_unconfirmed`，`phase` 区分 `runtime_assembly/http_assembly`。非枚举 Error cause 保留原错误和有限资源强引用，JSON 仅投影 code/phase；宿主不得发布或记录内部 cause，应保持所属进程和 owner 保活，不能把尚未返回 Service handle 当作资源已经释放。没有重试或重新打开接口。

装配清理回归使用真实隔离 SQLite/Worker：管理工厂故障后实际 Runtime 最终 hook 失败，原 metadata 仍可读且维护返回 `owner_busy`；清理成功保留原错误对象并允许实际备份取得维护锁。Runtime 构造的重复定义错误也验证原 Artifact/Store 成功释放。构造失败后 Artifact/Store 自身 close 再失败的标记分支已实现，本切片未单独注入该底层失败，也未为它增加生产 FactoryPort。

## 显式 daemon

[daemon-main](src/daemon-main.ts) 与 paired [main](src/main.ts) 共用 [process-service](src/process-service.ts) 的一次 Store/Runtime/HTTP 装配。daemon 的启动 stdin 是有限单帧，EOF 不代表退出；原 profile、canonical Workspace、build 和 native owner 在首次启动固定。[私有 daemon 叶子](src/daemon/README.md)只作发现与准确资源所有权，业务仍走公共 Client。默认 endpoint 与显式 socket 保留各自原 record 路径，不把默认地址重新解释成显式地址。

POSIX reservation 的[原 FD 发布与读取序列化](src/daemon/README.md)保留准确 inode、坏记录拒绝和原 5 秒 bootstrap 总期限，不扩展公共协议或读取权限。

启动前以 [web-assets](src/daemon/web-assets.ts) 校验所选三个 Web 文件及闭合 manifest，不执行宿主提供的 assets 模块；restart 的[预检](../../packages/agent/src/sqlite.ts)在目标子进程只读检查已有 Store，零 Runtime/Model。普通 start 直接进入正常装配，Store 打开失败仍保留安全身份与 HTTP 诊断，不把格式预检变为全局 ready 门槛。有限 preflight 回复经闭合 schema 核对原 profile/instance/build；预检不免除随后正常启动准入。Web Gateway 固定封装本构建的 [API Docs](src/api-docs.ts)与完整 OpenAPI，纳入页面内容身份，不接受外部文档覆盖，也不携带认证信息。

最终关闭先封 HTTP 新准入，再关闭 Gateway、abort 并等待所属请求/正文读取，最后关闭 Runtime/Store 与原 native endpoint。装配与清理双失败通过有限 marker 保留资源；[process-failure](src/process-failure.ts)明确保持原进程存活，daemon 不移除 reservation。该分支没有成功 HTTP handle，不能宣称已有诊断 listener 或成功关闭；它只输出 code/phase，不输出原错误、token或资源。

Windows x64 已接当前SID私有pipe/record和准确kernel process HANDLE到同一正式用户链，原16KiB/64连接/5秒bootstrap及HTTP准入保持。候选Daemon和只读preflight在endpoint/Store前取得自身SH/完整文件pin，正常endpoint收尾后才释放；配套Service仍取得独立使用权。原pipe I/O、record或候选Close未确认时，trusted native marker保活并强持原owner；safe漂移拒绝则完成可确认的原HANDLE关闭并保留未知对象。具体安全策略和测试归[Daemon leaf owner](src/daemon/README.md)，[安装版资格链](../../tests/fixtures/unified-agent/windows-daemon-qualification.ts)必须经原kite.exe完成reuse、current切换、真实共享Model、busy/明确cancel、实际原birth退出、冷历史和最终EX。Windows原生尚未执行，Shell/stdio MCP、Native与TUI PTY仍各自独立未闭。

[真实 daemon](test/isolated/daemon-process.test.ts)在临时目录构建所有公开 manifest entry，再运行编译子进程，验证父 EOF 存活、原身份、Cookie Web/API Docs、busy/cancel真实停止、坏 Web/未来 Store 预检保原服务与数据库字节。[装配失败进程](test/isolated/process-cleanup-retention.test.ts)验证双失败后断开父管道仍保活、原锁busy与reservation保留。CLI 的实际编排证据归 [CLI owner](../cli/README.md)。当前本机 macOS 证据不等于 Windows 或正式发行资格；设计理由见[私有 bootstrap Note](../../.agents/notes/implemented/architecture/2026-10-02-daemon-private-bootstrap.md)。

## 显式冷报告恢复

HTTP 与生成的 Client schema 接受 Store 的三类实际回执：`report_resumed` 带实际 Run ID，`report_suppressed` 与 `report_deferred` 的 Run ID 为 null。暂缓另带明确 reason，原报告仍可排队，恢复 Command 自身已 applied；查询原申请返回同一回执，不重新解析配置或启动模型。[实际 HTTP 回归](test/isolated/job-report-resume.test.ts)覆盖冷 SQLite、权限暂缓、物理丢响应、原 ID 查回和重复申请零新轮次。

专用 `POST /v1/sessions/:id/job-reports/:reportCommandId/resume` 只接受原Store和恢复申请commandId，主体由认证派生，调用Runtime的根Session有限 `resumeJobReport`。返回新的 `job.report.resume` Command，receipt说明原报告、实际Run和恢复/抑制事实；受理不表示模型完成。Browser不获得恢复写权限，读取历史、连接及启动不会触发该入口。

默认宿主用专门 `resolveRecoveryRunConfiguration` 固定原manifest中的modelId与Skill选择，并先比较原配置digest，再读取凭据。根 Run 恢复沿用原根工具选择和 Planning/Skill 快照；携带持久 Model/Skill 选择不把它改为 child，只有新建 child binding 才排除 `ask_user`。原模型参数/引用或支持配置变化时局部拒绝；普通默认模型变更不能偷换旧绑定。[配置冷恢复测试](test/isolated/configuration.test.ts)验证原模型与 `ask_user` 定义保留、配置变化在凭据及 Provider 前拒绝；[实际 child 测试](test/isolated/ask-user-configuration.test.ts)另核继承和显式角色都缺少问题工具。Core仍核完整注册manifest和当前afterTurn权限，实际派发仍走原权限/来源检查。没有匹配原版本时保留历史，不自动安装或调用当前默认模型。此能力只恢复已有真实报告的安全推进边界，不宣称一般Run恢复或adapter reconcile已实现。

## 显式 Job 核实

`POST /v1/sessions/:id/commands` 的 `kind:"job.reconcile"` 请求只含 `expectedStoreId`、新 `commandId`、原 `executionId` 与 `expectedResultRevision`；主体来自认证，路径固定原根 Session。`job_reconcile` 能力仅由实际 Runtime 方法发布，不能通过 host capabilities 自报。该接口支持查询某个原 Job，不表示每种 adapter 都可核实。

闭合 `JobReconcileCommand` 区分 accepted/receipt:null 与 applied 的核实回执；`verified` 必须同时具有已知业务结果及监督 ended，其他事实为 unresolved。回执标明 adapter_reconcile 来源，不冒充原实时回执，原 Execution 状态/结果/revision保留。新申请可观察已登记的原 proof；同 ID 查询中不再访问外部任务。当前默认 Shell/MCP 无可靠冷核实能力，普通配置不会自动授予核实权限；可信程序宿主显式提供 `authorizeJobReconcile`，必要时提供精确 `resolveRecoveryJobConfiguration`。配对/daemon 装配透传这些可信函数，JSONC 不提供代码或授权。

[真实 HTTP](test/isolated/job-reconcile.test.ts)核冷 SQLite/外部 ledger、物理丢回应后的原 GET、查询在途的同 ID 回执及 CAS拒绝；网络断开不把核实改成 start，不自动重发。Browser 不获得恢复写权限。

## 显式活动 Run 接续

`POST /v1/sessions/:id/commands` 的 `kind:"run.resume"` 只接受 `expectedStoreId`、`commandId`、`runId`，根 Session 来自路径、主体来自认证。closed schema 拒绝客户端 owner/generation/origin；服务端读取真实 Session generation，同 ID 则取原内部申请的 generation 保持幂等，最终仍由 Core/Store 复核原 Store、主体、Session、Run 和摘要。`run_resume` 只由实际 Runtime 方法发布。它接续安全边界完整的原根 Run：包括仍活动的执行，或已由会话核实记为中断且原私有边界仍有效的执行组；不会创建替代任务。

返回闭合 `ResumeRunResponse`：accepted/null 只表示申请已登记；applied/run_resumed 包含原 Run、原工作 Command 和实际接续边界，仍不表示 Run 完成。默认宿主复用准确 `resolveRecoveryRunConfiguration`，配置、初始化或检查点无法核实时明确拒绝，不改用当前默认绑定。Browser 没有此写权限。物理丢回应只查询原 Command；[真实 HTTP 测试](test/isolated/run-resume.test.ts)使用所属子进程 SIGKILL、固定 Model 和隔离 Store，核对原审批、一次 Tool 效果、同 ID 及其他主体拒绝。完整恢复限制归 [Runtime owner](../../packages/agent/README.md)。

宿主在工作区装配之外注册本地读取工具 `mcp.result.read`。[恢复原轮](src/configuration/create-configuration.ts)使用原 Run 或原子任务载体的工具清单，活动轮重选模型使用当前 Run 的清单。[自动选入](src/configuration/create-run-binding.ts)要求原工具 ID、扩展归属和版本匹配，并继续遵守当前的工具筛选。工作区的 `actualCapabilities` 不包含这项全局注册。原清单只能证明当时选入过该工具，不能恢复远程连接或授予制品访问权。见[原工具清单对照](test/isolated/mcp-source-default-configuration.test.ts)与[目录不可用时的网页审批](test/isolated/web-approval-recovery.test.ts)。

## 会话恢复时的后端状态核实

普通新任务和后续输入经 Runtime 准入时也自动调用同一 Core 核实链路，先校验原请求身份、前驱和上下文，再核原 OS owner。客户端不必先展示错误或要求手动恢复；已落定原 Command 重查不引发核实，历史 GET／SSE 保持只读。自动核实不重放旧效果，未知外部作用仍受原安全边界限制。

`POST /v1/sessions/:sessionId/reconcile` 要求实际 `session_reconciliation` 能力，只接收 `expectedStoreId`、`commandId`、`expectedOwnerGeneration`；主体来自认证，目标必须是原根 Session。观察 generation 仅是 CAS 输入，不授 owner。Core 仍核原 Store／主体、整组状态和原 OS 锁；无遗留工作为 unchanged，原锁被持有为 owner_held，两者不写中断。

reconciled 回执只投影原 Store／Session、Command 和公开 RecoveryReport，内部 fence／lease 不公开；`session.reconcile` 原 Command 可经既有 GET 查询。核实仅结算失去 owner 的状态，保安全接续边界，零 Provider／授权／Tool／Job 派发。GET／SSE 和只读 Web 保持零写入，原 `session.recover` 仍表示明确放弃原执行边界。完整合同归[Core owner](../../packages/agent/src/storage/sqlite/run-resume.README.md#会话恢复时的状态核实)，[真实 HTTP 回归](test/isolated/session-reconciliation.test.ts)核身份、活 owner、原锁丢失、幂等与公开回执。

## 显式遗留执行组中断

`POST /v1/sessions/:id/commands` 的 `kind:"session.recover"` 请求只含 `expectedStoreId`、`commandId` 与 `decision:"interrupt"`；路径固定原根 Session，主体来自认证。`session_recovery` 只由实际 Runtime 方法发布。服务读取真实 owner generation，同 ID 使用原持久申请的内部 fence；客户端不能选择或扩大该权威。Core 仍取得原 OS 锁并在原 Store 事务复核主体、摘要和执行组，不向调用者授予普通 owner。

返回 `RecoverSessionResponse` 的 applied/session_interrupted 回执，只投影准确原 ID 集和观察水位，省略内部 previous/current generation 与 lease。可证明未派发的工作取消，可能已经产生效果的调用保持 unknown，partial 和原结果来源保留；中断不证明外部效果停止。查询原 Command 复用相同公开投影，纯读不再进入恢复。物理丢回应仅查询原 ID，不换 ID 重发。[实际强杀测试](test/isolated/session-recovery.test.ts)覆盖原 Tool ledger 与截断 Model、live/frozen OS lock 拒绝、同 ID 回执稳定及跨 Store/主体/Session 拒绝，零新增 Model、授权或工具效果。私有 fence 与公共原意图的取舍见[决定记录](../../.agents/notes/implemented/architecture/2026-10-03-public-session-interruption-projection.md)。

## 宿主只读诊断

[host-status](src/host-status.ts) 由默认配置工厂的真实装配产生，经 process-service 单独传给 HTTP，不进入 Agent Runtime。`GET /v1/diagnostics/host-status` 的闭合 query 只接受已有 `workspaceId/sessionId`，主体由认证派生。响应固定实际 instance/build/API、profileAccessKey、Store 可用性及原 scope；可选 `host_status` 能力只能由实际 source 发布，普通 capabilities 数组不能自报。缺 Store 仍保留安全诊断，权限段明确 unavailable，不制造空业务对象。

默认 source 只读当前主体的默认/Session 模式和真实 Workspace 信任。Shell 检查不创建 Job/进程/模型：macOS 可信 host 报告 `macos_coalition/darwin_host_boundary` 与闭合 `macos_seatbelt/host_scope`，显式旧 macOS options 报告 `posix_group` 与 `none/unqualified`。available 只表示当前资产及配置选择可用，不代表该请求已获准、GET 已实际核验后代。自定义权限权威无法核实时明确 permission_source_unavailable。未绑定发行 manifest 保持 production:null/release_manifest_not_bound；无 exporter 保持 disabled/exporter_not_configured，不从 buildId、JSONC 或工具目录推导生产资格。

诊断不调用普通 Run resolver、凭据后端、Provider、MCP 或 Skill 扫描，不创建 Workspace/Session/Command/Run，也不修改 SSE 游标。公开 DTO 不包含凭据、路径、endpoint、环境变量、正文或内部 owner。CLI 显式信任的独立 mutation 与诊断 GET 分开；实际派发仍使用原权限和来源门禁。

[真实HTTP诊断](test/isolated/host-status.test.ts)核默认装配、当前控制变化、坏配置、不可用Store、零业务写入/Provider/凭据访问与真实Shell资产；Shell共享检查另由[实际Shell回归](test/isolated/shell-configuration.test.ts)核正常派发不变。

## Skill Workflow 退役

2026-11-02 已完整退役执行实现和客户端入口；六工具、契约编译器、verifier／compensator 与 manual 目录不再注册。旧配置不能启用执行，旧激活请求明确拒绝。普通 Skill 知识和 Planning 的通用 extension input 保留；原记录只读不重放，旧配置仅按维护格式保留原字节。验证归[退役回归](test/isolated/tool-retirement.test.ts)。

## 同源 Skill 知识目录

开发和生产客户端的默认进程在 [Service 初始化](src/process-service.ts)时通过[系统技能发布器](src/system-skills.ts)从应用注册表及已核验的 [Office 资源](../../packages/office/README.md)构造内容快照，发布到用户配置文件旁的 `skills/.system/<技能名>/`，不从该目录发现技能。正式版把安装包构建标识随技能一起写入 `.installed-build`，首次启动或标识变化时整套发布。开发版忽略构建标识，按技能文件集及内容判断变化，相同时保留正式版记录。同一用户的进程通过 `.system-skill-sync/lock.sqlite` 的 SQLite 写锁串行同步，最多等待 10 秒，取得锁后再校验完整目录，匹配时不重写技能，缺失或损坏时全量修复。发布时先在同卷临时目录写入并校验完整文件集，再移走旧目录并发布新目录，成功后清理旧副本。清理失败只记录警告，后续启动确认当前技能完整后重试清理受管工作目录。两次改名之间路径可能短暂不可用。发布失败且目标仍为空时尝试回滚，回滚失败保留备份。拒绝使用链接目录。安装器启动命令随当前宿主装配，不进入落盘版本。程序化注入的自定义宿主仍自行选择是否提供系统目录。

[Service](src/skill-source.ts) 将内置技能和外置技能绑定到同一套 [Agent 加载接口](../../packages/agent/src/skills/loader.ts)，继续按来源核对宿主能力、Profile 访问和安装快照。内置目录中的 `directory` 只与当次服务绑定的技能 ID 和版本配对。加载时校验本地入口，Shell 使用已核验的安装器和 Office 程序入口。见[安装、升级和恢复测试](test/isolated/system-skills.test.ts)。

本地 `load_skill` 成功后，[装配](src/assembly.ts)返回原始正文与真实目录。[目录绑定](src/skill-directories.ts)由本次 Run 持有，搜索或预览不会建立绑定。工作区外已加载目录内的文件按绝对路径进入 [Files](../../packages/agent/src/tools/full-access-files.ts)，读取、写入和编辑按实际文件身份和版本处理，不生成 Markdown 资源映射。目录之外沿用普通权限。删除和脚本执行仍经 Shell。见[设计取舍](../../.agents/notes/implemented/simplification/2026-12-07-read-skill-files-with-read-file.md)。

受管包的共享资料沿原插件安装快照读取。[Skill 装配](src/skill-source.ts)把单个已安装技能绑定到准确包根及文件清单，[清单读取器](src/installed-user-skills.ts)在知识读取作用域内复核包内容摘要。共享资料清单读取上限为 16 MiB；超限只让共享资料不可用，技能正文仍可加载。技能目录之外的共享资料按包内真实路径定位，核对清单和原始字节摘要，只允许读取。冷恢复只重绑原快照。安装后缺失、替换、链接、清单异常及越界用隔离包验证。[受管包与恢复回归](test/isolated/agent-plugin-portable-skill.test.ts)

[项目技能发现](src/project-skills.ts)在目录查询和运行绑定时检查项目 `.kite-code/skills/` 的直接子目录，以目录名为 ID。已有配置的 ID 或路径优先，跳过链接、隐藏目录和用户配置根，不写入配置。加载时复核当前来源与启用状态。[发现回归](test/isolated/project-skills.test.ts)

桌面端默认主任务在主动搜索、项目诊断或加载新 ID 时重新扫描当前项目。启动时的绑定和当前配置都保留 ID 与路径优先权。仅当前仍允许的新增项目目录参与这次读取。首次核实后绑定正文摘要，搜索与加载之间替换文件会返回 `skill_version_changed`。能力与安全路径校验保持不变。显式选择、子任务和原任务恢复不扩展范围，系统目录和原选择快照保持不变。[同轮安装和卸载回归](test/isolated/skill-selection.test.ts)

配置技能的空路径按无效配置处理，不读取根目录的 `SKILL.md`。显式路径 `.` 仍指向配置根目录。项目技能目录将用户安装的插件技能标记为用户来源。该来源供桌面引用菜单显示，技能可用性仍按项目目录的准入条件核验。

配对桌面服务按已登记工作区读取技能摘要，无需先建立会话执行授权。目录版本绑定当前项目身份、外部读取范围和授权修订。工作树切换留下的旧根身份不影响目录读取，显式撤销和外部读取范围变化仍受检查。读取目录不修改授权记录。已禁用项目技能可在配对桌面目录保留名称和说明，但不进入可执行技能集合。

[Workspace 装配](src/assembly.ts)按实际注册来源判断内置身份。首轮内置摘要以 `skills.catalogue.builtin` 进入系统上下文。工具搜索与[技能搜索](src/skill-search.ts)同时开放时，新会话只声明 `search_tools`，`type=skill` 绑定原 `skills.search`。独立技能入口及旧会话的原绑定保留。每个新 Run 根据配置和继承范围重新选择来源，按关键词和启用状态筛选外部技能。下一页游标绑定查询与匹配条目的 ID、版本。只返回摘要及项目目录，正文和资料另行核验。[动态发现回归](test/isolated/skill-selection.test.ts)

[Windows 受控 Responses 回归](test/isolated/skill-compression-window.test.ts)沿实际 Runtime、SQLite 与 SDK 核对「你好」和 PDF 请求。内置目录编码为 `developer`，未搜索的项目目录和描述中的标签不进入模型请求。问候回合零技能调用，PDF 回合先保存一次成功读取，再向后继模型提供一份正文。未披露的外部描述和正文变化不改变已封存请求。

默认装配从 Runtime 取得冻结选区内的已提交读取回执。装配时再核技能真实来源、选择、绑定与声明路径，并取得正文，资料沿普通文件读取记录保留。适配器读出内容到 Store 提交之间，兄弟调用仍使用原封存来源。已确认的普通原生工作区 `files.read` 使用原路由与该会话已保存的根目录指令，附件、Plan、PDF、外部文件及效果工具沿完整派发合同。[同定义实际路由回归](test/isolated/assembly-http.test.ts)

默认恢复装配核对当前可信根、规范来源、选择及未固定资格。根普通 Model 尚未派发或已退役时，可为同源正文变化重组。后继 Model 已成功时，[恢复装配](src/configuration/create-run-binding.ts)按原来源重新捕获已加载的项目 Skill，逐项核对该 Model 封存的正文及目录、资源路径说明。文档版本和模型所见正文各自计算摘要。目录中未参与该决策的 Skill 以原封存的可见目录核对。符合条件的版本用于重算原配置 CAS，实际读取仍核当前文件和权限。安装项、固定摘要、根变化及缺少原来源证明的记录继续完整核配置。 [恢复 owner](../../packages/agent/src/storage/sqlite/run-resume.README.md) [冷恢复回归](test/isolated/run-resume.test.ts)

桌面主进程使用[技能安装器](src/skill-marketplace.ts)的 showDocument 打开或定位独立安装的用户技能。安装器按技能名与卸载串行，在受管根目录内核验当前版本后将 `SKILL.md` 路径交给宿主回调。

用户级正文预览使用独立 `user_skill_document` capability 与 `GET /v1/config/user/skills/document`，参数仅为 Store、技能ID、正文版本及目录revision。`readUserDocument` 沿同一用户配置和已核来源重新发现，拒绝旧revision、换版、已禁用、未发现及重复来源，只返回准确身份与最多1MiB UTF-8正文；不接收路径，不返回资源入口。缺少执行依赖仍可阅读说明，原 `load/resource` 的依赖检查保持。目录分页仍只传元数据，读取正文不创建 Session、Run、Command、模型请求或技能激活。实现与持续取舍见[正文预览决定](../../.agents/notes/implemented/feature/2026-11-04-native-skill-document-preview.md)。

macOS 配对 Desktop 通过[随包程序的权限检查](src/computer-access.ts)读取辅助功能状态。用户和工作区技能目录、技能加载及随包程序派发按实际权限检查 `computer-use`，启用提交另行复核。程序缺失、检查异常或未授权均按不可用处理，临时拒绝不写入用户停用列表。用户目录用 `macos.accessibility` 表达 macOS 权限要求和缺失状态，即使用户手动停用技能也独立核对。用户主动请求引导时，配对启动器复核随包资产，仅在辅助功能明确被拒时执行固定的 `permissions --guide`，引导结果不作为授权凭据。原任务恢复沿用原选择。

配对 Desktop 可通过私有用户 Skill 启停入口提交准确 Store、完整用户目录 revision、技能 ID 和目标状态。Service 复核目录后使用用户配置的 ETag 写入 `disabledSkillIds`，对原用户配置中的显式停用亦可重新启用。管理目录和引用候选使用当前启用状态。模型保留原本符合宿主能力和任务选择的摘要，单项开关由[开关检查](src/control-settings.ts)在加载、技能资料读取和历史知识刷新时复核。项目以登记的工作区内路径核对当前配置，受管插件以安装记录和组件开关核对。停用时保留历史回执，不重新读取正文。见[同会话启停](test/isolated/skill-selection.test.ts)和[插件资料回归](test/isolated/agent-plugin-portable-skill.test.ts)。

Browser 工具在授权和执行时读取当前开关，技能加载和资源读取独立检查，电脑操控随包程序在 Shell 派发时复核。普通历史和恢复使用原记录，不从旧记录授予新调用权限。见[同会话回归](test/isolated/browser-configuration.test.ts)。目录仍显示可读取的停用项元数据，正文与资源绑定仅用于启用项。配对桌面仅对已登记的工作区内项目技能保留停用摘要，用户和宿主显式停用的配置路径仍遵循原不读取约束。原任务恢复依照封存选择。[用户目录回归](test/isolated/user-skill-catalogue.test.ts)

[assembly](src/assembly.ts) 的 `skills.load` 将内部参数 `id` 映射为 `skill_id`，读取资源时通过 `read_file` 传递路径。公开 schema 不接收 `version` 或 `description`。宿主调用保留可选版本并继续验证准确来源。多余字段沿闭合 schema 返回准确校验失败，未进入 SkillSource；后续调用使用当前 schema 继续。已有历史输入及封存请求保留原记录，不因字段移除而改写或重发，Tool／Protocol 版本保持。执行描述仅由 [Browser 工具](../../packages/agent/src/tools/browser/README.md)声明。

2026-10-31 参数收窄验证：[装配](test/isolated/assembly.test.ts)与[paired SDK／HTTP](test/isolated/assembly-http.test.ts)核公开及内部 schema 均无该字段、无描述正常读取、多余字段零派发失败后继续，以及原输入在存储、后续模型历史和公开 GET 中保留。相关 Service／CLI／Builtin 8文件38项通过，Service／Agent／CLI类型、定向格式与文档检查通过；这些是本地受控 Provider 及真实 Service HTTP 证据，本轮未调用真实模型或操作用户客户端。

[skill-source.ts](src/skill-source.ts)为 Workspace、全局用户目录和 Run 装配组合原配置知识与产品全局内置 `browser-use`。内置正文／资源来自 [Agent 不可变资产](../../packages/agent/src/skills/builtin.ts)，安装元数据始终存在，不以当前 Tool 选择作为是否安装的判断，也不依赖项目或用户 Skill 目录。读取目录无需创建配置根或改写用户配置。[默认装配](src/configuration/create-configuration.ts)在配对浏览器执行器可用时向[技能目录](src/skill-catalogue.ts)提供 `browser.execute`。全局目录按用户工具选择过滤，工作区目录还应用项目限制。工具未选、停用或缺少执行器时，已启用的技能保留元数据并标为 `unavailable`／`skill_capability_missing`。正文和资源加载仍交叉检查宿主允许集、实际 Tool 选择及调用者本次能力。可用项才进入默认 Run 知识绑定，显式选择缺依赖的内置项准确失败。[装配回归](test/isolated/browser-execution-configuration.test.ts)核对两种目录和实际执行绑定。

配置 Skill 继续沿原真实配置解析。禁用项不读文件；缺文件、路径越界、重复物理位置、digest 变化、不支持 options 与缺能力按配置 ID 标记局部不可用。默认 Run 只绑定实际可用项并保存相同配置子集，显式名称/ID选择基于全部已知条目消歧，不能因坏项而悄悄改选同名可用项。child 只在父快照准确 ID 范围内选择；父 `requested:null` 的默认项，在子目录明确标记 `skill_capability_missing` 时可省略，不给子角色补工具。显式选择、空数组、未知／禁用／损坏项和绑定后的 canonical 文件目标变化继续按准确原选择处理，冻结恢复不以新目录改写旧事实。单命令 requested 最多256项保持公开契约，默认解析出的 resolvedIds 不套此请求数量限制。[能力继承回归](test/isolated/child-skill-capability-inheritance.test.ts)核真实默认浏览器知识、所有子角色的交互能力交集、显式缺依赖与坏项拒绝；持久理由归[子配置修正](../../.agents/notes/implemented/bug-fix/2026-11-05-child-preparation-acceptance.md)。

内置 Office Skill 的目录和运行快照按 `office.*` 配置 ID 绑定，`load_skill` 将其解析到对应的 `builtin:office.*` 来源。OfficeCLI 的三个基础技能沿用 `office.docx`、`office.xlsx` 和 `office.pptx`，其他 OfficeCLI 技能各有独立 ID，`office.pdf` 沿用 PDF 来源。内置项可与用户同名 Skill 共存。默认受管 Shell 从[进程装配](src/process-service.ts)取得 `KITE_OFFICE_SKILLS_DIR` 及对应只读范围，OfficeCLI 命令从当前 Shell 环境解析并沿原权限执行。参见 [Office 资源](../../packages/agent/src/tools/documents/README.md#内置-office-skills)。

默认 Shell 不注入文档助手、任务草稿和输出目录变量。办公技能使用普通文件路径。

每次发现仍重新读取全部启用位置及内容版本；独立位置的 I/O 每批最多四项并发，结果按原配置顺序汇总后才发布绑定。完成顺序不决定重复物理位置的配置身份，原首项即使 digest 不匹配也保留其 ID，并将双方标为重复不可用。分页不缓存发现结果，后续页仍核当前字节与完整 revision。[目录测试](test/isolated/skill-catalogue.test.ts)覆盖同批别名、跨批重复、禁用项及新版本拒绝旧绑定；[Run 选择测试](test/isolated/skill-selection.test.ts)核准确 root/child 继承。

默认 Service 在主对话启用[会话前缀](../../packages/agent/src/runtime/session-prefix.ts)。首份已派发的业务请求固定系统来源和公开工具定义，当前工作目录变化通过用户级消息追加。后续请求复用当前历史分支的消息，压缩后以新摘要和保留消息重新开始。运行时仍检查当前工具绑定和权限。停用技能后只允许沿用窗口内已核验的读取结果，重复加载确认不能单独恢复已压缩的正文。

默认 Service 通过[用户与项目指令](src/instruction-sources.ts)按用户配置目录、实际执行根、工作区内目标目录链发现两种可选文件。授权后调用 `discoverInstructions`，返回适用来源和绑定该次发现的 `activate`。常规派发提交后才激活。写入或 Shell 因新规则主动要求重新决策时，在撤回该次决策时激活。冷恢复从封存的来源和后续已确认的工具回执选择会话快照，不扫描当前目录。全局来源独立于 Profile。会话首次发现后复用同一目录的文件和缺失快照，关联工作树按根与宿主身份隔离。读取只允许实际根下非链接路径。模型按用户角色接收，工作区不可用时不以当前缺失状态初始化项目根。产品语义见[模型与配置](../../docs/handbook/features/models-and-configuration.md)，验证见[组装](test/isolated/assembly.test.ts)与[实际 HTTP 请求](test/isolated/assembly-http.test.ts)。

配置源使用同一[Agent 知识读取作用域](../../packages/agent/src/platform/knowledge-reads.ts)，资源 owner 独立于重建的 metadata Map。会话初始项目指令和 Run 的 Skill 正文／资源读取沿原 assembly disposer 结算，准备失败沿现有 `ConfigurationPreparationCleanupError` 移交实际资源和两原错误。正文、目录、编译和取消 catch 先透传关闭未知；普通坏文件、缺能力和版本拒绝仍局部处理。Service 只组合原接口与错误，不执行知识文件 I/O 或建立第二份资源策略。

默认装配提供 [skillCatalogue source](src/skill-catalogue.ts)，Service 仅在实际 source 存在时发布 `skill_catalogue`。`GET /v1/workspaces/:id/skills?storeId=&afterId=&revision=&limit=&byteLimit=` 在原 Store、实际 Workspace 和持久信任范围下返回闭合 `SkillCataloguePage`：可用性、revision、metadata/status entries、nextAfterId 与 complete。没有source明确unavailable；坏配置不是空目录。响应没有正文、路径、凭据、任意宿主配置或 Workflow 契约，不构造 Run 或调用 Model/vault/Shell/MCP。

Native 全局设置使用同一 source 的独立 `listUser(context)` 与 `user_skill_catalogue` capability。`GET /v1/config/user/skills?storeId=&afterId=&revision=&limit=&byteLimit=` 返回闭合 `UserSkillCataloguePage`：固定 `scope:user`，不含 Session／Workspace 身份或 Workflow 投影，`source.scope` 也只接受 user。它合并 defaults、同一用户配置适配器与可信宿主 explicit，读取用户配置文件所在根及已有 Profile `skills` root 中明确配置的位置，并纳入下述专用安装目录；不读取项目 JSONC、Workspace、trust 或项目指令，不扫描 home，也不创建隐藏 Session／Workspace。相对路径按用户配置目录解析，越界或 symlink 目标局部不可用。缺少配置且无用户 Skill 项时仍返回全局内置元数据，不创建目录；坏用户 JSONC 继续明确 unavailable。Workspace API 保留其工作区信任门禁。

[会话 MCP 技能](src/mcp-skills.ts)随已选中的活动 MCP 连接按需发现。默认 Run 的 `search_tools(type=skill)` 合并本地与远端摘要，返回 `source=mcp`、服务名、动态标志和按服务 ID 与 URI 产生的 `mcp-skill.` 标识。仅登记通过查询、启停和分页筛选且实际返回的远端 ID。无效游标不会产生新选择，同一 Run 内并发搜索保留各自返回的有效项。成功刷新后撤回已移除或变更的条目。服务明确拒绝时保留其他匹配并报告不完整，远端结果未知时沿用原有未知结果处理。显式技能选择、继承的技能快照和只读子任务不自动扩展。连接标识、清单摘要和读取选择只在当前 Run 内生效，新的 Run 需要重新搜索。

`load_skill` 按本次目录读取入口，固定清单中的配套文件返回 `mcp-file.` 标识，可用同一工具读取文本。两类读取均通过[独立 MCP 资源授权](../../packages/agent/src/mcp/README.md)，不把 URI 交给本机文件工具。服务内容只进入普通工具结果，重新构建上下文不拉取远端内容，也不向系统消息、工具定义或安装目录发布远端条目。

[用户技能发现](src/installed-user-skills.ts)扫描用户配置文件所在目录的 `skills`，条目 ID 为 `user-skill.<slug>`，来源为 `user/.kite-code`。默认宿主显式提供 `~/.agents`，同时扫描其 `skills` 子目录，条目 ID 为 `agents-skill.<slug>`，来源为 `user/.agents`。使用自定义配置文件的宿主仅在显式提供 `agentsRoot` 时扫描该来源。两个来源独立启停，子任务和恢复按原 ID 与摘要绑定。Service 只接纳直接子目录中的普通 `SKILL.md`，跳过暂存、未发布入口和链接。显式配置优先保留原配置 ID 或原位置。对安装项的可信读取根限于该技能目录。用户目录、正文和可信 Workspace 目录共用现有 reader 与 revision 校验。

默认 Run 自动发现的个人或项目技能在运行中失效时，搜索和被动上下文采集跳过该项。项目技能按发现 ID 排除配置已有的 ID，显式停用和版本约束仍生效。按已绑定 ID 加载或读取资料仍校验原绑定，显式选择、继承和恢复保持严格校验。项目技能的替换版本在当前 Run 不参与搜索，明确选择也不自动换版。新 Run 重新发现可用版本。个人技能更新不会重写会话已发送的消息、工具定义和内置目录前缀。

新 Run 在原 Skill 选择前解析本机已发布条目，保存选中条目的配置 ID、路径和正文 digest。运行中读取、子任务与恢复按原绑定核对，缺失当前绑定的旧记录拒绝恢复。安装和目录读取不生成业务 Command。模型读取和配套资源继续经过原任务权限与内容身份检查。桌面的网络和发布处理见 [Desktop owner](../desktop/docs/planning-and-settings.md#用户技能添加与卸载)。

2026-11-12，本机 macOS arm64 上五个 Service 测试文件共 27 项通过。覆盖[用户 HTTP](test/isolated/user-skill-catalogue.test.ts)的目录刷新与版本绑定预览、[可信工作区 HTTP](test/isolated/skill-catalogue.test.ts)和[任务选择](test/isolated/skill-selection.test.ts)的同源发现、[装配](test/isolated/assembly.test.ts)的配套文件准入，以及[子任务能力继承](test/isolated/child-skill-capability-inheritance.test.ts)。受控 Provider 下根任务与子任务沿原绑定，后续安装不进入原任务恢复，原正文变化在读取凭据和调用 Provider 前拒绝。

该任务外目录实例保有独立知识作用域；`dispose()` 封新调用，等待本实例已进入的用户／Workspace list，然后结算同一 owner，失败不随后续请求重建而丢失。`startService` 将其接到原 `beforeResourceClose`；HTTP 读取尚在途时也不能先扫描一次失败集合就释放 Store／Profile。目录关闭未确认不会返回普通 unavailable 来表示收尾成功，服务关闭失败与维护锁保留。知识作用域与目录保留集合报告同一错误对象时，目录dispose按对象身份去重并原样抛出，保留原unknown错误码；不同错误仍以Aggregate保全部原因，不合并独立失败或释放未确认的资源。

默认每项另返回有限 `source` 或 null：配置位置在工作区 `.agents/skills`、`.kite-code/skills` 或其他位置分别为 project/.agents、project/.kite-code、project/configured；已准入的 profile Skills 为 user/profile。来源描述目录类别，禁用的显式配置项不读取文件。全局内置项没有用户／项目配置位置，`source:null`；越界、非法或不能确定的配置位置也为 null。旧 producer 可省略新字段，消费者明确显示来源未记录。该信息参与原目录 revision。

目录按配置 ID 排序，默认每页 128 KiB，可指定正安全整数 `limit` 或至多 1 MiB 的 `byteLimit`。分页逐项累计 JSON 的 UTF-8 字节，加上包络、逗号及游标。单项放不下时返回 413，条目和字段保持完整。revision 涵盖原主体、Store、Workspace、信任身份与版本、Skill 配置、能力及完整目录版本状态。后续页必须携原 revision，实际变化（包括配置变坏）返回 409。未知 `afterId` 被拒绝。读取不提供与外部文件写者的原子事务，也不预订未来执行版本。

用户目录复用相同排序、revision／cursor 和字节分页合同；其 revision 仅含用户主体、Store、用户 Skill 配置、能力及完整目录版本状态，不绑定当前 Session、Workspace 或信任观察。用户来源分类沿用户根的 `.agents/skills`、`.kite-code/skills`、其他配置位置与 Profile 分别返回 user/.agents、user/.kite-code、user/configured、user/profile，绝不输出项目行。[用户源反例](test/isolated/user-skill-catalogue.test.ts)核无 Workspace／permission 访问、306 条原用户行加全局内置行的完整分页、项目路径和 symlink 越界、零正文／路径泄漏、坏用户配置恢复及关闭后拒绝；[全局设置 HTTP](test/isolated/user-settings-global.test.ts)核默认 Service／Client 在无 Workspace／Session 时读取同一用户目录。

[完整关闭未知调用者](test/isolated/knowledge-cleanup-ownership.test.ts)沿正式 Service／Client 验证必选 Skill 准备、实际 Tool 取消、普通目录、在途目录关闭。故障只在实际原资源 close 边界拒绝；活进程公开维护拒绝，自有 child 实际0和双 EOF 后才备份并完整冷读零 Model。原正常项目指令、目录、配置、取消与完整包回归保持。具体原红、准确输入及有限平台资格归[知识收尾进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13同源知识读取与正式目录收尾)，不提升为全资源／RSS或阶段退出。

## 默认 Task 的源码外资格

默认 Service 在 `spawn_agent` 或空闲子 Agent 续作创建派发时核验并封存自动汇总许可。报告到达后沿原派发使用许可，工作区信任变更后的续轮工具仍按当前权限审批。可信宿主可以采用交付时复核策略，已有许可沿封存的方式处理。 [默认后续轮回归](test/isolated/default-after-turn.test.ts)

[task-packaged-default](test/isolated/task-packaged-default.test.ts)通过公开 terminal builder 与实际默认 paired Service，在独立 HOME/profile/cwd 和源码树外制品中验证 `task.spawn` 默认协作。原 Tool 与 carrier 各自经过准确内部记录授权，child 效果保留普通门禁。测试断言父轮先结束时，子结果生成一条具名输入供客户端展示并开启唯一后续 Run，模型收到完整 108042 UTF-8 字节和准确 Source。测试同时核对 bodyHash、查询后的 Run／Job／Provider 调用次数、两端关闭后的所属 PID 与封存 manifest。

这个实际默认制品证据补齐此前仅 SDK/配置夹具的范围；[默认后续轮](test/isolated/default-after-turn.test.ts)另核计划来源与单槽普通协作，[计划后继证明](test/isolated/planning-successor-proof.test.ts)核旧来源拒绝。事务丢响应与热冷 A/B 配置由 Agent Core 测试负责。以上为本机受控 compatible Provider/Runtime 与源码外默认制品证据，不等同真实付费 Provider、跨平台全部组合或整项目 V1.3 退出。

## 只读会话运行日志

默认 process-service 将选定 Store 的 `readSessionLogs` 绑定到独立 trusted `SessionLogsSource`，实际存在时才发布 `session_logs`。`GET /v1/sessions/:id/logs?storeId=&afterCursor=&upperCursor?&limit?` 是认证只读接口；subject 只来自 Service，query 不接受主体、payload、路径或任意 filters。第一页取实际 global 上界，后续显式沿原上界和 last cursor 读取，最多 200 条及 512KiB。严格 Decimal64、原 root creator、Session、Store、保留边界和 scope 由 Core owner 核对；after 小于 replayFloor 返回 410，不能伪造完整的局部页。成功及错误响应保持 no-store/nosniff。

闭合 DTO 仅含事件顺序、写入时的时间/状态、类别、固定摘要和有限关联 details。旧、未来或坏私有 metadata 局部 unavailable；普通 ChangeEvent/SSE 仍只取原 payload。准确 Model 导航由实际原 Model/input/ref/command/root-work 的私有绑定复核，漂移后为 null，不能用摘要或当前状态构造链接。它只打开既有输入确认，不授予读取或执行权限。Gateway 固定原 page/instance/build/Store，Cookie-only GET 前后核实际 admitted identity；Native token、内部 owner、Artifact 描述与原请求不进入日志。

[真实 session-logs](test/isolated/session-logs.test.ts) 3/78/0fail 与最终六文件 22/413/0fail 证明 >200 实际事件、固定上界与并发新事实、认证/subject/Store/query 拒绝、冷只读原页和取消观察零业务写。Decimal64/保留边界 probe 明确使用 SQL fault injection。实际默认 paired main 没有 custom configure，完整 >64KiB 请求、原项目来源和准确 Model 导航经 Native/Cookie/typed reader 验证；原来源改变后冷读取仍保持原 request/metadata，Provider 始终一次，两次所属进程正常结束。首页包含真实 UI 的 optional undefined 参数形状；SDK 不把 undefined 序列化为 query 值。完整 Core foreign-subject 导航证据单独归[日志 owner](../../packages/agent/src/storage/sqlite/session-logs.README.md)。当前为本机 macOS 默认源码 main 资格，不外推源码外制品、原生浏览器或三平台。

原生 in-app Browser 的实际观察另归 [Web owner](../web/README.md#按需-runtime-logs)：真实 API/core 来源、刷新和 narrow keyboard/pointer、原 Model 完整 189 字节正文二次确认、两个实际 Shell Job 观察均已有独立现场证据。该范围不扩大这里的 source-main HTTP 资格，也不冒充 installed launcher、其他浏览器或三平台。

## Browser 文件恢复点只读观察

Cookie gateway只在actual `builtin.files`三个Query@1均可用时提供`file_checkpoints`，固定GET目录`/browser/v1/sessions/:id/file-checkpoints`、`/:pointId`详情和`/:pointId/restores/:restoreId`原状态。宿主从认证当前Store/S/W包裹闭合payload，不接受任意extension/query/action/version或额外/重复参数。point的原boundary保留originalStore/Session/Run/selection/trigger，parent Fork点不重标为当前Session。

目录默认50/max200，以准确point key分页，满页可有next后再读最后空页，没有冻结上界。详情在Service实际只读完整Artifact EOF/hash/size与当前文件baseline，protected/conflict/unavailable保原原因；不是下载/打开文件或批准入口。status分开journal null/blocked/v1/v2与准确carrier id/status/resultRevision，journal不含originStore就不补造。新v2 rootWorkSeq/可空expected/confirmedPost闭合，旧v1不回填。BrowserClient三个具名方法静态校验DTO、Decimal64上界、准确目标、完整bytes和取消；没有Native bearer fallback或媒体路由。

[真实Cookie/默认main](test/isolated/file-checkpoint-browser.test.ts)与SDK负例/邻接当前七文件29/570/0，目录全量/空尾、foreign、未来Query、protected与零Provider/Command/Execution/cursor/文件修改均保留。DOM及当前compiled IAB现场归[Web owner](../web/README.md)，读取会检查文件但不产生文件效果；真实现场不外推三平台、Fork/newStore浏览器或恢复执行UI。

## Native Files 恢复事实只读接口

Native `file_recovery` 仅在实际唯一 `builtin.files` 登记 `files.checkpoints`、`files.checkpoint.detail`、`files.checkpoint.restore-status`、`files.checkpoint.recovery-boundary` 四项 Query `@1` 时提供；调用者传入 capabilities 不能覆盖此技术门禁。固定 Bearer GET 为 `/v1/sessions/:sessionId/file-checkpoints`、`/:pointId`、`/:pointId/restores/:restoreId`、`/:pointId/recovery-boundary`。列表复用默认50/max200的keyset；其余路径不接受query，全部拒绝重复/额外参数、非法ID或调用者指定query/version/subject。当前主体由host固定，四Query实际核当前执行组读取scope，不要求执行组静止，也不授予恢复执行权。

前三响应复用 `FileCheckpointPage`、`FileCheckpointDetail`、`FileRestoreStatus` 的当前观察与原来源分离合同。新的平铺 `FileCheckpointRecoveryBoundary` 保存当前Store/Session/Workspace/contextSelectionId、原checkpoint，以及当前selected历史中的准确boundary/trigger aliases；原checkpoint身份不重标。Native wrapper前后复核实际Store/Session/Workspace，boundary另核同一selector，leaf独立核完整membership及contextRevision。文件postimage冲突不会凭空否定session-only边界，也不把该边界解释为code可恢复或Artifact读取授权。

[实际默认Native资格](test/isolated/file-recovery-native.test.ts)通过普通两Run Files writes、两层Fork、原point与当前别名、完整原媒体scope拒绝、保留/排除trigger的新selector、外部postimage冲突、真实foreign creator Session、冷读取与非法HTTP参数验证接口。[SDK契约资格](../../packages/client/test/isolated/file-recovery.test.ts)另核closedDTO、64位序列、能力拒绝、准确目标、取消及连接代次。这里没有two-leg执行Endpoint；恢复仍经现有普通Action/Fork和独立授权，Native持久三范围消费者另行实施。Browser仍只提供原三个Cookie GET与`file_checkpoints`，不获得新boundary或恢复写入入口。

## HTTP OAuth 与原认证结果

会话内 OAuth Job 确认成功后，原 HTTP 连接只在下一次独立准入的请求前重新绑定该工作区凭据。原调用不重放；新绑定仍复核原 Store、Session、连接 Execution、Server 与配置，绑定失败不发送请求。用户级管理凭据不从会话登录结果借用。

当前 Service 的复跑入口见[MCP OAuth 会话](test/isolated/mcp-oauth-session.test.ts)、[用户 MCP 管理](test/isolated/user-mcp-management.test.ts)。

2026-11-02 Windows x64／Bun1.4.3，按用户最新要求以 MCP 主流程收尾：添加、实际 OAuth 协议与回跳、独立审批、连接／重连、工具调用、取消／停止和冷启动／备份恢复沿本机隔离 Service、Node 与真实 PTY 的已完成完整文件验证。原37份失败文件均已取得定向完整文件通过证据。修复包括自有私有 TEMP、普通 Workspace scope 发布、Node Windows access 资产、真实 ACL／reparse 反例和平台原生进程证据；测试等待沿实测成本设置，未改产品时限、工具／协议版本或原权限门禁。

扩展清单第一轮执行96／126文件，94通过／2失败。来源增删 PTY 把历史正文中的 saved 误当成当前查询完成，已改为准确原申请／Store／Session 的面板终态等待，并整文件复验通过；冷连接夹具的 Windows 制品构建等待由30秒对齐为120秒，业务与清理期限保持，原冷连接主流程的完整通过证据继续适用。第二轮完成19文件／0失败，含该来源增删和工具完整元数据的暖冷 PTY；用户随后明确不再扩大测试，两轮协调进程已停止，自有子进程退出确认；完整126文件未完成，不作为全量或其他平台／发行资格。清屏保留导出输入的实际修复与原合同核对归[TUI owner](../../packages/ui/src/tui/README.md)。本机原始证据已缺失。

### 自定义 MCP 表单与启动配置

用户设置的 Add 支持闭合结构化声明：STDIO 的 `command`、`args`、`env`、`envPassthrough`、`cwd`；HTTP 的 `url`、`bearerTokenEnv`、`headers`、`headersFromEnv`。Main、Service 和 SQL HostMutation 复核同一[非秘密声明语法](../../packages/agent/src/config/mcp-entry.ts)，请求和冷回执保原字段与摘要，不增加公开协议／工具版本。现有的 Session 来源添加 Action 保留原声明输入。实际发布仍经完整 Source CAS、准确 creation marker 与原 HostMutation 回执。

模型目录移除 `propose_mcp_source`，默认 Service 拒绝配置或恢复旧 `mcp.source.register` 工具。已有来源继续通过模型的来源目录和连接能力使用。原用户设置、插件和项目来源走各自的配置入口及授权。[装配与恢复回归](test/isolated/mcp-source-default-configuration.test.ts)

[启动配置](src/mcp-launch-configuration.ts)仅在保存时将明确命令名解析为宿主 PATH 中的准确程序，忽略当前目录和相对 PATH 项，并展开 `~/` 工作目录；不执行命令或安装依赖。Windows `npx`／`npm` 的已知安装布局转换为准确 Node `.exe` 与 CLI 脚本 argv，任意批处理包装器继续拒绝；底层 port 仍只接收绝对程序和独立 argv。保留绝对调用路径（例如 Python 虚拟环境的解释器链接）而不是用 realpath 替换；当两者不同，仅可信用户入口将解析出的 canonical target 一起存入用户来源并纳入来源/传输摘要，派发前与 Darwin/Windows guardian 启动前复核，目标变化拒绝且不会自动回退到另一程序。配置只接受当前格式，旧声明拒绝读取并保留原文件。用户设置的 `server/discover` 使用连接的初始化期限，STDIO 为 60 秒，HTTP 为 10 秒。SDK 请求超时映射为连接超时提示。原取消和已停止／未知资源语义不变。[STDIO 回归](test/isolated/user-mcp-stdio.test.ts)通过受管进程验证 1.8 秒后返回发现结果仍可读取工具目录并断开连接。 插件目录经同一个启动配置解析器进入 Electron Main。运行时校验直接引用 MCP 声明模块，[Node 打包回归](../desktop/test/isolated/native-mcp-input-node.test.ts)核对插件目录能从独立 CJS 制品启动。

环境引用只对用户来源开放；项目条目不能借普通来源批准读取宿主环境。读取列表不读取这些变量或 Vault；HTTP 的 `environment` 策略只说明引用已配置，不冒充已登录，也不自动获得 OAuth 资格。原连接经过准确准入及 freshness 检查后，私有 port 才按所列名称读取：STDIO 除显式变量外只加入固定平台运行所需 PATH、HOME／USERPROFILE、临时目录与 Windows 系统目录变量；HTTP 只解析明确 Bearer／标头名称，协议保留标头与重复键拒绝。敏感 literal 键、proxy／loader/runtime 注入名仍拒绝，环境读取到的值不进入配置、SQL、journal、registry或普通结果。变量缺失保持零对应 RPC，可在修正后显式重试；授权撤销与 OS 环境管理不混用。

2026-11-01 Windows x64／Bun1.4.3／Node24.15.0：[实际 STDIO](test/isolated/user-mcp-stdio.test.ts)通过独立 Node MCP 的完整 argv（空格／引号）、cwd、显式非秘密变量和私有变量传递、发现及断开；官方 npm `@modelcontextprotocol/server-memory` 通过 `npx -y` 从隔离缓存首次安装，完成协议握手、取得 `read_graph` 工具及原 Job 停止。两场景共13断言。HTTP 新增2项14断言通过，核真实 Bearer／标头、零读取列表、变量值不入配置／SQL／响应、缺失值零 RPC与重试恢复、401不打开浏览器。启动器路径专项2项通过，HTTP port与OAuth资源回归10项81断言通过，Windows port3项通过。UI证据归[Desktop owner](../desktop/docs/planning-and-settings.md#native-mcp-完整设置)。

2026-11-01 Windows x64／Bun1.4.3 后续复验：用户管理完整28项317断言通过，包含 credential／OAuth 各自两个 Workspace 的真实连接 Job、独立 permission gate、准确原凭据和零远程工具调用。实测每份 Workspace 的完整原生 Source 检查与连接约12–14秒；夹具的 Windows waiter 改为30秒、双 Workspace 整例90秒，其他平台原5秒／20秒保持，未删除或放宽业务断言。Source 两文件30项302断言通过：采用原生私有 ACL／junction 夹具，保硬链接拒绝；Windows 根替换被真实锁句柄提前拒绝，文件字节保持；发布后故障在平台实际执行的校验／sync窗口注入。原 22／7 基线独立于本次复验。这取得本机上述 Source／Run 资格，不代替其他平台或正式安装发布；完整 MCP inventory 的其他结果单独按本轮实际记录核对。本机原始证据已缺失。

同轮完整 MCP 清单由当前八 workspace、原 TUI inventory 的 MCP 路径／标题及相邻凭据用例选取，按原 `runTestJob`、Windows 私有 Bun、隔离、完整文件和原预算串行执行125文件，86通过／39失败。随后修复 Native Main 夹具未关闭自有 Workspace 协调器的 `EBUSY`，以及 schema 启动夹具未规范 Windows 路径分隔符的等待停滞；两份完整文件复验通过，加新增 Node Main 校验构建回归，当前126文件89通过／37失败。未通过项仍包含源码外制品 ACL／维护资源、其他 Source／child／metadata 等待、POSIX／Linux 夹具和 TUI／CI断言，未取得完整 Windows MCP 资格。私有 TEMP 对照仅确认制品父目录门禁可继续推进，随后仍被原系统程序输入 ACL 门禁拒绝；未修改系统权限、放宽门禁或把此范围当作通过。本机原始证据已缺失。

[用户设置](src/user-mcp-management.ts)通过 MCP SDK v2 发起 `server/discover`。[HTTP 端口](src/mcp-http-port.ts)对用户设置、会话来源和受管插件使用同一种 `StreamableHTTPClientTransport`，保留各自的凭据、目标地址检查和请求准入。连接超时按 `SdkErrorCode.RequestTimeout` 识别，HTTP 失败按 `SdkHttpError.status` 分类。404 表示接口不存在，400／405／406／415 表示端点不接受请求，401 表示未认证，403 表示拒绝访问，408／504 表示超时，429 表示限流，其他 5xx 表示服务错误。

回执只返回有限的 MCP 原因码，不携带 SDK 消息、远端响应体或响应头。[管理器回归](test/isolated/user-mcp-management.test.ts)通过实际回环 HTTP 响应核对 404／405／403／408／429／503／504 和敏感内容隔离，并确认失败后可以重试。只有确认原传输已停止才报告 `failed`，停止结果未知时保留 `outcome_unknown`。

2026-11-01 Windows／Bun1.4.3，`bun test ./apps/service/test/isolated/user-mcp-management.test.ts --timeout 20000`运行26项：24项通过，含5项新增真实回环 HTTP 错误、元数据、精确取消、停止／配置失效清理及 OAuth 登录／刷新／清除／撤销。隔离夹具的 Windows 正常授权期限由1秒改为有界5秒；原1秒条件在未修改的 HEAD 管理器中同样返回 `mcp_oauth_timeout`，生产授权期限未变。两项 real connection Jobs 分别在 credential／oauth 的 `connect-one` 上触及原5000ms `waitForCommand` 期限；替换回 HEAD 管理器、保留当前夹具后两项同样超时，本轮没有改 Agent Run／Job 路径或放宽该断言，这两项 Windows 资格仍未取得；有限设置错误分类与明确停止的上述24项结果不替代它们。本机原始证据已缺失。

Native 用户级设置使用独立 [user-mcp-management](src/user-mcp-management.ts) owner 与 `user_mcp_settings` capability。`GET/POST /v1/config/user/mcp` 读取和管理用户来源；`GET /v1/config/user/mcp/operations/:commandId` 只查原操作，`POST .../:commandId/cancel` 取消准确原操作；`GET /v1/config/user/mcp/tools` 读取当前用户连接的固定 generation 工具 metadata。闭合 schema 拒绝 Session、Workspace、范围切换及秘密。请求绑定真实 Store／认证 subject，来源固定 user，不读取项目配置、Workspace 或 trust，也不创建隐式实体。原 Session MCP Actions 与运行时项目来源保留。

会话注册只接受名称与无凭据的 HTTPS 地址，核当前工作区与全局名称及工作区规范化地址是否已存在。精确用户答复绑定 Store、主体、会话、工作区、Run、Execution 和来源 read-set；漂移、取消或拒绝不发布。确认只经专用嵌套分派调用现有工作区 Add Action。子 Action 分别验证原命令输入和已准备输入摘要，并沿原 Tool/Run 核实际自动审核配置，不从父工具或确认卡借用审批；配置 CAS 仍负责发布边界。带有允许连接意图的一次确认只在精确新增回执落定后形成来源批准；绑定原工作区和该次新增代次，不连接、不登录、不授予工具调用权限。工作区的其他会话重读可见，精确删除和重新添加产生新的来源代次。[运行时测试](test/isolated/mcp-source-default-configuration.test.ts)。

该 owner 管理来源增删／启停、已有引用绑定、认证状态与四项 OAuth 操作，以及设置连接／刷新／重连／断开。全局连接只允许 server/discover、工具目录和必要协议控制，不执行 `tools/call`、资源读取或 Task。HTTP 复用正式网络边界，stdio 使用明确 user binding 的原 guardian；不是伪造 Session／Execution。服务结束时等待已启动操作并停止准确所属连接，停止未知保 unknown。设置页关闭仅释放 metadata reader，不停止连接或取消操作。正常有限操作直接返回结算结果，长认证按原 ID 查询与取消。

用户启停在 `agent.mcp` 中修改全局限定引用。[来源选择](../../packages/agent/src/config/resource-selection.ts)按名称解析，项目与用户按来源身份取交集。未声明时默认 all，排除项保留自动发现。selected 模式只接纳 include 中列出的条目，空列表或 none 关闭全部。选择不改变连接声明、认证或批准。

用户 Remove 对准确 OAuth owned scope 持有与 Run 共享的认证锁，先核后端可用与本地材料，再发布来源删除，最后只清理该本地账户；不撤销远端、不删除共享手工凭据或其他 owned scope。文件已发布而清理失败时，原 HostMutation 保留 `configuration:published` 与 `outcome_unknown`，原 ID 查询或重提不再次删除。[管理器回归](test/isolated/user-mcp-management.test.ts)覆盖真实项目批准后的默认启停、同名遮蔽、显式空／非空选择、认证材料保持、后端锁定、清理未知和其他账户隔离；合成后端结果不替代真实系统凭据库或跨平台资格。

HTTP／stdio 的公开 Session 与 user 工厂在运行时固定 owner 分支，不能通过传入另一个完整 binding 绕过用户协议白名单。目录发布在 RPC 返回后再核原来源和凭据绑定；当前同名来源漂移时不会把新地址与旧 ready 状态拼接，GET 只投影失效而不执行停止。实际 Run 使用全局用户凭据仍走原独立 Action／Job 权限，两个真实 Workspace 的默认拒绝与明确允许分别由 [manager 测试](test/isolated/user-mcp-management.test.ts)验证。

已持有连接的停止独立于当前来源文件：来源删除、MCP／用户 JSONC 或绑定文件变坏时，GET 仍保该 user owner 的安全行与有限清理观察，普通错误和写入禁用继续保留；只允许明确断开本 owner 持有的准确连接。该操作不要求重新添加来源，不读取或修复配置、不创建新 transport，保原 Store／subject／操作幂等、准确取消及停止证明；GET 本身不停止连接。两个同时 stop 仍互斥，未知停止保原 held owner，不能伪称已释放。

原意图和最终结果使用现有 HostMutation 的闭合 `mcpSettings` marker；固定 command ID、Store、subject、read-set 和操作摘要。首次保存前验证非秘密请求，旧 ID 不获得重放权。没有活 owner 的 pending 只读投影为 outcome_unknown，GET 不写文件、访问 Vault、连接远端或补做效果。用户级凭据绑定与 OAuth owned scope 由准确 Profile／Store／user source／server／transport／auth 域派生；后续真实 Workspace 中匹配的用户来源可复用，项目批准、旧 Workspace 身份和工具权限不被扩大。详细身份及历史边界归[认证合同](../../docs/active/mcp-authentication.md)。[真实 HTTP](test/isolated/user-settings-global.test.ts)核空 Store 读写、项目同名隔离和零隐式 Session；具体资源、认证与取消测试归 [manager 测试](test/isolated/user-mcp-management.test.ts)。

[Source factory](src/mcp-source-configuration.ts)沿默认一个CredentialVault/Broker的owned scope，身份绑定Profile、原Store、Workspace physical identity、Source、Server、raw/transport digest和auth profile。显式oauth可申请Login，省略auth的auto只在当前进程该域观察真实401后可Login；none/manual不升级。401 metadata URL/scopes只供私有协议，目录不公开。HTTP 传输能确认凭据检查在首个目录请求发送前失败时，将未发送证据交给目录刷新。已派发或缺少证明的操作仍按原回执结算。

[授权会话](src/mcp-oauth-session.ts)使用官方 MCP SDK v2 的分步接口发现服务、注册原生客户端、生成 PKCE、验证签发方、换码和刷新。系统浏览器、回调监听、操作取消和凭据提交由 Service 控制。每次登录独立保存预期签发方、`state` 和 PKCE 校验信息。收到本机回调时，先核对来源，再换码或处理取消。具体规则见[认证契约](../../docs/active/mcp-authentication.md)。[回调回归](test/isolated/mcp-oauth-session.test.ts)覆盖新旧服务、重复参数、签发方不符和拒绝授权。[插件回归](test/isolated/plugin-authorization.test.ts)覆盖签发方不符、换码失败、令牌格式错误、重新授权和跨工作区使用三段式令牌。桌面内置应用的[浏览器结果页](src/plugin-authorization-page.ts)在凭据写入结束后响应。回调通过校验后由登录时限控制等待时间，换码超时或取消时结束等待。后台处理不依赖浏览器页面先返回，保存结果不明时只提示回到 Kite 核对。

[MCP 域名复核](src/mcp-dns.ts)供远程 HTTP 连接和 OAuth 请求共用。仅当域名的系统解析结果全部为已识别的 Fake-IP 时，复用 web_fetch 的固定地址加密 DNS 查询。解析服务按本次网络策略独立匹配代理和绕过规则。两条路径都重新检查完整结果并固定目标 IP，失败不回退到虚拟地址。见[网络回归](test/isolated/mcp-oauth-network.test.ts)。

[网络层](src/mcp-oauth-network.ts)核对 HTTPS、全部 DNS 候选和 TLS 证书，固定连接地址，拒绝重定向和环境代理。配对桌面获准走系统代理时，HTTPS CONNECT 只发送已核验的目标 IP，隧道内仍校验目标原始主机名和证书；不会把 OAuth 或 MCP 凭据放进 CONNECT。SDK不能吞掉真实fetch异常后继续fallback，HTTP协议fallback仍沿SDK语义。[系统浏览器启动器](src/mcp-oauth-browser.ts)仅在明确登录时通过 macOS 的 `/usr/bin/open`、Windows 的 URL 处理器 打开默认外部浏览器。HTTPS 地址作为一个独立参数传递，不交给桌面网页面板。系统启动失败即报告失败，没有内置浏览器回退。[启动回归](test/isolated/mcp-oauth-session.test.ts)核对参数和失败行为。启动器受有限退出监督；callback失效即时结算，有限回复完成后关闭listener，finally等待原helper/network/listener结算。 HTTPS URL 为 IP literal 时不发送 IP-valued SNI，证书仍按原 URL 的主机校验；域名继续发送原 SNI。可信 host 的 `trustedTestCertificate` 仅在显式 `allowLoopbackForTests` 下接纳受限单张 X509 PEM，不关闭证书或 hostname 验证，不从来源/环境读取，也不修改系统证书库。[实际 TLS 测试](test/isolated/mcp-oauth-network.test.ts)分别核缺省不信任、错误域名和缺 IP SAN 的拒绝，以及准确 IP SAN 的实际 OAuth/MCP 通信与停止。

连接 Job 获准后才恢复凭据。临近过期时只刷新一次，失败不会自动打开浏览器或重发原 RPC。首次绑定期间若[授权已明确失效](src/mcp-oauth-session.ts)，[HTTP 端口](src/mcp-http-port.ts)在确认清理完成且未创建 MCP 传输时提供明确失败证明。内置应用可以在原项目中重新授权并连接。[绑定回归](test/isolated/mcp-http-oauth-ownership.test.ts)同时验证普通同名错误、取消、写入或清理未确认时不签发这项证明。绑定超时仍等待原操作清理完成，原生写入已开始时保留结果未知。已有连接只读取原凭据版本。

[普通Auth Actions](src/mcp-oauth-actions.ts)四项@1核原C/subject/Store/S与runless E/full input/definition/当前dispatch，锁后重核。bindWorkspaceSerialLocks在Runtime创建前绑定实际同一协调器；直接factory宿主也须绑定并注入同一Runtime，缺失则fail closed。原C/E已是持久申请及回执，没有Auth journal或HostMutation。权限与execution.cancel沿普通通道。status只当前safe policy/backend/presence；mcp.auth.result只原SQL及完整finalization，零当前Source/W/Vault/transport/Model或补写。authenticated只证明保存，连接另行申请。

Remove在准确原scope预检availability/presence、声明发表后local clear；清理失败M仍applied、E unknown，Source result.saved保声明证明，credentialCleanup独立。manual共享refs保留，不默认remote revoke。原 Login 的系统 launcher 由 [browser owner](src/mcp-oauth-browser.ts)沿实际子进程启动、退出回执和原清理期限观察。有限 `ownedLauncher` 固定原 Auth 全 binding／owner／PPID／birth、实际退出状态和 reap，范围为 `oauth-launcher-only`、浏览器本体为 external；URL／code／state／PKCE／tokens／argv／env 不进入事实。原 [cold codec](src/mcp-oauth-launcher-evidence.ts)和 `mcp.auth.result` 核完整 finalization digest、旧六字段或严格新字段；公开 Auth Query 九字段 payload 保持，完整 proof 沿原 Execution GET 读取，不重启 launcher 或连接；无 launcher 的 refresh／clear／revoke 没有伪造记录，观察不足不改认证效果。实际协议由[Source集成](test/isolated/mcp-source-oauth-integration.test.ts)、[callback](test/isolated/mcp-oauth-session.test.ts)、[原Actions](test/isolated/mcp-oauth-actions.test.ts)和[owned bind](test/isolated/mcp-http-oauth-ownership.test.ts)分别验证；当前默认图/历史红见[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。本机临时backend/AS不证明外部AS、OS浏览器、OAuth PTY或三平台资格。

原Session夹具的自然exit0资格按同一职责顺序：真实Bun launcher只GET既有受控AS元数据，正式helper等待其自然退出后，fixture外部浏览器角色才提交原有效callback；原HTTP200脚本、PPID／birth／reap、DCR／PKCE／冷恢复与所有预算保持。把有效callback放进仍存活launcher会与登录finally的合法local.abort竞争，不能据收到SIGTERM修改原自然退出断言或生产清理。独立“callback后launcher仍存活且kill失败”的unknown场景保持原脚本。准确默认失败与原九整例结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)，该准备校准不授外部AS／系统浏览器资格。

## 正式制品、SQLite 与配置路径策略

根八 workspace 的默认 build/typecheck/test 已使用新公开闭包，CLI/TUI/Native 与 Service 以私有 bootstrap 固定配套实例，业务只经 Client HTTP/SSE。旧 carrier、Host/Kernel/State writer 不参与正式/default/CI 调度，历史测试不提供新平台资格。

[Terminal manifest](src/runtime-assets.ts)与 [Native manifest](src/native-runtime-assets.ts)保存实际 SQLite driver、linkage、version 和 sourceId，Terminal 另保存 engine manifest SHA。当前 Electron Node 的 Store、预检和维护在兼容性检查前选择固定包内引擎，SQLite Worker 独立复核并加载同一选择。缺少或损坏引擎选定资产时拒绝。Bun 源码测试在资产目录完全缺失时可以使用 unqualified 开发分支。 [SQLite 发行身份](src/sqlite-release-assets.ts) · [引擎 owner](../../packages/agent/src/sqlite-engine.README.md)

Windows 的普通 Workspace JSONC/MCP 声明采用不可信 scope 有限读取；明确 Profile 配置、host-mutation key、Skill feature 与 TUI preferences 固定 private。该可信 host 选项不来自 JSONC/HTTP/Model。Profile、Store、WAL/SHM 和协调锁仍要求原生 current SID 私有 ACL；不会修改 Workspace 或既有不安全对象 ACL。原 HANDLE 的有限读取与最终原路径/ETag/活锁复核保持，最后检查与不合作编辑器 rename 的 race 仍不是原子 filesystem CAS。Windows 原生场景已接 CI，本机 macOS 邻接不能证明 win32 qualification。

## 项目来源决定的有限历史事实

[Source factory](src/mcp-source-configuration.ts)只为准确 `builtin.mcp.sources/mcp.source.approve@1` Question提供闭合decision schema与ordered approved/rejected/cancel choices；credential Question保持。普通Action许可不替代Source Question。Source cancel在验证actual answered Question后保存原八字段proof与decision cancel/effectAttempted false，不begin mutation、不写批准文件；旧无proof cancel不补写，保unknown。

[Process host](src/process-service.ts)只解析一次真实subject，同时作为`startService`主体和default factory observer；[configuration](src/configuration.ts)/[bootstrap](src/bootstrap.ts)传同一个冻结可信context，旧单参数configure继续可用。subject不来自startup JSON、JSONC、Query或Question；独立factory没有observer时，原结果Query有限unknown且不猜原Command.subject。

[有限Query](src/mcp-source-result.ts)注册 `builtin.mcp.sources/mcp.source.result@1`，input恰commandId，返回唯一`builtin.mcp.source.result@1` Display；envelope≤16KiB、actions/artifactRefs空。payload恰storeId/sessionId/command/execution/serverId/phase/decision/proof/mutation/recordKey/reason；缺投影null，phase仅pending/saved/failed/cancelled/outcome_unknown。command投原id/Store/S/subject/kind/requestDigest/status/receipt executionId；execution投原id/Store/S/originCommandId/parent/kind/definition/version/inputDigest/status；mutation只投id/Store/subject/kind/scope/requestDigest/state/etag。先核公共readExecutionGroupSafety和实际当前Store，再读取原Command/Execution/Interaction/HostMutation；没有scope()/observe()/当前raw source/physical Workspace/vault/transport或cursor写入。Session只用真实workspaceId，不虚构Session.originStoreId。

原Command须闭合准确Source请求与Core canonical digest；Execution只取原receipt.executionId、准确runless root Job/parent null/Source approve@1/inputDigest及同Store/S/subject。accepted未有Execution可pending；planned/dispatching/running一旦存在mutation即unknown。terminal另核实际receipt.status、非preparingNextAttempt及完整finalizationDigest。saved/cancel都必须闭合原result/details，不把部分succeeded、单mutationId或finish未知当终态证明。

proof恰decisionId/storeId/sessionId/interactionId/acceptedRevision/subjectId/requestDigest/recordedAt：decimal revision最多256位、实际正timestamp、准确原answered Question/accepted revision/Action/version/Execution/request hash与原decision全部一致；历史无新schema的旧request只按原实际hash验，不重写Question。从原Question.user/workspace rootIdentity、immutable profileAccessKey、原Store及Session.workspaceId重建persistentScopeDigest，再核readSet.scopeDigest=hash({persistentScopeDigest,sessionId})。binding恰persistent scope/source identity hash/serverId/rawEntryDigest/transportDigest，recordKey=hash(binding)。value为binding+kind/decision/proof，mutation ID为mcp-source-加原executionId，digest=hash({executionId,inputDigest:hash原own.input,value})；原safeRequest须user scope、原approvalEtag及operationCount1，actual applied mutation/闭合receipt applied/64hex etag和原details.mutation完全匹配。saved还核connectionAttempted与credentialLookup均false。

failed/cancelled仅在准确零effect及没有不明HostMutation时解除冲突。答复为取消的 Source 仍须完整原 proof 和持久作用域。普通 Action 未进入 adapter 的失败或取消沿原闭合结果、准确最终回执、无 mutation 与已持久取消请求核对。进入来源 Question 后因 Service 正常关闭或既有明确停止而取消时，读取还须核对原 Job 的准确终态回执、`effectAttempted:false`、原持久作用域和同一尝试中的原 Question。只在原卡 `cancelled`、首次 revision、无答复、无已接受 revision 且无原 HostMutation 时，才返回已取消。已有答复缺完整证明、不明关闭、不持久取消、reprepare、context_refresh_required 或不完整回执继续保留未知。读取不重新打开来源文件、配置或传输。[原结果回归](test/isolated/mcp-source-result.test.ts)

[真实public Service/SQLite Query测试](test/isolated/mcp-source-result.test.ts)最终16项133断言通过、原5s/10s期限；默认Process无configure与自定义冻结subject、三decision、普通许可拒绝/持久取消零adapter、四来源CAS/零发布、缺错observer、原scope/proof/receipt/partial/运行中mutation反例及物理W移走后历史只读分别核证。此前五文件邻接32项391断言早于最终Query收紧；当前第27轮534文件/432唯一主任务完整默认已通过，准确作用域另见[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。跨独立读watermark可保守unknown，下一次准确原GET确认，不改为猜saved；物理丢回执与恢复A→B由[CLI Host](../cli/README.md#tui-mcp-项目来源决定与原申请)单独验证。

## 当前来源的强制重连准入

[source configuration](src/mcp-source-configuration.ts)的 `resolveReplacement` 只从可信实际 Runtime读取原 R Execution、Store/Session/subject及完整 closed input。它独立捕获当前完整 Source/read-set与host selection；旧 Run 的 selected-server集合只证明 server被选择，不能把当前 replacement digest强等旧 selected config，也不改写旧 Run snapshot。普通 connect、Tool和Job原配置门禁保持。

replacement captureDigest绑定完整新 snapshot/server及本次完整 R inputDigest。可信 optional snapshotDigest仅比较同来源暖复用；bootstrap/final admission仍核实际父 R、准确新 Job/ref、config/capture/inputDigest与当前 freshness。stop前和新Job最终port.open前都检查原 capture；来源或授权漂移局部失败，历史Query不读当前来源、物理Workspace或vault，也不恢复热 ticket。

[replacement resolver测试](test/isolated/mcp-source-replacement.test.ts)实际13项73断言只证明resolver/full binding与freshness。真实默认Service/Client/SQLite的Action/Job独立Ask、旧连接停止先于新 server/discover、重复R及warm B→A链由[Host测试](../cli/test/isolated/tui-mcp-reconnection-host.test.ts)证明；[recovery](../cli/test/isolated/tui-mcp-reconnection-recovery.test.ts)与[restore](../cli/test/isolated/tui-mcp-reconnection-restore.test.ts)分别维护原回执和foreign Store范围。源码外流程、当前完整默认、OAuth/OSvault及三平台按[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)核对。

## 来源条目增删与原文件回执

[Source entry producer](src/mcp-source-entry-mutations.ts)由当前 Source factory 注册普通 `builtin.mcp.sources/mcp.source.add@1` 与 `mcp.source.remove@1`。Add 输入恰 scope/name/entry/expectedReadSet，basic HTTP URL≤8192字、绝对 STDIO command≤4096字；拒控制字、URL raw query/fragment/userinfo 和变量插值。同层已有名称不能覆盖。Remove 输入恰 scope/serverId/expectedRawEntryDigest/expectedReadSet。输入不承接 path、Profile、subject、Store 重标、secret、header、env 或 trust。新增项目仍需原独立来源批准；普通 Action 许可不写批准事实。

执行核真实当前 Store/Session、可信 observer subject、准确原 Command closed request/digest、receipt Execution、原 root-work、runless Job/definition/version/full input 和 live dispatch。begin 后重读原 Session/Command/Execution，publication callback 再核 signal、canonical Workspace/dev/ino、variables与完整Source read-set。目标发布使用[Agent leaf](../../packages/agent/src/config/README.md#private-mcp-sources-and-approval-metadata)，原Execution ID注入创建标记，零Model/transport。Remove先预检准确owned OAuth后端和presence，声明发表后才本地清理；共享手工Bearer保留。声明发布和credentialCleanup分别证明，合同见[认证边界](../../docs/active/mcp-authentication.md)。

HostMutation ID 为 `mcp-entry-` 加原 Execution ID；digest覆盖 version1/executionId/originCommandId/originalStoreId/sessionId/workspaceId/actionId/inputDigest。user 写入用 config.user.write、scope user；project 用 config.workspace.write、scope 为实际 Workspace ID。safeRequest 只含准确 source scope、project workspaceId、原目标 ETag 与 operationCount1。已存在原 mutation 不重新 publication，也不单靠其 applied 合成成功。发布后故障及 finish 丢回执保持 unknown，原文件、原申请和真实 HostMutation 各保自己的事实。

leaf 的 `mcp_source_publication_unknown`只在 rename 后产生，包含 directory sync/read-back 或 release 错误早于 afterPublication callback 的窗口；Service 因此保 effectAttempted:true、原 Mutation/Execution unknown，不返回确定零效果失败或构造保存回执。[真实默认 Service 故障测试](test/isolated/mcp-source-entry-publication-failure.test.ts)只在自有 child 注入准确目录 fsync 和锁关闭后异常，其他实际 FileLock/SQLite/Client/Service 调用保持；实际输出与收尾资格按阶段进度核验。

当前 `mcp.source.entry.preview@1` 核完整 expectedReadSet，只返回安全 target/fallback/readSet 和实际 Store/S/Workspace；没有 URL/command/env/authRef。历史 `mcp.source.mutation.result@1 {commandId}` 返回唯一 `builtin.mcp.source.mutation.result@1` Display，≤16KiB、actions/artifactRefs 空，payload 包含 storeId/sessionId/workspaceId/operation/command/execution/phase/mutation/receipt/reason，可选 credentialCleanup 仅用于 Remove 的本地 owned 清理结果。历史只读原 SQL，Session 只取 workspaceId，可信 Profile key 与原 source root identity 重建 read-set scope；不调用当前 scope/Source/physical Workspace/vault/transport/Model，也不补写 cursor。

saved 要求 Command applied、准确原 Execution 状态、非准备下一 attempt、完整 finalizationDigest、closed result/details/binding、真实 applied HostMutation/safeRequest/receipt、leaf 原/新 ETag、marker-derived Add raw digest 或准确 Remove 原 digest 全部一致。Remove 的 owned 清理失败或未知可使 Execution 为 outcome_unknown；只有完整声明发布证明与闭合 partial cleanup 结果同时匹配时，Source phase 仍为 saved，credentialCleanup 单独报告，不能把该 phase 当作完整认证清理成功。pending、文件当前存在条目、部分 succeeded 或单 applied mutation 均不能代证。普通许可未进 adapter 的明确拒绝/持久取消，以及 producer 完整证明的发布前 failed/cancelled，分别核真实零效果；任何不完整原证明保 outcome_unknown。当前实际局部/统一资格由[阶段进度](../../docs/plans/unified-agent-refactor-v1-progress.md)记录，接口接线本身不证明完整管理或三平台已交付。

## 本机凭据与模型绑定

[本机凭据适配](src/codex-auth.ts)仅读取既有文件型登录和本地模型元数据。目录只采用可见本地缓存和明确支持的模型，来源通过原模型规则校验默认思考程度，Kite 的 `modelOptions` 仍可覆盖。凭据读取使用有界 regular-file descriptor 和严格 UTF-8，凭据与账户原文仅留在私有绑定。路由 ID 绑定认证来源与账户身份。账户切换使旧路由和设置 read-set 失效。空值、相对路径和含 NUL 的可选值不改变手动连接的可用性。

Service 和 SDK 均由现有权限系统决定文件、Shell 和搜索范围，不接受额外的目录或文件拒绝清单。`controlBase` 用于监管 IPC 与身份校验。confined 模式保持固定的隔离范围。准确可执行文件的 Linux 只读挂载、资产验真、已批准文件／网络范围、监管、取消和 unknown 仍按 Shell owner 的约束执行。文件工具与图片读取同样采用现有权限策略。

正式默认宿主可发现本机凭据。可信嵌入宿主使用自有配置时显式决定是否提供该来源。用户配置通过[用户源](src/user-configuration.ts)投影只读连接，偏好保存只更新用户级配置，包括每个模型的上下文和整条连接共用的可选思考强度，不修改本机登录或缓存目录。用户指定的默认保留，缺少手动模型时才使用可核实的本机选择。坏用户 JSONC 保留原字节并明确拒绝模型配置。

私有绑定复用 SDK Responses。派发前重新核验账户，向绑定的固定端点提交请求并拒绝重定向，继续使用原取消信号。相同来源与账户轮换凭据后，后续轮次及冷重建仍可延续私有推理状态。来源、账户、模型或端点变化隔离旧状态。凭据刷新由登录来源负责。缺失、过期、格式错误和无法读取均返回有限公开错误，其他协议与模型仅由显式选择确定。

ChatGPT 会话请求通过 `session-id` 复用缓存路由。SDK 用本机登录来源、Store 和实际执行会话派生该值。同一会话的后续轮次、同账户凭据轮换和同 Store 服务重建复用该值。独立会话、子会话、Store 或登录来源各自隔离。用户模型、思考程度和缓存用量仍沿现有选择与供应商回执。

[认证与传输回归](test/isolated/codex-auth.test.ts)、[用户源偏好](test/isolated/user-configuration.test.ts)和[真实 Service／Client／SQLite 集成](test/isolated/codex-connection.test.ts)分别覆盖文件与账户绑定、只读发现、工具链，以及凭据轮换和冷重建。无效可选目录的手动路由和 Shell 证据见[默认 Host 与原生 Shell](test/isolated/shell-configuration.test.ts)。

## 会话模型协议

新会话首次启动需提供 `modelId`。普通 `run.start`、`input.follow_up` 以及原轮结束后 Store 创建的逐题回答续答共用[根模型选择](src/configuration/create-run-binding.ts)。缺省时只查当前 Store、主体、会话和上下文最近的普通业务请求，包括已派发后失败或取消的轮次。没有选择时返回 `model_selection_required`，不发模型请求。沿用的模型和思考强度通过[会话偏好校验](src/session-compression-model.ts)核对历史快照、当前提供商、协议、地址与远端模型。身份变化时需重新选择。凭据、权限与首轮协议仍独立校验。原轮活动时的引导、跳过及普通输入保持原路径。[协议集成测试](test/isolated/session-model-protocol.test.ts)覆盖双向默认协议差异、逐题投递、重复回执及连接变更。

默认根 resolver 在模型与凭据绑定前，通过[首 Run 协议校验](src/session-model-protocol.ts)读取当前 Store 的原 Session 视图。首个实际 Run 的 `manifest.modelId` 必须唯一对应其封存配置内的模型，version 与配置 digest 均须核实；显式 Responses 与缺省 Chat Completions 沿原 Provider 规则解释，本机只读绑定固定 Responses。后续 `run.start`／`input.follow_up` 不得换另一协议，明确拒绝为 `session_model_protocol_locked`；首配置无法核实为 `session_model_protocol_unavailable`，不从当前默认补旧事实。没有实际 Run 的准备拒绝不锁协议，失败或取消的实际 Run 仍计入。

同协议内仍可换模型、连接和默认，思考程度从下一轮生效，活动 Run 保持原绑定。child 与 modelOnly 不借父 Session 的协议限制自己的模型；恢复沿原封存快照完整校验，并核同一 Session 的首协议。首 Run 经[原有界 View](../../packages/agent/src/storage/README.md#有界视图中的首次-run)持续保留，不新增 SQL 字段、协议 journal 或 API。恢复后的原 Store 出处保持，只验证当前准入 View 和准确 Session，不要求旧 Run 冒充当前 Store。[协议集成测试](test/isolated/session-model-protocol.test.ts)验证双向跨协议拒绝、同协议选择、冷重建与恢复；对应取舍见[协议决定](../../.agents/notes/implemented/architecture/2026-10-24-session-model-protocol.md)。

## Native Provider 与下一次模型绑定

新的 Run 不读取旧快速模型或用途覆盖来选择辅助模型：自动标题与默认自动审核沿用该 Run 封存的任务模型。标题验证原模型绑定，审核仍使用既有审核 preset 与策略。旧配置拒绝读取，历史 Run 须满足现行封存绑定要求，显式注入的审核器不受影响。

Provider 设置保留四个手动协议族和自动发现的只读本机连接，连接事实只包含实际声明/模型连接及本机来源。用户格式以原 provider alias 生成稳定 SHA-256 connection ID，显示名独立存 provider.name；既有模型路由 ID 不变。全新用户实例采用不复用随机 alias，删除后同名重建也不会复活旧路由。新增连接使用独立的随机别名，同地址可多实例。空声明仅做内存安全投影，未知/不安全声明可见只读，读取不迁移文件。连接操作沿 provider_settings.update 校验。删除核对完整 read-set 和原连接，移除该连接及模型。保留无关 JSONC 字节和 Vault 秘密。Desktop本机定时引用保护归Desktop owner，Service未读取桌面私有库。

[Provider owner](src/model-providers.ts)声明五类准确协议、默认 endpoint 和必需凭据；OpenAI/DeepSeek 要求 key，compatible/Ollama 允许明确无 key。认证 `GET/POST /v1/config/user/providers` 复用 `configuration_management`，保存只接受原 Store/command/readSet 与闭合 Provider 操作，不接受路径、主体或 Workspace authority。用户范围连接按稳定别名分组。保留其他连接、模型 options、enabled 和无关注释。新模型按连接别名和模型名称生成路由 ID，默认禁用。创建连接或给已有连接新增模型时，可用 `initialModelSettings` 对 `modelNames` 中本次新增的唯一名称指定启用状态和可选的正整数上下文长度。指向该连接已有模型的名称会在创建可恢复资料前被拒绝。已有连接的 upsert 可用 `modelChanges` 按原路由 ID 修改模型 ID（`newName`）、别名、启停或上下文，用 `effortChoices` 设置该连接的思考档位。上下文和档位的 null 表示恢复继承值。模型设置视图可返回 `models[].alias`。新增时 `initialModelSettings` 可携带字符串 `alias`，修改时 `modelChanges` 还允许用 null 清除别名。别名仅用于显示，不改变模型绑定或有效配置摘要。修改模型 ID 会生成新路由，目标名称不得与本连接已有或本次新增的名称重复。原模型参数随新路由保存，历史运行保持原绑定。服务核对模型归属及覆盖权限，与新增、移除和连接信息一起校验并发布同一配置；删除、本机登录通道和发现请求不接受该字段。`removeModelNames` 只允许出现在指向已有连接的 upsert 中，必须是非空、不重复、首尾无空白且不超过 256 字符的精确已存在模型名称，不能与 `modelNames` 重叠或混合删除连接；它可与空 `modelNames` 一起只删除这些路由，移除对应的模型声明和选项，保留其他模型、连接、无关注释和共用思考强度。未知名称会在修改前拒绝。删除最后一条模型时保留空连接。定时任务的暂停与解绑由 Desktop Main 在收到成功回执后执行；删除连接、本机登录通道和发现请求不接受该字段。服务按生成的路由关联设置，在写凭据前验证完整候选和实际模型容量。上下文长度写入 `providers.<alias>.models.<name>.contextWindowTokens`，与连接一次发布，新会话仍需选择模型。手动名称不访问模型列表，留空只在这次显式保存调用该 endpoint 的 `/models`，严格 EOF/UTF8/结构与 2MiB 响应边界，完整保存超过512模型的目录。提供商更新省略协议时保留连接的原值。现有 OpenAI 连接显式改协议会在目录读取和凭据写入前被拒绝，本机登录通道仍为只读。DeepSeek、Ollama 和 compatible 接受两种显式协议，按实际选项封存与派发。

[Responses 完整 wire](test/isolated/responses-loop.test.ts)沿真实 Client/Service/SQLite 验证三轮并行工具、精确 call ID 与输出配对、私有 encrypted reasoning 冷恢复和绑定隔离、人工批准及 unknown 零重放。已保存的工具 unknown 只交回下一 Model 解释，允许解释 Run 完成，但原工具状态继续为 unknown；热读和冷重开都不重复效果。新增合法名称与原命名空间工具碰撞后，真实 SQLite 冷历史按原 call ID 重新编码，只执行原内部工具，Inspector 仍不公开密文。失败尝试沿 Core 原资格继续。回归分别核对真实物理断流以 5 秒固定间隔跨过五次重连后恢复，重试期间的取消，以及纯文本 length 的封存续接。Model 重试用现有授权字段报告派发事实，并沿既有 `modelRetry` 返回实际次数与前驱。截断工具批次和失败 opaque state 不进入下一请求，已有成功工具不会因后继模型重试再次执行。这些都是本机模拟 Provider 证据，不代证真实账户或付费模型。

Service 在任何 vault 效果前核完整原 readSet，发现后和 JSONC 短 CAS 再核。秘密仅供这次热请求并参与私有 HMAC，不进入 Core safeRequest/receipt。vault 与 JSONC 是两个介质：receipt 分别记录 `credentialState` 和 `configurationState`；已存而未发布的凭据向认证 SDK 保留准确 opaque revoke handle，未知不自动回滚或重做。原 Command GET 只核查原 durable HostMutation，不重复发现、vault 写入或配置发布。

`run.start` 与 `input.follow_up` 的可选 `reasoningEffort` 经真实 HTTP 投影进入 Runtime 原请求；普通 steer 不接受它。root resolver 在生成配置快照和 digest 前，将合法临时值投影到本次明确模型的冻结 options；不写 JSONC，冷恢复必须再现同一快照。四类 Provider 默认通过 SDK compatible Chat Completions transport 发送 `reasoning_effort`；OpenAI/compatible 显式 Responses 使用 `reasoning.effort` 与 `forceReasoning`，保留相同原值；用户源的 provider effort 同样不受旧 `reasoning:false` 限制。Kite 仅校验合法参数和绑定配置，不预判远端模型是否支持；远端拒绝如实成为模型执行失败，不回退另一模型或删除参数重发。child 使用自己的角色 preset。实际 SDK 四 family、16次配置/Max/Ultar/none wire、旧能力声明、远端400拒绝、原 Command/ModelInput、快照与恢复见[有限 HTTP 测试](test/isolated/run-model-selection.test.ts)；四 family 的 effort 保存、复合保存和520模型发现见[Provider 测试](test/isolated/provider-settings.test.ts)。默认 OS vault 的 macOS Native 窗口证据见[Desktop owner](../desktop/docs/planning-and-settings.md#native-provider-与下一次模型选择)，不外推生产远端模型或其他平台。

复合发布和原命令选择的取舍见[已实施决定](../../.agents/notes/implemented/architecture/2026-10-06-native-provider-intents-and-next-run-selection.md)。

普通工具继续绑定准确 namespace ID/version、原权限及派发链；[Agent 模型工具表面](../../packages/agent/src/model-tools.README.md)在所有 ModelAdapter 边界统一提供 `read_file` 等公开名称与 snake_case 参数，再将完整调用还原到内部工具。公开 ModelInput 按当时封存的表面重建名称、schema 与历史，内部 assembly/执行仍绑定原 ID/version；[AI adapter](../../packages/ai/README.md)只继续负责通用协议编码。[普通 paired 宿主回归](test/isolated/configuration.test.ts)核真实公开 wire、准确基线编辑、原内部授权与后续历史；[显式真实模型测试](../../tests/e2e/live/model/README.md)另核单一默认模型，不将两类证据混作全部 Provider 资格。

文件覆盖、文本编辑、技能去重与 Shell 续读以本次封存请求的原可见回执为证据。计划及 MCP 继续绑定原 Plan、资源和连接引用。协作目标和浏览器引用由各宿主验证原身份、当前权限与执行范围。当前界面与参数归[模型工具 owner](../../packages/agent/src/model-tools.README.md)。

[Native MCP 测试装配](test/native-mcp-process.fixture.ts)仅由 Terminal builder 的固定 `native-mcp-loopback` 选项在构建前写入，网络选项和可选公开测试证书均进入 inventory/digest；普通 main/daemon 不选择它。该候选保默认权限、默认 OS vault 和系统 opener，但 loopback/证书网络不是生产默认资格。实际窗口及人工浏览器资格的入口和限制归 [Desktop owner](../desktop/docs/planning-and-settings.md#native-mcp-完整设置)。

## Session 目录活动摘要

默认 Service 声明 `session_directory_activity`，沿原认证 `GET /v1/session-directory` 返回同事务的 root 身份和有限 activity；主体仍只由宿主提供。活动 Run 优先、否则最新 Run；排队、同主体当前 Store 的待输入数量与最后对话消息更新的封存时间分别保留，没有新运行或取消 authority。旧／未知时间保持 null，不读取当前配置或公开事件正文。Store 负责范围与来源，见[目录 owner](../../packages/agent/src/storage/README.md#目录分页)。

活动 Run 的 `activity.executionOwner` 是可省略的 held／unheld／unknown 观察，沿 Native 和 Cookie Gateway 原响应交付。它在原 SQL 页读取后核现有系统锁，不属于同一数据库事务，也不改 Run 或未知结果；字段缺席保持旧 producer 合同，不能用该字段取得取消、接管或恢复许可。准确读取与系统错误边界归上述目录 owner。

Session closed query 新增可选 `snapshotCursor`；续页元数据变化返回409 `directory_changed`。生成响应保持 additive，旧 producer 可省略 activity；SDK 仅在宣告能力时要求它存在并完整扫描。Cookie Gateway 允许该有限只读字段并转交原准入 Store，BrowserInfo 只转发服务实际宣告能力，不增加路径、主体或写入入口。[真实目录测试](../../tests/isolated/unified-agent/directory.test.ts)核超过200项、改名不推进消息时间、Native／Browser 一致和冷 readonly 零事件；[SDK 反例](../../packages/client/test/directory.test.ts)核变更前缀丢弃、字段缺席／坏时间和持续变化拒绝。实际 PC 窗口资格归[Native owner](../desktop/docs/session-controls.md#native-项目会话目录)。

## 完整后台执行目录

公开只读 `GET /v1/background-executions` 使用 closed 查询和有限 `BackgroundExecutionPage`：subject 仅由当前宿主准入填入，页面 Store必须匹配当前连接；root所有权、恢复根内旧来源、未删除状态、真实来源／root-work／child-start 与 Workspace/root/Execution过滤由Store在分页前核对。完整 Job目录包含 child/task carrier及其后代，原 originStoreId 不改成新 Store；读取资格不授予历史取消或重放许可。`snapshotCursor`冲突返回409 `directory_changed`，不产生新Command或业务效果。正文和输出沿原接口按需读取；Cookie Gateway 的具名 `GET /browser/v1/background-executions` 沿同一目录公开有限 metadata：当前 Store 由原准入连接注入，closed query 只接受 Workspace/root Session/Execution 和原分页条件，不接受 subject、Store 或任意路径。沿原 `sessions` 能力和宿主主体核真实根范围；没有新增控制能力或业务写入。Browser 的准确 child 导航与 Job output 继续沿原只读 Session/Execution 接口，不改变历史取消或恢复资格。[真实 Cookie 测试](test/isolated/development-web.test.ts)核原 Job/child、输出、authority/重复查询拒绝和观察前后 cursor/Model/Job 效果不变。原身份、父/child Run、取消守卫和分页契约见[Store owner](../../packages/agent/src/storage/README.md#跨会话原-job-目录)，实际协议见[测试](../../tests/isolated/unified-agent/background-directory.test.ts)。

默认 Auto 在[权限装配](src/permission-configuration.ts)按实际可信注册的普通 `web.search` 和 `web_fetch` v1 输入决定是否跳过模型审核。凭据特征要求人工批准，部分代码和内部资料搜索沿用原审核与超时策略。自定义审核和模型内原生搜索保持独立。参见[搜索权限回归](test/isolated/permission-configuration.test.ts)。

[web-permissions](test/isolated/web-permissions.test.ts)实际验证默认 Auto 的可信 Web fetch 零审核／零审批卡且取得实际正文；请求批准的人工卡前零 DNS/socket，Full 常规 fetch，网络关闭与未信任 Workspace 在 DNS/socket 前拒绝，SSRF 检查拒绝危险解析结果且不建立 socket，不因模式放宽。局部与完整 macOS 证据归[权限 owner](../../packages/agent/src/permissions/README.md)，Windows 原生资格与 RSS/完整观测门禁保留。

默认 Workspace assembly 显式装配 Agent 的纯 `agentContractSource`，根和 child 使用同一稳定静态规则／可缓存事实。项目文件内容由 Agent 来源适配器标为历史之后的 user 数据，Planning 动态状态沿实际 Run 的唯一尾部来源；Service 不生成计划状态或权限规则。普通请求、压缩和展开共用 Agent 的来源组装，完整内容／freshness 与原业务门禁继续独立核验，详见[Agent 上下文 owner](../../packages/agent/README.md)。技能正文及声明资料由当前 Run 按需捕获，封存输入已含准确原文时重复读取返回 `already_loaded`，具体复用和压缩规则见 [Skills owner](../../packages/agent/src/skills/README.md)。

## 终端展示的新增只读字段

公开 `Message.agentResult` 仅传递 Store 已证明实际创建父续 Run 的子结果，原样保留 Source／carrier／child Session 与 Run、结果 revision、名称、终态和 `contentComplete`，以及 Store 核实后的可选 `completionBatch` 展示成员，反映本次续轮的结果归属。原活动轮接纳不单独投影此消息。`view/messages` 共用同一投影和 seq 分页，Source 不当作物理 Fork 消息查原行，也不按当前 Run 活动状态猜接纳时机。字段由 [同源 schema](src/http/schema/index.ts)生成给 Client，不接受调用者提交，也不成为模型输入、接纳或执行授权。准确准入见 [Store owner](../../packages/agent/src/storage/README.md#人类工作与完成报告事务)，响应边界见 [message-response 回归](test/message-response.test.ts)。

根会话空闲自动汇总的可选 `Run.conversationTurnId` 与 `Message.agentResult.conversationTurnId` 来自接纳报告时固定的真实用户轮。原派发关系由可选的 `Run.agentContinuationOf` 和 `Message.agentResult.parentRunId` 表示。HTTP 分别传递经 Store 核实的两个关系，缺少各自证明时省略对应字段。会话详情、Run 查询及历史分页经过同一响应 schema。

普通已收 Agent 邮件另由 `Message.agentMessage` 保留原 mail ID、发送 Session／Tool Execution、名称和正文完整性，公开角色为 system，顶层 content 为原 Artifact 的完整展示正文。来源由 Runtime 核真实收件回执、接收 Run／selection、原发送关系与 Artifact；Service 原样交付该只读投影，同源 schema 生成给 Client。字段不接受提交、不增加 Source、实体消息、模型输入或权限；损坏来源或正文的不可读事实也沿同一消息传递。Native 在原接收轮次的处理过程中展示，边界与验证归 [Store owner](../../packages/agent/src/storage/README.md#统一消息接收)和 [Desktop owner](../desktop/docs/background.md#native-当前会话环境信息与子详情)。

`Execution` 仅对 Tool 投影原 `toolCallId/toolInput`，不公开 Model／Job private intent；SessionView 可携实际 Runtime 的 `compressionProgress`。模型目录的 optional `connectionId`使用既有准确 Provider connection 身份，供首次配置选择原发现模型，不按同名模型猜路由。Files preview 的 `textChange` 和 SessionLog 的准确 immutable point 白名单由同源 schema／响应校验传递。Service 不新增权限分析、运行器或恢复判定，客户端仍核原身份和完整字段；[HTTP Files 回归](test/isolated/file-checkpoint-browser.test.ts)保原字节／权限／归属断言。

`SessionView.session` 可携同一次 Store 视图已有的 `ownerInstanceId`／`ownerGeneration`；普通 Session DTO 保持原范围。字段沿同源 schema／Client decoder 传递，不新增 Store 读取或 owner 存活判定。当前连接可将已认证 Service 实例与原 owner 比较，只用于活动显示的可确认性；不同实例不证明 owner 死亡，不授恢复、取消或派发权。原 [恢复 HTTP](test/isolated/session-recovery.test.ts)核实际 owner 字段与显式中断边界，多 Service 的原锁、执行与观察规则保持。

目录专用的原 `mcp.auth.status` Query 支持可选严格 boolean `onlyLoginEligible`。为 true 时，仅消费已观察 target.loginAllowed；不具资格返回带原 serverId／workspaceId 的有限 eligible:false，未调用 Vault status／resolve，也不补任何凭据状态。省略或 false 保显式 Auth／Remove 的原安全状态读取；原 Command/result Query 不变。此分支只做既有目标资格的接口过滤，不增加权限策略、连接或执行授权。

SQLite 恢复证明由 Agent Store 的正常事务维护。只读预检拒绝旧版库并保留原文件。来源、身份及未知状态校验归[恢复协议](../../packages/agent/src/storage/sqlite/run-resume.README.md)。

## 上下文统计观察

普通 Run 结算时，Service 使用 Core 保存该轮可核实的上下文估算。相同选区和窗口的默认查询直接读取持久统计；旧记录缺值或窗口有后续变化时走原只读投影。传入 `atTurnEnd=true` 可按原 Model Execution 读取对应回合的结算统计，缺值时返回 `context_estimate_unavailable`。压缩事务仍封存自己发布时的统计。 [冻结时点与准入](../../packages/agent/src/context-estimate.README.md#回合结算)

`GET /v1/sessions/{id}/context/estimate?storeId=...&executionId=...` 以原 Model 输入的主体、Store、Session 权限读取所选历史和已封存来源布局，返回预测和本会话累计实际用量。显式传入 `includeBreakdown=true` 时，响应附带按原封存来源归类的本地估算与有界名称列表。原查询继续返回原字段。模型设置与上下文估算都可通过 `includeModelBinding=true` 读取可用于相等校验的模型绑定摘要。估算字段来自该次 Model 执行结算时封存的绑定，模型设置字段来自当前生效配置。旧查询格式保持。模型设置读取另公开配置可用模型的显示窗口和可核实的输入预算。未声明窗口时，显示窗口使用与压缩维护相同的 256K 估值。查询为只读，多次观察可复用 Core 的有界分词计数。同一快照游标用于客户端匹配已核实的显示结果。默认自动压缩使用当次实际工具和可复用的实测输入基线加新增估算，按本次模型的有效维护水位判断。摘要记录保留触发投影和同口径的替换估算。 [Core 用量规则](../../packages/agent/src/context-estimate.README.md) · [冷读取回归](test/isolated/context-token-estimate.test.ts)

## 普通输入与旧处理记录

Service 将原公共 `run.start/input.steer/input.follow_up` 交给普通 Runtime。新消息不创建额外分类模型请求或派生业务 Command，当前所选配置用于新的普通轮次；引导和队列保原目标、附件及命令 ID。客户端正常接收实际 Agent 回复，必要澄清也是普通回复。

Service 拒绝旧 `human_input_processing` Run 和旧输入决定记录。HTTP 投影拒绝 `human.input`、`human.input.decision` 及旧输入处理回执，保留原记录。计划报告只按原 `job.report` 绑定处理。见[旧输入拒绝](test/isolated/human-input-processing-recovery.test.ts)和[报告来源检查](test/isolated/planning-successor-proof.test.ts)。会话模型协议和压缩偏好仅从当前约定的封存快照读取。见[模型协议回归](test/isolated/session-model-protocol.test.ts)。
## Native 单页控制租约候选

已释放页面的准入由准确原pageId／incarnation核实。`prepareGrant`在创建意图前可信拒绝原页缺失，或`commitGrant`确认缺页且准确原意图取消已确认后，[授权适配器](src/desktop-browser-authorization.ts)才通知Controller退役该准确候选；先保存原失败并结算原意图，再更新被动元数据。同一次调用不重发或创建替代页。后续当前明确任务与网址可走新的普通open，取得新身份与观察；变址／歧义、失联、取消未确认和业务unknown不取得此恢复资格。[准入回归](test/isolated/desktop-browser-authorization.test.ts)核精确身份、原失败重读零请求、commit取消确认与取消unknown负例。

真实Tab X销毁原页后，Main会为准确原lease保留最多128条有限关闭记录。只有原port已实际不可用、原lease／pageId／incarnation仍匹配且原在途操作已收束，既有revoke／release才返回正向`page_destroyed`回执；重复清理不恢复页面或租约。普通调用可获准确`browser_page_closed`原因，读取中／输入中关闭仍保原Host的read_failed／effect_unknown及派发事实。注销但尚存活、替代页、foreign／旧lease或记录被逐出均不能取得这种证明。

Service遇准确Host的未派发闭页／stale事件失败只进入待核销毁路径，仍关闭并核实原daemon、socket、server与在途请求，最后必须核回执的完整原身份才可确认资源结束。任意stale文案、未配对失败、错误或缺失回执、网络错误和已经锁定的业务unknown均不能清洗为confirmed。这只修“原页确已销毁却误判清理未知”，不修改旧Tool／Job结果、不重放业务、不为另一页继承权限；真实页面关闭、下一消息缺页与原B继续资格归Desktop owner。

私有Main→Service成功HTTP响应按完整JSON信封的UTF-8字节限额流式读取：`Accessibility.getFullAXTree`最多2MiB，其他方法512KiB，截图6MiB；超限取消响应body且不重试。Main自产限额失败保留准确请求的read_failed／effect_unknown及op、lease、method证明；收到未认证的限额文字或丢失响应，不能补造未派发或读取失败事实。原始AX限额与最后语义快照／模型输出限额独立；真实HTTPS失败及修后资格归[Desktop owner](../desktop/docs/browser.md#统一浏览器入口候选2026-10-28)。

[Native共享页面transport](src/desktop-browser.ts)通过paired启动的私有stdin获得Main loopback端点和临时认证，不向renderer或Tool暴露。Store取自Runtime保存的准确Job Execution，再由Main与准确页面的Store/Session校验；Job只监督自己的daemon/provider，Main继续拥有原WebContentsView。释放控制须等待通道撤销、在途排空、daemon整树停止与Main detach，unknown不宣称释放成功。新用户消息在新Run建立新租约与引用，不延长旧租约期限。Service此处维护通道与来源合同；普通页面 UI、交还期间的输入保护、真实模型和最终 Native 资格归[Desktop owner](../desktop/docs/browser.md#统一浏览器入口候选2026-10-28)，设计理由归[租约提案](../../.agents/notes/proposed/architecture/2026-10-27-native-page-control-lease.md)。

输入回执后才出现的异步弹窗由当前页面事件提示。读取快照前或读取失败时检查同一租约上的实际弹窗，不能单凭旧通知阻止读取。坐标输入与 CDP、导航一样沿原操作的取消信号等待回执。鼠标按下后遇到同步弹窗时，允许原输入跨脚本调用等待决定，不能由普通管理请求的短超时截断。CDP请求沿准确attachment的pollStop信号等待；原Native请求期限或取消关闭transport并中止该代在途／排队请求，不额外叠加短HTTP超时。缺owner信号时派发前拒绝，普通管理RPC仍为原10秒短界。此区别避免已派发导航在原期限前被私有桥切断；未知网页效果与未确认清理仍保留，HTTP中止或debugger分离不构成成功证明。[真实loopback回归](test/isolated/desktop-browser-transport.test.ts)核跨10秒一次回复、管理短界、取消后零迟到派发以及认证／响应字节限制；五项36断言通过，另有原共享transport十四项181断言通过，不能代替修后真实模型后台流程。

Main自产失败proof沿单个准确Native请求保存，防固定daemon压平错误后丢失未派发／只读失败／未知区别。只在`launch(headless:true,engine:chrome,webmcp:false)`内，对空参`WebMCP.enable`且准确Host证明`not_dispatched/browser_page_method_denied`的可选探测不设置整条操作失败闩锁；原CDP拒绝仍返回给后端，Main方法集不扩大。依据是[固定0.45.1的enable_domains_direct](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/browser.rs#L2005)明确忽略该探测失败。必需方法、普通业务调用、错误租约、参数／proof不匹配及未配对或网络未知均不获此例外；原失败后继派发屏障保持。真实dev曾在此把可选拒绝扩大成startup_failed，准确记录由[Desktop owner](../desktop/docs/browser.md#统一浏览器入口候选2026-10-28)保存。

handoff/resume登记为完整控制权转换；close、原context取消与实际10分钟timer均先禁止新转换，再等待在途转换，收下已知迟到新租约后准确撤销。停止期间不会再开始新daemon/WS，已创建但ready未到的资源也由同一关闭路径收口；丢失新租约回执仍unknown，不重发resume。Service截图返回前再次核控制/租约状态，拒绝关闭后迟到响应。[内存回归](../desktop/test/isolated/native-browser-shared-transport.test.ts)覆盖上述三种停止来源、回执/ready边界、重复close与丢回执；mock不证明真实网页重新控制或Native实机资格。

2026-10-28实机首次导航未确认后，静态核固定上游0.39.4（commit `04ba5264dade678062c3cdcce0f4f293e748249f`）：[direct_page与导航等待](https://github.com/vercel-labs/agent-browser/blob/04ba5264dade678062c3cdcce0f4f293e748249f/cli/src/native/browser.rs)以空字符串标识唯一页面，生命周期匹配要求`Some("")`；[CDP client](https://github.com/vercel-labs/agent-browser/blob/04ba5264dade678062c3cdcce0f4f293e748249f/cli/src/native/cdp/client.rs)却会在出站命令省略空sessionId，入站事件不自行补齐。现仅在私有单页事件转发时显式发送`sessionId:''`；非空target/session继续拒绝，不扩大Main方法或renderer输入，不改上游脚本或工具/协议版本。

原[共享transport回归](../desktop/test/isolated/native-browser-shared-transport.test.ts)核真实Host→内存HTTP→Service poll→WS的生命周期等待，CDP回复前/后的Page.domContentEventFired都必须按该空标识匹配才确认；另核foreign target与异常非空事件批次不能被归一成根页。该受控证据只证明适配合同修正，不能推定完整CDP实机或其他平台资格。原Job unknown、有限清理范围及真实页面过程证据归[Desktop候选](../desktop/docs/browser.md#普通页面控制租约候选2026-10-27未发布)。

Native页面准入由[desktop-browser-authorization](src/desktop-browser-authorization.ts)在 `browser.open` 原Tool内、`operations.ensure` 之前绑定原最终 `dispatchAuthorization`。它同时核真实Execution已派发、活跃Run、Store／Session／work、准确原始input摘要及Main保留的具体页面，不从模型或renderer读取权限模式。三种模式均直接通过固定浏览器能力的审批豁免，不运行自动审核器、不请求用户审批，也不追加页面Question；硬能力、可信Workspace和准确来源仍核实。需要登录、验证码等人工处理时释放控制并正常回复，由用户处理后发新消息。Main私有prepare/commit/inspect/cancel保持短请求；commit收据绑定原Tool Execution及派发证明摘要。旧版页面授权记录拒绝读取和恢复。当前记录中的明确拒绝及unknown不能转成新的许可。ACK未知只inspect同requestId，不能重投或用别页arm补全。

010、012历史实机曾因自动审核器丢失或返回空结果而使浏览器流程进入人工审批；原失败及记录保留。当前会话控制和观察沿用注册豁免。默认 Auto 在点击、输入等操作前核对页面和目标，沿用网站授权，不装配逐项审批或 Continue／Resume。通用工具的技术审核失败作为原Tool失败回到下一Model，不伪造用户决定；准确范围见[权限owner](../../packages/agent/src/permissions/README.md)。

原 `browser.session` Job再核准确 `browser.open` 父链、同Session记录、原输入及页面绑定。Tool、Job和Action均保留真实effects与独立硬能力核对，按固定注册身份识别常规豁免，风险动作先核权。没有把Job伪标为safeRead，也没有按当前mode复用一次审核的旁路。额外权限叶、未知和旧记录不能取得该豁免。Controller在新VM准入前等待上一终态Run的Job真实stop／dispose；无法确认清理则保留原unknown，不能用新Job覆盖。

[真实Runtime／SQLite矩阵](test/isolated/desktop-browser-authorization-runtime.test.ts)使用正式能力分类、固定模型与transport／executor替身，核三模式零checker／零审批／零Question、硬能力拒绝、准确来源、取消及ACK未知。[正式Service装配测试](test/isolated/browser-permission-composition.test.ts)保留真实配置resolver、持久mode／trust、Operations和SQLite，仅替换代码／页面效果边界，核模式变化不产生浏览器审批、硬能力拒绝先于Main页面请求。[来源与回执反例](test/isolated/desktop-browser-authorization.test.ts)核原input摘要、直属来源、旧授权拒绝和未知证明，Main收据闭合与失效范围由[grant测试](../desktop/test/isolated/native-browser-grant.test.ts)覆盖；这些受控证据不授予真实Native或远端模型资格。

Main在arm／lease前明确返回grant_create_failed、initialization_failed或grant_changed时，确认取消原未消费intent后保留该原失败码，不以随后inspect到的expired掩盖原因。取消未确认继续unknown并保留cause；网络丢回执仍只查询原requestId，确认committed才继续，不重投。[授权Runtime矩阵](test/isolated/desktop-browser-authorization-runtime.test.ts)核创建失败的原Tool结果和零页面Job；固定模型与私有RPC替身不代证真实远端模型／Native资格。

新Run重新绑定已释放的同URL共享页时，授权适配在真实来源／最终派发证明通过后，只为首次Saved按规范化目标URL读取Controller的releasedPage(sessionId,url)，并耐久保存`requireExisting:true`与原`pageId／incarnation`。身份只来自真实Main acquire，经transport私有`sharedPageIdentity()`交给Controller；URL不提供目标身份，缺少可信身份的继续请求在Main前明确失败。A后释放B不会覆盖A的原身份查询；同URL多个已知身份的被动lookup在远端意图创建前返回明确歧义，不能退化为fresh创建。普通新URL不附加该要求；旧记录只沿原申请inspect，不追溯补身份或取得新热控制。私有prepareGrant回执及inspect必须保留同一flag、原身份、existing类型和URL，不能改投新页面；Main在prepare、commit及acquire核原Page对象／id／incarnation／navigation和URL。缺页或变址准确返回`browser_page_existing_missing/mismatch`，不进入创建、导航或刷新路径。该收紧沿原open子调用，不增加公开Tool输入或worker协议。[正式装配回归](test/isolated/browser-permission-composition.test.ts)连接真实Main grant与Runtime／SQLite，核既有页成功及missing／mismatch的零创建、零CDP、零审核／Question。

首次Native导航结果未知时，只有原transport真实stop／dispose、原WebSocket close、server关闭、daemon及在途请求收口都确认后，才可从Main release回执提供`releasedSharedPage()`。回执严格闭合原leaseId、pageId、incarnation与无凭据HTTP(S)实际URL／有界标题；closed或矛盾回执、捕获确认前已取消、错误身份、坏URL和真实通道unknown不提供恢复描述。已经确认并缓存的释放回执在完整dispose后是只读事实，不因随后Job signal结束丢失；getter不做新I/O或授予控制，旧通道仍拒绝输入。此被动描述不确认旧导航成功，也不授权新建页。Agent须再核原owner终态，新Run经existing-only重绑原actualURL并成功取得新snapshot后才能输入或导航。其它URL在新观察前返回`browser_page_recovery_required`，不创建远端intent。完整恢复边界与反例归[Browser owner](../../packages/agent/src/tools/browser/README.md)，旧Job／Tool的unknown保持。

Native的navigate／url／title现在由同一个transport沿私有Main `navigate/pageState`处理，使用原nativeResult互斥与inflight，不调用daemon的导航后Runtime metadata读取。Main成功回执精确闭合leaseId、pageId、incarnation、navigation、url、title；Service核原三身份、navigation不倒退、无凭据HTTP(S)／状态空白及128字符标题。共享Native内部url结果同时携同一receipt的title，供Controller现有初始化消费；避免同页重绑的空初值在释放时覆盖当前标题，不额外读取、拼接不同瞬间或兜底旧标题，真实空标题仍保空。title单项及standalone保持原合同。错误／缺失／foreign回执保完整性fence并排空原资源，不靠URL、当前tab或daemon文字补成功。Native capture内部前后metadata经可信attachment回调共用同一Main事实，回调不序列化到provider／daemon／模型；standalone及现有语义读取后端保持。

owned navigate沿原35秒默认／既有配置请求预算，不再被普通私有RPC的10秒截断；close先中止本地owned HTTP，再沿原revoke、inflight、daemon、release收口。Main raw CDP未结算仍占原pending，停止本地等待不证明网页效果结束。direct导航也记入原nativeCommand的possibleEffects，仅该条Main准确not_dispatched回执可撤回自身计数；并行桥接拒绝不能把已派发导航unknown降级。2026-10-30完整transport文件80项476断言通过，含真实Main HTTP Host接线、唯一原页导航、同URL另一页、错误回执、取消和迟到回复，以及实际跨10秒期限；Native真实owner替身回归另核capture只从Main读取metadata。均为离线合同证据，不授予最新客户端实机资格。

2026-10-30此链与实际Main／WebSocket五文件联合回归106项1260断言通过，Service类型和Biome通过。包括缺身份零Main请求、回显身份变化拒绝、不同URL新页，以及WS断开后同id换incarnation或owner再连旧代理时零CDP／零重新acquire。代理连接仅为原lease的通信，不自动恢复或重放旧操作；每次Main请求重核真实目标／控制权。真实daemon和Native画面仍按Desktop owner单独验收。

授权适配首次持久化当前尝试后，先保存同一工作的 pending 屏障，再允许 Main prepare。屏障缺失时只检查当前工作的原授权记录。resolved 只表示该尝试已结算。旧拒绝记录和不完整的授权证明会阻止同一工作继续请求，不改写原始记录。

恢复要求 Browser 快照字段。当前 Run 保存的 null 或 Browser 指纹均须精确核对。见[模型绑定回归](test/isolated/model-transport.test.ts)。

浏览器新授权的私有请求标识由 Service 生成并持久化一次，携带固定时间范围；冷恢复沿原记录 inspect，不因超时、Main重启或记录丢失重新 prepare。旧请求标识、旧问答授权和缺少页面身份的原申请拒绝恢复，未知结果不能重放。此调整不改变公开工具或协议版本。

2026-11-06 持久默认目录差量：[权限链路](test/isolated/git-worktree-permissions.test.ts)整文件10项／109断言通过（5个启动隔离HOME子进程各自核1pass0fail），验证根与默认 worker child 的手动／Auto 省略 path 流程、批准前零mkdir、四个原Job复用、按原回执删除保留分支，以及 workspace_write 不扩权。默认根为可信 homedir() 下 `.kite-code/worktrees`，Bun会缓存启动HOME，测试必须在子进程启动时隔离并在任何Git变更前核对。

## 办公文件交付与输入引用

当前 Service 通过[执行身份](src/configuration/shell-inputs.ts)解析可读输入，普通文件交付由主会话最终消息中[文件链接、目标类型和本轮创建或修改时间](../../packages/agent/src/business/output-collection.README.md#shell-文件交付)决定。没有运行时文档请求目录或专用发布进程。

`output_library` 提供 `GET /v1/output-library`。Service 使用认证主体和请求 Store 调用[存储查询](../../packages/agent/src/storage/sqlite/output-collection.ts)，按登记的产物和来源会话名称筛选，每页最多 50 件。翻页键包含发布时间、原 Session 和记录键。会话被请求移除后不再出现在目录中。目录只交付展示元数据，文件解析和原件流继续使用原会话端点。 [跨包读取约束](../../docs/active/private-artifact-storage.md#当前办公交付与编辑边界)

`output_library_removal` 提供 `POST /v1/output-library/remove`。请求绑定 Store、原会话与精确文件 target。Service 验证主体、根会话及原件引用后保存该主体的目录移除记录，重复请求返回同一 target。目录在分页前过滤该记录，会话交付和原件仍可读取。 [HTTP 回归](test/isolated/output-files.test.ts)

[命令绑定](src/configuration/create-run-binding.ts)只为主会话提供宿主内部的文件读取回调。文件工具必须可用，且当前工作区受信任。读取前后核验模式、信任版本和执行根身份。

[文件读取](src/file-checkpoint-configuration.ts)使用固定目录句柄和严格读取，核对当前授权和文件名，拒绝符号链接、硬链接和不稳定文件。按文件身份合并别名，读取时再次核实身份。所有普通链接均按类型和本轮文件时间筛选，写入方式不影响收集条件。读取时按单件上限和剩余额度限制字节数，超额后继续检查后续文件。Full 模式允许外部普通文件绝对路径。工作区外的一次 Shell 写入审批不构成持续归档许可。

[Shell 恢复回归](test/isolated/shell-recovery.test.ts)核对部分写入、原进程停止及单次补权。[父子任务回归](test/isolated/shell-configuration.permissions.cases.ts)核对并发同名输出、取消、重开和主会话引用归属。

[最终回复归档回归](test/isolated/final-file-links.test.ts)覆盖内置工具写入和编辑后仍按时间判断、外部改写后的快照内容、源码与文档混排、SVG、只读项目引用、本轮新建、保留旧修改时间的副本、旧文件更新、跨轮只读复用、标题不绕过筛选、写入快照引用不进入模型请求、代码块、工具伪链接、外部路径、隔离、同名文件和跨轮版本。[边界回归](test/isolated/final-file-boundaries.test.ts)覆盖隔离脚本写回后的类型和时间筛选、权限变化、敏感名称、路径解码、超额后继续收集小文件与空文件、提交回滚、跨身份读取及冷启动重放。

Windows x64 上，使用[隔离桌面夹具](../desktop/test/session-files-browser-runner.fixture.ts)的受控回复、真实 Service 和 SQLite，依次发送 `REFERENCES`、`REPORT`、`REVISIT` 和 `REPORT`。第一轮四条引用只在正文显示。夹具在两次 `REPORT` 期间分别新建、改写报告，`REVISIT` 回复与前一轮相同但只读。正文先出现，前四轮的累计文件卡为 0、1、1、2。另一次会话依次发送 `CODE`、`DIAGRAM`、`REPORT`、`REVISIT`。修改源码和 JSON 时只保留正文链接，加入 SVG 后只显示这张图。新增报告后有两份附件，再次引用和刷新页面均未重复收集。另用 `WRITTEN` 和 `OVERWRITTEN` 执行实际写入和编辑，在第二次回复前对同一文件作外部改写。两轮各收集一份快照，第二轮保存外部改写后的内容。随后发送 `REPORT` 和 `REVISIT`，新建报告后增加一份，只读引用没有增加附件，刷新后仍为三份。浏览器夹具不提供 Electron 的原生打开操作，链接与文件卡的目标选择由[主进程回归](../desktop/test/native-file-changes.test.ts)另行验证。

2026-12-29 在 Windows x64 使用 Codex `gpt-6-luna` 真实会话复测。只读引用四份旧文档时没有附件，混合改动只收集 Markdown 和 SVG，再次只读引用及刷新后仍为两份。原件被改写后，独立 Electron 预览从归档副本读到原文。另用指定链接顺序的回复验证批次剩余 1 MiB 时跳过 2 MiB 文件并收集后续 1 字节文件，额度用尽后仍能收集空文件。本轮未更新的旧文件和非本地地址均不收集。另用同一模型分别给旧文档、新源码和新文档加上原交付标题，只有新文档入选。文件工具的原始执行记录仍包含快照，后续模型请求不再收到写入和编辑的快照 ID。

以下收集器及发布助手说明适用于历史记录、恢复和显式装配旧收集器的宿主。默认 Service 的新命令不启动该流程。

[运行绑定](src/configuration/create-run-binding.ts)在快照读取前后核对授权。`x-kite-reply-links: 1` 允许会话首窗和指定 Run 的文件页返回排序用的 `replyKeys`。最终消息的 `replyTargetKeys` 按 `[storeId, sessionId, messageId, linkPath]` 的 JSON UTF-8 字节计算 SHA-256，保留核验过的路径拼写，分隔符统一为 `/`。这些摘要不授予读取权限，也不包含原始路径。配对桌面仍可按 Run 请求收集记录的 `stagingKey`。[真实 Shell 和 HTTP 回归](test/isolated/shell-document-delivery.test.ts)

默认权限装配只接纳宿主实际 Files collector Job，并用 Store 的原 Action/operation/producer/allocation 完整链及当前 attempt/startCommand/intent 请求证明动态描述。其已绑定自有暂存到私有 Artifact 的归档属于 `read`＋`record_write` 内部持久化，不是 safeRead 或用户任意外部文件写；三种模式沿原 policy 自动归档，当前 trust 与注入 ceiling 不放宽。模型 Run 不增加此 Job 能力。adapter 前权限拒绝以可见失败收口，禁普通重试、冷 owner 不重放，原执行事实保留；私有暂存独立保留7天后才可清理，未知执行仍保留。对应[默认权限回归](test/isolated/output-collection.test.ts)覆盖三种模式、伪造来源/attempt、trust 撤销和注入拒绝。

具备流式 Artifact port 的 Service 宣告 `output_files`。支持流式产出的 Service 同时宣告 `output_file_path_keys`。列表显式请求 `includePathKey=true` 时，已核实交付路径的记录附带会话范围内的 `pathKey`，默认列表省略该字段。声明 `output_file_content_hashes` 时，列表可独立请求 `includeContentHash=true` 读取已授权产出的原 Artifact SHA-256。支持 `generated_image_outputs` 的服务默认在分页前排除生图工具交付，`generatedImagesOnly=true` 只列出该类原图，继续按原会话身份解析。文件库保留全部交付。同源 schema 定义 `/output-files` 列表、`/resolve`、`/retry` 与 `/pdf-page`；全部按认证主体及准确 Store/Session/locator 解析。PDF 页图由现有 PDF.js worker按需生成，返回指定页 PNG 及可选的有界真实文本层；原始文件可独立下载。文本层使用与 PNG 相同的 viewport，保留文本顺序、方向和变换，字体仅允许通用白名单；缺文本与不可用明确区分，不执行 OCR、不接受任意 HTML，也不扩大原文件权限。Artifact GET 为有背压的二进制流，完整EOF验证原字节，关闭和取消等待原迭代器释放。Main必须在临时落盘完成SHA/size核实后才发布保存文件，HTTP头不单独证明完整文件。

`input-files/from-output` 按原版本导入目标会话。`input-files/prepare-working` 和直接提交上传引用共用 [Artifact Store 的文件准备](../../packages/agent/src/runtime/artifacts.ts)。附件直接关联已有不可变 Blob。原文件名由引用保留，原件按内容摘要寻址。macOS 通过同一分片内的只读相对链接保留安全扩展名，OfficeCLI 可直接读取。链接必须指向同目录下已核验的摘要文件。无扩展名时使用原件路径。只有最终回复中通过[交付核验](../../packages/agent/src/business/output-collection.README.md#shell-文件交付)的本地链接会关联普通文件交付。相同内容复用字节，授权按 Store、会话、命令和导入身份独立判断。宿主逐块校验大小和摘要，拒绝链接替换、绑定冲突及内容变化。原工作区只用于验证提交来源，不再承载附件。

2026-11-11 Linux x64/Bun1.4.4基于`0d17ab9`的办公分支，[真实 Bash→HTTP→输入→工作副本回归](test/isolated/output-files.test.ts)1项17断言、[native路径与失败安全回归](../../packages/agent/test/isolated/tools/input-working-files.test.ts)5项20断言通过。模型由固定fixture提供，Bash、SQLite、Artifact、native文件I/O及HTTP为真实链路；不是外部模型或Electron视觉验收。

HTTP流的[传输owner](src/artifact-stream.ts)对正常EOF、客户端取消和异常next/return统一落定；清理未知保留原错误并使Service关闭失败，不把已closed generator的后续return成功当成首次清理成功。[故障回归](test/isolated/artifact-stream.test.ts)专门覆盖return和EOF-finally抛错、取消、背压及单次结算。

[最终链接收集](src/file-checkpoint-configuration.ts)在读取正文之前核验文件身份与大小。超过自动归档额度的文件保留原路径，后续小文件照常收集。此额度不控制工作区写回或桌面预览。任务绑定保留项目写回有效期及本轮新建数据库的版本摘要，不累计扣减文件数。

桌面大 PDF 在隔离文档内分段读取，不走整份 JSON 传输。小文件只读预览使用内部 UI `POST /v1/sessions/:id/preview/pdf-snapshot`。原路径由 Main 授权后提交受限 base64、SHA-256、Store／Session 和页码，请求体上限 90 MiB，解码上限 64 MiB。已保存附件使用同一入口提交原引用 ID 和摘要。Service 按当前主体、Store 与 Session 的精确引用读取已保存 PDF，源文件上限 256 MiB。页码使用正整数，实际页数由文档决定。两种输入共用最多两个并发读取与渲染、60 秒取消和原页图 DTO。原路径使用一次性私有缓存，附件使用原摘要的分页缓存。请求中没有文件路径字段，派生页不登记为产物。

清除会话授权时，Service 在持久化清除结果后通知配对的 Main 撤销对应的网页导航许可，未确认通知时不向客户端报告清除完成。

连接审核的 selectedMcpServer 取自 Run 已选配置，连接 Tool 和后台 Job 按准确 serverId 投影同一名称，不采用模型自报的名称。

MCP Agent 工具由 [permission-configuration](src/permission-configuration.ts) 核实宿主注册或所选动态目录，按 [MCP 权限](src/mcp-tool-permissions.ts) 核对连接及工具身份。工具自述不能签发授权。

## MCP 选定工具与外部文件

[子 Agent MCP 权限与连接复用](../../docs/plans/2026-12-30-subagent-mcp-permissions.md)已接入普通匿名 HTTP 路径。可信宿主用 `mcpSources.http.isIsolatedEndpoint` 核定端点隔离，另用 `readBindings` 登记允许的工具、精确输入和修订。两者均不从用户 MCP 配置或目录取信。没有隔离证明时各自连接，没有查询登记时不开放探索或跨执行者查询复用。[来源继承](src/mcp-sources/create-selection.ts)核原命令、委派和已选范围，[查询登记](src/mcp-read-bindings.ts)核结构、参数与身份。连接授权与业务审批分开，借用者保留自己的注册与回执。

[连接解析](src/mcp-sources/create-resolver.ts)只在已选隔离端点的直接 general 子任务实际请求同一连接时等待父级待答，等待可取消，超时不给权限。借用前核对真实原启动命令、角色版本、Store 与未撤销的原活动连接，派发时由 SQLite 再核一次。[HTTP 适配器](src/mcp-http-port.ts)只在宿主声明隔离的路径核对每个 POST 的独立响应编号，不接受反向请求、批次或流式混用。不具备该性质的服务保留独立连接。见[并发回归](test/isolated/subagent-mcp-boundaries.test.ts)和[响应隔离](test/isolated/mcp-http-port.test.ts)。

[默认 MCP 装配](src/mcp-configuration.ts)沿用 lifecycle 的实际已选 ToolDefinition。缺少明确直接授权的请求走用户确认，拒绝或过期时不发出调用。

旧版 [SDK 回归](test/isolated/mcp-configuration.test.ts) 中涉及审批模型投影的断言不代表现行执行行为。

默认 Files 在硬门禁后对符合条件的普通外部文本进行私有预读，用户同意前不把正文送给任务模型。拒绝、取消和源文件变化见[外部文件测试](test/isolated/full-external-files.test.ts)。

[请求压缩](src/model-request-compression.ts)仅对官方 OpenAI Responses 准确地址、至少 256 KiB 且未指定编码的 JSON POST 启用。zstd 体积未缩小或本地编码器失败时，未取消的原请求只发送一次。压缩请求收到未重定向的 HTTP 415 且响应明确声明 `Accept-Encoding: identity` 时，只回退一次，后续在该服务实例的同一会话内直接用原文。宿主只记录收到明确编码拒绝的会话 ID，普通会话不保留状态。Worker 启动时接收当前选择，发现编码拒绝时回报宿主。原文仍被拒绝（HTTP 415）时，以 `model_request_format_rejected` 结算，不进入传输重连。取消、含糊的 415、其他 HTTP 错误和网络异常不触发编码回退。见[回归](test/isolated/model-request-compression.test.ts)。远端明确 HTTP 413 与未知网络失败由 AI/Core 区分；Core 的[本地图窗口](../../packages/agent/src/model-body/README.md#工具视觉结果)不把传输压缩率当作供应商接收阈值。Files 工具仅按当前授权读取图片。

手动 `context.compress`／`context.compression.reset` 在 Host 未显式选择模型时，只把当前上下文选择、同主体最近成功普通业务 Run 的模型 ID 和 effort 当偏好；由当前配置重新解析。历史快照须具备匹配的模型绑定摘要，缺失或不一致时拒绝读取。Service 核对当前 provider、协议、endpoint 和远端模型身份，身份改变或模型撤销时拒绝，不静默改投全局默认。原凭据、权限、transport、图片交付回执不继承；首 Run 协议锁仍独立检查，无可用历史时保留原默认行为。传输路由变化后旧图片回执仍可能不可用，这是保守隔离而非可由偏好解除的限制。

## 网页搜索与模型配置

自动模式优先匹配当前用户模型的独立搜索服务，核对别名、协议、地址、模型和凭据引用。多个同类账号需要明确选用。搜索测试可传本次 `modelId`，省略时仅使用本会话的成功业务模型记录或独立可用的搜索连接。原生搜索资格仍绑定原会话和连接。其他 OpenAI API Run 优先选择有资格且获准的原生路由。其余 Chat Completions 的 DeepSeek 备用搜索从用户层官方 DeepSeek 配置派生，只接受明确选用的模型连接或唯一可用连接。普通模型的列表顺序回退不作为搜索账户选择。[选择规则](src/web-search-configuration.ts) · [路由与恢复验证](test/isolated/web-search-routing.test.ts)

没有匹配的独立接口时，自动模式下的 Responses Run 使用已选用户模型的服务端搜索，本机连接沿用已验证的登录信息。Service 封存端点、模型、配置及凭据来源的摘要，逐查询走现有 `web.search` 权限判定。独立请求只带查询与既有搜索指令，结果保存在原工具执行中供主模型续轮。端点拒绝 `web_search` 或未确认搜索时，原工具反馈相应结果。[绑定](src/web-search-bindings.ts) · [OpenAI 与兼容端点](test/isolated/web-search-native-binding.test.ts) · [本机登录通道请求与证据](test/isolated/codex-connection.test.ts) · [自动选择取舍](../../.agents/notes/implemented/bug-fix/2026-12-06-codex-web-search-account.md)

[搜索服务表](src/web-search-services.ts)按提供商类型和完整官方地址匹配模型连接，集中定义搜索目的地址、请求和结果字段。[传输层](src/web-search-providers.ts)只使用表中固定地址，禁重定向，限制查询及回传材料大小，不向聚合网关推断搜索能力。Jina 的搜索地址为同一凭据所属的 `s.jina.ai`。[百炼](src/web-search-bailian.ts)只使用北京通用连接，通过已有 MCP SDK 在官方固定地址初始化并调用一次 `bailian_web_search`。不注册额外工具，不连接服务端主动事件通道，不复用计划专用密钥。一次调用的响应合计受相同的容量限制。[HTTP 约束](src/web-search-http.ts) · [百炼测试](test/isolated/web-search-bailian.test.ts)

MiniMax 两种套餐共用地址。[用户配置](src/user-configuration.ts)保存凭据时仅对可识别的 MiniMax 订阅或不可用于搜索的凭据记录与新引用一致的 `searchCredential` 类型提示，替换凭据时重算或清除。行内密钥直接判断，旧凭据库引用缺少类型时不推断订阅。派发前再次核对密钥格式。提示只进入连接元数据，不进入模型参数，读取候选不访问凭据库。[按连接派发与边界测试](test/isolated/web-search-services.test.ts) · [凭据轮换测试](test/isolated/provider-settings.test.ts)

手动模式由 `registeredSearchBindings` 从相同的已配置模型连接生成候选。每个合格连接只有一个选项，标识绑定适配器、别名、官方地址和凭据引用，与显示名及模型列表无关。同名或与其他账号的区分标签冲突时显示配置别名。状态名最多 120 字符，绑定和派发保留完整别名。[账号区分与校验](test/isolated/web-search-configuration.test.ts)配置文件用 `webSearch.bindingId` 区分新选择与旧 `providerId`。旧独立账户条目保留在本地，不能成为派发依据。[配置管理](src/configuration-management.ts)在原 readSet 下重新核对标识，保存不探测提供商、不解析密钥。新 Run 及显式测试只使用所选连接，不能核实原绑定时不改用自动路线。恢复和子 Run 仍受原账户摘要及权限约束。实际请求时才从模型凭据库解析原凭据。[设置与重开](test/isolated/web-search-settings.test.ts) · [独立搜索取舍](../../.agents/notes/implemented/feature/2026-12-13-web-search-provider-binding.md)

普通搜索按获准的 Tool Execution 派发，Service 不为每个 Run 设置搜索次数上限。派发去重和 SQLite 回归见[普通网页搜索](../../packages/agent/src/tools/web-search/README.md)。

### 桌面技能安装与历史注册

新 Run 通过 [内置安装技能](../../packages/agent/assets/skills/skill-installer/SKILL.md)了解来源核验与安装步骤，通过已有文件和 Shell 工具按当前权限操作。加载技能不会增加工具或登记安装收尾义务。显式工具配置也不能启用旧安装工具。[会话装配回归](test/isolated/assembly-http.test.ts)

macOS 配对服务在已获准的窗口动作启动后经本机带凭据的通道通知 Main，结束或取消时按 Job 身份停止捕获。连续预览不向执行器返回图像，不改变动作成功条件或触发重试。另行授权的视觉操作通过同一私有通道只传递当前窗口的一帧或消费一次图片引用。截图通过工具的视觉结果进入模型，脚本只能取得引用和尺寸。

macOS GUI 宿主具备随包桌面程序和隔离脚本资产时，[默认配置](src/configuration-defaults.ts)选入 `computer.execute`。执行器与浏览器使用同一组构建资产，电脑控制独立于浏览器开关和页面驱动。每次脚本创建独立进程，工具启动及原生动作派发时检查电脑操控开关和宿主提供的辅助功能权限。[本机测试](test/isolated/computer-execute.test.ts)使用受控模型、真实隔离执行器和随包程序检查三种权限模式。

[桌面操作](../../packages/agent/assets/skills/computer-use/SKILL.md) 使用[独立构建](scripts/build-desktop-assets.ts)的只读目录。构建按当前系统和架构从锁定的 agent-desktop npm 包复制 CLI 与平台辅助程序，核对 SHA-256 并附 Apache 2.0 许可。启动时 [运行时](src/desktop-runtime.ts) 复核清单，缺失或损坏时不提供桌面程序。Windows x64 构建还使用 MSVC 编译[后台面板展开程序](native/windows-disclosure.cc)，独立校验其摘要，缺失或损坏时不启用该程序。Windows x64 配对桌面宿主把路径与摘要交给专用工具，Shell 环境不注入 `KITE_AGENT_DESKTOP`。[Windows 执行器](src/windows-computer-executor.ts)复用随包 QuickJS WASM，每次单独建立脚本环境，只交换 JSON，不要求启用追踪。程序和执行器就绪时默认选择 `computer.execute`，技能按本轮实际能力加载。见[服务集成回归](test/isolated/windows-computer-execute.test.ts)。其他平台沿用环境变量。[默认宿主](src/process-service.ts) 仅在有此程序时把 `shell.execute` 加入技能允许集，仍与本轮已选工具相交。该允许集适用于声明此依赖的所有技能，不增加 Shell 权限。macOS 仅由配对的 Electron Service 提供已有的 GUI 命令入口。技能通过该入口运行 CLI 检查辅助功能，沿用每条命令的原审批要求。宿主单独向受信任的 macOS GUI Job 提供程序位置。只有[固定应用操作](../../packages/agent/src/jobs/desktop-application.ts)能按应用授权，见[授权回归](test/isolated/desktop-application.test.ts)。[打包验证](test/isolated/desktop-runtime.test.ts)

会话安装随正文发布[固定 Python 脚本](../../packages/agent/assets/skills/skill-installer/scripts/install.py)，不构建或注入安装命令。模型选择来源、版本和范围，经现有 Shell 运行脚本。Service 为审核提供固定安装脚本路径和按发布清单校验原文的读取函数，不接受命令指定的外部读取路径。脚本核验归档、保留原始字节、拒绝覆盖并回读校验。[文件传输回归](test/isolated/skill-installer.test.ts)。Service 不提供跨文件事务或自动回滚。脚本使用系统临时目录，不在技能目录下暂存。复制中断时目标目录可能只包含配套文件，安装失败后须先检查实际落盘状态。无法确认目录归属时保留现场。[桌面市场](src/skill-publication.ts)继续使用独立的发布实现。

已退役的 `skills.install`、`skills.register.github`、`skills.resource` 不再注册。依赖旧工具的运行拒绝恢复，不改用新入口重放。[恢复边界回归](test/isolated/browser-execution-configuration.test.ts)

内置 `skill-creator` 以 `kite.skill-creator` 身份进入同源目录。Service 在模型请求中提供摘要，正文经 `load_skill` 按需读取。模型通过本轮已授权的文件工具写入或修改技能文件。 [技能正文](../../packages/agent/assets/skills/skill-creator/SKILL.md) · [加载与写入回归](test/isolated/assembly-http.test.ts)

默认子 Agent 装配从父轮封存的工具中继承能力，并按准确的扩展、定义及版本排除根会话拥有的 `mcp.source.register` v1。[子配置](src/child-configuration.ts) · [能力继承回归](test/isolated/child-skill-capability-inheritance.test.ts)

## Agent Plugins 受管来源

[桌面展示清单](../../packages/plugins/src/catalogue/apps.ts)为飞书、Linear、Notion、GitHub 提供稳定 ID 和界面文案。[发布清单](../../packages/plugins/src/releases.ts)按同一 ID 追加不可改写的连接声明。[受信解析](src/agent-marketplace-apps.ts)只从本机声明重建 HTTPS 候选。每个应用从 `0.1.0` 起步，清单必须保留这一版。版本号由三段非负整数组成，按主版本、次版本、补丁版本的数值依次比较。重复 ID、重复版本、前导零和非稳定版本均不接受。前三项使用 OAuth，GitHub 只接受凭据库提供的 Bearer。应用版本标识 Kite 的连接声明，不代表远端软件版本。清单展示和安装登记都在本机完成。用户确认安装后，即使没有项目或会话，桌面端也可以发起浏览器授权。

[Google Workspace 安装入口](src/google-workspace.ts)只向已配对桌面提供私有路由。导入桌面 JSON 后，密钥进入当前 Profile 的 MCP 凭据库，配置只引用不透明凭据 ID。导入不发起授权；各服务在首次连接时仅向当前操作提供固定地址与范围的临时用户 MCP 来源。登录并读回就绪的工具清单后，核对原配置版本，再写入独立用户 MCP 来源。首次取消或失败不新增来源，写入冲突时释放临时连接。已保存的来源在重连失败时保留。重启后可读回共用客户端；断开一项只清其本地授权，不影响其余服务或共用凭据。Gmail 使用独立 `kite-google-gmail` 来源，固定 `https://gmailmcp.googleapis.com/mcp/v1self` 和唯一 `https://www.googleapis.com/auth/gmail.readonly` 授权，不申请发送、草稿或修改权限。self-mode 本身并非只读：官方工具表仍列出部分写操作，实际能力受 OAuth 范围及原工具权限校验约束；此入口不承诺发送邮件。Gmail 的隔离测试覆盖固定端点、精确授权、失败状态和独立断开，尚未进行真实账户授权或读取邮件。[官方配置与范围](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server) · [官方工具表](https://developers.google.com/workspace/guides/mcp-server-tools)。macOS 隔离端到端已验证一次导入、重开恢复、Drive 登录取得 12 个工具及独立断开；未调用账户数据工具。

[内置应用账号接口](src/plugin-authorization.ts)仅供桌面配对服务使用。桌面 Main 与 Service 共享路径、请求和响应定义。仅 Service 加载[授权处理器](src/plugin-authorization-handler.ts)及其凭据和配置依赖。私有 POST 拒绝网页 Origin、查询参数、工作区、会话和外部地址。Main 固定 Store、插件、版本、安装代次和服务，写入需要当前观察。服务通过[注册记录](src/plugin-store/create-store.ts)复验内置身份、启用状态和准确端点。需令牌的应用通过该接口把密钥保存到系统凭据库，回执不含凭据或授权地址。首次保存可附带单次连接标识。[授权处理器](src/plugin-authorization-handler.ts)等待对应连接完成握手和工具发现，分别返回凭据保存状态和有限的连接错误码。仅使用本次打开期间的 HTTP POST 结果，协议协商重试成功后不保留先前失败。远端响应正文、异常文本和密钥不进入回执。取消仅作用于同一安装实例对应的在途连接，不撤销凭据或已完成的连接。固定令牌应用使用 Bearer。可配置地址的应用按声明生成标头，不接受客户端指定标头名称或认证方式。

[账号凭据](src/plugin-accounts.ts)按 Profile、Store、插件安装实例、服务和固定端点隔离。OAuth 与各项目实际使用时共用凭据锁，GitHub 沿用原 Registry 凭据库。旧工作区 OAuth 凭据不自动提升为共享授权。同一激活代次只接受一次在途操作，查回和取消核对原操作标识。服务关闭时停止等待，回调换码和保存前复验安装代次。范围不符、组件停用或卸载重装均不能接收旧授权。

[内置应用连接检查](src/mcp-sources/create-source-context.ts)按安装代次与凭据版本记录。同一配置中的其他项目可以复用已验证的连接结果。实际使用仍核对当前来源选择、工作区权限与会话，工具连接、执行和审批不共享。其他来源继续按原工作区检查。[隔离回归](test/isolated/plugin-authorization.test.ts)覆盖无项目授权、两个项目的实际连接、重新读取账号、清除凭据和拒绝旧回调。

[发布](src/plugin-store/create-publication.ts)与[冷读](src/plugin-store/create-plugin-files.ts)都复验保留的 `kite-apps:` 身份、来源、revision 及完整结构化快照。其他仓库不能声明这些身份。相同显示名称或相似端点不能继承内置授权。已发布版本保留对应声明供安装读回。冷读核对记录版本与规范化清单。初期预览安装只有命中各自固定 revision 的四份声明才按 `0.1.0` 展示与比较，不重写快照、安装实例或凭据绑定。新声明使用独立的 Registry 名称空间，避免未来同号发布与预览记录混淆。结构与摘要一致但高于本机所知版本的声明只判为不支持，禁止加载、使用凭据及覆盖安装。普通升级必须指向本机最新声明，回退只允许当前记录的上一份快照。两者在准备与发布时均核对完整连接配置，服务路径和凭据要求不可静默迁移。连接继续按所选 Store、工作区、会话及服务身份处理。[应用回归](test/isolated/agent-marketplace-apps.test.ts)

自定义 Git 安装显式保存分支、标签、提交或代表默认分支的 `ref: null`。缺少 `ref` 的旧登记返回 `plugin_store_current_unsupported`，保留原文件。

[插件 Store](src/plugin-store/create-store.ts)只按当前登记的插件 ID、准确 revision 与技能名读取已声明的 `SKILL.md`，核对实际文件和原摘要，去除头部后返回正文。[本地读取回归](test/isolated/agent-plugin-store.test.ts)覆盖错版本、路径和内容被替换。

[插件目录](src/plugin-catalogue.ts)是配对桌面专用的只读端口。私有 POST 不接受网页 Origin、查询参数、端点和资源路径。读取前后核对 Store、会话、工作区信任和服务就绪条件。已选且安装绑定有效的应用在目录就绪前可保存应用标识和配置摘要。工具名称由实际代理定义补充，读取展示信息不会发起连接。[后台连接管理](src/profile-app-connections.ts)独立持有已授权内置应用的传输，不绑定任何工作区、会话或连接 Job。启动、授权成功和凭据变化时按安装实例与服务器 ID 管理连接。并发读取共用在途握手，停用、卸载、换号及服务关闭时回收传输。运行装配仅向独立选中该来源、安装实例和配置匹配的调用方提供工具。模型可以查看服务，只有内置应用时不会取得连接工具，混合目录也会在审批前拦截向内置应用发起的模型连接请求。工具调用与审批始终归调用方。新 Run 的 `snapshot.mcp.toolLabels` 可保存所选内置应用的显示信息，包括应用标识、服务标识、配置摘要、工具原名及定义版本。名称与版本条目共用 256 KiB 预算，只读取已就绪或正在建立的连接，不为展示发起连接，不保存参数、描述或凭据，不参与授权。[会话快照投影](../../packages/agent/src/storage/sqlite/mcp-display.ts)在裁剪配置和回执正文前核对原 Run 的服务选择、配置摘要、工具版本与名称哈希。会话窗口和会话状态的 Execution 可携带只读 `mcpDisplay`，仅包含服务名、工具名和可核实的应用标识。其他受管插件只在同一工作区复用匹配的原连接，保留原 Job 的停止依据。没有匹配连接时首次工具请求得到空快照，这个端口不创建连接。插件 HTTP 传输在原有的地址核对、凭据和请求限制下协商协议。只有服务声明 Skills 扩展和资源能力后才允许用户分别读取列表及指定正文。响应用严格结构校验，禁止透传原错误、凭据和任意资源。[配对与连接回归](test/isolated/mcp-source-configuration.test.ts)

未授权的内置应用详情直接使用按版本随附的本地目录，不请求匿名接口。独立的 `publicTools` 接口 只接收 Store 和内置条目 ID，由 Service 从内置目录解析固定 HTTPS 地址，匿名握手并读取工具清单。此操作无需安装，不读取凭据、不调用工具，也不改变连接状态。服务返回 401 或 403 时标记需要授权。已授权的内置应用还可通过[配对账号接口](src/plugin-authorization.ts)的 `tools` 操作[预览工具](src/plugin-account-tools.ts)。[账号管理](src/plugin-accounts.ts)核对安装实例、版本、固定端点和凭据修订。内置应用解除授权时，远端明确不支持撤销才在同一账号锁内改为清除本机凭据，回执保留 `revocationUnsupported`。撤销失败或结果未知不会触发这条回退。读取使用独立的短时 HTTP 客户端，只允许握手、必要通知和 `tools/list`，不打开浏览器，不创建会话连接或发布模型工具。最多同时 8 次读取，每次限时 15 秒，最多 32 页、1024 项和 2 MiB 工具摘要。游标重复、条目重名、超限或凭据变化时拒绝整份结果。读取前自动续期成功时只额外返回续期标记，供桌面重新核对账号操作资格。更新账号或服务关闭会中止相关读取。[账号回归](test/isolated/plugin-authorization.test.ts)和[传输回归](test/isolated/mcp-http-port.test.ts)覆盖跨页结果、凭据变化及禁止工具调用。

[受管包加载](src/agent-plugin-package.ts)对 Git 来源的包校验 Agent Plugins 1.0 根 `plugin.json`，再从固定位置读取 MCP 和 Skill。归档校验按固定提交及精确包子目录保留普通文件。包可以同时报告可用组件和不支持项。受管记录保存来源条目 ID、提交及组件路径。受管版本文件位于 `agent-plugins/<插件 ID>/versions/<revision>-<content>`，同仓库的多个条目各自管理。启用与更新通过原子替换当前记录生效，旧版本的实际路径保持可读，直到插件被移除。重启后的 Skill 读回和 STDIO 准备分别按其准确封存及当前授权代次核验。直接导入的 GitHub 仓库根包使用单独的仓库目录和校验。见[安装回归](test/isolated/agent-marketplace-installation.test.ts)。

[受管安装 Store](src/agent-plugin-store.ts)在发布活动记录时写入 Unix 毫秒时间。首次安装记录 `installedAt` 和 `updatedAt`，更新及回退保留已知的首次安装时间，并在最终切换时刷新 `updatedAt`。缺少时间字段的旧活动记录拒绝读取。检查、暂存、启停及幂等读回沿用原时间。已安装投影读取活动记录，包内容和版本快照的摘要仍用于校验原文件。

原生包校验覆盖系统配置、组件路径和 Skill 声明。[包解析回归](test/isolated/agent-plugin-package.test.ts)

用户选择删除插件运行数据时，[安装 Store](src/agent-plugin-store.ts)在撤下注册前记录本次准确的清理意图。若清理受阻，原插件保持已移除。随后安装同一插件时，Store 核实注册已撤下并完成原数据清理，才发布新的安装代次。意图随 Profile 保留，清理只读取该插件的规范目录。有可核实的现行注册时，用户再次明确卸载可更新或取消有效的旧意图。保留旧版安装目录下的数据时，Store 在撤下注册前将数据移至同一 Profile 的私有目录。两处目录均有数据时保留原安装及原数据，提示核对。凭据由独立的配置入口管理。[卸载回归](test/isolated/agent-marketplace-installation.test.ts)

受管插件更新在现有安装边界准备不可变版本，由配对 Desktop 的[私有发布端口](src/marketplace-publication.ts)接收准确旧版及候选身份。候选下载和完整验证均在事务前完成，配对 Service 分段扫描全部文件与目录，校验内容并记录文件身份，在扫描期间继续响应会话读取。SQLite 持有本 Profile 的写事务时检查未结工作与 Store 身份。切换前复核原记录、候选记录、全部候选路径的文件属性及原清单摘要。恢复使用同一完整性检查。候选准备后出现资源删除、增添或改写时，保留现用版本和运行数据。新工作与版本切换使用同一 Store 写入边界。正在执行、待审批或仍待协调的工作保留原版本。Windows 实测包括旧空闲读取之后进入的 Run、保留旧绑定、活动时拒绝更新或恢复，以及 Run 结束后显式重试。[候选完整性回归](test/isolated/agent-marketplace-installation.test.ts)

Windows 的真配对 Service 回归在 700 份资源校验尚未完成时读取原会话，通过取消保留旧版，再经原私有发布请求成功安装候选更新。在独立的 1,000 个 4 KiB 文件样本中，前置分段扫描约 1.47 秒，期间处理了 166 个事件循环轮次，观察到的最大间隔为 19 毫秒。随后最终提交约 180 毫秒，包含文件属性核对和当前指针写入。[Service 入口回归](test/isolated/process-service.test.ts)

版本切换的空闲检查只接受本进程持有、已就绪且无在途请求的所选插件旧连接。核对安装代次与具体服务器后，Core 同步暂停该范围的新请求，SQLite 复验对应的无 Run 连接 Job 和原持久回执。其他连接仍受活动检查，因为受管来源变化也会改变工作区的完整来源读集。明确未发布时解除暂停。确认发布后，在事务外沿原连接生命周期停止旧传输并核对持久结果。已切换但旧连接停止未确认时，私有端口返回该情况供 Desktop 精确读回并提示。版本指针未知时保留原连接隔离，读回不重复写入。见 [连接生命周期](../../packages/agent/src/mcp/README.md)与 [Store 发布门禁](../../packages/agent/src/storage/README.md#marketplace-发布与任务接纳)。

移除受管安装时，[同一私有端口](src/marketplace-publication.ts)在 Store 写锁内核对完整注册摘要，并封住该插件的新 MCP 开启。目标插件已就绪、在途或正建立的连接由原生命周期在事务外停止，随后读回原 Job 的持久终态。其他任务与连接继续运行。等待期间进入的普通工作仍可接纳。临时 SQLite 写锁竞争在原请求内等待，只有确认事务尚未开始才再申请写锁。停止无法核实时保留原注册及原连接隔离。取得停止证明后持锁复核准确原安装，再移动原安装目录。Worker 清理准确移除的目录和运行数据。[配对发布回归](test/isolated/process-service.test.ts) · [安装回归](test/isolated/agent-marketplace-installation.test.ts) · [连接回归](../../packages/agent/test/isolated/mcp/lifecycle.test.ts)

停用插件及切换包内组件复用私有发布端口和现行注册摘要校验，适用于内置应用及自定义仓库安装。短写事务核实 Store 与准确安装后保存开关，可以与活动 Run 共存。原包资源、封存技能与安装版本继续保留，更新和回退带上当前偏好。停用 MCP 时，在事务内隔离相应服务器的原连接，写入成功后在事务外关闭并读回原 Job。已经派发的调用会得到真实结果，连接未确认时继续隔离旧范围并向设置页返回实际状态。实际任务的继续、失败及恢复由原运行流程持有。[配对回归](test/isolated/process-service.test.ts) · [安装 Store 回归](test/isolated/agent-plugin-store.test.ts)

真实配对 Service 的私有 HTTP 与 SQLite 回归让另一个 Store 连接在原空闲 Job 停止期间接纳工作。第二次持锁检查返回忙碌，原注册字节保持且没有写入清理意图。工作收束后，显式重试才移除该注册。错误身份与原请求重放均未再次触发连接停止。连接的实际进程回收由生命周期和原生夹具另行验证。[配对门禁回归](test/isolated/process-service.test.ts)

早期的先停连接再写开关方案曾以 Windows 实际开发配对 Service 启动两个隔离的 STDIO 插件。两个连接分别通过来源、操作与 Job 审批，并读取真实工具目录。停用目标时，原 Job 以已确认停止的取消终态保存，Windows 原进程句柄记录的实际退出时间早于注册写入约 209 毫秒。另一插件的进程和持久 Job 记录保持，由配对 Service 正常退出时收束。此证据覆盖原 guardian 的关闭，当前开关的写入顺序见上文。

另一隔离 Windows Profile 验证了选择删除数据的真实空闲卸载。目标进程和原 Job 的停止均有原证明，Windows 进程退出时间早于写入清理意图约 162 毫秒。注册撤下时，准确的退役安装和运行数据均可核对。原 Desktop Worker 完成清理，只移除该安装和所选数据。另一已连接插件的进程、注册和运行数据保持，配对 Service 正常退出并收束所属进程树。此次通过真实 Service 私有端口和实际 Worker 触发。

[受管服务声明](src/agent-plugin-registry.ts)将固定版本的 HTTPS Streamable HTTP、npm 或 PyPI 候选映射至受管 MCP。安装记录保存所选结构化声明和其摘要。无需预设标头的远程配置沿现有连接和 OAuth 流程。明确可省且没有值、默认值或模板的可选标头和环境变量可以省略。固定 HTTPS 候选可声明 Bearer、API Key、受限命名的 `X-` 凭据标头或完整的 Cloudflare Access 服务令牌标头对。最多八项凭据可在安装后完整配置。解析拒绝重复名称、网络控制标头、上游字面值、默认值及复合模板。其他标头、需要额外凭据的安装参数和任意启动参数标记不可用或待配置。可信宿主可设置 HTTPS `KITE_MARKETPLACE_NPM_REGISTRY` 或 `KITE_MARKETPLACE_PYPI_INDEX` 覆盖默认索引。配对 Desktop 通过固定允许列表将两个具名配置交给 Service。值不进入安装记录，改变镜像会令旧来源许可失效。[分发校验](test/isolated/agent-plugin-registry.test.ts) · [配对进程回归](test/isolated/paired-proxy.test.ts) · [桌面插件](../desktop/docs/preview-and-plugins.md#native-插件设置)

配对 Desktop 可从已取得使用权的制品读取经散列核验的 Node、npm 与 uv 工具。npm 依赖闭包作为普通归档列入现有制品清单，只有在本机连接 Job 获准之后才解包、核验并使用。Registry 仍通过 guardian 启动，启动器、Python 选择及镜像变化重新计算来源身份。无随包运行时的既有宿主沿原路径解析 npx、uvx。依赖缓存按 Profile 和插件隔离在短路径，兼顾 Windows 原生 DLL 的路径限制。[制品运行时](src/registry-runtime-assets.ts) · [连接装配](src/registry-python-runtime.ts)

已登记的 npm 和 PyPI 包可以包含必填应用参数。封存的参数声明保留原顺序及固定值，支持有界字符串、十进制数字、布尔值和声明的选项。用户从配对 Desktop 的[私有配置端口](src/registry-mcp-package-config.ts)核对准确 Store、工作区、Session 和原表单后整组保存或清除。参数保存在所选安装实例及封存内容的本机配置中，准确回退时可再次读回该版本已有值。参数缺失时来源只有待配置事实，用户填写的值只在所选设置详情和启动所需的私有范围读取。改动参与来源读集，旧许可不能用于新的启动。实际调用以固定包版本为开端，解析后的应用参数按原序置于包后。可执行入口、启动器选项和环境仍由宿主决定。[分发校验](test/isolated/agent-plugin-registry.test.ts) · [回退回归](test/isolated/agent-marketplace-installation.test.ts)

Windows 的配对 Service 回归使用真实 SQLite、原有来源审批和实际 guardian 子进程。确认保存之前与连接等待审批时改参数之后均观察到零启动。重新批准后，子进程收到固定包标识及新的单项应用参数。清除后拒绝新调用。用于本机验证的 Model HTTP 夹具收到正常请求，未收到参数原值。原审批内容和持久回执也未暴露参数。该验证使用受控本地 npm 夹具。[实际连接回归](test/isolated/mcp-source-configuration.test.ts)

Registry 本地包可声明必填、无默认值的环境变量。只封存经验证的名称及遮罩标记。配对 Service 的同一配置端口用独立 Vault 记录保存整组值，归属绑定 Profile、Store、插件、服务器、安装实例和准确版本内容。当前记录仅持有材料版本、槽位及存在状态。候选槽写入并逐项核对读回后，才以原观察切换当前记录。切换前失败保留旧组，切换后只移除原 Vault 槽。结果无法确认时，设置只读取当前状态。旧连接不能继续接受 Kite 派发的新请求。已经启动的进程须沿原生命周期停止。[凭据轮换回归](test/isolated/registry-package-environment.test.ts)

Windows 原生凭据库沿四个独立进程实测本地环境组的首次保存、冷读和轮换、再次冷读和清除、清除后冷读。同一组 7,076 字节在两个槽分别跨 10 个原生分片，旧槽在轮换或清除后读不到原值。探针使用独立合成命名空间，退出后验证两个准确槽及其分片均无残留。

包含此配置的本地包通过已准入的原 STDIO Job 交给固定应用启动器。下载与依赖准备只使用明确的包源和最小安装环境，在单独目录运行。npm 在禁用生命周期脚本的模式下准备锁文件和安装，并核资源来源、完整性及最终 Node 入口。PyPI 使用仅 wheel 的私有环境，再核对准确分发和 console 入口。只有最终应用收到该组值。宿主不将这些值加入命令、来源预览、模型材料或持久执行记录。guardian 确认原进程树已退出后，Service 才尝试回收原安装目录。进程所有权未知或目录身份核对失败时保留目录。[npm 启动回归](../../packages/agent/test/isolated/mcp/registry-local-launcher.test.ts) · [PyPI 启动回归](../../packages/agent/test/isolated/mcp/registry-pypi-launch.test.ts)

语雀的本地候选固定为官方 `yuque-mcp@1.3.1`，只声明一个保密环境字段 `YUQUE_TOKEN`，不把 REST 地址当作 MCP，也不向命令参数或静态环境写入凭据。[候选声明](../../packages/plugins/src/catalogue/standard-mcp.ts)与[解析回归](test/isolated/agent-marketplace-apps.test.ts)覆盖历史 HTTP 记录与未发布候选的分离。候选不进入公开安装或更新；还需把应用连接接入受管 STDIO 并单独验证 `yuque_get_user` 回执。仅发现工具不能证明令牌有效，发布前还须限制为已核实的只读工具。

所有使用 Token 或 OAuth 的内置 Profile HTTP 应用共用同一连接验收规则：带凭据的工具目录和元数据 RPC 成功后，同一端点、同一协议的无凭据对照须对已成功的 MCP POST 返回 401/403，才发布账户连接及安装回执。公开目录、GET/SSE 拒绝、JSON-RPC 错误、不同方法的响应、超时或关闭未确认都不算凭据验证。验证不调用业务工具；明确无凭据的公开应用保留原连接流程，不把公开入口当作账户授权。 双模式服务可由内置发行声明指定官方强制登录入口；带凭据请求及无凭据对照都走该入口，不以公开目录替代认证。固定登录参数只写入原 HTTPS 请求路径，不包含令牌，不读取用户或远端提供的参数。不同认证方式和入口的发行版保留原安装身份，现有凭据不会自动迁移。

Joplin 预设只接受明确的 HTTP 回环端口与 `/mcp`。凭据库保存无查询参数的地址和 Token；受管连接重新核对目标后才在原直连请求上编码 `token`，不交给 SDK、代理或重定向，不接收带 Token 的配置 URL，也不转发可能回显请求的错误正文。思源笔记预设使用 `Authorization: Token …`。两者按认证模式分隔现有凭据，旧 `X-API-Key` 不会自动重用。应用市场暂不接受两者的新安装，直到客户端实连验收完成。[传输回归](test/isolated/mcp-notes-http-port.test.ts) · [凭据校验](test/isolated/mcp-registry-headers.test.ts) · [连接验收](test/isolated/mcp-profile-credential-verification.test.ts)

固定启动器为依赖准备失败和应用入口校验失败保留两个退出值。最终插件应用的异常退出归入业务进程失败，无法报告启动器的准备阶段。Service 只从该启动器所属 STDIO Job 的受管停止证据读取阶段结果，已知原因沿原连接 Action 和 Job 返回。取消或结束无法确认时保留原恢复语义。无此启动器的旧路径继续使用原启动和连接错误。[npm 启动回归](../../packages/agent/test/isolated/mcp/registry-local-launcher.test.ts) · [连接生命周期回归](../../packages/agent/test/isolated/mcp/lifecycle.test.ts)

Windows 的配对私有 HTTP 验证用受控 Registry 声明和真实 Time 2026.11.27。以固定 CPython 3.13.18、官方 uv 0.13.12 和预缓存的官方 wheel 准备应用。观察到 uv 的环境准备和依赖安装均未收到合成凭据，最终应用启动环境中的值与保存材料一致。来源、连接 Job 和业务工具分别获准，业务批准前无 `tools/call`，批准后一次调用返回 `Pacific/Chatham`。来源投影、本机模型夹具与执行记录均未出现该值。该验证使用离线缓存和隔离凭据库。[Desktop 的 npm 实窗验证](../desktop/docs/preview-and-plugins.md#native-插件设置)

Windows 未签名桌面专用候选经正式安装后，独立宿主从隔离前缀启动原配对 Service，运行时和 guardian 均来自该制品。审批后启动真实 Memory MCP 2.2.2 并读出 9 个工具。包内容取自预先核对的缓存，npm 仍发出了公开镜像的元数据查询。由本机模型夹具请求 `read_graph`，收到工具批准后产生一次成功执行并返回空图。退出后从原 Job 核对 guardian 结束、工具服务器已等待回收，所属进程树为零。默认沙箱的受限进程令牌会在打开私有 stdin 管道时返回 Windows 错误 5。同一制品在本机正常账户下通过该流程，私有 ACL 沿原实现执行。[Native 安装验收](../desktop/docs/native-release.md#构建与安装)

同一未签名 Windows 候选在另一隔离安装从制品启动原配对 Service 和 guardian。受控 Registry 声明通过原设置保存 `Pacific/Chatham`，由随包 uvx 0.13.12 在新环境启动官方 Time 2026.11.27。新环境绑定已经校验的 CPython 3.13.18，并核对实际安装包的版本。来源、连接操作、连接 Job 和工具分别获准后，本机模型夹具触发一次 `get_current_time`，返回指定时区和有效时间戳。随后从原 Job 核对所属进程树为零，配对宿主正常退出。此次预热了官方 wheel 缓存，沿正常索引策略运行，未测量公网元数据流量。[Native 安装验收](../desktop/docs/native-release.md#构建与安装)

Windows 另用受控 Registry 声明将官方 Time `2026.11.27` 的 `--local-timezone` 设为必填。由经校验的 uvx 和 Python 3.13.18 从保留的依赖缓存离线组装新环境。配对 Service 从已安装待配置开始，保存 `Pacific/Chatham` 后等待来源与连接审批。实际 guardian 把时区参数交给固定的真实 PyPI 包。`get_current_time({})` 在独立工具批准前零调用，批准后恰好一次，返回所配置时区及时间。使用本机模型替身，Registry 声明和本机 DNS 均在隔离环境控制。[固定 PyPI 版本与参数](https://pypi.org/project/mcp-server-time/2026.11.27/)

缺少 Python 时，配对 Service 将显式准备意图绑定到原 Store、会话、工作区、插件版本、服务器与固定分发。只读状态没有下载或进程操作。确认后下载经精确摘要核验的 CPython 分发，再核对普通文件树的固定摘要，以暂存目录原子发布到 Profile。取消会等待原操作结算，读取状态不会重提。连接获准后在开进程前复验整棵受管文件树，通过绝对解释器路径交给 uvx。GitHub 的跳转仅限发布附件主机。Windows 与 macOS 的 x64、arm64 使用各自固定的官方归档。[运行时安装](src/registry-python-installation.ts) · [已固定分发](https://github.com/astral-sh/python-build-standalone/releases/tag/20261124)

本轮 Windows 隔离 Service 使用空依赖缓存和排除环境 Node 的配置运行真实 Memory MCP 2.2.2。来源 Job 获准前没有 npm 解包、缓存或 guardian 启动，随后使用制品 Node 和私有 npm CLI，23.5 秒取得 9 个工具。PyPI Time 2026.11.27 的隔离验收从缺少解释器开始。明确确认后准备固定 Python 3.13.18，再由受管 uvx 安装真实依赖。两条路径均在独立工具批准前观察到零 `tools/call`，批准后恰好一次，分别取得空图和 UTC 时间。使用本机模型替身，Python 归档由已核验的官方字节在测试中回放。Python 首次试验的依赖 DLL 路径达 267 字符且加载失败，迁移后对应路径约 167 字符并完成业务调用。

另一次使用同一约 22 MB 官方归档核对 Windows 的落盘和损坏恢复。原已损坏的准确目录保留，约 55 秒完成准备与完整读回核验，未遗留准备目录。此次仅执行 Python 准备，没有连接插件或调用工具。

WordPress 草稿接入目前只有 [Service 侧适配](src/wordpress-host.ts)，未在客户端应用目录开放。连接使用用户选定的公开 HTTPS 站点和应用专用密码；首次保存前验证账号有编辑权、无发布权。凭据按 Profile、Store 和安装身份隔离；重连不改变站点，显式换绑后旧批准失效。网络连接在当前站点解析并校验公开地址，TLS 将连接绑定到已校验地址，不跟随重定向。业务写入唯一支持创建草稿，需核销宿主对准确站点、连接版本和内容的单次批准；网络或回执不明不会自动重试。配对入口和现有审批所有者尚未接入，不将模拟测试视作真实站点验收。[连接回归](test/isolated/wordpress-connector.test.ts) · [网络回归](test/isolated/wordpress-public-network.test.ts)

[Registry 凭据管理](src/registry-mcp-credentials.ts)经配对 Desktop 私有端口核对当前 Store、会话工作区和启用的原受管来源。系统凭据库的专属记录由 Profile、Store、插件和服务器身份、安装实例、完整端点及准确标头集合限定。重新安装使用新实例，单标头安装继续使用原材料格式。多项凭据以一个 Vault 记录整组保存或清除。保存前核对原观察和完整字段，结果未知时以只读状态核对。连接 Job 在原来源和权限准入后冻结凭据版本。每次请求复核当前材料，并向固定 HTTPS 端点注入准确标头集合。换用或清除后旧材料不再用于新的请求，返回 401 时提示检查凭据。[凭据回归](test/isolated/registry-mcp-credentials.test.ts) · [运行链回归](test/isolated/mcp-source-configuration.test.ts)

Windows 原生凭据库用随机测试账户验证 4,096 字符的合成 API Key。新 Vault 读回准确值，清除后另建 Vault 确认缺少凭据，测试结束删除原生账户与分段并复读确认。独立的受控 TLS 回归验证无凭据时零 DNS 与上游请求，错误凭据返回 401 后保留有限错误，换用有效值后取得工具目录，清除后无旧凭据请求或复用的就绪结果。

Windows 原生凭据库另使用随机测试账户写入 7,432 字节的三项合成凭据，核对十个实际分段。独立进程读回准确字段后整组清除，另一新进程确认不存在可用凭据。最终删除测试账户并复读所有 88 个可能分段。默认隔离身份在第一次原生写入报告 `ERROR_ACCESS_DENIED`，上述成功结果使用获准的 Windows 宿主身份。受控 SQLite 和 TLS 回归另核对缺字段与错字段、连接携带完整标头及清除后拒绝旧材料。

Windows 隔离 Electron 44.3.0 通过实际配对 Service 连接受控 HTTPS Registry MCP，独立来源、连接 Action 和连接 Job 获准后先执行 `initialize`、初始化通知、GET 和 `tools/list`。本机合成模型请求工具后，原审批卡未获准时没有业务请求。单次批准只产生一个 `tools/call`，服务端核对准确工具名、有界参数及唯一的合成 API Key 标头。远端响应暂缓时，模型尚未收到结果。释放后，Core 保存原批准和成功的 Tool 执行，模型读到准确结果，Windows 原窗口显示对应最终回复。测试的回环证书及凭据库均由隔离配对 Service 装配，公开远程业务仍无通过证据。[实窗过程](../desktop/docs/preview-and-plugins.md#native-插件设置)

工作区远程连接的 DNS 解析失败和目标地址拒绝，由[可信 HTTP 端口](src/mcp-http-port.ts)在创建传输前给出准确原因。Core 只在原连接标识及持久终态核验后发布明确失败。网络取消、结果未知及其他失败仍使用各自原回执。回归核对真实 SQLite 回执、原始 DNS 诊断与地址隔离，以及冷读取不重连。Windows 复跑使用官方已发布的 Microsoft Learn 1.0.0 条目补足 Registry 本次不可达，随后由真实端口解析官方端点，读回 DNS 失败及原 Job 明确终态。此次没有取得远程工具目录。[连接回归](test/isolated/mcp-source-configuration.test.ts) · [Microsoft Learn 官方 Registry 条目](https://registry.modelcontextprotocol.io/v0.1/servers/com.microsoft%2Fmicrosoft-learn-mcp/versions/1.0.0)

隔离 Windows 试验使用已安装的 Memory 包和复制到测试目录的已验证 npm 缓存。本机合成模型请求 `read_graph({})`。修复后，工具参数在原 MCP Worker 校验通过才进入独立审批。允许一次前 `tools/call` 零次，批准后恰好一次，返回空 `entities` 和 `relations`。全程只有两次本机模型替身请求。

同一 Windows 主机从空隔离依赖缓存连接固定 Registry PyPI 候选 `io.github.modelcontextprotocol/server-time` 2026.11.27。使用经校验的 Astral uv 0.13.10 和现有 CPython 3.14.7。获准后观察到 guardian 发送 `initialize`、uvx 下载并安装 32 个包、收到初始化响应、发送 `tools/list`，以及读回包含 `get_current_time` 的 3 个已发布工具。全项 13.79 秒、模型调用与业务工具调用零次，试验配置已关闭。Service 只对已核实的 Registry STDIO 安装使用 60 秒启动预算。此次 macOS 尚无实机结果。见[来源验证](src/agent-plugin-store.ts)、[宿主桥接](src/mcp-source-configuration.ts)和[生命周期回归](../../packages/agent/test/isolated/mcp/lifecycle.test.ts)。

另一份 Windows 空依赖缓存试验用相同固定 PyPI 包执行 `get_current_time`。本机合成模型发出调用意图，SQLite 记录真实 Tool 审批。一次性批准前 `tools/call` 零次，批准后恰好发送一次并读回 UTC ISO 时间。全程只有两次本机模型替身请求。

[直接导入 GitHub 仓库根包](src/agent-plugin-package.ts)只接受 Agent Plugins 1.0 的目录结构，按规范保留未知字段的隔离提示，对无效可选组件不发布能力。[GitHub 导入](src/agent-plugin-github.ts)在用户 Profile 下以 `git clone --no-checkout` 浅克隆公开仓库。宿主以独立环境运行 Git，禁用凭据、钩子和子模块，核对所选提交后才生成该提交的文件清单。Git 缺失或拉取失败时尝试匿名下载同一版本的 GitHub 归档，在同一 Profile 下流式解包并核对提交。拉取进程退出后异步清理暂存目录，以处理 Windows 上 Git 写出的只读对象。两条路径按区间读取与散列磁盘归档，安装按块写入普通文件，包体和资产不设固定字节或文件总数上限。清单与宿主记录仍遵循原有格式和展示边界。[安装记录](src/agent-plugin-store.ts)与完整仓库目录一同发布。显式更新核对原仓库、版本引用和新旧提交，发布后重新生成安装代次。卸载撤下当前注册并删除仓库文件。

直接导入只接受公开 GitHub 仓库根目录的 Agent Plugins 1.0 清单。先验证包并解析技能和 MCP 来源，再按本地记录管理安装。包声明不能改变宿主权限。

### 插件本地目录

注册写入与恢复使用规范的 `组织/仓库` 身份。存储按处理的文件数报告进度。只读核对区分已安装、缺失、损坏和不支持的记录，损坏记录拒绝覆盖。

```text
<profile>/agent-plugins/
  <repo>/
    plugin.json
    mcp.json
    skills/<name>/SKILL.md
    .kite-plugin/{current.json,files.json,owner}
  .kite-plugin-state/<market-id>/{data,connection-checks}
```

通过验证的普通仓库文件保留原相对位置。保留目录 `.kite-plugin` 内的记录保存原版本引用、准确提交、安装代次与文件摘要。暂存内容核验完成后才发布到仓库名目录。目录匹配忽略大小写，冲突拒绝覆盖。旧安装目录和旧连接检查记录保留原文件，返回不支持的安装状态。用户数据、凭据及工具回执不随仓库文件删除。

卸载先移走包目录再清理文件，允许会话仍在运行时发起。Windows 文件占用可能导致目录无法移走，此时保留当前注册。目录已经移走但文件仍被占用时，存储报告待清理结果；删除重试或匹配仓库的重装可以再次清理。更新移走已替换的版本，旧版会话只能读取仍存在且匹配身份的技能文件。

插件安装数据以本地文件为唯一来源，不通过数据库索引或还原安装记录。后台枚举忽略缺失或无法识别的记录、版本和必要文件，不保留不可用管理项。用户显式发起写操作时仍不能覆盖现存但无法核验的数据。可选资源在读取时按原知识边界处理，列举插件时不预读全部资源。插件 Skill 文件消失时，冻结的版本标识仅用于核对原 Run 配置，不重新生成安装记录。运行中的上下文和原 Run 恢复均跳过缺失的受管知识，保留其他能力，不加载另一版本。已经绑定的 MCP 执行、凭据和冷恢复仍遵循原权限与结果核验，不因目录消失推定旧操作完成或未执行。

Service 按当前工作区将包内 Skill 接入原[知识来源](src/skill-source.ts)，原 Run 封存版本化的插件条目 ID、提交、内容摘要和技能相对路径，以稳定的知识 ID 和正文摘要定位仍在磁盘上的同一版本。已有的绝对路径引用仍只在核验原目录的同一 Profile 内读取。恢复时缺少准确版本的技能会被跳过。未发布原型的拆分市场目录不做迁移，通用离线备份不因此扩大到市场文件。插件昵称不覆盖已有自定义 Skill ID。Service 从已核验且启用的安装记录投影 Streamable HTTP 和 STDIO 来源，作为当前配置下各工作区的默认来源许可。对准确来源已有拒绝的工作区保留原决定，读回已保存决定时仍核对原问题和当前绑定。管理端只在隐式 MCP 选择时发现已准入的受管插件来源，不覆盖显式选择。连接、凭据及工具派发复核所属工作区和权限。安装代次纳入来源身份，卸载重装或更新后的新调用使用准确的新摘要。同工作区 MCP 来源集合变化遵循原完整 read-set，在线连接可能需要按原流程重连，独立配置和已保存决定不改写。[设置操作](../../docs/handbook/clients/desktop/README.md#插件) · [受管安装和工作区回归](test/isolated/agent-plugin-store.test.ts)

受管 STDIO 从已经安装的原始 `mcp.json` 和来源摘要恢复声明，已有安装可直接使用。将参数、环境变量值及工作目录中的 `PLUGIN_ROOT` 和 `PLUGIN_DATA` 占位符展开一次，默认工作目录为原包根。包内相对命令和配置的工作目录分别核对其所属目录；外部可执行命令从宿主可信 PATH 解析。连接 Job 在启动端口前复核当前安装代次、包内文件和工作目录，首次创建市场数据目录。验证失败结算为连接失败，进程尚未启动。实际启动和退出由原 STDIO guardian 管理，仅传递受限的系统环境和通过校验的包声明环境。Windows 长工作目录依赖同目录的可用系统短路径。包更新保留数据目录，更新后的新连接使用已核验的新快照。[STDIO 解析](src/agent-plugin-stdio.ts) · [连接 Job 回归](test/isolated/mcp-source-configuration.test.ts)

[受管脚本](src/sandbox-javascript.ts)复用随包分发的 QuickJS WASM 并校验固定摘要。每次新建无宿主绑定的实例，内存上限 16 MiB、栈 256 KiB、执行预算 250 毫秒。缺少运行时不回退系统解释器。

Windows 和 macOS 普通 Shell 的[配置校验](../../packages/agent/src/permissions/shell-assets.ts)不按变量数、总字节数或单值长度删减环境。键名须非空且不含等号，键和值均不能含 NUL。宿主环境和工具目录的[合并结果](src/windows-shell-environment.ts)按实际内容派发，操作系统拒绝启动时不删变量重试。

运行绑定为受管 Shell 解析可读资源。访问必须追溯到同一会话内的原始工具、活动 Run 及选中上下文。macOS 宿主复核资源根、文件身份和原件摘要后，为进程授予精确只读权限。普通执行与隔离项目副本使用同一绝对路径。

Windows [权限管理](src/permission-management.ts)在默认值、会话读取和切换 Auto 前核实当前用户的沙箱就绪状态。旧 Auto 在不可用时暂按请求批准处理，[授权](src/permission-configuration.ts)使用同次观测抑制普通工作区写入免审。显式 Full 不变。见[Windows 服务](../../docs/active/windows-shell-sandbox.md#可选网络防护服务)。
