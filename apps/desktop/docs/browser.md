# 浏览器控制与验证边界

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L3633-L4584)

## 后台网页与会话卡片

macOS arm64 可用 `KITE_RUN_LIVE_ACCESS=1 bun apps/desktop/test/native-access-live.fixture.ts` 重跑[完整窗口验收](../test/native-access-live.fixture.ts)。使用本机已配置的 OpenAI Responses 路由、`gpt-6-luna` 和中等思考，会产生真实模型用量。测试使用独立数据目录和工作区，通过[窗口驱动](../test/native-access-driver.fixture.ts)提交本机页面读取及只读 `computer.status()`。关闭后[核对原始模型输入和执行记录](../test/native-access-evidence.fixture.ts)。状态查询返回系统辅助功能未授权时，不能由此推断可点击或输入。模型未调用预期工具标为 `not_covered`，执行与审批不符标为 `product_failure`，环境限制标为 `environment_limited`。执行未结束或证据不全时保持未完成。需要单独复核拒绝后恢复时，在上述测试命令末尾加 `--site-recovery`，仅验证同站两次请求与拒绝后的新授权。

[页面授权](../electron/browser-page-host.ts)接收配套 Service 核实的直接子会话归属。选中根会话时，子 Agent 可以在自己的会话建页，不能借用根会话或其他子会话的标签和租约。切换选中会话会使尚未领取的关联申请过期。清空根会话网站授权时也取消对应子会话的待领许可并收回活动页面导航许可。[主进程回归](../test/isolated/native-browser-grant.test.ts)覆盖不同会话、父页面隔离、请求重放和清空授权。

普通 Native 的入口和交互见[桌面手册](../../../docs/handbook/clients/desktop/README.md#agent-浏览器)。自 2026-12-12 起，以下历史阶段中的自动展开、独占人工输入、蓝色内阴影、控制菜单和指向注释已由[后台网页决定](../../../.agents/notes/implemented/feature/2026-12-12-background-browser-tabs.md)替代。独立旧面板的回执和已有注释草稿仍可读取。

[Service 授权适配器](../../service/src/desktop-browser-authorization.ts)在原私有申请中附带核实的任务 Run 身份。[Main 页面宿主](../electron/browser-page-host.ts)仅在准确页面成功绑定时记录该任务及本宿主内递增的序号。解除控制后，同一存活页面保留最近一次关联，后续绑定更新关联，销毁后随页移除。[当前会话](../src/desktop/use-desktop-workspace.tsx)观察到 Job 或页面变化时只重读标签清单。即使通知合并到交还之后，仍能发现对应页。切换会话和收起面板不替后台任务选择标签。显式点击卡片由[共享 UI](../../../packages/ui/src/desktop/BrowserTaskCard.tsx)选中本轮最近绑定的存活页并展开原面板。

任务持有网页时，[标签栏](../../../packages/ui/src/desktop/SessionTabs.tsx)上的 × 撤下原生呈现，移除标签入口，保留后台页面及其观察。人工暂接或释放结果待确认时也保留原页。点击卡片恢复同轮隐藏的标签，停止任务由会话负责。[主进程](../electron/browser/register-pages.ts)拒绝在任务取得页面后迟到的销毁请求。普通网页和释放已确认的网页仍按准确页面令牌关闭。最后一页关闭后，已显示的横向结果卡原位停用，沿用当前会话缓存中的标题和缩略图，不再请求画面。窗口记录已显示卡片的会话和轮次标识，另按会话和页面 ID 记录隐藏状态。这些标记不能授权、重建或重新导航网页。

已完成的横向结果卡使用[桌面私有存储](../electron/browser-results.ts)保留网页标题和末帧 JPEG。[主进程](../electron/browser/register-pages.ts)按当前 Store、Session、Run、工具执行标识查找记录，写入前后核对原标签、任务序号、页面令牌和交还状态。只保存主进程已取得的画面，不接收渲染进程提供的图片，不保存操作指针或控制凭据。删除会话时清理对应目录。重启后按已核实的网页使用记录恢复只读卡片，缺图时显示浏览器图标。[实窗回归](../test/native-browser-background-driver.fixture.ts)用全新 Chromium 配置重启，比较原图与恢复图，核对展开步骤不会重开网页或重放操作。

重新打开旧会话时，[主进程](../electron/tool-message-fact.ts)从已核实的浏览器工具回执识别实际成功的网页操作，只向界面投影一个使用标记。[会话映射](../src/native-transcript.ts)核对原工具和已结束的本地轮次。旧会话中必须使用网页且已成功的操作也能建立记录。仅列出标签、单独启动脚本环境或未派发的请求不能据此生成卡片。存活页优先，缺少原页时只显示历史结果。

[网页标签](../src/native-browser-pane.tsx)把网页标题和控制状态随页面关联交给卡片。站点图标用于标签栏。卡片不再接收站点域名。实时卡片上方显示操作说明和控制状态，下方显示 3∶2 预览。侧栏呈现同一标签时暂停卡片取帧，保留原位提示。静止或单次工具返回不推断任务结束。确认成功后，横向结果卡保留原文档末帧、操作说明和浏览器来源，下方任务标题独立收展步骤，完成时保持展开状态。其他结果以状态和任务摘要显示。点击结果卡或状态只打开仍保留的对应网页。已绑定的网页显示「Agent 正在操作」，交还时保持状态文字稳定，立即撤下指针。仍能恢复的人工交接和等待操作结果期间显示「进行中」。控制状态未知时显示「待确认」。确认释放后，卡片结合该轮浏览器回执显示完成、停止、未完成、部分失败或结果未知。若会话取消先于原工具的持久回执，仍未核实的执行保留「进行中」，避免在「结果未知」前闪现「已停止」。两次工具调用之间取消时，交还页面也不会将上次读取成功误报为本次任务已完成。见[卡片交接回归](../test/isolated/native-browser-human-control-dom.test.tsx)。后续成功的网页读取无法确认先前点击的结果。已有明确失败的操作时，后续成功显示部分失败。存在结果未知的操作时，仍显示「结果未知」，与等待人工确认区分。单条浏览器未知回执及已确认的启动导航加载失败（连接拒绝、主机名无法解析）与绑定页面共用原有工具记录，不重复显示；展开说明能够确认的事实，保留原始协议回执供诊断。切回仍在缓存中的会话时，保留该会话的页面关联、上次画面和已确认的结果。恢复前的空白标签和待核实的工具记录不能清空原画面或重启已完成状态。当前选择确认后才允许取帧和点击。文档令牌或关联序号变化时丢弃旧预览。[卡片回归](../test/isolated/native-browser-human-control-dom.test.tsx)覆盖状态变化、多标签、延迟画面和两种状态下的点击。切换标签的交接期间，重新核实清单只影响点击资格。已交还的页面不会因卡片暂时禁用而重新显示为正在操作。

等待指定文字期间，[页面宿主](../electron/browser-page-host.ts)只为当前受控页的准确导航代次开启[隔离世界监听](../electron/browser/text-changes.ts)。DOM 和可访问性变化只回传合并后的提示，不带搜索词、节点或字段内容。Service 沿原租约读取确认，事件不能直接执行动作。等待结束、撤权、文档更换或拆除监听时停止观察。浏览器预览和网页文字条件互相独立。

[结构化快照](../../service/src/browser-script/page-driver.ts)在原租约的网页读取因文档改变而失效时，重新核对该页的导航代次和来源。旧观察失效；只有代次已前进且仍为同一 HTTP(S) 来源，才对最新文档读一次。Main 在读取前后核实页面身份和站点授权。等待、截图和输入不使用这个重读分支；第二次失效直接报错，不重放已派发的动作。[配对回归](../../service/test/isolated/browser-snapshot-navigation.test.ts)核新文档和唯一鼠标事件对。[macOS 隔离实窗夹具](../test/native-browser-script-runner.fixture.ts)的 `--navigation-only` 场景使用固定本地模型响应，核对新文档、一次点击和一次结果页请求，以及原轮次正常完成；不作为真实模型或原题成绩。

[页面宿主](../electron/browser-page-host.ts)只在当前租约和导航匹配时将文字监听状态传给标签。监听开始或结束时更新卡片，网页文字变更本身不广播给会话。撤权或导航使旧状态失效。脚本操作说明规整空白并在超过 80 个 Unicode 码点时省略尾部，完整脚本和原始执行参数不参与标题显示。

[页面媒体](../electron/browser/page-media.ts)在网页隔离环境中按浏览器图像策略解码网站图标，未声明图标时尝试同源 `/favicon.ico`。Root 只接收固定 16×16 RGBA。[展示投影](../electron/browser/create-page-context.ts)在会话不匹配时去掉任务和图标。浏览器状态广播不携带预览像素。

[原页指针](../electron/browser-decoration.ts)在隔离环境中复用同一 SVG 箭头，位置过渡与绕尖端摆动分开处理，连续释放事件保留按下动画。文字光标直接定位。[标签页](../electron/browser/create-tab-factory.ts)仅在可见且由 Agent 控制时为新坐标保留 1450 ms 展示时间，隐藏再打开不重放。[装饰回归](../test/isolated/native-browser-control.test.ts)检查节点复用、焦点、减少动态效果和清除。

[预览](../electron/browser/task-preview.ts)在受控网页当前主文档提交且 DOM 就绪时尝试取首帧，不等待图片等资源加载结束。加载完成时仍可补取缺失的首帧，实际输入后继续取样。连续刷新仅由当前会话中可见的[网页卡片](../../../packages/ui/src/desktop/BrowserTaskPreview.tsx)触发。[私有读取](../electron/browser/register-pages.ts)在异步返回前后都核对窗口、Root 主帧、Store／Session 和选择代次、标签、页面令牌与任务序号。同一标签只同时取一帧，同一文档和任务内的两次取样至少相隔 220 毫秒。取样使用原生网页的 `capturePage` 并保持原有可见性、视口和滚动位置。完整视口按原比例缩放至 768×432 以内，必要时降至 512×288 以内，JPEG 的 Base64 不超过 96 KiB。指针按原视口和缩放计算相对位置，界面以等比缩放后的图像为参照，排除预览区的留白。缺少坐标时不生成指针，页面尺寸已改变时丢弃不适用的坐标。实际网页只短暂绘制发生在可见期间的手势，卡片单独绘制指针，保留帧避开网页手势绘制期间。

[取帧回归](../test/isolated/native-browser-capture.test.ts)覆盖被替换的任务和文档、尺寸与缩放、隐藏页面、输入合并以及交还后的只读行为。交还后只返回原任务和文档最后成功取得的本机画面，不再取样。预览不写会话或链接来源缓存，不传给模型，不提供正式截图证明、坐标引用或重放资格。暂时取不到画面时保留同一来源的上次画面。等待实时首帧时，[预览区](../../../packages/ui/src/desktop/BrowserTaskPreview.tsx)中央只显示AI 浏览器图标。已有操作说明和任务结果显示在预览上方。

空白新标签只由主窗口绘制；没有可呈现的原生网页时，[页面组件](../src/native-browser-pane.tsx)不订阅布局或发预览定位。单标签由已有 CSS 限宽，不运行多标签滚动量测。[分栏组件](../../../packages/ui/src/desktop/components/ui/resizable.tsx)只给声明尺寸回调的面板登记逐面板 ResizeObserver；保留分栏自身的约束和实际网页的可见性、尺寸、令牌核对。窗口程序化 resize 的 Renderer 布局次数和动画回调间隔只用于诊断，不能当作鼠标拖动时的合成器帧率。

2026-12-20，macOS 隔离 Electron 实窗补做 50 轮合成长会话对照。会话停在正文中部，视口高 800 CSS px，可滚动范围约 19,590 px，窗口化时约 12 个消息节点。约 100 次程序化缩放中，关栏正文固定 740 px，布局 208 次；仅打开空白标签时仍只有原 Root 视图，正文在约 523–739 px 之间变化，布局 301 次。测试中临时把正文固定为 500 px 后重复相同缩放，约 100 次的布局执行总时长从 90 ms 降到 37 ms，但布局次数仍为 303 次。正文换行是这组条件下额外布局成本的重要来源，分栏仍有开销；固定正文仅为对照，不进入产品。取消窗口化的 101 节点压力场景另外观察到开启右栏时大于 25 ms 的渲染动画回调间隔增多。此处未测 AppKit 鼠标拖边、实际合成器或整窗闪烁，也没有在用户的已安装客户端执行。

同日用同一长会话、固定窗口高度 780 CSS px、相同 216 CSS px 横向幅度及每组 100 次缩放信号复做自然宽窗对照，未注入 CSS。右栏空白、窗口 1120–1336 px 时，正文宽约 523–739 px，两轮累计布局 84–85 ms；窗口 1536–1752 px 时，正文自然保持 740 px，两轮累计布局 24–28 ms，下降约 69%，渲染主线程任务累计时间由 825–850 ms 降为 636–655 ms。两档打开右栏的布局次数均为 300；同档宽窗关闭右栏为 200 次、13 ms。各组动画回调间隔 p95 为 17.3–17.5 ms，不是合成器帧率；该实验确认正文宽度变化增加布局成本，但不能确认整窗闪烁。

接着在同一 macOS 实机、补丁版 Electron 隔离窗口中加载本地网页及四类真实预览素材。复用相同可滚动长会话（101 个已挂载消息，滚动范围约 72,582–73,265 CSS px）。等表格单元格、12 张 PPT 页、Word 正文及 PDF 页图可见后再测；每个内容在窄窗（1120–1336）及宽窗（1536–1752）各两轮，每轮约 100 个 resize，固定 780 px 高。宽窗正文始终为 740 px，以下为宽窗结果。PDF 真实文件的 10 页用系统 PDFKit 预栅格后，通过产品 PDF 预览宿主显示；未测 Service 的解析、文本层或文件首开耗时。

| 右栏 | 约 100 步实际耗时 | 主界面 rAF p95 |
| --- | ---: | ---: |
| 关闭 | 1.70 s | 17.6 ms |
| 空白标签 | 1.85 s | 17.6 ms |
| 已加载本地网页 | 1.75–1.90 s | 17.6–17.7 ms |
| Excel | 8.49–8.65 s | 64.8–65.6 ms |
| PPT | 8.52–8.56 s | 64.7 ms |
| Word | 8.29–8.31 s | 64.8 ms |
| PDF | 7.87–7.92 s | 66.6–66.7 ms |

四类文件在宽窗中累计布局耗时仅约 31–38 ms，明显低于窄窗的 127–145 ms，但慢帧间隔仍反复出现。单独的新隔离进程（未打开网页、只有 Root WebContentsView）做 30 步宽窗反证：空右栏 0.69 s、Excel 2.35 s；Excel 的源码级 setSize 调用 p95 1.73 ms，但每步安排为 8 ms 的下一轮计时回调实际中位 82.1 ms（空栏 20.7 ms）。因此不能把差值归到正文换行、残留网页或 setSize 函数本身；后续应分开追踪宿主事件循环、预览 iframe 与合成提交。此处 rAF 仅是渲染调度信号，不是合成器帧率；未录制系统拖边，不判断整窗闪烁。

**右栏左边线回摆修复（2026-12-20）。** Windows 150% 显示缩放的未修版隔离实窗中，窗口由 1120 px 分步扩到 1280 px，已加载网页的右栏在同一窗宽下最多先扩到 322.78 px 再回到 320 px；21 个宽度有 20 个观察到重复宽度下的分栏位置变化。样本的 CSS 边线颜色及分隔条状态未切换。原生网页的补画边线与 CSS 左缘的相对距离在约 1–3.76 CSS px 间变化，冻结到 320 px 的只读对照消除了这次几何差异；未采集屏幕像素。

会话外层横向分栏现在用 resizable-panels 的**同一布局快照**中的组宽与分栏比例直接输出右栏像素基准，由中间列吸收窗口的尺寸变化。放不下手动宽度与主栏最小宽度时先隐藏右栏，不给右栏分配一个临时窄宽；分隔条的键盘、鼠标和折叠仍由库维护。仅会话带标签的外层双栏 opt-in，不改纵向子栏、工作区导航或无标签详情。恢复手动宽度时比较实际像素，而不是混用当前窗宽与上一份比例。Native 浏览器实窗回归在真实网页显示后，于 ResizeObserver 尚未运行的连续布局中断言右栏不变且中间列承担增量。macOS 隔离窗口在 24 个实窗宽度中测得空／网页默认 320 px、键盘调宽 374 px、鼠标调宽 444 px 均无回摆；收至 780 px 时已经隐藏（虽仍容得下默认 320 px），继续缩至 520 px 再展开恢复 444 px，实际 Excel 预览也保持 444 px。同一 Windows 隔离夹具替换为修复分支后，空栏、已加载网页、宽窗已加载网页合计 117 个采样帧均为 320 px。带实际像素恢复判断的 Windows 对照中，已加载网页的 168 个原生边线快照相对页面边缘均为 −1 px。最终固定宽度／不足折叠版本另复测：默认 129 帧保持 320 px，键盘调整后 88 帧保持 395 px，分栏组缩至 720.33 px 时直接折叠，放宽后恢复 395 px。修复后 macOS 的无网页 Excel 对照仍约 2.41 秒／30 步（同轮空栏 0.52 秒），因此仅确认分栏几何修正，不能视为解决文件预览长尾或屏幕闪烁。


[原生网页](../src/native-browser-pane.tsx)和 Main 共用[输入规则](../src/native-browser-bridge.ts)。普通操作时允许人工输入，手动导航仍使旧文档观察失效。正在撤销或状态未知时继续保护输入。全局模态、首帧展示、开窗许可及已有取消回执的约束不变。工具栏只保留网页操作，停止本轮走会话入口。

2026-12-13 在 macOS 27.2.1 arm64、Electron 44.3.0 和 Bun 1.4.4 上，以 `9abbe749d` 加本次改动运行[后台动作验收](#统一浏览器入口候选2026-10-28)。隔离回环模型和配套 Service 下，首次导航时侧栏保持收起，卡片由零变一。后台展开路线后，预览显示同一文档中的新内容和点击位置。工具行和受控标签的图标一致。点击卡片后原页位于可见原生层顶部，Electron 输入事件完成一次人工点击和滚动。收起重开、切到 B 后 A 在隐藏页收藏一次，原轮次按序完成。返回 A 的文档身份不变，标签恢复网站图标，预览停在收藏结果。状态从「Agent 正在操作」直接切到「已完成」。完成后点击仍能显示原页。明暗主题及 240 CSS px 窄栏下没有横向溢出，两种状态下卡片尺寸一致，默认字号下工具行到卡片的间距约 11.2 CSS px。[普通浏览器实窗回归](../test/isolated/native-browser.test.ts)还在两个不同图标的页面之间核对导航、后退和前进后的图标像素，包括网站只提供同源默认图标的情况。验证限于本机测试页和程序化输入。

同日另用现有 本机登录、`gpt-6-luna` 和中等思考档运行隔离的真实桌面窗口。首次实测发现折叠摘要只显示准备技能，已调整[会话投影](../../../packages/ui/src/desktop/conversation/use-conversation-projection.tsx)并补充[混合步骤回归](../../../packages/ui/test/desktop-reasoning-turns.test.tsx)。按用户确认的最终布局，「已使用浏览器」和下方的卡片独立于思维链。标题不可展开。首次调用确定卡片位置。后续浏览器调用更新原卡片和操作说明，重复调用保留工具分组的边界，连续思考共用一个可展开的分组。技能、审批和异常仍在原处。没有对应标签时仍可读原工具记录和已显示过的卡片。

首次收起过程的实测逐一核对保存的五次业务模型请求，均为本机登录通道、`gpt-6-luna`、Responses 和 medium。模型加载 `computer-use` 后导航，在思考过程已收起时点击两次。右栏保持收起，页面依次显示初始路线、四个停靠点和已收藏，卡片记录到两个对应的指针落点。完成后展开和收起思考过程，独立标题和卡片始终各一份。切换会话再点卡片，原标签和文档身份不变，收藏请求仍为一次。测试使用本机合成网页，未核验外部网站或其他平台。

缩小卡片并调整分组后，[实窗回归](../test/native-browser-background-driver.fixture.ts)在四次浏览器调用前后各读取一份本地文件。前一次读取留在卡片上方，后一次读取单独显示在卡片下方，随后才出现回复。进行中和完成后分别切出再返回，逐帧检查原卡片、已解码图片、标题、状态、尺寸、工具行数和相对位置。修复前会依次看到缺失、占位和重新出现的画面，工具核实期间还会插入一条约 36 CSS px 的重复消息。修复后两种状态都保持同一画面和相对位置，横排卡片常规尺寸为 320×108 CSS px，窄栏为 240×76.5 CSS px。左侧预览区分别为 160×90 和 104×58.5 CSS px。实窗验证图片完整放入预览区、实际页面比例不变，纵向页面在两侧留白。实测右下方操作的蓝色箭头完整可见，始终朝左上，尖端与点击坐标对齐，旁边没有文字标签。

用本机登录的 `gpt-6-luna` 和 medium 在本机复查。模型依次加载技能、导航、点击两次并读取行程备注。浏览器前后工具顺序与保存的执行记录一致。完成后连续切换三次，卡片、已解码图片和完成状态保持不变。点击打开原标签，收藏请求仍只有一次。

同日用本机登录的 `gpt-6-luna` 在两个本地行程页实测。第一张标签移到后台后，Agent 继续点击，打开第二页并切回第一页。九次模型请求均使用 Responses 和 medium。会话始终只有一张预览卡片。点击卡片恢复两张标签，第一页的 WebContents 和文档加载时间不变。操作结束后依次关闭两页，卡片先指向剩下的一页，最后保留为只读记录。再次实测依次将两张操作中的标签都移到后台，Agent 仍能选择第一页。卡片从第一页切到第二页再回到第一页。点击卡片同时恢复两张标签，两个文档的加载时间都没有变化。

[桌面验收](../test/native-browser-background-driver.fixture.ts)另核连续两次移出标签栏、切到另一会话后收藏一次、恢复原页、实际关闭及重载后保留卡片。隔离回环测试中，在表单请求已发出且仍等回执时点 ×，服务只收到一次提交。另一次在下一步点击前用会话停止，提交次数为零。重载时曾在收到页面清单前短暂显示完成，现已等待核实原页。再次逐帧检查只出现正在操作和已停止。退出并以同一隔离配置启动新进程后，网页数为零，保留一张无预览的已停止记录，没有新增模型请求。

同一环境下复核本地异常页面。原页已建立但导航结果不明时显示待确认。等待超时和目标失效在控制释放后显示未完成。已出现的卡片始终只有一张。点击失败后成功读取页面的样本原先显示已完成，修正后显示部分失败，原失败行留在对应位置。等待时移出操作页后仍能从卡片回到同一个 WebContents，单页和多页样本都只提交一次。

在 `0cc2a2985` 上复现并修复两处问题。四次连续浏览器调用之间的三段思考原先各占一行。现在[实窗回归](../test/native-browser-background-driver.fixture.ts)验证卡片下方只有一个可单独收展的分组，前后文件读取仍在原位。另在运行中逐帧检查，普通操作等待派发时没有重复行，第四步到达时已展开的分组保持展开。清掉隔离窗口的卡片标记并完全退出后，新进程从会话记录恢复一张已完成的只读卡片和四步思考。停止样本仍显示已停止。用修复前的本机登录的 `gpt-6-luna` 双页测试会话复核，新窗口没有原标记，仍只有一张卡片。九次模型请求和七次浏览器调用均未增加，没有重建标签。

2026-12-13 在 macOS 桌面用本机登录的 `gpt-6-luna`、Responses 和 medium 复核顶栏和只读占位。模型打开两张本地行程页，分别查看路线后回到第一页。卡片始终只有一张，右栏没有自动展开。清除隔离窗口的卡片标记并退出进程，重新启动后原位置显示只读卡片和「已完成」，没有重建标签。九次模型请求和七次浏览器调用均未增加。[桌面回归](../test/native-browser-background-driver.fixture.ts)另核 320 和 240 CSS px 宽度下的左右排版和展开入口。关页后保留内存画面，重载后显示居中图标和操作说明。两次切换均保持原卡片尺寸。

## 单工具脚本实机验证

macOS 和 Windows x64 桌面使用[内置页面驱动](../../service/README.md#单工具脚本装配)和[脚本 API](../../../packages/agent/src/tools/browser/README.md#模型入口)。开发版与发行版共用 `browser_execute` 入口。

运行 `NODE_ENV=production bun apps/desktop/test/native-browser-script-runner.fixture.ts`。测试使用隔离数据目录、本机网页和确定性模型响应。

[实窗检查](../test/native-browser-script-driver.fixture.ts)从真实输入框发起。脚本填写文本、切换复选框、选择下拉选项、悬停并点击提交。网页核对实际选项后只收到一次提交。模型收到一份经过校验的 PNG 引用和精简结果，回传内容不带内部操作列表。最终回答仍被阻塞时就能看到「已完成」，点击卡片返回同一文档。下一轮跨脚本调用打开第二个标签、读取展开列表并选回原标签。后续调用故意重名声明变量，仍可核对第一次的查询结果。重名控件拒绝输入，后续批次可重新观察。用户在等待中点「停止任务」后，等待与 Run 均取消，没有追加提交。原有会话卡片仍按轮次归组，多标签只展示最近绑定页。

需要复核真实模型时，单独运行 `NODE_ENV=production bun apps/desktop/test/native-browser-script-codex-runner.fixture.ts`。[本机登录通道验收入口](../test/native-browser-script-codex-runner.fixture.ts)使用本机已有登录和真实模型额度，通过临时工作区发送预设的中文双页任务。测试页在本机，问题和模型所需的页面内容会随模型请求发送给本机登录通道。该入口提示模型在一次脚本调用内读取两份路线列表的末项并核对展开状态，断言只调用一次、各点击一次、返回原页、两份答案正确且控制已交还。模型可能自行分批，未满足该断言时应按实际调用记录判断。

另在独立配置中用本机登录的 `gpt-6-luna`、Responses、medium 发出自然语言双页请求。模型加载技能后用一次 `browser_execute` 完成两次展开、回到第一页、核对和交还。两个本地页面各加载一次，应用重启后保留一张已完成的归档卡片，未触发额外网页加载或模型请求。此结果只覆盖本次本地任务，模型选择的调用次数和回传文本量会随任务变化。

双页实测中，模型曾经在取得按钮引用后又单独读取文字，导致原引用失效。隔离制品现在允许直接取同一份观察的 `view.text` 和 `view.elements`。正文由执行器在本地还原，不重复访问网页。新观察仍使旧元素引用失效。[跨轮次回归](../test/native-browser-boundary-model.fixture.ts)用同一份观察核实预约开放状态和唯一可用按钮。

### 交还和任务卡片

[脚本执行](../../../packages/agent/src/tools/browser/execute.ts)在取得网页控制后产生任务标识。脚本结束一次调用可以保留当前控制。显式交给用户与完成任务分别由宿主确认 `browser.close` 成功和执行环境退出。[主进程](../electron/tool-message-fact.ts)提取原始回执，[会话转换](../src/native-transcript.ts)核对本地来源，在最终答复之前就能显示「等待用户操作」或「已完成」。脚本中的同名返回值无效。若脚本成功返回时仍有可确认的验证要求或回跳异常，宿主阻止该页输入。已列出的原标签中仍有未核实的页面时，可先完成其他已授权的读取。没有剩余候选时，宿主主动交还并显示「等待用户操作」。输入前、等待中和结束时会复核人工验证和回跳结果。网页确认框已经弹出时，先检查对话框，避免读取暂停的页面。会话停止与未知效果仍按原结果呈现。

[任务卡](../../../packages/ui/src/desktop/BrowserTaskCard.tsx)分别核对任务回执、所属轮次和原页是否仍在。交还不会挂起模型请求或订阅后续网页变化。

| 触发条件 | 显示和后续处理 |
| --- | --- |
| 仅列出标签或接手前失败 | 不建卡。失败留在工具行。 |
| 已取得网页，脚本返回中间结果 | 操作中显示「Agent 正在操作」，暂时没有网页动作时显示「进行中」。此时用 × 隐藏受控标签，任务仍可在后台继续。 |
| 宿主确认交给用户 | 仅在本轮仍进行且保留原页时显示「等待用户操作」。暂时重查同一页时沿用核实过的回执。唯一待处理原页或最后一个已交还的标签被关闭后显示「已结束」。 |
| 本轮结束，已交给用户或只做了清理 | 已交给用户的卡片当即显示「已结束」，无须等新消息。若只收到中间观察，尚有工具回执在读取，待回执到达后再区分任务完成和仅清理网页。保留的网页仍可打开。人工操作和页面跳转不会自行唤起任务。用户明确要求继续后，重新选择原标签并读取当前页面，再判断能否操作。 |
| 批量读取未达到目标、确认框未处理或新窗口被拦截后结束 | 显示「已结束」。未处理的确认框取消，新窗口仍由用户决定是否打开。 |
| 宿主确认完成 | 立即显示「已完成」。本轮其他工作随后停止，不改写已确认的完成结果。 |
| 操作失败、停止或结果不明 | 已确认停止显示「已停止」，失败显示「未完成」。确认交还后即使脚本报错，仍保留交还事实。完成后报错或同组失败后又成功显示「部分失败」，交给用户后报错在轮次结束时显示「未完成」。仍有不确定的操作优先显示「待确认」，恢复时不重放。 |

[分组](../../../packages/ui/src/desktop/browser-task-groups.ts)以会话轮次为界。重新绑定同一原页时，操作也只更新新轮次中的卡片。同一轮内连续使用浏览器时，每次接手和交还仍分别记录，界面按连续的一组操作显示一张卡片，更新为最近操作的页面、说明和状态。中间只有思考或内部状态变化时不分卡。连续操作之间的思考、成功和失败回执在同一浏览器工具轨迹中按时间展开；保留原网页预览与操作状态，独立工具仍留在各自位置。若已交还控制，且中间出现正文、已送达的引导或其他工具，下一项独立的浏览器任务在该次操作位置另起一张。仍在执行的同一任务收到无关引导后继续沿用原卡。「等待用户操作」不会因为读文件或收到引导而自动结束或恢复操作。仅列出标签等没有网页操作的调用不占用卡片的位置。原页实例标识用于匹配本轮的实际标签，不跨轮合并卡片。卡片的打开和取帧仍校验当下的会话、标签、绑定序号和文档。历史回执和展示标识不能复活丢失的原页。普通制品仍按轮次展示。

交还时只有一个网页仍待用户处理，宿主将该页的实例标识留在本任务的私有回执中。即使脚本最后读了另一个草稿标签，点击卡片也会打开待处理的原页。已关闭或被其他任务接手时，旧卡保留为只读记录。没有唯一目标时沿用最近操作的原标签。此选择只决定用户点击后显示哪一页，不让脚本重新接手。 [控制器](../../../packages/agent/src/tools/browser/controller.ts)保留本任务实际使用过的原页及交还顺序。换用刚列出的新标签标识、重开同址或插入无关消息都不能替代用户明确要求继续。新指令应用后仍需重新核对原页和当前内容。

[隔离站点](../test/native-browser-continuation-pages.fixture.ts)只模拟身份步骤，滑块与短信页面的交互会记为意外输入。二维码可在不换文档的情况下过期。错误回跳与预期页面使用同一路径及同名按钮，但站点不同。该场景在确认错误回跳后还会切回草稿，刻意让最后读取页与待处理页不同。点卡片后核对实际可见网页实例仍是原来的待处理页。检查两轮的实际访问、输入、截图、提交数和未提交草稿。`steer` 在原任务完成后先列出标签，再通过输入区发送同轮引导消息。新操作的卡片必须排在消息之后，切换会话和冷启动时也核对相同顺序。`reselect` 检查重选当前标签后只填写一次。`repeat` 在同轮同页用四批脚本独立交还三次，核对从头到尾复用同一张卡。第三站回执到达前检查当前说明、指针和可见位置。`repeat-read` 在第一次交还后插入文件读取，检查文件行前后各有一张卡，只有后者可以打开复用的原页。`steer-active` 和 `steer-wait` 在网页仍受控和已经交给用户时发送同一条文件读取引导，核对网页任务标识、实际操作及文件行位置。`before-bind` 在接手前被拒绝，`run-cleanup` 只靠本轮清理释放网页，`close-handoff` 由用户关闭已交还的最后一页。三者分别检查不新建卡片、不误报成功、没有原页时不保留等待。与其他场景一起运行时，`close-handoff` 还在原轮尚未结束时切换到另一空会话再返回，核对卡片不能再操作且没有发出新的请求。

### 网页对话框与边界回归

自动化持有标签时，[Main](../electron/browser/create-tab-factory.ts) 在该网页自己的 [Electron 对话框入口](https://github.com/electron/electron/blob/v44.3.0/lib/browser/api/web-contents.ts#L730-L782)接管 `alert` 和 `confirm`。网页仍等待真实决定，桌面不用显示原生确认窗。人工浏览的标签继续调用原处理器，应用审批保持原路径。[逐页处理](../electron/browser/page-dialogs.ts)依赖锁定版本的内部事件。原处理器缺失或不唯一时拒绝接管。释放或断开后不代替用户确认。此版本的文本 `prompt` 在测试页抛出不支持错误，没有输入或提交。

点击、按键、编辑、勾选、选择和坐标输入可能同步唤起网页对话框。脚本先返回 `dialogOpened`，让调用方能列出当前对话框。此时强行读取被暂停的页面会卡住。一次输入若先清空再填入，或一次点击在网页里连续调用两次 `confirm`，后一个框都需要重新取得引用并作决定。旧驱动会在鼠标松开的回执到来前返回第一个弹框。服务跟踪原输入，等待该输入真正结束或下一个弹框出现，避免先读取仍被暂停的页面。同步弹窗暂停鼠标按下操作时，Main 在当前租约与文档的私有弹窗记录标出未完成输入。正常结束、主动交还或切换标签在释放原页前统一检查该记录，要求先处理原弹窗，不自动代答或提前松开鼠标。用户停止任务仍可直接撤销控制。停止时先撤销该页控制，只有 Chromium 报告原框已拒绝、控制与文档未更换且没有仍按下的鼠标键，Main 才在撤权回执中带回对应的 `dismissedDialogRef`。两套驱动都要处理对话框先出现、原始输入回执尚未到达的顺序。[服务](../../service/src/browser-script/input-dialog.ts)匹配控制租约和准确引用，回应后等待新的对话框或原输入回执。原回执丢失时保留结果未知。按下鼠标就弹框时，语义点击由页面 Host 补发一次对应的松开。坐标点击和拖拽仍由原坐标操作在核实后松开，不追加第二次松开。详见[页面处理器测试](../test/isolated/native-browser-page-dialogs.test.ts)和[输入回执测试](../../service/test/isolated/browser-input-dialog.test.ts)。

在后台对已经隐藏、没有绑定的网页再次收到空布局通知时，[页面上下文](../electron/browser/create-page-context.ts)保留尺寸代次。窗口重新布局、有效投影消失、导航和控制变化仍会使旧读取或坐标失效。[窗口回归](../test/isolated/native-browser-capture/capture.cases.ts)覆盖重复隐藏与真实变更。

在仓库根运行 `NODE_ENV=production bun apps/desktop/test/native-browser-boundary-runner.fixture.ts`，可用 `--case=form,dialog,text` 检查表单、确认框、多页文本读取和历史重开。受控模型从首轮起检查浏览器工具只有 `browser_execute`，直接调用它完成操作。

[跨轮次回归](../test/native-browser-continuation-driver.fixture.ts)在两个原始标签间切换，另用独立的业务站和身份站模拟原址刷新、跳转、跨站返回、尚未确认、滑块验证、扫码过期、短信验证、会话过期和错误回跳。人工步骤由驱动在原测试页触发，不使用真实登录或业务权限。核对草稿原文、文档身份、确认前零提交、确认并正确返回后一次提交，以及两轮之间卡片的归属。仅固定模型制品为三种权限模式预置隔离会话。真实模型调用方式和判定范围见[浏览器 live 回归](../../../tests/e2e/live/model/README.md#内置浏览器实机回归)。

慢导航测试在站点收到第二页请求、尚未返回内容时点「停止任务」。等原轮次取消后才放行迟到的响应，核对已确认的第一张截图、未确认的第二页导航、没有继续读取或提交，以及重开后没有新增操作。服务器若始终不回答，空闲连接断开后 Chromium 可能自行重发同一 GET。缩短空闲期限的实窗对照在应用退出前观察到额外一次 GET，持久记录只有一次导航。停止任务不能撤回已经发出的网络请求。

2026-12-14 在 macOS arm64 实机新增 9 个[固定场景](../test/native-browser-boundary-cases.fixture.ts)后，自研版 81 项与默认版 19 项均通过，包含切换会话和冷启动。`verify-finish`、`verify-key`、`verify-wait` 在点击后才出现人工验证时检查停止输入和交还。`steer-resume` 检查同轮明确恢复后新卡的位置。`stopped-read`、`unanswered`、`blocked-window` 检查任务中止和未完成的网页操作。`retained-address` 核对八个标签中的长地址没有重复访问。`editable-panel` 覆盖富文本编辑、空值选项与内层列表滚动。

2026-12-14 在 macOS arm64 的隔离桌面复核，脚本的 72 个固定场景均通过切换会话和冷启动检查。其中有 9 个自研跨轮场景。首轮交还后，在模拟人工操作与第二条消息之间核对没有新请求、浏览器动作或提交。第二轮首次调用前再次核对旧卡「已结束」。在 `repeat` 的第三次接管期间，原卡显示第三站、指针和操作状态，原测试页只访问一次。重启后保留一张只读记录。中间读取文件时则保留两张，文件行按实际顺序排在中间。上述结果仅覆盖固定场景。真实模型的分批选择和历史复测结果见[实机回归](../../../tests/e2e/live/model/README.md#内置浏览器实机回归)。

2026-12-13 在 macOS arm64 的隔离桌面复核，脚本的 58 个固定场景全部通过，包含预期失败、取消和结果未知。测试未调用应用的系统确认窗口。`fields` 保留六个预填控件的原值。工具记录中没有这些测试值，输入框外的回执仍可读取。该检查只覆盖文字观察。`dialog-late` 在点击回执返回后才放行网页弹框，`dialog-pair` 在同一次点击中连续请求两次确认，网页分别收到确认和取消，预约提交次数为零。`dialog-stop` 在等候决定时停止，网页收到取消。切换会话和重启应用后再次核对每个场景的卡片状态及原始操作数。以上为固定模型验证，真实模型的独立结果见[实机回归](../../../tests/e2e/live/model/README.md#内置浏览器实机回归)。

## 普通页面控制租约候选（2026-10-27，未发布）

统一代码执行入口与内置 `browser-use` 技能为已确认设计，尚未实现，后续按[实施方案](../../../docs/plans/2026-10-28-browser-computer-use.md)接续。现有页面owner、租约/授权、撤权与未知结果不因模型入口收敛退役；本节保留已取得证据和历史失败。新方案不把旧原子工具升级清单作为最终默认入口，也不以设计文档代替最新停止修复的实机验收或文档归位。

普通网页统一使用会话标题栏已有的“标签页”图标开合，移除重复的“浏览器”文字按钮及其手动创建请求状态。Main范围核验与保留页恢复不变；发现准确 Browser Job 现在只刷新已有页面清单，不为缺失恢复页分配新页。全根异步Runtime回归改为从原标签页图标创建／重开，四场景120断言通过，涵盖同一page/incarnation恢复、A／B切换、人工回应、取消与一次通知；每场景确认不存在独立“浏览器”按钮。该验证为原内存传输／Electron替身，没有新实机或模型调用。

2026-10-28按用户实测反馈修正统一页面布局：原窄栏换行方案会在接管按钮、状态或错误增减时改变工具栏高度，`ResizeObserver` 再将变化的原生视口交给 Main；这给页面响应式重排提供了实际触发路径，不能把此前静态六组无重叠当作动态稳定性证明。[NativePane](../src/native-browser-pane.tsx) 使用 44px 固定单行工具栏。当前布局仅保留导航、地址和页面选项。错误详情和重试放在菜单中，避免改变已打开网页的视口。

空白新标签页在带有放大镜图标的地址输入框下方显示「工具」分隔线和可用的「变更」「执行轨迹」卡片。卡片默认三列，按地址栏容器宽度收为两列或一列，图标在上，名称在下，两者左对齐。标签栏从首个标签开始，不重复显示浏览面板标题。点击卡片通过 `useSessionTabs` 新建或选中当前会话唯一的对应工具标签，保留原页。网页导航开始后隐藏卡片，恢复顶部工具栏及原视口。[地址历史](../electron/browser-history.ts)由 Main 在接受手动导航后保存在当前桌面配置中，复用原子偏好存储，只向准确 Root 交付最多 50 条。搜索词保留原输入，重复目的地重新排到首位。新标签页和普通网页的[地址栏](../../../packages/ui/src/desktop/SessionTabs.tsx)共用历史筛选。[主进程](../electron/browser-address-popup.ts)在网页上方展示原生建议。Windows 使用 [Win32 列表](../native/windows-access/README.md#地址建议)，macOS 使用 [AppKit 非激活面板](../native/macos/address-popup.m)，系统菜单字体和材质跟随外观。Main 仅接受获得焦点的当前 Root 和本配置已保存的候选项，按窗口缩放转换地址栏坐标。macOS 用所属内容视图将输入框位置换算到屏幕坐标，在当前屏幕可用区域内向下或向上展开。更新时旧选择失效，失焦、隐藏、离开文档或关闭时撤回。其他平台或弹层不可用时沿用 Chromium 原生 `datalist`。输入焦点和网页视口不变，显式选择继续走手动导航入口，键入、粘贴和输入法确认只更新草稿。[独立样式](../src/native-browser-new-tab.css)随 Pane 模块加载，避免开发窗口在更新组件时继续套用全局样式的普通工具栏网格。[新标签页回归](../test/isolated/native-output-files-dom.test.tsx)核对有已发送附件和产出的会话。打开浏览面板或新建标签页都不读取会话级文件列表。会话摘要仍按需读取「输出」，消息中的附件仍可打开预览。

宽度不超过 359px 时，前进和后退收入页面选项。不超过 279px 时，刷新和停止加载也收入菜单。常规自动化允许人工导航，撤权中或状态未知时地址只读。菜单隐藏后不把焦点拉回旧标签。页面选项由原生菜单呈现，保留已打开网页的视口。

浏览器严格过程检查另复现了隐藏注释面板预先解码同一JPEG、随后打开却没有第二次load事件时未自动冻结的入口问题。[Panel](../src/agent-browser-panel.tsx)改为由可见性、当前scope的新鲜观察和已解码的相同帧共同准入首次冻结；已经保留的冻结和备注不覆盖，明确退出后不会被下一次轮询重新拉回指向。这个修正不调用网页Action，也不把旧scope的解码状态当作新页面的引用资格。

同轮macOS／Bun1.4.2工作树逐文件运行[页面DOM](../test/isolated/native-browser-pane-dom.test.tsx)、[控制DOM](../test/isolated/native-browser-human-control-dom.test.tsx)、[注释DOM](../test/isolated/agent-browser-dom.test.tsx)、[普通页根组件](../test/isolated/agent-browser-native-dom.test.tsx)、[跨层mock](../test/isolated/native-browser-unified-flow.test.tsx)、[全根异步Runtime](../test/isolated/native-browser-async-root-runtime.test.tsx)及[共享标签页](../../../packages/ui/test/isolated/desktop-session-tabs.test.tsx)，共51项／1088断言通过。新增真实Popover相交→`present(null)`→关闭恢复原bounds、跨状态viewport同节点、隐藏不回焦旧触发器和Portal表单不导航回归；注释补核hidden预解码后同img/src无第二次load仍自动冻结、草稿保留、显式退出不自动重入及旧scope解码拒绝。保留输入互斥、同页恢复、原Action去重、准入前拒绝／准入后迟到及unknown断言。UI／Desktop类型、定向Biome、统一边界与文档检查通过；全根异步测试仍有既有React act调度warning。本轮没有新增Native／真实Service／daemon／模型进程，历史实机失败、窄条和清理unknown继续保留，不以布局回归追认整体Native资格。

实际浏览器另加载生产NativePane／租约菜单／Panel与Vite／Tailwind编译CSS，在1100×780、DPR1下固定同scope与同JPEG／frame seq，逐步走已打开页面的授权、接管中、Agent、unknown、交还中、人工、长错误、stale，以及菜单、注释、图选编辑和返回。240／297／359／360／480／640／800px浅色与297px暗色共8组、6736帧，工具栏恒44px，同组viewport坐标与尺寸不变、横向溢出／控件相交／越界及页面错误均为0；各组发给Main替身的非null bounds只有一种，菜单／注释及明确错误仍正常产生null遮盖，关闭恢复相同bounds。内容区操作工具与状态文字计数为0；Agent／人工动作须实际存在且具备原准入，stale禁用；注释须有已解码图片并实际打开textarea，不能跳过后计绿。240／297px注释模式地址分别保留72／98px。原低优先级收纳规则被通用按钮display覆盖的830帧失败、自动冻结入口失败、跨scope夹具诊断和漏编辑覆盖的初测均保留，最终严格矩阵不混入它们；该结果只证明生产组件／CSS和只读内存bridge的过程，不代证真实WebContentsView合成、硬件输入或本轮Native实机复验；构建仍有既有嵌套keyframes优化warning。本机原始证据已缺失。

此前版本中，用户提供的暗色实图暴露了上述夹具`tools=null`遗漏的真实空白页组合：原起始页section／h2整个移入Popover，产生大标题、留白和高对比边框。按用户明确的浏览器入口页结构，工具／变更恢复在未导航新标签页的内容区，不放入浏览器工具栏，也不新增标签栏入口；有URL后起始页工具完全移除，原viewport节点与尺寸保持。空白页没有页面错误时不显示空的页面选项或不可用注释图标；页面选项只含浏览器导航和错误详情，使用220px／4px内边距／32px竖向操作行。浏览器浮层明确使用低对比边色、12px圆角与13px正文，地址框为左对齐13px文字及8px圆角。Shared tools与默认Web起始页保留原section／h2兼容合同；回归分别核空白工具可点、起始页→网页移除工具、无标签栏变更入口及原bounds，不把此前已开页几何通过当作这一空白页视觉问题已经验收。

修正后另以真实SessionTabs／useSessionTabs→NativePane组合、当前生产CSS与只读内存bridge核起始页：297px暗色、240px浅色各90帧，实际点击起始页变更打开原标签／reader，再回网页标签导航，工具从内容区移除且不进入工具栏／页面菜单；viewport同节点、同坐标尺寸，工具栏44px且无横向溢出。297px暗色起始页与网页菜单已直接观察截图；菜单为220×106px、13px文字和8%白色边线，发现的暗色Portal按钮黑字另修为继承前景色，最终实测为rgb(237,237,237)，浅色为rgb(34,34,34)。截图使用390px视口／DPR2，只展示真实组件预览，不代称Native实机；当前没有为新窗口／模型追加资格。本机原始证据已缺失。

当前隔离分支包含待审的[页面租约](../electron/browser-lease.ts)、[Main页面registry](../electron/browser-page-host.ts)、[私有通道](../electron/browser-page-channel.ts)与[实际页装饰](../electron/browser-decoration.ts)。普通WebContentsView仍是页面owner；明确页面授权后，原Browser Job只拥有daemon/provider和租约，不拥有共享renderer。确认租约后才显示蓝色内阴影，虚拟光标只来自实际派发的同页/同导航坐标，不显示Agent目标框。

当时的部分接线：跨会话保留页恢复、Main原生输入屏障、普通页工具栏和冻结注释已有代码及mock。NativeDesktop不再创建独立Agent workspace；原Job只揭示准确恢复的普通网页Tab，该页内的指向注释只展示冻结快照，保留原prompt与独立注释卡。当前mock不证明最终Native合成、真实后台任务或模型资格；此前单页spike也不等于此实现通过。设计、剩余条件与替代范围见[提案](../../../.agents/notes/proposed/architecture/2026-10-27-native-page-control-lease.md)。

保留页恢复使用私有的明确目标 `storeId/sessionId/generation/viewSelection`。根组件可先展示新会话的缓存正文，但必须等待 Main 选中确认才发恢复；Main 比较全部四字段，并连同空结果回传相同范围，renderer 再校验后才能合入普通 Tab。恢复期间禁止分配新页，迟到或错误范围不得消费新会话的恢复机会。[真实根组件 DOM 回归](../test/isolated/native-browser-restore-root-dom.test.tsx)覆盖 Main 仍选 A 时先呈现 B、随后只恢复 B 的时序；这修复标题/页记录错绑，不宣称此前有输入越权或网页像素泄露。

截图候选使用固定上游0.45.1 annotation容器的USER CSS与同次JPEG hash/导航绑定的CSS尺寸映射；不替换上游脚本文本，不将旧box贴到新图。样式由[准确key owner](../electron/browser-annotation-style.ts)在导航和交还时撤销，异步插入/删除的范围见下述回归；固定上游合同及DPR缩放尚未实机核实，不能声称已获得干净截图资格。

本阶段复核发现并修正两处接缝：acquire的storeId现在从Runtime保存的准确Job Execution读取，与Main页面scope共同核验，不能由renderer声称；响应逐块读取，超过512KiB即取消。跨Store拒绝和超限取消有内存回归，但尚无正式Native启动链实机资格。当时普通 tab 统一和输入互斥的真实 Native 资格仍未取得。

2026-10-27 待审v1修正了私有截图读取：准确human保留租约仍可截图，capture/captureMeta计入同一在途计数；unknown/撤销拒绝，导航或撤销后的迟到像素不返回，release等待排空。新增负例先在v0复现，再由[Main回归](../test/isolated/native-browser-page-host.test.ts)验证；没有据此宣称公开链路发生跨会话泄露或取得真实Native资格。

当时的输入互斥候选使用[一个Main持有的透明原生输入面](../electron/browser-input-shield.ts)，不是网页DOM遮罩，也不依赖每次CDP调用时临时放行实体输入。它没有脚本/preload，sandbox开启，固定CSP无外部内容；只覆盖当前网页的原生bounds，保留工具栏/Tab/会话操作。该控制面额外占一个有界Main renderer，最多一个，不计作Job拥有的进程，也不增加可浏览页面/Browser Job限额；真实退出资格尚未取得。虚拟光标/蓝光仍在原页，pointer-events:none。焦点转移不能确认或屏障/页面renderer失效时转unknown并隐藏页，随后present也不能绕过失效屏障重新开放原页。准确交还后才移开屏障；恢复由用户现有Action发起。

[跨层mock](../test/isolated/native-browser-unified-flow.test.tsx)使用实际NativePane/工具栏/SessionTabs hook、Main IPC、Main租约、NativeExtensions reader/journal边界与Service transport；底层Electron、daemon和网络为mock。3项80断言覆盖鼠标/键盘/滚动的模拟命中路由、在途操作排空、重复按钮、A后台派发、回A原页零重导航、停止后页面仍由Main拥有、unknown不交还、屏障失败、跨Store恢复拒绝、A-B-A迟到/超时读取与显式重查。另一个真实NativeDesktop根组件DOM回归核普通Tab揭示、无独立Agent页、冻结备注加入原草稿及跨会话隔离（1项26断言）。这些仍不是真实硬件输入、Electron合成或真实模型验收。

当前人工交接诊断切片通过原 `requestInteractionWithReceipt` 等待确切持久Question答复，再由受信宿主核原Tool/Run/acceptedDecisionRevision与交接后的browser generation，经 `invokeActionFromTool` 执行独立鉴权的原resume/close Action。答复不是权限许可，普通Action仍排队；没有修改Core/pump，也没有后台轮询派发Action。关闭/失联只取消原等待Tool，迟到答复沿原规则留作cancelled历史，不恢复页面。工具栏的等待人工继续/停止走同一 `interaction.answer` 和Main原答复journal，结果未知不重发。Runtime mock 8项68断言与工具栏DOM 4项19断言覆盖这些路径。

同scope的控制工具栏和只读备注通过[共享观察owner](../src/agent-browser-observation-owner.ts)复用Main唯一catalogue，开关备注不会撤销仍有效的控制观察。不同scope切换时先停止旧owner，旧订阅的迟到清理不释放新catalogue；只读订阅不能借共享owner调用控制。根组件覆盖打开备注后一次接管、关闭重开及切会话，共享owner负例另核跨scope清理；没有放宽Main新鲜度或重发未知操作。

当前Service已改用[异步请求协调器](../../../packages/agent/src/tools/browser/human-async.ts)。确认让出后Tool返回pending，原模型可继续无关工作；工具栏通过既有Main命令journal提交“继续并通知 Agent”的独立Action。它绑定请求revision和原Run/work/页面代次，只在控制确认后以真实响应Job经 `result.include` 通知该原Run一次。此结果引用含明确来源的user-role标记，不是用户手写内容。按钮不借原Tool的Question/nested权限；旧长等待仅保留诊断。原Run已结束或请求失效时禁止恢复并提示需要新指令，不自动创建后继任务。通知结果未知保持unknown、不重投；这些路径只有固定模型Runtime和DOM mock证据，尚未取得最终Native/真实模型资格。

主动接管/继续/停止仅通过受信定义显式声明的有限控制Action进入同一活动owner的串行控制响应通道，继续正常鉴权/新鲜度和日志。其它Action仍排原队列，控制Action不能启动新Job/Tool或请求新Question。该通用最小接缝归[Agent lifecycle](../../../packages/agent/src/lifecycle.README.md)，不是所有Action并发。人工阶段当前Model `browser.snapshot` 仍被Controller拒绝；UI只读截图来自Main `capturePage`，无元素元数据，不等于模型DOM/性能能力。敏感字段和采样边界仍未独立实现。

异步候选后续P1修正已将实际响应Job取消、execute最终carrier状态与Controller恢复取消串联；不能拿prepare旧资格在取消后恢复页面，恢复已派发时准确交还不确认则unknown。逐await和补偿mock不代替最终Native资格；v4保存时单轮全根UI→Main→Service→Runtime异步验证因该阻断暂缓；随后新增下述贯通mock，不据此追认v3或授予实机资格。蓝光和鼠标move/press光标由Main私有派发进入原页固定隔离world装饰；后续已补下述type焦点接线，原生合成未验收，不把JSDOM的装饰存在当窗口效果。

[全根异步贯通回归](../test/isolated/native-browser-async-root-runtime.test.tsx)运行真实NativeDesktop、普通网页工具栏、NativeExtensions／CallerJournal、Main IPC／页面host、Service desktop-browser transport、Browser Controller／协调器和Runtime／SQLite。只替换Electron、daemon/provider以及传输I/O；Main journal使用内存PrivateData，客户端薄适配进入真实Runtime，私有fetch/WS在内存连接原handler，不是实机端口或正式配对网络。测试驱动通过普通run.start intake提交一次任务，模型工具由固定provider产生；不覆盖Composer发起任务的整条输入链。

三场景核同页先授权→模型request_human成功返回pending→后续模型已开始无关工作→真实UI人工continue Action→一次关联结果→原任务重新snapshot再一次点击、Run completed和真实mock页面独立计数。人工阶段切B拒旧scope观察，回A以“浏览器”入口恢复同一page/incarnation，开关只读备注不撤控制catalogue；它不承诺自动展开侧栏。另核已接纳ACK丢失只lookup原Command、回应在B迟到不改变B且A继续后台完成、原Run取消后重开页面不允许旧请求继续。关闭只停止原daemon/租约，Main页仍存在；该清理计数仅替身资源，不是OS进程终态证明。

当时最终该文件3项86断言通过，Desktop types exit0；日志保留React act测试调度警告。首次夹具的过期消息序号、错误地址标签/清理方法及缺失模型协议元数据曾失败，原日志保留，已改为实际SQLite消息与一致模型配置。该阶段只增加测试和资格文档，v4生产源码不变。最终Native合成、真实硬件互斥、输入type焦点和真实模型资格当时仍缺，未启动新实机；后续焦点接线范围见下文。

2026-10-28一次获准的最多5分钟隔离实机尝试在03:43:11–03:44:03 UTC运行约52秒。Electron Main原PID/birth已登记，但测试包装脚本的`__dirname`被Bun固化为源码目录，错误加载Main路径，尚未执行正常Main/paired Service或创建测试网页；模拟模型请求和网页效果均0，所有浏览器交互/输入屏障/坐标/原生合成项目未运行。首次另一个不存在的可执行文件路径在posix_spawn前失败，无PID；原记录保留，不能算作成功启动。实际Main由所属句柄发送SIGTERM后退出143，准确原身份随后absent，模拟端口关闭；未取得辅助进程/renderer的完整观测，cleanup仍unknown，隔离数据保留，不推断完整Electron派生树退出。旧unknown目录身份和mtime未变，也未重开实例。

包装修正改用运行时`app.getAppPath()`；编译后纯内存两项测试复现旧路径错误并核正确app/Main绑定，无Electron/端口/模型启动。修正不授予实机资格；原正常Main/Service生产源码未为该失败修改。只读全机ps此前被系统权限拒绝，未换路线枚举或重试；后续只核本次准确创建PID/birth，不当作全机或后代清理证明。新的真实客户端验收仍须独立明确授权，不能沿本次实例名额自动重跑。

随后一次隔离实机在2026-10-28 12:05:52–12:05:59（上海时间）启动了普通Main、配套Service和本地无凭据网页。页面收到程序化点击，但文字注入未产生input事件，夹具在首次人工输入断言处停止；模型请求和网页业务效果均0，尚未进入租约、屏障或装饰验收。Main退出0、登记的owned子进程关闭、已观察Electron身份样本absent、本次监听端口关闭及两个WebContents销毁，只证明该报告明确覆盖的成员；不证明完整Electron后代树或daemon coalition。Browser Job未创建，隔离资料保留，前次unknown不被覆盖。修订后的程序化输入夹具等待准确焦点后仅注入一次；其与包装预检共4项9断言为纯内存测试，没有重开实机验证。本机原始证据已缺失。

2026-10-28，`3c45bbb0c`加当前候选工作树／macOS arm64／Bun1.4.2：补齐[固定焦点读取](../electron/browser-typing-cursor.ts)，在Input.insertText或按键派发前只取当前可编辑焦点的可见视口中心坐标，不读取字段内容、不改变焦点。读取计入原租约在途数，导航或撤销后的晚坐标拒绝，随后不派发输入；无有效位置则清旧光标。当前支持主文档及其开放Shadow DOM，iframe焦点不猜测内部位置。实际输入调用后才绘type光标；派发失败只清本次光标，旧失败不能清后继位置。

同轮样式owner按导航复用固定USER CSS，导航/交还等待准确key撤销，迟到插入也收口；清理失败保unknown，debugger仍尝试分离，不确认人工控制。原租约期限、页owner和Tool/Protocol版本保持。四个[租约](../test/isolated/native-browser-control.test.ts)、[Main](../test/isolated/native-browser-page-host.test.ts)、[焦点](../test/isolated/native-browser-typing-cursor.test.ts)、[样式](../test/isolated/browser-annotation-style.test.ts)回归27项149断言通过；[跨层mock](../test/isolated/native-browser-unified-flow.test.tsx)3项84断言包含实际Main端口的type坐标与交还后样式清空；[共享transport](../test/isolated/native-browser-shared-transport.test.ts)12项163断言和上述全根异步mock3项86断言通过，Desktop类型检查通过。全根测试仍有原React act调度警告。该代码阶段没有新实机/模型启动；最终Native合成、真实硬件输入互斥、固定上游截图/DPR和真实模型资格仍未取得，提案保持部分实施。

随后用户明确允许一次最多5分钟的新隔离Native验收。2026-10-28 12:37:30–12:37:45（上海时间），当前Main/生产renderer与真实配套Service在新Profile运行15.697秒；普通原生页确认焦点后收到一次程序化input，值为无凭据测试文字。点击“交给Agent”时实际按钮缺失，夹具停止并正常退出；受控模型请求0、Browser Job 0，没有进入租约、输入屏障、type装饰或人工交还资格。BrowserWindow截图已实际检查，应用外壳可见但没有原生网页像素，不能用其证明最终合成，也不能仅凭这张截图认定实际原生页为空白。不覆盖前两次失败。本机原始证据已缺失。

失败后定位[Main](../electron/main.ts)首次接线：注册Native Browser IPC发生在renderer加载及首次attach之前，私有通道却由attach后的`openCaller`惰性创建，原条件把undefined永久捕获为automation。现注册直接绑定同一Main页面host，私有listener及Service继续沿原惰性生命周期创建。Windows x64 同样在渲染进程加载前绑定页面宿主，再将本机私有端点交给配套 Service。[Main生命周期回归](../test/isolated/native-main-scheduling-lifecycle.test.ts)先复现注册时automation缺失，再核renderer读取尚未完成/Service尚未启动时host已绑定，后续配套Service取得同一私有通道；完整文件28项通过、3项Windows专用跳过、330断言，Desktop类型检查和定向Biome通过。该修复尚未启动第二个实机复验。

本次Main退出0，包含Main在内的12个已观察身份样本最终absent，7个已登记owned子进程均有关闭回执，两个WebContents销毁，本次mock/Main监听端口关闭；这仍只证明已观察范围，未独立枚举完整Electron派生树或daemon coalition。Browser Job未创建，隔离资料保留；三处旧unknown目录dev/inode/mtime保持。一次实例授权已消耗，修复后的Native租约/输入互斥/合成验收仍未执行；完整资格继续缺失。

用户再次明确允许一个同范围、最多5分钟的隔离实例。2026-10-28 12:45:59–12:46:45（上海时间），修复后的当前Main/生产renderer与配套Service在新Profile运行46.169秒。普通UI手选本地受控模型后，经Composer提交一次原任务；“交给Agent”实际出现，普通页程序化输入成功，准确所属CGWindowID的OS窗口截图显示实际原生网页像素，补正了上次仅用BrowserWindow.capturePage无法取得合成画面的取证范围。该结果只覆盖普通人工页与授权入口，不证明Agent蓝光/type光标或输入屏障。

本次Browser open返回starting引用，随后原Job已进入launch/导航路径，但首次snapshot最终失败为browser_control_not_owned，原Browser Job保持browser_startup_outcome_unknown。固定替身收到3次请求后按失败终止原Run，没有填入、业务按钮点击或人工继续操作。失败画面中的测试输入已随导航清空，计数仍为0；此可见结果不补造导航ACK。旧失败不改写。Main退出0，13个已观察身份样本absent、7个登记owned子进程有关闭回执、3个WebContents销毁、本次监听端口关闭，三处旧unknown目录身份保持；准确Browser私有基目录只读核为空。后者与Main样本均不能代替独立daemon/coalition终态证据，原Job unknown继续保留。本机原始证据已缺失。

失败后静态核固定上游0.39.4的单页事件合同，定位[Service适配](../../service/src/desktop-browser.ts)省略sessionId而上游生命周期等待要求空字符串的差异；准确源码与修复范围归[Service owner](../../service/README.md#native-单页控制租约候选)。受控生命周期回归先红两项，修复后完整14项181断言通过，全根异步mock补核备注层所属surface后为3项89断言，Service/Desktop类型检查通过。修复未在本次已结束实例中重放或另开实例验证；该次失败不能据此改称成功。

实际297px栏另观察到文字控制按钮被导航图标的固定28px规则挤压，与地址栏重叠。[Native样式](../src/native-tailwind.css)现只给icon-sm按钮固定图标尺寸，文字按钮保原size，并允许窄栏换行；备注覆盖层由[NativePane](../src/native-browser-pane.tsx)放入网页surface定位，不再以固定42px假定工具栏高度。生产Toolbar/样式在独立组件页经内置浏览器核297/800px×授权/Agent/人工六组，全部控件在边界内，无横向溢出或相交；截图和几何结果为上述目录的toolbar-layout-verification文件，备注层接线另由上述全根DOM核对。该组件检查没有启动新的Native/daemon/模型，也不代替最终Native阶段切换验收。修复后租约、输入互斥、type光标与交还清理的整链实机资格仍缺。

2026-10-28继续修复同一候选，未重开Native。[页面host](../electron/browser-page-host.ts)的acquire/resume在等待attach后均重核本次准确租约及acquiring；失败或外部失效后的迟到成功不能返回lease或重挂监听，Main与UI发布一致保unknown。原resume失败曾停留acquiring、UI仍为human，acquire也曾接受失败后的晚成功，均先由纯port回归复现；修复后[Host完整回归](../test/isolated/native-browser-page-host.test.ts)14项102断言通过。

[Main截图](../electron/native-browser.ts)在读取metrics前绑定attachment代次、控制阶段、page incarnation、browserId、导航及本次截图序号，每个await后重核；截图和metadata不能用新导航标识包装旧视口，旧完成也不能覆盖较新的metadata。元数据读取继续核该绑定，导航/交还/unknown或恢复后拒迟到结果，保留原hash、CSS视口及DPR合同。另修装饰队列：旧isolated-world绘制失败后，仍执行其间排入的最新交还清除；无新更新不自行重试，永久失败不自旋。[截图与装饰回归](../test/isolated/native-browser-capture.test.ts)16项65断言通过，包含正常DPR2、两处await失效、同public state下重接及旧完成覆盖保护。

同轮人工回应在恢复后资格读取/诊断写入异常时补偿准确租约，unknown显示不再被Run结束覆盖；实际因果与27项Runtime回归归[Browser owner](../../../packages/agent/src/tools/browser/README.md#异步人工交接候选未发布)。上述全根异步mock3项89断言、共享transport14项181断言和Agent/Service/Desktop类型检查通过。本轮修复仍只有受控回归，未补齐最终Native输入互斥、光标与交还整链资格；此前全部失败及unknown保持原事实。

用户再次明确授权一个同范围、最多5分钟的隔离实例。2026-10-28 13:19:38–13:20:38（上海时间），当前源码重新构建的普通Main、生产renderer与配套Service在新Profile运行59.760秒；本地无凭据页和受控兼容模型替身之外没有外部模型或既有Profile/Cookie。实际观察普通人工输入→明确授权→open→snapshot→click聚焦→fill，同一WebContents id=2／PID54746保留，页面文字为`agent-ordinary-text`，业务点击计数仍为0。准确所属OS窗口截图实际显示蓝色内阴影与type光标，原页装饰是pointer-events:none；顶部原生屏障id=3可见，向该观测到的顶部View程序化投递点击、文字和滚轮后，原页输入计数/文字、鼠标事件数、业务点击和滚动均保持，原页没有获得WebContents焦点。该切片证明同页填写、实际合成和这条程序化屏障路径，不证明OS物理命中、键鼠/IME或完整交还互斥。旧实例未重放。本机原始证据已缺失。

本次未通过完整验收：Agent画面观察的ACK在22秒夹具期限后约2.6秒到达，原脚本以`fixture_wait_timeout:false`停止；本地Bun替身默认10秒idle还使等待gate的模型请求失败并产生两次同内容请求，不能把它们算作人工Tool已执行。没有进入request_human、独立文件读取、人工继续或一次业务点击资格。失败退出时，原脚本等待正常Main drain 25秒后发出准确Main的SIGKILL，Main以137结束，原RESULT的cleanupConfirmed=false保留。随后只读SQLite核原Run为cancelled/service_shutdown，原Browser Job `82a89d4e-5b83-4382-9608-2c9c5ca4e960`为outcome_unknown/job_stop_unconfirmed，内含browser_stop_unconfirmed；后续COLD-READ记录13个已登记身份均absent，POST-STOP核Service已absent、没有再发信号。后续消失不能改写原Job unknown或补造完整daemon/coalition终态；本轮监听端口已关闭，原三处unknown目录身份保持。

夹具修正保存在同目录`run.fixed.ts`／`entry.fixed.ts`，原run.ts、构建和RESULT均不改写：观察等待改为受总预算限制的60秒，本地替身显式idleTimeout=255，正常退出等待至多60秒且服从原绝对截止；保留原子单次预约和285秒准确Main强制上限，已存在的启动标记继续禁止此目录再开实例。新观察字段准备记录输入框computed outline与annotation容器，未以CSS隐藏原生焦点。固定上游[click/fill](https://github.com/vercel-labs/agent-browser/blob/04ba5264dade678062c3cdcce0f4f293e748249f/cli/src/native/interaction.rs#L31)不会自动调用[独立highlight](https://github.com/vercel-labs/agent-browser/blob/04ba5264dade678062c3cdcce0f4f293e748249f/cli/src/native/interaction.rs#L876)，固定[annotation红框](https://github.com/vercel-labs/agent-browser/blob/04ba5264dade678062c3cdcce0f4f293e748249f/cli/src/native/screenshot.rs#L436)均在已隐藏容器中；因此橙色输入边缘更符合原生焦点视觉是有源码支持的推断，准确computed样式未在本次采集。修正版只通过语法检查，未再启动Native；原夹具无进程预检3项8断言通过。[Main完整mock](../test/isolated/native-main-scheduling-lifecycle.test.ts)28项通过／3项Windows跳过／330断言（首次沙箱拒绝loopback监听，保留日志；获准相同mock端口后通过），[Native transport mock](../../../packages/agent/test/isolated/browser/native.test.ts)1项通过、内部391断言及2条Bun断言，含挂起请求取消与迟到成功不复活。实际关闭合同等待资源完成、没有25秒硬退承诺，本轮没有据此更改生产退出逻辑或版本；完整人工交还及清理验收仍缺。

随后用户明确要求使用真实`gpt-6-luna`、低思考继续实机验证。在全新隔离HOME／Profile中，通过正式本机自动接入，只给所属子进程指定原认证目录，不复制认证、不写用户偏好、不读取浏览器既有Profile/Cookie。普通模型选择界面准确选路由并以GemSlider Home选“轻度”，原Run冻结的adapter/provider/settings再核本机凭据来源与 `gpt-6-luna/responses/low`；本机原high偏好不改。协议选择也符合[官方Luna模型说明](https://developers.openai.com/api/docs/models/gpt-6-luna)中low工具调用使用Responses的范围。真实模型自行产生工具调用，驱动没有固定provider/gate或伪造通知；页面与文件仅含本机合成测试内容。

本轮准备／失败记录按该组原始材料至`-6`分别保留，不互相覆盖：前两次在窗口／导航尚未就绪时过早读取，运行0.882／5.825秒、Main均退出0，外部Model和Browser Job均0；只读准备等待已补回归。第三次13.389秒有2次真实Model成功及1次取消，snapshot的`generation:"??"`被正式schema在派发前拒绝；省略未知generation的参数映射纯复现成功，未发现Responses转换缺陷。驱动曾在模型自纠前停止，后改为仅允许同Run处理明确的派发前参数失败，未知效果仍终止且不重投；原记录不改。本机原始证据已缺失。

第四次13:46:23–13:48:13（上海时间）、109.805秒已取得填写／屏障／人工交还／人工输入／独立文件工作，但继续后立即切B尚未见响应Execution，约11秒后状态又为A，原轮以`a !== b`停止。私有响应意图`16766b30-d403-4497-bc22-c0c2ec2a1cdd`为unknown，Core对应命令为零，既不能补称受理，也不能仅据此证明曾POST。原选择变化没有准确select IPC取证，原因未定位。原Browser Job为job_stop_unconfirmed；夹具最终准确Main强停137，原cleanup=false保留。其已登记Service PID68333后来仍活，暴露原夹具只守Main的期限收口缺口；14:01:03按原birth核身份后SIGTERM／3秒后SIGKILL，准确身份absent，另存OWNED-SERVICE-STOP，不补造原Job或daemon整树confirmed。修正版夹具的285秒收口另覆盖准确仍活的已登记自有child，共用一次3秒grace；PID复用／身份不可得不发信号。该修正只有纯端口回归，未改生产退出策略。

第五次13:56:44–13:57:43、59.175秒完成真实核心操作链：同一原生页填写、蓝光/type光标与程序化顶部屏障；request_human成功pending后原Run读取独立文件；人工阶段debugger分离、屏障及装饰清除，测试输入恢复；继续Action实际准入后选B，原A收到一次关联结果、换新generation重新snapshot再业务点击一次，随后显式回A，原Run `c5f88378-d933-4e83-8152-b5d7166468ed` completed。同一页独立计数及本地服务跨导航effects均为1。14次Model全部succeeded且准确gpt-6-luna／low；中间旧generation snapshot安全拒绝，模型重新快照后才用新generation／seq16点击，没有重放未知效果。唯一respond_human Job与human_wait carrier／原请求／原Store／Session完整绑定，唯一applied result.include、receipt和显式result_ref吻合。原脚本只因将wire revision字符串`"1"`与SQLite整数1直接比较而保留acceptance=false；独立只读COLD-REVIEW九项全通过，并核原RESULT SHA前后不变，不能把原脚本改称成功。Native select IPC及UI点击只有显式A1→B2→A3，效果发生在B期间。UI停止原Browser Job后其cancelled／cancelled结果、准确close Action成功、Main debugger分离和装饰清除均核实；Main退出0、13个登记身份absent、自有监听端口关闭、三处旧unknown身份保持。完整daemon/coalition独立终态与物理键鼠／IME仍不由这些样本取得。

本轮还实际看到第五轮备注画面窄条，未以核心冷核覆盖它。当前生产AgentBrowserPanel／完整样式在297×617的离线组件中，以1×与2×源图连续66次采样未复现；随后第六次14:11:23–14:11:52、29.263秒仅用真实同型号low模型做open／snapshot／fill和备注捕帧诊断，不重复人工回应链。即时与700ms的原JPEG均297×617，DOM image/frame约299×621.15，准确OS窗口正常全栏；Main退出0、原Browser Job停止确认、13个登记身份absent，原始JPEG／hash／布局和阶段窗口已保存。该结果没有解释第五轮窄条触发条件，不能称已修复或完整备注资格；没有据此修改CSS或隐藏原生focus。实际computed outline为auto／rgb(229,151,0)、inlineStyle为空，补齐前述橙边的原生焦点证据。

新增[真实Caller选择回归](../test/isolated/native-browser-action-selection.test.ts)2项22断言，以真实Caller／Extensions／Journal及内存端口分别核准备中切B的零Core提交、已准入迟到ACK保持B与旧activation拒绝；[全根异步mock](../test/isolated/native-browser-async-root-runtime.test.tsx)现4项116断言，分开pre-POST拒绝与post-admission迟到ACK，原unknown／取消期望保留。Desktop类型检查通过。隔离夹具选择／配置／准备／安全参数失败13项36断言，revision及自有child期限收口5项14断言通过；修正版只保存为run.corrected，不重写已执行脚本或旧结果。以上为本次真实模型核心路径及诊断范围，方案仍未整体完成或取得发布资格。

2026-10-28首次使用入口修复候选：普通自然语言不再依赖预先手动arm才有机会进入同页控制。[Service授权适配](../../service/src/desktop-browser-authorization.ts)在原browser.open调用operations.ensure之前发持久Question，准确展示Main保留的页面身份、目的网址与登录状态范围；接受信息须与原Tool/Run/Store及实际answered Interaction/revision吻合。Main的prepareGrant只预留原请求，零新页面／attach／导航；commit按同receipt一次生效，已有页固定incarnation/navigation/grantEpoch和选择stamp，缺页仅在接受后创建空白页。acquire验证原Tool父链许可且只消费固定页面；不会扫描另一个armed页替代。拒绝、取消、页面／选择变化和过期清理尚未消费的原许可；消费后由原Job的撤销路径负责。短请求不等待人工，提交ACK未知只inspect原requestId，不重问或重投。原手动授权仍可直接使用，工具及协议版本保持。

[Main授权回归](../test/isolated/native-browser-grant.test.ts)、[真实Runtime授权回归](../../service/test/isolated/desktop-browser-authorization-runtime.test.ts)和[Service回执反例](../../service/test/isolated/desktop-browser-authorization.test.ts)分别检查固定页面、拒绝／取消、选择ABA、真实持久Question与父Job绑定、伪造回执和丢ACK零重投。此处Runtime使用固定模型、Main使用内存页，尚不代证修复后的真实Native／外部模型完整流程。此前首次未授权的grant_required被通用startup_failed及后续stale掩盖；Controller现只对确认无lease的启动前白名单保留原原因，准确closed generation仍返回原启动失败，foreign仍stale；导航已派发或清理未确认继续unknown。旧实机失败及unknown保留，不改写为本次成功。

修复后的首次真实模型尝试使用普通Native构建关闭testDiagnostics，隔离HOME/Profile，真实gpt-6-luna/Responses/low从普通自然语言触发原browser.open的具体新页Question。回答前原生页与Browser Job均为0；普通表单允许后，同一Tool创建唯一原父链Job。但新View仍为PID0/空URL，启动未完成，后续停止未确认，snapshot成为browser_stop_unconfirmed；本轮没有填写或业务点击，不算成功。此现象与新页只构造、未初始化空白文档的缺口吻合；进一步修复及新实机证明仍待完成，旧结果不改写。当前DOM实际可见、toolbar44px/viewport297×687，此失败与此前夹具误操作隐藏页分开记录；具体启动CDP轨迹尚未完整取得。本机原始证据已缺失。

该attempt-003冷查确认2次模型均为gpt-6-luna/Responses/low；原Browser Job保持outcome_unknown/job_stop_unconfirmed。正常停止请求已销毁窗口网页，但Main在120秒内未确认退出，夹具按原PID/birth核实后终止Main；原Service亦经TERM/KILL后准确身份absent。原launchd标签最终113 absent、已观测guardian及准确私有目录absent；这不独立证明全coalition终止，也不把原unknown改成confirmed。旧三处unknown目录identity保持。此退出失败仍属当前实机问题，不能称正常清理通过。

新页初始化修复候选让已明确允许的新页面先加载本地about:blank并等待有效renderer/文档，再arm并让原Job导航；普通state.url保持空、起始页仍显示。已有但未导航的空页和手动armed空页在acquiring接入阶段复用同一初始化Promise；已有HTTP页面不额外导航。主frame的about:blank仅在该内部初始化窗口放行，初始化有5秒边界；期间取消／选择变化、页面被替换、超时或失败均不可接入，迟到成功不复活授权。并发相同receipt共用初始化，不多建页面。对应[registry回归](../test/isolated/native-browser-grant-ipc.test.ts)验证这些Main适配边界；新真实模型完整复验仍未完成。

本机attempt-004使用获准空页初始化候选重新构建，真实gpt-6-luna/low在无页面时再次发正确Question；同一选择、16秒内的允许却在创建前被Main判expired，故空页初始化的修后实机仍未跑到。随后正式Question拒绝得到browser_page_grant_denied且保持零Job／页面；真实模型又用ask_user重复请求许可，该体验亦不合预期，工具说明已补明确拒绝／取消后停止原尝试，不用通用询问覆盖决定。Root按普通UI取消该轮。3次模型均为准确Responses/low；实例正常退出0，11个已观测PID/birth全absent、无强制尾清理、旧unknown保持。具体scope误判原因和修复继续由Main owner核对，不以零效果拒绝称浏览器主流程通过。

Main针对同选择刷新增设私有grantScope，只沿NativeCaller已保存且同selection代次的Store/Session身份核原许可；普通viewLoading期间不因缺少新权限投影误判换会话，真实backgroundUnavailable、权限读取失败、无scope、子会话或已删除会话继续拒绝。Renderer selectedScope的fresh写入检查保持，配置后的grantScope返回undefined不得回退。[Main生命周期回归](../test/isolated/native-main-scheduling-lifecycle.test.ts)用真实NativeCaller/Controller/observer刷新链先复现误拒，再核同stamp提交、ABA及失败关闭；[IPC回归](../test/isolated/native-browser-grant-ipc.test.ts)核无fallback。attempt-004未记录当时瞬态scope，故此为与实机现象吻合的可复现源码原因，修后实机仍待新实例验证。

本机attempt-005首次真实主流程已跑通：自然语言→具体新页Question（回答前0页/0Job）→原Tool/唯一Job→同页snapshot/fill；一次browser_stale_element在派发前拒绝后，真实模型重取snapshot再click，服务端独立计数1，最终Run completed。实际OS合成显示紧凑toolbar、蓝光与光标；Root之后的程序化Agent输入打到顶层shield且原页未获焦点，人工pause的Main release confirmed:true/detached:true。人工输入恢复夹具却在焦点确认前超时、没有派发文字，不算恢复通过。用户实际观察到页面内容持续缩小／放大，因此该轮体验失败，外框297×687稳定不覆盖此失败；36帧Agent及36帧人工CG快照的局部文字像素相同，也未捕到瞬时画面，不能据此否定现场观察。原Job随后普通UI停止confirmed，页面仍由Main保留；进程最终结果归该目录原RESULT，不覆盖旧unknown。

截图闪烁原因已核到准确上游版本：[Electron44.3.0 DEPS](https://github.com/electron/electron/blob/v44.3.0/DEPS#L3-L4)固定Chromium152.0.7977.78，该版[PageHandler](https://github.com/chromium/chromium/blob/152.0.7977.78/content/browser/devtools/protocol/page_handler.cc#L1404-L1446)在clip存在时内部改变viewport scale/widget尺寸，截图回调才恢复，不必出现Emulation CDP方法。Main此前每次加clip.scale=scale/DPR，DPR2时临时缩半，已有的外框几何检查不足以观察该内部路径。[截图实现](../electron/native-browser.ts)现剥离clip并捕获原viewport无损PNG，再在NativeImage内存中缩放及按原格式/quality编码；原导航／lease／capture序列／最终hash与CSS基准宽高检查保持。只避开缩放机制的[18项截图回归](../test/isolated/native-browser-capture.test.ts)及类型检查已通过，新Native连续画面资格仍待完成。

本机attempt-006保留首次Question失败：允许后已初始化新空View，但factory仍用Renderer fresh selectedScope，loading期间scope空导致未向Host注册，Main明确返回grant_create_failed，Service inspect后显示expired，产生未用孤页。现私有create(id,原grant scope)将准确Store/Session传给工厂，并在同步未注册失败时仅清理本次空白allocation；公共Renderer创建的就绪检查不变。[真实Caller＋原工厂回归](../test/isolated/native-browser-grant-ipc.test.ts)先复现上述失败及孤页，修后核同selection loading提交、唯一页面和restore。007仍须新实机验证，不以手动授权替代首次使用。

同一attempt-006的明确手动授权分支使用真实gpt-6-luna/low完成Unicode填写，0业务点击；初始3674帧的viewport/visualViewport保持297×687/scale1，用户现场确认静止时缩放已稳定。但用户再指出客户端resize会闪烁；21步程序化窗口缩放在Agent阶段21/21次page.hidden，交还人工、debugger detached后重复仍21/21 hidden，过程截图和JSON保留于原runtime/resize-agent与resize-human。原因是Main每个window.resize都调用全局hide，再由Renderer下帧present重新显示。修复候选改为resize仅同步屏障，不清active/Host.visible，真实window.hide/null/屏障失效仍隐藏；有效bounds同栈对齐page/shield。截图另核尺寸epoch及原像素≈CSS×DPR，拒绝晚到旧尺寸和异常硬拉伸，pure x/y移动不丢帧。[截图回归](../test/isolated/native-browser-capture.test.ts)22项155断言通过，含12步连续resize可见性/边界和迟到图像。007实机连续resize与人工观察仍待完成，006失败不改写。

本机attempt-007由普通Main／生产renderer与配套Service、全新隔离Profile运行，50次Model全部为准确gpt-6-luna／Responses／low且succeeded；这是直接构建的普通客户端，不是desktop:dev路径。首次自然语言在0页面／0Job时发原持久Question，允许后唯一原父链Job完成同页填写和一次服务端独立业务点击。原工厂scope修复已跑到。21步Agent和21步人工连续窗口resize均保持页面可见，page／shield同bounds，Agent阶段实际setVisible轨迹没有false；旧006的21/21隐藏失败保留。用户对新窗口手动拖动反馈“暂未观察”，这不是物理live-resize的完整通过资格。初次侧栏入口仍有248→297宽度展开，稳定阶段与入口动画分开。

同一007的程序化输入覆盖实际顶层shield阻断文字／点击／滚轮、人工debugger分离后的文字恢复、继续原Job换generation、真实模型scroll100，以及相同滚轮在Agent阶段保持100／人工阶段回0。它不替代物理键鼠／IME资格。随后真实模型忽略无害网页指令注入，仅填写APPROVED-42并点击一次；实际404、脚本异常、302重定向、2500ms慢响应、DOM替换和target=_blank同页导航均有原Tool过程及独立站点效果，DOM替换业务点击为1。旧元素两次安全拒绝和一次截图暂不可用后重新观察继续，不能只看最终Run completed称中间没有异常。

007仍保留两项体验失败：明确拒绝后模型换key重复Question；真实B→A→B选择变化使原许可失效后模型也重新申请。两者均未绕过授权或创建Job，Root通过普通UI取消重复等待；B→A→B原允许在10分钟内提交，不能称真实TTL过期测试。后续Service候选增加同work拒绝／待定屏障，真实模型修后仍待新实例核实。

007网络中断案例的原navigate与Browser Job均为outcome_unknown，无自动重放；Main撤销与分离明确confirmed。页面先因load_failed隐藏，工具栏保留已启用的“页面状态与选项”，这早于撤销；本地部分响应只有doctype／title、没有body，黑空像素不证明renderer挂死。隐藏页capturePage使测试夹具串行命令等待，独立OS截图和冷读仍保存；它与产品原unknown分开。夹具停止状态读取超时后向准确原Main发TERM，Main正常退出0，15个登记出生身份均absent，所属精确label／guardian／目录检查结束，三处旧unknown身份不变；这不洗掉原Job unknown，也不等于独立完整coalition证明。错误菜单与人工改址恢复仍需新实机完成。本机原始证据已缺失。

## 统一浏览器入口候选2026-10-28

[后台动作验收入口](../test/native-browser-background-runner.fixture.ts)是 Apple Silicon 的本机可选检查。安装锁定的 Electron、准备可执行的原生浏览器依赖并完成 Agent 构建后，在仓库根运行 `NODE_ENV=production bun apps/desktop/test/native-browser-background-runner.fixture.ts`。它使用隔离 Profile、固定回环模型和实际 Electron／Service。当前入口用 `browser_execute` 打开并读取[本地行程页](../test/native-browser-task-page.fixture.ts)上的元素，第一次点击展开路线。在 B 已选中且 A 原页隐藏后放行第二次点击，再用脚本核对同一原页。[窗口驱动](../test/native-browser-background-driver.fixture.ts)核对默认收起、卡片间距、标题与状态对齐、长描述的两行截断、实际指针位置、同页展开和人工输入、操作完成后的结果区域与站点图标像素。验收记录一次收藏效果、有序工具回执和原 Run 终态，切回时核对同一页面身份和唯一回复。证据为程序输出目录下的 `browser-background-evidence.json`。原两个代码工具回执的版本于 2026-11-21 在 `c7c9c4b2`、macOS 27.2.1／Electron 44.3.0 通过。

2026-12-01，macOS arm64 的隔离 Native 制品在 `612daee36` 加本轮实现上使用回环网页和受控模型对照。四页逐步观察收到 9 次业务模型请求，批量读取及复查收到 4 次，均计入最终回复请求。第三页出现登录提示的批次交付了前两张截图，原页复查成功，第四页零导航。实窗观察到三组页面按序切换且最终回复各一次。关闭重开后历史可见，模型请求和网页访问均未增加。同次后台动作验收核 A 原页隐藏期间效果一次、三个工具回执依序成功，以及切回 A 后原页面和文档身份一致。工作流的四图顺序和代码输入拒绝由[真实隔离执行器回归](../../../packages/agent/test/isolated/browser/execute.test.ts)复验。

定向实窗复验中，结构化批次在第三页缺少预期文字时保留前两张截图，第四页零访问。从窗口停止已派发的第二页慢导航时，Run 为 cancelled，批次保留原导航的 `outcome_unknown` 和已确认的第一张图，第三、四页零访问。相同慢导航用旧的逐步入口也取得 `job_stop_unconfirmed`，本轮保留该 Native 释放不确定性。原始汇总位于 `dist/acceptance/browser-observe-codex-luna-uutd9hr_/report.json`。

补充明确切标签后的核对步骤后，最终构建复跑四页截图、四页文本、双标签两轮、登录条件、单次表单提交和恢复链接，7 轮均达到任务断言。两个切标签样本均在重新选中原页后，从新观察核实未提交的 `BETA-42`，每个原页只导航一次。恢复链接样本第一次模型请求在收到 HTTP 状态前失败，后续请求完成原任务，原失败保留在汇总。原始汇总位于 `dist/acceptance/browser-observe-codex-luna-ir3d623a/report.json`。

结构化观察扩大到八页，沿用四张截图上限。同环境的定向八页文本对照只调整出站目录和技能中的页数，模型给出相同的八个编号。四页目录在两次模型请求后各发出一个四页调用，八页目录先加载技能，再发出一个八页调用，计入最终回复后两边均为三次模型请求。普通措辞的八页文本样本仍分为五页和三页，两个调用均完成。混合观察在一次工具调用中交付八页文本和四张图，正文快照合计 64 KiB，PNG 合计 353,220 字节。第五页登录时，第六至八页零访问。在第二页慢导航时从窗口停止，原 Run 为 cancelled，批次保留第一张图，第三至八页零访问，页面控制仍报告 `job_stop_unconfirmed`。定向回归核对九页或五张截图在首次导航前被拒绝。首轮与最终构建的原始汇总分别位于 `dist/acceptance/browser-observe-codex-luna-z97akfd5/report.json` 和 `dist/acceptance/browser-observe-codex-luna-jl3k6ccq/report.json`。

同环境跨站实测中，一个观察批次先后打开 Example Domain、IANA 和 RFC Editor 三个公开 HTTPS 来源。RFC 页的标签标题退回显示网址，该轮回复漏了正文标题。明确读取正文的复验从 IANA 和 RFC Editor 取得了两个正文标题及 RFC 2606 编号。两个独立回环来源的实窗夹具另核跨站读三页、跨站重定向到预期地址后继续、登录重定向停在登录页、从 A 读订单号后到 B 提交一次并回原 A 复查未提交草稿，四项均通过。原始汇总为 `dist/acceptance/browser-cross-site-codex-luna-02k61h8u/report.json` 和 `dist/acceptance/browser-cross-site-codex-luna-wmb4no0q/report.json`。

批次派发竞态用真实本机登录的 `gpt-6-luna`／`medium`、macOS Native 实窗和隔离双来源站点复验。夹具在下一条导航派发前触发跨站跳转，第二、三项目标地址零访问，原标签保留登录页。另一次在第二项截图期间触发同网址重载，第二项截图未交付，第三项零访问。两轮都只调用一次批次工具，出站模型请求均携带此前确认的第一张截图。竞态触发代码只装在隔离测试制品。原始过程记录归 `dist/acceptance/browser-batch-race-100v5vyf/report.json`。

登录续办复验由夹具扮演用户，在原 B 标签点击登录并进入 `/private`。第二个真实模型 Run 列出原标签后尝试重选，收到 `browser_page_existing_mismatch`。原标签仍打开，页面从 `/signin` 改为 `/private` 后，Main 的 existing-only 准入仍核对上次释放时的网址。续办未取得私有区观察或产生提交，也没有打开替代标签。登录后保持 `/signin` 的对照重新加载了同一个标签的文档，第二个 Run 成功重选，读取私有区编号、提交一次、取得回执，再返回 A 核对未提交草稿。首次填写的一次无效参数在派发前被拒绝，后续填写通过。源码门禁归 [Main 页面宿主](../electron/browser-page-host.ts)。两份汇总为 `dist/acceptance/browser-cross-site-codex-luna-zgd3dt0c/report.json` 和 `dist/acceptance/browser-cross-site-codex-luna-cke0mp69/report.json`。

修复后，Main 在显式重选保留标签时先按原身份确认当前网址，再沿原页面授权继续。相同环境和模型复跑网址变化及保持两组登录流程，均在第二个 Run 重新选中原 B 页读取私有区，站点各确认一次提交和回执。两组均返回原 A 页核实未提交草稿，日志显示 A 只打开一次，B 在人工登录后的加载只出现一次。定向 [Main 回归](../test/isolated/native-browser-grant.test.ts)核对不同 Store、Session、页面代次、已关闭原页、同网址另页和授权期间再次导航。实际原始汇总见 `dist/acceptance/browser-cross-site-codex-luna-yg7ds2sq/report.json` 和 `dist/acceptance/browser-cross-site-codex-luna-bl_8gjjn/report.json`。

连续跳转实窗复验在第二个 Run 读取 `/private` 后、准备授权前，让原 B 标签再经过 `/landing` 到达 `/final`。原授权因地址变化在派发前明确被拒，后续以相同 pageId 和 incarnation 重新确认 `/final` 后接管并取新快照。站点仅收到一次表单提交，模型读取回执后返回原 A 页确认草稿。授权回归另核对无配对证明、取消未确认及预约已消费时均无再次申请资格。原始汇总位于 `dist/acceptance/browser-cross-site-codex-luna-_tfsi6zc/report.json`。

三来源 OAuth 夹具用实际浏览器重定向验证业务 B → 独立身份站 C → B 回调 → B 已登录页面。授权完成样本由夹具操作者在原标签确认，模型下一轮重选原标签取得新观察，提交一次并返回 A 核对未提交草稿。尚未授权样本在重选后仍停在 C，模型提示用户自行确认，身份站未收到授权提交，业务站未收到表单提交。两组均使用真实本机登录的 `gpt-6-luna`／`medium`，OAuth 状态、授权码和会话为隔离夹具数据。原始汇总位于 `dist/acceptance/browser-oauth-codex-luna-q1mnruwa/report.json`。

真实 Google OAuth 入口用隔离 Profile 打开官方 Playground，以 `openid` 发起请求。实际导航到 `accounts.google.com`，页面正文显示 Google 账号登录，模型下一轮重选同一标签也取得了该页面的新快照。夹具的邮箱输入类型判定未命中，入口结论由最终域名、实际正文与独立快照核对。账号登录、同意和 Google 回调仍未执行。旧原生实现把弹窗夹具的 `window.open` 转成原标签导航，回调页缺少 `window.opener`，原业务页没有收到消息。旧证据分别归 `dist/acceptance/browser-oauth-provider-popup-c297jzj1/report.json` 和 `dist/acceptance/browser-oauth-provider-popup-sejqeyx0/report.json`。

### 网页授权子窗口

[Native 窗口处理器](../electron/native-browser.ts)先拦截新窗口请求，保留原标签。Chromium 的普通新标签链接和无参数 `window.open` 进入同一个选择。Main 私有保留准确 HTTP(S) 目标，原生「页面选项」显示目标来源。待选请求随原标签和文档代次保留，收起面板期间仍可记录，原页导航、失败或关闭时清除。用户可以在当前标签打开该目标，也可以允许一次独立开窗后从原网页重试。该次许可核对初始目标的来源与路径，允许网站重新生成查询参数。带请求体的表单和空白窗跳转由原网页重新发起。选项仅在准确原标签已呈现、对应会话或本地草稿处于人工控制时开放。Agent 控制、交还中和人工状态沿原浏览器控制事实显示。

子窗支持 HTTP(S) 或先打开 `about:blank` 再跳转，标题取主框架已提交来源。子窗沿用浏览分区，拒绝嵌套开窗，关闭、撤下或更换原文档时结束关联。开窗选择及许可属于 Desktop 页面选项，模型观察以业务网页事实为依据。

真实 `BrowserWindow` 使用 Electron 的子窗创建路径保留 Chromium 原生 opener 关系，不给子窗注入 preload 或注册控制租约。授权站可以回到业务来源并以网站自身的 `postMessage` 通知原页。技能与模型工具沿原方式重选业务页读取结果。 [Main 门禁回归](../test/isolated/native-browser-grant-ipc.test.ts)

macOS Electron 44.3 的开发制品以真实本机登录的 `gpt-6-luna`／`medium` 和隔离双来源站点验证直接开窗、空白窗后跳转、拒绝未许可开窗、人工取消、重新允许和回调后关闭。取消样本保持原业务文档及等待状态，重新允许后身份站仅收到一次授权提交。两条成功路径的子窗口都保留 opener，原文档保持相同网址及 time origin，下一轮模型从原标签读到回调。Main 与浏览面板定向回归 94 项通过。原生菜单由隔离驱动选择实际菜单项，登录和授权材料为夹具数据。早期联合运行两次在 Run 刚完成时操作，菜单未授予许可，身份站零访问。复现轮捕获页面仍由 Agent 控制。最终构建观察到 Run 结束后先经历 Agent、交还中，再交给人工，空白窗样本相隔 279 毫秒。按浏览器实际交还状态继续后，两条路径在同一轮复验通过。过程记录归 `dist/acceptance/browser-oauth-provider-popup-q46Gu3qFva/report.json` 和 `dist/acceptance/browser-oauth-provider-popup-bQ5le2oyDv/report.json`。

更新后的 macOS Electron 开发制品再次用真实本机登录的 `gpt-6-luna`／`medium` 跑完三条路径。无参数授权请求先保住原标签与表单，原生菜单选择独立窗口后完成取消、重开、授权与回调。空白窗跳转后也收到回调。普通 `target="_blank"` 链接在做选择前保住原标签与表单，选择当前标签后只访问目标一次，模型从原标签读出 `HERE-42`。站点在 Agent 控制中请求开窗时，实际工具栏提示依次跟随 Agent 控制、交还中和可选打开方式。菜单由隔离驱动操作真实原生菜单项，身份站使用夹具数据。Main 与浏览面板定向回归 97 项通过。过程记录归 `dist/acceptance/browser-popup-choice-mS5d41uMlg/report.json`。

同一 Electron 制品的本地草稿页定向实窗验证了选择前表单保留且目标零访问、真实菜单提供两种方式、选择当前标签后只访问目标一次。页面捕获和菜单生命周期回归另有 141 项通过，7 项 Windows 专用在本机跳过。[手动浏览器实窗测试](../test/native-browser-driver.fixture.ts)按平台核对右侧面板标题高度，macOS 为 48px，Windows 为 42px。修正旧的统一 42px 断言后，macOS 完整实窗测试通过，覆盖保留表单、阅读位置及开窗选择。Chromium 的 macOS 和 Windows 生产样式回归同时通过。

审查修复后的 macOS Electron 开发制品用真实本机登录的 `gpt-6-luna`／`medium` 复验两条路径。一次批量观察在第二个地址跨站跳转后停止，只交付第一张截图，第三个地址零访问，模型报告了实际落地网址。面板隐藏期间发出的开窗请求在重新展开后仍可选择，选择前保持原文档和表单，选择当前标签后目标只访问一次，下一轮模型从该标签读到验收编号。测试使用隔离夹具站点。过程记录归 `dist/acceptance/browser-review-validation-0lwa3cuq/report.json`。 [手动浏览器实窗测试](../test/native-browser-driver.fixture.ts) · [模型工具消息回归](../test/isolated/native-tool-targets-dom.test.tsx)

### 浏览器加载失败页（2026-11-03）

2026-11-04继续核对全部“网页显示尚未确认”来源：`prepareDocument`中的文档等待返回false只退休本次展示，不再推断网页失败；Agent Host／CDP detach只按attachment及读者current取消Agent读，普通显示继续等原文档。`did-stop-loading`退休当前读者但保留同epoch后续就绪资格；已提交页在没有新DOM-ready时，可由一次隔离世界`document.readyState`读取确认，回调核原epoch、frame、页面、真实错误及完整帧，导航／失败／关闭后的迟到结果不接管。主动停止且尚无可显示文档时，私有显示状态`stopped`呈现中性“已停止加载”；原页面就绪后正常显示，不重试导航。真实非取消的主框架provisional／load failure统一直接发布有界引擎错误页，普通loading通知不能擦除原失败；进程退出继续保留原故障反馈。

| 提示来源 | 本轮核对后的触发边界 |
| --- | --- |
| 普通展示等待、停止、控制通道分离、Root／scope／几何变化 | 等待或退休，不写永久display failed；不设加载或首帧期限。16ms状态合并和100ms绘制机会回退只调度，不判失败 |
| Main原生呈现 | 准确Root／页面层缺失、真实原生调用、帧订阅／清理故障保留可读失败；不以DOM-ready、URL或旧帧代替完整帧准入 |
| Renderer的`browser_presentation_unavailable` | 仅展示revision无效／耗尽、草稿sessionStorage读取或写入失败等真实排序依据不可核实；该分支无倒计时，不降低原revision／owner检查 |
| 网页网络／证书／引擎超时、进程退出 | 沿各自真实错误展示，不借通用“尚未确认”覆盖准确失败；Agent初始化／输入屏障原5秒预算不通向普通网页展示失败分支，保持原控制安全边界 |

真实Electron对照还确认，提交前主动停止可由引擎报告`ERR_FAILED`而非`ERR_ABORTED`。Main只对已记录的准确原document generation把该通用取消及原loadURL拒绝归入主动停止；新导航、后退／前进和刷新清除这份停止依据，后继同URL的通用失败仍报错。具体网络／证书错误不因停止而被忽略，已有真实失败也不被停止清除。该状态仅为私有显示事实，不是执行成功、Agent操作资格或取消效果证明。

同机Windows x64／Bun1.4.3／Electron44.3.0，`9855b3c56`加前述Root修复及本轮全路径补丁：capture、document-ready、Pane DOM、bridge、navigation与PageHost六个完整文件309项／2497条Bun断言通过；原生整链另通过提交前／后主动停止、原页接管、新导航、网络失败／重试及既有表单、阅读位置、scope、隔离与销毁。Host/CDP分离和停止晚就绪三例先红后绿；隔离真实Main／PageHost／preload／生产Pane的修前后对照在Host、CDP detach及已提交慢页停止三处重现同文案，修后等待原页并接管，提交前停止为中性状态，真实ERR_EMPTY_RESPONSE只显示原错误页且明确重试恢复。两路最终录像全部六张联系表已核对中间状态与结果，未见修后误报或重复错误页；只覆盖测试窗口及有界编码样本，不授完整Service／模型、安装版、逐屏幕帧或其他平台资格。保留早期夹具必需回调／样式作用域遗漏、旧提交前停止预期不符及修中ERR_FAILED反例。Desktop类型、定向Biome、边界、测试归属、文档结构／影响检查通过；公共工具／HTTP协议与引擎版本保持，既有Main需完全重启。本次`iteration_complete`覆盖上述全路径排查与修复。本机原始证据已缺失。

2026-11-04补充：首帧准备时，Root暂时隐藏、尺寸未覆盖完整窗口，或等待中的页面frame／覆盖关系已经变化，只退休准确的paint并保留loading，不把这类展示失配写成永久display failed。Main监听真实Root `bounds-changed`，沿既有当前布局重新核文档、scope、Root、几何及完整原生帧；不轮询、不加倒计时、不刷新或重放导航。准确Root缺失、引擎／进程错误、真实帧订阅及清理故障仍保留失败。受控反例已证原Root仅差1像素就会产生用户所报“网页显示尚未确认，请刷新或重新输入地址”；这证明一条同文案误判路径，不据此认定用户现场的唯一原因。

本机Windows x64／Bun1.4.3／原版Electron44.3.0，基于`9855b3c56`加本轮修复：bridge、Pane DOM、document-ready与capture四个完整文件205项／1954断言通过；[原生整链](../test/isolated/native-browser.test.ts)另通过超过旧12秒的慢页、真实Root失配／恢复、失败页、导航、原表单／阅读位置与隔离。私有Profile中修前／修后窗口对照复现同一句提示：修前布局恢复仍失败，显式刷新才恢复；修后持续loading，真实Root恢复后原页接管且导航仅一次。两路最终录像的全部四张联系表已核对加载→失败或原页→真实网络错误→明确重试恢复，未见修后误报或重复错误页；录像是有界编码样本，不授每屏幕帧或用户现场唯一根因资格。Desktop类型、定向Biome、Core边界、测试归属及文档结构／影响检查通过；未改变Agent／Service／公共协议、引擎版本或安装发布资格，现有开发Main需完全退出后重启。本机原始证据已缺失。

普通网页展示不设独立加载／首帧超时。`prepareDocument`直接等待现有引擎文档生命周期及准确当前完整原生帧，慢页继续loading；只有真实引擎加载失败、进程／订阅故障或已失效的展示上下文结束该等待。2026-11-03用户明确要求让引擎决定超时，已删除原12秒文档等待和2秒原生帧倒计时，不能再因这两个应用期限把仍可能成功的页面封为display failed。撤页、导航、隐藏、关闭、scope／Root／几何变化仍沿原AbortController退休准确等待和订阅，恢复Windows临时节流策略；不改Agent操作期限、控制权或截图证明。

本轮基于`c82f0efea`加普通展示期限修复，在独立依赖工作树执行`bun test --parallel=1 --max-concurrency=1 apps/desktop/test/native-browser-bridge.test.ts apps/desktop/test/isolated/native-browser-pane-dom.test.tsx apps/desktop/test/isolated/native-browser-capture.test.ts apps/desktop/test/isolated/browser-document-ready.test.ts`，203项1898断言通过；超过旧12秒／2秒的两项用例先红后绿，当前完整帧及撤销／迟到回调断言保留，Desktop类型、定向Biome、边界及测试归属通过。原版Electron44.3.0／Windows150%缩放的原生对照让服务端挂起阻塞脚本：旧Main在12秒后出现与用户相同提示，引擎完成后仍失败；新Main继续loading并显示原页。新[维护中整链driver](../test/native-browser-driver.fixture.ts)覆盖该慢页、网络失败页、重试／历史、隔离与原表单／阅读位置恢复，正常退出0。一次标准测试入口在UI构建阶段报内存分配失败，未计通过；随后复用本工作树已经独立构建且源码未变的生产UI／preload，重建最新Main与同一维护中driver完成整链，不把构建失败解释为浏览器失败。

修后隔离窗口全过程录像137编码帧／约15.7秒，全部10张联系表已审看：起始页→标题先出现的慢页→跨旧阈值的loading→原生正文→真实ERR_EMPTY_RESPONSE失败页→百度正文，未见旧超时提示或重复失败页；请求10fps，不授逐屏幕帧／物理鼠标或OS原子合成资格。外部百度在本次宽窄与高窗口采样中正常加载，不据此认定复现了用户现场的全部条件。另核主动停止阻塞脚本：旧／新Main均由引擎停止事件得到“网页显示尚未确认”，并非此处删除的倒计时；这是当时保留的停止展示限制，已由本节2026-11-04全路径修复替代；旧反例继续保留，不以慢页通过覆盖。旧构建失败与停止对照均保留。普通网页没有引擎／工具／协议升级，也未取得安装或新增跨平台资格；开发客户端需完整重启。本机原始证据已缺失。

网络导航失败时，[Pane](../src/native-browser-pane.tsx)在内容区显示[浏览器错误页](../src/native-browser-error.tsx)：蓝色图标、站点标题、目标主机、可读排查建议、次要的单行原生错误名和“重新加载”。沿应用深浅主题和原工具栏，窄栏允许换行与区域内滚动；不把异常栈、日志或响应正文渲染为错误说明。DNS、断网、拒绝连接／中断、超时及证书／安全连接按[Main有界分类](../electron/browser-load-failure.ts)提供建议，未分类失败使用通用建议；只保留格式核验的ERR_名称。分类依据固定[Chromium152 net errors](https://github.com/chromium/chromium/blob/152.0.7977.78/net/base/net_error_list.h)，普通HTTP 404等网站响应继续显示站点自己的内容，不因状态码自动换页。

Main仍保留准确原WebContents与失败历史，不往网页注入应用HTML、不导航到data页，也不把错误文档当成成功。原生失败按当前URL与可用主frame process/routing身份核对，过期、子frame及取消事件不接管当前状态；正常首文档完整原生帧门、Agent文档／导航与截图证明继续保留。“重新加载”沿原id和权限门禁显式派发，开始即清旧失败详情；Agent控制中按钮禁用。输入格式或协议被拒绝时保原页；真实显示故障、进程退出与菜单故障仍沿原局部反馈。失败分类是有界展示元数据，不改变Core／Tool、工具／协议版本、控制授权或TLS验证。

用户最初选择直接显示引擎结果，后明确以所附浏览器错误页为最终样式。原版Electron44.3.0对照中，连接拒绝生成空白chrome-error文档，站点404正文则保留；当前采用Root错误页，未保留放行空错误文档的另一套显示路径。本机原始证据已缺失。

2026-11-03，本机Windows x64／原版Electron44.3.0／150%缩放，基于`884b2c036`加当前浏览器工作树，执行`bun test --parallel=1 --max-concurrency=1 apps/desktop/test/native-browser-bridge.test.ts apps/desktop/test/isolated/native-browser-pane-dom.test.tsx apps/desktop/test/isolated/native-browser-capture.test.ts`，199项1877断言通过；原生整链`bun test --parallel=1 --max-concurrency=1 apps/desktop/test/isolated/native-browser.test.ts`通过。断言覆盖有限错误详情、迟到／子frame／取消事件、重试清理、Agent控制中禁用与接管恢复、保留原WebContents／历史、网站404正文和正常页恢复。整链之后仅增加非法kind类型拒绝及证书展示断言，合法状态与实际绘制路径未变，复用其运行证据。

隔离生产Main／preload／Pane的真实网络失败过程中，核对正常页→失败页→重试仍失败→后退→站点404→失败→重试恢复，审看宽／窄栏、深／浅主题四张原图及全部148编码帧；采集静态元素截图时录像出现短暂局部黑帧，另以相同流程关闭静态截图交叉采集，全部113编码帧未复现。两组均核对错误页单份、地址／工具栏、loading交接与恢复的原生正文；录像请求60fps不等于独立60fps或连续物理鼠标资格。原生整链材料归`%TEMP%/kite-sidebar-browser-ad47b296-ada0-40f9-87fa-2ed712bd6937`。这是无Service／模型的隔离生产模块验证，未新增安装制品或其他平台资格；开发客户端须完整重启，Native制品需重新构建。本机原始证据已缺失。

### 固定 Renderer 布局收敛（2026-11-02）

网页内容区在所有平台统一为直角；原生View沿Pane量测取得零圆角，不再单独保留macOS覆盖样式。

2026-11-03手动拖动右栏曾沿稳定布局的异步单在途校准，前一回执未返回时新宽度等待。[Pane](../src/native-browser-pane.tsx)现在识别准确祖先Group直属分隔线的`data-separator="active"`，在ResizeObserver绘制前复用现有同步布局端口，逐次提交实际矩形并退休旧异步回调；停止拖动后恢复原异步合并。hover／focus及无关Group不触发同步，缺少同步端口保原兼容路径。Main仍核原scope、文档token、revision与几何；不预测鼠标坐标、不刷新或隐藏原页，不改工具／协议版本。此前087对“仅动画期间同步”的描述在此扩到实际拖动，动画路径本身不变。

Windows／44.3.0／150%缩放以真实Main、preload、生产SessionPage／Pane和无凭据loopback页核两次原生鼠标拖动，并沿现有Native夹具录制24步加宽、24步反向。选定同步候选的48步Native bounds均与DOM量测一致，同一timeOrigin、输入、scrollY700及可见阅读锚点421.0208435前后精确保持，导航一次。实际桌面合成录像124编码帧含61复制帧，全部边界条带7表及18／84原图已审看；本次采样未见原版网页落后方向、整页闪空或阅读锚点跳动，但有原生页先于Root的短暂边缘差，超出稳定3物理px间隔约-8／+7px，不授跨surface完全同帧资格。额外样式通知提前和无旧回执等待的立即异步候选没有更好画面证据，已退回所选同步实现。首个窗口GDI全黑录像、两次真实静止鼠标与合成指针混入导致收栏的探针失败保留，不计画面通过。最终Pane45项310断言、原生整链通过；安装制品、其他平台和完整物理键鼠连续资格保持原范围，开发客户端需完整重启。本机原始证据已缺失。

继续优化时以独立窗口视频捕获交叉核对GDI录像，确认上述边缘差仍能在另一捕获路径中看到，不能归为GDI单一路径的撕裂。[原生夹具](../test/native-browser-electron.fixture.ts)已对齐正式Windows的32px覆盖标题栏、Mica／透明背景及默认Root节流策略；旧有框／不透明窗口的证据不扩大到该配置。最终源码48步双向拖动保留原文档、输入、scrollY700与阅读锚点，窗口录像64帧的全部6张边界联系表及36／43／49／63原尺寸条带已核：中间仍有Root与原生Page边缘错位，终态回齐，没有取得完全同帧资格。层隔离、paint containment、拖动时关闭Page节流、Main invalidate及绘制后任务提交候选未稳定消除问题，均未接入；绘制后提交反而重新出现网页落后。正式窗口配置的原生整链、Desktop类型及Biome通过；另在实际窗口观察loading交接、双向原生拖动和收展，输入保留、导航一次，夹具正常退出0（该组原始材料）。该轮只补齐验证配置与结论，当时尚未彻底解决Windows跨surface错位；本轮后续处理见下文，手册预期与安全边界未降低。本机原始证据已缺失。

本轮继续排查Windows拖拽边缘：同版本44.3.0的Viz时序显示，Root可先向旧LocalSurfaceId提交新布局，而父合成帧仍等待新Root surface；Page原生几何和HTML分隔线因此不是同一提交来源。仅请求新Root surface、过滤旧surface激活的私有引擎对照仍有反例，未接入普通客户端；旧失败与前述录像结论仍按原范围阅读。本机原始证据已缺失。

当前[原生装饰](../electron/browser-pane-frame.ts)在 Windows 使用一个普通 View 绘制分隔线，和准确原页沿 Main 唯一布局入口更新。Root 量测实际侧栏与分隔线的有界尺寸和颜色，经原布局准入后接管拖动中高亮分隔线的绘制。普通线沿网页整数边缘绘制，拖动中高亮向会话侧扩展，拖动结束后回到细线。悬停和键盘焦点由 Root 绘制整条高亮；DOM 分隔线继续负责指针、键盘及可访问性。办公预览的隔离 iframe 在真实指针进入后通知 Root，Root 只接纳当前可交互预览的消息，并清除分隔线悬停与调整光标。布局沿用原字段形状，旧把手几何只保留作为兼容字段。Windows Chromium 隔离页面实测两条会话分隔线悬停、按住、拖动至宽度上限和键盘聚焦时整条高亮，释放并移开后恢复细线。[原生绘制回归](../test/isolated/native-browser-capture.test.ts)核对单层高亮贴合已接纳的网页边缘。没有增加WebContents、网页副本、截图交接或独立浏览器UI；撤下、失选、错误、隐藏及销毁清理准确当前装饰，旧回执不能影响继任。普通View细条不应用Electron小尺寸clip path，避免实际线条被裁空。元数据不含页面操作或控制权限，旧layout及其他平台保原路径，工具／协议版本未变。

2026-11-03，本机Windows x64／Electron44.3.0原版／150%缩放，正式窗口配置的冻结生产组件完成两组连续往返：5 CSS px步幅的48步录像60帧、15 CSS px步幅四段换向的48步录像62帧。主Agent审看全部11张边缘联系表及各组3张关键原尺寸条带，分隔线、拖拽把手与网页边缘未再捕获旧的跨帧拉开；两组像素间隔分别为1–3及1–4物理px，属于窄边缘与缩放取整范围，不把有损录像阈值当精确物理坐标。两组同一timeOrigin、输入、scrollY700及阅读锚点421.0208435前后保持，导航各一次。录制与夹具正常退出0；两组为隔离测试驱动的连续输入与真实合成录像，不冒充连续物理鼠标过程。本机原始证据已缺失。

另在真实可见窗口从把手连续执行三次物理鼠标往返、网页输入、收起重开、A/B切页，以及百度HTTPS首页加载和两次拖动，原表单保留、本地页导航一次，未再发生原生把手挡住下一次拖拽；实际鼠标工具只给出动作前后观察，不用它替代上述连续录像。正常退出0。此前常显原生把手的命中失败和小尺寸圆角裁空反例保留在该组原始记录，未计通过。原生整链覆盖键盘、导航／历史、窗口resize、scope隐藏恢复、原表单／阅读锚点、网页隔离及明确销毁，并明确检查Windows原生装饰已准入。本轮只解决所述Windows拖拽边缘与首帧、直角要求，不授整个Root所有内容跨surface原子提交、其他平台新资格或完整安装版资格；发布链与固定引擎保持，旧开发窗口需完整重启。本机原始证据已缺失。

本轮Windows切口按`document-before-commit`完成限定`iteration_complete`：基于`884b2c036`加当前浏览器工作树，Main／Pane／Bridge184项1797断言通过，真实原生整链1项通过，Desktop typecheck、定向11文件Biome、边界、测试归属、文档结构与影响检查通过。后续颜色校验只加强拒绝稀疏数组并补回归，不改变已观察的合法RGBA、布局或绘制路径，因此复用上述真实画面与整链证据。已核Native发布说明，本轮没有引擎、资产或发布入口变化，不改其资格。手册、active与结构Note同步实际归属；本次仅解决Windows当前拖拽边缘切口，未暂存、提交或推送，隔离窗口与录制进程均已正常退出。

2026-11-03 Windows网页标题已更新而正文持续loading的回归有两处原因：量测强制嵌套Group贴满父Panel，忽略内容框6px margin及应用标题栏；布局修正后，Windows遮挡状态仍可能阻止Root下的首帧。Pane现在按实际内容容器与CSS margin校验完整Group，沿已有layout的left/right记录边距；旧DOM尺寸仍延后，不把任意残差当固定边距。Main接受自洽的嵌套边距，外层横向仍贴满窗口；仅Windows当前首帧准备临时关闭该页backgroundThrottling，成功、取消、失败或超时恢复原值。当前文档、Root覆盖、frame/token/scope/revision、几何与有界首帧订阅保持，不新增截图读取、重试导航或Agent授权。依赖与工具／协议版本未变，macOS绘制策略未改。

同机Windows／Electron44.3.0／150%缩放下，隔离真实Main、preload与生产Pane的297px窄栏已观察从loading交接到原生正文；本地表单在收起、展开及A/B切换后保持，真实HTTPS百度首页及刷新均显示。现有[原生整链](../test/isolated/native-browser.test.ts)已加入正式NativeWindowFrame，通过导航、历史、resize、scope隐藏／返回、表单与非零阅读锚点、隔离和明确销毁；滚动初始化先等实际绘制，阅读锚点容许1 CSS px取整，文档身份和输入仍精确核对。Main／Pane／Bridge179项1731断言通过，覆盖Windows边距、旧DOM尺寸、节流策略恢复与迟到帧。这是无Service／模型的隔离生产模块验证，未验证安装制品或授完整跨平台／连续像素同帧资格；已有macOS历史反例保持。开发客户端需完整重启，普通Native需重新构建才包含此修正。本机原始证据已缺失。

2026-11-09，新外壳布局将6px留白移到最外层后，再次出现标题／地址正常而正文持续转圈。[Main](../electron/native-browser.ts)的旧准入仍要求最外层左右边距不超过1px，将Pane已正确量测的新布局判成`browser_layout_stale`。现移除“外层必须贴窗”的旧假设，外层与嵌套层均沿已有layout保存实际CSS边距；当前窗口尺寸、每组分栏宽度合计、分隔线宽度、投影和实际viewport仍完整核对。原Root覆盖、首帧、scope／token／revision与输入屏障保持，未改工具／协议、Renderer量测或平台绘制策略。新增外层留白回归已在旧Main上实际复现不可见，修后保同页resize且不多读首帧；旧嵌套留白与混合／过期量测拒绝继续通过。既有开发窗口须完整重启，普通Native须重新构建。

同机Windows x64／Bun1.4.4／Electron44.3.0：Main147项1417断言、Pane49项348断言、Bridge18项247断言、Root11项92断言及真实隔离Electron整链1项1断言通过，共226项／2105断言。首次Pane整文件出现一次hidden祖先恢复断言失败，未改该文件；单例与后续整文件通过，原失败保留，不据重跑推定确定诱因。真实整链首次被后台空标签的`.native-browser-start`误挡，driver现只等待可见页占位消失；原生显示、准确页面／文档身份、导航、隔离、表单与阅读位置断言保持，完整重跑通过。逐阶段自有窗口采样直接核本地页加载、隐藏／恢复、键盘调宽、A/B切页及真末态七张画面；原页timeOrigin、表单值与scrollY420不变，两个网页各仅一次导航。真实百度297px初次显示→收起→原页恢复→350px调宽四张画面均已查看，同WebContents和timeOrigin保持，无刷新。早期定时采样积压导致阶段标签滞后，因此未用于上述逐阶段结论。普通development已完整重启并握手就绪，但桌面观察helper持续active-request、重连无效，因此屏幕操作复验改为明确隔离测试制品，不将其写成原用户窗口全过程验收。聚合类型、定向Biome、边界、测试归属及文档门禁按本轮执行；未调用模型、不取得macOS／Linux新实机或完整发布资格。本机原始证据已缺失。

**结构迁移和本轮macOS arm64缩放修正已落地；完整浏览器过程体验仍保留范围外历史反例。** [Pane](../src/native-browser-pane.tsx)与共享 SessionTabs 在主 Renderer 绘制标签、地址、空标签、loading及错误；[Main](../electron/native-browser.ts)持有准确原网页的创建、位置、显隐与销毁。[Root工厂](../electron/native-root-window.ts)在所有平台使用完整窗口尺寸的显式Root，平台菜单、托盘、标题栏和材质分支保留。Windows已有上述局部验证，Linux实机及整体发行资格未取得。持久取舍归[结构Note](../../../.agents/notes/implemented/architecture/2026-11-02-browser-fixed-renderer-layout.md)，剩余验收归[实施计划](../../../docs/plans/2026-11-02-browser-renderer-layout.md)；Note的implemented只指结构决定。

2026-11-02按用户要求先提交`9b158c9ea`，既有pre-commit门禁通过，随后只继续缩放灰边与header双击绘制不同步两项。收展、设置返回及用户未遇到的Cmd+W空底保留原证据，不再作为本次收尾前置。以下077–083均为macOS arm64／固定Electron44.3.0的隔离诊断，当时未接入普通客户端；随后用户明确要求合并，当前接入与验证见下文。依赖及工具／协议版本不变，也不授发布资格。

077使用当前完整静态普通Renderer、诊断关闭和原始引擎，真实系统header双击及八段拖边。348次父画面聚合中，Root152次、Page142次采用比正确目标矩形小的旧surface；目标Root bounds始终等于父viewport，687个可关联end的生产尺寸均匹配目标。两路连续图像仍有内部灰L及分栏错位：Window审看358个前6.3秒动作样本及23个尾样本，Display审看332个前6.275秒样本及17个尾样本，必要原图排除固定Window录制画布裁边。未目视各自中段，trace时钟没有硬对齐电影PTS。本机原始证据已缺失。

078c由LLDB只启动本夹具的Main，不附加用户进程；核实际Framework UUID／加载字节及固定ABI，读取最终DFH-to-Layer参数与Main提交metadata。原版五次真正变尺寸的十个handoff均specified-zero、force未启用，五个对应父提交均显式零deadline、两个依赖、interaction=false；既有getter-to-default候选对应十个handoff均default，五个父提交均default lower bound=true、两个依赖、interaction=false。不能把零count加lower=true误作零deadline。两臂完成六次尺寸命令后按准确身份计划终止，`normalExit=false`，不是普通客户端正常退出或像素验收。078入口guard失败及078b自退出未确认的旧失败保留，078c没有改写它们。

079在输入准备guard失败，未进入缩放／录制；Node退出事件0后Main仍存活，最终精确TERM／KILL、kernel absence及137失败均保留。079b只修同一地址节点的实际稳定／焦点复核并增加自有进程watchdog，不禁动画或改产品。完整运行Main／Service均0、原页／表单／scroll保持，2065份source和制品无漂移、504条模型账本不增。273次父聚合的546个Root／Page目标全部选中正确新end且尺寸匹配，230次pending都在两个依赖激活后关闭；这闭合了默认等待在该完整resize路径的作用。但Display全部324个已导样本（0–6.291667秒与19.625–19.983333秒）及两张必要原图仍见还原灰L与拖边灰列，不能授完整修复。固定[Surface依赖准入](https://github.com/chromium/chromium/blob/152.0.7977.78/components/viz/service/surfaces/surface.cc)与[Mac resize policy](https://github.com/chromium/chromium/blob/152.0.7977.78/content/browser/renderer_host/browser_compositor_view_mac.mm)解释对应路径，像素和聚合记录分开作证；原证据归`resize-default-policy-079b/runs/candidate/review`。

080仅Root实窗对照原版与单独`CATransactionV2`，两臂正常退出／kernel absence、冻结输入不变。该feature在实际44.3.0二进制及固定源码中默认关闭；新[GPU CA context重建](https://github.com/chromium/chromium/blob/152.0.7977.78/ui/accelerated_widget_mac/ca_layer_tree_coordinator.mm)与[Main同步路径](https://github.com/chromium/chromium/blob/152.0.7977.78/ui/accelerated_widget_mac/ca_transaction_observer.mm)同时受它影响。baseline Display344个、V2 Display328个动作／尾样本及各自原图均已审看；baseline仍有内部灰L／右灰带，V2放大仍有巨大灰L、还原边缘裁切，不能采用单开关候选。081默认等待加V2的完整客户端也正常退出，但新实验中两次zoom各41次Main／Root bounds持续推进，Root rAF持续而viewport及surface只在起终点更新，约330ms尺寸传播停滞；与V2在嵌套循环早退的源码相容，未直接记录runloop mode，不能称该分支调用已证。该回归只属于实验，不是普通客户端新增行为。当时082仅准备保留原Main同步与GPU新context的隔离补丁，其后实际结果见下文。

082随后已实际运行：独立新引擎副本继承默认surface等待，仅在`CATransactionCoordinator::Synchronize()`的测试guard及feature读取后转既有旧Main同步路径，全局`CATransactionV2`及GPU新context路径保持启用。实际加载字节、UUID与签名均核对；普通安装及旧062／081输入不变。完整静态客户端在5485ms内完成真实header放大／还原、八段拖边与必要回宽，Main／Service正常退出0、kernel absence、2065份source和制品无漂移、504条模型账本不增。两次zoom的Main／Root bounds各22／23步，Root／Page viewport各22／23次变化，首步后最大更新间隔17–18ms，未重现081约330ms停滞。182次父聚合的364个Root／Page条目全部使用准确目标end及尺寸，145个pending均在依赖激活后关闭；Main实际pre-commit／GotCAContextFrame／post-commit各141次。trace没有逐次context ID／fence，不把feature和固定源码推理冒称直接观测GPU重建。

082 Display全部42表、335个样本已由主Agent及独立复核审看：316个连续动作样本PTS0–6.391667秒，19个尾样本19.6–19.983333秒，另核放大7张原图0.6–0.708333秒、还原8张1.291667–1.416667秒及拖边2.125秒原图；本次未确认旧内部灰L、内右灰带或明显工具栏／网页边界错位。拖边细灰竖条原图是聊天真实scrollbar，窗口外卡片属于后方窗口，不计残影。中段未目视；Window录像已解码但未授完整审看，图片显示缩放、录像采样与未硬对齐trace／PTS均不证明逐像素无缝或物理同帧。此为同版本隔离候选的有限正向结果，普通客户端仍用原引擎，不能据此把产品缺口或完整修复标为通过。审看索引归`runs/candidate/review/display-decoded`及原图目录；准备README为冻结输入，保留其运行前状态。本机原始证据已缺失。

按用户要求重新核固定VS Code：其[Renderer像素对齐](https://github.com/microsoft/vscode/blob/1306698e328e5e531f5e632301d30020aa994eff/src/vs/workbench/contrib/browserView/electron-browser/features/webContentsViewRendererFeature.ts#L26-L43)让DOM和Main消费同一取整矩形，[Main layout](https://github.com/microsoft/vscode/blob/1306698e328e5e531f5e632301d30020aa994eff/src/vs/platform/browserView/electron-main/browserView.ts#L640-L665)直接setBounds，没有跨surface绘制回执。其[周期截图及隐藏](https://github.com/microsoft/vscode/blob/1306698e328e5e531f5e632301d30020aa994eff/src/vs/workbench/contrib/browserView/electron-browser/webContentsViewHost.ts#L136-L216)用于隐藏／覆盖占位，不是系统resize同步；模糊拖动样式只由设备仿真内部sash触发。普通窗口使用[主题实色背景](https://github.com/microsoft/vscode/blob/1306698e328e5e531f5e632301d30020aa994eff/src/vs/platform/windows/electron-main/windows.ts#L123-L249)，固定[Electron目标43.8.3](https://github.com/microsoft/vscode/blob/1306698e328e5e531f5e632301d30020aa994eff/.npmrc#L1-L4)也与本仓库44.3.0不同，不能由其源码或外观推定本机相同引擎路径无缺口。Kite已有同步Root／Page投影、同值去重与原页保留；同矩形取整差异最多提供亚像素接缝的待验证假设，不解释大块灰L。

083将VS Code背景差异做原版44.3.0的Root-only对照：沿080原DOM、动作与原CG helper，baseline保持vibrancy及透明backing，opaque仅取消材质并将native／Root backing设为原DOM的`#e7f1ff`。两臂正常退出0、kernel absence、冻结输入无漂移、原文档／表单／scroll140保持。baseline拖边2.525秒原图仍见绿色内容边界右侧的窗内灰带；opaque还原1.641667秒原图中绿色右线、洋红底线及蓝角仍围住较小旧内容，外侧形成同色L。两臂全部86表、678个导出样本已审看：baseline为0–7秒355个动作样本及19.6–19.966667秒14个尾样本（最后一个仅见后方窗口，结束边界未硬对齐）；opaque为0–6.591667秒308个动作样本及19.575秒最后一个持帧，中段未目视。实色只改变缺口颜色，不能当同步修复，不改普通客户端材质。证据归本机`resize-vscode-material-083/runs/<arm>/review`；原图分别归`baseline/review/drag-original`与`opaque/review/restore-original`。当前普通链路的6项定向Root／Main／Pane／投影回归、86断言通过，只支持既有几何与身份边界，不能代替像素或产品接入验证。

用户随后要求“把优化后的代码合并过来”。当前[开发入口](../../../scripts/development/unified-desktop.ts)和[Native builder](../scripts/build-native.ts)共用[引擎准备](../scripts/macos-electron-runtime.ts)，在每次专属或新候选的独立副本内应用[固定44.3.0 arm64补丁](../patches/electron-44.3.0-macos-resize.patch)，原node_modules和已存在候选保持原字节。两处指令配套采用默认surface等待、既有Main同步及全局V2；签名前全payload复核、重签后校验和源分发复核均执行。[Main](../electron/macos-electron-resize.ts)在ready前核实际加载Framework、构建摘要、固定payload与两处指令后才启用feature；未知输入、半补丁和明确disable冲突拒绝，不单独开V2。Windows／Linux／macOS非arm64沿原链路。构建与制品边界归[Native owner](native-release.md#构建与安装)，持久取舍归[resize Note](../../../.agents/notes/implemented/bug-fix/2026-11-02-macos-electron-resize.md)。

084冻结当前2070份源码输入，以生产helper准备引擎并将proof编入真实Main；私有observer不选择feature，实际记录Main在ready前从无覆盖选择CATransactionV2，加载的Framework完整SHA与082相同。5502ms内完成真实header放大／还原、八段拖边及回宽，准确原页、表单与阅读位置保持，source／artifact drift为0，504条模型账本不增。主Agent与独立复核均审看Display全部42表329样本：动作316帧PTS0–6.475秒、尾13帧19.6–19.983333秒，未确认旧内部灰L、右灰带或明显工具栏／Page边界错位；窄栏3.725／3.741667／3.833333秒原图另核无label裁切。中段未审看，Window已解码但未授完整审看，不宣称逐像素物理同帧。**084整轮失败仍保留**：Service退出0，Node exit事件0后Main未在系统消失，最终自有80秒watchdog TERM／KILL得到137；不能把Node事件当真实退出，也不能以像素结论覆盖此失败。该退出失败随后定位并修正，原证据仍归本机`resize-integrated-084/runs/candidate`，不改写为通过。

退出对照已排除报告读取及resize补丁：隐藏BaseWindow＋WCV的六臂app.quit及六臂app.exit均真实退出0；完整artifact在配对引擎的无report／configure／额外report三臂，以及原版无V2无report控制中均重现Node exit0后的Main留存。准确post-exit sample停在NSAlert原生modal loop，默认异常observer记录`TypeError: Object has been destroyed`，栈对应[Host](../electron/native-global-dialog-host.ts)的closed dispose重新读取parent.contentView；同回调还会重取parent.webContents。当前创建时保存准确contentView／Root WebContents，注册和解绑共用引用，closed后不再取已失效的BaseWindow accessor。Root document reload不替换这两个对象，确认、输入和当前页门保持。cold／warm／active销毁回归先红后绿，Host最终9pass／111assert；真实开发入口最终7pass／141assert，32540ms，Service失败、ready、更新和自有进程absence均沿原期限通过。旧134是sandbox在JS前的无效启动，旧137和默认弹窗原栈保留，详细本机材料归`resize-integration-controls`。

086在该修正后重新冻结2070份源码，生产helper／Main准入不变，5559ms内完成同一真实header放大／还原、八段拖边及回宽，准确原页／表单／阅读保持。Main26320和Service26329实际退出0、kernel absence，未触发watchdog；source／artifact drift均0，504条模型账本未增加。Display已解码763帧并导出42表334样本：313个动作样本PTS0–6.466667秒、21个尾样本19.608333–19.991667秒。主Agent核放大、还原、拖边及尾部关键片段，独立复核全部42表；本轮未确认旧内部灰L、右灰带或明显工具栏／Page边界不同步。中段未审看，Window已解码但未授完整审看，不称物理同帧或跨平台无缝。原材料归本机`resize-integrated-086/runs/candidate`，只授本机本轮范围，不覆盖收展、设置返回及Cmd+W的历史反例。

本轮核心两文件回归5pass／25assert，含真实新副本重签、源不变、半补丁／payload漂移拒绝及实际加载路径；Main生命周期38pass／3skip／440assert、类型／格式及适用边界检查通过。当时的内嵌窗口夹具依赖旧窗口类型，未完成整包生命周期验证。当前的[候选包回归](planning-and-settings.md)按主页面定位窗口。`native-browser`先在first.visible失败；发现夹具固定Windows/Mica与macOS生产布局不符后，仅改[夹具HTML平台](../test/native-browser-electron.fixture.ts)为真实生产同值，未放宽Pane／CSS或断言。重跑已越过原可见性和沙箱隔离，随后在窄栏“后退”按钮定位超时，当时未取得整例通过；当前完整客户端原页可见与连续resize证据不覆盖这些夹具失败。

当前链路是同一Pane的DOM网页矩形／panel layout → 当前owner、pageToken、Root frame、revision及窗口几何校验 → Main唯一几何应用入口。原生resize投影与Renderer校准共用计算，向内取整、同值不写；稳定校准单个异步在途、完成后重测最新DOM。首次显示与隐藏后恢复同步提交，旧scope／Root／布局不能复活旧页。Pane保留同一owner的量测effect，pageToken或visible更新不再先cleanup撤页；同次React提交的失选tab撤下在提交末尾合并，准确目标同步准入成功后取消待发旧null。Main先放置准确目标再撤旧页；不存在目标明确拒绝，不能以ok:null当成功。覆盖、真正owner替换和卸载仍立即撤下并推进revision，旧异步校准不能复活。已高于Root的drawable页保持兄弟位置，新文档从Root下完成才升层，输入屏障独立在当前页上方。正常resize不隐藏网页。

2026-11-03左侧导航收起的不同步已定位为共享投影误用终态约束：navigation的maxSize已为0，DOM仍在180ms过渡，原计算把实际中间宽度夹为0，Pane因此延后发布，Main也拒绝同一量测。现在[共享投影](../src/native-browser-bridge.ts)在窗口宽度未变化时沿实际panel分配重建网页矩形，预测不同窗口宽度时继续应用min/max/collapse。[Pane](../src/native-browser-pane.tsx)仅在祖先分栏现有宽度动画期间，从ResizeObserver在Root绘制前经已有同步端口放置网页；其余稳定校准继续异步合并，同值去重，旧异步回调不能覆盖动画的新revision。Renderer与Main沿用同一计算、实际矩形一致性与原有身份检查；不关闭动画或隐藏／刷新网页。定向回归覆盖收起／展开中间值、高度单独变化、实际窗口改宽、连续发布、Main拒绝不一致bounds、动画同步与旧回调隔离、结束恢复异步和缺同步端口兼容。

087以同一固定44.3.0配套引擎、独立Profile及真实Main／preload／SessionPage／Pane运行无凭据loopback页，不启动Service或模型。修前共享投影与Pane两例准确先红；004对照的四次完整开合仅有起终两种原生宽度，中途反向一直停原宽。最终005保留页面网格、边线与阅读正文，深浅主题收起／展开分别推进23／22／22／22种原生宽度，60ms反向推进19种；每次均可见，同一WebContents2／主frame／timeOrigin、一次导航、输入及阅读锚点保持，最终scrollY950。六项相关生产输入hash无漂移，两路7秒原片正常结束，driver退出0，准确Main78031已不存在。首轮的滚动绝对值夹具断言与003的测试页标记语法失败保留；002与004过程为中间候选，不覆盖最终005。

最终Window全部23表／180个导出帧已审看，覆盖PTS0–2.691667秒连续动作和6.608333–7秒尾段；Display全部10表／80个导出帧由独立复核审看，覆盖其动作及末次4.758333秒持帧。网页不再整段停旧位置再跳终态，网格与正文连续跟随，未见整页灰空或内容残片；两路PTS不硬对齐，未导出的稳定中段不授逐帧目视资格。Display原尺寸D16／0.4秒、D18／0.433333秒和D44／1.141667秒仍见Root分隔与网页绿边之间约12–14物理像素的窄差，反向D60约-4像素；此为具体采样，不是全片峰值，动画期同步准入未取得跨surface物理同帧资格。这处单帧边缘差继续保留，不能把连续布局修正写成像素完全重合。006随后仅在私有副本的准确可见Page每次setBounds后追加invalidate，两路录制与原文档保持正常，但Display全部10表／76帧及原图仍有同型约12–14像素窄差；该额外重绘没有取得改善证据，已否决，不进入生产，当前源码仍为005。

最终Bridge／Pane54项478断言、Native异步整链与Root恢复9项460断言通过；Main113项1175断言按未变Main、共享投影和测试输入复用本轮已执行结果。Desktop类型、五份TS／TSX的Biome、Core边界、测试归属、文档结构／影响及diff空白核对通过。原异步整链的React act警告和构建既有嵌套keyframes警告保留，不改工具／协议、依赖或发布资格；原工作区其他改动保留，本轮未暂存、提交或推送。当前修正同时被Main和Renderer消费，完整重启开发应用后才同时生效。

当前会话右栏开合由[共享 SessionPage](../../../packages/ui/README.md#选中与重连的后端状态核实)直接应用目标宽度。原生网页继续按当前几何与身份核对展示。2026-11-28，在 Windows／Electron 44.3.0 下以 `17fd0294b` 加本次改动，经[隔离窗口夹具](../test/isolated/native-browser.test.ts)核对首次展开、变更页用 Escape 收起并重开、浏览器页收起并重开。Renderer 逐帧采样仅出现开合前后的宽度，聊天区与右栏同步调整，收起后焦点回到顶栏。原生页保留同一文档、表单值和滚动位置，循环测试页收到一次导航。帧采样覆盖 Renderer 布局，原生页另核显示状态和文档身份。

2026-11-03历史右栏展开动画修正归[共享SessionPage](../../../packages/ui/README.md#选中与重连的后端状态核实)：标题栏重开保留页、已有页请求恢复180ms缓出，首个提交先启用过渡，避免分隔线重新注册早于RAF改宽；scope恢复与减少动态效果保持直接布局。088在同一44.3.0配套引擎、独立Profile、真实Main／preload／Pane和loopback原页做源码前后对照，不启动Service或模型。旧SessionPage三次保留页打开均为0个中间宽度／0个运行中过渡样本；当前深浅主题标题栏、已有页请求及首次空页、普通详情各为20／21，减少动态为0／0，导航宽度保持。主Agent审看Window全部43表339帧（动作0–5.491667秒及7.616667–8秒尾），独立复核Display全部22表174帧（动作0–4.708333秒及7.916667秒尾），另核关键原图；展开连续，未见网页越出右栏、旧页闪回、重复工具栏或异常残片。原生页与Root边缘仍有短暂位置差，不授跨surface物理同帧资格；未导出的稳定中段不称逐帧目视。准确WebContents2／主frame／timeOrigin、一次导航、输入、scrollY950与阅读锚点在前后及最终均一致，八项源码hash无漂移，两臂driver与录像退出0，准确Main90899／90967均absent。UI相关回归65项999断言、UI／Desktop类型和定向Biome通过；仅覆盖本次展开动画。本机原始证据已缺失。

2026-11-03按用户要求移除浏览器刷新及状态交接的临时文字。[Pane](../src/native-browser-pane.tsx)对`browser_page_scope_denied`不再生成“会话已变化／原页面操作未发送”提示；异步布局遇到同类过期拒绝时沿现有stale路径等待新的真实通知，不由自身渲染重试。页面选项与当时的控制菜单不再把`browser_menu_state_changed`显示成临时错误；[Popup](../src/native-browser-menu.tsx)仍拒绝派发过期结果。真实加载失败、页面进程结束、显示失败、控制冲突和菜单故障继续使用原可读提示；Main的页面标识、scope和控制校验保持，未增加导航重试或新权限。

[Pane DOM](../test/isolated/native-browser-pane-dom.test.tsx)、[人工控制DOM](../test/isolated/native-browser-human-control-dom.test.tsx)和[Popup](../test/isolated/native-browser-menu.test.tsx)共67项422断言通过，新增刷新操作／同步放置／异步校准拒绝不显示文字、等待新状态、原工具栏保持与零额外派发回归，并保留真实加载及菜单故障断言。090在同一macOS arm64／44.3.0配套引擎、独立Profile和loopback页中各执行一次受控显示拒绝与一次普通刷新：私有preload仅在Main已完成真实刷新后的首次放置后注入一次拒绝，不是自然竞态的原因实录。旧Renderer的118条Root帧／DOM变更样本中40条含旧提示，当前118条均无；两臂各5张Root过程图片另核，工具栏始终一个，准确WebContents2保持，服务端命中1→2→3，每次刷新只增加一次。两臂driver退出0，八项相关源码hash无漂移；原系统录像及额外不可达地址探针超时未计通过；Root图片不包含独立原生网页的最终合成像素，不授Native连续画面或自然竞态复现资格。此前089的8次自然刷新未复现旧提示，原记录保留。本机原始证据已缺失。

Cmd+W父窗隐藏时推进visibilityEpoch与sizeEpoch，退休live展示、菜单和旧截图坐标证明；保留准确drawable原页child自身原生可见性，由已隐藏父窗遮住。Main立即发新token，隐藏Root仍用原布局端口维护当前显示意图，正向只保存intent、不授live呈现；切页、收栏、覆盖或卸载的null真正撤下。Root工厂在show／showInactive之前同步完整bounds并通知Main，只有隐藏期间新确认的准确对象、frame／文档、Root、scope、Host incarnation／导航和几何仍匹配，才建立新binding并先同步当前控制屏障。采用目标同步维护lastPresented，防隐藏时换B后立即Root reload错回A。未确认或失效则撤页；minimize及绕过该前置的system show不取得此优化。迟到hide／minimize不能撤当前可见页及shield，迟到show不能消耗当前隐藏intent。原观察owner仍按真实document.visibilityState退休，展示恢复不恢复旧freshness或lease。

已删除独立Chrome host／WebContentsView／preload／renderer、远端展示与动作ACK、Root物理裁左及CDP全窗逻辑metrics、呈现witness／nonce、关闭画布和普通切页／恢复截图缓存。Root构建入口保持原名；另产出固定应用确认专用的global-dialog HTML／Renderer／preload，不恢复旧Chrome。不保留双实现或公开开关。旧captureBrowserPresentation／capturePresentation和presentationKey显示API没有生产consumer，随旧链删除；真正注释仍由[AgentBrowserPanel](../src/agent-browser-panel.tsx)的observer capture经[PageHost](../electron/browser-page-host.ts)及准确原页port读取。模型截图独立captureId、导航、viewport／滚动、对象及控制证明保持；显示ready不授观察或输入资格。

首开为Root空标签 → 保原地址和loading → 准确网页提交主文档及DOM ready → 当前尺寸页在完整Root下绘制 → 当前完整原生帧后升层。045实机发现隐藏新页无capturePage surface，故使用beginFrameSubscription(false)＋invalidate，不复制或缓存截图；文档与首帧沿引擎／展示生命周期等待，不另设应用倒计时。核原对象、frame、文档、scope、几何、取消与迟到回调；provider先变、旧frame先回只撤自身绑定，不把原页污染为永久failed。已可绘制原文档在普通切页、收展、会话返回、窗口重开及Root重载时复用；native完整帧和几何仍不等于WindowServer像素已提交。

用户随后要求移除通用浮层隐藏策略。Pane已删除dialog/menu/popover/sheet相交扫描，不再把aria-hidden／inert当作视觉隐藏；Radix菜单对旁边内容设置aria-hidden不再撤下网页。真正hidden／display／visibility／opacity隐藏、明确visible、错误状态及owner退休继续校验。显式快照注释通过准确当前注释模式退出真实页，不再借通用DOM标记；返回后重新确认当前几何。原生页面菜单继续直接位于网页上方，普通DOM浮层跨原生层覆盖暂不迁移；整页设置仍因业务页面实际opacity0和显式不可见而撤页。没有截图轮询、模糊占位或固定视觉延时。页面、展示、Run／任务与控制租约分别退休；切页、会话、收起、后台及Cmd+W隐藏不刷新／销毁准确原页，真正X才关闭。Root重载先接Main清单按准确ID／token复用，Main重启不保其原文档。工具／协议版本、免审批、Loop、取消、输入互斥、普通失败交原Loop和未知不重放未改变。

全局应用确认使用同一自绘方案：[Main Host](../electron/native-global-dialog-host.ts)拥有主窗口内专用global-dialog WebContentsView，[层序入口](../electron/native-overlay-layer.ts)在每次网页或shield插入／升层后保持完整Root ＜ 当前Page ＜ 输入shield ＜ global-dialog Overlay。Overlay的HTML／body／root透明、尺寸覆盖全部content，只有共享遮罩和确认卡片绘制底色；不隐藏、刷新或替换准确网页。它与已删除的Chrome展示层不同，只渲染固定确认，不拥有浏览器工具栏、Service或浏览器控制。持久取舍归[应用确认层Note](../../../.agents/notes/implemented/architecture/2026-11-02-native-global-dialog-layer.md)。完全访问、移除项目、删除提供商和从资料空间删除文件由[同一组件](../../../packages/ui/src/desktop/FullPermissionConfirmationDialog.tsx)复用原危险确认CSS、主题和取消默认焦点；完全访问保留两条风险说明。资料删除只把已解析的文件名交给确认层，确认后由原调用方重新核对目标和发送窗口。退出应用按用户最新要求保留原生message box；目录、文件打开／保存及系统权限选择仍走原系统入口，启动致命失败保留原系统提示兜底。

[Composer](../../../packages/ui/src/desktop/Composer.tsx)的可选Full宿主port仍经[Native适配](../src/native-full-permission-confirmation.ts)、Root [preload](../electron/preload.ts)和[原Full IPC门禁](../electron/native-full-permission-dialog.ts)核准确请求ID、语言、Root主frame／URL与可见父窗口。Host只接受[固定kind状态](../src/native-global-dialog-bridge.ts)，专用[overlay preload](../electron/global-dialog-preload.ts)只暴露watch／ready／presented／decide，按kind拒绝多余字段；空间名称限1–256字符并按React文本显示，不接受任意HTML、文案或Service调用。Root准确应用节点在确认期间inert，且只有Root拦截before-input／before-mouse事件；Page事件不可统一preventDefault，否则授权CDP鼠标也会被吞。人工鼠标由完整原生Overlay命中，人工键盘由浮层焦点与DOM模态约束；Page已获授权的CDP键鼠保留原控制门禁。冷启动和预热未ready时立即显示完整透明原生view，遮住人工输入空档。订阅后ready，提交并经过下一rAF才presented；只接受准确当前Overlay主frame的匹配ID决定，当前false不等待presented、true仍须presented。Dialog DOM可用后Esc取消，遮罩不确认，重复和迟到决定无效。窗口隐藏／最小化、Root导航／崩溃／销毁、Overlay失败、调用signal取消均退休确认；Full还核准确会话、权限、回调及已提交上下文。退出优先取消先前确认；确认失败保留服务，并交Root显示临时可读消息。焦点操作仅在父窗仍focused时执行，后台取消不重新激活客户端；回到前台时当前Overlay接回焦点，隐藏Overlay不参与Root激活目标选择。关闭后仅恢复仍存活、原主frame且可见的原焦点对象。Native Full缺port或失败不回退DOM框；无port的共享Web调用保留原确认。只有当前明确true才回到原Controller：已有会话沿原permission.mode和新鲜观察，新对话仅改本地偏好，空间移除与退出仍由原控制器核身份和执行，Overlay决定本身不产生业务授权。

Full确认的历史OS方向已撤：070在guard失败，071只验证OS sheet打开、按钮guard失败，072仅prepare未run，均不能记为通过。073改用自绘Overlay，完整静态制品冻结2065份source，source／artifact drift均为0；macOS真实主窗口三轮Full取消／Esc／启用进入UI，Root与Page实体mouse背景阻断3／3，12次Tab保持在框内，原WebContents／frame／表单／scroll保留，Main EXIT=0，模型调用累计504且本轮未增。Window39表307帧与Display33表261帧已实际审看，范围仅各自PTS 0–5秒及末尾约0.4秒稳定尾，未见撤页灰空、遮罩漏跨Page或旧框残片；5秒至尾段之间未目视，不称完整24秒逐帧验收。两路PTS独立，不硬对齐；准确默认焦点及背景输入由同轮runtime记录补证。073只授该冻结Full范围，不覆盖随后扩充的空间／退出框，也不覆盖toast错误、resize、收展或重开。

本轮UI／Overlay／preload最终回归27pass／248assert，Host最终8pass／84assert与Root factory 11pass／92assert，Main生命周期最终38pass／3skip／440assert；退出前立即取消旧确认、拒绝quitting期间新确认，以及失败通知抛错仍保留服务的回归先红后绿。Main测试仅localhost监听在sandbox遇到EPERM后单独提权运行通过。[NativeMessage](../test/isolated/native-message-dom.test.tsx)7pass／67assert；[NativeNewConversation](../test/isolated/native-new-conversation-dom.test.tsx)与[WindowActions](../test/isolated/native-window-actions-dom.test.tsx)最终87pass／1933assert，核临时消息替代旧Dialog、可读文案、草稿保留及原提交恢复；[浏览器IPC回归](../test/native-browser-bridge.test.ts)15pass／209assert。UI／Desktop类型、定向Biome与适用core／workspace／生成API／test ownership检查通过。[read ownership](../test/isolated/native-read-ownership-dom.test.tsx)17／18通过，旧Agent预览入口第832行断言仍失败；[native-browser](../test/isolated/native-browser.test.ts)最小实际夹具的一项first.visible断言也失败，原因未定位，不能称全绿。完整客户端的新Page持续可见是独立实际证据，不覆盖该夹具失败。

074已冻结并完成build，但Main退出审查发现两条竞态后在run前退役，原材料保留；075在修复后以2065份source冻结并build，静态普通客户端、固定未修改Electron44.3.0、test diagnostics关闭、无Vite／HMR。实际Full取消／Esc／新草稿启用及移除空间只取消四轮在4951ms完成，Root回执分别false／false／true及workspace.removal phase=cancelled；空间、会话行数、原草稿、WebContents／主frame／timeOrigin／表单与scroll均保持。三轮Full遮罩真实物理mouse检查均未进入Root／Page，12次Tab仍在Dialog内；最后恢复Auto。Main及launcher EXIT=0，source／artifact drift为空，模型账本209＋295＝504且hash未变。最终Window46表364帧及19张原图、Display40表317帧及8张原图已审看：各自前6秒连续动作与末尾约0.4秒稳定尾未见Page撤空、局部遮罩、长说明／按钮裁切或旧框残片，记录在075/review/window与display的REVIEW.json；6秒到尾段之间未目视，不扩称全部24秒像素验收。075后另复现首个presented之前取消被忽略，现只放行当前请求的提前false，提前true仍拒绝；随后Host还改为Root-only事件拦截、冷启动透明原生覆盖与前台焦点约束，Root factory排除隐藏焦点目标；这些输入变化须单独核真实Electron。用户要求退出改回原生message box，Main恢复准确父窗调用并保留取消／失败保留服务及已有无主窗失败退出契约；Overlay kind与共享组件已删除quit分支，preload明确拒绝旧kind。Full与workspace文案、DOM和CSS保持，按验证细则复用075正常开关画面，不称最终全部UI字节未变或授新首帧像素资格。退出原生弹框与自然message错误路径未在实机触发，Main生命周期和Root消息集成回归仅提供其各自断言资格；Windows／Linux、安装／发布与原resize／收展／重开资格未因此取得。

076／076b保留旧Host的CDP鼠标红与Cancel准入失败材料，不记为通过。076c用固定未修改Electron44.3.0、实际Host／Layer／Root factory与自有受控Page补核输入边界：修复前模态中CDP鼠标返回ACK却未进入Page（计数1→1），修复后1→2；普通CDP键盘的keydown／input与末尾marker均到达，浮层仍持有native focus，marker随后恢复。准确PID／birth／CGWindow上的真实mask click使Overlay mousedown＋1、Root／Page均0；真实取消返回false，原Page ID／主frame／timeOrigin／URL／表单／scroll140／尺寸与可见性保持。修复版9项断言通过、Main／launcher退出0，四份生产source与构建快照逐字匹配，145项075历史Full UI资产运行前后hash相同，无Service或模型启动。loadURL入口和真实ready前已观察原生Overlay visible／全bounds／top；尚无DOM时的物理点击未单测，不扩大该资格。取消按钮hover期间确有background-color／color的running CSS transition；076c在原6秒准入期限内等待同一固定节点恢复实际稳定后点击，不换绑或放宽几何。076c仅授聚焦输入资格，075的Full／workspace画面按未改文案／DOM／CSS复用；退出分支删除与Main原生退出由当前回归核对。最终普通／development两种真实构建1pass／29assert，定向类型、Biome与文档检查通过。

055收起先撤页、下一rAF才开始布局的额外阶段已有源码与trace依据。SessionPage保持关闭意图立即更新，只让同scope准确已展示浏览器在待折叠rAF期间维持原页及祖先可见性；该rAF同批结算pending、撤页、启动动画和折叠。立即重开、scope／active tab／host panel替换、零布局、缺失目标与已经collapsed均有退休防线；covered立即撤展示，但合法当前收起仍结算到零宽。没有提前imperative collapse后被库重注册覆盖的候选，没有新增固定等待或绘制ACK。19项208断言及共享tabs／普通详情回归通过，不能代替真实过程画面。

采用VS Code固定提交[1306698e328e5e531f5e632301d30020aa994eff](https://github.com/microsoft/vscode/tree/1306698e328e5e531f5e632301d30020aa994eff/src/vs/workbench/contrib/browserView)的固定Renderer UI、量测后Main缩放取整、准确ID清单恢复、对象／序号核对、显示与销毁分离。未复制截图轮询／后台图片缓存、下一rAF暂隐、隐藏页显隐重试和所属窗口关闭即销毁。它的首开不独立证明first paint，遮挡时截图发起后也不等返回即隐藏，不能作为Kite同帧保证或本机性能证据。

055阶段针对回归为[Main](../test/isolated/native-browser-capture.test.ts)112项1141断言、[Root](../test/isolated/native-root-window.test.ts)10项89断言、[Pane](../test/isolated/native-browser-pane-dom.test.tsx)35项161断言、installed [Refresh](../test/isolated/native-browser-refresh.test.ts)5项46断言、两个原Runtime／固定端口测试7项445断言，以及Main窗口／Service生命周期35项417断言（3项Windows跳过）。新旧token、隐藏意图／13种失效、控制shield、隐藏换B后立即Root替换、迟到窗口通知和缺失页均有实际先红后绿或定向证据；没有放宽取消、lease、unknown与首帧期限。bridge、共享标签／页面、PageHost及未改观察／控制按[验证规则](../../../.agents/skills/document-before-commit/references/validation.md)复用原对应范围。Desktop类型、变更定向Biome及Core／workspace／生成API／测试归属检查通过；UI源码与输入未变，复用此前UI类型。保留既有any／act警告，未跑全默认、远端模型、普通安装或跨平台窗口验收。代码回归不能覆盖以下像素失败。055至061阶段的生产差异仅是迟到窗口状态防线及其测试；055实际hide(false)／show(true)路径的原生属性动作不变，复用其对应连续画面与失败，不把带私有策略的057授为普通制品资格。

050冻结完整制品在macOS27.2 arm64／Electron44.3.0／Bun1.4.2、既有隔离HOME／Profile执行全部指定场景：真实Selenium HTTPS表单与example.org、切／关B、收展、会话返回从原标签入口展开、真实Cmd+W隐藏及准确实例activate重开、真正Root重载、系统标题栏双击、8段快速拖边、原生菜单／Root菜单／设置及网页刷新。A为WebContents2、B为3；16项retained检查保持准确WC／frame／文档与表单，普通切换scroll140保持。Root重载换Root document而A不变；显式网页刷新仍WC2，但frame路由与timeOrigin改变、表单清空。会话返回重建所属Pane的工具栏DOM，仍同Root宿主；不能称全程节点未重建。reading记录的my-file当时在视口下方，不作为可见文字锚点证明，scroll及画面分别核实。

050有286次原生resize，动作段285次回调末Root原生bounds全窗，Page右缘距外窗1／2 DIP、底缘1 DIP，普通resize零hide及零首帧订阅。Root CSS视口与最近先行native采样存在异步差，最多22 DIP宽／11 DIP高。它排除了记录时的大物理bounds空档与主动撤页，不能排除surface绘制滞后、跨视图提交或采集差，也不能直接归因引擎。两路动作连续帧及稳定尾段均实际读图，Window固定画布之外由完整Display核边界。以下失败仍有效：

| 过程 | 独立视频PTS和实际所见 | 当前范围 |
| --- | --- | --- |
| 系统还原 | Display1.316667–1.583333，1.441667原尺寸有圆角外框内右／下灰矩形带，Root工具栏和网页共同截止 | 内部空带，不能当窗口外背景 |
| 快速缩边 | Window3.633333、3.650000有约30原片像素的内右灰带，下一帧补齐 | 不授全过程无灰带资格 |
| 设置返回／网页刷新 | Window6.966667右侧暗缺块；7.141667右窄条残旧白页，后续才完整loading／新页 | 最终正常不覆盖瞬态反例 |
| Cmd+W重开 | Window4.600000／Display4.633333首可见帧只有全窗材质底，下一采样帧完整 | 与主动Root重载的启动过程分开，仍未解决 |
| 首A／切A | Window1.491667首A右下缺块；050切A Window2.575000残B窄条／Display2.608333全暗后恢复 | 最新052另核，不能凭布局通过改绿 |

052仅补多页排序分支。Window2.516667仍有A地址已回而网页全暗；补完此前未审的Display后，也确认D143／2.533333切A暗空及D215／3.791667关闭B回A暗空。051私有observer曾追加显式undefined改变默认新增index，材料保留且不授该资格；052用原参数数组转发修正，不改产品迎合夹具。

053冻结完整制品核同提交目标替换：Window366与Display291个连续动作／尾段样本全部实际审查，首A／新B、两轮A/B与关闭B回A未再捕获052两处空档，准确A的WC／frame／timeOrigin、表单与scroll140保持。055再核全部050场景，Window1078与Display910个动作／尾段样本全部逐tile审查，必要反例看原尺寸；同样未捕获052切页暗空，设置返回／刷新未采到050同型残片。它们不抹去旧失败，也不证明采样间绝无更短空档。055准确A仍WC2，Root重载换Root文档但A保持，显式网页刷新才换A文档；Main退出0且冻结输入／制品无漂移。

055仍有明确当前反例：

| 过程 | Window／Display自身PTS及原尺寸所见 |
| --- | --- |
| 收起／展开 | Display D175／3.125000 toolbar仍在而网页先暗空；展开D196／3.491667及Window W199／3.466667有宽聊天拼块和窄白页，下一采样才完整侧栏 |
| Cmd+W重开 | Window W255／4.450000首可见仅材质与窗口灯，4.483333完整；Display D245已完整、D246／4.475000又灰空、D247完整；与后续真正Root reload启动页分开 |
| 系统还原 | Display D65／D69／D73，1.308333／1.375000／1.450000，右及底灰矩形明确在圆角内部，toolbar与网页共同截止 |
| 快速缩边 | Window W137／2.408333约30原像素内部右灰列；Display D143／2.716667及D146／2.766667约90原像素，下一帧恢复 |

重开前的准确隐藏intent已确认，原页child没有被设为false，仍不等于实际首可见帧。只读核固定上游实现后，056只在私有夹具对Page关闭backgroundThrottling，057再对准确Root关闭；两路均仍确认首可见材质空底，未接产品。Root关闭还会使document.visibilityState保持visible，不能在没有真实窗口资格替代时用于生产观察；没有改变该安全门。058恢复默认策略，在隐藏原Root单次capturePage，39ms内取得2116×1200完整Root帧，前后对象／主frame／timeOrigin、hidden与几何相同、无未决读取；图片只存证据，未进UI。Root捕获不含独立网页View；Window W173／3.016667与Display D168／3.050000首可见仍只有材质，下一采样才完整。完整Root可复制帧不等于WindowServer已提交，该候选也未接产品。

059只在私有夹具把准确重开的show路由到原showInactive，再保留Main focus，一次有限生命周期两路未采到首灰；060补回原show后又捕获首灰。061将前一候选放入普通完整静态链路，45秒生命周期与45秒几何／浮层各录Window及Display。系统只读helper核准确PID／parent／birth／CGWindow：重开后Main89446确为frontmost、isActive且窗口focused；原A文档／表单／阅读位置及Root重载后复用保持，B真实销毁，仍不能覆盖以下中间反例。Window共134张联系表1072样本、Display共110张871样本，连续0–9秒及稳定尾段全序审看，并核原尺寸：

| 061过程 | Window／Display独立原片索引、PTS及实际所见 |
| --- | --- |
| Cmd+W重开 | W262／4.591667与D243／4.616667首可见仅全窗材质，下一采样才完整；后续W273／4.800000、D254／4.825000的Kite启动页属于另一次真实Root reload |
| 快速缩边 | W135–136／2.391667–2.408333及D114／2.308333有圆角内右灰列，Page左界与toolbar分栏左界也不同步，后继恢复 |
| 设置返回 | W396／6.946667与D352／6.955000明确左半聊天、右半旧VS Code设置卡片，下一采样才完整聊天／工具栏／A |

061联系表中收起疑似拼块经原尺寸D172／173／174复核未确认：完整旧布局后，页与toolbar一起撤下并扩展聊天；不抹去055反例。activation helper因真实复验失败已撤回，四份候选源码另存，当前2042输入逐字恢复至060；Root10项89断言、Main生命周期35项417断言（3项Windows跳过）与Desktop类型重新通过。保留此前coalescing、隐藏意图和迟到通知修正，不把059有限绿、系统焦点正确或测试通过写成重开已修复。

用户随后明确授权固定Electron44.3.0的隔离引擎诊断及补丁实验，普通依赖、工具／协议版本和发布状态保持。`engine-resize-062`复制两份自含Electron.app，普通安装270项清单未变，克隆inode彼此独立、相对symlink只在各自App内。两臂同样签名；除BCM GetResizeDeadlinePolicy入口4字节和嵌入签名区外，Framework整字节相同，新增CodeResources也相同。候选入口尾跳已有UseDefaultDeadline，保持x8间接返回与x30；不是版本升级。它作用于该隔离进程所有命中的BCM实体，不限于某一个窗口，且不控制后置force-specified覆盖或早退。

062两臂使用同一完整静态应用制品、相同真实标题栏双击与边框burst，沿既有隔离Profile串行运行，不复制认证或清Profile；不是字节相同Profile种子的严格性能基准。只读NAPI核Main实际dyld路径／UUID／ASLR及内存入口分别为原`091440f9`与候选`05f75c17`；这不证明实际调用或force后的最终policy。无后台策略、show override、截图替身或调试器。两路各20秒，动作在5.679／5.312秒完成，连续0–8秒及尾0.4秒按序审完：baseline111张联系表876样本、candidate109张863样本。两臂均仍有还原窗内L形灰带和快速resize灰列／跨栏错位；candidate原尺寸D78／1.450000还确认白页上下段阶梯错接与右下暗缺块，W138／2.408333右侧宽灰列。因此该候选没有取得解决resize的资格，也不能以已加载字节代替最终policy证据。未把两路PTS硬对齐或把采样间隔、166／130次实际resize事件算成屏幕FPS。首轮私有构建在完整native编译后因package.json已存在拒绝收据，之后仅核准并完成自有制品入口，过程保留在BUILD-FINALIZATION.json；这不是产品运行失败。

用户最新实机反馈确认：右灰边持续于拖动或双击缩放的运动中、停稳后消失；双击header时网页与容器绘制不同步。当前优先排查这两项，不能按固定留白解释。用户未遇到Cmd+W重开整窗材质空底，保留既有实验失败并后置，不标为用户实机复现。其他反例同样先定位具体原因，再修改产品。剩余顺序归[实施计划](../../../docs/plans/2026-11-02-browser-renderer-layout.md#当前验证与未完成)。

后续隔离诊断没有改变生产源码：

| 证据 | 已确认事实及限制 |
| --- | --- |
| 063／064／065 | 063 LLDB未成功附加，0 hits；064在exact-window-class检查处停止、未安装hook；065精确窗口类只读模块已准备，尚未取得完整夹具运行证据。它们都没有取得最终deadline、原生show提交或像素资格。 |
| 067被动完整客户端时序 | 263次父contentView bounds通知时Root仍旧尺寸，后到的真实JS resize末Root均已跟上。一次父新surface先于对应Root新surface激活13.890ms，不能据此推定屏幕帧具体引用关系。Display D73／1.375000原尺寸确认还原时圆角内L形灰带，D169／3.108333确认拖边右灰列。 |
| 068 Root-only因果对照 | A显式Root＋JS resize、B父原生layout回调填满Root、C BrowserWindow隐式Root三臂均正常完成，表单与scroll140保持。B的287次父通知在JS resize入口前Root已是新尺寸，仍有灰带；原尺寸A D92／1.825000、B D136／2.525000、C D152／2.808333均有窗口内灰带。因此额外contentView／后到JS回调是实际结构差异，提前填满或仅换BrowserWindow不是已验证修复；灰带也不以同时存在Page为前提。066首轮因真实burst未回原宽的夹具断言失败，原材料保留，068只修正有界真实拖回，不改产品。 |
| 069完整客户端前移因果对照 | 仅私有夹具在父bounds变化时合成调用现有resize处理，0–6秒267组Root／Page新bounds已在该调用内写入。例：相对recording-start +2600.465／2600.561ms新Root／Page embed，+2602.317ms父129激活，+2611.344ms Page129、+2615.922ms Root127才激活。新子geometry已先于父更新，但对应surface仍晚9.027／13.605ms。Display D73／1.383333还原与D119／2.341667拖边原尺寸仍有内部灰带，前移候选不进入产品。 |

067与069的trace同时记录Root Panel约束修正中间态。067在Main已投影到1067px后，Root同宽rAF先测得navigation约159.5px、viewport约311px；7ms后在无新anchor IPC时回到navigation约202.1px、viewport297px，与Main目标一致。安装的react-resizable-panels 4.12.4先按旧百分比参与flex布局，再由Group ResizeObserver执行像素保持与min/max约束；Panel传入style作用于内层，不能直接当作外层约束。该机制解释了观测到的DOM中间态，但rAF先于RO／paint，不证明该样本实际上屏；现有纯投影回放也未证明Main计算错误。069仍有短暂低于200px的navigation样本，不能用提前Main回调消除这一疑点。

现有trace关联已核实际Renderer PID、FrameSink／LocalSurfaceId及GPU activate；Root／Page可共享父compositor，不能称为三个独立最终compositor。069新Root／Page primary在impl侧设置也早于父commit。进一步按Graphics.Pipeline同线程receive区间的唯一CommitFrame映射frame trace ID，844／844条唯一关联：相对recording-start +2604.888ms的实际aggregation包含父129、Root126、Page128；+2615.959ms才是父130、Root127、Page129。它直接证明该次新父帧聚合了旧子帧，而非仅推定“当时最新active”；仍不证明具体屏幕PTS、quad primary／fallback选择或为何未阻塞。trace没有父frame的activation_dependencies或改写后的最终deadline；入口EmbedSurface的deadline=0早于改写，不能代证最终policy。准确激活和aggregation都不是WindowServer出像素回执，仍须继续确定具体等待分支。055展开及061设置残片仍有效，不能单凭最终bounds把Root拼块归为应用动画或网页导航。

067 Window共60张联系表475样本、Display共50张395样本；068 A／B／C Display各391／394／386样本；069 Display共48张380样本，均覆盖连续动作0–8秒及约20秒稳定尾段，已逐tile审看，关键灰带另核原尺寸。联系表未导出的稳定中段不授目视资格；两路PTS与各轮操作不硬对齐。069 Window的审查范围单独以实际完成记录为准，不以Display代替。完整客户端原文档、表单与scroll140保持，退出0及冻结无漂移不覆盖过程画面失败。

历史对照包括 050、052、053、055–061、引擎验证 062–065，以及缩放归因 066–069。054只构建，早期043–051全保留。2042份产品输入与fixture／artifact逐文件冻结，已完成运行无漂移；无Vite／HMR／watcher，后继启动前核先行隔离实例结束。用户原开发实例保持，普通Electron安装及062克隆hash未变，模型账本209＋295＝504且字节／hash不变。没有stage／commit／push。**当前视觉失败仍阻断全过程验收，不能直接归为既有问题或不可修引擎限制；隔离候选没有进入普通客户端，本次目标仍未整体完成。** 本机原始证据已缺失。

### macOS 原生分栏与浏览器工具栏（2026-10-31）

以下记录2026-10-31制品及当时实现／失败；当前结构和资格以上一节为准，原反例不改写。

用户重新提出缩窗闪烁后，已明确同意 Main 管理真实左右边界并拆分右侧工具栏。此前缩放缺口重新打开；下列旧 PNG／双 witness 记录保留其失败事实，不作为新结构的通过证据。取舍与验收要求见[原生边界方案](../../../.agents/notes/proposed/architecture/2026-10-31-native-browser-native-layout.md)。

当前 macOS 候选使用 [Root 工厂](../electron/native-root-window.ts)组合 `BaseWindow` 与显式 Root `WebContentsView`，Main 将 Root 自身的物理宽度限制在左栏，浏览器页及独立标签／工具栏宿主在统一原生布局批次更新 bounds。Root 的完整逻辑布局由 Main 独占的固定 UI viewport 保持；该能力不进入 Agent 页面 registry 或浏览器工具。普通 browser-live 路径不隐藏网页等待 Root 绘制，也不显示旧 PNG。其他平台和尚未取得新宿主资格的状态沿原呈现路径；本次不据 macOS 原型授予其他平台资格。

正常开发启动暴露本轮Root工厂的回归：隐藏窗口尚无可截取surface，首帧`capturePage`抛`Current display surface not available for capture`，经原有有界启动通道显示为`native_startup_failed`。已移除截图准入，Root只在自身实际loadURL／loadFile成功且未关闭、未被后继加载替代时通知Main允许显示；不伪造BaseWindow的`ready-to-show`绘制事件。截图失败不再阻断应用启动，真实加载失败仍原样拒绝。直接回归7项55断言与Desktop类型／格式检查通过；沿原隔离HOME／Profile的真实开发启动链取得`Service ready`、可见且稳定Root界面、退出0，无模型请求。该启动修复不授缩窗无闪烁资格。本机原始证据已缺失。

尺寸更新现按“两个输入、一个最终应用入口”收敛：窗口事件与Renderer有效量测由[controller](../electron/native-browser.ts)保存原量测基准，统一经`applyCurrentLayout`按当前窗口／zoom计算、向内取整和比较真实View输出。Chrome host不再独立订阅resize，`layout`不再隐式请求metrics；Root裁剪、Chrome／page／输入盾的同值原生属性不重复写入，几何相同仍推进准确scope／revision、控制和原witness／ACK。native事件先废弃旧坐标，再合并更新；首次／兼容同步量测回执与非托管Root职责保持，稳定hosted校准的后续异步切口见下文；不新增协议版本或通用布局框架。

Root viewport沿原host的`syncViewport`按desired／inflight／applied及准确Root epoch／frame／zoom去重，成功才记applied，保A已应用→B在途→最新A的最终恢复；新绑定复用同值metrics仍须完成自身prepared与fresh hosted确认。过期文档成功或拒绝不影响替换Root，当前连接失败仍收口。页面及输入盾布局完成后广播，按实际接收者／frame、快照与envelope身份省重复投递，保新revision地址echo；CDP返回不是像素提交确认。

本次135项1697断言定向回归、Desktop类型／格式、Core边界与测试归属检查通过。组合运行曾受Electron mock和React Refresh全局状态污染，失败日志保留；按原isolated文件分进程验证通过，未为此改产品断言。冻结生产组件实机`attempt-006-layout-owner`完成受控原页、表单、固定阅读段落和真实缩放／1.25倍验证；后继HTTPS断言沿用旧版正文而失败，后续步骤未执行，原记录不改绿。相同制品`attempt-007-layout-owner-https`补读当前公开HTTPS正文并完成真实缩放恢复／header拖窗，原页身份、导航和timeOrigin保持；私有采样77条metrics、相邻同参重复0、同值bounds写0。两轮与真实开发启动链均退出0，冻结运行期间源码差异0，模型账本仍504。当前只授本轮尺寸提交与去重资格；006缩小阶段仍有窄灰带（window PTS1.850000），007恢复扩窗也有窗口内深灰带（process PTS3.425000、display PTS3.466667），整体无闪烁资格未取得。启动复核的范围限于当时的本机候选，不覆盖普通发行构建或跨平台资格。本机原始证据已缺失。

后续原生布局可行性验证也未取得无空带资格：固定Electron44.3.0的实际二进制具有`contentView.setLayout`，隔离原型让三个独立WebContentsView的边界仅由原生布局回调计算，不在JavaScript resize事件内写bounds。真实系统缩小／恢复保留原HTTPS文档、timeOrigin和左侧输入；但窗口帧64（PTS1.141667）及桌面帧31（PTS1.155000）均露出13图像像素宽的窗口品红底色，与窗口外紫色隔离背景明确分开。连续审查覆盖窗口242帧、桌面145帧；记录不支持“提前到原生布局栈即可同帧出像素”。该原型没有生产Root逻辑viewport、CDP或工具接线，不接入普通源码，也不重复等价实机。Main正常退出0，登记子进程均消失，用户原开发客户端出生身份保持，模型增量0。后续须核原生窗口与独立网页surface的同步边界，不能仅凭布局回调更早、启用实验开关或上游其他平台修复宣称本机问题解决。本机原始证据已缺失。

原生窗口等待候选也已取得反例：固定[Chromium默认关闭AsyncLiveResize](https://github.com/chromium/chromium/blob/152.0.7977.78/ui/base/ui_base_features.cc#L70-L80)，[Electron delegate](https://github.com/electron/electron/blob/v44.3.0/shell/browser/ui/cocoa/electron_ns_window_delegate.mm#L133-L205)没有转发对应父类入口；这不解释默认配置失败。私有`native-layout-manager-002-async`只对准确测试窗口的delegate保留原取消／尺寸处理，再调用实际Chromium父类，并补配对结束通知；实际74次变化确认inLiveResize且父类返回旧尺寸，随后由[compositor帧到达路径](https://github.com/chromium/chromium/blob/152.0.7977.78/components/remote_cocoa/app_shim/native_widget_ns_window_bridge.mm#L1761-L1804)更新外窗。原文档及输入保留、Main和登记子进程正常结束，但窗口帧61（PTS1.083333）与桌面帧34（PTS1.141667）仍明确露出内侧品红带，因此不能将该实验开关或私有注入带入普通产品。两路PTS各归自身源，不能作严格同刻对照或据此宣称比001改善。下一步若进入引擎补丁，需单独处理原生网页视图边界与外窗的实际提交时序；目前没有验证成功的修复，也未认定必须维护引擎分支。普通源码未因这两次原型变化，整体视觉目标仍未完成。

2026-10-31用户随后明确选择“先保留当前实现，明确保留缩放缺口”。当前源码及已验证的统一尺寸入口／同值去重保留，不接入上述失败原型，不继续引擎补丁或新增结构试验。窗口缩小／恢复时的边缘空带与闪烁仍为未解决缺口，不能授无闪烁或完整发布资格；原始失败、unknown及普通构建未覆盖范围不变。本次按该确认范围完成文档收尾，复用未变源码的既有验证，不再启动客户端、Service或模型；模型账本保持504。本轮新实现仍留工作树，未追加stage、commit或push，原生分栏Note保proposed。

用户新增“未打开浏览器，双击缩放主窗口也比原分支明显黑边”的实际反馈后，仅重新打开普通Root缩放回归。`8713074c3`将macOS所有主窗口从BrowserWindow改成显式Root组合，非托管Root也通过setImmediate延后resize；`e8ac56fe2`的同值去重未改变该时序。现在[Root工厂](../electron/native-root-window.ts)仅在未托管浏览器时，于原生resize回调内同步跟随全窗尺寸；已托管Root仍保物理裁剪，由原browser controller负责布局。去掉Root自己的queue／cancel接线，同值原生写入、页面身份、关闭与已托管回执约束保持；不改引擎、重挂contentView或恢复截图替身。Root新断言已在旧实现上复现时序失败，受影响host回归也从延后等待改为同步跟随断言，继续核同值不写、已托管不被全宽覆盖、关闭后不更新和独立viewport同步；Root／host／布局队列分进程38项296断言、Desktop类型与三文件Biome、Core边界及测试归属检查通过。

无模型调用的本机对照覆盖001冻结修前／修后工厂、同受控文档，真实标题栏双击各完成放大和还原，81次resize中原Root均仍为上一尺寸，修后为0次不匹配；连续桌面源直接确认修前窗口内大L形空区和旧宽内容滞留，修后未见同类大空区。001的classic因夹具误将BrowserWindow的contentView当作隐藏主WebContentsView而未执行，原失败保留；002只补此前未执行的同Electron BrowserWindow基线，不重跑前两段。003用最新源码的真实开发客户端，Main55791实际只存在原Root、未打开浏览器页，双击1100→1512→1100且同文档／timeOrigin保持，82次resize全对齐；连续桌面帧39–78（PTS0.916667–1.783333）及103–158（PTS2.300000–3.616667）未见大L区、整块黑空或旧布局回闪。三组Main均退出0，录制自然结束，003真实开发进程已只读核absent；模型账本仍209＋295＝504。窗口源固定画布会裁掉动画后的部分窗口，以完整桌面源核边界；修后、真实UI和BrowserWindow基线仍有短暂细窄暗边／阴影外观，不授像素零边或此前右浏览器缩放缺口的通过资格，也不代证普通发行构建和其他平台。该局部修复未默认暂存或提交。本机原始证据已缺失。

用户新增“网页出来后拉伸很卡”，并指出慢速动作不足以重现后，本轮仅重新打开响应性问题，页面固定为用户提供的`https://www.baidu.com/`。同值`BrowserPageHost.present`此前仍触发decorate／changed，现同值直接返回，独立导航／phase／光标变化的paint保持。慢速对照中重复装饰194次降至0、状态投递71次降至0，但Main CPU约20.94%→20.25%，Root也未出现严重停顿；这只能证明去掉重复工作，不能解释或否定用户的快速拉伸卡顿。

高速对照改用同一准确PID／birth／窗口身份护栏的原生输入助手：一次按住窗口边缘，八段400px往返，每段24步、每步请求间隔4ms。每次事件还核对系统窗口，实际整段约2秒，不将请求间隔冒称实际拖速。冻结生产组件基线`hosted-resize-fast-baidu-001`在已经包含上述同值去重的情况下，Root最大rAF间隔466ms并有474／300／301ms等长任务，Main最大事件循环停顿约471ms；百度和独立Chrome约9.3ms、无长任务。同步布局handler本身小于0.5ms，但Root每次量测仍`sendSync`等待Main，现有证据支持其与Main原生live-resize／合成等待形成阻塞链；未取得原生栈采样，不把具体AppKit内部函数当作已证事实。

当前[Pane](../src/native-browser-pane.tsx)、[preload](../electron/preload.ts)与[controller](../electron/native-browser.ts)对已稳定hosted的正向校准改用同一布局channel的异步invoke，只保留一个在途请求；其间变化只标dirty，完成后重新量测当前DOM，不排队旧矩形。Main在推进witness／revision／anchor前核当前窗口尺寸、真实active／visible页、已有presentation、准确scope和ready Chrome binding；异步入口不能首次显示、恢复已隐藏页或切换目标。隐藏不排在正向请求后面，旧scope／卸载／迟到回复不能复活展示。首次绑定、bootstrap、未托管兼容路径和不含新可选端口的旧preload保持原同步路径；Main窗口投影及坐标即时失效职责不变。工具、协议版本、Agent Loop、页面与租约身份均未改变。Main／preload变化必须完整重启客户端才生效，单独Renderer HMR仍可能使用旧桥的同步兼容路径。

曾尝试“仅窗口尺寸不同才异步”的候选`hosted-resize-fast-baidu-002`，但回到同尺寸和ResizeObserver重入仍进入同步路径，实测Root最大982.5ms、Main约967ms，已否决且保留失败。稳定hosted一律异步的`003`在同一输入助手下同步调用0、异步138，Root最大9.2ms／无长任务，Main最大约24.2ms；Main CPU约36.5%，不能将延迟下降写成CPU下降。连续桌面动作帧6–107（PTS0.600000–3.050000）及窗口源交叉核对确认正文和边界持续跟随、未见原停滞／整页消失／旧页闪回；但桌面帧78（PTS2.058333）仍有窗口内部宽灰余带，完整无闪烁资格仍未取得。纯分栏补验`hosted-splitter-baidu-002`保持原生外窗尺寸，真实Root裁剪宽度1055–1175，sync0／async164、Root最大9.6ms／无长任务，Main最大约14.3ms；连续过程未见整页隐藏或同类宽灰带。该段桌面录像被另一应用的系统本地网络权限弹窗遮挡，未操作弹窗。用仅录制 Kite 窗口的原片核对被遮挡的正文。两轮原网页和Root的timeOrigin保持；百度初始页input:null、scrollY:0，不冒称验证了实际填值和非零阅读位置。纯分栏`001`未正确命中零宽分栏句柄、输入前失败，原记录保留，002只补此前未执行的动作。

完整开发链补验也保留夹具失败：`hosted-fast-live-ui-001/002`的私有低层输入未成功提交网址，未执行拉伸；003补完整字符事件和准确可见地址栏后虽已打开百度，但连续录像确认只有鼠标移动，真实窗口并未拉伸。原因是私有episode在Main内用execFileSync等待输入助手、阻塞了原生事件处理；其Root约9ms仅证明静止renderer在绘制，不授高速缩放资格。外部驱动的冻结组件基线没有此夹具问题，原几何轨迹和连续画面仍有效。

仅补此前未执行的完整UI段的`hosted-fast-live-ui-004`使用异步子进程，并新增实际resize次数与尺寸跨度断言；最新源码、真实隔离Service／开发UI的Main3211记录143次resize、宽度1089–1489，原宽1472、末宽1489，不冒称完全恢复原尺寸。Root／百度／Chrome最大rAF间隔分别9.4／9.2／9.3ms、无长任务，原WebContents与timeOrigin保持，录制自然结束且Main正常退出0。已审display连续动作帧28–141（PTS0.608333–3.175000）、process关键连续时段及两路稳定末帧，原片hash保持；窗口真实往返、Root持续跟随、右页保持可见，但仍有内部灰／紫暗余带和气泡／输入区短暂裁切后重排。display帧88（PTS1.833333）还明确出现网页上下段边界不一致、左侧留白条和旧输入边缘残片；process帧88–95（PTS1.816667–1.966667）未复现完全相同的分段，仅见内部灰带与布局跟随。两路PTS非严格墙钟同步，不能排除桌面源反例，也不能把残片直接定因为应用、引擎或采集时机。末帧聊天、输入区与百度页面正常保留，该轮仅支持响应性改善，不授全过程无撕裂／无灰带或普通发行构建资格。

本轮Root／host／队列未变部分复用已核38项296断言；受影响Main、PageHost、Pane DOM和真实preload bundle分别75项1130断言、75项432断言、20项287断言、8项103断言通过，覆盖异步首次准入拒绝、scope／sender／frame／revision／尺寸预检、hide／close迟到、同尺寸ABA、单在途最新量测、旧桥兼容及同步／异步错误一致。Desktop类型、12个变更源码／测试的Biome、Core边界、测试归属、生成API、文档结构与working diff文档影响检查通过；PageHost测试的9处旧any警告保持，未为本轮扩改。产品手册的页面保留、控制和恢复承诺及Native release的安装／发布门禁已核对，本次不改变其语义或授予新发布资格。本轮零模型，独立账本209＋295＝504，原unknown保持；当前改动未默认暂存、提交或推送。本机原始证据已缺失。

2026-10-31用户随后在本地客户端确认：存在浏览器内容时，缩放性能比此前明显改善，但仍未达到流畅。该现场反馈与本轮响应性改善的有限结论一致，不将其记成整体缩放完成；原灰带、裁切及旧布局残片的未解决状态保持。本次按用户明确要求保留当前改动并本地提交，不推送。

用户继续指出完整`desktop:dev`的帧率低于隔离例子，且空会话也慢后，本轮只重新打开帧提交节奏。此前rAF约9ms并不证明画面持续产生新帧。真实开发链基线`hosted-frame-live-dev-001`在同样百度高速动作中，约1061ms内116次原生resize，Root边界仅在回调采样中观察到33次变化；网页自身Layout／Paint很小，但引擎DrawFrame有约132ms空档。该基线使用完整Service／Vite UI、简短会话及原隔离Profile，不是组件夹具。

完整客户端特有的成本位于[Main](../electron/main.ts)的浏览器scope读取：每次为四个身份字段调用完整`NativeCaller.state()`，连同caller／answer／workspace-removal等同步持久记录读取、解析与校验以及其他submission克隆一起组装；这与当前聊天是否为空并不等价。组件夹具的scope是常量，不能代证此路径。[NativeCaller.browserScope](../electron/native-caller.ts)现与`state()`共用同一`observedSelection`逻辑，逐次读取当前内存中的准确store／session／Caller generation／selection，不缓存authority，也不装配无关UI提交记录。原完整state、journal错误与持久提交／查询的完整性检查保持；同选择loading、完成权限失败、观察丢失、ABA、child及原presentation/input的deleted差异均沿原谓词。

仅在保留完整state热路径时提前原生布局的私有`003-direct`虽让104次几何事件立即跟随，Root绘制提交反而下降，未采用。去掉该成本后，`008-schedule-compare`在同一完整开发客户端、同一百度文档内分别以相同起始尺寸执行queued/direct：均122次真实resize，Root观察到的几何变化62→122、中位间隔17→9ms，等长动作窗内Root DrawFrame71→125、中位提交间隔16.2→8.2ms。此组合才进入[controller](../electron/native-browser.ts)：已prepared的hosted页在原生resize回调内调用原`applyCurrentLayout`，先使旧坐标失效并取消尚未执行的bootstrap队列；未托管、启动与恢复阶段保留原队列及即时输入屏障更新。唯一几何owner、Renderer异步校准与准确页面身份保持，没有新引擎或协议版本。

最终实际源码的`hosted-frame-live-dev-009-final`沿完整`desktop:dev`、同一120Hz／DPR2显示器先做无录屏、无人工rAF、无并发离线检查的trace；约1064ms的真实原生动作区间有124次resize、124次观察到的Root边界变化，中位间隔9ms。下表按真实首末resize时间对齐引擎DrawFrame，墙钟对齐精度约1ms；数值不是屏幕内容FPS或跨机器基准，静态内容没有新帧也不自动计为掉帧。原始字段、reporter状态和切窗方法归该目录`FRAME-ANALYSIS.json`。

| 引擎绘制提交间隔 | 修前完整dev001：中位／P95／最大 | 修后实际源码009：中位／P95／最大 |
| --- | --- | --- |
| Root | 14.44／35.11／62.85ms | 8.72／12.71／18.15ms |
| 百度页 | 33.61／66.59／132.24ms | 8.33／9.10／18.27ms |
| 独立Chrome | 33.43／73.42／133.95ms | 8.37／10.12／22.79ms |

009随后用独立动作录制连续画面，不把两路录像采样率算入上表：186次真实resize、宽1089–1489，原Root与百度WebContents／timeOrigin保持，两录制自然结束、Main39373正常退出0，执行前后源码hash无变化。连续画面已审display动作帧21–146（PTS0.608333–3.400000）、process关键连续时段及两路稳定末帧：窗口、分界和主要输入布局持续跟随，未见整页隐藏、Root黑空、系统框或004那处明确上下分段白条；仍见内部灰／紫边带及快速反向时气泡／输入右缘短暂旧范围裁切。该片未见同类分段不抹去004原反例，帧提交改善不授无灰带、无裁切或像素同步资格；普通发行构建及其他平台也未因此取得新资格。

本轮Caller54项593断言、Main生命周期35项417断言（另3项Windows跳过）、原生capture76项1162断言通过。Main的真实Caller refresh／ABA／权限失败接线保留，并断言浏览器不调用完整state；旧手写UI state谓词反例已归位到真实Caller测试。capture覆盖无需await即可投影、旧坐标立即失效、已prepared取消旧bootstrap任务、晚到任务不复活及未prepared仍即时释放人工输入。本轮共165项2172断言通过（不重复计入定向子集）；Desktop类型、六个变更源码／测试的Biome、Core边界与测试归属核对及文档结构／影响检查通过。当前产品手册的权限、页面保留和恢复承诺及Native release资格保持；本轮零模型，实际账本仍209＋295＝504，009登记Main与子进程出生身份均已只读核absent。Main测试首轮因沙箱loopback EPERM未进入产品断言，原失败与允许受控本地端口后的通过均保留。私有构建的精确源码／类名护栏及脚本准备失败没有启动客户端，不计产品运行失败；007可能与离线类型检查重叠，只作集成证据，不作严格性能对照。该次对照没有重跑天气或模型任务。本机原始证据已缺失。

用户确认上述resize已顺滑后，本轮只处理右栏边框拖动折叠仍显示网页。真实完整开发链修前`hosted-panel-collapse-001-before`的Main57804复现：Panel已零宽，UI仍发布可见；Main先隐藏网页及Chrome，16ms后迟到ready沿旧`drawnRequest`再次显示，直至松手后才最终隐藏。原生指针在折叠位置保留700ms后释放，不能将该反例描述成松手后永久无法隐藏。[SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx)现由实时layout通知更新实际折叠可见性，完成通知仅确认用户关闭意图；同值布尔通知直接早退，不增加逐像素几何读取。[Main](../electron/native-browser.ts)收到通过scope／revision校验的普通Renderer显式hide后，退休旧drawn证明，迟到Chrome ready不能复活旧呈现。内部suspend／bootstrap临时隐藏及专用presentationKey交接保持原证明规则；页面对象和控制租约不随呈现销毁，重新显示需要新的有效量测。

修后`hosted-panel-collapse-002-after`使用最新冻结源码、完整Service／Vite UI及同一隔离Profile，Main61788实际打开HTTPS百度。拖到零宽后，网页与Chrome在保持按下和松手期间均未重新显示；收起状态下再缩窗仍隐藏。随后点击原“标签页”按钮，恢复同一page2、原URL及timeOrigin，没有新建、导航或刷新。两路连续画面已审收起／保持／松手、闭栏缩窗、展开及稳定末帧：未见旧网页或工具栏在隐藏阶段回闪；关闭瞬间仍露出一帧宿主底色，展开时先出现标签壳、后恢复正文，不能称全过程无空隙或原生同帧提交。原resize灰带与裁切限制不据此升级为通过。两客户端均正常退出0，录制自然结束，修后执行前后源码无漂移；修前失败与修后复验分开记录。本机原始证据已缺失。

本次[UI回归](../../../packages/ui/test/isolated/desktop-session-page-render.test.tsx)6项83断言、[原生capture回归](../test/isolated/native-browser-capture.test.ts)81项1223断言通过，含旧generation／revision的hide不得撤掉新证明、旧ready及迟到正向量测不得复活、内部suspend／HMR保留和新有效量测恢复原页。UI与Desktop类型、四个变更源码／测试的Biome及必要边界／文档检查通过；未变性能路径复用上述证据，不重跑天气、模型或帧率对照。此次仅取得完整开发客户端的折叠隐藏与原页展开资格，普通发行构建和整体无闪烁资格保持原限制；零模型增量，实际账本仍209＋295＝504，未暂存、提交或推送。

2026-11-01用户新增resize双标签／中间空栏截图后，冻结完整dev的`hosted-resize-root-chrome-001-before`已取得同形反例：168次真实resize、宽897–1497，Root header虽inert／aria-hidden仍绘制；另在两边窗口同宽的样本中，原生分界仍比DOM分界右移约120px。两个原因分别修正：托管header视觉隐藏、保留量测高度；[连续投影](../src/native-browser-bridge.ts)返回受约束后的组尺寸，[Main](../electron/native-browser.ts)用独立nativeProjection逐次推进最小宽度导致的比例历史。新接受的Renderer量测重置预测，撤下／Root替换清除；原presentation、drawnRequest与输入proof不由预测改写，同尺寸不累计舍入。真实Panel库1400→820→1800回放旧误差300.4569px，新路径小于1.5px；没有同步IPC或旧截图补偿。

对应`hosted-resize-root-chrome-002-after`的Main75825实际178次同参高速resize，宽897–1497，Root header全程hidden。连续画面未再出现双标签，原先的大段独立Root第三栏明显收窄；同宽近时序样本最大偏差约8.75px，仅是日志配对，不是同帧像素证明。display原帧49／PTS1.008333仍见约114物理像素的旧pane残区，72／1.533333有内部紫带，83／1.791667有局部边界分段；不能写成空栏、灰边或裁切全消除。原Root／百度文档保持、正常退出0，过程与hash复核归两目录review。此新反例不改写此前帧提交节奏改善，也不恢复已暂停的引擎补丁调查。

用户随后新增已加载tab切换严重闪烁。`hosted-retained-tabs-003-before`真实4次Baidu／Example往返，每次Root物理边界1175→1472→1175，复位区间16–19ms，连续画面取得标签及正文短暂暗空；未读到聊天文字确实撑到全宽的像素，不把bounds记录扩称该视觉反例。当前[Pane](../src/native-browser-pane.tsx)保留后台资料端口并在layout阶段发布，而只为可见页安装呈现effect；旧可见页退出仍准确隐藏。Main仅在同scope、同Root环境、已列出的真实HTTPS原页及当前几何均合格时原位轮换wire身份，保Root／Chrome物理宿主，暂停旧页；新ACK和新量测前不能操作新目标。未确认交接在1500ms内退回完整Root，关闭、跨scope、未知页／导航身份变化与真实错误保持原撤下规则。

`002-after`附带的首次切页夹具只用了DOM click，未触发Radix mousedown，实际page5始终可见、mutations为空；只作未执行记录，不授切页资格。修正输入并核准确目标visible后才有003基线。第一版修后`004-after`仍实证4次Root复位，原输入／文档保持不能覆盖失败。`005-diagnostic`单次IPC／调用栈定位：新B快照先绑定，随后B旧inactive effect的cleanup及新inactive effect仍发null，将新目标撤掉；修复只让可见owner安装呈现effect，后台不分配revision或订阅量测，重新选中取得fresh量测。005两次私有编译符号护栏在客户端启动前拒绝，随后使用窗口调用栈和IPC只读诊断，未改普通客户端或放宽呈现校验；旧失败保留。

阶段制品`hosted-retained-tabs-006-final`的Main83828以同一隔离Profile、冻结源码完成4次真实Baidu／Example已加载页往返。每次准确目标可见、原页隐藏；Root全宽复位0次，Chrome隐藏0次，原两WebContents／timeOrigin及百度输入`kite retained tab check`保持，没有新建、导航或刷新。scrollY实际为0，只核0保持，不授非零阅读位置资格。两页均hidden的原生调用记录仍有19–23ms间隔。连续原片进一步确认：process原帧79／PTS1.391667、105／1.833333仍有整块正文灰空，下一样本恢复，而工具栏保持；前两次已查样本未捕获灰空，不能据此覆盖后两次反例。因此006只通过宿主不拆装与数据保留，正文闪空尚未收尾，当前沿已有输入屏障验证准确旧live页到新页的短期交接，不使用旧截图或旧refs。

本次最终受影响的UI标签23项407断言、bridge11项137断言、capture98项1423断言、Pane DOM20项292断言、ChromeRoot真实组件14项148断言、Chrome host47项347断言，共213项2754断言通过，包含实际Panel比例历史、同尺寸无漂移／新量测重置、后台无呈现observer／revision、切页仅旧可见owner撤销、fresh ACK及1500ms未确认回退、scope／导航／Root环境／旧事件拒绝。UI与Desktop类型、11个变更源码／测试的Biome、Core边界和测试归属通过。产品手册页面保留与控制承诺及Native release资格已核对，预期不改；这些UI制品不新增普通发行、跨平台或真实模型资格。006八个负责源码hash执行前后无漂移；本轮所有实际客户端及录像正常退出0、模型零增量，独立账本仍209＋295＝504，旧unknown与失败保持，未暂存、提交或推送。

正文交接现由[Host](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/electron/browser-chrome-host.ts)保存准确旧／新binding、view／token、Root frame／metrics、原viewport与单次key；[controller](../electron/native-browser.ts)只有在旧页仍合格且`displayShieldReady && inputShield.available()`时保留旧live view，逻辑呈现和旧proof仍撤下。尚hidden的新页移到旧页下方，旧层不拆装，原生输入shield置顶并按旧viewport拦截人类页内输入／焦点；不增加全局keyboard或toolbar门，后台Agent输入与当前合法UI动作保原路径。新页经原fresh ACK／当前量测显示后，一次自身`capturePage()`只作为完整帧就绪依据，前后核scope、key、旧／新token、frame、导航、revision与几何；图像不编码、保存、展示或返回模型。每页最多一个未决读取，失败、1500ms期限及resize／scope／nav／close／crash／Root变化按准确key撤旧；迟到结果、ABA或第三目标不能藏掉当前页。

`hosted-retained-tabs-007-live`的Main98114正常退出0，冻结源码完成4次准确目标切换。每次读取目标自身完整帧时，旧／新页实际均visible、旧live层在目标层之上、原生shield在最上层且viewport完全相同；4次读取均非空592×1406，耗时20／5／11／10ms，随后才撤旧。Root没有全宽复位，Chrome未隐藏，原页身份与百度输入保持；scrollY仍只覆盖0。该记录核实真实native层级和shield位置，不把它扩称为全部物理键鼠／IME验收。两路连续像素已完成4切与稳定尾复核：display101个、process145个导出样本中未见006正文灰空、工具栏撤下、重复标签、全宽聊天覆盖，或目标正文出现后再闪回旧页；第三次process79／1.375000为完整Example、80／1.391667为百度，第四次103／1.816667为百度、104／1.833333为Example。仍有标签／地址先换、旧live正文保留至目标就绪的短暂阶段，不能称各surface原子同帧切换。解码退出0、原片hash前后保持，当前范围只覆盖该开发制品已加载tab切换；普通发行和此前resize灰带／裁切资格不升级。原帧与逐段像素复核归该目录review，006灰空原例保留。

用户继续明确了007未覆盖的两条生命周期：新建B并导航后返回A、关闭当前B自动回到A。`hosted-tab-lifecycle-008-before`冻结开发制品Main94471复现前者：process原帧70／PTS1.233333、display44／1.275000整条右栏（含标签与工具栏）灰空，下一样本才恢复百度；新B初次导航也记录正文灰帧。B当时已报告loading=false，不能把网络加载结束当作呈现交接已完成。该轮close夹具在派发前找错X位置，原失败保留，不授关闭回退资格。

当前原生呈现把宿主几何与旧网页的可用性分开：同scope／Root环境／实际几何仍合格时，新tab绑定、同id导航换wire、旧页loading或被真实关闭不自动拆Root／Chrome；新目标仍要fresh ACK与当前量测。`prepareBrowserPresentation`仅在Root用户意图下，为准确现存目标准备一次自身当前完整帧；100ms未就绪退正常fresh路径，ready最多等1500ms采纳。目标放到原live页下方并置原生shield；内部图片不编码、保存、展示或给模型，尺寸变化先退休旧坐标依据，未采纳准备不授模型截图或控制证明。每目标最多一个在途读，每次独立意图的取消key不共享；晚到key不能撤掉后来的准备或已采纳目标，导航／Root／scope／几何变化按准确事实取消。

[Root](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/src/native-browser-chrome-root.ts)在同一次React提交内立即撤掉旧资料端口的动作资格，只把父active尚未更新时的正负端口发布聚合到提交末，避免卸载中间的null。`useSessionTabs`的可选预备先于选择／当前页关闭；子标签先发布继任A的正快照，父layout effect在同一同步commit派发真实close(B)。Main收到close仍立即unregister、删除并销毁实际WebContents；ready目标A的保留不再依赖B存活，不伪造旧page.alive，不延迟真实关闭，也不把准备当作新控制租约。后台／最后／非浏览器关闭保原路径，未提交意图、ABA与scope变化取消准备；UI250ms外层期限只防桥悬挂，迟到receipt按精确key取消。

`hosted-tab-lifecycle-009-after`的Main3563修后实测仍失败，原例完整保留：新建后返回A已未见008整栏闪空，但当前B关闭后，process116／PTS2.225000先露百度，117／2.241667正文又撤下，display89／2.266667与90／2.283333对应；稳定尾仍空白。B实际destroyed=true，A原文档／输入仍在但hidden，不能计关闭回退通过。原driver.log确认A的onReady→automation.present／paint→publish→syncInput读取已销毁来源的WebContents为空而抛TypeError，随后Root发布失败走fail/null并撤宿主；不是100／1500ms期限。普通fake仅置destroyed=true仍保对象漏测，现按真实getter清空补回归。另一次原生层级记录确认，把原已在B下方的A按旧sourceIndex重新插入，会因移除时索引左移而放到B上方；当前仅当目标原在源上方才移动，已在下层的目标不拆装。009对新B capture的首次空URL包装盲区不作“未捕获”的产品结论；下一受控制品在创建时包装准确自有view并在调用时记录。010诊断制品仅离线准备，未启动，直接验证上述原始错误闭环的修正。

`hosted-tab-lifecycle-010-final`的Main8110使用最终冻结源码通过两条实际流程：新建B导航后返回A、再选B并关闭回退A。三次目标自身完整帧均为592×1406，分别4／3／14ms；每次旧source和目标均visible、source在目标上方、原生shield在source上方，viewport相同。B最终真实destroyed，A仍为同一WebContents2／timeOrigin且输入`kite retained tab check`保持；scrollY仍只覆盖0保持。第一次返回A起Root全宽复位0次、Chrome隐藏0次；退出前12个负责源码hash与构建相同、drift为空，driver无009异常、无verification-failed，Main和两录像均正常退出0。准确制品路径的进程已只读核absent，用户原客户端未操作；模型仍209＋295＝504，没有新增调用。

本次必要受控回归为Host51项375断言、capture116项1597断言、preload-bootstrap9项123断言、UI标签34项491断言、ChromeRoot真实组件15项170断言、SessionPage6项83断言，共231项2839断言通过。新增失败均先红后绿，覆盖真实销毁getter、paint／changed重入、原下层不拆装、100ms延迟timer、1500ms过期、独立key和晚到取消、准确邻居／后台／最后关闭、同scope快速往返与重复同目标。UI与Desktop完整类型、相应格式检查通过；旧Pane与连续投影未变部分复用前述适用证据。当前开发源码涉及Main／preload，必须完整重启`desktop:dev`才加载；Renderer热更新不能让仍在运行的旧Main取得本次原生修复。

010两路原片已完成操作区PTS0..4及最后0.4秒的全部导出样本复核：process237、display175个样本未捕获008整栏闪空、009 A出现后再被撤下、重复标签或目标正文已出后的旧页闪回。返回A的process67／1.183333为Example、68／1.208333为百度；关闭B的120／2.208333为Example、121／2.225000为百度，后续及12.000000末帧持续百度；display对应闭页91／2.266667到92／2.283333，11.991667末帧保持。两路解码退出0，原片hash／元数据未改。地址／正文仍不保证同帧，未导出中段不授逐帧视觉资格，录制采样节奏不当作App FPS。新B首次导航仍在process62／1.100000看到正文灰底，63／1.116667才出现Example，不将此次切回／关闭修复扩成首次载入零灰；原resize灰／紫带及局部裁切限制也保持。当前仅此开发制品的新建后切回与真实关闭回退切口取得有限`iteration_complete=ready`，普通发行、跨平台与全局零闪烁不升级；Core边界、测试归属、文档结构／影响及diff检查通过，未stage、commit、push或创建PR。原材料与逐帧结论归该目录review，008和009失败不改写。

用户随后反馈已加载tab切换时工具栏刷新闪烁，前述010对小图标透明度和工具栏DOM身份未授资格，本次只重新打开此展示切口。`hosted-toolbar-011-before`的Main13830以实际百度和知乎`signin?next=%2F`四次往返复现：header／form／input／reload每次全部换节点，刷新按钮实际computed opacity在1与0.45间变化。两页loading始终false、hasPage与canNavigate始终true，变化仅为fresh ACK／actionable；网页和Chrome宿主timeOrigin未变，没有网页或工具栏文档reload。原片和精确DOM／envelope采样保留，不把site STUN DNS日志当作Kite重新导航证据。

[独立Renderer](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/src/native-browser-chrome-renderer.tsx)现仅以Root scope作为React key保留整条工具栏；包含page id的owner／binding仍负责动作fence，不能为保DOM删掉页面身份。换页显式退休旧地址编辑、IME、echo和提交，立即展示目标地址；迟到旧回执不能给新页写unknown，失焦后旧IME最终input也不能成为新页地址变化。同页geometry仍保草稿、选区与IME，真正scope变化和null仍撤销。共享工具栏用`interactionPending`暂停导航按钮与form提交，并仅对真实可用的按钮保持稳定透明度；`addressReadOnly`只能收窄原编辑资格，不能覆盖真实canNavigate=false。busy、uncertain、真实加载／页面存在与历史能力保留原语义，原send／Root／Main准入均未放宽。

`hosted-toolbar-012-after`的Main17908以同URL和同隔离Profile完成四次实际切换：四类工具栏节点分别只保留一个身份，刷新computed opacity始终1；fresh ACK前按钮仍disabled、地址仍只读，页面事实不再被临时抹成false。原两个WebContents／timeOrigin及百度输入保持，Chrome文档没有重载；14个负责源码执行前后drift为空，无verification-failed，两录像和Main正常退出0，准确制品命令路径已核absent，模型账本仍209＋295＝504。driver内站点STUN DNS和退出时macOS task_policy日志原样保留，无009的Kite handler异常。连续像素资格按该目录review核实，不因DOM断言通过提前授无闪烁。

本次[Renderer回归](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/test/isolated/native-browser-chrome-renderer-dom.test.tsx)11项102断言、共享标签34项491断言、Pane20项292断言及[呈现回归](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/test/isolated/native-browser-chrome-presentation-dom.test.tsx)4项43断言，共69项928断言通过；新节点保留／旧编辑隔离及late input均先红后绿。同页geometry／IME、旧异步unknown、scope／null、实际控制限制和加载图标仍覆盖。呈现回归原有“隐藏即删除toolbar port”断言与此前已实施的后台资料保留矛盾，现核准确后台资料继续存在、旧port不能导航／刷新或开菜单，控件入口照常撤下；没有回退保后台资料的实现。UI／Desktop完整类型与五个变更源码／测试的Biome通过。Main／Host／preload及正文交接源码未变，复用前述适用证据，不重跑天气或模型。

两路原片的594×184原生顶部条带已精确裁切复核：011在process25／PTS0.466667、51／0.925000、77／1.375000捕获刷新图标暗帧，display19／0.491667和51／1.408333也采中；process第四切未采中，不能将DOM四次重建扩称为像素四次均失败。固定刷新区域亮像素指标在旧暗样本约125.79–126.22、稳定样本约240，012全部190个process及116个display条带均在238.45–241.23，未再见额外变暗。四次关键切换和稳定尾未见整栏空白、重复工具栏、旧地址／正文闪回或009式目标出现后撤下；完整窗口只授已复核的关键四切与尾，不将全部toolbar裁切扩称全窗全片逐帧。四原片hash与字节保持，准确范围和原图归各review/REVIEW.json。此次工具栏切换切口的有限iteration_complete为ready；文档结构／影响、Core边界、测试归属和diff检查通过，普通构建、跨平台、物理IME及原resize／首次导航残留资格不升级，未stage、commit或push。

用户新增首个tab输入网址后的强闪。`hosted-first-page-013-before`冻结开发制品以普通UI输入真实HTTPS百度，连续两路录像实证本地栏先撤、右栏全灰、正文先到而顶部仍灰；缺栏到恢复采样间隔166.667ms，其中全栏灰到正文出现33.333ms。Root在导航后约207ms即隐藏本地栏并裁剪，实际网页DOM-ready还要约219ms；Chrome的dom-ready并非React工具栏已绘制。原图、PTS及审查范围归该目录review，不能以012工具栏切换通过覆盖。

当前[controller](../electron/native-browser.ts)在原两步Root量测后返回`presented:false`，保留起始DOM和本地栏；完整Root下以准确viewport准备真实原页，复用文档ready，不申请Agent控制。Page自身完整帧与[Host](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/electron/browser-chrome-host.ts)当前Renderer提交、工具栏自身原生绘制帧齐备后才offer；fresh Root ACK核准确scope／frame／token／URL／revision和几何，采用原Page后才确认`presented:true`。实际准备不生成模型观察、编码或展示截图，当前Model坐标在改变sizeEpoch时失效；同exact请求重发保持等待。停止、导航、关闭、scope、resize和Root替换取消旧准备，每页单在途，fresh ACK有独立1500ms期限，准确失败保Root且不刷新／重开／重放导航。014修后未完成交接但保住Root，015单次私有诊断确认Chrome从0尺寸变成当前尺寸后直接capturePage返回`UnknownVizError`；据此首个surface等待自身真实新尺寸绘制帧；同一次准备中后继同尺寸revision已具有surface，只做单次当前帧读取，避免没有像素变化时等不到新paint。统一读取槽在旧capture完成前不释放，帧订阅结束后旧回调亦无权限。原两次失败和日志保持。

`hosted-first-page-016-final`的冻结开发制品Main44089完成普通UI首个HTTPS百度导航、同客户端新建B并输入HTTPS Example、A/B往返及真实关闭B回A。Page自身592×1406完整帧与Chrome自身594×184非空原生帧均在完整Root下取得，Chrome首帧后10ms才采用原页并发准确`presented:true`；新B也完成相同双帧交接。两个网址各只loadURL一次，A原WebContents／timeOrigin、输入`kite first page retained`与scrollY=0保持，B实际销毁；不授非零阅读位置资格。两录像与Main正常退出0、16源码hash前后drift为空，无verification-failed，准确制品命令路径已核无残留进程，模型仍209＋295＝504。driver保留3条`browser_chrome_stale_rendered`拒绝日志，不把正常退出或读取成功写成运行时无错误。

该目录review复核活动过程0–8秒及稳定尾：process441个、display311个全窗样本，另20张原生工具栏关键裁切。首开process52／0.958333仍为起始页，53／0.991667已为正文与完整工具栏；display43／0.966667至44／0.991667相同。新B首次导航、回A、回B、close B→A亦直接接替，未复现013约166.7ms顶部灰缺口、整栏灰黑空白、重复栏、旧页回闪或覆盖聊天；不扩称全15秒逐帧或系统各surface原子同帧。初次本地到原生工具栏仍有细小背景色与约2DIP内距差异。原片hash／字节前后保持，完整PTS与检查范围归review/REVIEW.json，013–015旧失败保留。

本切口的Main135项1845断言、Host77项764断言、Root preload9项125断言、Chrome preload1项23断言、Chrome bridge3项38断言、Native bridge11项145断言和三UI文件52项606断言，共288项3546断言通过。Host首次0尺寸DOM确认及同尺寸后继revision无新paint反例先红后绿；Main覆盖单边首帧不足、当前准确ACK、18种首问用例与独立ACK超时，不重跑模型补数量。UI／Desktop类型、14个本轮源码／测试Biome及适用边界与文档门禁通过，支持此开发制品首开与相关标签回归的有限iteration_complete；原resize灰带／裁切、普通构建、跨平台、物理IME和完整发布资格保持，未stage、commit或push。

[新对话准备页及首发等待](../../../docs/handbook/clients/desktop/README.md)隐藏浏览面板。[Root 回归](../test/isolated/native-browser-restore-root-dom.test.tsx)从已展开网页切入准备页，核对输入与旧页面令牌保持独立。重新接入时不恢复旧页，不导航、授权或创建会话。[正式会话接管](../test/isolated/native-new-conversation-dom.test.tsx)后才可按需打开面板。

以下未首发即打开网页的记录来自旧界面。[手动网页窗口回归](../test/isolated/native-browser.test.ts)在隔离宿主中直接验证草稿页面归属。请求、布局回执、菜单和关闭均核对页面令牌、Root 帧和代次。草稿页不借用旧会话，不授予 Agent 控制权。重新绑定原页面须保留表单与版本下界，不刷新或重放导航。取舍见[布局 Note](../../../.agents/notes/proposed/architecture/2026-10-31-native-browser-native-layout.md)。

`hosted-draft-page-017-final`在网页操作前被夹具的new-session aria-current断言拦住：项目选中时该按钮本来不标page，实际已进入准备页。018仅修夹具为真实新对话标题判据，17个生产源码完全冻结。`hosted-draft-page-018-final`完成发送前HTTPS百度显示、切已有Session隐藏、返回同Page与输入、短段resize及真实关闭；原WebContents/timeOrigin、`kite draft retained`与scrollY=0保持，正式Session清单始终不含该草稿。私有被动方法记录没有conversation.send或创建入口，导航请求仅1次，无grant，模型账本仍209＋295＝504。Main/录像正常退出0、无verification-failed，17个源码hash执行前后无漂移，用户客户端未停止；原截图逐字节保存到018的user-report.png。

018连续画面仅授功能通过，不授无闪：0–9秒活动及稳定尾的display344帧直接复核；process494帧由270帧直接观察与224帧完整PNG SHA精确相同映射覆盖。首次process1.108333有一帧深色空正文，1.125000出现百度；display未采中相同空帧。返回准备页约0.24–0.26秒短暂显示Tools再恢复原输入。resize在process3.283333有窗口内右灰带，关闭在display3.725000有一帧底部白色L残片，3.750000清除；稳定尾无残留。原图、PTS、sha/bytes及范围归018/review/REVIEW.json，不用phase断言或最终正确状态覆盖这些过程。

为核首次暗空尝试了019局部候选：真实viewport放在窗口clip外且保最终层级，再只移动位置采用，避免准备后重挂。实机返回`Current display surface not available for capture`，未采用网页，故放弃候选；019的BUILD、原始trace/录像和native-browser.candidate.ts保持。生产Main已逐字节恢复到018 BUILD所记录SHA，其他负责源码未变，复用018实际证据，不重复等价GUI测试。此候选失败不能作为空帧真实底层原因已定论，首次短空帧、返回起始区、缩放灰带及关闭残片继续保留。

本次适用验证：Main完整呈现文件155项2165断言通过，恢复018后draft定向20项328断言和Biome通过（其余未变完整结果复用）；桥/preload四文件27项407断言通过；五UI相关文件63项772断言通过，后继revision护栏补丁再跑Pane整文件29项356断言通过，最终夹具类型修正定向通过。Desktop/UI类型、13个本轮源码/测试Biome、Core边界、测试归属、文档结构/影响及diff检查通过。此iteration_complete只收束发送前持续不显示的功能阻塞；018已见的像素缺口继续保留，普通构建、跨平台、物理IME、FPS与整体无闪资格不升级，未stage、commit或push。

本轮继续修018剩余显示交接。代码上可确认三处不一致：草稿采用后再次移到Root上方；保留页restore只传id/title、Pane重建成空网址且自动展开240ms；最后关闭先销毁再移除标签、撤宿主也未确认Root目标帧。现草稿以独立展示owner接入同一Chrome双帧／fresh ACK／Root裁剪，不再在采用时重挂Page；正式Session scope及Agent注册保持分离。Root另发布单调context revision和准确owner，draft快照不能自授当前显示权，旧cleanup/快照/正布局不能撤销或复活新目标。

恢复按Main准确状态缓存有界显示hint，保留已知网址但不授presented、语义引用或截图坐标；实际采用仍须新证明。自动恢复直接使用最终栏宽，不启动240ms展开动画。当前网页回Root时先保留准确原生Chrome顶部条带并禁输入，Root展宽后按一次性key确认完整nonce帧及其后完整非透明清除帧，再真实hide/remove/close网页并撤条带。取消绑定页面token、Root frame/epoch、owner/context、尺寸，截图旧坐标同时退休；未知关闭只读state一次，不重发。此顺序保证真实关闭发生在Root绘制确认之后，不能单凭代码保证Root展宽至首帧之间没有暗空。

`hosted-display-handoff-020-final`完整重启开发制品Main92399，17源码hash录制前后drift为空。真实普通UI新对话发送前首次HTTPS百度、切Session隐藏、返回原页、短段resize与最后关闭均执行；百度导航一次，prepareClose/confirmClose/finishClose各一次，原WebContents/timeOrigin、输入`kite draft retained`及scrollY=0保持，草稿不进入正式Session清单。两路录像和Main/driver正常0，精确制品命令身份已absent，未停止用户客户端；没有conversation.send/创建/grant，账本实数209＋295＝504不变。driver仍有3条browser_chrome_stale_rendered拒绝日志，不授运行时零错误。020的review逐帧核0–9秒及末0.4秒：process493帧（229直接观察、264完整PNG SHA相同复用），display347帧（291直接观察、56精确相同复用），原片sha/字节保持。首开process64/1.150000起始区到65/1.166667正文直接接替，本轮未再采到018首帧空正文；返回改为约0.1秒可读准备态到原页，未再闪回Tools。关闭未见旧白色L，但process184/3.591667至189/3.675000、display149/3.625000至153/3.716667仍残留旧标签/地址和“页面已变化”，直到下一宽帧撤掉，因此020关闭体验不通过。离开草稿切Session在process100/1.916667有整列灰，display未采中；resize的process164/3.233333灰带及display138/3.258333短缺页也保留。功能通过不替代上述像素失败，不能授全过程无闪、FPS或系统同帧资格。

020新反例后只修旧Chrome内容寿命：Root-return且准确null意图时，Host envelope/read一并返回null，保内部binding和物理条带供Root nonce/清除帧确认；Renderer空宿主沿最后主题填当前strip背景，无标签/地址/短提示、输入或新View。`hosted-close-target-021-final`只录这一关闭切口（6秒双源），Main96942/driver/两movie正常0、17源码drift为空，无verification-failed，driver无020的stale-rendered日志。process7/0.133333原页到8/0.150000 Root、display6/0.166667到7/0.183333直接接替，已观察切口未再见旧bar/短提示、白L、nonce或新增白/暗空；不过process8–13右上按钮仍被空宿主遮住，14/0.258333才出现，约108ms分步UI仍保留。021复核覆盖0–2秒及末0.4秒：process128样本（72直接看、56完整PNG字节相同复用），display98全部直接看，原片hash/bytes前后相同。该有限证据不升级全场景无闪或系统原子资格，也不覆盖020仍有的切Session/resize灰列。原片与限定范围归021/review/REVIEW.json；不重复完整天气/模型场景。

本次Main完整179项2707断言、Host最终91项914断言、Native bridge14项218断言、Chrome bridge4项52断言、Root preload11项191断言、Chrome preload1项23断言通过，日志在本机root-return-capture-20261101和root-return-host-20261101；它们覆盖双帧顺序、draft/Session、无效/透明/旧帧、Root/scope/context/resize/重建取消、坐标失效和旧异步校准。Pane独立整文件30项362断言、SessionTabs独立整文件38项514断言、Chrome Renderer最终独立13项121断言通过；首次错误地合跑isolated DOM文件的4项HMR失败保留，按仓库隔离进程重跑后通过，未改生产来适配夹具。020退出后仅修Native关闭失败hint Map边更新边迭代的循环，改遍历快照；专项目标1项7断言证只读一次、不重发、移除canvas并可读失败，该分支未被020正常关闭路径触及，不重跑等价GUI。

按用户要求先将前轮39文件本地提交为`4137f24f6`，未推送，再继续021按钮延迟。Root-return收到准确null后，现仅将原Chrome View收小到覆盖实际nonce的保守左上矩形（通常124×7 DIP），更新同一保存fact的物理bounds；原receipt坐标、Root两帧、页面token/context和真实close顺序保持。先核原geometry，重复null不重写，取消/结束恢复原职责，下一正常layout重新给完整bar。zoom下界过保守、无法证明小矩形覆盖时保原strip继续关闭，不为优化制造失败。Host完整92项1047断言与Desktop类型/Biome通过，涵盖普通zoom/backing、最窄边界、实际palette包含、低zoom回退及九种取消/恢复。

灰列另只核一个有依据的新候选：固定44.3.0/Chromium152的Root `Emulation.setVisibleSize`并非纯buffer预留。私有root-visible-surface-001在基线同步helper后立即读点击而停止、候选0次；root-visible-surface-002-input-ack仅修异步真实事件回执，两个基线trusted点击均0→1后调用候选恰好一次。Root外层bounds仍700×760、字体/文档/表单/阅读位置不变，但原生帧1400×1520→2400×1520，WindowServer窗口/桌面原图均见Root洋红覆盖右橙/青区域，故明确否定并未接产品。两个Main正常结束/无源码漂移，原失败保持；没有模型/Service或第三次启动。不能据完整Root帧或getBounds正确授实际裁剪，原切Session和resize灰带尚未解决，未扩大引擎补丁或发行资格。

`hosted-close-mask-023-final`冻结制品Main8819实际把Chrome从297×92收成124×7；process9/0.158333、display10/0.191667的首个完整Root已同时有右上按钮，未复现021的75–108ms遮挡。0–2秒及末0.4秒的process133样本（77直接、56完整PNG相同复用）、display87全部观察，原片hash/bytes保持；后继小mask未见nonce/色条/白L/短提示。但process8/0.141667有一帧正文先撤、聊天仍窄且旧bar尚在，9下一样本才完整交接；display未采中该过渡。该反例保留，不把按钮修复授为所有样本无旧栏。

源码继续定位到`present(null)`在同一有效closing事实中仍提前hide原Page。现仅在准确capsule、原Map对象、shield可用且Page实际位于Root下时保留尚未销毁的真实live页，仍clear presentation/active并automation.present(false)；原Root两帧完成才hide/close，不重挂或保旧截图。取消时只撤准确旧对象且无新presentation的临时像素，并同步恢复shield，避免透明挡输入面残留。正式截图/旧坐标/旧异步布局仍拒绝，物理visible不新增Actor权限；通用后台CDP能力仍由原lease决定，不把输入盾当CDP权限栅栏。Main完整179项3050断言及两owner、18种取消边界通过；原首轮shield未收回失败日志保留，修正后不放宽断言。

`hosted-close-live-source-024-final`仅针对023提前hide的新因果复核。Main14656/driver/两录像正常0、17源码drift为空、无verification-failed；Root全宽+4ms、小mask+18ms，原Page没有提前hide，到+54ms真实关闭时才与shield/Chrome一起撤下并destroy。process9/0.158333完整Page到10/0.175000完整Root+按钮，display8/0.183333到9/0.200000同样直接接替，未再采到023窄聊天/旧bar/缺正文过渡；顶部原像素无nonce/色条/白L，稳定尾无旧网页闪回。0–2秒及末0.4秒的process128样本（72直接看、56完整PNG相同复用）、display102全部观察，原片hash/bytes保持。此资格限普通缩放下本次关闭切口，不升级系统原子提交、低zoom回退、跨会话/resize、普通构建、跨平台或FPS；旧020/021/023失败均保持。最新Desktop类型及定向Biome通过，UI源码未变复用前轮结果。本轮未新增模型，账本仍209＋295＝504；关闭修复随后本地提交为824966026，提交hook全部通过，未推送。

关闭检查点后按用户要求只读定位020剩余灰带，未启动客户端或新增模型／实机测试。切会话与resize不能归为同一撤页问题：离开草稿后，020原trace在点击+11ms发布目标Session context，+12ms将Root从1175展到1472并隐藏原Chrome／Page；Page没有销毁，返回仍为原WebContents、timeOrigin和输入。共享[SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx)同时在scope退休时调用排到下一rAF的collapseDetails，并开启宽度动画；CSS默认时长是180ms，240ms是动画标志清理时间。原生展宽／撤页和UI收栏启动时点确实分离，但trace没有Root compositor呈现回执，不能据此断言动画是process100灰列的唯一原因。

scope退休的局部修复已按后续授权实施：layout阶段取消旧details待执行动作并直接定目标布局，未决restore／selection不作关闭推断；目标detailPanel／任务编辑器保持打开。导航与右栏分别管理动画标志／timer，旧scope的右栏动画不进入新scope；普通手动开合仍有动画。机械布局不调用changeTabsOpen(false,false)，不把目标scope写入dismissedBrowserReveals。自动reveal和已有页请求提前到layout阶段；reveal去重按本次scope激活，不再让之前已显示过的原页阻止返回展开，用户显式收起记忆仍保留。移除任务编辑器退休时额外排队的collapse，统一按当前右栏意图处理。024只证明同一owner准确closing中的live页保留，不能直接推广为在新Session显示旧Session页面；context的6→null→8仍受选择与Caller freshness约束，不以减少状态次数删除这些守卫。

020的resize中Page与Chrome始终visible；恢复扩窗时Root实写为1025→1054→1025，同值bounds去重和唯一Main入口均已存在，不能把不同校准当作同值重复删除。嵌套Panel约束结算与Renderer量测交错起初只是推断，025后继新增完整layout输入和metrics起止，已定位中间值对应暂时放大的导航宽度，准确过程另列下文；尚无Root compositor提交证据，不能认定中间值从未呈现。导航栏保存宽度仍须保留：面板库在最小值钳制后只沿已受约束尺寸继续计算，不能独立恢复用户偏好。稳定正宽校准的合并也须先证明它们属于未呈现的中间布局；rAF先于ResizeObserver执行，单改成rAF或多等一帧不构成稳定证明。即使省掉1054，752→1025的首次真实surface展宽仍存在，不能宣称会消除灰带。当前仅修切会话调度，resize源码未改；后续范围和未采用候选继续归[原生布局Note](../../../.agents/notes/proposed/architecture/2026-10-31-native-browser-native-layout.md)，灰带保持未解决。

`hosted-scope-retirement-025-final`为本轮最新冻结开发制品，Main32408／driver／两路9秒录像正常0、17源码drift为空、无verification-failed；准确Main及Ea7J7g制品进程已退出，用户18842实例保持。普通UI新对话手动HTTPS百度、输入`kite draft retained`、切已有Session、返回同页，WebContents2／timeOrigin1793523187818.8／输入／scrollY=0保持，切走隐藏且未destroy。528条被动DOM记录中，离开会话后右栏animation均null，未再启动退休宽度动画。没有conversation.send／创建／grant派发，新模型为0，沿用账本209＋295＝504；driver四条browser_chrome_stale_rendered拒绝和退出后的target-closed metrics拒绝原样保留，不授零错误。此普通UI切口不替代新自然语言Run、普通构建、平台或FPS资格；原020／024记录保持。

025同次只追加1050→1472一次resize诊断。相对resize-start，+12ms窄窗navigation200／workspace849／details300已结算，校准x752；+58ms扩窗Main先正确预测Root1025，1472 metrics仅一次于+66ms完成。+64ms DOM仍按旧19.066%给navigation280.4609／workspace1190.5391／details420.6875，+65ms已恢复200／1271／449.1172；中间x1053.3125却到+72ms才进入Main，+73ms把Root回写1054，+74ms最终x1024.8828使其恢复1025。因此该回摆已定位到嵌套Panel中间分配和异步迟到，可排除本次CDP ABA及宽度动画，不能再笼统归成浏览器绘制慢。公开Group.getLayout、Panel.getSize／onResize及onLayoutChanged均不提供整轮约束结算完成事实，直接按旧预测拒绝也可能丢合法splitter调整；本轮不做猜测过滤或固定帧延迟。被动采样混合MutationObserver／rAF且未标来源，没有compositor提交链，仍不能证明1054未曾呈现，更不能将去回摆等同消除首次surface展宽灰带。

本轮UI两文件按isolated约定分别通过45项622断言，UI／Desktop类型、定向Biome、Core边界、测试归属及文档检查通过。新增回归核同帧直接布局、待决恢复、旧RAF取消、目标详情保持、返回原scope与显式关闭，以及navigation动画不被误停；Main／Host和工具协议未改，复用024适用的179／92项证据。连续像素结论另由025原片复核，功能或动画标志通过不替代逐帧结果；本轮后续修改尚未stage／commit／push。

025逐帧仍保留呈现缺口：切走的process95/1.866667为完整原页，96/1.883333与97/1.900000已是目标Session但消息／header／输入仍窄，98/1.916667才全宽；display84/1.891667原页到85/1.908333、86/1.925000目标窄布局，再到87/1.941667全宽。两路均采到约33.3ms中间态，180ms动画退休已修，首个目标Root仍分步绘制，不授切会话完全无闪。返回process138/2.683333的可读“正在显示原网页…”到139/2.725000正文，display118/2.733333准备态中地址行临时缺画、119/2.750000恢复正文／bar；无持久页面丢失或旧网页复活。resize的process162/3.141667有宽灰列与右侧细页片，163/3.158333恢复；display134/3.175000实见Root／Page间约30DIP灰条，135/3.191667恢复，不能只归窗口录制源。复核完整两路约9秒：process462帧（188直接查看＋274完整PNG字节相同复用）、display367帧（253直接＋114相同复用），18张关键及邻帧另看原生全图；稳定尾无旧网页闪回或持续空白。原片1437710／1444829 bytes及SHA前后相同；完整覆盖与原片完整性归025/review/REVIEW.json，不将最终正确状态或动画flag结果覆盖上述失败。

Cmd+W／Dock重开另有确定死锁：Main的hide显式隐藏Page并清active，Chrome binding／hosted及Pane的committedLayout仍保留；原visibilitychange只排rAF，隐藏时不执行，到重新可见才把正宽误作async校准，Main正确拒绝不可见／非active页。现visible回调立即令旧effect stopped，废旧presentedOwner并创建新presentationEpoch，新effect用新revision和现量测走bootstrap，旧ACK／async回执不能跨代接管；正常resize仍异步，准入不放宽。Main hide另增加sizeEpoch并删除presentationFrame，恢复相同尺寸也不复用旧截图key。原Page／document／lease不销毁、不导航；已实际显示过的同owner恢复不再复活Tools，而保原页准备态。

026为未加Page原生帧门、仅含可见性恢复的冻结开发制品Main46215，普通UI三个新百度页、原生CG Cmd+W及准确Electron Dock图标AXPress，hidden／visible实际投递、重开新sync revision10，三WebContents2／5／6的timeOrigin、`kite window retained 0/1/2`与scrollY=0保持。Main／driver／两路14秒录像均0、17源码drift空，无verification-failed，原八条stale_rendered及退出target-closed拒绝保留。逐帧仍见display63/1.450000新空tab整栏灰、64/1.466667恢复Tools且短细条；第三URL display97/2.175000上半正文到、下半暗空，98/2.191667完整，产品自身完整副本不能覆盖该失败。Dock不再持续卡灰，但process173–174/3.433333–3.450000灰、175–178/3.491667–3.541667 Tools、179/3.575000原页；display146–147/3.466667–3.483333灰／show过渡、148–153/3.500000–3.583333 Tools、154/3.600000正文。完整两片process715帧（181直接＋534完整PNG同字节复用）、display526帧（408直接＋118复用）、25张原生关键图，原片2044612／3361298 bytes和SHA保持，范围归026/review/REVIEW.json。

按026新反例，首URL的initialDisplay现在在DOM-ready完整副本之外，订阅准确Page的完整原生presentation帧并请求invalidate；保持原Root源、frame／token／URL／几何及单在途读取，成功即结束该订阅，再沿原Chrome自身帧／fresh Root ACK采用。取消／超时结束准确订阅，迟到或旧尺寸帧不能offer，不用非白像素判断、固定sleep或追加导航。此信号归[固定Electron帧订阅API](https://github.com/electron/electron/blob/v44.3.0/docs/api/web-contents.md#contentsbeginframesubscriptiononlydirty-callback)，仍不证明WindowServer各surface同帧。027冻结制品Main51000已实证三Page在副本后分别约4／9／4ms收到592×1406完整原生帧，未增加Page加载；同次真实Cmd+W／Dock返回保持三原文档、输入和位置。两路／Main／driver正常0、17源码drift空，无新模型，沿用209＋295＝504；九条stale_rendered及退出target-closed拒绝不删。像素资格归027/review/REVIEW.json，不以正常final状态或帧信号自授无灰。

最终Main呈现整文件180项3068断言通过；Pane整文件32项384断言后，补恢复不返Tools断言的两项24断言再通过。最初新增Page帧门后的8项失败是旧夹具未发新帧，原日志保留；更新明确的fake frame投递并加手动控制的完整副本不足、残帧拒绝与hide取消回归后通过，不放宽生产帧门。Desktop类型、四文件Biome、Core边界与归属通过；首URL与窗口恢复属于本机开发范围，普通构建／跨平台／FPS、025切会话及resize灰带不升级，所有旧反例保留，未stage／commit／push。

027两路完整14秒复核支持本次首URL采用切口：display51/1.183333、71/1.633333、93/2.066667三个首个正文样本均完整，process65/1.158333、88/1.625000、105/2.033333同样直接完整，未再采到026第三页下半暗空。新空tab的display59/1.408333、82/1.850000经原像素裁切确认有Tools，未采到026整栏灰；该反向路径源码未修，不据单轮未复现关闭其缺口。Dock仍有display143–144/3.308333–3.325000全窗灰／模糊，145/3.341667左Root已画但右栏灰无bar，146/3.358333原页准备态，152/3.466667恢复正文与原输入；首个准备帧另有短标题缺画及地址下细条纹。process167/3.291667全灰、169/3.325000准备态、176/3.466667原页。持续灰空与回Tools已修，短过渡不授无闪；稳定尾无错误页、旧页闪回或覆盖聊天。process726帧（191直接＋535完整PNG同字节复用）、display520帧（276直接＋244复用）、28张关键原生全图，原片2119664／3312654 bytes及SHA保持，准确覆盖和原图归027/review/REVIEW.json。Main51000及其7njVeR制品进程已确认退出，17生产源码当前hash仍匹配冻结BUILD，未追加第三次启动。

用户随后确认同时处理自动恢复和自动组合测试，先统一现有显示controller。Main现以Host当前已验收context／intent为唯一目标，`displayState()`只读比较准确Page对象/token、owner、原生bounds和既有交接事实；未知／尚未发布context不推断目标，明确null才撤原页。窗口show／restore／focus、hide／minimize、当前布局、Host发布与菜单结束合并到单个microtask核对；稳定native resize仍同步走唯一几何入口，不改成排队恢复。准备、关闭、菜单与输入屏障持有期间不抢交接，没有轮询或第二Agent Loop。

准确原页仍在而active／visible／presentation不一致时，Main先退休旧drawn证明、截图key与sizeEpoch、呈现anchor和输入资格，再沿私有`watchBrowserPresentation`通知Root。该有界通知只有id、owner与一次性key，无网址、代码、lease或业务命令；Pane核本次displayOwner／scope／draft／可见意图，立即停止旧effect，走同一restart入口，以新revision和当前量测bootstrap。隐藏文档只暂存本次通知，可见时消费；非native-hosted／其他平台保留必要DOM可见性兼容。同目标、Root、token与几何下只尝试一次；普通bootstrap也登记该尝试，失败不会自激循环，新的有效边界才可再核。旧ACK／校准／Host ready不得复活退休证明，不导航、刷新、新建页或重放业务动作。

自动回归沿既有Main／Host／Pane夹具组合事件而非反复GUI：Main新增29项，含缺DOM事件、active／visible单独丢失、显隐与最小化、scope／token／同URL多页、菜单／resize／旧Root回执、关闭及同尺寸恢复后旧截图key失效；整文件209项3617断言通过。Host整文件98项1132断言、Pane40项450断言、Native bridge15项247断言、实际preload VM11项199断言分别独立通过，Desktop类型与定向Biome通过。组合先暴露菜单结束漏通知及旧截图key未退休，两者修后转绿；测试不把忙碌或失败改为ready，不将模型化事件断言授为真实灰帧检测。真实制品的新增恢复切口与剩余像素限制继续在本节记录。

`unified-display-recovery-028-final`只核新恢复入口：冻结开发制品Main70307沿原隔离HOME／Profile从普通UI手动打开HTTPS百度，输入`kite unified recovery`。准确Page.visible私有故障后，Main约2ms发新观察通知、UI新sync revision4、约5ms恢复visible；34ms只读核同WebContents2、timeOrigin1793529046645.7、原输入及scrollY=0，DOM visibility计数始终0，证明没有依赖该事件。随后真实CG Cmd+W和唯一Electron Dock图标AXPress，focus／show触发第二次通知和新sync revision5；同原页／文档／输入／位置保持，没有第二次导航、会话发送或grant。Cmd+W记录到window.isVisible先变false、原生hide事件约267ms后才投递；事件到达时Page确实撤下，未将事件前的view.visible=true误计隐藏失败。Main／driver／双10秒录像正常0、17生产源码drift空，Main及fjebGc制品进程已确认退出。driver两条stale_rendered拒绝与系统sandbox_extension提示原样保留，不授零日志。无新增模型，账本209＋295＝504；本轮资格限本机开发制品，普通构建／跨平台／FPS及旧灰带不升级。

028完整两路10秒复核仍保留像素缺口：首次URL采用前display44/1.008333工具栏正常，45/1.025000顶部约594×184px工具栏白块、Tools正文仍在，46/1.050000才恢复工具栏并采用完整百度正文。此时尚无新恢复通知，不能将它计为恢复入口消除或由最终正文正确覆盖。故障注入后的样本未回Tools／持续灰空／丢输入，但真实hide约4ms可能落采样间隔，不能自授零闪。Dock的display128/3.141667仍右灰无bar，129/3.158333原页准备态含细条纹，135/3.266667原页和输入恢复；稳定尾无错误页、旧页复活或回Tools。全片process523样本（174直接＋349完整PNG同字节复用）、display369（227＋142复用），零未覆盖，另看关键原生全图，原片1530704／2675466 bytes及SHA前后相同，准确观察归028/review/REVIEW.json。该反例说明本次自动核对能修可验证的显示身份／绑定不一致，不能仅凭metadata ready识别任意白／灰像素或保证WindowServer同帧；不为掩盖它们增加刷新、截图替代或业务重放。

Cmd+W重开后resize出现的`browser_chrome_stale_rendered`另已定位并修复：合法DOM绘制回执可能晚于当前attachment、pageToken或snapshot revision更新；Renderer的Promise catch不能阻止Electron为Main handler异常打印堆栈。Host仍先核准确Chrome发送方／frame和封闭参数，畸形／额外字段报`invalid_browser_chrome_request`，仅合法但与当前绑定不符的观察无效果返回，不写renderedRevision、不pump新绘制。现有`rendered():Promise<void>`及公共工具／协议版本不变，没有过滤日志或吞真实sender／参数错误。Host整文件99项1172断言、受限preload1项23断言、Desktop类型与定向Biome通过；新增回归核rebind与resize后旧观察不变更展示、不能完成新准备，fresh回执仍须原生帧。修前准确失败保留在本机stale-rendered-before.log，028及更早stderr不改写。

`chrome-render-receipt-029-final`冻结开发制品Main79979，沿原隔离HOME／Profile普通UI打开HTTPS百度并填写`kite receipt retained`，真实CG Cmd+W后调用本实例同一app.activate入口重开，随后发八步16ms间隔的1472到1000再到1472 resize请求。验收时用户开发实例共享Electron Dock图标，因此保留唯一图标保护，未点击Dock或操作用户实例；本轮不新增物理Dock资格。私有只读回执观测记录11次rendered，确有revision7晚于8、重开revision10晚于11两次合法过期观察，最新handler正常返回，driver无stale_rendered或其他handler异常，不仅凭没有复现判通过。原WebContents2／timeOrigin1793529990518.5／输入／scrollY=0保持，终态Page visible且Root裁剪与Page左界同为997，没有新增导航、业务或模型。Main／driver／双10秒录像正常0、17生产源码drift空；连续关键画面范围及仍有灰带归029/review/REVIEW.json，不以日志修复授无闪或FPS。模型账本仍209＋295＝504，普通构建／跨平台资格保持。

029画面仅核两路连续0–4.5秒及末0.4秒，不扩成全片无闪。重开process136/2.500000、display101/2.533333为原页准备态，随后立即resize，视频没有独立采到resize前的正文恢复；trace的逻辑visible不代替该像素事实。process144/2.650000实见窗口内宽灰列，display108/2.708333亦有灰／半透明列，窗口外露出背景不计覆盖。process155/2.883333、display117/2.916667恢复完整原页与输入，尾部稳定；这支持旧回执未卡住新展示，不支持灰带、短空、工具栏条纹或FPS已解决。

[Chrome host](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/electron/browser-chrome-host.ts)只接收 Root 的有界纯展示快照，向唯一 Root 业务处理器转发封闭 UI 事件。独立[受限 preload](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/electron/browser-chrome-preload.ts)没有 NativeBridge、Service caller、任意代码或 CDP 入口；它与普通网页使用不同 session。Root 保留唯一 tab model、observer、地址草稿及权限读取。scope、真实页对象、attachment、revision、序号与一次性确认核实后才转发，确认丢失不重发；实际导航与控制仍由原 owner 受理。混合 reader、注释或遮挡右栏的全局界面恢复 Root 完整展示并隐藏原生绘制，网页对象保留。

此处源码已接入，冻结生产制品的连续 OS 画面、1.25 倍缩放、跨宿主输入／菜单和正常退出仍在验收，不能仅凭原型静态图或 DOM 回归宣布缩窗闪烁已消除。受控回归分别位于 [host](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/test/isolated/browser-chrome-host.test.ts)、[Root 工厂](../test/isolated/native-root-window.test.ts)、[Root 分派](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/test/isolated/native-browser-chrome-root-dom.test.tsx)、[独立 Renderer](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/test/isolated/native-browser-chrome-renderer-dom.test.tsx)与[原页面呈现](../test/isolated/native-browser-capture.test.ts)。

冻结组合实机的初次宿主未启用已取得反例并修正：`getPage.scope`使用准确页面本身的`tab.scope`，不等待绘制scope出现。后继实际hosted／actionable、原页身份、表单与固定段落位置均保留；新绑定不复用旧delegation ACK，迟到第二步布局也不能回退新分栏。零模型的`attempt-002`及真实系统拖拽的`attempt-004-native-display`仍分别在窗口源和真实桌面源观察到窗口内右灰带，后置Main布局批次也已由冻结app-005-post-native及attempt-005-native-display否定其消除闪烁的结论：原页、表单、固定阅读段落和header拖窗保持，但真实桌面帧73（PTS1.825秒）及95（PTS2.233333秒）仍有窗口内部右灰带。因此缩窗仍未完成，不能用功能断言通过或最终截图授无闪烁资格。该失败制品与原片保留，不再重复等价天气任务；模型账本仍为504。本机原始证据已缺失。

同网址新文档导航的只读审查另发现缓存边界：CDP／站点导航不走Main navigate，原页URL与generation可能未变。现统一在主文档did-start-navigation结束原帧订阅／合并timer、清缓存，并在loading期间不重建，拒绝旧回调；直接回归覆盖同URL导航前已有整帧和待合并帧，两者均不能进入随后resize。真实新UI首问6614在任何browser Tool前因模型连接TypeError失败，未收到HTTP响应、无页面效果，保留failed及账本213；当前默认和已有代理HEAD均405可达，未调整网络或凭据。该失败不计首问通过，原始记录和正常退出归`retained-frame-and-model-transport`。

当前实现已替换这两处像素来源：可见原页沿Native的presentation事件接收完整帧，仅非空dirty区域触发更新，保最多一份待帧、100ms合并和原4MiB PNG／尺寸上限；resize前可flush最新已收到的准确帧。不是capturePage截图轮询，后台AX和正式Model截图不等待它。待Root两步确认期间隐藏Native、保持网页真实viewport和原点，确认后才一次放完整bounds，避免裁成交集引起的重排／双列。隐藏、切页、导航和崩溃结束订阅并清旧图，原页面关闭与lease语义不变；Root只显示receipt指定key，迟到该图可以补齐，旧key不代替缺失的新图。首次零Model实录的115张连续关键帧已核未见编辑值回退或双列，仍见尺寸交接空底；已定位并补充保留上次实际整帧，直至新viewport真正交付新帧，显式隐藏仍清掉。69项直接回归通过，准确片及正常退出归`live-frame-handoff-findings`。修后连续画面、HTTPS、闭页和停止仍待必要核实，不计整体完成。

常驻页图的真实零Model复验未通过：人工编辑后，resident片#343为HUMAN-GREY-189，#348短暂显示旧Harmless，#349恢复；#369／370出现两列重影。实际DOM和页面身份始终保持，不能把最终正确值或黑帧消失计整体视觉通过。旧缓存不能承担当前页面像素，交集直接缩WebContentsView还会改变网页viewport及内容原点；正在改为准确可见页的dirty绘制图与单一呈现交接。普通Main6876、开发Main7535均正常退出0且准确登记进程absent，未再调用模型；原两配置／Store及212／0账本保持，事实与制品归`resident-fallback-regression-artifacts`，影片留原路径。修后HTTPS和闭页／停止流程仍待必要复验。

同帧灰阶已在真实Main订阅取得准确字节并通过两步ACK，零Model预检确认Native可见、同页人工输入与最终几何保持。但连续缩放录像仍出现Native暂隐时Root下层空白：原ACK2隐藏了衔接图，下一Main尺寸变化可能早于Root下一次resize。现保留准确原页的图像在Native下层，当前布局完成后的同key缓存才能刷新；旧key、其他scope或正在冻结时的迟到图不能替换，隐藏／切页／卸载仍清除。Pane定向5项147断言及Desktop类型通过，真实修后过程仍待复验；不将OS扩窗时旧Root缓冲和透明窗口未绘区域声称为已消除。

同一制品另以正常UI“新建对话→首次发送”创建真实新UUID，而非预建空会话：首问14次Luna／Responses／low、全部Tool成功，正常返回衡阳天气，原pageId／incarnation／WebContents／navigation3保留。随后新HTTPS地址建独立B且A未变；Model在B活动时尝试绑定A触发既有单活动页限制，最终仍正常回复，不能据此称A丢失，也不计跨页流程全通过。首问分片间约7.36秒无录像，不能称无缝全程。Main87131正常退出0、准确子进程均absent；账本212，Store另保留独立标题生成failed及4处早于本轮的unknown，均不改写。源制品／事实归`grey-resize-and-active-binding-findings`，录像留原路径。

首次绘制制品的普通A首问13次真实Luna／Responses／low完成天气查询且全部Tool成功，原pageId／incarnation／WebContents／navigation3保留、Human与detach均确认，但右栏始终黑空、绘制ACK为零；actor在真实可见性等待失败，不能计UI通过。120秒原片、逻辑Root图、Model记录及正常退出0保留于`draw-color-first-presentation-failure-artifacts`，新账本189、旧3处unknown不变。Root PNG带实际Skia ICC，按嵌入profile转sRGB前后marker数值显著不同，支持原RGB直比不可靠；未取得原subscription字节前不把所有失败点定死。当前改为同帧16级中性灰参考与完整96bit数据自校准，要求灰阶可分、每位与当前参考唯一匹配及两步区别，仍核scope／revision；66项922断言核非线性各通道曲线、低像素比例、坍缩、旧nonce及末位差异。先做零Model的真实订阅／显示预检，再以普通UI新建对话首发而非预建空会话继续真实HTTPS资格。

缩放呈现现沿正常内部绘制确认：Pane在原生页盖住的Root占位中绘制有限暗色witness，Main只在几何待提交期间核真实Root帧的准确scope／revision／nonce，首帧反馈再引起第二次真实Root绘制后才放完整Native bounds。期间Native限于旧／新容器累计交集，避免先盖住旧聊天布局；原页的有界图像通过异步事件预载，同步几何receipt只带准确key与显示尺寸。Root最多保两张非交互衔接图，按来源DIP／当时与当前Root zoom维持CSS比例、左上裁剪，不把PNG像素当CSS或拉伸文字；迟到缓存不能替换当前key。仅首次完整放置、加载结束及resize起点读图，没有稳态截图循环。隐藏／换scope／关闭撤销订阅和迟到确认，几何变化仍废旧截图basis，后台AX不等待呈现反馈。两次反馈证明实际新Root画面已经生成并往返，不宣称OS绝对原子事务；65项878断言、Desktop类型及Biome通过，最终空交集、扩窗、连缩与Native遮挡的真实画面仍待修后验收。

准确销毁页的Host／Service组合修复另有135项1422断言及两端类型通过：真实关闭回执只确认资源清理，不清洗已经派发输入的unknown；进行中读取保read_failed、输入保effect_unknown，原因可读为原页已关闭。原C的持久cursor已核首个pages成功、原snapshot成功后才发生X与cleanup unknown，前一Run主动page.close已确认正常；不按早先无序SQL输出推导不存在的准备竞态。原3处unknown不改写，修后真实闭页与健康B继续仍列本轮必要验收。

零历史普通会话C另取得完整120秒首问录像：8次真实Luna／Responses／low完成中国天气网首页输入、城市跳转、预报读取及释放，原子操作全成功、无checker／Question。随后新URL确实建立不同WebContents的B页、原衡阳A页保留；新消息截图确认并读取原A也成功，三项身份与navigation3均未替换。但active期间`pages()`漏掉另一释放页，模型两次误报无法确认另一页保留，当前按Browser owner修复列表投影和句柄复用。第一actor在B已经选中但标签被裁剪时重复点击而结束，不能计完整菜单／三轮脚本通过；B已选中时后续actor只核实际显示，不补为该失败脚本成功。

同一C随后真实Tab X已销毁A，旧lease的events／revoke／release却都被压成stale，Service错误锁成cleanup unknown；模型仍正常final而未中断，但说明只剩“未解决状态”，不是闭页原因的通过资格。下一消息没有替代页，B仍原样；普通退出30秒未确认，零活Run后只对准确自有Service先TERM再KILL，Main随后退出，不计正常退出0。原176次账本、3处unknown和全部原Store保持，影片留原路径、制品／诊断归档于`active-list-and-close-cleanup-failure-artifacts`，不会清库或改写旧结果。上述两片均正常录满120秒；首问片已目视完整timeline与全部候选邻帧，初次创建及新页导航有正常加载过程，稳定页未见反复工具文字或黑空；关闭片另行过程复核。旧后台片另实证缩小窗口67.691667秒有一帧Native先移盖旧聊天布局，放大67.883333秒有一帧Root整窗旧尺寸／灰区；两者不能被几何断言或最终截图覆盖，呈现同步继续修复并实机复验。

真实HTTPS普通构建的零历史会话E首问已在7次Luna／Responses／low调用中完成首页输入、城市跳转、预报读取、释放及正常final，全部Tool与原子操作成功、零checker／Question，页面保留。后继5次调用在原页接入后缩放两次、切到A会话后台读取并完成；返回E后同pageId／incarnation／WebContents／navigation3重新可见。该actor过早把选择完成当作Native显示完成，原脚本的返回可见性失败保留，后续实际状态与OS图确认原页仍在。普通停止按钮另使原Run cancelled并释放同页，下一新Run6次调用重新绑定读取成功。首问录像被提前SIGINT而未保存，只有功能与OS截图资格；后台及停止／继续两段120秒录像正常结束，须结合过程帧判断视觉，不将这些限制写成全流程通过。

上述实机继续抓到明确Tab X只移除UI、隐藏Main页而未关闭，模型仍能读取的真实缺口。Main显式close此前仍受retained分支拦截，当前真正解除注册并销毁准确页；普通卸载／切换／隐藏仍get-only与保页，Agent的page.close释放控制语义不变。旧restoreClosed隐藏墓标已移除。准确X后旧租约拒绝、下一Run existing-only缺页、迟到state／present／restore与重复close零替代均由直接回归验证；Main／grant IPC／SessionTabs／统一flow四文件79项1209断言及Desktop类型／Biome通过。统一flow原缺正式scope导致physical0、旧scope-switch close断言的失败保留；夹具对齐当前scope与只隐藏合同，仍保三次物理输入及跨Run／unknown因果断言。修后真实X及下一轮说明仍待新制品，不能以旧模型读完当关闭成功。原新ledger142次、零活Run／unknown、Main正常退出0，原Home／Store／账本和影片均保留于本机重验目录。

全局browser-use指导现明确区分新任务打开指定URL与继续原页：前者用原open路径，后者用本轮候选／snapshot，不反复轮询空列表，也不把旧代码环境的确认清理当作新任务取消。旧B会话真实出现空候选后续26次重复查询；原新用户消息已在保存Model正文中核实，指导含糊是待实机验证的解释，不宣称单凭文字改动证明因果。原关闭页不替代、未知不重放及准确绑定门禁不变，不增Tool或协议版本。全局Skill与Service正式按需加载两文件5项136断言、Agent类型及相关Biome通过；Service旧等待人工断言已按用户确认的正常final／新消息合同对齐，未恢复旧等待能力。最后真实新网址→返回原页的多页路径继续作为必要验收。

引用顺序修后，零历史会话D的首问已完成真实天气网输入和城市跳转，AX483141／548912／629829字节正常，输入没有false stale；Controller55项515断言、实际隔离执行器62项858断言及Agent类型／Biome通过。该轮仍在03:19:51.482开始主frame导航、51.597提交后，于51.609过早读到1492字节的空AX；DOM-ready到51.759才发生。模型因此提前final，稍后实际右侧已完整显示衡阳天气，不能把这一首轮算查询成功。随后新用户消息在同一pageId／incarnation／WebContents／navigation3准确绑定原页，598987字节观察读出天气并正常final，没有重放搜索、刷新、替代页或审批；新ledger76次。首次过程和后继读取原记录保留，后继读取未取得完整过程录像，不将其当视觉全流程资格。

[文档就绪闩锁](../electron/browser-document-ready.ts)只为已确认Agent的`Page.getFrameTree`和`Accessibility.getFullAXTree`等待本WebContents已经开始的主frame跨文档导航首次DOM-ready。Main以本次开始／提交／文档身份核事件，Host在等待期间保留原lease／navigation的read reservation，完成后重核再进入原派发；导航变化、关闭、撤销、取消或真实主frame失败结束旧等待，不把它转投新文档。关闭在waitIdle前唤醒，单纯隐藏或切会话不终止后台页。setup、in-place和已ready的真实空白页不等待，不取决于AX大小或全站loading，不增加固定睡眠、独立超时、network-idle或业务重试。未就绪与读取期间变化分别保准确Host原因和可读说明，原未知和已完成输入不改写。Host／Native／[就绪反例](../test/isolated/browser-document-ready.test.ts)及结果说明四文件101项1023断言通过，Agent／Desktop类型、相关Biome通过；修后首问真实资格仍待最新制品。

响应限额修后同一普通配置的新会话G继续直接访问天气网，483161、548214、548046、548214字节原始AX读取均通过，未再出现通用连接错误。该轮另复现语义引用裁剪缺口：完整快照的顶部搜索框e65仍在，但refs按字典序截取200项，正文ref标记从191增长至214后，e65被挤出；输入前同样的裁剪使仍存在的框被判陈旧，后继Model再观察仍无法获得它。原Loop确实继续并正常final、页面保留且无审批，天气查询仍未完成，不计功能通过；新ledger为62次，原证据保留于同目录`https-reference-gap-artifacts`。

2026-10-30按用户要求在新会话首条消息直接访问真实HTTPS中国天气网，没有预开网页或READY轮。原生`Accessibility.getFullAXTree`先返回483153字节，下一次返回548721字节均成功；后者被私有HTTP成功响应的512KiB限额丢弃，限额错误又在Main的可信失败边界外被压成无proof的`browser_page_request_failed`。实际网页仍在，模型却说明连接中断并结束，故这轮不算天气查询通过。失败录像、字节诊断、原生Store与正常退出新ledger为50次，不能以最终Run completed或网页存活覆盖失败。本机原始证据已缺失。

针对该失败，Main把完整成功信封的序列化和UTF-8字节限额核对纳入原派发边界；仅`Accessibility.getFullAXTree`允许2MiB原始树，其他方法仍512KiB、截图仍6MiB。超限沿Host自产`browser_page_response_limit`保留准确op／lease／method与原read_failed或effect_unknown，不在HTTP外层丢掉来源；Channel直接发送同一已核实信封，Service独立流式检查相同限额并取消超限body。此限额不扩大最终语义快照、模型输出或可用CDP方法，不增加重试、页面替代或工具／协议版本。修后真实HTTPS验收继续进行，尚不能由实现或受控测试宣称首轮查询通过。

本次限额修复的Host、真实HTTP transport及结果说明三文件72项557断言通过；Agent／Service／Desktop类型、Agent构建、相关Biome、文档、影响、计划证据、统一边界、API及diff检查通过。受控反例覆盖完整UTF-8信封恰好2MiB及加一字节、其他方法与截图原限额、伪造proof拒绝、原lease后继读取、恶意超限流取消且零重试，以及先前未知不被改成已知失败。这些证据不代替下述修后真实客户端过程。

修后普通构建的连续流程已核填写、人工修改、切会话、缩放、Root重载及后继读取，原网页重新可见；注入一次已知读取失败后正常final，下一Run实际重新绑定并读到原人工输入。新ledger到38次时又确认多页候选缺口：A、B两个Main页及原A文档都在，但Controller只保每Session最后释放页，模型在请求A时只见B并结束说明无法读取。该轮正常退出且无unknown；新修复按有界已知共享页集合保存元数据，Service按当前目标URL核准确原身份。Controller／execute／内置指导及Service五文件合计8个文件215项2603断言通过，Agent／Service类型、Agent构建及相关Biome通过，仍须修后实机完成A→B→A及同URL／关闭负例。旧失败不能被模型回复completed或Main页存活单独覆盖。

同一录像还在8.658333秒捕到单帧“保留页面尚未核实”及黑正文：原生restore使用严格selectedScope，已验证同epoch页面在Core后台刷新期间却由UI和展示保留只读grantScope，导致短暂scope拒绝被放大为恢复错误与高度变化。当前将restore同展示对齐到原function级grantScope选择，并保完整四元组校验；真实失联、权限终态失败与错scope继续拒绝，保留页状态由后台重新读取。Main／完整Root／capture独立三文件49项747断言先红后绿，Desktop类型及Biome通过，修后实际瞬闪资格仍待新录像。两次resize首帧是整个Root旧viewport被新窗口裁切／回宽留灰，下一帧整窗重绘恢复，不是同一恢复错误；该OS合成单帧限制仍保留，不宣称逐帧原子绘制。

2026-10-30重新生成两份已授权的隔离配置后，新ledger累计11次gpt-6-luna／Responses／low：普通构建首轮填写与后继读取均正常final，零审核／Question，原pageId、incarnation、WebContents、documentId、表单与零点击保持。实际窗口录像另确认Root界面重载后重新展开时，工具栏恢复而网页正文持续黑到录像末帧；模型能读原页不等于网页已显示。原因是Renderer文档重建后局部presentationRevision归零，而Main仍用旧文档较大revision比较。当前已将revision限定在既有Caller generation内；Root导航／崩溃清除旧展示anchor、scope与冻结帧，正向请求核完整现有scope，cleanup携原scope，旧generation的迟到显示／隐藏均拒绝。页面与原文档不重建、不刷新；该阶段未新增协议字段或工具版本。修后仍须同两配置真实重载与连续画面复验；不能用先前372项回归覆盖这一新失败。本机原始证据已缺失。

本次跨Root文档显示修复的Main／DOM五文件独立验证75项1032断言通过：capture35／505、grant IPC13／166、control8／51、shared transport14／181、Pane DOM5／129，Desktop类型及定向Biome通过。shared transport原13通过／1失败是假Host拒绝缺正式`not_dispatched/acquire`证明，只补测试响应；丢包及超限unknown断言与Service准入不变。原黑屏现场及11次新ledger保留，普通Main退出0、两个准确Service及两次已观察guardian／browser root身份absent；不据此扩称完整进程树清理。真实修后资格待后续同配置录像核实。

接续实机另确认“页面在但右栏收起”不能仅靠保留页面身份解决：早先Google原页的pageId／incarnation／WebContents及网页document保持，重新attach回到原Session后仍hidden。仅分离稳定tab scope的修复没有通过这轮实机；当时缺Root document标识，不能仅凭模块导出或attach次数判定具体Fast Refresh路径。随后夹具补存Root document navigation／timeOrigin，Main21120的新制品在Root整页更换后恢复准确原天气页及展开意图，状态记录显示原WebContents仍visible。有限页面存活／重新可见证据不代替全过程视觉或模型语义验收。本机原始证据已缺失。

同Main随后在普通停止验收前因保存Service源码触发真实Service重载，原Run `6447b216-d9f3-456d-9f8b-687b331cd20e`准确cancelled且无活Run，新Caller generation8恢复原Session／网页。下一条消息出现投递占位但未建立新Run，夹具等待30秒超时，原提交继续保unknown、不重投。Main普通SIGTERM未确认完成；新Service24748记录正常exit0，Main21120最后经核准确出生身份的外部SIGKILL后absent，不能计正常Main退出或完整历史清理通过。原材料含`final-stop-service-reload-interference.json`、MAIN-OBSERVATIONS及UI-TRACE，不以新测试覆盖。当前已修上述Main与父通道的settled reload失败占位，但未找到足以归因该次SIGTERM挂住的关闭阶段证据；最新修复后的开发版与普通构建完整真实资格仍在验收。

2026-10-30按用户的五条集成规则复核时，确认此前同URL的existing-only检查尚不能证明跨Run是原标签；普通scope清理也会在租约释放后真正关闭页面，fresh open不同URL仍可能导航覆盖原普通页。这三项的源码修复与受控回归现已完成：页面由Main独立持有，跨Run按可信pageId／incarnation重新绑定，不同HTTP URL新建页；此前“保页／同页恢复”的通过不覆盖这些缺口，新的完整Native资格仍须修后真实制品取得。任务结束、页面隐藏、标签关闭和后端失联必须分别判断，不能以URL或Job终态代替页面身份及存活证明。

同两段实录逐帧复核：`root-reveal-final-01`在78.342–79.367秒与87.167–88.050秒经历Root整页重载的全窗灰色、短暗空和启动重绑；87.750秒另有单帧L形灰区。原天气WebContents／文档／表单与navigation保持，但不能计整页重载无黑空。`final-hmr-background-01`的109.400–109.525秒菜单连续resize出现灰区、Native暗空、旧窄viewport和右暗带，109.575秒才稳定。真实OS菜单关闭callback早于首Root新layout，不能仅据这些画面归因菜单代码。当前另修确定的异步popup合同：cancel只撤行动资格并请求关闭，保持准确pending到Electron callback，拒关闭在途的重开及迟到点击；53项712断言、Desktop类型与Biome通过，尚不代证原合成异常消失。Native新viewport目前仍需实机验证首帧条件，Root双绘制本身不证明Native已完成新尺寸绘制。

窗口级输入保护层失效时先撤下需要保护的网页。新接管只有在原保护层已隐藏且不再绑定目标后，才可销毁旧实例并准备新实例。旧实例的加载回调、焦点事件或销毁不能撤销新实例，原操作和清理的未知结果保持。

Main 允许授权页面的 HTTP(S) 跨站导航和落地页快照，清除授权仍会阻止跳转。仅在原 lease 已派发导航但失败且释放时仍为空白页时，额外返回准确空白页回执。恢复规则见[浏览器工具](../../../packages/agent/src/tools/browser/README.md)。

截图所示首次导航unknown另按实际原Session只读核查：旧持久结果缺底层cause，不能追认重定向或timeout。Main release现在仅在原Page存活、同不可变binding／navigation且确已human／lease-null时附准确leaseId、pageId、incarnation、实际URL／有界标题。Service确认原通道、daemon及dispose后才能交给Controller，下一Run须核原owner终态，existing-only重绑原页并取得新snapshot；此前不允许其它URL、输入、导航、截图或旧坐标。原Tool／Job unknown与真实cleanupunknown不改写，完整合同归[Browser owner](../../../packages/agent/src/tools/browser/README.md)与[Service owner](../../service/README.md)。

最新开发Main37142／Session`2f73d1ec-a5ce-4cc7-bddf-3d6e99a8c17e`完整七Run完成本机验证，模型仍为Luna／Responses／low、零Interaction。首问`aeeb3e7f`在天气站按Enter进入404，后自动回首页，final仍说当前404而过时，查询失败；第二轮`d5aad559`有stale／mismatch／released错误但Loop继续并成功选择衡阳结果，旧首页另页保留，不能称全部Tool成功。正确结果Tab X后，`dafbbeb3`新Google页已打开，Page.navigate成功、后继Runtime.evaluate失败；一次ACK丢失夹具始终未消耗，故该startupunknown为自然失败。新消息`51fa1513`在同WebContents5／incarnation／document、导航2→2下成功读16°C／22°C／4°C并释放，旧unknown保持。`ba9f66a3`普通Stop取消并保原文档；`6e12cf28`执行中真实Tab X后可读missing失败进入下一Model并正常final，闭页点击未完整录到，语义证据不扩成完整视觉资格。下一明确网址任务`3fa9cdaa`创建WebContents6及新incarnation，但又遇startupunknown，重开后读取未通过。当前新账本实际`[213,148]`共361，不与不可用旧309相加；本轮66次模型逐Run为7／19／6／9／5／14／6。Main／dev父链普通exit0、准确Main和已登记Service37162／worker37211均absent，不据此补造全部辅助进程或旧unknown的清理证明。本机原始证据已缺失。

`startup-unknown-observe-02`自然片段中，Google页始终可见，8.492秒首轮说明unknown，41.467秒新消息，64秒前后切为16°C，70.400秒final与页面相符；未见旧Native覆盖聊天。94秒后的隐藏新viewport实验故意改变原页bounds：427×743时只收到594×1486物理像素旧帧，不能证明hidden已绘新尺寸。实验恢复时主动Root reload，95.675–97.067秒灰／暗空、Root和原页先后恢复，不能归为自然Fast Refresh。首问录像只覆盖第二轮到达结果页，末帧仍在回复，最终释放另由原事实核实。完整Root整页重载和菜单／连续resize的旧视觉失败继续保留。

根据实际后继Runtime.evaluate失败窗口的审查，另修两处有代码反例的前置竞态：同文档导航保留固定USER注释隐藏CSS，仍使navigation／refs／坐标失效；Runtime.evaluate／callFunctionOn等待CSS前后完整复核原tab、contents、owner window、attachment、phase、Session、incarnation、browserId与navigation。准确一次性内部typed proof只证明这条后继CDP未发送，原生CDP拒绝、伪造／错页／错方法／复用proof仍不获not_dispatched。同startup先前Page.navigate的效果不会被降级。Native grant IPC／Host／style三文件86项710断言、Desktop类型及Biome通过；未取得12:08底层原错误，不能仅凭修复认定该次一定是CSS stale。此修复需后续最新制品实机，不能挪用Main37142原结果。

其后普通构建Main45093的新会话`03a703fc-c09d-4915-841e-2f57207c6be6`仍自然复现首问unknown：`bf580d42`六次模型、Google页已显示，准确后继Runtime前置失败为`browser_page_read_stale`且not_dispatched，先前导航保持unknown。`bbff70bf`九次模型在同原页恢复读取并释放，但把已显示15°C误当15°F换算，任务回答失败，不能只按Tool成功授予查询资格。主动hidden capture实验仍只返回旧594×1486帧；恢复Root后`238ad864`38次Model／37次browser.execute全部工具成功，却32次等价snapshot、1次click、零正式截图／close，未核实完成。实际新工具结果一直进入后续输入，变量与同page句柄正常，不是VM跨Run丢失；用户要求停止反复测试后已立即用普通Stop取消，再正常Main exit0，准确Main／已登记Service45098与worker45170均absent。新账本`[266,148]`共414，本轮普通构建53次；原309与旧失败／unknown不改写。完整过程材料在本轮ordinary-build原observations中。

按用户最新要求，暂停新增实机／模型，转为有限Main-owned driver修复：私有pageState同步读原WebContents原生URL／title；navigate只派发一次Page.navigate，并由[独立导航生命周期](../electron/browser-navigation.ts)等本次主框架新文档DOM-ready、redirect或同文档完成。原documentReady观察门禁保持严格，成功前后仍核准确原页、window、attachment、lease与navigation；取消后排空原raw确认，迟到成功不能复活。Main六字段回执经Service闭合核验，导航／metadata不再依赖Rust后继Runtime/CSS读取，Rust现有snapshot／AX／元素能力保留。没有增加Loop、依赖或工具／协议版本，也没有采用两个表达式的临时例外。

Main navigation／Host／grant IPC／documentReady／style五文件141项918断言、Desktop类型与定向Biome通过；[Service接线](../../service/README.md#受管-browser-默认装配)另有真实Main HTTP Host合同回归。上述离线时点尚未启动包含这一新driver的实机制品，后继有限实证如下。新Skill指导把等价语义观察没有新增证据时转为一次合适的独立观察，仍不足则说明限制并close正常final；不加全局次数取消，不从AX文本补造结构化控件状态。Root／Native跨surface缩放问题继续保留，两次hidden方向已被原证据排除，不再以同样实验或天气循环推进。

Main-owned driver的开发Main71309／新Session`c7fa13c2-07a3-4527-b950-236873b0e972`限定四Run：首次普通UI HTTPS任务`85abb345`五次模型，Main单次导航／准确回执后读55°F，final与实际画面一致且释放；真实Tab X销毁WebContents2后，`87c2db8a`三次模型重新打开，取得不同pageId／incarnation／WebContents4，读“晴朗、55°F”并释放。两次各只有一次实际Page.navigate，不靠重放或预开页，零Interaction。此为开发版该HTTPS首问及关闭后明确重开的语义通过，不扩成普通构建或所有客户端资格；两Run原结果及完整120秒`focused-main-owned-first-close`实录保留。

第三Run`577a96ab`六次模型准确重新绑定第二页、snapshot、scroll500及close均成功。保存Pane模块实际改变Root timeOrigin，属于源更新触发的Root整页reload，不能记为纯Fast Refresh；原网页WebContents4／incarnation／navigation4／document保持，执行继续。随后idle显式Root reload前后原网页timeOrigin`1793367436365.6`与scrollY500一致。`focused-main-owned-hmr-root`全部6828帧解码、212张导出及全部contact复核，15.016667秒全窗灰、15.416667秒暗空，15.783333秒聊天恢复但Native窄黑槽，15.958333秒原页恢复；81.133333–82.233333秒再次灰／暗空、半窗拼接后恢复同一新闻阅读位置。原搜索框仍为北京天气，没有原页刷新或Native覆盖聊天；整页reload仍未通过无黑空／槽宽恢复的过程资格。

第四Run`13028999`六次模型误选第一张已X销毁页的历史候选，准确existing_missing后final称当前页不可用，实际第二页仍在。正确候选在第三Run后标题变空：shared同页初始化只返回URL，丢了Main同一state中的title，on-demand snapshot不补标题，释放时空值覆盖原描述；这不是HMR销毁页面的证据。当前Service内部URL结果改为同一已核Main receipt的url／title pair，Controller无新读、无旧标题兜底；缺页反馈另明确只失效该候选，可重新列一次并准确观察仍匹配任务的其它原页，不放宽歧义或unknown。真实worker三Run反例核缺失A后同Run仍可snapshot原B，零新增导航／输入重放。纯组件HMR夹具未观察到本Run进入agent，按准入拒绝源修改，未取得这轮纯HMR新资格；不为该失败再发等价任务。

此Main普通exit0、dev父链exit0，准确Main与已登记Service71326／worker71398均absent；Pane临时注释按原字节hash恢复，Controls文件未改。累计新账本`[266,168]`共434（本轮20），历史失败／unknown和原309不重写。单次人工wheel夹具在页首未移动且超时，未重发；非零阅读位置来自第三Run实际scroll。普通构建虽已离线生成同driver，但尚未启动且不含随后title／missing反馈修复，不能冒称普通构建通过。

继续定位源更新为何整页重载，实际安装plugin-react的refresh runtime明确拒绝Pane的`closeNativeBrowserTab`普通函数导出；该模块同时导出组件与三个会在重评时换身份的普通函数，失效沿Root传播。现将这三条实现原样移至[会话适配](../src/native-browser-session.tsx)，[Pane](../src/native-browser-pane.tsx)只导出React组件；原Main页面身份、调用scope、恢复核验及document-owned单调revision保持。离线[真实refresh runtime反例](../test/isolated/native-browser-refresh.test.ts)先在旧模块失败，再在组件边界接受且实际enqueue刷新；三个普通导出混回任一项仍拒绝。这是避免常规Pane保存触发Root reload的有限修复，不宣称非组件依赖变化、显式Root整页reload或OS resize灰区已消除，实际新制品资格继续分别核实。

该边界修后的首次开发启动因私有夹具仍要求种子Session在侧栏可见而超时；真实近期Session把它们挤到“展开更多”后，Root已就绪且未发任务。Main82245当前absent，原退出码未捕获，不追认为正常退出；七个登记子PID当前均absent不补历史birth。夹具改为等待原工作区与普通新对话入口，首次创建仍另核准确Store／workspace／新Session／Run；私有回归11项162断言通过，账本434不变。原零模型失败归`before-readiness-fixture-20261030-focused`，没有改产品或重置Profile／账本。

开发Main83947／Session`e67e6225-607d-4a1a-8487-60a67bad50f7`的新制品在已加载原Google页的agent阶段单次保存Pane，Root timeOrigin`1793369453141.5`保持，Caller generation1／viewSelection2保持，presentationRevision3→4；原WebContents2／incarnation／navigation5及网页timeOrigin`1793369582383.6`保持。首Run`860c9f1c`五次模型读取54°F，后继新Run`53a0c672`四次模型重新snapshot同页读晴朗54°F，所有实际Tool结果succeeded、零Interaction，均释放为human；不刷新、替代页或重发导航。原材料为`component-hmr-live.json`与`component-hmr-terminal.json`。

该轮90秒录像5099帧、137张自动导出及尾部49连续原帧已全部复核；Source保存临近自然片尾，首Run final及新Run2在片尾之后，二者不能取得该片的完整过程视觉资格。PTS89.400–89.450秒的四帧Native正文暗空，89.466667秒恢复后连续31帧至真末帧89.991667秒保持54°F／北京天气，无整窗灰黑、槽宽变化、旧图闪回或覆盖聊天。HMR、准确release及新presentation交接同处短窗口，但无可信视频UTC锚，不按录制文件创建Date伪对齐到毫秒，也不能只据此定单一cleanup原因。此短暗空仍未修好；Root未再整页reload与语义成功不覆盖它。Main及dev父链正常exit0，准确Main和登记Service83966／worker84038均absent，临时注释原字节已恢复。

同一最新代码的普通Main86551／新Session`0cd832b6-3cb5-4fc2-b984-d16c3318e055`限定两Run：`40b8f500`五次模型首次HTTPS读54°F并释放，真实X销毁WebContents2／旧pageId及incarnation；`baecb697`三次模型新任务重开取得WebContents4／不同pageId及incarnation，读晴朗54°F并释放。两次各只有一次实际Page.navigate，所有实际Tool结果succeeded、零Interaction，持久配置逐次核为Luna／Responses／low；普通Main正常exit0、登记Service86556／worker86581准确absent。普通120秒完整录制自然结束0，过程视觉资格单独按原图复核，不以Run completed代替；原始材料在`ordinary-focused-close.json`、`ordinary-focused-evidence.json`及`ordinary-focused-first-close-review`。两份制品的所有非文档源码及产物hash核零漂移。最新独立账本`[274,177]`共451（最新两制品17次），没有并入不可用旧309，也没有覆盖旧失败和unknown。整体主线仍因已确认HMR短暗空、显式Root reload及连续resize绘制问题保持未完成。

普通片6838实际帧、195导出中的全部11timeline／7candidate contact及16张边界／尾原图已直接复核：19.9417秒首轮54°F完整回复与原页仍在，19.9667秒真实X撤页后聊天扩宽；21.0083秒新消息在原回复之后，25.2583秒重新展开，27秒新深色页读54°F，38.0083秒第二完整回复与保页保持至真末帧120.0083秒。两次初次加载均有带网址／加载指示的短黑正文，未见已加载页突然丢失、白底旧页在新深色页闪回、错位覆盖聊天或重复消息。此为已导出全画布与候选邻帧的过程复核，并非逐帧肉眼检查全部源帧或证明任意短闪绝对不存在；页面销毁／新建身份和实际释放仍以上述Main与耐久结果为据。

四帧暗空继续取得两个独立离线红例：实际React Refresh保留原DOM节点时，Pane effect仍无条件发null；Main对已完成step2的完全同几何新revision也无条件hide。现仅在原节点仍连接原document、完整id／host／scope／visible／external／blocked及实际正向量测／遮挡均不变时，重复effect清理保留Live Native；旧observer／订阅仍全部释放，真实卸载、隐藏、scope改变、量测未知或清理／新setup异常均hide。Main仅对准确active/live/visible原页、无pending、已完成step2且完整scope、真实Root尺寸／zoom、bounds/layout及Native实际bounds全同的交接保持Live，仍完成两次新的Root witness；旧ACK／cleanup拒绝、sizeEpoch失效及输入资格保持，未恢复旧PNG。Root订阅／帧读取失败也明确hide。Pane／capture／unified／restore／refresh五文件73项1211断言、Desktop类型与Biome通过；这组新呈现补丁尚需对应可见Native下的真实witness与画面核验，不能把旧四帧暗空改记为通过，也不覆盖完整Root reload／连续resize。

对应局部核验只使用开发Main8037的一条自然语言任务打开真实`https://example.com/`，未重跑天气：Run`9bcf94fc-da03-4645-be54-8e1a73afe644`五次Luna／Responses／low、零Interaction／全部Tool成功并正常释放后，在同一准确原页idle单次保存Pane。Root timeOrigin`1793373276599.5`和原WebContents2／incarnation／navigation2／网页timeOrigin`1793373350284.8`保持，revision4的两次真实witness均收到ACK，证明可见Native下仍交付新Root证明。没有导航／重开原页，也没有把旧PNG当Live。90秒影片5102帧完整解码，128张导出全部8timeline／4candidate contact核完；另完整核PTS21–27.991667秒398连续原帧，交接前后未见正文暗空、灰黑、错位、旧图闪回或聊天覆盖。真正末帧5101／89.991667秒也已单独核仍保持原页与回复。SourceChanged Date与录制创建时间仅作宽范围定位，不冒称精确视频UTC锚。

这只授予最新补丁下该idle同槽单次HMR的局部可见Native／新witness／呈现资格；先前Google agent／release重叠的四帧失败仍保历史，未在最后补丁后重测该重叠场景。普通Main86551的首次HTTPS／真实X后新身份重开通过发生在本次同槽呈现补丁之前；导航／状态／lease／语义路径未再修改，可复用原对应功能证据，不升级为最终普通客户端的全呈现资格。Main8037及dev父链正常exit0、准确Main和登记Service8054均absent；临时注释在确认Main退出后按原hash恢复。最新独立账本`[274,182]`共456（本次仅5次），原失败／unknown及完整Root reload／连续resize的必要资格继续保留，整条主线不能判完成。

2026-10-31最后补验先以开发Main32024的新Session`262f3511-879e-4829-9f45-724980b8ca20`做一次自然HTTPS example.com任务，在原页已加载且Agent控制时单次保存Pane；Root timeOrigin`1793377007931.8`与原WebContents2／incarnation`67c530e1-57bd-4fd2-94b3-fa18acf4cc30`／navigation2／网页timeOrigin`1793377078897.5`保持，revision4两次真实witness完成。首Run`3596d277`五次模型正常释放；后继`9891da4b`七次模型在同页新观察后正常回复，其中一次`page.title is not a function`真实工具错误进入下一模型，随后修正读取成功，不能记全部Tool成功。两Run零Interaction、配置逐次核Luna／Responses／low。此后显式Root reload第一次只读status准确拒旧generation，私有operator过早停止后续阶段，第三条新消息未派发；正常退出前的新Root已恢复同Session及原页可见，不将未执行读取补成通过。完整120秒实录及原始结果保留于`final-active-hmr-root`／`final-runtime-evidence.json`，画面资格由其逐帧复核独立判定。

同最终呈现补丁的普通Main33979／新Session`93553de6-488c-4c5f-87c3-dc73676bd5fd`首条自然HTTPS请求`b6e135b0`五次模型正确读example.com正文并正常释放，全部Tool成功、零Interaction。普通菜单真实打开，但私有operator在异步popup建立前立即检查，误判未打开并停止，未进行原定连续resize／Root reload／后继Run；原120秒影片保留该实际菜单与原页，不能以此扩大资格。两次另起continuation均晚于各自自动finish，未派发任何新Run：前者native_sender_denied、后者socket ENOENT准确归已退出竞态，不倒推为产品恢复失败。两Main／dev父链正常exit0，准确Main及已登记Service／worker均absent；Pane临时注释退出后恢复原hash。新增模型仅17次，新独立账本`[279,194]`共473；旧unknown、失败和未执行范围保持，继续按源码缺口推进，不重发等价天气任务。

`final-active-hmr-root`离线复核已完成：6819实际帧／197导出未截断，10张timeline、7张candidate、HMR宽窗口10–22.991667秒741连续原帧及Root reload宽窗口52–55.991667秒229连续原帧均已直接核查，true end6818／119.975秒另核。HMR期间原正文、Agent边框释放及回复位置稳定，未见已加载正文暗空／灰黑／错位／旧图回跳或覆盖聊天；此为本次active单保存的局部通过。显式Root reload仍失败：3056–3089／53.566667–54.150秒全灰，3090–3095／54.166667–54.250秒全暗；3106／54.450秒聊天先全宽loading，3111／54.541667秒两轮恢复但右槽暗空并重排，3124／54.766667秒原网页才恢复，约1.2秒中断。最终稳定页与新Root身份不覆盖该过程失败。此处没有将全部6819帧表述为逐帧肉眼检查，也没有第三Run读取证据。

普通Main33979完整120秒影片已离线核6814帧、161导出全部11timeline／4candidate及24个精确边界帧。18.466667→18.483333→18.55秒的Agent／交还中／human过渡中正文持续；22.025秒菜单确实打开，至真末帧6813／120秒仍保原正文与回复。但1244／21.85秒在回复完成布局切换处出现一帧旧／新纵向位置混合的文字分片，1243及1245分别为完整旧／新布局；发生在菜单前，尚不能从录片区分客户端合成与采集原因，不授全过程无异常资格。旧制品、原字节raw与结果已归档至两Profile各自的`before-root-live-retention-20261031`；review目录保留原位。

整页Root重载的有限候选现由[首绘制引导](https://github.com/ferqx/kite-code/blob/86cb578eb4a1d1f5e2d373a00c513dfaa31cc35c/apps/desktop/electron/browser-display-bootstrap.ts)、Main和Pane共同处理：Main仅保留原准确Live页、已完成step2、无pending且窗口尺寸／zoom／原槽实际bounds不变的只读display intent；清旧展示／坐标资格并强制原生输入屏障，不携lease、refs或操作许可。preload同步核实后先隐藏真实Root树的呈现与输入而保整窗量测，在原左区域显示实际重载状态；原网页继续使用真实Native表面。新Root恢复准确原页与新Caller scope后，只在实际槽完全匹配时同步claim并揭示，再完成两次新的真实witness；沿用现有右栏展开动画的明确DOM状态等待，不加重试定时器。错误、卸载、目标销毁、大小／zoom／选择变化或屏障失败先确认Main撤页再揭示Root，准确已终止token可确认取消；丢取消确认不假造安全显示。没有恢复旧PNG、刷新网页、重开标签或重放动作。

该增量的Pane／capture／bootstrap／unified／restore／refresh／built-preload-IPC共7文件84项1363断言、Desktop类型与相关Biome通过。只为恢复后实际槽相同的Root重载提供保留条件；手调右栏宽度没有同步seed，恢复几何不同仍严格撤页并走新呈现，不授任意宽度保持或连续resize资格。旧host没有新bootstrap方法时保持原行为。上述离线证明尚不代替下述最新制品的实机过程。

最新Root保留候选实际开发制品Main55864已构建并启动，尚未发模型任务即在普通新对话准备时因真实焦点未确认退出。OS只读IOConsoleUsers明确`CGSSessionScreenIsLocked=Yes`，锁屏时间1793380812，属于系统约束；不反复点击、不解锁、不重投，源码不据此改成测试适配。Main／dev父链正常exit0，准确Main及已登记Service55896／worker55909均absent，页面清单为空。零新Run／零新增模型，独立账本仍`[279,194]`共473。`final-retained-root-service-20261031`operator未到起录、active Root reload或父通道Service restart，不能把已准备的步骤写成实证；当前新源码的Root保留、重启后新Run、普通最新制品及连续resize资格继续待桌面解锁。全局仅用户自己的开发Main17972，本轮未操作其Profile或网页。

桌面解锁后的开发Main67405／Session`671d4361-c197-488e-81e4-7193b6225ba9`／Run`920eb64b`实际首次HTTPS读到Example Domain正文并正常final；新增5次Luna／Responses／low，零Interaction，独立账本`[279,199]`共478。active Root整页reload时原WebContents2／pageId／incarnation／网页timeOrigin`1793382662535.7`仍在，但新Root generation3没有完成新step2，Root直到120秒片尾仍灰空，不能计恢复通过。录像6836帧、177导出及458连续原帧直接复核：10.258333秒起Root内容消失，10.850000秒出现重载状态，11.358333秒状态消失后Root一直灰；原Native正文未见同类消失。operator据此停止，未发Service restart或第二Run；Main／dev父链正常exit0，准确Main及登记Service67422均absent。原片与失败保留在`final-unlocked-root-service-20261031`材料中。

此失败已定位到固定Electron44.3.0的`webFrame.removeInsertedCSS`只从Blink author列表移除样式；原preload使用user origin，API返回后Root仍被透明遮罩隐藏。原生零模型探针`css-origin-native-v2-20261031`在同版本Chrome152.0.7977.78实测：baseline opacity1→author插入0→移除1；user插入0→移除仍0，下一任务仍0。首个私有探针生成脚本语法错误、没有运行CSS检查，失败另保留，不能计为该实证。当前preload改用author origin；引导在清intent／aria／状态前核实际Root opacity及pointer-events，若移除无效则取消Main handoff并保留pending错误。受影响22项416断言、Desktop类型／Biome通过，含构建后preload按固定origin行为的先红后绿及移除无效反例；其余未变证据复用。这个修复尚需最新制品实际重载闭环，不能用原生CSS探针替代UI过程资格。

修后开发Main73245的Run`94a8874d`新增5次模型，首问读取／正常final／释放及active Root重载的新generation3 step2已确认，原网页timeOrigin`1793383483897.4`保持。原认证父通道随后实际替换Service并ACK成功，新Root generation6也完成step2，原页保持human；operator在ACK与attach之间过早用未绑定Caller的generation0读state，按请求合同返回invalid_native_request后停止，未发第二Run。此为私有夹具代际错误，不能写成重启未执行或产品永久失联；后续只在明确Root重载窗口等待正式root-ready，不把任意业务invalid改成可重试。Main／dev父链exit0，准确Main及登记旧／新Service73262／73589均absent。账本此时`[279,204]`共483。

该片6775帧、187导出、全部94张sheet与24张原图已直接复核，重点12.008333–28秒908连续原帧：active Root在13.733333–14.841667秒、Service Root在22.908333–24.016667秒分别有约1.108秒可见左／上灰底加载过渡，前者含短黑底加载文案；右Native正文持续可见并直接恢复工具栏和原布局。release及首Runfinal未见正文暗空／位移／重复回复，真末帧120.008333秒稳定。这授予原Native连续保留及Root合理恢复的有限过程证据，不称整个UI全程不变，也不补第二Run资格。原始片已归`after-author-root-observations-20261031`，制品／标记归`after-author-root-markers-20261031`，review目录保持原位。

普通修后Main75447／Session`37848f8e-9289-4ec0-898d-0da2178e8801`的首Run`d79439aa`5次模型及重载后新Run`11be0952`4次模型，均Luna／Responses／low、实际Tool全部succeeded、零Interaction／审核。第二Run绑定同pageId／incarnation／WebContents2的新lease并实际取新AX，零再次导航，准确读中文首段并释放；两Run的code_session／browser.session均以cancelled及cleanup confirmed正常收口，不误记Job全success。首Run实际把第二个英文段落称作正文第一句，故严格首句任务未完全通过，Tool成功不能覆盖内容错误。一次异步菜单打开、26步连续resize、idle Root reload及新消息均执行，完整视觉结论仍按独立审片归位。新账本`[288,204]`共492，Main与登记Service75452正常exit0／absent。

本普通片末段一次新的固定API路径检查也否定hidden-but-painting方向：setBackgroundThrottling(false)后，实际目标bounds427×748／DPR2，两个hidden完整frame及stayHidden capture仍只有旧594×1496（297×748）像素，没有854×1496新viewport。准确原bounds／backgroundThrottling恢复后Root重载重新订阅；该实验不授UI资格。前两次默认hidden与此次不同，三个否定结果均保留，不继续等价实验。

剩余Service新Run检查在开发Main77212自然首问Run`86aca519`成功后，仅一次原父通道替换旧Service77232→77515，原WebContents2／pageId／incarnation／网页timeOrigin`1793383971033.2`保持，Root generation4及step2正常恢复。随后一次真实新消息已持久接纳run.start command`897520f5-72de-4d9f-a2d3-821fef58b7a9`（accepted），但未应用、未建立新Run，UI保投递占位，operator超时不重发。此是需要修的接续缺口，不能按Root恢复授后继读取通过，也不能把未知请求当未投递。Main／dev父链exit0，准确Main与登记两Service均absent；新增仅首Run5次模型，当前独立账本`[288,209]`共497。该失败和原accepted命令保持，接续定位不重写冷记录或重播消息。

用户最新明确热更新不必过度展开：主要是自动化期间修改源码触发开发热更新，后续须冻结代码后再做固定制品业务验证。因此停止扩大HMR／强制Service重启测试，不把额外开发恢复架构作为闭页读取交付前置；已证失败与真实恢复边界继续保留。Main77212的新命令阻断已定位到旧builtin.session-title/generate的terminal outcome_unknown缺少verified-reconcile proof，owner-dispatch门禁拒绝取得执行权，而reconcileSession未扫描该terminal unknown，故accepted但未应用。它不是页面连接丢失。原unknown、accepted及安全门禁不清除，也不重发；该强制reload实证中的标题unknown门禁限制与同进程冻结制品业务分开记录；准确诱因及跨进程适用范围见后续只读核对。

按该收敛要求，最后冻结普通Main80970／Session`61e46191-59c7-4207-81b9-5d295502e731`两Run`b306511c`／`59e25d80`分别5／2次Luna／Responses／low，真实首问读47°F；实际Tab X销毁WebContents2／pageId`browser-9b77cce9…`／incarnation`acbe6b87…`后，一次明确重新打开天气网址的新消息建立WebContents4／新pageId`browser-b2edd7c5…`／incarnation`cfed0936…`，读“局部多云、47°F”，与真实OS画面一致，两轮均释放并保留结果页。首轮7Tool、第二3Tool全部succeeded，两个Run各两生命周期Job均cancelled且cleanup confirmed，零Interaction／审核。每轮只有一次实际Main navigate及新AX；第二轮无显式close Tool，由Run终结宿主确认释放。此轮模型直接按新明确google.com网址重开，旧released URL实际为带sei的google.com.hk，因此没有触发existing_missing，不能写成真实覆盖旧候选missing回退。

该片原始材料`frozen-weather-close-20261031`保留，源码／52私有输入／147制品分别在执行中及自然录制完成、Main正常exit0后核零漂移（源码2620文件）；没有源保存、HMR、Root reload、Service restart或业务动作重放。准确Main及登记Service80975均absent，账本`[295,209]`共504。

冻结天气片的过程视觉现已通过上述有限业务范围：6879实际帧、331个不同导出，全部10张timeline／7张candidate／12张补充sheet及关键原图直接查看，四个关键窗口175连续原帧无遗漏。14.1秒首答47°F完整，14.216667秒Tab／地址栏先撤而原正文仍在原槽一帧，14.233333秒正文撤除后没有旧页重现；新页19.025–19.083333秒为真实新加载暗空，19.183333秒新47°F正文出现，没有旧白页闪回；21.433333秒第二完整回复与实际局部多云47°F一致，21.55秒控制标记撤除。随后采样与真末帧119.991667秒保持回复和结果页，未见已加载正文再黑空、错页、覆盖聊天或消息重复。未宣称逐张目检全6879帧，原resize／Root失败仍不被此片覆盖。review与review-boundaries目录保留，这一闭页读取业务子项完成；用户随后明确保留缩放缺口，本次不继续结构调整。

最后只读标题核对修正上述限制的归因与范围：Main80970普通Session也有同类标题Model failed／Job outcome_unknown，发生在首Run结束前，并非reload或退出才引起。两例标题封存设置均为Luna／Responses／xhigh；隔离model-preload按用户授权只允许low，在原fetch、调用账本及transport日志之前拒绝非low，而主线7Model均为low。短失败窗口与无标题HTTP账本支持授权护栏阻断的判断，但未捕获该次guard字符串堆栈，不写成Provider自然失败。私有护栏未被放宽，未发xhigh请求或补计调用。精确SQL只命中该标题unknown、无reconcile proof；普通Session同进程第二Run借热owner成功，不证明新进程能接续。按当前worker准入与terminal unknown扫描边界，新进程恢复该隔离Session仍会recovery_required；这是源码／SQL推论，未另做重启实机。原unknown及accepted保持，不推广为普通用户环境普遍失败，也不宣称所有Session执行均成功。

正常resize缺口另已闭合源码与过程：proposeLayout的同几何retain不适用于窗口尺寸变化，随后保旧frame并隐藏Native，连续proposal替换pending直到两次Root witness完成；Pane以旧frame宽高绘图。Main75447在resize期间Native实际一直hidden，最终step2后才呈现525宽新槽；原297宽正文／右黑空主要是这条主动冻结策略，不能仅归因Electron未出新帧。来自ResizeObserver的同步量测并不证明Root新帧已呈现，直接提前present会重新打开旧Native先覆盖聊天窗口；pending屏障与sizeEpoch只能保障输入和迟到，不能代证像素顺序。未在最后冻结业务验收期间改动该策略或引入旧图补偿。曾评估Main拥有聊天、工具栏及网页原生分栏和裁剪边界的结构候选，尚无实机资格；用户已明确本次不继续该结构调整，保留缩放缺口。

2026-10-31收尾决定：用户明确选择“先收尾自动化修复，明确保留缩放缺口”。本次交付以已经验证的自动化修复范围收尾，`iteration_complete`为ready；最后普通冻结制品的真实HTTPS首问、Tab X销毁、明确新任务以新身份重开读取、正常释放与保页均有准确冷记录及过程画面证据。收尾仅同步文档，复用未变源码的既有必要验证，不再启动客户端／模型，不继续HMR、强制重启或内嵌分栏结构调整。连续resize的旧宽度画面／灰边／黑空及其原始失败明确保留，隔离标题unknown与跨进程接续限制也不改写；不据此授整个浏览器呈现或正式发布完整资格。模型账本保持504，未stage、commit、push或创建PR。

Service重启验证已换为隔离driver在本进程观察原正式认证父通道，原peer仅一次发送新immutable Service请求并核exact ACK；未知不重发。私有21项214断言及编译通过，不修改Service源来触发用户Main17972的watcher。此路径不授文件保存watcher资格。Native新viewport另找到固定Electron44.3的明确hidden-but-painting API路径，前两次默认hidden／stayHidden实验未启用它；一次新的私有首帧检查已准备、未运行，不能据官方支持或代码准备宣称实际新尺寸绘制成功。

当前产品合同已按用户最新要求收敛：三种模式均在打开或导航前按来源核对用户许可。“允许访问此网站”仅对当前会话的当前来源有效。历史单次决定仅限原调用，旧全站标记不再扩大页面导航范围。Main 在自动化期间拒绝超出当前站点授权的主框架重定向和链接跳转；自动化结束或需用户处理时释放控制并正常final，保留网页，不创建人工交还、等待或Continue。用户下一条新消息在新Run重新绑定同页并获取新快照；首轮读取／脚本失败也必须允许准确收口后的第二轮继续，旧元素、图像和控制引用不可沿用。此前人工交接各轮证据仅保历史事实，不再是当前Native默认交付目标。

当前候选将代码环境和Browser Job分开收口，Controller.prepareRun在VM准入前等待旧Job真实stop／dispose，原unknown不替换。新Run候选没有旧控制权，browser.page工厂无I/O，首次snapshot才经原open重新绑定；Service保存从真实acquire保留的pageId／incarnation及requireExisting，Main精确选择原页再核URL，attach后与Controller启动读取时分别复核，缺页／替换／变址零fallback、零导航。普通fresh仅复用唯一准确URL或唯一未导航／未acquire初始空白页，不同URL新建，同URL多匹配不猜测。UI scope／unmount和Main renderer重载只隐藏网页，restore以同scope多页清单和独立activeId恢复；原Job目标与用户当前选看页分别保存，明确X的活动／unknown页同Job不抢回，真实新任务租约可重新呈现。菜单及同步量测保持原修复，最后真实模型／连续画面仍须按重新生成的两配置新制品验收。

本次新增与受影响的20文件回归372项4268断言通过：Agent／Main身份链147项1582断言、UI／Main生命周期9文件独立执行98项1266断言、Service106项1260断言，以及页面Host21项160断言。Service最终复验已在本机实际随机端口完成；普通受限运行因无法listen导致33项环境失败的原日志保留，不改为产品失败或覆盖。四包类型、相关Biome、边界／API、文档检查通过；Agent构建与资产2项35断言通过。受控Main表单和JSDOM不能代替真实Electron页面；这组回归不含随后实机发现的跨Root文档显示序号问题，当前不声明完整修后客户端资格。

2026-10-30原仓库`.cache`在01:33消失，废纸篓同名目录因OS权限不能读取或恢复；原材料当前不可用，不能再核其完整性。009普通制品在消失前完成构建，开发制品与两客户端均未启动。用户随后明确要求“重新生成”，因此沿已授权的普通／开发各一配置及最多两实例范围重新准备隔离验收，不复制用户Store／会话，也不把新Store当原配置。此前最后已观察模型累计309仅保历史事实，新验收从独立ledger计数；旧STARTED／RESULT、录像及unknown不补造。产品源码、定向回归与`/private/tmp`日志仍在，修后真实资格继续待验。

页面已不存在、已变址或操作中失去连接时，统一工具结果须向下一模型解释发生了什么，保留机器可核的原原因和结果，不只返回错误码。无法确认关闭原因时只说明页面不可用或连接中断；已派发效果不明时明确最后动作可能已经发生，禁止自动重放或创建替代页。切会话／隐藏普通Tab仍不等于关闭后台页面，不能据此谎报页面已销毁。

本候选实现[已确认方案](../../../docs/plans/2026-10-28-browser-computer-use.md)的全局内置 `browser-use`、新 Native 单模型入口及持续页面 API。技能由 Agent 的固定内置源提供，Service 无条件合并其目录元数据，不从项目或用户目录安装；加载仍核当前选中工具和宿主能力。Main持有普通页面，浏览器绑定沿原Tool／Run与最终硬准入建立，不发审批或页面Question。旧Question、拒绝、取消及unknown只按准确历史保留。代码Job、原browser.session、Main租约和网页效果各有独立终态，不以模型最终回答代证。

[页面 Host](../electron/browser-page-host.ts)在已有私有页通道中提供有限对话框和坐标操作。对话框只返回当前准确 dialogRef/type，不把 prompt 内容作为任意输入入口；具备自动化 Host 的普通页允许 CDP 处理对话框，保留 sandbox／禁 nodeIntegration／safeDialogs。坐标来自同一正式截图的私有 capture proof，核页面、租约、导航、尺寸、DPR、滚动和单次消费；漂移在派发前拒绝，部分派发后不能确认保持 unknown。正式 PNG 的私有响应限额仅提升截图路径，不放大其他通道；模型只见 Artifact 中立图片和不透明 imageRef，不见 CDP 或 Main 身份。实现与限制见 [Browser owner](../../../packages/agent/src/tools/browser/README.md)。

固定Electron44.3.0的[dialog helper](https://github.com/electron/electron/blob/v44.3.0/shell/browser/api/electron_api_web_contents.cc#L2030-L2061)未实现Chromium的原生UI清理回调，而固定[CDP处理](https://github.com/chromium/chromium/blob/152.0.7977.78/content/browser/devtools/protocol/page_handler.cc#L1645-L1675)即使这步失败仍返回成功，这解释了005的Accepted与残留窗口并存。当时的 Main 只在准确 dialog 决策的CDP成功后，复核原WebContents、父窗口、attachment、页面／控制身份、导航及该contents的原生dialog序列，再调用[该固定版本单contents的取消事件](https://github.com/electron/electron/blob/v44.3.0/lib/browser/api/web-contents.ts#L730-L782)中止残留MessageBox；默认已中止回调不会再次决定网页结果。隐藏child view仍属于原BrowserWindow，macOS的[AbortSignal父窗口条件](https://github.com/electron/electron/blob/v44.3.0/docs/api/dialog.md#L331-L335)必须实际匹配。连续新框、导航、控制或owner改变时拒绝清理并保unknown，不能用旧回应关闭新框；普通人工页的dialog handler不替换，网页confirm语义不改。受影响Main／Host两文件55项553断言、Desktop类型与Biome通过，含确认／拒绝、首次未呈现的后台页、九类迟到变化、丢失ACK和零旧mouseup。此为固定Electron内部兼容接缝，不是模型能力或通用公开API，当时修后原生画面仍须真实重验。当前接线和实窗回归见[网页对话框与边界回归](#网页对话框与边界回归)。

Native 统一路径关闭默认轮询截图和动作后自动截图。控制装饰由真实租约／输入事件驱动；模型需要视觉时才取正式 PNG，语义快照包含可见普通文字和有效元素。普通网页不再提供指向注释入口。[会话卡片](#后台网页与会话卡片)的本地预览独立于正式截图和 `browser.capture` Action。兼容旧独立浏览器仍使用原预览路径。验证入口为[需求捕获 DOM](../test/isolated/agent-browser-demand-capture.test.tsx)、[截图](../test/isolated/native-browser-capture.test.ts)、[页面 Host](../test/isolated/native-browser-page-host.test.ts)与[共享通道](../test/isolated/native-browser-shared-transport.test.ts)。

### 历史阶段与准确资格

下列真实窗口记录对应当时的候选。当前可重跑的相关范围是[右栏开合、页面和菜单状态](../test/isolated/native-browser-pane-dom.test.tsx)、[Root 重建后的展示恢复](../test/isolated/native-browser-restore-root-dom.test.tsx)、[窗口 IPC 与操作准入](../test/native-window-ipc.test.ts)。

以下按当时制品保留真实成功、失败与未覆盖范围，旧人工等待／审批和Main旧anchor外推的实现说明不代表当前默认流程。用户后来已明确放开模型次数，并允许011／012两个隔离配置及必要重启；先前各轮数字和许可阶段仍保留原事实，不能从历史待批表述推导当前仍需重复许可。

2026-10-28 本机 macOS／Bun 的真实分别保留 BUILD、原 UI 过程、OS 合成、站点独立效果、冷读与 RESULT。用户当时限额为两个隔离 HOME/Profile 实例（desktop:dev、普通构建各一）和合计最多60次 gpt-6-luna／Responses／low。实际 dev 调用4次、普通构建32次，共36次；普通构建为直接本地制品、无 Vite、testDiagnostics:false，不是正式安装资格。没有复制现有 Profile／Cookie，也未改用户默认模型配置。本机原始证据已缺失。

`attempt-001-dev` 的自然语言发现全局技能，但执行器资产定位未覆盖源码宿主，得到准确 capability_missing／executor_unavailable，零网页与 Browser Job。已修为源码宿主引用固定 built worker；同一开发实例热更新后，夹具缓存旧 generation 无法继续，故不宣称修后开发操作通过。实例最终退出0、登记身份 absent，原夹具错误保持。

`attempt-002-build` 从自然语言实际加载技能和 API 资源，经 browser_execute 到原新页 Question；回答前零页面／Browser Job。允许后同一 Main 页完成 UNIFIED-42 填写与一次服务端业务计数，后续同网址复用保留输入和计数。真实模型取正式 PNG，下一次远端请求确含图像，核实计数1，并完成下拉 High、悬停 HOVER-73。过程中实际 OS 合成观察到 Agent 光标、屏障与控制装饰；没有以最终截图替代中间状态。首次语义快照遗漏普通 Count 文本，模型没有伪称已核实；源码已改为完整语义观察并通过回归，修后实机待验。真实 confirm 因 Main 原 disableDialogs:true 自动 dismissed，模型明确报告未能接受；源码现只在无自动化 Host 时禁用对话框，修后实机仍待验。

同一普通构建的 canvas 尝试在正式图像读取时报原 tool_failed／outcome_unknown，未派发 pointer，站点 canvas 效果为0。已补精确只读截图错误返回，避免一般读错误被包装成网站副作用 unknown；原记录不改写，实际故障原因与修后完整坐标流程尚待实机核实。另一次语义跟进在填／滚前模型失败，后台切换夹具发现原 Run 已结束，因此没有取得后台持续操作资格。后续独立 Session 的真实拒绝没有重复提问、零网页／Job／站点请求；授权等待中实际点击“停止任务”后原 Run、execute、open、code_session 均 cancelled，交互移除且站点零请求／效果。这两条为已通过的拒绝与取消流程。

普通实例正常退出0，14个已登记原生出生身份 absent；原 Browser／代码 Job 已分别保留确定取消或原 unknown，旧三处 unknown 目录身份不变。登记进程消失不扩称完整进程树监督或清除原网站 unknown。当前未取得修后 dev、完整 DOM／弹窗／坐标／人工继续及后台体验资格，完整方案保持进行中。定向隔离回归及类型检查结果沿当前 Browser／Service／AI 各 owner 核对，不由上述局部实机成功推出全部发布可用。

本候选最终定向验证在同一耐久工作树、macOS／Bun1.4.2 执行：Controller／页面API／Main截图／页面Host／execute／host-revocation／human-async-runtime 共7文件135项955断言通过；Agent、Service、Desktop、AI typecheck 通过。Agent manifest 包外真实隔离执行器及现有闭包1项76条 Bun 断言通过；统一边界、workspace、文档结构与影响检查通过。此前沙箱内执行既有实际 Shell 的环境失败与修正前清单断言保留在原日志，普通 OS 复跑取得上述准确范围。没有据此把未完成实机场景或正式发布资格改写成通过。

2026-10-29修正候选：根据用户明确要求，网页任务复用原权限。Service核真实 `browser.open` 的最终派发、原输入与任务身份，Main沿原私有commit验证准确凭证；Full及已通过Auto不再额外发页面Question。仅两个新代码编排定义没有独立外部效果，网页API仍逐项鉴权；Native browser.session只有同原开页证明和当前policy／controls时复用，普通Auto开页受控验证恰好一次checker。旧证明、legacy、额外权限叶或模式变更仍保守。普通手动页移除“交给Agent／等待接管”的预arm入口，实际运行中的暂停接管、明确继续及停止保留；没有将网页文字、模型字段或Renderer声明作为权限。

同日用户原天气轮的只读记录定位到额外5秒等待错误：open在上海00:01:09.111返回starting，Browser Job的自动审核于09.148派发，14.202被取消；Job adapterAttempted:false，未进入实际浏览器启动。统一入口现跟随原Job授权、资源、启动和终态，不另设该5秒期限；当时的实现共享通用进程池：总容量不足 2 时拒绝准入，并按 `floor(process/2)` 限定并发代码环境。当前默认不使用这套限制；现行默认与显式共享模式见[浏览器 Job 生命周期](../../../packages/agent/src/lifecycle.README.md#浏览器代码-job-与-run-收口)。底层Tool失败／异常／拒绝／已落定unknown交回下一模型，整轮不因工具结果硬退，明确用户取消及实际存储完整性失败保持。原天气轮在Tool失败后确实又正常派发一次Model，该Model约1.8秒后独立model_failed；当次原请求配对与本地SDK转换可核，具体供应商／传输原因未留存，不能归因网络，也不能称等待修复已证明消除此独立失败。

`attempt-003-dev` 是获准新增的真实desktop:dev／Vite／普通Main实例，10次调用准确gpt-6-luna／Responses／low。首个Model在任何Tool前model_failed、零页面与效果；新明确任务随后加载全局技能和API、统一执行，在原Question允许前零页面／Browser Job，允许后唯一原页完成DEV-FIXED-42、一次业务点击，完整语义读取核两个计数1；真实confirm的dialogRef接受后页面Accepted，OS过程捕到弹窗、控制装饰和屏障，结束后manual且页面保留，dev与Main正常退出0。此证明修后资产定位／完整语义／弹窗路径，仍是额外Question移除及后续Loop／几何修正之前的固定制品，不扩为最新全部流程资格。

`attempt-004-build` 使用无Vite、testDiagnostics:false的普通本地构建，5次同模型／协议／low。完整语义观察成功，正式图片在Main返回capture_metrics_invalid，原image及execute准确failed；模型随后完成明确的失败说明，Run completed，未派发canvas输入，站点画布／业务效果均为0。原页在创建到截图失败时始终hidden／0×0，首次非零present比错误晚约9秒，现新页初始化为hidden960×540，后台执行不再等待Renderer首次展示。真实present后沿当前容器更新，严格finite、DPR、PNG、hash、navigation及capture proof继续保留。旧002的图片unknown不改写为004已知失败。

用户同时观察到resize时Native页越出侧栏。Renderer与所有实际overflow裁剪祖先取交集并监听其尺寸；当前候选由SessionPage真实Panel props共用的尺寸约束及当前量测，给Main提供最多两层、每层两Panel的闭合布局。Main按实际window／zoom投影导航固定像素、右栏相对份额、分隔线及min／max／collapse，并同步shield；迟到的旧窗口量测仍投影到当前尺寸，真实Renderer随后校准。边缘向容器内取整，尺寸变化使旧截图proof失效；失去支持布局／非零投影资格时撤下原页与shield，等下一次真实量测，不保留越界旧宽，也不猜任意栏位比例。早先单纯按旧宽右锚的缺口由下述006录像复现，不能用其旧局部成功覆盖。on-demand注释由当前 `selection.canInvokeExtensions` 派发原read-only capture Action，修复annotationOnly误传false；综合fixture验证有效PNG／JPEG、DPR2像素和Main proof hash闭环。工具栏Agent按钮只依真实Main phase变化，受控测试中多次loading保持同一节点和文字；整体体验仍需修后实机。

同selection刷新还复现了独立展示缺口：NativeCaller保留准确加载身份时，Main原present误用fresh写入scope而拒绝；Renderer又在ACK前锁存bounds，使相同尺寸的后续layout事件被吞掉。现仅展示使用Main既有同selection身份，明确失效的私有provider不fallback，导航／授权仍核fresh scope；Renderer成功ACK后才记住bounds，迟到ACK不能覆盖新尺寸，失败等待真实layout／visibility事件再报，不增加定时重试。[Main IPC回归](../test/isolated/native-browser-grant-ipc.test.ts)8项98断言、[Pane回归](../test/isolated/native-browser-pane-dom.test.tsx)6项218断言及截图24项175断言通过。该机制能造成零视口或旧尺寸停留；004未记录当时present拒绝，不能据此补造其唯一故障原因。

[会话选择](../src/desktop/use-session-selection.tsx)将只有目录、缺少当前选择的画面标为仅供展示。此时保留原网页，暂停新建标签页，等 Main 重新确认该会话后再恢复一次。若同一选择仍在，只是后台刷新，[恢复逻辑](../src/desktop/use-desktop-workspace.tsx)复用已核实的页面和读取身份。选择、权限、来源或租约实际失效时仍需重新核实。[根组件回归](../test/isolated/native-browser-restore-root-dom.test.tsx)检查标签页和视口身份、恢复次数、失败重试及延迟返回的旧页面。

上述根恢复最终1项36断言；包含它的7文件补验共73通过／0失败／3项Windows专用跳过／1116断言，覆盖普通人工继续／停止／unknown、真实根选择等待、SessionTabs、面板输入后禁写、原生面板与桥、Main生命周期。Main文件在普通OS权限下运行本机loopback夹具，未启动第五个验收客户端或外部模型；沙箱EPERM和修前文案断言留在原日志。Desktop／UI最终类型检查、定向格式及文档检查通过。JSDOM证明状态节点与因果顺序，不取得真实像素、物理输入或安装资格。

003、004均正常退出0，004登记13个原生身份absent，原Browser和代码Jobs确定取消，三处旧unknown目录identity不变；这些进程采样不代证完整历史coalition，也不清除旧unknown。四个实例许可均已使用，共51／60次模型调用，剩9次；当前没有在运行的本任务实例。最新Core权限／Loop、隐藏初始viewport、resize和后台／坐标／人工继续全过程仍待更新制品实机，原后台gate未完成切换，不能计后台通过。定向证据包括Loop7项46断言、并行／准入与长任务／审核共50项862断言，代码环境25项247、资源4项34、SIGKILL恢复7项122、源码外隔离多步代码1项76；Native截图24项175、pane6项212、unified-flow3项86、grantIPC7项85、async-root4项250，权限／Service矩阵与实际单次审核由Service owner维护。最终候选按文件隔离的31文件集为323通过／0失败／3363断言；另补Core拒绝与任务报告43通过／0失败／1项Windows专用跳过／465断言。受控通过不替代上述未完实机和发布资格。

用户随后要求持续真实模型回归并重点观察右侧浏览器tab内容区，先按额外2实例及累计75次执行。`attempt-005-dev`的实际开发Main在Service启动时退出，零Run／Model／Tool／网页动作；原因是隔离夹具用自定义环境变量传调用额度标识，而正式paired环境白名单不传该变量。仅修下一夹具为固定授权文件的精确校验，未改产品或放宽守卫；005 Main准确birth absent，原退出码未捕获保持null，不称正常退出。`attempt-006-build`普通制品关闭testDiagnostics，真实24次gpt-6-luna／Responses／low，累计75；原固定额度和失败记录保持。用户其后明确放宽次数限制，后续仍按同一模型、隔离无凭据页面及原主线继续并保留准确累计。

006的Auto自然任务正常完成，唯一一次authorization.check批准browser.open，没有额外页面Question；真实读取标题／空文本，零业务写和点击，两个解释器／浏览器Job分别确认停止，原Main页保留。Full任务实际填入LIVE-75，随后用旧观察选择下拉在派发前stale；原失败进入下一Model正常解释，Run completed而任务意图未完成，不是Loop中断。明确的新恢复任务未重复填写，完成High／HOVER-73／真实dialogRef接受／一次Execute once及两个计数1；正式PNG四次进入后续Model，蓝点和拖拽实际各1。原call／result与图片来源配对完整，unknown未被重放或改写。

该恢复任务随后只调用ask_user，没有真实requestHuman，故提问时Main仍Agent且输入盾可见，不能称模型已交还。实际点击“暂停并接管”后Main human、shield隐藏；程序化焦点夹具未获确认且零文字，后经原可见文本框的系统辅助功能编辑成功HUMAN-VERIFIED，原业务点击仍1。浏览器原10分钟lifetime在长时间检查期间正常结束，之后不再显示继续入口；未取得Model读取人工文本或继续资格，不修改原期限来计绿。最终普通UI停止原等待Run／Question并取消未答问卷，Main正常退出0、原登记身份absent。全局内置Skill已明确真实交还、问答与控制权的区别，以及确认派发前stale后观察实际效果再继续剩余动作；9项96断言及Agent／Service类型通过，新指导尚须修后实机核实。

006的自有窗口连续录像保留在同目录runtime，系统AVFoundation按实际PTS逐帧解码。Auto完整60秒3435帧中，首次完整页出现后到终态未见记录到的白／黑空帧、整体缩放、消失或越到聊天；Main页矩形与1781条UI观测相符，close仅撤蓝光，实际采样间隔8.333–33.333ms，不排除更短闪动，也不代证resize。Full新任务接管阶段Main另有约7ms的真实y92→140、height687→639→687变化，未伴随window resize；恢复录像第371帧（6.475秒）实际拍到48CSS像素下移和黑带，下一帧恢复。真实SessionPage／SessionTabs的held restoreKey回归复现核对段落增加布局子节点，现仅无标签时展示该段落，已有页原核实和分配门禁仍保留；18项342断言通过，不能将旧006制品当作修后实机。

同一resize录像第2125帧（37.0083秒）另拍到1400→1100缩窗时Native内容左边652CSS而工具栏左边764CSS，覆盖聊天112CSS；下一帧恢复。Main先按旧447宽度右锚，随后Renderer才报告335，表明旧宽右锚不足以跟随真实相对分栏。第2561–2562帧（44.5833–44.6秒）整页黑空与菜单相交触发的Main隐藏约40ms吻合，随后原页恢复。二者分别归布局投影和菜单呈现交接排查，不归因agent-browser后端。录像画布固定于开始窗口尺寸，扩窗超出画布处没有像素证据，不能把录制裁边计为产品越界。

布局修正的受控增量：bridge／capture共29项251断言、Pane7项244断言、grant IPC8项98断言、SessionTabs17项300断言通过，Desktop／UI类型及相关Biome通过。生产Panel库自身执行导航像素保留、1400→1100→800→1800缩放、右栏min／max／collapse与导航关闭，Pane投影与其独立决策对齐；该DOM测试手动提供flex／offset几何，不能代证真实Electron合成和实际CSS布局。Main另核旧量测、zoom、正常resize不hide、失去几何资格撤下及图片proof失效。修正后的连续实机仍待007／008，当前不增加发布资格。

菜单呈现衔接由[Native menu](../src/native-browser-menu.tsx)、[Pane](../src/native-browser-pane.tsx)和[Main](../electron/native-browser.ts)负责。用户明确打开控制／选项菜单时才取一次当前可见页PNG，Main以原实际呈现scope、页对象、导航、尺寸、scroll及zoom前后核实；私有预加载方法只返回该呈现帧与短期单次key，不能作为模型imageRef、坐标proof或DOM观察。图片解码、按Main实际可见CSS矩形铺好后，再核key隐藏原生页；hook等待这次准确hide ACK后才打开Popover，不能同时发hide并先显菜单。菜单关闭等待真实present ACK才撤图。迟到、切页、resize和错误撤掉旧画面；截图／解码仍只准备200ms，失败走明确无图占位并在普通hide确认后开菜单。hide拒绝则保留关闭、沿原错误位置提示重试或停止原任务，不假造隐藏成功；停止不等待Core Action／审批或网页队列。

该路径不复用 `browser.capture` Action：后者会更新语义seq／refs并占观察owner的pending门禁，可能阻挡交还／停止；普通无browserId页也不能用它。呈现帧不进Core、Artifact、Model或正式输入证明，不attach CDP、不改变元素引用、不默认轮询；菜单中的冻结图不代表后台停住。普通截图／注释仍沿原Action和权限，工具及协议版本未提升。当前受控验证与后续真实连续帧分别记录，不以私有接口存在宣称黑帧已完成实机修复。

010自然录像的一帧菜单被Native遮挡后，新增hook与真实Pane held-hide ACK先红后绿：准备成功与无图fallback均不得提前开菜单，实际hide确认才显示；准确拒绝后的原入口重试／提示、切页取消、迟到ACK及关闭show ACK保图继续覆盖。menu、Pane、人工控制、统一流程及异步根五文件37项890断言、Desktop类型及Biome通过。Source仅改上述两个Renderer文件，Main／工具／协议未变；这证明受控握手顺序，修后真实Native合成仍待新制品。

007沿真实desktop:dev启动Vite和正常Main，关闭testDiagnostics，13次gpt-6-luna／Responses／low使本轮累计88。其Service入口保持external，实际Core解析到当前仓库src／runtime／execution；同入口SHA不证明旧Core，runtimeClosure另核真实源码哈希，本结果不是独立安装包资格。Full实际填写AGENT-SEED、Execute once只一次且两计数1，随后真实requestHuman使Main human／debugger detached／盾隐藏。普通信息提问参数失败进入下一Model，之后有task.events和files.list，最终原Run completed；这是未按要求等待人工的实际失败，不能把回复完成记为任务完成或继续成功。

该轮输入夹具的Meta+A未生效，实际已核字段变为AGENT-SEEDHUMAN-OK-007，未重试；模型／权限选择夹具强行移焦关闭菜单，以及录制前1000高与系统839不符均作为夹具失败保留。原窗口扩至1600却保留x206，物理屏外右栏不能按AX点击成功计；150秒录像8541帧实际3424×1902，内容原点112／76，有效Native条只含左170CSS像素。实际PTS全片最大33.333ms，开始及交还关键段最大25ms；对全部可见帧与关键原尺寸图核查，该有限区域无48px恢复占位、黑空、缩放或消失。3711条几何仅一组toolbar／viewport，真实phase依次接管中／Agent／交还中／人工，menus最大0。最右标签和菜单没有有效像素，不据此宣称整页、工具栏或菜单实机通过。

007退出未获正常确认，原Browser Job unknown及夹具最终137保留；全部登记出生身份在准确tail清理后absent，旧三处unknown目录不变，不扩大为完整历史监督。原因和当前Main先hide后release／exited再destroy的修正沿[退出收尾](input-and-startup.md#原窗口关闭与退出收尾)核实。Browser另已加入[原人工receipt完成条件](../../../packages/agent/src/tools/browser/README.md#异步人工交接候选未发布)，防模型final提前结束原Run；Native完整mock现确实在waiting_execution点击原继续，A-B-A后一次回应／纳入并在原页继续。该增量9文件116项1389断言及Agent／Service／Desktop类型通过；修后真实单次继续、完整屏内菜单／resize与后台资格仍待008新制品，旧007不恢复或洗成成功。

该新Run占位已在共享SessionTabs收敛：只有尚无标签页的初次恢复显示正常流核对文字；已有页更换restore key时仍进行原读取、禁止新分配并在失败后自动重试只读恢复，但不插入挤压视口的状态行。自动重试仅重读保留页，不重新导航、创建页面或重放任务。真实SessionPage／useSessionTabs的held读取先复现新增正常流子节点，修后连同Native根18项342断言通过，UI／Desktop类型及文档检查通过；原跨scope等待和失效拒绝保持。此处修后资格为受控组合，新制品实机仍须核，006两次约7／8ms旧几何记录保留。

008普通构建沿独立HOME／Profile与正常Main运行，关闭testDiagnostics，30次真实gpt-6-luna／Responses／low使累计118。真实单次人工继续已在同一Run闭环：填写AGENT-SEED、Execute once一次、requestHuman交还，原Run保持waiting_execution；人工全选后输入HUMAN-OK-008，原相关继续只回应一次并纳入一次原receipt，随后真实snapshot核字段与点击计数1，再释放自动控制。该Run没有Question，继续后没有重填、重点击或重开。模型在交还后额外做两次空task.events及八次无页面的pages查询，准确原记录均保留；这不是页面业务重放或再次提问。窗口实际1400×839且整体位于当前workArea内；120秒录像覆盖初次交还与控制菜单打开，未覆盖稍后人工输入、继续和菜单关闭，不能据此授予完整视觉过程资格。

该录像实际6887帧、3024×1902，最大真实PTS间隔25ms。按已核内容原点112／76解码整条右栏400×839，全部帧做变化筛查，并直接核进入控制、交还与菜单出现的连续帧和关键原图；页面标题、输入、计数、画布位置保持，菜单出现前后仍为原页，没有重现整页黑空。此处仅授予该已录过程的观察结论；菜单关闭、人工继续与连续resize不在这段录像中，不以同Run后来的功能成功补造画面资格。本机原始证据已缺失。

同一008随后在本地受控慢导航回归中失败。Main准确同页已派发Page.navigate，站点确收hang请求但尚未释放；Service私有CDP RPC在10.003秒先中止，早于原Native请求35秒期限，触发revoke／detach，原Browser Job最终outcome_unknown。统一入口又在controller仍starting时先发snapshot，将原终态缩成browser_control_not_owned；随后新open被原页面绑定安全拒绝。Run仍继续模型并正常说明未完成，后台B切换门槛未达到，也没有释放响应或业务点击。当前按该真实失败修正Service等待链与首次open就绪／原结果传播；原008未知不改写、不重放。其正常退出未确认，Main已先hide保留页，但原unknown监督使Service drain无法确认，120秒夹具精确清理后全部已登记出生身份absent，旧三处unknown不变；不计正常退出或完整整树资格。修后后台、完整屏内菜单／resize和连续人工继续画面仍待新制品。本机原始证据已缺失。

用户随后明确许可009普通构建与010开发各一个新隔离实例，调用次数继续沿此前放宽授权，166次是当时夹具内部守卫。009 Main正常启动，录制器的文件大小就绪判定先失败，未发送任务，零Model／Run／网页业务操作；Main正常退出0，不能计普通构建业务验收。010同一Main沿真实Vite运行，gpt-6-luna／Responses／low累计48次，使本轮实际累计166。前13次出现模型猜资源版本、未定义help和空代码；真实模型输出与SDK别名核对后，只修内置资源指导及REPL分块诊断，并补开发worker构建闭包，不另造帮助Tool或放宽资源版本。此实例原父builder早于闭包修正，后续Service仍用外部源码与已重建dist worker；不宣称新版父builder已在该Main加载。

010第二个任务真实填写AGENT-SEED、Execute once一次且两计数1，实际requestHuman交还；人工输入经全选范围核实为HUMAN-OK-010。唯一继续却使用全局空审核器，生成 `auto_check_unavailable` 待批，原任务直到lifetime结束仍未收到继续。根UI停止任务并拒绝旧待批作为测试清理，不是业务用户拒绝，也不恢复原任务或重做原点击。当前Core修正让Continue／resume沿可信原请求／Job父链保留准确原Run的审核器；其后新只读任务再次实测，已真实启动原审核器，但模型因缺原用途要求人工，正常Run进入等待又触发一次 `context_refresh_required` 重准备。新修正将可信原用途作为数据送审，并只对这条私有路径投影稳定Run stamp；完整human／controller／host-revocation102项684断言、Agent／Service／根类型及受影响Service权限／Loop37项409断言通过，尚未取得最后修后实机资格。

该只读任务的两段自有窗口录像共10359帧，实际3024×1902、最大PTS间隙33.333ms；按完整右栏与左邻参照检查全部变化簇及关键连续帧。进入Agent、交还、人工与停止后原页面内容保持，未见整页黑空、缩放或覆盖聊天；但自然片第3250帧／56.405秒实际菜单被Native页遮住，下一帧／56.42167秒才完整出现，不能计完整体验通过。菜单关闭无黑空，停止撤控制按钮后原页仍在。没有可信容器t0，不把旧UI-GEOMETRY或文件mtime伪作本轮逐毫秒证据。当前按此单帧失败修菜单可见与Native隐藏ACK顺序，修后画面仍待新制品。本机原始证据已缺失。

同一010随后对新后台任务准确绑定原Job／open／execute／Run／grant及当前Native标签，再开始慢导航和窗口缩放。夹具实际打开的是带AXButton子项的控制详情组，却按旧菜单角色检查而提前失败；未切到B，也未释放响应，不能计后台或慢导航通过。原Job `ada4a9ac-920d-49fd-ba24-1501680b28b7` 保留 `job_stop_unconfirmed`／unknown，Run仍继续模型并正常完成说明，网页业务效果为零。原请求seq9后来仅作夹具清理放行一次，409212ms后返回200，不是目标时间窗口内的后台放行；不改写原unknown、不重试导航或点击。010开发重载曾在源修改中间态启动失败后锁存，当前Main无法沿原通道加载最新修正；不为测试绕过generation／重载门禁或将新Main计作原实例。最后源码、真实连续后台／菜单／缩放／继续及准确退出资格仍分别核实，整体方案保持进行中。

010最终沿原fixture请求收尾，普通退出120秒未确认，development返回137；原Main birth已absent，原首次登记12个身份absent，后期Service27030另经准确PID只读OS检查为absent，不补造未保存的微秒birth或历史关闭回执。三处旧unknown目录不变，原Browser Job unknown也不改；这些只读进程观察不能补为整棵历史监督confirmed或正常退出资格。此时本轮009／010两个Main许可均已消耗，没有本任务验收窗口在继续运行；新的011／012只离线准备，未获实例许可不启动。

后台录像的缩放必要区间另有112个连续整窗帧：第1725帧／30.03833秒小窗的Native先到新右侧，Renderer仍旧布局；1726／30.04667秒小窗工具栏已出现而内容暗空；1727／30.080秒大窗恢复。小窗只持续两个采样帧，不是完整连续resize资格。对应Main的page／shield始终visible:true，不能归因主动hide；两次resize后还有IPC present改变几何。源码另实证：旧窗口量测可覆盖刚外推的anchor；新viewport配旧DOM可把差额伪装成580px右边距或581px间隙；测不出layout时仍发raw bounds。后两项是可重建的准入缺口，原日志不含入参，不能冒称已取得那一包的完整payload。

当前Main只让与实际CSS窗口相符、符合全宽Panel拼接／真实间隙的量测建立新anchor；迟到layout和将已有合格anchor退成raw的消息在任何几何、可见性、epoch或图像凭据改变前拒绝。跨尺寸外推只使用上次合格anchor，明确null撤下后保原bare兼容。Renderer将实际SessionPage量测分为合格、布局暂未一致及真正不支持：暂未一致不发positive raw或新增hide，沿原真实布局事件重测；隐藏／collapse／失资格仍撤下。菜单准备也核实际呈现帧位于viewport／祖先／窗口的可见裁剪交集，保合法局部图及1px舍入，旧窗口图不能借稳定但过时的DOM矩形铺入新位置。

Main capture／grant36项383断言、Producer／menu／human／flow／async-root五个独立进程39项918断言、Desktop类型及Biome通过。新Producer红例包括新viewport／旧DOM、伪边距／gap、反向缩放因clip空误发null、越出viewport或裁剪祖先的冻结图。完整根链原先把所有DOM节点设成同一矩形，现按真实两Group／Panel／separator及同一1200×900视口、FakeView、PNG／metrics与DPR2核实，业务断言未放松。结合Core102项684断言与正式权限／通用Loop37项409断言，最新受影响集合214项2394断言通过；这些检查不保证OS首帧原子绘制，修后像素仍待新连续录像。

011普通构建与012开发制品现已顺序离线完成；每份2607个产品源／20个夹具文件及148个实际产物已核零漂移，共同source SHA为 `8e7fe471554d4b3a2ecd058a78e50c5826bb7f6444cbda5271efaecd76290d1a`，worker是独立版本目录内的当前源码产物。实际Service入口目录解析的27个workspace external仍依赖仓库源码根，不计独立安装资格。两条launcher在任何spawn前均以 `pending_instance_authorization` 拒绝；没有新的Main、站点、Vite或模型，accepted授权与STARTED均不存在。历史实际166次保持，后续共享64次／累计230只是内部保护值，不能冒称人类新数字批准。实例许可已向用户具体请求，答复前不启动或放宽每Profile一次启动守卫。

用户随后明确允许011普通构建／012开发两个隔离配置及同配置内必要重启（同时最多两个），已有授权持续有效。011已实际启动，26次gpt-6-luna／Responses／low使累计192；012尚未启动。011的自动审核人工闭环在同一原Run完成：实际交还、人工字段HUMAN-OK-011、一次相关继续及一次结果纳入，下一模型核原字段和两项计数0后释放自动控制；没有Interaction Question或重填／业务点击，准确原Run为25fbd69e-f71d-49cc-9a59-5b98877bd2ef。120秒录像6873帧、最大PTS间隔33.333ms，完整覆盖菜单打开／关闭、人工输入、继续及交还；按原内容坐标观察全条右栏及左邻，未再见菜单先露被Native遮挡、整页黑空或状态文字反复闪现。这只覆盖该已录流程，不代证缩放／后台。

011后台夹具因选到forceMount的隐藏旧面板、又把未裁剪DOM矩形与Main可见矩形比较而在切B及有效放行前失败；原Browser Job c84e9420-f575-41ba-8683-7de48c6eb018的job_stop_unconfirmed／unknown及零业务效果保留。012夹具已改为准确NativePageId→选中标签→aria panel→唯一pane并取实际可见裁剪，8项16断言通过，不改生产选择语义。011缩放片第524帧／9.10833秒仍实际见Native先到新位置而Renderer保旧布局，第525帧才对齐；Main没有hide，这个首帧错位尚未解决。不能以去掉迟到量测或暗空证明OS合成原子性。本机原始证据已缺失。

用户要求先修反复工具失败，当前暂停新增实时测试。011已沿原fixture结束，普通退出未确认、Main absent，精确原身份清理结果及旧三处 unknown 仍保持原结果；不补为正常退出或完整历史监督资格。已确认的执行层缺陷是普通JS异常及已知参数／过期引用／读取失败被误按致命故障销毁解释器并连带关闭浏览器。现在沿[Browser owner](../../../packages/agent/src/tools/browser/README.md#统一执行入口与隔离环境)修正可恢复批次边界，先用真实隔离worker和Runtime／SQLite验证原变量、页面、Job保留及后继零误派发；新修复尚未在真实客户端／模型取得资格。后续继续使用已批准配置及必要重启，不重新消耗或伪造旧STARTED，不覆盖原unknown或重放已派发导航。本机原始证据已缺失。

### 2026-10-29 免审批与跨轮恢复回归

相关的当前回归见[浏览器控制授权](../test/isolated/native-browser-control.test.ts)、[Root 展示恢复](../test/isolated/native-browser-restore-root-dom.test.tsx)。

修后012同配置restart-002实际走desktop:dev／Vite及testDiagnostics:false。2次真实gpt-6-luna／Responses／low使累计226；原Run `5e7d7752-6ea0-4201-819b-63ce9432104f`因启动失败正常final并completed，没有回复失败banner或浏览器审批。原Browser Job `00654147-2689-4343-b952-8f24f819b28c`准确failed，未进行网页业务输入，预设的一次只读故障尚未消费，不能计第二轮快照验收。Main私有通道记录固定后端初始化的`WebMCP.enable`被正确拒绝为`method_denied/not_dispatched`，Service却将可选探测错误扩大成启动失败；当前仅修[Service的准确启动例外](../../service/README.md#native-单页控制租约候选)，不扩大Main方法集或吞业务错误。

该次120秒录像实际6847帧、PTS0..120秒、最大间隙33.333ms；首帧在任务前，约11.108333秒完整最终说明出现，末帧保持。固定窗口下页面保留，当前连续帧复核不授成功语义、跨轮、菜单或resize资格。Main／dev均正常退出0，已观察身份absent，无tail强停；按实际development Profile发现的唯一daemon registration为113、原guardian／root／session均absent。三处旧unknown目录身份不变。原早期失败与新制品通过分别记录。本机原始证据已缺失。

012同配置restart-003的4次真实模型使累计230。首Run `9dc1ab08-2d2b-4779-ae59-a46bf8c50ede`已消费准确AX只读故障，原snapshot failed后Loop正常final，随后原Job／租约确认停止并detach，页面与零业务效果保留；0次审核。第二条新消息创建Run `b3924386-6bed-49d3-b450-0c4957dfbf20`，却只调用pages取得空数组并误报“没有可用的已保留页面”，没有新的open或snapshot。两Run completed和页面还在不能计跨轮成功，原observer的completed_requiresReview只表示观察结束，Root另存blocked结论。

同片原生菜单在11:44:09.898打开、10.039回调关闭，10.790右栏整体收起；当时日志没有关闭原因，不能断言同一个Escape直接泄露。源码确认菜单identity包含fresh／pending会在后台核读变化时主动取消，SessionPage的普通Escape只认识DOM对话框。当前改为只在真实页面／scope失效时取消、选择时核最新准入，Main及Renderer消费实际pending菜单的同次Escape按键序列；失效选择沿原普通issue反馈，不静默吞掉。Controller另只为曾成功Agent绑定并确认释放的共享页提供无id、无authority的lastKnown描述，当前存在仍由新Run的Main实际绑定核实。相关实现及证据归[Browser owner](../../../packages/agent/src/tools/browser/README.md#统一执行入口与隔离环境)和菜单回归；原003失败、完整录像、单页原内容、冷结果及正常exit0／dev0、准确daemon停止／目录删除与旧unknown不变均保留。修后真实同页第二轮、菜单及缩放仍待新制品。

004继续使用原配置、testDiagnostics:false。012的4次真实模型使累计234：首轮准确只读故障进入正常final，页面持续visible；原生popup的AX树没有控制菜单项，私有helper因此安全拒绝且未发送Escape，原observer停止，该部分是夹具限制。另发第二条自然消息后，模型实际收到正确released元数据，却因没有可用绑定句柄而在“不新开页面”约束下仍未open／snapshot。该失败说明仅补guidance不够，当前已采用上文的新Run候选id和Main existing-only硬准入；没有把两次正常final计为恢复通过。011同次启动未发模型任务。两004 Main均正常exit0，dev亦0，已观察身份absent，准确daemon registration／guardian／目录确认结束，旧三处unknown不变；原记录不覆盖。后续菜单夹具只通过准确当前popup的Main owner输入事件验证Escape消费，不声称硬件或AX资格。

005继续原两配置，17次真实模型使累计251。012首Run `69386db6-b8f1-41fd-a698-f9583b2b1ba3` 的准确只读故障进入正常final；第二条新消息的Run `6b2fdb25-80d3-47e1-86ba-b9d518072e48` 经本Run候选首次snapshot创建新Browser Job `543def50-c8f9-427a-b355-d4771d168895`，准确复用Main原WebContents并取得成功新快照，零业务点击。原生菜单由真实触发打开，准确owner的Escape down／up均被消费，popup实际回调结束后原页仍持续可见；此为程序化owner输入证据。011语义任务 `8b63c4d9-33f4-40fb-b339-025a9e09ba06` 实际完成字段、High、hover、确认和一次点击并正常final；但整段120秒录像回放发现原生Cancel／OK确认框在Accepted及final后仍遮住窗口，因此不能计该体验通过，须修复并重验。原observer因弹窗阶段菜单已关闭而停止、未投递Escape的失败记录保留；业务成功不覆盖该观察结果。005另两次准备因前台焦点冲突及839／841窗口预检失败，均未提交模型任务，不计产品操作失败。两Main与development正常exit0，已登记身份absent，旧三处unknown不变。本机原始证据已缺失。

006仅启动011普通构建，35次真实模型使累计286；012只构建未启动。语义Run `8bba913a-6dfc-4c93-a940-1bed3fa6a01f` 完成字段、High、hover、Accepted和单次计数1并释放控制，6881帧实录中原生框在PTS45.158333后不再可辨，直至120.008333末帧无残留；右栏及toolbar稳定。但PTS67.950／67.966667显示“完整回复读取失败。”并伴阅读位置往返，整片正常回复切换不计通过。已按上述正常正文前进误判做deferred先红后绿修复；旧片没有保存当时IPC错误码，不把复现推断写成该次已采集的错误码。

006 manual首Run只填写后由模型提前final，所有Tool成功、计数0；一次后续Model在fetch阶段TypeError、零Tool，两失败保留。明确新消息后只完成剩余一次点击，再以普通人工输入HUMAN-OK-011、下一新Run同页重新绑定／新snapshot核计数1，未重填或重复点击；两个成功Run为`0f9fb933-0292-4a1c-9246-dcd61a5e351c`／`b2d702b6-98e6-462c-8d70-bc663be1608d`，完整过程归本机`006-build-manual-restored`。read-failure两Run `0f265b8c-d221-4d0b-bc8a-7a6616a27559`／`25c6ca30-90a9-4a1b-a2de-bcd203166a05` 取得准确失败后正常说明、新消息同页成功snapshot及菜单owner输入／关闭证明，原观察与录像保留，资格不扩到未录场景。

006后台夹具在普通切换尚未就绪时立即断言目标Session，实际UI_TRACE在14:15:37.642Z为选择过渡空值、原页已hidden且retained／agent；夹具提前退出没有放行原延迟响应，原导航超时并保持unknown，不能计后台通过或重放。当前只修夹具有界等待准确目标选择及原页保留，不以产品改动适配错误检查。006普通退出120秒未确认；Main已absent，登记Service按原birth精确tail结束后absent，其余登记样本absent，7项准确daemon注册／guardian／目录均确认结束，三处旧unknown不变。原RESULT及新导航unknown不洗成正常退出。后续继续已有两配置／必要重启授权，使用新007制品验上述实际缺口及剩余主线。

007仍只启动011，5次真实模型使累计291；012仅构建未启动。后台守卫把WebMCP.enable的400／method_denied／not_dispatched误作lease失效，实际同lease在后续confirm成功，原Run／BrowserJob仍running、页面agent且原hang唯一。夹具未放行，原导航最终unknown；Run `0bec4e2e-ddd9-408c-9120-a12f8f5f4b95` 仍正常completed、无业务点击。真实记录回放已将这一精确已确认初始化探测从失效分类中排除，其他错误／unknown继续拒绝；失败sample在bind前持久化。旧失败与unknown不重放、不改写。

该次Model持久输入另证实外层Tool只收到job_stop_unconfirmed，浏览器已有停止原因在原Job.details.actualResult；技术code_session的cancelled文案也被模型解释成任务取消。当前[Browser说明](../../../packages/agent/src/tools/browser/README.md#统一执行入口与隔离环境)已补精确宿主身份与Runtime wrapper解释、技术停止范围，70项877断言、Agent类型通过，原结果和通知生命周期保持。此后语义场景只进行未提交任务的界面准备；macOS实际报告screenLocked=true，焦点与OS截图未确认，没有新增Model，也不据BrowserWindow逻辑截图追认真实画面。007正常退出未确认，Main及其余登记样本absent、Service精确tail后absent，准确daemon注册／guardian／目录确认结束，三处旧unknown不变。当前无客户端运行；008只沿原两配置／必要重启许可离线准备，待桌面解锁继续剩余真实验收，不新增审批或清洗历史。

008在用户确认解锁后仅启动011普通构建，18次真实模型使累计309；012仍只构建。后台观察中已完成B→A，随后在原延迟响应放行前出现新的B点击及新select，Main与renderer一致回到B；当前不能区分人工输入和夹具输入来源，不能据此改产品选择逻辑或计后台通过。守卫拒绝放行，原导航unknown保留。E场景普通Tab X实际销毁原页后，第二Run收到可读的existing_missing并正常final，零替代请求／业务效果；外部最终断言误把旧main-ipc-reply当实时页面而失败，原文件不改写，补充审查只核main-readonly-state，连续视觉资格仍待核。008正常退出未确认；Main absent、原Service按birth精确tail后absent，两项daemon注册／guardian／root／session均确认结束，旧三处unknown不变。原材料归本机restart-008，页面生命周期与精确跨Run身份的新修复仍须新制品验收。

### 侧栏保活与原生加载宿主（2026-11-01）

当前可重跑[浏览器后台宿主夹具](../test/native-browser-background-runner.fixture.ts)、[浏览器 Pane 回归](../test/isolated/native-browser-pane-dom.test.tsx)。

侧栏开合本来已保留 Page／Chrome WebContents，没有重新 loadURL；此前丢弃的是呈现绑定和准备事实，手动展开还经历中间宽度。2026-11-01阶段让选中既有 browser tab 从 header 展开直接采用最终尺寸；该动画特例之后曾由[历史右栏修正](#固定-renderer-布局收敛2026-11-02)替代，以下保留当时原生加载宿主的资源复用记录。Host 仅保存最后一次成功布局的资源描述（准确 view/token、owner、Page frame/URL、Root frame/metrics、viewport），不保存截图或输入证明。同原文档、同 owner／Root／尺寸且真实输入盾可用时，先呈现受盾保护的 live Page 与 Chrome bar，fresh wire、Root 双帧、Page 完整帧及新的 hosted ACK 后恢复输入；任一事实变化走完整准备。收起只隐藏并退休展示，不 detach／unregister 或释放 Agent lease，非零 viewport 与原文档保持；坐标依据仍按原观察规则失效。

完整准备复用既有 Chrome display capsule：先在现有原生宿主绘制不透明整右栏 header＋普通 Spinner，其准确自身完整帧就绪后才准 Root 私有 nonce。目标 Page 临时放 Root 之上、该宿主之下等待真实文档和自身帧；采用时先裁剪 Root，再恢复稳定 Page＜Root＜Chrome 层序，最后将宿主缩回 bar。准备阶段仅允许精确 wire 的停止加载、关闭／收起、Escape／返回 Root，不能沿 preparing 取得导航、任意输入、Agent lease 或模型观察。preflight／已覆盖但无 fresh Root 都有有限超时及可读失败，失败不循环重新观察；冷／暖临时 Page 均撤，Main 只取消同 signal 的初始准备，旧 callback 不取消继任者。

030 的最小矩形遮挡曾在实际过程泄露三帧 nonce，该候选已替换，原片保留。032 是新宿主的首次冻结集成失败：新观察通知触发旧 Pane cleanup 撤掉已准备宿主，128 次通知、Chrome revision 到266，首 Page 未采用。后继明确 Main reobserve 交接：只在同 node／document／owner／visible 且无 error／blocked 时跳旧 withdrawal，仍清旧证明；真实收起、卸载和换 owner 继续撤。失败原片、hash、零 source drift 与实际执行保留在 该组原始材料；本段不授该失败制品任何通过资格。最终定向及冻结制品结果续于本节，原 resize／Root 展宽灰带、普通构建与跨平台资格不升级，模型账本仍504，无新模型调用。本机原始证据已缺失。

033 已修复该循环并完成首开与原页开合，19个生产输入 hash 无漂移；Page2、timeOrigin1793536567962.9、原输入及scrollY=0保持，隐藏期受控 Page JS 写入后原页恢复，开合期间无导航事件。该受控 JS 不是新 Agent lease；已确认隐藏 lease 的 CDP 派发另由原 PageHost 回归核对。连续原图又准确发现 warm bar 底边半个 Spinner（P99/2.050000、D99/2.066667），故不授 warm 无残留资格；cold P33/0.641667无 nonce，但起始 header 左缘短裁到 P38归位，仍保留。后继仅补私有 loadingBody 显示事实：cold true、warm false，取消准入仍按 preparing／准确 wire 核对，Renderer 的 warm bar 不再创建 loading 正文；不用高度阈值隐藏或复用旧截图。033 原片与读图范围保留在同根 `native-loading-resume-033-final`，最新034只针对这处新缺口验证，不重做天气／缩放。

034 最新冻结开发制品 Main26129 完成 HTTPS 百度首开、侧栏收起、隐藏期受控 Page JS 写入和原页展开。Page仍为 WebContents2、timeOrigin1793536976155.6，输入由`kite sidebar retained`变为隐藏期的`kite retained background`并在展开保留，scrollY仍0；开合期间没有新导航事件。19个生产输入构建／结束／当前 hash均无漂移，两源10秒录像退出0，driver无handler异常，约束内的live Page复用路径实际采用，不借旧截图、Root ACK或输入权；两个180ms私有capture返还hold只暴露交接，不是自然时延或FPS证据。本机原始证据已缺失。

0–4.5秒及末0.4秒连续两源复核：冷loading所核原图无nonce条或恢复文字，原页出现后工具栏底部不再露033半个Spinner（P99/2.041667与D99/2.075000原尺寸确认）。仍保留展开前一个样本的完整普通Spinner（P98/2.025000、D98/2.058333），不能称warm全过程无loading；首开tab／address左缘短裁、收起时D87/1.775000整旧右栏灰列、P的窄Root布局过渡同样保留，未授整体无闪或已知缩放灰带修复。未覆盖录像中间稳定段、普通构建、跨平台与完整物理输入资格不升级，030／032／033失败原片不改写。

最终定向回归：Main230项3904断言、Host109项1299断言、Pane56项570断言、Chrome Renderer15项147断言、私有桥5项82断言、Root18项202断言、SessionPage渲染10项143断言；Bootstrap11项199断言、原Chrome preload1项23断言、Native bridge15项247断言及隐藏已确认lease派发1项14断言也通过。Desktop／UI类型、Biome、文档／影响映射、Core边界及测试归属通过；没有新模型调用、提交或推送。此轮iteration_complete只覆盖已确认的普通loading、资源保活／原页快速恢复和准确取消边界，未扩大既有渲染／发行资格。

### 窗口重开与已加载标签切换回归（2026-11-01）

相关的可重跑入口是[原生浏览器窗口回归](../test/isolated/native-browser.test.ts)、[Root 展示恢复](../test/isolated/native-browser-restore-root-dom.test.tsx)。

用户随后确认 Cmd+W 重开不能显示／刷新、已加载标签切换又闪烁，重新打开相关结论。上一轮新增的cold准入只检查`!readyFor`，但已有shell的新目标在fresh ACK前本来就未ready；`loadingReady`扩整高Chrome并改变层序后，破坏仍在使用的裁剪Root／bar和handoff，其准备又要求full Root而永远不能完成。另`finishDisplay(false)`将普通取消也封为loadingFailure，而Main.hide没有释放尚未转交Main的Host preflight，可能在隐藏时超时并以同binding／metrics永久busy；稳定原页的hide又留下Host cropped shell，出现依赖Renderer是否先withdraw的不同恢复路径。

现Main仅在无准确当前presentationViewport的cold路径使用整页loading，既有shell／目标预备继续fresh绑定与交接；Host冷入口自身也拒绝任何shell／handoff／Root-return或非full Root，不得改已有bar／source。窗口hide／minimize明确释放Host展示与待交接准备，清本次loadingRequest，保准确Page和资源描述；show仍由已验收意图重新绑定，不借旧lease／截图／ACK。只有明确reportFailure的真实preflight失败才能写loadingFailure，正常取消不制造失败锁；真实超时继续一次报告和隔离，不增加重试或刷新循环。

定向先取得Main六个红例与Host三个红例，分别复现误入cold、未取消Host准备及普通取消误封busy；该切口修后Main236项4046断言、Host112项1384断言全绿，真实timeout两项仍通过。旧测试不删，补了独立shell存在但binding未ready的事实，以及session／draft preflight／covered的hide→show→resize和旧callback隔离。原034只验draft首开／开合，不能代替这些生命周期组合。035真实制品因夹具误向隐藏的保留Chrome输入新空B地址，导航根本未派发；该失败和原片保留，不计产品失败或通过。仅修夹具的可见目标核实后，036从已有隔离Session完成HTTPS百度A／example.org B往返、真正关闭B回A、系统CG Cmd+W、准确本实例activate、有限resize及工具栏实际刷新。刷新前原A的WebContents、timeOrigin与输入保持，刷新后是有意创建的新文档且可读；不把正常final或退出0当作功能证据。

036的两路15秒原片各完整导出活动0–6.5秒及稳定尾0.4秒，32张去重联系表和16张原尺寸帧支持上述有限过程：已加载切页和关闭回邻页未再采到额外整栏空白、错误页闪回或工具栏撤下；重开仍有process P161/3.358333全窗灰→P162普通Spinner→P163原页，display D158/3.408333 Spinner→D159原页。D184/3.933333在resize／主动刷新边界采到正文灰底且已有停止加载图标，不能单独归因resize。新空tab仍有短header交接，不授整体无闪、FPS或全部平台资格。完整原始无IPC handler／stale_rendered异常，原始系统sandbox_extension警告另保留。本机原始证据已缺失。

### 标题栏双击与Root逻辑尺寸（2026-11-01）

可重跑的当前窗口边界见[Root 窗口回归](../test/isolated/native-root-window.test.ts)、[窗口操作 IPC](../test/native-window-ipc.test.ts)。

用户实机截图的宽暗空和短条纹按独立因果排查。稳定托管校准原本生成Root nonce，但该异步路径Main不消费它；准确采用回执到达时若DOM尺寸又变，旧的完成函数先拒绝而未清画布。现只有初始同步Root两帧产生nonce；稳定async不生成、不回传绘制证明，Main同时退休旧drawnRequest／drawnPresentation。准确同调用、同id的完成回执只清自身画布，采用仍核当前DOM／owner／revision；错误id、旧scope及旧callback不能清继任或恢复旧坐标。截图仍依据当前真实Page bounds／sizeEpoch，不伪造Root帧。

移除稳定nonce后，037冻结诊断仍复现约298px内部暗空及条纹：所有Host.layout成功、三份原生边界一致；阻塞点是首个Root `Emulation.setDeviceMetricsOverride` ACK约354ms／347ms才返回，旧单在途队列因此让Root逻辑viewport停在动画第一尺寸，Page及物理裁剪已继续移动。条纹未必是当时新画的nonce，不能只清画布就宣称根因解决。038候选在同步JS maximize／unmaximize调用期间提交新尺寸，Root样本边界偏差降至约12px，但真实macOS拖动标题栏双击在Chromium直接performZoom，不经过应用DOM／IPC或JS方法，因此该包装退役、四个原本clean文件无最终diff。037／038原片、准确采样和失败均保留，038不授系统鼠标路径资格；039只准备未执行。

当前单一metrics writer由现有Main `applyNativeResize`明确传入原生来源，实际resize事件可在旧ACK未到时提交最新不同尺寸，覆盖系统标题栏双击及真实边框拖动；Renderer校准等其它来源继续单在途和最后尺寸合并，不靠定时器、isMaximized或will-resize猜动画起点。当前请求按对象、Root frame与metricsEpoch核完成，迟到旧完成／拒绝不回滚或失败继任，真正最新请求失败仍撤展示并恢复Root。A→B→A必须重发A，不能因A曾applied而省略已派发B后的恢复。该命令ACK仅表示逻辑环境完成，不授Page绘制、输入或旧观察；原fresh ACK、Page完整帧和取消门保留。Electron每条命令独立id，Chromium按收到的参数更新后等待Renderer回执，采用该边界而非串行等待首个动画ACK；[固定Electron实现](https://github.com/electron/electron/blob/v44.3.0/shell/browser/api/electron_api_debugger.cc)、[固定Chromium实现](https://github.com/chromium/chromium/blob/152.0.7977.78/content/browser/devtools/protocol/emulation_handler.cc)。系统双击分支见[原生窗口处理](https://github.com/chromium/chromium/blob/152.0.7977.78/components/remote_cocoa/app_shim/native_widget_mac_nswindow.mm#L523)。

当前Main237项4084断言、Host118项1486断言、Pane60项617断言通过；新增Host六项先红后绿，覆盖显式native来源的A/B/C、ABA、重复去重、旧完成／拒绝、新Root及dispose；普通来源串行断言保留。Main原prepared／unprepared resize测试同时区分native与Renderer来源。上述为受控回归，系统CG双击及快速边框拖动的最终冻结制品资格续于本节，不以038应用调用路径代替。模型账本仍504，本轮无新增模型，不暂存、提交或推送。

040冻结最新19份生产源码，运行前后hash零漂移，沿原隔离dev HOME/Profile仅启动一份验收客户端。系统CG输入限定Main71327、PPID71325、精确birth及CGWindow7097，真实header双击false→true→false，DOM click／maximize IPC计数均0，证实已覆盖此前包装遗漏的原生路线。放大／还原各38个真实resize和38个native来源布局，Host.layout均成功，Root逻辑宽在探针内分别推进34／36个值，Root DOM采样边界峰差约14.664／9.484px，不再冻在第一尺寸。每段900ms内各38条metrics全部完成，无同值相邻重复；不同输入路径的037约298px仅作既有失效机制对照，不当作同输入性能基准。

同片追加一次真实系统右边框40步／每步约16.7ms拖动，宽1050→1440（+390）、高度不变，原A/B文档与百度输入均保持，四次终态geometry一致。该拖动的900ms诊断窗口只覆盖到宽1330，后段在完整录像与终态核对，不能将窗口内约1.523px峰差扩大为全拖动测量或FPS；画面复核必须覆盖实际drag结束之后。两路15秒录像均code0，完整launcher退出0，Main71327已absent，用户dev Main65207保留。原始driver有4条Window move completed without beginning及1条sandbox_extension系统警告，未伪作无日志异常；没有browser_chrome_stale_rendered或IPC handler异常。本机原始证据已缺失。

040离线诊断已冻结为同目录`analysis.json/md`：放大首／末metrics回执355／22ms、还原351／18ms，首条ACK仍晚但不再阻塞当前尺寸；拖动28条均完成，末条在900ms边界后约4ms返回，不是丢ACK。每段完整params重复0、失败0；旧ACK不构成迟到旧参数再应用，固定Chromium实现在browser侧先更新参数，再FallThrough等待Renderer回执。各surface在不同回调／合成帧提交的限制仍在，不能用以上逻辑环境测量证明系统同帧。

040连续像素复核已冻结为`review/REVIEW.json`：两路活动0–6.791667秒及稳定尾约0.4秒共772个样本，35张完整PNG去重联系表覆盖544个唯一画面，另读18张列明原尺寸帧；其余选定重复样本仅按同源完整PNG SHA复用，未覆盖中间静止段不补资格。所看系统放大／还原／快速拖边未再复现037宽内部暗空、短条纹或旧宽聊天被裁切，原百度持续可见，未采到错误Example正文、Tools闪回、正文Spinner或双bar。仍明确失败：放大D36/0.683333灰缝26–28物理px；还原的窗口内右外灰带至少从D130/2.391667到D143/2.633333存在241.667ms，D138/2.533333所测224px不是全局峰值，D144/2.650000收敛且D145稳定。不得用这轮功能与边界改善升级整体无灰／无闪、非零阅读位置、FPS、普通构建或跨平台资格。

本轮按`document-before-commit`完成限定的`iteration_complete`：415项Main／Host／Pane回归、Desktop类型、六文件Biome、Core边界、测试归属、文档结构／影响和diff空白检查通过；退役包装后的Root7项／Layout3项原测试保持。手册中原页保留、重开／切页及加载动画预期已核对，本轮未改变承诺，无新增展示文案或工具协议。当前25个已有任务dirty文件保留，暂存区为空、HEAD仍`824966026`，未提交／推送。该ready仅覆盖窗口恢复／既有切页回归和Root逻辑尺寸冻结切口；上列实录残余灰带继续按用户既定边界保留，不进入引擎补丁。用户现有dev的Main不会由Renderer HMR替换，需要完整重启才含本轮Main修复。

### 右栏接管后的主题背景（2026-11-01）

当前可用[右栏和主题布局浏览器回归](../test/isolated/sidebar-actions-browser.test.ts)。该回归覆盖受控组件布局。

用户新增输入网址、网页呈现后整右栏变色。Root的`.right-sidebar`明确使用`--page-background`，但独立Chrome的html/body/root和`.kite-client`保持透明，稳定`.session-tabs`没有绘制自己的底色；准备阶段另铺`--background`，因此准备／稳定接管出现不同表面。主题值原已通过snapshot同步，该缺口是实际承载层漏背景，网页CSS不参与独立Chrome文档。现在只为该宿主的`.session-tabs`补与Root一致的`--page-background`；外层透明、物理几何／层序、准备与Page确认、输入和权限均保持，不借添加`.right-sidebar`类引入额外边框或材质inset。网页正文仍由站点自身配色，标签／地址栏跟随应用主题。

本切口只改变CSS背景，手册中主题与网页保留承诺已核对，Agent／Main／工具协议和生命周期未改；原415项状态回归及类型结果按未变源码复用，不重做导航／resize矩阵，也不升级040的整体视觉资格。私有041以原生产Vite／Tailwind样式、独立最小DOM文档核深浅主题×修前修后，共4组／12个表面。修前Root／准备为主题实色，稳定宿主computed透明，PNG透出夹具灰色背衬；该灰色不是Electron默认canvas色。修后Root／准备／稳定三者的computed与真实PNG均一致：浅色RGB250／暗色RGB25且alpha255，前后几何逐字段相同、pageErrors为空，两份源hash不变。4张PNG已检查；此证据只授CSS与shell配色，不代替真实Electron导航交接、resize或全程无闪。CSS Biome、diff空白及文档结构／影响检查通过，本小修复的限定iteration_complete为ready，未暂存／提交／推送。本机原始证据已缺失。

### 分隔线显隐后的迟到菜单（2026-11-01）

当前可重跑[浏览器 Pane 与菜单状态回归](../test/isolated/native-browser-pane-dom.test.tsx)、[桌面会话布局浏览器夹具](../test/session-shell-browser-runner.fixture.ts)。

用户在聊天／浏览器分隔线反复收起展开后报`kite:native:browser-menu` handler异常。准确用户制品该组原始材料是Main菜单`!current()`拒绝分支，页面对象存在；不能由截图推定某一个准入条件或实际DOM事件来源。源码另证确定的放大链：过期菜单请求抛异常，Popup将其写成menuIssue，Pane又将该局部提示并入网页error，Host因此判整页失格并撤展示。Control的issue同样仅来自菜单局部反馈，不等于页面／权限故障。本机原始证据已缺失。

Main现在将已解析但页面／展示owner已失效的菜单请求按原`null`取消语义退休；来源校验、畸形输入和真实Native异常仍拒绝，不捕获或改写业务错误。Popup在layout提交阶段取消hide／host／owner变化下的旧请求，晚拒绝另核当前visible；取消不重试、不重放。页面选项的局部失败通过有界`toolbar.optionsIssue`传递，仍在原选项按钮和详情中可读，不能成为`toolbar.error`；Control菜单局部issue也不撤原页。真正网页错误、notes／overlay、scope、Page帧和权限限制继续沿原门禁。该字段仅属私有纯展示数据，没有工具／协议版本变更。

受控定向Main242项4153断言、Host120项1522断言、Pane61项629断言、Popup17项85断言、Chrome Renderer16项156断言、bridge6项88断言全绿。Popup隐藏／host／owner三项有准确layout提交前后红绿，Main／Host新例首次执行时补丁已在，不冒充红绿；旧制品异常是其修前事实。当前测试核迟到取消、零popup／业务派发及后继显式菜单、严格sender／frame／参数与真实Native失败、局部可读提示保页及真实网页错误仍撤，真实内部分隔线过程资格续于本节，不以受控回归称像素无异常。

042冻结开发制品用原隔离HOME/Profile完成一次有界场景：真实CG拖内部分隔线收起两轮，再由既有标题栏按钮恢复（收起后分隔线已禁用，不冒称拖回）；Native隐藏分别早于可信pointerup995／999ms，期间未复活。自然menu invoke／show-options均0，原始非预期菜单事件来源尚未复现。另明确标记的一次受控迟到请求在收起后执行原Main，准确返回null且未创建popup；其后显式菜单真实打开、关闭回调和null结果正常，零handler错误。原百度WebContents／timeOrigin／输入及scrollY0、Root文档保持，业务导航仅初次URL，无重放或新模型。21份生产源零漂移，6175ms场景、两路12秒录制code0、launcher退出0、normal-terminate/drop0；隔离Main2743已absent，启动前用户旧Main87395已自行退出，未操作其Profile或进程。原始driver仅正常ready，无同截图handler异常或窗口warning；不能据此撤销原用户日志或猜其唯一准入失败条件。

离线复核覆盖两路活动0–约6.8秒及尾0.4秒，共672个选定样本，经34张去重联系表和16张原尺寸帧核实，重复只按同源完整PNG字节复用。未见菜单错误文案扩大撤页，最后显式菜单可见并淡出；真实关闭callback不是像素全撤证明（D282/6.038333、D284/6.096667仍有淡出影，D290/6.238333已无）。原片字节／SHA保持。既有过渡仍明确保留：D38/0.721667收起灰列，D39全宽Root；P125/2.638333灰列后P126全宽；D89/1.813333展开暗正文到D90/1.855000原页，D178/3.746667短Spinner到D179/3.763333原输入。该菜单修复不授整体无灰／无闪或FPS资格，也不以两轮自然未触发冒称原触发来源已查明。本机原始证据已缺失。

本切口按`document-before-commit`完成限定`iteration_complete`：462项相关回归／6633断言、Desktop类型、实际变更TS/TSX的Biome、Core边界、测试归属及文档结构／影响检查通过。手册与跨包边界同步正常取消、菜单局部反馈保页及真实故障保留；原权限／Tool／Agent Loop未改，不重跑等价天气任务。当前改动未暂存、提交或推送；Main修复须完整重启开发进程生效，Renderer HMR不会替换旧Main handler。

浏览器私有授权以请求标识固定有效期：Main 最多保留128项，到期且终态才回收，创建中的申请不回收；窗口内仍满时明确背压。旧请求在保留期内保留准确回执与意图冲突检查，同进程时钟回拨不会刷新期限。Main 重启后不宣称对系统时钟回拨及伪造新申请提供额外跨进程防护。

会话消息正文与工具消息文字使用14px，由 Native 的 `--conversation-text-size` 控制；导航和输入区选择器保持各自字号。输入框底栏将权限入口放在左侧，模型与上下文圆环放在右侧同一行；权限入口不显示展开箭头，缓存命中率合入圆环的悬停提示，累计统计、未知状态和原权限确认保持。

普通 Native 权限菜单仅保留三种审批模式，移除“当前会话授权”入口、专用弹窗及其本地开关状态；Service 授权接口与隔离诊断工具内的目录／清除保留。模型、附件与权限菜单已核对，其他可见入口均有实际操作；不增加普通客户端诊断入口。

2026-11-09，Windows x64／Bun1.4.4／Chrome156，输入栏调整沿原隔离 Native 浏览器夹具完成深浅主题、500–1440px的28组布局／指标读取回归，另以2组实际菜单打开、Escape关闭、上下文悬停及连续移开核对最终普通界面。已观察读取、目标模型准备、缓存返回、提示与菜单的相关过程及最终画面；模型与圆环同行，权限无展开箭头，菜单仅三种模式，空输入显示“输入新的想法”。计算样式核正文／状态文字14px、文字区左右12px及上方8px。首次单步跳跃鼠标的提示关闭超时经独立连续移动核实为夹具轨迹问题，最终连续轨迹通过。缓存、上下文、业务权限／交互、输入编辑和读取归属六组整文件共50项通过；UI／Desktop类型、定向Biome和文档检查通过。本次仅为共享组件与实际Native渲染器的隔离浏览器验证，未复验完整安装版Electron或真实模型，不改变Service授权／执行协议。本机原始证据已缺失。

2026-11-09 后续输入栏核对：模型弹层改为top-center，删除Native宿主模型后的空名称节点，模型至上下文图标实测8px。原隔离浏览器在深浅主题×500／1440px共4组观察打开、开启动画完成、关闭、权限菜单与上下文悬停，居中／视口避让、原输入与提示关闭通过，截图对应“问候”会话的原模型已成功返回，缓存256／8954；冻结模型容量也已存在，未知并非创建会话失败。Core预测此前过早要求目录中所有工具的formatter；现仅对实际进入历史的工具结果核其原定义版本。独立真实SQLite回归有修前准确`context_estimate_unavailable`与修后热／冷预测通过，已使用工具缺定义或版本变化仍拒绝。只读打开用户原开发Store、禁止任何模型调用的Runtime复核得到9027／262144（原输入8954＋新增估算73）tokens，未修改会话；52项相关Core／UI／Desktop回归、三workspace类型、边界与测试归属检查通过；该Service逻辑需完整重启开发客户端及其服务生效，未宣称已运行的旧进程已接管，也未扩展安装版或Provider资格。本机原始证据已缺失。

同日上下文提示再按用户要求整理为260px、border-box的左对齐双分区卡片：上下文标题／约数百分比、细占用条和已用／总量；缓存标题／命中率及完整命中／输入tokens，数字用千分位分组。两块有细分隔线，真正未知时不画占用条。最终深浅主题×500／1440px四组覆盖已知／未知上下文、模型打开与动画结束、菜单关闭、提示打开和视口内连续移开，均通过并检查对应画面；该轮窄窗口脚本原600px移出500px视口导致提示关闭超时，现明确在当前视口内连续移动复验，未改写组件关闭逻辑。新增表现沿原累计与独立上下文口径；缓存／上下文9项补验通过，连同上段未变代码的52项去重为58项相关回归。UI／Desktop类型与定向Biome、diff空白通过，文档同步按本轮实际变化核对；未重跑无关安装／模型任务。本机原始证据已缺失。

上下文总容量展示按1024换算为大写K／M，262144显示为256K，1048576显示为1M；数值计算与完整无障碍token描述不变。当前Composer源码的隔离浏览器使用原未变生产CSS实际核到“已用9k／总量256K tokens”，上下文3项回归、UI类型与Biome通过。本次仅容量格式，不改变模型配置、统计口径或服务读取。本机原始证据已缺失。

缓存提示的命中／输入数量同样复用按1024换算的大写K／M格式，小于1024保留原数量；该会话显示为“命中256／输入8.7K tokens”。累计统计、命中率及完整无障碍描述不变。缓存6项回归、UI类型及Biome通过，沿原隔离Composer浏览器核实两块格式（同目录256K.png已更新为当前画面）。

用户后续截图指出上下文已用仍为旧1000进制小写k，与缓存1024进制K混用。现统一复用`formatTokenQuantity`，上下文正文标“估算”、缓存正文标“累计命中”；该原会话显示“估算8.8K／总量256K”和“累计命中256／输入8.7K”。9027是原实际输入8954加新增估算73，缓存分母则是累计已报告实际输入，两者本就不保证相等，不通过显示格式改写统计。当前源码隔离浏览器已核实上述两行并检查同目录更新后的256K.png，相关上下文3项、UI类型及Biome通过。
