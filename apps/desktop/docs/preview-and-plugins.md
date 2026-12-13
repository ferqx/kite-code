# 办公预览、网页搜索与插件

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L4585-L4822)

## 办公预览界面与回归

### 预览工具栏与修改请求

文件预览工具栏使用公共 shadcn Button、Select，Excel 的只读公式栏复用公共 Textarea。办公文件从预览内容、缩略图或工作表等现有入口发起选区修改，工具栏提供当前格式可用的缩放、另存为及 PPT 放映。Excel 的共用操作栏不随选区变化移动；宿主仅在已有可定位单元格时，在表格上方显示贯穿面板的紧凑名称／只读值与公式栏。拖选的实时范围只绘制在网格内，宿主保持上一已完成选区，直到指针释放或取消，避免公式栏出现时移动拖选目标。长文本按需展开；公式栏及展开区保持在原生内容视口外，沿用准确选区、定位、复制及只读权限。不增加编辑或分享能力。`office-toolbar-layout.fixture.ts` 用实际 Electron 验证三格式五种宽度及键盘入口，但不等同真实模型/完整客户端测试。

办公预览请求的本地 accepted 回执与轮询可能并发结束同一输入窗；仅当原预览仍有效、准确原请求已成功退役且没有后继请求时，Main 将该回执视为幂等完成。关闭或释放失败、替换预览/请求及 failed/unknown 均不转为成功；回执恢复不再次发送用户请求或调用模型。该边界由确定性并发回归验证，不作为历史真实运行回执错误已归因的证据。

PPT 预览使用原幻灯片内容，工具栏下方直接显示预览视口。演讲者备注保留在原文件中。

2026-11-24，Windows x64／Electron 44.3.0 的实际窗口核对了加载、失败重试、缩放浮层重叠点命中、按 Esc 收起后的焦点、选择 125% 与恢复适应，开合期间正文视口尺寸保持稳定。Excel 跨帧拖选在释放前保留已有提交范围，拖选期间按 Esc 清除选区。Word 脚注样本仍按原文偏移选择，PDF 翻页后按第 2 页打开修改输入。模拟子帧消失后，旧输入被关闭，右侧面板可重试并重新显示文件。PPT 安全回归从隐藏状态恢复渲染，验证页面脚本受限、替换后旧帧资源撤销，以及晚到的旧文件准入无法覆盖新预览。 [实窗交互](../test/isolated/office-readonly-host.test.ts) · [实窗隔离](../test/isolated/office-preview-security.test.ts)

同日用 Windows x64 源码制品、真实 paired Service 和现有 OpenAI Responses 连接执行 `gpt-6-luna`／`medium`。通过真实模型交付四份合成原件，按摘要核对每份交付。Word 新版仅替换所选日期，Excel 新版仅改 `预算!B2`，PPT 新版仅改所选形状文字，PDF 新版仅在第 2 页加标记。持久请求均保留准确原件及选区。首轮复制和首次 PPT 修改遇到模型生成的 PowerShell 语法错误，改用短命令后交付。PDF 首轮生成新版后验收端超时关闭，下一轮交付同一已校验副本，成品与该副本的摘要一致。夹具曾因历史尚未挂载而误发一次复制和一次 Word 请求，重复轮次与前述失败均保存在隔离记录中。

实窗暴露一次已接纳修改请求后原预览正文空白。IPC 观察定位到同一会话用原 activation ID 重读时触发了预览清理。修正后，PPT 和 PDF 从可信输入接纳到新版交付期间，同一 iframe 持续可见，普通聊天草稿仍在。修复版冷启动重开四份新版并切到 PDF 第 2 页，模型执行记录没有增加。独立窗口回归核对同一会话重读保留原帧，真正切换会话后旧帧资源撤销。 [Main IPC](../electron/native-ipc.ts) · [窗口回归](../test/isolated/office-preview-security.test.ts)

Windows 隔离 Electron 窗口使用一份带备注的五页 PPT，观察加载、失败后重试、缩略图翻页、进入与退出放映、关闭及重开。宿主逐帧记录和预览画面均未出现备注区，切页与放映时视口顶部位置一致，原文件 SHA-256 一致。

Word/PPT 左侧预览导航保持界面尺寸，不随文档 100%/150%/200% 缩放。预览窗口窄于 600px 时收成居中短横线导航；悬停或键盘聚焦展开缩略图浮层，离开且失焦后收起，展开不重新挤压正文。宽窗口保留完整列表，放映隐藏导航。独立零模型几何夹具 `test/office-page-rail-layout.fixture.ts` 验证倍率、正文缩放、固定留白及 hover/focus；不计入真实模型成功率。

Word 页导航与修改范围校验分离：原页身份、分页代际、顺序和按钮连接仍有效时，缩放后可定位页面；范围修改继续严格校验原布局几何，不能把已失效的页范围交给 Agent。重分页、替换页面或按钮不沿用旧导航身份。

办公预览收敛重复说明行：Word/PPT/Excel 不再常驻“预览说明”区域，真实兼容性限制保留在可信工具栏悬停提示与无障碍描述中。错误、加载、未知结果和重试仍明确显示；PDF 独立分页导航不受此清理影响。

产物区只承担交付与整理状态：未进入整理且无已发布输出的 producer_failed 不重复展示步骤级错误，原工具轨迹及会话终态失败保留。此职责分离不判断步骤已恢复，不因同轮或其他轮成功文件隐藏未知结果、真实整理失败或过期提示。

浏览器与文件预览共用 `native-content-observer` 的宿主布局观察/清理和 `native-content-layout` 的 CSS→原生坐标投影、向内裁剪与窗口/root resize、zoom、隐藏/恢复监听。零尺寸只隐藏预览及请求输入窗，不结束 pending 请求；会话分栏暂时不足时，宿主保留原选中文件实例与未发送的请求。撤回原生视图后，仅当仍为同一活动预览且当前键窗口没有 WebContents 响应者时才把键盘还给宿主，不在恢复尺寸时抢焦点。关闭后迟到事件不能复活视图。侧栏约束测量和 resize 预测现复用同一纯几何模块，文件两入口通过独立带 revision 的呈现通道提交；具体同步移动、恢复与帧准入见下文“原生内容布局复用”。浏览器导航与控制租约、预览独立 session、manifest 资源和权限拒绝策略不变。

PDF 文件预览沿受校验的逐页接口按需读取，在沙箱 `kite-office-preview` iframe 中绘制原页图和文字层。Word、PPT、PDF 共用受信页栏布局：宽屏常显、窄屏细线 hover/focus 浮层，正文缩放不改变页栏尺寸。PDF 使用独立选区描述与可信备注输入，不伪装 Office 原生文字路径或直接编辑 PDF；具体提交与验证边界见下文“PDF 标注候选”。页请求串行、可取消，最多500页，PNG与文字层共同受单页8MiB、当前预览累计256MiB预算约束，失败保留页内错误而不伪造空白成功。

PDF 缩略图按钮按页栏可用宽度排版，页栏只在纵向溢出时滚动。Windows 实窗的 12 页样本核对宽栏常显、窄栏收起、悬停展开及聚焦，覆盖两种栏宽下的纵向滚动和翻页。实测在 600 和 599 CSS 像素之间切换时保留当前页，窄栏开合时正文位置保持稳定。 [窗口回归](../test/isolated/office-readonly-host.test.ts)

Word、Excel、PPT、PDF、图片和静态文件预览在初始 HTML 中装入共享滚动条样式。正文、缩略图栏与工作表标签使用与桌面一致的 8px 透明轨道和主题滑块，系统强制配色沿用 Chromium 原生绘制。PDF 的导航和请求控件以及 Excel 的工作表标签使用预览界面主题色。Windows 实窗以同一已打开子帧检查浅→深→浅切换，覆盖 Word 和 PPT 的正文与缩略图栏、Excel 的工作表纵向和标签横向滚动，以及放大后的 PDF 两个滚动方向和缩略图栏。原页、幻灯片和单元格配色及滚动位置通过对照。 [共享样式](../electron/isolated-preview-chrome.ts) · [窗口回归](../test/isolated/office-readonly-host.test.ts) · [PPT 窗口回归](../test/isolated/office-preview-security.test.ts)

