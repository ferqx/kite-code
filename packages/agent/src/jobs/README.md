# Shell Job leaf

已确认设计，尚未实现。[通用产物与执行重构](../../../../docs/plans/2026-12-31-shell-execution-and-delivery.md)第二至五阶段的目标与验收见计划。

内置 Shell Job 不声明通用 process 槽位。执行器按 Job 自身的资源声明调度，其他显式声明进程配额的任务仍受并发上限约束。

[Execution Runtime](../execution-runtime/README.md)持有活动执行与后端的对应关系。这里的 Job 适配器负责实际进程、操作系统证明和专用资源的释放。

macOS 默认离线 Shell 的[恢复执行](../execution-runtime/grants.ts)只在原进程明确停止或宿主确认项目测试副本超限且进程未启动时消费一次宿主能力。[原生策略](../../../../native/process-policy/src/seatbelt.rs)保留原保护范围，可单独允许环回外连、本机 IP 监听与环回外连、过滤的公网 HTTPS 代理或一个全新私有目录内的程序执行。监听可能绑定通配地址。共享草稿、旧临时目录和输出目录不获得执行权限。代理模式保留系统工具路径的祖先元数据，以及 macOS 开发工具选择链接与系统级 Xcode 许可配置的只读访问。普通工作区恢复先核对工作区变化，已写入文件时保留第一次结果。旧收集器额外核实原输出目录身份及空目录状态。隔离项目测试仅在审批后读取单个已核实的安装文件。宿主检查可解析的字面文件参数，但不承诺追踪动态依赖或回滚副作用。

对无法局部补权的嵌套沙箱、系统运行资源拒绝及项目测试副本超限，独立审批可允许在原工作目录运行一次受监督的当前用户进程。该路径明确包含工作区外读写和联网，可能从测试副本切换到真实目录。宿主自定义保护路径和只读资源始终阻止原生恢复。仅当批准范围明确包含 Kite 自带资源时，原生进程才可按当前用户权限访问这些资源。原生进程沿用监督、停止和取消链，不取得 GUI 授权。原生执行使用较短的私有临时目录，避免嵌套工具的 Unix 套接字路径过长。草稿任务复核原目录身份，若原生进程缺少 HOME 则按当前账号补全。新进程也失败时返回其结果，不再扩权。

[Rust Seatbelt 生成](../../../../native/process-policy/src/seatbelt.rs)从已核读写根、程序、保护项、网络类别及可选代理端点编译 macOS 规则。Windows 私有工作目录支持绑定解释器与单结果核验，多连接代理只连接原宿主端点。

[静态开发预览](static-preview.ts)只在显式 preview 请求下由宿主绑定 127.0.0.1。Rust 校验目录、端口、资源路径和类型。请求须匹配实际 Host 与随机 URL 前缀，按原生文件句柄及根身份重新读取，单文件最多 8 MiB，无目录索引、脚本解释器或代理。首选端口在监听前遇到 EACCES 或 EADDRINUSE 才可尝试一次动态端口。精确端口、状态未知和取消不重试。终止时关闭连接、停止读取、释放根句柄。[受限缓存](private-caches.ts)在启动前把常见 Python、npm、Bun、XDG 缓存指向 Job 临时目录。程序运行后报告的拒绝不触发原命令重放。

[额外路径和网络范围](shell-access.ts)在 macOS 由 Seatbelt 执行。额外路径仅增加字面路径的创建权限，不能排除原工作区内已有的权限。已有目标、非规范父目录与身份变化会阻止启动。localhost 仅允许出站回环，public 强制受控代理。即使 Full 也保留明确指定的窄范围。

跨平台 Auto 优先通过[受限文本创建](../permissions/text-sandbox.ts)直接创建符合条件的单个文本文件。该路径不复制工作区，不运行子进程。其余脚本按平台和授权选择执行后端。

[macOS Shell 启动](host-preparation.ts)仅给已获直接人工批准、命令完全匹配的工作树创建 Job 增加新检出目录的写范围，核对父目录身份与目标空缺。父目录仅作为身份锚点。本任务获批创建成功后，对已核验的检出进行只读检查时，沙箱只以该检出替换原工作区读取根。启动前重新核对双向登记，仅 Git 查询附带已核验的公共 Git 目录读取范围。受监督进程独占创建目标后执行固定 Git 命令，失败时可能保留新目录，正常取消和结果未知规则继续生效。后续指定外部关联工作树的离线写入 Job 需要独立审批，执行时用目标检出替换原工作区写入范围，不增加对同级目录或公共 Git 元数据的写入权限。[进程回归](../../test/isolated/jobs/macos-host-shell.test.ts)

[字面参数选择](../permissions/direct-process.ts)仅作为 macOS Auto 工作区根目录下短前台命令的后备。既有只读和项目路径优先。macOS 的简单命令或命令组含直接调用的 `git` 时，不按字面文件名复制部分文件。Git 需要当前检出的索引、引用和工作树登记，仍走原有目录和权限核验。在关联工作树执行受限的只读 Git 查询时，已核验的共享 Git 目录仅加入只读范围。不能通过这次查询修改共享元数据或读取相邻检出的工作文件。只读工作树列表通过逐个 `.git` 标记的元数据权限确认其存在，其他树的标记文件内容仍不可读。[只读隔离回归](../../test/isolated/jobs/macos-host-shell.test.ts)同一次语法分析中可包含逻辑列表、子 Shell、管道和命令组。最多 16 条简单命令、16 个候选文件名、合计 8 MiB 的普通输入。缺失项保持缺失，不根据扩展名推测输入输出。沿用 Seatbelt、Files 和项目副本的写回日志、恢复与配额。退出后核对原输入身份、两侧内容和目录差异，最多按不存在基线新建一个明确列出的结果。修改输入、额外产物、失败或取消均不发布，结果未知不重放。

项目脚本与版本、文件存在或结果读取检查通过 `&&` 串联时，[命令识别](../permissions/shell-invocation.ts)只接纳一个受支持脚本和限定的本地检查，合计最多 16 步。脚本仍在离线项目副本中运行，可读取项目内间接依赖的配置。Homebrew Node 需要的 OpenSSL 配置只读授权限于固定安装位置的普通单链接文件。

[项目副本](project-commit.ts)沿用 Files 的路径边界，目录需为文件名保留一级。扫描逐项响应取消，不另设项目条目数上限。普通文件通过固定句柄分块复制和校验，不设单件或合计字节上限。默认目录下的离线 unittest、pytest 和 bun test 只接受列明的命令。宿主从工作区文件接口读取，拒绝不支持的节点与跨设备路径。项目副本排除隐藏文件。已授权附件保存在项目外的 Artifact Store 中，普通 Shell 和隔离脚本按相同的绝对路径只读访问，不向项目副本添加链接或文件。npm、Bun、pnpm、Yarn 的 test 和 run test、lint、typecheck 只在离线副本内执行，改动全丢弃。受控联网或私有项目任务可从已选 nvm 版本读取 bin 及 npm 安装目录。Node 和 Bun 项目使用[已验证的依赖文件](node-project.ts)在 Job 临时目录提供相邻 node_modules，不能保证原生插件、任意符号链接或缺少的工具可用。[带依赖的项目测试](../../../../apps/service/test/isolated/shell-package.test.ts)同时检查零人工卡和零自动审核。

run format 只发布已存在的普通文本。run build 仅接受 dist、build 或 out 下的合规文本产物，已有目录沿用逐文件校验。单个全新产物目录由宿主在私有暂存区重建，核实根目录身份后通过 [Rust 独占改名](../../native/files/src/build_output.rs)整目录发布。跨卷、已有同名目标和越界变更停止发布。

[写回](project-commit.ts)适用于 macOS Auto 默认目录下符合隔离条件的 Python、Node、Bun、Shell 脚本或内联程序，以及简单 echo、printf 和带引号结束标记的 cat 文本重定向。程序内容视为不可信，不能直接写原目录。自动执行仍须持有本次 Job 的有效授权。进程树结束后在原工作区身份锁下校验父目录和每个目标基线。绑定只负责写回生命周期。恢复日志按每批 128 条分段，跨批共享一笔事务。拒绝删除、清空非空文件、未获准的文件类型和项目配置变更。先保存已有文件前像、目标摘要和意图，再逐个有条件发布。提交凭据先同步再改名，提交后同步失败保留未知结果。提交前失败按相反顺序仅回退仍能证明归属的版本和仍为空的自建目录。多文件对其他进程不是瞬间可见的原子事务。下次同工作区写回时核对未结束日志，全部符合前像或后像才能清理，混合或不同版本保留证据并返回 `project_outcome_unknown`。日志不能触发脚本重跑或对用户文件的自动修复。见[写回用例](../../test/isolated/jobs/project-view.test.ts)。

普通脚本可在已有目录和多个新目录同时新建普通数据，包含视频、压缩包和无专用预览器的二进制。受保护路径、程序头、可执行位及敏感配置仍被拒绝。按实际工作区组件校验文件名，普通数据与会话归档命名分离。已有数据库保持私有，同一绑定只重新纳入自身发布且摘要相符的数据库。单一同卷新目录可以独占改名，混合输出及跨卷的普通数据在工作区固定父目录下逐级创建。宿主用[有界文件类型识别](../../../trajectory/src/file-preview-format.ts)核对 Office ZIP 的文件头、中央目录、通用部件以及与扩展名对应的主部件，声明为 PDF 时核对文件头及结束标记，无后缀数据不强制命名。这里只识别格式，不解压、不验证内容语义。文件须在原副本中不存在，写回仍按不存在基线创建，沿用保护路径和整批检查。构建、格式化和字面参数副本保留各自的限制。[交付回归](../../../../apps/service/test/isolated/shell-document-delivery.test.ts)核对实际 Office 文件字节与最终链接。

