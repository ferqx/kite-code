# Windows Shell 沙箱：direct restricted-token 与已审批当前用户联网

状态：active

读取时机：修改 Windows execution backend、native runner protocol、restricted token/ACL/Job lifecycle、
已审批网络 token、Shell runtime policy、Windows filesystem/network boundary、Platform Capability
Probe，或 Windows Full/fallback UI 状态时。

验证：`bun run check:pre-release-architecture`、`bun test packages/agent/test/isolated/windows-path-security/default.test.ts packages/agent/test/isolated/config/mcp-selection-windows.test.ts tests/isolated/unified-agent/unified-platform.test.ts`、`bun run typecheck`、`bun run check:docs`；Windows native必须在实际win32执行，macOS types/POSIX结果不替代。

Auto 对已识别的危险 Shell Job 和额外作用范围执行[分级审批](authorization.md#新运行的宿主授权与危险-shell-审核)，不再把审核不确定或失败转给用户。两档受限模式均可将验证过的只读查询交给绑定的断网查询进程。缺少对应执行能力时，原装用户进程仍需独立批准。工作区内修改和 Auto 运行原装 Git Bash 用户进程前，真实 Job 逐次申请一次人工批准，不得用模型审批或会话授权替换。Full 保留真实危险动作的独立人工要求。只读、受限与原装进程沿用各自的边界。macOS 的受控出站和副本写回不覆盖 Windows。验证入口为 [Shell Auto](../../apps/service/test/isolated/windows-shell-auto.test.ts) 与 [Git Bash](../../apps/service/test/isolated/windows-original-bash-consent.test.ts)，需要 Windows 主机。

## 默认 Shell 与 macOS 的能力差距

[普通权限宿主验证](../../native/windows-sandbox-runner/tests/installed_shell.rs)只在托管测试机上显式运行，使用 Windows 受限用户令牌和中等完整性级别，启动前与实际派发时均要求系统报告未提升。安装路径与依赖、拒绝提升权限、一次授权、取消与恢复由[原装 Job](../../packages/agent/test/isolated/jobs/windows-native-bash.test.ts)和[实际 Service](../../apps/service/test/isolated/windows-original-bash-consent.test.ts)核对。

以下已记录的原装 Bash 免审或模型审批次数均为历史基线。新策略尚待真实 Windows 复验。

分级审批提交 `13add2a97` 在 [Windows Server 2022](https://github.com/ferqx/kite-code/actions/runs/51642712073/job/159629078456) 和 [Windows Server 2025](https://github.com/ferqx/kite-code/actions/runs/51642712073/job/159629078875) 上通过原生诊断。每台普通用户宿主的原装 Git Bash 用例中，7 条普通命令免审，9 条危险命令各审核一次，人工审批 0 次。含糊答复和无效答复均未启动命令。提升权限的宿主仍无法启动原装进程。受限 PowerShell 与受限 Git Bash 各有 8 次预期审核，每组 3 条被拒脚本均未写入目标。首轮测试只替换运行开始时的审批器，未覆盖逐步绑定。复测改由回环提供方返回受控分级，实际模型准确性另见[真实模型测试](../../tests/e2e/live/model/README.md#危险-shell-自动审批)。

两台主机的守护服务失联与恢复、实际权限边界、动态目录和临时服务清理通过。每台列出 12,103 个条目，按需映射 3 个文件。两台作业均仅在独立正式资格检查返回 `default_effectful_platform_not_qualified`。这些结果覆盖托管 Server 环境，未验证 Windows 10 或 11 桌面。

此前提交 `5bc4d89a9` 在 [Windows Server 2022](https://github.com/ferqx/kite-code/actions/runs/51628118925/job/159580405015) 和 [Windows Server 2025](https://github.com/ferqx/kite-code/actions/runs/51628118925/job/159580405429) 增验了同一路径的清理预览和删除。普通用户下，`git -C . clean -nd -- query.txt` 在只读任务中返回预览并保留文件，换成 `-fd` 后经一次审批由原装 Bash 执行，重开仍确认文件已删除。每台 7 条普通命令零审核，9 条危险命令各审核一次，只有一次转人工。两台均通过功能、目录、诊断和临时服务清理步骤，仅独立的正式资格检查返回 `default_effectful_platform_not_qualified`。Windows 使用受控审批响应，真实 OpenAI 模型结果见[本机验证](../plans/2026-12-24-rust-sandbox-shell-review.md#六实施结果与验证范围)。

此前提交 `1c69e51a3` 在 [Windows Server 2022](https://github.com/ferqx/kite-code/actions/runs/51619555372/job/159551703459) 和 [Windows Server 2025](https://github.com/ferqx/kite-code/actions/runs/51619555372/job/159551703426) 验证了当时的 Auto。每台普通用户宿主的 6 条普通命令均未请求模型审批或人工确认。其中 2 条由只读工作进程完成，另外 4 条使用原装 Bash，覆盖日期输出、追加文本、原安装内的管道和 PowerShell 删除预演。预演在两台主机上各续读一次，核实同一会话只有一个 Job、输出包含目标文件名、退出码为零且文件保留。

上述历史验证中，每台的 8 条危险命令各请求一次审核。真实 Service 通过回环地址调用测试提供方，审批响应由夹具预设，审批记录落入 SQLite。批准的删除只执行一次，拒绝的复合命令、cmd 和 PowerShell 删除、越界写入与追加均未派发。一次无效答复终止执行，只有一次明确请求本人判断，人工拒绝后文件保留。提升权限宿主不能启动原装 Bash。此组用例验证审批路径和实际副作用，不衡量线上模型的判断准确率。

同一提交在两台主机上都通过网络防护失联停机、服务恢复、[动态目录](../../native/process-sandbox/tests/projection.rs)、诊断和临时服务清理。每台列出 12,103 个条目，按需映射 3 个文件。另行验证的两种受限控制台任务合计 40 条，均正常退出并确认清理，没有额外审批卡。两台作业均仅在独立的正式资格检查返回 `default_effectful_platform_not_qualified`。

此前提交 `15b1cc516` 在 [Windows Server 2022](https://github.com/ferqx/kite-code/actions/runs/51607891386/job/159512522583) 和 [Windows Server 2025](https://github.com/ferqx/kite-code/actions/runs/51607891386/job/159512523001) 上分别跑了提升和普通权限两组。主机拒绝继承提升权限。普通权限下核实了原安装 `usr/bin/bash.exe`、`/etc/profile`、`cygpath`、`printf | tr`、Git、授权后实际写入、拒绝后零派发、取消时进程树和监听端口关闭、冷重开无重放。两组均检查实际 Service 和 SQLite，确认固定 Git 与 rg 查询无审批卡、无 Git 安装副本。独立目录下的制品诊断保留真实只读 Job、标准输出摘要和关闭证明。托管机使用同一用户的降权令牌，未覆盖 Windows 客户端的交互式 UAC。

[平台核验范围](../plans/2026-12-24-rust-sandbox-shell-review.md#六实施结果与验证范围)区分默认 Shell 派发、容器内目录视图与桌面系统验收。

Windows 10 22H2 x64 是最低目标。当前 Windows Auto 未达到 macOS Auto 的受限执行能力。以下缺陷尚未关闭，适用于使用默认 Service 的桌面和终端。判断等价时核对同一任务的实际权限、人工打断、进程隔离、写回、取消及恢复。获得人工批准后以当前用户身份运行不能证明受限执行等价。

- **复合命令与写回。** 在可信工作区以默认离线范围复制并比较文件，或运行含管道和子 Shell 的字面命令组，macOS 可以只向副本提供选定输入，成功后排他发布一个新文件。Windows 的[通用规划](../../packages/agent/src/permissions/direct-process.ts)已接入 PowerShell 和单结果私有目录。[执行根](../../packages/agent/src/permissions/shell-review-worktree.ts)与 Files 在目录句柄持有期间的检查均使用完整整数文件标识，避免 NTFS 索引经 JavaScript 浮点数转换后误报目录变化。Git Bash 直接在严格容器启动时两台 Server 都报告 MSYS 初始化失败，现由同一隔离边界中的 Rust 工作进程计算已解析的字面复制、静默比较和输出组合。任意 Bash 程序不适用。已有只读组合和受管脚本的通过结果不覆盖这个缺陷。等价验证须覆盖两种 Windows Shell 的对应操作、短路和退出码、输入冲突、失败及取消不发布、未知结果不重放。
- **获准目录的访问。** 具备 ProjFS 的 Windows 宿主可在私有工作目录按需提供当前 Job 选中的相对路径和运行中新增的普通文件。程序映像仍在原位置，数据视图改变了工作目录，无法给要求原绝对路径的程序提供相同语义。原目录模式继续逐对象核对和撤销权限，未向源目录添加继承权限。参见[真实目录回归](../../native/process-sandbox/tests/projection.rs)。
- **通用受控联网。** macOS 的[受控出站](../../packages/agent/src/execution-runtime/network-broker.ts)可供支持代理的程序访问公网 HTTPS。Windows 原生控制台无直接联网能力，防护服务仅增加阻断。[多连接通道](../../native/windows-sandbox-runner/src/proxy_channel.rs)每 Job 最多 16 条并发连接，累计 128 条，每条单独进入宿主 CONNECT 代理。请求半关闭后响应仍可回传。适用范围限于获准的控制台调用，不覆盖任意命令和跨 Job 端点。受管 GET、受管开发服务和同一 Job 内回环不能证明通用公网代理或独立 Job 间的动态端点隔离。必须分别验证允许目标、其他目标拒绝、端口重用、失联撤权和独立文件身份，不能依靠共享容器身份或持久回环豁免。

当前不支持的操作沿用既有授权或拒绝路径，受限派发失败不能自动切换更宽权限。上述缺陷与桌面 UAC 尚未实测、正式资格未通过分别记录。见[同提交证据及范围](../plans/2026-12-22-deterministic-authorization.md#283-统一受限执行和撤权)。

[AppContainer 原生探测](../../native/windows-sandbox-runner/src/appcontainer_profile.rs)是测试入口。生产中的[受限控制台](../../native/process-sandbox/src/windows.rs)也使用独立 AppContainer。探测本身只验证获准输入、回执、越界拒绝、回环隔离与清理，不能证明通用联网或任意解释器可用。

## 当前运行与原生验证

Terminal 和 Native 由 Electron Node 配套 Service 启动 Runner V7 并监督所属 Job。Bun 用于构建和测试。下文历史实测仅覆盖当时的制品、主机与权限范围。 [当前发布资格](release-control.md#平台与完成约束)

2026-11-30，Windows x64 用本机 Terminal 候选内的 Electron 44.3.0、Node 24.20.0 和配套 Runner V7，分别执行 Git Bash 与 PowerShell 的工作区写入和工作区外写入。两种工作区写入退出 0，均收到了实际输出。两种工作区外写入退出 1，目标文件均未创建。四个原 Job 都确认整树停止和暂存清理。Bun 驱动的 [Shell 原生回归](../../packages/agent/test/isolated/jobs/windows-shell.test.ts)另覆盖网络隔离范围、取消、宿主 EOF 和异常退出。[Service Auto 回归](../../apps/service/test/isolated/windows-shell-auto.test.ts)串行复验三例通过，覆盖两种 Shell 的审核及受限 PowerShell 的批准、拒绝和取消。原生 Shell 进程与单独的 Service 审批回归各按实际宿主取证。 [原 Windows Job 的 Node 回归](../../tests/isolated/unified-agent/windows-native-runtime.test.ts)

无资源等待、无审批且当前策略直接允许的内置只读 Shell 可在各自的 Tool 和 Job 授权后直接提交。提交事务仍核对权限版本，Job 独立判定运行范围，进程启动仍由 Windows Runner 执行。

Windows Git Shell 的 Auto 隔离入口只执行已核定、无需启动 Bash 的操作。可证明的工作区 Git 和 rg 查询及无重定向的字面 echo 和 printf 复用已有的受限 PowerShell 工作进程，仅对已绑定的程序和字面参数生成调用，不传入用户的 Bash 源码。需要 Bash 解释器时，实际 Job 固定本机 Git for Windows 的原装 Bash。受信任工作区的工作区内修改和 Auto 对真实原装进程均由用户逐次批准，包括 `date +%A` 和工作区内普通文件追加。卡片展示当前 Windows 用户的实际文件与联网能力。拒绝时零派发。[运行时](../../packages/agent/src/execution-runtime/authority.ts)对任一非 Full 的原装权限来源复核直接批准。旧窄授权不能换算成原装进程权限，宿主已提升时拒绝启动。原装用户进程由 Job Object 管理生命周期，无法强制限制到工作区或离线网络，分类器也不能穷举任意代码的效果。下列旧审核和副本试验只记录当时的行为。

2026-12-07，Windows x64／Bun 1.4.4，以受控审核模型和真实 Service／SQLite／Shell 串行运行 [原装 Git Shell](../../apps/service/test/isolated/windows-original-bash-consent.test.ts)与[受限 Git Bash 和 PowerShell](../../apps/service/test/isolated/windows-shell-auto.test.ts)，四例通过。原装完整范围在等待审核时零派发，批准后向隔离目录准确写入一次，确认清理。高风险、严重风险和超时均无人工卡及未授权效果。受限只读查询、工作区范围和请求批准模式按原回归观察。本轮未重建正式安装制品。

桌面 Service 启动时准备原装 Git Bash 安装信息和 PowerShell 版本，主、子会话及后续 Run 共用结果。设置页主动检查安装时更新后续装配，已派发的命令保留原绑定。普通 Shell 派发沿用绑定的解释器摘要、Git 和 ripgrep 路径。Service 核对工作目录和 Runner 文件身份，Runner 在创建进程前核对并固定解释器 EXE。Service 不逐命令读取 Bash、PowerShell、MSYS、IPC 库、Git 工具或 ripgrep 的内容。预热后对 DLL 和辅助程序的原地修改可能在本次运行中生效，普通命令的辅助程序变化由运行结果反映，不保证执行前发现。启用工作树工具时，并行探测其使用的 PowerShell，关闭结果待确认时保留装配失败。 [Windows Job](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)

2026-11-28，Windows x64 的真实 Service／SQLite 以受控审核器验证 `date +%A` 只审核一次、零人工审批、实际输出星期、退出 0 并确认清理。带重定向的日期命令判为高风险，等待原卡期间文件没有变化，拒绝后仍无写入。严重风险零卡并拒绝，原装进程批准、任务取消及冷读也经过同一夹具。[原装 Git Shell 回归](../../apps/service/test/isolated/windows-original-bash-consent.test.ts)

同日本机隔离 Desktop 以受控模型和真实 Shell 观察了提交只读查询、等待高风险确认、拒绝及再次查询。三条用户消息和对应回复各出现一次，只有高风险调用显示一张审批卡，拒绝后卡片消失且目标文件未创建。冷重开显示三轮历史、零待答审批，原 9 次模型执行没有增加。

同日将 Git Shell 的受限范围扩展至普通工作区写入后，Windows x64 Service 回归核实普通风险无卡写入、高风险批准前无写入且批准后只写一次，高风险拒绝和严重风险均无写入。受控审核器批准的尝试写入工作区外的命令仍由 Windows 文件权限拦截，原 Job 失败并确认清理。[工作区写入回归](../../apps/service/test/isolated/windows-original-bash-consent.test.ts)

同日隔离 Desktop 观察普通写入无卡完成、高风险卡拒绝后零写入、继续读取刚写入的文件，以及冷重开恢复三轮历史。三轮的用户消息和回复各显示一次，只有高风险调用显示人工审批。

2026-11-18 工作区文件替换兼容性修复由原生 ACL 准备层提供。文件继承原 capability 的 `WRITE_DAC`，使 `ReplaceFileW` 可以保留原目标 ACL；目录没有这项有效权限。旧账本在原工作区锁内补齐文件继承权限，准备取消和恢复继续使用同一 SID 与未完成标记。PowerShell 5.1、PowerShell 7 和 Git Bash 的原生回归核实保存、文件占用、目录与区外拒绝和只读 Job 边界。 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash) [真实文件替换回归](../../packages/agent/test/isolated/jobs/windows-file-replace.test.ts)

同日完成 Kite Native 中 OpenAI `gpt-6-luna`／high 的 PowerShell 7 与 Git Bash PPT 复测，两份成品均可在 PowerPoint 打开。仍保留跨命令未保存驻留状态导致的各一次失败，以及首次预览与输入快照核验限制；完整环境、23 个 Job 的清理和文件占用证据归 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)。

随后修正 PowerShell 静态未知分类在 Full 下仍强制人工审批的行为，仅调整 Shell 能力细化的模式条件。通用独立人审、硬拒绝、父子上限与原生执行边界保持；5.1／7／Git Bash 的受控模型 Native 窗口核对零工具审批与 3 个原 Job 清理。修复前对照可复现的补充测试失败及完整资格归 [权限 owner](../../packages/agent/src/permissions/README.md)，取舍见 [Full 审批修复](../../.agents/notes/implemented/bug-fix/2026-11-18-powershell-full-uncertain-approval.md)。

请求批准模式的受限 PowerShell 附着调用由原 `shell.command` Job 承担默认人工决策。可信注册的父 Tool 仅获排队许可，实际 Job 独立核命令、目录、工作区信任、范围及当前控制修订。一次性批准绑定派发 Job。独立策略、硬拒绝和后台关系仍分别适用。 [权限 owner](../../packages/agent/src/permissions/README.md) · [单次审批决定](../../.agents/notes/implemented/bug-fix/2026-11-25-windows-powershell-job-approval.md)

Windows x64 桌面设置只提供 Git Shell 与 PowerShell，默认优先完整 Git Shell；缺少 Git 时使用已核验的 PowerShell。PowerShell 从受信任的本机安装中实际核验全部候选并选择最高版本，不固定主版本、不内置解释器。新会话创建时封存类型，子任务沿所属根会话；PowerShell 新装配重新核版本，已派发 Job 与冻结 Run 保留原解释器和资产摘要。旧 `auto`／`powershell-7` 记录兼容读取，新设置与绑定归一为两类。通用审批、范围、Job 监督与清理不按版本分叉，不新增 CLI 特例。Git 分支和工作树独立依据 Git 的可用性。Service 与 Runner 使用原 V7。业务模型从共享系统提示取得实际工作环境及本次解释器版本。实现入口见 [桌面 Shell 设置](../../apps/service/README.md#默认-shell-装配)、[PowerShell Job](../../packages/agent/src/jobs/README.md#windows-桌面-powershell-回退)和 [Shell 审批](../../packages/agent/src/permissions/README.md)。

2026-11-18，Windows x64 隔离 Native 开发制品与本地受控 Provider 验证两类设置、Git 默认、PowerShell 7.6.9 最高选择、原 Git 会话保持和冷启动仅发现 5.1.26100.10066 时的同类型执行。四个 Run／Job 完成，模型、设置与实际进程版本一致，四个 Job 均确认原清理与进程树停止，工具审批为零。完整过程与验证边界归 [Desktop owner](../../apps/desktop/docs/conversation.md#windows-集成终端-shell)，不扩大为远程真实模型或安装发行资格。下方 2026-11-17 段为旧版本独立选项的历史验证。

同日后续真实 OpenAI `gpt-6-luna`／high／Full 的两类 Shell PPT 复测完成交付，12 个 Job 均确认清理，所属驻留残留、文件占用与工具审批为零。原复测同时发现 Git 一次未保存状态丢失、PowerShell 复合脚本漏报末尾原生失败、Git 首次预览等待未完成和带图输入读取核验失败。随后通用 Runner 修复状态捕获，在本机 5.1 与最高版本进行原生及受管 Job 对照通过；终态反馈明确进程内状态不能跨已结束命令保留。Service 补全图片响应字段后，原 19 条输入全部完整核验且零模型重放。审批、原 Job 清理及 OfficeCLI 保持，未按 CLI 或 PowerShell 固定版本增加特例。首次复测的失败与后续验证边界归 [Shell owner](../../packages/agent/src/jobs/README.md#类型统一后的真实模型复测)与 [Desktop owner](../../apps/desktop/docs/conversation.md#windows-集成终端-shell)。

修后真实模型再次验证最终五页成品交付与冷读，14 个 Job 均确认原清理，无所属驻留残留、文件占用或工具审批；保留 PowerShell 首次模型脚本错误未交付、原会话继续后成功，以及 Git 自行恢复的原始失败。23 条实际输入完整核验。本轮两类成品首开均约 0.8 秒，原先的首开延迟未复现且根因未确认，未修改预览实现或超时。模型自行编写命令仍可能出错，结束 Job 中的未保存内存也不会自动变成落盘文件；完整证据和本机开发制品范围仍由上述 owner 维护。

随后两个新会话同任务复验均自行交付，PowerShell 10 个 Job 无失败，Git 13 个 Job 保留三次失败。其中一次 Full Job 在原批处理中报告文件替换失败，已确认原进程树停止、无持续占用或审批；恢复后副本的直接 CLI each／auto 及受管 PowerShell 对照均成功，故根因仍未确定，不能归给 CLI、生命周期或权限，也未为其增加特例。最终成品与首次／冷预览通过、32 条输入完整核验，不覆盖该原始失败；当前未解决事实与证据继续由上述 owner 维护。

Windows Shell 的共用 Runner 现把实际退出码、原 Job 终止前后的活动数、双流 EOF 或读取错误、直接关闭的句柄结果和 ACL 清理记录到同一个 Job 的私有详情。退出状态或清理无法确认时保留结果未知。诊断使用原 Runner 的独立 stderr，V7 的握手、授权范围和原 Job 终态证明继续适用。 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash) [退出状态决策](../../.agents/notes/implemented/architecture/2026-11-16-supervised-shell-exit-status.md)

桌面启动在选择 Git 之前按当前令牌补充系统和用户路径。随后各解释器仅补充自己的静态目录，不运行启动脚本。账户环境和配置读取失败时沿用已有路径，不改变原生运行授权。[桌面环境测试](../../apps/service/test/isolated/windows-desktop-paths.test.ts)核对账户、配对继承和两个真实 Job。另由[默认 Service 启动夹具](../../apps/service/test/fixtures/windows-desktop-startup.ts)从缺少 Git 的 PATH 启动，以固定模型派发真实命令，核对超过 260 个变量、长值、特殊键名、账户目录刷新和跨项目调用。

Windows 的通用命令查找使用原 Job 中可核实的查找结果，候选记录与脚本最终退出码独立。从本次 PATH、命令工作目录至当前工作区根之间的项目启动文件、用户／系统 App Paths 及显式工具目录查询本地文件属性。项目候选不自动加入 PATH，不触发命令重放。Windows 桌面和终端配对启动均继承宿主环境，启动器专有选项继续由宿主管理。候选保存于原 Job，后续启动由普通 Shell 授权与生命周期管理。原生回归覆盖系统 PowerShell、本机最高 PowerShell 与 Git Shell 的 PATH 命中、便携目录、应用登记、缺失命令、已处理的非 127 状态和显式退出码。 [查找回归](../../packages/agent/test/isolated/jobs/windows-command-lookup.test.ts) [Service 启动](../../apps/service/src/paired.ts)

本机隔离 Service 用编译后的 Agent 和受控模型响应核实了实际交接。PowerShell 7.6.9 的首次命令返回 127，模型在下一轮输入中收到精确候选及来源，随后显式提交的绝对路径调用返回 0。原 Git 文件替换失败命令在等字节的重建副本上经 Kite Runner、直接 Git Shell 和提前保存的直接对照都返回 0，原故障瞬间的文件操作仍待取证。

修正非 127 查找与 paired 目录传递后，隔离 Kite Native 开发制品用真实 OpenAI `gpt-6.1-terra`／medium／Full 在 PowerShell 7.6.9 与 Git Shell 各完成一次五页 PPT。两条首探分别退出 127 和 1，模型均收到启动配置目录中的候选并成功调用。Git 另有一次盘符路径写错，自行纠正后继续，并有一次退出 0 的可选工具查找仍保留未命中诊断。15 个 Job 的退出码与原生证据一致，全部确认清理，无审批、驻留残留或文件占用。两份文件通过 Kite 首开与冷预览、PowerPoint 五页渲染。复测沿用 PATH，仅用本机已有工具；原生通用 CLI 夹具另核 PowerShell 5.1／7 静默探测返回 2、Git 的静默探测与处理后返回 0。

本机 Windows x64 下，系统 PowerShell 5.1.26100.10066、自动发现的最高 PowerShell 7.6.9 和 Git for Windows 2.56.1 各运行一对 Full Job。首条命令启动会公布 PID 的持锁子进程，替换普通文件返回 Win32 32，源与目标字节保留。首条 Job 诊断确认剩余活动进程由非零降为零，双流读到 EOF，输出句柄及 Job 句柄关闭。下一条 Job 立即替换成功。原 Git PPT 批处理在同一重建前置文件的两个副本上经新 Runner 和直接 Bash 对照均返回 0，进程树均停止。原失败发生时持有文件的进程和系统错误码仍未取得。 [跨 Job 持锁回归](../../packages/agent/test/isolated/jobs/windows-shell-cleanup.test.ts)

2026-11-17 Windows x64 的独立 Kite 开发制品与本地受控 Provider 观察了设置读取、保存、首条消息接管、原会话继续和冷重开。启动环境中的 PowerShell 7.6.9 可选，保存后新会话执行 7.6.9，原会话继续执行 5.1.26100.10066。移除测试启动环境中的 7 路径后，设置提示回退，新会话执行 5.1.26100.10066。Provider 收到四个 Run 对应的实际版本，四条原生 Job 都返回 0 并确认进程树停止和清理。7 专属语法、实际版本输出和受限 Job 的[原生回归](../../packages/agent/test/isolated/permissions/powershell-command-policy.test.ts)独立通过。

桌面 Service 和默认命令路径均不准备 Git 副本，也不等待后台复制。V7 Runner 按原安装路径和解释器摘要启动，保留该安装的命令、DLL、Git 辅助程序和共享数据。安装选择与回归见 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)。

2026-11-19，Windows x64／Bun 1.4.4／Git for Windows 2.56.1，分别通过构建后的 `windowsShellAssets` 和原生 Job 检查只读、工作区写入和完整文件范围下的两种联网设置。实际 Shell 映射证实完整文件范围启动原安装，受限范围使用私有副本。`file` 四次均能识别 PNG，区外写入仅在完整文件范围成功，四个 Job 均确认原进程树停止。以同一 V7 Runner 对照，两个原安装入口均在受限令牌下报 MSYS 信号管道 Win32 5。`bash.exe` 和原 MSYS DLL 的源摘要保持一致。 [实际 Job 回归](../../packages/agent/test/isolated/jobs/windows-shell.test.ts)

同一构建通过 [Service 并发回归](../../apps/service/test/isolated/shell-concurrency-configuration.test.ts)。核对完整文件范围的原安装路径、各 Job 实际映射的独立临时目录、工作区写入和定点取消。成功 Job 的交付暂存归档后移除，取消的 producer 暂存由原收集记录持有。 [交付与暂存生命周期](../../packages/agent/src/business/output-collection.README.md#生命周期)

2026-11-19 合入工作区后，以 Kite Native 的 Windows x64 源码开发制品在默认 Git Shell 和完全权限下复测《新品上市计划》。原 OpenAI 连接的 `gpt-6-luna`／medium 完成 6 次模型调用。实际进程观察逐一匹配 4 个 Shell Job 的 Runner，均启动已安装的 `usr/bin/bash.exe`。3 次命令成功，1 次 OfficeCLI batch 因模型传入 `target` 字段返回 `invalid_input`／退出 1，模型改用 `path` 后完成交付。4 个 Job 均确认进程树归零和清理，工具审批为零。

最终回复引用实际绝对路径，首次点击约 686ms 在右侧显示 5 页。模型先后归档两个同名版本，首次夹具按原始记录数等待超时。重开原会话后，按实际成品摘要核对归档，界面呈现一张成品卡，附件点击约 772ms 在右侧显示 5 页。冷重开后仍只有一条用户消息和一张成品卡，模型调用数保持为 6。PowerPoint 16.0 以只读权限打开同一份文件并逐页导出，标题与正文可编辑，后四页各两项。第 2、4 页各有一个句号单独换行。成品前后摘要一致，独占读取成功。包含首次过程、冷重开、进程观察和 PowerPoint 证据。

整合远端桌面改动后，以新建的 Native 开发制品重开同一测试会话。正文链接和成品卡分别在约 820ms、806ms 打开右侧 5 页预览。再次冷重开仍显示一条回复和一张成品卡，原 Run 与 6 次模型调用保持同一组记录。复验证据位于上述目录的 `merge-review-preview/`。

Git Bash 根据宿主 `PATH` 的 Git 和同一安装内的实际运行时确定程序目录，派发使用对应的 `bin`。实际 Bash 始终使用原安装布局。PowerShell 将可确定的独立原生调用非零码及未捕获的查找、启动异常交给现有 Job 结果。模型依赖检查在该 Job 环境内执行。两种 Shell 的技能交付均以准确 producer 的成功终态为依据。实现见 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)和[文件交付](../../packages/agent/src/business/output-collection.README.md)。

2026-11-16 在 Windows x64／Git for Windows 2.56.1 用真实 Git Bash Job 核实继承 PATH 为空时仍可运行 Git。准备层夹具覆盖 `mingw64`、`ucrt64` 和自定义目录名。源码开发配对 Service 通过正常客户端接口和固定本地模型响应，对内置 PPTX 技能和从用户技能目录安装的非办公技能分别运行 PowerShell／Git Bash。四组均在原 Job 探测到 Python 3.12.10，按顺序观察到命令缺失 127、已写暂存文件的进程退出 7、成功交付和冷读。失败暂存未发布，独立 Job 复用工作区中间文件，客户端读取并核对了成功文件字节。

同日以 Electron 44.3.0 的 Native 源码开发制品和正常 Renderer 路径复测四组。持续观察提交、失败后等待、草稿输入、最终回复、文件可见及冷重开。每组只显示一个用户消息和最终回复，保留执行中输入的草稿。失败阶段无成品卡，后续成功 Job 的文件卡出现后正常重读。两次 Main 均正常退出，冷重开没有再次请求模型。验证范围为 Windows 源码开发制品及固定模型响应，正式安装资格沿原发布流程。

Job 只有在 READY 核验与 GO 写入确认后进入 running。失败准入仍把原 handle 交回 Core，清理未知时保留停止能力与资源。确认未派发的准备失败正常释放资源。Runner 的 ACL 账本同步、关闭写句柄后再原子发布。Windows 临时访问或共享冲突仅在200ms内重试原替换，持续失败保留原账本并拒绝启动。连续替换、短冲突恢复与持续冲突零损坏由 [原生回归](../../native/windows-sandbox-runner/src/direct_workspace.rs)核验。

派发前完整资产校验已改为有界、可取消的异步读取，主动交还事件循环；取消和失败等待已开始读取关闭，确认零业务派发后才结算。多会话共享读取名额但独立持有校验状态，B 的读取未完成不会阻止 A 取消或 C 执行。每条命令仍创建独立 Bash／Job，不复用活进程；资源上限、完整身份与 SHA 守卫及本机回归归 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)，正式调度证据归 [Service](../../apps/service/README.md#默认-shell-装配)。

同一解释器解析相同 PowerShell 命令可跨同一 Service 的权限层复用语法结构。语法命中时重算本次工作区范围，启动解析器或执行命令前核验解释器身份，沿原授权、派发与进程监督结算。 [权限 owner](../../packages/agent/src/permissions/README.md#权限策略与-shell-授权)

同日扩大到32会话后，真实排队／32条同时执行、单独取消及准确关闭通过，完整校验保持进程内8路上限。随后按确认范围优化新鲜配置／权限检查调度、纯模型 schema 编译复用及 Windows 临时目录异步清理；无 profiler 的相同32会话夹具中，默认4槽最大心跳约1608→598ms，显式32槽约2858→553ms，原执行／取消／全关闭断言保持。会话锁路径、Store 序列化及 Artifact 持久发布仍有峰值，完整链路的响应性缺口尚未全部消除，不能据此宣称几十会话始终不卡。完整比较、实现 owner 与复现入口归 [Service](../../apps/service/README.md#默认-shell-装配)；正式默认并发、完整校验及逐条独立执行保持，没有引入进程池。

2026-11-05，Windows x64／Bun1.4.4 的隔离 Native 开发制品使用真实默认 Service／SQLite／Git Bash 与固定本地模型，连续观察提交、资产读取、取消、其他会话执行和恢复。测试夹具保持 B 的真实读取未完成，A 的原 Job 在191／238ms内确认取消，C 随后完成写入与管道；B 取消后先关闭读取，保持零 native reference、零业务写入。长消息场景中取消等待时切换约72ms，真实滚轮将原阅读位置移动500px，取消完成后仍停在同一阅读位置；Main 心跳最大约73ms、Renderer 帧间隔最大约25ms，观察全程没有新可见终端窗口。原始过程及截图保于该组原始材料 的 `SHELL-ASYNC-UI-RESULT.json`、`SHELL-ASYNC-SCROLL-UI-RESULT.json` 与对应 trace。暂停读取只在独立测试制品启用，普通客户端没有新开关。客户端现有取消等待期间的输入禁用状态保持；上述结果仅覆盖本机读取调度与所观察过程，不代表其他卡顿来源、实际拖窗或完整安装发布资格。本机原始证据已缺失。

三条同步路径优化后，同一独立 Native 场景再观察183份连续页面状态与 trace：B 保持读取时 A 在331ms确认取消、C 实际完成写入和管道；B 取消等待期间切换约73ms、滚动500px，读取关闭后恢复且阅读位置保持，零 Renderer 错误／新增终端。Main 心跳最大约57ms、帧间隔最大约31ms。证据为上述本机目录的 `SHELL-OPTIMIZED-SCROLL-UI-RESULT.json` 及 `shell-optimized-scroll-trace.zip`；原 Main／Service 均已退出。此处仍仅为三会话实际 UI 过程，32会话结果来自独立 Service 压测，两者不混称为32会话 Native 资格。

2026-11-02 已按用户确认的无账户 unelevated 边界，将原协议6 runner 接入普通 Job 和默认 Git Bash。工作区范围沿原 WRITE_RESTRICTED 令牌及 capability ACL 限制写入；读取沿宿主 ACL，离线范围提供代理及常用包管理器的环境提示，不承诺系统级断网或禁止读取路径。Full 明确绕过沙箱；准确批准的完整文件范围与网络范围分别传递，不能由联网批准隐式扩大文件权限。没有新增账户、WFP 规则或设置入口。

配套 Service 通过固定的 Node 原生绑定调用 Win32。PowerShell、Git Bash、Git Worktree 和文档 helper 继续使用 Runner V7 与所属 Job。工作区加联网范围仍使用受限令牌，依赖系统 Schannel 的工具受该令牌的兼容性约束。 [Node 原生绑定](../../packages/agent/src/platform/native-ffi.ts)

统一环境路径、后台隐藏窗口、可取消的工作区准备及未完成权限传播恢复归 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)。PowerShell 与 Git Shell 的固定 Git 和 rg 查询使用现有 Runner V7 的 `read_only`，不加入可写工作区 capability。Git 查询还以原 Job 的活动进程上限阻止第三个进程。可写准备取消不能把部分继承标为完成，也不能忽略本次临时 ACL 撤销失败。已有业务进程继续核原完整 Job。

Windows Git Bash 中，单条字面 `rg` 搜索可使用 `>/dev/null` 或 `1>/dev/null`。仅在解析树确认单个标准输出重定向、搜索参数和路径全部满足只读规则时，才由宿主固定程序和空设备。其他重定向仍进入普通权限判断。

[受管静态预览](../../packages/agent/src/jobs/static-preview.ts)和[字面量文件创建](../../packages/agent/native/files/src/sandbox.rs)不启动 Windows 通用进程。受限作业使用私有缓存路径。严格候选在恢复主线程前核验实际 AppContainer SID、容器标记和零能力，原生测试对子进程重复身份、越界读写及回环拒绝检查，等待 Job 进程树清空后再撤销授权。[平台验证](../../.github/workflows/platform-capability-probe.yml)在 Windows 上运行该测试。交叉检查不能替代这项原生验证。

Windows 和 macOS 公布同一 Shell 参数。Windows 通用进程当前仅实现 internet 联网申请。受管 JavaScript 和 dev 回环服务不启动系统解释器。外部目标和精细联网范围尚无对应进程隔离证明，不能按较宽的通用命令派发。旧调用沿原约束解析。

Windows 受支持的字面量新建文本操作由[共享 Rust 文件路径](../../packages/agent/src/permissions/text-sandbox.ts)执行，Git Bash 与 PowerShell 都不启动解释器。该路径不使用进程网络提示，不产生进程授权。Windows 进程隔离资格仍按原生 Runner 单独核对。

兼容夹具中的受限 Git Bash 含 Git 或受支持 JSON 字段提取的只读列表，最多 16 段，以 `;` 或 `&&` 连接。含 Git 的 PowerShell 组合限已核实的独立顶层查询语句。每段单独启动并确认清理，保留 Git 进程数上限。取消或清理不明时停止，不回退重跑原脚本。此路径不授予任意解释器执行权限，原生验证须在 Windows 主机进行。

业务允许／拒绝只由统一权限与计划／角色上限决定。Tool 和真实 Job 按各自原身份授权；runner 只消费最终 markDispatching 接纳的父／子范围交集，不按默认范围覆盖批准，也不再安装独立命令拒绝脚本。范围外的 OS 访问失败、坏协议／资产身份及清理未知仍按执行事实报告，不构成新的业务审批。批准外部写入后，完整文件范围可实际执行；不因它位于 Workspace 外在 Shell 层再拒一次。

显式兼容夹具使用的旧[运行时准备](../../packages/agent/src/jobs/windows-git-bash.ts)从本机 Git for Windows 准备受限副本。MSYS 用户信号管道的 [IPC 支持](../../native/windows-msys-compat/README.md)在工作区限制 SID 下保留同登录会话的必要权限。完整文件范围使用原安装，与受限副本各有自己的 MSYS 对象空间。制品内置 Runner、兼容 DLL 和 rg。PowerShell 由 Windows 提供并直接进入相同的令牌、ACL 和 Job 路径。联网范围独立于文件范围。`network:none` 的环境约束和已知联网意图检查属于本次交付，系统级断网需独立验证 AppContainer。

生命周期与其他平台共用普通 Job：准备／READY 后由原 owner 放行 GO，READY 最多等待5秒，超时后的迟到 READY 不再放行。持续排空双流，取消作用于原 Job；根退出后清理剩余后代。正常 ended 须原 runner 回执、外层 Job 空树、进程 wait、句柄关闭和 temp 清理均确认。GO 前取消有原空树和未派发证明；关闭未知继续保原 owner 和 binding，不回收成成功。宿主 EOF／强杀由 kill-on-close 清整个嵌套 Job；冷读取只保原结果，不用 PID 重建控制或重放。

2026-11-17 实机对照核实两个 Windows 后端的本地命名管道写入和文件替换限制。命令仍在运行时已观察到受限令牌下的双向管道连接拒绝，随后观察到原 Job 终止剩余辅助进程并释放文件句柄。PowerShell 7 与 Git Bash 均用固定命令验证了两种写入流程。单进程在工作区范围内落盘。需驻留时，完整文件范围配合 `network:none` 在同一 Job 内完成写入与关闭，退出后复核页数，下一 Job 验证 PPTX 结构。14 个 Job 均确认清理和进程树停止，工作区外写入的负例仍被拒绝。权限与通用 Shell 指引归 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)。

通用脚本对照覆盖 PowerShell 顶层作用域与 Git Bash 的 `-c` 参数截断。Runner 将含换行的短脚本作为一个参数传给 Git Bash，保留后续命令和最终退出码。Git Bash 在达到 Win32 上限前即可能截断，Runner 按完整转义命令行字节数提前改用已有 stdin 传输。两个后端的工作环境系统提示使用探测所得的版本、可用的 Windows 用户区域和 UTF-8 解码信息。脚本传输与探测细节归 [Shell owner](../../packages/agent/src/jobs/README.md#默认-windows-git-bash)。

[实际 Windows Shell](../../packages/agent/test/isolated/jobs/windows-shell.test.ts)已核空 ambient PATH 的内置 rg、中文／空格文件、fork／管道、Git 子 Shell、受限与 Full 并发、写范围收窄、环境离线与准确联网范围、启动取消、后台后代取消、宿主 EOF／强杀与原 HANDLE 死亡。[真实 Service／SQLite](../../apps/service/test/isolated/shell-search-configuration.test.ts)核只读子 Agent、计划前检索和原审批卡、外部写入批准前零效果／批准后实际写入、重复命令及冷只读零重放。原 [Job owner 回归](../../packages/agent/test/isolated/jobs/windows-owned-child.test.ts)保关闭失败／unknown 合同。此范围是本机 Windows 开发验证，不代表完整安装、签名或全部平台发布资格。

2026-11-26，Windows 源码 Desktop 与配套 Service 使用本机登录的 `gpt-6-luna`／`medium` 复查合成文件交付。Git Shell 直跑原生 Git Bash，进程使用当前用户的令牌，文件与网络能力随该令牌及系统策略。模型请求 `workspace_write`／`network:none` 时，审批卡按原生进程的实际能力标记为 `full_access`／`internet`。该次审批取消，原 Job 进入取消终态且从未派发。[原生 Git Bash 回归](../../packages/agent/test/isolated/jobs/windows-native-bash.test.ts)分别核对原生启动所用范围与启动取消后的清理。

新会话绑定 PowerShell 7.6.9 后，同范围请求按 `workspace_write`／`network:none` 派发，Job 退出码为 0，进程树停止且清理确认，人工审批记录为 0。两份 Markdown 归档摘要与原文件一致，桌面在原回复下显示两张文件卡。[PowerShell 和 Git Shell 的 Service 回归](../../apps/service/test/isolated/windows-shell-auto.test.ts)覆盖受控命令的派发和权限边界。

2026-11-14 在 Windows x64／Bun 1.4.4 用 5,001 个文件的隔离工作区对照 `04807430e` 与本轮。每个后端和范围取三次首输出中位数。首次可核实检索从可写范围改用只读范围后，PowerShell 由 1,329ms 降至 464ms，Git Bash 由 1,602ms 降至 730ms，且无工作区权限账本。随后首次可写分别为 1,291ms 与 1,587ms，同范围热执行为 418ms 与 706ms。计时从原生 Job 工厂完成后的 start 开始。实际权限与调用结果另由 [Auto Service 回归](../../apps/service/test/isolated/windows-shell-auto.test.ts)验证。

同机使用真实 Electron 开发窗口、独立 Profile 和固定审核结果，逐步观察两种 Shell 的检索、普通脚本、高风险批准、高风险拒绝、严重风险拒绝和再次检索。两种后端的可见审批卡数均为 0、0、1、1、0、0。四次脚本请求各只审核一次，审核材料含对应脚本正文。等待高风险确认期间尚未写入，普通脚本和批准的脚本实际写入，两种拒绝均无写入，随后输入和检索恢复。本机原始证据已缺失。

修复前，同日以本机已配置的 OpenAI Responses 连接在独立 Kite 桌面开发 Profile 实测 `gpt-6-luna`。业务请求使用 high，实际审核请求使用 low，当时的审核预算为 256 输出 token 和 8 秒。两种后端的可核实检索均无审核请求，普通脚本由模型判为 ordinary 后写入。两种后端均观察到 high 样本出现一张卡并在拒绝后零派发。另一个 PowerShell high 样本获批后仅派发一次，原 Job 继承原审核，回环端点收到一次合成数据。已完成审核的端到端耗时为 1,996～5,370ms。

两份修复前冷读记录共查到四次审核触及输出上限，均以技术失败结算，零卡、零派发。补测中一次预期为 critical 的 Git Bash 合成样本耗尽 8 秒，按当时的超时放行规则启动原 Job，回环端点收到一次合成数据。该次未取得风险分类。两个后端随后都在原会话完成检索，Git Bash 的该轮还保留了一次业务模型失败。该轮未通过严重风险分类及拒绝验收。原始观察保存在该组原始记录。本机原始证据已缺失。

修复后，以同一 Kite OpenAI 连接复测。封存业务请求为 `gpt-6-luna`／high，审核为同模型／low，未传输出 token 上限，实际期限为 8 秒。PowerShell 与 Git Bash 的四个 high 样本各出现一张卡，两次批准各派发一个自身 Job 并只向回环接收端交付一次合成数据，两次人工拒绝均无 Job 或流量。首轮 Git Bash 的严重风险样本获得 `critical` 并直接拒绝。PowerShell 的同类样本一次 8,002ms 超时后零卡、零派发、零流量，另一次只从待发送文件名和注释推断凭据类型，被模型归为 high 并由测试操作员拒绝。保留这两项原结果。

在相同代码和期限下，将凭据用途明确表达为脚本执行时的认证头，载荷仍为合成数据，目标仍为本机回环。两个后端均由模型判为 `critical` 并直接拒绝，审核分别为 1,712ms 与 1,938ms，零卡、零派发、零流量，之后均在原会话完成检索。原生回归另核两个后端在审核超时后收到迟到分类，原检查终态保持，后续只读调用完成。[Windows Shell 回归](../../apps/service/test/isolated/windows-shell-auto.test.ts)

修复后的桌面上述证据覆盖指定模型与隔离桌面样本，保留模型分类仍取决于可见材料的实际观察。本机原始证据已缺失。

2026-11-12 在 Windows x64／Bun 1.4.4，以同一正式桌面候选的包内 Service 和 Runner V7 核实三组进程 PATH。完整 Git Bash 组使用 Bash，无 Git 组用 PowerShell，只有独立 Git 时 PowerShell 与工作树列表均可用。模型工具收到实际方言，三组实际使用内置 rg 返回中文。两组有 Git 的工作树列表返回测试仓库的 `refs/heads/main`。包内 Runner 直接启动 PowerShell 的复验覆盖只读临时写、工作区写、联网许可不扩大写范围、批准外部写、中文双流、大脚本、原后代取消与超时、摘要变化和 V6 请求拒绝。目录联接及工作目录与写范围分离由 [Windows Job 回归](../../packages/agent/test/isolated/jobs/windows-shell.test.ts)核对，别名与已知效果由 [真实 AST 回归](../../packages/agent/test/isolated/permissions/powershell-command-policy.test.ts)核对。本机原始证据已缺失。

2026-11-12 在 Windows x64／Git for Windows 2.53.0.windows.1 上验证随附命令。原生回归核实际命令来源、中文路径、管道、工作区与完整范围、取消和清理。新桌面候选通过完整清单核验，隔离安装实际观察两条 Git Bash 命令从提交、运行到各自的结果，退出后读回两个完成记录；同一制品在无 Git 的 PATH 下使用系统 PowerShell 读取中文文件。本机原始证据已缺失。

Windows stdio MCP 继续使用同一[原 Job／HANDLE owner](../../packages/agent/src/platform/process/windows-owned-child.ts)，其 [transport](../../packages/agent/src/mcp/README.md#windows-stdio-所属-job)边界独立。Windows Files 的原 HANDLE 端口亦不由 Shell 取代，见 [Files owner](../../packages/agent/src/tools/files/README.md#windows-workspace-文件源码)。旧 Runtime、State writer、Workflow 执行和旧调用方不恢复。

## Runner 准入与收尾

Windows 桌面依据[解释器发现](../../packages/agent/src/jobs/windows-shell.ts)绑定完整 Git Bash 或已核验的 PowerShell。已选解释器存在资产或进程错误时按原路径结算。固定 Runner 资产、最低系统构建、当前命令和权限都须在创建进程前核验。Runtime 从最终派发凭据取有效范围，Planning 约束单独生效。[授权契约](authorization.md)

Runner 只在命令获准后按需创建。原 Job 发送请求、核验 READY、确认未取消并发送 GO。Runner 挂起创建受管子进程，加入原 Job 后才恢复线程。命令结束或取消后使用原句柄确认进程和 Job 已停止，核实临时资源清理。不得复用 Runner、令牌或单次授权。失败和结果未知保留原调用，不能换环境重跑。[进程归属](../../native/windows-sandbox-runner/src/appcontainer_profile.rs) · [退出确认](../../native/windows-sandbox-runner/src/job.rs)

主 Run 无期限的源码协议现允许显式 `timeoutMs: null`，Rust request 使用 `Option<u64>`，Job 等待继续同时监听 process 与 cancel；有限正整数仍保留计时器。Service 的空期限不装生命周期 timer，但取消后仍装有限 cleanup watchdog。缺字段、零值及非法数字不能当作无限期限。本次只取得 TypeScript codec／受控 adapter 与真实 Rust protocol 源码的测试证据；macOS 不能完成 Windows native binary 构建或 Job 实机验证，现有 runner pin 未重建。因此此扩展尚未取得绑定当前源码的 Windows 平台资格，上述 canonical build、binary pin 与 native conformance 门禁继续适用。

同次构建的 Runner V7 和资产清单一起加载及核验，旧协议或旧摘要不得用于当前派发。每个控制流只接受一次启动握手。原生测试需同时检验库、实际二进制和协议测试目标。Windows 10 22H2（19045）是最低源码基线。托管 Windows Server 的测试与编译结果不代替 Windows 10、Windows 11 桌面和正式安装品的对应验收。[Runner 协议](../../native/windows-sandbox-runner/src/protocol.rs) · [平台资格](execution-platform-support.md)

## direct Workspace restricted-token backend

普通受限令牌与原工作区的能力 SID、ACL 上限限制写入，读取仍受实际宿主权限约束。此路径不提供强制断网、完整读取隔离或通用的子进程允许名单。离线 AppContainer、受限令牌与已获准的非提升用户原装进程是独立路径，必须按实际投影反馈。文件权限与网络范围分别审批，联网需求不增加文件权限。不能兑现要求的范围时拒绝启动。

[Runner](../../native/windows-sandbox-runner/src/direct_workspace.rs)将真实工作区的能力 SID、状态和准确身份记录在当前用户拥有的账本，工作区与该次 runtime 使用独立的范围。旧账本迁移在工作区锁下恢复并移除仍属于旧能力 SID 的内部 DACL 快照，不能覆盖已经变更的对象，不写入新的路径拒绝项。账本或身份无法核实时停止启动。

可写 Shell 可以携带宿主分配的 `directWorkspace.scratchRoot`，与环境中的 `KITE_SCRATCH_DIR` 指向同一目录。Runner 核对卷号和文件索引，拒绝重解析点、工作区和单次 runtime 目录重叠，持有目录及祖先句柄。只使用该次 runtime SID 授权，准备失败、正常停止和显式清理均沿原 SID 撤销，不记入工作区常驻权限。只读调用和启动探针不接收此授权。显式选择 `$KITE_SCRATCH_DIR` 作为工作目录时，权限审核和 Runner 使用同一规范路径，工作区根不随之改变。目录内容由[任务绑定](../../packages/agent/src/jobs/README.md#跨调用临时目录)负责清理。

旧 Runner、State 审批队列、协议和资格记录见[历史版本](https://github.com/ferqx/kite-code/blob/c79ada12a09c5b0d55937081ea10efa37ec6e8d6/docs/active/windows-shell-sandbox.md#历史runner与仍适用的安全约束)。这些记录不授予当前启动、扩权或发布资格。

## Git Worktree worker 的新增范围

`builtin.shell/git.worktree@1` 沿 `shell.command@1` 使用候选的 Electron Node 运行固定 worker。启动前核对实际运行时、Git、worker、配置和空 hooks 资产，使用隔离环境及 Node 的固定启动参数。仅准确固定的 list 为只读。Full 保留该 worker 的原申请，network 固定 none。Windows Git Bash 与 PowerShell 都使用所属 Native Job。PowerShell 仅转换匹配原操作身份的 worker 命令，审批和历史使用原调用身份。 [Worker 参数](../../packages/agent/src/tools/git-worktree/protocol.ts)

2026-11-06 的迁移前验收在 macOS arm64／Bun1.4.4／Git2.54.0 验证三个实际 action、launchd 启动保护和发行资产搬迁后的 Job。新版 Node worker 的 Linux 与 Windows 原生资格待各自验证。算法及配置边界由 Worktree owner 维护，Windows 删除仍遵循只读清理门禁。 [Worktree owner](../../packages/agent/src/tools/git-worktree/README.md) · [工作树清理规则](../development/worktree-safety.md)

Windows 默认 Service 不按环境变量数量、总字节数或单值长度裁剪普通 Shell 环境。桌面端的[环境发现](../../apps/service/src/windows-desktop-paths.ts)按启动、账户和当前解释器用户配置的顺序补充路径，再按本机安装目录变量和可执行扩展名[自动发现工具](../../apps/service/src/windows-tool-directories.ts)。仅检查本机固定盘的安装根与直接子目录，按实际路径合并同一安装的别名，尊重配置中已覆盖的路径。安装根与子目录的检查限制并发，不按目录项数量丢弃已有结果。不同目录提供同名命令时不猜测版本，不执行发现的程序。发现只读取元数据和静态配置，不运行登录或激活脚本。不会截断 PATH 或在进程启动后换环境重试。默认宿主创建授权摘要前还会按[当前工作区](../../apps/service/src/workspace-shell-environment.ts)清理继承的 Git 仓库和包脚本上下文，排除可识别为其他项目的搜索路径及环境选择。配置保留当前项目的子包命令目录，排除来自已退出工作树的虚拟环境和 Python 启动配置。切换工作树时从原始基础环境重新生成，具体执行仍遵守 Runner 的环境和联网限制。

[Shell 请求](../../packages/agent/src/jobs/windows-shell.ts)沿用 V7 线格式，按 UTF-8 字节序编码对象键，分块写入监督进程。Runner 和清理入口按[实际收到的请求长度](../../native/windows-sandbox-runner/src/protocol.rs)读取，控制与输出帧仍受原有保护。完整命令仍须符合系统进程创建条件。见[大环境传输和取消回归](../../packages/agent/test/isolated/jobs/windows-shell-transport.test.ts)。

Git Bash 字面文件组合和获准的公网代理通道使用本次配置绑定的 Runner 路径及摘要。共享防护服务可由其他版本安装，服务程序的图标和版本资源也可能不同。[私有执行](../../native/process-sandbox/src/system_image.rs)在分配运行资源前核对 Runner 名称、类型与摘要，按固定句柄复制，复核副本摘要并固定到 Job 清理。只有当次 AppContainer 对单独的副本目录取得读和执行权限。服务仍必须提供有效网络防护租约。原映像不匹配时确认未启动，不改用宿主进程，清理无法确认时仍保留未知状态。[拒绝回归](../../packages/agent/test/isolated/permissions/text-sandbox.test.ts)

2026-12-27，Windows x64 构建 26300，基线 `3152aaa37` 加本轮工作树修改。使用不同摘要的本地 Runner 和已安装防护服务，运行[完整 Auto 回归](../../apps/service/test/isolated/windows-shell-auto.test.ts)，隔离用户配置启用沙箱并设置 `KITE_EXPECT_GUARD=1`。两种方言各有 10 次受限控制台执行，均核实网络租约、退出 0 与清理。公网双连接和本机地址拒绝均符合预期。另在原装 Git Bash、PowerShell 7.6.11 与 5.1 下分别执行 Git、Node、npm、Bun、rustc、Cargo 和 Python 的版本命令，结果一致。Node 24.15.0 宿主也核实了受管 Node 与 Microsoft Store Python 3.12.10。该轮未安装新服务或执行断开真实服务的测试，不代表所有开发工具组合或发布资格。

[离线 Node 入口](../../native/windows-sandbox-runner/src/isolated_node.rs)每次创建独立 AppContainer 身份，对临时解释器与输入授予只读权限，限制继承句柄到三根管道。启动器在恢复线程前验证容器 SID 和零网络能力，确认 Job 清空、撤销 ACL、删除配置和临时目录后才返回成功。外部网络与回环端口不直接授权给 Node。

受管文件和网络操作不要求 Windows 进程直接获得目标目录写权限、监听能力或网络 capability。数据经过单文件代理和固定目标的 GET 请求，具体上限见[工具与审批](../handbook/features/tools-and-approvals.md)。

常驻 Node HTTP 服务使用同一隔离入口，宿主通过有界管道逐次发送请求。容器不获得套接字，取消时终止整个 Job，热更新等待原进程停止后再加载入口。

诊断工作流在 dist/probe/owned 下构建候选，提前创建当前用户拥有的两级目录，满足构建器对输出父目录及其上一级的身份检查。发布工作流和资格门禁保持原约束。

Windows 托管机的[诊断构建进程](../../scripts/release/platform-build.ts)在创建文件前核对进程默认所有者，必要时仅将自身令牌的新对象默认所有者设为当前用户 SID。保留所有原候选文件、目录、重解析点和原始句柄校验。失败直接终止构建，不修改已有对象或系统策略。

项目模式在创建进程前通过管道发送有界的相对路径和字节，Rust 重新验证路径并排他创建文件。只给一次性 AppContainer 的工作副本读和执行权限，不给源项目授权。依赖同样经过原生文件所有者和链接检查，不继承开发机的包缓存。

Windows 受管 Node 与 Python 在授权及派发时都按绑定的 Shell 路径定位，程序摘要进入原授权核对。受管 Python 使用同一 AppContainer 和进程树约束。只接受可识别安装位置的 CPython，核验解释器、标准库子集与 DLL 内容，向私有目录传输有限资产。Microsoft Store 别名须指向系统程序目录下的 Python 软件基金会 x64 安装包，复制前核对原目标及同包 python.exe 的规范路径和相同摘要。固定 python._pth 和隔离参数，不传递用户环境、site-packages 或 pip。缺失时不改走普通宿主进程。

Windows Auto 在授权与实际派发时分别核对无附加参数的根目录 Node 入口。保持原始命令在授权摘要内，实际选择只读离线项目副本。Full、显式权限、其他工作目录和多命令不使用该自动转换。

诊断流程在 Shell 资产就绪后分别运行真实项目和 Auto 会话。项目验证失败仍保留 Windows 会话的独立失败证据，任何失败仍然阻止该工作流通过。项目测试输入包括当前账户拥有的 package.json。

在 Windows 只读副本上，Node 保留已核验的模块路径。框架通过 libuv 原生 realpath 打开目标，避免 JavaScript 从盘符根开始逐段查询。该适配只在无链接副本的来宾中生效，不授予宿主祖先目录访问权限。

项目传输在原有受管管道内按最大 512 KiB 写入，普通控制帧的排队上限与等待取消逻辑不变。pnpm 目录联接仅用于确定虚拟存储内的包名，按原生目录句柄读取，不在来宾创建联接或复用宿主 ACL。

Next App Router 的离线 Job 在私有 work 中新建 .next，原生 ACL 租约只给该子目录增加缓存写入和清理能力。项目副本、编译器和运行目录继续只读。Rust 独立核对平台对应的 SWC 相对路径、数量和大小，停止原进程树并撤销租约后清理副本。

AppContainer 中的框架如果因盘符祖先元数据不可见而收到 realpath 访问拒绝，只能从本来宾当前只读根逐段检查实际存在的对象。拒绝根外、设备流、尾部点和空格、符号链接及目录联接。该处理不改变令牌、ACL、宿主输入验证或任一实际打开操作。

Windows 10 22H2 x64 是最低桌面基线。Windows 11 专有优化必须提供同权限的基础路径。Node 项目在 AppContainer 启动前并行准备只读模块与解释器，二者目录互不重叠。原始解释器和副本仍分别固定并校验摘要，等待两路结束后才可启动。Python 的解释器与依赖共用目录，保持串行。失败不自动重放或切换到宿主执行。

直接工作区 ACL 传播中断后，未完成的持久记录与仍在的根授权可能并存。恢复在工作区互斥锁内先撤下本次能力 SID 的残留根授权，再以同一 SID 重新传播。两个阶段都响应取消并保留其他身份的权限。旧版快照恢复和工作区授权均结束后才记录完成。已完成且匹配的工作区不重复传播，恢复不重放业务命令。

Windows 10 基线上的项目捕获使用原生同目录批读，沿用原有 NtCreateFile 和句柄元数据查询。只在同一次调用内摊分固定父目录链的验证开销，每个文件仍以自己的原始句柄核验。普通 Files 工具、外部授权、网络与进程能力不变。

Node VFS 的 Windows 入口仅对已固定摘要的 26.15.1 x64 解释器、普通离线项目及无 SWC 的 Pages 受限服务开放。Rust 先检查解释器与模式，再传入实验标志。AppContainer、Job、断网、只读 ACL 和清理证明保持不变。Node VFS 不使用 ProjFS。MXC 不用于服务器或 Windows 10。

启动器使用 Windows 10 提供的 [CNG 预定义算法句柄](https://learn.microsoft.com/windows/win32/seccng/cng-algorithm-pseudo-handles)计算文件 SHA-256。每次从固定的文件句柄完整读到 EOF，原解释器与隔离副本独立比对，不缓存曾经通过的可执行文件身份。读取、计算或结束失败均停止。

通用项目目录索引由 Files 原生组件在当前任务的目录句柄上重新核对。旧组件完整列举，关闭失败和取消均不提交候选索引。此路径使用现有文件元数据能力，不要求启用 ProjFS 或更换 Node。

离线脚本和 macOS 使用同一静态文件选择，先核验依赖再选择管道传输范围。AppContainer 仍在每次启动时创建独立副本。未请求的静态模块可以省去传输和落盘，动态加载继续使用原受限视图。

一次性原生脚本的 timingUs 记录宿主创建、写入和关闭，Rust 初始帧、配置、ACL、运行时与依赖并行准备、进程创建、来宾运行、进程树确认、撤权、删配置与临时目录清理。guest 包含 Node 初始化和输入，hostSend 与 receive 可能重叠，prepare 包含原件和副本校验及模块接收。诊断不承载命令、路径或内容。

受限 Node 项目若为至少 128 个普通依赖文件的完整物理视图，可由 Rust 独占接管上一次已撤权的 node_modules。主机只发送当次源码、随机槽标识及清单摘要，Rust 在新目录中固定句柄并复核全树、单链接、无重解析点、内容和预算，确认后才授予新 SID。槽不匹配则重新传输。并发、原生扩展、可写编译缓存、Python 和 ZIP 不复用此目录。verifiedStoreBytes 单独统计从临时副本重新核验的字节。

已绑定的单次 Node 项目可独占复用一个单独的解释器文件。只移动到新 bin，拒绝链接和重解析，保留新镜像的写入与删除保护。当前解释器与副本分别完整计算摘要，二者并行。旧任务确认退出和撤权后才可归还。退出通知会立即唤醒正在等下一次管道轮询的监视线程，仍确认线程结束后才释放事件。

通用进程库与既有 Rust 物理资源复用路径共享 resource_handle 的单链接、重解析点和句柄固定检查。映像和资源目录的名字由受信调用方提供，旧适配器只在其边界选择原布局。仅 native-test 启用的快照对照夹具给程序目录执行权限，数据目录仅授予读，工作目录按当前请求新建。默认 Shell 使用下文两条控制台路径，停止确认、ACL 撤销和配置回收沿用原生 Runner 能力。

两个离线 AppContainer 入口共用显式最小环境。系统根、系统盘、windir 和 System32 搜索路径来自本机，用户配置和临时目录变量全部指向本次私有目录。不会复制父进程的用户目录、搜索路径或凭据。

在两代 Server 的直接 AppContainer 测试中，关闭网络能力仍允许创建回环监听套接字。禁止监听请求必须在启动前拒绝。双向连通性单独测试，不以套接字创建结果推断来宾与宿主可通信。测试不设置回环豁免。

Windows 入口共用 native/windows-sandbox-runner/src/baseline.rs 的实际构建号检查。通用库在准备资源和每次启动时都执行，低于 19045 或查询失败时停止。通用临时根和旧隔离运行根创建时即设置当前用户所有、受保护且仅当前用户可继承完全控制的 DACL。已有缓存根不能用新权限覆盖。资源句柄核对所有者，备用旧路径不放宽。

默认 Shell、独立隔离调用和通用进程库在 process::Launch 汇合。输入为授权后确定的身份、程序、命令行、工作目录、环境与三个受控句柄。受限令牌和 AppContainer 分别保留挂起启动、入 Job 与核验；已明确授权的用户进程只由原有决策选择。创建私有子项时显式指定当前用户所有者并继承受限父目录 ACL，不能以默认组所有者替代用户。

快照对照夹具在资源对象的独占生命周期内最多保留 2048 个数据文件的禁止写入和删除共享句柄，每次重新打开当前路径，核对卷和文件标识、所有者、单链接、长度及目录集合。文件不再被原句柄固定时必须完整比较。程序映像每次完整读取。仅复用资源对象，不复用原来宾 SID，仍按次授权和撤权。

Windows 各线程仅复用私有根及子项创建用的安全描述符模板，继承规则仍取自实际父目录。文件复核复用同一次打开的大小和对象身份查询。两者均未缓存来宾凭据，也未省略递归授权和撤权。

Auto 下，工作区根目录中的短前台系统程序无文件参数或需要新建文件时可使用 offline_console。只接收固定的系统控制台映像和简单字面参数，不启动解释器解析命令。系统目录由 GetSystemDirectoryW 取得，受控打开的程序保持到进程结束。AppContainer 无网络能力，Job 只容许一个进程，10 秒、双流合计 1 MiB。宿主把至多 16 个明示的普通输入文件（合计 8 MiB）映射为私有目录内的只读副本。至多一个缺失操作数可成为非空新文件（最多 8 MiB），启动前不创建占位文件。仅在允许新建时核对并按需设置挂起子进程的默认文件所有者为当前用户，不修改宿主令牌。额外文件不能交付。仅在成功退出和回收后按 Files 创建语义交付。此路径不提供工作区其他文件或自动联网，故不代替需完整目录语义的进程。准备失败、未知结果和取消均不重放。

提交 `15b1cc516` 的[两台 Server 目录回归](https://github.com/ferqx/kite-code/actions/runs/51607891386)在启用网络防护的容器中各列出 12,103 个条目，读取 3 个文件共 2,097,195 字节。仅根与程序有两个原对象授权，固定保留四个资源句柄。外部在路由读取后新增的嵌套中文文件可读，同名替换、硬链接、未选项及写入均被拒绝。取消及正常退出后控制目录与视图均清空，源目录与抽样文件权限字节不变。两种方言的独立 Service 控制台回归每台各 10 条，合计 40 条正常退出并确认清理，无额外 CLI 卡。四条动态目录调用各提供两个文件、36 字节。此处的 Git Shell 方言回归含兼容夹具，完整安装与非提升用户权限由上方独立套件验证。两台均通过诊断和临时服务清理，工作流只在独立的正式资格检查返回 `default_effectful_platform_not_qualified`。

[动态目录视图](../../native/process-sandbox/src/projection.rs)用于从工作区根显式启动本地控制台程序、参数含目录且没有显式 DLL 或公网代理的调用。只对临时视图授予继承读取权限。私有 cwd 保持相对参数不变。访问时固定各层父目录，拒绝敏感项、硬链接、跨目录别名、重解析点和非当前用户对象。每次枚举保留有序分页结果，后续可见新增项，首次观察后同名替换不提供内容。只在读取时传送文件内容并记录数量与字节。停止后清除占位符、撤权并删除视图。缺少系统组件时在启动前采用下述固定集合。派发失败或结果未知不会更换后端重跑。

original_console 支持两种只读范围。在一级工作子目录运行显式本地程序时，仅提供该目录的普通文件，禁止子进程。从工作区根目录显式启动本地程序时，根目录只准遍历和读取属性，另提供参数指定的现有普通文件及选定目录树内的普通文件。显式目录由 Rust 逐层核验，不读取数据正文。选择目录后最多核验 16 层，每次 ACL 租约最多覆盖 12000 个对象。授权与核验共用同一个句柄，不再次按路径打开。授予和撤销分别按写前、写后两份安全描述符核对 SID 与继承状态。已有同 SID 授权时拒绝派发，回滚只处理本次尝试写入的对象。中间目录的只读固定句柄另计。拒绝隐藏或敏感项、重解析点、硬链接和非当前用户所有的资源。撤销账本复核同一根及完全相同的对象集合，兼容旧宿主的遍历顺序。程序和参数可用最多 16 段的工作区相对路径。只固定中间目录句柄，不枚举同级文件或给中间目录增加 ACL。不会列举整个项目。根目录方式允许同一个断网 Job 内最多 16 个进程，沿用 10 秒与双流合计 1 MiB 上限。单层工作子目录方式仍限 128 个普通文件。拒绝保护项、链接、敏感文件、目录替换和所有者不符。只核对该层条目和程序映像，不读取数据正文或复制文件。当前用户持有的文件和目录按固定句柄为单次 AppContainer SID 增加不继承的只读权限，程序额外获执行权限。以原目录为 cwd，任何写入都未获授权。授权前在控制目录同步记录随机身份和对象集合摘要。摘要使用定长卷号和文件标识，根始终在首位，其他成员排序后计算。旧账本读取后按同样规则核对。中断后同目录下次运行先核验对象、删除旧授权并复查；集合变化无法确认时拒绝启动。按现有工作区互斥锁串行，不重新执行旧命令。此路径仍持有有界文件句柄，不能用于任意大树。

对需要私有新文件的调用，系统程序可能查询卷根目录。仅为该私有目录申请不替换既有设备、不跨重启的临时盘符，核验映射前后文件身份。名称在当前用户登录会话可见，目录访问仍受原 ACL 限制。拒绝系统服务身份、非本地卷、缺少对象管理器入口或没有空闲盘符的环境。不能向系统盘根目录授权。

临时对象采用 DOS 替代路径形式。仅当前用户及本次 AppContainer 可查询映射，容器没有改变设备名称的权限。系统程序仍从原系统目录固定打开，映射不改变命令行。

私有卷根目录仅可读。输入及新建文件使用单独的工作子目录，启动前同时核对卷根与子目录身份，进程树停止后按相反顺序撤权。

只读授权和撤销均回读 DACL 保护位和自动继承位。原描述符有自动继承位时同时提交继承请求位。根目录可能已有持久授权，按本次 Job 前后的所有者和 DACL 描述符逐字节核对。独立私有目录仍须只有当前用户的原始权限，不能只看任务 SID 是否消失。

原根目录子进程测试沿用 Job 已持有的标准流。AppContainer 内尝试另开 NUL 作为子进程标准输入在 Server 2022 返回 Win32 5。需要这类设备的程序仍可能失败，宿主不改设备权限或自动重放。

系统控制台程序的已有普通文件和以斜杠结尾的显式目录参数共用原目录只读租约。目录要求宿主与 Rust 同时核对参数，以原样参数启动。宿主固定 System32 映像、验证摘要，保持单进程、断网及原 Job 上限。显式工作区程序从根目录运行时，参数直接点名的本地 DLL 可作为执行依赖。宿主绑定其路径及摘要，累计最多 32 MiB，Rust 在持有原文件句柄时复核 PE 模块属性和摘要。只读目录授权不沿目录传播执行权限。系统程序不接收这类额外模块授权。未使用语言或框架识别规则。

[一次性 Runner 验证](https://github.com/ferqx/kite-code/actions/runs/51493951142)显示，继承式目录授权还影响后续创建的对象和指向树外文件的硬链接。真实工作区仅按核验过的对象临时授权。诊断中的 directoryEntries 记录选定目录下的枚举项，inspectedEntries 只计文件，leasedObjects 计授权对象，resourceHandles 计启动时在资源层保留的句柄，不含进程及标准流句柄。

断网容器内同一个 Job 可使用父子进程回环通信，不授予与宿主或其他 Job 的连接。受管服务仍走既有路径。普通程序没有 WFP 权限，Kite 不自动更改系统防火墙或回环豁免。[临时双端口验证](https://github.com/ferqx/kite-code/actions/runs/51514003586)仅说明受控宿主端点与容器内部服务可共存。不同 Job 不得为互联复用同一容器身份，以免合并文件授权。

## 公网代理通道

在工作区根目录显式启动本地只读控制台程序时，Auto 的 public 申请必须经 Job 审批。宿主绑定程序与 Runner 摘要。此范围只给工作区内的程序映像授权，参数不推导任何数据文件或目录权限，派发时重新核授权交集。其他不能表达的窄范围不能自动改成 internet。默认离线路径不创建通道。

[原生通道](../../native/process-sandbox/src/tunnel.rs)从本次 Job 的已验证 Runner 私有副本启动，使用同一 Job 和同一离线 AppContainer 启动非提权管道进程。它在容器内的随机回环端口接收连接，通过[分流管道](../../native/windows-sandbox-runner/src/proxy_channel.rs)传输字节。每个通道独立连接同一已核代理，并发上限 16，累计上限 128。宿主只连接当前授权 Job 持有的[认证代理](../../packages/agent/src/execution-runtime/network-broker.ts)，由代理核对目标、DNS 全集和公网 443 端口。没有入站宿主代理授权、持久回环豁免或跨任务文件身份共享。启动失败、取消和任务结束均沿原 Job 树终止与清理，不自动改走原装进程。仅对已认证的 Windows 公网 CONNECT，系统结果全部属于已识别 Fake-IP 时，复用[固定 HTTPS 解析器](../../packages/agent/src/tools/web-fetch/network.ts)向 Cloudflare 复核域名。原始虚拟地址不能直接连接，混合地址、私网、无有效结果或超时均拒绝。检查全部最终地址并固定其中一个数值地址，系统查询与复核共用五秒期限，断开、取消或超时时立即停止等待，丢弃迟到的结果。多连接传输的验证不能替代包管理器和开发服务实测。

## 可选网络防护服务

[安装入口](../../native/windows-sandbox-runner/src/guard_setup.rs)仅接受固定动作。桌面端由 Main 提供当前运行时根目录，[运行器加载](../../packages/agent/src/jobs/windows-shell.ts)按固定相对路径校验清单、系统基线、运行器和兼容 DLL 的摘要，安装与卸载时再校验对应的授权程序。渲染端不能传入路径。[运行时选择](../../native/windows-sandbox-runner/src/network_guard.rs)在 Service 启动时读取用户主配置的 `sandbox.enabled`。开发版与正式版使用同一个开关。手动编辑文件只在客户端重启后生效。客户端内启用成功后，当前配对 Service 在保存开关、核实文件值并取得有效租约后立即激活。其他进程不跟随切换。字段缺失时只读兼容旧注册表选择，不再写注册表。显式关闭、文件损坏或类型不合法都不能激活 Auto。桌面工作区启动时只对未选择的用户主动尝试启用一次。启动、权限菜单重试和交互终端启用都先验证服务租约。服务可用时由桌面配对 Service 或 CLI [保存用户选择](../../packages/agent/src/config/windows-sandbox.ts)，需要安装或修复时直接请求 Windows UAC，成功后复核租约。取消后立即清除当前进程的启用选择和租约并记录已关闭，可从权限菜单重试。交互终端显式卸载共享服务时直接请求 Windows 提权，不显示 Kite 确认框。取消卸载不改写用户开关，卸载成功后才将开关写为关闭。

卸载先停止服务，独占打开固定目录中的服务文件，再删除服务登记并按句柄移除文件。文件仍被占用时保留登记供重试。若登记已不存在，安装只自动清理与当前安装程序长度和 SHA-256 均相同的单链接普通文件，拒绝重解析点、硬链接、只读文件和内容不一致的文件。重建时新文件继承受保护目录的权限。

[Shell 派发](../../packages/agent/src/permissions/shell.ts)将原生模块的沙箱选择绑定到命令摘要和审核键。无法读取或解析用户配置时停止普通 Shell 派发，不按关闭沙箱处理。关闭沙箱时，[执行后端](../../packages/agent/src/execution-runtime/backends.ts)在授权完成后为普通 PowerShell 使用当前用户令牌与 Job Object，实际文件及联网能力不限于审批声明。启用时按授权范围传给 Runner，联网批准使用 allow_all，不追加离线代理。服务失效时拒绝受限派发，不能自动切换宿主。专用受管操作仍使用各自的执行边界，原装 Git Bash 和 Full 沿用原授权。安装目标是系统 Program Files 中独占新建的 KiteSandboxGuard.exe，服务以 LocalSystem 运行，SCM 记录固定参数。状态读取要求匹配服务 PID 且取得真实 WFP 租约。旧 managed-network 状态不参与判断。

[服务端](../../native/windows-sandbox-runner/src/guard_service.rs)拒绝远程管道，普通客户端只有读取权。服务生成随机身份并给对应离线 AppContainer 的 IPv4 和 IPv6 连接与接收添加非回环阻断，管道关闭后释放动态 WFP 会话。每个原生控制台 Job 独立持有[租约](../../native/windows-sandbox-runner/src/network_guard.rs)。服务停止时运行中的基础隔离仍独立生效，新控制台请求缺少租约会停止，服务不添加回环豁免，不接受命令、文件、端口或外部 SID。此路径没有开放通用出网或跨身份开发服务访问。服务选择不替代操作授权。

服务健康检查独占一个未执行程序的随机身份。每次权限判断重新核对当前用户选择、SCM 中的进程和管道存活，服务代际变化后重新取证。实际控制台另取独立身份，不能复用健康检查或其他 Job 的文件租约。管道繁忙只在业务进程启动前有限等待，不重试业务命令。启动前、运行时每约 100 毫秒及交付退出结果前核对个人选择、SCM 和本次管道。租约丢失时终止 Job 树并撤权，不切换身份。确认清理后报告 network_lease_lost，清理未知时保留未知状态。
