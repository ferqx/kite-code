# Ordinary Shell Tools

Auto 优先匹配可核实的工作区查询，macOS 的受支持离线脚本和文本重定向可自动进入项目副本。实际可用的副本、写回与联网条件见 [Job 边界](../jobs/README.md)。选择更宽的执行范围或更改命令必须重新核对授权。

当前 Auto 由宿主在 Job 启动前复核范围。已验证只读、macOS 受限草稿和[受控发布](documents/README.md)可以直接执行。[危险命令](../permissions/shell-hazards.ts)由原 Auto Job 做一次任务授权判断，其他需要批准的进程由用户确认。旧模型审核只用于解释历史记录。

模型侧使用 `exec_command(cmd,workdir?,background?,description?)`、`poll_command(session_id,wait_ms?,max_output_tokens?)` 和 `terminate_session(session_id)`。每次启动创建原受管 Job，返回会话内整数 ID、当前状态及已留存输出。前台默认最多等待 120 秒，宿主分段等待，每段至多 30 秒，中间不请求模型。持续服务和需要并行工作的命令用 `background:true`，最多等待 1 秒。首次等待扣除原授权等待，受所属 Run 期限约束。等待到期返回同一会话。启动不接受等待与输出预算参数，续读时可指定。原受管命令为非交互，stdin 由宿主关闭。可选 `description` 随原调用保留，桌面会话工具行显示原命令摘要。

[命令拒绝回执](../shell-result-presentation.ts)同时核对原 Job 的终态、未派发记录和未尝试启动的证据。只有原 Job 有已回答的拒绝决定时，才向模型说明用户拒绝。自动拒绝沿用审核原因和替代措施。整数会话把说明放在 `guidance`，保留原错误码、输出和持久回执。见[实际模型请求与存储回归](../../test/isolated/execution/shell-public-feedback.test.ts)。

[运行时恢复](../execution-runtime/policy.ts)沿用同一个整数会话和输出位置。轮询可以先读到首次报错，只有终态表示整个任务已结束。[终态回执](../shell-result-presentation.ts)和[后台完成通知](../runtime/shell-completion.ts)说明首次退出、是否已启动第二次进程、实际范围及失败后的处理。恢复被拒时保留首次执行事实，不能声称命令从未运行。轮询本身不启动进程。

当前模型历史中已有经核验的成功启动回执，且整数会话已结束、输出已读完时，省略同一 Job 的自动完成通知。显式引用、未读完的输出和缺少原回执的完成通知仍保留。原执行记录不变。

[模型呈现](../shell-result-presentation.ts)只在核实原数字回执、任务结束且无截断或后续分页时折叠长段连续相同的完整行。`repeated_output_lines` 记录折叠后从 1 开始的行号和包含保留行在内的总次数。换行格式、最后的未完成行、原始存储和续读游标不变。

Windows 命令查找未命中时，`exec_command` 和 `poll_command` 在核实原 Job 的成功或失败终态和最后一页输出后，将[候选路径及来源](../jobs/windows-command-lookup.ts)放入模型回执的 `guidance`。脚本自行处理未命中时也保留原退出码。未派发、记录不匹配、尚在运行或仍需翻页时不附加候选。见[启动和轮询回归](../../test/isolated/tools/shell/model-presentation.test.ts)。

