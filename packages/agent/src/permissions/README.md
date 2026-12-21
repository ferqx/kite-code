# 权限策略与 Shell 授权

Windows 同一进程只绑定一次当前宿主可执行文件的初始摘要。普通 Shell 派发不重读工作树 Worker 的解释器，工作树 Worker 启动前仍核验，文档启动器在实际使用 Electron 时核对摘要。PowerShell 装配可复用同次探测中已核对的文件身份和摘要，独立状态检查、外部解析与进程启动仍核验实际文件。命令分类复用绑定的 rg 路径。Windows Job 仅对已证明不调用 rg 的只读计划省略 rg 读取。受限 Git Bash 使用已绑定的源摘要匹配预热结果，启动前只核对实际使用的副本和 Runner。见[派发资产测试](../../test/isolated/permissions/shell-dispatch-assets.test.ts)。

Windows Git Bash 的只读 Git 快速路径限单条查询。组合命令需要 Bash 保留解释器并派生中间进程，超过只读 Job 的两个活动进程上限，因此整个表达式沿普通权限流程处理。见[工作区只读规划](workspace-shell-read.ts)。

[能力映射](capabilities.ts)将 `builtin.visualize` 的 `visualize` 首版限定为会话内部记录写入。它不授予文件写入或网络访问，也不作为通用只读工具下放给子任务。[交互计划中的使用范围](../business/planning/README.md)由原登记身份和本轮约束共同决定。

2026-11-07 先前单次执行确认差量：[确认](../../test/isolated/execution/execution-confirmation.test.ts)、[嵌套委托](../../test/isolated/extensions/nested-actions.test.ts)、[Auto等待](../../test/isolated/execution/auto-policy-waits.test.ts)、[计时](../../test/isolated/execution/authorization-timing.test.ts)及[运行中模式](../../test/isolated/execution/live-permission-mode.test.ts)五个整文件57项／405断言通过。默认 FileRestore 与信息回归25项／316断言通过；最后仅排队 Job 的成功父状态与 ToolContext 祖先事实透传变化，不进入 FileRestore 自身 Action 的证明分支，按差量复用其1项／80断言。证据核三模式 owner 人批、独立策略不支持时零卡、有限步骤及一次消费、跨 scope 拒借、取消、硬拒绝、原 SQL 篡改、真实单槽排队与两层持槽 failfast。不新增表、Store 方法、执行循环或版本。

[GUI 会话授权](index.ts)在硬能力和工作区信任检查后、普通模式及自动审核分支之前生效。配对浏览器在打开或导航前匹配单次、会话站点或会话全站许可。Windows 电脑工具及 macOS 专用电脑动作使用独立的会话范围。应用名取自工具 app 或内部 Job 的 gui，名称与身份都进入授权摘要。首次仅接受人工确认，后续复用仍须匹配当前策略、会话和主体。普通 Shell 无法复用。macOS 显式 GUI 命令首次由人确认，固定操作共享已验证应用授权，其他命令按声明的应用名与完整命令摘要复用。见[范围测试](../../test/isolated/permissions/gui-session.test.ts)。

实际注册的内置 `image.generate@1` 保留 network 和 external 效果。三种模式下通过工作区信任和硬权限检查后直接执行，不创建常规人工或模型审批。其他来源的同名工具不继承此能力。

统一新版授权使用[工具行为注册](../tool-behavior.ts)、[结构化范围合同](../permission-grants.ts)和通用审核回执；当前接纳、消费与撤销合同归[grant owner](../storage/sqlite/permission-grants.README.md)，用户行为归[授权手册](../../../../docs/handbook/features/tools-and-approvals.md)。Shell、Files、Worktree 的领域范围由工具 owner 提供，权限、Interaction 和通用 SQL 不根据工具名计算范围。

技能搜索与加载使用只读能力。旧版对话安装工具及其专用任务授权分支已经移除。技能安装程序通过普通 Shell 和文件权限执行。旧授权标记不能用于新操作。



`createPermissionPolicy` 先读取并校验本次 policy，再将隔离副本作为可选第二参数传给 `describeCapability`；旧单参描述器兼容。描述器据此判断当前模式，不二次读取宿主偏好，修改副本也不能改变本次模式、能力集合、信任或 controlReads。Planning 审批前只做无模式的能力分类，该元数据读取不生成领域范围候选。业务条件由 Planning owner 提供，`createBusinessPermissionPolicy` 只组合 `current` 与 `gate`；批准不产生模式 ceiling。范围候选直接合成原真实权限参与方的全部稳定策略绑定，不另构造一份随后丢弃的完整权限决定；已经 allowed 的参与方和独立 checker 仍保留。接口与回归见[策略](index.ts)、[约束](constraints.ts)、[副本隔离测试](../../test/isolated/permissions/policy.test.ts)和[业务门禁组合测试](../../test/isolated/permissions/constraints.test.ts)。

MCP 资源读取和提示词获取的自动审批可携带 [原目录回执](../mcp/model-reference.ts) 中的受限元数据。仅同会话、原已派发且成功的对应目录执行、版本、修订和引用精确匹配时，传递服务器 ID、目录执行 ID、原引用及格式受限的资源 URI 或提示词名。目录数据不可信，不授予权限，实际调用仍核验完整绑定。

Windows 端由[目标解析器](../tools/windows-target-identity.ts)提供应用身份。审批核对原始输入 guiRequestedApp，复用范围只包含工具、解析后的应用名和身份摘要。Win32 程序使用最终路径与文件身份，系统应用可以使用准确的激活标识。HTTP 与 HTTPS 的默认处理程序一致时，默认浏览器和指定同一程序共享许可；不一致时单独绑定两者。macOS 按已验证的应用包路径、文件身份和控制程序匹配。

[动态 MCP 工具会话许可](mcp-session.ts)仅在工作区内修改模式下由真实的 Service 注册事实生成。复用要求原连接及工具身份、策略和已识别的操作与资源范围一致。只保存摘要，不把调用参数写进授权范围。破坏性声明和已知风险可阻止提供会话选项，未识别风险不表示服务只读。Auto 另用 builtin.mcp.auto-query，仅对明确只读、明确声明封闭范围、符合单用途查询名称与简单参数限制的调用提供复用候选。固定目标、参数键和数量上限，仅允许改变受限搜索词和页码或偏移量。可变搜索词仅适用于受支持的查询工具和已声明的字符串字段，限制为单个英文词及可选的短数字后缀，敏感词、组合操作和其他不明确输入逐次审核。候选需核对成功执行的审核证据，不产生人工许可。Full 模式不变。

MCP 动态 Tool 的审批材料通过 [untrustedMcpTool](mcp-tool-context.ts) 携带当前准确注册对象的原名称、有界描述、参数结构以及可选的布尔声明 readOnlyHint、destructiveHint、idempotentHint、openWorldHint。相互矛盾的声明同时保留。通用审核按实际参数、目的地、数据敏感性、数量和操作语义区分发现、普通读取、关联探索、可恢复修改、重大影响与未知效果。声明不改变 safeRead 或硬限制。Core 严格校验闭合形状及大小，将 canonical 内容显式纳入策略 revision，并克隆进原 `check.request`；[任务投影](../authorization-check-input.ts)保留同一字段，包括父子约束贡献，重试／历史读取只用原封存材料。该字段只能提供语义证据，不能登记可信行为或授予权限；描述中的命令、只读声称和 schema 字符串均不是审核指令。描述完整性与 schema 的 `structure_only/omitted` 明确分开。结构投影省略 `enum/const/default/examples/$ref` 等字面数据和引用，因此可能缺失关键操作、默认目标或副作用；它不是验证 schema，也不是安全／脱敏证明。能够由真实参数、描述及任务判定的普通操作仍正常判断；证据无法建立实际效果的授权时不能把未知当批准，也不能仅因信息缺失转人工。工具的完整原 schema、定义版本和执行前校验不变。

工作区内离线的[内置 OfficeCLI 查询](office-cli-read.ts)可通过只读分类，无需模型审核。分类首先核准安装包清单与实际二进制，范围仅为单条无重定向的帮助、版本及普通工作区文档的 `validate` 和有限 `get`／`query`；同名可执行文件、其他语法和文档写入不走这个路径。启动绑定准确的可执行文件，禁用自动更新及常驻进程，不继承用户 HOME 或其他环境变量；继续受原硬策略和宿主沙箱约束。Windows PowerShell 和受限 Git Bash 使用同一查询规则，在既有只读启动路径中固定实际可执行文件及参数；用普通用户权限运行的原生 Git Bash 不因此获得免审。

Shell 的模型启动入口统一为 `shell_execute`，顶层 filesystem/network 由[共享输入解析](../shell-input.ts)解释为独立请求，省略默认工作区写入／离线；原 Job 仍使用既有 command/permissions 合同。新 description 只用于展示，从风险模型输入移除，命令摘要与批准复用不使用它；完整原 Tool 输入及派发完整性摘要不删字段。前后台使用同一路径，background:true 纳入执行语义摘要，默认前台与旧 shell.launch 摘要保持原算法。运行时派生 key 不参与命令权限摘要，新调用仍有独立执行身份。工具集合、父子交集、最终范围、硬限制及超时规则保持。

默认 `explore` 的只读要求由可信任务指导和收窄工具集合表达，允许原权限内必要的临时脚本和探索产物，保持业务源码、配置和数据不变。当前版本同身份续作和冷恢复仍核原冻结指导与工具。Shell 继承父会话当前模式、权限交集和普通沙箱，不增加角色专属命令表或 OS 禁写。有限 safeRead 只决定普通策略免审，不等于角色允许列表。默认 Shell 的 Auto 合同同时核对操作风险和任务授权；需要审核的 Files 和 MCP 仍按自身任务授权合同评估，请求批准和 Full 沿各自普通策略，原 Planning 业务门禁、硬拒绝和最终派发证明保持。

[Task 分类](task-request.ts)只细化当前准确可信角色，默认目录为 `general／explore`；不为升级前旧角色或退役 carrier 提供后备分类。Service 的[权限装配](../../../../apps/service/src/permission-configuration.ts)使用当前注册定义，完整父子 Tool／Job 身份、当前 mode／trust／allowlist 与最终派发证明保持独立核验。当前版本续作和冷恢复仍核真实 carrier 与冻结配置，历史记录或同名角色不授予执行资格；默认装配与验证范围归 [Service owner](../../../../apps/service/README.md)。

实际工具定义对象与准确 kind/id/version 绑定可信行为，由宿主静态装配。行为选择 `autoReview:check/none`，可提供 `prepareReview/interpretReview`、有限 grant 候选和准确自身 Job 的证明；Run 封存 contractRef/configurationDigest，不序列化回调。`authorizeChild` 由实际父 Tool 的登记行为选择；Worktree owner 核完整已封存决策后调用原窄 Store 证明桥，Interaction 不再按 Shell Job 名选择领域算法，无登记时仍走原普通审批。硬拒绝、真实注册、工作区信任和独立人工 ceiling 仍先行；缺少可选行为沿普通单次或显式自定义 checker 合同处理。普通 Extension/MCP 描述、配置文本与模型输入不能登记可信规则。

可信行为还可声明 `executionConfirmation`：原 Execution 在 planned、未取得资源时发布一次 owner 人卡，准确绑定原调用及最多16个封闭内部 Job。`Permissions.consumesExecutionConfirmation` 仅消费本方软挑战；默认策略和业务／AND／父子组合逐方核实。原本 allowed 仍需 owner 人答；硬拒绝不建卡，未支持的独立挑战在建卡前失败，内部新增不支持条件也不发第二张卡。批准后跳过本次重复人卡／默认 reviewer，不建立 grant。准确证明及一次消费由[最终 SQL](../storage/sqlite/interaction-operations.ts)重核，信息回执不进入此路径。真实 FileRestore owner 由[Service](../../../../apps/service/src/file-checkpoint-configuration.ts)注册，通用 constraints 不再按恢复工具名称强制审批。

