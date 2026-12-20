# Runtime 韧性与 bounded soak 资格门禁

状态：active

读取时机：修改 Runtime 持久化/恢复、persistent command receipt、Protocol/Server/Client carrier/reconnect、模型或 MCP 故障处理、Sub-agent 取消清理、TUI 长生命周期测试，或生成 release fault/soak evidence 时。

验证：`bun run test:runtime:fault`、`bun run test:runtime:soak`、`bun test tests/isolated/unified-agent/unified-soak.test.ts tests/isolated/unified-agent/dispatch-recovery.test.ts`、`bun run test:tui:system`、`bun run typecheck`、`bun run check:plan-evidence`。完整 formal 门禁与实际范围见[当前进度](../plans/unified-agent-refactor-v1-progress.md)。

2026-10-26 已按用户要求删除除 `apps/kite-cli` 外的旧架构模块。当前实现由[现行 workspace 边界](unified-agent-boundary.md)及各现行 owner 定义；本文指向删除前固定 revision 的源码、旧模块机制和旧测试仅供历史追溯，不再是可运行入口。仍适用的授权、未知结果、恢复、数据保护与发布资格约束继续生效，删除源码不表示这些门禁已经通过。

[历史报告模型](../../scripts/runtime/fault-soak-report.ts)、[其严格 verifier](../../scripts/runtime/verify-fault-soak-qualification.ts)与独立测试采样/重复原语保留，供原 retained evidence 和明确测试使用；旧 Runtime launcher 不恢复。当前正式 workflow 仍只调用 `unified-soak.ts` 与 `unified-soak-verify.ts`，不能将历史 verifier 的通过转授当前资格。

## 当前 V1.3 owner 与资格边界

当前 Store 内具备原输入证明的同会话历史，在新任务的模型上下文中须包含其他已中断、取消或失败轮次的准确生命周期事实，不能仅将旧用户输入原样排列后让新模型把它当作未完成授权。投影、显式接续及 Fork 封存边界归[Agent owner](../../packages/agent/README.md#人类输入工作选择与可靠结果)，原 Command／Execution 幂等与新模型重新提出旧任务分别核验。真实模型桌面断线、回执丢失及 SIGKILL 重开的过程证据归[Desktop owner](../../apps/desktop/docs/input-and-startup.md#普通客户端与测试诊断)；本机有界实测不授其他模型、平台或完整发布资格。

用户最新确认按业务与清理正常、重复运行的内存趋势和没有已确认持续保留问题结束当前开发实施；原32MiB正式门禁保留为尚未取得的发布资格，不作为当前开发完成的唯一标准。按[当前Goal范围](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#当前-goal-收尾范围2026-10-13)停止root校准、性能负载与完整来源扩展。原断言、阈值、unknown和缺项拒绝保持，开发交付完成不授完整观测或正式阶段资格；Win/Linux发布前实测仍后置。

用户要求避免过度验证和性能采集，正式功能证据按未变范围复用。已授权观测扩展的[耐久原生源码](../../native/runtime-observer/README.md)目前只接所有 Job／POSIX FilePoll、EventLoopTimer 实际准入与真实 partial 快照，未替换正式 Bun／安装资产；原 SDK27 编译失败保留，现已修复原生 SDK 选择并用本机 SDK26.5 取得完整构建和真实 Job／FilePoll 释放证据。其他资源类别与完整出生来源尚未接齐，独立 coalition task 前缀不代全 Runtime 出生证明。RSS 原红、全资源／身份与阶段门禁仍未闭合，源码审查不能证明“无内存泄漏”；准确已有失败归[原生观测记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13原生观测源码与性能诊断收束)。

本轮消除 SQL finalized statement 的额外缓存 owner 后，只执行一次原450秒／九点生命周期验证：7386 cycles／14772 Model调用、实际子进程退出0与双EOF，八个原测量点RSS增长 `+166.609375MiB >32MiB`，仍为真实失败。它只有一个outer，不授原八outer／60–168分钟或完整资源资格；与旧负载／输入不同，不推改善或恶化因果。准确新输入与原始证据归[集中收尾进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13actions-恢复接线与-sql-语句缓存-owner-收尾)，不追加参数对照或采集。

按用户2026-10-13最新安排，Win/Linux 本轮只以 Actions 配置完成和明确未实测备注验收，不要求本地／远端实际执行，也不作为当前实施收尾前置；本轮不触发 Actions。正式安装、版本切换、MCP、维护恢复与保数据卸载的现有接线保持，transport 同一三端矩阵另补四份独立正式恢复整例。未运行的平台仍标未实测，任何 macOS 结果不授 Win/Linux 原生资格，Windows Shell 原合同 guard 和原断言保持。

原 macOS RSS `+115.203125MiB >32MiB` 仍为真实失败。该指标来自[原 lifecycle probe](../../scripts/runtime/unified-soak-probe.ts)自身 PID：同进程 Runtime／HTTPService／Client 和 SQLite Worker 完成任务、取消、重连、删除；[原 sampler](../../scripts/runtime/unified-soak-cases.ts)读取 `process.memoryUsage().rss`。它与源码外两 Service 的[默认 Shell／Task／MCP continuous](../../tests/fixtures/unified-agent/soak/continuous-default-shell.ts)是不同负载，不能混称。旧原始临时目录目前缺失，历史数值仍保留为未闭合失败，不声称已重新核验旧 raw。一次有界 JS heap 持有链诊断没有定位可据此修复的业务持有链：root 可达字节略降，Worker 增长主要落在 JSC FunctionCodeBlock；快照引入 full GC、停顿和分配，且候选不是当前输入，不能替代原 RSS 证据。native live allocation owner 尚未确定，不再重复参数对照。全 Runtime 出生后代可靠 producer、Bun activeResources/handles 仍缺失，formal verifier 的原拒绝保持；当前准确输入、原始记录与限制归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12原生命周期的-vm-调用观察与严格读取)。

按用户2026-10-13“性能这块不要过度检查，目前没有正式发布”的安排，本次性能诊断到此收束，不追加 Instruments 导出／采集、参数对照或性能矩阵，也不再要求用户操作现有采集窗口。RSS、资源观测和发布／阶段退出门禁仍保原失败与缺项；当前功能收尾按确定源码缺口和必要验证推进，不以本安排解除资格或宣布阶段退出。

完整资格退出条件仍以原 formal verifier 和 §35 为准；当前开发交付已按用户另行确认的口径结束。历史间歇 SIGTERM 的首发送者仍未知，但解释该首发送者不是原独立门禁；原失败收据、当前 Shell 完整功能断言和真实清理证明分别保留，不能据后续绿色倒推历史原因。助手全文的再次人工粘贴确认也不是新增功能推进条件，未直接观测的 OS 剪贴板字节仍按证据范围说明。两项诊断未知不再单独扩大退出条件；原 RSS、完整资源／出生后代、平台及整体资格要求不变，准确核对归[门禁收束进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13回到原退出条件收束额外诊断依赖)。

2026-10-19真实模型后的默认复验，在16槽Shell负载中另见原Job先以 `darwin_owned_child_read/errno=1` 失败、全Store随后才有cancel；这份现场与历史SIGTERM未知分别保留。Darwin pipe现使用同次原生错误快照，[确定性干扰回归及原4/16槽整例](../../packages/agent/src/jobs/README.md)已核实暂态错误不被后来线程errno覆盖、完整输出及准确停止。原子诊断未复现该自然EPERM，不声称已证其具体触发源，也不据局部通过解除上述资源或平台门禁。本轮真实模型与默认复验的准确代码、失败及覆盖边界归[测试记录](../../tests/e2e/live/model/collaboration-v1.1-cases.md#真实模型之后的默认复验)。

macOS 的正式 web_fetch／SQLite [原 Worker owner](../../packages/agent/src/platform/process/owned-worker.ts)现保可信 preload 捕获的原 Mach right 到严格死名并准确释放；SQL ACK仍独立必要，缺身份、查询／释放失败或五秒收尾耗尽保未知与原锁，取消／timeout不掩盖清理未知。source observer／native leaf与built chunk属于准确运行资产保护，Service只装配metadata。当前[完整公开交接和真实窗口证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13macos-原-worker-收尾与准确锁交接)只授本机单Worker终态与原权释放；不能填全Runtime资源／出生后代、JSC／VM全部回收、activeResources／handles或RSS，也不解除Win/Linux或阶段资格。原formal verifier／八outer／九点／原RSS拒绝继续保持。

原binary的Instruments诊断已取得采集器自身会话认证与方法实际运行，但backend拒绝non-debuggable目标的task-control附加，controller实际失败；[认证后原始证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13采集器认证后附加失败与当前完整回归)继续保留，不再将观测缺失归因为用户尚未认证。后续只在私有诊断目录给原Bun副本增加get-task-allow，原17个file-backed section字节、全部section／加载地址保护和UUID保持，LINKEDIT／签名size差异明确记录；安装Bun、正式运行资产和永久系统权限保持原输入。新副本的原五秒方法采集与公开detail导出均实际0，但1118条live行没有匹配原两块缓冲区，释放／存续字段和VM区间／业务frame覆盖仍未证明。该副本是新签名／SHA的诊断输入，不授原binary／RSS／完整资源或阶段资格；准确表筛选、检查区间和时基映射仍待核对，不从当前表无样本推断整trace无分配，也不重复参数／负载。实际范围归[副本观测进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13私有调试副本与原生分配导出范围)。

默认Web的parser原owner现另接入已有Run binding disposer，普通Tool保存unknown及释放permit不会抹掉其清理失败；Service仅组合独立清理接口，Runtime保原lease、拒绝关闭和Profile维护交接。实际scope在授权派发后取得，配置及目录保持被动。三端可执行的[完整未知收尾调用者](../../apps/service/test/isolated/web-fetch-cleanup-ownership.test.ts)在本机核实际parser、注入JavaScript terminate失败、活进程维护拒绝、所属进程实际退出和原数据冷读零重放；它不授真实OS API故障、全资源观测或阶段资格；通用配置准备交接另按下述当前范围核实。准确范围见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13默认-web-run-的清理所有权)。

配置准备／清理双失败现经Agent公开可信类型移交实际资源，五个根／child／恢复resolver复用原配置清理预约及严格门禁，不猜任意cause或重放disposer。Service默认externalFiles的无消费者第二目录owner已删除，standalone真实Files仍保功能；实际资源未闭合时Profile使用权及恢复lease保持。[原准备证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13配置准备清理与正式维护交接)含真实Service返回前失败整链、返回配置后的失败／健康对照及child父Tool unknown／零后续Model。[显式恢复准备验收](../../apps/service/test/isolated/recovery-preparation-ownership.test.ts)另从正式 SDK 直接进入三个返回前失败接收者，核实际 Files、两原错误、一次关闭与原数据保持；关闭拒绝之后原 lease／Session owner 和维护锁仍保留，所属进程实际 0 与双 EOF 后才公开备份及完整冷读零重放。它补齐这三个直接分支的本机证据，原完整恢复回归仍核正常、版本和后置 cleanup 合同。瞬时I/O全部失败路径、全census／handles／出生后代、RSS、Win/Linux及阶段资格继续保留，准确范围见[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13显式恢复准备失败的维护交接)。

项目指令、Skill 正文／资源及 Workflow 同步文件读取现由[Agent 知识作用域](../../packages/agent/src/platform/knowledge-reads.ts)保实际 FileHandle／fd、原读取和关闭错误，封口后等待已准入完整读取，关闭未知不重试。正式 Run 沿原 disposer／准备 marker，任务外普通和手动 Workflow 目录沿本实例 list 收尾及 Service beforeResourceClose 接线；metadata 重建不丢资源。三端可调度的[完整 Service 验收](../../apps/service/test/isolated/knowledge-cleanup-ownership.test.ts)在本机核原 close 边界 JS 拒绝、取消不吞 unknown、在途关闭与维护拒绝，所属 child 实际0和双 EOF 后完整冷读零重放；[Agent owner 验收](../../packages/agent/test/isolated/knowledge-reads/owner.test.ts)另核两原错误与全部并发资源。它只部分收束上述瞬时 I/O 缺口，不给其他 I/O、自然 OS 失败、全 Bun 资源／handles／出生后代、RSS或阶段资格。取舍见[知识资源决定](../../.agents/notes/implemented/bug-fix/2026-10-13-knowledge-read-custody.md)，实际输入和有限结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13同源知识读取与正式目录收尾)。