新模型不填写 `key` 或 `cancellation`。内部 key 从已持久化的 Tool execution ID 无损派生为 `sh_` 短句柄，当前 UUID 对应26字符，不建别名表或旧摘要读取分支；同一逻辑 Tool 重入仍走原 `operations.ensure`，新 Tool 即使命令相同也有独立 Job。旧接口返回的 `shell_id` 用于原操作的读取、等待和停止；`execution_id` 是原启动 Tool 的执行记录 ID，用于查询执行证据或引用计划进度，后台受理不因此证明执行成功。当前模型续读已受理命令时使用同一 `session_id` 调用 `poll_command`；即使首次选择后台不符合任务要求，也不能为了改成前台再执行原命令。整数会话通过 `session_id` 关联续读和原 Job。旧句柄的 read/wait/stop 回执仍显示原启动 Tool 的 `execution_id`。模型呈现先核原 owner、引用和身份，不改写 stdout／stderr。结果未知时先核原执行，不能通过新调用找回结果。普通模型前后台均使用 attached 取消关系，原父 Command 取消传播保持。旧 `shell.launch` 内部注册、显式 key、nested permissions、timeoutMs 和 detached 契约保留，新模型目录隐藏这些旧参数；历史模型参数的投影使用原封存 descriptor，不按今日目录重写。恢复仍核原配置与执行来源，不为兼容重新派发未知效果。

`workdir` 只改变本次命令的真实工作目录，省略使用固定 Session cwd。相对值以该 cwd 解析；目录必须真实存在。派发前无法确认工作目录可用时，模型收到检查路径、目录类型和可访问性的说明，只有目标确实是会话默认目录时才可省略 `workdir`。本次命令未启动，宿主不会替换目录重试。[服务回归](../../../../apps/service/test/isolated/shell-configuration.permissions.cases.ts)核对原拒因、零派发和下一模型反馈。风险材料、目录身份、命令语义指纹、父 Tool→Job 证明及最终原生执行均绑定该目录；后续调用和 Files 路径不会因此改变。每个动态目录 Job 的 handle 仍交回创建它的原执行器观察、停止和释放。 会话命令 grant 绑定解析后的目录路径与设备/inode 身份；Tool→Job 父授权继承还比较包含目录身份的语义 review key；Job 启动前将当前身份对应的命令摘要与最终 Store 授权快照逐叶核对，已变化则拒绝启动。此核对不持有 OS 目录句柄，不保证最后一次核对到原生进程打开 cwd 之间的原子性。

整数会话启动回执中的 `execution_id` 与原 Tool ID 相同，自动完成通知和旧句柄的模型反馈使用无损短表示。计划进度与执行证据入口接受两种表示。原 Store 回执仍保存原 ID；不做前缀搜索、近似纠错或选择最近调用，也不改变 Shell 身份与派发次数。

[共享系统提示](../model-context.ts)保留 Shell 使用指导，包括 PowerShell 下给 `rg` 传目录、用 `-g` 筛选文件。当前平台、解释器和随包 `rg` 版本由[动态环境](../working-environment.ts)提供。普通 Shell 的 [输出采集](shell-output.ts) 共用 Store 的 1 MiB JSON／记录预算，在运行中发布稳定前缀，随后有界保留最近输出，在原终态前按顺序发布省略量和尾部。标准输出和错误输出共用预算；两个流的省略字节分别保存。Git 工作树的受信 worker 继续使用完整帧读取。Store 和旧记录合同见 [Jobs owner](../jobs/README.md)。

文件生成命令使用 `workdir: "$KITE_SCRATCH_DIR"`，授权、风险审核与派发都解析同一会话与工作区的真实路径及身份。此值只作整体匹配，不展开任意变量。未设置时保留项目默认目录。