已确认停止的可写项目副本在检查写回资格之前比较文件基线。宿主把变动前的文件身份摘要和原内容摘要保存在 Job 结果中。非零退出仅核对副本并保留原失败状态，不进入写回。无法完整读取副本时不推断文件变更。后续同轮交付的版本检查见[文件交付](../tools/documents/README.md#成品路径与交付)。

[网络代理](../execution-runtime/network-broker.ts)按 Job 创建，使用临时凭证。配置代理的 macOS 工作区进程只放行代理本地端口，代理仅允许 CONNECT 到全部解析结果均为公网的目标，按已核地址连接 443。取消、终态或启动失败关闭连接。此限制不审查隧道内容，不保证项目中的所有秘密都已识别，也不覆盖 Full、GUI、Windows 或独立远端服务。见[地址测试](../../test/isolated/jobs/public-egress.test.ts)。

新任务由宿主提供普通工作目录。实际文件在磁盘上跨轮保留，归档入口见[最终回复](../runtime/final-files.ts)。

[macOS 宿主](host-preparation.ts)在显式启用旧收集流程时对受管 Auto 草稿使用独立的文件读取和写入范围，固定发布助手仅增加准确成品路径的创建权限。临时目录的程序路径在宿主装配时确定，探测和调用使用相同入口。[输出收集器](output-collection.ts)为具有任务草稿目录的受管离线 Shell 提供本次进程私有的读取通道。请求不经过跨调用共享的草稿目录，调用成功后只有检出的工作副本留在那里。联网、GUI、固定发布和恢复进程不开放该通道。启动失败、取消或结束时撤销。[Shell 适配器](../permissions/shell.ts)在派发时重新核对命令、工作目录、后端和原授权范围。普通工作区 Shell 仍有较宽读取权限。Windows 的离线提示不等于强制断网。见[原生隔离用例](../../test/isolated/jobs/macos-host-shell.test.ts)。

本 leaf 提供显式 POSIX、macOS host/confined 与 Windows 可信工厂。macOS confined 的 deny-fork 理由仍见[原决定](../../../../.agents/notes/implemented/architecture/2026-10-03-macos-confined-shell-refuses-fork-and-temp-exec.md)；允许 fork 的完整后代方案见[coalition 决定](../../../../.agents/notes/implemented/architecture/2026-10-07-macos-host-shell-owned-coalition.md)。

[createShellJob](shell.ts) 保留显式 POSIX 装配。[createMacosHostShellJob](shell.ts) 由 macOS 默认 ProcessService 选择；factory/import 不启动进程，不读取旧数据。调用者明确选择 cwd/env，统一宿主负责命令、工作区权限与派发；Job input 仅包含 command，Model/HTTP 不能提供 launcher、路径范围或隔离声明。根 manifest 的 `./jobs/shell` 是公开 leaf 导出。

命令通过独立 [guardian](../platform/process/shell-supervisor.ts) 在新的 POSIX process group 内运行。当前 Desktop 配套 Service 用同一 Electron 的 Node 模式启动已校验的 guardian。私有 stdin 控制管道只承载本次启动/取消与真实父生命期：父 EOF 或强杀会让 guardian 清理整个命令组；HTTP/SSE 断线不影响该管道。正常 shell 退出也先清理仍在组内的后台后代。自然退出、cancel、EOF 和失败共用一次 closing；后到入口加入原清理，保留首次入口携带的原根退出／取消事实，不重复 TERM/KILL、清理或发布 terminal。两流完成前的真实输出错误另保失败，不被先到的自然退出覆盖。停止先 SIGTERM、有界等待，再必要时 SIGKILL；只有后端核实原组停止并完成原根收尾才报告 stopped/groupStopped，不把单个 pid 退出当停止确认。无法确认时返回 unknown 与 terminal supervision=unknown，不伪装成功；只有 groupStopped 的证明产生 supervision=ended。较晚停止证明只补充监督事实，不能把已记录的未知 effect 改为成功。调用 cancel/dispose 幂等，host 是唯一业务事件观察者。

macOS 使用私有 [Darwin owned-child port](../platform/process/darwin-owned-child.ts)：[Rust 启动入口](../../../../native/process-sandbox/src/mac.rs)通过已核对的 Files 伴随组件调用 posix_spawn，以 SETSID 创建准确 PID=PGID=SID，stdout/stderr 使用自有非阻塞 pipe，argv/env CString 在 native 调用结束前保活。waitid/WNOWAIT 读取原根真实退出但不回收，让内核保留原 PID/组/会话身份；不在 Node/Bun 已自动回收的数值 PGID 上继续发组信号。停止证明要求有界 libproc 完整成员表恰好只含原根，并在前后取得一致的 WNOWAIT 原退出事实；任何其他成员、容量不足或观察失败均继续有限等待或 unknown，EPERM/ESRCH 本身不成为停止证明。确认后排空输出，waitpid 精确回收一次原根，再清理准确私有 temp；回收后不再发组信号。动态库与自有 FD 由同一 owner 管理，完成回收及 FD 关闭后释放。此取舍与最小替代方案见[决定记录](../../../../.agents/notes/implemented/bug-fix/2026-10-06-macos-shell-root-ownership.md)。

guardian 连续排空 stdout/stderr，不等待业务观察回调；每块 UTF-8 内容最多 32 KiB。adapter 默认输出队列 256 KiB，超限保留明确 output_dropped 字节区间，控制终态不会被丢弃；单消费者迟缓或尚未 observe 时也不会无限缓存输出。输入、内部协议帧和启动/停止等待均有界。

已确认 READY 后，原监督进程的 stdin 控制通道出错只停止向该通道写新控制消息；继续在现有停止期限内观察同一个进程的 stdout。对应终态和清理证据完整时按原证据结算；macOS 宿主仍核原 coalition、注册清理及 broker 的实际回收，已核实 terminal 后沿用原有 broker-close 期限。期限前没有可用终态、原连接丢失或证明不完整时仍保留结果未知，晚到清理证明不改写已发布结果。未确认 READY 的行为保持。[私有控制通道回归](../../test/isolated/jobs/shell.test.ts)使用真实原 Shell 和监督进程，只在适配器侧注入控制 I/O 错误，核验正常收尾、重复错误、晚到证明和不重发取消。

stdout／stderr读取拒绝按helper失败收尾，不调用用户取消入口。两项drain各关闭自己的stream，closing等待两项settled后沿原组／coalition证明清理；未确认停止仍unknown。首次输出错误只保128字节内的安全标识符与可用整数errno，不保存stack、路径或命令。私有terminal的failureCode／failureErrno由Shell adapter严格核验后保为结果details.supervisorFailure／supervisorErrno，原自然退出／取消／首个closing及输出预算不变。[独立输出失败整例](../../test/isolated/jobs/shell-drain-failure.test.ts)在私有真实guardian注入迭代拒绝，核failed、helper125、原组停止与原错误；适用macOS，Windows沿原unsupported skip。本机执行不授Linux原生或完整资源观测资格，也不证明之前间歇连续任务的首个触发源。

Darwin pipe读取使用 `readSync` 的同次原生错误快照，仅 `EAGAIN`／`EINTR` 继续原有轮询；其他错误保留helper失败及可用的正整数errno。原非阻塞FD仍由owned-child关闭，每轮最多32KiB，buffer、backpressure和准确回收保持。[原生整文件回归](../../test/isolated/jobs/darwin-owned-child.test.ts)在真实空pipe返回暂态错误后立即将线程errno改成EPERM，仍须取得完整双流、exit23及准确reap；旧分离FFI读取版本在同一干扰下报 `darwin_owned_child_read/1`。这证明错误观测边界的修复，不证明2026-10-19默认负载中自然EPERM的具体底层触发源，原失败现场继续保留。

[构建](build-assets.ts)使用 Bun 生成面向 Node 的 `dist/platform/process/shell-supervisor.js`。构建产物 `dist/jobs/shell.js` 定位该资产，由[Shell Job](shell.ts)使用已选运行时执行。源码测试显式传入已构建 guardian 路径。编译为单一 executable 的宿主应从发行资产根显式选定 supervisorPath，不能依赖虚拟 import.meta 路径。凭据/env 经私有管道传递，不进入 helper argv。

其他公开 leaf 通过 `@kite-ai/agent/jobs/shell` 使用此实现，完整包构建保留独立公开依赖。不能把含相对资产定位的实现以内部相对 import 合并进任意共享 chunk；实际完整 manifest 的源码树外测试同时验证多个入口装配与 guardian 路径。

[真实测试](../../test/isolated/jobs/shell.test.ts) 在 macOS 验证正常/自然终态、真实子进程组与后代清理、TERM 忽略的强制停止、无关进程保持存活、父 fixture EOF/强杀、输出 gap 与离开源码树的资产定位。该父 fixture 直接运行公开 leaf，证明监督机制；[真实 Service/Core 集成](../../../../tests/isolated/unified-agent/shell-service.test.ts) 使用公开 paired 启动、Action 子操作和已构建 guardian，验证同 profile 的 Session owner 与 Workspace OS 锁、取消回执先于进程组停止、真实输出 GET、Service 父 EOF 与 SIGKILL 清后代且不杀无关进程。EOF 正常停机保存 cancelled；强杀后通过显式恢复保存 outcome_unknown，重开及重复原命令不重启旧 Shell。恢复中的 unknown 不宣称外部 effect 已成功或可重放。此 POSIX leaf 不支持 Windows，默认 Windows Job 后端见下节；PTY 和三平台发行签名/权限仍 pending。旧 POSIX 实现最终退役状态不由这些叶子测试宣告完成。

原 native 根所有权证据仅在 macOS arm64/Bun 1.4.2 实际运行。[Native 回归](../../test/isolated/jobs/darwin-owned-child.test.ts)核冷 import 零 native I/O、强制 GC 后完整 argv/env、双 pipe 全文、重复 WNOWAIT、原根自然退出后真实 child/grandchild 强停、启动失败零 child/FD 漏出及准确一次 reap。普通 POSIX、严格 confined、显式 Service/Core 与声明补偿各自保留原证据，不能扩为允许 fork 的全树证明。默认宿主的新范围与实际测试见下节；x86_64 ABI 尚未本机执行，Windows 运行验证依用户选择延后到重构完成后的 GitHub Actions。

2026-10-07 先核验了 Endpoint Security 后代接口：SDK27 声明最低 macOS27 与 entitlement，本机 macOS26.7.1 运行库实际没有该符号。它没有成为当前实现依赖；NOTE_TRACK/NOTE_CHILD 也不能提供此证明。探针及限制保留于[阶段证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07宿主-shell-完整后代接口的运行资格)。当前采用下节实际验证过的 launchd resource coalition。

2026-10-07完整默认图在失败启动例的全局`waitid(P_ALL)`断言观察到0，FD集合相等已通过；原记录未保存si_pid，具体child来源未知。准确已知无关child正例证明：40次原失败启动没有新增child/FD，全局P_ALL仍可合法返回0。该例现将原40次throw、完整FD集合相等、严格waitid=-1/ECHILD三项共43条检查放进只执行失败启动的独立进程；父进程真实无关child在probe前后仍活着。原5秒整例保留，probe明确3秒kill/await，全部six场景和原其他断言不变；有限6pass/35条父Bun断言及43条child断言通过。该修正只限定测试所观察的进程namespace，不放宽生产停止证明，不接受waitid=0作为无child。原全图失败、最小反例与阶段复验归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-真实代码升级与冷回退)。

仅当前 host 创建的 JobHandle 可观察/取消。JSON reference 可持久保存，但新 host 的恢复不能重新构造旧内存 handle 来执行：本 leaf 尚无 reconcile，未知执行按 core 恢复契约处理，不能自动重跑旧 Shell。

普通 Tool 的 `reportProgress` 可由宿主写入同一有界输出表：存储只接受实际已派发、仍为 dispatching/running 的 Tool、stream=progress。该事实不会修改 Execution 状态，stdout/stderr 仍仅供 Job；取消已提交后的迟到事实可保存，终态以后不再追加 Tool progress。沿用 Job 输出的 32 KiB chunk、JSON/行开销预算、独立 Decimal64 高水位和 owner generation 核实。真实拒绝与迟到事实测试见 storage/jobs.test.ts。

Store output paging preserves the one MiB JSON/row-overhead budget independently of terminal facts. A producer drop begins that stream's coalesced tail gap; other streams can still retain normal output while the total budget is available. `output_truncated` records that clipping occurred, while the internal `output_budget_exhausted` flag closes further retention after the global budget fails. There are at most three stream gaps. GET merges every gap intersecting the bounded normal-row page, clipping a gap to the last retained normal-row boundary when more content may remain; clipped byte attribution is null. Cross-stream gap intervals may overlap, so a consumer advances afterSeq to the maximum throughSeq on the page, rather than treating gaps as exclusive global intervals or using only the last item's endpoint. Real Store tests in test/isolated/storage/jobs.test.ts generate 220 normal chunks interleaved with three actual producer gaps through appendExecutionOutput, retain every chunk across a 200-row page, and verify overlapping tail ranges and readonly cursors without SQL relocation.

Ordinary builtin Shell publishes its stable prefix live and buffers a bounded suffix in the Shell adapter. Before publishing the Job terminal event it writes at most one omitted-byte range per stream, followed by the retained suffix. The Store accepts that suffix after a gap for the exact builtin Shell operation, within the same one MiB budget. Published cursor positions and old output records stay valid. The Git worktree worker keeps its existing framed output path. The separate model preview budget is described in [Shell tools](../tools/shell.README.md).

## 跨调用临时目录

[ShellScratch](shell-scratch.ts)仅供仍显式提供该能力的后端及兼容场景。默认 Service 不创建这类任务目录。

`existingDirectory` 仅向同一绑定中的图片读取提供已分配目录的身份。按会话与规范工作区根查找并复核原目录，缺失或已释放时不再分配。

任务内单次 Job 失败不影响后续读取。绑定释放时仅清理原身份、无使用者的目录。未确认停止的调用仍持有目录，迟到的停止证明允许最后一个使用者清理。[私有分配记录](scratch-recovery.ts)在派发之前写入当前 Job 身份，收到停止证明后解除。记录在工作目录外。冷恢复重新分配，Service 启动及离线 GC 回收已释放目录，意外中断的分配保留至少 24 小时且需原宿主退出。未解除的使用者还须有原 Store、会话、根任务及 Job 的 SQLite 终态和进程树停止证明。宿主不扫描、不按文件名清理用户工作区。参见[生命周期测试](../../test/isolated/jobs/shell-scratch.test.ts)和[设计取舍](../../../../.agents/notes/implemented/architecture/2026-12-22-shell-scratch.md)。

[容量检查](scratch-capacity.ts)按 Shell 派发边界计量。当前目录只统计普通文件，忽略链接，超过一万项或 64 层停止遍历。其余目录取各自最近的登记值。任务、会话、Profile 的临时文件预算分别为 1、2、8 GiB，保留 64 MiB 可用空间。达到预算时先复查可回收的登记，再拒绝超限调用。已运行的进程可在两次检查之间超过预算。普通忙碌删除短暂重试，失败保留登记。临时空间预算不影响已有 Artifact 的引用和历史保留期。

## 宿主输出目录的生命周期

可信宿主可通过 `ShellJobOptions.outputCollection.prepare(context, runtimeTemp)` 异步登记本次实际 Job 的输出 allocation，并返回注入业务进程的环境变量及 `cleanupTransferred: true`。准备位于进程派发前，不进入同步 `trustedWorkerLaunch` resolver，不改变 Shell 模型参数、definition version 或 native 协议。macOS 的 `host.temporaryRoot` 可指向持久协调区；Workspace 包含该 staging base 时允许创建身份封存的独立 Job 子目录，只沿原 Workspace 及准确 runtimeTemp 写范围授权，不额外授权整个 Profile。

`host.trustedExecutables` 接收宿主确认的准确可执行文件，加入 macOS 的显式 executable identity 与派发前摘要复核，不以 readonlyAssets 目录替代执行授权，也不开放安装目录写权限。输出准备回调从可序列化配置中分离后才克隆，只有 live Job 持有回调，持久 snapshot 不含函数。

