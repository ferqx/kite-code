# 办公预览、网页搜索与插件

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L4585-L4822)

## 办公预览界面与回归

办公选区允许留空评论直接发送或加入草稿。选区保留完整文字、正文块、矩形或单元格，不按旧的单项字符数和数量截断。当前选区和冻结选区各自按草稿总容量检查，其他预览元数据仍单独校验。原件身份、布局一致性、矩形坐标及单元格范围连续性检查仍然适用。旧稀疏单元格范围或旧产物定位符使草稿读取和保存失败，保留原始内容。

### 引用标记和选区提交

外层不滚动，长文本和历史记录分别在内部滚动。PPT 的 [Inline AI](window-and-navigation.md#办公输出文件) 在同一可信浮层显示最近四轮问答，保留关闭按钮，发送按钮在生成中切换为停止。初始视图高 85px，按展开所需空间选择选区上方或下方。首次发送后一次展开到 244px，空间不足时按可用高度收紧。追问、停止和回复时保持外框高度，操作按钮点击区 28px。Word、Excel 和 PDF 共用[修改请求控件](../../../packages/ui/src/desktop/office-controls.tsx)。Main 将公共 Textarea、ButtonGroup 和三个 Button 渲染为无脚本 HTML，保留原有独立世界事件与提交校验。输入和操作图标均为 13px，按钮点击区 32px。输入高度由内容和可用宽度决定，初次宽度为零时占位文字不参与撑高。常规宽度下空表单高 44px，含上下外边距的视图高 54px。宽度不足 240px 时操作按钮另起一行。Word/PPT 选区操作随界面保持大小，Excel 工作表和 PDF 页按钮沿用公共 Button。

2026-12-22，Windows x64，基于 c718a1a3e 的工作树运行 `bun test apps/desktop/test/isolated/office-preview-security.test.ts` 和 `bun test apps/desktop/test/isolated/office-readonly-host.test.ts`。核对零宽初始化、420px 与 168px 往返、五行上限和清空恢复、公共按钮、预览隔离、Excel 边缘选区及回复与附件加入草稿。未验收 macOS 实窗。

Word 回点与选区读取复用同一组正文文本节点，跳过脚注编号等渲染生成的内容。选区共用终点时，编号避开选区操作按钮，优先在同一行错开，空间不足时换行。已打开的编号随滚动更新可见位置，宿主只移动对应的评论框，滚出预览后暂时隐藏。

[独立受信输入视图](../electron/office-request-input.ts)按内容高度调整，直接发送与加入草稿使用同一冻结范围。预览文档不能代填或提交。加入草稿成功只关闭本次输入，直发另建一次命令；同一产物版本的多处选区共享资源，每条评论独立。[定位与标记](../electron/office-reference-marks.ts)只接收与当前摘要匹配的选区和编号，不传评论、授权或存储定位。点击标记向宿主回传编号与标记坐标，由宿主在该位置编辑可选评论。

[Main](../electron/caller/reference-inputs.ts)在发送前从原消息重新取得路径或上传引用，核对身份和文件摘要。PDF 区域按实际渲染页向内裁剪，上传文件重新取得对应工作输入。产物保持原定位和所属会话。同名文件按各自来源校验，保留独立的引用和图片序号。引用本身不授予读写权限，不将本地路径注册为产物。文件后续写入仍沿现有工具权限执行。

macOS [Electron 预览夹具](../test/isolated/office-readonly-host.test.ts)核对 Word 和 Excel 双击或按 F2 后仍保留只读选区，拒绝画布保存请求。另覆盖 Excel 取消、加入草稿、编号回点、一次直发、路径变化与上传版本。[隔离回归](../test/isolated/office-preview-security.test.ts)核对文档无法驱动受信输入。其他平台和真实文件改写范围见[实施计划](../../../docs/plans/2026-12-22-desktop-references.md)。

### 预览工具栏与修改请求

文件预览工具栏使用公共 shadcn Button、Select，Excel 的只读公式栏复用公共 Textarea。办公文件从预览内容、缩略图或工作表等现有入口发起选区修改，工具栏提供当前格式可用的缩放、另存为及 PPT 放映。Excel 的共用操作栏不随选区变化移动；宿主仅在已有可定位单元格时，在表格上方显示贯穿面板的紧凑名称／只读值与公式栏。拖选的实时范围只绘制在网格内，宿主保持上一已完成选区，直到指针释放或取消，避免公式栏出现时移动拖选目标。长文本按需展开；公式栏及展开区保持在原生内容视口外，沿用准确选区、定位、复制及只读权限。不增加编辑或分享能力。`office-toolbar-layout.fixture.ts` 用实际 Electron 验证三格式五种宽度及键盘入口，但不等同真实模型/完整客户端测试。

办公预览请求的本地 accepted 回执与轮询可能并发结束同一输入窗；仅当原预览仍有效、准确原请求已成功退役且没有后继请求时，Main 将该回执视为幂等完成。关闭或释放失败、替换预览/请求及 failed/unknown 均不转为成功；回执恢复不再次发送用户请求或调用模型。该边界由确定性并发回归验证，不作为历史真实运行回执错误已归因的证据。

可编辑 PPTX 打开时直接进入[画布](window-and-navigation.md#办公输出文件)，本机 .pptx 的保存按钮默认覆盖原件，右侧下拉可另存为并切换到新文件。检测到原件变化时保留画布并切换为另存副本。当前主会话的最新交付有可信来源时，重开会读入工作区现有版本，预览和保存使用同一基线。主按钮固定显示「保存」，悬停可查看保存目标。上传或来源未确认的附件点「保存」或按 Ctrl/⌘+S 时直接选择副本位置。检测到原件变化后，再次保存也会打开「另存为」。顶部下载可另行导出。演示菜单提供「从头开始」和「从当前页开始」。

2026-11-24，Windows x64／Electron 44.3.0 的实际窗口核对了加载、失败重试、缩放浮层重叠点命中、按 Esc 收起后的焦点、选择 125% 与恢复适应，开合期间正文视口尺寸保持稳定。Excel 跨帧拖选在释放前保留已有提交范围，拖选期间按 Esc 清除选区。Word 脚注样本仍按原文偏移选择，PDF 翻页后按第 2 页打开修改输入。模拟子帧消失后，旧输入被关闭，右侧面板可重试并重新显示文件。PPT 安全回归从隐藏状态恢复渲染，验证页面脚本受限、替换后旧帧资源撤销，以及晚到的旧文件准入无法覆盖新预览。 [实窗交互](../test/isolated/office-readonly-host.test.ts) · [实窗隔离](../test/isolated/office-preview-security.test.ts)

同日用 Windows x64 源码制品、真实 paired Service 和现有 OpenAI Responses 连接执行 `gpt-6-luna`／`medium`。通过真实模型交付四份合成原件，按摘要核对每份交付。Word 新版仅替换所选日期，Excel 新版仅改 `预算!B2`，PPT 新版仅改所选形状文字，PDF 新版仅在第 2 页加标记。持久请求均保留准确原件及选区。首轮复制和首次 PPT 修改遇到模型生成的 PowerShell 语法错误，改用短命令后交付。PDF 首轮生成新版后验收端超时关闭，下一轮交付同一已校验副本，成品与该副本的摘要一致。夹具曾因历史尚未挂载而误发一次复制和一次 Word 请求，重复轮次与前述失败均保存在隔离记录中。

实窗暴露一次已接纳修改请求后原预览正文空白。IPC 观察定位到同一会话用原 activation ID 重读时触发了预览清理。修正后，PPT 和 PDF 从可信输入接纳到新版交付期间，同一 iframe 持续可见，普通聊天草稿仍在。修复版冷启动重开四份新版并切到 PDF 第 2 页，模型执行记录没有增加。独立窗口回归核对同一会话重读保留原帧，真正切换会话后旧帧资源撤销。 [Main IPC](../electron/native-ipc.ts) · [窗口回归](../test/isolated/office-preview-security.test.ts)

Windows 隔离 Electron 窗口使用一份带备注的五页 PPT，观察加载、失败后重试、缩略图翻页、进入与退出放映、关闭及重开。宿主逐帧记录和预览画面均未出现备注区，切页与放映时视口顶部位置一致，原文件 SHA-256 一致。

Word 左侧预览导航保持界面尺寸，不随正文缩放。预览窗口窄于 600px 时收成居中短横线导航，悬停或键盘聚焦展开缩略图浮层，离开且失焦后收起。PPT 使用[底部横向目录](window-and-navigation.md#办公输出文件)，放映时隐藏。[独立几何夹具](../test/office-page-rail-layout.fixture.ts)验证倍率、正文缩放、固定留白及悬停与聚焦。

[Word 分页](../electron/docx-pagination.ts)在源段落定位后、渲染前按原文顺序拆分行内分页，合并重复的分页提示，保留连续手动分页。书签等不可见标记随正文保留，不单独成页。列表续段沿用缩进，仅首段显示并递增编号。分节按下一节的起始类型和纸张尺寸处理。[预览](../electron/docx-preview.ts)在字体和图片就绪后、缩放前逐页检查溢出。已保存的分页位置保留，后续内容仍能继续分页。只有单一正文且没有页眉、页脚或注释区的页面按纸张可用高度移动完整段落和表格，计入首尾外边距。超高的单个内容块保留原样。

[Word 页导航](../electron/office-preview-interaction.ts)根据正文滚动位置标出当前页，缩放时保留阅读位置。滚到顶端或底端时优先标出首页或末页。点击缩略图时即使多页同屏也保留点击目标，直到滚动位置改变。原页身份、分页代际、顺序和按钮连接仍有效时可定位页面。范围修改继续校验原布局几何，重分页、替换页面或按钮不沿用旧导航身份。[实窗回归](../test/office-word-pages.fixture.ts)核对带书签的标题、跨页编号与选区偏移、长正文及段距、缩略图、跳转和缩放。

办公预览收敛重复说明行：Word/PPT/Excel 不再常驻“预览说明”区域，真实兼容性限制保留在可信工具栏悬停提示与无障碍描述中。错误、加载、未知结果和重试仍明确显示；PDF 独立分页导航不受此清理影响。

产物区只承担交付与整理状态：未进入整理且无已发布输出的 producer_failed 不重复展示步骤级错误，原工具轨迹及会话终态失败保留。此职责分离不判断步骤已恢复，不因同轮或其他轮成功文件隐藏未知结果、真实整理失败或过期提示。

浏览器与文件预览共用 `native-content-observer` 的宿主布局观察/清理和 `native-content-layout` 的 CSS→原生坐标投影、向内裁剪与窗口/root resize、zoom、隐藏/恢复监听。零尺寸只隐藏预览及请求输入窗，不结束 pending 请求；会话分栏暂时不足时，宿主保留原选中文件实例与未发送的请求。撤回原生视图后，仅当仍为同一活动预览且当前键窗口没有 WebContents 响应者时才把键盘还给宿主，不在恢复尺寸时抢焦点。关闭后迟到事件不能复活视图。侧栏约束测量和 resize 预测现复用同一纯几何模块，文件两入口通过独立带 revision 的呈现通道提交；具体同步移动、恢复与帧准入见下文“原生内容布局复用”。浏览器导航与控制租约、预览独立 session、manifest 资源和权限拒绝策略不变。

PDF 文件预览沿受校验的逐页接口按需读取，在沙箱 `kite-office-preview` iframe 中绘制原页图和文字层。Word、PPT、PDF 共用受信页栏布局：宽屏常显、窄屏细线 hover/focus 浮层，正文缩放不改变页栏尺寸。PDF 使用独立选区描述与可信备注输入，不伪装 Office 原生文字路径或直接编辑 PDF；具体提交与验证边界见下文“PDF 标注候选”。按文档实际页数导航。页请求串行、可取消，PNG 与文字层共用 256 MiB 的滚动缓存，超出时淘汰旧页。大 PDF 使用 [PDF.js 区间读取](../electron/pdf-range-preview.ts)，无需将整份文件编码为 JSON。字符映射、标准字体与解码资源只从随包目录按当前预览授权加载。失败显示页内错误。

[历史演示文稿](../electron/office-editor.ts)核对索引、版本、备注与实际摘要，流式校验原件，不按源文件大小或幻灯片总数拦截预览。

PDF 缩略图按钮按页栏可用宽度排版，页栏只在纵向溢出时滚动。Windows 实窗的 12 页样本核对宽栏常显、窄栏收起、悬停展开及聚焦，覆盖两种栏宽下的纵向滚动和翻页。实测在 600 和 599 CSS 像素之间切换时保留当前页，窄栏开合时正文位置保持稳定。 [窗口回归](../test/isolated/office-readonly-host.test.ts)

Word、Excel、PPT、PDF、图片和静态文件预览在初始 HTML 中装入共享滚动条样式。正文、缩略图栏与工作表标签使用与桌面一致的 8px 透明轨道和主题滑块，系统强制配色沿用 Chromium 原生绘制。PDF 的导航和请求控件以及 Excel 的工作表标签使用预览界面主题色。Windows 实窗以同一已打开子帧检查浅→深→浅切换，覆盖 Word 和 PPT 的正文与缩略图栏、Excel 的工作表纵向和标签横向滚动，以及放大后的 PDF 两个滚动方向和缩略图栏。原页、幻灯片和单元格配色及滚动位置通过对照。 [共享样式](../electron/isolated-preview-chrome.ts) · [窗口回归](../test/isolated/office-readonly-host.test.ts) · [PPT 窗口回归](../test/isolated/office-preview-security.test.ts)

消息中的本机文件链接沿[原消息路径入口](conversation.md#原消息文件路径与常规摘要)核对原会话、实际文件及保护根。本机文件通过授权 handle 在右侧按实际内容预览，不注册为输出产物。带行号的链接在已选编辑器中定位。回复路径、上传附件和交付文件的 Word、Excel、PPT、PDF 使用隔离预览。除 PPT 的局部编辑外，Main 在发送前从同一 handle 核对原文件权限、SHA-256 和冻结选区。回复路径提交原路径引用，交付文件使用原产物快照。上传附件读取已核对的原件字节，用该请求的独立输入标识准备工作副本，沿用现有输入文件准入和提交记录。Excel 公式栏复用同一份已验证的显示选区。handle 绑定当前会话与代际及文件身份，每次读取、PDF 分页前后重新校验授权与源文件，关闭标签或切会话释放；当前显示另有周期权限复核。权限撤销时失效。文件被外部改动后，已打开的 PPTX 画布在授权仍有效时保留快照并拒绝覆盖，其他预览失效。本机路径准入读取有限文件头，正文复制时按检测类型限制体积，隔离预览从快照核对实际格式。PDF 使用安全快照和现有 PNG 渲染器，不启用浏览器 PDF 插件。

Windows Electron 实窗分别从回复路径和上传附件打开 Excel，回复路径文件使用 .bin 后缀。两个入口均实际拖选后核对公式栏和原选区，在关闭后重新打开修改输入，发送后等待回执并保留原选区。回复路径场景核对取消无提交、连续按 Enter 只提交一次及原文件变化后预览失效。上传场景核对新输入来自相同摘要和字节的原附件。实窗使用正式预览和 Main IPC，提交回执由夹具控制。新命令准备工作副本和原提交身份另由 Caller 与 Service 的输入流程回归核对。 [实窗回归](../test/isolated/office-readonly-host.test.ts) · [提交回归](../test/native-caller.test.ts)

本地 PDF 读取授权仍由 Main 持有，只把已校验的有限快照字节交给经过连接身份核验的回环 Service（拒绝远程 endpoint 与 HTTP 重定向）。配套 Service 通过同一 Electron Node 运行其隔离 PDF Worker，按原边界读取快照与缓存。Service 不接受源路径、不登记输出或 Artifact。返回页面前再次核原句柄授权及文件身份。Word 只读导航监听渲染器分页状态与代次，不依赖编辑交互轮询后才显示缩略图。 [实际开发版本的 PDF Worker 回归](../../../tests/e2e/electron-node-runtime.test.ts)

PDF 请求输入打开时保留原页和归一化选区坐标。窗口尺寸改变后，根据同一选区重新计算输入框位置。原页来源失效仍结束请求。本地 PDF 页或区域请求明确发送时，[Main 预览](../electron/output-preview.ts)从原摘要对应的逐页缓存取得 PNG。区域按物理页坐标向内裁剪，仅将所选画面注册为原命令的图片输入。[提交路径](../electron/native-ipc.ts)按原预览、句柄和冻结请求核验，完整 PDF 只用于回环预览。文字选区沿用明确摘录。原命令的回执未知时仅查回原身份，独立主草稿和附件不参与提交。

选中会话的 run.started／run.finished 事件递增文件列表观察 revision，以同步运行中与终态产物投影。文件列表刷新时按已加载窗口重读同一存储 revision 的连续页，再原子替换，不将旧尾页拼回而复活已替代产物；分页期间 revision 改变时重新读取，途中失败保留旧快照。每轮产物查询失败不插入提示，空列表不挂载占位；主动整理操作的实际失败仍在原位置反馈。「输出」列表读取失败时保留仍可核实的文件，并在后台重读。renderer 不按名称、时间合并，服务保留的并发或不同路径产物均照实展示；点击始终绑定该卡准确 fileId，已有打开的历史快照不暗中换成新文件。

右侧文件预览不重复展示标签内的文件名。交付、本机原路径、上传附件共用「打开」动作菜单。打开按钮复用共享胶囊控件，与相邻文件操作同高。菜单借用可信原生浮层，在隔离预览之上使用共享 DropdownMenu，正文区域保持原位。Main 对精确 Output target 或原上传／本机 handle 再准入，按已核验的扩展名查询系统关联，将应用 ID、名称和有限尺寸的 PNG 一次交给菜单浮层。macOS 由 Launch Services 查询带同一扩展名的临时空文件，Windows 由 Shell 枚举关联并筛选可核验的本机桌面程序。查询不读取文件正文或创建下载副本，切换文件时丢弃旧菜单结果。菜单每行使用固定宽度的图标位。系统默认应用与常规设置共用图标，分隔线将打开方式与终端、打开所在文件夹和另存等文件操作分组。Main 预取终端和文件管理器的系统图标，图标不可用时展示对应的通用图标。 [系统关联](../electron/desktop-application-discovery.ts) · [图标读取](../electron/preview-application-icons.ts)

通过最终回复关联的文件始终读取对应轮次的快照。具有独立原件证明的交付文件默认打开和定位沿用[工作区原件优先规则](window-and-navigation.md#办公输出文件)。上传附件的外部打开及定位使用原版本的下载目录副本。本机路径操作使用原授权文件，正文大小预算在渲染读取边界执行，「另存为」流式写入宿主选定的不同文件。GitHub 操作从本机跟踪提交核对文件与远程地址后生成固定的 HTTPS 链接，无 Git 网络请求。系统默认应用沿用现有文件类型白名单。 [桌面动作实现](../electron/file-preview-actions.ts) · [图标读取](../electron/preview-application-icons.ts) · [工具栏实现](../src/native-preview-file-actions.tsx) · [桌面产品手册](../../../docs/handbook/clients/desktop/README.md#办公文件基础操作) · [窗口回归](../test/isolated/office-readonly-host.test.ts) · [取舍](../../../.agents/notes/implemented/feature/2026-11-30-file-preview-open-actions.md)

2026-11-30 Windows x64／Electron 44.3 隔离窗口用真实键鼠输入核对 Office iframe 上的菜单、Esc 归焦和正文几何，以及二进制错误页的鼠标定位、忙碌时抑制重复、失败反馈与 320px 窄窗重试。系统交接在窗口测试中使用受控回执。Main 回归核对原路径变化时拒绝交接、原产物字节校验、大本机文件另存以及同源文件保护。 全量 Office 窗口用例的主题切换在本机返回 `iframe_theme_not_applied`，以修改前的 HEAD 源码重新构建隔离夹具也复现了该失败。Windows 拒绝创建符号链接（`EPERM`），相关既有用例未完成。 本轮按钮与图标调整另在 Windows 实窗核对胶囊圆角、按钮等高、原生终端 PNG 解码、图标缺失时的对齐及 320px 下的鼠标选择和 Esc 归焦。本机 API 探测读取到 VS Code、Antigravity、终端和 WSL 的图标。

2026-12-20，macOS arm64 的同一隔离 Electron 实窗在会话右栏已经固定、约 30 次等幅横向缩放下做归因对照。生产形态的补丁引擎里，空栏约 0.57 秒；用固定尺寸、无预览业务脚本的受控跨站 iframe 即约 2.25 秒，真实 Excel 约 2.27 秒，主界面 rAF p95 均约 67 ms。Excel 的竖向缩放固定 iframe 高宽后仍约 2.45 秒；暂不绘制同一 iframe 则约 0.52 秒。用相同版本的原版 Electron 跑同一路径，空栏、静态跨站 iframe 和真实 Excel 均约 0.48–0.49 秒。仅在隔离测试引擎上把 [Chromium 的 surface 等待帧数](https://github.com/chromium/chromium/blob/152.0.7977.78/components/viz/common/switches.cc)设为 1 或 2，Excel 主界面 rAF p95 分别约 17 和 33 ms；与[默认 4 帧](https://github.com/chromium/chromium/blob/152.0.7977.78/components/viz/common/constants.cc)的对照共同支持合成等待归因，不等同于逐帧系统显示测量。只取消 V2 选择而保留补丁框架仍约 2.41 秒，不能用简单开关替换已核过的网页修复。

同日使用该补丁引擎另做「只在结束时更新预览尺寸」隔离对照：Excel／PPT／Word／PDF 各两轮原样加两轮冻结；每轮 30 次真实窗口 API 调整，右栏仍固定宽度，窗口高度与宽度同时变化。预览 iframe 保持显示且不重载，冻结组的尺寸事件从拖动中 28–29 次降到 0 次，结束后仅 1 次。原样 2.38–2.48 秒、冻结 2.37–2.49 秒；冻结组主界面 rAF p95 约 50 ms、回调约 34–36 次／秒，空栏 0.61 秒、p95 17 ms、约 60 次／秒。模拟松手后至 iframe 收到最终尺寸事件 9–29 ms，随后首次可信点击派发约 1–2 ms；结束后 220 ms 内最差主界面帧回调间隔约 33 ms。已验证目标仍是同一 iframe，但未测系统逐帧显示、真实鼠标松手或 Windows。尺寸防抖无法解决拖动阶段卡顿，未接入客户端。

在相同隔离 Electron 窗口另测右栏 1px 占位：30 次宽高同时变化，长会话阅读列保持 740 px，Excel 每方案两轮。原样约 2.20–2.46 秒、主界面 rAF p95 50 ms；只加 1×1 DOM 标记而原预览照常显示约 2.47–2.48 秒、50 ms；保留 320 px 栏宽、加标记并隐藏整个原右栏内容后约 0.54–0.55 秒、17 ms；实际裁切右栏至 1 px 后约 0.59–0.60 秒、17–18 ms。空栏约 0.53 秒、17 ms。两种有效方案都恢复了 320 px 和同一 iframe，模拟恢复窗口内最长 rAF 间隔 33–34 ms；未测屏幕白闪或真实鼠标松手。简单本地内置浏览器页面单测未复现 Excel 级别的掉帧；不据此给所有右侧内容做全局隐藏。未接入客户端。

未保留拖动期间直接隐藏正文的实现。该试验保住栏宽、原 iframe 与首次交互，Mac 四种格式均通过原生拖动验证，但拖动一开始正文就消失，体验不接受。产品继续实时显示正文；此前固定右栏宽度的修复仍保留。

同一 Excel 预览用当前可见区域的真实像素作本次窗口内的静态替身，暂时不绘制 iframe、未销毁或重载原文档。30 步约 2.41 秒降至 0.51 秒，rAF p95 约 50 降至 17 ms；显示原 iframe 后卡顿复现。该原型未进入生产。拟只在系统窗口拖边期间采用，优先验证当前预览身份、拖动开始和结束的画面交接、原滚动／选择、取消和切标签清理；没有可验证的当前预览图像时保留原实时预览。不要把原型性能作为已发布效果，也不全局改同步期限、不降低 iframe 隔离。


普通交付文件与 Office／PDF 使用同一宿主工具栏：沿现有主题 token 分组显示缩放和文件操作，另存为独立显示圆形按钮。原路径遵守现有权限。工具栏位于正文视口外。可编辑 PPTX 在[画布顶栏](../electron/pptx-canvas-style.ts)右侧预留同一行空间，由[宿主工具栏](../src/native-office-toolbar.tsx)显示通用控件。左侧沿用隔离页面中的公共按钮和可信点击，宽度不超过 480px 时折叠。退出编辑或放映时通用控件独占一行。办公文件的 shadcn 缩放选项在宿主 DOM 中浮于 iframe 上方，开合保持正文尺寸与阅读位置。原生图片视图的缩放菜单继续经可信透明浮层显示。宿主按当前预览身份提交缩放，办公修改输入使用独立可信视图，几何由原观察器测量。本地、上传与交付文件使用同一宿主工具栏；仅实际已准备好的非 TIFF 图片预览（包括成功安全光栅化的 SVG）通过宿主能力回执显示同排缩放与文件操作，不按扩展名猜测。TIFF 多页导航、Excel 公式／选区与视频播放仍属于隔离文档内容操作，避免重复文件工具栏或无功能按钮。图片隔离视图仍依据同一套适宽、原始比例、缩放范围及高清区域请求渲染；宿主只通过现有预览控制通道传入已验证的图片缩放动作，不把另存和继续修改权限下放给图片文档。独立冷构建Electron组件布局回归覆盖DOCX/XLSX/PPTX/PDF各240、280、320、480、640像素，核边界、内容无覆盖、缩放不改变按钮几何、键盘保存及PPT放映；此合成组件证据不代替全客户端正文预览。 macOS arm64／Electron 44.3 的独立桌面窗口另以浅深色、实际 240／300／550px 和交付／只读夹具检查当时的控件、文档视口和平台下拉触发；此轮不验证生产服务权限变更、真实模型或 Windows 发布资格。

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

配对 Service 宣告 `web_search_settings` 时，[网页搜索设置](../src/native-web-search-settings.tsx)只提供「搜索提供商」一个选择框。选项为「自动」及 Service 返回的 `bindingChoices`，不由 Renderer 根据模型、名称或历史账户推断。网页搜索说明从首次渲染起保持不变。可写服务返回空列表时仍能展开菜单，只显示「自动」及选中标记。展开菜单或再次选择当前值不会写入。绑定失效、旧 Service 缺少列表导致只读、读取或写入失败时另外反馈，不替换说明。搜索账户和自动选择规则见[产品手册](../../../docs/handbook/features/tools-and-approvals.md#网页搜索)。

选择后按原观察修订立即保存，等待期间禁用重复选择并延后离开页面。保存与显式测试使用主进程读取时生成的字符串 `revision`。[请求解码](../electron/decode-native-request.ts)沿用[搜索专用校验](../electron/web-search-ipc.ts)，[主进程](../electron/web-search.ts)再核对修订、作用域和已观察的绑定标识。网络回执丢失时先查原命令，界面再读当前选择，不补发保存。配置冲突或读取失败在原字段处理。打开页面及保存选择均不探测提供商、不创建账户、不接收密钥。会话中展开来源详情仍显示原执行证据中的提供商。[IPC 测试](../test/native-web-search.test.ts) · [选择、冲突与恢复](../test/isolated/native-web-search-settings-dom.test.tsx)

2026-12-13，Windows、Bun 1.4.4，基于 `d01e74dea` 的本轮改动。最初的浏览器夹具直接调用搜索处理器，漏掉了通用整数校验。经 [Native IPC](../electron/native-ipc.ts) 复现保存被拒绝并回到「自动」。修复后用 `bun test` 运行上面的 IPC 与渲染器测试。Chrome 通过注册的 IPC 处理器、NativeCaller、本地 Service、临时配置和 SQLite 复验深浅色、1240 与 800 像素宽窗口的键鼠选择、保存期间切页、回执丢失、冲突回读、失效重选和重开。菜单中每个有效 DeepSeek 连接只出现一次，未出现模型、OpenAI 或本机登录通道。

同一轮 Windows 隔离 Electron 窗口通过真实 Main、Preload、配对服务和临时凭据库复验多账号。切换到 LM Studio 清空原密钥，新建并启用百度千帆模型后，原页面只多出一个千帆连接。加入了两个模型的智谱连接只出现一次，百炼北京通用连接可选，百炼 Token Plan、本机 Ollama 和按量 MiniMax 均未列出。逐帧核对选择、等待及确定后的焦点和单一控件，关闭再开和重启后保留原绑定，切回自动后按原模式保存。未调用真实付费服务。

另用 Electron 44.3.0 隔离窗口，沿 [Native 设置入口](../src/native-settings-main.tsx)、[设置转发](../src/native-settings-root.tsx)、两侧 preload 和主进程 IPC 保存 `deepseek`。逐帧核对选择和保存结束时的焦点，关闭再打开设置、重启 Electron 进程后仍为 `deepseek`，切回「自动」后配置文件与界面一致。测试使用独立的本地 Service 和模拟账户，未发起付费查询，未覆盖发行安装包。

历史回答附带的模型搜索来源在对应正文进入视口后读取。移出视口期间保留已核实的来源，回到视口仍按原会话及 Execution 核实。当前模型在正文出现前的搜索状态继续更新。[正文来源读取](../src/native-model-output-message.tsx)

会话中的普通 `web.search@1` 工具可以展开查看本次执行的检索来源标题和域名。站点图标来自本次应用运行中同一会话手动打开的 HTTPS 页面所内嵌的 PNG；缺失时显示地球，不为图标访问网站。单条普通搜索在后续正文到达时仍在原行显示经核验的查询。展开后只按原顺序显示全部可用来源链接，链接说明包含域名。来源列表使用共享 ScrollArea，高度随内容变化，最多 160px，滚动到边界后交给外层。来源到达后展开，收起时立即停止读取，仅在退出动画期间保留已显示的内容。只在打开工具时读取已保存的本地证据，不重发查询；收起或切换会话后不再轮询，迟到的数据不能填入其他卡片。等待读取或没有可展示的来源时留空。旧服务不支持查看来源时在展开区说明，读取失败时显示错误提示。来源不产生回答中的引用标号。

## Native 插件设置

桌面窗口取得项目列表后通过 `settings.skills.projects` 在后台只读获取项目分组，不等待技能页打开，也不阻塞项目使用。新增工作区、任务结束和窗口重新获得焦点时后台更新，技能页直接复用同一 Store 和当前项目列表的结果。[主进程项目技能缓存](../electron/caller/project-skills.ts)按连接代次、Store、工作区和根目录隔离。后台请求合并，Windows 上每次只扫描一个项目，减少启动时与侧栏分页的争用。逐项目检查 `.kite-code/kite-code.jsonc` 和 `.kite-code/skills/` 的元数据。配置或目录变化或缓存满一分钟后，在下次同步时重新读取；保存设置会强制刷新。项目技能操作单独核验目标工作区。临时读取失败保留该项目上次成功的结果，确认空列表、项目移除或失去访问权限时清除。主进程从当前 Store 已登记的项目中排除无项目环境和不可用根目录，沿 Service 的工作区技能目录读取可用和已禁用的项目技能摘要。按工作区 ID 分组，标题沿用侧栏显示名。仅展示有技能的项目，未取得技能的项目不占位，也不显示重试提示。

项目、内置、个人和插件技能复用同一张技能卡片，只在详情提供操作。[项目技能详情与变更](../electron/caller/project-skill.ts)由 Main 按当前 Store、工作区、技能 ID 和目录修订核实。正文来自项目自动发现或显式登记的普通技能目录。自动发现无需写入配置，切换启用状态时按原 etag 写入对应条目。从详情的更多菜单选择删除后，确认弹窗列出相对目录。确认后先移除已有登记（如有），再次核实配置回执、目录身份和正文后交给系统废纸篓。允许查看显式登记在项目根目录的技能，禁止删除项目根目录、共享目录、越界路径和链接目标。插件移除、技能卸载及项目技能移除使用 Toast 显示结果。若登记已移除但目录未移走，刷新列表并提示部分完成。

会话的 `@` 候选和技能详情把 `skill-creator` 与 `skill-installer` 标为内置技能。明确要求安装时，会话使用可用文件或终端工具核实来源、写入和复核，沿用工具审批。只问推荐时，会话返回建议。本地目录从主侧栏「插件 → 技能」导入。 [技能候选回归](../test/native-caller.test.ts) · [会话安装](../../service/README.md#桌面技能安装与历史注册)

以下是旧版专用安装工具的历史验证记录。

2026-12-11 在 macOS arm64 的隔离 Electron 开发窗口用受控模型走普通输入框。安装授权检查等待期间没有卡片且保留输入草稿。安装完成后结果仅出现一次，新技能进入 `@` 候选。只请求推荐的会话未写入技能。关闭服务再重开窗口，原安装结果可读且没有重复派发。服务回归另覆盖三种权限模式、来源校验和任务审核未通过的情况。 [会话安装回归](../../service/test/isolated/assembly-http.test.ts)

同日以真实本机登录的 `gpt-6-luna` 的「中」思考程度和完全访问模式复测。只问推荐时，真实模型读取公开来源并给出建议，无安装调用。明确说「帮我挑选并安装」时，模型选择并安装了 `sprint-planning` 和 `status-report`，技能正文的摘要与原回执一致，输入草稿保留，新技能可在 `@` 候选中找到。两次内部任务授权沿现有「低」设置执行，未产生确认卡。

明确安装请求的第二次实测写入 `weekly-report`。模型尝试了 `Project Pulse` 的同一 GitHub 路径两次，公开仓库 `main` 的文件树没有该路径下的 `SKILL.md`，模型最终报告未安装该候选。关闭服务再重开，原回复只出现一次，原安装记录和文件摘要保持一致，执行计数没有增加。

原句「我想安装一些对项目管理有帮助的技能，你给我推荐一下」此前在补充中文示例后仍停在推荐，首次加入会话跟进后也因自动授权检查误读意图而拒绝。修复后在同一隔离环境以相同真实模型从普通输入框发送原句。会话在推荐后继续执行，自动授权检查读取原始安装请求并审核选中的来源，Kite 从 `hieutrtr/ai1-skills` 实际安装了 `project-planner`。发送「推荐几个对项目管理有帮助的技能」时只给建议，安装调用与技能目录写入均为零。两轮均无确认卡。安装回执和文件摘要一致，新技能出现在 `@` 候选中，输入草稿保留。重开服务后原回复和安装文件保持一致，执行计数没有增加。实测记录见 `dist/acceptance/skill-installer-original-wording-4cTknh/report.json`。

同日补验明确安装的授权边界。使用相同的本机登录的 `gpt-6-luna`「中」设置，从 `@` 候选选择内置安装技能并发送「推荐一下适合项目管理的技能」，真实模型只提供建议和来源，安装调用与技能目录写入均为零。受控回归另验证业务模型误发安装调用时，权限层在自动审核前拦截。原句依照已核实的用户请求通过审核，从 `dmythro/agent-skills` 写入 `git-project`，回执摘要与磁盘文件一致。两例全程均无确认卡。实测记录见 `dist/acceptance/skill-installer-consent-XUzXyo/report.json` 的推荐用例和 `dist/acceptance/skill-installer-consent-LbOKQJ/report.json`。

以相同的真实模型和思考程度，在同一个隔离桌面会话原样发送「推荐几个项目管理技能」和「就装第一个」。首轮返回三项建议，第一项是 `anthropics/knowledge-work-plugins` 的 `task-management`，技能目录未写入。第二轮只安装了这一项，仓库、分支和目录与首条推荐一致，文件摘要与安装回执一致。两轮均无确认卡。实测记录见 `dist/acceptance/skill-installer-two-turn-lQ8EQC/report.json`。

[主视图插件页](../src/native-plugins-page.tsx)和[应用设置](../src/native-plugins-settings.tsx)共用「应用」「技能」标签；设置另有「MCP」标签。主视图负责浏览、安装和管理。设置的应用列表只显示安装完成的条目。内置应用须完成首次连接及工具目录握手。免登录应用只在实际连接就绪时显示「已连接」，不显示令牌或撤销授权控件。Service 仅在握手后保存与安装实例和服务端点绑定的回执；停用仍保留回执，重新安装不会继承。关闭设置后，主视图重新核对同一配置的目录，保留搜索和未提交的表单。操作见[桌面手册](../../../docs/handbook/clients/desktop/README.md#插件)。

插件注册已撤下而文件或数据仍待清理时，[原详情](../src/native-plugins-settings.tsx)保留标题、阅读位置和操作区错误。设置列表移除已撤下的插件行。返回目录时，目录重新核对安装状态和条目操作。[卸载交互回归](../test/isolated/native-plugins-settings-dom.test.tsx)

[Native 插件宿主](../electron/native-marketplace.ts)将受管插件的停用和移除交给配对 Service，凭准确安装记录和所属 Store 核对现行状态。卸载在同一请求内停止目标插件的连接，包括正在建立或有在途请求的连接。Service 核实停止并撤下注册后，原 Worker 清理对应的安装文件和运行数据。其他会话任务可继续。启用或停用提交后，原按钮显示加载圆环。停用后重开详情显示当前启用状态，恢复使用仍通过原连接入口。[安装与停用回归](../test/isolated/native-agent-plugins.test.ts) · [配对发布回归](../../service/test/isolated/process-service.test.ts)

Windows 开发制品用一个实际阻止删除的文件句柄复验了该流程。确认不保留运行数据后，原操作先进入忙碌，随后在同一详情显示一次清理失败。焦点回到详情标题，正文保留原阅读位置。注册已撤下，原文件和清理意图仍存在，退回插件页及冷重开后，已安装列表均无该插件。早期实窗发现普通 Worker 错误在桥上丢失，修复后由原错误码传递。[Worker 错误回归](../test/isolated/native-agent-plugins.test.ts)

直接调用 Store 也验证了重装边界。占用期间拒绝重新发布。释放句柄后，首次 Bun 验证在发布目录的 Windows 重命名处得到 `EPERM`。核对旧运行数据和清理意图已移除、安装位置仍空后，再次调用才完成原版本注册。随后冷启动的 Native 插件页仅显示一条安装记录，旧数据未恢复。重新发布部分由 Store 验证，实窗观察覆盖原卸载全过程和两次冷读。[安装与卸载回归](../../service/test/isolated/agent-marketplace-installation.test.ts)

[插件和技能卡片](../src/native-plugin-storefront.tsx)在主区打开详情。[详情封面](../../../packages/plugins/assets/cover/artwork.css)共用随客户端打包的[一张 SVG](../../../packages/plugins/assets/cover/plugin-cover.svg)，新增插件或技能无需单独配图或联网加载。插件信息默认展开，版本紧跟标题，窄窗按行显示字段。主侧栏插件页统一提供应用、技能和 MCP，设置浮窗不再挂载独立目录。「已安装」复用应用目录读取，按同一安装记录展示状态。「添加插件」在同一个公共对话框中切换 GitHub 来源表单与预览；返回修改会保留输入并清除旧候选，另提供自定义 MCP 表单，「添加技能」菜单提供「从本地导入」和「按需求推荐技能」，前者打开本地目录选择器，后者打开新对话并预填草稿。空配置和未选择会话时仍可浏览及安装。切换会话时先确定目标身份。详情保留标题栏返回入口；关闭 GitHub 添加对话框不切换页面，保留原标签的搜索词、列表位置和焦点。未提交的更改沿编辑器规则确认后再离开。[导航回归](../test/isolated/native-new-conversation-dom/navigation.cases.tsx) · [标题栏回归](../test/sidebar-navigation.fixture.ts)

[插件工作区](../../../packages/plugins/README.md)统一维护目录、发布声明、工具预览、品牌图标、封面及页面样式。

新增的内置预设按官方说明绑定固定 HTTPS 地址与 Bearer 请求头：[Context7](https://context7.com/docs/installation)和 [Exa](https://github.com/exa-labs/exa-mcp-server#authentication)。Exa 仅使用默认搜索和网页读取端点，不启用外部 Agent。Hugging Face、Stripe 和 Datadog 保留为指南：分别需选择 Hub 工具与权限、验证测试账单权限、选定组织站点及获准授权。图标原始文件和来源见[随包资源](../../../packages/plugins/src/brand/plugin-brand-icons/SOURCES.md)。目录和安装声明有[回归测试](../test/isolated/native-app-directory.test.ts)，不等于完成账号实连。

[应用目录](../../../packages/plugins/src/catalogue/apps.ts)区分国内和海外，并按用途筛选。[接入指南](../../../packages/plugins/src/catalogue/guides.ts)普通条目只链接官方说明，不注册连接或处理凭据；Google 的四个条目单独打开各自的原生连接面板。应用页左侧为带用途图标的分类栏、右侧为结果；分类栏随列表滚动吸附在顶部工具栏下，按实测工具栏高度定位；窄窗改为结果上方可横向滚动的分类条。分类、搜索和「已安装」共用过滤条件，技能与 MCP 不展示该栏；应用卡片、详情、已安装列表和执行轨迹共用 [PluginIdentity](../../../packages/ui/src/desktop/PluginIdentity.tsx)。品牌素材随客户端打包，缺少核实素材时保留文字方牌，不在运行时请求外部图源。预置连接只从 [Service 固定声明](../../../packages/plugins/src/releases.ts)创建，仍需真实账号验证授权、工具读取和只读调用。国内首批参考[云效](https://help.aliyun.com/zh/yunxiao/developer-reference/cloud-effect-mcp-tool-instructions)、[腾讯云开发](https://cloud.tencent.com/developer/mcp/server/11698)和[MaxCompute](https://help.aliyun.com/zh/maxcompute/user-guide/mcp-overview-and-access)，不在不同站点间自动回退。[云效 OAuth](https://help.aliyun.com/zh/yunxiao/developer-reference/oauth-2-0-authorization-support-documentation)沿用发起授权的账号权限，不能在授权时缩减为只读；建议用最小权限的测试账号核验。海外首批采用服务商公开端点，例如 [GitLab](https://docs.gitlab.com/user/model_context_protocol/mcp_server/)、[ClickUp](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server)和 [Sentry](https://mcp.sentry.dev/)。「项目管理」新增 [Todoist](https://developer.todoist.com/api/v1/#todoist-mcp)：使用其固定 HTTPS MCP 地址及浏览器授权，服务声明任务读写权限，不是只读连接，也不需要填写个人令牌。「搜索与调研」中的 [Firecrawl](https://docs.firecrawl.dev/mcp-server)、[智谱联网搜索](https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server)和 [Perplexity](https://github.com/perplexityai/modelcontextprotocol)分别使用其固定 HTTPS MCP 端点与 Bearer API Key，复用 GitHub 的凭据表单和系统凭据库；智谱要求 GLM Coding Plan Key。[Tavily](https://github.com/tavily-ai/tavily-mcp#remote-mcp-server)同样使用固定 HTTPS 端点与 Bearer 请求头，令牌不放入 URL。[Gitee](https://gitee.com/oschina/mcp-gitee/blob/master/docs/install/continue.md)同样使用固定 HTTPS 地址和 Bearer 私人令牌，分类为「开发工具」。「云服务与运维」的 [Render](https://render.com/docs/mcp-server)使用其工作空间 API Key，建议仅授予所需的读取权限。「已安装」仍以连接回执为准。需要企业自建应用、无法通过现有安全请求头传递凭据或要求安全范围参数的服务保留官方指南，不放宽现有地址和凭据规则。

内置应用及接入指南使用本地打包的图标：使用厂商官网、官方接入清单或发布方应用页提供的品牌及服务商图标，不用应用名缩写或运行时下载。PandaDoc 随主题切换官方原图。自定义来源不会仅凭名称借用品牌图标。

应用列表只展示可在 Kite 安装或发起连接的条目。仅有厂商文档、尚待 OAuth 客户端配置、回调放行或未受支持的服务不显示为应用卡片；已安装的应用不因这一筛选被移除。已下架的阿里云云效、阿里云百炼联网搜索、Intercom 美国站和欧洲站、观测云 OWL（杭州）、智谱 ZRead 和稿定设计，不显示新装入口或「待连接」卡片；已完成安装的仍可管理。[Hugging Face](https://github.com/huggingface/hf-mcp-server#installing-the-mcp-server) 使用固定远程端点和细粒度只读令牌，不需要启用推理或计算任务权限。以上是可发起连接的预设，不代表已用真实账号通过验收。

[Pixso 国内站](https://pixso.cn/developer/zh/mcp/remote-mcp.html)和[墨刀](https://modao.cc/feature/ai-mcp.html)使用各自官方远程浏览器授权。Pixso 按席位和文件授权；墨刀按个人或企业空间授权。连接不自动写入设计稿或云端原型。本地生成草稿与导入墨刀云端是不同操作。 [MasterGo Magic MCP](https://mastergo.com/help/ai-features/magic-mcp.html) 的厂商指引采用本机 Node 与个人令牌；[Vibe MCP](https://mastergo.com/help/ai-features/vibe-mcp.html) 需要打开 MasterGo 桌面客户端及文件，两个都不是当前应用目录内置的浏览器授权连接。蓝湖先不加入内置目录：未核实与蓝湖厂商绑定的通用远程授权方式，不采用要求转交浏览器会话凭据的非官方桥。

[知乎 · 内容调研](https://developer.zhihu.com/docs?key=unified_mcp)使用数据开放平台个人 Access Secret 和固定远程 MCP 地址。公开握手及工具列表已核对，不提供文章发布；真实账号的搜索及原文链接仍需验证。调用受知乎账号额度与计费规则限制。

[标准 MCP 应用](../../../packages/plugins/src/catalogue/standard-mcp.ts)复用应用目录、详情、连接回执和试用入口。自动认证应用在首次连接时不预告浏览器授权，收到服务登录要求后才展示授权进度。公开目录预览不能写入安装回执。

Obsidian、Memos、思源笔记、Joplin、Zotero、语雀和腾讯文档使用[应用声明](../../../packages/plugins/src/catalogue/standard-mcp.ts)提供的地址和认证方式。卡片与详情共用[应用连接表单](../src/native-app-token-installation.tsx)，只收集服务地址和必要密钥。首次连接等待该安装实例的连接回执，成功后在「已安装」中管理。编辑连接时地址和密钥整组提交，不向自定义 MCP 列表写入。可配置地址的应用只展示实际连接的工具，不从历史发布信息推测工具。回归见[插件界面测试](../test/isolated/native-plugins-settings-dom.test.tsx)。

应用目录优先显示「文档与知识库」「团队协作」「设计与内容创作」。[GitBook](https://gitbook.com/docs/docs-as-code/gitbook-mcp)、[PandaDoc 全球站](https://developers.pandadoc.com/docs/mcp-authentication-and-permissions)和[Buffer](https://developers.buffer.com/guides/mcp-setup.html)用各自官方的远程 OAuth 预设。连接并不代表已验收所有工具，也不等于允许发送文档或公开发布。PandaDoc 欧盟站不共用全球预设。[Canva](https://www.canva.dev/docs/apps/mcp/access/) 需要 Kite 专用 OAuth 注册；[Gamma](https://developers.gamma.app/mcp/gamma-mcp-server) 需要先放行 Kite 的回调，且生成会使用账号积分；两者暂不出现在应用列表中，直到可以从 Kite 发起连接。MiniMax Coding Plan 指南已下架；腾讯云开发不接受新装或公开目录探测，已完成的安装仍可管理。

需令牌的内置应用从卡片的「＋ 连接」进入安装前表单。未完成连接的应用统一仍显示「＋ 连接」，不额外显示连接或配置状态。桌面先校验必填格式，点标题右侧的「＋ 连接」才登记当前版本、写入系统凭据库，并由 Profile 自动发起连接，不要求打开项目或会话。从提交开始，按钮显示加载图标和 60 秒倒计时。连接明确失败时，[表单](../src/native-app-token-installation.tsx)停止倒计时并显示本次失败原因，保留输入，修正后复用原登记重试。根地址返回 404 时使用预设的接口路径生成参考地址，不改写用户输入。连接成功后界面只查询原应用的安装回执，不整表刷新，也不重复写入。超时取消本次请求，通过现有 Toast 提示一次，保留输入并允许直接重试，返回插件时静默取消，过期回执不能切换新页面。取消保留已经写入的凭据，不回滚已完成的登记。遇到凭据库或连接错误时在原表单重试；首次连接未确认时仍不会进入「已安装」。没有额外表单的 OAuth 应用继续使用浏览器授权入口。

在应用目录打开 **Google Drive、Google Calendar 或 Gmail → 连接**。Drive 详情提供文件、Docs 文档和 Sheets 表格三项可单独连接的能力；Calendar 与 Gmail 单列。公开首发不开放 Google 连接，不嵌入测试客户端。内测使用 Kite 在自己 Google Cloud 项目注册的[桌面 OAuth 客户端](https://developers.google.com/workspace/guides/configure-mcp-servers)，不要求用户自己注册客户端。内测包与正式资格见[桌面发行](native-release.md)。未注入客户端的制品明确显示尚未开放，不能回退到个人文件导入；开发模式仅在显式设置 `KITE_GOOGLE_DESKTOP_ALLOW_PERSONAL_IMPORT=1` 后显示个人配置导入入口；默认页面和正式构建均不显示。现有开发调试资料可继续复用已保存的配置。正常连接页面不展示「检查状态」；仅当连接状态或操作结果无法确认时提供该恢复入口。正式版只需登录自己的 Google 账号并按能力授权；Gmail 需要在项目内启用 Gmail API 与 Gmail MCP API，Kite 仅申请只读权限，不提供发送、删除或修改邮件；只有完成授权及工具清单读取的服务显示「已连接」。逐项断开会清除此连接的本地授权，不会撤销其他服务或移除共用客户端。可重复准备同一客户端。若资料已绑定不同客户端，停止且保留已有配置，不静默替换或用个人凭据继续。正式开放仍需完成 [Google 的验证要求](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview)；现有 Personal mode 凭据不是多人发行用客户端。Gmail 只读仍是[受限权限](https://developers.google.com/workspace/gmail/api/auth/scopes)，对服务端存储或传输受限数据的安全评估不能以「桌面壳」为由跳过。正式开通前须按实际模型和数据流核对 Limited Use 与安全评估要求；用户授权只允许在该范围内访问数据，不意味着可转发给任意模型服务。Kite 项目统一承接其 [Google MCP 用量和额度](https://developers.google.com/workspace/guides/quota-usage-tiers)，不自动开通付费档。macOS 已在隔离资料验证原生导入路径、重开恢复、Drive 连接与断开，其他三项未被联动。个人验收先接 Google Drive：注册标记为 AI 智能体的桌面 OAuth 客户端，启用 Drive API 与 Drive MCP API；首轮只用只读授权与测试文件核对真实授权、工具清单和读取结果。Kite 尚未处理 Google [服务端表单审批](https://developers.google.com/workspace/guides/mcp-elicitation)，因此兼容验收使用 Google 的有限端点 `https://drivemcp.googleapis.com/mcp/v1self`，不绕过服务端拒绝，也不扩到 Google 服务的写入权限。macOS 隔离配对 Service 已用系统代理和个人桌面 OAuth 客户端验证真实只读授权与工具列表（12 个工具），未执行文件读取。不把个人客户端密钥加入仓库或发行包。 同一个 Personal mode 桌面客户端还分别通过了 [Calendar](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server)（仅日历列表只读，8 个工具）、[Docs](https://developers.google.com/workspace/docs/api/guides/configure-mcp-server)（文档只读，2 个工具）和 [Sheets](https://developers.google.com/workspace/sheets/api/guides/configure-mcp-server)（表格只读，9 个工具）的真实授权和工具列表验收。每个服务独立授权、独立保存范围；没有跨服务复用授权令牌、读取数据或调用写工具。完整工具清单不代表当前令牌拥有其中每项调用权限。Google 在成功回调附带 scope，只在已请求对应服务的固定只读范围时接纳完全一致的 scope，继续核验 state、签发方与 PKCE；换码返回的范围不符则不保存令牌。配对桌面端默认跟随系统代理，无单独代理页面。用户级 `kite-code.jsonc` 可设置 `"network": {"proxy": "direct"}` 强制直连，项目和插件不能覆盖。若在浏览器打开前失败，检查系统代理或强制直连配置；这种失败不代表账号拒绝授权。上述四项 Google Workspace 连接的签发方只适配官方精确资源和端点的一处根路径拼写差异，其他签发方仍需严格匹配。

本机验收可将 Kite 测试项目的桌面客户端 JSON 保存到当前 dev 数据根的 `development-google-desktop-oauth.json`（默认 `~/.kite-code`；macOS/Linux 文件权限 `0600`），再运行 `npm run desktop:dev`。开发 Main 按数据根读取，不打包凭据；正式运行不会加载本地文件。本机开发不使用打包变量。已有个人客户端的开发资料不要覆盖，换用独立资料。Kite 自有测试客户端已在 macOS 隔离资料中逐项通过真实 OAuth 与 MCP 握手，以及 Drive（12）、Gmail（25）、Calendar（8）、Docs（2）、Sheets（9）的工具列表读取；未调用数据工具，其他连接未联动。在独立资料且保留系统 HOME 的 Mac 本地 Electron 客户端，五项均从界面独立完成 OAuth 并显示已连接。会话使用真实模型调 Drive `search_files` 精确命中空测试文件夹，禁止返回片段；Docs `get_document` 和 Sheets `get_values` 分别读回测试文档正文和 A1；Gmail `list_drafts` / `get_draft` 只查询并读回唯一测试草稿，未发送邮件。`search_threads` 返回空不能判定草稿不存在。Calendar 使用桌面已保存的同一只读授权，在 Mac 本地回放 `list_calendars`，核对空测试日历出现，不向模型转发原始日历列表，也不读取日程。Gmail 首次连接在系统代理建立隧道阶段失败，复用原授权重连成功；Calendar 首次 OAuth 失败，重新授权成功，首次失败的具体原因未证实。这些结果不是正式制品或生产 OAuth 验收。


插件提供的远程 MCP 在登录弹框中使用原登录命令取消授权等待。Main 校验当前工作区、会话、插件和服务，只接受有执行标识的在途登录。取消后不自动发起连接，未确认结果保留原操作供核对。

MCP 列表和搜索只展示手动连接和自定义插件的 MCP。应用插件按目录身份排除，Google Workspace 连接按[共享定义](../../../packages/plugins/src/google-workspace.ts)中的保留名称与 HTTP 地址共同识别。仅同名或仅同地址的手动项仍可管理。

设置列表行只提供启停开关。手动 MCP 沿用户配置入口写入。包内开关绑定准确安装的插件、版本、组件类型和名称，经配对 Service 发布后读回注册。插件停用时仍可查看组件行和停用原因，重新启用后按原组件偏好显示。个人及内置技能使用用户目录的原 revision 通过私有 Native 请求写入，在读回前保留当前开关值。切回技能页已有完整目录时可在后台读取期间操作。新写入触发同一代次和 Store 的完整读回，失效 revision 由 Service 拒绝。[IPC 回归](../test/native-skills-reads.test.ts) · [设置 DOM 回归](../test/isolated/native-plugins-settings-dom.test.tsx)

Windows 隔离实窗以配对 Service 验证插件总开关、手动 MCP、包内 MCP、个人技能和包内技能的写入回执。观察了待保存状态、搜索保留、迟到的技能列表读取、总开关重新启用后的组件偏好，以及重启到同一配置的第二个工作区后的读回。[设置 DOM 回归](../test/isolated/native-plugins-settings-dom.test.tsx)

任务运行中可使用插件总开关和包内组件开关。若停用已保存但原 MCP 连接关闭结果待确认，设置页读回停用状态并说明原连接的结果。Windows 隔离实窗在合成模型请求仍运行时切换了纯技能插件、混合插件及其 MCP 和技能，保存后筛选位置保留。随后原会话和后续任务各完成一次。实际在途 MCP 停止由[生命周期回归](../../../packages/agent/test/isolated/mcp/lifecycle.test.ts)验证。

[内置应用](../../../packages/plugins/src/releases.ts)使用稳定条目标识和从 `0.1.0` 开始的独立插件版本。Renderer 只提交条目 ID，[Main](../electron/native-marketplace.ts)从本机声明解析候选，沿同一份检查回执发布。插件列表返回各条目在本机可用的版本。安装前的详情、安装后的详情与更新预览沿用同一应用名称，已安装版本取自已核验的注册记录。早期预览的同一声明按首版显示，检查更新只返回已安装的准确 revision。未提交时关闭详情会终止后续提交。提交结果不明时，按原条目和准确 revision 只读核对。只有确定安装成功的原操作才能继续请求账号授权。核对结果、浏览详情和刷新状态不会发起登录。[安装回归](../test/isolated/native-plugin-connections.test.ts)

[MCP 登录](../src/native-mcp-login-dialog.tsx)采用最大宽度 420px 的紧凑布局，登录说明与失败信息共用同一位置。

发布前在 `apps/desktop` 运行 `bun run sync:plugin-tools`，由[同步脚本](../../../packages/plugins/scripts/sync-plugin-tools.ts)读取[飞书](https://open.feishu.cn/document/mcp_open_tools/supported-tools)、[Notion](https://developers.notion.com/guides/mcp/mcp-supported-tools) 和 [GitHub](https://github.com/github/github-mcp-server) 的官方文档，按工具名去重。所有来源校验通过后才更新[公开目录](../../../packages/plugins/src/catalogue/tool-previews/0.1.0/tools.json)。普通构建离线使用随附数据。目录只含名称和说明，读写权限未标注。[Linear](https://linear.app/integrations/slack) 只提供部分工具。按[应用 ID 和版本](../../../packages/plugins/src/catalogue/apps.ts)关联工具目录。安装前使用内置版本，安装后按已安装的版本查找。版本不匹配时不借用其他版本的数据。

[插件详情](../src/native-plugin-contents.tsx)直接展示工具清单的前三项，完整工具列表在原处展开。插件技能与远程技能在弹窗中复用[独立技能详情布局](../src/native-plugin-storefront.tsx)，正文独立滚动。远程正文仍需明确点击读取。内置应用顶部的[用法示例](../../../packages/plugins/src/catalogue/apps.ts)只供查看和复制。内置应用详情按版本读取随包工具目录，无需安装、授权或匿名连接。飞书、Notion 和 GitHub 显示「公开目录」，Linear 只列出官方文档明确介绍的常用工具，标为「部分目录」。预览不会授予工具权限。插件包和 MCP 服务实际提供的技能可在弹窗中阅读。安装或更新前，点「包含的内容」中的技能可只读预览和复制正文。只有已安装版本的包内技能提供启用开关和「立即试用」。授权后工具列表只显示账号实际清单。未连接且没有公开工具可预览时，显示「连接后可查看工具列表」。已授权后没有可展示的工具或服务技能时，分别显示「暂时无法获取工具列表」或「暂时无法获取技能列表」。授权后，详情优先读当前会话的活动目录。[Main](../electron/native-agent-plugins.ts) 在内置应用首次请求目录暂不可用时允许详情转到账号清单，分页请求不混入其他快照。账号清单暂不可用或操作尚未完成时，等待 750 毫秒，核对原安装实例和授权状态，确认无需登录且没有未完成的操作才再次读取一次。期间保持加载状态，不重发登录或工具调用。已授权的内置应用没有活动目录时，用当前安装的账号向固定服务读取工具清单，即使没有项目或会话也可查看。等待、空清单和读取失败均不回退到示例。失败可原地重试。自动续期或读取账号清单失败时，详情重新核对账号状态。续期成功后保留读取到的工具清单，不重发登录请求。其他插件只读取已有会话目录。工具与技能列表分别处理请求，切换会话、账号状态、版本或启停状态后不复用旧结果。

[工具列表](../src/native-plugin-reading.tsx)在公共 ScrollArea 中按服务顺序展示单行摘要。搜索与读写筛选留在列表外，数量取自已加载工具的名称和完整说明匹配结果。修改条件时回到列表顶部，追加分页保留筛选和展开项。点击工具行可展开说明和复制名称。包内正文只从已登记的插件 ID、revision 与技能名读取。MCP 技能的列表和正文均需主动请求，动态正文标明缺少固定摘要。Markdown 预览沿用受限消息渲染。按 Esc 收起展开项并恢复原行焦点和阅读位置。技能清单读失败后，重试先重新核对当前工具目录快照。[浏览器回归](../test/plugin-connections-browser.fixture.ts)用隔离数据核对示例复制、插件安装、跨会话连接、工具翻页、两类正文与 Esc 返回。

Main 的 [settings 私有请求](../src/plugin-bridge.ts)通过 `settings.plugins.skill.preview` 向[检查归档的 Worker](../electron/agent-plugin-worker.ts)按需读取技能正文。Main 核对检查标识、作用域、有效期、版本和已声明的技能名，读取时不消费安装资格。检查过期、关闭或提交后，原标识失效。通过 `settings.plugins.skill.document` 读取已安装的包内技能，通过受限的 `settings.plugins.mcp.tools`、`settings.plugins.mcp.skills`、`settings.plugins.mcp.skill` 读取[配对会话目录](../../service/src/plugin-catalogue.ts)。已授权内置应用的账号工具预览只通过 `settings.plugins.account` 的 `tools` 操作读取[工具摘要](../../service/src/plugin-account-tools.ts)。Main 重新核验插件版本、安装实例与启用状态。客户端不能指定端点、资源 URI、磁盘路径或授权标头。[桥接回归](../test/isolated/native-plugin-connections.test.ts)

内置应用按当前配置管理账号。卡片或详情确认安装飞书、Linear、Notion，或用户点击「连接」时，详情可消费一次绑定该版本的授权意图。没有打开项目或会话也可发起登录。Main 核对当前 Store、已安装版本及启用状态，消费一次账号状态读取回执，再由[配对服务](../../service/src/plugin-authorization-handler.ts)通过[系统启动器](../../service/src/mcp-oauth-browser.ts)打开默认外部浏览器。授权 URL 不经过 Kite 网页面板。GitHub 的个人访问令牌也由同一全局账号入口管理，保存后不回显。

Main 的[配对客户端](../../service/src/paired.ts)使用[账号接口定义](../../service/src/plugin-authorization.ts)。授权处理器和配置解析留在 Service，避免 `jsonc-parser` 的 UMD 相对引用进入 `main.cjs`。[Node 加载回归](../test/isolated/native-mcp-input-node.test.ts)将配对客户端和插件目录一起打包运行，[桌面构建回归](../test/isolated/native-global-dialog-build.test.ts)检查开发和普通构建的主进程产物。[桌面构建入口](../scripts/build-native-bundle.ts)对 Main、preload、worker 和辅助进程统一从依赖方解析 `jsonc-parser` 的 ESM 入口，静态打包其内部模块。构建时检查入口与拆分产物，残留 UMD 或内部相对 require 会导致构建失败。Node 回归还会主动引入配置文件读取模块，在独立目录运行产物并解析含注释的 JSONC。

[配对 Service 的连接管理](../../service/src/profile-app-connections.ts)在启动、授权成功和保存令牌后，为安装并启用的内置应用建立连接。Main 和 Renderer 不发起会话连接命令。会话切换和页面关闭不影响后台传输。[账号预览](../electron/global-plugin-tools.ts)按需读取工具摘要，短期复用前检查安装与凭据标识，不能执行 MCP 工具。最多同时保留八项读取。容量不足时先淘汰最早到期的已完成目录，保留在途请求。

[应用列表](../electron/caller/settings.ts)读取本机安装完成回执，并核对已启用内置应用的账号和就绪状态。已存在且仍通过校验的认证连接可补记对应安装回执，同一次列表读取会反映结果；不会新开连接、请求远端工具或消耗详情操作的一次性回执。[目录与设置](../src/native-plugin-catalogue.ts)共用[状态判断](../src/native-app-catalogue.ts)，按插件及版本更新对应行。工作区独立检查可用来源，目录和会话不拥有内置应用连接。工具目录没有快照时可回退到账号预览，不改写连接状态。返回列表后仍在授权的应用会继续核对原操作，完成后停止。列表核对失败保留重试入口。

[插件操作](../src/native-plugin-actions.ts)分开读取账号状态、插件就绪状态和当前会话的操作资格。匿名服务的全局可用状态独立于会话就绪状态。当前会话未选中该服务时，保留账号目录，不显示会话已连接。安装和账号操作不传工作区或会话标识。账号读取失败后刷新只重读状态。服务确认浏览器回调后，详情从等待用户授权变为「正在完成授权」，不接收授权码和令牌。换码失败和凭据格式错误分别提示，用户可重新发起授权。已保存的账号若需重新授权，详情显示「在外部浏览器重新授权」，不显示「已授权」。[浏览器回归](../test/plugin-connections-browser.fixture.ts)验证用户点击前不会再次登录，以及成功后的账号状态。[浏览器结果页](../../service/src/plugin-authorization-page.ts)只有在本机保存成功后才显示「授权已保存」。收到与本次登录匹配但[签发方校验](../../../docs/active/mcp-authentication.md)未通过的回调时，详情结束等待并提示重新授权。[界面回归](../test/plugin-connections-browser.fixture.ts)核对原等待状态消失、手动重试和成功后的账号状态。没有会话或无法核实项目就绪状态时，授权结果仍可查看和清除。[内置应用连接控件](../src/native-plugin-mcp-settings.tsx)在详情中核实账号和就绪状态。授权后若后台仍在连接，界面延迟复查一次。已授权的内置应用不提供手动连接按钮。切换会话或缺少工具目录快照不触发重连。列表读取不发起连接。已有待处理的连接申请时保留原申请，不代为批准或再次提交。刷新或重新打开不重试失败、取消或结果未知的申请。结果未知时保留手动核对入口。OAuth 应用直接提供「解除授权」，确认后只提交一次 revoke。服务商不支持远程撤销时，同一操作清除本机授权，界面说明仍需在服务商处取消访问。GitHub 保留令牌管理。

会话的 `@` 候选只提供可用引用，不发起连接。未连接的应用从插件详情授权和连接。「试用」只在新对话空白草稿填入示例。[浏览器交互](../test/plugin-connections-browser.fixture.ts)

2026-12-13 在隔离的 macOS Electron 开发窗口中，右侧浏览器先取得焦点并滚动到 377 px。从会话分别打开飞书、Notion 和 Linear 后，原生设置视图覆盖 1100 × 780 窗口。Esc 和在网页范围点击遮罩都恢复输入框、光标及草稿，网页未收到点击，滚动位置未变。使用测试会话批准连接后，重开弹层自动读到三个公开端点的授权要求。GitHub 在同一实窗只显示空白的令牌输入框。延迟选择曾使弹层在会话就绪时消失，修复后已在同一隔离配置中复验快速切换及 Notion 的授权入口。另用新版 SDK 向四个固定端点发送未带凭据的 `2026-07-28` 发现请求，均收到 HTTP 401 和认证挑战。未登录真实账号，不能据此确定各账号的协议协商结果或可用技能。

同日用独立 Chrome 159 和本机模拟授权服务复验[账号授权](../../service/test/isolated/plugin-authorization.test.ts)。空白配置中从 Linear 详情安装，经过真实 Main 插件管理器和私有服务端口，浏览器打开测试授权页并回调。PKCE 换码、临时凭据保存、重开读回和清除均成功，未创建工作区或会话。测试替换系统启动动作，未验证用户系统的默认应用关联或真实第三方账号。浅色与深色窗口另覆盖已有连接申请、切换项目、浏览器启动失败及取消重试。[配对服务回归](../test/isolated/native-mcp-main.test.ts)覆盖外部浏览器启动失败和只读核对。[设置浏览器回归](../test/session-shell-browser-runner.fixture.ts)提供 `--plugin-settings`，覆盖自定义连接、错误恢复和不同窗口宽度的设置交互。

已安装的 Registry 固定 HTTPS 端点可在 [MCP 设置](../src/native-plugin-mcp-settings.tsx)中管理已支持的凭据。表单显示目标站点与保存状态。多项声明按原标头名称显示遮罩输入，填齐后一次提交。显式提交即清空输入，在原控件内等待写入。离开当前插件、版本或会话会放弃未提交的值。整组清除需要独立确认。Main 核对当前选择、一次性凭据观察和准确声明，调用配对 [Service 私有端口](../../service/src/registry-mcp-credentials.ts)并只向界面读回保存状态。连接审批使用原会话入口。

Registry PyPI 的 MCP 详情在缺少 Python 时显示固定分发及「准备 Python」。显式确认绑定当前插件、会话与 Service 原观察，界面保留原操作回执用于取消与只读核对。切换详情会撤旧确认，重新打开读取当前结果。准备完成后由用户点击连接。窗体只读取分发元数据和准备状态。见 [MCP 设置](../src/native-plugin-mcp-settings.tsx)及 [Service 验证](../../service/README.md#agent-plugins-受管来源)。

已安装的本地包可要求配置参数。详情在原 MCP 控制区显示已封存字段与保存状态，命令预览显示固定入口、固定参数和待填写位置。编辑值经当前 Store、Session、工作区和版本观察送入[私有配置端口](../../service/src/registry-mcp-package-config.ts)。写入之后刷新同一详情，结果未确认时读回当前记录。必填参数缺失时隐藏连接入口。保存后可按当前配置发起连接。见[原设置](../src/native-plugin-mcp-settings.tsx)与[本机参数装配](../../service/README.md#agent-plugins-受管来源)。

Windows 隔离 Electron 用本机测试 npm 包验证了安装后待配置、缺项反馈、保存、重开读回、取消清除、确认清除和重新填写。审批前一直未启动程序。来源、连接 Action 和连接 Job 分别获准后，Windows guardian 通过真实 npm 从隔离缓存启动测试包。包核对了完整参数顺序，完成初始化并读回工具目录，业务工具调用和页面错误为零，原会话草稿保留。退出后读回原连接 Job 已取消，残留进程为零。夹具以专用入口启用 npm 离线模式，启动仍沿配对 Service 的原 guardian。首次使用 267 字符的启动目录时，Windows 无法返回等价短路径，未能启动。使用 250 字符目录的独立复验通过。[配置界面回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [Windows 启动边界](../../service/README.md#agent-plugins-受管来源)

Windows 隔离 Electron 另用受控 npm 包核对应用环境配置。缺项提示聚焦到字段，敏感输入遮罩，提交后重开只显示已保存状态。来源确认与两级连接审批期间保留会话和草稿，批准前没有 npm 或应用启动。采用随开发制品生成的固定启动器和真实 npm，夹具从隔离缓存离线取得包。依赖准备没有收到用户环境，最终应用取得完整配置后才完成初始化和读取工具目录。取消清除保留当前配置，确认清除后不再提供连接入口，也没有新增请求。原进程直到退出时才停止，随后核对原 Job 已取消、安装目录已回收。重开的详情、命令预览、诊断和持久执行记录中未出现测试值。实窗使用临时 Vault，系统凭据库由独立回归验证。[配置界面回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [Service 负责文档](../../service/README.md#agent-plugins-受管来源)

同一 Windows 实窗在 Electron 启动环境配置 npm 镜像，配对 Service 解析后在启动预览及真实 npm 的两步依赖准备中使用唯一的受控 HTTPS 镜像。离线夹具未向 npm 传入原镜像环境变量。两项镜像配置进入配对 Service 的边界另有真实子进程回归。[配对进程回归](../../service/test/isolated/paired-proxy.test.ts)

Windows 开发制品实窗在受控依赖准备失败时，通过原来源确认、连接 Action 和独立连接 Job 才运行一次安装器夹具。第一个可见错误提示检查镜像与网络，此时原 Job 已确认结束，没有应用进程或 MCP 请求。重开原会话后，草稿和环境配置状态仍可用，可明确发起新的连接。未自动重复准备。[连接生命周期](../../../packages/agent/test/isolated/mcp/lifecycle.test.ts)

Windows 隔离 Electron 实窗核对了先打开再取消版本确认，期间零下载。首次确认后进入下载，取消后显示已取消。再次确认才读取已核验的官方归档，并显示 Python 3.13.18 已准备。原会话草稿保留，准备结束后来源确认保持为独立操作，过程无自动连接、业务调用或页面错误。退出后核对所属进程已关闭。

Windows 隔离 Electron 以受控 TLS 和合成凭据验证安装、遮罩输入、保存等待和切换插件丢弃草稿。来源确认进入当前原会话，先呈现普通操作审批，再出现一张来源确认卡，期间没有远端请求。连接收到原回执后即显示「返回会话」，确认原连接审批后才观察到初始化和读取工具目录。两次都保留原会话中的非空输入草稿。所有上游请求准确携带所选的 API Key 标头，未发出业务工具调用。取消清除保留已保存状态，确认清除并重开详情后显示缺少凭据，连接未自动重试。最终复验页面错误为零，实窗使用进程内凭据库。Windows 原生凭据库读写与清除另有验证。[Service 负责文档](../../service/README.md#agent-plugins-受管来源)

Windows 实窗补验了完整的远程业务调用。独立批准来源、连接操作和连接 Job 后，受控 HTTPS 服务完成初始化与工具发现。原业务审批卡出现时仍无 `tools/call`。点「允许调用」后准确发出一次请求，暂缓远端回复时窗口保持原轮次且未出现最终回复。释放该回复后，Core 保存原审批与工具结果，本机模型替身收到相同工具结果，原窗口显示最终回复。使用正常 Windows Renderer 和 Main，配对 Service 仅以隔离测试方式信任本机证书并使用合成凭据。公网端点仍待连接和业务验收。[Service 运行证据](../../service/README.md#agent-plugins-受管来源)

来源确认卡未答复时正常关闭应用，原 Job 可以结算为 `service_shutdown`。旧版重开仍将该操作标为未知。新版以原 Command、Job 和同次未答复的 Question 证明没有发布来源许可时，既有结果读取返回已取消。受控 Windows 旧记录经当前 Main 和配对 Service 的同一只读路径核验，只有四次本地 GET，原数据库和桌面回执字节保持。另在新隔离 Windows Profile 从原卡等待正常退出，再从原设置重开。界面自动核对同一申请，显示「操作已取消」并恢复「确认来源」按钮。两个窗口均正常退出，Core 仅有原来源命令，没有新答复、来源许可写入或模型执行。[Main 回归](../test/isolated/native-mcp-main.test.ts) · [Service 历史证据](../../service/README.md#项目来源决定的有限历史事实)

Windows 隔离 Electron 另安装声明两项 Cloudflare Access 服务令牌标头的测试插件。仅填一项时提示补齐，原输入仍在，端点请求为零。填齐后一次保存并清空两项输入，切换到旧 Bearer 插件再返回仍保留正确的保存状态。工作区来源确认和连接分开批准，原会话草稿保留。实际 HTTPS 初始化及读目录共四次请求，均携带准确的两项合成标头，业务工具调用为零。取消清除保留原凭据，确认清除并重开详情后显示缺少凭据且连接不可用，端点计数保持为四。页面错误与退出后的残留进程为零。实窗使用隔离测试凭据库，Windows 原生大凭据组另按 Service 证据核验。[设置回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [Service 负责文档](../../service/README.md#agent-plugins-受管来源)

插件详情中已发起且确认为启动或传输失败的新版 MCP 连接，可以从错误旁打开原恢复确认。确认绑定当前失败版本及准确的上一版本，Main 将目标交 Worker 验证，配对 Service 使用同一发布门禁。回执缺失或版本不符时，界面按安装条目、插件 ID 和目标版本做一次只读核对。回归覆盖历史失败、明确失败、错误回执和确认后的恢复。[设置回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [文件与凭据回归](../../service/test/isolated/agent-marketplace-installation.test.ts)

Windows 隔离 Electron 用同一 Profile 完成受控 Registry 1.0.0 更新至 2.0.0、重新确认来源并建立连接。新版初始化返回 HTTP 404。修正后的 Main 从有确定失败证据的原请求读回有界原因，详情显示恢复入口。取消确认保留新版，随后重新确认恢复原版及本机数据。原来保存的合成 API Key 仍可用，重新确认旧版来源后完成初始化并读取工具目录。最后一轮记录 5 次端点请求，业务工具调用和页面错误均为零。[Main 原结果回归](../test/isolated/native-mcp-main.test.ts)

Windows 隔离 Electron 使用同一受控 TLS 端点验证在线插件 1.0.0 和 2.0.0 的更新与回退。第一版已读工具目录，检查版本和取消确认期间原连接仍运行。确认切换后原 Job 持久为已取消、请求计数保持在 4。新版只在原会话的一次来源确认、草稿恢复和显式连接审批后发起请求。重开设置仍读回同一已完成连接，计数保持在 8。取消回退保留新版，确认后恢复准确旧版，原新版 Job 已取消，凭据和数据保持，恢复的版本仍要求重新确认来源。全过程未调用业务工具或模型，页面错误为零。

上述实窗复验发现，连接动作的命令读取可能先于执行收尾，而下一次执行读取已返回终态。Main 只在原命令回执仍为准确的已派发形状时读回同一命令一次，再复核终态摘要及原连接投影。最终实窗重开没有进入结果未知或重复连接。[Main 回执回归](../test/isolated/native-mcp-main.test.ts)

安装与自定义检查的进度按本次操作 ID、Store、窗口代次和工作区投递。独立设置层还要求同一实例中有匹配的在途请求。主进程在获取、核对和注册时投影状态，文件数由受管存储的实际处理回调提供。从 GitHub 添加插件时，检查仓库仅在按钮内转圈。安装按钮按文件回调显示百分比，无计数时转圈，最终结果以安装回执为准。地址与版本校验在字段下方共用说明和错误的布局空间，其他失败与核对入口保留在操作区。回执缺失时，原面板通过只读的准确仓库记录核实结果。自定义安装与更新同时比对目标提交，核实前保留原草稿并禁用重提。[界面和恢复回归](../test/isolated/native-plugins-settings-dom.test.tsx) · [设置层作用域](../test/isolated/native-settings-host.test.ts)。

[插件 Worker](../electron/agent-plugin-worker.ts)负责读取磁盘归档、检查包、写入仓库目录和清理文件。Main 保有原窗口和工作区校验、安装意图及回执，在窗口或应用退出时等待已派发的写操作结算。撤下注册与文件清理分别反馈。文件占用影响仓库移除时，可在释放占用后重试。仓库目录和格式检查见 [Service 存储](../../service/README.md#插件本地目录)。

Windows 隔离 Electron 窗口使用 Hyperframes 固定提交的真实 GitHub 归档（约 343 MB）验证首次安装、已注册状态、在用文件的删除提示、释放后重试和原入口重装。重装期间实际切换 MCP 和插件标签，约 50 秒的安装过程中 Main 的 20 毫秒心跳最长间隔为 35 毫秒。同一包在 Main 内同步处理的对照重装出现约 43 秒的心跳间隔。受管 STDIO 回归另验证了真实连接进程占用工作目录时保留原注册。[Main 回归](../test/isolated/native-agent-plugins.test.ts) · [STDIO 回归](../../service/test/isolated/mcp-source-configuration.test.ts)

直接添加的 GitHub 插件只向系统浏览器传递规范的公开仓库链接。检查更新沿登记的仓库与版本引用进行。内置应用按同一 ID 核对随当前 Kite 提供的最新稳定版本。服务地址或认证方式改变时拒绝直接更新。版本确认显示已安装版本和目标版本。回退只认原注册的上一份快照。通过快照 revision 解析回退版本号，避免跨版本升级后选错目标。GitHub 安装记录缺少版本引用时，拒绝检查更新并保留原版本。取消检查、检查失败和切换受阻均保留现有安装。更新后重新投影能力和连接状态。本次主动连接新版服务遇到明确的运行错误时，管理详情也从错误旁提供恢复确认。授权提示、旧失败回执和未结算操作都不触发回退。[多版本隔离回归](../test/plugin-release-lifecycle.fixture.ts) · [升级与回退界面](../test/isolated/native-plugins-settings-dom/marketplace.cases.tsx)

检查更新时，[Main](../electron/native-agent-plugins.ts)用已登记的 MCP 和核实后的候选配置比较可用入口。Registry 的本地启动配置按同一可信镜像设置比较。Renderer 在原确认页展示来源变化，以及 MCP 的新增、移除、传输切换、配置或凭据要求变化。MCP 变化摘要仅含组件名、前后传输类型和凭据要求变化标记。原注册在用户确认后才切换，新版连接仍需工作区来源批准。[Main 回归](../test/isolated/native-agent-plugins.test.ts) · [确认页回归](../test/isolated/native-plugins-settings-dom.test.tsx)

主插件页 MCP 标签只在关联当前 Store、会话和工作区时显示尚未允许的工作区自定义来源。界面发送一次性不透明句柄，Main 从同一目录读集验证原来源，再走既有来源审查命令；不向 Renderer 暴露配置正文或认证材料，不开放通用设置写入。会话内来源确认和后续连接／工具审批独立，拒绝不启动服务，页面切换不重放请求。[Main／Service 回归](../test/isolated/native-mcp-main.test.ts) · [插件页回归](../test/isolated/native-plugins-settings-dom.test.tsx)

来源卡的答复直接写入 Service。来源审查和其他受管 MCP 操作共用同一 Store 的写入范围。[Main](../electron/mcp-settings.ts)重新读取工作区目录时，按私有日志中的原主体、会话和命令核对该范围内未结算的操作，包括其他服务已发出的连接。核实已结束后才提供新审查入口，不重新连接。仍待答复的原卡继续由原会话处理。无法核实时，[插件页](../src/native-workspace-mcp-sources.tsx)保留重新读取入口，不提交新操作。冷启动时本地终态只用于定位原操作，发起新审查前仍核实原回执、当前选择和目录观察。[连接回执丢失与来源审查回归](../test/isolated/native-mcp-main.test.ts)

[包内 MCP 控件](../src/native-plugin-mcp-settings.tsx)需要已选中的同工作区会话。Service 核对已安装插件的来源，详情以「连接 MCP」发起连接及显示回执。已有明确来源拒绝时，同一入口可在原会话重新询问。插件提供的远程 MCP 允许登录时，点击「登录 MCP」或连接返回需要登录、重新认证后显示[登录确认框](../src/native-mcp-login-dialog.tsx)。应用账号的直接登录仍沿原流程处理。确认框内服务名称完整换行，内容可独立滚动，操作区保留在下方，失败提示位于按钮上方。STDIO 设置显示包声明的启动命令和参数，实际进程由 Service 管理。连接待决可「返回会话」。读取新的包内来源前，只读核对同一 Store、会话和工作区内仍未结算的受管原操作，不重发或把真正未知结果视为已结算。[Main 定向回归](../test/isolated/native-agent-plugins.test.ts) · [设置 DOM](../test/isolated/native-plugins-settings-dom.test.tsx) · [产品入口](../../../docs/handbook/clients/desktop/README.md#插件)。

冷重开只加载本机原操作索引。用户明确发起一个仍获当前作用域授权的受管 MCP 操作时，[Main](../electron/mcp-settings.ts)可读回同一 Store 及主体的历史回执，包括其他会话中本机索引标记为已结算的原操作。每项均以原命令、执行和结果证明重新核对。真正待决的操作、错身份以及无法确认的读回仍阻止新提交。旧操作不重发，新操作沿当前会话和原审批流程。[冷读回归](../test/isolated/native-mcp-main.test.ts)

Windows 开发实窗使用此前复现阻塞的同一隔离 Profile 冷重开。五条已结算的原回执和两个旧连接 Job 保持。启动过程中没有新的 MCP 命令、协议请求或模型调用。用户显式连接并完成独立审批后，才产生一条新命令并启动新的准确 Job。原回执仍逐字节一致，应用正常退出时确认新 Job 已取消、所属 Windows 进程树停止。[真实 Main 与 Service 回归](../test/isolated/native-mcp-main.test.ts)

再次冷开同一隔离 Profile，沿原已批准来源主动连接并分别完成操作与 Job 审批。实窗确认保留数据并移除插件，依次观察到已安装且 Job 运行、仍已安装且原 Job 已取消、注册撤下且 Job 保持取消。原 Windows 句柄确认所属进程停止，页面的已安装行消失。运行数据、同工作区其他插件记录和手动配置保留，应用正常退出。其他进程并存时的回收隔离另由实际配对 Service 验证。[Service 运行证据](../../service/README.md#agent-plugins-受管来源)

同一隔离 Profile 对另一个原已批准的插件验证了停用及重新启用。实窗先观察到原 Job 结束，再看到插件处于停用状态。重新启用保留原数据并显示「确认来源」，期间没有新的进程或连接 Job。被移除插件仍处于未安装状态，已保留的数据与手动配置未变，应用正常退出。

另一次隔离实窗切回目标会话并提交来源问卷时，显示「无法确认审批答复，请核对原提交」。原问卷在退出前仍待应答，Native 日志与 Core 均没有新的答复记录。归档可核对原问卷身份和答复格式，尚未定位点击时的前置拒绝。原问卷随后随隔离应用退出取消。

会话切换或刷新期间，Main 可以保留上一次卡片供阅读，当前答复仍须使用新观察的原卡。Native 在工作区、权限或会话观察暂不可用时保留来源确认卡并停用按钮，实际点击还复核 generation、会话与观察周期。明确的范围过期提示用户等待同步。原答复获确认后，同一张卡保持禁用，后续读取失败时用户仍可等待状态刷新。[Native 状态回归](../test/isolated/native-read-ownership-dom.test.tsx) · [来源卡回归](../../../packages/ui/test/mcp-source-review.test.tsx)

最终 Windows 开发实窗沿普通配对与设置入口复验了从持有连接的会话切到目标会话再答复的过程。原卡待审批，随后获准并退出会话待办。Native 私有回执和 Core 各核到同一条成功答复，确认后按钮持续禁用至卡片移除。目标来源出现连接入口，目标 MCP 启动与模型请求均为零，原会话回执保持。应用正常退出并核对所属测试进程全部关闭。该轮原实窗按正常构建运行。原失败归档仍缺少 Main 的准确前置错误码。

### 不关联项目的会话

选择「不关联项目」时，新对话准备页以独立的草稿范围保存附件，正文仍使用全局准备草稿。首次发送沿 [NativeConversation](../electron/conversation.ts) 的发送与回执流程，由 [NativeCaller](../electron/native-caller.ts) 与定时任务共用 Electron `userData/projectless/shared/`。首次使用时登记受管工作区，并核对目录与登记根一致。按会话单独登记的旧工作区标识使目录读取返回 `projectless_workspace_unavailable`。已登记目录失效时保留原关联，以便原目录恢复后重试。继续复用会话创建、输入提交、权限以及真实文件根校验。桌面仅将共享目录中的会话归入「不关联项目」。目录回读按受管工作区 ID 投影此标签，搜索和会话摘要沿用该显示名称。首发失败、同目录重试与新 Caller 读取由 [Native 会话测试](../test/native-conversation.test.ts) 覆盖，草稿、选择和侧栏交接由 [桌面对话 DOM 测试](../test/isolated/native-new-conversation-dom.test.tsx) 覆盖。

2026-12-08 的 macOS arm64 实窗验证使用 Electron 44.3.0、隔离用户数据目录、真实 paired Service 和本机确定性模型响应。项目搜索无匹配时仍可选择不关联项目，选中和编辑时目录尚未创建。目录创建失败保留原草稿且模型未收到请求。解除阻挡后，首条消息在等待回复与模型完成后都只显示一次，登记的工作目录对应会话 ID。结束窗口进程后重开，侧栏恢复原消息与回复，原目录内标记文件保留且目录数量为一，所选会话的更多菜单显示「打开工作目录」。宿主测试另外覆盖已登记目录暂时移走和原目录恢复后重试。
