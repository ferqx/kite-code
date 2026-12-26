# 执行观察与轨迹

Native「导出脱敏诊断包」通过[独立投影](../electron/trajectory-diagnostic-export.ts)逐页核对原读取范围，以包内随机别名保持关联，时间相对首个有时间的事件。只从允许的字段构造离线事件，不读取 Evidence，沿用原子写入、校验和离线读取器。与含证据导出互斥。离线主进程逐节校验规范帧、清单、摘要、别名和事件白名单，排除证据及引用，再将结果绑定到当前文件句柄。仅有前缀的普通包不能获得诊断标记。诊断包不能恢复原始身份或被删减的材料。[导出回归](../test/trajectory-diagnostic-export.test.ts)检查跨页关联与最终字节。

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L192-L469)

## 执行观察与操作准入

会话打开优先使用配套 Service 的 `session_state` 能力。[Controller](../src/controller.ts)的执行观察、准入和选择协调共用轻量读取，保留原会话身份、持久水位、必要 Run／Execution 和首尾模型显示事实。普通历史和完整工具结果从独立读取进入 Renderer。原 4 MiB IPC 响应限制保持。读取超时沿原 scope 撤销资格，历史首屏或更新失败由同会话的后台读取恢复，同会话已显示的正文继续保留。

[NativeHistory](../src/native-history.ts)按固定序号水位分批读取历史，连续时间线由已核实记录组成。新消息按持久变更游标补齐；失败或游标过期后先保留可见正文及草稿，再自动重新核对当前作用域。恢复期间暂停相关操作准入，沿用原会话及原任务。支持轻量快照的服务为超大旧正文返回有界预览，阅读完整内容时用原消息、序号和摘要分块读取。

[会话阅读回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)核对连续时间线、刷新和重开后的阅读锚点。[原生 HTTP 回归](../test/isolated/native-history-incremental-http.test.ts)用 SQLite 和实际 Service 核对 5,001 条连续历史、原正文分块及事件流中断后的同一记录接管。测试制品的执行记录从展开的原行按准确 resultRevision 读取结果。

已显示的历史轮次按自身消息和读权限复用展示。父会话及子详情向共享 Conversation 提供准确的原消息、工具回执和文件读取条件，产出列表按其所属 Run、子来源和版本更新。旧文件的操作仍沿当前准入核验。[会话交互浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)从发送、持久消息接管、流式分段观察到结束，核对旧消息、工具和附件的 React 执行次数、节点身份、阅读位置及请求次数，并验证迟到产物只补进原轮次。

已核实的工具文件路径在历史重扫和权限撤销期间沿用原按钮与图标，通过共享只读门禁暂停操作并保持外观。编辑成功后原行显示「已编辑」与目标，重新核对只影响文件打开资格。打开文件使用当前已验证的 `changeId`。[历史轮次浏览器夹具](../test/history-isolation-browser.fixture.ts)及[会话回执 DOM 测试](../test/isolated/native-tool-receipt-render-dom.test.tsx)覆盖重扫和切换期间的原行与按钮。