只有登记成功才转移 runtimeTemp 的递归删除责任。macOS 的 guardian 请求不再携带可选 runtimeTemp 清理字段，但仍在 identities 中核验原目录；Windows 保留所有停止、IPC、句柄和监听器收口，仅跳过已移交目录的旧删除。登记后启动失败或取消也不能删除已交给 collector 的资源；失败 producer 的暂存由持久收集状态与恢复负责，不自动交付。登记失败仍先清理原身份目录，清理未知不能伪装成已确认无副作用的启动失败。显式 legacy POSIX 工厂没有 runtimeTemp，因此不自动获得此能力。

Windows 桌面宿主可提供补齐后的 Git 搜索路径。Rust 监督进程只接收启动、用户目录、网络代理和诊断需要的变量。实际命令的开发环境由 Job 请求单独传递，宿主环境条目过多不再阻止监督进程启动。PowerShell 复用已核验的无配置检查进程，使用语法树读取用户配置顶层的单行路径声明，不执行文件。普通 PowerShell 命令沿用宿主 PATHEXT，受管只读操作及可信工作进程仍使用固定扩展名。

## 默认 Windows Git Bash

Windows 的 Git Bash 和 PowerShell 在授权和资产检查通过后，为每条命令按需启动一个独立的 [Runner](windows-shell.ts)。命令之间不等待空位，不复用进程。正常结束、失败或取消后，原 Job 负责确认进程树停止并关闭句柄，不保留或补充空闲 Runner。无法确认清理时沿用原有的未知状态处理。[并行执行与回收测试](../../test/isolated/jobs/windows-shell.test.ts)

Windows Runner 已排队的相邻同流输出可以合并到 32 KiB，不能跨越其他流、丢失记录或终态。首段输出无需等待后续数据。

`start` 仅在原 runner READY 核验与 GO 写入确认后返回；此前不进入 Core running。失败准入通过 `JobStartError` 交回原 handle，Core 观察原终态并清理，未知清理仍保 handle、资源及 binding，不能丢失后仅保一个无法停止的空引用。已确认零派发的准备失败携带无 handle 的明确事实，Core 保存失败并释放资源。原协议与版本不变。

Windows Git Shell 按本机绝对 PATH 目录的顺序查找 git.exe，使用首个同时具有 Git 程序、辅助目录、原装 `usr/bin/bash.exe` 和 msys-2.0.dll 的安装。独立启动器、缺失组件或不可访问的候选不会遮挡后续安装。资产身份异常仍停止装配。[安装目录枚举](windows-installation.ts)仅在 Windows Bun 的目录读取返回 EPERM 时改用非递归枚举并逐项核对文件类型。配置和设置检查均不运行 Bash，不准备副本。Auto 下能由隔离执行器完成的操作仍走对应入口。需要 Bash 时使用整个本机安装，按当前用户的 `full_access / internet` 能力核对实际 Job 授权并拒绝继承提升的宿主权限。可信 Auto 的普通调用无需人答，危险调用由权限层先审核。沿用 V7 READY/GO、进程监督、取消和结果语义。

同一轮 Shell 配置只捕获原装 Bash、MSYS 和 Git 主程序身份，原装 Job 复用该捕获。新轮次不递归读取 Git 安装目录。Job 核对捕获所属的解释器与原配置摘要，原装命令派发前核对本次工作目录及 Runner 文件身份，Runner 核对并固定解释器 EXE。普通命令使用的其余工具由 Shell 实际运行并回报退出状态，启动前不逐项检查其余辅助程序或数据。按显式工作目录重建 Job 时沿用同一捕获，并在派发时复核新目录。桌面 Service 启动或主动刷新安装信息时捕获。 [捕获实现](windows-git-bash.ts) · [原装 Job 回归](../../test/isolated/jobs/windows-native-bash.test.ts)

`createWindowsShellJob`、`captureWindowsGitBashRuntime` 的初始捕获异步等待。文件校验在模块初始化时按系统可用逻辑处理器数的一半向下取整，至少两个读取名额；进程内共享该容量，每个原 FD 独占至多1MiB缓冲，读到实际 EOF 并核前后身份、大小与时间，最后复核原路径；不缓存启动所需的内容证明。仍需完整校验的兼容路径对相同安装身份或同一路径、清单与模式的副本采用[分批校验](git-tree-verification.ts)。只有批次开始前已加入的请求可共享本批读取，晚到者回绕补读，每个请求覆盖全部文件。单批读取超过 250 毫秒时，未参与该批的请求独立开始完整校验。原批次保持原有句柄和取消责任。单个取消不撤销其他请求，最后一个取消等待当前读取收尾。[并发回归](../../test/isolated/jobs/git-tree-verification.test.ts)兼容夹具保留[共享准备和取消回归](../../test/isolated/jobs/windows-git-bash-preparation.test.ts)，不参与默认会话装配。

Windows Shell 的派发计时从 Job 计划写入后开始。首次进入授权、策略调用开始与返回、可选审核开始与返回、最终派发写入开始分别记录累计毫秒数。未经过的阶段不填值，策略阶段总时间可能包含等待审核和授权重试。

配对的 Windows 桌面 Service 将 Shell 的派发、启动验证、Runner 响应、首个输出和退出清理时间写入私有 profile 下的 `windows-sandbox/shell-diagnostics/latest.jsonl`。每个 Job 一条，最多 200 条且快照不超过 64 KiB；超过五秒仍在执行时记录当前阶段，之后最多每十五秒更新原条目，结束后覆盖，不叠加。新结果最多每两秒写一批。只保留阶段相对时间、Job ID、结果、字节计数和资源摘要，不存命令、参数、目录或输出。Service 记录自身 RSS 采样峰值和此 Job 期间整个 Service 的 CPU（并发时不可相加）；Windows 原生 Job 由 OS 提供 Runner 和整棵受管进程树的累计 CPU、峰值提交内存和进程总数，不与 Service 或 Renderer 混加。Runner READY 不是 Bash 子进程启动的证明；新版 Runner 另外记录本次 GO 后 ACL 准备完毕和子进程启动的耗时。旧 Runner 没有这两项时不填零。记录不可用不影响任务。SHA 分块之间按8ms／64步预算主动交还事件循环，避免已完成 I/O 的连续微任务继续阻塞其他会话。排队与读取检查点接受原取消信号；失败停止领取新文件、取消兄弟读取，等待已开始 I/O 和原 FD 关闭后才返回。关闭无法确认时保原 FileHandle 及名额，不把它当已释放；进程池和 Shell 状态复用均未引入。[异步校验回归](../../test/isolated/jobs/launch-identity-async.test.ts)核短读、空文件、尾部变更、增长／截断／替换、读取失败、排队／读取中取消、失败批次收尾、关闭未知的全局上限，以及连续完成的读取确实交还事件循环。

每批已捕获资产的复核也使用同一动态容量。2026-12-09，Windows x64／Bun 1.4.4，基线 `fae4e2761` 与本次修改各对同一 Git for Windows 安装测量 6 次完整闭包复核，中位耗时从 2,235 ms 降至 878 ms。该测量只含安装文件复核。新增回归确认复核实际重叠、取消等待已开始的读取关闭、未开始的文件保持未打开，以及修改过的尾部资产仍会被拒绝。

同一派发批次中的完全相同资产证明只读取一次。PowerShell 的已配置解释器与运行时清单可同时登记同一原路径。比较原路径、规范路径、设备、文件标识、模式及摘要，任何一项不同仍独立核验。要求完整复核的调用仍读取完整内容。[同批重复、不同别名与下次变更回归](../../test/isolated/jobs/launch-identity-async.test.ts)

同机用真实 PowerShell 解析器和 Windows Runner、完全访问模式及 4 个 process 名额交替对照。每轮由固定模型分别在主和单个子会话发出一批两条 `exec_command`。PowerShell 7.6.9 和 Windows PowerShell 5.1.26100.10068 各对照 3 轮。基线和候选均核实批内两个 Job 同时处于 `running`，共 48 次 Job 均成功。主阶段从提交到两个 Job 就绪的中位耗时分别为 2,066 → 1,912 ms 和 1,534 → 1,474 ms。子阶段从释放主 Job 到两个子 Job 就绪分别为 2,718 → 2,641 ms 和 1,995 → 1,977 ms，含父模型后续决策和派发。当时用户实际长会话的 Windows PowerShell 队列另受共享 process 名额和长任务占用影响。已保存派发事件可核对历史 Job 时间区间，精确的名额取得和释放时间需要独立采样。

随后用 Windows PowerShell 5.1.26100.10068 的默认 Service 权限装配，交替测量 `fae4e2761` 和此次完整候选各三次。四个真实后台 Job 占满名额时，一个子会话的六个命令由同一模型响应发出，前两个 Shell Job 持久记录为排队。准确取消一个原 Job 后，另三个保持运行，子 Job 开始执行。六个命令的原输出及清理均核实。主会话提交至六个子 Job 结算的中位耗时为 11,949 → 9,145 ms，主会话提交至观察到子 Job 排队为 4,698 → 3,645 ms，单独取消至第一个子 Job 开始为 490 → 540 ms。后台占满后，PowerShell 原生语法检查进程启动次数为 18 → 6。该固定负载保留了真实进程与 SQLite，包含父子派发时间，以本机测量为限。

Windows 在原 Job 停止、runner 回执和原 HANDLE 关闭均确认后，等待 `removeRuntimeTempAsync` 清理。清理最多4条并行，每条顺序等待原 FS 操作；核原根身份、逐层核目录后序删除，不遍历目录联接，Windows 只读文件只在原身份复核后恢复删除所需属性。清理不因用户取消提前返回；目录未清除或失败仍保原 Job 引用、资源／binding 与 unknown，不自动重试或重建 owner。其他平台的同步清理入口保持。[真实清理回归](../../test/isolated/jobs/runtime-temp-async.test.ts)核只读文件、外部 canary／联接、原根替换拒绝、4路上限和失败收尾，并在实际 Native Job 中保持清理未完成，核取消等待及失败 unknown。

Windows 已核实停止的失败或取消 Shell 在原 Job 处置时可清理已登记的文件暂存目录。Files 核对原会话 owner、Job 终态和结果版次、原登记与目录身份，并确认该登记没有文件收集者或已发布输出，再调用同一个受管目录清理器。普通成功 Job 的暂存由原文件收集者在归档后处理，未知停止保留原登记与目录。[Windows 原生调度回归](../../../../apps/service/test/isolated/shell-verification-scheduling.test.ts)持有一个资产读取，核另一会话的原 Job 停止及目录清除，再核第三会话成功与原收集者清除目录。[未知停止回归](../../test/isolated/jobs/windows-shell.test.ts)核停止无法确认时原文件留存。

[适配器](windows-shell.ts)通过 Runner V7 接入普通 Job。受限 PowerShell 工作区写入沿原无账户 write-restricted token 和 ACL，读取沿宿主权限，离线范围使用环境提示。完整文件与联网范围取最终父子授权交集，准确获批的外部写入可实际执行。`cwd` 可以为指定工作目录，工作区 ACL 仍只授权原工作区根。

[原 Job owner](../platform/process/windows-owned-child.ts)与原生 runner 的受限／完整文件启动均使用 `CREATE_NO_WINDOW` 和隐藏窗口的 `STARTUPINFO`，标准流仍走原管道。Windows 可能保留不可见的 console host，它也必须纳入原 Job 的完整成员观察与停止证明，不能因没有可见窗口而省略回收。[真实 Windows 回归](../../test/isolated/jobs/windows-owned-child.test.ts)核隐藏启动、输出、成员身份和完整关闭。 [Windows 子进程回归](../../test/isolated/jobs/windows-owned-child.test.ts)核对启动器直接传递大于 1 MiB 的 Unicode 环境块，保留空值及首尾变量。不同调用方仍独立控制允许交给子进程的内容。

桌面首发工作树经[专用 Windows 监管进程](windows-startup-worktree-guardian.ts)启动已校验的 Git Worker，参数为原工作树请求生成的固定 argv，运行环境限于可信运行时与 Git 所需项。启动时将挂起进程原子纳入 Job 并核对实际成员身份。配套 Service 关闭原控制管道即触发停止，监管进程等到原进程退出、Job 活动数为零、输出排空与句柄关闭，再持久化已停止的证明。冷恢复依据该证明或新的 Windows 启动身份继续补偿。 [进程属性 API](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute) [工作树门闩](../tools/git-worktree/startup-gate.ts)

原生 Runner 在解释器自然退出后先读取实际退出码，再终止 Job 中剩余的进程，并查询活动数直到确认归零或达到现有清理期限。标准输出和错误分别确认读至 EOF。Runner 通过原私有 stderr 发出一条有界诊断，适配器保存为原 Job 的 `details.nativeCleanup`。记录含等待原因、实际退出码、终止前后活动进程数、读取状态、直接关闭的管道与 Job 句柄结果、ACL 清理结果和对应 HRESULT。命令双流继续通过 V7 帧传递，终态依据原 V7 回执及外层原 HANDLE 的停止与关闭证明。无法读取实际退出码时保存空退出码和结果未知，输出读取或转发未确认时也保留结果未知。取消及超时沿用公开回执的退出码约定，诊断中的实际退出码为空。 [原生 Runner](../../../../native/windows-sandbox-runner/src/main.rs) [跨 Job 持锁回归](../../test/isolated/jobs/windows-shell-cleanup.test.ts)