消息中的本机文件链接沿[原消息路径入口](conversation.md#原消息文件路径与常规摘要)核对原会话、实际文件及保护根。本机文件通过只读 handle 在右侧按实际内容预览，不注册为输出产物。带行号的链接在已选编辑器中定位。回复路径、上传附件和交付文件的 Word、Excel、PPT、PDF 使用相同隔离预览和修改输入。Main 在发送前从同一 handle 核对原文件权限、SHA-256 和冻结选区。回复路径提交原路径引用，交付文件使用原产物快照。上传附件读取已核对的原件字节，用该请求的独立输入标识准备工作副本，沿用现有输入文件准入和提交记录。Excel 公式栏复用同一份已验证的显示选区。handle 绑定当前会话与代际及文件身份，每次读取、PDF 分页前后重新校验授权与源文件，关闭标签或切会话释放；当前显示另有周期权限复核。原文件替换、内容变更或权限撤销时失效，不静默转读新文件。本机路径准入读取有限文件头，正文复制时按检测类型限制体积，隔离预览从快照核对实际格式。PDF 使用安全快照和现有 PNG 渲染器，不启用浏览器 PDF 插件。

Windows Electron 实窗分别从回复路径和上传附件打开 Excel，回复路径文件使用 .bin 后缀。两个入口均实际拖选后核对公式栏和原选区，在关闭后重新打开修改输入，发送后等待回执并保留原选区。回复路径场景核对取消无提交、连续按 Enter 只提交一次及原文件变化后预览失效。上传场景核对新输入来自相同摘要和字节的原附件。实窗使用正式预览和 Main IPC，提交回执由夹具控制。新命令准备工作副本和原提交身份另由 Caller 与 Service 的输入流程回归核对。 [实窗回归](../test/isolated/office-readonly-host.test.ts) · [提交回归](../test/native-caller.test.ts)

本地 PDF 读取授权仍由 Main 持有，只把已校验的有限快照字节交给经过连接身份核验的回环 Service（拒绝远程 endpoint 与 HTTP 重定向）。配套 Service 通过同一 Electron Node 运行其隔离 PDF Worker，按原边界读取快照与缓存。Service 不接受源路径、不登记输出或 Artifact。返回页面前再次核原句柄授权及文件身份。Word 只读导航监听渲染器分页状态与代次，不依赖编辑交互轮询后才显示缩略图。 [实际开发版本的 PDF Worker 回归](../../../tests/e2e/electron-node-runtime.test.ts)

PDF 请求输入打开时保留原页和归一化选区坐标。窗口尺寸改变后，根据同一选区重新计算输入框位置。原页来源失效仍结束请求。本地 PDF 页或区域请求明确发送时，[Main 预览](../electron/output-preview.ts)从原摘要对应的逐页缓存取得 PNG。区域按物理页坐标向内裁剪，仅将所选画面注册为原命令的图片输入。[提交路径](../electron/native-ipc.ts)按原预览、句柄和冻结请求核验，完整 PDF 只用于回环预览。文字选区沿用明确摘录。原命令的回执未知时仅查回原身份，独立主草稿和附件不参与提交。

选中会话的 run.started／run.finished 事件递增文件列表观察 revision，以同步运行中与终态产物投影。文件列表刷新时按已加载窗口重读同一存储 revision 的连续页，再原子替换，不将旧尾页拼回而复活已替代产物；分页期间 revision 改变时重新读取，途中失败保留旧快照。每轮产物查询失败不插入提示，空列表不挂载占位；主动整理操作的实际失败仍在原位置反馈。「输出」列表读取失败时保留仍可核实的文件，并在后台重读。renderer 不按名称、时间合并，服务保留的并发或不同路径产物均照实展示；点击始终绑定该卡准确 fileId，已有打开的历史快照不暗中换成新文件。

右侧文件预览不重复展示标签内的文件名。交付、本机原路径、上传附件共用「打开」动作菜单。打开按钮复用共享胶囊控件，与相邻文件操作同高。菜单借用可信原生浮层，在隔离预览之上使用共享 DropdownMenu，正文区域保持原位。Main 对精确 Output target 或原上传／本机 handle 再准入，按已核验的扩展名查询系统关联，将应用 ID、名称和有限尺寸的 PNG 一次交给菜单浮层。macOS 由 Launch Services 查询带同一扩展名的临时空文件，Windows 由 Shell 枚举关联并筛选可核验的本机桌面程序。查询不读取文件正文或创建下载副本，切换文件时丢弃旧菜单结果。菜单每行使用固定宽度的图标位。系统默认应用与常规设置共用图标，分隔线将打开方式与终端、打开所在文件夹和另存等文件操作分组。Main 预取终端和文件管理器的系统图标，图标不可用时展示对应的通用图标。 [系统关联](../electron/desktop-application-discovery.ts) · [图标读取](../electron/preview-application-icons.ts)

交付和上传的外部打开及定位只交付原版本的下载目录副本。本机路径操作使用原授权文件，正文大小预算在渲染读取边界执行，「另存为」流式写入宿主选定的不同文件。GitHub 操作从本机跟踪提交核对文件与远程地址后生成固定的 HTTPS 链接，无 Git 网络请求。系统默认应用沿用现有文件类型白名单。 [桌面动作实现](../electron/file-preview-actions.ts) · [图标读取](../electron/preview-application-icons.ts) · [工具栏实现](../src/native-preview-file-actions.tsx) · [桌面产品手册](../../../docs/handbook/clients/desktop/README.md#办公文件基础操作) · [窗口回归](../test/isolated/office-readonly-host.test.ts) · [取舍](../../../.agents/notes/implemented/feature/2026-11-30-file-preview-open-actions.md)

2026-11-30 Windows x64／Electron 44.3 隔离窗口用真实键鼠输入核对 Office iframe 上的菜单、Esc 归焦和正文几何，以及二进制错误页的鼠标定位、忙碌时抑制重复、失败反馈与 320px 窄窗重试。系统交接在窗口测试中使用受控回执。Main 回归核对原路径变化时拒绝交接、原产物字节校验、大本机文件另存以及同源文件保护。 全量 Office 窗口用例的主题切换在本机返回 `iframe_theme_not_applied`，以修改前的 HEAD 源码重新构建隔离夹具也复现了该失败。Windows 拒绝创建符号链接（`EPERM`），相关既有用例未完成。 本轮按钮与图标调整另在 Windows 实窗核对胶囊圆角、按钮等高、原生终端 PNG 解码、图标缺失时的对齐及 320px 下的鼠标选择和 Esc 归焦。本机 API 探测读取到 VS Code、Antigravity、终端和 WSL 的图标。

普通交付文件与 Office／PDF 使用同一宿主工具栏：沿现有主题 token 分组显示缩放和文件操作，另存为独立显示圆形按钮。原路径遵守现有权限。工具栏位于正文视口外。办公文件的 shadcn 缩放选项在宿主 DOM 中浮于 iframe 上方，开合保持正文尺寸与阅读位置。原生图片视图的缩放菜单继续经可信透明浮层显示。宿主按当前预览身份提交缩放，办公修改输入使用独立可信视图，几何由原观察器测量。交付图片的宿主工具栏合并显示缩放与文件操作。图片隔离视图仍依据同一套适宽、原始比例、缩放范围及高清区域请求渲染；宿主只通过现有预览控制通道传入已验证的图片缩放动作，不把另存和继续修改权限下放给图片文档。独立冷构建Electron组件布局回归覆盖DOCX/XLSX/PPTX/PDF各240、280、320、480、640像素，核边界、内容无覆盖、缩放不改变按钮几何、键盘保存及PPT放映；此合成组件证据不代替全客户端正文预览。 macOS arm64／Electron 44.3 的独立桌面窗口另以浅深色、实际 240／300／550px 和交付／只读夹具检查当时的控件、文档视口和平台下拉触发；此轮不验证生产服务权限变更、真实模型或 Windows 发布资格。

Main 复核所选应用仍属于当前扩展名的关联结果及同一应用安装，检查文件授权后再启动。安装包和脚本不通过动态关联启动。2026-12-10，macOS 真机查询核对了 PDF、Word、Excel 和 PNG 的不同候选及图标。隔离 Electron 实窗使用受控应用交接，从 Excel 切到 Word，核对不同菜单、键盘操作、Esc 归焦、正文位置和精确目标的打开请求。Windows 系统关联路径尚缺实机证据。 [动作白名单](../src/file-preview-actions.ts) · [IPC 回归](../test/local-preview-ipc.test.ts) · [窗口回归](../test/isolated/office-readonly-host.test.ts)

文件「打开」和缩放面板的主题、圆角与选项高度来自共享 UI。可信浮层与设置使用同一份样式，文件菜单单独指定宽度和应用图标位。设置的「管理模型」也复用面板外观，列表继续在搜索框下独立滚动。 [共享 UI](../../../packages/ui/README.md#选择器浮层) · [窗口回归](../test/isolated/office-readonly-host.test.ts)

Excel 的选区按钮优先放在选区右侧或下方，靠近窗口边缘时也可以放在上方或左侧。选区已确认后，如果公式栏出现使表格变矮，表格只补偿选区被遮去的高度；滚出视口的旧选区不会因窗口变化被重新定位。Windows Electron 隔离窗口在 320 px 预览栏滚到右下角，用实际指针选中 H48，再点击「请求修改」打开对应输入。按 Esc 关闭后选区和按钮均可继续使用。 [Excel 预览](../electron/xlsx-preview.tsx) · [窗口回归](../test/isolated/office-readonly-host.test.ts)

### PDF 标注候选

同一受信 PDF frame 的当前页文字层只安装一次。后续观察只读取页码和安装状态，翻页、替换 frame 或重新打开时按该页重新安装，选区仍按原文件与页码核实。[PDF 预览回归](../test/pdf-preview.test.ts)

现有 Office／PDF 选区上下文仍随完整用户正文显示，尚无可信的独立展示元数据；不能靠文本模式猜测并隐藏，简洁展示需另行设计。

PDF.js 固定资产提供与 PNG 同视口的有界文字几何。Desktop 用透明文字层与真实浏览器选区，缺少文字或超出预算时明确降为页／区域定位，不伪造 OCR。PDF 选区包含独立 kind、1 基页码、旋转后归一化矩形及原文字 item/offset；Main 复核当前页与源文字，再复用可信输入与单次提交／unknown 处理。产物 target 与本地只读 handle 始终区分，标注不写入原文件或扩大访问权限。

文字层不可用不影响可读页图，预览文字元数据另受每次预览16MiB上限约束。固定 Electron 布局回归已覆盖拉丁、中文、90度中文、两栏及无文字区域选择；RTL／竖排尚未取得视觉资格。

2026-11-14，独立客户端与正式 Service 的回环 mock 验收已完成两条入口：本地中文文字选区与真正 image-only 扫描 PDF 区域经 Enter 提交后各自 completed；源文件变更使预览和输入自动关闭，未新增 run，100%→200% 缩放及切页清除旧选区。另经正式 Shell 与 collector 生成的产物 PDF，文字和区域请求分别经 Enter 提交并 completed，fileId、源 SHA-256 与附件摘要一致。最新冷构建确认扫描页 empty 文案及空占位行已移除，区域请求仍可打开并取消而不产生新 run。证据为本阶段 `pdf-local-mock-v29/safe-summary.json` 与后续 `pdf-output-mock-final/safe-summary.json`；后者补齐前者当时未完成的产物入口和新提示版本。外部模型请求为0，这证明提交链与上述交互，不证明 PDF 编辑正确率或真实模型成功率；unknown 结果与切会话尚未在这次 GUI 中实测，完整结构化上下文的消息展示限制继续保留。

本地 PDF 提交在 journal 准备读取结束、持久化之前再次核对 Main 持有的源权限与摘要；校验失败不产生 journal 行或派发，冷重开不会重放该拒绝请求。已有 unknown 行仍保留且不自动重试。PDF 图片加载与文字层抵达共用状态计算，两种顺序都对 empty 隐藏无文字占位文案及空占位行，保留页／区域操作；unavailable 仍显示简短限制提示，图片读取失败独立显示。

### 原生内容布局复用

浏览器与产物／本地文件预览共用 `native-content-geometry` 的约束校验及投影、`native-content-measurement` 的祖先裁剪／可见性／面板测量和既有 observer。浏览器兼容导出保持；文件两入口使用同一 `native-preview-presentation`，ready 后初次与拖动／侧栏动画同步呈现，稳定测量单个异步请求在途并合并末值，隐藏以递增 revision 撤回，恢复通知重新测量。位置 RAF 暂保留并去重，未以模块抽取冒充动画实机资格。几何通道不携文件路径或内容，也不共享浏览器 session／grant；文件授权、源摘要、generation 与 previewId 仍由各自 owner 复核。正文缩放与宿主窗口几何分离。

Main 的共享原生帧辅助层仅负责帧订阅、匹配与 abort 生命周期；各 owner 继续决定初帧何时可显示、保留画面何时退休及当前身份是否有效，不通过共用辅助层转移浏览器控制权或文件访问权。

Preview 初次呈现须有当前身份的几何准入与有效原生帧；恢复时先等待唤醒重测和有效帧，再显示。真实帧异常 `preview_paint_failed` 由 Main 标为当前预览终态，Renderer 仅提示一次“预览绘制失败，请关闭后重新打开。”，停止该呈现器后续正向尝试，不自动重开文件；正常取消、旧身份及过期几何不冒充绘制失败，清理仍撤回并释放监听。Root 遮挡、Windows 临时帧节流以及旧画面退休由 Main owner 保留，不由共享几何或帧辅助函数授予权限。本阶段独立冷构建的真实 Electron Main／Renderer／Service 已验证 PDF 与浏览器的窗口 resize、面板及导航拖动、侧栏动画、宿主缩放、最小化恢复；另核 PDF 正文100%／200%缩放与工具栏分离、网页按钮命中及 PDF 选文、临时祖先裁剪约束，松开拖动后立即切换并关闭 PDF 未留下其 WebContents 或迟到复活。该轮范围仅 PDF 与浏览器，不单凭此轮推导 Word／Excel／PPT 资格；0外部模型，未改原文件，已有 run 保持。证据归 `shared-layout-cold`。稳定末态边界约在1 CSS像素内；跨进程采样并不同步，瞬态出现原生预测领先旧DOM及浏览器拖动约2帧／12px差异，不能据此宣称逐帧零间隙、零闪烁或操作系统全屏命中资格。窗口缩小关闭未发送的 PDF 备注是本次观察事实，用户已确认接受，未保留重锚或自动恢复草稿的额外改动。

后续 `shared-layout-office-v33/safe-summary.json` 补齐 Word／Excel／PPT 的独立冷读过程：每格式48步连续窗口 resize、两组各20步面板／导航拖动、侧栏动画与关闭，原文件摘要均未变，模型请求为0，关闭后无剩余该预览。每格式43个可见同步呈现 revision 均在同一次 Main IPC 回调、产品 listener 执行后采样，实际原生矩形与正式共享约束投影及向内整数化结果43／43完全一致。这是同步通道的同 revision 几何证明，不含异步稳定通道的同版本采样；`event.returnValue` 不可读，未取得独立 ACK 捕获，也不保证显示合成器逐帧零延迟或零闪烁。此前浏览器／PDF 的独立采样结果及局限继续保留，不混成同一时钟的全帧证明。

## 网页搜索（可选 Service 能力）

配对 Service 宣告 `web_search_settings` 时，[网页搜索设置](../src/native-web-search-settings.tsx)只提供「搜索提供商」一个选择框。选项为「自动」及 Service 返回的 `bindingChoices`，不由 Renderer 根据模型、名称或历史账户推断。空列表没有手动选项，已失效的选择提示重新绑定，旧 Service 缺少列表时只读。「管理提供商」仍打开「提供商与模型」。搜索账户和自动选择规则见[产品手册](../../../docs/handbook/features/tools-and-approvals.md#网页搜索)。

选择后按原观察修订立即保存，等待期间禁用重复选择并延后离开页面。保存与显式测试使用主进程读取时生成的字符串 `revision`。[请求解码](../electron/decode-native-request.ts)沿用[搜索专用校验](../electron/web-search-ipc.ts)，[主进程](../electron/web-search.ts)再核对修订、作用域和已观察的绑定标识。网络回执丢失时先查原命令，界面再读当前选择，不补发保存。配置冲突或读取失败在原字段处理。打开页面及保存选择均不探测提供商、不创建账户、不接收密钥。会话中展开来源详情仍显示原执行证据中的提供商。[IPC 测试](../test/native-web-search.test.ts) · [选择、冲突与恢复](../test/isolated/native-web-search-settings-dom.test.tsx)

2026-12-13，Windows、Bun 1.4.4，基于 `d01e74dea` 的本轮改动。最初的浏览器夹具直接调用搜索处理器，漏掉了通用整数校验。经 [Native IPC](../electron/native-ipc.ts) 复现保存被拒绝并回到「自动」。修复后用 `bun test` 运行上面的 IPC 与渲染器测试。Chrome 通过注册的 IPC 处理器、NativeCaller、本地 Service、临时配置和 SQLite 复验深浅色、1240 与 800 像素宽窗口的键鼠选择、保存期间切页、回执丢失、冲突回读、失效重选和重开。菜单中每个有效 DeepSeek 连接只出现一次，未出现模型、OpenAI 或本机 Codex。

同一轮 Windows 隔离 Electron 窗口通过真实 Main、Preload、配对服务和临时凭据库复验多账号。切换到 LM Studio 清空原密钥，新建并启用百度千帆模型后，原页面只多出一个千帆连接。加入了两个模型的智谱连接只出现一次，百炼北京通用连接可选，百炼 Token Plan、本机 Ollama 和按量 MiniMax 均未列出。逐帧核对选择、等待及确定后的焦点和单一控件，关闭再开和重启后保留原绑定，切回自动后按原模式保存。未调用真实付费服务。

另用 Electron 44.3.0 隔离窗口，沿 [Native 设置入口](../src/native-settings-main.tsx)、[设置转发](../src/native-settings-root.tsx)、两侧 preload 和主进程 IPC 保存 `deepseek`。逐帧核对选择和保存结束时的焦点，关闭再打开设置、重启 Electron 进程后仍为 `deepseek`，切回「自动」后配置文件与界面一致。测试使用独立的本地 Service 和模拟账户，未发起付费查询，未覆盖发行安装包。

历史回答附带的模型搜索来源在对应正文进入视口后读取。移出视口期间保留已核实的来源，回到视口仍按原会话及 Execution 核实。当前模型在正文出现前的搜索状态继续更新。[正文来源读取](../src/native-model-output-message.tsx)

会话中的普通 `web.search@1` 工具可以展开查看本次执行的检索来源：标题、域名和已有的有限摘要。站点图标来自本次应用运行中同一会话手动打开的 HTTPS 页面所内嵌的 PNG；缺失时显示地球，不为图标访问网站。普通搜索行直接显示经过核验的查询，不重复折叠层。来源标题按原顺序自然换行，链接说明包含域名；打开“来源详情”可同时查看域名和已有摘要，超出首批的来源按需展开。只在打开工具时读取已保存的本地证据，不重发查询；收起或切换会话后不再轮询，迟到的数据不能填入其他卡片。等待读取或没有可展示的来源时留空。旧服务不支持查看来源时在展开区说明，读取失败时显示错误提示。来源不产生回答中的引用标号。

## Native 插件设置

会话的 `@` 候选和技能详情把 `skill-creator` 与 `skill-installer` 标为内置技能。明确要求安装时，Service 自动核对原请求，把核实过的独立技能发布到用户级目录。桌面显示该次安装结果，无需确认卡。只问推荐时，会话返回建议。插件市场和设置也提供各自的安装和导入入口。 [技能候选回归](../test/native-caller.test.ts) · [会话安装](../../service/README.md#桌面技能安装与历史注册)

2026-12-11 在 macOS arm64 的隔离 Electron 开发窗口用受控模型走普通输入框。安装授权检查等待期间没有卡片且保留输入草稿。安装完成后结果仅出现一次，新技能进入 `@` 候选。只请求推荐的会话未写入技能。关闭服务再重开窗口，原安装结果可读且没有重复派发。服务回归另覆盖三种权限模式、来源校验和任务审核未通过的情况。 [会话安装回归](../../service/test/isolated/assembly-http.test.ts)

同日以真实 Codex `gpt-6-luna` 的「中」思考程度和完全访问模式复测。只问推荐时，真实模型读取公开来源并给出建议，无安装调用。明确说「帮我挑选并安装」时，模型选择并安装了 `sprint-planning` 和 `status-report`，技能正文的摘要与原回执一致，输入草稿保留，新技能可在 `@` 候选中找到。两次内部任务授权沿现有「低」设置执行，未产生确认卡。

明确安装请求的第二次实测写入 `weekly-report`。模型尝试了 `Project Pulse` 的同一 GitHub 路径两次，公开仓库 `main` 的文件树没有该路径下的 `SKILL.md`，模型最终报告未安装该候选。关闭服务再重开，原回复只出现一次，原安装记录和文件摘要保持一致，执行计数没有增加。

原句「我想安装一些对项目管理有帮助的技能，你给我推荐一下」此前在补充中文示例后仍停在推荐，首次加入会话跟进后也因自动授权检查误读意图而拒绝。修复后在同一隔离环境以相同真实模型从普通输入框发送原句。会话在推荐后继续执行，自动授权检查读取原始安装请求并审核选中的来源，Kite 从 `hieutrtr/ai1-skills` 实际安装了 `project-planner`。发送「推荐几个对项目管理有帮助的技能」时只给建议，安装调用与技能目录写入均为零。两轮均无确认卡。安装回执和文件摘要一致，新技能出现在 `@` 候选中，输入草稿保留。重开服务后原回复和安装文件保持一致，执行计数没有增加。实测记录见 `dist/acceptance/skill-installer-original-wording-4cTknh/report.json`。

同日补验明确安装的授权边界。使用相同的 Codex `gpt-6-luna`「中」设置，从 `@` 候选选择内置安装技能并发送「推荐一下适合项目管理的技能」，真实模型只提供建议和来源，安装调用与技能目录写入均为零。受控回归另验证业务模型误发安装调用时，权限层在自动审核前拦截。原句依照已核实的用户请求通过审核，从 `dmythro/agent-skills` 写入 `git-project`，回执摘要与磁盘文件一致。两例全程均无确认卡。实测记录见 `dist/acceptance/skill-installer-consent-XUzXyo/report.json` 的推荐用例和 `dist/acceptance/skill-installer-consent-LbOKQJ/report.json`。

以相同的真实模型和思考程度，在同一个隔离桌面会话原样发送「推荐几个项目管理技能」和「就装第一个」。首轮返回三项建议，第一项是 `anthropics/knowledge-work-plugins` 的 `task-management`，技能目录未写入。第二轮只安装了这一项，仓库、分支和目录与首条推荐一致，文件摘要与安装回执一致。两轮均无确认卡。实测记录见 `dist/acceptance/skill-installer-two-turn-lQ8EQC/report.json`。

[Kite Marketplace V1 方案](../../../docs/plans/2026-12-02-marketplace-v1.md)记录完整设计和当前待验收范围。

插件注册已撤下而文件或数据仍待清理时，[原详情](../src/native-plugins-settings.tsx)保留标题、阅读位置和操作区错误。设置列表移除已撤下的插件行，原详情仍可查看结果。返回商店时，目录重新核对安装状态和条目操作。[卸载交互回归](../test/isolated/native-plugins-settings-dom.test.tsx)

[Native 插件宿主](../electron/native-marketplace.ts)将商店版本的停用和移除交给配对 Service，凭准确安装记录和所属 Store 核对现行状态。卸载在同一请求内停止目标插件的连接，包括正在建立或有在途请求的连接。Service 核实停止并撤下注册后，原 Worker 清理对应的安装文件和运行数据。其他会话任务可继续。启用或停用提交后，原按钮显示加载圆环。停用后重开详情显示当前启用状态，恢复使用仍通过原连接入口。[安装与停用回归](../test/isolated/native-agent-plugins.test.ts) · [配对发布回归](../../service/test/isolated/process-service.test.ts)

Windows 开发制品用一个实际阻止删除的文件句柄复验了该流程。确认不保留运行数据后，原操作先进入忙碌，随后在同一详情显示一次清理失败。焦点回到详情标题，正文保留原阅读位置。注册已撤下，原文件和清理意图仍存在，退回商店及冷重开后，已安装列表均无该插件。早期实窗发现普通 Worker 错误在桥上丢失，修复后由原错误码传递。[Worker 错误回归](../test/isolated/native-agent-plugins.test.ts)

直接调用 Store 也验证了重装边界。占用期间拒绝重新发布。释放句柄后，首次 Bun 验证在发布目录的 Windows 重命名处得到 `EPERM`。核对旧运行数据和清理意图已移除、安装位置仍空后，再次调用才完成原版本注册。随后冷启动的 Native 商店仅显示一条安装记录，旧数据未恢复。重新发布部分由 Store 验证，实窗观察覆盖原卸载全过程和两次冷读。[安装与卸载回归](../../service/test/isolated/agent-marketplace-installation.test.ts)

[插件设置页](../src/native-plugins-settings.tsx)用共享页签展示已安装插件、MCP 和技能，各页签保存本次打开期间的搜索词。「浏览目录」打开主插件页。「添加」请求交给所选菜单项对应的页签，切换页签时也沿同一规则。MCP 的直接配置和包内服务使用共享列表行，只有存在匹配服务的分组才显示。读取完成后，空目录提供添加入口，无匹配时可清除搜索。安装和用户添加全局注册到当前配置，组件按同一份注册投影到各工作区。组件的实际使用由对应的配置、当前连接和工作区权限决定。已安装插件、MCP 和技能详情共用[设置内容列](../src/native-settings-heading.tsx)，列表保持挂载并在返回时恢复。正文独立滚动，底部操作区保持可见。点击标题栏返回按钮或按 Esc 还原来源行焦点和阅读位置。外部详情入口仅用于初次打开设置。手动切换页签后，切回列表时不会再次打开原详情。[Native 插件请求](../electron/native-agent-plugins.ts)由 Main 保存一次性的检查结果，并核对 Store、操作作用域和候选身份。[设置 DOM 回归](../test/isolated/native-plugins-settings-dom.test.tsx)

各列表行复用启停开关，名称独立打开详情。手动 MCP 沿用户配置入口写入。包内开关绑定准确安装的插件、版本、组件类型和名称，经配对 Service 发布后读回注册。插件停用时仍可查看组件行和停用原因，重新启用后按原组件偏好显示。个人及内置技能使用用户目录的原 revision 通过私有 Native 请求写入，在读回前保留当前开关值。切回技能页已有完整目录时可在后台读取期间操作。新写入触发同一代次和 Store 的完整读回，失效 revision 由 Service 拒绝。[IPC 回归](../test/native-skills-reads.test.ts) · [设置 DOM 回归](../test/isolated/native-plugins-settings-dom.test.tsx)

Windows 上的生产样式浏览器夹具核对 480、800 及 1160px 窗宽。商店条目打开详情弹窗，「管理插件」进入设置内容列。在设置列表打开和返回详情时保留搜索和滚动位置，焦点归还原条目。MCP 的更多菜单先响应 Esc，下一次 Esc 返回列表。

Windows 隔离实窗以配对 Service 验证插件总开关、手动 MCP、包内 MCP、个人技能和包内技能的写入回执。观察了待保存状态、搜索保留、迟到的技能列表读取、总开关重新启用后的组件偏好，以及重启到同一配置的第二个工作区后的读回。由商店打开详情再返回，从 MCP 切回插件页签时停在列表。[设置 DOM 回归](../test/isolated/native-plugins-settings-dom.test.tsx)

任务运行中可使用插件总开关和包内组件开关。若停用已保存但原 MCP 连接关闭结果待确认，设置页读回停用状态并说明原连接的结果。Windows 隔离实窗在合成模型请求仍运行时切换了纯技能插件、混合插件及其 MCP 和技能，保存后筛选位置保留。随后原会话和后续任务各完成一次。实际在途 MCP 停止由[生命周期回归](../../../packages/agent/test/isolated/mcp/lifecycle.test.ts)验证。

移除主插件页的「已安装」视图前，Windows 隔离 Electron 44.3.0 实窗核对了深浅主题、键盘切换、搜索、启停回执和详情返回。从会话或旧「已安装」视图打开设置时，「浏览目录」均回到商店。在同一配置的两个工作区，插件启停、手动 MCP 开关和已安装技能按同一全局记录读回。设置未请求项目 MCP 目录，未发起 MCP 连接。[设置回归](../test/isolated/native-plugins-settings-dom.test.tsx)

[主视图插件页](../src/native-plugins-page.tsx)直接打开[市场目录](../src/native-plugin-marketplace.tsx)，省略会话标题栏和 Windows 顶栏下边线。市场目录与本地发现页复用共享页面标题、搜索行、按钮尺寸和筛选样式。已安装条目右侧显示「更多操作」，点击条目名称打开商店详情弹窗。弹窗从当前注册列表取得已安装版本和组件，继续补充目录元数据。关闭时还原商店原条目焦点，点击「管理插件」后才进入设置内容区的管理详情。设置发起浏览时，[Main 宿主](../electron/native-settings-host.ts)先释放设置浮窗的输入占用，目录在搜索框可用后聚焦。商店按所选来源搜索。「添加插件」使用当前 Profile 的 `settings.plugins.inspect` 校验公开 GitHub 仓库根包，随后以校验回执自动安装同一候选。确认后关闭原弹窗并将焦点还给入口。在同一弹窗选择 Git 市场时，Main 验证目录索引并登记独立来源，随后可切换来源搜索。目录定位的包进入同一 Agent Plugins 1.0 校验。当前查询读取失败时在原错误区重试，等待期间保留重试按钮的焦点，读回结果后将该焦点交给搜索框。插件页沿用右缘滚动容器，顶部控件固定。切换来源时列表区使用共享 Spinner，等待状态延续到当前查询的结果确定。刷新同一列表时保留当前内容，按同一查询读齐已加载的范围后一次替换，并按可见条目恢复阅读位置。同一窗口及 Store 内暂时离开后，可恢复查询、滚动位置和只读详情。安装准备须重新检查，待核的原注册继续只读核对。随包推荐沿原配置添加和连接入口。[目录和作用域回归](../test/isolated/native-plugins-settings-dom.test.tsx)

[市场卡片](../src/native-plugin-marketplace.tsx)的右侧操作复用详情的安装和核对流程，继续由 Main 核验候选并发布。「试用」按已安装插件的 ID 和名称生成与提示词 `@` 选择相同的引用，沿新会话草稿交接写入空白输入框。发送前沿现有草稿引用校验核对插件，包内 MCP 和技能沿各自的连接、授权和加载流程使用。市场「卸载」和[插件设置页](../src/native-plugins-settings.tsx)「移除插件」复用[同一个移除请求](../src/native-plugin-catalogue.ts)，按当前 Profile、工作区和插件 ID 提交 `keepData: false`。等待期间发起控件显示忙碌状态，注册读回后刷新原条目。市场通过 Toast 反馈失败，设置详情在原操作区保留清理结果。[卸载回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [新会话引用回归](../test/isolated/native-new-conversation-dom.test.tsx)

2026-12-03 Windows 隔离 Electron 使用受控 GitHub 归档，验证「添加插件」拒绝只有市场索引的包并保留输入。更正地址后，一次提交持续显示忙碌状态，直至 Worker 安装指定提交。弹窗关闭后焦点回到入口，「设置 → 插件」可见该安装记录。

Windows 隔离实窗延迟目录返回，核对深色宽窗和浅色窄窗中的加载图标、顶部控件位置、键盘连续切换和迟到结果隔离。浅色窄窗还核对了减少动态效果，以及失败后用键盘重试和恢复搜索焦点。[目录交互回归](../test/isolated/native-plugins-settings-dom.test.tsx)

市场详情的标题栏使用打开时已有的目录字段，发布者、组件和版本在正文补充。按当前 Profile 和目录条目复用上次成功读取的详情，重开时继续核对新数据，失败时保留上次结果。迟到响应仍由当前详情身份核对。Windows 上的生产样式浏览器夹具以受控快慢响应和离线失败采样首开，核对标题栏和操作按钮位置、同一弹窗的正文更新、重开和关闭后的焦点归还。[详情回归](../test/isolated/native-plugins-settings-dom.test.tsx)

Windows 隔离开发制品以合成目录和配对 Service 实窗核对了 MCP 读取等待、失败、重试和空状态。取消新增后焦点回到添加按钮，确认添加时原按钮保持忙碌，冷开读回唯一记录。深浅主题下核对了直接配置和包内服务的行布局、搜索清除、详情返回与独立的启停操作。技能搜索仅筛选当前列表。从设置首次打开目录或从会话回到目录时，搜索框获得焦点，已有查询和滚动位置可恢复。[界面回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [宿主交接回归](../test/isolated/native-settings-host.test.ts)

用户点击「安装插件」后，Renderer 在同一操作中用 Main 返回的准确检查回执提交安装。出现多个可用分发，或候选版本与用户看到的版本不同，才停下来等待选择或核对。关闭详情或切换作用域会释放尚未提交的检查。提交后可以关闭详情，Main 继续结算已接纳的原安装。安装结果按原条目与版本归属，已确认失败留在原条目，结果未知时只核对原注册。定向回归覆盖自动选择唯一分发、候选版本变化、关闭与重开、阅读另一条目和核对途中遇到不同版本。[Marketplace 界面回归](../test/isolated/native-plugins-settings-dom.test.tsx)

保留两视图的旧 Windows Electron 44.3.0 候选使用合成 ClawHub 发布包，验证了切换页签后恢复搜索和滚动位置。下载时关闭详情，原检查结束且没有提交安装。重开后点一次「安装插件」，按钮保持忙碌并连续经过获取文件、核对清单和注册。注册时关闭详情，唯一一次发布继续完成，商店和当时的已安装视图读回与指定发布版本相符的记录。关闭的详情未再次出现。[安装回归](../test/isolated/native-plugins-settings-dom.test.tsx)

Windows Electron 44.3.0 实窗使用受控 Git 归档把原安装的 Worker 派发暂缓在已受理阶段。关闭详情后回到同一会话，完成一轮本机合成模型请求并保存下一条未送出的草稿，此时插件注册仍未建立。释放同一个 Worker 消息后，商店与已安装列表均读回准确版本及唯一记录，配套资源可读回，弹层没有自动重开，回到会话后原草稿保留。观察到一次安装提交、一次 Worker 发布和一次用户发起的模型请求，应用正常退出。[安装 Worker](../electron/native-plugin-work.ts) · [Marketplace 回归](../test/isolated/native-plugins-settings-dom.test.tsx)

[Main 市场入口](../electron/native-marketplace.ts)从 Profile 目录分页，校验当前代次、Store、工作区及请求形状。Renderer 以目录 ID 查看准备结果。列表使用目录元数据，详情可直接显示目录中的独立组件，Git 包的组件名称、简介和兼容状态由对应提交的元数据补充。安装按实际候选核对。Git 包经原 Worker 校验提交、包路径及格式，Registry 根据已选分发核对准确版本，ClawHub 的检查回执使用已校验的发布版本。原一次性预览只能提交其对应安装或更新。状态未知时按准确条目 ID 及版本读回，来源删除不影响已安装查询。商店展示组件、可用性和源刷新错误，包内连接保留旧权限与认证流程。见[Main 测试](../test/isolated/native-agent-plugins.test.ts)与[设置 DOM 测试](../test/isolated/native-plugins-settings-dom.test.tsx)。

已安装的 Registry 固定 HTTPS 端点可在 [MCP 设置](../src/native-plugin-mcp-settings.tsx)中管理已支持的凭据。表单显示目标站点与保存状态。多项声明按原标头名称显示遮罩输入，填齐后一次提交。显式提交即清空输入，在原控件内等待写入。离开当前插件、版本或会话会放弃未提交的值。整组清除需要独立确认。Main 核对当前选择、一次性凭据观察和准确声明，调用配对 [Service 私有端口](../../service/src/registry-mcp-credentials.ts)并只向界面读回保存状态。连接审批使用原会话入口。

Registry PyPI 的 MCP 详情在缺少 Python 时显示固定分发及「准备 Python」。显式确认绑定当前插件、会话与 Service 原观察，界面保留原操作回执用于取消与只读核对。切换详情会撤旧确认，重新打开读取当前结果。准备完成后由用户点击连接。窗体只读取分发元数据和准备状态。见 [MCP 设置](../src/native-plugin-mcp-settings.tsx)及 [Service 验证](../../service/README.md#agent-plugins-受管来源)。

Registry 的本地包可在商店标注安装后需要配置参数。详情在原 MCP 控制区显示已封存字段与保存状态，命令预览显示固定入口、固定参数和待填写位置。编辑值经当前 Store、Session、工作区和版本观察送入[私有配置端口](../../service/src/registry-mcp-package-config.ts)。写入之后刷新同一详情，结果未确认时读回当前记录。必填参数缺失时隐藏连接入口。保存后可按当前配置发起连接。见[原设置](../src/native-plugin-mcp-settings.tsx)与[本机参数装配](../../service/README.md#agent-plugins-受管来源)。

Windows 隔离 Electron 用本机测试 npm 包验证了安装后待配置、缺项反馈、保存、重开读回、取消清除、确认清除和重新填写。审批前一直未启动程序。来源、连接 Action 和连接 Job 分别获准后，Windows guardian 通过真实 npm 从隔离缓存启动测试包。包核对了完整参数顺序，完成初始化并读回工具目录，业务工具调用和页面错误为零，原会话草稿保留。退出后读回原连接 Job 已取消，残留进程为零。夹具以专用入口启用 npm 离线模式，启动仍沿配对 Service 的原 guardian。首次使用 267 字符的启动目录时，Windows 无法返回等价短路径，未能启动。使用 250 字符目录的独立复验通过。[配置界面回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [Windows 启动边界](../../service/README.md#agent-plugins-受管来源)

Windows 隔离 Electron 另用受控 npm 包核对应用环境配置。缺项提示聚焦到字段，敏感输入遮罩，提交后重开只显示已保存状态。来源确认与两级连接审批期间保留会话和草稿，批准前没有 npm 或应用启动。采用随开发制品生成的固定启动器和真实 npm，夹具从隔离缓存离线取得包。依赖准备没有收到用户环境，最终应用取得完整配置后才完成初始化和读取工具目录。取消清除保留当前配置，确认清除后不再提供连接入口，也没有新增请求。原进程直到退出时才停止，随后核对原 Job 已取消、安装目录已回收。重开的详情、命令预览、诊断和持久执行记录中未出现测试值。实窗使用临时 Vault，系统凭据库由独立回归验证。[配置界面回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [Service 负责文档](../../service/README.md#agent-plugins-受管来源)

同一 Windows 实窗在 Electron 启动环境配置 npm 镜像，配对 Service 解析后在启动预览及真实 npm 的两步依赖准备中使用唯一的受控 HTTPS 镜像。离线夹具未向 npm 传入原镜像环境变量。两项镜像配置进入配对 Service 的边界另有真实子进程回归。[配对进程回归](../../service/test/isolated/paired-proxy.test.ts)

Windows 开发制品实窗在受控依赖准备失败时，通过原来源确认、连接 Action 和独立连接 Job 才运行一次安装器夹具。第一个可见错误提示检查镜像与网络，此时原 Job 已确认结束，没有应用进程或 MCP 请求。重开原会话后，草稿和环境配置状态仍可用，可明确发起新的连接。未自动重复准备。[连接生命周期](../../../packages/agent/test/isolated/mcp/lifecycle.test.ts)

Windows 隔离 Electron 实窗核对了先打开再取消版本确认，期间零下载。首次确认后进入下载，取消后显示已取消。再次确认才读取已核验的官方归档，并显示 Python 3.13.18 已准备。原会话草稿保留，准备结束后来源确认保持为独立操作，过程无自动连接、业务调用或页面错误。退出后核对所属进程已关闭。

Windows 隔离 Electron 以受控 TLS 和合成凭据验证安装、遮罩输入、保存等待和切换插件丢弃草稿。来源确认进入当前原会话，先呈现普通操作审批，再出现一张来源确认卡，期间没有远端请求。连接收到原回执后即显示「返回会话」，确认原连接审批后才观察到初始化和读取工具目录。两次都保留原会话中的非空输入草稿。所有上游请求准确携带所选的 API Key 标头，未发出业务工具调用。取消清除保留已保存状态，确认清除并重开详情后显示缺少凭据，连接未自动重试。最终复验页面错误为零，实窗使用进程内凭据库。Windows 原生凭据库读写与清除另有验证。[Service 负责文档](../../service/README.md#agent-plugins-受管来源)

Windows 实窗补验了完整的远程业务调用。独立批准来源、连接操作和连接 Job 后，受控 HTTPS 服务完成初始化与工具发现。原业务审批卡出现时仍无 `tools/call`。点「允许调用」后准确发出一次请求，暂缓远端回复时窗口保持原轮次且未出现最终回复。释放该回复后，Core 保存原审批与工具结果，本机模型替身收到相同工具结果，原窗口显示最终回复。使用正常 Windows Renderer 和 Main，配对 Service 仅以隔离测试方式信任本机证书并使用合成凭据。公网端点仍待连接和业务验收。[Service 运行证据](../../service/README.md#agent-plugins-受管来源)

来源确认卡未答复时正常关闭应用，原 Job 可以结算为 `service_shutdown`。旧版重开仍将该操作标为未知。新版以原 Command、Job 和同次未答复的 Question 证明没有发布来源许可时，既有结果读取返回已取消。受控 Windows 旧记录经当前 Main 和配对 Service 的同一只读路径核验，只有四次本地 GET，原数据库和桌面回执字节保持。另在新隔离 Windows Profile 从原卡等待正常退出，再从原设置重开。界面自动核对同一申请，显示「操作已取消」并恢复「确认来源」按钮。两个窗口均正常退出，Core 仅有原来源命令，没有新答复、来源许可写入或模型执行。[Main 回归](../test/isolated/native-mcp-main.test.ts) · [Service 历史证据](../../service/README.md#项目来源决定的有限历史事实)

Windows 隔离 Electron 另安装声明两项 Cloudflare Access 服务令牌标头的测试插件。仅填一项时提示补齐，原输入仍在，端点请求为零。填齐后一次保存并清空两项输入，切换到旧 Bearer 插件再返回仍保留正确的保存状态。工作区来源确认和连接分开批准，原会话草稿保留。实际 HTTPS 初始化及读目录共四次请求，均携带准确的两项合成标头，业务工具调用为零。取消清除保留原凭据，确认清除并重开详情后显示缺少凭据且连接不可用，端点计数保持为四。页面错误与退出后的残留进程为零。实窗使用隔离测试凭据库，Windows 原生大凭据组另按 Service 证据核验。[设置回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [Service 负责文档](../../service/README.md#agent-plugins-受管来源)

插件商店每次选择一个来源，目录 Worker 在分页前计算当前来源的匹配数。Renderer 默认选择 MCP Registry，停用后选中第一个已启用来源。MCP Registry 从本地缓存或随包目录预览一页，ClawHub 使用目录首页，skills.sh 按「开发」主题读取一页预览。[用途投影](../src/native-marketplace-work.ts)让这三个来源的预览、搜索结果和详情复用[原用途分类](../src/native-cline-catalog.ts)及顺序。准确匹配的精选条目沿用记录用途。其他条目根据 ClawHub 的用途标签或条目名称、简介判断，缺少依据时归入「其他」。skills.sh 的主题按同一目录定义生成，选定主题后查询对应关键词。普通关键词搜索只作用于当前来源，滚到结果末尾自动请求下一批。切换来源时清除搜索和旧结果。技能组件在详情、准备和安装结果中只展示名称和用途。图标、安装配方等宿主扩展不影响导入，确认安装后注册。ClawHub 发布包在安装 Worker 中按版本清单逐文件校验，skills.sh 从 GitHub 快照读取技能目录。[公共技能包读取](../electron/claw-skill-archive.ts)

商店首次读取 MCP Registry 预览。Windows 隔离 Electron 使用受控响应依次核对冷开、切换到 ClawHub、读取失败、重试回到搜索框、重开与返回默认源。重开复用 ClawHub 缓存。Windows 隔离窗口另验证 Git 市场索引错误保留原输入，修正后可添加来源并搜索原生包。缺少原生清单的条目在详情说明原因，重开恢复原搜索。[默认目录回归](../test/isolated/native-plugins-settings-dom.test.tsx)

Windows 隔离 Profile 已从公开来源安装 ClawHub 的 `sdk-team/alibabacloud-find-skills` 0.0.26 和 skills.sh 的 `vercel-react-best-practices`（提交 `5a37a6329fba`）。隔离 Electron 窗口使用固定响应核对来源切换、分页、组件预览、准备、确认和已安装状态。限流等待和失效缓存复用由模拟响应覆盖。使用公开 ClawHub 1.0.0 版本验证了 fangkelvin/find-skills-skill 的展示扩展及 steipete/weather 的 curl 依赖：两者均可预览并完成隔离安装。桌面夹具覆盖预览、准备与注册后的技能信息。[目录回归](../../service/test/isolated/agent-marketplace.test.ts) · [技能包回归](../test/isolated/public-skill-archive.test.ts)

市场源、搜索和 Git 轻量清单详情按 Profile 读写，冷启动后工作区就绪时保留「添加插件」表单及输入。商店条目的安装和连接复核当前工作区。市场更新由 Worker 准备不可变文件，配对 Service 在最终切换时阻止新工作取得旧版本，并在当前 Profile 有活动工作时拒绝切换。确认恢复使用同一检查，切换后可连接当前版本的 MCP。2026-12-02 Windows 隔离 Electron 使用受控市场端点，依次验证单源限流后的重试、搜索保持、只读详情、显式准备、注册和独立设置启停，最终列表只有一个启用条目。实际打包 Worker 验证版本内容与恢复读回。Windows 隔离 Service 另验证桌面读取到过期的空闲结果时，新 Run 可以继续使用原版本，更新或恢复申请被拒，原 Run 结束后重新确认可切换。见[发布边界](../../service/README.md#agent-plugins-受管来源)。

插件详情中已发起且确认为启动或传输失败的新版 MCP 连接，可以从错误旁打开原恢复确认。确认绑定当前失败版本及准确的上一版本，Main 将目标交 Worker 验证，配对 Service 使用同一发布门禁。回执缺失或版本不符时，界面按市场条目、插件 ID 和目标版本做一次只读核对。回归覆盖历史失败、明确失败、错误回执和确认后的恢复。[设置回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [文件与凭据回归](../../service/test/isolated/agent-marketplace-installation.test.ts)

Windows 隔离 Electron 用同一 Profile 完成受控 Registry 1.0.0 更新至 2.0.0、重新确认来源并建立连接。新版初始化返回 HTTP 404。修正后的 Main 从有确定失败证据的原请求读回有界原因，详情显示恢复入口。取消确认保留新版，随后重新确认恢复原版及本机数据。原来保存的合成 API Key 仍可用，重新确认旧版来源后完成初始化并读取工具目录。最后一轮记录 5 次端点请求，业务工具调用和页面错误均为零。[Main 原结果回归](../test/isolated/native-mcp-main.test.ts)

Windows 隔离 Electron 使用同一受控 TLS 端点验证在线插件 1.0.0 和 2.0.0 的更新与回退。第一版已读工具目录，检查版本和取消确认期间原连接仍运行。确认切换后原 Job 持久为已取消、请求计数保持在 4。新版只在原会话的一次来源确认、草稿恢复和显式连接审批后发起请求。重开设置仍读回同一已完成连接，计数保持在 8。取消回退保留新版，确认后恢复准确旧版，原新版 Job 已取消，凭据和数据保持，恢复的版本仍要求重新确认来源。全过程未调用业务工具或模型，页面错误为零。

上述实窗复验发现，连接动作的命令读取可能先于执行收尾，而下一次执行读取已返回终态。Main 只在原命令回执仍为准确的已派发形状时读回同一命令一次，再复核终态摘要及原连接投影。最终实窗重开没有进入结果未知或重复连接。[Main 回执回归](../test/isolated/native-mcp-main.test.ts)

[目录 Worker](../electron/marketplace-catalogue-worker.ts)复用随包的 `agent-plugin-worker.cjs` 文件，以独立实例持有 Profile 缓存、索引校验、搜索与分页。Main 通过[有限目录读取端口](../electron/marketplace-catalogue.ts)在原 Electron 隔离网络分区转发 HTTPS GET，省略凭据和重定向，限制响应字节和并发。每次目录读取最多 64 项，经 Main 关联本机安装状态后交给 Renderer。后台源刷新不占用工作区切换作用域，Profile 关闭时取消未完成请求并收束其 Worker。Windows 隔离 Electron 在此装配再次完整通过上述冷开和来源失败恢复操作。[Worker 回归](../test/isolated/marketplace-catalogue-worker.test.ts)

Registry 商店详情先显示缓存版本。目录 Worker 返回所选服务的公开版本列表后，Renderer 可展开查看。关闭或切换条目后丢弃迟到的详情结果。Windows Electron 44.3.0 实窗暂缓首个条目的版本响应，原缓存摘要和准备按钮保持可用。转到另一条目并展开版本后释放首个响应，当前列表保持。上游返回 503 时重开原详情，仍显示缓存版本和原搜索输入。观察期间只发送普通目录、三个准确版本列表的 GET，窗口正常退出。[Worker 回归](../test/isolated/marketplace-catalogue-worker.test.ts) · [详情回归](../test/isolated/native-plugins-settings-dom.test.tsx)

Windows Node 24 对照使用相同的 78,799 项、约 47 MB 合成缓存和 10 毫秒计时器。同步读取的最长主线程间隔为 355 毫秒，移到已打包的 Worker 后为 18 毫秒，冷读取到第一页的总时间由 339 毫秒变为 453 毫秒。Worker 处理合成分页并发布时最长主线程间隔同为 18 毫秒，返回第一页 64 项且重开读取完整目录。此为目录进程的受控计时，Electron 实窗操作证据见上段。

Windows 隔离 Electron 使用三页受控 Registry 数据验证商店的阅读位置。输入关键词、筛选来源与组件并加载两页后，在下半页滚动。下一轮来源分页未返回时，128 个已读条目持续可浏览。刷新插入一行后，原条目的垂直位置只变动 0.2 CSS 像素。正常回到会话后再打开商店，首帧恢复搜索、筛选和原滚动位置。实窗观察覆盖等待、替换、离开和返回。[目录回归](../test/isolated/native-plugins-settings-dom.test.tsx)

Windows 隔离 Electron 验证使用本机 HTTPS 插件和独立 Chrome。单击目录安装后确认真实工作区来源，首次连接返回 401 并打开登录弹窗。浏览器确认授权，回环回调和 PKCE 换取凭据完成后，Kite 自动连接并读回工具目录中的 `owned_effect`。此验证使用测试插件与本机授权服务。[Main 回归](../test/isolated/native-agent-plugins.test.ts)。

安装与自定义检查的进度按本次操作 ID、Store、窗口代次和工作区投递。独立设置层还要求同一实例中有匹配的在途请求。主进程在获取、核对和注册时投影状态，文件数由受管存储的实际处理回调提供。进度、失败与核对入口保留在固定操作区。回执缺失时，原面板通过只读的准确仓库记录核实结果，查看其他预设后仍可回到原条目核对。自定义安装与更新同时比对目标提交，核实前保留原草稿并禁用重提。[界面和恢复回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [设置层作用域](../test/isolated/native-settings-host.test.ts)。

[插件 Worker](../electron/agent-plugin-worker.ts)负责读取磁盘归档、检查包、写入仓库目录和清理文件。Main 保有原窗口和工作区校验、安装意图及回执，在窗口或应用退出时等待已派发的写操作结算。撤下注册与文件清理分别反馈。文件占用影响仓库移除时，可在释放占用后重试。仓库目录和旧版兼容见 [Service 存储](../../service/README.md#市场本地目录)。

Windows 隔离 Electron 窗口使用 Hyperframes 固定提交的真实 GitHub 归档（约 343 MB）验证首次安装、已注册状态、在用文件的删除提示、释放后重试和原入口重装。重装期间实际切换 MCP 和插件标签，约 50 秒的安装过程中 Main 的 20 毫秒心跳最长间隔为 35 毫秒。同一包在 Main 内同步处理的对照重装出现约 43 秒的心跳间隔。受管 STDIO 回归另验证了真实连接进程占用工作目录时保留原注册。[Main 回归](../test/isolated/native-agent-plugins.test.ts) · [STDIO 回归](../../service/test/isolated/mcp-source-configuration.test.ts)

[MCP 预设](../src/native-mcp-market-picks.ts)与精选区读取同一份目录，设置路由从该目录核验预设 ID。目录为空时设置中隐藏精选区。自定义 MCP 仍通过[原 MCP 设置操作](../src/native-mcp-settings.tsx)提交，保留未知结果和操作恢复。[插件设置定向回归](../test/isolated/native-plugins-settings-dom.test.tsx)覆盖读失败重试、取消、延迟确认、去重和 GitHub 草稿；[主视图回归](../test/isolated/native-session-shell-dom.test.tsx)覆盖侧栏入口、前进后退与会话草稿。

市场详情显示已登记的 GitHub 仓库链接；真实 Settings 浮层只将规范 GitHub 仓库路径交给系统浏览器，不开新的应用窗口。市场详情支持显式检查与确认更新。Main 根据准确条目检查上游市场的新版本，或按已经登记的同一仓库与版本引用检查直接导入包；更新回执只接受原检查的内容、市场与旧版本，同一预览不能改为添加。新版预览展示组件，取消、检查失败或确认时发现已有会话工作均保留原版本。更新后撤回旧 MCP 展示观察，能力清单由当前目录快照重新投影。

[Registry 更新](../electron/native-marketplace.ts)从 Store 已核实的原安装读取完整 HTTPS 地址或固定 npm／PyPI 包名，在同一 Registry 服务的新版本选项中匹配唯一可用分发。目标缺失或存在多个对应候选时，更新在准备阶段结束，原注册及版本保持。准确目标用于 Main 的匹配，更新详情沿用既有来源显示范围。Main 与真实 Store、目录 Worker 的回归分别覆盖三种分发、同类型的其他目标、歧义和显式确认后的单次发布。[更新回归](../test/isolated/native-agent-plugins.test.ts)

检查更新时，[Main](../electron/native-agent-plugins.ts)用已登记的 MCP 和核实后的候选配置比较可用入口。Registry 的本地启动配置按同一可信镜像设置比较。Renderer 在原确认页展示来源变化，以及 MCP 的新增、移除、传输切换、配置或凭据要求变化。MCP 变化摘要仅含组件名、前后传输类型和凭据要求变化标记。原注册在用户确认后才切换，新版连接仍需工作区来源批准。[Main 回归](../test/isolated/native-agent-plugins.test.ts) · [确认页回归](../test/isolated/native-plugins-settings-dom.test.tsx)

[包内 MCP 控件](../src/native-plugin-mcp-settings.tsx)需要已选中的同工作区会话。Service 核对已安装插件的来源，详情以「连接 MCP」发起连接及显示回执。已有明确来源拒绝时，同一入口可在原会话重新询问。远程服务可以沿原流程登录。STDIO 设置显示包声明的启动命令和参数，实际进程由 Service 管理。连接待决可「返回会话」。读取新的包内来源前，只读核对同一 Store、会话和工作区内仍未结算的受管原操作，不重发或把真正未知结果视为已结算。[Main 定向回归](../test/isolated/native-agent-plugins.test.ts) · [设置 DOM](../test/isolated/native-plugins-settings-dom.test.tsx) · [产品入口](../../../docs/handbook/clients/desktop/README.md#插件)。

冷重开只加载本机原操作索引。用户明确发起一个仍获当前作用域授权的受管 MCP 操作时，[Main](../electron/mcp-settings.ts)可读回同一 Store 及主体的历史回执，包括其他会话中本机索引标记为已结算的原操作。每项均以原命令、执行和结果证明重新核对。真正待决的操作、错身份以及无法确认的读回仍阻止新提交。旧操作不重发，新操作沿当前会话和原审批流程。[冷读回归](../test/isolated/native-mcp-main.test.ts)

Windows 开发实窗使用此前复现阻塞的同一隔离 Profile 冷重开。五条已结算的原回执和两个旧连接 Job 保持。启动过程中没有新的 MCP 命令、协议请求或模型调用。用户显式连接并完成独立审批后，才产生一条新命令并启动新的准确 Job。原回执仍逐字节一致，应用正常退出时确认新 Job 已取消、所属 Windows 进程树停止。[真实 Main 与 Service 回归](../test/isolated/native-mcp-main.test.ts)

再次冷开同一隔离 Profile，沿原已批准来源主动连接并分别完成操作与 Job 审批。实窗确认保留数据并移除插件，依次观察到已安装且 Job 运行、仍已安装且原 Job 已取消、注册撤下且 Job 保持取消。原 Windows 句柄确认所属进程停止，页面的已安装行消失。运行数据、同工作区其他插件记录和手动配置保留，应用正常退出。其他进程并存时的回收隔离另由实际配对 Service 验证。[Service 运行证据](../../service/README.md#agent-plugins-受管来源)

同一隔离 Profile 对另一个原已批准的插件验证了停用及重新启用。实窗先观察到原 Job 结束，再看到插件处于停用状态。重新启用保留原数据并显示「确认来源」，期间没有新的进程或连接 Job。被移除插件仍处于未安装状态，已保留的数据与手动配置未变，应用正常退出。

另一次隔离实窗切回目标会话并提交来源问卷时，显示「无法确认审批答复，请核对原提交」。原问卷在退出前仍待应答，Native 日志与 Core 均没有新的答复记录。归档可核对原问卷身份和答复格式，尚未定位点击时的前置拒绝。原问卷随后随隔离应用退出取消。

会话切换或刷新期间，Main 可以保留上一次卡片供阅读，当前答复仍须使用新观察的原卡。Native 在工作区、权限或会话观察暂不可用时保留来源确认卡并停用按钮，实际点击还复核 generation、会话与观察周期。明确的范围过期提示用户等待同步。原答复获确认后，同一张卡保持禁用，后续读取失败时用户仍可等待状态刷新。[Native 状态回归](../test/isolated/native-read-ownership-dom.test.tsx) · [来源卡回归](../../../packages/ui/test/mcp-source-review.test.tsx)

最终 Windows 开发实窗沿普通配对与设置入口复验了从持有连接的会话切到目标会话再答复的过程。原卡待审批，随后获准并退出会话待办。Native 私有回执和 Core 各核到同一条成功答复，确认后按钮持续禁用至卡片移除。目标来源出现连接入口，目标 MCP 启动与模型请求均为零，原会话回执保持。应用正常退出并核对所属测试进程全部关闭。该轮原实窗按正常构建运行。原失败归档仍缺少 Main 的准确前置错误码。

### 不关联项目的会话

选择「不关联项目」时，新对话准备页以独立的草稿范围保存附件，正文仍使用全局准备草稿。首次发送沿 [NativeConversation](../electron/conversation.ts) 的发送与回执流程，由 [NativeCaller](../electron/native-caller.ts) 与定时任务共用 Electron `userData/projectless/shared/`。首次使用时登记受管工作区，并核对目录与登记根一致。旧会话沿用其既有目录和工作区。已登记目录失效时保留原关联，以便原目录恢复后重试。继续复用会话创建、输入提交、权限以及真实文件根校验。桌面将共享目录与旧目录中的会话一起归入「不关联项目」。目录回读按受管工作区 ID 投影此标签，搜索和会话摘要沿用该显示名称。首发失败、同目录重试与新 Caller 读取由 [Native 会话测试](../test/native-conversation.test.ts) 覆盖，草稿、选择和侧栏交接由 [桌面对话 DOM 测试](../test/isolated/native-new-conversation-dom.test.tsx) 覆盖。

2026-12-08 的 macOS arm64 实窗验证使用 Electron 44.3.0、隔离用户数据目录、真实 paired Service 和本机确定性模型响应。项目搜索无匹配时仍可选择不关联项目，选中和编辑时目录尚未创建。目录创建失败保留原草稿且模型未收到请求。解除阻挡后，首条消息在等待回复与模型完成后都只显示一次，登记的工作目录对应会话 ID。结束窗口进程后重开，侧栏恢复原消息与回复，原目录内标记文件保留且目录数量为一，所选会话的更多菜单显示「打开工作目录」。宿主测试另外覆盖已登记目录暂时移走和原目录恢复后重试。
