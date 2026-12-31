# Production execution boundary contract

状态：active

读取时机：修改 `ExecutionBoundary`、production composition root、sandbox capability
projection、release-controlled execution policy 或对应 feature flag 时。

验证：`bun run check:pre-release-architecture`、`bun test packages/agent/test/isolated/files/files.test.ts packages/agent/test/isolated/jobs/confined-shell.test.ts tests/isolated/unified-agent/native-runtime-protection.test.ts tests/isolated/unified-agent/unified-platform.test.ts`、`bun run typecheck`；对应owner与平台范围见[当前边界](unified-agent-boundary.md)。

2026-10-26 已按用户要求删除除 `apps/kite-cli` 外的旧架构模块。当前实现由[现行 workspace 边界](unified-agent-boundary.md)及各现行 owner 定义；本文指向删除前固定 revision 的源码、旧模块机制和旧测试仅供历史追溯，不再是可运行入口。仍适用的授权、未知结果、恢复、数据保护与发布资格约束继续生效，删除源码不表示这些门禁已经通过。

## 当前 V1.3 边界

已确认设计，尚未实现。[受管 Shell 重构](../plans/2026-12-31-shell-execution-and-delivery.md)第二至五阶段覆盖通用产物、执行决策、资源与恢复及平台验收。当前约束继续适用。

macOS [Seatbelt](../../native/process-policy/src/seatbelt.rs)统一生成受限执行规则。Windows [原生程序](../../native/process-sandbox/src/system_image.rs)按授权区分原目录、独立工作目录及解释器执行。授权判断与资源执行分开，审核不得扩大原范围。

新正式/default/CI经八workspace的公共Runtime/Client/Store，旧`ExecutionBoundary`、State/Host writer和carrier不再被调度。原计划保留普通权限、取消/no-replay和实际资源责任，退役旧预算/State证明链；不能从旧实现推导当前新运行前提。