[系统提示](../working-environment.ts)要求优先使用标准输入，跨调用的脚本、预览和草稿使用[受管临时目录](../jobs/README.md#跨调用临时目录)。没有该变量时在单次调用内使用独立临时目录。续编默认优先读取原工作区的已保存文件，[发布助手](documents/README.md#跨轮工作副本)在写入前复核来源。新成品用 `publish` 在同一调用保存并交付，保持原 Shell 审批。交付已保存成品时，随包文档 helper 的 `stage` 将已保存的文件复制到当前 Job 的 `KITE_OUTPUT_DIR`，并通过标准输出向模型提供实际绝对路径和可直接用于 Markdown 的路径。随后的模型请求沿现有工具结果读取回执，归档沿原 Job 终态独立执行。 [交付命令](documents/README.md#成品路径与交付)

宿主把实际选中的方言、已核验版本、可用的 Windows 用户区域和 UTF-8 解码信息交给共享系统提示。PowerShell 的版本来自本次安装发现，Desktop／Core 指引依据真实 edition 或安装布局。工具概述说明 Job 生命周期、原句柄的用法、有界等待及具体权限申请。诊断指引优先采用退出状态和结构化输出。任务指定语言或区域时，使用实际程序提供的选项。 [Windows Job 运行环境](../jobs/README.md#默认-windows-git-bash)

Windows 工具说明要求在同一个 Shell 中解析路径并执行删除或移动。递归删除或移动前，模型核对解析后的绝对目标是否位于工作区或用户明确授权的目录。PowerShell 通过原生 cmdlet 的 `-LiteralPath` 接收路径。用 `Start-Process` 启动后台辅助程序时使用 `-WindowStyle Hidden`，用户明确要求可见交互窗口时按请求执行。

原 Windows Job 的已结算查找失败回执可携带命令名与候选路径。模型展示核对原 Job 和终态身份后，提供候选绝对路径、来源及单独核验可执行文件和运行时的提示。原命令退出码、双流内容和授权证据继续归该次执行回执。依赖本地进程状态的工作先选定磁盘保存点，同次调用完成修改、保存和关闭，后续调用从磁盘重新打开核对。 [模型结果回归](../../test/isolated/tools/shell/model-presentation.test.ts)

受限 Windows PowerShell 优先使用单进程模式。双向管道或辅助进程失败后先检查进程清理与已保存效果，不能自动改用完整权限重跑。

原命令及其子进程结束后，打开的编辑会话和仅在进程内的未保存状态不能留给后续 `shell_execute`。后续调用重新打开已保存的工作区文件，每组编辑、保存和关闭在同一个仍运行的命令内完成。模型反馈只有核对原操作的准确终态且 `cleanupConfirmed`、`processTreeStopped` 均为 true 时，才说明进程作用域已结束、从落盘文件继续；不根据进程峰值或外层 Runner 的终止请求猜测有多少驻留进程。反馈由现有呈现层追加，原回执、输出与审批决定保持。[原 Loop 回归](../../test/isolated/tools/shell/unified-entry.test.ts)覆盖确认与未确认清理、后续模型输入、一次派发和原始结果不变。

`shell_execute` 和 `shell_read` 接受可选 `max_output_tokens`。默认 10,000，按每 token 4 个 UTF-8 字节估算，并与原 Run 中冻结的模型输入容量取小。工具在写入前形成输出段，写到 `content` 后由原 Run 的模型和桌面复用。后续模型请求的容量更小时，在构建该次请求时进一步限制历史 Shell 输出，保存的输出段仍供桌面读取。前台沿原 Job 的固定水位读取各页，和 `shell_read` 共用[输出投影](../../../trajectory/src/shell-output-preview.ts)。投影按记录顺序直接拼接两路内容块，保留原始换行。模型反馈用空行分隔状态与输出，退出码来自原 Job 的结果。轨迹证据沿已验证的 `outputFormat` 显示保存的输出段。输出中的缺口说明计入输出预算。新保存回执另存 `outputGaps` 的流与缺失字节数（未知为 `null`），再次缩小模型预算时依据这些结构化事实保留提示，不从正文猜测缺口。新回执的 `details` 保留退出状态、原 Shell 引用、游标和省略量等事实，不再复制原 stdout／stderr 或整页输出。旧回执仍按原参数和读取端的模型预算计算预览。接下来的 `shell_read` 通过原 Job 的有界输出记录续读。用同一输入游标减小 `limit` 可重新读取该页，无需重启命令。验证见 [Shell 回归](../../test/isolated/tools/shell/unified-entry.test.ts)。

`shell_read({shell_id,cursor?,limit?})` 的 cursor 绑定原 Job 和流位置；`caught_up` 只表示读到当前水位，`terminal` 才表示原执行终态，暂时无输出不表示完成。`shell_stop({shell_id})` 由宿主按原取消 Tool 稳定派生 command 身份，结果同时保原启动 `execution_id` 和独立 `cancellation_execution_id`；请求取消不冒充进程已停止，也不重放命令。`shell_wait({shell_id,wait_ms?})` 仅观察，期限到达不取消业务。

用户停止原轮次时，已提交的附着 Shell 不以观察者的取消信号代替命令结果。模型数字会话和内部前台路径都只读核对原 Job 的持久回执；已确认停止才结算为取消，抢先结束保留真实结果，无法核实保持未确认。已经保存的输出仍属于原命令，不重新派发、重复请求取消或唤醒原模型。[回归](../../test/isolated/tools/shell/unified-entry.test.ts)

[模型目录](shell.ts)的 `poll_command` 从已交付回执取得 `{afterSeq, offset}`。省略 `wait_ms` 时由[执行运行时](../execution-runtime/observation.ts)持续等待，显式设置时只等指定的 0 至 30000 毫秒。零等待或前页已有 `has_more:true` 时立即读取。[扩展宿主](../extensions/host/action.ts)按原 Job 等待终态，期间合并普通输出。同一回执可按初始输出水位跨存储页读取，保留模型预算和字符偏移。受管预览首次发布地址时返回，已交付地址后的默认续读直接读取快照。后台命令仍在运行且首次回执含标准错误时，模型会收到诊断尚未结算的提醒。普通后台进程等待期间查到属于该 Job 的 TCP 监听时，返回 `listeners` 中的地址和端口，终态仍以 `terminal` 为准。补充输入和 Run 期限可结束等待，取消信号中断观察。事件只用于唤醒，实际状态与输出从 Store 重读。`has_more` 标记当前水位还有未交付内容，`terminal` 标记原 Job 结算。历史字符串续读沿其原分页契约，停止请求继续由 `terminate_session` 和准确的停止证明负责。 内置只读续读已派发后若被原 Tool/Run 的持久取消打断，只结算该次观察为取消，不推进已交付游标，不把观察取消当作原命令已停止。同名替代定义、其他错误和可能产生未知副作用的执行不适用。

首次回执若已核实成功且全部保留输出已经返回，[模型呈现](../shell-result-presentation.ts)在 JSON 回执副本中明确提示继续任务。数字续读返回空页且原观察为运行中时，提示复用已经返回的就绪信息。数字续读在呈现前核对原启动回执的会话号与 Job 引用。已派发的 Windows Job 确认失败时，模型反馈使用原引用中的实际文件和网络范围。受限工作区的扩权提示以原进程清理已确认、诊断支持以及检查已保存效果为前提。持久回执保存原输出、退出码、状态和续读位置。 [当前入口回归](../../test/isolated/tools/shell/unified-entry.test.ts) · [模型结果回归](../../test/isolated/tools/shell/model-presentation.test.ts)

2026-12-10，Windows x64、`d0ec16db6` 加工作树、Electron 44.3.0 与受控本地模型。改动前的 [续读回归](../../test/isolated/tools/shell/unified-entry.test.ts)确认 URL 已在 SQLite 保存，运行中的 Job 仍使 30 秒续读在 5 秒验证窗口内无法结算。改动后的隔离桌面实窗中，原审批逐条批准受限 PowerShell 管道探针和完整文件范围的本地 HTTP 服务。管道探针的原 `uv_spawn`／`EPERM` 与退出码 1 保留，模型收到实际范围和条件化的下一步。服务两次 `wait_ms:30000` 分别在触发就绪输出和增量日志后约 332 ms、224 ms 将输出交给本地模型，原 Job 均仍在运行。Chrome 读取就绪 URL 并得到 HTTP 200。中间一次空续读保持原游标，随后只交付新日志。原停止回执确认取消、进程树清理及端口关闭。SQLite 保留两段不重复的原输出，冷重开只显示一条最终回复且模型调用增量为零。本机取证使用当前 Service 源码和隔离数据。

内部和原历史前台调用保留 `execution_timeout_ms`，范围 1 至 3600000 毫秒，省略时前台路径沿原 Job 的终态结算。当前模型投影隐藏执行期限字段，公开已有的 `background` 布尔值。内部校验拒绝同时使用 `background:true` 和前台期限，零 Job 派发。内部 `shell_wait` 使用 0 至 30000 毫秒的观察期限，默认 30000 毫秒。 [前台内部路径](shell-foreground.ts)

使用 `background:true` 和完整命令 `kite preview dist` 在本机预览静态构建结果，可选 `--port 1024..65535`。不接受 detached、额外路径、其他工作目录和命令拼接。该命令是 Kite 工具内的受管操作，不能交给系统 Shell 解释。使用原 session_id 续读或终止。dev 服务使用 kite dev dist。离线脚本使用 kite run task.js 和可选的文件操作数及排他新建重定向。旧 network 的 preview 和 localhost 只在解码时接受。

[特殊需求](../shell-access.ts)经[统一解析](../shell-input.ts)进入 Job。模型默认只传 cmd，宿主解析文件目标。[执行运行时](../execution-runtime/network-scope.ts)按受管 URL 或命令解析结果推导网络需求。两个平台的受管入口均支持单次公网或本机 GET、精确文件代理和回环服务。新模型调用传入 access、filesystem、network 或 permissions 会在派发前失败。宿主内部的执行范围和历史记录独立保留。

对内建 Shell 的普通命令，若确认用户在启动前拒绝，且未尝试派发，下一轮模型仍收到“未执行、不得重试或绕过”；若本次明确申请了范围，反馈同时列出申请的文件与网络范围，不重复命令或路径。这里记录的是请求，不是进程实际权限或重试许可。

内部调用的[显式执行期限](../../test/isolated/tools/shell/foreground.test.ts)从原 Job 进入派发或运行后计算。即使宿主支持续读，配置期限的调用仍在到期时取消原进程并等待停止凭证。模型续读的 `wait_ms` 只控制本次观察时长，时间到后原 Job 继续。模型投影将 `wait_ms` 转为内部和持久调用使用的 `yield_time_ms`。已封存的模型请求与调用历史按原字段呈现。用户取消、后台清理和实际停止证明沿原执行路径。

Windows x64 源码运行使用本机登录的 `gpt-6-luna`（思考强度中）验证模型收到的工具声明及实际启动和续读。合成长任务使用 `background:true`，同轮短检索省略后台标记。使用 10000ms 等待的另一条短检索在首次回执后沿原会话续读一次并成功，Job 只派发一次。省略参数时的两个默认值及显式零等待由 [Shell 定向回归](../../test/isolated/tools/shell/shell.test.ts) 单独验证。

原装 Windows Git Bash 使用当前用户的文件和网络能力。不能提供强制隔离时不发布细粒度参数。已确认结束的受限命令优先核对失败原因与已保存结果。旧 detached 调用不能转为原装用户进程。

首次正数等待以原 Job 的初次授权结算时间和等待起点中较晚者计时，资源排队计入等待。原 Run 截止时间及取消始终有效，零等待快照和后续轮询不延长。

新默认 Auto 的调用事实和直接脚本读取复用[权限 owner](../permissions/README.md)的 Shell 领域实现；[Shell 行为工厂](shell-approval.ts)随准确执行定义提供审核材料、指引、风险输出解释和同命令候选，再由可信宿主登记。材料保完整命令与执行事实，模型 description 不成为风险依据。Shell owner 综合风险、授权和范围生成决定。只有授权充分、范围匹配且不存在关键不确定性的非严重风险调用才能批准。其余拒绝并说明原因及建议，不由审核模型转人工。独立的宿主强制确认保持。核心和 SQLite 不重新解析领域风险文本。显式自定义 checker 不被替换为该风险解释器。

macOS 正式宿主的请求批准模式将默认人工审批保留在父 Tool：批准只结算这条实际命令，且准确绑定的附着 Job 才可消费父批准。Job 仍独立核验现行权限和原批准证据，并在原派发事务复核。仅此次不留后续授权；已保存的后续范围保留父 Tool 完整命令摘要（含原期限与执行方式），不把 Job 不含的父参数从授权中去掉。未核实的父子关系或独立审批策略按原规则处理。 [macOS Service 端到端回归](../../../../apps/service/test/isolated/shell-configuration.test.ts)覆盖一次批准不重复确认、同会话复用及参数变化后的独立审批。

`exec_command` 与后台启动均不接收 `gui`。旧调用按参数错误返回，不创建 Job、不申请桌面会话许可。普通 macOS Job 的失败呈现从已核实原引用读取执行范围，保留原退出码和输出。无网络范围会阻止本机 TCP 连接与监听，范围证据帮助模型解释 Bun 等程序的绑定失败。 [授权边界](../../../../docs/active/authorization.md) · [Jobs owner](../jobs/README.md#默认-macos-宿主-shell)

同命令 scope 原样包装现有完整可信 commandDigest，不引入 trim、前缀、别名或脚本等价。同命令人工授权在当前策略允许时复用。Auto 仍要求实际模型批准或已有符合当前调用的模型审核依据。固定危险拒绝和当前权限继续核验。Shell owner 比对真实父定义、命令与规范化范围后构造自身 Job 的 parentProof，并绑定原父 Execution/inputDigest。Tool 的执行期限与 cancellation 保留原完整调用和 ensure 来源。默认风险审核超时结束本次调用，原 Tool 无派发和后续 Job。启动前材料复核只消费已接受的 materialReviewed 事实。

电脑操作首次请求由用户确认。Windows 按工具 app 和随包程序摘要、macOS 按内部动作 gui 和核验后的应用身份分别绑定会话许可。同一应用的视觉操作和普通操作共用许可，目标、窗口、图像和派发条件仍逐次校验。该许可不能用于普通 Shell。

Windows x64 桌面宿主注册[专用工具](windows-computer.ts)，与 macOS 共用 `computer_execute` 的调用名和应用脚本字段。可等待指定窗口出现文本，超时不重复此前动作。配对 Main 提供本地预览，显式 `visual:true` 才允许[视觉调用](windows-computer-vision.ts)返回窗口图片或消费单次操作引用。系统宿主托管的应用窗口仅提供画面，禁止把输入发送给宿主进程。工具逐步复核开关和程序身份，以固定参数直接运行随包程序，文本经标准输入传入。脚本不能选择可执行文件，不能跨调用使用控件引用。按引用操作可同时传入窗口与状态，两者必须一起匹配最近的快照。请求系统浏览器时，[Windows 浏览器解析](windows-browser.ts)按 HTTP(S) 关联查询默认可执行文件。只接受支持的浏览器和无凭据 HTTP(S) URL，使用固定新窗口参数，脚本无法传入启动参数。新窗口回执不代表页面加载成功。计算器通过[固定应用 ID](windows-calculator.ts)启动，窗口按进程名查找。折叠控件在派发前选择专用后台展开程序，不能在拒绝后更换机制。原生错误按[允许字段](windows-computer-error.ts)保留错误码、原因、涉及的机制与投递状态，过滤输入、标题、路径和原生操作建议。取消、失败或结果未知时不重放。见[适配器测试](../../test/isolated/tools/windows-computer.test.ts)。

macOS GUI 宿主可以额外注册[计算机控制工具](computer.ts)。`computer.execute` 在独立的隔离进程内运行 JavaScript，每次调用接受 `app`、`code` 和可选的展示说明 `description`，脚本通过 `computer` 访问目标应用。每个动作经受限解析后提交一个附着的 `shell.command`，等待原任务终态并读取完整 JSON 回执。内部文本参数用 JSON 字符串传递，解析后须与调用输入一致。宿主仅依据原生任务回执记录动作，带正文保存时核对文件、编辑器内容、UTF-8 字节数与磁盘验证标记，脚本返回值只作为脚本结果。授权等待不占用脚本执行时间。失败、取消或结果未知时停止，脚本不恢复或重放。代码和日志沿用[执行器](browser/executor/index.ts)的字节与时间上限，每次最多 32 个动作。

`createShellExtension({job})` is a pure factory containing five ordinary Tools and one trusted `shell.command` Job. `shell.execute` 的前后台及内部旧 `shell.launch` 共用普通 `operations.ensure` 和不可变 own-record OperationRef，不嵌套调用另一个 Tool。 Only the registered Job's `start` may start a process. Import/factory/read/wait never create another manager or restart a cold reference. JSON input contains no cwd, environment, executable or guardian authority.

`shell.read` reads the exact own-record ref through generic scoped `operations.readOutput`; pages have fixed 64-bit output cursors/high water and preserve explicit gaps. `shell.wait` timeout leaves the original Job alive. `shell.stop` saves only a cancel-request receipt and the current durable execution fact; it cannot synthesize stopped from acceptance, leader exit or EOF. Actual supervisor `ended`/`unknown` qualification remains in the Job leaf. Original Command retry is an original operation; a new parent execution cannot rebind the same operation key.

Service 显式装配 macOS host Shell，当前 Desktop 由同一 Electron 的 Node 模式启动固定 guardian。最终权限、固定 Seatbelt 与独占 launchd coalition 覆盖允许 fork／setsid／orphan 的本次子树。原 Job 终态还须完成准确原根 reap、注册清理和 broker 实际 exit/close；完整当前边界及有限历史 evidence 归 [Jobs owner](../jobs/README.md#默认-macos-宿主-shell)。普通 POSIX 工厂的 groupStopped 继续只证明原组，固定 confined 工厂继续 deny-fork。Linux／Windows 当前运行资格按重构计划延后，不从 macOS 结果推定。[Shell 工具测试](../../test/isolated/tools/shell/README.md)分别证明工厂语义与真实 Runtime/SQLite 的引用失败；实际 SDK／guardian 装配证据归 Service 的 `shell-configuration.test.ts`。

模型会话 ID 映射到唯一原 Job。找不到当前会话记录时返回可纠正的 `shell_reference_not_found`。续读从模型输入中已有的最近同 Job 输出位置继续，按输出上限分页并明确 `has_more` 与 `terminal`。保留区段丢失用原输出间隔提示。记录无法核实或停止效果未知时保留相应状态。

数字会话号续读从封存的模型请求倒序核对已派发的同会话回执。找到当前 Shell 的最新匹配回执即使用其原输出位置。没有匹配时沿原路径从头读取。 [原 Loop／SQLite 回归](../../test/isolated/tools/shell/unified-entry.test.ts)核对已有输出不重复，同时把续读读取的 16 条更早且无关的工具回执降为 0 条。

等待原 Shell 终态期间，输出通知和无关操作的通知只推进观察游标。原 Job、原申请或会话生命周期变化触发持久状态重读，观察期限到达或通知游标失效时也会重读。 [真实 Loop／SQLite 回归](../../test/isolated/tools/shell/reference-runtime.test.ts)在同一活动 Job 持续写入 12 条输出时，把重复核对同一 Shell 引用的读取从 12 次降为 0 次，原终态和全部输出仍一次交付。

每次新执行由原 Tool 身份绑定内部 key，并用会话记录登记整数 ID。停止意图由宿主派生、提交给原 Job，并返回观测到的状态。未达终态时继续轮询同一会话。旧记录在历史中按其原标识查询。

`git_worktree` 由同一个 `builtin.shell` Extension 的 `git.worktree@1` 提供，模型仅公开 `create/exit`，内部保留旧版本动作及恢复；选中它也装配内部 `shell.command@1`，不会连带开放模型 Shell。实际算法、冻结意图、原 ref 恢复和删除保护见 [Worktree owner](git-worktree/README.md)。普通 Shell 的参数、版本、前后台和取消契约保持。

可信 Worktree 命令在首个解释器前固定运行时、环境允许集合和受保护资产。当前 Node worker 使用 `--no-global-search-paths`，Bun 夹具使用原隔离配置。Full 下该 worker 仍只使用本次请求的范围，network 固定 none。缺少 scope-aware host 的 legacy POSIX 装配只提供 list，自定义 zsh 等启动环境没有该能力。 [Worktree 资产与验证](git-worktree/README.md#可信资产与验证)

2026-11-06，起始 `8e350f99` 加本轮差量，macOS arm64／Bun1.4.4／Git2.54.0：[Service 真实链路](../../../../apps/service/test/isolated/git-worktree-configuration.test.ts)2项76断言通过，核只选择该工具、真实三个 action、工作区外默认范围拒绝、明确 full_access 后成功、分支保留、来源内容/cwd不变、原 key 重放保留重建实体。worker 与恢复故障测试见[测试入口](../../test/isolated/tools/git-worktree/README.md)。Linux/Windows 实机和完整三平台发行资格未取得。

可信worker在首层输出解码时拒绝非法或截断UTF-8，不能让替换字符掩盖输出损坏；普通Shell原二进制/替换字符行为不变。[真实原生回归](../../test/isolated/tools/git-worktree/launch-security.test.ts)同时核合法U+FFFD和原监督停止证明。macOS只读发现并封存系统native Git，不使用会向沙箱外写xcrun缓存的Apple调度桩，也不通过额外写范围放行它。

保留会话执行根时，模型可用普通 Shell 创建持久工作树，核实成功后逐次指定绝对 `workdir`，文件工具使用绝对路径。默认 cwd 和写入范围不变。需要自动进入时使用 `git_worktree create`。macOS 沙箱的[外部目标审批](../permissions/shell-worktree.ts)支持独立的 `git worktree add`，可用字面路径、`--detach`、`-b` 和可静态还原的当前目录变量。目标已存在时仅输出诊断并退出的保护条件可随调用核实，支持受限的 `echo` 和 `printf`。宿主始终在创建前复核目标空缺。创建成功后以 `&&` 串接的 `rev-parse`、只读 `branch`、`status`、`ls-files`、`worktree list` 和字面量输出 由宿主逐段核验，保留原目录和显式 `-C` 指向已批准目标的区别。串接 `cat`、`head`、`tail`、`wc` 或只读 `sed` 时，每一段限于已固定提交中新树内的单个普通文件，检查文件路径和所有父级的链接状态。宿主按原命令冻结审批，只重建核实过的创建及输出参数。其他脚本、复合写入、重定向、强制重置分支和不明确的目标不取得这项权限。原硬拒绝、Full 及 Windows 的执行范围保持。后续显式指定外部关联工作树根的普通 Shell 编辑另行审批，工作树登记变化使原批准失效。[真实 Job 回归](../../../../apps/service/test/isolated/shell-worktree-create.test.ts)覆盖原失败的同级路径和拒绝、占用、替换、起点漂移。

kite run task.cjs  使用离线 Node，kite dev dist --node 使用 server.cjs 处理 JSON 接口。node server.js 搭配 background:true通过宿主监听和管道处理 GET 与 HEAD，入口变化后按需重启常驻进程。输入和输出边界与受管 JavaScript 一致，不继承工作区的模块目录。

kite get 从单个本机 HTTP 或公网 HTTPS 地址确定连接范围。kite run 的绝对路径通过单文件代理访问，不能与联网能力混用。输出按新建语义处理。

显式项目命令 `kite run main.js --project`、`vite` 和 `next dev` 使用离线只读项目副本。后两者要求 background:true，也可使用仅指向对应框架的 npm run dev，限定入口与限制见[用户手册](../../../../docs/handbook/features/tools-and-approvals.md)。

`kite run report.py` 为独立的离线 Python 入口，输入输出沿用受管文件协议。不会自动安装解释器、包或激活虚拟环境。