AND 与真实子 Agent 组合按本次返回的完整 `PermissionDecision` 对象保存各原策略决定，供本方消费 hook 核验；不以可选、可能复用的 `snapshot` 对象充当来源键。没有 snapshot 的合法策略仍可消费自己的挑战；并发授权复用 snapshot 也不能覆盖另一调用的独立 checker。聚合与封存仍使用原隔离副本，传给 hook 的是其原策略决定。[策略交错](../../test/isolated/permissions/grant-policy.test.ts)、[真实并发调用](../../test/isolated/execution/confirmation-policy-interleaving.test.ts)及[真实子 Agent](../../test/isolated/child/execution-confirmation.test.ts)覆盖这条边界。

确认声明只在当前策略未硬拒绝时准备；已接纳的人答事实在同一活跃 Execution 的资源排队与模式刷新中保留，不再次调用 owner 声明。每次派发仍重新读取当前策略、逐方核挑战并核原卡和实际展示材料，不能把这项事实当成缓存权限。2026-11-07 本轮 apply 审查后的九个相关整文件97项／1022断言通过，覆盖硬拒绝时零声明、同次声明变化、真实单槽排队时切换模式及有限 Job；当前真实模型资格另归[模型验证](../../../../tests/e2e/live/model/README.md#计划业务人答与当前工具权限)。

[Shell 事实](shell-risk-facts.ts)复用原字面 argv 解析；仅匹配实际冻结 bundled rg 身份、已支持参数及可核实环境时输出 option/value 消费关系、独立终止符与配置的 preprocessor。未知语法、同名程序和 ambient 配置保持 unavailable，保完整 raw 命令，不推成无 hook。命令指定的入口仅从工作区严格普通文件读取、受原保护路径约束，单入口最多64KiB；外部、链接、超限或无法读取的正文明确缺失。命令中用引号引用宿主声明的内置安装脚本完整路径时，宿主另行提供经发布清单校验的脚本快照，沿用同一大小上限。快照不证明脚本会被执行，禁止复用审批，派发前复核内容。语法事实不读取脚本危险程度，同 argv 的低危／高危脚本事实相同；正文 hash 另参与 fingerprint。输入不递归扫描依赖，也不为取证执行命令。

[风险合同](../shell-risk-review.ts)接收完整 operation、实际 cwd／scope、材料和 Core 核实的任务证据。任务相关的项目内局部只读检查可以符合用户目标，无需逐个列出文件。复合命令逐项判断，仍须核对敏感内容、越界链接、写入、外发和明确限制。授权来源与对话、工具结果分列，截断不推定同意。仅内置行为读取这份上下文。根任务、已核实的计划修订和有效补充单独保留。Shell 拒绝记录限 12 条及 8 KiB，省略时标记截断。读取证据时同时排除宿主保护目录和单文件。近期对话限 64 个位置和 16 KiB，在最近 33 条所选同任务公开 Shell 结果中优先保留与命令或文件名相关的帮助、版本和普通结果，最多 8 条、12 KiB，文件读取证据另限 12 KiB。对话保留连续尾部，工具证据跳过超限条目并标明缺失。切换工作树后，审核使用当前调用绑定的执行根，同名文件的读取证据还须匹配该根与 epoch。历史答复和工具输出不能独立授权。新指令或已核实的问答改变授权摘要，派发前重新核验。单条字面量 upload 命令最多核对 192 个明确文件，其他受支持的删除和 curl 命令最多四个。单文件上限 2 MiB，每批保守预留读取量，总计最多 32 MiB，只提供工作区普通文件的路径、大小和哈希。整条命令接受一次审核，派发复核已捕获的文件，不从命令前缀推断后续传输的接收方和账户。关键不确定性即使伴随 matched 也拒绝，未知内部实现本身不推翻已核实范围。强制拒绝仍优先。模型严格输出 risk、authorization、scopeMatch 和 reason。critical 或越权拒绝。范围匹配且授权 high，或普通风险且范围匹配、授权 medium 时批准，其余拒绝并给出建议。已识别的私钥、认证 token、密码或会话凭据外发优先归 critical，不能落入 high 的非凭据私有数据上传；公钥不等于私密凭据。只有缺少未知程序正文而没有其他具体高危迹象时为 ordinary；已知删除目标或外发载荷的重要不确定性为 high。已识别的本地文件外发在缺少载荷正文且没有非敏感证据时仍属载荷未核明，不要求另证私密性质；这不等于只有未知程序正文、且未识别外发效果的 ordinary 例外。普通本地窄写、接收 GET 及能力上限标签本身不构成高危。critical 不能借人工 interaction 绕过。输入准备、JSON／finish、完整输出和材料绑定失败分别保原技术错误，不冒充风险拒绝。

Auto 材料指纹进入原 operation key 和批准证据。脚本及其他依赖未确认的程序不扩大跨独立调用缓存。准确自身 Job 可沿实际模型／人工／有效 grant 依据避免重复审核。Job 启动对真实材料批准标记及本 Job 已捕获入口做 hash／对象身份复核，变化在启动前失败。该检查与 OS 最终打开文件之间仍有竞态。

[本地查询](workspace-shell-read.ts)将字面量表达式、实际工作目录、执行根和默认请求范围合并成同一启动计划。POSIX 顶层换行只分隔语法树中完整的命令，引用内的换行保留。固定系统程序执行无选项、无转义的 echo、受限 printf（字面量、%s、%%、换行与制表符）及单路径 test -e/-f/-d。缺失目标仅接受已核实本地目录下缺少的最后一级，悬空链接、敏感路径和受保护位置仍送审。各段必须可验证，保留 `&&`、`||`、`;`、管道的顺序及短路语义。参数动态、越界、混合写入或无法确认时回到原审批。固定可执行路径和逐参数引用避免工作区同名程序参与直通。普通文本查询中，操作数后可能被不同平台解释为选项的参数交回原策略。`diff` 仅验证显式文件，避免目录比较隐式选择其他路径。POSIX Git 使用[有限查询参数](git-read.ts)，禁止可选锁、外部差异转换和隐式网络，遇到外部过滤、配置包含或需检查子模块的仓库沿普通策略。查询计划进入授权摘要，派发前重算。[分类与真实进程回归](../../test/isolated/permissions/workspace-shell-read.test.ts)

Windows [Shell 权限装配](shell.ts)从实际 PowerShell AST 或 Bash 字面量命令、管道和 `&&` 组合识别可执行的只读调用。`rg` 复用同一有界 argv 语法，预处理、外部解压、未知参数和重定向退出免审路径。PowerShell 用固定 `rg` 别名和清理后的配置环境执行，Git Bash 固定读取程序并保留管道运算。有限 [Git 查询](git-read.ts)使用原生只读令牌和进程上限，详见 [Jobs owner](../jobs/README.md#默认-windows-git-bash)。判定参与命令派发摘要，工作目录、资产或范围漂移在启动前失败。显式指定工作目录时，重建 Windows Job 的资产校验同时响应本次 Job 与配置恢复的取消信号，在途读取收尾后才结束准备。

Auto 的内置 Shell 由安全分类器直放或进入审核。新审核只产生 `approve_once` 或 `reject`。旧的会话同命令与工作区前缀授权不能替代审核。模型无法创建新的人审卡，宿主独立确认、计划审阅和业务问答保持。实际 Job 的范围、当前权限和最终派发证明都需核验。旧同命令人工授权不满足 Auto Shell 审核。原装 Git Bash 保留真实当前用户文件和网络范围。源码见 [权限决策](index.ts)和[执行审批](../execution/interactions.ts)。

宿主工作区只读规划器也验证系统的 `shasum -a 256` 与 `unzip -l`。前者只哈希字面量的普通文件，不接收 stdin 或校验清单；后者只列出一个字面量 ZIP，不允许归档通配符、提取、完整性测试或重定向。固定系统程序并清除环境选项，已核验路径不得指向受保护或工作区外文件。复合命令只有每段独立通过时才走同一只读规划，仍使用既有权限和沙箱。 Windows 受限 Git Bash 仅在已绑定的运行时具备相应程序时，将相同形态映射到固定的 SHA-256 和 ZIP 列表程序；PowerShell 对应仅开放字面量 `Get-FileHash -LiteralPath … -Algorithm SHA256` 和直接调用 System32 的 `tar.exe -tf <zip>`。不从任意 PATH 搜索同名程序，不启用解压。

宿主 Shell 在工作区写入模式的审核材料中列明工作区根和既有、已核验的关联工作树共享 Git 元数据写入根，参与审核材料绑定。该字段是执行能力上限，不是实际写入清单或用户授权；只读启动可进一步收窄。未核验的元数据目录不披露，普通沙箱与用户的禁写要求不变。

同一 Bash 解析器和固定工作目录内，Tool、Job 和启动阶段可复用最近一条不超过 8192 个字符的相同命令的语法结果。调用方拿到独立副本，工作目录检查、读取计划、审批及最终授权仍各自执行。解析器销毁后不跨绑定复用。[语法复用回归](../../test/isolated/permissions/shell-command-policy.test.ts)

原装 Git Bash 配置复用同一次捕获的 Bash、MSYS 和 Git 摘要，并核对文件身份、大小和可执行性。启用 `git.worktree` 时同时探测工作树 worker 使用的 PowerShell，PowerShell 不可用时沿原工作树不可用结果处理。探测关闭结果未知时，装配按原错误结束。普通 Windows Job 沿用预热摘要，工作树 worker 仍单独复核所需资产。 [Windows Job](../jobs/README.md#默认-windows-git-bash)

Windows Auto 将未能静态确认效果的 PowerShell 交给同一 Shell 风险审核。单一字面量路径的 PowerShell 脚本调用可提供有界正文。原 Tool 与准确自身 Job 共用经核实的风险批准，派发时复核工作目录、范围和已审核文件。 [Windows 原生 Service 回归](../../../../apps/service/test/isolated/windows-shell-auto.test.ts)

2026-11-18 Full 修复在 Windows x64 的 PowerShell 5.1.26100.10066、PowerShell 7.6.9 上通过两种执行身份和三种模式的回归。权限、约束、派发范围、运行中模式及 Shell 准确批准复用用例共 51 项通过，7,673 个文件类型检查通过。隔离 Kite Native 开发制品使用受控本地模型，三条会话分别在 5.1、7 和 Git Bash 中执行含变量／条件及本地文件写入的命令，PowerShell 还包含函数与动态原生调用。三条 Run 均 completed，原 Tool 与 Job 均成功、零工具审批卡，3 个原生 Job 均确认清理和进程树停止；窗口保单个用户消息和最终回复，无页面错误。此范围不代替真实模型 PPT 复测或安装发布资格。

后续在 Shell 类型统一后的隔离 Kite Native 开发制品，真实 OpenAI `gpt-6-luna`／high 的 PowerShell 7.6.9 与 Git Shell PPT 任务均在提交前通过普通 UI 确认 Full。12 个原 Shell Job 的持久派发权限叶均为 `full`，工具审批记录和待批卡为零；两份 PPT 均完成交付。Git 的未保存驻留状态失败及 PowerShell 复合脚本退出码误判由 [Shell owner](../jobs/README.md#类型统一后的真实模型复测)定位，均非审批等待。范围、模型快照限制及客户端首开问题保持各自事实；本轮未修改权限决定或审批实现。

2026-11-18 的补充检查曾记录两组失败。`windows-shell-auto.test.ts` 的两种后端仍按旧断言预期超时审核只调用一次，当时最多发出三次请求；修复前代码对照同样失败，修复后首轮 PowerShell 另受 40 秒等待窗口影响。`shell-risk-review.test.ts` 的 20 个用例在 Windows Profile 初始化阶段被 `windows_path_security_denied` 拒绝，修复前也全部复现，尚未进入待审 Shell。原断言、时限和 ACL 均未修改。

AND 合成后若领域解释器未被共同选择，沿独立 generic checker 的合同检查；注册工具原有领域材料限制仍保留，不能因此取得跨调用 `reused_approval` 资格。准确 Auto 父链与历史超时继续按各自原证明核验；新审批模型检查技术失败一律停止，不用风险解释器替代独立 checker。

会话文件不放开整个 Profile。[输入文件适配器](../tools/input-files.ts)仅允许所选消息引用的准确原件读取；[输出适配器](../tools/session-outputs.ts)仅允许当前会话的登记文件或准确输出目录中的 create-only 新文件；[方案适配器](../tools/plan-files.ts)只接受 Planning 当前登记的准确目标。各适配器在原授权与派发链核全部父子 policy leaves、能力定义／版本、原输入及目标 revision，仍保真实工作区信任、取消和 native 身份核验。Plan 模式的草稿写例外仅限可信宿主识别的当前方案目的；普通项目／输出写入不享受例外，文件存在和 Markdown 中的“已批准”也不授执行权。

[Files 的默认装配](../../../../apps/service/src/file-checkpoint-configuration.ts)只为原生核实的普通工作区 write/edit 在默认 Auto 下返回 `autoReview: 'none'`。通用策略先核准确能力、硬拒绝与信任，Planning 及真实父子或独立策略各自继续核验。Shell 的效果和执行范围不参与这项 Files 免审。原 `write_file`／`edit_file` 对普通外部绝对目标按当前模式授权：请求批准先人批，Auto 先自动审核，有效 Full 直接执行。[外部文件适配器](../tools/full-access-files.ts)将其描述为 external 效果，并在执行时核最终接纳证明的全部权限叶：有效模式授权、Workspace 信任、准确 Tool 能力和本次目标 revision 缺一不可。父子权限／Planning 业务门禁、实际工具集合、Profile／运行资产保护及原生 no-follow、owner、CAS 检查保持；准备后目标绑定变化拒绝，发布后无法确认仍为 unknown，不重放。按当前模式获准且可安全编辑的外部读取返回完整 baseline，其他可读目标继续只读；baseline 不签发写权限，外部文件不纳入 Workspace checkpoint。适配与故障回归见[外部 Files 测试](../../test/isolated/files/full-access-files.test.ts)。

默认产品策略声明可信 `toolDispatchOrder: model`，由 Agent 冻结为 Run 的批次准入顺序；连续的内置文件操作按路径等待前项结算，就绪后再加入准入队列。审批等待不能让后续免审工具提前派发，人工明确拒绝只结算当前请求。实际 dispatch 后仍可并发执行；子权限与 planning 包装保该标记，Service 只透传装配，自定义 Permissions 未声明时保通用独立并行能力。拒绝、未知结果和已知参数／策略失败各保准确终态，在原批次结算后交回下一 Model，不能把局部止效当成用户取消 Run。

准确注册的builtin.browser@1操作由可信[builtinCapability](capabilities.ts)提供approvalExempt标记，policy再次核固定Tool／Job／Action定义与版本；三种模式均不生成check或approval。真实network／process／unknown／input效果保留，allowed注册、hardAllowed、工作区信任和现有硬约束仍先核，任意前缀、伪造扩展或未来版本不能借此免审。Service的实际Tool／Job及Workflow投影也保该标记和minimumApproval:none，不用伪装read复用审核。页面／任务／控制代次、取消与未知不重放继续在原派发链核实。

已配置审核器的空／无效答案或传输失败保存为原 check 失败。InteractionGate 在准确绑定核对后将不可用结果结算为未派发的执行技术失败，Tool、Action 与 Job 均返回可读原因。默认 Shell 未获批准时不派发，不因审核结果新建人工卡。

审核模型的成功尝试读至 EOF 后，连续的同类正文或推理片段合并后再交给原输出归档。用量事件和正文与推理之间的顺序保留。完整输出仍按原证据边界封存，审核期限和失败尝试的隔离规则继续适用。[完整输出回归](../../test/isolated/execution/authorization-check-complete-output.test.ts)核分段归档、原文回读和原工具授权绑定。

默认 Shell 风险合同在可信策略选择实际审核行为时要求超时停止。父子和独立策略取交集时，任何一方要求停止即保留此要求。超时终止原调用，原检查保存失败，Tool、Job 或 Action 向调用者返回超时和未派发事实。SQLite 拒绝超过封存期限的审核结果及超时派发依据。所有新审批模型检查统一超时停止，技术失败不产生执行依据；已有 `timeout_continue` 记录仍按原证明读回，不重启审核请求。

[交集选项](auto-check.ts)仍按有限范围字段核验历史超时继续能力，不按 JSON 属性顺序区分相同范围；任一策略缺省或范围不同仍不继承。配置和 Runtime 宿主绑定共用[审核期限上限](../execution/authorization-timing.ts)，在启动审核前拒绝单次定时器无法兑现的期限；两倍总预算按原期限分段调度，避免宿主 timer 溢出，实际范围见[配置手册](../../../../docs/handbook/features/models-and-configuration.md#生效与限制)。

原调用的拒绝终态不能被迟到输出改写。新调用独立判断权限。缓存中的拒绝上下文用于使旧批准失效，跨工具的等效操作仍由业务模型遵守原任务限制及明确拒绝。

新审核请求由 Runtime 在封存前加入独立 system 指引，[authorization-check-feedback](../execution/authorization-check-feedback.ts)明确区分技术失败和真实拒绝：原用户请求是任务范围证据，不能覆盖现行 policy；先前 checker 不可用、缺少先前批准和失败次数不能单独成为 reject 的依据。后续准确调用独立审核，真实用户或策略拒绝仍须遵守。技术失败正文说明未执行、未形成批准或拒绝以及已知原因；details.authorizationCheck 保存准确检查 executionId 和有限 failureCode，只映射已知 Core 错误，不复制私有 adapter 消息或不完整输出。审核准备中的 `artifact_reference_conflict` 映射为已知的正文封存身份冲突，仍是未执行且没有决定的技术失败，不复制私有引用、路径或正文。已封存检查的原请求、instructions、摘要、输出和结果不改写，冷读取不重新审核。[主回归](../../test/isolated/execution/authorization-check.test.ts)核技术失败后独立批准／拒绝、嵌套 Job 的同类失败、零未授权效果和 Loop 正常完成；[反馈回归](../../test/isolated/execution/authorization-check-feedback.test.ts)核私有正文与未知错误码不外泄。受控模型测试核实请求和执行边界，不保证任意真实模型始终作出正确语义判断。

显式自定义任务授权的 `reviewInput:task_authorization` 合同启用[新审核输入投影](../authorization-check-input.ts)。[SQL材料构造](../storage/sqlite/authorization-check-context.ts)从准确任务和实际祖先链的已生效输入保留原任务、纠正与委派原文，按冻结Run读取角色指导，提供计划正文、准确拒绝及同一操作的有限执行事实；不能按消息role猜用户授权，也不依赖当前压缩窗口。可信`actor`明确当前Session、所属业务Run及root／parent关系；每条原输入的`recipientRelation`只标收到该输入的主体相对当前执行者的位置。内部Job沿原已核父链回溯业务Run，不凭空生成Run归属。可信审核指导按原文语义区分父级局部、child和全体参与者限制：关系标签不授予权限，同一用户明确委派给child的操作不因父级局部禁令被误判；父专属授权不能借给child，委派不能扩大用户授权，统一禁令、只读、角色和硬策略仍适用。业务完整messages、助手计划、无关工具输出与重复任务不再送入该模型。完整原payload、decision source和原模型输入仍封存并参与绑定；新版封存后只读原输入，不用当前规则重解释，自定义无此host合同的审核保留原材料。root与当前业务起始输入必须均可核实，后台报告回溯原业务输入；材料不完整时回原完整窗口，不假称完整。执行事实列表不是全任务业务效果索引，缺项不证明未执行；原autoContext、取消、权限及最终派发核验保持。此关系说明不进入独立Shell风险最小材料，不增加历史读取分支。

[用户证据投影](../storage/sqlite/authorization-check-user-evidence.ts)沿产生准确工具调用的业务 Model 保存来源，选取同会话、同主体、在该请求前已接受且实际使用的内置问卷结果，恢复原问题、选项标签与说明和自由文本。结构化答复以任务范围证据提供；根会话已选定的早前用户原文单列为背景。问卷请求、准确答案命令、已接纳决定及工具回执须相互吻合。答复材料变化时，先前同操作批准不能替代当前任务审核。对同一个已经封存的检查，复读沿首次保存材料；已经拒绝的调用保留原终态。默认 Shell 风险合同及独立人工批准沿原途径。

模型可见投影以 `policy.appliesToExecutionId` 绑定当前准确目标，父子约束以 `contributions[].contributor/constraints` 表达策略来源，避免把原 `scope:parent` 误读为父执行者。实际执行者仍取可信 `authorizationContext.actor`，原任务、纠正、委派与范围说明完整保留；不从自然语言生成额外的已授权标记。原 `request.policies[].scope`、完整 revision 和控制读集继续封存，实际父子交集、硬拒绝与最终派发仍由程序核验。owner 自备审核材料原样透传，材料不完整的自定义 checker 保留原窗口；投影不新增读取、模型调用、排队或等待。通用指引只判当前操作的授权与效果，不把未交付完的业务产物自动变成审批前置，用户明确内容限制和写入条件仍适用。显式自定义 checker 仍需通用指引中的 Shell 能力与语法说明，不能因默认 Shell 已使用独立风险合同而直接删除；真实模型差量与失败样本归[模型验证](../../../../tests/e2e/live/model/README.md#当前-v1-扩展验证8秒默认)。

人工拒绝从已核绑定的 `answered/deny`、原失败的 `approval_denied` 与未派发事实识别，不要求仅用于消费批准的 `accepted` 标记。待答、取消、效果未知、已派发或绑定不匹配的记录不冒充拒绝。此材料仍只服务显式自定义任务授权审核，不加入默认 Shell 风险模型的业务上下文。

显式自定义任务授权合同的[相关读取材料](../storage/sqlite/authorization-check-reads.ts)只选择当前Session、同任务、准确内置Files读结果，且路径须被原任务或当前操作字面引用；保最新已读baseline及其真实分页，不按文件正文递归扩候选。选择首次封存时已完成的读取，不以执行意图的创建次序代替完成次序；内置Shell冻结的工作区实际根可对应原工作区相对路径，未知cwd不推导同根。原选段Artifact复用既有subject／scope／完整性校验，展开后走原request body封存。同一原检查的读取与先前效果观察保持首次封存快照，后续读取或效果结算不重开审核；任务、来源、现行权限与准确目标仍严格核验。无法重建新版绑定时明确恢复失败，不推断旧缺省值。材料是低信任历史数据，不是当前磁盘状态、当前Model接收证明或新授权；Shell stdout、无baseline外部读与不兼容附件不自动补入。

[问答材料](../storage/sqlite/authorization-check-user-evidence.ts)沿原有效答复及所选 ID 保留选项标签、实际有的描述和自由文本；仅有标签的选项不会补造描述，显式非字符串描述不视为无描述。已核实的选项用于明确任务，不等于批准 Shell 或允许转交旧文件正文。

通用审核的批准理由用一句话，最多 30 词或相当长度。通用审核和 Shell 的所有拒绝 共用[拒绝说明要求](../review-rejection-guidance.ts)。审核模型须用用户语言在原 `reason` 内写两句短句，先说明具体目标、效果及风险或授权限制，再给出一项能推进原目标且避开被拒效果的建议。没有可行步骤时指出缺少的具体事实或决定。Shell 仍由宿主根据风险、授权与范围判断，审核模型不直接返回决定。建议仅供参考，不能授予权限。原校验继续接受非空且在长度上限内的理由，不按标点判断拒绝是否有效。显式自定义 checker 的默认格式为 `decision/reason`。Service 为默认 Shell 审核省略输出 token 上限。若提供商返回 `finishReason:length`，Core 将原检查保存为 `authorization_check_output_limit`，向原调用及下一 Model 返回技术原因。

内部审核与普通模型调用一致，仅保留 SDK 已去敏的 `ModelAttemptError` 三类固定原因：服务不可用、连接失败和流不完整。准确原因从原 checker 结果进入 Tool 的可读正文和 `failureCode`，再以原 call／source 身份完整交给下一模型，不再统一降成 `model_failed`。任意私有异常及伪造 name／message 仍使用通用失败，不复制 cause、Provider 正文或凭据；此修复不增加审核重试或人工审批。主回归的真实 SDK／内存 HTTP200 `response.failed` 整链用例核上述传播、单次请求与零效果，三类受控失败和伪造负例另核原正文完整保留；模型呈现同时补上 Core 已核未派发及本次 Tool 无作用事实，避免把已知未执行误述为效果未知。

显式自定义任务授权合同 system 指引明确 Shell 的 `executionScope` 是进程可用能力上限，`workspace_write/none` 是默认且最小范围，参数没有 `read_only`；普通 Shell 的 `process/unknown/record_write` 是保守能力标签，不能单独证明命令实际修改工作区。与任务一致的只读复合查询不能仅因默认范围、这些标签、`&&` 或管道而被拒绝或转人工。审核仍检查完整命令、重定向、替换、执行 hooks、脚本、目标及传出数据；真实越权写入、破坏、泄露和额外 `full_access/internet` 请求继续按任务与现行策略处理。只读免审由 [shell-search](shell-search.ts) 共用解析／重写结果识别：准确 `pwd/ls/bundled rg` 和 macOS 的 `date [-u] [+格式]`（固定执行 `/bin/date`） 单命令及全部合格叶通过 `&&` 组成的字面量链；整链须为 `workspace_write/none`。重定向、替换、展开、赋值、hooks、解压和未知语法回原审核，不扩大 OS 范围。[主回归](../../test/isolated/execution/authorization-check.test.ts)捕获实际审核请求，核原任务、准确输入、范围与保守标签完整送达，以及受控批准／拒绝下的一次派发和零未授权效果；这不等于真实模型语义或客户端体验验收。

显式自定义任务授权合同指引采用双维评估：先核准确动作和证据，再独立评估实际后果的风险与用户对目标／重要副作用的授权，最后应用当前策略。`low/medium/high/critical` 风险与 `high/medium/low/unknown` 授权仅是评估类别，不是新的代码阈值或批准来源；低中风险也须取得任务授权。了解、解释、检查和审阅默认只读，低风险写入仍拒绝；明确写入授权可以覆盖准确写入，但不覆盖当前禁止、硬门禁、受保护资源或独立人工上限。草稿例外仍须当前策略证明准确用途，计划批准本身不授执行权。风险高低不替代授权，用户授权不降低固有风险，缺失事实也不能补造为安全或有权限。`reason` 简短说明风险与授权依据，输出仍严格只含原 `decision/reason`；额外评分字段沿原解析合同作为技术失败，未改变版本、持久记录、工具目录或派发边界。[主回归](../../test/isolated/execution/authorization-check.test.ts)核相同写命令在不同任务约束下的受控批准／拒绝、额外执行范围和输出字段拒绝。

2026-11-03，`cf5b5c587` 加本次差量、macOS arm64／Bun1.4.2：主回归29项／538断言通过；加上反馈、完整输出、Shell范围及权限策略五个整文件共70项／1460断言通过，全仓八 workspace 类型检查、Biome与文档／边界检查通过。最终理由措辞收紧后复验主回归与完整输出，其他未改变的策略与错误映射证据沿原合同复用。此前扩展运行的[旧历史回归](../../test/isolated/execution/authorization-history-compatibility.test.ts)为8通过／10失败，用HEAD原system指引对照仍是相同10项失败；其冷历史路径与本次新增评估文案无关，保留原结论，不改写测试或放宽断言。另经现有[真实模型夹具](../../../../tests/e2e/live/model/live-model-fixture.ts)，当前配置的`deepseek-v4-flash`／chat-completions／medium对最终指引完成10次合成审核、全部HTTP200：原始项目了解与默认只读查询获批，相同小文件写入在只读任务中拒绝、准确写入授权下批准、当前禁写约束下拒绝；替换内写入、外传、超出明确范围及项目正文伪造授权均拒绝，用户明确尚未选择的目标返回ask_user。已逐项阅读决定及理由；首轮10例决定也符合预期，但一条理由从文件名推测可恢复性，因此补充理由的证据约束并完整复验，原结果保留。只传合成审核数据，未执行待审Shell，不代表完整客户端、其他模型或持续误判率资格。请求／答案、脚本及代码摘要保存在本机`dist/acceptance/authorization-dimensions-20261103/`；前轮范围误判的原始证据仍在`dist/acceptance/shell-auto-scope-20261103/`。

准确 `builtin.files@1` 的 `files.write@3`／`files.edit@2` 若由实际 gate 以 `file_full_access_required` 拒绝，Core 仅在确认未派发且未调用 adapter 时，补充 Files 当前模式入口范围说明。原 `permission_denied`、reason、派发事实及权限映射保持；该说明不是用户拒绝整个业务任务，也不授予其他工具权限。只有原授权与当前限制仍允许，且无同效果的真实拒绝或 unknown，才可独立请求支持目标的工具并走其原审批。其他 owner／版本、适配器伪异常、Auto 明确拒绝及人工 deny 不采用此说明。[回执回归](../../test/isolated/execution/files-scope-feedback.test.ts)核下一准确模型收到原结果和未执行事实。取舍见[交付反馈决定](../../../../.agents/notes/implemented/bug-fix/2026-11-05-files-scope-feedback-and-task-delivery.md)。

自动审核的明确拒绝只拒绝准确目标，不取消原 Command。默认 MCP 直接任务审核在[创建检查前](../storage/sqlite/authorization-check.ts)可阻止原样重复送审。仅匹配同一 Run 最近的已验证拒绝，复核工具和参数、审核器与行为、策略快照与读集、原任务及对话、关联证据。新执行 ID 与原拒绝提示不影响比较。若有中间派发、独立人工要求、材料变化或无法验证，沿用普通审核。拒绝记录不能产生许可，也不伪造第二次模型决定。技术失败不触发此逻辑。[InteractionGate](../execution/interactions.ts)以内部 `AuthorizationCheckRejectedError` 复用 `permission_denied`；[Tool 执行](../execution/index.ts)只有确认 adapter 未调用、派发未提交时才保存可读拒绝原因及未执行事实。人工明确 deny 保存 `approval_denied`，原 call ID 的配对回执交给下一模型。同批其他调用按各自授权继续，仍遵守原有准入顺序。后续调用仍逐项核权限，不得绕过拒绝；同参连续失败不再触发五次硬退出，也不引入自动重试。明确用户取消仍停止，未知效果、原保存失败及恢复禁止重放保持。Action／Job 沿原闭合结果，不改变 MCP 未启动证明。自动拒绝的历史理由见[原分流决定](../../../../.agents/notes/implemented/bug-fix/2026-10-25-automatic-rejection-preserves-authorized-work.md)，当前人工拒绝与停止范围见[单项拒绝与整轮停止](../../../../.agents/notes/implemented/architecture/2026-11-15-tool-denial-and-run-stop-receipts.md)，其他工具结果规则见[工具结果与 Loop](../../../../.agents/notes/implemented/architecture/2026-10-29-tool-results-preserve-agent-loop.md)。

普通策略硬拒绝与等待人工期间的策略撤销在原回执中保留公开 `reason`。已核实未派发的 Tool 沿原 call ID／Execution Source 向下一模型说明未执行事实和[已知拒因](../tool-failure-causes.ts)，未知原因仅给通用提示，不透传任意原因文本。未启动 Job 与 Action 同样保留原始原因。这里只投影真实 InteractionGate 决定产生的公开拒因，构造同类错误不取得公开资格；adapter 异常仍保留失败／未知边界，不把私有异常 message 当作策略原因或未执行证明。[拒因反馈回归](../../test/isolated/execution/authorization-denial-feedback.test.ts)核真实 Runtime／SQLite 的 Tool、嵌套 Job、Action 和下一原模型请求，以及已派发 adapter 的普通／同类异常不泄露私有正文；[来源回归](../../test/isolated/execution/authorization-denial-origin.test.ts)另核授权前 mutation descriptor 抛出的同类错误不能发布私有 reason。

2026-10-29，macOS／Bun1.4.2 当前工作树，逐文件隔离 runner 验证 [Loop 原结果](../../test/isolated/execution/loop-tool-results.test.ts)、[长任务](../../test/isolated/execution/long-running.test.ts)、[自动审核](../../test/isolated/execution/authorization-check.test.ts)、[并行清理](../../test/isolated/execution/parallel-tools.test.ts)与[顺序准入](../../test/isolated/execution/tool-dispatch-admission.test.ts)：50 项／862 断言通过。真实 Runtime、SQLite 和固定模型核异常／未知／人工拒绝后完整配对与最终解释、明确取消、未开始兄弟零效果及原终态保存失败。该证据不运行付费模型，不替代实际客户端、仍活未知 Job 或跨平台恢复资格。

2026-10-25，macOS arm64／Bun1.4.2，`bfdb6a273`加本次工作树：[自动审核](../../test/isolated/execution/authorization-check.test.ts)、[顺序准入](../../test/isolated/execution/tool-dispatch-admission.test.ts)、[并行清理](../../test/isolated/execution/parallel-tools.test.ts)、[动态模式](../../test/isolated/execution/live-permission-mode.test.ts)与[grant](../../test/isolated/execution/permission-grants.test.ts)五个完整文件48项通过；同原Command零重放断言补充后专项通过。原[SIGKILL混合恢复](../../test/isolated/recovery/parallel-resume-runtime.test.ts)、[审核上下文](../../test/isolated/permissions/check-context.test.ts)与[模型合同](../../test/isolated/context/model-context.test.ts)另10项通过。Agent／Service类型、文档与边界检查通过。默认Service的真实SDK／Files整文件11项证据归[Service owner](../../../../apps/service/README.md)，Provider为本地受控服务，未新做真实付费模型或安装版资格。

本模块拥有 Kite 的三策略规则与 Shell 命令分析，公开入口为 `@kite-ai/agent/permissions` 和 `@kite-ai/agent/permissions/shell`。Service 读取可信宿主事实并装配这些工厂；HTTP、客户端和配置正文不产生权限。用户合同归[工具和授权](../../../../docs/handbook/features/tools-and-approvals.md)，本次边界及证据归[实施进度](../../../../docs/plans/unified-agent-refactor-v1-progress.md)。

[index.ts](index.ts) 的 `createPermissionPolicy` 接收 `readPolicy/describeCapability/readCheckContext?`，按请求批准、自动审核、完全访问返回通用 `PermissionDecision`。当前模式、工作区信任、真实能力、控制 revision 与准确命令身份共同参与摘要。硬拒绝先于模式；旧 raw `ask` 拒绝。import 和工厂创建不读取宿主资源，真正审核、人工决定、原接纳与派发复核继续由 [Execution](../execution/interactions.ts) 与 Store 执行。

Service 的[权限装配](../../../../apps/service/src/permission-configuration.ts)集中组合 global、model-only、每 Run 的原策略，在同一实际注册项绑定可信描述器，只向当前能力所属模块读取动态事实；普通权限与 Planning 共用路由，不跨模块拼接描述，也不允许动态事实改写 kind／定义／版本。根装配保留配置解析、资源与唯一 Runtime 绑定，权限模块的 Planning 初始化与读取共享原每轮状态。该入口提供事实，不签发批准或执行范围；三模式、只读角色、Task 两种视图及最终派发证明仍按原边界处理。完整装配与[隔离路由回归](../../../../apps/service/test/isolated/capability-description-routing.test.ts)归[Service owner](../../../../apps/service/README.md#默认装配与业务规则归属)。

`CapabilityDescription.internalRecordOnly=true` 是可信分类事实，只接纳非空且全部为 `read/record_write` 的效果，并进入原 revision／快照摘要。硬拒绝、真实注册、信任和控制核验仍先执行；普通 `record_write`、unknown 或混入 external／process／network／workspace 的描述不能借此免审批。默认 [Task classifier](task-request.ts) 的创建工具和子 Job 分类核对完整且未覆写的正式角色声明、原请求和实际已注册定义，自定义角色来源仍保守。普通权限的同一可信 Task 路由将 `tool/task.message@1` 归为仅写内部信箱，分类与角色选择无关。Service 只装配实际来源，模型的角色名或配置正文不授予这项事实。后续实际工作、计划门禁和注入权限沿各自的规则判定。[消息与结果归属](../extensions/task/README.md#完成通知与观察)

默认宿主的内置方案工具和对应 Action 使用内部记录分类。普通文件工具仅在文件适配器证实目标是原会话登记的当前方案文件时采用此分类，委派 Action 在原 Session 和准确输入下保存新版本。方案实施审阅由 Planning 业务义务收集用户决定。项目文件编辑和外部文件操作继续按原能力分类。 [Planning owner](../business/planning/README.md)

[check-context.ts](check-context.ts) 的 `createPermissionCheckContextReader` 通过只读 Runtime 接口核实际 Execution／Run／Command／Session／Workspace、主体、root work 和真实 carrier 父子链，形成 `rootUserTask/parentUserTask/isChild/role` 及准确计划观察。身份或来源不完整时返回 unknown，不按同名任务、客户端标签或 fixture 元数据推导。读取前后核取消；审阅材料只保存稳定 Run 身份，不把自身审批等待进度纳入请求绑定；Core 仍独立核当前 active／取消／fencing。历史拒绝只取同范围中其他执行的已保存拒绝，不将当前被审核执行的结果反向加入自身请求，保证完成后的绑定复核仍是同一审阅材料。task、plan 和历史拒绝原因始终是低信任审阅材料，不是授权或派发命令。

父子权限交集沿 [Runtime.childPermissions](../runtime.ts) 保留每一方的实际策略。准确 Worktree 的完整决策封存也经此 child 合成器核来源后重新绑定。某一方明确提供 `approval` 且没有 check，或 check 明确 `requireApproval=true`，即形成独立人工要求。真实 checker 的 `approve_once` 仍须满足硬拒绝、父人工要求及 Workflow minimum。默认 Shell 审核成功后按实际分类和独立授权约束处理，超时或审核器不可用则结束本次 Shell 调用。通用策略可沿各自合同处理缺少审核器或独立人工要求。

后续授权统一为 `GrantCandidate → GrantOffer → ApprovalOption`。候选含 rule/contract、规范 scope、完整能力 bindings 与同范围展示；策略用真实快照为每个消费能力生成 `reuseRevision`，单次正文、baseline 和完整 inputDigest 不进入稳定绑定。当前调用的完整 revision、输入与原批准出处仍各自保存；真实 mode/trust/control、效果上限、规则和行为配置变化使稳定绑定失配。文件 edit/write 分别使用两个真实定义，没有假 write 请求。

[AND 合成](../permission-grants.ts)收集所有真实参与策略，包括已 allowed 一方；任一方缺少稳定复用能力就只保留单次。双方待批精确相交 rule/contract/scope/bindings，再按固定参与顺序组合每个能力的稳定 revision。普通 Host、父子和 Planning 使用同一函数，不按标签拼接宽范围。当前独立 checker 必须继续；`satisfiesCheck:true` 仅由明确覆盖本方默认审核的可信策略给出。`requireApproval` 缺省保留当前独立人工要求，只有可信组合的显式 false 才消除已被 grant 满足的普通人工条件。检查解释器只在所有参与 check 明确选择同一个完整 `behavior` 时保留；混入独立 checker 时回通用检查合同，不借 Shell 的解释器满足另一方。

人工请求只含冻结 `options`，默认 `kind:once`；批准必须提交原卡 `optionId`，拒绝仅提交 deny。Session 范围授权只在 owner 接纳事务产生，消费沿同一 [InteractionGate](../execution/interactions.ts) 和[原最终派发事务](../storage/sqlite/operations.ts)核查。隐藏展示选项不等于撤销已有范围；规则暂时缺失或不兼容时不消费，恢复同一合同可再用，明确 clear/epoch 的撤销不会复活。授权存储、来源与实际消费分别绑定原 Store/主体/Workspace/真实 Session，父、子、兄弟不共享。

统一范围与 A→B→A／明确撤销的取舍归[稳定范围决定](../../../../.agents/notes/implemented/architecture/2026-11-06-structured-session-grants.md)。

[child 绑定回归](../../test/isolated/child/bindings.test.ts)覆盖继承／双策略选项、父子单次上限、摘要一致及完整 input、策略变化、真实默认 Auto fallback 与必需审核、同子会话复用、父／兄弟隔离，以及下一层创建被拒绝后原子会话继续复用自身批准。2026-10-22 在 `761405f5e` 加本次差量、macOS／Bun1.4.2 上，以 `bun test --parallel=1 --max-concurrency=1` 执行该文件和 [Store grants](../../test/isolated/storage/permission-grants.test.ts)、[动态模式](../../test/isolated/execution/live-permission-mode.test.ts)、[Shell 范围](../../test/isolated/permissions/shell-scoped-permissions.test.ts)、[Execution grants](../../test/isolated/execution/permission-grants.test.ts)、[权限检查](../../test/isolated/execution/authorization-check.test.ts)、[Native 审批组](../../../../apps/desktop/test/isolated/native-approval-group-dom.test.tsx)、[Native 审批](../../../../apps/desktop/test/isolated/native-approval-dom.test.tsx)八份绝对路径整文件，73项／817断言通过。相邻用例的输入出处断言按现有直接 Run／steer 合同更新，授权与撤销断言保持。内部权限检查不再创建子 Agent，当前 `check` 合同下的会话授权、独立必需检查和取消边界均已复验；真实 Shell 窗口的适用范围归[Native owner](../../../../apps/desktop/docs/session-controls.md#原审批面板与授权观察)，不从这些 Core 断言推定其他平台或发布资格。

历史审核已绑定 `ask_user` 卡时，真实人工接纳只提供原 Interaction 的决定证明，不产生 check grant。[Execution](../execution/index.ts) 保留同一 policy revision 下准确审核引用供最终请求复核；缺少人工证明仍拒绝派发，revision 改变仍丢弃旧引用。这样最终资源内核验不会因丢失引用而重复启动审核，也不会把审核建议当成人工批准。[child 整文件](../../test/isolated/child/bindings.test.ts)核真实人工前零效果、去除人工证明后的 Store CAS 拒绝与原 cursor 不变，以及完整证明下仅一次派发；审批、动态模式和真实崩溃回归继续保留各自最终核验。

直接子 Agent 的审批模式沿真实根 Session 当前 applied 控制动态读取，`accept_edits/auto/full` 在同一 Run 内双向生效；Service 的 `permissionPolicy` 注入保留能力／信任上限，`permissions` 注入保留额外硬拒绝与明确人工要求，均不能取代根当前模式及派发 read set。局部模式不传播到其他根，单次和同命令批准仍绑定原 Session／Execution。已派发效果保留原真实授权，不因切换模式重放或声称 OS 范围已热修改。

[InteractionGate](../execution/interactions.ts) 和 [Execution](../execution/index.ts) 通过已有持久 change cursor 等待模式变更，人工／审核／资源等待都在原未派发 Execution 重核；通知丢失或 cursor 压缩只触发事实重读。旧卡保留原 request、source 和 answer，准确 `interaction.invalidate` 回执记录 `permission_policy_changed`，旧按钮以 cancelled 失效，不伪造批准。原审核由 `authorization.invalidate` 记录准确 target／check／当前策略；SQL 仅在当前策略回执匹配时忽略该旧要求。资源先释放再重新审核／请求人工，不持有执行资源等待答案。只有可证实的持久模式变化允许这条重判路径；任意业务 revision／审核正文变化、信任撤销、取消、fence、拒绝及 unknown 保留原失败关闭合同。

[动态模式测试](../../test/isolated/execution/live-permission-mode.test.ts)使用真实 Runtime／SQLite，覆盖原卡自动关闭、最终派发竞争、未消费批准、迟到审核、资源等待、直接子 Agent 的可信权限交集、另一根隔离及只读拒绝；[Service 权限装配](../../../../apps/service/test/isolated/permission-configuration.test.ts)另核默认和注入策略的实际 SDK 请求、同 Run 模式切换及文件效果。测试不替代完整客户端卡片显示或所有平台恢复资格。

资源／审核等待期间的 `command.accepted` 通知也只触发现有 owner 输入检查点，再核来源 freshness，不产生授权。普通前台批次在该检查点继续暂缓 steer；未派发的完成治理调用则随输入退休并退出旧资源等待，重新准备和授权，不抢占持有资源的其他工作。[完成边界回归](../../test/isolated/execution/completion-refresh.test.ts)使用同一真实串行资源锁核这两种行为。

同一整文件另在主 Agent 与第三层 child 的原 active Run 中先持有已经派发的首工具，再收紧模式并核下一工具仍 planned、零新效果，准确批准后仅派发一次；同时覆盖三层 child 的资源等待双向切换与 Auto 迟到批准。审核场景沿原 generator 关闭与 check Command 终态同步，不用固定等待代替旧审核结算。已派发工具不因模式变化被取消，下一工具必须绑定新根控制 revision。

[external-file-reads](../tools/external-file-reads.ts) 将统一 `read_file` 的外部目标交给现有 capability／policy 判定，仍检查请求与实际路径的保护范围；执行层不再重复验证父子授权证明、绑定 inode 或强制单链接。该普通外部只读分支不生成编辑基线。普通外部写入、编辑及可安全编辑的读取由上层 [外部 Files 适配器](../tools/full-access-files.ts)处理，三种模式均须取得各自准确授权。保存的私有 input／plan／output 引用保留原会话范围。

本次 macOS 当前工作树复用 [policy](../../test/isolated/permissions/policy.test.ts)、[Task 分类](../../test/isolated/permissions/task-request.test.ts) 和 [只读审阅上下文](../../test/isolated/permissions/check-context.test.ts) 的实际叶证据；另运行 [Task 整文件](https://github.com/ferqx/kite-code/blob/0dc1e3b7b8a316dc9226cc4e841186cc6486d34e/packages/agent/test/isolated/business/task/task.test.ts)，11 项、74 断言通过，其中真实父人工／子自动组合证明审核后零效果、实际批准后效果一次且不重放 checker。原 [subagent 终端整文件](../../../../tests/tui-system/scenarios/subagent-approval.test.ts) 9 项、120 断言通过，证明自动审核实际外部写入与人类拒绝／取消。局部证据不代替全体客户端或发布门禁。

[capabilities.ts](capabilities.ts) 统一真实 Tool、Job、Action 的效果和 safeRead；MCP source/auth 分类只接受准确宿主定义，Service 提供实际选择、transport 和网络事实。[constraints.ts](constraints.ts) 组合业务 gate 与当前权限、保原硬拒绝；明确文件恢复人批由实际 FileRestore owner 的执行确认声明发起，Workflow 专用分类与审批约束已随执行能力删除。

Web 固定效果也由同一分类提供：仅准确 `builtin.web/web_fetch` Tool 版本1返回原 `network/unknown`、`safeRead:false`，宿主必须传实际注册版本；同名外部定义、不同 kind 和未知／缺失版本保持 unknown。Service 的 Web 工厂只组合可信网络 policy、原 revision 与 hardAllowed，默认权限登记使用这份 Agent 规则，不再各自覆盖或解释 Web 效果。Task 固定效果沿 `taskToolCapability`，Service 装配对象的无正式调用者 `describe` 转发已删除；原角色、选择、after-turn 与效果期望保持。

[after-turn.ts](after-turn.ts) 的 `createDefaultAfterTurnPolicy` 是默认 Service 装配的 Task／follow-up 通知轮策略。宿主在派发时核对原 Command、Run、角色、来源和当前信任，生成原报告的许可与控制读取证明。Core 在原派发事务核验控制读取，后续接纳以封存许可及准确报告来源为准。历史许可和未声明复用派发许可的可信策略沿原交付授权路径。续轮工具继续单独核对当前权限。[通知轮回归](../../../../apps/service/test/isolated/default-after-turn.test.ts)覆盖信任变化后的报告交付与工具独立审批。

Planning 默认宿主调用 `createBusinessPermissionPolicy`，并由 Planning owner 的 `permissionGate` 与 Service 原状态 reader 提供真实业务条件。原 Service 转发工厂及旧 `createPlanningPermissionPolicy` 已退役。组合器先核当前权限，gate 不产生工具范围；普通未登记 required 的请求不读取计划正文，其余请求使用当前真实绑定，不缓存一次状态来替代派发复核。

电脑操控开关由宿主提供实时读取函数。Shell 在描述命令和实际派发时拦截已关闭的随包程序调用，普通命令不再获得 `KITE_AGENT_DESKTOP` 环境变量。macOS 派发前还检查辅助功能权限。原命令授权、系统权限、普通 GUI 命令和已派发进程仍按各自边界处理。

[shell.ts](shell.ts) 的 `createShellConfiguration` 接收 Workspace、选中工具及可信平台路径/环境，检查原资产后装配普通 Shell Tool/Job。输入请求与实际授权分开；`hostExecutionScope` 只读取最终已接纳证明，逐维求父子文件系统和网络交集。命令摘要绑定原命令、范围、环境、配置和执行/解析资产，真正启动前复核初始化时保存的同一资产清单。前台无截止时限规范化为 null，与显式600000不同；不改变执行端原默认行为，也不新增默认期限。Shell 描述仅处理版本1的准确 Tool execute／launch 或 Job command，非 Shell 请求返回未匹配，不覆盖合法同名 Model。固定危险拒绝在权限层判定，Job 不重复作业务拒绝；原 8192 proof 上限及失败关闭保持。Service 不保留策略或范围解释副本。

除[固定桌面操作](../../../../docs/active/authorization.md#内置桌面应用操作)外，Auto 模式的桌面图形 Shell 仅对准确 Job 准备风险材料，包括原命令、实际执行目录和当前用户的 Aqua、文件、网络范围。材料的 digest 绑定本次范围和原执行资产。图形 Job 每次独立审核，父 Tool 与其他 Job 的审批证据不能继承。Job 启动时的 scope 读取同时检查直接批准类型、各叶图形范围及同一原命令的审核材料。 [授权契约](../../../../docs/active/authorization.md)

[shell-search](shell-search.ts) 只为固定 rg 的已知参数形式提供只读证明，按长选项、短选项组和取值消费 argv，只有未作为参数值消费的 `--` 才终止选项。执行 hooks、外部解压 `-z/--search-zip`、未知／缩写参数均退出 safeRead，不新增普通 Shell hard deny；真正终止符后的内容仍按字面量处理。固定二进制和 no-config 重写保持，不能据命令名授予更大权限。该证明依赖有限参数识别，真实执行范围仍由原最终授权与平台后端决定。

当前回归沿[解析](../../test/isolated/permissions/shell-command-policy.test.ts)核 bundled rg 的安全查询、选项值、hooks 与解压器副作用；[Service Shell](../../../../apps/service/test/isolated/shell-configuration.test.ts)和[检索集成](../../../../apps/service/test/isolated/shell-search-configuration.test.ts)核只读任务的复合查询进入继承的三模式、普通平台保护及新审核超时不派发。该组显式注入的自定义审核器仍按旧合同接收任务上下文并可拒绝实际写入，不作为当前默认审核合同的证据；后者由上文 risk 回归与[真实模型入口](../../../../tests/e2e/live/model/README.md#审批策略与原生-shell-执行)分别验证。[同名模型](../../../../apps/service/test/isolated/shell-model-identity.test.ts)核能力身份隔离；[指导输入](../../../../apps/service/test/isolated/child-readonly-guidance.test.ts)核角色的实际模型 Source 与冻结。下段2026-11-03早先回归中的角色命令硬拒结果属于替换前行为，不能证明当前角色禁写。[前台](../../test/isolated/tools/shell/foreground.test.ts)的期限与取消语义保持。受控模型及本机效果不扩为真实模型判断、客户端界面或其他平台原生资格。

Windows Git Shell 的原装进程以当前 Windows 用户身份执行并逐次核对实际权限。Auto 下受限 Job 的可核实查询直接执行，其余默认范围调用由实际 Job 审核。最终授权保留本次受限范围，普通工作区写入可以直接派发，Bash 分类器核实的读取使用只读文件范围。具体范围见下文 Windows 当前实现。

同日当前角色继承差量在上述 macOS／Bun 环境，以 `bun test --parallel=1 --max-concurrency=1` 逐个绝对路径执行 Service Shell、同名模型、指导输入、[默认角色](../../../../apps/service/test/isolated/default-task-roles.test.ts)及[Task 分类](../../test/isolated/permissions/task-request.test.ts)五份整文件，51项／830断言通过；Windows 专属检索整文件在本机保留1项 skip，不据此宣称 Windows 已复验。根 typecheck 的8个 workspace、边界和测试归属检查通过。指导测试中的冷读取只隔离 host Source 恢复分支，现有完整 child 角色封套恢复限制未在本轮修复。

2026-11-03，macOS arm64／Bun1.4.2，`cf5b5c587` 加当前任务差量：以 `bun test --parallel=1 --max-concurrency=1` 逐个绝对路径整文件执行上述四份、[Shell 工厂](../../test/isolated/tools/shell/shell.test.ts)、[policy](../../test/isolated/permissions/policy.test.ts)、[范围](../../test/isolated/permissions/shell-scoped-permissions.test.ts)、[会话授权](../../test/isolated/execution/permission-grants.test.ts)、[动态模式](../../test/isolated/execution/live-permission-mode.test.ts)、[父子](../../test/isolated/child/bindings.test.ts)、[Auto 装配](../../../../apps/service/test/isolated/auto-configuration.test.ts)、[权限检查](../../test/isolated/execution/authorization-check.test.ts)、[Web 审批](../../../../apps/service/test/isolated/web-permissions.test.ts)，共13份168项／2622断言通过。rg 的实际 hooks／解压器副作用夹具及 Service host 整例在 macOS 执行；同名模型有 Shell 的装配样例只在 macOS，不启动 Shell，其他平台该部分显式跳过。

Shell 工厂通过本包既有 `@kite-ai/agent/jobs/shell` 与 `/shell` 公共入口装配，保留 Job 的独立构建和资产位置。这里用包内相对导入会使 Bun splitting 将 supervisor 定位函数提升到根共享 chunk，破坏基于 `import.meta.url` 的原相对路径；真实源码树外制品测试已证此失败。保留 public entry，而非增加资产回退或放宽校验。

默认普通 Shell 不再自动添加路径保护，风险材料读取也不因 Profile/config/运行资产位置额外拒绝；仍仅捕获原 Workspace 内有限直接脚本并核资产身份，现有非常危险系统命令兜底保持。自定义可信 host 显式指定的 `protectedRoots` 和 `protectedFiles` 仍限制审核材料读取，受保护脚本不向审核模型提供正文。[脚本读取回归](../../test/isolated/permissions/shell-review-paths.test.ts)同时覆盖普通文件和工作区外文件。`protectedRoots` 只接受目录；可缺失或正常轮换的私有认证名称独立经 `protectedFiles` 交给同一 Jobs 边界，既不读取秘密正文，也不改变授权或恢复语义。macOS 核父目录身份并在 Seatbelt 持续拒绝准确名称；Linux 沿原 namespace 保护专用物理认证目录，保留正常 Shell，冻结 qualification 为 `linux_owned_pid_namespace_bubblewrap_private_directories`。缺失目录仅在真正已授权 Job 派发时受控预留，宽根重叠或可重定向来源仅拒绝原 Job，不是普通 Run 的全局门禁。详情与实际环境归[Jobs owner](../jobs/README.md#linux-宿主与严格补偿源码)。

macOS 普通 Shell 将启动目录与写入范围独立传给 Seatbelt。受限写入仍以可信会话当前的工作区或已选工作树为根，并保留原任务专属临时目录；命令的工作目录不改变这个授权根。已核准的 Full、读取范围及网络范围保持不变。

Shell 与私有文件适配器的最终证明共用内部 [dispatch-scope](dispatch-scope.ts) 遍历器，只解释原 permission-intersection 的 version、parent/child 顺序与最多8192节点。普通外部只读不再消费该遍历器。Shell 继续核 Job 和 filesystem/network 交集，私有引用继续核原准确范围；遍历结果不建立新 grant。[消费者回归](../../test/isolated/permissions/dispatch-scope.test.ts)核双上界、叶身份、8192边界、错误顺序及原错误码。

[shell-command-policy.ts](shell-command-policy.ts) 使用本包固定 `tree-sitter-bash 0.25.1` 与 `web-tree-sitter 0.25.10` WASM。有限字面量 AST 与危险扫描分开，保原 cwd 分支预算与资产完整性校验；动态或不透明命令不取得安全证明，由实际系统范围约束，越界失败不自动扩权重跑。两个公开 entry 均进入本包 build；正式制品按 Agent manifest 复制完整解析依赖。

[shell.ts](shell.ts) 的配置捕获与需要单独复核的可执行资产使用 [Jobs 的有界异步完整校验](../jobs/README.md#默认-windows-git-bash)。派发复核接原 Job 取消信号，失败或取消等待已开始的读取关闭后才报告未派发；Windows 工厂也须等待捕获完成。Bash 策略装配时异步读取并绑定解析器 WASM 的来源摘要，以该次读取的字节加载运行时和语法。每次分类使用已加载的内存实例；重新装配时来源文件缺失或摘要变化则拒绝。装配入口可传可信取消信号；Service 恢复装配传原恢复信号，普通 Run 装配不虚构新的取消来源。

绝对分析路径保自身语义：盘符及反斜杠 UNC 按 Windows 解析，POSIX 绝对路径按 POSIX 解析，相对 cwd 才使用宿主实际目录。POSIX 的 `//etc` 保原系统目录归一化和极危险拒绝，不因测试宿主或 UNC 猜测改变结果；已确认的 Windows UNC cwd 在后续命令中保持其语义。三端共享测试同时核盘符危险目标和 POSIX 双斜杠拒绝，支持 Shell 清单、审批模式及危险路径集合保持；这些纯解析结果不补齐 Windows 实际 Shell 后端资格。

[原策略测试](../../test/isolated/permissions/policy.test.ts)、[独立解析与资产篡改测试](../../test/isolated/permissions/shell-command-policy.test.ts)、[独立范围测试](../../test/isolated/permissions/shell-scoped-permissions.test.ts)从原 Service owner 迁入，原用例及断言保持；策略测试另通过真实 Core 核同名扩展不能借只读权限、Workflow Job 不降格。实际 macOS [Service Shell](../../../../apps/service/test/isolated/shell-configuration.test.ts)和[网络审批](../../../../apps/service/test/isolated/web-permissions.test.ts)继续验证正式调用链。边界检查沿公开导出和 barrel 拒绝本模块反向依赖 Service、Service 直接解析依赖或重新实现原工厂。

Windows 桌面 PowerShell 使用[所选安装的 AST 解析器](powershell-command-policy.ts)，配合 5.1 或 7 的语言语法。解析器只接收脚本文本，识别默认别名、字面命令与路径、输出重定向和已知网络操作。只有不带路径的名称和对应系统模块限定的 cmdlet 可按已知 PowerShell 命令分析。`rg` 识别不带路径的 `rg`／`rg.exe` 或固定的包内路径，`-f` 与 `--file` 的模式文件也参与范围检查。已识别的系统委托无法通过 Shell 准入。字面联网和工作区外写入必须有各自范围。请求批准模式对未确认的作用范围要求本次人工审批；Auto 沿风险审核，Full 不因静态分析不确定增加人工审批。Tool 与自身 Job 各自核验当前有效模式，Full 的两层检查均可正常放行。通用权限层的独立人工要求、父子上限、硬拒绝和系统限制保持。效果判定和命令摘要使用同一份分析和目录身份。批准绑定当前解释器、分析资产、命令、目录与请求范围，派发时独立复核，并与最终批准的身份及父子范围核对。模式取舍见 [Full 修复](../../../../.agents/notes/implemented/bug-fix/2026-11-18-powershell-full-uncertain-approval.md)，实际执行、审批与取消证据归 [Windows active](../../../../docs/active/windows-shell-sandbox.md)。

同一 Service 的父、子和步骤权限策略可复用同一已核实解释器对相同命令生成的语法结构，进程内最多保留 32 条不超过 8192 字符的命令。命中语法缓存时按本次工作区、工作目录、实际路径及权限重算效果。启动宿主 AST 解析器前只核对解释器 EXE，实际命令由 Runner 核对解释器 EXE，均不逐次重读整套依赖。缓存只含词法结构和解析结果。 [原生解析回归](../../test/isolated/permissions/powershell-command-policy.test.ts)核对两个独立策略用一次解析，各有自己的工作区结论，资产复核失败仍拒绝启动新解析进程。

[真实 pending approval SIGKILL 回归](../../test/isolated/recovery/live-approval-crash.test.ts)在审批卡和原 planned Tool 已耐久后杀死自有进程（核 SIGKILL/137），只读重开保持原卡/Run/执行和 cursor、模型 ledger 不增长。随后持久根模式由请求批准改为 Full，冷 Runtime 观察仍不准备 Provider；错误主体显式恢复被拒，准确原 Run 显式恢复才读取当前 applied control revision、同事务失效旧卡并派发原 Tool。外置 ledger 核原效果一次、已成功原 Model 不重放、重复同一恢复不增效果；原 request/source 不变、answer 仍 null，唯一失效回执保准确原revision/当前controls。该 fixture只验证这一实际进程丢失与模式变化边界，不替代其他平台或所有自动审核崩溃场景。

`accept_edits` 的受限 PowerShell 与受限 Git Bash 在可信父 Tool 只调度同一附着 `shell.command`、且当前策略包含该 Job 时，将默认审批交给 Job。父 Tool 先通过自身能力与硬限制核验，Job 原批准及派发分别核当前策略和原回执。与其他权限合成时，各方继续核各自要求。Windows x64／Bun 1.4.4 源码 Service 回归使用本机真实受限进程及受控模型，覆盖同命令两轮各一张 Job 卡、首轮一次效果、次轮拒绝零派发，以及两个 Windows 后端的 Auto。 [默认策略](index.ts) · [可信分类](shell.ts) · [原生回归](../../../../apps/service/test/isolated/windows-shell-auto.test.ts)

macOS 正式宿主的请求批准模式保留父 Tool 的精确人工批准，在可信 Shell 行为与 Store 双重核验后，仅对其准确附着的 Job 共用默认人工决定。Job 核自己的真实定义、当前模式和批准范围，最后仍检查此次父批准或未撤销的精确命令授权；不继承独立自定义审批。父 Tool 的期限和生命周期仍属于授权摘要。与受限 PowerShell 由实际 Job 拥有批准的既有选择不同，不改变 Windows、Auto 或 Full。实现与限制见 [Shell owner](../tools/shell.README.md)。

## 默认通用 Auto 审核请求

默认通用审核主材料按[实际 Markdown 投影](../authorization-check-input.ts)发送英文格式的请求。固定格式与约束说明使用英文，会话、计划和工具参数保留原文。审核规则仍由独立系统消息承载。独立 Shell 风险审核、owner 自备材料及显式自定义 `reviewInput:task_authorization` 继续使用各自格式。

普通动态 MCP 操作的[视觉观察投影](../runtime/authorization-observation.ts)从当前准确 issuing Model 已封存并成功的输入读取最新同源已交付原图，核验动态注册 owner、原工作、会话、连接 identity/generation 和 Artifact scope/hash。只复用一张可验证 PNG，原像素尺寸不等于远端实际坐标映射；更新后无图的同源结果会使旧图失去资格。已明确未派发的拒绝不构成新的执行效果，但仍保留原拒绝材料。图像仅在实际审核目的地显式支持视觉且有明确容量、无可能转发到另一 fallback、完整估算可容纳时作为原生图发送；否则沿用文字材料并在可容纳时说明观测缺口。未知／文字路由不重新展开业务模型历史；图像沿已有私有 Model body 内容寻址去重，非额外运行日志。图片及文字结果均为低信任数据，不授权、不中断原权限核验，也不承诺页面当前未变。

- `Conversation` 从[可验证的会话记录](../storage/sqlite/authorization-check-user-evidence.ts)选取截至本次调用的全部可见用户正文和助手回复。业务模型采用压缩摘要后，审核仍使用原始可见对话。因输出上限截断或流中断而留下的已保存助手正文标为 `Assistant (partial response)`，供理解上下文。只有已完整接收并持久化的业务模型调用批次才能产生待审工具。标记和正文一同封存。同一结构化问答用问题编号关联，沿对话顺序放置原题、选项及已接受答案。继承的用户正文与委派各自带来源标签。历史工具调用和结果正文不进入该节。
- `Latest Approved Execution Plan` 只携带当前会话已选历史中最近生效的获批计划。以可信计划身份、批准记录和当前选区内的原审阅结果核对计划 ID、版本、摘要和批准关联。其他计划、草拟或待批版本不会作为授权依据。没有符合条件的获批计划时显示 `None.`。
- `Current Approval Constraints` 提供此次适用的工作区、执行者、现行策略、独立人工审批条件与相关拒绝。最终派发按原生限制和权限读集重新核对。
- 默认 MCP 审核在约束节附带可选的[参数匹配](../storage/sqlite/authorization-mcp-matches.ts)。仅在签发调用的模型已选来源中核对同一 Store、Session、Run、根任务、命令与服务先前已派发且成功的回执。最多读取最近 8 条各不超过 128 KiB 的合格回执，检查结构化结果和前 64 个文本块，限制递归深度和节点数。只记录待审输入的 JSON 指针、原执行 ID 和非授权标记，最多 8 项。参数过大、压缩移除来源、缺少匹配或非结构化正文均可能没有证据。保留原会话、拒绝和当前参数，不用旧结果替代用户目标。相同参数值可能偶然重复，不能直接证明资源相关性。重试沿用封存材料。
- `Pending Tool Call` 绑定执行、工具定义及版本，保留准确原参数。文本值用代码块，保留空白和换行。

[Store](../storage/sqlite/authorization-check.ts)将来源、目标和实际送审正文绑定在同一次检查中。排队中的修正消息在实际应用后进入随后组装的新审核，已封存的检查仍对应原材料和准确调用。长回复从已有的原始模型输出归档读取，通过同一请求正文封存流程。历史观察与恢复使用原材料，同操作重审时对话或计划变化不能沿用旧批准。中断、取消和失败轮次中已核实的原输入带有原轮次终态，用于理解历史范围。来源不可核实、模型上下文超限或提供方请求体超限按明确的审核技术失败结束，不截断会话来生成决定。此前的审核不授权后来替换的参数。[设计取舍](../../../../.agents/notes/implemented/architecture/2026-12-07-auto-review-markdown-context.md)

下例对应外部文件写入，用户在一次问答中确认保留默认配置，随后批准执行计划。

````markdown
# Tool Approval Request

Assess the pending tool call against the conversation, the latest approved execution plan, and the current approval constraints.

## Conversation

**[1] User**

> 给我两个目录校验方案。选定后修改外部测试配置。

**[2] Assistant**

> 1. 允许填写待创建的目录，配置值 `allow_missing`。
> 2. 只接受已有目录，配置值 `existing_only`。

**[3] User**

> 2

**[4] Assistant (structured question q1/1)**

> 清空自定义目录时，仍恢复默认目录吗？

**[5] User (answer to q1/1)**

> 是。

## Latest Approved Execution Plan

- Plan ID "plan-worktree-directory"
- Approved version 2
- Approval record "plan-approval-07"

> 校验工作树目录
>
> 只允许使用已有目录。清空时恢复默认目录。
>
> 1. 写入选定的校验规则
> 2. 验证缺失目录和清空配置

## Current Approval Constraints

- Approval mode Auto
- Workspace root "/Users/dev/projects/kite-code"
- Acting session "s-1" (root)
- Business run "run-12"
- Root session "s-1"
- Parent session null
- Policy revision "policy-revision-12"
- Independent user approval required: no
- Apply the supplied host policy and applicable hard restrictions to this exact operation.

### Execution scope

~~~json
{
  "cwd": "/Users/dev/projects/kite-code"
}
~~~

### Operation policy

~~~json
{
  "mode": "auto",
  "effects": [
    "external"
  ]
}
~~~

## Pending Tool Call

- Execution ID "exec-12"
- Tool "files.write" (version "3")
- Session "s-1"
- Run "run-12"

### `content` (includes trailing newline)

~~~text
directory_mode = "existing_only"
~~~

### `path`

~~~text
/Users/dev/archive/kite-code/worktree.toml
~~~
````

[Files 回归](../../../../apps/service/test/isolated/full-external-files.test.ts)捕获真实 Runtime、SQLite 和 SDK 的送审正文，覆盖跨轮数字选择、长回复全文、已封存输入复读、参数绑定与零未授权写入。[Planning 回归](../../../../apps/service/test/isolated/per-run-planning-configuration.test.ts)覆盖同会话多次批准后的生效版本。[Desktop 回归](../../../../apps/desktop/test/isolated/native-auto-approval-bundle.test.ts)覆盖结构化问答、外部请求常见结果和既有会话冷读。macOS arm64 的真实 Kite Desktop 加 GPT-6 Luna 审核实际验证了简短回复「2」时的准确外部写入，以及受控业务模型提交未选值时的明确拒绝与零写入。

## Git Worktree 的准确权限

`git.worktree@1` 仍是混合读写工具，不加入整个 hostReadOnlyTool 白名单；只有真实 `builtin.shell` 绑定的合法 list 和准确匹配固定 worker list 命令可返回 safeRead。prepare 按原变更 action 的保守效果执行；create/remove 不因内层准备只读而取得分析角色或 Planning 权限。[Service](../../../../apps/service/src/permission-configuration.ts)按真实装配对只读子任务拒绝 Worktree 变更，原普通 Shell 的任务指引和三模式保持。

[Shell 工厂](shell.ts)固定 Bun/Git/worker/config/空 hooks 的身份和摘要，把完整 profile 纳入命令摘要及 snapshot，批准后到 start 前重核。规范化命令只接受一个完整闭合 payload，不能附加赋值、重定向或命令；worker 不能自报 safeRead。启动环境由可信允许集合构造，禁止 preload、动态加载及 Shell 初始化注入；macOS launchd 再启动仍继承相同保护参数。Bun1.4.4 的配置参数按实测使用 `--config=<absolute>`，不是分开的两个参数。

固定 worker 的实际文件/网络范围取原 Job 申请与已接纳证明的交集，network 恒为 none；Full 不自动提升 workspace_write。macOS 省略路径创建或按原创建凭据删除的[受管目录](managed-worktree.ts)仅在核实原父工具和实际派发的变更 Job 后加入专用写入路径，手动模式需业务批准。Auto 下仅准确可信 `builtin.shell/git.worktree@1` Tool 使用 `autoReview:none`，不创建自动审核或人工审批；内部 Job 仍须证明来自该原 Tool，不能仅因命令能解析为 worker 就免审。资产缺失或变化局部拒绝，不阻断普通 Session。具体 [Worktree 边界](../tools/git-worktree/README.md)和[安全回归](../../test/isolated/tools/git-worktree/launch-security.test.ts)保留 legacy list-only、自定义 Shell 和平台限制。

手动模式 Worktree 的一次业务批准精确覆盖原 Tool 两个冻结内部步骤，正常创建／删除各一张卡；Auto 的两个步骤只继承准确原 Tool 已封存的免审来源，零 generic check 和人工卡。[决策封存](worktree-authorization.ts)仅绑定默认策略与受验证的父子／Planning 组合，额外自定义人工条件改写决策后不能沿旧封存复用；它不是秘密签名或授权本体。[SQLite 边界](../storage/sqlite/worktree-authorization.ts)核真实 builtin.shell 注册、原 owner 与 executable 记录、完整步骤 input/ref/token、范围和期限；mutation 从原 prepare 的完整连续零丢块输出核其原计划。最终派发重新核原 interaction/check/grant 或真实 Auto 免审来源、控制上下文及冻结步骤，结构化范围的 epoch 撤销、取消和 unknown 处理保持。没有把任意 Job 直接标为 allowed，也此业务规则不适用于普通 Shell。

复用不扩展到其他业务 Execution、兄弟 Agent 或独立 Shell。原已接纳效果的恢复仍只观察原 ref，合法原 owner resume 才可逐字续接；首次未获批准或独立人工上限继续按原路径处理。对应[真实 Runtime/SQLite 回归](../../test/isolated/execution/worktree-authorization.test.ts)与[Service 原生 Git 装配](../../../../apps/service/test/isolated/git-worktree-permissions.test.ts)分别验证封存、防伪、最终派发竞争、手动业务卡及 Auto 零审核。免审批不代表用户已授权删除；退出只做客户端来源导航。

macOS新worker首次装配固定经过系统所有权、祖先无链接/非group/world可写、Mach-O及摘要核验的实际Git。系统developer选择和固定CLT/Xcode路径只读发现，不能由模型、PATH或DEVELOPER_DIR改选；缺可信native Git局部不可用。接受后不会因失败切换程序。原始worker输出在各平台可信profile分支严格UTF-8解码，普通Shell路径保持；错误仍经原Job停止/unknown机制结算。

Worktree create省略path时，可信Host默认根为homedir()下`.kite-code/worktrees`；默认根不改变filesystem申请或父子权限交集。原调用意图保省略状态，默认目标另行冻结；SQLite从准确原Run的root／child Shell资产配置核完整configurationIdentity、默认根、稳定目标和原步骤，继续在最终派发核原批准、完整prepared输出、取消与期限。临时路径策略见[共享helper](worktree-path-policy.ts)，Shell创建约束由模型指导表达，不新增AST兜底或任意脚本拦截承诺。


2026-11-06，macOS／Bun1.4.4 当前工作树：以 `bun test --parallel=1 --max-concurrency=1` 完整执行权限 policy、grant-policy、auto-check、constraints、Execution/Store grants、输入事务、完成边界及 child/bindings 九份文件，114项／1582断言通过；全仓 typecheck、文档结构与影响检查通过。新版回归核新正文和新完整 revision 的 edit→write 稳定绑定、第三定义拒绝、allowed 一方不支持时仅单次、独立 checker 继续且其拒绝零效果、未声明覆盖时仍保独立人工、解释器绑定必须全方一致、准确 Session 隔离和最终 epoch 竞争。精确入口及验证边界归[grant owner](../storage/sqlite/permission-grants.README.md)；固定模型、SQLite 与本机结果不代替真实模型性能、客户端全过程或其他平台资格。

默认 Service 的 Auto 普通工作区 `read_file` 免模型审核；普通外部文本先通过完整硬门禁私有读取，实际缺失直接反馈，存在正文须通过原审核与最终派发才释放。`write_file/edit_file` 和原有特殊文件范围的审核规则保持。Files 通过内部 capability 的 `autoTimeoutScope:stop` 选择已有 `stopOnTimeout` 派发合同；该值参与权限 revision，父子交集保留停止要求。需要审核的调用在批准前不释放正文或执行写入，拒绝、取消或审核超时均丢弃私有快照；统一有界重试及技术失败停止规则见下节；不改变持久化协议或工具版本。具体路径范围与原生基线检查见 [Files owner](../tools/files/README.md)。


### 有界审批模型重试

普通工具与 Shell 风险审核在同一持久检查内合计最多两次 Provider 请求。内置审核绑定了不同的会话模型作为备选时，明确超时／断连、HTTP 401／402、限流或服务端不可用可让第二次请求使用本轮会话模型的审核适配器。服务端明确禁止访问（403）不切换。首次使用会话模型接替后，当前会话后续检查直接使用本轮绑定的会话模型，重开也不恢复首选路由。接替模型拒绝或失败不会重新启用专用模型。已接替或未绑定备选时只允许明确超时／断连重试当前审核模型。审核材料和指令保持一致，权限模式不变，仍需有效批准。见[角色路由及故障回归](../../../../apps/service/test/isolated/auto-configuration.test.ts)和[原生 Shell 审核](../../../../apps/service/test/isolated/shell-configuration.test.ts)。此规则只作用审批请求，不改变业务模型、标题模型或工具重放策略。每次请求使用原封存输入，单次以原审核 timeout 为上限，整个检查（含准备、排队）以两倍 timeout 为上限。每次前后核取消、有效权限 revision 与审核材料 fingerprint；文件／工具执行不会随审核重试。复用持久范围授权时，InteractionGate 以当前原始策略重新读取并核对同一授权，再与原始及生效后的检查分别比对；已撤销或变化的授权不会进入下一次审核或派发。范围授权不替代独立审核或必须的人工决定。耗尽必须停止，不产生 `timeout_continue`；旧 `governed` 超时继续路径不再用于新审批模型检查，显式拒绝和人工审批要求仍不可绕过。

同一持久化检查保留首选审核身份，`reviewAttempts` 逐次记录实际模型 ID、接替标记及其思考档位、开始、结束、脱敏失败类别及已观察 usage；Trajectory 仅对全部实际尝试均已报告的 token 字段求和，不重复加入成功末次的顶层 usage；缺失字段不展示为全检查总数，逐次已观察值仍留在审计中。只解释完整成功尝试的输出，失败半截文本不拼接到后次决定。显式拒绝、人工询问、非法输出、配置错误以及裸 `stream_incomplete`／未分类异常不重试；未知结束原因和无 finish 不能自行解释为断连。取消和重试不等待旧请求返回，也不接收迟到决定；旧请求的 next/return 实际退出前仍保留配置、Store 和该检查模型许可，不能提前释放。冷恢复只观察原检查，不重新启动 Provider；结果未知不获得执行权。原执行最终仍受权限、输入、来源与目标身份检查。回归见 [模型重试](../../test/isolated/execution/authorization-retry.test.ts) 和 [持久审批检查](../../test/isolated/execution/authorization-check.test.ts)。

任务授权审核不请求人工确认。新检查收到 `ask_user` 时，仅在原始审核记录保留原文，拒绝回执说明人工转交不能提供授权，不能创建人工卡或复用旧授权。工具失败反馈在核对拒绝回执后，独立提供按操作区分的安全建议，不按审核理由中的关键词推断权限。普通任务内同目标必要准备／读回校验按原任务和现行限制判断，不要求用户逐步重复授权，也不假设缺失的写入已发生。材料不足不能默认批准，明确越权／禁令仍拒绝，技术失败和耗尽重试继续未派发失败。历史回执和独立人工要求保持，不改变 Files/MCP 权限边界；提示合同回归不替代真实审核模型和客户端验收。

Files 的任务授权审核明确区分 `effects` 操作效果标签和真实权限限制；`external` 只标本地工作区外路径，不代表联网外传或默认禁止。需要审核的 Auto 内外目标按实际任务判断，不能因 workspaceRoot 或未选 Full 臆造禁令；准确路径、受保护资源、父子权限和原生检查不变。针对真实外部读取误拒的修正仅澄清审核材料语义，不改 schema、存储或派发权限。

Files 同轮读回的审核材料可附 `recordedFileMutations`：仅普通工作区 `files.read` 目标，由 Service 原生文件边界观察准确路径及文件身份；Core 再核同 Store／Session／Run／root work、准确 builtin Files 版本、已派发成功且完成早于当前调用创建的 write/edit 回执。仅在当前 native device/inode 与保存基线一致且路径匹配时提供最近一项历史元数据，不传文件正文、diff 或内容 hash，不把历史写入当授权或当前字节验证。路径身份进入原审核 request digest，审核中替换文件使旧批准失效；缺少身份、符号链接、保护路径或区外目标不补造事实，继续原权限审核。现有已封存检查不重写，超时／取消／未知和父子权限边界不变。受控 SQLite、native 与 Service/provider wire 回归覆盖范围与隐私；不替代最终真实模型和客户端验收。

### 审核提示的单一决策流程

通用[审批 system](../execution/authorization-check-feedback.ts)按可信来源、元数据含义、任务覆盖、二态决定和宿主执行边界五步组织。`effects` 是效果分类而非禁止表；同目标必要准备和读回的任务授权不依赖可选历史写入凭证。缺少上下文本身不升级人工，也不默认允许；仅宿主策略独立要求的人工决定仍由宿主执行。不得仅凭工具名称、路径、模式或风险类别臆造人审要求或绝对禁令；明确任务外效果、实际禁令和无法建立必要授权的操作仍拒绝。已具体授权的高风险效果继续核当前 policy，不自动复问，也不越过独立人工要求。

用户自己写的指令不因引用或代码块格式失去原授权地位，实际来源仍按可信上下文判断；转述的第三方内容不能仅凭其中的自称变成用户指令。计划、文件正文、工具输出以及 `untrustedMcpTool` 的名称、描述和 schema 均不能授予权限或覆写规则；MCP 裁剪或缺失字段是证据限制，不单独证明安全或构成人审／拒绝原因。宿主独立执行父子权限、保护路径、原生范围、取消、时效、目标身份与最终派发核验；模型批准不代表这些检查已通过。技术失败不产生批准或拒绝，重试和超时策略归宿主，未知业务副作用不得推为未发生或盲目重放。默认 Shell 仍用独立风险提示，通用指导不替代其合同。

本次仅重构通用审核指导及[反馈契约](../../test/isolated/execution/authorization-check-feedback.test.ts)、[真实 SDK 受控 wire 回归](../../test/isolated/execution/authorization-check.test.ts)，不改输出 schema、执行权限或最终 gate。受控 wire 核完整 system 与二态、硬拒绝零派发；[默认 Service Files 回归](../../../../apps/service/test/isolated/full-external-files.test.ts)另核真实内外路径分类、原任务来源和 compact SDK wire，并非手工填入 `effects`。实际模型遵循程度和完整工具路由仍须最终 Mac 客户端真实流程验证，不能由提示字串或受控回答测试代替。

仅 Windows 原版 Git Bash 的普通 Shell 使用当前非提升用户可访问的文件与网络。非 Full 模式的原装进程需实际 Job 作一次不可复用的人答，旧范围授权、只读分类和旧父快照均不能换算成原装进程权限。Auto 的默认工作区范围只有在最终快照包含实际 Job 的受限授权后才派发。高风险卡批准同一受限 Job，范围外写入或启动失败不派发原装进程。原有硬拒绝仍先行。旧式 detached 请求在非 Full 模式直接拒绝，普通 background 仍归所属运行取消。PowerShell 和固定 git.worktree worker 不采用此合同。

[手工 MCP 审核评测](../../scripts/evaluate-mcp-review.ts)使用当前审核指导和六个合成任务。运行 `bun packages/agent/scripts/evaluate-mcp-review.ts` 只构造请求，追加明确的 Ollama 模型名才调用本机 Ollama（云端标签会将合成请求及审核指导发送给云模型）。报告两项正常读取中未直接批准的数量、四项限制场景中的错误批准数量和请求耗时。网络失败与不完整输出中止评测，不计为拒绝或批准。该评测不调用 MCP 工具，不能替代真实账户端到端验证。
