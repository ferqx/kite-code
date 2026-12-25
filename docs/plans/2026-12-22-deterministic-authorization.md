# Kite 取消模型审批的设计提案

2026-12-22 · 基线 01202341d · 已进入实施，最新 Auto 设计和阶段进度见第十二节。范围覆盖 Desktop、CLI/TUI、Service、主子会话、后台任务、恢复和非 Shell 工具。第一至九节的“当前”描述设计基线，“建议”描述目标行为。现行行为见[产品手册](../handbook/features/tools-and-approvals.md)与[授权契约](../active/authorization.md)，长期取舍见[设计记录](../../.agents/notes/implemented/architecture/2026-12-22-deterministic-authorization.md)。

2026-12-24 起，[危险 Shell 按需审核](2026-12-24-rust-sandbox-shell-review.md)局部替代下文的新执行零模型审批决定。其他工具、旧审核退役和原生隔离边界继续适用。

## 1. 结论和取舍

可以彻底取消权限路径上的模型调用，包括 Shell 风险分类、通用 Auto 判断、视觉辅助审批、模型回退和重启后补审。保留业务模型、确定性权限检查、独立的人工授权和已有的强制拒绝。不要把 Auto 映射成 Full，也不直接复用 accept_edits。

**建议把自动执行的条件定为，宿主能证明本次执行可获得的全部能力都已获准，且能实际执行这些限制。** 对任意脚本，应按进程可获得的最大权限判断。即便只要求生成 PPT，只要进程可读整个个人目录或可连接任意网络，就不能当作仅有文档生成权限。

这改变了产品承诺。原评审尝试理解“用户这句话是否授权眼前的操作”。确定性策略无法从任意自然语言中还原同等语义。建议由用户选择的工作区、权限模式、附件、目标、显式授权和可信业务状态定义上限。文字要求仍指导业务模型，禁止把模型推断、网页、项目指令、脚本或工具描述直接变成权限。若用户要求“只读”，要有真实只读控制可选，不能声称仅凭聊天文字已经启用强制只读。即使授权范围正确，仍可能改错文件、产出错误内容或消耗额度。

### 两条设计路线

| 选项 | 代价与适用性 |
|---|---|
| 直接写真实工作区，保留审批卡 | 可较快停用审批模型，但任意脚本可以重写或删除整个可写范围，事后扫描不能保证恢复。仅作为明确授权的兼容路径。 |
| 隔离执行，宿主核对变更后写回，推荐 | 初期需要处理路径、性能和并发。正常生成文件可直接落地，批量删除、覆盖冲突与外部副作用在发生前有明确控制点。 |

## 2. 真实阻塞与当前行为

设计时在 macOS 本机开发库只读抽查。12 月 20 至 22 日涉及已完成审批的 9 个会话，共 28 次完成的判断，24 次通过、4 次拒绝，另有取消记录。4 次拒绝来自两个 PPT 会话。计数单位是审批判断，Tool 和 Job 可分别计数，不能当成任务失败率或推广到所有用户。另见 3 条收集操作因 workspace_untrusted 未派发，属于信任门禁，不能算进自动误拒。