私有[Darwin VM 导入观察器](../../scripts/runtime/native/unified-soak-vm-observer.darwin.c)现记录构造器之后的 mmap／munmap／madvise、原返回值与 errno、PID／kernel birth／线程、保守 Mach 时间区间和 image／相对 PC。它按原参数转交 syscall；V2 分别保留 mmap 请求地址与实际返回地址，记录容量溢出整条拒绝并计 writeErrors。原采样之后才允许插入诊断 mark，不替换生产资产、sampler、GC、负载或 allocator。观察器不覆盖所有 VM API、活跃分配块或全 Runtime 资源／后代，不纳入正式报告或平台 backend。

[纯读取器](../../scripts/runtime/unified-soak-vm-observer.ts)和[无平台跳过的完整测试](../../tests/isolated/unified-agent/unified-soak-vm-observer.test.ts)在三端读取同一封闭协议：严格核 UTF-8／重复键／出生身份／时基／序列／完整 frame／footer／writeErrors，64 位地址与时间保原字符串／BigInt。V1 缺 mmap 请求地址明确为 unknown，不能补零；V2 每项必须保请求字段，非 mmap 为零。默认限 256MiB／10 万事件／16KiB 记录，显式上限 1GiB／100 万事件。交集分析现分别索引 mmap／munmap，剪去不交地址及全部早于原 mapping 的子树；mmap 只查询是否存在歧义，munmap 保留每条准确交集与原 trace 顺序。默认 200 万／上限 1 亿计算预算保持，索引构建、排序、访问及区间处理均计费，超限失败，不截断、去重或推定释放。当前原 450 秒／九点 V1 诊断的 358,342 条记录严格读取成功，但完整交集仍超限：仅相同地址／长度的必要 munmap 交集已至少 527,712,192 条，停止重复这一全量分析。与原 Bun UUID 匹配的既有符号现确认主要导入调用栈为 mimalloc 后台清扫，不等于 SQLite Worker 或业务分配持有链。mapping／live allocations／business owner 继续 unknown；准确失败与计数依据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13rss-离线读取缺口与完整观测来源)，不作正式稳定性通过证据。