当前 macOS 默认 ProcessService 装配宿主 Shell，保宿主工具链、HOME 和广泛读取；普通 Tool/Job 分别授权。正式 Shell 默认 Workspace 写/无网络，请求明确的外部写或联网后经三策略授权。首次 Job.start 的独立 filesystem/network 范围仅来自最终 markDispatching 接受的根/子 Agent 快照，父子逐维取更窄值；Full 也先执行固定危险拒绝。实际 Profile/coordination 拒读写映射、runtimeAssets/解析资产只读及保护祖先 unlink 拒绝保持；network=none 拒绝 IP/Unix，Workspace+Internet 仍拒 Unix bind/outbound，temp native exec/map 拒绝。未知脚本只在实际批准范围执行，不因失败扩权重放。完整路径和边界归[Jobs owner](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)，调用者及审核归[Service owner](../../apps/service/README.md#默认-shell-装配)。

[普通 Shell Job 准入](../../packages/agent/src/execution/interactions.ts)中，默认 Auto 直接执行已获准的普通操作。命中危险效果或需要额外作用范围时，按[危险 Shell 授权](authorization.md#新运行的宿主授权与危险-shell-审核)处理。审批器不提供工具、业务回复或人工确认入口。拒绝只结束本次调用，[结果投递](../../packages/agent/src/shell-result-presentation.ts)从对应未派发 Job 提取原因和建议，不把审批拒绝误报成用户拒绝或进程失败。

Shell 由[执行运行时](../../packages/agent/src/execution-runtime/README.md#网络与服务)推导网络范围。受管请求仍核对目标和归属，普通进程按已接纳的范围执行。证书错误不触发扩权。

[macOS 运行时恢复](../../packages/agent/src/execution/dispatch/job.ts)在同一活跃 Job 中保留输出游标和取消关系。初次沙箱进程明确失败且监督结束，或宿主证明项目测试副本超限且未启动进程后，按[独立恢复审核](authorization.md#新运行的宿主授权与危险-shell-审核)作一次新的决定。局部补权仍使用 Rust 编译的 Seatbelt，合并锁定自带运行资源和自定义只读资源。原生启动前再次检查自定义限制与本次批准的资源范围。嵌套隔离、应用运行资源或系统服务拒绝、沙箱扩展限制以及项目测试副本超限无法靠局部授权满足时，才允许受监督的当前用户进程。首次派发快照和引用保持原值，另存首次结果、输出分界、审批和第二个进程引用。恢复失败或第二次结果未知均不会再启动。

[运行时](../../packages/agent/src/execution-runtime/README.md)按会话和执行 ID 管理启动及回收。受管预览按实际绑定登记，工作树切换后不能借用别的绑定的端口。普通进程按原身份观察监听，程序输出的 URL、端口数字和历史进程记录均不能授予访问或终止权限。

macOS Auto 在选定执行路径前核实[危险操作](../../packages/agent/src/permissions/shell.ts)。Git 子命令和文件名可能同时形似副本的输入和输出，但私有副本没有仓库元数据，也不能发布删除。真实 Git 变更、复合命令中明确的删除及可识别的内层删除在原工作区沙箱的授权范围内先审后执行。审批失败或拒绝时不派发，副本失败也不会重试到原目录。一般测试和构建仍在离线副本运行。[实际派发测试](../../apps/service/test/isolated/shell-review.test.ts)

Windows 桌面配对 Service 对可选的目录检查设置等待上限，超时不接管迟到结果。静态展开仅引用已知本地安装位置和受支持的用户目录、搜索路径变量。以继承环境为先，使用当前令牌的系统和用户环境补充缺少的变量及本地搜索目录。只有选定解释器后才静态解析其用户配置，配置不能选择解释器或扩大沙箱权限。发现过程不运行配置命令，不向模型传输配置文件。

Windows 和 macOS 普通 Shell 继承[配对宿主环境](../../apps/service/src/paired.ts)，不按项数、环境大小或单值长度裁剪。Service 保留运行时加载选项的控制，局部执行环境仍适用原来的文件、网络与临时目录策略。默认宿主在授权前[隔离其他项目的仓库和工具状态](../../apps/service/src/workspace-shell-environment.ts)。由默认宿主验证并单独绑定的随包工具目录保留在 PATH 中。该规则不扩展到父目录、其他项目的工具或其他变量。授权和实际启动使用相同的会话执行根版本。恢复时只考虑该会话截至所选代次的工作树记录。受管脚本、插件和可信辅助进程的专用环境不因普通命令的继承规则改变。

macOS 桌面启动时，Service 从启动环境和用户自己的 Shell 配置中静态提取搜索路径与安装位置，按[本机安装目录](../../apps/service/src/macos-tool-directories.ts)核对可执行文件和别名实际目标，不执行初始化脚本，不将配置原文交给模型。不以项目脚本或工具输入指定安装根。宿主安装位置由可信环境提供，工作目录决定可操作的项目或暂存文件。两者分别核实。工具链版本别名在隔离环境内解析到实际安装目录，程序和配套库按启动身份校验。系统拒绝执行或映射程序的证据不依赖应用包名称，不据此直接放宽权限。若宿主在 Scratch 发现唯一的安装文件读取拒绝，可独立审批一次仅增加该文件读取的离线重跑。复核身份后才可启动，拒绝或目标改变时不自动升级到原生执行。

受管临时目录内的相对写入按实际执行目录核对，项目 Git 边界不变。若目录条目或已绑定的重定向目标发生变化，运行时停止整条命令的原生重放，反馈已有副作用。Agent 可复核已有产物后单独提交未完成的操作，扩大权限仍须独立审批。

macOS 原生恢复在审批前绑定宿主实际可用的登录会话。只有宿主具有图形会话且本次原生提案已获批，才用同一 UID 的 Aqua 监督域，并核验进程归属证据。其他 Shell 沙箱和局部恢复继续使用 Background。系统授权仍由 macOS 决定。

macOS Auto 的[离线项目脚本写回](../../packages/agent/src/jobs/project-commit.ts)在已有文本范围之外，按不存在基线在根目录、已有目录及多个新目录中同时发布普通数据。已知文档仍核对格式。拒绝受保护路径、程序及配置。分块处理不设文件字节门槛，以分段日志记录变更，保留进程停止、原目录身份、条件创建和日志补偿检查。没有新增直接写原目录的权限，不改变构建、格式化和测试的写回限制。

macOS Auto 的[字面参数副本](../../packages/agent/src/jobs/project-commit.ts)沿用离线项目 Seatbelt 和进程树停止证明。明确列出的候选名不代表创建请求。原工作区保持隔离，宿主仅在成功后按 Files 不存在基线发布实际新增的单个文件，沿用项目锁、日志恢复和写回配额。分组内的字面参数只用于选择受限副本，不参与只读判定或前缀许可。未匹配时沿用原有授权流程。

默认 guardian 的新独占 launchd resource coalition 覆盖 fork/exec/setsid/orphan 后代；原 pidversion audit-token 信号、原 guardian/内核 count=1、原根退出和准确回收共同证明全树停止。注册撤销本身不作停止证明，失联或不确定保持 unknown。真实输出/终态仍通过原 Job Store 持久化，冷 GET 不重建旧 handle、不重放。Files 保原 scope/read-set 与完整 Terminal/Native outer/inner 资产保护；附件完整读取不授副作用权限，坏身份、来源/控制漂移和 unknown 不能换 ID 绕过。

[内置桌面应用操作](authorization.md#内置桌面应用操作)在原 GUI Job 中由固定程序直接执行，按应用核对派发证据和程序身份。通用 Shell 不提供 Aqua 启动入口。父子进程的原 coalition 和停止证据照常核验。经系统服务独立启动的应用不属于原 Job 的进程树。普通 Seatbelt 路径的文件、网络、临时目录及保护约束不因图形执行而扩大。 [授权契约](authorization.md) · [Jobs owner](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)

默认 Service 仅装配 Windows 和 macOS 的 Shell 后端。受管项目与后台开发服务共用[授权契约](authorization.md)，在 Windows 的 AppContainer 或 macOS 的 Seatbelt 中加载只读项目副本。解释器无法直接联网。宿主持有监听器，确认服务就绪后才返回回环地址。同一会话和根任务只可复用仍在运行的精确端口和随机路径前缀。取消时撤销地址，关闭在途请求并核验原实例清理结果。普通脚本放到后台不增加网络权限。

原 Profile Skill verifier 的准确来源投影及历史 native 验证保留为旧机制证据；当前普通 Skill 只有知识读取，不执行验证或补偿代码。普通 Shell 没有该来源例外，显式 POSIX 与固定 confined 工厂分别保各自合同。

Windows 的普通 Shell Job 使用原装 Git Bash、Windows PowerShell 5.1 和已核实的本机 PowerShell 7。原装 Bash 按当前非提升用户的文件和网络能力派发。可信 Auto 对普通调用直接放行，危险调用审核一次。只读 Git 和 rg 可由受限任务按固定参数启动。显式数据目录可由离线容器通过按需视图提供。权限及令牌范围见 [Windows active](windows-shell-sandbox.md)。各平台运行、资源指标及正式发行资格分别核验。

[执行边界作业](../../.github/workflows/execution-boundary-conformance.yml)在各支持主机执行负例并归档日志；[平台作业](../../.github/workflows/platform-capability-probe.yml)对源码树外运行的候选归档诊断，手动触发额外执行 formal 核验。发布候选在每次运行中保留完整 formal 门禁。当前宿主开放范围由上述实现和运行证据界定；下文保历史投影、威胁模型及仍适用的安全约束，未知/未完成范围继续拒绝。

## 历史实现与仍适用的安全约束

旧实现验证：`bun test apps/kite-service/test/isolated/sandbox/execution-boundary.test.ts apps/kite-service/test/sandbox/network-boundary.test.ts
apps/kite-service/test/sandbox/network-boundary-concurrency.test.ts apps/kite-service/test/isolated/runtime/tool-controller.test.ts
apps/kite-service/test/config/features.test.ts apps/kite-service/test/sandbox/status-projection.test.ts
tests/isolated/workspace/worktree-controller.test.ts tests/integration/builtin-runtime/mcp-transport-boundary.test.ts
packages/builtin-runtime/test/mcp-transport-boundary-concurrency.test.ts apps/kite-service/test/git-broker.test.ts
apps/kite-service/test/runtime/git-tool-controller.test.ts tests/integration/execution/workspace-filesystem-provider.test.ts
apps/kite-service/test/isolated/exclusive/execution/sandbox-execution-provider.test.ts`、
`bun test --parallel=1 --max-concurrency=1 tests/tui-system/scenarios/sandbox-mode.test.ts`、
`bun run typecheck`、`bun run check:core-boundary`。

`.github/workflows/execution-boundary-conformance.yml` 的 path filter 与 adversarial command 必须共同覆盖
上述 App、qualification、isolated、integration 和 package owner 路径；迁移测试时不得只更新其中一侧。

相关：[Agent Note 0051](../../.agents/notes/implemented/process/2026-07-30-release-profile-monotonic-composition.md)、[Agent Note 0054](../../.agents/notes/implemented/architecture/2026-07-30-production-execution-isolation.md)、[Agent Note 0061](../../.agents/notes/implemented/process/2026-07-31-production-platform-capability-admission.md)、[Agent Note 0097](../../.agents/notes/implemented/feature/2026-08-13-brokered-git-capability.md)、[Agent Note 0131](../../.agents/notes/implemented/simplification/2026-08-24-whole-workspace-sandbox-admission.md)、[Agent Note 0137](../../.agents/notes/implemented/bug-fix/2026-08-25-shell-sandbox-durable-approval-queue.md)、
`execution-platform-support.md`。

## Schema ownership

RM-13 后 `packages/builtin-runtime/src/sandbox/types.ts` 是 `ExecutionBoundary`、逐维 backend capability strength、
qualification registry 和只读工具 effect contract 的类型来源。
`apps/kite-service/src/config/execution-boundary.ts` 是 Service 配置的严格解析、canonical digest、单调收紧和技术能力评估实现。
`apps/kite-service/src/config/execution-qualification.ts` 只从仓库固定路径读取 release-pinned
qualification registry，并校验 revision 和 digest；调用方不能提供 registry 路径、批准 digest
或 production qualification。同一 OS/Bun/backend/network admission key 只能有一个
qualification，resolver 也只接受恰好一个匹配。Digest canonicalizer 显式重建每一层字段，
使用与 locale 无关的 code-unit 排序；JSON 对象字段插入顺序不能改变结果。

用户、project config 和 CLI 不能提供 boundary。普通 `loadAgentConfig()` 不接受或投影
execution artifact，只服务现有开发入口。production composition root 必须使用
`loadProductionAgentConfig()`，同时提供 release profile 的 boundary 与 flag ceiling；只有
artifact ceiling 和合并后的 rollout flag 都为 `true` 才进入 sealed admission。任一层为
`false` 都只能收紧；显式 user、project、CLI/App 层按逻辑与组合，缺少全部显式 rollout 时默认
关闭，因此后层的 `true` 不能提升前层的 `false`。production loader 使用 boundary 对应的
canonical Workspace 加载 project config，不使用进程启动目录代替该 identity。

## Fail-closed admission

production root 在创建 Runtime、Shell、writer、Skill child 或 local stdio MCP 之前必须通过
`loadProductionAgentConfig()`；它内部调用 sealed `admitProductionExecutionBoundary()`。
准入同时要求：

- flag 开启且 boundary 严格有效；
- boundary 与实际 Workspace 的 canonical key 一致；
- 仓库固定的批准 registry 对实际 OS release/version、architecture、Bun、backend 和入口给出
  精确 qualification；
- native probe 与 runtime resolver 共用 `readExecutionEnvironmentIdentity()`，并要求同一
  qualification 同时绑定 TUI 与 foreground CLI 入口证据；
- backend 按 filesystem、network、process-tree、child inheritance 逐维报告 `enforced`。旧 raw
  `PlatformCapabilityEvidence` 缺少新增可选字段时规范化为 `unsupported`，不得抛错或推断为已执行；
- production boundary 要求 sandbox 配置和 CLI/App runtime restriction 均未关闭，且当前不接受
  `full_access`；成功返回的 `ProductionAgentConfig` 把 sandbox 固定为 enabled，并携带
  release-approved qualification proof。

任一条件失败返回全 false capability surface，不进入审批。审批、`full` interaction mode 或
裸 shell fallback 都不能改变结果。

成功 surface 的 `network`、`process`、`write`、`shell`、`skillChild` 和 `localStdioMcp`
是彼此独立的能力轴，不得合并成一个“只要仍有 process 就全部披露”的条件。例如原生
`read_only` 可以保留受 sandbox 约束的 Shell process，但 `write=false` 仍必须在模型 disclosure
和 Runner dispatch 两层拒绝进程内 writer，`network=false` 同样拒绝进程内网络工具。两层门禁
都消费 Registry Capability Descriptor 的 declared/effective effects；Shell 的保守 `unknown`
descriptor 只由显式 `process + shell` surface 接管，实际 filesystem/network 继续由 native
sandbox 强制。[Agent Note 0118](../../.agents/notes/implemented/feature/2026-08-18-trusted-workspace-unrestricted-file-access.md) 的 governed in-process file read 不属于原生 process external-path capability：
`read_file`/search 可使用 `external_read`，而 writer 仍要求 surface `write=true`，外部 mutation 另需 exact
approval。process capability 不能替代该 Pipeline authority。

`read_only_only` 是独立受限 surface：registry 必须携带 digest 校验通过的非空工具 catalog；每个
工具 descriptor 仍固定 `workspace_read + network:none + process:false + write:false + externalPath:false`；
这里的 `externalPath` 轴描述原生进程 capability，不否定 [Agent Note 0118](../../.agents/notes/implemented/feature/2026-08-18-trusted-workspace-unrestricted-file-access.md) 的 Provider `external_read`。
其 capability surface 保留 catalog revision/digest、每个 descriptor revision 和完整 effect
contract，而不是只列 tool ID，并显式关闭 network、process、writer、Shell、Skill child 和
local stdio MCP。模型工具 disclosure 和执行 runner 都会把当前 builtin capability descriptor 的
revision/effects 与该 catalog 精确匹配；不匹配或动态 MCP 工具均 fail closed。进程 external path 仍拒绝，
governed file read 由 Provider scope 独立验证。技术
fixture evaluator 只返回 `technical_evaluation` 标记，且不从 App config
barrel 导出；production loader 只接受带 registry proof 的 `release_approved` decision。当前批准
registry 是空支持集，因此所有 production 配置加载都在返回可运行配置前拒绝；现有 TUI/CLI
仍是开发入口，不构成生产旁路。

## 单调组合与 identity

`tightenExecutionBoundary()` 只执行权限交集/限制收紧；不同 Workspace 禁止组合。解析后的
Workspace realpath、排序去重后的 host allowlist 和所有安全字段进入
`computeExecutionBoundaryDigest()`。字段、Workspace identity 或有效 allowlist 变化都会改变
digest，使旧 release evidence 失效。

## Network projection and durable admission

普通开发配置没有 sealed `ExecutionBoundary` 时，Service 在工具管线已授权的 `web_fetch` 调用中显式注入 `public` 机制策略，允许公开 DNS 主机及公开跨主机跳转。该策略继续复用下面的实际地址检查、连接 pinning 和 socket 前持久决定；缺配置、缺决定记录端口或 production 配置缺 sealed boundary 仍 fail closed。`public` 不属于 `ExecutionBoundary` schema，不用于 Shell／MCP 的封存权限，也不能替代已有 `off`／`allowlist`。组合与回归见 [Service owner](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/docs/composition-and-execution.md)和[开发期 Web 测试](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/test/runtime/web-development-boundary.test.ts)；取舍见 [开发期 Web 策略 Note](../../.agents/notes/implemented/bug-fix/2026-09-30-development-web-network-policy.md)。

存在 sealed `ExecutionBoundary` 时，Runner 总是派生不可变 `NetworkBoundaryPolicy`。
`networkBoundary=false` 只会把 policy 收紧为 `off`，不会回到开发期 `networkMode=allow_all`。开启后，当前
唯一具备透明逐调用执行层的网络工具是进程内 `web_fetch`：每次 robots、正文和 redirect hop
都重新校验精确 allowlisted DNS host，解析全部实际地址并拒绝 IP literal、loopback、private、
link-local、metadata 与 reserved range；transport 使用已批准地址的 pinned lookup，且不消费
proxy environment。RM-11 后 SSRF、robots、正文提取与 worker 实现由
`packages/builtin-runtime/src/web/` 拥有，App 只注入既有 network boundary fetch mechanism。
这里只承诺 host 级 admission，不承诺 URL path 隔离。

每个 allow/deny 决定都带独立 invocation/hop、policy/endpoint revision 和 digest，并在任何已
批准 socket 打开前通过 `network.admission_decided` 写入 Runtime。decision store、resolver 或
observer 不可用时返回 typed `controller_unavailable`；并发 sibling 不共享 receipt，某个 denial
或 controller failure 不会覆盖或取消其他 sibling 已持久化的决定。这些决定保存在对应 Tool Call，
Tool Result 只投影 policy revision、receipt digests 与失败码，不保存
响应正文。

远程 HTTP MCP 在下述 DNS/endpoint transport admission 之外，还必须对最终参数执行一次
deep-frozen bounded JSON/schema/secret inspection。该检查、argument digest 与协议发送共用 await 前捕获的
immutable JSON-safe 快照，调用方后续修改原对象不会改变 wire payload。secret、受保护 credential
path 或无法在固定预算内检查的参数直接发送零请求。这不是第二套 content-egress authority，
不签发 permit/nonce/ledger receipt；Tool policy/approval、transport admission 与 CredentialBroker 仍各自覆盖真实边界。

当前原生 backend 不向任意 Shell/Skill descendant 授予结构性直连网络边界。Remote HTTP MCP
具有独立的 transport boundary：
connection、inventory、resource、Tool、OAuth 操作均绑定 canonical Workspace、execution boundary
digest、run/profile identity、network policy revision、canonical endpoint/endpoint revision 与单次
invocation/tool-call receipt；实际 SDK fetch 对每个请求和 redirect hop 复用 network enforcer 的
DNS/private/allowlist/pinned-address 检查，并忽略环境 proxy。并发 sibling 不能复用一次 receipt。
但是当前 production TUI 没有可签发这些 receipt 的 App controller，因此仍在 Provider readiness
前 fail closed；这与当前空 production support set 一致，不是已经开放 remote MCP 的声明。

## Native filesystem projection

macOS Seatbelt profile 在生成任何 allow rule 前 canonicalize Workspace 与受控 runtime temp。普通受管 Shell 还可写入当前[任务临时目录](../../packages/agent/src/jobs/README.md#跨调用临时目录)，启动前复核原目录身份，禁止从该目录直接执行程序或映射可执行文件。此范围不包含其他任务的临时目录或整个暂存根。[回收时](../../packages/agent/src/jobs/scratch-recovery.ts)未确认停止的原 Job 必须由同一 Store、会话与任务的停止证明解除，过期时间不能代替证明。

[文件交付](../../packages/agent/src/tools/documents/README.md#跨轮工作副本)按当前执行身份核验最终链接。原件不可读时不自动替换为归档版本。
Hardened Shell environment从只读`/private/var/select/developer_dir`解析当前Apple developer toolchain，并把其
真实`usr/bin`置于sandbox PATH首位；不得通过`/usr/bin/git`的xcrun shim写入Seatbelt scope外的
`DARWIN_USER_CACHE_DIR`，也不得为该cache扩大系统临时目录写权限。
该环境必须在创建 sandbox 外层 Shell 时直接传给 Host spawn，不能只在命令 preamble 中覆盖；否则 Bash 会在 preamble 执行前消费宿主的 `BASH_ENV`，POSIX Shell 也可能消费 `ENV`。两者在 spawn environment 与 preamble 中都必须移除，使外层及其后继子 Shell 均不执行审批内容之外的启动注入文件。
Git linked worktree或external gitfile的Workspace内`.git`会指向canonical Workspace之外的repository metadata；
不能仅凭该文本扩大文件系统身份，也不能因它不是标准registered worktree就把只读操作伪装成repository损坏。
Builtin scope discovery 只解析 Git 实际需要读取的 canonical `gitDir/commondir`，不授予权限；普通 Workspace
Trust 不调用该解析。Service 在 sandbox preparation 中单独核验历史明确授权的 exact roots 摘要；没有授权、
解析失败或 identity drift 时提供零外部 root，但普通 Runtime transport 与模型会话仍可运行。
封存生产路径中，未获 metadata grant 的 linked worktree 不自动扩权；隐式 Git 读取返回沙箱错误，显式外部 Git 路径按已有 Shell scope expansion 审批。
该路径的已授权 roots 在 Seatbelt 只增加 `file-read`，不授权 primary
working tree 或外部 metadata 写入。开发期 Native Shell 的只读视图另按下文 broad read scope 投影；Workspace trust 仍不能推导 Full 或批准命令。
每次 invocation 使用独立的 `0700` runtime directory；executor 在返回前先请求终止已跟踪的
process group，未确认退出时结果 fail closed 并保留 runtime，确认后再以不跟随 symlink 的物理
遍历恢复 hostile mode/BSD immutable flag 并删除该目录，删除不能确认时同样 fail closed。最后一个
invocation 还会用不递归的 `rmdir` 回收空的共享 runtime 容器；并发 invocation 使容器非空时该步骤
安全跳过。并发调用不能共享 invocation 目录，writable temp 也不进入 executable-map
allow root。`workspace_write` 只允许 Workspace 与该 runtime root 写入；`read_only` 不允许 Workspace 写入。
Service composition 对无 release-pinned `ExecutionBoundary` 的开发期 Native Shell 选择 `broad` read scope：Seatbelt 放开文件读取但不放开可执行映射，批准 IP 网络也不开放 Unix socket；bubblewrap 只读挂载主机根目录、再覆盖允许写入的 Workspace/runtime 与隔离 `/tmp`，并遮蔽 Host-control 根。带 release-pinned boundary 的封存生产路径选 `restricted`，只读取 Workspace、runtime、显式系统／已授权外部 roots；默认范围外的读写和 symlink escape 继续拒绝。Windows development restricted-token 的普通用户读取能力维持现状。两种 read scope 都不扩大非 Full 写入、网络、进程或宿主 ACL／TCC。
若 Policy 对 exact invocation 依据完整 effects/scope facts 密封
`filesystem=full_access` scope，则可访问 Workspace 外敏感 identity，native profile 不再
按名称二次拒绝；网络、进程、资源和真实宿主 ACL/TCC 边界保持不变。
按 [Agent Note 0131](../../.agents/notes/implemented/simplification/2026-08-24-whole-workspace-sandbox-admission.md)/[Agent Note 0135](../../.agents/notes/implemented/simplification/2026-08-24-mode-aware-workspace-authorization-boundary.md)，canonical Workspace 是完整授权身份：Policy、Seatbelt、bubblewrap 与 Windows runner 不得因
`.git`、Agent/MCP 配置、credential、shell profile、隐藏名称或大小写别名对内部成员追加 deny；
Shell child 继承同一整 Workspace scope。`checkDangerousPaths()` 接收 canonical Workspace，把可证明位于其外的
固定 credential/persistence/system identity 分类为 `sensitiveExternalAccess`，按 [Agent Note 0133](../../.agents/notes/implemented/feature/2026-08-24-mode-aware-sensitive-external-authorization.md) 进入模式感知授权，
不再生成永久 deny；关键 destructive
command 仍由独立规则硬拒绝。
Building 阶段内，Policy 对可证明只作用于该 Workspace 的结构化文件 mutation 直接授权；native profile 仍执行
相同 workspace scope。raw Shell（包括 Git）在 Workspace baseline 内 direct；已知 external/sensitive scope 才按
Accept Edits exact approval、Auto 三态审查或 Full direct 路由，并在获批后按 effects 为该 invocation 密封 filesystem scope。
Planning 非 Full 使用 Workspace read-only baseline direct，已知扩 scope 进入同一 approval route；Planning + Full
仍直接执行 Full scope 并保持 Plan lifecycle。该规则不改变结构化只读 capability 的 phase 资格，hard deny 仍不可覆盖。
Seatbelt 的 `#"..."` regex literal 直接消费正则反斜杠；profile generator 必须只转义该 literal
的引号 delimiter，保留 `\.` 等单反斜杠 regex token，不能复用普通 Seatbelt string literal 的
反斜杠转义。生成器测试同时要求单反斜杠模式存在、双反斜杠模式不存在。

密封配置还会从同一份 path evaluator 编译两种投影。每项访问都携带 canonical target、未 realpath 的
lexical Workspace identity 与 `read`/`write`/`execute` operation；最近存在祖先先经 realpath，尚未创建的
后缀再拼回。文件 read evaluator 对有效路径 allow，Policy 对敏感 external direct read 或任何 external recursive
search 要求模式感知授权：Full 直接授权、Auto 三态审查、其他模式 exact approval；Workspace 内 write/execute 对全部名称 allow。该 trusted-Workspace
规则在 Windows 和 macOS 相同，不能因为名称看似 `.git`、`.env` 或其他受保护 execute identity 而拒绝
已授权的文件工具 mutation。Workspace 外 write 在 Full 直接授权、Auto 三态审查、Accept Edits 请求 exact
approval，并在获批后形成 `approved_external`。
execute/process 投影只把 Workspace 外路径作为非 Workspace identity；Workspace 内 additional deny、
allowlist 或 protected-looking name 不得缩小信任根。PS-01 后 Tool Pipeline 在 grant 签发前固定 evaluator revision，Local Provider 验证 canonical
Workspace、path scope 与 no-follow target identity；批准后的文件 mutation 不再重新应用 execute deny。
`read_file`、`write_file`、`edit_file` 和 search spec 通过
结构化 path-access 声明接入；Registry conformance 从完整 builtin tuple 派生所有
`filesystem!=none` spec。没有通用 path hook 的 `read_plan`、`read_skill_reference`、
`shell_execute`、`task`、`activate_skill` 必须分别登记由 typed Plan Artifact、Skill reference
allowlist、native sandbox、child Harness 和 compiled inline/fork adapter 接管的闭合例外，因此新增
filesystem builtin 不能静默遗漏 evaluator。workspace-wide search 不按 protected 名称剪枝；`.gitignore`
只作为搜索语义。文件读取即使没有外部 mutation approval也可使用 `external_read`。

Seatbelt profile 只把共享固定目录/文件集合投影到 Workspace 外身份；Shell 的命令字符串扫描不再是权威 gate。
production execution surface 或 evaluator 任一缺失时，Runner 在任何 builtin adapter I/O 前拒绝。
普通 Task child 与 forked Skill 的文件工具都继承父级同一 `taskConfig` evaluator。local stdio MCP
manager 可接收同一 evaluator，并在 transport construction 前以 `execute` operation 拒绝
outside cwd 与 path-like executable，再把 canonical cwd 和 path-like executable identity
交给 transport factory。sealed transport identity 固定把 `localStdioMcp=false`：在存在真实
sandbox-backed stdio factory、argv/runtime pinning 与 native child inheritance conformance 前，
即使 capability surface bit 被错误设为 true 也以 `transport_denied` 拒绝，生产不会构造本地 child。
typed Git/worktree controller 仍是共享 checkout / worktree placement 的 App 授权主体；模型 Git
operation 仍按 Tool Policy 走下述 broker，但 sandbox 不再以 `.git` 路径名阻止通用 Workspace process。
文件访问不获得 Git transaction/locking 语义。

### Governed Workspace filesystem seam

PS-01 将进程内文件工具的 production filesystem authority 固定到
`LocalWorkspaceFilesystemProvider`。Execution boundary 与 Policy 先确定 canonical Workspace、path-policy
revision、effective effect 和 mutation 批准范围；Tool Pipeline 在 invocation/attempt durable ack 后把这些
事实密封进短时 grant。Provider 验证 `workspace_only | external_read | approved_external` operation scope 与
target identity；`external_read` 只允许 observe，`approved_external` 只来自 durable approved mutation。
Provider 不读取 mode、Policy 或 App 配置，也不能扩大授权。

mutation 的 prepare 只捕获 lexical/canonical/no-follow identity 与 preimage，保持零写入；私有 preimage
Artifact 和 `capability.filesystem_mutation_ready` 精确 ack 后才存在 single-use commit grant。commit 前
identity、preimage、expiry、cancel 或 final check 前的 symlink swap 任一不匹配都保持零文件写入。Unix
发布消费 pinned parent descriptor；final check 后的 parent swap 不能越界重定向，若因此失去 lexical terminal
certainty 则属于 commit-unknown。Windows 在 handle-relative backend 验收前 write/edit fail closed。不得尝试
旧 adapter 或 Local 二次 dispatch。旧 file/search 实现只存在于
`tests/helpers/` 差分 oracle；Fake deny/crash 也没有生产 fallback。该 seam 没有新增 feature flag，也不
改变 Runtime format epoch。

### Governed Sandbox execution seam

PS-02 将 confinement preparation 固定到 protocol-first `SandboxExecutionProvider`。RM-13 后该私有
Provider contract 的物理 owner 是 `packages/runtime-spi/src/sandbox-execution-provider.ts`；
`packages/builtin-runtime/src/sandbox/` 拥有 backend、protected-path、network、grant 与 Local Provider
领域语义，`packages/runtime-host/src/` 拥有唯一异步进程创建 primitive、POSIX supervisor、进程树终止和
有界 output drain，`apps/kite-service/src/sandbox/` 是唯一 native/host-shell availability composition root。已删除的
`src/protocol/sandbox-execution-provider.ts`、`src/core/sandbox/**` 与
`src/core/execution/sandbox-execution/*` 不得恢复为兼容 owner、实现或 spawn 路径。

Policy、approval 与
ExecutionBoundary 先冻结 canonical Workspace、精确 argv/command digest、network/filesystem mode、资源限制、
protected-path revision 和 cancellation correlation；allocating Local Provider 只有在 Tool invocation/attempt
与 `capability.sandbox_preparation_intent_recorded` 都 durable ack 后才收到 sealed prepare grant。Provider
只返回 immutable data-first plan、backend capability evidence 与 cleanup handle，不拥有 Runtime Event、State、
Policy、approval 或 process spawn。

prepared consumer 必须区分“要求后端强制的限制”与“用户已经批准移除该维限制”的 development scope。
POSIX 的 `workspace_only/read_only` 与 `network=disabled` 继续要求对应 backend evidence 为 `enforced`；
`filesystemMode=allow_all` 与 `networkMode=allow_all` 则是 exact invocation 已密封的 unrestricted projection，
不能再映射成 production `filesystem.full_access` 或 `network.allowlist` evidence 并二次拒绝，也不能据此把
这些 production evidence 标为 `enforced`。Windows lower-assurance V6 development path 同样消费其已声明
scope，但 `network=allow_all` 仍必须与同一次批准的 `filesystem=allow_all` 配对。command identity、grant、
expiry、durable lifecycle、backend digest 和 hard deny 的全部复验保持不变。

Pipeline 把 private preparation Artifact 与 `capability.sandbox_preparation_ready` durable ack 绑定后，Runtime
consumer 才能单次消费 plan。consumer 在 spawn 紧前重验外层 invocation 的 tool call、capability revision、
effective-effects/admission、Workspace、attempt 以及 preparation/ready/dispatch/plan digest、expiry 与
cancellation；`cwd` 必须等于冻结的 canonical Workspace。backend discovery 只返回静态候选，bubblewrap/cgroup
等真实 usability probe 只能在 allocating intent durable ack 后由 Runtime lifecycle consumer 调用。consumer
负责 durable identity/plan 重验并把已批准 argv 交给 Host；只有 Host process supervisor 可以实际 spawn，
并负责 timeout、bounded output drain 与 descendant cleanup。Builtin Provider 不能通过异常、不可用或 cleanup
失败回退到第二个 process owner。

启用沙箱的异步 Managed Shell 必须在准确 supervisor-started 持久确认之后才能返回运行句柄；该确认只证明交接，不证明命令已经成功完成。Preparation 与 dispatch 仍要求活动 attempt。原 Tool receipt 成功交接运行句柄后，仅准确 Shell invocation／attempt 和已确认 supervisor 可以继续记录该进程的收尾证据，不扩大新派发资格。已获准的显式 Host Shell 分支不制造沙箱 ACK。Service 接线与 Native 确认失败时零 GO 的回归见 [执行 owner](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/docs/composition-and-execution.md#准入到执行)。

POSIX allocation 把 host-only `controlRoot`（socket、lock、identity）与 sandbox-writable `dataRoot`（TMP/cache）
放入两个独立 private base；profile/bind 只能包含 data root。即使 full-access 已授权用户文件系统，macOS
Seatbelt 也显式拒绝整个 control base，使当前及
并发 invocation 的 Host-control identity 都不可见。目录创建、权限与递归
删除通过 no-follow/pinned descriptor 交叉验证，确认完整后代退出后先删 data、再删 control 和 allocation；首个
合法 control connection 被接收后立即停止 listen。cleanup 失败保持同一 disposal/abandonment intent 为 pending，
记录 `lastFailure` 与递增 attempt；下一次 recovery 至多执行一次新 attempt，不重新 prepare/spawn，只有成功 receipt
才进入 completed。Fork 不复制任一当前或历史 named snapshot 中仍 pending 的 cleanup authority。

Windows development allocation 使用 preparation digest 派生的单一 runtime directory。无论 prepare 在 ready 前失败，
还是已 ready 的 invocation 在 dispatch 前中止，consumer 与 Windows executor 都必须在签发 cleanup grant 前或
receipt 确认后的收尾阶段清理并确认该 exact entry；两者复用同一 no-spawn cleanup routine，避免 allocator 返回的
real path 与环境临时目录的别名造成执行成功后被误报为 cleanup failure。其路径从最近存在祖先 canonicalize 后按临时根的 direct-child 规则验证，并在同一 canonical 临时根下以
固定 basename 删除，避免 macOS `/var` 与 `/private/var` 别名把合法 cleanup 误判为越界。base 自身为 symlink
必须拒绝。cleanup 或 receipt 未确认时必须保持
fail closed。executor 已删除 exact entry 且最后一个 allocation 同时回收空 runtime base 时，随后 Provider 的
同一 exact-entry reconciliation 是已确认的幂等成功，不得把缺失 base 误报为 cleanup failure。
Runtime allocation descriptor 在平台提供数值型 `process.getuid()` 时额外比较 owner UID；该 API 不存在时
不得把 `undefined` 当作 owner mismatch，而是继续依赖 no-follow、file type、link count、dev/inode 与平台 ACL
边界。唯一 owner 例外是 `tmpdir()` 本身为 root-owned、sticky directory；受管 base/allocation/control/data
仍必须归当前 UID 所有。Windows/Linux CI 必须复测这些分支，不能因宿主 API surface 或共享 temp root 差异在
Provider dispatch 前误拒绝合法目录。
`cleanupConfirmed=false`，不得 host fallback 或把调用标为已清理。

Linux bubblewrap 的候选 hard-count contract 已固定 Runtime 生成的唯一 systemd scope unit、`--unit=...`
argv 与 strict path/kill/empty candidate parser；但当前 dispatch record 尚不能在 GO 前 durable ack 实际
ControlGroup identity，也不能持久化 empty receipt。故 Local Provider 对 `maxProcessTreeTasks` 继续
以 `cgroup_pids_cleanup_authority_unavailable` fail closed，不生成可执行 cgroup plan；consumer/recovery
不会把 GO 后的临时观察或 systemd unit 消失推断为 cleanup success。Provider 仍不执行 systemctl 或其他
spawn；待 lifecycle 能 durable 绑定 scope 后才可接入 Runtime verifier。

当前 Darwin Seatbelt 无法证明 `setsid`/detached descendant containment，因此 allocating preparation 继续以
backend unavailable fail closed。Windows development backend 的 deterministic runtime cleanup 只证明其 exact
allocation lifecycle，不替代 handle-relative workspace mutation、structural network 或 production qualification。
Linux bubblewrap workspace-scoped 路径是唯一可继续收集 containment 证据的候选，但当前 production support set
仍为空；未在本平台执行的 native path 不算 whole-workflow 证据。旧 Windows direct executor 和旧 Core ToolSpec 裸
`shellTool` fallback 已删除，Fake deny/crash 不调用 Local 或 host fallback。该迁移没有 feature flag，也未改变
Runtime schema v26 或 `kite-runtime-modularization-v1-2026-08-19` format epoch。

Darwin 的 supervisor negative conformance 由
`apps/kite-service/test/isolated/exclusive/execution/posix-supervisor.test.ts` 实际创建 `setsid()` session descendant；PGID 终止后
`cleanupConfirmed` 必须保持 `false`。恢复同样传递 `descendantContainmentProven=false`，所以只终止已绑定
supervisor group 不会伪造完整后代清理 receipt。`launchd.plist(5)` 的 `AbandonProcessGroup=false`
只覆盖同一 process group，`sandbox(7)` 的继承语义不提供生命周期 authority；在 macOS 没有可验证的
kernel/launchd/descriptor-owned descendant authority 前，Seatbelt allocating 继续 unavailable。

### Git 通过 Shell 执行

`git_inspect` 已从当前 Builtin catalog 和 Service 工具路由退役；文件工具迁至 filesystem module，继续保留原 operationId 和持久 provider identity。Agent 的 Git 请求使用 `shell_execute` 的现有治理路径。

专用 Broker 实现、Git mechanism/SPI、配置与资格字段已退役。release probe 继续验证普通 Shell 的 protected path 与沙箱边界，不再发布专用 Git 能力资格。

Seatbelt 不再由 `brokeredGitFeatureRevision` 或 Git 命令名决定是否读取用户 `.gitconfig` 或 `.config/git/config`。开发期普通 Shell 使用 broad read scope，可在宿主权限允许时读取这些配置；封存生产 Shell 仍仅按明确 scope／已授权 roots 投影。`policy_proven_read_only` Shell 的中性 HOME、Git config 禁用规则不变。

按 [Agent Note 0136](../../.agents/notes/implemented/simplification/2026-08-24-mode-governed-shell-without-command-allowlists.md)，direct `git status`、无 patch `git log` 和其他 raw Git invocation 都先按当前 mode 审查；闭集
classifier 不再产生免审授权。批准后，匹配 [Agent Note 0134](../../.agents/notes/implemented/simplification/2026-08-24-closed-read-only-git-shell-grammar.md) grammar 的 status/log 仍可使用 hardened Shell
environment，由 preparation 在POSIX使用中性`HOME/XDG_CONFIG_HOME`，固定关闭system/global config、prompt、pager、
optional locks与repository fsmonitor，并且不从Runtime环境注入`GIT_EXTERNAL_DIFF`；空字符串会被Git当成待执行的
空helper，不能用于关闭。其他 Git 使用普通获批 Shell environment；remote、external target 和无法证明的 effects 继续作为
reviewer 与 sandbox scope 的结构化事实。

Builtin 现在从原始命令和 Provider 解出的封印 argv 重新取得上述闭集环境事实，不依赖 App 传入 `executionTrust` 才硬化。Full 继续保留已批准的 `allow_all` 文件／网络范围，不与只读信任标记组合；命中分类时仍选择可信解释器、中性 HOME／Git 配置环境。Planning 只读文件范围也不自动签发命令只读标记。POSIX、Windows preparation 与获批 host Shell 的环境选择使用同一 Builtin 分类；当前本机回归覆盖 Full scope 保留、真实环境投影、未命中命令与伪造标记，不能替代 Windows 实际受限进程资格。
普通 Shell 的 Planning、关键系统 destructive 和 capability admission 继续独立治理；不按 raw Git token
强制转交已退役的 `git_inspect`。开发期 Git config 的读取来自通用 Shell read scope，不来自 Broker revision 或 Git 特判。

`createSandboxExecutor()` 已从 production 入口删除；同名函数只存在于
`tests/helpers/sandbox-executor.ts` 作为原生行为 oracle。Builtin catalog entry 也不接受裸 `shellTool`
fallback。TUI 与 foreground CLI 只组合 `composeAppSandboxExecutor()`；按 [Agent Note 0119](../../.agents/notes/implemented/bug-fix/2026-08-18-acknowledged-host-shell-availability-fallback.md)，其决策为
`sandbox | host_shell | denied`。`host_shell` 只接受已经过 Policy/approval、durable Tool attempt ack 的调用，
并且只能在用户命令启动前的 startup unavailable，或 typed `backend_unavailable + pre_dispatch +
cleanupConfirmed` 后选择；缺 Runtime identity/lifecycle 的 App executor 直调继续拒绝。

### Unified sandbox startup and denial

TUI 与 foreground CLI 共用 allocation-free startup discovery。discovery 只返回静态 backend
candidate，不运行 bubblewrap/cgroup/native runner probe，也不分配 runtime directory。真实
usability probe 只能在 Tool attempt 与 sandbox preparation intent durable ack 后由 Runtime consumer
执行；Provider 仍如实 fail closed。若结果是 typed pre-dispatch backend unavailable，且 abandonment/disposal
receipt 已确认，App availability composition（包括唯一 prepared Shell port）才会为同一条已获准命令初始化
并执行唯一一次 host Shell attempt。

当前 Darwin Seatbelt 因无法证明 detached/session descendant containment 而对 allocating
prepare 返回 unavailable；Windows restricted-token 保留 protocol V6 preparation/runtime codec，但在
handle-relative/no-follow runtime cleanup 未完成前同样 unavailable。Linux bubblewrap 是唯一继续
收集 native PID namespace/cgroup/descendant-exit 证据的 candidate，仍未进入 production support set。
请求 `filesystemScope=full_access` 会暴露 host-only control root，因此也 fail closed。

用户命令在获准后至多执行一次。native command 可能已经启动、non-zero exit、timeout、cancellation、
cleanup unknown/failure 或 runner failure 时都不得以非沙箱方式重试。sealed surface 没有 Shell、请求
`filesystemScope=full_access`、network allowlist 无法兑现或独立 Policy 判为高危时，App 保持 `denied`。Host fallback 是
unisolated availability，不是 native qualification；qualification/probe 不能在后台把已拒绝 executor
提升为可运行权威。

`packages/builtin-runtime/src/sandbox/process-tree-capability.ts` 是 native process-tree evidence 的唯一分离投影；
已删除的 Core 路径不得恢复为兼容导出：
`hardCountLimit` 需要具名 limiter mechanism 与 native conformance；`terminationCleanup` 只表达
终止后残留确认。process group、PID namespace、Windows Job termination 或清理成功都不能单独
产生 `processTreeLimit=enforced`，所以 Seatbelt、bubblewrap 与 Windows `none` 均保持
hard-count `unsupported`，production surface 在 admission 阶段全关闭。Windows
`windows_restricted_token` 只在 `JOB_OBJECT_LIMIT_ACTIVE_PROCESS` 真实生效（第 N+1 个进程创建
失败）且 Job 清空确认后投影 `windows_job_active_process_limit=enforced`；这不改变空支持集。
raw artifact 同时保留 `hardCountMechanism`；旧 V1 artifact 缺失时按 `none` 解释，
不能从 verdict 反推机制。通用布尔 projector 不从 sandbox barrel 导出，release producer 只能
读取当前保守投影。

## App-owned writer placement and status

`apps/kite-service/src/workspace/worktree-controller.ts` 是唯一拥有 Git/worktree authority 的 typed Service
controller。共享 checkout 默认只读；只有用户在场且显式选择的 foreground TUI writer 可使用当前
checkout。D-09 继续排除 foreground Headless CLI writer；后台、定时、无人值守、并发和委派 writer
只有在 controller 开启时才可进入 identity-bound worktree，创建失败不得回退共享 checkout。
controller 要求 clean、精确 40-hex baseline，使用持久单 writer lease、opaque Runtime binding 与
ownership nonce；branch collision、Git/磁盘失败、crash recovery identity 不匹配全部 fail closed。
cleanup 只移除 identity 验证通过且 clean 的 controller-owned worktree；dirty、conflict、operation
lock 或 identity drift 都保留现场供人工恢复。它不 push、merge 或删除 branch，并关闭 checkout
hooks。

`apps/kite-service/src/release/execution-status.ts` 只投影已经通过 Service config 与 Builtin/Host production admission 的有效状态：实际
sandbox backend/availability/fallback、filesystem scope、network mode 与 host 数量、protected-path
policy、controller worktree 状态以及 capability 的 typed disabled reasons。它不暴露 Workspace
路径、host 名、process limit、qualification proof 或完整安全 profile，也不产生 capability。
TUI 的 `/permissions` 只用于选择 interaction mode，不显示或授予 production boundary；CLI
`--execution-status` 在创建 Runtime、MCP 或 Skill 前输出状态并退出。CLI 直接启用
`executionBoundary`/`networkBoundary` 会在参数解析阶段拒绝，显式 `false` 仍可单调收紧。

运行中的 `/permissions full` 仍不构成 production boundary admission。它必须在 Kernel 的 live-control
事件入口重新验证 Full-qualified sandbox；失败时不改变 Runtime authorization 或 interaction mode。
> 路径同步：执行边界引用当前无版本命名的 runtime state/store 文件；格式版本继续作为数据 metadata。
> Capability boundary synchronization: sandbox recovery now imports capability digest helpers through the Builtin capability subpath rather than the root barrel.

## 受管脚本的执行边界

[受管任务](../../packages/agent/src/jobs/static-preview.ts)按授权快照核对运行时和目标。Windows 常驻 HTTP 处理器与单次脚本均由独立 Rust 入口在 AppContainer 内启动。宿主保留监听套接字和文件句柄，解释器不能通过管道申请新能力。单次脚本必须有停止证明方可发布结果。服务停止和入口重载等待原进程结束。没有确认清理时保留未知状态，不改用普通 Shell。开发任务的成功不构成完整生产平台资格。

开发服务的热更新复用原回环监听器，限定来源、随机路径及协议。Vite 和 Pages 另外核对服务令牌。浏览器不能通过该通道向脚本发送命令。宿主按原有 Files 范围复核源码，停止时撤销连接和更新队列。小批量变更只作用于本 Job 的来宾内存，不写入宿主项目或其他任务的依赖副本。

macOS Seatbelt 将脚本副本明确列为只读根，包括创建和删除。Next.js 原生开发处理器单独允许一次性 .next 子目录缓存，原生编译器只能来自快照中核对过的包。默认配置的 webpack 开发包使用独立的随机基路径，浏览器开发脚本允许 eval，其他入口不修改脚本策略。

Windows Files 使用相同的目录遍历权限打开和创建父目录，保留原句柄、禁止删除共享及私有 DACL。创建后仍相对原父句柄发布，失败时不改用绝对路径或自动重试。Windows Server 2022 和 2025 均执行此检查。

Windows 项目依赖的同目录批读仅对开启读取保护的 Files 实例可用。批内不回调 JavaScript，原目录链保持禁止删除共享。批次两端复核卷根、工作区及每级目录的身份和路径，对工作区及子目录另核对原所有者和变化时间。文件仍逐个从父句柄打开和验证，未通过全批检查不能交给来宾。捕获中断或关闭状态不确定时不换路径重试。

只读依赖的索引和原始捕获保存在宿主内存。已经物化的普通依赖可在受限临时目录中短时独占复用，必须重新验证当前授权和完整内容，不保留任何原进程授权。复用键包含工作区身份、会话、当前授权叶子和有效范围、显式授权、保护路径、入口、执行器及编译模式。每次在 Rust 复核依赖目录，索引缺失或变化时重新列举。无论索引是否命中都严格打开所选原文件，检查文件身份、长度、修改和变化时间、所有者、链接数和最终路径。命中后再校验保留字节摘要；原生扩展必须重读。摘要不匹配、结果不确定或取消均停止。进程只留最近一次完整捕获的普通依赖，90 秒无新捕获即失效，调用方得到独立缓冲区。没有持久化可写目录、跨任务授权或解释器复用。

虚拟文件路径不增加权限。宿主只将受限捕获的普通依赖打包，每次从当前已验证字节重算内容标识并检查包摘要，来宾只读打开独立磁盘 ZIP，源码单独位于内存层。物理路径仍受 OS 强制隔离。仅已核验运行时的纯脚本和无原生扩展的 Pages 渲染器可选择此路径。原生模块、代理脚本、Vite 和 App Router 保持原受限实现。失败不会自动在另一实现重跑。

分卷复用只避免重复压缩，不能跳过当前 Files 身份及权限核验。宿主和来宾都核验分卷字节，取消不提交半成品。文件替换或包路径变化后按新的内容重建所需分卷。没有对用户设置目录监听或赋予后台进程访问原工作区的权限。

离线项目的静态文件选择只会缩小已授权的传输集合。图不明确时在首次执行前沿用原受限视图。静态选择不承担安全隔离，来宾启动后缺失模块按原错误返回，不切换执行路径重放。

间接 require 在项目第一次捕获时就保留原授权内的依赖，动态调用不通过重放或扩大范围恢复。原绑定、预算、保护路径及进程级隔离不变。

macOS 和 Windows 的受限物理依赖都使用单槽独占租约，空闲上限 90 秒。前者由 Files 核验临时树并逐项比对，后者由 Rust Runner 固定文件并验证全树摘要。缓存污染中止本次启动，不能在同一业务调用内按失败结果重试。

Windows 单次项目的解释器租约和依赖租约互相独立。只复用一个文件，不能复用旧进程或授权。解释器副本在新隔离目录中由当前执行器完整核验，原件同时重验，审批策略不读取缓存状态。

macOS 默认 Shell 的 guardian 核实宿主已绑定的 Files 伴随组件路径、清单和摘要，通过 [Rust spawn_owned](../../native/process-sandbox/src/mac.rs) 在原 launchd coalition 内启动现有 Seatbelt 命令。保留原 PID、非阻塞输出、取消与确认回收，不能以测试进程组替代 coalition。

[通用进程库](../../native/process-sandbox/README.md)的资源对照夹具提供独立的宿主内部契约。只有调用方已授权的单个执行映像、只读资源和新建工作目录可以进入。执行前按当前范围复核私有副本，子进程沿用原隔离，监听请求尚不受支持，拒绝后不换执行器。该库尚未接管默认 Shell，不能将原生夹具通过视为产品审批或网络验收。

通用进程的断网、禁止监听、受管回环服务是不同约束。若要求绑定阶段就失败，Windows 后端拒绝启动，macOS 通过 Seatbelt 执行。受管回环尚未接入新入口。

通用进程准备与内容复核在每个文件和每个 64 KiB 块之间检查取消。检查未通过时不启动程序。Windows 临时根在创建时指定受保护的用户独占 DACL，租约根和内容重新核验所有者。失败的资源对象需关闭后由新授权重建。

通用执行器使用 stdin、stdout、stderr 三条独立管道。输入最多 8 MiB，输出按调用共用最多 64 MiB 的总预算，超出即停。Windows 默认 Shell 复用相同的 Rust 身份派发和三句柄启动原语，仍通过原 Job 流和持久回执提供后台续读、取消及终态，未把直接调用库视为公开工具。

流式输出通过有界队列非阻塞投递，关闭或积压时停止，进程结束后最多等待 2 秒确认管道工作线程。未启动的输入校验失败、复核取消，以及确认结束和完整清理的输出预算错误允许复用原资源。完整性或回收未知仍隔离。macOS Shell 对原路径读写范围和指定代理端口使用共享 Rust 策略，受管服务与代理均核对实际绑定地址。

CONNECT 只接受通过共享 Rust 检查的 ASCII 域名及 443 端口，DNS 后仍复核全部地址，代理凭据不跨 Job。

macOS 代理的 Seatbelt 出站授权限定为 localhost 指定端口的 TCP。端口过滤不提供对端认证，不能由此开放任意来宾监听或其他网络。

Windows 默认 Job 对有界控制台调用复用通用 Rust 启动与回收，按[Windows Shell 执行边界](windows-shell-sandbox.md)约束输入和交付。仅宿主授权的 Auto Job 可进入，原请求、根、操作数与映像均进入派发摘要。普通受限令牌的网络提示不作为解除确认的证据。
