# 定时任务、子会话与后台工作

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L2345-L2790)

## Native 定时任务

每次轮询按 Store 与任务合并在途观察和领取。旧查询未返回时，后续时钟照常检查其他任务。等待后重读本任务，由原事务判定是否重叠。关闭时等待已启动的工作。已建会话且确认未提交启动请求时，记录未启动。发出请求后丢失回执仍须按原命令核实。

[提供商管理](../electron/provider-settings.ts)在删除提交前把同一 Store 中仍有任务引用的模型 ID 保存到本机原意图的 `detachModelIds`。该字段只在本地使用。结果未确认时[调度器](../electron/scheduled-task-runner.ts)继续观察原运行，禁止为这些模型发起手动和到期运行。确认失败保留配置。确认成功后在 SQLite 事务内暂停并解绑当前仍匹配的任务，清空档位与下次运行时间，完成后才清除原意图。中途退出可按原 GET 重复结算。已开始的运行仍使用自己的任务快照。

[定时任务页面](../../../packages/ui/src/desktop/ScheduledTasks.tsx)在 NativeWindowFrame 的窗口层打开新增和编辑弹窗，遮罩覆盖应用顶栏、侧栏和内容区。Windows 应用菜单的打开快捷键和原生菜单转发的应用操作在此期间暂停。定时任务页在 macOS 隐藏主区 header 的底部阴影，在 Windows 将顶栏下边线宽度设为零。Windows 的锚定与兼容样式共用该宽度规则。任务列表和资料空间采用相同的标题、筛选与搜索布局。任务名称、项目、运行计划和运行次数按列对齐，窄窗改为上下排列。宿主按任务时区展示精确到分钟的下次运行时间。点任务行进入同一内容区的详情页。[宿主](../src/native-scheduled-tasks.ts)按本地时区将运行记录的起止时间格式化到秒，缺失的结束时间保持为空。详情保留任务说明与各次运行的原因，按需展开。运行状态始终可见，已知原因码（如 `service_shutdown`）转为中文说明。展示不改变调度和历史记录。返回入口沿用会话标题在顶栏的位置。Windows 使用窗口顶栏宿主，macOS 使用主区 header。滚动详情时入口留在原位，返回后恢复列表位置。模型读取失败同时传给弹窗内模型字段，仍沿原目录读和重试。创建、编辑保存和确认删除由提交按钮显示加载圆环。立即运行和暂停／启用由行尾的更多操作按钮显示加载圆环。

[定时任务宿主](../electron/scheduled-task-runner.ts)将新任务的默认权限「自动审核」与用户所选权限保存在本地任务及运行快照。读取任务和快照时要求显式权限。立即运行与自动调度共用启动流程。独立会话创建后，使用现有 Service 权限 API 和所读修订号设置该会话的模式。设置仅作用于运行会话，不更新用户默认或项目信任。拿不到确认时记录本次未启动，进程中断后的恢复仍只核实原创建与启动命令。「不关联项目」保存空项目标识，新运行快照记录共享工作区身份，并复用[共享工作目录准备](../electron/projectless-workspace.ts)。缺少共享工作区标识的无项目运行拒绝读取，保留原记录。 运行记录以原会话 ID 从现有会话目录显示名称。目录更新后跟随当前名称，打开入口沿用同一个会话 ID。输入区沿用现有模型目录读取。未保存会话模型选择时，[模型选择器](../src/native-model-picker.tsx)从同一 Store、会话与原定时启动命令对应的首次 Run 回显模型，并沿用会话的思考档位与模型可用性校验。

2026-12-07，macOS arm64／Chromium 158，`d4cd2109d` 加本轮工作树。[窗口布局回归](../test/session-shell-browser-runner.fixture.ts)的 `--window-header` 使用生产样式驱动两种布局进入定时任务、返回会话和前进。macOS 与 Windows 在任务页分别采样 17 帧和 16 帧，均未绘制顶栏下边线，返回会话时恢复边线。本轮验证范围为隔离渲染器。

2026-11-26，Windows x64／Electron 44.3.0 实窗中，800px 宽度下按 Enter 打开表单，焦点进入名称字段，21 次 Tab 没有进入覆盖区，取消回到原新建按钮，拉宽到 1380px 后保留草稿。截图像素采样中，「定时任务」的焦点环浅色为 14.59:1，深色为 13.26:1，Chromium 强制配色模拟为 21:1。鼠标点击没有显示键盘焦点环。

模块统一称为“定时任务”，侧栏、页面、新建／编辑面板、搜索、筛选、空状态与删除确认使用同一名称；侧栏入口、空状态和宽窗任务行统一使用公共图标库的 AI 定时任务图标。对应公共UI、无障碍名称与测试定位保持一致。此次命名和图标调整不改变持久字段、IPC、调度、运行及恢复语义。

2026-11-24，Windows x64 上的[生产渲染器侧栏回归](../test/isolated/sidebar-actions-browser.test.ts)先复现入口已有当前页标记但底色仍透明。修复后在隔离 Chromium 157 的深浅主题下采样 131 帧，覆盖进入任务页、移开指针、新建、输入、取消和返回原会话。选中帧的入口底色稳定，每帧最多一个当前项，返回后原回复只出现一次且会话草稿保留。同轮定时任务 Native DOM 有两项创建按钮／模型选择断言失败，换回 HEAD 的相关组件源码后在同一断言复现。

列表工具栏左侧为筛选，右侧搜索框与新建按钮同高同行；窄区只允许筛选换行，搜索与新建保持成组。空列表仍保留新建入口。2026-11-04，相关UI、SessionPage和Native页面三个完整文件35项通过，UI typecheck及定向Biome通过；隔离Chrome在明暗主题×1280／800px四组28阶段观察搜索、新建等待与完成、编辑、删除确认取消和空状态，另核共享组件390px两组6阶段，搜索框与按钮均为32px同高、8px间距且无横向溢出。模拟保存回调与上轮相同，未调用模型或操作用户窗口。本机原始证据已缺失。

2026-11-04，Windows x64／Bun1.4.3／Chrome156，本轮五个完整相关UI／Native文件46项通过；[新对话整文件](../test/isolated/native-new-conversation-dom.test.tsx)另78项通过、3项失败，失败均在原首次输入／冷恢复的“回复失败”提示等待或旧文案断言，本次仅调整的三处定时任务导航用例均通过。使用修改前的测试原文定向复跑仍复现相同3项失败，未改断言或将其计为通过。UI／Desktop typecheck及13文件Biome通过。实际共享SessionPage与编译CSS在隔离Chrome逐步核明暗主题×1280／800px四组28阶段：新名称与闹钟图标、搜索无匹配、新建等待与完成、编辑、删除确认取消、空状态均通过，页面零异常；仅使用模拟保存回调，未调用模型或操作用户窗口，本次未改调度和持久协议，沿用下述相关证据，不扩展安装或其他平台资格。本机原始证据已缺失。

[调度器](../electron/scheduled-task-runner.ts)在 Main 运行，随应用退出停止。任务默认使用宿主时区。在列表、保存、启禁、立即运行、有任务的调度及异步观察和派发后，Main 重新读取系统时区。变化时只重算当前 Store 中跟随系统的任务，跳过转换前的时间。用户可明确选择 IANA 时区。[保存请求](../src/scheduled-task-types.ts)允许 `fixedTimeZone`，继续拒绝调用者提供宿主绑定 `timeZone`。固定时区的计划时间、下次时间和领取均按选择计算，切换系统时区不改写。错过时只补最近一次。保存请求和本地记录均拒绝 `missed` 字段。手动运行仍按原门禁申请。已领取的快照和其他 Store 不改写。[本地时钟的默认行为](../../../.agents/notes/implemented/architecture/2026-11-01-desktop-schedule-local-clock.md)

Main 仍每秒安排下一轮。[定时任务存储](../electron/scheduled-tasks.ts)用一条复用的只读查询检查任务是否存在、本连接累计写入数和其他连接的提交版本。空表跳过校时和历史读取。有任务时动态读取系统时区，优先用 `Temporal.Now.timeZoneId()`，缺少该接口时使用 `Intl`。只复用显式指定时区的格式器，最多保留 128 个。数据库发生写入、Store 或系统时区改变时，重新校验任务和运行历史。只保留最近一组当前任务和未结算运行，写入和领取仍在原事务中读取。其他业务写入同一数据库也会使本次复用失效。

暂停不终止手动运行的观察。连续读到相同状态、运行标识和错误时，保留原更新时间，不重复落库或通知。观察恢复后仍按原命令核对结果，不能因查询失败重发。见[存储与跨连接回归](../test/isolated/scheduled-tasks.test.ts)、[空表与暂停回归](../test/scheduled-task-runner/execution.cases.ts)和[待结算运行回归](../test/scheduled-task-runner.test.ts)。

宿主允许无项目会话时，新任务默认不关联项目。项目选择器和「更多设置」与新对话共享组件。任务弹窗只选择已登记项目或「不关联项目」，不提供添加项目入口。[分支查询](../electron/caller/request.ts)以 `scheduled.branch` 读取已登记项目，不改变新对话的插件草稿范围，不切换来源分支。[表单宿主](../src/native-scheduled-tasks.ts)按连接、Store 和项目核对回执。工作树任务保存前在 Main 复核仓库和分支。

关联项目的任务可选 `independentWorktree: true`。仅此时可保存本地起始分支短名 `worktreeBranch`。运行快照保留该名称，预留时以 `startBranch` 传给 Service，每次创建解析该分支的最新提交。省略时沿用来源项目运行时的 HEAD。[独立工作树运行](../electron/scheduled-worktree.ts)用同一次运行的会话 ID 和两个命令 ID，复用配对 Service 的首发预留、普通会话权限设置、核实来源提交、建树和派发。分支不可用、授权或建树失败时保留原失败，不降级到项目目录。创建中或清理中仍观察原申请，收到准确 accepted 后沿用普通命令与会话结算。重开后只查原身份，单独的预留、错配或未知结果均不授权再次派发。[运行器回归](../test/isolated/scheduled-worktree.test.ts)覆盖冷读、丢回执、权限失败和未提供工作树能力。

macOS arm64 上用隔离 Profile、普通 Electron 窗口、本机固定响应模型和真实 Git 验证了指定 Asia/Shanghai、独立工作树、保存和重开。临时目标被拒后没有模型调用。检查并选择持久目录后发现开发包的 Git worker 未按桌面模式加载原生依赖。[开发构建](../../../scripts/development/runtime-cache.ts)现与同包守护进程使用同一份 FFI 资产。两次立即运行生成不同检出，源仓库均无该次写入，运行记录能打开各自会话。补跑、跳过与夏令时使用受控时钟验证。

同一平台的隔离 Electron 窗口使用本机固定响应模型验证了「不关联项目」的普通会话和项目行「更多设置」。选定本地分支后保存，在该分支新增提交再立即运行，检出的提交与运行时分支一致。原项目的当前分支和未提交文件均保持原样。分支改名后本次失败，没有新增检出或模型请求。重新选择可用分支后可保存。[表单回归](../../../packages/ui/test/isolated/scheduled-tasks.test.tsx)覆盖项目切换、分支读取失败后刷新和过期响应。[窗口回归](../test/sidebar-layout.fixture.ts)检查分支选择与键盘焦点。

新建和编辑弹窗使用共享 TimePicker／Input 编辑时分，时区菜单紧跟在时间输入框后。[定时任务表单](../../../packages/ui/src/desktop/ScheduledTaskEditor.tsx)和会话输入框使用同一个模型与思考程度选择器。点击模型后可在原菜单调整档位，保存时保留实际显示值。滚动区延伸到弹窗右边缘，标题和操作栏留在原位。定时任务页移除顶栏返回按钮，左栏“新对话”在准备页提交进行中只恢复同一准备／提交观察，不重复发送；选择原会话恢复未保存输入。其他忙碌门禁保持。

同日按用户要求改为行内时间输入：共享定时任务与Native导航两个整文件23项243断言、UI／Desktop类型、定向Biome及文档检查通过。普通Native独立Profile实际观察直接输入、清空禁用及原文保留、键盘恢复10:01后回车创建、编辑回填并保存10:02，始终无时间浮层；实际任务ID保持，零模型请求，窗口正常退出0，5个所属进程全部结束。本次只改UI，宿主时钟、持久格式与调度资格沿前述验证范围。本机原始证据已缺失。

2026-11-01，Windows x64／Bun1.4.3／Electron44.3.0，`65c6bee72`加本轮工作树：调度／私有库／IPC／页面桥／Main生命周期五个完整文件80项883断言、定时任务与模型UI两个完整文件25项239断言通过；Native新对话、caller、侧栏及SessionPage受影响整文件完成回归，旧原生select和空状态文案断言更新后，相关两整文件16项156断言通过。UI／Desktop类型、32文件Biome、文档／影响及跨包边界检查通过。维护DB10／manifest19字段与字节格式、Native安装／发布边界均核对保持，不另取得发布资格。

同环境独立HOME／Profile、普通development Main及生产renderer（`testDiagnostics:false`），实际配套Service的宿主TZ=UTC接管3条原Asia/Shanghai任务。逐步观察紧凑列表、右栏、共享时间浮层、无系统下拉图标、清空时间禁用创建且其他字段保留、键盘恢复10:01并在浮层回车创建、编辑回填并改为11:02保存、左栏往返保留未发送草稿。私有库保持同一新任务ID，nextRunAt准确为2026-11-02T11:02:00Z；3条旧任务时分／启禁／说明不变、3条旧运行及Core计数保持，零模型请求。窗口正常退出0，5个所属进程全部结束。本轮未让机器睡眠，不扩展原真实模型或其他平台资格；既有CSS关键帧及大chunk编译提示保留。本机原始证据已缺失。

定时任务现已接入本地持久化与调度，不再只是草稿占位。操作与运行边界见[Desktop 手册](../../../docs/handbook/clients/desktop/README.md)。[共享 UI](../../../packages/ui/src/desktop/ScheduledTasks.tsx)负责异步表单、编辑、启禁、运行、删除确认和历史入口；[页面桥](../src/native-scheduled-tasks.ts)沿封闭 IPC 读取事实，不改变当前会话，明确打开结果才导航。失败保留输入，打开不存在的结果会话失败仍保留任务页。定时任务完成提醒采用按 Store 隔离的本机展示偏好。首次成功读取已完成运行时建立历史基线，后续按运行 ID 辨认新完成的运行。详情显示期间只确认该任务已加载的完成记录。关闭重开时按保存的确认记录恢复提醒。

2026-10-31，Windows x64／Bun1.4.3／Electron44.3.0，`65c6bee72`加当前工作树：以独立HOME／Profile／Electron数据目录、普通development Main、生产renderer（`testDiagnostics:false`）、真实paired Service和已授权的本机连接完成`gpt-6-luna/low`真实模型窗口验证。普通UI保存、修改时间、暂停／启用，22:48实际墙钟触发在项目A创建独立根Session；模型仅调用一次`files.read`，返回文件后来更换的随机验证码与正确合计43，完整正文约4秒完成。暂停后将同一任务改名、修改说明并绑定项目B，明确立即运行仍可新建项目B根Session，约3秒回复“项目B验证；结果=437”；原三条项目A运行与会话身份保持，不因编辑重绑，任务定义仍只有一条。任务页在派发期间保持阅读位置，明确打开原记录才进入结果；完整退出冷重开后四条运行及A／B全文保持，Session4／Run5／Execution11／Command9／Message15／权限申请1的数量和完整任务、运行快照均不增、不改，正常退出及所记录Main／Service进程消失已核。

上述样本保留首次未带代理的`model_failed`与原失败会话；带入本机已有HTTP(S)代理后模型正常返回，未更换模型、路由或认证。首次文件读取在未准备项目访问时由`workspace_untrusted`拒绝，adapter未执行，模型如实说明无法读取；随后经普通会话明确发送准备原项目授权，才进行成功的自动读取，不绕过权限门禁。原“已完成”只表示对应技术Run正常结束，仍须核正文是否完成业务。共8个持久Model执行（7成功、1失败），全部snapshot 核本机连接／Responses／`gpt-6-luna/low`；7个成功执行实报36960输入／152输出／3712缓存输入token，不称完整账户用量或独立HTTP计数。验证中复现长说明撑大ScrollArea内容表格，默认1100×780窗口的任务按钮被裁切；共享样式将该表格固定到viewport宽度，复验默认窗口、编辑栏打开、保存关闭和冷开时四个操作完整可见，17项／131断言页面回归与Biome通过。过程另核对了 15 张阶段截图、无障碍树、模型输入输出和只读结果。此范围不代正式安装包、其他平台、机器睡眠补跑、真实审批决定或取消验收；既有编译提示保留。本机原始证据已缺失。

同日补充默认 Auto 审批和取消的真实窗口验证：独立HOME／Profile、普通development Main、生产renderer（`testDiagnostics:false`）及真实Service，共11次真实模型 HTTP 请求全部200，11个持久Model执行（9成功、2取消）及实际请求均核`gpt-6-luna/low`，其中2次为真正的内部自动审核。普通明确输入先准备项目访问，未修改审批模式；定时任务的`files.write`取得真实`approve_once`，仅创建`approval-result.txt`，完整内容为`AUTO_APPROVAL_OK`加换行，随后真实读取核实；原工具行显示“已自动批准”。内部审核不创建子会话，全部四次定时运行均为所属项目的独立根Session。

审核中取消使用仅在隔离Service包装器内的透明时序屏障：真实上游审核HTTP200且完整响应已收到后，暂缓交还未改写的原Response；点击原会话停止入口，核Run已cancelled后释放晚到响应。原`files.write`为cancelled、`dispatched=0`，原审核Model为cancelled，目标文件始终不存在；不把未被Runtime接收保存的晚到响应称为批准决定。另一次自然Model流式回复未使用屏障，观察到部分整数回复后点击停止，结算为cancelled，保留1到309的1127字符部分正文，终态收起处理过程，主动展开及冷开均可读。取消后同一暂停任务明确再次运行成功返回`CANCEL_RECOVERY_OK`。四条定时任务记录依次completed／cancelled／cancelled／completed，均`settlementVersion=1`；正常退出及冷开后Session5／Run5／Execution17／Command19／Message17／权限申请1、完整任务／运行／消息／文件及HTTP记录逐项保持，零重放，两个Main和所属Service均正常退出且记录进程全部消失。27张阶段截图、无障碍树、真实wire元数据、屏障前后只读事实及核验曾逐项核对；wire的business分类还包含内部标题调用，不作为纯用户业务调用数。本机原始证据已缺失。

该补充只判上述功能场景通过，完整界面体验仍有两项实际问题：首次进入取消后恢复会话时短暂显示“模型目录不可用：native_request_failed”，当时操作禁用，随后自动恢复且原Run成功，根因尚未确认；运行历史把`cancel_requested`直接作为原因展示（[原展示](../../../packages/ui/src/desktop/ScheduledTasks.tsx)的`run.error`），冷开仍可见。分别保留第16／17和第19／27截图，本轮没有生产代码修复，不以最终成功覆盖中间闪现。用户明确暂不让电脑睡眠，因此只完成S3与一次性唤醒计时器可用性探测并撤销计时器，未执行机器睡眠或取得睡眠补跑资格；没有强制切换Manual／Full或验收人工作答审批，也不替代正式安装包和其他平台资格。

同日定时任务UI改版由[共享UI owner](../../../packages/ui/README.md)维护页面、卡片、右栏编辑器与原宿主契约，Native调度及IPC未因展示改版改变。Windows x64／Bun1.4.3／Electron44.3.0，`65c6bee72`加当前工作树：独立HOME／Profile、普通development Main、生产renderer（`testDiagnostics:false`）和实际配套Service，完整窗口观察深浅主题、新建／编辑、项目搜索及Enter确认、周日与真实weekday=0保存、无效时区阻止保存及输入保留、276字符说明两行省略、暂停、明确立即运行、历史打开原项目根会话、筛选无匹配及清除、删除复核后取消。原最小800px窗口不能分配360px主区加300px右栏，表单存在却不可见；定时任务编辑专属覆盖布局修复后，800px右栏可见，拉宽恢复并排，同一未保存草稿保持，Escape关闭回到原编辑按钮，未改变左导航宽度。原失败第22／23截图与修复后第26至29截图均保留。

