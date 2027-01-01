# Production execution boundary contract

状态：active

读取时机：修改跨包执行准入、文件与网络范围、原生派发、回收或发布验证时。

验证：`bun run check:pre-release-architecture`、`bun test packages/agent/test/isolated/files/files.test.ts packages/agent/test/isolated/jobs/confined-shell.test.ts tests/isolated/unified-agent/native-runtime-protection.test.ts tests/isolated/unified-agent/unified-platform.test.ts`、`bun run typecheck`；对应owner与平台范围见[当前边界](unified-agent-boundary.md)。

## 当前 V1.3 边界

[受管 Shell 重构](../plans/2026-12-31-shell-execution-and-delivery.md)记录已接入的执行和交付边界及仍待完成的 Windows 原生验收。本页说明当前约束。

macOS [Seatbelt](../../native/process-policy/src/seatbelt.rs)统一生成受限执行规则。Windows [原生程序](../../native/process-sandbox/src/system_image.rs)按授权区分原目录、独立工作目录及解释器执行。授权判断与资源执行分开，审核不得扩大原范围。

当前 macOS 默认 ProcessService 装配宿主 Shell，保宿主工具链、HOME 和广泛读取；普通 Tool/Job 分别授权。正式 Shell 默认 Workspace 写/无网络，请求明确的外部写或联网后经三策略授权。首次 Job.start 的独立 filesystem/network 范围仅来自最终 markDispatching 接受的根/子 Agent 快照，父子逐维取更窄值；Full 也先执行固定危险拒绝。实际 Profile/coordination 拒读写映射、runtimeAssets/解析资产只读及保护祖先 unlink 拒绝保持；network=none 拒绝 IP/Unix，Workspace+Internet 仍拒 Unix bind/outbound，temp native exec/map 拒绝。未知脚本只在实际批准范围执行，不因失败扩权重放。完整路径和边界归[Jobs owner](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)，调用者及审核归[Service owner](../../apps/service/README.md#默认-shell-装配)。

[普通 Shell Job 准入](../../packages/agent/src/execution/interactions.ts)中，默认 Auto 直接执行已获准的普通操作。命中危险效果或需要额外作用范围时，按[危险 Shell 授权](authorization.md#新运行的宿主授权与危险-shell-审核)处理。审批器不提供工具、业务回复或人工确认入口。拒绝只结束本次调用，[结果投递](../../packages/agent/src/shell-result-presentation.ts)从对应未派发 Job 提取原因和建议，不把审批拒绝误报成用户拒绝或进程失败。

Shell 由[执行运行时](../../packages/agent/src/execution-runtime/README.md#网络与服务)推导网络范围。受管请求仍核对目标和归属，普通进程按已接纳的范围执行。证书错误不触发扩权。

[macOS 运行时恢复](../../packages/agent/src/execution/dispatch/job.ts)在同一活跃 Job 中保留输出游标和取消关系。初次沙箱进程明确失败且监督结束，或宿主证明项目测试副本超限且未启动进程后，按[独立恢复审核](authorization.md#新运行的宿主授权与危险-shell-审核)作一次新的决定。局部补权仍使用 Rust 编译的 Seatbelt，按已批准的读写、可执行文件和网络范围启动。原生启动前再次核对本次批准的资源范围。嵌套隔离、应用运行资源或系统服务拒绝、沙箱扩展限制以及项目测试副本超限无法靠局部授权满足时，才允许受监督的当前用户进程。首次派发快照和引用保持原值，另存首次结果、输出分界、审批和第二个进程引用。恢复失败或第二次结果未知均不会再启动。

[运行时](../../packages/agent/src/execution-runtime/README.md)按会话和执行 ID 管理启动及回收。受管预览按实际绑定登记，工作树切换后不能借用别的绑定的端口。普通进程按原身份观察监听，程序输出的 URL、端口数字和历史进程记录均不能授予访问或终止权限。

macOS Auto 在选定执行路径前核实[危险操作](../../packages/agent/src/permissions/shell.ts)。Git 子命令和文件名可能同时形似副本的输入和输出，但私有副本没有仓库元数据，也不能发布删除。真实 Git 变更、复合命令中明确的删除及可识别的内层删除在原工作区沙箱的授权范围内先审后执行。审批失败或拒绝时不派发，副本失败也不会重试到原目录。一般测试和构建仍在离线副本运行。[实际派发测试](../../apps/service/test/isolated/shell-review.test.ts)

Windows 桌面配对 Service 对可选的目录检查设置等待上限，超时不接管迟到结果。静态展开仅引用已知本地安装位置和受支持的用户目录、搜索路径变量。以继承环境为先，使用当前令牌的系统和用户环境补充缺少的变量及本地搜索目录。只有选定解释器后才静态解析其用户配置，配置不能选择解释器或扩大沙箱权限。发现过程不运行配置命令，不向模型传输配置文件。

Windows 和 macOS 普通 Shell 继承[配对宿主环境](../../apps/service/src/paired.ts)，不按项数、环境大小或单值长度裁剪。Service 保留运行时加载选项的控制，局部执行环境仍适用原来的文件、网络与临时目录策略。默认宿主在授权前[隔离其他项目的仓库和工具状态](../../apps/service/src/workspace-shell-environment.ts)。由默认宿主验证并单独绑定的随包工具目录保留在 PATH 中。该规则不扩展到父目录、其他项目的工具或其他变量。授权和实际启动使用相同的会话执行根版本。恢复时只考虑该会话截至所选代次的工作树记录。受管脚本、插件和可信辅助进程的专用环境不因普通命令的继承规则改变。

macOS 桌面启动时，Service 从启动环境和用户自己的 Shell 配置中静态提取搜索路径与安装位置，按[本机安装目录](../../apps/service/src/macos-tool-directories.ts)核对可执行文件和别名实际目标，不执行初始化脚本，不将配置原文交给模型。不以项目脚本或工具输入指定安装根。宿主安装位置由可信环境提供，工作目录决定可操作的项目或暂存文件。两者分别核实。工具链版本别名在隔离环境内解析到实际安装目录，程序和配套库按启动身份校验。系统拒绝执行或映射程序的证据不依赖应用包名称，不据此直接放宽权限。若宿主在 Scratch 发现唯一的安装文件读取拒绝，可独立审批一次仅增加该文件读取的离线重跑。复核身份后才可启动，拒绝或目标改变时不自动升级到原生执行。

受管临时目录内的相对写入按实际执行目录核对，项目 Git 边界不变。若目录条目或已绑定的重定向目标发生变化，运行时停止整条命令的原生重放，反馈已有副作用。Agent 可复核已有产物后单独提交未完成的操作，扩大权限仍须独立审批。

macOS 原生恢复在审批前绑定宿主实际可用的登录会话。只有宿主具有图形会话且本次原生提案已获批，才用同一 UID 的 Aqua 监督域，并核验进程归属证据。其他 Shell 沙箱和局部恢复继续使用 Background。系统授权仍由 macOS 决定。

macOS Auto 的[离线项目脚本写回](../../packages/agent/src/jobs/project-commit.ts)在已有文本范围之外，按不存在基线在根目录、已有目录及多个新目录中同时发布普通数据。已知文档仍核对格式。写回仍拒绝程序和敏感配置。分块处理不设文件字节门槛，以分段日志记录变更，保留进程停止、原目录身份、条件创建和日志补偿检查。没有新增直接写原目录的权限，不改变构建、格式化和测试的写回限制。

macOS Auto 的[字面参数副本](../../packages/agent/src/jobs/project-commit.ts)沿用离线项目 Seatbelt 和进程树停止证明。明确列出的候选名不代表创建请求。原工作区保持隔离，宿主仅在成功后按 Files 不存在基线发布实际新增的单个文件，沿用项目锁、日志恢复和写回配额。分组内的字面参数只用于选择受限副本，不参与只读判定或前缀许可。未匹配时沿用原有授权流程。

默认 guardian 的新独占 launchd resource coalition 覆盖 fork/exec/setsid/orphan 后代；原 pidversion audit-token 信号、原 guardian/内核 count=1、原根退出和准确回收共同证明全树停止。注册撤销本身不作停止证明，失联或不确定保持 unknown。真实输出/终态仍通过原 Job Store 持久化，冷 GET 不重建旧 handle、不重放。Files 保原 scope/read-set 与完整 Terminal/Native outer/inner 资产保护；附件完整读取不授副作用权限，坏身份、来源/控制漂移和 unknown 不能换 ID 绕过。

[内置桌面应用操作](authorization.md#内置桌面应用操作)在原 GUI Job 中由固定程序直接执行，按应用核对派发证据和程序身份。通用 Shell 不提供 Aqua 启动入口。父子进程的原 coalition 和停止证据照常核验。经系统服务独立启动的应用不属于原 Job 的进程树。普通 Seatbelt 路径的文件、网络、临时目录及保护约束不因图形执行而扩大。 [授权契约](authorization.md) · [Jobs owner](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)

默认 Service 仅装配 Windows 和 macOS 的 Shell 后端。受管项目与后台开发服务共用[授权契约](authorization.md)，在 Windows 的 AppContainer 或 macOS 的 Seatbelt 中加载只读项目副本。解释器无法直接联网。宿主持有监听器，确认服务就绪后才返回回环地址。同一会话和根任务只可复用仍在运行的精确端口和随机路径前缀。取消时撤销地址，关闭在途请求并核验原实例清理结果。普通脚本放到后台不增加网络权限。

Windows 的普通 Shell 按[Windows Shell 沙箱](windows-shell-sandbox.md)核对实际解释器、受限令牌和当前进程的权限。已获准的受限查询、离线控制台和当前用户原装进程分别判定。工作区内修改和 Auto 下启动原装 Bash，沿用真实 Job 的一次人工决定。受限环境无法兑现时拒绝启动，不把历史授权或另一后端的范围用到本次调用。

## 派发、文件及作用域

实际派发依照[授权](authorization.md)与[最终执行证据](../../packages/agent/src/execution-runtime/authority.ts)取身份、工作区、文件与网络范围的交集。用户或项目配置、模型描述和诊断结果都不授予权限。启动、完成、退出和清理分别记录。准备失败且未派发与外部效果未知采用[各自的恢复规则](cancel-resume-cleanup.md)。不得在未知时更换后端重放。

[文件工具](file-reading-shared-boundary.md)核对真实执行根、当前访问对象及写入基线。文件发布、检查点、交付各保留其原记录。工作树创建和删除沿[准确工作树身份](../../packages/agent/src/tools/git-worktree/README.md)与原授权执行。禁止把保留的未知或脏工作树当成可自动接管或删除的对象。[工作树清理](../development/worktree-safety.md)

## Network projection and durable admission

[公网读取](../../packages/agent/src/tools/web-fetch/network.ts)执行当前获准的请求。实际目的地址、重定向和连接分别核对，不能把文本中的 URL、历史允许结果或外部服务器声明当成许可。Shell 代理、受管回环和 HTTP MCP 各取自己的绑定和派发证据。无法满足作用域时在派发前拒绝。见[运行时网络](../../packages/agent/src/execution-runtime/README.md#网络与服务)及[MCP 调用](mcp-runtime-governance.md)。

[执行边界作业](../../.github/workflows/execution-boundary-conformance.yml)验证当前负例，[对应平台](execution-platform-support.md)独立验证原生和候选资格。变更测试归属要同时检查工作流触发路径和实际执行命令。测试通过不扩大批准范围或资源能力。退役的边界协议、组合根和证据见[历史版本](https://github.com/ferqx/kite-code/blob/c79ada12a09c5b0d55937081ea10efa37ec6e8d6/docs/active/execution-boundary.md#历史实现与仍适用的安全约束)。

## 受管脚本的执行边界

[受管任务](../../packages/agent/src/jobs/static-preview.ts)按授权快照核对运行时和目标。Windows 常驻 HTTP 处理器与单次脚本均由独立 Rust 入口在 AppContainer 内启动。宿主保留监听套接字和文件句柄，解释器不能通过管道申请新能力。单次脚本必须有停止证明方可发布结果。服务停止和入口重载等待原进程结束。没有确认清理时保留未知状态，不改用普通 Shell。开发任务的成功不构成完整生产平台资格。

开发服务的热更新复用原回环监听器，限定来源、随机路径及协议。Vite 和 Pages 另外核对服务令牌。浏览器不能通过该通道向脚本发送命令。宿主按原有 Files 范围复核源码，停止时撤销连接和更新队列。小批量变更只作用于本 Job 的来宾内存，不写入宿主项目或其他任务的依赖副本。

macOS Seatbelt 将脚本副本明确列为只读根，包括创建和删除。Next.js 原生开发处理器单独允许一次性 .next 子目录缓存，原生编译器只能来自快照中核对过的包。默认配置的 webpack 开发包使用独立的随机基路径，浏览器开发脚本允许 eval，其他入口不修改脚本策略。

Windows Files 使用相同的目录遍历权限打开和创建父目录，保留原句柄、禁止删除共享及私有 DACL。创建后仍相对原父句柄发布，失败时不改用绝对路径或自动重试。Windows Server 2022 和 2025 均执行此检查。

Windows 项目依赖的同目录批读仅对开启读取保护的 Files 实例可用。批内不回调 JavaScript，原目录链保持禁止删除共享。批次两端复核卷根、工作区及每级目录的身份和路径，对工作区及子目录另核对原所有者和变化时间。文件仍逐个从父句柄打开和验证，未通过全批检查不能交给来宾。捕获中断或关闭状态不确定时不换路径重试。

只读依赖的索引和原始捕获保存在宿主内存。已经物化的普通依赖可在受限临时目录中短时独占复用，必须重新验证当前授权和完整内容，不保留任何原进程授权。复用键包含工作区身份、会话、当前授权叶子和有效范围、显式授权、入口、执行器及编译模式。每次在 Rust 复核依赖目录，索引缺失或变化时重新列举。无论索引是否命中都严格打开所选原文件，检查文件身份、长度、修改和变化时间、所有者、链接数和最终路径。命中后再校验保留字节摘要；原生扩展必须重读。摘要不匹配、结果不确定或取消均停止。进程只留最近一次完整捕获的普通依赖，90 秒无新捕获即失效，调用方得到独立缓冲区。没有持久化可写目录、跨任务授权或解释器复用。

虚拟文件路径不增加权限。宿主只将受限捕获的普通依赖打包，每次从当前已验证字节重算内容标识并检查包摘要，来宾只读打开独立磁盘 ZIP，源码单独位于内存层。物理路径仍受 OS 强制隔离。仅已核验运行时的纯脚本和无原生扩展的 Pages 渲染器可选择此路径。原生模块、代理脚本、Vite 和 App Router 保持原受限实现。失败不会自动在另一实现重跑。

分卷复用只避免重复压缩，不能跳过当前 Files 身份及权限核验。宿主和来宾都核验分卷字节，取消不提交半成品。文件替换或包路径变化后按新的内容重建所需分卷。没有对用户设置目录监听或赋予后台进程访问原工作区的权限。

离线项目的静态文件选择只会缩小已授权的传输集合。图不明确时在首次执行前沿用原受限视图。静态选择不承担安全隔离，来宾启动后缺失模块按原错误返回，不切换执行路径重放。

间接 require 在项目第一次捕获时就保留原授权内的依赖，动态调用不通过重放或扩大范围恢复。原绑定、预算及进程级隔离不变。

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
