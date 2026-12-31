# 输入、启动与系统集成

[Desktop 开发入口](../README.md) · [历史验证记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/apps/desktop/README.md#L470-L1202)

## 引用草稿与提交

[引用交互](../src/reference-chips.tsx)在保存后恢复主输入焦点，按[所在面板边界](../src/reference-layout.ts)定位评论框和正文旁的编号。选段末行留有空位时，编号与选区末端相隔 5px。同行还有正文、末行不可见或编号重叠时，使用正文栏侧边的空位。主输入发出引用时仅用当前会话对应的本地命令 ID 触发一次跟随，重开历史不触发。[Electron 回归](../test/isolated/native-reference-send.test.ts)覆盖焦点、窄窗回点、滚动隐藏、冷启动和发送跟随。

[内容引用](../src/content-references.ts)按有序列表保存独立 ID、来源、范围、快照、评论和加入时已有的附件 ID。[草稿所有者](../src/browser-annotation-drafts.ts)沿用当前会话的保存、修订与回执边界。引用与网页注释分开保存，后者继续使用原截图和配额。评论选填，空白时省略评论元素。引用不另设条数、摘录长度或评论长度上限。正文和全部评论合计使用提示词框的 1 MiB UTF-8 额度，原文与定位信息参与[完整消息估算](../../../packages/ui/src/desktop/message-limit.tsx)，预计超过 100,000 token 时阻止本次提交。受理仅清理已提交版本，拒绝保留原输入，未知绑定禁止重放。旧客户端未提供引用字段时不得覆盖带引用的草稿。

[主发送](../src/desktop/use-conversation-input.tsx)和[Main 核验](../electron/caller/submission.ts)从同一结构组装用户正文与引用。来源、范围和摘录按白名单编码，评论只出现一次。旧选区的正文仍为正文。只有明确直发时才把该处输入作为评论。内部摘要与资源映射保留在草稿证明和文件核验中。已创建会话的首发重试保留原创建与权限核验，沿用同一份结构化草稿和引用资源准备逻辑。PDF 区域图先于普通图片，网页截图排在最后。空正文有引用时可以发送，特殊斜杠命令不吞掉引用。

结构化引用保存失败时保留原草稿和引用。草稿写入使用同一结构，拒绝后不改写为纯文本。

恢复会话时先建立本次连接的草稿所有者，侧栏目录随后到达时沿用同一 Store 的所有者。自动保存回执不明时，[后续自动保存](../src/desktop/use-first-submission.tsx)先读回同一草稿，只在原修订未变时重试写入，或在下一修订与原尝试的[完整内容](../src/note-draft-revision.ts)一致时复用。已受理清空仍需原有消费证明。每次保存按写入开始时的命令核对原修订的清空记录。并发提交的下一条消息保留自己的回执，退出时仍需确认最新草稿已保存。普通消息携带点击时的完整草稿，Main 核对实际文本、图片顺序及文件来源。只有匹配已保存内容时才关联消费证明。保存冲突或延迟不影响显式发送，命令回执未确认时仍禁止重放。独立工作树启动保留原有持久交接记录。[保存失败与回执回归](../test/isolated/native-read-ownership-dom/observation.cases.tsx)和 [macOS Electron 实窗](../test/isolated/native-reference-send.test.ts)覆盖空评论引用、切换和冷启动。

[混合引用](../test/isolated/content-references.test.ts)、[真实运行时与受控 SDK 传输](../test/isolated/browser-annotation-input.test.ts)覆盖正文隔离、能力选择、图片顺序、拒绝和未知回执。剩余验收见[实施计划](../../../docs/plans/2026-12-22-desktop-references.md)。

## Windows 托盘与窗口图标

[Windows 单实例接线](../electron/windows-desktop-instance.ts)在正式候选已完成原使用权核验后、创建窗口、托盘、Profile 与 Service 之前取得 Electron 单实例锁。锁按应用数据目录与可执行文件名区分，随进程退出释放。重复启动端以 `0` 退出，已有实例只处理窗口激活。Main 等原 Root 就绪后合并冷启动期间的多次激活，已就绪时沿托盘恢复、显示、聚焦路径唤起原窗口。退出收尾期间保持锁。显式开发入口把握手前的正常退出作为已结束的启动处理。[Electron 单实例 API](https://www.electronjs.org/docs/latest/api/app#apprequestsingleinstancelockadditionaldata) · [单实例取舍](../../../.agents/notes/implemented/feature/2026-11-25-windows-desktop-single-instance.md)

2026-11-25，Windows x64 build 26300／Electron 44.3.0 的隔离窗口使用生产单实例接线。准备阶段并行启动两个重复进程，隐藏和最小化后各启动一次，四个重复进程均正常退出。原窗口身份、文本与再启动均核对通过。[Main 生命周期回归](../test/isolated/native-main-scheduling-lifecycle.test.ts)同时核一次锁请求、初次呈现前合并激活、原 Service 数量为一及退出收尾期间无需重新显示。该结果覆盖本机真实 Electron 锁和受控 Main 接线，已安装快捷方式整包流程待复验。

[Main](../electron/main.ts)在 Windows 启动时设置固定应用身份 `dev.kite-code.native`，使用 [Kite 原生图标](../app-icon.ico)创建窗口和唯一托盘。双击托盘或选择“打开 Kite”恢复最小化的原窗口并显示、聚焦；普通关窗仍只隐藏。托盘“退出”调用原 `app.quit()`，先沿[草稿保存屏障](../electron/native-draft-flush.ts)最多等待5秒。保存确认后才移除托盘、隐藏窗口并进入原最多4秒的清理；清理未完成就终止自有Service并退出。保存失败或超时则取消这次退出，保留窗口并显示错误，不误报草稿已保存。SIGINT／SIGTERM与launcher控制连接终止仍沿原有限清理，不提供正常退出的最新草稿保证。

磨砂黑底圆角 [ICO](../app-icon.ico)包含 16、20、24、32、40、48、64、256px 图像，由 Windows 窗口、托盘、安装构建与 Web 标签页复用。macOS 打包时将同款 [ICNS](../app-icon.icns) 复制为 KiteDesktop.icns，包含最高 1024px 的图像。macOS 构建时用 sips 从该 ICNS 导出 app-icon.png，主进程启动时用它设置 Dock 图标。[构建入口](../scripts/build-native.ts)在开发热更新与固定 renderer 两条路径共用的阶段复制图标，正式 Native 的现有完整文件清单自动包含该资源。托盘生命周期与安全退出回归沿用 [Main 夹具](../test/isolated/native-main-scheduling-lifecycle.test.ts)；它验证主进程接线，不代替真实 Windows 通知区域操作。

2026-10-24，Windows x64（10.0.26300）／Electron44.3.0／Bun1.4.3：Main 回归30项352断言、Desktop typecheck、定向Biome与文档检查通过。普通 Main／生产 renderer 构建在独立 Profile、真实配套 Service 下正常启动并退出；随后仅在隔离测试制品加入私有观察端口，逐步观察关窗隐藏且托盘保留、投递 Tray 双击事件恢复并聚焦同一窗口、最小化后恢复，以及点击托盘原生菜单“退出”。最终 Main 退出0，准确所属 Service PID 已消失；双击事件与菜单展开由该测试端口触发，原生菜单退出由实际 Windows UI 点击；没有取得通知区域物理双击／右键或完整安装包资格，不将该端口加入普通开发或正式客户端。本机原始证据已缺失。

## Markdown 与附件输入

已保存的普通文件卡片使用原消息标识和准确附件引用打开右侧预览。本机路径引用由 Main 从同一条已保存用户消息的附件位置重新取原 URI，再沿消息路径的工作区、保护目录和会话读取检查建立只读句柄。副本源按 [Client 原件流](../../../packages/client/README.md#文件上传)写入独立私有临时文件，逐块核对长度和 SHA-256，完整校验后才交给隔离渲染，撤销或失败清理暂存。上传 PDF 通过 [Service 原引用页读取](../../service/README.md#办公文件交付与输入引用)避免 Main 将文件重新编码后逐页回传。

右侧展示按内容识别 AVIF，并复用图片解码进程和显示副本。普通 ZIP 使用二进制文件提示。ZIP 中央目录检查仅用于识别 DOCX、XLSX 和 PPTX。CSV／TSV 表格按完整记录翻页，每页最多 200 行、10,000 个单元格，超长记录可转原文。大文本保留 2 MiB 全文渲染预算，超过预算后以 256 KiB 为读取窗口，处理 UTF-8 和带 BOM 的 UTF-16 字符边界。每一段沿原标签身份重新校验，预览导航仅接纳该文件生成的页地址。 [格式回归](../test/isolated/static-file-preview.test.ts) · [实窗夹具](../test/output-preview-electron.fixture.ts)

Windows x64／Electron 44.3.0 隔离实窗验证了 2 MiB 以上日志的首屏和实际末行、快速切换时取消在途读取、CSV 跨页及关闭后草稿保留。该夹具运行正式预览宿主，使用合成文件和受控来源。附件发送接管、恢复和撤销另由 [输入附件回归](../test/isolated/native-input-attachments-persistence-dom.test.tsx)验证。

补充图片格式时沿用同一隔离解码进程。BMP 读取带索引或直接像素的未压缩位图及 RGB 位字段，在分配像素前校验行宽、调色板、位字段和字节范围。HEIC 以随包的 libheif WASM 读取主图，解码前限制为 6400 万像素。SVG 按实际 XML 根识别，图像输入限 2 MiB，按无基址的字节缓冲区栅格化。其预览资源只有生成的图像及控制界面，使用内部实体声明或无法栅格化时进入图片预览错误状态。TIFF 每次仅解码所选页，最多支持 500 页。页地址只在当前授权预览中有效，后一页取消旧请求，解码失败在页内重试。 [解码回归](../test/isolated/native-image-display-service.test.ts) · [分页回归](../test/isolated/static-file-preview.test.ts)

Windows x64／Electron 44.3.0 隔离实窗以同一预览宿主打开了使用通用文件名和 MIME 的 BMP、SVG、HEIC 和 TIFF。逐一核对图片就绪与关闭、SVG 的静态图像及损坏文件错误、TIFF 在颜色和尺寸不同的两页间往返。关闭后草稿保持原值。独立构建的解码闭包搬迁回归通过。 [实窗夹具](../test/output-preview-electron.fixture.ts) · [搬迁回归](../test/isolated/native-image-display-bundle.test.ts)

动态 GIF 从现有首帧按需进入播放。隔离图片进程只在点击后生成动图 WebP 显示副本，源文件不超过 16 MiB，每次最多 120 帧、合计 4800 万源像素，副本最长边 1024 像素。右侧全图副本和图片浮层分别绑定当前预览或已准入图片。停止会回到首帧，切换与关闭会取消迟到的动图任务。MP4 使用会话中已核实的私有快照，在独立预览视图里点按播放。字节范围只读取该预览的 MP4 资源，播放器依据实际编码决定能否播放，撤销来源或关闭时停止传输。 [范围回归](../test/mp4-preview.test.ts) · [图片浮层回归](../test/isolated/native-image-gallery-dom.test.tsx)

Windows x64／Electron 44.3.0 隔离实窗使用 H.264／AAC 合成 MP4 验证了默认暂停、播放进度、定位到后续画面、隐藏暂停、切换后销毁原播放器，以及截断 MP4 的可见错误提示。动态 GIF 实窗在播放时采到不同帧，停止后回到首帧。图片浮层另核对切图期间只保留旧首帧，旧动图已释放。 [实窗夹具](../test/output-preview-electron.fixture.ts) · [浮层切换回归](../test/isolated/native-image-gallery-viewer-dom.test.tsx)

桌面会话、计划审阅和 [Office 修改请求](../electron/office-request-input.ts)以底色标出输入区。聚焦和失焦时不画边框、焦点外圈或阴影。输入光标与按钮保持原位，系统强制颜色模式下保留焦点轮廓。[共享样式](../../../packages/ui/src/desktop/style.css)也为设置、地址栏和多行字段提供底色。项目、模型、会话和变更文件等列表弹层中的搜索框保持透明，让选中行单独突出。

Office、Microsoft 365 和 PDF 的文件图标由 UI 的[文件格式映射](../../../packages/ui/src/desktop/output-file-format.ts)统一选择。待发送、发送占位和历史消息共用同一文件卡。2026-11-24 在 Windows x64／Chrome 158 使用[附件浏览器夹具](../test/image-previews-browser-runner.fixture.ts)的 `--office-attachments` 验证 15 种图标，覆盖 1280／390px 深浅主题下的添加、移除、投递占位、保存接管、横向浏览、切回、重开和失败。另通过正文文件引用与轮次产物浏览器回归。验证使用隔离的桌面渲染组件和受控回执。该夹具旧的 `--attachments` 图片场景缺少当前原生预览桥接，等待读取图片超时。

正文可以引用 Shell 交付回执提供的本机绝对路径。共享 Markdown 识别盘符路径和以斜杠开头的本机路径，保留模型给出的标签。Windows 的准确盘符路径由 `messageFile.open` 识别，再校验原会话、工作区、实际文件与当前读取权限。已归档的同轮交付按[正文链接身份](conversation.md#原消息文件路径与常规摘要)转到文件卡的打开动作。未匹配到交付时仍检查实际保存位置，项目外可读文件在归档前也能打开。文件卡另存保留交付时的内容。普通网页与明确的绝对文件链接有下划线，历史虚拟路径保留为文字。 [交付回执](../../../packages/agent/src/tools/documents/README.md#成品路径与交付) · [浏览器回归](../test/markdown-content-browser-runner.fixture.ts) · [桌面入口回归](../test/native-file-changes.test.ts)

[轮次文件卡](../src/native-output-files.tsx)只用已完成轮次的可核实最终正文做[显示排序](../src/native-reply-files.ts)。沿用桌面 Markdown 解析器，忽略引用块、代码、图片、删除线、外部地址和路径回退。相对地址按工作区根目录理解，路径只解码一次。Store、Session、Run 和交付来源必须一致。只在非分页的完整集合中按唯一命中的第一次出现排序。缺少证明、超出 65,536 个代码单元或超过 100 个不同候选时保留原顺序。链接标题不代表授权。父轮正文不排序子来源，选择、另存和打开仍用准确 target。缓存只保留本轮链接顺序，重读时使用当前已准入的文件。[路径回归](../test/native-reply-files.test.ts) · [交互回归](../test/isolated/native-output-files-dom.test.tsx) · [明暗主题逐帧验证](../test/native-history-presentation-browser-runner.fixture.ts)

同会话收尾刷新期间，正文链接和预览复核沿用已验证的消息读取身份。预览仍绑定原选择和历史代际，按原消息和实际磁盘文件校验每次读取。连接重置、切换会话、工作区失效和实际文件变更继续使旧句柄失效。 [收尾刷新回归](../test/native-caller.test.ts)

### 待发送附件的本机恢复

[输入附件 hook](../src/native-input-images.ts)在准备完成、移除及接纳发送回执后维护会话草稿；[闭合 IPC](../src/input-images-bridge.ts)只传受限附件描述与 Main 已准备的 ID，原图预览按有界块读取，blob URL 不落盘。[Main 附件存储](../electron/pending-attachments.ts)沿[私有 UI SQLite](../electron/private-data.ts)保存原字节块及本机引用描述，继承固定 profile、生命周期租约、私有目录／文件、拒绝符号／硬链接、FULL 同步及事务边界。既有本机路径引用不复制内容、不借恢复读取任意路径；实际读取仍走原 Agent 权限。

[普通项目首发](../electron/conversation.ts)在创建会话前检查目录是否可用及有无明确撤销。失败保留准备草稿，不创建会话。授权随项目登记生效，不显示二次确认。并发变化仍由原权限复核与续发凭证保护。

草稿严格绑定 Store／Workspace／根 Session；新对话使用工作区独立的准备范围。后台保存重新核当前会话身份、未删除及根会话，不因界面切走而改投。保存采用修订 CAS，已删除会话的独立墓碑拒绝首次保存的迟到写；未知写仅在读回内容与本窗口已知版本一致时恢复，不覆盖其他窗口的新内容。恢复不发业务 POST。准备草稿向会话转移附件后，若原请求结果未确认，源和目标都暂停发送，待重新读取核对附件归属。Main 将发送的准确条目版本与原 command 绑定，在同一私有事务处理 accepted／applied 回执时核销，仅移除相同 ID、内容 hash／URI 及描述的原条目，保留后加附件或同 ID 的新内容。冷查回使用原 command，不重新上传或提交来清草稿。普通首发选了另一分支时，[Main](../electron/conversation.ts)先核对模型和待发草稿，再复核当前 Git 的分支、HEAD 和安全条件；预检失败不改变检出，也不创建会话。首条输入未应用时仍以准备范围为准。若 Main 已确认创建完成、首条输入尚未记账并返回可续发凭据，在原项目／分支的准备页，未能细分的失败会提示「会话已创建，但首条消息未发送」，用户可在原输入框重试。没有该证明或结果未知时不提供这项保证；不会自动重发。普通首发沿用[草稿保存策略](../src/note-draft-revision.ts)，本地自动保存延迟时仍可从原编辑快照派发。[首发草稿回归](../test/isolated/native-new-conversation-dom/attachments.cases.tsx)核对派发时清空输入框以及迟到保存不会覆盖新编辑。普通新对话（含无项目入口）在派发时用原 Session ID 显示[临时标题与侧栏行](trajectory.md#执行观察与操作准入)。该行只存在于当前窗口的展示层，正式目录接管后才可导航或管理。直接回执、原发送的冷查回或异步输入记录确认首发失败时，按原请求身份恢复原草稿并保留后续编辑；已发布的会话不因输入失败从侧栏消失。结果未知不视为最终拒绝。普通首发结果未知时，原工作区的准备页只查询原命令，不重发，也不阻止打开已保存的会话。切换到另一个工作区可发新的首条消息；仍属于旧提交的同一份草稿不能误发。后台查回仅按原身份结算，不接管另一个会话或覆盖其草稿。 切到另一工作区后，若查回确认首条输入从未派发并取得 Main 的续发凭证，凭证只留给原准备页和原项目。回到同一准备页的原项目、保留相同分支并主动发送时，复用原创建与首条输入身份；可先修改草稿。明确打开新的准备页不会沿用这份凭证。普通项目首发已创建会话、仍未进入输入提交阶段时，Main 可为原创建和首条输入提供一次续发凭证；用户从同一份准备草稿主动发送才使用，Main 复核原创建、所选分支以及未入日志的事实。仅核对未知回执不会发消息；无法安全续发时不替用户创建新会话。旧制品已显示的会话仍沿原范围迁移规则核对。迁移期间新添加／移除的附件仍按后继修订处理。

每草稿最多10张图片、每图16MiB、图片合计64MiB；普通文件副本每个及每草稿合计256MiB。私有库全部未发送字节合计320MiB、描述合计16MiB，最多4096份范围、65536个删除墓碑及256份待保留发送绑定；容量满明确拒绝新保存，不淘汰未知请求或旧草稿。移除、精确发送核销及会话删除清理相应字节块，调用者 journal 清理同步清理其绑定。已记录非空原件的字节块全部缺失时，SQLite 读取为该项标记 `attachment_bytes_missing`，Composer 卡片保留原名称并显示「文件 404」。字节不完整或 hash 校验失败仍显示失效提示。失效附件阻止发送，移除后草稿可继续使用。临时窗口预算不足保持持久字节完好并提示。

新对话附件恢复沿正文草稿和模型读取的当前目录准入启动。Main 以当前 generation、Store 和项目目录核实附件范围。`attachment_scope_unavailable` 在同一范围最多延迟重试一次；其他读取错误直接结束。读取失败留在原范围，普通状态刷新与同一连接的目录重新核实都不会重新发起读取。加载失败保持静默并继续阻断首发，重新打开该项目的「新对话」可主动重试。输入区内各附件保留单项失效反馈。定向[新对话 DOM 回归](../test/isolated/native-new-conversation-dom.test.tsx)逐阶段核对等待、重试、失败、恢复及零自动提交。

选择确认、拖放和粘贴共用整批数量／大小准入，核既有草稿与窗口在途预算；普通文件准备后采用前再次核最新预算。可预知超限不开始传输、不新增失败卡，保留原草稿并通过 Toast 说明限制，不移动输入焦点；后置拒绝释放本次未采用资源。原命令尚不存在且图片／文件发布块在 journal.prepare 和 input.start 前失败时，返回准确失败回执，撤下临时发送占位并保草稿；已开始请求但结果未知仍保原身份只读核对，已受理后的执行失败不撤销真实消息。迟到的旧状态不能把新失败改回已发送。既有错误反馈归属见[客户端规范](../../../docs/development/subsystems/clients.md#状态反馈规范)。

accepted 后若原 Command 最终被权威拒绝，且完整冻结历史与 Run 核验确认未应用，[拒绝恢复 helper](../electron/pending-attachment-recovery.ts)只从持久原申请的不可变 Artifact 引用按 Store、身份、大小和 hash 读回；同事务按新准备 ID 接回原会话，保留后来的附件，避免重用已经绑定旧 command 的普通文件 import。恢复成功标记与新 ID 持久幂等，用户后续移除不会因再次查回而复活；不自动重发。无法核实、完整历史被清理或超过有界读取、Artifact／容量不可用时保留原证据，显示未恢复并提供“重新恢复附件”只查原申请；未解决前不能清掉唯一恢复依据。真实已应用 Message／Run 不回滚。

[真实 Node 私有库回归](../test/isolated/native-pending-attachment-store.test.ts)覆盖冷开、精确版本核销、回执前新增项与同ID换内容、容量及删除墓碑。[附件 DOM 回归](../test/isolated/native-input-attachments-persistence-dom.test.tsx)覆盖重挂恢复、scope隔离、零自动发送、失效提示、保存／移除／迟到回执及读回冲突。[完整 Native 输入回归](../test/isolated/native-new-conversation-dom.test.tsx)另核首发已创建会话后失败的附件重试，以及本地保存确定失败不能变成未知业务提交。[隔离 Electron 冷启动夹具](../test/isolated/pending-attachments-electron.test.ts)使用实际产品 renderer、Main 与私有 SQLite；本轮实际执行结果与平台限制在交付中区分，不以仅存在测试文件冒称通过。

对话的公开思考来源由 [Native 投影](../src/native-transcript.ts)按原模型输出来源及 reasoning 字节事实单独生成，正文仍用实际 content 通道。[思考 reader](../src/native-model-output.ts)只返回准确输出快照的 reasoning；[NativeReasoning](../src/native-reasoning.tsx)在所属思考子项与父过程均展开时读取，收起释放读取，不将原模型正文替换成思考。首条思考也由共享 UI 的独立 disclosure 承载，流式、工具到达、重连和历史使用同一边界。[实窗夹具](../test/native-reasoning-render-electron.fixture.ts)新增每个思考正文与独立按钮的 ARIA 归属、Enter／Space 操作断言；本次修补的实际窗口验收须在最终集成版本运行，既有实窗结果不自动覆盖新布局。

桌面主会话的 [Native 内容样式](../src/native-content-theme.css)为用户与 Agent 消息共用 14px 正文、430 字重、23px 行高、2px 同组列表项间距。正文块间距沿共享 `--conversation-block-gap`，按正文字号的 0.8 倍取整，14px 正文对应 11px。标题字号、行高和留白分别按比例取整。表格内容沿用正文行高，单元格之间不留空隙，横线只由一侧绘制，避免相邻行分摊半像素边框。表格由共享滚动容器绘制 1px 圆角外框，Native 内容样式控制透明表头和横向分隔线。`NativeDesktop` 从当前 Store 的项目目录向共享正文传递 `fileRootUri`，供文件引用提示显示路径。引用激活仍复用原 `messageFile.open`，由 Main 核实当前消息、项目和文件。格式规则见[桌面手册](../../../docs/handbook/clients/desktop/README.md#提示词与附件)。

2026-11-13，Windows x64／Bun 1.4.4／Chrome 157，在 `04807430e` 起的工作树用[发送夹具](../test/prompt-send-browser-runner.fixture.ts)核对深浅主题与 1280／800px 的正文间距、投递占位、保存接管和冷重开。[文件引用夹具](../test/markdown-content-browser-runner.fixture.ts)在 1280／390px 核对流式闭合、悬停移开、键盘提示和激活、读取暂停及缓存返回。四组[流式夹具](../test/streaming-render-browser-runner.fixture.ts)逐帧核对渐显、上翻、重连、终态交接和首段正文位置。编辑器实开与安装版 Electron 未在本轮验证。

2026-11-14 在同一 Windows 浏览器夹具补核表格四边外框、圆角、列宽与宽表格的键盘横向滚动，页面宽度保持在视口内。

同日以 Windows x64／Chrome 157 核对统一字体。浏览器实际绘制的正文字形为 Segoe UI 与 Microsoft YaHei UI，代码与 Shell 输出使用 Consolas。深浅主题与宽窄窗口核对发送、正文接管、打开和退出设置、文件引用提示 13px，以及流式换行与重连时的阅读位置。macOS 系统字形尚待实机核对。

2026-11-16，`c752f9f` 加执行根整合差量，macOS／Chrome157.0.8103.78：文件引用浏览器夹具以1280和390宽度通过，保留显式链接、反引号纯代码、缓存返回、禁用、悬停／焦点与视觉检查，两组均无脚本错误或外部请求。原版先因 Chromium 把 `BlinkMacSystemFont` 序列化为 `"system-ui"` 的字符串比较失败；夹具仅规范化这两个等价系统字体名称，仍核原顺序、其他 fallback、字号和宽度。不据此授予完整 Native 窗口或真实模型资格。

提示词输入使用UI的原生多行[PromptEditor](../../../packages/ui/src/desktop/PromptEditor.tsx)，只编辑原始Markdown字符串，不预览或标准化源文。首次发送、已有会话投递占位、已保存用户消息和Agent正文复用[MessageContent](../../../packages/ui/src/desktop/MessageContent.tsx)，[PromptMarkdown](../../../packages/ui/src/desktop/PromptMarkdown.tsx)仅增加用户正文的高度与展开控制，内部复用同一renderer；表格对齐、CJK强调、公式、提示块、脚注和图表沿共同语义与Native内容主题。输入法、选区、撤销及scope隔离见[UI owner](../../../packages/ui/README.md#markdown-提示词编辑)与[纯文本输入决定](../../../.agents/notes/implemented/bug-fix/2026-11-07-plain-prompt-markdown-messages.md)。[Native展示](../src/native.tsx)让普通inline用户正文在占位与历史之间保持同一组件位置；[正文reader](../src/native-model-output-message.tsx)保留完整读取、复制与文件打开准入。Agent正文HTTP(S)链接由宿主显式拦截，在右侧现有浏览器标签打开，仍经Main地址、当前会话与页面控制权校验，不交系统浏览器；阅读暂停时不导航。文件路径由messageFile.open沿原message/run/workspace、保护根、实际路径和文件身份核验；代码沿原编辑器，其余返回绑定scope的只读随机handle，经独立NativeLocalFilePreview进入右侧。该handle不是OutputFileTarget、不产生交付记录，不授予另存或原文件写入权限；本地PDF可沿现有读取授权提交可信标注请求，其他类型保持只读；同一标签切换仅关闭原生view，显式关闭释放handle，满标签时释放未展示handle，scope变化由Main释放。活跃只读检查失败时关闭view并提示重新打开，不自动重试读取。草稿链接只是文本。正文首末及引用／列表／单元格边缘不叠加外边距，末尾一级／二级标题不显示分隔线和其留白，有后续内容时保留原排版。普通用户正文默认约360px上限，矮窗口收敛至约半屏；超出时折叠正文只显示完整的文字行，可通过正文下方独立一行的“展开”按钮阅读全文并再次收起。附件、发送失败／未知提示及全文复制不被裁切，手动展开随同一节点跨接管／缓存保留，冷重开默认收起；具体生命周期沿UI owner。

2026-11-07补修输入区闪烁，仍基于`556398400`加当前工作树、Windows x64／Bun1.4.4／Chrome156.0.8078.80：发送等待原本使原生textarea disabled、透明度降到0.55并丢焦，首发历史接管又因启用`synchronizePresentation`重建准备身份而隐藏footer一帧。Composer现只阻止重复提交，loading期间输入保持可编辑；SessionPage记住未启用屏障时已显示的准确scope，保存记录接管不重新隐藏，同scope资格不跨会话沿用。首发等待中的新编辑即时绑定原创建意图的目标Session，受理只消费原草稿；可见Session接管后才清理准备页副本，回执丢失也不覆盖新编辑或显式清空。[输入回归](../../../packages/ui/test/isolated/prompt-editor.test.tsx)、[页面回归](../../../packages/ui/test/isolated/desktop-session-page-render.test.tsx)及[Native新对话回归](../test/isolated/native-new-conversation-dom.test.tsx)按准确`./`路径逐文件`bun test --parallel=1 --max-concurrency=1`，共143项／2614断言通过，保留不同scope加载、页壳重用、未知恢复及附件断言；其余未变Markdown、复制、滚动和transcript结论沿前述证据。生产浏览器夹具补核深浅×1280／800px的新旧会话loading中编辑、重复Enter／form零重发、受理后新草稿保留、随后连续发送，以及逐帧原生节点、透明度、焦点、边框和光圈稳定；原四组Markdown、折叠、历史和冷重开同跑。UI／Desktop类型、UI Desktop构建、格式、边界、测试归属及文档检查通过；仍仅为浏览器生产renderer与隔离桥，不扩展Electron安装、真实Service／Provider或其他平台资格。本机原始证据已缺失。
[transcript](../src/native-transcript.ts)以已保存用户消息的`originCommandId`提供稳定`presentationKey`。继承记录不能借用当前投递身份；相同正文不会用于关联，独立两次输入保留两条。稳定标识只负责展示，不替代物理消息ID、业务回执或操作权限。[首条消息回归](../test/isolated/native-new-conversation-dom.test.tsx)核Markdown与附件在延迟选择／历史交接过程中的原节点；[transcript回归](../test/isolated/native-transcript-dom.test.tsx)核当前输入、已保存消息、选区、两条同文与冷挂载。

已有会话按发送时的输入快照，在同一次 Renderer 更新中插入发送占位并隐藏该次提交的正文、引用标记和附件。主进程先发布的待确认日志不能把仍在等待本次提交回执的界面切到未知状态，原会话草稿仍由受理回执按原快照核销。失败或结果未知时恢复原文，期间编辑过的草稿按快照身份保留。[发送浏览器夹具](../test/prompt-send-browser-runner.fixture.ts)的 `--sending-only` 在 Windows／Chrome 158 的深浅主题和 1280／800px 窗口核对了首帧清空、输入焦点、历史先于回执、失败恢复、发送期间继续编辑及冷重开。结果覆盖生产 Renderer 和隔离测试桥。

首条输入的回复进度由 [Native](../src/native.tsx) 按原 Store、会话及提交身份投影。提交当帧显示本地准备，原 Run 接管前保留该状态。确认 Run 开始后由[首发进度](../src/desktop/use-first-reply.tsx)或正式会话显示本轮计时。模型派发和首段正文到达时计时继续，当前思考按实际内容显示。已核实的 Run 和本地状态用原提交身份共享一个会话展示节点，确认执行后不会因之后的读取交接重新显示准备。模型重连、终态及提交失败继续用所属的真实事实。[会话控制器](../src/controller.ts) 直接消费会话协调返回且已核实的新 View，成功路径省去一次相同的 GET。[首条消息回归](../test/isolated/native-new-conversation-dom.test.tsx) 分别暂停受理、选中、Run 和模型派发，并核对首个流式正文与终态。

2026-11-11，macOS arm64／Electron 44.3.0，隔离实窗连接真实本机 Service 与分段测试模型。首个可见回复状态从旧版约 377ms 提前到修后约 5–9ms，与用户消息同帧出现。最终 595 帧覆盖首轮、流式追加、手动上翻、事件流断开和恢复、终态先于最终历史约 230ms、切回会话及模型失败。首段正文出现前状态行位置一致，首段正文按完整高度进入。断线复现了旧 View 上界落后于已读正文，导致回复消失和滚动归零。修后 [历史读取](../src/native-history.ts)拒绝用落后上界替换同一会话已读正文，断线状态显示在会话标题栏。断线、续流和最终接管都保留单份正文、输入焦点、下一条草稿及原上翻位置。模型失败在原会话显示，Renderer 冷重开保留一条用户消息及原失败，未再次请求模型。旧版和修后样本、截图在本机隔离测试目录。相关回归见[历史高水位](../test/native-history.test.ts)、[连接状态](../test/isolated/native-history-presentation-dom.test.tsx)及[三段模型与工具实窗](../test/isolated/native-reasoning-render-electron.test.ts)。

[首发选择接管](../src/desktop/use-session-selection.tsx)将等待期间写下的草稿交给目标会话。准备页清空后，清理请求绑定新的空草稿快照，排在目标保存之后。目标写入失败或用户继续编辑时，保留原副本，等同一目标下次保存成功后再核对。新打开的准备页有新编辑时，旧请求不能覆盖它。退出仍核对未保存和结果未知的写入。[草稿交接回归](../test/isolated/native-new-conversation-dom/attachments.cases.tsx)覆盖选择前后编辑、延迟写入、失败恢复与退出。

2026-11-07，`0bf501bc` 后续首发接管修复：已受理但目标选择或模型目录尚在读取时，准备页中的继续输入和显式清空仍写入原创建目标的草稿缓存；准确目标接管完成后清除准备页副本，自动读取恢复沿同一收尾路径，不能把新文字留给下一次新对话。[Native 新对话回归](../test/isolated/native-new-conversation-dom.test.tsx)新增 accepted 后分别延迟选择和模型目录的四种情景，原码实际出现新文字被回执前草稿替换，修后核目标草稿、原输入节点、零重复发送及新准备页空白。Linux x64／Bun1.4.4 的定向 DOM 回归 1 项／80 断言、原新对话整文件 108 项／2287 断言和 Desktop 类型检查通过；该证据不是真实窗口或安装包验收。独立依赖安装的原生文件 postinstall 因缺少 Cargo 未完成，未据 DOM 结果声明原生文件能力通过。

隔离[发送浏览器夹具](../test/prompt-send-browser-runner.fixture.ts)使用生产`NativeDesktop`与编译CSS，仅由测试桥分开受理、历史保存和回复阶段，保存测试历史供页面冷重开；Agent返回原提示词以比较用户与Agent消息展示。逐帧核首次绘图、正文节点、尺寸、透明度和消息数量，并核原文编辑、原生撤销、输入法、完成、刷新与缓存返回。另核单独／末尾标题、引用／列表内标题、标题后正文及末尾分隔线的实际边缘样式，以及长消息默认收起、内阴影展开、手动状态接管／缓存保留、冷重开重置、键盘展开／收起／隐藏操作定位与矮窗口下结果未知提示可见。控制只存在于测试制品，普通dev／prod诊断常量保持关闭。此范围不代替真实Service／Provider、完整安装版Electron或系统断线资格。

早一轮Lexical子集的验证不作为当前三处统一GFM的验收依据。此前沙箱组合运行中的真实Core压缩曾在`client.connect`返回`network_outcome_unknown`，同一完整transcript文件在宿主复验通过；该环境失败未被解释为Electron体验通过。本机原始证据已缺失。

2026-11-07，Windows x64／Bun1.4.4／Chrome156.0.8078.80，在`556398400`基础上的早期手写编辑阶段完成共享Markdown编辑器：13个完整定向文件216项／5406断言通过，覆盖编辑、语法与缓存、公式、流式、复制、阅读滚动、首条消息、真实transcript和正文读取；UI581文件／Desktop1283文件类型、UI Desktop构建、边界与测试归属检查通过。深浅主题×1280／800px四组生产页面核全选完整源文、表格单元格与撤销、Chromium组合输入提交／取消、提示块编辑、代码与公式源码修改及后续输入、三处语义DOM与排版、占位→受理→保存→Agent回复、缓存返回和冷重开。每组投递接管正文child/text变更为0，气泡节点、尺寸、透明度和消息数量保持；冷重开源码→图像的正文尺寸与阅读位置保持。另逐步观察未知结果保留原文、确认后接管且零重发，修复前后证据及依用户要求实际体验验证仅用浏览器；阶段由隔离桥控制，不代表完整安装版Electron、真实Provider或其他平台资格。本机原始证据已缺失。

用户先否定手写编辑体验并选择Milkdown，随后明确取消提示词输入中的Markdown渲染；当前已移除两套编辑内核，早期编辑验证不作为原生输入的验收。2026-11-07，Windows x64／Bun1.4.4／Chrome156.0.8078.80，`556398400`加当前工作树：13个完整定向文件211项／5385断言通过，覆盖原文输入、语法与缓存、公式、流式、复制、滚动、Native首发、真实transcript及正文读取；UI581／Desktop1283文件类型、UI Desktop构建、边界与测试归属通过。`bun apps/desktop/test/prompt-send-browser-runner.fixture.ts`四组深浅主题×1280／800px生产Native renderer页面核原文、不渲染输入、同文跨会话原生撤销隔离、撤销／重做、中文组合输入提交／取消、Enter／按钮立即发送、受理、历史接管、Agent同文回复、缓存返回和冷重开；用户与Agent的语义DOM及逐元素字体、行距、表格、公式样式一致。接管期间正文child/text变更为0，节点、尺寸、透明度和消息数量保持；首次与冷重开图像生成前后正文尺寸及阅读位置稳定。四组各补10种消息边缘场景：末尾标题外边距为0，独立标题仅保留气泡上下各8px内边距，标题后正文仍保留分隔线与间距。长消息在1000px窗口中气泡为360px，560px矮窗口中正文裁切区为264px；展开保持完整DOM，受理和历史接管不重置选择，收起及键盘访问隐藏内容保持操作可见，结果未知保留原始草稿和裁切区外恢复提示。实际体验验证只使用浏览器及隔离桥，不代表完整安装版Electron、真实Provider、系统断线或其他平台资格。额外旧内容夹具在与Markdown无关的设置页标题字重断言处失败：未修改的HEAD规则为500，旧断言要求600；该完整夹具未计入通过。本机原始证据已缺失。

[桌面会话](../src/native.tsx)通过 `SessionPage.onOpenMessageLink` 接收用户消息、Agent 回复和网页来源的 HTTP／HTTPS 链接。`browserTabRequest` 在原会话和视图仍有效时选取该会话的消息浏览标签，沿 `browserRequest` 导航，由 Main 核验原会话、网址和控制资格。消息标签的 ID 随宿主原网页恢复，同一会话的后续链接复用它。消息内标题／脚注继续在原消息跳转，输入框编辑链接仍不导航。[Electron 回归](../test/isolated/native-browser.test.ts)覆盖鼠标、键盘、面板收起和加载中的链接切换。

2026-12-06 Windows x64／Electron 44.3.0 隔离窗口中，从默认空白页打开回复链接，收起面板后用 Enter 打开用户链接，再在第三个网页加载时用鼠标中键返回首个链接。依次核对同一标签 ID、目标地址和可见网页视图，系统浏览器请求计数保持原值。共享标签回归另核对手动新建页、关闭未确认后复用原页及会话切换。验证使用本地测试网页与原生浏览器桥接。

[系统外链入口](../electron/external-links.ts)仍处理未接入会话浏览面板的 renderer 新窗口请求。Main 只将不带凭据的 HTTP／HTTPS 地址交给系统默认浏览器，并拒绝创建应用窗口。延期投递前重核窗口与 renderer，拒绝本地文件、自定义协议和无效地址。浏览器启动失败显示“无法打开链接”。[Main 回归](../test/isolated/native-main-scheduling-lifecycle.test.ts)核接线、地址拒绝、页面变化／关闭与失败重试。

Windows 的系统浏览器外链、默认应用及工作区目录共用[桌面交接](../electron/windows-desktop-shell.ts)。设置与文件预览的 GitHub 链接也经过该入口。Main 在退出时收束交接助手，Explorer 启动各外部应用。打开所在文件夹时，Electron 通过文件管理器定位原文件并保留选中项。 [Electron Windows 文件管理器实现](https://github.com/electron/electron/blob/v44.3.0/shell/common/platform_util_win.cc#L251-L294)

2026-11-02，Windows x64／Bun1.4.3／Electron44.3.0，`840f71b31`加本次链接修复：`bun test --parallel=1 --max-concurrency=1 ./apps/desktop/test/isolated/native-main-scheduling-lifecycle.test.ts`为33项／388断言通过；`bun test --parallel=1 --max-concurrency=1 ./apps/desktop/test/isolated/native-browser.test.ts`为1项及实际窗口断言通过，Desktop typecheck、定向Biome、边界、测试归属及文档检查通过。隔离夹具另启用真实系统打开，在可见回复上实际点击 Excalidraw，Main准确交出原GitHub地址，系统Chrome出现对应项目标题；全过程记录原聊天仅一条回复、相同页面地址和滚动位置，无脚本错误。Computer Use随后因无法可靠识别浏览器当前URL而停止，浏览器页面截图未完成核验；自动回归中的系统打开端口为替身，真实点击仅覆盖本机隔离组件窗口，不代表完整安装包或其他平台资格。生产renderer诊断常量保持关闭，未调用模型。本机原始证据已缺失。

用户消息的图片和普通文件通过 `SessionPage.renderMessageAttachments` 从正文气泡中分离，由 [NativeUserImages](../src/native-user-images.tsx) 接入[共享 Attachment 列表](../../../packages/ui/src/desktop/MessageAttachments.tsx)，沿原文件后图片的顺序显示，超宽时横向滚动；正文、时间和复制归原消息。首次发送及已有会话发送冻结附件名称，有缩略图时由[窗口显示缓存](../src/native-image-previews.ts)为发送卡片单独持有显示 URL。缓存按会话、命令、图片摘要、媒体类型和字节数匹配，草稿释放不会使已挂载的缩略图失效。历史读取和原件核验完成前，发送缩略图只用于展示，不提供原图访问。核验完成后转入历史缓存，淘汰或缺失时使用原读取流程。原输入身份、图片暂存、文件引用、读取与失败重试不变。空正文且没有需显示的真实格式／读取状态时不创建正文内容。产品尺寸和操作归[桌面手册](../../../docs/handbook/clients/desktop/README.md#提示词与附件)。

待发送图片及 [NativeUserImages](../src/native-user-images.tsx) 的用户／工具图片组接入同一个[共享图片预览](../../../packages/ui/src/desktop/ImageGallery.tsx)。草稿原图沿已选择 File 的原生命周期提供，移除即拒绝后续读取；历史原图沿原 `input.image` 或子 Agent 图片 reader，在每段读取和 SHA-256 校验前后核对准确 scope、可读性及取消，只读取当前选择的一张，继续共用逐桥串行队列，不从512px缓存恢复原图。投递占位仍只有名称，不借用草稿 URL。[图片资源 owner](../src/native-image-previews.ts)统一管理缩略派生和原始 Blob，但二者预算独立：派生缓存保留128项／32MiB，待转换输入最多8项，通常合计32MiB但允许一张超过该缓存预算的已准入原图独占处理；原图桶最多32项／64MiB，单张超过64MiB时跳过原图缓存而不拒绝显示，按准确scope激活周期token、消息／索引／完整引用和已核metadata分隔。每次点击放大历史或工具图片仍由 Main open 重新准入并核 hash／类型／大小，命中只省去Root分块、再次SHA和新Blob；Main原Artifact读取与权限复核不被缓存替代。已验证的缩略图原源可供同scope原图命中，512px结果不充当原图；草稿仅复用既有File的稳定Blob，不另存一组副本。scope、读取资格、隐藏和卸载退休token，迟到结果不可回填；明确Main拒绝，包括close ACK中的拒绝，不能发布缓存Blob。放大展示关闭时退休原生展示会话，原图读取继续受原离屏及取消规则约束。

原图浮层与权限确认共用 [Native 模态底座](../electron/native-modal-surface.ts)的透明全窗 WebContentsView、原生置顶、输入围栏和焦点生命周期；右侧网页／文件不撤下，正式确认层始终优先。两种浮层分别拥有固定类型的桥，确认的 `presented` 决定准入保持不变。[图片宿主](../electron/native-image-gallery-host.ts)只向独立 Renderer 转交当前图片的最多16MiB显示副本与有限组信息，原始图片不在该Renderer解码，拒绝远端 URL、文件路径、任意应用调用和下载；其独立会话 ID 退休后不接收迟到展示。ready展示DTO附带Root同一不可变Blob的不透明版本，独立[Renderer缓存](../src/native-image-gallery-url-cache.ts)仅在当前ready准入后复用同会话／项／版本的URL，最多32项／64MiB编码字节，并以显示档位长边²×4的保守估算控制128MiB像素缓存；当前显示与候选URL临时保活，目标解码提交后才释放旧项。重试退休目标缓存，关闭／隐藏／会话结束全部revoke；任何组id、名称或准确source身份变更先关闭原会话。RGBA估算不是Chromium实际私有内存；IPC复制、其他owner及解码器开销不计在该缓存预算内，也不是全客户端heap承诺。同一活动会话短暂同步时，[会话页面](../src/desktop/render-session-page.tsx)保留当前图片展示和分组，暂停新读取，原图缓存令牌仍按读取资格退休。切换会话、失去读取资格、隐藏和卸载仍关闭浮层。[本机文件预览](../src/restorable-local-file-preview.tsx)只在同一来源、连接、选择和历史代次下保留已挂载的预览，同步期间不启动新的恢复请求。[图片浮层入口](../src/native-image-gallery-main.tsx)标记窗口平台，让顶部工具避开系统窗口按钮。原生图片层沿用只读展示范围，保留动图控制和高清区域请求，不接收原文件路径或下载、打开外部应用的能力。两层同时显示时保留合并输入围栏，关闭任一层不解除另一层；共享交互和原生合成验证分别由[图片 DOM](../test/isolated/native-image-gallery-dom.test.tsx)、[原生 Electron runner](../test/image-gallery-electron-runner.fixture.ts)及原确认宿主回归承担。[图片显示回归](../test/image-display-electron-runner.fixture.ts)还核对指针定位缩放、拖动、普通滚动、还原和选图菜单关闭。

2026-11-16，macOS arm64／Bun1.4.4／Electron44.3.0 的[隔离原生窗口回归](../test/image-gallery-electron-runner.fixture.ts)使用生产组件、Main 宿主及受控图片读取，最终 原记录 的32个检查点通过。512px缩略图放大后解码4096×2304原图，转交字节摘要一致；草稿、用户消息、Agent工具组及同名同字节第6项保顺序与独立身份。逐步核切图、缩放、键盘、关闭归焦、失败重试、普通对话框之上展示、权限确认双向叠放及两种关闭顺序、真实 Native Browser／文本文件预览在遮罩下保持、窄窗、150%界面缩放、切scope、挂起读取关闭后迟到不复活，以及第二原生窗口不带走图库或抢焦。32个检查点均取得最终系统合成截图，页面错误／运行诊断为空、下载为0、末段图片lease归零。共享 Dialog 的负位移曾在实窗暴露，已局部消除并复验全窗几何；早期失败夹具与修正过程保留。交互由 Playwright 驱动准确 Renderer，叠层画面来自 macOS 窗口合成，不据此授予系统物理输入穿透、完整安装发布、真实 Provider 或跨平台资格；未操作用户 Profile。本机原始证据已缺失。

同日用户实际切图反馈重新打开了逐帧体验验证，前述32点的最终状态与有限过程不证明切图没有空帧。修前 原记录 中，4次A↔B在零延迟草稿／用户／工具图的CDP绘制分别出现4／8／8个无原图帧；macOS约57–58fps窗口录像分别捕到3／5／4帧，用户图每请求延迟30ms时捕到49帧。三类采样频率不同，不混称同一帧全集。用户／工具每次含返回A均重传约316KiB、5块，zero完整读取约14ms，URL到load约1ms；立即撤旧图加重复读取是主要空白来源。当前共享UI保留已显示图与其原名称／序号，候选解码并核当前token后一次提交图像及标签；等待时仅在顶部序号旁延迟显示小圆环，无障碍标签提供目标序号和名称。下载和缩放暂停，失败时单列目标并可重试。最多当前与候选两个img，不预读整组；权限／scope失效立即清除而不保留旧帧。修后同环境、4096×2304／6图组的原记录分别记录4组各4次A↔B：RAF／CDP／macOS录像三类采样均无原图空帧，窗口录像每组230帧；名称／序号错配及忙碌时缩放可用均为0，URL创建由5降至2。缓存已暖的用户／工具选择仍各4次open／close，但Root分块与字节为0；延迟30ms准入期间旧图保持，这不代表Main Artifact I/O被省去。相邻系统合成帧24→25核到原图1和1/6直接替换为原图2和2/6，候选此前仅显示独立目标标识。快速B→C及迟到B、失败D保留C与原3/6并单列D4/6、重试、源移除、readAvailable与scope撤销均有过程截图和记录。随后重新构建的原记录再次通过全部32点，页面错误为空、下载为0；保留一条Electron sandbox扩展路径诊断，不据此授予完整安装或物理输入资格。此前一次完整夹具因自行重建失败源函数而触发正确的组身份撤销，固定夹具源身份后重跑通过，未放宽生产身份规则。本机原始证据已缺失。

独立复核随后复现同版本Retry的loading／ready被React合批时不重新准入；仅为Viewer增加Main投递序号，本地Retry本身不能借旧ready重新准入，重复ready仍复用URL。该小修之后的最终制品由`--retry-decode`隔离原生夹具补验，原记录核一次decode拒绝后保留A及1/6、目标B错误与2/6分开，点击重试后相同Blob版本提交B并恢复缩放，关闭释放全部URL；187个RAF采样均有原图且标签一致，系统合成过程截图和录像保留，错误／诊断／下载均为0。精确合批由[Viewer DOM回归](../test/isolated/native-image-gallery-viewer-dom.test.tsx)先失败后通过，实窗不宣称稳定制造该React批。此前4组逐帧及32点运行早于投递序号小修，其源码清单明确归档；布局、原图授权与原生模态机制未变，复用该范围证据而不将旧录像标作最终二进制。最终9文件组合127项／1190断言、全仓7697文件／11项目类型通过；独立9文件111项／1084断言通过。额外工具图标、旧摘要及历史viewport节点身份的5项回归，在完整冻结修前源码与当前源码均同样失败，未修改这些无关断言，也不宣称全仓测试通过。本机原始证据已缺失。

2026-10-23，Windows x64／Bun1.4.3、Chrome155.0.8059.85、`7af0dee6b` 加本次附件工作树：[图片浏览器夹具](../test/image-previews-browser-runner.fixture.ts)的 `--attachments --observe` 在生产组件与样式中逐步观察深浅主题×1280／390px的发送占位→保存预览、滚动两端→键盘回翻、刷新→缓存切回、失败→仅附件→重开；正文位置、消息顺序、时间／复制数量和横向溢出均核对。发现并修正仅附件消息被空正文过滤、失败边框跨附件和窄屏焦点裁切；最终 `--attachments` 四组通过，并补核重开图片就绪与焦点轮廓。[首条消息DOM回归](../test/isolated/native-new-conversation-dom.test.tsx)70项通过，包含文字＋文件／仅文件的延迟选择与历史接管；图片读取、输入附件、消息复制及阅读滚动定向回归通过。此为隔离生产组件及受控桥接验收，未取得本轮完整安装版Electron、真实模型或其他平台资格；既有嵌套 `@keyframes` 编译提示保留。本机原始证据已缺失。

消息内容通过[共享 Markdown renderer](../../../packages/ui/README.md#markdown-消息内容)显示 Mermaid、语法高亮／diff、提示块、公式及消息内标题／脚注跳转。主消息、子详情与后台正文沿原 `NativeModelOutputMessage` 复用；本文不扩展 Web 或 TUI 的独立展示能力。普通流式正文每条回复共用一个渐显进度，跨行内节点及换行继续向前。共享渲染器以六组可复用的 `StaticRange` 绘制范围保持连续 Text 与原用户选区。较早的正文随到达速度加快而先显示，绘制只覆盖短尾部。公式语法已加入 Worker 的同一固定 parser，图表／KaTeX排版留在 renderer；纯Worker入口不引入DOM或可视化库，原CSP、Main IPC、完整正文核验与复制资格保持。

2026-10-25，macOS arm64／Bun1.4.2、Chrome155.0.8059.86、`ccd1201d5`加本次样式工作树：`bun apps/desktop/test/markdown-content-browser-runner.fixture.ts`通过1280／390px及深浅主题，核代码底色／无外框、行内代码小圆角／无底线、引用、五类提示图标和标题、链接悬停／键盘聚焦、输入编辑、准确源码复制与原图表恢复。五类提示标题对实际合成底色均至少4.5:1；表格原字号、内边距、网格与透明表头保持。实际浏览器逐步观察深浅切换、图表生成、流式开始→追加→完成及390px换行；同一500px视口下表格的样式和几何与改动前完全一致，代码和行内代码的原节点在追加／完成后保留。原`bun apps/desktop/test/streaming-render-browser-runner.fixture.ts`四组场景通过，核选区、手动阅读、缓存返回和完成状态，仅后续链接优先级与提示标题配色由前述内容夹具重新构建核实，未改变流式管线。六个Markdown／代码复制／正文复制／输入编辑／流式／滚动回归逐文件独立运行通过27项／1073断言，UI与Desktop typecheck、定向Biome及文档结构／影响检查通过。此为隔离生产组件与受控Native桥接验证，未重验完整安装版Electron或真实Service／模型；既有嵌套`@keyframes`编译提示保留。本机原始证据已缺失。

2026-10-22，Windows x64／Bun1.4.3、`beabc9628` 加本次Markdown工作树：[内容浏览器夹具](../test/markdown-content-browser-runner.fixture.ts)用生产Vite资产、原生产CSP和Chrome155.0.8059.85通过1280／390px，覆盖深浅主题、五类图表、未闭合围栏、错误后恢复、源码复制、脚注往返、读取暂停和会话缓存切回，未发起外部资源请求。实际逐步观察生成占位→图表、源码展开→切会话→恢复、错误→修正及主题变化，并修正默认阴影与小图放大；字体从本地资产加载。[纯Worker构建回归](../test/native-markdown-build.test.ts)核新增公式树仍可在无document／window／Node的VM运行；组件与输入编辑证据归[UI owner](../../../packages/ui/README.md#markdown-消息内容)。此为隔离生产组件验收，未取得本轮完整安装版Electron或其他平台资格；保留既有嵌套`@keyframes`编译提示。

2026-10-23 补充 Windows x64／Electron44.3.0 实际窗口验证：同一工作树通过 `buildNativeDesktop` 构建普通 Main／preload／生产 renderer，`testDiagnostics:false`，连接真实配套 Service、独立 Profile 与本机兼容 SSE Provider；没有使用开发 HMR 页面或用户配置。由普通输入框发送一次请求，人工逐段观察10段输出：未闭合行内公式保留原文，补全后排版；块公式增量补全正常；Mermaid 未闭合围栏显示源码，闭合后经过绘制提示成为流程图／时序图；追加正文与表格没有重复图表，表头下边线与其他表格边线一致。手动上滚稳定后追加内容保持阅读位置，返回最新恢复跟随；错误图表回退源码，后续合法图表与公式正常显示。完成时运行指示消失、复制按钮出现、正文保持一份；源码展开后切换会话再返回保留展开与阅读位置，深浅主题均可读。正常退出并冷重开后，原图表、公式与完成状态读回，Provider 总请求仍为1；两次 Main 均退出0，准确所属 Service PID 已消失。本次不新增生产代码改动。范围仅为当前 Windows 隔离构建的上述实际操作，不代表正式安装包、远端模型、其他平台或所有流式分段组合；此前浏览器与组件回归证据继续按原范围适用。本机原始证据已缺失。

2026-10-23 主题色修正：用户指出流程图／时序图缺少主题色，确认原 adapter 将全部线条映射为正文色。现改为深浅主题各自的蓝色节点边框／箭头和青色生命线／辅助边框，继续透明底。`bun apps/desktop/test/markdown-content-browser-runner.fixture.ts` 在 Chrome155／1280与390px下通过；新增解码图像像素断言核对蓝色确实绘出、时序生命线有青色、背景主要透明及深浅切换，页面错误和外部请求为0。生命周期隔离回归1项／22断言、UI与Desktop typecheck、定向Biome通过。再用当前生产renderer、`testDiagnostics:false`、原独立Profile和真实Service构建Electron44.3.0窗口，冷读原消息并实际检查亮／暗流程图、时序图与主题切换：颜色更新，文字可读，阅读位置保持；切换后先保留旧图再异步替换，不承诺颜色与页面背景同帧变化。此增量只复验主题色，前述流式时序／冷读等证据按未变化范围复用，不据此扩大安装或平台资格。

产品操作见[桌面手册](../../../docs/handbook/clients/desktop/README.md#提示词与附件)。[共享 Composer](../../../packages/ui/src/desktop/Composer.tsx)按 MIME／图片扩展名分流。图片保留现有字节流程。本机 Main 启动的 paired Service 显式启用本地文件引用：普通 File 有 Electron 实际路径时，只发送原路径，不读取或复制字节、不扩大权限；Agent 按现有权限读取当时版本，源文件移动或删除会按真实工具错误处理。未发送引用随窗口／连接换代释放，不自动重放；历史路径不是内容快照。无实际路径或非本机资格的普通 File 由 renderer 分块读取，每块至多 64 KiB，经闭合 IPC 交给 [Main 准备 owner](../electron/input-files.ts)，不让 renderer 自报路径触发 Main 任意文件读取。每窗口最多 128 个准备项，单项及总量至多 256 MiB；显式取消、移除与换代终止所属准备并释放 Main 项，上传在途保留预算直到真实完成。

新会话先创建准确 Session，再将冻结准备项通过 Service 流式发布为 Artifact；稳定导入 ID 绑定 Store／Session／draft ID。ACK 丢失先 GET 原导入，同 ID 不重复创建逻辑附件。调用 journal 保存已准备引用，原 command 接纳事务完成绑定；未知提交保留原意图而不盲目重新发送。历史附件和占位仍使用原文件名，该导入回退路径不依赖源路径；本机直接引用仍依赖源路径。未发送草稿仍仅保窗口生命周期。旧路径附件不静默转换。

2026-10-23，`ba34a2e6d` 加本次会话文件工作树、Windows x64／Bun1.4.3：[普通附件 IPC 回归](../test/isolated/native-session-files-ipc.test.ts)实际构建生产 preload，在 VM 中接入真实 Main handler、NativeCaller、Service HTTP、SQLite 与 Artifact，31断言通过。准确 sender、未完成／已释放／换代准备项和传入字节复制均核对；在实际 Windows Artifact 临时文件写入边界注入一次 ENOSPC 后，确认临时文件关闭并删除、输入导入与绑定均未形成、无 command／caller journal／模型调用、原文本草稿保持。解除故障后直接复用原准备 ID 和原字节重试，随后分别丢弃成功上传与 command 的 ACK，确认 GET 查回原导入，只有一次成功上传和一次 command POST。重建 caller 后首次 GET 再丢回执，第二次只查回原 command，原消息绑定、完整 Artifact 字节与模型调用数保持。此为实际链路写失败注入，不是物理磁盘满额资格；Electron 传输和此例私有 UI 数据端口为替身，也不代证完整 Electron 进程冷恢复。

[普通文件 DOM 回归](../test/isolated/native-input-files-dom.test.tsx)接真实 Main 准备 owner，核活动 FileReader 上显式 AbortSignal 取消及 scope 换代均不 append／finish、不生成 ready 草稿，并释放准确准备项；重新选择随后成功。本例本轮1项34断言通过；[Main 字节回归](../test/input-files.test.ts)的原预算与字节合同证据继续适用。取消后的用户全过程观察仍以上述浏览器证据为准。

2026-11-13，Mac arm64／Bun 1.4.4、5b4f1de 加本地引用工作树：[独立 Electron 夹具](../test/local-file-references-electron-runner.fixture.ts)以 Electron 44.3.0、真实 preload／Composer／附件 owner 验证附件菜单选择、同名不同目录、普通 PDF 路径、CDP 磁盘文件 drop、连接代次清理、无路径与非本机能力回退。本机路径零字节 IPC；回退在此夹具使用 Main 应答替身，不代证 Service，完整导入及丢失回执沿 [IPC 测试](../test/isolated/native-session-files-ipc.test.ts)另验。新增路径引用随原 command 在真实 Node 冷恢复测试中保持，原 POST 只有一次。权限与 PDF 测试分别核现有门控和实际 PDF worker，不调用真实付费模型。完整产品启动、真实审批 UI 与 Office 原生应用仍非本夹具资格。

[真实 Node 冷查](../test/isolated/native-caller-journal-host.test.ts)使用 Node24.15.0、真实私有 SQLite journal 与 Profile 准入：原 `run.start` 携普通附件，在真实 HTTP 接纳后断开回执并强制退出 caller，冷进程首次 GET 再丢回执，后续只 GET 查回原 ID／摘要／scope，零重发；原附件绑定与字节仍可读。另两例核合法恢复活动 Run 后的 `input.steer` 原 ID 查回及已完成原公共 Run 的冷查，三例共102断言通过。冷重开本身不启动新模型或恢复业务效果。既有 `execution.cancel` 子进程夹具依赖 Unix Shell，在本机仍为 `shell_unavailable`；该独立平台限制不由附件或 command 查回测试取得资格。

[文件入口](../electron/file-changes.ts)保留原消息／执行回执核验；默认读取版本增加 5，旧 3／4 保持可读。打开 Profile 中的输出或方案时，先通过当前 Session 的 Files／Planning 查询匹配准确绝对目标，再核实际目录身份、规范路径与单链接；其他受保护路径仍拒绝。历史预览与“打开当前文件”的含义分开，外部编辑不会改变原保存的预览。

会话输出的中文／含空格文件名与Files、备份共用[纯名称／路径合同](../../../packages/agent/src/tools/session-output-path.ts)。Native只在路径语法通过后继续查询当前Session的准确登记并重核物理对象；合法中文名不再被额外的ASCII正则排除，未登记、其他Session、受保护目标与旧frame仍沿原边界拒绝。相关真实原生Files读写／Fork／备份恢复与Main受管文件回归分别归[Files owner](../../../packages/agent/src/tools/files/README.md#会话文件与-pdf)和[test/native-file-changes.test.ts](../test/native-file-changes.test.ts)，不从纯语法通过推定编辑器窗口资格。

开发热更新后的旧 preload 可能缺少 `fileReferences`，旧 Main 也可能拒绝图片暂存方法。[窗口适配器](../src/native-input-images.ts)把原 `invalid_native_request/native_host_operation_unavailable` 识别为附件接口尚未加载；缺少文件路径解析 port 时以有限 `file_picker_restart_required` 错误交给共享 Composer，图片暂存直接保留明确的完全退出／重新启动提示。普通选择失败仍可重试，不展示原错误细节、不清草稿或重发。取消选择返回空列表。[窗口回归](../test/isolated/native-input-images-dom.test.tsx)与[编辑器回归](../../../packages/ui/test/isolated/prompt-editor.test.tsx)分别核旧协议、普通失败、取消和原草稿保持；主进程仍按原开发边界显式重新启动。

直接图片经[封闭 IPC](../electron/native-ipc.ts)分块进入 [NativeInputImages](../electron/input-images.ts)：每条输入最多 10 张，每张 16 MiB，窗口保留总量最多 128 张／64 MiB，核连续 offset、完整大小与 SHA-256。UI 在读取前拦截超量；[草稿 owner](../src/native-input-images.ts)再次核已有与新增，IPC／Main 发布独立核每次输入的数量。Renderer 在任何读取前预留全部已选图片的窗口预算，跨添加批次串行准备；[原生异步编码](../src/input-image-encoding.ts)以可取消 FileReader 完成摘要读取及 32KiB Base64 分块，避免逐字节字符串数组和整图 Data URL，摘要 buffer 不跨后续编码保留。移除或退出取消所属 reader，排队任务不再读取。Main 在原输入 journal 准备前，按准确 Store/Session 发布图片 Artifact，只有准入成功才把稳定引用放入正式命令。截断 PNG 在上传准入阶段失败，原草稿和图片仍可编辑，失败批次不进入模型请求。Provider 请求由 AI 转为内联 Base64，不使用外部托管或 Provider file ID。原 Command 与未知回执继续按原查询处理，不在窗口重开时重放上传或发送。未发送图片与本地普通附件按当前Store／workspace／会话保存与冷恢复，不因重开自动发送；成功受理按已确认版本清理此次冻结的附件 ID。

历史图片由 [Main reader](../electron/input-image-reads.ts)从已观察的准确消息取得引用。首次准备及未命中时，Main 核当前 generation／viewSelection／historyEpoch，完整 Client Artifact 校验后分块交付。[Renderer](../src/native-user-images.tsx)再次核大小／EOF／SHA，在可见区域前后 160px 内自动准备缩略图。读取等待 close 回执，预览准备完成才接纳下一项，同窗口 bridge 按序执行。加载、错误与重试共用固定预览区域。同一张历史图片预览失败后，切回缓存会话、恢复读取资格或重新进入可见区都会保留重试按钮。手动重试成功后清除错误，消息或图片引用改变时重新核验。离开阅读范围或关闭工具详情会取消未完成的读取并卸下图片。普通历史同步可保留原卡片和已验证画面，切换观察范围取消旧读取。CSP 只允许本地 blob 图片。

[窗口显示 URL 缓存](../src/native-image-previews.ts)保留已核验的 512px 缩略图。再次进入视口或重新展开，在当前允许读取且代次、选择、历史 epoch、子会话句柄、消息及图片引用准确匹配时直接复用 URL，无需打开新租约或转换。窗口显示缓存按编码字节加 RGBA 估算约束为至多 128 项／32 MiB。缓存淘汰后已挂载的卡片保留画面至释放，挂载项仍计入原 UI 资源预算。隐藏窗口或关闭连接释放窗口显示缓存，明确的 Main 读取拒绝退休对应范围。点击放大仍经 Main 重新准入并核对所选原图，显示缓存不授予读取资格。相关取舍见[会话缩略图复用](../../../.agents/notes/implemented/bug-fix/2026-12-05-conversation-thumbnail-reuse.md)。

[窗口缩略图缓存](../src/native-image-previews.ts)由附件 owner 按 bridge／generation／当前Store创建，输入区和历史正文共用。原图先完成当前读取与SHA核实，再按完整hash／媒体类型／字节数／转换版本复用派生结果；普通重绘、viewSelection和historyEpoch变化不失效派生内容，缓存不替代Main准入或原始校验。相同原图的在途请求合并，单个调用者取消不影响其他调用者，最后一个取消则取消活动解码申请或移除排队项。完成后只缓存派生Blob与尺寸；LRU最多128项，按缩略图编码字节＋宽×高×4估算合计32MiB。待转换原始输入包含活动项在内最多8项，通常合计32MiB；一张较大的已准入原图可以独占队列，不以缩略图缓存预算拒绝它。已显示URL的保留仍受原正文资源owner或草稿生命周期管理，不随派生LRU淘汰而撤销。清范围／卸载取消所有任务并清缓存；失败不缓存，迟到解码答复不能恢复已取消的结果。

[显示任务适配器](../src/native-image-preview-worker.ts)沿用可注入的任务接口，默认通过独立bytes-only桥把已准入原字节交给[Main显示服务](../electron/image-display-service.ts)，Root不再用createImageBitmap或Canvas解码原图。[固定 sharp 子进程](../electron/image-display-child.ts)在离线渲染前把办公软件导出的[文字框](../electron/svg-text-boxes.ts)转成静态 SVG 文字。转换覆盖原图和 `<image>` 直接嵌入的一层 Base64 SVG。`href` 优先于 `xlink:href`，允许 UTF-8 字符集声明及 Base64 换行。两层共用 XML 声明处理，剥离普通 SVG 文档类型声明，不解析外部定义或展开内部实体。XHTML 列内每个非空段落支持一个 `span`，保留空段落及 `white-space` 指定保留的换行，按各行字号计算整组高度并保留对齐和裁剪。只采用数值位置、字号、对齐、字重、六位色值及转义后的文字，不加载网页、脚本和外部资源。[解码回归](../test/isolated/native-image-display-service.test.ts)核对总览和放大区域的文字、嵌入层数及不受支持的标记。子进程输出保持比例、EXIF方向及透明度的WebP显示副本，缩略图长边512px，图库概览按视口／DPR及放大请求选择1024／2048／4096档；概览不足以显示当前细节时，再按稳定视口请求EXIF校正后的原图区域，单块显示副本最长2048px。原始大小按原图1:1坐标阅读；保留当前区域至新区域解码完成，最多当前／候选两块，快速滚动、切图和关闭取消旧请求。画质升级保留同一原图的缩放及阅读位置，区域失败在原位置重试。GIF和动态WebP的缩略图和默认概览使用首帧。可播放的 GIF 在图库提供播放与停止。显示副本不改变暂存、Artifact、SHA身份或模型请求中的原字节；预览失败仍不阻止已准备原图发送，历史卡片可重试。旧preload缺显示桥时明确不可用，不回退到Root解码原图。输出文件与本地图片链接使用同一解码服务及[受限区域资源](../electron/image-display-region-resource.ts)：坐标只能选取当前已授权私有快照，不携带源路径；每次解码前后复核原权限和预览身份，原文件与Artifact不进入预览页面。区域裁切降低浏览器持有的像素量，不保证PNG等格式无需解码整幅源图。

显示IPC只接受Root主frame的已拥有字节、媒体类型、档位及申请ID，不接受路径、URL或新读取权限；多窗口的取消和卸载各自隔离。[队列](../electron/image-display-service.ts)同时只运行一个固定解码子进程，最多8项等待；字节来源的等待预算256MiB，可信Main快照沿64KiB管道读取，不在Main整源分配。取消、超时及关闭等待实际进程结束；退出无法确认后停止新解码。每图源字节最多256MiB，与当前输出收集单文件范围一致；独立安全边界为128MP、单边65535、30秒解码与最多16MiB编码副本，不复用模型工具的16MiB／32MP合同。sharp关闭缓存并限制并发，子进程仍可能在PNG解码时分配完整像素；这些措施和RSS观察都不是操作系统硬内存限制。

Agent输出图片与消息本地图片链接在[右侧预览](../electron/output-preview.ts)使用同一显示服务，封闭manifest只暴露派生图，不把原文件交给浏览器解码。[本地句柄](../electron/local-file-preview.ts)对四种图片扩展支持同一256MiB源范围，使用64KiB流式只读快照并在前后复核inode、大小、时间、作用域及当前权限；取消或失败移除本次创建的快照，其他文件原64MiB读取边界不变。显示原件hash和输出Artifact身份不替换为副本hash。[构建](../scripts/build-image-display.ts)将固定child、打入JS的sharp闭包及相对路径原生assets同时放入dev与正式bundle，沿既有桌面专用布局不引入node_modules，并保存完整第三方许可；默认资产定位按运行时app路径，缺绑定失败关闭。历史Canvas方案的动机仍保存在[缩略图缓存取舍](../../../.agents/notes/implemented/architecture/2026-10-20-native-image-preview-cache.md)，其中原生Worker实现描述不代表当前解码路径。

2026-11-17，macOS arm64／Bun1.4.4／Electron44.3.0，图片实现以`4eaaa7d10`准备后，三方核入已发布附件修复`d7835bbd6`的独立工作树。最终[五入口原生夹具](../test/image-display-electron-runner.fixture.ts)的原记录通过40个阶段：四格式草稿／用户／工具图、输出图片与本地链接，65MiB PNG、96MP源图、1000×40000文字长图的1:1中段和快速滚动后末段，以及40000×2000超宽图在320px窄栏适合宽度。逐阶段截图核首帧标注、名称序号与文字可读，55个快切RAF采样无空白或图文错配；原上传／源文件hash保持，撤权关闭，页面错误为空。来源读取为受控桥，Main、preload、独立Gallery和codec为生产实现，不代证实际外部模型或完整安装发行。该轮进程RSS总和峰值1069.83MiB、关闭预览2秒后651.02MiB；总和包含共享页，不是私有内存或硬限。同树默认资产路径／搬迁codec回归及原附件冷重启回归通过；后者实际构建Main／renderer和五次独立冷进程，原持久化／受理核销语义保持。图片及组合定向测试首次history全文件在“重开当前会话”多出一次outputs.query而失败，保留原日志；未改源码或断言，原图片树、d783基线和集成树分别重跑该完整文件均25项／500断言通过，不将初次失败改记为成功。本机原始证据已缺失。

[内存压力夹具](../test/image-display-memory-runner.fixture.ts)另在原图片工作树保留三个完整报告：`image-display-memory-2pwFVL`为40张4K两轮、10张8K三轮、8张约12MiB噪声图两轮共126次选图，峰RSS1585.53MiB；`KLyRei`为10张8K、长图和EXIF6原始大小三位置共36段ROI，峰1062.33MiB；`i4tuiz`补长图全段文字与EXIF六段、100%标签，峰861.77MiB。三轮原件hash不变、失败重试／迟到关闭通过、自有进程退出；关闭Gallery后URL为0、清组后Root URL为0，但RSS没有完全返回起点。前两次driver因重载撤销图库或直接绕开选择入口失败，其报告保留且未计通过。

[缓存回归](../test/native-image-previews.test.ts)核合并、LRU、像素／条数／队列预算、取消、失败重试与scope清理；原[草稿](../test/isolated/native-input-images-dom.test.tsx)和[历史图片](../test/isolated/native-user-images-dom.test.tsx)继续核原发送字节、预览失败不影响暂存、门禁及URL回收。此前Canvas实现的[浏览器入口](../test/image-previews-browser-runner.fixture.ts)执行 `bun run apps/desktop/test/image-previews-browser-runner.fixture.ts`，仅使用隔离测试制品、生产组件和真实原生Worker，生成10张不同的4000×3000 JPEG，核512×384预览、转换时输入、历史刷新／会话切换／重选原文件不增加转换，以及完整原发送字节；另核PNG／WebP透明度、GIF及EXIF旋转。CPU减速仅是该历史实现的本机对照，不作为当前Native codec、实际低性能电脑、完整Electron／IPC或跨平台资格。

2026-10-20 Windows x64／Bun 1.4.3／Chrome155.0.8059.82的隔离生产构建中，正常／4倍CPU减速下，10图从选择到原始暂存完成分别约710／1213ms，重选约133／801ms（包含原图hash、编码和模拟上传，并非缓存查询耗时）；转换并发峰值1。两种条件下连续30次A→B→A、30次历史刷新及重选后，转换总数仍为10，各自两轮共20次原图暂存的字节全部相符。转换期间输入成功，无达到50ms的主线程长任务，冷准备最大RAF间隔分别50／43.7ms；这组证据不表示全程60fps。报告与截图输出于 该组原始材料。

2026-10-18 Windows x64／Bun 1.4.3，本任务工作树的[图片暂存](../test/input-images.test.ts)、[窗口草稿](../test/isolated/native-input-images-dom.test.tsx)、[IPC](../test/input-images-ipc.test.ts)、[历史读取](../test/input-image-reads.test.ts)及受影响的原草稿／首次发送／导航 DOM 测试已运行；隔离 Chrome 实测 Markdown 快捷输入、撤销、路径引用、图片粘贴、Enter 与 scope 隔离。实际 HTTP／Provider 映射证据归 [Service](../../service/README.md#图片输入协议)与 [AI](../../../packages/ai/README.md#图片消息)。未调用真实付费图片模型，不据此宣布安装或跨平台资格。

2026-10-19 Windows x64／Bun 1.4.3／Electron 44.3.0，在独立 Profile 与合成 Workspace 的普通 Native 开发窗口中，用系统文件选择器经 `+` 选文件并点击发送；真实用户配置的 `deepseek-v4-flash`／chat-completions、自动审核模式完成两场景。工作区内含中文／空格／方括号的 ini 文件实际 `files.read` 成功，最终回复准确合成标记；工作区外 ini 的同一工具返回 `file_path_invalid`，同 Run 的下一次真实 Model 正常解释拒绝。两个 Run 的持久记录均为 `completed`，各两次成功 Model、一次 Files；完整封存 Model 输入核实工具结果进入下一轮、外部文件及说明正文未进入模型，均无 `context_source_unavailable`。[越界装配回归](../../service/test/isolated/assembly-file-denial.test.ts)另1项／13断言通过。当前范围为手工原生窗口路径引用资格，不代表直接图片、PDF 正文解析、其他模型、完整安装或跨平台资格；不增加普通客户端诊断入口，用户 Profile 与配置保持。

2026-11-02 工具入口收敛：普通文件选择仍只发送路径；工作区外文本改由统一 `read_file` 读取，外部写入／编辑使用 Shell。私有资产和外部项目指令边界保持。下述 `read_user_file/files.read_path` 记录为原日期的历史证据，当前入口与验证归 [Files owner](../../../packages/agent/src/tools/files/README.md#统一读取工作区外文件) 和 [Service 回归](../../service/test/isolated/configuration.test.ts)。

普通宿主的外部只读工具曾遗漏于默认清单，上述强制工作区工具的拒绝测试不代表已选外部附件可用。默认补齐 `read_user_file` 后，同日同一平台／模型／自动审核模式重新在独立普通 Native 窗口经系统选择器选工作区外 ini，以普通“这是什么文件，读取实际内容”提问：模型实际使用 `files.read_path` 成功读取准确路径，回复实际字段值；原 Run `completed`、两次成功 Model、一次成功只读 Tool，完整下一 Model 输入包含准确文件内容，不包含同目录未选中的 `AGENTS.md`，无 `context_source_unavailable`。主输入和 `+` 仍只发送路径，不修改权限模式／配置、不复制文件或开放外部写入。当前默认装配归 [Service](../../service/README.md#默认装配与业务规则归属)，取舍归[Note](../../../.agents/notes/implemented/bug-fix/2026-10-19-default-external-file-read.md)。此证据限普通用户文本文件，不补齐二进制内容解析或其他模型／平台资格。

2026-10-19 同一平台／模型／协议的独立普通 Native 窗口补齐混合附件：经两个系统选择器选工作区外 INI 和直接 PNG，原正文保持，消息独立保存一个 `files` 和一个 `images`；两次 Model 成功、一次 `files.read_path` 成功、Run `completed`。最终准确回复 INI 两个合成字段、图片文字与两个红色方块，封存 Model 输入中的图片 Base64 与原文件字节完全相同，未包含同目录未选的 `AGENTS.md`，无 `context_source_unavailable`。本段补齐前述直接图片未知，仅覆盖真实 DeepSeek Chat Completions；其他提供商及 Responses 仍为受控 HTTP 映射测试，未扩为真实端点或安装资格。

同日 [Composer／草稿回归](../test/isolated/native-input-images-dom.test.tsx)核编码中切换 scope、继续编辑、移除准确图片后停止后继分块及 finish、所属 URL／暂存释放、另一会话附件与正文保持；[编辑器回归](../../../packages/ui/test/isolated/prompt-editor.test.tsx)核取消／迟到选择不进入其他会话。手工浏览器入口为 `bun run apps/desktop/test/input-attachments-browser-runner.fixture.ts`，只构建[独立测试入口](../test/input-attachments-browser.fixture.tsx)，不改普通客户端、用户 Profile 或权限。实际 Electron 44.3.0 窗口验证 12 个文件在 720px／380px 容器中保持单行、横向滚至末尾、准确移除及会话隔离。四张各 16 MiB 的小 PNG 补齐文件分别在 1ms／8ms 模拟分块回执延迟下完成编码，Data URL 读取上限 32768 字节、各四次摘要读取／2048 个分块；两次观测均无超过 50ms 的主线程长任务，最大帧间隔约 37.7／49.9ms。时间包含夹具回执延迟，不代表实际 IPC 吞吐、超大像素图片解码或其他机器性能保证；dev／prod 无该观测入口。

2026-10-19，Windows x64／Electron 44.3.0，统一入口在[独立浏览器夹具](../test/input-attachments-browser-runner.fixture.ts)中使用真实沙箱 preload 和系统多选，一次选择工作区外 INI 与 PNG：真实磁盘 File 路径解析成功、普通文件卡片与完成编码的图片缩略图并排显示、正文保持空白，只有图片触发一次摘要读取。夹具的图像 IPC 为模拟回执，此项不冒充新的真实模型发送或完整安装资格；原 Provider 映射未改。10／11 张边界、混选超限零附件 port、粘贴／拖入累计、分批预留、移除释放名额、Main 窗口计数，以及 HTTP 超限零模型请求分别由上述 owner 测试核对。

2026-10-19，本次 Windows x64／Bun 1.4.3／Electron 44.3.0 工作树针对流式抖动补齐验证：[Native 页面回归](../test/isolated/native-history-presentation-dom.test.tsx)核活动 Run 的连续历史扫描期间，图片自动加载且卡片、img 与 URL 不被重复重建；[预览生命周期](../test/isolated/native-user-images-dom.test.tsx)核六张可见图片只有一个活跃读取、视区／隐藏释放、切换后的排队取消与坏元数据零预览及显式重试。独立沙箱 Electron 窗口中，共享 Conversation 与真实 Native 图片组件使用合成 PNG 和受控 IPC 回执，24 次流式更新零向后跳，距底部最大偏差约 0.67 CSS px；12 次手动阅读更新中锚点和卡片高度偏移均为 0，切换后释放原 URL，返回后自动重新显示。此项验证实际浏览器布局与滚动，不代表新的真实模型或安装资格。

## 真实输入消息的唯一展示

[普通用户消息编辑重发](../../../docs/handbook/clients/desktop/README.md#提示词与附件)由[行内编辑器](../src/native-message-editor.tsx)修改原消息正文，附件保持原消息的完整集合。[编辑资格](../src/message-edit.ts)在界面和 Main 共用，空白正文和仅有已核实引用块的消息不提供编辑，延迟读取的长正文保留原有读取流程。Main 固定 Store、Session、目标消息、历史修订和点击时的模型选择，使用现有持久输入日志提交同一 Session 的 `run.start`。Store 先受理请求，随后在创建 Run 时将目标前的上下文选择和替代消息提交到同一事务。确认替代消息已保存后，当前聊天历史切到新选择。Main 用原持久命令确认结果，并继续处理权限、删除和目录事件。各会话的编辑稿和等待状态独立。编辑只发送原附件的标识，不下载重传其字节；Service 从原已保存消息核验并关联原件，Service 按新命令核验原件并独立绑定读取权限。审计记录及工作区保留。主动取消等待可中断尚未提交的准备；界面等候超时不发送取消，结果待确认时只查询原请求。迟到结果不能抢占后来选择的会话。

替代消息和新会话切点可分别到达。桌面以原重发命令关联已保存的输入，在两者均可见前保持已确认的消息切点。重发气泡沿用该命令的展示身份，避免旧轮次计时重新插入并改变阅读位置。[浏览器交互回归](../test/isolated/conversation-interactions-browser.test.ts)

当前会话有活动轮次时，桌面隐藏历史用户消息的编辑按钮，保留复制操作。轮次结束后恢复编辑入口。仍有未结算执行时不能打开编辑框，活动轮次或未结算执行期间也不能提交已有编辑稿。用户点击受阻控件时，现有 Toast 根据已确认的轮次、子 Agent、后台 Shell 或待核实状态说明原因。主进程拒绝和提交结果待确认同样通过 Toast 反馈，原编辑稿与查询原回执的入口保留。Main 在准备和派发前核对已观察的执行状态，Store 负责受理与提交时的同一执行组核对。

替代消息和旧尾部的删除可随不同的历史更新到达。过渡期间聊天区沿原消息的序号切点过滤旧尾部，待会话选择和已保存历史一致后接管。[浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)覆盖两种到达顺序。

编辑重发沿用普通输入的原会话准入，附件准备核对原引用。工作目录缺失时，已有会话可提交修改后的消息、手动压缩及权限模式修改。Main 按会话身份和权限模式修订提交切换，项目授权继续使用目录身份。网页工具的待处理审批沿同一张原卡提交，Service 复核原请求和当前权限。依赖目录的审批继续等待目录核验。 [会话界面回归](../test/isolated/native-new-conversation-dom.test.tsx) · [控制器回归](../test/controller.test.ts) · [配套 Service 回归](../../service/test/isolated/configuration.test.ts)

主输入通过本地校验并开始发送时关闭当前会话中尚未提交的行内编辑，使尚未返回的全文读取失效并恢复原消息。主输入框保留自身发送流程的焦点，已在途及待确认的重发仍由原编辑框归集结果。

2026-12-08，Windows 隔离 Electron 配套新 Service，以本机登录的 `gpt-6-luna`／Responses／`medium` 实测。连续两次 Fork 保留图片，共新增零次模型调用。在原会话编辑重发时，等待期间原回复和后续输入可见，替代消息保存后直接移除旧尾部。归档请求保留原前缀、新正文和原图片，Provider 输入为 7,555 tokens。回复保存和完全重开后，圆环均显示 7,563 / 262,144 tokens。模型准备拒绝和替代消息写入失败另由 [真实 SQLite 回归](../test/native-message-edit.test.ts) 验证。

2026-12-08，隔离 Windows Electron、真实 Service 和本机登录的 `gpt-6-luna`／Responses／`medium` 完成原会话多次重发。回退到重置后的切点时使用原始历史，界面按实测 14,716 加新增回复估算 8 显示 14,724 / 80,384 tokens。再次回退到重置前的较早带图消息时，持久模型输入仅含该切点有效的一份摘要，图像 SHA-256 与原件一致。界面显示 7,614 / 80,384，实测输入为 7,606。两次观测均保持原会话 ID、受理前保留旧历史、受理后移除旧尾部，冷重开保留改写和读数且零新增模型调用。

最终构建在旧首轮已退出聊天的同一会话继续编辑带图消息，模型选择仍可发送。受理后的五个不同画面状态都只有一个改写气泡，原回复和后续输入已移除。持久请求核对到同一张图、同一份较早摘要和实际模型档位，冷重开续用相同读数。

2026-12-08，对实际长会话的只读排查确认，桌面显示重发待确认时，该申请后来已应用且新回复已保存。隔离原数据复现了提交等满 12 秒超时。封存工具配对查询在原计划里扫描整库执行记录，修复后按当前会话已选工具消息的来源 ID 查执行。同一数据库上的该查询从 26,036 毫秒降到 78 毫秒。修复后隔离 Service 的 POST 耗时 156 毫秒，Main 在 206 毫秒收到受理结果。固定模型使用回退后的原历史完成一轮，真实原会话的本机登录的 `gpt-6-luna` 高档归档另核对到一条准确的改写输入与已保存回复。回退后的上下文读数以实测输入 119,306 加回复估算 42 得到 119,348。

下列 2026-12-07 至 2026-12-08 的 Windows 实机记录对应旧版 Fork 实现，保留当时的模型、附件、压缩和用量证据。当前原会话内回退的验证入口为[桌面重发回归](../test/native-message-edit.test.ts)和[浏览器交互夹具](../test/prompt-send-browser-runner.fixture.ts)。

2026-12-07，Windows x64／Electron 44.3.0，基于 `c089a3ce2` 和本次工作树的普通桌面制品，以隔离数据目录、真实 Service 和既有 本机登录复验。实际模型归档核实 `gpt-6-luna`、Responses 和 `medium`。图片始终显示，编辑器只处理正文；取消零分叉，重发后新会话只显示一次改写消息并收到新回复。原消息与重发的模型输入图片 SHA-256 一致，模型答对图片颜色和早期消息标记。切回和冷重开分别核对原主输入草稿、已生成的磁盘文件及新会话回复，重开零新增模型请求。引导用正常 Native 输入接口送入实际活动轮次，保存的引导消息没有编辑入口，排队区引导按钮在本次尝试时禁用。原轮模型曾尝试读一个不存在的临时图片路径并收到 `ENOENT`，随后从同一轮实际图片输入辨出了颜色。

同日复验压缩切点。普通 Windows Electron 配套真实 Service，在同一隔离源会话以 `/compact` 发布覆盖目标消息的摘要，再从目标消息编辑重发。实际本机登录的 `gpt-6-luna`／Responses／`medium` 请求包含此前助手原文和改写正文。原目标和该次摘要均由切点排除，原会话保留两项记录。确认受理时先关闭原编辑器再切换会话。修后的回切观测中，旧表单未重新挂载，原主输入草稿仍可见。冷重开保留新回复，模型请求数未增加。

2026-12-08，Windows x64 普通桌面和真实配套 Service 以本机登录的 `gpt-6-luna`／Responses／`medium` 核对八个重发切点。首条消息为无历史的新请求。首次压缩前使用助手原文。两次压缩之间仅带第一份摘要及原图，模型输入中的图片 SHA-256 一致。第二次压缩之后、后续压缩取消后及重置被拒后，均只带第二份摘要及当时保留的历史。显式提供测试窗口容量后，纯文本会话成功重置并重发，模型读到原始历史。另一隔离会话用 18,000 token 阈值触发目标轮次内的自动压缩，重发请求读到当时的助手原文。每个切点都核对持久请求而非只核对回复文字。

同一 Windows 隔离会话包含一次预检拒绝和一次成功的压缩点重置，两条原记录仍可查询，聊天在原会话和冷重开均未生成对应的零秒计时行。本次编辑重发观测确认，编辑和按钮加载期间保持原回复与后续用户消息，受理后切换之前两者从聊天 DOM 移除，随后新会话只有一次改写消息。真实归档请求保留目标前一条助手正文。返回原会话恢复旧正文与后续消息，冷重开零新增请求。

2026-12-08，在原 Windows 隔离资料中，从第二次压缩后创建的分支继续编辑两次压缩之间的带图消息。普通 Electron 和配套 Service 实际通过输入区选择的 `rewind-luna` 路由调用本机登录的 `gpt-6-luna`／Responses／`medium`。请求只继承第一次摘要，原图片散列一致。加载期间原历史可见，受理后只出现一条改写消息，回到原分支可读旧消息。冷重开未产生新增调用，圆环读数为 7,623 / 64,000 tokens，其中 Provider 实测输入为 7,612，追加已保存回复估算 11。定向测试同时覆盖从有摘要和无摘要的分支恢复更早摘要，以及重置后仍使用原始历史。 [重发与估算回归](../test/native-message-edit.test.ts) · [模型切换统计回归](../test/isolated/native-context-usage-dom.test.tsx)

同日再以相同隔离桌面、同一模型 ID 和本机登录的 `gpt-6-luna`／Responses／`medium` 实测。冻结原请求的模型与切换后配置不同，改窗后圆环从 7,623 / 64,000 改为本地估算 8,208 / 80,384，此阶段没有新增模型调用。新请求完成后显示 11,357 / 80,384，其中真实输入 11,349，新增回复估算 8。压缩发布显示 7,963，在没有新增消息和模型调用时重置，圆环刷新到 18,422。继续编辑重发在新分支中使用重置后的原历史，归档无原目标及旧摘要，圆环为 14,684 / 80,384，对应实测 14,674 加估算 10。只读复核真实归档时，祖先与分支历史查询在同一早期切点返回同一摘要。另有四层分叉及 67 层纯文本回归。 [历史与重发回归](../test/native-message-edit.test.ts) · [深层分叉回归](../../../packages/agent/test/isolated/context/fork.test.ts) · [重置与改接配置回归](../test/isolated/native-context-usage-dom.test.tsx)

最终构建冷开同一重发分支，圆环仍显示 14,684 / 80,384，冷开没有调用模型。随后使用同一配置发送一条新消息，显示 14,724 / 80,384，对应原请求实测 14,717 加估算 7。

同日修复重发等待。只读核对实际故障确认源消息序号为 148，分叉已经在 147 应用，但新会话未收到输入意图或 Run。定向回归在分叉已完成时挂起新会话读取，确认可以取消准备，重试复用原分叉。生产编译的浏览器夹具在等待时往返两个会话，取消后仍可读取编辑稿和原聊天，随后到达的受理回执不切走已选择的页面。Windows 隔离 Electron 使用真实本机登录的 `gpt-6-luna`／`medium` 重发，等待时可取消且旧回复可见，确认受理后完成切换，真实归档只有一次改写输入，原会话仍可打开。 [重发与取消回归](../test/native-message-edit.test.ts) · [桌面交互回归](../test/prompt-send-browser-runner.fixture.ts)

首发、首发失败后重试及已有会话发送都在[桌面 renderer](../src/native.tsx)显示投递占位时，从输入区暂时隐藏同一草稿范围内本次提交的图片和文件 ID。派发前保存期间仍显示原附件。确认受理后由附件草稿按原回执核销，明确未受理或结果待确认时由原草稿恢复显示。后来添加的附件不参与本次隐藏或核销。原占位由对应持久消息接管。验证入口为[完整 Native 输入回归](../test/isolated/native-new-conversation-dom.test.tsx)和[发送过程浏览器夹具](../test/prompt-send-browser-runner.fixture.ts)的 `--attachment-sending-only`。

2026-11-26，Windows 浏览器夹具用生产 renderer 和受控回执，覆盖首发与续发、深浅主题和 800px／1280px 窗宽。322 个采样帧内，本次文件卡始终恰好出现一次，从输入区随发送占位移入消息，直到持久消息接管。发送期间保留编辑焦点和下一条草稿，冷重开只读历史。明确未受理后恢复附件、首发失败后重试及后来添加的附件由 DOM 回归覆盖。本轮未运行 Electron 安装版。

首次发送与已有会话的引导／后续输入在构造原意图时共用 [promptTextForSend](../src/prompt-text.ts)，只去掉末尾连续 CR／LF；发送占位与实际消息使用相同正文，编辑草稿保留原字节以供失败恢复及版本比较。Main 的自动草稿证明、[caller journal](../electron/caller-journal.ts)准入和[私有草稿消费](../electron/private-data.ts)允许原文或仅去尾换行的正文对应；仍核准确 Store／Session／草稿 revision 及原文 SHA，不因转换清除后来编辑。旧请求原文继续可读，不改写历史。纯函数、[Native DOM](../test/isolated/native-new-conversation-dom.test.tsx)、[Main](../test/native-caller.test.ts)和[真实 Node 冷读](../test/isolated/native-prompt-draft-store.test.ts)分别验证转换、发送／恢复、原证明与受理后的持久清理。2026-10-25，Windows x64／Bun1.4.3：上述四文件125项、Desktop类型及定向Biome通过。隔离生产页面实际观察三个尾部换行的首发与续发、占位接管、草稿清空和回复完成；Native 请求及受控 Responses wire 均保留两个内部换行与两个尾部空格，末尾 CR／LF 为零，证据归本机既有 原记录。浏览器夹具的假草稿 ID 先前不符合正式 SHA 形状，首轮失败后按现有 Main 单测对齐该替身，未放宽生产校验；真实持久清理由 Node 用例单独证明，仍不代证完整 Electron 安装包。本机原始证据已缺失。

新消息直接进入当前主 Agent；首次发送保留一条用户消息及实际 Agent 回复，没有额外的“关联工作”判定答复。运行中引导进入原轮次安全检查点，排队等待仍沿原队列；UI 不靠过滤新回复掩盖重复。相同正文的两次提交保持两个独立输入，冷重开只读取原历史。普通输入的本地投递占位在原持久用户消息到达后交接。新 `run.start` 消息在原事务保存 `originCommandId`，历史先于 Run View 到达时也能核对原提交并立即接管，不短暂多出用户消息；此路径同样适用于 Responses；带 `originMessage` 的继承记录不能消费当前 Store 的投递占位。旧历史中仅有 `sourceIds` 的原 `run.start` 消息也须核同 Store／Session／Run 与准确原 Command，不按正文比较或合并独立提交。Run 状态先于历史到达时，本地输入仍按原 Command 绑定该轮次，位于该轮状态、工具和回复之前；连续引导输入按原输入身份保存因果前驱，前条从本地转为持久消息时也不反转后条。

[排队引导](../electron/native-input-queue.ts)允许在同一视图刷新时用保留快照核对队列来源，不用它准许写入。[Native Main](../electron/native-caller.ts)在提交前等待有界的新快照，重新核对原 Store、账号、会话、项目和读取代次；切换会话或权限读回未就绪时不发送、不消费原队列项。Service 仍核原轮次和队列项。

旧处理／业务双记录不支持读取。当前输入以单条持久消息和原提交身份接管本地占位，沿保存顺序展示。

[普通页面回归](../test/isolated/native-new-conversation-dom.test.tsx)覆盖历史重开、继承来源和重复提交相同正文。[普通 Electron 回归](../test/isolated/native-human-input-electron.test.ts)使用真实 Main、Service、SQLite 和受控业务模型，关闭产品调试入口。回复正文可先于轮次结束出现，等最终回复与时间就绪后再核对消息身份、正文和记录时间。正常退出后冷重开保持原顺序和身份，零新提交。再次发送同文产生独立的一对输入和回复。SQL 不生成 raw、decision 或 processing 记录，新请求无分类调用。

2026-10-25，新对话准备闪烁修复：Windows x64／Bun1.4.3，原[新对话DOM回归](../test/isolated/native-new-conversation-dom.test.tsx)82项／1666断言、Desktop类型检查与定向Biome通过，新增暂停读取期间的目标展示、同项目控件节点保持、失败禁发及重试恢复断言。实际NativeDesktop／共享CSS在隔离浏览器中逐步观察重复点击→读取暂停→完成、其他空间→全局默认空间→迟到读取返回；目标高亮与项目名直接更新，重复点击期间分支节点保留，选择器不变淡，草稿保持，原请求不覆盖后选空间，页面无错误。该夹具使用模拟NativeBridge，覆盖此前仅共享SessionPage夹具遗漏的宿主异步准备过程，不替代完整安装版Electron或真实IPC验收。

2026-10-25，Windows x64／Bun1.4.3：连续输入修复在独立 Profile 的 NativeCaller→HTTP→SQLite 与本机受控 Responses SSE 页面观察到旧版第二次发送的额外用户占位；补齐原提交身份后，连续同文发送分别由一条持久用户消息接管，流式回复、完成及重载读回保持原顺序，重载未增加模型请求。Store 与 Native DOM 回归分别核相同正文的新 Command、幂等重查、冷读和 Run View 迟到；浏览器桥与受控模型不代证完整 Electron IPC、真实远端模型或安装包。本机原始证据已缺失。

## 普通客户端与测试诊断

2026-12-12，macOS arm64／Electron 44.3.0 隔离实窗复核固定 5 秒重连。受控模型首次请求失败后逐次核对七次实际派发及七条「正在尝试重连」，恢复正文保留在原轮次，重连期间继续显示侧栏活动并省略秒数。另一轮第三个实际请求失败后停止，等待超过 5 秒且重开后仍为两个重连记录，没有第四个请求。两轮共采样 6800 帧，逐条核对新增次数、文案、正文和草稿。

2026-12-12，macOS arm64／Electron 44.3.0 隔离窗口配套 Service、SQLite 与本机受控模型端点。逐帧采样核对恢复轮在第八次实际请求返回正文，恢复前只显示原轮进行中状态，用户消息和草稿保留。停止轮在第六次实际请求失败后、下次派发前点击「停止任务」，超过 10 秒并切回会话仍只有六次请求，原位置显示「你已停止」。两轮共采样 5353 帧，无重连行、失败提示闪现或重复用户消息。真实物理断流与取消另由 [HTTP 回归](../../service/test/isolated/responses-loop.test.ts)覆盖，历史终态失败、空回复及执行窗口换页由 [Native DOM 回归](../test/isolated/native-transcript-dom.test.tsx)覆盖。 同机复验额外采样 5370 帧，核对退避及实际请求期间侧栏会话持续显示运行指示、原轮次持续计时，已有聊天无整页加载遮挡，恢复完成与停止后指示撤下，重新选中两会话后保持终态。Native 转写整文件 59 项通过。

2026-12-11，macOS arm64／Electron 44.3.0 使用当前源码、配套 Service、隔离 SQLite 与本机可控模型端点。恢复场景逐帧核对首五次沿同一行更新，第六、七次分别新增一行，第七次在原轮次恢复正文。第六次失败详情可以收展，草稿保留。停止场景在第六次派发前点击「停止任务」，超过一个固定间隔后仍是首次请求加五次重连。切回该会话可读原失败行和「你已停止」，请求数保持六次。只读 Store 核实两轮分别为完成和取消。真实物理断流及间隔另由 [Responses HTTP 回归](../../service/test/isolated/responses-loop.test.ts)核对，深浅主题颜色与间距由[隔离浏览器回归](../test/isolated/conversation-interactions-browser.test.ts)覆盖。

2026-11-05，在`81bbe6c14`加当前默认重连、异常Alert和轮次展示修复的工作树，使用Windows x64／Electron44.3.0及完整Main／preload、诊断关闭的生产renderer、配套Service与全新SQLite Profile验证新请求。通过普通模型选择器和输入框发送一次请求，本机匿名HTTP端点逐次实际关闭TCP连接；逐步观察首次投递接管及1/5、2/5、3/5、4/5、5/5，始终更新原轮次的一条重连过程行，没有Alert或重复用户消息。耗尽后过程默认展开，摘要仅为中性用时，原行变为“重连失败”，展开后保留传输中断原因和网络／代理检查建议；运行期间输入的未发送草稿保持。正常退出再冷重开原会话，原失败行和详情仍可读，无Alert；只读SQLite确认原Run为`model_reconnect_exhausted`，重开前后均为6次实际HTTP请求及6个Model Execution，没有重放。两次Main正常退出0，所属Service与故障端点关闭。本次未修改业务源码，沿用此前定向回归与类型检查，补充文档门禁；覆盖当前源码构建的完整Electron链路和实际连接中断，不代表直接关闭整机公网、真实远端模型或完整安装包资格。本机原始证据已缺失。

2026-11-05，Windows x64／Bun1.4.4，`0211e6590`加[默认重连修复](../../../packages/ai/README.md)：用户刚才失败轮的只读SQLite仅首次Model、约3.5秒后`model_failed`，没有重试或可恢复的原始错误分类。修复后沿既有生产Native组件夹具、NativeCaller／Service／SQLite和独立Profile，以本机SDK传输注入`ENETDOWN`及无code的Error：逐步观察原输入接管、1/5→2/5、恢复后的原轮正文及成功过程记录，输入草稿保持；第二轮未知错误依次观察1/5、3/5、5/5、耗尽收起、展开原失败详情及页面重开，只有一条原重连行，没有过程外通用失败副本或内部日志。重开前后仍共9次尝试（恢复轮3次、耗尽轮6次），没有重放。临时入口复用会话文件浏览器夹具。本轮未在普通客户端新增诊断开关；自动回归与认证／权限拒绝的单次请求反例归AI owner。该观察覆盖隔离浏览器生产组件及本机受控传输，不证明直接公网断网、完整Electron安装制品或其他平台资格。本机原始证据已缺失。

2026-11-03 提交前衔接远端 `cf5b5c587`：保留远端活动过程固定展开、终态才可折叠及工具结果交回模型解释的产品规则。AI、Agent 重连／长度／标题／冷恢复／工具结果、Service HTTP/SSE、Native 轮次及 UI 过程／响应／滚动／复制／诊断共14个完整文件218项／4279断言通过，AI／Agent／UI／Desktop／Service 类型检查通过。旧 Responses unknown 夹具连续返回同一调用而超时，现按现行[工具结果合同](../../../docs/handbook/features/tools-and-approvals.md)只提供一次模型解释，核原 unknown、原效果一次及冷读零重放；额外工具结果整文件的普通 Windows 临时根不满足私有 Profile ACL，改为独立新建数据子目录，并同步原终态 SQL 故障注入路径，16项原断言全部保留。新基线的生产组件页面再次观察活动过程无折叠按钮、失败展开内容位于原过程内、后续最终回复与冷重挂无过程外失败副本；入口当时的临时探针。原真实 DeepSeek 窗口证据保留原代码基线和范围，本次未重新执行外部模型或安装包资格。本机原始证据已缺失。

[消息投影](../src/native-transcript.ts)将构建、序列化和解析阶段的本地模型请求失败显示为一条终态消息，说明对应阶段和请求未发送，不生成重连行。服务拒绝回退的原文时，单独说明 HTTP 415 以及已停止重发。见[消息回归](../test/isolated/native-transcript-dom/streaming.cases.tsx)。

[模型恢复投影](../src/native-model-connections.ts)消费同 Store／Session／Run 的公开 Model Execution。每次可重试的传输失败结算后由 Runtime 等待 5 秒，再在原轮次派发。Desktop 按已确认的用户轮次展示一条「正在尝试重连」。自动汇总读到开场报告后，按 `conversationTurnId` 归入接收汇总的用户轮次。归属未确认时按各自 Run 展示，不根据子任务的发起者推断归属。首次派发固定重连行的位置，最近一次已派发请求的 `previousExecutionId` 决定展示哪次失败的已清理服务消息或分类说明。等待下一次尝试时保持原详情与展开状态。[会话转写](../src/native-transcript.ts)用当前轮次的重连状态决定动效。首次收到正文、思考或工具调用后该行静止，再次中断时等到新的重连请求派发才恢复动效。实时更新和历史回读都沿原轮次保留正文和工具结果。空回复的有限重试继续使用 `model_connection`。Run 已以 `model_reconnect_exhausted` 结束的旧传输失败在原轮次以 `turn_failure` 显示一次，采用已公开的可读原因及建议，最近执行尚未读到时使用连接失败说明。[原轮次 DOM 回归](../test/isolated/native-transcript-dom.test.tsx)覆盖等待、派发、恢复、取消、实际失败、历史读取和正文节点保持。

轮次摘要沿[共享 Conversation](../../../packages/ui/src/desktop/Conversation.tsx)使用中性进度和耗时。每轮开始执行后，过程首次可显示时默认展开，无展开动画。成功轮次可通过「用时」开合，并沿用原阅读状态。失败、异常中断或主动停止的轮次保留已展开的处理记录。有输出时用静态文本显示已核实用时，无可靠时间时显示「用时未知」。没有任何输出时撤下计时行，保留停止提示或当次异常说明。重开和历史补读按[共享展示规则](../../../packages/ui/README.md)重新核对本轮内容。重开后仍可在原处理过程中阅读旧轮次已保存的连接终态失败原因。普通异常说明卡随当次会话阅读显示。

[轮次回归](../test/isolated/native-transcript-dom/history.cases.tsx)覆盖首段输出前的取消、中断、失败、重开及迟到的回复片段。在 macOS arm64 上用隔离 Chrome、NativeCaller、本机 Service、临时 SQLite 与受控模型逐帧核对。首段输出前主动停止时，「正在停止」原位切到「你已停止」。失败时同一位置仅出现原异常说明，延迟首发回执也没有重复计时。已保存部分正文后停止或失败，重开仍可看到原片段和用时。

普通客户端的[异常提示](../../../packages/ui/src/desktop/TurnFailure.tsx)使用公共 Alert，以中性信息图标、圆角细边框和灰色正文显示详细原因与检查建议。主会话与子详情使用原 Run 原因和当前阅读窗口呈现临时说明。[轮次投影](../src/native-transcript.ts)用 `failure.readingOnly` 标记只属于当次阅读的说明。[本地展示缓存](../src/native-transcript-display.ts)和[共享页面缓存](../../../packages/ui/src/desktop/session-page/shared.tsx)在恢复前排除这类提示，保留原终态、用时、工具回执及已保存的连接终态原因。暂时性模型故障期间保留原轮次「进行中」和侧栏活动指示，期间省略活动计时。同轮的重连请求共用一条带 Wi-Fi 图标的工具消息。收到输出后恢复普通计时，停止与结算沿原 Run 状态。已知上下文读取失败或请求体超限沿用准确说明，缺少分类时明确记录不足。原输入拒绝尚无 Run 时继续保留未启动事实。普通历史只显示可读说明，原失败码及恢复诊断限于隔离诊断制品，重发仍由用户操作。

[模型重试历史读取](../electron/model-retry-history.ts)在执行 View 达到 200 条窗口时，用现有轨迹按固定上界分页定位原模型重试，再读取同 Store、会话和轮次的原执行回执。Main 按窗口选择和历史代际取消旧读取。回读保留每次派发的执行事实，网络重连在展示时按轮次合并。历史空回复及旧轮次的实际失败仍独立呈现。历史读取沿既有只读协议和可见范围。[回归](../test/isolated/native-transcript-dom.test.tsx)核对实时与历史执行窗口接管、诊断读取、原轮次顺序和零额外派发。

宿主中断没有提供商失败原因。Main 可从原会话轨迹读取这次接续的前驱和次数，结合执行回执交给[共享展示规则](../../../packages/ui/src/model-retry.ts)。同轮独立的进度汇报、带有工具的消息、复制的历史和缺少前驱的片段不因后文出现而消失。

2026-12-07，Windows x64／Bun 1.4.4。真实配套 Service、SQLite 和受控模型端点中，首次请求加五次重连共发出六个请求。以 200 条近期执行模拟原链退出 View，新 Main 读回原重连行与可展开原因，过渡期间未出现通用失败副本，模型请求数仍为六。桌面及共享 UI 整文件 137 项和隔离浏览器 7 项通过，浏览器覆盖压缩回执、草稿交接、旧消息节点和权限切换。本轮验证范围是源码、配套 Service 与隔离浏览器，Windows 安装制品未重验。

同日按用户确认收口。原重试执行登记前不生成重连行，已登记的重试取消及重开保留同一行，等待后续记录时次数保持。NativeDesktop DOM 回归逐步核对图片处理结果未确认与轮次中断的说明卡，普通后台校准期间仍在原轮次，重新加载会话后无原说明卡或通用替代行，用时和正文继续可读。本次相关三文件 121 项通过。相邻子任务创建分组用例在工作树和只读 HEAD 对照中于同一等待点失败。

2026-12-07，Windows 本机记录确认一轮对话在首次模型连接中断后通过一次重连恢复。桌面默认收起完成轮次的处理过程，原重连行随之隐藏。修复后在 Chrome 158 的隔离生产组件中逐步核对重试进行、恢复、手动收起及展开、成功与失败轮次重载和独立展开错误详情。各阶段各显示一条原重连记录，切换折叠和结果更新沿用同一节点，读取失败详情时其余处理过程保持收起。三组相关回归共 128 项通过，本轮未替换 Windows 安装制品。

[工具回执读取](../electron/tool-message-fact.ts)按原工具调用和执行身份核对恢复结算后的持久结果未知消息。核对历史闭合写入的规范化回执和原执行时，仍逐字节比对正文或其大小与哈希。已保存的结果未知回执由原工具行显示，并可在客户端重开后查看。

2026-11-03，进一步审查 Native 主／子会话投影、系统消息 producer、共享 Conversation 及页面提示入口，发现通用 `turn_failure` 原被排除在过程组外并重复作为结果渲染，现归入准确原 Turn。过程／响应、Native 轮次、阅读滚动与复制共5个完整文件61项／1911断言通过，UI／Desktop 类型检查通过。Windows 隔离生产组件页面沿真实 `desktopTranscript` 转换受控历史，逐步观察执行中→失败收起→展开过程及工具→后续完成回复→冷重挂：中间说明、引导、压缩和失败均在原过程内，收起／冷读后只留下原输入、本轮失败摘要、后续用户输入和真实标记的最终回复，没有过程外失败副本、压缩摘要正文或重复消息；未将模型上下文的系统指令作为会话消息。原 Agent 来信／独立结果、ask、重连、取消及压缩交接由同一 Native 整文件复验。该页面使用受控业务数据，未重验真实远端模型、完整 Electron 安装包或其他平台。此前真实窗口的网络／预算／停止证据保持其原范围。本机原始证据已缺失。

2026-11-03，继续在 Windows x64／Bun1.4.3／Electron44.3.0 对同一修复工作树进行真实窗口验证：完整 Main／preload、普通生产 renderer（诊断关闭）、配套 Service 与独立 SQLite Profile，通过本机 HTTP 转发器实际关闭连接；恢复请求透传到现有 DeepSeek `deepseek-v4-flash`，没有合成模型回复。连续断线共6次请求，首次请求后的重连在原 turn 过程内更新至5/5，耗尽后停止；过程展开再展开原重连行，可读原因是连接传输中断，并附网络／代理检查建议，没有内部码、日志或额外失败正文。重连期间输入的草稿及阅读位置保留。两组分别连续断开2次后，真实远端均返回200及正文“8”／“13”，过程保留2/5连接成功事实，没有恢复占位正文；第二组放慢故障节奏，逐步观察首次等待→1/5→2/5→真实回复→终态折叠。另在1/5进行中点击停止，最终为“重新连接已停止”，该组仅2次请求。正常退出并冷重开，旧失败详情仍在后续用户消息之前，成功／停止记录保持，请求总数仍为14，无重放；最终 Main／所属 Service 及转发器正常退出。首次受限沙箱启动超时仅是未进入业务的测试装配失败，允许本机回环后重新执行。测试显式注入隔离配置路径和只读凭据解析，密钥仅从现有用户配置读入内存，未复制或修改用户配置；覆盖真实远端模型与源码构建窗口，不证明默认凭据后端、完整安装包、直接公网断网或其他平台。生产源码未再变化，复用下述188项定向回归及类型／边界检查，本次补充文档门禁。本机原始证据已缺失。

2026-11-03，同一Windows／Bun1.4.3、`09d13bd65`加5次重连与易读错误修复：AI SDK、Agent重连／长度续写／标题／冷恢复、Service Responses／持续任务、Native轮次及UI活动／滚动／诊断共11个完整文件188项／3742断言通过。AI／Agent／Desktop／UI类型检查、定向Biome、边界、测试归属及文档门禁通过。原预算内核首次加5次请求、第5次成功、耗尽终态、已释放原执行权拒绝恢复、明确新任务、部分工具零效果及冷恢复计数；受限沙箱中的长正文读取／本机HTTP失败改在本机隔离Profile复验，未放宽预算。独立真实NativeCaller／Service／SQLite及本机503 Provider页面观察原输入接管→重连计数→5/5失败→过程／错误详情展开与收起→页面重开；重开后仍共6次模型请求，明确新任务才增加第7次并完成。发现并修正无模型正文的旧失败过程落在新回复之后：插入位置只沿原轮次可见消息，忽略末尾隐藏时间／终态标记；同页和冷重开均核旧失败及详情在新输入之前。详情仅显示服务不可用的中文原因与建议，没有内部码、原日志、地址、额外失败正文或恢复占位文案。临时入口沿当时的临时探针，复用普通生产组件构建、诊断常量关闭。未验证真实远端服务、完整Electron安装包或其他平台；既有嵌套`@keyframes`构建提示保留。本机原始证据已缺失。

2026-11-03，Windows x64／Bun1.4.3，`09d13bd65` 加首次展示修复、尚未加入本轮5次上限时：原轮次、Turn 活动、阅读滚动及诊断四个完整文件共49项／1687断言通过，Desktop／UI typecheck、定向Biome、边界、测试归属及文档检查通过。复用[会话文件浏览器夹具](../test/session-files-browser-runner.fixture.ts)的独立 Profile、NativeCaller／HTTP／SQLite 和普通生产组件构建，以本机模拟 Provider 的503→恢复流式输出→完成、400终态失败逐步观察；实际核对用户投递占位接管、次数更新、过程收起／展开、恢复状态接管、回复完成与页面重开，没有重复用户消息、额外恢复正文或旧失败卡片。恢复场景8次模型尝试，另一次明确失败；冷重开仍共9次请求，原重连记录可在过程内展开，失败提示保持一条。另在先前隔离页面观察重连期间明确停止，已收到的部分正文继续可读；修正后连接成功记录不被随后取消改写。该浏览器传输桥及受控模型不代证完整Electron安装包、真实远端网络或其他平台；构建保留既有嵌套`@keyframes`提示。本机原始证据已缺失。

子详情首次读取沿共享聊天加载状态等待。确认读取失败后，详情面板显示错误和原派发的重新读取入口；后台重试期间保留错误提示，成功后由原记录接管。成功核实为空的子日志才进入空历史状态，已有完整正文在刷新失败时继续保留。[子日志恢复回归](../test/isolated/native-environment-child-recovery-dom.test.tsx)核首次失败、准确派发重读、空历史接管和反复失败时的正文保持。

2026-10-26，macOS arm64／Bun1.4.2，子日志恢复 DOM 3项／56断言通过；[普通子详情窗口](../test/isolated/native-child-stream-electron.test.ts)使用真实 Main／preload／renderer／Service／SQLite 与本机受控 Chat、Responses SSE Provider，完整文件2项通过。两协议分别执行100次父／子导航，记录602／622次DOM变化及首次、流式追加、完成重入三阶段截图，没有捕获欢迎页或重复消息，reader并发峰值2且关闭后在读为0。Responses子任务先执行映射工具再流式回复，完成与导航不重放原模型步骤。证据保存在本机 `dist/acceptance/responses-child-detail-20261026`；公开输出摘要修复与私有映射保留归[Model输出owner](../../../packages/agent/src/model-output/README.md)。该范围不代表外部真实模型、安装包或其他平台验收。

Native 启动、目录与子 Agent、定时任务、分支、模型／提供商／MCP／Skills 设置、扩展能力、文件差异、上下文、交互记录和完整日志／输出读取均不插入临时加载文案，刷新同样不追加“正在核对”提示。已有正文、静态控件标签、图片文件名和预览占位保持，忙碌由原转圈、控件禁用及 `aria-busy` 表达；共享模型输入／输出遵循 [UI owner](../../../packages/ui/README.md#原桌面展示层)。会话观察失败、历史不完整和原申请回执丢失由后台自动重读或查询原 ID，普通页面不再在消息区外追加异常文案、临时重试／核对按钮或通用错误弹窗。已读正文和草稿保留；已受理任务的执行失败和未知结果保留在原轮次或工具消息中。输入提交或审批答复失败及结果待确认使用 Toast。设置、启动与空间管理等独立业务错误仍在所属界面处理，敏感内容确认、完整读取和写入准入不变。测试等待使用实际区域的忙碌状态，不能以加载文案消失推断完整读取成功。

[会话后台核查](../src/native-session-recovery.ts)按原 scope／请求身份持续退避，间隔最高15秒、当前恢复范围最多2项并发；同一 scope 的选择读取失败与 observation 缺口共用原选择读取 key，不重复占槽，原答案查回可并行推进；隐藏、切范围或退出撤销待调度项，未结束的原 key 保留去重身份，同 key 重新显示时等待原读取；已撤销范围的在途读取不占用新范围预算。同一子日志的自动恢复沿原读取任务保留已核实正文，即使后续目录读取也失败仍不清空；旧正文仅供展示，不恢复操作资格。首次消息、后续输入、答案、权限和队列未知结果仅查询原申请，不重发原写入；队列编辑的原文不能覆盖后来草稿。会话选择以原激活序号区分首次明确激活与自动读取重试，Main 只保存当前一项；自动重读不重复生命周期 POST，也不重新分配 Main 的会话选择身份。失联后的 observation 恢复以原 activation ID 重读当前选择，不能只轮询 Main 缓存；同范围恢复保留正在读取的完整历史与阅读位置，不经 preview 中止并重启正文扫描。已确认未受理的输入撤下投递占位并按原规则恢复草稿，失败和回执未知使用 Toast。准确持久消息在原位置接管投递占位。首次提交查回后，目录观察独立恢复，不阻塞原会话接管；选中读取重试成功后按原页、Session 与 Store 结束准备态。首次引导 POST 的明确4xx `input_target_stopped` 拒绝保存为本地 rejected，不能继续作为 unknown 查询不存在的 Command；网络、5xx和结果核对失败继续保未知，不据此自动重发。[调度器](../test/native-session-recovery.test.ts)、[Main／Controller](../test/native-caller.test.ts)、[会话页面](../test/isolated/native-read-ownership-dom.test.tsx)、[首次接管](../test/isolated/native-new-conversation-dom.test.tsx)、[子日志恢复](../test/isolated/native-environment-child-recovery-dom.test.tsx)及[历史展示](../test/isolated/native-history-presentation-dom.test.tsx)分别验证并发、原 ID、迟到隔离、慢请求不自取消、后台恢复与普通界面无额外异常提示。

2026-11-07，macOS arm64／Bun1.4.4／Electron44.3.0，在本轮审批精简 diff 上重新构建闭合 Service 与普通 Native（testDiagnostics:false），独立 Profile、受控本机模型和真实 Shell 逐步观察单次批准、重复点击、范围批准、同命令复用、回执丢失后原答案查回及正常退出后的冷读。三轮各产生一次隔离文件效果，共2次 reviewer／2张人工卡；复用轮不增 reviewer 或卡，自身 Job 不增第二张卡。长历史在断线与重读前后保持 scrollTop600，未发送 Unicode 草稿保持；冷开原历史及授权目录不增模型／效果。过程39份状态与截图、源码／制品摘要归本机 `/private/tmp/kite-approval-apply-observe-b7667a99-4955-4cd7-9c96-b0cdcc346481/evidence`。本轮 Native 五份整文件120项／1882断言通过；同 scope 双恢复原因的挂起读取回归确认只有1次选择读取，原答案查询在读取释放前已完成。该本机受控模型证据不替代付费模型、其他平台或完整安装资格。

2026-10-20，`5dba8a6b` 上的本次工作树，Windows x64／Bun1.4.3：逐文件独立运行 UI、Native 和共享 Web 输入阅读的25个完整文件，228项／3013断言通过；覆盖[慢配置读取与迟到隔离](../test/isolated/native-mcp-settings.test.tsx)、[Skills 刷新保留详情](../test/isolated/native-skills-settings.test.tsx)、[会话门禁](../test/isolated/native-session-shell-dom.test.tsx)、[完整输出](../test/native-job-output-panel.test.tsx)及启动、子日志、附件与文件差异。UI／Desktop typecheck、34个本轮 TypeScript 文件的 Biome、文档结构及影响核对通过。原 Electron driver 的等待同步改为区域忙碌状态，本轮未重新运行真实制品或安装窗口，不增加平台或发行资格。

[统一展示 context](../src/native-diagnostics.tsx)只允许显式测试诊断。`NativeDesktop({testDiagnostics:true})` 供直接 DOM fixture；可信 `buildNativeDesktop` 第三参数中的 `testDiagnostics:true`、`buildNativeCandidate` 输入的同名选项供单独测试制品写入 renderer 构建常量，纳入实际制品字节指纹。普通正式制品和 `desktop:dev` 将常量固定为 false，Provider 同时核对该常量与组件参数，传入 true 不能绕过构建关闭值。dev／prod 不得出现测试专用调试功能，不依据 NODE_ENV、development 身份或 fixture 内容推断资格，也不改变 Main／IPC／Service 权限和恢复资格。顶部“会话工具／设置”、左栏连接标签与重读目录、两处 Composer 的“先审核计划”、当前会话的“保留草稿”及缺默认模型辅助提示均只在此显式测试模式展示；普通界面通过侧栏底部的「设置」直接进入设置，Windows 另有[顶栏菜单](#windows-顶栏菜单)。[Main](../electron/main.ts)移除 Linux 窗口菜单栏，Windows 隐藏独立系统菜单行并保留原生快捷键。

普通界面隐藏机器身份、泛化 Model result dump、已确认的创建／答案／交互账本，以及正常完成的历史校准、后台状态汇总计数、子日志的固定序号／原子轮次 ID 和缓存诊断。后台计数非零、出现未知任务或观察不可用都不能绕过测试诊断开关；实际任务状态继续由原轮次和环境信息展示。所保留的面板在未开启测试诊断时使用“执行记录”标签，未知、当前错误、未完成申请和取消未确认保持原查询合同；“查看提交记录”仍可读原申请全文并清理已核实记录，不清除 unknown。原全文继续核 EOF、完整字节、SHA 和准确命令，关闭／切 scope 只结束所属读取。非 Model [结果组件](../src/native-result.tsx)逐字段保留全部业务正文；下文涉及“会话工具”的 Job／子日志、Model input、Context、恢复与管理面板由自动测试显式进入，配置可从侧栏「设置」进入。

旧 Electron 身份断言在测试构建显式开启诊断；普通模式验证见[diagnostics DOM](../test/isolated/native-diagnostics-dom.test.tsx)、[启动 DOM](../test/isolated/native-startup-dom.test.tsx)、[新对话 DOM](../test/isolated/native-new-conversation-dom.test.tsx)及[会话导航 DOM](../test/isolated/native-session-navigation-dom.test.tsx)。启动与当前会话覆盖默认隐藏、显式开启辅助入口及零新增请求，缺模型仍禁发送；导航回归另核非零／未知计数、观察失败、子日志身份在普通模式隐藏，构建关闭时组件 opt-in 无法开启，显式测试诊断仍保留原计数与身份。需要侧栏或目录重读的原问答／计划／草稿／恢复 DOM 明确开启诊断，其他用例保普通模式。DOM 文件沿测试体系各自隔离运行，避免多个 JSDOM 共享 React DOM 的全局捕获。此展示调整不建立完整 Windows／Linux 实测或新的发布资格。

[构建隔离回归](../test/isolated/native-diagnostics-build.test.tsx)另经真实dev Vite服务加载原Provider，以及真实Vite／React构建原Provider和共享context的私有生产IIFE，验证编译关闭后即使组件传true、运行时伪造全局常量、dev／prod／test环境名、诊断环境变量或URL参数，仍保持普通模式；显式测试构建的true正向对照继续生效。实际2项／14断言通过，临时服务和目录均释放。生产部分验证原组件的实际编译行为，完整普通生产窗口另由下述混合压力回归覆盖，不将小入口当作完整发布打包资格。

2026-10-14 Windows x64／Bun 1.4.2，基于 `006b79d3` 的本次界面 diff：分别执行上述启动、新对话、诊断文件，以及目录读取归属、草稿、问答、计划、模型选择、共享页面和 Sidebar 目录，共十个完整文件49项／665断言通过。Desktop／UI typecheck 和定向 Biome 通过；Biome 保一个未改动的 fragment 提示。[恢复压缩原输入](../test/isolated/native-restored-compression-input.test.tsx)及 `HEAD` 原文件的临时副本都在页面挂载前的压缩准备断言失败（`compression` 未生成），不计为本轮通过；临时副本已清理。本轮未运行完整默认测试或新的正式制品窗口。

本地开发先安装当前 workspace 依赖，使用根 `npm run build` 后 `npm run desktop:dev`。该[显式开发宿主](../../../scripts/development/unified-desktop.ts)复用已构建的 workspace 运行资产、实际 Bun SHA、已有 Native development assets 与构建器，从当前 Service 源码构建独立开发版本，使用当前用户 `~/.kite-code` 数据根中的 `development` profile，数据库直接位于 `~/.kite-code/development/core.db`，与 CLI/TUI/Web 开发入口共用；checkout 和启动工作目录不决定数据位置。目录结构与旧数据读取方式见[本地开发](../../../docs/development/local-development.md)。Windows x64 的[开发环境准备](../../../scripts/development/windows-desktop-environment.ts)复用已初始化环境或通过已安装 vswhere／VsDevCmd 自动初始化，只导入本次进程的构建白名单；普通 PowerShell 无须手动配置 MSVC。每次构建到独立 `.cache/unified-desktop-*`，Windows 目录由原生权限接口创建并通过私有 ACL 校验，实际 Electron 退出后清理自己的应用目录；开发数据保留，活动应用目录不覆盖。纯帮助与严格参数拒绝先于资产读取／工具探测／构建／Profile 写入，缺 built Service 明确要求 `npm run build`；SIGINT／SIGTERM通过本次父连接请求所属进程收尾，菜单退出沿Native原收尾流程。操作步骤及 Windows C++ 工具安装要求归[本地开发](../../../docs/development/local-development.md)。[开发入口测试](../../../tests/isolated/unified-agent/development-desktop.test.ts)核对自动初始化、已有环境复用、缺工具／SDK／无效环境拒绝、帮助、缺资产、严格参数、独立私有应用目录及已有缓存保留。

当前桌面构建与启动使用仓库根 `bun run release:build --product native` 和 `bun run desktop`，定向验证为 `bun run test:desktop:native`，安装／归档／版本选择见 `bun run release:native --help`。旧 `apps/kite-desktop` 的普通开发、服务准备和打包命令已给出明确退役诊断／退出码2；不再从当前checkout构建或启动旧writer。原Vite开发热更新只属历史实现，当前Native候选启动的具体行为仍按本页及[发布owner](native-release.md)核对。此项调用者退役不表示全部旧源码或阶段已退出。

Windows 开发启动还会先运行 [Electron 权限预检](../../../scripts/development/windows-electron-permissions.ts)及其固定 [PowerShell 实现](../../../scripts/development/windows-electron-permissions.ps1)，按已安装包／实际 EXE／版本限定物理 `dist`。在固定原对象并完整扫描后，仅向缺权限的现有对象追加受限应用包 RX；无递归继承授权、ACL 重置或提权。链接、硬链接及适用的拒绝 ACE 在写入前失败；已有 ACL、所有者、继承和运行字节保留，已满足时不写入。每次启动重新解析当前安装，覆盖重装／版本切换；项目、私有应用目录、Profile 和正式 Native 权限策略不变。范围与取舍归 [Note](../../../.agents/notes/implemented/bug-fix/2026-10-19-development-electron-sandbox-acl.md)，操作与错误码归[本地开发](../../../docs/development/local-development.md)。[权限回归](../../../tests/isolated/unified-agent/development-electron-permissions.test.ts)覆盖真实 ACL 增量、原权限／数据保全、重装、幂等、目录联接／硬链接和拒绝规则。2026-10-19 Windows x64／Bun 1.4.3／Electron 44.3.0 的独立官方 ZIP 新解压夹具复现 GPU `0x80000003`，自动修复后 renderer 加载且实际 preload 报告 sandboxed／contextIsolated 为 true，再次检查零写入；此证据只覆盖本机开发启动。

2026-10-22，macOS arm64／Electron 44.3.0／Bun 1.4.2／Node 22.21.1，[普通 Native 故障整窗口](../test/isolated/native-session-anomalies-electron.test.ts)使用真实 Main／preload／生产 renderer 与配套 Service，构建常量 `testDiagnostics:false`，以隔离的兼容 SSE Provider 和真实 `files.write@2` 验证：销毁 Main→Service 的实际 socket 后后台完成并自动重连；原 POST 已收到 202 响应数据后截断回执，后台仅 GET 原 Command 确认；活动 Model 期间对准确配套 Service 与 Main 执行 SIGKILL，冷重开将旧轮次收束为 interrupted，并可明确发送新轮次。六次输入各保留一个原 Command／Run，五个完成轮次各一次工具、两次 Model；被强杀的原轮次始终只有一次 Model、无工具效果。继续输入与再次冷读后原身份、请求 digest、执行集合和五份实际文件均未重放，普通退出核 Main exit 0 与所属 Service 已消失。全过程记录 129 次 DOM 观察、40 帧实际窗口画面和 11 个阶段快照，并逐段核对输入先于对应状态／工具／回复、投递与持久历史接管无重复、无通用异常文案闪现；失败现场继续保留，最终截图或脚本通过不能覆盖中间异常。该范围为本机隔离构建及 Main 作用域的实际 HTTP 故障，未做操作系统全局断网、付费 Provider、完整安装版或其他平台验收。

同日按用户要求改用已配置真实 `deepseek-v4-flash`／chat-completions／medium，沿[真实模型整窗口入口](../../../tests/e2e/live/model/README.md#普通桌面会话异常)重验上述三类故障。真实第 02 轮发现原 Run 未重放，但新模型缺少旧 Run 已中断事实，在新 Run 又发起旧文件写入；该失败保留在 `dist/acceptance/session-anomalies-live-20261022-02.json`，不能计为通过。后端补齐[历史输入生命周期投影](../../../packages/agent/README.md#人类输入工作选择与可靠结果)后，提示词、模型和断言不变的第 03 轮通过：11 次真实 200 请求，六条原输入／Command／Run，五个完成任务各一次实际写入，旧中断任务只有原一次 Model、零工具且旧文件不存在。回执丢失确认实际 202／357 字节后截断，原 POST 一次、仅原 ID GET 查回；断线与强杀的响应 gate 均先收到真实响应正文而未向 Service 转发。11 个阶段逐次暂停观察，另核 313 帧窗口、168 份顺序采样和 18,604 次 DOM 扫描，输入先于对应状态／工具／实际回复，未发现重复气泡、顺序倒置或会话外异常文案。最终正常退出／第三次冷开保持原业务身份、11 次调用及五份文件不变，三次启动的六个所属原 PID 均确认消失；外层及 driver 均退出 0。准确代码 hash、阶段截图／轨迹、冷事实及清理证据在 `dist/acceptance/session-anomalies-live-20261022-03.json.workspace/evidence`。第 01 轮夹具识别／取消判定失败同样保留。范围仍为本机隔离源码构建、明确文件任务和 Main 作用域 HTTP 故障，未做系统全局断网、安装版、其他模型或平台验收。

## Windows 数据权限预检与恢复

[Main](../electron/main.ts) 在正式候选原交接／制品准入之后、BrowserWindow／paired Service／Core 与 UI SQLite 之前，通过 [启动控制器](../electron/profile-permissions.ts)调用固定 Node-API `profilePermissions(dataRoot,profile)`。它只读取所选数据根、`.coordination`、准确 Profile 协调键、Profile 与 `desktop-private` 目录、原 `profile-use.lock`、`migration.lock`、`profile.json`、Core/UI 主数据库及 WAL/SHM/journal 的元数据；缺失对象不创建，不枚举或改写其他 Profile。读取属性或打开目标明确返回访问拒绝或占用时，保留该路径并提示对应操作，只提供退出与重查。元数据不可核实不能当作安全空目录。该流程适用于正常正式制品和显式开发制品，不是测试诊断入口，不接 renderer、Model 或 HTTP 修复请求。

原普通 `profileShared`、Profile 私有路径验证和 Service 独立准入继续核对 reparse／单链接／SID／DACL／使用锁。初始问题只提供默认退出和重新检查；只有原生检查证明 current SID owner、原 owner-FA 和适用的 protected DACL 完整，所有额外 ACE 均仅授读取／执行时，才提供用户明确选择的修复。额外只读授权可以属于当前 SID，例如文件同时继承完整权限并显式获得读取权限。仍要求恰好一个有效的所有者完整授权。foreign write、deny／未知 ACE、foreign owner、未受保护目录、链接或访问不可核实时保留阻断，不通过重置 ACL 把可能遭改写的数据变成“安全”。

[原生维护实现](../native/windows-access/profile-permissions.h)封存原 root/target FileID、owner/group/DACL，不持有跨确认窗口的 OS 资源。用户选择后重新 pin 全部祖先，以原数据根 `MAXIMUM_ALLOWED` HANDLE 排除已有消费者并阻止新消费者；重核原 root/target 身份与权限快照。备份通过 current SID 私有 CREATE_NEW、完整写入和 Flush 先持久化于数据根的随机 `permissions-backup-*.txt`，包含原路径、Volume/FileID 和原 owner/group/DACL。备份失败或碰撞不修改目标、不覆盖已有备份。之后只对原 target HANDLE 写 DACL，owner/group/SACL 不改；使用 [SetSecurityInfo 的 MAXIMUM_ALLOWED 语义](https://learn.microsoft.com/en-us/windows/win32/api/aclapi/nf-aclapi-setsecurityinfo)阻止 ACE 向子项传播。原生私有政策和 FileID 重新通过、所有 HANDLE 严格关闭后再重新执行全套启动预检。修改后核验失败保留 unknown，不自动回滚或重提；关闭未知保原资源，不放行替代启动。关闭／取消期间的迟到确认不发起修复。

窗口接管后，[Main IPC](../electron/native-ipc.ts) 仅对已解码的 attach 将 EACCES、EPERM 和 EBUSY 转为固定代码，不传递系统报错正文和路径。[启动页](../src/native-startup.tsx) 区分访问被拒绝、使用锁冲突和 Windows 路径安全核验失败。用户主动重试后重新连接，普通业务请求的错误协议保持不变。

[流程回归](../test/profile-permissions.test.ts)核默认退出、取消、明确修复、只重查、占用、失败／unknown 与晚到确认；[原 Main 生命周期回归](../test/isolated/native-main-scheduling-lifecycle.test.ts)核确认窗口期间 renderer／Service／SQLite 均未创建，取消仍零启动，修复后先重查再进入原启动流程。[完整 Windows 后端回归](../test/isolated/windows-node-access.test.ts)通过实际 Electron 加载原 Node-API，核只读元数据、私有备份、子项 ACL 与数据原字节、可写／deny／未保护拒绝、身份与 ACL 漂移、备份碰撞、busy、伪造 native receiver，以及修复后原 SQLite／Store／草稿冷读取。有限后端与 Main 端口验证不授完整 installed Native 或其他平台资格。长期取舍见[显式权限恢复决定](../../../.agents/notes/implemented/bug-fix/2026-10-31-desktop-private-permission-recovery.md)。

同日本机逐步观察普通固定renderer测试制品（开发资产、独立HOME／AppData／数据根、测试诊断关闭）：额外只读ACL→启动权限弹窗→默认Enter退出1，数据根仍为空且ACL未变；重开→明确点击备份并修复→实际生成同提示文件名的私有备份并恢复currentSID-only→正常新对话页面→菜单退出0；第三次冷启动无重复权限弹窗，普通页面正常、Ctrl+Q退出0。按测试根过滤的进程查询确认自有Electron／Service均已退出，未操作其他用户窗口或调用模型。过程与最终状态由本次窗口操作观察、三次退出日志和原权限备份互证；首次缺少测试AppData的提前退出记录保留。此范围不代完整受信安装前门、安装包／升级、其他平台或真实模型资格。本机原始证据已缺失。

## 开发热更新与服务重载

Windows 开发客户端为每个配套 Service 版本独立构建计算机控制使用的 QuickJS WASM 和校验清单。首次启动与热重载都从当前版本读取，缺失时不会回退到 Shell。[构建回归](../../../tests/isolated/unified-agent/development-desktop-browser.test.ts)

开发窗口的配套 Service 与 POSIX Profile helper 复用该窗口的 Electron Node。Bun 在同一个 Service 版本目录编译当前 workspace 导出和模块解析器。SQLite Worker、迁移和工具依赖按输入摘要复用，Electron Node 完成[运行验证](../../../scripts/runtime-dependencies.ts)后才能切换版本。Node Worker 通过当前版本随附的预加载器加载依赖。Main 先确认旧 Service 退出，再准入新版本。父宿主确认新 Service 握手及窗口重载后清理旧版本目录。macOS arm64 实测连续两次切换均只保留当前 Service 版本，保存相同内容沿用同一进程，退出后清理该次应用目录。 [本地开发](../../../docs/development/local-development.md) · [实际 PDF Worker 回归](../../../tests/e2e/electron-node-runtime.test.ts)

`desktop:dev` 对实际 `~/.kite-code/development` 复用 Store 的只读格式预检，再准备 Electron、Vite 与新 Service。按用户要求，`store_incompatible` 由开发入口提示确认后自动解决：[准备函数](../../../scripts/development/unified-desktop.ts)取得原 Profile 的 EX 使用锁，重新核对后，在交互终端展示准确备份位置、旧历史隔离及全局模型配置保留说明。只有明确输入 `y`／`yes`（忽略大小写）才将整个原目录原子改名为同一数据根下的 `development-backup-<时间戳>-<随机标识>`，再继续原启动流程，由 Service 初始化新 Profile。回车、其他输入、Ctrl+C 和 EOF 均取消并释放锁；非交互环境返回 `development_profile_confirmation_required`，不能通过管道自动接受。完整旧目录、附件、sidecar 与权限保留；不把旧授权事实转换成新版合同，不删除备份。新环境不显示备份中的历史，全局模型配置保持原位。兼容 Profile 直接复用且不询问；活跃 SH／EX 使用者、待处理 restore journal、权限／I/O／关闭未知或改名备份失败仍停止，不抢占资源或先清空目录。此处使用仓库内 Profile 锁与同步预检实现，不扩展公开 Store／维护 API，也不改变其他开发入口和正式客户端的格式拒绝。预检不代替 Service 启动时的正式准入，help、无效参数和缺失选定资产仍不触碰 Profile。

[开发入口回归](../../../tests/isolated/unified-agent/development-desktop.test.ts)覆盖旧同编号／伪造当前指纹／其他 major 在非交互环境拒绝、明确拒绝时零备份／原数据保持、确认后的原数据库／WAL／SHM／附件字节、全局配置保持、全新与兼容数据复用、活跃使用锁及 restore journal 拒绝。下面 2026-11-07 的拒绝／人工处置记录是当时行为的历史证据；当前确认后自动处置以本段为准。

Windows 原生私有权限拒绝会进入单独的[开发终端权限检查](../../../scripts/development/development-profile-permissions.ts)。它使用本次构建的同一原生组件，检查范围包含 Store 预检读取的 `profile.json`。它显示可修复对象和 ACL 备份路径，取得明确确认后按原句柄执行备份和修复。权限检查进程退出后，开发入口重新做原 Store 预检，再启动窗口和 Service。普通 I/O 拒绝保持原分类。权限修复与不兼容格式的备份确认分别处理。

macOS 上 Apple SQLite 只读打开缺少 WAL／SHM 的冷库时可能报 `SQLITE_CANTOPEN`。[准备函数](../../../scripts/development/unified-desktop.ts)在该错误后取得原 Profile 的 EX 使用锁，重新做完整只读预检。复查仍报同一错误、两个辅助文件均缺失且 Core 文件头确认启用 WAL 时，使用独占创建方式建立私有空 WAL，再沿原只读连接验证当前 schema 和 Store 身份。预检保留原 `core.db`、`profile.json` 和任何已经存在的 WAL；兼容数据直接启动。macOS 回归用已关闭的真实 WAL Store 验证辅助文件缺失、原字节和 Store 身份保持。隔离 Profile 的 `bun run desktop:dev` 实际完成 Electron／Service 握手并在 SIGTERM 后退出，重新打开仍取得原 Store 身份。

2026-11-09，Windows x64／Bun1.4.4：本轮开发入口整文件11项／182断言通过，原真实 Main 用例仍仅在 macOS 运行并在本机跳过。真实终端隔离数据分别核回车、Ctrl+C 和 `YeS`：前两者原数据不变，后者才完整改名保留，三次结束后均可重取原 EX 锁。实际默认 `npm run desktop:dev` 先停在准确备份路径和 `[y/N]` 提示，用户明确确认后才输入 `y`，原目录完整保留为 `~/.kite-code/development-backup-1794156761877-ece1f9eb-b9f5-45c9-8e84-2129f656de1b`；3444个文件共714206073字节的完整清单、SHA与文件身份逐项一致，全局模型配置SHA保持。Service握手就绪，新Profile通过当前格式1／schemaChecksum只读预检；真实窗口从初始无正文到完整唯一新对话、项目／模型选择和草稿区，未发送任务。启动总耗时包含等待用户确认，不作构建性能证据。本次范围为确认、备份和新开发数据启动，不代证旧历史迁移、模型执行或完整产品验收。聚合类型检查、定向格式、边界、测试归属与文档门禁通过。额外执行未改动的 Store 预检整文件为11通过／1失败，失败位于原 `chmod(0644)` 权限反例（Windows 该调用不改变私有 ACL），不计为该权限链或完整平台资格通过。本机原始证据已缺失。

同日继续修复上述权限失败：Store 预检将实际 Windows 私有 ACL 拒绝准确分类为 `store_access_denied`，不进入不兼容数据的确认／备份流程；开发入口完整文件重新验证11项／185断言通过，原macOS专属用例在Windows继续跳过。权限夹具与Store完整回归结果归 [Store owner](../../../packages/agent/src/storage/README.md)，前述原失败保留为发现记录。

2026-11-07，macOS arm64／Bun1.4.4，当前工作树的[开发入口整文件](../../../tests/isolated/unified-agent/development-desktop.test.ts)8项／153断言通过，原真实 Main 三场景与30秒 watchdog 保持；新增实际旧格式 SQLite／manifest 用例核零 Electron、零构建缓存、原字节不变且无 WAL／SHM。原默认命令已真实复现格式1拒绝，并在修后立即报告准确原因，用户 DB／manifest 哈希不变。另以全新隔离 HOME／Profile 走现有完整开发入口及测试专用 CDP观察：Service 在5.07秒就绪，12个 Renderer 过程样本从加载前空页到约6.35秒出现唯一新对话／输入区；草稿输入与清空正常、零 pageerror，无模型请求。原控制停止返回143，所属 Electron 已退出，Profile EX可重新取得；过程及结果在本机 `/private/tmp/kite-desktop-dev-actual-DFTfkZ/`，原终端日志为 `/private/tmp/kite-desktop-dev-actual-20261107.log`。此为全新开发数据的启动资格，不把隔离成功当作旧数据已升级或默认目录已恢复。

同日用户明确确认完整备份后新建 development。持原 Profile EX、确认旧 DB 无打开句柄后，将原目录整体保留为 `~/.kite-code/development-format1-backup-20261107-133838`；1556个文件／目录条目的完整清单、字节及权限核对一致，未迁移或清空旧库，模型配置保持原位。随后未加测试 wrapper 的原 `bun run desktop:dev` 在默认目录创建格式2，5.11秒完成实际 Service 握手；准确所属原生窗口已在屏幕上显示完整新对话，单窗口 OS 截图保存在 `/private/tmp/kite-desktop-dev-default-window-20261107.png`，原日志为 `/private/tmp/kite-desktop-dev-default-restored-20261107.log`。用户随后明确要求移除无用旧数据，已仅删除上述备份目录，核对新 development 目录身份不变、格式仍为2且桌面 Main 仍在运行。此为该本机旧格式拒绝、用户明确处置与默认新库启动的闭环，不是自动迁移能力。

同日用户再明确未投产期间仅将本次 Store／审核回执编号统一为1。当前开发库在正常关闭、取得独占权且核完整 schema 与原checksum后，只重标版本与本轮schemaChecksum，26张表其他事实及Store ID保持，未重建或清库。原 `bun run desktop:dev` 在原默认目录再次5.11秒就绪；当前编号1的准确屏上窗口截图为 `/private/tmp/kite-store-major-restore-20261107/default-window.png`，日志为同目录 `default-desktop.log`。相关20整文件206项／2718断言及开发入口10项／177断言的完整资格归 [Store owner](../../../packages/agent/src/storage/README.md)。

2026-11-07 本轮版本统一 apply 复核未改生产启动代码，再以当前入口和隔离HOME／Profile实启：Store编号1、5.42秒Service就绪，12个Renderer样本从加载前空页到6.36秒唯一新对话／输入区，草稿输入与清空正常、零pageerror；原SIGTERM控制退出143，准确Electron退出、所属资产路径零残留、Profile EX已释放。材料归本机 `/private/tmp/kite-desktop-dev-actual-R4U10W/` 和 `/private/tmp/kite-desktop-dev-version1-review-20261107.log`。退出观察区间出现一次sandbox_extension_issue_file stderr，原记录保留；日志无独立发出者／时戳，不认定具体诱因，不将其计为启动失败或删目录竞态证明，也未据此修改未变的原生清理。此为启动、草稿和退出的有限验证，不扩为完整Native呈现或业务验收。

开发 Main 给配套 Service 的 bootstrap／连接阶段各 30 秒有限期限，外层开发父控制保持 45 秒。正式 macOS 候选的本地 bootstrap 阶段可等待 30 秒，之后独立的 HTTP 连接准入仍是 10 秒；成功立即进入，不按预算固定等待。Windows 正式候选的 bootstrap 保持原 60 秒，其他配对默认不变。 2026-12-20，用用户报告的本地 DMG 安装制品，以全新隔离 Profile 实际进入原会话界面约 2.1 秒；另用临时系统技能 SQLite 准备锁造成受控延迟，旧包约 11.7 秒显示「启动未完成：本地服务暂未就绪」，释放锁后原窗口重试成功。新 DMG 挂载后复制到独立可写目录，用同样延迟首次启动，约 14.6 秒进入原界面，无失败提示、无须重试。未修改用户原 Profile 或覆盖已安装客户端。这复现并验证了过早判失败，不能反推出原用户现场一定由这把锁引起。Main 只将 Service 的闭合阶段／状态／毫秒计时打印为 `[desktop:dev] Service ...`，不透传私有 stderr；Shell 运行时、配置、Store、Runtime 和 HTTP 的开始／完成／失败可在超时时定位最后阶段。父宿主在真实准入后另报告 Electron／Service 握手耗时，原失败清理和就绪条件保持。

同日进一步隔离现有体量的 Store：在 macOS arm64 上，用已安装制品内的 Electron 44.3.0 和配套 SQLite Worker 打开两份约 2.94 GB 的独立 APFS 副本，只启动数据库，不启动 Runtime、会话任务或 UI，分别耗时 12.953／12.962 秒。源码 Worker 空库约 67–85 ms，同体量副本冷开约 13.05–13.70 秒，缓存已热时约 0.62 秒；单独运行 [Store 启动的同一全量 `PRAGMA foreign_key_check`](../../../packages/agent/src/storage/sqlite/connection.ts) 即约 12.76–12.81 秒，独立超过旧 10 秒 bootstrap 门限，无需假设技能锁争用。逐表对照中主要是 `change_event`，其次是 `execution`。增大 mmap 未取得稳定收益；覆盖索引原型把对照降到约 8.8–9.4 秒，但未接入产品，仍需核对坏数据、NULL、复合外键和版本兼容。正式制品和用户原库未改变；原报错缺阶段日志，这是同体量、同发布 SQLite 路径复现的主阻塞，不是历史现场耗时记录。

随后用同一约 2.94 GB 数据的独立冷副本和同一源码 SQLite Worker 做交替对照：原实现 13.22／13.38 秒，仅替换事件外键查询反而 19.06／19.16 秒，因为旧[输出索引初始化](../../../packages/agent/src/storage/sqlite/output-file-index.ts)又从冷缓存全扫同一历史；仅调整输出索引 12.94 秒。两项合用 9.60／9.91 秒，约少 26%–27%。新路径用现成覆盖索引查事件外键，其他表仍用 SQLite 原检查，迁移及未识别结构继续走原全库检查；输出索引只对已有产物的会话从最新事件反向找水位，原写锁内确认仍保留。未改表、未删历史或降低启动校验；数字只代表数据库 Worker。

正式包复测：重新生成 macOS arm64 DMG，从只读挂载复制到独立可写位置。通过每包自己的应用启动器，在同一 Mac、同一约 2.94 GB Store 的独立 APFS 副本上按旧／新／新／旧顺序测到工作台可绘制：旧超时修复包 19.07／18.62 秒，新包 15.06／14.97 秒，平均减少 3.83 秒（约 20%）。同一新包空 Profile 单次 4.45 秒。仅复制核心数据快照，不复制个人凭据、私有桌面设置、定时任务或附件，启动前确认无活跃 Run、可执行未完成命令及待处理交互；未发送输入、不测试历史文件或连接器。四次大库运行无启动报错或重试，关闭退出均为零。未替换用户安装、未改原数据库。此为本机未公证候选的端到端证据，不外推 Windows 或发布资格。

第二轮用同一 2.94 GB 数据的独立副本，将 `execution` 与 `command` 的外键列放入约 5.0 MB 的覆盖索引。正式随包 SQLite 的隔离 SQL 对照中，冷外键阶段从 9.26–9.29 秒降到 3.18–3.19 秒，`execution` 单表从约 5.2 秒降到约 0.15 秒；带建索引且仍跑原全表扫描的初版方案需约 15.5 秒，因此没有采用。仅迁移两个索引并在同事务核对所有关联的方案，源码 Store Worker 首升 9.10 秒，升级后的两次数据库冷开 3.55／3.57 秒。旧历史不改写，原库未迁移；端到端包耗时必须另测。

随后重新打包 macOS arm64 并验证 DMG 校验和，从包内复制到独立可写目录。对同一 2.94 GB 隔离数据快照，实际启动器首次把 0010 升到 0011，17.41 秒进入工作台；检查迁移号并对副本完成 checkpoint 后，分别从两份冷副本启动，工作台在 10.74／10.67 秒出现，相比上一包的约 15.0 秒平均少 4.31 秒。新空 Profile 启动 1.87 秒。四次均未出现启动失败或重试，进程正常退出。未复制凭据、附件及定时任务设置，启动前确认没有活跃或待派发执行；不代表实际附件/模型、Windows 或公证发布验收。未替换现有安装，未升级用户原库；实际升级后如需回退旧版，要使用升级前备份。

随后的[启动恢复候选查询调整](../../../packages/agent/src/storage/README.md#桌面启动恢复候选)仅改查询顺序，不增加迁移。隔离 SQL 正反顺序对照从 4.22／4.24 秒降到 0.44／0.44 秒，四次都没有待恢复记录；真实恢复由 Store 和 Runtime 非空回归覆盖。更新后的 macOS arm64 DMG 首次升级副本至 0011 耗时 17.50 秒；升级后两份同体量冷副本到工作台分别为 7.25／7.22 秒，首次本地 `/v1/server` 响应 0.36 秒（上一包同位置约 3.86 秒）；空 Profile 1.88 秒。四次无错误或重试、正常退出。训练或业务会话未运行，未写原库或替换用户安装；尚未改变首屏目录读取、技能装配或数据库校验。

最后，将[当前格式 Store 的历史外键扫描](../../../packages/agent/src/storage/README.md#trajectory-事实格式与一次性边界)移出正常启动，继续核对文件所有权、精确 Schema 与可读元数据。写入约束、迁移提交前检查以及备份／恢复检查保留；无新增迁移。用经校验的 macOS arm64 DMG 和同一 2.94 GB 数据的独立副本复测：从 0010 升至 0011 仍需 17.19 秒；其后冷开到工作台 4.34／4.37 秒，上一轮为 7.25／7.22 秒；空 Profile 为 1.88 秒。四次无启动告警或重试，退出均为零。普通打开保留历史断链并且不阻拦无关会话、新写入和备份拒绝无效关联另由定向回归验证；未在日常安装或原数据库上测试。

### 侧栏首屏按工作区分页

[桌面侧栏](../electron/caller/sidebar-pages.ts)分开读取工作区和会话：首次请求 16 个工作区，仅对展开的工作区取近期 5 条；折叠工作区不读会话页。工作区与组内继续分别按其游标翻页，组内后续页每次增加 10 条；活动改变时，按新快照重读该可见窗口，不拼接旧顺序。置顶和自定义分组按已知会话 ID 获取，打开全局搜索才读取完整目录。上次确认打开的会话同 Store 按 ID 恢复，不要求出现在第一批工作区或会话；偏好不可读或目标已删则不阻塞启动。现有全量目录入口及 Browser 公开行为不变。

macOS arm64 正式构建从隔离 2.94 GB 副本两次冷开到工作台为 2.997／2.990 秒，上一候选为 4.34／4.37 秒。空 Profile 1.838 秒，首次 0010→0011 升级 17.264 秒。只记录本地请求阶段与页大小，验证启动没有全局会话目录请求；仍观察到初始目录触发重复请求同样的首页。独立合成 Profile 中点开折叠项目见 5 条、继续见 12 条，工作区翻到第 19 项后进入会话，实际退出、重开仍恢复该页外会话。未运行模型、修改原库或覆盖日常安装；未实测 Windows。另有[桌面请求范围测试](../test/isolated/native-sidebar-pages.test.ts)与[存储查询顺序测试](../../../packages/agent/test/isolated/storage/recent-workspace-directory.test.ts)。

开发 Main 的终端日志接收端关闭导致 `EPIPE` 时，原父控制连接继续负责服务重载和收尾。其他日志错误继续进入原异常处理。原生浮层的窗口关闭回调由各宿主注册，一并释放视图和 IPC 监听。 [开发 Main 日志](../electron/development.ts) · [原生浮层](../electron/native-modal-surface.ts)

2026-11-05，Windows x64／Bun1.4.4，隔离目录内交替正反顺序对照本机 Git 的1,139个文件／约303MiB：原同步 Git Bash 冷准备10.36／10.79秒，优化后3.56／4.01秒，清单摘要相同；热准备原2.91／3.33秒、优化后2.23／2.39秒。真实开发 builder 生成的 Service 由 Node 私有管道启动，全新隔离 HOME 下 bootstrap 为5.85秒，Shell 阶段4.03秒，原10秒探针期限内完成，父 EOF 后退出0。这是本机文件准备和 Service 启动证据，不承诺所有机器的耗时，也不代证实际窗口、模型或完整发行资格。

同轮完整 `runDevelopmentDesktop` 使用隔离 HOME／Electron userData 实际启动：Shell 冷准备3.20秒，Electron／Service准入6.24秒，含构建总20.54秒；终端完整输出五阶段日志，父控制停止后入口返回143，原Electron已退出。此处只核终端就绪与所属退出，没有验收窗口交互。准备、原生Shell、Service计时／配对、开发入口与重载完整文件通过；Shell检索／只读子Agent集成首次12秒等待失败，保持原期限的独立复验通过。Main生命周期为40通过／4失败，四项Windows无page host的浏览器夹具失败在Git HEAD原Main中同样复现，未计为本轮通过或扩展修复范围。

本次定向验证沿原隔离运行器逐文件执行 macOS runtime、普通／开发 renderer 构建、确认框 DOM、诊断构建、开发启动与开发重载六个完整文件，30项／373断言通过；最小夹具仅预热存在的页面，不引入缺文件预处理错误。UI 构建并实际导入新 compiled 确认出口，根／Desktop／UI类型、定向Biome、边界、测试归属与文档检查通过。普通生产主页面仍有原大chunk提示，不计为开发启动警告；本轮未取得Windows／Linux实机或安装发布资格。

2026-11-03，macOS arm64／Bun1.4.2／Electron44.3.0，`6719ed84e` 加本次启动优化：同机按原准备顺序、独立数据目录测得基线 Service 就绪16106ms，其中 Electron 准备1899ms、Service 构建与加载343ms、Native 构建10747ms、Electron 到真实握手2929ms；最终普通开发函数的隔离 HOME／Profile 实测就绪5140ms，Main／preload 构建200ms，首个完整新对话正文／输入样本在6488ms。中间多次启动的就绪范围约5.1–6.6秒，属于本机现有依赖缓存状态，不是跨机器或首次安装性能承诺。连续20个Root样本、4个确认框样本与取消后画面核对无重复输入区或挂起，Full默认焦点为取消，取消保留自动审核及原未发送草稿；未请求模型。原加载动画实际名称正确且opacity变化，renderer无pageerror；SIGTERM沿原流程返回143，所属应用目录已清理。早期私有观察脚本误选隐藏页／错误菜单筛选的失败保留，不计为通过。本机原始证据已缺失。

开发 Main 的 Root 与全局确认框均沿同一受限 Vite 地址加载，builder 不再生产构建这条路径不会使用的静态 HTML／renderer；Main、两个 preload、私有权限 helper 与运行资产校验仍每次构建。[固定页面构建](../scripts/build-native-renderer.ts)使用 Rspack、SWC 和 Tailwind PostCSS 生成主窗口、全局确认框、图片画廊、预览菜单、会话搜索、设置和轨迹页。各页面以相对路径引用入口与共享资源，打包时须保留同目录的异步分块、Worker 和 assets。Vite 在启动期间预热两个 HTML 入口及动态加载的 NativeDesktop，提前转换依赖；这不执行页面或业务请求，也不提前宣告 Service 就绪。终端逐项报告 Electron 准备、renderer／监听、Service 构建与加载检查、Main／preload 构建及真实就绪总耗时。

[开发 Vite 配置](../scripts/development-renderer.ts)仅对 Client 生成的 `validators.js` 省略内联源码映射，继续通过原模块图提供校验代码，普通模块仍生成开发映射。[重载回归](../../../tests/isolated/unified-agent/development-desktop-reload.test.ts)直接核对实际 HTTP 响应及普通模块映射。Windows x64／Bun 1.4.4 的同一路径探针中，响应从约 158 MiB 降到 20 MiB，包含收取响应的探针工作集从约 2.4 GiB 降到约 300 MiB。

开发 Vite 的文件监听跳过 `apps/desktop/.cache` 及其内容。Windows x64／Bun 1.4.4 本机约 1.69 万个监听条目来自该生成目录，`fs.watch` 注册曾阻塞约 24 秒。排除该目录后保留原生监听，同机从准备到构建完成由约 31 秒降至约 9 秒。全量轮询也能绕开阻塞，但在同一探针中空闲 CPU 达单逻辑核心的约 87%，因此沿用原生监听。[重载回归](../../../tests/isolated/unified-agent/development-desktop-reload.test.ts)核对生成目录被跳过、普通文件仍在监听范围内。

2026-11-13，Windows x64／Bun 1.4.4，沿 `runDevelopmentDesktop` 使用独立 HOME 和 Electron userData 实启，完成窗口观察的三次启动在 16.67–22.77 秒握手就绪。最终一次 Main／preload 构建 2.71 秒。窗口从启动页进入唯一新对话和输入区，UI 模块更新后保留同一文档，Service 更新后原窗口完成重载并恢复输入区，退出返回 0 且临时应用目录已清理。一次 Service 重载观察到额外的页面导航，后续按 WebContents 区分导航的复测只看到预期的一次主页面重载，额外导航的触发原因未确定。

2026-11-13 使用隔离 Profile 执行 `npm run desktop:dev`，Service 完成握手，实窗显示新对话且能输入草稿。CSS 热更新保留草稿，保存 Service 源码后旧进程退出、同一 Main 重载页面。退出后核对所属进程和应用临时目录均已清理。修前后的实窗采集都出现同一处矩形遮挡，重载后的草稿区可用。定向重载回归 13 项通过，启动测试的四项 Store 故障注入断言在同批未修复对照中同样失败。

确认框经 [UI 专用出口](../../../packages/ui/src/desktop/confirmation.ts)只导入原确认组件，避免从会话展示总出口带入 Markdown、公式及高亮初始化。macOS arm64 的独立引擎副本请求文件系统写时复制，不支持时沿普通复制；首次源库存贯穿目标完整等价／独立 inode 校验与最终源不变校验，保留原两处补丁、签名前后完整 payload、签名及 Main 实际加载准入。准备期间只合并重复源扫描，不跨启动复用已修改 runtime 或改动已安装 Electron。

Renderer模块热更新与整页重载分别处理。`NativeBrowserPane`的展示revision归当前Root document持有，模块重求值继续递增；新document使用新序列，Main仍按当前Caller generation及完整scope拒绝旧展示／cleanup。Root重新attach后从同Main保留的准确会话展示意图重新执行select、历史和模型事实读取，不把旧selection或截图当授权。Main为其生命周期内的全部Caller分配不重复的generation，Service重载后的新Caller只接收原Store／Session展示候选并重新核实；Main实际重启没有进程内网页保留承诺。原网页由Main独立持有，Renderer重挂载不导航、不刷新、不重开网页；模型观察仍由实际页面／文档／控制身份及新Run边界判断有效性。

[Native Root](../src/native.tsx)与[Caller](../electron/native-caller.ts)将展示恢复和读取资格分开：同Main保留的Store／Session只作候选，attach取得新generation后沿原select重读权限、历史、模型与草稿；准确缺失的会话清候选，其他读取失败保留失败，不能恢复旧权限。Fast Refresh仍保留React状态时，新会话准备页及未发送草稿沿原边界保留；整页重建不新增未发送草稿持久化承诺。`SessionPage.tabsScopeKey`只按已知Store与当前选择意图保持tab model、选中页和展开状态，selection暂不可见不会清空标签；真实Store／会话变化仍换scope，读取未核实时新建标签和控制操作保持禁用。正文与历史读取继续沿自己的readingKey，恢复仍核新的browserRestoreKey及完整Main scope；共享契约归[UI owner](../../../packages/ui/README.md#原桌面展示层)。

[Main页面owner](../electron/native-browser.ts)在Root导航／崩溃撤下呈现前，只记录当时实际visible的准确原页及scope。新Root经fresh scope恢复同一存活页后，私有restore才可返回`reveal:true`及准确activeId；UI重建新的观察与布局后恢复原已展开右栏。原本收起的页、其他会话、被关闭或替换的页不取得这个意图；普通restore不自动抢前台。新的准确present成功后清Main意图，UI也按scope／page仅消费一次，用户收起优先于迟到或重复reveal。它不保存或重放旧截图，不签发导航、输入或模型控制权。Root导航、timeOrigin和Main／Service PID用于区分整页重载与进程重启；仅看到attach或模块更新不能推定是哪一种场景。

页面保留不等于旧观察有效：旧Caller读取句柄和scope不能跨新generation复用，新Run必须重新绑定原pageId／incarnation并取得当前语义快照；新Service不恢复旧解释器变量或热租约。仍在同一Run／Main中的语义引用按实际文档与控制身份核实，正式截图坐标另核原captureId、导航、真实viewport／滚动及输入基准，失效时重新观察，不以保留页图冒充当前依据。页面实际销毁按独立闭页路径反馈，不把Renderer观察丢失当成页面消失。可信确认原页缺失后只让准确旧候选失效，模型可按当前明确任务和URL另发新调用建立新页面身份／观察；替换、变址或未知不能冒充缺页，也不借恢复重放已执行或未知效果，准确准入归[Browser owner](../../../packages/agent/src/tools/browser/README.md#统一执行入口与隔离环境)。

根 `desktop:dev` 在已准备 workspace 资产后，由[开发宿主](../../../scripts/development/unified-desktop.ts)通过 builder 的 `development` 选项构建 Main／preload 和首个独立 Service 版本，由[本地 Vite renderer](../scripts/development-renderer.ts)提供页面。[重载协调器](../../../scripts/development/desktop-reload.ts)在初次构建和每次重建后，以所选 Electron 的独立 Node 进程加载 Service 和外部 workspace 导入。[运行时检查](../../../scripts/runtime-dependencies.ts)每次核对加载和资产定位，对未命中验证缓存的组另做实际运行检查，包括 macOS Shell 启动与输出。导出缺失时保留启动或重载失败，类型和业务行为沿各自验证入口检查。

Browser 配置使用的 guardian locator 在本次开发 Service 的 JS 入口内编译；同一源码快照的 POSIX／Windows guardian 随每次初构及重载生成在该入口的同一私有版本目录。隔离代码执行器的 facade 也只在 Browser 配置导入处参与 bundle，其 locator 指向本版本的 `tools/browser/executor/worker.js`，worker 同步从当前源码构建，不能误读仓库中旧 dist。其他 MCP workspace 引用继续读取当前源码，Shell 沿原编译资产选择。原 locator 的 `.ts` 拒绝规则保持；直接源码调用不会获得编译资产资格。任一资产构建失败拒绝新版本，缺少该版本的 `.js` 资产时能力明确不可用，不能退回旧版本或同名 `.ts`。Service 入口摘要封存编译后的定位代码，所选资产继续进入原运行资产保护。[开发 Browser 回归](../../../tests/isolated/unified-agent/development-desktop-browser.test.ts)覆盖当前资产重建、旧版本保持、构建失败、源码拒绝，以及真实配对 Service 的只读可用／缺资产反例；新增执行器闭包与真实源码离线构建2项23断言、既有开发重载12项120断言通过。测试不打开浏览器或请求模型，不代表新 Chrome 实机资格；开发父构建脚本自身变化须下一次启动才会加载，已有 Main 的 Service 重载不会替换父进程内已加载的构建函数。

开发配套 Service 的 Shell 适配器和 `shell-supervisor.js` 同属一份当前源码构建。每次启动和 Service 重载都把 JS supervisor 构建到该版本的 Agent `platform/process` 目录，macOS 的 launchd 独立启动 guardian，无法依赖工作区加载器。开发构建沿用桌面资产布局，把同代的原生绑定放在 Service 的 `assets/ffi/koffi.node`，由监督进程按自身模块位置定位。已发布的开发版本保留自己的监督进程资产与执行结果。 [开发 Shell 回归](../../../tests/isolated/unified-agent/development-desktop-shell.test.ts)

协调器监听 Service、Agent、AI、Client、Trajectory 和 Plugins 的 `src`。Plugins 的 Service 导出从源码编入当前版本，不依赖 checkout 的 `packages/plugins/dist`。启动时从 Vite 公开声明的 `FSWatcher` 类构造器创建本次独立监听器，先注册 ready／error／变化处理，再一次加入 source roots；缺少的根沿最近存在目录及祖先去重监听，忽略其下缓存、node_modules 和 symlink。等待该实例真实首次扫描完成后才开始首个 Service 构建，构建期间变化先记 dirty、原重载队列就绪后接管；不向已经 ready 的 Vite UI watcher 晚加路径并误用其首次 ready。构造器形状不可用或建立监听失败明确拒绝启动；运行期监听错误停止本次准确父控制并非零退出，不能继续报告热更新可用。退出先关闭自有监听器，即使关闭失败仍执行原构建队列、Vite、控制通道及所属进程清理。原 UI watcher 继续负责页面 HMR，没有新增启动配置或依赖。协调器合并连续保存、串行构建并保留旧版本字节；同时核源码内容摘要，避免外部 workspace 变化而入口 SHA 未变时跳过重载，内容相同不重启。检查中源码变化拒绝发布该版本，后续保存仍沿原队列处理；编译／加载检查失败保持旧服务。React 组件及 CSS 沿 Vite Fast Refresh，共享 UI 保存不重启 Service。

开发宿主单独监听[Office 预览源码及公共控件](../../../scripts/development/desktop-office-reload.ts)。保存后串行启动独立 Bun 构建，重新读取控件模板。脚本先写入临时目录，构建失败保留现有版本，下一次保存重试。只替换内容变化的预览脚本，由 Vite 通知对应格式的空闲预览重新打开。PPT 有选区、正在编辑、拖动、放映、输入评论、存在未保存修改或已绑定保存目标时，保留当前画布。保存后重新打开文件即可加载新脚本。此过程不切换配套 Service，不替换 Main。共享的 inline-document.ts 变更同时触发预览重建和 Main 重启提示。仅 Main 使用的 inline-ai.ts、pptx-delivery-source.ts 变更只提示重启。

Main／preload及其IPC投影变更，包括被 Main 导入打包的 `src` 共享 helper（如 [tool-request-target](../src/tool-request-target.ts)），必须退出并重新启动`desktop:dev`，沿新启动构建加载；只刷新页面或新建会话不会替换旧主进程。重新启动沿原development profile读取已保存会话，不需重新提问或重跑工具；进程内未发送内容须按原草稿边界保留。完整操作边界归[本地开发](../../../docs/development/local-development.md)。

开发热重载在定时任务正在提交或 Service 忙时返回 deferred，不关闭现有窗口、调用方或任务。Service 的关闭回执丢失且状态无法核实时，暂停领取并返回 deferred。父端每两秒重试同一候选，有新保存时才重新构建。Main 在此期间只查询原 Service。确认原 Service 已停止接纳工作后接管，确认仍接纳工作时恢复定时任务领取，下一轮再检查能否切换。Main 在保存草稿后通过已有的 if_idle 接口原子确认空闲并停止接纳新工作；若有任务抢先进入，释放草稿屏障并继续等待。见[重载队列测试](../../../tests/isolated/unified-agent/development-desktop-reload.test.ts)和[Main 生命周期测试](../test/isolated/native-main-scheduling-lifecycle.test.ts)。

[Main重载](../electron/main.ts)的developmentReload只表示本次在途更新，成功或失败结算后均释放自身latch，原失败照实返回；不把Renderer load失败伪装成更新成功。[父控制通道](../../../scripts/development/desktop-reload.ts)收到准确匹配的`ok:false`只拒绝本次pending，后续新的明确保存才可提交新版本，不自动重投原版本。Main下一次仍先走原close门禁：closingNativeResources的原失败保持sticky，switchingService和quitting继续拒绝不安全开启，未知cleanup不会因新保存被改成已确认。ACK缺失、身份不符后没有匹配回执、断线、停止或timeout仍锁存通道未知／停止，不自动切换或重发。

2026-10-30，macOS arm64／Bun1.4.2，`3c45bbb0c`加当前浏览器工作树：`bun test --parallel=1 --max-concurrency=1 apps/desktop/test/isolated/native-main-scheduling-lifecycle.test.ts tests/isolated/unified-agent/development-desktop-reload.test.ts`完整两文件48项通过、3项Windows平台跳过、547断言，Desktop类型、根`tsc --noEmit`与定向Biome通过。新增用例先复现settled失败永久占位，再核实际保存队列→认证TCP→reload响应的明确失败、下一新保存和停止零重发，以及原cleanup unknown、quitting和SIGTERM等待准确Service资源。这些是原Main模块的受控端口、构建与loopback证据，没有启动真实客户端或模型，不能补造此前退出unknown的正常回执。

开发 Main 在页面加载后沿原 `openCaller` 完成 Service 握手、Client 连接和私有数据准入，才在准确父连接报告 `desktop.ready`；初次失败携有限错误码报告 `desktop.failed`。连接建立本身不报告就绪；父宿主最长等待45秒，失败以非零结束并等待所属 Electron 退出后清理目录，不把加载失败窗口当成成功。正常候选的启动错误／重试展示及控制边界保持。

[开发启动器](../../../scripts/development/unified-desktop.ts)收到 SIGINT、SIGTERM、POSIX SIGHUP、监听失败或父控制流结束时，停止接收变更并关闭本次控制连接。停止请求只生效一次，握手未完成也计时。Main 保留原有 4 秒资源收尾预算。启动器在独立事件循环等待 5 秒，超时仅通过本次启动保存的子进程句柄终止该 Electron。清理会等待 Electron 实际退出、控制通道、Vite、源码监听及重载队列全部结束，清理失败时保留临时目录。没有按进程名扫描或删除锁文件的步骤。启动器被强杀时，Main 依靠原有父连接断开收尾，无法由已退出的启动器执行超时处理。

Vite 使用 middleware 模式，HTTP 与 HMR WebSocket 共用宿主拥有的 loopback 端口；其默认 SIGTERM／stdin EOF 退出处理不再接管整个开发进程。宿主信号处理器保留到 Vite、父通道与所属 Electron 收尾完成并清理私有应用目录，防止 Vite 直接退出而跳过清理。

2026-10-24，macOS／Bun1.4.2：[真实开发 Main 回归](../../../tests/isolated/unified-agent/development-desktop.test.ts)在隔离 Profile、独立 Electron 数据目录及最小 renderer 中逐步核缺失导出先于 Electron 启动失败、有效模块但后台失败返回非零、实际 Service／Native caller 就绪、外部依赖加载失败保留原 Service PID、修正保存后唯一一次更新及新旧 PID 退出；开发函数真实返回143后应用目录为空。未调用模型，不代表完整聊天界面、其他平台或安装版验收。

2026-10-27，macOS arm64／Bun1.4.2，原隔离runner完整重跑开发重载12项／120断言、真实开发 Main7项／141断言（5208ms）、开发 Shell1项／38断言（2536ms）通过。新增回归在独立监听器首次 ready 后不等待便覆盖已有源码，随后立即创建子目录／文件及原本缺失的 Client source root，核真实事件、关闭后零投递、祖先去重、半启动错误／abort／运行期错误及不可用构造器拒绝。真实 Main 原30秒每场景预算与65秒整例预算不变，仍验证缺失导出、失败保原 Service PID、修正后恰一次更新、143返回和准确新旧进程退出／目录清理；不使用sleep后编辑或延长预算换取成功。本轮资格限定本机受控制品，未新增Windows／Linux实机资格。

Electron 开发 Service 从本代 `code/@kite-ai/agent/jobs/shell.js` 导入 `@kite-ai/agent/jobs/shell`，无独立版本目录时才回退到当前 checkout 的 `packages/agent/dist/jobs/shell.js`，以独立文件 URL 保留资产定位器的原模块位置；其余工作区导入继续使用当前源码。不能把源码 `.ts` 的资产不可用误判为宿主缺少 Shell，也不能内联定位器后按 Service 缓存目录寻找 guardian。资产准备、平台限制和实际权限仍归[默认 Shell 装配](../../service/README.md#默认-shell-装配)，子 Agent 按父 Agent 实际工具范围继承。[开发 Shell 回归](../../../tests/isolated/unified-agent/development-desktop-shell.test.ts)通过普通开发构建与 paired Service，在隔离 HOME／Profile／Workspace 和受控模型下，核 macOS 主 Agent、默认通用及 code 子 Agent 的真实工具声明、Shell 执行和完整短输出；不注入工具或审批策略。[构建回归](../../../tests/isolated/unified-agent/development-desktop-reload.test.ts)另核连续重建及中文／空格路径保留原资产 URL。本机执行证据不赋予 Windows／Linux Shell 或正式发行资格。

[开发 Service 构建](../../../scripts/development/desktop-reload.ts)发现 SQLite 动态库或选择文件缺件时，由[开发准备](../../../scripts/development/desktop-sqlite.ts)补进当前私有版本目录。首次复用固定源码构建器，成功后将整份引擎发布到按构建器内容、平台和架构区分的缓存。后续启动和重载可复制该缓存，Agent workspace 可以独立清理 `dist`。同一 Electron 的加载检查初始化该版本实际引擎，核对动态库摘要及 SQLite 身份，无需打开 Profile 数据库。检查失败时，新版本无法准入，热更新继续使用原服务。[Electron Node 回归](../../../tests/e2e/electron-node-runtime.test.ts)覆盖缺失编译、完整时复用当前版本、缺件时从缓存补齐和真实引擎加载。

同一已构建入口也校验 OfficeCLI 和 rg。[缺失资产回归](../../../tests/isolated/unified-agent/development-desktop-reload.test.ts)使用真实定位器复现只完成代码构建、未生成工具清单的情况。 [准备与修复命令](../../../docs/development/local-development.md)

2026-11-19，macOS arm64／Bun 1.4.4／Electron 44.3.0，使用隔离开发 Profile 复现了工具清单缺失导致的 `bootstrap_channel_closed`。修后终端在启动 Electron 前提示重建。补齐资产后的隔离实窗依次呈现空页、启动页和唯一新对话输入区，未观察到渲染错误。SIGTERM 后所属 Electron 和 Service 进程均退出，临时应用目录已清理。同一隔离 Profile 再用 `bun run desktop:dev` 启动，5.95 秒完成握手并就绪，Ctrl+C 后返回 130。

2026-11-20，在同平台暂移工具目录后执行 `bun install`，确认从本地缓存恢复 OfficeCLI 及全部工具文件，文件摘要与移走前一致。随后用隔离开发 Profile 执行 `bun run desktop:dev`，5.90 秒完成握手并就绪。SIGINT 后返回 130，临时应用目录已清理。

开发配置由 builder 固定且仅 `kind: development` 接受。[闭合配置／父通道](../electron/development.ts)限定 renderer 为 `127.0.0.1` 的实际 HTTP 地址；script 用 Vite nonce，connect 只允许同源资源及该端口 WebSocket。Main 的沙箱、隔离、导航与准确窗口／主 frame 校验保持，Vite 文件服务只开放应用／workspace／依赖源码并拒绝仓库内 Profile、缓存、密钥及内部目录。正式候选不接受这份开发配置，继续 file renderer 和原 `connect-src 'none'`。

Windows GUI stdin 的实际过早 EOF 已否定其控制通道方案。当前父宿主为每次启动创建独立 loopback TCP 连接，编译到私有 Main 的 32 字节随机 token 认证连接；token 不进入 argv、日志、renderer 或 Vite 内容。闭合重载请求只含版本 ID／SHA，不接受任意路径或命令；Main 派生自己应用目录内的版本，先验证新字节，再沿原 caller／私有数据／paired 关闭并确认实际退出0，按新 build 身份准入并整页重新 attach。新旧 Service 不重叠，历史和持久申请保留，不重发工作；未知关闭或回执阻止后续自动切换。父连接 EOF、错误或关闭，以及 Main 的 SIGINT／SIGTERM，均等待同一幂等资源收尾完成再退出；配套 Service 自己也沿信号进入原 drain。父控制在连接／认证前收到停止会锁存，准确认证后立即 EOF，不丢退出请求；停止后拒绝新重载，迟到回执不恢复资格。菜单等待检查或用户决定期间被上述退出接管后，迟到“保留服务”或拒绝不能重新启动调度／观察。普通应用退出关闭 Vite 和监听器。取舍归[开发重载 Note](../../../.agents/notes/implemented/architecture/2026-10-14-desktop-development-reload.md)。

[开发协调测试](../../../tests/isolated/unified-agent/development-desktop-reload.test.ts)验证真实构建版本、编译失败保旧字节、串行更新、认证、原请求回执及 Vite 私有文件拒绝；[开发配置测试](../test/development.test.ts)验证明确开发类型、URL／nonce／闭合通道，[窗口 IPC](../test/native-window-ipc.test.ts)保原断言并核 HTTP 主 frame／origin／路径边界。2026-10-14 Windows x64／Bun 1.4.2／Electron 44.3.0 的实际窗口已核共享组件 Fast Refresh、草稿保留、UI 更新零 Service 重启、自动 Service 换 PID、旧 PID 退出、同 Main／Store、编译失败继续旧服务及下一次修正保存恢复。其结果仅覆盖开发热更新，不代 formal Native、其他平台或模型执行资格。操作及 Main／preload、Worker 资产需重新启动的边界归[本地开发](../../../docs/development/local-development.md)。

## 复用原桌面展示层

配置表单根容器不另铺背景色，直接沿用RightSidebar底色；内容、标题与底栏之间继续保留原分隔线及滚动结构。

Input、Textarea、SelectTrigger的基础外观与交互状态归[UI公共表单样式](../../../packages/ui/src/desktop/components/ui/form-control.ts)统一维护；Native表单负责字段布局、帮助／错误文案和业务语义，不再用页面CSS重复覆盖控件背景、圆角、无效边框或禁用透明度。

[浏览器面板](../src/agent-browser-panel.tsx)的地址、注释、填入内容与元素选择，以及[注释卡片](../src/browser-annotation-cards.tsx)的编辑和操作统一复用公共Input／Textarea／SelectField／Button；布局CSS只补可用宽度和文本区高度，不再叠加外框。默认模型搜索移除局部背景与边框覆盖，[提示消息](../src/native-message.tsx)关闭入口沿公共紧凑按钮，原提示身份与暂停计时保持。原生文件选择、浏览器画布、系统菜单和隔离诊断控件仍按各自用途管理，不由通用表单组件接管。

提供商与模型复用设置的公共单列列表及分隔线，取消模型页专属的自适应卡片网格、卡片背景和圆角。每行以连接信息为主体，模型数量及管理入口对齐名称列；`provider-row`容器查询负责窄行内的状态和操作换行。[连接模型组件](../src/native-connection-models.tsx)继续管理原连接的模型浮层，不改变配置提交与启用语义。

2026-11-01，Windows x64／Bun1.4.3，列表调整通过提供商及联合设置两文件91项／1433断言、Desktop类型、两文件Biome及文档检查。既有[侧栏几何回归](../test/session-shell-geometry.fixture.ts)在深浅主题、500／800／1000／1020／1280px十组通过；内嵌浏览器另逐步观察普通、长名称、自动接入三行在宽窄窗口和并排编辑时的排列、模型浮层开合、双击表单及取消恢复，行内横向溢出为零。未重验正式安装客户端或真实配置写入。本机原始证据已缺失。

2026-11-01，Windows x64／Bun1.4.3，默认栏宽统一：定时任务和提供商／MCP／Skills均消费UI公共420px默认值。定时任务保留手动调宽，宽窗口缩放按像素保持栏宽，新建或编辑另一份表单恢复默认值；不足800px的内容外框统一改用覆盖布局。定时任务／SessionPage及Native页面壳／Windows菜单四个完整文件104项／1982断言、UI／Desktop类型、八文件Biome、文档结构／影响、测试归属和边界检查通过。既有[几何回归](../test/session-shell-geometry.fixture.ts)在隔离生产页面核500／800／1000／1020／1280px、深浅主题十组，共1784帧：四类栏宽在可用空间足够时均为420px；500px窗口按各自内容外框收缩到293／294px，控件无横向裁切。另核覆盖与并排切换、窗口继续拉宽、草稿保留、手动拖到360px及新表单恢复420px。实际观察Windows开发窗口的任务表单及内嵌浏览器中四类面板的开合、焦点和底栏，页面零异常；不取得完整安装或其他平台原生合成资格。本机原始证据已缺失。

设置由[浮窗布局](../src/native-settings-layout.tsx)与[业务工作区](../src/native-settings-workspace.tsx)渲染。各分类沿用公共按钮、输入、选择器和开关；[选择器组合](../src/native-settings-select.tsx)把选项浮层挂到当前 Dialog 内，保留主题、焦点与 Escape 层级。配置读取、保存、凭据清理及原申请恢复仍沿原 owner 执行。

2026-11-01，Windows x64／Bun1.4.3，`be57a4a1d`加本轮工作树：逐文件执行原[提供商](../test/isolated/native-provider-settings-dom.test.tsx)、[模型](../test/isolated/native-model-settings-dom.test.tsx)、[联合设置](../test/isolated/native-provider-model-settings-dom.test.tsx)、[MCP](../test/isolated/native-mcp-settings.test.tsx)、[Skills](../test/isolated/native-skills-settings.test.tsx)、[页面壳](../test/isolated/native-new-conversation-dom.test.tsx)及[共享侧栏](../../../packages/ui/test/isolated/desktop-sidebar.test.tsx)，270项／4357断言通过；UI／Desktop类型、21个变更源码与测试文件的Biome、文档结构／影响、测试归属与边界检查通过。内嵌浏览器加载实际Native与生产编译CSS、独立合成bridge，逐步观察深浅主题、500／800／1280px布局、四页切换、编辑器／提供商／MCP下拉选择、模型开关、右栏开合与重开；菜单Escape只关菜单，下一次才关编辑栏，焦点返回对应入口。1280px下四页标题位置相同、均为24px，内容列880px；500px下侧栏仍200px、水平留白20px且无横向溢出，详情面板内容可读。最终页面无浏览器错误；未重验完整安装版Electron、真实Service或外部提供商，保留既有嵌套`@keyframes`编译提示。

模型和提供商设置的普通保存过程不再插入独立状态段落，提供商保存／删除成功直接更新原列表并关闭所属编辑面板；取消、控件忙碌及失败／结果未知的原申请查询保持。附件准备仅保留原忙碌图标、无障碍名称和取消入口。环境信息有业务名称时保留原名，否则普通页面回退为“Shell”／“子 Agent”；内部执行 ID 及“执行状态待核实”仅供测试诊断显示，实际操作仍绑定原 ID，执行权未核实仍撤销停止资格。定时任务的运行记录沿共享 UI 显示中文状态。设置、环境、附件和任务的回归归各自原有 DOM 测试，不改变 Main／Service 操作协议。

Native 自绘的会话、工具、输入、设置及浮层共用 UI 的 [`--font-ui`](../../../packages/ui/src/desktop/fonts.css)。主窗口、独立窗口和沙箱预览控件引用同一份字体定义。汉字与中文标点优先匹配本机 Noto Sans SC，字体或字形缺失时走平台回退。英文沿平台界面字体，Windows 优先 Segoe UI。设置页的页面、右栏标题与编辑器名称为 500，字段名、分组名、模型／连接名称、徽标说明、表单标签与当前值为 400；不再让普通设置名称继承 `strong` 或标题的粗体。其他界面标题仍消费共享 `--font-weight-semibold: 600`，Markdown 强调沿原语义样式。共享 `--font-mono` 为代码块、行内代码、Shell 输出、执行轨迹与等宽配置输入提供系统等宽字体。缺少斜体字形时由 `font-synthesis: style` 保留倾斜效果。客户端默认字号由共享 `--ui-text-size: 14px` 管理；[Native样式](../src/native-tailwind.css)与[设置样式](../src/native-provider-settings.css)中的窗口菜单、设置普通段落、按钮、模型／连接主名称、表单标签和输入、完整详情正文，以及浏览器地址和失败正文统一消费该基准。模型名称多行输入保留等宽字体，字号与普通输入一致；页面标题、徽标、标识符与辅助说明保留各自层级。设置导航不再重复定义窄窗字号，窗口缩放只改变布局。设置与输入区沿[公共控件](../../../packages/ui/README.md)的图文对齐规则，选项勾选使用14px并垂直居中，长名称截断时前后图标保持完整；具体归属与本轮隔离验证由UI owner维护。样式入口先登记 `theme, base` 层，再引入 utilities，保持原生控件的字体继承低于组件明确字号；既有 utilities 与 components 的相对优先级保持。提供商删除确认沿用共享窗口级弹窗的正文样式。

2026-11-06，Windows x64／Bun1.4.3，`5d39518e1` 加本轮字重调整：生产 CSS 编译与三个样式文件的 Biome 检查通过。隔离浏览器加载实际 Native 组件及生产 CSS，逐步观察用户菜单进入设置、四个分类切换、提供商右栏与下拉开合、Escape、取消及返回会话；普通标签和列表名称实测为400，页面／编辑栏标题为500，“个人工作区”为14px／400，会话正文仍为500。返回后草稿保留，用户与助手消息各一份，未见重复或卡住。本轮仅修改样式，复用未变的组件与交互回归；未重验完整安装版 Electron、真实 Service、macOS 或 Linux。本机原始证据已缺失。

2026-11-04，Windows x64／Bun1.4.3／Chrome156.0.8078.80，`9855b3c56` 加本轮字体修复：原 Markdown、代码复制及输入编辑三个完整文件17项／219断言，UI／Desktop类型、五文件Biome、测试归属和文档结构／影响检查通过。[内容浏览器夹具](../test/markdown-content-browser-runner.fixture.ts)在1280／390px及深浅主题通过；实际字形分别为 Geist-Italic、Geist-Mono-Italic、MicrosoftYaHeiUI-Bold 和 Geist-Mono，中文斜体与正体的同位置截图不同。逐步观察占位→图表、流式开始→追加→完成、错误→修正、主题切换及输入编辑，原正文、代码和输入保持一份，未见字体回退闪变、重复正文或页面异常。此为生产组件与编译资产的隔离浏览器证据，未重验完整安装版 Electron、macOS 或 Linux。本机原始证据已缺失。

[Native 样式](../src/native-tailwind.css)的窗口留白继续随左侧导航过渡。会话右栏由共享 SessionPage 直接切换宽度。设置不再读取 420px 右栏宽度或使用右侧滑入；它共享表单正文、底栏和滚动组件，在设置浮窗内占用同一内容列。定时任务新增和编辑由共享弹窗呈现。

2026-11-01，Windows x64／Bun1.4.3／Electron44.3.0，右栏溢出修复：页面壳、Windows菜单、提供商、MCP、Skills、定时任务和SessionPage七个受影响完整文件206项／3298断言，UI／Desktop类型、12个变更源码与测试文件的Biome、文档结构／影响、测试归属及边界检查通过。[既有浏览器入口](../test/session-shell-browser-runner.fixture.ts)扩充[几何检查](../test/session-shell-geometry.fixture.ts)，仅在[隔离夹具](../test/session-shell-browser.fixture.tsx)内启用Windows Mica标记；500／800／1280px、560px高、深浅主题六组共1039帧检查外框留白、标题／底栏边界、双击聚焦、滚动与重开，均通过。正文建立定位边界，将Radix隐藏表单控件留在内部滚动区，防止短窗口中聚焦带走整个栏体。实际Windows开发窗口逐步观察定时任务、提供商及MCP开合和Escape恢复；内嵌浏览器另观察窄窗下拉菜单、长表单末尾及Skills详情，标题和底栏保持可见，外层滚动量与溢出量均为零。同次入口的八组阅读区几何检查通过，但随后完整会话视觉段在`light: action opacity`断言失败（0.45与1）；以HEAD的Native、共享布局与样式源码对照构建后同样失败，未取得该完整入口通过结论，不将本轮设置证据扩展为完整会话或安装发布资格。本机原始证据已缺失。

2026-10-19 Windows x64／Bun1.4.3、`f734245a` 加本轮动画改动：[Native页面](../test/isolated/native-new-conversation-dom.test.tsx)、[提供商](../test/isolated/native-provider-settings-dom.test.tsx)、[MCP](../test/isolated/native-mcp-settings.test.tsx)与[Skills](../test/isolated/native-skills-settings.test.tsx)四个完整文件111项／1713断言及Desktop类型检查通过；连同共享三文件共142项／2007断言。设置宽窄栏的逐帧布局证据见[UI owner](../../../packages/ui/README.md#原桌面展示层)，该夹具使用实际RightSidebar与Native CSS，不代证完整安装窗口、真实服务或其他平台资格。

正式 [NativeDesktop](../src/native.tsx) 已使用原 kite-desktop 的共享 [SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx)、Sidebar、Conversation、Composer 与 RightSidebar。[renderer 入口](../src/native-main.tsx)载入原主题、字体、Tailwind/typeset 和共享 CSS；[构建器](../scripts/build-native.ts)复用原 Vite/React/Tailwind 管线，仅替换 renderer 构建，Main/preload、Service 闭包、递归制品清单与使用锁保持。macOS 沿原 hiddenInset 与 trafficLightPosition 布局；正式 workspace 仍为原八个。

[输入方式监听](../src/native-input-modality.ts)由 renderer 入口在挂载前安装，在 document 捕获鼠标／触摸和键盘事件，通过根元素 `data-input-modality` 统一控制原生控件、共享组件与 Portal 的焦点外观。[Native CSS](../src/native-tailwind.css)在 pointer 状态关闭 outline，并约束 Tailwind `focus-visible` ring／边色及调宽把手光环。普通表单字段通过键盘聚焦底色区分位置，提示词编辑器保留光标和稳定的输入区底色。实际 focus、输入、菜单／弹窗归焦和键盘导航保持，未增加 blur 或阻止默认事件。键盘仍可恢复焦点提示，Web 未安装此 Native 监听。

2026-10-18 Windows x64／Bun 1.4.3，基于 `f734245a` 的本次焦点样式变更：隔离 Vite 编译的实际共享组件在 Electron 44.3.0 中通过21项点击／键盘检查；包含原工作区既有样式调整的 Chrome 155 无头夹具通过23项，另核亮暗主题添加／编辑按钮的透明悬停和按下背景、相同图标颜色。控件实际保持 focus，菜单／Dialog／Sheet 关闭归焦无残留外框，Tab、键盘菜单退出及按钮／滑块光环恢复，草稿保留，零页面异常。上述[共享页面](../../../packages/ui/test/desktop-page.test.tsx)与[Native 新对话](../test/isolated/native-new-conversation-dom.test.tsx)两个完整文件31项／567断言、Desktop／UI typecheck、定向 Biome 和文档检查通过。隔离编译保留原嵌套 `@keyframes` 提示；未运行全量默认测试、正式安装窗口或其他平台。

[适配器](../src/native-presentation.ts)只将生成 Client 的真实 Workspace/Session/Message 转为原 UI view model。目录状态与时间消费同快照只读 activity，缺能力或未记录的事实保持待读取／未知；完成消息不推断 final reply、Turn、Tool grouping 或执行成功。正文 slot 继续使用现有 ModelOutputMessage 与完整原身份 reader；未知格式、预览与不完整内容继续保留。正文未增加但准确Model或已有原Run事实结束时，将重新核验提示交给[共享reader](../../../packages/ui/README.md)，不从宿主状态生成未完成警告或复制资格；原Main lease每次open沿Client读取当时snapshot，不按正文hash复用旧执行状态。原 Composer 的发送、草稿、model choice 和 planMode 回调沿现有 Native controller，不建立第二条提交链。

显式自动测试模式中的“会话工具”将已有后台目录、Runtime logs、Context、恢复、权限、管理、原命令与草稿面板接到原可调整宽度的右侧栏。侧栏开关不卸载对话区，管理操作保留本视图已读的完整正文；关闭读取仍只 abort 所属 GET。[设置浮窗](window-and-navigation.md#设置浮窗)采用双栏和原主题偏好，模型／提供商／MCP／技能数据仍沿准确观察与原提交路径。只有真实端口提供操作 callback；工作台仍按手册隐藏。原定时任务草稿页、新对话准备与首次发送、全局目录状态和时间排序、环境信息卡与只读子详情已迁入，空间移除已接原侧栏与主窗口自绘确认；空间和单会话离线历史清理已接同一公开维护，安装版五项常用维护的 macOS 已验范围见[Native owner](native-release.md#macos-安装版离线维护)，这些原主入口已有正式适配，完整行为与阶段退出仍须按[PC 主线](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09pc-迁移完整默认回归)的动态结果及剩余资格核对。

[原页面契约测试](../../../packages/ui/test/desktop-page.test.tsx)迁回原 12 项展示断言；现有 Native 目录、草稿、问答与计划 DOM 只调整控件/浏览器 API，保留业务断言。源码外 [Native 候选](../test/isolated/native-bundle.test.ts)与[driver](../test/native-bundle-electron.fixture.ts)已核编译 CSS/字体、可操作 Composer、新 preload bridge、实际审批/任务、冷读和两层使用锁收尾。准确输入、原失败与结果归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08复用原-pc-桌面展示层)，不代表完整客户端、installed 全量、独立审查或 Windows/Linux 阶段退出。

## 原启动页与初始化重试

Windows Mica 与 macOS Vibrancy 窗口的[启动样式](../src/native-startup.css)仅在 Main 已确认 `data-window-material=mica/vibrancy` 时将 `.kite-client.desktop-startup` 设为透明，准备中和初始化失败沿用同一容器，直接透出原生材质。文字、图标与共享按钮保留原主题及交互；未确认材质的窗口保留原实色启动背景，服务准备与重试逻辑保持。

2026-10-14 Windows x64／Bun 1.4.2，启动页 DOM 完整文件3项／58断言通过；实际 Chrome headless 按 renderer 的 CSS 顺序载入当前 Tailwind 编译结果、启动样式与共享 CSS，核亮／暗、Native Mica／无材质／非 Native、准备中／失败共12种组合：Mica 启动容器及其承载层透明，其他组合保原实色，文字与重试按钮保主题颜色。定向 Biome、文档结构与影响检查通过；此 CSS 验证不代证 Windows 桌面的最终材质合成，Main 的材质选择未改。

[启动入口](../src/native-main.tsx)先提交同一[启动外框](../src/native-startup-frame.tsx)，并行读取可选窗口材质，在 Electron 首次窗口加载事件后导入工作区模块。材质尚未返回时使用主题背景。模块加载失败可在启动页重试整个文档。[NativeStartup](../src/native-startup.tsx)继续负责服务初始化的进度、诊断和重试。[正式入口](../src/native.tsx)完成 Main attach 和首屏 Workspace／Session 目录观察后显示 SessionPage，空目录与未配置模型可以进入处理。

启动页的尺寸按边框盒计算。初次渲染用视口高度，进入窗口外壳后使用内容区高度。内边距计入这两个尺寸，失败内容超高时在启动页内部滚动。 [启动样式](../src/native-startup.css) · [窗口容器尺寸](../src/native-tailwind.css)

2026-11-27 在 Windows Electron 44.3.0 的隔离窗口加载生产 renderer，延迟工作区载入并控制首次 attach 失败。共采集 85 帧，首次外框、等待服务、失败、重试和进入主界面期间，文档高度与视口一致。将失败页缩至 180px 高时，启动内容区可以滚动，键盘聚焦可见的重试按钮并按 Enter 后进入主界面。

2026-11-26，Windows x64／Electron 44.3.0 隔离 Profile 实窗在工作区脚本的首次请求被延迟并取消时，依次显示启动外框和失败提示。按 Enter 后再次显示启动外框，工作区正常接管，窗口材质 IPC 此时尚未返回。延迟和失败由隔离夹具注入。

2026-11-25 在 Windows x64 的隔离 Electron 窗口中加载正式构建的渲染器，控制启动桥接结果，依次确认首次加载、失败、重试和进入主界面。每次显示启动页时只有一个 56px 白底图标，渲染资源与桌面 ICO 字节一致。

[窗口容器](../src/native-window-frame.tsx)在准备中、启动失败和重试时使用 `showHeader=false`，不渲染自绘顶栏与 Windows 菜单，也不监听 F10／Alt 菜单导航；内容区使用整个窗口高度。缺 bridge 的失败页使用同一显示规则。完整首屏目录观察通过后显示顶栏与菜单。进入主界面后的连接失败沿原逻辑保留页面和顶栏。Main 继续负责原生窗口按钮，服务准入、诊断、重试和退出沿原端口。

2026-10-14 Windows x64／Bun 1.4.2，`5f41fc3d` 加菜单及启动 header 调整：[启动 DOM](../test/isolated/native-startup-dom.test.tsx)与[窗口动作 DOM](../test/isolated/native-window-actions-dom.test.tsx)两个完整文件4项／90断言通过，覆盖准备中及首屏目录等待、启动失败、重试、进入应用后恢复菜单、隐藏时菜单快捷键零宿主调用，以及迟到观察、后续连接错误和原草稿。Desktop typecheck、定向 Biome、文档结构与影响核对通过；Biome 保留原未改动 fragment 提示。本次未重新运行真实窗口或完整默认测试，下面既有窗口证据不代证本次启动 header 显隐。

初始化失败保留启动页、公开错误分类和明确“重新尝试”。初始目录观察确认 unavailable 时显示 `native_directory_unavailable`，不会一直显示准备中；原 generation 后来取得完整可用目录仍自动进入。同步状态阻止重复点击；每次重试撤销旧观察、所属历史读取和旧 generation，迟到响应不能覆盖新的目录。Main 的 detach 只释放读取与选择，不停止 Service、Run 或重发业务。进入主界面后连接或目录读取失败保留原页面与草稿，不重新遮挡。缺 preload bridge 时沿同一启动页说明资源错误，不提供不能执行的重试。原“保存诊断”现已接回，范围见下节；完整安装恢复仍按原方案验收。

首次打开分页侧栏时，若 Client 尚无已应用游标，[Main](../electron/caller/observation.ts) 在恢复会话和读取首屏目录前，先向已准入的 Store 读取全局项目目录快照的游标。重叠的 attach 共用这次读取。事件订阅从该游标之后开始，覆盖准备期间的新变化，避免回放旧库的全部通知挤满事件流缓冲区。快照和 ready 都不推进已应用游标。有已应用游标时仍按它接续。基线读取失败立即使观察失效，沿原连接核验和目录重读流程恢复。[主进程回归](../test/native-refresh.test.ts)覆盖订阅起点、启动期间的变化、重连、重叠请求和首次读取失败。

[Main](../electron/main.ts)从已完成真实身份准入的 paired Service 向 [NativeCaller](../electron/native-caller.ts)交接同一个 Client 的一次初次许可，首次 attach 不再重复 `/v1/server`。许可消费前同步清空，Main 核原 paired Service 与退出状态；detach、网络释放和关闭都撤销未消费许可。standalone Client 的缓存 `serverInfo` 不能替代准入，后续重连仍沿 Client 完整身份核验。内部交接不增加 renderer／IPC 权利，不改变必需能力或超时；[真实 HTTP caller 测试](../test/native-caller.test.ts)核一次交接、再次准入、错 Store／profile 和撤销，准确结果归[普通启动进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通启动目录恢复与准入交接)。

[启动 DOM](../test/isolated/native-startup-dom.test.tsx)沿实际 NativeDesktop 核首次等待、未核目录、空项目／无模型、两类失败、重复重试、旧响应隔离和进入后草稿保持；同轮原新对话／草稿／定时任务测试保业务断言。原[源码外 macOS 整窗口](../test/isolated/native-bundle.test.ts)核编译启动样式及首次／冷启动完成后进入原页面，保原任务、审批、冷读与退出；实际窗口不代证初始化失败矩阵。代码输入、执行结果及剩余迁移归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原启动页与初始化重试)，完整 PC、安装恢复及阶段退出仍按原方案核对。

表单校验和右侧文件预览失败在所属界面反馈。例行设置写入和管理操作沿用原按钮名称，等待回执期间使用现有控件的忙碌状态或重复提交限制。MCP 添加表单和服务详情中的操作失败在原面板内提示，直接请求失败和后续失败回执都不弹 Toast。Shell、MCP 列表开关和定时任务的操作失败使用所属页面的 Toast；项目重命名和会话管理弹窗使用弹窗内的 Toast 容器，关闭提示后仍保留原表单和核对入口。会话执行循环的异常留在会话消息区，实际工具执行结果留在对应过程记录。见[客户端状态反馈规范](../../../docs/development/subsystems/clients.md#状态反馈规范)及[审批提交反馈](session-controls.md#原审批面板与授权观察)。

2026-11-16，Windows x64 使用[生产界面浏览器夹具](../test/prompt-send-browser-runner.fixture.ts)的 `--feedback-only` 跑过深浅主题及 1280／800px 四组。逐段核对按钮加载、回执未知的单条 Toast、刷新保留原提示、确认受理后撤下，以及首条失败在目标会话读取仍暂停时出现、接管后保留同一提示与原草稿、切换会话后撤下。受控桥只发用户点击的两次提交。[完整发送 DOM](../test/isolated/native-new-conversation-dom.test.tsx) 119 项通过，[真实文件预览窗口](../test/isolated/office-readonly-host.test.ts)复验了预览区的失败与重试。

旧读取的失败与成功使用同一展示归属：refresh 的 state 和 select/draft.read 捕获 generation、viewIntent 与 Main 退出生命周期 epoch，迟到拒绝不影响后来的页面；全局目录绑定 generation 与生命周期。读取、会话和草稿失败沿原局部状态、提交记录与后台恢复核实；诊断开关不再开启这些错误的全局Toast。只有普通客户端独立业务入口可提交临时消息，后台读取不会清除或继承它。原全局“操作未完成” AlertDialog 已移除；[NativeToast](../src/native-message.tsx)通过 Portal 脱离会话正文与滚动布局，通常挂到 `document.body`，按会话区域的 CSS anchor 固定位置与宽度，避开标题栏和右侧网页。原 `beforeConversation` 渲染入口保留标题栏布局判断。设置中的错误 Toast 挂在当前设置 Dialog，仍只临时显示一条；同一呈现内更换挂载点保留原剩余时间，失去原挂载点的 hover／focus 不留下暂停。设置表单仅在字段校验处保留局部异常提示，业务提交错误使用 Toast，不复制为设置行内错误。消息停留6秒，hover或焦点在消息内时暂停，可以明确关闭；准确 occurrence ID 使旧定时器、关闭动作和未提交渲染不能清除继任消息。

[错误反馈宿主](../src/native-error-feedback.ts)仅管理当前呈现中的消息、关闭和寿命，不成为业务状态或回执。原 Native 根通过可选 `ErrorFeedbackContext` 消息回调覆盖会话与设置的实际 React 子树（含 Portal）；复制、附件／图片准备、模型选择，以及提供商／模型／Skills 设置沿此入口反馈。未提供回调的独立消费者保留原可见反馈。回调捕获 generation、Store、Session、view/page intent 与当前页面类别的呈现身份，同一身份保持稳定；切换会话、设置类别或关闭设置立即退役旧提示与回调，返回同名会话也不能接纳旧失败。普通错误与原审批队列互斥，只有当前有效消息暂停审批；关闭、超时和换页不清除原审批 command 或解除未知写入保护。主动删除、移除、卸载的成功和失败均通过 Toast 反馈，移除分区、附件、引用标签、草稿模型、新增模型输入行和删除浏览器批注成功时仅更新原界面。其他例行成功及进行中状态不进入 Toast。只在本次操作的明确回执或本地编辑生效后报告成功，取消或未确认的结果不报成功。项目和会话移除使用 Store 作用域以跨越被删除页面的切换。字段校验保留就地。设置后台自动重读同一失败按 episode 去重，主动重试或恢复后的新失败可再次反馈。

目录不可用无论来自本次目录 GET，还是 Main 状态观察中的 `directory.unavailable`，均由同一原作用域的后台只读恢复重新核实。确认同 Store、原观察作用域仍有效的目录恢复成功后，唤醒该作用域已有的其他只读恢复，沿原 key 和并发上限重新核实，不再额外等待旧退避档位；仍在途的同 key 读取不重复启动。原答复只查询已保存的 Command；确认该原答复回执后也唤醒同作用域已登记的目录恢复，不把缓存的 unknown 当作连接恢复，不因核实目录重新发送答案或工具。当前可见作用域的只读失败按 250／500／1000ms 退避并保持 1 秒上限，最多两项并发；这只影响原读取，不调用模型或重投答案。会话切换、隐藏、Store／generation 变化与退出仍撤销所属恢复。

[可读错误映射](../src/native-message.tsx)维护普通客户端实际可触发的三类错误：移除前核实项目不存在、本地数据存储异常和Service未分类处理异常；其余普通业务异常使用中性兜底，不回显内部原因或推断业务成败。无producer、仅状态枚举、只有诊断展示或已有其他局部owner的条目都不作为全局别名。私有存储也承载配置与操作日志，不能一概称草稿失败。业务已有添加／移除空间的有效回执后，后续目录或状态刷新失败沿原读取恢复，不改报原业务失败或未知，亦不重发业务。分支初始读取、项目选择与刷新保持静默，普通目录无须 Git。[新对话分支选择](session-controls.md#native-新对话准备与首次发送)使用全局确认框处理放弃改动，切换失败通过 Toast 反馈。用户配置审批方式不经过工具审批；真实权限、Store／scope、CAS与启动失败门禁保持。明确退出无条件关闭界面，不再存在退出确认失败Toast或其IPC通知链。

2026-11-06，macOS arm64／Bun1.4.4，本轮按普通客户端实际Toast路径核对原43个映射，最终只保留项目记录不存在、本地数据存储异常和Service处理异常三个专门映射及中性兜底。五个完整DOM文件（Toast、首次会话／草稿、读取归属、窗口动作、恢复压缩输入）118项／2364断言通过，含普通客户端三类移除错误提示、诊断开关不新增Toast、原草稿CAS／同ID查询与恢复零重放。恢复测试改为等待真实Main选择及草稿读取，不再把Toast出现作为同步屏障；原业务与恢复断言保留。前轮Main Conversation／WorkspaceRemoval和Node私有数据18项／172断言的实现输入未变，复用其真实producer边界证据。沿现有隔离Native shell、普通生产样式与诊断关闭，实际观察三类普通空间移除错误的弹出、关闭及后台读取失败，93帧最多一条Toast，草稿与240px阅读位置保持、页面异常为空；受控bridge仅验证真实UI处理，不代证实际Service故障或安装包。Toast组件与CSS未改，复用前轮`error-audit-review.json`的设置Dialog归属、剩余约4秒退役和返回无复现，以及`review.json`的主题／宽度与分栏几何；已删除诊断映射的文案观察不再作为当前资格。退出控制器的变更及验证另归下方退出owner，不由上述浏览器夹具代证。本机原始证据已缺失。

[真实页面归属回归](../test/isolated/native-read-ownership-dom.test.tsx)在原源码下实际三红，修后8pass/61assert：旧选择、草稿和事件状态的拒绝不污染新会话；当前错误、全局目录错误、未知首次提交的同ID查询及启动真失败继续成立。[正式默认 Shell 整窗口](../test/isolated/native-shell-lifecycle-bundle.test.ts)保全部原断言、预算与故障路径，在 firstWindow 连接后被动记录公开启动错误与操作弹窗；正常启动、真实 parent 完成、准确停止及最终冷读要求记录为空。该观察不代证此前首屏的瞬时提示，SIGKILL 后真实断线继续保留。准确 owner 全量、原失败与本地交付证据见[客户端修复进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11客户端迟到读取误报)。

## 原启动诊断保存

原 [saveStartupDiagnosticReport](../electron/startup-report.ts) 从 kite-desktop 逐字迁入，原两项[保存测试](../test/startup-report.test.ts)只调整 owner import。Service 的真实 Store 打开失败产生闭合 `data_unavailable/opening_store`，配对启动准入失败在关闭所属 child 后把有效诊断交给 [Main](../electron/main.ts)。没有有效 Service 诊断的通用连接、资源或目录错误不显示保存按钮；重试清除前次诊断，进入主界面不保留该启动操作。诊断协议与报告生成归 [Service owner](../../service/README.md)，不导入旧 runtime，也不恢复旧数据迁移。

[preload](../electron/preload.ts) 固定提供 `startupStatus/saveStartupDiagnostic`；[IPC](../electron/native-ipc.ts) 只接受无 payload 的两个固定端口，核当前窗口、准确主 frame 和 renderer URL，不打开业务 caller。renderer 只得到可保存与保存结果，不接收报告、路径或任意文件写权限。Main 复用原系统保存对话框、JSON filter 和默认文件名，只有用户选定新路径后才以 `wx/0600` 写入。取消不写，已有文件不覆盖；保存失败沿原启动页说明选择新的文件名重试，不把 OS 异常正文或路径送回页面。对话框等待后重新核 frame、当前窗口和捕获报告，重试或退出撤销旧保存资格。

报告保原 `kite.startup-diagnostic.v1` JSON 形状、缩进及固定处理提示，只记录当前真实错误分类与准备阶段；没有有效的存储格式号诊断，`actualSchema/expectedSchema` 均为 null，不推断损坏类型或旧格式迁移。原 [NativeStartup](../src/native-startup.tsx) 的保存按钮／错误提示与明确重试沿当前 [NativeDesktop](../src/native.tsx) 接入。保存和读取诊断不发送任务、不修改原 Store。

[闭合诊断](../../service/test/startup-diagnostic.test.ts)、[实际配对失败与重试](../../service/test/isolated/paired.test.ts)、[Main 保存资格](../test/native-startup-ipc.test.ts)和[启动 DOM](../test/isolated/native-startup-dom.test.tsx)分别核 producer、交接、无 payload／迟到 frame 与报告变化、原页面及固定失败提示。原[源码外 macOS 整窗口](../test/isolated/native-bundle.test.ts)保已有任务／冷读／退出断言，再以同一不可变候选运行[诊断 driver](../test/native-startup-diagnostic-electron.fixture.ts)：真实坏 Store、原保存入口、取消／已有文件／新 JSON、原坏文件保持、外部修复后同窗口明确重试和零 Model。只有 OS 对话框的选路径 callback 被控制，不代证 OS 人工点击或所有存储故障分类；原 120秒整例预算保持，新增 driver 有界20秒，页面10秒。实际结果、输入和仍未验的完整恢复／平台范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原启动诊断保存与明确重试)。

## 原主题与窗口背景联动

[外观选项](../src/native-settings-workspace.tsx)使用同组原生单选框，日夜场景中的窗口按各自主题取色，跟随系统在同一预览中左右拼合。选中描边与勾选标记留在卡片内，键盘焦点单独显示。设置内容区不超过 500px 时改为单列。

[useNativeTheme](../src/native-theme.ts)通过「设置 → 外观」切换深色、浅色或跟随系统，沿用 `kite.desktop.theme` 本机偏好、DOM theme／color-scheme 和系统媒体监听。现有[preload](../electron/preload.ts)固定提供 `NativeThemeBridge`；业务 `NativeBridge` 仍只持原请求与观察，有限展示夹具可不提供窗口端口。主题沿独立固定 IPC 到[Main](../electron/main.ts)，只接受原三个值、当前窗口的准确主 frame 与 renderer URL；额外字段、陌生值、其他 frame 和已销毁窗口在改变外观前拒绝。

Main 迁入原 nativeTheme.themeSource、创建时背景和 updated 监听，无系统材质时[窗口底色](../electron/native-window-appearance.ts)为浅色 `#ffffff`／深色 `#181818`，关闭后移除所属监听。Mica／Vibrancy 的窗口继续透明，左侧导航仅叠半透明侧栏底色，不以主体实色覆盖。macOS 会话[侧栏](../src/native-navigation-material.css)使用 AppKit 的原生模糊和原有半透明底色，运行指示器更新时不再经过额外的网页背景模糊层。固定主题随原偏好立即同步，跟随系统时由实际外观引擎更新；恢复本机偏好沿同一 Hook。窗口外观端口不打开业务 caller，连接或初始化失败不妨碍同步已有偏好，也不改变 Store、任务、草稿或 Service 生命周期。公共 HTTP 和私有数据格式保持。

[Native 样式入口](../src/native-tailwind.css)与主窗口、独立设置和菜单共用 [UI 主题](../../../packages/ui/src/desktop/style.css)。[内容主题](../src/native-content-theme.css)保留 `.client-main-panel` 的局部排版。正文 14px、字重 430、行高 22.75px，提示词输入和选择器均为 13px。围栏代码为 12px、行高 20px，继续使用 lowlight 的语法分类。`--message-tint` 表示用户消息底色，交付、失败和取消的状态仍由消息记录提供。Web 使用独立样式。

深浅主题的窗体、文字、导航、用户消息、输入框和主操作使用中性灰阶。Windows 与 macOS 的深色阅读区共用[不透明的中性灰底色](../../../packages/ui/src/desktop/styles/sidebar-and-schedules.css) `#181818`，正文用 `#e0e0e0`，导航和辅助文字分别用 `#bfbfbf`、`#acacac`，让正文在长回复里更清楚。卡片与代码用 `#242424`，输入区用 `#2e2e2e`，用户气泡用 `#323232`。浅色阅读区使用白底和 `#222` 正文，输入区用 `#f2f2f2`，代码块用 `#f8f8f8`，气泡用 `#eee`。正文中的文件与网页链接共用 `--markdown-link-color`，浅色 `#145fba`，深色 `#4c9eff`。深色主题的说明、成功、重要、警告与错误分别使用蓝、绿、紫、琥珀和红色。说明和文件引用使用 `#60a5ff` 文字，蓝色底纹使用独立的 `--info-tint`，让小字在悬停时保持清晰。深色主题的技能引用与重要提示共用紫色文字 `#c28aff`，底纹由 `--important-tint` 单独调色。变更列表和代码增删共用成功与错误色。[Markdown 浏览器回归](../test/markdown-content-browser-runner.fixture.ts)按实际合成底色检查五种提示标题，深色对比度至少 6.5∶1，浅色至少 4.5∶1。[变更列表](../src/native-workspace-changes.css)使用与设置和主导航一致的选中底纹，当前提交和文件在原行内增加细描边，文字尺寸与字重不变。[独立预览样式](../electron/isolated-preview-chrome.ts)在沙箱文档内同步外壳颜色，保留 Office 文档本身的配色。按[WCAG文字对比](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)核13px可用文字至少4.5:1，按[非文字对比](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)核必要焦点／状态图形与相邻底色至少3:1；不把hover前后两种装饰底色互比作为3:1要求。未来新增配色需提供完整前景／底色组合并通过同一核对，不能只替换背景值。

2026-12-12，Windows x64，`6b35a9d9e` 加本次工作区改动。桌面手册原先写 26px 发送／停止位，改动前的窗口与 [Composer 样式](../../../packages/ui/src/desktop/style.css)实际采用 32px。为保持点击面积和发送、停止替换时的位置，本次沿用 32px 按钮，区分空白、可发送和忙碌外观。新对话输入提示采用单行省略，避免出现首字后输入框高度变化。

Bun 1.4.4 逐文件运行 `bun test` 的[侧栏](../test/isolated/sidebar-actions-browser.test.ts)、[权限切换](../test/isolated/permission-switch-browser.test.ts)和[新对话](../test/isolated/native-new-conversation-dom.test.tsx)回归通过。Chrome 159 通过[发送夹具](../test/prompt-send-browser-runner.fixture.ts)的 `--sending-only` 核对首发标题、临时会话行、消息接替和拒绝后草稿回填。用[会话窗口夹具](../test/session-shell-browser.fixture.tsx)和[布局回归](../test/session-shell-geometry.fixture.ts)检查深浅主题、500／800／1440／1920px 窗宽下的输入区、滚动条预留与会话切换。另在 380–800px 九档宽度检查首字输入与清空，在强制颜色模式检查焦点轮廓。深浅主题各核对 97 组前景与背景，覆盖正文、输入区、链接、提示块和焦点。正文与阅读区对比度在深色下约 12.77∶1，浅色下约 15.91∶1。受测文字均高于 4.5∶1，必要焦点均高于 3∶1。首字输入、清空和切换主题时，发送箭头与底色同步变化，336 帧采样中最低对比度约 5.5∶1，按钮位置不变。

Electron 44.3.0 隔离窗口及 Chrome 159 使用合成会话观察预览点选、方向键、跟随系统、减少动态效果与关闭设置后的草稿、标题和焦点。对照升级前的桌面夹具，深浅各 17 处文字的字体栈、字号、字重、行高和字距一致。用[Markdown 回归](../test/markdown-content-browser-runner.fixture.ts)核对网页、可下载文件和行号链接，以及 14px 文件类型图标。28 组冷切换逐帧核对输入区。模型占位只在隐藏且不可操作的待呈现页内出现，显示后同一模型的圆环与按钮位置稳定。验证使用同一渲染器内的设置浮窗。未覆盖独立设置视图的原生合成、真实模型、macOS 或发行安装。

2026-11-06，内容背景压暗，Windows／Bun1.4.4，`5d39518e1` 加本轮CSS差量：主区与右栏从 `#1f1f1f` 降为 `#181818`，输入框与用户消息从 `#313131` 降为 `#262626`，卡片／代码块从 `#2b2b2b` 降为 `#222222`；accent、内联代码与细边框同步收低，正文／次级文字、500字重及左侧玻璃层保持。生产CSS编译和Biome通过。隔离实际Native组件观察右栏打开／关闭、深浅主题切换与草稿保留，页面无异常；计算样式核主区和右栏RGB24、输入区与用户消息RGB38，普通段落仍为RGB237／13px／500，浅色仍为原配色。用新计算变量复核77组配色零失败，最低文字4.6244:1、焦点3.1387:1；深色正文／主体15.1668:1，次级文字／主体10.3952:1。本轮只有颜色变量变化，复用未变组件和运行语义证据，不扩展完整安装或系统材质资格。本机原始证据已缺失。

2026-11-06，正文500字重，Windows／Bun1.4.4，`5d39518e1` 加本轮CSS差量：只在会话主区 `.typeset-chat` 设置500，行内代码与pre显式保留400，输入框及两侧栏不继承正文覆盖。生产CSS编译和Biome通过。隔离实际Native组件只将bridge夹具的固定Reply文字换为中文段落、列表和代码，组件逻辑与磁盘上的生产JS未改；观察正文阅读及右栏展开后的换行，原草稿保留、页面无异常且无外层横向溢出。计算样式核用户／助手普通段落和列表13px／500，标题与strong为600，行内／围栏代码Consolas 13px／400，输入框13px／400、侧栏14px／400。当前系统字体文件核Segoe UI为400／600、微软雅黑为400／700，没有独立500字面；CSS500由浏览器匹配现有字面，中文增粗可能不明显，未更换原字体或开启额外字重合成。此范围不代替完整安装版或其他平台字体资格。本机原始证据已缺失。

2026-11-06，正文亮度调整（字重调整前），Windows／Bun1.4.4，`5d39518e1` 加本轮CSS差量：仅将深色正文由 `#ccc` 提高为 `#ededed`、次级文字由 `#b5b5b5` 提高为 `#c6c6c6`；13px／400字重、背景与布局保持。生产CSS编译和Biome通过，隔离实际Native组件核正文计算颜色为RGB237、字号13px、字重400，祖先合成opacity为1；菜单打开／Escape、hover和深浅主题切换保留草稿与原两条消息，页面无异常。77组配色重新计算零失败，深色正文／主体由10.2638:1提高为14.0792:1，次级文字／主体为9.6498:1；所有已列组合的最低文字4.6244:1、焦点3.1387:1，浅色仍沿原配色。本轮仅变更两个颜色变量，复用未变组件JS和运行语义证据；此为所列颜色组合与隔离组件范围，不是完整安装版或全产品无障碍认证。本机原始证据已缺失。

2026-11-06，中性灰与对比度阶段（正文提亮前），Windows／Bun1.4.4，`5d39518e1` 加本轮CSS差量：生产CSS编译和定向Biome通过；以实际Native隔离组件逐步核深浅主题切换、审批菜单打开／Escape、鼠标hover、键盘Tab焦点出现到3px稳定外圈，以及灰色链接下划线和Consolas 13px行内代码，未发送任务。原草稿保留，用户／助手仍各一条，三栏框架保持。用浏览器实际计算的变量，对page、card、composer上的单层normal／hover／selected／pressed、主按钮、焦点、红绿状态和深色代码颜色共77组计算未舍入的对比度，零失败：文字最低4.6244:1，焦点最低3.1387:1；深色正文／主体为10.2638:1，次级文字／主体为8.0386:1。实际hover文字色与合成背景、稳定焦点样式另有DOM与截图取样，既有67项布局／桥测试及Desktop类型结果复用于未变的TSX和协议，隔离组件JS与上轮哈希一致；本轮只重编CSS。此结果覆盖所列主题与颜色组合，不是全产品无障碍认证，也不代替完整安装版Electron、任意新增颜色或原生玻璃最终合成验收。本机原始证据已缺失。

2026-11-06，Windows／Bun1.4.4，`5d39518e1` 加本轮样式：原主题两个整文件、[流式 Markdown](../../../packages/ui/test/isolated/desktop-streaming-markdown.test.tsx)与[会话滚动](../../../packages/ui/test/isolated/desktop-conversation-scroll.test.tsx)共23项／1651断言通过，生产CSS编译、定向Biome与文档检查通过。以[原隔离 bridge](../test/session-switch-bridge.fixture.ts)驱动实际Native组件与编译样式，逐步核对深浅主题的标题、列表、引用、代码、表格、警告块、中文输入、新对话及会话往返；B→A保留360px手动阅读位置与原草稿，可见消息仍为原用户／助手各一条。深色前后对照的左侧目录、选中行、右侧标签栏与地址输入五处取样，其配色、字体、字号和尺寸相同。1280px浏览器内把主面板调窄到439px，代码和工具栏正常适配，没有外层横向溢出；未把此项称为窄整窗验证。代码从14px进一步调为13px后重编生产CSS并补核，围栏与行内代码均为13px，正文13px／30px／20px保持。本轮未复验完整安装版Electron、系统材质或macOS／Linux实际字体。本机原始证据已缺失。

原四项[主题 Hook 测试](../test/isolated/native-theme-dom.test.tsx)只迁 owner／Hook／bridge 名称，保原恢复、系统变化、固定主题、存储拒绝和 DOM 断言；[Main 端口](../test/native-theme-ipc.test.ts)核闭合值、准确 frame、连接失败及零 caller 启动。原[源码外 macOS 整窗口](../test/isolated/native-bundle.test.ts)通过外观设置切换三档，核真实 Main／页面底色、Electron 外观引擎更新和冷启动偏好，保全部原业务与收尾。Playwright 默认浅色模拟须取消后才观察真实 Native 引擎；测试仅驱动该引擎，不修改用户系统外观。高速人工拉伸与完整产品视觉资格不由底色状态断言代证。准确输入、原失败与实际通过见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原主题与窗口背景联动)。

2026-10-20 Windows x64／Bun1.4.3，`5dba8a6b` 加本次配色改动：上述两个主题整文件8项／60断言、Desktop typecheck、定向Biome与文档检查通过。Chrome155以隔离的原 Native 会话夹具和实际 Vite／Tailwind 编译样式，核深浅主题×实色／Mica／Vibrancy样式分支×1280／500px共12种组合，主体、标题与输入框色值正确、主体前景对比度保持，宽窗菜单与设置的有效底色正确、透明分支的导航和根承载层保持透明，无页面异常或横向溢出。原 macOS 整窗口夹具的色值断言已同步；本轮浏览器检查不代替实际系统材质合成或完整安装版窗口资格。

## 原消息复制与标题栏缩放

冷开已结束的会话时，[Native](../src/native.tsx)仅对最新一条待核实的普通最终回复请求首屏等待。正文不超过 64 KiB 且原读取准入已具备时，[SessionPage](../../../packages/ui/src/desktop/SessionPage.tsx)沿现有加载指示最多等待 250 ms，原正文读取器保持挂载并按同一身份读取。正文就绪即展示历史及输入区，超时先展示已有历史。缓存回切和已展示页面保持当前阅读。

Native [renderer 入口](../src/native-main.tsx)明确开启 `NativeDesktop` 的 `nativeWindow` 布局，由[窗口容器](../src/native-window-frame.tsx)承载启动与业务页面，启动页显隐按[启动显示规则](#原启动页与初始化重试)。普通 DOM 嵌入默认不套窗口布局。Windows 的沉浸式顶栏高 40px 并承载会话标题与操作。Linux 的独立顶栏高 32px。会话工作区从各自窗口顶栏下缘开始。macOS 将原生窗口按钮与48px业务 header 整合，内容区从 y=0 开始，不再额外保留32px空行。[Main](../electron/main.ts)在 Windows／Linux 设置 `titleBarStyle: hidden` 和透明 `titleBarOverlay`，不另显示系统应用图标与标题；macOS 保 `hiddenInset`，traffic-light位置为 `{x:13,y:17}`，与业务 header 垂直居中。`nativeTheme` 更新同步按钮符号颜色，窗口背景继续沿原主题端口。选择 [Electron 原生叠层](https://www.electronjs.org/docs/latest/tutorial/custom-title-bar)是为了保留宿主的窗口操作，不新建最小化／关闭 IPC 或另一套按钮状态。

[Main](../electron/main.ts)创建主窗口时设置 `minWidth: 800`（Electron逻辑像素），初始尺寸保持1100×780；系统调宽受此下限约束。当前没有保存／恢复窗口尺寸的独立路径。共享页面仍适应缩放后的CSS宽度，左侧栏仅由按钮收展；标题栏和侧栏导航项的内边距不随窗口宽度切换。

[Native CSS](../src/native-tailwind.css)通过明确的 `data-native-window`和平台属性限定窗口展示；共享 Web 页面不因此变为可拖拽。Windows／Linux 只由独立顶栏声明 drag，内容区使用剩余高度，设置由独立的原生浮窗承载，所有宽度的侧栏都留在该内容区内，仅由按钮收展。macOS 的顶栏元素改为左上角80×48px的绝对定位区域，不占流式高度；侧栏顶部隐藏重复品牌文字，侧栏收起时通过已有 `sidebar-visible` 状态将安全间距转移到主 header。设置侧栏顶部统一保留48px窗口操作空间，导航另留与主侧栏一致的8px顶部间距，保持键盘焦点轮廓完整；“返回应用”置于同一分类导航首项，在其下方按正常列表排列，不再单独增加横向避让。返回按钮使用共享ghost按钮，带14px返回箭头，32px高、10px图文间距，与主侧栏“新对话”规范一致；设置分类沿用共享 [SettingsNavigationIcon](../../../packages/ui/src/desktop/SettingsNavigationIcon.tsx) 的 Hugeicons 图标，统一14px、10px间距和左右10px内边距，宽窄窗口均与返回行的图标及文字列对齐，分类使用共享导航行高；关闭设置仍恢复原会话、草稿与焦点生命周期。macOS 的侧栏、会话、右栏与设置 header 空白声明 drag，内部按钮、链接和表单控件声明 no-drag。顶栏区域在 modal 遮罩之上保留窗口操作。此变更不增加 Service 能力，不改变关闭隐藏与原退出收尾。

macOS 的新对话准备页复用资料空间和插件页的 48px 原生拖动区。主内容沿用原布局，窗口导航按钮由既有点击区域保留交互。[顶栏回归](../test/session-shell-browser-runner.fixture.ts)用 `--window-header` 核对新对话进入后、侧栏收起时的拖动区域和搜索按钮。

2026-12-07，macOS arm64／Electron 44.3.0，`d4cd2109d` 加工作树。隔离根窗口对照显示，侧栏展开和收起时，新对话页均从没有拖动区变为 48px 拖动区。欢迎标题和输入区的实测位置、尺寸一致。渲染器输入可收起侧栏、打开搜索并返回原会话。系统鼠标事件未送达测试窗口，实际窗口位移未取得。

2026-10-31 修复 macOS 会话 header 无法拖窗：[共享样式](../../../packages/ui/src/desktop/style.css)的全高 `.conversation-viewport` 在历史启用标题栏叠层后延伸到 header 背后，原整块 `no-drag` 区域在 Electron 中扣除了 header 的原生拖动区域。该视口恢复默认客户端区域；header 与其按钮、侧栏按钮占位仍由上述 Native CSS 分别声明 drag／no-drag。问题在没有 Native 网页时也能复现，首次回复出现与右侧网页打开常在同一轮发生；修复不改变网页容器、控制租约或缩放策略。

当前耐久 dirty 工作树／Electron44.3.0／Bun1.4.2，沿原 `ordinary-dev` 隔离 HOME/Profile，以生产 `SessionPage`、编译 CSS、preload 和真实沙箱 `WebContentsView` 验证。原样式的无历史 header 实际 OS 拖动位移为64×24px；历史顶部、底部及 HTTPS 网页显示后均为0×0px，同窗口仅撤掉视口 no-drag 后恢复64×24px。随后冻结修复源码和制品，无运行时样式覆盖的 Main73937 在六组场景均移动64×24px；Main74904 又记录网页完整显示后的真实拖动，按钮点击一次且窗口不移动，拖动前后保持同一 `https://example.com/` 文档和 `timeOrigin`。最终修复制品的录像完整解码1595帧，人工核184张包含变化邻帧与时间采样的图像至30.008333秒，所核拖动过程未见已显示的网页黑空或旧画面闪回。八项源码／制品 hash 前后相同，相关 Main 正常退出0，本次模型调用为0，原账本仍为295＋209＝504。本机原始证据已缺失。

聊天正文鼠标选字的辅助断言没有通过，以上两个修复制品的 `RESULT.json` 保留 `actual_native_assertion_failed`，不能当作全项成功。无网络对照 `header-drag-selection-probe-20261031` 核实原 no-drag 与修复样式均为空选区，独立段落可选字；可信 pointermove 的 buttons 为1，但正文 anchor／focus 一起折叠，具体原因未确认，不据此改写生产选字逻辑。用户同日本地实际反馈正文选择正常；这条使用反馈与原隔离夹具失败分别保留，不依据夹具追加选字修复。早期夹具启动／导航超时与准确身份下的强制退出记录同样保留。侧栏／叠层与 Native 窗口操作两个完整文件共11项／361断言及定向 Biome 通过，生产 CSS 编译保留原嵌套 keyframes 优化警告。本次资格仅覆盖上述 macOS 隔离生产组件窗口，不补普通整客户端、安装版或其他平台资格；原浏览器业务验收与用户明确保留的连续缩放缺口沿原负责记录。

[正式 Native 页面](../src/native.tsx)接回原 kite-desktop 的 `copyText`／`handleHeaderMouseDown` 行为，仍由原 SessionPage／Conversation 决定可复制正文及 header 交互。[preload](../electron/preload.ts)固定提供 `NativeWindowBridge` 的文本与设计稿图片复制、窗口缩放及只读材质查询，沿三个固定 IPC 到 [Main](../electron/native-ipc.ts)；当前窗口、准确主 frame、renderer URL 与闭合 payload 验证先于宿主动作。文本按原宿主上限接受至 1 MiB UTF-8 字节，超限明确失败，不截断或替换正文；缩放不接受 payload，按实际 isMaximized 切换 maximize／unmaximize；材质查询同样无 payload，只返回 `mica/acrylic/vibrancy/none`。窗口端口不打开 Service caller，不提交任务或写私有存储。

[设计稿复制](conversation.md#交互设计稿)复用剪贴板通道，独立校验像素宽高和紧密排列的 BGRA 字节。每边最多 8192 像素，总量最多 8,388,608 像素。该分支不接收文件路径、HTML 或截屏坐标。Main 将位图转为 PNG 后写入系统剪贴板，等待写入完成再确认。失败时不清空剪贴板，也不改写为纯文本。[窗口端口回归](../test/native-window-ipc.test.ts)核对来源窗口、主帧、数据边界和异步失败。

Native 正文中的 Code Block 单独复制沿用上述原宿主 port 和 1MiB 上限，仍须取得原 Conversation 的准确 `copyText` 资格；预览、流式和未知最终身份不出现代码复制入口。共享 context 覆盖 `NativeModelOutputMessage` 的自定义正文子树，完整 reader 关闭即撤销；缓存校准只暂停操作，保留原代码 PRE、横向阅读位置和已完成反馈。子详情同样以当前 reader 的 `onContent` 和准确阅读身份提供可复制全文，而不是把已取得的 snapshot 长期当作复制资格；关闭全文同步撤销整消息与代码复制，重新读取后才恢复，换 Store／Session／Execution、generation 或快照不能沿用旧资格。临时暂停时保留正文、阅读位置和已有复制反馈，仍由当前读取资格禁用操作；reader 的明确关闭通知单独撤销复制，包括暂停期间关闭，不把普通暂停误当成用户关闭。[子详情复制回归](../test/isolated/native-child-copy-dom.test.tsx)核完整正文关闭后的截断代码预览、重新读取及身份失效。[正文缓存 DOM 回归](../test/isolated/native-model-output-cache-dom.test.tsx)核完整 reader 的代码复制、停用与关闭，[浏览器缓存夹具](../test/conversation-cache-browser-runner.fixture.ts)核实际生产样式及 A→B→A 的节点、滚动与宿主复制。

原 header 只接左键单击／双击，控件与链接不触发窗口操作。单击不缩放，双击切换。缩放失败在当前页面显示窗口 Toast，草稿保留。切换到设置后，原页面迟到的缩放失败不进入设置浮窗。原完整正文门禁保持：预览、不完整回复和未知最终身份不启用 Agent 复制，完整 reader 当前已显示并核实的原文才可复制，关闭撤销资格；复制成功与失败提示仍归原 Conversation。

2026-10-14 独立顶栏初次验证（Mica 圆角内缩前）：Windows x64／Electron 44.3.0／Bun 1.4.2 的隔离实际窗口使用当时 Main／preload、普通模式 renderer 构建与真实配套 Service，顶栏与原生叠层均为 y=0、高32px，导航及侧栏 y=32px、高52px，导航恢复24px右侧间距。782px内容 viewport 下业务区与设置页均为750px、高度准确到窗口底部；500×720窄窗口的侧栏浮层从 y=32px 开始、高688px。实际主题菜单亮／暗、设置返回、侧栏展开／关闭、最大化／还原、零页面异常与 Main 正常退出0通过。原窗口 IPC／DOM 两个完整文件5项／53断言、Desktop typecheck与定向Biome通过；构建保原 CSS keyframes 优化与大chunk提示。此范围没有物理鼠标拖拽、Linux／macOS新窗口或正式安装制品资格，原平台门禁保持；当前 Mica 面板几何按下文验证。

[Main 端口测试](../test/native-window-ipc.test.ts)核原 Unicode／换行、UTF-8 边界、准确 frame、宿主失败、连接失败及零 caller；[实际 Native DOM](../test/isolated/native-window-actions-dom.test.tsx)核原 header 过滤、双栏回调和失败时草稿，原[轮次 DOM](../test/isolated/native-transcript-dom.test.tsx)保全文复制门禁。原[源码外 macOS 整窗口](../test/isolated/native-bundle.test.ts)首次／冷启动以实际 Main 剪贴板读取核准确完整正文，浏览器 fallback 明确失败；测试的[剪贴板保护进程](../test/native-clipboard-guard.fixture.jxa)仅在内存保留原各格式字节，stdin 关闭时恢复，不导出用户内容。header 的 DOM 事件验证真实 BrowserWindow 缩放，不代证物理鼠标双击或窗口拖拽；完整 PC 资格仍另核。准确输入、执行结果与未验范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原消息复制与标题栏缩放)。

## macOS 原生右键菜单

[Main](../electron/main.ts) 仅在 macOS 注册[原生右键菜单](../electron/macos-context-menu.ts)。[preload](../electron/preload.ts) 向主页面提供 `showSidebarContextMenu`。[侧栏](../../../packages/ui/src/desktop/Sidebar.tsx)继续拥有业务动作。[菜单桥](../src/native-menu-bridge.ts)只传显示数据和坐标。Main 将侧栏传入的预设标识映射到与「更多」同源的图标，文本编辑操作由 Main 选择图标。16 点的菜单图标同时提供 1× 和 2× 图像，按标识复用。AppKit 按模板图像处理高亮、禁用和深浅外观。Main 核对发起窗口、主帧和页面地址，按缩放换算窗口内坐标，使用 Electron `Menu.popup` 打开 AppKit 菜单。主进程检查「分区」子菜单的标题和连续条目范围，只将添加与分区操作组合成一层子菜单，点击回调保留原平铺序号。移动目标的显示标签为本地化前缀和引号预留长度，分区名称中的 `&` 按原文展示。选择后返回原菜单中的序号，取消返回空值。同一窗口里连续右键时，下一份菜单等待上一份菜单的关闭回调，避免 AppKit 尚未结束跟踪时丢失下一次操作。

普通文本菜单从 `context-menu` 事件读取编辑能力，在发起事件的可见内容所属窗口使用系统编辑角色。Main 跳过 `kite-preview:` 和 `kite-office-preview:` 的附件预览内容。[Word／PPT](../electron/office-preview-interaction.ts) 缩略图和 [Excel](../electron/xlsx-preview.tsx) 工作表标签在预览内显示「请求修改」菜单，打开时暂时隐藏正文或单元格的选区按钮，取消后恢复。[PDF](../electron/pdf-preview.ts) 在页面内显示请求按钮，右键正文保留选区，右键缩略图在目标页加载后显示按钮。请求输入与提交仍使用独立视图。

[双窗口回归](../test/isolated/native-electron.test.ts)在隔离 Electron 进程中加载 [AppKit 测试辅助模块](../test/macos-context-menu.m)，核对原生菜单的图标、勾选、禁用、执行和取消。[预览沙箱回归](../test/isolated/office-preview-security.test.ts)在 macOS 实际右键点按[四类文档](../test/macos-office-menus.fixture.ts)，核对预览内仅显示一个请求入口、取消与重开、请求目标和系统菜单未弹出。辅助模块只由测试构建和加载。参数与编辑角色另见[菜单端口测试](../test/native-window-menu.test.ts)。

## Windows 顶栏菜单

Windows 设置页的 `.desktop-settings-header` 不再预留额外高度，`.settings-sidebar` 内部顶部仅保留8px间距，最外层另统一保留6px留白；原独立32px菜单／窗口标题栏已经负责窗口安全区。规则仅作用于 Windows Native，macOS 的48px窗口按钮避让、设置主内容和右侧编辑栏保持原布局。

2026-11-01，Windows x64／Electron44.3.0：实际开发窗口前后核左栏返回行上移42px，右侧外框和菜单栏保持；独立Profile、生产renderer（诊断关闭）与原配套Service另核常规／MCP切换、顶部返回按钮及原页面恢复，窗口正常退出0，5个所属进程全部结束，零模型请求。原窗口动作DOM整文件1项21断言、CSS Biome及文档检查通过；仅改CSS，不扩展安装版或其他平台资格。本机原始证据已缺失。

[窗口容器](../src/native-window-frame.tsx)在 Windows 主界面顶栏左侧显示单个「应用菜单」图标按钮。按钮沿用导航按钮的尺寸、主题颜色、圆角和 `no-drag`，弹出期间显示展开状态。F10 聚焦按钮，Enter、空格和下方向键打开菜单，Alt+F／E／V／H 直达原分类。指针打开保留编辑焦点，按键从按钮打开前恢复此前的焦点，供原生编辑命令处理当前选区。窗口布局由 `NativeDesktop` 明确启用，启动准备和失败页按[启动显示规则](#原启动页与初始化重试)隐藏顶栏，进入应用后顶栏菜单保留在设置浮窗背后。

[菜单 owner](../electron/native-window-menu.ts)定义中文原生项，[Main](../electron/main.ts)安装隐藏的窗口菜单以保留原生快捷键，再用相同模板通过 [Electron Menu.popup](https://www.electronjs.org/docs/latest/api/menu#menupopupoptions)打开完整菜单或指定分类。完整菜单原生呈现「文件」「编辑」「视图」「帮助」四个子菜单。编辑、缩放、全屏、隐藏与退出使用 Electron roles，退出仍经过原 `before-quit` 与 `settleDesktopQuit`。文件前三项沿固定事件返回原 renderer controller 的 `prepareConversation`、`addWorkspace` 与设置状态。Ctrl+N／O／, 在 Main 的 `before-input-event` 中按同一固定动作分发，拒绝组词、重复和额外修饰键，并阻止重复进入原生 accelerator。F10／Alt 导航留给 renderer。准备中、原 mutation 进行中或退出中不进入页面操作，迟到事件同样核当前状态。进入新对话保留原草稿，添加空间保持原准确选择及登记路径。

Windows 打开[设置窗口](window-and-navigation.md#设置浮窗)后，主窗口应用菜单仍可新建对话、添加空间或重新聚焦设置。设置不会因外部鼠标或失焦自动关闭；下拉菜单的 Escape 先退出菜单，再退出表单或设置。

2026-11-01，Windows x64／Bun1.4.3，`be57a4a1d`加当前工作树：在现有development Electron44.3.0窗口复现双击“默认编辑器”退回主页面；修复后逐步核对常规下拉框双击、提供商未提交表单的输入框选词与预设下拉框双击、第一次Escape关闭编辑栏／第二次关闭设置，配置未提交并恢复原会话。原[窗口操作回归](../test/isolated/native-window-actions-dom.test.tsx)在修复前以焦点守卫聚焦复现设置卸载，修复后核外部焦点／第二次pointerdown不关闭、原事件取消、菜单仍可调用及Select／设置两级Escape；整文件1项／34断言通过。连同原[页面壳](../test/isolated/native-new-conversation-dom.test.tsx)共82项／1776断言、Desktop类型检查和定向Biome通过。范围为当前开发窗口及上述DOM事件，不代替完整安装发行或其他平台验证。

[封闭菜单 bridge](../src/native-menu-bridge.ts)接受应用菜单和四个分类 ID、整数位置与当前可操作状态，回传三个固定页面动作。[preload](../electron/preload.ts)过滤未知事件并在卸载时移除监听。Main 核当前窗口、准确主 frame、renderer URL、Windows 平台、闭合 payload 和窗口边界，按实际页面缩放换算下拉位置。宿主错误返回通用失败，顶栏允许再次打开。设置和目录仍由已有业务端口核权限。

[菜单端口测试](../test/native-window-menu.test.ts)覆盖应用菜单和分类请求、页面缩放、禁用项、文件快捷键的修饰／组词／重复边界、外来窗口／frame／文档、开发 HTTP 边界、闭合参数和宿主错误。[窗口 DOM](../test/isolated/native-window-actions-dom.test.tsx)核单按钮、展开状态、重复打开、失败重试、快捷键、编辑焦点、现有页面动作、设置返回、添加空间原请求、草稿保留及零任务提交。

2026-11-28，Windows x64／Electron 44.3.0／Bun 1.4.4，`eea8bd270` 加本次变更。在独立 Profile、真实配套 Service 和关闭诊断的 Native 构建中，逐步核对鼠标打开四个分类、方向键进入子菜单、Esc 返回上层、外部点击关闭、再次点击菜单按钮只关闭一次、F10 后用下方向键重开，以及 Alt+H 直达帮助。展开期间按钮提示隐藏，顶栏和正文位置稳定。通过「编辑 → 全选」核对原输入焦点、完整选区和草稿。发布 UIAutomation 脚本在同一窗口通过 F10／下方向键打开菜单，再打开「文件」并选择「退出」，Main 正常结束。定向窗口测试 15 项通过。单独的启动草稿断言在基线与本次变更均复现失败。本次实机范围为独立构建的窗口及退出操作。

2026-10-14 Windows x64／Bun 1.4.2／Electron 44.3.0，`5f41fc3d` 加本次菜单 diff：使用当前 Main／preload、普通 renderer 构建与独立 Profile／真实配套 Service，实际窗口核四个入口、原生下拉、保留原输入焦点与全选、文件菜单进入设置／新对话、设置页继续打开菜单、草稿保留、Electron 输入端口的 Ctrl+, 与 F11 全屏／返回、F10／左右／下键与 Alt+H、实际放大／恢复、用户菜单暗／亮主题、32px初始内容起点及500px窄窗口。零页面异常、Main 正常退出0；文件快捷键验证使用 Electron 输入端口，原生项选择使用实际 MenuItem，不代证物理键盘／系统菜单鼠标点选。菜单端口、原窗口 IPC、窗口动作 DOM 与启动 DOM 四个完整文件13项／181断言通过；Desktop typecheck、定向 Biome、文档结构／影响核对和统一边界检查通过，Biome 保留原未改动 fragment 提示，构建保原 CSS keyframes 与大 chunk 提示。未运行完整默认测试、正式安装制品或其他平台新窗口；这项菜单改动不提升这些资格。

## Windows 原生 Mica

用户消息气泡由[内容主题](../src/native-content-theme.css)设置为上下8px、左右16px内边距。2026-11-07后续留白调整（Windows／Bun1.4.4，`5d39518e1`加本轮CSS）的生产CSS编译和定向Biome通过；原隔离实际Native组件的计算值为8px／16px／8px／16px，单行总高46px，宽度与原左右16px时相同。逐步观察B→A，原草稿和用户／助手消息各保留一份，页面无异常；本次只改内边距，复用未变的组件JS、主题和布局验证，不扩展完整安装版资格。本机原始证据已缺失。

2026-11-07，Windows／Bun1.4.4，`5d39518e1`加本轮样式：分隔线与用户消息内边距调整的生产CSS编译、两文件Biome、文档结构及影响检查通过。沿原隔离bridge与实际Native组件逐步观察1280px深浅主题、两侧鼠标拖动和键盘调宽、设置打开／返回，以及900px下定时任务编辑右栏打开／取消：内部分隔线为4%单线，右栏宿主不重复描边，草稿和原用户／助手消息各一份；用户气泡计算上下内边距由12px变10px，单行总高由54px变50px，左右16px与底色保持。本轮仅变更Native CSS，复用未变的组件JS与既有行为测试；未重验完整安装版或原生材质最终合成。900px且左栏扩至420px时，浏览器标签栏宽度折叠为0，调整前后CSS同样复现，此次未改变该布局行为。本机原始证据已缺失。

Windows 会话工作区的 [Native CSS](../src/native-tailwind.css) 沿 `.client-panels` 裁切分栏动画，工作区在窗口边缘使用直角并取消外留白、外沿描边和阴影。内部 `.client-content-frame` 与右栏铺满各自分配区域。会话摘要、变更面板和工作区的静止分隔线复用内容区主题边框色，标题栏与内容区共用深色边框值。变更面板的文件树和提交历史沿用差异主视图底色。覆盖式右栏的`#details`宿主不再重复描边，分隔线由`.right-sidebar`持有，原生浏览器继续读取该边框的宽度与RGBA颜色。Windows 标题栏的左侧分隔线与正文分隔线使用同样的悬停、拖拽和聚焦线宽，并按窗口缩放绘制。调宽把手保留原命中和键盘行为。macOS继续保持直角、零外留白和无外沿描边。

Windows 导航的 [Native CSS](../src/native-tailwind.css) 将宽侧栏和窄窗口侧栏的外层左右 padding 归零，列表内边距设为6px、header设为10px。设置导航项沿用共享布局。此布局也适用于 Windows 实色回退，不改变调宽与收展逻辑。

[Main](../electron/main.ts)通过[外观选择](../electron/native-window-appearance.ts)按实际 Windows build 选材质。build 22621 起使用 Electron `backgroundMaterial: mica`，支持范围见 [Electron](https://www.electronjs.org/docs/latest/api/base-window#winsetbackgroundmaterialmaterial-windows)及 [DWM](https://learn.microsoft.com/en-us/windows/win32/api/dwmapi/ne-dwmapi-dwm_systembackdrop_type)。build 17763 至 22620 使用同一桌面制品已校验的 [Windows Node-API 后端](../native/windows-access/README.md)，在自己的根 HWND 上尝试系统 Acrylic。后端查系统透明开关、高对比度、节电和远程会话，仅在 DWM 接受模糊与客户区玻璃时开放透明背景。主题、系统设置、合成变化与窗口重显时由 Main 重查，失败时 Root 与原生窗口使用主题实色。更早 Windows 和 Linux 走实色，macOS 使用 Vibrancy。具体取舍见 [Windows 窗口材质与布局记录](../../../.agents/notes/implemented/feature/2026-11-25-windows-acrylic-layout.md)。

`getWindowAppearance()`沿前述窗口守卫只读 Main 选择，不从构建机、NODE_ENV或浏览器 User Agent猜支持情况。renderer在挂载前读取闭合 `mica/acrylic/vibrancy/none`，读取失败或旧bridge缺此端口时按 `none`；这项外观读取不依赖 Service成功连接。报告原生材质的 Native 窗口共用透明 root／body／Frame／shell 作为材质承载层。Windows 工作区以导航面板右缘作为 CSS 锚点，在窗口背景层连续绘制左侧导航材质和右侧 [Native 内容主题](../src/native-content-theme.css) 底色。两层分别延伸至各自上方的工具栏区域，侧栏开合或调宽时交界跟随实际边缘。顶栏和左栏直接露出对应背景，左侧导航的子级保持透明。会话标题、正文和右侧栏保持实色。输入框与用户消息使用不同的中性底色，卡片沿所属主题。共享 Web 使用自身的窗口布局。

设置通过[独立浮窗](window-and-navigation.md#设置浮窗)合成，主页面保持挂载以保留草稿、阅读位置和面板状态。

Windows 10、Windows 11 与实色回退采用相同的满宽工作区。包含标题与会话操作的 40px 顶栏下方，`.native-window-content` 与 `.client-panels` 铺到窗口两侧和底部。左侧导航和右侧工具沿分隔线开合和调宽。左栏静止时由共享调整手柄绘制一条淡色细线，Windows 顶栏在手柄高亮期间沿实际侧栏右缘延续同一条线。右栏自身提供静止时的边线，共享调整手柄处理悬停高亮。启动页保留原留白，[设置浮窗](window-and-navigation.md#设置浮窗)沿独立视图尺寸渲染。外框与材质的取舍见 [Windows 工作区布局](../../../.agents/notes/implemented/feature/2026-11-28-windows-flush-workspace.md)。

生产样式浏览器回归在 800px 和 1280px 窗宽、深浅主题和宽窗右栏开合状态下，对照 Mica、Acrylic 与实色分支的顶栏、外框、导航、会话和右栏几何。三种分支的尺寸相同。导航背景、会话背景都延伸到各自上方的顶栏区域，工作区外沿无描边。Mica 和 Acrylic 分支在导航背景层启用模糊。[侧栏浏览器回归](../test/isolated/sidebar-actions-browser.test.ts)

2026-11-28，Windows x64／Electron 44.3.0，在独立 Mica 窗口逐步核对 1100px 深色和 800px 浅色界面。实际窗口截图取样确认两块背景在顶栏上下分别同色，应用操作和系统按钮之间仅有 1px 竖线。左栏开合期间，背景交界与面板边缘逐帧对齐，调宽后仍贴合。点击环境信息、标签页及双击标题继续生效，页面缩放 80%／100%／125% 时分隔线仍处于系统按钮留位之前。浏览器夹具覆盖 Mica、Acrylic 与实色的样式对照及导航动画。

2026-11-28，Windows x64／Electron 44.3.0，`eea8bd270` 加本次样式。在关闭诊断的独立 Mica 窗口和配套 Service 中，1100px 深色与 800px 浅色窗口的工作区均从 y=40px 铺到窗口边缘。顶栏与主内容底色对应为 `#181818` 和 `#fafafa`。观察左栏关合、重新展开和鼠标调宽时，工作区四边稳定，草稿与原阅读位置保持。右栏本地 Markdown 预览在窄窗收起，恢复宽窗后显示原文件。三种材质的布局对照和预览几何回归随原测试通过，Acrylic 与实色的对照范围为生产样式浏览器夹具。

2026-11-25，Windows x64 build 26300／Electron 44.3.0 的隔离 Root 在 `63de7c773` 加本次变更上运行旧版 Acrylic 路径，核对 DWM 接受自有窗口句柄、拒绝无效句柄，窗体调宽、最大化还原和隐藏重显仍可用。实色回退时 Root 样本与实色内容一致。屏幕取样未可靠验证后方窗口颜色透出，Windows 10 原生合成和安装版仍待实机验证。Chromium 额外核对两个窗口宽度、深浅主题和减少透明共 40 组样式，Windows 三种材质的工作区尺寸与描边一致。当前工作树 `d758976dc` 加本次变更的 [Root](../test/isolated/native-root-window.test.ts)和[窗口 IPC](../test/native-window-ipc.test.ts)共 19 项通过，覆盖版本分支、系统重查、窗口重显和实色恢复。后续修复覆盖同名的两个基线失败。[Windows 启动负例](../test/isolated/windows-node-access.test.ts)补全 Electron 协议桩并核对缺交接时预览 scheme 注册、路径读取、原生模块加载、factory 和子进程启动均为零。[窗口操作 DOM](../test/isolated/native-window-actions-dom.test.tsx)提供真实形状的草稿读写回执，核对缩放失败 Toast、草稿保留、切换设置后的迟到失败、菜单准入及两级 Escape。Windows Node-API 与交接回归共 14 项通过，窗口、菜单、IPC 与设置宿主回归共 15 项通过。

Windows `.sidebar-header` 的左／右内边距分别为16／10px，使 Kite 标题与主要导航、空间图标的左边缘对齐。桌面共用收展按钮的展开位置消费同一 `--sidebar-header-end-padding`，收起位置消费标题起始内边距；Windows 与 Vibrancy 沿用内容顶部定位，macOS 收起位置避让原窗口按钮区。按钮位于共享面板边界的零宽轨道，不受导航200px最小内容宽度的裁切，窗口拖动排除仍由 `no-drag` 保持。macOS 收起后按钮覆盖会话 header 内的 `.session-sidebar-toggle` 占位，该占位同样声明 `no-drag`，使原生拖拽区域明确扣除按钮所在位置；只给外部按钮声明 `no-drag` 仍可能被 header 的拖拽区域截获。

玻璃导航的 `.sidebar-header` 不再单独添加顶部材质间距，`--native-panel-inset` 统一为 0。Windows 标题行取消共享48px最小高度，由品牌内容和顶部10px内边距撑开，主导航顶部外边距沿共享8px；品牌、侧栏按钮、会话标题与操作按钮共用垂直中心。收展按钮两种状态均沿原 `--sidebar-toggle-top` 在最外层Group内定位，不再重复计入材质留白。macOS／Linux 沿共享48px标题高度居中。2026-10-23 的隔离浏览器加载当前生产 CSS 与标题结构，深浅主题、Mica／实色、1200／600px八组测得四处中心相同，侧栏收起与恢复时按钮中心不变；标题行随28／40px内容行高增为42／54px，主导航间距保持8px。该证据只覆盖浏览器布局，不代替完整 Electron 窗口交互或原生材质合成验收；2026-10-19 旧52px标题行的历史几何结果不作为当前自适应标题行的验收依据。

2026-10-25，macOS／Electron44.3.0：隔离 `hiddenInset` 窗口以系统鼠标事件复现收起后按钮不接收 pointerdown／click，而DOM点击仍能展开；占位排除拖拽后，系统点击可反复收展，邻近标题空白仍能原生拖窗。当前48px header与32px按钮保持。浏览器窗口回归同时核深浅主题下占位完整覆盖按钮、header仍为drag、占位为no-drag；CDP点击仅验证DOM交互，系统鼠标证据单独核实，未重验正式安装包。

Native 的会话标题栏左内边距仅在共享Group的 `data-animate-width=true` 时跟随180ms过渡，与[共享标题占位](../../../packages/ui/src/desktop/SessionPage.tsx)及macOS窗口按钮安全间距同步；内部面板在工作区边界内调整，手动调宽沿原事件关闭动画，减少动画偏好统一直接切换。2026-10-19 Windows x64／Electron44.3.0 的隔离实际组件与编译样式逐帧对照：原Windows Mica侧栏收起的标题反向跳动为50px，实色为44px，macOS样式标记为108px；修复后1086px可用宽度的反向偏移小于0.1px、垂直位移为0。786px紧凑布局另核深浅主题、有／无右侧按钮、实色及macOS样式，减少动画偏好另核五组，反向及垂直位移均为0。页面／侧栏／定时任务／Native新对话／后台五个整文件60项、1041断言和UI／Desktop类型检查通过；平台标记只验证样式，不代证其他平台原生窗口或安装资格。

Windows 分隔条在实时 `aria-valuenow=0` 时立即归零、关闭过渡的规则，只用于 Group 未进行程序动画的直接调宽。按钮收展仍沿共享分隔条过渡，避免快速反向切换时提前撤掉1px占位；原指针／键盘调宽事件先结束程序动画，因此按住拖到0会立即释放分隔条占位，同次按住反向展开继续可用。

同日基于 `f734245a` 加当前未提交源码，当时的临时验证入口（`wide-verified`） 构建运行，再以 `compact-verified --width=800 --skip-build`、`reduced-verified --reduce --skip-build` 复用同一构建。隔离 Electron44.3.0 实窗加载实际 SessionPage、Conversation、Composer、NativeWindowFrame 与编译样式，独立用户目录、沙箱保持开启。1086／786px可用宽度及减少动画模式共36组，每组24次快速切换，共864次切换请求，另含同帧重复点击和最终状态校准；5795份位置采样包含逐帧跟踪与点击前后核对。修前 Mica 的面板与标题过渡相差约1px；修后标题、正文和输入框的非预期反向／垂直位移、点击瞬间突跳及滚动漂移均为0，节点、草稿、保存宽度与最终按钮／ARIA／inert 状态保持。键盘 Home 收起及 Chromium 输入事件保持按下拖到0后反向展开，18组均通过。420px上限经面板库按可用宽度换算，最终恢复宽度与初始值最多差0.532px，保存值仍为420；该边界核连续性、方向和最终状态，不假定归一化动画进度完全一致。上述五个完整测试文件本轮重跑60项／1041断言通过，定向CSS检查通过；这是本机组件布局与输入证据，未复验真实Service、完整安装包或其他平台原生材质。本机原始证据已缺失。

2026-10-14 设置组件层验证（统一圆角前）：Windows 11 x64 build26300／Electron 44.3.0／Bun 1.4.2，实际当时Main／preload、普通renderer与配套Service隔离窗口核Mica标记。原Main窗口资格已由 `DwmGetWindowAttribute`确认 `DWMSBT_MAINWINDOW=2`；该次未改宿主材质选择。亮／暗设置中，主panel树opacity0但仍保持750px布局高度；向该树注入仅供验证的洋红底色后，返回区、分类栏及其与原主内容重叠区域的实际PNG alpha均为0，右侧设置内容为原主题RGB／alpha255，圆角和顶栏仍透明，无旧页面或黑色遮罩。主textarea和panel对象、未发送草稿及非零scrollTop（120px）在返回与Escape后保持；覆盖期间旧输入不能取得焦点。500×720窗口设置侧栏180px，原侧栏模态暂停，连续Tab均在设置内，返回后恢复侧栏并保草稿。零页面异常、Main退出0通过。[新会话DOM](../test/isolated/native-new-conversation-dom.test.tsx)另核原输入实例、未发送草稿、返回／Escape、零重复attach／select／messages／draft.read和零发送；它与启动、草稿、读取归属、模型／提供商／MCP／Skills设置和窗口动作共九个完整文件44项／526断言通过。Desktop／UI typecheck及定向Biome通过。未运行完整默认、旧Windows或新macOS／Linux窗口，透明PNG不代证桌面壁纸最终合成或正式安装视觉资格。

同环境此前圆角与分界验证（统一圆角前）：亮／暗主题下四周留白均为6px，面板y=38、高738px（viewport782）；实际PNG的圆角切口、留白和未聚焦的调宽分隔均为alpha0，面板内部为255。实际Playwright键盘与鼠标调宽、聚焦把手的可见环、收展动画结束后的6px左留白均通过；500×720窄窗口面板为x=6、y=38、宽488、高676，无整页溢出。后续设置覆盖调整复用该次主面板与调宽证据；当前圆角值和本轮窗口验证见下文。此检查核renderer交互与绘制层，不提升未取得的安装或其他平台资格。

共享 [RightSidebar](../../../packages/ui/src/desktop/RightSidebar.tsx) 的外观由 [Native CSS](../src/native-tailwind.css) 管理。会话工具、文件变更和宿主详情在同一 `.client-content-frame` 内与阅读区等高，右栏是共同内容面中的一个区域；开合只重新分配内部宽度，接缝保留单一左边框。Windows 左栏、阅读区和右栏共享固定的窗口边界。提供商／MCP／Skills 设置编辑栏继续沿原900px断点并排或覆盖，使用原独立宿主和外侧留白，覆盖时仍与设置内容等高。两类布局复用主题变量，关闭、滚动、焦点与读取生命周期保持。

[左栏背景](../src/native-navigation-material.css)在 Main 报告 Mica、Acrylic 或 Vibrancy 时生效：Windows 会话窗口的连续导航背景与 macOS `.client-sidebar-panel`、设置 `.settings-sidebar` 各绘制一层半透明灰色。浅色为 60% 的 `#fafafa`，深色为 55% 的 `#1f1f1f`，模糊半径为 24px，饱和度为 110%。左上角 K 标在这层材质上使用半透明黑色或白色，主笔画不透明度为 85%，两块折面在浅色下为 46% 和 65%，深色下为 50% 和 31%。无材质、减少透明或强制颜色时保留实色标记。内部标题和列表保持透明，避免重复叠色。右栏的 `--page-background` 等颜色由上述共同外框提供，玻璃叠层不进入右栏。原生材质由系统合成，renderer 不读取系统强调色或壁纸。无材质分支保持原实色；减少透明时左栏使用对应的实色，强制颜色时使用Canvas并关闭模糊。Windows 的三栏沿共同工作区裁切并铺到窗口边缘。浏览器协议和 Native View 均沿现有几何来源运行。

2026-11-06，三栏整体协调阶段，Windows x64／Bun1.4.4，`5d39518e1` 加本轮差量：`bun test` 分别执行[Native面板DOM](../test/isolated/native-browser-pane-dom.test.tsx)与[布局桥](../test/native-browser-bridge.test.ts)两个整文件，67项／595断言通过，包含外层6px与内层0px的唯一计量、CSS与旧几何不一致时等待及恢复；Desktop typecheck核1278文件通过，实际Native组件与生产CSS重编通过。隔离浏览器逐步观察深浅主题切换、左栏收展、右栏新标签／变更切换、调宽到433px主区后恢复、设置编辑栏打开／取消及返回：原草稿和用户／助手各一条消息保持，无重复文字或旧页面透出，页面无异常。1280×720视口内最外层为(6,38)、1268×676，标题栏下方四周均6px，唯一外层圆角16px；内部内容框margin、圆角和阴影均为0／none，且无独立描边。主区和右栏深色均RGB31、浅色均RGB250；输入框和用户消息深色均RGB49、浅色均RGB255。左侧玻璃和右栏原字号保持。无材质分支padding为0，macOS样式标记另核0留白、直角及无外阴影／描边。本项覆盖隔离浏览器的实际组件与CSS操作，不代替完整安装版Electron、系统材质最终合成或实际Native View裁切资格；原协议定义、版本及宿主材质选择未改。本机原始证据已缺失。

2026-11-06，左栏材质阶段（右栏颜色同步前），Windows x64／Bun1.4.4，`5d39518e1` 加本轮样式：`bun test` 分别执行[侧栏交互](../../../packages/ui/test/isolated/desktop-sidebar.test.tsx)和[列表渲染](../../../packages/ui/test/isolated/desktop-sidebar-render.test.tsx)两个整文件，14项／393断言通过；本轮此前执行的[标签页](../../../packages/ui/test/isolated/desktop-session-tabs.test.tsx)与[页面](../../../packages/ui/test/desktop-page.test.tsx)共39项／457断言继续适用于未变的TypeScript。生产CSS重编后，以[实际Native组件夹具](../test/session-shell-browser.fixture.tsx)和受控渐变底图观察深浅主题、左栏收展、设置分类切换、右侧编辑栏打开／取消及返回应用，原草稿与用户／助手各一条消息保持，没有旧页面透出或重复文字。左栏各主题只有一层55%／60%灰色及24px模糊，子header与列表透明；右栏恢复原深色RGB25／浅色RGB250，原字体、字号和控件保持。1280px浏览器内共同外框与右栏的右边缘均为1274px，整体圆角16px并保持裁切；输入框和用户消息底色在深色均为RGB49、浅色均为RGB255。`none` 分支左栏仍为原RGB36且无模糊。此项为隔离浏览器的组件与CSS操作核验，不代替完整安装版Electron、系统壁纸最终合成或实际Native View裁切资格；宿主材质选择与浏览器协议未改。本机原始证据已缺失。

2026-10-18 Windows x64、Bun 1.4.3，在 `f734245a` 加本次布局改动上，定向 `bun test --parallel=1 --max-concurrency=1` 的 Native 设置／新会话与共享页面／定时任务七个文件共136项、1823断言通过。隔离模拟桥夹具编译实际 Native 与共享 SessionPage，Chrome 155.0.8059.82 无界面检查72组几何状态：明暗主题、Windows／macOS／实色回退的 CSS 标记、设置400–1600px窗口及900px断点两侧、三类会话右栏和左侧导航收展均核等高与接缝；键盘调宽、分隔条上下边界及关闭后留白恢复通过，页面零异常。CSS Biome、文档结构／影响检查通过；未运行实际 Service、macOS／Linux 原生窗口或正式安装制品，不以 CSS 标记检查替代这些资格。

会话使用既有导航／工作区 Group，设置使用既有 Grid 容器。内部接缝分别由导航分隔条与右栏左边框承担。[NativeBrowserPane](../src/native-browser-pane.tsx)读取 `.native-window-content` 的实际padding，沿原 `NativeBrowserLayout.groups` 的left／right表达外层留白；内层读取原内容frame的实际margin，当前会话工作区的外层 padding 和内层 margin 均为 0。CSS与实测几何不一致时等待下一次有效测量，不拿旧尺寸伪装新布局；协议定义及版本不变。macOS不绘制外沿描边。分栏和动画仍由[共享UI](../../../packages/ui/README.md#原桌面展示层)负责，原共同内容框的布局理由及本次装饰归属见[共同外框记录](../../../.agents/notes/implemented/bug-fix/2026-10-20-session-content-frame.md)。

2026-10-18 Windows x64／Bun 1.4.3／Chrome 155.0.8059.82，在 `f734245a` 加本次修复上，隔离夹具加载实际 SessionPage 及当前 Vite 编译样式：100%／150%缩放下三类右栏共60组开合逐帧检查，左栏的物理像素边界保持稳定，最大 CSS 量化差为1/64px；修复前同类场景曾短暂偏移约113px。真实鼠标将右栏调宽80px，左栏位移为0；键盘调宽、动画中切入调宽、快速反向开合、左栏收展恢复和减少动画设置通过。亮暗主题在标题及正文左边缘均读到描边像素，macOS CSS 标记仍为无描边。定向 `bun test --parallel=1 --max-concurrency=1` 的共享页面、定时任务和 Native 新会话三个文件46项／713断言、UI typecheck及定向Biome通过；未复验真实 Service、原生壁纸合成或其他平台实窗。

2026-10-20 Windows 11 x64 build26300／Bun1.4.3／Electron44.3.0（Chromium152.0.7977.78），`5dba8a6b` 加本次共同外框 diff：隔离测试制品从现有[浏览器 UI 夹具](../test/native-browser-ui.fixture.tsx)和[原生宿主夹具](../test/native-browser-electron.fixture.ts)编译实际 SessionPage、NativeWindowFrame、NativeBrowserPane、preload 与浏览器 controller，并开启可见原生窗口及独立用户目录。亮暗主题、1280／900px、新标签页／变更／实际 WebContentsView／长正文共32段开合逐帧检查通过；阅读区与右栏首次移动采样相同，宽度总和最大误差小于0.001px，外框右侧6px留白固定，零临时主区滚动条、零内容溢出，收起时原生网页立即隐藏。8个开合状态的PNG核四边持续可见、外侧留白不含实色栏内容；4组亮暗／减少动画配置核快速反向、Escape与焦点、拖拽／键盘收起及导航同开。另核900→800→700→650→500→700→900px恢复和显式关闭保持；16组平台／材质／主题／减少动画样式配置通过，其中macOS／Linux仅为CSS标记检查。`bun test --parallel=1 --max-concurrency=1` 的共享页面、标签页、导航、定时任务及Native文件变更、浏览器、新对话七个整文件共67项通过，移除固定面板数量断言后页面整文件13项另行复验；UI／Desktop typecheck、定向Biome、文档结构／本次作用域影响核对及统一边界检查通过。该证据不覆盖正式安装制品、真实Service或其他系统原生合成；既有嵌套 `@keyframes` 编译提示保留。

## macOS 原生玻璃

[Main](../electron/main.ts)在 macOS 窗口构造中设置 `vibrancy: sidebar` 和 `visualEffectState: active`，窗口及主题更新的底色均保留 `#00000000`。使用 [Electron 原生 Vibrancy](https://www.electronjs.org/docs/latest/api/structures/base-window-options)使材质由 macOS 合成，失焦时保留活动材质，深浅外观沿原 `nativeTheme` 端口同步；不设置 `transparent: true`，保留普通原生窗口的缩放与阴影。Main 只读报告 `vibrancy`，[preload](../electron/preload.ts)接受闭合新值，未新增让 renderer 自选窗口效果的端口。

macOS 复用上述玻璃透明层、左栏灰色叠层、设置遮盖、导航对齐和调宽样式，并将 `--native-panel-inset` 设为0。会话共同外框 `.client-content-frame`、内部 `.client-main-panel` 与设置 `.settings-content` 均使用0px外边距和直角，内容铺满可用区域；共同外框不绘制外沿描边，内部卡片和输入框仍沿原样式。侧栏 header、会话 header 与 `{x:13,y:19}` 的原生窗口按钮保持同一顶部行。启动中与失败页同样透明；会话正文、设置内容与编辑右栏继续实色。系统材质的最终合成由 macOS 管理。

同日内容铺满调整后，隔离实际窗口重核13种状态：亮暗主题的主面板与设置内容均为0px圆角、0px外边距、无阴影描边，高度铺满780px可用区；550／400px设置内容同样到达窗口右边界。玻璃透明层、侧栏收展、键盘调宽、草稿往返保持，Mica 平台 CSS 仍为10px圆角和6px外边距；页面无异常，CSS Biome及文档检查通过。本次仅改 CSS，沿用未变 TypeScript 的前轮检查结果。

## 交互状态与透明材质

会话标题的键盘焦点框绘制在整行内缘，与悬停和选中背景共用边界。聚焦会话行后按 Shift+F10 打开菜单，按 Esc 关闭后焦点回到该行。2026-11-28 的 Windows 实窗检查以深浅主题和 150% 显示缩放核对了此前的键盘与鼠标行为，当时行尾仍有更多按钮。 [共享样式](../../../packages/ui/src/desktop/style.css)

Native消费[UI共享语义色](../../../packages/ui/README.md#原桌面展示层)的深浅两套红、暖橙、绿、蓝和紫：应用确认及提供商删除按钮使用独立实色填充阶，提供商错误／成功／信息提示使用对应文字、边框与底色；浏览器标注及错误页图标沿信息蓝色。实际网页中的[可信浏览器装饰](../electron/browser-decoration.ts)使用同族中蓝固定值，2px内框及白描边光标在网页深浅底色上保持可见，不读取网页主题或引入新的执行权限。权限确认、操作准入、取消与原数据身份保持；组件配色验证与适用范围归上述UI owner。

2026-11-01，设置分类恢复持续选中高亮：Windows x64／Electron44.3.0、独立Profile及普通生产renderer实际核常规、MCP、Skills、提供商与模型四项，鼠标移开后仍只有当前项保留底色；Tab把焦点移到Skills时仍保留MCP选中，Enter后选中转到Skills，键盘焦点环保持，返回原页面正常。零模型请求，窗口正常退出0，5个所属进程全部结束。本轮仅改CSS及当前文档，未改页面状态或TypeScript；原窗口动作DOM结果沿用前轮，CSS Biome与文档检查通过，不扩展安装或其他平台资格。本机原始证据已缺失。

Native 的[普通设置样式](../src/native-tailwind.css)与[提供商／MCP／Skills 列表](../src/native-provider-settings.css)消费 [UI owner 的交互变量](../../../packages/ui/README.md#原桌面展示层)，顶栏菜单与设置内容沿用默认的悬停／选中／按下分级；设置返回与 `.settings-sidebar` 将按下变量局部映射到悬停值，与共享侧栏保持一致。设置左栏与主页面复用 [导航组件](../../../packages/ui/src/desktop/SidebarNavigationAction.tsx) 的列表、分组标题和行控件。导航常规项和返回控件使用 `--navigation-foreground`，当前项使用 `--foreground`，分组标题使用 `--muted-foreground`。主侧栏的空间、会话、定时任务与设置分类共用悬停、按下和选中底色，以及原生按钮焦点反馈。行高亮使用主题的半透明颜色，随所在侧栏的底色合成。窄窗从内容返回分类时，焦点回到当前分类。Tailwind 的 `--color-accent` 映射到 `--control-hover`，使移出页面树的菜单也遵循同一规则。原 `--accent` 继续服务静态内容，不随交互高亮调整。实色主操作使用深浅相反的中性灰，禁用状态和键盘焦点沿原控件语义。

2026-11-24，Windows x64／Chromium 157 的[生产渲染器侧栏回归](../test/isolated/sidebar-actions-browser.test.ts)在深浅主题下核对两处列表的分组、行高、字号、圆角、间距和文字色。操作覆盖展开更多、切换设置分类、窄窗返回分类与关闭设置，当前分类底色、键盘焦点和原会话草稿符合预期，两个主题均无页面异常。带 Windows Mica 标记的浏览器夹具中，两处侧栏的内边距均为 6px，导航文字起点距栏边均为 40px。
同日沿同一回归验证悬停。深浅主题下，新对话、定时任务和设置分类的悬停底色与空间行一致，移开鼠标后当前项保持选中，其他项恢复普通底色。

主视图的侧栏容器原先把按下底色映射为悬停色，独立设置视图使用普通按钮的默认按下色。把该规则归到共享导航行后，实际鼠标按住、移开再松开的浏览器回归通过。Windows Electron 的两个生产渲染器在深浅主题下核对未选中与已选中的默认、悬停、按下和键盘焦点样式，结果一致。前后对照位于该组原始记录。

设置分类与主导航的选中底色独立于悬停底色，移入、按住或移开时都保持选中。[侧栏浏览器回归](../test/isolated/sidebar-actions-browser.test.ts)在深浅主题下核对 Windows 材质与实色回退的不透明度、鼠标移入、按住、移开、展开更多、设置分类切换及会话返回后的底色。

浏览器回归比较每行图标框、文字行框与按钮的垂直中心，也覆盖窄窗返回分类。旧的 Chromium 样本用于核对布局中心，实际设置 WebContentsView 中的可见对齐另按 Electron 截图核对。

同日用 Windows Electron 44.3.0 在独立主视图和设置 WebContentsView 加载两份实际生产入口。两处加载同一共享 UI 样式，深浅主题下的导航字体、行高和图文垂直中心一致。原独立设置入口缺少 Windows 平台标记，侧栏采用 12px 默认内边距，标签从栏边 46px 开始。补齐入口标记后，两处均采用 6px 内边距，标签从栏边 40px 开始。隔离桥下的修复前后样式

独立 Windows 设置 WebContentsView 的截图复现了图文偏差。对调两视图的图标和标签后，半像素纵坐标额外引入约 1 个物理像素的偏差，同一内容放在同一坐标时绘制一致。两处导航统一使用共享行样式和平台留白，Windows 将浮窗顶部贴合设备像素，移除设置分类单独的图文偏移。独立 Electron 改变缩放后仍核对浮窗顶边与共享行样式，窄窗返回分类后两处行样式一致。

2026-11-26，Windows／Electron 44.3.0 的隔离生产渲染器对照主视图与设置页的分组标题，深浅主题及窄窗返回时的字号、字重、颜色和文字起点一致。标题与首行间距为 4px，行间距为 2px，分组间隔为 8px。Chromium 逐帧核对设置切页、主题切换、窄窗焦点返回及关闭重开。 [设置布局样式](../src/native-settings-layout.css) · [布局回归](../test/isolated/native-settings-layout-dom.test.tsx)

2026-10-19 Windows x64／Bun 1.4.3／Chrome 155.0.8059.82，在 `f734245a` 加当前未提交源码上，用隔离夹具加载实际 SessionPage、Sidebar 与 Native 编译样式，Windows／macOS CSS 标记下亮暗、Mica／Vibrancy／实色、窄侧栏、选中导航与设置分类选择器共14组对照：悬停／按下底色不一致的采样由64处降为0。键盘按下空间标题只绘制一层背景，焦点提示、透明承载层、草稿和主区普通按钮的原按下反馈保持；页面无异常，定向 CSS Biome 与文档检查通过。设置页仅核选择器夹具，未复验真实 Service、Electron 实窗或系统材质最终合成。

[Native 页面](../src/native.tsx)对当前可用目录中未删除的普通根会话，在点击时即用目录的 Store／Session 身份更新 SessionPage 的标题、选中项与 `readingKey`，让页面缓存先恢复原 DOM；后台 `select`、模型控件准备与完整历史校准继续独立完成。尚无目标缓存时只传空消息和 loading，不把旧消息装入新树。真实 `selection` 仍独立控制所有读取与写入；子会话和不可用目录不走提前展示。首条投递占位只在原目标保留，切走后不能覆盖新目标。没有显式切换目标的初始已选会话、同会话刷新及原晚到响应守卫保持。回归归[新对话与导航 DOM 测试](../test/isolated/native-new-conversation-dom.test.tsx)与[历史展示 DOM](../test/isolated/native-history-presentation-dom.test.tsx)。

Mica／Vibrancy 的背景明度与壁纸合成继续由系统材质管理，承载层保持透明，不为每个按钮重复添加模糊或读取壁纸。半透明交互层只控制组件的叠色；完全透明且明暗不受约束的底图无法仅靠一种 hover 色保证对比度。此边界也符合[系统材质的可读性说明](https://learn.microsoft.com/en-us/windows/apps/design/style/acrylic#legibility-considerations)。

2026-10-19，基于 `f734245a` 和当时未提交源码的中性交互调整：Windows／Chrome 155.0.8059.82 隔离夹具加载实际 SessionPage、共享控件与当前 Native 编译样式，Windows／macOS CSS 标记下亮暗主题各4种模拟材质底色，以及540px侧栏共18种状态通过。普通按钮、空间／会话／导航／用户行、移出页面树的菜单核同一 hover，选中悬停与按下强度分开；禁用背景、键盘焦点、透明承载层、正文及草稿保持。另8种模拟底色的截图像素符合黑5%／白7%叠色，样本导航文字对比度最低约6.08:1；实际 NativeWindowFrame 与设置选择器夹具的亮暗2种状态核顶栏开合、设置返回／分类、提供商与目录按钮、选中悬停、禁用和实色保存按钮。三份 CSS 的 Biome、文档结构与影响检查通过。本轮未运行真实 Service、Electron 壁纸最终合成或其他平台实窗，模拟材质结果不构成任意壁纸可读性保证。

## 统一桌面圆角

Native 统一消费[共享 UI 的圆角变量](../../../packages/ui/README.md#原桌面展示层)：普通按钮和菜单项为8px，字段与弹出层为16px，提示词输入框内部按钮为胶囊形。[设置／Mica 样式](../src/native-tailwind.css)与[提供商表单](../src/native-provider-settings.css)分别按用途引用 `--button-radius`、`--input-radius` 和 `--radius`；[正文排版](../src/native-typeset.css)继续消费表面圆角。macOS 主内容与设置内容另按上文采用直角；Tailwind 尺寸别名、圆形及拼接直角的范围归 UI owner。现有 Mica 透明层、6px留白、设置覆盖与业务交互保持。

2026-10-23，Windows x64／Bun1.4.3／Chrome155.0.8059.85，基于 `de498789b` 的当前圆角与输入区 diff：实际共享组件与生产编译 CSS 在深浅两套组件画廊及1280／390px四组会话中核对按钮、字段、主／子菜单、Tooltip、Dialog 和 Sheet。提示词选择器为13px文字、14px图标、28px高度与上下4px／左右6px内边距，附件／发送图标保持16px；宽屏左右两组中心一致，窄屏换行后各组仍居中，无横向溢出。观察圆环提示的悬停与键盘聚焦、复制反馈、模型选择、权限和附件菜单的展开与关闭，以及弹窗归焦，草稿与消息保持；14px状态圆环为独立SVG，鼠标、Enter与Space均未提交任务，无页面异常。四个相关原文件22项／198断言、UI／Desktop类型检查及定向Biome通过。夹具使用模拟回调，不读取用户数据；未重验完整安装版Electron，保留既有嵌套 `@keyframes` 编译提示。

2026-10-14 同环境、基于 `006b79d3` 的当前圆角 diff：隔离普通 Native 构建和真实 Service，由实际空间选择入口登记测试目录（仅控制系统选择框回调）。亮／暗实际 computed style 核空间列表、主面板、Composer、建议按钮、项目选择、用户菜单及菜单项、设置内容、卡片、选择框与导航按钮均为10px；临时将根变量改为14px后全部随之改变，随后恢复10px。顶栏、设置分类栏与返回区保透明；500px窄窗口仍为同一圆角，返回与Escape保原输入实例和未发送草稿，圆形发送按钮与全屏直角保持。截图核布局，零页面异常、Main退出0通过。Desktop／UI typecheck、三份 CSS 的 Biome 和 diff 检查通过（保留原三项 `!important` 提示）；构建保原 keyframes 优化与大chunk提示。仅核本轮桌面外观，未运行完整默认测试或其他平台／安装制品验证，不将先前完整状态矩阵作为本轮重跑结果。

2026-10-19，基于 `f734245a` 和当时未提交源码的16px调整：Windows／Chrome 155.0.8059.82 隔离夹具用实际 `SessionPage`、共享控件及 Native 编译样式核对1600／1000／540px亮暗共6种状态。面板、空间与会话行、输入框、环境卡、正文代码／引用／表格、菜单及弹窗随根变量由10px变为16px；发送按钮保留圆形，右栏拼接边和 macOS 主内容保留直角。前后布局尺寸与草稿相同，页面无异常；定向 CSS 和文档检查通过。本轮未重跑 Electron 实窗或平台发行资格。

## 玻璃导航间距

[Native 导航样式](../src/native-tailwind.css)在 macOS 和 Windows 上将主窗口左侧栏的外层左右内边距归零，列表两侧各留 6px。Mica 主面板的展开与实时收起边距按[上述样式规则](#windows-原生-mica)处理。共享分隔宽度的定义归 [UI owner](../../../packages/ui/README.md#原桌面展示层)，原200～420px调宽范围保持。共享 Web 的列表内边距及未确认材质时的主面板布局保持。

2026-10-16 Windows x64 的隔离 Chrome headless 页面加载实际 SessionPage 与 Native／共享 CSS：200px侧栏展开时，分隔线止于x=200，正文从x=201开始，只保留1px分隔条。前轮验证只核鼠标释放后的收起布局；补测发现按住拖到0时，旧 `.sidebar-visible` 仍为true、主面板左边距仍为0。改用实时ARIA后，亮暗主题下实际 `buttons=1` 的收起／反向展开／再次收起均通过：收起时主面板左右6px、分隔条0px，展开时主面板贴齐1px分隔条；拖动中偏好写入0次，松开到展开宽度后才保存1次。按钮／键盘收起、窄窗口浮层开关／Escape、截图和零页面异常通过。此前宽窄切换验证与本轮区分，不把旧鼠标释放后结果当作持续按住证据。此验证只覆盖renderer布局和交互，未启动真实Main／Service或验证原生Mica合成。

2026-10-14 Windows 11 x64 build26300／Electron 44.3.0／Bun 1.4.2，基于 `006b79d3` 的本轮 CSS diff：隔离普通 Native 构建与真实 Service，修前实际常用入口／空间行左右为12px／19px，分隔1px加内容留白6px确为差值；修后两侧均为19px，header两侧23px、用户区15px、底部分隔线7px。亮／暗、200px起始宽度、键盘左右调宽、鼠标拖到420px及收展后均保持等距；500px窄窗口两侧仍12px，取消Mica标记的普通布局不加补偿。设置返回与窄侧栏Escape保未发送草稿；截图核布局、零页面异常、Main退出0通过。两份 CSS Biome与diff检查通过，保原三项 `!important` 提示和构建提示；未改TypeScript，前轮Desktop／UI typecheck范围可复用。未运行完整默认、其他平台或正式安装验证。

## 原窗口关闭与退出收尾

配套launcher本身的普通close仍等待Service真实drain／退出；Native明确退出按用户2026-11-06最新要求单独设置4秒清理截止，使主进程在5秒内结束。Main菜单明确退出、信号和开发父连接EOF／error／close共用同一个停止owner。明确退出直接同步隐藏窗口、退休应用确认和托盘，macOS同时隐藏应用与Dock，不读取活动任务、不等待Service状态、不显示确认或失败Toast。普通关窗继续只隐藏，可激活恢复；明确退出后的activate、ready-to-show和迟到启动／重载不能重开界面。取舍见[明确退出与后台清理决定](../../../.agents/notes/implemented/bug-fix/2026-10-22-single-confirmation-exit.md)。

停止Promise在退休界面前取得唯一owner，全局窗口引用清空后仍在局部保留准确原窗口与页面。正常清理时Service沿原lease的revoke／release及真实exited完成后才destroy窗口，避免把页面提前销毁引起的stale当作释放成功；意外销毁仍保unknown。在途启动和重载也受同一4秒退出截止约束，截止前交回原owner关闭；已移除仅供可取消确认使用的决定Promise和交接屏障。界面退休异常不能阻止其他退休动作或留住已明确退出的应用；失败回收仍只触及Main直接创建的准确配对child。

开始退出通过原固定event channel发送quitting，renderer撤销旧state、目录、选择与私有草稿读取的展示归属并暂停自动刷新；不重新attach、写草稿或重发任务。开发Service切换自己的quitting／active通知保持，明确退出不再有取消恢复分支。真实执行失败和未知效果保留在所属持久记录；全局Toast不为隔离诊断读取新增提示。

[settleDesktopQuit](../electron/quit-settlement.ts)核唯一清理Promise与4秒期限，清理完成返回clean，抛错、拒绝或超时返回force；正常结束会退休计时，迟到结果不能二次退出。截止从停止入口开始，不受启动、重载或Service响应阻挡。Main按原顺序关闭caller、私有数据／使用权与配对Service，另核实际Service退出为零后才释放制品使用权；launcher.close返回不代证正常退出。成功后app.exit(0)，失败或到期沿准确所属child句柄回收并app.exit(1)，不扫描其他进程、不把界面隐藏视作清理成功。重复退出不增加清理、确认或提示。

Service 完成原 Runtime、HTTP 资源、正文流及 Store 收尾后，最后结束残留传输连接，避免已完成但客户端未消费的响应耗尽 Main 的4秒清理窗口。Main 仍等待准确 Service 的真实退出，页面通道继续保留至原资源释放；没有提前关闭页面、延长截止或改写 unknown。关闭边界及背压回归归 [Service owner](../../service/README.md)，实际普通构建验证另按对应批次记录。

2026-11-07 本机 macOS arm64／Bun1.4.4 的三模式真实 Luna 工具验收曾在全部业务资源已结算后复现该等待；原4秒强退与诊断副本失败保留。修复后从当前耐久源码重建普通 `testDiagnostics:false` 制品，逐步观察原历史加载和恢复，正常退出 Main48ms／exit0、精确 Service kqueue exit0、捕获子树全结束；原6个 Run／87个 Execution／58个 Command／2个 Interaction完整行、效果与 Browser事实摘要不变，零新Model／Tool／答案／Browser动作。原生命周期13项／100断言、配对退出5项／85断言及退出／既有工具夹具9项／69断言通过。该无模型冷读补验不扩大真实业务或跨平台发行资格，原证据和范围归[模型验证 owner](../../../tests/e2e/live/model/README.md#2026-11-07-luna-工具与权限联验)。

[Main有限宿主回归](../test/isolated/native-main-scheduling-lifecycle.test.ts)最终38项／433断言通过，4项Windows专用用例在本机跳过，覆盖同步隐藏、零状态检查／对话框、重复退出、启动／重载受同一期限约束、展示异常及超时后迟到结果不能二次退出。[退出结算](../test/quit-settlement.test.ts)6项／21断言通过，核4秒截止、提前结束退役计时和异常收尾。NativeCaller实现未变，复用同轮完整文件54项／598断言；旧退出检查辅助与测试已删除。Desktop类型、定向Biome、边界、测试归属和文档门禁通过；计划审核driver及其父例只同步退出断言，未重跑无关模型业务。

2026-11-06，macOS arm64／Bun1.4.4，使用经锁定校验和核对的缓存官方Electron44.3.0，私有重建当前Main／renderer普通候选（诊断关闭），仅运行现有[专门退出driver](../test/native-quit-electron.fixture.ts)，保持45秒总预算。最终driver code0、stderr为空；五份关键源码与driver前后SHA相同。原Service被SIGSTOP后不再恢复，退出同步回读窗口／Dock不可见且零确认；0、1、2.5秒重复quit／activate不复活，截止前原Service及双锁仍在。Main在4053ms退出1，4055ms时准确Main、Service及四个Electron helper／renderer PID全部消失，outer／inner双锁释放。普通退出样本254ms已请求准确Service stdin EOF，但Service未在期限内完成，4046ms退出1、4048ms全部PID和双锁结束，明确记录cleanupConfirmed=false；这证明五秒结束，不授予实机clean0资格。预先SIGKILL Service场景同样同步隐藏、快速exit1并在预算内释放PID和锁。实际控制端记录unexpectedRequests为空，收尾核对无本次候选遗留进程。候选digest为`630e49a27c4afe995ec75f743df91c2bfe67e81a85ba5fcddbcf7324e19cb8f8`，原始阶段、构建、源码核对和前两次普通样本必须clean0的错误测试预期保留在该组原始材料及`quit-deadline-real-1793970354693/result-final.json`。旧20.5秒方案记录保留为历史，不再代表当前合同。本轮未修改用户安装或原应用，未扩大Windows／Linux实机、活动工具完整后代树或完整发布资格。本机原始证据已缺失。

既有整窗口结果属于此前固定制品，退出确认和立即destroy顺序都不是当前行为。2026-10-29浏览器007实际退出复现：窗口及原页先销毁，Service随后revoke／release报stale，监管保unknown，正常退出未确认，最终由隔离夹具120秒后强杀；原记录不改写。该轮Main改为先hide、准确release／exited后destroy；当时的真实退出driver只同步断言、尚未新启。真实Main模块／BrowserPageHost／DesktopTransport的agent与human顺序先红后绿，意外destroy仍unknown；完整生命周期32通过、3项Windows专用跳过、387断言，退出结算5项18断言及Desktop类型通过。上述历史证据不授予新候选真实退出资格；本轮结果按本节当前验证记录核对。

新对话的 Git 查询、明确分支切换、GitHub 源地址查询和变更工作区共用 Caller 所属的[专用 Git Worker](../electron/git-thread.ts)。Worker 和默认编辑器入口各自持有 [NativeProcessOwner](../electron/native-processes.ts)。明确退出后，Caller 在首次 await 前封闭 helper 新准入，对仍属自己的原 ChildProcess 句柄请求停止，并等待实际 close；Main 继续在 Caller 完成之后释放私有数据／Profile 和制品使用权。每个 Git 进程均由该 owner 启动和收束，只读分支读取也纳入 Conversation 收尾。超时或启动错误保存首次失败，不能在仅发出 kill 后返回或被迟到的零退出覆盖；信号失败或close未到时界面已关闭，Main在本次四秒期限内等待原资源结算，超时强退不补写成功。普通窗口隐藏不关闭该owner。范围仅为这些直接 helper，`/usr/bin/open` 后交给系统的编辑器应用仍属于 external，不构成全 Runtime 后代树证明。原十五秒 Git deadline、stdout／stderr 各1 MiB、严格 UTF-8 和编辑器十秒期限保持；期限确定超时结果，实际 close 才结束调用。默认 IPC 沿 `NativeCaller.openEditor` 登记所属 launcher；可信测试 opener 不进入生产 Main 装配。取舍见[Main helper 收束决定](../../../.agents/notes/implemented/bug-fix/2026-10-10-native-main-helper-shutdown.md)。

[所属进程整例](../test/isolated/native-processes.test.ts)和[实际 Node driver](../test/native-processes-node.fixture.ts)核原 handle／双 EOF、首错与 Caller 收束；原首次发送真实 Git、文件目标／frame和上述完整窗口各核原范围。替代编辑器 executable 的夹具不操作个人应用，也不证明 OS 编辑器窗口已打开；准确执行归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10native-普通用户操作的所属-helper-收尾)。