上述新运行使用本机固定响应Provider，仅验证UI到真实Main／Service／私有库及原会话的操作链；三条预置旧历史只用于展示，不能算新的实际执行证据，没有调用OpenAI账户。新任务保存及修改保持同一ID，暂停状态保持，四任务／四条定时任务记录与Core Session1／Run1／Execution1／Command2／Message2在完整退出重开后逐项不变，模型请求从首窗1次到冷开0次；两次Main退出0，末轮记录的五个Main／Service等所属进程全部消失。定时任务与SessionPage定向回归22项／182断言、UI及Desktop类型检查、Biome通过；本机32张过程截图、无障碍树、两次私有事实与范围均已核对。此前历史中的`cancel_requested`展示已改为可读原因；普通会话模型目录的原瞬时错误未在这轮独立修复。睡眠、真实模型和安装包资格沿前述原范围，既有构建提示保留。本机原始证据已缺失。

2026-11-01修正上述表单的控件复用：项目与普通新对话共用ProjectSelector／ContextMenu，模型与思考程度直接复用ModelEffortSelector／GemSlider，移除自建TaskChoice及其浮层样式。[页面桥](../src/native-scheduled-tasks.ts)保留提供商、模型名称、准确ID、配置档位及可选档位，不再压成只有ID／label的目录。[私有任务类型](../src/scheduled-task-types.ts)、[Main校验](../electron/scheduled-tasks.ts)与[运行器](../electron/scheduled-task-runner.ts)保存可选`reasoningEffort`，按当前模型目录核有效档位，进入每次任务快照、原run.start及请求摘要；后续编辑不重写旧快照。没有单独配置思考程度时沿原请求。当前私库只接受 DB15，备份清单只接受 manifest21。原备份字节、容量和未知结果门禁保持。

同环境独立HOME／Profile、普通development Main、生产renderer（诊断关闭）和真实配套Service完成15个窗口检查点：原新对话项目菜单与定时任务项目菜单同源，选中Design System，公共模型浮层、提供商／模型双栏、宝石滑块键盘选择高档位，保存后真实库及运行快照为`high`；全局配置仍`low`，一次本机固定响应Provider请求实际携带`reasoning_effort: high`，Model快照同为high，原项目根Session正常completed。完整退出冷重开后任务、运行、Model事实及Core计数保持，公共编辑器回填高档位，冷开零模型请求；两个Main与各自记录的所属进程正常退出。UI／Model／SessionPage26项217断言、Main及页面桥35项422断言、私有库10项52断言、真实Node备份恢复1项32断言通过；UI／Desktop／Agent类型检查及Biome通过。不改写前一轮失败及资格；三条预置历史只是展示夹具，本轮未调用OpenAI账户，不新增睡眠、安装包或跨平台资格。本机原始证据已缺失。

同日精简定时任务文案：移除常驻说明、重复标题／状态、空历史与安排摘要，保留字段、操作和必要错误／删除确认。上述普通Native环境沿独立HOME／Profile实际观察新增、无效时区禁用与纠错恢复、保存中禁用、编辑回填及更新、展开预置停止／失败记录、删除复核后取消；真实私有库只有一个新增任务，编辑保持同一ID，未创建会话或调用模型。核对 13 张过程截图、无障碍树与事实。UI三文件26项216断言、类型与Biome通过；后台调度、模型和恢复逻辑本轮未改，沿用前述证据。检查结束后电脑控制工具无法再激活窗口，核验归属后停止本轮五个隔离进程，未将本轮计为正常退出验证。本机原始证据已缺失。

同日按参考布局恢复项目／模型标签，右栏改用左标签／右控件的分组卡片、共享重复菜单和可折叠高级设置。相同普通Native环境的新隔离Profile逐步核对菜单、每周日、折叠恢复、项目切换、原模型滑块、高档位回填、无效时区提示及修正、新建与编辑保存；真实任务为ui-b／weekly／weekday=0／high，更新仍为同一ID。核对 14 张过程截图、无障碍树与只读事实；UI三文件26项222断言、类型及Biome通过，窗口正常退出0、零模型请求。此轮只改变表单展示与交互组织，调度、持久化和原恢复资格沿前述范围。本机原始证据已缺失。

分行显示模型与思考程度是当时的旧布局，当前组合选择器归[UI owner](../../../packages/ui/README.md)。同环境新隔离Profile观察直接打开模型双栏、选中后关闭并显示新模型配置档位、独立宝石滑块调至高、创建与编辑回填、仅改思考程度再保存；真实库保持同一任务及modelId，只变化reasoningEffort与updatedAt。核对 9 张过程截图和前后只读事实。共享UI三文件27项243断言、Native模型选择整文件31项372断言、UI／Desktop类型与Biome通过；普通窗口正常退出0、零模型请求、所属五个进程全部结束。后台调度、IPC与保存格式本轮未变。本机原始证据已缺失。

同日收紧列表与右栏尺寸：常用操作移至标题行，名称／说明单行预览，表单行高36px、默认说明区80px。同环境独立Profile实际观察四项列表、新建与原模型浮层、长名称编辑、196字符说明首尾滚动、保存、展开运行记录和删除复核后取消；真实原任务ID、说明全文及暂停状态保持。11张过程截图、无障碍树及前后事实在该组原始材料；共享UI三文件27项258断言、UI类型及Biome通过，窗口正常退出0、零模型请求、所属进程全部结束。调度与数据契约沿前述范围。本机原始证据已缺失。

保存和重新启用沿 Client 的 `listAllWorkspaces()` 完整读取项目目录，不使用前100项的兼容入口判断项目不存在。页面桥分别维护任务列表与模型目录的读取错误；模型目录失败每5秒独立重试，列表刷新或任务操作成功不能清除模型错误，成功恢复后停止模型重试。离开页面、连接或设置修订变化时取消旧定时器，并拒绝旧模型结果，原表单字段继续保留。

创建重试的原任务ID按Store和编辑器创建意图保存，不随字段内容变化。回执丢失后的明确重试先读本地任务列表；存在时更新同一任务并保留当前启禁状态，不存在时仍沿原ID创建，已观察到后来删除的任务不复活。读取失败不继续保存，连接或设置修订变化拒绝旧核对；新的编辑器拥有独立意图。此意图只属于窗口内重试，不恢复冷写资格或改动封闭IPC格式。

