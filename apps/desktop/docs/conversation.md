# 会话、工具与消息渲染

[会话页](../src/desktop/render-session-page.tsx)在普通客户端和测试制品中均不渲染历史读取成功提示、逐轮原始状态或后台汇总。测试构建仅以无正文、不占布局的 template 标记历史就绪。轮次测试在点击前取得基线，通过[原命令与轮次](../test/native-run-state.fixture.ts)核对当前 Store、会话、命令、轮次和终态，不能以旧回复或其他已完成轮次代替。切换后等目标历史和原消息就绪。实窗验证不注入隐藏样式，也不自动跳回末尾。真实读取失败、执行结果未知和可用的恢复入口保持原有位置。

[真实子任务审批窗口](../test/native-child-mcp-window.fixture.ts)用 `bun apps/desktop/test/native-child-mcp-window.fixture.ts <原生候选目录>` 核父子独立 STDIO、选项、拒绝、草稿和冷重开。追加 `crash` 后，测试服务在记下子任务写入后退出，复制已停止的数据库核对结果未知与零重放。只使用隔离的测试目录与模拟提供商。

MCP 子任务审批从冻结的父子策略交集中核对同一服务名和工具名，冲突时不可批准。新卡只展示「允许一次」和服务可提供的「允许后续执行」，不显示任务列表、内部 ID 或说明行。旧卡不扩大权限。见[原生审批](../src/native-approval.tsx)。

## 引用回看

[消息选区](../src/reference-selection.ts)使用当前消息身份、正文偏移、邻近文字和摘录核对原文。三击选段时，浏览器可能把终点放在下一段的起点。引用只取实际选中的正文，去掉段尾换行，仍拒绝包含多条消息正文的选区。

[引用组件](../src/reference-chips.tsx)显示「添加到对话」时保留可复制的原生选区。三击末段时，Chromium 的原生选区可能越过整个输入框，即使选区文本中没有提示文字。按住第三击和松开时都用已核对的正文终点收回越界选区。在不可选的会话空白处按下鼠标主键时清除旧选区，避免松开时重新弹出引用入口。

进入评论框时改用引用高亮。再次选择原文时，`quoteHighlightRanges` 只在原生选区之外绘制引用高亮，编号仍按完整范围定位。[Electron 回归](../test/native-reference-send.fixture.ts)在普通窗口布局下核对空输入框和已有草稿、点击空白取消，以及编辑、保存和重选时的选区与高亮。

引用标签在预览切换和滚动时重新定位，不修改原消息 DOM。标签只定位原文，点击编号在目标旁打开编辑框，可清空评论、取消编辑或删除引用。消息不在当前渲染窗口时仅保留快照，不按相似文字跳转。

[私有库](../electron/private-data.ts)采用 DB15 的 `reference_spans` 表记录已接纳引用的展示范围。索引按 Store、主体、会话、命令及正文的联合摘要存储范围，不另存原文或评论。私有库只接受当前格式。原命令清理后仍可从准确正文恢复，身份或正文不匹配时保留普通消息。[展示组件](../src/reference-history.tsx)仅解析有可信提交边界的片段，禁用文档声明及指令；编辑重发保留已确认的引用块。[发送回归](../test/native-reference-send.fixture.ts)逐帧检查正文、评论、引用及附件同时移出输入框，在历史接管时保留缩略图。发送占位和持久消息在附件行显示一个注释计数标签，沿用输入框的图标、字号和高度。悬停预览不抢焦点，点击固定详情，按原顺序列出编号与选区。用户消息气泡直接显示正文和非空评论，多条引用沿用原编号。历史标签浮层只回看来源及摘录。复制只取解析后的正文。引用产生的 PDF 截图和按命令、摘要及文件名识别的上传副本不单独展示，其他附件仍按原索引读取。评论仅在展示时加入气泡，不写回编辑正文。对应 [SQLite 冷启动回归](../test/native-prompt-draft-store.fixture.ts)核对仅引用草稿和索引清理后的回看。

## 实时正文与持久记录

普通主会话的助手正文首次出现后，[Main](../electron/caller/request.ts)按当前窗口已观察的未完成消息核对连接、选择、历史代次、读取权限、Store、Session、Run 和唯一 Model Execution。读取前后都要核对。失去资格时丢弃迟到结果。已完成的同源消息停止后续预览读取，保存记录接管展示。

在最近执行窗口内，[重试历史读取](../electron/model-retry-history.ts)只在同一轮已保存的部分正文需要核对恢复关系，或后续 Provider 重试缺少前序尝试编号时补读轨迹。消息分页、缓存恢复和流式更新会重新核对已加载的正文。没有正文的中间尝试仍可连接更早的回复。执行窗口达到 200 条时继续补读较早的重试历史。

子会话按各轮原始 `child-start` 命令核对父载体、Store、会话、Run 和工作身份。继承该载体的模型执行参与重试与正文展示，嵌套审批模型排除在外。打开同一子会话的后续任务时，较早轮次仍沿各自的载体核对。[子会话回归](../test/native-background.test.ts)

重试直接调用工具时，桌面端核对该次重试的原始前驱、连续的工具回执和同一工作的最终回复。三者齐全后，原来的中断片段移入可展开的过程区，保留原消息身份。缺页、结果未知或只有同轮后续消息时保留片段原位。

[正文组件](../src/native-model-output-message.tsx)通过[逐帧读取](../src/native-reply-preview.ts)只接收自己的后缀。每个读者最多一个在途请求，收到正文后在下一次 `requestAnimationFrame` 发布，继续按偏移取下一批。分片在等待帧、排版或 IPC 期间合并。当前文本必须包含同源已读前缀。主会话短暂刷新视图，或切换时暂留只读旧页面，均暂停拉取并保留已显示的同源正文。选择、历史代次、消息或执行身份变化时不沿用旧预览。断线、取消或前缀不符时按持久记录恢复。临时增量不触发会话历史投影、工具回执读取或复制资格更新。持久消息、轮次和工具事实仍按原变更游标推进。跟随末尾及手动上滚沿用消息列的 ResizeObserver 和阅读锚点。

[实窗回归](../test/isolated/native-reasoning-render-electron.test.ts)使用隔离的配套 Service、SQLite 和可停顿的本机模型流，核对思考后的分段行内代码、持续追加、单字渐入、工具行、延迟读取、最终段落接管与历史重开。另用连续四轮纯文字覆盖第二轮首次出现滚动条、第三和第四轮继续跟随末尾的情况，检查每轮长回复保存前后的正文、滚动位置和操作栏。逐帧检查新增文字的透明度、原思考行位置和正文长度，帧间隔统计只代表当次显示环境。[消息级回归](../test/isolated/native-reply-preview.test.ts)核对帧调度、请求身份与迟到响应。[正文交接](../test/isolated/native-model-output-cache-dom.test.tsx)核对旧检查点不撤回已显示后缀，并区分临时展示与可复制的完整记录。

2026-12-20，macOS 隔离 Electron 使用[尾部渐显回归](../test/streaming-tail-browser-audit.fixture.ts)检查 1280 px 浅色和 800 px 深色窗口。慢速、快速、停顿后突发和跨行 Markdown 均未检测到已显示文字变暗、新字抢先变清或多段渐显。两种窗口各运行三组性能检查，记录的帧间隔 P95 最大为 9.3 ms。单字、独立换行、减少动态效果及字符边界另由[流式排版回归](../../../packages/ui/test/isolated/desktop-streaming-markdown.test.tsx)核对。

## 已完成工具的展开与流式交接

[工具投影](../src/native-tool-facts.tsx)按已识别的工具定义提供动作身份。桌面端的[工具图标](../../../packages/ui/src/desktop/ToolMessageIcon.tsx)与思维链标题使用同一身份，动态 MCP 调用沿用宿主确认的分类和应用标识。子 Agent 操作组把成员交给标题选取当前工具，图片生成卡在原进度徽标中显示生成图标。工具动作图标与扫光沿用中性前景色，思维链摘要不继承具体工具的失败色。子 Agent 创建行在同一位置显示彩色身份图标，工作动画取自原派发的状态。Main 在原始内置创建回执的派发 ID、子会话 ID 与执行记录的 `agentSpawnDisplay` 一致时传递头像序号。单条和批量创建行首次渲染直接使用该序号。环境目录提供工作状态和详情入口，头像信息不授予打开权限。缺少可核实的序号时，目录初读期间保留图标位置，失败或未匹配到身份时显示通用机器人。父会话或子详情观察中断时保留已知身份并暂停动画。[工具消息回归](../test/isolated/native-tool-messages-dom.test.tsx)核对动作与图标的对应关系，[动画回归](../test/native-aggregation-motion.fixture.ts)核对滚动、交接、主题配色与动画状态，并在窄窗和宽窗之间切换，检查头像计数、展开焦点和同一头像的动画同步。

已完成的普通工具及思考行不随同轮正文追加、计时或其他工具更新而重渲染。[会话投影](../src/native-transcript.ts)按消息 ID 关联思考与正文，避免隐藏的压缩记录改变对应关系。模型正文有非零字节且支持读取时，空预览仍保留原正文行及其工具分组边界。读取资格与原文核验继续由原阅读器控制。[思考与正文回归](../test/isolated/native-reasoning-dom.test.tsx)核对过滤与保存交接。自身展开状态、同次执行的结果及读取资格变化仍生效；运行中、有待处理交互或具独立生命周期的工具继续更新。手动开合沿用同一高度过渡，执行状态变化不切换布局。已归档的思考正文或搜索回执仍按原权限读取。主会话仅在当前思维链的工具汇总行读取公开首段预览，收展工具列表时保持挂载。独立思考与组内步骤不读取预览。预览替代「思考中」，沿用正文阅读器的权限、取消及缓存，读取失败时保留原标题，展开后按正文规则反馈。思考正文按来源、执行身份、思考版本及读取资格更新，同源回复追加不使其失效。思考内容在原文末尾追加时，[正文组件](../src/native-reasoning.tsx)沿用原文本节点，保留读者已选中的文本。首次读取超过 180 ms 才显示等待提示，读取期间的版本更新不重置计时。缺失或校验失败时保留错误反馈，不自动重跑工具。

工具结果与下一段正文之间，或同一回复由流式预览交给最终消息时，若轮次状态短暂缺失，保留原正文和过程块的位置，以及复制行的布局留白。权威终态到达后正常交接，不提前显示复制行。历史刷新期间，`viewLoading` 与临时的 `permissionUnavailable` 同时出现时暂停读取，保留同一范围内已核实的 Shell 输出、搜索来源和计划审批卡。确认不可用后撤下对应内容。[展示回归](../../../packages/ui/test/isolated/desktop-conversation-presentation.test.tsx)核对有无过程块、展开和自身证据更新；[思考](../test/isolated/native-reasoning-dom.test.tsx)与[搜索结果](../test/isolated/native-tool-receipt-render-dom.test.tsx)回归核对后台详情延迟及失效。

[工具投影](../src/native-tool-messages.tsx)按执行与结果版本核对长命令的连续前缀。重新分页时保留已核实的整行，输入冲突仍撤回旧内容。[文件路径](../src/native-file-targets.ts)按连接、Store、工作区、会话及原回执复用展示，打开文件仍须匹配当前读取的路径和变更 ID。[搜索来源](../src/native-web-search-evidence.tsx)、[Shell 输出](../src/native-conversation-shell-output.tsx)及[已结算审核卡](../src/native-interaction-history.tsx)按原执行保持已显示内容，选择代次只约束新的读取和操作。收起命令或上层工具组时，[工具行](../src/native-tool-renderer.tsx)暂停原 Job 读取，保留已核实的输出节点直到收起动画结束。中途重新展开时沿原节点恢复读取。重新选择时取消旧读取，迟到结果不能替换当前内容。[工具回执回归](../test/isolated/native-tool-receipt-render-dom.test.tsx)分开延迟工具元数据、命令分页与来源读取。

## 交互设计稿

[会话入口](../src/desktop/render-session-page.tsx)复用已确认的工具和轮次事实。[版本读取](../src/visualize/session.tsx)在发现已完成的视觉调用后分页读取。[主进程](../electron/caller/request.ts)以当前窗口的连接代次、选择和历史代次定位 Store、会话和主体，读取返回后再核对。[预览范围](../electron/caller/session.ts)由主进程按数据来源选择。已保存设计稿只读会话制品，项目目录离线时仍可查看和导出。文件预览仍须核实目录。主体、权限、选择或历史代次变化会使旧请求失效。[解码](../src/visualize/bridge.ts)仅接纳已知宿主、类型和闭合数据。渲染进程无法借此指定其他会话、文件路径或 HTML。[工具行](../../../packages/ui/src/desktop/ToolActivity.tsx)在处理过程中保留「可视化设计」图标、名称和执行状态，不提供展开入口，也不读取或展示原始 JSON 详情。读取失败、单稿材料无法核实或预览渲染异常时，保留这条工具记录和回复正文，不追加错误行、空画布或重试按钮。重新打开会话会再次读取。

[轮次输出](../src/desktop/session-panel-props.tsx)以当前会话和 Run ID 关联已发布稿件，与原有文件输出并存。Fork 的工具消息和最终回复沿用封存的原始轮次标识，当前会话、当前 Store 和原始 Store 均须匹配。版本由[服务端的来源校验](../../service/src/visualize/fork.ts)确定。同会话刷新暂停新读取，已核验预览在原位保留。试用状态按消息、对比侧和稿件分开管理。放大用原生顶层 dialog 提升原节点，退出时还原阅读位置。

[行内布局](../../../packages/ui/src/desktop/styles/visualize.css)按会话滚动区扣除两侧留白和滚动条后的宽度，居中展示单稿和双稿对比，最大宽度为 1024 px。工具栏和透明预览共用一块圆角画布，底纹覆盖工具栏。预览独立滚动时，工具栏保持在画布顶部。正文和输入区仍以 740 px 为上限。含预览的阅读列和对应轮次保留裁切，同时为外扩部分留出绘制和点击空间。[浏览器回归](../test/visualize-browser.fixture.ts)检查两侧的实际点击目标。在 1100 px 宽的 Windows 开发窗口实测，收起再展开侧栏时预览宽度从 823 px 增至 1024 px 后还原，正文宽度保持 740 px，阅读位置不变。

切回已保留的会话时，[会话缓存](../../../packages/ui/src/desktop/ConversationCache.tsx)只为原消息树恢复已核验的版本列表与试用状态。版本列表只计入一次缓存预算。连接、Store、会话和历史代次必须匹配。切回后仍按新的会话选择重新读取。确认失去权限后清除预览。首次打开时，已识别的设计轮次与正文一起呈现。

[交互组件](../../../packages/ui/src/desktop/visualize/viewer.tsx)在固定的无脚本 iframe 内挂载受控 React 组件。会话从页面移除时浏览器会释放子文档。[预览](../../../packages/ui/src/desktop/visualize/frame.tsx)重新挂入时，在首帧绘制前同步装入安全策略、样式和内容。预览只同步客户端滚动条的宽度、滑块颜色与悬停颜色。点阵固定在画布底层，图表弱化纹理，强制颜色模式沿用系统滚动条。导出重新渲染所选参数，离线脚本只有随客户端提供并按摘要限定的交互代码。页面不能访问网络和宿主能力。图表 CSV 将可能被电子表格当作公式的标签按文本处理。

[稿号选择器](../../../packages/ui/src/desktop/visualize/controls.tsx)与[导出菜单](../../../packages/ui/src/desktop/visualize/export-menu.tsx)使用公共选择浮层和下拉菜单，放大时挂在原 dialog 内。[参数面板](../../../packages/ui/src/desktop/visualize/inspector-popup.tsx)在会话消息区内独立显示，放大后随当前画布移入 dialog。拖动时逐渐靠近边缘，松手后按横纵方向分别吸附。贴边后由容器对应边直接定位，放大、退出放大及调整侧栏或窗口尺寸时保持吸附，不等待下一次尺寸通知。开启减少动态效果时直接就位。点击其他区域、试用预览和打开菜单不会收起面板。同一会话只显示一个参数面板，调整另一份稿件时切换目标。

「复制图片」用该侧的版本、当前参数、主题和选中数据点生成独立预览。[位图](../../../packages/ui/src/desktop/visualize/bitmap.ts)按内容扩展到完整侧栏或图表，通常以两倍分辨率输出。工具栏、临时输入和搜索内容不进入图片。复制成功短暂显示对勾，失败时可以从菜单再次复制。剪贴板由[窗口端口](input-and-startup.md#原消息复制与标题栏缩放)写入。

切稿、调参、试打和图表点选只影响本地预览。恢复草稿、历史回看和编辑重发均保留原始用户正文。[浏览器回归](../test/visualize-browser.fixture.ts)覆盖原位刷新、切换期间逐帧检查、过期读取、权限失效、顶层对比、独立切稿、调参、导出、滚动条主题、分支还原与加载失败后的原消息。

2026-12-14 移除设计稿引用功能前，在 Windows x64 隔离的 Electron 开发窗口中，使用 ChatGPT 的 `gpt-6-luna` 先后生成输入框和侧边栏，再将输入框圆角从 22 调为 21 px，引用第 1 稿生成双行第 2 稿。切换会话、完整退出并重启后，三份预览分别回到原回复。再次引用侧边栏，模型按 265 px 宽度生成紧凑的第 2 稿。此次发送至新稿出现期间采样 1,784 个动画帧，首稿 iframe 和试打内容保持，待发送气泡与已保存消息均未露出内部引用字段。检查了编辑重发界面与顶层双栏对比。此证据针对开发窗口，不代表安装包验证。

同日使用本机固定模型在独立的 Windows 开发窗口复测切换。修复前切回时，正文先出现，预览随后才填入，阅读位置从 882 px 回到顶部。修复后三次切回，首帧均恢复两份完整预览和原阅读位置。再让两个会话分别保留左右对比和双行输入框，交替切换 15 次。正文可见的 575 个动画帧里，预览数量、试打和搜索内容均与所属会话一致，对比分隔线保持在 60%。

此前的 Windows 独立开发窗口以本机固定模型验证了当时的设计稿引用移除行为。恢复含旧标记的草稿后，输入框保留「把输入框第 1 稿改成双行」。在预览中试打、修改圆角并切换会话，草稿正文未变。发送和编辑重发时，模型收到的用户消息均只有输入的正文，新稿沿用了已保存的 22 px 圆角。

同日在 Windows 独立开发窗口中，用本机固定模型创建输入框、侧边栏并从第二条回复建立分支。修复前，原会话有两份预览，分支只保留工具消息。修复后重开同一分支，两份预览均恢复。分支继续生成输入框第 2 稿，可和第 1 稿对比，重开仍有三份，原会话保持两份。侧边栏溢出时，浅色和深色预览都使用 8 px 透明轨道，出现滚动条后设计稿仍居中。另用浏览器模拟读取失败，保留原工具行，重新打开后预览恢复。

同日用独立 Electron 窗口检查画布与图片复制。侧栏预览滚动约 127 px 时，40 px 高的工具栏仍在原位。深浅色各自生成 1646 × 856 的 PNG，放大对比时只复制所选侧。测试进程在系统剪贴板写入前接收实际 PNG，并模拟一次异步写入失败后重试。浏览器回归核对试打前后的 PNG 逐字节一致，以及 48 项图表最右侧的柱子可见、原横向阅读位置保留。

同日在 Windows 独立窗口把参数面板拖到会话左上角，松手后连续采样 41 帧，间距从约 11 px 平滑缩至吸附位置且没有反向回弹。把侧栏宽度调到 265 px 后点击会话输入框，再在稿件中搜索，面板保持打开，消息阅读位置未变。放大、进入对比、改为调整另一侧和切换到另一份稿件时，最多显示一个参数面板。

## 生成图片

2026-12-13，Windows x64、Bun 1.4.4，基于 `9abbe749d` 的本次工作树运行 `bun apps/desktop/test/tool-image-preview-browser-runner.fixture.ts`。隔离 Chrome 中观察排队、审批、派发、收起处理过程、失联恢复、回执接管、交叠渐入、停止、失败和预览重试。逐帧核对单图从 268 像素方形过渡到等比图片，加载前保留占位。使用不同源图在 1100 和 390 像素窗口核对多图乱序完成、局部失败、切换、竖列滚轮与滚动条拖动、预览内按键和菜单切图、失败重试及关闭后归焦。浏览器夹具的下载链接只属于共享组件。

同日在本机 Electron 开发版中通过 ChatGPT 和 `gpt-6-luna`（中）进行一次真实生成。观察点阵进度、正文显示与预览，核对生图工具只派发一次、生成 1254 × 1254 的 PNG，原图为 3,067,053 字节。缩小正文图片后复用同一会话核对 268 像素显示、原生缩放、会话摘要无重复附件和资料空间另存。多图与审批前占位使用隔离夹具验证，未再次派发真实请求。另用 Electron 44.3.0 的[隔离窗口](../test/image-display-memory-main.fixture.ts)加载[六张测试图](../test/tool-image-preview-browser.fixture.tsx)，通过原生浮层的按钮、方向键和菜单从第 2 张切到第 3 张、返回第 2 张再跳到第 6 张。关闭后缩略图滚到第 6 张，重新打开仍定位到该图。读取期间切换会话关闭浮层，迟到结果未恢复显示。

[工具投影](../src/native-tool-messages.tsx)仅在当前会话首次确认 `image.generate@1` 已派发且仍在执行时记录本地单调时钟。排队直接显示 0% 点阵，估算时长从派发开始。连续的同轮生图结果共用[图片切换器](../../../packages/ui/src/desktop/GeneratedImageSwitcher.tsx)，主图按工具显示身份选中，右侧按顺序复用已核实的缩略图 URL。缩略图列表独立纵向滚动，切换主图不重复读取原图，未选中的主图不能接收焦点。点击主图时按显示顺序收集同组可读回执的[原图读取入口](../src/native-user-images.tsx)，沿用[共享图库](../../../packages/ui/src/desktop/ImageGallery.tsx)和原生浮层的固定成员范围，每次最多 64 张。其他生图结果在下次打开时加入。每次只按目标消息和原图索引读取选中项，成员失去读取权限或身份变化时关闭浮层。预览切图同步主图和缩略图可见位置。主会话和子任务详情按 Store、Session、Run 与 Execution 的同一显示身份保留[生成卡片](../src/native-generated-image.tsx)，直到已保存回执接管。接口不报告完成比例，时间估算标「约」且上限为 99%。失联和停止等待不推进估算。核实成功回执后才显示 100%，预览实际加载后点阵与图片交叠淡入淡出 360 毫秒。减少动态效果时直接切换，已保存历史按原比例预留空间。

[Main](../electron/tool-images.ts)只把成功原回执中唯一、尺寸和大小匹配的执行级 PNG 交给[会话图片读取](../electron/input-image-reads.ts)。图片引用损坏时保留回执与相邻工具，不提供图片读取权限。缩略图与原图沿用会话、消息和视图代次检查，失败重试只读原图。点击对话图片进入[只读原图浮层](../src/native-image-gallery-viewer.tsx)放大和缩放，保存原件沿用资料空间的「另存为」。生成图保留在资料空间，首屏、轮次文件卡和会话「输出」栏按[交付来源](../../../packages/agent/src/business/output-collection.README.md#生成的图片)排除生图工具的原图。审批卡仅提交原申请并提示可能的费用。已派发的工具发生错误时，[工具行](../../../packages/ui/src/desktop/image-generation-issue.ts)直接显示原因或结果未知的计费提醒，展开可读原始记录。

[原图范围](../test/input-image-reads.test.ts)、[审批](../test/isolated/native-approval-dom.test.tsx)、[投影与估算](../test/isolated/native-tool-targets-dom.test.tsx)、[会话渲染](../test/isolated/native-tool-receipt-render-dom.test.tsx)、[原图预览](../test/isolated/native-user-images-dom.test.tsx)及[浏览器夹具](../test/tool-image-preview-browser-runner.fixture.ts)分别覆盖读取身份、授权、进度生命周期、持久记录接管、跨回执切图和可见过渡。

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L1203-L2029)

## 会话标签页与内置浏览器

会话标题栏的「浏览面板」图标打开[共享 SessionTabs](../../../packages/ui/src/desktop/SessionTabs.tsx)。桌面宿主启用 `browserStartTools`，由共享 [SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx) 在空白新标签页提供「变更」和「执行轨迹」卡片。工具与网页共用标签栏，每种工具在同一会话中只保留一个标签。切换到工具时隐藏网页视图，切回网页时沿用原页面。关闭最后一个标签将焦点返回顶栏按钮。用户在标签清单恢复期间主动打开浏览面板时，恢复完成后仅在当前会话仍为空且面板仍展开时创建空白新标签页。标签模型在响应式 Group 之外，侧栏收起与窗口缩放不销毁网页；操作中点 × 只把标签移到后台，关闭已交还的网页或退出 Main 才销毁相应 WebContents；换阅读 scope、页面卸载及 Root renderer 导航／崩溃只退休展示，重建后先按 Main 清单恢复准确 ID 的原页。Main 重启不宣称原文档存活。文件和子详情 reader 仅在可见活动标签挂载。变更和执行轨迹各自在可见时读取。收起相应面板、覆盖或切换会话时释放所属读取。环境卡打开子 Agent 时选择原 Session／Execution 的详情标签，重复打开复用原项。共享标签模型、Main 创建、页授权准备和 Renderer 恢复清单使用同一无固定标签数量上限的行为。关闭网页未获确认时，恢复准确原标签及其页面身份，浏览器工具栏和视口不因反馈增加文案行。每次明确点击的单调请求 ID 只消费一次，等待实际阅读 scope 就绪后才打开；切会话、临时选择状态或返回原父会话不重放旧导航，不据此关闭当前任务面板。主会话始终保持显示与自身读取，子详情的准确目标、正文与操作门禁见[环境与子详情 owner](background.md#native-当前会话环境信息与子详情)。

[renderer adapter](../src/native-browser-pane.tsx)通过[封闭浏览器 port](../src/native-browser-bridge.ts)发送导航与可见 viewport，preload 只交付有限操作与有界显示 metadata。[Main controller](../electron/native-browser.ts)复用当前主窗口、准确 mainFrame 和 renderer URL 的 sender 校验，校验地址后才为新网页分配 WebContentsView。顶层导航只支持 HTTP／HTTPS；网页的 WebSocket 子资源可使用无凭据的 ws／wss，不开放对应的顶层或子框架导航。纯文本交 Bing 搜索，localhost 默认 HTTP，普通域名默认 HTTPS。正常失焦同步最后确认的页面地址，包含重定向结果。地址验证失败时保留当前输入，在字段旁关联错误，输入改变后撤下旧错误。历史操作使用 Electron navigationHistory；网页弹窗的 HTTP 链接在当前标签打开，下载与外部协议拒绝并保留必要错误。

会话切换时，Main 按已接纳展示的页面凭证、会话选择代次及布局序号撤下原生网页。即使目标会话尚未核实，原展示也能撤下。重新展示仍核对当前选择与当前页面凭证，旧选择的迟到撤回不能影响回切后已接纳的展示。原 WebContents 和表单状态随所属标签保留。[交接回归](../test/isolated/native-browser-grant-ipc.test.ts)覆盖目标待核实、页内导航更新凭证及旧选择迟到撤回。

2026-12-12，Windows x64／Electron 44.3.0 使用配套 Service、SQLite 及「Fork轨迹优化」「Shell并发槽检查」两份日志副本，在会话读取注入约一秒延迟，用本机 HTTP 页面逐帧核对标签，并采样原生网页显隐。两版各切换七次，覆盖首次打开目标和随后三轮往返。修复前七次均在目标会话首个采样帧后仍看到原网页，修复后七次均在目标首个采样帧前撤下原网页。回切恢复同一 WebContents 和未提交的表单，两页各只导航一次。该结果来自隔离本机构建与受控等待场景。

2026-11-26，Windows x64／Electron 44.3.0 实窗的新标签以 Enter 提交不完整地址，输入保留，焦点留在地址栏，无障碍树暴露无效状态、错误描述和警报。输入有效本机 HTTP 地址后，行内错误消失，实际浏览视图收到并展示网页。项目侧栏和会话详情栏的分隔控件在同一实窗暴露各自名称，方向键能调宽。

2026-11-27，Windows x64／Bun 1.4.4／Electron 44.3.0，基于 `45db0c72d` 加本次改动，[隔离 Electron](../test/isolated/native-browser.test.ts)的真实 Main／preload／renderer 依次打开 10 个本机网页。逐步核对标签横向滚动、当前页可见、关闭等待、未获确认后恢复原标签、再次关闭，以及 Root 重载恢复剩余 9 个原 WebContents。关闭过程无额外文案，浏览器工具栏和会话主区的顶部位置保持。共享 UI、Main、桥与 Root 回归 282 项通过。本次窗口验证使用隔离配置和本机 HTTP 页面。

网页使用独立非持久 session，无应用 preload，sandbox／contextIsolation／webSecurity 开启，Node、webview、DevTools 和权限申请关闭。网页不共享应用 Cookie 或 Service port；手动网页本身不开放通用执行端口；当前普通页的受控 Agent 接入归[统一浏览器入口](browser.md#统一浏览器入口候选2026-10-28)，导入、扩展、下载和跨 Main 重启的持久标签／文档不由该手动入口提供。renderer 依据活动标签、窗口可见性、覆盖层和实际几何隐藏／定位 native view，网页 viewport 先与所属 ResizablePanel 的实际边界取交集，并观察该面板尺寸使原生网页随宽度动画逐帧裁切；完全折叠或收起结束后不保留可绘制内容。Main 再按 root zoom 和内容边界夹紧；Root 重载隐藏原页，Main 退出才清理网页，Cookie 只留内存。取舍见[浏览器隔离决定](../../../.agents/notes/implemented/architecture/2026-10-20-sidebar-browser-isolation.md)，产品操作归[桌面手册](../../../docs/handbook/clients/desktop/README.md)。Main／preload 更新需要完全退出并重启。

[地址与 port 测试](../test/native-browser-bridge.test.ts)、[共享 UI 生命周期](../../../packages/ui/test/isolated/desktop-session-tabs.test.tsx)、[地址同步与面板裁切 DOM](../test/isolated/native-browser-pane-dom.test.tsx)、[网络策略回归](../test/isolated/native-browser-network.test.ts)、[原文件 reader DOM](../test/isolated/native-file-changes-dom.test.tsx)分别核有限输入、标签资源、实际面板裁切与原文件读取合同。[隔离 Electron](../test/isolated/native-browser.test.ts)使用真实 Main controller／preload／SessionPage 及 loopback 页面，测试专用入口只在 test fixture，普通构建诊断常量仍为 false。实际执行结果与平台限制在本节验证记录维护。

2026-10-20 Windows x64／Bun 1.4.3／Electron 44.3.0／Node 24.15.0，在 `5dba8a6b` 工作树既有输入加本轮 diff 上执行：`bun test --parallel=1 --max-concurrency=1 packages/ui/test/desktop-page.test.tsx packages/ui/test/isolated/desktop-sidebar.test.tsx packages/ui/test/isolated/desktop-session-tabs.test.tsx apps/desktop/test/native-browser-bridge.test.ts apps/desktop/test/native-file-changes.test.ts apps/desktop/test/isolated/native-file-changes-dom.test.tsx` 的对应分组共33项／419断言通过；上述隔离 Electron 命令另通过1项及实际窗口断言，核真实前进／后退／刷新、独立 Cookie、无应用／Node接口、外来 frame 拒绝、同标签弹窗、下载拒绝、宽窄保留和关闭／换会话销毁。亮暗新标签页截图核标签条、地址栏、工具留白和无 header 下边框；UI／Desktop typecheck、定向 Biome、文档和边界检查通过。窗口隐藏运行，不代证原生网页与系统材质合成、外部站点兼容、macOS／Linux 或安装制品；未调用模型。Tailwind 对既有嵌套 keyframes 的优化 warning 保留，普通客户端未增加测试入口。

## Agent 浏览器观察与人工操作

普通 Native 的网页操作沿用「浏览面板」。[会话面板](../src/desktop/session-panel-props.tsx)把已核实的页面状态交给普通 [NativePane](../src/native-browser-pane.tsx)，不挂载 Agent 菜单或注释编辑器。结束本轮使用会话停止。主动释放网页后仍能输出最终回复，不能以浏览器 Job 结束推断整轮已停止。执行归属见 [Browser owner](../../../packages/agent/src/tools/browser/README.md)。

[任务发现](../src/agent-browser-presentation.ts)只接受当前已核实 Store／Session 的活动 Job，通知用于刷新标签清单。任务首次取得可显示的网页后，[会话投影](../../../packages/ui/src/desktop/conversation/use-conversation-projection.tsx)在首次调用处显示一张独立卡片。连续思考之间如果只有更新卡片的浏览器调用，卡片下方使用同一条可收展的思维链。工具组、图片组与需处理的失败信息保留各自的位置。切回已缓存的会话时先显示原预览，待当前选择确认后再恢复点击和读取。点卡片可恢复同轮移到后台的页面。所有原页关闭后，卡片随同轮工具记录保留，只能查看。重启后，[会话映射](../src/native-transcript.ts)从已结束的本轮浏览器执行记录恢复卡片，不依赖原窗口的缓存。卡片绑定、可交互阶段与验证范围见[后台网页与会话卡片](browser.md#后台网页与会话卡片)。首次导航期间选中的网页仍等文档就绪和原生首帧。切换标签、离开会话或收起侧栏沿当前布局撤销流程。

旧独立面板的[注释面板](../src/agent-browser-panel.tsx)在自身确认可见后，才使用工具栏共享的当前浏览器状态请求首次冻结。这样可在工具栏已经读到新鲜状态、注释面板稍后进入可见区时完成原请求。历史注释仍需重新选取画面才能在冷开后发送。

macOS 和 Linux 的桌面开发制品从锁定的依赖复制原生 Browser 程序到每次构建的私有 Service 目录，并赋予独立副本执行权限。Service 在接纳 Browser 能力前校验程序可执行。已打包的 Native 程序继续由发行构建准备。

2026-10-27，macOS27.0.1／arm64、Electron44.3.0、Chrome156.0.8078.48：独立可见Electron制品使用实际NativeDesktop／preload／IPC／NativeCaller和真实Service／SQLite，renderer保持sandbox=true、contextIsolation=true、nodeIntegration=false。UI私有数据使用测试夹具的Node SQLite内存端口，运行／模型／浏览器结果保存在真实Core；不是正式安装版或普通用户Profile验收。客户端实际目录核所选route enabled／configured，API model=`gpt-6-luna`；沿现有只读本机连接使用原授权。

客户端输入本地页面自然语言任务后，第一成功轮由模型自主执行10个浏览器Tool；最终窗口轮10次真实模型请求、9个浏览器Tool全部成功，实际填写 `Kite Luna real value`、点击一次后显示 `Clicked once`，下滚500再回顶并给出最终回复。A在真实慢导航期间切B，保持B至原Run完成；回A后明确重开只读观察面板，核同一browserId及generation、仅一个Browser Job和一次目标导航，没有重发。实际窗口再核接管、选择元素、备注连同原有草稿保留且未发送、交还及显式关闭；四个人工Action成功，原Job取消且报告完整树清理，Service正常关闭后私有会话目录为空。等待原命令核实的短暂pending提示沿原查询路径处理，不重复提交；最后截图包含关闭后的中间显示，最终Core回执另行核对。截图仅留本机内部检查。

此前真实模型曾把未知generation猜为数字，并对改参数后的读取复用key；安全校验分别拒绝为stale target和intent conflict。仅补清Tool参数说明：首次snapshot省略未知generation，不猜值；不同读取／改变参数用独立意图key，未知网站操作仍不得换key重试。Tool／协议版本与执行校验未变。早期夹具的Bun SQLite／模块格式、缺Artifact store、目录显示名筛选及旧测试标记问题均保留失败记录，未计为真实模型通过。原资产启动及共享MCP间歇失败边界归[Browser owner](../../../packages/agent/src/tools/browser/README.md)。

以上真实窗口／模型结果发生在后续Darwin owner控制校验加严和共享broker内层EOF修正之前。截至v1审查包时新启动被自动审批拒绝；随后用户明确允许的单实例最终native闭环通过，当时尚未重新运行真实窗口／模型A-B路径，后续05:53轮另记如下。原未知实例与目录继续保留，不能由此前窗口成功授予最终控制实现完整资格。父死亡测试仅核一次父链快照中的已观察成员，不是独立全coalition终态枚举。

2026-10-27 05:53 UTC另按后续明确授权，以同一v1源码和重新构建guardian进行一个新受限真实Native窗口／gpt-6-luna后台轮。A慢导航在途时05:53:33.830选B，并在61次aria-current采样中一直保持B，至Run于05:53:49.907 completed、05:53:50.031在B观察确认。切换后模型新发fill、click、down/up scroll和最终snapshot共5个Tool，全成功；服务端独立记录填写值、一次点击、scrollY500→0，页面初始及慢导航各一次，一个Browser Job／owner，无后台取消或重启。最终回复含KITE_FINAL_BACKGROUND_DONE。

同轮切换前一次snapshot使用browser_id及generation=??，被invalid_tool_arguments在派发前拒绝，模型正确修正后读取成功。driver把“全轮每个Tool都成功”作为总断言，因该已知失败退出1，未执行回A辅助画面或UI结束按钮；不将整脚本称为通过。只读独立校验确认用户要求的后台新动作／真实页面效果／任务完成主条件。随后Service正常关闭沿准确原Job取得cancel stopped、terminal supervision=ended及dispose；冷Job回执确认owned process-tree cleanup，17个采样身份absent、准确label113、目录为空，旧unknown未动。没有为补辅助步骤重开或重发模型。

这是独立于上节手动网页标签的受管浏览器观察面板，不接管 WebContentsView，也不添加另一套 Agent Loop。产品操作见[桌面手册](../../../docs/handbook/clients/desktop/README.md#agent-浏览器)，能力装配与真实资源分别由 [Service](../../service/README.md#受管-browser-默认装配)和 [Agent Browser](../../../packages/agent/src/tools/browser/README.md)负责。当前 Linux PID namespace 与 macOS launchd coalition 监督适配已实现；macOS本轮真实Host／Runtime范围见[Browser owner](../../../packages/agent/src/tools/browser/README.md)，Linux真实Chrome与正式安装制品仍未取得资格，Windows明确不可用。

旧观察面板的以下记录只说明兼容组件及当时的验收范围。当前普通主会话不提供单独的「Agent 浏览器」按钮，也不根据 Job 自动展开面板。

[Observer](../src/agent-browser-observer.ts)沿原 Main Extension 读取身份调用 `browser.view`，只持一份最新帧；隐藏、设置覆盖、不可见或卸载时释放观察句柄并撤销旧操作资格。[View decoder](../src/agent-browser-view.ts)核 envelope、generation／seq、帧和选取引用；页面内容不能提供新的读取或执行权。人工 handoff／resume／input／select／close 仍走原 Action 和持久 Command，未知只查原 commandId；原提交跨面板重开继续查询，不重发输入。主进程和公开 HTTP 协议未增加浏览器专用旁路。

[Panel](../src/agent-browser-panel.tsx)通过 `SessionPage.workspaceTab` 进入现有 `SessionTabs` model／标签条，与普通网页、变更和子会话共用右侧标签栏。同一次提交中的 workspace 和 child 请求均合并到最新标签状态。首次请求将原可拖动分栏调到62%内容宽度；会话右侧停靠区统一最小宽度320px，含Agent标签时仍可调至85%上限；中心区无法同时容纳正文与停靠区时暂撤下视口，并保留当前标签以便恢复。切tab、收起保留组件、注释历史帧及尚未加入卡片的备注，只把 `visible=false` 传给Observer；More浮层同步关闭，网页Job生命周期不归Tabs。指向模式的document Escape监听仅在可见时注册，处理时再核当前visible，后台tab不消费前台键盘；返回后可继续备注，可见时Esc仍退出并丢弃尚未加入的备注。明确打开请求按scope／requestId去重并选中现有标签；新准确Job可重新呈现，关闭后同一Job不反复打开。换会话沿原scope清标签，关闭Agent标签只结束观察，不派发browser.close。

一行42px工具条只显示指向、按状态接管／交还、地址与More。窄栏收起按钮文字，保持可访问名称和title，不把地址挤到下一排；结束浏览器、人工元素选择／填写／点击和滚动归More，沿原Action权限与当前身份验证。状态／必要错误保留，常态不另占标题／说明行；画面保持原比例，备注与历史提示浮在图内。

2026-10-27，本轮同一macOS隔离静态Native窗口核对：实际同一标签栏、42px单行工具／地址、拖动后宽度保留、切tab关闭More但保留画面组件、注释卡与A/B草稿、820px窄栏不换行及按实际图片命中。24项逐文件DOM测试／356断言（含隐藏tab Esc负例修复复验）、UI／Desktop类型和生产Vite夹具构建通过；这是受控Main bridge／静态像素验证；Esc修正后复用未变布局的原截图，新增键盘行为只由DOM回归核实，没有新增窗口、真实Chrome owner或模型请求，不扩大此前Runtime／后台模型完成资格。

地址栏沿已有 `browser.input` navigate／Main Extension／原Command通道，不增加公共能力。仅新鲜human代次可提交，不隐式handoff；HTTP／HTTPS且无内嵌账户的URL在面板与原后端各校验一次。编辑期间不被新网址覆盖，Esc取消、IME确认不导航；同一Observer的同步in-flight／pending锁去重，unknown仍查原申请。输入绑定scope／browserId／generation，冻结注释时不接受导航；页面变化后仍由最新View呈现结果／失败。

[Panel](../src/agent-browser-panel.tsx)的“指向元素”在已验证且成功解码的画面上冻结一帧，按实际图片矩形换算坐标；重叠区域选择面积最小的既有 annotation。hover／选取只画一个蓝框，不派发 Action、不暂停或接管 Agent，Esc 或退出指向回到最新画面；导航、滚动和缩放不会把冻结引用改绑到新帧。画面更新时明确显示历史状态，换 Session／scope 清掉 picker。只能命中当前 backend 提供的 annotations，不能任意拾取 DOM／div。agent-browser 0.45.1 的编号已烘焙进 JPEG，CSS 不能隐藏；面板不再重复叠加常驻编号。“暂停并接管”后的页面元素选择仍用原 browser.select，实际点击、填写、滚动和导航只走明确按钮及原身份校验，不能把注释引用当作当前操作许可。普通填写值进入耐久会话记录，面板不支持密码、验证码或其他凭据。

[注释 owner](../src/browser-annotation-drafts.ts)按 Store／Session 保存冻结来源、元素与用户说明；[卡片](../src/browser-annotation-cards.tsx)在 Composer 的 context 插槽中显示数量、原帧缩略图、元素标签和说明，支持编辑／删除，编辑器仍仅显示原 prompt。每 Session 最多4条、窗口最多16条，每份 JPEG最多96 KiB；同帧像素首次准备后由原 NativeInputImages 的 begin／append／finish／publish 保管，编辑说明只更新版本，不重传或重哈希像素。普通图片排在前面，注释截图按卡片顺序随后，总数仍最多10张。删除、确认消费和窗口收束释放原 prepared image；没有伪造磁盘路径或 file attachment。私有草稿只存 metadata，不含 Base64、临时 prepared ID 或无限截图历史。500ms静默后串行 CAS 只保存小元数据；保存结果未知不盲重写。冷重开恢复文字卡片但标“快照未恢复”，不能发送，需删除后重新选取；同窗口换会话保留原像素。

[共享纯合成函数](../src/browser-annotation-content.ts)冻结实际出站 content：完整 prompt、注释全文、来源、历史语义和图片序号／hash，像素沿原 images 进入同一消息。普通 files 只自动附引用，不能代替首请求的注释文字。Native 私有草稿使用 JSON 字符串保存纯文本，带注释、引用或文件的草稿使用闭合对象，不新增 Core 表或公开协议字段；旧换行／hash语义保留。Main 的 [CallerJournal](../electron/caller-journal.ts)从保存结构重算 proof并校验图片顺序、hash、mediaType／size，[PrivateData](../electron/private-data.ts)在原受理事务按相同投影消费。notes-only也可提交；失败保留，unknown按原commandId核实且不重复发送，受理只清准确注释版本，新 prompt／新卡片不被旧回执清掉。草稿文本与图片的信任边界见[输入区 owner](input-and-startup.md#markdown-与附件输入)。Tool、Extension和HTTP协议版本未变。

普通纯文本排队输入的 Desktop 私有提交回执可附带已提交清空版本。它仅来自同一命令的本地草稿消费事务；Renderer 只更新同一草稿对象、选中会话和 generation 下未再编辑的空输入，避免对已清空版本发起多余的保存。没有该证明、视图切换或存在更新的编辑时沿用原 CAS；真实保存失败仍保留草稿及提示。

冷启动后，若 Main 消费了 Renderer 刚读到的原草稿版本，下一次保存冲突时会读取同一草稿。只有确认该版本被原命令准确消费、当前为空且修订只前进一次，才以新修订保存本窗口的新内容。 采纳该清空凭据时同步更新已保存的内容基线；后续改回与原文相同的内容，仍认作新草稿并保存。

[Observer 回归](../test/agent-browser-observer.test.ts)、[View 回归](../test/agent-browser-view.test.ts)和[呈现回归](../test/agent-browser-presentation.test.ts)核读身份、未知结果、换代、引用与任务发现；[面板 DOM](../test/isolated/agent-browser-dom.test.tsx)、[自动呈现 DOM](../test/isolated/agent-browser-native-dom.test.tsx)和[实际 Native 页面](../test/isolated/native-read-ownership-dom.test.tsx)核冻结选择、Agent不中断、原正文、卡片、跨会话、失败／unknown和notes-only发送；[注释 owner](../test/isolated/browser-annotation-drafts.test.ts)核数量／字节限制、冷恢复与消费版本，[ModelInput／Provider](../test/isolated/browser-annotation-input.test.ts)核首请求文字＋原像素及运行中 steer，无预先 read_file。[Node 私有文件](../test/isolated/private-data.test.ts)沿真实SQLite核metadata冷恢复、CAS、notes-only、unknown保留与旧回执保护新编辑。UI验证使用静态帧／本地模拟Provider和独立Electron，不授予新浏览器、真实模型或安装制品资格；上文最终v1真实后台轮是本次UI修改前的独立检查点。

2026-10-27在上述macOS隔离工作树（基准982db30e加本轮未提交UI diff）实跑：16个相关文件按独立进程合计94项／897个Bun断言通过，真实Node私有SQLite／原Caller恢复另7项／162断言通过；Desktop与UI类型、定向Biome、API／边界／测试归属、文档检查通过。同进程直接组合16文件曾88通过／5失败，保留日志，不将该组合称绿。新增ModelInput／SDK测试由本地模拟transport记录实际请求格式，首请求与运行中steer均包含原文、完整说明和原JPEG，无read_file；不代表再次调用真实Luna。隔离Electron44.3.0加载真实Native renderer／样式及原preload，Main为静态无凭据测试端口；逐步核hover、选取、就地备注、卡片编辑、切B隔离、回A保留、820px卡片布局无横向溢出、深浅主题与删除。像素仅留本机；初次夹具executable未找到、会话读取前过早断言及构建原keyframes warning均保留。本轮没有新Browser owner／模型请求，旧unknown和先前v1资格边界不变。

Cookie导入仍未实现，也没有假可用菜单。本轮未读取、解密或复制任何浏览器Cookie、密码或Profile。后续需先明确来源、站点范围和目标浏览器，单次明确授权后仅把选中Cookie交给准确owner，原值不进模型、提示词或日志；手动网页标签与Agent浏览器不能互相默认继承。单独方案见[Cookie导入提案](../../../.agents/notes/proposed/feature/2026-10-27-browser-cookie-import.md)。

## 轮次交付

已交付附件和本轮代码变更分别在原轮次显示，不增加验收状态。Shell 结果继续留在原执行记录；浏览器的交接和继续入口留在原浏览器卡片，回看历史不重放工具。模型正文提到的文件名不会生成交付卡。历史代码变更仍打开该轮经过核验的快照，不跳转到当前工作树的同名文件。

## 本轮文件变更

[Native 主进程](../electron/file-changes.ts)在已核实的文件观察内按原用户轮次和路径汇总，按消息序号核对相邻写入的 hash、字节数和文件身份。历史分叉沿封存的原会话和原 Run 隔离。批量编辑只计有实际文件回执的操作。工作区外文件缺少检查点时不能推算前像。未确认的写入、独立子会话、Shell 与 Git 工作区状态都不能补造该轮结果。

[净差异](../electron/turn-diff.ts)用原执行的检查点前像与最后交付的快照，沿原 Store、作用域和摘要读取。首次新建按不存在处理。任一端超过 1 MiB、超过 40000 个换行或 jsdiff 超过 60 ms／12000 编辑距离预算时不提供总行数。统一差异保留三行上下文。[桌面汇总](../src/native-turn-diff.tsx)按会话选择和最近已结束轮次区分手动展开状态，切回会话或新轮结束时收起，切回缓存会话时保留原轮次的文件数和增删行数。重新核对期间汇总按钮不可操作，按新的文件句柄读取差异，原回执集合变化或核对失败时撤下原统计。同一选择和历史版本内，待核实的文件记录只阻止所属轮次展示未确认的汇总。在轮次接近可见区时，每轮最多并发读取三个文件，按原顺序展示已返回的差异，全部返回后再显示统计。回复底部的文件数与时间使用相同的字号和常态文字颜色。汇总和文件行在已确认新增、删除行数均为零时显示 `+0`，仅有删除时只显示删除行数。重试只读取失败项。每个文件预览最多 12 行、64 KiB、单行 2048 个 UTF-16 单元。截断后若只剩上下文则提示无法预览。快照不可用时仍可点击已核实的文件名，通过[停靠栏](../../../packages/ui/src/desktop/session-page/use-session-layout.tsx)打开原[工作区变更](../src/native-workspace-changes.tsx)。当前 Git 比较列表就绪后按完整路径定位并展开匹配项，沿用原 Git 详情读取。没有匹配时仅打开面板。展开文件列表时，各文件的差异预览默认收起。文件名前的箭头只切换对应预览。未核实的版本不计作零行。

[主进程回归](../test/native-file-changes.test.ts)覆盖多处编辑、接续、改回原样与版本断裂。[恢复消费者](../test/native-restored-file-changes-node.fixture.ts)核对冷启动和分叉的历史净差异。执行 `bun apps/desktop/test/file-diff-browser-runner.fixture.ts --turn-only` 验证结束、重试、展开、折叠、文件名定位与切换、关闭变更和输入保留。

## 原文件变更面板与编辑器

常规设置的[文件打开位置选择器](../src/native-file-application-settings.tsx)通过 Native 设置浮层读取有界的应用信息。Main 的 [应用发现](../electron/desktop-application-discovery.ts)使用 macOS 的系统应用查询及标准应用目录中的源码编辑声明，Windows 使用 Shell 为源码及项目配置类型推荐的关联。候选以应用身份去重，macOS 从应用包图标资源生成缩略图，Windows 使用系统图标。缺失图标时由菜单提供通用图标。在同一窗口和连接代次内重新进入常规设置时沿用已读取的应用列表，后台更新。首次读取完成前不显示临时选项。菜单打开期间保留可见候选和焦点，下次展开时采用更新的候选。 [产品行为](../../../docs/handbook/clients/desktop/README.md#默认文件打开位置)

[Native 文件打开](../electron/desktop-file-applications.ts)由 Caller 所属的进程管理器运行平台助手。设置只收发应用 ID、名称和有界 PNG。Main 依据本机发现结果解析应用，启动前再次检查应用身份、原文件范围和发送窗口。系统默认应用沿用预览的文件类型限制。按指定应用打开文件、文件管理器定位及终端目录交接使用各自的系统入口。 [设置 DOM 回归](../test/isolated/native-original-entries-dom.test.tsx) · [文件打开回归](../test/native-file-changes.test.ts) · [候选范围取舍](../../../.agents/notes/implemented/feature/2026-12-10-desktop-file-application-discovery.md)

2026-12-10，macOS arm64 和 Electron 44.3.0 的隔离窗口核对了真实候选、系统图标、当前选项的勾、键盘导航、Esc 后的焦点、切换选择以及关闭再打开设置。首次 19 项的菜单中，长列表可在菜单内滚动。收窄后的本机列表为 7 项，6 个应用各显示独立图标。隔离 macOS 应用通过同一打开入口实际收到包含空格和中文的文件路径。Windows 的发现和启动路径尚缺实机验证。

「比较基准」的分支子菜单由 [WorkspaceComparisonMenu](../src/native-workspace-changes.tsx) 提供。分支列表复用[选择弹层内侧滚动区](../../../packages/ui/src/desktop/selection-popup.css)，菜单的宽高同时受窗口可用空间约束。

[变更面板](../src/native-workspace-change-panels.tsx)独立打开时默认按可用宽度的 62% 准备宽度，最多 960px。手动拖动最多可达 85%，重新打开保留手动宽度。宽栏的主列表与目录树并排，窄栏上下排列。目录树保留最多 2048 个目录节点和 24 层目录。超出预算时以剩余相对路径展示已准入文件并提示，读取仍使用原观察 ID。

[主列表](../src/native-workspace-change-list.tsx)按仓库相对路径区分文件，默认全部折叠。文件行统一绘制悬停底色，文件名和左侧箭头共用开合按钮，右侧独立按钮负责在树中定位和复制路径或文件名。定位会展开所需的父目录。树、搜索和轮次文件入口在主列表定位并展开目标，重复定位不反转开合状态。差异按实际高度撑开，由主列表统一纵向滚动。点击底部文件时，正文空间不足则复用定位逻辑。长列表通过 TanStack Virtual 按实测行高渲染视口附近的文件并保留焦点行。列表按已核实的文件 ID 保存上下文展开位置，移出视口或正文缓存淘汰后仍可恢复。文件被收起、ID 失效或布局切换时清除相应状态。重开时按视口首个文件路径和行内偏移恢复位置，末项预览量出实际高度后再校正滚动。刷新时按路径保留展开状态，比较范围、执行根或仓库切换后不沿用原范围的展开项。

[差异读取](../src/native-workspace-change-detail.tsx)仅由挂载中的展开项发起。同一列表串行派发正文请求，沿用 Git Worker 每侧一次只读一个文件的约束。折叠或卸载会撤下待派发项并释放在途读取，迟到回复不能覆盖当前内容。复用展示缓存最多保留最近 12 份有界结果，按路径、文件 ID 和观察 ID 校验。只有同次观察或服务端明确确认未变的文件才能免去重读。详见[取舍](../../../.agents/notes/implemented/architecture/2026-12-27-workspace-change-list.md)。

共享差异组件以双栏或统一视图呈现实际保留内容和原行号。工作区双栏直接标出两侧版本，按分支比较时「基准版本」的悬停标题标明共同基点。已保留上下文可以折叠，后端省略内容不可展开；主列表取 Git 行数统计，不能从截断的预览反推完整数字。语法色使用有限同步词法标记，不加载语法库或网络资源；具体字节、行、单行与token上限归[UI owner](../../../packages/ui/README.md#文件差异的按需与有界显示)。详情切换不从当前文件重建历史，不改文件工具、审批、Git写入或编辑器授权。

[ToolActivity](../../../packages/ui/src/desktop/ToolActivity.tsx) 在会话内为每条写入和编辑回执提供原工具行。文件目标元数据仍按原消息和执行身份分批核对，成功后的目标链接沿 Main 已准入的路径打开当前文件。该行不发起历史差异读取。右侧变更与交付文件使用各自的读取入口。

原文件差异与交付快照分别由 Main 读取。明确读取 `view:diff` 返回原差异，`view:snapshot` 读取单独保存的历史全文。旧调用未传 view 时沿用原读取顺序。完整历史快照超过 1 MiB 时保留不可展示原因。

Main 保留已验证文件回执的原预览与行数信息。变更阅读使用保存内容；会话文件链接的可用性取当前回执授权。

同一文件原子编辑批次的每个成功成员按各自的结构化回执显示「已编辑」及原目标。[回执展示回归](../test/isolated/native-tool-messages-dom.test.tsx)覆盖成功成员、失败、拒绝和未知结果。

2026-11-16，macOS arm64／Bun1.4.4：在远端 `d3fb53db4` 上验证本次文件工具展示改动。[隔离 Electron 夹具](../test/file-ui-electron-runner.fixture.ts)使用生产组件与编译 CSS、模拟 Bridge，在实际 BrowserWindow 中逐步检查 write/edit 的运行、完成、失败、懒读、复制、文件打开回调、双向滚动、折叠缓存、不可读预览与重试、窄窗口，另核对短内容的最终配色。原浏览器夹具的读取取消、缓存、历史版本和工作区切换回归通过，真实文件预览集成6项通过；这不是完整安装版或真实模型端到端验收。Native receipt DOM 中三项缓存图标和两项历史汇总文案失败在独立干净 `d3fb53db4` 基线复现，本次保留这些原断言，未将其计为通过。本机原始证据已缺失。

Windows Chrome 157 的[隔离浏览器夹具](../test/file-diff-browser-runner.fixture.ts)用生产组件验证了 21 个检查点。展开前已有 `+396 -1`，差异到达后高度由 0 增至约 384 px。验证还覆盖单栏原行号、复制原预览、收起后复用、失败重试和右栏双栏／统一切换。真实编辑器进程和原用户会话未在本次夹具中打开。

Windows 本机使用生产组件和受控读取验证：Electron 44.3.0 的短思考及超过 32 Ki 个 UTF-16 单元的长思考均从零高度展开，同一版本重开没有新增读取，启用减少动态效果后直接显示最终高度。已保存 Shell 展开同样没有新增读取。Chrome 157 的[文件差异浏览器夹具](../test/file-diff-browser-runner.fixture.ts)观察到首个差异画面从零展开到约 412 px，并验证收起期间丢弃迟到结果、连续三次重开复用、失败提示与原位重试。差异与右栏回归的 22 个检查点均通过。以上使用独立组件夹具和测试记录。

右侧“变更”由[NativeWorkspaceChanges](../src/native-workspace-changes.tsx)和[Git Worker reader](../electron/workspace-changes.ts)独立负责整个仓库当前工作区相对HEAD的状态，不再把历史工具操作列表当作仓库总变更，也不将用户或Shell修改归因Agent。Main从 Service 核实的当前会话执行根沿实际Git根取得路径；`git_worktree.use`／`exit` 改变读取位置而不改变会话的 Workspace 归属，失败不回退来源仓库。renderer传作用域和观察ID，不传任意路径。暂存区和工作区状态独立保留，HEAD到最终工作区差异抵消仍列出状态；无HEAD时按空树处理新增。仓库根覆盖受保护目录、根或父目录漂移、不支持的链接／子模块／冲突明确拒绝或省略。状态和差异命令使用Main私有临时Git目录、固定配置和HEAD、最多16 MiB的索引副本，并只读引用原对象库；不载入原仓库的可执行过滤器配置，禁用外部diff/textconv、hooks、fsmonitor与自动网络取回，源仓库无Git写入，每条命令10秒期限。Git 返回的仓库根先转换为本机路径格式，再核对原目录和物理路径。原clean/process过滤器（含用户配置）、非空info／全局attributes、分离索引或过大索引明确不支持。Git for Windows 仅有系统级 LFS clean/process 注册时，在私有 Git 环境按属性核对实际文件。列表核对索引和未忽略的未跟踪路径，正文核对选中路径及重命名原路径，匹配 LFS 的读取明确拒绝。其他过滤器限制仍适用，不把未能读取当作干净仓库；worktree的.gitattributes继续作为数据使用，info／全局忽略规则只作有界副本。子模块内部不递归读取。未提交变更继续使用 HEAD。全部变更的基线由 Main 根据已枚举的本地或远程跟踪分支求共同基点，目标为暂存区与磁盘合并后的当前工作区。单次提交由当前 HEAD 的已加载历史选取，只在私有读取环境比较固定对象。合并提交取第一父提交，首个提交取空树。会话摘要与变更面板共享所选比较范围及已核实的完整文件数。提交历史每次追加 100 项，最多 1000 项且仍受字节上限约束。临时目录随观察释放并等待所属子进程关闭后清理。单次 Git 变更元数据读取最多 512 KiB，列表桥最多交付 16000 个已核对路径，renderer 在 4 MiB 元数据预算内保留文件条目及逐文件统计。只有获交付的文件取得差异预览资格。单文件工作区和HEAD对象各先核1 MiB上限，按需差异最多64 KiB，二进制与截断明确说明。可见标签的列表 lease 负责文件系统失效通知；工作区、linked worktree 的 index／HEAD 及共享 refs 分别观察，通知只含原作用域与读取ID。macOS／Windows优先递归事件；Linux为避免递归展开依赖树采用浅层通知与10秒后备核对，监听失败同样降为后备，不在隐藏窗口或关闭标签中保活。Main以500ms静默窗口／1秒最大等待合并事件，过滤对象库／日志噪声；一般忽略目录未按Git规则过滤。Renderer自动刷新最多1Hz，慢读取按耗时进一步降频至最多10秒冷却，一次在途最多一个后继。连续写入不反复取消正在读取的列表，窗口聚焦、可见性恢复和重开标签都会核对仓库。同范围的后台刷新保留已验证正文、目录折叠、布局和滚动，接收新观察后重新核对挂载中的展开文件。真实失败明确显示旧结果尚未更新，暂时失败最多进行 3 次退避重试，核对成功后移除提示。此时选择没有已核实正文的文件会提示重新打开变更面板。变更页在 Main 的列表回复声明支持后才附带缓存列表或正文的观察 ID。开发环境中，热更新的 renderer 可继续向尚未重启的旧 Main 发起基本列表和正文请求。切换／关闭／隐藏释放所属进程与监听，过期事件和响应不能回填新scope。暂存删除但磁盘仍有同路径未跟踪文件时合并为一个路径，保留两种状态；仅在Main私有索引副本恢复HEAD成员后计算当前字节，源索引不修改。相关设计取舍见[可见工作区同步](../../../.agents/notes/implemented/architecture/2026-11-09-visible-workspace-diff-refresh.md)。

右侧「环境」展示最近一次已核实的工作树活动。关联工作树必须与原 Shell 或文件操作记录里的检出身份一致；同路径重建、移除或缺少身份时退回会话默认目录，打开目录与查看变更一起退回。正常提交或切换分支不会清除同一检出的显示。此显示不改变会话执行目录或权限。

变更页左上菜单的「全部变更」使用当前比较基准。「比较基准」单独列出可用分支，选中后打开该分支的比较。当前页记住最近一次比较的分支，单次提交从提交历史列表选取。右上用图标切换双栏或单栏，并通过公共 Popover 打开文件搜索。搜索弹层使用公共 Command 列表，按已读取文件的名称或路径即时筛选，显示文件图标、目录和 Git 状态。选中结果沿用文件树的选择路径读取差异，搜索过程保留当前文件树和差异。主列表、文件树和提交历史独立滚动。提交历史按视口虚拟渲染，接近底部时合并在途请求并自动追加更早记录。连续监听的同范围追加沿已验证的提交游标读取下一批。窄栏按主列表、文件树、提交历史的顺序上下排列。变更页复用桌面公共分隔线，按变更页容器宽度切换差异与导航的调整方向，并分别保留两个方向的面板比例。变更文件和提交历史的标题栏显示数量，并可分别折叠。两区展开时可调整高度，折叠动画沿用桌面分栏过渡并遵循系统的减少动态效果设置。折叠期间保留分栏比例和列表节点，实际滚动的文件树和提交记录列表使用共享的 scroll-fade。窄栏中两区都收起时，差异区使用腾出的高度。主列表每行显示文件名和目录，图标复用文件树的类型映射，悬停提示显示仓库相对路径。重命名条目在悬停提示中附原路径。筛选框、按钮、布局按钮组与状态标记复用桌面现有的 shadcn 组件。去掉 Git patch 的原始文件头与区块头，后续区块用分隔线标识。双栏长行在各自栏内换行。统一视图从差异正文开始，使用一列行号，选中文件行用底色标记。文件树使用[公共 File Tree](../../../packages/ui/src/desktop/components/ui/file-tree.tsx)，目录通过 Collapsible 管理展开和目录组，文件行通过 Button 触发选择，文件与目录使用共享 UI 的 Material Icon Theme 映射。开发 renderer 通过 Vite 静态资源目录提供独立 SVG，普通 renderer 把 SVG 与 MIT 许可证打包到页面同级的 `file-tree-icons/`，图标仅从本地渲染资源加载。右侧将暂存区和工作区状态按顺序展示，未跟踪使用 U，移除后同路径新建的未跟踪文件显示 D, U。所有已读取的文件在一棵可滚动的树中展示，保留目录层级。筛选覆盖整个已读取列表，键盘 Home／End 到达树的首尾。[共享差异组件](../../../packages/ui/src/desktop/FileChanges.tsx)保留原区块行号与折叠语义，[浏览器交互验证](../test/file-diff-browser-runner.fixture.ts)覆盖工作区列表、顶部图标切换布局、搜索结果的键盘与鼠标选择、分隔线拖动与键盘调整、刷新恢复。

会话摘要的「变更」行默认消费项目后台观察中的未提交文件数和文本增删总行数。变更面板所选范围由同一会话视图的共享观察持有。摘要在比较结果确认后读取同一份有界列表和总行数，返回最近访问的会话时，使用按连接、Store、项目和会话隔离的有界展示缓存，执行根 URI 与版本一致时恢复原比较范围、摘要、文件树、选中文件、展开项和滚动状态。缓存保留文件树模型，大列表只绘制可见行及导航所需的少量行。关闭期间释放列表和明细 lease。返回会话时已打开的变更面板先呈现只读缓存，当前会话的执行目录核实后才恢复读取。Worker 可在连续监听下复用最近一次比较与私有快照，重开时只回传校验回执。变化能定位到路径时，核对列表元数据并只重算受影响文件的增删行数，沿用其余已核实结果。无法确认路径、执行根变更或监听降级时重新核对。Main 在 Git 元数据预算内核对全部路径，先返回完整文件数和有界文件列表，再通过同一观察 ID 补充可见文件的行数和整个比较范围的总行数。显示上限只影响列表和逐文件响应。Git 元数据截断时省略无法核实的总数。同一比较范围复查时，renderer 保留最后核实的列表和数字，直到新统计与新列表一起发布。更换范围、会话、仓库或执行根会废弃旧读取，延迟结果只合并到匹配的当前列表。切换会话时取消旧面板读取和旧目录正在运行的摘要行数统计，待目标会话核实执行目录后再决定是否补读。现有项目文件监听可在会话选择期间短暂交接。如果目标会话确认使用同一目录且监听期间没有发现变更，沿用已核实的目录摘要。目录发生变化或监听交接超时后重新核对。文件观察、执行根变化和窗口重新可见触发 Git 核对。一次核对正在处理时合并真实的文件失效通知，窗口聚焦不额外排队。Main 并行读取独立的 Git 配置和元数据，保留原仓库、过滤器和路径检查。Main 使用 Git `--numstat -z` 读取已核实范围，检测重命名，不重复计入相互抵消的暂存和未暂存修改。同次行数读取复用已核实的父目录路径，工作区文件分别检查，每批最多 128 个。较大的比较按文件数和平台参数预算切分独立路径，由 Main 按可用核心数调度，最多同时运行 6 个 Git 统计子进程。空闲进程立即接下一批。关联的重命名路径一同核对，取消读取后停止分派并等待已启动的进程退出，再清理私有索引。未跟踪路径经核对后通过临时索引参与比较，新增对象只进入私有目录。二进制条目保留文件变更状态。文件树用 TanStack Virtual 计算大目录的固定行高视口范围，保留挂载行及其父组和当前焦点行。键盘可跨视口；同一列表刷新时按路径保持滚动锚点。搜索查询涵盖全部已接收路径，弹层最多渲染前 200 个匹配项。差异预览上限独立于该统计。行为由[真实 Git 回归](../test/workspace-changes.test.ts)、[执行根回归](../test/isolated/workspace-changes-execution-root.test.ts)和[变更浏览器回归](../test/file-diff-browser-runner.fixture.ts)核对。

首发工作树关联来自配套 Service 的私有会话读取。Main 看到同一 Store、项目和会话的首发创建已受理后才启用关联读取，并按选择代次收取经核实的会话工作树与来源工作树。摘要为两侧各显示一行。行点击只选择对应侧并复用原变更面板，重复点击当前行时保留列表和详情。Git Worker 为两侧各自发放列表与文件详情的读取 ID。仅显示摘要时，默认未提交范围省去提交历史读取。两侧同时展示未提交范围时，用各侧已读取的仓库相对路径标记共同修改的文件。[面板](../src/native-workspace-changes.tsx) · [读取隔离](../electron/git-worker.ts)

目录缺失、物理身份或 Git 登记变化时，相关一侧作废旧文件 ID、缓存差异与统计，界面在原位置显示状态并提供重试。Git Worker 在返回差异及行数前再次核对目录、`HEAD` 和已选择的比较引用。会话侧和来源侧分别刷新，当前执行根或会话切换时释放旧观察。普通会话、未完成首发和缺少原始绑定记录的会话继续使用原有单目录读取。[执行根回归](../test/isolated/workspace-changes-execution-root.test.ts) · [界面回归](../test/isolated/native-workspace-changes-dom.test.tsx)

2026-12-11 在 macOS arm64 和 Electron 44.3.0 上用 `45926fd52` 加本次改动运行[首发工作树实窗夹具](../test/native-startup-worktree-electron-runner.fixture.ts)的 `--related-changes` 场景。用真实 Git 和配套 Service 核对任务运行中切换会话、从摘要打开两侧差异、重按时保留同一个差异节点、跨侧切换复用面板、比较分支删除后返回未提交范围，以及工作树移走、恢复和正式移除时各侧的状态。同一仓库的普通会话在切入、有变更和变更清空后都使用普通分支行，持续观察切换过程未发现工作树标签。模型响应由本地夹具提供。

主列表显示与列表总数同一比较的 `+新增` 和 `−删除`，目录树保留 Git 状态。只有新增或删除时省略另一项。重命名的一行合并原路径和现路径的数字，未修改的移动显示 `+0`。当 Git 的行数查询与文件列表对相同内容的路径配对不同，Main 按列表中的重命名关系对受影响路径重新统计。二进制文件仍显示 Git 状态。无法核实单个文件时，保留其他已核实文件的数字。列表截断时仅在可核实的文件行显示数字。

2026-12-01，Windows／Bun 1.4.4 的真实 Git 回归核对同一比较新增 1,836,349 行、删除 433,759 行，原文件详情返回超限。执行根回归核对未打开右侧文件列表时的摘要总数、历史提交比较和工作树切换。Chrome 158 的隔离生产界面通过 34 个检查点，核对未提交变更、分支、提交之间切换时的数字归属、迟到响应、宽窄布局、折叠恢复，以及摘要与右侧列表同时打开时的总数位置。

2026-11-27，Windows x64／Chromium 158.0.8127.38，以生产模式构建的桌面 renderer 和受控读取夹具完成 21 个交互检查点。核对深浅色、宽窄面板、长行换行和表头对齐、切换文件与布局、上下文折叠、刷新失败保留原差异和恢复，以及迟到读取与会话切换。夹具覆盖 renderer 及其观察请求，无模型调用。

公共 File Tree 接入后，在同一 Windows Chromium 夹具复验目录 Enter／Space 开合、目录组与可见文件关联、深浅色宽窄布局、筛选切换及读取失败恢复。文件树模型与桌面 DOM 共 24 项通过。

同一 Windows Chromium 夹具通过 21 个交互阶段，覆盖文件类型图标、两侧 Git 状态、统一视图单列行号、文件选中与键盘焦点、失焦后返回触发核对，以及读取失败时保留上次结果和重开恢复。文件树、变更页与差异组件共 48 项定向回归通过。完整图标接入后，同一 Windows 夹具复验专用文件名、复合后缀、目录展开、Git 状态和深浅主题切换，浏览器实际解码 SVG；开发服务和普通 Native 构建回归分别确认本地开发加载及产物中的独立文件与许可证。共享 UI 构建与浏览器夹具产物均含 1,256 个 SVG。移除分页后，Windows Chromium 在 77 个文件的列表中验证键盘 Home／End 与末尾滚动位置，DOM 回归确认 1,000 个已准入文件均可在同一树中查看，超限仍显示截断提示。

2026-11-16，macOS ARM64／Electron 44.3.0，在 `03afc1097` 加本修复的普通 production 构建中，使用独立 HOME／Profile、真实 paired Service／SQLite 和合成 Git 仓库完成22个操作阶段：六类文件状态、双栏／统一视图、外部写入自动刷新、工作树冷开与运行中 use／exit、侧栏重开、真实 Git 配置读取失败后的选择与恢复。修前实际窗口复现了已切工作树仍读来源 checkout，以及失败列表的新选择持续等待正文；修后均消除。工作树切换由真实 Store API 准备并提交，未调用模型或读取用户会话，不代表模型选择／发送或安装发行资格。回归分别见[执行根 reader](../test/isolated/workspace-changes-execution-root.test.ts)、[真实 Git](../test/workspace-changes.test.ts)与[侧栏状态](../test/isolated/native-workspace-changes-dom.test.tsx)；Main、HTTP／SDK和共享 diff 的相关检查合计168项通过，整合后11项目7679文件类型检查及正常提交门禁通过。

2026-11-27，Windows x64／Electron 44.3.0／Git for Windows 2.56.1，在 `17dcef51f` 加本修复的 production renderer 构建中，使用独立 Profile、真实 paired Service／SQLite 与带空格和中文的合成仓库。实际窗口核对了暂存、未暂存与未跟踪文件、选中文件的差异、手动及外部写入自动刷新、LFS 属性触发错误后保留旧正文和滚动位置、解除限制后刷新，以及切页后重开。读取前后的源索引摘要一致。[真实 Git](../test/workspace-changes.test.ts)、[IPC](../test/workspace-changes-ipc.test.ts)、[执行根](../test/isolated/workspace-changes-execution-root.test.ts)和[侧栏](../test/isolated/native-workspace-changes-dom.test.tsx)共 54 项通过。此范围为本机桌面应用验证。

2026-11-09，5a9e1d98 加未提交diff实现的后续同步修复：Linux x64／Bun1.4.4，7份完整回归共91项／911断言通过，含真实临时Git的创建、删除、重命名、index和linked-worktree refs通知，监听合并／后备／关闭，D＋未跟踪同路径比较且源索引不变，以及renderer连续失效单后继、隐藏／恢复、旧scope拒绝、正文／目录节点和滚动保留、新增／删除前序目录不串折叠与焦点、短暂失败自动恢复。九项目6647文件类型检查、生产renderer构建、定向Biome、边界、API、测试归属与文档检查通过。DOM测试不等于真实画面或帧率；既有Chromium宿主socket EPERM与Files native不可用的环境限制未解除，本轮未宣称实际Native窗口或平台体验验收通过。

[Main reader](../electron/file-changes.ts)从 NativeCaller 已登记的原 Message 取得唯一 `sourceIds`，经生成 Client GET 核真实原 Run 和 Execution 的 Store、Session、Run、定义、结果 revision 和准确 content。当前 Store 负责连接准入，备份恢复后的原出处仍保留；封存 Fork 严格沿 `originMessage` 的原 Run，不借当前消息补来源，也不要求整 Run 成功才可读其中已成功的 Files。观察 ID 封存原 Run/Command、Execution 定义和完整结果的固定 SHA-256 摘要，详情与打开前重新核对，同 revision 的结果或来源变化也不能换绑旧 ID。仅 succeeded 的 `files.write/edit` 进入列表；同名 tool call 不建立关联，Shell/MCP 和 failed/unknown/cancelled 不猜逐文件贡献。`details.fileChange@1` 由 [Files owner](../../../packages/agent/src/tools/files/README.md#逐操作文件变更预览)提供。旧 receipt 或未知格式保留已确认操作与可用路径，明确无差异，不从当前文件或恢复检查点重建。原来源和当前 Workspace 不同或不能确认时不提供打开按钮。

“常规”复用原编辑器选择，默认 VS Code，Zed/TextEdit 可选，只在当前 renderer 进程保留。文件操作中的路径按钮传 Main 观察 ID 和封闭 editor 枚举，不传任意路径、工作区根或应用名。Main 再读原 receipt、当前登记 Workspace 和物理根 dev/inode，沿迁入的 [editor leaf](../electron/editor.ts)只接受该项目内存在的普通文件；保护 Profile 与候选目录。调用固定 macOS `/usr/bin/open` 的独立 argv，打开当前磁盘内容；编辑器未安装或目标漂移明确失败。Main 在所有读取后、分发前重新检查原 renderer frame。正文阅读不以编辑器可用为前提，路径按钮也不证明历史 diff 等于当前磁盘。原消息路径与常规设置的当前接入见下一节；本面板仍不代表整个 PC 迁移完成。

取舍见[文件结果迁移决定](../../../.agents/notes/implemented/architecture/2026-10-08-native-file-change-receipts.md)。[真实 Files 回归](../../../packages/agent/test/isolated/files/change-preview.test.ts)、[Main 端口](../test/native-file-changes.test.ts)、[原面板 DOM](../test/isolated/native-file-changes-dom.test.tsx)与原[源码外窗口](../test/isolated/native-bundle.test.ts)分别负责 IO/receipt、准确作用域、原入口与冷读。实际执行输入、失败与通过边界归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原文件变更与编辑器入口迁入)；OS 编辑器窗口、安装版全路径和 Windows/Linux 资格不由有限 callback 或按钮断言代证。

[恢复后真实消费者](../test/isolated/native-restored-file-changes.test.ts)使用默认 Files、公开 Fork/backup/restore 和两个冷 Service/Node Main，核源会话与封存 Fork 的保存 write/edit 差异、read/write/edit 路径及普通消息路径，当前磁盘独立改变后历史仍精确。全部原 Message/Run/Command/Execution、原出处与 metadata 保持，冷读取全 GET、Provider 不增加；可信 opener 只核已重新验证的当前文件目标。原 UI/Caller/IPC 完整文件核既有派发守卫，该新例没有重新证明恢复后的整窗口点击或 OS 编辑器；准确红绿输入和剩余门禁归[恢复文件进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-native-文件历史与当前文件入口)。

2026-11-09，隔离Linux云副本／Bun1.4.4，基准`b3c66bdb`加本次未提交改动：`bun test --parallel=1 --max-concurrency=1`对[Main文件读取](../test/native-file-changes.test.ts)、[真实Git工作区](../test/workspace-changes.test.ts)、[Git IPC](../test/workspace-changes-ipc.test.ts)、[历史文件DOM](../test/isolated/native-file-changes-dom.test.tsx)、[实际NativeDesktop工具DOM](../test/isolated/native-tool-receipt-render-dom.test.tsx)、[工作区DOM](../test/isolated/native-workspace-changes-dom.test.tsx)、[共享差异滚动](../../../packages/ui/test/isolated/desktop-file-diff-scroll.test.tsx)与[有界预览](../../../packages/agent/test/isolated/files/bounded-change-preview.test.ts)八份整文件合计75项／844断言通过；最后补显式禁止Git自动取回环境后，Git两文件22项／106断言复验通过。根聚合typecheck九项目、变更TS的Biome、工作区边界、公开API、测试归属、文档结构和本次作用域影响核对通过。未修改发布入口或取得安装／跨平台资格。

2026-11-09，参考图版在独立`5a9e1d98`副本整合此前操作／Git补丁，保留原Profile和输入区改动。沿原隔离runner逐文件执行13份完整文件，154项／4465断言通过，覆盖有界解析、双栏／统一、上下文折叠、首开宽度竞态与用户先拖动、单reader／过期响应、筛选与刷新保留、目录／文件预算、原工具聚合和Main Git边界；根聚合typecheck九项目6647文件、正式UI构建及CSS附属资产、Web构建、变更TS/CSS的Biome（1项建议）、文档结构／影响、工作区／Agent边界、公开API和测试归属通过。只读模型探针对1000个独立24层路径核得2048目录＋1000文件，身份完整、最多50节点／页，建树与展平中位数5.17ms／最高11.49ms；这不是浏览器帧率。另运行原恢复Files集成1项失败，隔离诊断确认真实read_file返回`file_native_unavailable`，不计入通过，也未修改原断言。生产夹具DOM过程可以核取消／切换等状态，仍不能替代下述真实浏览器与Native窗口资格。

[真实浏览器夹具](../test/file-diff-browser-runner.fixture.ts)生产Vite／CSS构建通过，但Chromium在打开页面前因宿主`socket() Operation not permitted`失败，正规受审执行仍相同，未禁用Chromium沙箱；浏览器过程、截图与视觉断言均未执行，不能以DOM结果替代。原[真实write/edit预览集成](../../../packages/agent/test/isolated/files/change-preview.test.ts)六项在夹具创建即遇`file_native_unavailable`，此环境无Rust1.97.1或预建Files资产，未进入差异断言。实际Native窗口／原生写入验收仍待具备这些条件的环境完成。复验浏览器使用`bun apps/desktop/test/file-diff-browser-runner.fixture.ts`；普通dev／prod未增加测试入口。

## 原消息文件路径与常规摘要

在主会话点击无行号的助手正文文件链接时，[Main](../electron/file-changes.ts)按已读消息的 Store、Session 与 Run 查询可见交付。最终回复文件按原消息 ID 和每个已核验的链接目标摘要匹配。别名只共用同一个快照，不能按文件名、大小写折叠或当前磁盘内容推断。工作区相对路径、绝对路径或原 Job 输出路径的摘要只选择候选。逐页核对读取版本和唯一性，复核原 Run 与窗口。命中后[界面](../src/desktop/use-message-presentation.tsx)复用[文件卡打开动作](../src/native-output-files.tsx)，仍由主进程重新准入准确目标。没有默认打开支持的链接在 Kite 内预览。多个候选或跨页版本变化时停止，切换会话后忽略旧结果。没有命中时走原消息的本机路径校验。恢复预览标签、行号定位与继承消息不触发交付文件的外部打开。

Markdown 文件引用复用 `messageFile.open`，可选正整数行号独立于路径传递。Windows Main 通过系统关联查找 VS Code，并校验原来源、工作区、普通文件和 frame。每次点击由有界的 PowerShell helper 请求当前 Explorer 桌面执行 `ShellExecute`。普通路径交接编码后的 `vscode://file` URI 和可选行号，超过 URL 长度上限时交接已核实的编辑器和独立文件参数。Explorer 启动编辑器，Kite 只持有 helper 的进程句柄。VS Code 管理窗口复用、退出后重开和本地文件 URI 确认。macOS 的 VS Code 行号定位使用固定 `vscode://file` 入口，其余编辑器继续打开文件。[文件回归](../test/native-file-changes.test.ts)覆盖可选行号校验、编辑器关联交接、放行前 frame 复核、重复打开和失败后重试，以及正文链接和工具回执各自的路径校验。[浏览器夹具](../test/markdown-content-browser-runner.fixture.ts)覆盖流式闭合、深浅主题、窄列换行、悬停／焦点提示、激活和缓存返回。文件 URI 格式见 [VS Code 文档](https://code.visualstudio.com/docs/configure/command-line#_opening-vs-code-with-urls)。

Windows 交接使用 Shell Windows 集合的桌面类型和该桌面的应用对象。helper 在交接前复核本地启动目标和指定的工作目录。目标缺失、helper 超时或启动失败沿原文件打开错误反馈，下次点击发起新的交接。成功回执表示已将请求交给 Explorer，外部应用负责后续打开。 [Windows 桌面项选择](https://learn.microsoft.com/en-us/windows/win32/api/exdisp/nf-exdisp-ishellwindows-item) · [Explorer 进程交接](https://devblogs.microsoft.com/oldnewthing/20131118-00/?p=2643%2F)

2026-12-10，Windows x64、Electron 44.3.0、Bun 1.4.4 隔离开发窗口使用真实 VS Code。改动前从冷启动观察到 `Code.exe` 的直接父进程为 Kite。改动后点击带行号链接，测试窗口显示该文件第 3 行。关闭整个测试窗口后点击原链接，文件再次定位到第 3 行。两次打开的 `Code.exe` 均由 `explorer.exe` 启动。超长路径和交接失败后的重试由文件回归覆盖，窗口结果适用于本机开发构建。

同日将文件预览终端和 WSL 接到同一交接，使用目标文件所在目录，WSL 在交接前核对默认发行版。隔离 Electron 探针对照确认，记事本的启动进程从 Electron 的子进程改为由 Explorer 创建。改动后由 Explorer 启动的 Excel 显示了测试工作簿，Chrome 收到回环链接，命令提示符和 WSL 均从指定目录执行。Main 和文件回归分别覆盖错误后的重试、无默认发行版和迟到作用域失效。

2026-11-30，macOS arm64／Electron 44.3 的[源码外候选窗口](../test/isolated/native-bundle.test.ts)在首次运行和冷开后均先点击缺失文件，关闭 Toast，再点击项目外带中文及空格的图片链接。实际预览视图完成解码，文件名为 `.jpg` 的 PNG 保持原显示名称。原消息节点继续保留，关闭标签后预览退出，两次读取均未增加模型请求。路径夹具另核项目内外绝对及相对路径、符号链接、私有目录拒绝和失效会话。同一套件之后的独立启动诊断步骤等待「保存诊断」超时，整套用例未通过。

Windows x64／Chrome 157 运行 `bun apps/desktop/test/markdown-content-browser-runner.fixture.ts --file-references-only`，在 390／1280px 深浅主题核对完整引用、蓝色下划线、长路径换行、正文自然左对齐、反引号闭合前后的流式展示、暂停读取、会话往返、键盘和鼠标各自触发。2026-11-13 另用 Electron 44.3.0 当前源码开发构建、独立 Profile 和真实配套 Service，在 Windows x64 已打开的 VS Code 1.146.0 窗口复验。先点 `host.ts`，核对打开的标签与完整路径。回到 Kite 点 `collaboration-observation.test.ts:94`，同一 VS Code 窗口保留两个标签，前台文件切到测试文件，编辑器显示光标在第 94 行，状态栏报告行 94、列 1。证据范围为本机开发构建和单个已有 VS Code 窗口。

2026-11-16，Windows x64／Bun 1.4.4，在 `2544a74e0` 上应用本次修改，以 Chrome 157 重跑上述夹具。390／1280px 核对反引号闭合后保留完整行内路径、显式链接的悬停提示、鼠标和键盘打开、读取暂停及会话往返。夹具记录打开回调，本轮未复验外部编辑器启动。

原 [MessageContent](../../../packages/ui/src/desktop/MessageContent.tsx)沿 `ModelOutputMessage.renderText` 展示同一条预览或已验证全文；普通正文自动读取并沿用原来源、哈希及读取暂停门禁。HTTP(S)仍需显式打开，图片不请求，HTML、锚点和 scheme 不产生文件操作；相对路径沿原 decodeURIComponent。子详情和未知格式不提供文件回调。消息文件点击传已读 Message ID、viewSelection/history epoch、最多8192 UTF-8 bytes 的路径及封闭 editor 枚举；[Main](../electron/file-changes.ts)核当前登记项目、原 Message／Run 来源及物理根，派发前核当前 frame。相对路径用登记项目作解析基准，绝对路径、父目录路径和符号链接均可指向其他目录的本机普通文件。[路径校验](../electron/editor.ts)核实际目标与本机读取权限，保护根只允许当前会话已准确登记的受管文件。工具回执的编辑器入口继续核实际项目范围及该次工具事实。旧恢复消息按原证据检查 Workspace，缺失文件使用现有 Toast。

[元数据 reader](../src/native-file-targets.ts)复用原32项扫描与所属 GET 释放，消息结果有 path 仅用于筛选请求，不授予行为；Main核准确原 Execution后只给成功的 Files read/write/edit 提供原 [ToolRow](../../../packages/ui/src/desktop/ToolActivity.tsx)文件路径。完整历史不依赖 View 的近200项执行列表，未知格式／未核结果沿原正文保留。面板与工具行重复扫描同一封存结果时保持相同观察 ID，不相互撤销；历史文件元数据仍只以成功写入／编辑作为操作差异，不把读取算作变更；右侧Git列表独立读取整个仓库。失去当前scope即清元数据，刷新失败可显式重读，关正文只结束其 reader。

[常规设置](../src/native-general-settings.tsx)提供编辑器、[默认工作树目录](../src/native-worktree-settings.tsx)及 Windows 集成终端设置。默认工作树目录由支持首发工作树的配套 Service 按当前 Store 提供，通过受限设置 IPC 读取和保存。「浏览」由 Main 打开原生文件夹选择器，取消后保留当前输入，选中的路径填回字段。用户保存后才更新偏好，空值恢复默认目录。「保存」与「浏览」等宽，保存期间圆环在文字位置居中显示，原有操作名称与输入框宽度保持不变。目录读取和浏览沿各自的等待状态。字段保留校验失败的输入，回执丢失后读取已保存值。设置与已接纳尝试的归属见 [Service owner](../../service/README.md#会话执行工作树)。常规和外观复用 [settings-row](../src/native-tailwind.css) 沿设置页内容边缘排列，组内分隔线由各行绘制。设置分类页顶部显示标题和可用操作，目录与字段直接接在标题区之后。移除默认模型行后，常规不再请求模型配置，Main 移除该行专用的 `settings.general.models.read/close` 端口。

### Windows 集成终端 Shell

Windows 的[集成终端 Shell](../src/native-shell-settings.tsx)复用设置下拉组件，只显示 Git Shell 和 PowerShell，默认优先 Git Shell。PowerShell 标签显示本机已核验的最高可用版本，只有系统版本时显示该版本，不再拆分版本选项。Main 从根窗口和当前调用者代次接收封闭枚举，由原配套 Service 保存至当前 Store。界面在已确认后更新选中值，读取或保存异常在同一行提示；不可用的类型禁用。重开可读取实际保存状态，旧枚举只保留兼容。类型改变仅影响新会话，后续 PowerShell 装配重新核验最高版本；已派发执行继续沿原资产。具体绑定见 [Service owner](../../service/README.md#默认-shell-装配)。

2026-11-18，Windows x64／Bun 1.4.4／Electron 44.3.0 的隔离 Native 开发制品使用真实 Service、SQLite、原 Shell Job 与本地受控 Provider，观察了两类选项、默认 Git Shell、选择 PowerShell 后的新会话执行、原 Git 会话继续及冷重开。设置标签、模型描述与 Job 输出均为 7.6.9；移除夹具启动环境的独立运行时路径后，同一 PowerShell 类型使用 5.1.26100.10066。设置读取→保存→确认与冷读的过程记录中未见重复消息或回复，已观察阶段草稿为空、阅读位置保持。四个 Run 均完成，四个 Job 返回 0 并确认清理／进程树停止，未生成工具审批。早期读取过快的夹具失败已改为等待原控件就绪；随后发现旧 `agent/dist` 导致版本与源码不一致，按原构建入口重建后通过，未增加发现特例。该证据不代替真实远程模型、安装发行或其他机器版本资格。

同日进一步用现有 OpenAI `gpt-6-luna`／high／完全访问，在上述两类 Shell 分别执行原五页 PPT 任务。观察提交前模型与权限、单条用户消息接管、执行与失败后自行恢复、最终回复及文件卡；17／8 条变化记录中没有重复用户消息、重复最终回复或 alert，两个会话冷读均保留准确成品。PowerShell 成品首开约 2 秒显示五页；Git Shell 成品首开 22 秒内未显示五页，原因尚未确认。冷重开后两份均约 2 秒显示五页，实际观察了各自预览与工具栏，未增加模型请求；两份还经 PowerPoint 逐页核验。该首开缺口与 4 条模型输入快照核验限制继续保留，不将整段体验写成无异常通过。进程、文件占用、Shell 退出码及证据位置归 [Shell owner](../../../packages/agent/src/jobs/README.md#类型统一后的真实模型复测)；本轮未改客户端实现或审批。

同日通用 Shell 退出状态与 Service 图片响应修复后，再以相同提供商、模型、high、完全访问及两类 Shell 执行原任务。PowerShell 首次因模型把参数命名为自动变量 `$Args` 而反复调用 CLI 帮助、未生成成品；随后模型生成的 `$code:` 字符串插值语法错误被原检查拒绝，未派发 Job，也未产生人工审批。这两项在原生 5.1／7 对照中同样复现，未改审批以放行。原会话收到一次明确继续请求后，模型修正脚本，新增一个成功 Job 并交付五页。Git Shell 两次真实失败分别为不支持的帮助命令、跨已结束 Job 复用未保存状态；模型自行在单个命令内保存、关闭、重建后交付。首次失败与恢复分别保留，不能称为两类 Shell 首次均无错误。

最终两份文件均经公开成品端口冷导出、可编辑文本结构核验，以及 PowerPoint 16.0 只读打开和全部十页导出／逐页检查；原件摘要不变。两份成品首次实际预览约 0.8 秒显示五页，冷重开也均约 0.8 秒；保存的加载轨迹、界面过程及实际 Git 预览／工具栏已核对。没有修改预览实现或产品超时；测试延长了诊断等待，但本轮实际完成均早于原 22 秒窗口，所以原先的首开延迟仍为未复现、根因未确认。14 个真实 Shell Job 均确认清理及进程树停止，无所属残留、文件独占读取失败或工具审批。23 条业务 Model 输入均完整核验为 OpenAI／Responses／`gpt-6-luna`／high，包含带图请求与真实方言；其中两条准确保存了最终通用的进程作用域结束反馈。最终恢复窗口观察期间负责目录 919 份文件摘要无变化；仅覆盖本机 Windows x64 开发制品，不代表安装发布或模型首次成功率。

同日接续两个全新会话复验，仍为真实 OpenAI `gpt-6-luna`／high／完全访问，各一次用户提交即由模型自行完成任务。PowerShell 10 个 Job 全部成功；Git 13 个 Job 中保留三次失败并自行恢复，其中一次文件替换异常尚未定位，详细因果与隔离对照归 [Shell owner](../../../packages/agent/src/jobs/README.md#类型统一后的真实模型复测)。实际观察首条提交与执行、Git 失败工具结果、最终文件卡和冷 Git 预览／工具栏；过程记录两会话均一条用户消息、一条最终回复，无工具审批或 alert。两份最终五页可编辑 PPTX 经公开端口冷导出并由 PowerPoint 打开、导出十页后逐页检查，原件摘要不变；首开与冷预览均约 0.8 秒，冷读无模型重放，32 条实际请求完整核验。原首开延迟本轮仍未复现，未修改预览或超时；保留文件替换失败，不能据成品交付通过称 Shell 全程无异常。开发制品与发布资格边界保持。

打开新对话时同步撤销旧会话尚未完成的选择读取。先前读取即使在新草稿输入后才返回，也只属于原选择，不能接管准备页输入区。[新对话回归](../test/isolated/native-new-conversation-dom.test.tsx)覆盖该时序。

2026-11-12 Windows x64，从[同一安装候选](native-release.md#构建与安装)的隔离安装运行实际窗口，连续记录 93 次界面变化。在同一 Main 和 Service 中从自动切到 PowerShell，再切到 Git Bash。首次保存发生在原 Bash 命令结果之前，两个新建会话分别执行所选方言，原 Bash 与 PowerShell 会话各自继续执行。进程退出后从 SQLite 冷读五条已完成轮次和各会话绑定，重开窗口读回 Git Bash。独立无 Git 的 Profile 显示自动使用 PowerShell，Git Bash 禁用，新会话实际执行 PowerShell。三次窗口均正常退出，最终隔离安装已卸载，正式安装登记和快捷方式摘要一致。定向设置、准备页接管及 Store 回归七项 110 断言，Bash 检索集成与真实 PowerShell 策略回归两项 44 断言通过。本机原始证据已缺失。

2026-10-25，后台模型队列与常规页的租约冲突已通过生产 queue＋Main manager 精确复现：模型保存后的健康 flush 中，旧 General GET／close 覆盖或清空队列 observation，下一次开关在 POST 前被拒，恢复按钮普通 GET 后才重获资格。独立只读 manager 修复后，Main 配置／提供商30项／302断言、General与模型DOM45项／649断言、完整NativeDesktop82项／1705断言通过；并发 GET 用例确认 General close 不取消模型续读，封闭IPC拒绝注入scope、Store、写入或continuation authority。此路径不依赖未决journal或Service保存失败；不据此推定每一种重新读取提示都来自该冲突。同轮匿名生产UI／真实Main浏览器夹具在1100／550px深浅四组合通过，共12391次过程采样／2127帧，无页面错误；每组合常规read/close各1次，返回后台队列不增加普通模型GET，原5次串行POST继续完成。健康阶段2442次采样中恢复控件、alert及只读状态均为零，原未知、失败、foreign read-set和草稿读取断言保持。该证据不代表当前已运行的旧Main已热更新，也不代证安装版或真实用户配置操作。

[原入口 DOM](../test/isolated/native-original-entries-dom.test.tsx)、[Main 文件端口](../test/native-file-changes.test.ts)和原[源码外窗口](../test/isolated/native-bundle.test.ts)核常规编辑器选择、旧 scope、预览／全文／关闭、准确路径／frame 和首次／冷读；窗口只核可用路径按钮及真实缺失目标拒绝，不实际启动 OS 编辑器。输入、实际通过与旧错误见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原消息文件路径与常规摘要)，完整PC／installed全路径／其他平台和阶段退出仍按原条件核对。

## 原工具过程与结果阅读

读取文件、写入方案和批量读取网页的工具行以原执行身份承接持久回执。文件预览沿原文件资格及对应方案版本打开，网页批次沿原回执展开每页结果。续派统一走 [Native 消息行](../src/native-tool-renderer.tsx)，在回执前从[子 Agent 目录](../src/native-agent-activity.ts)核实稳定目标名称。已确认新开子工作仍可从消息详情打开精确工作。 [Electron 过程回归](../test/file-ui-electron-runner.fixture.ts)用受控业务数据验证原行和控件跨回执保留以及详情和文件点击。

数字 Shell 会话的 [Main 回执校验](../electron/tool-message-fact.ts)核对原 Tool、Job、Session、Store、请求和已保存正文。[会话投影](../src/native-transcript.ts)按原 Job 与启动 Tool 绑定同轮连续的读取页，按游标追加原输出并在同一命令行更新终态。缺少启动记录、跨轮或无法确认相接的页继续按原记录展示。未被轮询的终态可沿原 Job 复核，输出以已读取的内容为准。旧回执没有起始游标时只接入首个可用的后续页。元数据读取不重跑命令。[过程回归](../test/isolated/native-tool-messages-dom.test.tsx)覆盖首张回执、分段追加、非零退出、展开节点保留和重新打开。[后台目录回归](../../../packages/agent/test/isolated/tools/shell/reference-runtime.test.ts)验证同一原 Job 在会话交回和终态之间保留来源事实。

[Main](../electron/tool-message-fact.ts)把经核实的命令、执行进度与回执分别投影给[卡片](../src/native-shell-receipt.ts)。普通输出中的 JSON 不能证明进程状态。静默成功与缺失回执分别显示，空白内容不占用代码区。

命令立即返回时，已保存的回执可能仍为等待执行。[桌面消息](../src/native-transcript.ts)核对原 Store、会话、轮次、工具和 Job 归属。只读观察确认该 Job 正在运行时，原工具行改为执行中。明确未派发时保留等待状态。原始输出、已核实的终态和操作权限保持不变。[数字会话回归](../test/isolated/native-tool-messages-dom/collaboration.cases.tsx) · [混合负载](background.md#多会话压力回归)

桌面工具失败标题按原工具定义和已支持版本选择。Git 工作树、浏览器标签页和图片复看使用原执行输入中可核实的操作，动态 MCP 和其他扩展使用通用失败标题及原身份。原回执的错误详情仍在同一工具行展开。Git 工作树成功行也按已核实的原请求和原回执区分创建、列表、读取操作记录、切换和退出；各次调用独立显示，无法核实时保留泛称。工作树结果卡只展示核实后的操作摘要与有界列表，不把原始 JSON 作为卡片正文，原始回执与持久历史不变。

2026-12-06，Windows Chrome 隔离桌面夹具在浅色 1280px 和深色 780px 检查原 Shell 行从运行、等待回执核实到「命令执行失败」的过程。两种主题下，前缀沿用运行时的常规文字颜色，输出和退出码在原行展开后可读。回执接管时工具行、输出节点、键盘焦点以及输入草稿保留。数字会话冷读由上面的过程回归覆盖。本次浏览器观察使用受控回执。

同日，Windows x64／Electron 44.3.0 使用当前源码构建的桌面窗口、配套 Service、独立 Profile 和本地模型替身执行一次真实 Git Bash 命令。原工具行在运行中展开，失败后保持同一行、输出节点、焦点与未发送草稿。前缀从「运行命令」更新为常规颜色的「命令执行失败」，展开详情显示原始错误流 `KITE_SHELL_FAILURE_CHECK` 和退出码 `7`。关闭客户端再打开原会话，收起和展开均可核对同一结果。只读检查确认该测试会话只有一个 Shell Job，已保存终态为 `failed`，错误流和退出码与窗口显示一致。

退出状态样式调整后，用重新构建的 Electron 窗口打开同一条已保存记录。浅色和深色主题的右下角均使用常规辅助文字颜色，实际对比度分别为 5.74:1 和 9.31:1。鼠标收起再用键盘展开，仍可读取同一条错误输出和退出码。

2026-11-24，Windows x64／Bun 1.4.4。本机只读回放 24 条已保存的数字会话回执，生成 12 条原命令，输出和退出状态逐条与原结果一致。Chromium 隔离夹具用实际组件检查启动、可停止、停止中和退出移除，验证同一命令输出节点、非零退出与历史重开。定向 DOM 和真实 SQLite／HTTP 目录回归通过。此证据适用于 Windows 开发交付及夹具范围。

2026-11-24，Windows 开发版 Electron 使用本机登录通道提供商、gpt-6-luna 和中等思考程度。4 次真实模型请求创建并读取两个实际 Shell Job。环境卡显示原命令，停止第二个 Job 后第一个继续执行并正常退出。原命令行分别显示实际输出和终态，重开历史后无额外轮询行或模型请求。

[工具分段渲染](../src/native.tsx)从首个普通工具就建立稳定的分段容器，后续“创建／继续子 Agent”只插入所属行；首段沿原工具组身份，后续段沿前一个子 Agent 操作身份保存展开状态。[NativeToolPresentation](../src/native-tool-messages.tsx)按同scope、同执行展示身份记录首次观察的位置，回执在同一可读工具块内原位接管，避免完成顺序将仍在运行的工具移到另一段并重建DOM。说明正文、引导和其他Run继续分隔工具块；冷读从实际历史顺序开始，窗口内切换沿原有界展示缓存保留位置。位置身份与完整展示共同计入原缓存预算，不参与元数据、结果、读取或操作资格。共享扫光CSS与循环参数保持。

[实际Native聚合回归](../test/isolated/native-live-tool-aggregation-dom.test.tsx)补充收起／展开两例，先复现子Agent加入时的节点替换，再覆盖其回执先到时两侧活动工具的节点、展开选择和运行标记；[位置与来源回归](../test/isolated/native-tool-targets-dom.test.tsx)核乱序接管、正文／引导／Run边界、会话缓存和冷读。2026-11-05，`e96af0dd4`加本次diff、Windows x64／Bun1.4.4／Chrome156，六个完整定向文件91项／2014断言、Desktop类型、定向Biome、Core边界与测试归属检查通过。隔离生产Native页面检查深浅主题下普通混合工具、Shell、子Agent加入及收起状态共8组；6025个活动逐帧采样中原工具组零缺帧，CSS动画对象与起始时间各保持一个，展开工具行的动画身份在加入与回执接管后同样保持。原始重建与首轮仅保首段、未保另一侧工具的失败证据保留于测试输出。该夹具使用受控业务事实，普通工具的合成metadata目标不作为真实路径验收；此范围不代完整Electron窗口、真实模型或安装资格。本机原始证据已缺失。

同一隔离Native流程另在深浅主题继续到全部回执、轮次完成和重新展开过程：工具扫光、运行标记和底部回复状态均归零，原输入只显示一次，最终回复和草稿位置保持。不以单张完成截图替代前述活动阶段的节点和动画时序核对。本机原始证据已缺失。

[NativeToolPresentation](../src/native-tool-messages.tsx)同时保留完整行及该行此前准入的准确展示 fact，父会话与[只读子详情](../src/native-child-detail.tsx)在回到原scope、当前metadata仍待核验时沿用同一工具类型，避免先画通用图标再替换。fact 只在原展示键和原消息ID一致时复用，与完整行共同计入既有有界缓存；来源冲突、输入未完成、bridge／generation 重置及缺失记录均撤销。它只支持已核实展示：文件打开仍取 fresh fileTargets，子详情导航须有当前工具 fact，图片新读还须当前 fact 已完成核验，不从缓存描述授予操作资格。[回执实际DOM](../test/isolated/native-tool-receipt-render-dom.test.tsx)核已知、混合和图片工具的多次快速往返、核验挂起／接管、原SVG身份及图片新读门禁；[来源回归](../test/isolated/native-tool-targets-dom.test.tsx)核准确身份和撤销。

[消息展示](../src/desktop/use-message-presentation.tsx)按输入数组复用文件目标和实时工具映射。开发窗口在性能观察器收到 React 组件与调度记录后[按名称释放](../src/development-measures.ts)，避免流式更新期间时间轴长期保留组件属性差异。生产窗口不安装此观察器。

主会话与子详情共用工具形态和待核对轮次的判断。重读暂时缺少同一回执时，沿用已确认的展示行、状态和分组身份。实时工具的起始顺序只在原分组内使用。已归档的其他轮次工具也构成排序边界。子 Agent 启动等待期间保留原位置，首个可见行直接使用已确认的名称与工作状态。已存在的审批、失败和结果未知仍按原工具回执出现。分支继承轮次的开头或工具事实尚待补读时，原回复和「用时」开关先可使用。展开后等待原轮次结构核实，再提交其中的工具组。已经打开的组保留原位显示。[工具行回归](../test/isolated/native-tool-messages-dom.test.tsx) · [活动顺序回归](../test/isolated/native-live-tool-aggregation-dom.test.tsx)

2026-12-10，在真实 Windows Electron、配套 Service 和 SQLite 中用「测试浏览器自动化（分支）」的隔离副本复测。修复前有 100 个采样帧只显示部分工具，随后在同一展开过程中换成完整分组。修复后的常规回放和推迟早期分页、执行回执的回放共核对 1,050 个工具可见帧和 12 次回切。工具组从首次出现起保持同一形态，子 Agent 行各次回切保留原节点，纵向偏移为 0 CSS px。通过实际点击打开的普通组回切后仍展开。常规回放从选择会话到首次取到展开工具组约 970 ms，受控延迟回放约 1,759 ms，均包含测试中的一次过程展开点击。

共享会话的细原生滚动条、紧凑工具行、完成式工具名称和可反向折叠由 [UI owner](../../../packages/ui/README.md#原桌面展示层)负责。工具名称、颜色和动画只改展示，未升级工具定义或协议，也不改变执行结果、审批或读取资格。

[文件目标读取](../src/native-file-targets.ts)按原消息回执和当前作用域保留已经核实的目标。后续回执读取失败时，重试只请求尚未核实的回执，原工具和文件变更视图继续显示已打开的差异。原回执或读取作用域变更时重新核验对应目标。[文件变更回归](../test/isolated/native-file-changes-dom.test.tsx)覆盖后续回执失败、重试等待和恢复时的原差异节点与请求范围。

2026-11-05，`e96af0dd4`加本轮展示改动、Windows x64／Bun1.4.4／Chrome156.0.8078.80：逐文件 `bun test ./<原路径> --timeout 20000`，UI 的聚合、延迟内容、侧栏、差异滚动、模型选择、Agent行及页面七个完整文件，加 Native 的聚合、目标、回执、工具消息、Agent行、子消息复制及环境／子详情恢复七个完整文件，共149项／4867断言通过；UI／Desktop 类型和定向 Biome 通过。共享 viewport、Portal、逐项完成式名称、失败原因与原读取门禁均沿原测试入口核对。

隔离生产 Native 页面在深浅主题各做两次 A→B→A，并挂起再交付工具 metadata；510个相关逐帧／变化采样中，原SVG零替换、零错误图标、零页面错误。基线均能复现核验期间退回通用图标，生产 SessionPage 与编译CSS另核深浅×1280／780px四组：Shell手动阅读时追加保持位置，边界 wheel 原生传递至聚合及消息区，24个真实 wheel 事件均未阻止默认行为，期间零JS scrollTop setter；原生thumb拖动、普通刷新位置、差异双轴与Home／End、具名焦点、草稿及模型选择均正常。工具行实际28px，失败行常规400字重且按主题取error颜色。画面观察发现的深色 Portal 浅轨道已修正，补核两主题的thin与color-scheme；四组报告保留为`report-four-cases.json`。本机原始证据已缺失。

连续开合在深浅主题各做三组反向点击：旧keyframe基线跳变最大约326px，新transition在12次反向提交前后高度差均为0，原reader节点保持；1895个过程帧中，反向阶段最大帧间隔14.1ms。关闭结束后reader退出、再次打开正常，减少动态效果模式直接显示。已观察快速反向、稳定展开和最终收起画面；没有以最终截图代替时序采样。以上均为隔离生产组件与受控事实，不读取用户Store、不发送真实任务，未重验完整安装版Electron或其他平台。本机原始证据已缺失。

最终共享折叠和滚动样式下，另重跑前述Native扫光八组：6308个过程帧、零页面错误，普通刷新、子Agent插入及回执接管前后原动画对象和起始时间保持。最新逐帧记录及阶段图覆盖该组原始材料，已复核子Agent两侧与Shell展开过程；早先完成／重开材料仍按其原范围复用。本机原始证据已缺失。

扩展回归保留既有边界：`native-session-navigation-dom.test.tsx` 的四项阅读／owner回执断言在原HEAD渲染来源同样失败；`native-transcript-dom.test.tsx`完整运行为23通过／1失败，真实HTTP createWorkspace报`network_outcome_unknown`，该单例独立执行12断言通过，把全部改动来源替换回HEAD后完整文件仍同样失败。它们未计入上述149项通过，未扩大为本轮滚动与工具展示修复；首轮高并发导致延迟内容文件超时，独立重跑5项／40断言通过。原浏览器夹具的差异按钮／模型视图定位及隐藏原生轨道参数已校正，再以可见原生轨道完成拖动验证。

[目标提取](../src/tool-request-target.ts)在已支持定义／版本中只选择明确的文件路径、查找／搜索条件及范围、目录、MCP查询／服务／资源／提示词、计划与Skill引用，目标最多4096个完整Unicode码点。不打印工具正文或任意扩展参数；无单一可读目标的验证记录、空输入读取及任意远端工具不猜字段。Shell继续走原命令分片和结果证明，网页显示继续沿共享UI去掉凭据／查询部分。

文件读取、写入、编辑、Git 工作树、网页搜索、网页读取和普通 MCP 工具调用共用常规 Shell 的审批布局，按类型显示路径、搜索词、网址或已核实的服务及工具名。主按钮仅提交单次选项。[审批组](../src/native-approval-group.tsx)按可共享的范围归并待办，后来加入的同组申请不抢已选卡的焦点。新卡下拉菜单至多再提供“允许后续执行”。按原选项 ID 提交，已保存的旧卡继续使用原选项。

常规 Shell 审批卡显示终端标题、审核问题或操作描述和原始命令。缺少描述时使用通用问题。可复用许可按原选项 ID 在菜单中提交，主按钮仅允许一次。

[共享客户端](../../../packages/client/src/approval-options.ts)核对浏览器与应用的目标和绑定。恢复旧卡时跳过全站和任务选项，保留已验证的原单站选项。内置浏览器按实际访问的站点显示“允许访问此网站”和拒绝，许可仅覆盖当前会话的同一来源。清除授权时 Main 取消该 Store 和会话的待领取页面许可并收回活动页面的导航授权。新页面的首次导航沿用打开请求对该准确网址的许可，后续明确导航按当次许可更新来源。首次操作某个电脑应用时，[审批卡](../src/native-approval.tsx)核对会话选项、绑定工具和目标名称。Windows 审批卡验证宿主提供的原输入名、解析名和身份摘要与请求和选项一致，不自行推断别名。精确应用显示解析后的名称，内置浏览器独立显示，只有整机范围才显示电脑。顶部标识工具，正文直接询问是否允许 Kite 操作目标。选择“允许操作此应用”后，同范围不再重复申请应用访问。两类卡都没有下拉菜单，发送等具体操作仍独立判断。同一来源的打开与导航、同一应用的不同操作分别按已验证的授权范围合并。用户拒绝后，同一工作已经排队的同组申请一起结束。拒绝不派发。

Windows x64 的[本机预览](../electron/windows-computer-preview.ts)由配对 Main 在当前会话中启动。[窗口程序](../native/windows-computer-visual.cc)核验进程实例和窗口后只读客户区，拒绝受保护输入。普通预览仅向本机发送 JPEG，关闭会话或动作结束后停止刷新。视觉调用单独返回 PNG 和短期凭据。投递前重验画面和位置，定向发送窗口消息，须重新观察才能判断实际结果。

macOS 的[本机窗口预览](../electron/computer-preview.ts)通过已配对的私有通道接收获准动作的目标和生命周期，不传脚本和输入正文。Main 核对当前会话和应用身份，按窗口 ID 捕获独立画面。文稿还须匹配 AXDocument。[原生模块](../native/macos/computer-preview.m)通过 ScreenCaptureKit 的独立窗口过滤器开启视频流，系统管理共享指示器。取消、结束或服务断开时停止捕获。标签页只保留内存中的最近画面。视觉回退另行授权。Main 复核进程、窗口和内容区图像后，[定向输入模块](../native/macos/computer-pointer.m)只向目标进程及窗口投递事件。未提供窗口局部坐标接口时禁止回退到全局鼠标。见[窗口预览取舍](../../../.agents/notes/implemented/feature/2026-12-18-computer-window-preview.md)。

`computer.execute` 版本 1 的实时与历史投影传递目标应用、描述和脚本。历史调用与执行记录的目标、描述、脚本需匹配，交接期间不以输入代替输出。模型描述仅展示为意图。宿主从成功 Job 回执生成 `details.computerAction`，历史投影核对调用身份后读取，禁止从脚本日志或返回对象推断操作和保存状态。没有可信动作的旧记录回退到意图或应用名。单步沿用工具的折叠动画，默认收起。展开显示脚本返回值和日志，保留对象字段，不额外展示输入脚本或外层回执。失败与未知结果沿用恢复行。

`browser.execute`、`skills.load`、`skills.resource` 当前版本1的工具行分别显示“浏览器操作”“加载技能”“读取技能资料”。浏览器取原输入的 `description` 作为本次动作说明，长度为1–10个Unicode字符。内置技能按注册 ID 显示与技能目录一致的名称，资料路径保持原样。插件技能名取原 Store、Session 和 Run 所封存的组件名，读取资料另附原资源路径。找不到准确快照时，工具行保留操作及可用的路径。原请求核验继续使用准确 Skill ID，通用目标投影把可读名称用于实时行、子详情和保存回执。未知版本只沿既有名称展示。读取资料失败在原活动详情解释原因，保留错误码供排查。[技能名称及失败回归](../test/isolated/native-tool-targets-dom.test.tsx)

2026-12-05，Windows 隔离 Chrome 使用生产活动组件和合成回执，在 390 px 与 960 px 窗口逐步观察排队、运行、暂时无实时状态、失败、详情展开、重开及加载成功。69 次过程采样中，活动行和输入位置保持稳定，失败标题保持原操作名，窄窗保留技能名称及完整目标提示。安装包内原资料由 Service 的只读核对另行验证。

[实时工具适配](../src/native-tool-messages.tsx)只在原Store／Session的活动Run中，从已有公开Execution输入提取展示目标；子详情的 [execution投影](../src/tool-messages-bridge.ts)只加有界target，不传输入payload或控制资格。保存的ModelOutput可将消息中的toolCalls留空，Main的 [原请求核验](../electron/tool-message-fact.ts)因此在同原Execution／来源／Run／toolCallId且没有可见匹配声明时读取原Execution输入；可见调用重复、未完整、错定义或错调用不能绕过原门禁。缓存订阅同来源调用变化，冲突在重读完成前撤下目标，失败保原结果；文件打开仍独立由原成功文件目标reader授予。实现取舍沿[连续工具呈现Note](../../../.agents/notes/implemented/bug-fix/2026-10-25-native-contiguous-tool-aggregation.md)。[目标表回归](../test/tool-request-target.test.ts)、[实际工具DOM](../test/isolated/native-tool-targets-dom.test.tsx)与[元数据DOM](../test/isolated/native-tool-messages-dom.test.tsx)覆盖现行参数、父／子详情、排队→运行→省略Model声明的终态及冲突撤销；实际执行结果另记于本节。

普通 `read_file` 的确定缺失仍经过准确原调用和回执核验，以成功的 `exists:false` 观察展示：明细保留原请求路径，灰色“文件不存在”，不添加正文、假 0 行或失败红色。私有文件、真实权限拒绝、损坏及未知结果继续显示各自真实状态，不能按路径或错误词猜成缺失。2026-11-05，macOS 本机隔离 Chrome 中加载 Desktop 页面及真实 Service／Core，逐次观察一次输入→等待模型→读取文件→正常完成，展开结果准确；82 次 DOM 变化没有失败／红色记录，刷新重开保持相同结果，原读取没有重执行。过程与重开证据在 `dist/acceptance/tool-feedback-20261105-high/window-process-observation.json`、`window-reopened.json`，夹具日志 `window-fixture-r3.log`；这是隔离浏览器、固定模型与真实服务资格，不代表真实模型任务稳定完成、完整 Electron 安装版或其他平台资格。

2026-10-31 描述消失定位：执行中 Renderer 已热更新，但当时运行的12:15 Main 仍未在目标 reader 中识别 browser／skills 三个定义，保存回执因此缺少展示目标。之后只读核13:11新 Main 已包含 description 读取分支；已有说明沿准确历史原输入重读。共用 helper 也属于 Main 构建依赖，不能凭 src 路径认定只需 HMR；本次 Skill 身份展示同样须沿完整重启加载新 Main。已有原输入仍从准确历史读取，不补写旧调用，也不从界面缓存掩盖来源冲突。

2026-10-31 工具执行说明：新调用公开必填且最多10字，真实Runtime／SQLite与本地HTTP验证原输入和后续历史保留，非法值在解释器或知识读取前失败；旧内部输入保持可选。隔离 Chrome156 使用生产ToolActivity、CSS及Native实时／回执／缓存投影，核元数据0→2→4行、排队→执行→分批历史接管、深浅色×260／390／960px、未知状态及实际展开／收起。17个阶段与299个变化采样、8项相关源码hash前后相同，主Agent已复核窄栏、省略、未知和收起中间／结束画面；正常收起650ms后正文退出DOM。首次夹具行高误断言另保原报告；此范围不是完整Electron、真实模型或安装制品资格。本机原始证据已缺失。

2026-10-31 后续展示收口：Skill 保真实名称／资料路径，浏览器普通结果仅摘要，未结束 Turn 外层强制展开。11个定向文件195项通过，含三条16010字符浏览器代码／sealed Model calls 的 Main reader 正例与可见来源冲突撤销；UI／Desktop类型、定向格式及文档检查通过。冻结生产 Conversation、ToolActivity、CSS及 Native 最终分组／回执投影，在隔离 Chrome156 核34幅增量过程图、194条变化快照，并复用有效活动状态材料；五行及三个不同目的在 live→pending→partial→saved 中保持准确身份、文字和高度，正常 browser 在旧 expanded=true 下也无原始 reader，失败／未知保可读异常，终态默认收起及键鼠开合均经观察。9项生产源码hash前后一致；主Agent直接复核接管即时／稳定、窄栏、未知完整错误及终态开合。两次私有输入／最终分组不合格材料保留并排除对应资格；错误截图的私有 reader canary 不代表正式 Native 原记录布局。自有 Chrome／runner 正常关闭，无新增模型调用或用户客户端操作；这是独立生产组件和本地元数据 reader 资格，未新增完整 Electron 或普通安装制品资格。本机原始证据已缺失。

扩展回归同时暴露已确认释放回执在随后Job信号结束后被getter隐藏的竞态；[Service](../../service/src/desktop-browser.ts)只移除读取缓存时的重复signal判断，释放捕获前取消、错误身份、unknown与完整dispose门禁保持。Service真实HTTP正反例核close确认→abort→dispose仍保纯数据回执、取消在确认前仍无回执、旧通道拒绝输入；真实worker恢复用例与未准入取消／业务unknown负例保持。原失败及诊断未改写原unknown。本机原始证据已缺失。

本轮按文件隔离的17个定向文件共459项通过，包括Browser执行77项、Controller79项、Service传输81项和工具行分组／旧记录／来源冲突；Agent、UI、Desktop、Service、CLI类型及格式、文档、Core边界、测试归属检查通过。首次将isolated用例与纯Main单测合跑时曾出现收起时序断言失败；当前源码及本次UI改动之前的内存基线单例均通过，最终按原文件隔离方式验证，实际浏览器另核正常收起过程，不修改生产动画掩盖该记录。本轮真实模型调用0，隔离账本仍为295＋209＝504，未触碰用户客户端。

具体工具行先经过 [完整元数据门禁](../src/native-tool-messages.tsx)：首次请求、回执或命令分片的展示事实未齐时不生成该条具体消息，完整一条才显示一条，不以全局loading阻塞其他完整工具。完整请求可以在排队或执行中显示，不等执行终态；合法空输入、参数非法的真实失败及未知schema不因没有target而被误判为未完成。子详情只投影inputReady与有界target，不传原参数payload。NativeToolPresentation仅保留同scope、同presentationKey已展示的完整消息，供回执独立核验期间阅读，不补不完整字段、不冒称成功；来源冲突或live输入资格撤销均清除旧展示，不保留或恢复命令复制。长目标沿原单行省略，悬停可看完整展示文字。

2026-10-26，macOS arm64／Bun1.4.2，当前已执行：目标字段表34项／73断言、Main元数据30项／1268断言、完整元数据与准确交接DOM14项／162断言、实际Native聚合11项／421断言、子详情恢复3项／54断言通过；UI／Desktop typecheck、定向Biome、文档、边界和测试归属检查通过。隔离浏览器使用生产Conversation／ToolActivity和真实投影函数，核9类工具的首次metadata未齐→分批2条→完整9条，以及排队／运行、回执核验与来源撤销；深浅主题×1280／390px×单项／聚合共72阶段图及4张末项图，100次DOM变化／1264帧没有只有标题的半条工具行，目标title完整、手动阅读位置保持，无新增操作或页面错误。该快照夹具证明首次／分批门禁，已完整消息的准确交接保留另由Native组件及缓存DOM验证；不代证完整Electron IPC、Service、真实模型或安装版。扩展回归中的四项旧折叠、动画或旧版本名称失败以修改前源码复现，未计为通过。本机原始证据已缺失。

已支持格式的浏览器普通操作只保留静态工具行和短说明，不展开原 JSON／AX 快照／脚本输出，也不调用原正文 reader；真实失败、拒绝和结果未知保原异常展开。完整 Tool 输入与结果仍按原通道保存并交给模型，未知格式及未核实记录保原 reader，不改变执行或恢复语义。外层 Turn 执行期间保持展开且无折叠入口，准确终态后恢复原默认折叠与手动阅读；工具异常自身仍可开合。

其余工具结果沿用户确认的原位展开方案：保留轻量工具行、连续工具聚合与原阅读身份，点击对应项在原位置阅读结果，不新增右侧工具详情页。计划、验证与 MCP 发现／资源工具按稳定 ID 显示可读动作名，结构化解释和对应图标仍需支持的准确版本；未知普通定义保原名称，未知 MCP 定义回落为“MCP 操作”。连接、刷新和资源等工具标题不展示路由 ID 或 URI；连接只有核对原调用的完成回执后才显示“已连接”。成功的 MCP 代理结果保留原文，交给[公共结果组件](../../../packages/ui/src/desktop/McpResultDetail.tsx)在展开时以单个终端样式文本框显示完整 JSON，保留所有内容块和结构化字段，不按字段拆分。代理工具失败时不重复追加工具名称。自动审核明确拒绝且确认未派发时，按原回执核对并显示未执行提示和审核原因。其他失败与结果未知沿原有展示。MCP 自动审核期间工具名旁显示「审核中」。对确认未派发的审核超时、技术失败和未变化的重复拒绝，工具详情区分原因与恢复方式，保留原回执。实时执行与会话窗口（含延迟读取的回执）优先用 Execution 的 `mcpDisplay` 同步呈现工具名称和本地图标，无需等待后续事件。缺失时通过[本地名称 reader](../electron/mcp-tool-label.ts)读取原 Run 的 `snapshot.mcp.toolLabels`，同页复用 Run 读取。内置应用标识经核实后用[插件目录图标](../../../packages/ui/src/desktop/PluginIdentity.tsx)和应用名称显示具体工具，例如“Notion · notion-search”。缺少匹配项时读取原 `mcp.tools.snapshots`／`mcp.tools`，核 Store、Session、定义版本、快照绑定及原名称 hash，再从原 Run 冻结的 `snapshot.mcp.sources`（角色包装仅取原 `snapshot.configuration`）核唯一服务声明、选择与 configDigest，显示“调用 MCP 工具 · 服务名称 · 工具名称”。静态声明没有独立显示名时使用原公开 ID，不把来源生成的内部哈希当名称；服务声明或原工具身份无法核实时保持通用标题。名称预览不完整时沿公共 descriptor reader 读取原完整材料；不读今天的配置、私有传输配置或凭据，也不借当前远端目录给历史改名。外部名称按纯文本呈现，清除终端转义、控制和方向字符；工具名预览最多256个Unicode码点，不拆分字符，名称本身仍是外部声明而非机密脱敏保证。名称缓存包含原 Run，重连及同名工具不合并执行身份。每页工具回执的可选名称共用最多32次原Run／元数据／制品读取、从首次名称读取起250ms期限及256KiB完整descriptor预算；超限或超时仅降级名称，不撤回原结果或取消同页／并行回执读取。实时通道只新增名称与原调用归属，不复制MCP参数或结果；读取关闭及换会话继续取消所属 GET，迟到名称不得发布到新会话。所有查询只读本地保存事实，不连接或调用 MCP。[元数据回归](../test/native-tool-messages.test.ts)核冻结身份、角色、静态声明、重复／缺失／恶意名字、原共享上限及取消；[DOM回归](../test/isolated/native-tool-messages-dom.test.tsx)核实时名称原位更新、回执接管与冷历史、单行身份和原结果阅读。

2026-11-16，macOS arm64／Bun 1.4.4，基于 `2e6490f4` 的 MCP 消息名称差量：上述元数据与DOM、[邻接Transcript](../test/isolated/native-transcript-dom.test.tsx)三个完整文件94项／2395断言通过，Desktop类型检查1621文件通过。此为本地持久事实读取与真实组件的受控验证，不代表真实模型、外部MCP、正式安装或其他平台资格；普通客户端全过程验收须以整合候选另核。

展开详情的 Home／End 保留内层原生滚动，并让相应首／尾边缘进入外层阅读区的可见窗口，避免聚合内差异滚到底部后末行仍被外层裁住。聚合总高、正文完整性、折叠选择和输入位置仍沿原规则；鼠标滚轮与横向阅读保持原边界交接。

自动审批未通过的盾牌保持原警告色，不被工具行的异常红色继承规则覆盖；真实执行失败、未知和原拒绝原因继续分别保留。

2026-10-25，Windows x64／Bun1.4.3／Chrome155，`c3f384c48` 加本次主目录整合：工具元数据、Native DOM、实时聚合、原记录阅读、共享聚合、滚动和 TUI 渲染七份整文件定向回归分别通过，共111项3377断言；UI／Desktop typecheck通过。整合时两份旧断言仍要求版本后缀，已按用户新确认的名称规则同步，原结果读取、未知状态与来源隔离断言保留。原[工具详情浏览器夹具](../test/native-live-tool-aggregation-browser-runner.fixture.ts)的 `tool-details` 在亮色1280px／暗色780px完整通过，逐步观察展开→Home／End→动画结束后的差异完整尾行、Shell手动阅读／继续跟随、11种结果与审批拒绝的hover／键盘／原因展开；1808帧与隔离阶段真实裁切、后续滚动等待和警告色失败的原没有删除相关断言或放宽时限。MCP名称另核准确版本／hash、缺来源降级、换会话迟到隔离与同节点展开保持；这里的本地桥接／数据端口测试不代证真实外部MCP、完整安装版Electron或其他平台资格。Web行为及执行授权边界未改。本机原始证据已缺失。
[Native 工具适配](../src/native-tool-messages.tsx)从原定义识别 MCP 远端工具、技能加载及独立的子 Agent 创建／计划审阅。目录、连接、资源、提示和来源名称不成为 MCP 摘要证据。原图像回执及已核实的历史复看结果提供有界展示事实。后台 Shell 沿准确启动回执取得所属 Job 身份。Job 可能没有独立 Run，但必须与原启动工具的 Store、Session 和父 Execution 一致。活动视图观察到准确 Job 结算时，定向核对同一回执，保持工具行、已读命令和开合。长期运行的 Job 结算后可能离开最近 200 条执行投影；[Main](../electron/native-caller.ts)将原 `execution.finished` 事件与当前读取下已经核实的启动回执匹配，在覆盖该事件的同选中范围内传有界提示。提示只唤起原回执的准确只读复核，不把投影缺席、事件或退出未知当成已核实结果，不重新分页已经核实的命令。冷历史也沿原 Job 核对，封存副本不补入它之后的结算。只有成功与可核实非零退出进入摘要。后台受理不等于完成。可验证的读取或停止回执归并至原命令卡片，原始记录及异常回执仍保留。[Main 工具事实](../electron/tool-message-fact.ts) · [元数据回归](../test/native-tool-messages.test.ts) · [活动结算回归](../test/isolated/native-tool-messages-dom.test.tsx) · [共享 UI 摘要](../../../packages/ui/README.md)

[工具呈现](../src/native-tool-messages.tsx)按稳定定义ID决定已知工具名称，名称不依赖定义版本白名单；`glob@3/search@5`及后续未知版本继续显示“查找文件／搜索内容”。结构化结果、Shell操作、问答归属和特定探索分类仍按准确受支持版本判断，未知版本保原结果阅读，不从友好名称推断权限或终态。[元数据回归](../test/native-tool-messages.test.ts)及[真实组件DOM回归](../test/isolated/native-tool-messages-dom.test.tsx)覆盖旧版、当前版和未登记的999版本；完全未知ID继续显示原工具ID，但常规名称同样不附加版本号；准确版本仍保留在原始记录与内部格式核验中。取舍见[连续工具呈现Note](../../../.agents/notes/implemented/bug-fix/2026-10-25-native-contiguous-tool-aggregation.md)。

2026-10-25，Windows x64／Bun1.4.3，`d33ac7cec`加名称修复：上述两份完整回归43项1523断言、Desktop typecheck与文档检查通过。隔离生产组件页面逐步观察当前版本→模拟999版本→结果保存→切回，逐项名称始终可读；未知格式保留通用动作摘要，不套用旧结构。该页面没有连接用户数据、Service或真实工具，不代表完整Electron或权限流程资格。版本升级的明确用户确认规则归[根AGENTS](../../../AGENTS.md)，本轮不继续升级工具版本。本机原始证据已缺失。

Native 对 `web_fetch@1` 沿准确版本表投影“读取网页”及网页图标；Main 的 [tool-message-fact](../electron/tool-message-fact.ts)只从唯一、同来源、完整的原调用提取 `url` 到既有有界 `target` 字段，缺失、冲突或未来版本不借结果标题补目标。[metadata 回归](../test/native-tool-messages.test.ts)核这条边界。实际展示由[共享工具 owner](../../../packages/ui/README.md#原桌面展示层)负责：网站／路径省略查询等敏感部分，成功不展示网页正文，失败只将具体工具行标红、聚合标题保持普通颜色，原异常仍可单独展开。已保存且能匹配原调用的批量回执沿同一只读路径投影按页结果，桌面端仅接收限长的序号、结果和安全原因，不接收正文、原 URL 或摘要；缺少可验批量回执时保留原展示。展开或重开不触发网页读取。仅改变读取与呈现，不修改普通 Tool、授权、网络超时、结果或模型正文。Native DOM 与原 long-group 浏览器 fixture 沿相同生产组件核准入事实、逐项开合、成功正文缺席、失败标题颜色和真实异常阅读；测试只在隔离夹具中开启，不添加普通客户端调试入口。

工具阅读区启用共享 ScrollArea 的纵向边界交接：内层仍能滚动时保留原生滚动，到顶／到底或没有溢出时交给最近可滚动祖先。2026-10-25，Windows x64／Chrome155.0.8059.85 的[长聚合浏览器夹具](../test/native-live-tool-aggregation-browser-runner.fixture.ts)在亮色1280px与暗色780px通过原内部滚动、长异常全文、键盘、开合及新增上下边界断言；实际逐步观察内层→外层→反向回顶，输入区保持固定。无页面错误。该页面消费生产组件和隔离 NativeBridge，不代证完整 Electron 或其他平台。输入／Native DOM 与共享 UI 的五文件定向组合130项通过；追加来源隔离与卸载监听清理后，Native输入83项及滚动文件3项分别复验通过。Agent、UI、Desktop类型、定向Biome、文档、统一边界和测试归属检查通过；Biome保留输入测试原有两项字符串拼接提示。本机原始证据已缺失。

[工具消息适配器](../src/native-tool-messages.tsx)为准确 `task.spawn`／`task.follow_up`／`task.message`／`task.events`／`task.list`／`task.interrupt` v1 提供可读标签；已知定义的未知版本仍保留可读名称，但不沿用v1结构化解释。创建／追问工具终态只表示这次调用结束，不将其当作 child 业务完成。现有准确授权投影继续优先人工 pending，批准与执行效果分开；[工具 DOM 回归](../test/isolated/native-tool-messages-dom.test.tsx)验证新标签及未来版本保守展示。

[六工具真实窗口门禁](../test/isolated/native-collaboration-bundle.test.ts)使用 source-free macOS Electron、真实 Service/Runtime/SQLite 和隔离 mock Provider：普通父轮结束后两个 child 独立待批，只批准 A 不执行 B；稳定 A Session 续接到新 Run，旧 A 答复和旧卡停止均拒绝且不改投 A2，批准 A2 后只产生它的效果；准确停止 B 后迟到批准无效果，冷重开零 Provider 重放。实际 1 项通过，15 次 Provider 请求，原进程退出及候选独占 lease 均核实。审批只在准确根 Session/Run 的活动交互时隐藏主输入；child 待批仍保留原卡和父输入。[DOM 回归](../test/isolated/native-interaction-composer-dom.test.tsx)保留原根审批入口。本机隔离窗口证据不表示付费 Provider 或 Windows/Linux 资格。

2026-10-20新增[普通Native真实模型runner](../../../tests/e2e/live/model/collaboration-native-window.live.ts)与[私有driver](../test/live-collaboration-native-window.fixture.ts)，构建常量 `testDiagnostics:false`，通过普通读取范围确认、权限菜单选择accept_edits、原输入框及两张准确child审批卡完成一批一拒。原freeze2三个独立样本共23HTTP均200，窗口、SQLite与文件效果相符；普通冷重开零新增Provider/Run/Execution/Command/Source/control，两窗口均正常退出并确认清理。流级usage保持null，canonical Model usage独立记录，不混算为每次HTTP已知。这组历史样本没有运行稳定child第二轮，不能借旧mock窗口补齐付费范围。

后续freeze6在同一真实默认策略下新增同child两轮的普通窗口子集，非Markdown输入4354项，摘要 `86836fc2853e98165887dfb0b5c6a19264e280bfd161e40c2b1eec3abd987b17`。三个新样本各12HTTP、共36HTTP均200，U01、U02可达子集与冷U03子集全部通过。原A/B两张Files卡完成一批一拒后，普通UI切换会话再返回，准确继续原工作；先展开父 `task.follow_up` 完整审批请求核对A与新C目标并只批准一次，再对同A第二轮的新C Files卡单独批准。每例恰有四张Interaction、两个child Session、三个carrier；A保持同一Session并使用两个不同Run，旧卡目标、答案及原carrier元数据保持，旧审批控件已移除。父委派批准不代替新C文件批准，实际A/C字节匹配、B零派发且文件不存在。每份主窗口及冷窗口均正常退出并确认清理，冷读零新增Provider、业务或Source。物理HTTP usage仍未知；36份canonical Model usage另行核对，合计input 133951/output 10448。该U02子集没有提交迟到旧答案或旧停止请求，也未覆盖断线重连、Job report关联、冷Service恢复或其他平台；旧控件移除不能代证服务拒绝迟到请求。准确版本、manifest、保留失败、独立核验与69/80逐项范围归[真实用例记录](../../../tests/e2e/live/model/collaboration-v1.1-cases.md)。

子详情 reader 仅返回已封存 carrier／Store／rootWork 内的准确 Run 与有限 execution.authorization DTO；renderer再核出处，唯一活动 Run 的人工 pending 优先显示“等待你的批准”，不能从 waiting 状态推断授权。打开准确 A 子详情读取该状态、再返回父输入也由上述真实窗口核实。未取得准确控制 DTO 的旧缓存保原生命周期，不伪造审批状态；同一稳定 Session 的旧卡仍绑定原 carrier。

[NativeToolMessage](../src/native-tool-messages.tsx)直接消费原 [ToolActivity / ToolRow](../../../packages/ui/src/desktop/ToolActivity.tsx)，保轻量工具行、状态、箭头和结果展开。历史 Message 的 complete 只表示消息完整；[Main metadata reader](../electron/tool-messages.ts)按已读 Message 的唯一 source Execution GET，核原 Store／Session／Run、tool kind、终态、result outcome 和完全相同的 content。每批最多32项，完整已读历史不限于 View 近200项；首次完整元数据未齐、明确不匹配或格式不支持的条目整条隐藏，不先显示只有标题的工具行，也不借原结果推断目标。曾完整核实的工具按原会话保留只读展示缓存；普通刷新或返回仍在8项非活动会话缓存内的页面时保留原行、展开正文及阅读位置，重新核实时不恢复操作资格。缓存边界绑定 bridge、generation 与 Store，明确冲突撤销对应旧行。只有用户逐项展开才挂载原正文及其读取控件，不先将原结果 JSON 显示为消息正文再替换。[回执渲染回归](../test/isolated/native-tool-receipt-render-dom.test.tsx)直接使用 NativeDesktop，核展示信息未到、读取失败、未知／未来版本及不支持格式的准入边界和切会话清理。metadata close、切会话、detach 或 history epoch 变更只释放所属 GET，不停止、重做或恢复工具执行。同一阅读身份的普通事件刷新暂清 controller snapshot 时沿 Main 已验证 lastView 保留只读观察；明确选择、reset 或 Store 变化仍撤销旧范围。

Native 将 Tool 的 `planned` 映射为 UI `queued`，将 `dispatching` 与 `running` 映射为 UI `running`。各工具行只显示动作和描述，每条 Trace 的运行效果由链内最近启动且仍在执行的工具承接。状态沿无障碍标签和原位详情可读，审批状态使用共享盾牌图标提示。自动审批未通过保留警告色，真实失败保留异常色。Shell 展开区显示命令、原轮次的模型输出段和结果。新回执复用保存的 `content`，旧回执核原调用和模型预算后复用 Agent 的输出裁剪。Main 在 `toolMessages.list` 核验原执行、消息身份和 SHA-256 时一并准备延迟 Shell 输出。批次超出 IPC 预算时拆分批次，每条工具的输出全文一次交付。可核实的原失败原因显示在输出区下方，输出无法读取时显示「无法读取已保存的输出」。其他延迟正文继续沿 `messages.text` 读取。[回执 DOM 回归](../test/isolated/native-tool-receipt-render-dom.test.tsx)覆盖空输出失败、已保存输出及不同工具的独立披露。

Main 仅在原 Message／Execution 身份和结果完全匹配、原状态 failed、`authorization.dispatched=false`、Core `adapterAttempted/dispatchCommitted=false` 且准确刷新 code 与 content 一致时投影只读 `decisionRefresh`。Native 适配为中性的 `not_executed`，显示上下文／工具信息已更新、此次未执行；聚合标题不追加状态计数，逐项状态仍区分此次未执行与真实失败。持久 ledger 不被改写，冷历史复用相同核验；缺证明、实际派发失败及伪造 details 均保原事实。[Main](../test/native-tool-messages.test.ts)及[DOM](../test/isolated/native-tool-messages-dom.test.tsx)验证四项重新评估与一项真实失败混合时保留各项准确状态。

Files等工具目标仅展示同一原来源／Run、结果之前且已读历史中唯一 Model call 的请求字段；重复 callId 不建立执行关联，有歧义不补目标。Shell原命令另沿下述确切Tool输入投影。请求文本不证明实际文件变更，也不授予打开文件资格。成功 Files 路径按钮仍沿独立原 receipt／观察 ID；Files read 的当前版本5与保留版本3、4均核原 baseline；write 支持保存版本2与当前版本3，edit 支持版本2。未来版本不沿旧格式推断路径或打开资格。文件读取失败行内保留简短状态，点击该工具展开完整异常原因；不附行内错误预览，也不提供文件打开动作。

已退役的 Files 目录／检索、专用外部文件、Skill Workflow 和 Validation 工具不再拥有专属名称、目标提取、探索分类或文件产物展示映射。历史工具消息仍按原 ID、状态和完整原结果通用显示，旧参数不补默认目录，也不取得文件打开或预览资格；原 Execution、Message、Evidence 和导出不改写。[Main 回归](../test/native-tool-messages.test.ts)、[文件结果回归](../test/native-file-changes.test.ts)及[原组件 DOM](../test/isolated/native-tool-messages-dom.test.tsx)核旧记录通用回退，现役 Files、Shell、Skills、计划及 MCP 沿各自已知定义展示。

执行中的工具行只来自当前 Store、所选会话活动 Run 的真实 tool Execution，与同 Run 的原结果消息接管；旧 Store 恢复记录不遮掉新工作。停止申请尚非终态时明确等待结果，视图不可核实时保留原记录并后台重读，普通界面不追加“上次确认状态”。Shell execute/launch/read/wait/stop 显示各自实际操作；已知`shell.execute@1`也沿原工具输出卡呈现，启动受理不表示后台Job已完成。原命令卡片仅观察同一 Job；手动停止仍在「后台执行」，不增加聊天卡片按钮，也不改输入框的停止回复。未知定义或版本保原 ID／version 和可展开原文，不借旧 UI 同名分类解释未来结果。

Shell卡片按用户参考图采用终端图标、实际状态与单行省略命令的工具行，展开后复用共享CodeBlockHeader／Content／Footer：带`$`的命令在Header内保留换行并最多展示两行，沿原CodeBlockCopyButton复制完整原命令；Header无下分隔线，聚合／输出的滚动边缘沿真实viewport使用shadcn的scroll-fade-y；仅输出区滚动，右下角结果固定在Footer。外层工具标题预览限制512个UTF-16单位；独立输出viewport最高256px，当前400px聚合内按剩余空间限为252px，列表间距仍为0，结果保留在底部。输出视口统一处理文本提交与尺寸变化。手动上滚即保留阅读位置，滚回底部恢复跟随，底部计算容许 1 px 的取整误差。命令头高度最多容纳两行命令，输出保持独立滚动区。`shell.read`按返回items顺序保stdout／stderr交错，不按流名重新排序；仅已验证的真实Job成功显示勾号；正常成功只显示成功，不追加退出码，非成功结果继续显示实际退出码，截断及部分输出提示保留。launch已受理、wait超时且仍在运行、stop请求尚待结束分别显示，未知、超时、失败与部分输出不冒充完成。审批原因在卡片内去重展示，不在工具行追加正文；已有部分输出的失败／未知仍保完整异常记录，未核实的最小Shell事实不冒充受理或停止成功。Shell局部inline-size containment阻止长命令将Radix的table内容wrapper撑宽，窄窗口的卡片和箭头仍在原阅读列内。

原命令卡的[读取／停止归并](../src/native-transcript.ts)使用 Main [验真的工具回执](../electron/tool-message-fact.ts)：原 Store／会话、数字句柄、Job 与原启动执行必须一致。读取页按原 Run 和输出游标连续拼接；缺页、不能绑定或失败的工具回执不消失。停止不消费读游标，不以请求已受理冒充进程已停止；遇到停止与自然结束并发时保留原 Job 的自然退出或未知状态。已有卡片展开和输出位置不因读取页或状态接替而重新创建。

展开时，[原命令日志](../src/native-conversation-shell-output.tsx)用现有 [Job 输出分页](../electron/job-output-reads.ts)读取同一选中会话的原 Job。Main 只对当前权限可读、已核实的 Job 转发 [Store 输出／终态事件](../electron/caller/observation.ts)作为范围化失效提示，不从事件推演日志。客户端对每张展开卡仅允许一个在途读取与一个合并后的后继，按一致水位校验并替换日志快照，不重复拼入模型读取的预览，不新增定时轮询或模型请求。关闭、切换或读取代次改变释放监听及在途读取；尚未建立可核实的原输出路径时，保留已有回执预览。 [事件与生命周期 DOM 回归](../test/isolated/native-conversation-shell-output-dom.test.tsx) · [原卡与停止回执回归](../test/isolated/native-tool-messages-dom/collaboration.cases.tsx)

Main沿既有`toolMessages.list`的`commandOffsets`读取命令分片；新增可选`executionIds`，只允许与非空`messageIds`二选一，单次1–32项。运行中读取仅核当前scope已观察、同Store／Session活动Run中的Tool，再GET确切Execution及其原toolInput；known Shell@1从该原输入显示命令，不等待Model或Tool执行完成。已保存receipt同样核唯一原Execution与准确callId；有可见原调用时仍要求唯一、canonical定义及command／key与Tool输入一致，冲突不回退。Model尚未完整、未加载或公共预览省略调用，不再成为准确Tool输入可读的前置；普通Tool的parentExecutionId可为空，不能将其当Model来源。命令分片按UTF-16 offset在码点边界续读，每片JSON转义后UTF-8最多8KiB，命令本身最多262144码点，单批另设512KiB命令预算；原ask／images等元数据预算保持。fact的inputSource绑定原Store／Session／Run／toolCallId，renderer核read范围、准确Execution与定义、连续offset及字节预算，拼齐前仅给明确摘要，失败保已核兄弟项与原记录入口，不增IPC方法、正文reader或执行能力。

仅原receipt、准确Execution的结果content与structured details完全一致，且引用的Job符合原Store／Session／id、builtin.shell与shell.command@1时，Main／renderer才投影真实状态、输出、退出码与完整性；未来版本或畸形结果保原文。实时最小DTO不携大命令，metadata读取只影响对应项。原Execution与当前未封存的唯一同来源receipt共享Store／Session／Run／Execution构成的presentationKey；Conversation、逐项React key与阅读缓存共同使用它，避免live→receipt→metadata接管时卸载卡片或关闭详情。跨来源与封存记录不借此别名，原消息ID继续负责metadata、正文reader及文件／子Agent操作。metadata未到的已展开Shell保同一卡片和读取提示，不先闪原JSON再切卡片；无法核实时在同卡内保原记录。

`useNativeToolMessages`把实时输入与已保存receipt放在同一读取生命周期中，liveToolMessages只补准确命令／摘要，不用metadata旧status或approval覆盖当前View。queued、审批中、等待人工及执行中均可显示原命令；receipt接替前只沿同原Store／Session／Run／Execution／callId保留已核输入，不借状态、结果或控制权。匹配调用声明变化仍触发所属项重核，后来出现冲突先撤旧资格；Main与renderer都先统计同来源的所有匹配调用，再核唯一调用的完整性与格式，未完成或unsupported调用不能被过滤掉而隐藏重复冲突。重核回复不得恢复仍有冲突的命令；不按正文、思考或无关Model刷新重复读。实时命令分片期间若工具列表变化中断读取，未收齐项从首片重新读取，已收齐兄弟项继续复用缓存。补核失败仍保原记录和显式重试，不无限重读或借旧事实恢复资格。旧会话直接按原receipt读取，冷重开不需要重新提问、执行命令或保有live View。

子Agent只读详情不借主会话`executionIds`读取子范围，而在原`background.child.open`已核exact-child快照中附可选`presentation.liveTools`，复用原64KiB快照分页。Main对live及已保存Shell命令收齐8KiB片段，额外命令累计编码预算512KiB，超额仅保明确摘要、不提供全文复制。receiver核原child Execution、inputSource、定义／状态／revision与完整命令预算；拒绝foreign、future、partial及结果权限字段注入，快照刷新全量替换，已到receipt不重复挂live输入。共享liveToolMessages只补输入，原View审批／状态、目录／控制DTO、读取lease与逐项展开身份保持。

同一 Run 中连续的所有工具调用共用聚合，不以只读分类、Shell、定义版本或 metadata 是否到齐决定分组。`desktopTranscript` 为原 Run 的 Tool 消息提供分组身份，`groupNativeToolMessages` 再以 Run 和可读消息边界稳定该身份；第一项即使用聚合壳。Execution 已结束而历史回执尚未到达时保留该工具项，回执逐项或乱序接替、原 Execution 移出 View 近200项以及 metadata 补齐均不更换聚合容器与阅读开关。名称、状态、文件打开与子 Agent 导航仍分别核原身份，分组不补执行或权限事实。[native-presentation](../src/native-presentation.ts)仅将`firstOutput=tool_calls`、当前预览为空、没有body或`contentBytes=0`且格式受支持的无附件模型声明投影为`presentation:hidden`；Conversation不让它形成可见行或分组边界。主View中的工具可以先于历史Model complete更新到达，该交接不再把原聚合临时拆开。非零body的空预览不设置此hidden标记，仍按原body reader合同处理；unsupported、附件、压缩和后来实际正文保持各自原展示。新阶段独立默认收起，展开后保每项原阅读入口；元数据未到的项逐项主动展开才挂载原记录，准确子 Agent carrier 仍直接打开原详情。未知版本的原始结果不进入收起标题。未核实只约束对应项；同组已核实的文件打开、交付文件和 PDF 页继续消费自己的原读取资格，不因兄弟工具缺 metadata 而撤下。摘要按已识别工具的动作去重组合，例如“编辑文件读取文件运行命令”，直接拼接动作，不加“了”或顿号，不显示总项数或成功完成计数；未知工具只概括为“使用工具”。标题后不追加数量、状态或异常文本；展开后的聚合整体最高400px，32px标题以外的列表最高368px并在内部滚动，列表项之间的纵向间距为0。聚合、工具异常／原始详情、Shell与文件差异沿共享ScrollArea真实viewport滚动并显示scroll-fade边缘提示，原region／键盘阅读与Shell跟随事件保留，PRE不再独立滚动；交付文件历史文本也沿共享viewport展示，原480px上限、分页字节offset与reader关闭保持。非工具区域沿原组件。执行失败或审批未通过的完整原因，只在点击对应工具展开后显示，列表和长详情支持键盘滚动。摘要不切换成最后工具的名称／路径；重新评估不计完成，失败、取消和结果未知分别保留。[运行期聚合 DOM](../test/isolated/native-live-tool-aggregation-dom.test.tsx)覆盖这些交接、手动阅读和身份隔离场景。

2026-10-25，用户认为Shell阅读区偏矮，聚合总高上限从240px提高至400px；共享变量得到368px列表与252px组内Shell输出，列表间距0、多行Header、原生scroll-fade及手动阅读保持。成功Footer不再追加退出码，失败仍显示实际退出码，超时／未知与截断等事实保留。共享工具／页面两整文件37项／1088断言及UI／Desktop类型、定向Biome、文档检查通过。生产组件／编译CSS的Chrome155在浅1280／深780px全过程检查高度、首尾渐隐、手动暂停／滚到底部恢复、开合、完整输出及Diff尾部与11状态矩阵；实测400／368／252px，成功为“成功”，失败为“失败 · 退出码7”。采集3707样本／1036帧，页面错误0，已人工复看两类终态截图；此前240px及成功退出码0记录仅描述调整前版本。本次为隔离生产组件验证，未重跑完整安装版或模型执行。本机原始证据已缺失。

2026-10-25，后续按用户要求补齐执行中命令、精简已批准状态，并调整完整多行Header。Main／Native工具与transcript三文件58项／1829断言、子详情两文件35项／298断言通过；最终共享工具／页面／阅读缓存三文件在新UI下复跑39项／1094断言通过。UI／Desktop类型、定向Biome、文档、边界、测试归属与diff whitespace检查通过，未变的身份／权限链验证按原范围复用。Chrome155实际组件／编译CSS与Main reader在浅1280／深780px核实时排队、自动及人工审批、执行、receipt接替、旧会话冷重开，17.9KiB多行命令始终保完整；匹配Model后到不额外GET，真实冲突与失败显式重试保持。已批准仅用14px盾牌勾，hover／真实Tab与Shift+Tab／Escape说明开关不改变展开或几何。最终Header无下边框、原始换行完整可见，输出单独滚动；不再有回到最新输出按钮，手动上滚停跟随、滚到底部恢复。聚合240px、列表208px及输出92px保持，超长Header、输出与结果末端均可滚读。原生scroll-fade-y在实际viewport测得首部仅尾fade、中部双端、末端仅首fade；五行Header高118px，输出滚动不移动Header。最终证据该组原始记录共7240样本／2537帧、6窗口组合，浏览器错误／工具外逸／横溢／嵌套按钮均为0；后两份功能未受最终1px分隔线删除影响的范围复用，不把旧单行Header／回最新按钮记录当当前行为。已人工复看原生740×408深色卡片、审批提示与关闭、长命令尾、冷开结果。对用户旧窗口核实10:14旧Main缺命令传输字段，用户重启新Main后确认同一原会话恢复，不需要重新提问；此实际确认不外推完整安装版或全部模型时序。本机原始证据已缺失。

2026-10-25，用户实际发现Shell命令缺失且正文停在JSON。对截图对应的已保存Tool／Model／receipt做只读复播，确认命令及输出存在，原调用完整时生产Service投影与Main核验可恢复命令和Job成功；Model仍incomplete时只返回最小Shell事实。旧缓存没有随原Model补齐重核。新增[Native工具DOM回归](../test/isolated/native-tool-messages-dom.test.tsx)经Shell factory、canonical Model surface及真实NativeToolMessages，覆盖同receipt补核、原卡／展开、无关刷新、调用冲突撤资格、失败后显式重试、兄弟缓存与缺来源／未来版本。浏览器旧 hook 先复现同样失败：Model完成后仍只读一次metadata，Header仅Shell、正文JSON、结果未提供。修复后Chrome155浅1280／深780px验证共采集1214样本／549帧，均恰两次真实Main metadata读取；第二次补齐命令、正常输出、成功与退出码0。手动Home后Tool及ScrollArea viewport保持原节点、展开不变、scrollTop为0，补核不闪回读取提示，聚合及输入区位置稳定，回到最新可读完整尾部；页面错误、工具外逸和横溢均为0，已人工复看深浅阶段截图。此前固定Header／240px上限及其他状态证据在未变范围复用；本次补足了旧九场景始终先备齐Model call的时序缺口。此为只读实际记录复播及隔离生产组件／metadata producer验证，未外推完整安装版或真实模型执行资格。本机原始证据已缺失。

本次迟到调用修复的Main metadata、Native工具DOM及Native transcript DOM三个整文件56项／1713断言通过，其中真实producer新case先红后绿，最终43断言覆盖补核及失败边界。Desktop typecheck、定向Biome、文档结构／影响、边界、测试归属与diff whitespace检查通过；共享UI及Main／Job来源门禁没有变化，既有对应范围证据复用。

2026-10-25，按用户Shell参考及后续固定命令Header要求完成本轮卡片调整。macOS arm64／Bun1.4.2当前工作树：`bun test`沿共享工具聚合／页面／阅读缓存三个文件39项／909断言，Native工具／回执／运行期聚合三个隔离文件分别执行34项／775断言通过；Main原命令来源、分片与Job证明沿本轮先前67项Native相关测试中未变范围复用，UI／Desktop类型、定向Biome、文档、边界与测试归属检查通过。实际Chrome155沿生产组件及编译CSS在浅1280／真深780px核独立与聚合卡：Header32px，输出Home／回到最新前后Header完整box不动，原命令DOM全文准确且仅在Header，完整命令的复制控件可用；独立卡片宽740／529px，卡片、命令和箭头均不被裁切。输出自动跟随、手动保位、完整尾部、11种操作结果、240px聚合／208px列表／92px输出与13pxFooter通过。采集2776样本／639帧；Native审批精准复验采集570样本／249帧，拒绝原因仅一次，metadata等待无原JSON闪现，live→receipt→facts保持同节点、展开及卡片。其余8种Native操作／大命令分页沿用之前回归中未受影响的断言；修复前观察到 DOM 卸载及展开状态丢失。最终两份报告页面错误0；人工复看宽窄独立成功、深色聚合尾部、等待超时及Native等待→拒绝截图。此前独立窄卡内部裁切未被document overflow捕获，已增加viewport与row／card／arrow实际边界断言；不将旧4XeWpS图作为最终固定Header资格。此为隔离纯UI及真实metadata producer／受控bridge验证，未外推完整安装版或真实Service模型执行；测试岛未接宿主clipboard，不声明本轮实际系统剪贴板验收。本机原始证据已缺失。

2026-10-25，用户将聚合整体上限从200px改为240px。沿共享高度变量同步得到208px列表、176px长异常／diff区域与100px聚合内Shell区域，列表间距保持0。生产组件／CSS浏览器在浅1280／深780px实测整体240px、列表208px、row-gap为0px；滚轮／thumb／键盘、首尾fade、长异常尾部及Shell／diff完整输出通过，审批矩阵复用前次证据。该组原始记录共4423样本／1848帧、页面错误0；定向Biome、文档检查及diff whitespace通过。以下200px记录仅描述此前版本。本机原始证据已缺失。

2026-10-25，用户再次将聚合列表项纵向间距从2px改为0。沿现有浏览器夹具定向复验几何、滚动与长详情，浅1280／深780px实测row-gap为0px、整体200px、viewport168px，滚轮／thumb／键盘和首尾fade、异常长尾可读及开合选择保持；审批矩阵沿前次证据复用。采集3063样本／1299帧、页面错误0。定向Biome、文档检查与diff whitespace通过；以下2px记录仅描述此前版本。本机原始证据已缺失。

Chrome生产组件／编译CSS在浅1280／深780px核工具聚合200px、viewport168px、列表2px；滚轮、Radix thumb拖动、PageDown／End作用于实际viewport，首／中／尾的fade实测分别为仅尾部／两端／仅首部。采集8232样本／3440帧，覆盖长异常、完整尾部、13px状态矩阵与逐项开关。CSS长度百分比按实际viewport计算值解析，不用parseFloat误读min/calc。隔离生产SessionPage／ToolActivity／FileDiff测试岛另采集1286样本／516帧，核Shell跟随、手动保位／回最新、diff纵横滚动与末端；曾捕获聚合内256px Shell区域被168px外层裁尾，最终聚合内Shell区域按剩余空间限为60px，独立输出仍256px。真正深色测试岛截图核背景25/25/25、侧栏36/36/36，旧NEYR8D仅作为亮色几何记录，不计深色资格。原混合工具／390px过程的JfC6cU为3889样本／1599帧，空Model交接的1G0sRc为646样本／271帧，分组、选择、正文reader、阅读位置与输入位置均保持。四份最终记录页面错误0；人工复看长异常、Shell和diff尾部。此验证为受控bridge或纯UI测试岛，未外推完整安装版、真实Service模型执行或其他平台资格。本机原始证据已缺失。

2026-10-25，用户将聚合整体高度改为200px、组内列表项间距改为2px。共享CSS通过`--tool-aggregate-max-height`约束总高，保32px标题与168px内部列表；长异常详情同时缩至136px可滚动区域，避免原320px详情超出新的阅读窗口。生产NativeDesktop／编译CSS的浏览器夹具在浅1280／深780px实测整体200px、列表168px、row-gap为2px，36项内容内部滚动；长失败与审批原因均能键盘End读到尾部，逐项开关、聚合重开选择和11种审批状态继续通过。采集5732样本／2777连续帧，页面错误0；人工核列表及长原因尾部截图。定向Biome、文档结构与影响检查通过；以下450px记录仅描述调整前的原版本。本机原始证据已缺失。

2026-10-25，按用户要求精简工具审批状态：确认未派发的自动／人工拒绝及审批中停止不再附加未执行或重复停止，等待人工不在Shell详情重复；工具行附属状态统一13px辅助色，实际失败、超时与结果未知继续独立保留。共享工具／页面两整文件34项／787断言、Native工具整文件12项／180断言通过，UI／Desktop类型、定向Biome及文档检查通过。生产NativeDesktop／编译CSS的Chrome隔离bridge在浅1280／深780px核11种审批与执行组合，各自观察普通、悬停与展开过程；浅色辅助／异常色分别为rgb(102,102,102)／rgb(161,62,62)，深色分别为rgb(181,181,181)／rgb(224,161,152)，附属状态均13px，悬停和展开不改变其字号与颜色。采集5754样本／2786连续帧、页面错误0；标题无附加状态、无嵌套按钮和横向溢出，450px总高／418px列表、键盘滚动、异常长尾阅读与逐项开关保留。人工复看拒绝、等待和已批准后真实失败及两类独立未知截图。Native shell.launch不命中旧shell_execute输出组件，因此Shell footer去重由共享UI矩阵覆盖，不将该浏览器分支未命中当作资格；此验证未覆盖安装版或远程真实模型。本机原始证据已缺失。

2026-10-25，按用户要求收敛聚合高度与异常阅读：标题仅保留动作、图标和箭头，不附状态或数量；失败读取、写入、Shell、未知工具与审批未通过的原因改为逐项点击展开。共享聚合／页面两整文件33项／489断言，Native运行期聚合／工具／回执三整文件31项／722断言，原轮次整文件22项／373断言均通过；UI／Desktop typecheck、定向Biome、文档、统一边界与测试归属检查通过。Chrome155的生产NativeDesktop／编译CSS隔离bridge在深浅1280／780px下核36项长列表，整体450px、列表418px；PageDown／End可读后续工具，长失败与审批原因的末尾均在对应详情聚焦后可见，聚合关闭与单项关闭均不泄漏原因，重新打开保留原阅读选择。采集1426个样本、672张连续帧；1280／780／390px混合工具另采集3917个样本、1607张帧，聚合标题无附加节点，工具不外逸、节点／阅读／输入位置稳定，页面错误0。窄窗逐帧曾捕获箭头旋转时越界1.76px，补足旋转边距后原断言通过。空Model交接沿本轮原记录的630样本／263帧复验，无分组或正文读取回退。人工核长列表、两类完整异常尾部及窄窗过程截图；此证据不外推为完整安装版、远程真实模型或其他平台资格。以下旧证据仅说明各自原版本与范围。本机原始证据已缺失。

2026-10-25，macOS arm64／Bun1.4.2，`bfdb6a273` 加本次连续工具聚合工作树：对运行期聚合、原轮次、工具适配与回执渲染四个完整 DOM 文件执行定向 `bun test ./apps/desktop/test/isolated/<原文件>`，51项通过；其中 Core compression 用例的本机 port0 绑定曾报 `EADDRINUSE`，单独复跑通过。导航新增混合组 carrier 与原完成子详情两项通过；导航全文件另两项 owner warning 文案断言在 `git archive HEAD` 基线上同样失败（预期“执行状态待核实”，实际“运行中”），未改断言。新回执回归核永久未核实兄弟项不会撤下准确文件按钮与已展开交付、失败读取没有文件动作，元数据接管保同一 DOM。UI／Desktop typecheck、定向Biome、文档、统一边界、workspace及测试归属检查通过。

动作摘要更新后，UI相关两文件27项及Native聚合／工具／回执、问答和子详情定向33项通过，UI／Desktop类型与文档检查通过。同日执行 [连续工具浏览器 runner](../test/native-live-tool-aggregation-browser-runner.fixture.ts)，以真实 NativeDesktop 与生产编译 CSS 在 Chrome155.0.8059.86 的浅色1280px、深色780／390px检查首项、七类混合工具、旧Execution移出View、回执／metadata接管、开合、失败／取消／unknown、完成及缓存返回；1721个RAF采样、1580张连续过程帧，页面错误0，活动聚合节点、收起位置／高度、滚动和输入位置均保持；动作摘要可自然变宽，标题省略显示且展开箭头完整保留，没有组外工具。人工复看首项、缺View回执、混合失败与窄屏缓存返回。证据 原记录；390px保标题及开合，完整状态可通过标题提示与可访问名称读取。此夹具的 fileTargets 为空，文件操作／交付资格由上述独立 DOM 回归覆盖；PDF的原读取与权限合同未改，本轮没有新做混合PDF窗口资格。未运行安装版Electron、真实模型或其他平台。本机原始证据已缺失。

2026-10-25，按收起状态重新排查：旧夹具没有流式Model消息，并未覆盖View中的工具先到、历史仍是空incomplete Model的交接。新版[浏览器runner](../test/native-live-tool-aggregation-browser-runner.fixture.ts)增加`KITE_AGGREGATION_SCENARIO=model-handoff`，覆盖无body和明确body0两类工具声明，以及非零body的空preview。`KITE_AGGREGATION_BASELINE=pre-empty-model-fix`只在隔离构建移除新增hidden投影，未回滚共享源码；修复前 原记录 中36个Mutation／RAF／task样本出现两组→一组，工具B曾暂时在原聚合下方独立显示。修复后 原记录 的645个样本、270张连续帧保持一组与原summary／标题／箭头节点，选区、阅读位置和输入位置保持；实际非零body经原SHA／字节／IPC reader显示正文，等待既有渐显结束后的截图确认完整可读；等待只属于测试观察，不增加生产延迟。新增同步Mutation和直接RAF采样后，1280／780／390px原混合工具三场景另3877个样本、1593张连续帧通过，页面错误0，证据 原记录。人工对照查看两组闪现、修复后收起交接和正文reader截图。本机原始证据已缺失。

本次共享聚合、思考轮次、回复状态和阅读滚动四文件49项，Native运行期聚合与原轮次两个完整文件33项均通过；Native整文件含真实Core→HTTP回归，沙箱内port0绑定报EADDRINUSE后在允许loopback的沙箱外完整复跑通过。UI／Desktop类型、定向Biome、文档和边界检查通过。浏览器仍为生产组件／编译CSS与受控bridge，不外推为完整安装版或全部真实模型时序；本次未改工具源Model DTO或工具排序合同。

2026-10-24，搜索定义 v4 复用同一探索展示，v2/v3 历史继续可读。[运行期聚合 DOM](../test/isolated/native-live-tool-aggregation-dom.test.tsx)逐阶段核 v3/v4 搜索＋读取从派发、settling、延迟回执和 metadata 接管保持同一节点与展开状态。同日 macOS arm64／Chrome155.0.8059.86 的隔离生产组件浏览器夹具已改用真实 v4 搜索定义，六组阶段覆盖两种 metadata 顺序、初次／切换、深浅主题、4／40轮及缓存返回；733张过程帧和171个正文可见 RAF 采样均通过原节点、顺序、几何、滚动及输入位置检查，页面错误0。人工核延迟占位、亮色搜索聚合及暗色缓存返回；该证据为隔离组件与受控 bridge，不代表完整安装版、真实模型或其他平台；原 CSS 嵌套 keyframes 提示保留。以下旧证据仍仅覆盖其原版本及场景。本机原始证据已缺失。

2026-10-23，搜索定义 v3 继续使用已知探索展示；历史 v2 保留同样展示，当时未知版本保守显示原定义；当前名称沿本节稳定ID规则，仍不按未知格式并入探索。准确已知搜索映射为共享 `search_content`，使搜索／读取聚合显示各自次数。新增运行期回归核搜索＋读取从活动、settling 无回执、逐项回执和延迟 metadata 接管始终保同一聚合 DOM 与手动展开；主会话与子详情沿同一投影，后者保留父草稿和只读范围。相关 live aggregation／transcript／navigation 整文件共56项1333断言通过，Desktop typecheck与定向Biome通过。

同次 macOS arm64／Chrome155.0.8059.86 的[隔离历史浏览器夹具](../test/native-history-presentation-browser-runner.fixture.ts)改用真实 v3 搜索＋读取，六组覆盖两种metadata到达顺序、初次／切换、深浅主题、4／40轮及缓存返回。逐阶段截图与RAF帧核首次正文展示后消息因果顺序、DOM、几何、滚动／输入区位置保持，搜索聚合未闪回generic；六组均通过、页面错误0，人工检查延迟读取占位和亮／暗最终聚合，未发现重复或跳位。本次仅为隔离生产组件和受控桥接验证，不代表完整安装版、真实模型、其他平台或所有实时推送分段资格；原嵌套 `@keyframes` CSS编译提示保留。本机原始证据已缺失。

[Main 与有限 IPC](../test/native-tool-messages.test.ts)、[正式 caller 路由](../test/native-caller.test.ts)、[原工具 DOM](../test/isolated/native-tool-messages-dom.test.tsx)和原[源码外窗口](../test/isolated/native-bundle.test.ts)分别核关联、作用域、原交互和真实执行／Files读取失败及冷读；准确输入和结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原工具过程与结果阅读)。轮次阅读、聚合与已知 Ask 回执的后续接入见下一节；自动审批历史、完整 PC、安装版全路径及其他平台资格仍未闭合。取舍见[工具消息观察决定](../../../.agents/notes/implemented/architecture/2026-10-08-native-tool-message-observations.md)。

[审批窗口](../test/native-bundle-electron.fixture.ts)在尚未答复的原卡上核对 Shell 行的「等待人工审批」图标。切换会话、返回和批准都核对同一交互 ID。答复后等待原执行成功和当前权限观察生效，再继续受控模型输出。已提交的卡片短暂保留时，工具行沿用最新状态。

## 原轮次阅读、聚合与问答回执

同一会话的目录可先确认原 Run 已活动，而当前选择仍在核实执行权。普通准备占位不会授予执行权；已有活动证据且当前无法发送时，输入区显示禁用的「停止任务」，不以发送箭头取代。当前准确 Run 和历史写入准入核实后，才能提交针对原命令的停止。仅本地首发或普通输入等待提交且无活动证据时，保持原发送反馈；另一个会话的活动不能影响当前输入区。

[native-transcript](../src/native-transcript.ts)把已核实的公共 Run 接入原 [Conversation](../../../packages/ui/src/desktop/Conversation.tsx)，保原过程折叠、最终回复、失败行、工具聚合与会话阅读状态。SessionPage 的 `renderMessageContent` 只替换正文、`renderToolActivity` 接完整分组与原展开控制；外层布局和复制按钮仍归原组件。正文继续使用原 ModelOutputMessage，子详情沿原只读 reader，不以子日志重建轮次。

压缩行的热进度与持久记录按 Store／Session／Run／Model Execution 使用同一 `presentationKey`，只控制原 MessageGroup 的 React 身份，真实 Message ID 与正文读取、复制身份不变。[Main](../electron/native-caller.ts)从同一 View 的真实压缩 Message 提取空正文的最小状态事实，经原 selection 生命周期交给 transcript，补齐独立 history GET 的交接空隙，并按原 seq 插回。有限 View 不删除完整历史，已保存的 completed／failed／cancelled 不被旧 View 的中间态回退；同一 Run 的下一次压缩使用新 Execution 身份。普通同选择刷新暂时清空 controller snapshot 时，Main 沿原 lastView 保留热压缩的只读显示，Native 不再按读取 loading 二次撤掉进度；真实观察／权限失败仍撤销热指示，动作资格始终等待新读取。没有新增显示缓存、摘要正文读取或操作权限。[交接 DOM 回归](../test/isolated/native-transcript-dom.test.tsx)核三阶段热行、View 终态先到、新正文先到及历史接管时行与 Turn 节点保持、顺序、去重、旧状态不回退和跨身份隔离；[Main 回归](../test/native-caller.test.ts)核摘要及正文描述符不进入这些展示事实，并阻挡普通刷新核保留进度、真实刷新失败核撤销；[导航 DOM 回归](../test/isolated/native-session-navigation-dom.test.tsx)在同选择多次刷新时核原行和运行文案不变、真实权限失败后移除。Core 的快照连续性由[压缩 owner](../../../packages/agent/src/storage/sqlite/context/compression.README.md#会话消息中的压缩身份)负责。

同日完整父子场景 `dist/acceptance/parent-child-compaction-live-window-20261023-f601c98d.json` 通过，非 Markdown 输入 4591 个，工作树 SHA-256 为 `88a36b91c5897a416abae6f07524be1068e338be168323e94498f81160a112cd`。16 次真实 HTTP 均为 200、37 张阶段截图及 359 帧覆盖父结束后的条件续跑、本轮原邮箱接入、子真实自动压缩与一次完整读取、两条原 UI 引导、父真实自动压缩、最终折叠／展开及冷开。父压缩的逐帧／DOM 监视四项检查无错误，原节点从 running 到真实 completed 保持 32px，无重复、缺行或旧文案回退；最终仅一段“用时37秒”。子最终保留独立初始指示码并完成待发邮件，未将内部维护说明变成新任务，也未因原回执退出窗口重复读取。父后继请求独立保留两条完整原引导，最终中文保全部码并采用 Blue；冷开零新增 Provider／Run／Execution／Command／Source／control，两个普通窗口正常退出、所属进程无残留。上述候选均关闭诊断，真实响应只经透明时序门延迟，未改写内容；资格限本机 macOS 和这次真实模型响应，不外推任意模型或完整发布。

当前原消息的 `inputKind:input.steer` 与准确 Run 一起投影给 Conversation，使本轮用户引导保留原 MessageItem、完整正文和定位顺序。引导正文在思维链之间按原位置展示。首条输入、后继轮首条输入和缺少原类别的历史消息保留独立展示。原 [Native 提交](../src/native.tsx)沿准确本地 steer intent／targetRunId 保留发送占位的轮次归属，由 `savedNativeInput` 接管已保存的消息；failed／unknown 的恢复入口继续可见。

压缩后的引导保留由共享 [Context owner](../../../packages/agent/src/storage/sqlite/context/compression.README.md)负责，Native 不另存指令。2026-10-23，同一 macOS arm64／Bun 1.4.2、`8a8458800` 加本次工作树，普通 Native／真实 `deepseek-v4-flash`／chat-completions／medium 验证通过：两条 UI 引导后完整读取 182 行材料，生产 24000-token 阈值在同一父 Run 自动压缩；覆盖上界 19 包含引导序号 16、17。压缩后实际 ModelInput 独立保留两原 Command 的完整正文各一次，最终中文回复保留两核验码并按后条要求采用 Blue。15 次真实 HTTP 均为 200，35 张阶段截图与309帧保存在 `dist/acceptance/steer-compaction-live-window-20261023-c21e94a7.json.workspace`，报告为同名去掉 `.workspace` 的 JSON。实际检查受理／原消息接管、压缩进行中、后继请求、完成和冷开；149 个含引导的过程帧始终同一段、无过程外引导或重复。冷开零新增 Provider／Run／Execution／Command／Source／control，两次窗口正常退出且所属进程无残留。此前一次窗口驱动未提交 active 原任务，只执行6次 idle 请求，未取得压缩资格；修正普通 Enter 单次提交及实际受理检查后才取得上述通过结果。此证据限该本机候选和真实模型。

2026-10-23，macOS arm64／Bun 1.4.2，`8a8458800` 加本次工作树：[普通真实窗口 runner](../../../tests/e2e/live/model/collaboration-unified-native-window.live.ts)使用 `testDiagnostics:false`、现有 `deepseek-v4-flash`／chat-completions／medium／4096，通过13次实际HTTP 200。两条多段引导从普通输入框发送，先受理再由原检查点应用；原 Command／Message／Run／selection、完整正文和准确来源逐项核对，下一份真实 ModelInput 及 Provider 请求各包含两条原文一次，原父 Run 的最终回复含两条核验码。28张阶段截图、174帧、canonical正文与回执保存在 `dist/acceptance/steer-process-live-window-20261023-3a9e5d9f.json.workspace`，报告为同名去掉 `.workspace` 的JSON。发送、接管、后续模型、完成与冷开相关41帧始终只有原父一段过程，无过程外引导或重复；实际检查了草稿清空、发送占位接管、终态默认折叠、展开原序全文及再次收起。`16-complete-steer-collapsed.png` 显示单个“用时10秒”和过程外最终回复，`17-cold-steer-1-expanded.png` 保留重开后的完整引导。冷开零新增Provider／Run／Execution／Command／Source／control，两个窗口正常退出，准确所属进程无残留。UI／Native及原首条输入接管七整文件117项／3007断言、八workspace typecheck、同源API、边界、测试归属、Biome与文档检查通过。该结果限本机普通候选与上述真实模型；时序门只延迟真实响应，不生成或改写模型内容。

Native 主会话由 [desktopTranscript](../src/native-transcript.ts)投影准确 Run、Model 和工具 Execution。当前 Model 的公开思考阶段供活动标题和原思考行使用。问答和审批等待与同一 Store／会话／Run／工具的原 Interaction 绑定，提交期沿原答案回执，未核实执行时停止活动提示。原 [ConversationTrace](../../../packages/ui/src/desktop/ConversationTrace.tsx)保留各段及步骤的展示身份，并行工具取实际观察到的启动顺序。工具交接时保留末条具体工具，段结束后由[共享摘要](../../../packages/ui/src/desktop/tool-activity-labels.tsx)在原组标题按本段已核实的路径和命令执行记录计数。创建子 Agent 与计划审阅是独立行，等待、发送和其他子 Agent 工具归入链内。计划正文及已接收的决定在原会话计划卡内呈现，待审操作在会话底部。已保存审阅复用[交互历史读取](../src/native-interaction-history.tsx)与附件核验。原执行接收同一修订的答复后，历史审阅才显示决定。多个已展开的审阅行使用各自的[只读句柄](../electron/interaction-history-reads.ts)，切换会话后统一撤销原选中的读取与附件准入。轮次计时继续使用原 Run 的开始时间，正文、思考与回执各按原来源接管。相关取舍见[思维链呈现 Note](../../../.agents/notes/implemented/feature/2026-11-21-native-conversation-trace.md)。

[Native 投影](../src/native-transcript.ts)按同一 Store、会话、Run 和原模型执行顺序定位自动重新送审。切换会话撤回旧的行内审阅读取，待当前视图恢复可读后继续核对。真实读取失败仍保留重试入口。 [原位置回归](../test/isolated/native-transcript-dom.test.tsx)

2026-11-21，Windows x64／Bun 1.4.4／Electron 44.3.0，`c7c9c4b2d` 加初版实现。隔离的普通源码构建连接真实 paired Service／SQLite 和可控本地模型。窗口暖流程观察了 96 个状态变化，包含初次与工具后的思考、问答提交、人工批准和拒绝、单条编辑等待审批、创建子 Agent 与计划审阅独立呈现，以及发送与等待子 Agent 在链内阅读。断开实际事件流后撤下「思考中」，重连新流后在原标题和思考正文恢复，原选区、输入焦点与草稿保留。结束摘要为「读取了文件查看了图片询问了用户运行了命令」。单条编写计划段结束后从「工具执行」进入，计划审阅在独立行保留计划和批准决定。

第一次暖流程断流时遇到草稿待确认，原草稿保护弹窗取消了退出，补验在断流前读取了已保存草稿，95 个暖窗口状态变化未再出现草稿保存错误提示。第三个会话完成后的直接退出仍超时。关闭该隔离进程后，用同一构建和 Store 冷重开，核对了原草稿、摘要、审阅正文、版本及决定。冷窗口 10 个状态变化中，工具事实核实前暂缓该轮展开，未再出现「处理过程」到正式摘要的闪现。冷启动实例正常退出后再次重开，原草稿和历史均读回。两次冷启动模型请求与 renderer 错误均为零，退出码均为 0。

并入 `6f61fec13` 后，Windows 源码窗口复验了三类活动文案、子 Agent 和审阅的归属、结束摘要、真实事件流断开与恢复。冷启动读取了已保存草稿、原摘要和已批准的审阅正文，模型请求和 renderer 错误均为零，冷启动实例退出码为 0。暖流程末尾的直接退出仍触发草稿保护。用完全干净的 `6f61fec13` 源码制品完成问答、计划和编辑三个已结算会话的对照，也实际出现「草稿尚未确认保存」并取消退出。迟到的子 Agent 身份不会替换单独消息行，早到或晚到的相邻创建仍保留已有组内焦点。两者由[历史 DOM 回归](../test/isolated/native-history-presentation-dom.test.tsx)和[子详情 DOM 回归](../test/isolated/native-session-navigation-dom.test.tsx)验证。

2026-11-16，macOS arm64／Bun 1.4.4，在 `77554c7e3` 及本次改动上使用[普通 Electron 窗口回归](../test/isolated/native-reasoning-render-electron.test.ts)，由固定模型控制输出，真实 Service 保存执行事实。逐帧观察首段输出前从「进行中 1 秒」到「进行中 2 秒」。两条读取结算后，下一次 Model 尚无输出时标题显示「已读取 read-only.txt」，可在运行中开合原回执，后续思考也保留具体工具标题。实际正文到达时，同一标题节点切换为「读取了文件」。完成后移除活动计时，切换返回与重载后保留同一终态用时。[实时工具聚合回归](../test/isolated/native-live-tool-aggregation-dom.test.tsx)核对并行工具切换、下一批工具出现及保存回执接管时的标题和展开状态。[首次发送回归](../test/isolated/native-new-conversation-dom.test.tsx)核对原提交接管及派发模型前开始计时。

2026-11-17，macOS arm64／Bun 1.4.4／Electron 44.3.0，`5ea12a744` 加本次四类摘要改动：[普通 Electron 窗口回归](../test/isolated/native-reasoning-render-electron.test.ts)使用本地固定响应和真实 Service／三次文件读取通过。逐阶段截图与原渲染探针核对活动标题仍为具体的“已读取 read-only.txt”，正文结束该思维链时同一标题切为“读取了”；展开保原工具行，手动收展、会话切换与重载后仍可读。原已展开内容的44帧／11次 DOM 变动保护检查通过，暖态、手动展开和冷历史报告均无违规；请求数保持原3次本地响应，摘要没有新增模型轮次。UI 聚合、思考轮次、延迟过程以及 Native 工具映射、实时聚合五个整文件126项／7378断言、UI／Desktop类型检查及定向Biome通过。四类映射与单条工具身份保留归[共享 UI 摘要](../../../packages/ui/README.md)及其回归；本次实窗只覆盖文件读取链，不表示四类各自的外部服务实测或跨平台资格。

[思考详情](../src/native-reasoning.tsx)在已核实的原文末尾追加新内容时保留原文本节点上的选区，原文被修订时替换正文。仅在手动展开时读取原消息的公开模型输出，沿 [Main 的模型输出租约](../electron/model-output-reads.ts) 核对原 Store、会话、Run、Execution 和正文完整性。切换或收起结束当前读取；已显示的同源思考在短暂校准期间保留。思考正文以可选择的纯文本显示，沿用回复的字号和行高。正文最大高度取 320 px 和窗口高度的 40% 中较小值，超出时在原正文节点内滚动。已完成且核实的正文按原消息和版本缓存在有界展示缓存中。断线推进的历史 epoch 只重启读取，不再改变同一连接／Store／Session／Run／Execution 的思考显示身份；当前展开的已核正文在离线及重连校准期间保留，恢复后重新读取，不能借展示缓存恢复操作资格。明确移除模型输出读取能力时，顶层同时清正文缓存并更新会话树作用域，折叠、后台页和正在加载的保留树也不能在能力恢复后复活旧正文；连接／Store 边界另清缓存。这是能力移除的防御性失效，不表示新增动态主体 ACL。[思考 DOM 回归](../test/isolated/native-reasoning-dom.test.tsx)覆盖流式、同源 epoch 重核、终态缓存、迟到响应、准确身份切换及能力移除时的两层缓存失效。2026-11-16，macOS／Electron44.3，基线 `73f26b48` 加此修复的隔离 Main／Renderer／配对 Service、SQLite 与本地合成模型流在首思考展开时物理断开 Main→Service：修前已读113字符被不可读提示替换约787ms，恢复边界另有一帧空正文；修后649帧原展开节点与顶部位置保持，无空正文或替换提示，离线113字符完整保留，重连补齐。原 Run／Command、唯一 `run.start`、3次 Model／3次工具及正常退出重启后的零重发均核对；草稿与暖历史保持。原红证据和候选 `kite-native-reasoning-recovery73candidate-C79FFN` 的 JSON／原图保留在本机测试临时根，窗口证据由真实渲染器捕获，不是远端真实模型、OS合成画面或跨平台资格。新增 DOM 整文件8项151断言通过。工具摘要按已核实的动作归纳，文件新建由原 `builtin.files` 结果确认，Shell 详情继续调用原 `ShellOutput`。只读子详情继续使用既有流程。

上述普通 Electron 窗口回归在思维链运行时同时展开已完成的文件读取结果和已经读到的思考。后续工具启动、结算、元数据延迟和接管期间，44 帧渲染采样和 11 次 DOM 变动检查中，原结果节点、思考正文、开合状态、选中文字和焦点均保持。之后继续手动开合，并核对轮次完成及重载。已核实的流式和完成正文按原消息及模型执行身份放入有界展示缓存。主会话回复读取已核实的完整模型快照时，同次缓存获准的公开思考，不另起正文读取；子详情已有符合原消息的快照时直接展开。首次确需读取已完成思考时，先原位打开，只在实际等候超过 180 毫秒时提示「读取中」；读取失败、取消和权限撤回仍由原读者处理。正文版本和读取代次用于决定是否重读，权限撤回沿原边界清除展示。同源补读失败或返回空正文时保留已核实内容，首次正文缺失时留空。[思考 DOM 回归](../test/isolated/native-reasoning-dom.test.tsx)覆盖流式及完成版本变化时的重挂、冷读结果为空、撤权和迟到响应。

2026-11-25，Windows x64 隔离开发窗口使用本地受控模型核对单条思考。公开正文展开时，标题从「思考中」原位切到「已思考」，思考与回复各显示一次，原展开、草稿、输入焦点和滚动位置保持。核对手动收起、切回及冷重开后展开至正文完整可见。两次窗口正常退出，全程一次模型请求。共观察到 27 次状态变化，并核对各阶段截图。多步链及执行状态待核实的标题由[共享 UI 回归](../../../packages/ui/test/desktop-reasoning-turns.test.tsx)覆盖。

Native 的侧栏打开入口对当前父会话及同一在途选择去重，重复鼠标点击和 Enter 不重新发起 `select`、撤销历史读取或重建消息。子详情通过右侧栏标签打开，点击当前父会话不会关闭详情或重新选择父会话；准备页及定时任务页仍恢复原会话；选择其他目标和显式恢复读取保持原流程。[首次呈现回归](../test/isolated/native-history-presentation-dom.test.tsx)核重复点击的请求数量、消息节点、滚动和展开保持，以及在途目标复用。

初始没有已选会话时，`selectionHandoff` 同样参与聊天加载判断，覆盖目标 `select` 确认和模型准备，再由 `NativeHistory` 的加载阶段接续；不能因 `selection` 尚未到达而提前发布 Conversation 空状态。[新对话 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)分别核已有正文与真实空历史，延迟选择、模型及历史读取并穿插状态刷新；完整历史到达后才呈现正文或实际空状态，原首次发送的待定消息交接仍保持。

首次挂载未缓存历史时，Native 将历史扫描及影响分组的 Run／Tool 首次读取标为 `initialPresentationPending`，原 Conversation 在首次可读提交前保留加载状态，随后一次显示完整轮次／工具布局。已核分组展示缓存可以直接使用；文件目标、图片、大正文和用量不加入结构等待。查询成功但缺少事实正常发布原文，历史／权限／结构读取失败保留原文和原恢复，不靠猜测终态或工具类型获得布局。首次输入与待定输入沿原即时展示，不等待历史接管后的结构读取。首次提交后的同一 Conversation 不再因该标记隐藏内容，流式更新、history epoch 校准及缓存返回保留原节点、阅读位置和展开；新事实或失败恢复仍按实际状态更新。发送、停止、审批和新读取继续等待当前完整scope资格，展示缓存不恢复操作权。[首次呈现回归](../test/isolated/native-history-presentation-dom.test.tsx)核两种结构到达顺序、缺失／失败、缓存返回及epoch校准；[活动回执回归](../test/isolated/native-tool-receipt-render-dom.test.tsx)继续验证运行中延迟工具信息的折叠原文保护。

[轮次分组展示缓存](../src/native-transcript-display.ts)沿原NativeDisplayCache预算，仅在同一bridge对象、generation／Store边界及准确Session／Workspace／historyEpoch内保留已验证grouping。读取期间，只有完整消息与已核全文回复的全部字段仍相等时才复用整组展示。真实历史／Run／Tool／文件读取错误或非加载期权限不可用时撤销对应项。非加载且完整时才更新缓存，`turnActivity`始终取当前fresh transcript；缓存不保存读取lease或操作资格，当前viewSelection的读取门禁保持。

同轮引导已经显示，回复正文先于 Run 信息保存时，桌面保留已核实的消息分组和原计时行，使展开选择和正文节点保持稳定。要求此前消息仍一致，新增回复紧跟同轮引导，或流式消息由同一来源接管。内联正文首次转为正文引用时，引用须指向对应的模型执行。正文、活动状态、完成标记与可用操作均取当前读取。新的轮次信息到达后直接使用新事实。见[流式交接回归](../test/isolated/native-transcript-dom/streaming.cases.tsx)。

首条输入已在原发起页显示、历史消息还没到达时，[轮次投影](../src/native-transcript.ts)允许同一 Store、同一会话内唯一匹配原输入命令的 Run 在该消息下方显示用时。快速完成的轮次直接显示已核实的结束记录。其他尚未读到消息的历史轮次仍须等待自己的消息。

首条输入经 `savedNativeInput` 核实保存后，仅在当前窗口记住所属 Store／commandId 已由历史接管；后续冷读暂时没有该 Message 时，不重新插入旧占位或永久豁免首次分组等待。 在原首发页继续观察同一轮次时，短暂缺少持久输入行的历史结果沿用已经显示的原消息行，保持计时在原输入下方。下一份含原消息的历史结果原位接管。原 `firstSubmission` 的未知结果查证、失败重试及草稿／附件处理仍保留。[首条输入回归](../test/isolated/native-new-conversation-dom.test.tsx)核创建并保存、离开、history epoch 清除非当前缓存，再返回时分别延迟历史／Run／Tool的完整链。

[首发桌面浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)在 1100px 的 macOS 布局中，于首条持久记录已显示、Run 仍进行时让一次历史读取暂时缺少该记录。基线的计时行从距窗口顶部 160.75px 移到 80px，原输入补回后移回。修复后，同一消息气泡与计时行都有完整内容，在重读、补回及最终回复接管期间分别保持在 72px 和 160.75px。留存的消息来源只供展示，打开文件和附件仍取当前读取资格。

提交前 review 发现并补齐上述首创会话冷返回边界：新增用例在历史仍被阻挡时复现旧占位提前出现，修复后1项／24断言通过；同一首条输入整文件69项／1317断言通过，原延迟接管、未知查证、失败重试及草稿隔离保持。

当前 View 的真实 Run 可直接用于展示；完整历史超出近200项时，[Main](../electron/tool-messages.ts)只接受当前已经观察、未带 `originMessage` 的 Message ID，每批32项，经当前生成 Client GET 核准确 Run ID／Session 和前后 Store 连接。结果仅含原出处、状态与时间，按原 generation／viewSelection／history epoch 绑定；关闭和切换只释放所属 GET。当前 Store 已保存的旧 Store 终态 Run 可作为历史事实展示，保原 `originStoreId`；foreign active 不进入活动轮次或控制。Fork／Include 的封存 Message 不查询来源 Run 后来的状态，也不据此标最终回复。

同一 bridge／generation／Store／Session／Workspace／viewSelection 内，history epoch 刷新会重新核历史 Run；此前已核的 inactive completed／failed／cancelled 仅保留轮次展示，使等待新 metadata 和分批返回时不会暂时拆掉原 Conversation 节点或用户展开的过程。此展示层不填入新 epoch 的读取缓存，也不减少原 GET；已核的新 View 和新 metadata 替换旧事实，明确缺失删除旧展示。当前 View 同时更新该 scope 的 metadata，避免 Run 离开有限页后被较早结果覆盖。active／interrupted 不跨 epoch 保留，换任何展示身份即撤销；大正文复制和所有动作仍沿当前原身份与 authority 核验。原 DOM 文件5pass／80断言核节点、展开保持和新事实／缺失覆盖；原完整历史窗口的75秒资格与完整默认回归仍以[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通制品图标依赖收束)为准。

没有 `outputBody` 的普通历史正文按 generation／viewSelection／Store／Session／Message 的 inline 身份保持组件，不因 epoch 重新挂载相同 Markdown；当前文件回调有无仍随核验状态变化。带 `outputBody` 的组件保原 epoch key，完整读取、关闭、换 scope 的撤销仍沿原边界；inline／body 分支切换同样重新挂载。共享正文身份仅按原八项字段 memo，任一字段变更仍清理原已读结果，不以展示组件保持借用旧全文或动作许可。

只有已确认 completed 且非活动 Run 的最后一条完整、支持格式、无工具调用且后面无工具结果的助手消息才成为最终回复。原起止时间与终态供原组件显示耗时／失败／停止；无法核对时保原消息，活动视图失效显示“上次确认状态”，不补造成功或计时。最终回复资格与正式 Web 共用纯 [completeRunReplies](../../../packages/ui/src/run-reply-copy.ts)；Native 显式选择 `copyScope=final`，只投影最终回复的原文。消息级复制按钮随最终回复的信息栏显示，点击时借用正文渲染已有的准确值。大正文尚未取得时 `copyText=null`，此时点击写入空字符串。复制按钮不发正文读取请求。关闭正文或换消息身份会清除已持有的正文值，换 scope 撤销旧回调。本地 Map 只持有当前已显示内容，不写持久日志或格式。

同一准确 Run 中相邻、已核实的 Files read2/3/4、glob2、search2/3、list1 交原组件视觉聚合，正文／独立工具仍构成边界。每项文件按钮保自己的 Message 和原 receipt 观察 ID，经 Main 原文件端口核当前项目、普通目标与 frame；分组不共享文件权限。当前人工审批文字只来自同一当前 Store／活动 Run／Execution 的唯一真实 pending Interaction，实际回答仍沿原 InteractionCard 和公共提交链。

主会话中，实时工具行与保存回执以同一个 Store／Session／Run／Execution 展示身份交接。[工具投影](../src/native-tool-messages.tsx)在回执读取及命令续页期间保留已核实的原行，暂停显示该行的运行状态；完整回执就绪后原位接管，当前读取和操作仍核原资格。[浏览器回归](../test/native-live-tool-aggregation-browser-runner.fixture.ts)的 `tool-motion` 场景在 Windows Chrome 的浅色 1280px 和深色 780px 窗口暂停长命令的回执续页。修前 Shell 行暂时消失，后续折叠行上移 32 CSS px；修后两组均保持原图标和行位置，手动展开仍读取原结果。证据覆盖生产 Renderer 和隔离测试桥。

默认 `ask_user` v1 的历史回执沿原成功 Execution／准确结果读取；从唯一原 Model call 读取 q1–q3 的实际问题，历史页缺该调用时可读取同一原 Execution 中匹配 `toolCallId` 的已保存参数，回答保原人类选项标签与自由文本。`{cancelled:true}` 显示“已取消回答”，工具仍按实际 succeeded，Run 可继续；这不是停止任务。请求来源缺失或冲突时保留已核实的答案，未来版本只保原文。原审批的当前接入见下一节；原记录另由[交互历史](session-controls.md#原交互记录只读历史)读取，所有封存／恢复组合及完整 PC 核对尚未关闭。

默认异步问答的工具行记录问题已发出。各题的回答按保存顺序显示为用户消息。[回答投影](../src/native-ask-reply-display.ts)核对原回答命令、执行身份和接收轮次。封存分支的消息没有本地轮次，沿已核实的原消息身份显示问题与回答。恢复为新 Store 后，Main 继续使用原会话、轮次和执行核对工具回执。封存记录只供阅读，不提供原授权或回答入口。恢复后的封存 Model 用量同样只核原成功 Execution，不借来源 Run 的后来状态补历史。

[安装版问答回归](../test/isolated/native-restored-questionnaire-bundle.test.ts)提交一次选择题和含空格、换行及 Unicode 的自由文本回答，再分叉、退出、备份并恢复到新 Store。原会话和封存分支都显示原问题、选项标签与答案，只有原会话提供交互历史。驱动核对首读、冷启动、切换清理和最终回复的原始身份与时间。测试在服务退出后比对备份前后的完整工具执行记录。

[请求审计](../test/native-restored-requests.fixture.ts)核对每题各提交一次。模型请求共四次，发起提问和收到发布回执各一次，收到两条回答各一次。恢复阅读允许已选会话的状态核对和当前 Store 的工作树历史查询，禁止重放业务写入。封存分支不读取来源 Run。另见[来源校验](../../../packages/agent/test/isolated/context/restored-origin.test.ts)、[消息投影](../../service/test/message-response.test.ts)和[历史验证范围](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09恢复后已保存问答回执)。这组场景未覆盖取消回答、完整审批恢复或跨平台发布。

取舍见[轮次展示决定](../../../.agents/notes/implemented/architecture/2026-10-08-native-run-transcript-presentation.md)。[Main／有限 IPC](../test/native-tool-messages.test.ts)、[正式 caller](../test/native-caller.test.ts)和[原 Conversation DOM](../test/isolated/native-transcript-dom.test.tsx)核身份、所属读取、原展开／复制及问答；原[源码外 macOS 窗口](../test/isolated/native-bundle.test.ts)核首次和冷读的折叠、展开与准确最终复制，保原预算和退出断言。实际执行输入与结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08原轮次阅读聚合与问答回执)，有限展示证据不代替完整恢复、其他平台或整片独立审查。

2026-11-24，单题 `ask_user` 回执在历史页省略原 Model call 时曾只显示答案。Main 在原 Tool 结果内容核实后，可直接从匹配的已保存执行参数取题；延迟正文用已通过长度与摘要校验的原结果解码。回归覆盖缺页、冲突调用、封存和已展开行收到题目后保留原展开状态。Windows Chromium 150% 隔离验证从真实工具生成的单题结果经过 Main 回执投影，展开、收起和重开均显示原题与答案。未复验安装版 Electron。

单题题目显示在工具行，展开区显示答复。多题展开区逐题显示题目和答复。Windows Chromium 150% 的 900px 与 380px 视口对照核对展开、收起和重开，单题答复相对工具行标题的缩进由 26 CSS px 降为 4 CSS px。

### 非阻塞提问

已发出的普通问题留在原会话的问答区，原轮完成也仍可回答或跳过；它不锁定输入或覆盖后续轮次的停止操作。同一会话的异步题目共用一个问题区，每题单独保存：单选点选即送出，自由文本和多选用本题的发送按钮，跳过只关闭本题，不会产生用户消息或唤醒 Agent；确认后待答数量减一。展开已完成的提问工具不显示内部发布回执。[回答预览](../src/native-ask-reply-display.ts)按保存回执的 `deliveryTargetRunId` 关联当时的接收轮次。目标为空的回答作为普通消息显示。切换会话时不带走原问题。

[历史投影](../src/native-transcript.ts)按 `answerDeliveryKind` 恢复展示位置。`input.steer` 进入接收轮次的过程，与手动引导一样保留展开状态和回复位置。`input.follow_up` 保持独立，连续多题合用一个后续轮次时也分别展示。两类消息仍以原回答命令和提问工具执行标识核对题目、答案及临时气泡，缺少投递证明时沿用原问答展示。见[历史回归](../test/isolated/native-transcript-dom/history.cases.tsx)及[回答接管回归](../test/isolated/native-question-admission-render-dom.test.tsx)。

[桌面请求入口](../electron/caller/request.ts)处理连续答题时，上一题可能已触发刷新，界面仍显示同一会话的下一题。保留的卡片只用于识别这次点击。主进程最多等待 2.5 秒，使用刷新后的可写快照重新核对会话、主体、原题、修订和待答状态，再走原回答登记与提交。超时、切换会话或原题失效时不发请求。[回答准入测试](../test/isolated/native-approval-admission.test.ts)覆盖刷新尚未启动时提交，以及等待中原题已处理、修订变化或切换会话。

`answer_saved` 确认保存该题，消息以实际投递记录为准。[原回答日志](../electron/answer-journal.ts)在内存中按 Store、主体、会话和投递命令 ID 匹配最近 128 个回执或拒绝事件。拒绝事件可以早于保存回执。两者匹配后只读核对原命令，确认对应引导或续答被拒绝才在当前会话显示错误。跳过、其他命令、查不到结果均不推断发送失败，不补写消息或自动重发。[日志测试](../test/answer-journal.test.ts)核对两种到达顺序及回执恢复，[桌面问答测试](../test/isolated/native-question-admission-render-dom.test.tsx)核对提示归属和输入保留。

## 会话消息渲染验证

[流式浏览器夹具](../test/streaming-render-browser-runner.fixture.ts)的 `--electron --pace` 在隔离 Electron 实窗加载生产渲染器和样式，以受控历史桥向同一活动回复按低速、高速、停顿→突发、跨行 Markdown 四种节奏交付内容。逐帧核对字素亮度顺序、原颜色、实际跨行尾部、正文一次接管和跟随末尾。性能组关闭逐帧颜色探针并各自采三轮，记录绘制范围写入、活跃 Highlight、帧间隔及长任务。可用 `--baseline --renderer-dist=<旧渲染器构建目录>` 对照旧版。无 `--pace` 时沿原流程继续核对手动阅读、重连、切回缓存、首次及末次交接和减少动态效果。

2026-12-10，macOS arm64、Electron 44.3.0／Chromium 152.0.7977.78。旧 `edb443af0` 和候选均用 1280px 浅色、800px 深色窗口。同一组四种节奏中候选采得 1,161 帧，较晚文字抢先变亮、已亮正文回暗和分离渐显段均为零。800px 的活动尾部实际跨至三行，粗体、链接前景、阅读位置和原正文保持，窄窗额外记录 22 张合成过程帧。完整交互另有四组共 2,238 帧，核对缓存、重连、400px 手动阅读位置、完成接管和减少动态效果。完成采样同时核对尺寸观察回调之后的滚动读数，避免把新几何已提交、绘制前跟随回调尚未交付的读数当成显示帧。

800px 每项取三轮中位数。高速 30 批×48 字的范围写入由 9,321 次到 227 次，活跃 Highlight 峰值由 389 到 6，渲染器任务累计耗时由 1,745.1ms 到 890.5ms，帧间隔 P95 由 33.3ms 到 16.7ms。停顿后突发的范围写入由 2,384 次到 226 次，帧间隔 P95 由 25.0ms 到 16.7ms。低速帧间隔约 16.7ms；混合 Markdown 的帧间隔 P95 由 25.0ms 到 33.3ms，累计渲染器任务由 523.4ms 到 483.9ms。1280px 高速及突发方向一致，混合 Markdown 的 P95 同样上升。范围为实际 Electron 窗口中的生产渲染器与本地受控历史桥。

同日继续对照上一版共享尾部与仅匹配活动文字节点的版本。800px 深色窗口以每 65ms 追加混排文字连续采集 24 次，Chromium 轨迹中单次样式重算的计入元素峰值由 2,487 到 1,209，累计样式重算由 959.8ms 到 818.0ms，范围写入为 758 与 757 次。另按原四种节奏各采三轮，800px 混排帧间隔 P95 中位数由 33.3ms 到 25.0ms，样式重算累计耗时由 382.7ms 到 304.6ms，渲染器任务累计由 511.2ms 到 416.0ms。1280px 混排帧间隔 P95 均为 25.0ms，样式重算由 363.0ms 到 311.0ms。其余三种节奏的 P95 均约 16.7ms。新版本在两种宽度的 1,178 帧里，只有属于当前尾部的文字节点匹配高亮规则，跨行和链接颜色正确，未出现抢先变亮、回暗或分离尾部。完整 Electron 交互四组复验通过。

工具历史在 [NativeToolPresentation](../src/native-tool-messages.tsx) 保留同一范围内已核实的终态展示对象。工具自身回执变更时按原身份更新。展示事实或工具顺序实质变化时核算快照预算，回复分片和会话切换沿用已核快照。历史工具渲染按原消息身份取得已核事实。折叠详情和悬停准备见 [共享 ToolActivity](../../../packages/ui/README.md#原桌面展示层)。

2026-12-09，Windows 同机隔离安装 `4e83dd3c` 和 `103b1d55`，启动后首次打开各有 600 轮的测试会话。两个会话共 2,392 条已保存的工具回执。会话就绪后固定等待 2 秒再切换，两版各测 8 次。首次打开单样本为 4,423 → 4,469 ms，热切回 P50／P95 为 565／621 → 566／741 ms，锚点偏移均为 0 物理像素，采样未出现加载、串会话或重复内容。快速连续切换的独立对照首次打开单样本为 5,115 → 4,418 ms，热切回 P50／P95 为 92／371 → 79／342 ms，原锚点偏移为 0。这项测量覆盖真实存档历史切换。活跃回复时终态 Shell 正文保留、零重复读取和原回执修订接管另由 [工具 DOM 回归](../test/isolated/native-tool-messages-dom.test.tsx) 核对。

[Native 选择接管](../src/native.tsx)在 Main 确认冷会话后并行准备模型和已保存草稿，两个结果就绪后仍由同一次选择发布。[上下文估算](../src/native-context-usage.ts)返回同一会话时，在新历史水位读取期间保留已经核实的估算，同时核对 Store、历史范围、上下文选择和模型配置。已保存成功轮次的「用时」可先展开已核实的过程，等待中的工具结果在原位接入。[选择回归](../test/isolated/native-session-shell-dom.test.tsx) · [估算回归](../test/isolated/native-context-usage-dom.test.tsx) · [思考轮次回归](../../../packages/ui/test/desktop-reasoning-turns.test.tsx)

[重连行投影](../src/native-model-connections.ts)按已核实的用户轮次合并网络重连。首次派发决定行的位置，后续请求只更新详情和动效，避免再次断流时把正在阅读的思考并入前一组。[转写接管](../src/native-transcript-display.ts)按新投影的位置合并重连行，汇总归属补齐时撤下旧分组的记录。已核实的正文和工具分组仍保留原节点。[历史缓存](../src/native-history-cache.ts)对未变的消息快照复用原大小估算，更新后的快照仍按同一容量限制计算。

[历史 Run 核对](../src/native-transcript.ts)沿当前选择分批读取，核实后合并发布一次。实时执行事实沿原观察独立发布，读取失败时保留已经核实的事实，切换后忽略旧选择的迟到结果。输入事实完全相同的转写复用已有投影。阅读定位优先使用可见消息本身的位置，在运行记录改变外层分组时保留原消息。仅在重开或正文及折叠状态变化时同步校对位置，异步正文尺寸仍由视口观察器处理。[分批核对回归](../test/isolated/native-transcript-dom.test.tsx) · [阅读定位回归](../../../packages/ui/test/isolated/desktop-conversation-window.test.ts)

2026-12-09，Windows x64／Bun 1.4.4，同一进程分别用 HEAD `fae4e2761` 和本次实现交替执行合成负载，预热后各取 5 次的中位数。4,000 个已保存轮次各有一次重连时，重连行投影由 2,026.13 ms 降到 14.00 ms（约 145 倍）。在 4,000 条消息中接入逐轮时序记录由 323.23 ms 降到 5.03 ms（约 64 倍）。同一份含 4,000 条消息的快照反复退回缓存 50 次，含首次估算由 171.16 ms 降到 3.44 ms（约 50 倍）。这些数据只计本地函数，未包含服务读取、页面绘制或模型等待。原消息身份、跨轮重连位置与缓存边界在[转写回归](../test/isolated/native-transcript-dom.test.tsx)、[历史交接回归](../test/isolated/native-history-presentation-dom.test.tsx)和[缓存回归](../test/native-history-cache.test.ts)核对。

同机 [Chrome 缓存切换](../test/session-cache-performance-browser-runner.fixture.ts)各执行 20 次，干净 HEAD 的 P95 为 78.81 ms，本次早期候选为 72.70 ms。两次均通过缓存节点、草稿、阅读位置和迟到回执检查，无页面错误。两组仍高于原 32 ms 门槛。

2026-12-09，同一 Windows Electron 和配套 Service 用真实 SQLite 在两个各有 600 个已保存轮次的会话之间往返。每版在实际 Git Bash 任务运行期间发出 8 次窗口点击，记录目标正文和私有草稿首次一起出现在合成画面的耗时。上一工作树版本的 P50／P95 为 6,798.89／10,477.61 ms，本次候选为 4,948.87／5,640.15 ms。手动阅读的原消息与位置误差不超过 1 px 的次数从 3／8 到 8／8。两版在目标出现后均未绘制另一会话正文，未出现页面脚本错误。候选的主要开销仍是超出 DOM 保留预算后重建整段正文并核对阅读位置。该对照使用本机隔离 Profile、构建自对应源码的桌面应用和受控 Provider，测量范围是这一有后台负载的长会话切换。

候选窗口另核实，两个长会话各约 5.28 万个 DOM 节点，超过单会话 1 万和非活动会话总计 2 万节点的保留上限。离开前两个会话各有 1,200 个已测量行高，重新打开时两个会话都重建了原视口和会话树。行高依附原节点，首轮布局的范围仍覆盖重新创建的正文。

后续优化为已完整测量的回访历史保存轻量行几何，使用[共享 Conversation](../../../packages/ui/src/desktop/Conversation.tsx)先挂载原阅读区域，再补齐完整时间线。继续使用原 DOM 缓存限额。在 Windows Electron 的两次同规模后台 Shell 探针中，首个目标画面为 349.45 ms 和 369.31 ms，首次正确画面分别挂载 18 行和 17 行（含首尾占位），两次核对原消息、位置和私有草稿。该探针使用源码构建、配套 Service 和受控负载。

同环境另用普通安装包 `284ad9c9` 与 `4640dc83` 核对长会话回访。两版各在实际 Git Bash 任务运行期间，用鼠标往返两个各有 600 轮的会话 8 次。Windows UI Automation 从物理点击开始，核对目标原消息、私有草稿和原阅读位置，P50 为 2,995.92 → 342.83 ms，P95 为 3,071.17 → 384.46 ms。原阅读锚点最大误差为 0 → 1 个物理像素，两版均核对 Shell 正常释放与客户端正常退出。该计时包含辅助功能观察成本。前述源构建探针另测实际合成帧。

离线安装器的最终载荷 `ed799900` 隔离安装后，与 `284ad9c9` 在同机沿原 600 轮负载各测 8 次。两版都以 Windows UI Automation 调用侧栏按钮，P50 为 3,104.61 → 356.89 ms，P95 为 3,168.87 → 477.27 ms。新版保留对应草稿与原正文，阅读锚点最大误差为 1 个物理像素。短 PowerShell 从点击发送到最终回复可见的中位数各取 3 次，为 3.370 → 3.478 秒。取消后原进程退出且原暂存目录清理，同级子 Agent 正常完成。正常退出后冷重开可读回两条原子 Agent 正文，模型请求重放数为零。诊断也观察到两版出现空白启动窗口，后续同制品成功再次启动，空白触发条件尚未确认。

长会话从侧栏切回时，[Native](../src/native.tsx)只为同一已核实会话准入上次可见的正文和配套草稿。超出整页缓存预算的会话可回显一屏只读文字，正文读取权限、输入权限和工具请求仍由当前视图决定。主进程确认目标后，历史仍在追赶时保留回显，直到正式正文就绪或实际读取权限失效。[历史读取](../src/native-history.ts)从已完整应用的游标继续追赶，后续变更仍在到达时也能保存这个检查点，部分增量页和失败读取不会取得新检查点。进行中的同一回复如果保有原行身份和尺寸条件，正式正文也按原阅读区分批接管。主进程 [Run 元数据读取](../electron/tool-messages.ts)按页限制并行数，在当前准入下复用仍对应原消息的本地终态，继续查询活动轮次。复用遇到历史代次、连接身份或授权边界变化时撤销。

2026-12-09，Windows 同机隔离安装 `ed799900` 和 `4e83dd3c` 后，用两个各 600 轮的真实 SQLite 会话验证进行中的回复。两版各测 4 次尾部跟随和 4 次手动锚点，窗口为 1672×1183 物理像素。离开约 5 秒时切回，期间由本机 Provider 按相同触发节奏送入分片。Windows UI Automation 核对目标正文、草稿、加载提示、后续顺序和阅读锚点。尾部首次可读 P50／P95 从 2,898／2,977 ms 到 472／509 ms，最新分片可见从 2,898／2,977 ms 到 1,890／3,222 ms。手动锚点正文首次可读从 2,947／3,053 ms 到 489／507 ms，新版四次原锚点及收到下一分片后均为 0 px 偏移。新版返回采样没有整页加载，三个预期正文标记缺失样本出现在首次可读前，三个样本均保留准确草稿。两版各有一个原始模型请求，41 个分片按原顺序保存。新版个别追赶仍超过 3 秒，回程分片从本机发出到持久变更记时仅 1–2 ms，等待位于其后的读取和呈现链路。新版首次安装启动遇到空白窗口，独立重试完成测量。两版测量结束后未观测到测试自动化请求的正常退出，隔离进程组已清理。

相同候选渲染器在隔离 Windows Electron 窗口中录下一次 2,316 ms 的切回主线程长任务。CPU 采样指向缓存宿主的面板几何读取、历史分批布局的尺寸核验和流式尾部对齐。试验 `88aa8b3b` 将面板复核改为由尺寸变化触发，安装复测仍有超过 3 秒的追赶，Bravo 的历史锚点在六次可读回访中偏移 150 个物理像素。另一次准备阶段已保存新分片，发送后视口停在第 595 轮。本次撤掉该试验，交付 `4e83dd3c`。

同机生产 CSS 的独立 Chrome 窗口中，用 850 段、约 69,124 px 高的合成思考正文交替测量关闭。恢复原高度过渡时，从点击到收起的四次中位数为 540.45 ms，启用超长正文直接收起后为 163.28 ms。记录的最长帧间隔中位数由 296.75 ms 降到 163.28 ms。核对了鼠标与 Enter、标题位置、原按钮焦点、回复只出现一次、重新展开后的完整正文，以及较短正文和系统减少动态效果。数据范围是单条思考正文收起。[共享折叠实现](../../../packages/ui/README.md#原桌面展示层)

在同样规模的隔离 Chrome 生产样式夹具中交替重开单条已完成的超长思考。保留原高度过渡时四次中位数为 639.85 ms，同一视口下直接展开为 410.50 ms。四次候选重开均到达完整正文高度，原焦点、末尾内容和唯一最终回复保持。此处计时包含重建正文，范围是重开该条思考。

[Native 首屏](../src/native.tsx)在历史预览路径中，检测已确认失败、停止或中断的默认展开轮次是否正在核对已保存的工具回执，并复用 [SessionPage 首次展示](../../../packages/ui/src/desktop/SessionPage.tsx)的下一帧展示机制。增量追赶期间，已核实基线的 Run 与已保存工具回执沿当前选择只读并行核对。发送和实时工具读取继续使用原有准入条件。历史追赶期间暂缓写操作，选择恢复仍按主进程实际读取状态触发。原结果及时就绪时与正文同一帧发布。读取失败或下一帧仍未就绪时先发布已核实内容，后到结果沿原轮次更新。缓存中已可见的工具行直接恢复。定向[历史回归](../test/isolated/native-history-presentation-dom.test.tsx)覆盖原回执、核对失败、慢读退路和增量追赶。

2026-12-07，Windows x64 的 Chrome 隔离夹具使用生产桌面渲染器逐帧核对。普通冷开与增量追赶时，按时返回的技能失败和其他工具行在原过程的首个可见帧就绪。慢读时正文先出现，切回缓存时已显示的技能行直接恢复。增量中新完成的工具结果补入时，手动上翻的位置、当前草稿和输入焦点保持。

[异常恢复回归](../test/isolated/native-session-anomalies-electron.test.ts)检查断线、回执丢失、服务与桌面进程中断和冷重开。普通发送完成草稿核验后，[输入组件](../src/desktop/use-conversation-input.tsx)同时交出原文和回复占位，画面中原文始终在前。执行中的未知效果在[当次阅读](input-and-startup.md#普通客户端与测试诊断)说明。启动核实完成后才打开会话时，读取原轮次终态和用时。用户明确续发后核对补齐的原工具回执及零重放。[恢复契约](../../../docs/handbook/features/recovery.md) · [执行边界](../../../packages/agent/src/storage/sqlite/run-resume.README.md)

模型请求归档明确报告 `model_body_storage_full` 时，原轮次的失败区域说明 Kite 数据磁盘空间不足，并提示释放空间后核对已保存结果。该状态来自 Core 在派发模型前的归档失败。Chromium 隔离页面逐帧核对进行中、磁盘空间不足及发送后续轮次，原输入节点及位置保持，已保存正文仍可见，原轮只显示一次提示。 [会话展示回归](../test/isolated/native-transcript-dom.test.tsx) · [模型归档 owner](../../../packages/agent/src/model-body/README.md)

可重跑的受控场景见[会话交互 E2E](../test/isolated/conversation-interactions-browser.test.ts)、[工具聚合浏览器夹具](../test/native-live-tool-aggregation-browser-runner.fixture.ts)。

2026-11-14，Windows x64／普通 Electron 44.3.0，使用隔离 Profile、配对 Service、真实 SQLite、Files 和 Git Bash，模型流由本机 Provider 控制。两轮依次覆盖先思考后工具、先工具再思考再工具、Shell 非零退出、实际创建文件、正文接管、切回及冷重开。核对 159 次有效画面或 DOM 变化和 12 张节点截图。两条 Trace 的标题在各自运行周期保持原节点和 32px 高度；接近一万像素的已展开思考保住原视口；Shell 保留同一个 256px 输出视口、退出码 7、stdout、stderr 和手动滚动位置。流式与完成共用原 28px 信息栏；冷开两条折叠记录，Provider 调用数仍为 5。这是本机受控模型的实际窗口记录。本机原始证据已缺失。

同环境复验图标时，逐段核对思考、文件读取和 Shell 的行首图标，以及多步完成摘要的流程图标。标题随工具切换仍保留原节点和 32px 高度。本机原始证据已缺失。

同环境用深色实际窗口复验行对齐。思考、文件操作与 Shell 在展开、正文接管和切回会话时共用相同的图标与文字横坐标，行高均为 32px。手动展开 Shell 后仍可在原输出内滚动，失败只给标题文字上色，退出码沿用原输出卡。核对了两轮过程和 12 张截图。本机原始证据已缺失。

主会话正文左侧的消息导航与正文共用当前会话的阅读窗口及输入展示身份。界面与滚动集成由 [UI owner](../../../packages/ui/README.md) 维护，用户操作见[桌面手册](../../../docs/handbook/clients/desktop/README.md#会话与操作)。

2026-11-13 在 Windows 11 x64 的 Electron 44.3.0 安装候选 `f436bd3ca3e574a2ae629e9d24d71ee928fe3eddc98c53951b555532f6541a69` 上，以独立安装登记与 Profile 打开八轮已保存对话。实际点击第 4 和第 1 条刻度均跳到对应输入；滚轮越过第 5 条输入的顶部阅读位置时高亮从 4 变为 5，反向滚动恢复到 4，点击“回到最新消息”高亮第 8 条。窗口与配套 Service 正常退出，隔离安装已卸载。本机原始证据已缺失。

[会话首开与缓存交接](session-controls.md#会话工具栏显示快照)按目标身份恢复。历史与可选指标独立读取，慢指标不阻塞已获准的操作。共享控件见 [UI](../../../packages/ui/README.md)，设计理由见[渲染帧记录](../../../.agents/notes/implemented/architecture/2026-11-05-native-session-render-frame.md)。

本轮 Windows x64／Bun1.4.4／Chrome156.0.8078.80，隔离生产组件与编译CSS在深浅主题、500／800／820／1280／1920px覆盖首次目标、逐路延迟、快速连切、准备页返回、活动／终态与暖缓存：24组连续8265份RAF状态与4965张合成帧，过程原图及接触表核对未见输入节点缺失、旧正文串入或重复消息。另核已选模型、允许发送的新对话四组（1511份RAF状态／1003张合成帧），暂停期间发送与编辑器opacity始终为1但实际动作被禁用；200次返回的192份暂停帧、8组长历史与阅读位置恢复（1442帧），以及810／820／830px六组缓存率0—100%的固有宽度；普通读取不触发控件灰暗来回，业务空发送与真实失败仍禁用。会话样式范围由原全页runner的隔离会话段派生，未将无宿主确认框及过时诊断文案的原整文件计为通过；原生确认分别由确认owner测试核实。

[壳层](../test/isolated/native-session-shell-dom.test.tsx)19项、[模型](../test/isolated/native-model-picker-dom.test.tsx)33项、[编辑器／读取门禁](../../../packages/ui/test/isolated/prompt-editor.test.tsx)9项全部通过；确认、历史、环境停止、页面五文件53项及环境／Agent／模型浮层三文件11项通过。新对话整文件78通过、3条既有异常可见文案断言失败：HEAD Native producer加未改动的异常展示同样复现，本轮没有改写其断言或宣称整文件通过。UI／Desktop类型、定向Biome、文档结构及影响、统一边界和测试归属通过。证据仅覆盖隔离renderer及模拟桥，不取得完整Electron安装制品、真实Service或其他平台资格；未请求真实模型。

### 多会话并发与窗口切换

[多会话窗口回归](../test/isolated/native-multi-session-stream-electron.test.ts)使用默认配置。同一 Service 的 4 个主会话各自拥有[并发名额](../../../docs/handbook/features/models-and-configuration.md)，每个主会话同时运行 3 个子 Agent。双会话切换用例保留默认配置。

受控模型提供 16 条流。120 次切换验证模型选择、私有草稿、父子正文隔离、取消读取和模型调用次数。停止某个父树或单个子任务后，其余任务继续运行。[输出文件读取](../src/native-output-files.tsx)按会话、轮次和来源发布分页状态。翻页回调只引用当前页和翻页所需的状态，避免通过旧的来源表保留历次会话页面。内存测量方法见[多会话压力回归](background.md#多会话压力回归)。

同一原负载的普通构建对照中，限定来源前有81个≥50ms长任务，限定后为0（原门槛少于12不变），切换P50／P95为397／589ms。暖态时间线曾记录单次样式重算85–101ms、涉及约2万个样式元素；当前共享绘制按每个文字来源限定`:where`规则，保持逐字素、240ms渐显、18ms普通间隔及420ms整批上限。StaticRange与同Document先读色后绘制也保持原完整Text／选区，不通过降载、分组渐显或修改后台节流取得结果。相关单机微基准的两次阴性结果不足以代表Native结构，最终修复以原实际窗口对照为依据。

[会话缓存](../../../packages/ui/src/desktop/ConversationCache.tsx)按完整成本决定保留哪些页面。每个条目的变化回调只引用该条目、键和回收函数，避免间接保留整个旧目录和已移除的容器。

本轮相关原caller／recovery、context／compression、grants／models／drafts／sessions、extensions／Job输出／bundled Files、交互／问卷／历史／恢复／reasoning、Provider／实时权限及协作窗口，均通过原完整文件定向回归。夹具沿实际菜单明确选模型、准确冻结binding、同隔离HOME与fresh权限观察；保原完整字节／SHA、准确scope和ID、冷查回零业务重放、终态和lease／所属进程清理，未新增普通客户端诊断入口。Native产品与共享UI的本轮实现说明在本文和[UI owner](../../../packages/ui/README.md#markdown-消息内容)，历史日期的验证记录保留原事实。

### 大会话首次构建

首窗发布可读消息时，同一已选主会话的草稿可编辑。模型、权限及操作准备继续更新各自控件，发送、文件及控制操作仍按当前权限和原会话水位复核。主、子工具面板共用按确切展开状态挂载的内容，流式更新中打开工具会保持当前阅读位置。 [首窗与输入交接](../src/native.tsx) · [工具详情展示](../../../packages/ui/src/desktop/DeferredProcessContent.tsx) · [剩余设计与验收](../../../docs/plans/2026-12-11-desktop-conversation-critical-path.md)

[首次打开已有会话](../test/session-cache-performance-browser-runner.fixture.ts)时，已结束回复从预览换成完整正文的同一次布局中，阅读区按原跟随状态对齐底部或恢复手动阅读锚点。`--cold-widths` 在默认缩放的不同窗口宽度下，从正文首个可见帧开始核对操作栏的可见性和位置，覆盖深色窗口下的子 Agent 自动汇总，并在同一屏幕区域对比预览和全文的复制、分支、时间像素。完整回复经原作用域与正文摘要校验后立即可读，长 Markdown 在同一消息行补上格式。[会话展示准备](../src/native-history-preparation.ts)按 Store 与 Agent Session 分配独立 Web Worker。各 Agent 的历史行投影与长 Markdown 准备使用自己的队列，取消当前同步计算会退役所属线程。保留最多两个空闲线程以加速回访，展示树按原 ConversationCache 预算保留。读取消、Worker 失败和超时时保留已核实正文。图片字节由主窗口可信 frame 提交解码。 [正文渲染](../src/native-model-output-message.tsx) · [渲染读队列](../src/native-read-worker.ts) · [图片授权](../electron/image-display-host.ts)

子详情把正文增量绑定到当前 Store、父会话、选择代次及原子派发。摘要已持有准确派发时，子详情按 Main 确认的独立读取资格打开。父会话的正文、输入区和控制事实可以继续准备。游标读取沿已经核实的子详情身份继续。Main 以已核验的子消息、运行与模型执行标识准入[实时正文预览](../electron/child-reply-preview.ts)，在回包时复核。前台子详情只按帧展示与已保存前缀一致的公开增量，复制仍取已核实的正文。子回复在流式更新、完成和重开时都使用同一 Markdown 组件。子标签树淘汰后，按连接和历史代次隔离的有界缓存可在重新读取期间展示同一 Store、派发、上下文、消息、Run 和执行已核实的正文前缀。当前持久前缀须与缓存文本一致。重新挂载时允许原执行的已核实正文继续显示，同时按新读句柄核实后续内容。迟到的短前缀不能覆盖同一身份下已核实的长正文。活动正文的缓存只供显示，不授予复制资格，也不保存临时预览增量。大体积子回复在核实读取时用所属 Agent 的 Worker 预解析，缓存活动前缀时一并保留与文本匹配的解析结果，仍受正文展示缓存的条数和字节限制。预解析失败时由组件解析。 [子详情读者](../src/native-environment.tsx) · [Main 读取范围](../electron/background.ts)

2026-12-11 的独立子进程版本使用 Windows Electron 44.3.0、配套 Service 和 SQLite 3.53.4。1100 × 782 CSS px、DPR 1.5 下并行运行「Fork轨迹优化」和「Shell并发槽检查」的两个主 Run 与两个子 Run。分别占住父 Renderer、父历史 SQL、Service 控制线程及唯一写入线程约 4.4 秒。前 6 组中，每个子 Run 写入 10–11 段正文并原位绘制。暂停写入时已读消息、工具展开与阅读锚点保持，释放后继续提交正文。8 组共采样 5,468 帧，观察到的空白、工具重复、拆组、展开回退及锚点偏移均为 0。工具一次点击 21–53 毫秒打开。实际退出子只读 SQLite Worker 后，两个子详情分别在 408、424 毫秒可操作。切断事件流后分别在 1,193、880 毫秒内观察到三个更新片段。父 Run Worker 退出后，父 Run 分别在 387、78 毫秒记下失败，两个子 Run 都完成。两份归档的子任务用户消息挂上受控 PNG 后，点开到原图出现为 1.29、2.78 秒。 [Worker 恢复与背压](../../service/README.md#配套桌面的会话执行与读取)

终态后的估算通知沿主窗口的原事件订阅交给当前估算读者。一条可用通知与在途估算读取相遇时，由该读者在读取返回后复核原会话一次。 [估算到达与读取](../src/native-context-usage.ts) · [单一事件订阅回归](../test/isolated/native-session-navigation-dom.test.tsx)

2026-12-11，Windows Electron 44.3.0、配套 Service 与 SQLite 在最大化实窗 2560 × 1392 CSS px、DPR 1.5 下，各测主、子冷开三次。对照为同机同尺寸上一轮效果隔离版。Fork 主／子的首帧 P50 分别为 1157 → 842、580 → 647 毫秒，Shell 主／子分别为 703 → 577、392 → 342 毫秒。本轮相应 P95 为 972、656、601、345 毫秒。主窗口以目标正文和可编辑草稿计时，子窗口以目标正文和实际可用控件计时。Fork 主的首 IPC 回包到可操作 P50 为 577 毫秒，首窗 SQLite 查询 P50 168 毫秒，SQLite 排队低于 1 毫秒。Fork 子的回退分布在读取前、IPC 与回包后的布局，三轮首窗 Service P50 为 224 毫秒。

分别暂停父 Renderer、父历史读 SQLite、父文件 Worker 和 Service 控制线程约 4.4 秒，两个子窗口继续从持久游标原位增长。所有十组暂停用例共采样 6,861 帧，未观察到空白、串会话、分组拆合、工具重复或展开回退，已跟踪的阅读锚点偏移为 0 CSS px。每组实际点击一次工具，19–36 毫秒内打开。活跃子详情从父会话回切的六次用时 540–733 毫秒。断线并人为暂缓父 View 后，Fork 子详情首次目标读回包于恢复网络后 233 毫秒到达，Shell 主会话首次读回包约 2.12 秒。两组重连均保留原正文与阅读锚点。 [Service 阻塞实测](../../service/README.md#配套桌面的会话执行与读取)

复验发现一次 2.35 秒的活跃子详情回切，父会话选择 IPC 占 1.95 秒，子窗口收到分栏位置后约 22 毫秒画出。共享分栏以宿主已确认的子会话读取资格及准确派发 ID 开放子标签，父会话仍准备自身历史与输入区。将两份日志中已完成的受控子详情存入隔离副本，分别重复回切三次并由夹具暂停父 View 请求。Fork 从 2149–2377 毫秒降至 753–844 毫秒，Shell 从 2139–2160 毫秒降至 428–450 毫秒。最终制品六次均在父请求释放前恢复可操作的子正文、工具展开状态和原阅读锚点。

另一带输出附件的隔离副本采到 771 个有效合成帧，覆盖首次打开、贴底回切和上翻后回切，其中 28 帧有可见文件卡。滚轮操作先确认实际滚动完成，回切样本未观察到定位超差。带输入图片的短会话在 1100 × 782 与 2560 × 1392 的实际窗口之间切换，128 帧保留顶部位置，图片在加载后保持可见。「结论如何」的 12 帧均保持一行，回切锚点、键盘全选及搜索焦点通过。[共享视口行为](../../../packages/ui/src/desktop/Conversation.tsx)

支持最新会话窗口的配套 Service 可以在选择主会话时，根据已核实的目录身份并行读取首窗和原会话 View。Main 核对 Store、会话、选择代次、上下文、序号上界及快照游标后交付首窗。不匹配时按新 View 的水位读取。已核实的轮次、工具入口及计划审阅和正文随同一页进入展示。首窗可读后，输入区可以接受草稿，发送、Fork、文件访问和执行控制沿原动作准入。模型用量和补充产物来源在首屏布局后读取。较早历史由自己的读者补入。[会话读取](../electron/native-caller.ts) · [展示事实](../electron/conversation-window.ts)

桌面主会话和子详情以最近 24 条记录定位首窗。配套 Service 支持轮次锚点时，在同一消息水位向前覆盖已核实的原输入，并批量携带正文、Run 和工具事实。扩展首窗用 2.25 MiB，普通页用 1.5 MiB。超出预算的历史从原连续边界续读，长正文仍沿原消息按块读取。旧 Service 继续交付普通首窗。[会话页预算](../../service/README.md) · [分页回归](../test/isolated/native-history-incremental-http.test.ts)

首窗已覆盖当前读取水位、且无需应用缓存变更时，主会话读者首次发布完整基线。SQLite 使用原公共记录位置确认续页，恰好填满一页也可一次读完。消息列始终按自然高度从顶部排版；跟随末尾时只在实际滚动范围内定位。放大窗口、收起工具和图片布局变化时继续使用同一规则。[主会话读者](../src/native-history.ts) · [视口回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

[主会话历史](../src/native-history.ts)把缓存节点复用和正文可见性分开。完整历史已核实、末条消息已完成、没有活动运行且持续观察 Store 变更时，点击可直接恢复目标缓存正文和草稿。[Main 的变更观察](../electron/caller/observation.ts)最多跟踪最近离开的 12 个会话标识。收到目标的消息、运行、会话变更或历史回收通知时，撤销直接显示资格。观察中断或跟踪标识淘汰同样撤销。Renderer 继续核对连接、Store、工作区、会话、历史代次、上下文和目录中的序号与活动状态。

对仍在运行或已失效的缓存会话，Renderer 在选择及历史窗口核实期间保留同一缓存范围内的原页面，暂停正文读取和交互，侧栏仍可改选。目标仍有计划审阅、工具审批等需要专用操作区的交互时，历史版本核对成功只确认正文，仍须等目标操作区就绪。等待期间再次选回原会话也保留原页，直到本次选择核实。已经显示的只读缓存页可承接下一次快速改选，即使本次新消息列表仍在读取。标题、正文和输入区一起切换，跟随末尾时直接定位到最新消息，手动阅读仍沿用原锚点。选择失败、权限不可用或缓存范围失效时退出等待。[后台增长回归](../test/conversation-growth.fixture.ts)从点击起核对原页面、加载提示、目标版本、底部距离和末条消息位置，覆盖 4 轮增长至 600／2000 轮、长正文、工具、慢回包和中途改选。

[Main](../electron/caller/directory.ts)在首次取得目标视图时核对历史缓存。如果 Store 游标推进且序号上界未变，查询至多一条变更，此时仅完整空页可以证明旧版本仍适用。通过后发送内部 `history.checked`，Renderer 复核本次选择和已完成历史的版本，允许提前展示原节点。以上两条展示路径都不恢复读取、发送或其他操作权限。无窗口且无游标的旧服务保留已完成历史的只读预览，未确认的活动回复仍等待读取。重连时已在阅读的正文继续遵守原有恢复规则。

打开窗口期间，[尾部增量](../src/native-history-tail.ts)使用带 previews 的 changes 请求。[Main](../electron/caller/messages.ts)为其保留独立的可取消读取，不写入授权用的已观察消息或完整历史恢复凭据。只将完整、已核实且有界的批次叠加到当前显示。遇到跨页变更、大间隔、过期或失败时，完整读取继续核验并接管。后续历史页与索引按[主线程时间预算](../src/native-history-budget.ts)让出执行权，大批量首次基线通过 React 过渡提交。普通流式变更、撤销和选择保持原优先级。见[历史回归](../test/native-history.test.ts)和[真实服务回归](../test/isolated/native-history-incremental-http.test.ts)。

主会话展示近期历史时，最新轮次仍在读取工具回执也能显示已核实的消息。[历史工具按需读取](../src/native-history-tool-demand.ts)保留原始时间线和读取水位。原输入、本地已完成 Run 和最终回复齐全时，先根据原工具调用或窗口回执判断能否延后构建工具行。普通文件读取、网页搜索、技能读取和无需环境或后台核对的前台命令可等展开时再补齐。缺少工具类型且仍有调用身份的旧记录按实际可见轮次核实。没有可靠归属、含独立卡片、写入、规划、后台任务、需要核实 Shell 环境或当前已观察到活动的轮次继续使用原读取路径。服务随历史页返回的事实仍按原身份核对，模型调用只用来选择读取时机。见[读取范围回归](../test/isolated/native-history-tool-demand.test.ts)。

工具名称、目标、结果和操作资格继续来自原回执与当前选择。工具和文件目标在同一读取范围内[按帧合并中间更新](../src/native-history-publication.ts)，已完成的读取与失败直接发布，切换范围会撤销排队中的更新。最近的预览批次和 Shell 命令续页可先发布已核实的同批工具。工具组和详情逐层挂载，收起时不会被迟到结果重新打开。见[近期历史回归](../test/isolated/native-history-presentation-dom.test.tsx)和[大历史实窗回归](../test/initial-render-performance-browser-runner.fixture.ts)。

主、子读者从已核实窗口的续页位置计算展示范围是否连续覆盖历史起点。回切恢复消息与这份覆盖证据，收到新尾页时只在它与已核实前缀相接或自身覆盖起点的情况下确认连续。增量重试和未核实前缀的旧版预览保留可读消息。当前读者的待确认、近期页和完整基线状态负责读资格与操作衔接。首窗尚未撑满视口且仍在补页时，先在未显示的消息区量测自然高度。跨页投影的原输入仍落在首个可见范围时，不把它视为连续覆盖。确认首屏范围或历史起点后，正文和位置一次显示。主会话按该选择的视口需求逐页提供布局材料；视口就绪即显示，若下一帧仍未填满则先显示已核实的内容，更早历史积满已核实的基线后一次补入，不重新遮住已显示的正文。回切前仍在执行的主会话，缓存正文不单独抢先显示；缓存水位落后时以当前选择读取近期正文后再接管。已经打开的活动会话仍实时显示新内容。已有读区按阅读锚点和跟随状态校正。主窗口从同一发布状态取正文与覆盖范围。[历史覆盖与合并](../src/native-history-pages.ts) · [子详情核实](../src/native-background.ts) · [共享视口](../../../packages/ui/src/desktop/Conversation.tsx)

跨页轮次的原始输入随近期窗口同次投影，按原消息 ID 合入展示。连续页游标仍以已覆盖的消息范围为准，跨页工具组继续核对原有成员事实。短窗口连续覆盖历史起点且内容放得下时从顶部发布；会话已显示后，补页沿原锚点校正。子详情可由首窗事务确定消息上界，较早页逐批提交，并继续按当前游标合并新正文。当前窗口和权限核实后，正文句柄绑定 Store、子派发、上下文选择与原消息版本。完整模型正文在进入视口或展开对应思考时按条读取。历史和自动正文读取出现临时失败时保留已核实的展示，由当前详情和消息读者在后台重试，各自继续受原读取资格约束。[子详情校验](../src/native-background.ts) · [子详情恢复](../src/native-environment.tsx) · [模型正文](../src/native-model-output-message.tsx)

主会话与子详情共用首窗布局和较早页的发布条件。呈现过真实消息才记录阅读状态。短首窗跨页展示带工具的轮次时，等连续范围覆盖该轮原输入，再一起发布已核实的输入、正文和过程。铺满视口的近期窗口沿实际末端定位。子详情将暂不需要呈现的较早页暂存，并把其中的消息、轮次、工具回执和句柄在同一次提交中发布。旧工具按持久记录位置排列，已经观察到的实时工具按原派发顺序接管回执。已读缓存和流式正文仍由当前读取游标推进。[历史发布条件](../src/native-history-pages.ts) · [子详情读者](../src/native-environment.tsx) · [首窗布局与阅读状态](../../../packages/ui/src/desktop/Conversation.tsx) · [工具顺序](../src/native-tool-messages.tsx)

主、子会话从当前会话状态确认读取水位，使用同一 SQLite 窗口、批次校验、按消息 ID 合并逻辑和 Message Scroller。近期页与原有读区合并，完整补页或持久变更确认覆盖后才应用删除。缓存子详情按已应用的游标续读，完整历史和工具权限复核可同时进行。子详情的适配层还核对原派发、父会话及本次访问资格。已有的批次组按原 Model 和调用顺序保留，持久工具回执沿原执行行接管。短暂缺少同一来源回执时保留已确认的组和打开状态。已折叠的大工具结果可从原项展开并读取，错误和重试留在该项。历史 Worker 批量准备基础消息投影和较长 Markdown，Renderer 负责最终归组、权限状态、行布局和交互。[消息合并与批次校验](../src/native-history-pages.ts) · [窗口证据](../electron/conversation-window.ts) · [历史 Worker](../src/native-history-preparation-worker.ts)

点击带准确派发 ID 的子详情时，主窗口直接启动该目标的读取与展示准备。已核实的子目录项可用于并行查询首窗，发布前仍复核准确载体和当前上下文。2 MiB 内的准确目标只读首窗及游标回包通过一次二进制传输核对字节数和摘要，更大的回包沿同一读句柄分块。重连按原游标继续回放，核实期间保留已读正文、展开和阅读位置。完整子详情和控制事实按当前父会话观察衔接，文件操作在发出时复核权限。 [子读取准入](../electron/background.ts) · [子详情恢复](../src/native-environment.tsx)

主、子视口由同一次窗口布局分配宽高。滚动条预留空间由固定探针的内容宽度决定，会话摘要观察实际分栏尺寸。阅读位置按消息身份和行内偏移恢复。 [会话页布局](../../../packages/ui/src/desktop/SessionPage.tsx) · [共享视口](../../../packages/ui/src/desktop/Conversation.tsx)

2026-12-12 在 Windows Electron、配套 Service 与 SQLite 上用「Fork轨迹优化」「Shell并发槽检查」隔离副本复验。夹具暂缓真实首窗回包，在首帧前后连续调整系统窗口。四类归档首帧的实际尾部误差小于 1 CSS px，均有用户消息、正文和工具入口。首帧后的 3,574 份布局样本未出现目标消息空白、串会话或重复。主会话 3 次瞬时布局读数偏离尾部，捕获的 129 个可核合成帧均显示尾部。展开工具后，上翻和缩放完成后的阅读锚点偏移为 0 CSS px。两条子详情另实际拖调面板宽 126 CSS px、高 74 CSS px，阅读位置保持。运行样本中分别暂停父读 SQLite 和 Service 控制线程约 4.4 秒并各缩放四次，子内容区最小宽度由 32 增至 310 CSS px。修复后的 1,370 个采样帧内，子正文各继续提交 10 段，展开状态与锚点保持。 [视口与槽位校验](../test/native-content-layout.test.ts) · [导航和原槽位回归](../test/isolated/native-session-navigation-dom.test.tsx)

2026-12-11，Windows Electron 44.3.0、配套 Service 和 SQLite 在 2560×1392 CSS 像素、DPR 1.5 的最大化实窗上，按相同隔离日志各测三次冷开。主会话的可操作首帧要求目标正文和可编辑输入框，子详情同时要求独立 View 已展示和控件可操作。下表为毫秒中位数。Shell 子详情使用同一日志副本中保存的受控子会话。

| 场景 | 改前 | 改后 | 改后范围 | 达到 500 ms |
|---|---:|---:|---:|---:|
| Fork轨迹优化 · 主 | 3521 | 908 | 900–1142 | 0/3 |
| Fork轨迹优化 · 子「Fork 文档同步」 | 1807 | 413 | 412–436 | 3/3 |
| Shell并发槽检查 · 主 | 2865 | 529 | 526–544 | 0/3 |
| Shell并发槽检查 · 子 | 1470 | 668 | 649–1003 | 0/3 |

归档 Fork 子详情从点击到读取 IPC 由 647 ms 到 80 ms。往返由 714 ms 到 189 ms。上轮运行中的 Fork 慢样本，首 IPC 的 1267 ms 中约 275 ms 等待当前派发与连接核实，989 ms 读取首窗，SQLite 实际查询约 38 ms。两条主会话首次 State 分别由 513 ms 到 181 ms、523 ms 到 124 ms。改后 Fork 主会话仍有约 692 ms 从展示页 IPC 回包到可操作帧。在 Shell 子详情，首窗 Service 与 SQLite 查询分别约 319 ms 和 19 ms，剩余等待集中在共享 Service 的请求路径。1003 ms 的慢轮与父会话历史和工具事实补读重叠。

Windows Electron 44.3.0 与配套 Service、SQLite 在两份隔离日志上用 2560×1392 CSS 像素、1.5 倍像素比复测轮次锚点。相对 `fd7bfa785`，「Shell并发槽检查」冷开可读合成帧由 559 ms 到 465 ms。首包由 24 条到 72 条，输入框可编辑且会话准备结束由约 1.40 秒到 1.10 秒。「Fork轨迹优化」最新输入已在普通首包内，两次冷开可读帧由 525–531 ms 到 548–601 ms。该场景仍受后续页面与 Renderer 调度影响。「Fork 文档同步」冷开可点工具的合成帧由 1017 ms 到 639 ms，137 条记录由四次历史窗口合并成一次。在流式回放过的副本上，另一次冷开用时 1118 ms，仍为一次窗口请求。两轮首帧均有原用户消息、正文与原工具组，回切及工具展开保留阅读位置。两个主会话的缓存回切未见空白或串会话，贴底误差不超过 1 CSS 像素。带人为父会话复核延迟的归档重连中，子读者首个回包由 2009 ms 到 319 ms。最终构建的 354 个子详情重连采样帧和 370 个 Shell 重连采样帧均保留已读正文，锚点偏移为 0 CSS 像素，子详情展开组保持。并发流五次回切均能继续更新。父会话复核仍被夹具延迟时，第 581 和 673 ms 连续两次观察到子正文增长，两条主流和一条子流最终均在 SQLite 结算。子详情和 Fork 主会话的冷开样本仍超过 500 ms。

Message Scroller 的视口与内容容器接入 [TanStack Virtual](../../../packages/ui/src/desktop/conversation/use-conversation-virtualizer.ts)。初次用已有高度或 144 CSS 像素估计，取首批实测行高中位数校准未测行。视口前后各预留 8 行，典型行高达到视口高度时各预留 2 行。活动轮次单独保留，离屏间隔按虚拟行起止位置留白。原生滚动越过已挂载范围时在同一次滚动事件中补齐视口。离屏空间使用各行的实测小数高度，换宽后以原行高作为暂估并更新可见行。输入附件和后到的输出列表沿所在行修正高度。手动阅读时保留测量前的消息及行内偏移，跟随末尾时更新到新的实际底部。选择和焦点所在行继续挂载。分支来源分隔线沿同一位置进入窗口。消息导航可定位未挂载条目。全选先构建已读部分，清除选区后恢复按视口挂载。[视口布局](../../../packages/ui/src/desktop/conversation-window.ts)

主会话草稿区沿目标 Store 与 Session 同步参与首屏。可恢复的输入快照有独立于模型显示的准入，在选择交接中以原草稿范围挂载只读输入框。已确认的待处理交互可以隐藏该输入框。新选择就绪后同一输入节点接管原草稿，发送、权限及停止沿当前观察重新准入。临时缺少会话详情的目录回包沿同一目标保留展示，把操作留到当前视图再次确认。旧会话的草稿及待处理交互留在原会话。[会话呈现回归](../test/isolated/native-history-presentation-dom.test.tsx)

缓存目标恢复正文和输入框的同时，Main 开始核实目标会话。新选择的回包在缓存树获得一次绘制机会后接管，同一轮选择的读取、失败和迟到回包继续受当前代次约束。窗口历史由 TanStack Virtual 测量行，Conversation 统一处理贴底、手动阅读和导航的滚动写入。会话页在写入视口所用的布局变量之前统一读取标题和输入区尺寸。侧栏会话日期在提示内容挂载时格式化。[选择交接](../src/native.tsx) · [消息视口](../../../packages/ui/src/desktop/Conversation.tsx) · [会话页布局](../../../packages/ui/src/desktop/SessionPage.tsx)

2026-12-12，真实 Windows Electron 44.3.0、配套 Service 和 SQLite 3.53.4 使用两份隔离日志比对连续原生尺寸更新。1330 × 816 CSS px、DPR 1.5 下宽高往返三次，Fork 主窗的 Renderer 帧间隔 P95 由 231.3 ms 降至 56.6 ms，Shell 主窗由 112.2 ms 降至 25.1 ms。Fork 同时打开「Fork 文档同步」，主、子共用 `index.html` 的 Renderer，调试目标中有两个会话展示 Worker。放大与还原后，主会话的手动阅读锚点和该短子会话的顶部位置偏移均为 0 CSS px。本轮帧间隔来自动画帧回调，覆盖程序驱动的原生窗口缩放。 [窗口位置与焦点回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx) · [Worker 隔离回归](../test/native-read-worker.test.ts)

同一架构用「Fork轨迹优化」和「Shell并发槽检查」的隔离副本运行本机受控模型。各自暂停父历史 SQLite 查询 4.4 秒并变更原生窗口宽高四次。每个子会话持久提交 11 段正文。606 与 609 个 Renderer 样本中，空白、行重复、归组变化和已展开工具回退均为零，原用户消息锚点偏移为 0 CSS px。两条子详情的工具一次点击分别用 55 和 47 ms 展开，六次切回的可操作采样为 18–25 ms。主、子 Run 均在 SQLite 确认完成。 [子详情回归](../test/isolated/native-session-navigation-dom.test.tsx)

2026-12-10，同一 Windows Electron、Service 和 SQLite 隔离副本在原生 1100×782 CSS px、1.5 倍设备像素比和深色主题下做前后对照。两份日志各八次缓存回切，点击到正文、目标草稿同帧可见的中位数由 192 ms 降至 166 ms，输入框可编辑由 409 ms 降至 380 ms。修复版回切的 1,033 个 Renderer 采样帧内，原输入节点持续可见，空白、加载和串会话帧均为零。「Fork轨迹优化」及「Shell并发槽检查」各一次冷开分别为 479 ms 和 296 ms，对照为 433 ms 和 299 ms。实窗打开会话摘要时，右栏与输入区均位于窗口内。样本覆盖本机两份历史，点击耗时随渲染和调度负载变化。

在同一原生窗口中叠加三路流式输出，并人为延时执行和目录结果。首次回看运行中的主会话为 710 ms，运行中子详情冷开为 765 ms，均超过 500 ms。对应首个会话窗口在 Service 中用时约 57 ms 和 55 ms，SQLite 查询约 37 ms 和 11 ms，排队均低于 1 ms。子详情窗口在点击后约 112 ms 已返回 Main，Renderer 约 740 ms 后首次采到可操作状态，其间最重的单个主线程任务为 167 ms。五次子详情回切为 115–269 ms，较新正文于 94–247 ms 进入采样帧。121 个子详情采样帧中分组和已展开行稳定，阅读锚点偏移均为 0 CSS px。断开通知流时保留读区，恢复后继续追加，三个 Run 均在 SQLite 结算完成。

已核实的近期批量历史可以接管权限入口及对应的输出读取。权限控件在选择复核期间保持该会话最后核实的模式或禁用的审核方式入口，忙碌反馈用于权限变更。输出文件卡的展示按已核实的 Store、Session 与观察覆盖保留，独立的当前选择仍负责读取和操作。冷开的已核实文件卡与回复同帧显示。暂未核实、读失败或旧 Service 没有投影时先显示正文，文件列表随后原位接管。历史边界以及文件卡数量变化在提交阶段同步校正视口，尺寸观察继续处理独立的尺寸变化。[权限与历史准入](../src/native.tsx) · [输出读取和保留](../src/native-output-files.tsx) · [视口和锚点](../../../packages/ui/src/desktop/Conversation.tsx)

首屏输出文件与消息共用读取水位和原 Run。Main 只把仍覆盖当前展示范围的已核实文件页交给 Renderer。父轮用原派发关联子文件来源，子详情沿原子 Run 使用同一文件卡和列表读取。已核实的空页可直接接管。更早轮次、后续文件页及独立失败重试继续使用输出接口。文件变更按原会话及 Run 使列表重新读取，权限撤销使旧展示失效。打开、另存与编辑沿当前文件入口重新核对目标和权限。[窗口状态](../electron/output-display-versions.ts) · [限额与兼容](../../service/README.md)

2026-12-10，使用同一版 Service、SQLite 和原生 Windows Electron 44.3.0 对照 18:34 输入区交接版、19:43 附件等待版及首屏文件投影版。深色窗口为 1100×782 CSS px，设备像素比 1.5。四轮中「Fork轨迹优化」点击到正文可见且输入可编辑的冷开中位数为 290、461、329 ms，「Shell并发槽检查」为 254、382、247 ms。投影版 8 次为 203–392 ms。32 次缓存回切无空白、串会话及正文出现后 Loading，两个会话中位数为 113 和 101 ms。普通滚轮的四组 P95 中位数在 Shell 约 12 ms，Fork 为 31 ms，附件等待版约 22 ms。

投影版中 Fork 与 Shell 的首个 HTTP 窗口分别用时 71 和 62 ms，其中 SQLite 查询为 29 和 24 ms，SQLite 排队约 0.02 ms。HTTP 回包到 Renderer 首个可读采样帧分别为 146 和 112 ms，包含 Main、IPC 与 Renderer，最长单个 Renderer 任务的中位数为 117 和 77 ms。均为同批中位数。带三张真实字节的本地测试文件卡样本在延迟独立附件读取时仍于 491 ms 同帧显示正文和三张卡，点击卡片实读正文。移除可选字段并让首个独立请求返回 503 后，正文于 282 ms 显示，约 1.34 秒后文件卡在原轮次补入。

「Fork 文档现状」的测试文件卡在父轮保留原子来源标签。子详情在主历史补齐后与补页重叠时分别于 369 和 395 ms 的 Renderer 采样帧同时显示正文与该卡。两次均在子详情中直接点击并读到原文件字节。补上了子详情 Reader 对首屏文件字段的范围校验，归属不符时丢弃可选文件页并交付已核实的子消息。另一次 27 次回切的合成器采样覆盖 9 次手动阅读位置，锚点偏移均为 0 CSS px，18 次贴底回切偏差不超过 1 CSS px。[子详情范围回归](../test/native-background.test.ts)

等历史补齐后，用附件等待版和最终构建分别补测两轮滚动。Fork 的 P95 范围为 10.2–12.1 ms 和 11.7–14.1 ms，Shell 为 8.5–9.8 ms 和 7.4 ms。八组均未采到达到 50 ms 的间隔。两条历史的滚动范围分别保持约 1,120 和 3,122 CSS px。

2026-12-10，继续在原生 Windows Electron、Service 和 SQLite 的两份日志副本复核。为「Fork轨迹优化」的隔离副本加入四个本地文本测试产物。对照组的首次权限请求为 2–16 ms，权限入口因历史补页持续处于忙碌。修复样本里，该会话的权限入口由点击后 1,933 ms 可操作提前到 518 ms。对照组的目标回复先于附件显示，后续偏移约 245 CSS px，产物到齐用时 2,175 ms。修复样本的其他可读正文于 421 ms 显示，目标回复与四张文件卡在 860 ms 同帧显示，目标回复之后的位置不变，跟随底部期间采样偏离不超过 1 CSS px。缓存回切保留四张文件卡，手动上翻再切回的原阅读偏移为 0 CSS px。两份日志未复现从顶部跳到底部的完整路径，短近期页补入后续行时的提交时序由定向视口回归覆盖。[视口回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

两份隔离日志分别使用「完全访问」和「自动审核」。五次缓存回切的 464 个采样帧中均显示对应权限，忙碌、空白和串会话帧为零，回切中的产物继续显示。点击测试文件卡打开对应预览面板且 Service 返回文件字节，预览在对照版和修复版均显示「预览失败」。生产 Renderer 的深浅主题文件卡逐帧回归与桌面权限切换回归通过。会话壳测试的六项冷开草稿、模型、用量及定时任务返回断言在本次改动前后的定向执行均失败。[文件卡回归](../test/native-history-presentation-browser-runner.fixture.ts) · [权限回归](../test/isolated/permission-switch-browser.test.ts) · [会话壳回归](../test/isolated/native-session-shell-dom.test.tsx)

2026-12-10，扩大原生 Windows Electron 44.3.0 窗口并换用四份独立的历史副本，沿配套 Service 和 SQLite 对照冷开。最大化时「Shell并发槽检查」的近期页在补页前没有滚动范围，慢补页对照出现 39 个仅显示用时的合成器帧。改为让未撑满视口的近期页贴底，并把单独的用时和待文件读取的回复一起显示。修复后四份历史及额外慢补页试验共 1,563 个可见内容合成器帧，首个有消息的帧距离阅读区底端均在 1 CSS px 内，没有仅显示用时、内容出现后空白或串会话的帧。三份历史各加入三张本地测试文件卡。常规四次冷开的首个消息帧为 415–1,016 ms。慢补页样本首个消息帧为 642 ms，文件卡在 706 ms 出现。普通尺寸下两条会话共 27 次回切，其中 18 次保持贴底，9 次手动阅读回切包括滚到历史顶部，锚点偏移均为 0 CSS px。[会话视口回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

早先的测试副本出现「完整回复读取失败」。抽测 30 个失败文件，副本字节与原件的 SHA-256 一致，副本的 ACL 校验失败而原件通过。用 Windows 原生发布路径重新制作隔离副本后，四个常规最大化样本的 20 次完整回复请求均返回 HTTP 200，实窗点击测试输出卡也读到了文件正文。该结果覆盖经过核实的副本与本机读取环境。

2026-12-10，Windows Electron 44.3.0、配套 Service 和 SQLite 用隔离副本复测短会话。深色窗口最大化为 2560×1392 CSS px，设备像素比 1.5。「工具介绍」只保存一问一答，修复前首帧多出的顶部留白为 699.8 CSS px，会话加载完成后依旧存在。修复后首个有正文的合成器帧在 263 ms 从正常顶部排版。两条短会话共 9 次缓存回切均从顶部显示，位置偏移为 0 CSS px。在 1100×782 窗口把请求限额设为恰好两条时，原一问一答仍从顶部显示，Service 只收到一个会话窗口请求。

同一构建对「Shell并发槽检查」和「Fork轨迹优化」在 1100×782 窗口逐帧核对长会话首屏和回切，两份隔离日志各带三张测试文件卡。冷开首个消息帧分别为 377 与 422 ms。27 次回切中，9 次手动阅读的锚点偏移为 0 CSS px，18 次跟随末尾的偏差不超过 0.67 CSS px，未采到回切空白或串会话帧。最大化并人为延迟补页时，Shell 的第一帧没有滚动范围却已贴底，补页时原回复位置变化小于 1 CSS px，实点文件卡读到了原字节。另一个分多页但折叠后未占满视口的 91 条记录样本，补页前后同一回复偏移为 0 CSS px。附测「Fork 文档现状」子详情，正文和原来源文件卡在约 519 ms 的同一 Renderer 采样帧显示，点击后读到了文件字节。[会话视口回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

历史覆盖规则统一后，同机 Windows Electron 44.3.0、配套 Service 与 SQLite 抽测隔离副本。「工具介绍」和另一条短主会话冷开与 9 次回切均在顶部，位置偏移为 0 CSS px。两份带测试附件的长日志冷开首个消息帧约为 540 与 482 ms，均贴底。27 次缓存回切没有采到空白或串会话，9 次手动阅读的锚点偏移为 0 CSS px。子详情用两种真实页边界作验证。10 条记录的「桌面发送UI」首窗返回历史起点，采用自然排版。其长回复实际超出视口，完整正文接管的前后版均有约 41 CSS px 的回复外框顶部位移，末端偏差小于 1 CSS px。148 条记录的「Fork 文档现状」首窗返回续页位置，首个可读帧按共享规则贴底；人为延迟补页时，同一回复位置保持。原子文件卡在另一次打开中随正文同帧显示，点击可读到原字节。[子详情回归](../test/native-background.test.ts) · [共享视口回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

同一 Windows 实窗用本地受控 Provider 在两份长日志副本开启两条主流及一条子流。五轮往返的 137 个可读子详情采样帧中，消息和展开的工具组持续可读，阅读锚点偏移为 0 CSS px。从回切到新正文出现为 79–208 ms。人为中断事件流期间保留已读内容并显示刷新失败反馈，恢复后约 1.21 秒收到新正文。三条 Run 在 SQLite 均完成。该样本的运行中子详情首个可操作采样帧约为 509 ms。定向回归另核对迟到快照、游标过期和原权限校验。[子详情恢复回归](../test/isolated/native-environment-child-recovery-dom.test.tsx) · [实际 HTTP 历史](../test/isolated/native-history-incremental-http.test.ts)

同日以实际 Windows Electron 44.3.0、原 Service 和 SQLite 隔离副本复现窗口放大的样式问题。1100×782 切到 2560×1392 CSS px，设备像素比为 1.5。旧样式的「测试浏览器自动化」在小窗口从顶部开始，最大化时展开的过程产生约 306 CSS px 顶部留白，收起后增至约 422 CSS px。「检查最新会话为何图片」原有约 250 CSS px 顶部空白，最大化后增至约 860 CSS px。移除消息内容的底端对齐后，两份历史在最大化及恢复时的额外顶部偏移为 0。复测过程展开后最大化、在大窗口收起、恢复原窗口、滚到底再最大化，471 个 Renderer 采样帧均保留可读消息，带图片原会话的缩略图继续显示。小窗口滚到底后最大化，在整段历史放得下的视口里回到自然顶部。

同一构建在最大化窗口对带图短会话做冷开和两条短会话共 9 次交替回切，首个可读画面均从顶部显示。带图样本的冷开首个可读合成器帧约为 724 ms。普通窗口下两份带附件长日志冷开首帧为 443 和 408 ms，27 次回切未采到空白或串会话，9 次手动阅读锚点偏移为 0 CSS px。最大化并为旧页人为增加 215 ms 延时后，Shell 首个可读合成器帧约为 880 ms，补页全过程的末端滚动误差小于 1 CSS px，点击文件卡读到了真实字节。子详情复测完整首窗和需要续页的首窗，首个正文帧均按各自真实滚动范围定位。[视口与缩放回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

2026-12-10，Windows Electron 44.3.0、配套 Service 和隔离 SQLite 逐帧复测「测试浏览器自动化」。操作栏一直为 28 CSS px，原来的冷开位移发生在补页触发行量测时。消息行从首屏使用同一布局上下文后，同一栏在普通窗口的位移从 7.92 降至 0.08 CSS px。回切和悬停、聚焦期间位置一致。在 2560×1392 CSS px 窗口冷开和回切时，两条受测回复的操作栏均保持原位置。另测过程展开后最大化、收起和恢复窗口，内容放得下时从顶部排版。「Fork轨迹优化」隔离副本以本地受控流复测，原先确认最终回复时操作栏增加 39.20 CSS px 的布局高度，流式末段预留相同空间后，实际控件接管时高度变化为 0 CSS px。正文保留原消息节点。[回复操作栏浏览器回归](../test/history-isolation-browser.fixture.ts)

2026-12-11，Windows Electron 44.3.0、配套 Service 和原日志的隔离 SQLite 副本复现「Fork 文档A」。原构建在 516 ms 已显示轮次，序号 3 的输入于 6,956 ms 出现。首窗携带输入后，普通冷开中输入和轮次在约 586 ms 同帧显示。对第一份较早历史页和第一条模型全文各加入 5 秒请求延迟，另一轮冷开在约 424 ms 同帧显示，缓存回切约 43 ms。延迟场景从首个可读帧至 7.3 秒，原输入一直为一条且距视口顶部 16 CSS px，同一组工具入口数量稳定。上述时长为 Renderer 逐帧采样。 [真实 HTTP 窗口](../test/isolated/native-history-incremental-http.test.ts) · [布局回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

关闭诊断的当前构建再次测「Fork 文档A」，原输入和轮次同帧的合成器冷开为 473 ms，缓存回切为 63 ms。首窗 HTTP 用时 89 ms，Service 处理 68 ms，其中 SQLite 查询约 24 ms、排队约 0.01 ms。另一轮将较早页与全文各延迟 5 秒并让首条全文返回 503，冷开为 386 ms，回切为 55 ms。后台重读返回 200，1,218 个可读采样帧内原输入始终只有一条，距视口顶部 16 CSS px，读取失败提示和重试按钮出现次数为零。工具组一次点击展开，三次回切后状态和阅读位置保持。与权限回归并行的一轮出现 1.53 秒的 Renderer 冷开，其中首次子窗口 GET 在点击约 955 ms 后发出，HTTP 用时 338 ms。500 ms 仍是目标，受并发负载影响。

同一关闭诊断的构建在「Shell并发槽检查」「Fork轨迹优化」的隔离 SQLite 副本运行两条主流与一条子流。运行中子详情五次回切首个可操作合成器帧为 82–139 ms，最新正文于 68–279 ms 到达。160 个可读采样帧内分组、展开与阅读锚点保持，锚点偏移为 0 CSS px。主动中断事件流约 800 ms，断开到恢复采集 157 帧，已读正文持续留在原位，读取失败提示和重试按钮出现次数为零。恢复连接后约 1.05 秒收到新增正文，三个 Run 均在 SQLite 完成。[子详情恢复回归](../test/isolated/native-environment-child-recovery-dom.test.tsx)

同轮在 1100×782 CSS px 的独立带产物副本冷开「Fork轨迹优化」「Shell并发槽检查」，首个可读合成器帧为 619 和 292 ms，正文与三个文件卡同帧，首帧距真实末端小于 1 CSS px，且实际预览读到文件正文。Fork 作为第一个目标时，若在预览文件后进行回切，当前构建和开场输入变更前的参照构建都复现了短暂位置偏差。跟随底部时至多约 162 CSS px，前三次手动阅读回切为约 23 CSS px，随后恢复；此场景仍有待解决。运行中子详情读区和恢复结论取自单独的三路流式回放。

2026-12-11，关闭诊断的 Windows Electron 44.3.0、配套 Service 与 SQLite 隔离副本逐帧核对「Fork 文档同步」和「Fork 文档A」。旧版「Fork 文档同步」的工具组先于同轮原正文出现，加载时写出的阅读状态使首次打开绕过首窗核对，旧工具也曾按页到达顺序排列。修后「Fork 文档同步」正常冷开及回切的首个可操作合成器帧为 1,474 和 65 ms。「Fork 文档A」延迟早页和全文各 5 秒的冷开和回切为 5,761 和 64 ms。两组共 1,565 个可读采样帧，原输入、可读正文和工具组同帧出现，分组控件和标题顺序一致。「Fork 文档同步」一次点击展开，三次切回后保留展开且锚点偏移为 0 CSS px。原输入靠前而工具末页不足一屏的场景仍需取得其间的连续历史，正常冷开样本超过 500 ms。[跨页首窗回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx) · [历史工具顺序回归](../test/native-tool-messages.test.ts)

2026-12-10，Windows Electron、配套 Service 与隔离 SQLite 中，两份指定历史副本的正文和草稿区一起进入首个 Renderer 采样帧。「Fork轨迹优化」冷开为 270 ms，「Shell并发槽检查」为 196 ms。八次缓存回切均在点击后的第一个采样帧同时显示目标正文及草稿。人为延迟了选择和三份只含目录的回包，1,092 个可读采样帧中输入区未消失，输入节点、草稿归属及纵向位置均保持。一次较早的构建曾在同场景出现 23 个正文可见而输入框消失的帧。

同机 360 行合成历史的快滚空帧由 6/136 降至 0/64，拖动滑块空帧由 15/75 降至 0/85。两段滚动的总高度保持 77,759 CSS px，实际点击输入附件的横向翻动按钮时阅读偏移为 0 px。缩窄窗口时原读行保持在 1 CSS px 以内，已测行随新排版逐步校正。输出列表另用实际生产 CSS 和隔离桥的 Chrome 深浅主题回归验证，首次文件卡补齐后仍贴底，手动阅读场景中已有文件卡的 105 个采样帧偏移为 0 px。迟到附件改变超长列表行高的情况由[视口回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)覆盖。

同一 Windows 构建复测三路持续输出。人为推迟执行和目录读取时，主会话首次回看流式正文用时 771 ms，运行中子详情冷开用时 832 ms，均超过 500 ms。子详情五次回切的可读合成器帧为 114–229 ms，较新正文于 107–390 ms 进入采样帧。103 个回切采样帧中子正文持续推进，分组、展开状态和阅读锚点保持。断开通知流时保留最后正文并显示刷新失败，重新连接后继续追加。三个隔离 Run 均在 SQLite 结算为完成。「结论如何」连续 12 帧保持一行，手动上翻回切偏移为 0 CSS px，实际全选和键盘搜索打开通过。

长轮次的近期页可能从回复过程开始。较早页核实其用户输入后，历史读取立即发布已覆盖的消息和对应展示事实，较早轮次继续补页。Message Scroller 将原输入纳入已读区，把曾按缺少输入的近期页对齐的跟随视口重新校准。[窗口读取](../src/native-history.ts) · [消息视口](../../../packages/ui/src/desktop/Conversation.tsx)

2026-12-10，Windows x64、Electron 44.3.0 配对 Service 和 SQLite 的隔离回放中，从指针按下到可操作合成器帧，「Fork轨迹优化」和「Shell并发槽检查」主会话分别为 384 ms 和 265 ms，两个归档子详情为 308 ms 和 217 ms。三次主会话和两次归档子详情回切的对应范围为 60–67 ms 和 42–59 ms。后续常规复测的主会话为 414 ms 和 263 ms，一个归档子详情为 237 ms，另一条的可操作 DOM 为 458 ms，未取得对应合成器标记。人为延迟目录和执行结果且与主历史补页重叠的一轮，Fork 主会话和首个归档子详情分别到 603 ms 和 897 ms。

一次 Fork 首屏的 HTTP 调度约 2 ms，Service 处理 66 ms，SQLite 查询 26 ms，SQLite Worker 当次排队接近 0 ms。Main 使用预读结果时，首屏消息 IPC 处理为 1–4 ms。归档子详情首次打开 IPC 为 198 ms 和 137 ms。后续复测中，实际历史 Worker 单批 0.1–22.6 ms，子历史校验 Worker 一批 15 ms，Fork 冷开最长 Renderer 任务 162 ms。主、子工具均用实际点击一次展开并看到已有内容。短气泡「结论如何」连续 12 帧均为一行，手动上翻回切的同一消息锚点偏移为 0 CSS px，实际全选、搜索输入焦点和 Enter 打开均通过。[真实 HTTP 分页与续读回归](../test/isolated/native-history-incremental-http.test.ts) · [Message Scroller 回归](../../../packages/ui/test/isolated/desktop-conversation-window-dom.test.tsx)

最终绘制复查让 Message Scroller 直接绘制已挂载行，避免 Chromium 在恢复 DOM 时把可见行推迟一帧。常规冷开两个主会话为 586 ms 和 457 ms，两个归档子详情为 435 ms 和 532 ms。同轮静态回切主会话为 77–98 ms，子详情为 73–89 ms。推迟目录和工具回执的三路流式回放中，新子详情冷开为 595 ms。十五次运行中回切的 540 个 Renderer 帧均含消息或工具行，同期未检测到 Loading、对侧测试标记或重复消息 ID。抽查的三组实际合成器连续帧已核对标题和正文交接。主会话的目标正文在 165–262 ms 进入首个 Renderer 采样帧，流式标记达到可操作合成器帧用时 185–564 ms。子详情的对应合成器帧为 80–174 ms，五次回切中原行正文持续增长，断开事件流再接回后继续增长。该机多轮 500 ms 目标有通过和超时样本。

同一制品补测三路终态。运行中的子详情冷开为 385 ms，Fork、Shell 主会话和子详情各五次回切的可操作合成器帧分别为 121–198 ms、115–533 ms 和 47–148 ms。另一组 538 个回切采样帧也均有消息或工具行，未检测到 Loading、对侧测试标记或重复消息 ID。断开并接回事件流后子详情正文继续更新，三次错开的完成通知最终使原 SQLite Run 全部进入 `completed`。定向展示及真实 HTTP 回归 65 项、权限回归 22 项通过。本轮证据使用受控模型服务和 Windows 开发制品。

运行中回切时，Main 从已核实的当前会话状态预读最新窗口，原来已经具备续读检查点的选择继续等待常规准入。窗口完成身份校验后合入原消息。窗口内已核实的实时 Model 正文可独立续读，完整旧历史和持久游标校准由原 reader 继续完成。子详情在同一派发取得原始首个 Run 时继续读取。连接中断及重新核对期间，同一根选择上已显示的子详情保留为只读记录。创建行在核实开工状态后直接显示名称和工作状态，原工具回执沿同一行接管。启动失败等实际结果仍留在所属工具行。[历史 reader](../src/native-history.ts) · [子详情读取](../electron/background.ts) · [工具行](../src/native-tool-renderer.tsx)

本轮使用同一对日志副本和本地受控模型，在真实 Windows Electron、配对 Service 及 SQLite 上追加两路主 Agent 与一路子 Agent 的输出。为子详情完整历史设置 2.2 秒延迟后，五次回切的可操作合成器帧为 83–233 ms，首个已包含新增正文的 Renderer 帧为 63–189 ms。136 个已进入目标子详情的采样帧均保留原用户行、同一组成员顺序和手动展开状态，未检测到空白、串会话、重复消息或刷新失败提示。轮次内确有两次工具调用，第一项实际点击一次即展开。手动上翻后原用户行的锚点偏移误差为 0 CSS px。随后刻意断开事件流，原消息仍可读，接回后流式正文继续增长。

子详情冷开在接入相同首屏 Worker 的复测中为 447 ms，上一次同场景为 858 ms。447 ms 样本的会话状态 HTTP 为 74 ms，窗口 HTTP 为 57 ms，其中 Service 路由约 53 ms、SQLite 工作线程排队 0.03 ms、查询 16.7 ms。Main 的首屏背景读取 IPC 为 136 ms，命中该窗口的历史 Worker 为 12 ms，首帧前最长 Renderer 任务为 127 ms。Fork 主会话首次返回运行内容为 750 ms，随后五次为 224–264 ms；Shell 主会话首次返回为 746 ms，随后四次为 215–325 ms。受控完成后观察到 Shell 和子 Agent 的原 Run 进入 `completed`，Fork Run 在本轮观察窗内仍显示 `running`。此回放覆盖读取、切换和恢复，保留该终态观察限制。

2026-12-10 最终运行时复验使用 Windows x64、Electron 44.3.0、配套 Service、SQLite 和本地受控流。原始「Fork轨迹优化」与「Shell并发槽检查」两份副本各有 663 和 294 条消息。两轮回放各启动两个主 Agent 和一个子 Agent。对照轮在旧执行和目录请求上分别加 175 ms 与 65 ms，两轮均在子详情回切期间延迟完整历史 2.2 秒。运行中首次回看最新正文的可操作合成器帧，Fork 为 653–760 ms，Shell 为 724–941 ms，首次打开新子详情为 649–828 ms。十次子详情回切合计为 108–350 ms，较新正文在点击后的 94–325 ms 出现在 Renderer 采样帧。197 个子详情回切帧保留用户消息、工具组和展开状态，阅读偏移为 0 CSS px。事件断开期间保留最后正文并提示刷新失败，恢复后 1.36–1.62 秒继续追加。两轮的六个 Run 均在 SQLite 中完成。

同一副本累积输出后的诊断发现，退出时被标为待复核的 DOM 有 3,705–3,939 个节点，约 381–405 kB。原 3,072 节点同步计量上限让这些符合单项容量的树提前退出缓存，Fork 回切出现 Loading。主、子现共用按单项容量复核的 [DOM 成本估算](../../../packages/ui/src/desktop/conversation-cache-cost.ts)，[缓存回归](../../../packages/ui/test/isolated/desktop-conversation-cache.test.tsx)覆盖一条超过 3,072 节点的原树回切，并核对保留正文和一次点击展开。

修复制品沿累积后的同一副本复跑三路输出。11 次复核实际经过 4,065–4,746 个节点，用时 0.4–1.7 ms。十次主会话及五次子标签回切的 369 个 Renderer 采样帧中，目标消息区未见加载、空白、串会话或重复行。主会话在首个可操作帧同时保留草稿区，Fork 和 Shell 分别为 373–644 ms 及 270–659 ms，十次中五次超过 500 ms。子详情为 119–374 ms，较新正文进入 Renderer 用时 105–351 ms，五次均保留工具组、展开与原阅读位置，锚点偏移 0 CSS px。断开事件流期间仍可读，解除断开限制后 1.78 秒追加新正文，三个 Run 均在 SQLite 完成。

修复制品的新子详情冷开为 827 ms。首条子详情 IPC 往返 253 ms，其中 Main 处理 60 ms，返回前 Renderer 同期执行两段长任务。近期窗口 HTTP 为 45 ms，其中本机请求进入 Service 路由用时约 3 ms，路由处理 41 ms，SQLite 排队低于 0.1 ms、查询 12 ms，历史 Worker 对应批次约 5 ms。冷开首帧前最长 Renderer 任务 287 ms，主会话回切同指标最高 610 ms。单独 CPU 采样记录到回复追尾、长提示词高度及面板尺寸测量。Renderer JS heap 在三路输出和五轮切换的检查点约为 196 MB、208 MB，三路完成后约为 203 MB。实测覆盖指定副本与本地受控模型，500 ms 目标仍有超时，资源检查点仅说明本次短跑。UI 缓存和桌面权限共 43 项、1,038 条断言通过。

另对父会话自动带回所选子标签做了三次实窗回切。315 个右侧栏采样帧中有 7 帧已显示选中标签且正文区为空，此时右栏仍待父会话读取确认。三次均自行恢复原子正文和交互。按整窗验收时，该路径仍有空白帧。

「客户端发送耗时分析」的截图复现在原 SQLite 会话的隔离副本完成。用时 14 分 15 秒的停止轮次的原输入仍是序号 257 的完整消息。修复前，完整分页结束后界面继续显示首屏后缀，用户气泡要到滚动才挂载，挂载后被旧锚点留在视口上缘外。修复后，Windows Electron 实窗冷开首次看到本轮回复时原输入同时可见，连续三次切走和返回的目标帧均保留原气泡及相同阅读偏移。另一次冷开后向上滚动，核对了该会话全部五条已保存用户记录的原消息 ID。验证读取使用配对 Service 和 SQLite 副本。

沿用该隔离副本复查原生滚动条。旧构建首次上滚触发从 3 个条目增至 10 个条目，总滚动高度从 1,619 变为 3,850 CSS px。新构建首滚前已有 10 个条目的自然高度。冷开上滚与复开后上滚、拖动原生滑块共采样 456 帧。视口高 774 CSS px，总滚动高度保持 3,850 CSS px，按轨道比例换算的滑块长约 156 CSS px。原用户气泡仍在冷开的可见范围。

复现中，子详情在首个 Run 登记的间隔收到了两次 `background_identity_mismatch`。另一次实际断开事件流时，读取代次变化使子详情短暂失去已读记录。上轮 1.30 秒流式样本的目标阅读区在 189 ms 已出现。最新正文之前，Main 回读了四页旧消息并追齐游标。首次修复复测刻意淘汰 Main 的续读记录，当前 24 条窗口在点击后 343 ms 发起、78 ms 返回，最新流式标记在 619 ms 成为可操作合成器帧，完整旧历史在 644 ms 发起。

追加 Main 预读后，在 Windows Electron、Service 和 SQLite 的同一隔离回放中再淘汰续读记录。首个窗口请求在点击后 144 ms 发起，Service 核对新观察后采纳的页面在 Renderer 的消息 IPC 等待了 3 ms。缓存目标内容在 95 ms 出现，当前流式正文在 498 ms 进入 DOM、522 ms 进入可操作合成器帧。旧历史于 542 ms 才开始回补。随后两个主会话各五次回切为 Fork 126–137 ms、Shell 95–305 ms，子详情五次为 34–97 ms。619 个回切采样帧均含消息或工具行，未检测到 Loading、对侧测试标记或重复消息 ID。新子 Agent 的可见创建行直接出现「名称 · 工作中」，在恢复连接期间保持，最终原行更新为「已完成」。首次读取和重新连接期间均未出现「无法读取子 Agent 记录」。事件流断开时子详情保留已读内容并提示刷新失败，接回后继续更新，三个 SQLite Run 最终完成。

只提供轻量会话状态和持久历史变更的配套 Service 继续使用固定水位的近期正文。Main 从协调前已核实的会话状态预读，协调、输入和权限事实继续准备。当前 Store、会话、上下文选择、历史代次和读取水位均匹配时复用预读。较早的消息沿原身份合入已有正文，完整基线发布续读游标。缓存继续遵循既有 Store、选择代次、读取权限和容量约束。[历史 reader](../src/native-history.ts) · [Main 选择](../electron/native-caller.ts)

长会话完整的消息读取回包后再读旧模型重连记录。当前 View 的重连事实照常进入首屏。Main 按 Store、会话及历史代次保存有界的已核旧重连记录及已覆盖的执行边界。边界推进后从已有游标接续扫描。切换回收在途观察。已读历史与其他会话的写入隔离，原会话的持久变化替换对应消息。

主会话和子详情共用 [Conversation](../../../packages/ui/src/desktop/Conversation.tsx) 的 Message Scroller 视口。各长度的历史共用同一虚拟列表。视口内的条目按自然高度排版，为离屏条目预留行高，回访使用已核实的阅读位置和可用的实测值。跟随状态使用自然滚动范围，补入条目和流式正文更新沿原消息校对锚点。整段全选及导航可以主动构建已读条目。初读期间前置已有轮次事实，补入较早记录时将耗时放在各自的正文上方。[首屏回归](../test/isolated/native-history-presentation-dom.test.tsx)悬置完整历史，检查较早 Run 的时间戳只随对应消息进入原位置。

子详情冷打开用精确载体的已核实水位读取近期正文、轮次和有界工具回执。首批前后核对原父子绑定，完整读取继续核对执行祖先和操作事实。读取暂停后的必要目录校验可先完成，解除子详情读取依赖。主会话的累计用量和上下文估算在消息呈现后各自更新。工具回执优先核对近期条目，单批最多并行读取四个执行。子历史接管时，视口按实际几何为原可见正文保留所需的尾部空间。主动滚动或回到最新消息后按实际阅读位置处理。

主会话和子 Agent 命中同一 Store、历史代次和目标身份的缓存时接回原消息树，保留工具开合、长任务消息和阅读位置。已经显示的文字可复制，开合控件响应本地交互。查询原件、正文分块和写入继续由当前读取及操作范围校验。长工具结果在原项展开后发起精确读取，使用既有的分块校验和原项重试入口。[正文折叠](../../../packages/ui/src/desktop/PromptMarkdown.tsx) · [会话缓存](../../../packages/ui/src/desktop/ConversationCache.tsx)

待发队列和附件准入读取轻量会话状态。子详情接管需要完整执行及 Run 事实时，使用省略正文的 View，消息继续由已有定水位读取器负责。会话摘要查询只包含子任务载体和符合原来源规则的后台 Shell，产物归属查询只包含子任务载体。子 Agent 的正文更新直接推动准确子详情的尾部读取，执行目录由生命周期、归属变化和新的有效观察刷新。[子详情](../electron/background.ts) · [目录投影](../../../packages/agent/src/storage/sqlite/background-directory.ts)

2026-12-10，在 Windows x64 的隔离 Electron 窗口中，用配套 Service 和 SQLite 回放两份获准的桌面历史副本。294 条和 663 条的主会话从指针按下到首个可读正文采样分别用时 467 ms、396 ms。八个子详情中七个用时 310–401 ms，一个在父会话密集读取期间用时 1,044 ms。已出现的子正文保持到完整历史接管，同一可见正文的最大位置变化为 0.3 CSS px。各六次主会话和子详情缓存回切均未出现加载提示，主会话用时 105–889 ms，子详情为 93–117 ms。回放使用已保存的日志，受控流式及断线恢复另由[真实 HTTP 回归](../test/isolated/native-history-incremental-http.test.ts)验证。

同日，用相同日志再启动两个主会话和一个新子 Agent，由本地测试提供方持续输出，三路均经真实 Service 保存。目录投影前后的短回放中，SQLite 后台目录操作的中位耗时从 102 ms 降到 37 ms。最终构建的主会话冷开为 355 和 256 ms，两条归档子详情及运行中的子详情为 359、317 和 499 ms。各 18 次主会话和子详情缓存回切分别为 34–127 ms 和 146–237 ms，过程未发现加载提示、正文接管后空白或可见消息重复。主、子会话手动上翻和回切的原消息锚点偏差均为 0 CSS px。测量从指针按下到首个可读采样帧，已在跟随最新消息时的新内容追加按实际阅读模式处理。

同一隔离窗口还复测了原子 Agent 长任务消息。修复前正文出现约 1.3 秒后才显示「展开」。修复后，即使测试夹具在主进程额外延迟完整子记录回包 850 ms，正文和「展开」仍在同一采样帧出现，读取准入恢复后可用键盘展开及收起。两条主会话的冷开也观察到已结束轮次的「用时」标题随近期消息暂时进入末端视口，完整历史接管后离开当前视口，缓存回切未再出现。子详情的完整记录显示该标题在所属轮次正文上方。折叠、准入和缓存副本分别由[长任务正文回归](../../../packages/ui/test/isolated/prompt-editor.test.tsx)和[会话缓存回归](../../../packages/ui/test/isolated/desktop-conversation-cache.test.tsx)覆盖。

2026-12-10 后续复验在同一 Windows Electron、Service 和 SQLite 隔离副本中复现了缓存回切问题。「Fork轨迹优化」的旧轮次状态先到，原输入及相关正文尚未进入当前投影，导致「用时 2 小时 20 分 31 秒」单独出现在最新回复下方，持续 69 个 Renderer 采样帧。主、子共用的归组视图把已完成轮次的用时留给原输入、可见过程或回复，终态继续供输出文件读取。修复制品的两份日志冷开、八次主会话回切和两次子详情冷开共观察 2,158 个采样帧，未再出现孤立用时。实际向上定位原轮次时，原耗时在对应输入之后、原回复之前显示。本地受控输出另核对发送、流式回切与完成，SQLite Run 完成后，新用时位于本轮回复上方。[用时位置与附件回归](../../../packages/ui/test/isolated/desktop-conversation-presentation.test.tsx)

同日复查「结论如何」的首屏，原来短暂置于消息尾部的「用时 2 小时 20 分 31 秒」来自更早的 Run。近期页含有这个 Run 的部分记录，尚无可显示的消息可以承接该耗时。首屏将这类标题留到原轮次可显示时。使用相同隔离日志和实际 Electron／Service／SQLite 的 681 个采样帧中，未发现孤立用时行。「结论如何」首次呈现为一行，原轮次「用时 49 秒」、复制、Fork 和时间同时出现。归档子详情长任务的「展开」随首帧出现，之后实际键盘可展开和收起。主、子工具均核实一次点击打开各自的可读结果。冷开从点击到可操作消息行测得两个主会话 488、395 ms，归档和运行中子详情 397、293 ms。两个主会话和子 Agent 三路同时输出期间各循环切换四次，主会话 31–115 ms，子详情 14–21 ms。采样中缓存切换没有 Loading、空白或串会话；所测手动阅读锚点保持 0 CSS px。Shell 主会话首屏曾观察到 127 ms 的 Renderer 长任务。归档子详情的首个 IPC 约在点击后 1 ms 发出，回包耗时 272 ms，首屏前捕获的单项 SQLite 执行最长 11 ms，Worker 完整子历史接收至返回一次 87 ms。 [Native 首屏回归](../test/isolated/native-history-presentation-dom.test.tsx) · [连续读取与断线恢复](../test/isolated/native-history-incremental-http.test.ts)

同机 [600 轮合成回归](../test/initial-render-performance-browser-runner.fixture.ts)以合成 bridge 隔离渲染耗时。首个可读合成器帧为 431 ms，改动前测得约 9.38 秒。新实现约 14.32 秒后全部 1,200 个条目构建完成。回归核对首帧为按原序排列的消息末段，最终包含完整历史。首屏测量与全部 DOM 构建分别记录。

桌面会话在一个滚动区呈现完整时间线。Native 沿固定水位在后台读取，长正文使用原消息的有界预览和分块读取。思维链首次展开时才构造工具与思考明细，已读正文在后台读取恢复期间保留。旧窗口和轮次占位的性能数据保留为历史记录。

长会话首次构建允许新的侧栏选择打断。消息节点保留在同一正文区，浏览器按阅读位置布局离屏条目，支持原生全选、跳转到任意已读消息和恢复锚点。工具匹配先按消息、执行和原调用身份建立索引，再核对来源与版本。历史保留已排序的消息位置索引，同序号改写只替换对应位置，尾部新消息沿核实的分页顺序追加，旧位置增删或重新基线仍按完整位置校验。只改当前已可见、未完成助手回复的正文或正文预览字节数时，Native 复用已投影的历史行。执行状态、工具、压缩、完整正文凭据、选择或旧消息变化时沿原投影处理。轮次接近阅读区时立即查询产物。[轮次文件卡](../src/native-output-files.tsx)在历史首次呈现时，等待阅读范围内已完成轮次的来源和产物页核实结束，再一起显示正文与文件卡。已有有效缓存时直接显示。回复节点预先保留原布局。普通重读失败时保留同一权限与来源内已经核实的文件。轮次离开阅读范围时暂停新查询，读取资格失效时撤下原呈现。后到的有效产物补在原轮次。首次呈现后新增的回复直接显示，附件核实后再补齐。 [浏览器逐帧回归](../test/native-history-presentation-browser-runner.fixture.ts)的 `--turn-outputs` 覆盖静态慢读同帧、实时正文先显示、失败恢复与回切。轮次文件卡由按钮翻页，「输出」栏在滚动接近底部时自动续页。各来源使用原游标。临时续页失败后保留已核实结果并重试该页，快照变化时重建已加载的窗口。[读取回归](../test/isolated/native-output-files-dom.test.tsx)核对轮次进入可读范围即查询，以及菜单、分页和切换来源。已读卡片随原页面保留。Main 按原 Run 标记执行生命周期和已核实来源的产物变化。若原事件缺少可核实 Run 身份，则按已核来源会话重新读取。普通校准保留原来源与同权限的已核文件页，核实新结果后更新原位置。连接或权限变化、来源或会话被撤销时立即失效。重新挂载时，当前来源仍有效的父轮和子来源卡片可在历史校验期间从缓存显示，不发起轮次查询。离开阅读区后暂停新的轮次查询。「输出」栏独立读取会话及获准子来源。相关实现见[会话展示](../../../packages/ui/src/desktop/Conversation.tsx)、[工具与轮次投影](../src/native-transcript.ts)和[产物读取](../src/native-output-files.tsx)。

[NativeDesktop](../src/native.tsx) 在当前选择的历史基线已核实且 Main 仍允许读取时，可在消息增量追赶期间读取阅读范围内已核实轮次的输出。轮次文件位沿用正文与文件卡的首次呈现等待，发送和审批继续使用原来的准入。[轮次文件浏览器夹具](../test/native-history-presentation-browser-runner.fixture.ts) 分别挂起历史增量和附件页，核对两者的完成顺序、附件归属及阅读位置。

2026-11-24，Windows x64／Chrome 158 的隔离渲染器通过 [轮次文件浏览器夹具](../test/native-history-presentation-browser-runner.fixture.ts) 的深浅主题回归。模拟新轮开始、完成和同源文件变更，旧文件卡在重读挂起到新页到达的 150 帧保留原节点、尺寸和阅读位置。新轮开始与完成未发旧轮查询，缺 Run 身份的文件事件各主题按同来源重读一次。本机原始证据已缺失。

同日另采 Windows Electron 的 40 轮与 800 条折叠工具消息、图片预览和办公预览三个隔离样本。工具历史核完整读取与切回，图片核四种格式、数种大图和来源撤销，办公窗口核交互与预览销毁。进程与可用的堆或 DOM 采样分别归 该组原始记录。样本属于独立窗口，不能还原原会话运行轨迹。本机原始证据已缺失。

截图时段的本机日志经只读脱敏提取，用 Windows 隔离 Electron 回放同一轮，覆盖 160 条消息更新与 17 条已核对来源的收集和交付事件。启用定向通知后，旧轮次产物查询由 24 次降至 0 次。同一旧卡在手动上翻的 3273 帧均保持原节点与位置。自动跟随单独核对，容器滚动位移与卡片的视口位移逐帧相抵。回放使用替代正文和文件名，。本机原始证据已缺失。

2026-11-18，M4 Pro 上的生产 Electron 44.3 隔离夹具从点击测到合成器首个可读帧，180 轮由 599 ms 降至 225 ms，600 轮由 1,848 ms 降至 576 ms。构建 600 轮时再次选择小会话，点击排队由 1,749 ms 降至 8 ms，新目标在这次点击后 27 ms 可读。小会话缓存命中的 100 次切换 P95 为 31.22 ms。[真实 Service 与 SQLite 回归](../test/isolated/native-history-electron.test.ts)另核对 5,051 条历史、超长回复分段阅读、迟到分页和两次物理断线后的恢复。本机原始证据已缺失。

[双活动会话 Electron 回归](../test/isolated/native-multi-session-stream-electron.test.ts)使用普通构建、真实 Service 与 SQLite，以及两个持续输出的本机模型流。B 展开单条思考后切到 A，再返回 B，观察原思考随两次文件读取变为多步过程。A 同时展开思考和失败工具，回复继续输出时追加公开思考并保留选区。回归在另一条思考读取尚未返回时切到静态会话，再与 B 快速互切，核对详情、代码块、表格、草稿和阅读位置。最后让 B 在后台先完成，核对两条最终回复和原模型调用次数。 [切换驱动](../test/live-session-switch.fixture.ts)分别核对已挂载正文的完整顺序与滚动到末尾的实际显示。长回复的离屏段落可由 Chromium 延迟绘制，单独读取 `innerText` 会漏掉这些段落。

思考展开期间，内联思考和长思考都按原消息的思考字节数补读。只有回复正文增长时沿用已显示的思考，同一模型后来追加思考时原位更新。旧 Service 省略内联字节数时按该消息的变更补读。读取期间积累的更新合并为一次最新补读，切走、收起或失去读取资格即撤销原读取。双活动会话回归核对实际 Model 输出请求次数，并将两条最终回复中的片段逐一与对应输出端比对。

[历史读取](../src/native-history.ts)在固定水位完整读到后单独标记正文可展示。后续持久变更继续补入原时间线，发送、停止和审批仍等待原有完整校验。[延迟正文](../src/native-message-text.tsx)在消息处于可视范围且原读取资格有效时后台重试临时读取失败，离开视区或失去资格时停止重试。替换预览前仍核对消息身份与正文摘要，并沿用原阅读锚点。回归覆盖[持续生成中的冷打开](../test/isolated/native-history-presentation-dom.test.tsx)和[可见正文的后台恢复](../test/isolated/native-message-text-dom.test.tsx)。

2026-11-24，Windows x64／Electron 44.3 隔离窗口验证 180 和 600 轮的流式正文、终态接管、注入读取失败后恢复、全选和返回历史位置。手动阅读采样的锚点位移为 0 CSS 像素。600 轮内存对照在清除夹具的节点引用后采样，返回小会话的已收集 DOM 计数均为 368。隔离渲染器的私有提交随阶段和样本变化，原会话的高内存来源仍待核实。资料位于该组原始记录。纯投影微基准仅计稳定执行与工具元数据下的正文变化。150 个样本的 600 和 2500 轮 P95 分别从 2.443 和 19.909ms 降至 0.020 和 0.189ms。IPC、React 与绘制耗时需另行测量。本机原始证据已缺失。

2026-11-14，Windows x64 的隔离 Electron 夹具以 `--electron --turns=180 --churn` 核对 360 条消息。首个可读画面约 1.16 秒，随后看到流式正文原位更新，停止流式更新前完成三次增量读取。该样本使用合成传输，正文断点和旧读取迟到由上述 DOM 回归注入。本机原始证据已缺失。

[首屏渲染夹具](../test/initial-render-performance-browser-runner.fixture.ts)使用实际 NativeDesktop、生产样式和隔离的 NativeBridge。它核对全部历史的消息身份与顺序，并检查虚拟列表挂载的末尾区间。测量从真实点击到首个可读的合成帧，单列历史读完、DOM 就绪、加载结束和切走时间。[消息提交测量点](../test/conversation-commit-probe.fixture.ts)仅在测试构建中注入。正文由夹具预先提供，计时不含真实 Main、SQLite 或正文下载。

本轮曾采用完整历史隐藏分批构建，保留其历史证据：[原决定](../../../.agents/notes/archived/architecture/2026-10-26-desktop-initial-render-staging.md)。2026-10-26，macOS arm64／Apple M4 Pro14核、Bun1.4.2、React19.2.7、Chrome155.0.8059.86 Headless／1440×800，基线`2777f7b81`的production600轮首个可读帧1066ms、最长任务995ms；dev为1229／1120ms。首轮分批构建将峰值降至273／392ms，但首读增至3169／5519ms，高频更新dev样本约24秒；单条600章节后来曾达到13–14秒。用户随后确定改为消息级按需加载，本轮不再使用完整隐藏构建或正文根块分片。以上是已替换方案的历史结果。本机原始证据已缺失。

旧窗口策略、仍适用的折叠工厂和原生滚动条取舍归[按消息加载Note](../../../.agents/notes/implemented/architecture/2026-10-26-desktop-progressive-history.md)。单条回复仍可能形成同步大任务；此限制由用户选定的“每条完整显示”边界保留。

2026-10-26最终消息窗口，环境与上述基线相同（macOS arm64／M4 Pro14核、Chrome155、1440×800、diagnostics=false）。以下为可信click到实际PNG首个可读画面的单次样本，历史EOF完整读取360／1200条，而初屏仅挂载40个entry、40条消息、1703个元素，不能把它等同于全历史已进入DOM：

| 构建／历史轮数 | 首个可读帧 | 首读前最长任务 | 最大可信输入往返 |
| --- | --- | --- | --- |
| production／180 | 89.57ms | 未记录≥50ms长任务 | 53ms |
| production／600 | 118.77ms | 61ms | 78ms |
| dev／180 | 115.46ms | 64ms | 67ms |
| dev／600 | 129.37ms | 73ms | 76ms |

已逐阶段复看加载、末轮首次呈现、上滚与手动阅读、回到最新；40→60→80保原节点和锚点，600轮production两次补入最大位移0.0625px，manual追加0px；其余组均≤0.5px。仅已加载内容全选、到底连续追加3轮、全新running Run流式到完成、manual窗口不挂载新尾部及跳回最新均通过。本机部分原始证据已缺失。

持续40ms刷新metadata／80ms尾正文的600轮样本，production首读105.66ms／最长53ms，dev129.82ms／74ms，0个正文落后于已提交输入的可读帧；夹具在首读后继续至少3次真实增量，不为凑更新延迟首读。普通冷开40ms后发送可信切走请求，production点击排队52.40ms／切走到Small实际绘制75.02ms，dev38.60／69.00ms；held旧历史后切走再释放的独立场景保新页面；不可把held无渲染的时序替代普通冷开取消。本机原始证据已缺失。

阈值浏览器场景中100条全部挂载，后续跨100保已有内容；102条冷开40条，101边界另由真实Conversation DOM回归核对。20个工具／轮的6轮共有132条原始记录却仅12个entry，未启窗口且折叠过程0次完整工具结果／source-input读取；60轮1320条原始记录／120entry则初挂40条，首读173.78ms，同样未提前全文读取。单条600章节仍完整挂载，首读1251ms、最长任务774ms、最大可信输入往返1214ms，途中切走排队1199ms；此边界并未取得无阻塞资格，也没有保留此前13秒的正文分片构建。本机原始证据已缺失。

原100次热切换门槛P95≤32ms保持。最终Chrome production／dev分别21.510986／30.549805ms，Electron production／dev分别18.933105／31.452881ms，四组均100次、errors为空。较早完整暂存实现的Electron dev32.186035ms样本实际失败，不能用四舍五入称其通过；上述是改为消息窗口后的新源码资格。本机原始证据已缺失。

原生布局补充以最终production制品验证首次可见及首次隐藏后显示两组：overlay实际占位0，正文／输入区中心一致，PageUp与可信滚轮正常，宽代码及32列表格各自横滚120px而外层为0、1440px页面无横溢、外层阅读top不变、页面错误0。宽内容由隔离DOM夹具构造，不是用户历史。原版／最终编译CSS的CodeBlock default／small×header／footer八组合实际四边padding精确相同。发现并修正small footer从旧10px变8px的差异后取得此结果。上述为Chrome隔离Native及Electron隔离renderer资格，没有读取用户Store或调用真实Provider，不代表完整安装版／真实Service正文FIFO或其他平台性能。本机原始证据已缺失。

最终13个完整定向文件196项／5469断言通过（窗口、滚动、展示、折叠工厂、工具聚合、缓存、成本、CodeBlock、reasoning、turn-response、SessionPage及Native发送／接管）。Native整文件的定位期间发现无布局树的滚动条probe触发JSDOM停顿，原HEAD对照86项通过；测量改为仅在可布局树执行并在首次可见RO补测后，原86项／1889断言通过，未放宽期限或断言。最后补充RO与small footer的范围分别由上述真实布局／CSS对照和CodeBlock整文件复验，其余无相关变化的定向结果复用。UI／Desktop类型、实际变更文件Biome、文档结构／影响、统一边界及测试归属检查通过。

### 小会话缓存与原有渲染回归

离开会话时，窗口为最近访问且已确认落盘的草稿保留最多 8 个非当前条目、估算 4 MiB 文本及签名。清理同时移除本机文本副本及其保存状态，下次进入从原私有草稿读取。当前草稿、未保存编辑、保存失败及仍待回执消歧的版本继续由原会话持有。

Windows 的[导航与草稿回归](../test/session-navigation-browser-cases.fixture.ts)在设置覆盖期间逐次送入 5 个 `messages.changed` 通知，后台正文读取为零。关闭后补齐变更，原节点按原顺序显示全部 120 条消息，手动滚动位置与锚点保持。连续访问 25 个会话后，强制回收时可达的阅读区和已保存草稿各有 9 个。重开已淘汰会话会重新读取私有草稿和历史，并显示期间已写入的新版本。

同一 Chrome 生产构建在 180 轮历史中接收 32 个纯正文分片，每片只读取末条消息，全量状态读取为零。在第 2 至 22 片之间逐字键入 22 个字符，每次输入和最终草稿均完整。32 片顺序正确，逐帧采样的手动滚动位置和锚点偏移保持。两次运行分别录到 4 个和 6 个超过 50 ms 的主线程任务，最长分别为 63 和 56 ms。频繁全量状态通知另由原[持续流式压力场景](../test/render-performance-browser-runner.fixture.ts)覆盖。

本轮 Windows x64 生产构建在 1440×800 窗口内各测 100 次缓存切换，从可信点击计至合成器截图首次显示完整目标会话。Chrome 158、DPR 1 的 P50／P95 为 23.03／29.18 ms。Electron 44.3、DPR 1.5 的 P50／P95 为 24.10／37.91 ms，超过原有的 32 ms 门槛。两组均恢复原 DOM、草稿和阅读位置。Electron 的 100 次首帧前均未记录到 50 ms 以上主线程任务。该数据覆盖已缓存的小会话，超预算历史重新打开时会经历完整加载。[热切换夹具](../test/session-cache-performance-browser-runner.fixture.ts)

首轮初始构建改动后，按下述原夹具四组各100次普通热切换复测，沿原精确P95≤32ms门槛：Chrome production21.703857ms、dev30.509033ms；Electron production17.772705ms、dev31.846924ms。全部仍保原DOM、阅读位置与操作门禁断言。dev最初两次在warm admission因Vite启动优化触发第二次初始导航被拒，两次采样均未产生有效用例，不计为时延样本；相同源码和旧runner的后续有效运行通过，未改runner或放宽门槛。本机原始证据已缺失。

当前缓存复用官方Activity与原portal，非当前页面上限8项；私有CacheHost作为portal前置的React sibling，在后代layout之前接入原容器，去掉attached状态驱动的第二次可见恢复。共享预算、后台分片成本和未知条目退出策略归[UI owner](../../../packages/ui/README.md#原桌面展示层)。[NativeDirectoryProjection](../src/native-presentation.ts)属于单个窗口，只保当前目录索引；新目录单次分组并复用未变会话／空间对象，同一目录的选择刷新只核旧、新会话摘要，Store变化清空旧映射。Sidebar按空间／标题／会话行memo并仅在该组sessions改变时排序，选中切换仅更新旧、新两行；[SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx)的稳定事件代理读取最新已提交回调，操作存在性变化仍立即更新入口，避免以忽略回调的memo隐藏授权撤销。[目录回归](../test/native-directory.test.tsx)与[导航回归](../../../packages/ui/test/isolated/desktop-sidebar.test.tsx)分别核投影身份／实际状态变化和回调更新／撤销。普通跨根会话导航先建立展示hold与撤销旧操作资格，再通过[绘制机会](../src/native-presentation-frame.ts)的RAF后下一task启动Main选择；同会话刷新、首条投递接管和child不延后。随后仍核原nonce／generation／epoch，隐藏窗口跳过等待，帧暂停由100ms deadline收束；这是一帧调度机会，不作为已绘制证明。[时序回归](../test/native-presentation-frame.test.ts)以可控队列核RAF本身不释放、post-frame task释放及deadline清理。

标签页scope重置由SessionPage薄入口持有，原页面内容不再因该render-phase状态接管重算；原`useSessionTabs`及browser／child清理保持。环境动画状态已空时不发空更新；existing-session模型选择器的ready回调只更新仍匹配Session／generation／viewIntent的选择，退出会话的回调不触发旧页面更新，首条准备分支保持。[页面回归](../../../packages/ui/test/isolated/desktop-session-page-render.test.tsx)核连续scope切换每次只算一次内容、外壳原节点与准确browser关闭，原标签页回归继续覆盖最后标签关闭和child生命周期。

[环境读取](../src/native-environment.tsx)在导航暂停时从已提交raw版本派生busy，不再为同一暂停复制View并触发整页更新；恢复后该暂停版本仍不可操作，直到新read接管。layout记录暂停版本和原read身份，旧read的成功／错误／排队刷新不得接管，新版本提交后释放标记引用。[暂停回归](../test/isolated/native-environment-pause.test.tsx)核单父提交、恢复首layout的操作限制、迟到结果、child取消、scope替换与失败恢复；原stop／child读取生命周期继续独立核对。

[Native正文适配](../src/native-model-output-message.tsx)在私有memo边界内保留未变的共享全文组件与默认renderText回调；公开ConversationActivityContext及resume语义保持，实际readActive、消息、Store、快照和reader变化仍更新。关闭的诊断工具仅在原入口实际显示时构造JSX；不增加普通dev／prod诊断能力。[正文回归](../test/isolated/native-model-output-cache-dom.test.tsx)核resume-only跳过正文以及真实门禁／消息更新，原保留全文、复制与释放边界继续覆盖。

在仓库根目录执行 `bun apps/desktop/test/session-cache-performance-browser-runner.fixture.ts` 运行[缓存性能夹具](../test/session-cache-performance-browser-runner.fixture.ts)。默认用生产构建和 Chrome，`--versioned` 核对带窗口和游标的缓存回切、迟到确认与权限限制。版本确认回包前检查四帧，慢选择期间逐帧核对正文、标题、草稿归属和加载提示。`--dev` 切到隔离开发环境，`--electron` 使用独立配置的 Electron，两者可组合。

夹具提供 20 个工作区、100 个会话，每个会话 20 轮。先核对 40 条消息的完整输入、已挂载区间、表格、代码与缓存节点身份，再测切换。默认 100 次，目标为从点击到首个正确合成帧的 P95 不超过 32 毫秒。DOM 时间另计。选择确认延迟期间，已核实内容允许本地复制，新读取与发送仍被阻止。另核首帧无预算扫描、手动滚动位置、草稿与迟到回执隔离。

[回收检查](../test/session-navigation-browser-cases.fixture.ts)依次访问 25 个会话。当前页和最多 8 个缓存页可保留阅读区及私有草稿，首个会话应已释放。更新它的持久草稿后再打开，必须重读消息与草稿，并显示新值。

2026-10-26，`820141f49`加本次工作树，macOS arm64／Darwin27／Apple M4 Pro14核、Bun1.4.2、React19.2.7，1440×800、浅色、普通动态效果、diagnostics=false、无Profiler：最终四组各100次普通热切换均通过精确P95≤32ms门槛。Chrome155.0.8059.86为DPR1；Electron44.3.0／Chrome152.0.7977.78按系统实际DPR2运行。Vite夹具在初始导航前等待实际依赖扫描与优化Promise完成，整段强制只有一次初始导航；测试构建的采样不装入普通入口。

| 构建／合成器 | P50 | P95 | 最大值 | 本机产物目录 |
| --- | --- | --- | --- | --- |
| dev Chrome | 21.47ms | 31.19ms | 32.58ms | 该组原始材料 |。本机原始证据已缺失。
| dev Electron | 21.59ms | 31.80ms | 33.06ms | 该组原始材料 |。本机原始证据已缺失。
| production Chrome | 21.42ms | 22.67ms | 23.02ms | 该组原始材料 |。本机原始证据已缺失。
| production Electron | 17.48ms | 18.43ms | 19.02ms | 该组原始材料 |。本机原始证据已缺失。

每组另有4个边界案例，共105段阅读位置区间；九页各793个全Node（637元素＋156文字），8个inactive＋1个active的原viewport／40条article／table／PRE均保留。四组首paint前预算扫描0、页面错误0、longtask0；500ms选择延迟、240px手动阅读、准确草稿、禁用旧操作与A→B→A迟到隔离全部通过。scroll采样只记录已知viewport的对象身份、时间和scrollTop，核首paint后至离开前无位置偏移，不增加样式／几何扫描。JSON、逐帧PNG和时间戳保留在各目录。当前证据为实际NativeDesktop／CSS与隔离bridge的renderer及合成器热命中，不代表用户真实Main／Service／Profile、冷页、大会话或跨平台资格；P95门槛也不等同每次都≤32ms。

未通过的优化阶段保留原报告：`development-MjZJd0` P95为41.78ms，`development-ccBGiK`为33.87ms，`development-j7rGQG`精确32.0080566ms仍判失败；一次Vite优化晚刷新中断的`development-YdKWj9`不计资格。最终通过来自后续具体源码及夹具修正，不四舍五入、放宽门槛或抹去失败。本机原始证据已缺失。

同日较早的展示接管阶段，`820141f49`加该阶段renderer修改，macOS arm64／Bun1.4.2／Chrome155.0.8059.86：生产 NativeDesktop、原样式和隔离 NativeBridge 的两条短消息对照中，将返回已缓存会话的选择确认挂起24帧。修前约392ms一直显示旧会话；修后首个采样帧约6.2ms已恢复目标原 viewport，后续24帧及确认后保留原节点，旧会话正文消失、操作暂停、页面错误0。无延迟的10次往返约14–41ms；此测量是隔离页面采样，不代表用户开发窗口、真实Main／Service激活耗时或安装版资格。该阶段只提前页面接管，尚未包含本节上述目录／外壳优化及首帧后激活调度。本机原始证据已缺失。

最终重跑[首条消息与导航 DOM](../test/isolated/native-new-conversation-dom.test.tsx)整文件86项／1886断言通过，覆盖准备期占位、切走尚未保存的首条消息、草稿、目标高亮和零重复提交。[历史展示](../test/isolated/native-history-presentation-dom.test.tsx)18通过／3失败、[子导航](../test/isolated/native-session-navigation-dom.test.tsx)27通过／3失败、[读取归属](../test/isolated/native-read-ownership-dom.test.tsx)14通过／2失败；8个失败分别涉及旧工具数量／展开、既有执行状态和首次提交夹具，均以`HEAD`原 Native 源码复现，未改相关断言，也不计作通过。最终缓存／成本两文件14项／624断言、Native正文2项／25断言、共享全文16项／173断言及页面13项／95断言通过；新增投影、侧栏render、环境暂停、复制纯view、标签页与滚动生命周期回归分别沿其负责文件核对。Desktop／UI typecheck、35个实际变更TypeScript文件Biome、文档结构／影响、测试归属及统一边界检查通过。新增挂起选择与迟到结果回归证明目标原节点先显示、复制及提交受限；上述范围不外推实际开发窗口的完整体验资格。

[外壳浏览器夹具](../test/session-shell-browser-runner.fixture.ts)同步即时目标标题与配置控件后续接管的预期，深浅主题×500／800／1440／1920px八组几何检查通过；亮色主循环完成挂起选择、控件禁用、hover及100次快速往返，随后在原“上次状态”文案断言失败，暗色主循环和末尾总写入断言未执行。原[历史逐帧夹具](../test/native-history-presentation-browser-runner.fixture.ts)仍在旧工具聚合文案断言失败；这两个浏览器失败均用`HEAD`原renderer和原夹具复现，不能声称整套通过。本机原始证据已缺失。

2026-10-25同一`852f665b0`工作树、Windows x64／Bun1.4.3／Chrome155：用户指出无工具回复仍可能在文本渲染时换行，隔离页面复现逐字span在英文558px和中英混排244px比连续正文多出一行。改用[绘制层渐显](../../../packages/ui/src/desktop/streaming-text-reveal.ts)，文字保持连续Text节点、原字距与字体。实际浏览器同时检查字符绘制颜色由透明逐步增加、全文高度不变、结束后Highlight及动态样式为零；不能只核原生时钟已创建。新增字素与已读选区继续分开，后续追加使用appendData保留旧选区。

`bun test --parallel=1 --max-concurrency=1`定向执行流式Markdown、Markdown结构、语法缓存、消息复制、阅读滚动、轮次生命周期和过程聚合七文件，56项／1654断言通过；UI／Desktop typecheck、Biome及文档检查通过。[原流式浏览器回归](../test/streaming-render-browser-runner.fixture.ts)在1280／800px、深浅主题及减少动态效果四组均通过，每组加入三种纯文本在180–740px的281档宽度比对，共3372组流式／自然正文换行一致；仍核旧块不变、原400px手动阅读、缓存回切、重连、末次追加和自动全文交接。当前证据覆盖生产Native renderer与隔离bridge，不替代安装版Electron或真实外部模型资格；与先前仅验证固定正文信息行的范围分别保留。本机原始证据已缺失。

同日首轮真实客户端观察：`852f665b0`加上述工作树，Windows x64／Electron44.3.0，通过`bun run desktop:dev`启动普通Main／preload／当前HMR renderer与真实Service，诊断构建值关闭；在新建验收对话中经普通模型菜单选择`gpt-6.1-sol`／high，实际发送中文单段、中英文加表情双段、英文长段和英文短段四次普通聊天。英文短段从等待模型到耗时终态的18个连续样本，正文区域与最终帧逐像素相同，但这只证明末尾稳定；用户指出最开始整块上下跳动后，回看第698至699帧确认“回复未完成”临时插入后消失，原用户气泡锚点由310到360px反向回落50px，原整轮“未见抖动”的结论撤回。只读查询准确验收Session确认四个Run均completed、四个业务Model均succeeded且模型与high快照一致，Tool Execution为0；自动标题另有独立Model，不计为业务回复或工具。原742张带时刻的窗口帧、脱敏执行摘要及末尾像素比对继续保留于该组原始材料；长混排回复记录未覆盖完成瞬间，也不据此证明终态。该记录不代表正式安装包、其他窗口尺寸／主题／模型或全部流式分段组合。本机原始证据已缺失。

随后修正共享[ModelOutputMessage](../../../packages/ui/src/model-output.tsx)对`autoRead`的提示判定：`body.complete=false`只表示当前前缀未封存，读取中间状态或已核实的planned／dispatching／running不插入“回复未完成”；已核实终态且输出确实不完整才显示，失败／取消／结果未知保持原提示。[Model output回归](../../../packages/ui/test/model-output.test.tsx)先复现读取中间状态错误插入提示，再全文件16项／173断言通过，另Native正文缓存、后台历史与Web页面三文件22项／368断言通过。原[流式runner](../test/streaming-render-browser-runner.fixture.ts)新增前缀→封存各36帧、思考稳定后首段固定正文40帧的几何与临时提示断言；1280／800px、深浅主题及减少动态效果四组通过，封存时正文top与height不变，首段后没有额外展开位移，因此未修改折叠实现。当前真实开发窗口再次经普通输入发送40词英文消息，仍用`gpt-6.1-sol`／high且无工具调用，连续110帧覆盖发送、首批正文、首次换行及完成；锚点随新增内容向上跟随，没有原50px反向回落或提示闪现。实际窗口被用户最大化并打开右侧浏览器，故不将其与旧尺寸当作同尺寸性能对照。本次隔离回归覆盖限上述Windows普通回复过程，其他平台、安装包和任意流式分段组合仍未据此取得资格。本机原始证据已缺失。

2026-10-25，`852f665b0`加本次信息行修正，Windows x64／Bun1.4.3：[共享Conversation](../../../packages/ui/src/desktop/Conversation.tsx)将独立流式提示放进原信息栏，[共享样式](../../../packages/ui/src/desktop/style.css)统一回复／思考提示与工具栏为28px高、距正文2px；展开过程以Agent正文结束时采用相同的8px后续间距。[轮次生命周期](../../../packages/ui/test/isolated/desktop-turn-response.test.tsx)、[过程聚合](../../../packages/ui/test/desktop-reasoning-turns.test.tsx)和[日期](../../../packages/ui/test/desktop-message-time.test.ts)三文件36项／653断言通过，UI typecheck与定向Biome通过。使用真实Conversation与生产编译CSS的隔离页面逐步观察轮次与独立消息从回复中到完成：两组各40帧的信息行高均为28px、距正文均为2px，正文、信息行及下一条消息坐标保持，过程内不增加时间／复制。原16px后续位移已复现并修正。这是共享组件的固定正文布局验证，未重验安装版Electron、真实模型或正文与过程内容本身发生变化的布局。本机原始证据已缺失。

2026-10-25接入远端`2e913e139`的自动全文及读取队列后，Native普通消息继续默认自动核验正文。`NativeMarkdownBody`仅在原Store/Session/Message/Run/Execution身份内保留已显示的核验文字和prepared树；下一版读取时不闪回预览，旧文件入口关闭、原onContent仍撤销复制资格，新的准确核验结果到达后才发布当前正文。首个自动全文填充静态，之后追加按字素渐显；显式手动读取保持静态，身份切换和Activity隐藏清理保留。合并后16个完整定向文件195项／3248断言及五个受影响workspace typecheck通过，同一Electron runner的四组窗口另覆盖自动全文首填、100ms在途保留、复制资格撤销、六个新字素依次渐显和减少动态效果；合并后夹具补齐真实首轮模型协议封存，不能以缺配置造成的发送阻塞冒充正常场景。生产renderer流程与孤立Native自动正文的证据分别记录，不代替用户数据或安装包验收。本机原始证据已缺失。

2026-10-24本轮最终定向验证：13个完整测试文件170项／2964断言通过，Agent／Service／Client／Desktop／UI typecheck、33个相关源码与测试文件Biome、生成API一致性、统一边界、测试归属、文档结构和影响核对通过。范围为Windows开发交付及下列隔离窗口/协议场景，不代替安装包或其他平台资格。本机原始证据已缺失。

[NativeModelOutputMessage](../src/native-model-output-message.tsx)为未暂停的assistant预览传递`streaming`：incomplete为true，完成预览为false；显式完整读取不传此标记。正文来源、完整读取证明、复制与当前操作准入保持原链路；用户消息、已完成历史与独立Web／TUI不启用该效果。共享展示层的元素memo与追加文字渐显归[UI owner](../../../packages/ui/README.md#markdown-消息内容)。[流式浏览器runner](../test/streaming-render-browser-runner.fixture.ts)沿现有隔离[NativeDesktop夹具](../test/render-performance-browser.fixture.tsx)加载生产编译CSS，记录每帧文字、状态、滚动及透明度，核稳定块零正文DOM变更、连续追加、完成、缓存返回及减少动态效果；夹具入口和控制只存在于测试制品，正式诊断构建值关闭。执行`bun run apps/desktop/test/streaming-render-browser-runner.fixture.ts`，。本机原始证据已缺失。

同一runner为读取注入45ms跨任务延迟；`--electron`在独立临时数据目录启动沙箱Electron窗口，运行生产renderer和隔离bridge，不读取用户Store。普通流式阶段只允许首轮完整基线，其后每次读取仅返回更新消息，不能闪现历史`aria-busy`；切换返回及模拟重连则必须观察完整校准中间状态。记录每次通知到对应文字第一次进入DOM的时间，渐显只改变绘制颜色，正文同步提交。当前[NativeHistory](../src/native-history.ts)的持久变更协议见下文；Main收到正文事件直接唤起增量读取，跳过View刷新合并窗口，模型端保存合并及其他元数据刷新的节流未调整。

2026-10-24，Windows x64／Bun1.4.3／`fb3989b47`加当前工作树：最终逐字渐显的四组Electron44.3.0／Chromium152.0.7977.78窗口共2982帧，普通三组各219个独立字素动画，减少动态效果0个；每批跨行内节点有序错开，观察到部分字已淡入而后字仍透明。每组正常流式阶段1次基线后13次增量、每次只返回1条更新消息，无history loading；切换B、返回A和模拟重连各增加一次完整基线。稳定块正文DOM变更0、400px阅读位置保持，完成后跟随，无裁剪或脚本错误。56次追加注入45ms读取后的DOM展示均值58.6–61.3ms，各组P95为63.3–66.7ms；不是实际用户Service延迟，也不等待420ms内的动画结束。已逐阶段检查流式、手动阅读、缓存、重连与完成。本机原始证据已缺失。

[真实链路回归](../test/isolated/native-history-incremental-http.test.ts)连接实际Main→SDK→Service→SQLite，以固定流保存同seq正文，主动切断真实SSE后在断开期间继续保存，等待新的ready/epoch和完整基线，重连和冷建Client/reader均保原ID与单条正文；原Run只执行1次、命令POST只有1次。读取可能经尚在途的HTTP先抵达，不能将“正文出现”等同于观察流已重连。当前定向整文件回归覆盖Main／history／cache、Store／原输入接管、Client／HTTP，以及逐字UI／复制／滚动／Native transcript；新协议需完整重启桌面Main及配套Service，renderer HMR不能加载后端能力。本轮没有重启用户运行中的客户端，也未验收安装包、真实Provider或其他平台。原macOS长历史窗口夹具已按增量API注入读取失败，并以真实SSE重连触发held完整基线，原断言和期限保留；本机Windows不能执行该macOS整窗口资格。下面较早的按片段渐显与完整重读记录保留其当时范围，当前行为以上述逐字和增量实现为准。本机原始证据已缺失。

同日用户反馈实际开发客户端没有渐显后，加入上述跨任务读取，原条件复现动画0次；原即时bridge的2162帧只证明其合批时序，不能覆盖实际IPC准入。修复为只核当前读取资格，以已显示正文维持连续性；Activity隐藏／重连、完整读取与纠正的原限制保持。新增读取校准回归与缓存、复制、滚动四个完整文件14项／1218断言通过，UI／Desktop类型检查、定向Biome和文档核对通过。Windows x64／Electron44.3.0／Chromium152.0.7977.78的最终四组800／1280px、深浅主题及减少动态效果共2571帧，逐阶段检查渐显、连续追加、手动阅读、缓存返回与完成；各组实际观察76–90帧读取中间状态，三组普通模式各15次新增动画，减少动态效果0次，稳定块正文DOM变更0，手动400px位置保持，无裁剪或页面错误。52次追加在注入45ms读取后的显示均值为63.2–65.4ms，各组P95为67.8–74.4ms，计时截至文字进入DOM，不等动画完成；这是隔离夹具结果，不是用户实际会话或真实Service耗时。未操作用户会话，未做真实Provider或完整安装制品验收。本机原始证据已缺失。

Chrome155.0.8059.85的最终四组800／1280px、深浅主题及减少动态效果记录2162帧：三组普通动画各15次，仅新增文字处出现0.25到1之间的透明度；减少动态效果为0次。稳定块正文DOM变更为0，上翻后的连续追加与缓存返回保持400px位置，回到底部后完成仍跟随，正文范围无裁剪、页面无横向溢出或脚本错误。逐阶段截图核正文、输入草稿、处理状态及完成交接，首轮runner用原Markdown源码等待展示文字而超时；修正展示文本等待后通过。390px试探出现原有布局裁剪，核[Main](../electron/main.ts)的800px下限与原内容面板最小宽度后，最终按实际桌面尺寸验收，未改窗口布局。Windows窗口观察工具因无法核实浏览器URL停止，不将该次观察计为整窗口验收；本轮证据为隔离生产renderer及真实浏览器，未重验安装版Electron、真实Provider、系统断网或其他平台。保留既有嵌套`@keyframes`编译提示。本机原始证据已缺失。

[消息适配](../src/native-presentation.ts)将公开 `Message.createdAt` 交给 UI 的 `createdAtMs`，Agent 邮件和结果的专用展示分支也保留已提供的时间，缺失时不补造；旧输入的真实业务副本接管原行时，保留原输入的记录时间、独立同文与原业务身份。普通刷新、完整正文读取和重开不生成客户端替代时间。首发、已有会话及引导共用原投递占位，在已保存消息接管前隐藏时间文本，保留信息栏的布局空间；历史记录缺少来源时显示未知。共享 Conversation 仅在原消息边界显示信息栏，Turn 过程内的 Agent 正文和普通邮件不渲染复制／时间及其留白，用户引导、过程外最终回复与独立结果的原边界保持；该显示选择不删除宿主时间事实。[时间投影回归](../test/native-message-time.test.ts)核字段与接管，具体格式与布局由 [UI owner](../../../packages/ui/README.md)和[桌面手册](../../../docs/handbook/clients/desktop/README.md)负责。

2026-10-23，Windows x64／Bun1.4.3：时间投影2项通过（含原输入时间未知时不借用较晚业务时间），原[会话消息 DOM](../test/isolated/native-transcript-dom.test.tsx)整文件9项／143断言通过；隔离 Chrome 的输入接管、流式、重开、日期与阅读位置证据见 [UI owner](../../../packages/ui/README.md)。本次新增 Service／Client 的时间字段，开发运行需完整重启客户端以加载 Main 与配套 Service 的新协议资产；不以 renderer HMR 代替主进程更新，完整安装包未在本轮重验。

[首次历史浏览器夹具](../test/native-history-presentation-browser.fixture.tsx)通过实际 NativeDesktop、生产样式和隔离 bridge 分别延迟选择、历史、Run 与 Tool，并按原请求身份和32项批次返回。由[逐帧 runner](../test/native-history-presentation-browser-runner.fixture.ts)核首次进入、未缓存切换及缓存返回，记录目标首个可见消息之后的节点身份、宽高、滚动、留白与加载／欢迎状态；旧性能夹具提前提供完整 View Runs，其数据不覆盖这一异步重组时序。环境卡首次宽度在共享 SessionPage 的 layout effect 确定，不启动初始占位过渡；后续窗口跨阈值和用户开合保留原动画。

2026-10-23，macOS arm64／Bun1.4.2，基于 `45b8275c1` 的当前工作树（含本次修复及并行子 Agent 展示改动）：合回当前目录后，相关11个DOM／组件测试文件154项、3982断言通过，UI／Desktop类型检查、定向Biome及文档检查通过。Chrome155六组首次／未缓存切换核Run先到、Tool先到、View已齐、40轮多页历史与32项事实批次，含亮暗主题、1280／1320／1440px和减少动画；目标首次显示后连续28–30帧的消息／轮次节点、阅读区几何、滚动和Composer位置不变，缓存返回保原节点。Electron44.3.0／Chromium152独立窗口沿相同生产renderer制品复核首次与未缓存切换，各80个连续可见帧同样稳定，零页面错误；过程截图确认等待后直接进入完整分组。环境卡独立9组首屏／晚到内容与8组开合／调宽验证中，1320／1440／1600px首帧已为最终占位，原403px正文高度变化和146.5px最大横移消除，后续交互动画保留。使用隔离数据，不覆盖真实Service／SQLite延迟、安装包或其他平台资格。异常读取fallback后的新事实仍按原恢复规则更新，不把正常冷开布局稳定外推为恢复时不更新分组。本机原始证据已缺失。

[Code Block／Trace 聚焦夹具](../test/ai-elements-browser.fixture.tsx)使用实际 Conversation、ToolActivity、MessageContent 和生产 CSS，执行 `bun run apps/desktop/test/ai-elements-browser-runner.fixture.ts` 核亮／暗主题、1280／390px viewport、代码横向滚动、文件按钮、工具聚合与 Shell 追加／取消。同组思考／回复切换保留底部状态节点，收起过程仍可见；准确 Turn 结束后移除。输出 原记录 及各组常规／思考状态截图，所有数据固定且诊断构建值关闭。本机原始证据已缺失。

2026-10-21，`c89911153` 加本次工作树，macOS arm64／Bun 1.4.2／Chrome 155.0.8059.86：上述四组均无页面横向溢出或脚本异常，Shell 输出保持256px上限，上翻后追加保持原位置，回到最新准确到达底部；手动开合、取消后的实际日志及独立文件回调保持。[缓存夹具](../test/conversation-cache-browser-runner.fixture.ts)在亮／暗两组的各24个观测帧核代码 PRE 与复制节点身份、80px横向位置、暂停操作及宿主原文复制。[桌面代码块回归](../../../packages/ui/test/isolated/desktop-code-block.test.tsx)、共享桌面／Markdown／缓存与 Native 正文缓存共13文件59项通过，Native 工具显示／回执／聚合另3文件17项通过；UI／Desktop typecheck、UI Desktop 生产构建和定向 Biome 通过。原 Native 渲染夹具六组继续通过流式更新、回复状态边界、减少动画和缓存返回检查；本次未运行安装版 Electron 窗口或其他平台。

[隔离夹具](../test/render-performance-browser.fixture.tsx)使用实际 `NativeDesktop`、SessionPage、Conversation、Markdown 和生产 CSS，只有 NativeBridge 的会话／历史读取为固定数据；测试诊断构建常量仍为正式关闭值。执行 `bun run apps/desktop/test/render-performance-browser-runner.fixture.ts` 会独立构建生产组件，在临时 Chrome profile 测量窗口首屏、首次选中、逐条更新、连续32次／32ms间隔更新、终态转换和 A→B→A。覆盖10／60／180轮含列表、表格、代码和Unicode的历史，以及亮／暗、1440×1000／960×1000、减少动态效果；输出 原记录 与截图，不读取用户会话或调用 Provider。本机原始证据已缺失。

2026-10-20，`5dba8a6b` 上的本次工作树，Windows x64／Ryzen 9 5950X／32GiB／Bun 1.4.3／Chrome 155.0.8059.82：修前首段正文已经显示后，默认展开的活动过程仍重播300ms动画；共享 [Conversation](../../../packages/ui/src/desktop/Conversation.tsx)在首次读取也使用原恢复标记后，首个正文观测周期即为完整高度，手动开合仍按原动画。截图另发现当时回复提示的绝对定位使末行被折叠容器裁剪，浏览器边界断言先复现失败；改为正常文档流后完整可见。最终六场景中，本机HTTP夹具导航至应用壳观测约243–272ms；下表另从触发会话选择计时，展示亮色1440×1000的一次本机样本。

| 历史轮数（每轮2条消息） | 首次显示且高度稳定 | 未缓存会话切换 | 选择确认后的返回显示 | 单次流式更新 |
| --- | --- | --- | --- | --- |
| 10 | 116ms | 46ms | 21ms，复用DOM | 6–8ms |
| 60 | 215ms | 171ms | 74ms，复用DOM | 9–15ms |
| 180 | 474ms | 385ms | 327ms，超节点预算后重建 | 18–24ms |

浏览器在RAF后的task采样，避免把ResizeObserver绘制前的跟随写入误记成可见跳动；另记录实际展开动画与50ms以上long task，不把等待固定观测帧的总时长当渲染时间。六场景首次正文高度均保持一值、无自动展开动画，回复状态完全位于viewport及各级裁剪容器内，底部跟随误差≤1px；手动阅读的1500px位置在更新和往返后保持，切换等待期间无空白帧。每场景连续更新均无50ms以上long task，最大采样间隔约12–20ms。预算内返回核原消息节点身份，180轮按原10,000总DOM节点单项预算回收，不以元素数代替包含文本的节点数。

剩余瓶颈是完整大历史的首次Markdown／DOM挂载和淘汰后的重建，本轮没有降低这部分CPU成本；命中60轮缓存仍约69–74ms。此夹具的分页与选择响应由内存bridge提供，不覆盖真实Main／IPC、Service／SQLite、安装启动、Provider延迟、真实图片／大模型正文reader或Electron compositor。[缓存浏览器回归](../test/conversation-cache-browser-runner.fixture.ts)在本轮亮／暗主题的200次切换中另核图片、复制与悬停恢复；[完整工具栏回归](../test/session-shell-browser-runner.fixture.ts)通过200次切换与192个等待帧，核标签、位置、透明度、草稿及只读门禁。实际制品、跨平台及完整业务资格仍按各自owner验证。

### 环境卡片的实际工作目录

环境卡片仍以会话绑定的工作区为默认。普通 Shell 启动器以原始 Job 的宿主回执记录已实际启动的命令工作目录（包括正常的非零退出）；它不解析模型输入、命令文本、stdout 或内部 `cd`，旧版无此宿主字段的记录不推断。主进程仅查询已选工作区 Git 登记，并核实命令目录所属工作树及其当前分支；detached HEAD 单独显示。创建、列出、审批、未启动失败及含糊回执均不切换卡片。未经核实或不可本地读取的命令目录不送到界面，仅以不含路径的标记清除当前观察。后台读取仍按原始启动顺序归并，确认进入的新 `create`、已核实的旧 `use` 和 `exit` 截断更早的结果。该观察只影响卡片显示，不改变后续命令的默认目录、Changes 对比或任何权限；显示另一工作树时不使用针对原会话目录的打开按钮。

[本机 Electron 工具循环夹具](../test/native-startup-worktree-electron-runner.fixture.ts)的 `--tool-cycle` 路径使用隔离项目、本机模拟模型及真实 Git。自动审核模式下核对创建并进入、默认 `pwd` 位于新树、退出后默认 `pwd` 回到原目录、右侧目录随会话变化，且来源未提交内容和新树文件都保留。该场景不访问用户模型登录态，也不代证 Windows 或真实模型的工具选择。


环境和「变更」只采用属于当前 Service 执行代次的 Shell 观察。执行根变更后，旧工具结果仍保留，已失效的目录和差异不会覆盖当前内容。

在仓库根运行 `bun apps/desktop/test/initial-render-performance-browser-runner.fixture.ts --growth`。仅隔离 Chrome 制品注入[增长采样](../test/conversation-growth.fixture.ts)，记录回切与随后追加的渲染线程任务时间、布局和脚本毫秒数，帧间隔及从触发到 MutationObserver 观察到正文的 P50、P95、最大值。后者不包含合成等待，分别测 messages.changed 和整页 changed。3600 条工具样本先展开最后一组和其中的 Shell，再分别统计完整投影、工具渲染与挂载、量测、滚动写入和元数据读取。

[正文订阅](../src/native-history-display.ts)仅消费 NativeHistory 已核验的增量批次。完整基线中只有末条未完成的普通内联回复发生正文变化时，原消息对象对应的读者通过 React 外部存储立即接收首个变化，同帧后续通知合并到下一帧。历史游标仍由 NativeHistory 同步推进。结构、来源、窗口、终态和错误变化沿原状态通道交付并取消旧帧，批量历史安装保留可中断优先级。

相同代际、Store、会话和历史 epoch 内重新核验时保留已展开轮次的工具需求。新选择仍独立核验工具和文件权限，原按钮在核验期间保持原位并禁止读取。虚拟窗口保留待保存的输入及活动轮次的用户行。浅色和深色的[历史隔离回归](../test/history-isolation-browser.fixture.ts)覆盖连续发送和旧文件操作。

旧版服务没有预览或窗口时，长历史冷开使用既有序号范围读取。仅在返回普通消息且末八条中有用户输入时先展示从该输入开始的后缀，历史起点仍未确认。全量读取按固定高水位从头核验，逐页建立 ID 索引，只有 EOF 完整基线可接管。分页核验不等待可选的展示 Worker。同一轮最多在途一页，忙时跳过，失败后本轮停止预处理，读取结束时取消未完成的预处理。已有近期消息可读时，每累计 800 条后续仍有分页的记录，给视口一次绘制机会并复核取消。切换时沿原读取生命周期取消。增长夹具增加 `--legacy-only` 可单测 20 次 2000 轮冷开后 40 ms 触发的小会话点击。

### 2026-12-21 桌面历史增长复测

macOS arm64、Bun 1.4.4，生产样式与隔离 Chrome 夹具，1440 × 800。缓存 4 轮后离开，后台分 20 批增长，回切后同一回复累计追加 20 次，最后另发终态核对正文只出现一次。下表时间均为毫秒。回切是单次点击到首个目标版本可读帧，追加是触发到 DOM 更新。帧间隔覆盖采样期间的全部帧。任务耗时是 CDP TaskDuration 在 20 次追加期间的累计值，含夹具开销。早期基线用下一帧轮询，工具场景的 50.9／60.4 含等帧，不能直接计算加速倍数。

| 场景 | 窗口延迟 | 回切 | 追加 P50／P95 | 帧间隔 P50／P95 | 累计任务耗时 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 600 轮 | 10 | 81.2 | 5.8／9.2 | 16.7／18.7 | 247.9 |
| 2000 轮 | 10 | 78.6 | 7.6／9.3 | 16.7／21.1 | 326.7 |
| 2000 轮 | 350 | 431.8 | 8.9／13.0 | 16.6／21.0 | 387.2 |
| 3600 工具，Shell 展开 | 10 | 72.3 | 2.1／2.5 | 16.7／19.6 | 442.5 |
| 3600 工具，Shell 展开 | 350 | 395.4 | 1.5／1.7 | 16.7／17.4 | 348.2 |
| 同工具场景，整页 changed | 10 | 55.8 | 18.3／20.3 | 15.8／42.5 | 1064.9 |
| 约 46 万字符 | 10 | 103.6 | 9.7／12.6 | 16.7／22.6 | 290.7 |
| 约 46 万字符 | 350 | 437.3 | 7.2／8.0 | 16.7／18.2 | 225.2 |

普通 messages.changed 的工具追加达到 12 ms 目标，整页 changed 仍超出。两者在追加期间完整消息投影、UI 行结构重建、工具投影、工具渲染与挂载、详情与工具元数据重读均为零，Shell 锚点偏移 0 px。夹具没有打开子详情，独立子会话另用 Electron 核对。整页刷新有两次帧间隔超过 50 ms，各场景追加期均未记录长任务。长正文追加达到 16 ms 目标，回切仍分别出现 65／68 ms 的长任务。另加 `--layout` 采集 Chromium Layout 事件，普通回切单次最长 6.55 ms，长正文回切仍达 42.59／44.11 ms，追加期最长 0.36 ms。这里的 8 ms 目标仅在常规场景达到。

窗口回切采样未发现旧版本可读帧或新版本消失，输入框恢复目标草稿。350 ms 慢回包期间再切走，小会话重新可读后连续 32 帧未被覆盖。旧版 2000 轮冷开 20 次，第二次点击排队 P50／P95 为 6.5／6.9 ms，达到 32 ms 目标。

Electron 44.3 的[父子会话实窗](../test/isolated/native-child-stream-electron.test.ts)两种协议各切换 100 次。Chat Completions 切换 P50／P95 为 151／164 ms，实时更新 175／184 ms。Responses 切换 153／165 ms，实时更新 156／158 ms。均未记录长任务。流式输出 `--electron --pace` 在 1280 浅色与 800 深色下核对慢速、快速、停顿后突发与跨行 Markdown，逐帧最大跟随偏差 0.5 px，没有字素逆序、重新变暗或不连续的渐入。

同轮[完整历史实窗](../test/isolated/native-history-electron.test.ts)核对 5051 条、超过 8 MiB 的历史，全选、失败后的原文保留、迟到回包、切走再切回及两次实际 SSE 断线和 410 重置后均恢复完整记录。权限切换实窗四种场景通过。历史隔离实窗在深浅色下逐帧核对新轮输入到已保存消息交接、旧工具行、晚到附件和历史重扫期间的读取限制。

Windows [桌面工作区](../src/desktop/use-sandbox-guard.ts)首次核实当前用户尚未选择时，主动尝试启用一次。已有可用服务时直接启用，需要安装或修复时由 Windows 请求提权，Kite 不另行确认。安装向导打开桌面端复用同一入口。沙盒未启用时，[新对话项目栏](../../../packages/ui/src/desktop/NewConversation.tsx)右侧显示「启用沙盒开启自动授权」、小号「允许」按钮和关闭图标。「允许」与权限菜单共用一次启用请求，等待时防止重复提交，取消后可以重试。关闭后当前窗口切换项目或回焦不会重显，权限菜单仍可用。启用成功后清除关闭记录。已有会话不增加提示行。服务不可用时，[权限菜单](../../../packages/ui/src/desktop/PermissionSelector.tsx)保留「自动审批」的标题与二级说明，标题变灰并在旁边显示「需启用沙盒」。点击该项可重试。启用结果通过配对 Service 保存到用户配置的 `sandbox.enabled`。成功后配对 Service 立即激活当前进程的沙箱并刷新权限，其他运行中的客户端保留各自的选择。[终端设置](../src/native-shell-settings.tsx)只管理 Shell 选择，不读取沙箱状态或发起启用。回焦、定时检查、重连和发消息都不会再次主动请求启用。并发请求由 [Main](../electron/native-ipc.ts) 合并，共用一次启用结果。Main 从正式版已校验的终端运行时或开发版当前 Service 构建目录定位运行器，不使用打包时写入的源文件路径。见[安装和拒绝](../../../docs/handbook/features/tools-and-approvals.md#windows-沙箱服务)。

沙箱服务可用性变化时，当前会话通过原有权限读取入口确认实际模式。只有「自动审批」受服务状态影响，服务未就绪时暂用「工作区内修改」。「工作区内修改」和「完全访问」的名称、说明与权限保持不变。首次状态读取失败时，回焦或前台轮询可重试读取。首次成功读取到未选择状态时仅主动请求一次，安装失败后保留手动重试入口。手动修改配置文件要等客户端重新启动才生效。重连会丢弃旧请求的回复并重新读取。从权限菜单选择「自动审批」后，启用成功且刷新完成时，原会话或草稿仍可操作且权限选择未变化，才应用这次选择。若已恢复为自动审批则不重复写入。取消、失败、离开原会话、启动时自动启用或点击提示中的「允许」均不提交模式变更。