全部命令共用原生启动和监督链路。受限后端把权限层已核实的默认范围只读调用映射到 `read_only`，只准备本次临时权限，不进入工作区 ACL 账本或互斥锁。Windows `Path`／`PATH` 在附加固定工具路径前合并为一个 `PATH`，避免大小写重复键让 Bash 丢失工具目录。

已结算的 Windows Shell Job 从有限 stderr 尾部读取可识别的命令查找诊断。PowerShell 从命令未找到的异常记录报告具体名称，包含 `SilentlyContinue` 后仍有记录的探测。Git Bash 使用执行或 `type` 的原查找报错，也可用独立字面量 `command -v NAME`（含尾随 `|| true`）的空输出和结束状态识别未命中。脚本最终状态和退出码保持原值，单靠退出码或任意复合脚本的空输出不推断未命中。路径核对基于本次启动 PATH、当前工作区、Windows 用户／系统 App Paths 的默认值和 `KITE_SHELL_TOOL_DIRS` 中按分号声明的绝对目录。从 Job 的工作目录向上最多检查 12 层，到工作区根为止。检查目录本身、bin、带 package.json 的本地依赖启动目录，以及通过 pyvenv.cfg 标识的直接子目录中的 Scripts。识别虚拟环境时最多读取 256 个目录项，不读取配置内容或执行项目脚本。按实际命令名、常见可执行扩展及 Job 的 PATHEXT 匹配，读取本地固定磁盘的文件属性，遇到重解析点即停止该路径的检查。原 Job 保存至多八个候选及来源，后续调用沿当前 Shell 授权。 [查找实现](windows-command-lookup.ts) [Windows 原生回归](../../test/isolated/jobs/windows-command-lookup.test.ts)

运行时对 OfficeCLI 和 ripgrep 使用[分块文件身份校验](launch-identity.ts)，每次读取至多 1 MiB，核对完整 SHA-256 和读取前后的文件身份。

[Office 工作区](../../../office/README.md)维护平台发行资产和摘要校验，Agent 负责可信目录、启动身份与进程控制。Windows x64 和 macOS arm64／x64 将 OfficeCLI 1.0.161 与 ripgrep 15.2.0 同放在包内 `platform/process/tools`。其他平台不提供随包工具。源码安装和 Agent 构建共用资产准备入口，按平台选择上游发行资产并核对大小和 SHA-256。rg 解包后还会核对可执行文件的大小和 SHA-256，源码运行直接读取已校验的本地缓存。工具和许可证齐备后写入清单，macOS 签名后将实际摘要写回同一清单。Service 绑定包内文件。Windows 已确认不使用 rg 的只读计划跳过派发时的 rg 文件读取，不额外把工具目录加入 PATH。搜索、动态命令和未确认的计划仍验证 rg 后再提供工具路径，系统提示词记录由同一资产确认的 rg 版本。 [资产准备](prepare-shell-tools.ts) [本地开发](../../../../docs/development/local-development.md) [运行时](ripgrep.ts) [随包工具回归](../../test/isolated/jobs/ripgrep-package.test.ts)

Runner 按完整转义命令行的 UTF-8 字节数选择 Git Bash 启动方式。实机 Git Bash 的 `-c` 参数在约 8 KiB 时已经出现截断。完整命令行小于 8 KiB 的脚本作为一个 `bash -c` 参数传入。MSYS 会拆开未加引号的换行符，即使脚本只有几行不带参数的命令，也必须按完整脚本引用。其余脚本先通过本次私有标准输入管道完整接收，再由 Bash 执行。启动路径会核实脚本已送达。进入用户脚本时，标准输入已到 EOF，用户脚本可使用重定向、管道或 here-document 给子程序传入数据。实机回归覆盖短多行脚本中末条命令的失败状态、低于 Win32 上限的多字节 here-document，以及超长脚本中的引号、退出码和原 Job 清理。 [Windows Job 回归](../../test/isolated/jobs/windows-shell.test.ts)

[普通 Shell 环境](../permissions/shell-assets.ts)不按变量数量、总字节数或单值长度裁剪，保留可表示的空值及非标识符键。Windows [Runner](windows-shell.ts)分块传递首个请求，接收端按实际送达字节读取。[macOS 监督进程](../platform/process/shell-supervisor.ts)和 [launchd 通道](../platform/process/darwin-launchd-supervisor.ts)按实际大小接收启动环境，其他控制消息继续受原限制。系统创建进程仍可能失败，确认系统返回 E2BIG 和清理完成后明确报告失败，清理无法核实时仍保留未知结果。见 [Windows 传输回归](../../test/isolated/jobs/windows-shell-transport.test.ts)及 [launchd 通道回归](../../test/isolated/jobs/darwin-launchd-channel.test.ts)。

固定 Git Worker 的额外目录在 Windows 通过 directWorkspace 的可选 worktreeRoots 传递目录和身份。原生准备层在授权前核对卷号、文件 ID、重解析点与规范路径，并在设置 ACL 期间持有禁止删除共享的目录句柄。普通 Shell 从直接登记或切入的关联工作树运行时，命令的 workspace_write 范围包含本仓库双向核验的 Git 公共目录，随同工作目录参与命令摘要校验。macOS 按相同目录身份生成本次沙箱范围。该范围包含 Git 的索引、引用、对象及仓库配置，不包含主仓库的工作文件。只读启动和单次 workdir 不产生此授权。