2026-11-26 Windows 源码 Desktop／配套 Service 用本机登录的 `gpt-6-luna`／`medium` 冷启动重开含两份实际 Markdown 交付的会话。采样覆盖下一轮从本地占位接管、完整历史基线重扫、文件目标短暂不可用和重新核对，到真实 Files 读取与回复结束的过程。2,296 帧内旧轮次子节点变更为 0，三个旧工具按钮及图标和两张旧产出卡保持原节点，滚动位置、工具行和产出卡的最大位移均为 0 CSS px。此结果覆盖该次 Windows 源码开发版的真实模型会话。[桌面会话交互 E2E](../../../tests/e2e/README.md#桌面会话交互)重跑受控的历史重扫、文件目标交接和迟到交付。

Windows 本机的[隔离浏览器回归](../test/initial-render-performance-browser-runner.fixture.ts)实测 180 轮、360 条正文可直接从最新滚动到第一条。流式回复更新后注入历史读取失败，已显示的 368 条消息仍保留，恢复后新一轮自动进入时间线，阅读锚点位移为 0 CSS 像素。该次样本首次可读约 1.08 秒，最初最长主线程任务约 0.98 秒。使用生产组件和隔离事实桥。本机原始证据已缺失。

此前的轮次占位版本在 2026-11-14 使用 Windows x64／Electron 44.3.0 本机开发构建验收。原「子代理等待时间」与独立的 5,001 条长历史均完成切换、退出应用后重新选择、断开和恢复实际本机 SSE。隔离探针只记录视口几何及请求类型，断开各自 Main 的事件流后暂缓重连，其余请求仍走配套 Service。两个会话离线时保留原文，恢复后提示消失，未观察到重复消息或任务重发。长历史冷开时从 40 条近期记录接到 5,001 个位置，最新消息相对视口顶部始终为 436 CSS 像素。中段 8 个占位自动补成原正文，首锚点始终为 −7 CSS 像素，切回与断线恢复期间保持该锚点和已读正文。早期构建曾在索引接管后离开尾部 114 CSS 像素，重连时已读轮次短暂退回占位。修复后复验通过。完整退出重开按现有行为从最新消息开始。范围为 Windows 开发构建及配套本机 Service。本机原始证据已缺失。

模型重连行由当前执行观察更新标题、次数、状态和失败详情，不继承等待中正文缓存的旧重连事实；新增行按当前投影插入原历史位置。终态过程仍沿原规则折叠。[完整 DOM 回归](../test/isolated/native-transcript-dom.test.tsx)补失败、取消、连接成功、继续重试及新增行五种交接，核正文节点、单行和后续输入顺序；该文件32项／551断言通过。同机隔离Chrome沿实际投影／Conversation及生产CSS连续观察失败详情、恢复重试、取消与成功，33帧保原输入／草稿节点、焦点及阅读位置且无页面错误；原记录保过程，夹具装配修正保留原失败，不代完整Native／Service或安装版资格。本机原始证据已缺失。

无正文的模型回复使用同一原轮次的尝试链。Native 根据保存的 `empty_response` 诊断显示回复重试和耗尽详情，只有看到可读正文或已成功结算的模型响应才展示恢复。旧完成轮次在完整历史里只有已封存的空回复时，原位置显示原因，历史读回不产生模型请求。[会话投影](../src/native-transcript.ts) · [界面过程回归](../test/isolated/native-transcript-dom.test.tsx)

底层只读后台目录保留内部fallback／generate记录；普通[环境投影](../src/native-environment.tsx)只接纳有准确Tool来源的后台Shell或真实child，命名不进入业务列表。通用后台面板的既有诊断入口差异归[原专题](background.md#native-跨会话后台总览)。

2026-11-10，Windows x64／Bun1.4.4，本次Native开发范围的执行／准入拆分、重连、同Run恢复、首次创建和阅读保持已验。原全量159任务／234文件为131任务通过／28失败，1902pass／90fail／50skip，整体返回1，30个失败文件的85个用例有HEAD同名失败；当前独有差异中的刷新、Root重建和迟到回执夹具已对齐准确激活／重连契约，前两完整文件共8项／133断言通过，定时任务整文件2pass／1个HEAD既有表单失败。Node日志取消恢复宿主复验通过，但该文件另一次原本通过的启动用例触发原30秒时限及迟到错误，未取得全文件资格；其夹具直接使用未改的journal／私库／Client，不调用NativeCaller，根会话已明确命名。构建、平台及既有恢复限制保留，不能据这些定向通过宣称全量或发行通过。本机原始证据已缺失。

[Controller](../src/controller.ts)在 bounded View 返回并核完 Store／Session 后即发出只读执行观察；完整 Snapshot 仍等待权限、交互和准确活动 Command。两域复用同选择在途的 View GET，执行 reader 不等待 admission Promise。[Native caller](../electron/native-caller.ts)分别合并执行目标 cursor 和准入后继；Run／Execution 目标或相关交互／权限变化立即撤销旧操作快照，ready 协调期间也关闭准入。只读交互分页位置与操作快照分开保存；撤销准入不把后页退回首页，重新读取仍核 Store／Session／Workspace／contextSelection，显式选择或 scope 改变从首页开始。自身已登记的 Workspace 准备事件保留原准确授权交接。执行事件直接唤醒 reader，不等待普通100ms刷新间隔；无关会话 cursor 不成为当前执行目标。

[只读投影](../src/native-bridge.ts)带 generation／Store／Session／Workspace／viewSelection／historyEpoch 和 observedCursor，独立表达 fresh／refreshing／unavailable，不携带权限或操作目标证明。[展示核验](../src/native-execution-observation.ts)按完整 scope 选取，[Run 投影](../src/native-transcript.ts)与[保留展示](../src/native-transcript-display.ts)据此更新活动、终态、计时和同消息复制资格，正文／工具分组及阅读身份继续由原 reader 管理。更高 cursor 的同 Run 恢复可以重新显示活动事实；热态动画还需准确目录 owner 资格，读取失败不能冒充完成。发送、引导、回答与取消仍从完整新鲜准入快照取得原目标。

Native 使用现有 SDK 的单次 `observe({reconnect:false})`，由 Main 原观察循环负责重连。传输断开即撤销执行／准入资格并建立新历史 epoch，持续失败不重复推进 epoch；重新打开流前用 `verifyConnection` 核同 Profile／Store／instance／build，普通 HTTP 成功不能单独恢复旧流资格。新 ready 后再协调所选会话；历史沿新 epoch 由 Renderer 独立读取，不在 ready 回调等待历史 EOF，隐藏页面或历史读取失败不能阻塞全局 change/checkpoint 消费。重新读取不当作激活协调。普通窗口在连接实际不可用时显示“连接暂不可用，当前状态待核实。”，恢复核实后撤下；它沿原提示区展示真实失败，不开启测试诊断或提供操作重放。

同 generation／Store／Session／selection／historyEpoch 的 ready 与显式选择共用一次原激活结果；ready 水位更高时只补新鲜读取，失败或低于目标不能开放准入。Renderer 的 attach 若已带恢复选择，沿该准确结果建立模型、草稿和历史 reader，不再提交第二次 select。首次输入的后续原回执查询也沿用已经选中的 activation；读取失败由同 nonce 的既有只读重试恢复，不为准备页另起激活。实际重载原会话的协调 POST 从2次降为1次、View GET从9次降为6次，业务 POST 为0；这是该次请求计数，未取得 Native 启动耗时分布。

[Native renderer](../src/native.tsx)在普通首条消息派发时用本次首发的 Session ID 在所属项目或不关联项目组显示临时行，并仅在原发起页选中它、显示会话顶栏。两处显示首条输入的临时标题，与 Store 共用[标题兜底格式化](../../../packages/trajectory/src/session-title.ts)，等真实目录中同 ID 的已保存标题接管，导航与菜单仍以正式目录为准。绑定首条输入的会话在输入应用后发布正式目录行。明确失败或结果待核实时撤下未发布的临时行，保留已发布的记录和后续编辑。首发和已有会话启动新轮均沿原命令身份显示“正在准备回复…”，实际 Run 和保存的对话接管原位置。正常的草稿保存与权限准入继续控制业务派发。[首发及续发 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)覆盖待保存、标题与单行接管、迟到响应及执行接管。

普通首发的发送回执可能晚于 Run 启动。[Main](../electron/conversation.ts)收到启动、结束或中断事件后，按当前连接、Store 和会话核对原输入命令与 Run。[断线](../electron/caller/observation.ts)时取消在途读取，撤下活动信息，保留原首发身份。连接恢复后从[新目录](../electron/caller/directory.ts)定位同一会话的 Run，再读取详情核对原命令。正式执行观察接管或窗口重新绑定时清除这份临时观察。整个过程不重发输入，也不提前开放发送或停止。

[首发进度](../src/desktop/use-first-reply.tsx)只在原发起页显示，活动中的 Run 须与目录和执行权匹配。已核实的同一 Run 在目录中结束后立即停止计时。成功时可先显示「用时未知」，取得详情后用 `createdAt` 和 `finishedAt` 结算。创建时间、目录更新时间及回执到达时间都不参与计算。无输出时停止、中断或失败只保留对应提示。重连期间保留当前窗口、Store、会话和原输入已核实的结束记录。

[会话选择](../src/desktop/use-session-selection.tsx)等待草稿和模型期间可以显示同一选择已核实的执行进度。选中回执返回时，先核对窗口、Store、工作区、会话与选择身份。同一历史时期内采用游标更高的执行观察。跨重连时采用新时期的完整快照及准入状态，不能把旧回执的运行状态或权限带回新连接。[主进程回归](../test/native-conversation/first-run.cases.ts)和[首发回归](../test/isolated/native-new-conversation-dom/first-send.cases.tsx)覆盖迟到读取、命令不匹配、执行权变化、断线和终态先于选中回执到达。

在 `f5c83dd20` 与本次修改上，用 macOS arm64、Bun 1.4.5 和[隔离 Chrome 窗口](../test/session-files-browser.fixture.tsx)逐帧对照桌面渲染与临时 SQLite 的起止时间。测试接入 NativeCaller、本机 Service 和受控模型。人为延迟首发回执 2.17 秒时，原界面在 Run 启动约 2.5 秒后直接显示「进行中 3 秒」，修改后约 0.1 秒显示「进行中 1 秒」。单独延迟会话创建时，等待期间保持准备提示。历史晚于结束到达时，原来空白约 1.3 秒的位置持续显示「用时 4 秒」，正文随后接入。运行中刷新按原起点继续，结束后重开用时一致。

同一环境复验断线、回执和整秒切换。首发回执延迟 3.65 秒，期间断开事件流，连接恢复后 17 毫秒重新显示原任务计时。无输出取消时，旧选中回执在「你已停止」约 1.5 秒后返回，停止提示保留，重开无计时行。结束详情延迟 965 毫秒时，原位置从「进行中」切到「用时未知」再补齐准确用时。完成后断线保留已知用时、草稿、顶栏和原消息位置。接近两秒结束的样本与[共享计时回归](../../../packages/ui/test/isolated/desktop-turn-response.test.tsx)均未出现先跳到 3 秒再退回 2 秒的情况。

新对话准备页和普通首发等待选择接管时，[Native renderer](../src/native.tsx)通过共享 SessionPage 隐藏摘要与右侧详情，浏览面板的标签恢复也停用。正式会话接管后可手动打开右栏，摘要恢复全局显隐偏好，并根据会话区宽度停靠或浮动。macOS 准备页预留 48px 的可拖动标题区域。首发标题显示后沿用同一位置，停靠摘要从标题栏下方开始。已有会话的浏览标签按原会话范围恢复。[首发右栏回归](../test/isolated/native-new-conversation-dom.test.tsx)从打开右栏的已有会话切入新对话并扣住选择回执，核对右栏隐藏、标题与回复占位同步、输入焦点和正式会话接管。

2026-12-08 在 macOS arm64 隔离 Electron 窗口使用合成模型，按 1100px 与 1780px 渲染宽度从已有会话切入新对话。165 个准备阶段采样帧均未显示右侧面板或入口，右侧栏宽度均为零。两次首发的标题与回复占位分别在 18ms 和 9ms 出现。正式接管后至首轮回复，右侧没有自动展开。手动可打开摘要和浏览面板，返回已有会话恢复原浏览标签。

[首发标题栏浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)使用 macOS 样式逐帧检查准备页、首条消息占位、正式接管和回复。1600px 视口的基线在摘要停靠时将标题栏从 1399px 缩到 1079px。修复后标题栏保持 1399px，正文顶部从准备页起保持在距窗口顶部 48px 处。

普通首发在本地草稿校验和保存期间沿用准备页与发送按钮。消息派发时，首条输入和轮次状态一同进入正文。共享 SessionPage 在摘要偏好开启且有足够宽度时，从首条输入显示起预留停靠列。正式接管才显示摘要及其操作入口，复用已分配的正文宽度。窄窗和关闭摘要的首发用可用的整列宽度。

同一浏览器回归扣住本地草稿写入，并分段发布原输入回执、运行计时、模型思考与最终回复。1600px 布局中，修复前准备提示先单独出现在 y=80px，首条消息进入后移至 y=160.75px，摘要停靠时正文另向左移 160px。修复后本地保存期间没有单独的正文状态，首条消息与状态自出现起在停靠、浮层和手动关闭摘要三个场景内各自保持横纵位置。回归还保留短暂缺少持久输入行的重读场景。

[Main 首发准备](../electron/conversation.ts)在同一次提交内确认新建普通文本根会话后，使用现有 Session State 读取身份及活动 Run，照常读取待办交互和权限。工作区信任与权限模式仍走原准入及回执。首条命令日志复用该次验证过的会话范围。已有会话的选择和重连、首发恢复、切分支、Worktree 与附件首发沿各自原流程。[主进程首发回归](../test/native-conversation.test.ts)核对读路径、原权限回执和阅读选择隔离。

2026-11-10，完整首次会话 DOM 111项／2378断言、共享页面与侧栏两个完整文件25项／313断言通过；新增回归先复现“行已出现但无选中”，再核首条回执前、selection／模型读取持有期间、输入焦点／草稿及迟到目录／回执不覆盖后来选择。全仓6716文件／9项目类型检查通过。Windows／Bun1.4.4／Electron44.3.0 的相同隔离 Native 制品中，旧renderer直到回执释放才选中新行；修复后10个可见变化状态里，新行首次出现即为唯一导航选中项，fallback到AI标题及完整读取接管均保原行、原输入节点和下一条草稿，每条用户消息单份，实际仅一次`conversation.send`及一次`run.start`，原Run真实completed。测试后台按键未提交的样本保留，前台可见驱动补验无页面异常；普通renderer诊断关闭，使用本地合成Provider，不外推安装版或远端模型资格。本机原始证据已缺失。

2026-11-10，Windows x64／Bun1.4.4／Electron44.3.0：完整 Native caller 60项／647断言、历史展示 DOM 24项／482断言、首输入 DOM 109项／2307断言通过；首输入回归先复现原选择在途时原回执查询另起 activation，再核同一选择、后编辑草稿和单次提交。上述隔离普通制品的可见冷开窗口中，标题 Job／Model 保持 running，首 Run 已 completed、界面显示真实耗时且下一轮已进入 Provider；释放标题后二轮均 completed，24个变化状态中每条用户消息各一份，占位到持久消息保原节点。三次 select 读取均为同一 activation，重试零额外协调；首输入本身的初始协调与用户选择协调分属原有不同准入步骤，不合并其权限。

同一隔离窗口另实际注入配套 Service 崩溃：断线立即撤销活动并保留原文，冷开后原 Run 显示 interrupted，明确恢复前业务 POST 为0；仅一次既有 `run.resume` 将同一 Run 在 cursor612→618重新显示活动，最终cursor708为completed。59个变化状态中三条用户输入各一份、节点保持，未发送草稿和80px阅读位置保留。原模型中断前缀与恢复后新模型内容分别保其原身份，不当作重复输入合并。原始事实在本机同目录 `recovery-*.json/png`。夹具在控制文件热写及关闭时另记录过 JSON 读取异常，不能据此授予无传输异常的全过程资格；后续复验须改为原子发布控制文件。注入崩溃的宿主退出1，健康恢复实例最终正常退出0，原错误保留。

控制文件随后改为同私有目录写完整临时文件后原子重命名，按同配置／Provider URL对受影响的恢复过程补验：准确原Run在cursor720／726／755分别为interrupted／running／completed，三阶段文档均visible，明确恢复前业务POST为0，恢复POST仅1次；恢复后的Provider只有1次进入及其完整结束，未重启旧标题。59个变化状态中四条用户输入各一份并保原节点，下一条草稿和80px阅读位置保留，健康实例正常退出0且该次无控制JSON读取异常。保留原失败与补验的区别。本机原始证据已缺失。

CDP重载后曾出现原生窗口／View均报告可见而文档为hidden，原只读重试按可见性规则暂停；重新冷开并确认visible后完成上述并行与恢复过程。当前Windows菜单的[视图入口](../electron/native-window-menu.ts)没有重新载入，本轮未改Main窗口／View可见性机制，普通冷重开和断线恢复不调用CDP重载；尚未确认该私有调试操作的现象归因，不授予CDP重载恢复体验资格，也不将其外推为普通冷开失败。OS截图工具的应用授权超时，本次图片为实际renderer捕获，不授予OS最终合成或其他平台资格。

本轮真实窗口先发现 SDK 内部重连掩盖断流、旧活动仍为 fresh；[真实 HTTP 回归](../test/isolated/native-history-incremental-http.test.ts)新增断流期间、第二次流申请与零额外 POST 断言，先失败后通过，当前整文件1项／16断言。完整 Native caller 58项／636断言、Controller／执行 scope 两文件17项／98断言、[普通窗口 DOM](../test/isolated/native-history-presentation-dom.test.tsx)23项／472断言通过，后者核提示恢复和原正文节点保留。Windows x64／Bun1.4.4／Electron44.3.0 的独立源码制品接真实 Main／Service／SQLite／SDK 和合成本地 Provider，已连续观察权限未返回时主 Run 终态先显示、保留草稿在权限恢复后发为新 Run、SSE 断流撤销活动、离线完成后由新 ready 接管、迟到跨会话读取与80px阅读位置恢复；三条输入各一份。普通 renderer 诊断常量关闭。最初 Provider 夹具自身10秒空闲断流、修复前窗口及未通过回归均保留。该范围不代证真实远端模型、安装版或其他平台；同Run显式恢复及本机CLI进程分布已补验，限定范围见前述段落与Service owner。本机原始证据已缺失。

2026-11-09，Windows x64／Bun1.4.4，`4a527742c` 加当前工作树：Controller、Native caller、执行 scope、历史和会话五份完整文件在宿主共109项／986断言通过；两份 transcript／history-presentation DOM 完整文件共49项／970断言通过。可控权限 gate 证明它未释放时原 Run completed 与较新同 Run running 均可发布，旧 selection 仍不含权限；突发事件最大在途 View GET 为1，当前选择未追赶外会话水位。旧链路同 gate 下151ms观察窗内零后继 View GET；新链路单样本执行发布约0.4ms，只是本地替身的因果证据，不是实际 Service／Provider 启动预算或性能分布。最终渲染微调已按上述两份完整 DOM 文件复验；这是早期受控gate结果；后续可见窗口过程已在前述段落归位，不扩展安装版、远端模型或其他平台资格。

同一条已验证回复在刷新快照时，如果作用域和正文都没变，沿用已提交的 Markdown 语法树，避免从缓存再次复制。正文或消息范围改变时仍按原校验和可见性条件准备新内容。[回复刷新回归](../test/isolated/native-model-output-cache-dom.test.tsx)

[NativeDirectoryProjection](../src/native-presentation.ts)将运行中和已结束 Run 的 `activity.run.sortAt` 传给 Sidebar。该时间只随本会话保存用户输入推进，Fork 在首次发送前使用分支创建时间。旧目录缺少该字段时保留原兼容逻辑。刷新和重开沿用目录返回的同一时间。已有可读历史基线并且 Main 确认当前选择及权限时，权限选择器可在后续消息补读期间提交。服务端仍用原权限观察号和版本确认写入。[目录回归](../test/native-directory.test.tsx)覆盖发布时间、刷新和重开的排序。

2026-11-09轨迹类型筛选简化：移除顶栏轮次／调用／子调用三个按钮，筛选菜单只保留消息、思考、工具、子 Agent、自动压缩、审批六类。旧时长、轮次、层级条件在Panel归一化为全部，避免隐藏筛选；childAgents缺省开启，普通工具和子Agent独立控制，局部折叠与准确材料继续保留。DOM26项897断言、Workbench与统计17项140断言、UI663／Desktop1426文件类型和定向Biome通过。生产组件通过实际浏览器菜单与子Agent／工具切换观察，重新勾选恢复原12行，证据`type-filter-manual-review.json`；此为隔离桥组件验证，未取得安装态Electron或真实Provider资格。预览服务已停止。本机原始证据已缺失。
## 执行轨迹与离线窗口

在线与离线轨迹使用相同的展示状态合并。执行概览与执行过程分别记录开合状态，共用可调高度的纵向分割线。同一轨迹来源保留手动调整的高度比例。切换开合沿用已加载的事件与已打开的详情。

2026-11-10提交审查修复：在线材料读取权与原清理身份分离，release／显式close立即撤销，关闭未确认仍保准确身份供重试，旧lease不随同scope重开恢复。离线成功pick由Main先退休旧包，Renderer不再重复close旧id；材料按准确readId独立offset与关闭，最多16份（含pending）、128MiB，并在I/O前按已验证section大小预留，换包全撤销且迟到open不占新包预算。Native原材料17项118断言、离线换包12项262断言、离线Main材料11项38断言、Desktop1433文件类型通过。冻结后重建完整Electron候选，真实离线窗口连续三包打开／换包及详情读取通过，无旧包／offset错误、重复行或renderer错误；本机记录原记录。同候选在线隐藏／重开三轮，每轮准确子工具结果均可读、29行不重复；本机记录原记录，没有操作日常Profile。本机原始证据已缺失。

2026-11-10完整 Native 实机复核修复：`electron/trajectory.ts` 只按父读取器确已返回的原 Task carrier／child Session／准确 Run 及原 Store 允许直接子范围，子上界不超过父观测 cursor；材料再核已见原事件与精确 ref／contentVersion，隐藏或换选择撤销证明、取消读取并关闭材料，迟到旧 lease 不因同范围重开而复活。`src/trajectory-related.ts` 重开时在原父游标内只读复核 carrier，未扩大 IPC 或读取任意 Session。UI 在准确挂接证明成立时去掉这一条外部 carrier 的缺父误报，原父关系和其他真实异常保持。Native manager／related／materials 27项209断言、在线 DOM6项59断言通过；UI／Desktop／Agent 类型检查分别676／1433／1194文件通过。完整对话中的自动审批分类、公开压缩边界及待答动作投影归[Agent owner](../../../packages/agent/src/trajectory/README.md)，详情顺序与定高新记录提示归[UI owner](../../../packages/ui/README.md)。

同一耐久工作树、macOS arm64／Bun1.4.4，以独立 HOME／Profile 构建并启动完整 Electron 候选（非隔离 bridge）：Main／preload／Service／真实 Runtime 和 SQLite 配合 loopback 确定性模型，完整对话执行原 Files、子 Agent 内部 Files、自动压缩、风险检查、实际“仅此次”人工批准 Shell、等待子任务及最终回复。修前实际重复分类、回复因果顺序、提示行位移和子材料拒绝均保留失败证据；修后主过程20行、展开子过程29行，无重复身份或工具独占空回复。审批接管连续220帧中14条原历史行与35px工具栏位置稳定；最终候选窄栏1463帧、宽栏1465帧遍历各类型详情及子请求四Tab，原29行身份／纵向位置／高度稳定，Tab client／scroll均38px。隐藏重开3轮均能读取准确子工具结果；冷启动重读模型调用为0。浅／深色实际hover内按钮透明，深色窄栏仅主题1px左边框。最终两份`final-interactions.json`／`final-wide-interactions.json`与`final-tab-restoration.json`记录实际结果；未操作用户日常Profile。此证据覆盖本机完整源码候选与真实执行链，模型由本地确定性服务提供，不代证远程Provider、用户已安装版本更新、其他平台或完整发布资格。本机原始证据已缺失。

2026-11-10其他节点内容补齐：消息附件展示原名称／类型／精确字节数，保0与重复，附件-only不出空正文壳；准确Model输入的四格式inline图片仅用获准原字节，不恢复描述附件或重取URL。子Agent委派先呈现原prompt／taskName／preset，保完整参数JSON；压缩预览按原消息selection展示边界／尾部／范围，触发实测基线与估算分量折叠可读。Interaction公开投影只从原schema闭合提取题干／选项，按原id匹配对象答案；未答、取消、空值与缺封存分开，审批无写动作。Shell／Job展示原输出区间、缺口及丢弃量，计划／步骤独立译状态，Browser／Plan／Question准确空列表与未提供分开。UI纯38项254断言、typed结果16项117断言、树DOM31项1235断言、原材料格式7项34断言、Agent原Evidence与真实ask_user投影5项91断言、Native在线6项59断言及详情目标13项294断言通过；UI675／Desktop1433／Agent1193类型及14文件Biome通过。最终编译组件的连续观察见原记录：原图片解码为1×1、重复附件与0字节保留、子任务原prompt／JSON同页、压缩12200→2600与原保留范围、问答精确选项文字仅一次；Tab栏38px无纵向溢出、正文8／12／14px，窄栏覆盖／宽栏并排均保留，50帧材料挂起→读取及44帧开合原12行几何稳定，关闭焦点回原行。此为隔离bridge中的生产编译Native组件，不授予安装态Electron、真实Provider或跨平台资格。本机原始证据已缺失。

请求边界与独立四Tab：普通请求圆点移至thinking行之前的节点间隙，不占树层级或额外行；含准确Model的压缩另有一点，单context不造请求。点选择原request owner，概述／选项／用量／计时独立于思考内容；旧request_info回thinking，思考不再混请求指标。在线与离线共用presentation merge已纳selectedRequestId/requestTab与原attempt，旧node/request回调不能跨模式改写；Native详情阅读随请求选择／Tab正常进入history，游标／descriptor权威不变。UI纯回归53项678断言、UI DOM27项1172断言、presentation纯回归20项69断言、在线6项59断言、离线12项258断言全部通过，UI669／Desktop1430类型和定向Biome通过。最终采集：299px侧栏两个圆点中心均在anchor行上沿误差0、原9行不变，四Tab实际保留于Native宿主；选项只开原input，用量／计时0新正文读取；请求1／2工具请求数分别1／0，缺usage不补0，普通思考仅一Tab。56帧开合日志位置稳定且焦点回圆点；首次失败attempt准确input-0-3/output-0-4，4attempt仍一逻辑点；压缩／child四Tab准确读取其原Model与child Session范围，不混采用估算或主请求数据。编译组件与隔离桥验证不等同安装态Electron、真实Provider或跨平台资格。本机原始证据已缺失。

请求圆点交付：当前每准确逻辑Model请求一个点，附最早可见切片，不新增行或另一层Agent loop；准确重连不重复出点，子scope、过滤和缺Run证明处不错误连线，普通Tool不按相邻请求猜因果。点选择原thinking/request_info，保原attempt/ref/版本和读取准入。纯helper8项27断言、详情／计时／Loop30项492断言、树DOM27项1074断言、UI666／Desktop1428文件类型及定向Biome通过。生产编译资产采集同Run两请求各一点且原9行不变，24px点按钮中心对齐误差0；分别打开两点查看准确工具请求1／0，56帧详情开合原行几何与scrollTop保持。4次attempt仍1个主点，展开准确child只新增该namespace一点并中断跨scope连线。该证据覆盖隔离桥中的编译组件，不授安装态Electron／真实Provider资格；原完整事件、关系、统计和材料不变。本机原始证据已缺失。

2026-11-09详情紧凑化：Accordion外框和条目分隔线去除，Tab下caption标题与各类型生成的来源文案／组／计数移除；业务路径摘要、原用户正文、准确材料引用和版本title保持。记录信息无时间时不显示空组。Tablist固定39px外高、38px按钮并关闭纵向滚动；正文8px 12px 14px覆盖右侧栏通用18px，首材料无额外上边距。DOM26项1021断言、详情13项287断言、typed result11项78断言、UI664／Desktop1427类型与定向Biome通过。采集299px侧栏中系统／工具Tab的clientHeight与scrollHeight均38、正文首块距顶部8px和无框无caption无来源；21工具正文scrollTop100时Tabtop175固定。浏览器证据覆盖编译组件与隔离桥，非安装态Electron／真实Provider资格；后续只增加overview空记录信息的条件，该分支由DOM与纯详情验证，所核CSS及系统／工具分支不变，复用上述几何证据。本机原始证据已缺失。

2026-11-09详情内容层次：输入／系统切片和消息内容页去掉重复来源行，准确材料版本仍保留在section title和原读取键；系统指令、用户上下文、消息及回复使用Accordion逐项开合，默认首项展开。思考、工具目录、参数／结果、子任务、审批与压缩核对后保持专属结构。DOM26项957断言和详情13项285断言通过，UI664／Desktop1427文件类型及定向Biome通过。生产编译制品在隔离桥浏览器的299px侧栏核对三条上下文首开后闭、多项开合、原粘贴文本保留、无重复来源与水平溢出、透明无边框标题按钮；折回第二项时原日志行y=520保持。此为编译组件验证，未取得安装态Electron或真实Provider资格。本机原始证据已缺失。

2026-11-09移除轨迹常驻冗余：默认不再显示事实覆盖泛化提示、时间轴右侧区间解释及Run行右侧操作统计，Run折叠／展开／筛选也无相同统计title。覆盖状态保留在轨迹信息，真实读取错误、legacy材料缺失说明与child折叠内部摘要继续保留；底层summary及轮次详情不变。

生产组件复用的最终原记录通过原20场景、暗浅×三宽度六场景及新增默认／筛选／折叠／child删减检查、partial coverage按需披露与真实error／重连正文恢复；571帧日志几何稳定，36次材料读取准确，facts不变。同资产完整语义验证原记录通过八种开关组合、筛选、子Agent载入、精确材料版本、Shell观察与断线恢复，浏览器错误及警告为空。主Agent实际核三处默认缺席、信息开关、Run折叠展开、思考详情开合及scrollTop 41.5保持，证据`quiet-chrome-manual-review.json`。原纯统计／Workbench17项140断言、树DOM25项865断言、UI663／Desktop1426文件类型和定向Biome通过；文档同步当前展示规则。此为生产编译组件／隔离桥范围，不授安装态Electron、真实Provider或跨平台资格，未操作用户Profile。本机原始证据已缺失。

2026-11-09思考内容强调：仅沿原正文区增加轻背景、主题边框／2px左强调线与内边距，标题14px加粗、正文14px，保持原资料、长思考折叠和上下分组。当前生产编译组件该组原始材料通过原`--verify --detail-layout`20场景及暗浅×三宽度六场景，571帧开合稳定、26次准确材料读取与facts不变，横向溢出0，错误／警告为空；主Agent观察挂起→正文读取→关闭且原行／scrollTop 28.5保持，并目视核暗色窄／宽、浅色宽截图。仅CSS变更，复用未变TypeScript和数据语义的前次相关测试／类型证据，定向Biome和文档检查通过；生产编译组件／隔离桥资格不扩大为安装版Electron或真实Provider。本机原始证据已缺失。

2026-11-09详情视觉层次调整：思考页移除重复Agent思考caption，由实际模型＋状态摘要行、独立Token用量区、单一思考内容标题和底部紧凑计时构成。详情自身命名container驱动两列／宽栏横排，数字16px、标签10px，保准确0值与缺失语义，不新增统计或材料读取。

生产组件在macOS arm64／Bun1.4.4／Chrome156.0.8078.81通过扩展`--verify --detail-layout`：保留原20场景与26次准确材料读取／facts不变审计，另核暗浅主题×299／495.2／1000.5px六种实际详情；受控四指标均来自显式fixture值，不生产计算合计。前两档2列、摘要146.38px，宽档4列、摘要96.78px；字号层级、正文初屏可见、共同左界、摘要<正文视口30%、计时约30.59px及无横溢出全部通过，572帧开合与日志几何误差≤1px。主Agent人工观察挂起→加载→正文→关闭，原行和scrollTop 28.5保持；主Agent及独立图审核六张实际截图无必修项。证据`detail-layout-verification.json`、`hierarchy-manual-review.json`和`detail-layout-thinking-{dark,light}-{300,500,1000}.png`。相关44项1200断言、UI663／Desktop1426文件类型、定向Biome及文档检查通过。此为生产编译组件和隔离桥验证，保留安装态Electron、真实Provider与跨平台资格限制，未操作用户Profile。本机原始证据已缺失。

2026-11-09分型详情整理：思考首页按实际模型／原状态／显式Token、公开思考、准确原请求记录区间组织，长思考可展开，设置仍在请求信息；普通Tool结果按typed种类突出核心内容和唯一诊断，成功回执按需查看。Shell观察不代替命令结果，child受理／工作／交付分开且旧观察不借未来状态；压缩容量主信息明示本地估算。不补造首Token延迟、生成时长或吞吐量，不变更原Tabs、材料权限或底层事实。

macOS arm64／Bun1.4.4／Chrome156.0.8078.81，当前生产编译制品通过`bun apps/desktop/test/trajectory-browser-runner.fixture.ts --verify --detail-layout --serve`：`detail-layout-verification.json`覆盖20处场景、9次窄栏开合484帧，行身份、行几何、滚动和视口误差均≤1px；宽约495px／窄约299px，全部无横溢出。26次材料读取准确绑定原event/ref/version，未预读Shell轮询正文，facts不变，浏览器错误／警告为空。主Agent人工核思考指标与内容、详情关闭锚点、child三种状态和压缩本地估算，过程归`detail-layout-manual-review.json`；并目视核思考、Shell、child、压缩及文件结果截图。详情／计时／结果3文件30项422断言，树DOM25项856断言通过；全仓7185文件类型、UI663／Desktop1426文件类型、定向Biome、测试归属及文档检查通过。此证据覆盖生产编译组件和隔离材料桥，不代证安装态Electron主进程、真实Provider或跨平台，未操作用户Profile。本机原始证据已缺失。

2026-11-09思考详情精简：按用户截图移除“查看该次公开输出”按钮及思考正文页的材料来源编号，保留思考正文、请求信息和准确输出行。生产组件中人工逐步核材料挂起→思考详情加载→准确正文→请求信息往返→关闭，无按钮／来源编号闪现，原行身份及scrollTop 408.5保持，截图已目视核对；过程见`thought-detail-review.json`。详情13项270断言、树DOM25项850断言、UI660文件类型及四文件Biome通过。此为隔离材料桥与桌面组件验证，不扩大安装版Electron或真实Provider资格。本机原始证据已缺失。

2026-11-09输出占位去噪：成功且完整、准确证明仅含工具调用的Model输出与canonical assistant Message不再占回复行；原事实、准确材料与工具操作保留。输出结构取同一原事件封存的可选`outputPresence`，不按正文加载结果删行；空完成、未读正文、生成前缀、失败／取消／未知和旧缺字段分别表达，空白正文与历史尝试输出保留。真实新事实接管只在同源向前且控制未变时按稳定行及行内偏移保阅读锚点；显式seek／返回最新不被自动纠正。

生产组件在macOS arm64／Bun1.4.4／Chrome156.0.8078.81通过`bun apps/desktop/test/trajectory-browser-runner.fixture.ts --verify --output-state --serve`：`output-state-verification.json`覆盖12种场景，材料取消／加载／详情开合1040帧的行身份、位置、行高、滚动与面板几何误差不超过1px；固定cursor追加45帧保持相对viewport锚点，显式返回最新54帧仅发生预期显隐，准确最终正文可读。原facts、精确材料引用与三个独立toggle保持，错误／警告为空。主Agent人工连续核生成无正文→准确正文、固定cursor新记录提示→返回最新、材料加载与详情开合，以及canonical纯工具空消息省略，原42条事实保留；证据`output-state-manual-review.json`。相关UI纯回归8文件71项824断言、DOM25项849断言、UI660／Desktop1424文件类型及定向Biome通过；全仓7176文件类型、API生成一致性、包边界、测试归属与文档检查通过。真实后端writer、传输与协议验证见各owner。范围为实际编译桌面组件与隔离材料桥，不代表安装态Electron主进程、真实Provider或其他平台，未操作用户Profile。本机原始证据已缺失。

2026-11-09继续排查轨迹冗余：准确Planning runtime补充不再归用户输入，旧混合材料中性标“本次请求上下文”；所有材料的长版本仅title保留。自动审批检查在准确原Command／父执行核实后保留为一条审批，详情读检查内容／规则／结果，不造普通Agent四阶段；成功且已由准确成功父工具覆盖的有限工作树／浏览器支撑Job退出默认，完整模式恢复，运行中及失败／取消／未知保持。无任何attempt材料的system/input/reply空壳省略，thinking与旧准确材料入口保留；Shell空流与无缺口空分片省略，不去重不同序号真实输出。

生产组件在macOS arm64／Bun1.4.4／Chrome156.0.8078.81通过`--verify --input-context`：两种用户JSON粘贴反例、7条原请求／body/facts不变、占位→最终3块、无Host/runtime/长版本/冗长说明闪现，浏览器无错误／警告。主Agent另在同资产隔离事实桥实际操作自动审批概述→检查请求／结果→关闭→全部事件，默认一审批、成功支撑Job省略、完整模式恢复、无材料Model只保thinking、原5条事实不变；证据`auxiliary-manual-review.json`。Shell结果Tab实际核空stdout不占组、真实stderr/退出码/截断/gap保留、不同序号同文输出保两份，原事实不变，证据`shell-empty-manual-review.json`。材料／详情／Workbench／loop／统计5文件51项620断言、辅助树等6文件58项645断言（有重叠，不相加）、Panel DOM23项833断言、UI657／Desktop1419类型、UI构建及定向Biome通过；文档与测试归属检查通过。该范围为实际编译桌面组件与隔离材料桥，不代证安装态Electron主进程、真实Provider或其他平台，未操作用户Profile。本机原始证据已缺失。

2026-11-09冗余与统计口径收口：Run展开与折叠统一使用准确本Run的逻辑摘要，Agent重连归一次处理、Shell多观察归一个工具操作，消息独立，子Run内部另计；子范围载入及8种展示开关不改变主摘要，筛选明确为筛选内小计。默认去重复匹配／固定上界／上下文祖先与来源store标签，筛选后只保一次找到N项；通用详情去重复名称、目标、所属轮次和状态，原记录信息与压缩依据按需展开，普通完整消息不常驻完成图标。系统准备仅同真实Run紧邻请求、双方原身份／完整原引用／已准入完整材料均核实后比较system+公开tools；一致显示沿用，变化显示更新，缺失或预算外不猜，全部阶段仍38px，不额外预读／缓存正文或指纹，准确快照可点读。

生产组件以macOS arm64／Bun1.4.4／Chrome156和隔离事实／材料桥验收，语义回归与同一制品的完整回归均通过。主摘要准确为1次Agent处理／3工具操作／1子任务／1审批／1压缩，四尝试与Shell五观察不重复；8组合、子scope载入、筛选及清除口径均核。相同系统准备仅对当前已准入相邻完整快照给沿用，单独Schema变化给更新，读取接管前后行高／位置不变；比较受512000字符与20000节点预算约束，过大／partial／外来版本／缺中间请求／其他Run均不判同。压缩12200→2600、减少9600／78.7%及三项准确摘要保留，重连4次请求与旧raw合法恢复、Shell／child独立状态和原取消／迟到／重连范围均过；48连续帧几何／双向滚动最大差0，主题边框与透明hover正常，浏览器无警告／错误。主Agent人工核Shell单状态与记录信息展开、主摘要在child展开前后恒定、相同系统准备仍可读准确第二请求，以及最终沿用／更新宽栏实际裁图。现有纯展示／状态58项471断言、SSR13项259断言、Tree DOM21项807断言、SessionTabs30项426断言、材料与子范围Hook12项95断言通过；全仓7153文件类型、UI／Desktop构建、定向Biome、API／边界／测试归属及文档检查通过。此范围不代证安装态Electron主进程或真实Provider，未操作用户Profile；原语义首轮旧重连文案断言失败保留在qmdyQS，最终仅更新断言，不放宽准确尝试与材料条件。本机原始证据已缺失。

2026-11-09工具目录UI优化：系统工具页采用工具数量／准确来源同排、本地名称／说明搜索及紧凑disclosure列表；宽目录单行、窄目录双行，展开显示完整名称并按需挂载说明与Schema，描述不重复。长contentVersion保原title和准确材料键，不在正文铺开。生产组件`tool-catalog-verification.json`在macOS arm64／Bun1.4.4／Chrome156通过：21项目录、83字符版本、263px与779.7px目录分别约56／40px行高、横向溢出0，名称／说明搜索与空结果、无描述提示、长名换行、24段说明完整一次、原Schema一致及搜索保展开均过，搜索新增材料读0，控制台无警告／错误。主Agent人工核最终窄栏数量／来源、Tab切换、native Enter展开和原Schema，并审宽／窄折叠及展开裁图。现有SSR12项216断言与Panel DOM21项773断言通过，全仓7146文件类型、UI／Desktop构建、定向Biome及文档检查通过；无工具／协议版本或读取权限变化。此为生产桌面组件和隔离材料桥的目录范围验证，不代证安装态Electron主进程、真实Provider或全工作台重验，未操作用户Profile。本机原始证据已缺失。

2026-11-09按用户要求移除所有节点的“原始内容”Tab及关联入口。系统、内容、思考、工具参数／结果等阶段详情继续读取准确版本；旧raw选择回节点首个合法Tab，不请求已移除的原始内容。底层原事件、父子关系、生命周期与现有轨迹导出保持，公开材料权限及隐私边界不变。移除原始内容入口后的语义验证与完整回归通过；所有分型均无原始Tab，42连续帧详情开合位置／尺寸／双滚动差值为0，浏览器无警告／错误。旧raw恢复用隔离NativeTrajectory host cache覆盖工具／系统／思考／消息四类，回各自首合法Tab并保原选择与观察；主Agent人工核系统旧失败请求内容→工具目录、消息单Tab、工具概述→参数JSON→结果。纯详情12项216断言、Panel DOM21项773断言、SessionTabs整合30项426断言及材料／子范围Hook12项95断言通过，另有64项467断言的现有纯展示／状态／decoder回归通过；全仓7144文件类型、UI／Desktop构建、定向格式及文档检查通过。上述运行范围仍为macOS arm64／Bun1.4.4／Chrome156的生产组件和隔离材料桥，不代证安装态Electron主进程或真实Provider，未操作用户Profile。以下历史验证记录保留其当时的界面和覆盖范围，不作为当前raw入口仍存在的承诺。本机原始证据已缺失。

对话 Turn 由原 Run 上已核实的用户提问开启，标题在提问前，执行过程和回答在同一个可折叠分组。没有提问的 Run 显示为执行轮次。普通阶段平铺，子 Agent 保留内部执行层级。准确模型owner仍在索引中，旧选择和时间轴定位映射思考阶段；Run状态只采用原Run生命周期。系统准备为系统提示词／工具，消息为内容，思考为思考／请求信息；真实Tool为概述／参数／结果。工具目录仅取准确public request.tools的id、description与完整inputSchema，整行展开且收起时不挂载长描述和JSON；请求信息只呈已公开模型／设置／用量／完整性，不重复其他阶段正文。

2026-11-09平铺展示收口：生产组件语义验证通过。主Run下系统、消息、思考、Tool、审批、压缩和回复同parent／depth且无普通阶段箭头；child carrier保子Run，子Run内也平铺，子Run标题实际缩进26px。无Run的旧记录只平铺到真实Session，不补造loop；原父事实未变，旧Model选择与时间轴转到准确思考代表。系统与思考详情保初始请求及3次重连的4个准确版本，8种展开组合均过；48连续帧开关详情的位置、宽度及双向滚动差值为0，深浅主题边框与hover、取消／迟到、断线重连及子范围恢复均过，控制台无警告／错误。主Agent在同资产人工核入口、主／子loop同级行、子标题缩进、子工具四Tab与展开／关闭／折回过程，并核最终实际截图；系统工具及旧重连版本过程在此前同源迭代资产人工核对。最后变化仅子Run标题padding；旧完整回归未覆盖该子Run分支且主Run padding不变，复用其未受影响的长日志／键盘／工具结果／外栏调宽结论，不以其截图证明新子标题。Panel DOM21项749断言含历史Model／重连alias／思考ID折叠先红后绿，材料与子范围Hook12项95断言、阶段纯规则28项360断言通过；全仓7144文件类型、UI／Desktop构建、定向格式、API／边界／测试归属及文档检查通过。该范围为macOS arm64／Bun1.4.4／Chrome156中生产桌面组件与隔离事实／材料桥，不代证安装态Electron主进程、真实Provider或其他平台；未操作用户Profile。本机原始证据已缺失。

2026-11-09本次阶段详情收口，生产组件在macOS arm64／Bun1.4.4／Chrome156以隔离事实与材料桥验证；同一制品通过最终[语义流程](../test/trajectory-browser-runner.fixture.ts)和当时的完整回归。覆盖同Run两决策仅1loop、第二真实Run才loop2且决策重置、旧无display／无message事实的准确输入与输出、系统工具Tab逐项展开Schema、思考请求信息不重铺正文、消息内容页、名字断线→暂不可读→正在读取→实际名称恢复且不误报未保存；原Shell／child／重连／折叠／取消／迟到／宽窄布局仍通过，控制台错误和警告为空。47帧开关详情的panel／header／timeline／tree位置、宽度和双向滚动差值均为0。主Agent人工核系统提示词、工具Tab及完整参数定义、Run唯一loop与请求归属，并核实际截图。纯展示／状态／formatter73项561断言、Panel与材料／子范围DOM30项376断言通过；全仓7144文件类型检查、UI／Desktop构建、API／边界／测试归属和文档检查通过。后端正文引用外壳的真实封存、原Inspector与准备窗口回归由各owner记录，未读写用户Profile；此受控组件证据不代证安装态Electron主进程、外部真实Provider或其他平台。本机原始证据已缺失。

主过程按 Turn 展示，系统提示词在会话顶部统一入口，具体请求仍可通过请求详情查看自己的系统提示词。系统／请求用户上下文／公开思考／本次输出是原 model 材料的展示切片；新事件仍保原Execution与父子身份，不为展示新增事实。列表只使用已加载的事件投影与公开字段。在线与离线详情共用[材料读取](../src/trajectory-materials.ts)，对已验证的正文以完整原事件和引用复用，缓存上限为最近 32 份且原字节总量最多 32 MiB。固定上界、历史游标、来源、宿主作用域或可见性变化后重新准入。子范围准入只影响该子范围的详情，同一主会话的已读正文继续复用。切换详情取消未完成的读取。暂时失败可重试，已成功的同批材料继续可读，图片 URL 仅在当前详情呈现期间保留。普通思考直接可读，父级和内部绑定ID移至原始记录；压缩仍不公开思考。旧无message事实时只显示准确请求上下文，不用当前消息表补造历史。

2026-11-09，本次逻辑操作改造以macOS arm64／Bun1.4.4／Chrome156的生产NativeDesktop编译组件和隔离事实／材料桥验证，最终制品的语义验证及复用的同制品完整回归均通过。48帧开关详情采样中，panel／header／timeline／tree的x、y、宽度及双向滚动范围差值均为0；深浅主题仅左侧1px且命中主题边框色，hover内部按钮保持透明。完整过程核对8种折叠组合、模型3次重连归1行及准确版本、Shell观察与真实终态、准确子范围、选中child工具后折叠→断开→重连恢复原参数Tab、取消／迟到材料、宽窄布局和拖宽；原事实未变，控制台错误与警告为空。主Agent人工核入口、消息、折叠、重连预览、Shell状态、hover和边框，并逐图核最终宽窄截图。相关展示／状态51项344断言、协议／真实writer42项308断言、Panel DOM17项254断言、子范围／材料Hook10项78断言、Service兼容4项33断言均通过；全仓7128文件类型检查、UI／Desktop构建、格式、API生成一致性、包边界、测试归属及文档检查通过。此证据覆盖实际组件与受控读取恢复，不代表安装态Electron主进程、真实Provider或其他平台资格；未操作用户Profile。本机原始证据已缺失。

[子范围reader](../src/trajectory-related.ts)只接当前原carrier核实的直接child Session／准确Run，固定在父cursor，最多并发3个metadata读取；[共用准入](../../../packages/ui/src/desktop/trajectory/related.ts)用于展开、恢复选择及显示拼接。持久选择本身不授权读取，当前父事实未到时保留选择并等待。选中子任务内部节点后再折叠父级仍可阅读该详情；断线保留已读同源metadata锚点，正文立即清除并取消租约，重连重新读取准确子scope后才恢复，不借父Snapshot或缺Run的Snapshot。原namespace、事件、材料ref与版本继续独立。

[在线renderer](../src/native-trajectory.tsx)经[Main reader](../electron/trajectory.ts)→Client→Service加载固定范围，先核页再保存到本窗口临时IndexedDB，纯Controller／Projector负责播放／seek。[SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx) 从标题栏打开独立轨迹面板，沿当前会话范围读取。隐藏时暂停播放、取消未完成读取并释放 Evidence 和子范围准入，保留同一会话及选中授权范围内已验证的本地事件列表。面板重新显示时沿用该列表，收到变化通知才按当前会话探测新增事件。实时更新复用原事件前缀，历史模式保留固定上界并显示新记录提示。会话、选中授权或运行代次改变时退休原列表与本地材料，原对话草稿与阅读位置由会话 owner 保持。

[前缀reader](../src/trajectory-view.ts)流式扫描完整固定前缀，投影保留安全规范事件、原对象／父子、时间、ref／版本、usage与有限压缩metadata，不保存私有binding或完整正文。第一方公开display只来自原owner封存的有界模型、工具和消息摘要；缺失时不预读Evidence补写，第三方Trace继续排除display。新工作台走索引路径，选择、条件AND／多选OR、搜索和折叠只派生本地展示，不再为详情重扫原事件页。行按原观察顺序全局排列，普通阶段使用平铺展示depth，真实关系留在原事实，38px窗口化日志不把并行调用重排成DFS；全量行政观察以独立rowId区分同对象不同原事件。索引更新保留当前选择与原版本，缺失或筛选外选择给出说明，不回退成首项或祖先。

工作台默认显示消息、模型、工具与子任务、自动压缩和审批。原事实完整保留，主行按准确关联聚合逻辑工作：同一Model的自动重连归一行，Shell启动、Job及读取／等待／停止观察归一行，子Agent派发、carrier和返回归一行；显式重新执行不合并。顶部“轮次”“调用”“子调用”是三个独立开关；轮次和子任务可折叠，调用只精简阶段切片，真实操作保持同级；“时长”独立切换比例轴，条件过滤在单独“筛选”。定义分类、结构祖先、空筛选与临时展开规则归[UI owner](../../../packages/ui/README.md#执行轨迹展示)。顶部轴按可比较的同来源观测时间分域，未知时间保留独立定位，事件顺序模式不冒充耗时。详情布局按轨迹容器宽度决定。小于840px时，概览和过程在上，详情在下，各区可单独滚动。宽容器在执行过程右侧打开详情。两个方向各自保存分栏比例，关闭详情后保留列表位置并归焦。

[分型详情](../../../packages/ui/src/desktop/trajectory/TrajectoryDetails.tsx)按节点选择概述／预览，Tool使用概述／参数／结果；系统、消息和思考使用各自专属Tab，没有通用生命周期列表，原事件／phase／修订继续保存。普通操作概述与筛选使用轻量索引；系统、输入上下文、思考与输出切片在各自阶段Tab读取准确event/ref/contentVersion，其他材料按预览、参数和结果读取。所有节点均无原始内容入口，底层原事件及获准公开材料继续保存和沿原导出规则使用；不开放私有reasoning、权限、transport或任意私有payload；原正式model_output已保存且获准公开的reasoning在Agent loop思考详情直接可读，压缩预览抑制reasoning。结构分组不合成整组输入／输出；Tool接纳、Job终态与child返回保持独立。

[材料读取](../src/trajectory-materials.ts)按来源、快照上界、事件、页签、材料版本和本次请求核实身份。详情选择变化时先更新目标，再启动读取，恢复授权不会打开上一个目标。关联子会话失去授权时，当帧撤下正文和加载占位，取消读取并关闭原租约。迟到的打开结果也要关闭。其他子会话变化不影响仍有资格的缓存。切换来源、隐藏页面或关闭面板会释放读取。分块检查连续偏移、总长和内容摘要，旧游标保持原上界。[关联范围回归](../test/isolated/trajectory-related-dom.test.tsx) · [材料回归](../test/isolated/trajectory-materials-dom.test.tsx)

[材料解码](../src/trajectory-evidence-view.ts)消费受限公开DTO。`tool_input`为原Tool执行请求JSON，空对象、null、缺封存和不可读分别表示；历史Reader不读今天intent或相邻Model补参数。工具结果按原definition／version确定的白名单presentation复用只读结果视图；Files原差异、Shell保留输出／gap、浏览器与PDF正式图片只沿原Artifact读取，不按路径或URL重新获取。旧材料缺少typed字段时仍用原公开文本／JSON回退，不按工具名猜成功或媒体。

压缩概述使用原同口径before／after计数及采用状态，调用usage另列；没有准确发布事实不称已采用，缺值不填0，摘要来自原Model公开输出。Model与发布Context保独立来源和父子，默认当前前缀可沿确证关联说明采用结果；显式旧观察不带入之后发布。消息正文与模型材料同样独立，未完成前缀与之后完成版本分别绑定。

新增`tool_input`不扩大旧manifest、已存grant或原metadata权限，显式重新授权才进入新epoch。第一方材料读取不授予Trace外发。新V1字段／材料的兼容与负向授权回归见[独立兼容测试](../../service/test/isolated/trajectory-workbench-compat.test.ts)；当前读端继续接纳未提供新字段的旧V1事实，不承诺旧闭合schema读端透明理解新增种类。

2026-11-09，macOS arm64／Bun1.4.4／Chrome156.0.8078.81，以关闭diagnostics的生产Vite资产和隔离bridge执行[连续浏览器回归](../test/trajectory-browser-runner.fixture.ts)，实际组件按确认原型对齐四泳道／刻度网格、轻量图标筛选与搜索、彩色类型标签、层级细线、轮次分组、行尾观测时长／状态、蓝色选中态及详情层次。`prototype-dark-wide.png`、`prototype-light-wide.png`是实际1024px容器裁图，沿真实分隔条恢复40%详情并关闭回放；`prototype-drawer.png`是300px窄栏全高详情。独立图审和主Agent逐图核对均无剩余视觉阻断，示例正文没有被填入生产metadata。本机原始证据已缺失。

完整runner核新标签工具入口、真实父级与折叠／键盘定位、首次零材料请求、工具四Tab及原JSON／分型结果／规范Raw、外栏与内详情调宽、AND筛选与空集／单项清除、压缩12200→2600及准确摘要／采用状态、消息、固定历史新增提示及显式返回最新；保留原425条事实并追加200个独立实体后，347项匹配只渲染22行，末项仍可达。所有边界保持在视口内，`pageerror`及console／CDP原生warning/error为空。曾发现菜单Escape收起整栏、窄详情只覆盖列表剩余高度和退出前归焦触发aria-hidden警告；最终修复为菜单消费Escape、覆盖整个轨迹内容区、Sheet完成隐藏清理后归焦，`escapeClosedDrawer`保存返回原tool行／右栏保留／无隐藏祖先的反例。

同一最终资产另由ChromeDevTools page19人工观察：从新标签工具区打开轨迹，工具badge与四Tab正确；窄栏选择立即聚焦概述，键盘Escape退出后回原行且侧栏保留、console无error/warn。外栏键盘调至实测939.609375px后为并排布局，详情375.4453125px约40%，全部日志行38px；四泳道名称、0／4／8／12／16s刻度、蓝色选择与真实父级保持。前序同轮人工亦核压缩采用／摘要及用户消息被时长过滤后仍保原详情；最终暗浅裁图负责原型视觉对照，不以单张图替代过程观察。

离线新材料adapter另在生产编译隔离页面该组原始材料人工逐步核610条事实：滚动／定位610，实际切预览后经4个分块读取原`result-7`，明确已保存前缀，lease归零；切到607–609无材料节点后旧正文立即清除并说明没有公开材料。连续换包关闭bundle-1／bundle-2、清除详情和旧正文，所有调用仅pick/events/close/evidence.open/read/close，console无error/warn，没有Runtime或Provider调用。UI DOM/state16项253断言、在线DOM5项41断言、离线DOM11项124断言、材料hook4项30断言、Session标签30项421断言及既有材料／状态回归通过；全仓11项目7087文件类型、UI／Desktop构建、API、适用边界／测试归属／文档检查通过。原事务、授权、导出／离线及私有材料反例的独立范围见各owner，未变底层结论沿原证据复用。本轮资格限源码、实际编译renderer与隔离bridge／本机受控Service，不授完整安装版Electron、真实Provider或跨平台发布资格。本机原始证据已缺失。

同轮后续用户截图重新揭示行内按钮叠加hover背景、Sheet边缘继承前景色、打开详情抖动，前述静态图审未覆盖这三项过程缺口。修复仅在UI行样式、详情边框、主动focus的`preventScroll`及viewport替换后的绘制前锚点恢复。macOS／Bun1.4.4／Chrome156生产资产的完整回归核对了行／折叠按钮hover与active不叠背景，深浅主题均仅1px主题左边框，窄栏打开／关闭保持横向位置及树滚动38，超过300实体的宽栏详情开关保持滚动5000；无页面异常、焦点隔离警告或浏览器warning。主Agent另从正式标签入口，实际操作300px与758.85px容器的开关、Escape归焦、hover及外栏键盘调宽，并审查连续录屏中13.10–13.77、26.10–26.77、64.80–65.80和94.98–95.65秒的进入／退出画面，未见底层工具栏／时间轴／列表整体位移；录屏资产与clean回归的JS／CSS SHA相同。范围限本次三项源码及受控编译页面，未重新验收安装版Electron或真实Provider。本机原始证据已缺失。

以下2026-11-08消息／树页面的旧证据保留其原日期、构建与范围，不作为本轮新布局、拖宽／覆盖详情或新typed材料的验证。

同日消息上下文迭代在生产编译Chrome156隔离页面`?messages=1`逐步观察：用户原文读准确事件2／`message-revision-2`；回复完成版本10读完整正文后，再从生命周期读取原版本4仍为已保存前缀；第二轮回复从18→19→20持续使用同一message节点及原Model父，更新清除旧正文，完成后可读完整新正文。关闭／重开经历加载占位再恢复同一消息与出参，默认／全量保持四个原消息身份及父关系，草稿始终`Draft A`，材料lease归零，无浏览器error／warn。26个去重过程状态与准确材料请求已记录，预览已停止。这是受控fixture bridge与编译renderer的验证；真实Store／Runtime另覆盖普通输入、steer／follow_up、旧解释公开回答、多来源、旧prefix和namespace降级；没有操作用户Profile、调用真实Provider或重验安装版Electron整链路。定向218项回归和门禁范围归UI owner。本机原始证据已缺失。

同日四类过滤的受控生产编译Chrome156页面（`e8a483d65`加本轮工作树，macOS arm64／Bun1.4.4）逐步观察默认混合树、工具出参原事件12／`filter-tool-output-v1`、显示全量、选择问答再关闭全量回退原工具、自动压缩运行→完成→原结果挂接，以及追加问答不进入默认树、默认／全量关闭重开的选择与Tab保留。重开采样经过加载占位再恢复原压缩节点，没有冒充根节点；原草稿始终`Draft A`，材料lease归零，无浏览器error／warn。索引未到时切换全量保留缓存选择的最后修正另由完整树DOM覆盖。133项定向回归及类型／构建／文档门禁通过，具体范围归UI owner。这是明确fixture bridge与隔离页面的验证，没有操作用户Profile、调用真实模型或重新验证安装版Electron／真实Service整链路；此前未变的读取准入、导出及关闭边界复用下述原证据。本机原始证据已缺失。

同日用户实机截图的42条旧记录经只读核对均在格式启用边界之前（来源620–661，启用边界661，fact均为NULL），不是树投影把已有typed事实改成未知。UI现显示“旧记录 · 原事件类型”，并说明旧格式未保存可读入参／出参；现行未知来源独立标识，旧记录不补关系或材料。当前会话后续新执行即可产生新格式记录。[旧／新混合隔离场景](../test/trajectory-browser.fixture.tsx)的`?legacy`仅属于测试制品：连续观察42条旧记录、现行未知和typed模型切换，旧入参保持明确空态且零材料读取，新模型仍读取原事件3的准确版本；没有改动用户历史或启动用户模型。两份完整纯投影／树18项、完整DOM7项、真实Store隔离schema／reader／flow14项合计39项／446断言通过；Trajectory／UI／Desktop类型及Trajectory／UI构建通过。该补验确认启用前后区分与展示，不代表旧日志能恢复缺失事实。

2026-11-08，`e8a483d65` 加树界面工作树，macOS arm64／Bun1.4.4／Chrome156.0.8078.81：使用生产编译资产与受控 bridge 的[隔离页面](../test/trajectory-browser-runner.fixture.ts)连续观察模型输入、工具结果、授权生命周期、切节点／Tab、断开与重连、历史新事实提示及返回最新。旧材料在切节点和断开时清除；历史位置437、树滚动200保持至显式返回最新，随后上界439且原工具选择保留，原会话消息与草稿各保持一份。关闭重开覆盖“加载占位→原read_file／出参／滚动180”的中间与最终状态；没有短暂冒充根节点。在线长树共437条原事件、425条原长轨迹仍保留，生命周期详情有界分页；另观察[离线页面](../test/trajectory-offline-browser.fixture.tsx)610条记录的宽屏左右分栏、390px上下布局和深浅主题；位置610的原输出明确为已保存前缀，材料lease归零，只有原本地文件接口调用，没有Runtime／Service构造权。53项纯投影／reader及45项UI／离线DOM共98项通过；构建、类型、文档和适用边界检查通过。本段覆盖开发源码及实际编译隔离页面，未重新取得安装版Electron、真实Service全链路或其他平台资格；下述此前列表界面Native证据只复用于未变的Main／HTTP／文件权限与关闭边界。本机原始证据已缺失。

[离线包](../electron/trajectory-bundle.ts)是本产品单文件容器，复用 Client manifest／section 验证；无通用解压、外部路径或 URL fallback。导出由 Main 系统选择目标并在准确 generation 下重核来源，默认只含事件，显式选择后才复制获准 Evidence；先写私有临时文件、核内容并原子发布。[独立窗口](../electron/trajectory-offline-window.ts)只提供 `trajectoryFiles` preload，冷开早于 Runtime／Profile 启动，生产 CSP 禁网络。[renderer](../src/native-trajectory-offline.tsx)没有 Client／Runtime 构造权，包内容只作为查看状态。

含证据导出只复制当前获准的类型化材料。旧封存 Artifact 观察若曾将私有 Model 封装标为可用，准确的 `artifact_scope_denied` 只使该通用材料在包内缺失；对应 Model typed Evidence 仍独立读取。其他 scope／身份／完整性／取消失败继续中止发布，不能借导出放宽通用下载。仅事件包或未封装的可选材料，在原 event/ref 已验证后于材料区显示“此包未包含该材料”；不把正常缺少可选材料显示成整个轨迹读取失败。错误范围／引用、字节损坏和实际读取失败仍明确报错。

桌面设置浮窗已移除「轨迹与集成」。[设置桥](../src/native-settings-bridge.ts)的白名单同时移除 Trace 管理请求和回执。既有 Trace 配置和投递仍由[本机服务](../../service/src/trace-extensions/README.md)负责。

Main 的在途 open／Evidence read 进入原 owner 的关闭屏障；迟到 lease 先登记再核选择，关闭等待这些请求并释放准确原资源。单文件 reader／writer 共享原 close promise；关闭失败保留实际 FileHandle 和原失败原因，不以重开替换。多次初始离线打开串行复用同一窗口建立过程。相关回归归 [Main reader](../test/isolated/native-trajectory.test.ts)、[文件 owner](../test/isolated/native-trajectory-files.test.ts)及[容器](../test/isolated/native-trajectory-bundle.test.ts)。面板展示回调按其原 render baseline 合并实际变动字段，避免列表模式／锚点更新覆盖 loader 已推进的 descriptor 或播放游标；[差量回归](../test/trajectory-presentation-state.test.ts)核这些交错。

2026-11-08，`e8a483d65` 加本次工作树，macOS arm64／Bun1.4.4／Electron44.3.0：[真实在线夹具](../test/trajectory-online-native-driver.fixture.ts)经 SQLite→HTTP→Client→Main IPC→生产 renderer 完成10阶段。逐段观察原游标保留及新记录提示、返回最新后立即切全部事件、流式原 prefix 与完成后旧材料、双向 seek、开合／切 Session、原 WebContentsView 显隐与焦点，以及实际 Evidence 请求等待时关闭 tab。366帧未发现重复可见消息；47次轨迹 HTTP 均200，关闭实际中止原请求并关闭准确 lease，Electron正常退出0。末段切另一 Session 的原始截图处于布局动画中，未作通过依据；同一 Profile 冷开只复验该段，[布局夹具](../test/trajectory-online-native-layout.fixture.ts)逐帧确认最终1100×780窗口内面板完整、无横向溢出，核心 cursor／Model／Command 前后相同。本机原始证据已缺失。

[独立生产冷开夹具](../test/trajectory-native.fixture.ts)在最终构建实际核加载→展开→原保存材料→回退→播放，页面错误0、无HTTP／WS请求、只暴露file bridge、所选Runtime Profile未创建；线上及离线的浏览器组件过程还覆盖长轨迹分页、阅读锚点、隐藏重开与 seek 中间状态；真实过程发现的 closed-controller 白屏、漏新提示、Evidence 布局／锚点及 seek 空白均在原 owner 修复后复验。该组原始材料 另保审批等待→回答→派发、原失败→独立重试→完成、unknown／并行 child、断开期间新增→重连、冷 remount／空态及8项容量的过程图与观察记录；这是生产 renderer 加明确 fixture bridge 的受控验证，不代称 Main 发起这些业务变化。纯播放不新增 Provider、Tool、审批或业务写入。本机原始证据已缺失。

[真实导出夹具](../test/trajectory-export-native-driver.fixture.ts)另在同一原 Profile 完成11阶段：生产按钮→系统 SaveDialog→Main／Caller／真实 HTTP→原子包，再分别冷打开仅事件包与含证据包。夹具只替代系统选路，等待时文件均未发布；两包同为 upper30／28事件，仅事件30998字节／0材料，含证据1163784字节／24材料。99次有限HTTP包含旧私有Artifact的8次准确拒绝；24个材料lease全部关闭，typed原前缀仍可读。前后业务水位30→30、Execution／Command／Interaction和逐条事实摘要相同、Provider／审批调用0，三个Electron进程正常退出，无临时包；原仅事件缺材料时的全局错误误义已修，[冷读定向夹具](../test/trajectory-export-cold-missing.fixture.ts)只复验该包的5阶段，最终 该组原始材料 确认局部缺失说明、关闭后正常seek／返回30，包SHA不变、零网络／Profile／页面错误且exit0；原失败图保持。受控renderer恢复过程也观察到unknown、并行child、原Model结果未知、Recovery及新尝试按序出现，原未知不改写为成功。本机原始证据已缺失。

已退役的 Trace 设置页面曾在生产 Native 经真实 Main／Client／候选 Service 完成空态→安装但未授权／未开启→独立当前 Session 范围与 metadata 授权→凭据提交清空→停用／撤权→卸载。卸载清除所选详情与动作，不再 inspect 已退休安装。过程 cursor 2→2、Model数0、renderer错误0。本机 OS 凭据绑定返回 `service_unavailable`，只确认失败被保留、密码清空及显式清理，未取得 OS 写入成功资格；非活动句柄显示“不可用”。以上限本机源码／候选构建，未据此取得安装版、Linux／Windows或远程 Collector 后端资格。本机原始证据已缺失。

[Native transcript](../src/native-transcript.ts)对原 Run 的 `necessary_condition_unsatisfied` 使用已知完成条件失败说明，保留已保存的正文与工具结果；不把该事实误写成模型连接失败或没有最终回复。异常摘要和正文沿同一处选择，原上下文失败、中断及未知原因的说明保持。该展示不修改完成条件、审批、版本、工具回执或重试资格。[真实 DOM 整文件](../test/isolated/native-transcript-dom.test.tsx)25项／483断言通过，包含已有输出后的失败与冷重建、零重复和无运行中状态；Desktop类型检查1291文件、全仓6558文件／9 projects及定向Biome通过。

2026-11-07普通 `testDiagnostics:false` Native 的真实 Luna／medium 自然任务覆盖三模式中文方案保存、四次计划人答、拒绝后三模式新问题及原计划待答时Full→Auto→Full。40份完整Model输出、80条Execution与10个Run保存；三个计划拒绝均由原Tool返回简短说明并直接结束原轮，零后继Model／实施效果。Full原计划写入与读回成功，模型三次抄错进度Run ID的原失败保留；正是该样本暴露上述错误展示。修复后重建普通制品，沿同Profile冷开逐段观察正确说明、原拒绝历史与新回复，原Run／Execution／Command／Interaction／Message完整摘要和文件字节均保持，零重放，Main正常exit0且三个Session owner释放。报告与原失败边界归[模型验证](../../../tests/e2e/live/model/README.md#当前-v1-扩展验证8秒默认)，不以这次冷读追加真实模型样本或授予其他平台／完整发布资格。

[本地工作树导航](../src/native-worktree-navigation.ts)只消费目录有限 `worktreeSource`，在同 Store 可见根 Session／Workspace 内验证来源。标题栏明确标“返回来源会话”，只有独立无附件的“返回来源项目／会话”沿 [Native](../src/native.tsx)刷新目录、核原 nonce 后调用既有 select。已在来源会话时只说明导航身份，不推断当前执行目录；无来源时保草稿并提示，不向模型回退。导航不创建 Run／Tool／Job、不调用 Git/remove、不改执行根、权限或停止原任务，各会话草稿和阅读状态沿原切换流程保存。Main 只传 Store 已核有限关系，没有新 IPC。

“退出工作树”及 `exit worktree`／`leave worktree` 不再被 Renderer 当成来源导航拦截，而是准确提交给当前 Session 的普通输入。执行中沿原引导／排队规则受理，是否使用 `git_worktree.exit`、审批与安全 Step 边界归 Agent／Service；客户端不直接修改根、不换会话、不把退出解释为删除。下面 2026-11-06 的旧真实窗口证据只保留历史导航行为和未变的草稿／读取隔离，不代表现在的退出词路由已取得真实窗口验收。当前语义由[导航单元回归](../test/native-worktree-navigation.test.ts)和[Native DOM](../test/isolated/native-new-conversation-dom.test.tsx)覆盖明确来源导航、中文／英文退出原文提交及保留当前会话。

当前会话 `use`／`exit` 只改变私有执行根，不改变原空间归属。Store 的实际根会话目录仍按原 `workspace_id` 与可见主体读取，子会话仍保留原父子关系且不升为侧栏根会话；[Main](../electron/native-caller.ts)完整读取目录后，[Native 投影](../src/native-presentation.ts)继续按原 `workspaceId` 分组交给 Sidebar，不按执行路径推断或创建空间。目标 worktree 已登记为另一空间时也不迁移原会话。专门的[执行根与空间归属回归](../test/isolated/native-execution-root-directory.test.tsx)连接真实 SQLite 切换事务、分页目录、SDK collectors、NativeCaller、生产投影及 Sidebar 渲染，覆盖准备／切换／退出、冷重读、第二空间和两代子会话；这是内存传输适配下的跨层测试，不代称 HTTP、实际 Git 操作或完整窗口交互验收。

2026-11-16，macOS arm64／Bun 1.4.4，上述两整文件121项／2550断言通过，Desktop类型检查1619文件通过。更新导航按钮文案的独立 Chrome runner 已构建并启动，但在进入本轮导航操作前的初始保存草稿断言取得空串而非 `Draft A`，尚未完成浏览器全过程验证；不以 DOM 通过或旧窗口证据替代该资格。

2026-11-06，`8364d9e40`加退出／Auto差量、Windows x64／Bun1.4.4／Electron44.3.0：八 workspace 构建后重启普通桌面客户端，在真实旧 linked-r2 项目观察输入草稿→标题栏退出→来源历史、返回 linked 恢复草稿，再以独立“退出工作树”命令返回来源。过程无新消息占位、重复正文或旧会话串入，原来源草稿保持；只读前后核对两个 Session 的 workspace/context/nextSeq、Run/Model/Tool/Job 计数、Git登记和文件摘要完全相同，零新执行，原失败历史不改写。源目录读取等待中的整体变暗曾在夹具暴露，已改为仅阻止重复发送，草稿保持可编辑；最终生产 renderer 已由开发热更新加载。本机原始证据已缺失。

[Native 新对话／导航 DOM](../test/isolated/native-new-conversation-dom.test.tsx)整文件94项／1924断言通过，最后的等待中编辑分支另有12项／142断言定向通过；[导航与原输入](../test/native-worktree-navigation.test.ts)、[输入](../test/native-input.test.ts)及模型合同合计12项／118断言通过。原[会话外壳浏览器 runner](../test/session-shell-browser-runner.fixture.ts)的 `--worktree-navigation` 显式测试制品在 Chrome156 深浅主题各12阶段、309连续帧通过：核目录／选择／历史等待、无模型／缺目录、原来源不动、来源不可见及迟到响应不覆盖后选；等待时普通控件颜色／透明度／编辑资格与矩形保持，期间新草稿往返后完整保留。未见欢迎闪现、重复或跨会话正文，页面错误与业务／删除／权限提交均为0。旧候选证据保留，不以最终图代替过程观察。本机验证不授任意真实模型、完整安装版或其他平台资格。本机原始证据已缺失。

统一 Shell 启动沿 [Shell owner](../../../packages/agent/src/tools/shell.README.md) 使用 `exec_command`。Native 用已核实的原调用和 Job 校验命令、数字会话续读与实际结果。显式后台任务和服务仍以相同原命令读日志和核实终态。

Git 工作树错误沿[Main 工具事实](../electron/tool-message-fact.ts)核原内容、原 Execution 和 Run 的准确 `builtin.shell/git.worktree@1` 注册，再向[Native 工具消息](../src/native-tool-messages.tsx)投影有限 `worktreeFailure`。详情用中文区分进程启动、权限拒绝、Git 命令及核验失败，保留原消息正文和部分／未知效果、清理未确认说明。旧 generic 不从 stderr 或 EPERM 猜审批；可选 Run 读取失败回退原文，不阻塞消息。私有 IPC 不传完整 Run 配置，不增加重试入口、公开调试开关或工具版本。

「等待 Agent 事件」从准确 `builtin.task/task.events@1` 回执取得事件条数和保留期缺口。Runtime 自动从可用位置续读，详情显示简短中文状态，内部位置保存在原执行回执中。[Native 投影回归](../test/native-tool-messages.test.ts)

按派发受管等待时，[Native](../src/native-agent-activity.ts)读取同一确认 View 的原内置等待 Tool 与确切 carrier，按原轮次确定独立等待提示的剩余数量。发送 Agent 消息从原输入和持久投递证明取得收件人、同名锚点及队列回执。发给子 Agent 的消息由原受理回执确认，标题显示已核实的收件人和「已发送」。会话过程中的单条发信和工具组中的发信均由公共工具行独立折叠，沿用该行的阅读状态和原文读取入口。未确认的收件人及投递异常保留详情。已完成的报告从原任务行按准确 carrier 打开，自动接纳仍为续轮提供归属。 [工具回执投影](../electron/tool-message-fact.ts) · [HTML/DOM 回归](../test/isolated/native-transcript-dom.test.tsx) · [真实窗口夹具](../test/isolated/native-collaboration-bundle.test.ts) · [真实 Provider 用量对照](../../../tests/e2e/live/model/README.md#多-agent-错峰完成的用量对照)

[创建组](../src/native-agent-groups.ts)和原任务行依据准确 carrier 显示状态，报告被父轮接纳前即可打开。创建、空闲续作与运行中引导均以同一子身份和准确派发定位。任务状态卡首次打开时定位原任务；同一详情已打开时，重复点击保持原焦点、阅读位置和消息操作栏，不重新打开历史。显式报告链接仍可以重新定位报告。[子详情导航回归](../test/isolated/native-session-navigation-dom.test.tsx)

[子任务详情](../src/native-child-detail.tsx)在共享会话过程内按实际顺序展示初次委派、空闲续作和已被子 Run 接收的引导。Main 核实引导的原 Tool 和接收身份，详情展示原指令正文并使用常规长消息读取。父会话的引导回执留在发出的工具位置。普通 Agent 来信沿各自真实接收位置呈现。已接纳报告在 [Native 转录投影](../src/native-transcript.ts)中保留原来源、独立执行 Run 和 Store 保存的用户 Turn 归属。共享会话按保存顺序呈现每段汇总，读取、复制和子报告入口沿用原消息与 Run。下文的独立结果行、分组回执与历史跳转样本记录此前实现。

2026-12-02，macOS 隔离 Electron 候选用普通用户消息和受控 Provider 验证三份报告。第二份在主 Agent 流式回复期间结算，原回复节点、草稿和输入焦点保持，当前模型请求数不增加。三份回执、一次实际文件读取、两段阶段回复及总结均在一个可见轮次，只有末尾回复包含复制和时间栏。实测相邻回执与前段正文间距为 11.2 CSS px。轮首只保留一条计时状态，主 Agent 执行期间显示「进行中」，纯后台运行时无主 Agent 活动态，终态用时与 SQLite 中各段主 Run 执行时间一致。冷重开可展开原工具及查看子详情，模型请求增量为零。插入无关用户消息时续跑保留实际顺序并能跳回上一段同批回复。实窗记录见 `dist/acceptance/linked-agent-replies-single-turn-timing-linked-9f72152d-8cb5-42b0-b521-ef2fa3786b61` 与 `dist/acceptance/linked-agent-replies-single-turn-timing-interleaved-62c380f8-d8a7-4a4b-80bd-b7b1028ff1ab`。

2026-12-02，macOS 普通 Electron 制品以受控回环 Provider 核对两项错峰完成及单项对照。首项结束时无独立回执，第二项结束后首次显示即为默认收起的两成员组，原节点在展开、折叠及父续轮过程中保持。实窗核对原报告、同批成员子会话、续轮回复顺序和冷重开，冷读取得同一来源且无新模型请求。单项实际显示独立可展开行。帧记录、报告及截图在本机 `dist/acceptance/agent-result-group-4ab4fa2b-186c-408a-8cc8-c87e5c42fb88`。受控结果覆盖本次桌面展示，对应的终态、报告来源和冷读归[存储回归](../../../packages/agent/test/isolated/business/task/collaboration-notifications.test.ts)。

同日的点击查看调整在更新后的 macOS Electron 制品复核。组头可折叠，两个成员依次点击后分别打开准确子标签，并在侧栏显示实际委派和回复。冷开后按 Enter 和单项点击均直达子会话。帧记录和截图在本机 `dist/acceptance/agent-result-navigation-a64aae93-0572-4b6a-a92f-5dd90a837496`。精确 carrier、行级行为及冷历史覆盖见[会话 DOM 回归](../test/isolated/native-transcript-dom.test.tsx)。

三子任务实窗回归使用同一受控场景核对重复展示。旧版创建组先增为四行，三项全部完成后增为六行，续轮回执也再次列出原父轮已经处理的首项。新版创建组从执行中到结束始终保留三个原按钮，续轮只显示后两项。两项均能直接打开子会话，冷开保持相同展示且模型请求增量为零。日志、逐帧数据及截图在本机 `dist/acceptance/agent-creation-unique-a3f17fd6-d3db-4c6d-83b2-2f98bf094ba0`。

[创建组投影](../src/native-agent-groups.ts)从已封存 Model 的准确内置创建批次和 Tool 绑定确定组身份。快速执行视图同时提供批次和 Tool。历史回执领先且该 Tool 尚未被观察时，创建行等待同一视图确定归属。首个 Tool 直接呈现默认折叠的组，后到的回执与子会话名称填入原组，每个子任务在原行更新状态。缺少批次事实的历史按相邻原创建记录归组。活跃等待按原内置 Tool 的精确派发输入或 Store 核实的无参范围归属。已保存回执按原派发、准确范围及有序完成事件恢复。组内等待在活跃与已保存阶段共用「等待 Agent」的标题与工具阅读身份，轮末只提示未归入创建组的等待。跨组等待、归属未知的历史等待和后续思考保留原会话位置。状态组使用已核实的子 Run 证明启动，回执读取期间保留已观察到的终态先后，已保存完成事件按 Store 顺序展示。

同一 Run 连续的不同子 Agent 操作沿同一工具组展示。混合组复用创建组的开合与身份图标，成员按原工具顺序保留真实状态、完整指令和准确子详情。停止和补充工作从已核实的原回执及子任务目录取得图标身份，图标与工具状态及详情操作各自独立。组身份从首条工具来源取得。独立的已封存创建组、普通工具、审批和用户引导保留各自边界。

2026-12-02 macOS arm64，源码外 Electron 候选使用受控 Provider 和两份真实子 Agent 派发验证创建首帧。基线先显示两个独立创建行。修后从发送前采样，首个可见创建即为折叠组，名称分两次到达时沿用同一组节点，焦点和展开保留。第二个名称暂未到达时可见同组等待 2 项，首项完成时同步降为 1，之后同一行接管保存回执。总结、重开和原审批取消范围一并通过。共 111 条断言、133 张连续截图。本机证据为 `dist/acceptance/child-result-message-83aea5e2-0b81-4dc7-adcc-b5a3eeef9011`。

组内文案简化后复跑同一三子任务。首个等待、两次部分完成、保存回执和冷重开均显示「等待 Agent」。验收核实组内只有一行、原节点连续、原回执可展开，独立等待仍显示数量。首次运行在静默时失去键盘焦点，同一制品复验通过 118 条断言，保留 352 张采样。本机证据为 `dist/acceptance/child-result-message-2fc3c238-9936-4250-9a31-a6eb110bdf38`。

2026-12-02 macOS arm64，隔离的源码外 Electron 窗口使用受控 Provider 验证两个子 Agent 错峰完成，共 110 断言、132 帧。后创建的任务先完成，组内等待从 2 变 1，再由原回执接管，等待行保持原节点，采样中无组外等待或完成顺序跳变。父 Agent 在首次子任务完成时仍是 2 次模型请求，两项完成后总计 3 次，冷重开新增 0 次。核对了组内回执正文、组外思考和总结、键盘焦点与输入草稿。本机证据为 `dist/acceptance/child-result-message-2b72f5c4-b024-4540-bca3-846c68df2ed6`。[创建组归属回归](../test/native-agent-groups.test.ts)

2026-12-02 macOS arm64，隔离的源码外 Electron 候选窗口通过 1 项／98 断言，受控 Provider 共 22 次请求，保存 101 帧。按原顺序观察等待、草稿、结算撤下提示、折叠报告出现、展开全文、准确原委派、打开子会话及冷重开。同一协作者的两份派发分别打开，活动父轮接纳的结果归原过程。冷开新增模型请求为零，历史行无重复或动画异常。原证据为本机 `dist/acceptance/child-result-message-ba7ecfb3-a1cd-45f9-abc0-2970bd29f6f0`。发送收件人与按需读取使用 SQLite 原投递和 Desktop DOM 验证。 [收件人回归](../test/native-tool-messages.test.ts) · [发送详情交互](../test/isolated/native-tool-messages-dom.test.tsx)

默认模型目录停用等待工具后，同日使用关闭诊断的独立 Electron 制品及受控 Provider，观察两个子 Agent 错峰完成。父 Agent 先回复并结束原轮，两份结果分别以默认折叠的「Agent 已完成」通知出现，各自先于续跑正文。第一份通知可展开、收回，冷开保留两份折叠通知、正文顺序及原报告关联。原轮提交后父模型请求计数为 2，两次通知续跑分别增加到 3 和 4，冷开新增 0 次。SQLite 核实两份报告共享同一个派发父轮，分别触发 `idle_new_turn`，等待工具执行为零。本机证据为 `dist/acceptance/agent-background-resume-6f09be4f-2d53-4dd0-989c-25fb92cabfe0/report.json`。旧等待整窗夹具通过 `KITE_TEST_COLLABORATION_CANDIDATE` 显式接收仍向模型提供等待工具的历史测试制品。

新常规轮切换为同批续跑后，使用关闭诊断的独立 Electron 制品与受控 Provider 再核错峰结果。第一项结束时原创建组即出现完成行，第二项仍运行，静默 2.571 秒内保持原轮的两次父模型请求。末项结束时同一组显示两项终态，第三次父模型请求接收两份确切原报告，界面出现一个折叠的续跑触发通知和一份汇总回复。冷开保留同一续轮与历史顺序，模型请求增量为零。证据为 `dist/acceptance/agent-background-batch-1d011695-91aa-4fee-9d73-d5a331f5e115/report.json`。

调整组头状态后，在关闭诊断的独立 Electron 制品复跑两项错峰任务。默认折叠、展开和第一项结束后均显示「工作中」，第二项结束后在原按钮更新为「已完成」。53 张过程截图覆盖原组、按钮和展开选择的延续。冷重开默认折叠仍显示「已完成」，展开可以看到两项的终态。混合成功与失败、取消与结果未知另由 [Native DOM 回归](../test/isolated/native-session-navigation-dom.test.tsx)核实。实窗证据为 `dist/acceptance/agent-group-header-0ed551c4-9017-4bff-a793-cb11f4b903d9/report.json`。

回执保留准确子会话和派发 Execution。续作任务显示本次已保存指令的摘要，子 Agent 仍复用其会话和图标身份。显式点击回执的请求只消费一次定位，从准确派发已结算的子 Run 选择最终回复。无法取得失败派发的最终答复时可定位其原委派。子详情仍读取完整会话历史，轮询和标签切换保留用户自行滚动的阅读位置。发给子 Agent 的工具行按原 Tool 回执显示「已发送」，发给直接父级的受理回执显示「发给主 Agent」，实际接收从收件人的「Agent 来信」呈现。Main 核实原内置创建或续作 Tool 的持久受理回执，明确的 `accepted: null` 在原工具行显示「受理结果未知」，热读和冷读均使用同一投影。执行记录保留原终态，报告接纳仍由实际派发和来源决定。原调用确实因正文误填在 `parameters.message` 而在参数校验阶段被拒绝时，创建工具行显示「未启动」、可核实的任务名及固定原因。[桌面实测记录](../../../tests/e2e/live/model/collaboration-codex-native-cases.md)

Main 仅从同一 Store 中核实的原内置 Tool、Run 和保存回执提取补充工作、续作、查询和停止所需的展示字段。目标名称来自同一父会话的原子身份，目录保留查询当时状态并仅在同一派发下显示历史结果。展开补充或续作指令使用原 Tool 的受限全文读取，冷开亦可核对原内容。能核实原 `files.read@5` 权限申请时，父子权限交集中的有效申请提供文件类型、操作和路径，审批仍绑定原观察。对应实窗证据记在[子 Agent 回归](../../../tests/e2e/live/model/collaboration-codex-native-cases.md)。

直接派发与任务详情在同一关闭诊断的普通 macOS 制品用本机登录的 `gpt-6-luna` 中档复验。五项并行、在途引导、普通来信和续作、站会目录共核实 89 个业务模型及 12 份原结果。过程证据包括五行同时工作、错峰阅读及草稿保留、引导全文、普通信在新轮接纳、准确原报告和冷重开。 [本轮实窗记录](../../../tests/e2e/live/model/collaboration-codex-native-cases.md#2026-12-03-直接派发与桌面交付)

2026-12-03，关闭诊断的同一 macOS Electron 候选连接真实配套 Service 和受控本机 Provider，完成四项成功与两项成功、一项失败、一项取消两条实窗验收。84 帧核对了排队转运行、提前打开原报告及草稿保留、「报告已接收」先于主 Agent 汇总、展开后打开准确成员、插入用户轮后的真实顺序和跳回原任务。折叠标题从第一次出现到答复结束保持四个实际接纳成员。每批只发起一次父续轮，冷开均无新增模型请求。本机证据为 `dist/acceptance/agent-current-batch-success-e223861e-327a-44a1-abb2-c322b5d7f08e/report.json`、`dist/acceptance/agent-current-batch-mixed-eaa17093-11e6-4a4b-8722-3b4a13ba015e/report.json`。结果未知的恢复门和原报告留存另由对应 [Core 回归](../../../packages/agent/test/isolated/business/task/collaboration-notifications.test.ts)验证。

2026-11-06，`8364d9e40`加错误分类差量／Windows x64／Bun1.4.4／Electron44.3.0：八 workspace 构建后重启普通 `desktop:dev`，沿真实窗口观察选择来源会话→加载→完整历史→展开已结束轮次→工具组→权限拒绝详情。原 `permission_denied` 显示“策略未批准，未记录用户明确拒绝”、未开始与不自动重试说明，原英文原因只保一份；展开后全部可读，无工作树重试按钮，侧栏原创建历史图标保持。没有提交新模型任务或审批动作；旧模型错误结论保留原文，不追溯改写。此窗口验收仅覆盖已有策略拒绝历史，三类错误的完整执行回归归[Windows tests](../../../packages/agent/test/isolated/tools/git-worktree/README.md)，不授完整安装或真实模型重试资格。

同轮 [Main 工具事实](../test/native-tool-messages.test.ts)35项／1407断言及[实际 Native DOM](../test/isolated/native-tool-receipt-render-dom.test.tsx)17项／272断言通过，另核原消息／Run 注册不符回原文、可选读取失败、畸形 JSON 安全回退和权限拒绝不覆盖显式 partial／unknown／completed。[原聚合浏览器 runner](../test/native-live-tool-aggregation-browser-runner.fixture.ts)新增隔离 `worktree-errors` 场景，用真实 Main 投影和生产 Native／样式逐层展开7种回执，浅色1280与深色780通过；1151帧及阶段图观察加载、折叠、分组／错误展开、原文接管、普通刷新和会话往返。三类提示、旧记录未分类及 partial／unknown／清理说明均可读，原回执各一份，无重试／扩权按钮；刷新保原详情节点和 scrollTop90，切B无旧错误，回A保展开及阅读位置，页面错误与横向溢出均为0。先前 driver 遗漏正常三层展开的失败材料保留于 `QHy3id`、`wKtVy1`，不改产品默认折叠规则。该隔离受控回执验收不代替完整 Electron／模型／发行资格；类型、47份本任务代码 Biome及文档／边界检查通过。本机原始证据已缺失。

[Controller](../src/controller.ts)在核实所选 View 后，并行读取独立的扩展展示、待处理交互、Context、权限模式、工作区信任及活动原 Command，减少会话切换的串行请求等待。全部读取仍绑定同一 activation signal；必要事实完整核实后才发布快照，取消、迟到结果、原命令身份与写资格检查保持。[Controller 回归](../test/controller.test.ts)覆盖并行启动、等待完整事实、100次快速选择及旧权限读取消；[刷新回归](../test/native-refresh.test.ts)继续覆盖通知积压和读取期间撤销写资格。模型目录加载与切换期间的控件稳定显示合同保持。

[NativeCaller](../electron/native-caller.ts)将 SSE ready 的同选择 reconciliation 登记为当前读取的后继，等待原显式选择读取结束后才启动，避免互相取消代次；真正读取前重核选择、关闭与取消状态。显式选择等待已登记的后继完成，实际读取错误继续传回，切换后的迟到结果仍拒绝；其他只读调用保持原 drain 范围。2026-10-26 macOS arm64／Bun 1.4.2 在本轮清理工作树先复现模型输入目录的 `native_selection_changed`，修复后 [Caller 门控](../test/native-caller.test.ts)、[原 205 请求目录](../test/native-model-input.test.ts)、Controller 与刷新四个完整文件为 55 pass／0 fail／541 assertions，Desktop 类型检查通过。此为受控回归与真实 Core／Service 目录验证，不替代完整默认、实际窗口或其他平台资格；下文原失败记录保留当时范围。

2026-10-25，Windows x64／Bun1.4.3，`aefb47472` 加本次读取 diff：上述两份完整回归13项81断言通过，Desktop／Agent typecheck通过。由[会话文件浏览器夹具](../test/session-files-browser-runner.fixture.ts)派生的本机隔离入口 当时的临时探针 使用真实 NativeCaller／HTTP／SQLite、两个会话及受控分段模型，实际观察发送接管、会话切换、长回复上滚、草稿往返及页面重载后完整尾段；用户和Agent消息各保一份，切到其他会话没有旧正文或草稿。本次未量化真实安装窗口的切换延迟或复验原1.1GiB内存峰值。额外[导航DOM](../test/isolated/native-session-navigation-dom.test.tsx)为27通过／3项执行状态断言失败；[会话外壳浏览器夹具](../test/session-shell-browser-runner.fixture.ts)在“上次状态”文案断言失败，均未计为通过，也未改其断言。它们的模拟桥不经过本次Controller读取实现；原完整UI／安装资格不由本轮定向结果取得。本机原始证据已缺失。

普通 Workspace／明确外部路径写入的完整快照同样复用消息内交付卡。外部文件只提供原交付的阅读，不借用 Workspace 的编辑器打开权限。2026-10-23 最新 Main／交付 DOM 两文件12项118断言通过；工作文件删除、改动不改变原快照，中文跨页仍完整。受控浏览器中 Plan 修订为版本2后，选择 Auto 并批准，原待审卡退出、原轮次继续结束；此结果不外推 TUI／安装版资格。

会话文件已接入 Main 字节准备、稳定导入、原消息绑定及后续 [Files 读取](../../../packages/agent/src/tools/files/README.md)；输出和 Plan 的准确会话文件可由现有文件入口打开。下述受控页面、IPC 合同与真实 Node 冷查分别证明其覆盖的路径，不替代完整 Electron 安装制品或其他平台资格。

会话输出在对应工具消息提供“查看本次交付的文件”。[历史 reader](../electron/file-changes.ts)核原 succeeded Execution、原结果 revision、scope、Artifact 成员及完整 hash／size，按完整 UTF-8 边界返回每段至多64KiB；界面提供续读和回到开头，当前文件被改动或删除也不改旧版本。“打开当前文件”仍单独走原编辑器路径及准确登记重核。历史读取目前沿 Client 完整 Artifact reader 后分页 IPC，不宣称流式磁盘分页或大文件内存限额。

本地 `files.view_images@1` 和 PDF `files.read@5` 复用[图片 reader](../electron/input-image-reads.ts)及 [NativeUserImages](../src/native-user-images.tsx)：Main 只接观察到的完成 Tool 消息和索引，核原执行及准确引用；图片工具1至10张PNG、每张最多8MiB且整批16MiB，PDF仍最多4张／16MiB。renderer 不能指定任意引用或路径。后继轮次、Fork 与冷历史按原来源读取，预览缓存只负责显示，不承担历史保存。原件和实际模型图片的持久目录由[Files owner](../../../packages/agent/src/tools/files/README.md#本地保存与缓存目录)维护。

图像工具按原调用顺序在轮次过程内展示独立卡片。思维链在图像工具行前后分段。准确成功回执显示「已查看 N 张图像」及 120px 圆角缩略图。实时执行默认展开，历史默认收起，用户手动开合优先。计数只来自 Main 核实的成功引用。收起所属轮次或图片详情时暂停读取，折叠动画保留已验证画面，结束后卸载详情。重新展开按[会话缩略图的窗口生命周期](input-and-startup.md#markdown-与附件输入)复用显示资源。[原执行来源回归](../test/input-image-reads.test.ts)覆盖图片／PDF 跨 Fork 与伪造 scope 拒绝，[Native 页面回归](../test/isolated/native-tool-receipt-render-dom.test.tsx)覆盖历史默认收起、准确计数及收展复用。

2026-11-04，`686a384e5`加本次diff、Windows x64／Bun1.4.3／Chrome156：[实际 Native 页面回归](../test/isolated/native-tool-receipt-render-dom.test.tsx)10项139断言、工具聚合29项1124断言通过，包含后续普通工具加入时保留已展开图片。浏览器12阶段（含10图等待／完成／折叠）逐图核对通过，缩略图完整120×120、阅读位置保持、单图最多一图、10图同次恰10张且顺序一致、取消／切换后零租约，hash失败的重试文字在深色主题可读且实际恢复；夹具最初误等不会结束的CSS滚动时间线，已限定等待普通披露动画并设置5秒上限；串行最终构建与12阶段均通过。全面更名后的Main来源、实际Native页面和聚合回归再次通过；上述更名前的Chrome像素证据按未改变的中文文案、布局和读取生命周期复用，不冒称已重跑该浏览器程序。此前全窗口自动化初始化失败，未取得完整Electron窗口或安装资格。本机原始证据已缺失。

2026-12-05，`3b01704f2` 加本次改动，在 Windows x64／Bun 1.4.4／Chrome 158.0.8127.108 运行 [隔离浏览器入口](../test/tool-image-preview-browser-runner.fixture.ts)，23 个检查点通过。逐帧观察发现展开裁剪一度被当作滚出视口，缩略图中途消失，修正后两次展开露出的画面持续有图且无加载状态。用户图片滚回及工具重新展开均复用同一 URL，新增读取和转换均为零。取消、会话切换、失败恢复、十图顺序和冷重开均已核对。该夹具使用生产渲染组件、受控读取桥和 Chromium 编解码，覆盖到组件层。原轮次顺序与持久回执接管另由 [轮次回归](../../../packages/ui/test/desktop-reasoning-turns.test.tsx) 和 Native 页面回归覆盖。

同日先在 Windows x64／Electron 44.3.0 的真实桌面窗口、配套 Service 和隔离 Store 复验图片缓存。通过正常附件入口发送一张 1600px PNG，受控本地模型依次调用 `read_file` 与 `view_images`。两张会话图均显示为 512px 缩略图。连续两次展开与滚回前序消息均无新增图片读取或转换。放大读取 1600px 上传原件，切换会话和完全退出重开后原会话恢复，原任务无新增模型调用。实测使用合成图片和隔离本地模型。该次窗口的图像工具在轮次折叠区外，轮次归属随后按用户确认调整。

以 `747914658` 加本次修改在同一 Windows／Electron 环境复验轮次归属。实际轮次交替执行三次 `read_file` 和两次 `view_images`，两张图像工具卡在「进行中」内按调用顺序独立成行，均默认展开并显示 512px 缩略图。手动收起第一张并开合所属轮次，第二张复用同一缩略图且无新增图片读取。进入「用时」时保留两张卡的开合，收起轮次后最终回复仍可阅读。完全退出重开后，展开历史过程时两张卡默认收起，未发起图片读取。手动打开第二张后再次开合所属轮次，保留该卡的开合并复用显示资源。该次验证使用合成图片、受控本地模型和隔离 Store。

2026-10-23，`ba34a2e6` 加本轮修复、同一 Windows 开发环境：实际页面观察复制中源文件变化的失败提示、准备中状态、显式取消保留草稿与后续重新添加。补正准备完毕但界面未接纳的生命周期：signal 保持到 `addFiles` 接管，失效输入或丢弃的晚结果释放准确 Main 项，已接纳附件不随准备结束删除。[准备 owner DOM 回归](../test/isolated/native-input-files-dom.test.tsx)1项34断言和 [Composer 回归](../../../packages/ui/test/isolated/prompt-editor.test.tsx)8项78断言通过。最新页面再次混选文本／PDF／图片，实际观察发送占位→一条持久用户消息→三次读取→页图与报告交付→终态；源文件删除后重载，原图片、页图和历史正文仍可读，没有重复消息或卡住。该观察使用上述隔离浏览器桥，仍不代证完整 Electron 安装窗口。

2026-10-23，`5c28cd1fd` 加当前会话文件工作树、Windows x64／Bun1.4.3：[会话文件浏览器夹具](../test/session-files-browser-runner.fixture.ts)通过真实页面、Main 请求、HTTP、SQLite、Artifact 与受控模型逐步观察三种附件准备、删除临时源文件、发送占位接管、文本与 PDF 读取、页图、输出写入、进程关闭后重开及后继编辑。旧报告与修改后报告同时展开核对，各保原版本；过程未见重复消息。原 Plan 文件经普通 Files 修订后，审核显示相同修订正文和版本2。Main／DOM 历史交付与工具展示三文件23项284断言通过。夹具的传输桥、模型和私有 UI 数据端口是测试替身；不证明完整 Electron IPC、外部编辑器启动、真实模型识别或安装版资格。普通侧栏在此窄视口出现零宽现象，未计作通过；消息内交付阅读独立可用。

Desktop renderer的普通图标沿共享`--ui-icon-size:14px`，原16px的设置返回、设置分类及提供商页面SVG局部覆盖同步消费该变量；按钮点击区域、文字字号和原生窗口／托盘资源保持原规则。

产品展示名称统一为 **Kite**：共享侧栏、启动页、页面与窗口标题、关于菜单和原生提示使用相同大小写。原 `kite-native` 运行标识、workspace 包名、IPC 与本机偏好键保持，已有用户数据路径保持。
