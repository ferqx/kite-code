# 审批、输入区与会话目录

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L2030-L2344)

## 原审批面板与授权观察

[恢复审批](../src/native-approval.tsx)显示原命令并区分准备未启动后的首次原生执行、原生重跑和局域网监听。只允许本次操作。原 Job 已在 running 时，按当前待答的恢复卡及真实父执行定位优先级。见[恢复显示](../test/isolated/native-shell-recovery.test.tsx)。

[NativeApproval](../src/native-approval.tsx)复用原 [Approval](../../../packages/ui/src/desktop/Approval.tsx)按钮与范围菜单，只消费原冻结请求的 `options`。主按钮仅批准本次；对已核实的普通文件、Shell 和网页读取请求，按钮短文案表达实际动作。已识别的后续范围在分体菜单只显示一行，目标留在审批卡，完整授权信息仍可从原会话授权记录查看；未知范围沿原展示，不新增选项。每次只提交原 optionId，deny 不带选项。Shell、文件和 worktree 不各设答案格式，Main IPC 与持久 answer journal 同步拒绝旧 grant 字段及客户端自报 scope。已知 `shell.execute`、`shell.launch` 和 `shell.command` 的版本1显示准确原命令。工具标签与等宽目标分层，超宽单行省略。普通 Shell 的 Tooltip 在命令正文核实后启用，显示完整原命令。其他工具显示原身份和摘要，Tooltip 可查看核实后的原审批请求。`InteractionCard.renderApproval` 的紧凑模式自动沿原附件 reader 的身份、hash、UTF-8 和 EOF 资格核实完整正文，失败可重试；未读完、换卡、提交中或未知时禁用。回答仍走当前 Native／Main／公共 Client 原链，不建立第二个提交入口。

在 macOS 上，Shell 工作树创建及后续独立编辑的审批卡保留各自原命令，单独显示宿主核实的目标绝对路径。目标取自冻结策略，模型传入的路径提示不能代替它。只提供单次批准和拒绝。[实时工具消息](../src/native-tool-facts.tsx)及[已回执的命令](../src/native-transcript.ts)按原 Job 的待审批状态展示，父工具已调度不表示命令已执行。[命令回执](../src/native-shell-receipt.ts)须同时确认本人拒绝、未派发且未开始执行，才显示人工拒绝。命令自身失败、输出的拒绝文本及未知结果沿用原结果。见[审批卡回归](../test/isolated/native-approval-group-dom.test.tsx)。

普通审批与 macOS 应用操作审批共用 [Approval](../../../packages/ui/src/desktop/Approval.tsx)的卡头和圆角按钮。标题、工具行和操作文字使用 13px，拒绝与批准操作靠右排列。应用审批标题右侧依次显示点击指针图标、「请求操作」、加重的应用名与操作描述。应用名来自冻结请求，描述来自与原 Job 匹配的 Shell Tool 请求。历史布尔请求使用「图形执行」标签。卡头右侧是静态信息，中间保留与普通 Shell 命令行等高的空白。只有单次选项时，主按钮显示「允许操控 Electron」等具体动作。应用和站点访问的主按钮为「允许一次」。菜单展示已核实的任务和会话范围，按真实来源和目标提交原 optionId。新卡不提供全部站点选项。过长的应用名和描述随窗口宽度省略。

[NativeApprovalGroup](../src/native-approval-group.tsx)将当前普通工具审批归入替代主输入框的一张独立浮卡；右上角“‹ 1/3 ›”一次只挂载一项原 `InteractionCard` 与准确 `approval ID` article，翻页不回答其他项，主 Agent 默认先展示当前 Run 的待批项。runless Shell Job 需要以实际父 Tool 和原 Store／Session／根工作身份关联。当前运行有待批证据且首屏缺少对应卡时，Controller 先发布已核实的首屏，再在同一待批快照后台查找，并保留原分页游标。手动翻页、选择变化和读取范围失效会取消原查找。用户主动选择或正在操作的原卡保持，消失后重新选择。已核实的较早轮次标明归属。主 Agent 不显示名称；子 Agent 名称按实际 Store／Session／Run 核实，未匹配时显示“子 Agent”，不将内部 UUID 当名称。[ApprovalHeader](../../../packages/ui/src/desktop/ApprovalHeader.tsx)按准确 Store／Session 的随机身份确定固定池中的图标及语义色槽，翻页、重开或新 Run 不重新随机。附件读取、独立 grant、在途／未知禁用、原答案身份与迟到隔离均沿原链；MCP 来源／凭据授权、问题及计划不进入普通审批组。

普通审批点击后收起原卡并锁定该答复。只有已核对的原回执才能显示已提交；无回执时超时提供「核对原答复」，只读取原审批和现有回执，不重新提交。仅在确认请求没有提交时恢复原审批卡。 原提交和回执查询同时在途时，已经核实的接受或拒绝不会被另一侧的迟到错误改回未知。

普通工具、网站和应用审批卡只提供拒绝与适用的授权选项，不再发起单项取消。对既有[停止申请](../src/desktop/native-approval-cancellation.ts)，继续核对 Store、会话、执行和原请求记录，防止未确认时重复答复。

调用取消接口后失联或重开时仍无确证的记录保持锁定，[桌面恢复](../src/desktop/use-conversation-summary.tsx)只按原命令 ID 查回，包含父会话展示的子会话审批。404、身份或摘要不符均不能推断未发送。只有本次请求的明确拒绝能解除本次锁定。applied 表示停止请求已受理，执行终态继续看原执行。见[身份与重开](../test/isolated/native-pending-approval-cancel.test.ts)、[私库跨进程重开](../test/isolated/native-caller-journal-host.test.ts)、[配套服务](../test/isolated/native-pending-approval-cancel-host.test.ts)和[整卡交互](../test/isolated/native-pending-approval-cancel-dom.test.tsx)。

[审批呈现](../src/native-approval-presentation.ts)在原合法按钮回调中同步锁定 Store／presentation Session／Interaction／revision，立即从浮卡移除本次卡片；`saved/submitting/accepted` 不再展示提交或等待执行文案。原 Controller 仍先登记稳定 command，再持久 prepare 后发唯一 POST；Renderer 不改写 Interaction、授权或工具状态，也不等待后续执行才关卡。原答案记录（含冷 journal）阻止旧 pending 观察重新显示可操作卡；journal 为恢复把在途记录投影为 unknown 时，只用同一准确 command 的 live saved/submitting 事实抑制这一恢复提示，journal 终态仍优先；只有 Main 的明确前置未提交错误且无原提交记录才恢复原卡。明确未提交、提交失败和真正无法确认结果的错误改由[审批 Toast](../src/native-approval-feedback.tsx)复用原 `NativeToast`，不再插入会话异常状态行；正常在途及受理阶段不发 Toast。每个准确原答复的错误逐项显示，同作用域刷新不重复弹出，已有普通操作 Toast 优先，打开设置时暂缓审批提示，关闭后恢复；审批错误不重叠也不被丢弃。关闭或约六秒自动消失只退休本次提示，不删除 journal、不解除提交锁；后台仍沿原只读查回链处理，不生成新 command 或扩大批准范围。Toast 的“核对原答复”仅查同一 command，没有 command 时只刷新原读取；按钮忙碌期间不加进行中文字。查询本身失败仍用错误 Toast，既不称已批准也不提示成功。离开会话撤下旧提示并撤销旧按钮，返回原会话可再次核对仍未知的原答复；已关闭的已知失败不会因来回切换重复提示，新尝试或结果变化可产生新的错误。多卡只关闭决定项，重复原卡事件、鼠标双击及重复按键不批准后继；会话切换和旧 revision 迟到仅更新原键，错误 Toast 还须匹配当前 generation／Store／阅读选择，不能在新会话激活期间沿用旧会话提示或接受旧按钮。问题、计划和 MCP 来源／凭据的业务 Question 不复用此展示生命周期。

[审批 Toast 回归](../test/isolated/native-approval-feedback-dom.test.tsx)使用实际 Toast 组件核三类错误、零 inline 提示、六秒退役／手动关闭、刷新去重、多错误排队、普通操作抢占、原 command 查询失败与双击、跨会话迟到隔离和设置挂载点；正常等待不创建错误，终态静默接管。[即时关闭回归](../test/isolated/native-approval-dismissal-dom.test.tsx)覆盖确认／拒绝未决 Promise、旧 pending 刷新、前置失败与已登记失败、unknown 跨会话、准确原 journal 接管、多卡双击、revision 变化及冷记录零重投。[Native 读取归属](../test/isolated/native-read-ownership-dom.test.tsx)另核受理后旧 pending 卡即时消失、原只读恢复与草稿保持，以及 A→首次 B 挂起切换／迟到 A 元数据不串异常提示，回 A 仍保原未知答复。其余审批、附件和持久化沿下列原测试；DOM 结果不代替实际 Mac 窗口与真实模型过程验收。

2026-11-16，macOS／Bun1.4.4，`9bce7307a` 加本次 Toast 差量：审批、Toast、Controller、journal 与附件9个完整测试文件63项／635断言通过，Desktop typecheck 1625文件通过；实际 Native 页另核导航同一任务中旧点击与旧核对回调的零新增 GET、未缓存目标等待与迟到恢复。相邻读取与窗口动作文件25项通过，2项既有批注／读取白名单失败保持原范围，不由本轮改动修复。隔离 Chrome 使用实际审批组件、Toast 与生产样式观察482帧：答案 Promise 未决时无审批层／等待提示，夹具模拟回执丢失后才出现错误 Toast，核对失败继续错误反馈，切会话不串提示，关闭和六秒退役不重发；只有1次原答复和1次原只读核对，草稿与240px阅读位置保持。受控浏览器不代证真实模型、安装版或跨原生 WebContentsView 的层级，后者仍由实际 Mac 窗口验证。

[浮卡 DOM](../test/isolated/native-approval-group-dom.test.tsx)连同[原审批](../test/isolated/native-approval-dom.test.tsx)和[输入交互](../test/isolated/native-interaction-composer-dom.test.tsx)核单卡翻页、主名称缺席、准确子名称与稳定图标、独立决定、紧凑附件门禁、单项 unknown、旧 Store／Run 名称隔离及其他交互类型保持；[环境信息停止回归](../test/isolated/native-environment-stop-dom.test.tsx)继续核只读名称投影未放宽原停止资格。

子 Agent 的会话批准另由同一浮卡 DOM 核实际菜单选择，答案保留原 child Interaction／Session／Run／Execution，父及兄弟卡仍各自待批；两份审批 DOM 整文件本次均通过。[双 child 窗口](../test/isolated/native-collaboration-bundle.test.ts)使用新构建、源码外候选和受控模型：A／B 请求完全相同 Shell 命令，A 的 Tool 与 Job 各自选择“本次会话批准”后，同子会话第二个 operation key 无新审批执行，效果恰好两次，B 保持原卡零效果。原同 Session follow-up、旧答案／旧停止拒绝、准确停止及冷重开零重放断言保留；冷只读 Store 另核只有 A 的两条 Tool／Job grant，父和 B 均无 grant。原权限交集与版本绑定由[Agent owner](../../../packages/agent/src/permissions/README.md)维护。

2026-10-22 在 `761405f5e` 加本次差量、macOS／Bun1.4.2／Electron44.3.0 上，以 `bun test --parallel=1 --max-concurrency=1 /Users/chenchao/Code/ai/kite-code/apps/desktop/test/isolated/native-collaboration-bundle.test.ts` 执行上述窗口整文件：1项／43条 Bun 断言及 driver 过程断言通过，33.37秒，18次受控 Provider 请求；同时保留内部权限检查及标题生成不计入真实 child 目录的原断言。过程截图已逐张观察；正常退出和原候选清理均无强制终止或残留，冷重开无模型重放。实际 report、日志、截图与冷授权目录保存在 `dist/acceptance/child-session-approval-f34f97ba-6028-4ced-9842-9557b3b5094d`，测试成功后清理临时候选，只保留有限证据。该结果覆盖本机受控 Electron／Shell 链路，不取得付费 Provider、其他平台或签名安装资格。