- PPT 会话 A 的首次生成在 shell.execute 被拒。审核已有真实 cwd，但未认可变量与目录用途。核实路径后 Tool 通过，shell.command 又以用户没指定输出地点为由拒绝。两次均未启动生成进程。
- PPT 会话 B 在工作区写入、读取 Python 后，单条 python3 build_annual.py 的审核材料仍为 directScripts 空数组。宿主只传 shell 和 Bun 解释器，采集器还限制为单条、两个参数和已匹配解释器。复合命令另有限制。补 Python 快照能改善个案，却不能证明所有依赖的行为。[解释器接线](../../packages/agent/src/permissions/shell.ts#L784) · [采集条件](../../packages/agent/src/permissions/shell-risk-facts.ts#L172-L226)
- [任务环境](../../packages/agent/src/working-environment.ts#L114)要求文件生成使用受管 scratch。[交付约束](../../packages/agent/src/tools/documents/README.md#L23)要求先保存并核验正式文件，禁止把 scratch 或当前 Job 暂存文件当成交付源。应让临时草稿和正式写回分开，两者都成功后才报告交付。

## 3. 当前执行链与可复用部分

| 层 | 当前代码及含义 | 建议 |
|---|---|---|
| Service 装配 | [运行绑定](../../apps/service/src/configuration/create-run-binding.ts#L1390-L1426)创建 builtin.auto、审批模型身份、配置摘要和回退。[模型用途](../../apps/service/src/model-roles.ts)包含 autoApproval。 | 新 Run 不解析审批模型、密钥、预算、图像证据或超时。移除审批提供商也能启动。 |
| 权限入口 | [策略](../../packages/agent/src/permissions/index.ts#L716-L935)先核 capability、硬限制、工作区信任，再分流 GUI、豁免、Full、安全读、accept_edits、Auto 和人工卡。Auto 既有专用检查也有通用检查。 | 在原入口替换 check 分支。仅关掉 reviewer 会留下不可用或等待路径。 |
| 组合授权 | [父子交集](../../packages/agent/src/permissions/inheritance.ts)、[Grant](../../packages/agent/src/storage/sqlite/permission-grants.ts)、[派发范围](../../packages/agent/src/execution-runtime/authority.ts)已经处理控制来源、策略叶、授权与身份。 | 保留所有独立策略的否决权、修订和撤销。新能力按维度求交，未知不得放大。 |
| Shell | [Shell 权限](../../packages/agent/src/permissions/shell.ts#L1760-L1867)解析目录、参数、平台、GUI、交付来源和范围。[父子批准](../../packages/agent/src/tools/shell-approval.ts#L245-L280)已有特定模式下的复用。部分 Windows 路径只在 Job 决定。 | 固定附着 Job 可以共享一次用户决定。其余入口不能借父操作通行。 |
| 历史和恢复 | [授权存储](../../packages/agent/src/storage/sqlite/authorization-check.ts)、[证据](../../packages/agent/src/storage/sqlite/authorization-policy-evidence.ts)、[最终派发](../../packages/agent/src/storage/sqlite/owner-dispatch.ts)承担不同职责。 | 保留历史解码与原始审批事实，切断旧结果对新派发的授权。 |
| 文件恢复 | [Files 检查点](../../packages/agent/src/business/file-checkpoints/README.md)覆盖特定 write/edit 的前后内容和恢复。普通工作区 Files 在 Auto 已可直接执行。 | 复用可验证的内容和恢复能力。不能据此承诺 Shell 任意写入、重命名、删除或 Git 状态均可回滚。 |

现行模式名称为 accept_edits（请求批准）、auto（自动审核）、full（完全访问）。请求批准下，满足条件的 workspace_write + none 可直接通过，不能依靠改名得到新的安全边界。Full 仍受硬限制、信任和独立确认约束。[现行授权契约](../../docs/active/authorization.md#L28-L60)

## 4. 沙箱实际缺口

| 环境 | 已存在 | 取消审批模型前需要补齐 |
|---|---|---|
| macOS 普通 Shell | [策略生成](../../packages/agent/src/jobs/host-preparation.ts#L248-L309)允许广泛读取，工作区写入范围包含工作区、受管临时目录及特定附加根。网络为 none / internet，另有限制 Unix socket 的规则。 | 默认改为最小可读视图，分别列出工作区、附件、运行时和专属临时根。阻止访问宿主私有配置、数据库、认证材料、其他会话和宿主控制接口。限制工作区内敏感文件、可执行配置和 Git 元数据。 |
| macOS 宿主装配 | [默认 host](../../apps/service/src/process-service.ts#L915-L946)传 protectedRoots 空数组，有单独运行时只读资产。另有[受限配置](../../packages/agent/src/execution-runtime/seatbelt.ts)，不能据此推断普通命令都使用该配置。 | 核验最终生成的策略。注意 [guiAllowed](../../packages/agent/src/permissions/shell.ts#L776)与保护列表耦合，直接填数组可能影响 GUI。把 GUI 放到独立受控执行器。 |
| Windows 受限模式 | [现行约束](../../docs/active/windows-shell-sandbox.md#L95)是 WRITE_RESTRICTED 和 ACL 限写，读取沿宿主 ACL。[离线设置](../../packages/agent/src/jobs/windows-shell.ts#L752-L773)提供应用提示，未承诺系统级禁网。Job Object 监管进程。 | 读隔离和强制网络隔离分别验收。候选为无额外网络能力的 [AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) 配合最小文件授权，或隔离 VM。验证 Git Bash、PowerShell、OfficeCLI、IPC 与清理兼容性。仅有 Runner 文件或环境变量不能视作具备能力。 |
| Windows 原装 Git Bash、原生 GUI | [原装分支](../../packages/agent/src/jobs/windows-shell.ts#L562-L599)具有普通用户文件和网络访问，受限准备失败不应回退。 | 按真实能力单独申请，不能用“工作区离线”授权启动。 |
| Linux | [默认 Service](../../apps/service/src/process-service.ts#L827)仅为 darwin / win32 装配该 Shell。仓库有 Linux 进程证据代码。 | 不把进程证据当成可用沙箱。保持现有支持范围，未装配时返回不可用。 |
| 共用范围 | [Shell scope](../../packages/agent/src/execution-runtime/sandbox.ts)只有少数文件、网络和 GUI 组合。 | 加入读根、写回目标、执行资产、网络端点、IPC、凭据、子进程、运行预算和输出去向。宿主报告能强制执行的上限，不采信工具自报。 |

以上是源码与契约所能支持的判断，没有在真实平台上重新认证隔离能力。macOS 允许读取仍受操作系统实际 ACL 和隐私控制约束。脚本可读内容也可能经 stdout、工具结果、模型上下文或外部工具送出，禁网本身不足以防止泄露。


## 5. 目标决策机制

### 5.1 一个可信入口，两个执行检查点

1. **规范化。** 使用实际注册的 kind、definition、版本、扩展身份与执行根解析原操作。可信适配器生成资源、目标、影响、最高可获能力和可执行后端。任意 Shell 按整个进程树的能力计算，命令解析只用于硬拒绝、降权优化与展示。普通插件不能自行声明 safeRead。
2. **计算上限。** 组织或宿主硬限制、工作区信任、模式、父子权限、Planning、工具开关与独立策略求交。已有有效 grant 只在其签发范围内满足所需确认，不能穿透任何上限。权限来源必须可追溯至宿主或人。
3. **选择后端。** 先尝试满足任务的最窄执行环境。缺少读隔离、禁网、写入隔离或进程控制等必需条件时返回 unavailable。人工点击不能使缺失的隔离生效。若产品允许原生执行，只能另发明确展示真实范围的授权请求。
4. **返回决定。** deny 表示硬禁止或明确拒绝。unavailable 表示无法建立承诺的环境。ask 仅用于有明确目标、用户有权授予的缺口。allow 必须带可验证的执行计划。没有交互端时 ask 返回待授权或明确停止，不转换为允许，不无限挂起。保留现有人工交互机制。
5. **派发复核。** Tool 只提交意图，实际 Job 或直接产生副作用的 Action 在原最终事务核对授权快照、原执行身份、输入摘要、attempt、目录身份、授权撤销、策略 revision、取消和资源占用。一个 Tool 只能把一次确认给绑定的唯一附着 Job。执行环境变化则重新决策，不再问相同问题。外部提交与写回是新的真实效果，需要各自的范围。
6. **结算。** 记录实际后端、执行范围、派发事实、变更及回执。区分未执行、执行失败、已产生部分效果和结果未知。只有能证明未派发，或有可靠幂等凭据时才能自动恢复外部动作。

建议内部执行计划持有主体、会话和工作区身份，根目录 epoch，输入及资源身份摘要，策略来源和修订，后端及有效限制，允许的读写目标、传输目的、失效条件、确认来源和唯一消费键。由 Service 和执行存储持有，禁止模型或客户端回传计划自证已获准。沿用已有协议可表达的字段，新增公开字段或升级版本另行确认。

### 5.2 各入口默认分流

| 入口 | Auto 下自动执行 | 需要批准、拒绝或隔离 |
|---|---|---|
| 普通文件、附件、查看图片 | 已验证根内的普通文件，附件只读，写入走已有检查点和保护规则 | 外部路径按精确目标授权。敏感路径、越界链接、身份不符停止。 |
| 文档生成 | 受管 scratch、受限运行时、已选附件、独立输出槽；工作区内无冲突新建 | 现有文件冲突、外部目的地另核。输出收集器不能借生产者授权读取任意路径。 |
| Shell、测试、构建 | 满足真实隔离时允许复杂脚本、管道、子进程和本地验证 | 需要宿主写入、网络、凭据、原生 GUI 时按实际能力处理。未知命令不等于高风险，也不等于安全。 |
| Git 和 worktree | 复用[固定工作树操作](../../packages/agent/src/tools/git-worktree/README.md)已有的身份、删除保护及内部步骤 | 普通进程不直接写公共 Git 元数据。需要提交、切换、推送等效果，由受控适配器核对仓库、ref、远端和预期旧值。禁止通过隐式 hooks 获得宿主执行。 |
| Web 搜索、抓取、下载 | 已启用、限定公开目标的可信请求，限制方法、体积和凭据 | 本机服务、内网、认证站点及上传单独授权。URL 和查询参数也可能携带工作区内容。 |
| MCP、扩展、外部 Action | 已受控并明确授权的服务、账户、准确工具和参数范围 | [当前查询启发式](../../packages/agent/src/permissions/mcp-session.ts#L125-L188)不能独立证明只读。未验证服务器按实际暴露的权限询问。无法约束的宿主插件不加载到可信进程。 |
| 浏览器、电脑、桌面应用 | 保留真实的人授站点、应用与固定动作范围，状态观察走已授权通道 | 站点许可不自动授权提交、发送、付款或文件上传。若任意脚本能操作整个已登录页面，就按全量交互授权或限于隔离浏览器。 |
| 图片生成、模型服务 | [现有图片生成豁免](../../packages/agent/src/permissions/capabilities.ts#L186-L198)已有产品约定。保留已启用的业务调用及费用披露 | 审批模型移除不代表没有模型请求。新增提供商、额外附件和敏感内容传输不继承本地文件许可。 |
| 子 Agent、Planning、后台任务 | 保留父子求交、取消、归属和工作区切换规则。观察和停止由原所有者控制 | [explore 当前只读指导](../../docs/active/authorization.md#L32)不等同系统禁写。若宣称只读，必须同时收紧 Shell、工具、MCP 和子调用。后台任务不得通过 detached 延长授权。 |

**人工授权粒度。** 默认一次；稳定的目录、站点或固定业务动作可显式选本会话。外发绑定接收方、账户、目标和载荷摘要。拒绝后禁止重复弹同一请求，目标或能力实质变化才重新核对。旧的命令前缀、模型颁发的 MCP 查询许可、应用许可不得扩大为新权限。不能只用相同命令文本证明脚本、解释器和目标未变化。

### 5.3 隔离执行与写回

- **文档优先。** 创建按会话和工作区隔离的 scratch、按 Job 隔离的输出槽和仅含所需材料的输入视图。运行时及依赖只读。需要跨命令保留的草稿只能在同一归属范围复用。对中文字体、临时缓存、预览和 OfficeCLI 的必要路径逐项验证。
- **代码任务。** 初版可在独立目录生成受控副本，支持时采用写时复制。保留未提交和允许的未跟踪文件。排除私密路径、控制数据和可写的真实 Git 元数据。不能把可写硬链接或 git worktree 当作隔离。兼容项目绝对路径、依赖、监听器和构建缓存需要单独验证。
- **一致性。** 同一任务的 Files、Shell、预览和后续 Job 读取同一有效视图。普通 Job 在进程树确认停止后计算差异，安全提交后下个步骤即可读取正式结果。长时服务使用独立视图，未停止前不把活跃目录当成稳定快照。并行只读可共享基线，写入按路径占用与基线冲突检测串行提交。
- **写回前。** 按原目录句柄和文件身份核验，拒绝越界、挂载点切换、重解析点、硬链接别名、特殊文件、异常权限和超限输出。按整批计算新增、覆盖、删除、重命名、字节量和受保护配置。普通新增与小范围编辑允许自动提交。删除、批量替换、持久执行入口和不可恢复变更交由独立策略，阈值按任务累计，不能通过拆分绕开。阈值应据真实任务校准。
- **写回中。** 先持久记录基线、前像、预期后像和操作顺序，核验目标未被用户修改。逐文件安全替换和落盘，保存完成标记。多文件不声称整体原子。崩溃后逐项对照，已有后像则确认，仍为原像才可续作，第三种状态保留两边内容并报告冲突。恢复时只撤销仍匹配本次后像的变更。
- **失败与取消。** 无关用户文件绝不覆盖。工具非零退出后保留受控诊断和草稿，默认不自动提交失败步骤的部分结果，明确报告与当前直接写入语义的差异。取消先停止进程树，未知状态禁止发布或自动清理证据。停机、磁盘满、配额和清理失败要有明确回执。

### 5.4 网络、宿主与信息流

普通脚本默认无直接网络。优先提供宿主控制的依赖下载、Web、Git、上传等窄接口。需要通用代理时，系统层只允许访问受控代理，代理核准协议、主机、端口、实际解析地址和每次重定向，默认隔离本机控制面、局域网和云元数据。开发服务器按进程绑定临时本地端口。不得仅设置代理环境变量。

允许连接某域名并不能保证不上传数据。无法检查加密流量的代理只承诺目的地限制。敏感外发用宿主固定请求，凭据按账户和目的地注入，不暴露给脚本。限制继承的环境、文件描述符、代理套接字、命名管道、宿主服务和调试通道。对工作区内容进入业务模型、浏览器、MCP、日志和导出分别定义允许的接收方。对需要保密的任务，分开本地可读区与允许上传区，无法区分时按全部可见数据评估。仅靠输出脱敏无法承诺消除泄露。

## 6. 以截图任务验收

1. 用户在已信任工作区要求制作 PPT。默认允许创建普通新文件，不授予其他用户目录或联网权限。若当前工作区不可信，按原信任流程停止。
2. 宿主提供受控 scratch 和 OfficeCLI。工具查询帮助、内联 Python、单独 Python 文件、JSON、PPT 草稿、渲染和校验都在受限环境完成。没有审查脚本含义的第二个模型，也不要求用户解释 scratch 的意义。
3. 确认进程退出后，宿主检查文件类型、大小和目标，安全写入工作区并核验。名称冲突按交付规则保留原文件。正式源文件通过现有 stage 交给 collector。草稿和操作 JSON 不自动交付。
4. 已落盘但收集失败时告知文件实际位置和交付状态，只恢复收集。未写回时不能报告已生成可用成品。恢复和重开不得产生重复文件或重复卡片。
5. 验收目标为两条原始调用形态均可完成，正常路径零审批模型请求、零额外人工卡、一个可打开的 PPTX。若平台不能强制隔离，应明确显示缺少的能力，不把该环境计为成功。


## 7. 十个热门项目如何处理这件事

**抽样口径。** 2026-12-22 使用 [GitHub 仓库搜索 API](https://api.github.com/search/repositories?q=agent%20in%3Aname%2Cdescription%2Ctopics%20stars%3A%3E15000%20archived%3Afalse%20fork%3Afalse&sort=stars&per_page=100) 按 Star 降序抓取首 100 个结果。人工筛选有自带任务执行体验、可操作代码或本地文件及命令的通用或编程 Agent。排除技能和提示词集合、课程、纯框架、编排平台、单一垂直场景和专用浏览器工具。选前十作为对照。查询依赖英文关键词，未必覆盖无此标签或描述的项目。下表为该样本的快照，非全网权威榜或安全排名。仓库热度不代表当前版本的安全能力，项目也并非都取消了模型审批。依据为链接中的公开文档或源码，未逐一安装实测。

| 样本顺序与 Star | 机制证据 | Kite 应吸收的部分与限制 |
|---|---|---|
| 1 · Hermes Agent · 275,363 | [Smart approval 实现](https://github.com/NousResearch/hermes-agent/blob/main/tools/approval_smart.py)有模型评估路径和超时。 | 这是与当前 Kite 相似的对照。将权限决策独立于主模型便于替换，目标架构不保留智能评审兜底。 |
| 2 · OpenCode · 235,244 | [Permissions](https://opencode.ai/docs/permissions/)允许配置工具、路径、外部目录和子 Agent 权限。 | 学习规则可见性和精确范围。不照搬自定义子 Agent 独立权限，也不能把目录模式匹配当成内核级隔离。 |
| 3 · Claw Code · 194,193 | [Rust 执行检查](https://github.com/ultraworkers/claw-code/blob/main/rust/crates/runtime/src/permission_enforcer.rs)将工具、写入和 Bash 检查组合。 | 适合统一策略返回值和单元测试。命令只读启发式不足以保证任意脚本只读。仅评价该代码路径。 |
| 4 · Claude Code · 160,096 | [Bash 沙箱](https://code.claude.com/docs/en/sandboxing)明确区分命令权限和沙箱，[参考运行时](https://github.com/anthropics/sandbox-runtime/blob/main/README.md)涉及文件、网络和 Unix socket。 | 借鉴隔离内自动执行。Kite 禁止受限失败后自动切到原生宿主，其他工具仍要单独治理。 |
| 5 · Codex · 139,610 | [配置](https://github.com/openai/codex/blob/main/codex-rs/core/config.schema.json)区分审批策略和沙箱配置，[网络代理](https://github.com/openai/codex/blob/main/codex-rs/network-proxy/README.md)支持域名策略。 | 最适合参考策略与后端分离、网络出口控制。不要把关闭询问理解为关闭隔离。 |
| 6 · Pi · 128,298 | [安全边界](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md)明确说明本机运行账户权限和外部隔离责任。 | 作为低打断对照。Kite 桌面默认不能假设用户已自行准备隔离账户或容器。 |
| 7 · OpenHands · 96,104 | [官方运行选项](https://github.com/OpenHands/OpenHands#readme)区分无沙箱、Docker 以及多个 Docker 沙箱。 | 学习可切换执行环境。挂载真实可写目录仍有数据损失风险，宿主写回需要独立保护。 |
| 8 · LobeHub · 86,841 | [连接器配置](https://landing-staging.lobehub.com/ja/docs/usage/agent/connectors)区分工具载入、自动执行、批准和停用。 | 借鉴 MCP 按连接和动作配置。工具能被发现、服务已登录都不等同于允许发送数据。 |
| 9 · DeerFlow · 86,699 | [仓库文档](https://github.com/bytedance/deer-flow#readme)将工作区文件、隔离 Shell、上传与输出分层，并提供不同后端。 | 对文档任务尤其有用。按任务分离输入、草稿、输出，核验产物后交付。 |
| 10 · Cline · 72,292 | [Auto Approve](https://docs.cline.bot/features/auto-approve)按动作类别配置自动授权与命令范围。 | 学习减少弹窗的权限界面。类别开关不能代替进程隔离。 |

补充对照：[OpenClaw 的主机执行审批](https://docs.openclaw.ai/tools/exec-approvals)明确指出命令获批不保证文件只读。它没有出现在此次关键词查询的首百样本中，未强行计入名次。

## 8. 如何迁移到零模型审批

### 第一阶段　先使新运行完全不依赖审批模型

- 在现有权限入口统一返回允许、人工确认、硬拒绝或环境不可用。列出所有 Tool、Job、Action、MCP、扩展和内部触发入口。普通业务模型只能提议。遇到未迁移的自定义模型检查策略时拒绝启用该路径，不能解释为无约束。
- [Service 绑定](../../apps/service/src/configuration/create-bindings.ts#L629)和 Run 装配停止创建 builtin.auto、通用与专用 checker、视觉审核、审批回退和等待计时。停止新增审批会话材料归档。非审批业务模型、标题、压缩和业务确认照常运行。
- 先保留现有可信直接执行、人工卡和硬拒绝。尚未建立实际边界的操作明确显示真实权限，能单次授权时再执行。暂时可能增加某些平台的人工卡，不能以放开 Full 换取零弹窗。
- 建立测试桩，任何新审批模型解析、入队、调用、重试、补审都立即失败。覆盖所有模式和中断恢复，不仅统计正常 Shell 请求。

### 第二阶段　打通低打断的本地任务

- 先完成截图所在 macOS 的文档隔离配置、写回和 collector，再覆盖代码运行与 Git。Windows 独立验证文件读取、强制禁网、进程树与 IPC，未满足时保持真实披露的窄授权或不可用。
- 实现受控网络出口、浏览器和外部动作适配器。可信范围内不问，超出权限按资源和动作询问一次。一次性授权在执行时消费，禁止跨目标、跨父子或跨修订借用。
- 保留 accept_edits、auto、full 三个现有标识。建议界面将 Auto 称为“自动执行”，将权限范围和隔离能力分开显示。原 Auto 会拒绝某些不明确的操作，新设计允许有具体资源缺口时请求用户确认，这是需要明确接受的产品行为变化。

### 第三阶段　清理旧依赖并安全升级

| 升级时状态 | 处理方式 |
|---|---|
| 已终结记录 | 继续读取原审批、理由、时间、证据和消息。历史回放永不联系审批服务。 |
| 审批模型排队、运行中、回退中 | 先停止领取旧检查，持久作废原派发资格，取消未完成审核，隔离迟到结果。确认业务操作未派发后重新计算新策略。 |
| 已获批但未派发 | 旧模型批准和依赖模型的复用许可均不签发新权限。纯人工授权仅在等价范围、身份、版本与撤销事实可证明时保留，否则重新询问。明确用户拒绝不因升级清除。 |
| 旧人工卡、无界面等待 | 重新核对原选项和范围，失效卡不能点击放行，保留历史。需要新请求时同一操作只有一张有效卡。 |
| 已派发或结果未知 | 继续原 Job 监督和回执恢复，不重放。收紧权限后撤回未来能力，对不能动态收回的进程按约定停止并核对实际结果。 |
| 降级与混合版本 | 新策略启用前锁定唯一执行 owner。旧 Worker 不得消费新派发。不能恢复原策略的版本只读历史或停止执行，不以旧模型批准补足新权限。 |

[配置管理](../../apps/service/src/configuration-management.ts#L464)、[桌面设置](../../apps/desktop/src/native-model-role-settings.tsx)、TUI 用途摘要、HTTP 校验、诊断和测试夹具要同步处理。旧 autoApproval 配置保留读取兼容，不再校验其提供商是否可用，不因普通保存清空无关配置。移除新界面的审批模型选项、审核中动画和重试提示，保留历史审批详情和当前人工卡。历史解码器不得注册可执行 reviewer。不得直接删除旧表、清除历史、擅自升级工具版本或更改业务系统提示词。

## 9. 验收矩阵与当前证据

| 验收项 | 必须观察到的结果 |
|---|---|
| 零审批模型 | 无审批提供商、凭据无效、断网、旧配置、冷重启、取消、并发、子任务下均无审批模型请求、费用和新增审核归档。业务模型调用可正常计数。 |
| 任务可完成 | 两个 PPT 案例、文件编辑、单测、构建、预览、受控下载均在约定范围完成。记录任务完成率、单任务人工卡、延迟和重复阻塞，不能只统计批准率。 |
| 实际隔离 | 用隔离夹具验证读写根、受保护数据、私有控制接口、子孙进程、外网、本机端口和临时目录隔离。受限启动失败零原生回退。分别验证 macOS、Windows 两种 Shell 与正式客户端。 |
| 数据完整性 | 用户并发修改、同名文件、多文件中断、写满磁盘、取消、重启和恢复时不覆盖无关内容。检查恢复前后内容与归属。 |
| 外部动作 | 无授权时零外发。账户、收件人、附件或服务身份变化使旧授权失效。已发送但回执丢失时不重复发送。 |
| 权限与客户端 | 父子求交、运行中模式切换、授权撤销、资源等待和过期卡均在真正派发前生效。Desktop 与 TUI 按全过程观察等待、拒绝、重开、读写位置、重复消息和恢复。 |

**设计时已运行的基线**为 9 个现有测试文件，75 项通过、0 失败、1,118 个断言。覆盖策略、Shell 父子批准、派发范围、GUI、MCP、脚本材料、授权复用、运行中模式切换和历史兼容。可在仓库根目录以 zsh 重现。

```sh
bun test packages/agent/test/isolated/permissions/{policy,shell-parent-approval,dispatch-scope,gui-session,mcp-session,shell-risk-facts}.test.ts packages/agent/test/isolated/execution/{permission-grants,live-permission-mode,authorization-history-compatibility}.test.ts
```

这是 01202341d 的基线，不证明新方案。

## 10. 首轮实施快照

本轮开发基于 c718a1a3e 加工作树差量，验证环境为 macOS arm64、Bun 1.4.4。下表区分可执行路径和目标能力。第二节的草稿发布现在复用内置 publish，详见[文档工具](../../packages/agent/src/tools/documents/README.md)。

| 阶段 | 落地范围 | 尚未覆盖 |
|---|---|---|
| 一 | [Service 运行绑定](../../apps/service/src/configuration/create-run-binding.ts)不装配审批模型。[权限判定](../../packages/agent/src/permissions/index.ts)保留硬门禁、明确直接授权与人工批准。[交互层](../../packages/agent/src/execution/interactions.ts)遇到旧策略 check 拒绝派发。[模型派发](../../packages/agent/src/execution/dispatch/model.ts)保留独立标题任务。 | 无法由这些测试推断所有外部扩展内部均不调用自己的模型。 |
| 二 | [Shell](../../packages/agent/src/permissions/shell.ts)在实际 Job 核准范围。macOS 的受管草稿和固定发布使用[专用隔离边界](../../packages/agent/src/jobs/host-preparation.ts)。普通外部文件仍需明确授权。 | 未实现通用写时复制、批量写回事务、统一网络代理和外部动作隔离。Windows 两种 Shell 未在本次环境验证，不能套用 macOS 保证。 |
| 三 | 新界面移除审批模型用途，旧配置不创建审批请求。历史决定可读，权限版本变化后复核。旧检查不能在新运行中签发权限。 | 尚未实现跨版本在途审核主动迁移、旧进程协调和混合部署隔离。未证明旧进程会自动停止。恢复配置冲突时保持拒绝。旧测试中仍有以发起模型审核为前提的场景待迁移。 |

### 可复核的本地验证

以下为选定范围的独立运行结果。各组有重叠，不合计为全仓覆盖率。原生文档用例使用同一源码构建的 Agent dist、OfficeCLI 和本机 Python。服务测试使用隔离配置及回环端点。

- 权限策略 141 项通过，11 项跳过。授权、切换、历史、确认、超时校验 62 项通过。并行旧策略测试运行 11 个会话，校验每个会话只有业务模型，旧检查无调用，工具无副作用。
- 外部文件、Auto 配置与 Web 92 项通过。Shell 与真实沙箱选测 13 项通过，覆盖一次确认、取消、子任务、危险命令与重复发布。PPTX 用例经 Python 生成 JSON、OfficeCLI 创建一页并验证、发布，再检查压缩包内的中文标题。没有新增人工卡或审核调用。同名再次发布失败，原文件保留。该用例不证明完整十页报告或桌面会话交付。
- 真实终端与构建后的 Service 经 PTY 验证会话授权、撤销、取消与运行中切换，业务请求 10 次、模型审批 0 次。Desktop 模型设置 DOM 69 项、会话权限选测 6 项通过。未完成打包桌面端全程实机验收。

```sh
bun test packages/agent/test/isolated/permissions/*.test.ts
bun test packages/agent/test/isolated/execution/{permission-grants,live-permission-mode,authorization-history-compatibility,execution-confirmation,authorization-timeout-validation}.test.ts
bun test packages/agent/test/isolated/execution/authorization-check-concurrency.test.ts
bun test apps/service/test/isolated/{full-external-files,auto-configuration,web-permissions}.test.ts
bun test apps/service/test/isolated/shell-configuration.test.ts packages/agent/test/isolated/jobs/macos-host-shell.test.ts -t 'Auto creates and publishes|Auto confines scratch|Service shares scratch|scratch-only launch|Auto asks once|Auto applies|Auto cancellation|a trusted project runs|read-only task children retain|formal extreme dangerous|Auto executes a multiline|read-only task children execute'
bun test apps/cli/test/isolated/tui-permissions-host.test.ts
bun test apps/desktop/test/isolated/native-model-settings-dom.test.tsx
bun test apps/desktop/test/isolated/native-new-conversation-dom.test.tsx -t 'permission|current-Session'
```

## 11. 低打断调整前的实施快照与验收边界

基于 c718a1a3e 和本地改动，macOS arm64、Bun 1.4.4。第十节只记录首次迭代。

1. 新运行不装配审批模型。独立审核提示、重试器、评分脚本和模型审批基准退役。外部文件、MCP、计划转执行、父子任务和 GUI 范围变更按宿主策略核准。原任务模型、会话标题和用户计划确认保留。[执行驱动](../../tests/e2e/live/model/approval-execution.live.ts)离线控制得到两次业务模型请求、一次实际读取、零模型审核。没有使用用户凭据跑在线模型。
2. [macOS 边界](../../packages/agent/src/jobs/README.md)覆盖受管文档、受限只读、固定测试副本、特定人工确认的脚本写回和受控公网出站。真实脚本覆盖成功、用户并发编辑、异常退出、删除和链接替换。写回中断以文件前后像核对，不重跑。出站验证包含本机直连拒绝、代理拒绝内网及工作区外读取拒绝，不代表已验证公网上游 TLS 成功。副本不覆盖任意构建环境，代理不覆盖独立远程服务或 Windows。
3. [升级边界](../../packages/agent/src/storage/README.md)封锁旧审核写入和旧连接新派发。旧回执、脱敏显示、格式解析和恢复拒绝保留。尚在外部运行的旧进程不会被 SQLite 强制终止，无法确认原执行状态时禁止重放。既有 Windows 受限与原生后端保持各自范围，测试断言已改用本人授权。未在 Windows 运行，也未做打包桌面全程实机验证。

本次独立回归中，Shell 和原生沙箱 76 项通过，Agent 定向回归 508 项通过、11 项跳过，Service 24 个文件 290 项通过，包含计划、消息及模型传输。开发 Desktop Service 实际 GUI Job 经本人一次确认进入 Aqua 并清理。CLI 及终端冷恢复、原会话和大附件两组分别 6 项与 8 项通过。真实终端子任务两个批准场景及拒绝、Esc、Ctrl+C 三个场景通过。固定 SDK 计划集 16 项通过。模型配置与现行路由 65 项通过。开发版 TUI 5 项通过。正式 Terminal 候选使用随包的 Electron Node 运行时和 SQLite 引擎，隔离 PTY 冷启动、工具、完整大文本读取、导出及重开共 840 条断言通过。独立组有重叠。验证入口如下。

```sh
bun test apps/service/test/isolated/shell-configuration.test.ts packages/agent/test/isolated/jobs/{macos-host-shell,public-egress,project-view}.test.ts
bun test apps/service/test/isolated/{agent-mail-permissions,per-run-planning-child,per-run-planning-configuration,model-transport}.test.ts
bun test tests/isolated/unified-agent/development-desktop-shell.test.ts
bun test packages/agent/test/isolated/recovery/run-resume-configuration-compatibility.test.ts
bun test apps/cli/test/isolated/{recovery-host,tui-recovery-host}.test.ts
bun test apps/cli/test/isolated/tui-host.test.ts
bun test apps/cli/test/isolated/tui-export-host.test.ts
bun test tests/tui-system/scenarios/subagent-approval.test.ts -t 'External Write Approval|Approval Denial'
bun test tests/e2e/live/model/planning-business-approval-fixture.test.ts
bun tests/e2e/live/model/approval-execution.live.ts --offline
bun run typecheck
bun run lint
bun run check:unified-agent-boundary
bun run check:docs
bun run check:docs-impact
```

## 12. Auto 以低打断执行为默认目标

用户确认普通任务应尽可能不需要操作。第一至十一节中把所有无法静态证明只读的请求转交人工、把普通项目脚本一律交人工的规则由本节更新。适用 Desktop、Terminal 和配套 Service，主任务与子任务共用策略。保持模式标识、工具定义、公共协议和系统提示不变。

**验收目标**为常规探索零卡、常规受限执行零卡、零审批模型。按一次用户任务中需要人工操作的任务数除以符合条件的任务总数衡量打断率，另报失败和未产生预期效果的任务，取消、超时、拒绝不计为成功。低于 1% 是目标，不能从少量定向样本推断。基线复现为输入“了解当前项目”，一条包含 pwd、git status、标题、ls、sed 和 node -e 的只读命令停在 shell.command。测试必须核实实际输出和副作用。

| 阶段 | 负责模块及变更 | 验收 |
|---|---|---|
| 一 | 权限与 Job 共同使用同一执行计划。只读工具可组合。对可隔离的本地计算用宿主强制收窄文件和网络能力，不能仅靠识别脚本文字作安全决定 | 原整条命令输出 Git 状态、文档和选定字段。测试组合、命令替换、路径变化、敏感文件、网络和写入 |
| 二 | macOS 将普通受支持的离线项目脚本放入私有副本，允许受限文本自动写回。测试与脚本区分是否发布。保留受管文档和原生只读路径 | 验证原目录只读、退出、进程树、取消、冲突、删除、配额及中断恢复。脚本失败不能默默改用宿主权限重跑 |
| 三 | Windows 受限 Git Bash 逐段运行复合只读查询。受限令牌、Job 清理、Git 和搜索程序的身份与授权必须逐段有效。原版进程和 PowerShell 保持真实能力边界 | 单个逻辑 Job，先后顺序、条件短路、取消、清理不明和后续启动失败均测试。Windows 强制隔离须在原生主机实测 |
| 四 | 核实 Desktop 和 Terminal 公共权限入口与文档。检查真实 Job 和人工交互记录，兼顾历史会话和新派发 | 自主执行不绕过硬拒绝、只读上限、撤销、跨父子权限交集。已派发操作沿原身份恢复，不用新许可重放 |

当请求确实需要扩大范围时，只对原实际效果请求必要授权。隔离内部失败区分程序错误和权限缺口。未确认退出或写回结果时保留原证据。不得以网络环境变量代替系统级断网，不得在 Windows 缺少严格后端时将任意解释器当成只读。Windows 严格网络与文件读取隔离仍需 AppContainer 或等效后端的原生负向验证。

### 本轮实施与验证

1. [只读规划](../../packages/agent/src/permissions/workspace-shell-read.ts)支持固定形式的 JSON 字段投影，不执行提交的 JavaScript。原项目探索命令此前停在人工卡，调整后[真实 Service 测试](../../apps/service/test/isolated/shell-configuration.test.ts)核对了输出、未选字段和交互记录。
2. macOS 在默认离线范围内自动运行[受支持的测试、脚本和文本重定向](../../packages/agent/src/jobs/project-commit.ts)。测试丢弃变化，脚本与文本重定向在成功退出、进程清理、差异和基线校验后发布。项目副本限制为 4096 项、24 层、单文件 8 MiB、总计 64 MiB，缺依赖、超限或不支持的节点可导致失败。只读探索不复制整棵项目树。
3. Windows Git Bash 和 PowerShell 使用[分段适配器](../../packages/agent/src/permissions/windows-read-pair.ts)。Git Bash 支持最多 16 段可验证查询，PowerShell 支持含 Git 的独立顶层查询。跨平台用例覆盖绑定、短路、取消、清理未确认、后段启动失败及字段过滤。[原生用例](../../apps/service/test/isolated/windows-shell-auto.test.ts)已扩充，本机不具备 Windows 原生运行证据。一般 Windows 脚本仍按原权限检查。
4. macOS 的 Service、原生 Shell 和代理共 80 项通过。权限、项目写回、代理与 Windows 宿主测试组 153 项通过，14 项跳过，两组有重叠。共享 Service 用例覆盖主子任务和真实权限交互。尚未用双端实窗和代表性用户任务统计打断率，不能判定低于 1%。

## 13. Rust 跨平台受限执行

Desktop 和 Terminal 的可信 Auto Job 优先使用不需要通用进程的执行路径。第一阶段复用双平台 Rust Files 的目录句柄、路径保护和排他发布。将可完整表达的文本创建编译为单目标操作，审批与派发绑定相同计划。拒绝表达式、设备、目录穿越和覆盖。执行失败或结果未知不重跑。验证真实文件内容、目标竞争、取消、越权和交互记录。

第二阶段保留各自进程后端。Windows 通用脚本需要原生隔离证明，涵盖工作区外读取、密钥、回环和公网、子进程、异常退出和清理。未获得原生证据前不扩大解释器权限。macOS 保留现有进程隔离和副本写回。以相同业务任务的成功和打断次数判断体验差距。

### 当前实施状态

- [Rust 文本创建](../../packages/agent/native/files/src/sandbox.rs)和[共享 Job](../../packages/agent/src/permissions/text-sandbox.ts)已接入。macOS 端验证了真实文件及 workspace_text 执行记录。PowerShell 5.1 和 7 的 UTF-8 输出分别验证，现有文件、取消、受保护路径和创建竞争不会被当成成功。
- [Windows 候选后端](../../native/windows-sandbox-runner/src/appcontainer_profile.rs)已绑定临时许可与配置身份的生命周期，增加权限撤销、配置删除、进程树清空、工作目录正向读写、外部目录拒绝和回环连接负向探测。Files 和 Runner 均通过 x86_64-pc-windows-msvc 的 cargo check，Runner 测试也通过 Windows GNU 目标检查。当前机器为 macOS，不能据此启用 Windows 通用脚本的无人值守执行。
- macOS 本机 Rust 测试 6 项通过。Service、权限及 Windows 场景组合回归 199 项通过，15 项跳过。平台探测采用当前用户配置格式，启动时固定选择 Shell 与读写工具，不依赖运行中修改配置。

## 14. Shell 默认无权限参数，特殊需求显式声明

客户端选择的模式和有效授权决定上限。Desktop、Terminal 的 exec_command 默认只需 cmd。省略权限时保持工作区、离线请求，不推断联网或外部写入。不能通过重试扩大原授权。

1. 将旧平铺参数、历史 Job 和新的可选 access 规范化。拒绝混用，保留旧记录及参数校验。工具和 Job 的摘要、父子关联和运行计划共同绑定具体需求。
2. 按第十六节统一公布请求字段，宿主只执行能够强制限制的请求。普通文件执行、查询、项目副本沿用既有隔离。网络需求和单独文件发布不能隐式相互授权。GUI 保留应用授权。
3. 复用 Rust 文件句柄与隔离进程后端。公共网络经代理，本机网络单独限制，额外目标只授予最小范围。无对应后端时不转换为更宽的通用请求。
4. Windows 仅在原生证据满足时开放同等进程能力。继续使用第十三节隔离验证。
5. 失败保留真实效果和清理记录，不自动重放。仅在证明未派发或具有幂等保证后讨论恢复。
6. 新公开 schema 隐藏兼容参数，模型说明与用户手册按实际支持范围同步。保持工具和协议版本不变。
7. 分别核对模型调用、权限决策、授权变化、实际文件与网络效果、恢复和旧输入回归。不能用少弹卡替代成功率。

### 本轮落地及验收边界

已实现统一解析、宿主审核、参数投影和卡片展示。默认入口仅需 cmd，旧平铺参数只保留解码。macOS 支持新建路径、本机出站连接和公共 HTTPS 代理。Windows 原生进程仅支持 internet 联网申请。GUI 单独填写应用名，真实桌面权限仍需授权。

macOS 曾在允许本机绑定时观察到通配地址监听，因此 localhost 收窄到仅连接。三种模式实测回环连接成功、通配监听和同级未授权写入失败。额外路径与回环组合在 Auto 和请求批准模式各产生一张卡，Full 无卡。确认前文件不存在，确认后只创建指定外部目标。Full 显式选择 public 时无法直连本机。Desktop 和 TUI 组件测试分别核对了真实策略字段与伪造输入的区分。

通用 Windows 进程的精细授权、自动启动本机服务器、跨平台能力不足恢复和整体打断率仍未验收。未启用自动扩大权限或重放。

## 15. 受管开发预览和启动前恢复

Desktop 和 Terminal 统一经 Shell Job 请求静态构建目录预览。限定 preview 网络申请和封闭命令，不赋予解释器监听权限。Rust 校验可服务目标，原生文件句柄读取，宿主只绑定 IPv4 回环端口。返回实际地址后可以续读、取消。默认端口不可用时只在尚未开始监听时尝试一次系统分配端口。精确端口、凭据、执行中失败、取消和结果未知不得放宽或重放。验证跨平台静态资源、链接与越界、请求来源、端口冲突、取消和释放。一般动态构建服务器仍需独立进程隔离证据。

### 本轮结果

macOS 的真实 Service 预览通过启动、刷新、拒绝隐藏资源、取消和释放端口验证。一次任务仅有一个 Job，无审批交互。真实端口占用验证了固定端口失败与默认端口替换，EACCES、取消和未知错误用受控事件验证。隔离 Python 用例实际向五个私有缓存目录写入。静态预览仅支持有 index.html 的固定目录和受支持的相对资源路径，不能代替 Vite、API 服务或热更新。

Service 和原生 Job 组 88 项通过、4 项 Windows 专用测试跳过。权限及 Shell 组 231 项通过、11 项跳过，另有原生 Files 8 项通过。Windows Runner 通过 MSVC 与 GNU 目标检查，Files 通过 MSVC 目标检查。已将 AppContainer、静态预览和 Windows Shell 场景接入既有平台工作流，后续 Windows 运行证据见第十六节。不能据此开放任意项目进程或推定真实任务打断率。

## 16. 统一 Shell 能力与受管脚本

两个平台向模型发布相同的可选 access 对象。普通请求只需 cmd。read_paths 和 write_paths 描述明确目标，network 使用 local、public、internet，service 选择静态预览或动态开发。旧 localhost 与 preview 只供兼容解析。GUI 仍受实际宿主能力与独立同意约束。

首先将平台分派移到 Rust，宿主绑定执行计划与资源身份。其次用原生文件句柄为离线 JavaScript 准备指定输入和单一新输出，QuickJS WebAssembly 只接收数据，不注入 Node、环境变量、宿主网络或进程接口。动态开发服务复用受管回环监听器，每次请求用新实例处理 API，刷新重新读取处理器。普通原生进程继续使用各平台强制隔离。没有等价能力则拒绝，不扩大上限。最后在两端运行同一组真实任务并分别记录成功、交互、取消和隔离证据。通用原生解释器需独立核实，不能由受管脚本测试替代。

### 实施结果和证据范围

1. 参数与授权。逐项对比 macOS 和 Windows 向模型发布的三个 Shell 工具的 schema。普通执行只要求 cmd，兼容入口保留原字段。声明的 service 与命令必须一致，不能混合额外文件和网络申请。脚本绑定根目录和输入身份，调度前变化会阻止原任务。
2. 执行。Rust 选择执行路径和校验文件、预览资源及端口范围。宿主负责监听、生命周期和调用已固定摘要的 WASM，脚本只能获取输入副本。创建冲突不覆盖，创建结果未确认时保留未知状态。静态预览和开发服务共用一次端口恢复，只有启动监听前才可更换未指定的端口。
3. 原生验证。[同一提交的双平台记录](https://github.com/ferqx/kite-code/actions/runs/51227136202)中，Windows 2025 和 macOS 15 均通过了七个共同用例，包括隔离、超时、取消、独占输出、动态处理器更新、固定端口冲突及停止。Windows 另通过 AppContainer 身份、后代、拒绝和清理探测。该轮后续完整会话检查失败，修复后的结果见下。七项共同测试直接调用执行层，不能用来推断日常会话的免确认率。
4. Auto 会话。macOS 本机用实际运行时执行指定输入到新输出、启动动态服务并取回响应后终止，每项只产生一个 Job 和零次交互。Windows 的 PowerShell 和 Git Bash 另走完整会话，核对普通读取、文本写入、脚本、服务和拒绝后的效果。一般项目解释器、Vite 或 Next 服务仍需各自的进程隔离与网络证据，不能把受管 JavaScript 的结果外推到它们。

### Windows 原生会话复验

[Windows 2025 实跑记录](https://github.com/ferqx/kite-code/actions/runs/51231759761/job/158246617198)对应提交 `79399b00f`。AppContainer 的五项测试通过，子进程探针由父测试单独启动。七项脚本与回环用例、四项 Windows Shell 用例和十三项 Rust Files 测试均通过。

- 在 [PowerShell 和 Git Bash 完整会话](../../apps/service/test/isolated/windows-shell-auto.test.ts)中，每个后端均执行七次查询、一次文本创建、一次重复查询、一次离线脚本转换，并启动和终止一次动态服务。每个后端的这十一项操作全部完成，零审批卡。复合查询包含用户截图中的项目检查模式，数据来自测试仓库。
- 每个后端还分别提交四个未受管的原生脚本，四次都要求确认。一次允许后产生预期文件，三次拒绝均无文件。PowerShell 的请求批准模式另验允许、拒绝和取消。以上是固定用例结果，不能据此估算用户日常打断率。
- Runner 的默认变量数与临时文件所有者会影响准入。默认 Service 在绑定前处理超限环境，执行层只接受可核实的临时目录。测试显式使用真实 Profile 协调路径和测试用户拥有的 Git 元数据，保留 Git 所有权检查。调度之前无法建立临时目录时不再把任务标成已有进程且停止未知。
- 同轮后续 Files 工具与搬迁验证有 49 项失败，包含 file_path_invalid 和 workspace_identity_unavailable，不能宣称整个平台通过。macOS 本机 Shell、受管脚本、真实权限与受限进程回归共 109 项通过。两端原生进程的精细网络限制、外部路径和通用项目解释器仍有差距。

## 17. Windows 原生隔离与跨平台能力补齐

客户端共享 Service 的 Shell 入口，作用范围是受信工作区中的 Auto 任务。原生执行层的证据按实际工作流步骤区分。

1. Files。复现 Windows 2025 的路径、所有权和工作区身份问题。测试使用规范临时根与用户拥有的文件，继续执行原 52 个场景。不得降级生产检查、忽略硬链接或把无法验证的文件视作可用。
2. 原生脚本。保留原来的隔离 JavaScript 入口。对明确选择的原生运行时，宿主固定解释器和脚本身份，只把允许的数据交给一次性私有目录。Windows 从 Rust 创建独立离线 AppContainer，在恢复进程之前核对 SID、能力和 Job。macOS 使用受限 Seatbelt。无受限路径就拒绝。取消、异常、清理失败分别保留证据，未确认停止不能发布结果。
3. 开发服务。宿主负责回环端口和 URL，应用在隔离进程里执行。只转发授权请求，不开放通配监听或为监听授予一般出站能力。核对真实框架入口、异常、重新载入、取消以及子进程清理。
4. 精细权限。窄范围网络和文件操作优先经宿主代理。外部文件按单个目标绑定授权，区分只读与排他新建。网络区分本机与公网，约束实际连接地址和重定向。不能以用户确认扩大为直接访问整个目录、局域网或任意公网。
5. 在 Windows Actions 与 macOS 上核对相同正负用例。分别统计完成、用户交互、拒绝、取消和未确认结果。完整平台资格沿用原门禁。

### 实施与验证

- [Windows 2025 首次恢复 52 项 Files](https://github.com/ferqx/kite-code/actions/runs/51237579513/job/158265889925)。原失败集中在临时路径、提升用户创建文件时的所有者及 SQLite 伴随文件。测试通过规范根、用户持有的输入和隔离数据库验证，未降低生产身份要求。[后续 80 项适用契约](https://github.com/ferqx/kite-code/actions/runs/51240920128/job/158276894814)通过，另有 98 项按平台跳过。
- 原生入口支持 `kite run task.cjs`，或带精确文件声明的 `node task.js` 和 `node task.cjs`。QuickJS 继续处理 `kite run task.js`。宿主经标准输入交付代码和数据，脚本无法借代理向外申请追加权限。双方都要求系统安装可信 Node。
- `node server.js` 搭配 `access.service` 的 dev 值可处理宿主网址下的 GET 与 HEAD。`kite dev dist --node` 处理静态目录及 api/ JSON。常驻 Node 使用原生 HTTP 解析器及双工流，宿主消费响应体并筛选类型和状态，丢弃来宾设置的 Cookie。源文件改变时先等待旧进程停止。宿主负责绑定回环地址和取消。
- 两个平台都可用单次 GET 访问已授权的回环或公网 HTTPS 目标。外部文件按准确路径和父目录绑定，排他发布一个文本结果。这些能力不等于给通用 Shell 开放路径、监听或网络。依赖项目模块、任意解释器、WebSocket 与框架热更新不属于已验证的单文件入口。

### 原生回归记录

[同一版本两端对照](https://github.com/ferqx/kite-code/actions/runs/51242942377)的 macOS 15 通过 47 项 Files 和 19 项沙箱与网络测试，Windows 2025 通过 52 项 Files 和 14 项适用沙箱与网络测试。差异含 5 项 macOS 专用 Service 测试，Windows 另行运行 PowerShell、Git Bash 完整会话。两端均跑了真实 Node、管道请求、离线限制、输出超限、取消、外部目标竞争与回环拒绝。

[追加清理验证的 Windows 记录](https://github.com/ferqx/kite-code/actions/runs/51243622053/job/158285770361)中，52 项 Files、15 项适用沙箱与网络、4 项 Windows Shell、14 项 Rust Files、5 项 AppContainer 和 80 项适用公共契约均通过。服务连续三次启动、请求、关闭，旧实例不再接收调用。之前一次关闭返回清理未知，现保留明确的进程退出与 Job 清空双重检查，不在未知状态重放脚本。

每种 Windows Shell 的 12 项受管日常任务均未生成审批卡，包括查询、文本创建、两种离线脚本、服务启动与终止。另有 6 项需要人答。四项未受管脚本允许一次、拒绝三次，另两项分别只授权一个外部输入输出组合和一个回环 GET。无审批模型调用。这是固定场景统计，不能外推日常打断率。

本机 macOS 公共契约 178 项通过。云端额外发现文档助手缺失与 Homebrew SQLite 身份不匹配，补齐构建后本机复验真实 PPTX 与搬迁两项通过。Windows 诊断构建在 SQLite 编译后仍返回 artifact_scope_denied，未生成正式资格报告。以上仅说明受管入口及已执行用例，不代表一般原生进程、完整框架或发布平台均已通过。

## 18. 项目执行与开发服务

桌面、终端与 Service 复用同一 Shell 请求。Auto 在受信工作区发起项目脚本或开发服务，安全路径匹配时直接执行。范围不足、入口改变和无法证明清理时分别返回失败，未知效果不得重放。

1. Windows 诊断构建按创建者身份生成候选。复验原始清单、搬迁与正式资格检查，不能用放宽 ACL 校验消除 artifact_scope_denied。
2. 通过原生 Files 读取明确的项目输入，固定项目和依赖内容。在 AppContainer 和 Seatbelt 中运行独立脚本及依赖，限制目录、环境和网络。验证依赖解析、越界读取、链接、取消和输出。
3. 通过宿主回环监听转交 Vite 和 Next.js 请求，区分可用的框架执行方式和仍需额外权限的行为。核对真实依赖、源码变化、并发请求和关闭。
4. 网络请求按目标和协议经宿主代理，执行时绑定解析结果；拒绝跳转和不匹配的权限。按原生工作流记录成功、交互、取消及恢复结果。

## 19. 简化 Shell 入口，宿主确定权限

本节取代前述向业务模型公开 access 的设计。桌面和终端共用 Service。新调用仅 cmd 必填，network 作为暂时保留的可选联网参数。workdir、background、wait_ms、输出限制和图形应用专用入口仍负责各自的执行语义。历史字段只用于兼容解码及内部封印。历史离线范围不得被推断为联网，恢复不得重放效果未知的命令。

1. 模型入口与内部协议分离。只发布顶层 network 和普通执行参数。旧命令的 access、filesystem 和旧网络值按已有授权上限解释。实测新旧请求、目录与不合法组合。
2. 文件意图从工作区、命令操作数、附件和已有授权中取得，区分读入、排他新建、已有文件修改与目录操作。只把明确需要的文件或受限项目副本交给解释器。保护目录、链接、越界、并发冲突与不明确目标仍由原生文件后端和既有授权规则处理。后台状态不参与文件扩权。
3. 标准后台开发命令解析工作区清单，识别明确的开发脚本并核验身份。宿主在原 Job 内管理回环地址，复用日志、续读与终止。无法匹配时不执行未审查的生命周期钩子。只有可证实属于同一任务的在用回环服务才可复用访问，不将任意 localhost 视为可信。
4. Rust 校验实际候选能力。两端验证普通脚本、依赖、开发服务和原始授权范围，分别记录审批打断、清理和失败。发布门禁保持独立。

### 本轮实现与验证

模型入口已改为顶层 network，文件和服务权限由宿主判定。普通后台脚本不自动监听。旧输入经兼容解码，任务取消、权限缩小或未知副作用不触发扩大权限的重试。受管服务通过后台 Shell 返回地址，端口冲突时只允许未指定端口的首次绑定改选空闲端口。脚本和代理均不得直接取得对方的权限。

同一提交 c1334e90e 的[Windows 2025](https://github.com/ferqx/kite-code/actions/runs/51262906880/job/158349026104) 和 [macOS 15](https://github.com/ferqx/kite-code/actions/runs/51262906880/job/158349026704) 均通过六项项目测试。包含普通 ESM 和依赖加载、隐藏配置隔离、硬链接拒绝、Vite 与 Next.js Pages 的 GET、HEAD、源码刷新、POST 拒绝和取消后地址失效。Windows 两个框架的整项测试各约 49 秒，macOS 约 9 秒和 8 秒，含夹具复制和重建。这里的通过只覆盖[手册所列能力](../handbook/features/tools-and-approvals.md)，不含完整框架 CLI、任意插件、App Router、WebSocket 热更新和链接式依赖安装。

[19c853844 的 Windows 会话](https://github.com/ferqx/kite-code/actions/runs/51263290518/job/158350269780)中，PowerShell 和 Git Bash 各有 21 个 Shell Job。每组 15 个免交互任务中，14 个成功，1 个常驻服务按要求取消。六次预期交互覆盖四次普通受限执行无法接管的脚本、一次外部文件读写和一次非本任务服务访问，三次拒绝保持无副作用。直接 GET 和脚本 --get 读取本任务服务均未增加交互。该样本专门包含边界拒绝，不能用来估计用户日常审批率。Files 的 52 项 Windows 测试均通过。以上证据与搬迁诊断、正式发布资格分开判定。

### 同提交原生验收

实现提交 4d7c300c8 的 [Windows 2025 原生作业](https://github.com/ferqx/kite-code/actions/runs/51270135080/job/158372695101)和 [macOS 15 原生作业](https://github.com/ferqx/kite-code/actions/runs/51270135080/job/158381192822) 均通过诊断。macOS 首次在队列中取消，单独重跑后完成。两端均核验原候选与搬迁副本、受保护资产、两个独立共享锁、最后持有者退出前后独占锁的冲突和取得、一个真实 Shell Job、停止、冷读、无重放与清理。Windows 读回的 Job 还须具备只读隔离。原 artifact_scope_denied 和搬迁后的 terminal_bundle_unavailable 均未复现。

| 实测项 | Windows 2025 | macOS 15 |
| --- | --- | --- |
| Files | 52 通过 | 47 通过，5 跳过 |
| 原生 Auto 与回环 | 17 通过，9 跳过 | 26 通过 |
| 独立 Windows Shell 会话 | 4 通过，PowerShell 与 Git Bash 保持上述交互次数 | 不适用 |
| 公共边界 | 80 通过，98 跳过 | 178 通过 |
| 项目与框架 | 6 通过 | 6 通过 |
| Rust Files | 14 通过 | 10 通过 |

本次 Vite 与 Next.js 完整场景在 Windows 分别约 62 秒和 63 秒，macOS 分别约 7 秒和 7 秒。不可据此认定两端延迟一致。跳过项不计通过。两端手动正式资格检查都返回 default_effectful_platform_not_qualified，工作流整体未通过。诊断不授予正式发布资格，不扩大通用脚本的网络、文件或进程权限。

## 20. 开发服务与项目运行时

桌面与终端的后台 Shell 继续共用同一 Job、权限摘要和原生隔离。首屏等待真实服务就绪，后续源码变化按实例串行应用，取消时停止更新并回收监听器和来宾。失败保持原有网络、进程和文件上限，不自动重放未知操作。

1. 用同一项目拆分首次启动、框架加载、响应、修改后更新与清理耗时。Windows 项目管道减少分段等待，普通命令保持原设置。仅在同一活动实例内复用依赖，不跨任务共享文件或权限。
2. pnpm 包入口按项目内虚拟存储布局核验，将依赖边转为普通文件副本。拒绝越界、重解析跳转、保护目录、冲突和预算溢出。验证直接、传递、作用域依赖和非法目标。
3. 在受限实例内推进框架开发服务与热更新。保留原地址前缀和回环限制。分别验证文件变化、模块替换、页面刷新、连接断开及关闭。完整开发服务器必须另证构建子进程、构建缓存、路由和真实客户端协议。
4. 为脚本增加受控请求通道。网络准入、目标解析与连接留在宿主，拒绝未授权地址、重定向与超限。网络失败不能转成通用联网。两端运行相同功能夹具，分别记录可用范围、性能、取消和失败。

### 原生验证与适用范围（2026-12-23）

代码 886a2b50a 的 [Windows 2025 x64](https://github.com/ferqx/kite-code/actions/runs/51289347605/job/158436313203) 和 [macOS 15 arm64](https://github.com/ferqx/kite-code/actions/runs/51289347605/job/158436312878) 均通过诊断。每端 12 项项目测试通过，另一个浏览器用例在独立步骤实际运行并通过。Files 分别通过 52 项和 47 项（macOS 跳过 5 项），Rust Files 分别通过 15 项和 10 项。两端均确认停止进程树、冷读无重放与清理完成。Windows PowerShell 和 Git Bash 各记录 6 次预设交互，不能换算成真实用户的审批率。

| 同一工作流单次测量（毫秒） | Windows | macOS |
| --- | ---: | ---: |
| Vite 受管地址就绪 | 6450 | 2665 |
| Next.js Pages 受管地址就绪 | 6606 | 2250 |
| Vite 模块读取与刷新 | 784 | 792 |
| Pages 模块读取与刷新 | 740 | 808 |
| Chrome 中 Vite 修改到状态保持 | 806 | 194 |
| Chrome 中 Next.js App Router 修改到状态保持 | 788 | 804 |

[引入实例复用前的 Windows 运行](https://github.com/ferqx/kite-code/actions/runs/51275638404/job/158390716071)中，两款框架就绪各需 19103 和 19474 毫秒，读取与刷新各需 20458 和 21012 毫秒。宿主机负载和夹具有变化，以上仅作同类任务对照。地址就绪不含浏览器首屏，Pages 数据不能代表 App Router。Chrome 在 pnpm 项目中点击按钮后改动源码，检查更新帧、原文档和计数保留、Next 增量脚本成功加载及取消后监听关闭。Windows 依赖捕获、冷启动和部分浏览器更新仍慢于 macOS。

适用范围为项目内 pnpm 包目录链接与普通文件副本、受管 Vite 中间件、Next.js 15 原生开发编译和受限 Pages 回退，以及 Node 项目与 Python 单文件按声明地址进行的只读文本请求。外部存储、硬链接、任意构建子进程、Server Actions、通用套接字和任意 HTTP 写请求均未放开。两端工作流最终正式资格步骤仍报 default_effectful_platform_not_qualified，整体未通过，诊断结果不改变发布资格。

## 21. Windows 10 22H2 最低基线与依赖快照

适用于桌面与终端 Auto 在可信工作区启动项目脚本、后台开发服务、修改源码和取消任务。最低 Windows 10 22H2 x64（19045），Win11 专有能力只能作为可选加速。系统过旧、版本未知、原生隔离缺失时停止，不能改成宿主直接执行或转给审批模型。普通任务沿用原 Shell 参数与 Job 事件。就绪前不得提前发布地址，等待时可取消，读取失败丢弃未完成快照，不重放脚本。

1. Rust 入口锁定并测试最低版本，Actions 区分桌面产品、构建号和服务器。Win10 19045、Win11 和 macOS 运行相同项目、真实浏览器、隔离和取消场景，另测 Windows 双 Shell。Windows Server 2022（20348）和 2025（26100）与 macOS 15 构成持续原生矩阵。较早的服务器镜像用于发现对新 API 的依赖，两者只提供服务器回归证据。桌面任务只从受信任分支手动调度到独立、可丢弃的专用环境，不给外部 PR 使用。
2. Files 在单次捕获中沿目录树保留有界句柄，按需退栈；仍按句柄检查身份、所有者、链接数、保护路径和读取前后状态。pnpm 的物理依赖在本次捕获内去重，逻辑路径、版本、循环与预算各自检查，下一次捕获重新授权和读取。
3. 减少拷贝和传输中的中间分配，保持每个来宾有独立的只读视图和私有编译缓存。按任务冻结依赖，源码小改动复用实例；不得跨任务保留可读文件、打开的句柄或来宾进程。
4. 对照第 20 节测量首次捕获、传输和启动、刷新、浏览器状态保持，分别记录权限交互、失败和回收。桌面系统缺失时保留未验证结论，独立正式资格门禁不变。

同机对照在真实冷启动与取消之后执行。读取同一份 Next.js 客户端目录，按普通、快照、快照、普通交叉执行，比较路径和内容摘要，并报告每种方式的两次平均时间。对照只衡量读取路径，不代表整个服务的加速比。

### 三平台复验

[首次纳入 Server 2022](https://github.com/ferqx/kite-code/actions/runs/51301006447/job/158475784962)发现 4 项新建目录后文件发布失败。新目录与既有目录统一用遍历句柄，保留不共享删除、句柄相对发布及私有权限。完整 Rust 测试还发现中断后根授权可能未传播到后代。仅在未完成的恢复中撤下残留的本工作区能力授权并重新传播，仍使用原 SID，两个阶段都可取消。

提交 6023586ee 的 [Server 2022](https://github.com/ferqx/kite-code/actions/runs/51304157415/job/158486500784) 与 [Server 2025](https://github.com/ferqx/kite-code/actions/runs/51304157415/job/158486500148) 分别报告产品类型 3、构建 20348 和 26100。两端各通过 52 项 Files、16 项 Rust Files、44 项启动器库测试和 5 项启动器主程序测试，含最低版本、ACL 中断恢复及嵌套发布。双 Shell 派发 4 项通过，PowerShell 与 Git Bash 各 6 次预设交互。两端 pnpm 在一次捕获中分别复用 217 个文件、8,459,730 字节。

[前一轮](https://github.com/ferqx/kite-code/actions/runs/51302400781)同机对照从 152 降至 119 毫秒、从 222.5 降至 172 毫秒。该轮 Server 2022 的 Vite 与 Pages 就绪分别 5715、5488 毫秒，Server 2025 分别 7782、7853 毫秒。两轮之间仅调整 macOS 实际文档用例的测试等待时间。不同宿主负载下冷启动有波动，不可从单轮推导固定降幅。

桌面验收仍缺少 Windows 10 22H2 与 Windows 11 的实际运行。仓库未注册自托管 Runner，按本轮确认范围保留未验证状态。手动桌面工作流仅面向默认分支和独立环境，未在个人设备上安装 Runner。

[同一提交的 macOS 15 重跑](https://github.com/ferqx/kite-code/actions/runs/51304157415/job/158496697461)报告 arm64、Darwin 24.6.0。首次排队未分配主机，未计入测试。47 项 Files 通过、5 项跳过，10 项 Rust Files、28 项原生 Auto 和 178 项公共边界通过。真实 PPTX 用例在 6.92 秒内完成，确认无审批模型调用、无人工交互、拒绝覆盖已有文件。四个真实 Job 的测试等待改为 25 秒，保留 30 秒用例上限，产品超时未修改。

| 6023586ee 实测（毫秒） | Server 2022 | Server 2025 | macOS 15 |
| --- | ---: | ---: | ---: |
| 174 文件普通读取 → 快照读取 | 164.5 → 124.5 | 144.5 → 103 | 37.5 → 24.5 |
| pnpm 完整快照 | 4925 | 4202 | 7833 |
| Vite 捕获 / 传输及启动 / 就绪 | 4056 / 2125 / 6182 | 3374 / 2036 / 5410 | 784 / 1536 / 2320 |
| Next.js Pages 捕获 / 传输及启动 / 就绪 | 4233 / 1874 / 6108 | 3400 / 2147 / 5547 | 956 / 1353 / 2310 |
| Vite / Pages 模块读取与刷新 | 904 / 851 | 898 / 826 | 731 / 801 |
| Chrome Vite / App Router 热更新 | 307 / 799 | 788 / 834 | 303 / 805 |

就绪计时不含浏览器加载，pnpm 与 npm 框架启动是独立场景。macOS 的 pnpm 捕获在[较早作业](https://github.com/ferqx/kite-code/actions/runs/51301006447/job/158475785102)为 2032 毫秒，本次为 7833 毫秒，不能据此推断稳定的系统性能排序。Windows 普通 npm 依赖捕获仍是主要差距。三端 13 项项目测试与独立 Chrome 步骤均通过，确认点击状态保留、取消后监听关闭、进程树停止、清理成功及无重放。三端诊断通过，正式资格检查均返回 default_effectful_platform_not_qualified，工作流整体未通过，未扩大正式支持范围。

## 22. 大项目的冷启动与同目录原生批读

桌面和终端 Auto 首次运行项目脚本和受管框架服务时，Windows 逐文件多次跨 Node-API，并逐文件从卷根重复验证同一条目录链。以第 21 节相同的 npm、pnpm、Chrome 任务为基线。目标是缩短首次就绪和启动期间等待，不扩大读权限、监听权限或文件预算，不跨任务留存文件，不用后台预热抢跑用户代码。

1. Windows Files 在同一 Owner 内对不可删除共享的目录链做有界批读。批次前后核实根、每级目录身份、所有者和变化时间。叶子仍按句柄核实最终路径、卷、所有者、单链接、类型、大小和读取前后状态。单批最多 32 个条目，累计达到 1 MiB 即结束当前批，单文件仍限 12 MiB。任何异常丢弃结果，关闭不确定时保留原句柄责任。批间检查取消并让出事件循环。只允许缺少批读方法的同 ABI 旧组件沿用原严格读取。
2. 只对确有收益的路径减少物化和传输开销。稳定数据帧长度、独立来宾副本、启动前摘要、完整输入确认及清理约束。Windows 10 22H2（19045）仍为最低基线。不得依赖更新系统的 API 或将服务提前标为就绪。
3. 三台托管机以相同文件对照内容、重复读取和耗时，检查异常、取消、权限交互、进程回收与真实热更新。Windows Server 2022/2025 与 macOS 15 的原生结果分开记录，Windows 10/11 桌面结论仍等专用环境。

### 优先级调整：依赖复用与源码分离

第 21 节的单次捕获限制继续适用于句柄、可写目录、业务进程及授权。按本轮确认范围，允许在同一宿主进程内复用经过重新验证的只读依赖数据。先按受管入口、源码引用、包清单和 pnpm 物理链接确定需求，无法确定时恢复完整受限捕获。冷启动仍使用批读。每次新 Job 都独立核对工作区身份、会话、执行器、当前权限和保护路径；依赖新增、删除、替换或内容变化时按本次范围重建，拒绝把旧授权或可写目录带给新来宾。运行中源码变化与重启分开测量，源码小改动只同步实际变化，不重放失败命令。

验证使用真实 npm、pnpm 项目。分别记录首次、原样重启、仅修改业务源码及依赖变更后的文件数、字节数、就绪耗时。对照浏览器刷新、拒绝路径、权限变化、并发与取消。诊断计数只在测试输出，不在客户端增加状态。

### 资源访问层与可行性验证

把受保护的 Files 输入、不可变依赖数据、虚拟路径和来宾生命周期分开。先建立有界、按当前凭据复核的内容存储。解析和缓存仅决定读取顺序或选择子集，不能新增路径权限。业务源码独立处理；只改已加载模块时不推送依赖。仅在启动前选择已验证的兼容路径，不为探测重放业务代码。

- [Node VFS](https://nodejs.org/api/vfs.html) 与 [ZipFile](https://nodejs.org/api/zlib.html) 使用独立固定摘要的 Node 26.15.1 测试，不替换默认 Node。以 OS 沙箱隔离进程，验证挂载只读磁盘包、CJS、ESM、动态导入、原生扩展和热更新，记录真实读取与未读取内容。挂载本身没有隔离权限。原生映射、框架解析、HMR 或版本不满足时保留受限物理视图。
- [MXC](https://github.com/microsoft/mxc/blob/main/docs/backends/process-container/os-version-support.md) 的 process-container 只在满足对应构建和补丁要求的 Windows 11 桌面验证；不用于 Windows 10、Server 或 macOS。
- [ProjFS](https://learn.microsoft.com/en-us/windows/win32/projfs/enabling-windows-projected-file-system) 先只读探测可选组件状态与提供程序入口。没有组件不自动启用、不提升权限或要求重启。提供程序、越界拒绝、挂载回收和原生扩展验证未通过前不切换默认路径。

分卷增量验收采用真实临时 pnpm 项目，分别检查冷启动、原样重启、修改页面、修改等长依赖。统计依赖目录遍历条目、从原项目读取的普通文件及字节、快照命中、分卷重建、进入来宾的压缩文件及字节和就绪时间。另测并发、取消中断、同一来宾的 JavaScript 与 TSX 更新。依赖清单扫描和转交分卷副本依然存在，不能把缓存命中计为零传输。

Windows 冷启动另核对解释器固定成本。仅将执行文件的流式 SHA-256 交给系统 CNG，不省略或复用原件和副本的核验。比较前后相同任务的传输与启动总耗时，系统实现单测覆盖空输入、跨 64 KiB 边界与读取中断。

### 通用资源层优先级

两代 Server 的普通 Pages 重启只省下内容读取，仍遍历 5665 条并复制 4839 个文件（102955488 字节）。以此定位公共瓶颈，后续不增加框架适配。Node VFS 保持可选，暂缓完整自研 VFS。
1. 首先在 Rust Files 按本次持有的目录句柄复核索引，同一捕获只分页已列出的结果。跨任务仅限同权限、同工作区、同进程的短期私有索引。目录指纹不能证明叶子没变，每次仍重新核对文件和链接。失败或取消不提交索引。
2. 独立测量不依赖框架的脚本，覆盖大目录、原样重启、仅改源码、改依赖、增删文件、权限收窄和取消。分开报告实际枚举量、复用条目、读取、传输、落盘与执行耗时。
3. 继续在 Rust 管理受限物化和不可变内容，只有能验证当前授权、内容和完整回收时才减少副本。不同任务不共享可写状态。Windows 10 22H2 无可选组件时保留受限路径，原有框架仅用于回归。

### 原生测量（9c061b607）

[Server 2022](https://github.com/ferqx/kite-code/actions/runs/51319478720/job/158538747277)、[Server 2025](https://github.com/ferqx/kite-code/actions/runs/51319478720/job/158538747840)、[macOS 15](https://github.com/ferqx/kite-code/actions/runs/51319478720/job/158553366098)。同一行按冷启动、原样重启、只改源码再启动、等长依赖变更再启动排列，单位 ms。前两列使用 npm 物理视图，第三列为独立 pnpm 项目和固定 Node 26.15.1，不能直接用两种 Pages 的差值推断 VFS 收益。Chrome 另测 pnpm Vite React 和 Next App Router，点击后编辑源码并验证页面保留状态。

| 环境 | Vite | Next Pages | VFS Pages | Chrome 热更新 Vite / Next |
| --- | --- | --- | --- | --- |
| Server 2022 | 1467 / 1361 / 1302 / 1396 | 3733 / 3766 / 3507 / 3517 | 5128 / 4437 / 4627 / 4640 | 300 / 826 |
| Server 2025 | 1635 / 1224 / 1325 / 1230 | 4315 / 4471 / 3766 / 3523 | 4261 / 3796 / 3804 / 3767 | 787 / 810 |
| macOS 15 | 322 / 340 / 392 / 357 | 2284 / 1834 / 2329 / 9737 | 3788 / 2532 / 2827 / 2672 | 296 / 800 |

两代 Server 同内容 174 文件普通读取与批读分别为 165 / 56.5、187 / 63.5 ms。Vite 冷捕获和传输至就绪分别为 232 + 1234、241 + 1394 ms，Pages 为 2085 + 1648、2133 + 2182 ms。与第 21 节相比，Vite 首次就绪从 6182、5410 ms 降至 1467、1635 ms，Pages 从 6108、5547 ms 降至 3733、4315 ms。[切换 CNG 前](https://github.com/ferqx/kite-code/actions/runs/51316164510)对应传输至就绪为 Vite 1356、1375 和 Pages 1582、1923 ms。托管机器负载不同，单次数据不能证明 CNG 一定提速。

依赖计数只含依赖，不含解释器与业务源码。每格为文件数 / 字节数。本版扫描列计逻辑遍历条目，未计分页产生的重复枚举。重启与仅改源码的读取量相同。成功启动仍需向每个新来宾传输并落盘最后一列的独立副本。

| 环境与视图 | 扫描 | 冷读 | 重启或改源码 | 改依赖 | 每轮复制 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 两代 Server Vite | 347 | 264 / 37889603 | 2 / 4992000 | 3 / 4993248 | 264 / 37889603 |
| 两代 Server Pages | 5665 | 4839 / 102955488 | 0 / 0 | 1 / 1248 | 4839 / 102955488 |
| 两代 Server VFS Pages | 10201 | 4844 / 102969297 | 0 / 0 | 1 / 22 | 10 / 33784029 |
| macOS Vite | 349 | 264 / 34864860 | 1 / 1963872 | 2 / 1965120 | 264 / 34864860 |
| macOS Pages | 5671 | 4841 / 102956315 | 0 / 0 | 1 / 1248 | 4841 / 102956315 |
| macOS VFS Pages | 10222 | 4846 / 102970124 | 0 / 0 | 1 / 22 | 10 / 33785155 |

Windows Vite 保留两个原生文件重读。VFS Pages 的 10 个分卷按顺序复用 0、10、10、9 个。Windows 分卷准备耗时分别为 539 / 117 / 118 / 150 和 403 / 93 / 90 / 112 ms。减少了物化文件数和传输字节，但没有消除清单遍历、摘要复核和分卷复制。独立按需加载样例中 514 个文件仅打开两个。已测只读拒写、并发与取消、JS 和 TSX 更新以及不支持的原生扩展回退。未证明完整 App Router 和 SWC 可在纯 VFS 下工作。

macOS 首次排队取消，随后[外部硬链接读取失败](https://github.com/ferqx/kite-code/actions/runs/51319478720/job/158548624182)。本机单测连续 50 次通过，同一提交重跑 Files 47 通过、6 跳过，未查明首次失败原因。真实 Auto PPTX 生成和交付通过。改依赖的 Pages 耗时 9737 ms，保留该单次慢样本。
两代 Server 的 Files 53 项通过，Shell 边界夹具每台 23 次签发含 6 次预设回答（含主动拒绝），不能当作普通用户审批率。诊断检查包含清理、进程树退出、只读与无重放。两台已启用 ProjFS 的主机均通过单文件读取触发填充、拒绝未知文件和卸载，尚未验证 AppContainer 内完整项目投影。未在 Server 启用 MXC。无 Windows 10 22H2 或 Windows 11 桌面 Runner，19045 仍是最低兼容目标。三平台诊断通过，手动正式资格步骤均返回 default_effectful_platform_not_qualified，整个工作流未通过。

### 通用脚本传输与物化

目录索引与传输选择分开验证。使用无框架、无构建器的离线脚本，包内 411 个文件，仅直接使用一个模块。受限捕获后从入口解析静态引用，保留清单和可达项，无法确认时维持原受限副本。静态筛选仅优化物化阶段，不降低冷读取量。对比同一原生执行器、同样的返回内容、依赖变更后真实输出、权限收窄与取消。传输及落盘统计为成功完成的依赖载荷，排除管道头、业务源码与解释器；macOS 直接写入，不存在 Windows 进程间管道。

### 通用资源实测（2b383453d → 71bfe5dc4）

表内为从捕获开始到脚本返回并关闭的耗时，单位 ms。顺序均为冷启动、原样重启、只改源码、等长修改依赖。每次启动都断言实际输出，后两轮分别观察到源码和依赖更新。两版来自不同托管机，未控制负载。

| 环境 | 仅目录索引 | 目录索引与静态筛选 | 新版捕获与选择 |
| --- | --- | --- | --- |
| Server 2022 | [520 / 492 / 506 / 492](https://github.com/ferqx/kite-code/actions/runs/51327519356/job/158566067712) | [680 / 640 / 656 / 666](https://github.com/ferqx/kite-code/actions/runs/51328280063/job/158568644648) | 47 / 36 / 36 / 37 |
| Server 2025 | [698 / 696 / 679 / 674](https://github.com/ferqx/kite-code/actions/runs/51327519356/job/158566067927) | [696 / 677 / 682 / 680](https://github.com/ferqx/kite-code/actions/runs/51328280063/job/158568644277) | 56 / 44 / 41 / 41 |
| macOS 15 | [235 / 174 / 168 / 178](https://github.com/ferqx/kite-code/actions/runs/51327519356/job/158576190331) | [139 / 166 / 154 / 136](https://github.com/ferqx/kite-code/actions/runs/51328280063/job/158568644595) | 31 / 44 / 56 / 30 |

三台新版的依赖实际重新枚举条目为 412 / 0 / 0 / 0，复用索引条目为 0 / 412 / 412 / 412。实际读取文件数为 411 / 0 / 0 / 1，字节数为 1679382 / 0 / 0 / 22。每轮从 411 个副本共 1679382 字节降为 1 个副本 22 字节。Windows 依赖管道载荷与落盘字节相同，macOS 只计落盘。计数来自成功完成的文件操作，未测物理磁盘块、系统缓存或写放大。新增和删除文件均使索引更新，收窄授权不复用原索引，取消不发布候选。Server 2022 的总耗时反而增加，不能据此认定端到端加速或与 macOS 持平。

原框架回归没有增加专用适配。新版两代 Server 和 macOS 的普通 Pages 原样重启分别复用 5665 / 5665 / 5671 个目录条目，重新枚举与内容读取均为零。两代 Server 仍分别复制 4839 个文件共 102955488 字节。三端 Pages 冷启动与重启分别为 3419 / 2879、3976 / 3865、3260 / 2061 ms。Vite 分别为 1417 / 1235、1236 / 1148、604 / 420 ms。Chrome 中两种热更新保留点击状态，分别用时 286 / 797、283 / 795、311 / 818 ms。

[新版三平台](https://github.com/ferqx/kite-code/actions/runs/51328280063)各通过项目用例 16 项、浏览器 1 项、VFS 4 项及原生诊断，进程回收和隔离检查通过。两代 Server 的 PowerShell 与 Git Bash 各 23 次签发、6 次预设回答，通用脚本计时直接调用受限执行器，不统计真实用户审批率。macOS 真实 Auto PPTX 用例通过。三台均仅正式资格步骤失败，原因仍为 default_effectful_platform_not_qualified。无 Windows 桌面证据。另在本地以相同构建资源逐文件隔离运行完整 Files，基线 da8804418 与新版同有 22 项失败，涉及历史审批断言、外部路径、文件回执、Artifact 和图片等。失败用例名称一致，完整套件未通过。

## 23. 依赖完整性与原生启动成本

适用桌面与终端 Auto 的离线项目和受管服务。正常脚本通过 require 别名加载已安装依赖时，应在第一次执行就获得正确输出。先从真实受限目录经捕获、物化、解释器和清理复现，再修复最早丢包点。无法确定加载方式时保留当前授权内的完整视图，不增加框架规则，不尝试模拟更多 JavaScript 语义，不因缺包重新执行业务。

1. 复测静态引用、间接引用和动态包名，记录进程结果与取消。以无框架脚本分段测量 Windows 宿主启动、帧传输、配置、ACL、运行时原件核验、复制、副本核验、来宾运行和退出清理。并行段分别计时，禁止简单相加。按同机对照决定优化方向。
2. 以 Rust 管理只读依赖的物化与复用。每次绑定当前授权和完整内容，新 Job 独立拥有业务文件、进程、配置和写入空间。优先验证不再跨管道重复传入依赖、不再重建整棵目录。授权变化、完整性未知、并发、取消、清理失败需要独立验证。未证明安全时保留独立副本。
3. windows-2022、windows-2025、macos-15 原生对照。区分重复读取、内容核验、传输、落盘和总耗时。保留 Win10 22H2 兼容与 Node VFS 可选，不自研完整 VFS。两代 Server 不能证明桌面兼容性。

### 只读目录独占复用

宿主为已绑定的普通依赖保留一个空闲槽，90 秒到期。以当前范围摘要及所有相对路径与内容的摘要匹配，禁止业务源码、可写缓存、解释器、配置文件和 SID 进入复用集合。Windows Rust 只接受固定格式随机标识，移入新工作区后独立验证每一项及总摘要，原句柄阻止文件写入和替换。稳定命中仍计入缓存完整性读取。只允许已确认关闭的实例归还，忙碌时走独立副本，缺失或污染时拒绝。目录转移不依赖符号链接、额外系统组件或持久化索引。

同样在 macOS 的受限目录内复核与独占转移。污染测试替换已保存的等长模块，当前调用应失败且不回放，后续独立调用才允许清洁重建。核对正常 CommonJS 导出不会强制捕获无关的包。

### Windows 固定成本与同机对照

首轮 Server 2025 原样重启的来宾进程创建 312 ms，解释器准备 139 ms，含原件与副本两次各约 54 ms 的 SHA-256 校验。分离项目依赖和解释器租约，普通单次脚本独占移动已撤权的 node.exe 至本次新建 bin，不移动上次的目录，不沿用旧身份。并行完整核对原始文件和副本，任一失败都在启动前停止。退出时唤醒取消监视线程后仍等待其结束。相同 Runner 交替执行独立复制、复用、复用、独立复制，校验相同结果并记录脚本内部耗时。运行时不提供测试开关。

### 50874bcd7 三平台结果

[Windows Server 2022](https://github.com/ferqx/kite-code/actions/runs/51340589447/job/158621075754)、[Windows Server 2025](https://github.com/ferqx/kite-code/actions/runs/51340589447/job/158621075080)、[macOS 15](https://github.com/ferqx/kite-code/actions/runs/51340589447/job/158621075538) 均从真实目录运行直接 require、别名和动态包名，确认输出 loaded。修复前，别名写法在本机真实 Seatbelt 中因缺包失败。初版回退还把普通 module.exports 当作间接加载，引起无关依赖进入视图，已收窄并通过原有框架和 VFS 回归。

下表为冷启动 / 原样重启 / 只改源码 / 改依赖，单位 ms。脚本含捕获到执行关闭，服务含捕获到就绪。仅报告本次样本，不能用不同托管机比较微小差异。

| 环境 | 静态脚本 | 动态别名脚本 | 大型 Pages 回归 |
| --- | --- | --- | --- |
| Server 2022 | 706 / 272 / 268 / 266 | 672 / 268 / 267 / 284 | 3729 / 3093 / 3059 / 4473 |
| Server 2025 | 842 / 362 / 357 / 351 | 819 / 375 / 335 / 360 | 4573 / 3376 / 3382 / 5506 |
| macOS 15 | 186 / 165 / 144 / 122 | 1007 / 134 / 141 / 142 | 2609 / 2264 / 2408 / 2434 |

- 动态脚本三端依赖重新枚举 162 / 0 / 0 / 0 条，原项目读取 161 / 0 / 0 / 1 个文件，712 / 0 / 0 / 22 字节。独立物化 161 / 0 / 0 / 161 个文件，712 / 0 / 0 / 712 字节。中间两轮逐项复核临时树 161 个文件。收窄授权只复制允许的 160 项，持有独占租约时其他调用使用独立副本。缓存污染中止调用，下一次独立执行重新捕获。Windows Rust 还验证硬链接和写入被拒绝。
- 大型普通依赖重启和只改源码时，原项目依赖重新枚举、内容重读、额外副本和 Windows 依赖管道载荷均为零。两代 Server 复用 5665 条索引，完整复核临时树 4839 项共 102955488 字节。macOS 复用 5671 条，核验 4841 项共 102956315 字节。临时树仍要遍历和读取，未计块设备实际 I/O。依赖内容变更后重建整树；含原生扩展、服务可写编译缓存和 ZIP 等不进入此复用路径。
- 同机脚本对照时保持相同文件与输出，仅比较执行器调用，不含前置捕获。独立复制 / 复用 / 复用 / 独立复制依次为 Server 2022 的 648 / 230 / 226 / 643 ms 和 Server 2025 的 791 / 302 / 294 / 890 ms。两次均值分别从 645 降至 228 ms、841 降至 298 ms。[首轮 Server 2022](https://github.com/ferqx/kite-code/actions/runs/51340589447/job/158610545997) 为 387 / 263 / 255 / 392 ms。样本量有限，不能承诺固定比例。首轮 Server 2025 安装返回 143，macOS 未分到机器，重跑同一提交补齐。

取各机同机对照中第一次命中，单位 ms。宿主写入与 Runner 接收重叠，解释器双校验并行，脚本内部耗时包含在来宾阶段内，分段不能相加。宿主创建至退出还包含系统调度和等待，执行器总时长另含宿主验证与关闭。

| 阶段 | Server 2022 | Server 2025 |
| --- | ---: | ---: |
| 宿主创建 Runner / 发包 / 关闭 | 1.97 / 0.14 / 0.11 | 2.91 / 0.25 / 0.17 |
| Rust 首帧及建目录 / 取回副本 / 接收模块 | 0.40 / 0.14 / 0.31 | 0.67 / 0.17 / 0.64 |
| 创建 AppContainer 配置 / ACL | 7.26 / 0.55 | 12.23 / 0.54 |
| 解释器原件核验 / 复制 / 副本核验 | 63.44 / 0 / 67.09 | 86.89 / 0 / 89.56 |
| 并行准备总计 / 创建来宾进程 | 67.32 / 3.08 | 89.91 / 5.22 |
| 来宾至退出 / 其中脚本内部 | 64.01 / 2.09 | 79.20 / 2.80 |
| 进程树确认 / 撤权 / 删除配置 / 目录回收 | 0.16 / 0.63 / 2.36 / 0.35 | 0.24 / 0.64 / 3.17 / 0.53 |
| Rust 总计 / 宿主至 Runner 退出 / 执行器总计 | 146.68 / 170.48 / 229.98 | 193.19 / 219.13 / 301.89 |

三端各通过 18 个项目测试、独立浏览器状态保持测试、4 个 VFS 测试及原生诊断。两代 Windows Files 专项各 53 项，macOS 47 项。三端正式资格仍返回 default_effectful_platform_not_qualified，整体工作流失败。未获得 Win10 22H2、Win11 桌面实机证据。未改变审批政策，不从直接执行器计时推断真实用户审批率。

## 24. 以通用本地进程为执行单位

本节替代第 22、23 节按语言与包补特例的迭代顺序。目标覆盖桌面和终端 Auto。授权由宿主形成，Rust 接受明确的程序、字面参数、工作目录、环境、可读资源、可写范围、执行权限、网络、子进程和预算。程序在运行中决定打开什么文件。禁止依赖扩展名、包清单、框架命令和 JavaScript 分析来决定这个入口能否运行。

1. 建立独立 Rust 库和原生双后端。首个契约只接收宿主已经授权的字节和范围标识，任意命名只读目录与唯一执行映像分开管理，工作目录限定在每次新建的写入空间。范围不一致、目录污染、资源超限、未知网络或无法实施的隔离在启动前失败。首版只验证断网、有限时间和可取消进程。保留现有 Job 入口直到运行、资源、网络和回收能力等价。
2. 同一宿主重复使用只读资源，单独计首次接收、完整性检查、传输与落盘。共享资源独占出借，任务并发用独立资源。验证读写、范围外拒绝、动态选取、子进程、监听、取消及回收。用同一原生程序在三平台交替测量普通进程和沙箱，单列审批覆盖，直接调用 Rust 不推断用户打断率。
3. 把已验证的通用原语接回执行层。逐步解除旧入口的语言前提，网络代理、监听租约、任意宿主目录授权及沙箱外写回都需独立证据，未取得证据不扩大权限，不自动切换执行路径重放。保持 19045、AppContainer、Seatbelt 和既有可选能力。暂缓完整自研 VFS。

原生验证发现 Windows 不授予网络能力仍允许绑定本机端口。分开断言断网下的入站和出站、严格禁止绑定和受管回环。能力不足在启动前返回 network_unavailable，不能悄悄改用普通断网。

### 原生证据（ce7931672 及早期 macOS 15 对照）

[Server 2022](https://github.com/ferqx/kite-code/actions/runs/51357220401/job/158667818931) 和 [Server 2025](https://github.com/ferqx/kite-code/actions/runs/51357220401/job/158667818670) 均通过独立原生程序和既有平台诊断。三轮同机对照使用相同程序与数据。普通路径直接启动测试程序，隔离路径从独占资源对象启动，二者均读取 route 决定 items 内的目标并比对内容。用时单位 ms，原生与隔离均包含程序退出。隔离另含资源复核、临时工作目录、授权和回收，不含首次准备。启动列是后端进入到创建进程完成，清理列是退出或终止开始到临时工作区回收，均为隔离总耗时的组成部分。两端的创建 API 返回时点不同。

| 环境 | 首次准备 | 原生三轮 | 隔离三轮 | 隔离启动三轮 | 隔离清理三轮 |
| --- | ---: | --- | --- | --- | --- |
| Server 2022 | 3061.58 | 7.27 / 4.75 / 4.70 | 286.02 / 248.22 / 240.78 | 154.73 / 122.32 / 114.94 | 72.78 / 73.99 / 74.11 |
| Server 2025 | 927.35 | 11.00 / 7.52 / 6.79 | 261.67 / 241.58 / 377.76 | 135.79 / 122.20 / 252.55 | 60.47 / 61.18 / 62.67 |
| 本机 macOS 27.3.1 arm64 | 88.60 | 272.71 / 2.31 / 1.65 | 104.90 / 42.45 / 38.32 | 0.43 / 0.39 / 0.34 | 0.32 / 0.18 / 0.20 |
| macOS 15 托管，5188e9c3c | 171.10 | 2.93 / 2.91 / 2.26 | 39.72 / 38.37 / 37.83 | 0.51 / 0.46 / 0.47 | 0.35 / 0.18 / 0.17 |

程序读取两个业务文件共 13 字节（路由 651，内容 reader-651）。程序未链接沙箱库，来宾自行打开资源；此数据来自夹具的明确操作，不是底层块设备计数。首轮写入映像和 1025 个数据文件，随后每轮仍完整遍历并核验 1026 项。两代 Server 均为 317357 字节，本机 macOS 为 672301 字节。重复执行不向来宾管道传输文件、不写新资源副本。程序只读取少量文件不代表宿主实现了按需读取。本机首次普通启动存在慢样本，保留全部数据。

两代 Windows 均验证了隔离读写、越界拒绝、并发独立、受限子进程、超时与进程树取消。Windows 禁用网络能力后能绑定回环套接字，因此严格禁止监听请求在启动前明确拒绝。独立通信测试要求来宾连出失败，同时宿主多次尝试连接均失败，未设置回环豁免。macOS 本机额外断言直接绑定失败。尚未验证运行中的受管服务、任意系统网络策略、恶意脱离进程组的后代或完整产品命令入口。直接执行 Rust 无审批事件来源，不能报告用户打断率。Windows 正式资格检查返回 default_effectful_platform_not_qualified，Server 不能代替桌面实测。
[macOS 15 早期提交](https://github.com/ferqx/kite-code/actions/runs/51355578834/job/158662125758) 的 1026 项共 646253 字节，文件、并发、子进程、禁止监听、超时与取消及原生诊断通过，正式资格未通过。该版尚未包含新增的双向通信探针。最新版托管 macOS 15 连续四次在获得机器前取消，[作业注解](https://github.com/ferqx/kite-code/actions/runs/51357220401)报告 arm64 容量受限。本机最新版三项通过，不替代 macOS 15 同提交验证。

## 25. 默认 Shell 接入前的通用能力

桌面和终端共用的 Shell Job 在普通本地命令、后台服务、输出续读及取消时，必须沿用已授权工作目录、显式读写范围、输出预算和现有回执。原生后端不能保证同等约束时在调用前保留已经验证的旧路径，执行后不得因失败而重放。按以下顺序验证。

1. 共用 Windows 19045 检查，临时根创建即使用当前用户独占的受保护 DACL。检查缓存根、文件所有者、重解析点及硬链接。准备、复核或启动失败时不得交付部分资源或泄漏后续授权。
2. 独立验证真实标准流、目录访问、预算、进程树、取消和恢复，再把已证明等价的能力接入现有 Job。按授权目录直接访问时不猜测语言和文件名，不将任意目录的 ACL 开放给沙箱。
3. 分段记录准备、复核、ACL 和退出，使用文件身份或实际 I/O 交叉验证复用，区分受管回环、代理、直接监听和完全断网。并行调用不得借用另一个任务的目录、端口或网络许可。
4. 同一提交在 windows-2022、windows-2025、macos-15 执行通用原生及实际 Shell 任务。分别报告原生探针、产品路径、实际审批、正式资格与 Windows 桌面证据。

两代 Server 实测显示普通创建的子目录可能归默认组，必须显式设置当前用户所有者，同时继承父目录的限权规则。验证 200000 字节输入及标准错误分别交付，并确认两路输出合计不超过 1024 字节时的超额停止。Windows 默认 Shell 先接入共享启动原语，保留其现有帧、身份和审批协议。

以文件卷与对象标识独立核对物化连续性，分开统计内容实际重读、仍核验的对象与峰值资源句柄。macOS 按文件身份、长度、mtime 和 ctime 复核未变化的普通数据。Windows 保留有界只读句柄，ACL 变化不代替内容验证。程序本身仍全读。macOS 通过实际 Shell Job 对 1025 个外部文件中的两项做运行时选择；两端服务与出口按实际绑定回环地址检查。Windows 实际 Auto 夹具另报 tar 和通用 CLI 的审批回答，不能合并到原有预设回答数中。

### fb14d9b38 历史验证结果

[同提交运行](https://github.com/ferqx/kite-code/actions/runs/51382485849)的 [Windows Server 2022](https://github.com/ferqx/kite-code/actions/runs/51382485849/job/158755626145) 和 [Windows Server 2025](https://github.com/ferqx/kite-code/actions/runs/51382485849/job/158755626798) 各通过 8 项独立原生测试。[macOS 15 重试](https://github.com/ferqx/kite-code/actions/runs/51382485849/job/158767555492)取得机器后通过 9 项，实际 Shell 原路径读取用例为 298 毫秒。三平台的实际 Auto、Files、网络与回环生命周期、候选包诊断通过，正式验证均返回 default_effectful_platform_not_qualified。没有 Win10 22H2 或 Win11 桌面实测。

每行依次列同机首轮、两次热轮，单位为毫秒。首次准备独立计时，受限运行已包含核验、授权、运行和回收。原生对照直接启动同一程序。夹具并行运行，单样本会受调度和文件系统影响，不能推断跨机加速比。

| 环境 | 准备 | 原生 | 受限 | 热轮核验 | 热轮 ACL 授予加撤销 |
| --- | ---: | --- | --- | --- | --- |
| Server 2022 | 1156.1 | 8.1 / 5.7 / 4.9 | 1045.5 / 280.6 / 243.7 | 75.6 / 52.9 | 172.9 / 160.3 |
| Server 2025 | 790.1 | 10.0 / 6.0 / 5.7 | 216.0 / 289.9 / 119.2 | 38.4 / 33.3 | 66.1 / 57.9 |
| 托管 macOS 15 | 190.3 | 4.3 / 2.8 / 3.5 | 80.6 / 68.5 / 72.6 | 40.9 / 33.0 | 不适用 |
| 本机 macOS 27.3.1 | 133.5 | 259.8 / 2.0 / 2.0 | 110.8 / 40.3 / 41.4 | 25.4 / 25.6 | 不适用 |

每轮完整核验 1026 项，全部对应首次物化的对象。首次读取分别为 345005、345517、705629、725197 字节。热轮只重读一个程序，分别为 334848、335360、695472、715040 字节。资源核验句柄峰值分别为 1030、1030、1、1，未测整个进程的峰值。对象身份与实际读取量不代表独立系统级传输或写入计数。Server 2022 首轮创建 Profile 用时 649.6 毫秒，Server 2025 第一热轮为 164.2 毫秒。不能把所有差距归因于文件复制。

已退出的独立快照 cwd 实验中，首次和再次运行分别为 372.9 / 850.0、458.6 / 151.5、托管 macOS 82.6 / 67.5、本机 323.8 / 55.9 毫秒。Server 2022 再次运行中创建 Profile 占 567.4 毫秒，ACL 授予和撤销共 196.8 毫秒，复用仍有长尾。四个环境都验证相对路径读取、新增和覆盖拒绝、同一份资源再次执行。此用例不经过审批层，不能代表默认 Shell 耗时。

实际 Shell 夹具中每个 Windows 后端各发出 25 次调用，6 张预设卡之外仍有 2 张普通 CLI 卡。两种后端在两代 Server 的 tar.exe 和 hostname.exe 均由测试回答，额外 8 次均计为打断。不能据此宣称普通程序已自动接管。本机通过 9 项原生测试、两组 29 和 179 项工作流测试及独立迁移候选包诊断，原路径 Shell 在 1025 个文件中运行时选择两项。另跑的 46 项定向回归有重叠，不累加。

## 26. 默认 Shell 在授权目录中执行

优先使用原目录与已有工具链，操作系统在打开对象时裁决。不能证明整棵树、子进程和网络边界时只映射已经授权的资源。只能在映射也不可用时使用必要的单独副本。暂停通用 VFS、专用依赖存储和按语言或框架推导权限。此前快照仅作为受限后备和独立对照，禁止将缺少文件的视图标为完整工作区。

- [Codex 启动准备](https://github.com/openai/codex/blob/main/codex-rs/windows-sandbox-rs/src/spawn_prep.rs) 按工作区根匹配能力 SID、生成受限令牌并处理受保护路径。[独立初始化](https://github.com/openai/codex/blob/main/codex-rs/windows-sandbox-rs/src/setup_provisioning.rs) 与逐命令执行分离。Kite 已有工作区账本、受限令牌与 Job Object，但离线环境变量不构成网络隔离，不能由此移除普通进程的确认。
- [Anthropic sandbox-runtime 的 macOS 后端](https://github.com/anthropic-experimental/sandbox-runtime/blob/main/src/sandbox/macos-sandbox-utils.ts) 用 Seatbelt 表达宿主路径规则，代理由宿主管理。沿用 Kite 的原路径规则、端点持有和任务认证。
- 首批在 Windows 默认 Auto 实际派发中接入受限单进程。仅处理能固定系统映像、字面参数、有限普通文件与新建目标的短前台调用。以 AppContainer 阻断外联，限制子进程，由 Files 复核明确操作数并只发布成功的新文件。不能确认时保留原裁决，已启动后禁止降级重放。两代 Server 上 PowerShell 和 Git Bash 的两条普通 CLI 总计 8 次新增审批须降至 0。检查实际执行器、输出、越界拒绝与取消。
- 原工作区默认路径另行验证受限身份与网络强制边界。首次初始化只检查能力及准备必要的身份。项目授权按根身份、保护项和权限版本复核。逐命令只取最小令牌、受控环境与独立 Job。撤权先停止树再移除能力并检查账本。专用账户和 [WFP](https://learn.microsoft.com/en-us/windows/win32/fwp/windows-filtering-platform-start-page) 涉及系统权限、部署和卸载恢复，在未获系统级授权时不安装、不改变主机防火墙。保留 Win10 19045 和现有 AppContainer 退路。
- 三平台区分独立库和产品派发。记录扫描、复制、冷暖开销、审批、文件监听、既有依赖和服务生命周期。未覆盖的原工作区及桌面能力不计为通过。

原目录阶段使用受限本地程序在含空格和中文的工作子目录重复运行，由程序读取未在参数中出现的路由和数据，核对 cwd、缺失文件、禁止写入、跨目录读取、子进程拒绝、零数据复制和运行前后的 DACL。模拟首次授权后丢失析构流程，按文件身份拒绝错误恢复，再验证下次授权清除旧 SID。System32 回归输入按当前测试用户创建，保持 Files 的所有者检查。普通系统程序后备和原目录任务分别计数。

[Windows 的卷信息读取](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getdiskfreespacew)需要卷根目录列举权。950660008 的原生归档测试在此遇到 Win32 5。验证由宿主持有的临时盘符仅指向私有目录，核对文件身份与退出清理，不为归档程序更改参数或单独授权。清理未接入产品的重复快照、预建输出和回环实验，保留实际 Job 的原路径、代理、取消和文件保护回归。

macOS 默认 Shell 的实际复制核对任务触发了额外确认。保留已有只读和项目执行路径，为可界定的字面参数提供[离线副本后备](../../packages/agent/src/jobs/project-commit.ts)。只发布实际产生并核验的新文件。回归覆盖无扩展名结果、只打印文件名、缺失输入、非零退出与源文件被改动。自然任务按实际 Job、产物、审批和审核调用计数。

本机 macOS 在 Service 组合中验证 OpenAI gpt-6-luna。合成任务仅要求复制、重新读取并核对，未指定命令。不提供 Files 时，调整前复制核对复合命令触发确认且未派发。调整后一次 Shell Job 完成，2 次模型请求。提供 Files 和 Shell 时模型选用 3 次读取、1 次写入，4 次模型请求。两种最终任务均逐字节一致、0 卡、0 模型审核。权限模式、越界、拒绝、取消和服务生命周期由确定性回归覆盖，本机两组共 30 + 180 项通过，另有 5 项 Rust 原生测试通过。这些记录不代表桌面界面验收。

[258293e93 三平台原生验证](https://github.com/ferqx/kite-code/actions/runs/51406165547)中，两代 Windows Server 的实际 Shell 派发结果如下。单位为毫秒，按 Job 记录取整。最后一列为同一原目录连续两次调用，第二次改用另一份数据。样本数不足以估计稳定分位数。

| Server | Shell | tar.exe | hostname.exe | 原目录首次 / 再次 |
| --- | --- | ---: | ---: | ---: |
| 2022 | PowerShell | 59 | 42 | 61 / 50 |
| 2022 | Git Bash | 59 | 41 | 59 / 50 |
| 2025 | PowerShell | 102 | 37 | 53 / 48 |
| 2025 | Git Bash | 47 | 39 | 164 / 83 |

两条系统 CLI 共 8 次额外确认从 8 降至 0。归档每次映射 1 个输入共 22 字节，主机名查询无输入。另 8 次原目录执行均检查 4 项、映射 0 个文件和 0 字节。16 次均成功并确认清理。每个 Server 与 Shell 组合另有 6 次预期权限交互，未计入免确认。原目录样本是受限的一级子目录，不代表任意大型目录、通用网络代理或开发服务的接管。两代 Server 不替代 Win10 22H2 和 Win11 桌面实测。

下一步在 Windows 桌面和终端共用的 Auto Job 支持从原工作区根目录运行显式本地程序。限定选定的普通文件和目录参数，不扫描无关项目树。按原目录资源身份持有授权，根目录仅用于遍历，数据只读。由程序自行解析目录内的输入，子进程继承同一断网边界并纳入同一个受限 Job。用同一入口验证已有数据、越界拒绝、子进程、回收和审批。拒绝无法核实的路径，不在派发后回退重试。

[a84bc37dd 默认 Shell 验收](https://github.com/ferqx/kite-code/actions/runs/51421132717)扩展到原项目根目录。两代 Server 各两种 Shell 共 20 次控制台 Job 均成功、额外审批 0、清理确认 20 次。每组原有 6 次预期权限交互仍保留。系统归档每次映射 22 字节，主机名和 12 次原目录运行均未复制输入。根目录任务检查 3 个文件，另固定工作区和参数目录。子进程通过已有路由文件选择含中文和空格的数据，读取未选择的相邻文件和写入均被拒绝。以下是每个 Job 的实际耗时（毫秒），不含外层模型等待。

| Server | Shell | 归档 | 主机名 | 子目录两次 | 根目录及子进程 |
| --- | --- | ---: | ---: | ---: | ---: |
| 2022 | PowerShell | 71 | 41 | 63 / 55 | 61 |
| 2022 | Git Bash | 64 | 40 | 64 / 74 | 63 |
| 2025 | PowerShell | 67 | 44 | 66 / 71 | 68 |
| 2025 | Git Bash | 55 | 40 | 58 / 53 | 61 |

8cd7ceb4f 的描述符比较发现根目录控制位从 0x9404 变为 0x9004。修复后逐次回读保护与自动继承标志，四组根目录的所有者和 DACL 与运行前逐字节一致。两代 Server 的独立断网回归中宿主分别尝试连接 22 和 20 次，双向均未连通。该证据只覆盖断网。既有受管服务的监听、同任务访问、浏览器更新和停止另有回归，不能据此对任意原生进程开放监听。根目录子进程验证继承标准流，另开 NUL 的限制见[Windows 边界](../active/windows-shell-sandbox.md)。

同一提交的 [macOS 15 重试](https://github.com/ferqx/kite-code/actions/runs/51421132717/job/158900980055)通过字面参数复合命令和原路径回归，在 1025 项中选择 2 项耗时 320 毫秒。该样本与上表 Windows 小目录的工作量不同，不用来推断跨平台速度比。三平台 diagnosticPassed 均为 true，唯一失败步骤均是正式资格 default_effectful_platform_not_qualified。未取得正式发布资格，也没有 Win10 22H2 或 Win11 桌面证据。大目录任意层级、动态加载可执行依赖、普通后台原生服务和精细网络代理尚未由这条通用路径接管。

大项目原路径阶段优先按明确给出的相对路径固定程序和文件。只固定中间目录，不授予父目录列举权，不读取相邻依赖。对显式目录参数仍按有界目录复核，不能从一个文件名推导整棵树的权限。使用真实 Shell 入口验证深层程序、超过原目录上限的相邻文件、已有资源读取、子进程和清理。

[e2396e5e8 深层路径实测](https://github.com/ferqx/kite-code/actions/runs/51427950863)使用原项目根目录启动 bin 下的程序，子进程读取参数指定的 large/group/existing.txt 和运行时选择的另一份数据。相邻目录中放置 256 个其他文件，读取未选择的同级文件和根目录中未授权的文件、修改输入及在根目录新建文件均被拒绝。Windows 2022 的 PowerShell、Git Bash 分别为 66、63 毫秒，2025 分别为 72、64 毫秒。2025 首轮 Git Bash 整个场景超过 95 秒，同提交原时限重试通过，未定位超时原因。四组每次登记 4 个文件，另固定目录句柄，工作区输入复制 0 字节，根目录安全描述符未改变。此计数不含宿主路径核验及映像摘要读取。两代 Server 最终样本共 20 个目标 Job 均成功，额外审批 0 次，保留每组 6 次预期权限交互。本机 OpenAI gpt-6-luna 再次完成合成复制与核对，2 次模型请求、1 个成功 Shell Job、0 卡、0 审核、内容一致。

已验证的离线 AppContainer 无法与宿主常规回环端口双向通信。当前原生路径不能把代理环境变量视为强制隔离，也不自动添加回环豁免。若采用 [WFP 系统过滤](https://learn.microsoft.com/en-us/windows/win32/fwp/access-control)，需要 BFE 添加过滤器等权限，当前未授权变更系统网络策略。该限制只针对直接使用宿主网络栈的路线。已有受管服务保持独立回归。

e2396e5e8 两代 Server 功能诊断通过，正式资格仍为 default_effectful_platform_not_qualified。受管代理拒绝其他任务凭据、取消后停止接收、动态服务启动和回收均在两代临时 Runner 通过。macOS 15 首次及两次重试均在分配 Runner 前取消。本机 macOS 同提交两组集成回归 30 + 180 项及 Rust 原生 5 项通过。最近一次同提交三平台功能诊断通过的版本仍为 a84bc37dd，不能将该次 macOS 结果算入 e2396e5e8。

已有工具链阶段让系统控制台程序在仅需现有输入时使用原目录只读租约，保持单进程限制。对原工作区显式本地程序，额外核验命令明确选中的本地 PE 依赖，固定摘要、对象与执行权限，不因目录授权自动执行其中全部文件。用系统归档工具按常规参数读取已有归档，另核对项目程序在子进程内实际加载所选模块及撤权情况。

[6f7e087a7 原生工具和模块复验](https://github.com/ferqx/kite-code/actions/runs/51440883614)在 Windows 2022 PowerShell、Git Bash、Windows 2025 PowerShell、Git Bash 上依次使用系统 tar.exe -tf 读取刚生成的归档，核对目录项，耗时 66、42、46、80 毫秒。原项目程序在子进程内通过系统加载器加载显式选择的本地 DLL，核对实际映射路径并释放，整个 Job 分别为 77、63、81、352 毫秒。最后一次授权耗时 183 毫秒、Profile 创建耗时 106 毫秒，单次结果存在长尾。模块样本是测试准备时从 Windows 系统目录复制到项目的 version.dll，运行时没有复制输入。该样本证明显式模块路径，不证明任意工具链能够自动发现所有间接依赖。

两代 Windows Server 功能诊断通过，正式资格仍未通过。四组共 24 次目标控制台 Job 成功且确认回收，额外审批为 0，保留每组 6 次预期权限交互。16 次原目录执行映射输入为 0 字节，4 次归档创建各映射 22 字节，主机名查询无输入。本机 macOS 同提交 30 + 180 项和 5 项 Rust 测试通过。真实模型复用 e2396e5e8 的本机证据，后续只改 Windows 执行路径及其类型、测试和文档。

同提交 [macOS 15 作业](https://github.com/ferqx/kite-code/actions/runs/51440883614/job/158978036000)第二次重试获得 Runner。原路径在 1025 个资源中选择 2 个，耗时 306 毫秒。三平台 functional diagnosticPassed 均为 true，唯一失败步骤均为正式资格 default_effectful_platform_not_qualified。本次没有变更本机或 Runner 的防火墙、账户或回环豁免。

显式目录阶段沿用 [Codex 的工作区根能力](https://github.com/openai/codex/blob/main/codex-rs/windows-sandbox-rs/src/spawn_prep.rs)和 [Anthropic 的宿主代理边界](https://github.com/anthropic-experimental/sandbox-runtime/blob/main/src/sandbox/sandbox-manager.ts)。在默认 Shell 选择读取目录时只向原生执行层传目录身份。由 Rust 在后台固定目录下的现有资源，程序自行选择未列在参数中的嵌套依赖。保留敏感项、链接、所有者和撤权检查，不通过继承授权未来新增对象。分别记录核验条目与正文复制，核对取消和回收。目录元数据仍需遍历，不能承诺常数成本。系统网络规则与用户机器隔离，现有应用不自动修改防火墙。

[普通防火墙规则对照](https://github.com/ferqx/kite-code/actions/runs/51491018574)中，单独打开回环豁免后，目标任务能连到未经允许的端口。此组合不用于产品。[临时 WFP 对照](https://github.com/ferqx/kite-code/actions/runs/51493951142)仅在用户授权的两代一次性 Windows Runner 上执行，按本次 SID 在动态会话中限制地址、端口和协议。宿主同时持有两个合成回环端点。两代结果一致。

| 阶段 | 目标端口 | 其他端口 | 容器内父子进程互联 | 宿主连接容器服务 |
| --- | --- | --- | --- | --- |
| 默认断网 | 拒绝 | 拒绝 | 成功 | 拒绝 |
| 临时豁免和单端口 WFP | 成功 | 拒绝 | 拒绝 | 拒绝 |
| 另一任务 | 拒绝 | 拒绝 | 成功 | 拒绝 |
| 撤销后 | 拒绝 | 拒绝 | 成功 | 拒绝 |

关闭会话后，独立会话逐条查询确认 4 个过滤器不存在，回环豁免也已撤销。这里只验证 TCP 端点连通性。已有宿主代理另测认证与取消，没有把临时豁免、过滤器和代理装配为用户环境的通用联网能力。单端口策略也不能直接解决同任务的其他服务端口。临时 Runner 授权不延伸至用户机器，试验程序、依赖和专用工作流步骤均移除。

同次隔离样本用 2304 个数据文件测试 Windows 原生 ACL 继承。两代 Server 的 8 次观测中，进程均读到授权后才创建的合成 .env 和指向目录外的硬链接，目录外原对象在运行中带有任务 SID，撤销后消失。授权耗时 261–391 毫秒，撤销 264–300 毫秒。不能以该路线替代普通工作区的保护检查。产品回归将未授权的 2304 个相邻文件和已授权的嵌套目录分开，不能据此推断单次已授权目录突破 2048 个对象。

## 27. 默认 Shell 收敛与退役条件

宿主维护策略、授权摘要、Job 生命周期和发布。Rust 维护映像、对象固定、实际授权、网络边界和回收。原目录优先，不能等价表达时按现有权限使用隔离副本。执行后不改路线重放。

- 先合并 Windows 工作子目录与显式目录的检查，移除宿主同步逐项枚举和重复传输文件列表。按不同授权范围保持单层、递归、执行与只读上限。中断账本按同一对象集合恢复，不因遍历顺序改变而残留授权。
- 将现有只读查询、文本创建、项目副本与服务逐项按可表达的能力迁移。原生替代须保留输入完整性、读取与写入边界、无覆盖发布、审批次数、后台续读、取消与未知结果处理。运行时不能自行解析依赖或无法限制网络时保留原路径，不新增语言和框架分派。当前未退役 managed-script、project-view 和 operand-view，它们仍承载原生单程序路径未覆盖的受管服务、多文件变更和复合命令。
- 大型工作区分别测量未选中的相邻项与实际授权树。未经用户机器部署授权，WFP 结果只记录为一次性 Runner 验证。跨 Job 端点授权、受控出网和开发服务必须分别验证，不能由单 Job 内通信推导。

[06152f0c2 清理后默认 Shell 验收](https://github.com/ferqx/kite-code/actions/runs/51497413953)中，Windows 工作子目录已移除 JavaScript 同步枚举。根目录样本中，显式输入与 2304 个未授权文件同级，另一个明确授权的目录内存在多层数据。父进程在容器内监听，子进程自行读取路由并找到命令未列出的嵌套文件，读取已授权的深层输入、加载显式模块，通过同一 Job 的回环连接交付核对结果。每组枚举目录项 148 个、核验文件 149 个、临时授权对象 153 个、启动时持有资源句柄 157 个，输入映射 0 个文件和 0 字节。未测量客体实际磁盘读取量。目录树内仍按对象核验和授予权限，不能声称 2304 项已授权树透明访问。

| Runner | Shell | 总耗时 ms | Profile ms | 授权 ms | 撤销 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| Windows 2022 | PowerShell | 77 | 5.4 | 14.2 | 4.7 |
| Windows 2022 | Git Bash | 143 | 66.9 | 14.9 | 6.0 |
| Windows 2025 | PowerShell | 113 | 8.2 | 21.2 | 4.3 |
| Windows 2025 | Git Bash | 119 | 8.4 | 17.0 | 4.5 |

四组各 6 次目标 Job 全部成功并确认清理，额外审批 0 次。16 次原目录执行未复制输入，4 次创建归档各映射 22 字节，另 4 次主机名查询无输入。每组仍有 6 次预期权限交互。本机同提交运行 210 项集成测试和 5 项 Rust 测试全部通过，OpenAI gpt-6-luna 合成复制与核对为 2 次业务请求、1 个成功 Job、无审批卡及审核、实际字节一致。临时网络验证程序、额外依赖、分支专用步骤及本机验证脚本已清除。

同一提交的 macOS 15 原路径样本在 1025 项中选择 2 项，记录 288 毫秒，工作量不同不横向换算。三台 diagnosticPassed 均为 true，各自唯一失败项为正式资格 default_effectful_platform_not_qualified。两代 Server 不是 Windows 10 22H2 或 Windows 11 桌面证据。

### 有限任务执行收敛

移除单独的 createTextJob，保留 Rust 字面编译和 Files 排他创建，不为文本启动进程。短控制台任务、受限文本、受管 GET 和已结束脚本共用结果所有权、取消与释放。保留旧执行引用供历史识别。跨 Job 仅沿用同会话、同根任务、有效服务和准确前缀的受管访问。重用端口须立即撤销旧请求，不能将旧服务的停止传到新服务。该能力不把任意原生进程接到宿主代理。普通防火墙实验只验证单进程自连，父子通信证据来自后续动态 WFP 对照和默认 Shell 回归。

[a88a2faf2 三平台复验](https://github.com/ferqx/kite-code/actions/runs/51501424256)在移除独立文本 Job 后重新运行。三平台均通过受限字面创建、端口重用和服务撤销中断在途响应测试。macOS 15 第三次重试获得 Runner，4 种同任务服务读取样例通过。Windows 上这 4 项平台专用样例跳过，两代 Server 用实际 PowerShell 与 Git Bash 派发分别验证独立受管 GET 与脚本读取原服务及停止。24 次目标控制台任务成功、清理确认、无额外审批，嵌套读取依次为 105、98、115、111 毫秒。三平台均通过功能诊断，唯一失败项为正式资格 default_effectful_platform_not_qualified。当前证据只覆盖受管访问，不代表任意独立原生 Job 之间可以直接通信。

本机 macOS 31 项自动授权和服务测试、180 项边界测试及 5 项 Rust 测试通过。指定 OpenAI gpt-6-luna 在合成工作区完成自然复制与比较，2 次业务请求、1 个成功 Shell Job、0 卡、0 次审核、内容一致，临时验证文件已清理。

### 大目录资源管理

用同一文件句柄完成对象核验和只读租约，避免每个资源按路径重复打开。恢复记录绑定根身份和排序后的完整对象集合摘要，继续读取旧格式。对齐 Rust 现有项目资源预算，限制单次使用的对象数量、目录深度和控制目录写入，不授予继承权限。默认 Shell 选择的目录中直接放入 2304 个未写在参数中的数据文件，程序按路由选择另一个嵌套文件。单独统计未选中的相邻文件和被授权对象。此阶段仍有元数据遍历与按对象撤权成本。

在此前授权的一次性 Windows 托管 Runner 上，比较 WFP 对 AppContainer 内部回环的区分能力。动态服务监听期间同时检查允许端口、其他端口和内部客户端，并在另一身份及撤权后复测。单次受管 GET、同容器父子进程和不同容器之间的连通性分别记录。实验路径不能用于产品或改变用户系统配置。

[仅按 AppContainer 回环标志判断](https://github.com/ferqx/kite-code/actions/runs/51512680621)未恢复内部通信。[动态双端口验证](https://github.com/ferqx/kite-code/actions/runs/51514003586)改为先由服务绑定实际回环端口，宿主在 Windows TCP 监听表核对地址、端口、唯一监听进程及其进程句柄。用短期过滤会话把 IPv4 TCP 限在该服务和宿主试验端点，拒绝其他端口。两代 Server 均能同时连接内部服务和目标端点，禁止另一个端点，宿主不能直接连接来宾。原服务仍监听时，使用同一 AppContainer 身份的另一个 Windows Job 能连接，独立身份的 Job 不能连接。进程树退出、撤销豁免后复测恢复断网，分别查询确认 6 条过滤器消失。

这些观测仅覆盖合成回环 TCP 端点。共享 AppContainer SID 会使不同执行范围之间的文件 ACL 失去独立性，不能作为产品跨 Job 复用授权。产品仍为每个 Job 创建独立身份，跨 Job 复用依赖受管端点和任务身份。系统范围安装、端口持续归属验证、代理失联与异常退出恢复不属于本次临时验证结果。撤下测试入口、额外依赖和分支限定的工作流步骤。

### 清理后的大目录验收

[30d05ecb5 同提交三平台运行](https://github.com/ferqx/kite-code/actions/runs/51516511971)从真实 Shell Job 进入项目根目录。在被授权的 assets/shared/v1 内创建 2304 个普通文件和一份运行时选中的文件。该路径未写进命令行，由子进程读路由后打开。另一个目录只有直接点名的文件获准，同级文件仍不可读。每组遍历 2308 项、核验 2309 个文件、临时授权 2313 个对象。启动时资源层按实际持有的集合与固定根计算 2317 个句柄，不是进程句柄峰值。没有传输和物化输入正文，不代表没有元数据及程序映像读取。12000 为预算上限，未作该规模性能验收。

| Windows Server | Shell | 总耗时 ms | Profile ms | 授权 ms | 撤销 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| 2022 | PowerShell | 576 | 8.0 | 181.2 | 106.7 |
| 2022 | Git Bash | 586 | 13.2 | 191.2 | 99.2 |
| 2025 | PowerShell | 451 | 34.1 | 114.3 | 51.5 |
| 2025 | Git Bash | 425 | 8.0 | 110.5 | 57.4 |

24 次目标控制台 Job 均成功且确认回收，额外审批 0 次。每组保留 6 次预期权限交互。16 次原目录执行复制 0 字节，私有归档创建每次映射 22 字节。中断后若根或对象集合发生变化，旧账本拒绝自动恢复，不会对新对象套用旧权限。三平台浏览器状态保持和热更新回归通过。[8c15fafbd 的 Windows 2025 作业](https://github.com/ferqx/kite-code/actions/runs/51512361428/job/159196570005)曾出现一次 script_cleanup_unknown，后续三轮未复现，原因未确定。三平台功能诊断通过，正式资格均仍为 default_effectful_platform_not_qualified。macOS 原路径对照为 1025 项中选取 2 项，340 毫秒，工作量不同。未测试 Windows 桌面系统。

清理后本机运行 31 项自动授权及服务测试、180 项边界测试、5 项 Rust 测试，全部通过。OpenAI gpt-6-luna 自然复制与核对任务完成，2 次业务请求、1 个成功 Shell Job、0 次用户审批、0 次模型审核、实际产物内容一致。未改变用户机器系统策略。

## 28. Windows 沙箱服务与 Auto 可用性

Windows 10 22H2 x64 起，安装服务是机器操作，启用是当前 Windows 用户的选择。桌面输入框上方只显示可关闭的启用入口。权限菜单、设置及交互终端可主动启用，只有安装或修复前明确同意才请求 UAC。关闭、拒绝、取消或失败后不随消息、启动或换项目再次询问。不自动启用其他用户，不修改 Full 意愿。无有效选择、旧 Auto 或服务失效都按请求批准处理，禁止回放业务命令。macOS 保持原策略。

1. 先接入用户意愿、SCM、固定操作、状态与撤销，核验旧 Auto、手动、Full、断线和非交互请求。只在一次性 Windows Runner 执行安装测试，Runner 管理员安装不能替代 UAC 桌面验证。
2. 默认 Shell 控制台在独立 AppContainer 内取得 Rust WFP 租约，服务只增加限制。核实服务 PID、受限 IPC、进程树、动态本地服务、可用性变化、取消、撤权及卸载。同提交对照两代 Server 与 macOS。
3. 代理必须同时保护动态端口归属、独立 Job 文件权限和异常退出。不能在动态过滤器消失后遗留可用的回环豁免。保留第 27 节原目录身份核验和退役条件，继续按实际性能与安全证据收敛。

### 28.1 本轮实现与验证

[4685fe789 三平台作业](https://github.com/ferqx/kite-code/actions/runs/51528248129)的功能诊断、真实项目和浏览器热更新状态保持均通过。两代 Windows Server 使用一次性托管 Runner 的管理员身份安装服务，核验安装与个人选择分离、停服后暂停 Auto、保留显式 Full、单次批准／拒绝／取消、恢复、并发租约及卸载。拒绝和 UAC 取消的控制流使用测试替身。未操作用户机器，未实测 Windows 10 或 11 桌面的 UAC。三台正式资格均仍为 `default_effectful_platform_not_qualified`。

| Windows Server | 默认 Shell | 原目录任务 ms | 授权 ms | 撤销 ms |
| --- | --- | ---: | ---: | ---: |
| 2022 | PowerShell | 574.8 | 171.9 | 79.9 |
| 2022 | Git Bash | 519.1 | 167.9 | 79.2 |
| 2025 | PowerShell | 612.3 | 155.6 | 53.4 |
| 2025 | Git Bash | 604.2 | 139.4 | 58.8 |

四组共 24 次目标控制台执行成功，均取得独立租约并确认清理，额外审批 0。每组另有 6 次预期授权交互。16 次原路径执行输入映射为零，每次私有归档创建映射 22 字节。大目录每组枚举 2308 项，核验 2309 个文件，授权 2313 个对象。2317 为资源集合推算的持有句柄数。保留逐项身份与 ACL 成本。大目录在计时之前创建，命令执行时整个目录位于原工作区。此前两轮 Server 2025 长场景分别在两种 Shell 达到 95 秒期限。改为按 Run 读取状态，保留原期限和最终完整视图断言。不能把夹具轮询和数据准备的变化算作产品性能收益。

macOS 本地桌面、权限及输出收集 179 项通过，1 项停服测试由 Windows 作业覆盖。终端候选配对与共享断线恢复、批准后单次效果共 3 项通过。另有 31 项 Shell 和 5 项原生进程测试通过。在 4685fe789 上用配置中的 OpenAI gpt-6-luna 对五个新建的合成工作区发送同一自然语言复制核对任务。只提供 Shell 工具，不指定命令。4 次各有 2 次模型执行、1 次成功 Shell Job、0 张卡，产物逐字节相同。第 1 次出现 1 张待处理卡，Shell Job 停在 planned，未生成文件，未答复或重放。初次记录未保留具体命令，尚不能确定打断原因。5 次均未调用审批模型。已清除临时脚本。

当前服务只增加非回环阻断。不能用动态过滤器给持久的回环豁免兜底。原生通用出网、不同文件身份的跨 Job 动态服务、取消后异常退出的网络权限恢复仍需等效的强制边界。仍保留受管服务及必要的专项执行器。

### 28.2 同阶段核验收敛

从默认 Shell 授权和实际启动分别进入。受管路径在各阶段只选择一次引擎，派发沿用本次预览选择，不能跨审批保存执行权。Windows 原目录只读路径按目录项流式固定对象，保留原预算、敏感项拒绝、硬链接检查和根优先的恢复摘要。按句柄编辑 ACL 时合并同一次读取的 SID 和继承状态判断，写后重新读取确认，部分失败仍须撤权。用中断账本、碰撞和三平台默认 Shell 作业验证。对照 [Codex ACL](https://github.com/openai/codex/blob/main/codex-rs/windows-sandbox-rs/src/acl.rs) 和 [sandbox-runtime Seatbelt](https://github.com/anthropic-experimental/sandbox-runtime/blob/main/src/sandbox/macos-sandbox-utils.ts) 的权限检查与端口约束，沿用第 27 节的退役条件和第 28 节的服务边界。

[f5c133193 的同提交作业](https://github.com/ferqx/kite-code/actions/runs/51532900561)移除了独立 ProjFS 试验及可选组件探测，保留产品使用的 Node VFS 和实际框架验证。受管脚本仍负责活跃服务及端点归属，project-view 仍负责多文件变更核对，operand-view 仍负责复合命令在离线副本中的单个新文件发布。原生单映像执行尚不能等价替代这三项。

| Windows Server | 默认 Shell | 原目录任务 ms | Profile ms | 授权 ms | 撤销 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| [2022](https://github.com/ferqx/kite-code/actions/runs/51532900561/job/159263228656) | PowerShell | 311.6 | 14.5 | 84.3 | 47.1 |
| 2022 | Git Bash | 326.1 | 8.5 | 85.9 | 51.0 |
| [2025](https://github.com/ferqx/kite-code/actions/runs/51532900561/job/159263228762) | PowerShell | 351.4 | 22.8 | 88.0 | 34.1 |
| 2025 | Git Bash | 336.7 | 18.7 | 79.8 | 33.7 |

两代 Server 的 24 次目标控制台执行全部成功，各自取得网络租约并确认回收。每组 6 次预期交互、0 次额外审批。16 次原路径执行映射 0 字节，4 次私有归档创建各映射 22 字节。大目录仍枚举 2308 项、核验 2309 个文件、按对象授权 2313 次，资源层推算持有 2317 个句柄。ACL 编辑在正常授权时由 4 次读描述符减为 2 次，正常撤销由 3 次减为 2 次。不同托管机器的单次样本不能证明固定加速比例。碰撞回滚、中断恢复、取消、敏感项和硬链接拒绝、停服后暂停 Auto、显式 Full、单次审批、服务恢复和卸载均通过。服务仍只附加限制，第 28.1 节的网络和桌面 UAC 限制不变。

本机 macOS 22 个文件中 248 项通过、6 项跳过，桌面、权限、终端及工作流套件 58 项通过、1 项跳过，二者包含同一组工作流测试。另有 5 项 Rust 测试通过。用配置中的 OpenAI gpt-6-luna 在 5 个新合成工作区请求复制 source.txt 到 copy.txt 并核对。4 次各有 2 次模型执行、1 次成功 Job、0 张卡，原件和副本逐字节相同。第 4 次在首次模型执行后出现 1 张卡，Job 停在 planned，未生成副本，未答复、未重放。5 次均未触发模型审核。本次捕获的命令如下。

```sh
cp source.txt copy.txt && cmp -s source.txt copy.txt && printf '一致\n' || { printf '不一致或复制失败\n'; exit 1; }
```

仅调用语法分析与操作数规划对照。去掉失败分支或仅保留普通逻辑或连接的字面命令时均能形成操作数方案。带花括号的复合语句没有 plainCommands，不能取得该方案。未扩大免审语法。第 28.1 节未捕获命令的打断仍原因未知。

[macOS 15 重试](https://github.com/ferqx/kite-code/actions/runs/51532900561/job/159271427161)在首次未获得 Runner 后完成，同提交的原目录对照从 1025 项中选取 2 项，231 毫秒。三平台均通过功能诊断、真实项目、浏览器热更新状态保持及 Node VFS 检查。三台作业均仅在正式资格步骤失败，错误为 `default_effectful_platform_not_qualified`。未在用户机器上安装服务或修改系统策略。

### 28.3 统一受限执行和撤权

macOS Auto 使用现有 Shell 和离线 Seatbelt 运行完整命令。字面命令组、子 Shell、管道和逻辑列表只用于选择必要文件，不能作为只读、前缀批准或扩大权限的证据。选定输入与项目树共用捕获、差异、写回和恢复；前者只允许新建一个候选文件，并复核全部原输入。服务计划按解析后的需求绑定执行引擎。Windows 保留独立 AppContainer，按实际树固定原目录对象，运行前和运行中核实网络租约。失联时停止整个 Job，收回授权，禁止发布或重放。复测语法拒绝、越界、取消、恢复及托管 Runner 的停服场景。

[0670018b0 首次验证](https://github.com/ferqx/kite-code/actions/runs/51538597847)删除了 managed-script、project-view、operand-view 三个独立模块。预览按同次解析绑定引擎，服务仍由原 Job 持有。字面参数和整树使用同一个副本与发布事务，保留各自的大小、目录、输入变更和输出上限。分组命令保持原 Shell 求值，拒绝将其用于只读重写和前缀许可。真实 macOS Shell 覆盖命令组、管道、子 Shell、短路、失败不发布、删除输入及多结果拒绝。

在该提交上用已配置的 OpenAI gpt-6-luna 对 5 个全新合成工作区发送第 28.2 节的自然任务。每次均为 2 次业务模型执行、1 个成功 Job、0 张卡和 0 次审核，产物和原件逐字节一致。模型这次未产生分组语法，不能据此推断所有复合命令都不会打断。前两轮审批事实仍保留。

两代 Windows 的新断言均发现，带盘符的 cwd 使 Git Bash 根目录绝对路径丢失关键系统拒绝。仅用解析器复现，不执行破坏操作。修复在同一棵语法树保留 Windows 与 POSIX 两种路径解释，并拒绝关键卷根操作。未改工具协议、模型指令或默认权限。最终本机回归 251 项通过、6 项环境相关跳过，Rust 5 项通过。

[b91e6217b 三平台复测](https://github.com/ferqx/kite-code/actions/runs/51540650677)使用相同代码。Windows 目录选择仍按第 27 节预算。不变的 2308 个目录项、2309 个文件和 2313 个授权对象由原程序按路由读取，资源集合推算持有 2317 个句柄。新增测试在集合固定后加入敏感文件和指向树外的硬链接，目录项可见，内容均不可读。系统程序新增的尾斜杠目录选择未单独进行大目录计时。不能将这些结果视为无限制目录授权。

| Windows Server | Shell | 原目录任务 ms | Profile ms | 授权 ms | 撤权 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| [2022](https://github.com/ferqx/kite-code/actions/runs/51540650677/job/159288516407) | PowerShell | 452.9 | 19.1 | 123.6 | 67.3 |
| 2022 | Git Bash | 459.4 | 12.5 | 126.1 | 69.6 |
| [2025](https://github.com/ferqx/kite-code/actions/runs/51540650677/job/159288516721) | PowerShell | 326.7 | 23.3 | 76.1 | 29.1 |
| 2025 | Git Bash | 325.3 | 19.9 | 76.9 | 28.4 |

四组各 6 次目标执行均成功且确认独立网络租约与清理，每组另有 6 次预期交互、0 次额外审批。16 次原路径执行映射 0 字节，4 次归档各映射 22 字节。两台一次性托管机从原生进程测试夹具的子进程启动信号触发停服，确认原 Job 树停止并返回租约丢失，随后验证请求批准、恢复和卸载。未修改用户机器系统策略。当前仍通过受管端点提供指定目标访问，未开放任意原生应用跨容器联网、持久回环豁免或共享 AppContainer 文件身份。Windows 10 22H2 和 Windows 11 桌面 UAC 未实测。

[macOS 15](https://github.com/ferqx/kite-code/actions/runs/51540650677/job/159288515980)原目录对照为 1025 项选取 2 项，385 毫秒。三平台权限与 Shell 边界、真实项目、浏览器热更新、Node VFS 和功能诊断均通过，唯一失败步骤为正式资格，均报 `default_effectful_platform_not_qualified`。

### 28.4 原生启动与执行边界

以默认 shell_execute 最终派发为准。保持工具输入、审批、受限结果发布和服务归属不变。macOS 将 guardian 内实际启动移入现有 Rust 进程库，保留 launchd 与未回收根进程的联合停止证明。Windows 沿用挂起启动、加入 Job 后核验及恢复，不能把受限令牌的网络环境变量当作强制隔离。普通程序只按已授权范围启动，不通过增加语法或程序匹配扩大免审范围。以陌生可执行文件、运行时选取的资源、构建、撤权和中断恢复验证。不能等价接管的能力仍按[未解决缺陷](../active/windows-shell-sandbox.md#默认-shell-与-macos-的能力差距)处理。