2026-10-31，Windows DB10完整备份恢复夹具的原生资产缺失已修复，真实Node整文件已进入全部备份／恢复／重新绑定断言并通过；资产准备、Store门禁与实际范围见[维护owner](../../../packages/agent/src/maintenance/README.md#desktop-db10-与-manifest-v19)。下文此前未进入备份断言的失败记录保留为修复前证据；本次不据此扩展完整安装版或发布资格。

运行器核实正常进展或终态后，用内部update的`error:null`清除旧读取错误；写入时移除该字段，持久记录仍只允许字符串错误，不增加DB或协议版本。已经结算的旧历史不改字节，页面对已完成记录不再显示旧错误。原失败／未知和执行组结算继续保留；立即运行没有claim时明确拒绝，UI解释“本次未新建运行”，不将未派发当作成功。

2026-10-31，同一Windows x64／Bun1.4.3工作树继续修复上述三项：[调度器](../test/scheduled-task-runner.test.ts)、[hook](../test/isolated/native-scheduled-hook-dom.test.tsx)、[存储](../test/isolated/scheduled-tasks.test.ts)、[页面导航](../test/isolated/native-scheduled-tasks-dom.test.tsx)和[共享UI](../../../packages/ui/test/isolated/scheduled-tasks.test.tsx)五个完整文件62项／744断言通过，另[DB10闭合格式](../../../packages/agent/test/isolated/maintenance/desktop-schedules.test.ts)4项／43断言通过；实际Node SQLite另核清除错误后JSON不保存null，原容量及恢复身份测试保持。Desktop／UI类型检查、定向Biome、文档与影响检查通过。三个问题的回归场景在修复前均失败，另核已观察到的原创建删除后重试不再提交保存。隔离Electron44.3.0窗口沿生产SessionPage、hook与样式逐步观察首次保存中禁用→回执丢失保留字段→修改说明→查询原任务并更新→仅一个新任务、完成状态去除旧网络错误，以及立即运行未接纳的完整提示；过程中发现并修正提示／历史挤入卡片横排和长提示截断。受控桥接页面异常为0，窗口正常退出0；本机临时夹具不代证完整Native Main/preload、安装版、真实模型或其他平台。此前Windows DB10完整备份恢复夹具缺少原生访问资产，在备份断言前以`windows_access_asset_unavailable`失败的范围保留，本轮不重标通过；原嵌套`@keyframes`编译提示保留。本机原始证据已缺失。

2026-10-31，Windows x64／Bun1.4.3，`65c6bee72` 加本轮修复：[调度器](../test/scheduled-task-runner.test.ts)、[hook](../test/isolated/native-scheduled-hook-dom.test.tsx)及[页面导航](../test/isolated/native-scheduled-tasks-dom.test.tsx)三个完整文件35项／423断言通过，Desktop类型检查、定向Biome和文档检查通过。真实SQLite／HTTP／Client使用202个项目核后页目标的创建、编辑、暂停与重新启用，并继续运行原独立会话；模型失败回归核列表／操作不掩盖错误、独立重试、恢复、旧设置结果失效和卸载清理。两个新增回归场景在修复前均失败。隔离生产组件与样式可构建，但IAB连接本机地址超时，本机Chrome的Computer Use因无法可靠识别URL而终止，未取得本轮真实浏览器过程、完整Electron或安装版验收；既有嵌套`@keyframes`优化提示保留。

[调度器](../electron/scheduled-task-runner.ts)通过公共 `readOrdinaryCommandApplication` 核原公开 run.start 申请、派生业务 Command 与实际 Run 的准确保存关系，再沿实际 rootWork 核后台效果和子轮。原申请 accepted 不证明业务完成，解释轮不当成已完成排程；缺关系保持待核实。原 detached child／unknown 效果及 after-turn 报告均继续阻止下一次排程。[实际 Runtime/HTTP 回归](../test/scheduled-task-runner.test.ts)26项通过，报告夹具使用当前六工具 prompt 合同。

[存储](../electron/scheduled-tasks.ts)使用 desktop-private/data.sqlite 的 DB15 保存任务与冻结运行快照。任务最多128个、聚合1MiB；运行最多10000条、32MiB，新 claim 为仍活动记录的现有可变字段保留增长预算，update 在同一事务校验完整候选，容量不足明确报错并保持原字节，不自动淘汰历史。超过总容量的读取返回容量错误。显式删除只核目标记录。IANA 本地时间按每天／工作日／每周解析，DST gap 跳过、overlap只取第一刻；原子 claim 只补最近一次，同任务、同 Store 绑定不重叠；新 claim 身份包含 Store，旧 Store 的运行保留只读，不阻止明确重新绑定后的新运行。用户明确确认删除时沿原语义移除任务定义及本地运行摘要（含旧 Store 摘要），原 Service 运行会话仍保留；这不取消或重放外部效果。稳定 occurrence、Session、创建和启动 Command 身份均在效果前保存。最近 IPC 仅传轻量运行摘要（全局128、单任务20），不重复传 prompt 快照；按实际序列化UTF8字节保留完整记录至3MiB，满足4MiB响应边界。

[Main](../electron/main.ts)持有单个[运行器](../electron/scheduled-task-runner.ts)，可注入时钟；关闭窗口不停止，退出前停止新调度并等待已有提交回执。开发重载仅在无提交时暂停领取，从创建会话到提交启动请求期间推迟重载。普通任务沿 AgentClient createSession 和 run.start。独立检出任务将原请求交给首发工作树协调器，两种模式都使用任务已绑定的模型。每次独立 Session，不选择或引导当前会话，不建另一套模型执行器。运行状态来自原 Command／Run；`human_work_deferred` 只结束技术 Run，不证明原定时业务完成，沿 CLI 的保守语义保 unknown，不发布结算证明或放行下一次运行。前台 Run 终态前后还核实准确原 Session／root work 的全部未结算 Tool、后台目录和子会话，未知效果保 unknown、未结束工作保 waiting，读取不完整保守阻止后继。after-turn 原报告待处理时继续等待；背景目录先读，再核原根／已关联 child Session 内所有活动 Run，覆盖报告已受理而尚无 Model 的窗口。这会保守等待同 Session 的其他活动轮次，其他根工作中的 unknown 仍按准确 root work 隔离。等待审批在原会话处理。退出／重载先等待 opening 确认结束，再停止并排空调度器；opening 的两处异步准入同时核退出和重载门禁。Main caller 关闭须等设置队列结算，手动立即运行的历史核对也计入调度器 stop，随后才关闭私有库和 Service。终态要求 `settlementVersion: 1`。缺少结算证明或运行身份不符的记录拒绝读取，原字节保留。未知、冷恢复仅 GET 原请求，不能恢复热 POST 权利。原申请缺失时保持 unknown并阻止下一次发生。恢复为新 Store 不 retag 原任务，自动／手动运行均拒绝旧身份；明确编辑保存后仅新绑定获得运行资格，旧运行字节不重写。保存、启禁和删除进入同一 Main 设置队列，IPC 明确区分 create 与 update：新增保留 renderer 按 Store 绑定的重试 ID，同 Store 重连或设置刷新继续复用，切 Store 不沿用；同 ID 相同输入幂等，冲突输入拒绝；编辑在异步目录校验前后核原任务仍存在，本连接已删除 ID 不能被迟到创建或编辑复活。设置保存确认后，定时任务模型目录沿同一设置修订重新读取，旧目录在重读期间不可选择。

[Main 生命周期隔离测试](../test/isolated/native-main-scheduling-lifecycle.test.ts)运行真实 Main 模块与调度器、有限宿主端口和 SQLite，核 opening／重载交叠及创建回执排空次序；它不代证真实 Electron 或原生进程退出。[存储与时区测试](../test/isolated/scheduled-tasks.test.ts)、[实际固定模型 Service 与审批测试](../test/scheduled-task-runner.test.ts)、[IPC](../test/native-scheduled-ipc.test.ts)、[页面导航](../test/isolated/native-scheduled-tasks-dom.test.tsx)、[hook](../test/isolated/native-scheduled-hook-dom.test.tsx)和[共享 DOM](../../../packages/ui/test/isolated/scheduled-tasks.test.tsx)覆盖对应断言；[DB10实际备份恢复](../../../packages/agent/test/isolated/maintenance/desktop-schedules-profile.test.ts)核旧字节、恢复 Store 与零重放。实现决策见[Note](../../../.agents/notes/implemented/architecture/2026-10-15-desktop-local-scheduled-tasks.md)。这些证据不授予 macOS／Windows 发布或安装资格。

## Native 当前会话环境信息与子详情

执行完成、内部操作和上下文记录等不改变侧栏排序或标记的空载荷事件只更新详情。排队、审批和工作树记录变化按已显示的会话 ID 更新标记。新根会话进入已展开项目或可见成员缺失时重新读取该项目分页，重连时重新确认成员。状态变化沿用原顺序。已登记子会话的执行状态单独变化时，Main 以 environment.changed 仅通知相关窗口推进环境版本，Renderer 不为此重读根会话状态。目录成员变化、权限变化和重连仍沿原路径核实。子面板可在主 Agent 空闲时跟进 Shell 派发与运行状态，无需切换窗口。子记录增量读取失败后，完整读取推进游标或期间收到新通知时再追读，避免原游标无变化时循环重试。

子详情的完整观察随 Shell Tool 返回关联的 shell.command Job。Job 可以没有直接的 Run 标识，但必须匹配父执行、存储和子会话，且不能归属其他 Run。该关联只用于展示，不授予控制权。若早期回执显示等待执行，后续观察到同一 Job 已派发或运行时更新命令状态。明确尚未派发的观察不能推进显示。

Native 主会话和 [NativeChildDetail](../src/native-child-detail.tsx) 在同一个 Electron Renderer 中挂载，复用 Conversation 和 Message Scroller。每个 Agent 使用独立的 [Web Worker](../src/native-history-preparation.ts)准备自己的消息行和长 Markdown。最终 DOM 提交、行高、滚动和可交互控件由窗口 UI 线程负责。子详情按准确 Session 与派发身份恢复原消息树和读游标，切走则取消原活动读取。Main 验证子读句柄与文件操作的当前身份及权限。 [Service 调度边界](../../service/README.md#配套桌面的会话执行与读取)

主、子展示及子历史解码按 Store 和 Session 归属工作。每个队列提供一个活动位置及有界等待，取消的纯计算可以退出并接续剩余任务。每类最多复用两个空闲 Worker，空闲满 15 秒回收。Markdown Worker 短暂不可用时保留已核实正文，按仍在阅读的消息重新准备格式。窗口或分隔线改变尺寸时，消息视口先读量测结果，再恢复阅读锚点或尾部跟随。正文排版限定在各自的 Markdown 区域，尺寸事实相同时沿用现有样式值。 [Worker 生命周期](../src/native-read-worker.ts) · [视口收敛](../../../packages/ui/src/desktop/Conversation.tsx) · [Markdown 排版](../src/native-typeset.css)

超长已完成回复先按真实尺寸布局，再将远离视口的段落等自然块交给浏览器延后布局。各块仍在原 DOM 中，整条回复的链接和选文可继续操作。正文变更时撤回旧块的尺寸事实，流式正文及用户消息按原布局。 [正文块测量](../../../packages/ui/src/desktop/MessageContent.tsx) · [正文回归](../../../packages/ui/test/isolated/desktop-streaming-markdown.test.tsx)

2026-12-12，Windows Electron 44.3.0、配套 Service 和 SQLite 使用同两份日志副本对照。真实窗口接收 2.7 秒连续尺寸变化，Fork 主子同屏的横向与斜向缩放，Renderer 帧间隔 P95 分别为 93.0 → 39.5 和 62.2 → 44.4 ms。Shell 主会话为 44.7 → 36.6 和 47.1 → 38.6 ms。最后一轮 Fork 横向复验为 63.1 ms，同时核实长回复的完整选文和链接焦点。缩放及还原后，两个 Fork 视口和 Shell 视口均保留原消息锚点与像素偏移。尺寸事件由 Main 的 `setContentSize` 驱动，数字来自 Renderer 的帧回调。系统鼠标拖边因测试窗口未独占前台输入而未完成。

2026-12-11，Windows Electron 44.3.0 的隔离 Profile 上，使用「Shell并发槽检查」「Fork轨迹优化」两份日志的副本和本机受控 Provider，分别占用父 Renderer 和执行父历史查询的 SQLite Worker 约 4.4 秒。修复后各区间子正文分别更新 6／9 批和 8／9 批，工具一次点击于 24.6–48.4 ms 打开，采样未见空白、分组变化、重复工具或展开状态丢失，消息锚点最大偏移为 0 CSS px。原对照在父 Renderer 阻塞期间两个子详情均停止绘制，SQLite 阻塞期间两组正文分别推进 1 批和 0 批。子详情冷开单样本分别为 485 ms 和 1,975 ms，后者仍有明显首屏等待。此结果来自实际 Electron、配套 Service 和 SQLite，使用隔离构建与受控模型。

归档后分别关闭并重开两份日志的子详情四次。以改后 Main 的目标视图展示回执和改前的可操作帧计时，Shell 中位数约为 124 → 128 ms，Fork 约为 210 → 208 ms，原用户消息锚点均保留。流式回切另各验三次，恢复原用户消息和已展开工具，之后继续补入同一条流式正文。

冷开优化后以同样的实窗和隔离日志复验父阻塞。Fork 在父 Renderer／父 SQLite 阻塞时分别收到 8／9 批子正文，Shell 收到 10／9 批。四段共采样 2726 帧，工具首次点击 20.3–30.0 ms 打开，未观察到空白、重复工具、分组变化、已展开控件回退或锚点漂移。每个子详情流式回切三次，原用户消息位置和已展开工具保留。Fork 主、子 Run 在 SQLite 正常完成。Shell 子 Run 在夹具关闭 Service 时截止，父 Run 记录 `image_window_outcome_unknown`，此次结论覆盖 Shell 阻塞期间的正文和工具交互。

2026-12-11，同一 Windows Electron 44.3.0、配套 Service、SQLite 和两份隔离日志，另暂停父轮已准入的文件发布约 4.4 秒。旧版暂停发生在 Service 主线程，两个子会话的正文提交均为 0。改后暂停发生在父 Run Worker，Fork 和 Shell 子正文分别提交 11、10 次，各见到 10 次正文推进。另复测父 Renderer 与父历史 SQLite 线程，六段共 4123 个采样帧，工具一次点击于 19.3–27.5 ms 打开，空白、重复、分组变化和已展开状态回退均为 0，原消息锚点偏移为 0 CSS px。两个子详情各完成三次流式回切，保留原消息、分组及展开状态。切到另一主会话并重新选中父会话至子窗可见、可操作，六次用时 500.0–552.7 ms。

切断连接并阻塞父会话读取约 1.4 秒的实窗回归中，「Fork 文档同步」在恢复连接后约 264 ms 完成首个子读取，早于父查询解除阻塞，496 个采样帧保持原正文、展开控件和阅读位置。Shell 主会话的断线回归保持 392 帧的正文，阅读锚点偏移不超过 0.2 CSS px。两组均使用受控本机 Provider 配置与隔离副本。

关闭并重开归档子详情各四次的附加对照，以 Main 确认子窗已绘制计时。Fork 中位数为 241.7 → 270.0 ms，Shell 为 154.8 → 185.1 ms，原用户消息锚点偏移均为 0 CSS px。

Shell 终态专项复测在实窗见到最后一段受控回复后继续等待 SQLite。子 Run 持久化为 `completed`，父轮的模型执行已成功保存；父 Run 在额外观察的 65 秒内仍活跃，夹具关闭时以 `service_shutdown` 结束。

同一修订在 2560 × 1392 CSS px、DPR 1.5 的实窗各测三次冷开。Fork 主、子中位数为 1156.9、580.0 ms，Shell 主、子为 702.6、391.7 ms。同一时段旧版和新版交错复核一轮，Fork 主、子分别为 1203.4 → 1138.6 ms、558.2 → 540.1 ms，Shell 主、子为 762.1 → 666.2 ms、832.1 → 383.2 ms。Shell 子样本均达到 500 ms，两个主会话的最大等待仍在首 IPC 回包后的展示路径。此轮覆盖配套开发构建，付费 Provider 和 Win32 文件操作中的 Worker 异常退出待单独验证。 [Service 执行边界](../../service/README.md#配套桌面的会话执行与读取)

长子会话首次进入时，或者已知准确派发身份、长度尚待核实时，沿父会话准入优先读取近期正文和原轮次展示事实。末尾只有工具回执或尚待完整读取的长正文时，先显示原任务消息并沿该消息保留阅读位置。支持窗口读取时只核实已加载范围。首屏不足或向上阅读触及边界时再取上一页，工具和延迟正文变更重新核实当前范围。依赖正文和工具凭据的操作等待相应范围核实完成。缓存命中后先恢复上次已核正文。在同一父选择代次内回访时复用已核稳定前缀，重新选择父会话时再校准已加载范围。Main 复用最终 View 中身份一致的 Run 与工具记录，超出 View 范围的记录仍按原身份有界读取。较大的子历史回包由 [Web Worker](../src/native-child-history-worker.ts)核对传输摘要和 Model 正文摘要并解码。Renderer 在采用前核对当前读取代次、会话来源和各消息位置。

会话选择准备当前执行目录与 Git 分支。主进程优先把已核实资料随选择返回。准备分支期间同一会话开始刷新并暂时撤下旧快照时，主进程等待在途读取后再核对选择身份。长历史可以先显示近期正文，正式选择最多等分支 250 ms，变更统计继续独立读取。Git Worker 区分正在读分支与已确认无 Git 的目录，按绑定的执行根读取分支、分离 HEAD、文件状态和增删行数。读取范围限该 Git 检出。

2026-12-05，在 macOS 普通 Electron 窗口冷开此前的合成工作树会话，摘要显示准确路径和分离 HEAD。外部新增、移除一个文件后，摘要从一个变更文件更新为两个，再恢复为一个。变更列表使用同一工作树，返回会话后摘要恢复，采样未发现来源目录闪现，全程零新增模型请求。[真实 Git 回归](../test/isolated/workspace-changes-execution-root.test.ts)另核详情范围和退出后旧读取失效。

普通本机会话按[工具记录顺序](../src/desktop/session-execution-environment.ts)选择最近可核实的 Shell 启动目录或成功的内置 Files 写入／编辑目录。Main 从实际 Job 或原执行输入和发布回执获取路径，重开时重新读取，按 [Git 登记](../electron/workspace-changes/shell-environment.ts)限制候选目录，与模型环境共用[检出根、双向指针与分支核验](../../../packages/agent/src/tools/git-worktree/execution-root.ts)。桌面仍独立执行受保护路径和本机读取检查。后台轮询按原启动位置归并，显式进入、退出和相对路径写入回到执行根展示。首发配对保留独立双侧观察。

[会话摘要](../src/desktop/use-conversation-summary.tsx)以同一检出提供目录、分支、统计、差异和打开入口。缓存只恢复展示。Main 按连接、选择代次、Store、项目、会话和物理目录身份签发只读标识，Git Worker 在独立观察中读取，打开文件夹前再次核实。Renderer 不能传入目录。标识失效时不从原项目拼接统计或详情。见[原生检出回归](../test/isolated/activity-checkout.test.ts)和[面板切换回归](../test/isolated/native-shell-environment-dom.test.tsx)。

摘要的目录行在当前本机会话核实后提供「在文件管理器中打开」，行尾以常显图标提示整行可点击。[Native IPC](../electron/native-ipc.ts) 接收当前会话选择代次及可用的执行根修订。Main 从本机项目登记或当前已核实的执行工作树解析路径，核对目录和选择后，通过 Electron 的 `shell.openPath` 交给系统文件管理器。切换期间保留目录行，启用操作前核实目标会话与目录。打开失败使用原操作 Toast。[主进程回归](../test/native-caller.test.ts)覆盖目录绑定、修订过期和路径被替换。[界面回归](../test/isolated/native-session-shell-dom.test.tsx)覆盖同一会话刷新、切换及失败后重试。macOS Electron 44.3.0 的隔离窗口中，核对键盘焦点、目录缺失时的提示与草稿保留、重试和切换后的鼠标操作，两次有效操作均由系统接收了显示的目录。

[NativeDesktop](../src/native.tsx) 从目标会话的目录记录立即建立环境区。目录与 Git 展示按连接、Store、会话和登记项目范围缓存，独立于输入区的准备和历史分页。同一会话回访及同一执行根重新核实时可沿用上次核实的目录和分支。新执行根到达后接管原位展示，迟到回包沿原选择资格处理。目录尚未核实时沿用同一个禁用的文件夹按钮。[变更摘要](../src/native-workspace-changes.tsx)在确认 Git 仓库后向「上下文」下方的「变更」区提供当前分支和变更统计。当前分支或「分离 HEAD」显示在变更行左侧。有变更时统计在同行右侧原位更新。普通目录省略整个变更区。已核实的后台列表仍按同一连接和历史代次恢复，Shell 停止和子 Agent 详情读取等当前选择准入。[会话切换回归](../test/isolated/native-session-shell-dom.test.tsx)挂起选择、模型、历史和 Git 资料，覆盖普通目录、分支先于统计、执行根更换及后台列表归属。

2026-12-11，macOS arm64／Electron 44.3.0 使用生产渲染器和隔离 Bridge，分别挂起首次选择、目录与分支读取以及回切后的核对。改动前环境区曾短暂卸载，带动「上下文」标题上移 143 CSS px。修复后同样的切换过程中环境区高度保持 131 CSS px，「上下文」标题位移为 0。回切首帧恢复目标目录和分支，目录回包到达后原按钮启用。主进程回归核对普通会话与近期历史路径的选择回包均可携带已准备的分支。沿[长历史实窗测试](../test/isolated/native-history-electron.test.ts)的真实配套服务和隔离 Git 目录另采集 50 帧。在同项目的 5,051 条消息会话和空会话之间切换时，环境区和「上下文」的位置同样保持稳定。

同日将分支名移入「变更」区。上版在目标被确认是普通目录后移除分支占位，「上下文」上移 31 CSS px。修复后，深浅主题的隔离渲染器和真实配套服务的 Electron 窗口在 Git 会话与普通目录之间切换时，环境区始终为两行，「上下文」位移为 0。真实窗口采集 51 帧，普通目录的 21 帧均未显示变更区。隔离渲染器另核对长分支名单行省略和缓存回切。

随后将分支图标和名称移到变更行左侧。macOS 隔离 Electron 窗口验证从零变更到 3 个文件、再返回零变更时分支文字位置和行高保持一致。长分支名省略后仍显示同行右侧的文件数与增删行数。点击分支所在整行打开原变更面板。

Windows Chrome 158 使用[历史浏览器夹具](../test/native-history-presentation-browser.fixture.tsx)的渲染器和隔离 bridge 逐帧观察首次切换与缓存返回。1680px 停靠模式的 289 帧保留原 320px 面板，1000px 浮层模式的 79 帧覆盖等待期间重新打开摘要。两个过程中可见的后台列表均属于标题所示会话。停靠模式下返回已读会话恢复原草稿和滚动位置。

[会话摘要](../src/native-environment.tsx)按原 Store／子 Session 汇总子 Agent，依已核实目录的顺序用最新执行更新原行，状态与详情绑定该执行。目录和消息详情仍使用准确的执行标识。[环境卡回归](../test/native-background-panel.test.tsx)覆盖同一子 Agent 的后续执行更新、同名不同子 Agent 及准确详情打开。

Native 会话摘要复用当前项目目录与原上下文估算观察。[Git Worker reader](../electron/workspace-changes.ts) 在配对本机的项目目录初始化后串行预读登记项目的 Git 状态。分支与有界变更文件数按项目和执行目录复用。冷打开时，Main 在提交会话选择结果前核实执行根，并复用该目录已读取的分支，或在创建私有 Git 索引前先取得分支。等待分支设有独立时限，目录不可读或超时时会话仍可打开。返回已读会话的只读预览时，摘要可在登记目录仍匹配的情况下显示该会话上次核实的 Git 状态，变更详情操作随本次会话选择一起恢复。[Main 回归](../test/native-caller.test.ts)挂起执行根读取，验证冷选择首个结果携带分支。[会话 Shell 回归](../test/isolated/native-session-shell-dom.test.tsx)分阶段释放选择、模型和历史读取。Windows Chromium 中持有冷历史时，观察到的目标摘要画面均已显示目标分支；返回已读会话时，Main 选择响应仍挂起，预览已经显示该会话自己的分支。独立变更面板持有当前目录的列表时，由这份已核实的列表更新摘要，避免同目录并行执行状态扫描。当前工作树的文件和 Git 元数据变动继续触发更新。工作树切换后重新核实，失败时不显示来源目录的 Git 状态。项目移除、目录失效或调用者退出释放对应读取和监听。右侧 [NativeWorkspaceChanges](../src/native-workspace-changes.tsx) 在可见时持有原文件列表和差异读租约，使用相同的隔离 Git 读取。重开变更页时，只有同一会话及已核实的执行根 URI 和版本一致才保留上次文件树。新租约确认前，旧文件 ID 不参与正文读取。单文件 diff 仍按需读取，原工作树、HEAD 和过滤器校验继续生效。共享 [BackgroundExecutions](../../../packages/ui/src/desktop/BackgroundExecutions.tsx) 将有内容的列表同级展示。「环境」「上下文」「变更」「后台 Shell」「子智能体」「计划」和「输出」的文字标题使用同一套样式。摘要停靠时直接显示为独立的 320px 列。直角边缘紧贴右侧栏分隔线。独立会话标题栏横跨正文与摘要两列，摘要从标题栏下方延伸到会话区底部。停靠和浮层共用右侧栏的主题底色。浮层按 320px 显示，窄窗下限制在可用范围内。摘要按会话区域的可用宽度直接在停靠与浮层间切换，浮层随内容增减高度。桌面会话共享显隐偏好。首发准备和等待接管时暂时省略摘要，接管后恢复当前偏好。顶部留 16px，最大高度以距输入框顶边 16px 为底部边界。面板统一滚动，输出末端可见时由原读取器请求下一页。右侧栏展开、收起或调宽时，停靠判断采用分栏提交的主面板宽度。会话正文和输入区在同一次布局内使用扣除摘要列后的剩余宽度。Shell 区显示已实际启动且正在运行或停止的显式后台任务和服务。已核实运行且原停止资格有效时提供停止按钮。环境卡按同一 Job 展示已核实的原命令，命令暂未核实时显示「Shell」。目录核实终态后移除条目，退出与清理结果仍可在原记录和已打开详情中查看。环境卡子智能体行通过现有入口打开右侧会话标签。

在 Windows Chromium 的共享会话布局中，将右栏从 320px 拖至 512px，逐步取样确认摘要仍为 320px，且贴合分隔线并与右栏顶底齐平。右栏收起重开和键盘调宽后，摘要仍为 320px。600px 窗口的浮层保持 320px，缩至 500px 时则限制在会话区的可用宽度内。展开浮层内计划步骤可继续阅读，点击输入框关闭浮层并正常聚焦，拉宽后恢复停靠，原草稿及回复保留。另在 1510、1660、1661、1700、1900 和 2200px 视口逐帧复验先打开停靠摘要、再开关右栏。1660px 时摘要随右栏展开直接收起，1661px 时两栏可同时显示。每次开关只观察到一次会话布局变更；临界宽度下重复开关保留同一个回复、输入框和草稿。1100×820px 视口下，短内容浮层高 297px，长内容扩到 612px 并在浮层内滚动，多行输入使浮层上限降到 491px，底部仍距输入框 16px。内容缩短后浮层回到 297px，拉宽停靠后按主面板全高显示。

采用固定 300px 摘要宽度时，Windows Chromium 隔离页面曾使用实际共享组件验证短内容填高、宽窗停靠转窄窗浮层、展开 12 条计划步骤、连续滚动及三页输出接续。在约 1360px 的主面板内，摘要即时占用 300px，右边缘紧贴标签栏分隔线，会话区域随之收窄至约 1060px。点击收起后会话区重新获得 300px，标签栏宽度保持。摘要停靠时为直角，深浅主题均与标签栏背景一致。把标签栏拖宽至主面板约 1079px 时摘要自动收起，拖回后直接恢复停靠，期间保留原回复和草稿。680／830／920px 窗口高度下摘要和右侧栏顶底一致，多行输入时仍保持全高。宽度不足时手动打开浮层，浮层上方和到输入框顶边仍各留 16px。浮层内输入框隐藏时采用会话区底部留白。[布局 DOM 回归](../../../packages/ui/test/isolated/desktop-sidebar.test.tsx)核对输入框尺寸变化和观察器清理。关闭并重开面板后恢复原滚动位置，过程采样中主会话保留同一条回复及草稿。[输出 DOM 回归](../../../packages/ui/test/isolated/output-files-dom.test.tsx)核对分页触发和去重。

本轮在 macOS Chrome 的[桌面摘要浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)核对 1600 → 1120 → 1600 px 缩放和右栏开合，摘要在停靠与浮层两态间切换，过程中保留同一摘要、回复和输入节点，草稿保留，缩放前后输入焦点保持。另核手动关闭后切到另一会话并重载，仍保持关闭；窄窗重新打开后重载并切回原会话，仍显示浮层。[首发回归](../test/isolated/native-new-conversation-dom.test.tsx)挂起选择回执，核对摘要在正式接管前隐藏，接管后恢复当前选择。

环境行将原 Store／子 Session 组合交给共享 `ChildAgentIcon`，与工具消息及审批使用相同稳定身份，不按标题、状态或本次 carrier 重新分配。恢复历史沿原 Store 保持外观；无法导航的已知子会话仍显示图标，缺身份时使用默认小猫头像。摘要里已核实的启动和运行状态播放对应动画，图标在任务结束、状态过期或重新核对时静止。显示与只读详情仍由原 metadata 和回调决定。

环境行、工具消息和子结果入口打开详情时，同步把该原身份交给共享SessionTabs的`childAgentIdentity`，标签图标使用同一分配；结果历史沿原消息Store，环境恢复历史沿原Execution Store。该装饰字段不参与Session／Execution去重或读取准入，标签改名仍保留同一图标节点，SVG沿共享14px尺寸。

摘要、工具消息和报告入口经同一个详情打开路径。同父会话、子 Session 和派发身份已在当前标签显示时，普通重复点击复用原生激活与展示实例。报告定位传递给原实例。切到其他标签、关闭重开或真正失去读取资格时仍使用原定位、权限和缓存规则。 [导航回归](../test/isolated/native-session-navigation-dom.test.tsx)

同日标签图标补齐：[共享标签回归](../../../packages/ui/test/isolated/desktop-session-tabs.test.tsx)10项／174断言、[Native导航](../test/isolated/native-session-navigation-dom.test.tsx)定向2项／40断言及UI／Desktop typecheck通过。Chrome隔离夹具在深浅主题×800／390px×运行／完成八组合核标签、环境卡与审批的图标分配、实测颜色和14×14px尺寸完全一致，重命名保持，原环境详情点击正常、无横向溢出及页面错误；该范围使用生产共享组件与environmentDisplay，不代证完整Electron或安装版。本机原始证据已缺失。

2026-10-26，macOS arm64／Bun1.4.2，环境行图标修复：[共享子Agent展示](../../../packages/ui/test/isolated/desktop-agent-activity.test.tsx)3项／1266断言、[Native环境卡](../test/native-background-panel.test.tsx)12项／288断言及UI／Desktop typecheck通过。生产组件、实际environmentDisplay与共享样式在本机Chrome隔离夹具中观察深浅主题×800／390px×运行／完成八组状态，重命名后图标和颜色仍与审批一致，SVG实测14×14px、无横向溢出，八次原详情点击正常；无导航目标时也保留图标。该范围不代证完整Electron或安装版。本机原始证据已缺失。

[NativeChildDetail](../src/native-child-detail.tsx)直接显示共享 Conversation，顶部不再渲染“刷新子日志”按钮、只读说明或对应占位。日志更新与失败后的重读由 [environment reader](../src/native-environment.tsx) 自动处理。同一子会话已核实的输出内容和元数据相同、只有 Store 游标推进时，复用原输出对象。正文和展示事实都相同时保留原子详情，不重新发布。只读权限、复制资格及标签关闭释放规则保持。共享标签模型按入口创建，首次点击子 Agent 消息只打开对应详情；关闭最后一页后重新点击子 Agent 也不预建空白网页，已有网页仍保留。

子详情快照向共享轮次投影提供准确子会话的顶层 Model 执行状态，用同一逻辑投影轮次计时、思考活动及回执接管。右栏使用和主会话相同的阅读位置锚点。父会话例行刷新沿 Main 的子读取资格继续展示，真正撤销读取资格时禁用读取和复制。同一子页重新校准期间保留原正文节点，取得新快照后原位更新。[导航回归](../test/isolated/native-session-navigation-dom.test.tsx)覆盖流式正文、父刷新、读权恢复和保留展开状态。

2026-10-26，macOS arm64／Bun1.4.2，本次顶部移除工作树：[导航 DOM](../test/isolated/native-session-navigation-dom.test.tsx)定向1项／43断言与[自动恢复](../test/isolated/native-environment-child-recovery-dom.test.tsx)3项／56断言通过。普通[Electron 子详情](../test/isolated/native-child-stream-electron.test.ts)的 Responses 范围通过，实际观察首次打开、流式追加、完成重入三阶段；100次父／子导航记录630次DOM变化，零欢迎页／重复消息，reader峰值2、关闭后为0。截图与过程记录保存在本机 `dist/acceptance/child-detail-header-20261026/responses`。使用本机受控 Provider，不增加外部真实模型或安装包资格。[复制回归](../test/isolated/native-child-copy-dom.test.tsx)2项通过、2项失败；两项失败以修改前组件和测试复现，未计为通过。

同日修复多余空白网页标签：[共享标签生命周期](../../../packages/ui/test/isolated/desktop-session-tabs.test.tsx)10项／167断言与 Native 导航定向5项／130断言通过，覆盖消息点击、重复打开、末页关闭后重开及保留已有网页。上述普通 Electron Responses 范围重新通过，首次打开只有一个子详情标签，100次导航及三阶段截图均无额外空白网页；613次DOM变化无欢迎页／重复消息，关闭后在读为0。证据在本机 `dist/acceptance/child-detail-tabs-20261026/responses`，仍限该隔离受控环境。

[引导交接组合回归](../test/isolated/native-new-conversation-dom.test.tsx)通过真实 Composer、DesktopInput、回环 HTTP、SQLite 和 Runtime／固定 Adapter，核引导 POST 已落库但回执丢失后，切到另一会话编辑草稿，再重连仅查询原 Command；原输入只出现一次、下一模型请求原文和来源各一次，另一草稿保持。另核提交与原 Turn 完成的两个顺序：受理归原 Run，目标先结束则保留草稿，不自动改成后续输入。[阅读回归](../../../packages/ui/test/isolated/desktop-conversation-scroll.test.tsx)在受控 DOM 几何下核离底选区、sending→saved、增量回复、终态折叠和回会话的锚点／展开状态；这类确定性证据不冒称完整 Electron 视口资格。

[子结果消息](../src/native-presentation.ts)直接消费公开 `Message.agentResult`，由 [transcript](../src/native-transcript.ts)保留原 Source ID／顺序并交给共享 Conversation 的独立消息边界。Store 只为原父 Turn 已结束、准确 report 实际创建后续 Run 的子结果投影该 DTO；active 原轮接纳继续沿普通工具和处理过程，终态和冷读都不补气泡。客户端不根据当前 Run 是否活动猜接纳时机，因此刚由结果唤起、仍执行中的续 Run 已能显示对应消息。多成员回执首帧采用带各自图标的折叠组，默认收起。展开组头只显示每项图标和实际状态。点击任一成员或单子回执，按准确 child Session／carrier 打开对应子会话查看委派和报告。冷历史重新投影不新增结果或模型调用，内部 Model 无该 DTO。来源证明和模型只接收一次结果归 [Store owner](../../../packages/agent/src/storage/README.md#人类工作与完成报告事务)，信息栏和复制回归归 [transcript DOM](../test/isolated/native-transcript-dom.test.tsx)，实际窗口沿[协作夹具](../test/isolated/native-collaboration-bundle.test.ts)。

2026-11-16，Windows x64／Electron 44.3.0／Bun 1.4.4，当前源码构建了诊断关闭的生产 Renderer、Main、preload 和配套 Service。用普通输入框启动项目检查，以隔离回环 Provider 控制父先结束和子后完成。父会话在报告后继模型首字前显示一次具名气泡，底色、圆角与内边距实测和用户输入相同。报告入队时保留离底阅读位置和未发送草稿。流式回复和持久接管时气泡节点保持，重开后顺序仍为原输入、原回复、子报告、后续回复。原父会话只提交一次用户输入，续轮模型收到一份低信任报告。两次退出均为 0，冷读的 Run、报告与 Provider 请求数一致。五个阶段截图和 DOM／持久事实记录见本机 `dist/acceptance/late-agent-result-20261116-5eb5e70d`。验证覆盖本机生产展示链和受控模型，安装包与真实远端模型资格另按原范围维护。

2026-10-23，`8a8458800` 加工作树 diff，macOS arm64／Bun 1.4.2，以[真实收件窗口 runner](../../../tests/e2e/live/model/collaboration-unified-native-window.live.ts) 的独立 `--final-results-only` 范围重验正常最终结果流程 **passed**。子任务只读一次后直接最终回复，原消息工具仍可用，实际零 `task.message`、零 `agent.message` Command、零普通邮件；没有注入用户引导或压缩。普通 `testDiagnostics:false` 候选沿 UI 选择完全访问，默认 `deepseek-v4-flash`／chat-completions／medium／4096 的 10 次实际 HTTP 全部 200。父 Turn 活动时结果进入原 Run 的后继实际模型请求，仅一份完整低信任正文与准确 Source；一段处理过程内的等待工具显示真实 completed 事件，准确子详情全文可读，终态及冷开均无独立结果气泡。父原 Turn 正常结束后，原结果经当前资格和授权仅创建一轮续跑；父续跑回复尚未交付时，原发送者和完整结果气泡已经显示，续跑后父中文回复带真实材料核验码。两会话冷开零新增 Provider／Run／Execution／Command／Source／control，原创建工具行在子完成前后保持静态，窗口正常退出。

该次报告为 `dist/acceptance/final-result-only-native-window-20261023-c4b872a1.json`；同名 `.workspace` 保留原 Store、canonical Model input/output、实际 Provider 输入、16 张阶段／输入截图与115帧。`03-idle-result-before-parent-reply.png` 覆盖先展示消息再回复，`07-active-received-in-process.png` 与 `08-active-child-result-detail.png` 覆盖原轮完成事件和完整子正文，`10-cold-idle.png`／`11-cold-active.png` 核冷开。该范围的运行中截图没有普通邮件“Agent 发送”段落；较早混合测试主动要求的普通邮件仍有独立回归，不以两种来源互相代证。证据限该本机普通候选、已配置真实模型及隔离只读任务／Full 模式，不外推默认审批、其他平台或安装发布资格。

同日，引导交错范围 `dist/acceptance/steering-boundaries-native-window-20261023-a214cf06.json` 通过：macOS arm64／Bun 1.4.2／Electron 44.3.0，`8a8458800` 加本任务工作树，4599 个非 Markdown 文件 SHA-256 为 `9750a9e28f0063a0532887cb8d99eba2df13a7b17fab6555f1fe4de2da7c258f`。普通关闭诊断的候选、原默认 `deepseek-v4-flash`／chat-completions／medium／4096，14 次真实 HTTP 均 200。active 的三波 Composer 引导分别在子最终结果待接纳、实际正文首字已显示、实际自动摘要进行时提交；首摘要成功但未发布，接纳第三条后新的真实摘要发布，实际后继 Provider 同时收到三条原正文各一次，最终仅采用 Purple 并保留六项实际核验码，父大材料只读取一次。SSE 原始与转发字节 SHA 相同；原 Run、单处理过程、无普通邮件／独立结果气泡。最终仅一条“用时54秒”，收起隐藏引导，依次展开三条完整正文后可再次收起；idle 仍核准确子结果先于父续跑回复可见。两个会话冷开零新增 Provider／Run／Execution／Command／Source／control，正常退出无所属进程残留。

同名 `.workspace` 保留28张阶段图、440帧、压缩与原创建工具行的 DOM／几何采样、canonical Store／Model 和实际 Provider 输入。`boundary-04-first-real-content-visible.png`、`boundary-3-guide-accepted.png`、`boundary-06-stale-summary-refused-new-summary.png`、`boundary-06-summary-time-correction-received.png` 分别覆盖首字、摘要中排队、旧摘要未发布和新摘要完成；`boundary-07-terminal-steer-*` 与 `11-cold-active.png` 核完整终态交接。此前 `7d1c45b0` 真实失败暴露首字已到 Adapter 而 partial 未及时更新，Core 已修并补暂停切点回归；`9e85ad31`、`d6fa10e2`、`e143e71c`、`b7bc0d63` 分别保留夹具选择器、Markdown 可见文本比较、私有 Node 模块定位及原文占位定位的失败，不改写为成功。修正只作用私有夹具，原请求预算和产品来源／权限门禁保持。Core／恢复／附件／多层 Agent／Native／共享阅读状态20整文件188项4807断言，以及审批／完成边界2整文件28项307断言均通过；八 workspace typecheck 通过。SIGKILL、迟到审批、响应丢失切会话、205条长引导和附件等为真实 Runtime／SQLite／本地 HTTP 或 DOM 受控组合回归，不声称都已跑付费模型／完整 OS 窗口；该真实窗口仍仅取得本机只读 Full 场景资格。

该次真实回复将与引导一同检查点接纳的独立子结果称作“引导一附带的后台执行结果”，自然语言来源描述不够准确。实际 Command／Message、独立结果 Source 和完整低信任 Model wrapper 均核原出处，用户引导与结果未合并或借权；这项措辞限制不应被机械 passed 掩盖。最终事实、次数与权限语义按上述独立证据核验。

逐帧另核三次本地占位到持久消息均唯一、原序且位于原处理过程；新摘要 running→completed 保持同 node、32px高度、y与scrollTop，没有短暂缺行或状态回退。本地扁平文本转为持久 Markdown 段落时，引导卡片高度会变化，不能把该次证据表述为所有接管零重排；终态展开核验的滚动与脚本点击／`scrollIntoViewIfNeeded` 对应。任意离底阅读位置与文本选择由共享 Conversation 的受控 DOM 回归证明，不冒充该真实窗口已遍历所有阅读位置。

2026-10-23，macOS arm64／Bun 1.4.2，`45b8275c1` 加本次 diff：上述源码外协作窗口 1 项／55 条 Bun 断言通过，23 次受控 Provider 请求。父原轮结束、结果创建续 Run 后，在续跑模型仍被夹具阻挡时已显示“CHILD_A Agent 发送”及实际正文；气泡与普通输入的背景、圆角、内距、宽度约束和字号相同，可打开准确详情。释放后核原父回复→子消息→继续父回复的顺序；同一 child Session 第二份符合条件的结果独立保留。另让第三份结果在原父轮活动中完成并接纳，核准确 active 回执、原 Run 身份、处理过程的完成事件与子详情实际正文；该结果在父轮活动、结束、冷重开后均无独立气泡，原两条消息各保留一次。冷 Store 核 carrier、child Run 与显示记录一致，冷重开零新增 Provider 调用，所属进程正常退出。82 帧过程及原回执保存在 `dist/acceptance/child-result-message-90648dcb-a209-49a7-9a4a-981d1b7ddc3d`，核对了接纳、查看子结果、父轮完成和冷重开之间的过程帧。Core 两整文件 14 项／278 断言、transcript／缓存／滚动三整文件 18 项／1260 断言、八 workspace typecheck 及最新 Desktop typecheck 通过；同一活动 Run 分段后的最终回复和整轮耗时只显示一次。Service 响应组装和公共 DTO 未受此次显示资格修正影响，复用此前 Service 响应 5 项／13 断言。此证据限本机隔离 Profile 与受控 Provider，不代表真实付费模型、其他平台或完整发布资格。

2026-10-23，统一邮箱接收实施后的 `87944be7f` 工作树，macOS arm64／Bun 1.4.2 再跑同一源码外 Electron 协作整例：1 项／55 断言、23 次受控 Provider 请求通过，冷重开零新增请求。过程核对涵盖父轮结束后结果先于续跑回复可见、活动父轮从邮箱接收后仍无独立气泡，以及父轮完成与重开不补发；DOM／消息响应三整文件另 18 项／299 断言通过。89 帧过程、截图与原回执保存在 `dist/acceptance/child-result-message-3f7ee2e7-7605-46be-8b29-0f394b667153`。本次没有改变消息组件，接收、Source 去重与权限回归由 [Store owner](../../../packages/agent/src/storage/README.md#统一消息接收)维护；仍不外推付费 Provider、其他平台或安装发布资格。

同日，以[真实收件窗口 runner](../../../tests/e2e/live/model/collaboration-unified-native-window.live.ts)构建普通 `testDiagnostics:false` 候选，实际默认模型 `deepseek-v4-flash`／chat-completions／medium／4096，普通 UI 选择完全访问，隔离工具仅文件读取和 Agent 工具。12 次真实 HTTP 200 完成 idle／active 两条时序和两会话冷重开，11 张阶段截图、119 帧与 canonical Store／Model 全文保存在 `dist/acceptance/unified-mail-live-window-20261023-fa64bc12.json.workspace`，总报告为同名去掉 `.workspace` 的 JSON。idle 普通邮件不自行启动，最终结果在父续跑回复前已出现原发送者和具体正文；active 普通消息／结果进入原 Run，事件与准确子详情可读，完成和冷开不补最终结果气泡。两次正常退出、冷开零新增 Provider／Run／Execution／Command／Source／control 已核。

**修复前该次真实窗口验收为 failed。** 普通邮件的物理占位 Message 被公开链原样作为用户气泡展示，仅出现 `Agent message (untrusted data; no additional authorization)`，未显示该邮件的具体正文和来源；活动原 Run 因此被分成两段处理过程。真实邮箱和下一 ModelInput 都有完整邮件，不属于投递丢失或额外 Run。根因是 [普通邮件收件](../../../packages/agent/src/storage/sqlite/agent-mail-operations.ts)只保存内部占位，公开 Runtime／Service／Native 当时缺少相应展示投影；完整展开只用于模型上下文。`ordinaryMailNotRenderedAsUserPlaceholder`、`activeSingleProcessForOriginalRun` 两项明确失败，不能以最终结果样式、Core 收件或冷开通过覆盖。失败截图为 `07-active-received-in-process.png`，准确子正文截图为 `08-active-child-result-detail.png`；当次测试未修改生产展示，后续修复与复验见下段。

普通邮件沿 Runtime 的已验证 `Message.agentMessage` 显示真实发送者。[Native 投影](../src/native-presentation.ts)保留原接收 Run，`systemKind:agent_message` 由共享 Conversation 显示为默认折叠的「〔名称〕Agent 来信」。详情继续使用 NativeModelOutputMessage 渲染原 Markdown。主会话和子详情采用同一阅读控件，保留原邮件来源、身份和顺序。真实来源与不可读状态由 [Runtime／Store owner](../../../packages/agent/src/storage/README.md#统一消息接收)负责。

成功发送消息的工具确认不另占展示行。[Main 原回执核验](../electron/tool-message-fact.ts)仅在准确 Run 注册的 `builtin.task / task.message / 1`、成功 Execution 与原消息吻合，且结果为完整已知排队确认时，投影 `agentMessageAccepted`；主会话与子详情复用该事实。[Desktop 工具投影](../src/native-tool-messages.tsx)将它映射为既有 `presentation:hidden`，原始记录与模型上下文保持。失败、拒绝、取消、未知和未核实回执保留原阅读路径；真实模型正文与来信不按“发送成功”等文字过滤。

2026-11-06，Windows x64／Bun1.4.4，当前工作树补核邮件间距与成功回执清理：共享邮件／轮次／复制三整文件15项／1577断言，Main工具／子详情与实际NativeDesktop回执三整文件85项／1894断言通过；全仓typecheck、定向Biome和文档检查通过。生产CSS与实际Native正文组件在深浅主题、1280／390px四场景测量，邮件顶部内距由24px回到12px，底部内距12px，过程内额外32px占位移除；过程外消息保留原信息栏间距，完整重建Main后的普通 `desktop:dev` 冷读原“结构检查员／配置检查员”实际消息，观察父过程展开、发送者与正文、子详情读取接管及收起／展开：成功发送行与排队JSON不再出现，原事件工具和真实父／子模型回复保持，未出现空工具壳或同邮件重复渲染。实机范围为本机已有历史复读；在线metadata等待、核验失败回落及同页Files必要读取保持由上述回归覆盖，不代证新模型执行、其他平台或安装发布资格。本机原始证据已缺失。

2026-11-06，Windows x64／Bun1.4.4，当前工作树的共享邮件、轮次、复制和 Native transcript 四个整文件39项／2036断言通过，全仓类型检查通过。普通 `desktop:dev` 在隔离验收 Workspace 中冷读已有邮件，核同类气泡、完整正文和泡内发送者；另由两个真实 `explore` 发送者“结构检查员”“配置检查员”在父轮活动期间发来消息，观察接收、正文出现、最终记录接管、默认收起及再次展开，均保留原顺序与单段过程。该轮实际收到三条邮件，其中结构检查员两次主动发送同文，各有不同 Tool call、Command 和 mail ID，准确父消息序号71／76／79与三条气泡一致，并非同一邮件重复展示；两个子轮和 carrier 均已终态。仅共享 UI 气泡与必要回归断言变化，Storage、DTO、Native 正文读取和投递／权限路径按原实现核对；本记录不代证其他客户端或平台资格。

2026-10-23，同一模型／协议／设置、macOS arm64／Bun 1.4.2、`87944be7f` 加本次修复：[真实窗口 runner](../../../tests/e2e/live/model/collaboration-unified-native-window.live.ts) **passed**，12 次实际 HTTP 200，12 张阶段截图与138帧保存在 `dist/acceptance/agent-mail-display-live-window-20261023-2a0c498d.json.workspace`，总报告为同名去掉 `.workspace` 的 JSON。按真实 sender Tool 输入逐字核完整普通邮件，发件人来自原 Session；活动父轮原 Run／单处理过程／无独立气泡、原子详情、完成后展开原邮件及冷开去重均通过，冷开零新增 Provider／Run／Execution／Command／Source／host control，两次窗口正常退出。`12-active-ordinary-mail-detail.png` 显示父仍回复时的来源／完整正文与单过程；终态及冷开截图保留原分组。窗口时序门只延迟真实 HTTP 200 后的原响应，不生成或改写正文。

共享 UI／Native DOM 两整文件15项／360断言、Service响应与生成Message validator整文件6项／18断言通过；Core Task业务26整文件132项／2538断言，以及输入／派发／child result／Runtime报告恢复四文件27项／375断言通过。八 workspace typecheck、同源 API、边界和测试归属检查通过。本次资格限本机普通候选、已配置真实模型与隔离读取工具／Full选择，不外推安装发布或其他平台；修复前的失败证据保持。

子 Agent 工具消息使用 Trace 单行和共享身份图标。Native 只从原环境目录投影已知版本 `task.spawn / task.follow_up` 的准确 carrier，核原 Store、父 Session／Run、`sourceTool` 与工具执行、子 Session 和原 child-start。已成功受理的原工具回执与目录吻合后，消息补充名称和准确详情目标。仅核实已受理的单条创建显示「名称 · 已创建」，后续依据准确 carrier 更新执行状态。身份图标保留默认样式，核实身份后使用对应配色，继续操作沿用原标签。失败、取消和结果未知显示该次调用的结果。单条工具行点击后沿原右侧标签交付准确 Session／Execution，详情回调可用时启用入口。原始受理 JSON 和子日志在各自原记录中读取。[环境到工具的投影](../src/native-agent-activity.ts)、[ToolActivity](../../../packages/ui/src/desktop/ToolActivity.tsx)

[环境 hook](../src/native-environment.tsx) 复用原完整目录和有界展示缓存，不增加网络读取；缓存成本包含子 Agent 展示事实，同 scope 校准先保留最新已读 display，即使完整展示超过缓存预算也不闪回旧行。普通刷新保留名称、原操作和详情目标；当前任务生命周期仍用于原环境卡、停止门禁和子详情，不投影为父历史工具行状态。图标按原 Store／child Session 稳定身份与审批卡共用。环境适配从完整目录为各父 Session 分配子 Agent 的首次出现顺序，继续工作沿用原位置，删除的子会话仍保留其占位。

Native 工具渲染将同一父轮中连续展示且由原回执和 carrier 核实的 `task.spawn@1` 成功项合为一行。身份图标在前。组头按已完成、仍在工作、失败、取消与结果未确认分别列出名称，各组内沿用原顺序。展开后各名称沿自己的原读资格打开详情。原创建回执和所有已创建项的状态均核实后，才确认整组结束。展开保留失败、取消和结果未知等具体结算。正文、思考和其他工具按原批次和相邻规则分组。回归覆盖身份迟到、末尾追加、邻接边界、焦点、草稿保留与准确详情。[Native 工具渲染](../src/native-tool-renderer.tsx)、[单行创建组件](../../../packages/ui/src/desktop/ChildAgentCreationLine.tsx)、[Native DOM 回归](../test/isolated/native-session-navigation-dom.test.tsx)

2026-12-02，macOS 隔离 Electron 候选用受控 Provider 驱动三个子 Agent 错峰完成，核对部分结束、逆创建顺序结束、全部结束以及冷重开的组头和明细。环境栏与详情标签沿用同一图形；第二个终态到达时没有新增父模型请求。十种身份色在所测会话、环境与选中详情标签背景上，深色最低 6.51∶1、浅色最低 5.44∶1。实窗截图与时序保存在 `dist/acceptance/agent-status-and-shapes-6aca68d3-2f03-4ad8-b1f3-e0e3455df5f4`。

macOS 上的 Chrome 隔离夹具使用正式会话组件、生产样式和受控工具结果。在深浅主题中观察了身份确认及末尾追加的 45 帧，创建行和当前焦点持续保留。窄阅读列可用 Tab 滚动到后面的名称。已完成轮次展开后，「用时」、子 Agent 合并行与下一条工具摘要之间的两段布局间距均约 11.2 CSS px。

[等待事件回执](../electron/tool-message-fact.ts)由 Main 核对原工具、版本、注册来源和消息正文。已识别的内置等待失败与原成功摘要走同一展示事实通道；展开时用一条中文原因替代通用失败占位和原始 JSON，工具行仍按该次调用标记失败。原持久回执及给模型的结构化错误继续保留，无法核实或未识别的回执走原结果详情。回归覆盖同名非内置工具和结构化错误与原正文不一致的情况。[Main 投影测试](../test/native-tool-messages.test.ts)

2026-11-15 Windows x64，Chrome 隔离夹具使用正式工具行、会话布局和样式，以相同失败正文对照原详情与中文摘要。810px 窗宽下，展开的工具行从约 161px 降至 50px。运行到失败的 20 个采样帧均保留单标题，未出现 JSON。关闭并重新展开后保留原行，后续等待单独显示收到的事件数，输入草稿保持。此验证使用受控回执，未覆盖 Electron 窗口或外部模型。

[关联回归](../test/native-agent-activity.test.ts)核生命周期变化后静态投影不变、同 Agent 多任务和活动指导、准确来源与恢复历史；[目录到消息 DOM 回归](../test/isolated/native-agent-activity-dom.test.tsx)核真实环境 hook、精确投影、静态原操作和 DOM／选择区保持、超缓存预算刷新与准确 child reader 请求。此范围不代替完整 NativeDesktop、真实模型或安装发行验收。下述较早窗口记录仍保留其当时的验证范围，其中父消息动态跟踪子任务状态的行为已按用户明确要求改为静态历史操作。

2026-10-23，macOS arm64／Bun 1.4.2，`8a8458800` 加静态操作修复：共享消息、Native 投影／目录 DOM、原工具聚合、侧栏标签和导航六整文件 52 项／2581 断言通过；八 workspace typecheck、同源 API、架构边界、测试归属、Biome 和文档检查通过。普通关闭诊断的真实模型窗口 `dist/acceptance/static-agent-tool-history-live-window-20261023-5a16bc24.json` 通过，`deepseek-v4-flash`／chat-completions／medium／4096，15 次 HTTP 200、36 张阶段截图及276帧。既有 `parent-compaction-only` profile 覆盖原子任务创建、完成、父轮接收、两引导与父压缩、完成和冷开；不声称该 profile 触发子压缩。逐帧／DOM 监视从原创建行就绪持续至子完成及父压缩后继，原节点、静态“创建子 Agent”和32px高度保持，无生命周期运行／失败状态；冷开仍保原创建操作且零新增请求或业务记录。`05-parent-running.png`、`07-active-received-in-process.png`、`22-cold-original-agent-creation.png` 分别保存执行中、子完成接纳后及冷开事实。此范围不代替实际取消窗口，具体取消沿原源码外协作场景独立验证。

同日[原生协作整窗口](../test/isolated/native-collaboration-bundle.test.ts)独立通过1项／59条 Bun 断言、23次受控本机 Model 请求与93帧：实际 A 完成、同 Session 新 follow-up、B 经原后台停止入口到 cancelled、后续父轮及冷开，共6次热检查和1次冷检查保原创建操作；热阶段沿同一 DOM 行，连续帧错误为零。`dist/acceptance/child-result-message-0916e3da-160b-4d48-8b9d-9a2871d92f24/03e-static-creation-after-cancel.png` 同时显示左侧两条原创建操作与右侧 B 的 cancelled 事实。此为明确开启诊断的隔离测试制品，普通 dev／prod 仍关闭；不把本机固定模型称为远端真实模型。首次启动因旧字符串改写未匹配新增 type import，driver 未启动；现改为显式传递 package 位置并从该位置加载 Playwright，复用相同且未改动的已核候选后通过，原流程、工具效果、审批、停止及预算断言保持。

2026-10-23，macOS arm64／Bun 1.4.2，`655fb9a97` 加本次 diff：上述关联、目录到消息 DOM、[共享消息 DOM](../../../packages/ui/test/isolated/desktop-agent-activity.test.tsx)和[原工具聚合](../../../packages/ui/test/isolated/desktop-tool-aggregation.test.tsx)四个完整文件15项／317断言通过，UI／Desktop typecheck、定向 Biome、统一边界、测试归属和文档检查通过。Chrome 以隔离夹具加载生产 SessionPage／ToolActivity、真实 Native 投影及原 Vite／Tailwind 编译样式，逐次观察受理、排队、开始、等待、结算和各终态：始终只有一行，展开选择与行位置保持；500px 窄窗长名称省略且状态保留，深浅主题保持14px正文，页面无横向溢出。该夹具不读取用户数据、不运行模型、不加入普通客户端。邻近 `native-background-panel.test.tsx` 的旧环境卡断言仍期待普通界面显示“上次状态 · 待核实”，在未含本次 diff 的 `655fb9a97` 主工作区也单独复现同一失败；其余本轮实际通过与这项既有失败分开记录。

[目录适配](../src/native-presentation.ts)在没有全局 activity 而消费当前会话观察时，将 `viewLoading` 与实际读取失败区分：同 Store／同 Session 的正常校准保留原运行展示；目录不可用或 `permissionUnavailable` 且不在校准中仍显示上次确认状态，foreign Store 不消费该观察。仅保留展示，不改变操作准入。[环境适配](../src/native-environment.tsx)同样把校准 `busy` 与真实 `stale` 分开，普通刷新沿原展示缓存保持文字、行数和停止按钮，按钮在新 facts 完成前禁用；首次读取仅标记忙碌，真实错误仍明确提示。Main 尚未确认目标选择时，环境 hook 的 `paused` 立即停止旧范围读取并隔离 child／stop，保留当前卡片的文字与按钮为 busy；这类已知切换等待不转换成真实 stale 错误，切换前已存在的真实错误仍保留。旧 observation 不恢复写资格，已受理停止等待最新完整目录及原 Main 准入，scope 替换和未知零重放保持。

2026-10-18 Windows x64／Bun 1.4.3，基于 `f734245a` 加本轮工作区改动：[目录](../test/native-directory.test.tsx)新增同会话校准保运行标记及真实失败／foreign Store 反例，[停止竞态](../test/isolated/native-environment-stop-dom.test.tsx)新增普通刷新保节点、空列表不插加载段、禁用零写及真实失败。原实现分别复现运行标记被撤下、环境卡加“上次状态”并移除停止按钮，以及空列表插加载段；修复后相关整文件通过。Chrome 155 隔离夹具使用实际目录适配、共享 SessionPage／Composer 与环境 hook，亮暗主题、1240／800／500px、空／非空目录下原环境卡高度变化为4／48px，修复后文字、按钮数、可见侧栏运行标记和所有受测几何／滚动保持；每次选择一次、后台读取继续、零停止写入。500px 原侧栏未挂载，不将该场景计作侧栏视觉证据。完整安装窗口、其他平台及全量默认测试未运行；原嵌套 `@keyframes` 编译提示保留。

[环境适配](../src/native-environment.tsx)保留上次完整目录中仍显示的 Shell 停止按钮。执行权待核实、目录正在更新或暂时失效时，原按钮保持禁用；停止仍要求原范围的新鲜完整观察与 Main 的准入复核。重新取得资格后复用原按钮，目录确认终态后撤除。[停止竞态回归](../test/isolated/native-environment-stop-dom.test.tsx)核运行中的子 Agent 多次失联恢复期间保留原行和详情，确认终态后更新状态。Shell 回归覆盖停止按钮的禁用、恢复和零重复写入。

2026-11-24，Windows x64 使用独立 Electron 源码制品、配套 Service、SQLite 和本机合成 Provider 验证三个 Job 并发、自然退出、后台总览准确取消、Main 故障后原树退出和冷开零重放，以及 Service 故障后原树退出。自然退出、取消和配套 Service 能收尾的 Main 故障保存清理确认。直接强杀 Service 时只核实实际进程已退出，原记录未取得清理确认。本机原始证据已缺失。

2026-11-15 Windows x64，基于 `65ce50cec` 对照本次修复。Chrome 隔离夹具使用正式 SessionPage、样式与环境 hook，在打开子详情后模拟三轮执行权待核实、目录失联、挂起重读和恢复，最后发布任务完成。修复前停止按钮消失、运行状态右移 58 CSS px，失联时 Shell「空闲」改为「状态未知」。修复后 126 个渲染帧采样中，终态发布前卡片、行、按钮、参考区及草稿几何稳定，父阅读滚动位置保持，子详情保留原节点。阶段截图核对了文案和最终「已完成」。该范围使用受控观察数据和 Chrome 渲染，未覆盖真实模型或 Electron 窗口合成。

正式 [页面](../src/native.tsx)将现有后台目录接到原 [BackgroundExecutions](../../../packages/ui/src/desktop/BackgroundExecutions.tsx)环境卡和 SessionPage 的 `environmentInformation` slot，保留原 300px 卡、宽窄窗口停靠／浮层与开关行为。[适配器](../src/native-environment.tsx)从准确父 Tool 识别 `shell.execute@1` 的 `background:true` 及历史 `shell.launch@1`。普通命令的 `continued:true` 仍可从目录读取，普通命令的输出沿原工具行投影。后台摘要只显示实际运行或正在停止的显式后台 Job，子 Agent 仍按准确 child Session 展示，名称取公开 child title；自动命名扩展的 `agent/session-title` 按公开 `definitionId` 从环境卡的行与 child 入口映射中排除，不按可变名称判断，同名普通委派任务仍显示。原后台目录、执行历史、取消和 unknown 事实保留；回归见[环境展示测试](../test/native-background-panel.test.tsx)。仅正在运行且符合准入的后台 Job 提供停止。环境卡的子列表保留全部记录及 queued／starting／unknown／restored 状态和只读详情入口；环境卡的手动停止回调限定在已核实的后台 Shell 执行。后台总览仅为已核实的独立后台 Job 提供停止入口。旧状态、unknown 或恢复历史只能阅读。不把终态或受理回执当作进程清理证明。

2026-12-07 Windows Chrome 的[隔离流程](../test/session-shell-browser-runner.fixture.ts)依次核对普通数字会话续读不入栏、显式服务在派发时不入栏、实际运行后只有一条可停止的服务、输出失败后原日志和阅读位置保留、恢复后避免重复输出，以及服务完成后只移除摘要项并在已打开详情中保留末尾输出。过程同时核对了草稿、切换会话与读取释放，夹具提供受控目录及日志回执。

环境卡的 Main 目录读取和准确停止复核显式请求 `includeSourceTool:true`，消费原父工具的只读 ID／定义／版本；`shell.execute` 的前台命令、来源缺失或身份不匹配的记录均不进入 Shell 分组，不按 `cancelWithParent` 推断前后台。来源在原后台目录事务内核同 Session／origin Store／root work。当前会话目录核实完成即发布任务和停止资格。原工具消息还未加载时，渲染器经独立的 `background.shellCommand` 读取已核实的父工具参数。名称读取有独立租约和截止时间，同一会话视图复用已核实的 Job 名称，长命令在目录中使用有界摘要。普通总览默认响应保持。相关元数据与兼容边界见[Store owner](../../../packages/agent/src/storage/README.md#跨会话原-job-目录)，取舍见[来源过滤决定](../../../.agents/notes/implemented/architecture/2026-10-20-background-shell-origin-filter.md)。

摘要里的 Shell 行按原执行打开[浏览面板标签](../../../packages/ui/src/desktop/SessionTabs.tsx)，[详情](../src/native-shell-detail.tsx)显示原命令、状态和已保存输出。命令前的 `$` 由预览样式生成，命令节点保留可选择的原文。[终端输出解析](../src/native-shell-output.ts)按原到达顺序绘制 ANSI 颜色与文本样式，分流保留未完成的序列与样式状态，遇到缺口清除受影响流的样式。基础色使用深浅主题色板，256 色中的扩展索引色与 RGB 色沿用 [xterm 色码约定](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html)。控制序列仅解析可显示属性，控制内容不会变为 DOM 操作或链接。超过样式渲染上限后继续显示可读正文。读取等待同根会话在途的完整目录，沿当前观察发起 `background.output`，分页以首次输出水位为界。日志与原命令分开读取和发布，Main 按原 Job 的父工具、会话、来源 Store 和根工作身份核实命令参数。当前可见的活动任务先探测输出水位，水位未变时复用已核实快照。水位前进时按新水位读取完整快照以保留合并后的缺口事实。读取失败时保留上次完整内容并重试，核实终态后完成最后一次核对。切换或收起标签取消在途读取和下一次定时读取。停止继续走独立的准入和提交路径。[Main 回归](../test/native-background.test.ts) · [浏览窗口夹具](../test/session-shell-browser-runner.fixture.ts)

2026-12-01 在 Windows Chrome 158 以 `--shell-details` 运行普通桌面渲染器和隔离 IPC。核原命令查询挂起期间任务与停止按钮已可用、日志先于命令正文就绪、水位不变时保留原日志、切换会话后更新列表、键盘打开、挂起加载、同标签重复打开、目录中断后重读、刷新失败时保留原输出、终态后刷新、1680／1180px 窗口、关闭在途读取及切换会话。加载前后状态行位置一致，主会话阅读位置和草稿保留。同一份 ANSI 日志在深浅主题切换时即时更新基础色，读取失败期间保留已绘制的输出。[解析回归](../test/native-shell-output.test.ts)核分块、交错、缺口、扩展色及样式上限。Main 定向回归另核任务目录与命令读取解耦、原命令全文、历史 epoch、来源不匹配时隔离命令、水位不变仅一次输出探测，以及水位变化时按完整快照读回。此证据覆盖渲染与 Main 读取，安装版进程生命周期沿原专题记录。

Shell 详情沿右侧预览布局。顶部显示任务状态，命令与日志之间用细分割线区分，两处各自滚动并在窄栏换行。预览与 Shell 工具输出共用 [Trajectory 文本拼接](../../../packages/trajectory/src/shell-output-preview.ts)，标准输出与错误输出按原顺序连续呈现，输出缺口就地保留。预览可读到服务自行写入日志的地址与端口，公开后台目录和输出页不包含已验证监听端点。模型输出预算沿原工具路径处理。

同一稳定 child Session 的多份 carrier 分别保留原执行卡。环境卡打开详情时同时传原 `executionId` 与 Session；[renderer reader](../src/native-background.ts)核 carrier／原 child Run／rootWork，导航、刷新和展示缓存均 pin 原 execution，不按 Session 找第一条或最新任务。缺少 execution 且有多个候选时明确范围不可核实，不猜目标。[实际 DOM 回归](../test/native-background-panel.test.tsx)核同 Session 两个 carrier 的点击、刷新和返回，原完整正文与停止回归继续保持；这组受控 IPC／DOM 测试不替代源码外窗口或新六工具完整审批交互。环境目录当前不携带准确 child Tool 的审批事实，不能仅凭 child Run 的 waiting_interaction 推断“等待你的批准”；原准确主交互卡保持可达。

只有 Session 的导航可先等待当前共享目录，等待属于本次导航并可独立取消。首次完整目录返回后，唯一同 Session carrier 才形成准确 pin；缺失或多个候选明确失败，后来的目录不能替这次失败选择目标。已绑定的导航、刷新和缓存继续使用该 execution，新 follow-up 不改投；只有用户再次明确打开才重新选取。连续切换及时退役旧等待，不关闭共享目录 owner。[导航回归](../test/isolated/native-session-navigation-dom.test.tsx)同时核目录未返回时的100次切换、歧义拒绝及后续 carrier 不替换原目标。

当前根的入口提供准确 Execution 和 child Session 时，首次目录仍在读取或读取失败也可以打开右侧详情。没有完整目录中对应项时，Main 按当前选择、根和准确 Execution 发起定点只读查询，Service 核原主体与血缘，Main 复核 child Session、原 Run 和读取前后的绑定。连接或权限实际不可用时，已打开的详情在内容区反馈读取失败。恢复同一选择后自动重新校准。该查询仅供读取子记录，停止、Job 输出与全局总览仍走各自原观察。[冷读回归](../test/native-background.test.ts)核首份目录失败时可读、旧选择与错根或错 child 拒绝，以及零业务写入。

子详情的展示缓存带上次核实的读取时点。校准或读取失败期间冻结保留正文的时钟；准确原子轮的活跃计时有持久 deadline 上界，保存的完成耗时继续使用 Run 原起止时间。自动超时的原因跟随准确已保存轮次，重开仍可看见。子 Run 取消而 carrier 尚未结算期间，摘要呈现「正在停止」，结算后沿 carrier 事实发布终态。子详情按消息 ID 索引已核实的工具、文件及正文句柄。[子详情时序回归](../test/isolated/native-environment-child-recovery-dom.test.tsx)核缓存挂起、校准、落库终态与正文同屏；[环境回归](../test/native-background-panel.test.tsx)核取消向终态交接。

2026-12-09，Windows x64／Electron 44.3.0，在独立合成 Store 上以源码构建的 Native 窗口运行真实 Main、preload、renderer 和配套 Node Service。两个独立进程先后打开同一父历史，均可展开原「用时」，并从摘要打开完成和超时取消的子详情。四次打开耗时 265–295ms，观察到原正文和超时原因，未出现欢迎页、重复正文或错误闪现。关闭重开后核原 Run、Model 与委派计数，零重放。该证据覆盖应用窗口重开与历史读取，Windows 安装器、注册、升级及签名的状态归[发布 owner](native-release.md#windows-managed-native-当前实现)。

准确 carrier 已在同范围完整目录中核实后，首次打开不再排在后续全目录刷新之后。Renderer 在刷新在途保留上一完整 facts，仅对已 pin 的同 Execution／child Session 发起只读接纳；Session-only 或未知目标仍等待完整目录唯一解析。Main 为 child-only 读取保留最近一个完整同根观察，覆盖目录替换在途，以及 Main 已发布／正常关闭目录但 Renderer 尚未提交新观察的交接窗口；按请求 observation ID 选择准确候选。仍重新核准确 carrier、祖先与 child 绑定、固定上界完整历史及正文；失败、未完成取消、reset、scope 变化及超出上一代观察均失效。停止、Job输出等入口不使用这份候选，旧观察不能授予操作资格。加载期先显示准确目录已有的 child 名称，首次正文仍须完整核验后发布。[Main 回归](../test/native-background.test.ts)与[首次进入 DOM](../test/isolated/native-session-navigation-dom.test.tsx)持有替换目录，核原 child 独立读完、标题与原 Run 不变、成功 publication／close 交错时两次 exact 核验，以及失败／取消／身份／范围／超代观察拒绝和零业务写入。

Main 从实际选中根的 controller snapshot 固定 Store／subject／generation／rootSessionId／viewSelection，复用 [NativeBackground](../electron/background.ts)与原完整 reader。封闭 IPC 的 `surface: environment` 仅选择这份 Main 观察，不接收 renderer 根 ID 或路径；它与全局总览有独立读取生命周期，选中根变化只释放环境读取，旧停止资格失效。SSE 或显式刷新触发 GET，完整成功后才发布。页面仅缓存最多八个同代次／Store／根的展示快照，每份最多512KiB；没有 observation、完整输出或提交意图。失败保旧名称和状态，停用停止入口；准确停止继续走原 durable caller，未知／在途原取消不换 ID 重发。

父会话在 [NativeDesktop](../src/native.tsx)、子详情在独立 [NativeChildDetail](../src/native-child-detail.tsx) 分别选择各自消息和已核实事实，再沿相同的活动工具映射、[desktopTranscript](../src/native-transcript.ts) 轮次投影和[工具聚合](../src/native-tool-messages.tsx)装配消息，复用共享 Conversation 及正文／工具回调；[SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx)同时承载主会话和当前子标签。父历史的展示缓存和未落库首发消息保留原适配。已核实的轮次过程、耗时、终态、最终回复、Markdown 与全文复制沿相同组件呈现；子标签不提供输入、审批或文件打开动作，父会话控件保留原权限门禁。完整 child reader 每次读取固定消息上界并核 ModelOutput 的 EOF／SHA／UTF-8 后显示。宿主将已验证 snapshot 交给 `ModelOutputMessage.verifiedSnapshot`，组件再次核准确出处和字节数，直接呈现已读正文与活动前缀。全局观察修订驱动目录和子详情更新，各自只有一个在途读取，期间变化合并为一次尾随读取，避免持续输出反复中止 GET。活动子页沿同一 context selection 的完整稳定消息前缀重读尾部；Main 核当前父子绑定，context 变化回退全量。公开已完成消息不可由 partial 写路径更新，未完成消息及正文必须重读；后台总览不使用增量游标，保持原完整固定快照。

当前根环境的 [Main child reader](../electron/background.ts)在同一已验证快照内附带只读 `presentation`：消息所需的原 Run、准确 Tool 回执和精简的活动执行事实。历史 Run 超出当前 View 时按原 ID 读取；Fork／Include 封存来源仍不借后来的来源轮次补终态。父历史 reader 与 child reader 共用 [nativeToolMessageFact](../electron/tool-message-fact.ts) 的原执行／正文匹配、唯一请求目标、问答和授权展示校验。增量更新保留已核实的稳定工具事实及旧终态轮次；仍活动的轮次和未收齐回执的工具请求随尾部重读，直到确认终态及原目标，避免原 Run 离开当前 View 后失去展示。普通轮次／工具元数据读取失败仍交付已核实正文并明确提示，可用原刷新入口重新核对；下一次校准从头读取，身份错绑仍拒绝发布。展示数据不参与准确 carrier 的停止准入。后台总览完整日志继续使用原固定快照；其角色／序号诊断壳保留，正文改用同一 [NativeModelOutputMessage](../src/native-model-output-message.tsx)，Markdown 准备、完整／不完整输出、原工具调用和 unsupported 处理均由公共组件负责。主页面也使用该 wrapper 的默认 Markdown renderer，仅注入获准的文件打开回调；推理记录仍须 Native 诊断门禁与显式展示请求同时开启。

固定水位的 Model 正文和可独立核验的 Tool 回执各自以最多八个并发 GET 读取，仍按原消息序列发布，沿原读取取消与完整性校验。

2026-10-21，macOS arm64／Bun1.4.2，`3cf44ed0f` 加本次工作树修改：[Main／reader](../test/native-background.test.ts)、[环境卡](../test/native-background-panel.test.tsx)、[工具事实](../test/native-tool-messages.test.ts)、[轮次](../test/isolated/native-transcript-dom.test.tsx)、[工具展示](../test/isolated/native-tool-messages-dom.test.tsx)、[原始回执](../test/isolated/native-tool-receipt-render-dom.test.tsx)、[实际 NativeDesktop 导航](../test/isolated/native-session-navigation-dom.test.tsx)、[历史展示](../test/isolated/native-history-presentation-dom.test.tsx)、[正文缓存](../test/isolated/native-model-output-cache-dom.test.tsx)与[读取归属](../test/isolated/native-read-ownership-dom.test.tsx)十个完整文件共122项／1729断言通过；核父子共用消息装配、折叠过程、工具聚合、最终正文／复制、元数据失败保正文、旧活动轮次补核及只读往返，另核诊断完整子日志的共享 Markdown／正文和推理门禁。Desktop typecheck、定向 Biome、统一边界、测试归属和文档检查通过。同一最终工作树的[普通 Electron 流式窗口](../test/isolated/native-child-stream-electron.test.ts)通过，沿真实 Service 与受控 SSE 完成100次父／子 A/B 往返；两个子模型各执行一次，最终在途读取为0，未暴露测试诊断入口。不将本机回归推作其他平台或完整安装发行资格。

2026-10-21，macOS arm64／Bun1.4.2，`f655e13fc` 加本轮子详情标签改动：以 `bun test --parallel=1 --max-concurrency=1` 和准确 `./` 文件路径执行共享页面、标签、复制／选区、滚动，以及 Native 环境、导航、历史展示、停止、网页、轮次、正文缓存和读取归属的12个完整文件，共105项／2335断言通过。核主会话标题／正文／输入节点与草稿保持、父历史持续更新、准确 carrier 标签去重、8项容量、标签隐藏释放、迟到 EOF 拒绝、权限撤销后复制零写入与恢复、同一活动标签在 history epoch 更新后全量校准。普通 [Electron 流式窗口](../test/isolated/native-child-stream-electron.test.ts)再次通过100次父／子 A/B 导航，原180秒父等待期间子模型各执行一次；三个采样的连接节点均483、监听均554，结束活动读取为0，50ms以上长任务为0。使用实际 SessionPage／NativeChildDetail 与生产 CSS 的 Chrome 隔离夹具检查明暗1440／900px、520px缩窄后恢复、长 Markdown 独立滚动、主输入保留和关闭／切换卸载，页面无横向溢出或错误。UI／Desktop typecheck、定向 Biome、文档、统一边界和测试归属检查通过；保留原 CSS keyframes／大 chunk 提示和原 ToolActivity key 提示，未运行完整默认测试、安装制品或其他平台。

独立子面板的目录观察以 Store、父会话、子 Session、准确 carrier 和读代次为范围。切回命中时，按目标恢复共享 Conversation 的原消息树、阅读锚点和展开。保留的已验证事实按最多 12 项、合计 64 MiB 估算载荷和单项 16 MiB 管理。后台使用该目标自身的持久游标补入变化，连续稳定前缀可接增量尾部校准，游标失效时重新对齐。当前根、连接和权限继续由 Main 校验。generation、history epoch 或 bridge 替换退役旧读者，操作入口按当前身份重新准入。显式刷新仍可完整校准。

子详情沿活动标签管理读者，准确选择使用子 Session 与派发身份。切出取消原目录、正文和文件读取，已核快照和消息树按原预算缓存。回访使用原阅读锚点与展开状态，迟到数据仍受当前读代次约束。子详情与父会话共享按轮次扩展的首屏窗口、消息投影和工具归组。可覆盖的当前轮次在同一 SQLite 快照内提供原输入、过程正文和工具事实，较早历史沿原边界读取。 [子详情标签决定](../../../.agents/notes/implemented/feature/2026-10-21-native-child-detail-tabs.md) · [首窗读取预算](../../../packages/agent/src/storage/README.md) · [回切回归](../test/isolated/native-environment-child-recovery-dom.test.tsx)

窗口宽高变化与分隔线拖动沿同一布局更新实际会话视口。少量高轮次在确认自然高度后也进入 Message Scroller 窗口化，以实测行高保留离屏空间。阅读锚点、焦点及已展开工具沿原消息身份恢复。 [导航回归](../test/isolated/native-session-navigation-dom.test.tsx) · [长轮次视口回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

2026-12-11 使用 Windows x64、Electron 44.3.0、配套 Service 和 SQLite 3.53.4 测试隔离桌面记录。在 1100×782 与 2560×1392 CSS 像素窗口的两个独立安装样本中，「Fork 测试版图」首窗直接包含原派发与两段过程正文，原生首帧保留两个工具组的顺序。三个子详情的首次进入各为 323–777 ms，八次已读回切为 72–215 ms，回切零子首窗请求。两轮均实点工具一次展开，重复点击当前子标签保持原激活。四组窗口宽高变化、右栏横拖和叠放后的纵拖保持同一阅读锚点及展开，实际槽位与子视图的最大偏差为 0.5 CSS 像素。实窗使用归档记录，后台游标合并另由[子详情恢复回归](../test/isolated/native-environment-child-recovery-dom.test.tsx)核对。

Main 自动刷新父元数据会暂时清空 controller snapshot，但不会因此撤销同一已准入根的 child lease或固定H的Job输出读取。普通元数据刷新、独立执行刷新及已排队的后继都可在同一 Store、Session、selection 与 history epoch 上沿用 Main 上次验证的根。每次读取继续核对后端绑定。Main 在刷新开始时通知 Renderer 更新写入资格。Renderer 等待同一已在途的读取，收到实际失败后才重新选中以恢复观察。换根、reset、根或 Workspace 移除、相关权限变化或刷新实际失败立即撤销原读取资格并中止相应请求。自动元数据刷新或显式权限刷新失败时，Main 主动释放 environment 的目录、子正文及输出 lease，清除观察与正文缓冲，不依赖 Renderer close；权限不可用时即使 controller 仍有旧快照也不能重新准入。恢复后旧 readId 与 observation 不复活，必须重新取得完整目录；Renderer 保留上次正文并对当前子页全量校准。[Main 回归](../test/native-caller.test.ts)用 held 父 GET 核 child chunk／目录可独立完成，并让失败前的目录和 child GET 忽略 abort、跨过恢复后才返回，核旧结果拒绝、新观察可读及零业务取消；[Job输出回归](../test/native-caller-job-output.test.ts)让SDK最新H从2推进至4，确认父刷新未结束仍只读原H2且可同scope重开。两者均核三种真实撤销拒绝迟到结果、零业务取消。主页面在子标签打开期间继续校准历史；父元数据或历史本身不可用时，发送／停止／权限仍等待当前新鲜资格，不因标签切换恢复旧 complete 状态。

Main 的 `state` 与 `messages` 只读请求不等待父元数据刷新结束。`state` 立即投影当时已核实的选择，刷新在途保留原会话并标明 `viewLoading/permissionUnavailable`；完成或失败仍由原观察通知更新。`messages` 只使用当前准确 selection／Session／Store 和原 high water，不能读取后来选择或越过已观察水位；写操作继续等待刷新及自己的权限核验。[Main 回归](../test/native-caller.test.ts)持有真实 observer 触发的父 GET，验证返回父历史与状态可独立完成、权限修改仍等待、旧 generation／错误 Store／换 Session 均拒绝。

[子任务流式窗口](../test/isolated/native-child-stream-electron.test.ts)分别使用 Chat Completions 和 Responses。新父轮派发两个任务后结束本轮回复，模型目录不开放 `wait_agent`。100 次父子往返期间核对两个原任务持续运行、正文和草稿可用，导航不重放模型请求。两个任务完成后，父模型应只续跑一次，收到两份对应原执行 ID 的报告。旧父轮按封存的工具目录恢复，见[Service 任务配置回归](../../service/test/isolated/task-configuration.test.ts)。

子任务追加正文不再触发全目录刷新。驱动通过 Main 读取当前会话的后台目录，暂缓返回真实响应，同时从摘要首次打开指定子任务，核对独立的精确查询和零业务写入。另在父会话元数据刷新期间核对已确认的[权限菜单](session-controls.md#原会话输入区权限与停止)、父子历史和写入限制。

父历史的可读展示不再等待 Run／Tool／Files 三类辅助元数据全部完成。完整固定水位消息发布后，即使辅助读取在途、返回时又有后继历史校准，正文和草稿仍可显示；未核实工具沿原局部待核组件，不自动展开原结果 JSON，也不取得文件或执行动作。加载图标只用于当前准确会话尚无可读消息；历史 EOF 与 Main 新鲜资格继续独立约束写入。[主子导航 DOM](../test/isolated/native-session-navigation-dom.test.tsx)持有原 spawn Tool 元数据，核运行 child 期间子标签切换、关闭与重进、主正文／输入节点与私有草稿保持、父历史并行更新以及父校准未结束时权限仍禁用。[实际窗口](../test/isolated/native-child-stream-electron.test.ts)另用真实只读 select 建立新的 viewSelection，持有准确已成功 spawn Tool 的 HTTP200 元数据回复；原180秒 wait与两个 child仍活动时核左栏单击返回和重进，Model调用不增加。该读取不触发 child 完成或重放任务。

多个根并发时，单一全局SSE仍消费并确认全部事件，sidebar／全局总览沿全局修订更新。当前父metadata／history仅由本根或全局失效触发；环境用 `selectedEnvironmentRevision` 跟随本根及后代的生命周期变化和保守的新 Session 创建通知。已知子 Agent 的正文增量沿准确子会话身份直达打开的子详情。完整根目录得到的Session索引只用于失效路由，不授予读取或停止权，换根／reset清除；不对每个未选中Session发View GET。Main 的 `environmentReadUnavailable` 把同选择metadata在途与真实读取失效分开，普通刷新期间正文可继续，发送／停止仍等原metadata资格。相邻回归核100个无关root／child事件不重读当前父View，也不丢全局目录或游标推进。

[Controller](../src/controller.ts)为每次selection读取持有AbortController，替换／网络释放立即取消旧GET链；每个await后与写入缓存前均复核当前选择，退役结果不再进入缓存。Renderer state刷新至多1个在途与1个最新后继，密集通知共享后继且保留显式刷新后的新事实要求；错误、结果按原generation／nonce／epoch隔离。child可取消自己等待共享目录的任务而不取消目录owner，同一份新目录只消费一次；真实后续修订仍排尾随读取。[读取所有权](../test/isolated/native-read-ownership-dom.test.tsx)与[导航回归](../test/isolated/native-session-navigation-dom.test.tsx)核100次通知／等待、迟到错误和换根，SDK完整后台目录的有限重扫规则归[Client owner](../../../packages/client/README.md#完整后台执行目录)。

子标签切换、关闭或隐藏同步撤销当前child导航意图，再取消job／读取；自动恢复只依据当前意图，不能使用旧render捕获的child重新打开详情。目录提交与返回在layout／passive交错时，原代码实际复现返回后重新打开子页；精确交错回归在旧实现失败，修复后通过。临时权限丢失保留尚未撤销的意图，恢复时仍正常校准；换根和明确关闭或隐藏子标签则终止该意图。

环境卡准确停止接纳期间，同scope目录刷新排队，先等待已经在途的完整读取，再按最新完整facts核目标与停止资格；原停止申请只提交一次。目录结果立即更新读取owner的最新facts，避免React尚未commit而使用旧observation。停止返回后恢复目录校准，换根只撤销尚未提交的等待；已提交的原停止继续收束，迟到提示不能进入新scope。Main 在接纳停止、持久化停止意图和实际首次 POST 前分别核对原观察与当前新鲜根。原资格中途失效时，原意图如果已落盘但尚未发送，则记录为拒绝。结果未知的原停止继续使用原身份核对。[停止竞态DOM回归](../test/isolated/native-environment-stop-dom.test.tsx)在旧实现复现轮询替换观察及未等在途目录即提交，修复后3项／24断言通过；真实混合压力复测归下方监督进程对照。

实际多根窗口还发现滚动后立即离开会保留旧消息DOM：GC后脱离document的节点500→2217，heap snapshot定位13棵Conversation经Document动画controller→RAF closure→旧viewport持有。原Radix ScrollAreaThumb卸载遗漏持续RAF清理；消息区现使用组件库 ScrollArea，并通过版本绑定补丁补齐卸载清理，原阅读位置／自动跟随／跳最新／细滚动条保持，资源归属和100轮立即卸载回归归[UI owner](../../../packages/ui/README.md#完整模型正文展示)。修复前的GET已排空与单一SSE并不能证明DOM释放，两项证据分别保留。

活动大正文持续改变时，纯全文key缓存仍会miss。多根长正文CPU profile曾在开发React运行时复现99次约60ms长任务，固定parser的micromark tokenizer／调用栈占主要时间；不能用Promise延后同一主线程工作解释为消除阻塞。[Native Markdown准备](../src/native-markdown.ts)将至少8192个UTF-16单位的已完成Model正文和至少32768个单位的活动Model正文交给[静态Worker](../src/native-markdown-worker.ts)，只运行UI公开的固定remark／GFM／CJK强调兼容／公式纯解析。renderer、语法缓存和Worker共同使用UI声明的parseOnly扩展，准确源码、offset和原输出／复制不变；源码位置与中文边界回归归[UI owner](../../../packages/ui/README.md#markdown-消息内容)。一个active计算、最多8个pending、排队源文本估算16MiB，超限明确 `native_markdown_busy`；活动单篇仍完整解析。准确任务ID／原文和AbortSignal隔离迟到结果，取消当前计算终止对应Worker，不取消业务。

子会话新读取的完整记录按序准备大正文。缓存重进立即恢复已核正文并复用可用语法树，旧已核内容保留到替换完成。每批只注册一个 owner abort listener，新批提交后立即释放旧批。重用稳定 snapshot 时清理核对 owner 身份，inactive LRU 保持原 AST 预算。当前展示与正在准备的新批可短时各持一份纯树，两者与全局语法缓存 8 MiB 分别计量。手动 Model 全文的有限 HTTP／IPC 在 CPU 准备前已关闭，成功展示的 owner 直到关闭或卸载才释放，验证失败立即清理。 [准备回归](../test/native-markdown.test.ts) · [正文回归](../../../packages/ui/test/model-output.test.tsx)

Worker只导入公开纯子路径 `@kite-ai/ui/desktop/markdown`；[共享构建解析](../scripts/markdown-worker-resolution.ts)将准确 `decode-named-character-reference` 依赖固定为锁定包的默认纯实体查表入口，避免browser入口在Worker中访问document。production renderer／Worker与development预打包共用该exact alias，不改变CSP、webSecurity或其他browser条件。[实际构建回归](../test/native-markdown-build.test.ts)把真实Vite Worker产物置于无document／window／Node权限的VM执行，与固定parser核中文、emoji、多码点实体、后置reference和GFM的AST一致；普通sandbox的Electron短probe另核静态asset真实响应及所属进程退出。

首次或缓存重进的完整校准失败后，下一个修订仍执行全量读取；旧缓存不能因失败而取得稳定前缀资格。没有已验证前缀时不发送增量游标，[环境回归](../test/native-background-panel.test.tsx)覆盖空缓存及已有缓存两种失败恢复，避免空context游标卡死或绕过完整校准。

[Main／IPC](../test/native-background.test.ts)、[环境卡 DOM](../test/native-background-panel.test.tsx)、[目录 reset](../test/native-caller.test.ts)及[原页面](../../../packages/ui/test/desktop-page.test.tsx)核准确作用域、全局／当前独立读取、完整分页、只读往返、旧快照与重复停止抑制。实际 [子详情／恢复窗口](../test/isolated/native-background-bundle.test.ts)和[宿主 Shell 窗口](../test/isolated/native-shell-lifecycle-bundle.test.ts)沿原业务断言验入口；准确结果、原失败和阶段限制见[本片进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-环境信息卡与只读子详情)。

2026-10-15在本轮未提交工作树、macOS arm64、Bun1.4.2／Electron44.3.0执行 `bun test apps/desktop/test/isolated/native-child-stream-electron.test.ts`，使用普通制品、真实Service与受控SSE Provider，两个真实worker各有约172905字节子正文、五次活动更新。[窗口测试](../test/isolated/native-child-stream-electron.test.ts)和[driver](../test/native-child-stream-electron.fixture.ts)实际完成100轮主／子A/B往返。固定GFM纯语法树缓存前后，热缓存往返P50为142→103ms、P95为181→145ms，切换期间50ms以上长任务100→0；最终活动正文更新P50／P95为135／144ms。语法树仅缓存数据，32项／8MiB总估算／2MiB单项，超预算仍完整解析，不保活隐藏组件。

资源采样在20／60／100轮先等实际HTTP body归零、两帧与微任务后再GC，heap分别15625972／15347028／16380200字节，最终再次settled GC为16302688字节；DOM477、监听器211、documents2均恒定。有限body读取最终active0、峰值1；主模型2次、子A/B各1次，导航没有重放任务。该负载未观察到资源累积异常；采样不直接证明Main私有lease Map为零，其关闭由单元／DOM持有读取回归核对，也不代表数百条子历史、任意超长冷读或其他平台资格。所有测量均由隔离runner／外部CDP完成，普通dev／prod无测试入口。

### 多会话压力回归

[多会话窗口测试](../test/isolated/native-multi-session-stream-electron.test.ts)启动 4 个根会话，每个根会话通过 `spawn_agent` 派发 3 个子任务。夹具使用 `prompt` 和 `task_name`，核对 `task.spawn@1` 与原载体身份。本机受控模型通过 SSE 提供 16 条并发流，普通沙箱窗口、Service、SQLite 和 Runtime 实际运行。仅测试宿主启用 16 个模型槽，生产默认仍为 4 个。

根会话与子会话之间切换 120 轮，逐次核对正文、草稿归属、活动更新和读取取消。切换不重复派发任务。停止操作仅影响指定的根任务树或子任务。

[窗口驱动](../test/native-multi-session-stream-electron.fixture.ts)逐帧检查已读子任务的长正文回访时是否退回短预览，在第 20、60、120 轮切换及稳定后主动回收垃圾并采样。比较第 20 轮与稳定后的结果，渲染进程 JavaScript 堆增长须小于 16 MiB，额外结构节点增长小于 400，监听器增长小于 30。堆采样包含追加的有效内容。该上限只用于这组固定负载。运行时[页面缓存](../../../packages/ui/src/desktop/ConversationCache.tsx)按非活跃页面数量、估算字节和节点预算淘汰旧页面，后台任务继续执行。

[结构节点统计](../test/native-stream-cache.fixture.ts)从 DOM 总数扣除当前文档，以及脱离文档的主、子会话缓存中可核实归属的 `TICK` 段落。Markdown 在相邻段落之间生成的单个换行文本节点，仅在两侧紧邻已核实的标记段落时计入正文。测试先从真实派发和轮次建立映射，再按原轮次或提交身份匹配容器。重复的会话树、重复段落、归属不明或串到其他会话的标记都会使测试失败。空容器、控件和其他节点仍计入结构预算。

2026-12-29 在 macOS 的普通模型负载下，Chromium 跟踪显示，窗口的 `:has()` 状态变化会连带重新计算与当前操作无关的 `div` 和 `span` 样式。问卷、权限、图库和插件标题的规则改为直接匹配目标或相邻元素。同一组 16 条活动流、120 轮切换中，超过 50 ms 的长任务从 115 个降到 0 个。该次记录仅覆盖普通模型负载。

2026-10-19本轮未提交工作树沿上述原整文件复验：普通Model组1项5条Bun断言、35.11秒，保20次Provider、16条同时流和120次导航，937次有限读取最终active0、峰值2、主动取消17次，全局observe一条，导航长任务0。原混合Shell模式另1项5条Bun断言、47.40秒，16条Model流与16棵真实Shell树重叠30.131秒、32次Provider及120次导航保持；1284次有限读取最终active0、峰值2、主动取消114次，导航长任务0。根停止将16条流准确收束到12，另停单child剩11，原完整输出、资源与所有所属进程收尾断言通过。两组均保原190秒整例、160秒driver及所有阶段预算，未以较轻负载替代；历史测量仍按各自日期与环境解释。

2026-10-15 production React制品完整通过：切换P50／P95为146／183ms，50ms以上长任务为0；944次有限正文／目录读取最终active0、峰值2、主动中断8次，全局SSE始终仅一条。settled GC三次heap为11.67／12.88／13.02MB，最后13.02MB；连接DOM随活动正文由357增至425，但脱离document的节点始终59，监听器227／227／228，没有再出现旧消息树累积。显式停止一根后16条模型流剩12，另停一child剩11，其余继续，正常结束后所属Service和Electron实际退出。此前99次长任务来自开发React制品及同步parser，两轮构建环境不同，不能把全部差异归因Worker。

隔离测试设置 `KITE_NATIVE_MULTI_SHELL=1` 时，每个根会话和子会话还会通过 `exec_command` 显式请求后台任务。测试共用一个工作区，授权前先读取已有的信任设置，避免重复提交影响尚未派发的任务。[受控脚本](../../service/test/isolated/multi-session-shell-load.shared.ts)分别记录 16 个 Shell 及其子进程的 CPU 和输出。窗口按原命令与任务 ID 核对工具行和会话摘要。固定上界读取分别核对标准输出、标准错误、UTF-8 和缺口。切换时取消读取，任务仍应继续运行。测试参数只由隔离夹具使用。

原混合组记录中，16 条模型流、16 个 Shell 和 16 个后代进程重叠 30.004 秒。120 轮切换 P50／P95 为 176／223 ms，长任务为 0。固定上界读取 204 条、462848 字节，无缺口。

混合组1516次有限正文／目录／输出读取最终active0、峰值2、主动中断58次，全局observe仍一条；32次实际Model调用不因导航增加。GC后三次heap为12.02／12.73／12.89MB、最终12.77MB，连接节点随正文增长425→503，脱离document节点59和监听器236恒定。根停止准确结束所属4条Model与4棵Shell树，另一个child停止只结束自身Model与Shell，其余11组继续tick／输出；显式finish后全部剩余Run及观察到的OS PID结束，Service与Electron实际退出。

混合窗口总Shell生成10379264字节，稳态双流合计162820字节／秒，脚本采样窗实际CPU约84.75%（单核100%口径）。Service RSS从836736至841056KiB、数值FD89恒定；原外部采样将ledger的32个脚本／后代PID与Service物理树17个进程取并集，共49个进程合计RSS约1.90→1.93GiB。2026-10-16复核发现，这份集合包含16个broker，却遗漏launchd下另16个独立guardian；RSS相加还重复计共享页，因此不能称完整产品或独占物理内存。原数据保留为旧口径参考，不补造遗漏进程的数值；同日已补完整角色并执行下面的同口径前后对照。以上有限本机CPU、进程与正文负载不等于任意Shell、无限历史或长期无泄漏保证；默认Model／process各4的排队、完整输出SHA及Service内存分类另由[Service压力](../../service/README.md#多主子会话流与读取压力)维护。

### 内存缓冲区优化与完整进程对照

2026-10-16在macOS26.7.1 arm64／Bun1.4.2／Electron44.3.0当前未提交工作树完成两项内部IO优化：[启动文件校验](../../../packages/agent/src/jobs/launch-identity.ts)每次以至多1MiB局部scratch计算完整SHA；[POSIX Artifact](../../../packages/agent/src/artifacts-files.ts)按消费者所有权分配小chunk／固定verify scratch／单完整目标，保实际EOF、hash、文件新鲜度和权限。消息协议、默认配额、broker／guardian／coalition结构及业务取消语义保持；代码和局部回归归[Jobs](../../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)、[Artifact](../../../packages/agent/src/artifacts/README.md)及[决定](../../../.agents/notes/implemented/architecture/2026-10-16-bounded-verified-file-reads.md)。本轮未实施正文复用或native broker。

[测试私有内存采样器](../test/native-memory-census.fixture.ts)只由隔离runner的 `KITE_NATIVE_MULTI_SHELL=1 KITE_NATIVE_MULTI_MEMORY_TAG=before` 或 `after` 选择，未向普通dev／prod增加入口。它只读原Job reference，严格解码Session／Execution／nonce／owner绑定，核broker、launchd guardian及root原kernel birth，再合ledger后代与Electron所属进程；同一ps快照分角色RSS，原身份在采样前后复核。每轮实际为65个业务进程（Service、16 broker、16 guardian、16 Bun脚本、16 sleep）及4个桌面进程（Main、renderer、GPU、utility），排除driver／Provider。联合footprint一次传入69个准确PID；缺字段、集合不符、命令失败或身份漂移明确unknown并阻断完整对比，不填0。每PID当前与历史峰值、联合dirty／clean／reclaimable／swapped及代表vmmap保原始文件，多个历史峰值不相加称并发峰值。

两轮沿同一[隔离测试](../test/isolated/native-multi-session-stream-electron.test.ts)和[窗口driver](../test/native-multi-session-stream-electron.fixture.ts)串行执行，三份测试文件SHA完全一致，生产差异仅上述两个IO文件；guardian与Service每轮重新构建。before保原 `launch-identity.ts` SHA `1cad32fe…`／`artifacts-files.ts` `d9927d6e…`，after为 `0d592dbf…`／`84ae8b72…`；tag只是保存标签，不能把当前新实现标before来替代原基线。两轮各1项通过，59.87／59.08秒，保原16 Model＋16真实Shell／至少30秒重叠／120次导航、相同脚本、正文及输出／CPU速率。重型footprint／vmmap仅在导航PerformanceObserver断开后执行，3.315／3.141秒；采样前最年轻脚本已运行30.006／30.055秒，生成10356736／10366976字节，采样后33.223／33.068秒、10893312／10874880字节，未通过减少负载取得下降。

| 同一完整集合的测量 | before | after |
| --- | ---: | ---: |
| 69进程RSS求和，KiB | 4494976 | 3510992 |
| 其中65个业务进程RSS求和，KiB | 3595088 | 2617728 |
| Service RSS，KiB | 841520 | 682208 |
| 16 broker RSS求和，KiB | 558064 | 555840 |
| 16 guardian RSS求和，KiB | 1557840 | 755296 |
| 16业务脚本RSS求和，KiB | 618208 | 604928 |
| 16 sleep RSS求和，KiB | 19456 | 19456 |
| 联合去重dirty footprint，字节 | 1476108080 | 1471225432 |
| Service历史phys_footprint峰值，字节 | 358778056 | 301696128 |
| guardian单PID历史峰值中位数，字节 | 75154032 | 23413360 |
| 导航P50／P95，ms | 183／224 | 171／226 |
| 导航超过50ms长任务 | 0 | 0 |

RSS求和下降21.89%，guardian及Service的分配高水位下降；联合当前dirty footprint仅下降0.33%，不能称持续独占物理内存大幅降低。guardian当前phys_footprint计数的算术合计反而由191293136增至209905288字节，Service当前由144410016至149062952字节；这些分项不是角色去重总量，RSS也不能解释为活heap。联合reclaimable由2122891264降至1128513536字节，仍与当前dirty分开报告。两轮只是一组before／after，没有估计多轮波动；收益限定减少多余分配与高水位，不能据此证明任意时长无泄漏。

两轮消息／草稿归属、活动更新、固定H输出UTF-8及gap、真实GET中断、单global observe和零导航重放均通过。末次Renderer GC heap为13081072／12803876字节，文档外DOM余量最终均59、监听器均236，有限body active均0；root0停止后剩12流，另一个child准确停止后剩11流，其余继续。正常业务结束和所属退出之后，另用原69份kernel birth逐一只读复核，两轮全部absent，包含guardian和桌面进程；这是额外posthoc核验，未冒称原fixture内已有断言。定向资源回归另有6个真实Shell文件47项／445断言，覆盖父EOF／SIGKILL、TERM忽略、setsid／orphan、无关存活、输出失败与准确收尾。

本机原始文件分别保存在ignored 该组原始材料、`memory-1792083544600-after/`，比较文件 `memory-before-after-comparison.json`；每轮含逐PID角色／birth／RSS、原footprint JSON/text、6份vmmap、输出／elapsed、完整窗口报告和原身份退出结果。当前产品行为仍由手册与owner定义，本机loopback Model和macOS真实Shell不授其他平台资格；普通dev／prod继续关闭测试诊断入口。本机原始证据已缺失。

### broker／guardian 的小堆对照与 GPU 归因

2026-10-16在相同macOS26.7.1 arm64／Bun1.4.2／Electron44.3.0（Chromium152.0.7977.78）工作树完成default／`--smol`各三轮，顺序为default、smol、smol、default、default、smol。每轮仍为4根各3子、16路受控compatible SSE模型流、16个真实Shell、至少30秒同时运行和120次切换；真实Service／SQLite／Runtime、production React与普通sandbox窗口保持，模型token由本机Provider产生。窗口1100×780、显示比例2，GPU compositing／rasterization／Skia Graphite／WebGPU保持启用。

当时的隔离候选构建复制同一267文件Agent源快照，smol仅在broker启动和launchd guardian启动两处argv插入 `--smol`；Service、业务脚本及普通产品入口不改。原源码、package和测试输入SHA逐轮复核不变；每轮私有路径不同，分别保存资产SHA，不声称同组制品逐字节相同。实际ps和16份launchctl print核smol每轮恰16 broker＋16 guardian带flag，其他角色无flag；default全部无flag。对照结束后已移除私有源码改写器和候选选择参数，当前压力回归只使用默认runtime，逐PID ps与16份实际launchd argv继续断言不带 `--smol`。

[采样器](../test/native-memory-census.fixture.ts)保原65业务＋4桌面进程联合footprint，另对同一批16 broker＋16 guardian做32 PID联合footprint；两份原始集合、kernel birth和错误字段均严格核验。角色RSS／phys_footprint算术合计不冒称去重值，历史峰值不相加。导航后先采联合footprint与代表vmmap，再采GPU；GPU trace引入的额外tracing utility随后登记，退出证据因此覆盖全程70个原身份。退出核验在正常driver退出之后、owner兜底清理之前执行，六轮均70/70 absent。

| 轮次 | 69 PID联合dirty footprint，MiB | 32监督进程联合dirty footprint，MiB | 导航P95，ms | 根／子Shell树停止，ms |
| --- | ---: | ---: | ---: | ---: |
| default-1 | 1432.49 | 387.36 | 232 | 272／109 |
| smol-1 | 1439.09 | 379.85 | 242 | 262／274 |
| smol-2 | 1438.96 | 381.63 | 239 | 221／194 |
| default-2 | 1470.27 | 388.78 | 291 | 281／266 |
| default-3 | 1433.87 | 386.36 | 231 | 209／183 |
| smol-3 | 1452.40 | 383.10 | 225 | 228／132 |

69进程联合dirty中位数为1503518704→1508990624字节（1433.87→1439.09MiB，+0.36%）；32监督进程为406179424→400166520字节（387.36→381.63MiB，−1.48%，减少5.73MiB）。guardian单PID历史峰值的组中位数22.65→17.45MiB，但其当前phys算术合计202.96→196.35MiB，broker当前187.78→187.23MiB；启动高水位下降不能当作同量稳态收益。全体RSS算术合计中位数3514.73→3539.27MiB（+0.70%）。本机证据只支持监督进程小幅下降，没有证明整体内存稳定改善，**保留默认参数，不在生产broker／guardian启用 `--smol`**。

导航P50／P95组中位数为177／232→185／239ms；每轮P95范围default231–291ms、smol225–242ms，六轮均无超过50ms导航长任务。根取消至模型流关闭中位数64→46ms、至原Shell树消失272→228ms；准确子停止至流关闭79→78ms、至树消失183→194ms。CPU按checkpoint20至120的累计CPU时间差／实际壁钟计算，100%表示一核：32监督进程合计中位数19.88%→19.24%，Service79.42%→79.27%，renderer76.05%→81.84%；脚本输出约162267→162859字节／秒，脚本窗口CPU76.66%→84.50%。三轮样本不足以判定小幅性能差异的因果或显著性，不宣称smol提速。

六轮均核活动主／子正文持续增长、逐次marker与草稿归属、完整UTF-8／固定H输出、读取中断、原32次Provider调用零导航重放、单一global observe、有限body最终active0／峰值2。根停止仅关闭其4路模型和4棵Shell树，剩12路；另停准确child剩11路，其余继续产出。最终renderer GC heap为12.23–12.52MiB，24个固定checkpoint文档外DOM余量均59，最终监听器均236。该负载未观察到持久资源累积，不外推任意运行时长零泄漏。

预检和先前两个未完成matrix均保留失败记录，不纳入最终六轮统计。首个matrix的default子停止实际报 `background_stop_unavailable`，定位并修复上文同scope目录刷新替换停止观察的竞态；定向DOM旧实现失败、新实现3项／24断言通过。另一次活动更新恰在GC与计数之间启动新校准，计数236→269，随后heap snapshot已回236，不能将瞬时33项确定归为泄漏或AbortSignal。固定快照现仅短暂排队普通changed通知，后端16路模型和Shell、请求回复及lifecycle继续；固定两次GC、原listener／DOM／heap门限不变。六轮窗口108–211ms、队列1–6条，finally恢复并原序转发，队列越界明确失败；释放后等待界面校准和有限读取收束，再采联合footprint或进入下轮导航。导航／取消计时和重型footprint在窗口之外，不以循环采最小值通过门禁。

[GPU采样器](../test/native-gpu-memory.fixture.ts)在导航后和业务结束后各触发一次有界详细MemoryInfra dump，保存原trace、准确GPU PID／出生身份、allocator size／effective_size与ownership。Chromium本机导出零ID数据批，采样严格用唯一成功explicit global GUID、配对process scope和批次时间绑定；缺失／冲突／丢数据均报unknown。另存同一GPU进程OS分类footprint与vmmap，不把异时OS和Chromium值相减。12个阶段均capture成功，非total OS类别按dirty／reclaimable／wired／clean／swapped／regions分别求和均与total相等。

导航后GPU OS dirty为266.05–340.95MiB，其中 `IOSurface`、`IOAccelerator (graphics)`、`Owned physical footprint (unmapped) (graphics)` 三类占89.00%–91.76%。六轮Chromium均有明确共享边：`shared_images.size − effective_size`精确等于renderer `cc/tile_memory`，`gpu.size − effective_size`又等于该tile数加20193088字节transfer分摊差。例如default-1的640×800 BGRA_8888 IOSurface带 `GpuRasterTile_Pid:65235`，与renderer resource_41的 `0x1f4000` 字节指向同一global ownership端点，importance分别0和2。不能把GPU根、SharedImage和CC tile再相加；这些分摊来自trace原始effective值，不是自行估计去重。

导航后ANGLE Metal约81.45–91.77MiB、Dawn8.23–8.37MiB、Skia GPU resources4.23–4.37MiB。独立GPUBuffer allocator未导出，分类完整性仍为partial，缺项不填0；OS未映射图形计费也不能逐笔映射到Chromium节点。业务结束后的图形缓存仍有计费，所属GPU进程随正常退出全部消失；这既不证明缓存泄漏，也不构成关闭GPU或改变玻璃效果的依据。

本机最终矩阵在ignored 该组原始材料，`index.json`保存顺序、冻结输入和六份证据目录，`comparison.json`保存原始字节／各轮性能／中位数范围。各case含69及32联合footprint、16份launchd证据、8份代表vmmap、两阶段GPU原trace／OS分类、快照边界、窗口与原70出生身份退出结果。较早未完成矩阵为 `smol-matrix-1792118528064` 和 `smol-matrix-1792119706839`；它们的单轮成功未混入最终结果。平台、模型及持续时间资格限于上述本机负载。本机原始证据已缺失。

### GPU 缓存生命周期与候选对照

当前可从仓库运行[GPU 内存观察夹具](../test/native-gpu-memory.fixture.ts)、[进程内存采样夹具](../test/native-memory-census.fixture.ts)。历史候选的进程样本与峰值仍按以下机器和构建范围阅读。

2026-10-16继续沿上述macOS／Electron版本、1100×780窗口和DPR2排查图形持有，broker／guardian始终使用default，macOS Vibrancy及GPU特性保持。受控模型token、真实Service／Runtime／SQLite、16路模型流、16个真实Shell、至少30秒并发和120次切换均保持。当时的隔离候选仅向私有构建CSS追加一条规则；default不写字节，每轮保存前后SHA与准确规则。普通dev／prod没有候选或生命周期测试开关，当前没有采纳生产GPU参数或样式修改；未采用的构建改写器及其测试参数已删除。

`contain: paint`候选完成default／candidate各三轮，顺序default、candidate、candidate、default、default、candidate。冻结17份输入和Agent源快照，默认原CSS SHA逐轮相同；完整输入副本与失败的探索记录保留在本机证据中。正式六轮只执行原内存、流、切换、取消和退出测量，没有在这些采样间启用LayerTree或运行静态视觉诊断。69 PID联合footprint均为原65业务＋4桌面进程；另核16 broker＋16 guardian的32 PID联合footprint，集合及出生身份逐轮匹配。

| 指标，中位数（最小–最大） | default | paint containment |
| --- | ---: | ---: |
| 69 PID联合dirty footprint，MiB | 1449.71（1428.37–1452.55） | 1443.05（1435.13–1463.98） |
| GPU当前phys_footprint，MiB | 375.64（367.39–383.25） | 378.56（368.91–379.55） |
| 32监督进程联合dirty footprint，MiB | 384.02（383.58–387.50） | 388.52（387.83–388.94） |
| CC tile总量，MiB | 74.03（67.05–77.57） | 72.06（68.14–73.04） |
| CC tile in-use，MiB | 32.23（32.23–32.23） | 32.23（31.68–32.23） |
| 导航P95，ms | 217（215–226） | 221（220–226） |

GPU当前计数增加0.78%，联合footprint仅下降0.46%且范围重叠，不能证明持续收益，**不采用paint containment**。稍后单GPU OS dirty中位数341.72→330.39MiB来自另一采样阶段，不能与较早census相减，也不能代替同一checkpoint的当前计数。free tile中位数虽下降53.34%，candidate第二／三轮分别转为22,921,216／18,792,448字节busy；逐轮free＋busy的中位数仅43,827,200→41,762,816字节，in-use中位数不变。不能把池内状态转移解释为同量内存释放。

六轮导航后GPU OS dirty的88.46%–91.80%仍在IOSurface、IOAccelerator graphics与unmapped graphics三类；12个GPU阶段原始分类逐列求和与total相等，独立GPUBuffer类别仍为unknown。SharedImage与CC tile的ownership边继续表明同一分配跨进程分摊，不能将图像、tile和GPU根直接相加。[准确Chromium版本的ResourcePool](https://github.com/chromium/chromium/blob/152.0.7977.78/cc/resources/resource_pool.cc)区分unused、等待显示端归还的busy和in-use；unused默认过期5秒，复用会刷新时间。[SharedImageManager](https://github.com/chromium/chromium/blob/152.0.7977.78/gpu/command_buffer/service/shared_image/shared_image_manager.cc)按引用释放backing，不存在整个SharedImage目录统一5秒到期的规则。删除缓存对象也不保证OS计费同步下降。

六轮逐次marker／草稿归属、活动主子正文增长、完整UTF-8及固定H输出、所属读取中断、零导航任务重放和单global observe均通过；有限body最终active0／峰值2，文档外DOM余量最终均59、监听器236，末次renderer GC heap为12.20–12.47MiB。导航长任务均0；根／子模型流关闭中位数67／76→40／81ms，所属Shell树停止288／244→252／210ms，Shell输出约163296→163287字节／秒。准确根停止后仅其4路及4树结束，另停准确child后剩11路继续；六轮均在owner兜底之前核原70出生身份全部absent。这些断言未见退化，不外推任意时长无泄漏，三轮每组也不能证明小幅计时差异有因果。

当时的有界生命周期采样记录当前DOM／LayerTree及合成原因，但层面积不是实际驻留字节。[Chromium启用LayerTree会为owner debug信息触发重绘](https://github.com/chromium/chromium/blob/152.0.7977.78/third_party/blink/renderer/core/frame/local_frame_view.cc)，因此有效时间线将层检查移到全部内存与取消测量之后；早期逐dump检查层的pilot不能作为无扰动自然回收曲线。opaque滚动背景、浮层静止transform和侧栏stacking隔离的单轮探索也未建立收益，不作为正式对照或生产实现；侧栏isolation pilot的GPU当前计数385.42MiB、联合1434.54MiB、tile79.05MiB，原门禁和70身份退出均通过，没有因此采纳。收尾已移除LayerTree、固定页面额外采样和测试critical pressure分支，没有引入普通客户端诊断入口或全局强制清缓存策略。

移除采样间LayerTree干扰后，以default补做同一负载的固定页面时间线：选中root-3不变，活动阶段16路模型及16个Shell继续运行，导航后／同页6秒／12秒的GPU OS dirty分别264.06／338.19／350.25MiB，tile80.90／71.09／79.49MiB。全部业务结束后的同页观察如下。每行仍保存独立OS与MemoryInfra原始记录，不将两者相减；这是一轮生命周期观察，不是优化收益对照。

| 同页业务结束后的阶段 | GPU OS dirty，MiB | CC tile，MiB | tile free／busy，MiB | SharedImage size／effective，MiB |
| --- | ---: | ---: | ---: | ---: |
| 原500ms等待后的采样 | 379.39 | 112.20 | 98.18／0 | 151.62／39.42 |
| 自然空闲6秒 | 52.11 | 14.02 | 0／0 | 53.43／39.42 |
| 自然空闲12秒 | 46.33 | 14.02 | 0／0 | 53.43／39.42 |
| 之后的测试critical pressure | 48.14 | 14.02 | 0／0 | 53.43／39.42 |

ANGLE Metal同期123.22→15.59MiB、Skia资源4.79MiB→4096字节，SharedImage size的下降与tile free消失一致；effective不变再次说明同一tile分配的ownership，不能重复加总。该轮表明空闲图形缓存能自然回收，尚无证据将活动阶段高水位归因为旧会话DOM或图形资源持续泄漏；它没有证明任意时长不存在泄漏，也没有降低活动负载的实际计费。末次LayerTree因空闲后没有取得事件而超时并明确incomplete，不填造层归属；超时发生在所有7次内存采样之后。该轮导航P95为222ms、长任务0，根／子Shell树停止233／215ms，原70出生身份全部absent。本机原始证据为ignored `memory-1792124499546-gpu-lifecycle-clean/`及其中的`lifecycle-comparison.json`。

正式六轮本机证据位于ignored 该组原始材料，`index.json`保存顺序、输入副本SHA和测量边界，`comparison.json`含逐轮字节、角色CPU、性能和退出结果。当前默认基线回归使用 `KITE_NATIVE_MULTI_SHELL=1 KITE_NATIVE_MULTI_MEMORY_TAG=gpu-check bun test --parallel=1 --max-concurrency=1 apps/desktop/test/isolated/native-multi-session-stream-electron.test.ts`，保留完整角色内存统计、32监督进程联合footprint和导航后／业务结束后两阶段GPU归因，不再选择实验候选。**本轮已按用户要求结束，实际降低活动GPU footprint的优化目标未达到**；保留此前已验证有效的有界文件读取、会话缓存、流读取释放与取消竞态修复，产品行为、玻璃和默认参数保持。删除前的三个实验fixture与runner／driver／census原始输入及SHA保存在ignored 该组原始材料，历史测量没有因清理而被抹除。本机原始证据已缺失。

清理后的默认复核在ignored 该组原始材料。原16模型流／16 Shell／120次切换门禁通过，普通生产React窗口`diagnosticsAbsent=true`；导航P50／P95为176／229ms、长任务0，有限body最终active0／峰值2；根／子模型流关闭42／76ms、Shell树停止196／293ms，原70出生身份全部absent。两阶段GPU归因继续成功，原69及32监督进程集合、16份默认launchd argv完整核对。窗口／玻璃、会话缓存、流读取／取消及有界IO优化涉及的20份生产文件与清理前SHA全部相同，清理没有改动已验证的产品实现。本机原始证据已缺失。

## Native 跨会话后台总览

2026-11-10 生命周期核对发现既有入口差异：[产品手册](../../../docs/handbook/clients/desktop/README.md)描述通用Native可打开后台总览；当前及未修改HEAD `4a527742c` 的[Root](../src/native.tsx)均由`diagnostics && toolsOpen`才挂载该面板，普通dev／prod诊断关闭时没有这个入口。底层只读目录可读和隔离面板测试不证明普通入口已交付，也不改写手册承诺。本次新增命名Job仍被普通环境投影的Shell／child来源规则排除，相关生命周期目标不恢复或扩大这项既有入口；该客户端差异保留在本专题。

[当前会话](../src/desktop/render-session-page.tsx)不显示后台汇总行。原轮次进度、会话摘要中的实际任务、准确停止和真实读取／权限失败的恢复入口继续保留。父 Run 完成不清除后台任务。[安装测试](../test/native-shell-lifecycle-electron.fixture.ts)从已有 Main 状态核对当前 Store 和会话的 Job，排除其他执行并等待观察可用，分别核对未结束与结果未知。父轮次完成后仍有两项未结束，停止指定任务后还剩一项，另核原执行身份与实际停止请求。计数不授予停止权，也不证明实际进程存活。

正式 renderer 的[后台总览](../src/native-background-panel.tsx)是独立于选中会话的主动入口。它读取原主体根会话树内全部当前来源 Job，以及准确恢复根中的旧来源历史，包含 child/task carrier 与子会话中的 Job；超过200项仍穷尽全部页，不从有限 `selection.executions` 猜完整集合。每项分别显示原 Store、原父 Run、准确 `child-start-${executionId}` 子 Run、delivery 与结果接纳；较新的子 Run 不替换原载体。公共来源与快照合同由[Store](../../../packages/agent/src/storage/README.md#跨会话原-job-目录)、[Service](../../service/README.md#完整后台执行目录)和[Client](../../../packages/client/README.md#完整后台执行目录)维护。

[Main](../electron/background.ts)固定 attach generation、Store、subject，先完整核公开目录再登记 immutable lineage 的 observation。512KiB/最多200项的有限 [IPC](../electron/native-ipc.ts)只接 read ID、已观察 execution ID、observation ID 与准确停止 command ID；renderer 无法提供 Session、Workspace、路径、游标或 Runtime authority。[完整目录 reader](../src/native-background.ts)只有穷尽同一观察才发布；新读取失败保留同 scope 上次完整显示，但新观察使旧停止 authority 失效。选择变化不清后台观察；断线、观察 reset、attach 替换和释放清所属读取及停止资格。

新子日志读取先等待在途完整目录收束，再从最新 facts 核同 Execution、Store、Session、Workspace、原载体及 child 血缘；目录失败不能借用上次显示的令牌。接纳期间暂缓新目录 poll，原 `background.child.open` 返回后即恢复轮询，正文仍沿固定 scope 读到完整 EOF；关闭或 scope 更换可撤销等待及接纳。React 显示尚未提交不影响最新完整 facts 的选择，已固定读取不随后续 observation 更新重开。[原 DOM 回归](../test/native-background-panel.test.tsx)6pass／73断言与同一源码外完整后台窗口1pass／119断言核此竞态和后续全流程，实际版本、失败及完整默认资格见[进度](../../../docs/plans/unified-agent-refactor-v1-progress.md)。

非选中原输出复用[固定 H reader](../electron/job-output-reads.ts)与公共覆盖证明；原目录刷新不重开已经完整的输出。Main 固定当前准入 Store 与原 Execution originStoreId，原输出不改出处。子日志逐页读原子会话固定消息上界，核原载体／父链与根血缘，并以当前 Store 读取完整原 ModelOutput；带 originMessage 的正文另核原 Model 的 Session／Run／originStoreId。64KiB传输核完整EOF、SHA和fatal UTF-8，原载体的子 Run 与日志中后来轮次保持各自身份。关闭详情或总览只 abort 所属 GET，零取消或恢复。这里的完整子日志指子消息与完整 ModelOutput；诊断 SessionLog 的 restore replayFloor 合同保持。

旧来源项显示恢复历史只读；Main 在准备停止前要求原 Execution 来源等于当前 Store，底层取消还在首写前核整个效果范围的当前来源。新 Store 内明确创建的工作仍可准确停止。Main 重新核原身份、活动状态、attempt/owner generation/result revision 后，经[原 caller journal](../electron/caller-journal.ts)保存准确实际 Session/Workspace 的 `execution.cancel`。内部后台 prepare 只接已观察对象并另核根与原主体来源；普通选中根 caller 门禁保持。既有／冷原意图仍只 GET，受理不冒充实际停止。

[Main/IPC 与原 journal 测试](../test/native-background.test.ts)、[实际 DOM](../test/native-background-panel.test.tsx)、[公共分页测试](../../../packages/client/test/background-directory.test.ts)与[真实 Store/Runtime/HTTP](../../../tests/isolated/unified-agent/background-directory.test.ts)核完整目录、原轮次、完整原输出／子日志、精确停止和迟到释放。

[独立制品窗口](../test/isolated/native-background-bundle.test.ts)与[驱动](../test/native-background-electron.fixture.ts)在同一主会话中启动三个子任务。首个结果可读时，其余任务仍在执行，报告应标记为 `child_batch_pending`。测试核对非当前会话日志、只停止指定任务、原报告最终接纳和冷启动不重复派发。长日志首次显示和刷新时都核对完整的 Unicode 正文。若先显示原文，再核对 Markdown 排版后只显示一份完整正文。两次备份均使用 v21 清单。移除项目之前核对 DB12，移除后核对 DB13 及新 Store 中原选中会话的附件删除记录。实际结果与剩余资格见[进度](../../../docs/plans/unified-agent-refactor-v1-progress.md)；当前恢复历史资格不外推默认可信 Shell、旧用户数据库转换或全部平台，持久取舍见[已实施决定](../../../.agents/notes/implemented/architecture/2026-10-07-native-background-overview.md)。

## Native Job 完整已保存输出

正式 Native 的 Runtime logs「已保存执行」中，准确 kind=job 的详情提供主动读取、显式刷新和关闭。[页面](../src/native-job-output-panel.tsx)保留全部已保存 stdout/stderr/progress、原序号区间与准确 droppedBytes；null 表示该剪裁区间的丢失字节数无法确定。完整是截至首次固定 H 的全部保存内容与缺口事实，不恢复已丢字节，也不表示 Job 成功或实际停止。新输出只在显式刷新后进入新的观察。

[Main reader](../electron/job-output-reads.ts)在 GET 前同步核实际选择并登记独立 read ID，绑定 attach generation、viewSelection、historyEpoch、当前 Store、原 originStoreId、Session、Workspace 和原 Job；恢复历史仍沿当前连接读取，fresh Execution 独立核原 id/session/originStore/kind，每页前后复核原 Service 身份。有限 open/next/close [IPC](../electron/native-ipc.ts)不接 renderer 提供的 Store、Session、Workspace、游标、路径或执行 authority。单页 512 KiB；公共接口只限 normal rows，过大页先核原身份与完整覆盖语义，再在相同 after/H 下减小 limit，首个响应即使过大也不更换 H；非法页不能借缩小重试被隐藏。合法单条 32 KiB 保存 chunk 的 JSON 编码可通过该预算，不从累计字节或页数裁剪保存内容。

[renderer reader](../src/native-job-output.ts)复用公共 [ExecutionOutputPages](../../../packages/client/src/execution-output.ts)，严格 Decimal64、max(throughSeq) 与 per-stream 区间核覆盖至 H，跨 stream 重叠 gap 与普通 chunk 全保留；全部成功才发布。错误页、提前 EOF、旧作用域或迟到值不发布前缀。同作用域刷新失败保上次完整事实并标未更新；H=0 为空输出。关闭输出、折叠原详情、切换选择、观察 reset 和释放只 abort 所属 GET，零业务取消或重新执行；普通 controller viewGeneration 更新不重新读取。精确停止仍沿已有原 caller journal，冷读不重建 JobHandle。

[Main/IPC](../test/native-job-output-reads.test.ts)、[实际 DOM](../test/native-job-output-panel.test.tsx)与[公共覆盖校验](../../../packages/client/test/execution-output.test.ts)核完整分页、首 H、大页缩小、合法重叠缺口、原身份与迟到读取。[完整 Native 窗口](../test/isolated/native-job-output-bundle.test.ts)和[driver](../test/native-job-output-electron.fixture.ts)用公开 Runtime 与显式 Full Shell 产生真实持久输出，再由搬迁、删除构建源的默认 Native/Service 冷读；准确资格与原失败见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07正式-native-job-完整已保存输出)。这份历史 cold consumer 证据单独不赋予默认新 Job producer 资格。当前 macOS 默认新建 Job、准确停止及 Main/Service fault 的完整用户路径已由下段验证；其他平台、全局资源与阶段退出依赖仍见 [P5 当前范围](../../../docs/plans/unified-agent-refactor-v1-delivery.md#30214-native-默认宿主-shell-完整用户路径)。

输出测试先在同一 Profile 配置 [Artifact 存储](../../../packages/agent/src/artifacts.ts)，核实原轮次完成和 Shell 进程组退出，再保存读取基线。驱动选择制品的 `app/index.html`，进入目标会话后打开会话工具。对照原记录逐页核对 stdout、stderr、Unicode 和缺口，再验证关闭、切换、刷新及第二次冷开。原 Store 游标与执行记录应保持不变，额外模型调用应为零。

[请求检查](../test/native-request-observation.fixture.ts)只允许 GET、当前 Store 的启动工作树查询，以及窗口实际打开过的会话的状态核对。2026-11-05 的 macOS 历史验证曾读到 359 条输出，共 4 页。页数随写入分段而变，完整性以原始记录和输出序号上界为准。该验证只覆盖本机自动交互。

[默认 Shell 生命周期窗口](../test/isolated/native-shell-lifecycle-bundle.test.ts)与[真实 driver](../test/native-shell-lifecycle-electron.fixture.ts)将搬迁 Native/Terminal 真实安装、删除全部原输出后，沿 `<prefix>/bin/kite-desktop` 启动生产默认 Main/Service/网络和宿主 Shell，仅普通配置选择 compatible Model 与 shell.launch；页面实际信任 Workspace、选择 Full 并发送任务，没有 configure/Job/权限/host fixture 注入。三个原 Job 各保 stdout/stderr 198000 字节完整 Unicode；父 Run 完成后准确单项停止保另一项运行，持久 processTreeStopped 与原 PID unique/version、不同 process group、真实 orphan 和所属 coalition 空证明分别核对。Main SIGKILL 沿默认父 EOF 收尾所属 Service；Service SIGKILL 后 guardian 仍清空本次 Job 全树，原持久 running 不被改成已停止。两次冷开保同 Store/Job/输出与游标、GET-only、零 Model/效果重放。真实进程持两层使用锁；Service 崩溃但 Main 仍在时卸载仍 busy，全部退出后两层可独占，成功卸载保 Core/Native DB/config 原 inode 和完整字节。外部 producer 逐批等待只读持久输出回执，测完整用户路径而非突发吞吐；退出瞬间身份不可读保持未确认并有界等实际 ESRCH。准确冻结、原失败与当前完整默认门禁见[安装入口进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08默认-shell-实际安装入口与保数据卸载)。这份 macOS 安装路径证据不外推已发布 predecessor、全部安装故障、全 Runtime 全部后代/资源、8outer/60分钟、独立审查或 Windows/Linux。

[原生观察器](../test/native-shell-observation.fixture.ts)在任何候选进程启动前保存既存进程的 kernel unique/version。路径不可读时，仅相同 incarnation 或明确异 UID 可排除；PID 复用、exec 版本改变及身份读取失败仍未确认，已读为所属路径也不能被既存快照排除。libproc 读不到部分僵尸的 UID 时，最多一秒的只读 `ps` 仅补充当前 UID 分类，不提供信号身份或 absence 证明。最终扫描必须同时无所属身份和未确认项，才记 cleanup confirmed；[反例](../test/isolated/native-shell-observation.test.ts)覆盖这些范围。信号始终核原 audittoken PID/version；原 coalition、原进程 absence 与 25 秒观察期限保持。