公共 Execution 的可选 `authorization` 是 [Store 只读观察](../../../packages/agent/src/storage/README.md#只读授权观察)，只表达原 reviewer、人工答案、accepted decision 与派发事实。Native 将它映射到原 ToolActivity 的审批标签，分别显示“已提交批准，待核对”“已人工批准”、自动批准／拒绝／等待或结果未知；停止后保留可核对的已有记录。批准不覆盖工具的真实失败、取消或未知状态，也不授予执行权限。每项当前待批状态仍以实际 Interaction 为准；Auto 转人工时保留原审查原因。

自动批准通过理由不进入工具展开正文，真实执行失败和结果未知只展示各自异常；原授权事实和盾牌提示仍保留，拒绝及转人工原因不受影响。显示规则、逐状态回归与实际浏览器过程证据归 [共享 UI](../../../packages/ui/README.md#原桌面展示层)。Native 的已知写入展示同时支持保存的 `files.write@2` 和当前 `@3`，两者均显示“写入”；未来未识别版本仍使用原定义／版本文字，不推断能力或执行结果。

自定义 MCP 新连接卡只显示「允许连接」与拒绝，提交当前服务对应的会话授权。普通网页搜索审批展示「网页搜索」、查询摘要和「允许搜索」；普通 MCP 工具使用「MCP 工具」和「允许调用」，仅在已有原调用对应的可信展示信息时显示服务与工具名称。没有可核实的名称时使用本地化泛称，不展示内部工具标识、策略错误码、原始 JSON 或认证配置。Git 工作树审批根据核实的原请求显示「创建 Git 工作树／允许创建」或「移除 Git 工作树／允许移除」，目标与动作分开显示；操作未核实或不是这两类时用「Git 工作树」泛称。审批范围和原选项不变。确认人工拒绝且工具没有派发时，工具行显示「人工审批已拒绝」，不以工具异常标记，也不展示内部拒绝码；实际执行失败或结果未知仍按原事实展示。

普通审批浮卡的标题默认是「需要批准」。仅当桌面已核对原待批卡，且同一执行的成功自动审核明确请求人工决定时，标题改为「自动审核转人工」；Windows 原生 Shell 的卡头简述联网和工作区外文件访问范围，悬停可看完整权限说明及原卡的固定确认提示。其他 Shell 沿用卡头确认提示。不展示审核模型原文，不把审核超时或独立人工要求标为自动转人工。标题不影响答复权限。自动审核转人工的 Shell 卡片在「仅此次」旁直接显示「允许类似命令」，按钮悬停说明展示实际前缀及工作区范围。没有前缀但支持会话授权时改为「本会话内允许」。没有可复用的选项时只保留单次批准和拒绝。只提交被选中的原始选项，不自行推断范围。

普通 root／child 工具审批按当前会话实际展示的待批卡隐藏父编辑器、权限选择器和停止入口。已经发起的 Full 确认仍由原请求处理。`nativeRootInteractionBlocksComposer` 为当前会话的 MCP 特殊审批核对原 Store、Session、Execution 与活动 Run，无 Run 的交互核对原执行。共享 SessionPage 的 `interactionHidesPrompt` 缺省保持。主输入框和普通工具审批在同一 footer 内共用最小高度为 124px 的操作区，底边固定，高度随内容增长，不设上限。最后一张普通审批卡关闭后恢复会话草稿。补充问题与主编辑器并存。计划待审时，专用面板占用底部输入位置。实际输入、单轮准入及模式复核继续由原 Runtime 决定。

2026-11-25，Windows x64／Chrome，在 `6e9e81200` 加本次差量的隔离页面中使用实际审批组件与生产样式。960×620 和 440×420 视口分别测得 Shell 浮层高 160px 和 126px。核对附件失败后重试、悬停滚至命令末尾、移开收起、键盘聚焦与 Esc，以及翻页后原卡拒绝和批准。浮层开合保持审批按钮位置、草稿和会话阅读位置。审批与输入交互的四个 DOM 文件共 16 项通过。本次窗口证据来自隔离浏览器，未运行 macOS 完整 Electron 场景。

## 原运行中消息队列

主 Composer 在引导发送和会话刷新期间可暂存一次普通文本的 Enter。恢复后复核连接、会话视图、上下文、活动 Run、模型选择和原草稿，再走正常发送校验。Main 登记后续输入前如遇原视图刷新，最多等 2.5 秒并复核原选择和权限。超时或切换时保留草稿，已有命令沿用回执核对。

主 Composer 的 Enter／普通发送沿 [nativeTextIntent](../src/native-input.ts)固定为 `input.follow_up`，带本次下一轮模型选择。每条队列项旁独立“引导发送”经 `input.queue.steer` 传已观察的原 ID 和当前模型选择。Main 保完整原正文和附件，重新核原活动 Run／selection，复用原 caller journal 保存 `input.steer` 与 `queuedInputCommandId` 后才 POST。压缩期间可以点击引导。Main 复核原输入和压缩范围后确认原队列项稍后发送，保留已受理的后继输入，压缩和当前任务继续执行。Runtime 在接受带原队列 ID 的引导前拒绝同 Run 的活动压缩竞争，Main 将这一确定回执映射为稍后发送。当前任务结束后，队列自动派发原输入。其余可转换时机由 Store 原子转换保证原后继任务不再执行；附件保持原引用，新计划／Skill 选择不转换。已受理的引导可以打断普通模型的思考和正文输出。在同一轮次中，下一次请求使用引导选定的模型和档位。已有工具批次按原绑定收尾。unknown／丢响应只查准确原请求，不因队列仍可见重发。普通排队只在输入框上方呈现。点击非压缩中的引导时，renderer 按原队列 ID 立即显示用户消息。有持久 steer 待消费时，Main 的队列读取提供原队列 ID 和准确 Run，重开可恢复该显示。已保存消息沿同一 ID 接管。历史先于队列刷新时，用引导命令 ID 和原队列 ID 的对应关系排除过期条目。点击引导时同时隐去对应轮次中未完成、无工具调用的模型输出，提交失败或回执不明时恢复按历史显示。如果原 Run 在 Main 核对或提交期间先正常结束，Main 核对原 follow-up 的受理或应用事实并让原队列继续派发。

同一轮连续引导的桌面回执和气泡顺序与模型协议无关。旧的普通模型流被替代时撤下未完成片段。是否能使用同一连接继续推理由 [Service](../../service/src/responses-steering.ts) 根据重新派发的请求判断。桌面不等待服务商的原生接收回执才显示引导，也不自行补发模型请求。

[主屏 DOM](../test/isolated/native-new-conversation-dom.test.tsx)核普通发送只排队、显式引导和新草稿保持。[生产 renderer 浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)逐帧核对普通发送、引导占位和持久消息接管，覆盖活动轮次和正常结束竞态。[Main 队列](../test/native-input-queue.test.ts)核完整正文／附件、闭合 IPC 与旧观察撤销；[真实 HTTP](../../../tests/isolated/unified-agent/client-inputs.test.ts)核原子转换、结束竞态、原回执丢失后冷 journal 零重投、独立消息一次及前台工具完整收尾。更完整的真实模型继续工具和自动压缩交错归[模型验收](../../../tests/e2e/live/model/README.md#运行中引导与自动压缩)。

[renderer hook](../src/native-input-queue.ts)与 [Main owner](../electron/native-input-queue.ts)通过封闭 [队列桥](../src/input-queue-bridge.ts)读取当前根 Session 的真实 pending 输入，不将已提交命令伪装成本地数组。`pending_input_queue` capability 与当前 generation／viewSelection／history epoch／Store／Session／Workspace 核实后，Main 穷尽固定 revision 页并保留正文，给 renderer 仅提供当前 observation、可见条目及有限操作。每次完整观察最多4096成员、3MiB文本，超限拒绝而不截断；`result.include` 不作为提示词展示，仍参与后端固定槽与 revision。

同一准确 scope 的普通 View／历史校准保留已观察队列的 DOM 和全文悬浮层，只暂停编辑、删除和调序；重新核实时不靠卸载组件重置展示。真实观察失败仍显示错误并禁写；切换 Store、会话或读取代次不复用旧队列。

[队列](../../../packages/ui/src/desktop/QueuedMessages.tsx)显示在输入框上方，支持拖动和 Alt+↑／↓ 调序。编辑时 Main 撤回选中的待处理输入，核对原命令、目标、主体、摘要和当前会话，并确认收到 `applied` 与 `input_withdrawn` 后才将原文交给草稿。可编辑的无附件引用随原提交保存在本机。Main 核对会话、主体、命令和原文后提供展示范围，撤回成功后才返回分开的正文与结构化引用。无法完整恢复引用的条目不开放编辑。用户自行重新发送。删除保留当前草稿。输入已被消费时刷新队列，活动轮次继续执行。

[queue journal](../electron/native-input-queue-journal.ts)沿 [private-data](../electron/private-data.ts)DB15 的 `input_queue_intents` 保存 Main 分配的原操作 ID、闭合 request、scope、subject、digest 与编辑原文。首次 POST 前持久提交；未知／冷记录只 GET 原 ID，不重发。read 恢复未决元数据和已 applied 未交付编辑，但不自动回填；显式 lookup 核实后返回原文，renderer 成功填入普通输入框后以 `input.queue.ack` 标记交付，之后不再提示或返回旧文。草稿沿原普通编辑／显式保存合同，不将交付 ack 当作草稿已落盘。128行／16MiB局部容量不裁未决或未交付编辑，已交付终态记录有界剪裁。切会话、Store、代次或关闭撤销原读取，晚到结果只记账，不向替换视图回填。

[Main／IPC 回归](../test/native-input-queue.test.ts)、[实际 Node journal](../test/isolated/native-input-queue-journal.test.ts)与[renderer DOM](../test/isolated/native-input-queue-dom.test.tsx)分别覆盖封闭输入、分页 revision、完整原文、未知只查原 ID、ack、附件、防迟到及受控交互；后端消费与持久顺序的实现和测试归 [Store owner](../../../packages/agent/src/storage/README.md#待消费输入的撤回与排序)。真实窗口通过[原运行中权限夹具](../test/isolated/native-live-permissions-bundle.test.ts)核验，不据 DOM／Node 结果推导窗口或其他平台资格。

[Main](../electron/caller-journal.ts) 沿原输入的 `withdrawn_before_apply` 读取对应撤回 Command，在同一 Store、Session 与主体下核实 `applied`、`input_withdrawn` 及反向目标 ID。若客户端先收到已撤回的终态，已受理草稿和附件仍按原身份、修订与摘要结算，后续编辑保留。[Renderer](../src/native.tsx) 在双回执核实后移除原发送占位，真实发送拒绝继续走原错误反馈和草稿恢复。重新打开时只读核实原回执，明确编辑沿队列回执取回原文，删除保留当前草稿。

[运行中权限窗口](../test/isolated/native-live-permissions-bundle.test.ts)用原派发 ID、子目标和完整报告确认子任务完成。新轮次等待宿主投递完成通知。已封存的旧轮次见[协作工具契约](../../../packages/agent/src/extensions/task/README.md#完成通知与观察)。

工作区外的两次写入在手动审批时各有一张卡。切到 Auto 后核对原卡退出与两个独立审核请求，切到 Full 后仍须在原执行上核对授权和实际写入次数。

[普通发送](../src/native-input.ts)携带的默认规划标记 `builtin.planning@1`（`mode: revision`）可由重新发送还原。[主进程](../electron/native-input-queue.ts)沿用[队列输入判定](../../../packages/agent/src/business/planning/queued-input.ts)，仅允许空扩展或这一项准确标记。携带显式计划、已选技能、未知扩展或附件的输入不能通过纯文本编辑。附件仍可随原输入引导、调序或删除。[单测](../test/native-input-queue.test.ts)覆盖保护条件，[Electron 回归](../test/native-live-permissions-electron.fixture.ts)核对取回原文和重新发送。

取舍和未采用方案见[紧凑审批与队列决定](../../../.agents/notes/implemented/feature/2026-10-22-native-approval-input-queue.md)。

直接历史只沿当前已观察 Message 的准确原 Execution 读取；Fork／Include 的封存 `originMessage` 不取得来源 Execution 后来的审批。原外部 Store／恢复边界继续适用。观察是现有响应的可选字段，不改持久格式，不公开私有审查正文或上下文；审批事实也不让未知工具版本进入旧结果分类。具体取舍见[审批观察决定](../../../.agents/notes/implemented/architecture/2026-10-09-native-approval-observations.md)。

[Core 授权](../../../packages/agent/test/isolated/execution/authorization-check.test.ts)、[HTTP 与 Client](../../../tests/isolated/unified-agent/client-interactions.test.ts)、[Main](../test/native-tool-messages.test.ts)和[审批卡](../test/isolated/native-approval-dom.test.tsx)分别验证权限判断、公开字段、封存隔离与原申请展示。[打包窗口](../test/isolated/native-bundle.test.ts)覆盖人工批准和 Auto 决定的冷读，[计划窗口](../test/isolated/native-plan-review-bundle.test.ts)核对计划答复和实际工具执行的独立记录。详见[交互历史](#原交互记录只读历史)与[权限规则](../../../docs/handbook/features/tools-and-approvals.md)。

## 原会话输入区权限与停止

[目录选择](../electron/caller/session.ts)在项目登记后读取当前 Store 的信任事实，仅对尚无决定的工作区保存首次授权。目录选择和首次输入准备均使用 `workspaceOnly: true`，不包含已有外部范围。已有项目沿用现有授权，首次输入准备只补齐 revision 为 0 的未授权项目。同一规范路径重建普通目录后，项目仍沿用原授权。撤销后禁止通过发送恢复授权，移除后重新添加使用新的工作区 ID。外部范围待确认不进入项目自动授权流程。

[桌面应用授权](../../../docs/handbook/features/tools-and-approvals.md#桌面应用授权)由专用电脑操作触发。新的 Shell 请求不会打开 Shell GUI 审批卡。

项目名称、会话与分区表单使用 [Dialog 的小型对话框布局](../../../packages/ui/src/desktop/components/ui/dialog.tsx)，与全窗[应用确认框](../../../packages/ui/src/desktop/FullPermissionConfirmationDialog.tsx)共用遮罩、标题和底部操作样式。表单保留输入焦点、字段校验和原操作的提交状态。全窗确认仍由独立原生窗口接管，取消、关闭与焦点恢复沿各自宿主处理。

已有会话的完全访问确认归[会话确认 owner](../src/native-full-permission-confirmation.ts)。工具和审批引起的同会话读取、权限快照暂缺或输入区替换期间，原生确认由同一请求持有。用户确认后等原会话的观察可写，再以新 observationId 提交一次原权限命令。切换会话、连接代次失效、实际读取失败或权限版本变化会退休旧确认。Main 继续负责原生浮层、焦点和权限命令准入。[桌面过程回归](../test/isolated/native-new-conversation-dom.test.tsx)扣住原读取，依次投递工具更新和审批，核对原确认、草稿、取消以及新观察接管后的单次提交，并验证权限冲突时可以重选。

已核实会话的权限菜单在同范围后台刷新期间仍接收选择。[会话权限选择](../src/native-full-permission-confirmation.ts)保留原会话和权限版本，等同范围的新读取可写后提交一次。权限版本变化或原会话失效会撤下待提交的选择，Main 继续独立核准可写状态。[权限浏览器回归](../test/isolated/permission-switch-browser.test.ts)覆盖刷新期间打开菜单、选择模式、草稿保留和恢复后的单次提交。

2026-12-07 Windows x64 隔离 Electron 使用实际浮层和模拟会话数据。连续采样覆盖工具刷新和审批卡在弹框后出现的过程，原弹框保留默认焦点。Esc 关闭后焦点回到主界面，审批卡、草稿和原权限保留。重新打开并在刷新中点确认，刷新完成前零提交，恢复后以新观察单次提交。该次验证范围为窗口交互及命令发起。

[未决权限范围](../src/operation-status.ts)按 Store 和实际写入目标判断。局部模式只影响同一根，设为默认会影响同 Store，信任写入影响同项目。所有未决记录保留原命令查询资格。旧选择的迟到回执不能接管新选择。

维护权限选择器、会话读取或摘要时，以[会话权限切换](../../../docs/handbook/clients/desktop/README.md#会话权限切换)为产品约定。回执确认后直接恢复选择资格。等待和冲突回读保持在权限范围内，避免通用写入的整页等待状态和整份会话回读。默认测试同时核界面连续绘制和主进程所需读取次数，允许调整实现并保留这两项行为。临时将权限等待接回页面通用忙碌状态时，浏览器回归在草稿可编辑断言处失败。 [必跑浏览器回归](../test/isolated/permission-switch-browser.test.ts) · [主进程回归](../test/native-permissions.test.ts)

普通 [Native 页面](../src/native.tsx)将 `permission.mode` 的等待状态留在原 [Composer](../../../packages/ui/src/desktop/Composer.tsx) 的权限触发器。触发器保留焦点，使用 `aria-busy`、`aria-disabled` 和原事件门禁防止重复选择。编辑、导航和阅读使用各自的控制，发送等到当前权限选择确认。`unknown/failed` 继续沿原结果和准确查询入口处理，项目读取信任申请与显式测试诊断沿原入口显示。

已有会话确认权限选择后，Native 在原触发器立即显示目标模式。[Main](../electron/native-caller.ts)通过[控制器](../src/controller.ts)将 SDK 核验的原命令保存回执直接合并进同一有效观察，并用新权限版本解锁。原命令的通知无论先到、后到或缺失，常规成功只需原写入，保留会话 View、摘要读取、Git 检查和既有阅读位置。其他位置的模式变更、冲突或回执不能补齐当前观察时，只读取当前会话的权限模式。读取短暂失败时随原会话后台退避，切换会话、信任变化或连接替换撤销该读取。明确写入失败时恢复已确认模式并用 Toast 反馈，回读后可重选。未知结果沿原命令查询。项目读取信任和工作区、连接、执行的变更仍沿各自准入处理。[交互过程验证](../test/session-shell-browser-runner.fixture.ts) · [成功、冲突和原命令查询回归](../test/native-permissions.test.ts)

2026-12-06，Windows x64／Bun 1.4.4，以 `e2dd13b7d` 对照本次改动，使用实际 NativeCaller、Client、HTTP 与 SQLite。从 Main 提交到新模式可读，修复前连续 12 次的中位耗时为 107.6ms，修复后两组各 12 次的中位耗时分别为 6.8ms 和 7.4ms。每组的会话状态读取与权限组合读取各由 12 次降至 0 次，过程中没有模型执行。该测量覆盖本机服务与主进程。 [权限回归](../test/native-permissions.test.ts) · [服务端回归](../../service/test/isolated/permission-http.test.ts)

同日在 Chrome 158 隔离桥的深浅主题及 500／1440px 四组窗口，共连续采集 783 帧。切换、Full 确认与取消、冲突、回读和恢复重选期间，原输入、阅读位置、模型按钮、摘要数值与分项均保持，权限触发器保留原节点，键盘未重复提交。监测到的会话选择、目录、消息、上下文、后台列表额外读取均为 0。浏览器与本机服务分别验证界面和读写链路，安装版 Electron 窗口另需各平台现有验收。 [浏览器回归](../test/session-shell-browser-runner.fixture.ts)

2026-11-28，在 Windows x64 的 Chrome 158 隔离构建通过 `--composer-menu` 验证深浅主题和 500／1440px 窗口，共 648 帧。分别核对提交等待、回执先到、回读接管、完全访问取消与确认、冲突回滚及恢复重选。原输入节点、草稿、消息数量和已上滚的阅读位置保持一致，等待时无重复写入。Main 回归另覆盖无 Store 事件的失败回读和未知结果仅查询原 ID。本轮窗口验证使用隔离桥，HTTP／SQLite 和运行中工具授权由各自回归验证。

历史完整、当前根 Run 已确认时，例行视图刷新不禁用停止按钮。若控制器暂时没有可写快照，Main 按原选择和历史代次定位目标，再读取当前 Run 和会话状态，核实原命令、工作区归属和上下文。切换会话或任务结束时不得改投其他目标。

`writeInput` 为首条发送、已有会话输入和首条重试设置 `sending`，并由 `write` 保持提交串行及历史准入。普通首发收到匹配原输入的创建记录和已发布的会话目录项后，撤下原消息的发送态。即使回执查询已经确认输入应用，只要原页面仍用首发表单，`sendLoading`、按钮禁用和 `sendFirst` 的提交检查就继续保护同一次首发。下一条草稿跟随原会话接管。首条输入已受理、当前会话仍未读到首轮 Run 时，保留忙碌状态，防止下一条草稿抢先启动新轮次。只有创建记录、没有对应输入回执时仍按会话实际状态恢复。已有会话用原命令对应的历史、运行、受理记录或已显示的队列项结束按钮转圈，队列项接替同一条临时消息。已观察到的结论按原命令保留，迟到的提交响应仍负责原草稿和附件核销。通用 `pending` 继续控制操作资格，已核实运行且草稿为空时可先显示停止图标，待写入与读准入完成后可操作。空间行内操作的临时禁用保留原悬停／聚焦显隐，选择器修复归[共享 UI](../../../packages/ui/README.md)。[新对话 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx) · [发送浏览器回归](../test/prompt-send-browser-runner.fixture.ts)

[发送过程夹具](../test/prompt-send-feedback.fixture.ts)逐帧核对鼠标和回车派发时的编辑焦点、标题与侧栏行、审核与模型按钮的节点身份，以及从本地占位到保存消息的先后次序。下方历史记录中的按钮时序已由上述首发规则取代。

2026-12-07 在 macOS arm64／Chrome 158 用 `bun apps/desktop/test/prompt-send-browser-runner.fixture.ts --attachment-sending-only` 核对深浅主题及 800／1280px 的首发与续发。隔离桥扣住提交响应并先发布新会话或保存消息。逐帧核对发送按钮与消息同时退出发送态、同一条消息只保留一份、附件单次接管以及输入焦点和下一条草稿保持。DOM 定向回归另覆盖运行先到、队列先到和状态回读。浏览器证据范围为隔离 renderer。

2026-10-18 Windows x64／Bun 1.4.3，基于 `f734245a` 加当前工作区改动：新增 Native DOM 延迟权限回归先在原实现复现发送按钮 `aria-busy=true`，修复后保原图标、草稿及空间操作节点，禁用点击零额外写入；实际输入、首条发送及重试仍显示发送忙碌。新对话整文件20项／549断言、会话导航10项／302断言、共享页面13项／95断言及 Desktop typecheck 通过。Chrome 155 隔离共享组件夹具在亮暗主题、1240／800／500px 和触屏下验证：原空间隐藏按钮禁用时透明度从0变0.45，修复后仍为0，悬停／聚焦为1，触屏始终为1，所有受测页面几何和滚动不变；500px 未挂载侧栏，不计作侧栏视觉证据。未运行完整安装窗口、其他平台及全量默认测试；原嵌套 `@keyframes` 优化提示保留。

2026-10-18 Windows x64／Bun 1.4.3，基于 `f734245a` 加本轮工作区改动：[Native 新对话整文件](../test/isolated/native-new-conversation-dom.test.tsx)19项／518断言通过，新增普通模式五阶段、原 unknown 查询／零重放、失败提示、Store／会话隔离及信任进度保留，并核菜单 mousedown 不再落入输入区空白聚焦。Desktop／UI typecheck 通过。Chrome 155 隔离共享 SessionPage／Composer 布局夹具复现原临时状态段使消息区下移47px；按 Native DOM 已核实的正常状态显隐修正后，1240／800／500px 三宽度的面板、阅读区、输入框几何及手动滚动位置均不变，多行草稿保持、零页面异常。该有限布局证据不代正式安装窗口、全量默认测试或其他平台；原嵌套 `@keyframes` 编译提示保留。

普通 Native 不再挂载独立的项目读取范围确认弹窗。首次与已有会话的明确发送分别由 [NativeConversation](../electron/conversation.ts)和 [NativeCaller](../electron/native-caller.ts)调用 [prepareWorkspaceAccess](../src/controller.ts)，按当前 Session 绑定的项目准备 Workspace Trust，自动授权仅覆盖项目目录。准备保留原 observation、trust revision、目录身份和范围摘要 CAS，以及原权限 journal；未知只查询原申请且零业务提交，切会话／Store／项目或替换观察后不沿旧观察继续。打开会话只读历史及核实执行状态，不自动授予范围；审批模式与工具硬限制独立。诊断 PermissionPanel 的显式信任／撤销入口继续保留。

同一 observation 的并发准备共享原授权和完成后的读取。已有会话发送期间，Main 只将准确原 trust command 的持久通知刷新推迟到准备结束，不让自身成功授权的通知使原输入失效；外来权限通知及导航仍立即使旧观察失效。即使通知已显示 trusted，原授权回执 unknown 时仍须查询原申请，核实不会自动发送。

[新对话 DOM](../test/isolated/native-new-conversation-dom.test.tsx)核普通页面不再出现范围确认，权限结果未知仍沿原 ID 查询，切会话保原草稿；[Main 权限回归](../test/native-permissions.test.ts)核已有会话准备授权时的未知回执、选择切换和过期观察均不提交工作，另核回执前原通知、并发重复发送、外来权限／读取范围变化，以及已显示 trusted 的 unknown 原申请不能跳过核实。原诊断模式与权限菜单断言保持；[真实窗口](../test/isolated/native-human-input-electron.test.ts)核首次输入、正常退出后冷重开和同文独立重交，重开不增加恢复申请、问答或模型调用。当前运行结果见[测试 owner](../../../tests/README.md#子-agent-协作-v11-验证)。

[NativeDesktop](../src/native.tsx)为已有根会话接入原 [Composer](../../../packages/ui/src/desktop/Composer.tsx)的请求批准／自动审核／完全访问菜单和停止按钮。模式沿现有 permission observation 提交，只改当前会话，不改工作区默认；请求批准直接提交 `accept_edits`，不再映射为旧 `ask`。Full 仍须原风险确认，确认绑定当前 generation、Store、Session、阅读选择与 history epoch；取消或切会话后的旧确认没有写入资格。模式选择不启动任务，也不清理原草稿；未读完历史、事实不可用或原权限申请未核实时等待。普通 Composer 的模式选择不以项目已信任为前提，也不自动设置信任或启动 Model；项目授权在明确发送前独立准备。诊断会话工具中的模式表单仍按其显式信任入口控制。原计划窗口按真实信任→Auto 顺序运行，由真实审核返回 `ask_user` 后保独立工具审批；完整审核、Files 与冷读断言保持；准确回归范围见[PC 迁移主线](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09pc-迁移完整默认回归)。

普通历史刷新保持已确认的审核标签。当前会话、已读历史和权限均已核实时，仍可打开权限菜单。提交前按最新状态验证操作范围。首次读取尚未确认模式时，入口显示禁用的「审核方式」。真实权限失败撤销原资格，恢复后重新读取。见[权限手册](../../../docs/handbook/clients/desktop/README.md#会话权限切换)、[权限选择器](../../../packages/ui/src/desktop/PermissionSelector.tsx)与[窗口回归](../test/isolated/native-session-shell-dom.test.tsx)。

停止沿现有 [NativeCaller](../electron/native-caller.ts)保存并提交 `command.cancel`，目标是已核实当前 Store／Session 活动 Run 的 `originCommandId`。它不新增停止端口，也不把申请当成终态；原保存／提交中／未知申请禁止重复，准确结果仍由原 Run 和持久申请核实。只读子详情没有这组控制，切换阅读不停止原工作。

[原页面 DOM](../test/isolated/native-new-conversation-dom.test.tsx)核模式、Full 取消／跨会话确认撤销、草稿和零任务提交；[原 Main 权限](../test/native-permissions.test.ts)保独立原申请及未知结果。[实际源码外 Auto 窗口](../test/isolated/native-auto-approval-bundle.test.ts)经完整候选的默认 Core／Service／Main 和原 Renderer，核批准、拒绝、请求人工、无效审查结果和审批中准确停止。转人工保原原因，只有实际批准产生准确文件效果；拒绝终止原任务，停止后迟到批准没有效果。普通退出后五种原记录完整冷读，Provider 与回答次数保持。该窗口只证明本机 macOS 当前 Store；全部封存／恢复、完整 PC 和独立迁移审查仍开放。实际执行及原失败见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原会话权限停止与自动审批闭环)。共享 Composer、Core／公共 API、SQL 和私有持久格式均未改。

2026-12-01，macOS arm64 的[隔离 Auto 窗口](../test/isolated/native-auto-approval-bundle.test.ts)用生产组件、配套 Service、SQLite 和本机可控审核端点核对拒绝、问卷答复、新审核和文件终态。原写入零派发，答复卡退出后新审核可见正确问题与选项，批准前无文件，批准后原文件效果一次。终态与冷重开显示同一轮拒绝、问答和成功回执，保留一条最终回复。六种场景整文件 1 项／157 断言通过，冷读时累计 20 次 HTTP 模型请求未增加。

2026-12-29，macOS 桌面 [C 组收敛](../../../docs/plans/2026-12-28-approval-context.md#c-组收敛与验收)移除旧测试构建替换。[子任务实窗](../test/isolated/native-child-stream-electron.test.ts)通过正常 Service 装配验证两次委派审核，子 Shell 拒绝后原文件仍在，两个子任务均可完成。100 次切换 P95 为 192 毫秒、7 个主线程长任务，65 项断言通过。[审批实窗](../test/isolated/native-auto-approval-bundle.test.ts)验证待审、批准、拒绝、技术失败、停止与重开，239 项断言通过。受控端点不计真实模型额度。

在 `7ef4d71af` 后按产品决定[启用新策略](../../../docs/plans/2026-12-28-approval-context.md#默认策略切换)。macOS 桌面实窗使用默认 Service 和本机受控端点，两条不同措辞的委派均分别记录一次批准。子任务越权 Shell 未派发。启用、移除旧兼容和提交前复核三轮各完成 100 次主子会话切换，P95 分别为 182、187 和 193 毫秒，每轮通过 65 项断言。审批等待、技术失败、精确停止和冷读不重放另通过 252 项断言。

切换前因[真实验收](../../../tests/e2e/live/model/README.md#c-组收敛验收)未通过，当时仍采用原默认策略。复验实际只审核一条委派，子 Shell 请求不变。初次 100 次切换 P95 为 199 毫秒、10 个长任务，未通过少于 10 个的要求。无其他测试同时运行时重测 P95 为 193 毫秒、5 个长任务，32 项断言通过。两次最大长任务均为 54 毫秒，无法据此确定波动成因。审批窗口复验通过 252 项断言，11 次冷读后仍为 33 次受控请求。记录在本机 `dist/acceptance/approval-closure-e532` 的 child、default-child、solo、auto 和 default-auto 日志。下列早期实窗成绩仅适用于各自构建。

2026-12-28，[必要事实与极高风险保护](../../../docs/plans/2026-12-28-approval-context.md#必要事实与极高风险保护)在隔离的 macOS Electron 实窗上复核。M 复用 L 的绑定，通过 352 个断言。N、O 各通过 384 个断言，默认制品通过 239 个断言。候选的四个外部写入请求分别完成一次执行条件调查，等待时未写入，批准后写入一次，拒绝、技术失败和停止均未派发。每份制品冷读 11 条原始记录，未重放。默认制品未收到候选材料。窗口使用受控端点，另有[真实模型评测](../../../tests/e2e/live/model/README.md#必要事实与极高风险保护)。

2026-12-28，[审核输出与版本选择](../../../docs/plans/2026-12-28-approval-context.md#审核输出与版本选择)使用隔离配置分别构建 macOS Electron 候选 K、L，在受控端点各通过 352 个断言。默认制品通过 239 个断言。候选均验证等待中只做一次执行条件核验，批准后写入一次，拒绝、技术失败或停止均未写入。三份制品分别冷读 11 条历史，核对原会话、停止状态和无重放。候选开关仅在测试构建脚本中生效。

2026-12-28，[必要事实核验](../../../docs/plans/2026-12-28-approval-context.md#必要事实核验与宿主裁决)使用[受控实窗](../test/isolated/native-auto-approval-bundle.test.ts)。macOS Electron 的 I 候选通过 336 个断言，默认制品通过 239 个断言。四次外部文件操作在同一审核中各核实一次执行约束。第一次回复不产生最终决定，第二次等待时分别验证批准、拒绝、审核不可用和停止，只有批准执行一次。两份制品均在重开时核对 11 条历史，不重发。实际桌面使用本地受控模型端点，独立的真实模型实验不派发业务操作。

2026-12-28，[压缩来源与正文范围](../../../docs/plans/2026-12-28-approval-context.md#压缩来源与正文范围)使用受控测试构建选择 F。macOS Electron 最终候选 258 项、默认客户端 238 项断言通过。均检查审批等待时未写入、批准后一次写入、拒绝和模型服务异常不派发、停止取消及冷读 11 次无重放。跨轮原文与文件同时存在的比较另由 [Service 回归](../../service/test/isolated/action-review-history.test.ts)核对，三组真实模型回放没有工具执行器。

2026-12-28，[主模型上下文与授权引文候选](../../../docs/plans/2026-12-28-approval-context.md#主模型决策上下文和独立授权证据)由单独测试构建注入，只在隔离 Electron 实窗生效。候选 258 项、默认 238 项断言通过。四次外部写入的当次公开说明进入候选背景，原用户消息仍独立。检查等待、批准一次、拒绝与服务失败不写入、停止后取消和 11 次冷读。两次均为本地受控提供方，真实模型终评另在独立回放中执行。

2026-12-28，[四级风险候选](../../../tests/e2e/live/model/README.md#四级风险认知验收)的两份 macOS Electron 受控制品通过 254 和 238 个断言。候选制品四次外部写入均未把最低等级传给模型，仍携带执行前目标检查。默认制品四次均保留原下限。两者都验证了等待期间无写入、仅批准后写入、拒绝和服务失败保持未派发、停止后取消，冷读 11 个会话后仍为 33 次请求。证据依次为 `dist/acceptance/automatic-check-ef3a122a-70d4-4dc4-bf8c-7c889ab43ff6`、`dist/acceptance/automatic-check-ce88e3c8-f27a-4f79-91cc-939b14ee4213`。实窗使用受控本机模型，控件动作及超长上下文由独立的核心测试和真实审批回放覆盖。

2026-12-28，[任务连续性与执行保证](../../../tests/e2e/live/model/README.md#任务连续性与执行保证验收)分别使用两份独立的 macOS Electron 制品。隔离候选通过 246 个断言，四次工作区外文件新建的审核都包含目标必须仍不存在、目标变化则停止的执行检查，Shell 无候选任务字段。默认制品通过 234 个断言，未收到候选材料。两次均核对了等待时无写入、批准后一次写入、拒绝或审核失败时未派发、停止后取消、冷读 11 个会话不重放，请求总数保持 33。候选与默认制品的本机证据依次保存在 `dist/acceptance/automatic-check-4316c966-e97a-4291-8971-df5fd3f3f9f7`、`dist/acceptance/automatic-check-3baba50b-5185-4b75-9008-5d828cafacf7`。实窗使用受控端点，真实模型结果另计。

2026-12-28，任务级授权追加验证使用两份独立的 macOS Electron 测试制品。默认制品通过 234 个断言。另一份仅在测试构建时选择非 Shell 候选，受控端点确认四个外部写入请求带有任务上下文，Shell 不带该字段，通过 242 个断言。两次均在等待时确认目标文件不存在，批准后校验文件内容，拒绝、无效回复或停止后保持未派发，冷读 11 个会话时模型请求数保持 33。夹具曾误取前一会话的停止命令，已按 Store 与会话定位，并核对冷库中的原任务编号。证据分别保存在 `dist/acceptance/automatic-check-55b0bca9-6981-490f-89d9-135ebee64038`、`dist/acceptance/automatic-check-27d57ce2-9a32-4cdd-b328-fbddc907ee5f`。测试制品使用受控端点，默认绑定不变。[真实审批准确率](../../../tests/e2e/live/model/README.md#任务级动态授权验收)独立判定。

2026-12-28，macOS arm64 的[原生 Auto 窗口](../test/isolated/native-auto-approval-bundle.test.ts)补充了外部写入的拒绝、审核返回无效和停止后迟到答复。使用真实的 Electron 窗口、配套 Service 和单独的本机模型端点。等待时原工具行只有一个审核中图标，文件尚未创建，输入区可见，未出现人工卡。批准后读到预期内容，拒绝和技术失败均无文件，停止后显示“你已停止”，迟到答复未使操作派发。两次取消均查到原命令。冷重开读取 11 个会话，停止态保留“自动审批已停止”的可访问名称，所有外部写入均无“正在自动审批”残留。模型请求总数仍为 33。整文件 1 项、227 断言通过，另有 81 项审批与呈现测试通过。截图和原始状态保存在 `dist/acceptance/automatic-check-b957dbff-4e31-49a6-9494-5d118907d041`。验证针对默认合同，未在客户端启用[未通过的非 Shell 候选](../../../tests/e2e/live/model/README.md#审批上下文整改验收)，不包含 Windows 实机。

2026-12-28，macOS arm64，在[桌面隔离驱动](../test/native-child-stream-electron.fixture.ts)验证 Auto 双子任务。仅测试预加载选用 R，受控提供商收到两次委派审核，保存两条独立的单次批准及原任务内容。核对首屏、追加、完成，两个子任务分别结束并交付。100 次主子切换最终一轮 P95 为 186 毫秒，长任务 6 次，另两次运行分别出现 12、13 次，超过原有少于 10 次的限制。性能存在波动，保留原阈值。默认 Auto 窗口另通过 239 项断言，冷读 11 个会话无重放。真实模型实验与[隔离 Service 的 MCP 远端派发](../../service/test/isolated/mcp-source-default-child.test.ts)分别验收。

在[证据范围与方案引用](../../../tests/e2e/live/model/README.md#证据范围与方案引用)的隔离 U 制品上，桌面 Auto 收到两次委派审核。主子会话切换 100 次，P95 为 196 毫秒。另一个桌面窗口验证了审核中、批准、拒绝、无效回答、取消、重新打开及不重放，共 239 项断言。桌面窗口使用受控应答，真实提供商仅用于独立审核。默认客户端未启用该候选。

在[操作对象与生效条件](../../../tests/e2e/live/model/README.md#操作对象与生效条件)的隔离 X 制品上，受控端点验证工具定义与实际委派目标分开传入，两次委派分别交付。100 次主子会话切换 P95 为 174 毫秒。独立桌面 Auto 回归通过 239 项断言，核对等待、拒绝、技术失败、停止和 11 个会话重开后无重放。真实审核结果另列，未更改默认客户端。

在[精简授权与时间指引](../../../tests/e2e/live/model/README.md#精简授权与时间指引)的隔离 Y 制品上，受控端点确认两次实际委派都收到了新指令。主子切换 100 次，P95 为 195 毫秒。另一个独立 Auto 制品核对等待、拒绝、停止和重开后无重放，239 项断言通过。真实模型对照使用合成会话，默认客户端没有指令切换入口。

2026-12-29，macOS 桌面[终轮上下文验证](../../../tests/e2e/live/model/README.md#终轮审核上下文)使用隔离预加载构建。两次委派请求均将审核上下文与真实操作分开，提问本身不授予权限。子 Shell 继续收到原请求，拒绝后文件未删除。首次打开、流式追加、延迟元数据、重开和任务完成均核对。100 次主子切换 P95 为 184 毫秒，长任务 6 次，65 项断言通过。独立默认 Auto 窗口 239 项断言通过，含等待、批准、拒绝、故障、停止与 11 次冷读，受控提供方调用数保持 33。证据在本机 `dist/acceptance/approval-final-context-e532` 与 `dist/acceptance/automatic-check-a3d4a39e-8696-4175-bf48-d64258271910`。

2026-12-29，[审核职责对照](../../../tests/e2e/live/model/README.md#审核职责与必要证据)在 macOS 实窗上用本机受控端点验证。首次启动未预加载测试夹具，观察到默认工具审核输入，未进入候选。加载隔离装配后，分别核实两次创建子任务的审核指令将业务质量交给执行者，讨论材料不能授权行动。子 Shell 拒绝未派发。初次打开、追加、两项完成及延迟元数据时的重开均保留预期内容，上一轮尾部缺失未复现。100 次切换 P95 为 184 毫秒，主线程长任务 4 次，61 项断言通过。默认 Auto 窗口 239 项断言通过。审核待决可停止，拒绝、故障及停止时未派发，11 次冷读后提供方请求保持 33 次。记录保存在本机 `dist/acceptance/approval-duties-e532` 和 `dist/acceptance/automatic-check-e3855f81-186f-49ff-a867-9344ab6c4704`。

2026-12-29，macOS 桌面 Auto [语义等价验证](../../../tests/e2e/live/model/README.md#操作影响与语义等价)用隔离 Electron、配套 Service 和受控模型。新建两项内部委派，分别用肯定和否定措辞限制发布，核对原文、两次审核、实际子会话及 Shell 拒绝后零派发。最初测试驱动仍断言旧的第二条原文，已按新输入同步。100 次主子切换首轮通过，P95 为 185 毫秒。最后构建在延迟父工具元数据的一次重开中缺少先前显示的末尾片段。相同构建及断言独立复测 57 项通过，P95 为 189 毫秒，长任务 5 次。未定位该波动的原因。独立 Auto 窗口 239 项断言通过，核实等待、批准、拒绝、故障、停止、迟到答复与 11 次冷读，重开后请求仍为 33 次。本机记录保存在 `dist/acceptance/approval-equivalence-e532` 与 `dist/acceptance/automatic-check-93c791ea-a157-413e-8e71-2fa80097b01c`。

2026-12-29，[独立前提评估](../../../tests/e2e/live/model/README.md#任务范围和独立前提)使用本机隔离桌面及受控应答。核对两次委派均显示新建任务的即时动作和名称，不将其解释为现有接收者。子 Shell 拒绝后未派发，子任务继续完成并在重开后保留结果。首次 100 次切换 P95 为 277 毫秒，主线程长任务 37 次，最长 53 毫秒，未过性能门槛。未修改代码和断言，单独重跑 P95 为 185 毫秒、长任务 6 次，57 项断言通过。首次波动原因尚未确认。独立 Auto 窗口 239 项断言通过，覆盖等待、拒绝、批准、技术失败、取消及迟到应答，冷读 11 个会话时请求数保持 33。两次记录保留于本机 `dist/acceptance/approval-bounds-e532`。

2026-12-29，[裁决稳定性验证](../../../tests/e2e/live/model/README.md#同一操作的授权风险与裁决稳定性)使用 macOS 桌面实窗和受控服务。首轮 100 次主子导航切换 P95 为 189 毫秒，主线程长任务 4 次。最终保留原 Shell 请求，复验 P95 为 184 毫秒，长任务 5 次。核对子任务 Shell 拒绝、未执行、继续回答和重开不重放，55 项断言通过。独立 Auto 制品覆盖等待、批准、拒绝、技术失败、停止和迟到应答，239 项断言通过。冷读 11 个会话时请求数保持 33。最终构建首次复验在手动卡片悬浮提示等待时超时，自动操作已按预期结束。保留该次截图和日志。相同构建与原断言重跑全例通过，尚未确定超时原因。模型对照另用隔离合成会话验证。日志保留在本机 `dist/acceptance/approval-stability-e532`。

2026-12-29，[按执行会话审核](../../../tests/e2e/live/model/README.md#按执行会话审核)在 macOS 桌面实窗使用受控端点。两次委派和 100 次主子切换后核对子任务 Shell 拒绝、未派发、继续回答和重开无重放。切换 P95 为 184 毫秒，主线程长任务 7 次，55 项断言通过。独立 Auto 窗口 239 项断言通过，覆盖等待、批准、拒绝、故障、停止和迟到响应，冷读 11 个会话时端点请求数保持 33。记录在本机 `dist/acceptance/approval-session-e532` 下的 `desktop-child-late.log` 与 `desktop-bundle.log`。同一子会话跨轮的实际 MCP 派发见[服务回归](../../service/test/isolated/mcp-source-default-child.test.ts)。本次没有重测下文在切换前已产生拒绝记录的额外负载。

2026-12-29，[按当前任务审核](../../../tests/e2e/live/model/README.md#当前任务的审核范围)验证使用 macOS 隔离桌面与本机受控端点。先按原双子任务流式页面核对 100 次切换，P95 为 199 毫秒，主线程长任务 8 次，保持少于 10 次的门槛。随后由第一个子任务请求 Shell，审核收到本轮用户指令与该任务的委派。核对数据库中的单次拒绝、未派发、临时测试文件保留、子任务继续回答、两份结果正确交付、父任务完成及重开不重放，55 个断言通过。独立 Auto 窗口 239 个断言通过，冷读 11 个会话时请求数保持 33。分别见本机 `dist/acceptance/approval-agent-local-e532/desktop-child-late.log` 与 `desktop-auto-complete.log`。

**带拒绝记录切换的额外负载未通过性能检查。** 在切换前就请求子 Shell 的实窗中，拒绝、未派发、原文件、两份结果交付及历史重开均已核实。最后一次 100 次切换的 P95 为 197 毫秒，记录到 42 个主线程长任务，超出原门槛。另有并行或独立运行出现 52、10 和 23 次。记录见同目录的 `desktop-child-delivery.log` 等文件。原页面上的结果不能证明带拒绝记录时的切换性能。本次没有改动客户端渲染或放宽门槛。

2026-12-29，[统一非 Shell 审核](../../../tests/e2e/live/model/README.md#统一非-shell-审核与回归基线)仅由测试预加载按 MCP 和委派域绑定。macOS 实窗使用受控端点，核对两次委派、首次进入子会话、父子切换及完成，42 项断言通过。100 次主子切换 P95 为 188 毫秒。一次复测出现子任务已经送达、父工具快照还在派发的时序差。夹具改为等待两条子任务与各自成功的父工具记录同时可见，再保存供后续核验的快照。保留原有成功状态与持久记录核验。受控端点确认完整委派指令可见，路由标记不再充当接收方事实。独立 Auto 窗口通过 239 项断言，覆盖审核等待、批准、拒绝、无效响应、停止和迟到回复。等待时无外部写入，拒绝和停止未派发。冷读 11 个会话保留停止态，端点请求数保持 33。真实审批回放单独计分，桌面制品没有运行时分组入口。

在[方案采纳与必要条件](../../../tests/e2e/live/model/README.md#方案采纳必要条件与实际后果)的隔离 Z 制品上，受控端点核对两次委派的三项指令和执行目标。100 次主子切换 P95 为 191 毫秒。独立 Auto 窗口完成 239 项断言，观察审核等待、批准、拒绝、无效响应、停止及冷启动，拒绝与停止未派发，重开未重放。运行时没有供默认客户端切换的参数。桌面测试使用受控模型，真实模型另在隔离审批回放中验证。

## 输入区上下文占用

2026-11-09，Windows／Bun1.4.4：同会话Loop刷新不再主动关闭权限、模型和附件弹层，操作资格暂缓与Full原确认失效仍独立核验；模型弹层按稳定会话scope关闭，不按临时读取状态关闭。上下文读取失败／空结果后台退避恢复，离开范围取消重试。UI25项、Native数值IPC34项及上下文DOM6项共65项覆盖未变化的弹层与读取恢复。最终Core冷读与Service子Loop两个完整文件13项／123断言通过，核同一数据冷读前后计数一致及无新增metadata字段。Desktop／UI／Agent／Service类型和八workspace静态边界通过。Chrome156隔离生产组件与模拟桥接在深浅主题、500／1440px四组合中，让三种弹层各经历三次刷新开／关，共432帧均保留原节点和可见性；同轮权限等待72帧、公共表单／开关检查保持通过，共10组。Core复用原模型请求中已经封存的工具正文，并核对既有Store／Session／Run、调用、消息来源及不可变终态结果；不新增metadata字段，不改变统计数据结构，不重新执行工具或调用现在的格式器。主／子Agent及Run／step工具共用该通用路径，新增工具无需登记。相同事实在运行中、结束后和重启后保持同一统计口径；确实缺少原请求或来源冲突时才不可估算。本机原会话使用现有数据库只读回验得到42944／262144 tokens（约16%），业务游标不变；这验证原数据可用，运行中的客户端界面是否采用当前后端另行核对。本机原始证据已缺失。

[NativeDesktop](../src/native.tsx)通过 [useNativeContextUsage](../src/native-context-usage.ts)向共享 [Composer](../../../packages/ui/src/desktop/Composer.tsx)传只读上下文估算。圆环的比例固定为 totalInputTokens / contextWindowTokens，分母是最近已保存原请求所属冻结模型的完整窗口，不能使用累计缓存率、累计输入或API中扣除输出预留后的 utilization。浮层标明约数，显示上下文已用与总容量；窗口容量未知时显示未知。尚无可用估算时，原圆环保留空轨道，已核实的同模型窗口继续显示，当前估算显示未知；新对话缺少上下文数据时隐藏圆环与浮层，已有会话仍保留未知状态。累计缓存命中率与命中／总量放在同一圆环的提示中，不单独显示工具栏文字。模型入口与圆环相隔8px，宿主已提供模型时不再渲染空名称节点；模型弹层默认top-center并保留视口避让。圆环由共享 Composer 直接渲染为无点击操作的状态图标，保留悬停与键盘聚焦的详情提示。首次打开目标会话时，两路 hook 分别返回读取待定状态。支持历史预览且会话超过单页序位范围时，Main 可在正文分页期间为上下文估算读取最多 24 条最新消息，核对原执行、会话上下文和前后同一持久游标。只在 renderer 已知的选择、水位和游标一致时接管摘要与圆环。两处共用当前展示帧的上下文估算和格式，恢复缓存会话时也采用同一份快照。完整历史确认同一原回复时复用已核实结果，否则按正文来源读取。同一视图的历史水位前进时，摘要和圆环保留上次已核实的上下文估算。新估算就绪后就地更新占用条和分项，已展开的列表保持展开。会话、上下文选择、模型或权限失效仍走原隔离规则。已核实的累计缓存可以先查看。暖回目标会话沿用其已核实数据。真实失败、无样本或无可用估算会结束占位，无缓存样本时提示明确显示暂无数据，圆环仍保留，原错误事实保持，输入、权限与停止资格不等待指标。上下文无可用结果也沿原有界缓存记住对应消息／模型的只读展示状态，避免返回时重新插入占位；读取失败或终态尚未取得估算时，从500ms退避只读重试，最长间隔30秒；切换会话、读取资格撤销或离开时取消计时及原读取。新选择仍重新读取，模型、正文、来源或观察边界变化继续失效。

2026-11-05，Windows x64／Bun1.4.4：首次打开的隔离 Native 页面修前记录为70%／2%→两项消失→30%／4%；修后深浅主题在选择、模型准备、历史读取、两路指标分别返回及缓存往返的400帧中始终只有一组原指标节点，依次为原会话数值、静态读取状态、目标会话数值。18张阶段截图已目视核对；历史就绪而指标仍待定时，输入可编辑、原停止按钮可用。原会话页、缓存、上下文和输入编辑四个完整文件31项／425断言通过，包含失败结束占位及后续重新打开恢复；Desktop／UI类型和定向Biome通过。该结果覆盖生产编译样式与实际Native组件的隔离浏览器过程，不扩大完整Electron窗口、安装或其他平台资格。

[右侧摘要](../src/desktop/use-conversation-summary.tsx)随会话立即切换，使用当前会话的已核实统计。无缓存的历史会话在首次读取期间显示「-」，读取完成后一起更新总量和分项。空会话或确认无法计算时显示零。同一会话刷新保留上次有效值，不另设切换超时，见[整页回归](../test/isolated/native-session-shell-dom.test.tsx)。

[Main reader](../electron/tool-messages.ts)的 `toolMessages.contextUsage` 可读取已观察的完整助手消息或当前活动 Run 中已派发的顶层 Model。活动请求须与 Main 的准确执行观察匹配。历史路径另核对成功 Model 的正文和来源。两条路径都调用现有 `getContextEstimate`，沿用原读取租约和轻量 Session 状态复核，只交付当前上下文的模型、来源、数字和分项。估算与模型窗口分别显示。当前读取只得到容量而没有新估算时，可保留同 Store、Session、上下文选择及兼容模型的上一份数字，刷新期间沿用原显示格式；跨模型配置变更、重置或失去读取资格则撤下。重新进入会话仍沿用已保存估算与原读取路径，不增加重新计算或模型调用。原 Run 配置有唯一可核实的模型，且该模型未声明窗口时，采用与模型目录一致的 256K 默认呈现值。默认值不参与 Provider admission。

压缩发布后且当前选定上下文没有新增内容时，圆环和摘要直接消费同一会话快照中的压缩后统计。实时压缩行等待同一 View 的发布确认，避免先显示新记录再切换圆环。新内容进入上下文后，圆环和摘要在估算刷新期间保留已核实的压缩值。已确认的压缩重置使旧压缩值和同一助手消息的等待状态失效，允许重新查询展开后的窗口。Renderer 只按会话中已观测到的请求展示统计。下一轮的模型选择、窗口及配置版本不进入统计读取与显示缓存键，切换时不发起读取或重算。分项合计与基线预测一致时不再显示旧的独立估算说明。配置标识只用于同一配置的相等校验。API 的完整历史预测、实测基线和来源限制归 [Core owner](../../../packages/agent/src/context-estimate.README.md)。

普通回合结算后，相同上下文的 Main 查询从 Service 获得保存的数值及当前观察游标。重开不需要重建原模型输入和所选历史。旧回合、进行中的回合或新上下文仍可实时估算。对于最新助手消息只有有界预览的旧长会话，Main 用同一原成功 Model 回执中已取得的正文核对预览记录的字节数和摘要。核实后可在完整正文加载前显示估算，摘要异常时保留未知。原选区、水位和读取租约仍逐次核对。 [Main 数值回归](../test/native-tool-messages.test.ts) · [回合统计与失效](../../../packages/agent/src/context-estimate.README.md#回合结算)

macOS 实际窗口回归检查压缩前后的原消息、退出后重开的上下文、活动压缩进度、模型切换和选择隔离。切换期间圆环读数不变，使用新模型完成压缩后才显示新窗口。 [实际 Electron 场景](../test/isolated/native-compression-electron.test.ts)

Renderer按generation、Store和history epoch清空有界显示缓存，按会话、工作区、context selection保存最多12项，并逐次核对原消息和实际执行的模型，保留原统计对应的窗口容量。已保存消息高水位推进时，预测读取保持一个在途，只追读最新目标。当前比例取对应目标的估算，容量及累计缓存可独立显示。会话选择或原可读范围变化时撤销相应数据。Main 确认缺少原请求证据后，同一原助手回执的额外工具或流式消息不会重复触发估算。短暂校准保留原读取，并等同一选择重新就绪再追读。临时失败的重试间隔从 500ms 到 30s，最多重试七次。普通无关重绘和缓存率变化不触发新读取。迟到响应与失败不发布旧范围，切换、重载和退出取消所属读取。[数值IPC与来源回归](../test/native-tool-messages.test.ts)和[占用DOM回归](../test/isolated/native-context-usage-dom.test.tsx)分别核只读范围、分母独立、异常计数、迟到取消及显示隔离。

2026-10-20，Windows x64／Bun1.4.3，`5dba8a6b`工作树加本次接线：`bun test --parallel=1 --max-concurrency=1`运行上述数值IPC、占用DOM、原累计缓存DOM与共享页面四个整文件，34项／317断言通过；UI／Desktop类型、15个相关源码／测试的Biome、文档、边界与测试归属检查通过。Chrome155沿实际Composer与Native编译样式核深浅主题各1240／360px四组，覆盖悬停、键盘、Escape、真实零、未知容量及显示独立；另以实际NativeDesktop和明确隔离Main替身核会话切换，缓存70%／30%时圆环分别为68%／20%。未运行本轮安装版IPC窗口或其他平台；前轮已确认的环境停止控件壳层测试既有失败仍不作为本次通过证据。Main数值端口新增后，开发热更新页面不足以加载它，须完全退出并重新启动客户端。

2026-11-24，Windows Chrome 158 使用实际上下文 hook、Composer 和生产样式的隔离桥，206 帧覆盖 68%、看图后的估算未知、持续回复和新回执恢复到 84%。总容量 500、累计缓存 91%、圆环和草稿保持。读请求只发生在已有估算、发现缺证据和下一有效回执三个节点。真实 Runtime 与 SQLite 合成图片用例另核原模型和图片工具时序、零额外图片读取和零模型派发。

2026-11-25，Windows x64／Bun 1.4.4 的隔离 Service／SQLite 用 400 条约 1.51 MB 文本和旧用户图片回放。两种端点预热后各测 20 次，估算收尾的完整 View 为 776,534 B，轻量状态为 1,165 B，HTTP 至 EOF p95 由 76.23 ms 降至 2.44 ms。文本轨迹携带旧用户图片时，30 次并发估算对照单次用量的 CPU 时间分别为 6.84–6.99 秒和 0.23–0.25 秒，图片正文读取为 30 次和 1 次。私有提交量相对阶段起点的峰值增量分别为 861–953 MiB 和 72–93 MiB。统计范围为同一含 Service 与 SDK 的本地 Bun 测试进程。 [Main 数值读取](../electron/tool-messages.ts) · [同作用域估算回归](../test/isolated/native-context-usage-dom.test.tsx)。本机原始证据已缺失。

## 原输入区累计缓存命中率

[NativeDesktop](../src/native.tsx)通过 [cache metrics adapter](../src/native-cache-metrics.ts)给原 [Composer](../../../packages/ui/src/desktop/Composer.tsx)传累计缓存用量，在上下文圆环的悬停提示中显示原累计百分比及完整命中／总输入 token；它与上方上下文占用的分子和分母独立，展示实现见 [UI owner](../../../packages/ui/README.md)。缓存文字不单独占据工具栏；读取中保留圆环，无样本时提示明确说明暂无数据。完整历史读到固定高水位后，按所选会话全部已观察的完整助手消息读取，不限于 View 近200项；真实 cached input为0且input大于0才计作已核实的0%样本，缺缓存字段或总量为0不补造样本。分叉／包含的封存消息保原来源，同一个原 Store／Model Execution只计一次。后台历史／View 校准和新一轮用量读取期间，保留同一阅读范围内、正文与来源仍匹配的已核实样本；新样本整批核实后才更新累计值。原消息改变或移除即剔除对应样本；切换会话复用目标会话内正文和来源仍匹配的已核实终态样本。新消息、未取得样本的记录及显式重试沿当前 viewSelection 读取。generation、Store 或 history epoch 变化清空旧指标快照。失败保留仍匹配的原样本，可显式重新读取，不启动或重放任务。

[Main reader](../electron/tool-messages.ts)沿已有有限IPC增加 `toolMessages.usage`，复用close与所属read lease，每批至多32个已观察 Message ID，从当前生成 Client GET核原 Model Execution／Session／Run、成功结果和准确content，以及前后连接与原消息未变。它只返回已核实的缓存命中／未命中token；整数、非负及cached不大于input分别校验，不将缺失视为0。封存来源读取不可变Model用量，不借来源Run后来状态取得热事实；当前Store保存的旧Store结果另核终态出处，foreign active拒绝。读取失败不发布部分新样本；原历史正文、权限与准确停止继续独立，未新增Core／HTTP／SQL／私有持久格式。

[Main与有限IPC测试](../test/native-tool-messages.test.ts)、[原Composer DOM](../test/isolated/native-cache-metrics-dom.test.tsx)和原[源码外默认窗口](../test/isolated/native-bundle.test.ts)分别负责来源资格、累计／去重／迟到／无样本和默认SDK用量的首次及冷读。实际输入与结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原输入区累计缓存命中率)；累计口径与来源核验保持，完整PC、全部恢复组合、资源退出和全阶段独立审查仍按原计划核对。

2026-11-05，Windows x64／Bun1.4.4，按本轮确认调整默认展示：缓存文字常驻默认0%、最小宽度70px并居中，圆环在新对话、读取、无样本及失败时保持原节点。修前原冷页几何回归实际复现指标组在读取结束后缩短并右移18px。修后单独执行原[浏览器几何回归](../test/session-shell-geometry.fixture.ts)的指标与会话两段：深浅主题、500–1920px共36组／5806帧通过，覆盖两路读取分别返回、0–100%文字、无样本、键盘详情／Escape、新对话往返、草稿及上翻阅读位置；已观察相关阶段截图，未见指标显隐造成的跳动或重复输入区。四个相关整文件42项／591断言、UI／Desktop类型、定向Biome与文档检查通过。本轮使用实际Native组件与生产编译样式的隔离Main夹具，未复验完整安装版Electron或真实模型。本机原始证据已缺失。

## 会话工具栏显示快照

[NativeDisplayCache](../src/native-display-cache.ts)仅保留进程内展示数据，每个模型／指标／审核标签缓存至多 12 项、总计 16MiB，单项超过 4MiB 不保留；按访问顺序淘汰，没有隐藏的会话组件或持久存储。模型目录按当前 generation、Store 和配置 revision 隔离，分别保存每个 Session／Workspace 及新对话准备页的已读事实；返回时不先清空标签，后台 GET 完成前模型与发送仍不可用。缓存率按当前 generation、Store、Session、Workspace 和 history epoch 隔离，复用时逐条核当前已读消息的准确内容与来源，去重、真实零和缺样行为保持；读 lease 仍绑定新的 viewSelection，迟到读取不能替换其他会话。

[会话选择](../src/desktop/use-session-selection.tsx)锁定目标并撤销旧操作资格。命中完整展示缓存时先恢复目标正文和只读输入区。缺少配套缓存时，[共享会话页](../../../packages/ui/src/desktop/session-page/use-session-page.tsx)保留布局，将历史和页脚同时隐藏并设置为不可交互。草稿、模型及首屏历史确认后再显示，准备中间值不能作为可见内容或操作依据。选择和草稿失败仍停留在目标页。读取与写入范围见[模型选择](planning-and-settings.md#native-provider-与下一次模型选择)。

进入定时任务页时丢弃本次导航的模型预读交接，返回会话时重新核对模型目录；原历史校准与未发送草稿保持。[定时任务 DOM](../test/isolated/native-scheduled-tasks-dom.test.tsx)核往返读取、原草稿和零额外创建／发送。

成功读取模型目录后，原路由缺失、禁用或不再适用时，输入区仅呈现“选择模型”。选中可用模型前，新轮次发送保持禁用。

[模型 DOM](../test/isolated/native-model-picker-dom.test.tsx)、[缓存率 DOM](../test/isolated/native-cache-metrics-dom.test.tsx)和[完整会话页 DOM](../test/isolated/native-new-conversation-dom.test.tsx)分别核模型与比例不串会话、原节点保留、延迟响应、epoch 失效、容量限制、无选择交接时禁止写入及首条自动进入。

2026-10-19 Windows x64／Bun 1.4.3／Chrome 155，基于 `f734245a` 加本轮工作区改动：原实现用新增冷会话断言复现模型尚未就绪就发布目标页；修复后 `bun test --parallel=1 --max-concurrency=1 ./apps/desktop/test/isolated/native-session-shell-dom.test.tsx ./apps/desktop/test/isolated/native-model-picker-dom.test.tsx` 的18项／238断言通过，覆盖同模型新范围 ready、无重复 GET、后台状态通知、迟到准备、真实错误与准备中的观察撤回。合并后的19个相关整文件共139项／3208断言通过，Desktop typecheck、定向 Biome、文档和边界检查通过。增强的 `bun apps/desktop/test/session-shell-browser-runner.fixture.ts` 在浅／深主题完成冷页长模型名首帧、192帧等待采样和200次暖切换，模型按钮保持原 DOM，模型名／档位与同帧标题一致，无占位带来的中间宽度，业务写入为0。该夹具使用实际 NativeDesktop／CSS 与模拟 Main，浏览器沙箱开启；完整 Electron 安装窗口与真实 IPC 未复验，原嵌套 `@keyframes` 及既有 ToolActivity key 测试提示保留。
## 原交互记录只读历史

原“会话工具”侧栏的“交互记录”由 [NativeInteractionHistory](../src/native-interaction-history.tsx)复用 `InteractionCard` 阅读问题、计划审核和普通／MCP 审批，保存答案、取消、当前 revision 与 accepted decision 分开表达。通用 question 保原 schema／JSON 答案，不借默认 `ask_user` 的 q1–q3 解释任意定义。计划的实际修改反馈按原字符串显示；原 PlanBody 提供格式化阅读，完整原附件可另行展开。没有回答回调，待回答记录也只读；当前真正待输入卡和原提交链继续独立。

[Main reader](../electron/interaction-history-reads.ts)只从已准入的当前 Store／Session／Workspace 与阅读 generation、viewSelection、historyEpoch 推导范围，经原公共 `listInteractions` 的明确 `origin:'all'` 每页20项读取全部状态，没有累计项数截断。首 snapshotCursor 在每页保持，核原来源／展示关系、ancestry、规范游标、严格 ID 顺序和准确 nextAfterId，真正 EOF 才发布完整记录。分页期间任意 Store 通知水位变化会拒绝拼接，含其他会话或模型输出变化；本会话上次完整记录可保留并明确未更新，用户显式重读。它没有冻结新历史 API，也不承诺连续变化时一次完成。

附件仅从本次已观察卡的准确 key 推导，先经明确 `origin:'all'` 的公共 GET 核原 card／revision，再由原 SDK reader 分别核当前准入和原附件 Store、scope、hash／UTF-8／EOF；[64KiB Native reader](../src/native-interaction-attachment.ts)继续核原字节。历史使用独立附件实例和方法，不能进入当前审批的 loaded proof；关闭、刷新、切范围或 detach 释放所属 GET 与正文资格，迟到结果不能替换新范围。此阅读链只有 GET，沿既有公开维护明确恢复；DB／私有格式不变。公共只读 query 增加可选 origin，默认当前查询与回答资格保持。新 Store 的历史卡保原出处，标为“恢复历史，只读”；未完成卡沿实际维护结果显示取消，原请求、答案与 accepted revision 保持。Fork／Include 只读自己的实际记录，不补来源后来的 Interaction。

[Main／分页与附件反例](../test/native-interaction-history.test.ts)、[原卡 DOM](../test/isolated/native-interaction-history-dom.test.tsx)与[真实 HTTP／Core](../../../tests/isolated/unified-agent/client-interactions.test.ts)分别核完整读取、只读／迟到与通用问题／child 来源；原[默认源码外窗口](../test/isolated/native-bundle.test.ts)核首次／冷读记录，原[计划窗口](../test/isolated/native-plan-review-bundle.test.ts)核历史大附件、准确反馈和零重复提交。准确执行输入、失败与范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原交互记录只读历史)，取舍见[历史阅读决定](../../../.agents/notes/implemented/architecture/2026-10-09-native-interaction-history.md)。当前 Store 自动审批的实际窗口范围见[输入区控制](#原会话输入区权限与停止)；完整 PC、全部封存／恢复组合和整片独立审查仍未关闭。

[真实 HTTP 与客户端交互历史回归](../../../tests/isolated/unified-agent/client-interactions.test.ts)核对问题与答案、计划修改、子会话审批、取消和完整大附件。新 Store 的首次与冷读取须隔离当前查询，旧卡不能重新回答，分支不能取得分叉后的交互。安装版验证见[原轮次阅读与问答回执](conversation.md#原轮次阅读聚合与问答回执)。[历史记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09恢复后完整交互历史)保留当时的输入和未验证范围，问卷回归不覆盖安装版计划或审批全流程。

## Native 项目会话目录

冷启动恢复上次会话时，Git 分支读取可能与审批或权限变化并发。若原快照已撤销且替代读取在等待合并计时器，[选择流程](../electron/caller/settings.ts)在同一连接和选择下提前执行已排队的 GET，仍按原截止时间等待。不会二次激活会话或从旧快照恢复操作权限。若首帧前快照再次失效，[Main](../electron/caller/request.ts)只在连接、主体、Store 和原选择仍一致时刷新。首次草稿读取失效时，[渲染进程](../src/desktop/use-session-selection.tsx)按原连接、Store、工作区、会话和选择序号核对状态，不重发激活、审批或输入。持续无法核实的权限仍不可用。[审批与草稿回归](../test/isolated/native-read-ownership-dom.test.tsx)覆盖恢复到审批处理后的草稿显示。[冷启动回归](../test/native-caller.test.ts)复现了原先的 `native_selection_changed`。macOS 普通窗口从文件恢复分支连续两次重开均进入原会话。


长会话目录沿原侧栏滚动区虚拟化。单组超过 24 条已呈现记录时，只挂载视口附近的会话行，保留全部滚动高度；项目多时，短会话组距离视口较远则保留其位置，不挂载组内行。标题、原分组与顺序、展开状态和「显示更多」不变。所选、聚焦、有菜单或正在移动的会话仍有准确操作目标；方向键和 Home／End 按组内的原顺序跨过未挂载行，不改变会话状态。[列表入口](../../../packages/ui/src/desktop/sidebar-session-window.tsx) · [隔离回归](../../../packages/ui/test/isolated/desktop-sidebar-render.test.tsx)

虚拟行和短组共用侧栏视口的滚动与尺寸观察。窗口按完整行轨道和附近视口计算，折叠裁切仅控制绘制范围。祖先折叠高度变化时，在绘制前补齐即将进入视口的行。支持固有尺寸插值的渲染器在折叠容器自身过渡高度并裁切内容。旧的网格轨道过渡在长列表底部同时缩减滚动范围时，本机 Electron 曾出现会话行已挂载但合成画面闪空。收起单个项目时立即禁用列表交互，收起完成后将显示上限恢复为五条，保留已读会话。收起途中反向展开时保留当前展示条数。收展操作不请求目录。减少动态效果时直接切换。 [分页收展浏览器回归](../test/isolated/sidebar-actions-browser.test.ts)

分组吸顶标题沿用侧栏底色和窗口材质。滚动时通过同一滚动时间线移动裁剪边界，并以反向位移保持列表行原位。快速滚动浏览器回归检查实际合成帧，确认行内容没有绘制到吸顶标题下面。长列表回归从列表底部收起整个「项目」分组，在约一半高度反向展开，逐帧核对会话行仍有绘制。本机 macOS arm64／Electron 44.3.0 使用真实桌面窗口与隔离目录复测六次，115 个合成帧未出现会话区闪空。 [侧栏样式](../../../packages/ui/src/desktop/styles/sidebar-and-schedules.css) · [浏览器回归](../test/isolated/sidebar-actions-browser.test.ts)

桌面首发由 [Main](../electron/conversation.ts) 以同一创建身份绑定首条输入。首条输入应用前，[Store 目录](../../../packages/agent/src/storage/sqlite/directory.ts)保留已发布会话列表，原准备草稿继续可恢复。首发失败或未知保留请求证据；进入会话和核销准备正文需原输入应用事实。

[本机发送日志](../electron/private-data.ts)按命令 ID 保存原申请，没有累计发送次数或日志总字节数准入上限。已应用记录从发送待处理状态退出，保留按原 ID 查询能力。界面投影仅附带近期已应用记录。后续提交退出上一次已确认的内存状态，未知结果继续核对。保存新输入无需先查询旧轮次或清理记录。

同一准备草稿修订在首条请求落地前由原身份持有，重复请求复用原回执。恢复只查询原命令，定时任务或其他会话的导航不会提前打开准备中的会话。已有会话在请求派发前切靶时，Main 只终结仍持本地首次派发权的原记录，并保留原草稿。若原命令已派发，仍按原身份处理回执。另一会话的提交保留正在核对的输入和停止申请。[Main 回归](../test/native-conversation.test.ts)、[输入回归](../test/input.test.ts)及[导航回归](../test/isolated/native-new-conversation-dom.test.tsx)覆盖这些交接。

[添加项目](../electron/caller/session.ts)使用 Service 的首次项目授权，直接提交工作区身份和 projectCommandId。发送前仍核验已有权限事实，已有会话的待核对回执保持原处理。

选中会话的权限模式与工作区信任并行核对，共用一对连接身份复核。持久事件按实际投影更新，已知 Artifact 注册与 Job 输出片段无需重读目录或环境，文件交付只校准对应文件视图。Run 终态、待批变化、成员变化和未知事件沿原目录对账，重连仍核完整快照。 [SDK 组合读取](../../../packages/client/README.md) · [Main 读取计数](../test/native-caller.test.ts) · [隔离 HTTP 与 SSE 回归](../test/isolated/native-history-incremental-http.test.ts)

[目录适配器](../src/native-presentation.ts)不向侧栏投影工作树创建历史。[目录回归](../test/native-directory.test.tsx)核对创建记录变化、刷新和重开时的会话行。

目录不可用时，[Controller](../src/controller.ts)继续保留原历史选择、完整模型输出和只读 Context，并撤下旧权限事实。[Main](../electron/native-caller.ts)独立读取本机已登记项目的目录状态，侧栏用原辅助文字色灰显图标和名称，项目可展开、会话可切换，输入区无常驻说明。窗口重新获得焦点时刷新项目目录，当前项目状态变化时重新观察会话权限。普通输入保留原 Session、草稿 CAS 和命令回执链，网络／主体／Store 失败仍使原观察失效。无有效目录身份时，授权、扩展、文件和 Context 操作继续核对自己的准入，待决审批可沿原“停止任务”入口收束。[默认 Service](../../service/README.md#配置准备清理交接)持有模型和工作区权限边界。[Controller 回归](../test/controller.test.ts)、[Main 回归](../test/native-caller.test.ts)和[桌面 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)覆盖原历史与草稿、单次提交、已保存消息接管和重选。

同日普通`bun run desktop:dev`实机验收（Windows x64／Electron44.3.0／Bun1.4.4，真实development Profile和已配置gpt-6-luna）：初次创建获批后仍在只读prepare/list失败，原记录是`git_operation_failed/mutation:not_started`，没有图标误亮；原8次Tool均保留失败，模型末尾“授权问题”的概括不能代替原Job原因。修复[Windows Git stdio](../../../packages/agent/src/tools/git-worktree/README.md#可信资产与验证)后，重新根build并完整退出／启动新Main和Service，新独立key`desktop-icon-r2`真实创建detached树，原Tool成功、两个Job均请求`full_access/none`，来源cwd保持，生产同源目录标记由0变1，真实侧栏显示Git图标。原创建意图没有重放。将`linked-r2`从普通“添加项目”登记后，新会话Shell/Worktree配置根均为它；相对read／write实际成功，写入仅出现在新根。Auto对来源`.git`的外写返回`permission_denied/file_full_access_required`，adapter和dispatch均未发生，未扩权或重试；该范围不证明已实际尝试Git commit。

实机还观察到旧Main在自有普通目录被移走后，renderer重挂进入`workspace_identity_unavailable`启动失败页；还原目录可重试。新Main冷开该历史时保留两条真实消息，非空草稿仍可保存而发送禁用；还原并重选后，草稿和原历史保留、权限重新读取。随后对真实`linked-r2`先用原只读清理函数核无联接，再定点移到相邻保留目录模拟用户删除：Git登记为prunable，来源创建图标保留；重选worktree会话仍完整读原历史，目录提示沿底部已有状态区对齐且不串入健康目标，依赖目录的执行关闭。目录已原样还原、登记正常，原来源内容及两个测试目录数据保全，未执行递归删除、force或prune。整个过程逐步观察消息接管、目录选择、读写、切换及恢复；这是当前普通开发客户端的有限本机验收，未取得安装版、其他平台或全部失败／恢复组合资格。本机原始证据已缺失。

2026-11-06，`8364d9e40` 加本轮工作树／Windows x64／Bun1.4.4：以 `bun test --parallel=1 --max-concurrency=1` 定向运行共享 Sidebar、Native 目录及后端／Client 相关整文件，共34项／737断言通过，原macOS真实 Git Tool／Job场景在Windows按既有条件跳过1项；其新增HTTP目录断言未计实机通过。跨层目录回归实际走SQLite持久回执→Service→生成SDK，核失败／未知不误标、Fork omit、冷只读与零写入。`bun apps/desktop/test/session-shell-browser-runner.fixture.ts --worktree-indicator` 在Chrome156.0.8078.80通过深浅主题×200／300px导航四组40阶段；逐阶段核创建→运行／待输入→切换→完成未读→刷新→已读→提示→完整UI重挂，正文消息、输入位置与阅读位置保持，786帧图标节点未替换、页面异常0。沙箱内首次Chrome启动失败，成功结果来自批准后的同一隔离运行器。全仓typecheck、API生成一致性、定向Biome、边界／workspace／测试归属及文档检查通过。该浏览器使用隔离目录桥，不执行真实Git或模型，不取得完整Electron安装版或其他平台资格。本机原始证据已缺失。

[完成提醒](../src/native-turn-notifications.ts)沿完整目录中准确的最新 Run ID、inactive 与 terminal status 生成本机未读状态，通过共享 Sidebar 的 `hasUnreadTurn` 在右侧显示随深浅主题变化的灰色圆点。[Main 私有库](../electron/private-data.ts)使用 DB15 的 `session_read_turns`，以 Store／Session 为主键，仅保存最后已读 Run ID 与终态；旧草稿、队列、定时任务及其他 journal 保留，沿原私有路径检查、FULL 与原子事务，不改变业务 Store、公开 API 或工具版本。选择此位置的理由归[取舍](../../../.agents/notes/implemented/bug-fix/2026-11-04-native-turn-read-receipts.md)。

目录的 `readTurns` 由 Main 从当前 Store 的私有库读取；首次读取未知时不把所有历史当作未读，后续失败保留该窗口已有的核实记录。[内部 IPC](../electron/native-ipc.ts)的 `session.markRead` 沿原主 frame／generation 门禁，Main 再核当前选择、原 Store、准确 Run inactive／终态与最新目录一致后写库。renderer 只在实际会话页面可见、历史完整且读取资格有效时提交；已经显示的圆点等 SQLite 提交成功后才消失，保存失败保留提醒并可随后续观察重试。持续查看的活动 Run 在当前页面结束时，按 generation／Store／Session／Run 保留观察身份，在普通历史刷新和已读保存期间不先插入圆点；此展示抑制不写已读事实，切走、隐藏窗口、读取失败或保存失败立即恢复未提交的提醒。切换等待、失败、设置页及隐藏窗口不消费提醒；完整退出、开发随机端口或制品路径变化不影响数据库记录，下一 Run 或恢复后不同终态重新提醒，不写 Runtime、最近消息时间或执行状态。

[整页回归](../test/isolated/native-session-shell-dom.test.tsx)通过隔离 Bridge 核后台完成、运行指示交接、选择／模型／历史等待、数据库写入失败后恢复、隐藏／可见、下一轮及更换 origin 后重开的已读记录，同时保草稿和零业务提交。[真实 SQLite 回归](../test/isolated/native-turn-read-store.test.ts)运行两个独立 Node 进程，核 DB15 初始化、Store 隔离、冷读、单会话覆盖、写入失败保原记录、同 Run 恢复后终态及原草稿／队列兼容；[Caller 回归](../test/native-caller.test.ts)核准确选择／Run／Store、活动或猜测事实拒绝、封闭 IPC 与零业务写。原只在同一 DOM 重挂载的测试不证明跨启动 origin 的持久化。实际生产组件与编译样式的浏览器过程验收沿[原会话夹具](../test/session-shell-browser.fixture.tsx)的隔离完成提醒场景；其控制按钮仅存在于测试制品，不进入普通 dev／prod 客户端。

2026-11-05，Windows x64／Bun1.4.4，当前会话结束时圆点闪现修复：新增整页回归先在旧实现复现保存等待期间出现圆点，修复后完整文件21项／358断言通过。MutationObserver核本轮结束、历史刷新、保存等待及提交成功期间没有插入圆点，并核切走、读取失败、保存失败及恢复；已有后台提醒在打开和保存等待期间仍保留。Desktop类型、定向Biome、测试归属与文档检查通过。本机生产组件预览已编译，IAB连接本机地址超时，本机Chrome接管因Computer Use无法可靠识别当前URL而终止，未取得实际操作过程或视觉验收；未修改或重验Main、真实SQLite、模型和安装版。本机原始证据已缺失。

2026-11-04 首版 localStorage 实现，Windows x64／Bun1.4.3：当时逐文件运行 `bun test --parallel=1 --max-concurrency=1` 的 `native-session-shell-dom.test.tsx`、`native-directory.test.tsx` 与共享 `desktop-sidebar.test.tsx`，三个完整文件29项／640断言通过；该证据未覆盖完整进程退出或 origin 变化，不能证明当前 SQLite 实现。首版实际浏览器未验收：IAB 对沙箱内本机预览连接超时，改用本机静态服务后 webview attach 仍超时；期间发生一次环境内存不足。未将编译、DOM 或制品当作深浅主题、像素及实际操作过程通过。

同日用户报告已读圆点重启后再次出现后，按本次 SQLite 修复工作树重验：12项／189断言的整页文件核跨 origin 与数据库失败，55项／604断言的 Caller 文件核主进程身份门禁，真实 SQLite 文件通过两个独立 Node 进程冷读；原草稿冷读和定时任务整文件也通过。原 `native-input-queue-journal.test.ts` 首次因 Windows 夹具缺 windowsAsset 失败，补齐既有 native asset 准备／交接后完整文件1项／4条 Bun 断言通过；45秒用例总期限包含原生资产构建，子进程15秒期限及全部原业务断言保持。本次 SQLite 回归还核 DB12 下原队列 journal 保存与另一进程读回。Desktop类型、定向Biome、边界、测试归属及文档检查通过。隔离 Electron 窗口已用当前生产 Sidebar／提醒 hook、真实 private-data 与独立 Profile 启动，操作观察被 Computer Use 应用授权超时阻断，未取得窗口退出重开或视觉验收；真实模型、完整安装版及其他平台未重验。本机原始证据已缺失。

提交前在主工作区再次执行已读SQLite、输入队列journal、Caller、整页、目录及共享Sidebar六个完整文件，87项／1263条Bun断言通过，Node夹具另核原SQLite事实；UI／Desktop类型通过。额外未改的[旧私有文件整链](../test/isolated/private-data.test.ts)在Windows未通过：其夹具没有交接windowsAsset，预期owner_busy的准入先得到windows_access_asset_unavailable，尚未进入数据库断言。以当前HEAD的旧private-data源码和本轮源码分别构建同一原夹具，在独立私有Profile下均复现该失败，未修改断言或把它计为通过。该既有夹具问题不由本轮DB12冷读通过取得原整链或完整Windows数据安全资格。本机原始证据已缺失。

正式目录直接复用 [Sidebar](../../../packages/ui/src/desktop/Sidebar.tsx)，替代临时 NativeDirectory。适配器按公共 workspaceId 分组，项目默认展开，可独立收起；空项目显示“暂无聊天”。上下键只移动当前项目列表焦点，确认沿原 Session ID 读取；收起不调用 bridge、不改选或取消工作。首次发送等待不阻止阅读已有会话，原 NativeDesktop 仍保护迟到创建、后来选择和草稿。选择标记核同 Store，目录 Store 更换重置展示。首次加载所有项目各自最近五项，“展开更多”每次增加十项。优先展示已读会话，需要续页时仅在点击后读取。

Workspace/Session 完整目录分别读取；其间新登记的项目可能还未进入项目上界。相应 Session 保留在“项目待读取的会话”，可读原历史，但不提供该未观察项目的新建入口。Session 目录使用公共 `listAllSessionDirectory` 穷尽同一观察，未选中会话也有实际 active／latest Run、排队及同主体当前 Store 的待输入数量。更新时间取原 Core 最后对话消息更新的封存时间，读取、改名和审批模式切换不修改它；未记录或未知格式保持缺席，原 Sidebar 按真实时间排序、悬浮显示本地时间。普通后台活动与人类待输入 Badge 分开；旧必需结果状态已移除。

活动 Run 的公开 `executionOwner` 仍是只读锁观察；[DesktopController](../src/controller.ts) 的选中与 [NativeCaller](../electron/native-caller.ts) 重连先调用 SDK `reconcileSessionState`，再读取公开历史。后端结算后，主／子轮次、工具及环境卡使用持久终态，不继续显示排队、回复动画或 Stop。原 [目录适配器](../src/native-presentation.ts) 的“执行状态待核实”和 `executionUnconfirmed` 只承担失败／证据不足的回退展示；owner 观察只适用于同一个确实 active 的 Run，旧目录不能覆盖当前终态或后来新 Run。目录刷新失败时，同一活动 Run 的缓存观察按待核实展示，不恢复运行标记或停止按钮；后续完整目录确认持有执行权后才恢复。普通事件刷新保持只读；迟到旧选择不能发布，失败保留历史并报告错误。协议归[Core owner](../../../packages/agent/src/storage/sqlite/run-resume.README.md#会话恢复时的状态核实)，[真实 Native 交接](../test/isolated/native-session-reconciliation.test.ts)经实际 Service／Runtime／SQLite／Client／Controller 核 SIGKILL、冷读与零重放；[导航 DOM](../test/isolated/native-session-navigation-dom.test.tsx)核回退和缓存终态。

[Main](../electron/native-caller.ts)在 SSE ready／change 后合并刷新全局目录，不逐个读取未选中 view、不取得其他会话执行权；目录读取与当前正文读取分别持有生命周期，慢目录不阻挡阅读。Store／attach generation 与独立读取 epoch 核对迟到结果；断线、reset 或读取失败保上次标题和时间，状态标为“上次确认状态”，连接文字显示“目录状态待核实”，不以旧数量显示当前待输入。detach 只 abort 所属 GET 并清本视图目录，不取消工作。显式刷新仍沿原目录入口，完整成功后才恢复当前状态。项目批量移除的当前范围见下节；单会话执行组的离线清理已接现有维护，安装版常用维护已具本机有限证据，DB8 原代码回退的本机边界已由[安装版窗口](native-release.md#真实代码升级与冷回退)核对，其余维护恢复和剩余旧页面行为仍未闭合。

[目录 DOM](../test/native-directory.test.tsx)与[草稿 DOM](../test/isolated/native-drafts-dom.test.tsx)已直接核已有 Sidebar/实际 NativeDesktop：同名会话准确项目/原 ID、空项目、独立折叠零写、项目列表焦点零选择、创建期间阅读、晚项目保留与迟到创建保后来选择/草稿。新目录 DOM 另核真实时间排序、5/+10 展示、全局待输入／普通运行状态和旧事实保留；Main 有限 port 核第201项之后的非选中变化、失败保目录、慢读取不挡选择及 detach 迟到拒绝。源码外默认 macOS [窗口](../test/isolated/native-bundle.test.ts)实际核审批期间切到另一会话、原目录 Badge／准确 Run／时间／排序、原卡返回、Provider 不增加与冷时间保留。具体输入和结果归[本片进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-全局会话状态与时间排序)，不以有限 DOM 宣称完整 installed/跨平台资格。

Main 对目录与所选会话分别保留一个在途读取和一个后继通知位，读取结束后合并100ms内的连续变化。普通正文保存通过选择范围内的游标通知唤醒历史增量，历史 reader 合并在途的后续游标。较新正文的已核保存时间可直接更新目录顺序，目录呈现最多每250ms通知一次。目录完整读取按快照游标接管，保留后续已核时间。旧 Service 缺少同一时间事实时继续读取目录。显式选择与原命令操作不等待该合并窗口，慢目录仍不阻塞所选会话。reset 后先读原事实与历史，ready 高水位等于该 baseline 时不重复读取，也不将 snapshot 当作已应用事件游标。同一阅读范围的历史刷新保留原消息组件和已展开全文，真实 attach／选择／history epoch 变化才释放原全文状态；加载中写资格仍按原门禁撤除。取舍见[刷新修复](../../../.agents/notes/implemented/bug-fix/2026-10-08-native-observation-output-refresh.md)，原17MiB管理窗口与直接回归结果见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08native-大输出刷新与全文保留)。

### 会话归档

侧栏和会话标题菜单提供单项归档与恢复。[设置 → 应用 → 归档](../src/native-archive-settings.tsx)复用[设置公共列表行](../src/native-settings-list-row.tsx)，所有项目的根会话按最后一条已保存消息的时间倒序排列。使用公共行的静态展示方式，标题、项目名和时间不作为会话入口。顶部按标题或项目名搜索，按时间和工作区 ID 筛选。旧版和共享的无项目会话都使用「不关联项目」。没有消息时间的聊天仍计入「全部聊天」。归档不影响打开会话、草稿和运行中的工作。当前选中、运行、排队、待输入和恢复中的会话保留侧栏入口。

[设置读取](../src/use-native-archive.ts)在页面可见时请求当前 Store 的归档记录。[Main](../electron/caller/archive.ts)每页只查至多 50 个已归档 ID，不依赖侧栏的展开范围。多页须匹配同一代次、Store 和布局修订，穷尽后一起发布。刷新保留上次确认的结果，读取失败可以重试。设置窗口不发送打开会话的指令，主窗口也不接受此类指令。

[本机布局](../electron/session-sidebar.ts)按原 Store 和 Session ID 持有可选归档标记，旧布局缺少此标记时按未归档读取。归档和恢复只改这项标记。置顶、分区、人工未读和已读轮次随原布局保留。会话历史、草稿、运行和审批沿原业务流程管理。布局仍在应用用户数据的 `session-sidebar` 下，Profile 离线备份、跨 Store 恢复与业务维护沿[原布局边界](planning-and-settings.md)处理。

「取消归档」通过[原布局操作](../electron/caller/request.ts)检查当前成员、根会话与修订，确认写入后才移出列表。点击「删除」由 Main 将单个页外目标纳入目录观察，按服务端标题弹出[窗口级确认](../electron/native-ipc.ts)。取消不写入。确认后再次检查归档范围，沿用[会话管理](../electron/session-management.ts)的版本核对、已有命令和结果查询。删除失败保留可核对的状态，结果未确认时从项目栏查询，不能因超时重新发命令。

[布局与 IPC](../test/session-sidebar.test.ts)、[分页目录](../test/isolated/native-sidebar-pages.test.ts)、[设置宿主](../test/isolated/native-settings-host.test.ts)和[归档页](../test/isolated/native-archive-settings-dom.test.tsx)覆盖冷读、跨项目排序、修订冲突、失效目标、按项目查找、恢复失败与草稿保留。在 macOS 隔离桌面窗口验证列表悬停、标题和项目搜索、时间与项目筛选、Esc 清空搜索以及窄窗口布局。查看列表期间原会话与草稿保留。取消归档后会话回到原分区。删除确认默认聚焦取消，先取消再确认，仅移除选定的测试会话。

## Native 空间批量移除

项目移除不在对话区插入常驻提示。原提交或查询确认成功后，显示「项目已移除」Toast，随后刷新目录不会重复提示。显式操作的未知结果、拒绝及后台移除记录变为无法读取时，通过原非模态 Toast 临时呈现；同一次读取异常不会因刷新重复弹出。移除结果未知时，提示归属当前连接和 Store。即使目录先移除当前会话并切到新对话，仍提示一次。换到其他连接或 Store 后，旧回执不能再触发提示。用户可从「项目」旁的查询图标选择原项目核对结果，不重新提交。[Native DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)核等待与刷新、Toast 关闭与去重、草稿保持、原 ID 查询、成功目录更新和拒绝。

[Sidebar](../../../packages/ui/src/desktop/Sidebar.tsx) 的项目行在悬浮或键盘聚焦时显示「更多」及其右侧的「新对话」按钮。更多菜单包含「编辑名称」和「移除项目」。选择“移除项目”才调用原回调。[Main](../electron/main.ts)通过主窗口所属的共享确认Overlay显示完整移除风险，默认和取消均为「保留项目」。renderer 只传当前目录的 Workspace ID；[Main port](../electron/workspace-removal.ts) 固定实际 generation／Store／subject，在确认后重新核原 Workspace 名称与根，再将完整原申请先存入 Node 私有库并仅 POST 一次。当前选中目标移除成功才清其阅读页，其他项目的选择和草稿保持。重新添加同一目录创建新 Workspace 身份，原目录文件不删除。

[项目显示名称](../src/native-workspace-name.tsx)按 Store ID 和 Workspace ID 由 Main 持久保存到 Electron `userData/workspace-names`，在侧栏、会话搜索和项目选择器共用展示投影。改名经当前窗口的原生 IPC 校验当前 generation、Store 和已登记的 Workspace。Service 的工作区记录及路径保持原样。已有项目首次读取使用登记名，保存成功才更新展示，存储写入失败保留窗口和输入。重开和开发页面端口变化后仍从同一桌面配置读取。

[侧栏浏览器回归](../test/isolated/sidebar-actions-browser.test.ts)在 Windows 隔离 Chromium 中核对深浅主题、鼠标与键盘菜单操作、保存中状态、失败后重试、焦点回归、页面重载和原草稿。真实 Main 保存路径由 [NativeCaller 回归](../test/native-caller.test.ts)核对持久读取、Store 隔离和注册身份。

[Store 批量事务](../../../packages/agent/src/storage/sqlite/workspace-removal.ts) 一次保存全部根及子 Session tombstone、停止边界和原 Workspace receipt，目录同时隐藏；它不逐条等待，不冒充资源停止。回复丢失／不可信则保存 unknown，重开只展示原申请，明确从侧栏菜单选择原项目才用原 Store／Workspace／Command GET；其他 Store／主体在 HTTP 前拒绝，不改绑、不自动再提交。可信 4xx 显示未移除。目录状态未核实或私有申请不能保存时拒绝新移除。

移除申请保存在 DB15 的 `workspace_removal_intents`，使用 FULL 事务。闭合原申请最多128项／256KiB，只允许 submitting→unknown，重读不能恢复写入权限或当前路径。离线维护见[私有库与备份](../../../packages/agent/src/maintenance/README.md#desktop-db15-与-manifest-v21)。

产品手册要求永久删除相关历史；移除受理先隐藏目录、封锁新工作和请求取消。确认框说明退出客户端后的显式离线维护：[GC](../../../packages/agent/src/maintenance/README.md#显式无引用附件-gc)在宽限和全部任务终态满足后清除该Workspace历史正文；活动、未知或待核对工作保留完整证据。原删除边界、去重摘要／回执和未发送草稿保留，原receipt不变。准确旧Session的 `historyPurgedAt` 由Core标记经生成DTO进入[原SessionPage状态槽位](../src/native.tsx)，不会以空列表冒充历史完整。原「删除当前会话」入口说明同一离线维护也可清理单会话执行组；活动／未知／待核对工作及存活Fork或其他未清理会话依赖的来源保留。来源tombstone不撤回存活Fork已封存的只读历史资格，仍不继承执行权。安装版维护的历史验证见[Native release owner](native-release.md#真实代码升级与冷回退)；全部维护恢复和完整产品资格仍待闭合。

[有限 port 测试](../test/native-workspace-removal.test.ts)核默认保留、先存后发、丢回复与冷 GET-only、异 Store HTTP零和闭合输入。[原源码外窗口](../test/isolated/native-background-bundle.test.ts)沿真实 Main／Service／Node SQLite／原侧栏验证取消零 POST、提交后丢回复、冷查询、目录移除、同目录新身份和文件原字节；该历史OS确认由测试回调控制，其选项来自当时生产调用，不声称人工点击 OS 弹窗。

## Native 新对话准备与首次发送

新对话工作树通过[Main 首发工作树协调](../electron/conversation-worktree.ts)独立编排。Main 在首次调用配套 Service 前保存准确 `run.start` 意图、正文和附件字节快照。附件通过原受管导入入口发布，工作副本由 Service 在候选根中准备。发送后继续编辑只影响后续草稿；同 Store 重连或重开从原尝试和原 Command 查回。首条输入应用后仅核销所提交的修订，失败或取消后释放本次附件快照。

Windows 的 Git 摘要与变更详情支持默认根下新建的检出目录和原首发路径。两种路径都从 Service 绑定的执行根读取，并要求 Git 确认它由原项目仓库登记。[执行根回归](../test/isolated/workspace-changes-execution-root.test.ts)

Windows x64 的隔离 Electron 窗口用真实 Git 和本机模拟模型核对首发、取消、重发、消息接管与重载。两次成功检出均直接登记在默认根，取消的目标已清理。原实窗脚本在快速切到空仓库时观察到工作树开关沿用先前状态，路径专项在显式关闭开关后继续。[窗口回归](../test/native-startup-worktree-electron-runner.fixture.ts) · [Service 取消与重启恢复](../../service/test/isolated/desktop-startup-worktree.test.ts)

配套 Service 在工作树开始创建前保存并发表真实会话和用户消息。Main 取得准确创建回执后立即通知 Renderer，随后准备附件并递交工作树申请。Renderer 打开该真实会话，收起新对话设置，沿原发送命令接管气泡，并在其后展示[工作树工具行](../../../packages/ui/src/desktop/WorktreePreparationActivity.tsx)。首轮启动时沿用消息 ID。工作树工具行展开内容中的「取消」以本次命令为唯一目标。首轮已经受理时，配套 Service 按原命令停止该输入或轮次。移交前失败保留原用户消息，按原 Command 将失败工具行放在消息下方。主动取消仍撤回该次消息。两种情况均保留可编辑草稿及后续编辑。失败或主动取消经 Store 确认后，Main 即发表对应结果并允许同一会话发送新 Command。新命令使用独立目录，旧尝试继续按原 Command 停止和回收。工具行历史按同一 Store／Session 查回。全局和项目的新对话入口打开独立准备页，首次发送按目标会话受理。旧尝试的资源回收可与同会话的重发或另一会话的首发同时继续。后台回执绑定原命令，回到任一准备会话时按会话取得其原草稿、创建进度和停止目标。

Main 确认未接纳的尝试已由 Service 取消或判定失败后，按该次命令派生的原导入身份查回并释放仍处于暂存状态的文件。网络回执不完整时沿原记录自动复核。草稿仍持有原附件内容，重发时以新的命令重新暂存。原已绑定输入沿已有会话记录保留。[Main 回归](../test/native-conversation-worktree.test.ts)

Main 按原尝试发布图片。组合上传 ID 超过接口的 100 字符上限时，使用 Store、Session 和原附件身份派生的固定长度摘要。同一次尝试重新准备时使用相同的上传 ID，用户重发使用新尝试的身份。Renderer 优先使用会话消息上的已保存图片引用。Main 在首条消息准备失败时，从原尝试已冻结的附件记录提供文件名，Renderer 将对应的等待卡片结算为「图片未保存」。[图片上传](../electron/input-images.ts) · [首发工作树实窗](../test/native-startup-worktree-electron-runner.fixture.ts)

[目录投影](../src/native-presentation.ts)按当前 Store、项目与会话归属显示 Main 已观察到的工作树创建和取消进度，独立于正文选择。创建确认、失败或取消后撤下准备状态。首轮的运行状态沿用原会话目录。连接不可用时暂停创建指示，恢复后按当时的准备记录显示。[窗口回归](../test/native-startup-worktree-electron-runner.fixture.ts) · [客户端 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)

[工作树详情投影](../src/native-worktree-preparation.ts)在同一 Command 的工具行内更新创建状态和 Git 日志。失败摘要沿原尝试的 Git 退出记录或已核实的错误代码生成，在日志框顶部与错误代码一起显示。Main 沿原回执刷新读取实时快照和已保存输出。同一尝试修订内，较旧的输出快照不覆盖较新的日志。Renderer 在同一框内提供可滚动的纯文本 Git 日志，停在末尾时跟随更新，向上阅读时保持位置。创建期间详情默认展开，成功后自动收起，已成功的历史记录初始收起。相同命令成功后的日志刷新保留手动展开状态。收起时一并隐藏失败摘要、错误代码和日志。

原会话仍处于首发工作树准备且当前尝试已确认失败时，详情底部的「重试」提交该失败命令对应的输入表单。按钮沿用正文、附件、模型和连接等发送准入。Renderer 保存当前草稿后以新 Command 在原 Session 重新准备，旧失败行保留原原因和 Git 结果。[客户端 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx) · [实窗回归](../test/native-startup-worktree-electron-runner.fixture.ts)

失败后的「不在工作树上创建」使用同一表单和当前草稿。Main 校验同一会话的最近失败记录及草稿修订，以新消息身份复用原项目续发流程。配套 Service 保存新消息并受理原项目的首轮，省去 Git 创建。旧失败消息和附件保持原历史归属。[Main 回归](../test/native-conversation-worktree.test.ts) · [实窗回归](../test/native-startup-worktree-electron-runner.fixture.ts)

创建进行中的「不在工作树上创建」绑定准确的原尝试。Main 在同一私有首发记录保存切换意图和续发 Command。配套 Service 持久记录取消后，Main 用原冻结的正文、模型、权限和附件准备该 Command。图片沿用已发布的引用，文件使用新导入身份并在原项目目录完成准备。消息接管沿用原消息 ID。首轮已由工作树受理时，原 Run 继续运行。确认续发失败后回到普通会话并保留草稿。重开继续核对原回执，同一 Command 的丢失回执可恢复。[Store](../../../packages/agent/src/storage/README.md#当前会话执行根) · [实窗回归](../test/native-startup-worktree-electron-runner.fixture.ts)

2026-12-11 的 macOS arm64 实窗回归核对了两组操作均在工作树消息展开内容内，按钮高 36px，间距 8px，右边缘与日志对齐。失败原因和错误代码同框，随详情和按钮一起收起，重新展开和重载会话后可查阅。清空正文和附件后两个失败操作即时禁用。重填正文、粘贴两张图片及一个文件后，原会话在项目目录受理一次普通首轮。两张新图片使用不同引用，重载后都能解码，原失败图片和回复也能读回。创建中取消、切换到原项目和失败重试由同一夹具核对。真实 Git 的 [Service 回归](../../service/test/isolated/desktop-startup-worktree.test.ts)暂停已登记候选目录的清理，验证正常回复、原工作树收尾与原项目附件相互独立。

工作树日志、内联 Shell、[后台 Shell 详情](../src/native-shell-detail.tsx)和[已保存任务输出](../src/native-job-output-panel.tsx)都允许选取并复制文本。实时日志读取照常进行，取消文本选择后呈现已收到的最新内容。

普通窗口重载时，用离开前正在显示的 Store 和首发 Command 恢复原会话及工作树准备过程。两者须与 Main 返回的准备记录完全相符。已有会话的正常重载继续沿原选择逻辑。当前分支由准备页先展示，待 Service 返回已核实分支后接管，避免早期回执临时显示 `HEAD`。[分支读取](../electron/conversation.ts)在仓库中返回 `hasHead`，说明当前 HEAD 能否解析到提交。[准备页](../src/native.tsx)只采纳当前 Store 和项目的最新结果。有提交或可选本地分支时显示分支和「更多设置」，包括分离 HEAD。普通目录和没有提交及本地分支的空仓库隐藏两项，并清除未绑定草稿的工作树选择。已经绑定的工作树草稿仍遵循原恢复流程。

2026-12-05，[macOS arm64 普通开发窗口验证](../test/native-startup-worktree-electron-runner.fixture.ts)使用隔离 Profile、真实 Git 项目与本机模拟模型服务。切换到另一分支、发送、行内取消、清理、重载 Renderer 恢复草稿、同会话重发和持久消息接管逐段验证。取消后只剩来源 Git 登记且模型请求数为零。重发后只有一条用户消息，旧取消记录与新成功记录均保留，标题及首轮请求均发生在指定提交的工作树登记完成以后。实测来源分支和未提交文件内容保持原状。[Main 回归](../test/native-conversation-worktree.test.ts)另覆盖丢失回执、停止和受理竞争，[私有库回归](../test/isolated/native-pending-attachment-store.test.ts)覆盖准确附件快照跨编辑和重开恢复。

2026-12-06，Windows x64／Bun 1.4.4／Electron 44.3.0，在 `beeee0d53` 加本次差量运行[普通桌面实窗夹具](../test/native-startup-worktree-electron-runner.fixture.ts)通过。实测常规设置读取默认值、拒绝相对路径并保留输入与控件位置、键盘保存、重开回读和恢复默认。实际 Git 在带空格的自定义目录登记并检出指定提交。取消、失败后重发、持久消息接管及重开后草稿恢复沿原流程逐段核对，模型请求使用本机模拟服务。

同日在 Windows 实窗复验「浏览」和留空保存。实际打开系统文件夹选择器，取消后输入和焦点均保留。确认后路径填回字段，Store 仍保留已保存的值。手动输入、保存、留空后保存和重开回读由[实窗夹具](../test/native-startup-worktree-electron-runner.fixture.ts)核对。

同日，macOS arm64 普通 Electron 开发窗口用隔离 Profile、合成仓库和真实本机登录的 `gpt-6-luna`（中）验证关闭开关、当前分支、指定分支、分离 HEAD、无提交和普通目录、仅附件首发、Files 读写与持久检查点、行内取消后重载重发、Git 预检失败后重发、接纳后停止和应用冷开。取消与预检失败均核对后台释放原暂存文件、草稿原附件保留、同一准备会话用新 Command 接纳并读取附件。已存档证据核对实际模型请求、选定提交、文件字面值、分支旁停止、单条用户消息接管及冷开零重放。实际 `git_worktree use` 和 `exit` 后，标题栏及文字返回入口在原会话资料上复验通过，三次导航零新增模型调用。完整过程和截图位于 `dist/acceptance/worktree-fixtures/`。

早期使用输入区停止入口的版本曾以同一 macOS 配置和真实本机登录通道模型复验。带附件的首发创建在取消前没有模型请求，后台释放旧暂存附件并恢复草稿，重载后在同一会话重发成功。当前[工作树窗口回归](../test/native-startup-worktree-electron-runner.fixture.ts)从工作树消息的展开内容取消。

会话和首条消息提前保存后，macOS 普通 Electron 窗口以隔离 Profile 和真实 Git 复验。暂缓 Git 派发时，侧栏已经选中实际会话，正文读取已保存的消息及紧随其后的创建工具行。重载保留消息 ID，取消恢复草稿和焦点，同会话重发保留旧工具结果。绑定后原消息无闪失或重复，首轮结束恢复普通输入区。真实本机登录的 `gpt-6-luna`（中）另验证带附件重载、清理后重发，以及绑定后调用自动命名和首轮模型。 [窗口回归](../test/native-startup-worktree-electron-runner.fixture.ts)

修正开发制品中的 Git 工作进程构建后，macOS 普通 Electron 窗口通过真实 Git 与本机模拟模型复验。创建期间可打开独立新草稿并返回原会话。取消后原会话恢复输入，可在资源回收期间发送其他会话，随后也可在原会话重新发送。旧工作树的无归属记录由配套 Service 保留现场并结算，工具行沿用原失败或取消结果。[窗口回归](../test/native-startup-worktree-electron-runner.fixture.ts) · [后台回收](../../service/README.md#会话执行工作树)

macOS 普通 Electron 窗口在真实 Git 拒绝创建后核对原消息 ID、失败工具行位置及重载后的历史。编辑后在同一会话重发，原消息和新消息顺序保留。本机模拟模型只收到新输入。新输入受理后消费对应草稿，重载依然为空。[窗口回归](../test/native-startup-worktree-electron-runner.fixture.ts)

暂停旧取消尝试的回收时，macOS 普通 Electron 窗口保留取消工具行，并撤回该次消息。重载后输入框恢复草稿和发送，新消息在原会话以独立 Git 目标进入准备，自己的停止入口随即可用。恢复后台调度后核对新工作树、首轮和旧尝试结算。实窗另核对回收期间保留原失败消息和工具行，以及同会话重发和重载。回收尚未结束时的失败重发由真实 Git 和客户端 DOM 回归覆盖。[窗口回归](../test/native-startup-worktree-electron-runner.fixture.ts) · [真实 Git 并行回归](../../service/test/isolated/desktop-startup-worktree.test.ts) · [客户端 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)

工作树重发把该次提交的草稿快照与 Store、Session、Command 和已保存修订绑定。切换会话后，Renderer 仍按原命令隐藏已提交正文并跳过该快照的自动保存。Main 的准确受理回执只消费该次提交。较晚读取到的旧修订不能恢复已消费正文，正文相同的后来编辑也拥有自己的快照。创建失败或取消时，原会话按实际结果恢复可编辑草稿。[Renderer](../src/native.tsx) · [窗口回归](../test/native-startup-worktree-electron-runner.fixture.ts) · [客户端 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)

macOS 普通 Electron 窗口用真实 Git 和本机模拟模型复验。取消后重发，首轮受理前切到另一个工作树会话再返回，核对原消息与工具行保留、已发送正文未回到输入框。模型回复期间输入的新草稿在切换及重载后仍保留。DOM 回归还核对后来重新输入相同正文的草稿，以及原会话在后台受理后的恢复。

同一普通 Electron 入口也覆盖 Windows x64。Windows 回归使用隔离的 Profile、用户目录和本机 Git，核对默认关闭、输入区取消、草稿重载、同会话重发与工具行历史。该回归和原生 Git 补偿回归已纳入[Windows Desktop CI](../../../.github/workflows/required.yml)，本轮尚未在 Windows 主机执行。

已有会话的提示词由 [NativeDesktop](../src/native.tsx)按Store／Session保存窗口内草稿；编辑事件同步更新缓存，主动清空也形成一份明确的空草稿。`draft.read`只在没有较新本地内容时恢复已保存正文，离开会话不以尚未提交到React的旧值覆盖缓存。提交冻结本次草稿对象；准确的accepted／applied／terminal回执仅清除仍指向该对象的原会话草稿，即使已切到其他会话也清除，后续编辑和其他会话保持。后续Main状态与原查询返回的input／caller受理元数据也按原Command／Store／Session定位提交对象，覆盖直接响应未知或迟到的情况。submitting、unknown、failed和rejected不清正文。首次提交、重试和原lookup沿同一对象核对，准备页另按本地编辑修订保护主动清空。[实际DOM回归](../test/isolated/native-new-conversation-dom.test.tsx)覆盖迟到冷读、空草稿、切走／切回后的回执、未知转受理，以及后续输入与主动清空的保留；共享Composer／Lexical仍只接收Markdown值与onChange。

[Main私有库](../electron/private-data.ts)一次性初始化 DB15 的完整表和索引。只读检查和写连接都在首次访问前设置相同的 1 秒锁等待。既有库先只读核对版本、application ID 和表定义，格式不符时保留原文件并拒绝访问。若 SQLite 报告未提交事务需要回滚，Main 先关闭只读连接，核实文件头为当前 DB15 及正确的 application ID，再允许 SQLite 回滚并复核完整表和索引。[私有库回归](../test/isolated/private-data.test.ts)在真实写入中终止子进程，核对已提交草稿和回执恢复、旧库及其回滚日志字节保留，以及同版本错误表定义拒绝访问。保存准确accepted／applied原回执的同一个FULL事务内清除对应已保存提示词；必须同时匹配草稿ID、修订、Store／Workspace／Session、原正文及摘要，清空后递增修订，后续保存的相同文本也不会被旧回执消费。同一修订同时保存已受理回执与待发送原稿时，读取和继续保存均报 `draft_storage_unavailable`，保留原字节。结果未知、拒绝、无关联凭据或较新修订保留。读取历史不会为此查询或重发Command，数据库schema、原Command和IPC请求格式保持。选中草稿的读取回复可附带本进程已提交消费的原Command／修订凭据；凭据仅在事务成功提交后记录，最多保留128项，只适用于当前准确的空正文后继修订。任何成功保存均使其失效，不进入列表、按ID读取或保存回复，也不持久化；冷重开沿普通读取取得实际修订。[真实Node私有库回归](../test/isolated/native-prompt-draft-store.test.ts)核受理／应用后冷读为空、未知／拒绝保留、遗留记录明确拒绝并保留原件、新修订保留与事务失败整体回滚；新数据库及同窗口延迟确认回归在修复前均失败，修复后通过。此前只清窗口缓存的验证未覆盖发送已保存草稿后的冷启动，不能作为本地库清除的证据。

2026-10-20补充Windows x64／Bun1.4.3／Node24.15.0／Electron44.3.0验证：上述私有库、实际Native DOM、Main caller和input共5文件57项／1110断言通过，Desktop类型和Biome通过。真实普通renderer、Main及Service在同一隔离Profile连续运行3次、完整冷重启2次，12个UI检查点通过：首次发送后冷进入为空、已有会话发送已保存草稿后冷进入为空、真实受理通知先于延迟IPC回执时切走再返回为空、未发送保存草稿在冷启动后保留。2次明确输入提交、3次本地Model请求，各轮正常退出0，最后记录的5个所属进程全部退出。只读SQL对照确认旧实现的accepted原文仍为修订1，修复后两份已发送草稿为空且修订为2，未发送草稿保持原修订与正文；本轮不提供安装包或跨平台资格，主进程修复需要完全退出客户端后重新启动。本机原始证据已缺失。

[Windows真实窗口夹具](../test/native-prompt-client.fixture.ts)执行 `bun run apps/desktop/test/native-prompt-client.fixture.ts`，独立构建当前Main／preload／生产renderer和Service，关闭测试诊断，使用私有临时Profile、合成项目、预置草稿与本地固定模型；随后用原生鼠标／键盘操作窗口。仅该测试Main包装器可在真实IPC校验完成后延迟 `draft.read` 或 `submit` 回执，私有 `control.json` 的一次屏障与退出端口用于人工竞争条件验证，不进入普通客户端。2026-10-20本任务工作树在Windows x64／Bun1.4.3／Electron44.3.0实际验证3个会话、11次选择、15个输入值检查点：独立草稿恢复、发送后切走再返回、较新输入／主动清空抵抗迟到旧草稿均通过；准确输入只提交一次，本地Model一次并显示完整回复。测试窗口正常退出0，已记录的Main与所属Service PID均消失。受限进程首次启动退出3，允许桌面程序的本机进程环境复验通过。该证据覆盖当前文本草稿链，不代替安装包、多平台或冷重启未保存草稿的承诺。本机原始证据已缺失。

首次发送保存空 title，标明需要[共享 AI 命名](../../../docs/handbook/features/sessions.md#自动命名)；“新对话”只由 [native-presentation](../src/native-presentation.ts)与页面标题作空名称占位，不作为明确名称阻止自动生成。命名完成继续沿原 SSE／目录／选择刷新显示。显式命名、定时任务名称和原创建意图的未知查回保持原输入；[准备页 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)核首次创建的未命名标记及原草稿／迟到选择，[目录回归](../test/native-directory.test.tsx)核空名称占位。

[NativeDesktop](../src/native.tsx)直接消费原 SessionPage 的欢迎标题、项目／分支菜单与 Composer，不展示任务建议卡片。全局及项目新对话入口只进入准备页，不创建空 Session；用户直接编辑草稿。准备草稿和已有 Session 未保存草稿分别保留，页面、项目及分支选择不清空原文。加载预览、新对话准备和已有会话复用同一模型按钮，切换时保留焦点节点。模型目录和会话协议不变时复用可选模型，语言变化时重新生成显示名称。已有会话在选择器内更新手动选择，解析出有效档位后通过 `onReady` 同步到会话页，避免每次跨档先刷新整页再解析。实际模型目录由 [NativeModelPicker](../src/native-model-picker.tsx)经独立只读 `conversation.models.read` 读取全局配置。普通客户端读取期间只将原模型选择区标为 `aria-busy` 并禁用模型／发送操作，不在工具栏插入加载段落，避免会话切到准备页后先增高再收缩；输入与独立草稿保留，真实目录失败仍显示原错误。选择项目只读取其分支，不重挂目录或改变全局默认，首次发送仍核所选项目实际配置和支持档位。原 Full 风险确认保留；本次权限选择在创建原 Session 后、首条输入前应用，不写项目默认。

全局「新对话」按当前目录顺序选择第一个已登记项目，项目行内入口直接选择该项目。项目选择绑定当前 Store，与项目名和侧栏高亮一起更新。切入准备时重置此前选的分支。同一项目重进时保留已有分支控件，切换项目时清除旧分支信息。初次读取分支列表或刷新时，项目选择和普通发送仍可操作。列表读取失败时清除该分支信息并保留项目与草稿。过期结果不会覆盖后来选择。启动时用本次完整目录的首项初始化，同一 Store 重连可沿用仍在目录中的准备项目。页面意图变化后忽略迟到的初始化。没有已登记项目时仍可编辑草稿。宿主提供「不关联项目」时可选中该项直接发送。目录刷新保留当前手动选择，重新从全局入口进入使用最新顺序。[实际准备页 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)

[NativeConversation](../electron/conversation.ts)负责有限编排，复用原 NativeCaller 创建意图、私有草稿、permission controller、caller journal 和 DesktopInput。发送前冻结创建五元身份、输入 Command、原文、模型／effort、Plan 与权限；先保存未来原 Session 的准确草稿，再执行原创建。首条发送与明确重试在私有准备请求中另附可选 `draftLineEndings`，只包含从发送正文去掉的 CR／LF 后缀，不重复传输长正文；IPC 与 Main 均核后缀、规范化正文一致性和原草稿 1 MiB 字节上限，整个请求仍受原 IPC 预算约束。Main 重建原草稿并保存其准确修订与 SHA，真实 Command 正文和摘要保持原发送意图不变；完整准备请求的重复检查同时绑定后缀。准备的权限 controller 与正在阅读的选择分别持有观察，迟到结果不抢回后来页面。首次明确发送时按原 Session 绑定的项目与宿主读取范围准备授权，不追加独立范围确认；准备失败保留 Session 和原文，未知回执不继续输入，沿原权限申请查询。

原 [Git leaf](../electron/git.ts)从 kite-desktop 迁入，保原分支与工作区语义，并使用上文的所属 helper 退出收束。Main 从同代次／Store 完整目录中的已登记 Workspace 解出规范路径；renderer 传项目标识和目标分支，分支结果没有路径或控制句柄。普通目录、缺 Git 的读取均可准备。显式选择其他本地分支立即切换，首发不再重复提交目标。实际根、HEAD、本地分支、脏文件与全部活动 Run／Job 均重新核对；Profile 和 Native／Terminal 制品根及其交叠目录不可切换。目标已与当前分支相同不执行切换，未显式选分支时使用发送时的真实环境。Service 按新 Run 读取／冻结项目配置，不沿旧单项目拓扑关闭或重启 Service。

Main 核实准备项目的规范路径后即可校验提示词引用和保存首条输入。Git Worker 独立读取分支，确认 Git 根后并行查询当前分支、HEAD 和本地分支列表。[准备页](../src/desktop/use-desktop-navigation.tsx)通过 conversation.switchBranch 发起切换，期间禁止重复选择和首发。发现改动时，[Main](../electron/native-ipc.ts)通过全局确认框取得决定。取消不写 Git。确认后重查任务、项目权限、目录、HEAD 和改动，成功后显示实际分支。失败时重读，不重放。确认后将核实过的未跟踪文件按相对路径暂存到项目内独立的 .kite-discard- 目录，Git 保留忽略文件覆盖保护。切换成功后只删除移动后未再变化的文件，失败时按原位置恢复，不覆盖新写入的文件。暂存期间又有写入或未能恢复时保留目录并提示检查。[文件冲突测试](../test/native-branch-switch.test.ts)覆盖目标同名文件和忽略文件。独立工作树的起始分支只改变准备选择。[实窗回归](../test/native-startup-worktree-electron-runner.fixture.ts)的 --branch-selection 场景使用临时项目核对取消、放弃改动切换和干净切回。[真实 Node 进程回归](../test/isolated/native-processes.test.ts) · [实际 Git 切换回归](../test/native-conversation.test.ts)

2026-12-05，Windows x64 源码 Electron 44.3.0、隔离 Profile 与本机固定模型验证。测试在 Git Worker 暂缓分支列表请求，项目选择和提示词引用仍可用。按 Enter 后只提交一次，Git 仍挂起时已创建会话并显示完整回复。895 帧记录中原用户消息始终只出现一次，纵向位置保持 64 CSS 像素。释放分支结果后保留当时的会话，完全退出重开后读回原消息与回复，模型请求为零。范围为开发构建和隔离数据。[准备页竞争条件回归](../test/isolated/native-new-conversation-dom.test.tsx)

普通首发在实际派发时清空准备输入，同时显示首条消息和「正在准备回复…」。Renderer 按原 Store、项目、会话与创建 Command 核对 Main 的回执，并按原页面意图启动同一会话的阅读接管。准备页和正式输入区复用原模型与审核方式按钮。读取期间只在同一连接、设置版本、页面和目标会话内沿用本次提交的标签。选中会话的模型与权限继续独立读取，提交和权限操作沿用当前核验结果。每轮 Run 确认后，Trace 从等待模型开始即显示「进行中」和计时，正文到达后直接流式展示。首条消息沿未来原 Store／Session 的同一阅读 key 保持，选择与历史读取期间不切到加载页或欢迎页。真实消息按原 Command，或 `sourceIds` 加同 Store／Session 的实际 Run 原 Command 证明接管，避免重复展示；不按相同文本猜配，原 Store 的等待项不进入新 Store。发送后切到定时任务等页面时，迟到成功保留当前页面；用户返回时直接读取原 Session，返回时仍在创建则在创建回执到达后自动进入。自动进入只跟随当前页面意图，后来的会话或页面选择会撤销旧意图。创建后权限或输入失败保留准确 Session 和原文，明确重试只用原创建身份、新输入意图。结果未知停用重复发送，「查询原首次提交」只核原创建／权限／输入；核实预备步骤成功后仍须明确发送，不自动续写。冷创建与持久原命令只具原 GET 资格，不恢复热首次写入权限。项目选择、分支信息读取和刷新不走通用 Toast；添加空间成功后的分支观察失败保留已登记目标，不把它误报为空间添加失败。真实业务错误按所属消息或独立业务 Toast 呈现，不增加确认弹窗。私有 SQLite 格式与公开 HTTP API 未扩展。

[Main 测试](../test/native-conversation.test.ts)核准确原文保存、独立阅读选择、冷原 GET、权限失败／未知及真实 Git 切换守卫；[实际准备页 DOM](../test/isolated/native-new-conversation-dom.test.tsx)核欢迎区与选择器、草稿、晚结果、同会话重试与实际消息接管。源码外 [默认候选窗口](../test/isolated/native-bundle.test.ts)、[冷草稿窗口](../test/isolated/native-drafts-electron.test.ts)和[Provider 窗口](../test/isolated/native-provider-bundle.test.ts)覆盖受影响正式入口；准确输入、已执行结果及未验范围归[本片进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原-pc-新对话准备与首次发送)。

原输入 `accepted` 后仍观察同一 Command 的最终应用状态，不能仅凭 HTTP 受理显示为已启动。异步准备拒绝沿原 ID 只读收敛，失败跟随原用户消息；没有建立 Run 的当前发送拒绝通过 Toast 反馈，已有成功历史不会遮掉新失败。主进程打开私有库或核实新轮次提交已应用后，回收同一主体、Store、Workspace 和 Session 内已被更晚提交取代的启动拒绝。新会话与工作树首发以及仍需恢复附件的记录保留。回收只操作私有提交记录，既有草稿、已保存消息与任务历史保持原样。已有草稿的恢复受原提交对象和后续编辑修订约束；未知不重放，明确重新发送才创建新输入意图。此分支及首条占位／历史接管由[输入 owner](../src/input.README.md)与原准备页 DOM 整文件验证。

2026-10-24 在本机 macOS arm64／Bun1.4.2／Electron44.3.0，以当前开发 checkout、普通 Native（测试诊断关闭）、原实际 Profile 和本机连接的 `gpt-6.1-sol` 完成真实发送：新建与同会话后续各一条，均保存完整回复，两个 Run completed、两条用户消息／两条助手消息、零 Tool 调用。首条／后续状态与历史接管持续观察；完全退出重开后能读取两份完整正文，切换返回的210帧保留消息顺序、空输入和无欢迎页回闪。Core 原命令数仍为8，重开及查询零新增命令，原两份启动失败记录没有重放。普通界面同步采用简洁的回复预览／全文文案，原因码仅留测试诊断。此为当前 macOS 开发客户端及真实账户链路，不代替安装包或跨平台资格。本机原始证据已缺失。

同日本次 review 以合成 HOME、独立 Profile 和 Electron 数据目录，启动普通 development Main、真实配套 Service 与生产 renderer（`testDiagnostics:false`），通过本机无认证 SSE 核实已有成功历史后的准备拒绝。原 Command 经 unknown／accepted／rejected 收敛，拒绝不新增 Run／Message；完全退出重开后保留旧回复和失败，原 caller 数与模型请求数不增，之后明确新发送成功，顺序保持 user→assistant→failure→user→assistant。首窗110帧与重开745帧中，冷历史和后续发送均无欢迎页回闪、重复或旧失败漂移，输入最终为空。原驱动因合成端点把附加 runtime-state 当作用户文本、返回相同回复而等待另一字符串超时；失败日志完整保留，独立只读 Core 和原过程帧核实两个 completed Run、两条真实用户消息和稳定展示，不能称原驱动全绿。没有读取真实认证或改动原用户 Profile。本机原始证据已缺失。
