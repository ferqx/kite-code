# 计划、草稿、模型与设置

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L2791-L3632)

## Native 存储统计

分段图与分类行静态展示当前配置的用量，首次读取按实际分类行预留空间。同一设置窗口、连接代次与 Store 下重返页面时，保留上次成功的统计并重新读取。刷新保留图例。[浏览器几何回归](../test/settings-geometry.fixture.ts)按已知字节数核对色段宽度和悬停时的样式稳定性。

图例将每类名称、大小和占比放在一起，随可用宽度换列。「已归档聊天」和「本地工作树」仅右侧的「管理」按钮可点击。两者通过[设置工作区](../src/native-settings-workspace.tsx)分别进入「应用 → 归档」和「Agent → 工作树」，与侧栏入口共用页面和导航选中状态。工作树页复用执行环境的[默认工作树目录表单](../src/native-worktree-settings.tsx)，下方复用归档页的[列表行](../src/native-settings-list-row.tsx)，按项目 ID 分组，以创建会话名和工作树目录作为标题和副行。「未知项目」合并无法匹配项目的记录和目录中发现的未登记工作树，显示在已有项目之后。刷新按钮只反映列表读取状态。[公共设置图标按钮](../../../packages/ui/src/desktop/SettingsActionIcon.tsx)用于刷新和删除。点击垃圾桶后只读取目标标识、会话信息和占用状态。Main 按窗口、连接代次、Store、目标和摘要一次性复用刚读取的结果，不在弹窗前启动 Git Worker 或遍历文件树。等待确认时保留原图标并拦截重复点击。Main 确认通过并准备提交删除时发送 `settings.storage.removing`，设置窗口按 Store、连接代次和进行中的目标匹配，仅对应按钮显示忙碌状态。会话运行中使用设置 Toast 提示，不打开确认框。离开页面后不再提交等待核验的请求。删除操作只提交原创建命令 ID 或发现项 ID 与核验摘要。取消保留原行。成功后移除对应行，按服务回执更新会话侧栏和当前选择。

[归档页](../src/native-archive-settings.tsx)沿用原有的单条[归档删除](../electron/caller/archive.ts)。[工作树列表](../src/native-storage-management.tsx)经 [Main](../electron/caller/storage.ts) 核验目标，用户在[独立确认窗口](../../../packages/ui/src/desktop/FullPermissionConfirmationDialog.tsx)确认后执行[工作树移除](../../service/src/desktop-startup-worktree-coordinator.ts)。关联会话存在时，弹窗仅列出会话名和风险，默认焦点为取消。仅已展示并明确确认的联动删除可记住「不再提醒」，作用域为当前窗口的 Store 和连接代次。跳过提示仍需重新核验。离开设置不取消已提交的删除。重新进入时按服务端在途任务和持久预约恢复行内忙碌状态，只轮询相关工作树，不重发删除请求。工作树路径只用于展示，界面不能指定文件系统路径或请求删除某类存储文件。

[设置页](../src/native-storage-settings.tsx)按需请求 `settings.storage.read`。[Main](../electron/caller/settings.ts)核对 Store 与 generation，通过[配套服务](../../service/src/desktop-storage-usage.ts)只读汇总会话、资料、工作树、设置与其他数据。[设置桥](../src/native-settings-bridge.ts)仅传递分类字节数和工作树统计不完整标记，不接受路径。分段比例按分类字节数合计计算。见[桥接回归](../test/storage-usage.test.ts)和[设置交互回归](../test/isolated/native-storage-settings-dom.test.tsx)。

## Native Skills 只读目录

输入框的 `@` 技能候选由 [NativeCaller](../electron/native-caller.ts) 读取完整技能目录，按可用性和筛选词返回候选。未选项目的新对话通过既有用户目录按同一 revision 读取各页，仅返回可用的内置和用户级技能。选择项目后使用该工作区的候选查询，候选缓存随作用域切换，发送时仍按目标项目核验技能 ID。[Main 回归](../test/native-caller.test.ts)核对两类目录、筛选和分页，[新对话 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)核对未选项目时等待、失败重试、选中技能、焦点和切换项目后的草稿与候选。

2026-12-08，Windows／Bun 1.4.4，`c62f6f6bd` 加工作树。Main 引用回归 2 项、新对话与草稿 DOM 回归 5 项、Service 用户技能目录 6 项及共享引用浏览器回归通过。新对话过程使用 Native 生产组件和受控桥接，安装版 Electron 未复验。

新对话和已有会话将项目目录中的显示名称传给共享输入框，作为 `@` 根目录文件候选的位置说明。

Kite 源码仓库通过 [项目配置](../../../kite-agent.jsonc) 登记两个开发技能。基于 `c80e5f5ec` 的 macOS 隔离本地 Service 检查了工作区信任、五个内置和两个项目候选、名称筛选及引用身份复核。[浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)在 1280px 深色和 480px 浅色窗口核对菜单展开、滚动到项目项、键盘和鼠标选取及输入焦点。安装版 Electron 未参与该轮验证。

