# UI

桌面 Markdown 在已有文件根下识别具有完整工作区绝对路径的 `sandbox:` 链接。其他虚拟目标只显示文本。点击使用原有文件操作，由宿主检查访问资格。

[终端审批](src/tui/approval-panel.tsx)从当前交互的宿主策略显示 MCP 服务和操作名，新连接卡只提交「允许连接」对应的原会话选项，查询保留独立审批。桌面[审批卡](src/desktop/Approval.tsx)对连接使用同一主按钮，不显示单次或后续执行菜单。远端参数里的命令、路径和自报名称不作为审批摘要。

新执行按[权限契约](../../docs/active/authorization.md)处理。默认 Auto 会审核危险 Shell Job 和已接入的非 Shell 风险操作。等待、拒绝和执行结果归属原操作。普通操作沿用本地权限。Shell 审批卡按宿主策略展示已核实的额外输出路径、工作树创建目标和网络范围。原 Job 经核实在派发前被本人拒绝时，命令行只显示一次拒绝结果。需要本人决定时仍显示原单次权限卡。旧模型审批状态仅供历史回放。快速模型的用途不再包含审批。

## 中断回复

[会话投影](src/desktop/conversation/use-conversation-projection.tsx)只在成功轮次的可展开过程中保留已被替代的中断正文。运行和未成功结束的轮次自动展示过程时，保留最新可读正文与工具记录。是否已被替代由宿主按执行来源判断，不按文字相似度去重。

## 首发会话标题

首条消息发布后，[会话页](src/desktop/session-page/use-session-page.tsx)沿用侧栏已确认选中的会话来渲染标题，避免选择完成时替换标题节点。

## 桌面引用与附件

[消息投影](src/desktop/conversation/use-conversation-projection.tsx)按本次提交的 ID 为新发送的用户消息播放一次 [Message Scroller 的 Pop 动画](https://ui.shadcn.com/docs/components/base/message-scroller#animating-new-messages)。[消息组件](src/desktop/conversation/messages.tsx)只对正文与附件的共同容器应用位移、缩放和透明度变化，滚动锚点和操作栏保持原位。减少动态效果时跳过动画。[发送回归](../../apps/desktop/test/prompt-send-feedback.fixture.ts)逐帧检查首发、已有会话发送以及保存接管。

草稿中的[附件卡片](src/desktop/AttachmentFileCard.tsx)保留原有卡片尺寸、右上角12px无边框移除图标及24px点击区域、缩略图、类型图标及无障碍名称，悬停或聚焦时显示文件名。已发送消息的引用合并为一个注释计数标签，与附件同排。附件沿用输入框的卡片样式，不显示移除按钮。[PromptMarkdown](src/desktop/PromptMarkdown.tsx) 在同一个气泡中展示正文和纯文本评论，共用长消息的展开和收起控件。会话页通过 `followInputId` 在本地引用发送时退出历史阅读位置，同一命令的回执不会再次抢占滚动。

[Composer](src/desktop/Composer.tsx)接收宿主的引用标签、评论、关联资源 ID 和排列顺序。正文与各条评论按 UTF-8 字节合计。发送前用 [cl100k_base 估算器](src/desktop/message-limit.tsx)核对整条消息，包含引用原文和定位。小于等于 100,000 字节的消息无需加载词表。超额弹窗保留输入，估算期间编辑或切换会话会取消本次提交。宿主提供 `readGate.queueScope` 时，Composer 可在发送暂时受限期间保留一次普通文本 Enter。草稿和范围保持一致才重新校验并发送，附件、引用和斜杠命令不参与。已被引用标签代表的资源不再重复显示成普通附件，但发送和容量校验仍包含原资源。草稿、来源和提交由[桌面宿主](../../apps/desktop/docs/input-and-startup.md#引用草稿与提交)管理。

## 桌面端国际化

[独立语言包](../i18n/README.md)负责语言注册、区域匹配、词典与插值。UI 的 [React 适配层](src/desktop/i18n.tsx)负责偏好存储、切换订阅和选择器。新增语言在独立包内完成。

桌面入口向共享控件和模型检查器传入翻译能力。共享控件保留原有默认文案，浏览器与终端入口不读取桌面语言偏好，也不载入桌面词典。见[入口隔离回归](test/client-language-boundary.test.ts)。[桌面构建](scripts/build-desktop.ts)对照包导出表检查实际生成的每个桌面 JavaScript 入口。

## 模块入口

| 界面 | 入口与验证 |
| --- | --- |
| 交互设计稿 | [查看器](src/desktop/visualize/viewer.tsx)保留每条回复的选稿、分栏和试用状态。[预览布局](src/desktop/styles/visualize.css)按会话可用宽度居中外扩，画布包含工具栏与独立滚动的透明预览。[导出菜单](src/desktop/visualize/export-menu.tsx)使用公共下拉菜单，复制时按选中的一侧[生成位图](src/desktop/visualize/bitmap.ts)，仅将像素和尺寸交给宿主。预览不修改输入框草稿，会话重新挂入时在绘制前恢复预览文档。[受限预览](src/desktop/visualize/frame.tsx)的[画布](src/desktop/visualize/frame-style.ts)跟随客户端主题和滚动条，[工具行](src/desktop/ToolActivity.tsx)只展示调用名称和状态，单稿渲染失败仍保留该行。[参数控件](src/desktop/visualize/controls.tsx)所在的[浮层](src/desktop/visualize/inspector-popup.tsx)在会话内独立拖动、贴边，切换放大状态时将已吸附的边保持在新容器的同一侧。[离线导出](src/desktop/visualize/export.ts)仅使用已验证的数据。[桌面回归](../../apps/desktop/test/isolated/visualize-browser.test.ts) |
| 共享会话页 | [SessionPage](src/desktop/SessionPage.tsx)装配[布局](src/desktop/session-page/use-session-layout.tsx)、停靠行为和[页面](src/desktop/session-page/use-session-page.tsx) |
| 消息与工具 | [Conversation](src/desktop/Conversation.tsx)管理[状态](src/desktop/conversation/use-conversation-state.tsx)、[阅读位置](src/desktop/conversation/use-conversation-viewport.tsx)和[消息投影](src/desktop/conversation/use-conversation-projection.tsx)。见[轮次回归](test/desktop-reasoning-turns.test.tsx) |
| 样式 | [样式入口](src/desktop/style.css)按层叠顺序引入专题文件。[样式测试](test/desktop-styles.fixture.ts)从同一入口读取 |
| 终端 | [控制器](src/tui/controller.ts)保留调用接口，[会话操作](src/tui/controller/session.ts)与[偏好](src/tui/controller/preferences.ts)分开维护。见[控制器回归](test/tui/controller.test.tsx) |
| 生成图片 | 桌面[消息投影](src/desktop/conversation/use-conversation-projection.tsx)将生成中的卡片、原图及[异常说明](src/desktop/image-generation-issue.ts)保留在处理过程折叠之外。连续的多张图片通过[右侧可滚动的缩略图列表](src/desktop/GeneratedImageSwitcher.tsx)切换主图。放大时将同组可读图片交给[共享预览](src/desktop/ImageGallery.tsx)，切图同步正文选择。[桌面宿主](../../apps/desktop/docs/conversation.md#生成图片)负责派发核对、进度估算、原图准入和预览，[终端](src/tui/README.md)显示精确导出命令。 |

桌面全局样式在默认缩放下使用整数 CSS 像素排版。固定字号配套的行高直接使用整数，随字号变化的行高、段间距和内边距用 `round(nearest, …, 1px)` 在 CSS 计算时取整。`rem` 尺寸按默认 16px 根字号选取能得到整数像素的值。容器自适应尺寸、字距、图形描边、动画和浏览器返回的滚动测量保留原有精度。

桌面会话的 `renderTurnDiff` 由[轮次投影](src/desktop/conversation/use-conversation-projection.tsx)在已结束的用户轮次末尾提供。输入历史尚不连续或汇总正在接续时不挂载。宿主负责文件归属和快照读取，消息复制和附件保留各自入口。[会话停靠栏](src/desktop/session-page/use-session-layout.tsx)向原「变更」面板传递本次点击的文件路径，宿主在当前比较列表中定位。

## 浏览器入口

终端输入的模型选择与恢复提交由 [TUI controller](src/tui/README.md) 维护。

[@kite-ai/ui/browser](src/browser.ts)汇集 Web 实际使用的共享 Markdown、复制、诊断及目录控件。由同一份组件源码向 Web 提供展示，生产 Web 产物避免携带 Electron 的 Markdown 高亮和图表依赖。当前构建和客户端验证见 [Web owner](../../apps/web/README.md#有限可信资产)。

## 会话搜索

`SessionPage.windowNavigationHosts` 允许桌面宿主指定侧栏收展和搜索按钮的 DOM 容器。搜索按钮的宿主独立于侧栏收展状态。Windows 宿主还提供 `sessionHeader` 容器，复用同一标题及操作树。该模式下正文的标题预留高度为 0，页脚仍按实际高度测量。展开状态、搜索范围和焦点恢复由共享页面负责。Web 使用「项目」标题旁的入口。 [共享会话页面](src/desktop/SessionPage.tsx) · [桌面主窗口](../../apps/desktop/docs/window-and-navigation.md#主窗口导航)

[Sidebar](src/desktop/Sidebar.tsx)通过宿主提供的 `sessionSearch` 范围和可用性接入[SessionSearch](src/desktop/SessionSearch.tsx)，搜索材料来自完整会话／项目展示目录。数量不完整或来源失效与无匹配分别展示；同名项目使用可选登记位置辨识。搜索框为空时只显示最近 7 天更新的会话，关键词搜索覆盖完整目录。结果在同一列表中展示，滚动到底部附近或用方向键可继续浏览。行间距为 4px，悬停和选中复用侧栏导航底色，悬停底色即时切换。面板高度随可用视口确定。异步宿主等待新查询时可保留上一次查询的结果和滚动位置或空结果提示。空结果提示取决于已确认的查询。收到新查询结果后替换列表并回到顶部，等待期间暂停打开结果。搜索期间原侧栏目录隐藏但保留挂载，取消恢复折叠状态与焦点，打开沿原宿主回调。[DOM回归](test/isolated/desktop-session-search.test.tsx)覆盖旧会话、重名、键盘／输入法、排序刷新后选中项滚动、范围变化、空结果交接、失效及恢复。当前 Native 数据边界和验证限制见[Desktop owner](../../apps/desktop/docs/window-and-navigation.md#侧栏会话搜索)。

右侧浏览面板为电脑操控保留一个按会话隔离的预览标签。新任务或切换目标应用时自动显示，后续帧更新不抢回已切走的标签。关闭预览不关闭原网页，也不取消任务。

[电脑操控步骤](src/desktop/ComputerToolStep.tsx)只提供操作标题、已核实动作和结果内容，展开、审批、图标和详情沿用 [ToolActivity](src/desktop/ToolActivity.tsx)。[思维链](src/desktop/ConversationTrace.tsx)按同一轮内连续的目标应用独立折叠，中间的思考和已完成的只读文件检查保留自己的记录，不拆组。步骤使用本地化的“电脑操作”和动作描述。自动审核中和已批准的调用留在同一应用分组内，保留审核图标。默认浏览器使用本地化名称，分组只显示工具和应用名，步骤标题不附加执行状态或失败着色，保留审核与恢复入口。只有已完成的结果才投影返回值和日志。每步通过 TraceCollapsible 与 DeferredProcessContent 默认折叠，展开时显示脚本返回值和日志，收起动画结束后卸载正文。只有宿主提供的动作事实能标记已核实的保存，脚本对象仅作结果显示。参见[分组回归](test/desktop-computer-tasks.test.tsx)。 Windows 的送达与未知结果保留在原始记录和分组无障碍描述中。按同轮同窗口身份及先后顺序匹配独立只读复查。复查不能覆盖原始记录，不能据此声称业务操作成功。

普通内置网页沿 [SessionTabs](src/desktop/SessionTabs.tsx) 回报标题、网站图标和任务关联。浏览器工具行和受控标签共用[AI 浏览器图标](src/desktop/ToolMessageIcon.tsx)，平时标签显示[网站图标](src/desktop/SiteMark.tsx)。[会话投影](src/desktop/conversation/use-conversation-projection.tsx)将实时卡片和可收展的活动摘要放在思考过程外。[任务分组](src/desktop/browser-task-groups.ts)在普通调用结算后按正文和用户消息分段，只有最新一段能打开本轮网页。标题使用「浏览器操作 · 操作描述」，优先取首条已确认或执行中且不以等待开头的操作说明，结果未知时摘要显示「浏览器操作 · 结果未知」，步骤按序包含浏览器记录和夹在同组浏览器操作之间的成功命令摘要。命令输出仍由原工具行负责。

首次浏览器调用在卡片处分隔思维链。单行浏览器摘要只在图标后显示标题，原页可用时点击图标可返回。工具详情直接展示步骤和结果，省略单独的常规进度或结束标签。保留真实错误、待确认的结果和用户操作提示。[浏览器卡片](src/desktop/BrowserTaskCard.tsx)负责预览、页面操作和任务状态。普通操作与穿插思考或异常的操作使用同一个 [ConversationTrace](src/desktop/ConversationTrace.tsx) 和稳定的展开标识，收起预览时保留焦点和展开选择。首个操作的失败、拒绝、未执行、停止和结果未知回执在原组显示一次，保留操作目标。单项启动异常展开后由 [ToolActivity](src/desktop/ToolActivity.tsx) 直接展示详情。后续连续调用更新预览和步骤。若前后都是思考，沿用卡片下方同一组的展开状态和步骤顺序。后续调用仍分隔工具组和图片组，审批、失败及恢复行各自保留原位置。当前页上报文字等待时，卡片显示「进行中」。完成时使用最后一步的说明。已确认打开网页、导航或输入后等待网页更新仍保留操作说明，仅等待或缺少说明时回退到网页标题。跟随末尾时，活动轮次内容收缩造成的滚动位置修正不算手动上翻。滚轮、触摸、按键和指针操作先释放自动跟随写入标记。已确认的浏览器停止合并到卡片，独立完成后的其他任务被取消仍显示本轮停止提示。后续工具可单独成行或形成新分组，收展状态按边界分别保存。技能加载保留在原位置。同一张卡的浏览器回执共同决定状态。若用户在两次调用之间停止任务，交还页面时不会因上一次读取成功而短暂显示「已完成」。会话已取消但浏览器的原始执行仍在等待持久回执时，卡片保留「进行中」。回执确认停止才显示「已停止」，效果未知则直接显示「结果未知」。后续成功不会掩盖先前的失败或待确认结果。未显示过卡片时，沿用[工具摘要](src/desktop/tool-activity-labels.tsx)，成功的浏览器操作可与同组完成的 `browser-use` 技能准备步骤汇总为「浏览器操作 · 操作描述」。多页任务选用当前清单中本轮最近关联的存活页。页面状态变化不改变面板开合或选中项。显式点击卡片才选择对应标签并展开浏览面板。恢复未定或阅读失效期间不执行点击。

桌面浏览器使用[任务分组](src/desktop/browser-task-groups.ts)。同一脚本环境的多次调用更新同一张卡。交给用户后，只有所属轮次仍在进行且原页仍在时显示「等待用户操作」。本轮结束、唯一待处理原页被关闭或用户关闭最后一个已交还的标签时，卡片收起，展开时直接列出操作步骤。仅完成清理的任务也保留结束状态供辅助技术读取。若本轮完成信号先到、最后一条工具记录尚未读出，[消息投影](src/desktop/conversation/use-conversation-projection.tsx)让仍在进行的卡片保留原状态，避免先显示「已结束」再改成「已完成」。已交给用户、已停止、失败或结果未知的卡片按已有回执及时更新。读取条件未满足、确认框未处理或新窗口被拦截时，宿主返回 `ended`，保留对应步骤。只有宿主确认完成后才显示「已完成」。完成后脚本再报错显示「部分失败」，交给用户后脚本报错在本轮结束时显示「未完成」。不确定的效果优先显示「待确认」。重查页面时只沿用同一任务、同一页面绑定已确认的状态。新一轮的网页操作仅在本轮消息下成卡，即使仍然使用原标签。同一轮里连续接手的网页任务共用一张卡。即使中间交还过控制，原卡也会随新操作更新预览、说明和状态。遇到可见的其他工具、回复正文或已送达的引导消息，下一项独立的网页任务才在新位置另起一张。思考、隐藏步骤和投递占位不分卡。无关引导和读取文件本身不会结束仍在执行的原任务，也不会恢复等待人工操作的网页。仅列出标签、接手前发现引用失效等没有实际网页操作的调用不建卡。失败记录留在原位置，不提前显示下一张操作卡。卡片可恢复这一组仍在的标签。交还时若有唯一已核实的 `handoffPage`，卡片定位到该原页。该页不存在时保留只读记录，不能用同组的其他页面替代。其他情况选中最近使用的原页。跨组复用的网页只归最新一组，旧组没有其他原页时保留只读记录。分组只使用宿主确认的任务和网页标识，不匹配网址或标题。后续分组用首条操作的稳定展示标识衔接实时消息和持久记录。没有脚本任务回执的会话沿用普通规则。见[跨轮及同轮回归](test/desktop-browser-tasks.test.tsx)。

[卡片记录](src/desktop/browser-task-records.ts)按会话在本机记录实际显示过卡片的轮次标识。本机标记必须匹配同轮浏览器工具记录。新窗口没有标记时，[浏览器卡片](src/desktop/BrowserTaskCard.tsx)也可根据桌面传入的 `browserPageReceipt` 恢复已结束轮次的只读记录。已完成的历史记录始终显示横向结果卡。卡片进入可视区后，通过宿主的 `browserResult` 按工具执行标识读取原有标题和缩略图。没有画面时仍保留卡片和浏览器图标。窗口轮次标记不保存预览、站点、标题或页面令牌。

[浏览器卡片](src/desktop/BrowserTaskCard.tsx)最大宽度 360 CSS px。上方显示操作说明和状态，下方的 3∶2 [预览区](src/desktop/BrowserTaskPreview.tsx)等比容纳完整视口，指针排除留白。仅当同一标签实际在侧栏展示时，暂停预览并在原位置显示提示。同一活动完成时保留步骤的展开状态，标题仍在卡片下方。实时卡片完成时，[收缩动画](src/desktop/use-browser-result-motion.ts)将原预览缩到结果卡左侧，右侧文字淡入。历史恢复和减少动态效果时跳过过渡。横向结果卡最大宽度为 300 CSS px，内边距 8 CSS px，标题与状态行相隔 6 CSS px。宽度上限为 78 CSS px 的缩略图复用宿主保留的末帧，不连续取帧。关闭最后一页后，同一组件沿用已保留的标题和末帧，结果卡变为只读。点击任务标题收展步骤。已核实的等待到期在步骤内显示，不能单凭到期回执标记任务完成。当前会话可阅读、卡片进入可视区且网页受控时，取完一帧后至少等待 280 毫秒再读取，隐藏、切出或交还后停止连续刷新。图片和指针的更新只发生在预览内，标签清单、会话正文和阅读位置不随每帧重建。点击反馈与输入光标来自宿主上报的位置。蓝色箭头不附带文字，靠近右侧和下边缘时仍朝左上，尖端对准真实落点。减少动态效果时关闭指针过渡和点击扩散。[会话缓存](src/desktop/ConversationCache.tsx)的每个会话各自保留标签清单和最后的预览，计入原有内存限额。切回时，新的读取函数沿用同一轮、同一任务序号和同一文档已显示的画面。重新核实前不发起读取，核实后已完成的卡片无需重复读取末帧。替换标签、文档或任务时丢弃旧画面。数据来源与实窗验证归 [Desktop](../../apps/desktop/docs/browser.md#后台网页与会话卡片)。

`SessionPage.workspaceTab` 让宿主的受管网页内容进入原 `SessionTabs`：共用标签栏、标签模型和原可拖动分栏，不新增详情壳或放大／还原按钮。明确请求按scope／requestId去重并选择已有workspace标签；含该标签时首次调宽62%，后续tab切换保留用户拖动宽度。workspace内容保持挂载，只接收当前可见性；收起／切tab不赋予UI取消任务的权限。同一次提交中的各个打开请求依次更新最新标签状态；普通browser释放、child与变更读取仍遵循原owner。

插件、技能和定时任务的详情共用标题栏左侧的[返回链接](src/desktop/UtilityBackLink.tsx)。桌面宿主通过 `pluginBackLink` 提供当前标签的名称、禁用状态和返回动作。

[SessionPage](src/desktop/SessionPage.tsx) 的项目目录在会话和定时任务之间沿用同一原生滚动容器。切换右栏范围时，在绘制前取消旧宽度操作并应用目标收展状态。会话右栏在当前窗口共用手动调整后的像素宽度，重新分栏时按可用空间和面板上限恢复。只有用户调整会更新这一宽度。浏览工作区和轨迹沿用首次宽栏布局的 62% 默认值。「变更」位于右栏前台且窗口尚无手动设置时，独立展开取可用宽度的 62% 并限制在 960px 内。同一停靠区还显示浏览标签时，仅在自动分配超过 960px 时收窄。[SessionTabs](src/desktop/SessionTabs.tsx) 按宿主范围在窗口内保留最近八个范围的收展、标签及选择。缓存保存展示数据，离开的标签内容卸载。返回时宿主可在目标选择准备阶段给「变更」与「执行轨迹」提供只读预览，恢复原分栏和展示数据。读取资格与内容更新由各面板在目标会话确认后恢复。

## 操作错误反馈

[会话投影](src/desktop/conversation/use-conversation-projection.tsx)按轮次保留已显示的过程容器。工具消息按自身展示标识挂载详情，成功和失败的普通工具都按本行的回执、读取资格与开合状态复用。轮次活动短暂缺失时保持原容器，不推断执行结果。[折叠内容](src/desktop/DeferredProcessContent.tsx)对手动开合使用统一过渡，首次直接展示和恢复展开状态时不重播动画。收起期间不挂载已换成其他记录的详情。

[桌面工具行](src/desktop/ToolActivity.tsx)在重新核验时仅对宿主标记为 `retainedVerifiedReceipt` 且已结算的同一条回执沿用原结果标题、摘要和详情。该标记只影响展示，不恢复读取或操作权限。工具行用「搜索工具」展示统一目录检索，展开可见命中名称、可用的服务名和说明。工具行在单行和聚合内的明细行中使用宿主核实的内置应用 ID 显示[插件图标](src/desktop/PluginIdentity.tsx)，没有应用 ID 时沿用通用工具图标。工具行保留文件读取和方案写入的目标按钮。[MCP 结果预览](src/desktop/McpResultDetail.tsx)在展开时读取成功回执的文本块数组或带结构化数据的成功结果，在一个可滚动的终端样式文本框中显示完整 JSON。只移除 Kite 的成功提示前缀，文本块保留原始字符串类型，混合块与结构化字段一并保留。仅对可无损往返的紧凑 JSON 添加缩进。超大整数、重复键、深度超过 64 层或超出排版预算的结果保留原文。已核实未派发的 MCP 自动审核拒绝仅在原文完整匹配时将模型指引替换为未执行提示，保留原审核原因。MCP 工具行直接显示审核等待状态，确认未派发时区分超时、技术失败和被阻止的重复送审。宿主确认读取资格前按钮处于只读状态，回执接管时复用原按钮。批量网页的逐页结果和子 Agent 续派的指令共用原工具行的展开控件。父会话中的续派使用消息图标，宿主提供精确子工作时可从展开详情打开。

桌面窗口通过 `CommittedErrorFeedback` 发布已提交页面的提示回调。使用 `useErrorFeedback` 的控件优先使用自身的 `onError`，其次使用局部 `ErrorFeedbackContext`，两者均未设置时才订阅窗口。异步操作持有启动时取得的回调，切页后仍由原宿主判断是否可展示该错误。

[ErrorFeedbackContext](src/desktop/error-feedback.tsx) 传递宿主的提示回调。`useToastFeedback` 可报告主动删除、移除或卸载的结果，`useErrorFeedback` 沿用相同通道处理错误。组件不保存消息、计时、跨窗口事件或业务状态。组件明确的 `onError` 优先于上下文，同一次失败只使用一个出口；未接入宿主的客户端仍保留原局部错误反馈。[Composer](src/desktop/Composer.tsx) 在选择确认、拖放和粘贴时共用整批预检，宿主的 `onValidateAttachments` 补核既有草稿及窗口在途预算；普通文件异步准备后、采用前再次检查。数量或大小超限时整批不新增附件，保留原正文和附件，通过宿主错误反馈显示 Toast，未提供宿主时在输入区说明限制；拒绝后释放本次未采用的准备资源。其他选择和准备的系统错误沿宿主反馈，不把尚未接纳的结果先插成失败卡。已接纳附件的后续准备或冷恢复失败保留可识别原项、原因与移除入口，未解决前禁止发送。未接纳的文件结果只在原选择 token 有效时反馈；已加入草稿的图片由宿主按仍保留的图片身份回传错误，不会被下一次选择吞掉。两者都只在原会话和可见、可用的宿主仍有效时反馈，隐藏、切页或卸载后不重播。

Composer 的普通文件和图片附件可接收宿主提供的 `error`，在保留原名称的附件卡片中显示失效原因并禁止发送；移除仍可用，正文保留可编辑。持久保存、恢复、容量和原发送回执由 [Desktop 附件 owner](../../apps/desktop/docs/input-and-startup.md#待发送附件的本机恢复)负责，UI 不拥有本地字节或自动重发权限。

[消息与代码复制](src/desktop/clipboard.tsx) 在接入宿主时只回报错误，不把按钮改为失败提示；成功仍使用按钮原有“已复制”状态。每次主动重试失败可以再次反馈，隐藏、文本／写入器或宿主回调改变后的迟到结果不能发布。具体 Toast 的展示、关闭与页面切换退役由宿主负责，接口本身不改变原操作准入或业务回执。

## 操作控件的对齐

办公预览通过 [office-controls](src/desktop/office-controls.tsx) 使用公共 Button、Input、Textarea、Switch、ButtonGroup 和 Hugeicons 图标。PPT 与可信请求输入共享[隔离控件样式](src/desktop/office-controls.css)，按组件类型和变体应用状态样式。PPT 的数据和批注弹窗共用静态原生 dialog 模板。[Desktop 预览构建](../../apps/desktop/scripts/build-office-previews.ts)为 Word、PPT 和编辑画布生成固定模板，Excel 使用 React 按钮，PDF 和[修改请求](../../apps/desktop/electron/office-request-input.ts)由 Main 渲染静态控件。隔离视图绑定事件、状态和纯文本标签。操作文字和图标统一为 13px，按钮保留独立点击区。文档文字随文件排版与画布缩放。

- 同列的正文、列表项和操作行按可见内容的边缘对齐。纯图标操作以图标边缘为准，图标加文字的操作沿用同列的图标起点和文字间距。
- 按钮的内边距用来保留点击区、悬停底色和键盘焦点轮廓。用同方向的外边距补偿这部分留白。居中图标按钮按按钮与图标宽度差的一半计算补偿，例如回复下方的复制按钮。整行按钮将点击区和底色向两侧扩展相同的距离，例如会话摘要的变更行。
- 容器有裁切时，为按钮外伸的部分和焦点轮廓预留可见空间。会话阅读列和长历史条目的裁切边界向外留 12px，用于容纳复制按钮和焦点环。验收覆盖窄窗、长列表和悬停／键盘聚焦，检查完整点击区、对齐和相邻操作间距。

## 选择器浮层

Select、DropdownMenu 和选择型 Popover 复用面板及基础选项样式。沿用桌面规范中的主题底色、边框、阴影、圆角和排版。Radix 提供锚点、可用尺寸和键盘语义。Select 的长列表在 Viewport 内滚动，弹层宽度根据触发器、选项和可用空间确定。菜单的勾选位按书写方向为文字留出空间。模型选择器的提供商分组共用一个滚动区，搜索框和思考滑块保持可见。页面侧可以指定所需的对齐、分组和宽度上限。 [共享样式](src/desktop/selection-popup.css) · [桌面规范](../../docs/handbook/clients/desktop/README.md#选择器浮层)

项目、分支和起始分支的滚动区内收至面板留白。共享 Select 与模型列表使用桌面的 8px 主题滚动条。恢复、插件 MCP 参数和独立图片预览保留 HTML Select，由[原生选择器样式](src/desktop/native-select.css)约束弹层的位置和高度。同一选项组承载内部滚动，在 Chromium 中沿用 8px 轨道，强制颜色模式使用系统配色。

Windows x64 的 Electron 隔离窗口核对了文件操作菜单和设置 Select 的主题及尺寸，并用键盘检查窄窗翻转、长列表滚动、跳过不可用项、取消和提交。Chromium 的 `session-shell-browser-runner.fixture.ts --composer-menu` 核对了 500 和 1440 px 下浅深主题中的模型、权限和附件面板，以及后台刷新过程中的可见性。使用设置模型夹具在 550 px 下打开含 60 个模型的管理面板，检查了深浅主题、搜索、列表滚动及 Escape 归焦后重开。 [窗口回归](../../apps/desktop/test/isolated/office-readonly-host.test.ts) · [会话浮层回归](../../apps/desktop/test/session-shell-browser-runner.fixture.ts) · [设置模型夹具](../../apps/desktop/test/native-live-tool-aggregation-browser-runner.fixture.ts)

## 输出文件展示

桌面会话复用已提交的历史条目。共享 Conversation 按条目核对消息、终态与展开状态，接入的宿主补齐该条目的读取事实。每轮已确认最终回复的复制与时间栏常显。已显示正文的轮次在执行状态短暂待核实时保留原有标题位置和操作栏占位，暂停进行中提示。连续引导后，若首次收到的正文已经完整而轮次结束信息尚未到达，仍为最后一段回复预留操作栏空间。[布局回归](test/isolated/desktop-conversation-presentation.test.tsx)核对正文节点和操作栏位置。新一轮完成时，旧条目的信息栏、正文、工具与附件可复用原树。[Desktop 接入](../../apps/desktop/docs/trajectory.md#执行观察与操作准入)

`renderMessageActions` 让桌面宿主在消息的复制和时间栏加入操作。宿主提供消息资格，并将会改变正文或操作栏的编辑状态纳入历史条目的缓存事实。编辑器在对话列内横向展开，以公共 `Textarea` 和 `Button` 承载正文与下方操作，原时间及复制操作收起。消息操作按钮复用公共尺寸和悬停、键盘焦点行为。编辑操作受限时保留按钮焦点及禁用语义，由宿主在点击或键盘激活时反馈原因。 [编辑重发接入](../../apps/desktop/docs/input-and-startup.md#真实输入消息的唯一展示)

`MessageForkButton` 使用相同的消息操作尺寸和焦点样式。请求期间在原位置显示公共加载图标，宿主选择「从此处创建分支」或「查询分支创建结果」。`SessionPage` 在点击浮层外的内容时保留已打开的摘要浮层，包括这两个操作。 [桌面手册](../../docs/handbook/clients/desktop/README.md#提示词与附件)

会话菜单的 Fork 入口交给宿主核对来源会话及其子会话的活动轮次。 [桌面会话管理](../../apps/desktop/docs/planning-and-settings.md#native-会话管理与分支)

共享 `Conversation` 用宿主提供的封存轮次标记显示静态的「处理过程」折叠。思考与工具沿用原过程组件，聊天正文沿用原消息组件。已核实的封存最终回复与本地最终回复共用复制和时间栏，复制读取当前已验证的原文。

普通文字历史可由宿主提供整段共用的读取与展示依据。依据、消息身份和展开状态一致时，只有正在生成的轮次重新计算条目；读取权限、输出来源或展开状态改变时重新核对。跟随末尾的视口在流式文字提交时同步贴底，手动上滚保留阅读位置。

从 32 条消息起，行的实际高度由 ResizeObserver 记录。浏览器只对已有有效高度的行启用屏外布局跳过。缓存会话重新接入时沿用这些高度恢复阅读位置，当前读取获准后再恢复逐行观察。超过 100 条消息时，首次正文构建仍可被新的导航打断。

使用视口窗口的消息行从首批起建立各自的布局上下文，补页达到量测阈值时沿用相同的行间距。普通轮次的流式末段正文在同一文档流中预留 28px 的回复操作栏和段间距，实际操作在确认最终回复后进入该位置。

桌面对话的普通 Markdown 块、工具过程与相邻正文、轮次附件、轮次末尾的终态提示和回复底部工具栏共用 `--conversation-block-gap`，按正文字号的 0.8 倍取整到 CSS 像素。轮次附件列表与上一块正文之间使用两倍基础间距。带附件的最终回复通过 CSS `text-box-trim` 消除末行下方的行高留白，表格与代码块按外框底部对齐。流式回复末尾和已确认的最终回复共用轮次底部内边距，为复制及时间栏预留按钮高度和基础段间距。工具栏绝对定位在正文或附件下方。字号、行高和块间距在样式计算时按整数 CSS 像素排版，阅读区保留浏览器实际测量值，操作栏无需单独修正位置。

[Conversation](src/desktop/Conversation.tsx) 的 `renderTurnOutputs` 只挂在该轮最后已确认 finalReply 之后；没有最终回复的失败／终态轮次放在最后该轮区域之后。宿主随首屏提供已核实的文件卡时，回复与文件卡在同一次提交中呈现。文件卡后到时，沿原回复节点和阅读锚点补入。最终回复有输出列表时，按正文、文件列表、复制／时间栏的顺序参与正常布局。[OutputFiles](src/desktop/OutputFiles.tsx) 只展示交付文件和文件操作。未进入整理的 producer_failed 由原工具执行轨迹展示。轮次产出共用一个列表外框，行间用分隔线。公共 [ButtonGroup](src/desktop/components/ui/button-group.tsx) 将右侧的「打开」和省略号组成两个相接的描边按钮，分别触发打开文件和更多菜单。两按钮之间保留一道边框。文件名和类型归入独立的预览按钮。宿主提供桌面打开动作时，「打开」交给宿主处理，等待期间按钮保留焦点并阻止重复触发。「打开」和省略号按钮分别使用公共按钮的悬停反馈。指针停在按钮组内时，列表项使用默认底色。其他行内区域由列表项绘制整行悬停底色。[文件格式识别](src/desktop/output-file-format.ts)统一提供类型说明与图标。可确认的 PDF、OOXML、图片及其他可识别类型优先使用宿主提供的实际类型，扩展名用于缺少实际类型时的回退或同一容器的细分。轮次列表与「输出」栏共用图标识别和保留扩展名的布局，轮次文件说明文字与图标颜色随格式显示。文件名与类型固定分两行显示，左侧图标等比显示为 24px。窄栏中文件名优先保留扩展名。同一展示列表内重名卡额外显示收集时间（本地时间，精确到毫秒）和字节大小，时间无效时明确未知，不按名称或时间合并、重排或判定最终版本，不暗示已导出到用户目录。文件卡的更多菜单使用公共 DropdownMenuGroup 容纳「另存为」及宿主提供的「在资源管理器中显示」。「输出」和 后台 Shell、子智能体使用同一级区块，使用纯文字标题。「输出」复用当前会话的权威输出列表。文件在四行高的列表内滚动查看，接近底部时自动请求后续页。每个分页请求在等待期间只触发一次。列表读取失败时保留已核实的条目，每个文件以可键盘聚焦的单行链接呈现，点击文件名直接打开准确产物；窄栏优先保留文件扩展名，title 提供全名。宿主提供定位动作时，文件行的更多菜单以同一文件引用调用。宿主负责可信元数据、另存、定位和准确引用，不向公共组件传 ArtifactReference。 Native 可在父轮和输出区组合已授权子 Agent 的原产物，公共组件只显示宿主提供的 `sourceLabel`（子名称及来源轮次），继续以原 Store／Session／fileId／locator 作为文件身份；同名、同字节或不同子来源不合并。各来源保留独立分页。目录和文件页读取失败时保留原列表，沿单在途、最长八秒间隔的退避自动重读。切换来源取消原读取。子详情复用同一文件卡，暂停阅读保留已显示卡片，不发起新的读取。授权子树、父轮映射、迟到隔离和子来源编辑转入父草稿归 [Native owner](../../apps/desktop/docs/window-and-navigation.md#办公输出文件)，显示标签不授予任何读取或操作权限。

只有已完成且已稳定的最终回复才向 `renderTurnOutputs` 传递已核实的 `finalReplyText`。过程消息、未核实的延迟正文和失败轮次保留原文件展示入口，不提供排序文本。文件来源、路径匹配和操作准入由[桌面宿主](../../apps/desktop/docs/input-and-startup.md)负责。

[SessionTabs](src/desktop/SessionTabs.tsx) 的 file 标签按 Store／Session／fileId 去重，使用同一条右侧标签栏；只有明确打开动作激活标签，后台文件到达不会打开侧栏。文件页仅在活动可见时挂载，宿主负责原生预览生命周期。相关回归归原 [Conversation 呈现](test/isolated/desktop-conversation-presentation.test.tsx) 与 [会话标签](test/isolated/desktop-session-tabs.test.tsx)：Linux／Bun 1.4.4，2026-11-11 工作树分别9项／152断言与31项／465断言通过。DOM证据不代替实际Electron窗口验收。


Shell 工具行与当前工具的思维链摘要使用原命令或已核实的命令预览。逐项工具行展开后可预览前两行命令、复制完整命令并读取原执行结果。统一 shell_execute 的 background:true 显示后台受理，受理不代表成功或完成；历史 shell.launch 保持原解释。Desktop 提供已核实并拼接的数字会话输出时，原命令的展开及输出区保持身份，按原 Job 状态显示结果。环境 Shell 列表的数字会话继续执行条目随已核实的活动状态保留，停止回调仍取决于原控制资格。展示不参与风险判断、授权或操作身份。

原图形 Shell 应用名称仅供旧记录展示。新的 Shell 请求不能申请图形执行。

[Approval](src/desktop/Approval.tsx)为普通工具和应用操作共用卡头、圆角主按钮和描边拒绝按钮。审批操作区仅保留拒绝和可用的授权方式。已提交操作的结果未知状态继续由原回执恢复。普通审批与主输入在 footer 内共享 124px 最小高度，随内容向上扩展。审批时 Composer 的 `confirmation-only` 模式只保留已发起的权限确认，不显示权限入口。Shell 自动审核转交时，面板读取单次选项中的固定确认提示，保留命令和原权限警告。普通工具沿用目标 Tooltip，多种允许方式沿原分体菜单呈现。应用操作在卡头右侧以静态文字显示应用名与原用途，主按钮显示对应应用，卡身保留一行空白以对齐按钮。应用名与用途空间不足时省略。桌面 Shell 自动审核卡优先把持久前缀作为独立的「允许类似命令」按钮，按钮悬停说明展示具体前缀及跨会话范围。仅有会话授权时显示「本会话内允许」。选择时提交宿主给出的准确选项。权限菜单可打开授权目录，清除前说明当前会话和工作区共享规则均受影响。 [桌面审批](../../apps/desktop/docs/session-controls.md#原审批面板与授权观察)

`ToolActivity` 对准确 failed Job 的失败调用且非零整数退出码显示“已执行 · 非零退出”，仍保 failed 样式、实际退出码与完整诊断，不把输出存在解释为成功；超时、取消与未知优先级不变。[聚合回归](test/isolated/desktop-tool-aggregation.test.tsx)覆盖有输出、无输出、独立错误、未知与超时边界。

## 侧栏与会话页

「项目」分组在自身组件中切换展开状态，收展时复用已有项目行。分页宿主下，单个项目收展不触发数据请求。收起动画完成后将展示上限重置为五条，宿主保留已加载的会话。中途重新展开时保留原展示条数。

悬停「展开更多」不触发分页。点击「展开更多」优先显示已读取的会话。续读期间保留按钮文字，不显示加载圈。按钮通过 aria-busy 和 aria-disabled 标记状态，忽略重复点击，其他项目保持可操作。

`Sidebar` 按宿主提供的 `SessionSummary.updatedAt` 从新到旧排序。首发占位行及接管后的目录行在缺少服务端时间时暂用本地发送时间 `localFirstSort.sentAt` 排序，不用于时间展示。宿主通过运行 ID 和尚未发布的首发命令核对 `earlierSessions`。即使已收到服务端时间，这些会话在同组内也保持在新会话之后，直到新会话首轮结束。其余缺少时间的行排在末尾。

[侧栏菜单](src/desktop/sidebar-menu.tsx)从同一份操作列表构建右键菜单和「更多」菜单。已加载会话的标题下拉与会话行复用相同的操作和禁用状态。项目菜单通过可选的 `openProjectFolder` 传递项目 ID，目录解析与打开由宿主负责。宿主可通过 `SidebarContextMenuHost` 接管右键及会话行的键盘菜单。宿主只接收位置、标签、图标标识、分隔、可用／勾选状态及分区子菜单的标题和条目范围。原生菜单和「更多」按同一份[菜单图标](src/desktop/menu-icons.tsx)展示操作。侧栏传递 `SidebarMenuIcon` 标识，macOS 构建从相同图形生成原生模板图标。返回的序号先定位到打开时的操作，再按操作 ID 和当前状态复核，避免分区重排或同名导致误选。菜单打开时捕获当前错误回调，目录行无需订阅每次页面切换。未接入宿主的客户端和左键「更多」继续使用 Radix。 [侧栏回归](test/isolated/desktop-sidebar-render.test.tsx) · [macOS 接入](../../apps/desktop/docs/input-and-startup.md#macos-原生右键菜单)

[Sidebar](src/desktop/Sidebar.tsx) 通过可选的 `renameWorkspace` 动作在更多菜单中提供「编辑名称」，并将项目 ID 和焦点触发器传给宿主。项目行的「新对话」是「更多」右侧的独立图标按钮。名称编辑、保存与展示值由 [Desktop owner](../../apps/desktop/docs/session-controls.md#native-项目会话目录) 负责。

[SessionPage](src/desktop/SessionPage.tsx)接受可选 `sidebarSelected`，让首发行在正文准备期间取得唯一导航高亮，同时显示宿主提供的会话标题。宿主提供 `SessionSummary.pendingFirstSend` 时，侧栏展开所属项目并将临时行放在顶部，导航和管理动作在正式目录接管后才可用。两阶段用同一 Session ID 保留原行和顶栏标题节点。临时标题的菜单按钮禁用，正式记录接管后才展示下拉箭头。标题使用固定行高，切换中英文时保持位置。正文的 `selected`、输入节点和操作准入继续由原链路控制。首次目录与回执的过程验证见[Desktop owner](../../apps/desktop/docs/trajectory.md#执行观察与操作准入)。

宿主可以通过 `pendingSessionMutationIds` 标记当前目录内有待确认写入的会话。侧栏按会话行禁用管理菜单，导航仍可用。可见运行中的会话行通过同一个文档动画时间轴同步转圈。[侧栏](src/desktop/Sidebar.tsx)在图标挂载、会话重排和指针移出时同步圆环。[侧栏浏览器回归](../../apps/desktop/test/isolated/sidebar-actions-browser.test.ts)检查列表顺序不变时新图标的首帧、重排后连续六帧及结束悬停后的动画。减少动效设置沿原样式。

[Conversation](src/desktop/Conversation.tsx) 允许宿主在首轮尚无 Run 时显示本地准备状态，使用同一原提交的展示键过渡到核实后的 Run。状态行位于所属轮次，接收宿主的模型派发事实，正文和已有过程按原顺序显示。自动打开的实时过程直接使用完整高度，用户手动展开已结束的过程时仍播放过渡。若完成的 Run 仍对应尚未更新的流式正文，已显示的过程和正文保留至最终消息接管，轮次完成状态即时生效。业务事实和实窗验证见 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)。

全局原生滚动条在[共享样式](src/desktop/style.css)中使用当前主题前景色与透明色混合：普通滑块不透明度为10%，悬停／拖动为18%，轨道透明。深浅主题使用相同比例，覆盖会话、嵌套详情、侧栏、附件列表及Portal原生viewport。支持`::-webkit-scrollbar`且未开启强制颜色时，将标准滚动条属性恢复为`auto`，让滑块悬停／按下样式实际生效；Chromium 的可见滚动条宽度、厚度及布局预留统一使用 `--ui-scrollbar-width` 的 8px。其他浏览器沿标准细滚动条，悬停由浏览器处理；强制颜色模式保留标准原生绘制，不覆盖系统配色。原生滚动交接仍交给浏览器，不增加wheel接管。

2026-11-06，Windows／Bun1.4.4，20%／32%版本的既有会话与嵌套滚动两个完整回归文件6项／846断言通过，定向Biome及隔离工作树文档检查通过，隔离客户端生产CSS编译通过。随后按实际反馈进一步降至10%／18%，只调整颜色混合比例；上述回归仅复用于未变化的滚动逻辑，不证明新比例的外观。IAB连接本机服务超时，本机Chrome观察被Computer Use因无法可靠识别当前URL而停止，深浅主题的实机外观与拖动过程验收仍未完成。

同日补核hover：标准属性会覆盖WebKit滑块样式，Windows Chrome156的原生暗色悬停像素为178／178／179，不随10%或18%的滑块色降低。修复后隔离浏览器加载实际生产编译CSS，连续观察会话、详情和Portal的静止／悬停／按下／拖动／移开：浅色滑块为228→211→228，深色为46→63→46，按下和拖动不再使用高亮系统灰；三类viewport及附件保留10px占位，强制颜色下恢复标准原生绘制；连续滚轮到内层边界后交接外层。另核到Chromium差异：拖动后立即程序定位或End到内层底部，首个边界wheel可能被原生控件消费，下一次恢复交接；标准原生路径在同条件下首个wheel即交接。该差异也在真实共享ScrollArea隔离组件中复现，尚未核完整Native窗口；本轮不宣称完整客户端滚动体验验收通过。本机原始证据已缺失。

宿主为已核实的子 Agent 操作提供含回执状态的标题时，`ToolActivity` 可用 `statusInTitle` 合并重复状态描述。原行仍可展开，能核实的子会话详情由独立按钮打开。UI 从宿主读取目标和状态。

`ToolActivity` 为宿主已核实的 `view_images` 结果显示图像图标、「已查看 N 张图像」与 120px 圆角缩略图。标题按钮独立控制详情，多图自动换行。计数来自准确成功回执的展示字段。[Conversation](src/desktop/Conversation.tsx) 在轮次过程内原消息位置独立渲染该工具，思维链在该行前后分段。实时轮次默认展开工具卡，已呈现的工具卡在轮次结算时保持开合。历史工具卡默认收起，原阅读状态中的手动开合优先。轮次或工具详情收起时，宿主同步暂停图片读取，退出动画仍保留已显示画面。行身份沿原调用的 presentationKey 保持，运行行由持久回执接管。验证覆盖[轮次切换](test/desktop-reasoning-turns.test.tsx)和[工具回执](test/isolated/desktop-tool-aggregation.test.tsx)。缩略图的读取资格与生命周期归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)。

[Sidebar](src/desktop/Sidebar.tsx)接受宿主确认的 `SessionSummary.hasUnreadTurn`，在会话行右侧显示使用 `--muted-foreground` 的 8px 实心灰色圆点，并补充“有新结束的回复”无障碍描述。鼠标悬停会话行时，行尾的加载指示和未读圆点隐藏并让出位置，移开后按当前状态恢复。待输入提示沿用原状态。提醒不增加行高、不执行读取或业务操作，已读与持久化由[Native owner](../../apps/desktop/docs/session-controls.md#native-项目会话目录)负责；Web 未提供该标记时保持原目录行为。

会话行仅在工作树准备期间展示对应进度，创建历史不占用行内空间，也不加入提示或无障碍描述。

[新对话项目栏](src/desktop/NewConversation.tsx)只在宿主提供 `sandboxNotice` 时显示右侧提示。胶囊形 [Alert](src/desktop/components/ui/alert.tsx) 在带对勾的实心盾牌图标后显示「启用沙箱守护系统安全」，右侧单独放置「启用」按钮和关闭图标。宽度不足时整组换行并保持靠右，避免遮挡项目和分支。启用与关闭分别调用宿主提供的操作，不改变项目选择和草稿。

`SessionSummary.worktreePreparation` 使用同一会话行的旋转图标反馈创建或正在取消，并提供对应无障碍描述。已有待输入和运行状态优先，整行仍可打开。[Native 首发工作树](../../apps/desktop/docs/session-controls.md#native-新对话准备与首次发送)

[工作树准备工具行](src/desktop/WorktreePreparationActivity.tsx)沿用会话工具详情的展开控件和动效。创建成功时自动收起，收起动画结束前保留日志和操作区的高度。失败摘要和错误代码在同一个日志框顶部依次显示，随详情一起展开和收起。已保存的 Git 命令、纯文本输出和退出码在框内可滚动查看，标明截断或缺少退出结果。宿主提供操作时，32px 高的胶囊按钮在展开内容底部靠右对齐，并排时留 8px 间距。创建中的按钮操作当前尝试，失败后的「重试」和「不在工作树上创建」提交当前输入表单，由提交按钮区分操作。[Native 首发工作树](../../apps/desktop/docs/session-controls.md#native-新对话准备与首次发送)

会话的全选快捷键在焦点或选区位于终端时选择该终端文本。工作树日志及内联 Shell 使用 [useTerminalText](src/desktop/use-terminal-text.ts) 保留选区内的文本，取消选择后呈现最新快照。Desktop 的后台 Shell 详情沿用同一行为。

会话行的运行中与等待执行 Spinner 和空间操作图标在[共享样式](src/desktop/style.css)中统一消费 `--ui-icon-size`（14px）；桌面的加载指示复用 [Spinner](src/desktop/components/ui/spinner.tsx) 和[圆环样式](src/desktop/spinner.css)。圆环沿用「变更」页的轨道和高亮弧段，正常时每秒一圈，启用减少动态效果时静止。行内默认14px，内容区沿各自布局指定尺寸。会话标题的左缩进按空间行的10px内边距、图标宽度与10px间距计算，与空间名称左缘对齐；选中背景仍覆盖整行。带 `ButtonSpinner` 的文字按钮由居中标签决定宽度。等待时保留原标签的尺寸和无障碍名称，在同一位置显示圆环。空闲和等待状态均不额外占用左侧图标宽度。

2026-11-09，Windows x64／Bun1.4.4，`e8a483d65`加会话缩进修复：两份侧栏完整回归14项／393断言、定向Biome、隔离Native生产样式编译及文档检查通过。用户截图中的旧26px缩进改为34px，与空间行文字起点一致。IAB连接本机服务超时，本机Chrome观察因工具无法可靠识别当前URL而中止，修后实际外观及折叠／切换全过程尚未验收；不以DOM回归或编译结果代替实机结论。

应用确认框另有公开的 `@kite-ai/ui/desktop/confirmation` [专用入口](src/desktop/confirmation.ts)，只重新导出原 `ApplicationConfirmationDialog` 与 Full 确认组件；[Desktop 构建](scripts/build-desktop.ts)同步产出 `confirmation.js`。固定确认页面无需通过桌面总出口加载会话 Markdown／公式／高亮初始化，统一呈现完全权限、放弃改动切换分支、空间移除、提供商删除与技能卸载确认。确认文案和样式由共享组件负责，焦点恢复和动作提交由调用方负责。共享加载动画 `conversation-loading-shimmer` 的关键帧位于顶层，保留原动画参数与减少动态效果覆盖，避免生产 CSS 优化器拒绝嵌套关键帧。

桌面会话搜索通过 `@kite-ai/ui/desktop/session-search` [专用入口](src/desktop/SessionSearch.tsx) 复用搜索面板，桌面 bundle 同步产出 `SessionSearch.js`，不依赖桌面总出口或会话 Markdown。普通 Web 使用本地对话框；Native 的窗口层序和当前目录准入由 [Desktop owner](../../apps/desktop/docs/window-and-navigation.md#侧栏会话搜索) 负责。

公共 Input、Textarea 和 SelectTrigger 通过 [form-control](src/desktop/components/ui/form-control.ts) 共用 `ui-form-control` 标记、字体和 8px 圆角。默认 Button、单行 Input 和 SelectTrigger 的高度统一为 2rem（32px）。删除、移除、卸载、放弃修改和完全访问确认框与单字段命名弹窗共用 `compact-dialog`，最大宽度为 420px，标题下展示操作说明，右上角提供关闭按钮。输入框用占位提示和无障碍名称标明字段，保留必填校验，省略单独的标签和星号。其他居中表单用 `dialog-field` 将可见标签与控件关联，标签为 13px，距控件 7px。必填字段用红色星号标识并设置 `required`，选填字段不加星号。单行输入框圆角为 10px。底部操作按钮靠右排列，取消使用描边，提交使用实色，危险操作保留危险样式。按钮默认高 32px，长文案换行时按内容增高。默认情况下，独立字段与原生文本框沿用[桌面样式](src/desktop/style.css)的 `--field-background`，不画边框和阴影。键盘聚焦时使用 `--field-focus-background`，无效字段优先显示 `--error-background`。

[Input](src/desktop/components/ui/input.tsx) 的 `variant="outline"` 适用于透明描边输入框。常态、聚焦和输入时背景均保持透明，始终使用 `--border` 绘制 1px 内描边，聚焦时不改变描边颜色或粗细。无效字段仍优先显示错误背景。设置侧栏搜索框使用该变体，胶囊圆角与清除按钮的布局由调用方负责。未指定 `variant` 时沿用默认填充样式。

嵌入式编辑器由外层绘制底色，选择菜单顶部的搜索框保持透明。强制颜色模式下使用系统轮廓。公共Select的浮层选项直接消费同一圆角token。右栏表单与底栏沿用RightSidebar背景，容器只提供布局和表单内选择器形态变量，PillSelectTrigger在表单内使用常规圆角。

公共控件自行负责图文对齐：[Select](src/desktop/components/ui/select.tsx)的箭头保持块级、不可收缩的14px图标，选项勾选由Radix `ItemIndicator asChild`直接挂到SVG；[DropdownMenu](src/desktop/components/ui/dropdown-menu.tsx)的单选与复选标记同样消费 `--ui-icon-size` 并在固定图标位中居中，消除行内SVG基线产生的额外高度。胶囊选择器的 `.pill-select-label` 使用 `text-align: start`，在宽控件与长名称截断时仍紧随前置图标；[TabsTrigger](src/desktop/components/ui/tabs.tsx)与[Badge](src/desktop/components/ui/badge.tsx)分别提供6px、4px图文间距。其他按钮、输入与控件行高继续由原组件维护。

桌面的公共按钮、原生样式按钮、确认操作、胶囊选择器和标签触发器复用[按钮标签](src/desktop/components/ui/button-label.tsx)。按钮标签和下拉触发器的值使用完整文字行盒。采用相同字号和行高的控件在同一行内共用文字基线，图标在各自控件内居中。选择器与会话标签在可用宽度内显示省略号，保留中文及英文下伸字形。

桌面[主按钮](src/desktop/styles/shell.css)在指针拖出后仍可能匹配 `:active`。因此 `.primary` 将 `--control-pressed` 设为主按钮底色，避免通用的半透明按下底色与主按钮文字失去对比。键盘聚焦时按住空格键沿用悬停色。[浏览器回归](../../apps/desktop/test/prompt-browser-session.fixture.ts)在技能试用和消息编辑发送按钮上核对拖出、拖回、松开与键盘按下。

标签组采用胶囊圆角时，内部标签的选中底色和焦点轮廓也使用胶囊圆角。 [共享标签样式](src/desktop/style.css)

2026-11-07，Windows x64／Bun1.4.4，`5d39518e1`加本轮公共控件调整：[选择字段](test/isolated/select-field.test.tsx)、[侧栏菜单](test/isolated/desktop-sidebar.test.tsx)、[Native页面](../../apps/desktop/test/isolated/native-new-conversation-dom.test.tsx)、[会话标签](test/isolated/desktop-session-tabs.test.tsx)及[定时任务](test/isolated/scheduled-tasks.test.tsx)五份完整回归155项／2859断言通过，UI／Desktop类型、五文件Biome与生产Vite编译通过。隔离浏览器逐步核实际公共组件和Native页面的深浅主题、中英文、13／14px、210px长名称截断、下拉选择、复选／单选切换、键盘标签切换、输入、Escape及返回会话；下拉与菜单勾选由偏上约2.3px收敛至中心偏差0，主题菜单标记由24px改为14px，胶囊文字沿起始端对齐，前后图标保留完整尺寸。返回后草稿保留，用户与助手消息各一份，浏览器无错误或警告。此为实际组件与生产资产的隔离验证，未重验完整安装版Electron、真实Service或其他平台。本机原始证据已缺失。

2026-11-07，Windows x64／Bun1.4.4，`5d39518e1`加本轮侧栏补修：用户实际截图暴露主要导航10px、空间行4px的间距差及字面偏上，前一轮图标框中心的几何检查未覆盖这两点。生产CSS编译与单文件Biome通过；在普通运行的Kite窗口观察默认与定时任务选中态、返回原会话、空间折叠与重新展开。捕获画面中三行文字左缘由47／47／41px统一为47px；按可见文字像素边界核对，补偿后英文空间名的垂直中心与图标一致，两项中文导航的中心差为0.5个捕获像素。主区原用户／助手消息各一份，原空草稿与展开状态保留。本轮仅修改CSS，复用上述未变组件的155项行为回归与类型结果；该补验覆盖当前Windows普通开发窗口，不代表完整安装或其他平台资格。本机原始证据已缺失。

普通表单的枚举选择共用[SelectField](src/desktop/components/ui/select-field.tsx)，在公共Select上组合受控选项、显式空选项和必填校验；内部值编码只用于控件，回调始终返回原选项值，不因选项重建自动选择或清空草稿。浮层优先挂到当前Dialog，其次当前`.kite-client`，保留主题与嵌套Escape范围；字段值由宿主React状态序列化，不提供原生FormData的name接口。[定向回归](test/isolated/select-field.test.tsx)覆盖清空、必填、任意原值与选项重建。普通Button自行提供焦点环，旧原生按钮兜底避开`data-slot=button`；Button与Popover显式消费主题文字／边框色，表单控件与浮层采用border-box，脱离`.kite-client`的Portal也不依赖浏览器默认文字色或盒模型。Desktop编译扫描UI完整源码，使共享根入口表单的尺寸类同样进入生产CSS。

2026-11-03，Windows x64／Bun1.4.3／Chrome156，普通控件统一使用现有隔离运行器逐文件核49个非TUI UI文件及11个Desktop文件，共60个完整文件通过；覆盖原身份、问答与方案草稿往返、重复提交、未知结果、浏览器操作与注释、提示生命周期、模型设置及定时任务。[方案DOM回归](../../apps/desktop/test/isolated/native-plan-review-dom.test.tsx)按公共选择器更新可见值断言，仍核原反馈、明确模式与准确回执；[问答DOM回归](../../apps/desktop/test/native-questionnaire-dom.test.tsx)按当前手册通过侧栏原会话返回。实际组件与编译样式在隔离浏览器逐步核深浅主题×1280／390px四组44个操作阶段，包括菜单、提交中禁用、失败保留、注释编辑／保存／删除、内层Escape与旧元素失效后的清空；浮层输入不越界、深色按钮可读且页面无异常。另核公共基础及包装按钮的四组键盘焦点过渡，终态仅保留公共3px焦点环。UI／Desktop类型及定向Biome通过。此证据覆盖共享呈现与隔离Native集成，不扩大正式安装版或真实网页业务资格。本机原始证据已缺失。

[共享 Dialog](src/desktop/components/ui/dialog.tsx)的默认关闭控件采用公共 ghost 图标按钮样式及键盘焦点环，并保留 Radix 的关闭和焦点恢复语义。

[公共Tabs](src/desktop/components/ui/tabs.tsx)的TabsTrigger自行清除浏览器默认按钮边框与背景，并继承父层常规文字色；选中与键盘焦点由公共组件呈现。旧原生控件焦点兜底避开`data-slot=tabs-trigger`，避免叠加第二套outline。RightSidebar、会话标签页和模型提供商列仍保留各自已有布局与展示覆盖。2026-11-03，Windows x64／Bun1.4.3／Chrome156，公共筛选页隔离生产CSS核深浅主题×1280／390px四场景共28个操作阶段及无任务状态：鼠标选择、方向键、Home／End、搜索交集、无匹配及清除恢复均保持正确数量与面板关联，无默认按钮边框、重复焦点描边或横向溢出。定时任务、Native页面、会话标签、模型浮层与共享页面五个完整文件67项／752断言，UI类型与定向Biome通过。此范围为共享组件及隔离浏览器，未扩大Native安装发行资格。本机原始证据已缺失。

[Switch](src/desktop/components/ui/switch.tsx)自行管理36×20px轨道、16px滑块和两端2px留白，显式设置border-box、起始对齐及零padding，避免原生button内边距将圆点推偏或推出轨道；开关两态及切换中保持垂直居中，颜色与滑动过渡遵循系统减少动态效果设置。业务层继续只传入受控状态、禁用状态和变更回调。

2026-11-01，Windows x64／Bun1.4.3，Switch内边距修复：模型、联合设置和提供商三个完整文件151项／2021断言，UI／Desktop类型、四文件Biome和文档检查通过。[几何回归](../../apps/desktop/test/session-shell-geometry.fixture.ts)定向执行深浅主题×正常／减少动态效果四场景，核独立开关及实际Native模型浮层中的两态、禁用、点击和Space切换；逐帧检查圆点不越界、垂直居中，动画完成后对应端留白为2px，减少动态效果时轨道和圆点均不执行过渡。浏览器矩形采用0.1px浮点容差，实际Windows开发窗口只读观察原模型浮层，另逐步观察隔离开关点击、键盘切换及中间位置到终态；未改动用户模型启停配置，页面零异常。产品启停与受控提交语义核对保持，不扩大完整安装或其他平台资格。本机原始证据已缺失。

2026-11-01，Windows x64／Bun1.4.3，表单样式归属整理：提供商、模型、联合设置、MCP、Skills、Native页面／菜单、定时任务和SessionPage九个完整文件283项／4257断言，UI／Desktop类型、九文件Biome、文档结构／影响、测试归属及边界检查通过。[现有隔离入口](../../apps/desktop/test/session-shell-browser-runner.fixture.ts)的[组件样式与几何函数](../../apps/desktop/test/session-shell-geometry.fixture.ts)定向执行12组：深浅主题下，脱离设置页的三类控件在正常、无效、禁用及键盘焦点时保持相同外观，禁用和输入／选择语义有效；另外十组右栏共1969帧核对边界、滚动、统一宽度及草稿恢复。实际逐步观察独立组件输入／选择／焦点，以及Native设置长表单输入、MCP校验从名称错误转到地址错误时的边框和焦点恢复，页面零异常。产品样式承诺核对保持；完整会话视觉段沿用[Native owner已记录的限制](../../apps/desktop/docs/input-and-startup.md#复用原桌面展示层)，此项不取得安装版或其他平台资格。本机原始证据已缺失。

[RightSidebar](src/desktop/RightSidebar.tsx)导出的 `RIGHT_SIDEBAR_FORM_DEFAULT_WIDTH` 定义420px默认宽度。会话两侧栏及轨迹详情的可调宽分隔线在悬停、拖动和键盘聚焦时整条高亮。悬停绘制以分栏库的指针状态为准，嵌入预览接管指针时沿离开处理清除高亮。Desktop 入口导出[公共分栏组件](src/desktop/components/ui/resizable.tsx)供变更页复用，宿主指定排版方向、尺寸约束和分隔线名称。

项目侧栏和会话详情栏的方向键调宽控件各有独立的无障碍名称。未启用 `browserStartTools` 的宿主中，`SessionPage` 将浏览、变更和执行轨迹按打开顺序排列在右栏，面板组合变化时均分可用高度，可拖动相邻面板的分隔线，也可在分隔线上用方向键调整高度。同一组面板保留手动调整的比例。每个入口独立切换，保留其他面板的节点与读取。[浏览器工具栏](src/desktop/SessionTabs.tsx)接收 Desktop 提供的地址错误并关联到输入字段。

选中有准确派发身份的子详情时，已打开的详情栏为它保留槽位。可用空间满足最小分栏要求时，仍为零宽的详情栏按既有最小宽度分配；已保存的分栏宽度优先。Desktop 原生宿主根据实际槽位及其祖先容器的几何变化完成显示交接。较早的折叠回调到达时，子槽位保持挂载。[侧栏布局回归](test/isolated/desktop-changes-layout.test.tsx)

Desktop 入口导出公共 shadcn Input、Textarea、Select 和 Switch 供 Native 设置复用。变更页搜索使用公共 Command 的输入、结果和键盘选择，并复用文件树的类型图标。[File Tree](src/desktop/components/ui/file-tree.tsx)沿用 [shadcn AI Elements File Tree](https://ui.shadcn.com/docs/ai-elements/base/file-tree)的组合方式，目录复用公共 Collapsible，文件行复用公共 Button。共享组件负责目录组、展开语义和图标。文件按 Material Icon Theme 的路径和文件名、最长后缀顺序匹配；目录按路径／名称和展开状态匹配，浅色主题采用上游提供的变体。未知类型使用通用图标。[共享资源构建](scripts/desktop-file-icon-assets.ts)从锁定依赖复制 SVG 和 MIT 许可证到 renderer 页面同级的 `file-tree-icons/`。调用方提供可见项、焦点、选择状态和行尾内容。办公文件预览在宿主 DOM 使用公共 shadcn Select。交付图片的独立透明浮层通过 `@kite-ai/ui/desktop/select` 加载同一组件。Select使用Radix触发器、选项和可指定容器的Portal，Switch保留受控的`checked`／`onCheckedChange`及无障碍语义；共享样式的旧设置按钮兜底避开带`data-slot`的公共组件，防止覆盖开关几何和状态底色。`SessionPage`导出的`NAVIGATION_MIN_WIDTH`同时提供设置导航宽度，数值只在共享布局中维护。定时任务弹窗和Native配置表单共用`.right-sidebar-editor`、`-body`、`-footer`结构：标题和底栏固定，中段收缩并独立滚动，内容与底栏留白分别为12px和8px／12px；正文也是绝对定位辅助控件的包含块，隐藏表单控件不撑开外层栏体。设置页的布局与实际验证归[Desktop owner](../../apps/desktop/docs/input-and-startup.md#复用原桌面展示层)。

新增Select沿现有Dialog的Radix依赖族锁定版本，共用DismissableLayer与FocusScope，避免嵌套菜单的Escape同时关闭父层；更新依赖时须保留该嵌套交互回归。Native的选择器组合仅提交当前选项中的值，条件选项重建时隐藏表单控件的空值通知不会清空已选的凭据处理方式。

共享 [QueuedMessages](src/desktop/QueuedMessages.tsx) 只在宿主提供 `onSteer` 时显示每条“引导发送”，`steerable` 与 pending 门禁决定可操作性；它只返回准确原 ID，不自行撤回、发送、改变当前 Run 或消费草稿。普通 Native 发送先排队，实际原子转换、原回执与前台工具等待由 [Native owner](../../apps/desktop/docs/session-controls.md#原运行中消息队列)和 Agent 负责。[队列组件回归](test/isolated/desktop-queued-messages.test.tsx)核显式点击、禁用和保留原条目；Main 成功核实后才由宿主更新。

队列行按预览和操作按钮的实际高度排版。列表达到高度上限后滚动，各行保留自身高度，操作按钮沿每行完整显示。

桌面会话的正文阅读列与底部输入区通过[共享样式](src/desktop/style.css)统一采用 740px 最大宽度，水平居中；可用空间不足时继续随容器缩小。滚动条探针和消息视口均设置 `scrollbar-gutter: stable`，避免使用覆盖式滚动条时探针漏算正文预留宽度。“回到最新消息”的覆盖层与正文视口共用内边距、滚动条预留和环境信息占位，保持按钮中心对齐；按钮采用圆形、浅阴影与不透出正文的悬停底色。会话容器建立独立层叠上下文，正文为0层，置底覆盖层为1层，仍位于外部环境卡及弹层之下；图标复用会话忙碌事实，活动时为三点跳动，静态时为向下箭头。主页面与 Native 设置页共用导航列表、分组标题和行组件。空间、会话和设置分类共用 32px 行高、14px 字号、圆角和常规文字色 `--navigation-foreground`，会话行保留目录缩进，标题与状态图标之间留 4px。空间分组、展开更多、会话空状态和重试入口也沿用该文字色。共享导航行和空间、会话整行使用同一套导航底色。普通行悬停和按下使用 `--control-hover`。当前项使用 `--control-selected` 和 `--foreground`，切换前后字重不变。鼠标移开后，当前项仍保留高亮。定时任务右侧编辑面板开合时仍保持选中底色。`SessionPage` 根据实际页面标记新对话或定时任务；新对话选定的项目 ID 匹配当前空间目录时，通过 `selectedWorkspace` 将唯一选中语义标记在空间按钮，并由整行 `.space-heading.selected` 显示导航选中底色，将当前页标记放在对应空间而不是“新对话”。未选项目或目录中已无对应空间时仍标记“新对话”；项目切换、读取忙碌与空间折叠不改变这套归属。这些页面打开时不同时高亮宿主保留的旧会话，返回会话后恢复对应项。Native 设置分类的当前页标记与键盘焦点由[Desktop owner](../../apps/desktop/docs/input-and-startup.md#交互状态与透明材质)维护。

2026-10-25，Windows x64／Bun1.4.3，`b31d05415` 加本轮工作树，重新打开新对话往返抖动：复查时文档已记录统一占位，但负责源码仍为挂载后测量滚动条、固定环境卡基础留白的旧实现；此前临时浏览器证据不适用于该源码。现补齐首帧CSS轨道预留、28／20／12px响应式留白，回到最新消息的覆盖层也显式沿相同轨道占位，不再额外建立原生滚动条预留。[原浏览器runner](../../apps/desktop/test/session-shell-browser-runner.fixture.ts)接入[持久几何回归](../../apps/desktop/test/session-shell-geometry.fixture.ts)，原隔离bridge可显式提供首Run封存协议与40段长正文，普通DOM消费者的原夹具输入保持。修复前新增回归实际复现按钮对齐失败；修复后单独执行完整几何段：Chrome155深浅主题、500／800／1440／1920px八组，包含选择等待、模型准备、历史读取、完成、上翻和缓存返回，1446帧的输入区横纵位置、宽高及消息列对齐保持；两份草稿保留，返回后准确恢复80px阅读位置，无重复输入区和浏览器异常。原[侧栏](test/isolated/desktop-sidebar.test.tsx)与[滚动](test/isolated/desktop-conversation-scroll.test.tsx)逐文件10项／1100断言、UI／Desktop类型检查、定向Biome、测试归属与文档检查通过。未重跑原shell runner其余200次切换段、真实Service／模型或完整安装版Electron；保留既有嵌套关键帧编译提示。

侧栏会话运行中与普通执行等待的 `Spinner` 在[共享样式](src/desktop/style.css)中与空间编辑／更多图标共用14px尺寸；悬停会话行时将运行图标移出布局并隐藏，给行内操作让位。指针离开后仍与其他运行中的会话共用旋转相位。[SessionList](src/desktop/Sidebar.tsx)在会话顺序变化时于绘制前重新对齐动画，保留原行和图标节点。2026-10-25，Windows x64／Chrome155，实际Sidebar与生产编译CSS的隔离浏览器在深浅主题、1280／500px四组场景逐步核悬停、持续旋转、运行→空闲→运行：loading与编辑图标均为14×14px，状态切换保留32px行高与原行宽，页面无横向溢出或浏览器异常。定向Biome与文档检查通过；本轮仅调整局部样式，未重验完整安装版Electron。

2026-10-23，Windows x64／Bun1.4.3，`5c28cd1fd` 加本轮样式工作树：逐文件运行 `bun test ./packages/ui/test/isolated/desktop-conversation-scroll.test.tsx` 与 `bun test ./packages/ui/test/isolated/desktop-sidebar.test.tsx`，6项／885断言通过；UI／Desktop typecheck、定向 Biome、文档检查通过。实际 SessionPage／Conversation 与生产编译 CSS 在隔离浏览器中逐步核对上翻、内容追加、运行到静态、回到底部恢复跟随、环境信息展开／收起及侧栏悬停／选中；1280／1600px 和390px、深浅主题下按钮32px且与正文中心误差小于0.01px，窄屏无横向溢出，追加保留手动阅读位置。该轮侧栏与设置分类计算样式均为零过渡，选中项移开后透明；当前侧栏选中底色已按上文要求恢复，下文新证据覆盖此变化。圆形与层级调整后补验深浅主题、活动／静态、悬停及点击：32px按钮的圆角为50%，浅阴影为2px／8px／14%，覆盖层1高于正文0且限定在会话层叠上下文；正文重叠区域命中原按钮，悬停底色不透明，点击后隐藏按钮并到达底部。未重验完整 Electron 安装版；保留既有加载动画的嵌套关键帧编译提示。

2026-10-25，Windows x64／Bun1.4.3，新对话空间高亮：原[侧栏回归](test/isolated/desktop-sidebar.test.tsx)整文件7项／281断言通过，覆盖未选项目、两个项目间切换、读取忙碌、目录目标失效、定时任务及返回旧会话，始终只有一个选中项。UI／Desktop类型检查通过；实际 SessionPage、Sidebar、项目选择器与编译 CSS 在隔离浏览器中逐步核对选择ToDesk→切换Kite→折叠空间→定时任务→返回旧会话，高亮随目标转移，鼠标移开后保留，折叠不丢失选中态，草稿保持；未重验完整安装版Electron。

2026-10-23，侧栏选中底色恢复：现有[侧栏 DOM 回归](test/isolated/desktop-sidebar.test.tsx)增加页面往返与保留旧会话不重复选中的断言，整文件6项／251断言通过，UI／Desktop类型检查通过。隔离浏览器加载实际 SessionPage、Sidebar 和生产编译 CSS，逐步点击定时任务、新对话及两个会话，再移开鼠标；深浅主题、1200／540px共16次切换始终只有一个选中项，底色与原悬停一致，文字颜色／字重不变且过渡为0s；键盘Enter激活与浏览器零异常通过。此证据覆盖共享页面展示，不代替完整Electron／Service或原生材质验收。

[公共 Button](src/desktop/components/ui/button.tsx)按[桌面规范](../../docs/handbook/clients/desktop/README.md)提供 `icon-xs/icon-sm/icon/icon-lg` 四档，消费[共享样式](src/desktop/style.css)的 `--icon-button-size-*`、`--icon-button-size` 与公共 `--button-radius`；各档显式取消 padding、内部 gap 和最小高度叠加，使用居中图标形成固定留白。普通SVG默认消费`--ui-icon-size:14px`，Button、菜单、Command、Spinner及Trace／Marker沿同一变量；原16px的工具／轮次箭头、输入操作及菜单局部覆盖同步调整，按钮点击区域和图标轨道容器尺寸保持，原独立的大图标按用途保留。文字按钮的 padding／min-height 规则排除所有 `icon*` 尺寸，包装 Button、设置、审批及结果区域保持同一几何规则。输入区和侧栏切换使用32px标准档，标签关闭、审批翻页和代码复制使用24px紧凑档，移除相关局部尺寸与图标覆盖。

桌面端的 AI 功能使用 Hugeicons 免费包和自绘图标。侧栏与详情共用对应的功能图形，网页搜索和网页读取使用不同图形。[插件目录图标](src/desktop/StoreIcon.tsx)由 UI 包提供，宿主按分类选用。文件类型、品牌、置顶状态和运行中动画沿用各自的图标。

技能卡片、详情、设置、引用和工具行共用[单色三层折纸图标](src/desktop/skill-icon.ts)，不随技能来源或启用状态变化。卡片和列表使用导航前景色，图标背景透明。加载技能时，工具行里只有最上层轻微抬起再落下。应用分类「文档与知识库」保留原有图标。

[SettingsNavigationIcon](src/desktop/SettingsNavigationIcon.tsx)使用 Hugeicons 免费线性图标，主侧栏设置入口使用齿轮，设置页按常规、外观、模型与推理、工具与能力、执行环境、模型提供商、网络与安全分别使用滑杆、明暗对比、AI 大脑、工具组合、AI 编程、AI 云和 AI 安全图标。导航图标统一标记`data-icon="inline-start"`与`aria-hidden`；宿主沿共享14px尺寸变量控制布局，图标不增加Tab停靠或业务行为。

Desktop入口导出现有[Popover](src/desktop/components/ui/popover.tsx)的 Root、Content 与 Trigger，供宿主组合按钮锚定浮层；Content可选 `container` 转交原Radix Portal，未指定时仍沿原body目标。Native设置将浮层挂在当前设置Dialog内，保留主题和焦点范围并避开卡片／滚动区裁剪；浮层状态和配置操作仍归宿主。

[MessageCopyButton](src/desktop/MessageCopyButton.tsx)中的桌面消息栏复制、编辑和分支图标及加载指示器均为13px。按钮每侧内边距按图标尺寸的一半向下取整，当前为6px，按钮为25px，圆角8px。首个回复图标按同一内边距与正文对齐，切换状态时尺寸不变。`--control-gap: 4px` 统一控制按钮与时间的横向间距，`--message-meta-offset: 2px` 保留用户气泡／Agent正文到信息栏的垂直间距；含信息栏的消息保留 `28 + 2 + 8 = 38px` 底部空间，确保工具栏与下一条消息至少间隔8px。已确认最终回复的信息栏直接显示，空闲的复制和分叉按钮用较淡的主题色，悬停和键盘聚焦时使用前景色。共享全文阅读器在绘制前交付当前已核实正文，复制按钮与完整正文同帧出现。用户消息的信息栏在悬停或键盘聚焦时显示。复制仍使用原文及现有准入条件。

[Conversation](src/desktop/Conversation.tsx)的 `.message-meta` 将复制与时间放在正文下方同一行，用户消息反向排列为时间在左、复制在右。渲染按真实位置区分独立消息、Turn 过程和轮次结果。首条输入、用户引导及符合复制资格的最终回复使用信息栏。过程内的非用户正文和子 Agent 结果通知没有信息栏，也不为它留空。点击复制直接写入原文。信息栏使用 `user-select: none`，聊天全选寻找正文端点时同样排除它。[时间格式](src/desktop/message-time.ts)只接宿主 `Message.createdAtMs`，按本地日历区分当天、昨天、本年日期和其他年份；不以24小时差推断昨天，完整 `time` 语义保留 ISO instant、秒与原时刻 UTC 偏移。悬停／聚焦消息重新计算日期标签；缺失或无效时间保持未知，不调用当前时间补造来源。格式回归见[日期边界](test/desktop-message-time.test.ts)，复制与全选回归沿原[消息复制文件](test/isolated/desktop-message-copy.test.tsx)。

桌面轮次的正文可先于 Run 终态保存。回复的信息栏随最终回复资格一起显示，正文先保存时悬停也不会提前出现单独的时间。历史最终回复的信息栏也保持可见。[浏览器回归](../../apps/desktop/test/history-isolation-browser.fixture.ts)分开投递这两个状态，并在新一轮输出期间核对旧消息、工具和附件列表的渲染次数。编辑按钮独立更新禁用状态，迟到的文件只更新所属轮次。

2026-10-23，macOS／Bun1.4.2：消息复制、轮次过程、Agent 邮件与 Native transcript DOM 四个完整文件31项／1800断言通过，UI／Desktop typecheck、格式及边界检查通过。实际 SessionPage／Conversation 与生产编译 CSS 在隔离浏览器的深浅主题、1280／390px四组场景中逐步核悬停、聚焦、流式到完成、折叠展开及冷重挂；原信息栏28px高度与38px预留可复现，修复后过程中间正文和 Agent 邮件不生成信息栏，首条输入、引导及最终回复通过浏览器 Clipboard API 写入和读回的原文一致。268条布局／复制观察和补充长历史136条观察没有额外信息栏误现、横向溢出或页面错误；上翻阅读期间追加和完成均保持400px位置。夹具不读取用户 Store、不启用生产诊断；未重验完整安装版 Electron 或 Native 系统剪贴板。本机原始证据已缺失。

2026-10-23，Windows x64／Bun1.4.3，`de498789b` 加本轮工作树：逐文件执行 `bun test ./<原测试路径>`，原[消息复制](test/isolated/desktop-message-copy.test.tsx)、[代码复制](test/isolated/desktop-code-block.test.tsx)、[侧栏](test/isolated/desktop-sidebar.test.tsx)、[标签页](test/isolated/desktop-session-tabs.test.tsx)、[排队消息](test/isolated/desktop-queued-messages.test.tsx)及[输入框](test/isolated/prompt-editor.test.tsx)六个完整文件27项／427断言通过，UI／Desktop typecheck 与定向 Biome 通过。Chrome155.0.8059.85 的隔离浏览器在基础／包装 Button、设置、审批和结果区域核22个图标控件；实际 SessionPage 配合生产编译 CSS 在深浅主题、1280／390px四组场景逐步核悬停、复制成功、复制失败和聚焦。按钮28px／图标16px，工具栏内4px、正文下方2px，下一条消息至少保留8px，反馈不引起尺寸或位置跳变，无横向溢出和页面错误。夹具只使用模拟回调，不读用户数据，未重验完整安装版 Electron。

2026-10-23，Windows x64／Chrome155、当前生产 Conversation／Native 消息适配及编译 CSS，在深浅主题、1280／390px、Asia/Shanghai 固定日历下核四组操作：观察用户与 Agent 的时间位置、当天／昨天／本年／跨年及未知显示、原输入接管、复制成功／失败、流式追加和完成、重挂载历史、跨午夜再次悬停。时间和消息保持一份，较晚业务消息不覆盖原输入时间；正文实际增高时保留手动20px阅读位置，复制与全选不含信息栏，控件与下一条消息保留至少6px，无横向溢出或页面错误。日期格式另以 America/New_York 跑过夏令时与闰日断言；原消息复制3项／52断言通过。UI／Desktop 类型检查、生成 API、边界与文档检查通过。此为隔离组件与真实协议的分层证据，未重验完整安装版 Electron；保留既有嵌套 `@keyframes` 编译提示。

2026-10-23，Windows x64／Chrome 155，实际 Conversation 与生产编译 CSS 在深浅主题、1280／390px 四组隔离浏览器检查中通过：逐步观察悬停→复制成功、复制失败及键盘聚焦，按钮始终 32px、图标 16px、圆角 8px，最终回复按钮与下一条消息保留 6px 间距，无横向溢出或页面错误。原[消息复制回归](test/isolated/desktop-message-copy.test.tsx)3项／48断言和 UI typecheck 通过；未重验完整安装版 Electron。

桌面 [共享样式](src/desktop/style.css)的项目添加按钮与行内编辑按钮使用透明背景和图标变色反馈。普通字段的键盘焦点底色遵循宿主根元素的 `data-input-modality`。Dialog／Sheet 关闭按钮使用 `focus-visible` 提示；Native 的统一鼠标／键盘判定和窗口验证由 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#复用原桌面展示层)负责。

[Sidebar](src/desktop/Sidebar.tsx) 的「项目」标题旁常驻搜索会话和添加项目入口，两个入口共用 `ghost`／`icon-sm` 公共按钮。目录选择等待及其他写入期间，添加按钮原位常显并沿用原禁用条件。项目行的新对话和更多由独立的 `.sidebar-actions` 容器负责显隐，操作区在行尾留 4px。父容器隐藏时，子按钮样式或选择器优先级变化均不会使其显现。项目操作在行内聚焦时显示。右键项目行可在指针位置打开同一个更多菜单。项目行的操作图标默认使用次级文字色，仅指针下的按钮使用前景色。键盘聚焦沿用焦点提示。禁用沿用公共按钮的透明度。父容器保留布局与键盘访问，禁用和业务串行门禁仍由原按钮及宿主执行。[默认浏览器回归](../../apps/desktop/test/isolated/sidebar-actions-browser.test.ts)构建生产 CSS 并通过原 Native 处理函数覆盖标题按钮常驻与样式一致、目录选择等待／取消、发送等待／未知回执恢复、逐帧显隐、DOM 身份、Tab、菜单和触屏；同时强制将按钮设为 `opacity:.65!important`，验证父层仍能保持隐藏。它进入默认测试和 Required unit；[测试准备](../../tests/README.md#侧栏显隐浏览器回归)说明浏览器依赖。

键盘聚焦会话行时，焦点框沿整行内缘显示。鼠标移开会话行后，即使会话菜单仍打开，行尾也会按当前状态恢复。无障碍描述随会话状态更新。默认浏览器回归覆盖深浅主题的会话行悬停、菜单开关、焦点回归与运行状态。

Native 以宿主投影启用 [Sidebar](src/desktop/Sidebar.tsx) 的同级置顶、分区、项目和「不关联项目」组。标记为 `projectless` 的工作区在项目列表外独立收展，保留新建会话入口和原有会话分页。各组共用折叠标题，箭头紧跟标题。[目录样式](src/desktop/styles/sidebar-and-schedules.css)将原有标题和操作按钮限制在各组内吸顶，滚动视口为键盘定位预留标题高度。列表内容在吸顶标题下缘按滚动位置裁切，标题保留原有侧栏材质。悬停、按下和聚焦时背景透明，键盘焦点以轮廓标示。各组及单个项目的会话列表复用同一高度过渡，系统启用减少动态效果时直接切换。收起时立即禁用内容交互并保留节点。项目栏收起时标题旁的操作仍可用，展开后恢复先前的项目收展状态。会话行采用同一个展示组件，置顶优先于分区归属，组织组消费已经核实的完整目录，项目继续按未分组的会话做分页展示。会话行尾的图钉是独立于会话导航的按钮，与右键菜单共用置顶操作。两种图钉在行悬停或获得键盘焦点时显示，隐藏时退出行内布局。未置顶使用空心图钉，已置顶使用实心图钉。置顶分组沿用相同的行尾悬停行为。等待宿主确认时禁用图钉，失败后恢复可用。右键和 Shift+F10 在 macOS 桌面端共用系统菜单，其他客户端沿用 Radix 菜单。会话菜单的「分区」子菜单包含添加分区、移动到已有分区和适用时的移出分区。当前分区勾选且禁用。创建分支和复制为 Markdown 保留在主菜单。菜单定位采用会话行范围，关闭后焦点回到会话行。行移动后用会话身份恢复操作焦点，前一菜单的异步关闭不会夺走后一菜单的焦点。目录及持久化归 [Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-会话管理与分支)。共享行为由[侧栏 DOM 回归](test/isolated/desktop-sidebar-render.test.tsx)与[生产 CSS 浏览器回归](../../apps/desktop/test/isolated/sidebar-actions-browser.test.ts)覆盖。

自定义分区标题在鼠标悬停或键盘聚焦时显示「…」，触屏常显。右键分区标题可在指针位置打开同一个更多菜单，标题点击继续控制收展。分区收起时仍可管理，批量已读的可用状态按会话归属计算，并纳入另行显示的置顶会话。改名以稳定的分区 ID 更新内容并保留收展状态，移除按确认后的宿主投影解除归属。

侧栏底部通过 SidebarNavigationAction 显示齿轮与「设置」文字。底部容器的 1px 上边框横贯侧栏并使用共享边框色，容器内的按钮与其他导航项在水平方向上对齐。点击整行直接打开设置，主题选择由 Native 的外观设置负责。主要导航与空间名称统一采用14px图标、10px图文间距与相同文字起点；标签使用 20px 行高，按钮为 32px 高。主要导航沿用公共按钮的文字基线和图标居中规则。空间行内操作按宿主能力展示，图标固定为14px，采用紧凑 `icon-xs` 按钮；点击区域为24×32px，行内不额外添加按钮间隙。更多弹层使用 `.sidebar-menu`，向下展开并左对齐触发按钮。沿项目选择器使用 13px 字号、18px 行高、28px 选项高度与 4px／8px 上下／左右内边距。弹层宽度随内容调整，最小160px、最大240px并受窗口留白限制。移除空间使用正常文字色，只有选择该菜单项才调用原Workspace ID的移除回调；打开或取消菜单不提交移除。空间提示与更多菜单由所在行的展示状态互斥；打开菜单立即关闭并卸载提示内容，避免提示退出动画与菜单重叠，菜单打开期间不再显示该空间提示。关闭菜单后继续抑制提示，焦点回归、同一行内点击或移动均不重开；鼠标离开空间行并重新进入后才恢复原提示行为。菜单打开期间通过所在行的 `data-menu-active` 保持空间行与行内操作按钮可见。关闭菜单时立即撤销该标记；`onCloseAutoFocus` 统一读取所在行的真实 `:hover`，鼠标在行外就取消触发器焦点回归，行内操作按钮直接隐藏；鼠标仍在行内才允许原焦点回归，由悬停维持按钮可见。Esc与鼠标关闭遵循同一规则，不保留输入方式分支或延迟隐藏。忙碌时触发器与移除项均禁用，Esc沿Radix关闭，焦点是否返回遵循同一悬停条件。空间行内操作的显隐归父容器，禁用前后均按悬停／`focus-within` 显示，触屏沿原媒体查询常显。子按钮禁用仍阻止点击和指针事件；忙碌本身不改变父层显隐。Composer 的 `sending` 仅表达实际输入提交，普通权限／管理操作通过各自忙碌状态及 `disabled` 门禁表达。

2026-10-25，Windows x64／Bun1.4.3：原[侧栏回归](test/isolated/desktop-sidebar.test.tsx)8项／296断言和Native新对话整文件82项／1668断言通过，覆盖更多菜单零提前移除、忙碌禁用、准确空间ID、原unknown查询，以及关闭后焦点与行内指针移动不重开提示、离行再悬停恢复；UI／Desktop类型检查通过。实际NativeDesktop／Sidebar与编译CSS逐步观察点击行→更多→Escape、键盘Enter→Escape及重新打开，移除项只出现在菜单中，鼠标仍在空间行内时，键盘关闭后焦点回到原更多按钮，菜单打开不折叠空间或改变项目选择。菜单排版补验中，实际更多与个人工作区弹层左边缘到触发器误差均为0px，所有选项字号13px／行高18px／高28px，主题标题13px；移除文字与图标在深浅主题均为原前景色。浮层互斥补验先聚焦显示空间提示→打开更多（1菜单／0提示）→Escape或鼠标点击原触发器关闭（0菜单／0提示），同一行内点击并聚焦仍为0提示；移到正文再返回空间行并聚焦后恢复1提示，页面无错误。原Electron后台与跨版本夹具已同步新入口；本轮未重验完整安装版或原生确认窗口。

同日按统一悬停规则补验：实际NativeDesktop／Sidebar与生产CSS在隔离浏览器中逐帧观察，鼠标在行外按Esc关闭后65帧中两个按钮透明度均始终为0，焦点未回到空间行，空间提示保持隐藏；鼠标仍在行内按Esc关闭的66帧中两个按钮透明度始终为1，焦点正常回归，没有闪隐。侧栏整文件8项／312断言覆盖Esc及指针在行外关闭不回焦点、按钮节点保留及提示重新悬停恢复，Native空间移除定向2项／32断言、UI／Desktop类型检查通过；未重验完整安装版。

Composer 在原停止按钮内使用 Hugeicons `StopIcon` 的实心方块，填充继承按钮前景色、无描边；圆形按钮继续沿原主题配色。发送中、活动任务、停止等待、运行中引导及原回调和禁用条件保持。

附件移除按钮由[共享样式](src/desktop/style.css)单独设为常显的 24px 深色圆底、白色图标、浅色描边和阴影，不依赖缩略图颜色或主题背景；悬停／按下保留实色底，键盘聚焦使用明暗双层提示，普通文件和图片共用。

输入区附件列表取消 Attachment 容器的 `:focus-within` 外圈高亮。移除与图片预览按钮各自显示 `:focus-visible` 提示，可用[独立附件窗口](../../apps/desktop/test/input-attachments-browser-runner.fixture.ts)核对。

用户消息由 [Conversation](src/desktop/Conversation.tsx) 分为宿主 `renderMessageAttachments` 附件插槽和 `.user-message-body` 正文气泡，时间／复制继续属于同一原消息；空正文不保留气泡。普通用户的Markdown正文由`PromptMarkdown`默认限制在约360px气泡内，短窗口按半个视口收敛；超出时在裁切上限内按文字实际排版保留完整行，气泡底部单独显示“展开”，展开后可在底部收起。只裁切展示，完整源文、全文复制、附件和发送失败／结果未知提示保留；短消息不显示折叠按钮。CSS先限制高度，再在布局阶段及内容／窗口尺寸变化时判断溢出，避免先显示全文后收起；活动页才保留观察，暂停时按钮不可用。手动选择沿同一消息节点保留，历史接管和缓存返回不重置，冷重开默认收起。键盘聚焦裁切区内的链接或代码操作时展开并定位，收起后保持按钮可见。`SessionPage` 透传附件插槽，Agent 内容和工具不消费它。[MessageAttachments](src/desktop/MessageAttachments.tsx) 使用 [shadcn AttachmentGroup](src/desktop/components/ui/attachment.tsx) 的横向滚动、吸附与边缘渐隐，按实际宽度决定附件总数和前后按钮，读取或缓存资格不由滚动控件授予。尺寸／数量变化重新测量，滚动只更新端点按钮；隐藏缓存暂停观察，恢复重新测量。导航文字不进入聊天全选。[AttachmentFileCard](src/desktop/AttachmentFileCard.tsx) 与 Native 图片共用 Attachment／Media／Title，草稿和用户消息的附件卡片统一为100 × 80px，预览区填满剩余空间，错误提示可撑高整行，仅图片隐藏文件名行，其他文件名使用12px字号。卡片间隔8px。shadcn 源码仅调整本地导入，使用已有 Radix Slot、Button 和样式工具，不增加依赖。输入区沿原移除与选择流程。

[Conversation](src/desktop/Conversation.tsx)将宿主提供的空回复 `model_connection` 消息放在所属 Turn，共用 Trace 行组件和原阅读位置。宿主确认回复重试耗尽并提供可读原因时，[ModelConnection](src/desktop/ModelConnection.tsx)显示详情折叠按钮。同一用户轮次的网络重连共用一条消息。`turnId` 固定在首次重连所属的执行段，`modelReconnectTurnId` 指向最近一次重连所属的执行段。自动汇总接续该轮时，图标和扫光跟随当前执行资格，原行保留展开状态。该行使用 [Wi-Fi 图标](src/desktop/tool-glyphs.tsx)。当前重连行的标题沿用 Trace 扫光，三道信号弧线按[工具图标关键帧](src/desktop/tool-icon-motion.ts)依次亮起。上次失败的说明默认收起，展开或缺少说明时动效规则相同。重连原因不替代轮次终态提示。重连期间原轮次保留进行中但省略其计时。普通网络重连的展示事实归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#普通客户端与测试诊断)。会话执行异常由 [TurnFailure](src/desktop/TurnFailure.tsx) 使用公共 [Alert](src/desktop/components/ui/alert.tsx)，以中性圆形信息图标、细边框和说明正文表达原因与建议，无障碍名称保留准确摘要。[诊断回归](test/desktop-diagnostics.test.tsx)核普通开发与正式客户端的内部诊断门禁。

同一条回复等候最终回执时，若执行权短暂未核实，轮次摘要立即停止计时和实时播报，已有的计时读数最多保留 120ms，缺少已核实读数时立即显示普通过程标题。回执先到时直接切换到已核实用时，持续未核实时恢复普通过程标题。轮次摘要在进行中沿用当前阶段文字，结束后显示已核实用时，缺少可靠时间时显示“用时未知”。摘要不按失败、停止、中断或恢复状态着色。桌面端的[会话分组](src/desktop/conversation/use-conversation-rows.ts)按原 Run 核对可见输出。只有用户输入、引导、临时占位、重连或异常说明的失败、中断及停止轮次，[展示层](src/desktop/conversation/use-conversation-projection.tsx)省略整个计时标题，保留原提示、文件和恢复操作。正文、公开思考或工具等记录补齐时恢复对应的用时。真实`data-turn-status`、取消／恢复资格及过程内错误保持，失败细节仍可展开阅读。有准确 `turnId` 的 `turn_failure` 显示在原轮次的处理过程内。失败、异常中断和主动停止的轮次始终展开处理过程，实时结算及重开均如此，已保存的最终回复或旧折叠选择也不会改变结果。其用时为静态文本，工具和空回复详情仍可独立展开。成功轮次在没有阅读选择的情况下冷开默认收起。外层过程不设高度上限，轮次终态以已核实记录为准。冷读与原时间身份沿原合同。过程内的临时说明卡由宿主按本次会话阅读呈现。撤下说明卡后沿用原终态，空的轮次容器不占位置。空回复行沿原顺序显示，收起轮次处理过程后仍可直接阅读。失败详情可独立展开。没有 Turn 的原输入拒绝通过 Native 的 Toast 提示。会话正文中的失败以原 Turn 为依据。首条输入、明确最终回复及独立 Agent 结果仍按原业务边界显示；[过程回归](test/desktop-reasoning-turns.test.tsx)和[Native 投影回归](../../apps/desktop/test/isolated/native-transcript-dom.test.tsx)核失败正文的过程归属与冷重开。

已核实的子 Agent 自动汇总读取宿主提供的持久用户 Turn ID，并按保存顺序接续该轮。存在间隔时，汇总段留在原位置并保留其所属轮次。缺少归属的汇总在保存位置单独展示，确认关联后才合并同轮相邻记录。结果通知位于这段汇总的过程和正文之前，展开可进入实际接纳的派发。自动汇总的活动状态单行显示用时，思考链和工具详情沿原消息身份独立折叠。确认汇总接续后，原回复即移除复制和时间节点及占位，持久通知尚未读到时不单独展示空轮。最新接续段有已核实的完整终稿时，由它提供末尾复制栏。汇总取消、失败或中断且没有完整新终稿时，同一用户轮最新一段已交付回复恢复原复制按钮和时间，冷读适用相同规则。普通续段依既有相邻与跳转规则呈现。[续段过程回归](test/desktop-reasoning-turns.test.tsx)

2026-11-05，Windows x64／Bun1.4.4，轮次摘要调整通过过程、响应、投影、阅读滚动及Native轮次五文件69项／2174断言，UI／Desktop类型和定向Biome通过。隔离生产组件与编译CSS逐步观察执行中→失败收起→展开真实原因→停止／中断／成功→冷重挂及深浅主题；各终态只显示“用时38秒”，实际终态仍分别保留，失败正文仍在原过程内。摘要深色computed color为`rgb(181,181,181)`，浅色为`rgb(102,102,102)`，无状态红色、重复摘要或过程外失败正文。临时入口沿原过程审查夹具；不代表完整Electron安装制品或其他平台验收。本机原始证据已缺失。

2026-11-05，后续异常展示调整：Alert／轮次／新会话／Native投影六个完整文件152项／3240断言，另阅读滚动与Agent活动两文件4项／2038断言通过，UI／Desktop类型、定向Biome、边界及测试归属通过。隔离生产组件页面沿同一原轮逐步核活动→未知异常Alert、明确项目说明读取失败、中断保aborted、手动收起、冷重挂默认展开、正常最终回复默认收起和深浅主题。60项过程实际高度2343.875px，外层max-height为none，使用原会话滚动；手动上翻后主题切换scrollTop前后均为1159.333374px。普通异常只有一份Alert且不带message类，不含旧消息保留提示、原因码或日志；临时入口沿原轮次审查夹具。不证明完整Electron安装制品、真实模型故障或其他平台；本次不改变模型重连、执行或恢复协议。本机原始证据已缺失。

2026-11-05，按用户参考图进一步调整Alert外观并移除可见标题：普通异常只保留20px圆形信息图标和详细文本，16px内边距／圆角，沿主题background、border和中性文字，诊断制品的原技术详情门禁保持。诊断／轮次／Native三个完整文件35项／699断言、UI／Desktop类型及定向Biome通过。隔离生产组件页面逐步核活动→未知异常、明确原因、深浅主题及冷重挂；标题节点为0、Alert始终单份、异常过程仍默认展开。深色背景`rgb(25,25,25)`、图标`rgb(237,237,237)`、说明`rgb(181,181,181)`，实际padding／border-radius均16px；本轮仅外观及可见标题变化，原失败分类、重连、阅读选择及完整安装资格保持其各自范围。本机原始证据已缺失。

2026-11-03 旧版重连行在当时的共享样式内单独使用 `--destructive`，覆盖图标、标题、次数、详情原因及建议；进行中与成功／失败／停止后的颜色一致，悬停、键盘聚焦和展开保持红色，原活动 shimmer 保留。标题与次数直接相连，次数继承同一字号和行高；图标与文字仍保留原间距。2026-11-03 在 Windows 的隔离生产组件页面中逐步切换上述四种状态及失败详情，深浅主题实际绘制和 computed style 均核对：浅色 `rgb(161,62,62)`、深色 `rgb(224,161,152)`，普通工具对照仍为原灰色；标题／次数间距均为0、字号均为14px、行高均为24px，图标与文字间距保持6px。只补样式验证，重连次数、请求、取消和冷恢复继续复用 Desktop owner 的真实窗口证据。本机原始证据已缺失。

消息过滤使用宿主确认的 `Message.hasAttachments` 保留已保存的仅附件用户消息；标记只影响展示，不授予读取权限。Desktop 的持久消息及发送占位均从附件元数据提供此标记。发送接管、失败、重开与真实浏览器布局证据归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)。

[已结束回复的预览](src/desktop/MessageContent.tsx)换成完整正文时，在同一次布局提交中通知会话同步滚动，沿用当前跟随状态或手动阅读锚点。[Conversation](src/desktop/Conversation.tsx)按浏览器实际夹紧后的 `scrollTop` 记录自己的滚动写入；来自该位置的迟到 scroll 事件不改变跟随状态，用户改变位置时只有实际到底（容许1px的分数滚动精度差）才恢复跟随，避免状态提交或流式追加把手动阅读拉到底部，恢复与“回到最新消息”共用同一写入。手动阅读时，[按钮可见性](src/desktop/conversation/use-conversation-state.tsx)随滚动、正文和视口尺寸变化更新。只有视口可滚动且距底部超过96px才显示按钮，此距离不参与自动跟随判断。首次／缓存恢复及历史窗口补入仍同步定位；普通跟随由原ResizeObserver在viewport或正文几何改变后、绘制前更新，不在每次metadata提交重复读取scrollHeight触发布局，缺少ResizeObserver时保留同步回退。避免新一段内容增长先于旧 scroll 通知抵达时误判为用户上翻；[阅读滚动回归](test/isolated/desktop-conversation-scroll.test.tsx)覆盖这一顺序、手动阅读、恢复及重复卸载的观察器／监听清理。Native 图片挂载与资源生命周期见 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)。

2026-10-23，同一 Windows 工作树的近底吸附修复：上述滚动回归先复现距底47px时从1853跳到2000，修复后1项／742断言通过，覆盖47／16／2px手动位置、后续重绘与内容增长、0.5px精度差下的真实到底及原观察器清理；UI typecheck、Biome和文档检查通过。隔离实际组件页面用相同上翻／下滚操作复现旧版提前置底，新版停在距底约36px；运行中追加正文保留原scrollTop，手动到底后追加继续跟随，静态会话与显式置底同样核实，无页面错误。验证范围为当前桌面共享组件，未重验安装版 Electron。

[Conversation](src/desktop/Conversation.tsx)首次呈现历史时，对默认展开的活动轮次同样登记 `data-restored-expanded`，直接进入完整高度，避免首次打开重播300ms展开动画而带动正文移动。缓存恢复与冷历史共用原恢复标记，后续手动开合由 `onToggle` 清除标记并继续动画；不改变展开选择、消息顺序或滚动跟随。[轮次回归](test/desktop-reasoning-turns.test.tsx)核冷／恢复两种入口；生产组件浏览器耗时、逐帧高度及连续流式证据归 [Desktop owner](../../apps/desktop/docs/conversation.md#会话消息渲染验证)。

返回已经完整测量的长会话时，[Conversation](src/desktop/Conversation.tsx)核对行身份顺序、正文区宽度和窗口像素比例，先挂载原阅读位置附近的正文，并沿已测量高度保持整段时间线的滚动范围。手动阅读长计划时，若计划覆盖视口中心且高度达到一屏，按计划条目恢复位置，避免提交答复后上方处理过程重排带动正文。恢复计划等由外部挂载的正文时，空的挂载点用 `data-conversation-portal` 标记，等同次布局提交补入内容后再恢复阅读位置，避免空容器把已保存的位置压回顶部。原阅读锚点在首帧前同步定位，其余行在首帧后逐步挂载。正在回复但行身份保持一致时沿用同一分批布局，并在当前提交内对齐最新回复或原手动锚点。滚动或点击消息标记可优先挂载目标附近的行，键盘 Tab 和全选先接齐整段 DOM。尺寸或行身份不匹配、存在显式焦点时，沿完整挂载恢复。测量提示按会话读取范围独立限额，只记录行号、尺寸和位置。[阅读与全选回归](test/isolated/desktop-conversation-window-dom.test.tsx) · [几何提示与锚点](src/desktop/conversation-window.ts)

宿主指定 `initialPresentationHold="frame"` 时，最迟在下一帧解除该项等待。宿主可通过 `initialPresentationPending` 延迟尚未呈现的 Conversation 首次内容提交，让已保存消息和结构事实同时进入原轮次布局；UI不读取或推断轮次／工具事实。第一次可读 layout commit 后该标记不再遮住正文，普通流式更新、缓存恢复和阅读滚动继续原行为；换 readingKey 或DOM淘汰后重新挂载才重新等待。Native的失败、缓存及首条输入豁免由 [Desktop owner](../../apps/desktop/docs/conversation.md#原轮次阅读聚合与问答回执)负责；[阅读滚动回归](test/isolated/desktop-conversation-scroll.test.tsx)核首次等待、后续更新、重新挂载及原滚动生命周期。

[SessionPage](src/desktop/SessionPage.tsx)的 `synchronizePresentation` 将初次消息和 footer 作为同一可见提交；[Conversation](src/desktop/Conversation.tsx)完成布局后回报准确 scope／readingKey，旧页回调不能提前放开新页。宿主已有同会话只读输入区快照时传 `retainedPresentation`，现存缓存树恢复即可立即一起显示，不等待后台读取。可在获准的原会话及匹配几何下回显之前可视区的文字，完整正文完成布局后在同一位置接管。长回复缓存其可见段落，阅读区和输入区各自恢复已核对的内容。只读可视区回显保留长任务消息的折叠外观，可供辅助功能读取。Native 命中时恢复可交互的原树，网页恢复和读取资格继续独立核对。已经显示的同页普通刷新不重新隐藏；未启用屏障时同样记录准确的页面身份，同 scope 首发历史接管随后启用屏障，不重新隐藏 history／footer 或临时施加 inert。身份变化立即撤销该豁免，新会话仍按原规则等待。footer 几何由前置 sibling 的 layout effect 在缓存消息恢复滚动前确定，避免首帧以旧输入区高度夹紧阅读位置。ResizeObserver 继续跟随实际尺寸变化。缓存预算及 `readActive`／`interactive` 准入保持，显示快照不授予读取或写入资格。[页面回归](test/isolated/desktop-session-page-render.test.tsx)核对冷页、完整缓存、长会话可视区回显、仅输入区缓存以及正式正文接管；Native 过程证据见 [Desktop owner](../../apps/desktop/docs/conversation.md#会话消息渲染验证)。

`initialPresentationHold="frame"` 仅延后尚未呈现的历史和输入区，已挂载的正文读取器在等待期间仍可工作。宿主撤下等待或下一帧到达后，同一页面沿原首屏回调显示。Native 启用 `restoreInteractive`，主会话和准确子标签的缓存命中均接回原 React 树。`localActive` 放行已核实文字的复制和本地开合，`readActive` 负责新正文、媒体和文件读取。待核实选择中的缓存按钮只有本地开合与复制能接收激活。其余宿主可沿用可视区的只读回显。`onConversationPresented` 可用于给当前正文之后的附属读取排期。

准备期的 history／footer 共用 `presentationStyle`，同时设置 `visibility:hidden` 和父层 `opacity:0`，并沿原 `inert` 关闭交互。按钮的 `transition-all` 会过渡继承的 visibility，使父层已隐藏时子控件短暂保持可见；父层透明度将整个子树一起停止绘制，几何测量与原 DOM 继续保留。完成准备后同步撤下此样式；缓存已就绪和普通刷新沿原显示路径。验证逐项核对子控件的 computed visibility 及祖先透明度，原仅检查 Composer 父节点的结果不足以排除残影；修前／修后及真实开发窗口证据归上述 Desktop owner。

Native 提供 `retainedPresentation` 时，输入区的模型或审核标签可以保持已核实的空态；该标记不要求页面已经具备发送或权限操作资格。首次页面的模型读取是否结束由 Native 通过 `initialPresentationPending` 一起交付，纯 UI 不推断默认模型、权限或读取结果。原缓存回归中的无标签历史、保留 DOM／展开、新消息接管、成本淘汰和只读准入继续适用。

[SessionPage](src/desktop/SessionPage.tsx)在 layout effect 中取得首个正宽度并直接确定环境卡占位，首次测量不启动 padding 过渡，防止已绘制正文／Composer 再横移及换行。后续实际尺寸跨阈值和用户开合仍使用原动画；Native环境卡从scope建立就保留原节点，业务内容晚到不新增占位。[侧栏回归](test/isolated/desktop-sidebar.test.tsx)核初始占位、晚填内容、窗口阈值和窄窗浮层。

同一组件的 `.response-status` 与 `.message-meta` 沿[共享 CSS](src/desktop/style.css)共用28px信息行高度并垂直居中。独立流式消息直接在原 `.message-meta` 中显示提示，完成后替换为原时间与具备资格的复制控件；回复期间不叠加第二行时间或额外占位。准确轮次的提示继续位于处理过程折叠区外；上方为展开过程的最后一条Agent正文时，与完成后的工具栏同样距正文2px，轮次底部保留8px，避免原24px轮次留白造成完成时下一条消息上移16px。上方为展开工具时仍使用原混合间距，收起过程或尚无正文时保留原正文块间距。显示提示时过程区不叠加底部padding。底部跟随继续由阅读内容高度驱动，复制资格、过程内无信息栏与活动状态的来源规则保持。

桌面会话的运行提示使用 `--conversation-text-size`（默认 14px）。[RunningTurnStatus](src/desktop/conversation/messages.tsx) 中的「进行中」和计时数字不参与扫光。思考和工具标题使用 [shadcn shimmer](https://ui.shadcn.com/docs/utils/shimmer)。[会话样式](src/desktop/styles/markdown-and-panels.css)将 Trace 行的扫光周期设为 1.35 秒，浅色主题用黑色峰值，深色主题用白色峰值。思考标题使用 1.6em 光带，工具动作与描述共用一个 `TraceTitle` 和 3.5em 光带。普通非 Trace 的 `.response-status` 仍使用 1.5 秒周期，附件等其他组件沿用全局参数。

[ConversationTrace](src/desktop/ConversationTrace.tsx) 和 [ToolActivity](src/desktop/ToolActivity.tsx) 共用 14px 的 `TraceIcon` 槽。[ToolMessageIcon](src/desktop/ToolMessageIcon.tsx) 按宿主确认的工具身份选取 [SVG 图形](src/desktop/tool-glyphs.tsx)，保留已识别的应用图标。执行中的工具标题和对应步骤按同一文档时钟播放[关键帧](src/desktop/tool-icon-motion.ts)。仅在实际思考时播放[思考火花](src/desktop/styles/tool-icons.css)，每段思考从静止位置起步，展开的步骤跟随标题的动画进度。「思考中」和「已思考」的主星均以当前文字颜色实心填充，减少动态效果和强制颜色模式下也保留实心。主星和两个星点共用 1.5 秒的周期。主星按二次缓出曲线在 0.9 秒内转过四分之一圈，前半程转过 67.5°，最多放大 4%。两颗小星的中心固定在主星的旋转范围外，仅在原位依次缩放、亮起。思考结束时，主星用 280 毫秒回正并静止。图标和开合箭头按当前字体度量对齐，折叠箭头保留布局占位，只旋转内部 SVG。[工具行](src/desktop/styles/tool-activity.css)与聚合标题的图标、动作和目标之间各留 6px。交互标题与图标共用待处理步骤，完成摘要图标取首个贡献摘要文字的步骤。电脑操控按首步确定应用，图标动画跟随当前执行步骤。

[会话投影](src/desktop/conversation/use-conversation-projection.tsx) 分别确定当前段是否仍在进行、标题所指的工具和实际思考步骤。工具回执交接或等待操作时，当前段标题继续扫光，已停止的步骤不播放动作。图标和扫光使用主题的中性前景色，失败色留在具体工具行及原错误详情。减少动态效果和强制颜色模式均停用图标动画和扫光。

[会话交互浏览器回归](../../apps/desktop/test/native-aggregation-motion.fixture.ts)在深浅主题下逐帧检查工具交接、步骤展开、图标与标题的位置、动画同步、失败颜色和结束状态，并核对减少动态效果与强制颜色模式。[思考轮次回归](test/desktop-reasoning-turns.test.tsx)覆盖等待、并行工具及执行状态待核实。

[Conversation](src/desktop/Conversation.tsx)在 Native Trace 的摘要位置显示「进行中」。[`RunningTurnStatus`](src/desktop/conversation/messages.tsx) 与终态摘要均按 `turn_timing` 的起点计算，已知时长向上取整到秒，最少显示 1 秒。实时跳秒给在途的结束通知留出 450 毫秒，每次都从原起点计算下一次跳秒，不累计延迟。首次显示、恢复显示、计时上限和终态结算都使用实际时间。宿主可用 `timerActive` 在等待历史时单独更新已核实的当前轮次计时。[会话缓存](src/desktop/ConversationCache.tsx)用[独立计时上下文](src/conversation-activity.tsx)传递此状态，计时开始和结束时旧轮次的附件和产物列表保持原渲染结果。隐藏的缓存会话与切换期间保留的旧页面停止计时，读取与交互仍由原会话权限控制。[轮次回归](test/isolated/desktop-turn-response.test.tsx)核对不足一秒、整秒、跨分钟和接近整秒时结束通知迟到的显示。宿主提供 `TurnActivity.timerUntilMs` 时，运行计时最多显示到该时点，停止后续定时更新；该值仅影响运行中的显示。思考活动和工具随实际记录进入可折叠过程，流式正文直接显示。执行权待核实、进入等待或停止及确认终态时切换到相应的状态。终态摘要以可靠起止时间显示耗时。没有可展开过程时使用静态摘要。普通非 Trace 展示在有明确思考记录且无活动工具时保留「正在思考…」提示，其余活动阶段由轮次摘要表达。

外层 Turn 过程仅在确证轮次结束后允许折叠：进行中强制展开并使用静态状态行，没有折叠按钮或 chevron，工具自己的异常详情不受影响。单条最终正文或工具结算不覆盖仍在进行的宿主 Turn；`unavailable`／执行待核实不等于终态。结束后恢复原默认折叠、手动选择和阅读缓存。

单条可见工具直接使用原工具行，沿用标题、状态及自身的详情开合。多项可见步骤继续使用过程摘要。隐藏记录和独立的子 Agent 状态行不计入普通工具分组的步骤数。

[ToolActivity](src/desktop/ToolActivity.tsx) 沿用原工具行摘要和展开入口。折叠时宿主可用已有元数据确定是否存在子内容。带详情的工具行在指针停留或键盘聚焦后可以预先整理已有的终态文本。离开过早会取消准备。详情挂载、文件读取和原回执读取仍随展开。输出展示按原工具事实复用，流式命令和实际回执更新继续在原位置呈现。定向回归见 [延迟过程](test/isolated/desktop-deferred-process.test.tsx)。

会话中的轮次过程箭头始终可见。其他消息折叠箭头保留占位，收起时随标题行悬停或键盘聚焦显示，展开后持续显示。文件差异、过长的用户消息和搜索来源也遵循这条规则。

Trace 模式下，紧接 Agent 正文的同轮引导多留一段 `--conversation-block-gap`。可折叠过程将间距放在内容内，随内容一起展开或收起。

模型或工具消息的 `settled` 不结束轮次提示；queued、running、waiting、cancelling 与 recovery_required 保持，真实 terminal 优先移除，同 Turn 分裂条目仅末条目显示一次。暂时 `unavailable` 保留已有活动展示，不显示新的思考判断或“上次确认状态”标签；不扩大当前读取或操作资格。宿主通过独立 `TurnActivity.executionUnconfirmed` 表明原执行权已释放或不能核实时，未结束轮次停止回复／思考及 busy 展示；普通界面不追加“执行状态待核实”，这两类标签仅在显式测试诊断中显示。原 status 和真实终态保持，诊断标签不能覆盖失败、取消或中断终态；撤除标记后重新按原事实展示。无 Turn 身份的旧独立流式消息保留原局部提示。[生命周期回归](test/isolated/desktop-turn-response.test.tsx)核空正文、思考／回复节点切换、工具、普通观察失败、执行权待核实、折叠及真实终态。

图片切换使用当前图与隐藏候选的双缓冲，最多两个img；候选decode及当前请求token通过后，同次渲染提交图片、alt、名称和序号，再通知宿主释放旧展示资源。等待及目标失败时旧图仍绑定旧标签，另列目标，下载／缩放暂停；来源组id／名称／load／src任一变化关闭原会话，隐藏／读资格撤销不保留旧帧。Native有界原图与展示URL缓存及重新准入由[Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)负责，UI不把缓存变成读取权限。

Composer 的图片卡片保持固定预览区域，接受宿主交付的小尺寸URL并提示异步解码；等待URL时显示准备占位，可选 `previewError` 只显示预览失败，不改变原 `loading/error` 的发送门禁。图片转换、缓存与原字节校验归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)，UI不读取或转换原图。Native登记给ConversationCache的图片成本现包含缩略图编码字节与RGBA像素估算，继续使用原媒体／DOM预算、停用和释放协议；派生Blob的独立有界缓存由原窗口owner管理，不能恢复旧读取资格。

## Markdown 消息内容

[文件格式映射](src/desktop/output-file-format.ts)为 Office、Microsoft 365 和 PDF 的可识别文件选择本地 [FileTypeIcon](src/desktop/FileTypeIcon.tsx) 图形。待发送、投递占位和历史消息共用 [AttachmentFileCard](src/desktop/AttachmentFileCard.tsx)，按文件名识别。正文文件引用按目标路径识别，产出文件卡和「输出」列表按文件名识别，扩展名无法识别时使用已有的媒体类型回退。CSV、OpenDocument 和通用文件保留各自的格式识别与展示。预览和打开资格由宿主按原文件重新核验。

桌面 [MessageContent](src/desktop/MessageContent.tsx) 在 GFM 上支持以下展示；Web 的 `SafeMessageMarkdown` 和独立 TUI renderer 保持各自范围。

[用户消息 Markdown](src/desktop/PromptMarkdown.tsx) 由 CSS 先确定折叠高度。同一窗口共享尺寸观察，浏览器完成布局后成批确定折叠行边界和展开控件。窗口监听器只通过当前登记表访问消息，卸载即移除对应元素和测量回调，避免首条消息阻止整页回收。长消息展开前预留控件高度，展开、窗口缩放和异步附件仍按阅读锚点修正位置。

桌面正文的网页链接和已确认的输出文件动作默认显示下划线。输出链接只向宿主提交解析出的单个文件名。宿主用原轮次的已核实产物提供另存动作，未绑定的标签按普通文字排版。Markdown 原文、选中复制和流式语法处理沿用现有路径。

文件引用展示由 `MessageContent` 负责。支持消息引用的视口内，鼠标单击正文文件链接等待300ms，连续点击选词或选段时取消打开。键盘激活仍直接打开。反引号内的路径保留为行内代码。显式 Markdown 文件链接沿用作者标签，并按目标路径的扩展名复用附件列表的 [FileTypeIcon](src/desktop/FileTypeIcon.tsx)。普通状态无下划线，悬停或键盘聚焦时显示细虚线。带行号的引用额外显示行号与悬停或焦点提示。宿主可提供当前项目的 `fileRootUri` 供提示展示，原相对路径和可选行号仍独立交给 `openFile`。读权限暂停时关闭提示并禁止激活。未提供 `openFile` 时带行号的链接保留标签文本。具体排版、打开资格与验证见 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)。

行内文件图标和任务复选框按 `em` 跟随字号，并以当前字体的大写字高 `cap` 为参照对齐文字基线。设置导航等具备独立图标槽的控件以文字行盒和图标框的中心对齐。失败提示的图标沿首行行高居中，描述换行后继续对齐首行。

正文renderer与[纯语法入口](src/desktop/markdown-parser.ts)共同接入固定`remark-cjk-friendly@2.3.4/parseOnly`，使`**说明：**后续正文`等中文标点紧邻写法正确解析强调；直接、缓存、prepared和Native Worker保持一致。不替换原字符串或插入不可见字符，原模型输出、复制来源、AST源码offset和HTML／图片／URL安全策略保持。插件在[UI manifest](package.json)与[Desktop内联清单](scripts/bundled-dependencies.ts)登记，构建保存其许可。取舍见[中文强调决定](../../.agents/notes/implemented/bug-fix/2026-11-05-cjk-markdown-emphasis.md)。

2026-11-05，Windows x64／Bun1.4.4，截图准确原文和相邻标点反例在旧实现两项均失败；修复后正文扩展、缓存、流式、Worker构建／owner和输入编辑六文件37项／1551断言通过，UI／Desktop类型通过。`bun packages/ui/scripts/build-desktop.ts --outdir=.cache/markdown-cjk-build`通过，新插件无残余bare import且包含许可；实际Worker在无DOM／Node的VM中保留CJK强调。隔离生产组件页面逐步观察未闭合→补齐→追加→完成→prepared历史重开、深浅主题与340px窄列，截图原段三处粗体一致且无多余星号／横向溢出，锁定依赖包含插件要求的共享serializer更新，原编辑器回归已覆盖；未重建完整Native安装制品，不代表其他客户端或平台资格。本机原始证据已缺失。

[流式正文分段](src/desktop/streaming-markdown-blocks.ts)在确认段落独立后复用最多 128 个前置段落。标题、引用、列表、公式、围栏等上下文相关内容和其后正文共同解析，带来源标注或行内提及的消息沿用完整源码。未闭合的末尾代码块先展示原文，闭合或终态再高亮。Native 预览的活动部分达到 8,192 个码元时经已有 Worker 准备语法树，仍由展示层执行链接与 HTML 策略。

[增量展示](src/desktop/incremental-markdown.tsx)沿用固定GFM／公式解析与语义处理，为生成元素设置无DOM包装的memo边界；比较实际内容、属性及图表围栏闭合状态。只读态忽略源码位置与一次性渐显提示，编辑态同时比较文本源码坐标，防止后续点击落到旧位置。未变化的段落、列表项、表格、链接和代码组件跳过渲染；追加中的元素仅更新变化分支，后补引用、脚注与标题目标仍按完整上下文校正。代码围栏闭合状态从当前源码派生到该块，不再通过整条源码Context使所有代码组件重新渲染；操作能力Context仍按当前准入更新。

`MessageContent.streamingReveal:false`只使本次自动全文初次填充静态显示，仍记录`streaming`连续性供后续追加；不改变正文来源、读取或复制资格。Native自动正文版本交接的只读保留归[Desktop owner](../../apps/desktop/docs/conversation.md#会话消息渲染验证)，共享Web/TUI不新增该保留策略。

`MarkdownDocument`仅随正文、prepared语法树或消息前缀变化重新进入转换管线；读取暂停／恢复与streaming标记变化只更新外层的已提交状态，不使相同正文重新处理。下一次正文变化仍使用当次的渐显资格，memo不冻结权限Context。

普通IPC历史读取会先撤销读取资格、完成后再交付同一消息的新正文。渐显只要求当前读取已准入，连续追加的依据是上一次已显示的同挂载正文，不要求上一次`readActive`也为true；否则实际跨任务读取会把所有追加动画关闭。首次历史、非追加纠正和Activity隐藏／重连仍清除连续性；当前不可读时不播放，不恢复任何读取或操作资格。

宿主以 `streaming:true` 标记实际 Agent 流式预览，以 `false` 交接其完成预览。静态正文及显式完整读取省略标记。[绘制层渐显](src/desktop/streaming-text-reveal.ts)以每条回复一个进度推进，同一提交的各行内节点按顺序共同组成尾部。最晚 48 个完整字素保留至多 120ms 的过渡，较旧文字先变清。透明度同时考虑尾部位置和字素已经显示的时间。只追加一个字素时从最低档逐步变清。独立换行或空白分片不会提前结束渐显。一个 Document 复用六个 CSS Custom Highlight 和一组固定样式，活跃回复仅移动自己的 `StaticRange` 边界。固定样式只匹配当前持有绘制范围的文字节点，离开尾部后撤下标记。未变范围继续复用，透明度从正文到尾端依次降低。主文本、链接、次要标题和提示等沿自身 Markdown 前景色。每条活动回复至多一个浏览器采帧回调，尾部收清或隐藏时释放该回复范围和监听。缺少 `StaticRange` 或 Highlight 接口时直接显示正文。

普通文字每个节点保留连续的 Text，通过 layout effect 和 `appendData` 同步提交正文，读者选区保持原 live Range。普通格式空白沿原文本保留，代码等直接可读的内容结束它前面的渐显。各批只延长当前尾部，原字素透明度单调增加。减少动态效果、纠正和卸载撤销所属的待绘制范围。

长文字仍只在原文与解码位置一一对应时，以2048个UTF-16单位为目标在完整字素边界分段；含实体或转义的位置转换保留原节点与准确源码范围。后补组合字符或emoji直接采用完整字素，不保留半字绘制范围。代码、公式及图表沿原组件更新；隐藏、暂停读取、首次历史、非追加纠正与Activity重连不重播旧字，末次流式追加仍可渐显。DOM缓存沿原文字／节点预算保留，不积累字素包装节点；绘制记录仅保留未完成的短时动画。保留整文语义、当前读取准入和完整正文复制资格。取舍见[单一渐显尾部决定](../../.agents/notes/implemented/architecture/2026-12-10-desktop-streaming-tail.md)。

[流式回归](test/isolated/desktop-streaming-markdown.test.tsx)核实际React跳过渲染、旧DOM／选区保留、后补语法、末次追加、减少动态效果、缓存Activity重连和Unicode；[代码复制](test/isolated/desktop-code-block.test.tsx)、[正文复制](test/isolated/desktop-message-copy.test.tsx)与[阅读滚动](test/isolated/desktop-conversation-scroll.test.tsx)继续核原边界。生产Native组件的连续帧与交付范围归[Desktop owner](../../apps/desktop/docs/conversation.md#会话消息渲染验证)。取舍见[增量渲染Note](../../.agents/notes/implemented/architecture/2026-10-24-desktop-incremental-markdown.md)。

2026-10-27，macOS arm64／Bun1.4.2，本轮绘制回归13项／797断言、滚动1项／772断言及历史窗口7项／81断言通过；包括原300字素独立严格递增时序、完整正文和原选区、发布前失效、所有颜色先读后写、准确来源规则及释放。实际Native原16流／120切换的样式成本对照与内存边界归[Desktop owner](../../apps/desktop/docs/conversation.md#本次全量失败修复)。缓存10项／572断言核原预算、暂停与释放；不从这些隔离结果推导真实外网模型或其他平台资格。

| 内容 | 语法与行为 |
| --- | --- |
| 图表 | `mermaid` 围栏内支持 `graph`／`flowchart`、`sequenceDiagram`、`classDiagram`、`stateDiagram`／`stateDiagram-v2`、`erDiagram`。围栏闭合后异步绘制，未闭合时显示当前源码；源码开关和复制保留原文，错误或不支持时回退源码。 |
| 代码与差异 | lowlight 的 common 语言集合按显式语言标记高亮，包括 TypeScript、JavaScript、Python、JSON、SQL、Shell 与 diff；未知语言或超过32768个UTF-16单位的块保持全文纯文字。高亮仅改变 token 文字颜色。 |
| 提示块 | 引用首段的 `[!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]`、`[!CAUTION]` 转为中文标题、装饰图标与正文，按类型使用低饱和底色与标题色，无外围线或侧边线。图标不进入正文或复制来源。 |
| 数学公式 | remark-math 与 rehype-katex 渲染 `$…$` 和独立 `$$` 围栏；KaTeX渲染与本地字体样式固定同版，`trust:false`、展开上限100、尺寸上限20em。错误公式保留可读源内容，不执行链接或加载图片。 |
| 正文导航 | 标题使用 GitHub 风格 slug，重名递增；标题与脚注ID按消息隔离，fragment仅能跳往同一消息已有目标，跳转后移动键盘焦点。脚注保留编号、说明与返回正文链接。 |

[图表 adapter](src/desktop/markdown-diagram.ts)懒加载 Mermaid，以 strict 模式、纯文字标签和客户端控制的透明主题绘制，再作为 SVG image 展示，不把生成标记或事件绑定挂进应用DOM。图表不接受配置指令、frontmatter、自定义样式、HTML、点击或图片／图标语法；原文不删除。单块源码上限16384个UTF-16单位、边数250；生成SVG上限200万个字符、单边12000及面积1600万坐标单位，超限回退源码。图表保持自然尺寸并在局部滚动，去掉默认阴影；节点边框与箭头使用蓝色 `--diagram-accent`，生命线、分组与注释边框使用青色 `--diagram-secondary`，正文保持原前景色。两种图表色分别适配深浅主题，颜色单独变化也会重绘，主题切换保留已有画面直至新版完成。渲染串行化，全局队列仅保留完成信号，不保留已结算的图像或失败对象；停用取消排队或丢弃迟到结果；已绘图资源登记到原会话缓存预算，窗口隐藏释放，恢复后重绘。详细取舍见[图表展示边界](../../.agents/notes/implemented/architecture/2026-10-22-desktop-markdown-content.md)。

[队列回归](test/desktop-markdown-diagram-queue.test.ts)核并发串行顺序、原图交付、完成信号及取消后恢复。[内容回归](test/desktop-markdown-extensions.test.tsx)核公式／提示块／高亮、完整源码、消息锚点隔离和prepared树不变；[图表生命周期回归](test/isolated/desktop-markdown-diagram.test.tsx)核迟到结果、Activity暂停、资源记账、窗口恢复和仅图表颜色变化时的重绘／原图保持。浏览器验证归[Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)。输入框继续编辑这些类型的Markdown源码，不在草稿中绘图或排版公式；[编辑器回归](test/isolated/prompt-editor.test.tsx)核无关编辑后的扩展语法保留。

2026-10-22，Windows x64／Bun1.4.3、`beabc9628`加本次Markdown工作树：以准确`./`文件路径执行Markdown、扩展内容、语法缓存、代码块、提示词编辑、阅读滚动、Native Worker构建与调度8个文件，28项／1501断言通过；图表生命周期隔离文件另以独立Bun进程执行，1项／16断言通过。UI／Desktop typecheck、UI三个入口构建、定向Biome、统一边界、workspace、测试归属与文档检查通过。测试Mock只存在于隔离生命周期文件，不进入普通客户端；完整安装版Electron与其他平台未在本轮重验。

2026-10-23 推送前同步远端 `c3cfa313a` 后，前述8个完整文件再次通过28项／1505断言，独立图表生命周期文件通过1项／22断言。编辑器扩展用例曾在JSDOM默认聚焦选区落到代码块开头时失败；夹具改为明确设置末尾用户选区并派发selectionchange后再粘贴，保留全部源码和末尾追加断言，生产编辑器不变。同步后全仓typecheck、文档range影响、统一边界和workspace检查通过；此前Electron与浏览器证据按未改变的展示范围复用。

闭合Mermaid图表按原源码行数预留160–520px阅读区域，绘制等待、源码、图像和错误回退使用相同高度；inline-size containment固定400px固有宽度贡献，实际仍受可用列宽限制，避免冷重开图像加载撑宽用户气泡。图像保持自然尺寸并在区域内滚动。派生SVG按完整源码与主题色复用，最多16项／4MiB纯图像载荷，窗口隐藏清空；显式固有宽高避免图像解码再次改变尺寸。现有Activity／会话资源预算和操作准入继续分别生效。

## Markdown 提示词编辑

[`@` 候选菜单](src/desktop/PromptEditor.tsx)使用同一标签样式呈现技能来源和根目录文件所属项目。长项目名在窄菜单中省略，悬停可看到完整名称。子目录文件继续以辅助文字显示相对路径。

输入框的 `@` 引用使用[主题色变量](src/desktop/style.css)。一般引用使用蓝色，技能引用文字使用紫色。输入框与用户消息复用引用的文字、底色和圆角，引用底色两侧默认各留 2px。引用之间只有空白时，接缝两侧各留 1px。直接相邻时沿文字边缘收住。光标和换行按原文对齐。删除空格后，编辑器、草稿关联和消息渲染仍按顺序识别每个已选引用。

用户确认提示词输入不再渲染Markdown。[PromptEditor](src/desktop/PromptEditor.tsx)使用原生多行`Textarea`编辑原始字符串，不解析、序列化或预览Markdown；已移除Milkdown、Lexical和专用编辑依赖。用户消息和Agent回复复用[MessageContent](src/desktop/MessageContent.tsx)，[PromptMarkdown](src/desktop/PromptMarkdown.tsx)仅增加用户正文高度与展开控件，内部复用同一renderer，沿同一GFM／CJK／公式及扩展语义显示表格、提示块、脚注、代码和图表。长文折叠按已显示 Markdown 的几何计算，读权限核对只控制操作，展开的位置不等待历史读取。HTML不执行，Markdown图片不发起资源读取，附件仍走Composer原流程。当前取舍见[纯文本输入决定](../../.agents/notes/implemented/bug-fix/2026-11-07-plain-prompt-markdown-messages.md)。

`Conversation`的普通用户正文默认使用`PromptMarkdown`；消息分组、独立entry和分段key沿宿主提供的`presentationKey`保持，物理消息ID仍用于读取、复制和动作核验。发送消息不降低整条透明度，代码复制入口不因资格变化增减尺寸。[输入回归](test/isolated/prompt-editor.test.tsx)核原生文本、完整源文、同步变更、父级回传、scope与读取门禁及附件；实际键盘、中文IME、原生撤销、发送与冷重开证据归[Desktop owner](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)。输入只显示Markdown源文，用户与Agent消息采用相同的只读解析和排版。

桌面端的主区、右栏、导航和设置复用[共享主题](src/desktop/style.css)。[Native 内容主题](../../apps/desktop/docs/input-and-startup.md#原主题与窗口背景联动)负责会话 Markdown 的行距和间距，以及代码和引用的阅读样式。左栏由宿主绘制系统材质。主区用户消息使用独立气泡色，上下内边距 8px、左右 16px。正文首末元素不额外叠加外边距，引用、列表项和表格单元格同样收住边缘；Native末尾的一级／二级标题不绘制分隔线及其留白，标题后有内容时保留原分隔线和间距。左栏与右栏布局沿用共享组件，具体展示与验证归 Desktop owner。

消息正文按元素使用共享样式：普通引用保留2px左侧竖线及透明底，文字仅轻度弱化；行内代码采用等宽字、轻底色与4px小圆角，不再加底线；代码块使用完整中性底色与原圆角，移除外围及标题分隔线，保留语言标签、复制、键盘焦点与局部滚动。Mermaid绘图区域继续透明，切换源码或错误回退时使用代码底色。网页和显式本地绝对路径链接带下划线，代码行引用悬停或聚焦时显示下划线。本机绝对路径及无主机的本地文件 URI 解码一次，调用宿主的文件打开动作并保留原标签，权限由宿主检查。代码底色、小圆角与链接色由共享`--markdown-*`变量管理，输入框保持普通文字，草稿中的链接不产生可导航节点。

表格样式保持：完整细边框与共享圆角、横纵单元格分隔线、透明表头、原字号和内边距均不变；表头下边框与其他边框统一使用1px和相同主题边框色，相邻边缘不重复叠线，保留原滚动区域、焦点提示与GFM对齐。正文解析、完整源码复制、编辑与读取边界保持。

2026-10-25补核`34fa71f6`：原透明选择器匹配所有Mermaid容器，导致未闭合、绘制等待、源码展开和错误回退都丢失上述代码底色；现仅匹配实际图像的`.markdown-diagram-scroll`。原[内容浏览器夹具](../../apps/desktop/test/markdown-content-browser-runner.fixture.ts)不再对未闭合源码断言透明，补核源码往返、缓存返回与错误恢复。Linux x64／Bun1.4.2的[图表组件回归](test/isolated/desktop-markdown-diagram.test.tsx)用实际组件DOM和生产选择器／级联复现修复前失败、修复后通过；主题底色在JSDOM中替换为固定色，不代证浏览器像素。生产浏览器夹具构建通过，但Chrome channel缺失，已安装Chromium的正常沙箱启动又被`socket() Operation not permitted`阻止；本轮未取得实际浏览器或完整Electron视觉资格，原macOS结果不覆盖本修正。

2026-10-22，Windows x64／Bun1.4.3：Markdown、语法缓存、代码块、提示词编辑与阅读滚动五个测试文件19项／913断言通过；原[浏览器夹具](../../apps/desktop/test/ai-elements-browser-runner.fixture.ts)在Chrome155的深浅主题、1280／390px四组检查通过，保持代码滚动、过程展开和回复状态转换。另用实际 `MessageContent`、`PromptEditor` 与生产编译CSS逐步观察引用嵌套、代码复制回执、表格键盘横向阅读、输入编辑，以及追加开始／中间／结束时的布局；760／342px阅读列的深浅样式均可读。此为隔离组件验证，未运行本轮完整安装版Electron窗口；编译仍有既有嵌套 `@keyframes` 提示。

[PromptEditor](src/desktop/PromptEditor.tsx)保留`Composer`的`draft/onChange`字符串接口。输入框已有焦点时，用鼠标点击发送和按回车都会保留编辑焦点。键盘仍可单独聚焦和操作发送按钮。`onInput`同步发布完整源文，父级同值回传不重设选区和撤销；延迟回传不覆盖本地最新输入。选区、撤销和输入法沿原生文本控件；scope切换在绘制前重置原生撤销，即使两边文本相同也不会撤销出其他会话内容。只有跨scope的未结束组合输入会替换旧控件，迟到候选不能进入新草稿。读取暂停时只读并阻止发送和附件动作，普通页面切换保留控件。Enter发送、Shift+Enter换行，中文输入法确认和229按键不发送；文本粘贴保留原文，文件粘贴／拖放沿原附件入口，handle保留focus/caret操作。Composer发送等待时保留PromptEditor可编辑、原节点、透明度和焦点，仅用sending与原提交门禁挡住Enter、按钮及form重复提交；真正的业务禁用、读取失格和scope切换仍沿原规则阻止动作。
桌面会话页从现有「新对话」入口向 Composer 提供 `/new`，沿侧栏入口的可用条件和焦点回交处理。PromptEditor 复用原候选列表处理筛选与选取，仅为已关联的 `@` 引用绘制高亮层。技能名称旁的来源标签使用紧凑的中性色样式，窄列中标签保持完整，简介按可用宽度省略。Composer 按引用类型与 ID 去重，允许同名条目共存。再次键入已引用的名称时，当前输入位置仍保留候选菜单，选取后高亮新引用。引用边缘的文字沿原生编辑事务保留独立的引用边界。输入法组词期间，高亮层在原生文本框上方保留引用的主题文字色和底色，普通文字、组词下划线和光标由原生文本框绘制。取消组词后清理准备的分隔空格。 [输入回归](../../apps/desktop/test/isolated/conversation-interactions-browser.test.ts)

[Composer](src/desktop/Composer.tsx)按宿主提供的会话作用域和筛选词复用内存快照。缓存按最近使用顺序保留最多 64 份查询结果。仅同一来源版本可立即复用。来源版本变化后立即撤下旧候选，在原菜单位置等待当前结果。部分成功只显示当次返回的候选且不缓存，读取失败不还原旧项。关闭菜单后重新打开同一查询，可接回当前在途读取。迟到结果只影响原作用域和版本。

[PromptEditor](src/desktop/PromptEditor.tsx)仅在整个文本为单独命令时显示 `standalone` 候选，选择时重新核对原输入和光标。Native 提供 `/compact` 时使用该规则，Composer 同时核对草稿附件及引用。 [桌面压缩命令](../../apps/desktop/README.md)

[PromptEditor](src/desktop/PromptEditor.tsx)用结果所属筛选词核对当前输入。结果未到时，引用菜单用静态占位行保留上次已展示的高度，首次读取预留三行。占位期间没有可选项，Enter 留在菜单，Esc 可以关闭。当前查询返回后就地显示候选或空状态。

共享输入正文与占位提示默认使用 14px，Native 主会话沿用 13px。消息中的Markdown标题和代码按各自层级排版。Composer 内模型／思考与审批选择器的触发文字为 13px；项目／分支选择器、模型列表和选择菜单同为 13px，上下文详情保持 13px；输入框内选择器图标与上下文状态圆环为 14px，项目／分支与模型选择入口的图标统一为14px，附件、停止及展开菜单的操作图标为 14px，发送箭头为 18px。底部工具栏按 32px 高居中，文字选择器为 28px 高、18px 行高，内边距上下 4px／左右 6px；附件与发送／停止图标按钮保持 32px；`composer-options` 将附件与权限放在左侧，`composer-trailing` 将模型、上下文圆环和发送／停止放在右侧，缓存率只在上下文提示中展示。模型选择器与上下文圆环相隔8px，不渲染无模型名称的空占位；底栏按可用宽度在两组之间换行，模型名称在可用空间内省略，保留完整名称提示与无障碍名称。Native 模型容器使用 Grid 承接按钮和后续错误信息。权限菜单使用 `max-content` 按标题、名称及说明自适应宽度，同时受视口留白与 Radix 可用宽度限制，达到上限时自然换行；常规宽度下标题区单行排列，标题与选项名为 13px／18px，辅助说明为 11px／14px，均为 400 字重；容器、标题、RadioItem 和分隔线直接使用组件库默认的 padding／margin，选项高度按内容与默认内边距自然形成；名称与说明无额外行间空隙。窄区域允许说明自然换行，不裁剪内容。原生输入框统一使用Enter发送、Shift+Enter换行，不因输入代码围栏改变按键；文本编辑与粘贴不执行HTML或获取远程图片。

`Composer` 的缓存命中率放在上下文圆环的提示中，分子与分母仍来自原累计命中／未命中用量。旁边14px静态圆环默认常驻，直接渲染为 `role="img"` 的 SVG，不使用按钮、不提供点击操作或按钮悬停底色；保留键盘聚焦以读取提示。圆环仅消费宿主的 `contextUsage`：当前上下文输入估算除以模型完整窗口，不能用缓存命中率、累计输入或扣除输出预留后的可用输入预算替代。悬停或键盘聚焦时沿原 Radix Tooltip 在上方显示260px宽的左对齐卡片，并受视口约束：上下两块分别为“上下文占用”和“缓存命中率”，块间细分隔线；标签13px、右侧数值14px、明细12px。上下文展示约数百分比、4px占用条及估算／总量tokens，均按1024换算为大写K／M。仅收到总容量时继续显示已知分母，估算和比例保持未知；缓存展示百分比及命中／输入tokens，按1024换算为大写K／M。未知上下文不画占用条，缺少缓存样本明确显示暂无数据；完整上下文数值保留在图标无障碍描述中。未知容量显示空环与“占用比例未知／总量未知”，真实零仍为0%；超过容量时环最多一圈，详情保留实际超过100%的估算。宿主可通过`metricsLoading`保持首次读取期间的指标节点：不单独显示缓存文字，圆环沿用静态轨道并标明正在读取，不提供数值提示或键盘焦点；读取结束后原节点直接接管已核实数据。该纯展示状态不禁用输入或停止。浮层使用主题卡片色、共享圆角和视口避让，Escape关闭；无对应估算、数据失效或读取失败时，原圆环保留空轨道并显示未知；提示与无障碍描述中的输入、容量缺失也明确显示未知，不补0%或无效数字。缓存命中率与命中／总量合并到上下文圆环的悬停提示，没有可用样本时明确显示暂无数据；真实0%仍显示原命中／总量，圆环与发送／停止位置保持。宿主读取与会话／模型隔离归 [Desktop owner](../../apps/desktop/docs/session-controls.md#输入区上下文占用)，UI不读取上下文正文或发起业务请求。

同一圆环分别呈现窗口估算和累计缓存的读取状态。同一会话的估算刷新时，摘要和圆环继续显示上次已核实的上下文用量，摘要保留分项和展开状态。宿主在历史会话首次读取且没有可用统计时传入 `contextPending`，摘要的总量和各分项显示「-」，读取完成后一起更新。没有可用估算、缺少窗口容量或仅有上次实际输入时，所有数值显示零。总量和容量有效但缺少分项时，仅分项显示零。已核实的累计缓存仍可通过键盘和悬停查看。确实未知的分子保持空环，窗口容量可独立显示。原会话交接由桌面限定，Composer 消费当前目标的值。 [桌面用量 owner](../../apps/desktop/docs/session-controls.md#输入区上下文占用)

[会话摘要](src/desktop/SessionSummaryOverview.tsx)展示五个估算分项。项目指令沿已接收的 `breakdown.projectFiles` 与 `breakdown.systemPrompt` 合计到「系统提示词」。接入旧服务时，未拆分的 `breakdown.other` 用量体现在原顶部估算中。分项刷新沿用原行与展开状态。

2026-12-01，Windows／Chrome 158 使用实际桌面渲染器和隔离桥接回执逐帧核对技能估算。149 帧覆盖连续三次更新、读取失败后重试及原数值保留。技能行、编辑器、草稿和既有阅读位置保持稳定，冷重开显示最终估算，项目指令独立行始终缺席。可重跑的数值交接断言见[桌面摘要 DOM 回归](../../apps/desktop/test/isolated/native-context-usage-dom.test.tsx)。

[上下文占用回归](../../apps/desktop/test/isolated/native-context-usage-dom.test.tsx)核缓存99%而上下文68%的反例、完整窗口分母、零、未知容量、超过容量、迟到响应、会话与模型隔离；原[累计缓存回归](../../apps/desktop/test/isolated/native-cache-metrics-dom.test.tsx)继续核统计保留、真实零与无样本。

2026-10-20，Windows x64／Bun1.4.3，`5dba8a6b`工作树加本次左右分组修改：对上述上下文、缓存回归及[共享页面](test/desktop-page.test.tsx)执行 `bun test --parallel=1 --max-concurrency=1`，22项／214断言通过；UI／Desktop的 `tsc --noEmit`、两个源码文件的Biome及文档检查通过。Chrome155以实际Composer和生产样式检查深浅主题、320–1100px输入区、中英文、长模型名与思考档位，并沿隔离Main夹具检查实际NativeDesktop的会话切换及缩窄，共23组通过；核分组边界、模型省略、菜单、上下文浮层、无指标、DOM身份和停止按钮。未运行安装版窗口或其他平台。

`Composer` 的 `+` 菜单以输入框等宽的“添加”列表向上展开，只有“添加文件”一行，使用图标、12px 文字与整行高亮；菜单沿原 Radix 键盘／焦点合同，按 form 和 trigger 的实际边界定位，`ResizeObserver` 在输入框尺寸变化时更新宽度和顶边间距，切换 scope 时关闭。一个无类型过滤的多选 file input 交付实际 File 对象；同次选择、粘贴或拖入先按 MIME／已知图片扩展名分流，图片交给 `onImageFiles`，普通文件由宿主 `onFileReferences(files, signal)` 准备独立字节，再由 `onFilesSelected` 交给原 scope。准备期间显示“正在保存附件…”和“取消添加”；取消、切换 scope 或卸载都会终止所属 signal，保留草稿且丢弃迟到结果，失败可重新选择。准备 signal 保持到宿主接纳原附件；输入随后 disabled／隐藏或未进入 onFilesSelected 的结果会释放，已经接纳的附件不随准备作用域结束而删除。默认每条消息 10 张图片，宿主通过 `imageLimit` 表达同一准入值；已有与新增合计超限时不调用任何附件 port。文件拖入在捕获阶段接管，避免 Lexical 再处理同一份附件。迟到或取消的选择不进入后来 scope。两类附件以受控 `images/files` 在正文上方横向展示并独立移除，不改写 Markdown 草稿；准备中或错误的图片阻止发送，两类附件均可单独发送。UI 不读取本地路径、上传图片或拥有 Artifact 读取权限。[编辑器测试](test/isolated/prompt-editor.test.tsx)核 Markdown、IME、混选、取消、切换、10／11 张边界及粘贴／拖入累计，实际图片 owner 见 [Native](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)。

[ImageGallery](src/desktop/ImageGallery.tsx)统一待发送附件、用户消息和工具图片组的原图预览。列表按宿主提供的稳定 ID 与原顺序切换，不按名字或内容去重；同组保留失败项的位置。每次只准备当前图片，切换、关闭、scope 改变或失去读取资格会取消旧准备并释放所属 URL。宿主仅在同一活动会话短暂同步时设置 `retainGallery`，保留当前已显示的图片，取消未完成的读取，恢复后再准备当前选择。共享层只接受四种已准入图片的本地 URL 或宿主 Blob loader，不读取路径或网络图片；缩略图与原图源分开。`ImageGallerySurface` 复用 Dialog 的模态、焦点与键盘行为。顶部原生选择器切换同组图片和缩放比例，Esc 优先收起选项。当前图片和候选图片分开渲染，候选不占滚动空间。新图解码成功后与名称、序号和初始位置同步提交。同源清晰度升级保留缩放和位置。首次加载的圆环位于空画布中央，切图时改在当前序号旁预留的位置显示，均延迟 180ms 出现。切图圆环的无障碍标签提供目标序号和文件名。切图等待或失败时，停止对保留画面的缩放和拖动，失败后显示目标名称、序号并允许原位重试。

[图片画布](src/desktop/use-image-gallery-viewport.ts)按视口和图片尺寸计算适应比例。Ctrl／⌘ 加滚轮以鼠标位置为中心，加减按钮以视口中心为准。手动缩放保持实际比例，原始大小从左上角开始。画布使用隐藏滚动条的原生滚动容器，拖动通过指针捕获调整两个轴的滚动量。普通滚轮优先上下浏览，仅横向溢出时转为左右浏览。超出边界不带动背景滚动。

`ImageGalleryHostContext` 允许 Native 将同一展示交给受限原生浮层，UI 不取得文件读取能力。Native 可另提供原图尺寸和[区域显示适配器](src/desktop/ImageGalleryDetail.tsx)。滚动稳定后按 EXIF 校正的原图坐标请求可见区域，只接收有界本地显示 URL。当前与候选区域最多两块，解码成功才替换。切图、取消、失败重试与关闭均以准确源身份隔离。

`Composer.context`允许宿主展示独立上下文卡片；`contextHasInput`只表达宿主已有待提交上下文，让空正文也能明确发送，并在活动Run时与停止按钮正确区分。它不准备附件、不构成授权，也不改变草稿文本；宿主仍以sendDisabled核准备、未知提交和准确版本。Native网页注释的元数据／图片与Main证明由[Desktop owner](../../apps/desktop/docs/conversation.md#agent-浏览器观察与人工操作)负责。

文件卡片由 [AttachmentFileCard](src/desktop/AttachmentFileCard.tsx)供 Composer 与 Native 历史共用，图标依赖由 UI workspace 拥有。文件选择 port 的有限 `file_picker_restart_required` 错误显示完全退出后重新启动的操作提示，其他失败沿原通用重试文案，不把宿主异常原文带进界面；两类失败均保留输入且不触发发送。旧主进程判断由 Native 适配器负责，UI 不识别 IPC 或其他原始错误码。

正式 UI 根入口与 Desktop 构建内联[声明的普通浏览器依赖](scripts/bundled-dependencies.ts)，React、React DOM 和 Client 保持外部身份；原 CSS 与许可全文保留。Markdown 的 github-slugger、lowlight 和 mermaid 也由同一构建内联，避免其开发依赖进入运行闭包；remark-math／rehype-katex 继续按现有外部依赖资格分发，KaTeX CSS／字体保持完整，不跳过许可检查。TUI 在[同一次 splitting 构建](scripts/build-tui.ts)输出展示入口及 `@kite-ai/ui/tui/ink`，CLI 的 renderer 与 hooks 共同使用这份 Ink。锁定 Ink 7.1.1 的 DEV/devtools 分支在构建核实原文件结构后固定关闭，环境与普通组件参数不能开启。原行为与真实客户端验证边界见[闭包成本决定](../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)和 [Terminal owner](../../apps/cli/docs/terminal-release.md)。

[同次 Ink 构建适配](scripts/ink-output.ts)只绑定 Ink 7.1.1 的准确 `output.js` 物理路径，校验唯一原行序列化结构后，为所有单元均无样式的整行直接拼接字符；任一单元有样式仍使用原 ANSI 序列化。空白单元分配、宽字符覆盖、裁剪、行尾空白处理及原输出顺序保持，未知版本或结构拒绝构建。没有修改安装依赖或增加运行开关。[实际编译对照](test/tui/ink-output-build.test.ts)3项／265断言通过，核原版与编译版的 Unicode、重叠、裁剪、颜色、链接、转换器和完整 9,000,025 字节正文。2026-10-24 Windows x64／Bun1.4.3 的独立 `Output.get` 对照中，80列／75,001行原版3.10–3.45秒，适配后0.66–0.70秒；此为渲染函数范围，完整正式候选资格仍由 Terminal owner 维护。

当前 TUI 复用原 Ink 展示，输入、消息／工具阅读、审核和管理面板经公共 Server port 接入；功能迁移、普通模式与显式测试诊断由[终端 owner](src/tui/README.md#原-ink-展示与明确测试诊断)维护。Desktop 的[诊断展示 context](src/desktop/diagnostics.tsx)默认 false，回复失败技术详情与客户端面板只按显式测试值显示，不从 `NODE_ENV=development` 等环境名推断。dev／prod 客户端不得开启测试专用调试功能，测试 fixture 可显式提供 true；Native 另外执行构建常量的关闭门禁，见[Desktop owner](../../apps/desktop/docs/input-and-startup.md#普通客户端与测试诊断)。这份展示开关不扩大控制权限。

## 原桌面展示层

[新对话](src/desktop/NewConversation.tsx)只为宿主确认有提交或本地分支的 Git 项目展示分支与「更多设置」。工具栏分支和设置中的起始分支共用选择器，各自保留所选值。起始分支菜单将实际检出的分支合并到顶部的「当前分支」项，收起时显示分支名。设置内的悬停底色只绘制在可操作的选择框上，开关所在行保持透明，键盘聚焦显示描边。[SessionPage](src/desktop/SessionPage.tsx) 在宿主证实实际会话已创建时，使用真实会话的侧栏和标题并收起输入框上方的新对话设置。[首发工作树工具行](src/desktop/WorktreePreparationActivity.tsx)显示该次尝试的创建进度、取消进度或结果，并在展开内容提供「取消」。后台资源回收阶段沿用该次取消或失败结果。首轮接管使用同一消息与工具行的展示身份。工作树创建和取消由[Desktop owner](../../apps/desktop/docs/session-controls.md#native-新对话准备与首次发送)负责。

[Conversation](src/desktop/Conversation.tsx) 的消息视口使用 shadcn/ui Message Scroller。启用窗口历史时，[TanStack Virtual](src/desktop/conversation/use-conversation-virtualizer.ts) 按稳定条目身份确定挂载范围、测量行高并提供总高度。Message Scroller 提供视口和内容容器。首次打开窗口历史时，等消息准备好再挂载消息列与尾部占位，使用 `defaultScrollPosition="end"` 和仅作用于视口的 `data-pending-scroll` 样式完成初始定位。已有阅读位置或定向跳转时使用 `start`，由 Conversation 恢复锚点。后续滚动写入归 Conversation。用户向上滚动后，若较早的行已取得焦点但浏览器尚未发出滚动事件，[阅读状态](src/desktop/conversation/use-conversation-state.tsx)保留实际位置，避免聚焦时挂载行导致按钮在按下与松开之间移出视口。其他历史可通过 `content-visibility` 推迟已知行高的离屏布局。首次构建长历史先挂载近期条目，较早的条目以可中断的 React 更新逐批插入。插入时跟随最新内容的视口留在尾部，手动阅读时保持当前消息的位置。键盘全选及消息刻度可立即补齐尚未挂载的已读条目。用户气泡根据浏览器报告的正文尺寸决定是否提供展开按钮。实际窗口验证见 [Desktop owner](../../apps/desktop/docs/conversation.md#大会话首次构建)。

[会话索引](src/desktop/conversation/use-conversation-index.ts)独立维护工具归属、子任务和轮次状态，相关行与顺序不变时复用。超长轮次沿同一视口[按接近程度挂载](src/desktop/conversation/HistorySection.tsx)未访问的短中间正文和成功文件读取组。已挂载内容随原折叠面板保留，定向跳转和全文选择直接准备全部所需内容。单独的长纯文本段经[固定 Markdown 解析器](src/desktop/markdown-parser.ts)核实段落边界后还原原文及位置，含上下文语法的内容回退完整解析。

宿主通过 `hasOutputBody` 标记另行存储的非空回复正文。即使行内预览为空，[会话行](src/desktop/conversation/use-conversation-rows.ts)也在消息保存后保留正文阅读器和前面的思考行。该标记不提供复制内容或读取权限。

会话工具、思考和轮次详情共用按展开状态挂载的内容。首开和恢复只为实际展开的内容建立 DOM，避免挂载时同步查询折叠动画样式。触发器关联同一内容 ID。打开短会话中的工具时保存当时的阅读位置，后续正文首次撑满视口也保持原位置，用户回到底部可恢复跟随。 [折叠内容](src/desktop/DeferredProcessContent.tsx) · [桌面回归](test/isolated/desktop-deferred-process.test.tsx)

[阅读位置](src/desktop/conversation-window.ts)优先跟随视口顶部正在阅读的内容。顶部落在处理过程时，思考详情随后补齐也保持该过程的位置。顶部落在正文时，按原消息身份恢复。[滚动处理](src/desktop/conversation/use-conversation-state.tsx)让尚未投递的手动滚动先确定新位置，避免尺寸观察或流式更新抢先写回旧位置。首屏测量结束后，[输出文件卡](src/desktop/OutputFiles.tsx)只在自身数量发生变化时请求校正。[锚点回归](test/isolated/desktop-conversation-window.test.ts) · [滚动回归](test/isolated/desktop-conversation-scroll.test.tsx)

[会话视口](src/desktop/conversation/use-conversation-viewport.tsx)通过 `deferredTools` 接收需要按可见范围或按展开读取的轮次。仅观察允许读取的当前会话，预挂载和全选不会让整段历史发起工具读取。恢复已展开的过程时直接请求对应轮次。全选后，只要非空文本选区仍与正文视口相交，就保留完整的已加载正文。清除选区或选中其他区域的文字后，恢复按视口挂载。[全选、手动上滚和消息导航回归](test/isolated/desktop-conversation-window-dom.test.tsx)

桌面会话从首次挂载起按视口和邻近条目显示。活动轮次在远离视口时单独保留，未选中的中间历史无需连带挂载。原生滑块越过已挂载范围时同步补齐。宽度变化后旧行高暂供离屏区估算，挂载后按小数像素重测。后到的输出附件改变原行高度，手动阅读继续使用附件出现前的消息锚点，已经贴底的视口随新高度贴底。聚焦行及文本选区覆盖的行保留在树中。已有思维链的折叠容器在后续步骤暂未核实期间继续使用原开合状态。[行高与锚点](src/desktop/conversation-window.ts) · [思维链](src/desktop/ConversationTrace.tsx)

分支继承轮次可以在过程结构核实期间使用原回复与过程开关。过早展开会保留所选开合状态，较早的同轮记录与工具事实到齐后发布工具组。已有可读过程沿原展开状态，等待确定归属的子 Agent 行只参与原位置划分。[过程呈现回归](test/isolated/desktop-conversation-presentation.test.tsx)

桌面会话在启用双向窗口前让全部已读条目进入正常布局，滚动范围由浏览器实际排版确定。超长会话使用覆盖已读历史的行高表，已测行沿原身份复用高度，未测行暂用估计，离屏区以行高合计占位。跟随视口按原回复和原输入共同确认锚点，范围使用正文的自然高度。原输入随补页出现时按完整轮次重新计算，手动阅读仍使用原消息锚点。[会话视口回归](test/isolated/desktop-conversation-window-dom.test.tsx)

主会话和子详情共用从上到下的自然排版。首次打开缺少起点的历史时，视口按真实排版量测已读片段。片段已可滚动时从实际末尾揭示，仍放得下时让较早记录继续补入；读到起点后按完整内容定位。已有阅读记录和显式消息定位沿原锚点恢复。窗口放大使内容放得下时，跟随视口采用滚动位置零。文件卡稍后出现时在原轮次校正位置。后台重读和权限确认由宿主独立处理。[会话视口](src/desktop/Conversation.tsx) · [会话读取 owner](../../apps/desktop/docs/conversation.md#大会话首次构建)

[SessionPage](src/desktop/SessionPage.tsx) 在桌面端通过 `browserStartTools` 将变更和执行轨迹放在浏览面板新标签页。`openTool` 按工具种类复用会话内已有标签，摘要和文件链接也走同一入口。

[资料空间](src/desktop/OutputLibrary.tsx)在「全部资料」旁展示完整结果数量，按文件名、来源会话、文件大小和本地收集时间排版。文件名沿用交付卡片的扩展名保留方式。同一分钟内同名文件的时间显示到秒。点时间表头可切换新旧顺序，未记录时间的文件始终排在最后。排序不改变原文件目标或发起新查询。切换查询时由宿主提供上一次完整结果并标记 `stale`，列表保留绘制但暂停交互，空列表同样保留其原状态。`SessionPage` 将宿主的文本剪贴板写入方法通过 `ClipboardWriteContext` 提供给资料空间和插件页。插件示例由 `useTextCopy` 返回局部失败状态，重试成功后在原处显示成功标记。`SessionPage` 在资料空间和插件页省略会话标题栏，来源会话激活后仍由原资料页管理浏览和预览。[共享样式](src/desktop/style.css)为三页统一居中内容宽度、顶部留白和搜索行。滚动区两侧预留等宽的原生滚动条空间，三页通过 `utility-page-filters` 共用胶囊圆角、6px 按钮间距及 `--control-selected` 选中底色。资料空间与定时任务的 `utility-page-row` 使用同一层 4% 前景色提示悬停，不增加边框或阴影。指向可用的独立 `plain` 或 `ghost` 图标按钮时，图标使用正文色。行尾的「更多」按钮本身保持透明。筛选按钮沿用 `aria-pressed` 或页签的 `aria-selected` 状态，窄区保持单行并可横向滚动。主操作复用公共 Button 默认尺寸，筛选选项采用紧凑尺寸，搜索框用公共 Input，内容宽度不超过 680px 时独占一行。

审批方式入口按输入框的实际可用宽度切换文字显示。输入框内容宽度不超过 400px 时，按钮隐藏模式名称，通过悬停提示和无障碍名称提供当前方式，菜单继续显示各模式的完整名称和说明。

桌面会话的标题栏、正文与输入区留白、消息气泡、刻度和新对话控件使用同一套基础样式。正文和输入区保留 740px 最大宽度，随分栏可用空间自然收缩。标题栏与输入区的实测高度继续决定正文和刻度的可用空间。

独立工具记录和无最终回复的 Trace 轮次遇到下一条顶层用户消息时，由[会话共享样式](src/desktop/style.css)保留普通消息间距。方案审阅卡独立显示，和同一 Run 中紧邻的正文或工具记录共用轮内块间距。最终回复的尾部留白由回复容器保留，使长短历史在复制行后使用同一间距。复制和时间由真实消息的元数据决定。工作树失败后的发送占位、折叠开合及持久历史由 [Windows 实窗夹具](../../apps/desktop/test/native-startup-worktree-electron-runner.fixture.ts)核对。

已挂载的内容读取器可以加入 [SessionPage](src/desktop/SessionPage.tsx) 同一次首次显示，读取结束或组件卸载时释放等待。已可读的页面直接接收后续内容，切换会话后由新页面自己的读取和布局决定首次显示。

[SessionPage](src/desktop/SessionPage.tsx)为主会话启用[消息导航](src/desktop/ConversationMessageNavigation.tsx)。刻度来自已挂载的主输入，沿用消息展示身份，发送占位交给持久消息时保留同一刻度。正文 viewport 高度不足时才挂载刻度条。刻度条在标题栏和输入区之间居中，高度最多为可读空间的 50%。内部复用 ScrollArea 的纵向渐隐，隐藏原生滚动条；刻度溢出时可独立滚动。正文阅读位置或可用高度变化时显示对应的当前刻度，键盘操作期间保持焦点刻度可见。点击刻度写入原正文滚动区并保存阅读锚点，历史补入、缓存恢复与回到最新消息沿用 [Conversation](src/desktop/Conversation.tsx) 的阅读状态。

`Composer.confirmFullPermission`允许宿主提供由 Composer 持有的异步确认。只有当前范围、权限与回调均匹配且结果为 `true` 时才调用原权限变更。原生已有会话通过 `fullPermissionRequest` 将确认交给[会话层](../../apps/desktop/docs/session-controls.md#原会话输入区权限与停止)，Composer 负责菜单入口和按钮等待状态。Web 及其他未提供宿主确认的调用保留 DOM 确认及风险文案。[权限DOM回归](test/isolated/permissions-dom.test.tsx)

[ApplicationConfirmationDialog](src/desktop/FullPermissionConfirmationDialog.tsx)集中维护完全权限与移除空间两种应用确认的固定内容和相同视觉组件；Full包装继续由Composer的Web路径复用。取消保持默认焦点，Esc取消，危险操作按钮使用共享红色样式；组件只返回用户决定，不执行权限变更或空间移除；Native退出应用保留系统原生确认框。Native在独立WebContentsView渲染同一组件、CSS和主题，Main拥有原生层序及跨视图焦点；临时失败message由Native owner负责，不复用此模态组件。

[共享主题](src/desktop/style.css)集中维护暖红、偏红的暖橙、柔绿、偏深的蓝色和淡紫，分别表达异常／危险、警告／注意、成功、信息和重要提示；正文、主操作、选中态和焦点使用中性灰阶。`--destructive`负责文字／图标，`--destructive-fill`及hover／pressed变量负责白字实心按钮，错误提示使用`--error-background`与`--error-border`；公共危险按钮和无效表单的焦点环使用75%异常色。`--success`及底色同时供成功提示、配置圆点和diff新增使用，diff删除沿异常色与底色。`--info-foreground`／`-background`／`-border`供信息提示、输入区的一般引用、浏览器标注与错误页图标使用，`--important-foreground`供重要提示和最高思考程度使用。Markdown五类提示直接消费对应语义色，与图表的中性线条颜色解耦。子 Agent 使用独立的十个身份色槽，深色主题用亮色，浅色主题用对应的深色。桌面从完整目录交付同一父会话内的子会话首次创建顺序，共享组件据此分配形状并循环分配颜色。未接入目录的独立视图可从稳定身份获取外观。代码diff的addition／deletion也消费这套颜色，字符串、数字等语法高亮保持各自颜色；Native内容框继承共享状态色，提供商提示与删除按钮沿相同文字／底色及填充阶。

2026-11-07，警告色微调：浅色`--attention-foreground`改为`#9b4f34`，深色改为`#e5a184`，权限图标、名称、说明、警告提示底色与同族色槽通过原变量同步。生产CSS与单文件Biome通过；实际Native权限菜单在隔离浏览器逐步核深浅主题、打开、方向键高亮“完全访问”和Escape关闭。图标、名称与说明计算色一致，菜单普通／高亮文字对比度最低5.36:1；按源码配对的12%提示底色核对最低4.97:1。关闭后仍为自动审核、原草稿保留，无页面错误或警告。本轮只改两个CSS色值，沿用前述未变组件的193项行为回归与类型结果；未重验完整安装版或其他平台。本机原始证据已缺失。

2026-11-07，Windows x64／Bun1.4.4，`5d39518e1`加本轮语义色调整：公共选择器、侧栏、Native提供商与页面、浏览器控制装饰及子Agent显示六份完整回归193项／4842断言通过，UI／Desktop类型、八文件Biome与生产Vite编译通过。隔离浏览器逐步核实际组件的深浅切换、危险按钮与提供商按钮悬停、错误输入／危险按钮键盘焦点、确认框打开与取消、五类Markdown提示、未读圆点和diff；40组实际文字／底色组合最低4.78:1，错误焦点环最低3.52:1，信息蓝边界相对纯白／深灰底最低3.29:1。另核深浅主题下六个身份色槽与浏览器错误图标共14组颜色，以及可信网页蓝框／光标开启、关闭与焦点不拦截，固定中蓝相对纯白／深灰底最低3.29:1；关闭后标记卸载，表单原值保留，页面无错误或警告。颜色交互与危险分支为隔离生产组件证据；普通Windows窗口仅作只读观察，未重建完整安装制品或验证真实浏览器租约，不扩大原平台与发布资格。本机原始证据已缺失。

2026-11-05，Windows x64／Bun1.4.4，`76e49e317`加本轮配色diff：[权限DOM](test/isolated/permissions-dom.test.tsx)与[Native确认框DOM](../../apps/desktop/test/isolated/native-global-dialog-dom.test.tsx)两个完整文件26项／239断言通过，沿原身份、取消、失效与主题切换核实，不改变权限或操作语义。源码色值的深浅主题共26组正常文字／背景对比度检查通过，最低4.63:1；两份CSS的Biome检查通过。隔离生产组件样式已编译；电脑操作因无法可靠识别本机浏览器地址而停止，实窗视觉与交互过程尚未完成验收，不以DOM或色值计算代替这项资格。

`SessionPage`手动动画收起准确已展示浏览器时，关闭意图立即更新，同scope原页仅保持到既有布局rAF开始，再同批撤页与折叠。立即重开、scope／active tab／host panel替换和无布局都退休pending；不为保画面恢复旧owner或延迟真正覆盖／隐藏。普通详情、导航及已有网页直接展开时序保持。[同提交与退休回归](test/isolated/desktop-session-page-render.test.tsx)只证明状态与面板目标，真实原生过程归上述Desktop owner。

`useSessionTabs`把明确关闭浏览器标签与scope变化／组件卸载分开。关闭回执失败时只合并回准确原标签，保留后来选择、标题及其他标签改动；同 scope 往返也不能接纳旧 owner 回执。关闭结果未确认时恢复原标签和关闭控件。最后一页因关闭而收起时，只为同一次失败恢复展开一次。后续新开标签和其他页面的选择一起保留。后两者只结束界面观察，由Native Pane撤下呈现，Main继续持有网页；私有restore可交付同scope的全部存活页及activeId，保留旧单page消费形式。恢复清单不授控制权，迟到或错误scope不发布。不同网址的Agent新页保留已有标签，后台会话不因恢复清单抢占当前选择；任务持有的标签点 × 只移到后台，普通页或已交还页面的关闭请求才交宿主核验当前 scope 和原页。实现和真实资格归[Desktop owner](../../apps/desktop/docs/browser.md#统一浏览器入口候选2026-10-28)。

[SessionPage](src/desktop/SessionPage.tsx)的可选`tabsScopeKey`独立持有标签model、选中页、展开意图及已处理请求的展示身份，缺省沿原readingKey。Native以已知Store／当前选择意图提供稳定scope；正文读取、Caller generation或暂时缺少selection不应重建同一会话的标签，实际Store／会话变化仍重置展示。正文Conversation与历史readingKey、恢复准入browserRestoreKey和宿主权限均保持独立，稳定tab scope不恢复旧reader或操作资格。

配置 `onOpenMessageLink` 的宿主通过会话正文的链接上下文接收网页地址。`browserTabRequest.onOpen` 获得 [SessionTabs](src/desktop/SessionTabs.tsx) 选定的会话消息浏览标签 ID。通过面板入口自动创建的默认空白页可以接收消息链接，显式新增及 Agent 恢复的普通网页标签各自保留。宿主按原 ID 恢复页面时也恢复消息链接的目标，实际导航和权限由宿主负责。

[SessionTabs](src/desktop/SessionTabs.tsx)只在宿主fresh restore明确返回`reveal:true`且准确activeId存在于本次页面列表时，投影一次展示恢复意图。SessionPage等读取与恢复结算、准确browser tab仍存在且页面未被covered／其他详情面板替代后，才恢复原右栏并选择该页；普通restore不自动打开。按scope／page记录已处理意图，用户主动收起优先于迟到或重复reveal，A→B→A不复活旧请求；关闭原tab后也不展开另一页。该字段不保存截图或授予网页控制。[tab展示回归](test/isolated/desktop-session-page-render.test.tsx)、[标签生命周期](test/isolated/desktop-session-tabs.test.tsx)与[Native完整Root回归](../../apps/desktop/test/isolated/native-browser-restore-root-dom.test.tsx)在2026-10-30完整三文件24项449断言通过，覆盖selection暂不可见、fresh恢复、完整Root重挂载、旧请求与用户关闭；UI／Desktop类型通过。JSDOM和受控宿主证据不代替真实Electron连续画面，实机资格归上述Desktop owner。

子详情标签通过 `SessionChildTabRequest.childAgentIdentity` 与环境卡、工具消息和审批共用 `ChildAgentIcon`。已核实的创建消息用同一身份配色渲染图标和整行标题。身份配色使用独立的深浅主题色槽，异常状态沿共享语义色呈现。后续操作行保留中性色。重命名和同一子会话的不同任务沿用原图标。标签去重及读取按原 Session／Execution 处理，缺身份时使用通用图标。

`BackgroundExecutions` 的每个子 Agent 行在名称前复用 `ChildAgentIcon`；宿主通过 `childAgentIdentity` 交付稳定的原 Store／子 Session 身份，缺身份时使用默认小猫头像，不以标题或任务状态分配外观。摘要中已确认启动和运行的任务使用对应动画，状态过期或核对期间静止。详情按钮只给右侧箭头应用辅助色，子 Agent 图标保留共享配色，文字继续单行省略；无详情回调时名称行也保留图标。原详情导航、停止和只读边界保持。

`ToolActivity` 与轻量 `ToolRow` 显示宿主核实的目标文字，沿原单行布局省略长目标，原生 `title` 保留完整展示文本；网页目标先经原去敏规则再进入文字与悬停提示。目标本身不提供文件或执行权限，原文件打开回调仍由宿主单独授予。Native 的参数来源、版本白名单及父／子详情交接归 [Desktop owner](../../apps/desktop/docs/conversation.md#原工具过程与结果阅读)。

宿主核实的普通文件缺失由读取明细显示灰色“文件不存在”，沿成功观察呈现，不生成空正文、假行数或失败红色。该显示只接受原 Files 结果及准确来源，不把真实失败或未知转成缺失；原文件打开资格独立核验。[Desktop 实际过程记录](../../apps/desktop/docs/conversation.md#原工具过程与结果阅读)覆盖单次输入、读取、完成与刷新重开，不由组件最终截图代替全过程验收。

[Conversation](src/desktop/Conversation.tsx)的主消息区采用可聚焦、具名的原生滚动section，保留原跟随／手动阅读／全选和缓存viewport身份，不再装配主消息区的Radix content包装、thumb轮询与scrollbar ResizeObserver。`SessionPage`在已有首次布局／窗口resize测量中按真实原生滚动条占位同步正文、输入区和准备页留白，overlay与传统滚动条不硬用同一宽度；只在值改变时写CSS变量，原工具详情的独立ScrollArea继续按各自reader规则工作。

Native 的 SessionPage 传入 `preserveReadingAnchor`，让 Conversation 在一个滚动区显示已核实的全部消息。Ctrl/Cmd+A 选择会话中可见的正文。轮次索引、未读占位及滚动到边界时扩充窗口已移除。

消息元素沿稳定身份和相对视口偏移恢复阅读位置，覆盖同会话更新和缓存重开。未保留整页 DOM 的长历史在本窗口已有完整布局测量时，先挂载阅读位置周围的真实消息，随后分批补齐同一个滚动区。测量复用要求原阅读范围、消息顺序、列宽及设备像素比匹配。无法核对时沿用完整布局。跨段定位会先挂载目标内容，键盘遍历与全选会补齐原有正文范围。折叠详情继续按需读取。 [范围计算](src/desktop/conversation-window.ts) · [会话恢复回归](test/isolated/desktop-conversation-window-dom.test.tsx)

[DeferredProcessContent](src/desktop/DeferredProcessContent.tsx)在首次展开时才创建轮次过程和[工具组](src/desktop/ToolActivity.tsx)的明细。单行变为默认折叠的组时只显示摘要，避免收起动画短暂显示未打开的内容。已经展开的步骤保留原节点。用户手动收起时，明细在退出动画期间继续更新，动画结束后卸载。[挂载回归](test/isolated/desktop-deferred-process.test.tsx) · [窗口逐帧回归](../../apps/desktop/test/isolated/native-reasoning-render-electron.test.ts)

主消息区使用上述原生viewport，会话中的嵌套详情由ScrollArea的原生分支承载。CodeBlock的header／footer间距选择器限定在同一个块内，避免外层`group:has()`使追加消息反复失效整棵turn样式树；默认及small尺寸的间距和现有Shell／Markdown覆盖规则保持。成本登记以不可变token区分同resource的新旧登记，迟到注销不能删除新登记或owner释放责任；DOM缓存预算和完整成本测量准入不变。缓存entry变更回调在渲染闭包外构造，只捕获原retire函数、准确key和entry，避免仍在缓存的entry经共享闭包保留旧entries Map及已退役的空portal；保留原成本扫描、暂停、释放与所属scope核验。

折叠内容共用尺寸过渡。异步详情没有正文时保持零高度，正文或失败反馈就绪后开始展开。只有一个可展开步骤的思维链由步骤自身完成展开。宿主的工具差异读取同时接收本行和上级过程的展开状态，以便收起时释放读取。

[阅读锚点](test/isolated/desktop-conversation-window.test.ts)、[连续历史 DOM](test/isolated/desktop-conversation-window-dom.test.tsx)、[滚动](test/isolated/desktop-conversation-scroll.test.tsx)与[原展示](test/isolated/desktop-conversation-presentation.test.tsx)核对连续阅读、跟随、全选与恢复。[折叠工厂](test/isolated/desktop-deferred-process.test.tsx)、[工具聚合](test/isolated/desktop-tool-aggregation.test.tsx)和[缓存](test/isolated/desktop-conversation-cache.test.tsx)核各自生命周期与身份。

[阅读锚点](src/desktop/conversation-window.ts)重复恢复时沿用已核实仍挂在当前视口的原节点，节点替换时按保存的展示身份重新定位。弱引用随节点释放。[阅读状态](src/desktop/reading-state.ts)核对实际保存的展开项，直到各项确认或已读历史扫描结束。

[SessionPage](src/desktop/SessionPage.tsx)用共享 [NativeScrollbars](src/desktop/components/ui/scroll-area.tsx) 上下文统一普通会话的原生滚动：消息内详情、左右侧栏、宿主注入内容和 Portal 中的模型选择均继承；定时任务沿原模式。原生分支保留 viewport 的 ref、事件、双轴方向、具名 region 和渐隐，省去 Radix 内容包装及自绘轨道。会话内原生滚动条使用 `scrollbar-width: thin`，WebKit 回退轨道为8px；会话留白仍由真实占位测量。模型提供商的键盘定位改用共享 viewport 标记，不依赖 Radix 私有属性。原生 viewport 的 wheel 监听为 passive，只撤销待完成的键盘定位，不 `preventDefault` 或写祖先 `scrollTop`，边界交接与惯性交给浏览器；非原生分支保留原 wheel 接管。

工具详情继续在原项下展开，文件差异、Shell、问题与通用结果各自保留已有 reader。公共 [ScrollArea](src/desktop/components/ui/scroll-area.tsx) 的 `chainScroll` 还保护键盘边缘阅读：仅在 viewport 自身接到无修饰 Home／End 时，在原生滚动后将该边缘移入可滚动祖先的可见窗口；若相应展开动画仍在进行，等待其真实结束再核一次当前焦点和边缘。其他按键、焦点转移或卸载使旧定位失效，不拦截子控件、选择快捷键或取消原生默认行为。冷读会话时保留加载状态的无障碍名称，等待超过 180ms 才显示转圈图标。聚合上限为 400px。活动轮次的正文后接工具时，末尾过程块沿用回复操作区的最小高度，避免移除预留空间使阅读列回跳。[滚动回归](test/isolated/desktop-file-diff-scroll.test.tsx)核边缘可见性、无重复位移及子控件隔离；实际像素仍由 Desktop 浏览器旅程验证。

TUI [通用工具结果](src/tui/ink/ToolCardBlock.tsx)保留单行300／多行每行200字符、最多五行的有界预览；任一字符或行裁切均显示省略提示与 `Ctrl+E` 完整已保存结果入口，截取沿完整字素边界，不拆开代理对或组合 emoji。未截断内容不显示提示，原结果和执行目录读取保持完整。该规则不改变文件 diff、问答或 Shell 的各自呈现。

`ToolActivity` 的已知 `web_fetch` 使用地球图标、“读取网页”和原目标的网站／路径，省略协议、user-info、query与fragment，过长目标沿原省略与title阅读。单页准确成功只保留工具行，不挂载结果正文或原记录reader。已核对的批量页结果在同一行展示成功页数与总页数，展开仅显示按请求顺序排列的成功或失败状态及安全原因，不挂载网页正文或重新发起读取；这不修改Tool结果、Artifact或模型输入。失败及unknown仍保各自原详情，`web_timeout`仅补充不推断阶段的中文说明并保原代码。真实failed/rejected子工具的整个标题沿`--destructive`呈现，hover／focus／展开保持；重复结果标签仅供读屏，不参与行布局。聚合标题不因子项失败取得error装饰，unknown／等待／审批提示仍独立表达。DOM回归核同一聚合身份、状态转换、URL隐私与成功正文缺席，真实生产CSS的浏览器回归核整行颜色、目标截断、原因实际可读与原滚动合同。

`ToolActivity` 的 `toolDetailText` 不将 `source:auto/state:approved` 的通过理由混入工具详情；运行、成功、失败与未知结果均沿同一规则，工具原异常及 stdout／stderr 保留。批准盾牌与提示、拒绝／待人工／审批未知原因、原记录和宿主授权事实保持。纯显示筛选不删除 `Message.approval.reason`，也不更改执行状态。[聚合回归](test/isolated/desktop-tool-aggregation.test.tsx)覆盖未知工具、Shell、失败／未知、重读和原错误保留。

2026-10-25，Windows x64／Bun1.4.3，网页行与失败颜色这一轮：聚合／Native metadata／Native DOM 三文件66项／2519断言通过；页面13项／95断言及按原隔离方式单独运行的Sidebar9项／332断言通过，UI／Desktop类型、定向Biome、文档与边界检查通过。实际Chrome155在浅1280／深780px验证6个网页结果、成功正文不挂载、失败整行颜色与隐藏的重复标签、11种审批／结果、展开收起、原原因实际可见、键盘／滚轮／拖动及边界传递；25145份DOM／几何采样、10233帧中无页面错误，标题、外层阅读和输入区稳定，已人工复看关闭、悬停、展开及原因可见阶段。过程中实际发现收起的侧栏拖拽柄仍造成父面板2px横向溢出；仅在`data-open=false`时裁切其内容，修复键盘焦点带动整个内容区横移，展开柄和拖拽保持。不放宽原精确几何断言。上述为隔离生产组件及受控metadata验证，不代表重新构建并验收完整安装版。本机原始证据已缺失。

2026-10-25，Windows x64／Bun1.4.3／Chrome155、`3dc3a941f` 加本轮改动：共享聚合、Native metadata、Native 工具 DOM 与 Web Fetch network 四个完整文件66项／2510断言通过。原 long-group 浏览器 runner 使用实际 Native／共享组件与生产 CSS，在浅色1280px、深色780px两组逐步观察折叠、悬停、展开、关闭、11种审批／执行状态、键盘滚动及边界传递；20672份 DOM／几何采样、7328帧中均无自动批准理由混入可见工具正文，真实失败／unknown及拒绝全文保留，标题和输入区位置稳定、外层阅读位置保持，无页面错误。没有读取用户 Store或发送真实任务，不代表完整安装版验收。本机原始证据已缺失。

额外 tool-details 场景在嵌套文件差异尾部发现既有裁切：末行下缘546.875px而外层可见下缘535.1875px。隔离构建临时还原本次通过理由筛选前的逻辑后，得到相同几何失败；该场景与本次审批展示无关，未计为通过。保留原 [browser runner](../../apps/desktop/test/native-live-tool-aggregation-browser-runner.fixture.ts) 断言和两个证据目录 该组原始记录，未放宽差异阅读规则。本机原始证据已缺失。

Conversation 的 `systemKind:agent_result` 消费宿主已核实的报告来源。一份或多份报告触发自动汇总时，经同一个默认收起的信封通知展开成员行。通过共享组件单独呈现非开场回执时，一份报告直接使用子任务状态行，多份报告使用默认收起的 Trace 组。各成员复用创建状态行，点击按准确的 carrier Execution 打开原子会话。真实来源与读取由 [Desktop](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)及 Store 负责。

普通邮件使用 `systemKind:agent_message` 和宿主验证的 `agentMessage`，沿原接收 Run 的 turnId 留在同一处理过程。普通来信与自动汇总的开场通知共用信封折叠控件。行标题为「〔名称〕Agent 来信」，正文不完整时在标题提示。正文组件在展开时挂载，支持原 Markdown 与阅读状态。保留 `agent-message` 展示类别与 Agent 来源，不改成用户输入、工具执行或助手最终回复，正文中的批准文字也不生成操作入口。`data-agent-message-id` 沿原 mail ID，终态及冷历史保持同一份正文和一段过程。[共享邮件 DOM](test/isolated/desktop-agent-activity.test.tsx)与 [Native 投影 DOM](../../apps/desktop/test/isolated/native-transcript-dom.test.tsx)分别核来源、折叠与完整正文、不可读状态，以及活动、完成和冷历史的轮次顺序、单耗时与复制边界。

[共享字体样式](src/desktop/fonts.css)以 `--font-ui` 统一正文、控件与浮层。汉字与中文标点优先使用本机 Noto Sans SC，英文及缺失的字形沿平台界面字体。桌面独立窗口和沙箱预览的自绘控件也读取这份定义。`--ui-text-size: 14px` 是客户端默认字号，`body`、`.kite-client` 与会话字号变量共用它；挂到 `body` 的 Portal 因此保留14px正文，不通过修改HTML根字号缩放 `rem` 布局；基础层的原生按钮、输入框、选择器与文本框继承所属正文的字体，避免浏览器默认控件仍显示13.33px。普通通知、问卷基础文字、任务表单、右栏标签使用该基准，徽标、代码与辅助信息保留明确层级。共享 `Textarea` 统一使用 `text-sm`，移除 `text-base md:text-sm` 的宽窄差异；欢迎标题固定28px，通用页面一级标题固定36px，不再按窗口宽度变更字号。普通文字为 400，界面标题、设置名称与 `font-semibold` token 共用 `--font-weight-semibold: 600`；Markdown 标题、加粗和等宽代码保留内容层级。代码块、行内代码、Shell 输出与等宽配置输入共用 `--font-mono`。`font-synthesis: style` 保留中文斜体的倾斜效果。Native 阅读区变量由 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#复用原桌面展示层)接入。

会话、导航与右侧栏的共享 header 基准高度为48px，会话 header 上下内边距为8px；右侧标签本身保持 32px 高度。标签区只水平滚动，隐藏滚动条且不占用行高；该样式只作用于标签条，不影响内容滚动。整体提亮选中项，关闭按钮保持固定尺寸；超长标签按可用宽度省略，程序切换或调宽时仅在标签区露出选中项，不移动键盘焦点或滚动外层。`SessionPage` 的普通会话滚动 viewport 从标题栏顶边延伸至主面板底边；标题栏使用 85% 主体底色和 12px 背景模糊，输入区悬浮在底部，环境信息卡位置与标题栏下边线保持。局部 `ResizeObserver` 测量标题栏和输入区的完整外框高度，分别写入 `--session-header-height` 与 `--conversation-footer-height`，为首尾消息及键盘滚动保留对应空间；输入区变高时同步更新，卸载时释放观察器。主面板统一管理叠层：正文 viewport 在底层，玻璃标题栏居中，ScrollArea 轨道覆盖在右侧且标为 `no-drag`，只按实测标题栏高度下移轨道顶部并缩短轨道高度；全高 viewport 保持默认客户端区域，不整块声明 `no-drag`，避免伸到 header 背后的区域扣除 macOS 宿主的原生 drag 区域，不占用标题栏宽度，实际拖窗与验证边界归 [Native owner](../../apps/desktop/docs/input-and-startup.md#原消息复制与标题栏缩放)；正文视口、欢迎区与输入区通过 `--conversation-scrollbar-width` 在首帧统一预留8px轨道空间，浮动输入区不再等待 `SessionPage` 测量视口后改变右侧inset；输入区外围留白不拦截滚轮和滚动条；回到最新消息按钮位于输入区上方。布局只按实际渲染的顶部提示判断回退，Native 传入的空 React Fragment 不关闭效果；可见提示、读取错误与其他页面沿用正常布局。原 `Conversation` 继续管理跟随最新和手动位置。[布局回归](test/isolated/desktop-sidebar.test.tsx)覆盖空 Fragment、可见提示、页面往返与测量监听释放。

共享[桌面样式](src/desktop/style.css)通过 `--page-background` 和 `--background` 统一窗口、会话标题、阅读区、设置和右栏的底色。`--card` 用于面板和浮层，`--field-background` 和 `--message-tint` 分别用于输入区与用户气泡。`--primary` 与 `--primary-foreground` 成对使用，`--selection-foreground` 用于选中内容。消息里的网页、文件与行号链接使用独立的 `--markdown-link-color`，供正文和流式文字共用。原生透明侧栏、窗口底色和独立预览内的配色由 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#原主题与窗口背景联动)负责。

[会话摘要](src/desktop/BackgroundExecutions.tsx)在宿主提供 Shell 详情回调时将命令行显示为可键盘激活的按钮，停止仍是同行独立按钮。[浏览标签](src/desktop/SessionTabs.tsx)在会话范围内按原执行去重，仅挂载当前可见 Shell 页。Shell 预览复用共享滚动样式，命令与输出读取由桌面宿主负责。

提示词输入区由外框绘制 `--field-background`，计划审阅与普通审批共用 footer 高度和卡片底色，编辑器保持透明。计划审阅在完整正文就绪前只预留底部高度，读取与重试留在正文区。选项问卷、普通工具审批和计划审阅的标题、主要文字与按钮采用 13px，操作按钮靠右排列。计划意见输入与按钮共用圆角回复栏，输入框和按钮垂直居中并保持同行。跳过位于主操作左侧，主操作按非空白草稿在实施和发送修改建议之间切换。表单提交只处理修改意见。聚焦时只显示光标，外框不增加描边、外圈或投影，保留原有文字和工具栏位置。不可发送的箭头使用次级色，忙碌和停止仍保留主色。发送按钮的前景和填充在同一帧切换，避免深浅互换时出现同色帧。悬停动效只作用于箭头位移。窄输入区优先收紧工具栏间隔、截断模型名称，按钮仍保留原点击面积。系统要求减少动态效果时关闭箭头位移和欢迎图案动画。

[Sidebar](src/desktop/Sidebar.tsx) 的会话悬浮提示只显示完整名称与 `updatedAt` 的本地化时间；缺失或非法时间只保留名称。状态仍供列表标记与 `aria-description` 使用，不重复写入悬浮内容。

环境卡 [BackgroundExecutions](src/desktop/BackgroundExecutions.tsx)有业务名称时保留原名，无名称时普通环境信息显示“Shell”／“子 Agent”，仅诊断模式显示内部执行 ID；tooltip 和可访问名称遵循相同展示规则，操作仍传递原 ID。以可选 `busy` 表示短时校准：保留正文和停止按钮，沿 `disabled` 禁止停止并提供 `aria-busy`；`stale` 继续表示实际不可用／失败。首次子 Agent 读取同样只标记忙碌，不插入加载文字或提前显示空列表；真实 stale 仍撤销停止资格，以 `data-stale` 保留观察事实；“上次状态 · 待核实”等附加文案只在显式测试诊断中显示。环境卡忙碌时保留禁用按钮的原透明度和悬停外观，原 disabled、事件和真实异常显示保持；其他消费者默认透明度与行为不变。

审批模式在[Composer](src/desktop/Composer.tsx)共用 `HandIcon`／本地 `ShieldTerminalIcon`／`ShieldAlertIcon` 表示请求批准／自动审核／完全访问，自动审核复用 `Shield01Icon` 的轮廓并在内部加入 `>_` 终端路径，沿同一Hugeicons渲染与线宽；菜单与当前模式触发器消费同一映射。完全访问的名称、说明、图标与勾选统一使用 `--permission-full-foreground`，浅色为 `#b45309`、深色为 `#fb923c`；当前触发器的静态、悬停、聚焦及读取暂停展示保持同一橙色。Full确认框的图标继续与标题同用中性色，实际确认按钮继续实红色，不改变权限确认与范围隔离。

居中确认框与表单共用[对话框样式](src/desktop/styles/dialogs.css)。[DialogContent](src/desktop/components/ui/dialog.tsx) 使用 `layout="prompt"`，默认的 `panel` 继续服务设置、搜索、图片预览和其他专用面板。[AlertDialogContent](src/desktop/components/ui/alert-dialog.tsx) 默认采用紧凑布局，保留原确认语义。普通对话框和确认框按 dialog 与 alertdialog 角色开启原生文字拖选和复制，包括独立挂载的弹窗。两者共用半透明遮罩，距窗口边缘至少 16px，圆角 20px。紧凑确认框最大宽度为 420px，标题不带图标，提供右上角关闭按钮时，关闭等同取消。资料空间删除框只保留底部取消和删除按钮，正文加粗显示文件名。常规表单和表单预览的最大外宽为 38rem，标题行最小高度为 32px。定时任务和 GitHub 添加插件共用标题区、可独立滚动的表单正文和底部操作区。标题图标直接使用标题前景色，不带圆框或底色。弹窗的纵向滚动条贴右内边缘，内容保留原间距。紧凑对话框单独为关闭按钮留出文字空间。所有居中弹窗的标题均为 18px、600 字重、28px 行高，不随窗口宽度变化。紧凑确认框使用 12px 区块间距。常规弹窗在窗口至少 640px 宽、480px 高时，标题图标为 20px，正文字号为 14px，区块间距为 20px。较小窗口使用 16px 标题图标和 12px 区块间距。长名称可在任意字符处换行，标题与说明区可滚动，操作按钮靠右排列，空间不足时换行。完全访问沿[Composer](src/desktop/Composer.tsx)保留原确认范围、两条风险说明和取消优先的焦点。公共[Button](src/desktop/components/ui/button.tsx)危险变体继续使用独立实色填充变量 `--destructive-fill`／`--destructive-fill-hover`／`--destructive-fill-pressed`与白字，具体色值由共享主题的深浅两套语义色维护；其他警示文字使用 `--destructive`。

2026-10-25，Windows x64／Bun1.4.3：原Native新对话整文件82项／1666断言、UI／Desktop类型检查和定向Biome通过。实际NativeDesktop／Composer与编译CSS在隔离浏览器逐步核对浅色打开→取消→深色重开→390px换行→确认：风险保持原生两项列表、文案完整，图标与标题计算色在浅色均为 `rgb(34,34,34)`、深色均为 `rgb(237,237,237)`；底部边框0px，内边距24px，窄窗弹窗358px且两侧16px，无横向溢出或页面错误。取消保留原审批方式，明确确认后更新原控件；原Full范围隔离、取消和门禁断言保持通过。模式图标调整后，同一整文件82项／1666断言与UI类型检查再次通过；浏览器补验深浅主题菜单、Full确认、确认后入口及重复选择，举手／终端盾牌／警告盾牌清晰，浅色图标、名称、说明均为 `rgb(180,83,9)`，深色入口图标与文字均为 `rgb(251,146,60)`；修正普通触发器样式覆盖后复验静态颜色，不重复弹出已选Full的确认。终端盾牌补验菜单与底部入口路径一致，重新打开菜单及重复选择保持原审批方式，页面无错误。此为隔离模拟Bridge下的实际生产组件及样式验证，未重验完整Electron安装版。

共享 [Composer](src/desktop/Composer.tsx)把业务可用性与读取资格分开：`disabled`／动作禁用值表达真实业务状态，`readOnly` 与 `readGate` 表达范围交接及各动作尚未完成的读取。[ReadGate](src/desktop/ReadGate.tsx)由公共 Button 与 PromptEditor 消费，实际原生禁用和编辑器只读负责限制交互，视觉随业务状态变化。首发工作树创建时，宿主可让编辑器保持只读。Composer 不再缓存最近控件外观，也不靠逐控件 CSS 覆盖透明度。空草稿、提交中、停止中与真实失败照常显示禁用；Enter、表单提交、附件及权限回调同样核当前门禁。切换范围、确认范围失效或权限读取未就绪会退休 Composer 持有的 Full 确认。已有会话由宿主根据原会话身份和权限观察维护确认。同一会话后台重读时，模型浮层保持打开并暂停选择。切换会话时关闭浮层。`sessionLoading` 只描述普通读取状态，不授予资格。

目录、[定时任务](src/desktop/ScheduledTasks.tsx)、[文件操作](src/desktop/FileChanges.tsx)及共享[模型输入](src/model-input.tsx)／[输出](src/model-output.tsx)读取不显示临时加载文案，忙碌由区域的 `aria-busy` 和原控件状态表达。定时任务与文件操作只在读取完成后展示空状态，已有内容仍可保留；附件准备期间保持原文件名和预览占位，不插入准备提示；普通文件的在途准备仅保留忙碌图标、无障碍名称与“取消添加”，发送门禁和取消信号保持，失败仍可见。会话原转圈及其无障碍名称保留。[Composer](src/desktop/Composer.tsx)可由宿主传入 `sendLoading` 控制发送按钮转圈、忙碌语义和默认标签，缺省沿用 `sending`。编辑、提交和停止控件继续根据原有操作状态判断。

共享 [Composer](src/desktop/Composer.tsx)把内嵌菜单的鼠标事件留给菜单自身处理，菜单项及其文字不触发输入区空白处的输入框聚焦逻辑。审批触发器以 `permissionPending` 提供 `aria-busy`、`aria-disabled` 和切换中标签，保留原按钮与键盘焦点。触发、菜单选项和提交回调都检查等待状态，继续阻止重复切换。会话权限事实由 Native 宿主更新。

[PillSelectTrigger](src/desktop/components/ui/pill-select-trigger.tsx)复用共享 Button，统一13px/18px、28px高与胶囊圆角，传透按钮属性及ref供Radix Trigger使用；支持前置图标、后缀和向下/向右指示图标。项目/分支入口、模型入口与独立思考菜单入口共用该组件，标签可截断，后缀保持可见，展开反馈与减少动态效果集中维护。

选择器尺寸规范由[共享样式](src/desktop/style.css)的 `:root` 中 `--select-*` 参数统一拥有。项目／分支入口和选项、模型入口／思考面板／分组列表共用这些参数；Composer 模型与审批触发器及审批菜单主文本也消费相同的字号与行高。新增紧凑选择器应复用 `PillSelectTrigger` 和这些参数，不在业务选择器中复制字号或行高。调整默认密度只改该参数源；主题覆盖也应放在根或主题根，确保 body Portal 与页面内菜单取得相同值。

| 参数 | 默认值 | 用途 |
| --- | --- | --- |
| `--select-font-size` | 13px | 触发器、选项及菜单主文本字号 |
| `--select-line-height` | 18px | 主文本行高 |
| `--select-min-height` | 28px | 触发器及紧凑选项最小高度 |
| `--select-padding-block` | 4px | 紧凑触发器及选项上下内边距 |
| `--select-padding-inline` | 8px | 胶囊触发器及紧凑选项左右内边距 |
| `--select-icon-size` | 14px | 选择入口图标、箭头及模型勾选标记尺寸 |
| `--select-trigger-gap` | 6px | 胶囊触发器内部间距 |
| `--select-trigger-radius` | 9999px | 胶囊触发器圆角 |

高度按内容和最小高度共同决定，不以固定高度裁剪；换行选项自然增高，胶囊入口保持单行省略。菜单项圆角仍消费公共 `--button-radius`，弹层圆角消费 `--radius`。菜单宽度、列宽与容器留白由各菜单布局负责；Composer 原有普通文字入口保留6px水平内边距，审批菜单含辅助说明的多行条目保留组件库默认内边距，辅助说明字号独立。这些差异不作为紧凑单行选项的默认值。


新对话项目菜单由 [NewConversationContext](src/desktop/NewConversation.tsx) 显示项目名称与选中标记。`path` 用于选中、React key 和 `onProject` 回调。项目列表随目录展示，底部保留「添加项目…」操作。读取分支期间，分支控件可保留上次的显示并暂停选择，项目控件仍可操作。

`ProjectSelector` 供新对话与定时任务共用。两个入口都使用共享 Popover 和 Input 搜索项目，单个匹配时可按 Enter 选择，按 Escape 关闭后焦点回到项目按钮。新对话提供「添加项目…」。定时任务只列出已登记项目，两个入口都在底部保留宿主提供的「不关联项目」。侧栏同名会话分组省略项目重命名和移除操作。分支菜单使用 DropdownMenu。项目和分支菜单采用共享 `.context-menu` 的 13px 文字和 18px 行高。单行选项最小高度 28px，上下内边距 4px，右侧为选中标记预留 32px。菜单随内容调整，常规窗口限制在 160–240px，窄窗口随浮层可用宽度缩小。项目名和分支名均按单行显示，溢出时省略，悬停可查看完整名称。当前分支标记留在同一行。

带搜索的项目菜单沿用共享选项高度，以图标、标签和勾选三列排版。搜索框在聚焦和输入时保持透明，与标签使用同一左侧文字起点，分隔线在面板内对齐图标列。`PillSelectTrigger` 的前置图标跟随当前项目，选择具体项目时使用文件夹，选择「不关联项目」时使用与菜单相同的显示器。 [项目选择器](src/desktop/NewConversation.tsx) · [新对话回归](../../apps/desktop/test/isolated/native-new-conversation-dom.test.tsx) · [定时任务回归](test/isolated/scheduled-tasks.test.tsx)

共享[桌面样式](src/desktop/style.css)通过 `--control-hover`、`--control-selected`、`--control-pressed` 区分悬停、选中和按下。浅色使用半透明黑色，深色使用半透明白色。导航按下保持悬停底色，选中行使用更明显的底纹和前景色，保留原有字重。当前会话的选中状态与右侧的未读圆点分别表达。空间行内添加／移除等原本仅变图标的入口保持透明。状态标签等静态内容继续消费 `--accent`／`--sidebar-accent`；Markdown表格保持透明底与细线，代码使用独立的中性底色变量。Native 设置、菜单焦点映射与材质验证归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#交互状态与透明材质)，本层不取得壁纸或宿主材质读取能力。

2026-10-14 Windows x64／Bun 1.4.2，当前 `006b79d3` 工作树上的该变量修改：实际 Chrome headless 载入当前 Tailwind 编译 CSS 及共享 Sidebar／Button 的静态标记，用鼠标悬停核亮／暗、Mica／实色四种组合。亮色空间、会话、主要导航、用户按钮及设置返回样式与普通按钮均为 `rgb(236,236,236)`，选中会话与设置分类沿同值；临时替换 `--accent` 后亮色侧栏与按钮同步变化。暗色保原侧栏 `rgb(48,48,48)`，Mica 侧栏承载层仍透明。该次定向 Biome 核对保留了当时三项 `!important` 提示；此 CSS 核对不代证原生壁纸合成或完整客户端交互。

[SessionPage](src/desktop/SessionPage.tsx) 的外层 Group 分配导航与 `workspace`；工作区内的 `.client-content-frame` 包住第二层 Group，由它分配阅读区 `content` 和工具区 `details`。右栏开合只改变框内两区的宽度，外框到应用右侧的留白保持固定；描边、阴影、圆角与材质留白由 [Native owner](../../apps/desktop/docs/input-and-startup.md#windows-原生-mica)在共同外框上绘制。右栏展开时，工作区将两区合计660px最小宽度交给外层约束，保留紧凑窗口中导航让出空间的行为。布局取舍见[共同外框记录](../../.agents/notes/implemented/bug-fix/2026-10-20-session-content-frame.md)。

当前两侧可折叠面板在 [SessionPage](src/desktop/SessionPage.tsx) 通过 `ResizablePanel` 已有的 `style` 端口设置原 `overflow: hidden`，该值落在库默认 `overflow: auto` 的同一内容节点，保留原裁剪和滚动行为。会话阅读区由 [Conversation](src/desktop/Conversation.tsx) 使用共享 [ScrollArea](src/desktop/components/ui/scroll-area.tsx)，通过 `viewportRef`／`viewportProps` 保留原阅读视口与事件；内容容器由 Radix 生成，保留其内联 `display: table`／`min-width: 100%`。阅读列与轨道空间沿共享 CSS 约束，滚动跟随和阅读恢复仍由 Conversation 负责。

会话摘要沿[共享样式](src/desktop/style.css)直接切换停靠、浮层和隐藏状态。停靠列与会话及右栏在同一次布局内更新。页面内的会话标题栏横跨正文及摘要列，停靠摘要占标题栏下方的右列。[共享布局](src/desktop/session-page/use-session-layout.tsx)用未扣除摘要列的会话区宽度判断停靠或浮层，并将手动显隐选择保存在桌面本地存储中。宿主暂时省略面板时保留偏好。首发交接期间可预留停靠列，读取资格和面板入口由宿主在正式接管后开放。

[会话摘要](src/desktop/SessionSummaryOverview.tsx)的环境区展示执行位置和目录。宿主核实目标目录后启用原目录按钮。确认 Git 仓库后在「上下文」下方显示「变更」。变更行左侧显示分支名，长名称单行省略。有变更时，同一行右侧显示文件数和增删行数。关联工作树的宿主可提供两行数据和各自的打开操作，已打开的分支行显示选中状态。工作树或分支不可用时，在对应行提供具体状态。

2026-10-23，Windows x64／Chrome 155，以原[会话浏览器夹具](../../apps/desktop/test/session-shell-browser.fixture.tsx)和当时的生产编译 CSS 在 1440／760／390px 下逐帧检查原环境卡滑入、滑出及连续反向切换，并观察中间画面：位移覆盖完整卡片与右边距，尺寸保持，右边界裁剪，没有横向溢出或页面错误；系统减少动态效果时立即切换。此为隔离浏览器验证，未重验完整安装版 Electron。

`@kite-ai/ui/desktop` 的 [SessionPage](src/desktop/SessionPage.tsx)、Sidebar、Conversation、Composer、RightSidebar 与 shadcn 控件从原 kite-client-ui 展示源码迁入，保留原 CSS、交互和依赖版本；[样式导出](src/desktop/style.css)供正式 Native 的原 Vite/Tailwind 管线编译。此层不导入旧 workspace 或 Runtime，事实映射和写入 authority 属 [Desktop host](../../apps/desktop/docs/input-and-startup.md#复用原桌面展示层)。

[Sidebar](src/desktop/Sidebar.tsx) 的会话行通过宿主回调提供“…”浮层，阅读与菜单为同一行内的独立按钮，列表箭头仍在会话行之间移动。菜单与空间栏的原操作查询将用户选择传给 Native，目录身份、会话修订和回执由 [Desktop owner](../../apps/desktop/README.md) 核对。

桌面圆角在[共享样式](src/desktop/style.css)统一定义：面板、卡片、列表、菜单和提示框消费 `--radius: 16px`，输入框消费 `--input-radius: 16px`，普通文字按钮、图标按钮和菜单项消费 `--button-radius: 8px`。Composer 仅在内部实际 `button` 节点上将 `--button-radius` 设为 `9999px`，形成随高度夹紧的胶囊形；非 Portal 权限菜单的菜单项仍为8px。Tailwind 的 `--radius-xs` 到 `--radius-4xl` 仍作为面板圆角的别名，控件按自身用途引用对应变量。圆形控件、滚动条、调宽把手保留圆形或胶囊轮廓，拼接内侧和全屏容器保留必要的直角；Native 设置样式、Mica 面板及正文排版共用这些变量。调整只改外观，不增加请求、写入或阅读权限；实际编译后的值和窗口验证归 [Native owner](../../apps/desktop/docs/input-and-startup.md#统一桌面圆角)。

同一共享样式的 `--resize-handle-width: 1px` 管理调宽线。导航分隔以该值占位，收起时归零；阅读区与右侧工具之间的分隔始终不占布局宽度，以伪元素覆盖接缝，保留原命中区和键盘操作，避免右栏开合改变共同外框的可分配宽度。Native Mica 以导航分隔和内容留白计算玻璃导航的外侧间距，具体视觉边界与实窗证据由 [Native owner](../../apps/desktop/docs/input-and-startup.md#玻璃导航间距)维护。

[SessionPage](src/desktop/SessionPage.tsx) 通过 `schedulePanelChange` 协调分栏尺寸。左侧导航的 Group 使用 `data-animate-width`，面板、分隔与标题占位消费[共享样式](src/desktop/style.css)的 `--sidebar-motion-duration`／`--sidebar-motion-easing`，默认180ms／ease-out，受系统减少动态效果设置控制。右栏的 Group 直接应用目标宽度。鼠标、触摸与键盘调宽直接更新尺寸。

[Sheet](src/desktop/components/ui/sheet.tsx) 的浮层与遮罩通过 `data-slot`／`data-side` 采用相同动画参数，Radix Presence 等待退出动画结束后移除节点，退出时不接收指针操作；减少动画时直接关闭。会话摘要的停靠与浮层显隐直接提交。宿主详情开启时清除旧的内部右栏缓存，关闭仍立即卸载当前详情读者，退出的栏体不会显示之前另一面板的内容。

2026-10-19 Windows x64／Bun1.4.3、`f734245a` 加本轮改动：共享页面、侧栏和定时任务三文件31项／294断言及UI类型检查通过。Chrome155沿实际共享组件、Native编译样式及设置布局标记逐帧核18组双向显示／隐藏，窄窗左栏、环境卡自动恢复、设置右栏原跳变路径从零中间帧恢复为连续过渡，全部实际动画为180ms／ease-out；另核两组减少动画、浅色实色下快速反向、直接拖拽和减少动画的窄窗关闭，零页面错误。宿主详情不为退出动画保活；设置真实表单／关闭证据归[Desktop owner](../../apps/desktop/docs/input-and-startup.md#复用原桌面展示层)。未运行本轮安装版或其他平台原生窗口，既有嵌套 `@keyframes` 优化提示保留。

同页以单一 `sidebarOpen` 保存左侧导航的按钮开合意图；所有窗口宽度共用同一 Group 和按钮，不再切换窄窗 Sheet 或重挂载主区。导航不启用面板库自动折叠：展开时按200–420px约束调宽，按钮关闭时将约束设为0px并禁用分隔线，拖拽、键盘调宽、选择会话、新建对话与Escape均不改变开合意图。左侧调宽把手通过 `disableDoubleClick` 关闭分栏库的双击重置。主区保留200px最小分配宽度。窗口可容纳最宽左栏、分隔线和最小主区时，[分栏样式](src/desktop/styles/shell.css)在窗口缩放首帧即采用保存的像素宽度，避免面板库按旧比例短暂拉伸。拖动分隔线和按钮开合动画期间解除该约束，极窄窗口由面板库按可用空间分配；右栏仍沿原独立约束处理。私有 `NavigationPanel` 固定初始 `defaultSize`，避免保存宽度变化造成多余注册；按钮展开以及展开状态下的窗口拉宽会恢复保存宽度，只有用户拖拽写入保存值。导航显隐、按钮、`aria-expanded`／`aria-hidden` 和 `inert` 共用该状态。[侧栏 DOM 回归](test/isolated/desktop-sidebar.test.tsx)覆盖跨原600px断点的状态和节点保持、按钮开合、初始窄窗以及选择／新建／Escape不自动关闭。

2026-10-23，Windows x64／Bun1.4.3，`5c28cd1fd` 工作树加本轮修改：逐文件运行 `bun test` 的侧栏、标签页、desktop-page、scheduled-tasks 及 Native 新对话DOM五个文件，共109项／1912断言通过；UI／Desktop类型检查、定向Biome和文档检查通过。IAB实际SessionPage／NativeWindowFrame与生产编译样式逐步观察1280／901／900／800／600／500px窗口，核按钮开合、拖动200／290／420px宽度、Home／Enter／Escape、选择会话、草稿保持和右栏空间不足后恢复。左栏仅按钮关闭，header保持10px 24px、用户区8px下内边距且无侧栏额外10px；深浅主题800px核实际页面无错误。另核距底约38px时追加正文，scrollTop保持2548.67px，状态从跳动点切换为箭头不打断阅读，点击按钮回到底部。此证据为隔离renderer页面；原生窗口800px下限由Main配置，未做安装版系统拖窗或其他平台验收，保留既有嵌套keyframes编译提示。

桌面侧栏的开关意图、按钮和面板宽度由 `schedulePanelChange` 在同一个动画帧提交；没有可测尺寸时只更新开合意图。桌面只挂载一个收展按钮，放在导航分隔之后的零宽轨道 `.desktop-sidebar-toggle`，随实际面板边界及同一180ms偏移过渡移动；它不在导航或主区的裁切层内，开合不重建按钮、不丢失焦点，也不改变面板可分配宽度。标题保留原节点，`.session-sidebar-toggle` 保留0与“32px按钮＋当前标题间隔”之间的占位动画和32px高度；窄窗继续使用同一按钮和面板。减少动画时一起直接切换。[侧栏DOM回归](test/isolated/desktop-sidebar.test.tsx)另核帧前后开关同步、唯一按钮、标题／按钮节点和焦点保持。侧栏末端、标题起始内边距由共享变量与按钮共用，不再在900px断点改写。Native 的留白与macOS安全间距由 [Desktop样式](../../apps/desktop/src/native-tailwind.css)适配。

2026-10-19 左栏按钮复验：侧栏、共享页面、定时任务与Native新对话四个整文件52项／921断言、UI／Desktop类型检查及定向Biome通过。Chrome155沿实际SessionPage、NativeWindowFrame与编译样式，在200／285／420px保存宽度、800／1100／1400px窗口、深浅Mica、实色、macOS样式标记与减少动画七组配置核35段开合和快速反向，按钮保持同一节点、焦点、完整32px点击区，无重复绘制、裁切或垂直位移；另三组场景核深浅／材质下右栏同开、按住拖到0后反向、键盘收起、500px浮层及600／601px循环；700px窗口的右栏把导航挤至0px时，展开按钮仍可点击，手动展开及拉宽自动恢复均通过，显式关闭保持关闭。窗口约束解除后的保存宽度由原290→240px保留偏窄恢复为290px；草稿、标题和输入节点保持。此证据未覆盖安装版或其他平台的原生窗口合成。

右侧 `details` 面板及分隔在 `rightSidebarOpen=false` 时一同禁用，隐藏分隔不再响应鼠标／键盘，也不能经其他面板间接展开空栏。分隔以开合状态重新挂载，启用时重新登记相邻面板，保留重开后的键盘调宽。右侧调宽把手通过 `disableDoubleClick` 关闭分栏库的双击重置。真实用户调宽至库确认的折叠状态时，沿当前 RightSidebar 的同一个关闭回调处理宿主详情、文件变更或定时任务编辑；原读取释放、焦点返回与编辑代次保护保持。正常展开时仍沿300–640px约束调宽。右侧分隔线用分栏库的命中区和拖拽状态绘制高亮，键盘焦点继续使用 `:focus-visible`。悬停沿用基础线宽，拖拽和键盘聚焦使用较宽的高亮线。[分栏库补丁](../../patches/react-resizable-panels@4.12.4.patch) 在指针离开当前文档、进入嵌入内容或窗口失焦时清理悬停，并在对应指针取消或丢失捕获时用库原有的结束路径提交最后一次宽度。正常松手重新核对指针是否仍在命中区。升级该库时沿[浏览器回归](../../apps/desktop/test/sidebar-actions-browser.fixture.ts)核对离开、取消、重新悬停及收起，确认上游等效处理后可移除补丁。

桌面各处分隔线通过[共享样式](src/desktop/style.css)对分栏库的悬停状态延迟显示背景色。拖拽和键盘焦点取消待显示的延迟，沿用即时反馈。Windows 顶栏的[延伸线](../../apps/desktop/src/native-tailwind.css)沿用同一状态和延迟。

右栏展开同步同时响应600px断点造成的 Group 重建，并在展开意图存在时观察内部内容 Group 尺寸；窗口或导航释放空间后，恢复被约束折叠的右栏。收起或卸载即释放该 ResizeObserver。窗口缩放不调用用户关闭回调，显式关闭仍清除展开意图。

2026-10-19 Windows x64／Bun 1.4.3，基于 `f734245a` 加本轮工作区改动：共享[页面](test/desktop-page.test.tsx)、[定时任务](test/isolated/scheduled-tasks.test.tsx)、Native [页面](../../apps/desktop/test/isolated/native-new-conversation-dom.test.tsx)和[后台](../../apps/desktop/test/native-background-panel.test.tsx)四个整文件54项／849断言及 UI／Desktop typecheck 通过。Chrome 155 隔离夹具沿实际 SessionPage、固定面板库和 Native CSS 复现关闭右栏仍可拉出640px空白，修复后保持0；2048／1240px、亮暗／Mica与实色下核实际拖拽、300–640px约束、键盘收起、详情组件卸载、重开及关闭按钮，500px另核收起右栏与窗口缩放。未运行安装版窗口、其他平台或全量默认测试；既有嵌套 `@keyframes` 优化提示保留。

同日宽窄切换修复在上述版本加本轮改动上复验：页面与定时任务27项／195断言、UI typecheck及定向Biome通过。Chrome155沿实际组件和Native CSS在亮暗／Mica与实色五个场景核宿主详情、文件变更及定时任务编辑，原1600→500→1600px右栏为300→0→0px，修复后恢复300px；另核800px挤压后恢复、600／601px反复切换、环境卡自动恢复与窄窗浮层、显式关闭不重开、草稿保留和零页面错误，并复验原拖拽／键盘收起与空栏回归。该证据不代替安装版或完整Electron窗口验收。

同日左栏双按钮修复：新增侧栏DOM3项／70断言，三个用例在原实现均失败，修复后通过；连同原页面、定时任务和Native页面共51项／849断言、UI typecheck及定向Biome通过。Chrome155在亮／暗Mica与暗色实色三场景沿实际SessionPage及Native CSS复现拉宽后导航为200px却仍 `aria-hidden`／`inert`、两个按钮均绘制；修复后只有一个可用按钮。另核桌面手动关闭、窄窗浮层开关、600／601px反复切换、保存宽度、键盘收起、草稿及右侧变更面板恢复；安装版、其他平台和全量测试仍未运行。

Web 目录从轻量浏览器入口复用 [Badge](src/desktop/components/ui/badge.tsx) 和 [Spinner](src/browser-spinner.tsx)。没有 Tailwind 编译的 Web 使用自身的目录样式，关注配色沿 attention 语义变量及系统语义色回退。

同一公共入口现导出原[Tooltip](src/desktop/components/ui/tooltip.tsx)四个组件，供[Web目录](../../apps/web/README.md)复用已有hover／focus／Escape和共享延迟行为；原组件、Radix依赖与Native Sidebar保持。Web负责准确公共activity、读取生命周期和本包scoped CSS，不引入第二份计时器、运行状态或业务authority。Web完整DOM、可信browser build与本机IAB证据归该owner和[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11web-完整工作区与会话目录)，不据新增export宣称全平台资格。

原 Conversation 的复制交互现归共享 [MessageCopyButton](src/desktop/MessageCopyButton.tsx)，正式 Native 的 Conversation 和正式 Web 用户／助手消息共同消费。宿主只交付准确文本、复制类别和 clipboard port；原 `useTextCopy` 继续订阅完整ActivityContext，按准确text／writer稳定copy回调，私有纯view只在复制状态、类别、disabled、readActive或回调真实变化时更新。[复制投影回归](test/isolated/desktop-copy-presentation.test.tsx)核纯resume跳过Button／图标构造、真实权限与宿主变化、旧回调和迟到写入隔离；组件保成功两秒反馈、失败重试、卸载及正文／disabled 变化后的迟到隔离，不推断 Turn、聚合正文、读取模型或发业务请求。原 Conversation 继续决定用户原文及宿主确认的最终助手全文，缺完整 copyText 的守卫保持。[真实 Conversation DOM](test/isolated/desktop-message-copy.test.tsx)核原文本、回合守卫、重试、换 scope 及同 ID 正文变化；Web 的原文、实际页与独立资产样式证据归 [Web owner](../../apps/web/README.md)，不把共享控件测试外推为 OS 剪贴板或完整客户端资格。

[Desktop build](scripts/build-desktop.ts)将[唯一声明](scripts/bundled-dependencies.ts)的 `@hugeicons/core-free-icons` 内联到原浏览器产物；其余 npm 依赖、React peer、原导出及 CSS 保持。Terminal 的生成 package manifest 不再声明这条已内联依赖，复制器仍保留其他包真正需要的依赖边。原包许可和 NOTICE 完整复制；固定 4.3.2 npm 包实际缺许可正文时，仅对准确版本／MIT使用[附带官方原文](scripts/licenses/core-free-icons-4.3.2/LICENSE.md)和[固定来源](scripts/licenses/core-free-icons-4.3.2/SOURCE.json)，离线核 SHA，不替换其他包许可。制品全部生成文件仍进入完整 inventory，实际原窗口和默认回归结果归[普通启动进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通制品图标依赖收束)。

有限 renderMessage、Composer 控件/输入标签/发送门禁 slot 和 detailPanel 让宿主接入已验证公共正文 reader、准确 controller 与原右侧栏；缺省保持原展示契约。侧栏开关不卸载 Conversation，宿主 detailPanel 关闭则卸载所属工具内容以释放原读取，不沿旧动画缓存保留隐藏 reader。Sidebar 在连接标签为空且未提供 connection action 时不生成连接行，宿主提供设置回调时在侧栏底部展示「设置」。Native 的测试辅助入口显示规则归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#普通客户端与测试诊断)。UI 不读文件、发请求或取消业务。缺少真实操作回调时不从 view model 推造能力；Message completion 不能提升为 final reply 或旧 Tool grouping。

[SessionTabs](src/desktop/SessionTabs.tsx)由 SessionPage 标题栏的「浏览面板」图标打开。受控 Radix Tabs 展示网页、变更、执行轨迹、文件预览和子 Agent 详情。标签列表位于栏首，浏览面板保留无障碍名称。浏览面板的新增按钮和关闭按钮之间使用短竖分隔线。轨迹标签页由标签提供标题，更多菜单与元数据搜索框保持同行，位于搜索框右侧。SessionPage 的右侧分栏图标按钮负责侧栏收展，并根据 `aria-expanded` 切换底色高亮。标签选中态使用底色，键盘聚焦时显示内侧焦点框。标签超出栏宽时横向滚动，滚动区两端按剩余内容使用横向渐隐，选中项会滚入可见范围。新增和关闭面板按钮位于滚动区外。未启用工具标签的宿主中，同一个会话的标签栏、变更和执行轨迹按打开顺序保存在 `useSessionTabs` 的范围缓存内。打开的面板从上到下分配右栏，接纳各自的交互和读取。[SessionDockTitle](src/desktop/RightSidebar.tsx)统一提供面板图标和固定名称。三块面板共用同高的透明标题栏，固定名称与各自的上下文控件放在同一行。上下分栏复用横向调高把手绘制标题栏上缘的 2px 边线。单独收起一个面板后，其余可见面板继续读取。变更和执行轨迹的面板头使用共享关闭按钮，复用顶栏收起并归还焦点的逻辑。会话摘要仅停靠时渲染关闭按钮。按钮与第一组摘要标题同排，点击后归还顶栏焦点。关闭最后一个标签通过 `onClose` 收起标签栏并将焦点返回顶栏按钮，释放原网页或详情 reader；再次从顶栏打开且没有现存标签时显示新空白页。宿主可通过 `childTabRequest` 打开子 Agent 详情，以准确 Session／Execution 去重并选择标签，并在同一右侧栏显示。标签模型初始为空，关闭最后一个标签后也保持为空；仅主动点击顶栏「浏览面板」且没有现存标签时创建空白网页。子详情首次打开、关闭后重开均不预建无关网页，已有网页仍保留。子标签只在当前可见时读取。启用 `childConversationCache` 时，有界缓存可保留正文树或其可视区，非当前子标签暂停效果。`onChildSessionChange` 将准确目标或关闭状态交还宿主；标题更新不重新打开已收起的侧栏。主会话的 `readingKey`、正文、输入区与环境卡不因子标签切换而改变。`useSessionTabs` 位于响应式 Group 之上，调宽、窗口缩放与收起保留当前会话标签；独立展示 scope 变化或页面卸载只结束界面观察，关闭普通或已交还的网页才调用宿主 `closeBrowser`。任务持有的网页可以移出标签栏，由会话卡片恢复。`renderBrowser` 接收稳定 ID、可见性和标题回调；共享 `SessionBrowserToolbar` 只交付导航事件，不接触宿主接口。桌面宿主通过 `browserStartTools` 将标题栏的变更和执行轨迹入口移到当前空白新标签页的地址表单下方。表单在空白页只显示地址输入，导航开始后在同一表单内恢复网页控件。宿主提供地址历史时，输入框用 combobox 语义显示最近建议，方向键移动选择并保持输入焦点，Esc 收起建议。浏览器控制入口统一放入 `.native-browser-tools`，`canNavigate=false` 时保留可选取的只读地址并禁用导航，宿主仍负责控制权校验。工具浮层的 Portal 表单提交不触发外层地址导航；Native 的固定行高、窄栏收纳与页面几何由[Desktop owner](../../apps/desktop/docs/browser.md#普通页面控制租约候选2026-10-27未发布)维护。标签栏以 `visible` 控制交互、原生网页可见性和工具 reader。标签页由 `changeTabsOpen` 同步保存 `tabsKey`。内置网页在等待分栏提交时保留当前展示，右栏宽度到达关闭位置后，网页隐藏和读者释放随之提交。阅读区与右栏直接更新宽度，外框继续裁切越界内容。`present` 仅在实际展开或退出动画期间保留外壳，结束、覆盖页面或让位其他详情面板时设置 `hidden`；空间不足导致实际折叠时也隐藏网页并卸载工具 reader，展开意图仍可在拉宽后恢复。外层 `#details` 使用不占布局空间的裁切，避免面板库的外层 `overflow: visible` 让300px最小内容宽度越界；减少动画和直接调宽继续遵循原规则。


拖动分隔线时，[SessionPage](src/desktop/SessionPage.tsx)通过 Group 的实时 `onLayoutChange` 投影实际折叠状态，及时撤下右栏的 `visible`／`present`；`onLayoutChanged` 只在交互完成后确认用户关闭意图。窄窗口自动折叠只暂撤呈现，不等于用户关闭文件：保留同一有效预览实例及拉宽后恢复的意图。显式关闭或预览归属变化仍沿原有关闭边界。 会话工具／文件预览展开后的最小宽度为 320px，分栏和原生几何约束共用同一个尺寸来源；设置表单维持独立宽度规则。折叠布尔值相同直接返回，不为稳定正宽通知逐像素读取布局。[页面展示回归](test/isolated/desktop-session-page-render.test.tsx)6项83断言通过，核完成通知前隐藏、原页节点保留、显式关闭与自动折叠的恢复差异，以及同值通知不追加几何读取；测试受控发送布局通知，不替代实际指针拖动。真实开发客户端的边框收起、隐藏时缩窗、原页展开及连续画面限制归[Desktop owner](../../apps/desktop/docs/browser.md#macos-原生分栏与浏览器工具栏2026-10-31)。

Native 浏览器的标签 header 与地址栏持续由同一主 Renderer 绘制。[地址栏](src/desktop/SessionTabs.tsx)聚焦时显示最近记录，输入后最多提供六条匹配项。macOS 和 Windows 宿主通过[地址建议接口](src/desktop/use-browser-address-popup.ts)在原生窗口中展示列表。输入框保留焦点，键盘高亮和无障碍选项使用同一组结果。筛选和尺寸更新复用窗口，失焦、隐藏、输入法组词或 Esc 收起列表，早期请求的返回值失效。其他平台或原生弹层不可用时由 Chromium 的 `datalist` 提供建议。原生弹层暂时无法显示时，本次编辑使用回退列表，下次聚焦时重新尝试。两种路径都保留工具栏和网页尺寸，只有明确选中建议或提交表单才导航。共享 UI 不再提供远端 Chrome 展示 ports、hosted 隐藏或跨 Renderer 动作转发。[SessionTabs](src/desktop/SessionTabs.tsx) 保留唯一8项模型，浏览器 Pane 保持挂载并接收可见性；切标签、收起、换 scope 与页面卸载只撤展示，真正网页寿命由宿主 Main 负责。Native 的单一网页矩形、首文档可绘制及弹层恢复归[Desktop owner](../../apps/desktop/docs/browser.md#固定-renderer-布局收敛2026-11-02)。

`useSessionTabs` 将仍由任务持有的网页保留在 `mountedTabs` 中。点击 × 只从可见标签清单移除该页并撤下呈现。窗口的 `sessionStorage` 按会话和标签记住隐藏状态，切回或重载时仍由宿主核实页面。卡片按轮次、页面 ID 和关联序号恢复同轮隐藏标签，选中最近操作的一页。停止任务沿用会话入口。

普通网页和已交还网页的 × 在用户点击的同一调用栈发起一次宿主 `closeBrowser`，让宿主在 UI 模型变化前捕获准确原页 token；不再预备旧 Root／Chrome 交接或等待显示画布。邻页选择与最后一项收栏仍在同次更新完成。原 scope 和准入仍有效时，关闭失败会合并回准确原标签。原意图仍有效时恢复原选中项，结果未知时由用户决定是否再次关闭。切标签不预读目标截图；已有浏览器原页展开使用最终栏宽。共享组件只交付准确 ID 与有限交互，页面、Run 与租约是否结束由宿主核实。[标签回归](test/isolated/desktop-session-tabs.test.tsx)核第九个及后续标签、真实关闭一次、邻居选择、scope、迟到失败、清单恢复与 reader 释放。

共享 `SessionBrowserToolbar` 继续交付地址、前进／后退和刷新／停止事件，`canNavigate=false` 保留可选取的只读地址并阻止导航。地址聚焦时保编辑、选区与 IME，失焦同步最后确认 URL；同一 owner 的 React Refresh 不清未提交地址，真正 scope／页面／Host／文档变化退休旧编辑。新对话的手动网页由 Desktop 的 Root-local 草稿 owner 绑定，不为展示创建 Session 或授 Agent 控制。首个网址的 loading／错误层持续在 Root 中，Main 自行证明准确新文档可绘制后显示真实页；普通显示成功不成为观察或输入证明。首次／恢复的布局在当前Root layout commit同步准入，稳定resize继续单在途异步校准；这不证明原生surface与Root像素同帧提交。冻结制品已观察到单帧暗空、重开空底及灰带，整体体验验收尚未通过，准确过程、范围与未完成工作仍归Desktop owner。

原 [FileChanges／FileDiff](src/desktop/FileChanges.tsx)与 `fileChangesContent` 继续复用；只有当前可见且选中的变更或子详情标签运行 reader，切换、覆盖或收起即暂停。`renderDetail` 仍只在展开项挂载。实际网页、文件回执和编辑器目标校验归 [Desktop owner](../../apps/desktop/docs/conversation.md#会话标签页与内置浏览器)。[标签生命周期回归](test/isolated/desktop-session-tabs.test.tsx)覆盖入口、reader、会话释放、窗口缩放、多标签开关，以及最后一个网页／子详情标签关闭后的自动收起、焦点返回和重新打开；UI 不取得文件或执行权限。同一文件新增宿主详情面板关闭与标签打开交错的回归：原实现中 `detailPanel.onClose` 先使宿主面板关闭，延迟到rAF的标签意图会被 `rightSidebarOpen=false` 的布局effect取消；仅标签开关同步保存 `tabsKey` 后，布局帧可被替换，不再丢失打开标签的操作；导航及其他面板保留原同帧提交合同。该修复恢复原标签合同，保留原reader释放、尺寸、共享复用与动画边界；合并后的实际执行结果单独核实。

SessionPage 的可选 `covered` 保留主panel树、尺寸和阅读实例，以opacity0／inert／aria-hidden退出绘制与交互；`overlays` 仍在同级可见层。左侧栏随同一主panel树被覆盖，原开合状态保留，恢复页面时不重新挂载导航。该属性不取消任务或重新选择会话；标签页隐藏网页并卸载当前工具reader，其余宿主reader保持原合同，默认不覆盖页面。原 [DialogContent](src/desktop/components/ui/dialog.tsx)新增可选 `showOverlay`，默认true保旧遮罩；Native 设置使用独立原生浮窗，内部由 Radix 保持焦点、Escape 与模态语义。具体玻璃层和状态恢复由 [Native owner](../../apps/desktop/docs/input-and-startup.md#windows-原生-mica)维护。

原 [MessageContent](src/desktop/MessageContent.tsx)和 [ToolActivity / ToolRow](src/desktop/ToolActivity.tsx)公开给 Native 复用，文件操作仍只调用显式宿主回调。`ModelOutputMessage.renderText` 可为同一预览或已验证全文提供宿主展示；不改完整读取、身份／字节门禁、关闭与 onContent，未传时继续 SafeMessageMarkdown。`autoRead` 失败保留原文和错误说明，不发布未核验的全文复制内容；缺省不提供“重新读取”按钮，Web 的显式 `autoReadRetry` 差异见下文正文读取契约，Native 保持缺省。显式完整 reader 沿用原操作。当前 Native 的消息路径与默认模型摘要归 [Desktop owner](../../apps/desktop/docs/conversation.md#原消息文件路径与常规摘要)，纯 UI 不取得文件、来源核验或编辑器权限。

[桌面 Markdown](src/desktop/MessageContent.tsx)通过显式 Markdown 链接接收项目相对路径，带正整数行号的文件链接从目标地址提取行号。行内代码和代码块沿 Markdown 语义显示。点击文件链接或聚焦后按 Enter 会交付路径和可选行号。当前阅读准入失效时暂停操作。[Markdown 回归](test/markdown.test.tsx)覆盖预解析树、源码保留及渲染边界。

[Code Block](src/desktop/components/ui/code-block.tsx)与[Trace](src/desktop/components/ui/trace.tsx)使用官方 shadcn/ui 的 Radix 源码结构，分别适配现有 Button、Hugeicons 和语义 token。[MarkdownCodeBlock](src/desktop/MarkdownCodeBlock.tsx)只接块级代码，保留原 `pre > code`、语言类、缩进与换行；保持单个代码容器，显式语言按token高亮，不拆行；Mermaid图表使用同一标题与准确源码复制，正文仍走固定Markdown parser与安全规则。语言标题和复制操作由 Code Block parts 组合，表格身份保持。[Markdown 回归](test/markdown.test.tsx)和[代码块回归](test/isolated/desktop-code-block.test.tsx)核语言、准确复制、原安全限制与复制资格。 CodeBlock的Header／Footer间距通过同父前置／后续兄弟关系决定，取消3条无界group-has样式规则，避免长消息分批追加时将整个agent-turn反复标为样式失效；保留default／sm及现有Shell／Markdown的最终padding覆盖，源码复制与读取准入不参与这些选择器。

[会话摘要的计划](src/desktop/PlanExecutionProgress.tsx)沿 [shadcn/ui Plan 组合](https://ui.shadcn.com/docs/ai-elements/radix/plan)使用 [Registry Trace](src/desktop/components/shadcn/trace.tsx) 的默认折叠入口、箭头和步骤行。计划标题、已完成数和步骤状态来自宿主已核实的快照。「计划」分组标题下的方案行在各阶段均显示路线图标、方案标题、完成比例和展开箭头。步骤列表保留图标和无障碍状态名称，轮次结果由会话记录呈现。

[Clipboard context 与 hook](src/desktop/clipboard.tsx)复用原消息复制生命周期；Conversation 提供宿主 port，正文内的代码复制同时消费原 `copyText` 资格，包含自定义正文 reader 子树。预览或未核实最终回复不提供代码复制，已核实正文关闭后撤销；停用、换文或换 port 的迟到结果失效，已完成反馈沿原两秒截止时间保留。复制不从 DOM 重建文本，不新开宿主或业务接口。

[ToolActivity](src/desktop/ToolActivity.tsx) 的可选 `childAgent` 只消费宿主交付的准确身份和名称，不接收子任务生命周期或新鲜度。Trace 复用彩色图标、14px 单行名称和来自原 Message 的静态工具标题；子任务完成、失败、中断或后续工作不改写历史操作，Trace 状态与运行动画只按该次工具调用的原事实显示，不从子任务派生。图标与 [ApprovalHeader](src/desktop/ApprovalHeader.tsx) 共用 `ChildAgentIcon` 的稳定身份分配，采用 [16 个自绘小动物头像](src/desktop/child-agent-glyphs.tsx)，超出图形库范围按首次创建序号显示；已识别的子 Agent 行使用原生共享 Button，整行调用准确 `childDetail.onOpen`，没有折叠入口、独立详情按钮或回执内容，旧 `expanded=true` 也不挂载原正文 reader。缺少详情回调时禁用整行，普通工具和真实工具失败、取消、结果未知仍沿原披露路径，不建立执行或导航 authority。[消息 DOM 回归](test/isolated/desktop-agent-activity.test.tsx)核创建／继续操作在旧生命周期输入变化后文字、ARIA、DOM 和原工具状态不变，保文本选择、直接导航、旧展开隔离与真实工具失败边界；宿主关联和窗口证据归 [Desktop owner](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)。

宿主确认同一批次的相邻创建后，以固定阅读身份从首条创建起显示工具组。组头可先显示创建数量和进度，再填入已核实的身份图标、名称和状态。已结束和仍在工作的成员分别使用「已完成」「工作中」标注，沿用同一个默认折叠的 Trace 控件。[创建行](src/desktop/ChildAgentCreationLine.tsx)使用已核实身份的专属图标。单条和批量创建行优先使用原派发保存的头像序号，目录更新工作状态时保留原头像。没有保存序号时沿用宿主目录，身份仍在读取时保留空槽，读取结束仍缺失身份时用通用机器人。原工具回执到达后，动画继续跟随该次派发的工作状态。批量组头只对工作中的成员播放动画。[共享动画时钟](src/desktop/icon-motion.ts)按头像序号错开起点，展开行与组头保持同步。创建、操作和[结果组](src/desktop/conversation/messages.tsx)共用创建行模块的 `ChildAgentIconStrip`。组头按行宽的 35% 容纳完整图标与「+N」，保留名称、成员顺序和展开内容。状态待核实、审批、报告与详情标签保持静态。各子 Agent 的状态行可独立打开详情，宿主核实归属的等待在组内复用原 Tool 行。会话折叠与阅读缓存同时保留组头和组内工具的身份。[Conversation](src/desktop/Conversation.tsx)、[ChildAgentCreationLine](src/desktop/ChildAgentCreationLine.tsx)

[ConversationTrace](src/desktop/ConversationTrace.tsx) 里的发信保留原工具行的独立折叠。单条发信使用原工具标题作为入口，沿用工具行阅读状态。混合工具段保留外层过程入口，发信正文由组内原行控制。

ToolActivity／ToolRow 用 TraceLine、Title、Icon、Description 和受控 Collapsible 承载原工具过程；`asChild`保留原按钮／div、独立文件操作、展开身份和恢复动画层。状态只消费已有执行事实，取消或结果未知不转成 Trace error；工具聚合、异常／原始详情、Shell输出、文件差异和原子Agent工具过程共用ScrollArea的原生viewport分支，并只在真实viewport加`scroll-fade-y`；共享适配的`fade`默认关闭，其他原消费者不因这次工具调整改变。`orientation`支持纵向、横向或双轴，代码与差异保原PRE内容，region／ARIA、键盘焦点和Shell的ref／onScroll改由viewport承接；原PRE不再形成第二滚动区。Shell以原CodeBlockHeader／Title／Footer组成灰底圆角卡片，带`$`的命令在Header内保留换行并最多展示两行，完整命令沿原CodeBlockCopyButton／宿主clipboard复制，摘要不提供全文复制；Header不绘制下边框，滚动提示沿真实viewport的scroll-fade-y；只有输出区滚动，右下角13px结果固定在Footer。外层工具行标题限制为512个UTF-16单位加省略号，Header命令节点保完整原文，摘要另明确标注。宿主的`Message.shell`只承载已核实的命令、输出和Job事实；launch受理、read／wait结果与stop请求不冒充Job成功，只有准确成功才显示勾号，成功不追加退出码、非成功结果保留实际退出码；缺少准确结果时不把最小operation称作已受理或已请求停止。失败／未知即使已有输出，仍保原完整异常记录。Shell独立输出保256px上限，聚合内按剩余空间收缩，由输出视口统一跟随末端（容许 1px 取整误差），保留截断与退出码，手动上滚停跟随、滚回底部恢复，不挂回到最新输出按钮。读取metadata期间保持同一卡片，原始记录的读取控件也在该卡片内，不切换另一输出壳。[聚合回归](test/isolated/desktop-tool-aggregation.test.tsx)验证真实 DOM 和输出追加；正式生产样式与浏览器验证归 [Desktop owner](../../apps/desktop/docs/conversation.md#会话消息渲染验证)。

已完成的工具使用「已读取文件」「已写入」「已编辑」等标题。编辑和写入的正常回执使用单条工具行和独立文件按钮，文件目标可用时保持原位，打开资格核对期间沿用只读样式。确认失败的桌面工具行优先显示宿主提供的失败标题，原目标和展开详情沿用原记录。取消、拒绝、未派发和结果未知保留各自状态。Shell 行状态和回执使用原工具详情。

共享折叠 reveal 用直接子层的 `grid-template-rows` transition 与 `@starting-style`，快速开合在当前插值高度反向，不重播从零或完整高度开始的 keyframe。关闭内容只用等长的可见性动画让 Radix Presence 等待过渡，再沿原生命周期释放 reader；恢复展开与减少动态效果跳过过渡。冷折叠仍不投影内容、结束关闭后不保留 reader。[思考行](src/desktop/ConversationTrace.tsx)关闭时读取正文高度，超过四个对话阅读视口则跳过高度过渡和对应的卸载等待。同一视口尺寸下重开最近关闭的已完成超长思考时也跳过高度过渡，沿用原正文读取和标题按钮。[延迟内容回归](test/isolated/desktop-deferred-process.test.tsx)核生命周期，[思考轮次回归](test/desktop-reasoning-turns.test.tsx)核不同高度、视口变动、原控件焦点及重新展开。真实反向逐帧证据归 [Desktop owner](../../apps/desktop/docs/conversation.md#原工具过程与结果阅读)。

工具状态 `queued` 显示“等待执行”，`running` 显示“执行中”；读取和修改行不隐藏运行状态文字；聚合标题只显示动作、图标和箭头，不追加数量、状态或异常文本。执行权不可核实时继续停止活动提示，普通界面不追加通用异常标签；准确审批中／待人工／拒绝优先级保持。已批准状态沿共享ToolApproval用14px盾牌勾和Tooltip呈现；自动审批未通过复用同一14px图标布局与交互，改用盾牌警告图标及随主题变化的attention-foreground，不挂常驻文字。图标只表示审批，状态与批准范围说明沿aria-label及13pxTooltip保留；具体拒绝原因不进入 Tooltip，可从展开详情核对。确认未派发的人工拒绝若结果仅为内部拒绝码，正文只显示一处中性「人工审批已拒绝」，不计入工具异常；已派发、未知效果、有独立诊断或自动审核失败沿原规则显示。按钮内不增加嵌套交互或tabstop，键盘聚焦原摘要可读、Escape可关；鼠标点击展开不强制弹说明。其他工具行附属状态共用13px辅助色，真实异常继续使用原异常色；确认未派发的审批拒绝、取消与审批中停止不追加重复的未执行／停止文案，Shell详情不再重复审批等待或挂载空状态。未知效果、超时与已派发后的独立执行结果不被审批标签覆盖。Native 的后端状态映射与对应 DOM 验证归[工具过程 owner](../../apps/desktop/docs/conversation.md#原工具过程与结果阅读)。

`MessageContent` 的宿主文件回调在 layout effect 取得当前已提交值，稳定派发函数只调用这一值；正文解析组件只按原 text 保持 memo。私有 Context 将当前回调能力交给独立 Markdown 链接，能力撤销仍立即把文件按钮改为不可点击文本，重新提供及正文变化正常更新；普通回调更新与历史校准的撤销／恢复都不重新解析未变化正文。[原 Markdown 测试](test/markdown.test.tsx)通过实际 DOM 点击核最新回调、撤销／恢复、解码路径、外链和正文更新；不使用忽略回调的比较器保留旧宿主权限。实际 Native 完整历史与退出证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)，不据解析复用提升读取或阶段资格。

[MessageContent](src/desktop/MessageContent.tsx) 的聊天排版由[共享 CSS](src/desktop/style.css)统一管理：会话正文统一使用固定14px，不随窗口宽度调整；Markdown行高1.8，标题、代码、表格与脚注继续按正文的相对字号缩放。工具标题、过程摘要和压缩状态共用 `--conversation-text-size`，同步为14px。标题字号按层级覆盖通用页面标题，标题上方为两份正文块间距、下方一份，不随标题字号另外放大。段落、引用和代码块按正文尺寸统一块间距，避免代码的小字号缩小留白；一级列表项间距为正文块间距的2/3、子项为1/2，项内段落及代码前后保持一份正文块间距。渲染阶段在原解析树的副本上保留紧凑列表的段落节点，使代码后的文字与松散列表具有相同块边界；间距只从相邻块的起始侧提供，代码、引用或表格结束消息时不另加尾部留白。首段归零不清除文字与子列表之间的间隔，原文、任务清单状态及解析缓存不改写。正文沿原阅读列显示；代码保原换行并在块内滚动。表格使用具名、可键盘聚焦的滚动 section 包裹真实 table，表头与单元格保GFM结构和对齐，超宽内容在该区域横向阅读。稳定的表格组件保留流式追加期间的焦点和横向阅读位置；表格颜色显式继承正文，深色主题同样可读。固定GFM加公式parser与缓存、完整原文、安全链接及宿主回调规则统一。[原 Markdown 测试](test/markdown.test.tsx)核两类列表的段落、代码、子列表与预解析树保全；[语法缓存](test/desktop-markdown-cache.test.tsx)和[阅读滚动](test/isolated/desktop-conversation-scroll.test.tsx)继续核原合同，实际编译样式证据见下文。

会话间距也由这份共享样式负责：`--conversation-block-gap` 与 Markdown 段落共用按正文字号的 0.8 倍取整后的间距；工具行已有上下各4px内边距，混合块间距扣除一份、连续工具扣除两份，因此固定14px正文下分别为文本11px、文本与工具7px、工具3px，宽窄窗口保持一致。处理过程以列布局统一直接子块的单侧间距，首尾按文本或工具的内部留白平衡；无轮次的原顺序消息采用同一相邻规则，聚合内工具列表项间距单独固定为0。存在最终回复时，过程容器不再提供底部内边距，由最终正文按前一项统一衔接：展开过程末尾为工具时7px、文本时11px，过程收起时与摘要相隔11px，避免过程尾部与最终正文顶部叠加。处理过程底部不绘制分隔线；最终回复的32px复制操作留白和用户消息原间距保持，分组、顺序、状态、折叠选择与读取权限均未改变。

2026-10-21，macOS arm64／Bun1.4.2，`a7f629960` 工作树加本次字号调整：Markdown、语法缓存、思考轮次、工具聚合、消息复制与阅读滚动六文件使用 `bun test --parallel=1 --max-concurrency=1` 执行，24项／992断言通过；定向Biome、文档结构与影响检查通过。Chrome沿实际Native Vite／Tailwind编译样式和 `MessageContent` 在深浅主题、320／767／768／1280px下核8组：正文及相关会话文本均为14px，正文行高25.2px，标题、代码、表格与脚注按原相对字号缩放，未发生页面横向溢出或脚本错误，并核对宽窄截图。编译保留既有嵌套 `@keyframes` 提示；此为组件与实际CSS证据，未运行完整安装版窗口。

轮次摘要的文字悬停样式绑定 `.agent-turn-status-label:hover`，不以整个按钮或展开状态触发；右侧空白、箭头和上下内边距保持原色，标题底色始终透明。可折叠按钮的 `focus-visible` 仍高亮文字，静态耗时只有文字悬停反馈而无新增操作，失败／停止颜色保持更高优先级。2026-10-23，Windows隔离浏览器加载实际Conversation与生产编译CSS，在深浅主题、1200／540px四组中逐步核文字、空白、内边距、箭头、展开移开、鼠标与键盘收展及静态耗时，均符合上述边界，浏览器零异常。现有轮次测试5项通过、1项既有失败：精确用户文本断言未包含当前“时间未知”展示；对应Conversation、message-time与测试文件均未改动，本次CSS不参与其SSR断言。该测试问题保留，不将浏览器样式验证表述为整套回归通过。

“用时”标题收展时，最终正文的顶部间距与过程高度一起过渡，避免关闭瞬间在混合块间距与正文块间距之间跳变、正文先下跳再收起。共享样式的 `--collapsible-expand-duration/easing` 与 `--collapsible-collapse-duration/easing` 同时供原折叠动画和该间距过渡使用，沿用展开300ms／原缓出曲线、收起240ms／ease-in-out；恢复已保存展开状态不重播原进入动画，减少动画时同时关闭间距过渡。2026-10-19同一Windows候选下，思考轮次、工具聚合、阅读滚动与复制四个整文件13项／857断言及Biome通过；Chrome155沿实际组件和Native编译样式在21组配置逐帧核84次双向收展，覆盖深浅、1280／500px、工具／文本结尾、字号、键盘及8次减少动画路径，正文无反向帧，标题无位移，普通动画保留连续中间帧。原52组长正文布局检查继续通过。此证据未覆盖完整安装版窗口。

2026-10-19 Windows x64／Bun1.4.3、`f734245a`加当前改动：工具聚合、思考轮次、Markdown、语法缓存、消息复制与阅读滚动六个整文件23项／974断言、UI类型检查及定向Biome通过。Chrome155加载实际Conversation、MessageContent、工具与NativeWindowFrame及编译样式，以截图长正文在深浅主题、1280／800／500px、放大字号、紧凑／松散列表及过程开合下核52组组合；默认工具过程至最终正文的24px叠加留白归为8px，二级标题前后从约31／9px归为24／12px，代码块前后段落间距均为12px，两类列表排列相同。另核以代码、引用或表格结束的消息至后续工具，不附加尾距；最终复制控件与下一轮消息不重叠，底部分隔线为0px，无横向溢出或页面错误。深浅宽窄两组共六次手动过程／工具聚合开合无内容裁切。此为组件与实际CSS证据，未复验完整安装版窗口。

长普通文本在 Markdown 转换后的树中拆成相邻 Text 节点，不增加包装元素、换行或省略内容，继续沿原消息列和 GFM 展示完整正文；code／pre 保原结构。超过4096个字符串单位的文本按约2048单位组织，非ASCII沿 grapheme 边界，单一更长 grapheme 仍完整保留。原文字、标题、链接、表格、图片替代文字及 HTML 处理保持；全文仍先经宿主完整 EOF／SHA／UTF-8／scope 核验，复制使用原正文，不增加读取或文件权限。[原 Markdown 文件](test/markdown.test.tsx)保全部原断言并核实际 DOM 的完整长文本与 Unicode 边界；实际 Electron 可见性与全文资格归 Desktop owner 和[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通启动完整回归与制品读取)，不据此承诺固定内存或所有设备的延迟。

浏览器执行沿工具行显示已核调用中的可选 `description`，使用可读动作名和最多40个Unicode字符的短说明。加载技能显示技能名，读取资料显示技能名和资源路径。Native 在 `Message.target` 投影准确插件版本保存的名称，缺失时保留动作和可用路径。通用组件继续识别这三个公开名称的简短参数，保留单行省略和完整 title。已识别的技能资料读取失败在原详情说明具体原因。浏览器无真实异常时只绘制静态摘要，失败、拒绝、结果未知及未核实记录沿原异常和原始 reader 呈现。

原工具组件允许宿主给 `Message.target` 传展示文本，不从文本取得文件或执行权限。Native 的已知工具行沿准确执行结果与当前视图适配；未来定义／版本不借旧同名分类解释，原文仍可展开。Shell 操作继续复用原工具图标，实际身份、目标、状态与限定证据归 [Desktop owner](../../apps/desktop/docs/conversation.md#原工具过程与结果阅读)。

`ToolActivity.renderChildren` 同时提供工具调用 ID、展开状态和原消息 ID。Shell 的延迟输出沿原详情区挂载。工具或上层分组收起时即向宿主传递关闭状态，宿主可暂停读取并在收起动画期间保留原输出布局。输出核验由 Native 负责。

SessionPage／Conversation 的 `renderMessageContent` 和 `renderToolActivity` 让宿主复用原消息外层、轮次折叠、最终回复复制和分组阅读状态，工具 slot 接完整分组与原展开控制；原 `renderMessage` 及未传新 slot 的缺省行为保持。已结束的子 Agent 汇总按最终回复身份显示操作栏，正文读取进度不影响操作栏挂载。`copyText=null` 表示当前为可读预览，最终回复的复制按钮此时写入空字符串；`TurnActivity.cancelling/unavailable` 只表达宿主确认的停止中／上次确认状态。ToolActivity 的 `unverified` 不推断缺少的执行状态，“状态待核对”仅在显式测试诊断中显示，已提供的真实执行状态仍优先；独立的 `Message.executionUnconfirmed` 使未结算的活动工具停止执行／审批／等待提示，保留原 status、settled 和已保存输出，普通界面不追加“执行状态待核实”。已结算成功、失败、取消及未知结果不被覆盖；混合聚合与空 Shell 输出由[工具回归](test/isolated/desktop-tool-aggregation.test.tsx)核对。这些标记仅控制展示，不建立执行结果。`openFileForMessage` 保每项独立回调，`ask.cancelled` 表达取消信息回答，与工具／Run 终态分开。准确公共 Run、原问答结果和完整正文资格归 [Desktop owner](../../apps/desktop/docs/conversation.md#原轮次阅读聚合与问答回执)，纯 UI 不建立来源或业务 authority。

[ModelEffortSelector](src/desktop/ModelEffortSelector.tsx) 默认在入口上方居中展开。Radix 按可用空间避让。`side` 指定首选方向，`container` 指定挂载容器，`label` 为入口提供无障碍名称前缀。搜索框聚焦后按提供商、别名、原名与准确 ID 筛选，按目录顺序分组。对话和定时任务的模型选择器通过 `renderProviderIcon` 在分组标题显示宿主提供的 14px 图标，图标不参与搜索和选中判断。分组按未筛选的目录统计重名，搜索只剩一项时也保留 ID。候选资格和协议过滤仍归宿主与后端。

[模型菜单样式](src/desktop/styles/model-selector.css) 复用 `selection-popup`、`selection-option` 和末尾勾选位。面板宽度上限 276px，搜索时宽度保持不变。同名模型的 ID 最多占用行内可用宽度的 65%。列表使用原生主题滚动条。列表按完整目录确定高度，空间充足时为 124–236px，至少容纳一个提供商标题和三行模型。可用空间较小时列表收缩，搜索框与思考程度控件保持可见。筛选和键盘定位只移动列表内部。实际选中项和键盘高亮分别用勾选与底色表示。按 Esc 先清空筛选，再关闭。挂起重读保留已打开的面板并阻止提交，切换作用域关闭面板。宿主传入 `modelSelectionHint` 时，搜索框最右侧显示 14px 信息图标，悬停或键盘聚焦时通过共享 Tooltip 展示说明。清空按钮在图标左侧，筛选时信息图标保持原位。`roleSummary` 和 `roleBadges` 保留宿主给出的展示信息。`inherit` 在未筛选时提供清除显式选择的入口。

`combined` 用于提示词输入框和定时任务。鼠标选模保留面板，Enter 确认选项后关闭。选中模型且有回调时，底部标题行左侧显示双星图标和「思考程度」，右侧只显示当前档位。输入和清空搜索词时，标题行布局保持不变。多档时滑块在标题下方占满一行，切换档位不改变轨道长度。[GemSlider](src/desktop/GemSlider.tsx) 保留 Radix 的键盘操作和离散无障碍值。拖动时按首末刻度间的距离计算连续位置，方钮与填充右缘共用 90ms 缓动。每个刻度两侧各四分之一档距内（最多 10px）有吸附效果，最靠近刻度的 40% 范围内对齐刻度，向外逐渐恢复跟随指针。方钮吸附时以中心为支点轻微压缩、回弹，180ms 内复原。在同一吸附区微动或松手不重复播放，跨档时取消前一次回弹。档位按指针目标位置跨过相邻刻度中点即时切换，不等待缓动结束。松手后两者一起吸附到所选刻度，取消拖动或失去指针捕获时恢复到当前选中档位。轨道内的 42 个光点按固定位置和相位错开闪烁，向右上方漂移。闪烁周期按档位从 3.5 秒缩短至 1.4 秒，漂移周期为闪烁周期的三倍。标题行与紧凑输入框共用双星图标，主星居中。紧凑按钮和浮层共用 `--gem-hue`，两处双星与标题行的档位文字同步变色，深浅主题分别调整亮度。选中最高可用档位时，轨道、方钮、双星与标题行档位文字一起变紫。关闭浮层后紧凑按钮保留档位色，常规输入框的档位文字沿用 `--muted-foreground`。24px 折面轨道保留 32px 操作区，26px 方钮在悬停或拖动时放大 8%。方钮中的 15px K 与[侧栏](src/desktop/session-page/use-session-page.tsx)复用[品牌轮廓](src/desktop/kite-mark.ts)。滑钮分开绘制四片，按下时略微展开，松开时收拢。方钮遮住经过的刻度点，填充范围内的刻度点亮起。旧配置不对应可选档位时保留空心方钮。装饰图形不接收指针事件。浅色主题使用随档位切换的蓝灰或紫色轮廓及轻投影，深色主题使用内侧明暗边缘。组合浮层按打开时的入口宽度和实时右边缘定位，模型名或档位文字变宽时滑轨保持原位。补充问题出现时，紧凑输入框保留同一个按钮，只显示双星图标。图标使用 16px 的 SVG 画布，主星与权限图标、输入文字行盒和发送或停止按钮垂直居中对齐。浮层改以图标按钮居中定位，恢复常规布局时重新测量文字按钮。两次切换均保留搜索和选择状态。减少动态效果时直接吸附并关闭装饰动画。松手不重复提交档位。[桌面浮层回归](../../apps/desktop/test/session-shell-browser-runner.fixture.ts)的 `--composer-menu` 检查两档和六档模型的拖动位置、档位同步及松手落点。

`resolveThinkingEffort` 由选择器、Native 宿主和定时任务共用。聊天与定时任务编辑器切换模型时保留当前显示的档位，缺档时由 `effortForModelSwitch` 按档位顺序向下查找，选择最接近的可用档位。没有更低档位时再按目标模型解析。已解析的明确值优先，缺省为 medium，稀疏目录不含 medium 时取最低可选档位。底部档位、入口摘要、滑块无障碍值和宿主交付值一致，挂载不会写回。按 `low/medium/high/xhigh/max/ultar` 顺序映射显示的子集。单档直接显示，旧 none/minimal 值不生成新选项，用户可显式改选可用档位。没有选项时不生成滑块。参见[浮层回归](test/isolated/model-effort.test.tsx)与 [Native DOM](../../apps/desktop/test/isolated/native-model-picker-dom.test.tsx)。

2026-11-07，Windows x64／Bun1.4.4／Electron44.3.0，基于`ad9015854`加本次具体默认档位与发送修复：[浮层](test/isolated/model-effort.test.tsx)、[Native模型选择](../../apps/desktop/test/isolated/native-model-picker-dom.test.tsx)、[定时任务](test/isolated/scheduled-tasks.test.tsx)及[完整桌面发送](../../apps/desktop/test/isolated/native-new-conversation-dom.test.tsx)四个完整文件176项／2884断言通过，UI／Desktop类型与定向Biome通过。新增回归核未配置时首次显示中、原配置和会话记忆优先、旧推荐缺档位、稀疏目录、无滑块操作的首条与后续发送、切会话与切模型，以及定时任务默认值保存。实际生产编译样式与NativeModelPicker的隔离 Electron 中也核对了发送意图；下游参数编码复用[输入owner](../../apps/desktop/src/input.README.md)所述Service／SDK物理请求证据，相关源码和schema未变。未调用远端付费模型，也未验收正式安装窗口或其他平台。本机原始证据已缺失。

[Desktop 构建](scripts/build-desktop.ts)在普通 workspace 与源码外候选中均输出实际 desktop/index.js 和原样 desktop/style.css，补齐新增 exports；Native renderer 编译 CSS/字体并纳入原递归 manifest。[原页面测试](test/desktop-page.test.tsx)迁回原 12 项展示断言。正式 macOS 窗口、原身份读写和剩余旧页面迁移范围由 Desktop owner 维护。

定时任务与提示词输入框共用组合入口。选择器也支持单独展示模型或档位。`model` 显示同一分组列表，选中即关闭。`effort` 用 `PillSelectTrigger` 与 `DropdownMenuRadioGroup` 展示可选档位，勾选当前值，选择后返回表单。无模型、无回调或无可选档位时禁用该入口。切换到另一模型后采用其配置档位，单独调整档位保留模型 ID。见[定时任务表单回归](test/isolated/scheduled-tasks.test.tsx)。

定时任务模块的侧栏、页面、新建／编辑面板、搜索、筛选、空状态和删除确认统一使用“定时任务”；侧栏、空状态及任务列表复用 `AiSchedulingIcon` 定时任务图标。公共组件接口与宿主调度语义保持。

2026-11-04，定时任务筛选组使用公共Tabs的className统一内外胶囊圆角：原整文件20项回归、UI typecheck和定向Biome通过。隔离Chrome在明暗主题×1280／800／390px六组30阶段逐步核全部、已启用、已暂停及Home／End键盘切换，容器与选项四角均达到各自半高的胶囊轮廓，焦点无重复outline且无横向溢出；此修正只作用于该筛选组，其他Tabs的默认外观与运行逻辑保持。本机原始证据已缺失。

同日仅调整定时任务更多菜单弹出层的紧凑排版：隔离Chrome深浅主题×1280／800px四组实际对比确认选项由42px收紧为28px、文字13px，外部标题、按钮、筛选与统计的计算字号及数量保持。逐步核打开、Escape焦点恢复、键盘重开、暂停后的计数／启用菜单及删除确认取消，页面零异常；本轮CSS Biome通过。本机原始证据已缺失。

新建定时任务从空模型开始，用户明确选择可用模型后才能创建。已解绑的定时任务保留编辑入口，禁用立即运行和启用。编辑时模型选择器为空，选择新模型后才能保存。

[侧栏](src/desktop/Sidebar.tsx)提供归档和恢复菜单。当前选中或仍在推进的归档会话保持可见，其他归档会话在[设置 → 归档](../../apps/desktop/docs/session-controls.md#会话归档)中按项目查找。删除使用[应用确认弹窗](src/desktop/FullPermissionConfirmationDialog.tsx)，由宿主核对目标并执行。

[ScheduledTasks](src/desktop/ScheduledTasks.tsx)负责定时任务页、状态筛选与任务／说明／项目文字搜索；全部／已启用／已暂停复用[公共Tabs](src/desktop/components/ui/tabs.tsx)的TabsList／TabsTrigger，选项通过共享 `utility-page-filters` 使用胶囊圆角与选中底色，数量保留在标签旁，受控选择继续与搜索取交集，结果由对应TabsContent关联；不再保留任务页自建筛选按钮的底色、边框、选中和焦点样式，没有任何任务时不产生无对应页签的tabpanel。搜索框复用公共 Input 的无边框底色、字号和键盘焦点状态，搜索图标位于框内且不拦截输入，label通过htmlFor关联准确输入ID；[ScheduledTaskCard](src/desktop/ScheduledTaskCard.tsx)负责任务行、更多菜单、删除复核与任务详情入口；更多菜单弹出层沿共享选择器指标使用13px文字、18px行高、28px选项及4px／8px上下／左右内边距；选项显式采用border-box，避免Portal脱离主区盒模型后把最小高度和padding相加。页面和触发按钮字号保持原规则；[ScheduledTaskEditor](src/desktop/ScheduledTaskEditor.tsx)负责弹窗表单，项目直接复用[新对话的ProjectSelector／ContextMenu](src/desktop/NewConversation.tsx)，模型与思考程度共用上述 ModelEffortSelector 的组合模式。权限行与会话输入框复用[权限选择器](src/desktop/PermissionSelector.tsx)的模式、图标与菜单。定时任务权限菜单直接列出图标、模式名称和选中标记，选中后更新表单，随创建或保存提交。新建选中「自动审核」，编辑时显示已保存的模式或旧任务的「跟随默认」。宿主支持无项目会话时，新任务默认选择「不关联项目」，通过空项目标识交给宿主；项目菜单、选中标记与普通新对话同源，不保留自建TaskChoice或选择浮层样式。模型目录保留准确ID、提供商、名称、已配置思考程度和可选档位，选择模型后按新模型配置显示，保存当前显示的具体档位，未调整时也解析并保存模型配置或缺省medium。已保存但当前不支持的档位不能保存，不静默改成其他档位。[类型与校验](src/desktop/scheduled-task-types.ts)保存宿主契约，原ScheduledTasks入口继续重导出类型、编辑器和校验函数；实际持久化与派发归Desktop。定时任务标题由页面首行呈现，SessionPage 的顶栏保留窗口与导航控件。任务列表始终单列。表头和任务行用同一网格对齐名称、项目、运行计划和运行记录，名称下方提供一行说明。内容区不超过 760px 时把项目与次数移到下一行，不超过 480px 时纵向排列。页头随列表滚动固定在顶部，窗口高度不超过 440px 时恢复正常滚动。更换筛选和搜索条件时列表回到顶部。任务行用留白分隔，悬停反馈和资料空间共用 `utility-page-row`。未读完成标记在行尾显示为绿点，并为任务入口提供无障碍说明。精细指针设备在悬停、聚焦或打开菜单时原位显示更多图标，触屏上常显。逐次运行状态由详情展示。编辑、立即运行、暂停／启用和删除由同一菜单提供。编辑在菜单关闭后打开弹窗，关闭后归还菜单按钮焦点。任务操作进行中由原菜单按钮显示圆环，菜单项暂停接受操作。窄区中搜索移至筛选下方。清除筛选后复用原搜索框并归还焦点。

[任务详情](src/desktop/ScheduledTaskDetails.tsx)在标题下排列项目、运行安排和下次运行时间或暂停状态。运行安排旁的「查看说明」按需展示完整任务说明。详情与列表共用 `utility-page-content` 内容宽度与 `utility-page-scrollbar` 滚动条留白。「返回定时任务」链接优先挂到宿主顶栏，独立使用时位于标题上方。详情打开时，列表保留原筛选与滚动容器并暂时停止交互，返回时将焦点交还任务标题。

[运行记录](src/desktop/ScheduledTaskHistory.tsx)保留同名无障碍区域。表头只用一条底线，名称、状态和起止时间按列对齐，行间留白。内容宽度不超过 760px 时，已有时间带标签移到名称和状态下方。会话名和右侧「打开会话」共用任务与运行标识。可打开的记录复用 `utility-page-row`。多条记录时，鼠标悬停或键盘聚焦该行才显示右侧入口，单条、缺少名称、打开中或触屏设备保留入口。入口与主信息对齐，内容宽度不超过 540px 时只显示图标。状态始终可见，带原因的状态按钮可在原行展开与收起说明，打开会话失败时原行直接显示错误。已知原因码由 `scheduledTaskError` 转为中文，不推断运行状态和缺失时间。

新增和编辑弹窗通过 Radix Portal 挂载在窗口宿主，独立使用时回退到会话外壳或任务页。遮罩覆盖整个窗口，Radix 管理焦点范围，正文独立滚动，关闭后以 `preventScroll` 恢复焦点。保存期间禁用关闭按钮并拦截 Escape。每次弹窗打开绑定独立的表单身份，迟到的保存结果仅能关闭自己的弹窗。表单的EditorSection／EditorRow使用底色和留白分组。名称与任务说明用可见的必填标签关联输入控件。运行计划按表单容器宽度排列，重复频率、时间、时区和仅在每周计划中出现的星期菜单按同一顺序显示和聚焦。运行设置按行展示，左侧是标签，右侧是控件，行高至少 40px。模型行同时显示已选模型和思考程度。定时任务局部样式移除弹窗、分隔线及表单控件描边。文本和时间输入沿用公共控件的键盘焦点底色，星期选择沿用按钮的焦点样式。说明区复用[公共Textarea](src/desktop/ui.tsx)及其[组件库控件](src/desktop/components/ui/textarea.tsx)，高度限制为96–240px，支持纵向拖拽。重复频率、时区和星期复用DropdownMenu单选与PillSelectTrigger。时间使用共享[TimePicker](src/desktop/components/ui/time-picker.tsx)／[Input](src/desktop/components/ui/input.tsx)，沿[shadcn Time Picker 示例](https://ui.shadcn.com/docs/components/base/date-picker#time-picker)采用type=time并隐藏系统选择器图标；step=60保持原分钟精度，通过form属性关联原表单。时间直接在运行计划中输入。表单可固定 IANA 时区，或省略选择跟随宿主。项目行复用[新对话的更多设置和起始分支菜单](src/desktop/NewConversation.tsx)。选择 Git 项目后可打开「新建工作树」，选择跟随检出或指定本地分支。新建和编辑均保留已填字段，切换项目会清除工作树选择。只接收当前项目和当前连接的分支列表。已有工作树任务不会因读取失败降级到原项目目录，分支无效时须重新选择，或明确关闭工作树后再保存。时钟与实际调度归 Desktop 宿主。清空时间会禁用保存，重新输入后可继续。调整思考程度不改变模型。不附加安排摘要和环境解释。

定时任务可由宿主通过 `detailNavigation` 指定当前详情 ID。列表在展示详情时保持挂载，保留搜索、筛选与滚动位置。详情的「返回定时任务」由左箭头和文字组成，使用 `SessionPage` 顶栏的会话标题区域和左侧间距。返回列表时按详情 ID 恢复任务行焦点。 [详情组件](src/desktop/ScheduledTaskDetails.tsx) · [共享页面壳](src/desktop/SessionPage.tsx)

定时任务保存失败在原弹窗显示，保留草稿。任务行更多菜单中的操作失败交给宿主的 [ErrorFeedbackContext](src/desktop/error-feedback.tsx)，保留原草稿、确认及运行记录。独立使用且缺少宿主反馈时，在原控件区域显示错误。

2026-12-05，Windows x64／Bun 1.4.4／Chrome 158，`3b01704f2` 加本轮工作树。[定时任务组件](test/isolated/scheduled-tasks.test.tsx)与[桌面宿主 Hook](../../apps/desktop/test/isolated/native-scheduled-hook-dom.test.tsx)共28项、267断言通过。隔离渲染器在深浅主题与340–1280px窗口宽度下逐步核对读取失败和恢复、新建保存、搜索和筛选、运行结果接管、编辑栏由覆盖恢复为并排时的草稿，以及取消编辑和删除确认后的焦点。[桌面导航夹具](../../apps/desktop/test/sidebar-actions-browser.fixture.ts)核对 Windows 和 macOS 标记下进入定时任务及前进后退时标题只在主区出现。浏览器用例使用隔离数据和受控回调，覆盖共享渲染器与导航。完整桌面导航用例停在切到变更面板后的浏览标签可见性断言，[桌面定时任务 DOM](../../apps/desktop/test/isolated/native-scheduled-tasks-dom.test.tsx)一项停在额外的 `outputs.sources` 读取断言。两处均在 HEAD 对照复现。

同日卡片布局迭代，定时任务组件和桌面宿主 Hook 共28项、285断言通过。Chrome 158 隔离渲染器核对了单张卡片在宽区占一列、跨680px内容宽度重排、长说明两行预览、菜单入口及忙碌期间禁止再次操作。逐步观察了运行失败后恢复、新记录出现、右栏覆盖时聚焦名称、关闭编辑或取消删除后焦点返回原卡片。桌面定时任务 DOM 复跑仍在原 `outputs.sources` 读取断言失败。

同日卡片与运行记录排版迭代，定时任务组件和桌面宿主 Hook 共28项、289断言通过。Chrome 158 隔离渲染器核对深浅主题与340–1280px窗口宽度下的卡片排版和长文本、历史键盘展开与收起、失败及未知原因、打开准确记录的会话和新记录接管。展开后同排相邻卡片高度保持。桌面定时任务 DOM 复跑仍在原 `outputs.sources` 读取断言失败。

同日运行记录覆盖面板迭代，Chrome 158 隔离渲染器在1280／800／460px用长记录逐帧核对了列表列数、卡片位置及高度、原滚动位置和面板单独滚动。关闭按钮、Escape 和点击遮罩均还原原入口焦点，打开准确记录的会话失败后仍可查看原记录，并排编辑栏的草稿保持。组件和 Native 定向用例共30项通过，另有一项相邻会话读取断言在原组件对照也复现失败。

同日紧凑卡片迭代，Chrome 158 对照同一批数据，1280px 宽窗口中带三条运行记录的示例卡片由217px降到119px。340–1280px核对说明省略、底栏折行和深浅主题，三个窗口宽度逐帧验证覆盖面板开关时列数、卡片和列表滚动位置保持。定时任务组件、宿主 Hook 与 Native 会话打开失败用例共29项通过。

2026-12-05，Windows 的 Chromium 隔离夹具使用共享页面和编译样式，核对键盘打开弹窗、模型菜单退出、保存失败保留草稿及重试、800×520 窄窗内滚动、编辑与焦点归还。带18条记录的详情打开及返回前后，列表的两列宽度、卡片尺寸、321px 滚动位置及原入口焦点保持。会话读取失败按原记录显示，返回后搜索仍生效。夹具使用合成宿主回执，未覆盖安装版窗口和实际调度。

2026-11-03，Windows x64／Bun1.4.3／Electron44.3.0，`c82f0efea`加本轮工作树：实际development窗口核名称普通／鼠标聚焦／键盘聚焦，只有控件自身边框与公共焦点环，原名称、时间及说明区高度保持。隔离生产CSS在Chrome156深浅两主题核7个字段／卡片的背景、边框及8px圆角一致，名称外层无卡片边框；进一步核键盘切换、多行输入、保存中禁用、模拟保存失败后原文与操作恢复，页面零异常。原定时任务整文件20项／182断言、UI类型及定向Biome通过。此验证使用隔离保存回调，不声明真实宿主保存或其他平台发行资格。本机原始证据已缺失。

2026-11-03，同一Windows开发窗口逐步核对公共Textarea的空白聚焦、中英文与多行输入、Enter换行、全选清空、80px与240px之间的拉伸及缩回，内容、输入位置、底部操作与原时间保持正常；原定时任务回归整文件20项／182断言、UI类型及定向Biome通过。此次替换保持原草稿、校验、pending禁用和保存回执处理；不新增宿主或调度能力。

名称直接复用[公共Input](src/desktop/components/ui/input.tsx)，不再套带边框的卡片，36px高度之外沿公共控件样式；关联label使用sr-only，不参与布局，placeholder为“名称”，保留原aria-label和整行左对齐输入。名称、说明、时间与分组卡片统一使用--card背景、--input边框和--form-control-radius圆角，不再使用任务页的混合填充或覆盖公共输入样式。焦点只由控件自身呈现，时间控件继续右对齐并使用等宽数字。2026-11-03，Windows x64／Bun1.4.3／Electron44.3.0，`c82f0efea`加本轮工作树：在当前development窗口逐步观察空名称聚焦、中英文输入、Home移动、全选和清空，位置正常且原时间保持；原[定时任务回归](test/isolated/scheduled-tasks.test.tsx)整文件20项／182断言通过。此范围为共享样式与当前开发窗口，不扩展安装发行或其他平台资格。

删除确认说明已有会话会保留。SessionPage／Sidebar透传宿主的resumeNewConversation导航回调，只有宿主明确授予时才允许在忙碌期间返回已有准备页，不授予新的提交或项目操作。事实和执行资格均来自宿主参数，UI不调度或调用模型。异步失败保留字段，pending阻止重复点击，缺宿主保存回调仍禁用；新建表单保留稳定创建意图key，真实任务ID、未知回执核对及原会话归属仍由Native持有。列表 ScrollArea 继续固定到视口宽度。验证见[DOM测试](test/isolated/scheduled-tasks.test.tsx)，真实持久化、权限及完整Native窗口观察归[Desktop owner](../../apps/desktop/docs/background.md#native-定时任务)。

2026-10-25，Windows x64／Bun1.4.3，`b31d05415` 加本轮工作树：原模型浮层与Native模型选择器DOM两个完整文件24项／326断言通过，核思考面板无常驻提示、模型列表单份辅助说明、选模后撤下说明、档位回调、三种原协议来源过滤及首次运行前不限协议。Chrome155隔离组件配合生产编译CSS在深浅主题、1280×800／390×800／390×360六组场景逐步核打开、调档、双栏切换、滚动选择末项和返回，说明12px且完整位于原290px外框内，无横向溢出或浏览器异常。UI／Desktop类型检查、定向Biome与文档检查通过；未重验完整安装版Electron或真实模型。

[新对话欢迎区](src/desktop/NewConversation.tsx)仅显示居中标题。项目／分支菜单与 Composer 继续承载正式 Native 新对话准备，不展示任务建议卡片。纯 UI 只编辑／聚焦草稿和回调宿主选择，项目字段承载宿主 ID，不据此读取目录或执行 Git。创建、权限、实际模型及首次消息接管归 [Desktop owner](../../apps/desktop/docs/session-controls.md#native-新对话准备与首次发送)；不将准备页状态转为 Session 或执行 authority。

原 [BackgroundExecutions](src/desktop/BackgroundExecutions.tsx)由 Native 的 SessionPage 用作「会话摘要」面板，保留 Shell／子 Agent 分组、名称、当前任务和子详情回调。宿主可声明 queued／starting／unknown／restored 状态；当前环境模式 `currentOnly` 的 Shell 由宿主先核验后台启动来源，再显示运行中的执行。前后台身份归 Native 适配。Shell 逐项 `canStop=false` 或缺少停止回调时不提供停止入口；子列表保留记录、状态和只读详情。旧状态、unknown、恢复历史或宿主未提供停止资格时不可停止；回调保原 Execution／task 范围，不从同一 child Session 推断最新目标。状态本身不证明进程清理。摘要宽度及宽窄窗口的停靠／浮层由 SessionPage 管理。[SessionSummaryOverview](src/desktop/SessionSummaryOverview.tsx) 在已有执行区前显示环境、上下文与变更，仅消费宿主已核实的事实。宿主提供打开目录回调时，环境中的目录行使用可键盘操作的整行按钮，右侧常显跳转图标，文件管理器由宿主调用。上下文总量与输入区圆环共用估算、模型窗口和显示逻辑。占用比例最多保留一位小数，圆环浮层和侧栏的常规用量行只显示用量／容量及单位，分项按宿主估算展示。仅当旧分项之和与实测基线预测总量不同，才展示独立估算说明。首次读取前保留总量行、占用条和分项网格的位置。MCP 工具在自己的统计行使用原生 details 展示名称。仅在宿主确认当前项目是 Git 仓库后渲染变更区。变更行并列显示已核实的完整文件数和文本增删总行数。切换比较范围等待新文件数时预留变更行，收到文件数后可独立补齐整个比较范围的增删总行数，列表达到展示上限时也可显示该总数。宿主提供详情回调时，整行可点击，并打开独立变更面板。按钮沿用摘要行的水平内边距，并向两侧扩展等量的点击区，使图标和文字与环境行左对齐。共享 UI 不读取仓库或请求内容。卡片采用 12px 上下、14px 左右留白。有内容的区块同级排列，分隔线只出现在实际显示的区块之间。停靠时，摘要与会话正文组成两列布局。摘要固定为 320px，从主面板顶边延伸至底边并直接贴合右侧栏分隔线。浮层和停靠栏都使用与右侧栏相同的页面背景。浮层按内容高度显示。上方保留 16px 留白，最大高度根据 `SessionPage` 原布局观察器测得的提示词输入框顶边计算，底部至少与输入框相隔 16px。浮层中提示词隐藏时，最大高度沿用会话区底部留白。后台执行、计划步骤和输出列表按内容展开，统一由面板处理纵向溢出。输出在列表末端进入面板可视范围时请求下一页。[OutputReferences](src/desktop/OutputFiles.tsx) 按宿主确认的顺序和来源展示文件链接，点击可打开预览。会话摘要各区块的文字标题共用字号、字重、颜色和下方间距。没有条目的分组及没有内容的卡片均隐藏。环境状态由宿主通知自动更新，标题不提供手动刷新按钮；子智能体的名称、图标与状态组成整行会话入口。后台 Shell 行显示宿主核实的原命令，单行溢出时以省略号显示并在悬停时提供完整命令。命令暂未核实时显示「Shell」。停止沿原回调提交。Native 宿主在读取失败后保留原内容并后台重读，普通环境卡不追加异常文案或临时重试按钮。`SessionPage` 按分栏前的主面板宽度决定停靠，将同一个固定宽度用于停靠判断、CSS 网格列和浮层，再给正文或欢迎页留出最大内容宽度和 80px 水平留白。窄窗浮层按主面板实际宽度限制尺寸。右侧栏开关时，摘要直接使用分栏刚提交的会话宽度计算停靠。主面板的 ResizeObserver 继续核对实际宽度。两处都按整像素判断，避免分栏百分比舍入使临界宽度重复切换。摘要可见时从会话区域划出独立一列，正文、输入区及其滚动条使用剩余空间。空间不足时默认关闭，手动打开使用浮层。卡片关闭／浮层时的基础安全区沿 `--conversation-inline-padding` 随窗口使用28／20／12px，与无环境卡的准备页一致，不因卡片挂载恢复成固定28px。停靠栏因宽度不足收起时恢复 `default` 偏好，拉宽后自动停靠；显式 `closed` 保持关闭，窄窗仍可手动打开浮层。停靠列直接显示或收起，滚动条分别位于会话区与摘要列内。窄窗浮层直接显示或隐藏。点击会话摘要及其开关以外的区域会关闭临时浮层，外部控件继续处理该次点击，摘要恢复自动停靠偏好。完整目录、准确停止、只读子详情和草稿往返归 [Desktop owner](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)，UI 不取得新执行或读取 authority。

[计划进度组件](src/desktop/PlanExecutionProgress.tsx)在环境卡与原轮历史复用同一份步骤行展示。环境卡的计划名称与进度共用一行，分别提供原文定位与步骤展开。右侧悬停和无障碍名称保留完整进度摘要。计划栏接收宿主给出的进度、可用性与开合状态，并在子智能体与输出之间挂载。轮次摘要在原终态和结果展示后挂载历史入口。会话定位通过原消息展示键打开折叠的轮次，正文准备后移动阅读位置和焦点。定位消息时保留已显示的摘要浮层。事实读取、版本和终态交接归 [Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-计划入口与完整审核)。

环境信息卡片的各组列表、计划行和展开后的步骤共用卡片内侧的左边线，行内左右各留 4px。列表共用带纵向渐隐的原生滚动区，短列表使用完整行宽。悬停通过更新滚动条颜色控制可见性，避免改变行宽。[共享桌面样式](src/desktop/style.css)统一控制环境卡的滚动区尺寸与对齐。

[工具行](src/desktop/ToolActivity.tsx)沿用宿主传入的计划文档位置。路径过长时省略目录中超出可用宽度的部分，文件名仍可见，悬停显示完整路径。

[会话工具样式](src/desktop/styles/tool-activity.css)统一将轮次、思考和工具摘要、单步工具及子 Agent 入口的悬停色与按下色设为透明。展开状态只控制内容和箭头，外框留给键盘焦点。行内文件链接继续用下划线提示可点击。[会话浏览器回归](../../apps/desktop/test/native-aggregation-motion.fixture.ts)在深浅主题下核对悬停、右键、按住、点击、移开和键盘返回。

2026-10-25，Windows x64／Bun1.4.3，`b31d05415` 加本次环境卡阈值修改：`bun test ./packages/ui/test/isolated/desktop-sidebar.test.tsx` 整文件9项／332断言通过，核新对话冷挂载、1559／1560px边界、晚到内容、手动浮层、关闭记忆及缩放恢复。UI／Desktop类型检查与定向Biome通过。Chrome155隔离夹具加载实际NativeDesktop／SessionPage和生产编译CSS，深浅主题逐步观察1440px默认关闭、手动开合、1920px自动停靠、缩窄再恢复及500px窄窗；921帧中卡片始终一份，手动开合时740px输入区位置及宽度保持，草稿保留，窄窗无横向溢出，浏览器零异常。夹具使用模拟桥接数据，未重验真实首条消息创建或完整安装版Electron；保留原嵌套关键帧编译提示。

自动权限审核的当前投影读取 `authorization.check`，展示状态使用 `checking`／`auto_checking`／`queued_auto_check`；旧 `authorization.review` 及其历史展示状态仅兼容读取。TUI 与 Desktop 的实际子 Agent 均沿通用类别和相同消息组件展示，`review` 类别不建立独立 Agent 引擎。自动权限审核和标题内部 Model 不进入子 Agent 投影、数量或步骤；目录边界来自 Core 的实际记录，不依靠 UI 隐藏。权限证明与原子派发仍归 Agent，UI 不从状态授予执行权。

原 [Approval](src/desktop/Approval.tsx)经 `InteractionCard.renderApproval` 接入宿主，保留单次批准、拒绝和分体范围菜单；只有原卡实际提供可复用范围才显示菜单。宿主可按已识别范围提供单行文案和无障碍说明；控件始终提交原 optionId，不改变授权内容。工具类型与单行省略的等宽正文分层，悬停或聚焦时，Radix Tooltip 展示宿主提供的详情正文。Shell 使用完整命令，保留原换行。Shell 浮层的高度取 160px、视口高度的 30% 和浮层可用高度中的最小值，超出时在浮层内滚动。没有详情正文时仅显示行内文本。[ApprovalHeader](src/desktop/ApprovalHeader.tsx)承载右上逐项分页、紧跟标题的子名称及固定彩色图标，主 Agent 不显示名称；图标仅按宿主交付的准确随机 Session identity 稳定分配，不依赖可改名称或渲染次数。`embedded` 去除重复标题和外框，独立按钮、grant 与 disabled 语义保持。slot 只接原卡、disabled、原完整附件正文与已获准的回答回调；紧凑模式自动读取并核对原完整附件，失败可重试，未验证时没有回答回调，换卡即失效。MCP／问题／计划仍沿独立表单。ToolActivity 的审批文案由盾牌图标的无障碍名称与提示提供，工具行的可见文字只显示动作和描述。执行结果沿无障碍名称及原位详情呈现，`dispatchCommitted` 继续表达宿主确认的派发事实；准确来源、accepted decision 和原提交链归 [Desktop owner](../../apps/desktop/docs/session-controls.md#原审批面板与授权观察)。

[QueuedMessages](src/desktop/QueuedMessages.tsx)由 Composer 的可选 `queue` 接入，在同一外框顶部显示受控 pending 条目。真实 Markdown 经原 [MessageContent](src/desktop/MessageContent.tsx)安全解析；预览将块元素压为单行并省略，Tooltip 展示完整 Markdown，保持禁 HTML／远程图片获取的原合同。无序号或额外业务状态串；可折叠，常显手柄、编辑和删除。原生拖拽及手柄 Alt+↑／↓只交付当前完整 ID 排列，拖拽中成员变化拒绝旧操作；所有内容移除、变更和异步状态均由宿主确认，不维护乐观副本。`editable:false` 仅禁编辑，附件等条目保删除和调序。编辑成功后的普通 `draft` 仍由宿主 `onChange` 管理，`queueFocusKey` 只在同 scope 变更后聚焦并移 caret 至末尾，暂时 disabled 等待解锁，换 scope 不抢焦点；没有编辑模式或取消／恢复逻辑。[队列 DOM](test/isolated/desktop-queued-messages.test.tsx)核委托回调、完整 MD、Tooltip／Escape、折叠、迟到拖拽隔离、pending门禁与聚焦，服务撤回和未知结果归 [Native owner](../../apps/desktop/docs/session-controls.md#原运行中消息队列)。

Conversation 在调用宿主 `renderMessage` 之前统一排除 thinking、timing、terminal 内容以及宿主明确标为 `presentation:hidden` 的非工具消息；隐藏项不占消息行，也不拆分相邻工具。工具仍按原规则保留真实失败、取消与结果未知。只有结构标记的准确 Turn 保留一个原顺序锚点和静态状态行，不产生空折叠控件；有可读正文或工具的 Turn 沿用原分组，隐藏思考不会打断相邻工具聚合。已确认终态的原 Turn 不因遗留 incomplete 前缀继续标记忙碌，其他活动 Turn 仍保持实际状态。非 Trace 会话的过程 Collapsible 以原 Turn 的 process／complete 阅读 key 区分生命周期，终态重分组直接进入关闭状态，避免旧过程在退出动画中与最终回复同时重绘。Native Trace 会话复用同一个轮次折叠容器，保留开合状态。手动展开与收起沿用原动画，工具展开选择仍由 Conversation 阅读状态保存。在思维链之外，连续工具在同一 Turn 内聚合，不依赖只读／Shell 分类；可读消息或不同 Turn 分隔分组。逐消息的宿主 `renderMessage` 仍逐项调用，不将原记录吞成首项。单条工具详情与工具聚合使用独立阅读 key；宿主提供 `presentationGroupId` 时，第一项即以 `aggregate` 聚合壳呈现，后续新增、回执替换和 metadata 补齐不换 DOM 或阅读开关。缺省聚合身份回退首项`presentationKey ?? id`，逐项开关与React key也优先使用宿主的稳定`presentationKey`，阅读缓存保留仍存在的展示身份别名；原消息ID仍交给正文reader及业务回调，不从展示身份取得权限。聚合默认收起，后续增加工具和状态更新保留用户选择。标题按实际动作去重组合，如“编辑文件读取文件运行命令”，直接拼接动作，不加“了”或顿号，不显示工具总项数；标题后不追加任何文本，各项仍保留原审批、运行、等待与异常事实，缺状态不推断成功，重新评估不计完成；不切换到最后工具的名称／路径。聚合通过`--tool-aggregate-max-height`统一限制整体最高400px，32px标题以外的列表最多368px并在内部滚动，聚合内列表项之间不再额外留纵向间距；长异常详情的滚动区随总高收缩、保留全文，列表及长详情支持键盘聚焦滚动。聚合、工具详情、差异、Shell 输出及子过程的纵向滚动到达边界时继续传给外层阅读区，无溢出时直接由外层滚动；横向滚动仍限制在原区域。上述阅读区显式启用公共 `ScrollArea.chainScroll`：仅在目标及内层均无法沿当前方向继续时，以非 passive wheel listener 将纵向增量交给最近可滚动祖先，并阻止重复原生滚动；内层仍可滚动、横向／Shift手势、缩放和不可取消事件保留原处理，卸载或停用时移除监听。边界、嵌套、行／页单位与清理由[滚动回归](test/isolated/desktop-file-diff-scroll.test.tsx)验证。执行失败或审批未通过的工具均通过逐项展开显示完整原因，工具行和聚合标题不附错误预览；成功读取保留原文件操作。组内保留文件行、修改差异、Shell、问答和未知工具的各自阅读；聚合本身不重复挂载各项 reader。ToolActivity 的 `renderItem` 只替换组内单项，原组壳和开关仍由组件管理，让宿主把未核实原记录保留在独立的逐项展开内；缺已识别 toolName 时不把原始 text 作为收起的错误预览，实际状态仍显示。[聚合 DOM 回归](test/isolated/desktop-tool-aggregation.test.tsx)核活动聚合、单项升级、手动选择与后续更新。[思考轮次回归](test/desktop-reasoning-turns.test.tsx)核宿主不接收原思考、无正文终态／耗时／原用户顺序、无空控件与工具聚合。

2026-10-25，聚合高度与错误披露调整后，共享聚合和页面两整文件33项／489断言通过，核标题无任何状态或数量追加、失败与审批原因只在对应项展开、完整错误各段保留、收起后隐藏及重开恢复、成功文件操作和问答阅读，以及失败Shell终态只给一个输出流时保留另一个既有输出流；UI／Desktop类型、定向Biome与文档检查通过。生产CSS下450px总高、内部键盘滚动、完整长错误阅读及开合全过程归[Desktop owner](../../apps/desktop/docs/conversation.md#原工具过程与结果阅读)的本轮浏览器证据。以下状态计数记录只描述调整前的原版本。

2026-10-25，macOS arm64／Bun1.4.2，`bfdb6a273` 加本次连续聚合工作树：工具聚合、共享页面、思考轮次、阅读缓存、阅读滚动与轮次回复六个相关文件共61项通过；DOM隔离文件按原环境各自执行，避免测试全局清理干扰后续文件的ResizeObserver。UI／Desktop typecheck和定向Biome通过。新增回归覆盖首项稳定壳、混合工具、可读消息／Turn边界、真实状态计数与共享task组内准确导航。生产CSS和Native回执交接的浏览器过程证据归 [Desktop owner](../../apps/desktop/docs/conversation.md#原工具过程与结果阅读)。

宿主明确交付 `Message.inputKind:input.steer` 及 `turnId` 的用户引导属于原 Turn 的过程，沿同一 MessageItem／Markdown／附件与复制入口渲染；多条引导和前后工具／说明保持输入顺序，不新增处理段。可读轮次与结构锚点使用相同归组判断，只有引导及隐藏结构标记时也保一段过程。准确本地 sending 占位沿同一归属接管，failed／unknown 保原独立恢复展示；缺少类别或 Turn 身份的用户消息不推断为引导。终态后随原“用时”折叠，展开、阅读恢复和冷挂载保留完整正文，原最终回复与耗时仍各一份。

## 公共表单与观察

设置动作图标由 [SettingsActionIcon](src/desktop/SettingsActionIcon.tsx)统一使用 Hugeicons 免费线性图标；[DropdownMenu](src/desktop/components/ui/dropdown-menu.tsx)公开普通菜单项和分隔线，Content 可指定 Portal container，使设置内的菜单留在所属 Dialog 的焦点及 Escape 边界内。宿主决定菜单内容与业务资格，公共组件不建立连接或授权。同一菜单组件导出复选项供桌面按提供商连接统一勾选思考档位。上下文选择沿用共享 [Select](src/desktop/components/ui/select.tsx)，自定义值和作用域由宿主负责。

普通问题共用中立的 [原 schema 解析器](src/question.ts)。DOM [Questionnaire](src/questionnaire.tsx) 为完整可表达的标量或浅 object 提供单选、有限多选、闭合自由输入与多步骤；可以先浏览未回答的题目，最终明确点击提交时才发送完整答案。多选由有界且唯一的字符串选项数组表达，独立保存勾选状态并提交原选项 ID 数组。原字段和 choice 值、Unicode codepoint 长度与非空白约束保持；仅闭合浅 object 加明确 null alternative 的根 oneOf 可作为整份问卷的另一项决定，桌面 `ask_user` 的 `desktopAskUserForm` 可在选项无法呈现时使用明确的自由回答分支，也可将整段回复作为字符串数组的单项。无格式限制时使用普通文本框，无法确定文本映射时卡内提示，不显示原 JSON。其他工具和 TUI 保持原回退规则。选项名称左对齐，说明通过名称旁的信息图标在悬停或聚焦时显示，原生单选和复选控件通过 `aria-describedby` 引用说明。题头的原问题给选项组提供无障碍名称。多题导航沿用审批样式，以左右箭头和当前题号／总题数呈现，翻页后聚焦题目并重置卡片内部滚动。鼠标点选“自定义输入”进入文本框，原生单选的键盘方向键仍留在选项组内。翻页和最终提交各有独立按钮身份，避免浏览器将导航解释为提交。

[问卷题头](src/questionnaire.tsx)的 `QuestionNavigation` 只负责翻页。完整问卷由表单限制首尾，桌面异步问题由宿主按待答题循环切换。[输入区样式](src/desktop/styles/composer.css)将各题放在同一网格位置，保持切题时题头和主输入框位置稳定。工具审批卡与异步问题卡共用底色、圆角和 `0 1px 2px` 轻阴影。同时出现时，[底部布局](src/desktop/styles/markdown-and-panels.css)在两组之间留 4px，内容超高时可滚动。

普通结构化问卷出现时，主输入复用原编辑器并收为 44px 单行栏，已有附件与队列另占空间。问卷关闭后恢复常规高度。问卷与主输入同时显示时，底部区域保持 [Composer](src/desktop/Composer.tsx) 可用，并按会话高度预留阅读空间。单张普通问卷可收缩选项滚动区，优先为题头和底部操作留出空间。宿主可保持输入框可编辑并暂停发送，当前任务可停止时使用同一个按钮提供停止操作。纯文本题与选项题共用「问题」题头和底部回复栏。只有闭合 `{text}` 字段的题目直接显示「自由回答」文本框，输入文字为 13px，单行起步，超过四行后在框内滚动。选项题以 13px 题干和常规字重的 13px 编号选项展示，说明浮层为 12px。允许自由回答时在底部操作栏显示“自定义输入”，选中后以「自定义输入」作为行内文本框的占位文字，文本框占满选择控件右侧的可用宽度。空白和已输入时使用同一行高的文字光标，选项轮廓用于聚焦复选框或单选按钮。原 schema 的自定义对象允许 `choices` 时，末项为复选项，与原 ID 数组一起提交。只填自定义答案时仍提交原 `{text}`。TUI 多选题通过方向键移动焦点，空格键变更勾选，Tab 切换行内输入和选项焦点，Enter 继续或提交。桌面与 TUI 从 `request.recommendedOptions` 读取明确的推荐标记。旧 `ask_user` 问卷仅在可作答界面移除曾自动附加到首项的后缀，持久原请求保留。

结构化问题的可作答卡片使用共享选择行、与选项名同样式的「（推荐）」后缀、紧随完整文字的说明按钮和同一操作栏；已知 `Cancel answering` 展示为“跳过”，原 null 值保持。可作答卡不显示 kind/state、原请求或执行身份，原文和 choice 值仍用于提交与恢复；只读卡及 JSON fallback 保留原材料。普通问卷与普通工具审批卡片均无外边框，聚焦时不增加卡片描边。问卷回复栏在默认和聚焦状态下均无边框，自由回答使用随内容增高的无边框输入区，回复栏不显示待答数或字符数提示，长度不合规时保留无效标记并禁止提交。提交或跳过等待满 500 毫秒后在原按钮中显示加载动画，按钮保持原宽度，题型和多选计数独立于题干显示，原生单选与复选控件在选中行右侧显示对勾，选择行默认透明，状态底色在卡片底色上合成。对应样式由 [Desktop CSS](src/desktop/style.css)提供，深浅主题与窄窗共用。

`InteractionCard.initialQuestionDraft/onQuestionDraftChange` 与 `ActionInputForm.initialDraft/onDraftChange` 将草稿生命周期交给实际宿主，既覆盖步骤也覆盖原 JSON fallback。`questionDraftKey` 固定 Store、source/presentation Session、Interaction ID、revision 与 inputDigest，不以连接 generation 另建草稿。组件自身不从 Promise resolve、卡片缺席或状态查询推导保存成功；Native 宿主按原准确回执清理。只读卡仍显示原完整请求与身份，缺回调没有作答入口。[DOM 验证](test/questionnaire-dom.test.tsx)核完整原值、空白拒绝、翻页零提交和重复抑制；实际 Native 窗口与页面生命周期由 [Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-普通问题与页面草稿)维护。

`@kite-ai/ui` 是新 Client 的基础共享展示库，依赖 React 与 `@kite-ai/client`；不拥有执行、连接准入、存储或服务器实现。正式 Terminal 已消费[独立 TUI 入口](src/tui/README.md)，普通问题的原 schema 步骤与答案范围由该 owner 维护；完整客户端能力与发行资格仍按各客户端证据核对，权限保持其手册定义。

[PublicViewCard](src/index.tsx) 消费生成的 PublicView，展示摘要、content type/version、完整 JSON payload、附件引用和宿主显式提供的动作回调。未知内容与版本仍保留原始公开对象，缺少专用 renderer 不隐藏结果；没有回调时动作禁用。连接状态由宿主提供，组件不从没有更新推导执行终态。

[ActionInputForm](src/index.tsx) 只维护当前草稿，提交给宿主提供的回调。不允许额外字段的简单 object schema 支持 string、number、integer、boolean 与字符串 enum；嵌套、引用、复杂组合或未知约束明确使用原始 JSON。UI 不替代 Service 的完整 schema 校验和授权。命令 ID、目标 Store 和重试由宿主与 Client 契约决定，不由表单自动生成。

ActionInputForm、Questionnaire及方案审核的文本、数值、JSON和枚举字段使用公共Input／Textarea／SelectField，提交、翻页、取消与信息操作使用公共Button；单选与复选保留原生语义及明确确认。审批、上下文、完整消息读取、图表源码切换和子任务详情同样复用公共按钮，组件仍只调用原宿主回调，提交门禁、准确身份、失败草稿与结果未知处理保持。

验证：`bun run --cwd packages/ui typecheck`、`build`、`test`。测试核对纯输入投影、数值精度、复杂 schema 退化与未知内容保留；完整 Web/Desktop 产品入口、浏览器交互和原生制品验收仍由对应阶段核对。

P3 的 `InteractionCard` 直接消费生成的 Interaction：真实来源 Session、根回答 Session、祖先关系、Run/Execution、定义版本、输入摘要、策略版本、requiredRefs、准确原请求和决定版本分别保留。审批缺省发送 `grant:approve_once`；只有原 `request.grants` 实际包含 `same_command` 时才提供“本 Session 相同命令”独立选项，发送 `grant:same_command`。所选范围作用于真实来源 Session，展示根不改写批准 scope。deny 不携带 grant；question 按实际 `request.schema` 使用基础字段/内部 enum ID，复杂或未提供 schema 明确退化为原始 JSON。没有回答回调时只读；plan_review 展示已有实际记录，有限信息答复按下文契约处理，不提供虚构计划执行或完成状态。回答面板分别显示 saved/submitting/command accepted/unknown/failed，command accepted 不等于 Core 已接受 decision 或执行已成功。

表单同步阻止同一 render 中重复提交，失败保留草稿和请求。验证包括纯 React element 投影（不是浏览器 DOM/键盘验收）、schema 函数和配套薄客户端真实 HTTP 链路；正式 Web/Electron/TUI 入口和可访问性端到端资格尚未由这些测试建立。

便携 Context 切片提供 `ContextPanel`：显示准确 selection、范围、消息及两个独立分页游标、结果 source ID、原 Execution/revision/Store 与 automatic/explicit 来源。历史 Job 的 `suppressed/context_rewound` 明确表示被当前选择隔离，原执行效果仍保留；缺少原 Store 字段时显示出处 unavailable，不补当前 Store。Rewind 提交精确消息 ID/seq 或显式空边界，最终完整消息/Tool 配对边界由 Service 校验；Include 保存原结果来源，不重放执行或自行开始 Run。没有写入回调时没有操作入口；Rewind 在活动/未核实执行时禁用。Include 可在准确 active Run 上显示目标并封存原 Store/Session/selection/Run envelope；缺出处、revision 或准确 Run 时禁用，idle include 不带目标 Run。读取固定选择与上界的下一页是独立只读回调。

`ContextSubmissionNotice` 显示原 command 与 saved/submitting/queued/applied/unknown/failed 事实；保存来源不等于模型已读取或执行成功。queued 明确等待原 checkpoint，尚未纳入；applied 仍不证明模型正确使用。Context UI 同时包含纯投影与 [test/context-active-dom.test.tsx](test/context-active-dom.test.tsx) 的实际 JSdom 点击、目标准确性和缺目标禁用验证；不声称原生浏览器或正式客户端迁移完成。


有限 `plan_review` 答复只在请求提供 planId/version/digest/content 时开启，提供批准此计划、补充修改和拒绝三个显式决定；答案仅含 kind/decision 与可选 feedback，不接受 allowedModes 或 answer.mode。手动、Auto、Full 都等待用户明确答复，计划批准不切换权限模式、不授予后续工具执行权，也不证明执行或完成。旧格式请求只读显示完整原文，不转换为新批准。反馈最多 8192 个 JavaScript 字符串单位，原空格、Unicode 与换行保留；空 Enter 和未明确选择不会默认批准。 默认 Planning 工具在用户拒绝后保存简短拒绝结果并停止当前轮次；该行为来自工具的业务控制，不由面板把通用信息卡的 deny 解释为取消。

`PlanReviewDraft` 按原计划身份保存选择和意见。桌面待审与历史共用 [PlanReviewPanel](src/plan-review.tsx)，计划正文沿原会话消息展开，标题行的展开按钮保留键盘焦点。待审时，原输入框位置显示独立的审阅面板。跳过和实施组成标题旁的决定组，下方回复框承接发送按钮并复用 [PromptEditor](src/desktop/PromptEditor.tsx) 的中文输入、回车发送和草稿作用域。文字回复、实施和跳过共用问答的[提交锁](src/answer-form.tsx)。[Composer](src/desktop/Composer.tsx)同期隐藏普通输入和队列，恢复时保留队列开合。实施和文字回复可在[答复序列化](src/plan-review-answer.ts)中请求将原文同时保存为用户消息。服务保存回执和原执行接收仍沿原身份核对。完整原附件可在原消息展开核对。宿主生命周期、Main 读取证明和实窗验证归 [Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-计划入口与完整审核)。

桌面主输入启用计划回调后，Composer 使用普通斜杠菜单和发送入口识别 `/plan`，处理命令时沿原编辑器规则保留输入法、附件和引用。宿主提供当前标记、草稿范围及提交回执，Composer 在权限选择器旁显示可移除的「计划」。 [Desktop 计划入口](../../apps/desktop/docs/planning-and-settings.md#native-计划入口与完整审核)


`InteractionCard` 的 `onReadAttachment` 是可选宿主回调，只接受原公开 reference 的准确 Store、Session、scope 和元数据。大审批附件在完整读取、SHA-256 与严格 UTF-8 校验成功后展示全文；缺 reader、加载中或失败时保留原卡并禁用回答。取消读取、替换卡片、切换身份或卸载只释放视图等待，迟到正文不能成为另一卡的已读证明。组件仅在当前视图保存正文，重复键盘/点击同步抑制，不把正文存入控制器验证集合。无附件的原审批行为保持不变。

[test/attachments-dom.test.tsx](test/attachments-dom.test.tsx) 使用实际 ReactDOM/createRoot 和 JSDOM KeyboardEvent 验证 Enter 提交、重复抑制、缺 reader/错误正文、迟到身份响应；另以真实 Service/SQLite/ArtifactStore 的超过 17 MiB Auto 人工附件核对完整 DOM 正文再提交原审批。该测试建立便携组件的 DOM/键盘证据，不代表正式 Electron/TUI、真实浏览器布局或完整可访问性资格。


`SafeMessageMarkdown` 使用 react-markdown 与 GFM 渲染完整原正文的标题、段落、列表、代码、引用与表格。原 HTML 转义为文字；图片只显示 alt，不请求资源；相对文件与不安全 scheme 链接只显示文本。HTTP(S) 链接需用户主动打开并隔离 opener。组件只接受正文，不拥有网络、Token、编辑器或阅读缓存，正文宽度由宿主消息列决定。

[test/markdown.test.tsx](test/markdown.test.tsx) 验证上述安全边界、标准结构与完整长正文。Web 的 DOM 阅读测试另覆盖会话选择范围与位置恢复；这些不构成原生浏览器布局、选区或滚动资格。

`PermissionPanel` 只消费公开 mode/trust 事实，新模式仅提供请求批准（`accept_edits`）、自动审核（`auto`）、完全访问（`full`），与以后会话默认值分别确认；当前与默认模式继续显示原始事实；旧 raw `ask` 已从类型、输入和显示路径退役，不作兼容映射；信任前展示 actual readScopes 和原范围摘要，用户须明确核对。子会话或无 callback 时只读，未决/未知提交禁写；一份观察只提交一次，失败保留选项，不显示已应用。`PermissionSubmissionStatus` 将原 command 的已保存、提交中、已应用、未知和失败分别显示。新身份卸载旧面板，旧异步结果不能覆盖新卡；组件不持有凭据、服务器、文件或执行控制。

[test/isolated/permissions-dom.test.tsx](test/isolated/permissions-dom.test.tsx) 使用实际 ReactDOM/JSDOM，验证 Enter/空格键选择、重复键盘/点击抑制、模式/default、未确认 trust 禁用、原读取范围、子会话只读、失败草稿及迟到身份响应；正式 Electron/TUI 与真实浏览器布局仍未由本证据建立。

`ModelOutputMessage` 消费公开 `Message.outputBody`，默认明确显示有限预览，不把预览声称为完整输出。宿主可提供 `onRead({sessionId,executionId,signal})`；该 reader 必须先通过公共 Client 的完整 EOF、SHA、UTF-8 与正文验证，再返回 `ModelOutputSnapshot`。组件复核原 Store、Session、Run、Execution、完整性与正文长度；缺省只在当前视图保存已读全文。显式关闭、`suspended`、身份／预览更新或实际卸载会 abort 所属读取并清除全文，迟到结果不能显示。可选 `onClose` 只通知用户明确关闭全文，使宿主能够单独撤销复制展示资格，不把临时读取暂停的 `onContent(undefined)` 混同为关闭；原通知、读取取消和身份校验不变。宿主 KeepAlive 停用时仍 abort 原 lease，但可保留同一已核实身份的显示；可选 `readActive=false` 撤销新读取与正文通知，重新激活后用当前回调恢复，不从保留状态取得操作资格。临时 `readActive=false` 以 `aria-disabled` 和读取 handler 的 gate 暂停动作，保留按钮外观；缺 reader 时预览仍可读，全文按钮禁用；失败不展示半正文。原完整 Tool calls 需用户展开，不完整前缀不显示完整调用。原 reasoning 缺省不展示；只有明确诊断宿主设置 `showReasoning` 才提供展开入口，普通会话阅读不启用。

`onContent` 只通知当前准入视图已显示的完整正文，回到预览、停用或 `readActive=false` 时通知 `undefined`，供宿主准确复制；组件不拥有网络关闭或 Runtime 取消。[Model output DOM 测试](test/model-output.test.tsx) 验证超过 17 MiB 的完整尾部、显式读取、single flight、关闭/身份变化/隐藏的 abort 与 late 隔离、缺 reader、身份冲突和不完整前缀。它建立 React/JSDOM 证据，不代表真实浏览器、Electron 或 TUI 资格。

未完成、无origin且尚无工具调用的当前原Message，其有界历史摘要可以落后于同原Model的完整GET。组件仅对同Store／Session／Run／Execution、旧预览仍为正文前缀、UTF8字节不倒退且确有追加／完成的已核快照接受前进；已有complete、封存origin或已有calls继续精确匹配。未完成快照不得携工具调用，真正改写、缩短、身份、SHA、EOF、UTF8及传输错误仍拒绝；未完成提示依实际已读snapshot，不借旧摘要制造瞬时失败。Native Main再独立核同一边界，renderer不能供应前进许可。当前DOM21项275断言及Native9项123断言和两workspace类型通过，真实窗口修后过程归Desktop owner，见[正文前进决定](../../.agents/notes/implemented/bug-fix/2026-10-29-live-model-output-projection.md)。

普通 Native／Web 聊天启用共享 `autoRead`：在当前可读视图内自动沿原 reader 获取已保存完整正文，不显示“回复预览”“完整回复”标题、查看／收起按钮或原始工具调用详情。流式正文与尚未核实的预览原位保留，完整读取及 Store／Session／Run／Execution／字节验证通过后才交付全文复制资格；暂停、切换与晚回包仍受原门禁约束。“回复未完成”须由当前身份已核实的终态snapshot与不完整输出共同支持；planned／dispatching／running的流式前缀和读取中间状态不插入此提示，避免首段出现后再移除提示造成上下跳动。failed／cancelled／outcome_unknown及已终止但输出仍不完整的记录保留该提示。读取失败保留原文和错误说明；缺省不显示重试按钮，Native 沿用缺省。Web 显式启用 `autoReadRetry` 后才提供“重新读取”，仅沿原 reader 和原身份重新核验；暂停时仍受 `readActive`／`suspended` 门禁约束。不自动重复读取、更换身份或重新提交任务；无 reader 或不支持格式时保留必要不可用说明。专用 reader 不启用此选项时继续保留显式打开／关闭及原门禁，原 reasoning 仍只供明确诊断宿主查看。

当最后一次全文读取仍为running、随后取消／失败且正文未增加时，Native／Web以`modelOutputTerminalObserved`核准确Model或原所属Run的终态，向自动reader提供`terminalObserved`。这只是一次重新核验的提示，不授予正文、复制或未完成警告资格；Model不在有界View时可用已有准确Run事实，缺失或其他来源不推断终态。旧非终态读取的lease被撤销，迟到响应受原代次隔离；同一正文身份只完成一次终态刷新，失败不轮询，暂停中断的刷新可在恢复准入后继续。提示仍须由新读取并校验通过的终态snapshot产生。

2026-10-25，Linux x64／Bun1.4.3，`3dc3a941f`加审查修复工作树：上述生命周期缺口先由共享reader与实际WebPage的onRead路径回归复现，再核取消时正文／DOM身份不变、Model缺席时原Run终态接管、迟到隔离、暂停恢复、身份冲突与零重复GET。验证沿原[Model output DOM](test/model-output.test.tsx)及[Web页面](../../apps/web/test/page.test.tsx)，不代表真实浏览器绘制或安装版Electron资格。

宿主已经完成公共 Client 的 EOF／SHA／UTF-8 验证时，可直接提供 `verifiedSnapshot`，组件仍核同一 Store／Session／Run／Execution、complete、正文／reasoning字节数和toolCalls，再呈现原正文或已保存的未完成前缀。关闭后可本地重开，不重复下载；宿主替换 snapshot、暂停、身份替换和卸载均撤销旧读取。该 prop 不接受未验证 transport 数据，也不赋予组件网络或执行权。

Native 主会话启用 [ConversationTrace](src/desktop/ConversationTrace.tsx)，共享 Trace 的折叠根、标题和内容。宿主提供准确的轮次、流式正文、公开思考来源和工具事实。单个工具可在原工具行显示活动标题或完成短语，沿原控件读取目标和结果。只有排除项的已结束段从「工具执行」展开原步骤。单条思考有可读正文时可直接展开。单条与多步组内的思考行共用「思考中」和「已思考」，只有当前已确认的活动思考显示动态火花。多步思维链的标题控制步骤列表，各项详情独立保存开合状态。已打开的单步思考在新步骤加入后沿原 key 保留正文和阅读位置。[思考轮次回归](test/desktop-reasoning-turns.test.tsx)核对打开多步列表时首条思考保持收起，并核对手动打开单条思考后工具加入时的正文节点。工具标题复用 `ToolActivity` 的图标映射，思考行使用思考图标，含工具的摘要使用首个工具的图标。展开后的 `TraceLine` 共用行内缩进、图标宽度和图文间距。多步列表与各项展开详情分别绘制左侧竖线，详情竖线位于原折叠内容内，随原展开与收起过渡裁切。首次展开前不构造步骤内容。整条思维链与思考正文随会话滚动，单项工具沿各自输出组件处理溢出。[Native 工具回归](../../apps/desktop/test/isolated/native-live-tool-aggregation-dom.test.tsx)覆盖并行顺序、元数据延迟和回执接管。

[会话投影](src/desktop/conversation/use-conversation-projection.tsx)确认当前段已结束后，[工具摘要](src/desktop/tool-activity-labels.tsx)才在原组标题按首次出现顺序汇总已核实的动作。主会话的[行为规则](../../docs/handbook/clients/desktop/README.md)定义收录范围。工具身份和回执决定分类。文件读取、修改和创建各自按完整目标路径去重，写入已有文件与编辑合并计数，路径不完整时保留该类的普通动作短语。Shell 只计具备原 Job 结算证据的前台／后台执行，按 Job 身份去重，缺少 Job 身份时使用原步骤身份。命令文本和输出不参与分类或计数。已核实的非零退出计入执行次数，展开的原 Shell 行状态写「已执行 · 非零退出」及退出码，不改写原启动回执。MCP 仅原远端工具调用进入摘要。单项直接展开仍保留原具体工具、问题、命令和结果阅读。含工具且无可汇总动作的段使用「工具执行」，结束后的纯思考段以「已思考」提供阅读入口。[聚合回归](test/isolated/desktop-tool-aggregation.test.tsx)覆盖顺序、去重、类型排除、图像结果、Shell 受理与真实退出及原结果保留。

[Conversation](src/desktop/Conversation.tsx)按本段的宿主事实依次选择待回答／人工审批、最近开始且仍在执行的工具、当前「思考中」、交接期末条工具或结束摘要。两个可操作等待可以共存。已提交待确认、未派发、自动审核及已失去观察资格分别呈现。原等待／工具在可读边界出现后继续保有自己的状态。创建子 Agent、计划审阅及实际子 Agent 来信／结果沿原位置独立呈现，其他子 Agent 工具留在思维链内。思考行原位更新活动状态，模型／工具交接标记本身不生成步骤。原消息和阅读身份随回执接管。[思考轮次回归](test/desktop-reasoning-turns.test.tsx)覆盖等待优先级、消息归属、精确思考、跨段活动及详情收展。

Native 主会话最后一个普通轮次片段在进行中和结算后共用折叠控件及 `turn:<id>:complete` 阅读状态。每个活动轮次的过程默认展开。过程首次可显示时，`data-instant-open` 让内容直接达到完整高度。用户手动开合沿用过渡，开合状态延续到结算。折叠时延迟构造过程，各段思维链仍沿原阅读 key 开合。普通回复正文按原顺序显示在过程段之间，前后的过程段共用该轮的折叠状态。冷打开时，宿主可在已保存工具尚待首次核实期间禁用该轮的展开按钮，已显示的正文和展开过程继续可读。流式末段和同一消息的最终回复复用正文节点。没有可展开过程的普通轮次显示静态耗时。[Native 历史回归](../../apps/desktop/test/isolated/native-history-presentation-dom.test.tsx)核对冷打开、展开及缓存恢复。

独立的单条 `wait_agent_events` 和 `edit_file` 有详情时直接从原工具行打开。单条等待尚无详情时只显示状态。创建组拥有的等待沿原工具身份在组内打开结果。形成多步思维链后可通过过程摘要展开列表，按原步骤 key 恢复此前的工具详情选择。[思考轮次回归](test/desktop-reasoning-turns.test.tsx)核对单条等待的标题和结果，以及后续分组。单条思考、单条工具和组内步骤的详情共同使用折叠内容内的竖线样式，和思维链外层竖线一样按 `--ui-icon-size` 对准各自图标中心。Native 准备回复和流式回复状态与同层工具行共用 `--conversation-line-height`，文字与正文共用 `--conversation-text-size`。

[ModelConnection](src/desktop/ModelConnection.tsx) 使用普通工具标题组件，把空回复重试的状态和次数放在同一个元素内，并沿用 Wi-Fi 图标。失败详情可在原消息展开。空回复事实与位置来自 [Desktop 投影](../../apps/desktop/src/native-model-connections.ts)。

Desktop 的子任务行按准确 carrier 显示状态并原位更新。创建组标题按已观察状态显示成员，排队、工作、完成、失败、取消及结果未知各有标记。自动汇总的开场通知沿原报告来源保存阅读身份，展开后按准确 carrier 打开子会话。汇总接续、复制行和普通来信沿[桌面交互规则](../../docs/handbook/clients/desktop/README.md#子-agent-汇总与复制行)呈现。

主会话的「用时」标题下无分隔线。主、子会话共用归组时，已完成轮次的用时依附已定位的原输入或可见过程、回复。先到达的终态继续支持对应输出文件的读取，标题随原轮次呈现。[展示回归](test/isolated/desktop-conversation-presentation.test.tsx)

轮次摘要、思考与工具摘要、正文、压缩状态及停止提示共用 `--conversation-line-height` 和 `--conversation-block-gap`。该层的简短标题采用正文行高，默认段间距 11 CSS px；工具详情收展时外侧间距保持一致。外层 Trace 的首图标与正文同起点，图标槽使用 `--ui-icon-size`，多步详情的缩进由步骤列表维护。轮次、思维链、思考与工具行的折叠箭头使用相同的 6px 列间距，工具行的审批状态紧跟文字。

桌面 `SessionPage` 的[阅读状态缓存](src/desktop/reading-state.ts)只保存滚动与展开数据，最多32项、256KiB估算载荷、每项512个展开ID；保存时裁剪当前消息中已不存在的展开项。`Conversation`一次建立各轮运行工具和thinking集合，避免每轮重扫全部消息。缺省切换仍卸载原消息DOM和effect；Native 通过可选 `conversationCache` 启用下述有界停用树，不保活全部会话；[阅读缓存回归](test/desktop-reading-state.test.ts)核容量、淘汰和裁剪。恢复时，各级折叠用 `data-restored-expanded` 跳过自己的展开动画；后续手动开合清除本层恢复标记。[轮次回归](test/desktop-reasoning-turns.test.tsx)与[Native 往返回归](../../apps/desktop/test/isolated/native-history-presentation-dom.test.tsx)核恢复和手动选择。

[ConversationCache](src/desktop/ConversationCache.tsx)为最近8个非当前会话保留原 portal 容器、组件状态与 DOM，停用容器脱离可见文档，Activity 统一清理 effect。会话页在目标容器接入前记录缓存是否可复用。宿主通过 `waitForCachedHistory` 等待更新时，同一 scope 和 revision 内可暂留已提交的上一页，标题和内容区设为 inert，停用主会话与子会话读取，侧栏继续响应改选。宿主稍后确认历史未变时，同一次切换、同一缓存修订下可以直接显示原节点。CacheHost作为portal之前的React sibling先接入活动容器，恢复后代layout时容器已经连接文档，不用attached状态再次提交整棵可见树；原viewport与嵌套滚动在同次恢复中保留。DOM 与宿主登记的媒体估算合计总预算16MiB／20,000节点，单项8MiB／10,000节点，超过预算先淘汰最近最少使用项；活动超长正文不裁剪，离开后可释放。新 scope 清全部，revision 清非当前项，实际失效由宿主定义。[成本owner](src/desktop/conversation-cache-cost.ts)在后台任务中每片至多统计1024节点，结构／文字变化才失效；属性及已完整计量的等成本叶文字替换不重算。分片期间任何结构变化都重启，避免旧walker沿脱离的节点提前结束；准入前取走未投递的Mutation记录，并核同一revision。默认切换读取已确认成本。启用本地交互恢复的宿主可在流式变动使估算失效时按单项容量同步核实该树。计量至树末或首个超限节点，计入已登记资源后再准入。超预算时保留宿主自己的消息数据和阅读状态。媒体登记／移除即时更新成本，隐藏媒体释放不强制全部页面重扫。允许直接恢复的命中项在新数据未就绪时先显示原树，fieldset的 `aria-disabled` 和事件捕获隔离旧操作，保留原透明度与悬停命中，不用原生 `disabled` 或 `inert` 改变整树外观；`readActive` 与当前本地展开的 `interactive` 分开，显示不成为读取权限。恢复的展开和 Markdown 节点沿原组件保留；容器捕获嵌套区域的实际 scroll 位置并在重新接入的 layout 阶段恢复，丢弃已移除节点，不覆盖 Conversation 自有 viewport 的跟随／手动策略。计时在临时不可读时冻结已有文字。缓存资源通过 `useConversationResourceRetention` 登记给 Activity 外的 entry owner，停用时保留已核验资源，真正移除、淘汰或 scope 失效时释放；窗口隐藏统一释放媒体。资源仍计入原体积预算，不声称限制解码后的像素、完整 snapshot 或总 heap。重新接入的首个绘制周期暂时取消后代过渡，随后恢复正常交互动画；复制反馈停用时清计时器，恢复时按原到期时间继续，不能由迟到的剪贴板答复改写。纯 UI 不导入 Native／Runtime；[缓存 DOM 回归](test/isolated/desktop-conversation-cache.test.tsx)覆盖节点身份、原 textarea／表格状态、8项LRU、条数／体积／节点预算、未变提交与切换零同步扫描及100轮 effect 清理，[成本回归](test/isolated/conversation-cache-cost.test.ts)核真实失效、分片重启、资源计账与取消，[全文回归](test/model-output.test.tsx)核 Activity 停用后原全文 DOM、lease abort及late隔离。详见[取舍](../../.agents/notes/implemented/architecture/2026-10-19-native-conversation-dom-cache.md)。

`Sidebar` 在空间、空间标题和单条会话分别使用默认memo；标题仅接收实际展示字段和当前操作，行接收原SessionSummary、选中布尔值和导航回调。选中变化只更新旧、新两行，真实摘要、回调替换和授权撤销照常更新；排序、分页、展开和键盘导航仍由原空间owner管理。[侧栏渲染回归](test/isolated/desktop-sidebar-render.test.tsx)核实际render／字段读取次数和原节点、状态、键盘与最新／撤销回调。

`SessionPage` 的薄入口持有原 `useSessionTabs`；会话scope改变时，标签页原有状态重置只重跑该入口，页面内容组件保持同一挂载位置。浏览器关闭、child读取与最后标签页收栏仍走原生命周期，避免为性能改写标签页所有权。父阅读准备期间，带准确派发 ID 且宿主已确认可读取的子标签可以自行打开或恢复；其余标签沿各自的准备条件展示。 [分栏回归](test/isolated/desktop-session-page-render.test.tsx)

`Conversation` 将消息分组与 entry JSX 投影按原消息、Turn、renderer、展开状态和恢复标记复用。`SessionPage` 的缓存直接向其会话根组件交付恢复序号，用于恢复滚动和展开项。读取资格改变时，叶组件在同一轮渲染中从原 Context 取得最新门禁。已提交投影另保留当前实际挂载并展开的轮次过程ID，resume时补齐默认展开但未显式选择的活动轮次标记；只有缺失标记才重新投影，已标记页面反复返回仍命中原投影。`loading` 往返会刷新恢复标记，外层滚动、选择和 observer 生命周期仍独立执行。[投影回归](test/isolated/desktop-conversation-presentation.test.tsx)核40条原消息的 renderer 调用次数、真实消息／回调／Turn更新、普通及220条历史窗口中初始及后来新增的默认展开轮次在实际缓存往返后的原DOM与标记、重复恢复零重投影、手动开合和仅loading往返后的原阅读位置。

`Conversation` 可供主会话和当前子详情同时显示；Cmd／Ctrl+A 先按事件目标、焦点和已有选区选择唯一可见阅读区，避免两份 document 监听覆盖彼此，输入框和编辑器仍使用自身快捷键。[复制与选区回归](test/isolated/desktop-message-copy.test.tsx)覆盖两区同时显示、隐藏、输入和单区回退。宿主通过 `ConversationActivityContext` 提供当前读取资格，保留正文不会恢复复制或正文读取；子详情的已核事实和资格由 Native 管理。

`Conversation` 的消息区使用共享 [ScrollArea](src/desktop/components/ui/scroll-area.tsx)（shadcn／Radix），通过 viewportRef／viewportProps 保留原 region／ARIA、阅读位置、自动跟随与跳到最新。8px 轨道覆盖在右侧，不占标题栏宽度；正文预留同宽空间。同一个 ResizeObserver 观察 viewport 与 reading-column，正文内部读取、折叠动画或窗口变化引起高度更新时，在绘制前同步跟随，手动阅读时不改位置。真实多会话窗口曾保留13棵旧消息树，heap 引用链为 Document 动画 controller→RAF callback→旧 viewport，原因是 Radix 1.2.18 的 ScrollAreaThumb 滚动后立即卸载遗漏持续 RAF 清理。现在通过版本绑定的 [Bun 补丁](../../patches/@radix-ui%2Freact-scroll-area@1.2.18.patch)在该 effect 清理时取消轮询并清空引用，CJS／ESM 同步，其他消费者也获得同一清理修复，不修改全局 RAF。[滚动生命周期回归](test/isolated/desktop-conversation-scroll.test.tsx)在100轮中分别挂载真实 thumb、触发活动轮询、立即卸载，核零残留 RAF／ResizeObserver／keydown 监听，并核内部内容增高、跟随、手动位置与跳最新；测试按 isolated 约定单文件进程运行。实际窗口 DOM 与 heap 历史证据归 [Native owner](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)。

Desktop `MessageContent` 的固定 GFM＋公式 parser 复用[纯语法树缓存](src/desktop/markdown-parse-cache.ts)，最多32项、8MiB估算总量、单项2MiB，原文本 key 与树数据均计入。每次管线取得独立克隆，后续转换不能污染缓存；只保存语法数据，不持有 React、processor、文件回调或操作范围。超预算正文仍完整解析与显示，HTML、图片与链接安全门禁不变。[语法缓存回归](test/desktop-markdown-cache.test.tsx)核淘汰、污染隔离、安全GFM和超预算全文；真实窗口响应测量归[Native owner](../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)。

纯子路径 `@kite-ai/ui/desktop/markdown` 公开 `parseDesktopMarkdown` 固定语法计算，compiled desktop build同时生成 `markdown-parser.js`，Worker不经UI组件barrel。`PreparedDesktopMarkdown` 是展示数据；`MessageContent.preparedMarkdown` 只在其原文与当前text准确相等时克隆该树，后续仍经过原react-markdown的HTML／图片／链接安全处理，错配回原parser；不接受树数据作为任何业务权限。`ModelOutputMessage.renderText` 的第二个可选参数只交当前复核通过的snapshot，既有单参数回调保持兼容。Native拥有Worker静态资产、纯实体decoder解析、调度、取消与活动树生命周期，UI compiled入口不内置Vite专用Worker路径；[prepared回归](test/desktop-markdown-cache.test.tsx)核准确原文、管线隔离、安全结构和超全局预算全文。

正文身份的序列化按原八项输入 memo：Store、restored-origin 资格、Session、Run、Message、originMessage、outputBody 与 content。相同身份的普通 render 不重复序列化完整正文，任一原字段变化仍触发原 identity 清理；callbacks 更新、suspension、abort、完整 snapshot 门禁和复制撤销不变。原完整 Model output DOM 文件6pass／40断言通过，源码 token 核对仅新增 memo wrapper 与 import；当前完整 Native 历史窗口资格仍归 Desktop owner 和[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通制品图标依赖收束)。

只有独立核实原 Model Store 的宿主 reader 才能提供 `canReadRestoredOrigin`，允许当前连接 Store 与封存出处不同；Native 先核 Main 已观察 Message 的原 Execution／Session／Run／originStoreId，再验证完整正文。组件仍核 snapshot 的当前 Store 与原来源身份；资格变化使旧正文失效，不授予网络或执行权限。缺省保持原限制，Web 未提供此资格。上述 DOM 核已获资格的原正文显示与关闭后 `onContent(undefined)`；实际安装／恢复范围由[Native owner](../../apps/desktop/docs/planning-and-settings.md#恢复后封存-model-正文)负责。

[test/interaction-grants-dom.test.tsx](test/interaction-grants-dom.test.tsx) 使用真实 ReactDOM/JSDOM 验证一次默认值、显式同命令按钮/键盘、原 child/卡片版本保留、未知原回答意图禁用、只读以及 plan/question 不提供该授权。组件只提交原答案字段，不保存本地授权缓存、不将 accepted 回执当成派发成功；持久授权与 clear 最终核对由 Service/Core 负责。DOM 证据不等于正式 Electron/TUI 或原生浏览器资格。

`ModelInputs` 已从 Web 调用者抽到 [共享输入检查器](src/model-input.tsx)，公开 `ModelInputPort` 仅包含原 Store/capability 身份、有限目录页与准确原 Execution 读取。`initialExecutionId` 从 Runtime logs 定位原记录时只打开敏感内容确认页，不自动读取正文。调用者或 scope 改变即使不重新挂载组件，也清除已读正文并 abort 本视图读取，迟到结果不重绑新身份；原数据确认和 actual metadata 行为保留。Web 实际 DOM 组合为 8 项、73 条断言，公共 Client 输入/输出 verifier 组合为 11 项、99 条断言；Native 输入/输出共用 main 单正文 lease。上述证据没有授予 UI 运行或网络关闭权限。

`PermissionGrantsPanel` 只显示公开授权目录的实际 Session、原 Store、epoch、definition/kind、Interaction 决策版本、原 Execution 与输入/命令摘要，不展示原命令正文、不缓存执行许可。清除前必须明确核对观察到的 Session/epoch，callback 固定原 observation；未知/在途意图禁止另一次写入，但其他会话仍可只读查询。无 callback 或无法核实目录时只读，子会话目录不从根会话模式推造。并发 epoch 变化由真实 Core CAS 拒绝，不静默重试。[授权目录 DOM 测试](test/permission-grants-dom.test.tsx) 使用实际 ReactDOM/JSDOM 键盘验证一次提交、重复抑制、只读与旧结果不覆盖替换身份；桌面端不挂载该共享组件。

独立 [终端消费者](src/tui/README.md) 从 `@kite-ai/ui/tui` 导出 Ink 组件与固定原身份的 port/controller，终端正文与 DOM 分开渲染。当前正式 Terminal 已消费此入口，提供会话选择、原 active Run 输入、原卡回答、精确取消及 MCP 目录/启停、来源决定、连接/强制重连、条目增删与HTTP认证的独立原申请；完整主屏、全部手册面板与跨平台资格仍按实际证据核对。

恢复后 Context 的明确 Include 同样由[终端 owner](src/tui/README.md)维护：当前 snapshot/view 准入与原结果出处分别核对，新申请保准确 selection/revision/活动目标，idle 保存来源后仍须用户明确新任务；实际 Ink/HTTP 恢复证据不替代 installed 终端或整体退出资格。

共享 `ModelOutputMessage` 的 Fork 正文读取使用公开 sealed `Message.originMessage` 原 Session/Run，复核准确 Store/Execution；foreign Store 不发正文 GET，未来 `contentFormat` 或 `outputBody.readAvailability:unsupported` 保留预览并禁用完整读取。该新增作用域路径由共享 DOM 5 项、31 个断言以及实际 HTTP Fork 17 MiB 1 项、38 个断言验证，不据此声明全量 Fork/平台产品已收束。独立 TUI 同样保留原 Session/Run/Execution 来源；恢复到新 Store 后由宿主公共 Core reader证明原出处，controller核当前准入 Store及完整消息摘要，不把 Fork的新身份冒充原输出。实际 Ctrl+O 完整读取与已加载导出范围由[TUI owner](src/tui/README.md)维护。

通用 TUI `Ctrl+B` 使用宿主完整分页的 pending 目录选择独立卡，打开时冻结原 Store/来源 Session/展示 Session/cardId/revision，刷新变更不把原行指向后来卡。每卡分别保留答案草稿与明确 grant 选择，revision 变化清旧草稿；已完整读取的附件按相同身份保留，提交另核公共完整 review reference 的原 identity，不能借用另一张卡或旧正文。Session 切换与未知答复仍走原 controller 查询，不重发。选择器不提供父批准替代 child/Job 许可。

TUI 的附件快捷键和 Controller reader 都要求当前原卡存在实际附件信封；无附件的普通问题收到 Ctrl+A 时保留步骤与草稿，不调用宿主附件接口。有附件的问题仍须完成原范围正文核实后才能答复，具体接线与验证见 [TUI owner](src/tui/README.md)。

普通问卷的自定义输入在首行向上／末行向下时可继续选择其他选项，文本内部仍按视觉行编辑；返回时保留原草稿，方向键与 Tab 都不提交答案。纯输入题保持原光标行为，具体实现及键盘回归同见 TUI owner。

TUI Markdown 根布局约束实际正文列宽，普通及流式回复的长段落在列内换行，续行保持左缩进；原正文、完整读取与导出保持原值。布局与实际终端验证见 [TUI owner](src/tui/README.md)。

普通 TUI 的 Thinking 只使用指示器自身留位，与回复正文同列；消息容器不再重复为 Thought 添加回复缩进，活动、结束及工具步骤的布局归上述 TUI owner。

[真实四卡 PTY](test/isolated/tui/pending-cards.test.ts) 在 owned Core/Service SQLite、80×24 中同时保持两个 sibling Ask Tool、root question 和独立 `required-verifier` ordinary Job，按 root-first/job-first 顺序分别批准。真实 parent/child intersection 70KB policy 的完整 artifact 由公共 SDK reader 核 hash/原 scope，缓存切换不重复读取；首 POST 与首原 GET 回应物理丢失后只查原 answer Command，实际两 child 效果与 Job 各一次。该 configured ordinary Job 的通用审批能力保留；Skill Workflow 执行及其专用夹具已移除。revision 清理和迟到选择由 Ink 反例核对，不代表同四卡窗口内实际改变后端 policy 的资格。


开发 TUI 的 `/rewind` 现在通过有限 `TuiFileRecoveryPort` 读取实际 Files 恢复点、预览与原两 leg，支持仅会话/仅代码/两者；它不持 profile、文件或热 POST permit。普通审批、已确认 Code 后的明确 Fork 继续、unknown 原 GET 与关闭/切会话的迟到隔离见 [TUI owner](src/tui/README.md)。实际编译 PTY、强杀与丢回执证据归 [CLI host owner](../../apps/cli/README.md#files-三范围恢复-caller)，不据此宣称正式旧入口、Native 或所有平台已完成切换。


[MCP Source Review](src/mcp-source-review.tsx)只接受准确来源批准或既有opaque Ref binding的问题：闭合原schema/choices/read-set与安全身份，提交准确decision。普通来源与凭据继续显示原请求；Agent Plugins 管理的来源仅展示名称和简短决定，当前问题的 Workspace 根、包身份、启用代次及来源摘要验证完成前禁用按钮，不显示底层 JSON。非法或未来Source request保只读，不退化为任意JSON答复；同定义产生的普通approval仍保独立Approve once，不能因definitionId被误当Source question。[实际DOM测试](test/mcp-source-review.test.tsx)核Source答复和普通审批分离；正式Native窗口与Main再次核原答案的证据归[Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-mcp-完整设置)。

来源确认保留原卡片，接受宿主的暂时禁用状态。答复成功后，同一 ID 和 revision 的按钮保持禁用，直到宿主显示新的结果。会话状态过期与答复结果不明仍通过原卡片给出各自的提示。[状态回归](test/mcp-source-review.test.tsx)


[completeRunReplies](src/run-reply-copy.ts)是两个正式宿主共用的纯回复资格与正文投影；宿主交准确原 Run、完整已读 Message 和当前 verified full-content callback。它以准确 completed／inactive 及完整最终回复核资格；Web 使用 `copyScope=run` 按严格 Decimal64 顺序合并同 Session／同 Run 的未封存助手正文，以空行连接。Native 显式 `copyScope=final` 保桌面手册只复制完整最终回复、不含同轮工具前说明的合同。两者均不加入 Tool 参数、结果、reasoning、其他 Run 或子消息；各自复制范围内非零 body-backed 段均须由宿主当前 reader 提供完整正文，缺失／不完整／未来格式不拿预览补齐。该 leaf 没有 I/O、cache、剪贴板或新 authority；[纯契约](test/run-reply-copy.test.ts)与两个宿主的实际消费分别证明选择和读取边界。

桌面 [ToolActivity](src/desktop/ToolActivity.tsx)消费宿主已核实的 `decisionRefresh/not_executed`，在各工具行区分正常未派发的重新评估与真实执行失败，完整异常原因仅在该项展开后显示，聚合标题不附状态计数；该状态不由原正文或通用错误字符串推断。[桌面契约](test/desktop-page.test.tsx)与 [Native 实际 Main→transcript→组件](../../apps/desktop/test/isolated/native-tool-messages-dom.test.tsx)验证混合状态，缺少派发证据不隐藏失败。

共享 [completeRunReplies](src/run-reply-copy.ts)仅对准确 completed 且非 active 的 Run 建立最终回复资格，排除带原压缩身份的 assistant 消息；Native 最终复制与 Web 整轮复制均不包含压缩摘要。完整模型消息仍可能是候选或维护输出，不能先于真实 Run 完成显示为最终结果。回归见[最终回复复制](test/run-reply-copy.test.ts)与[Native 实际链路](../../apps/desktop/test/isolated/native-transcript-dom.test.tsx)。

桌面 [Conversation](src/desktop/Conversation.tsx) 的压缩状态复用工具行的 `TraceLine`、`TraceIcon` 和 `TraceTitle`。段落压缩图标和工具图标共用尺寸与左边线。「正在压缩上下文」转为「已压缩上下文」时沿用同一行和图标。等待受理及摘要期间，压缩文字使用共享 Shimmer 并遵循减少动态效果。独立压缩行与上一条回复的复制等操作之间保留 8px 间距，按钮悬停出现时不覆盖结果。成功与失败沿用同一行。自动优化结果由宿主标记 `contextOptimized`，沿用压缩行的布局及估算口径，用各语言的优化标题区分操作。已发布的前后 token 估算在同一个 `TraceTitle` 中静态显示。状态、数值、单位和压缩前用量继承相同会话字号，压缩后的数值用字重强调。可访问文案和悬停提示沿用原统计的完整数值。失败状态由 `TraceTitle` 用错误色显示具体原因。段落压缩图标继续继承普通状态行颜色和对齐。独立压缩行接在回复后时，统一用压缩行的上下内边距提供等量留白，省去前一轮和最终回复额外的尾部留白。[桌面浏览器回归](../../apps/desktop/test/prompt-send-browser-runner.fixture.ts)核对短、长会话中连续压缩记录两侧的实际间距。

宿主可以为临时压缩行与对应持久消息提供相同 `presentationKey`，使原 MessageGroup 在状态接管时保留 DOM。它仅是渲染身份，真实消息、来源、正文读取和复制仍使用 `id`；每次压缩须独立标识，跨 Store／Session／Run 不复用。实际热进度与持久事实合并和回归归 [Native owner](../../apps/desktop/docs/conversation.md#原轮次阅读聚合与问答回执)。

## 选中与重连的后端状态核实

[TuiController](src/tui/controller.ts) 的明确 `select` 默认先等待宿主可选 `reconcileSession` port，再读历史。普通刷新由 `refresh` 读取[事件影响的部分](src/tui/observation.ts)，等待在途激活并合并同范围的后续事件。执行状态与操作准入分别更新，只有当前执行与准入读数均新鲜时才恢复写操作。切换会话或断线会撤销旧读取资格，迟到结果不能接管当前会话。失败时保留可读历史并后台重读，写入与 capability 核验归 [CLI Host](../../apps/cli/README.md)。[选择器](test/tui/session-chooser.test.tsx)和[观察回归](test/tui/observation.test.tsx)覆盖激活、断线、迟到结果及读写顺序。桌面持久终态优先于 `executionUnconfirmed` 回退，后端恢复归[Core owner](../agent/src/storage/sqlite/run-resume.README.md#会话恢复时的状态核实)。

TUI `/skills` 仅查看普通 Skill 知识目录；不再提供 Workflow 资格、激活按钮或动态 Skill 执行命令。刷新、详情和读取取消保留，MCP prompt 命令继续由独立目录提供。实现与键盘回归见 [Skills panel](src/tui/skills-panel.tsx) 和 [目录测试](test/tui/skills.test.tsx)。

Native宿主可给`useSessionTabs`提供只读保留页恢复回调：恢复期间不分配新Tab，读取失败或超过 3 秒时在后台自动重试，间隔从 500 毫秒逐次加倍，最长 30 秒。恢复成功、切换作用域或卸载后停止原重试；A-B-A旧回复也不覆盖新状态。没有标签时显示“正在核对保留页面…”，已有标签因新的恢复key再次核实时继续原读取和分配门禁，但不向现有标签内容前插入正常流提示，避免推移已保留浏览器的工具栏与视口。恢复失败时保留原布局，不显示未核实提示和重查按钮。[真实组件回归](test/isolated/desktop-session-tabs.test.tsx)通过held恢复请求核读取次数、pending门禁、原Tab／toolbar／viewport节点及布局子节点保持，并保留新reading scope的首次等待和真实失败断言；该DOM证据不代证Native像素。恢复不导航或取消Job，关闭旧UI只通知宿主隐藏/关闭，由Main租约决定保留。当前入口归[SessionTabs](src/desktop/SessionTabs.tsx)，跨层mock与实机资格归[Native候选](../../apps/desktop/docs/browser.md#普通页面控制租约候选2026-10-27未发布)。

保留的[SessionPage](src/desktop/SessionPage.tsx)切换tabs scope时，在layout阶段取消旧右栏的待执行布局，按目标已确认的右栏意图直接布局；loading／browserPending／restore未决时不把空tabs当作用户关闭。左侧导航独立管理宽度过渡。自动reveal与已有页请求在layout阶段采用；reveal去重只限当前scope的一次激活，返回原scope可重新接纳，而用户显式收起的记忆仍保留。任务编辑器退休不再另排一次无目标的collapse，由当前右栏意图统一决定。上述[回归](test/isolated/desktop-session-page-render.test.tsx)通过受控RAF和真实Group／Panel核提交前收栏、旧动作取消、未决原页恢复、目标详情、显式关闭和独立导航动画；原生连续画面与灰带限制仍归Desktop owner。

Native 新对话准备页在 SessionPage 入口关闭摘要、右侧详情和标签恢复。隐藏期间保留既有会话的标签状态，以便返回原会话时恢复。首发接管后使用新会话自己的摘要收展选择，初始保持关闭。

标题栏重开保留的浏览器标签、请求已有网页、首次空白标签、子会话及普通详情均直接切换到目标宽度。手动收起浏览器标签时，在待执行的布局提交中同步更新右栏宽度和网页可见性。实际折叠状态读取 Panel handle。重新打开时取消尚未执行的收起，沿用当前宽度。[回归](test/isolated/desktop-session-page-render.test.tsx)覆盖收起提交前后的重开、已有页请求、普通详情、旧回调取消及原页节点与输入保持。实际Page／文档是否可暖恢复仍由Desktop Main核实，UI标签存在不授显示或Agent能力；真实Electron连续画面及限制归[Desktop owner](../../apps/desktop/docs/browser.md#固定-renderer-布局收敛2026-11-02)。

[应用与站点审批](src/desktop/Approval.tsx)默认一次，菜单仅呈现原卡可用的任务与会话范围。站点不提供通用所有网站选项。统一审批展示由冻结 `options/optionId` 驱动；`Approval` 保留仅此次主按钮与范围菜单，菜单原文换行显示完整资源和限制。共享普通卡和 TUI 复用 Client 只读选项投影，不按工具名产生后续范围。TUI 默认选择原 once，选中的长说明完整换行；授权目录组件可查看原范围、真实 bindings 与审批出处；普通 Native 权限菜单不再提供该目录入口。历史工具状态使用后端保存的 `optionKind/presentation` 显示批准范围，不从 opaque optionId 推断。

输入框底栏左侧为附件和权限入口（图标与名称，不带展开箭头），其中 accept_edits 显示“工作区内修改”。菜单说明该模式与 Auto 直接读写普通工作区文件，普通外部目标分别由用户批准和模型审核。TUI 权限面板沿[同一产品规则](../../docs/handbook/features/tools-and-approvals.md#权限模式)说明范围。右侧同一行排列上下文圆环、模型选择器及发送／停止按钮；同会话刷新只撤销操作资格，权限、模型与附件弹层保留打开状态和原节点；切换会话或输入区被交互接管时关闭。权限Full确认仍绑定准确原范围，过期确认不能继续。权限点击与确认门禁保持。桌面公共按钮、表单、下拉选项、开关、滑块和Tab，以及模型／权限入口、问答选项和定时任务星期选择不再按禁用状态降低透明度或显示禁用光标；权限提交期间输入节点、草稿与工具栏透明度保持。选择器继续使用原按钮及当前焦点，事件门禁阻止重复操作。 [隔离浏览器验证](../../apps/desktop/test/session-shell-browser-runner.fixture.ts)的 `--permission-stability` 覆盖深浅主题和500／1440px窗口，挂起真实Native组件的权限提交后逐帧核对输入节点、草稿、可见性、文字颜色与透明度，释放后核恢复。2026-11-09 Windows／Chrome156在公共禁用样式清理后，深浅主题表单、开关及500／1440px权限等待共10组通过；权限过程72帧同时核输入和整排按钮透明度，Native定向等待／未知恢复2项及UI权限23项通过；桥接回执为隔离替身，不代证真实Service权限写入。`SessionPage` 在新对话准备时通过 `Composer.hideContextWhenUnavailable` 隐藏没有 `contextUsage` 的圆环与浮层；实际用量（包括0）出现后恢复，已有会话的加载和未知状态保持。会话正文与工具消息沿 `--conversation-text-size: 14px` 统一字号。`Composer.inputPlaceholder` 独立提供占位提示，未提供时沿 `inputLabel`；Native 会话使用“输入新的想法”。本机原始证据已缺失。

提示词文字区域左右内边距为16px、上方为8px，底部工具栏沿原内边距排列。

上下文总量按1024换算为大写K／M显示，例如262144 tokens显示为256K；上下文估算数量也采用相同换算，比例计算和无障碍描述保留原始token数。

### 文件差异的按需与有界显示

会话中的写入与编辑通过 [ToolActivity](src/desktop/ToolActivity.tsx) 显示一行操作状态和目标路径。文件按钮通过宿主已获准的回调打开当前文件。已确认编辑的差异保留在变更视图中，文件回执继续记录原执行结果。

[FileDiff](src/desktop/FileChanges.tsx) 支持双栏和统一视图，使用真实行号、轻量语法色和增删底色。宿主可按既有变更阅读入口展示差异。

解析最多64 KiB／400行，每行最多2048个UTF-16单元，裁剪保持代理对。轻量词法着色每行最多48个着色token、整份最多1024个着色token，另有每行纯文本回退；双栏复用模型且最多生成2048个着色span；长行或预算用尽时回退纯文本，不加载异步语言包。切换布局和折叠沿用同一份正文，一个 ScrollArea 同时滚动两侧，保留 Home／End 交接。工作区 Git 预览根据原区块头计算行号，展示时省略文件头和区块头，后续区块以分隔线标识。双栏长行在各侧换行，并保持同一行对齐。工作区双栏直接显示宿主提供的两个版本名称，左栏可用悬停标题补充基准来源。主列表以 `header={false}` 复用文件行，隐藏差异工具栏，折叠行在原处切换展开和收起，只展开预览中保留的内容。虚拟列表可用 `initialFolds` 和 `onFoldsChange` 保存同一文件版本、布局下的展开位置。单次操作仍显示原操作前后的标题。工作区统一视图从差异正文开始，使用单列行号，删除行取旧行号，新增和未变更行取当前行号。`layout/onLayoutChange`可由宿主管理，文件切换清除旧折叠，宿主可保留当前视图布局选择。[独立样式](src/desktop/file-diff.css)由style.css导入，正式UI构建同时复制该文件。

原 SessionPage 中的宿主变更工作区允许右栏扩至 85%。窗口尚无手动设置时，「变更」自动分配的宽度最多为 960px，开关面板和窗口尺寸变化按当前可用空间重新核对。切换、关闭或覆盖使尚未执行的尺寸操作重新按当前最上层面板判定。所用尺寸约束属于共享右栏，同宿主中的浏览器和子页沿用该范围。没有宿主变更内容的普通浏览器右栏使用 320px 至 640px 的约束。[布局回归](test/isolated/desktop-changes-layout.test.tsx)、[解析回归](test/desktop-file-diff-model.test.ts)和[差异滚动回归](test/isolated/desktop-file-diff-scroll.test.tsx)分别负责宿主布局、有限模型与阅读交接。历史来源、Git状态、取消及实际窗口资格归[Desktop owner](../../apps/desktop/docs/conversation.md#原文件变更面板与编辑器)。

## 执行轨迹展示

[业务树过滤](src/desktop/trajectory/tree.ts)把已核实且无 Run 的第一方文件收集 `builtin.files/collect-outputs` 和 `builtin.files/collect` 的例行状态归入辅助事件。执行过程和概览共用这项默认筛选，失败、取消和结果未知仍可见。「显示全部事件」沿用原记录和关联，交付文件沿原流程呈现。

[分型指标与计时](src/desktop/trajectory/DetailMetrics.tsx)只取准确所选Model事件的显式usage和实际模型名，0值保留，合计不补算；请求指标与选项只属于独立圆点详情的概述／选项／用量／计时，普通思考仅正文及准确历史尝试选择。思考采用轻背景、强调线和14px前景文字，阅读宽度约76ch，长思考局部展开，不恢复输出跳转或来源编号。计时核原member与所选sequence截止，不把重连退避的逻辑总span当单次请求，缺界／倒序／跨来源保未知，不制造TTFT、生成时长或吞吐量。通用Tool／Job显示自己的执行记录区间；Run只列直接范围逻辑摘要，不借子执行时长。

[结果呈现](src/desktop/trajectory/TrajectoryResult.tsx)按有限typed种类列核心字段与公开正文，次要操作／版本／回执标志折叠。Shell突出目标状态／退出码，观察成功不代替命令成功；Task分受理／工作／交付，选择旧观察时概述也按当前截止过滤原事件。压缩容量主信息明示本地估算，未采用不造效果。异常／未知的独有公开诊断主区域可读，仅与同一typed正文逐字相同才去重；明确空正文不借其他fallback，MCP的null／false／0保留，Browser元素目录不吞掉附带公开文本。文件、Web、计划、工作树、技能、问答及正式媒体保持原准确材料边界，不重取当前文件或网页。

[附件视图](src/desktop/trajectory/TrajectoryAttachments.tsx)只将获准的原ModelMessage.images四格式闭合base64内容转为data:图片；描述性消息附件只列name／mediaType／size，精确Decimal64大小含0，保顺序和重复，不从URI／路径或当前文件反推图片。畸形列表、非法格式与浏览器解码失败有独立说明，换准确图片不保旧失败。仅附件消息无空正文Accordion，正常原文／用户JSON／空白保留。系统／输入预览均使用该组件，日志结构不依赖加载后图片结果。

[操作内容](src/desktop/trajectory/TrajectoryOperationContent.tsx)只从准确子Agent的prompt／taskName／preset展示委派信息，参数JSON继续完整保留；压缩context的selection只读原消息boundarySeq／tailFromSeq／ranges，明确为消息序号而非事件游标。压缩metadata实测基线与估算分量按需可读，不混摘要请求usage。[交互内容](src/desktop/trajectory/TrajectoryInteraction.tsx)只消费闭合公开问题／选项与原答案，按原id匹配，不用邻近工具参数或当前schema补题目；取消只取原事实，不能由null答复推断。

[输出存在性规则](src/desktop/trajectory/output-presence.ts)仅消费同一 verified 原 Store／Session／Execution、准确事件与引用版本的第一方 `outputPresence`，不按已加载正文增删行。成功且完整的工具调用独占输出精简其虚拟输出与 canonical assistant Message，原 byId／target 仍保留；生成中准确无正文的前缀由思考承载进度，有正文、完整空输出、失败／取消／未知及旧缺字段分别保留。纯空白正文不删。重连前有正文或未知输出继续显示“历史输出”并提供原尝试选择，思考正文页直接呈现公开思考，不放“查看该次公开输出”跳转按钮或材料来源编号；回复与历史输出仍从对应行进入。被精简的 Message 同步退出回复统计、过滤匹配与消息时间轴，原逻辑 Agent 处理仍计一次。

日志行身份与结构只由事实／展示设置决定，材料读取仅更新固定38px行内文案；原读取取消和迟到拒绝不变。[事实阅读锚点](src/desktop/trajectory/fact-anchor.ts)只在同源向前新事实、展示控制未变时以原行ID及行内偏移恢复位置；原行被 canonical 消息接管时可回其思考代表。主动seek、返回最新、搜索与折叠不被自动纠正。输出状态与DOM回归见[存在性反例](test/trajectory-output-presence.test.ts)及[原树过程](test/isolated/desktop-trajectory-tree.test.tsx)，生产编译连续过程归Desktop owner。

主干按[Turn 展示](src/desktop/trajectory/loops.ts)表达：有确切 Run 归属的首条已保存用户提问开启 Turn，沿原 Run ID 归组并保留折叠状态。展示时把标题放在提问前，折叠用原消息公开摘要。缺少提问的 Run 保留为执行轮次，内部模型调用继续使用原编号。Run 下普通阶段平铺，主Model包装presentationHidden但仍保byId与准确材料，presentationRepresentativeId映射思考；originalParentId保平铺前逻辑父级，原tree与operation.members保完整原关系，仅child carrier与child Run显示层级。自动重连不加loop或主行；Run.loopPhase只取原Run生命周期，requestPhase另核原请求和Tool回执，后台Job不拖住已经返回的launch。归并到旧Shell行的后续read仍按其原父模型归属对应原模型请求。底层model／Tool／Job和生命周期不合并，系统／本次请求上下文／思考／输出行只是准确材料切片，不计逻辑调用或时间轴标记；独立消息事实优先去重，旧缺消息身份时不推断当前用户或补造消息事件。

[实机分类与顺序](src/desktop/trajectory/loops.ts)使用原写事务封存的Model `display.operation=review` 识别无独立Command事实的自动审批检查，仍须准确Tool／Job父、原Store／Session及verified身份；旧缺证明不猜。准确canonical回复的阶段呈现锚最多提前到该回复首观察，确保系统准备／思考先于回复，原材料版本与真实Tool／child顺序不变。子Agent有同一原Job可用终态结果时，默认预览省较早或同事件附带的进度检查点；显式历史观察仍保原材料。新记录提示位于固定高度顶部工具栏，不增列表前布局块；未显式返回最新不刷新游标。

[业务树过滤](src/desktop/trajectory/tree.ts)为准确无Run的审批检查Model派生`approvalCheck`：要求已验证同Store／Session的`authorization.check`原Command与准确commandId、已验证原父Tool／Job，缺证明不猜。Workbench将其归approval并保留一条“自动审批检查”，不生成Agent虚拟阶段；原检查请求／规则／结果仍按原ref读取。成功检查与后续人工确认仅在同Store／Session的原父Tool／Job、准确Interaction目标和请求顺序均已核实且对应关系唯一时归为「审批流程」。合并行保留原始事件和材料，显示人工确认阶段；打开某次观测时只读取当时的准确材料。其他审批继续单独显示。默认仅省略双方completed／succeeded、同Store／Session／Run、准确父链、第一方封存display与已知definition/version共同核实的`git.worktree→shell.command`、`browser.open→browser.session`、`browser.execute→browser.code_session`支撑Job；异常、运行中、child或缺证明一律保留，all_events与原byId／member不裁剪。重连不跨业务category归并。边界由[降噪纯回归](test/trajectory-auxiliary-presentation.test.ts)覆盖默认／全量、异常、缺证明、旧材料与同文独立消息。没有任一准确材料的system／input／reply不造空壳，thinking始终作为原Model选择代表；任一旧attempt有材料时仍留原入口。

阶段详情沿[纯Tab与材料规则](src/desktop/trajectory/workbench-details.ts)：系统准备为system_prompt／tools，只归类原请求的system角色，移除developer兼容判断和专用标签，输入与回复为content，思考仅为thinking（旧request_info归一化到thinking），真实Tool为overview／parameters／result，轮次为overview／preview；所有节点均移除raw入口，内部Model包装不显示为独立阶段。不合法旧Tab回该阶段首项；tools只看当次public request.tools的id／description／完整inputSchema，不以内部assembly目录替代。request_info保持同attempt的准确输入／输出截止，不重铺其他阶段正文；参数和结果权限不因此扩大。系统提示词单Accordion调整经原树DOM32项1270断言及材料／详情24项384断言通过；新构建完整Electron候选中唯一条目标题为“系统提示词”，收起与重开恢复原文、切换工具Tab保原4项目录，连续89帧日志几何保持，Tab client／scroll均38px；本机证据原记录，多system正文保序由原DOM夹具覆盖。工具目录使用本地名称／说明搜索与紧凑行，520px目录容器以上同行、较窄时双行；左侧chevron／工具图标、等宽名称与次要摘要分层，展开才挂载完整说明和Schema JSON。搜索不增加Evidence读取且保留同材料已展开状态；换原event／ref／contentVersion仍重置。各类型详情不再显示来源sequence／sourceIds、来源组及来源计数，也不再重复展示Tab正文上方的caption标题；原模型输入与事件完整保留，完整版本保父材料section的title及原材料键；系统指令合为一个默认展开的无边框Radix Accordion，原system消息正文和图片按原顺序保留，不再生成编号折叠项；请求用户上下文和消息正文仍以multiple独立开合、首条默认开，其余关闭，按event／ref／version的父key切换重建且开合不新增Evidence读取。思考、工具目录、工具参数／结果、审批和压缩继续沿各类型结构，不机械再套一层；输入阶段以“本次请求上下文”标明历史范围，不再重复冗长免责声明。审批检查预览只列检查内容、结果和按需规则，有公开检查思考时保按需展开，零工具与空思考不另占组。 无原问题的旧问答若明确保存answers为空对象，仍显示“已保存的答复”及原空对象；有原问题时逐题保留未答状态，不把缺失答复补为空对象。提交前定向交互9项66断言通过。本机原始证据已缺失。

列表[阶段标签](src/desktop/trajectory/loop-materials.ts)只依赖已验证的事件投影。模型名称用 step.display，输出存在性按原引用核实，消息摘要和工具目标使用有界公开字段。滚动、聚焦、筛选与重新渲染不启动材料读取。详情只读取选中阶段的准确版本，旧模型名在详情按当次已读 metadata.adapter.provider 回退。输入详情使用 `trajectoryRequestUserMessages`：仅准确完整、verified_origin的model_input且metadata.context装配版本／顺序匹配时，按当次sources中准确Session的session-files与准确Run的`builtin.planning:runtime:<runId>`来源，仅省略其最后一次单来源user项；不按JSON正文或全局sourceId裁剪，历史复制和用户粘贴保留。部分／截断、旧身份、缺metadata或顺序不明保持原内容。空白正文仅无images／toolCalls时省略，图片与工具请求提示仍展示；原请求、事件与材料按准确引用读取。

[统计纯函数](src/desktop/trajectory/stats.ts)为每个Run提供统一`row.summary`，供轮次详情及准确child内部摘要使用；主列表的Run展开、折叠、筛选均不展示右侧统计或相同统计悬浮文案。原统计仍消费同一集合：`model/tool/child/approval/compression`分别表示重连归一的逻辑Agent处理、Shell观察归一的工具操作、子任务、审批和压缩，`actions`仅为这五项之和；`userMessages/assistantMessages`独立统计。范围按原Store／Session／Run key，排除虚拟切片、结构和辅助事件，不递归累计子Run；child载体只在准确子Session／Run与原Execution命名空间核实且已载入时附其内部summary，否则保持未知而非0。筛选改变命中小计，八种展开组合与子scope加载不改变主Run统计。摘要不代表原网络attempt或实际Tool请求数，成员与attempt仍完整保留供原详情核对。

当前会话的首个有输入材料的系统提示词阶段固定在第一条 Turn 之前，不随轮次折叠；重复阶段仅保留原请求的详情入口、精确材料与旧选中键。模型请求概述可打开该请求的系统提示词和公开工具目录。系统阶段退出请求圆点定位，普通阶段仍使用原请求标记。

本轮按用户确认的[逻辑操作决定](../../.agents/notes/implemented/feature/2026-11-09-trajectory-semantic-operations.md)维护当前展示；[原工作台布局](../../.agents/notes/implemented/feature/2026-11-08-trajectory-workbench.md)与[分型详情](../../.agents/notes/implemented/feature/2026-11-08-trajectory-node-details.md)中仍适用的入口、材料和历史边界保留。本机连续过程与交付资格由Desktop owner记录。

[SessionPage](src/desktop/SessionPage.tsx) 从标题栏打开独立的执行轨迹面板，面板切换时沿原会话范围缓存阅读状态。`SessionPage.renderTrajectory`与`trajectoryTabRequest`沿原右侧栏交接，不新增对话／轨迹主区域切换或第二份同会话reader。对话位置、草稿和待处理交互继续由原会话owner保持。

[TrajectoryPanel](src/desktop/trajectory/TrajectoryPanel.tsx)展示执行概览、独立时长坐标切换、筛选菜单、元数据搜索和按需详情。执行概览和执行过程使用与变更文件、提交历史相同的 [折叠标题](src/desktop/DockSectionHeading.tsx) 和[收展动效](src/desktop/use-dock-section-motion.ts)。两区都打开时使用共享纵向分割线调节高度。视图分别保存开合和手动调整的高度比例，过渡结束后分割线恢复可操作。收起时保留现有时间轴、日志和详情的读取范围，展开过程时恢复日志阅读位置。概览标记可打开已收起的执行过程并定位日志。筛选与元数据搜索沿用共享选择器和输入框。筛选菜单与新对话的选择菜单共享面板尺寸和选项排版，浮层按可用高度约束并保留复选状态。「清除筛选」位于菜单末尾，在启用筛选时显示。工具行的布局随栏宽自然收缩。概览与列表沿用面板底色、共享分隔色和控件选中态，轨迹类型和时间线保留语义颜色。顶部不再提供轮次／调用／子调用三个全局展开按钮，轮次与子Agent保留可折叠容器和局部箭头；历史expansion与局部覆盖仍按原状态读取，普通阶段没有层级箭头。筛选菜单提供六个复选条件，“工具”与“子 Agent”分别控制普通操作和准确子任务载体；Panel将旧视图的duration／runKeys／subcalls归一化为all／null／all，不再提供对应入口或条件chip，Workbench底层过滤契约保留；`childAgents`缺省视为开启，保持旧视图兼容。筛选外子任务若承担命中内部日志祖先，仅保留上下文身份。父级不覆写后代偏好，默认不额外显示会话结构行、固定上界、事实覆盖泛化提示或上下文祖先数；事实覆盖状态随“轨迹信息”按需显示，真实读取错误与legacy缺失提示保持。匹配数量只在筛选生效时于日志头出现一次，执行概览不再重复；固定上界与当前cursor由“轨迹信息”按需查看。视觉沿确认原型采用轻量图标、右对齐搜索、彩色类型badge、细层级连接、轮次标题、右侧观测时长与状态。轮次标题默认透明，展开和折叠共用同一底色。行悬停与选中共用内缩圆角，分别使用控件悬停色和选中色。节点和折叠按钮共用单层悬停反馈，请求圆点有独立悬停反馈。日志行高38px，有界滚动与窗口化保持；全局顺序按逻辑操作首次`firstSequence`，不以DFS重排并行过程。容器宽度小于840px时，概览和过程与下方详情使用共享的上下分栏。宽容器在执行过程右侧显示详情。默认详情占对应分栏的40%，上下高度和左右宽度独立保存。关闭恢复原焦点且不为归焦重新滚动列表。详情Tablist使用39px外高／38px按钮与overflow-y:hidden，保留必要横向滚动；正文padding为8px 12px 14px，首材料无额外上边距。

思考和系统提示词沿用其他页签的正文版式和阅读边距。多条系统提示词按原顺序直接显示。材料失败与重试在对应内容位置显示，按当前事件、材料标识和版本匹配。列表摘录的失败不触发已加载详情的重试，原记录标记不可读取的材料只显示状态。执行过程列表在原生滚动 viewport 使用共享 ScrollArea 的纵向渐隐，列表内容能完整显示或滚到某一端时，该方向不显示渐隐。行背景只由整行拥有，选择和折叠按钮的hover／active不另叠背景。节点和请求详情与概览、过程共用折叠标题，并沿用右侧面板底色。轨迹内部分隔线保持1px，拖动和键盘焦点沿用共享分隔线的颜色反馈。收起详情时保留底部标题，正文与分隔线调整暂时不可用，展开恢复原分栏比例、页签和阅读位置。详情开关沿用同一个列表 viewport。关闭详情时，列表与概览清除高亮，焦点回到原行或请求圆点。详情内跳转聚焦新详情的活动页签。Escape 优先关闭详情，归焦使用 `preventScroll`，原行不可见时归焦列表容器。宽窄布局切换替换 viewport 时，在首次绘制前按原阅读锚点恢复滚动与窗口化位置。

[完整树](src/desktop/trajectory/tree.ts)继续拥有原Store／Session身份、父子、独立重试、消息聚合和全部来源ID。[逻辑操作归并](src/desktop/trajectory/operations.ts)在其后合并准确重连链、Shell原启动／Job／观察、子任务载体及压缩生成／发布；稳定链首／原启动行保留全部member、attempt、observation及原ID别名，工具结果不会被观察成功覆写。相同名称或时间不能构成归并依据。折叠和计数只作用于逻辑行，不裁剪底层事件。[Workbench索引与过滤](src/desktop/trajectory/workbench.ts)按固定前缀建立安全索引，再由独立筛选与搜索AND过滤；同类多选OR、空集合法。默认业务范围及精确标题子树排除保持，辅助事件仅全量且五类全选时加入。命中祖先保留淡显，活动过滤临时展开路径，不改用户偏好。

[请求圆点](src/desktop/trajectory/request-markers.ts)从准确逻辑Model与可见阶段建立只读Map，优先以thinking为anchor但圆点位于其上沿节点间隙，不是阶段本身；缺thinking才退首可见切片。含准确Model的compression操作也在原操作行之前有边界，单纯context采纳／发布不造点，自动审批Model不混成对话请求。重连成员共享一点，不增行或tree层级。线只表示可核实同Run记录顺序，scope／业务省略／缺身份处断开，默认不可见辅助记录不造伪gap；Shell按原starter证明范围，不能据邻近请求迁移因果。每个内容节点仍按原顺序平铺。

[独立请求详情](src/desktop/trajectory/TrajectoryRequestDetails.tsx)使用`selectedRequestId`与`requestTab`选择准确owner和overview／options／usage／timing，普通node选择清请求模式；不借thinking节点承载四Tabs。概述取原Model的input/output、选项只取input、用量／计时不读正文；[选择规则](src/desktop/trajectory/request-details.ts)只接当前选定Model member及事件截止的原ref，不把压缩context／采纳材料或其他request混入。公开adapter／provider可用才显示配置，字段缺失不补零；Token直接取选中Model事件，计时用`trajectoryDetailTiming`核原边界，缺首Token／服务生成耗时不编造。结果优先准确可见原reply，历史输出须选原ref且有正文证明；canonical Message须核原Store／Session／Execution和观察截止，工具专用空输出不出空占位入口。关闭回原圆点并preventScroll，节点与请求的阅读状态分开；无新权限、数据版本或工具协议。普通思考仅保正文与准确历史内容选择，请求指标不再混入；旧request_info状态归首合法thinking Tab，不读取旧输入通道。[边界回归](test/trajectory-request-markers.test.ts)、[请求回归](test/trajectory-request-details.test.tsx)、[现有DOM](test/isolated/desktop-trajectory-tree.test.tsx)分别核纯边界、精确材料／计时和实际交互。浏览器证据归Desktop owner。

[子范围组合](src/desktop/trajectory/related.ts)只接收已经各自获准、与父cursor一致的子投影，核准确carrier／childSession／childRun和原Run命名空间；子展示ID命名空间化，原step与event不变。冲突、缺证明、未来与重复事实不任意拼接。在线scope读取和准确材料路由归Native；离线不借此取得联网资格。

[执行概览](src/desktop/trajectory/TrajectoryTimeline.tsx)按输入／回复、Agent、工具／子任务、压缩／审批四条命名泳道呈现刻度与网格，支持观测时间与事件顺序。Agent条保持模型请求跨度口径，含重连、不含工具执行；消息是记录时间点，确证区间为条，并行区间分轨。[Workbench](src/desktop/trajectory/workbench.ts) 只按命中标记计算每个已验证 Store 时钟域的范围。同一时钟域共用一把尺和一组泳道。已标记的观测相隔至少五分钟且无同一 Run 或已记录执行区间跨过时，Workbench 保留空档的开始和结束，时间轴在空档中央保留竖线，并在刻度文字同一行绘制窄竖斜纹，宽度上限为绘图中的空档宽度，并提供实际间隔说明。断点两侧共用比例，刻度始终取相对原点的累计观测时间。较长的刻度改用分钟或小时。缺时域只用原sequence刻度，全量辅助原事件单独定位，不冒充业务调用。缺界、缺时、倒序与跨Store保持未知，消息不被当成调用时长。顺序轴等距不代表耗时，材料切片不增加标记，选中切片高亮所属loop。时间轴不移动 cursor 或扩展 upper。已知时间域直接展示刻度和泳道，空档实际时长由刻度处的斜纹标记提供提示和可访问名称。与斜纹标记相撞的刻度文字仅从视觉上让开，刻度值和网格仍可读。水平留白放在概览滚动视口内部，滚动条沿面板右边缘显示。坐标模式由工具栏的「时长」切换。定位并打开详情时，只读取选中阶段的原材料。搜索仅用公开元数据，不为搜索预读正文或生成模型摘要。

[分型详情](src/desktop/trajectory/TrajectoryDetails.tsx)与[纯材料目标选择](src/desktop/trajectory/workbench-details.ts)按逻辑操作和原成员确定Tab：工具／Shell为概述／参数／结果，其他常规节点为概述／预览；消息仅使用内容。请求圆点及内容阶段可选原准确重连尝试；输入准备按原system／用户上下文／工具目录分组，不展示来源文案。Shell默认原启动参数和Job输出，附属观察按需选读，无Job输出只回退准确最近观察，不预读全部轮询。子任务的接纳、工作状态和交付分开。完整原事件和材料仍由底层保留，显式选择只读该观察材料。旧raw及其他不合法Tab回该节点首个合法Tab，归一化前不发起材料读取；没有通用生命周期区，筛选／折叠不改选或补未来材料。概述首屏仅保主要状态、耗时与适用业务信息，记录时间和计时范围收进默认关闭的“记录信息”；压缩保采用与容量变化首屏，阈值及计数口径收进“压缩信息”。按需展开信息不恢复raw或父级／内部绑定ID。

工具参数沿原`tool_input`材料呈现完整公开执行请求JSON，空对象、null、缺封存和不可读分别表达，不使用当前intent或邻近Model补历史。结果通过[共享只读结果视图](src/desktop/trajectory/TrajectoryResult.tsx)消费原定义／版本对应的typed公开DTO及通用文本／JSON回退，去掉执行、批准和重试动作；原Files差异、Shell预览／gap、图片与PDF页图不从今天的文件或网页重建。Shell renderer跳过空stdout／stderr标题块及无丢弃字节的非gap空分片，原非空空格、不同序号同文输出、gap、截断和状态保持；不借此改变typed材料覆盖与未知结果的原回退。模型、消息、Job、child和交互保持各自材料owner，不把接纳回执当关联任务完成。

自动压缩Model与发布Context按确证压缩／执行身份关联而不合并或重挂父子。概述只对已采用、同口径的原before／after计数展示减少量；调用usage单列，缺值不补0、不用Provider outputTokens推算摘要大小。Model默认当前前缀可引用已确证的采用状态；显式旧观察不会读到之后发布。摘要沿原Model公开输出读取；候选、部分输出与实际采用结果在概述与压缩预览中分别说明。

节点详情不再提供原始内容、规范事件JSON或公开字节查看入口；底层原记录与现有导出保持完整。阶段详情不开放私有reasoning、transport、授权或内部continuation。材料目标绑定原event/ref/contentVersion；实际open/read/close、主体与权限epoch、Blob/hash校验由Native owner处理。组件不读取文件、网络、Store或取得执行权限。

[TrajectoryViewState](src/desktop/trajectory/view-state.ts)只保存descriptor、cursor、筛选、坐标、展示行与独立请求选择、各自合法Tab、原观察、折叠、详情宽度／高度与阅读锚点等纯值。行政行用稳定rowId区分同对象的多个原观察，nodeId仍指向原树owner。隐藏、换来源、seek、切观察／Tab或关闭详情释放材料；清除条件不重置原选择和阅读。精确来源与A→B→A迟到结果的门禁归[Desktop owner](../../apps/desktop/docs/trajectory.md#执行轨迹与离线窗口)。

不接受 `legacy_local` 身份的轨迹，现行未知来源独立标识；无时间、父关系、入参或正文时保留缺失，不重分类或追补。固定历史上界、新事实提示、显式返回最新以及仅事件／含获准Evidence导出保持原合同。

当前回归入口为[投影](../trajectory/test/projection.test.ts)、[树](test/trajectory-tree.test.ts)、[工作台](test/trajectory-workbench.test.ts)、[详情目标](test/trajectory-workbench-details.test.ts)、[状态](test/trajectory-view-state.test.ts)、[工作台DOM](test/isolated/desktop-trajectory-tree.test.tsx)和[Session标签](test/isolated/desktop-session-tabs.test.tsx)。本轮连续UI过程和实际验收范围统一归Desktop owner；下列2026-11-08记录是此前消息／树页面迭代证据，不授予本轮新布局、参数或typed结果资格。

同日消息上下文迭代，`e8a483d65`加本轮工作树、macOS arm64／Bun1.4.4：七个完整协议／投影／树／状态／reader／材料纯文件71项516断言，树DOM9项266断言，离线DOM9项74断言，Trace设置DOM4项33断言；真实Store／消息Evidence及相关输入、Fork、恢复材料回归93项1086断言，Trace consumer／host32项304断言，共218项2279断言通过。UI／Desktop／Trajectory／Agent／Client／Service类型、UI／Desktop／Trajectory构建、API生成、文档、边界和测试归属检查通过；定向Biome无错误，Runtime未变路径的optional-chain提示保持。真实Store反例另验证未知／损坏wrapper不能向后续消息传播未核实namespace。浏览器连续过程和边界归[Desktop owner](../../apps/desktop/docs/trajectory.md#执行轨迹与离线窗口)。

同日默认四类过滤迭代，macOS arm64／Bun1.4.4：六个完整协议／投影／树／状态／reader纯文件60项449断言、树DOM8项204断言、标签DOM30项401断言、离线DOM9项74断言、四个真实Store隔离文件26项268断言，共133项1396断言通过。覆盖精确标题子树排除、旧分类不猜测、10,000层父链、默认根匹配分页和未决读取期间切换全量保留所选工具／Tab。UI／Desktop／Trajectory及相关Agent／Client／Service类型通过，定向Biome、UI／Desktop／Trajectory构建、API生成核对、文档、边界和测试归属检查通过。受控浏览器全过程及资格边界归[Desktop owner](../../apps/desktop/docs/trajectory.md#执行轨迹与离线窗口)。

同日按用户确认的树与三个 Tab 改造后，`e8a483d65` 加本轮工作树、macOS arm64／Bun1.4.4：共享树、状态与协议／reader回归53项／302断言，完整标签 DOM 30项／401断言，树 DOM 6项／105断言，离线 DOM 9项／74断言，共98项／882断言通过。树 DOM 包含真实组件10,000层执行链的完整节点、原事件、真实父身份和层级；首次／重开读取未决时保持原 Tab，用加载占位替代根节点和零记录闪现，索引到达后恢复原选择与滚动。UI类型636文件、Desktop类型1,392文件通过；UI／Desktop构建、定向Biome、文档、API、边界和测试归属检查通过。实际编译Chrome156隔离页面的连续操作与范围归[Desktop owner](../../apps/desktop/docs/trajectory.md#执行轨迹与离线窗口)，不将旧列表布局的Native窗口画面作为本次树界面的像素验收。

2026-11-08，本机 macOS／Bun1.4.4，完整[标签页 DOM 回归](test/isolated/desktop-session-tabs.test.tsx)和[纯值状态回归](test/trajectory-view-state.test.ts)共31 pass／0 fail、406断言，UI类型633文件通过；UI build在本轮轨迹组件边界建立时通过，后续布局与游标修复复验上述DOM及类型。新增断言覆盖8项共享容量、唯一轨迹页、显隐／切scope释放、正式入口、旧游标不展示未来正文、Evidence原版本、超安全整数位置和卸载暂停。此为共享组件与JSDOM验证，完整Native窗口过程及安装／其他平台资格归[Desktop owner](../../apps/desktop/README.md)，不以DOM或最终画面代替。

Desktop `MessageContent` 的 `WebLinkContext` 由Native宿主注入，仅在当前可读正文中将HTTP(S)点击路由到右侧浏览器；无宿主仍使用隔离opener链接。文件回调独立，不把网页或不安全scheme传给文件编辑器。`SessionPage.browserTabRequest.onOpen` 只在真实标签存在后调用，同一request不重复导航；Main仍负责地址与页面权限校验。

文件标签的 `SessionFileTarget` 区分真实产物与 `local-preview` 只读handle，`OutputFileSummary` 仅继承产物类型，不伪造文件卡。标签身份含种类，切换不撤销handle；显式关闭或标签已满未接纳时调用宿主释放。

`Conversation` 的当前活跃思维链显示最近仍在执行的工具。两次工具之间保留最后一条具体工具消息，思维链结束后显示本段已执行的动作汇总。`ConversationTrace` 中每条 reasoning 始终使用独立的思考 disclosure，不再将首条正文直接平铺到总过程下。首条从单步开始即保留嵌套标题、缩进与稳定展示键，工具加入不改布局；单步思考沿用旧的父级展开记录，已有的逐步开合选择优先。恢复展开也作用于思考正文，避免重播开启动画。只消费宿主提供的 `reasoningSource`，不按正文语义改分类。[思考轮次回归](test/desktop-reasoning-turns.test.tsx)覆盖流式、多个思考／工具、同身份重连、完成统计、冷读、独立折叠与 ARIA 关联；DOM 保持和状态断言不代表实际动画全过程验收。

Trace 按宿主的状态显示轮次提示。普通 Desktop 首发从消息派发起沿原提交身份显示「正在准备回复…」。每轮确认 Run 后，从等待首个模型输出到正文和工具执行都使用同一个「进行中」计时。状态不可用或执行未确认时沿用原观察门禁。排队、等待、恢复和停止由各自状态决定。[思考轮次回归](test/desktop-reasoning-turns.test.tsx)核阶段与观察边界，[Native 首条发送回归](../../apps/desktop/test/isolated/native-new-conversation-dom.test.tsx)核原提交、持久输入、模型派发、正文与结束间的状态接管。

退役工具的旧 ID 和旧模型显示别名不再进入工具行的专属图标、参数预览或完成动作统计；历史结果仍可用通用工具行展开，原内容和状态不变。现役 `read_file`、`write_file`、`edit_file`、`view_images`、Shell 与 Skills 的展示保持。[共享回归](test/isolated/desktop-tool-aggregation.test.tsx)核通用回退与现役分类；Native 的准确原调用和文件资格由 [Desktop owner](../../apps/desktop/README.md)负责。

## 网页搜索证据展示

[WebSearchSources](src/desktop/WebSearchSources.tsx) 区分检索来源与正文引用，不把检索过的页面当成答案引用。宿主只能在原执行的完整已验证正文上装饰链接：按原文本块的显式 UTF-16 起点核对 SHA-256、边界和 Markdown 文本节点。锚点缺失、文本不符、跨标记或协议不兼容时保留普通来源链接，不改写 Markdown。不加载远端图片或解释来源标题里的 HTML。[引用回归](test/isolated/desktop-web-search-citations.test.tsx) 覆盖中文、emoji、多块、危险链接和改写降级。

站点图标来自本次应用运行中同一会话手动打开的 HTTPS 页面所内嵌的 PNG；缺失时显示地球，不为图标访问网站。普通网页搜索的工具行复用同一来源列表。宿主确认执行身份后用 `receiptDetails` 提供展开内容，不渲染原始传输文本；展开时来源标题按自然宽度排列，不显示序号；一次展示全部可用的检索来源链接，不另列搜索服务引用。列表使用支持键盘操作和边界滚动交接的 ScrollArea，桌面端限制最大高度为 160px。单条搜索保留查询，混合工具轨迹保留分组。来源到达后才展开；收起时传入 `readOpen=false` 停止读取，保留已显示内容直到动画结束。工具来源不成为模型正文的引用。

原生 Desktop 通过 [SessionPage](src/desktop/SessionPage.tsx) 注入插件和技能页面。共享 UI 负责导航、布局和隐藏会话输入区。插件声明、安装和授权由 Desktop 宿主管理。

[Composer](src/desktop/Composer.tsx) 与 [PromptEditor](src/desktop/PromptEditor.tsx) 仅展示宿主提供的文件、技能和可用插件引用。选择插件直接插入引用，不打开连接窗口。

[会话投影](src/desktop/conversation/use-conversation-projection.tsx)按语言和会话复用已完成工具的摘要。组首消息和有序成员引用共同决定组摘要，纠正同一 ID 的结果会替换对应成员。折叠时沿用 DeferredProcessContent，摘要缓存不保留详情、读取权或操作回调。

[虚拟行量测](src/desktop/conversation/use-conversation-virtualizer.ts)在已连接且支持 ResizeObserver 的视口中按行键复用已测尺寸，重新挂载后由观察回调修正。冷行和缺少观察器的环境仍同步量测。阅读位置由会话统一写入，已在末端时跳过重复写入。展开记录与虚拟行挂载分离，焦点、选区、活动轮次以及开合动画所在行继续保留。远离视口的普通展开行可回收，[详情位置](src/desktop/conversation/use-virtual-disclosures.ts)按行和展开项保存，重新挂载时恢复工具与思考区的内部滚动。

[流式 Markdown](src/desktop/streaming-markdown-blocks.ts)在独立段落间复用已提交块，前 64 块后将短段落合并到约 4096 字符再封块。超过 65536 字符的混合文档可在解析器确认的长普通段落前分开，追加时复用首次切分的普通段落判定。引用块、嵌套列表、标题或引用定义等可能影响文档级锚点的内容恢复整篇解析。长文本的 Worker 和主线程共用普通段落解析优化。长流式正文仅对已得到自然尺寸的段落启用浏览器离屏跳过，保留 DOM 和选择。

[会话行结构](src/desktop/conversation/use-conversation-rows.ts)按不可变消息顺序、轮次活动、分组方式及历史范围复用，保留调用端当前的渲染函数和操作资格。流式正文独立提交时，正在跟随的活动轮次在布局阶段通知既有滚动控制器。手动阅读继续由原锚点与尺寸观察器维护。