macOS MCP stdio 的原启动失败已按准备清理缺口修复，原连接／Tool／RPC取消与准确 owned stop、正常退出、源码树外默认 Source 和维护后 cold 原结果的完整文件证据归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-stdio-完整连接与正常退出)。启动与停止合同仍归[MCP owner](../../packages/agent/src/mcp/README.md#显式-stdio-guardian-port)和共享 platform；本轮只闭合该完整用户链的本机缺口。原 RSS 红、activeResources／handles、全 Runtime 出生后代观测和八 outer／九点仍阻 P6／§35／最终退役；Win／Linux实机按上述用户安排后置，不以这些局部结果宣布阶段退出。

Windows installed TUI 源码现接独立 Terminal／登记 Native 的同一稳定前门与真实 ConPTY 完整用户链，当前合同归 [Terminal owner](../../apps/cli/docs/terminal-release.md#windows-installed-tui-正式调用者)。原九份私有记录的 Profile guard 在权限探针之前登记操作；准确 Close 未确认保原 SH／EX 和首次错误，不释放锁或自动重试。PTY 在创建前纳入原 Job，普通退出另核产品／PTY／driver 与全部输出 EOF、Job0／wait／strict Close、未 Terminate 和安装 EX。原 Job 成员证明只覆盖这次用户链，不填补整个 Runtime census、activeResources／handles、原 RSS 红或八 outer／九点。Windows/Linux 实际执行按上述用户安排后置，本机 mock／适用原测试不代平台资格，不提前退出 P6／§35／最终退役。

根默认八 workspace、fault/CI soak、stdio/transport 和真实 TUI runner 已使用新公共 Runtime/Client/Store；旧 `run-fault-soak.ts`、旧 State/Host/carrier 测试不参与正式/default/CI。当前负责入口是[新 runner](../../scripts/runtime/unified-soak.ts)、[报告/verifier](../../scripts/runtime/unified-soak-report.ts)和[实际测试](../../tests/isolated/unified-agent/unified-soak.test.ts)。下面旧阶段、场景和遥测实现只保历史依据；适用的 no-replay、原 scope、实际清理、资源增长和平台身份约束继续有效。

新 runner 的已有直系 probe 现交接真实收尾来源：每个 attempt 的 lifecycle／cases／continuous 保存 `probeExits`，原 crash／recover point 保存 `kernelState`。它们绑定实际 spawn 的 kernel birth、父 runner、原 `exited` 返回值及退出后同身份核验，stderr 从启动即消费并确认 EOF；absent／reused 才能确认，alive／unavailable 拒绝。信号退出是否已结算使用原 Promise，不能凭仍为 null 的 `exitCode` 再发停止；正常和失败收尾均保原错误，多个错误分别保留。v2 新字段出现时严格核封闭字段／顺序／采样出生与父身份；旧诊断可读，formal／full collection 缺新收据仍拒绝，不加入 eligibility 排除。这只补原 runner 直接拥有的 probe，不代整个 Runtime 后代、Bun activeResources／handles、RSS 或旧异常 Source 窗口的清理证明；准确执行归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12资格收尾来源与-web-固定能力归属)。

当前 closed `unified-soak-v2` CI 固定七类：长历史/显式资源策略、子任务取消、Model传输、MCP churn、Runtime SIGKILL、SQLite/日志故障和真实TUI生命周期。当前enum图的源码外CLI实测66.894s，七类各两点passed且cleanup确认；报告digest87a6c8fd760930c09ca49cd490bdc06793286782a8466f26a2cfcabe66acf50a。完整Soak5文件52项298断言与Root native4项32断言分别通过，旧26/81及其他报告只属于各自源窗口。v2必须保存原probe/sampler SHA，TUI使用owned compiled sampler，不回退源码路径；具体冻结见[进度](../plans/unified-agent-refactor-v1-progress.md)。旧v1不得升级formal。persisted diagnostic退出0；同报告formal退出1，拒绝资源/完整后代、来源、点数/时长与连续负载缺资格。8外层、每类同一真实进程warmup0+measured1—8、每outer≥450s且总≥60分钟真实busy、168分钟全局上界和单point/operation180s仍强制；构建、固定sleep、collector等待及并行busy求和不能充数。

[V1.3 D17/§7.5](../plans/unified-agent-refactor-v1.md#75-调度与重试)明确退役旧隐式累计预算和隐藏子任务总步数。旧 budget/reservation lifecycle 不能成为新运行或资格前提；替代场景核实际显式并发/等待/取消释放和输出保留策略，并证明不存在旧隐藏门槛。v2已去掉旧 `actual_runtime_budget_ledger` 条件；真实公开路径核单槽等待、取消释放、13顺序Run及同Run13个Tool、完整输出hash和真实审批/压缩，不重建资金账本。效果 fixture 的物理 ledger 仍只证明原效果及零重放。safe retry由明确单层负责并记录原 attempt；MCP局部失败/未知停止按新§15.3，不为测试重建旧 Manager/circuit engine。

[新原生观测](../../scripts/runtime/unified-soak-native.ts)在macOS调用固定公开libproc ABI，核FD与准确BSD启动sec/usec；Linux保原proc目录FD及bootID/startTicks，尚未本机执行，Windows明确unsupported。失败记不可用，不以数值PID或随机nonce替代原生身份。本机[独立测试](../../tests/isolated/unified-agent/unified-soak-native.test.ts)4项32断言核真实FD增长/关闭、所属子PID原启动/退出及四个process EventEmitter listener注册/完整移除。runner已接原逐点收据，稳定SIGKILL collector与真实TUI自身各九点专项已通过；当前CI另各保两点。原FD/ppid/start与raw listener是对应指标，不能冒称全部资源或全部后代资格。

[Bun兼容说明](https://bun.sh/docs/runtime/nodejs-compat)明确getActiveResourcesInfo、_getActiveHandles和_getActiveRequests返回空数组，async_hooks不能提供完整生命周期hook。[固定 1.4.2 源码](https://github.com/oven-sh/bun/blob/744846f844374847c902b5e7fd59b4342a51ef99/src/jsc/bindings/BunProcess.cpp#L2653)另确认 report 的 libuv／workers 同样是空数组 stub，不能作替代来源。所需 activeResources／handles 是采样时真实活跃资源及保留增长，不能以历史 alloc/free、FD／线程／Mach port 或已登记 owner 数量替代。当前两项仍为 null。process EventEmitter的eventNames/listenerCount/rawListeners已在真实TUI自身接线，本机九点与当前两点均保原收据；仅因此移除listener/stable SIGKILL/TUI focus三项。activeResources、handles及整个Runtime的全部owned descendant启动身份仍缺资格。默认macOS Shell的独占coalition全树证明只覆盖本次Job，不补齐这些全局指标；Win/Linux运行资格仍需其实际平台证据。当前qualification preflight在macOS列上述三项、其他平台另保背景Shell/required-platform continuous两项；整体仍blocked，不能以局部默认producer或原生FD代替完整资源观测。用户已授权扩展到可审计 runtime 观测实现及所需系统权限的原生采集端；授权不等于已有完整 producer、受限系统 entitlement 或采集通过，当前接线与拒绝保持，实施范围归上述本轮进度。

显式本机完整采集使用 `bun run scripts/runtime/unified-soak.ts --profile=qualification --collect-blocked --output="${TMPDIR%/}/kite-full-soak/report.json"`。报告父目录必须属于当前用户且不可被其他用户写入；macOS 的私有 TMPDIR 可创建缺失的0700子目录，共享 `/private/tmp` 不能直接作为报告父目录。仅 macOS 接受此选择；未指定时仍执行原有界 preflight。完整采集沿同一 runner 固定执行8outer、七类各warmup0+measured1—8、每outer真实busy≥450000ms、全局60—168分钟及单操作180000ms；没有iterations/seed/duration override。closed preflight仅增加准确 `collectionMode:"full"`，仍保blocked和全部缺项。已支持的检查全部通过时报告仍inconclusive／CLI退出1；实际负载失败则报告failed／退出1，formal verifier继续拒绝。单独的采集校验复用原formal行为、身份、清理、时长与已支持数值资源增长检查；仅分类现有资格缺项，FD/listener缺失、真实失败、缩短/删点/虚增busy均失败，不能据此发布或退役旧路径。

完整采集每个已完成的lifecycle、crash series及case matrix阶段复用最终报告的原保留资源增长判定，触发时立即以 `retained_resource_growth` 失败并保留私有原root与JSON。原32MiB RSS阈值、连续三点／六次增长规则、warmup与测量点基线均保持；提前失败不能作为少于八轮的通过。当前真实450秒九点负载已自然触发RSS增长失败，尚未取得完整稳定性资格，原始观测及冻结核对归同一[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08macos-完整负载采集与冻结候选)。

Store Worker 当前在同步请求的成功或失败 ACK 前释放 Operations 创建的原生 query/prepare 语句，关闭前继续使用 strict close；实现和原生句柄验收归 [Store owner](../../packages/agent/src/storage/README.md#worker-请求内的原生语句)。私有原 450 秒归因对照中，SQLite 原生分配峰值由约134.6MiB降至约2.8MiB，但释放对照仍触发原 RSS 门槛；该结果仅支持 SQL 语句 owner 的收束，不补齐八轮稳定性、Bun 全局指标或整个 Runtime 后代资格。

公共 Store 的 Worker 构造同步失败现释放此前取得的 Profile 使用锁；正式 Service 的安全 unavailable 诊断存活期间，同一 Profile 维护备份可实际取得 EX，原数据与恢复后的冷读身份保持。准确源码和整例归 [Store owner](../../packages/agent/src/storage/README.md#worker-构造失败的-profile-释放)；构造失败没有创建线程，这项清理不补齐正常 Worker 物理退出、原 RSS 增长或整个 Runtime 资源资格。

Runtime/Session 的空闲串行 Semaphore 索引现由 [原资源 owner](../../packages/agent/README.md)在最后许可归还或无 holder 的取消后移除；handoff 和未确认 Job 的原 permit 继续保留。真实 Runtime／SQLite 原结果、取消与 cold 回归仅证明该保留引用收束，原 Model-only lifecycle 不消费这些串行 Tool 键，不能据此解除原 RSS 失败、Bun 全局指标或全部后代资格。

Store strict-close 未确认时，[原锁 owner](../../packages/agent/src/storage/README.md#store-关闭未确认时的锁归属)现保持原 Session／恢复／Profile 锁，失败 Service 的诊断与原错误继续保留；同一实际宿主退出后，才由维护与冷读回归核原任务和完整结果。成功 ACK 的正常交接保持。该错误修正不把 terminate 请求当线程退出，也不证明原 Model-only RSS 增长已解决或全 Runtime 后代／资源指标具备资格。

原 Model-only RSS 的[本次原生归因](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10原-rss-负载的原生分配与驻留归因)复用当前候选的原450秒／九点负载，只在私有副本增加观察。完整 mimalloc 页与 system malloc 统计、同一原进程的两份 VM 映射已取得；root／Worker native dump 重叠，不按角色求和。增长主要见于 allocator tag 的 clean resident 类别，尚无具体业务分配或可重用页证明。诊断接口自身 collect 与同步 dump 会干预分配器；业务完成退出0不等于原资源门禁通过。原 RSS 增长仍失败，不以 physical footprint、在用块容量或此私有候选替换原32MiB、八outer和全部资格要求。

同一归因的本机自身进程观察确认MADV_FREE_REUSABLE可让footprint下降而原RSS保持，真正munmap后RSS才下降；不能据此解释原负载全部增长。唯一 `MIMALLOC_ARENA_RESERVE=0` 启动控制恢复原未插桩Worker／probe／sampler，完成原450秒／九点业务后RSS仍增115.203125MiB，原三点与增长规则失败。参数未接入正式入口，此候选已收束，准确源码、实际进程、冻结核对与失败保留在上述进度。Bun完整全局观测、全Runtime后代与平台资格缺项继续保持，不重复关闭矩阵或将本控制建为独立目标。

完整probe的default continuous现使用父runner已冻结且重新核验的Terminal候选，传递原canonical root，两个Service、包内Bun/SQLite、Shell producer和cold reader共享该完整包。源码外编译后不重新定位仓库或构建另一候选。普通独立fixture未提供候选时仍沿既有builder；实际完整8outer结果与当前编译验收归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08macos-完整负载采集与冻结候选)。采集probe失败保留私有原root与精确阶段日志以核原Job／DB／错误；它不建立新的执行authority或扩大生产启动行为。

持续lifecycle采样以首个真实周期为warmup，随后按原活动窗口分布固定观测点；每个窗口继续执行原完成／取消／重连／删除周期，而不是sleep等待。只在边界采样并保准确0—8序号，原180秒timer覆盖整个观测窗口，结束／异常均释放。旧滚动数组丢弃早期点的实现已移除；报告另核每个原point序号，不能把最后几次快速循环当整段资源稳定性。实际两秒红／绿与当前完整结果归同一[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08macos-完整负载采集与冻结候选)。

[持续负载 fixture](../../tests/fixtures/unified-agent/soak/continuous.ts)使用[计时/verifier leaf](../../scripts/runtime/unified-soak-continuous.ts)。旧 closed v1 diagnostic 两Service/20Session/40个同步Tool和attached Child Execution保原范围；这些子Agent不是OS进程，v1不能提升为formal。[默认 producer](../../tests/fixtures/unified-agent/soak/continuous-default-shell.ts)现由 macOS closed v2 与 Linux closed v3 选择同一完整source-free Terminal默认Service，未传configure/customTool/Job/permission adapter。普通Files.write、通过spawn_agent及wait_agent_events核准确成功终态的child、detached Shell/wait经过原权限/Job和持久Store；普通spawn不生成legacy required义务，原内部required门禁继续由Agent回归验证。真实Shell执行固定65536次64KiB SHA256，原stdout包含command nonce/start/end/units/digest并逐一关联原Execution、完整输出SHA和全树停止事实。macOS保原coalition条件，Linux必须使用自身namespace证明，不借用Mac字段或diagnostic回退。

macOS 默认 producer 已沿原公开 `spawnChild` 保存两个真实 Service 的出生身份，并在 READY 后及原关闭前以同 PID／PPID／启动时间包围 libproc RSS／FD 读取；独立 closed v1 [Service 资源收据](../../scripts/runtime/unified-soak-service-resources.ts)严格核同 Store／候选／实例，原 `close()` 与 `exited` 的退出码、reap 及原身份已不存在或被准确新身份取代。冷收据只由原关闭后只读核验的 cursor／Provider 次数生成。旧 persisted native observation 与 closed v1／v2 continuous 格式保持；资源字段出现时必须通过严格 leaf，旧缺字段结果不补授新资源证据。观测不发送信号；SDK关闭自身仍可能使用 fallback，因此零退出码／reap不单独证明没有fallback。activeResources／handles明确unsupported并保持null。仅两个Service边界，不证明全部Runtime后代、九点增长或八轮稳定性。原完整短例的全部18项断言与180秒预算保留，另核资源收据及缺RSS／仍存活拒绝；当前实际执行归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10默认普通任务的service资源与退出证据)。

Linux continuous v3另要求两Service closed v2边界收据：同一原 `/proc` 目录FD内，以boot UUID／start ticks／PPID前后核有界VmRSS与FD枚举，严格关闭未确认时返回null／unavailable。原spawn、READY、preclose、实际exit0／reap／kernel absence或reuse以及cold Store／cursor／Provider必须连续一致；原Mac资源v1保持。它仅为默认调用者提供有限Service证据，不修改原RSS增长门槛或全Runtime观测缺项，Linux真实内核运行资格仍pending。

Linux每个原Job必须同时保存warm只读原Store取得的完整startup reference与原终态result。v3严核原Session／Execution／nonce、Service owner、wrapper／init／root的原PID／parent／birth／localPid和namespace dev／ino；ready尚无退出或关闭，terminal须实际root code0／raw0、空树、两pidfd死亡、wrapper实际exit0／reap／close、双EOF及全部原FD关闭。关闭后新readonly reader核完整原reference／result／output／Command／cursor和零Provider；冷收据不重开控制对象。namespace inode可重用，不能单独当永久身份。报告按实际平台选择版本；原v2历史缺字段语义及全部formal资格缺项保留。准确源码与本机限定验证归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10linux-持续普通任务的正式调用者迁移)。

正式[MCP stdio后端](../../packages/agent/src/mcp/README.md#显式-stdio-guardian-port)已从继承PGID切换到独占launchd resource coalition。原connection Job保存closed v2三角色：Service直接broker与guardian直接server的实际exit／reap，launchd guardian的真实出生／PPID／kernel absence及exit:null；另存原coalition id／unique／pidversion、claim／terminal count1、processTreeStopped和准确registrationRemoved。源码外Tool／取消／维护恢复和installed默认Service明确连接／退出／cold原GET保完整记录、输出、cursor与零重放。原自然exit整例核setsid／reparent后代确实停止且外部树存活；认证前broker强杀的未启动清理单独核原注册。旧v1仍原guardian-and-server-only语义；完整所属MCP树不补全Shell证据交接、OAuth launcher或整个Runtime后代，activeResources／handles和完整报告的原descendant拒绝仍保。配置与秘密不入收据，远端Tool效果停止仍未知；具体当前实现和真实失败归owner与[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10正式-mcp-完整所属进程树与旧组路径退役)。

三平台原 `mcp_churn` stdio collector 现均接默认 Source→Core 准入→connection Job，保原实际 exit7／Tool outcome_unknown、HTTP catalogue drift／release、全部断言和180秒预算；非macOS旧直接stdio adapter回退已删除。每个point使用closed v1 [原 Job 交接](../../scripts/runtime/unified-soak-mcp-handoff.ts)，严核原 Store／Session／Job、独立 operation Command、原用户 Run 的 connect／call 身份、同平台原 progress→terminal，以及cold原完整 Execution／两个 Command／Run／输出／reference、cursor与Provider零重放。v2保原Mac三角色／coalition合取；v3核原FILETIME／root wait7／Job0及guardian实际exit0／reap／观察关闭；v4核原namespace devino／init-root birth／本地PID、root wait7／raw1792和wrapper实际exit0／双EOF／全FD关闭。Windows ready的active计数尚未采样时可为null，terminal必须实际0；ready与unknown不充作结束。

top仅重复首point，不能借另一点身份或遗漏其余point收据。出现字段时CI及formal均严核；formal缺原Job交接另拒绝，旧无字段CI保诊断范围。compiled probe只从父runner同候选定位built guardian、Bun及Linux init／canonical Bubblewrap，无源码／构建／adapter回退；缺资产或正式owner失败保原失败。原Source关闭unknown时`cleanupConfirmed`保false，不因相邻旧fixture释放而覆盖。该有限Job交接不补整个Runtime census、Bun counters、原RSS、八outer／九点或全报告资格；Win/Linux实际原生／installed尚待既定验收。准确错误与本轮完整文件证据归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10三平台-mcp-正式-soak-调用者迁移)。

默认 Shell 原 Job 现交接完整 `shell-owned-coalition` 启动／终态事实：准确 root WNOWAIT／waitpid、原 guardian／coalition／注册清理及直接 broker 实际 exit/close；新 continuous producer 必须取得严格 ended 记录，并在 cold 原 Store 核完整 result 与 startup reference 身份不漂移。旧 v2 无字段保持原有限语义，新字段存在必核原 Session／Execution／coalition／Service owner；具体实现归[Jobs owner](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)。OAuth 原 Login 的 launcher 另随原 Auth result 保存实际出生及 exited/reap，cold Query 核原证明和完整 finalization digest，公开九字段 payload 保持，浏览器 external，范围归[认证 owner](mcp-authentication.md)。这些 owner 交接不合并成全部 Runtime descendant census，不替代原 RSS、activeResources／handles、八outer／九点或全报告门禁。

Native Main 的普通用户 Git 查询／切换和编辑器 launcher 已沿同一 [Caller owner](../../apps/desktop/docs/input-and-startup.md#原窗口关闭与退出收尾)封闭退出准入，保存首次失败并等待直接 ChildProcess 的实际 close；原15秒／10秒操作期限与20秒退出等待保持。该直接 handle 证明只覆盖所属 helper，外部编辑器、任意后代树及整个 Runtime 的资源观测不因此闭合；原 RSS 失败、八outer／九点、activeResources／handles和全报告 descendant 拒绝继续保持。必要 Node／原完整窗口证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10native-普通用户操作的所属-helper-收尾)。

Windows installed Native正式caller现接同job准确候选、零参数稳定前门和真实窗口／维护完整链，边界归[Native owner](../../apps/desktop/docs/native-release.md#windows-managed-native-当前实现)。私有Job成员原HANDLE观察只证明本次原Job归属，普通退出必须另核原Main／Service wait、Job空树、完整close及未请求强制终止；公共MCP v3投影保持。这份源码与本机mock不填补完整Runtime census或RSS／activeResources／handles，Windows原生正向执行与P6／§35／最终退役资格仍未闭合；按用户顺序在重构后执行平台验收，本轮不dispatch或重复参数实验。

每cycle固定两Service/20原Session，slowSSE实际阻塞、peer事件及原cursor重连，busy仅取实际Shell计算区间并集。独立[短验收](../../tests/isolated/unified-agent/unified-default-shell-continuous.test.ts)做两cycle/40Command并cold核原Job/输出/Command、游标和Provider零重放；它本身不满足450000ms。formal组件须实际并集≥450000ms，每个operation/admission≤180000ms，固定两Service/20Session/≥2cycle，完整source hash/工作量/原IDs/输出/stop/cold proof均成立；延长wall、并行求和或伪造busy不能通过。macOS／Linux以外的平台与预取消在Profile I/O前拒绝，未知效果或清理失败保原证据；Linux源码准入不解除required-platform qualification缺项。原注册unknown与之后子策略接入后的两次启动unknown保留；当前带有界诊断的producer正式组件14cycle/280Command、busy并集482073ms、wall570070ms及完整cold/零重放实际通过，原两次启动unknown的准确原因仍未确认。准确代码、原失败与修正证据归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07macos-默认宿主-shell-与持续负载)。单个macOS组件不等于8outer/60分钟、全局资源、T110三平台或发布资格；Win/Linux依用户选择在重构完成后由GitHub Actions另验。


[默认 Native Shell 用户路径](../../apps/desktop/test/isolated/native-shell-lifecycle-bundle.test.ts)已在 macOS 真实安装、删除全部原候选后核页面新建三个 Job、完整 stdout/stderr、准确单项停止、Main SIGKILL/父 EOF 和 Service SIGKILL 的真实全树清理，两次冷读保原 Store/Job/输出/游标且零重放。实际 installed 前门与 Main/Service 保双层使用锁，全部退出后可独占，卸载保原 Core/Native DB/config 字节及 inode。只读 kernel observer 保存原 unique/version、不同组/真实 orphan 和本次 coalition 空证明，身份暂不可读不当作 absence。这补齐默认 Native 的安装 Shell 消费者组合，不给 MCP stdio 或整个 Runtime 的全部所属后代、activeResources/handles、其他安装故障、完整 formal 或其他平台赋资格；当前原始证据与完整默认门禁归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08默认-shell-实际安装入口与保数据卸载)。

SQLite的当前FULL证据来自独立owned pager真实max_page_count；公共Store日志故障来自真实trigger事务回滚和移除故障后成功，两者不能合并宣称公共Worker实际磁盘FULL。Model传输429/503与partial/abort保持准确单attempt，不以测试重跑制造生产retry。

Linux Native 阶段的原完整默认图实际在本机持续负载出现 `SQLITE_BUSY` Run 失败，qualification 报告准确记 failed、不是 blocked 通过。正式写连接的原100ms实验窗口现改为 SQLite 原生累计等待1000ms，只读/preflight保100ms；真实300ms持锁正例与持续持锁失败/原意图缺席沿 [Store owner](../../packages/agent/src/storage/README.md#写锁的有界等待)验收。它不重发事务回调或业务请求，也不改变180s诊断、8outer/60分钟/168分钟formal预算；原红日志和阶段复验归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-native-安装生命周期)。

Windows真实代码安装／冷回退完整caller现另接[同job两候选与原源码物化](../../tests/fixtures/unified-agent/windows-cross-version.qualification.ts)，沿实际CLI／Native普通任务、完整历史、明确接续和installed维护恢复／卸载验收；具体产品链与绝对预算归[Terminal](../../apps/cli/docs/terminal-release.md#windows-真实代码升级与冷回退调用者)和[Native](../../apps/desktop/docs/native-release.md#windows-managed-native-当前实现)。自然exit0／完整双EOF／原Job0／未Terminate／strict Close是成功条件，关闭未知保同原owner而不二次关闭充通过。本机公开Runtime普通与sealed读回仅证明对应读取修正，不证明Windows原生、完整Runtime后代／activeResources／handles或RSS。原`+115.203125MiB >32MiB`、八outer／九点／60—168分钟及完整观测仍直接阻P6／§35／最终退役和依赖其结果的P7，不构成独立安装／版本／维护源码的前置；没有重复参数对照或放宽门槛。当前平台运行按用户安排留后续GitHub Actions，源码接线及局部通过不宣告阶段退出。

## 历史实现与仍适用的约束

旧实现验证：`bun run test:runtime:fault`、`bun run test:runtime:soak`、`bun test packages/runtime-host/test/persistent-command-crash-windows.test.ts packages/runtime-storage-sqlite/test/store-conformance.test.ts apps/kite-service/test/isolated/exclusive/runtime-command-restart.test.ts apps/kite-service/test/isolated/runtime-server-multi-client.test.ts apps/kite-service/test/isolated/runtime-stdio-carrier.test.ts apps/kite-service/test/isolated/exclusive/runtime-transport-conformance.test.ts apps/kite-service/test/isolated/development-websocket-runtime-client.test.ts`、`bun test apps/kite-service/test/model-invocation-gateway.test.ts apps/kite-service/test/model-invocation-recovery.test.ts tests/integration/execution/workspace-filesystem-provider.test.ts apps/kite-service/test/isolated/exclusive/execution/sandbox-execution-provider.test.ts apps/kite-service/test/isolated/exclusive/execution/posix-supervisor.test.ts apps/kite-service/test/runtime/store.test.ts tests/integration/mcp-manager.test.ts`、`bun test apps/kite-service/test/subagent-artifacts.test.ts apps/kite-service/test/subagent-provider.test.ts apps/kite-service/test/isolated/runtime/agent.integration.test.ts tests/integration/runtime/event-codec.test.ts apps/kite-service/test/runtime/kernel.test.ts`、`bun run test:tui:system`、`bun run typecheck`。

相关：`six-concept-runtime-architecture.md`、`failure-classification.md`、`cancel-resume-cleanup.md`、`../../apps/kite-cli/docs/tui-system-testing.md`、[Agent Note 0115](../../.agents/notes/implemented/process/2026-08-18-ps03-deterministic-synthetic-replay-qualification.md)、[Agent Note 0116](../../.agents/notes/implemented/process/2026-08-18-ps02-github-actions-native-evidence-authority.md)、[Agent Note 0166](../../.agents/notes/implemented/simplification/2026-09-02-decouple-app-server-process-from-durable-session-authority.md)。

## KASD-01局部资格

KASD-01 Store前置已取得局部资格：两个真实Bun进程可在同一空`kite-session.sqlite`上并发首次open并收敛到唯一exact epoch；同Workspace两个
真实进程可分别写不同Session，争用同一Session只有一个generation writer。旧epoch、partial与corrupt target均fail closed为
`store_incompatible` 或 `store_migration_required`，现有`kite.sqlite`保持不变。全部Session write port进入统一mutation scope；并发open的深验固定单一read snapshot；
fork source fence、target generation 1与全部target事实同事务并覆盖后段fault rollback。

effect matrix证明prepare/dispatch/renew、State receipt settle、late terminal与unknown generation binding。真实SIGKILL fixture在prepared effect后杀死
owner；successor等待lease失效只能得到durable `recovery_required`，显式reconciliation把遗留effect改为unknown并与cleanup confirmation同事务，
随后才可取得更高generation，不能自动重放。该证据仍不覆盖KASD-02 App Server的Provider/child cancellation、stdio EOF/signal、完整response-loss
Host恢复或TUI lifecycle，因此不是release qualification。验证：`bun test packages/runtime-storage-sqlite/test/isolated/kite-session-runtime-file.test.ts packages/runtime-storage-sqlite/test/isolated/kite-session-execution-authority.test.ts packages/runtime-storage-sqlite/test/kite-session-mutation.test.ts packages/runtime-storage-sqlite/test/kite-session-effects.test.ts packages/runtime-storage-sqlite/test/isolated/kite-session-runtime-storage.test.ts`。

global config局部资格以真实process证明同一文件互斥、不同文件无global lock、两个TUI并发保留不同preference字段，以及TUI与模拟App Server并发
保留preference/provider字段。Workspace Trust不再按5秒mtime抢锁；MCP与provider/model在锁内重读revision。该证据不替代Windows owner ACL或完整
App Server lifecycle qualification。验证：`bun test packages/kite-local-runtime/test/isolated/config-file-mutation-lock.test.ts apps/kite-cli/test/isolated/preferences-concurrency.test.ts apps/kite-service/test/isolated/exclusive/config-multi-process.test.ts`。

KASD-02真实process局部资格覆盖：stdio initialize/list/History/App Control只写protocol stdout且不创建global endpoint；History/App Control在
initialize前拒绝，未组合owner时fail closed，组合owner后可从同一SQLite read snapshot加载已创建Session的完整closed transcript；active model收到parent EOF后cancel并在
cleanup confirmed时释放generation；active model dispatch后SIGKILL会在短lease失效后阻断successor，显式reconciliation后resume只消费durable
attempt事实，mock Provider请求保持一次；第二App Server的list/get/checkpoint与退出不取得或取消第一Server的active Session。同build typed
client还验证exact server version/capability并在mismatch时关闭连接；真实child的provider credential write使用manual model避免网络并证明
response不回显secret。source resolver真实启动checked-in App Server，installed fixture验证immutable candidate path/build pairing；真实
App Server SIGKILL会经POSIX watchdog杀死已批准且已dispatch的host-shell child，lease到期后successor必须显式reconcile，resume不会再次启动
该command。local stdio MCP当前没有release-approved process port，因此本阶段不注入测试旁路；首次真实启用必须在对应execution qualification
中补parent-crash child证据。该证据尚不替代三平台qualification。验证：
`bun test apps/kite-service/test/isolated/exclusive/app-server-process.test.ts apps/kite-service/test/isolated/runtime-server-multi-workspace.test.ts`。

KASD-03本机client资格覆盖default source TUI startup、退出后重启/History恢复、两个并存TUI通过各自App Server读取同一profile，以及普通
历史打开的observer-only边界；首次mutation惰性resume，rewind continuation在交给UI前完成写准入与subscription readiness，连续两次
rewind产生独立durable目标且不依赖旧single-Service Controller。
`/status`无Service PID、Web URL或build drift；模拟client以两个真实child争用同Session mutation并证明只允许一个writer。严格stdio发送前
校验还暴露并修复了TUI首屏History请求携带`cursor: undefined`的非JSON对象，现仅在cursor真实存在时编码。macOS arm64 candidate已通过
build/verify/install和installed TUI PTY startup；Ubuntu/Windows与完整TUI矩阵仍须在后续qualification收敛。

KASD-04本机资格增加真实Unix socket daemon：start幂等、status只读、普通disconnect保留owner、双client共享History、active Turn stop时先
cancel再drain并清理endpoint；模拟旧build但相同exact protocol可连接，要求未知capability的client fail closed且不能触发replace/stop。
当前证据不声称Windows named-pipe或三平台通过，daemon也不提供自动upgrade、background watcher或remote transport。KASD-05另加入
loopback Web listener及Browser/Native Store共享证据。

## 两级运行契约

## Runtime Server V1 恢复与 transport 资格

Host 仍是唯一 mailbox/lifecycle/recovery/receipt owner。一个 applied Runtime command 的 State/event/snapshot/revision decision 与 scoped Store 6 receipt 是同一 transaction。必测 crash windows 为：commit 前没有任何 applied 事实；commit 后、response 前，以相同 scope/session 加 command ID retry 返回原 committed fact；restart/recovery 后，该 retry 是 idempotent replay，绝不再次 prepare 或 dispatch external effect。同 scope/key 而 command digest 改变必须 fail closed。receipt 不是 transport cache：parse、codec、admission、overload 和 transport failure 不创建 receipt；close/delete 保留 receipt；fork 不复制 source receipt；retention 不设 TTL/capacity pruning。

Model lease并发资格还必须覆盖运行中user control revision：durable attempt-start之后切换interaction mode，原exact invocation的stream继续投影，response/retry/terminal evidence仍原子提交且Run继续；同一变化发生在attempt-start之前必须拒绝旧Surface dispatch。Turn abort、不同invocation ID、已terminal invocation或夹带非Model批次事件必须拒绝迟到结果。该测试证明无关revision不会产生`Model invocation evidence acknowledgement was rejected`，不放宽跨Turn、跨identity或pre-dispatch revision fence。

执行权韧性回归覆盖一次 Store 续租写失败后，在原租约有效且 owner／generation 未变时重试，以及写失败持续至到期或 generation 变化时停止；[续租测试](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/test/session-execution-renewal.test.ts)还验证清理失败向排空调用传播、Host 已进入释放阶段时不启动新的失权回调。[Server 生命周期测试](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/test/isolated/runtime-server-multi-workspace.test.ts)以受控延迟证明关闭先等待已启动的失权清理再释放 Host，并验证三条实际子模型连接会中止。[三子屏障测试](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/test/isolated/runtime-server-required-background-three-child-barrier.test.ts)另验证 required 独立子租约过期会让父 Run 及时记录恢复错误而不伪完成。这些是本机定向证据，不代替故障注入 soak 或发布资格。

终态预约移出活动 State 后，[续轮 SIGKILL 回归](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/test/isolated/exclusive/cross-session-followup-sigkill.test.ts)核对未路由的准备意图保持待恢复、已激活且未尝试的首模型沿原身份执行一次、结果不明的已尝试调用保持 unknown 而不重派。Service 按目标准确 Run 合并活动及归档模型预约，归档查询绑定所观察的快照 revision；[多模型续轮回归](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/test/isolated/cross-session-followup-new-turn.test.ts)另核对两个模型加读工具正常完成，来源 ACK 已结算后恢复扫描不再次派发。[排队续轮 SIGKILL 回归](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/test/isolated/exclusive/cross-session-followup-queued-sigkill.test.ts)固定来源 Tool 已成功且槽位未释放的崩溃窗口，核对未知执行占满容量后及时报告需恢复、准确 queued 意图保持、零目标重派；并发等待分类另核对混合占位继续等待、空位仍可取得。这些是本机真实 Store／受控 Provider 证据。

Agent API context是纯Worker内存admission事实，不是receipt或Session lifecycle。contract incompatibility、Workspace
untrusted/unavailable与context overload在认证前拒绝且不消费capability；一旦one-shot capability已认证并消费，后续private read connection
初始化失败也不恢复或重放该secret，Client必须重新mint。context TTL、logout、generation supersede、Native connection close或Worker restart只释放
HTTP admission并关闭其private read logical connection，不取消Run/Session、不触发recovery、不写Store。每次read request重验Trust；Trust撤销会
撤销context，Trust暂时不可用返回503。History cursor把first-page through sequence与boundary event digest固定；boundary被rewind/delete替换时409
invalidated，不把新History拼到旧watermark。response loss后Client必须重新mint/exchange，不从descriptor或旧token恢复。
每context最多16个in-flight request；第17个返回retryable 429。logout、Trust撤销、generation fence、drain与replacement先阻止新admission，
等待已认证read（包括pending Trust重验）收敛后关闭一次private connection；迟到admission复核closed/revoked事实并返回503/401，不能进入owner。
History response达到1 MiB encoded上限时以last public ordinal提前分页，不能用oversize 503丢弃已安全投影的前缀。KASAPI-02D reference client
覆盖Worker close/replacement、capability replay、body/response limit及non-disclosure；当前Web static/auth surface随显式daemon lifecycle
重建，由同listener carrier与真实child suite证明且不代理`/v1`。

KRSRUN-01B已关闭unpublished Store 8 Host transaction与private transport Gate：start atomically提交State/event/snapshot、queued Run和
digest-bound original resource receipt；Run/receipt任一fault完整rollback。activation、waiting/running与terminal/cancel由deterministic
commit clock推进，Store writer拒绝同Session第二个active Run。response loss/restart retry从persistent lookup直接返回同一original
queued resource，且不调用recovery/inspect/prepare/activation/schedule；different digest仍fail closed。Private Client/Server只允许最多200项
Run keyset page，SQLite query plan命中专用index且不扫event journal。

LFC exact lifecycle qualification在相同Store 8边界上增加：V2创建仍令runId等于initial Turn，但Provider Action continuation
transaction推进唯一active Run row，terminal与History继续使用original runId；无法唯一恢复时保持recovery_required。Session projection
schema v2与start receipt derived messageId作为同一candidate切换，不双发旧词汇、不修改receipt resource JSON。RuntimeClient只有在
generation/revision store返回applied后才dispatch；durable或已有游标的ephemeral gap把Session置为not-ready并重新订阅，截断packet不进入presentation。经父子身份校验的独立子Session可在订阅初始reset后以首个实际收到的ephemeral sequence建立游标；后续缺帧仍重新订阅，普通Session仍要求首帧从1开始。

KRSRUN-02A focused matrix现已证明unpublished Store 8 owner上的delete FK cascade/retained receipt、rewind partial-boundary refusal与fault
rollback、fork settled-terminal copy/origin/coverage/no-source-receipt、reopen及cross-Workspace binding isolation。Host GET/list在resume前只做
`unknown/recovery_required`投影且不recover，resume只运行一次existing recovery；unknown refinement保留原finish clock，既有recovery suite继续
证明不重复external dispatch。late retry与current Run missing是两个独立事实，retained receipt revision可高于rewound Session head。

KRSRUN-02B focused matrix已证明Store 7→Store 8 whole-generation copy、per-Session coverage、不回填历史Run、Catalog完整fact copy、
安全WAL隔离snapshot、source immutability、active/corrupt/unowned/partial/Catalog/copy fault整体阻断，以及pointer/journal/fence与旧Store 7
writer fence。迁移会用authority owner codec校验Controller/recovery/effect/resource与recovery identity，拒绝活动、损坏或无归属记录，并验证
合法记录只把LayoutGeneration重绑到target；Store 8 writer在journal `committed`前仍fail closed。manager orchestration只有在exact完整
maintenance barrier后才建立source-bound fence；Catalog存在`in_progress`operation或未登记Worker scope时不创建target。

KRSRUN-03A focused与Service owner suite已证明production Worker只打开committed Store 8、reopen仍保留Controller/read/Run façade、fresh layout与
new Workspace直接物化Store 8、Catalog first-write fence、idle History source不变、Store 7 active profile无fallback，以及private `list_runs`
不再返回unsupported。Service 1525、SQLite 90、Runtime fault 36与CI soak 7/7通过；本机dirty-source macOS arm64 candidate完成
build/verify/install/upgrade/rollback/uninstall smoke。Public Run route/ServerInfo capability继续关闭，GitHub-hosted三平台candidate evidence仍不能由本机结果替代。

KRSRUN-03B focused evidence增加formal maintenance CLI parser/blocked exit、Coordinator v2 authenticated stop/draining、manager exact-exit确认、
empty process-chain Store 7→8 end-to-end command、持锁后Coordinator absence复核及State convergence negatives。正式入口不接收caller-supplied zero barrier；Gateway/Worker
state残留、busy activity、PID/start-token/control uncertainty、unknown external effect或source deep-validation失败均保持blocked。当前本机结果仍只
是macOS arm64 local evidence。Runtime fault 36、CI-profile soak 7/7（digest
`sha256:c91a603e5ef88a4c5552e2bb8c14972c78d955741e83a18aa2dfc5663ac7fcd6`）、release 211、最终focused 38及
candidate `af43f919f756c276fb945834`已通过；完整边界见
[03B本地证据](../../release/agent-api/evidence/2026-08-30-kite-runtime-run-store-v1-local-evidence.md)。GitHub-hosted
macOS/Linux/Windows command/candidate结果未登记前，三平台qualification继续pending。

两个 outer Client 可以订阅同一 Host/Server instance、retry 一个 command、race 一个 revision 或 settle 一个 interaction。FIFO mailbox 和 revision/interaction identity 决定 domain outcome：恰好一个 admissible mutation 被 applied；相同 retry 被 replay；不同或 stale 的并发 mutation conflict 或 reject；Server 与 Client 绝不增加第二个 domain waiter 或 decision cache。slow subscription、carrier close 或 reconnect 只释放所属 connection/subscription，不取消 live Runtime work。
TUI普通prompt的client-local FIFO必须等待当前或恢复中的远端active work到达Host cleanup idle，再逐条取得reservation；
远端active但本地没有run Promise不能被当作idle，reservation拒绝或command失败也不能静默清空消息。terminal先于idle projection时，
每轮remote-idle waiter必须绑定该轮completion callback；前轮waiter的迟到finally不能遮蔽后继轮terminal/query或其presentation flush。
只有applied receipt后才能登记current accepted completion；每轮2秒后、至多每2秒一次的bounded query fallback只在projection满足
current revision floor且权威idle时收敛它，使terminal/idle notification gap不依赖下一条subscription event。
Ink flush是非权威展示屏障，正常等待真实commit但最多1秒；迟到/失败不能停止subscription消费answer/terminal，也不能阻塞后继prompt。
模型terminal可以省略optional summary；qualification必须覆盖无换行ordinary delta由request-scoped cumulative buffer收口，不能丢失尾段。
run promise只接受跨过current command floor且匹配canonical receipt `runId`的`run.terminal`；失败由同一事件的
`status=failed`与terminal outcome表达；`turn.terminal`、`task.terminal`
与previous Run的迟到终态不能结束successor。

Native TUI interaction不能fire-and-forget：approval、input、plan及其Enter/Esc都必须等待`respond_interaction` receipt，
失败时保留可见interaction与可重试identity，且不得把失败提交加入永久local dedupe。Protocol qualification必须证明approval的bounded command在live
notification与response command两向codec中一致；History可见而live subscription丢失同一interaction属于hard failure。
gap/reset snapshot还必须携带完整、同revision的interaction queue替换集：无interaction的active snapshot清旧focus，
新queue删除旧entry并保留仍pending的并发sibling，idle snapshot清除残留Map。相同notification经JSON/WebSocket与
InProcess logical-message必须得到同一Client state；共享对象引用不能被误判为cycle或静默关闭subscription。Service
启动/index hydration从纯持久State生成该完整queue，不得提交伪空替换集。pending interaction的公开`sessionRevision`
随当前CAS前进，稳定kind-specific identity不变；Host inspect接受后结算CAS固定，inspect→commit间revision前进必须失败，
Native client必须消费eventful durable notification中的完整queue；revision conflict后重新查询权威projection，并以相等的
`interaction.sessionRevision/expectedRevision`重建同command ID请求。Protocol codec必须在Server路由前拒绝二者不等的请求。
旧generation/digest或被修改的input/command字段仍拒绝。activeTurn/queue同ID但完整身份漂移也拒绝。双Client相同response
只有一个applied，另一个只可idempotent replay。审批response receipt与后续`tool.started`之间的展示窗口不能产生
synthetic cancellation：TUI的本地`runTask` Promise收尾不得生成idle/cancelled投影或清理tool metadata；query fallback必须先消费
authoritative Session projection再释放run waiter。Esc/Ctrl+C只提交取消请求，queued/running Tool、Thought及Subagent只能由durable
取消terminal进入cancelled状态，渲染层也不得从空summary/缺失answer推断取消。真实process-death资格还必须覆盖pending approval从Store恢复、response receipt、
原Turn continuation与Tool一次dispatch；进程内broker/waiter不能作为恢复证据。batch中每个notification必须携带自身revision的
exact post-event queue，无法读取时unavailable而不是空queue。

App Server qualification只覆盖当前production路径。默认TUI/CLI通过parent-owned stdio连接same-build child；显式daemon通过owner-only
socket/pipe提供多个client与一个stable Web origin。旧descriptor/token/manager/build replacement测试已经随production删除，不得为了历史矩阵
保留实现。

daemon focused tests覆盖explicit start/status/stop、absent无副作用、两个client、fixed protocol/capability、不同Workspace拒绝、stable Web、
Browser读取Native刚写入的Session、普通disconnect保活以及PID/start/socket exact dead cleanup。alive、identity uncertain或reservation drift
必须保持endpoint且不spawn。default stdio tests覆盖EOF/signal cleanup、active model/Shell child tree、durable resume与无HTTP listener。

Store qualification覆盖两个真实进程首次open、同Workspace不同Session并发、同Session writer竞争、stale generation、revision CAS、
lease renewal/takeover、effect response loss、SIGKILL recovery_required与explicit reconciliation。release upgrade/rollback只切换pointer，
不运行任何process discovery/stop；测试以candidate invocation log保持absent证明。三平台candidate smoke还会在pointer切换前从旧immutable
candidate root启动TUI，切换后以同一profile与Workspace从新candidate root启动第二个TUI，要求两者并存且升级不终止旧进程，最后逐一确认退出。

Native TUI client的Esc/Ctrl+C路径会提交exact`cancel_turn`，在revision conflict时用新command ID与current revision有界重试；
若重连后的替换controller尚未恢复该Session而明确拒绝`session_unavailable`，client先恢复同一Session的mutation authority，
再核对active Run identity并以刷新revision重试一次；该未提交拒绝不得让同一Esc不断追加失败诊断，也不得跨Run取消successor。
取消事务及后续Provider cleanup发布的每条turn-scoped notification必须携带已接纳的`runId + turnId`；即使其post-event Session snapshot已settled，迟到Subagent/Tool事实仍能构造合法`AcceptedPresentationEnvelope`，不得把投影缺失冒充成用户取消被拒绝。
mutation admission必须绑定Runtime connection generation，重连后的任何写命令都不能复用旧generation的本地admitted标记。
TUI exit只关闭connection，不调用`abortAll()`或dispose Service Host。rewind client在intent receipt applied后等待
Service持久化`session.rewind_completed|failed`，再消费与原commandId绑定的exact `rewind.terminal` safe projection；
conversation rewind使用Service返回的target Session加载safe History，file outcome只含bounded path/error/conflict投影，
不从source、checkpoint或显示文本推断target，也不重放mutation。完整TUI PTY、本地fault/CI-profile soak与本机
release smoke已经执行并通过；这些仍不能推导formal资源资格或三平台通过。KLSV1-07的macOS/Ubuntu/Windows process/
release matrix及正式hosted qualification仍pending。Windows state primitive现以current-user SID、protected
owner-only DACL与non-reparse验证fail closed；其owner负向测试已接入Windows candidate job，但必须等待当前实现head
的远端结果，不能用POSIX或本机测试替代。

当前local evidence为manager 37/135、carrier 23/129、Service shell 23/97、Runtime transport 3/852、Runtime fault
36/106、CI-profile soak 7/7 cases、Service owner 1365 parallel tests / 6795 expects加34个isolated files、CLI owner
757 tests，以及完整40个isolated TUI PTY scenario files。13-workspace typecheck/build、docs/static Gate与macOS arm64
candidate build/verify/smoke也通过；smoke结束后无残留Service进程。该结果不升级任何上述pending三平台或formal
qualification结论，CI-profile soak按设计`qualificationMetricsSupported=false`。

本地 implementation evidence 覆盖 in-process、stdio 与 development loopback WebSocket path：bounded stdio JSONL 与 protocol-only stdout；outbound 暂满时等待、可靠帧以 Service-owned 私有磁盘 spool 排队且实际发送预留全局 resident bytes，carrier stdout 也等待容量而非因累计条数／字节直接断链；从入队到 send 完成受 drain 时限约束，关闭回收容量、等待者、监听器和文件；malformed/oversized frame rejection；generation 切换清空旧 Session readiness/projection、cursor 超前时 authoritative reset、stale-generation rejection 和 atomic Session-index reset 的 reconnect/resubscribe；WebSocket bootstrap auth、Host/Origin checks、heartbeat 与对 restarted carrier 的 reconnect；以及 bounded sequential ping soak。ephemeral 展示通知可丢弃，Runtime mutation 不因 transport failure 重放。这些只是 local/conformance evidence，不构成 production Web support claim。development-only WebSocket carrier 不改变 [Agent Note 0053](../../.agents/notes/implemented/architecture/2026-07-30-local-single-user-first-topology.md)。

本 tranche 的 implementation head `f3646fec1d99db053304dfc013806caf0e3d8272` 已形成三平台 PR CI evidence：
[Required run 32978173084](https://github.com/ferqx/kite-code/actions/runs/32978173084) 的 unit、quality、
runtime-e2e、runtime-fault-soak、compaction 与四个 TUI shard/aggregate 全部成功；非 protected branch 的
`protected-branch` job 按设计 skipped；[stdio run 32978173098](https://github.com/ferqx/kite-code/actions/runs/32978173098)
与 [transport run 32978173105](https://github.com/ferqx/kite-code/actions/runs/32978173105) 的 macOS、Linux、Windows
matrix 全部成功；[Platform run 32978173074](https://github.com/ferqx/kite-code/actions/runs/32978173074) 与
[OSS RC run 32978173210](https://github.com/ferqx/kite-code/actions/runs/32978173210) 也全部成功。该 evidence 绑定
[PR #65](https://github.com/ferqx/kite-code/pull/65) 的被审查实现 head，只证明本 tranche 的 native
implementation/carrier conformance；它不构成下文 formal release qualification、production Web support 或 Web 准入。

`scripts/runtime/run-fault-soak.ts` 是固定 seed、固定 case manifest、单 case硬上限和 runner 级全局 deadline 受限的 runner。它只输出版本化 JSON 元数据，不把测试 stdout/stderr、prompt、工具 payload 或 workspace 绝对路径写入 evidence。失败诊断最多保留在当前进程 stderr 中；写入 `--output` 后必须显式收紧为 `0600`，包括覆盖已存在的宽权限文件。Required CI 运行 fault contract 与 CI profile；`.github/workflows/runtime-resilience-qualification.yml` 提供显式手动 qualification。正式 workflow 只允许 `seed=1729`、`iterations=8`，输入先进入环境变量并以引号传给 runner，禁止把 dispatch input 直接拼进 shell。qualification 的全局 deadline 固定为 `56 × 180000 ms = 168` 分钟；每个 child 的实际运行时间从剩余全局预算和单 case 上限中取更小值，并预留 30 秒做 SIGKILL、最多 5 秒二级 reap、最多 2 秒输出 drain 与单次最多 1 秒的有界 `ps`/Git inspection。全局预算不足时不再启动 child，而是为剩余 attempt 写入 typed failure。job 的 190 分钟上限在 runner deadline 之外保留 22 分钟 workflow 余量；验证和上传步骤使用 `always()`。checkout、Bun 安装或 GitHub 基础设施在 runner 启动前失败时不会伪造报告。

- `--profile=ci` 默认每个 case 运行 1 次。它验证 case 覆盖、退出状态、从实际通过测试输出提取的必需终态断言、状态不变量、runner 自有临时目录清理、Git worktree registry、进程树回收和报告结构；平台不支持的资源指标会显式记录为 `supported: false`，但不会把 CI smoke 误判为 release qualification。
- `--profile=qualification` 默认每个 case 运行 8 次。少于 8 次、任一必需资源指标不支持或无法确认 owned descendant PID 时，结果必须为 `inconclusive`；case、状态、清理、deadline 或资源趋势失败则为 `failed`。只有全部条件收敛时才能为 `passed`。
- runner 退出码为 `0=passed`、`1=failed`、`2=inconclusive`。`inconclusive` 不是成功，也不得被 completion/Release evidence 表述为通过。

固定 case ID 为：

1. `long_runtime_replay`：长事件回放、真实 Runtime 多轮/工具/审批和 compaction 状态；
2. `subagent_cancel_recovery`：Sub-agent 读写、审批、恢复与中途取消；
3. `model_transient_stream`：partial stream/reconnect、瞬时连接/5xx 和 rate-limit failure-mode 预算；
4. `mcp_churn`：真实 stdio 调用中退出、HTTP reconnect、auth、catalog revision drift 和 circuit 状态；
5. `runtime_sigkill_recovery`：在持久化 active Task、Plan、Verification、reservation intent 后 `SIGKILL`，重开后把未确认 dispatch 收敛为 `unknown`；
6. `storage_and_logger_faults`：真实 SQLite writer lock、确定性 `SQLITE_FULL` 和 logger failure containment；
7. `tui_lifecycle_churn`：session switch、tool lifecycle 和 model stream reconnect 的 PTY 进程生命周期，
   并通过 `--with-lifecycle-harness` 显式追加专用 focus-reporting lifecycle harness。

TP-03 把该恢复契约扩展到 parent Runtime 的 builtin、MCP、Skill 与 Subagent 外层 invocation。每次 adapter attempt 必须在
`capability.invocation_recorded + capability.execution_started` batch ack 后发生；已知 adapter failure 写失败
Artifact receipt，dispatch 后 Artifact/terminal receipt 无法确认则进入 `capability.execution_unknown` 且不得
自动重试。进程恢复时，非 suspension 的 recorded/running invocation 都收敛为 unknown；拥有 durable
Subagent continuation 或 Runtime interaction 的 suspension 保持可恢复，并在后续 action 的 Tool terminal
批次闭合其已记录结果 Artifact。测试必须覆盖 no-intent-no-dispatch、artifact crash point、atomic terminal、
unknown reconciliation 与 restart 后零重复 dispatch。

任何会把 Tool 推入 `succeeded|failed|rejected|cancelled|exhausted` 的 durable batch，都必须同时闭合同一 Tool 下的
全部 `recorded|running` capability invocation，而不只处理第一个带 receipt 的 running invocation。已有可信 Artifact
时提交对应 success/failure receipt；无法确认时先提交 `capability.execution_unknown`，用户放弃 reconciliation 时提交
`capability.reconciliation_resolved(waived)`。`auto_review.completed` 的明确拒绝与 `approval.rejected` 虽不是
`tool.*` 事件，但会间接产生 Tool 终态，因而受同一原子屏障约束；技术性自动审查失败转人工时不得终结父 Tool。

跨进程 Session admission 必须在 TUI replay 前执行同一恢复纪律：Host 通用 restart facts 提交后，App 立即完成
Subagent Provider handle 与 sandbox preparation cleanup，随后按 dispatch certainty 收敛非可恢复 Tool；TUI 只有在
readiness 完成并重新读取 Store head 后才能切换与渲染。具备 exact durable approval/continuation 的 suspension 保留，
其他 running Tool/Subagent/model stream 不得在重开后继续显示为 live，也不得因展示收敛触发 Provider 重放。

PS-01 已让 Subagent 内部 filesystem tool 由 parent Runtime 建立 namespaced queue，并递归执行同一完整
Tool Pipeline；PS-03 又把 child lifecycle/observation 接到唯一 `SubagentProvider`/Local composition。启动顺序
固定为外层 attempt exact ack → private dispatch intent → Provider prepare（零 Driver/Gateway/tool I/O）→ private
sealed handle publish → low-information handle-ready ack → activate。Provider denial 在 intent 后以显式 undispatched
cleanup intent/receipt 闭合；ready ack 前失败不得 activate。ready/activate 后 crash、stale、oversize、Artifact fault
或 cleanup timeout 必须进入 `capability.execution_unknown`，不得提交普通失败 receipt 或自动重放。

历史有限预算或关闭共享 `resourceBudget` 的 Subagent 模型工具循环保留 12 轮工具响应上限：达到上限后只允许一次空工具面的总结请求，伪造工具调用则 child 失败。新独立子 Run 与新主 Run 不因该固定轮数提前截断，必须由 Run 截止时间、取消、并发和工具授权收敛。原 owner 单元测试和关闭预算的 Service 集成测试继续验证旧路径；新模式的继续执行由资源准入和正式 Runtime Server 回归验证。

current schema v25 以五类 `capability.subagent_*` 事实保存 exact attempt、opaque task/handle ref、keyed
dispatch intent、observation 与 cleanup ordinal；event codec、reducer 和 snapshot invariant 都拒绝额外字段、非法
digest、字段组或 lifecycle 倒退。startup 在任何新模型/Driver dispatch 前以同一 installation-private handle
verifier 回读，对 prepared handle 直接 abandon，对 active handle 执行一次 bounded cancel/settle/reconcile；跨进程
只在 sealed PID 与 process-start identity 证明旧 owner 死亡后确认 cleanup。pending/unknown 不重复 start/resume。
cleanup 未确认继续 hard block，确认后 outer invocation 收敛 unknown。Fork 在 source current 或 named recovery
point 仍持有 pending Subagent authority 时于写 target 前拒绝；cleanup-confirmed fork 会清除 target 的私有 handle authority。

Local cancel 只有一个不超过 3 秒的绝对 cleanup grace；prepared cancellation、activate-before-observe crash 与
same-process startup 都必须有界收敛并释放 registration/handle。Fake deny/crash/stale/recovery 没有 Local 或
legacy fallback。Provider 的 consumed-grant、stopped/unconfirmed handle 与 Driver pending-registration ledger
不能随进程寿命无界增长：grant tombstone 按 sealed expiry 回收，其他 recovery hint 按短 TTL/固定总容量回收；
expiry clock 必须是 finite safe integer 的非递减 high-water，wall-clock 回拨后不能让旧 grant/hint 重新有效；
丢失 hint 时只能保守进入 `recovery_required`，不能把未知 cleanup 解释为 stopped。
effect consumer关闭或cleanup grace耗尽时必须同步关闭该effect的事件确认通道；non-cooperative executor的late
`persistEvent(s)`只得到`applied=false`，不得创建无人消费的pending waiter或在sealed/terminal边界后提交事件。

same-process user cancel的资格证据还必须覆盖多个并发Subagent、重复Esc与queued successor：UI在1秒内进入`Cancelling`，
只发送一个取消command，全部Provider cleanup receipt早于successor user/turn事实，已waived capability不出现unknown，
后继最终进入模型并完成。该PTY必须先让至少一个child完成空结果read/search并进入下一次模型请求，证明可选空summary被省略且
subscription仍存活，再执行Esc；不能只用停留在首次Provider请求、尚无child工具结果的fixture替代。真实crash restore仍须以unknown
闭合，不能借用户取消特例放宽恢复路径。

PS-01 把相同 crash boundary 延伸到 Workspace filesystem mutation：invocation/attempt ack 之前不得签发
prepare grant；prepare 必须零写入；private preimage Artifact 与
`capability.filesystem_mutation_ready` ack 任一失败时 commit 调用数为零。commit grant 是 purpose-bound、
short-lived、single-use，并精确绑定 prepare target/preimage；final check 前发现的外部修改、symlink swap、
取消或 expiry 都必须留下原文件不变。Unix final publish 必须消费 pinned parent descriptor，使 final check 后
的 namespace swap 不能重定向越界；atomic rename 已发生而 Provider 无法返回 terminal evidence 时必须收敛为
commit-unknown，恢复与 retry 都不能重复 dispatch。成功 read observation 只有随 terminal receipt durable
commit 后才可授权同 actor edit；未读和 stale read 分别稳定失败。Fake deny/crash 不调用 Local，生产路径
也没有 legacy file/search fallback。current-format restore 对 filesystem intent/ready 使用 exact schema 与
digest 校验；attempt ordinal 前进时先清除旧 attempt authority。带 observation 的成功 receipt 还必须用
同一 installation Capability Artifact reader 验证 payload owner、result/evidence digest 与 observation exact
binding；production restore 不匹配时进入 corrupted，verification/edit consumption 则在任何模型或 Provider
dispatch 前 fail closed。fault/soak evidence 不得记录 preimage 正文、路径或 grant。

PS-02 把 crash boundary 继续延伸到 allocating sandbox preparation 与 process dispatch。allocation 前必须
durable ack preparation intent，完整 private plan Artifact/ready ack 后仍不得立即 spawn；Runtime 还要先
durable ack single-use dispatch identity。POSIX Runtime 在 spawn 前创建 owner-only exact dispatch lock，并把
已持有的 `flock` 作为 fd 3 继承给 supervisor；即使 host 在 spawn 返回与 PID/start identity durable ack 之间
崩溃，restore 也只能在该继承锁可重获后确认 supervisor 已退出。GO 前还必须用 Linux boot ID/start ticks/PGID/
executable digest 或 Darwin `proc_pidinfo` 微秒 start timeval/PGID/executable digest 精确绑定 supervisor；不得用
秒级 `ps lstart`，identity mismatch 时不得 signal 可能复用的 PID/PGID。control socket 位于独立 private
base 下的 host-only control root，sandbox 只获得另一 private base 下的 data root；macOS Seatbelt 拒绝整个
control base，Linux Full 也用只读空 tmpfs 覆盖整个 control base，因而当前及并发 invocation 的 Host-control
identity 都不可见。首个合法连接后立即停止 listen。release executable 内嵌同一
supervisor mode，supervisor 只继承显式最小环境，output pipe EOF 使用固定 deadline，超时 abort 且
`cleanupConfirmed=false`。Darwin Seatbelt 的实际 detached/session negative conformance 位于
`apps/kite-service/test/isolated/exclusive/execution/posix-supervisor.test.ts`；恢复路径即使成功终止 PGID，也必须把
`descendantContainmentProven=false` 传给 reconciliation，保留 pending cleanup authority。Apple
`launchd.plist(5)` 仅定义同 process group 的 kill 行为，不能替代 detached/session descendant 的
kernel/descriptor owner；因此 Seatbelt 当前直接 backend unavailable。Windows 也因 handle-relative
runtime cleanup 未证明而 unavailable。

Linux bubblewrap 的 hard-count candidate 已有 Runtime-owned unit/strict path 与 kill/empty parser contract，
但当前 dispatch record 不能在 GO 前 durable ack 实际 ControlGroup，也不能持久化 empty receipt。Local Provider
因此对 `maxProcessTreeTasks` 保持 `cgroup_pids_cleanup_authority_unavailable`，不会启动该 scope；restore
不会把 GO 后临时观察、unit/path 消失或缺失 empty receipt 当作成功。该 negative/contract 测试不改变 Linux
excluded/support-set 结论；只有后续 lifecycle authority 完整后才可加入 native qualification。

PS-02 实现证据提交 `28e857f8f41913feee5eacd17a2e61fe6cbb439e` 已由
[run 32096568806](https://github.com/ferqx/kite-code/actions/runs/32096568806) 的三个 Required
GitHub-hosted job 产生并通过独立 verifier 的 evidence/verification artifact，因此 PS-02 状态已从
`waiting_ci` 收敛为 `completed`。三个 outcome 均仍为 `excluded`且 `productionSupported=false`；
该状态变化只确认 Provider/lifecycle/recovery/no-bypass 实现和原生负向证据齐备，不证明任一
allocating backend 已获 production admission。
所有失败分支先通过 fixture 私有 stop sentinel 做 bounded settle；这只是防泄漏措施，不能
被计为 exact kill 或 empty cgroup proof。

当前 fault/soak 只运行本页固定的 Runtime contract cases；不会引入旁路评估数据或生产 Runtime authority。

ready-but-undisposed restore 要交叉验证 exact Artifact、ready backend/capability/enforcement/semantics 与全部 plan
digest；POSIX process group 或 Windows Job/ACL cleanup 未证明时 `cleanupConfirmed=false`，禁止删除 runtime 或
提交成功 disposal receipt。intent-before-ready allocation 通过确定性 identity 与 abandonment receipt 回收。
若 POSIX 私有 runtime base 在 cleanup 开始时精确不存在，则它证明该 preparation identity 没有留下任何
runtime allocation，cleanup 可幂等确认；除 `ENOENT` 外的查询失败仍 fail closed，不能被解释为“已清理”。
failed cleanup receipt 保持同一 lifecycle intent pending，并记录递增 attempt/last failure；下一次 recovery 只尝试
一次且不 reprepare/respawn，成功 receipt 才 completed。Fork 在 source snapshot 或其将复制的任一历史 named
snapshot 仍有 preparation/ready/disposal/abandonment cleanup authority 时必须在写 target 前拒绝该 recovery point，
不能复制或争抢 cleanup owner。测试必须覆盖 compiled standalone、cross-consumer reuse、spawn/identity crash
window、same-era PID identity forgery、Artifact corruption、cleanup unknown、Fake deny/no-fallback 与 source/named
fork negatives；这些定向测试不替代本文件的完整 fault/soak qualification。

seed 只决定每轮 case 的旋转顺序；不能减少固定 case 集，也不得传入 Bun test 改写 test scheduler。每个 probe 只允许一次 runner invocation；测试型 probe 由 coordinator 把各功能文件放入隔离 child 且各运行一次，避免共享 Yoga/全局 fixture。Qualification 只对 manifest 中每个 case 明确选定的真实代表 lifecycle 文件保留 1 次 warm-up 和 8 次 measured rerun；dedicated long-replay 还先执行 2 次不进入报告的 allocator/JIT prewarm，其他 lifecycle 不增加该步骤。不能重放整个大型功能 suite 后把 Bun test runner 自身保留的断言/fixture 内存归因于产品泄漏。测试 helper 在每个测试边界必须清除它自己创建的临时根；依赖进程退出或整个重复文件结束的清理不构成 lifecycle cleanup。long-runtime 当前以 deterministic state replay 和测试专用 `runTestRuntimeAgent` 对 production `executeRuntimeTurn` 的真实 budget workload 为资源 lifecycle；该 helper 只组合 Runtime State/SQLite Store test port，不是 production fallback；其他 case 分别选择 cancel/recovery、deadline、MCP supervisor、SIGKILL/SQLite fault lifecycle。超时后必须终止整个子进程树。Unix probe 使用独立 process group；fault-soak 内的 TUI per-file 与 lifecycle child 必须继承该 group，不能再创建 `ps` 缺失时无法发现的 nested detached group。runner 同时以 parent/PGID 双重采样 owned PID；每条 telemetry 还必须匹配 attempt nonce、PID、OS process-start identity、lifecycle ID 和 group nonce。报告必须精确收到 manifest 声明的全部 qualification lifecycle group；短命 child 即使错过 50 ms 采样，也只能凭有效 nonce 绑定补入 owned PID 集，任一声明组缺失、重复或未绑定均使 qualification `inconclusive`；同一 probe 中仅运行一次的功能文件 telemetry 不进入 qualification series。正常退出后发现的后代同样先记录为 orphan；runner 必须重新读取并匹配 OS process-start identity 后才可将 PID 计为 orphan 或强制清理，数值 PID 已被复用时不得触碰新进程，身份无法确认则 inspection unsupported。`ps`/`git worktree` 因平台缺失或权限策略无法启动、抛错或非零退出时必须转为 inspection unsupported，使 qualification 结构化 `inconclusive`，不能在报告前崩溃。stdout/stderr 在进程退出后最多等待 2 秒 EOF，持有继承 pipe 的漏杀后代不能让 runner 永久挂起。外层 probe 超时时对已经采样的 PID 先绑定 process-start identity，kill 前再次核验；可发现的 nested detached group 先按 PPID/PGID 快照并由深到浅终止，最后终止 coordinator group，不能先杀 coordinator 导致后代 reparent 后失去 ownership。runner 为每个 attempt 分配独立临时目录，并把普通临时残留记录为 `residualPaths`；`orphanWorktrees` 只来自 probe 前后 `git worktree list --porcelain` 的 registry 差集。任一残留、orphan worktree 或 orphan PID 都是 hard failure。

## 报告与资源判定

报告 schema 当前为 v2，并包含 runner revision、seed、profile、平台/Bun 版本、逐 attempt 的状态/清理/resource series、每个 case 的 p50/p95/p99、状态不变量、资源摘要和 SHA-256 canonical digest。CI 报告可记录 `source.kind=local`；qualification 只有在 `source.kind=github_actions` 且 repository、40 位 head SHA、完整 ref、workflow 文件名、GitHub `workflow_ref`/`workflow_sha`、run ID 和正整数 run attempt 全部存在时才可能为 `passed`，缺失时必须为 `inconclusive`。这些字段和 retained attempt evidence 都进入 canonical digest，不能靠 artifact 页面上的旁证补写。digest 是完整性字段，不是单独的真实性证明；真实性根是成功的 GitHub Actions run、由可信 GitHub context 提供的 expected identity 以及被审查 head。`runnerBudgetUsage` 只表示外层 probe invocation 与 wall-clock 上限；`runtimeBudgetUsage` 仅来自 long-runtime case 中 `runTestRuntimeAgent → executeRuntimeTurn` workload 的 actual reconciled/committed `ResourceBudget` ledger receipt，reducer-only 合成状态不得作为该证据，二者也不得混写。Qualification 的每个 long-runtime attempt 必须保留 9 条 receipt provenance；每条 receipt 还必须与同一条 process resource lifecycle 在 case、iteration、lifecycle、PID、sequence、attempt nonce、OS process-start identity 和 group nonce 上完全匹配，错轮或未绑定的 receipt 一律使该证据 unsupported。

正式 workflow 在上传前运行 `scripts/runtime/verify-fault-soak-qualification.ts`。verifier 以 workflow 的可信 GitHub context 重新匹配 source identity、重算 report digest，再从 retained attempts 重新构建 case/aggregate 摘要；它要求 Linux x64/Bun 1.4.2、固定 7 case、每 case 8/8 通过、合计 56/56 probe、精确 wall time、完整 terminal/state assertion、零 orphan/residual、long-runtime 每项资源 128 个 measured 样本、其他 case 每项 64 个样本、全部资源不超阈值，以及 long-runtime 分 8 个 attempt 的 72 条带 provenance Runtime ledger receipt。runner 或 verifier 任一失败都使 workflow 失败；artifact 即使被保留也只是诊断材料，不能登记为通过证据。

`terminalTaxonomyAssertions` 表示“通过的 probe 对该终态分类完成过断言”的覆盖次数，不是线上事件发生频率。runner 只能从对应测试的 `(pass)` evidence 中提取该字段，不能因为进程 exit=0 就按 manifest 硬编码覆盖；任一固定 case 缺少必需分类证据时直接失败。不得把它解释为 incident count 或成功率。

`stateInvariantAssertions` 同样只能从 manifest 声明的实际 `(pass)` evidence 提取；测试标题变化时必须在同一改动中同步对应 matcher。child 进程成功退出但 matcher 未命中时仍应 fail closed，不能把“测试执行成功”冒充“目标不变量已被断言”。

qualification 必需指标为 child RSS、active resource、FD、process listener、active handle、owned descendant PID、Git worktree inspection，以及 long-runtime attempt 的 actual Runtime budget ledger receipt。只有 warm-up 后在同一 PID、同一 process start nonce 内执行 bounded repeated lifecycle 的资源样本才能标记 `qualificationEligible: true`；每个 case 的 attempt iteration 必须精确覆盖 `1..8`。由 fault-soak telemetry preload 采集的 Bun test repeated lifecycle 在 before/after 采样边界各执行两次强制 GC，并在 GC 前、两次 GC 之间及末次 GC 后各让出一个 event-loop turn，使第一轮 finalizer 安排的清理先完成；这只移除不可达的 fixture/JIT 临时对象，不改变仍被 Runtime 活引用保留的对象，GC/settle 失败必须使 probe 失败。CI fresh-process diagnostic 与使用独立采样 fixture 的 TUI Ink lifecycle 不执行该 preload settle。warm-up point 固定 `sequence=0`，before/after 必须为有限数、duration 非负、deadline 为正且 cleanup 已确认；8 个 measured lifecycle point 必须携带 before/after、连续 `sequence=1..8`、正 deadline 和 cleanup receipt。跨 metric 的 lifecycle/process provenance 使用结构化字段比较，不能用允许字段边界碰撞的分隔符拼接。资源 leak 的 hard gate 只统计稳定 retained state：第一个 measured `before` 是本 lifecycle 的基线，任何增长必须在随后两个已 settle 的 measured `before` 边界仍存在，才与该基线比较下列阈值并构成 hard failure；最后 8 个 measured `before` 中至少 6 个相邻步骤增长且首尾增长超过同一阈值时，也视为持续正斜率。单轮 `after - before` 和少于三条边界的 allocator plateau 仍进入带 digest 的审计证据，但不能冒充 retained leak；这不放宽阈值，也不允许跨轮或跨进程样本掩盖保留状态：

long-runtime 的 repeated resource lifecycle 固定使用只包含 10,000-event replay 的
`fault-soak-long-runtime-lifecycle.test.ts`。它先运行 2 次不进入 retained evidence 的 allocator/JIT
prewarm，再保留规范的 warm-up 和 8 个 measured point；actual Runtime budget lifecycle 仍只运行
规范的 warm-up + 8 measured，从而继续产生精确 9 条 receipt/attempt、72 条 receipt/run。其他
SQLite corruption/recovery stability tests 仍进入默认功能门禁，但不得混入 long-replay RSS lifecycle；
这样资源门禁测量的是已声明工作负载，而不是同文件中无关 fixture 的 allocator 叠加。

- RSS：32 MiB；
- active resource、FD、listener、handle：2。

CI profile 的普通 Bun test probe 通过 preload 采集 fresh child 的 `beforeAll/afterAll`，其中包含模块加载、JIT 和测试 fixture 冷启动；报告保留这些诊断值，但必须标记 `qualificationEligible: false`，不得套用 leak 阈值。Qualification profile 仅使用 manifest 选定 lifecycle 文件的同进程 rerun series。TUI 的 session switch、tool lifecycle 和 model reconnect PTY 场景仍按文件隔离，只证明功能与 terminal taxonomy，不提供资源斜率结论；fault-soak 必须使用 runner 的显式 `--with-lifecycle-harness` 参数把专用 harness 作为单独文件加入同一 probe，不能依赖普通 scenario 发现规则或历史输出偶然执行它。TUI 资源资格范围明确限定为该专用 child 中的 `InputLine`/`TerminalFocusStore` focus-reporting mount/unmount lifecycle。该 child 在同一真实 Ink 进程内完成 warm-up 加 8 次重复，逐次证明 DEC 1004 先开启、随后关闭，并确认没有竞争性的 `process.stdin` `data` listener 和残留 descendant。只有 `tui-input-focus-lifecycle` 可以作为该范围的 TUI qualification 资源样本；它不得被表述为完整 session/tool/model PTY 生命周期的内存证明，PTY parent 和跨文件父 runner 趋势也不得替代它。

本机或 CI 若不能确认 `ps` 进程树、Git worktree registry、完整 same-process series 或上述 TUI child ownership，正式 qualification 必须返回 `inconclusive`。Task 1C.7 只有 workflow 已存在于默认分支、Ubuntu 手动 run 在被审查 head 上完成、verifier 通过且上传 `status=passed` artifact 后才可关闭；两轮本地 CI profile 通过只证明 smoke 可重复，不等于 release qualification。

`package.json` 中的 `release:contract:build`、`release:contract:verify`、`release:contract:smoke` 与
`release:gate:foundation` 只运行 non-production synthetic Release Contract fixture；它们不重跑、
替代或升级本节的正式 Ubuntu fault/soak qualification artifact。后续 release evidence 若引用
Runtime 韧性结论，仍必须绑定上文默认分支 run、独立 verifier 与完整 retained attempts identity。

[Agent Note 0068](../../.agents/notes/implemented/process/2026-08-04-single-maintainer-open-source-first-release.md)/[Agent Note 0069](../../.agents/notes/implemented/process/2026-08-04-first-release-terminal-scope.md) 的 G0/G1 不以该深度 qualification artifact 为门禁；当前 `release:build`、
`release:verify`、`release:smoke` 是普通开源候选包构建、校验与安装/启动/回滚 smoke。上文
qualification 流程只保留为按需诊断工具，不是发布后 Task 或 milestone；未运行时不得登记为已通过。

## 持久化故障边界

Model Gateway 的 crash boundary 以 durable invocation evidence 为准：Surface Artifact 与 prepared facts 未
ack 时零 dispatch；每次 `model.invocation_attempt_started` ack 后才可触发对应 Provider attempt；Response
Artifact 写入后仍需 `model.invocation_completed` 与 purpose terminal/reconciliation batch ack，response 才可
被上层消费。restore/fork 严格验证 completed Surface/Response 链；missing/corrupt/key unavailable 保留已确认
transcript 但禁用 strict replay。prepared 且无 attempt ack 的 invocation 以 `none` 释放未 dispatch
reservation，已有 attempt ack 无 completion receipt 的 invocation 与 reservation 收敛为 `unknown`，不会自动
重发。当前定向 recovery journey 覆盖这些边界；response source/catalog 继续使用 ack-before-lookup、
strict mismatch 与 no-fallback contract。production缺省仍使用加密随机identity与系统时钟；当前writer只打开exact
`kite-session.sqlite` epoch并受Session generation约束。旧Store只属于不可见历史数据，不能进入当前执行、maintenance或fallback路径。

RM-04 production Store 由 Service 组合根创建一个 `SqliteRuntimeStorageAdapter` 并注入 Runtime Host；
旧 SQLite Store production export/caller 已删除，Kernel 只通过 Host storage port 取得非-owning Runtime State type view。CLI、TUI、Kernel 与
App adapter 不得直接创建 SQLite 连接。adapter 的四类 transaction method 都映射到一次既有
SQLite Store event+snapshot+provenance 与 applied scoped command receipt 原子提交，没有 retry/fallback/双写或 sidecar receipt writer。每个底层连接在设置 journal mode 或执行 schema
写入前先安装 5000 ms `busy_timeout`，因此 journal/schema/事件写竞争都受同一有界等待约束。SQLite writer
lock 释放后只允许一次成功提交；不能因为重试重复事件。

RM-05 的 deterministic Host contract 额外验证 same-session FIFO、cross-session concurrency、bridge 前
revision conflict、Host 生命周期内 scoped idempotency、committed Query、history-gap snapshot、stale
ephemeral drop、slow subscriber 断开，以及 subscriber close 不取消 Runtime work。TUI PTY 继续验证真实
production bootstrap。未知 Store/profile 在只读发现阶段静默忽略，不能让 Host 组合阶段阻止 TUI 挂载或当前 Store 写入；
明确支持的历史 profile 只在用户选中 exact session 后原子导入。会话发现对每个候选 journal 使用有界 batch，并在首个
session-name candidate 后停止；具体会话仍执行全量 checksum/sequence/identity 校验，失败只隔离该 session。
current target 的格式判定复用 current Store preflight；合法的 `WAL present / SHM absent` 恢复形态必须在隔离副本中重建
SHM 后继续打开，不能误报为未知 target 或让 exact session import 静默失效。marker、表/索引或 WAL 真正损坏仍 fail closed。
历史 source 只要存在 WAL 或 SHM sidecar 就必须通过 no-follow 隔离副本读取；不得让只读 SQLite 连接接触并更新真实 SHM
共享索引。WAL/无 SHM 形态只在副本中重建，source database/WAL/SHM 的 identity、mtime 与字节保持不变。
CLI explicit resume 在 `create_session` 前完成该边界，失败不得创建同 ID 空会话。State 26 file preimage 不导入；current-format
named snapshot/preimage 还必须满足 head 上界、Workspace containment 和无 traversal，否则只隔离 exact session。
State 26 的旧 Project ID 只有在 source session row 与 decoded State identity 完全一致、Workspace 为当前仍存在的绝对路径，
且用 Runtime Host `resolveProjectIdentity()`（也是 Coordinator admission 的唯一 Project digest owner）重算出的 digest
与持久 evidence 相等时，才可静默映射为确定性的当前
`project_<digest>` identity；named snapshot 必须通过同一映射。相对路径、已删除 Workspace、digest drift、row/state
mismatch 或当前 State 27 identity 都不得被兼容器猜测重写。旧 source 继续 byte-for-byte 不变，无法证明 identity 的失败只
隔离所选 session。对应正反、symlink 与 removed-workspace 证据位于
`apps/kite-service/test/state-store-project-identity-compatibility.test.ts`。

Store-only Session可能在subscriber先注册后才由query加载；qualification要求query projection经NotificationProjector唤醒该pending
subscriber且仍保持Store read non-mutating。TUI shutdown另以权威projection区分idle release与active/pending/unknown detach；重启后已完成
Session必须可重新取得Controller，未完成Turn不得被clean exit误释放。

RM-06 已把 root AbortController、same-session cleanup barrier、durable-before-signal、四类 storage transaction
acknowledgement、effect lease claim/renew/release 与 restart recovery 切到 Host。Host contract 和 Runtime fault
suite 证明 attempt ack 失败为零 dispatch、stale/renew-lost lease 不能 dispatch/commit、lease loss 中止 lifecycle、
cancel 在 signal 前提交、successor 等待 cleanup、dispose 等待 drain，以及 recovery 在首次 execution 前恰好一次且
失败关闭。`bun run test:runtime:soak` 仍只是 7-case CI profile smoke；它可以形成 RM-06 stage evidence，但不能
升级为正式 release qualification。当前单-Store lease 没有被解释为 cross-Host Project fence。

focused approval rejection也必须穿过同一durable terminal boundary。一个action transaction按序提交
`approval.rejected`、exact target的`tool.rejected`、全部未终结sibling的`tool.cancelled`、必要reconciliation与
`turn.aborted(cause=user)`；提交后才传播AbortSignal。恢复后重复进入runner不得再次追加abort，也不得产生新的
`tool.started`、`model.requested`或重放已拒绝invocation。fault/PTY cleanup只有观察到该terminal fact才能结束fixture；
仅看到输入提示符或本地TUI idle投影不构成持久化完成证据。
TUI不把`approval.rejected`投影成匿名普通文本；配对pre-dispatch Tool rejection复用queued时的安全工具名称和参数，形成一张
保留原命令/目标且明确未执行的rejected工具卡。Esc提交失败仍只是在Footer显示的瞬态，不能进入持久消息流。

当前链路将 Runtime State input 经纯 `@kite-ai/agent-kernel` transition 后再由 SQLite Store 原子提交；进程内 State 只在
commit 成功后推进。Required Kernel/reducer 与 scheduling/completion suite 证明 snapshot/terminal/revision 行为
等价。Host applied receipt 后的
`AuthorizedEffect` 精确绑定 execution identity，App adapter 只允许单次消费和 exact match；mismatch、重复消费
或未 applied receipt 均不得 dispatch。crash/restore/fork 全部复用同一 SQLite Store authority transaction；正式
fault/soak qualification 仍由独立 workflow 绑定最终 SHA。

`RuntimeStoreOptions.faultInjectionMaxPageCount` 仅供测试把连接限制到确定性 page ceiling，从而触发 `SQLITE_FULL`。生产组合根不得设置它。失败写入必须完整回滚，重开后事件集合、Runtime state 和恢复状态仍满足不变量。

真实 MCP stdio server 在 tool invocation 中退出时，调用必须返回 typed `provider_unavailable`，provider 进入 `degraded`，并保留最后一次成功 catalog 供诊断；它不等于签发新 Binding 或自动重放调用。

模型 HTTP `429` 属于可重试的 rate-limit failure。新 `unboundedCumulativeUsage` 主 Run 和 `durationOnlyChildRun` 子 Run 的重试以各自持久截止时间和取消信号为界；历史有限请求沿原有 bounded attempt/time budget，attempt budget 包含首次请求，time budget 从第一次可重试失败开始。长时间 in-flight 后发生 socket/网络错误时，只要执行权仍有效且该路径仍可重试，就必须观察到第一次 retry。生产分类必须读取 AI SDK `APICallError.statusCode`（并兼容旧 adapter 的 `status`）；历史请求的预算耗尽抛出最后一次 429，由 failure-mode policy 收敛为 `model_retry_exhausted`。本地 HTTP fixture 必须穿透 `createChatModel` 和 provider middleware 证明 429 后恢复；其他 4xx 仍不可重试。

专门验证下游统一取消信号的 wall-clock deadline fixture 必须给 provider 或 interaction 留出在繁忙
CI worker 上完成入场的调度余量，再断言 in-flight AbortSignal。若 deadline 在模型 dispatch 前
到期，这是另一条合法的 fail-closed 路径，不能用来否定取消传播，也不能与 in-flight 断言混为一谈。
验证“原子完成后慢 consumer 不得反向 abort”的 fixture 同样先保留该调度余量，再让 consumer 明确
跨过 deadline；不得使用会在 hosted runner 负载下先于 `run.completed` 到期的亚秒窗口制造竞态。
RA-06 current Runtime State/SQLite Store 是新会话的唯一 production writer；qualification 分别证明未知 source 被静默忽略，
已知历史 source 保持 byte-for-byte 不变，且选中的单个 session exactly-once 导入。current write API 仍拒绝历史 metadata；迁移
只能经过 [Agent Note 0138](../../.agents/notes/implemented/simplification/2026-08-25-silent-session-format-compatibility.md) 的 readonly-source/atomic-target boundary，并清除旧 authority/effect。corrupt Event/Snapshot、writer
mismatch、fork/rollback/delete inconsistency 只隔离受影响 session，且都必须在 dispatch 前 fail closed；健康会话与新会话
继续可用。内部 Runtime/Artifact key、authority ledger 与 key-loss Gate 已删除。
> 路径同步：runtime resilience 验证引用当前无版本命名的 state/store 实现路径；格式版本仍由 metadata 校验。

## 空闲释放与显式恢复

日常执行资格补充：完成且实际清理后的 Session 不再续租；确定性时钟推进超过租期后可取得新 generation 继续。终态先于清理不得提前释放，竞争服务仍只有一个 writer，旧 handle 不可 dispatch/commit。只读历史和恢复摘要不改变 authority 或业务 revision；恢复 CAS 与持久回执原子提交，未知 Provider/Shell/子任务不重放。实现验证入口：[Service 回归](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/apps/kite-service/test/isolated/runtime-server-multi-workspace.test.ts)、[Host 清理与回执](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/runtime-host/test/persistent-command-host.test.ts)、[Store 事务](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/runtime-storage-sqlite/test/isolated/kite-session-runtime-storage.test.ts)。这组协议/存储证据不替代 Electron 原生资格。