候选的来源标签使用工作区目录的作用域及与设置页共用的内置技能识别规则。来源缺失时省略标签。保存引用时继续使用原技能 ID 和名称。 [技能来源识别](../src/skills-bridge.ts) · [UI 候选展示](../../../packages/ui/README.md#markdown-提示词编辑)

本机 macOS 的 [引用菜单浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)在 1280px 深色和 480px 浅色窗口核对三种标签、窄列裁切、同名 `xlsx` 筛选、键盘导航和鼠标选取。选中的用户技能以准确 ID 保存到草稿，输入焦点保持。Main、编辑器与设置回归通过。

同名引用回归沿同一浏览器入口连续选择用户版和内置版 `xlsx`，核对完整名称仍可筛选、第二次选取后菜单关闭、输入保持聚焦且草稿同时保存两个 ID。[桌面发送回归](../test/isolated/native-new-conversation-dom.test.tsx)核对新对话与已有会话在移除失效引用后，仍将两个有效的同名技能 ID 随正文提交。

[引用菜单浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)在 1280px 深色与 480px 浅色窗口逐帧核对连续筛选期间的位置和高度。旧查询迟到时继续显示占位，当前查询返回后替换成实际候选。等待期间按方向键或 Enter 保留输入与光标，选择与发送均未触发。

[Main 的引用候选](../electron/native-caller.ts)在空查询时返回全部可用插件。输入关键词后按组限制匹配数。纯技能插件须有可用技能。带 MCP 的插件须有已启用且在当前工作区就绪的服务，内置应用还须已授权。含 MCP 的匹配结果不跨次缓存，读取失败或未选择项目时不提供连接候选。[候选读取](../electron/caller/references.ts)在项目技能目录不可用时单独核实全局内置和个人技能。草稿中无法核实的项目技能仍须等待项目目录恢复。发送前重新核对安装、启用状态与授权。详见[插件设置](preview-and-plugins.md#native-插件设置)和[Main 回归](../test/native-caller.test.ts)。

[NativeDesktop](../src/native.tsx)在内存中按连接代次、会话、工作区、执行根和信任状态复用 `@` 候选。Git 工作区的文件观察、技能及插件更新和任务结算为同一作用域提供新的读取版本。窗口重新获得焦点时更新文件引用候选的读取版本，项目目录沿用注册和选择事件更新，普通切回不重读项目列表。来源版本变化后，旧项立即失去选择资格，原菜单保留占位。目录部分读取失败时只显示本次确认的候选且不缓存，整次失败不沿用旧项；下次查询仍可重读。切换会话时，只读草稿预览与就绪后的输入框共用引用解析，内部标识保留在原草稿数据中。发送占位和历史正文沿用各自的附件名称，识别紧邻文件的技能或插件引用。点击发送时继续通过 Main 核对草稿里的技能和插件 ID。[引用菜单浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)在 1280px 深色和 480px 浅色窗口核对在途重开、长时间后复用、观察到变化后就地替换及不同会话隔离。

[设置导航](../src/native-settings-layout.tsx)按应用、Agent 和连接分组，搜索只筛选本地分类和字段名称，不挂载目标页。常规管理语言和默认文件打开方式。「应用 → [归档](session-controls.md#会话归档)」在同一列表中显示聊天和所属项目。列表内容仅供查看，可按项目筛选和搜索。搜索、时间和项目筛选共用单行表单样式，窄窗口下搜索框独占一行。Agent 下的执行环境管理 Windows Shell 和工作树目录，两项均不可用时显示空状态说明。工具与能力页按宿主支持显示网页搜索，沿用原写入等待边界。网页搜索和 Windows Shell 的设置说明随标题显示，读取结果与异常不改写说明。

「工具与能力」的两个操控开关共享同一份技能目录与写入锁，复用 NativeSkillsSettings 的用户目录读取、版本校验、启停和回读，仅以保留 ID 和内置来源匹配电脑操控及浏览器技能。单项技能停用后引用候选按当前目录过滤，模型目录与执行资格独立。「允许操控电脑」与「允许控制浏览器」的执行限制由[服务端](../../service/src/control-settings.ts)按当前用户设置核验。窗口重新聚焦时，电脑操控页、`computer-use` 详情和含该权限要求的技能列表重读服务端核验的状态，列表保留原卡片和焦点。仅当 macOS 主动启用 computer-use 收到 computer_access_required 时，主进程优先启动随包程序的原生引导，失败时打开固定的辅助功能授权列表，保留原错误和手动路径。读取、重新聚焦及关闭技能均不跳转。

在明确授权调用付费模型、传入截图并操作本机窗口时，可用 `NODE_ENV=production bun apps/desktop/test/native-computer-runner.fixture.ts live-vision` 验证隔离 Chrome 画布。检查模型收到窗口图像、红色圆形点击变绿、蓝色圆形经过中间位置到达橙色目标。

在明确授权调用付费模型和操作本机应用时，可用 `NODE_ENV=production bun apps/desktop/test/native-computer-runner.fixture.ts live-openai`。此模式从本机配置选择唯一已启用的 OpenAI 官方 Responses 路由 `gpt-6.1-terra`，使用现有凭据和隔离的完全访问测试工作区。模型自主操作计算器和文本编辑。实窗夹具在提交前安排计算器与测试窗口的位置，验证右侧两种应用的窗口帧。对照目标实窗检查 macOS 共享指示器在捕获时出现、结束后还原。驱动在执行中约每 150 毫秒只读采样，默认不点击分组或步骤。轮次结束后退出并重开 Electron，读取同一会话，不重复发起任务。[结果核对](../test/native-computer-evidence.fixture.ts)核对执行中、完成和重开后的分组折叠状态及原始模型调用。显式追加 `--inspect-results` 后，驱动才会在轮次完成后和重开后单独执行交互测试，核对步骤顺序、描述、脚本返回值、相邻结果和展开收起动画。[特殊字符样本](../test/native-computer-text.fixture.ts)覆盖单双引号、反斜杠、换行、制表符、中文与表情，按原生请求、编辑器回执、磁盘字节和读回正文比对。

[电脑操控实窗验证](../test/native-computer-runner.fixture.ts)使用隔离资料、回环模型和实际 Electron、Service、计算器与文本编辑。仅在明确要操作本机应用时运行 `NODE_ENV=production bun apps/desktop/test/native-computer-runner.fixture.ts document`。可将末尾参数换为 `click`（从零开始点击 7、8）、`foreground`（夹具先把新文稿放到前台，再分步输入和保存）或 `save`（后台独立保存，检查自动写盘或明确的未保存结果，保存菜单不可用时核对独立错误行和文件仍为空）。夹具输出临时目录，[驱动](../test/native-computer-driver.fixture.ts)从聊天框发送并观察工具和轮次终态。

macOS arm64 实测两次点击后先后读到 7、78，再次读取仍为 78。新文稿后台一体操作和前台分步保存均独立回读了两行文本的 39 个 UTF-8 字节。后台分步输入已在编辑器回读，10 秒等待期内文件仍为空，保存菜单不可用时没有报告成功。之后独立复查磁盘，应用已写入相同的 39 字节。测试使用受控模型，未验证外部模型的操作选择。

Skills 详情按名称、简介、独立滚动的 Markdown 正文及来源展示，正文不受旧设置说明的小字号和弱化文字色覆盖。内置 `browser-use` 和 `computer-use` 按服务保留的内置 ID 标为“内置技能”，其他未记录来源不猜测。[卡片](../src/native-skills-settings.css)的文字区较窄时，来源和状态单独占一行，简介缩为一行。全局目录的能力快照仅供参考，列表和详情不显示“可用／不可用”徽标。停用时显示“已禁用”。内置 `computer-use` 缺少 `macos.accessibility` 时，卡片改为“需辅助功能权限”，详情显示系统授权路径。授权确认后仍按用户开关显示。[权限变化回归](../test/isolated/native-skills-settings.test.tsx)覆盖返回列表及手动关闭的情况。配置或读取异常保留“需处理”和中文原因。详情不展示“所需功能”等工具依赖信息，实际Run依赖门禁保持。标题栏返回列表，Esc 优先关闭菜单或确认框。完整分页、原条目身份与失效恢复仍由内部观察核实。

[正文 reader](../electron/skill-catalogue-reads.ts)使用独立read ID与真实attach generation／Store，另经 `settings.skills.document` 和 `.close` 固定原技能、版本和目录revision；迟到、替换及关闭只影响所属读取，不与目录分页共用取消租约。Renderer使用共享闭合正文verifier，明确打开详情才读取，移除frontmatter后交由公共Markdown呈现；不执行示例或提供文件／资源读取权限。已核同一目录revision的正文刷新保留视口和阅读位置，失败正文可沿刷新重读；不同技能与版本重置正文视口。来源变化、换版、目录失格或Store变化不能把旧正文发布到新详情，正文读取失败通过统一错误 Toast 说明，刷新恢复入口保持原位。持续取舍见[正文预览决定](../../../.agents/notes/implemented/feature/2026-11-04-native-skill-document-preview.md)。

2026-11-04，Windows x64／Bun1.4.3／Chrome156，本轮七个相关文件的可执行范围共35项通过，覆盖人的版本绑定预览与原模型依赖门禁、真实HTTP认证／旧revision／字节上限、闭合Client响应、Main读取替换／迟到／关闭与中文详情。两个原符号链接用例分别在Agent与Service完整文件尝试时被Windows的symlink权限以EPERM拒绝；原断言保留，未计入通过，也不取得相应路径／平台资格。Agent／Client／Service／Desktop类型、生成API一致性、边界及workspace检查通过；新隔离工作树的Web导出资产先沿原build生成。当前目录的实际Native设置页和编译CSS在隔离Chrome逐步核深浅主题×1280／800px四组20个阶段：正文读取中、Markdown完成、切换、键盘滚动、刷新保留位置、关闭焦点、版本失败与刷新恢复均通过，零业务提交及页面异常。未重启用户窗口或重验正式安装版，新Main与Service接口需完整重启应用加载。本机原始证据已缺失。

同日修正全局目录的执行状态误判：上述[页面DOM](../test/isolated/native-skills-settings.test.tsx)15项通过，覆盖能力快照变化后仍不显示依赖信息、正文保留，以及禁用和真实来源异常提示；Desktop typecheck与本轮Biome检查通过。沿同一隔离Chrome逐步核明暗主题×1280／800px四组20阶段，移除误导徽标、“所需功能”与功能供给判断，加载、切换、滚动、刷新、关闭焦点及失败恢复均通过，零业务提交和页面异常；本次仅改Renderer展示，Agent／Service／Client及Main门禁未变，复用上段对应证据；未操作用户应用窗口。本机原始证据已缺失。

主侧栏和设置中的「插件 → 技能」共用用户级全局目录，无需创建或选择 Session／Workspace，只展示用户配置及可信用户／Profile 位置的名称、摘要、来源及禁用或异常提示，不合并项目配置。[Main reader](../electron/skill-catalogue-reads.ts) 封存实际 attach generation 与 Store，使用 `user_skill_catalogue` capability 和 `listUserSkills`；open 只接收 generation/read ID，open/next/close 不排队在 controller refresh 后。Main 保存原 revision/cursor，使用现有 HTTP 合同的 1 MiB 单页上限减少完整目录的重读次数。关闭、连接或 Store 身份变化只中止所属读取。切换 Session、观察 epoch 更新和移除 Workspace 不释放用户目录。[IPC](../electron/native-ipc.ts) 不接收 renderer 提供的 Session、Workspace、路径或执行 authority。

[完整读取](../src/native-skills.ts)复用公共 Client 的闭合用户页 verifier，穷尽同 revision 后才发布，无总目录截断。主侧栏的技能卡片在[插件页](../src/native-plugins-page.tsx)打开正文，设置列表只提供开关。技能描述始终位于封面的名称下方，最多显示三行，悬停可读全文。正文使用独立 ScrollArea。详情复用设置的启停操作，删除入口位于详情右上角的更多菜单，底栏保留试用入口。[技能操作](../src/native-skill-actions.tsx)按当前正文复制 Markdown，试用沿用插件空草稿交接，引用使用目录 ID 或 Main 提供的 managedPluginSkillId。打开和定位只传受管用户技能 ID 与正文版本，Main 复用卸载前的目录、文件身份和摘要核验后再调用系统应用。返回时恢复入口焦点，移除条目后返回列表。身份或目录资格改变立即隐藏旧详情。[页面](../src/native-skills-settings.tsx)区分可用空目录与不可用；用户 JSONC 变坏、来源不可用或刷新失败时，保留同身份上次完整目录与详情并说明尚未确认最新状态，不发布新目录前缀。Store／attach 身份改变会清理旧读取和详情，普通会话切换不重开目录。来源只说明已准入的用户配置位置，缺字段说明未记录；目录页不预读正文；选择条目后才读取正文，失败时可原地重试。项目 Skill 选择、信任和实际执行由 Service 负责。

[Main/IPC 测试](../test/native-skills-reads.test.ts)与[实际 DOM](../test/isolated/native-skills-settings.test.tsx)验证无需会话、用户页完整分页、关闭、迟到响应、坏配置保旧事实和 Store／generation 隔离。[默认 Native 候选](../test/isolated/native-skills-bundle.test.ts)与[Electron driver](../test/native-skills-electron.fixture.ts)覆盖搬迁、删除构建源后的默认 Service／网络装配。早期 128 KiB 分页候选通过 16 个真实同 revision 页完整展示 306 项，并核对用户文件与配置刷新、项目坏 JSONC 隔离、两个 Session 切换后保持相同用户目录、分类关闭重开、冷启动与普通所属 Service 退出。全局设置读取阶段只发 GET；显式切换会话仍有原会话 reconcile，退出后独立公共冷 Store 无 Run/Execution 增长，Desktop DB7 的 model routes／configuration intents 保持零。关闭设置不停止执行。早期 Workspace 目录的取舍见[目录决定](../../../.agents/notes/implemented/architecture/2026-10-07-native-readonly-skill-catalogue.md)，仅其只读、完整分页和独立执行授权理由继续适用于本页；当前原窗口复验、真实失败和完整默认范围归[PC 主线](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09pc-迁移完整默认回归)。本机 macOS 目录验证不代替完整 Skills 或其他平台资格，仍按 [P5](../../../docs/plans/unified-agent-refactor-v1-delivery.md#3021-当前-native-skills-消费者迁移)核对。

Windows 隔离开发制品以 301 条长描述试验技能核对从点击「技能」到完整列表首次可见的时间。旧版读取 16 页，首次约 3.6 秒。更新后读取 2 页，首次约 0.7 秒。实窗延迟后续页期间切走会取消原读取。分页中修改文件会拒绝原 revision，界面保留筛选词并提供重试，重试后可打开末项正文并返回原焦点。[页上限和取消回归](../test/native-skills-reads.test.ts)

技能列表在两路初始读取都取得结果后展示列表，其中任一路读取失败时可浏览已读到的内容。切换页签期间保留同一 Bridge、Store 与 attach generation 的完整用户目录和最近的插件技能事实。返回时沿原读租约重新核对，读齐后更新，迟到结果和其他配置的事实不能替换当前视图。[插件设置 DOM 回归](../test/isolated/native-plugins-settings-dom.test.tsx)

Windows 隔离实窗延迟个人目录读取，首次进入在读取完成后一次显示全部 42 行。带筛选词切回技能页后，逐帧核对等待期间的 10 行与首行位置一致。读取失败时保留已显示的行及筛选词，重试后可以打开更新的技能正文，详情关闭时焦点返回对应行。

### 用户技能添加与卸载

主侧栏和设置中的「技能」都在本机筛选当前配置的用户目录和插件技能。[主侧栏的技能页](../src/native-skills-settings.tsx)可打开详情或添加本地技能。Main 打开目录选择器，核对所选目录和 `SKILL.md` 后再发布。

关闭或替换原详情后，迟到操作失败不会通知新面板。技能添加或卸载完成时，同一 Bridge、attach generation 与 Store 的当前 Skills 页面接收通知并重读完整目录。旧页面释放订阅。确认卸载后，原详情的「更多技能操作」按钮显示加载圆环。卸载后焦点回到筛选框，独立目录页面回到刷新按钮。

[技能安装器](../electron/skill-marketplace.ts)与[服务端登记](../../service/src/skill-marketplace.ts)共用用户目录。下载和发布受路径、文件数和字节预算限制，先写暂存目录，再独占预留目标并发布完整 `SKILL.md`。正常并发和重试保留已有内容。强制退出留下的未完成目录不出现在可用列表。对话中的工具安装只走原调用的授权与来源核验。读取、正文和后续任务装配见 [Service owner](../../service/README.md#同源-skill-知识目录)。

用户安装项从详情的「更多技能操作 → 删除」发起卸载，沿[应用统一确认弹窗](../../../packages/ui/src/desktop/confirmation.ts)确认。取消与 Esc 返回原「更多技能操作」按钮，确认后由按钮／详情承担进行中状态，操作失败通过统一错误 Toast 反馈。Main 只接受用户安装项 ID 和已读正文版本，从固定根派生目标，核对普通目录及 `SKILL.md` 的身份与摘要后移入系统废纸篓或回收站。内置标识在请求准入和本地文件操作两层拒绝。安装和卸载互斥。文件变化后需刷新再确认，目标已不存在可重新读取目录。目录和详情对空描述统一显示“无描述”，元数据由[知识源](../../../packages/agent/src/skills/README.md)解析。

2026-11-12，macOS arm64 隔离打包窗口逐步核对深浅主题下确认弹窗的遮罩、默认焦点、取消和 Esc 归焦、确认后详情的进度，以及卸载完成后的目录和焦点。真实 `legal-writing` 文件的折叠描述显示正文，只有正文的测试 Skill 在列表和详情均显示“无描述”。桌面及共享确认组件 69 项、Agent 与 Service 技能回归 26 项通过。本机原始证据已缺失。

2026-11-12，本机 macOS arm64 隔离打包窗口用测试 Skill 核对确认、取消、移入系统废纸篓时的等待、一次注入的废纸篓失败与重试、目录刷新和焦点恢复。重装同一项后再卸载，冷启动仍保留内置技能并排除已卸载项。内置详情没有卸载入口，直接提交其伪造用户标识也被 IPC 拒绝。Main 安装器、IPC 和设置 DOM 共 38 项通过。本机原始证据已缺失。

## Native 普通问题与页面草稿

旧多题问卷和通用问卷使用[共享卡片](../../../packages/ui/src/questionnaire.tsx)。纯文本题沿闭合 `{text}` 字段直接渲染一个文本框，仍占用原问卷步骤和回答入口。纯文本题和选项题共用「问题」题头，多题可切换题号，选项题另显示题型。下一行显示题干，较长时在题头内滚动。纯文本题直接在底部回复栏输入，文本框与按钮同行居中，单行起步，超过四行后在框内滚动。选项依次编号，允许自定义输入时编辑区与操作按钮共用底部回复栏，所有题目答齐后才能提交整份问卷，选项名左对齐，说明仅在悬停或聚焦信息图标时显示为浮层。选项和自由输入区域限制高度并独立滚动，翻页和提交位于底部操作栏。会话底部区域根据可用高度收敛，给聊天正文留出阅读空间。默认作答区不显示 `question · pending`、执行 ID 或原请求 JSON，普通 `ask_user` 提交后锁定问卷，500 毫秒仍在等待时仅在所点按钮显示加载动画。请求返回后沿原命令核对回执，提交异常使用 Toast。已确认的工具执行异常沿原工具结果显示。普通页不在输入框上方重复显示 `轮次：failed`；历史上下文来源错误显示可读原因，原代码保留在失败记录中。

根 `desktop` 选择的 [Native renderer](../src/native.tsx)消费共享 Questionnaire。同一会话的异步待答题由[问题区](../src/native-approval-group.tsx)按调用和原题号叠放。右上角使用共享问卷导航循环切题，题号只表示当前待答列表中的位置。非当前题保留挂载和原有提交状态，通过 `inert` 和隐藏样式隔离。按 `questionDraftKey` 跟踪正在查看的题，其他题的回执只更新位置。当前题确认后优先保留同一位置，末题移除时显示前一题。[页面回归](../test/isolated/native-question-admission-render-dom.test.tsx)覆盖独立作答、切题、草稿与回执顺序。普通工具审批和异步问题同时待处理时，审批在上，问题在下，间距 4px。两组各自切换。即使审批收起主输入框，[底部区域](../../../packages/ui/src/desktop/styles/markdown-and-panels.css)也限制高度并允许滚动，保留两组操作。每题保留原交互身份和草稿，单选明确选择即提交，自由文本和多选分别提交当前题；确认后仅移除该题。主输入及草稿保留。切回缓存会话时，随输入栏恢复同一会话已核实的待答问题和对应版本的本地草稿。预览期间不能输入、跳过或提交，新选择核实后由当前问题接管。已接收答复的旧卡不再展示。问卷通过原 `interaction.answer` 提交，点击内置「跳过」提交原 schema 的 null，不取消任务或替用户选择。新的异步 `ask_user` 待答不阻止[主输入](../src/native-input.ts)发送；当前任务可停止时仍显示原停止入口。同一会话的逐题回答按原回答命令接管显示。桌面收到对应的保存回执就用原卡选项和文本显示气泡，历史按会话、命令和工具执行 ID 接管。确认投递失败时只撤下该条临时气泡。连续回答可打断本轮的普通模型输出，已有工具批次仍会收尾。首题续答尚未启动时，同次提问中相邻的已保存答案可进入同一轮。旧同步问卷沿原输入准入，不重写历史。计划答复和 MCP 来源／凭据使用原交互呈现。跨会话未发送文本按原 Store／Session 页面缓存保留，并沿私有草稿读取链自动持久化与恢复。普通界面不提供显式保存按钮。未知／失败回答保留原意图，只查询原 Command，不再次 POST。

普通主输入的文字、网页注释与输出文件引用共用原 `draft.read/write`、私有 SQLite、1MiB 正文上限与 revision CAS，不新增存储格式。文字编辑500ms后保存；离开当前会话先完成原scope保存队列，再变更Main选择。新对话正文保持每Store一份准备范围，和按Workspace隔离的附件范围分离，未选项目也可保存。首发先确认准确准备正文修订与附件保存，期间保留原完整编辑态，不创建投递占位或目标会话缓存；正文仍可修改，变化时撤销尚未派发的点击并明确提示没有发送，不覆盖当前编辑或自动重试。准确快照通过后才在真实派发边界建立原意图并清空输入，沿原会话草稿链提交；确认创建后只消费匹配的原准备修订。在途后续编辑先落入目标会话，再清对应准备快照；每次异步清理都核源与目标编辑身份，不覆盖后来输入。受理只消费原版本，失败／未知保持原文，不自动重发。普通重开只读恢复，不产生模型调用。

2026-11-17，`bb830831` 的后续只读审查在实际 NativeDesktop／JSDOM 与受控 bridge 中复现：首发本地保存回执暂扣时输入提前清空，继续输入后原快照检查静默取消发送，正常退出只保存后文。修复将清空与投递身份延后到真实派发边界，不放宽准备修订、scope 或未知结果限制。[完整 Native 输入回归](../test/isolated/native-new-conversation-dom.test.tsx)新增5项107断言核原文持续可编辑、原节点与焦点保持且无投递占位、追加与替换后完整保留／明确未发送／零查询／冷恢复、真正派发后下一段保存，以及旧失败后再尝试的变更与存储错误；该定向结果不代证 Electron 实窗或真实 Service。

同日上述修复以冻结 `native.tsx` SHA256前缀 `a4779ad92004`、`native-input.ts` 前缀 `8af46a4fdc47` 在 macOS 真实 Electron、隔离 Service 与本机 loopback Provider 中核对实际过程和截图。第一整轮的前四阶段证明：首次 `draft.write` 暂扣期间原编辑节点及完整正文持续可编辑，没有提前清空或投递占位；追加文字后释放保存，明确提示“草稿在发送前已更新，消息没有发送”，`conversation.send` 与 Provider 请求均为0；正常退出保存后冷开，正文及尾空格完整恢复。分段观察发现该整轮后半在目标接管仍 `viewLoading` 时过早读取私有草稿，夹具收到 `native_selection_changed` 后失败，不记为整轮通过。本机原始证据已缺失。

正常发送对照最终以 该组原始材料 独立补测通过（1项、4断言、31.15秒）：本地保存期间原文不变，真正派发时才清空并出现一条投递占位；回执返回前输入的下一段在目标会话接管、持久保存及正常退出冷开后均完整保留。准确计数为一次 `conversation.send`、一次正文模型请求及一次独立后台标题请求，均只发给本机受控服务。中间对照夹具曾把正文与标题合计两次请求误判为重复发送；最终仅修正过渡读取等待与请求分类，没有放宽正文、保存或冷恢复断言。各目录保留截图、Main／renderer时间线、回执与请求计数，QA已核本轮五对 Main／Service 全部退出。该范围不重验附件全链路、无项目、真实外部模型／MCP／Skill、安装版或其他平台资格。本机原始证据已缺失。

[退出屏障](../electron/native-draft-flush.ts)只接受当前Root frame与一次nonce的确认，[受限preload](../electron/preload.ts)在保存期间临时暂停Root输入。Main此阶段只允许本地正文／附件草稿读写、已有附件的图片／文件准备与释放，以及原子草稿迁移，业务提交、选择、权限与其他操作仍拒绝。退出专用等待会收齐已开始的准备、文件交给Composer采用或取消、在途迁移及所有已访问scope的持久化，不仅核当前页面；随后再次保存等待期间到达的正文。所有正文dirty／失败scope与附件的未确认本地变更都须确认，当前会话保存成功不能掩盖隐藏会话或项目的内容。已确认持久化的失效附件仍可退出并恢复，原发送准入继续拒绝，不要求先删附件才能退出；原子迁移回执未知而没有后续编辑时，仍允许沿原冷重开路径恢复，不据此重做迁移。失败或5秒超时取消退出、恢复输入并显示原生错误，核对后可重试；成功才进入原Service释放流程。系统强杀、崩溃与控制连接终止仍以最后提交事务恢复，不承诺尚未完成的内容。此变更不把问卷、计划答复或局部Office输入改为主草稿。

冷开读到原发送草稿后，[Renderer](../src/native.tsx)在同一 Store、工作区、会话与草稿修订的原回执确认时回读私有草稿。只有 Main 提供这次原命令已提交的清空凭据，当前显示仍是原编辑快照，才清空输入框并推进本地基线。新编辑、切走、换代或缺少凭据保留各自状态。回执和清空确认沿用原查询与草稿读写，不重新提交输入。

[NativeCaller](../electron/native-caller.ts)的本地草稿读写在同一根会话刷新时可以沿当前观察代次下的最后一个已确认作用域访问私有存储。切换目标、Store 或观察重置撤销该作用域。已观察到当前会话被删除时，正文草稿立即失去会话关联；尚未返回的旧 View 不恢复该关联，私有草稿仍可查原文。正文写入仍核对原草稿修订，已保存输出附件的业务来源继续要求新鲜 View。 [原回执 DOM 回归](../test/isolated/native-read-ownership-dom.test.tsx) [草稿作用域回归](../test/native-caller.test.ts)

2026-11-23 在 macOS arm64 用当前源码构建普通隔离 Electron 窗口，连接配套 Service 和本地固定模型。两轮均在原提交已受理后丢弃回执，冷重开只查原命令，输入框在下一次编辑前清空，消息区各条原文最多显示一份。后续任务完成的对照和服务 View 读取仍被挂起的活动退出均通过，两轮四次正常退出为 0。活动样本在四秒延迟的 View 尚未返回时确认草稿，配套 Service 退出时结算该任务为 cancelled。两轮各有一次原文件写入，后续发送前后文件字节一致。过程记录分别在本机 `dist/acceptance/native-draft-fix-retest-completed-o0ufwznj/` 和 `dist/acceptance/native-draft-fix-retest-active-tguqnhdc/`。完成样本有一条字体 CSP 控制台提示。

2026-11-17，精确 `15bf767c02645de0fd87fb6476bdba3b6639dd79` 基线的云端Linux／Bun1.4.4修复：新增[完整Native输入DOM](../test/isolated/native-new-conversation-dom.test.tsx)7项67断言覆盖普通文字自动冷重挂、立即退出、清空、不同会话、离开scope保存失败拒绝退出、无项目准备正文、首发在途编辑及同Store换连接代次；[真实Node私库](../test/isolated/native-prompt-draft-store.test.ts)内部18组检查覆盖冷读、Store隔离和准确消费；[退出Root／preload／IPC](../test/isolated/native-draft-flush.test.ts)4项28断言、[Main退出相关](../test/isolated/native-main-scheduling-lifecycle.test.ts)定向14项173断言及另8项78断言通过；随后实际Main与编译preload联接3项35断言覆盖1.2秒慢写、超时取消后重试及旧nonce迟到不能放行新退出。完整Main套件曾因资源限制终止，并保留非本退出路径的旧reload调度断言差异，不称全套通过。完整读取归属DOM为24项通过、2项原unknown传输Toast静默断言失败，这两项已在准确基线renderer同样复现；原注释消费夹具只推进独立计数却未返回真实消费后修订，现补齐空正文及原command消费凭据后通过，不放宽生产CAS。此处为云端DOM／本地存储证据，不代证实窗；后续macOS普通窗口及失败恢复事实分别见下段，完整安装版资格仍未取得。

随后三补丁 macOS 实窗在原提交成功、IPC 返回暂扣期间继续编辑时，暴露既有附件回执竞态：长生命周期观察回调捕获了初始化时的附件 owner，提前标记已消费并移除显示，却因旧 generation 不执行 read-back；当前提交返回又被去重，最终以旧 revision 保存空列表而冲突。准确基线的同一 hook 已独立复现；退出屏障正确拒绝未确认保存，不能将这次窗口记为验收通过。现有观察回执改用当前 owner，退休 callback 在修改去重及附件之前即拒绝，不放宽 CAS、另窗冲突或原提交身份。[实际 NativeDesktop 回归](../test/isolated/native-new-conversation-dom.test.tsx)新增失败后重试、观察先于迟到返回、在途新文字、退出 flush 及冷重挂的红绿用例；[附件持久化 DOM](../test/isolated/native-input-attachments-persistence-dom.test.tsx)完整33项309断言通过，含同Store换代及跨Store相同ID的旧回执隔离。修后 macOS 原窗口流程已用独立真实Electron重验：观察先查回实际附件revision2空列表，再收到暂扣的原提交返回；没有旧revision1空写，新文字随后保存，五次正常退出与冷重开保持正文、无附件复活，历史预览正常。该证据只覆盖此回执竞态，不代证后续全scope退出等待。

同轮macOS准备页跨项目后退出未确认，原夹具未保存退出ACK与原生错误框内容，不能事后断定唯一原因。云端另实际复现了退出不等待附件准备、隐藏scope未完成附件被遗漏，以及退出阶段拒绝本地准备IPC三种风险；现以专用退出保存修复，不改变发送时的ready门槛。[附件持久化DOM](../test/isolated/native-input-attachments-persistence-dom.test.tsx)完整46项380断言通过，新增隐藏scope准备、文件采用／去重／取消、删除、失败重试、已保存失效项、连接退休、未知迁移和空启动退出；[完整Native输入DOM](../test/isolated/native-new-conversation-dom.test.tsx)新增2项29断言核真实Composer交接、隐藏项目写入、等待期间新正文与冷重挂。[Main退出相关](../test/isolated/native-main-scheduling-lifecycle.test.ts)联接编译preload新增2项105断言核精确本地IPC白名单、保存确认／拒绝及取消后恢复准入，业务仍拒；前述慢保存、超时与重试回归继续适用。超过5秒仍安全取消本次退出，原准备完成后可以重试；不以稍后落盘补记原退出成功。随后macOS同一隔离三补丁树的真实Electron回归1项通过、零模型请求：跨项目A→B→A后正常退出222ms确认，冷开正文及图片恢复；注入保存失败时明确取消退出，原输入仍可编辑，继续编辑与切页核对后重试成功；隐藏A的图片准备挂起、当前B退出时持续等待，释放后保存并冷开核A两图、B无图。5对Main／Service正常退出，原12秒缺日志样本不补记原因或成功。该轮发现保存失败同时出现输入下红字与原生取消提示，呈现修复另按下段验证；完整安装版资格不因此提升。

主草稿后台保存及新对话读取失败改用原错误Toast，不占用输入框下的附件或注释错误位置。同一连接／scope的连续失败只提示一次，关闭提示不清dirty、uncertain或恢复发送资格；只有确认当前草稿保存成功才解除失败episode，后续新失败可再提示。进入正常退出时退休原保存Toast，退出失败或超时仅由Main原生取消提示报告；preload沿原nonce通道同步通知呈现开始及取消，旧Promise结束不解除后来退出状态，呈现回调异常不影响保存／ACK。显式首发尚未派发便保存失败时，恢复原稿后立即提示“消息没有发送”，不等待500ms自动保存间接报错，不生成unknown或查询；延迟错误须仍匹配原generation／页面／准备scope。原注释快照与附件项校验保留其原位置和恢复清理，不将已接纳附件失效一概改成弹窗。

此呈现修复在云端Linux／Bun1.4.4以[完整Native输入DOM](../test/isolated/native-new-conversation-dom.test.tsx)新增9项101断言核后台去重、真实恢复后新故障、退出单一反馈、超时后迟到失败、首发延迟失败／离页、读取失败、注释校验清理及显式发送后不重播旧Toast；原冷恢复等11项132断言同次通过。[实际Main与编译preload](../test/isolated/native-main-scheduling-lifecycle.test.ts)7项173断言核慢保存、取消／重试／旧ACK、精确白名单及展示observer异常隔离；输入／原Toast／注释4文件18项139断言通过。上述数据保存语义保持；后续Mac呈现事实及系统提示限制如下。

同日最终反馈增量（SHA256前缀680d088cd6ed）已在上述macOS隔离树实窗复验。后台保存失败只显示可关闭Toast，无输入下红字；关闭后继续编辑不重复，确认保存恢复后的新故障重新提示。退出保存失败记录 false ACK、Main取消提示调用、解除输入屏障的顺序，页面没有重复红字或Toast，输入仍可编辑；恢复保存后正常退出并冷开，最新正文一致。首发单独补测注入真实错误码 draft_storage_unavailable，点击后55ms出现“消息没有发送”，原文完整且无Main send／submit，恢复后冷开一致；该独立补测1项通过，Provider请求为0。前一综合夹具在首发阶段使用带 fixture_ 前缀的非产品错误码，却期待专门文案而失败，原失败保留，不将其整例改记成功。原生退出错误框由夹具拦截并记录调用与文案，没有肉眼验证系统框外观或点击体验；上述呈现资格不覆盖该系统UI、完整安装版或其他平台。本机原始证据已缺失。

桌面 `ask_user` 无法呈现选项时优先恢复原自由回答分支，保留题目键、原长度约束和明确的跳过选项。无格式限制时提交文本，可接收单项的字符串数组用整段原文作为一项。无法映射文本时在卡内说明，不展示原 JSON。原服务继续校验原请求。renderer 的页面 Map 分别保存问卷步骤和其他工具的 JSON fallback 草稿，身份固定 Store/source/presentation Session/id/revision/inputDigest。切换会话、新建会话及待决后页替换不会搬移或清理原草稿；读取失败和卡片未出现在 bounded pending 页也不证明终态。Main 已核准确 accepted answer_saved 回执时只清原键，观察到同原卡的新 revision/inputDigest 或非 pending 状态时才清理对应旧键。关闭页面进程不保证未提交问卷草稿恢复，持久原 Answer journal 仍负责未知回执。

隔离测试中的“保留草稿”只保存原Main私有主输入，不要求业务History已经完整读取，不向 dev／prod 显示。已受理的原保存版本被消费后，下一次显式保存先读取并核对同一草稿身份、范围、空正文、准确后继修订及Main已提交的原Command／修订消费凭据，再同步 CAS；不凭受理回执或空正文猜测修订，其他写入者保存非空或空正文均保留原冲突。凭据缺失或被有界缓存淘汰时保守保留冲突，普通重新进入会话可读取实际修订。核对只推进保存的预期修订，正文与批注在点击时捕获；等待期间的新编辑留在输入框，下一次保存才写入。切换视图或退出后的迟到成功／失败不继续保存或污染新视图；当前读取失败和实际保存失败仍显示。[发送与保存回归](../test/isolated/native-new-conversation-dom.test.tsx)覆盖立即／未知后确认、后续编辑、独立清空、保存竞争与迟到范围；[真实私有库回归](../test/isolated/native-prompt-draft-store.test.ts)另核提交失败不发布消费凭据、冷读、保存失效和缓存上限。原保存调用显式不依赖History，原pending防重、generation／Session／revision CAS及迟到scope更新guard保持；发送／回答等原业务操作的门禁不变。[原完整读归属DOM](../test/isolated/native-read-ownership-dom.test.tsx)核普通界面无按钮、未编辑时不额外保存，显式测试模式仍在History GET held时保存准确原文，迟到A回执不改B草稿／修订且零业务提交。此前原macOS问答整窗口的全部流程／断言／10秒读取／45秒driver／120秒整例证据及原完整默认真实失败归[当时进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13统一回归发现的-native-私有草稿保存)。

[页面 DOM](../test/native-questionnaire-dom.test.tsx)核主输入节点和选区连续、两类草稿独立、会话隔离、遗漏页／读取失败、未知一次答复和准确回执只清原问卷草稿。[实际完整 Native 候选](../test/isolated/native-questionnaire-bundle.test.ts)与 [Electron driver](../test/native-questionnaire-electron.fixture.ts)核搬迁、删除构建源后的默认 Service／compatible Provider 窗口流程，末页主动提交前零 HTTP Answer、原 ID／文案和自由原文、问卷取消后原 Run 继续，以及所属 Service 真正退出后的冷 Store。该 fixture 仅暂存各原 Run 的首个 Provider 响应，沿既有“保留草稿”准备并读取准确主草稿后释放。此前 macOS 实测覆盖主输入暂时收起后的草稿恢复。当前 driver 改为核问卷与主输入并存。首次发送等待实际 Renderer 权限与历史就绪，并核一次真实 form submit；[原 Native bundle driver](../test/native-bundle-electron.fixture.ts)复用这项界面观察，原制品、独立审批与退出断言保持。历史运行结果与限制归 [进度](../../../docs/plans/unified-agent-refactor-v1-progress.md)。

2026-11-11，问卷样式首次验证在 Windows x64、Bun 1.4.4、Chrome 157，以 `c9d058572` 加本轮工作树运行隔离 Native 渲染器与生产编译样式。深浅主题各核 1200×850 和 470×560，逐步观察选择、题号跳转、键盘焦点、长内容滚动、草稿跨会话返回、提交失败后手动重试、未知回执只查原答复、确认和界面重挂。98 条画面状态记录核对待答时的单张卡片和当时主输入收起／草稿恢复。卡片展开、换题及收起时，上翻阅读的会话维持原位置，跟随最新的会话保持底部。相关 UI 和 Native 回归共 9 项通过，两 workspace 类型检查通过。浏览器使用隔离测试桥，未复验安装版 Electron 或真实模型。本机原始证据已缺失。

同日首次验证问卷和主输入并存时，Windows x64 的隔离 Native 渲染器以 Chrome 157 和生产编译样式复验深浅主题各 1200×850、470×560。逐步核对问卷出现时保留主输入节点、焦点及选区，切会话后恢复两类草稿，回执未知只查询原答复，结束后继续编辑主输入。发送和停止复用同一按钮节点，提交停止后显示“正在停止”。当时的明确发送使用原 Run 的后续队列，明确停止使用原活动 Command，问卷保留独立提交入口。长草稿和原 JSON 表单通过问卷区域滚动继续操作。定向回归 22 项和两 workspace 类型检查通过。浏览器使用隔离测试桥，未复验安装版 Electron 或真实模型。本机原始证据已缺失。

同日增加 `ask_user` 待答发送门禁和末项“自定义输入”后，Windows x64 的隔离 Native 渲染器在 Chrome 157 复验深浅主题各 1200×850、470×560。输入和切换会话保留原草稿，待答、答复提交中及未知回执期间，Enter 和主表单提交均为零主输入请求。原答复结束后，同一按钮恢复发送，原草稿经明确操作才进入原 Run 的队列。待答期间用该按钮停止任务，核对原活动 Command、零问卷提交和草稿保留。浏览器另核最后一项、鼠标聚焦及原多行自定义值，8 项定向回归和两 workspace 类型检查通过，本轮使用隔离测试桥，未复验安装版 Electron 或真实模型。本机原始证据已缺失。

同日调整问卷高度后，Windows x64 的隔离 Native 渲染器在 Chrome 157 复验深浅主题。同一份问卷的首题在 1200×850 窗口中从 343 px 降至 196 px，在 470×560 窗口中从 309 px 降至 203 px，聊天正文分别多出 149 px 和 109 px。窄窗末题的自定义输入、待答数和底部操作同屏可见。另核对长选项滚动、长主草稿下通过滚轮到达问卷操作、翻题焦点、原阅读位置及答复失败和未知回执的恢复。5 项定向回归及 UI、Desktop 两个 workspace 类型检查通过。此次使用隔离测试桥，未复验安装版 Electron 或真实模型。本机原始证据已缺失。

2026-11-25，Windows Chromium 隔离 Native 渲染器使用真实工具生成的纯文本 schema 与生产编译样式。在 1.5 倍设备像素比例、1200×760 浅色和 470×560 深色视口中依次核对题干、唯一输入框和底部操作完整可见。输入多行原文，模拟读取中断并恢复，提交后仅核对原回执，另一会话可独立取消。问卷开合保留主草稿及上翻阅读位置。[Native DOM 测试](../test/native-questionnaire-dom.test.tsx)核问卷跨会话草稿及未知回执。本轮未复验安装版 Electron 或真实模型。

2026-11-24，Windows Chromium 隔离渲染器以生产样式验证深浅主题、1.5 倍设备像素比例及 1200×760、470×560 两种视口。问卷与主输入区同宽，窄窗保留题头左右箭头和底部主操作，选项较长时在卡片内滚动。连续核对悬停、选中、键盘焦点、翻题与首尾禁用、待答数、自定义草稿恢复、提交反馈和主输入保留。问卷、审批及计划审阅的 10 项定向 DOM 回归通过。本轮未复验安装版 Electron 或真实模型。

同日以同一隔离渲染范围验证问卷行内输入和选项区限高。1200×760 中五项同屏，470×560 中选项独立滚动，题头和底部操作未被选项遮盖。鼠标与键盘均可进入无独立边框的行内输入，多行内容扩展选项行，翻题后保留原回答。6 项定向 DOM 回归通过。

同日以实际工具生成的 schema 和生产样式，在 1.5 倍设备像素比例的 Windows Chromium 隔离渲染器复验 1200×760、470×560 的深浅主题。混合问卷首题显示「可多选」和复选框，逐项勾选、翻到单选题及返回时保留已选值，提交一次返回原多选 ID 数组与单选 ID，确认后关闭问卷。原生问答历史定向用例核对多选文案。未复验安装版 Electron 或真实模型。

同一验证环境使用新的多选 schema 核对「自定义输入」复选项。选中后鼠标焦点进入同一行的输入框，勾选和取消保留其他已选项，重新勾选及翻题回来保留原输入。宽窗验证组合提交，窄窗验证仅自定义提交，确认后关闭问卷。单选题仍使用原单选控件。

同一环境对照修复前后首次键入、移动文本光标及 Tab 往返。编辑时输入区及所在行均无描边，键盘回到复选框时恢复选项焦点轮廓。展开与收起已保存问答时，题目与答案只用一个冒号分隔，自定义原文中的标点保留。

后续补查首次键入前与清空后的光标。Windows Chromium 150% 缩放下，宽窗修复前空白光标 12 个设备像素、输入后 25 个。修复后在 1200×760、470×560 的深浅主题中，同一窗口内空白、首个拉丁字符、汉字及清空后的光标高度和位置一致，光标为 25 或 26 个设备像素。100% 缩放对照为 17 个。复选框表示多选，问卷省略独立提示和题末的重复提示。

行内输入扩展到选择控件右侧全宽后，在同一矩阵核对点击输入区末端、Tab 往返、空白占位文字和光标几何。五组均维持原光标高度和编辑区无描边。

[Native 问卷回归](../test/native-questionnaire-dom.test.tsx)暂扣提交回执，逐步核对立即禁用、延迟显示按钮加载动画、切到另一会话仍只查原命令、返回原会话时无等待文案、准确接纳后保留主输入草稿且只提交一次。[工具消息回归](../../../packages/ui/test/isolated/desktop-tool-aggregation.test.tsx)核单题原题和答复一起显示。此处使用隔离渲染器和受控 bridge，未复验安装版 Electron。

## Native 计划入口与完整审核

2026-11-21，Windows x64 普通源码窗口通过既有 OpenAI 连接使用 `gpt-6-luna`／`medium` 和 Responses 协议验收。实施会话有 14 次实际模型执行，跳过会话有 3 次，原调用均成功。观察了第一版待审、回复生成第二版、批准后右上角从待开始到两步完成、正在收尾、原轮历史接管及关闭环境卡后的回看。修改意见和「开始实施此计划」各保留一条原用户消息，按准确来源进入下一模型；实际写入和读回的两次回执均属于原 Run。跳过结束原轮、零写入、零后继模型执行。冷重开还原第二版和完成步骤，模型执行总数保持，两次窗口均退出 0，renderer 未报错。8 张截图和确认

2026-11-08，参数改造后的隔离诊断候选再次构建并搬迁，固定Provider／真实Service、IPC和SQLite的完整Electron文件1项／313断言通过。使用新plan_ref/progress_ref，核完整大计划阅读、修订、批准、拒绝后零后继Model、等待中停止、原草稿恢复、零重复回答及冷Store证明；工作区Files没有额外权限卡。69帧过程画面及阶段／滚动记录保存在本机dist/acceptance/tool-parameters-native-plan-review/，已观察审批卡切换和终态。此项使用明确测试制品；真实Luna与三模式工具证据归模型测试owner，不作为全部普通客户端外观或其他平台资格。

2026-11-07，macOS arm64／Bun1.4.4，最终源码3402文件／`2273a30b…a9ed` 的普通 `testDiagnostics:false` 制品，用现有本机登录的 `gpt-6-luna/medium` 实际完成三模式计划人答。原 Full 计划在待答时经普通权限控件切 Manual 再确认 Full，同卡／request／revision 保持，空 Enter 零回答、批准前零效果；批准后 Full 零权限卡，Auto 一次独立 low reviewer，Manual 原 Tool/Job 各一次。Auto 丢原202时实际显示 unknown、禁重复提交，随后准确原 Command GET 200恢复，原 POST 仍一次；5个原 journal 均 accepted。冷重开逐模式观察历史，43个 Execution／3 Run／5 Interaction／25 Command 全行摘要及3个唯一效果完全相同，冷 POST 为零。原生全树停止、注册移除及 broker 回收证明完整，Main60766正常 exit0，所属 Profile/制品进程无残留。55个原 PNG/DOM/SQL阶段与 `actual-report.json` 在本机 `/private/tmp/kite-luna-plan-business-observe-983cd353-21f4-4d3a-ad4a-87199f0264d3/evidence/native/`。Auto 一次错误计划 ID 被拒后模型读取原计划更正，原失败保留，不称所有模型参数均正确；这不提升其他平台或安装发行资格。

普通 Native 与 `desktop:dev` 共用 [Composer](../../../packages/ui/src/desktop/Composer.tsx) 的 `/plan` 命令与「计划」项。独立命令只切换当前设置，带正文的命令沿原发送检查。新对话按 Store 和工作区暂存，创建后以 Store 和 Session 保存客户端显示偏好。切换会话或重开时恢复原设置。默认 Planning 的主会话审核正式批准后，Main 用原答复 receipt 和对应 `planning.review` 成功结果关闭该会话的偏好。跳过、修订、取消和未核实结果保留设置，原答复 journal 防止重开后重复关闭。正在实施的原 Run、已经排队的内容和所选权限模式仍按各自原有作用域处理。命令结果未知时继续查询原申请。空闲时提交 `run.start`，活动任务中提交准确 `afterRunId/contextSelectionId` 的 `input.follow_up`，两者沿用 `builtin.planning@1 {mode:'plan'}`。默认 Service 负责装配计划义务与必要条件。 [普通输入框交互回归](../test/isolated/conversation-interactions-browser.test.ts) [计划审核回归](../test/isolated/native-plan-review-bundle.test.ts)

共享 Plan 面板显示准确当前版本的完整正文、步骤和原材料。三种权限模式均等待用户明确业务答复；批准保留当前权限模式，不授权后续其他 Tools。普通客户端可以在 `/plan` 任务中审核计划，也会显示工具主动请求的计划确认。修改要求作为原反馈由真实 `planning.review` ToolResult 交给下一 Model，新版继续独立审核。拒绝时，默认 Planning 工具返回简短用户拒绝说明并直接结束当前轮次，不再请求模型续答或重复批准；原 Tool 和回答记录保留，新消息仍可继续。“停止任务”固定当前已核实活动 Run 的原 Command，复用主输入停止的权限、历史与 caller 校准门禁；取消中和结果未知时不能换新命令补发。普通工具审批隐藏主输入和工具栏，保留已发起的 Full 确认。补充问题保留主输入和权限选择。计划审阅和特殊来源授权各用自己的回答区。权限切换不回答或替换业务卡；未知权限提交、读取失效与会话切换仍受原门禁和 Full 确认作用域约束。取消原 Run 不撤销已有事实，已派发 review 的未知结果及退出提示继续保留。

待审计划和[原审阅历史](../src/native-interaction-history.tsx)复用[共享计划卡](../../../packages/ui/src/plan-review.tsx)。[Native](../src/native.tsx)按原交互身份在会话底部挂载待审组件，正文通过同一组件呈现在对应会话消息里。实施、跳过和专用回复留在原输入框位置，三种操作共用提交锁和附件读取证明。未核实完整附件时，底部提供定位原消息的入口。已保存答复留在原计划消息，历史同时读取原用户消息。

计划卡按准确执行身份附在原工具位置。待答记录先抵达时，底部可直接审阅，原执行行进入消息流后在原位置显示正文。修订后由运行时接续送审的版本没有 Model 工具消息。冷读时，桌面通过同原轮成功审阅 Execution 在对应处理过程投影卡片，正文和答复仍从原交互历史核实。未成功形成审阅卡的调用沿普通工具结果显示。 [会话投影回归](../test/isolated/native-transcript-dom.test.tsx)

含计划审阅的冷历史先核对工具位置。已经挂载的[原审阅历史](../src/native-interaction-history.tsx)将本次读取加入 `SessionPage` 的首次显示，读取结果一并接入首屏。实时审阅切到原回执时在同一消息位置按已观察的审阅身份暂留只读正文和展开状态。暂留预览使用与实时和历史方案相同的卡片尺寸。[首次显示回归](../../../packages/ui/test/isolated/desktop-session-page-render.test.tsx)核对多个读取、已显示会话和切换代次。

[待审判定](../src/native-input.ts)在根会话有待审计划时隐藏主输入、队列及权限控件，原执行仍在等待时可跨越待审列表的暂时缺页。每份待审计划的展开选择随该次审阅草稿保存，按会话、历史范围和审阅版本隔离。计划审阅沿用 footer 的 124px 控制区，完整附件就绪前仅在正文区提供读取与重试。意见过长时在编辑区内滚动。意见输入与操作按钮共用圆角回复栏。输入框与右侧按钮同行居中，窄窗收紧按钮内边距，意见超过两行时在输入框内滚动。「跳过」始终位于主操作左侧，有非空白意见时主操作只发送修改建议，清空后才可明确点击实施。审阅期间暂停客户端的队列观察与操作，结束后重新读取原队列，恢复开合状态、主草稿及权限控件。实施使用 `approve` 和原文「开始实施此计划」，跳过使用 `deny`，专用回复使用 `revise` 和所输入的原文。带 `asUserMessage` 的答复和用户消息在[同一存储事务](../../../packages/agent/src/storage/sqlite/interactions/README.md)落地。计划回复使用原 Interaction 身份保存的页面草稿。

[会话输入](../src/native-input.ts)为普通消息声明可修订计划的能力。服务端只在会话已有计划时提供该能力。明确的修订仍从原标准输入发送，审阅沿原版卡片和会话底部面板，计划标签由会话的模式选择控制。

2026-12-06，Windows 源码桌面窗使用本机登录的 `gpt-6-luna`／`medium`，首版获批后关闭「计划」。从普通输入要求更换标记，UI 显示 `plan-v2.md` 和新的实施审阅。确认前文件哈希保持首版，确认后登记步骤、更新并读回新内容。两个方案文件和各自的批准均已核验。实窗记录保存在 `dist/acceptance/plan-compaction-codex-luna-medium/windows-1796567704321/`。

[计划进度读取](../src/native-plan-progress.tsx)由 [Main](../electron/native-caller.ts) 在当前根会话作用域调用 Planning 的只读查询，投影准确 Run、批准版本、原审阅 Execution 及步骤标题和状态。会话运行中以 Planning 工具的执行修订重新读取，实施完成前即可展示已保存的步骤。读取响应前后复核 Store、主体与会话代次。会话临时断线时保留已核对的步骤。轮次结束时在后台读取历史进度，读取失败时沿原退避策略重试。核对期间保留最近确认的完成数，尚未确认的进行中步骤用空心圆显示。摘要保留「计划」分组标题，方案行显示路线图标、方案标题、完成比例和展开箭头，不追加状态文案。展开后显示步骤名称和图标，保留步骤状态的无障碍名称。

[实时工具投影](../src/native-tool-messages.tsx)和[历史会话投影](../src/native-transcript.ts)按原工具定义隐藏 `planning.update` 的过程行。原执行与进度回执继续供计划进度查询和轮次回看使用。

成功保存方案使用[原回执投影](../electron/tool-message-fact.ts)显示「已保存方案」和准确的版本文件名，例如 `plan-v2.md`。方案行沿原工具身份使用审阅卡的文档图标。右侧预览从已观察的准确执行版本读取原保存正文，早期的 `plan.md` 回执仍沿原入口预览。历史「读取计划」显示文件名或「暂无计划」，预览长正文沿原消息的分块读取和校验。成功的跳过回执由[历史会话投影](../src/native-transcript.ts)关联到原轮，原卡片显示「已跳过」，手动停止继续使用原轮提示。

2026-12-06，Windows 源码桌面窗口用本机登录通道 `gpt-6-luna`／`medium` 实测创建 `plan-v1.md`，通过普通文件编辑保存 `plan-v2.md`，保留 v1 文件原字节。两版审阅卡分别展示原正文和修订正文。原执行记录含两次正式方案审阅及零工具审批。界面和 SQLite 核对证据位于本机 `dist/acceptance/plan-compaction-codex-luna-medium/windows-1796548088497/`。

[文件预览和跳过提示的回归](../test/isolated/native-history-presentation-dom.test.tsx)通过原回执核对工具行、右侧标签和终态显示。

文件名预览交互调整前，Windows 桌面整合构建曾使用 OpenAI `gpt-6-luna`／`medium` 完成一次新的计划读取，共两次真实模型执行。原会话历史、实时结果、820px 窄窗与冷重开均能恢复原读取回执。方案文件摘要保持一致，冷重开只读历史。

计划原文的历史读取在重连后等待当前会话重新取得读取资格。同一阅读选择暂存已结算的原交互，历史读柄仍按新的观察代次重建；点击计划标题时，尚未读取的长正文沿原计划附件入口核验，核验后展开原文。

「会话摘要」在原计划获批后显示进度。结束后展开同一处计划步骤即可读取最近一次获批版本的持久进度，已展开的步骤随读数就地更新。计划正文可在会话内的原审阅卡查看。产品规则见[桌面手册](../../../docs/handbook/clients/desktop/README.md#会话与操作)，业务事实见[Planning owner](../../../packages/agent/src/business/planning/README.md)。

2026-12-06，Windows 源码桌面窗口连接本机 paired Service 和真实本机登录的 `gpt-6-luna`／`medium`，在同一会话先后创建并批准两份独立计划。两个版本均先在摘要出现「进行中」，再写入并读取各自的文件。最终回复到达时，展开的项目继续显示并更新为 `1/1 已完成`。计划版本分别为 1、2，两个批准后输入区均关闭计划模式。界面取样和执行顺序保存在本机 `dist/acceptance/plan-compaction-codex-luna-medium/windows-1796545622443/`。

2026-11-21，Windows x64 普通源码窗口使用 paired Service、SQLite 和本机受控模型验证了两项实际文件步骤。10 张截图和 22 次界面状态变化验证批准前隐藏进度、获批后定位原方案、断开并重建真实事件流、800px 级浅色窄窗、切换会话和原轮已完成两步但仍在收尾的阶段。进度列表在重连过程中连续保留，原计划重读成功。最终回复和历史入口接管后，打开的进度保留至收起。冷打开从历史入口核验并展开原长计划。两次窗口均退出 0，renderer 错误为零。实际步骤与回执见同目录的 `lifecycle-proof.json`。同版后继 Run 和迟到读数由 [Planning 回归](../../../packages/agent/test/isolated/business/planning-progress-view.test.ts)及[计划进度 DOM 回归](../test/isolated/native-plan-progress-dom.test.tsx)核对。

计划标题与进度合为一行后，在 Windows 深色窗和 820px 浅色窄窗中核对行内对齐、键盘展开、标题定位、收尾及历史切换。

过滤计划进度工具行后，在 Windows 实窗逐阶段核对待审、执行、断线恢复、终态和冷打开。展开实时与历史处理过程均可查看文件工具，界面未出现进度工具行。原 Run 的四次进度更新成功落盘，两项步骤按原回执在计划栏及原轮历史显示。

2026-11-21，Windows x64／Bun 1.4.4／Electron 44.3.0 的普通源码构建连接真实 paired Service 和 SQLite，由本机固定模型提供两版计划及拒绝用例。实窗共记录 17 个操作阶段、暖窗 132 和冷窗 10 个呈现变化。核对卡头与正文的初始位置、断线原位禁用和草稿恢复、跨会话返回、修订回执、完整附件读取取消与重试、键盘滚到正文首尾及窄窗操作。三次决定分别提交一次，历史显示对应决定和原反馈。冷重开重新读取完整附件，模型请求和答复 POST 均为零。两次退出码为 0，renderer 错误为零。夹具登记了实际写入的步骤，第二步保留待核对，运行如实结算为完成条件未满足。

2026-11-21，同一 Windows 环境复验本次计划文档与表单的位置，以及两处提交入口。实窗记录 18 个操作阶段，暖窗和冷窗分别记录 159 和 10 个呈现变化。待审文档在会话消息中显示，补充问题与计划使用同一交互区。主输入发送的多行原文以版本 1 的修改意见保存，故意丢失回执后只核对原提交。版次切换保留随后编辑的主草稿。版本 2 在附件读取取消、失败和重试期间可编辑主输入，完整核验后可阅读全文并提交决定。批准、修改和拒绝各提交一次。冷重开恢复原记录并重新读取附件，模型请求和答复 POST 均为零。两次正常退出，renderer 错误为零。Desktop、UI、Web 类型检查和 25 项定向回归通过。

2026-11-21，Windows 普通源码构建复验三操作方案。配对 Service 和 SQLite 连接本机固定模型，实窗记录 18 个阶段，暖窗和冷窗分别记录 112 和 10 个呈现变化。原文回复和「开始实施此计划」各在原任务保存一条用户消息，并按相同原文进入模型。丢失回复回执后只核对原命令。故意拒绝一次草稿保存后，原草稿继续编辑并成功保存。跳过后计划卡保留在原消息。长附件核验失败、取消、恢复和窄窗展开均经实窗观察。冷重开确认两版计划及原消息，模型请求和答复 POST 均为零。两次退出码为 0，未观察到 renderer 或草稿保存错误。共 48 项定向回归通过，覆盖原答复及草稿边界。交互与事务取舍见 [Agent Note](../../../.agents/notes/implemented/feature/2026-11-21-plan-review-conversation-reply.md)。

2026-11-21，Windows 普通源码窗口复验计划卡样式。用本机固定模型和配对 Service 记录 20 个阶段，暖窗和冷窗分别记录 136 和 12 个呈现变化。通过主题菜单核对深浅主题和 800px 窄窗的标题、版号、按钮对比与输入节点。检查了草稿和焦点、断线恢复、长附件取消及重试、计划与用户回复的顺序和间距。跳过和冷重开后保留原计划卡，两次退出码为 0。[计划 DOM 回归](../test/isolated/native-plan-review-dom.test.tsx)同时核对当前计划与提示词编辑器使用同一个表单。

展开入口移到标题行右端后，在 Windows 实窗通过 Enter 展开、空格收起，核对同一按钮保有键盘焦点及卡片内位置。深浅主题、800px 窄窗和冷重开覆盖待审及历史计划，完整附件沿原会话滚动。共记录 21 个阶段。

独立审阅栏在 Windows 普通实窗中以两条真实排队输入复验。已读队列展开和收起时都位于审阅栏下方，两处外框间保持 11.2 CSS px 留白。深浅主题和 800px 窄窗核对了三块的顺序及边界。主输入提交审阅答复后，两条原队列项仍以原身份和顺序显示。继续核对了新版附件、实施、跳过和冷重开。23 个阶段及暖窗 158 个、冷窗 12 个呈现变化均已观察，两个窗口均正常退出。

审批移入计划卡后，以 Windows 普通实窗及两条真实排队输入复验。核对收起预览和展开长附件末尾的按钮位置、深浅主题、800px 窄窗、两次版号提示及原输入节点。观察了断线恢复、原答复回执接管、新版附件核验、实施、跳过及冷重开，主输入提交审阅答复后，两条原队列项仍按原 ID 和顺序显示。24 个阶段和暖窗 223 个、冷窗 11 个呈现变化均已观察。两个窗口均正常退出。

改用计划卡专用回复后，在 Windows 普通实窗通过两条排队输入复验。24 个阶段覆盖首次待审、新版待审、断线、切换会话、回复回执、实施、跳过和冷重开，175 个暖窗与 11 个冷窗呈现变化中，主输入和待审操作同时可见的帧为零。卡内草稿跨会话保留，主草稿在答复后恢复，队列保留准确条目和开合。两个窗口均正常退出，

整块底部区域隐藏后，使用 Windows 普通实窗和两条排队输入复验。首版、修订版和断线恢复期间共 58 个待审呈现状态，底部区域高度均为零。回复回执接管和实施后恢复两条原队列项、权限入口和主草稿，队列开合按该会话保留。22 个阶段及暖窗 175 个、冷窗 12 个呈现变化两个窗口均正常退出。实施后测试清理队列时再次观察到队列章节已记录的撤回提示。

审阅面板移到输入框位置后，在 Windows 普通实窗连接真实 paired Service、SQLite 和本地固定模型复验。首版和修订版共 57 个待审呈现状态，均只显示审阅输入，普通输入、队列和权限入口在答复后恢复。浅色、深色与 800px 窗口核对了启用和禁用样式。展开长计划并在首尾往返时，审阅面板位置保持。模拟输入法确认保留草稿，Shift+Enter 换行，连按 Enter 只提交一次。覆盖断线、原答复回执接管、附件取消与重试、实施、跳过及冷重开。22 个阶段、暖窗 177 个与冷窗 11 个呈现变化均已观察，两个窗口正常退出，页面错误为零。

当时的底部计划审阅面板在标题旁并列显示跳过和实施，下方回复框包含发送按钮。Windows 实窗核对深浅主题与 800px 宽度下的分组、对齐、键盘和三种答复。复验还覆盖断线恢复、长计划核验、队列恢复及冷重开。22 个操作阶段、暖窗 182 个与冷窗 12 个呈现变化两次退出码为 0，renderer 错误为零。

[普通业务卡 DOM](../test/isolated/native-business-permission-dom.test.tsx)以 `testDiagnostics:false` 核对计划待审时隐藏底部输入和权限入口。普通问答待答时保留六向权限切换，原卡 ID/revision 不变，期间无答案提交，权限读取失效时拒绝迟到 Full 确认，停止操作可达。[Full 作用域回归](../test/isolated/native-full-permission-context-dom.test.tsx)核对隐藏正文时会话替换仍撤销旧确认。调整前的 macOS／Bun1.4.4 五文件回归为 16 项／187 断言通过，Desktop/UI 类型通过。以下早期实际候选记录保留其当时模式与审批合同，不作为新纯业务答案的最终冻结资格。

同一次本机验证另行运行 [Planning 固定模型业务用例](../../../packages/agent/test/isolated/business/planning.test.ts)，该用例在首次待审记录出现前超时。此次实窗使用独立的真实 paired Service 验证三操作路径。

[Main 原附件 reader](../electron/interaction-attachment-reads.ts)只打开当前视图实际 offered card 的公开原身份，复用 controller 与 SDK 的完整 Artifact/hash/UTF-8 证明。renderer 经 [64KiB reader](../src/native-interaction-attachment.ts)核 scope、原 size、完整 EOF、SHA 和 fatal UTF-8；Main 在原视图完整传输至 EOF 前另拒绝回答。close 只释放读取，当前完整证明保留；选择或网络释放清证明，迟到正文不改绑。Native `viewSelection` 区分同 Session 重选，`historyEpoch` 隔离观察流 reset，renderer 同时撤销旧正文资格。普通同作用域刷新中止旧在途读取，保留已经完成且仍实际 offered 的准确 key；失败期间拒绝操作，恢复后重新核原卡，不清反馈草稿。无任意 Artifact、路径或 Runtime 端口。

[计划卡](../test/isolated/native-plan-review-dom.test.tsx)、[附件读取](../test/native-interaction-attachment.test.ts)和[显式输入](../test/native-input.test.ts)覆盖主草稿与反馈草稿隔离、取消清理、计划正文读完前禁止答复和 Plan 意图。原卡、Run、Store 与 Main 当前视图及权限须一致。切换会话后等待真实观察就绪，回执未明时只查原申请。

[打包版回归](../test/isolated/native-plan-review-bundle.test.ts)与[窗口驱动](../test/native-plan-review-electron.fixture.ts)覆盖反馈后重新审阅、两种执行方式、拒绝和取消。批准后先将步骤标为 `running`，收到原进度引用才允许写入，用实际写入的执行 ID 和该进度引用确认完成。冷读核对顺序、版本、草稿和副作用。计划批准不授予文件权限。此处 Auto 对已核实的普通工作区文件直接写入，不生成额外审核请求或人工审批。退出选项由测试对话框返回，未覆盖原生弹窗点击。[计划执行规则](../../../docs/handbook/features/planning-and-tasks.md)

公共入口同时导出 [DesktopInput](../src/input.README.md)：调用者在发起意图时固定准确 Session/Store/Run/context/command，start、steer、follow-up 和精确取消不随选择视图漂移；未知回执只查原命令。读取经共享 SDK 核实 public input 对应的实际 business command 和 Run；尚未解释的 steer 不因原目标 Run 结束而冒称完成，澄清或只读观察的 Model 也不投影为业务 Run。所属 observer 的释放只停止查询与 callback，已有执行继续。[意图单元测试](../test/input.test.ts)与[实际配对子 Service](../../../tests/isolated/unified-agent/desktop-input.test.ts)分别核实这些边界及原身份保真；本轮实际执行证据归[测试入口](../../../tests/README.md#子-agent-协作-v11-验证)。

可移植公共入口只依赖 Client、UI 与 React；新增显式原生入口在 main 侧使用 Agent profile 与 Service paired。根 `desktop` 已选择新完整 Native 候选，旧 kite-desktop 不参与正式/default/CI 调度。完整视觉保真、跨平台与发布资格仍按实际证据核对。

[controller](../src/controller.ts) 接受主进程适配器提供的 admittedClient，选定 Session 后读取真实 snapshot 与通用 Query 视图。每次选择创建 viewGeneration；迟到旧响应可进入按数量及字节约束的对象缓存，不能覆盖新选择，旧请求错误也不能停止 Service。单条 SSE 与页面选择独立；切换视图不取消执行。

通用动作来自当前视图的原 public envelope。调用者可用 UI schema 表单明确修改输入；controller 固定该次 intent 的 Session/Store/definition/commandId，通过 Client 和 Service 校验，不随视图切换重绑定。`lastActionIntent` 保留最近一次明确动作的原 Session/Store/command 身份；回执未知时可查询原 command，不自动重发。`DesktopPublicViews` 只消费公开视图与宿主回调，没有扩展业务类别特例。

`disposeNetwork()` 中断客户端网络并使旧 generation 失效，保留已确认 snapshot；不调用配套服务停止。`stopPairedService()` 是显式 main 生命周期操作，通过独立注入回调实现，不在组件卸载或旧请求失败时触发。

验证：`bun run --cwd apps/desktop typecheck`、`build`、`test` 与根 [thin-clients](../../../tests/isolated/unified-agent/thin-clients.test.ts) 真 HTTP/SSE 测试。P5 的完整 Electron sender/preload 隔离、真实窗口、平台权限和旧 UI 迁移继续由该阶段负责。

P3 `DesktopSnapshot.interactions` 读取根 Session 的实际 pending 页（最多 20，`interactionsAfterId` 显式保留后页指针）。`answerInteraction` 在点击时封存 Interaction 原 Store、presentationSessionId、ID、revision、answer 与新 commandId；重复调用共享同一在途 Promise，视图切换不能改绑。一次回答最多发送一次，错误保留原 pending 请求与已保存意图，未知回执用 `lookupInteractionAnswer` 查询原 command，不自动重放。当前 controller 最多保留 128 个回答 intent，超过范围明确拒绝，而不丢弃未决身份。

`interactionSubmissions` 与 `DesktopAnswerSubmissions` 可在选择区外保留回答面板；宿主应在视图切换时仍渲染该面板。接受命令与 `acceptedDecisionRevision`/实际执行结果分别显示。`DesktopInteractions` 的 callback 缺席时只读，不向 UI 传 token、Owner 或 server 类型。真实 SQLite/HTTP 测试位于 [CLI Interaction integration](../../cli/test/interactions.test.ts)，覆盖 opt-in 批准与 question、非交互等待、重复提交和切换视图；controller 测试另覆盖丢失回答回执只查原 command。上述便携 HTTP 证据不单独建立 Native 窗口或完整 P5 资格；本页问卷与计划专题分别记录已交付的实际 Native 消费范围。

便携 Context controller 在 capability 可用时读取第一页 `snapshot.context`，`loadContextPage()` 固定原 selection、highWaterSeq 并独立推进消息与来源两个 cursor；一个流结束后不会从头重复，消息结束固定 afterSeq=highWaterSeq。`rewindContext(boundary)` 只接受本代次已读取有界页中的实际 complete 消息的精确 ID/seq 或 null，Service 最终核对完整 Tool 配对。`includeHistoricalResult(execution, scope?)` 绑定当前实际历史 Job 的原 ID/resultRevision；活动 include 必须提供点击时封存的 Store/Session/selection/targetRunId envelope，缺准确原 Run、出处或 revision 时本地拒绝；这两项保存原 Session/Store/selection/commandId，不自动创建 Run。Rewind 的活动或 outcome_unknown 执行仍在本地明确 input_busy；include 在准确活动 Run 上只排队，原 accepted/result_queued 显示 queued，checkpoint 后原 Command applied 才显示已纳入。最终 Store 仍核原目标，视图切换和未知恢复不改绑。

同一 intent 的重复提交共享在途 Promise，最多保留 128 个原 intent；失败和未知不重发，`lookupContextIntent(commandId)` 只读核对原命令。`contextSubmissions` 可独立于选中视图保留；`DesktopContext` 将这些状态和原出处展示，未知提交保持写入操作禁用。回执已 applied 只证明 selection/source 事务落定。正式 Electron/DOM/P5 资格不在此切片范围。

控制器最多保存当前选择 4096 个已读 complete 消息边界身份；超过时局部拒绝 context_boundary_limit，不把截断页声称为全部历史。

plan_review 复用原 Interaction 的封存回答意图；controller 在保存前验证实际已显示请求 metadata、请求明确提供的模式与反馈长度。不会从调用者替换的描述、自报 Full 或未知字段推导授权。纯校验失败不创建 intent、不发写入请求。答复 accepted 只是原回答命令已保存，Core 决定接纳与后续 Tool 权限另核对；迟到且已保存取消标记的历史答复不能复活原 work。实际 HTTP 测试保留同一已派发 Tool 的 execution/attempt 与原独立审批，重复回答只提交一次。

大人工审批附件由 `DesktopInteractions.onReadAttachment` 接宿主 reader；`controller.readInteractionAttachment(intent,{signal})` 固定原 Store、来源 Session、scope、Interaction/revision 并读取完整核实正文。回答前必须有同一当前卡身份的读取证明；验证集合只保存当前卡身份，不保存正文。视图切换/网络释放中止读取并清除证明，迟到加载不能应用到新视图。保存回答仍走原封存 intent/commandId，未知回执只查原 Command。

[test/large-attachments.test.ts](../test/large-attachments.test.ts) 用实际大 Auto 附件、SQLite/loopback HTTP 验证迟到加载跨 Session 切换不能批准、重新完整读取后原回答只派发一次。共享 UI 另有实际 DOM/键盘测试；本便携控制器不建立正式 Electron sender/preload、窗口或 P5 资格。

便携权限入口由 `DesktopPermissions` 与 controller 提供。capability `permission_controls` 缺失时局部只读；子会话只显示根权限。新模式仅提供请求批准（`accept_edits`）、自动审核（`auto`）、完全访问（`full`）及 `makeDefault` 的明确用户选择；类型、HTTP/IPC 和持久控制仅接受这三种策略，旧 `ask` 明确拒绝，不作兼容映射；信任确认展示实际读取范围、工作区与范围摘要；信任不批准任意操作。读取结果固定观察身份，保存时封存原 Store、Session/root、Workspace、CAS 版本与摘要。同观察只允许一个选择；同在途选择返回同一 Promise，切换后的旧 callback 不会改绑。最多保留 128 个 intent，冲突保留原选择，显式重新读取后才可再次选择；未知结果只用 `lookupPermissionMutation` 查原 command，不重发。网络释放仅停止客户端网络，不停止 Service 或 Run。

Desktop／Native 的控制事件匹配同时使用真实 Store、所选 View 的 rootSessionId／workspaceId 和 applied receipt。根模式变更刷新当前 child 的继承事实，明确 makeDefault 更新其他根的默认显示；foreign root／Workspace 不触发无关读取。首次 child View 已返回但 mode/trust 尚未完成时，也保留同 generation 的已核 scope 识别根事件并安排重读，切会话即撤销该 scope。[权限观察回归](../test/native-permissions.test.ts)通过两种 caller 的真实观察回调核这些事件、首次读取竞态及旧 child 回包晚于切换的隔离；不将其计作 Electron 原生窗口或其他平台资格。

### 2026-10-22 紧凑审批与队列窗口验证

`540e5db008` 加本轮未提交差量，macOS／Bun1.4.2／Electron44.3.0，执行 `bun test ./apps/desktop/test/isolated/native-live-permissions-bundle.test.ts`：最终新构建1项／20条 Bun 断言及 driver 原断言通过，34.85秒。源码外搬迁候选固定 `testDiagnostics:false`，使用隔离 HOME／Profile／Workspace 与受控 loopback 模型；12次模型请求含2次 Auto 审核，原权限场景0人工答案。主及已运行 child 保原 Run／准确目标，已派发 Shell 不被收回，待批及下一原工具按最新根 revision7 复核后各执行一次；普通待批可直接切 Auto，独立 HTTP 同步本次约72ms，仅为单次观察。

同一候选核单卡分页、主名称隐藏、稳定子图标、卡片不高于112px、普通审批与输入共存、Shell 单行省略与原生 hover 全文。独立队列阶段仅对原 Shell 工具批准一次，之后按 Full 复核后续 Job；3条真实 pending Markdown 经拖拽实际改变服务顺序，删除和编辑精确撤回原 ID，完整原文回填且没有取消／恢复或自动提交，手动提交生成新 ID 并逐字核原 Markdown。队列编辑期间原 Shell id／attempt／cancel 事实不变。同 scope 观察刷新后原 preview DOM 的 pointermove 监听仍在，鼠标 hover 展示完整 Markdown；不以 focus 替代 hover 通过。

Electron exit0、所属 Service／后代消失、冷只读事实与两层独占制品 lease 重新取得均通过，成功收尾未发信号。本机证据目录 `dist/acceptance/live-permissions-electron-0a02f1de-a2d6-443a-bc98-faaed9760738` 保留 report、provider、日志和截图；早期依赖／夹具失败与修复前队列 DOM 重挂失败保留在各自证据目录，不以最终通过抹去。该受控本机结果不取得付费 Provider、其他平台或签名安装资格。

另执行受单卡分页影响的[既有双 child 整窗口](../test/isolated/native-collaboration-bundle.test.ts)：同一本机新构建并核 digest 的候选复用后1项／12条 Bun 断言通过，17.18秒。保留双 child 的独立批准／准确停止、同子 Session 新 Run、旧答案与旧 carrier 停止拒绝、停止后迟到答复拒绝，冷启动仍15次模型调用且零重放，清理 observed／forced／remaining 均为空。driver 只增加精确审批翻页及停止前按实际展开状态重开既有“会话工具”；候选复用仅属隔离测试 runner，不向普通客户端开放。

### 2026-10-21 运行中权限窗口基线

以下是本轮审批浮卡／保留输入区／真实队列实施前的历史窗口证据；当时的隐藏输入和审批列表布局已由上面的当前实现替代，不能作为新界面验收。

[真实运行中权限窗口](../test/isolated/native-live-permissions-bundle.test.ts)与[Electron driver](../test/native-live-permissions-electron.fixture.ts)构建 `testDiagnostics:false` 的源码外搬迁候选，使用自有 HOME／Profile／Workspace、受控 loopback 模型、正式 Shell 与显式配置启用的外部文件工具。主、child 的两个真实 Shell Job 保持运行时，普通 UI 切请求批准，再由独立公共 HTTP caller 切 Auto，窗口无需刷新或重选即同步标签；切回请求批准后，两个原 Run 的下一外部写入均保持未派发且文件不存在。当时根待批隐藏 Composer，主／child 两项只显示一个审批面板；独立 HTTP 改 Auto 后两目标分别真实审核、旧卡 cancelled 且无答案，改 Full 后原目标各派发一次，dispatch read-set 使用最新根 revision，输入恢复即显示 Full。子详情经生产导航展示准确待批与终态，实际 selection 仍为根，不以此冒称选中 child 的 IPC 路径也已验。

2026-10-21 macOS 26.7.1／Bun 1.4.2／Electron 44.3.0，`2a5cd0cca` 加本任务工作区改动：上述整窗口最终1项／17条 Bun 断言及独立 Node／DOM 断言通过，25.14秒，实际10次模型请求中含2次 Auto 审核。两项原 Tool 的同 Session／Run／attempt1、最终根 revision7、准确外部文件各一次与零人工答案共同核实；独立 Auto 回执确认到可见且 busy 撤销本次约64ms，只作为单次观察。原 Electron exit0、所属 Service／后代消失、冷只读事实与两层制品独占租约重新取得均通过，成功路径清理未发信号。合并面板及原审批／输入／环境信息四个 DOM 文件10项／111断言、根八 workspace typecheck、定向 Biome 与文档检查通过。首轮子详情错误等待环境卡文案的失败保留，driver 改等实际详情“等待人工审批”；没有改变产品文案、审批期限或隐藏输入行为。此证据使用受控模型端点，不代表付费远端、签名安装或其他平台资格。

[test/permissions.test.ts](../test/permissions.test.ts) 使用真实默认宿主、SQLite 与 loopback HTTP，验证三种正式 API 模式/default及旧 raw ask 明确拒绝、信任/撤销、竞争 CAS、未知回执及跨会话重复抑制，业务执行数量保持零。另有局部 capability/child 投影测试；共享 UI 的 [实际 DOM 测试](../../../packages/ui/test/isolated/permissions-dom.test.tsx) 覆盖键盘与迟到卡片切换。这些证据属于便携调用者，不代表正式 Electron 或 TUI 制品已完成。

新的显式原生入口位于 [electron/main.ts](../electron/main.ts)、[preload.ts](../electron/preload.ts) 与 [native renderer](../src/native.tsx)。这是现有 portable controller 的实际 Electron 宿主；根 `desktop` 已选择此新 Native 入口；旧源码仍保留，完整 UI 能力及发布资格尚未退出，无旧协议 fallback。main 独占公共 NativeClient、配对 Service、预选 profile、观察流和意图；renderer 只有封闭的 `kiteNative.request/watch`，不接收 token、profilePath、Runtime 或任意 HTTP/IPC 通道。窗口 sender 必须是原 webContents/mainFrame 与实际制品文档，子窗口与旧 frame 不能提交。单 IPC 请求最多 1MiB、响应最多 4MiB，消息页最多 200，renderer 当前消息视图最多 4096 条/8MiB；超界只拒绝该次读写，不关闭服务。

非development的renderer构建显式固定 `esbuild.jsxDev=false` 与 `process.env.NODE_ENV=production`，不继承Bun test等调用进程的测试／开发模式。Vite开发服务器保持原开发管线；显式隔离制品的 `testDiagnostics` 常量独立控制诊断入口，不因生产React模式失效，也不由NODE_ENV开放普通客户端。原[child-stream窗口测试](../test/isolated/native-child-stream-electron.test.ts)另核真实renderer字节不含React的 `runWithFiberInDEV` 或开发act提示，然后执行原窗口及资源门禁。取舍见[构建模式修正](../../../.agents/notes/implemented/bug-fix/2026-10-21-native-renderer-production-build.md)。

[build-native.ts](../scripts/build-native.ts) 的显式开发制品构建入口为 `bun run --cwd apps/desktop build:native --assets /absolute/trusted-assets.json --outdir /absolute/distribution`。`buildNativeDesktop` 绑定 Service 入口、经摘要校验的可执行文件、build/API/capabilities 和可选隔离 Profile。普通 `desktop:dev` 选择实际窗口的 Electron，按 Node 目标打包配套服务所需的助手。Main/preload 是 Node CJS，renderer 是浏览器 ESM，实际 HTML/preload 从 `app.getAppPath()` 读取。完整发行使用下述候选构建。

完整候选使用同文件的 `buildNativeCandidate({terminalRoot,electronDist,outdir})`，输入是已核实的内层 Node 运行资产与实际 Electron dist，输出目录必须全新且不在输入源内。`terminal/` 保存配套 Service、Workspace 模块、Worker 和监督资产，按实际桌面专用或组合清单独立验证。`app/` 固定 main/preload/renderer/html/package 与两个可信 helper，`electron/` 保存窗口和 Service 共用的 executable、Frameworks 和 resources。公共 [Native verifier](../../service/src/native-runtime-assets.ts) 固定 platform/arch/Electron version、inner manifest SHA、完整 file size/SHA/mode 与有限内部 Electron links。原 Electron 空 locale 目录通过必带 `directories` 精确声明，缺失、移位、新内容和未声明空目录都拒绝；builder 不删除原安装内容。`.use-terminal.lock` 在发布前建为空 0600、nlink1，单独列入闭合 inventory，不忽略任意 dotfiles。manifest 与 SHA 是未签名完整性证明，不证明发布者身份。

candidate Main 只接受固定 `{kind:'candidate'}`，从实际 appPath 推导原 root 一次，核实际 executable 就是内嵌 Electron 且运行版本相等，不退回开发绝对路径或 PATH。Electron 会把 `.asar` 展开为虚拟目录，因此只在同步完整物理验证期间暂设 `process.noAsar`，finally 恢复原值；不把 archive 内虚拟目录当发行资产。无显式开发 Profile 时，source 与 installed Main 都选择 `~/.kite-code/unified-agent` 的 `default`，与新 terminal 一致，不发现、转换或接入旧 Electron userData/旧配置/数据库。

[POSIX 制品使用锁](../electron/artifact-access.ts)通过原 FD 与[一次性 Electron Node helper](../electron/artifact-access-helper.ts)消费公共 inherited-artifact 端口。Main 保留 outer 与 inner 的两份 shared lease；helper 只关闭自身继承副本，不 LOCK_UN，不授 Profile 或执行权。准确 `native.candidate` proof 通过现有 paired stdin 交 Service，Service 自持全部 roots 的 lease 并将完整 roots 交默认保护。退出先关闭 caller、私有数据库/Profile lease、所属 child，最后才释放 Main artifact FD；Main 强杀后 child 仍持两 root，child 已终止才可独占。安装/归档/升级工具负责先取得全部 exclusive lease，再操作不可变候选；这些工具的资格由其 owner 单独记录。

Windows 的[Node-API 后端](../native/windows-access/README.md)由 Main 和 Service 各自取得 LockFileEx SH，不借继承 HANDLE 授权。私有 UI prepare 保原 Profile/UI 目录与主 DB HANDLE、volume/FileID，SQLite关闭后再释放，sidecar不永久钉名称。正式 candidate Main 已接 installed C→compiled verifier→Electron 原创建链：父 verifier 完整 pin 先于 addon/Main/preload 加载，Main 核两跳 kernel PID/原 FILETIME 证书后取得自己的 full outer/inner pins及双 SH，再准入窗口／Profile／SQLite／Service。没有交接仍 `native_windows_bootstrap_unqualified`，伪造匹配 marker 或 PPID 不授权。完整构建、选择、登记和维护入口源码范围归 [Native release](native-release.md#windows-managed-native-当前实现)；原强制负例、Windows MSVC／DACL／pipe／Electron ABI及完整用户链仍须原生验收，类型和POSIX邻接不放行平台资格。

正式 installed Native 已补齐本机两个真实代码候选的 A→B→A→B 冷启动验收，区别于同源码版本标记测试。默认窗口保原任务、完整正文与持久 caller 记录，回退后继续工作实际使用 B 全文；四次所属 Service 普通退出、两层租约释放及指针切换/卸载的数据保留均核实。完整负责范围、真实旧 builder、失败与平台限制见[Native 发行 owner](native-release.md#真实代码升级与冷回退)。窗口读取兼容前驱的 `assistant 消息` 与迁入原 Conversation 后的 `助手消息` 名称，仍核相同原消息数量、完整正文及零重发；当前实际范围归[PC 主线](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09pc-迁移完整默认回归)，不据此宣称已发布旧样本或三平台完成。

[内嵌 Electron 回归](../test/isolated/native-bundle.test.ts)在 macOS 搬迁真实候选包并移除原构建目录，使用独立 HOME、PATH 和本地模型。所有驱动都通过[构建入口](../test/native-driver-build.fixture.ts)解析源码依赖，并按[主窗口地址](../test/native-root-page.fixture.ts)定位页面。启动、退出和诊断验证沿新对话准备页观察就绪。原包内容、锁和链接边界另由[运行时资产检查](../../service/test/isolated/native-runtime-assets.test.ts)覆盖。

[窗口驱动](../test/native-bundle-electron.fixture.ts)在「工作区内修改」模式下核对一次性 Shell 审批，切走再返回仍是原卡。批准后切换到 Auto，核实高风险 Shell 零派发、外部文本审核与普通工作区写入。重开核对原文、文件交付和调用次数。[退出驱动](../test/native-quit-electron.fixture.ts)检查草稿、进程和内外层租约。[启动诊断](../test/native-startup-diagnostic-electron.fixture.ts)验证取消、拒绝覆盖已有文件、报告脱敏和原窗口重试。隔离候选不覆盖安装器、签名、公证或其他平台。

main 的私有草稿由 [private-data.ts](../electron/private-data.ts) 使用实际 Node `node:sqlite` 保存，固定在启动前预选 profile 的 `desktop-private/data.sqlite`，renderer 不能提供文件路径。目录要求所属用户与 0700、文件 0600，拒绝符号链接和文件硬链接；格式与 application ID 未知、损坏或打开失败时只报局部 `draft_storage_unavailable`，保留原字节，不以空库覆盖。正文 JSON 编码保留 NUL 和原 UTF-16 文本。显式保存按原 Store/Workspace/根 Session 与修订进行 `BEGIN IMMEDIATE` CAS，SQLite 私有事务锁等待有界，FULL 同步与原子提交由 Node SQLite 完成，不依赖 Bun main 或业务 Store。

草稿每份最多 1MiB，包含 envelope 的 IPC 请求仍受原 1MiB 限额；没有按总数量或总字节静默淘汰用户草稿。列表每页只读取最多 100 份元数据，正文另按原 opaque ID 读取。冷应用重启后恢复已保存原文与修订；Store 替换或 Session 删除后保留原文本，在“读取已保存草稿”中说明原关联不可用，不将其放入同 ID 新会话。本文仍需用户明确保存，尚未保存的编辑器文本不声称跨冷进程恢复；没有隐式发送或重新绑定。

会话创建在私有库先保存原 commandId/sessionId/Store/Workspace/title 意图，再仅发一次公开 `createSession`。同 ID 同输入共享在途请求；冲突拒绝，pending/unknown 冷恢复仍只核实原 `getCommand`，核对其原身份、实际 applied 与 Session 事实后才显示已确认，不重发 POST。结果错误或未知保留既有草稿；新建空会话不搬移或删除其他会话文本，私有意图不是核心命令权威。发送、回答和权限选择继续复用原封存 intent。刷新、卸载和网络释放仅使 renderer generation 失效，所属 Service 与执行继续。

窗口关闭隐藏；明确退出由 main 读取实际活动事实后确认，先释放 caller 网络、私有 UI 数据库与 Profile lease，再关闭所属 paired Service，最后释放制品 lease。目录和退出检查使用 SDK `listAllWorkspaces/listAllSessions` 穷尽原 Store 的固定上界分页；晚新增由下一次完整读取覆盖，读取失败保持无法核实，不猜空闲。IPC 4MiB 响应预算没有提高，超大目录仍局部拒绝，未声称已经建立原生目录页面分页。

[test/native-caller.test.ts](../test/native-caller.test.ts) 证明封闭 sender/输入预算、私有草稿 CAS、旧 generation 拒绝以及网络释放不等于所属 Service 关闭；这些是单元证据。[test/isolated/native-process.test.ts](../test/isolated/native-process.test.ts) 用真实 Node→显式 Bun→公开 paired launcher 与新临时 profile 验证私有 bootstrap、身份与 EOF 后所属 PID 退出，制品构建不把宿主资源路径写进 renderer。[test/isolated/native-electron.test.ts](../test/isolated/native-electron.test.ts) 使用 Node Playwright driver、真实 macOS Electron、自有窗口/profile 和本机假兼容模型端点，检查实际 main/preload/renderer、刷新执行/草稿、外来窗口拒绝及所属 PID 退出；必须以实际运行结果计资格，不能以 fake port 或启动进程替代。

以下保留早期私有开发窗口的限定基线，正式原页面与安装版的当前范围见[复用原桌面展示层](input-and-startup.md#复用原桌面展示层)和[发行 owner](native-release.md)。该基线提供完整目录读取、根会话创建、Fork/rename/delete、消息页、新轮次/原命令核实与停止、普通 Interaction、模式与信任及授权目录控制、Model 输入/输出 Inspector、Context Rewind/Include；当时完整设置、附件 reader、Context 导出、发行安装、Linux/Windows 和旧视觉迁移尚未接入该窗口，有大附件但缺 reader 的审批只读。该轮 Node fixture 绑定已构建 Service，实际 Electron fixture 在私有临时目录构建 Service JS，按实际 SHA 与明确 Bun executable 接入；两者使用 workspace 公共依赖，不宣称完整 source-free installed Desktop 制品。该限定新测试组合为 5 项、35 条 Bun 断言通过，实际 Electron 场景另含 14 条 Node 断言与实际 DOM 操作，类型、局部 Biome 与文档结构检查通过。

原生大 Model 输出通过 [main view-read lease](../electron/model-output-reads.ts) 与 [renderer reader](../src/native-model-output.ts) 接入共享 `ModelOutputMessage`。有 `model_outputs` capability 时才提供显式完整读取；缺能力保持标明的 preview。open 固定当前连接 Store、阅读 Session、Execution、窗口 generation 与选择身份。封存 Message 的来源只从 Main 已观察副本取得；先用公共 `Client.getExecution` 核准确原 Model／Session／Run／originStoreId，再以当前 Store 和原 Session 调用 `Client.getModelOutput`，核封存完整性与计数。恢复后的当前 Store 与原出处分别校验，不重绑 origin；这些 GET 不读取来源 Run 的后来状态。main 最多一个在途读取/正文 lease，不恢复丢失句柄，不创建执行或 spool 权威。跨 IPC 每块最多 64KiB（二进制用 base64），请求必须按准确下一 offset 推进，原 1MiB/4MiB IPC 预算没有提高。close、切换、刷新、网络释放只 abort 本读取和清除正文，不提交 Command 或取消 Model/Run。

renderer 按已核实有限 wire size 接收完整 EOF，严格 UTF-8/JSON 后调用公共 `verifyModelOutputSnapshot` 的生成 schema、canonical body SHA、字节数及 completion 核验，再检查原 Store/Session/Execution/hash，只有当前视图可显示。普通会话不启用 reasoning 展示；正文不进入持久缓存。main 的 SDK 快照与 renderer 的完整正文仍可能各占一份整块内存，不能把有限 IPC chunk 声称为固定内存 streaming。[test/native-model-output.test.ts](../test/native-model-output.test.ts) 的有限 port 测试覆盖 >17MiB、offset、hash/UTF-8 损坏、迟到 SDK 返回/取消与旧选择；[实际 Electron 测试](../test/isolated/native-model-output-electron.test.ts) 使用私有构建 Service、真实 SQLite/本机兼容 SDK 输出，检查完整 >17MiB DOM 尾、显式关闭、跨窗口/旧 generation 拒绝、刷新只保 preview、模型计数不变与退出原 PID 清理。共享 MessageContent 将长普通文本组织为相邻 Text 节点，保持完整原文、GFM 与原消息列；不裁剪正文或插入额外换行。原 Fork 窗口继续核 `main.innerText` 超过17MiB及准确尾部，关闭／切范围只释放所属阅读，同范围刷新保已读正文；原完整 scope／hash／EOF 和模型计数门禁保持。该组织不把有限 IPC chunk 声称为固定内存 streaming，本轮实际结果归[普通启动进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通启动完整回归与制品读取)。

当前未完成、无origin且尚无工具调用的原Message，其历史摘要可能落后于稍后正文GET。Main只从自己已观察的原Message内部提供live preview；同Store／Session／Run／Execution、实际正文包含原预览前缀、UTF8字节不倒退且确有追加或完成时，可接纳已通过完整SDK／传输校验的更新，不把正常前进报成身份冲突。共享UI复核相同边界，未完成提示依实际快照；旧complete、已有calls或封存origin仍精确匹配，改写、缩短、foreign、SHA／EOF／UTF8、真实传输及取消失败保原处理。没有新增IPC字段／版本、读取权限或持久缓存。UI与Native原两文件30项398断言、两workspace类型及定向Biome通过；取舍见[正文前进决定](../../../.agents/notes/implemented/bug-fix/2026-10-29-live-model-output-projection.md)，修后真实完成切换仍待包含当前源码的新制品验收。

本次受影响 Native 组合实测 9 项、71 条 Bun 断言通过；大输出最终 fixture 独立复跑约 36 秒通过，另含 24 条 Node 断言，原基础窗口场景另含 14 条 Node 断言。这是 macOS 开发 fixture 的真实窗口/协议证据，仍不代替完整安装制品或其他平台资格。Desktop 类型、局部 Biome、portable build 与文档结构检查均通过。

[原始回复](../test/isolated/native-model-output-electron.test.ts)与[分叉](../test/isolated/native-sessions-electron.test.ts)共用[大输出夹具](../test/native-large-output.fixture.ts)。固定模型分两段返回首标记、18 MiB 的正文和尾标记。测试在页面中核对标记之间的全部正文，允许渲染器将首尾与正文放在同一文本节点。刷新和改名不应触发新的模型调用，删除后原正文应离开页面。

[进程归属检查](../test/native-owned-processes.fixture.ts)用 Node 可执行文件、驱动路径、临时目录、进程创建时间和父进程绑定后代。身份不明或 PID 已复用时只等待，不发送信号。正常退出后仍有已确认的存活进程时，即使随后清理成功，用例也失败。身份、期限与业务错误一起报告，归属未确认时保留临时目录。2 秒为共享等待预算，平台同步读取可能延长实际用时。该检查只覆盖这两条测试路径。

[私有数据回归](../test/isolated/private-data.test.ts)覆盖冷打开、并发修订冲突、133 份草稿分页和损坏数据的原字节保护。[草稿窗口](../test/isolated/native-drafts-electron.test.ts)在服务提交后断开创建响应的 TCP 连接。新对话准备页没有会话工具，测试回到原会话查询同一创建命令。刷新和冷启动后仍只创建一次，不触发模型请求。明确拒绝创建时保留原草稿。更换 Store 后，同 ID 的新会话输入为空，原草稿仍可读且明确标示关联失效。每次退出核对所属服务已停止。

[页面回归](../test/isolated/native-drafts-dom.test.tsx)另核对迟到的创建回执不会切走当前阅读视图或移动草稿。以上窗口覆盖 macOS 开发制品中的已保存草稿，未验证安装版、布局持久化、未保存文本恢复或其他平台。

原生窗口权限控制由 main 调用公共 Client 的五个有限读写/回执方法，renderer 只提交封闭选择。权限面板展示实际根 Session、工作区读取范围和摘要；诊断面板的模式三选、是否设为默认、信任及撤销保留显式选择，子会话只读。普通 Native 的发送前项目准备沿[当前输入路径](session-controls.md#原会话输入区权限与停止)执行。main 在点击时固定原 Store、Session/root、Workspace、观察修订与摘要，同在途选择仅提交一次。未知结果保留原 commandId 与范围，在切换后也只核实原 mutation；CAS 冲突不自动重试，必须重新读取并再次选择。计划审阅答复不授予这些权限。

当前权限事实读取失败或观察流重置/失联时，main 不再向窗口提供旧的可写权限事实；窗口说明暂不可核实并提供显式重新读取入口。迟到的旧视图读取失败不能禁用或改绑新视图。网络释放与刷新只影响调用者网络，不停止所属 Service/Run；原权限意图在视图外显示。现有能力缺席时保持只读。

[test/native-permissions.test.ts](../test/native-permissions.test.ts) 的有限 SDK port 证据覆盖重复在途选择、未知原命令、切换及迟到读取、缺 capability 与子会话只读。[test/isolated/native-permissions-electron.test.ts](../test/isolated/native-permissions-electron.test.ts) 则使用真实 macOS Electron main/preload/React 窗口、私有构建 Service、SQLite 和本机兼容模型计数端点，实际键盘保存模式/default、信任/撤销，提交后真实 HTTP socket 丢失只查询原命令，以及竞争修改产生真实 `host_control_conflict`。显式失联读取使写入口不可用，重新核实恢复实际事实；两个原 Session 的 Run 均为零，Provider 请求为零，退出清理所属实际 PID。这是当前开发制品的限定窗口证据，不代表旧正式入口已切换、完整安装制品或其他平台通过。

当前原权限窗口在首次选择与 reload 后进入正式“会话工具”，先沿原核范围／信任动作取得模式操作资格，再执行原模式与默认设置、未知回执原查询、失败读取和 CAS，最后明确撤销信任。并发命令可能先发布 auto 文本，不能以该文本代证显式重读完成；fixture 在原 10 秒撤销预算内先等待按钮实际可用，再执行唯一原 Enter 与原 untrusted 等待，不重试已经进入的动作。按钮可用不保证后续观察不变，Main 的新鲜事实、已消费观察及 CAS 守卫保持。信任与撤销仍各一次，全部原业务断言与期限保持；同一完整文件1pass／1Bun断言、原13处Node断言通过，Provider0、两个会话无Run及所属Service退出均核实。该调用者适配遵守现行未信任只读的页面合同；准确输入和整体资格归[进度](../../../docs/plans/unified-agent-refactor-v1-progress.md)。

原生输入检查器复用公共 UI `ModelInputs`，由 [Native Model Input adapter](../src/native-model-input.ts) 连接 main 的公开 `listModelInputs/getModelInput`。Model calls 目录按所选原 Session 和固定 upperSeq 逐页读取，每页不超过 200；不会把第 200 条当作全部记录。Runtime logs 中的原 Model 执行可跳到准确 Execution 的敏感内容确认页，跳转本身不请求正文。这组 logs 只展示当前已保存执行的有限投影，不声称已经迁入完整 Runtime 事件日志。

输入与输出复用同一有限正文读取实现，main 每次只保留一种当前正文 lease；打开另一种读取先释放旧 main lease。每块仍最多 64KiB，原 IPC 1MiB 请求与 4MiB 回应预算不变。renderer 完整收齐 EOF，校验 scope、字节数、hash、严格 UTF-8/JSON，并调用公共 `verifyModelInputSnapshot` 才显示原 System、Messages、Tools、来源与实际 adapter/provider/settings、封存装配和最后派发事实。未确认成功的请求保持 unconfirmed，不证明 Provider 接收；没有可取记录时不以当前设置补造。main 与当前视图仍可能各保留整份正文，不宣称固定内存 streaming 或持久正文缓存。

关闭、切换、刷新及隐藏只 abort 本目录/正文读取并释放视图，迟到响应不进入新 Session，不取消 Run 或重发模型。[native-model-input.test.ts](../test/native-model-input.test.ts) 覆盖 >17MiB 完整原输入、64KiB chunk、错误 offset/hash、原身份与取消；另用真实 SQLite/Core 的 205 次固定 Adapter 调用，经公开 Native SDK 和窗口 adapter 读完两页并核对最后一次原请求，读取 cursor 与调用数量均不变。这是 205 份实际持久记录的分页证据，不是 205 次远端 Provider 验收。[native-model-input-electron.test.ts](../test/isolated/native-model-input-electron.test.ts) 用真实 macOS 窗口和私有 Service 制品，验证键盘从原执行进入确认页、完整输入及实际 metadata、关闭后清除正文、真实 HTTP 响应 barrier 期间切换 Session 后拒绝迟到输入、刷新无新增 Provider，以及退出原 PID 清理。仍不代表旧入口切换、完整安装制品、全部 Runtime logs 或其他平台已完成。

本输入切片最终受影响 Native 组合实测 12 文件、24 项、170 条 Bun 断言通过（约 64 秒）；新原输入真实窗口 fixture 另含 29 条 Node 断言。Desktop 类型、10 个归属代码文件 Biome 与文档结构检查通过；未运行共享 dist 或全 workspace 构建。

桌面权限菜单只提供三种审批模式。主会话、子会话和诊断面板均不提供授权目录或清除操作，Electron [请求解码回归](../test/native-grants.test.ts)核对旧的读取、清除和回执查询请求均被拒绝。其他客户端和共享授权接口保持原有能力。

2026-11-08 本轮整仓复核让该授权目录夹具选择实际主 renderer，避免辅助窗口先出现时未找到会话；全部13条窗口断言和冷读检查通过。默认候选中的权限审批改用独立 Shell 探针，Files 写入继续按当前透明业务权限直接执行，文件读取失败使用真实非普通文件对象；不能再要求普通 Files 自动审核额外弹卡。 同轮默认候选实际已走过 Shell 单次人工批准、唯一自身 Job、Files 写入和真实非普通文件读取失败，但完整 `native-bundle` 仍在缺失文件链接的旧错误提示断言失败：现有 `messageFile.open` 调用经非业务 `report` 吞掉异常，未出现夹具要求的 alertdialog。该调用与通用错误显示行为在基线已相同，本轮未改；本次窗口前缀不能写成完整候选／冷开整例通过。 远端桌面展示接管合并后，原答案 unknown 查询改用 Main 已返回的准确目标 Store／Session，即使 UI 正在保留上一页也独立恢复；读权限和新写入仍等待当前选择核验，原查询不补发答案。恢复继续共用同一选择读取槽，避免该读取占住原答案查询。

同轮最终源码外计划窗口整文件1项／313条Bun断言通过：移除夹具内退役编辑器的重复富文本 reader 和下划线转义补偿，复用当前 textarea 原文读取；真实计划修订／批准、拒绝停止、准确取消、草稿和冷读保持。68张过程帧中复看长附件／反馈、修订后待批、完成接管及取消前状态；普通退出 code0，原 Service 已结束。显式取消已派发 review 的 unknown 保留，不将其写成已知无效果。最终四份 DOM 回归覆盖当前计划权限菜单、原答案恢复与草稿接管，另实际授权目录窗口13条Node断言及冷读通过。普通 `desktop:dev` 同一入口以隔离HOME、诊断关闭构建启动实际窗口，本机本轮5.16秒完成握手与启动；已观察空目录页面、原文草稿输入和正常退出，新开发Profile的formatMajor为1且Run／Execution／Interaction均0。它不代替用户既有Profile、旧数据、完整安装或其他平台资格。

当前原窗口首次选择准确会话后，先核原标题并打开私有诊断制品的“会话工具”，再读取授权；后续选择已有的侧栏步骤保持。只补该首次导航，全部原driver字节、13Node断言及预算保留。同一完整文件1pass／10Bun断言通过，Desktop types／Biome通过；本轮默认真实失败与阶段范围归[进度](../../../docs/plans/unified-agent-refactor-v1-progress.md)，不把私有制品窗口资格提升为完整安装或整体退出。

同一会话观察恢复期间，后台 `select` 等待中的 state 通知只暂停操作，不关闭同 generation／Store／Session／viewSelection／historyEpoch 的原历史扫描；任一读取身份变化或离开父会话仍撤销原扫描。`preserveHistory` 同时约束准备阶段与完成接管，避免通知使慢速历史反复重读。[读取归属 DOM 回归](../test/isolated/native-read-ownership-dom.test.tsx)用挂起的选择回执与历史读取覆盖中途通知保持扫描、historyEpoch 变化撤销；这是隔离 React DOM／受控桥接证据，不代证完整 Electron 或真实模型旅程。

[普通 Native DOM 回归](../test/isolated/native-read-ownership-dom.test.tsx)在关闭诊断入口的会话中打开权限菜单，核对仅有三种审批模式。

2026-11-06 至 11-07 在 macOS、Bun 1.4.4、Electron 44.3 的隔离真实 Service／SQLite／Shell 窗口中，普通构建关闭诊断入口，逐步观察到权限菜单可达授权目录、完整范围与来源换行可读、明确确认清除后 revision 1→2 且重读为空。原会话新审批默认仅此次，双击只新增一次回答；模拟回答回执丢失后原卡显示 unknown 且禁用，外部效果只增加一次。同一 renderer 的恢复过程中，新的私人草稿🙂与阅读位置 600 不变；重连后自动核对原意图，原卡退役、权限与输入恢复，稳定等待不增加调用或效果。随后明确选择新的会话范围授权，普通退出／冷重开并显式选择原会话后，调用与效果保持；下一轮复用原范围只增加两次业务调用及一次 Shell 效果，reviewer 次数保持 4、无新审批。原已清除授权保持 revoked，新授权保持 active，同 Store 未被替换。上述连续旅程包含投递、待批、unknown、终态接管、完整目录与冷后复用，最终调用计数 17、外部效果 6；使用固定高风险 reviewer 和受控业务 Provider，不证明真实模型分类质量、完整安装或其他平台资格。整页重载不保未显式保存的普通草稿与 DOM 阅读缓存，沿原产品限制，不把旧现场重载恢复计为同 renderer 草稿保持。现行 private schema 11／12 的备份维护限制仍按原范围保留，不将普通冷重开称为备份恢复通过。

此前恢复后的输入/输出、私有冷草稿、创建未知意图、模式/信任与完整目录基线仍为 12 文件、24 项、170 条 Bun 断言。原输入窗口另含 29 条 Node 断言，大输出窗口 24 条，基础窗口 14 条，冷草稿窗口 26 条；这些分别核实所属实际 PID 清理。共享 `ModelInputs/ModelInputPort` 保留 Web 原确认/metadata 语义，Runtime logs 的 `initialExecutionId` 跳转不自动 body GET；scope 改变不依赖 remount key，清正文并 abort，Native 输入和输出共享单 main lease。

授权目录合入后的最终完整 Native/共享权限组合实测 16 文件、30 项、224 条 Bun 断言通过（约 63 秒）；新授权窗口的 13 条 Node 断言和所属 PID 清理包含在其中。Desktop/UI 类型、10 个本切片归属代码文件 Biome 与文档结构检查通过；未运行共享 dist 或全 workspace 构建。

原生窗口现通过 [main Context 观察与意图控制器](../electron/context.ts) 和 [视图消费者](../src/native-context.tsx) 读取公开所选上下文。消息与来源独立分页，固定原 selection/highWaterSeq；消息结束后保留 afterSeq=highWaterSeq，来源结束后保留实际末尾来源 ID，不重复第一页。该 Native 控制器不设历史总页数或 complete 边界总数量截断。页面超过原 4MiB IPC 回应预算时，仅以相同 selection、高水位和两个原游标缩小 GET 页；单项目仍无法传输时明确局部不可用，完整单条大正文传输不属于此入口的资格。

输入框和会话摘要区分最后一次由 Provider 报告的真实输入与下一次请求预测。Core 提供兼容投影时展示下一次预测相对于完整窗口的占用；同一来源、模型与选择的更新等待可保留原数值与格式，直到新预测到达，不把它当作当前预算。只有实际输入而无法预测时，输入框圆环沿用「上次实际输入／下次估算未知」，右侧摘要刷新时保留兼容的上次结果。新一轮仍按旧回执追加估算时，摘要保留旧值，收到新回执再更新。若该轮取消且没有新回复，摘要恢复显示当前可核实的估算。首次打开历史会话不等待统计，读取期间没有可用结果时摘要显示「-」。空会话或确认没有可用预测时总量、容量、百分比和分项均显示零。缓存命中率使用同一 Store／Session 的 Core `sessionUsage`；所有模型执行完整报告时沿用累计比率。部分模型执行未报告时仅以同时具有有效输入和缓存 token 数的模型执行计算；仍沿用原缓存命中率标题和命中／输入数值，不增加覆盖说明行；缺失不计为零缓存，跨会话和 Fork 不继承累计。对应[真实 HTTP 回归](../../service/test/isolated/session-token-usage.test.ts)及[上下文 DOM](../test/isolated/native-context-usage-dom.test.tsx)、[缓存 DOM](../test/isolated/native-cache-metrics-dom.test.tsx)覆盖真实回执、预算未知、部分覆盖和作用域切换。

历史结果候选从公共 `listAllBackgroundExecutions` 的完整固定目录读取，以实际 Session/root/Workspace 限定并筛选当前会话的 suppressed Job；不依赖 View 最近 200 个 Execution 的成员资格。Main 保存该次完整元数据目录，仅对当前窗口逐项用 `getExecution` 读取完整正文，并核对原 ID、Session、出处、revision、delivery 与状态；版本变化明确拒绝，不悄然替换原结果。私有 `context.results.next` 在同一 observation 内按原 4MiB 预算交付下一窗口，页面显式显示总数和当前范围；消息／来源分页仍使用原 Context 快照。Context 页占满预算时，历史结果可以先交付空窗口，再由显式下一页完整读取；单项仍超预算时明确局部不可用，不静默丢弃或扩大预算。刷新、关闭和换会话释放所属目录与在途读取，不授予停止或重跑权限。

显式 Rewind 只接收已读取的 complete 消息原 ID/seq 或空边界，完整 Tool 配对由 Core 核对。历史 suppressed Job 的 Include 原样传递共享面板点击时封存的当前 Store/Session/selection/targetRunId envelope；main 先以 `getExecution` 精确查询原 ID，核 Session/resultRevision、出处存在及 suppressed 终态，再读实际 view 核当前准入、Workspace、selection 和准确活动 Run。明确备份恢复后，原 Job 出处可以是 A，新的上下文命令属于 B；Core 仍在写入事务核原 subject 与 delivery target Session，保存的完整结果来源保持 A。缺准确目标或活动 Rewind 明确拒绝。accepted/result_queued 仅显示排队，原 Command 到 checkpoint 后 applied 才表示来源纳入；idle Include 只保存后续来源，须用户明确新建 Run 才进入 Model。这两种操作都不创建新 Run、重放 Job 或恢复原自动交付，自动 consume 的当前 Store 限制保持。

每项写入保存原 commandId 和身份，重复在途调用共享 Promise；最多 128 项原意图，超过时局部拒绝而不丢弃未知命令。未知回执只查询原 Command，不重发 POST。视图切换、刷新失败或观察流失效清除旧可写事实；旧读取不能覆盖新 Session。组件关闭只中止自己的 GET，不停止 Run 或所属 Service。SSE 刷新暂时清除 portable snapshot 时，读 scope 使用此前成功选定、按原 Session/选择代次封存的可信 Workspace 身份；写入仍须实际 view 复核，不靠该身份缓存批准。

[main 回归](../test/native-context.test.ts) 验证消息与来源交替结束、超过 200 条消息、固定高水位缩页、单项目拒绝、原命令未知查询、精确活动 Include、取消自身 GET 与封闭 IPC 的 scope/Decimal64；[DOM 回归](../test/native-context-dom.test.tsx) 验证换视图迟到正文不覆盖，以及共享 Include 第二参数原样透传。[实际 Electron 回归](../test/isolated/native-context-electron.test.ts) 在临时 SQLite、固定 Adapter、私有 Service 制品和真实窗口中，完成 idle Job→键盘 Rewind→suppressed 历史→活动 Include queued→下一 Model 完整结果和 exact sourceID；Rewind 已提交后物理 HTTP 回应 socket 丢失，只查询原 Command，POST 仅一次。外置效果账本始终一行，刷新不新增模型调用，退出核实原 Service PID 消失。该窗口含 15 条 Node 断言，证明 macOS 开发制品当前 Context 切片；不代表 Fork/压缩、完整安装、旧正式入口切换或 Linux/Windows 资格。

[恢复后原入口整例](../test/isolated/native-restored-context.test.tsx)以真实 Job、Rewind、公开 backup/restore A→B 和正式 NativeContextView 按钮，经有限 decoded bridge→Main→实际 SDK/Service/Core 保存新的 B Include，完整 source、原 result/revision/出处仍为 A。随后明确新 Run 的实际 Model request 按唯一 source ID 消费完整低信任 JSON；原 Job 与外置效果只执行一次，原公共 Execution 和 Command/Run 冷读保持，Core 仅准确接纳投影变化。该新例1pass/66Bun断言，相邻原完整作业合计26文件137pass/1337Bun断言；实际窗口仍保15Node断言与10/45/60秒预算。原键盘夹具曾在 disabled/busy 时按 Enter且零POST，现仅先核同按钮 actionability，再保原键盘动作和丢回执断言；真实失败保留。新恢复范围是实际 HTTP/Core 加 JSDOM/Main 的组合，不代证新增 installed Electron 恢复整窗口或整体退出；准确输入和剩余门禁归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-native-context-明确纳入原结果)。

[超过 View 窗口的原结果整例](../test/isolated/native-context-history.test.tsx)在真实 Core/SQLite/HTTP 完成一次 Job、Rewind 和 201 个后续 Run，核 View 已无原 Job、准确查询与完整目录仍保留，再通过实际 NativeContextView 展示完整原正文并明确 Include。原生产因按钮缺失失败；修复后 1 项／56 条断言通过，原历史、命令、完整结果与出处保留，idle 不新增模型或任务效果，只有显式新 Run 消费完整原来源。Main/DOM 另核 405 个候选完整遍历、原 4MiB 预算的分开传输、所属正文 GET 取消和原 revision 冲突拒绝；本轮相邻完整组合 9 文件／23 项／474 条 Bun 断言通过，含原 macOS Context 与压缩窗口，原断言及超时预算保留。新例使用系统临时目录、固定模型与公共客户端，不新增 macOS 专属条件；它不代证 Windows/Linux 原生安装窗口或阶段退出。

本 Context 与既有 Native/共享权限联合回归实测 19 文件、38 项、270 条 Bun 断言通过（约 70 秒）；实际 Context 窗口的 15 条 Node 断言包含在该回归中。Desktop 类型、11 个归属代码文件 Biome 和文档结构检查通过；未运行共享 dist 或全 workspace 构建。

## Native 会话管理与分支

项目右键与「更多」共用打开目录入口。Renderer 只发送当前连接代次、Store 和项目 ID。[Main](../electron/native-ipc.ts) 按[已观察项目](../electron/caller/directory.ts)解析本机目录，沿用打开工作目录的真实路径、目录类型与调用方复核。项目入口不依赖当前会话选择，不使用会话的执行工作树。失败沿用打开目录的错误反馈。

会话标题文字和箭头共用下拉菜单的默认触发行为，按下时展开。菜单展开时暂时关闭顶栏拖动，使点击空白处可以收起菜单。

普通窗口从会话标题下拉、会话行右键或 Shift+F10 进入同一[会话菜单](../../../packages/ui/src/desktop/Sidebar.tsx)，展开「分区」可添加分区并移入会话、移动到已有分区或移出当前分区。创建分支和复制为 Markdown 保留在主菜单。[Main 控制器](../electron/session-management.ts)消费公开 Fork、rename、delete API，按当前可用目录核对 Store、目录代次、Workspace 和根 Session。读取观察独立于当前会话，写前重新核对目标 view 和控制修订。[管理对话框](../src/native-directory-session-dialog.tsx)在永久删除确认时提示会话及其中的聊天记录将被删除且无法恢复，附件原文件会保留。目录 Fork 按服务已选上下文创建新根会话，未指定消息切点。它保留原继承关系和现有工作目录。测试用[管理面板](../src/native-sessions.tsx)按当前 selection 准入。

[会话侧栏布局](../electron/session-sidebar.ts)由 Main 在应用用户数据下按 Store 隔离。窄操作提交后原子写回最新布局，新建分区和会话归属同一写入。挂起或失败时 Renderer 留置已确认的目录。布局跟随本机应用数据和同一 Store，Profile 离线备份与跨 Store 恢复不携带此布局。真实根会话及其项目归属由公开目录负责。会话行尾的图钉与菜单共用布局写入及错误反馈。确认置顶后会话进入「置顶」，确认取消置顶后回到原分区或项目。[本机布局取舍](../../../.agents/notes/implemented/architecture/2026-12-08-desktop-session-sidebar-preferences.md) · [双窗协作验证](../test/isolated/native-electron.test.ts)。

分区标题的菜单走独立的 Native 布局操作。Main 按当前 Store 中保存的分区 ID 创建空分区、改名或移除，移除在同一次写入中清除关联会话的分区归属。批量已读从同一分区的已核实目录会话取最新已知终态，清除相应人工未读并提交一份布局。后来完成的轮次仍按新终态判定未读。[分区存储与 IPC 回归](../test/session-sidebar.test.ts)覆盖归属、置顶、未读和输入拒绝。[生产浏览器回归](../test/isolated/sidebar-actions-browser.test.ts)在深浅主题核对菜单、重名纠正、折叠状态与移除后的焦点。[macOS Electron 回归](../test/isolated/native-electron.test.ts)沿普通窗口菜单核对批量已读、会话回到项目以及原草稿保留。

[原生窗口工厂](../electron/main.ts)为同一配套 Service 创建独立 Root、Client、导航和局部读取代次。会话右键菜单已移除打开新窗口的入口，隔离的双窗回归通过现有 Native IPC 启动测试窗口。作用域和附着目标通过可信主进程校验。新增窗口关闭后注销所属观察和 UI 资源，原工作树准备及 Service 生命期由原 owner 持有。Main 对 Root、附属控件及陌生发送者使用各自的闭合 IPC 边界。Main 为当前 Store 统一分配会话操作观察号，各窗口只消费本窗观察。会话提交记录和原回执在同一 Main 内共享。待确认项按原命令查询，同一来源会话的后续变更在待确认期间受阻。会话管理热记录保留到 Main 退出。

[Markdown 读取](../electron/session-markdown.ts)按目标根会话的已验证范围分页读取公开对话。延迟正文、外置模型正文及继承回复核准确来源、长度、摘要和完整 EOF。剪贴板只在目标身份和读取水位核实后写入一次。目录 Fork、冷热长历史文本和出错时的剪贴板隔离由 [Native 会话操作](../test/native-sessions.test.ts)与 [Markdown 回归](../test/native-session-markdown.test.ts)覆盖。

2026-12-08，macOS arm64／Bun 1.4.4。生产 Chrome 158 深浅主题回归覆盖同级标题、创建分区取消和失败重试、已确认草稿重挂、置顶往返、未读切换，以及当时的键盘子菜单操作。原会话操作流程的两种主题回归也通过。实际 Electron 窗口核对两个物理窗口、会话独立选择、跨窗置顶、打开后清除未读、关闭副窗保留原草稿、原 sender 拒绝和所属 Service 自然退出。[真实 HTTP／SQLite 回归](../test/isolated/native-history-incremental-http.test.ts)核对非当前会话的分支、继承回复及 5,001 条历史和长正文的一次性 Markdown 写入，分支和复制没有增加模型调用。本轮使用隔离 Profile 和本机开发制品，Windows、Linux 和正式安装版未做实窗验收。

「从此处创建分支」使用同一条顶层会话路径，分支自身的新 Run 和经服务核实的继承最终回复都可作为切点。Main 从当前已观察历史取得切点，本地轮次核对 Run 终态及历史位置。公开 Fork 的源 ID、选择和消息 ID 始终来自用户当前操作的会话。新会话的根身份是自己的 Session ID，当前分支的运行、草稿和目录管理各自独立。原消息、附件和封存产出的历史读取仍沿已核实的出处。

侧栏与消息入口使用同一个 Service 运行状态判断。来源主会话或子会话存在活动 Run 时，同一错误回执提示等轮次结束。 [Store 边界](../../../packages/agent/src/storage/sqlite/context/README.md) · [菜单回归](../test/isolated/sidebar-actions-browser.test.ts)

2026-12-11，Windows Electron 44.3.0、配套 Service 与 SQLite 3.53.4，在 `56837ded8be1…` 的隔离安装中复测。含历史未知 Tool 的「客户端发送耗时分析」从指定回复及侧栏均返回 200，持久切点分别为 556 和 584。本机受控 Provider 挂起 Shell 分支的活动轮次时，两入口均收到 409 并显示同一提示。放行后再次从侧栏创建返回 200，SQLite 仅保存这次新分支。父会话已经结束且子 Agent 仍在运行的情形由 [SQLite 子轮回归](../../../packages/agent/test/isolated/context/store.test.ts)独立核对，子轮结束后仍运行的后台 Job 保持原状态。

消息 Fork 冻结输入区已确认生效的模型和思考档位，读取时从分支的持久设置恢复。所有 Fork 都在同一事务写入自描述历史，只封存全部消息都进入分支的完整轮次。Main 的[统计读者](../electron/tool-messages.ts)用分支选区核对继承回复的原请求。只有切点最终回复缺少结算值时，Core 才用封存的原请求和分支的固定切点重算。当前请求确认继承估算不可用后，输入区和摘要撤下旧数值，下一条可核实的回复恢复显示。分支累计用量使用独立会话身份。[配对冷读回归](../test/isolated/native-fork-history.test.ts)覆盖缺少结算值的分支与二级分支、原结算证据丢失及零写入读取。[上下文 DOM 回归](../test/isolated/native-context-usage-dom.test.tsx)核对等待期间、确认不可用以及后来恢复的显示。

[轨迹读者](../electron/trajectory.ts)展示固定切点内的完整轮次及原材料，子范围沿用封存游标上界。执行轨迹和离线包合并首页与各页的完整性。刷新时复用的前缀继续保存先前核实的缺口和材料状态。[Native 轨迹读取回归](../test/trajectory-bridge.test.ts)覆盖原始分页、缓存前缀复用和尾页追加。

同一 Store 和来源 Session 的会话写入共享待确认门禁。其他顶层会话可独立提交；原回执和查询始终核对原命令及切点，迟到回执只在发起操作的阅读范围仍有效时才打开目标分支。

创建和查询分支的消息操作保留「会话摘要」浮层。确认成功后，新分支可能先于目录更新进入选择流程。此时 Native 用当前 Store 的待选会话身份保留摘要栏，目标会话的读取确认后再显示具体内容。待选身份只用于展示。[Chrome 隔离回归](../test/prompt-send-browser-runner.fixture.ts)暂缓目标选择和目录更新，分别核对停靠栏与浮层在分支待确认、查询、目标加载和就绪时的显示与位置。

封存消息由 [Native transcript](../src/native-transcript.ts)按当前会话和已验证的来源 Store、Session、Run 归到原轮次的处理过程。共享 Conversation 允许展开这些历史过程，耗时与运行状态仍以原准入记录为准。模型正文、附件及相对文件链接继续走各自的已核实读取路径。

「从聊天中继续」分隔线从会话 View 读取直接来源和保存的切点，在继承的最后一组可见历史之后绘制。来源导航复用侧栏的会话切换，只打开当前 Store 目录中的同项目顶层会话。分隔线在继承消息、续聊占位与正式消息之间的位置由[深浅主题浏览器回归](../test/prompt-send-browser-runner.fixture.ts)覆盖，同一夹具核对重开、多级返回和来源删除。

服务证明 `originMessage.completedReply` 后，Native 通过同一最终回复投影显示复制和时间。长正文的复制取当前读取范围内核实的全文。切点内的中间正文仍按过程显示。

Windows Chrome 隔离回归在深浅两种窗口核对展开、收起和重开，PDF 卡片、PNG 缩略图、共享目录和相对路径均按原顺序显示，文件链接携带分支消息身份。[轮次 DOM 回归](../test/isolated/native-transcript-dom.test.tsx)另核再次分支与截断历史。[配对 Service](../../service/test/isolated/file-recovery-native.test.ts)验证两次分支后读取原图片，[SQLite 回归](../../../packages/agent/test/isolated/storage/session-execution-root.test.ts)验证分支沿用有效工作目录。

复制回归在深浅两种窗口核对最终回复复制原始 Markdown，以及再次分支和重开后操作仍可用。长正文回归覆盖全文读取前、读完和会话挂起三个阶段。Windows 隔离 Electron 与配套 Service 冷重开此前由本机登录的 `gpt-6-luna` 中档生成的二级分支，确认继承的最终回复显示复制按钮及时间，原图可解码，新增模型调用为零。[浏览器回归](../test/prompt-send-browser-runner.fixture.ts) · [轮次 DOM 回归](../test/isolated/native-transcript-dom.test.tsx)

2026-12-08，Windows 隔离 Electron 和真实 Service 中，从一条已保存的 Agent 回复按键创建分支。确认前原回复、后续消息和草稿仍在，确认后只打开一个含所选回复的新会话。返回原会话后仍显示后续消息和原草稿。实际分支回执的上界等于所选消息序号，新增模型调用为零。 [管理回归](../test/native-sessions.test.ts) · [消息分支浏览器夹具](../test/prompt-send-browser-runner.fixture.ts)

同日收紧入口后复验。Windows 真实窗口拒绝直接从用户消息发起分支，已完成轮次的最终回复仍可用键盘创建分支。深浅主题夹具核对用户气泡、中间回复和最终回复三个位置。

继续分支时，[Main 回归](../test/native-sessions.test.ts)覆盖原申请待确认期间从其他顶层会话创建分支，以及按原命令查回执。[Chrome 回归](../test/prompt-send-browser-runner.fixture.ts)检查深浅主题、按行禁用菜单、继承回复与分支新回复两种切点。Windows 隔离 Electron 用本机登录的 `gpt-6-luna` 中档在二级分支生成回复，模型重连后回复保存。再从该回复打开第三级分支，实际回执指向二级分支和准确序号，原会话消息数保持，新增模型调用为零，原图能解码，往返时两个会话各自显示自己的消息 ID。[SQLite 回归](../../../packages/agent/test/isolated/context/fork.test.ts)另核最初来源删除后仍可从存活分支继承的回复继续 Fork。

删除来源的 Windows 隔离实测通过侧栏提交删除并核实原会话退出目录。冷重开三级分支能打开继承的 PNG 原图。本机登录的 `gpt-6-luna` 中档的新请求归档中，唯一继承图像的 SHA-256 与原件一致，新回复保存于该分支。继承的最终回复和新生成的最终回复都可作为下一次切点，创建操作各自新增零次模型调用。新分支冷重开后也可再打开原图。[普通文件存储回归](../../../packages/agent/test/isolated/artifacts/input-files.test.ts)另核文本附件在两次分支及来源删除后，仍能解析并读回原始字节，下一次模型请求仍包含已绑定的文件引用。

同一 Windows 制品另用受管 `.txt` 附件核对桌面打开入口。当时可从原会话的新标签页打开附件。二级分支在来源删除前后均显示聊天附件卡片，新标签页均未列出该文件。冷重开后，按分支的已选历史直接核验仍可读取完整原文。当前从[消息附件卡片](../src/native-user-images.tsx)打开预览，由 [Main](../electron/caller/session.ts) 核实消息和附件引用属于当前会话。

改名和删除弹框首帧使用目录已显示的名称，等待后台核对时保持提交按钮禁用。标题、正文和按钮位置在同名核对前后保持稳定，用户已输入的名称继续保留。删除提交后由原按钮显示加载动画。Renderer 收到原提交或按原命令查询的已应用删除回执后，通过共用 Toast 显示「会话已删除」。该提示按连接代次和 Store 隔离，可随当前会话切换到新对话页。实际断线或核对失败时显示原因及可用的重试操作。

目录回执确证后，[Main](../electron/native-caller.ts)按准确 Session 更新目录并撤销在途旧目录读取。同一 Store 的删除通知和重新读取时确认的删除状态也进入这条删除处理路径。删除当前根会话时，Main 释放所属读取，并把已关闭的会话及项目身份交给 [renderer](../src/native.tsx)。正在查看该会话的窗口直接打开原项目的新对话页。查看其他会话时保留阅读位置和草稿。丢失回执时仍可从项目栏查询原命令。

[Main 回归](../test/native-caller.test.ts)覆盖删除通知先于旧读取返回、重新读取时确认删除，以及删除其他会话时保留当前选择。[侧栏 Chrome 夹具](../test/sidebar-actions-browser.fixture.ts)的 `--session-actions` 入口覆盖弹框、在途反馈、取消和原命令查询，并逐帧核对删除前的原会话、关闭后的新对话和窗口导航历史。[本机 Electron 回归](../test/isolated/native-sessions-electron.test.ts)模拟删除 HTTP 回执丢失，核对窗口先根据服务通知打开新对话，再查询原命令。

2026-11-13，Windows x64／Chrome 157，关闭诊断的隔离 renderer 在深浅主题下检查会话按钮默认隐藏、逐行悬停、浮层打开时保持和移出后关闭即隐藏。暂扣观察与写入回执、模拟断线恢复、取消删除、只查询原命令和当前会话退出均走同一页面。另有真实 HTTP／SQLite 回归核对原命令与删除收尾。此范围为本机开发验证，未运行安装版 Electron。

分叉明确显示扩展状态未复制。复制的消息保留服务封存的 `originMessage`；main 只从已读取、按当前视图封存的 Message 推导原 Session/Run，renderer 不能提交源身份作为权威。原正文仍用原 Execution 和原 Store 读取，保持原 BodyRef，不复制或重标 blob。删除确认只表示 `delete_requested`、`stopConfirmed:false`：目录隐藏之后，原 ID 的历史与执行事实仍由服务保留，窗口不会声称资源已经停止。rename 的 CAS 冲突保留原意图并要求重新读取、重新明确选择。

Native 有独立分页 Context reader，因此仅此宿主以 `readContextOnSelect:false` 禁用 portable controller 的重复 Context 预取；便携调用者默认仍读取。main 保留同一已选 Session 的成功视图用于刷新期间的阅读，临时 snapshot 不可用时明确只读，不把加载中当成用户切换。真正 scope/selection 改变仍清除旧视图。持久通知只提示重新读取：一个在途 view GET 加 dirty 标记合并积压通知，Client 仍消费全部事件 cursor；写前仍重新验证原实际 view，没有使用缓存批准操作。同 Session 成功 SSE 更新不会仅因 loading 清除已核实全文。

[管理 main 测试](../test/native-sessions.test.ts)、[原 scope 输出测试](../test/native-sessions-output.test.ts) 和 [实际 DOM 测试](../test/native-sessions-dom.test.tsx) 覆盖原身份、CAS、未知查询、重复与迟到视图；[刷新回归](../test/native-refresh.test.ts) 覆盖通知积压的单在途读取和加载期间撤除写资格。[真实隔离窗口](../test/isolated/native-sessions-electron.test.ts) 使用本机假兼容模型、临时 SQLite 与私有 Service 制品：原 Fork POST 提交后物理回应丢失，只查询原命令；分叉后读取 >17MiB 原作用域正文，在同 Fork 的管理读取、真实竞争 rename 和成功 rename/SSE 更新后仍显示完整尾部；冲突不重试，未知 delete 只查原 ID，Provider 始终一次，退出核实所属 PID 消失。该场景独立通过 18 条实际 Node 断言，仍属于 macOS 开发窗口资格，不代表正式旧入口切换、完整安装或 Linux/Windows。

该原会话窗口的初始权限准备现沿正式Panel核所显示范围并信任，再明确Full保存；默认Auto保持。原直接mode→refresh→trust在自动观察后被Main旧观察守卫拒绝，只有mode一次POST、trust零POST，尚未进入正文。生产观察／CAS／消费与跨选择拒绝保持，夹具不重试mutation；全部后续业务字节、22条assert语句及45／60／10／30秒原预算未改。修正后的原完整窗口1pass／3Bun expects／18.75s，各一次trust与mode、>17MiB完整正文及六个准确所属进程普通退出通过；原红及冻结输入、当前完整默认结论归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)。

真实子进程、Electron 与私有文件测试统一位于 [test/isolated](../test/isolated)；fixture 留在 `test/`，迁位后修正实际入口相对路径，原断言保留。未以 checker 例外替代进程隔离归属。

本次管理、刷新与迁位后的完整 Native/共享权限组合实测 24 文件、45 项、308 条 Bun 断言全通过（约 70 秒）；新管理窗口的 18 条 Node 断言、一次 Provider 和所属 PID 消失包括在其中。Desktop 类型、局部 Biome、文档结构与测试归属检查通过；未运行共享 dist 或全 workspace 构建。相同窗口的暂时加载仅保留只读观察，真实刷新失败仍清除可写事实；此区分适用于 Context 消费者。

原生手动压缩和重置由 [main 压缩意图控制器](../electron/compression.ts) 调用公开 Service API；[Context 面板](../src/native-context.tsx) 只提交当前 observation ID 与完整重点，不能提供 Store、selection 或旧 compression ID 作为权威。Main 写前独立读取会话状态，核对原 Store、根会话、空闲与 selection。Context 面板另外核对所观察的压缩点，重点按原 UTF-8 全文提交。输入框和面板发起的新手动压缩发送当前已选模型和思考档位，原申请保存同一选择。窗口保留最多 128 项原意图，同一 Store／会话的在途申请串行。再次明确发起相同手动压缩时先查原 Command。服务明确找不到结果待核对的原申请或报告原申请派发失败时，重新预检后沿用原 ID 和完整请求。普通查询及完成事件只读取原结果。原 Command 的 accepted/applied 与原 Run 的 completed/failed 分别展示。历史压缩原 Store/Session、覆盖序号、原 ModelExecution 与触发来源原样读取，没有重标 BodyRef。

[手动压缩准入](../src/native-compression-status.ts)允许原 Store、当前会话内已派发且没有停止请求的独立后台 Job 继续运行。仍由 Core 判断命令接纳、上下文选择与恢复条件。手动压缩允许已结束轮次的 `shell.read@1` 结果待核实记录保持原状。Main 核原会话、Store 和 Run，View 未带出较早 Run 时只读查询准确原轮次。Core 独立核对内置 Shell 的原轮次绑定和恢复边界。仍在执行的轮次、未结清的其他工具操作，以及重置／回退等原空闲门禁继续受各自校验。受理前明确拒绝未产生服务命令，显式再提交时重核条件。桌面显示 IPC 错误、拒绝回执或实际 Run 的具体原因，未映射的规范错误码沿用真实值。Main 收到原会话的持久拒绝事件后查准确原 Command，同一申请在输入框操作提示中显示一次，撤下未执行的临时压缩行。再次明确提交时，Main 核实已受理的原 Run。原 Run 已失败、取消或中断时，即使窗口的后台回执仍显示活跃，也按新申请重新校验和派发。原回执未知时沿用原申请核对。 [Core 压缩](../../../packages/agent/src/storage/sqlite/context/compression.README.md) · [Windows Native 与真实 Service 回归](../test/isolated/native-compression-historical-shell.test.ts)

[桌面输入快捷命令](../src/native.tsx)通过 `context.compressCurrent` 绑定当前窗口世代、会话和已核实的选择版本。[上下文统计](../src/native-context-usage.ts)按已核实的历史作用域保留本地估算与分项，切换模型时使用模型目录提供的窗口重新计算占用。[Main Context](../electron/context.ts)用一次轻量会话状态读取核验输入框发起的申请，必要时查询准确的历史 Run。Context 面板已打开的观察及历史分页仍可使用。输入框提交时，同一申请驱动消息行、侧栏旋转图标和操作位。轮次确认后原 Run 接手停止控件，匹配当前 Runtime 的压缩活动可以先于会话目录确认，缺少准确确认时停止不可用。草稿在提交时可编辑，受理后可排队。快捷命令由客户端消费，原请求可从 Context 查询。 [压缩意图与切换回归](../test/native-compression.test.ts)

Windows Chrome 的隔离 renderer 逐步核对了键盘和鼠标触发、延迟受理、目录落后时的侧栏和操作位交接、结果待核对、草稿及历史重开。各次触发只向所属会话发送压缩申请，执行状态接替时保留一条压缩记录。实际 Native Main／HTTP／SQLite 回归核对首次请求响应丢失，明确重复后沿用原 ID、一次摘要，以及完成事件自动更新原结果。 [桌面交互回归](../test/isolated/conversation-interactions-browser.test.ts)

2026-12-06 的 Windows x64 独立安装候选 `92d74e365963…` 从零参数前门打开预置三轮的隔离会话，以真实回车提交 `/compact`。按键阶段后约 0.5 秒的首个采样同时看到原位压缩行与侧栏旋转图标，约 2.4 秒观察到停止可用。摘要由本地受控模型只请求一次。保留摘要期间编辑的草稿，压缩行直接从一条进行态进入一条已发布结果。重开同一隔离 Profile 后读回完整草稿、同一 Run 和原压缩结果，持久消息与执行数量保持，未新增模型调用。首次退出确认 Main、Service 和前门结束，测试驱动清理剩余所属进程。冷重开后的退出由所属进程自然完成。此记录覆盖该 Windows 候选的手动压缩启动反馈、发布与冷重开。

进行中状态调整前，2026-12-06 在 Windows x64 以 Electron 44.3.0 构建未签名候选 `f2c3fc64059a…`，经 `release:install` 装到独立前缀，使用零参数 `kite-desktop.exe`、隔离 Profile 和本地 SSE 测试模型。预置三轮历史后，在实际窗口输入 `/co` 并点选 `/compact`，观察一条「压缩上下文中」，且输入框可继续编辑。模型返回后该行变为「已压缩上下文」，尚未发送的草稿原样保留。使用 `Ctrl+Q` 退出并从稳定入口冷重开，输入框读回完整草稿，展开原轮次后仅有一条「已压缩上下文」。前后原压缩记录和 Run ID 一致，三条用户消息和原历史保留，模型总请求为一次。两次前门均返回 0，首次退出后测试驱动触发了所属 Job 清理，第二次所属 Job 自然退出。本机进程与存储证据位于 `.cache/compact-installed/live-evidence.json`。验证范围为此安装候选的压缩、状态与冷重开。

调整前的同一 Windows 安装候选另测压缩期间的普通发送与引导。暂停本地模型的手动摘要时，通过输入框发送 M1、M2。两条队列项的「引导发送」均禁用，Core 未保存引导命令。此时模型只收到摘要请求，待摘要完成后按 M1、M2 的顺序各开启一个后继 Run。一次普通发送先显示投递占位，接管后只保留队列项，后继开始才保存原用户消息。

自动压缩由测试模型返回 `context_length_exceeded` 触发。在 A0 原 Run 的摘要进行中发送 A1 和 A2，再对 A2 点击「引导发送」。SQLite 核对 A1 保留为原 Run 的后继输入，A2 原队列申请转为 `steered_before_apply`，准确 `input.steer` 关联 A0 的 Run。释放摘要响应后，界面先显示「上下文压缩未发布」和原轮 A2，再显示重做后的「已压缩上下文」。原轮续跑的模型输入包含 A2 一次且没有 A1，原轮回复后 A1 才开启新 Run。最终 A1 和 A2 各有一条持久用户消息及准确归属。两次均经桌面普通界面操作，模型和存储证据位于 `.cache/compact-installed/concurrent-evidence.json` 和 `.cache/compact-installed/concurrent-auto-evidence.json`。本次自动路径覆盖模型上下文超限后的恢复。

引导按钮仍禁用的中间 Windows x64 安装候选 `905b68e017ca…` 通过隔离 Profile 和本地 SSE 模型复测。输入 `/co` 后按 Enter 执行手动压缩。自动压缩由模型窗口超限触发。暂停摘要时分别提交两条后继消息，核对队列接管、引导按钮禁用、原历史和草稿仍可读，消息区未出现压缩进度行或轮次进行中标题。释放后各显示一条「已压缩上下文」。手动压缩结算后依次处理 M1、M2，自动压缩的原轮先回复 A0，再依次处理 A1、A2。SQLite 与模型请求记录确认只有两次摘要请求，各次都已发布，自动压缩后的原轮模型输入仅收到 A0。`Ctrl+Q` 退出后从安装入口冷重开，两个会话均读回各自草稿，展开原轮各有一条完成记录。模型请求与持久事实见本机 `.cache/compact-installed/quiet-evidence.json`。

输入框提交手动压缩后即显示独立的压缩状态行，按原命令 ID 接入真实 Run 和持久结果，沿用同一行。该行使用共享 Shimmer 高亮活动文字。已发布结果按持久 Message 的原统计，以「压缩前 → 压缩后」的顺序显示本地 token 估算。悬停或使用屏幕阅读器可查看未缩写的数值。轻量 View 的自动优化结果是带有前后估算的系统行，消息 ID 与压缩展示 ID 同为 `optimization-` 加模型执行 ID。[正文投影](../src/native-transcript.ts)将其放到同序的模型回复前，保留回复、工具和复制资格。合并已保存消息和待交接的用户输入后，只保留最新用户输入之后的最后一条优化或压缩状态。原执行和历史仍保留。`NativeCaller` 传递原 `compressionProgress` 的 Run／Store／可用 Model Execution 身份，transcript 按准确调用去重；完成／失败／取消／未发布来自公共 Message 的原 SQL 压缩身份。模型成功或热进度消失不推导发布成功。 手动或自动压缩期间隐藏轮次的进行中标题。自动压缩的状态行在结果确认后显示。手动申请以同 Store／Session／Command 匹配快读发现的活动 Run，在压缩进度或完整命令尚未返回时也隐藏进行中标题。消息区只展示成功或失败两种结果。验证期间即使热进度先消失，活动轮次最后一条待发布的摘要仍等候确认。采用后按原调用身份显示成功，后继回复、下一次压缩或轮次结束确认未采用时显示失败。取消和中断同样归为失败。提交回执待核实时沿用原操作错误与查询入口，消息区不猜测结果。真实已发布、失败、取消和未发布结果仍可在执行记录中阅读。压缩摘要不显示为普通回答，`completeRunReplies` 也排除其最终与复制资格；普通无工具 Model 仅是候选，须实际 Run completed 才能显示最终回答。[真实 Core→HTTP→Client→Native 回归](../test/isolated/native-transcript-dom.test.tsx)在摘要后继续工具及 Run 最终提交屏障验证这些边界，另保冷历史和新版分页 Tool 标签；该证据是本机固定模型／DOM，Electron 和安装版窗口保各自验证范围。

2026-12-06，Windows x64 隔离安装候选 `82ad01c06edf…` 使用真实本机登录的 `gpt-6-luna`、思考程度中，持有自动摘要响应时终止所属 Main 和 Service。用原模型配置重开同一 Profile 后，原 Run 只派发一个业务请求并显示一条最终回复。旧摘要结算为中断，未产生新压缩点或压缩条目，原用户消息仅一条。阶段观察覆盖摘要期间、冷启动后的业务请求和最终回复。草稿控件及桌面私有库里的草稿内容和修订号均复核一致。原任务完成后再次冷开，回复、草稿和压缩执行记录一致，没有新增模型调用。Core 冷恢复边界见 [Run 恢复协议](../../../packages/agent/src/storage/sqlite/run-resume.README.md)。

View 补入压缩状态时，仅对新增压缩事实按其物理序号定位；已有完整历史保持自己的投影顺序，不能再次全量按物理序号排序。旧已验证输入替代消息仍在原输入位置，原 identity／seq／附件不改写。压缩定位回归核原序、插入、终态更新和重复 View 去重；原 Native 新会话整例另保热接管与冷挂载的先输入后回复顺序。

Native 的 [消息投影](../src/native-presentation.ts)将准确 `firstOutput: reasoning`、未完成且当前无正文的 Message 映射为隐藏的 thinking 标记，只驱动顶部状态。长思考还要求原 `outputBody.contentBytes` 为零；缺少首频道时不依据字节数推断思考。非空正文、空白正文或完整正文计数大于零立即保留 assistant；不支持的格式／读取仍保原提示，压缩状态优先。`firstOutput` 是首频道，不能作为永久隐藏回复的状态。共享 Conversation 在宿主 renderer 之前排除思考和结构标记，并保留准确轮次状态位置，不生成空的过程展开入口。[Native DOM](../test/isolated/native-reasoning-dom.test.tsx)覆盖内联／Artifact／缺少首频道及正文切换；[普通 Electron](../test/isolated/native-reasoning-render-electron.test.ts)沿实际本机 Compatible SSE、Service、Core、SQLite 和 Native 窗口，经过带正文与纯工具调用的三次 Model，产生短思考、超过内联预算的长思考、正式阶段说明、同批及后续共三次真实文件读取及最终正文；测试持有真实 Tool Execution 元数据 GET 的响应，消息和模型继续推进；MutationObserver 和逐帧观察核对元数据未到及就绪后均无自动原结果 JSON、私有思考不进入消息 DOM、活动聚合默认收起且不随随后模型输出展开、终态交接不绘制已关闭的旧过程、手动折叠仍有动画。最终资格仍等待原 Run 完成，会话往返与页面重新打开只读原历史。该窗口使用普通关闭诊断的构建，不调用远程模型，不代证其他平台或全部 Provider 行为。

“查询原压缩命令与执行”先读取保存意图的原 Command。有 Run receipt 时保留实际 View 的 Store／Session／root 准入，再沿公共 `getRun` 读取准确原 Run，并核 Run ID、originStoreId、sessionId、originCommandId。原 Run 离开 View 的近期 200 条终态范围后仍能核实。读取或身份校验失败保留已确认的 submission，并另报本次查询失败。accepted 与实际 Run 状态分别展示，查询只读。Windows 上的长历史回归通过 IPC 解码、NativeCaller、实际 HTTP／SQLite 和固定模型提交快捷压缩。在 201 个后续 Run 后，通过 Context 按钮只读核实原 Command、Run、Model 和历史。Electron 安装版保留独立验证范围。 [Main 意图回归](../test/native-compression.test.ts) · [长历史回归](../test/isolated/native-compression-history.test.tsx)

同 Session 的压缩原输入快捷入口区分当前 Store 准入和原压缩出处；A→B 恢复后仍把准确原 `modelExecutionId` 交给实际 [NativeDesktop](../src/native.tsx) 父回调与共享 ModelInputs，不要求原 Store 等于当前 Store。同 Session 限制保留，跨 Session 封存压缩卡不借当前 Inspector 读取源会话。确认敏感读取后，[Native port](../src/native-model-input.ts) 与 [Main reader](../electron/model-output-reads.ts) 绑定当前 B／generation／viewSelection／Session／Execution；Core 独立核原 Execution／Run／Command／root-work 和主体，完整 EOF／bytes／SHA 后才显示保存请求和原元数据。关闭清正文，切换只释放所属读取，不改变压缩／重置写入门禁。

[真实恢复整例](../test/isolated/native-restored-compression-input.test.tsx)使用实际压缩、公开 backup/restore、两次全新 Service／Client／Caller 与完整 NativeDesktop DOM，核真实父回调、确认前零正文读取、完整原 request／metadata／当前 cursor／多块 IPC、Close 和迟到 Main open 回复的 Session 取消。原压缩／Execution／Run／Command 保持，恢复后全 GET／Model0；[同 Session DOM 回归](../test/native-context-dom.test.tsx)另保跨 Session 不显示入口。最终五个唯一原完整作业28文件105pass／1027Bun断言，原压缩窗口另41Node断言和两个所属 PID 退出；准确红绿与冻结输入见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-native-压缩原输入入口)。新 DOM 整例没有 Node 私有 UI 数据库，实际草稿不可用告警明确确认；布局替身不证明新的 preload／Electron／installed 恢复窗口。已有原压缩、Model 输入窗口分别复验其原范围，完整 P5／P6 与阶段退出仍未闭合。

[Native 输入选择](../src/native-input.ts) 使用点击时已核实的 active Command 和 Run：手动压缩或重置期间普通文本封存原 afterRunId/contextSelectionId 为 follow-up，普通活动工作同样封存为 follow-up，只有队列条目旁的显式引导才封存 targetRunId 为 steer；空闲才创建新轮次。Native 显式启用 portable controller 的 active Command 读取，其他 portable 宿主默认行为不变。持久通知刷新每个 Promise 只执行一次实际 GET；dirty 的后继读取在下一事件循环启动，明确用户请求只等待已捕获的读取，再做自身核对，不等待全部通知或 Model 完成。Context 读取沿用此前成功选择的原 Workspace。

[压缩范围测试](../test/native-compression.test.ts)、[输入选择测试](../test/native-input.test.ts)、[真实窗口](../test/isolated/native-compression-electron.test.ts)与[实际活动 Model 刷新 barrier](../test/isolated/native-refresh-active.test.ts)核对完整重点、真实摘要与经公开校验的下一持久 ModelInput、旧可见历史、物理回执丢失只查原命令、unsafe reset 保留原点、无点 reset 和冷启动只读零额外 Provider、维护输入原 follow-up 以及不受后继 GET 阻塞的准确 steer。窗口含 33 条 Node 断言并核实两次原 Service PID 已退出；Provider 仅为自有本机固定兼容 SDK，不涉及远端服务。

压缩与通知刷新最终完整 Native/共享权限组合实测 28 文件、51 项、348 条 Bun 断言全通过（约 75 秒）；随后新增确定性授权目录 GET/dirty 后继 barrier 的刷新文件复验为 2 项、7 条断言。新压缩窗口另有 33 条实际 Node 断言、四次自有兼容 SDK 调用及两次所属 PID 清理；原管理窗口 18 条 Node 断言和其他已有窗口证据仍保留。Desktop 类型、portable build、15 个本切片归属代码文件 Biome、文档结构和测试归属检查通过；未运行共享 dist 或全 workspace 构建。这是 macOS 私有开发制品资格，不代表正式旧入口切换、完整安装、Linux/Windows 或付费 Provider 验收。

切换会话时，[renderer](../src/native.tsx)立即撤销旧操作资格，正文按目标身份恢复命中的 KeepAlive 项及阅读状态，未命中则沿原完整历史、轮次归属与工具加载边界显示加载状态；输入区按上文统一渲染帧准备后接管。新数据未就绪时保留缓存显示并禁用旧动作；普通同会话校准仍保留本地展开。`conversationCache` 的 scope 固定 generation／Store；子详情还绑定已核实的准确 carrier／child Session，不能因稳定 Session 相同而复用另一轮的读取范围或操作。history epoch 与已确认目录移除使非当前项失效，新增会话保留其他近期项；容量、体积和节点预算由 [UI owner](../../../packages/ui/README.md)维护。停用树脱离可见文档且 effect 释放，不增加后台订阅，不以缓存恢复写资格。[Native model adapter](../src/native-model-output-message.tsx)显式传递当前读取 gate，模型正文按实际内容身份保留，不再把每次 viewSelection 当作 DOM 身份；原 lease 仍在停用时关闭。Native 的完整回复复制文案以 generation／Store／Session 与原正文身份保存为展示，adapter 将暂停产生的通知撤回与实际关闭区分，entry 回收时清理；复制按钮仍由当前读取 gate 和缓存事件门禁保护，保留文案不恢复读取或提交资格。文件链接保留原节点，由当前 gate 与原 messageFile.open 范围核验决定是否操作。[Native DOM 回归](../test/isolated/native-history-presentation-dom.test.tsx)核 held selection 期间正文节点与展开状态保持、旧选中高亮退出、发送禁用，以及返回后的恢复标记和手动开合。

2026-10-19 KeepAlive 验证：Windows x64／Bun 1.4.3，`f734245a` 加主工作区快照及本补丁，使用 `bun test --parallel=1 --max-concurrency=1` 与准确 `./` 文件路径运行相关14个完整文件，105项／2815断言通过；UI／Desktop typecheck、定向Biome、文档结构／本任务影响映射、统一边界和测试归属检查通过。新增[缓存测试](../../../packages/ui/test/isolated/desktop-conversation-cache.test.tsx)含条数、DOM体积、节点预算与100轮 effect 清理，原[全文测试](../../../packages/ui/test/model-output.test.tsx)包含旧 lease abort、late 隔离与原全文节点恢复。Chrome155 的隔离夹具以显式 production JSX 分别构建 Root UI 与 Desktop UI，沿实际 SessionPage、Native model adapter 和 Native CSS，在亮暗主题中各核100次往返、恢复后12帧：原正文／表格节点不变，正文内部 childList 新增／替换为0，只连接1棵消息树，纵向230px／宽表格横向110px保持；固定正文 port 只读取1次、旧 signal 取消1次，校准中不发布当前复制正文，页面错误0。该夹具只证明显示与 reader adapter，不代替完整 Service／IPC、Electron 安装版、多平台或全量默认测试。

本轮组件闪动回归由[专用浏览器夹具](../test/conversation-cache-browser-runner.fixture.ts)执行：在已安装 Chrome 的环境运行 `bun apps/desktop/test/conversation-cache-browser-runner.fixture.ts`，夹具独立构建实际 Native CSS、Conversation、图片与全文 adapter，固定模拟图片／正文 port，不加载真实会话或 Service。它逐帧核图片解码、用户与完整回复复制按钮／文件链接的原节点、未悬停复制透明度、悬停文字颜色、复制反馈、只读点击门禁，以及100次切换后单一连接树、一次图片读取与正常过渡恢复。该入口只在显式测试制品中存在，不由环境名、URL 或普通 dev／prod 参数开启。

完整 Native 壳层另由[页面回归](../test/isolated/native-session-shell-dom.test.tsx)和[全页浏览器夹具](../test/session-shell-browser-runner.fixture.ts)覆盖：`bun apps/desktop/test/session-shell-browser-runner.fixture.ts` 使用实际 NativeDesktop、Composer、模型选择和环境 hook，固定模拟 Main 端口并关闭测试诊断，不接真实 Service 或用户数据。它在浅／深主题逐帧核首次冷会话的长模型名、准备期间的 Main state 通知、会话确认、历史及模型校准、同会话重读、空草稿的发送／停止、原控件 DOM／透明度／位置／悬停、菜单与 Full 确认失效、禁用零业务写入及连续切换。冷首帧与暖缓存分别建立身份基线：首次读取尚无用量样本时不伪造缓存率徽标；模型按钮则跨两种场景保持原节点，首帧模型文字和宽度必须与同帧页面标题对应。正文资源夹具与全页壳层夹具分别证明各自断言，不以其中一个代替完整安装窗口或真实 IPC。

2026-10-19 Windows x64／Bun 1.4.3／Chrome 155，基于 `f734245a` 加本轮工作区改动，上述两个浏览器命令在合并后的实际样式上通过：完整页面浅／深主题共144帧等待采样、200次连续切换，另核五类控件的悬停颜色；正文夹具另核图片、复制和链接的原节点与单一连接树。正文缓存、编辑器、Native 导航、权限、图片、读取归属及环境停止的18个相关整文件共125项／3058断言通过，Desktop／UI typecheck、定向 Biome、文档、边界和测试归属检查通过。Chrome 保持沙箱开启；Windows 受限进程中的 crashpad 启动失败后，在允许启动浏览器的本机进程环境完成复验。原嵌套 `@keyframes` 编译提示及既有 ToolActivity 测试 key 提示保留；此证据仍不代完整 Electron 安装窗口、真实 Main IPC、其他平台或全量默认测试。

2026-10-19 组件恢复修复验证：Windows x64／Bun 1.4.3，`f734245a` 加既有工作区快照和本轮合并改动，准确 `./` 路径运行15个完整回归文件，111项／2869断言通过；合回后的 UI／Desktop typecheck、17个本任务代码／测试文件的 Biome、文档结构／本任务影响映射、统一边界和测试归属检查通过。上面的专用浏览器命令在 Chrome155 的亮暗主题各采样缓存校准与完成后24帧，并各切换100次：图片24帧均为原已解码节点，用户／完整回复复制按钮、文件链接与轮次控件保持原节点；未悬停复制透明度一直为0，轮次透明度一直为1，悬停文字颜色保持，复制反馈不重置，校准点击零复制／文件操作。每种主题图片读取和URL创建各1次，期间未撤销，当前文件链接可正常操作，普通过渡在恢复后回到120ms，只连接1棵阅读树，页面错误为0。资源预算、真正移除、窗口隐藏、复制展示回收和迟到隔离由隔离DOM回归补充；仍未验证完整 Service／IPC、Electron安装包、其他平台或全量默认套件。

此前闪动修复的局部证据：2026-10-19 Windows x64／Bun 1.4.3，基于 `f734245a` 加当前工作区快照及本轮改动，相关七个完整文件46项／1438断言与 UI／Desktop typecheck 通过；新增两处 Native 断言在修复前失败。Chrome 155 隔离页面沿真实 SessionPage 和 Native CSS，在亮暗主题中各采样恢复后12帧，手动阅读位置230px及展开内容高度保持，轮次与工具恢复动画均为none，默认展开活动轮次同样保持；后续手动轮次／嵌套工具仍使用原展开动画，页面错误为0。未运行完整 Electron 安装版、多平台或全量默认测试。

原生历史由 [NativeHistory](../src/native-history.ts)在首次选择、冷重开、观察 epoch 变化或变更游标失效时分页建立完整基线。读取固定 Store、Session、选择代次与 highWaterSeq，EOF 精确替换阅读快照，包含移除记录。校准期间保留已发布正文，完整扫描失败仅合入合法前缀并撤销操作资格。完整会话时间线与当前 Model context 分开，rewind 不隐藏原消息，活动历史不设累计条数或字节截断。

同一窗口切回会话或关闭设置时，Renderer 可以用已发布的完整快照申请接续。只有 [Main](../electron/message-history-resume.ts) 持有相同 generation、Store、工作区、Session、epoch 和正文格式的完整读数，且已核实新选择和新 View 游标，才从持久变更恢复。Main 同步重建原消息读取所需的身份，Renderer 按 ID 合入更新和移除，保留未变对象。Main 最多保留 12 项、估算合计 16 MiB、单项 4 MiB，增量请求和响应都有预算。任一方缺少完整依据、变更过密或超预算时回到原分页读取。设置覆盖期间只保留新正文通知的目标游标，返回后追至最新覆盖范围。任务执行、回执和权限核实继续由原 owner 负责。[真实 HTTP 回归](../test/isolated/native-history-incremental-http.test.ts)

Service声明`message_changes`时，同一连续scope随后调用[Client](../../../packages/client/README.md#消息历史增量)读取持久变更。`historyCursor`只来自同View的`snapshotCursor`；正文SSE只提供可能领先View的`historyTargetCursor`唤醒，不能作为基线或ACK。增量首页面从Store取得序号上界，后页固定该上界；同一`seq`的正文追加、旧输入替换标记、压缩和子结果等依赖投影均按原消息ID合并。每个最多200事件的批次完成全部候选页面后才原子发布及推进变更游标，失败不提交半批；未变化对象保原引用，普通增量不进入history loading，也不增加发送前全量重读。当前服务未提供窗口能力时使用完整分页读取。Main保留每页预算、准入和late隔离，纯正文事件不再触发View GET；Run、执行与权限元数据继续独立刷新，外来名称及历史回收事件可唤起关联正文。实际失败撤销准入；replay失效则刷新View和epoch，重新完整校准。取舍见[持久历史游标](../../../.agents/notes/implemented/architecture/2026-10-24-native-history-change-cursor.md)。

[inactive cache](../src/native-history-cache.ts)仅保存非当前数据，最多12项、64MiB保守载荷估算、单项16MiB；命中通过 take 转交活动视图，离开时重新入队，空历史可缓存，超预算历史仍可完整阅读但离开后不保留。generation 改变清空旧正文与缓存；history epoch 改变仍清非当前缓存，同一 generation／Store／Session 已发布的活动正文保留为只读阅读，刚由 preview 取出的旧非当前快照不能跨 epoch 冒充活动正文。跨 epoch 的 scope 从零完整校准，只有新 EOF 才恢复完整读取资格；取舍归[历史 reset 阅读决定](../../../.agents/notes/implemented/bug-fix/2026-10-16-native-history-reset-reading.md)。确认空间移除时淘汰所属 Store 的缓存与活动正文，卸载清全部引用。`close()`只取消读取并撤销该次校准标记，随后同一阅读选择可完整恢复校准。固定水位相同不代表正文未变：有连续变更游标时读取增量，缺少能力或基线失效时仍完整校准；缓存和消息序号都不授予写入资格。[缓存回归](../test/native-history-cache.test.ts)核100会话轮转与字节预算，[历史回归](../test/native-history.test.ts)核暂停恢复、EOF替换、失败前缀与迟到隔离；[主子导航 DOM](../test/isolated/native-session-navigation-dom.test.tsx)核活动子页、父读取暂停、草稿和监听释放。

[Main](../electron/native-caller.ts) 每页仍执行 4MiB IPC 预算及公开回应校验，过大时只在原游标和高水位缩小 GET 页；已通过校验的页大小仅在同一 generation／selection／Session／Store／highWater／readId 内单调保留，后页仍重新读取和校验全部正文。范围变化、取消、关闭或新读取重置该限制；单项目无法传输时明确未完成。切换只关闭自己的读取，迟到旧页不能进入新会话，也不取消业务执行。取舍与既有观察刷新共同归[完整正文刷新决定](../../../.agents/notes/implemented/bug-fix/2026-10-08-native-observation-output-refresh.md)。

观察流缺口使旧操作事实失效。main 在原 Store 先读取全局目录基线，再重读目录、当前 view 与完整历史，随后用公开 `startAfter` 重开观察；该起点不成为已应用游标。经公开 Client 校验的 `onReady` 仅确认观察就绪，历史完成与当前事实共同恢复操作资格，不要求产生额外业务事件。历史暂时 loading 保留只读 Context/授权事实；实际失败才清除相应事实。

历史校准的 loading／complete 继续撤销／恢复消息文件入口；共享 [MessageContent](../../../packages/ui/src/desktop/MessageContent.tsx)现通过私有 Context 只更新链接能力，未变化的完整正文不重新解析 Markdown。Main的当前scope／消息／路径准入、完整基线的固定高水位与EOF及业务发送门禁保持；普通增量不再逐次撤销基线完成资格。原 Markdown 与相邻完整 reader／transcript 文件保所有断言；原 75秒 driver／90秒整例的真实 Native 窗口核5051条及超过8MiB全文、失败保正文与禁写、迟到切换、两次物理SSE缺口、live rename、Provider0和所属Service自然退出。当前准确范围与默认集成结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)；不跳过 metadata 原seq更新，也不据局部窗口关闭资源、平台或阶段门禁。

[历史 reader](../test/native-history.test.ts)、[main 原游标缩页](../test/native-caller.test.ts)、[ready-only 恢复](../test/native-refresh.test.ts)首次组合为 13 项、81 条断言；[实际长历史窗口](../test/isolated/native-history-electron.test.ts)读取 5001 条显式隔离库历史记录和额外超过 8MiB 的多消息正文，验证完整尾部、失败保正文与禁用发送、重新读取及迟到切换，Model 调用为零，首次另有 13 条 Node 断言与所属 PID 清理。记录通过 fixture 直接存入隔离库，未伪造 5001 次 Provider 执行。原 Context 窗口复验保留全部 15 条 Node 断言；压缩窗口在真实可操作门禁就绪后继续键盘 Enter，保留全部 33 条 Node 断言与四次兼容 SDK 调用，两个所属 Service PID 已停止。这些证据仍是 macOS 开发窗口切片。

2026-10-09 的原完整默认暴露完成轮次默认折叠后旧 driver 未展开的断言错误；driver 现沿真实“展开本轮处理过程”入口继续原计数与正文断言，原页面、driver、整例期限保持。随后原重载期限仍实际失败；当前 reader 完整文件 4 项／22 条断言核快照保留、失败前缀及切换缓存，Main 完整文件 14 项／146 条断言核固定高水位读至 EOF、后页复用已验证大小和新读取重置。独立审查核并发学习值只缩小、旧读取不能回写。真实历史窗口与完整默认的准确状态归[普通制品收束进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通制品图标依赖收束)，局部通过不代证窗口重载或阶段退出。

2026-10-02 的 macOS 组合验证覆盖当时的 34 个文件，包含长历史、草稿、上下文、权限和窗口退出。历史加载期间需要保留已核实的只读上下文，键盘测试要等待原按钮可以操作。该记录不代表当前整套测试或跨平台结果。

[固定模型夹具](../test/native-fixed-model.fixture.ts)为下面三种测试服务提供只读目录和与每轮对应的配置快照，核对 Store 与工作区，接收普通输入框附带的扩展输入。配置变更一律拒绝。驱动通过真实模型选择器发送，成功回复包含正文，避免误入空回复重试。

- [上下文服务](../test/native-context-service.fixture.ts)和[窗口](../test/native-context-electron.fixture.ts)验证空闲时回退、执行中纳入原结果，以及下一次模型请求读取的准确来源。核对 4 次模型请求、1 次任务效果及刷新零重放。
- [持久答复服务](../test/answer-journal-child.fixture.ts)和[窗口](../test/answer-journal-electron.fixture.ts)核对发送前已持久化的全文、身份与摘要。回执丢失后跨两个主进程只查询原命令，效果只发生一次。

- [审批分页服务](../test/interaction-pages-child.fixture.ts)和[窗口](../test/interaction-pages-electron.fixture.ts)核对每页 20 张卡片、换页替换、关闭或切换时撤销旧读取。后页答复回执丢失后只查原申请，40 个原任务各产生一次效果，取消次数为零。

## Native 提供商与模型设置

[配置窗口回归](../test/isolated/native-model-settings-electron.test.ts)使用隔离用户目录启动 macOS Electron 和配套 Service。窗口在模型 A 流式响应期间经 Native 设置接口保存模型 B 的上下文长度，丢失保存响应后只查询原回执。外部编辑使旧版本保存失败，重新打开设置后可继续操作。会话在输入区明确切换至 B 后，下一轮请求使用 B。再从实际表单修改提供商地址，核对后续请求路径和冷启动后的地址、模型开关及会话选择。

[原生交互驱动](../test/native-model-settings-electron.fixture.ts)在插件页添加全局 stdio 服务。停用只改变主文件的 `agent.mcp`，服务定义原文保持不变，下一轮来源查询为空。重新启用并退出后，新进程读取相同的两个文件，查看设置不启动服务。冷启动后首轮通过名称检索、连接并执行受控工具，分别核对模型收到的结果和服务端的唯一调用记录。测试使用本机回环模型和隔离的 stdio 进程，不涉及远端账号、OAuth 或发布制品资格。

列表与设置读取失败由所属内容区展示。插件目录的读取状态由应用、技能和 MCP 各自呈现，目录不可用时保留其他来源的内容。无对应内容区的设置操作错误通过共享 `useErrorFeedback` 的可选 callback 交给应用唯一宿主，不新增 Service 事件或改变配置权限。提供商不再以 Toast 显示正常 pending 或只读状态；未知更改的原 ID 查询独立于 Toast 生命周期。模型目录 RPC 失败在对应的查询按钮旁提示，必填与格式错误保留字段关联。提供商读取与模型 queue 按失败 episode 去重，开始 loading 不重置；取得有效事实或用户明确新尝试后可再次报告，已退出作用域的迟到错误不通知。异步请求捕获发起时的提示来源，不借最新 callback 把旧错误转到新页面；仅 callback 身份变化不触发重读／重写或重置故障 episode。模型原提交由 lookup、watcher 或 state 核实失败时均按原 command 去重，冷读已失败历史不重播提示。已保存后的刷新失败明确保持“已保存”，不恢复旧写资格、不重发 mutation。独立组件没有反馈宿主时保留原错误回落，生产 context 下不叠加第二 Toast。

2026-11-16，macOS arm64／Bun1.4.4，设置错误反馈首批基于 `cfec89f55`：提供商／模型／统一页与 Main 配置4文件190项／2484断言通过，Skills／Trace DOM及 Skills Main4文件60项／654断言通过；Desktop1625文件与UI737文件类型、定向Biome、文档／影响、边界和测试归属检查通过。覆盖轮询去重、明确新尝试、字段与RPC分离、旧scope迟到、冷unknown查询和新确认失败，不重放原写入。验证为受控DOM／Main，未启动真实Electron窗口、远端模型或用户Profile，不代表其余MCP／定时任务错误已迁入。具体体验上，目录查询失败会告诉用户可重试或手填模型 ID；读取与保存错误不把技术码／堆栈叠到设置正文，Toast 关闭不清草稿或解除未知提交保护。Skills 条目异常、模型配置状态及 Trace 投递／死信属于业务事实，仍留在原记录，不另发重复 Toast。

模型页不再挂载已确认提交的历史区，不展示 Store、模型 route、commandId 或 phase 的原提交摘要。读取失败在模型设置区显示，无对应内容区的操作失败通过应用统一错误 Toast 反馈；只有结果未知的更改在设置页保留简短说明和“查看结果”，按钮仍查询原 commandId，不重发保存。独立模型队列正常保存期间模型开关保持可用；实际失败、未知结果及只读仍沿原保护处理。

[模型面板](../src/native-model-settings.tsx)与 [Main 配置观察](../electron/configuration.ts)通过公共 getModelSettings 固定读取 user scope，不传 Workspace 或路径。唯一生产源为 ~/.kite-code/kite-code.jsonc，现有 `providers` 和每个模型的 `enabled` 由 [Service 用户源](../../service/src/user-configuration.ts)适配；Profile 和项目不提供模型覆盖。空闲挂载、关闭重开和会话/宿主 generation 改变时自动读取；同作用域尚有保存队列时重开复用原 controller，观察通知或提交状态重绘不制造读取循环。模型自动重读及异常重试只 GET 本地配置，不发现远端模型或读取凭据。提供商设置的显式本地读取同时显示按连接去重的本机凭据可读状态，超过读取期限则保持未核验；它不验证远端认证，也不阻塞客户端启动。统一页不提供手动重读本地配置的按钮。详情页“更新模型列表”用于显式发现目录。后台读取错误经统一 Toast 反馈，配置状态与原提交查询保持可见；临时异常按250／1000／3000／10000ms退避重新GET，后续封顶10秒；取得有效事实后自动恢复。当前Store的unknown（含冷journal行）在页面活动时自动原ID GET，模型已接受热提交的未知结算可在关闭设置后继续，提供商页的读取与核对重试在关闭时停止、重开后继续核对原记录；不重发POST、secret或发现请求。2026-10-25移除异常按钮后，模型／提供商与统一页DOM100项／1423断言、Desktop类型和定向Biome通过；宽窄深浅四组合浏览器共12536次采样／2150帧，无页面错误。已观察明确失败和续读冲突时按钮与占位均缺席，关闭重开仅GET恢复，未新增保存或重发旧尾部；未知结果仍查询原ID。浏览器证据范围沿用匿名Main／生产UI夹具。

[统一设置页](../src/native-provider-model-settings.tsx)组合[连接面板](../src/native-provider-settings.tsx)与[模型状态](../src/native-model-settings.tsx)。[提供商目录](../src/native-provider-directory.tsx)在一个页面按已配置优先的顺序显示连接卡片和可用模板。[提供商图标](../src/native-provider-mark.tsx)随客户端打包。提供商目录和详情按连接类型、地址或预设选择图标。对话和定时任务的模型目录只提供显示名，分组按已知提供商、预设及其本地化名称匹配相同图标，未匹配时使用通用图标。图标只影响展示，不增加设置读取。连接按 `connection.modelIds` 精确匹配、去重，未归属条目留在“其他模型”。同名、同地址不能替代 ID。只读的本机连接仍可管理模型偏好。开关乐观更新，明确失败恢复原值并撤销写资格；成功刷新原观察并通知输入区。任意模型均可禁用和重新启用，也允许全部关闭。以下旧版验证中的默认 ID 仅为历史证据。2026-10-25，本轮Desktop Main／模型DOM／Picker／统一页四文件121项／1460断言通过；Service模型管理／后继证明／提供商三文件35项／626断言通过。Desktop与Service类型、定向Biome、文档、边界和测试归属检查通过。生产UI／真实Main匿名浏览器夹具宽窄深浅四组合共15387次采样／2707帧，无页面错误；每组合真实关闭并重启默认B，两个独立POST严格使用fresh read-set及postReadSet，默认ID始终为B，行节点与焦点／滚动保持。每组合Model最终12POST（含setup）、Provider1POST、原IDlookup1次，未重放旧意图。活动默认A在禁用后仍同Run连续调用A并完成、零取消，以及全禁／重新启用／新运行拒绝与不回退由[Service回归](../../service/test/isolated/configuration-management.test.ts)单独证明；匿名浏览器不代证实际模型执行或安装版资格。读取和编辑均不发送任务或重建 Session，返回应用保留原输入实例和草稿。

已应用的模型或提供商保存按 Store／generation／command ID 使主窗口的模型目录失效，来自设置页的确定回执和 Main watcher 共用同一去重记录；即使设置页关闭、保存回复丢失或重读失败，随后确认的原操作也会更新输入区。旧读取响应、其他 Store 与失败回执不覆盖当前目录。更新模型列表成功提示与新增连接详情导航等待连接和模型两侧读取结算；已保存后的读取失败保留原保存事实和刷新错误，暂未取得的模型行显示读取中或暂不可用，不误报空目录。未配置的关闭模型不可启用，已有开启的无效模型仍可关闭；新会话不会自动替用户选择模型，旧会话保留原协议族边界。见[目录接管 DOM](../test/isolated/native-provider-catalogue-sync-dom.test.tsx)与[迟到回执和选择器 DOM](../test/isolated/native-model-catalogue-revision-dom.test.tsx)。

[已接入的提供商详情](../src/native-connection-models.tsx)隐藏分类导航，依次显示提供商、可编辑连接表单、[共用模型列表](../src/native-provider-model-list.tsx)和固定操作栏。目录和列表复用[搜索筛选浮层](../src/native-model-search.tsx)。模型标题旁的计数可快捷筛选已启用模型，筛选时原位显示条件和匹配数，清除后保留新增行。搜索、查看和菜单切换不会写配置。连接表单、选择框、开关、浮层、按钮组与操作栏沿用公共组件。搜索、刷新、添加共用 ButtonGroup 和同尺寸的图标按钮。新增行和已有模型在开关右侧复用[移除按钮](../src/native-model-remove-button.tsx)，未保存的新增行直接移除，已有模型通过菜单确认后暂存移除意图。

[连接草稿](../src/native-connection-draft.ts)把可编辑连接的现有模型 ID、别名、启停、上下文和思考档位暂存在本地。新增行与已有行共用[别名输入框](../src/native-model-alias.tsx)，列顺序为模型 ID、别名、上下文长度、启用和移除。选择器优先显示别名，仍按原 ID 提交。草稿保存在客户端，按准确模型 ID 和连接 ID 投影。还原到原值后去掉对应差异。取消恢复原表单与模型。提供商页右上角关闭直接丢弃未提交的草稿，仍等待正在执行的写入结束。返回、Esc 与分类切换保留放弃确认。编辑模型 ID 时以原路由定位，保存时用 newName 提交新值，Main 拒绝修改本机定时任务和未结束运行引用的 ID。保存通过一个 Provider upsert 提交，字段包含 modelChanges、effortChoices、initialModelSettings 和 removeModelNames 中有变动的部分。无可编辑表单的条目保留独立模型队列。草稿绑定原观察，冲突或结果未知时不复用新观察自动提交。见[混合草稿回归](../test/isolated/native-connection-draft.test.tsx)。

新增提供商时使用同一列表和上下文选择器。[新增草稿](../src/native-provider-model-draft.tsx)按准确模型名称保留别名、开关与上下文，支持移除尚未保存的行。手动添加同样在列标题下插入[共用新行](../src/native-provider-model-add.tsx)，可点“添加一行”准备多个待确认行，逐行填写名称、上下文和启用状态并移除多余行，确认后全部一次加入草稿并回到列表；名称校验覆盖空值、非法字符、过长、连接已有重名和批次内重名。更新目录只合入新行。切换预设或放弃新增时清空草稿。删除全部行后保存会要求重新添加，避免无意再次发现。新连接及已有连接本次新增的模型，其显式设置随 `initialModelSettings` 进入原 Provider 提交，不排队发送模型请求；已有可编辑连接的偏好走同一请求的 modelChanges。失败保留非秘密字段，重开、取消和迟到查询按原编辑身份隔离。见[草稿回归](../test/isolated/native-provider-settings-dom/draft.cases.tsx)。

无可编辑连接表单时，[模型保存队列](../src/native-model-toggle-queue.ts)接收启停、`settings.models.contextWindow` 和 `settings.models.providerEfforts`。上下文预设即选即存，自定义输入在确认时保存，思考强度复选菜单可连续修改。在页首或对应行就地投影操作，保留已经派发的头部请求，按连接 ID 合并待发的强度集合，按模型 ID 分别合并待发的启停和上下文，沿已核验的后继观察顺序提交。空值清除对应覆盖。Main 核对可编辑范围与生成的封闭 schema，沿原 journal 和回执核对结果。输入预算为空时保留原配置，在对应行提示修正。未知结果按原 ID 查询。

[连接控制器](../src/native-provider-settings.tsx)提供显式“更新模型列表”。已有连接通过现有发现接口读取保存的地址与凭据引用，按准确连接和模型名去重，仅将新增 ID 加入草稿，等待底部保存。没有新增时不写。离开详情取消未完成的查询，已派发保存保留原结果核对。只读本机登录通道重读本地配置。更新失败在列表工具栏下方提示；重试清除原错误，避免成功后仍显示上一次失败的提示。已有连接添加模型时在列表顶部展开多行待确认输入，连接字段保持可编辑，重复点击加号批量填写名称、上下文和启用状态，空白行忽略，底部保存一次提交所有变动，取消或保存后继续停留在本连接；初始偏好只随本次新增模型名称提交，服务拒绝指向已有模型的名称。删除模型通过带 `removeModelNames` 的精确 upsert 提交，仅针对该名称清理模型路由及用户配置中的禁用、上下文等关联条目，保留其他模型、连接和思考强度；Service 清除对应默认和角色引用，Main 暂停并解绑对应定时任务，成功后继续停留在详情页并刷新，错误消息区分模型与连接。新建 OpenAI 固定 Responses，已有 OpenAI 只读原协议，本机登录通道保持本机管理。其余连接可选两种协议，包含 DeepSeek、Ollama 和命名套餐。模板只预填默认值，不引入持久模板权限标志。

[对话选择器](../src/native-model-picker.tsx)和 [Main 首次发送](../electron/conversation.ts)通过[偏好规则](../src/native-model-preference-bridge.ts)将可编码档位与该路由所属连接的勾选范围取交集。旧值不在自定义范围内时沿用可选的模型配置，其次选中档或最低可选档。该限制不重写活动 Run、TUI 的 effort 配置或定时任务。

2026-12-14，Windows x64／Bun 1.4.4，`8f94dc0ea` 加本轮工作树。Service 提供商设置 27 项／420 断言、用户配置 21 项／127 断言、模型设置续写 5 项／40 断言，Desktop Main 提供商设置 10 项／125 断言，模型设置 DOM 27 项／610 断言，提供商设置 DOM 89 项／1756 断言，Client 配置契约 5 项／111 断言，Agent host-mutations 9 项／203 断言分别独立通过；全仓类型 11,300 文件、`lint`、源码大小、测试归属、文档结构／影响、统一 API 与边界检查通过。隔离 `--plugin-settings` 浏览器夹具在 Chrome 159 下 24 项通过，覆盖现有设置几何与新增模型行布局；未启动安装版、真实远端模型或用户 Profile。多行批量新增与逐行删除的行为由受控 DOM／Main／Service HTTP 回归验证，不以上述浏览器夹具代证全部交互。

以下早期验证记录描述当时的布局和交互。现行详情页行为以上述实现和[统一设置回归](../test/isolated/native-provider-model-settings-dom.test.tsx)为准。

2026-10-25，大模型目录与栅格布局在同一 macOS／Bun 1.4.2 工作树通过五个设置 DOM/Main 文件93项／1267断言及完整 NativeDesktop DOM 82项／1689断言。上述既有浏览器夹具的 `settings-models` 场景使用60模型连接、20模型连接和1条独立模型，核1100／550px与深浅主题四组合，共8064次过程采样／1267帧，无页面错误、重复路由行或横向溢出。宽窗两卡同排、窄窗单列，两目录各自320px滚动且工具栏位置不变；首中尾fade、搜索空结果、状态筛选后键盘启停与焦点恢复、默认菜单搜索及键盘选择均核实。各组合仍为连接保存1次、模型保存3次、原结果GET查询1次，未知关闭重开不重发，原会话节点和四次读取保持。该证据使用生产 Native UI、真实 Main manager及匿名内存传输，不包含真实 Service、凭据库、远端模型或安装版持久化资格。

2026-10-25，模型管理浮层改造通过模型／连接DOM整文件78项／1037断言、统一页7项／182断言和完整NativeDesktop 82项／1699断言；Desktop与UI类型、定向Biome通过。现有浏览器场景核1100／550px、深浅主题四组合，并各自切换480px短窗口，共9179次过程采样／1348帧，无页面错误。浮层开合及切换保持卡片／栅格几何不变，真实输入与开关可操作；portal位于设置内且不在卡片／内容滚动区，无inert或aria-hidden祖先。正常列表320px，短窗口按可用高度收缩，无裁切或横向溢出；底色与实际卡片一致且完全不透明。Esc关闭后焦点返回入口且设置仍打开，外部点击关闭和连接切换不串模型；原60＋20模型、unknown查询、一次提交和草稿／读取生命周期断言保留。验证使用生产UI／Main与匿名内存传输，不包含真实Service、凭据库或安装版宿主资格。

2026-10-25，移除模型状态筛选后，仅保留全宽搜索和逐项启停，相关模型／统一页DOM共28项／439断言通过。浏览器四组合及480px短窗口共8950次过程采样／1371帧，无页面错误；浮层无select／combobox，搜索框占满394px工具栏。实际Space启用期间开关暂时禁用导致焦点落body的问题已复现并修复，pending与applied期间均保持搜索框焦点、原模型行／viewport及内外滚动位置；未增加写入，原未知结果查询和会话读取断言保持。Desktop类型与定向Biome通过，验证仍限生产UI／Main和匿名内存传输。

2026-10-25，按确认需求移除管理模型浮层的搜索框、匹配逻辑和工具栏，仅保留完整模型列表及启停开关。模型DOM20项／246断言、统一页7项／186断言和完整NativeDesktop 82项／1701断言通过；Desktop类型及定向Biome通过。浏览器四组合与480px短窗口共8685次过程采样／1362帧，无页面错误：搜索、筛选、工具栏及额外按钮均为零，无旧分隔线或占位；浮层420×346px、列表上限320px。真实60项列表末尾启停时，pending与applied均保持模型行、viewport和列表焦点，内滚动2320→2320、设置页0→0；原一次提交、未知结果查询、关闭恢复和草稿／读取断言保持。验证仍限生产UI／Main与匿名内存传输。

2026-10-25，浮层等宽与内边距调整通过四组合及480px短窗口浏览器验证，共8773次过程采样／1385帧，无页面错误。宽窗触发区与浮层均348px、窄窗均288px；入口左右10px，模型名左侧与开关右侧均距浮层17px，短列表无单侧额外留白，长列表实际thumb与开关间隔4px。原滚动、焦点、边界、未知结果查询及会话读取断言保持；Desktop类型、定向Biome通过。样式调整不改变配置写入合同。

2026-11-13，在 Windows、Bun 1.4.4 和 Chrome 上验证名称搜索与浮层收窄。以 `85088d9b8` 加本次改动运行[模型](../test/isolated/native-model-settings-dom.test.tsx)、[统一设置页](../test/isolated/native-provider-model-settings-dom.test.tsx)和[应用交互](../test/isolated/native-new-conversation-dom.test.tsx)的 DOM 回归，191 项通过。沿用[浏览器夹具](../test/native-live-tool-aggregation-browser-runner.fixture.ts)的 `settings-models` 场景，定向观察生产 renderer、Main 和匿名内存传输。1100 px 窗口中入口宽 770 px、浮层宽 320 px，550 px 窗口中浮层收至 244 px。两种宽度和深浅主题共观察 16,122 次状态采样和 1,929 帧，另切至 480 px 高窗口核对可用高度。逐键筛选、无结果、清空、关闭重开、键盘启停、保存续读和原 ID 查询恢复均通过。完整浏览器场景在批量保存队列的预期提交数断言失败，使用原开关交互也能复现。

[模型队列](../src/native-model-toggle-queue.ts)将启停、上下文和连接可选档位的交互资格 `canToggle` 与严格写资格 `canWrite` 分开：本队列正常 POST、自有续读与异步提供商核对期间保持模型行可操作，同一目标同一字段未派发的意图合并为最后值，已派发 head 不变，不同操作按入队顺序串行保存。队列持有同作用域的共享写锁，连接保存不能插入；普通 Provider 读取不阻断本队列，但 foreign submitting、unknown、权限丢失继续阻断。明确失败、未知或续读冲突清空未发尾部，恢复已确认值，不重基旧意图。已applied后的明确暂态网络读取错误仅退避重试原afterCommandId，原scope／proof仍由Main逐次核实；期间保持healthy、写锁和意图合并，证明一致后可继续原队列。proof变化、身份失效或诊断只读不能沿该路径续写。普通恢复GET只开放新点击，不恢复旧尾部；未知只自动查询原commandId，确认为applied／failed后再普通GET。

Service 为 applied 模型更新回执持久保存准确 `postReadSet`；[Main](../electron/configuration.ts)仅接受同一热提交、Store、generation 与完整选择身份的 `afterCommandId`，核下一次 GET 四字段与该证明完全一致后生成新 observation。动态模型来源变化或外部写入导致不一致则停止队列，不把普通 GET 当成旧 CAS 的重试依据；renderer 不接收原 readSet。历史无证明回执和冷 journal 仍能查询原结果，只能普通读取恢复，不能续接旧队列。

保存响应和状态通知同时缺失时，先只读查询Main现有state，核generation、Store、准确observationId与完整非秘密operation，只有唯一匹配原记录才取得commandId；无ID、foreign或歧义不会猜测、普通GET也不能解除未知锁。自动恢复与原保存结果通知分别处理。Model和Provider只在“需要恢复→有效新事实”的边沿刷新对端，正常GET不互刷；提供商保存成功后的刷新强制取得发布后的新观察，不复用较早在途GET。自动lookup不借调用当下的editorVersion关闭后来打开的编辑器，不回填或重基草稿；只有原applied结果通知一次onSaved，failed恢复不冒充保存成功。关闭旧页后的原查询若通过 Main watcher 在重开页确认终态，只处理本页先前观察到的同 Store、commandId、observationId 和 operation；强制新 GET 同步连接及模型，重复／历史／外来终态不触发互刷，旧编辑草稿保持原资格且不重发保存。自动重试保留旧错误直到读取成功，避免重试期间反复闪现。准确只读但无诊断的事实停止轮询并继续只读；权限、身份或私有journal错误停止当前恢复，不能凭旧事实放权。

controller 生命周期独立于设置组件，常规页不读取模型配置，切换分类不会修改模型队列的 observation。关闭设置移除订阅但继续保存已接受队列；同 bridge 与完整 scope 重开复用活跃 worker，不额外启动普通模型读取。空闲普通 reader 关闭即取消释放。切换 scope 清除旧的未派发尾部，迟到回执只完成原提交，不替换新页面事实。关闭窗口或退出进程后的恢复仍沿原 journal／unknown 合同，不宣称内存队列跨进程保存。

2026-10-25，自动恢复最终七文件组合258项／3942断言通过（macOS／Bun1.4.2当前工作树），覆盖实际Main原记录、bad／empty回执、无watcher状态找回、无ID关闭重开、shared pending硬锁、冷原记录／foreign拒绝、proof网络重试与冲突分支，以及原NativeDesktop。Desktop类型、定向Biome、文档、统一边界和测试归属检查通过。同轮生产UI／真实Main匿名浏览器夹具在1100／550px深浅四组合通过，共13291次过程采样／2218帧，无页面错误；Provider读取失败在同页自动恢复且模型尾部继续，unknown只查原ID，known failed／foreign恢复不新增POST，恢复后只有新点击产生新POST。每组合正常5次串行保存、最大写并发1，最终Model10次（含默认setup）、Provider1次、原ID lookup1次；焦点、行与viewport、2320px滚动及General独立读取／草稿／4次会话读取保持。漏watcher及坏回执分支由上述DOM／Main回归覆盖；浏览器使用匿名内存Client数据，不代证真实Service、付费模型、钥匙串或进程冷启动资格。

同轮生产 Native UI／Main 的匿名浏览器夹具核1100／550px、深浅主题四组合，共11825次过程采样／2033帧，无页面错误。每组合正常连续操作最终仅5次串行 POST，最大并发1，未发同模型意图合并；每次后继 GET 精确核原回执 proof。关闭设置后继续排空，同作用域重开不启动额外普通模型 GET；自有 GET 与 Provider flush 中继续切换，最终状态对应最后选择。逐帧与 Mutation 记录确认正常阶段开关无临时 disabled，焦点、行／viewport身份与2320px阅读位置保持，队列结束不再因 Provider 读取状态晚到把焦点移回列表。unknown、明确失败和 foreign read-set 各仅原 head 写入，尾部不重发，明确原结果查询／重新读取仅 GET；原浮层等宽、内边距、短窗口边界、会话与草稿断言保留。浏览器部分使用匿名内存传输，不代表真实凭据、远端模型或安装版宿主资格；活动 Run 边界由上述真实 Service 回归验证。

2026-10-25，移除常驻刷新后，统一页与完整NativeDesktop联合89项／1905断言、原模型／提供商DOM77项／1042断言通过；Desktop类型及定向Biome通过。宽窄深浅四组合浏览器9003次过程采样／1507帧中，Header刷新／重新读取控件始终为零，健康与unknown路径保持；原关闭重开两侧GET各一次、准确写入次数、模型浮层滚动及草稿／四次会话读取断言保持。上下文读取失败恢复另由DOM核实GET期间同节点禁用、成功隐藏且不重发POST；普通只读无恢复按钮。验证仍限原Native UI／Main与匿名内存传输，不包含真实Service、凭据库或安装资格。

统一页以同作用域同步写锁拒绝同一事件循环内的交叉提交；连接或模型提交、读取及未知状态沿各自原门禁处理，任一未确认提交阻止另一侧新写入。任一侧 applied（含查询原结果）后重读自身并刷新另一侧，读取失败保留错误并后台重读，不重发保存。提供商GET恢复与模型保存分离，普通提供商GET失败不再使模型队列停工或丢尾。两侧合并本地与宿主提交状态时保留已确认的终态，避免迟到 unknown 再锁住页面。未修改的连接表单跟随最新事实。有改动时保留原读取集，模型保存触发的刷新撤销旧草稿资格，不能借新事实继续旧提交。请求关闭或切换分类时先排空模型写入。查询原提交标为读取，核对期间可以离开，未决提交仍阻止新写入；选择作用域变化停止旧尾部，Main 的原提交、CAS 与用户级未知互斥仍独立生效。

Main 将用户配置目录加入文件打开和 Git 分支切换的 protected roots；目录尚未创建时按最近存在祖先固定目标，首次配置前也保留保护。

封闭 IPC 拒绝 workspace 模型读取；Main 保存原 Store、选择代次、完整 read-set 与 commandId。用户级未知提交阻止其他会话/项目新保存，空闲关闭停止所属 GET；活动模型队列保留已接受的写入，页面脱离不取消原提交。未知仅查询原 ID/Store，不重发；历史 journal 中旧 workspace 原意图仍可核实，不能成为新的项目写入口。Service 以用户文件准确字节 ETag 和完整 read-set CAS 发布；字段/注释保留与 key 隐私由该源负责。模型目录不含 URL、credentialRef 或原 snapshot，连接编辑表单只取公开的服务地址和凭据存在状态。输入区、准备页与常规卡均消费相同用户级列表；Session 临时下一轮选择继续独立。

[隔离模型 DOM](../test/isolated/native-model-settings-dom.test.tsx)覆盖自动加载、分组/同名路由、默认过滤、真实菜单/开关、保存/失败恢复、未知查询、迟到隔离及空/坏配置。[完整 NativeDesktop DOM](../test/isolated/native-new-conversation-dom.test.tsx)经侧栏「设置」进入统一设置页并核关闭重开、原草稿和零任务发送。[Main 配置](../test/native-configuration.test.ts)、[Provider](../test/native-provider-settings.test.ts)与 [Service 实际用户源](../../service/test/isolated/user-configuration.test.ts)、[真实模型请求](../../service/test/isolated/run-model-selection.test.ts)分别核封闭 scope、原 CAS、单用户文件兼容、跨 Profile 以及真正 wire。当前 Windows 有限回归见此次交付结果；OS vault、macOS 四个窗口 driver 与正式安装资格未因单元/DOM 通过而取得。

2026-10-25 macOS／Bun 1.4.2，合并入口的工作树通过五个设置 DOM/Main 测试文件88项／1147断言，完整 NativeDesktop DOM另82项／1687断言。[统一页集成回归](../test/isolated/native-provider-model-settings-dom.test.tsx)覆盖首次读取顺序、精确归属与去重、双向刷新、同事件循环互斥、旧草稿撤权、未知结果查询及刷新失败恢复。既有[浏览器夹具](../test/native-live-tool-aggregation-browser.fixture.tsx)和[driver](../test/native-live-tool-aggregation-browser-runner.fixture.ts)的 `settings-models` 场景使用生产 Native UI 和实际 Main 设置 manager、匿名内存传输与 journal，覆盖1100／550px、深浅主题四组合，共5079次过程采样／773帧，无页面错误、模型行重复或横向溢出；各组合核实连接保存1次、模型保存3次、原结果查询1次，未知关闭重开不重发，原草稿和会话节点保留。该证据不包含真实 Service、系统凭据库、远端模型或安装版持久化资格。

模型保存applied后仍须完成本面板的自动刷新，期间模型启用开关保持disabled。上述DOM整例以保存后的真实刷新promise固定该窗口，刷新完成后才恢复可用。MCP整窗口driver在相关配置控件恢复后才发原直接配置读取，避免与面板共享reader的自动刷新竞争；不增加sleep、外围重试或页面/整例预算，也不改变生产读取或错误提示。原失败trace只证实直接读取发生在控件仍disabled时，具体GET取消码未留存，配置已实际保存的事实保持。

2026-10-15 Windows x64／Bun 1.4.2／Electron 44.3.0，通过 `bun run desktop:dev` 启动实际窗口，从“个人工作区 → 设置 → 模型”进入后，无须刷新即可读到用户 `~/.kite-code/kite-code.jsonc` 的两个 Provider、五个模型和原默认项。实际禁用非默认模型、切换跨 Provider 默认项后，逐次核对用户文件；菜单正常退出并重新启动，模型页自动读回关闭状态和新默认项，禁用模型不出现在默认菜单。随后通过界面重新启用并恢复原默认项，最后以原文件 SHA-256 核对准确字节恢复；其他配置字段未变，旧用户 Profile 及开发 Profile 的 `config.jsonc` 均未生成。私有备份和临时验证脚本已清理。此实测仅覆盖当前 Windows 开发客户端的模型读取、保存与冷启动，不包含真实 Provider 执行、OS vault 写入或正式安装资格。

原基础、模型、Provider、MCP 窗口 driver 已适配自动列表、开关和默认菜单，并沿各自自有配置文件/用户 HOME 运行。此前 macOS 两模型窗口的 held A/下一 Run B、一次原未知查询、外部编辑 CAS、冷读与所属退出记录仍见[进度](../../../docs/plans/unified-agent-refactor-v1-progress.md)；这些历史通过不代表当前 user-only driver 已重新执行。

Desktop 私有 SQLite 使用与 Core/维护相同的 Profile 共享锁。[Profile access](../electron/profile-access.ts) 在 POSIX 上打开 Service 已初始化的 `profile-use.lock`。使用已核对摘要的 Electron 和[一次性 Node helper](../electron/profile-access-helper.ts)，经公开 `@kite-ai/agent/profile-access` 校验继承 FD、原路径与恢复 journal，再取得 shared flock。helper 关闭自己的描述符并退出后，Main 仍持有原打开文件描述的锁。Windows 由 [Node-API 模块](../native/windows-access/README.md)取得原生 Profile 锁和对象身份。当前 Node 迁移的实窗证据是 macOS，Windows 的实际派发和退出资格见[发布边界](../../../docs/active/release-control.md)。

[私有库](../electron/private-data.ts)要求本模块实际取得的有效生命周期句柄；伪造、已关闭、重复附着或不同 profile 的句柄拒绝打开。SQLite成功关闭之后才关闭 Node 原 fd；关闭失败保留句柄与锁并报告失败。初始化检查失败关闭已打开数据库与句柄，未知格式、损坏原文和不安全文件仍不建空库替代。main退出先停止自己的调用者，再关闭私有库，最后清理所属 Service；Service意外退出不释放Node私有库的共享权限。renderer attach或Service失败仍可显示只读诊断，不能扩大为私有库创建权限。

[真实 Node 私有库测试](../test/isolated/private-data.test.ts)保留冷读、双进程CAS、分页草稿与坏文件原字节断言，并增加真实 helper 对维护 busy/未完成 journal 的拒绝且不建UI库、有效句柄资格、SQLite关闭失败保锁与关闭顺序验证。[实际 Electron 锁窗口](../test/isolated/native-profile-access-electron.test.ts)核对真实 Service SIGKILL后UI仍活且维护立即busy、另一profile可备份、UI正常退出与Node SIGKILL后原profile可维护，以及维护持锁/未完成journal的启动诊断不创建空UI库；窗口16条Node断言，Provider为零。所有构建、profile与进程仅属于隔离临时fixture，不使用共享dist。

profile 生命周期锁接入后的最终完整 Native/共享权限组合实测为38文件、83项、574条Bun断言，全通过（127.46秒，2026-10-02）。新profile锁窗口保留16条Node断言，模型设置窗口保留27条；完整历史、超过17MiB正文、Context、授权和压缩原断言均保留。前一轮唯一失败是压缩fixture末次无点reset只读查询时合法返回accepted、Run尚未可见，却只等待completed；fixture现在在原10秒期限内仅按同一commandId/Session继续GET核实，不再次POST或更换意图，压缩窗口最终35条Node断言通过。Desktop类型、私有构建及本切片格式、文档结构/影响、统一边界和测试归属检查通过；该结果仍为macOS隔离开发制品资格。

[实际长历史窗口](../test/isolated/native-history-electron.test.ts)进一步通过真实SSE断开与HTTP410重连验证缺口恢复：fixture暂停所属网络重连并推进隔离库replay_floor，真实Client完成reset、原Store完整分页重读与新ready。两次缺口覆盖5051条/超过8MiB正文、重读期间正文保留且禁写、切换隔离与迟到页拒绝、恢复后实际rename/SSE标题更新；新增三次HTTP写各一次，Model/Provider零调用、原Run不增。当前45条Node及6条Bun断言保留原13条窗口断言，所属Service退出已核实；仅证明macOS开发制品中的实际恢复链，自动retention调度和其他平台资格另计。

原完整默认的一次历史窗口在完成上述业务后，等待 Electron 退出超过原75秒 driver预算；原红仍保留。fixture 仅增加所属 Electron exit／close、Playwright close及 Main before-quit／will-quit 的有限时间观察，原断言、await和75／90秒期限不变。独立原整窗口一次自然退出需4.217秒、code0／无signal，原Service已dead／双流EOF／Provider0；此前超时开始退出时仅余2.396秒，现有证据不足以确认旧现场的内部退出原因。未据此改变生产关闭逻辑或放宽门禁，实际集成结果归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11默认-task-完整回归的父子时序)。

Native 显式恢复由 [main owner](../electron/recovery.ts) 与 [renderer 面板](../src/native-recovery.tsx) 实施有限 `reports/prepare/submit/lookup/close` IPC。仅隔离测试制品在「会话工具」装配该面板。[普通窗口回归](../test/isolated/session-actions-dom.test.tsx)核对打开和切换会话都不显示入口、不触发读取。可按时间和状态明确选中已加载的原 Run，选取已核实的待处理报告，或输入原 Run ID、原 `job.report` Command ID。中断遗留执行组必须明确勾选确认。main 读取实际根 Session、Store 与原记录，冻结原 ID 和原 Run 的 `originCommandId`，生成恢复 Command ID，并调用公开 SDK 的 `resumeRun`、`resumeJobReport` 或 `recoverSession`。renderer 只有 DTO 与不透明 observation/read ID；它不拥有 profile、token、Runtime 或 execution owner generation，不会代用户自动选中原执行。纯 decoder 与原结果 Run 的 Store/Session/origin 核对共同验证回执；`resumed` 表示已核实恢复受理与原绑定，Run 完成仍须读取实际状态。 选择报告时只核对当前主会话中最近 32 个待投递 Job 的原命令。推导的 ID 只用于 GET，命令类型、原 Store、会话与受理状态须再次匹配。选择列表不自动提交，手工 ID 仍通过原准备步骤核验。

面板 scope 切换同时清除旧恢复读取、确认、busy 和错误，保留来源明确的已保存原申请；A 的已显示准备错误不能留在 B 的标题下。现有 epoch 隔离迟回，关闭原 read ID 只结束读取，不提交或取消恢复。新增 [实际 ReactDOM 回归](../test/isolated/native-recovery-scope-dom.test.tsx)在旧 production 下核真实失败，再核切 A→B 清旧 alert、保 saved originals、B 当前失败继续显示；另核切换关闭准确 held read ID、迟回零事实/刷新/submit/cancel。它不改变 Main、私有格式或退出生命周期，也不代证自然 HTTP 故障、截图安装包版本或整窗口资格。

[私有 UI 数据库](../electron/private-data.ts) schema 2 增加有限 [恢复意图 journal](../electron/recovery-journal.ts)，在现有真实 profile 生命周期锁、私有路径检查、`synchronous=FULL` 与 `BEGIN IMMEDIATE` 边界内先保存原 Store/Session/target/original Command 及 main 生成的恢复 Command，再发 POST。schema 1 自动迁移保留原草稿与会话创建意图；未知 schema、损坏文件或坏意图不回退空库。journal 是 UI 请求身份记录，不是 Service receipt 或执行权限。最多 128 项未决恢复；当前进程最多 128 项意图，超界拒绝且不丢弃 unknown。同一 observation 共享原 Promise/Command，一次 POST；丢失或坏回执保留 `outcome_unknown`，不自动重发或自动查询。独立 unknown/accepted 阻止同一实际 Store/Session 的新恢复提交，其他 Session 的意图保持独立。

重开时，[恢复记录](../electron/recovery-journal.ts)把未结算的 `submitting` 标为结果未知。查询原回执只对原命令发起 GET。关闭读取、切换会话或收到迟到响应都不会重发恢复、取消轮次或覆盖已知终态。中断回执中的未知副作用仍需核实。

[配套服务启动恢复](../../../packages/agent/src/runtime/recovery.ts)可以在打开会话前接续可安全恢复的原轮次。此时历史查询只读取已有进度。人工恢复适用于仍需明确处理的原任务，两条路径各自核对命令 ID、原轮次与执行权。

[主进程回归](../test/native-recovery.test.ts)和[私有库回归](../test/isolated/private-data.test.ts)覆盖申请身份、明确中断、重复提交、取消迟到读取及未知回执。[真实窗口](../test/isolated/native-recovery-electron.test.ts)使用两个独立服务。桌面先看到空闲会话，另一服务再开始工作并退出，以核对手动恢复、物理断流和损坏回执。再次终止主进程和配套服务后，新进程核实原手动命令并自动接续原轮次。原审批卡、修订、文件效果与模型请求次数分别核对。报告恢复另核对原 `job.report` 身份和唯一的完成轮次。

2026-12-27，macOS 隔离 Electron 窗口实测选择原执行、选择待处理报告和明确中断。三个场景均断开第一次提交的回复、终止测试进程并重开，验证取消读取与仅查询原申请，未重放写入。测试夹具显式绑定固定本机模型。

Native 普通 Work 与准确单 Job 停止现在通过 [main caller journal](../electron/caller-journal.ts) 和现有 [输入 owner](../src/input.ts) 保存完整的五类公共请求：`run.start`、`input.steer`、`input.follow_up`、`command.cancel`、`execution.cancel`。[私有库](../electron/private-data.ts) schema 3 在事务中迁移 schema 1/2，保留原草稿、创建与恢复记录，新增 `caller_intents(command_id,state)`。每行闭合保存原 Store/Workspace/Session、认证 subject、完整请求与准确目标、本地完整正文 SHA 和公开 canonical request SHA，可独立附加原草稿 identity/revision/text SHA；不保存 token、lease 或执行 authority。合法 `afterRunId:null` 保留原值，steer/follow_up 都核实当前 contextSelectionId，不能借当前 Run 改写原目标。

普通输入的应用查回先核原公开请求身份，再经共享 Client 查回器读取真实 business Command、Run 和观察 Model。公开 ID 与业务 Run origin 可不同，准确同 Run 补充仍保原 origin；已封存的独立工作不再受原技术 steer target 约束。旧技术 steer 的 target/selection 校验、取消和扩展执行校验保持。只读观察不投影成业务完成，待澄清输入保持 accepted；完整边界归[输入 owner](../src/input.README.md)。

私有 caller journal 最多 128 行，原 UTF8 state 文本聚合最多 16MiB；这是本地 UI 私有容量，不能裁正文、驱逐 unknown 或变成服务端 task quota。真实 profile 生命周期锁、私有路径检查、`synchronous=FULL` 与事务提交在首次 POST 之前完成。只有本次新 prepare 得到的完整冻结热意图可发送一次；已存在或冷 `submitting` 行只能查原 Command GET。坏文件、容量、缺本地意图及错误 Store/Workspace/subject/body/target 全部失败关闭；known 不能被晚到失败降级。查询和关闭不会补 POST，取消输入保存准确原 Command 的独立 cancel 请求；停止 Job 先读新鲜实际 Execution，不从父 Run 或另一个 Job 猜目标。

[renderer 原申请面板](../src/native-caller.tsx) 只接收有限 metadata 和具名 prepare/submit/original lookup/list/known clear/full-body reader。NativeState 不带累计完整请求。普通 IPC 保留 1MiB 请求与 4MiB 回应预算，只有完整 caller prepare/submit 请求采用独立 16MiB 上界；正文 reader 固定原 Command/read ID、SHA 和连续游标，按页传输，核实完整 EOF/UTF8 字节数后展示。读取关闭、切换和迟到页不能改另一意图。`applied` 仅是原申请回执事实，`cancel_requested` 不是 Job 终态，原业务 controller 继续观察实际 Run/Execution。回执或冷 lookup 不清后来编辑的草稿，也不修改单次计划请求。

[实际 Node caller](../test/isolated/native-caller-journal-host.test.ts)使用真实配套 Service、SDK、Node SQLite、物理 POST/首 GET socket 丢失和 producer SIGKILL，核对五类原请求只有一次 POST、冷只查原 ID、Core Command 仅一条；另核 prepared 零 POST、空 afterRun 的 stale selection、hot body drift、原 subject/body/Workspace drift、128 槽满与损坏行 before-POST 拒绝。[真实 Electron 窗口](../test/isolated/native-caller-electron.test.ts)通过 main/preload/renderer 与实际 owned Service/main SIGKILL，历史夹具读回超过 1MiB 的旧申请，并保留 CRLF/中文/emoji/combining、单次 Plan、后改草稿和原 SHA/EOF。大 Workflow 输入中的未配置 skill 按实际 Service 拒绝，不能称业务 Workflow 完成。双 Job 窗口使用当前 `shell_execute(background:true)` 和实际 Shell Service；切换装配后通过正式权限接口确认新增读取范围的工作区信任，核准确 Store／Workspace／Session／Full 与回执，不借旧 Files-only 信任记录越过范围变化。原父 Run completed 后只取消准确一项，另一项在崩溃前仍 running 且零取消；冷开会按原生命周期核实遗留执行，unknown 不重放。它不授默认任意 Shell 资格。维护 manifest v5 的严格 Desktop DB3 备份/恢复由 Core owner 单独验证；旧 manifest 不扩展接纳新 DB。

[共享恢复夹具](../../cli/test/fixtures/recovery-profile.ts)使用隔离审批策略构造 Files 申请。[窗口驱动](../test/native-caller-electron.fixture.ts)核实配套服务已自动接续目标轮次。引导输入和后续输入都要等原审批通过、原文件只写入一次。测试让原 POST 和冷开的首个 GET 真实丢失响应。后续输入在选中会话前先查原命令，避免阻塞载入活动轮次本身需要的查询。

冷开不得重新提交原输入或新建业务轮次。会话状态核对另验 Store、代次和命令 ID。后续输入在模型请求中途退出时，旧尝试必须记为 `model_attempt_interrupted`，只允许同一轮次和同一模型自动接续一次。其他场景继续核对原执行 ID 集合完全不变。

父测试的[专属收尾](../test/native-caller-cleanup.fixture.ts)在 driver 结束或被强制终止后，复用原生进程观察器核准确私有目录参数、PID 和内核身份，再核当前参数及父进程版本，清理这份测试实例。未知身份或清理未确认报错并保留证据，失败时关闭 Provider／observer 但保留原根和 SQLite；完整通过且清理确认后才删除自有根。[故障回归](../test/isolated/native-caller-cleanup.test.ts)以两个真实小 Electron 实例核强杀 driver 后只清原实例，另核参数、父身份漂移和不可读身份均不能发送信号，准备失败也逐实例收尾。

2026-11-05，macOS arm64／Bun1.4.2，原 Electron 五类调用与三项失败清理回归共8例／51断言、109.55秒通过；共享 CLI 恢复7例／224断言、Native journal 6例／152断言，以及受影响的 Native 恢复 run／interrupt 两例通过，未改的 report 分支未重验。原失败保留，这些是受控本地 Provider 与真实进程的集成回归，不包含付费模型或完整跨平台资格。

这些新增资格仅覆盖 macOS 隔离开发制品与上述断言。正式安装、Linux/Windows Electron、整个 §35 管理能力或所有业务结果不能由 caller 回执资格推导。完整请求、wire、Core SQLite 与私有 journal 字节由 fixture 保留在 `/private/tmp`；失败日志保留，原窗口期限与 SDK 校验没有放宽。

本片最终输入/恢复/profile/模型设置/压缩邻接组合为 11 文件、37 项、296 条 Bun 断言全通过（108.97 秒，2026-10-03）；其中五种实际 Electron 普通 caller 窗口全部通过，模型设置窗口另保留 35 条 Node 断言、压缩 40 条、profile 锁 16 条。Desktop types、portable build、21 个归属代码文件 Biome、统一边界、测试归属和文档检查通过。首组合复制 driver 时漏带具名 reader helper，迁移新增断言一度误读只列未决的 creation 目录；两项修复只同步 fixture 实际制品与原持久回执检查，保留失败日志及原期限，没有改为 stub。

最终组合之后新增的五种实际 Electron 窗口增量为 5 项、20 条 Bun 断言全通过（40.60 秒），另在实际 Node driver 核对强杀前后 Core 原 Run/Execution ID 集合完全相同，冷原 GET 不新增执行。该增量独立保留，不替代上述 11 文件邻接结果或将受理回执称为业务完成。

显式报告恢复的 `report_deferred` 在 Main／renderer DTO 中显示 `deferred`，不读取 null Run ID、不改成 unknown 或触发重发。它是已 applied 的 caller 回执，沿原日志规则从未决列表移出；丢失回应的未决原申请可在重开后显式查回暂缓事实。[Main 回归](../test/native-recovery.test.ts)核该链路及零新 POST。

## 恢复后封存 Model 正文

当前 Native 为原Model来源的独立证明提供共享组件的 `canReadRestoredOrigin` 资格；组件仍复核当前 snapshot Store、原 Session／Run／Execution、完整性和字节数。关闭正文撤销准确复制资格；封存 Fork 不借原 Run 的后来状态成为最终回复。Service 的原大正文出处从已核 sealed SQL 的私有 output head 保留，不以当前连接 Store 替换，完整链验证继续由 Core 负责。

[安装版封存正文回归](../test/isolated/native-restored-output-bundle.test.ts)搬迁并安装测试候选，移除构建源后，通过配对服务生成一份含 Unicode 和 CRLF 的正文。分叉后使用安装包中的 CLI 备份并恢复到新 Store。首次与冷启动均核对原消息、模型执行、轮次和存储来源，并比较正文、哈希与字节数。切换会话后旧正文消失。整个场景只产生一次模型请求，阅读不重放业务写入。复制按钮的可用性不证明系统剪贴板写入。[历史验证范围](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09恢复后封存-model-正文)保留其他组合与平台限制。

## Native Files 检查点恢复

隔离测试制品可在「会话工具」展开[文件检查点](../src/native-file-recovery.tsx)，按需读取并分页。已载入且身份吻合的用户消息显示时间和片段，缺失时保留原序号。切换目标、范围、标题或关闭面板撤销旧观察和确认。文件冲突阻止含代码的提交。审批与两步恢复各自显示结果。已取消或失败且没有文件日志的申请，须由原命令和准确 Job 的未派发证据一并证实后才标失败。其他未决申请保留查询入口。[检查点组件回归](../test/native-file-recovery-dom.test.tsx)

移除普通窗口入口前，macOS 隔离实窗曾从独立工作树的实际写入读取检查点，初次在待批时退出。重开按原命令查到取消且未派发。再次明确选择「代码与会话」后，经独立审批移除新文件，查询确认代码完成，明确继续才创建并打开原消息之前的会话。读取和分支没有启动额外模型调用。

[Main caller](../electron/file-recovery.ts)通过有限的 `fileRecovery.*` 桥读取真实 checkpoint 目录、完整 preview 与恢复状态，观察绑定当前连接 generation、选择、Store/Session/Workspace/contextSelectionId 和输入 revision。Renderer 不能提交任意 Action、请求、Command ID、授权、Profile 或 token。仅会话、仅代码、代码与会话分别使用公共 SDK 的原意图；所有适用 Command/restore/newSession IDs 在第一次 POST 前一次性保存。代码恢复仍经原普通 Action 和独立的人类审批，保存成功回执不代表其他工具已获授权。

Files journal 使用 [PrivateData](../electron/private-data.ts) DB15 的 `file_recovery_intents(intent_id TEXT PRIMARY KEY,state TEXT NOT NULL)`。整行是完整 `FileRecoveryIntent@1`，主键取首腿 Command ID。异步闭合解析与 SHA 校验不持有同步事务；事务重新核实际已附着 Profile 的 live 数据库、原不可变 canonical 身份、两腿 phase CAS 和单调转换。全部适用 code/Fork Command IDs 跨行唯一；原 UTF-8 损坏、错误 digest/主键/表结构、冲突与容量不足均拒绝，原坏行不删除。目录最多保留 128 行、16MiB 原 UTF-8，不驱逐 unknown。它保存用户申请和核对状态，不保存执行授权。

prepared/submitting/pending/unknown 重开后只能查询原 Command 和准确原 restore ID，不取得热许可、不重新 POST，也不自动继续第二腿。代码成功与 Fork 尚未完成分别显示，关闭、编辑或切换观察不会撤回原申请；迟到结果只更新原保存意图，不能切换新视图。恢复到不同 Store 的旧意图保留原 Store 身份，只读展示，不重新绑定或获得热许可。both 必须明确继续，重读原 Command/status 与原 point 的完整当前 preview，核当前作用域、selector、原 checkpoint 身份和每个文件均为 unchanged。外部编辑或后续合法 Files Run 使它拒绝继续，保留 code succeeded/fork not_started，不重写代码或更换 ID。这里没有全局工作区锁，也不声称消除最后读取与 Fork 之间不合作编辑器的竞态。

配对恢复测试以 Bun Service 和 Node 私有 SQLite 覆盖三个 scope、原 Code/Fork HTTP 回应丢失、两份独立 Ask、完整 BOM/CRLF preimage、新 inode、原 ID 冷 GET 零 POST，以及外部编辑和后续实际完成 Run 的继续拒绝。另在完整两腿 intent 已提交 SQLite、首 POST 尚未调用时强杀 Node 调用者，冷重开保原 IDs/unknown、零效果重做。Electron 恢复夹具使用显式 Bun 测试 Service，经 Main/preload/renderer 验证原卡合法 approve_once、代码和 Fork 丢回复、owned Main/Service SIGKILL、冷查原 ID 零 POST与正常退出 owned PID 消失。只读测试观察曾被实际 AbortError 取消；有限 fixture observer 仅在确认真实 abort 后重新 GET，产品没有轮询或自动重试效果。首次 Native 审批解码遗漏 grant 已按有限枚举修复，原失败日志保留。 [配对恢复测试](../test/isolated/native-file-recovery-paired.test.ts) · [Electron 恢复夹具](../test/isolated/native-file-recovery-electron.test.ts)

[真实 Node 私有库](../test/isolated/file-recovery-private.test.ts)检查三 scope 持久字节、digest/UTF-8/主键/全局第二腿冲突、容量、单调 CAS、冷 unknown 和旧 DB3 拒绝；[DOM](../test/native-file-recovery-dom.test.tsx)与[有限 IPC/最终提交 scope](../test/native-file-recovery.test.ts)覆盖 edit/hide/scope 变化、迟到观察与持久 submitting 后新选择零 POST。这是 macOS 隔离开发制品与固定本机 Provider 的资格，尚不证明正式安装、旧入口切换、Linux/Windows 或全部 Files/Native 功能。

当前 Native Files 与原 caller/recovery/Session/private-data 邻接为 11 文件、30 项、249 条 Bun 断言全通过（62.99 秒，2026-10-04）；真实 Node 与 Electron driver 的独立断言保留在对应 fixture。Desktop types、portable build、21 个归属代码文件格式及文档/边界/测试归属检查通过。首轮组合的两个失败分别是测试在实际审批卡投影前读取卡，以及旧 Session fixture 固定期待 omitted=true 文案；最终测试等待真实卡、核非法 grant 零 POST 后合法 approve_once，并按实际 applied/omitted 布尔/newSession 回执读取确认分叉。原失败日志保留，生产期限、权限和 scope 校验没有放宽。

## 完整 Native 发行边界

根 `release:build --product native` 和 `release:native` 使用 Native 构建器，物化实际 Electron、main/preload/renderer、包内运行时与准确目录及框架链接。macOS arm64 与 Windows x64 默认使用桌面专用运行时，显式 `--terminal` 和 Linux 默认使用完整 Terminal。两种新布局的配套 Service 都由 [Native verifier](../../service/src/native-runtime-assets.ts)选择外层 Electron。Main 与 Service 各自持有外层和内层制品使用权，确认各自资源清理后释放。 [Native 构建器](../scripts/build-native.ts) · [Native 发行说明](native-release.md#构建与安装)

Main 私有 UI 库使用 Electron 内置的 `node:sqlite`。在打开 Profile／UI 数据前，Main 核对引擎版本和 `sourceId` 是否与外层清单一致。Core SQLite 由 Service 和 Node SQLite Worker 校验并加载包内固定的 3.53.4 动态库，各自核对实际 `sourceId`。业务数据和恢复继续沿既有 Profile 格式及准入。 [私有 UI 库](../electron/private-data.ts) · [引擎核验](../electron/sqlite-engine.ts) · [Core SQLite](../../../packages/agent/src/sqlite-engine.README.md)

归档、双 root 卸载、独立 CLI 注册和 Shell cache 由 Native 制品说明维护。此前 Linux arm64 两次有限安装验证的实际窗口均开启 Chromium 沙箱。当前平台、签名和正式发行资格按发布边界核对。 [Native 制品说明](native-release.md) · [发布边界](../../../docs/active/release-control.md)

2026-11-30 在 `882feda01` 加 Node 迁移工作树上，以 Bun 运行 macOS arm64 的[安装版 Shell 生命周期测试](../test/isolated/native-shell-lifecycle-bundle.test.ts)。真实 Electron 44.3.0 窗口从已安装候选启动，核对准确停止一个 Job 时另一个仍运行，Main 强杀后所属 Service 与进程树退出，以及 Service 强杀后保留原执行结果未确认。冷开读取同一 Store 的原记录，两次正常退出确认所属进程结束。证据限本机安装版的这些路径，平台及发行范围沿各自门禁。

Native 提供“下一页待决请求（替换当前窗口）”与“停止读取待决后页”。闭合 IPC 只接受 generation、viewGeneration 与实际 afterId，不授予 renderer 注入 Store/Session/工作区或取消 Run 的权限。后页替换最多 20 卡，原实例、Store、Session、工作区、context selection、snapshotCursor 的观察变化使旧页读取失效；它不是 SQLite 跨页快照。显式选择与关闭会 abort 原查询，迟到页不能发布。 原后页整例在丢失原答复并查回 accepted 后，于原 10 秒准备预算内确认获批的原 Job 已成功、首条效果已落盘，以及同 Store/Session/Workspace 的可用视图与事件观察连续 250ms 稳定；答案 accepted 不作为 Job 完成证明。fetch 真正进入后的原未取消/准确关闭或切换后已取消、晚回包不发布和零业务取消断言保持，不重试已经进入的读取。稳定窗口是准备条件，不宣称穷尽所有事件时序。自动事件 refresh 对同一作用域重新读取当前窗口的起点并发布新 generation/revision；作用域变动回到首页，旧卡 revision 不能作为新回答证据。完整附件 gate、原答案 commandId 与只 GET 查回保留。

[页守卫与 Main refresh 回归](../test/interaction-pages.test.ts)、[真实 Electron 后页窗口](../test/isolated/interaction-pages-electron.test.ts)与[专属 driver](../test/interaction-pages-electron.fixture.ts)核对 40 个真实原 Job 卡、真实 renderer 下一页、后页原卡的物理 POST 响应丢失、切换后只查原命令、next close/switch abort、40 原 Job 的 succeeded/一次物理效果和零执行取消。该后页测试核对 Controller 生命周期内原答案查回；跨 Main 冷答案资格由下述专属 journal 与双 Main 测试证明。当前后页证据仍是 macOS 私有开发制品。

原生答案由 [answer-journal.ts](../electron/answer-journal.ts) 使用 DB15 的 `answer_intents(command_id TEXT PRIMARY KEY,state TEXT NOT NULL)` 保存。单行最多 4MiB；不再以已完成或未决答案的累计行数、累计字节或 Controller 历史条数限制新审批/问答。未决行保持完整；普通审批与 ask_user 经精确 Core answer_saved 确认的 hot 提交（以及明确 ask_user 的冷查回）转换成显式 receiptVersion:1，删除重复 answer 正文，保留命令头、原作用域/身份与摘要。计划退出和其他特殊交互保持原结构。按 commandId 主键及原 Store／Interaction／revision 精确读写；界面只发布未决、当前可见原卡及刚完成或主动查回的摘要，不把历史全文载入 Renderer。保存完整原 Store、presentation Session/Workspace、subject、Interaction/Execution/Run、revision、answer、commandId 和 canonical body/request SHA；FULL 提交成功后才允许本次热意图一次 POST，保存失败零 POST。它与业务 Core 是独立 SQLite 资产；维护备份/恢复须保留整份原私有文件字节，不能把本地行解释为 Core 命令权威或审批许可。

冷 Main 将 `submitting` 显示为 unknown，仅展示原身份、摘要与“只查原答复”；没有冷 POST 方法，也不为同一原卡/revision 换 commandId。显式查回先核 admitted Store/subject，再读原 presentation Session 与 Workspace，最后只 GET 原 Command。只有准确 `interaction.answer` 的 applied/`answer_saved`、原目标、decision revision +1、subject 与 request SHA 都匹配才确认；accepted 或错误 kind/target/revision/outcome 仍 unknown。不同 Store/selection 保留原关联 unavailable，查回不切换阅读视图。持久行不恢复旧卡观察、完整附件 EOF/hash 读取证明或授权；新的审批仍须当前有界页、新鲜观察与完整附件 gate。

[有限原意图回归](../test/answer-journal.test.ts)核对保存失败零 POST、热提交与冷 GET 的错误回执、subject/Store drift、冷旧卡不能换 ID，以及不恢复附件证明。[实际 Node 私有资产](../test/isolated/private-data.test.ts)核对完整 Unicode/CRLF 原答案与大整数 revision 冷开、重复目标/command、超过 128 行及 16MiB 的历史与未决记录不淘汰及旧库拒绝。

2026-11-30 在 macOS arm64 以 Bun 运行双 Main 测试，实际窗口为显式诊断构建。两个 Main 各启动所属的 Electron Node Service。首个 Main 收到 `SIGKILL` 前，原 Run 已完成且原执行只产生一次效果。重开保留完整答案与原命令摘要，首个原命令 GET 丢回执，第二次仍只查原 ID。冷进程零答案 POST，原选中会话保持。暖、冷两次均确认本次 Service 退出。 [双 Main 实窗复验](../test/isolated/answer-journal-electron.test.ts)

原答案随整份一致私有 SQLite 由[维护 v7](../../../packages/agent/src/maintenance/README.md#原人类答案请求的独立离线资产)保存、inspect与恢复；新Core Store保旧UI身份，不升级为热权利。纯/实际Node组合13项164断言、相邻8文件38项358断言和真实后页/双Main2项6条Bun断言是各自独立范围，冷Main专项1项3条Bun断言另有真实driver内部断言。丢回执hook转发实际SDK后丢响应，不能冒称物理socket破坏。独立资产的持久理由见[原答案决定](../../../.agents/notes/implemented/architecture/2026-10-04-original-human-answer-intent-assets.md)。

## Native Provider 与下一次模型选择

提供商保存期间，新增表单的底部保存按钮或已有连接的页首保存按钮显示加载圆环。确认删除后，原连接的更多操作按钮显示加载圆环。Main 的 `submitting` 仍参与写入互斥。提交失败、结果待确认和后台核对提示通过 [NativeToast](../src/native-message.tsx)显示在设置对话框内，避开表单滚动区域。未决操作的 Toast 保留至原提交核实，每个未决结果可独立查询。字段校验和目录获取失败保留在表单控件处。收到已应用的提供商或模型移除回执后，按命令 ID 提示一次成功。删除受阻原因在窗口级弹窗关闭后通过 Toast 显示。[表单回归](../test/isolated/native-provider-settings-dom.test.tsx)在保存未返回时注入 Main 的 `submitting`，核对单次写入、按钮忙碌、Toast 的出现条件和原回执查询。

Windows x64／Bun 1.4.4／Electron 44.3.0，`cb2486cbe` 加工作树，使用隔离开发窗口和本机服务验证先拒绝保存、关闭失败 Toast 后重试成功，再打开删除弹窗、按 Escape 取消和确认删除。547 个保存忙碌帧中没有额外提示，表单内容高度保持。删除弹窗显示 48 个关联模型的数量，省略模型名称，初始焦点在取消。Escape 后配置原样保留并聚焦原删除按钮。确认后原连接和模型配置移除，列表更新并聚焦新增。默认模型、定时任务引用和结果未知由表单回归覆盖。本机原始证据已缺失。

[提供商表单](../src/native-provider-settings.tsx)显式查询时，通过 [Main 目录读取](../electron/provider-settings.ts)以当前 Store、原读取集、连接地址和所选凭据调用现有 Service discovery API。Main 只返回模型 ID，不创建保存意图，也不写入凭据或 JSONC。改地址、改凭据、切换或关闭表单会取消对应读取。Main 按读取 ID 取消，renderer 不接收迟到的结果。“更新模型列表”合并新 ID，“添加模型”中的目录单独滚动，勾选与手填共用同一个输入框。保存仍走原提交路径。相关回归见[表单](../test/isolated/native-provider-settings-dom.test.tsx)、[Main](../test/native-provider-settings.test.ts)和[真实 HTTP 查询](../../service/test/isolated/provider-settings.test.ts)。

Windows x64／Bun 1.4.4／Electron 44.3.0，`cb2486cbe` 加工作树，通过 `runDevelopmentDesktop` 在隔离用户目录启动实窗，以本机 HTTP 服务依次返回拒绝、48 个模型和待取消响应。逐步核对读取中、失败保留草稿、重试后的完整滚动列表、勾选位置、关闭取消远端读取、重开无旧结果，以及保存只写入选定模型。已有连接重查会预选已保存的模型，保存没有再次请求目录。验证范围为开发窗口和本机服务，不含公网套餐和系统凭据库。本机原始证据已缺失。

[服务商预设](../src/native-provider-presets.ts)是 [Provider 新增表单](../src/native-provider-settings.tsx)的本地数据，品牌目录合并同品牌的地区、套餐和 API 选项，表单保留各自的地址、默认协议和凭据提示。本机推理预设默认免密，Azure 和 Cloudflare 需要填写账号专属地址。仅建立模型连接不会向搜索服务发请求，搜索候选由配对 Service 判定。新增模板沿已有 `compatible` family 提交，只保存实际连接和模型；模板 ID 不进入 IPC、Service 或配置文件。通用 `/models` 未确认或需按账户套餐选择模型的新增模板要求在保存前通过目录更新、勾选或手填加入模型 ID。适用范围和官方接入参数见[手册](../../../docs/handbook/features/models-and-configuration.md#服务商预设与套餐)；[表单回归](../test/isolated/native-provider-settings-dom.test.tsx)核对普通 API 切换到套餐、清空上一条草稿、手填校验焦点及原格式保存。

小米 MiMo 的按量 API 与 Token Plan 并列在内置 OpenAI、DeepSeek 之后，均默认 Responses。套餐可选中国、新加坡和欧洲集群，密钥提示区分按量、个人和团队套餐。按量模型目录含语音模型，两个预设都要求用户勾选或填写实际要使用的模型 ID。

2026-11-13，`85088d9b8` 加本次工作树，Windows x64／Bun 1.4.4／Electron 44.3.0 的普通开发窗口观察：新增右栏显示原连接列表，预设菜单可用 End 滚到末尾；Kimi 普通 API 编辑名称后切 Kimi Code，草稿、地址和协议正确重置；OpenCode Go 显示新订阅地址，Escape 恢复新增按钮焦点，重开是新的 OpenAI 表单。实窗未保存或调用远端；保存、关闭后原提交核对和已知失败恢复由原表单及 Main 回归覆盖。

切页时，[模型选择器](../src/native-model-picker.tsx)只为当前有效页面发起目录读取，离开后使在途成功和失败回调同时失效。[Native 导航](../src/native.tsx)每次切换都以 `pendingSessionId` 锁定目标，选择或草稿失败后标题、阅读 key 与加载状态仍属于该目标。直接冷切换可在隐藏且只读的状态保留原布局；定时任务／缓存返回撤下旧业务 selection，使用目标自己的完整展示快照。目标选择、权限、模型和草稿准备完成后以一个 frame 接管，草稿失败在发布前退出。准备失败及重试期间，Main 状态通知更新全局事实并保持原选择暂停，不能绕过此边界发布半套目标会话；更换目标沿原 nonce 拒绝晚结果。从新对话准备页快速替换目标仍保留该准备页自己的草稿与节点，直到准确目标接管。同一会话返回也重新核实，页面读取与可见选择器通过 `NativeModelSnapshots.prepare` 合并准确相同 bridge／generation／Store／Session／选择代次／配置修订的在途读取；已完成读取不作资格缓存。真实目录失败继续显示并撤销发送资格，不在 IPC 层吞掉未知错误；设置保存、原读取集校验和 Main 取消语义保持。

缓存显示不等待上述确认：[Native](../src/native.tsx)用现有有界 `NativeDisplayCache` 保存当前会话已核实的 `CachedComposer` 纯展示事实，包含草稿、实际模型／effort、审核方式、发送／停止标签、排队摘要与用量；按 bridge／generation／Store／配置修订隔离，目标必须仍在目录且 Workspace 匹配，真实权限、历史或模型失败撤销健康快照。选择器 `onReady` 同时交付独立的 `NativeModelPresentation`：`settled` 表示目录读取已结束，`display` 只代表已核实的成功展示，发送资格继续使用原 `ready/choice`。未选模型及没有审核标签也可构成完整展示，缓存保留其真实空态，不补默认模型或权限标签；真正读取／路由错误没有健康展示快照。选择资格 identity 包含配置修订；可编辑目标的首次整页呈现还须等待同一 identity 的模型读取结束，失败以真实错误结束等待，交互／只读页面不等待不存在的模型输入组件。返回时只读输入区先随原 `ConversationCache` 正文一起恢复，附件与浏览器注释沿目标自己的本机 scope；所有回调、队列及编辑操作被关闭。选择器的 `preview` 只绘制标签，不发目录 GET、不清真实目录缓存，也不能回报 ready；[环境信息](../src/native-environment.tsx)的 `preview` 只定位展示缓存，不能成为读取 scope 或控制依据。原正文8个非当前项、容量／节点限制、滚动和展开保留保持；缺少完整配对缓存时才进入统一加载，`SessionPage.synchronizePresentation` 等目标历史与首轮结构完成后一并显示消息和 footer，前置 layout effect 在恢复阅读前确定 footer 占位。普通刷新不重新隐藏已有页面，完整大正文、图片与用量仍异步读取。显示缓存、当前读取及写入资格分离，不增加公开调试开关或协议版本。

原定时任务窗口中记录的瞬时 `native_request_failed` 可由“旧选择器挂载读取→Main 目标选择取消旧 GET→旧回调发布错误”复现；该页面生命周期现由[模型选择器回归](../test/isolated/native-model-picker-dom.test.tsx)和[完整外壳回归](../test/isolated/native-session-shell-dom.test.tsx)覆盖。定时任务[页面桥](../src/native-scheduled-tasks.ts)对列表成功、失败和操作回包统一核当前请求序号，旧列表错误不能盖过后续成功，旧操作回包不能覆盖更新列表。原操作已成功但回包被后续读取取代时，仅重新读取列表，避免较早的 GET 漏掉刚完成的保存；补读失败保留列表错误，不将原操作重新提交。[Hook 回归](../test/isolated/native-scheduled-hook-dom.test.tsx)继续核模型错误独立恢复、原创建身份及零重放。

2026-11-07，`b1799dbff` 加本轮修复，Windows x64／Bun1.4.4：最初六份完整 DOM 回归241项及列表补读 Hook 5项69断言通过；隔离 Chrome156 深浅主题各15阶段、593连续帧的原原样本没有断言模型／权限归属，不能证明整页状态一致。用户随后反馈发现模型／权限闪现、消息与输入区不同步及缓存延迟；第一次同步候选的887帧虽无消息／footer错帧，仍让缓存返回等待后台确认，该候选不能取得缓存行为验收。后续修正保留即时缓存，并将模型、权限、草稿、成对可见性和每帧阅读位置加入现有场景；原失败及中间候选证据保留，最终验证记录以下方实际结果为准。本机原始证据已缺失。

最终缓存修正：以 `bun test --parallel=1 --max-concurrency=1` 执行页面、正文缓存、滚动、模型选择器、Native外壳、新对话、会话导航及定时任务Hook八个完整文件，231项／5381断言通过；截图复核发现只读预览漏附件按钮，补齐后外壳整文件24项／428断言重新通过。最终 `bun run apps/desktop/test/session-shell-browser-runner.fixture.ts --model-navigation` 使用生产组件和编译样式，Chrome156.0.8078.80／1280×850／深浅主题各20阶段、合计937连续帧及40张阶段图通过，并逐步观察选择→模型→草稿→历史→可操作、快速替换、真实失败与恢复。完整缓存的A在Main选择及模型等待阶段已显示自己的消息、五行草稿、模型和审核方式，输入仍只读；A所有可见帧scrollTop均140、composer顶边均615px，模型按钮左边均414.5px，附件入口保持。冷B等待时消息和输入区同隐，首次可见时成对出现；逐帧按实际标题核模型／权限／草稿归属，零跨会话状态、重复消息、欢迎闪现、`native_request_failed`、页面异常或模型／任务提交。真实目录错误仍增加错误说明并暂停发送，重新进入核实成功后恢复。多行草稿按实际行节点检查，避免 `innerText` 为段落边界补换行造成误判，编辑器源码未改。全仓6438文件／九项目类型、15份代码Biome、文档结构／影响、统一边界及测试归属检查通过；发布和跨包执行合同核对无变化。本机原始证据已缺失。

随后用户指出模型／思考／权限控件残影，当前 Windows 开发 Kite 窗口的直接会话往返实际复现：加载图标已出现、Composer 背景已隐藏，旧权限文字和附件按钮仍在原位置。原937帧只检查 Composer 父层可见性，不能排除子控件自身继续绘制。[SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx)现为待呈现消息及 footer 同时设置 visibility 与父层零透明度，阻断按钮 `transition-all` 对继承 visibility 的过渡；原布局、控件节点、缓存、模型／权限状态与准入均保持。[现有浏览器场景](../test/session-shell-geometry.fixture.ts)增加隔离 `--composer-handoff`，按子控件实际 visibility 和祖先透明度逐帧核绘制，覆盖冷页直接切换、完整缓存返回及四种控件浮层。修前浅色389帧中26帧仍绘制旧控件，修后 Chrome156.0.8078.80／1280×850 深浅主题合计807帧、59个准备期帧均无子控件残影，缓存返回没有新增准备期，跨会话残留浮层和页面异常均为0。命令为 `bun run apps/desktop/test/session-shell-browser-runner.fixture.ts --composer-handoff`，当前开发窗口热更新后也逐步观察两个原会话的加载、就绪、反向切换和原页恢复，准备期残影消失，控件正常接管；未提交任务或修改模型／权限。页面、正文缓存、滚动及Native外壳四个完整文件56项／2037断言、全仓类型、定向Biome、文档与原边界门禁通过。此补验覆盖当前 Windows 开发窗口和隔离浏览器，不扩展安装发行或其他平台资格。本机原始证据已缺失。

同日整体切换排查补齐直接冷切换的失败锁定，以及未选择模型／没有权限标签的完整缓存展示。新增外壳反例先复现返回B仍保留A草稿、选择／草稿失败后标题退回A；修后由全部导航共用 pending 目标边界。模型选择器将展示、读取结束和发送资格分别交付；配置修订参与资格 identity，冷页等模型读取结束后与历史一起呈现，真实错误也结束准备。已核实的权限标签或缺席只作为 `displayedPermission` 保留，操作仍以真实 `composerPermission`、权限读取和历史准入为准；历史重读不补出原本不存在的审核标签。现有无标签历史回归另核原DOM、工具展开及新完整消息在元数据等待期间继续接管，未将缓存命中改为等待后台读取。

最终在 Windows x64／Bun1.4.4 以 `bun test --parallel=1 --max-concurrency=1` 执行外壳、模型选择、新对话、导航、草稿、历史呈现、投影、历史读取／缓存及共享页面／缓存／滚动／选择器／编辑器14个完整文件，315项／6708断言通过；首次广测的本机HTTP集成在受限账户报 `network_outcome_unknown`，原记录保留；允许本机端口后投影整文件24项通过，最终完整组也全绿，测试使用固定Model／Tool而非外部模型。全仓6438文件／九项目类型、定向Biome、文档结构／影响、统一边界及测试归属检查通过。`bun run apps/desktop/test/session-shell-browser-runner.fixture.ts --session-audit` 使用生产组件／CSS、Chrome156.0.8078.80／1280×850，在深浅主题分别核已选模型、未选模型、无权限标签和输入区浮层八组，合计4023连续帧／455个准备期帧及148张阶段图；模型和高／轻度思考、权限、五行草稿、消息ID、滚动与footer几何逐帧一致，准备期子控件绘制、跨会话状态、重复消息、欢迎闪现及页面错误均为0，目录真实失败及恢复保持。当前运行的 Windows 开发窗口另观察跨项目冷页、已选／未选模型缓存与定时任务往返，消息和输入区一起恢复、标签保持各自状态；未修改模型／权限或发送任务。以上覆盖本轮开发交付，安装发行和其他平台资格保持原范围。本机原始证据已缺失。

[模型输入目录集成](../test/native-model-input.test.ts)用 205 次有正文的本地固定回复验证分页。只返回结束事件会触发空回复重试，不能用来构造一轮一条请求的样本。该用例不访问远端模型。

[提供商设置](../src/native-provider-settings.tsx)通过封闭 IPC 交给 [Main](../electron/native-ipc.ts) 打开[窗口级确认](../electron/native-global-dialog-host.ts)。独立弹层只接收从当前观察提取的连接名称和模型数量。Main 在确认返回后核验原观察和引用，再由现有保存路径复核并提交原删除操作。[Provider DOM](../test/isolated/native-provider-settings-dom.test.tsx)覆盖取消、过时确认和引用受阻 Toast，[窗口级弹层 DOM](../test/isolated/native-global-dialog-dom.test.tsx)覆盖精简文案。默认引用的调整方式见[模型手册](../../../docs/handbook/features/models-and-configuration.md#配置范围)。

2026-11-13，Windows x64／Electron 44.3.0 普通开发窗口，隔离 Profile 与本机模型目录验证常规只保留两项设置。窗口级弹层遮罩从应用内容区原点覆盖 1100 × 782 px，根视图暂停交互。弹层初始焦点在取消，正文只显示 48 个关联模型。Escape 后保留配置、返回原删除按钮；确认删除后列表清空、焦点回新增按钮。另用隔离配置建立默认模型引用，确认后关闭弹层并显示简短 Toast，连接和配置保留。原生窗口合成图核对自绘菜单同时被遮罩，本次相关设置、Main、弹层测试 143 项通过。本机原始证据已缺失。

会话首次实际 Run 后，[模型选择器](../src/native-model-picker.tsx)从原有序 View 的首 Run 封存配置读取 Responses／Chat Completions 协议，只在原列表提供同协议候选，通过 `modelSelectionHint` 给搜索框右侧的信息图标提供“仅显示当前对话可用的模型”提示。同协议模型与连接仍可选择，effort 从下一轮生效，活动 Run 保持原值。首次实际 Run 前不限制协议，准备拒绝没有 Run 时也不提前绑定；首配置无法核实或原所选路由协议已变时保留当前标签并明确不可用，不跳到晚 Run、不静默回退另一协议。Core 视图额外保留最早实际 Run，超过200轮及冷重建同样有效；恢复后的旧 Store 出处由原准入 View 保留。服务端独立校验归[Service owner](../../service/README.md#会话模型协议)，不以客户端过滤代替准备守卫。

若 Service 只返回 `none` 一档，[会话选择器](../src/native-model-preference-bridge.ts)保留「关闭」，连接偏好的档位列表不能再过滤掉唯一可用选项。这适用于官方 OpenAI `gpt-6-luna` 的 Chat Completions 工具请求。保存的协议与历史 Run 不变。

2026-10-24，macOS arm64 的独立合成 HOME／Profile，普通 development Main、真实配套 Service 和生产 renderer（`testDiagnostics:false`）完成协议实际窗口验证：首 Run 前可选 chat-a／chat-b／responses-a，Chat 首 Run 后仅两个 Chat 候选；明确选择 chat-b 和 high 后，第二次实际请求仍走 `/chat/completions`，wire 采用 chat-b／high。新对话再次提供三项，实际选中 responses-a，未发送该准备输入。125个连续过程帧保留两轮用户／回复顺序及实际档位，Renderer 零页面错误；没有外部 Provider 或真实凭据。直接 API 的双向拒绝与冷重建由上述 Service 回归负责，不把此窗口证据外推安装包或其他平台。本机原始证据已缺失。

普通 Native 回复沿共享 `autoRead` 自动获取原已保存的完整正文；没有“回复预览”“完整回复”标题、查看／收起／重新读取按钮或原始 Tool calls 区。SDK 与组件完整身份／EOF／SHA／字节校验继续保留，核实后才出现原全文复制资格；真实读取失败保留原文并说明失败。[正文 reader](../src/native-model-output.ts)按同一 bridge 的输入／输出类别分别串行读取，符合 Main 每类单 lease 的边界；排队时取消不打开或关闭其他读取，失败结算后后续消息仍可读取。旧历史、缓存返回和新回复均走同一组件，不新增 Runtime 请求链。对应[共享正文](../../../packages/ui/test/model-output.test.tsx)、[有限 IPC](../test/native-model-output.test.ts)、[Native 缓存](../test/isolated/native-model-output-cache-dom.test.tsx)、[整轮复制](../test/isolated/native-child-copy-dom.test.tsx)和[Web 原来源恢复](../../../tests/isolated/unified-agent/restored-web-model-output.test.ts)覆盖大正文、并发读取、暂停／迟到隔离、复制撤销与零业务重放。

2026-10-24 当前 macOS 普通开发窗口（测试诊断关闭）实测：原用户“打招呼”历史直接显示完整回复，无多余标题／按钮；新会话采用本机连接的 `gpt-6.1-sol`，读取本机 Max 档，真实拖动至高后三处标签一致，实际 Command 与 Run 冻结配置均为 `high`，真实回复 `AUTO_FULL_REPLY_OK` 完成。完整退出重开后恢复高档位，255帧观察仅一条用户／助手消息、完整复制可用且零正文控件，原命令仍只有一次提交。不代替安装包或其他平台 UI 资格。本机原始证据已缺失。

同日本轮使用独立 HOME／Profile／Electron 数据目录、真实本机登录与 `gpt-6-luna/low` 完成6轮实际请求。首轮、跨轮验证码和停止后新发送成功；实际输出中停止结算为 `cancel_requested`。工作区文本 `read_file` 两次携带 PDF 参数失败，明确纠正后的5次同参失败触发 `repeated_tool_failure`，文件任务未完成。初次隔离 HOME 缺少用户配置父目录时，原命令在 Model 派发前被拒绝，补建测试目录后才继续；原拒绝记录在后来回复下方显示且冷重开投影变化，问题仍保留。12次 Model 中11次回传65561输入／340输出／4224缓存输入 token，取消请求未回传用量；不把这些值称为完整账户总耗用。原驱动的取消状态等待和未成功文件标记断言没有全绿，实际取消、完整持久正文和冷读由独立只读核验补证。原本机原始证据已缺失。

正文按钮与并发读取修复后，在上述真实历史上重新构建普通 Main／生产 renderer、真实 paired Service，连续两次冷启动及切走返回均自动读完4份正文并恢复4个准确复制入口，180个过程帧没有正文重读按钮或读取错误。两次正常退出均为0，读取前后 Command／Run／Execution／Message／MessagePart 完全相同，没有新增模型或工具派发；证据位于同目录 `fixed/`。共享正文、有限 IPC、缓存及子详情复制4个完整文件26项／302断言通过，UI／Desktop类型、定向Biome、文档、边界与测试归属检查通过。相邻模型输入文件的两个有限 reader 用例通过；205请求目录用例在正文读取前选择会话时报 `native_selection_changed`，串行复跑及原 reader 对照均复现，未把该项称为通过，也未扩张本次修复。这些证据限当前 macOS 开发客户端，不代替安装包、完整默认回归或跨平台资格。

随后修复 [Responses 函数工具可选参数](../../../packages/ai/README.md)和 [PDF 参数说明与失败恢复](../../../packages/agent/src/tools/files/README.md#会话文件与-pdf)，同日以独立 HOME／Profile／Electron 数据目录、普通 Main／生产 renderer（`testDiagnostics:false`）、真实 paired Service 和本机 `gpt-6-luna/low` 重验：首轮采用原失败提示读取工作区文本，实际调用只含 `path`；第二轮改动文件中未出现在提示里的随机值，再明确读取第3行，实际采用 `start_line=3/max_lines=1`。两个 `files.read` 均仅执行一次且成功，未混入 PDF 参数，最终回复与各自真实文件内容完全一致。两 Run completed，4次实际 Model 回传23203输入／78输出 token；438个过程帧保用户／工具／回复顺序、两条完整正文、空输入、零正文错误或重读按钮。完整退出重开后两条正文及复制恢复，Command／Run／Execution／Message 没有变化；两个窗口正常退出0、页面错误0。此前失败保留原记录；此次验证限定当前 macOS 开发客户端及两种文本读取，不外推实际 PDF 视觉模型、安装包或其他平台。本机原始证据已缺失。

自动发现的本机连接在提供商详情标明“自动接入”。模型启停和上下文逐项设置，思考强度按连接统一选择，桌面设置不提供全局默认模型入口。Main 和 Service 独立校验连接的只读身份与保存意图。Renderer 只收到非秘密的连接与模型事实，凭据和账户原文留在私有绑定。[Service 本机凭据与模型绑定](../../service/README.md#本机凭据与模型绑定)。

提供商目录现在平铺真实连接及自动发现的本机只读连接，四个手动协议族仅作新增模板；名称与稳定连接 ID 分离，同模板/同地址可多实例。新增和编辑使用 settings shell 最右的 `RightSidebar`，保存失败留表单，成功且刷新完成后关闭。删除使用窗口级确认，成功后焦点回新增入口。迟到回执不覆盖新表单。Main 从 Service安全快照复制模型/默认引用，并只从本机私有库读取关联定时任务与未结束运行名称。删除在提交前重读任务引用，确认发布后按[调度规则](background.md#native-定时任务)解绑任务，不撤销 Vault 秘密。Native caller 将提供商写入与定时任务保存/启用串行，未知删除期间禁止新增任务引用，冷行仍只查原 GET。该保护不宣称能阻止非参与式外部编辑器或其他客户端修改用户 JSONC。

[Provider DOM](../test/isolated/native-provider-settings-dom.test.tsx)、[Main/IPC](../test/native-provider-settings.test.ts)和[真实HTTP](../../service/test/isolated/provider-settings.test.ts)覆盖列表/CRUD、旧配置、删除保护、重复点击和未知原回执；隔离 Linux Electron 预览使用无凭据本机测试配置，不代表付费服务、系统 Vault、正式完整构建或三平台发行资格。

[Provider 面板](../src/native-provider-settings.tsx)和[模型选择器](../src/native-model-picker.tsx)是正式 Native renderer 消费者；Main 的[Provider manager](../electron/provider-settings.ts)沿公共 Client/Service 管理接口固定原 Store/generation、用户观察 readSet 和封闭的 Provider 操作。renderer 只持安全连接/模型事实，不取得路径、credentialRef 或 opaque revoke authority。四类明确 family，列表非空时按给定名称保存，允许留空时可在保存中发现；切换/关闭清未保存密钥与字段，局部必填/URL 错误聚焦，提交后密钥清空，等待/未知跨关闭保留。凭据与配置结果分别显示；已发布后的刷新失败保原结果，原 GET 的 applied 刷新输入选择器，不重绑定迟到面板。新模型默认禁用，新建连接或给已有连接新增模型时可显式选择启用与上下文长度。已接入模型的开关失败时恢复原值。已有连接模型列表支持批量新增和逐行删除；删除保持详情页，仅移除该模型及其本地偏好，关联的旧角色引用和定时任务按被删模型身份解除绑定。

[Native 设置壳层](../src/native.tsx)在设置内容列显示[提供商目录](../src/native-provider-directory.tsx)或当前连接表单。按照[配置编辑交互约定](../../../docs/handbook/clients/desktop/README.md#配置编辑交互)，新增和编辑均在原内容列完成。[表单样式](../src/native-provider-editor.css)复用设置主题，新增页标题直接接预设、名称、协议、地址和凭据，底部操作固定，窄窗按单列排列。

新增表单聚焦服务商预设，编辑聚焦名称，新增模型行聚焦模型名称。删除沿用窗口级确认弹窗。关闭、取消或 Escape 恢复原列表按钮焦点，删除成功后返回新增按钮。直接提交或原提交查询确认 applied 后共用刷新并收起原面板的流程；仅当前身份、编辑代次和原目标仍匹配时关闭，验证/保存/刷新错误保留表单；提交仍立即清密钥，未知提交跨面板关闭保留且只能查询原提交。首页模板可预填新增表单，在表单内也能切换服务商预设。列表和编辑栏均不展示历史提交结果、技术详情或内部 ID，成功后更新目录，新增连接或模型时进入对应提供商详情；失败及结果未知仍保留必要反馈。结果未知时显示精简提示与“查看结果”，跨提供商或数据源的未决更改仍可查询；原内部账本和写入锁不变。关闭时清理读等待状态；读取开始即废止旧写观察，取消读取后需重新刷新才可保存；编辑版本隔离迟到保存/刷新，不关闭或重绑定后来选择的编辑器。切换分类或 Store 卸载原面板并保留原提交语义。

[Provider DOM](../test/isolated/native-provider-settings-dom.test.tsx)核 portal 归属、表单语义、成功关闭、失败保留及迟到结果；[完整 NativeDesktop DOM](../test/isolated/native-new-conversation-dom.test.tsx)核实际设置壳层的最右侧宿主、Escape 分层、分类退出、焦点及原会话草稿不变。测试断言与实际运行结果仍分别记录，不能据 DOM 测试宣称系统凭证库或真实付费模型已验。

2026-10-16 Linux 云端开发窗口（Bun 1.4.2／Electron 44.3.0）已从普通用户菜单检查列表、OpenAI Responses 表单、模型区域、空凭据错误聚焦，以及亮暗主题与窄窗口。提供商 DOM 5 项／80 断言与 Main 3 项／40 断言通过，Desktop typecheck 通过。默认 workspace build 在既有 `linux-shell-init.c` 的未使用 write 返回值警告被 `-Werror` 拒绝；仅本地预览构建使用保留警告的 `-Wno-error=unused-result` 编译包装，未修改该源码或仓库编译规则。没有真实 key 输入、凭据库写入、远端模型发现或付费请求；此证据不代表正式制品、完整回归或跨平台资格。

[配置原意图](../electron/configuration-journal.ts)在首次热 POST 前 FULL 保存非秘密原 input 与 safe state。[PrivateData](../electron/private-data.ts) DB15 使用 configuration_intents(command_id,state) 与 model_routes(store_id,session_id,model_id)。前者最多128行/16MiB、原 input 不可替换、终结才删除，坏行保字节并拒绝写。Provider 与模型设置共用原 Store 未决门禁。冷行只允许原 ID GET；当前Store的模型／提供商设置页可自动核对这些未决项，不持有secret、不自动POST，也不补造旧热scope或续写proof。已存未发布的 opaque reference 只留 Service/认证 SDK，Main 不投影它到 renderer。

只有持久化开始或排队输入的完整意图后，才按 Store 和会话记录模型 ID。查看设置或打开新会话不会绑定模型。临时档位留在当前页面的会话状态中，换模型时沿用当前显示的可用档位，刷新后从已保存的来源恢复。

[模型选择器](../src/native-model-picker.tsx)只列出已启用、配置完整且符合会话协议的模型。用户的明确选择优先。已有会话依次读取保存的模型、分叉来源和可核实的定时任务首轮模型。新对话只在没有有效记忆时从未选择状态开始。原选择失效时需重新选择。自动标题与内置自动审批使用任务开始时绑定的模型，客户端不提供额外用途选择。详见[模型与配置](../../../docs/handbook/features/models-and-configuration.md#会话标题与自动审批的模型)。

档位依次取手动选择、[同一会话中匹配模型的轮次快照](../src/native-model-preference-bridge.ts)、分叉来源，再取模型配置。缺省使用 `medium`，目录不支持时使用最低可选档位。保留已存的 `none` 与 `minimal`。其他历史档位不可选时仍显示原值，改选可用档位后才能发送。

[主输入](../src/native-input.ts)保存新轮次或后续输入的模型和档位。[引导发送](../src/native-input-queue.ts)使用点击时的选择，已派发的请求按原配置结算。核对同一轮内的模型切换时，通过 `getRunAtSettledExecution` 取得每次执行当时的配置，分别核对原始输入和实际请求。

[选择器](../src/native-model-picker.tsx)在首条消息、重试或后续普通输入提交给桌面宿主时，按 Store 记住发送时的模型 ID 和实际档位。手动选模和调档只更新本次选择，发送前校验失败不写入偏好。写入不等待回执，后续失败、拒绝、撤回或迟到的回执均不改写记忆。仅新对话读取这份偏好，缓存只用于展示，当前目录核实后才允许发送。已有会话仍按自身记录恢复。偏好读写失败不阻止手选或发送。[桌面偏好](../src/native-model-preference.ts)通过 preload 交给 [Main](../electron/model-preference.ts) 在用户数据目录的 `last-chat-model` 下原子保存，独立于渲染页面地址。无宿主接口时使用同源存储，不导入旧推荐记录。新建定时任务仍要求明确选模。[实窗回归](../test/isolated/native-model-preference-electron.test.ts)验证未发送不写入、发送后退出重启和切换数据源。以下旧版推荐测试只记录历史行为。

2026-11-05，`161f96cb6` 加本次未提交修复，Windows x64／Bun1.4.4／Node24.15.0／Electron44.3.0：`bun test --parallel=1 --max-concurrency=1` 运行上述持久化与 IPC、选择器 DOM 和[主输入](../test/native-input.test.ts)共40项／435断言通过；以准确 `./apps/desktop/test/isolated/` 路径定向运行[新对话](../test/isolated/native-new-conversation-dom.test.tsx)与[冷页面准备](../test/isolated/native-session-shell-dom.test.tsx)的模型门禁、已存 Session 路由和迟到隔离7项／95断言通过。`bun test --parallel=1 --max-concurrency=1 ./apps/desktop/test/isolated/native-model-preference-electron.test.ts` 真实窗口通过：沿生产 Picker、共享样式、沙箱 preload 与实际偏好 IPC 选择非默认 B／Ultar，进程正常退出0后换页面端口重开，空 `localStorage` 仍恢复同组设置；其他 Store 为空，返回原 Store 再恢复，第二进程正常退出0。逐步核对浮层、七张过程截图和222帧记录，目录读取期间禁用、恢复后可选，只有一个选择器，零页面错误和保存错误；此为隔离模型目录与实际 Electron 持久化验证，不启动 Service 或模型，不代表完整安装、其他平台资格。扩大整文件检查另有3项输入失败提示问题，修改前模型源码对照同样失败；Main 生命周期的4项 Windows 浏览器租约测试仍因未提供 automation host 失败，其平台分支未改。它们不计为本次通过项。本机原始证据已缺失。

2026-10-25，`852f665b0`加本次推荐偏好修改，Windows x64／Bun1.4.3：`bun test --parallel=1 --max-concurrency=1`执行[选择器DOM](../test/isolated/native-model-picker-dom.test.tsx)与[主输入](../test/native-input.test.ts)，33项／363断言通过，覆盖浏览器存储受限、损坏内容保留、推荐失效回退、跨会话隔离与实际输入冻结。Desktop typecheck、定向Biome与文档检查通过。沿[会话文件隔离页面夹具](../test/session-files-browser-runner.fixture.ts)临时配置两个模型与两个项目，逐步观察选择非首项、调整Ultar、另一个项目新对话和页面刷新后的相同组合；已有会话仍保留自身选择。该页面使用真实Native renderer与隔离Main／Service，私有UI端口为测试替身；不代表安装版、其他平台或真实外部模型资格。 此为合并前的验证记录，其中无有效推荐时回退首项的行为已由当前“选择模型”门禁覆盖。

没有有效模型时，[选择器](../src/native-model-picker.tsx)显示“选择模型”，按钮和回车都不能发送。已有普通会话缺少保存的模型 ID 时，不从任意历史轮次猜测模型。刷新模型目录也不会触发选择。

当前连接的工作区目录确认后，才能读取新对话草稿与模型。切换范围后忽略旧结果。草稿未核实时保持只读，暂态失败允许有限重试，再次点击“新对话”可重新读取。重读时比较原草稿身份、修订和内容，冲突保留两份，并阻止自动保存、发送和退出确认。

2026-10-25 的 DOM 与隔离浏览器验证覆盖首次未选、手选零写入、旧会话恢复和深浅主题的窄宽窗口。DOM 夹具针对零尺寸裁剪值使用等价的 CSS 回退，保留关闭还原断言。真实布局由浏览器夹具核对，未涉及安装版或付费模型。

正式输入区在[模型与思考浮层](../../../packages/ui/src/desktop/ModelEffortSelector.tsx)同时展示可搜索的提供商分组和玻璃方钮滑块。Native 仍负责准确目录读取、作用域与迟到隔离、路由及就绪门禁。列表按实际 Model ID 选择，同一提供商内同名模型显示 ID。Service 提供 `low/medium/high/xhigh/max/ultar`，按提供商连接的勾选范围从「轻度、中、高、极高、Max、Ultar」展示可用项。只有一档时直接显示这一档。浮层不显示配置默认／关闭思考按钮，也不把档位写成“默认”；底部档位、模型按钮摘要和滑块的无障碍值显示同一具体档位；选中模型后始终解析具体档位，不保留“未指定”：配置缺省时默认medium，稀疏目录不含medium时采用最低可选档位。档位、摘要、滑块与onReady交付的新输入使用同一最终值，未操作滑块也会显式携带配置／默认档位；松手不重复提交同一变化。已有会话按当前选择、上次实际使用值、模型配置依次解析，新会话按当前选择和模型配置解析；设置子集后跳过不可选的旧档位，未设子集时旧 none/minimal 继续可读，换模型时将当前已解析的档位与目标模型 ID 一起传给输入区，目标连接或模型不支持该档位时向下选择最接近的可用档位，无更低档位时再按目标模型解析。观察事件或临时 effort 不触发重复目录读取。[隔离 DOM](../test/isolated/native-model-picker-dom.test.tsx)核 DeepSeek 滑块与 Ultar、准确同名路由、稀疏档位、旧 none 配置、两按钮缺席及迟到隔离；实际 [Model Settings 窗口](../test/isolated/native-model-settings-electron.test.ts)仍核活动绑定、原 CAS/丢回执、下一轮切换及冷读，历史输入和源码外候选结果见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-模型与思考选择器)。其他历史 Provider/Vault 窗口记录保留其原输入范围。

2026-10-20，Windows x64／Bun1.4.3，`5dba8a6b`工作树加本次会话档位恢复修改：`bun test --parallel=1 --max-concurrency=1`执行[模型选择](../test/isolated/native-model-picker-dom.test.tsx)、[主输入](../test/native-input.test.ts)及[共享浮层](../../../packages/ui/test/isolated/model-effort.test.tsx)，18项／199断言通过；Desktop `tsc --noEmit`、定向Biome与文档检查通过。Chrome155沿真实NativeModelPicker／Composer及生产样式核深浅主题、1240／360px、新旧会话的首次打开，并沿隔离Main夹具核完整NativeDesktop中A／B会话各自的“高／轻度”和新会话配置“中”，共10组通过。旧none/minimal与失效历史档位改选另由上述DOM回归覆盖；没有真实付费模型请求、安装版窗口或其他平台资格。

[原生候选回归](../test/isolated/native-provider-bundle.test.ts)与 [Electron 驱动](../test/native-provider-electron.fixture.ts)在 macOS 隔离配置中使用本机模拟服务，覆盖四类手动提供商、模型发现、引导发送切换、新会话首次绑定和保存回执丢失后的查询。新建 OpenAI 固定使用 Responses，驱动为其余三类连接选择同一协议，以符合会话首轮绑定规则。用例按原命令、执行快照和物理请求比对 7 个轮次的 8 次模型请求，另核对标题生成、凭据回收、服务退出和制品锁释放。

同文件的跨平台测试使用真实 SDK 核对四类连接发往本机的 Responses 请求、凭据和思考档位。Windows 上的这项检查不覆盖 macOS 钥匙串和完整 Electron 候选流程。两项测试都不验证付费远端服务、真实系统弹窗点击或签名安装。

当前 Provider／MCP 窗口夹具通过[自有 HOME 的钥匙串引用](../test/owned-default-keychain.ts)保留上述真实 OS 后端：只读查询 OS 用户默认钥匙串，在私有 HOME 建立引用，不复制内容或更改系统默认／搜索列表；只保存并精确撤销本例随机凭据。各窗口和 Service 的模型配置统一读取自有用户文件，不能再以 Profile 旧文件构造可用模型。实际 Run 恢复的丢回执旅程先用原 Command GET 确认应用，再关闭所属进程，配置必须保留准确同一工具与运行环境；不将 accepted 伪称恢复完成。整轮范围归[客户端 UI 收束](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-15客户端-ui-迁移缺口与回归收束)。

本轮当前原完整默认589文件/471原任务全部通过，runner exit0/drain815.977s，4009regular输入与Git前后相同；其中上述实际Provider窗口45573ms及原Model、安装、CLI/TUI、Context/后页/持久答复消费者均通过。原红、嵌套同名fixture、制品摘要和权限环境范围见[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-06native-provider-设置与下一次真实模型选择)；完整默认通过不代表完整V1.3、MCP设置或三平台资格。

私有库备份使用 [manifest v21](../../../packages/agent/src/maintenance/README.md#desktop-db15-与-manifest-v21)。恢复后按原 Store 核对设置请求、会话路由和 caller 请求，冷读不触发发送。

原意图、两个介质结果和临时选择的长期取舍见[已实施决定](../../../.agents/notes/implemented/architecture/2026-10-06-native-provider-intents-and-next-run-selection.md)。

## Native 公共扩展完整能力

Model 输入／输出、人工卡附件、后台子会话与扩展正文的 renderer 分片传输共用私有 [有限字节 reader](../src/native-body-chunks.ts)。它只核原 readId／kind、base64、64KiB 分片、offset 前进与准确 EOF；打开／关闭读取、原 scope／generation／selection、SHA 与 UTF-8／业务身份核验仍归各 reader。扩展保留格式无效与内容不完整两类原错误，不由字节复用授予额外读取或执行权限。[扩展 reader 回归](../test/isolated/native-extensions-dom.test.tsx)覆盖坏 base64、异读身份、零进展、提前／缺失 EOF 和原关闭归属。

[NativeDesktop](../src/native.tsx) 的隔离测试侧栏「会话工具 → 扩展能力」使用已注册目录、公共 `ActionInputForm` 和 `PublicViewCard`，通过固定 [协议](../src/extensions-bridge.ts)、[IPC](../electron/native-ipc.ts) 与 [Main 叶子](../electron/extensions.ts) 完成动作表单、原 Command／Execution 状态、注册 Query、完整通用结果和原结果动作。没有按参考扩展业务增加 Client／Service／内核方法；参考样本不进入默认装配。[扩展面板](../src/native-extensions.tsx)按需展开公共扩展表单及计划状态、交互设计的只读查询。内置审批、文件恢复、连接及浏览器等专用路径保留各自的接纳流程。原命令列表只附带扩展和动作名，输入正文不进入列表。已受理或运行中的动作仍可查原命令。完整诊断侧栏只在隔离测试制品中装配。

Main 从当前准入推导 Store／subject／Session／Workspace／contextSelectionId 与 generation／viewSelection／historyEpoch，冻结目录和结果观察。完整 JSON 经每块至多64KiB、准确 offset／EOF／SHA／fatal UTF-8 的 [reader](../src/native-extension-read.ts) 交付，没有全文配额或截断；最多两份在读 body，超界明确拒绝。只有完整 EOF 才取得该观察的动作资格；刷新、关闭和切换撤销观察，旧完整结果可保留供阅读，旧结果动作必须重新查询。Query、阅读和关闭均不提交 Command或取消业务。

动作沿原 [CallerJournal](../electron/caller-journal.ts) 的完整 intent、first／inflight 与现有 `caller_intents` 表；只有当前进程新成功准备的原对象可首次 POST。未知和冷申请只能明确查同一原 Command，重复调用不重发。Main核公开 Command原主体／scope／requestDigest与receipt指向的实际Execution／定义／版本，受理与终态分开；raw input不冒充prepared digest。泛型 caller.submit 对扩展只查询，不能绕过已读定义／原结果动作坐标。尚未确认终态的申请不能清除，明确新动作才产生新ID和用户填写的新业务身份。

Native局部 `NativeCallerCommandRequest` 增加公共 `ExtensionCommandRequest`，共享CLI／TUI五类Caller不扩大。首次保存申请使用 DB15 的 FULL 事务。恢复保原申请字节与 Store，foreign Store 或 subject 在 HTTP 前拒绝查回。准确格式和备份恢复见[维护说明](../../../packages/agent/src/maintenance/README.md#desktop-扩展请求)，取舍归[扩展调用决定](../../../.agents/notes/implemented/architecture/2026-10-09-native-public-extension-callers.md)。

[真实公共链](../test/isolated/native-extensions-main.test.ts)、[Main／journal](../test/native-extensions.test.ts)、[原组件DOM](../test/isolated/native-extensions-dom.test.tsx)与[安装版整窗口](../test/isolated/native-extensions-bundle.test.ts)分别核真实执行、持久权限、原用户入口及完整mini-review链。窗口只将参考扩展和可信分类在候选hash发布前显式装配，普通模型、权限保存、配对Service、Main／preload／renderer和sandbox保持正式实现；具体通过、失败和平台范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09正式-native-公共扩展完整能力)。它不代证任意外部扩展、旧writer运行DB9、完整PC或阶段退出。

## Native MCP 完整设置

[网络设置](../src/native-network-settings.tsx)位于侧栏最后的「数据与隐私」分组，排在「集成」之后。跳过 SSL 证书校验开关默认关闭，明确提示本地和远程应用、MCP 的凭据泄露风险。Main 校验当前代次、Store 和布尔值，保存后回读，切换配置不继承。

[MCP 表单](../src/native-mcp-add-form.tsx)不接受证书。Main 不探测证书或弹出信任确认，Service 在连接时执行统一 TLS 策略。显式 OAuth 与无需认证写入 auth，自动模式省略 auth。Bearer、API Key 和自定义敏感标头写入环境变量引用。

[自定义 MCP 表单](../src/native-mcp-add-form.tsx)按 STDIO／流式 HTTP 分开维护草稿，参数与变量／标头行共用增删组件，全部输入沿公共 Input、Button、Select。STDIO 提交独立 command／args／env／envPassthrough／cwd；HTTP 提交 url／auth／bearerTokenEnv／headers／headersFromEnv，切换类型不混用 URL 和命令。已知敏感键只允许环境引用，重复键、协议保留标头和控制字符在提交前提示；Main 在 journal 写入前复核同一有限非秘密声明，冷重开保留完整原操作且不重放。布局继续使用透明420px固定侧栏，内容独立滚动、底部操作固定，错误保留在所属侧栏。设置表单沿 Grid 固定宽度；不提供拖拽或键盘调宽。提供商和 MCP 重复新增保留现有编辑器、草稿和滚动位置；显式重开既有配置仍重新核对快照。浏览器14组深浅／宽窄窗口回归通过，。本机原始证据已缺失。

Main 的 MCP 输入校验只依赖 `@kite-ai/agent/mcp-entry` 独立纯校验入口，避免 config barrel 将 JSONC UMD 的动态相对 require 带入 Node CJS。2026-11-01 Windows／Node24.15.0 的[实际 Node 构建回归](../test/isolated/native-mcp-input-node.test.ts)先复现 `Cannot find module './impl/format'`，改用独立入口后1项6断言通过。完整 Main／preload／renderer 另构建并在独立临时 Profile 以 Electron44.3.0 启动，实际观察新对话、设置、MCP 读取与新增表单，无启动错误弹窗；此证据不代表正式安装发布资格。本机原始证据已缺失。

本次实际窗口检查后，关闭按钮按现有行为隐藏到托盘；测试 Main 随后单独终止，其准确所属 Service 经父 EOF 退出，四个 Electron PID 与 Service PID均确认不存在。此项只证明启动与界面加载，不计为正常退出链资格。

2026-11-01 Windows 新增表单验证：页面55项／322断言、Main13项／100断言通过；生产样式的8项深浅主题／500与1280px场景通过，覆盖完整两类字段、参数增删与顺序、独立草稿、公共控件样式、长表单滚动、受理后的锁定和完成收栏，以及既有失败提示归属。另逐步观察了输入、切换、滚动、受理与完成全过程。真实 Windows Node／官方 memory STDIO 与 HTTP 变量认证的结果和未取得范围归[Service owner](../../service/README.md#自定义-mcp-表单与启动配置)。本机原始证据已缺失。

[MCP 反馈投影](../src/native-mcp-feedback.ts)集中维护有限错误文案与确认失败的合并。同一 Store／来源的失败只保留一条当前摘要，新的确认成功不继续展示旧失败；主进程记录顺序与状态保持权威，本地回执只补尚未送达的 ID，不按 UUID 推断时间。关闭摘要只顺序清除其中准确的 confirmed failed 原 ID；未知或不可关联记录不并入失败组，当前有效请求按原 ID 查询或取消。HTTP 提示使用 Service 从真实响应状态码投影的有限错误类别，网络与认证错误按已知事实给出下一步，不按域名覆盖实际错误；未知原因不编造状态码、不显示原始响应文本。

[服务菜单](../src/native-mcp-components.tsx)只在 ready／connecting 显示“断开连接”；普通 failed 不显示断开。outcome_unknown、失效旧配置或仍持有旧目录 generation 时显示“清理连接”，继续提交原 disconnect 操作，配置损坏时的独立停止资格保留。失效配置的“重试连接”使用 reconnect，以先释放旧 owner 再建立当前连接，不反复提交会返回 connection_exists 的 connect。

2026-11-01 错误反馈与菜单调整：页面整文件53项317断言通过，核不同域名遵循相同 HTTP／网络错误、未知原因不按地址猜测、重复失败合并与批量关闭、成功后的旧反馈清理、未知原记录保持独立、普通失败没有断开入口及旧 owner 清理／重连。[失败浏览器场景](../test/session-shell-geometry.fixture.ts)在深浅主题、500／1280px下4项通过，核提示位于内容下方，出现和关闭时标题及连接按钮保持原位；重复重试仅一条提示，关闭提示后旧失败不重新出现，关闭侧栏后错误不转移到列表或其他服务，重新打开所属服务仍可查看和关闭；菜单只有当前适用项。逐步观察核对重试前状态、收到404后的下方提示、重复重试及关闭后的恢复，并核侧栏关闭、服务切换、重新打开与关闭提示的全过程。新增表单校验提示位于内容之后、底部按钮之前的验证沿用前次结果。Desktop 类型、Biome与文档检查通过；Service 状态码分类、测试归属与边界未变，复用前次验证。Service 回归与现有 Windows Run／Job 超时的范围归[Service owner](../../service/README.md#http-oauth-与原认证结果)，不将隔离 UI 数据作为远端协议或正式发行证据。本机原始证据已缺失。

设置中的归档、MCP 和技能共用 [NativeSettingsListRow](../src/native-settings-list-row.tsx)。静态行只保留名称、摘要、状态和启用开关，窄窗口下自动换行。主侧栏的 MCP 列表可单独打开服务详情。工具参数沿用独立的展开行。

2026-11-01 列表与操作反馈调整后的 MCP／Skills 两整文件44项359断言通过；Desktop 类型、定向 Biome、文档与测试归属检查通过。生产样式的6项深浅主题／500、800、1280px场景核对两页透明选中态与短标记、原控件取消、无普通处理中记录卡、留白、字号、单分隔线及无横向溢出，工具展开行没有标题底边；逐步操作确认主列表开关不打开详情，关闭详情恢复原行焦点，工具可展开阅读；启用前／中／后没有操作记录卡插入，登录取消沿原按钮提供。仅调整展示与组件复用，原全局身份、授权、连接和未决操作恢复契约保持，认证后端与正式发行资格沿用下面原范围。本机原始证据已缺失。

普通设置不展示已确认成功／取消的提交历史、command/action/Store/Session/association 元数据或原 fact/认证/source DTO 的 JSON。真实失败继续给出可读提示并允许清除准确终态记录，热 pending 自动核对并可取消，未知／冷记录保留“查看结果”和必要取消；数据绑定、精确原申请查询与取消资格不变。连接、来源与认证详情只展示操作所需的可读字段，删除复核保留用户决定所需的名称、地址或启动命令。

主侧栏的「插件」页在当前内容区打开 MCP 服务详情，页头显示服务名、地址和操作菜单。新增表单直接提交校验后的有限操作，处理中锁定草稿；新增／删除即使先受理再完成，也只关闭对应且仍打开的同一表单，迟到回执不能关闭后来打开的其他详情；详情根据当前连接和登录资格只提供适用的主操作，ready 时自动只读加载工具。[展示组件](../src/native-mcp-components.tsx)集中维护工具目录、参数展开和公共 DropdownMenu：连接维护、授权维护及删除按当前事实进入“更多”，删除／本机退出／远端撤销使用不同说明和确认，凭据有效期编辑按需展开。普通 hot submitting／pending 不生成操作记录卡；登录／连接的原按钮变为准确原申请的取消，新增沿原底栏取消，其他服务操作的取消收进“更多”，配置不可用时的必要取消仍留在恢复区。未知和失败仅用无底色的短行放在所属详情的主要内容之后、底部操作区之前，错误出现和关闭不挤动服务标题与连接按钮；确认失败只在所属详情打开时显示，关闭详情不清除原记录，也不转移到列表或其他服务；未决原操作在所属详情未打开时仍保留列表恢复入口。终态关闭调用原 clear，不重放业务操作。菜单 Portal 留在详情内容区内，Escape 先关闭菜单，取消确认回到“更多”。关闭详情回到原服务行。读取失败使旧观察失效，不能据此编辑或自动读工具；切换来源、刷新观察与关闭详情继续隔离迟到工具响应。

工具列表读取失败时，用户选择“重试”会重新读取当前服务状态。只有当前观察仍为 ready 时才从新目录首页开始读取，避免目录已换代后重复请求旧页。此操作不提交连接或业务命令。见[目录换代回归](../test/isolated/native-mcp-settings.test.tsx)。

[MCP 列表](../src/native-mcp-settings.tsx)和 [Main manager](../electron/user-mcp-settings.ts)消费 `user_mcp_settings`。身份由实际 Store、认证 subject 与连接 generation 确定。空 Store 可直接读取，普通会话选择和工作区移除期间保留全局读租约。全局身份替换、页面关闭和连接结束会废止迟到读取。设置列表分组展示用户配置的服务器与受管插件提供的 MCP。新建、启停和认证用户来源使用全局端口。项目配置继续由项目作用域处理。从主侧栏的「插件」页新增服务或查看已取得的工具参数。

新增仅收无凭据 HTTP URL 或绝对 stdio command，高级声明由配置 owner 管理。Main 固定 read-set 与本次原操作，renderer 仅提供有限操作和观察 ID。Service 全局 owner 有自己的 HostMutation 与真实资源生命周期，不借用 Session Action 或建立隐藏 Workspace／Session；它不执行工具。认证、连接与真正 Agent Run 的工具授权各自独立，401 不自动 Login 或重放 RPC。关闭详情清理未提交复核和工具读取，关闭分类只释放读取，不取消已提交全局操作；取消必须明确针对原 operation ID。

[插件中的自定义连接](../src/native-mcp-settings.tsx)对当前 Store 中仍由热 Main 确认的 `pending` 原操作每750ms只读核对一次，终态后刷新登录资格及连接事实；查询按稳定的原ID调度，每次仍在处理的回执也重新安排下一次核对，避免快速响应将 busy 切换合批后丢失后续计时。其他状态更新不反复推迟计时，关闭分类或身份替换撤销旧查询。`submitting`、`outcome_unknown`、不可关联和旧协议记录不参与自动查询，冷 Main 继续把未决记录投影为未知；这些记录只由“查看结果”核对，不重发操作。已确认的401要求登录、重新认证和超时回执映射为可读提示；用户添加并启用或登录后，由 Service 根据持久来源资格、凭据和手动断开状态决定是否连接。页面不补发 connect。仅在当前可操作的列表或详情有正在连接的来源时，按观察代次每 750ms 读回一次，状态稳定后停止。其他编辑器和已展开的工具目录保留原读取租约。即时失败同样刷新事实，避免登录资格直到手动刷新才出现。

2026-11-01 的 MCP 产品界面调整由[页面回归](../test/isolated/native-mcp-settings.test.tsx)28项194断言与 [Main 回归](../test/isolated/native-user-mcp-main.test.ts)12项93断言核对：直接添加、状态主操作、上下文确认、原终态清除、连续 pending、未知结果、取消、读失败恢复及迟到工具隔离。[隔离桥](../test/mcp-settings-bridge.fixture.ts)只使用内存状态，[生产样式浏览器场景](../test/session-shell-geometry.fixture.ts)在 Windows Chrome 深浅主题、500／800／1280px 下完成6项 MCP 检查，覆盖登录进行中、取消／重试、完成后明确连接、自动工具读取、菜单边界、双击与 Escape；共享侧栏另外10项布局场景通过。最终样式及异步新增／删除的处理中与收尾以前者为准；刷新失败恢复和迟到写入结果不关闭其他侧栏由页面 DOM 回归核对。逐步观察确认单次添加后列表与焦点恢复、热登录状态更新、独立连接和工具展示，无新的生产诊断入口。本轮不重复认证后端或系统浏览器资格，下面原生官方 OAuth 链路证据仍按原范围保留。本机原始证据已缺失。

2026-11-01 Windows x64／Bun1.4.3／Electron44.3.0，独立development Native从空列表新增官方SDK1.29.0的`simpleStreamableHttp --oauth --oauth-strict`：401 后开放登录，隔离测试制品替换了开页动作，经演示 AS 完成回跳和 PKCE 换码，默认OS Vault保存成功，再明确连接到ready并读取7项工具。fresh Vault实际读取1466字节UTF-8／2932字节UTF-16材料；修复前同案例在原生2560字节限制处publication unknown，原失败记录保留。当前Profile的Add／Login／Connect均applied，401原申请failed；Workspace／Session／Run均0。原生分段取舍及容量／故障断言归[配置 owner](../../../packages/agent/src/config/README.md#同-vault-的-owned-oauth-材料)。页面／Main／配置及OAuth provider共六文件73项530断言、Agent／Desktop类型、相关Biome、文档、边界与测试归属检查通过。登录成功后旧认证提示的清理另由同组件的隔离生产样式页面逐步核对；原生链路与该呈现检查不合并成系统浏览器资格。有限原当时核对了操作、fresh 的存在及服务端计数。最终Native正常退出0，fresh后端确认测试owned材料已删除，所属进程无残留，清理事实归同测试根的`cleanup.json`。官方示例仅将localhost示例URL改为127.0.0.1；隔离构建固定HTTP回环和测试开页交接，`testDiagnostics:false`，未修改生产HTTPS／默认opener、测试中无外部账号。不取得Windows系统默认Chrome全链、外部AS或正式安装资格。本机原始证据已缺失。

[用户设置](../electron/user-mcp-settings.ts)只读取 version 2 的全局请求。DB15 的 `mcp_intents` 保存原 Store、subject、完整非秘密 operation、read-set 和摘要。插件管理的[会话操作](../electron/mcp-settings.ts)有独立的 version 1 请求，用户设置拒绝将这种记录作为全局操作查询或继续。冷启动不自动查询或重发，明确查看结果时只按原 ID 读取。写入或停止结果不确定时保留 unknown。

用户来源被外部删除或配置不可读时，已持有的全局连接仍有明确停止入口。Main 仅对已观察到的失效／不可写连接开放准确 disconnect，其他配置和认证操作继续拒绝；同一连接已未决的 stop 不能再提交。详情只显示必要的断开操作，保原 ID、Store／subject、持久意图和资源停止证明，不能借该例外新建连接或写配置。

新的全局设置取舍见[用户级边界](../../../.agents/notes/implemented/architecture/2026-10-24-user-global-extension-settings.md)。以下旧 Session 窗口记录只证明其注明的历史输入；它们不代证新的全局页面、认证身份或客户端过程。

[用户 Main 回归](../test/isolated/native-user-mcp-main.test.ts)、[MCP DOM](../test/isolated/native-mcp-settings.test.tsx)、[真实 Node 维护](../../../packages/agent/test/isolated/maintenance/desktop-mcp.test.ts)与迁移后的[源码外 Native 窗口](../test/isolated/native-mcp-bundle.test.ts)已验证新的全局链：空 Store 无会话可用，HTTP／stdio 增删启停及连接生命周期、工具说明全文与参数／连续分页、会话切换保未提交表单与全局读取、两次 Escape、已确认终态冷开保持，以及未知原 ID 显式查询不重 POST。冷 SQL 核全局操作使用 `config.user.write` HostMutation，零隐藏 Session、Run 或 `extension.invoke`，测试所属进程与合成凭据清理均确认。Skills 的独立窗口证据归其 owner 段落。该证据使用自有本机网络和候选；全局 OAuth 的受控协议测试不代替人工系统浏览器登录、外部账号或其他平台安装资格。

[MCP DOM](../test/isolated/native-mcp-settings.test.tsx)、[Skills DOM](../test/isolated/native-skills-settings.test.tsx)及 [设置壳 DOM](../test/isolated/native-new-conversation-dom.test.tsx)覆盖右栏归属、关闭／焦点、输入验证、复核失效、迟到读取与原提交保持。局部 UI 验证不代表外部 MCP、真实凭据或跨平台安装资格。

[私有 MCP codec](../electron/mcp-journal.ts)在 DB15 的 `mcp_intents(command_id,state)` FULL 保存完整非秘密原申请，独立128行/16MiB原字节上界，坏行保字节并拒绝写，未知不淘汰。首次提交前保存，冷/foreign 行不获得热 POST 许可；明确 Check 只查询原 ID，取消需准确原 Execution 的普通持久 caller 申请。已确认终态不被后来 pending/unknown GET 降级。来源发表成功但独立凭据清理失败/未知时保声明已保存与总体未确认，不能清除为成功。[私有库和 MCP 配置资产](../../../packages/agent/src/maintenance/README.md#desktop-db15-与-manifest-v21)使用 manifest v21。恢复不读 Vault，项目配置仍在 Workspace；当前 source consumer 核新 Store 与物理 scope，原 credential binding 不获得新执行权，普通当前 Action／Question 才可新增决定。Native codec、冷读和原请求 grammar 保持。

[真实 Main/HTTP](../test/isolated/native-mcp-main.test.ts)当前1项67断言，隔离夹具通过正式控制为准确Session/Workspace持久设置Full与信任，并核applied和当前revision；工作区信任、凭据和只读边界保持；[源码外 Native 窗口](../test/isolated/native-mcp-bundle.test.ts)本轮1项29条Bun断言，driver另核实际UI与协议：两范围 Add/Remove/Select、真实默认OS引用的bind/revoke、stdio/HTTP独立审批与ready、248180字节Unicode descriptor及零新增RPC、refresh、reconnect oldStop、下一Model schema/独立Tool Ask/一次效果、DB7冷原GET一次/POST零。两个Service PID正常退出，准确测试凭据fresh backend absence及所属进程无残留均核实。候选使用构建前固定的测试loopback网络，不冒充生产网络、OAuth、外部账号或三平台资格。

2026-10-19上述原源码外窗口在当前输入下1项29条Bun断言37.84秒通过。审批driver按准确Store/presentation Session/卡ID/revision只操作一次，避免将已保存原答案的pending快照再次点击；新的revision仍可独立操作。正式原答案GET及双Main退出后的只读SQL共同核唯一applied答案、准确decisionRevision、两成功Model/一成功Tool和一次效果。原独立审批、完整descriptor、OS引用、两范围操作、冷GET/零POST与清理及预算保持；生产审批、缓存和权限逻辑未改，原失败证据归[测试owner](../../../tests/README.md#子-agent-协作-v11-验证)。

macOS owned stdio 停止结果的新增观察字段已迁入[正式连接／重连／冷结果消费者](../../../packages/agent/src/mcp/README.md#强制重连持久发布与原事实)，没有删除原字段或改写未知事实。普通建立失败仅在冻结原摘要、准确新建Job及可靠停止都成立时可由原Check确认失败，随后独立新申请；未知停止或旧无摘要结果仍unknown。原源码外窗口1pass／18断言证明旧连接停止后新连接、下一轮Model独立Tool审批与一次效果、两所属Service正常退出和冷原GET／零POST；本轮真实默认stdio补齐失败→原Query→新connect→完整descriptor→独立Tool Ask／一次效果。该新增Service测试不冒称已在Native窗口重新点击失败查回；取消／退出实现未变，复用原窗口并由本轮完整默认覆盖相邻消费者，准确范围归上述进度。

窗口 Host 在已验证候选的共享租约内，使用打包运行时的默认 OS 凭据后端准备本例的随机引用。帮助进程与 Native 驱动、配套 Service 使用同一隔离 HOME 和默认钥匙串引用，进程环境仅传入 HOME、PATH 和 LANG。写入前记录引用 ID，失败时也按原 ID 删除。独立新进程确认该引用已不存在后才释放租约并复核独占访问。测试不读取用户 Kite 配置、不枚举其他引用，也不修改系统钥匙串设置。

[人工浏览器资格](../scripts/qualify-native-mcp-browser.ts)用独立临时Profile、自有HTTPS AS/MCP和构建前固定的公开证书，保持实际默认Chrome、默认OS backend与普通Ask。准备页到达后才启动原120秒OAuth callback期限；若出现浏览器证书提示，由用户处理，脚本不绕过提示或修改系统信任。这个显式人工入口不放入自动默认调度。

2026-10-07 在 macOS26.7.1 arm64、Chrome154.0.8037.98 上，原入口 actual0/58.396秒，最终 `qualification.json` 为 passed：真实document/navigation三次、PKCE/code exchange两次、refresh一次、remote revoke一次；Clear只删本地材料，取消原Login没有交换code。三次独立Service启动核默认Vault持久复用、冷原GET零POST，以及清除后再次重开absence；准确测试材料fresh backend absence、三Service正常退出和所属进程无残留均成立。该候选网络固定为自有loopback与测试证书，`productionDefaultNetwork:false`，不证明外部AS或账号。原证据、制品摘要和4089regular/Git保持见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07native-mcp-chrome-与默认-vault-验收)。CUA仍未暴露Chrome控制，实际导航由正式默认opener发起并由原wire验证；没有用fetch callback替代浏览器，也未读取其他浏览器页面。

### 内部模型调用与子 Agent

Native 主会话和右侧子详情共同使用 [Conversation／Trace](../../../packages/ui/src/desktop/Conversation.tsx)、[工具行](../src/native-tool-renderer.tsx)、[思考正文](../src/native-reasoning.tsx)与 ModelOutput 组件。创建和空闲续作可显示为对应派发的任务行，连续创建或混合操作可归入原操作组。等待回执按已核实的事件、工作结算、输入或超时在原工具行呈现。子详情文件差异、交付快照、图片及延迟正文经 [Main 原子会话读取](../electron/background.ts)绑定原载体、会话选择和消息身份，展开后交给同一展示组件。详情供阅读，父会话的编辑器和执行控制仍按原权限准入。

[时序投影](../src/native-transcript.ts)向共享过程标记已核实的子报告自动续轮。汇总开始和正文共用原位置，自动续轮不生成历史回跳按钮。停止工具行沿准确回执绑定原派发和子会话，按原任务的终态更新，后继派发及同名任务不参与原行的状态确认。标题已表达的终态使用静态工具行，补充指令、失败和待确认等实际详情使用工具行的开合控件。[过程回归](../test/isolated/native-transcript-dom.test.tsx)、[停止行回归](../test/isolated/native-tool-messages-dom.test.tsx)和[子详情消息回归](../test/isolated/native-child-copy-dom.test.tsx)覆盖交错轮次、冷读和准确派发。

子 Agent 通知复用已接纳结果的 Source 和实际续 Run。Native 读取 Run 和结果通知的 `conversationTurnId` 确认用户轮归属，并保留原派发关系。已核实活动续轮但尚未读到 Source 时，输入区保留实际运行状态，已交付回复继续可读。持久通知接管后按通知、过程、正文的顺序呈现。只有带有效归属和通知证明的记录可建立续轮关联。通知展开按实际接纳范围列成员，右栏读口复用原子会话、派发与报告焦点。

已核实的汇总 Run 在等待持久通知时，仍向共享会话提供准确的用户 Turn 归属。该信息用于及时移除接续轮原回复的复制行及其占位，直至通知和完整回复按原持久历史接管。这个交接也覆盖汇总 Run 先结束、通知历史仍在读取的阶段。汇总取消、失败或中断且没有完整新终稿时，复制和时间恢复到同一用户轮最新一段已交付的回复。[转录回归](../test/native-conversation.test.ts)核对热态和终态的读取顺序，[会话过程回归](../../../packages/ui/test/desktop-reasoning-turns.test.tsx)核对原复制行撤下和恢复。

实窗的通知顺序、工具行展示和子会话恢复证据归[协作验收](../../../tests/e2e/live/model/collaboration-codex-native-cases.md#2026-12-03-自动汇总开场与子-agent-消息过程)。

Windows Electron 44.3.0 隔离窗口用同一历史核对主／子视图切换、折叠、重开及受控连接丢失与恢复。已展开工具行的高度、对齐和顺序一致。实际历史读失败、保留已显示内容及回执接管另由[子详情回归](../test/isolated/native-environment-child-recovery-dom.test.tsx)与[导航回归](../test/isolated/native-session-navigation-dom.test.tsx)覆盖。

Shell 回执无法核实输出时，由共用工具行在展开卡片内展示提示，读取层继续只认原回执。原位提示及正常输出的展开由 [Shell 卡片回归](../test/isolated/native-tool-receipt-render-dom.test.tsx)覆盖。

自动审核 `authorization.check` 和标题生成 `session.title` 由 Agent 保存同会话内部 Model Execution，不创建子会话或子任务，后台目录自然不把它们投影为 child；没有为此增加 UI 隐藏规则。Native 继续共用主／子 Agent 的消息渲染，权限状态从 `execution.authorization.check` 读取，旧 `review` 观察仅兼容历史。实际检查与命名输入输出通过准确 Model Inspector 读取，不塞入父／子聊天。

2026-10-22 在 macOS 的源码外固定 Provider 候选 `6769bc903db51b96330acd05663123d3b80cee2aa4f9a3f0e03f6393394e5113` 上，[通用协作窗口](../test/isolated/native-collaboration-bundle.test.ts)通过 1 例／35 断言，[自动审核窗口](../test/isolated/native-auto-approval-bundle.test.ts)通过 1 例／95 断言。协作过程中的两次真实检查与标题请求未增加两个普通 child；冷 SQLite 共 3 个 Session，4 次权限检查和 1 次标题 Model 均无 Run、无 child 身份。原人工卡、同 Session 接续、旧答案隔离、准确停止和重开零重放均保留。协作的 46 帧过程、原回执及冷事实保存在 `dist/acceptance/child-internal-model-boundary-defdc067-44d2-4b3f-bcfd-79b17d458cd2`；审核证据在 `dist/acceptance/automatic-check-5b15266a-d57d-4393-8992-8287027a0ba8`。本机受控 Provider 结果不代表真实外部模型、其他平台或完整发布资格。