可写工作区范围仍由 [原生准备层](../../../../native/windows-sandbox-runner/src/direct_workspace.rs) 使用 [Windows 可回调的继承传播](https://learn.microsoft.com/en-us/windows/win32/api/aclapi/nf-aclapi-treesetnamedsecurityinfow)。工作区锁等待和传播均可取消。首次在同一工作区锁内持久写入一次未完成账本，传播后再写完成标记。涉及保护路径快照的修改仍先持久保存快照，根 ACE 已存在也不能代替后代准备完成。取消时未创建业务进程且本次临时 ACL 已撤销，才返回原协议的已取消／清理确认回执，撤销不确定仍保 unknown。首次完整传播随文件数增长，完成后复用原账本，下一条命令补全准备时只运行自身。

历史受限 Bash 夹具的[准备层](windows-git-bash.ts)从宿主 `PATH` 选中的 `git.exe` 定位安装，在该安装内识别 Bash、真实 Git 和配套 `libexec/git-core`。若 `PATH` 指向启动器，安装内须有唯一完整的程序树。Git Bash 启动时依次查找内置 rg、所选 Bash 目录、对应 Git `bin` 和继承路径。只读及工作区写入进程使用采用 [IPC 兼容层](../../../../native/windows-msys-compat/README.md)的副本，以满足受限令牌下的 MSYS 信号管道访问。完整文件范围使用原安装，其 MSYS 对象空间与受限副本分开。Windows Shell 构建携带 Runner、兼容 DLL、沙盒服务管理程序和内置 rg。普通 Shell 解析运行时只校验 Runner 和兼容 DLL 的摘要，安装和卸载操作还需分别校验 `Install Kite Sandbox Server.exe` 和 `Uninstall Kite Sandbox Server.exe`，查询状态不触发提权。打包验收始终检查完整文件集。未知关闭保 owner，冷读取不从 PID 重建或重跑。

旧受限后端的 `stageWindowsGitBash` 是兼容夹具准备入口；当前普通 Git Bash 的 `windowsShellAssets` 不调用它。源文件读取所得的摘要用于核实同一安装，受限副本准备和完整内容校验使用准备层内的并发额度。一个跨进程独占文件锁保护同一摘要目录内的副本和清单，竞争者最多等待 30 秒。准备保留已有文件，排他创建缺失文件，失败时等待已开始的读写结算后释放锁。此前已绑定到旧 Full 副本的低层调用继续核对原路径和摘要。 [准备并发与失败回归](../../test/isolated/jobs/windows-git-bash-race.test.ts)

`windowsShellAssets` 发现 Git Bash 时只返回安装路径和当前用户进程类型。没有核实版本时不声明版本。模型目录在装配时读取 Windows 用户默认区域，双流由 Job 适配器按 UTF-8 解码。 [Windows 用户区域 API](https://learn.microsoft.com/en-us/windows/win32/api/winnls/nf-winnls-getuserdefaultlocalename)

[原生测试](../../test/isolated/jobs/windows-shell.test.ts)与 [Service 集成](../../../../apps/service/test/isolated/shell-search-configuration.test.ts)覆盖检索、Git／fork／管道、范围与审批、并发、取消／宿主死亡、准确关闭和冷零重放；事实及安装资格范围归 [Windows active](../../../../docs/active/windows-shell-sandbox.md)。

每次 Windows Shell 仍创建独立 runner、Bash、原 Job、临时目录和双流，下一条命令从原 Workspace／宿主环境开始，不继承前一条的 `cd`／`export`。各 Job 共享已准备的摘要运行时及工作区 ACL 账本。ACL mutex 只串行准备共享账本，实际 Shell 没有 Kite 的执行并发槽。[真实 Service 跨会话回归](../../../../apps/service/test/isolated/shell-concurrency-configuration.test.ts)在实际 Windows／Runtime／SQLite 上核对会话间并行、准确取消、原进程存活、同／不同工作区、权限范围、输出和 temp 分离，以及后续命令状态重置。同一 Workspace 的会话仍共享实际文件和 Git 索引。

两个 Windows 方言共用同一份 Shell 模型指引。前台或 `background:true` 命令的解释器退出后，原生 runner 停止同一 Job 中的剩余后代。需要本地辅助进程时，应在解释器仍运行时完成使用、落盘与关闭。Windows 默认命名管道 DACL 允许 World 读取，双向连接还需要写入权限。实机探针在两个方言的 `workspace_write` 下双向连接都收到 Win32 5，显式授予当前登录 SID 的管道和已批准的 `filesystem:full_access` 加 `network:none` 都能连接。可脱离辅助进程的调用优先使用程序支持的单进程模式。 [Shell 模型指引](../tools/shell.ts) [Windows 命名管道权限](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)

同一实机对照核实了文件替换的两类失败。已有句柄不允许共享删除时，`ReplaceFileW` 在普通进程及原 Job 中均返回 Win32 32。保留 ACL 的替换还需对替换源取得 `WRITE_DAC`。工作区准备层在原 capability 的内容写入与删除权限外，加入仅对文件生效的继承 ACE，允许工作区文件完成这种替换。目录只传递文件 ACE，区外文件和只读 Job 仍受原范围约束。工作区锁内核对这项文件继承权限，旧账本缺少时先保存未完成标记、补齐已有后代，再标完成；取消后沿原账本恢复。 [ReplaceFileW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew) [原生准备层](../../../../native/windows-sandbox-runner/src/direct_workspace.rs)

2026-11-18 在 PowerShell 5.1.26100.10066、PowerShell 7.6.9 和 Git Bash 的真实 Job 中，已存在和新创建的工作区文件均可用 `.NET File.Replace` 完成保留 ACL 的替换。夹具核对目标 ACL 字节、源文件消费、持有句柄时的 Win32 32、目录和区外文件的 `WRITE_DAC` 拒绝，以及下一只读 Job 的拒绝。原生 Cargo 还核实已完成旧账本的原 SID 复用与升级后热路径免重写。 [文件替换回归](../../test/isolated/jobs/windows-file-replace.test.ts) [文件权限取舍](../../../../.agents/notes/implemented/bug-fix/2026-11-18-windows-workspace-file-replacement.md)

同日以当前 Runner 在隔离 Kite Native 开发制品中，用已有 OpenAI 连接的 `gpt-6-luna`／high 和完全访问复测五页中文「新品上市计划」。PowerShell 7.6.9 与 Git Bash（Git for Windows 2.56.1）分别执行 7／16 个 Shell Job，各有一次跨命令丢失未保存驻留修改而报 `Slide 1 not found`，随后模型自行完成保存与交付。23 个 Job 均确认清理和进程树停止，轮次结束及冷导出时均无所属 OfficeCLI 残留，PPTX 独占读取通过；未出现管道拒绝或共享冲突。`locale 'zh-CN' inferred from OS user culture` 是 CLI 的信息提示，未造成该命令失败。

两份归档文件经 ZIP／可编辑文本结构核对，并由 Microsoft PowerPoint 16.0 只读打开、导出全部五页且原件摘要不变。Kite 冷重开均显示五页且无模型重放；PowerShell 首次预览在 22 秒内未显示五页，冷重开恢复，首开原因尚未确认。

22 条可核验业务输入快照均为 OpenAI／Responses／`gpt-6-luna`／high，并携带实际方言与通用进程指引；另 9 条输入快照读取返回 `model_input_hash_mismatch`，保留为独立核验限制，不计为 Shell 执行失败。本轮未改审批、执行审核或客户端，核对的 1,704 个已跟踪文件内容哈希保持一致。以上仅覆盖本机 Windows x64 开发制品与完全访问，不扩大工作区受限管道或安装发布资格。

`shell.command@1` 及其承载的 `git_worktree` 子步骤不再受 Kite 逐会话 Shell 槽或 `processConcurrency` 限制。授权和取消按原持久 Job 寻址，关闭未知时仍保留原句柄、绑定及清理责任。旧冻结描述符仍可比对，不作为调度许可。通用进程任务继续按 `processConcurrency` 调度（默认取可用逻辑处理器数的一半与内存限额的整 GiB 数的较小值，向下取整且至少为 1）；资产校验的有界读资源和每次命令的原生进程树权限另计，不是 Shell Job 数量限制。[Shell 并行与资源隔离回归](../../test/isolated/tools/shell/process-capacity.test.ts) · [Service 压测](../../../../apps/service/README.md#默认-shell-装配)

2026-12-09 Windows 安装态候选实测一个主 Agent 和同一父会话下两个子 Agent，各发起五条 PowerShell。三组均有四条真实运行、一条等待。逐组释放槽位后，只有所属会话的下一条命令启动。15 条命令的原输出和清理均核实，客户端正常退出。真实 Store 回归另覆盖两个主会话同时饱和、同根兄弟并行、排队取消和实际清理结束后归还原槽位。[调度回归](../../test/isolated/tools/shell/process-capacity.test.ts)

此前验证主、子两组槽时，Windows PowerShell 5.1 的一次原生 Service 配对测试使用同一 Runner，保持四条主命令运行 180 秒，期间由一个子会话在同一模型批次发出六条命令。共享名额时第一条子 Job 从计划到运行耗时 181,894 ms，两组分槽时为 577 ms。在该固定压力下，主会话提交到六条子 Job 全部成功分别为 188.7 秒和 8.57 秒。两边均核对原输出及十条命令的清理证据。该数据属于当时两组槽的实现。

显式[启动计时夹具](../../test/fixtures/windows-shell-timing.ts)可用 `bun packages/agent/test/fixtures/windows-shell-timing.ts` 复现；只运行隔离固定命令，不增加普通客户端入口或性能阈值。2026-11-05 Windows x64／Bun1.4.4，异步化前8次采样去掉首个完整调用后，同步 start 中位约739ms，校验期间最大心跳间隔约793ms；异步化后同入口同步 start 约0.04ms、最大心跳间隔约38ms，热调用总耗时中位约860ms。完整内容校验仍占数百毫秒，不承诺减少总 I/O。直接 Bash 启动约35ms的比较省略授权、校验、受限令牌／Job／ACL及清理，只是本机下界，不代表可省掉这些边界。数据仅为本次源码与本机隔离采样，不构成其他机器的延迟保证。

2026-11-05 本机 Windows x64／Bun1.4.4 对本轮源码运行原生 Cargo、上述 Shell／Service、原 Job owner 与 Windows stdio MCP 回归通过，新增实际 Path 大小写、部分继承恢复、锁等待取消、撤销失败保守结算及目录联接外部写拒绝断言。隔离 Native 制品在50000文件工作区运行同一组合写入／管道脚本：准备中取消约147ms确认、业务文件未写；切换会话后执行新命令，约14.1秒完成权限恢复、写入与正确输出，exit0、原 Job 空树及资源关闭均确认。持续界面采样与控制台观察未见新增终端，取消后 Main 心跳最大约32ms、renderer帧间隔最大约88ms；此场景未复现此前报告的长时间整窗冻结，不外推其他冻结原因或安装／发布资格。首次完整 ACL 准备成本仍随文件数增长。

## Windows 桌面 PowerShell 回退

发现 PowerShell 时，固定版本探测直接使用刚读取的程序和依赖身份。后续 AST 解析前核对宿主解释器 EXE，命令启动由 Runner 固定解释器，不重复读取依赖 DLL。

Windows 桌面的 [PowerShell 探测](windows-powershell.ts)从 `GetSystemDirectoryW` 定位系统版本，同时枚举本机 `PowerShellCore/InstalledVersions` 的 32／64 位安装登记、系统 `Program Files/PowerShell` 的实际子目录及系统程序目录内的启动 `PATH` 项。候选不固定安装 ID、目录版本或主版本号；逐个核对实际 `pwsh.exe`、引擎和主要 .NET 启动资产，以无 Profile 的固定命令读取真实版本、edition 和解析器位置。系统版本与全部可用独立运行时按[数值版本](installed-shell-version.ts)比较，选择最高版本；同一数字版本的正式版高于预发布版。安装目录与关键文件经解析后须仍位于原路径，工作区、仅位于用户目录的命令别名和未登记的用户目录解压版不参加宿主解释器探测。旧 `discoverWindowsPowerShell7` 导出名仅为兼容，发现逻辑不限于 7。[PowerShell 的 Windows 安装方式](https://learn.microsoft.com/en-us/powershell/scripting/install/install-powershell-on-windows)

候选无法启动、安装不完整或版本核验失败时，继续检查其余候选。探测进程一旦启动，超时由原进程所有者关闭。关闭结果未知时将错误返回给设置与装配调用方。并发发现等待全部已启动探测结算，不能以回退掩盖关闭未知。桌面 Service 启动时探测版本，设置页主动刷新安装信息，普通 Run 使用当前结果；版本排序和本机最高选择见[排序回归](../../test/isolated/jobs/installed-shell-version.test.ts)与[原生策略回归](../../test/isolated/permissions/powershell-command-policy.test.ts)。

每个命令由 [Windows Job 适配器](windows-shell.ts)固定解释器、范围和资产。Git Bash 与独立 PowerShell 运行时使用 V7 已有的运行时目录字段，来自对应本机环境准备结果；系统 Desktop 运行时由 [原生 Runner](../../../../native/windows-sandbox-runner/src/main.rs)定位系统路径。布局差异依据已核验的安装描述处理，不按固定版本拆分授权或 Job 生命周期。Runner 核对选中的 EXE 摘要并保持原读句柄到进程创建。模型配置使用同次探测的版本与 edition，审批分析从所选安装取得 AST。按会话装配归 [Service owner](../../../../apps/service/README.md#默认-shell-装配)。

Runner 以非交互、无 Profile 方式直接启动 PowerShell。脚本经所属 stdin 管道按 UTF-8 与长度传递，双流继续由原 Job 收集。可证明的只读命令在受限范围下使用 `read_only`，工作区与完整文件写入使用各自令牌。取消、有限超时、父退出和清理复用原监督与回执。网络约束、审批和安装证据归 [Windows active](../../../../docs/active/windows-shell-sandbox.md)。

复合脚本按 PowerShell `-Command` 的顶层作用域执行，脚本里的函数能访问本次调用的 `$script:` 变量。Runner 在原 AST 的各根执行块内部通过 `finally` 捕获结束时的 `$?`，避免 dot-source 调用返回后重置成功状态；保持原参数、顶层作用域、提前 `return` 和显式 `exit`。根块按实际 AST 能力识别，不按版本号分支。末尾未处理的原生失败及管道失败按 PowerShell 语义返回 1；后续语句主动处理非零可正常成功，独立原生命令仍透传实际退出码。 [PowerShell 作用域](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_scopes?view=powershell-5.1) [Windows Job 回归](../../test/isolated/jobs/windows-shell.test.ts) [安装版本退出码对照](../../test/isolated/jobs/windows-powershell-exit.test.ts)

Runner 从 PowerShell AST 识别独立命令，再按实际 Job 内的命令解析确认原生应用。原生应用的非零码进入原 Job 回执。固定内置 `rg` 的单条调用也显式传递 `$LASTEXITCODE`。未捕获的命令找不到和应用启动异常分别返回 127 和 126，并记录原错误类型及消息。复合脚本和动态调用可检查 `$LASTEXITCODE` 并显式决定退出状态。成品继续按原 Job 的成功终态归档。见 [Windows Job 回归](../../test/isolated/jobs/windows-shell.test.ts)和[文件交付](../business/output-collection.README.md)。

默认 Windows Git Shell 仅对已核实的工作区只读 Git 和 rg 参数使用固定程序。受限 PowerShell 工作进程调用同一安装的 Git 或随包 rg，也可直接写出核实的字面文本，不解释 Bash 源码。查询范围与工作进程摘要进入授权，实际任务核对只读范围。其余 Bash 脚本仍按完整安装授权。历史受限 Git Bash 含 Git 或 JSON 提取的只读序列和受支持的 PowerShell Git 组合由 [分段适配器](../permissions/windows-read-pair.ts) 按单个逻辑 Job 顺序执行。每段确认退出并清理后再启动下一段，`&&` 遇到非零退出跳过依赖步骤，`;` 允许普通非零退出后继续。取消、派发未确认或清理未知时不追加执行。

Windows Git Bash 为固定查询或受管工作树准备 PowerShell 时，同一进程内的并发与后续 Run 共用首次成功的版本探测。探测失败可重试，启动工作树进程前仍核对原可执行文件和依赖。桌面端更换版本后可重新打开 Shell 设置或重启 Service。

各后端的独立 Git 查询均固定 Git 可执行文件，并沿原 Runner 请求把活动进程数限制为解释器和一个 Git 进程。Git Bash 查询与工作树操作使用运行时清单提供的真实 Git 路径，PowerShell [优先使用完整安装的真实 Git](windows-git-bash.ts)，即使 PATH 前方另有独立启动器。没有完整安装时保留可用的独立 Git，普通命令仍沿用原 PATH 顺序。见[PowerShell Git 选择测试](../../test/isolated/jobs/windows-powershell-git.test.ts)。适配器移除继承的 Git 环境选项，再关闭 Git 协议和交互提示。项目配置要求运行外部 clean filter 等助手时，Git 可能报告助手启动失败。原 stdout、stderr 和退出码照常保存。

### 类型统一后的真实模型复测

当前可重跑[Windows Shell 原生 Job 回归](../../test/isolated/jobs/windows-shell.test.ts)、[Service 审批和派发回归](../../../../apps/service/test/isolated/windows-shell-auto.test.ts)。历史模型和成品观察另按下文的本机范围阅读。

2026-11-18，在 Windows x64／Bun 1.4.4／Electron 44.3.0 的隔离 Kite Native 开发制品，用现有 OpenAI 连接的 `gpt-6-luna`／high／完全访问复测同一五页中文「新品上市计划」任务。PowerShell 类型自动选中 7.6.9，Git Shell 使用 Git for Windows 2.56.1；OfficeCLI 仍为同一字节的 1.0.161。两个 Run 均完成，分别执行 5／7 个 Shell Job，12 个 Job 的派发权限叶均为 Full，均确认清理及进程树停止，工具审批为零。持续进程观察、任务结束及冷导出后的检查均无所属 OfficeCLI 残留；两份交付原件独占读取通过，未见命名管道拒绝或共享冲突。

Git Shell 有一个真实失败 Job：先前命令 `create/open/add slide/get` 未保存就退出，原 Job 正常停止驻留进程，下一命令报告 `previous session ... without flushing` 和 `Slide 1 not found (total: 0)`。模型自行改为同一命令内批量编辑、保存及关闭，成功重建并交付。`locale 'zh-CN' inferred from OS user culture` 在两类 Shell 都出现，仍为信息提示。

PowerShell 的 5 个 Job 虽均记录 exit 0，逐行检查仍发现 `officecli help pptx view screenshot` 报 `unknown verb 'view'`。同字节 CLI 独立执行返回 1，原生 PowerShell 5.1.26100.10066 和 7.6.9 执行原复合命令也均返回 1，Kite 却结算为成功。进一步用不依赖 OfficeCLI 的 `Write-Output 'before'; cmd.exe /d /c exit 23`，两版本原生 `-Command` 均返回 1，原 Kite Job 均为 0；追加显式 `exit $LASTEXITCODE` 时两边均为 23，主动用后续输出处理错误时两边均为 0。修前差异位于 [PowerShell 启动包装](../../../../native/windows-sandbox-runner/src/lib.rs)的 `build_powershell_command_line` 复合脚本分支；不能据成功 Job 数断言全部内部命令成功，也不能把此问题归于 CLI 或审批。修复同时保留显式退出及脚本主动处理非零结果的语义，验证见下文。

两份冷导出 PPTX 均为五页、按指定顺序包含可编辑文本，后四页各有两条可执行要点。Microsoft PowerPoint 16.0 只读打开并导出全部十页，逐页检查文字与排版，原件摘要未变。Kite 的首开及冷读差异归 [Desktop owner](../../../../apps/desktop/docs/conversation.md#windows-集成终端-shell)。19 次业务模型请求中，15 份可读输入快照确认 OpenAI／Responses／`gpt-6-luna`／high、实际方言和通用进程指引，另 4 份读取返回 `model_input_hash_mismatch`，仍是独立核验限制。原始命令、双流、权限、过程、成品、版本对照与最小复现位于该组原始材料。本轮只复测和定位，测试期间所核对负责目录的 919 个文件摘要未变，未改 Shell、审批或 OfficeCLI 实现；这不构成安装发布或其他机器的资格。

同日后续修复上述通用包装错误。PowerShell 5.1.26100.10066 和本机最高 7.6.9 各以 14 组原生 `-Command` 对照真实受管 Job，覆盖末尾失败、主动处理、显式退出、管道、提前返回、参数与 begin/end、函数／类及 `$script:` 作用域；28 个 Job 全部按预期结算并确认清理。原 `rg | Out-String` 用例也按原生管道失败语义核对为 1。原生 Runner 45 项测试通过，协议仍为 V7，未修改审批或 OfficeCLI。工具描述明确进程内未保存状态不能跨调用保留，已确认清理的终态还向后续模型说明从落盘文件继续；原 stdout／stderr 与回执不被改写。相关验证及通用反馈归 [Shell 工具](../tools/shell.README.md)。原四条输入读取失败由 Service 响应 schema 漏保留图片造成，补全后同一历史 19 条全部完整核验，模型调用总数仍为 19；实现与完整性边界归 [Service owner](../../../../apps/service/README.md)。首次复测的失败事实保留为修前证据。

最终退出状态回归进一步覆盖 trap、using namespace、`#requires`，并按真实 AST 能力在支持的安装上核 clean 根块，合计 37 个受管 Job 与 37 次原生对照通过。原错误帮助复合命令和三组最小命令另在两种安装各重放一次，八组退出码、清理与停止均一致，原错误命令现在准确返回 1。本机缓存中一次构建目录清理与测试并发导致的资产缺失属于验证夹具竞态，先完成正常构建后串行重跑通过，未放宽资产核验。

修后真实模型三段 Run 共执行 14 个 Shell Job：PowerShell 首次未交付，原生对照确认是模型参数和语法错误；原会话一次继续后只新增一个成功 Job 并交付。Git Shell 保留一次不支持的帮助命令失败和一次未保存状态丢失，模型自行恢复。所有 Job 均确认清理／进程树停止，Full 工具审批为零；最终两份可编辑五页 PPTX 均可打开。23 条实际请求完整核验，其中两条含最终进程作用域反馈；真实模型和最终窗口范围见 [Desktop owner](../../../../apps/desktop/docs/conversation.md#windows-集成终端-shell)。没有为 CLI 保活已结束 Job 或隐式保存；原命令仍在运行时的后台监督和取消关系保持。

同日接续复验使用两个全新会话和相同任务、OpenAI `gpt-6-luna`／high／Full，PowerShell 7.6.9 与 Git Shell 分别执行 10／13 个 Job，均在一次用户提交内自行交付。PowerShell 无失败 Job；Git 有三次准确上报的失败：把本次 Job 的 `KITE_OUTPUT_DIR` 跨调用复用导致文件不存在、未保存幻灯片导致后续批处理读取零页，以及开启 CLI 的 `OFFICECLI_RESIDENT_FLUSH=each` 后一次批处理报「无法删除要被替换的文件」。后者的原派发为 `windows-full-job / full_access / internet`，原 Job 清理与进程树停止均确认；错误不能记成审批拒绝。模型随后自行恢复并交付。23 个 Job 的派发模式均为 Full，工具审批为零，结束与冷导出检查未发现所属驻留残留或持续文件占用。

文件替换异常仍未定位：保存的文件副本来自后续恢复后，不能冒称故障发生前的原件。对同字节 CLI，在该恢复后副本上直接启动驻留程序，分别以 each／auto 执行原 50 项批处理、保存及关闭均成功；同副本的受管 PowerShell Full Job 也成功并确认清理。这些对照未复现原文件／启动状态，不能据此归因于 CLI、Job 生命周期或权限，也不能将本轮 Shell 执行写成全绿。两份最终 PPTX 均通过五页可编辑结构、PowerPoint 16.0 十页导出／逐页检查及原件摘要核对；首次与冷预览均约 0.8 秒，32 条实际模型输入完整核验。证据沿用该组原始材料，包含原三次失败、进程与独占读取、加载轨迹、输入读取和文件替换隔离对照。复验期间 919 份负责文件摘要无变化，未修改实现、审批或 OfficeCLI；本机开发制品与原首开延迟未定位的边界保持。

## 默认 macOS 宿主 Shell

[桌面预览通知](desktop-preview.ts)仅在应用身份匹配当前 Job 的授权证明时发送，排除普通 Shell、权限查询和单纯启动应用。只传递定位目标所需的数据，发送失败不影响已派发操作。[视觉回退](../tools/computer-vision.ts)与普通应用操作授权隔离。视觉 Job 只核实当前窗口、应用实例和界面状态，Tool 收到成功回执后通过配对 Main 捕获或投递。不会以任意 Shell 命令替代。窗口选择排除同进程窗口左上角不可访问、未获焦的 66 × 20 系统共享标识，避免将其当成文稿。

Shell 工具没有图形入口。macOS 电脑操作在内部 Job 中以 `gui` 绑定目标名，必须与固定动作、应用身份和授权一致。

[固定桌面操作](desktop-application.ts)沿用图形 Job 的监督和取消。派发核对已接纳的应用身份和模式。Service 的辅助功能预检与实际 GUI 进程的权限可能不同，后者在操作前独立检查。打开文稿只发送一次请求，窗口尚未出现或临时窗口在标题读取时消失，可有限次重新观察。前台输入后短暂等候标题控件更新，复核窗口实例、字段正文与文稿 URL，独立保存仍须匹配最新状态。[执行程序](desktop-app-worker.mjs)只从最新窗口选择唯一名称的控件，按进程和窗口核对操作前后的观测。多窗口返回候选，要求显式选择。拒绝过期引用和重名控件。空白文本框赋值使用辅助功能接口，目标文本文件需与唯一窗口标题匹配，打开空白文本和保存按[应用授权](../../../../docs/active/authorization.md#内置桌面应用操作)核实路径，[协作回归](../../../../apps/service/test/isolated/desktop-user-interaction.test.ts)覆盖被动查看、选项变化、内容变化和进程替换。新建文档可在同一 Job 内绑定新窗口并通过其关闭按钮触发后台保存。核对文稿 URL 和正文，停止于用户接管或冲突，禁止普通点击关闭原生窗口。输入须核对完整文稿 URL，保存时比对有界 UTF-8 内容及文件描述符身份，调用者再独立回读。底层错误仅映射有限代码和交付状态，不带原始错误正文。只有已验证的电脑动作可以在 Aqua 域启动固定程序。原资产复核、私有临时目录、独立 resource coalition、输出和全树停止证明沿用原 Job。委托系统服务另行启动的进程在 coalition 之外。配置了显式私有保护的宿主不提供该能力。普通工作区或完整范围的 Shell 仍走下述 Seatbelt 与 Background 路径。

macOS 宿主 Shell 给 launchd guardian 的认证保留 10 秒，Job adapter 等待完整就绪的总期限为 15 秒。总期限覆盖 broker 启动、认证、原执行资产复核及命令启动。macOS Shell broker 在收到取消或父进程断开时结束待认证的启动，按原标签请求清理本次监督服务。命令已发送时，取消沿原监督通道请求停止。认证超时和提前取消后的通道清理、迟到认证及慢握手由[通道回归](../../test/isolated/jobs/darwin-launchd-channel.test.ts)核对。

取消发生在派发业务帧之前时，broker 在确认原 launchd 登记和监管目录已清理后，通过原管道发送绑定请求 nonce 和本进程 PID 的取消确认。Job adapter 核对单一完整确认帧、正常输出 EOF 和原 broker 的零退出码，在完成其所属临时目录清理后结算为已取消并释放执行名额。缺少完整证明时保留原句柄和未知结果。若只缺临时目录清理，则允许沿原身份重试该清理，已记录的结果仍保留。[启动接管回归](../../test/isolated/jobs/shell-startup-handoff.test.ts)核对取消结果、原资源释放和同一 Runtime 后续执行。

2026-11-16，macOS arm64／Bun 1.4.4。本地 Agent 构建的 Shell 经过隔离开发 Service 执行，原 Job 以退出码 0 结算，输出接口和后续模型均收到准确 stdout，并核实原进程树停止及原 launchd 登记移除。真实原生 Shell 在隔离夹具施加启动延迟后约 6.8 秒就绪，随后正常返回输出和停止确认。认证前取消的对照核实原登记清理和零命令派发。通道、启动和原资源交接回归共 57 项通过。

[启动文件身份](launch-identity.ts)在同一个no-follow FD上读至真实EOF并计算完整SHA，每次调用只持一个 `max(1,min(fileSize,1MiB))` scratch，按块读取所选运行时等大资产并计算当次摘要。stat／opened／after／当前canonical对象的regular-file、dev／ino／mode／size／mtime／ctime一致性均复核，增长超过原大小提前拒绝，短读继续，所有失败仍关闭原FD。宿主准备与guardian各自执行原新鲜度检查，分块不是省略复核或改变broker／guardian／coalition结构。[定向回归](../../test/isolated/jobs/launch-identity-bounded.test.ts)核空／小／多块短尾、强制短读、单scratch上限、同大小尾篡改、读中增长／截断／替换／mode变化和异常关闭；真实取消／父死亡门禁仍由原Shell测试负责。缓冲区取舍见[完整验证与有界工作内存](../../../../.agents/notes/implemented/architecture/2026-10-16-bounded-verified-file-reads.md)。

[运行目录清理](launch-identity.ts)在 Electron 宿主内通过 original-fs 检查和删除真实目录项，避免把开发制品中的 ASAR 文件当作可遍历的子目录。不改变进程全局归档设置。同步监督器和异步清理均核对原目录身份，不跟随替换的链接。

[host-preparation](host-preparation.ts)捕获真实 canonical Workspace、controlBase、自定义显式保护／只读资产，以及所选运行时、Shell、guardian 和 sandbox-exec 的 dev、ino、mode 与文件摘要。可信 host 可提供 `executionScope`，由[范围 helper](../execution-runtime/sandbox.ts)一次解析独立 filesystem/network tuple；正式 Service 始终从最终接纳的 dispatch snapshot 提供这一 resolver，人工/模型批准不改整场权限。Workspace 仅写授权 Workspace/本次 temp，Full 允许普通宿主写；network=none 拒全部网络，包括 Unix socket，internet 开 IP，Workspace 仍拒 Unix bind/outbound。旧显式低层 `filesystemScope` 工厂保其原联网 ABI，不作为新正式默认权限。所有后代继承 Seatbelt，宿主 HOME 与工具链保留；默认 Service 不再自动增加 Profile、配置、认证、controlBase 或整运行目录遮挡；自定义显式 private roots／只读资产仍拒相应访问与祖先 unlink，Full 不覆盖这些显式宿主上限。temp 在 Workspace 外、0700、拒 native exec/map；注入环境变量仍移除。同 UID 非合作外部替换仍属原可信宿主边界。

[launchd broker](../platform/process/darwin-launchd-supervisor.ts)以随机准确标签在本用户的 Background 会话注册 guardian。Shell guardian 及其命令进程使用 `ProcessType=Standard` 的资源调度。共享 helper 为 MCP 和 Browser 选择 `Background` 调度，[MCP owner](../mcp/README.md#显式-stdio-guardian-port)维护其独立标签、coalition 和有界双向 RPC。控制文件/Unix socket 位于当前用户私有权限的监管目录，秘密握手独立于公开 Job nonce，先核 launchctl 返回的准确 guardian PID，再传业务帧。相对 socket 路径支持长 Profile 路径。guardian 在启动业务前取得[owned resource coalition](../platform/process/darwin-owned-coalition.ts)，原自身 unique/pidversion/coalition 稳定且内核 task count 必须为 1。fork/exec/setsid/orphan 后代仍属于该资源 coalition。有界 PID 观察只用于选择成员，信号用内核原 pidversion audit token，绝不回退数值 kill。

2026-11-16 在 macOS 27.2.1 arm64、Bun 1.4.4 上，对同一隔离 Shell 交替各执行六次，唯一配置变量是 guardian 的 `ProcessType`。从 Job start 到收到原生命令就绪帧，`Background` 的中位数为 423 ms，范围为 215–849 ms。`Standard` 的中位数为 150 ms，范围为 146–152 ms。guardian 完整资产核验的中位数从 182 ms 缩短到 43 ms。十二次均成功执行并确认监督结束。该测量从 Job adapter `start` 开始，排除模型、审批和资源排队。

自然退出、cancel、父 EOF/SIGKILL 加入同一次停止。完整子树为空要求原 guardian 仍在同一 coalition、内核 count=1、原命令根已退出，再核原根/组证明及准确 reap。只有本次 coalition 的证明才保存 `processTreeStopped:true`；普通 POSIX groupStopped 继续只表达原组。正常 broker 尝试准确 bootout，再须核准确 label absence 和原私有目录清理才交付私有 terminal；adapter 暂存首个终态，等原 broker 的真实 exit 与 stdout/stderr close 后才发布原 Job 的 ended 结果。失联、容量不足、身份漂移或清理不确定保存 unknown。父已退出时 guardian 只在全树证明后删除原目录并撤销自己的注册。原 cold reference 仅供读取，不创建新 handle 或重跑。

[Shell process evidence](shell-process-evidence.ts)的 closed v1 `shell-owned-coalition` 随原 reference／terminal 保存，不另建 journal。binding 固定原 Session／Execution／nonce，原 `supervisorPid` 保 broker，`launchdGuardianPid` 区分 launchd 直接拥有的 guardian。启动 reference 是独立不可变快照；terminal 保存原 root 的 WNOWAIT kind/status、准确 waitpid pid/raw status/match/reap、coalition 原 unique/pidversion／claim和terminal count1、registration 清理及 broker 的实际父方 exit/reap。guardian 的 exit 恒为 null，只记录实际原 birth 已 absent 或被新 birth reuse，不能代造 launchd reap。首个私有 terminal 不被后来帧覆写；缺 broker 回收在原有限期限内保 unknown，迟到停止证明不改写已记录的未知 effect。取消期限为 grace+4000ms，纯 decoder 只读原数据，不取得新控制权。

Shell 在原 broker spawn 后立即登记所属 handle。启动超时、协议错误或首帧写入失败沿 `JobStartError` 把同一个 handle 交还 Execution；保持原双向通道，以原 nonce 取消并接收迟到 ready／停止证明，不提前发送 EOF。每次读取 reference 取得独立快照，迟到身份只补充原 handle 当前可证明的身份，不改写已经返回的快照或已记录的 unknown 效果。未确认原树停止及所属资源清理时，dispose 拒绝释放；取得原证明后可重试同一 handle，不能重发业务命令。无 PID 的原 spawn 失败仅在本次清理完成后按未创建 broker 结算；清理失败保 unknown，原因解除后凭原零 broker 证明重试同一清理，不再 spawn，也不覆盖原未知业务结果。[启动接管回归](../../test/isolated/jobs/shell-startup-handoff.test.ts)覆盖迟到 ready、协议／写入失败、停止未知、零 broker 清理重试及 Runtime 关闭。

macOS Shell 在创建监督进程时，仅对同步抛出的 spawn EAGAIN／EINTR 重试一次，取消后或已返回进程对象后不重试。同步创建失败且清理完成时释放名额，清理未确认时保留未知状态。启动异常通过本进程的 `kite.shell.start.failure` 诊断通道传递阶段和原始异常，执行记录使用固定错误码或阶段与系统错误码（如 `shell_spawn_eacces`），不写入原始路径和参数。

创建任何临时资源及调用 host resolver 前，纯平台／取消／输入／启动资产预检的失败以 `JobStartError(undefined)` 明确报告未尝试 adapter，保准确 failed／cancelled 并释放原名额。该证书不覆盖 `trustedWorkerLaunch`、`prepare` 或其后的未知资源清理。上述回归通过真实 Runtime／SQLite 连续核四次缺失监督器失败后，同一 Runtime 的健康 Shell 正常执行，原 binding 与执行名额均释放；不以重建 Runtime 绕过资源占用。

launchd 启动失败先标记原启动结束并关闭本 server 已接纳的全部 socket，再等待 server 关闭；结束后交付的排队连接立即关闭。正在核对准确 PID 的认证响应迟到时，须再次核原启动及 socket 仍有效，不能重新接纳业务。关闭 socket 本身不构成进程树停止证明；原注册 bootout、准确 label absence 与树证明仍独立执行。[通道回归](../../test/isolated/jobs/darwin-launchd-channel.test.ts)保留真实启动期限，覆盖认证在途、排队连接及迟到认证的零业务派发。

默认两 Service 的[普通连续任务](../../../../tests/fixtures/unified-agent/soak/continuous-default-shell.ts)仍从原 Files／required Task／detached Shell／wait 完整链取得终态和输出；新 producer 必须消费这份原 Shell 交接，关闭后核完整原 result、startup reference 身份、输出／Command／cursor及Provider零重放。旧 continuous v2 缺字段保持旧语义，有新字段必核严格 decoder 与原 owner；它不补授原九点RSS或全部Runtime资源资格。

[真实 host 测试](../../test/isolated/jobs/macos-host-shell.test.ts)11项/65断言已在 macOS26.7.1 arm64/Bun1.4.2 运行通过：宿主工具/fork/HOME/广泛读取、两种写范围、IP与带无沙箱正例的Unix拒绝、实际 Full 父目录 rename/hardlink拒绝、自然根退出后的 setsid/grandchildren、重复取消/无关存活、长控制路径、输出gap和父 EOF/SIGKILL及准确标签已撤销后的清理。夹具先完整关闭 PID 记录，再原子发布就绪路径；父退出场景核三项均为正整数后才观察实际后代。原清理断言和观察期限保持。默认消费者、最终 Ask/Full 快照、源码树外/持久输出及持续负载分别归[Service owner](../../../../apps/service/README.md#默认-shell-装配)和[韧性 owner](../../../../docs/active/runtime-resilience-qualification.md)。这些不等于跨平台、全部原生资源指标或完整发布 qualification。

自定义普通 host 与 confined 工厂仍可显式接可信 `protectedFiles`，与必须存在且为目录的 `protectedRoots` 分开。[私有文件准备](protected-files.ts)只观察路径及最近存在父目录的 metadata，不读认证正文或计算文件摘要；派发前核父目录和 canonical 名称，允许原文件缺失、稍后创建或正常原子轮换。macOS 规则拒绝原路径／canonical 名称的读取、写入与映射，并保护祖先改名及尚不存在父目录的重定向。认证位于授权 Workspace 内也不取得读取资格。[实际私有文件回归](../../test/isolated/jobs/protected-files.test.ts)覆盖默认 host、Workspace／Full、缺失路径、轮换及低层 confined 工厂，普通 Workspace 写入继续可用。

## Profile Skill 的准确只读来源

本节保留原 Workflow verifier 的低层隔离取舍和历史验证。执行调用链已退役，以下工厂与 helper 不构成当前 Skill 执行入口。

[read-only-source](read-only-source.ts)只接可信verifier在原来源复核后提供的准确canonical Skill cwd。来源必须是保护根的严格子树，不能包含原Workspace或其他保护根，与control双向不重叠；原Workspace仍不能位于保护根内，confined拒绝此选项。全部原目录和祖先身份仍在派发前复验；不是模型参数、通用文件grant或新的恢复控制权。

macOS host在读取deny中精确减去该子树及必要祖先metadata，单独拒绝祖先data／xattr读取；整保护根write／unlink／ioctl和native exec-map禁止保留，Full也不能移动原来源或其祖先。

原目录投影保原cwd、相对导入及忽略目录资源；`contract.files`仍只约束其实际参与摘要的文件，不把该集合当完整目录镜像。外部不合作同UID最后一刻替换仍是原可信宿主边界。[原生verifier整例](https://github.com/ferqx/kite-code/blob/840f71b315e5b2a48f370449ddb3dd5048dfdee8/packages/agent/test/isolated/business/skill-workflow-host-verifier.test.ts)实际核macOS Workspace／Full下完整读取、私有保护、source drift、准确取消与超时的原coalition结束；[正式Service整例](https://github.com/ferqx/kite-code/blob/840f71b315e5b2a48f370449ddb3dd5048dfdee8/apps/service/test/isolated/skill-workflow-profile-host.test.ts)另核完整Run／proof和cold零重放。取舍见[原来源决定](../../../../.agents/notes/implemented/architecture/2026-10-10-profile-workflow-read-only-original-source.md)。

## 固定 macOS confined Shell

同一公开 `@kite-ai/agent/jobs/shell` leaf 的 `createMacosConfinedShellJob(options)` 接受原 `ShellJobOptions` 与可信宿主的 `runtimeReadOnlyRoots?: readonly string[]`、`protectedRoots: readonly string[]`、`temporaryRoot?: string`。唯一 Job input 仍为 `{command}`，没有 Model/HTTP 可选 launcher、profile、网络模式或隔离声明。factory 只捕获事实，不启动进程；真正 start 在普通权限和资源等待后核原 canonical Workspace、只读及保护目录、固定运行时与 Shell、guardian、`/usr/bin/sandbox-exec` 文件 identity/digest，guardian 接收私有帧后再次复核。profile 固定生成于内存，`-p` 原字节及 digest 随私有 executable/argv tuple 使用；缺平台、缺资产、漂移、无效 profile 都不回退普通 Shell。

[macOS 宿主启动](host-preparation.ts)核对打包依赖的身份，并按实际执行范围提供读取或执行能力。打包目录和 Profile 不自动成为禁写目录。附件按本次选中的文件逐一校验和只读绑定。默认 Shell 不按目录名称屏蔽查询。

[macOS 宿主启动](host-preparation.ts)只为经核验的默认工作树创建 Job 增加本次目标和 Git 公共元数据目录的写入规则。缺失的父目录仅允许按准确名称创建，原有只读及受保护路径规则继续生效。创建授权随该次启动结束，普通 Shell 不继承创建目标的父目录权限。

[Seatbelt](../execution-runtime/seatbelt.ts) 固定 restricted read、Workspace write、network deny。显式只读根允许读、拒绝写；protected roots 覆盖 Workspace allow，拒绝读/写/映射。只选明确系统运行依赖与固定 runtime，不从 PATH 搜索 Bun/Node 或自动放行 Homebrew/home。仅显式选择受限工厂的宿主传入自身限制，默认 Agent 不注入目录清单；readonly 根只表示 OS 路径权限，不证明其中的脚本来源或内容没变。业务调用者仍负责原声明/binding、最后业务新鲜度和完整只读脚本/资产封存，不能仅 hash 原可写脚本后重新执行它。

每次 start 建立独立 0700 temp，设置 HOME/TMPDIR/TMP/TEMP；temp base 必须在 Workspace 外，避免任务重命名其宿主容器。显式禁止 temp 的 process-exec 和 file-map-executable；仅遗漏 allow 不构成拒绝。loader/startup 注入环境变量被移除，其他 env 仍由可信宿主显式选择。真实原组停止后 guardian 删除原 dev/ino temp，覆盖父 EOF/SIGKILL；清理身份变化或停止不可核实保留 unknown，不删除替换目录。该文件核验与 spawn 不宣称跨文件系统原子，不能防住任意同 UID 外部攻击者的最后一刻替换。

此 factory **固定禁止 process-fork**。当前实际 macOS 资格确认 Bun JS 与线程正常运行，但 Bun.spawn、fork、libc daemon 和原 session-leader setsid 均被拒绝；same-sandbox signal 无权终止无关进程。需要子进程的脚本不在本 factory 支持范围，须如实失败，不借用户批准扩大权限。普通 createShellJob 仍保持 POSIX 监督契约：真实 allow-fork+setsid 反例证明原 process group 消失后仍可有活 daemon，因此普通 groupStopped 不代表任意已逃逸进程树消失，不能把它当完整进程隔离。confined factory 的 stopped 资格依赖固定 deny-fork 的实际 OS 边界；不开一个可选 allow-fork 模式并沿用同样证明。

[真实 confined 测试](../../test/isolated/jobs/confined-shell.test.ts)覆盖原 allow-fork 逃逸反例、固定 fork/daemon/setsid/foreign signal 拒绝，Workspace/temp 写与 readonly/protected/外部/symlink 拒绝，TCP+Unix 零接收、temp native exec 拒绝、factory/guardian root/profile 漂移零启动、TERM 忽略强停、父 EOF/SIGKILL 与私有 temp 清理、完整公开 manifest 源码树外 guardian 定位及缺资产拒绝。普通 Shell 原后代/自然退出/输出预算测试同时复验。当前实际资格仅为 macOS。

动态服务在同一监听器下按请求读取 server.js，GET 和 HEAD 的 api 路由只传方法、相对路径和查询串。离线脚本只接收声明的 UTF-8 输入，输出经 Files 以 base=null 创建。创建状态不明时返回 unknown，不重试。

Windows 的受管临时工作区位于 Profile 协调目录。所有权记录使用 Windows 私有文件句柄写入和原子替换，位置不在 Runner 可写子树内。创建 Runner 前的临时工作区准入失败按未启动处理，已派发的任务仍须确认进程树和清理结果。

[原生脚本](native-script.ts)解析并固定 Node 身份，Windows 只通过受管 Job 内的 Rust Runner 执行，macOS 使用禁止派生子进程、写私有输入和联网的 Seatbelt。Homebrew Node 仅额外允许读取和映射运行库路径下的动态库及读取相关路径元数据。离线子进程用 /dev/null 作为 OpenSSL 配置，不读取宿主的 Homebrew 配置。单次调用上限 15 秒，输出 64 KiB。开发服务的宿主监听器转发每次请求，通过管道交给常驻受限进程的 Node HTTP 解析器和双工流。最多接受八个在途请求，按序执行，源码改变时先关闭原进程再加载。停止时取消并等待在途调用结束。

[受管访问](managed-access.ts)通过已绑定父目录身份的 Files 句柄读取单文件和排他创建。kite get 仅请求已验证的本机数值地址或经公共出口检查的 HTTPS 地址，使用原主机名校验证书，不跟随重定向。

单次 Node 执行的停止证明与退出码分开处理。未收到完整清理回执时保留未知状态，超限或传输不完整时不发布部分输出。单次 GET 在取消或超时时放弃未完成的解析结果，不再建立连接。

Windows 的常驻服务停止时还要确认原进程句柄已发信号。临时目录清理只处理已知条目，遇到暂时占用时短暂等待并限次重试。不得借此重新执行脚本。

[项目副本](node-project.ts)只选取受支持源码、数据和 Rollup 平台模块，最多扫描 30,000 项。macOS 只允许映射已复制的 Rollup 模块；Windows 在 Rust 启动前按有界记录创建文件。[框架处理器](framework-service.ts)只在受限 Node 内加载项目依赖。宿主通过原有 HTTP 代理转交请求，同一实例以串行更新接收已有源码的变更，每批最多 32 个文件、64 KiB，其他变化重建实例，安装依赖变化需重新启动。

Windows 的[受管脚本与预览](static-preview.ts)从会话绑定的 PATH 定位 Node 和 Python。候选只来自本机绝对目录，显式空路径不会回到 Service 进程的 PATH。仍按实际文件身份和摘要绑定与复核，不把搜索路径或用户环境交给受管脚本。见[受管运行时回归](../../test/isolated/jobs/native-script.test.ts)。

[离线 Python](python-script.ts)复用原生受管管道。macOS 选择开发工具自带的 Python 框架，Windows 通过系统文件夹定位安装根，仅复制标准安装中的有限模块，使用 -I -S -B 和 UTF-8。Microsoft Store 的 Python 别名只读取链接目标，限系统程序目录下 Python 软件基金会的 x64 包。版本化程序和同包 python.exe 必须均为规范路径且摘要一致，不执行别名。Python 只有显式代理请求使用双向管道，不支持常驻 HTTP 服务或依赖项目混用。

框架内的 TypeScript 转译在来宾进程中调用项目已安装的 TypeScript，Vite 的原生配置和插件只在断网来宾加载，不运行宿主插件或启动构建子进程。Vite 用于普通 TS 模块，Next.js 的 Pages SSR 支持 JS、JSX、TS 和 TSX 文件。

解释器传输保留路径限制，Windows 标准库快照排除名称受保护的 secrets.py。管道提早关闭时先等待原启动器清理回执，不能把部分传输视为执行成功。

开发服务必须等来宾完成框架初始化才能发布地址。并发请求在同一实例上按序执行，HEAD 不返回正文；框架初始化失败不发送就绪信号。

Windows 常驻服务的 Job 只允许一个进程，框架在来宾内使用原生目标路径解析，不启动外部命令探测工具链与映射驱动器。启动阶段消息有数量上限，不能作为就绪或授权证据。启动失败且原进程树和临时目录已确认清理时只返回有界的错误类别，未经确认仍保留未知结果。

活动监听记录只存在于当前 Shell 配置内，按会话和根命令隔离。只对原回环地址、端口、路径前缀匹配的 GET 复用，关闭时中断关联请求。工作附件从宿主解析已选输入，并复核原生目录和文件身份，不能用于输出。

pnpm 仅把项目内 node_modules/.pnpm 下的同名包链接解释为依赖边。通过原生 Files 复查物理内容，并以普通文件展开当前依赖链，保留文件预算、保护目录和卷限制。循环引用利用 Node 向上查找，不复制宿主链接。Windows 仅在传送项目副本时增大原有管道分块，保持队列预算和取消证明。

[开发服务更新](framework-updates.ts)复用原回环监听，限定同源、原前缀、协议和来宾生成的令牌。只向已连接客户端发送受限更新和整页刷新事件，不透传浏览器帧、来宾任意事件或宿主文件路径。Vite 使用来宾中的客户端模块图失效与更新判定。Next.js Pages 在页面源码变化后使缓存失效并刷新浏览器。取消时终止连接、轮询与实例。

[项目脚本代理](script-network.ts)为 Node fetch 和 Python 单文件 --fetch 共用同一准入逻辑，将命令中的地址固化到同一 Job。宿主按编号一次性消费目标，使用原生受管管道返回分片，仅允许已绑定的 GET，不接受来宾指定的地址或请求头。来宾的 fetch 适配器不承担授权，绕过它仍没有套接字权限。

相同虚拟存储路径的 peer 依赖只在最近祖先解析到同一包时复用，避免同一渲染树加载多份 React。保留不同版本的嵌套依赖。平台原生模块仍只接收 Rollup 对应路径。

依赖快照按目录分页使用 Files 的受限批读，最多持有一页选定文件，不缓存跨请求的宿主目录句柄。实际框架测试分别记录快照、传输与启动、模块请求与更新耗时。

App Router 及满足编译依赖的 Pages 入口选择 Next.js 原生开发处理器。SWC 缺失时普通 Pages 仍保留原有渲染器。配置在来宾内加载，保持随机基路径和专有缓存，生成的类型配置只写临时 .next。仅该模式额外复制一个平台匹配的 Next SWC 模块，单独限 192 MiB。编译缓存只可写入新建的 .next 目录，编译进程仍断网，不得写入源码。项目框架的浏览器开发包按有界分片传送，响应正文上限 12 MiB，独立脚本仍为 64 KiB。Vite 通过来宾内的 Rollup 在内存生成 React 浏览器模块和公共依赖块，不写宿主缓存。受限 webpack 加载器从实例内存读取源码变化。确认新客户端编译哈希后，宿主通过原同源随机路径发送编译通知，浏览器读取原生增量包。无法热替换时重载，不转发任意套接字数据。

单次项目捕获按已核验的 pnpm 虚拟存储物理路径复用文件字节，逻辑视图仍分别计入文件数和总字节限制。读取完成即丢弃索引，不跨任务、权限变更或新捕获复用。大模块直接按有界切片传输，记录头和长度不变，片间检查取消。依赖副本仍属于单一受限来宾。

Windows Shell 资产清单固定 minimumWindowsVersion 为 10.0.19045。打包宿主在解释器发现与文件复制前校验清单和运行系统，拒绝缺失或错误的最低版本；旧资产需随宿主一起重新构建。Rust 仍在执行时独立核对实际系统。Shell 协议仍为 7。

项目入口在受限读取源码后解析静态导入，以实际目录条目匹配请求包，沿 dependencies、optionalDependencies、peerDependencies 和 pnpm 内部边扩展。代码解析不执行项目。识别到无法确定的动态请求时，在原预算和权限内保留完整选择。热更新若引入先前未选择的包，重新建立原范围内的实例，不在模块失败后重试。授权与工作区一致时允许复用宿主内存中的依赖字节。每次重新核对路径和文件身份。业务代码独立读取，仅变化内容进入原服务的增量更新。

Node 26.15.1 官方 macOS arm64 与 Windows x64 二进制按确切摘要选择 node:vfs。普通离线项目与纯 JS Pages 渲染依赖按单卷不超过 12 MiB 的 ZIP 分卷，宿主保留至多一个封存包 90 秒，每次重新绑定范围、相对路径和内容摘要。来宾内只读 ZipFile、ZipProvider 和只读源码内存层共同提供模块路径。业务源码变化无需重压依赖。Node 22、未知二进制、过大包、含 .node、Vite、原生 Next.js 编译和网络代理调用继续使用隔离文件副本。测试专用 Node 不加入 PATH。

分卷以有序相对路径和每个文件的内容摘要识别。依赖变更只重压标识变化的分卷，保留分卷再次核对压缩数据摘要。分卷之间让出执行权并检查取消；分卷和调用方可见缓冲不共享可变引用。每次新进程仍要接收所有选中分卷的副本，按需加载指来宾打开并解压所需成员。只读 Pages 支持在原实例应用 TSX 与 CommonJS 变更。

项目捕获按目录一次列举、每 200 项处理一批。同一权限快照可在 90 秒内复用 Rust 重新确认的依赖目录索引。scanned 统计重新列举返回的条目，indexed 统计复用的条目，均不代表叶子检查次数。新来宾的物理副本另计，目录复用不减免其成本。

通用离线项目脚本在受限捕获完成后，才按入口筛选要传输的依赖文件。仅处理可直接解析的字面量导入和常规包入口，保留业务文件与包清单。依赖图超过 256 个文件、解析输入超过 1 MiB、单文件超过 256 KiB、动态导入、内置模块、嵌套包、原生扩展、条件导出等情况沿用原受限视图。筛选不执行代码，不读取宿主新路径，不用于服务和网络代理。

捕获阶段只将作为直接调用目标的 require 按字面量处理。函数值、别名和不明加载保留当前范围内完整选择，物化阶段不能弥补首次捕获缺失的依赖。Windows 一次性项目的内部回执按微秒记录运行区间，仅随当前项目对象保留，不改变 Shell 模型输入或工具结果。

[项目租约](project-lease.ts)以当前快照范围和全部依赖内容匹配单个空闲物理树。当前 Windows Rust 执行器可独占移动已撤权的普通依赖，复核所有内容再授予本次访问，仍独立复制源码。进程内只登记一个空闲槽，空闲 90 秒、正常退出、范围替换或失败时清理，其他并发调用走独立副本。清理失败禁用后续复用。强制终止宿主可能留下未登记的临时文件，重启不发现或接管旧槽。

macOS 同样使用项目独占租约，移动后在当前目录身份下通过 Rust Files 严格打开并逐项比对内容，拒绝多余或缺少的文件。来宾关闭后只归还依赖，其他临时文件照常删除。module.exports 不触发整树加载，require 作为值转交给其他变量时从首次捕获保留依赖。

Windows 的普通单次项目另有一个解释器空闲槽，按捕获范围和解释器摘要绑定。仅缓存一个已撤权的文件，随权限变更或 90 秒空闲过期清理，解释器验证不使用依赖摘要替代。服务、Python 和可选 VFS 沿用独立启动路径。

Windows 项目与解释器槽通过 WindowsPathSecurity 排他创建用户独占目录，出借及归还时重新检查当前目录的安全描述符。Rust 在使用缓存前独立核验受保护 DACL、所有者与文件身份。

默认 macOS Shell 的目录规则和精确代理端口由共享 Rust 策略生成。授权根身份仍由宿主与 guardian 复核。受管预览与公网 CONNECT 代理在发布前验证实际 127.0.0.1 绑定及非特权端口，失败关闭。独立部署 Shell 时须包含来自同一次构建的 native/files 伴随组件与清单。

CONNECT 在 DNS 前通过共享 Rust 入口校验 ASCII 域名与固定端口，宿主复核全部解析结果后连接数字地址。预览绑定后、启动处理程序前检查实际回环端点和取消状态。

Windows 的[沙箱开关](../config/windows-sandbox.ts)由开发版与正式版共享。当前进程的选择和实时网络租约共同决定 Auto 的可用性。只有客户端内的显式启用或首次启动启用成功才更新进程内选择，普通状态检查不会重新应用手动修改的文件。运行器只处理固定的系统操作，不修改用户配置。

Windows 受限控制台调用由 [direct-process](../permissions/direct-process.ts) 组装。现有 Shell Job 负责观察、取消和输出，程序不能选择宿主写入路径。独立私有目录中的成功输出只按原授权创建新文件，退出失败不回放。

当从工作区根目录显式运行本地程序并选择现有资源，或指定一级工作子目录并以相对路径启动其中的本地程序时，direct-process 还可以提交原目录与文件身份集合。显式深层文件只固定经过的目录和目标，不为父目录增加列举权。工作子目录与显式目录共用 Rust 目录核验，Files 提供根身份和单独操作数，宿主不传送整树文件列表。原生执行器按当前授权固定已有对象，只允许程序按需读数据，不继承执行权限。只读原目录运行和单独副本在 Job 引用中区分，取消后等待 Rust 回收。

[有限 Shell 结果](shell-completion.ts)统一持有短进程、受限文本创建、单次 GET 和已结束脚本的结果。观察、取消和释放等待同一份完成结果，清理未知不能回报已停止。Rust 编译的字面文本与控制台任务共用 [直接执行入口](../permissions/direct-process.ts)与 Files 资源核验，文本不启动解释器。受管服务仍持有独立长生命周期。端口登记替换会撤销旧绑定和在途请求，原服务结束不能删除新登记。

Windows [Runner 资产检查](windows-shell.ts)也用于沙箱服务的配置。桌面端首次请求和菜单重试均由 Runner 确认当前用户意愿，服务已安装时也不自动替用户启用。原生控制台通过 Rust 获取只增加限制的网络租约，缺少租约时禁止启动。见[服务边界](../../../../docs/active/windows-shell-sandbox.md#可选网络防护服务)。
