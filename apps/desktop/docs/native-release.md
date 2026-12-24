# Native 候选、安装与独立 CLI 注册

本页负责 Native 物化、归档、使用锁和安装注册。新候选包含 Electron、Main、preload、renderer、配套 Service 和运行资源。Service 与权限辅助进程复用外层 Electron 内置的 Node。macOS arm64 和 Windows x64 默认生成桌面专用候选，`--terminal` 可嵌入已验证的完整 Electron Node Terminal。Linux 使用完整 Terminal。Windows 新候选使用原生前门和 Electron Node 验证器，本机证据见 [Windows 离线安装](#windows-x64-离线安装)。安装、登记和回退只接收 Electron Node 候选。旧 Bun 候选的原清单仍供离线核验及受管卸载。整体 V1.3、签名与三平台发布仍未完成。

桌面专用和完整 Native 都只带外层的一份 Electron。内层 Terminal 清单记录 Electron 与 Node 版本，外层清单绑定实际执行文件和内层清单。窗口、配套 Service、组合包自带的 `kite` 和登记到组合包的独立 CLI 均由这一份 Electron 启动。内层目录须凭所属 Native 制品通过准入。 [构建入口](../scripts/build-native.ts) · [运行时准入](../electron/native-assets.ts) · [发布边界](../../../docs/active/release-control.md)

2026-11-29 在 macOS arm64 安装桌面专用版及完整 Native，核对两个候选均由同一外层 Electron 分别运行窗口与配套 Service。两种候选均创建本机 Store，正常退出后原 Service PID 已结束。使用[安装切换回归](../../../tests/fixtures/unified-agent/native-terminal-split.qualification.ts)验证了已注册 CLI、升级移除登记、独立 CLI 接回、TUI 输入与回执、重开只读原历史、离线维护及保留 Store 身份。

同日本机以单份 Electron 的完整 Native 通过归档搬迁、安装、真实窗口执行、同 schema 版本切换、冷读和卸载。正常关闭后 Service 已退出。强制结束原 Main 时，仍存活的原 Service 持有两层使用锁，确认 Service 退出后才能回退及卸载。准入调整前，两个本地未签名映像通过 Finder 安装旧 Bun 版、覆盖为 Electron Node 版、移至废纸篓和重新安装。三次窗口看到同一 Store 和 Run，原回复仅出现一次，三次窗口及其 Service 均正常退出。旧 Bun 桌面专用候选提交新封装入口时被拒绝。 [完整安装用例](../../../tests/isolated/unified-agent/native-install-lifecycle.test.ts) · [DMG 验收用例](../../../tests/fixtures/unified-agent/macos-dmg.qualification.ts)

已安装包的[首次发送回归](../../../tests/fixtures/unified-agent/macos-first-send.qualification.ts)与旧会话续聊分开：`bun run tests/fixtures/unified-agent/macos-first-send.qualification.ts /Applications/Kite.app` 使用临时用户目录，仅预置项目和回环模型，从真实「新对话」发送。核对候选摘要、会话、首条消息、Run、主模型调用各自的身份；自动命名调用单独统计。关闭并重开后原消息仍在且没有新的请求。该用例也在 DMG 验收的重新安装阶段运行，不验证真实账户凭据。

本轮会话 PDF 能力的 parser／Canvas／字体／CMap／WASM 由内含 Terminal 的同次依赖闭包交付，准确版本与剩余资格见[Terminal 构建说明](../../cli/docs/terminal-release.md#构建与操作)。隔离浏览器里的 Native 页面和 Main reader 通过不等于完整 Electron 制品或各平台的原生解析资产通过；旧窗口／安装证据不自动覆盖新增闭包。

轨迹只读窗口另有固定 `trajectory.html`／renderer／preload 构建入口，仅暴露本地 `trajectoryFiles`，冷开位于 Profile／Runtime 初始化之前，生产 CSP 禁止联网。内含 Terminal 同次物化独立 Trace engine／QuickJS WASM 和可信 OTel runner／官方依赖与 notices；缺资产只关闭相应 Trace 能力，原资源关闭未知仍阻止虚报清理成功。本轮源码 Native 过程及 Terminal 候选包外闭包证据归 [Desktop owner](trajectory.md#执行轨迹与离线窗口)和 [Trace owner](../../service/src/trace-extensions/README.md)，不继承旧安装制品或其他平台资格。

本地图片工具另新增固定处理程序／摘要及Sharp0.35.5平台native闭包，同样由内含Terminal依赖物化。当前Agent构建与源码树外离线读取已核实，实际范围见[Files owner](../../../packages/agent/src/tools/files/README.md#当前验证与性能)；本轮没有构建或安装包含这些新资产的完整Native候选，旧资格不自动覆盖。

Windows 构建预检和运行清单均要求 Chromium 的 `chrome_100_percent.pak`、`chrome_200_percent.pak`、`resources.pak` 为非空普通资源文件，仍核完整递归库存与每字节摘要。只有 Electron Node/SQLite 通过不能证明窗口资源完整。本机原已安装 Electron 44.3.0 分发后来发现缺两份 scale pak；原字节一致性证据只证明当时副本与该输入相同。新的隔离输入从缓存原 ZIP 解出，SHA256 `26bf9a617d58d81772b3d68305d59ee48272969c15083c06db634a77358a8d9d` 与锁定 npm checksums 和[官方发布清单](https://github.com/electron/electron/releases/download/v44.3.0/SHASUMS256.txt)一致，不修改原安装。缺资源反例归[归档/构建合同](../../../tests/isolated/unified-agent/native-archive.test.ts)；真实窗口和维护仍须分别通过原 caller。

图片原图浮层另有固定 `image-gallery.html`／renderer／专用 preload；它与权限确认复用原生模态底座，但只有当前图片展示和组内切换通道，没有通用应用、文件或网络读取桥。普通构建包含该入口及共享 CSS／字体，显式开发入口由同一受限 Vite 地址加载；旧 preload 需完整重启后取得新展示端口。构建闭包回归见 [全局浮层构建检查](../test/isolated/native-global-dialog-build.test.ts)，窗口行为与实际资格归 [Desktop owner](input-and-startup.md#markdown-与附件输入)。

配套窗口的主、子会话沿同一 Root 入口、构建样式和 preload。子详情的消息准备 Worker 由生产 Renderer 构建打包，开发构建使用受限 Vite 的 Worker 入口。 [构建回归](../test/isolated/native-global-dialog-build.test.ts) · [子详情读取](background.md#native-当前会话环境信息与子详情)

Windows 子详情随实际右侧分栏排版并复用主会话的消息视口。首次打开和回切沿准确子目标的缓存、布局与读取准入交接。 [子详情布局](../src/native-child-detail.tsx)

macOS 桌面构建通过 [Xcode 命令行工具](../scripts/build-macos-address-popup.ts)编译包含地址建议与[单窗口捕获](../native/macos/computer-preview.m)与[定向输入](../native/macos/computer-pointer.m)的原生模块，使用与 Windows 共用的固定 Node-API 头文件。开发和普通构建均携带 `macos-address-popup.node` 及头文件许可。签名构建先签原生模块，再将签名后字节的摘要写入 Main 和候选文件清单。[加载器](../electron/macos-address-popup.ts)和[窗口预览](../electron/computer-preview.ts)分别在首次加载时核对固定文件和摘要，目标机器无需编译工具。验证见[构建回归](../test/isolated/native-global-dialog-build.test.ts)及[浏览面板实窗回归](../test/isolated/native-browser.test.ts)。

开发和普通 macOS 构建均在[编译 Main](../scripts/build-native.ts) 时从[共享图标](../../../packages/ui/scripts/desktop-menu-icons.tsx)生成[右键菜单图像](../scripts/build-macos-menu-icons.ts)。16 和 32 像素的 PNG 随 `main.cjs` 一起交付，目标机打开菜单时只读取内嵌字节。[构建回归](../test/isolated/native-global-dialog-build.test.ts)核对两种构建中的图像内容。

图片解码资产随 `image-display-codec` 打包。HEIC 所用的 libheif WASM 保存在单独的 `assets/libheif.cjs`，只从固定子进程目录按构建时摘要验证后加载。包内第三方声明记录锁定版本、来源和许可证。目标机离线解码沿用现有资源库存。 [构建入口](../scripts/build-image-display.ts) · [搬迁回归](../test/isolated/native-image-display-bundle.test.ts)

交付图片的缩放浮层使用固定的 `preview-menu.html`、renderer 和专用 preload。它复用原生浮层底座，专用桥仅交换菜单展示状态和选项结果。普通构建打包入口与共享样式，开发构建通过受限 Vite 地址加载同一入口。 [浮层构建检查](../test/isolated/native-global-dialog-build.test.ts) · [预览工具栏](preview-and-plugins.md#预览工具栏与修改请求)

当前 renderer 沿原桌面的 Vite/React/Tailwind 管线编译复用页面，CSS 与 Geist 字体是候选内的实际文件；Vite 输出保留 Main/preload/helper 的共同目录。新增 UI exports 在 workspace build 中产生实际 desktop/index.js 与 style.css，候选继续逐项核完整递归 manifest。macOS 源码外窗口范围与剩余迁移见[Desktop owner](input-and-startup.md#复用原桌面展示层)和[本片进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08复用原-pc-桌面展示层)，不替代完整 installed 或三平台资格。

[Native builder](../scripts/build-native.ts)的非development renderer固定使用生产React与JSX转换：`esbuild.jsxDev=false` 和 `process.env.NODE_ENV=production`，不随构建调用进程的 `NODE_ENV=test` 等环境切换。该规则同时适用于普通与显式测试诊断候选，诊断常量仍按独立构建输入封存，开发服务器不改。实际renderer字节的开发栈守卫及本机窗口范围归[Desktop owner](../README.md)和[构建模式决定](../../../.agents/notes/implemented/bug-fix/2026-10-21-native-renderer-production-build.md)；不以定向窗口通过替代完整manifest、安装或三平台门禁。

inner Terminal 的共享 UI 构建内联已声明的普通 JS 依赖，保留原 exports、React/React DOM peer、CSS 与准确许可；其余动态资源与原生资产仍按原解析图复制，边界归[Terminal owner](../../cli/docs/terminal-release.md#制品闭包与身份)和[闭包成本决定](../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)。Native 变更页的独立 SVG 和许可证随 renderer 放入 `app/file-tree-icons/`，纳入 outer 文件清单。[Native renderer 构建回归](../test/isolated/native-global-dialog-build.test.ts)核对普通构建的独立文件和许可证。outer、inner 和每次启动的全部文件验证保持；同一原 pin 只能在本进程复用完整核验，不跨进程授予准入。启动收益须由原正式窗口及完整默认结果核实，旧[图标收束证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通制品图标依赖收束)只覆盖当时范围。

Windows 显式安装 caller 使用原安装器的受保护复制接口准备未发布 A/B，保全部 verifier 和原 120 秒基本／180 秒维护期限。UIA snapshot 在原进程身份核对后允许“尚无窗口／Document”的空观察，只有期限内实际出现的完整文本才通过；异步输入只写一次并在同一原动作截止前核完整回读。原 45 秒驱动、10 秒动作、多窗口拒绝、自然退出和原 Job 回收保持，理由见[发布夹具决定](../../../.agents/notes/implemented/testing/2026-10-17-windows-release-contracts.md)。隔离 renderer／HWND 诊断只存在于私有诊断制品，普通 dev／prod 不含该入口。

Windows Main 保初始完整内容／语义验证，再由 [Node-API owner](../native/windows-access/README.md)独立取得全部原文件并核完整 SHA、manifest ID、闭合库存和两跳证书；后续复用该 Main 的 genuine owner，每次核原对象、有效 ACL、准确库存和双 SH，不再重复两次无 owner 的 Node 全扫描。持续 pin 拒绝字节改写／删除，目录新增项由重新枚举拒绝；子 Service 仍独立完整准入，不继承父 owner 的权利。未关闭 owner、close unknown 和借用依赖仍按[原对象决定](../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-original-object-sharing.md)处理。

## 构建与安装

Native 冒烟检查按候选清单中的布局，用配套 Service 的真实模块解析入口验证 Keyring 可加载：桌面专用布局使用内置别名，完整 Terminal 布局使用包名。该探针不读取用户凭据，也不验证窗口、签名或升级。

依赖准备、构建、仓库内的 `bun run release:*` 管理命令和测试继续使用 Bun。macOS arm64 执行 `bun run release:build --product native` 可独立构建桌面候选，用 `bun run desktop` 启动。Linux 先执行 `bun run release:build` 准备 `dist/unified-terminal`。启动核对外层 Electron 和内层 Service 的完整性与使用权。日常开发使用 `bun run build` 后 `bun run desktop:dev`，并使用独立 development profile。已安装前门、配套 Service 和离线维护使用制品的 Electron Node，目标机无需另装 Bun 或 Node。 [当前发布边界](../../../docs/active/release-control.md)

桌面候选将 Marketplace Registry 的独立 Node、npm 和 uv/uvx 计入 inner Terminal 原有文件库存，使用固定官方归档摘要和许可证。普通运行时记录与 npm 闭包归档沿用现有清单结构，候选树中保留普通文件。npm 的依赖目录在原连接 Job 获准后才在 Profile 里准备。Windows x64 已对官方 Node 24.23.0、npm 11.21.3、uv/uvx 0.13.12 执行生产打包辅助入口、私有闭包校验及全部版本读回。签名、完整安装制品和真实跨代码升级仍按原发布规则分别验收。[构建辅助入口](../../../scripts/release/registry-runtime.ts) · [宿主核验](../../service/src/registry-runtime-assets.ts)

2026-12-02，Windows x64 在 `d9e1bbbcc` 加 Marketplace 工作树上构建了含 Registry 资产的未签名桌面专用候选。使用已核对 SHA-256 的 Electron 44.3.0 原始归档和 Registry 运行时缓存，在新建私有目录中物化输入与输出。外层清单及内层的九项 Registry 资产和固定启动器通过全量校验。`release:smoke` 通过 Electron 版本及 SQLite 引擎探针。该命令只验证制品闭包和运行时身份，启动窗口另有安装版验收。

该未签名候选在隔离目录通过归档安装和稳定前门启动，验证原生菜单退出、进程树自然结束、受管卸载以及卸载前的排他锁和 SQLite 快速检查。证据仅覆盖该历史候选的安装与退出。

同一 Windows 主机在另一隔离安装使用原 Setup 替换入口，从干净源码的 `38eb928bf` 桌面专用候选切到 `d9e1bbbcc` 加 Marketplace 工作树，再用 Setup 重装旧版。两版的 Desktop Main、界面、Service 和 Agent 实现确有差异。每次切换均核对活动候选和旧管理程序目录移除，隔离 Core 文件身份和 SHA-256 保持一致。此布局的受管版本回退返回 `native_windows_previous_unavailable`。本项核验安装替换与数据保留，跨版本窗口冷读、签名和正式跨代码资格另行取得。

为验证窗口冷读，在三个新隔离前缀分别通过原 Setup 安装同一干净旧候选并调用稳定前门。三次均在完成可用窗口或发送模型请求前退出，Electron 的 `debug.log` 都记录 Crashpad `not connected`。第一次前门退出为 `0xffff7003`，另两次退出为 3。尝试分别覆盖独立 Job、普通启动和以安装前缀为当前目录的常规 Windows 环境。三处隔离进程最终均为零，预置会话没有新增消息或 Run。该故障尚未定位到初始候选校验进程或桌面 Main，原旧候选及归档保持不变。

补充单向冷读使用另一件经核验的历史候选 `3c225cc407d6…`，它由 `38eb928bf` 的工作树构建，与现候选 `47ba2b6b941a…` 的 Main、界面、Service 和 Agent 字节均不同。只复制历史窗口夹具生成的 Core 和 schema 元数据。现候选内的原配对 Service 冷开隔离副本，经公开读入口核对同一 Store、一个会话、三条消息、两个终态 Run 及其 Command，以及八条 Model Execution。成功输出正文和全部持久化执行结果的摘要一致。全程零模型请求，配对进程退出 0，所属 Job 自然结束且进程数为零。源 Core 字节不变，隔离副本在 Service 打开后发生文件字节变化，前述逻辑读回一致。此次只覆盖从该历史候选到当前配对 Service 的读取。

另选的干净旧候选 `1b2230de8876…`（源码 `c80e5f5ec`）通过当前完整 Native 及干净源码校验。原 Setup 隔离安装后的稳定入口可启动准确 Main 和原配对 Service，创建题为 Kite 的原生窗口，未出现原候选的 Crashpad 退出。限时观察没有会话控件，另一次新安装的指定原生窗口捕获实际绘制的仍是 Kite 启动画面。观察中零模型请求，夹具收束各自的测试 Job。该前版的可用会话和升级、重装后往返冷读仍缺少证据。

随后核对发现，上述 `c80e5f5ec` 窗口夹具由当前源码预建了 `0004` Profile，而旧制品的闭合迁移清单只接受到 `0003`。新的隔离验证由原装旧版配对 Service 自行初始化并写入一轮本地合成模型会话。当前 `47ba2b6b941a…` 配对 Service 冷开、迁移到 `0004`，读回同一 Store、两条原消息、原 Command、Run、Execution 与完整输出。旧版再开时只有诊断服务，会话读取返回 `data_unavailable`，该版自带的 SQLite 读入口返回 `store_incompatible`。拒绝前后迁移后的 Core 和 Profile 标记的字节、文件标识、修改时间保持，当前制品随后再次冷读同一会话，原模型操作没有重放。本项覆盖实际安装版配对 Service 的正向迁移、旧版安全拒绝及新版恢复。窗体验收仍需相同迁移基线的前版制品。

从独立干净的 `bf7a91dd2` 源树构建了同一 `0004` 迁移基线的 Windows 桌面候选 `8e3e429b3d09…`。该制品完成严格来源与资产核验，以及原 Electron 44.3.0 和 SQLite 3.53.4 的无窗口自检。归档 SHA-256 为 `02c5c3d56660ac6c4cf67643433340ac9cb0b7a9707efdb19373a9075183c5f2`。它用于补充与 `47ba2b6b941a…` 的本机跨代码窗口验收。

Windows 同基线本机实窗验证通过。前版 `8e3e429b3d09…` 的原配对 Service 在空安装中建立 Store，两个候选的 Main、Renderer、Service 和 Agent 文件逐项核实不同。由原 Setup 从前版切到开发候选 `47ba2b6b941a…`，随后重装前版，布局依次为 `desktop`、`desktop-update`、`desktop`。两个版本各从实际窗口发送一次本地合成模型请求。两次均观察到原用户消息、流式片段、完整回复及原输入稿保存。新版冷开读回首轮正文和草稿，回装旧版后读回两轮完整正文及新版草稿。两次切换均保留同一 Store、Session、Core 与桌面私有库，四条原消息的身份、顺序和正文摘要，以及两轮原 Command、Run、Execution 和完整输出摘要全部相同。模型请求总数为二。三个窗口均从原菜单正常退出，所属 Job 为零，均可取得双制品排他锁。受管卸载撤下隔离安装，保留原数据库。新版为未签名的开发候选，正式跨代码发布资格另行取得。

正式 Windows 跨代码夹具仍固定前版 `4a4c0e440…` 的锁定依赖和原 Core 基线。对当前已提交输入运行原检查时，首个拒绝为 `compatible_predecessor_input_changed:bun.lock`，`0001-baseline.sql` 的闭合摘要也有差异。夹具的组合制品布局要求内嵌 CLI 和历史 `node_modules` 入口，并要求 v18／桌面私有库 DB9 的备份。实际当前桌面专用制品通过清单核验，使用 `terminal/code` 和单独安装 CLI 的产品布局。Windows 本机往返试验实际 Core 应用到 `0004-session-state-indexes`，独立桌面私有库为 DB12。该本机试验与历史固定前版资格各有明确适用范围。[正式验收夹具](../../../tests/fixtures/unified-agent/windows-native-installation.qualification.ts)

Windows x64 开发候选 `b188b38704c5…` 通过资产闭包和 Electron 44.3.0／SQLite 3.53.4 自检。归档 SHA-256 为 `c80a570fa684c250691eeba0c7e2bfd9e6b1b414ff25ba893b32f4616aa7a378`。从归档安装到独立前缀后，通过稳定入口核对实际 Main 和原配对 Service。原菜单正常退出，所属 Job 进程归零，受管卸载保留 Profile。该候选来自尚未提交的工作树，Windows 检查前门及 Electron 均为 `NotSigned`。

包含后台安装和候选资源校验修复的 Windows x64 开发候选 `8d8abb223429…` 通过完整候选验证及 Electron 44.3.0／SQLite 3.53.4 自检。归档 SHA-256 为 `fe3fa8aa849efdccae09a3c4f88f7d1c88cf6aebf02ca40a7c47709577ed131e`。归档安装到独立前缀后，稳定入口正常启动。原菜单退出后，前门返回 0，原 Main 和配对 Service 通过进程句柄核对为已退出。夹具在前门退出时强制收尾了仍计为活动的 Job 成员。复核在前门退出后未能再枚举成员。剩余成员的身份、整个 Job 的自然退出及该候选的受管卸载仍待确认。Windows 签名检查显示前门和 Electron 均为 `NotSigned`。

包含更新确认对照与受管安装时间记录的 Windows x64 未签名候选 `a71e1ed6f2c10…` 由 `d9e1bbbcc` 加当前工作树构建。`release:verify` 核验完整候选闭包，打包产物中的 Main、Renderer 与 Service 均核对到本轮变更。归档 SHA-256 为 `4c926a84d74324d859d0102304dcacdcb7ad9a2c577f01646a2a059013ce7640`。此次证据覆盖候选构建及完整性，已有实窗结果以各段记录的候选为准。[更新确认页](preview-and-plugins.md#native-插件设置) · [受管安装记录](../../service/README.md#agent-plugins-受管来源)

同一归档经[离线安装包构建器](../../../scripts/release/windows-setup/build.ps1)组装为 `KiteDesktopSetup.exe`。准备阶段核对归档摘要并读回候选 ID `a71e1ed6f2c10…`，编译使用固定摘要核验过的 Zstandard 1.5.7 源归档。安装 EXE 为 249,862,656 字节，SHA-256 为 `ad61332de63df52dd64664edfe3e7a62521cd4802ecfd7978ccf791c8d7a4c4a`，复算与校验文件一致。Windows 签名检查结果为 `NotSigned`。本项证据覆盖该候选的离线包组装和完整性。[Zstandard 官方发布](https://github.com/meta/zstd/releases/tag/v1.5.7)

Native 构建将 Word、Excel、PPT 原件预览脚本放入桌面应用目录，并随制品记录 Word、PPT 渲染器的许可与上游声明。Main 为沙箱 iframe 的已准入子帧装配这些脚本。默认运行时提供四个 Office Skill、PDF helper 与独立字体。运行时以已准入的 Service 入口定位同级 Agent 包，支持桌面专用 `terminal/code` 和完整 Terminal 的 `terminal/node_modules` 布局。 [已准入的 Service 入口](../electron/native-assets.ts) · [文档资产的构建与校验](../../../packages/agent/src/tools/documents/README.md#固定资产与执行边界)

图片显示由[固定构建](../scripts/build-image-display.ts)加入独立codec JS、当前平台sharp原生绑定及libvips、完整第三方许可声明。JS与版本元数据打入固定入口，原生绑定只从入口同目录的私有assets加载，不依赖仓库或环境中的包，不新增`node_modules`目录。macOS本机的[默认路径与搬迁回归](../test/isolated/native-image-display-bundle.test.ts)核实际Electron整图／区域解码，并在禁止外部依赖查找时核包内闭包；绑定缺失时明确失败，不回退环境。此项构建验证不代表本轮完整DMG、Windows安装包或跨平台发行资格。

下面的组合包示例用 `--terminal` 显式选择完整 Terminal，供组合安装和 `register-cli` 的工程验证。本轮桌面分发采用桌面专用布局。 [本轮发行范围](../../../docs/active/release-control.md#本轮发行范围)

macOS arm64 的 Electron 仍固定44.3.0；[构建准备](../scripts/macos-electron-runtime.ts)只接受完整原始Framework SHA与封闭分发，在新候选的独立 `electron` 副本内应用[resize补丁](../patches/electron-44.3.0-macos-resize.patch)，重新进行 ad-hoc 签名及校验，再执行SQLite探针、Main构建和完整manifest。两处指令及签名以外的payload、源分发与副本独立性均复核；重新签名产生的CodeResources与最终Framework字节进入原清单，不跳过任何文件。开发入口也准备每次专属副本；不修改 `node_modules` 或已存在的不可变候选。 系统验签成功后，如果 Framework 布局仍不符合仓库门禁，构建只报告第一条失败检查的字段名、期望值和实测数值，不输出原始字节、摘要或进程环境；该候选仍拒绝，其他核验不变。

[Main准入](../electron/macos-electron-resize.ts)在 `app.whenReady` 前核实际加载Framework路径、构建时摘要、完整已审payload和两处指令，随后启用配套 `CATransactionV2`；禁用冲突、未知原始字节、半补丁或错误加载路径均拒绝。Windows、Linux及macOS非arm64沿原链路；通用app-only测试构建没有配对证明时不启用该feature。普通启动、归档、安装及回退不临时修补制品，旧候选须重新构建才包含本次优化。该同版本定点修正不提供正式签名、公证、其他引擎字节或跨平台发行资格，当前像素与集成测试范围归[Desktop owner](browser.md#固定-renderer-布局收敛2026-11-02)。

```sh
bun run release:build --directory /absolute/output/terminal
bun run release:build --product native --terminal /absolute/output/terminal --directory /absolute/output/native --archive /absolute/output/native.tar.zst
bun run release:verify --product native --directory /absolute/output/native
bun run release:install --product native --archive /absolute/output/native.tar.zst --sha256 <SHA256> --prefix /absolute/install/native --cli-prefix /absolute/install/terminal
bun run release:native register-cli --prefix /absolute/install/native --cli-prefix /absolute/install/terminal
bun run release:native unregister-cli --prefix /absolute/install/native
bun run release:native rollback --prefix /absolute/install/native
bun run release:native uninstall --prefix /absolute/install/native
```

`--cli-prefix` 仅用于组合包，目标必须已经是同一管理工具的合法独立 Terminal 安装。组合包安装后也可明确执行 `register-cli`。构建、归档和解包目标必须不存在。安装使用明确的归档 SHA 与 prefix，用户 Profile 和应用数据保存在安装目录外。Windows x64 的原生验证范围见下节。

`.tar.zst` 与 `.tar.gz` 都使用[同一归档校验和安装入口](../../cli/docs/terminal-release.md#制品闭包与身份)。内含 Terminal 按目标交付原生依赖。

### macOS DMG

在 Apple Silicon Mac 上用 Bun 和 Xcode 工具链执行 `bun run release:macos-dmg`。命令构建桌面专用 Native 候选，再生成 `dist/macos-dmg/` 下带时间戳的 `KiteDesktop-arm64.dmg` 及 SHA-256 文件。用 `--directory <新目录>` 选择输出位置。也可用 `bun run release:build --product native --desktop-only true --directory <候选目录>` 单独构建，再用 `--native <候选目录>` 封装。该入口只接受带 Electron Node 运行时的桌面专用候选。历史 Bun DMG 可作为旧版安装介质供升级或回退验收。从源码构建时可用 `--electron <原始 Electron 分发目录>` 指定固定输入。

Mac App Store 之外的分发可以使用钥匙串中的 Developer ID Application 证书及私钥和已有 `notarytool` profile。给同一构建命令传入 `--signing-identity <证书 SHA-1>` 和 `--notary-profile <钥匙串 profile 名称>`。签名制品从源码构建，Terminal 先签署暂存 Mach-O 再生成各级清单，Electron 在应用 resize 修正后签署并重新核对 Framework 摘要。桌面图片解码器的私有 Sharp 和 libvips 副本也在生成 Native 清单前签署。构建最后签署 `.app` 和 DMG，取得 Apple 的 `Accepted` 后附加公证票据，校验票据和 Gatekeeper，再生成最终文件摘要。最终签名制品仍需实测 Finder 生命周期。公开发行门禁见[发布边界](../../../docs/active/release-control.md)。

如果已选 Xcode 与另装的 Command Line Tools 使用不同版本的 macOS SDK，启动器链接失败时可用 `SDKROOT="$(xcrun --sdk macosx --show-sdk-path)" bun run release:macos-dmg …`，将 SDK 显式设为已选 Xcode 对应的版本。

[macOS Signed Candidate](../../../.github/workflows/macos-signed-candidate.yml) 从 `main` 手动触发，按触发提交在 Apple Silicon runner 上构建。GitHub 的 `macos-production` 环境限制为 `main`，提供 `MACOS_SIGNING_P12_BASE64`、`MACOS_SIGNING_P12_PASSWORD`、`APPLE_NOTARY_KEY_P8`、`APPLE_NOTARY_KEY_ID` 和 `APPLE_NOTARY_ISSUER_ID`。公证使用 App Store Connect 团队 API 密钥。更换证书时同步更新工作流中固定的证书指纹及对应环境凭据。作业验明签名、附票、Gatekeeper 和最终摘要后，将 DMG、SHA-256 和候选来源记录一同上传到 Actions。正式发行前对同一摘要的 DMG 完成 Finder 安装验收。

映像的 Finder 窗口并排显示 `Kite.app` 和指向 `/Applications` 的快捷方式。应用包包含桌面 Main、renderer、Electron 和配套 Service。窗口和 Service 使用同一个 Electron 可执行文件。服务的工作区代码和第三方 JS 通过 `terminal/code` 下的私有模块映射加载，macOS arm64 原生绑定、SQLite、辅助程序、字体、CMap 和 WASM 随各自的消费方打包。 凭据模块通过显式 ESM 导出加载随包原生绑定；Native smoke 用包内 Electron 按 Service 的私有导入路径核对 `AsyncEntry`，不读取或修改钥匙串。构建从包内 Mach-O 的 arm64 部署目标计算 `LSMinimumSystemVersion`。启动器从 `Contents/Resources/native` 启动包内 Electron，Native 启动继续核对候选完整性和使用锁。由同一 macOS 用户安装和运行，运行时复用包内预先创建的使用锁文件。 从旧的 `Kite Desktop.app` 升级时先退出并将旧应用在 Finder 改名为 `Kite.app`，再拖入新版并选择替换，以免保留两份。应用标识和用户资料路径不变。

Marketplace 的四份 macOS arm64 上游归档已在 Windows 只读核对固定 SHA-256 与静态布局。Node 24.23.0 的 arm64 部署目标为 macOS 13.5.0，随包 npm 11.21.3 的 1,927 个文件及必要入口、许可证与组装器预期一致。uv／uvx 0.13.12 和 CPython 3.13.18 的 Mach-O 部署目标为 11.0.0，CPython 由原解析器校验所选 1,683 个普通文件的整树摘要。以上为上游制品和组装输入证据，macOS 安装及实际 npm／PyPI／HTTP 业务运行仍待实机验证。[Node.js 归档](https://nodejs.org/en/blog/release/v24.23.0) · [Astral uv 归档](https://github.com/astral-sh/uv/releases/expanded_assets/0.13.12) · [Astral Python 归档](https://github.com/astral-sh/python-build-standalone/releases/expanded_assets/20261124)

退出 Kite Desktop 后通过 Finder 替换旧应用或将应用移到废纸篓。Profile `~/.kite-code/unified-agent`、Electron 用户数据及工作区路径位于应用包外。Finder 负责文件操作，应用使用锁仍由运行时管理。曾安装独立安装器预览版的用户可通过原 DMG 卸载后再拖入新应用。用户操作见 [桌面手册](../../../docs/handbook/clients/desktop/README.md#在-macos-上安装更新和卸载)。

2026-11-12 在 Apple Silicon、macOS 27.2.1 上，打开桌面专用 DMG 后 Finder 自动显示图标视图。[DMG 实机验收](../../../tests/fixtures/unified-agent/macos-dmg.qualification.ts)通过 Finder Apple Events 将旧完整 DMG 的应用复制到 `/Applications`，在隔离 Profile 保存一条会话和模型回复。退出后用桌面专用 DMG 替换应用，冷启动时会话、消息及回复各显示一次，模型请求总计一次。Finder 将应用移到废纸篓并确认目标位置已移除，再用桌面专用 DMG 独立安装、冷启动并卸载。新映像与安装包核对了桌面服务入口及无 `node_modules`、CLI/TUI、独立 Terminal Web 入口的制品布局。更新及两次卸载前后，Core、桌面数据库、Profile 元数据、用户配置、Electron 模型偏好和外部工作区文件的 SHA-256 与文件身份一致。复验制品声明最低 macOS 15.0，由随包的 SQLite 决定。本机证据在 `dist/macos-desktop-only/evidence/macos-dmg-n6jq48/report.json`。

当前制品为 macOS arm64 本地候选。桌面专用布局已通过临时 ad-hoc 构建、应用签名深度校验及 DMG 签名校验。首版完整候选的 ad-hoc 演练还验证了 Finder 生命周期。该演练为无 Team ID 的测试库临时关闭库校验，Developer ID 路径保留库校验。Developer ID、公证、最终签名制品复验和公开发行资格沿 [发布边界](../../../docs/active/release-control.md) 单独核验。安装边界取舍见 [Agent Note](../../../.agents/notes/implemented/feature/2026-11-12-macos-drag-dmg.md)。

macOS 普通 Native 启动直接读取外层和 Service 清单，核对所用入口和 SQLite 配置。Main 和配套 Service 都跳过客户端内容的递归校验。归档与发行核验继续由各自命令执行。[macOS 启动契约回归](../../service/test/isolated/native-runtime-startup.test.ts)

### Windows x64 离线安装

Windows x64 离线 `.exe` 接受 `--desktop-only true` 生成的 Native 归档。构建包含桌面 Main、renderer 和本地 Service。原生绑定、辅助程序、PDF 字体和 WASM 分别计入完整清单。安装包只接受携带一份外层 Electron 的桌面专用 Node 制品，并拒绝 `node_modules` 和旧 Bun 运行文件。桌面窗口、候选验证器和配套 Service 使用同一份分发内的 Electron。旧桌面包仍按原清单核验，以便替换和移除。

2026-12-11，Windows x64／Electron 44.3.0／SQLite 3.53.4，用「客户端发送耗时分析」的隔离数据从原生前门复现并对照子详情持续空白。故障候选 `dcb91ffe6b8c…` 已返回正文，三次进入子详情约 4.5 秒仍无绘制回执。桌面修复候选 `5e5de2b0df46…` 使用同一份 Service 运行时，依次点击「Web发送等待」「桌面调用链」「Web发送等待」后，在 413、155、86 ms 收到当前子页的绘制回执并解除遮罩。此组时间来自私有诊断副本。修复包使用同一已验证 Native 归档生成，验证范围为隔离安装与子详情读取，安装向导和原安装的替换另行验证。

同日在隔离安装中对照 `5e5de2b0df46…` 与 `ff75467630ca…`。打开「Web发送等待」后连续点击同一摘要项三次，原生激活从 4 次降至 1 次，修复版子 Renderer 的 170 次动画帧取样中，正文可见、展开组和阅读位置稳定。「客户端发送耗时分析」的同一已完成回复 Fork 从 HTTP 409 变为 200，SQLite 新分支切点为 556。该主会话的上下文估算从 HTTP 503 恢复，界面显示约 34K／265.6K。「Shell并发槽检查（分支）（分支）」的已保存样本显示约 118.9K／256K。验证使用正式构建字节及单独加入只读观测和交互驱动的安装副本。

在同一候选中向 Shell 分支发送受控输入，将本机 Provider 挂起在首字前。发送至 Provider 接到请求为 18.65 秒，Provider 收到请求至两处桌面统计均显示 `121954／262144` 为 6.66 秒，其中本轮估算 HTTP 请求为 6.50 秒。随后放行首字，SQLite 核对原 Run 已完成并保存一条回复。该窗口采用未声明模型容量时的 256K 本地呈现值。另核对从旧回复创建的新分支，原轮含内部压缩回复，所选历史未形成可继承的完整轮次统计，该分支仍显示未知。

2026-11-30，Windows x64 在 `38eb928bf` 加修复工作树上构建了 Electron 44.3.0、Node 24.20.0 的桌面候选和离线 `.exe`。同一 Native 归档的验证安装器使用独立 Windows 登记、快捷方式和仓库 `dist` 下的私有安装目录。实窗观察到安装完成页、首次启动首屏、原生前门／Main／renderer／配套 Service，以及正常退出后本次所属进程结束。受控本地模型先返回 404，桌面显示原失败，同会话再次提交后显示完整回复。冷重开从侧栏打开原会话，两条用户消息、失败和成功回复各保留一份，成功请求未重放。

卸载复测发现 Electron 的 ASAR 虚拟读取会在库存扫描时占用自己的 `default_app.asar`。Windows Native 的替换和卸载复用[物理文件读取](../../../apps/service/src/asset-file-hash.ts)覆盖整个原删除事务。用同一候选重新发布验证安装器后，实际卸载退出 0，移除程序、登记和两处快捷方式，Core SQLite、桌面私有数据库和配置的摘要一致。完整向导流程、仓库外干净账户、真实跨代码升级和签名仍各自验证。[卸载实现](../../../scripts/release/windows-native-install.ts)

同日从优化后的候选重建离线包并校验摘要。验证安装器的静默安装退出 0，创建独立登记和两处快捷方式。实际由安装后的 `Kite.exe` 冷启动，侧栏会话从加载状态切到原失败、恢复请求及成功回复，输入区正常可用。Ctrl+Q 后核对该安装下的 Main、renderer 和配套 Service 均退出。静默卸载再次退出 0，移除验证登记和快捷方式，保留 Core SQLite、桌面私有数据库及配置原字节，并核对正式安装登记。

正式安装在首次启动后留下 Crashpad 的 `electron/debug.log`，后续启动因此在原生前门提前退出。修复后的 Windows 桌面启动忽略普通附加文件，继续核对声明的依赖并拒绝会影响运行时解析的条目。原生前门先清除继承的 Chromium 日志和 Crashpad 环境。隐藏启动时，前门接收有限的启动错误与界面已显示回执，并在桌面接管前显示已确认的失败原因。正常窗口接管后的启动反馈由应用内的启动页负责。[启动问题取舍](../../../.agents/notes/implemented/bug-fix/2026-11-30-native-desktop-startup.md)

同日本机使用修复安装包完成隔离更新和正式安装目录更新。隔离候选保留故障中的 `debug.log` 和一份普通附加文件，在继承无效 Crashpad 管道时进入主界面。分别暂移 Electron 必要资源和替换 HTML 入口，实际显示“缺少启动所需的文件”和“运行文件与安装包不一致”，两类错误均可确认关闭，原测试文件随后恢复。正式安装更新退出 0，核对更新前后 Profile 文件摘要一致，再由 `Kite.exe` 启动到主界面。macOS 启动变更通过模拟平台的路径回归，实机结果仍待验证。

桌面 Service 由 Bun 构建为 Node 目标，保留的模块导入和 `require` 由 `terminal/code/package.json` 的私有映射解析。映射目标都是制品中的相对路径，拆分文件可共享同一个模块。构建验证引用和目标文件，搬迁用例从仓库外加载共享模块。 [桌面模块构建](../../../scripts/release/desktop-runtime.ts) · [搬迁用例](../../../tests/isolated/unified-agent/windows-desktop-runtime.test.ts)

Windows x64 桌面制品由同次构建封装 Service 和 Runner V7。包内 Shell 清单固定原生 Runner 及 Git Bash 所需辅助文件。Git Bash 使用本机完整安装，PowerShell 使用本机已核实的 PowerShell 7 或系统自带的 Windows PowerShell 5.1。进程边界、权限和证据见 [Windows Shell 沙箱](../../../docs/active/windows-shell-sandbox.md)。

当前用户首装默认使用 Windows 用户程序目录，通常为 `%LOCALAPPDATA%\Programs\Kite`。默认位置计算允许 `Programs` 尚未创建，由实际安装在确认后创建目录。后续打包引擎和版本化目录切换见 [Windows 桌面发行制品方案](../../../docs/plans/windows-desktop-packaging.md)。

2026-11-25 在 Windows x64 使用独立标识的验证安装器，从没有 `Programs` 和 `.kite-code` 的隔离用户目录完成默认安装。核对了位置页和确认页、完成页、应用登记、`Kite.exe` 文件属性及两处快捷方式。首次启动显示 Kite 窗口并创建 `.kite-code`，卸载移除了登记和快捷方式，保留了 `.kite-code`。

安装器先核对内嵌归档和脚本摘要，再将清单绑定的 Electron 文件流式解出到私有暂存目录，逐一校验并固定原文件后以 Node 运行安装脚本。候选在目标盘的私有暂存目录解包和验证，通过同卷移动发布。已有相同候选时复核并复用。[Win32 安装窗口](../../../scripts/release/windows-setup/location-dialog.cc)用准备、校验、写入、移除和收尾对应的进度区间显示总进度。区间内由实际计数推进，字节、文件或条目数单独显示。等待或重试保留已达到的进度。应用登记、快捷方式及清理处理完毕后，直接切换到结果页，隐藏百分比和进度条。构建需要 MSVC x64 Build Tools、Git for Windows、Bun 和 [Zstandard 1.5.7 发布源归档](https://github.com/facebook/zstd/releases/tag/v1.5.7)。构建脚本核对解码器源归档摘要。

Windows 解包前会按大小写不敏感的路径核对归档清单，拒绝同一个路径既声明为文件又用作另一项目的父目录。安装登记切换、清理顺序和故障诊断的后续设计见 [Windows 安装流程与恢复提案](../../../.agents/notes/proposed/architecture/2026-11-25-windows-desktop-setup-flow.md)。

安装失败时，向导在 `%LOCALAPPDATA%` 下创建独立的私有 `KiteSetupLog-{标识}\install.log`，主位置不可用时尝试用户临时目录。记录安装位置、时间、候选标识、步骤和实际文件计数、失败及回收结果，以及能取得的 Win32 操作和错误码。子进程只交付受校验的阶段、计数和固定诊断代码，日志与本次暂存文件分别保存。

2026-11-25 用关闭长路径 manifest 声明的 Bun 验证同一 696 文件归档。原写入器写入 1 个文件后触发 `windows_path_security_denied` 并回收。修复后写完 696 个文件，通过候选完整校验并清理暂存树。

同日用验证安装器在第 387 个文件写入后注入失败，实际观察到回收阶段、失败结果页和「打开安装日志」。日志记录了 387 / 696、注入的 Win32 错误码及回收结果。记事本能打开日志，关闭安装器后日志仍在。

在仓库根目录运行以下命令，构建桌面专用制品，核对清单并生成 Windows x64 离线安装包。

```powershell
bun run release:windows-setup
```

命令从已安装的 MSVC x64 Build Tools 准备编译环境，并在 `dist/windows-setup/` 下自动创建带时间戳的新目录，输出 `KiteDesktopSetup.exe`、SHA-256 文件和 Native 归档。打包时检查工作区模块的静态 `import.meta.resolve` 引用，并在生成归档前用随包 Node 运行 [Service 上下文计算自检](../../service/src/context-projection-worker.ts)。若出现 `desktop_context_worker_failed`，检查产物内模块映射、分词器和 Worker 两条队列。

本机和 CI 均由同一构建入口准备 Zstandard 1.5.7 源码归档。每次构建都会按固定 SHA-256 校验 `.cache/desktop-win-x64-setup/zstd-1.5.7.tar.gz`。缓存缺失或校验不符时，从 Zstandard 的 GitHub 发行页下载，校验通过后写入缓存。离线构建可以复用已校验的缓存，或用 `--zstd-archive <路径>` 指定同一归档。显式指定的归档缺失或校验不符时，构建直接报错。 [归档准备入口](../../../scripts/release/windows-setup/zstd-source.ts)

源码构建使用 Windows PowerShell 5.1。构建入口向 Windows 查询系统目录以定位 `powershell.exe`，并为构建子进程设置实际的 `SystemRoot` 和 `windir`。运行离线安装包时，安装向导使用包内运行时。 [构建入口](../../../scripts/release/windows-setup/package.ts)

Bun 和 Electron 优先使用 `.cache/desktop-win-x64-setup/inputs/` 下的私有构建输入。Bun 路径为 `bun-<当前 Bun 版本>/bin/bun.exe`，Electron 路径为 `electron-<仓库固定的 Electron 版本>/dist`。缺少对应缓存时，构建将当前 Bun 和项目安装的 Electron 写入本次输出目录下的私有暂存区，再通过原权限与完整性校验。显式提供的 `--bun`、`--electron` 和已准备的缓存直接接受原校验。构建完成后按写入清单回收暂存区。

2026-12-15 在 Windows x64 从安装器提取并逐字节核对内嵌归档，使用解包后的 Electron 和配套 Service、隔离配置及桌面统计读取链路验证。Ollama `qwen3.5:9b-mlx` 在测试阈值 12,000 下自动压缩一次，本地同口径计数从 12,884 降至 8,752。后续回复保留前轮测试代号，冷启动后仍为同一压缩记录，桌面读数为 9,892 / 262,144。受控模型另核对后续请求使用摘要且不再发送被替换的长正文。开发与生产验证进程分别模拟模块解析失败，均报告 `context_worker_observation_failed`。本轮未覆盖安装向导、原位升级及窗口绘制。

刚安装依赖且 Electron 的 Windows 运行时尚未下载时，构建使用 PATH 上的 Node.js 运行锁定 Electron 包的安装脚本，再准备私有副本。

需要分别运行构建和安装器步骤时，使用以下命令。

```powershell
bun run release:build --product native --desktop-only true --directory <native-directory> --archive <native.tar.zst>
.\scripts\release\windows-setup\build.ps1 -Archive <native.tar.zst> -Sha256 <SHA256> -ZstdArchive <zstd-1.5.7.tar.gz> -OutFile <KiteDesktopSetup.exe>
```

安装窗口通过当前用户的安装登记和旧开始菜单快捷方式识别已安装位置。发现已有安装时沿用所选目录。带 `client` 子目录的旧安装和桌面专用安装在核实旧程序树后准备新版，确认新版发布后移除旧树。更早直接安装在所选目录的版本先验证新归档，再清理旧文件并创建新版目录。新安装支持编辑路径或浏览磁盘。目录选择沿[原目录决定](../../../.agents/notes/implemented/feature/2026-11-11-windows-setup-location.md)，当前布局归[桌面专用包决定](../../../.agents/notes/implemented/feature/2026-11-12-windows-desktop-only-installer.md)。

安装和更新完成后，安装器为当前用户登记 Kite。小型 GUI 启动器位于所选目录的 `Kite.exe`，开始菜单和可选的桌面快捷方式均指向它。启动器以无窗口方式调用已安装的前门，Electron 启动时清理继承的 Crashpad 和日志环境。卸载先将安装时绑定的 Electron 文件核对后复制到私有暂存目录，使用这里的 Node 进程检查原身份并移除安装树，退出后回收其暂存文件。候选使用锁或 Windows 文件共享冲突使卸载短暂等待。占用持续时，界面提供退出应用提示和重试／取消。子进程交付固定阶段、成功回执和错误码。仅卸载所有者可以清理旧版已识别的 Crashpad 注册日志。卸载移除快捷方式和 Windows 登记，Profile 保留在安装目录外。 [桌面专用包决定](../../../.agents/notes/implemented/feature/2026-11-12-windows-desktop-only-installer.md)

显示卸载完成前，卸载器将原启动器移到同卷私有目录并启动清理进程。清理进程在卸载窗口关闭、原进程退出后移除该文件。原路径可用于下一次安装。

首次安装依次显示欢迎、安装位置、快捷方式、确认安装、进度和结果。确认安装页显示路径、快捷方式和安装范围，确认后开始写入。在选项页之间返回时保留路径与勾选状态，目录使用失败时返回安装位置。目录页的应用文件大小来自候选归档，可用空间取自目标目录或最近的现有上级目录。更新直接显示确认页，以文本展示检测到的安装目录。已核实的同一新格式安装沿原目录更新，首轮支持范围见 [Windows 桌面发行制品方案](../../../docs/plans/windows-desktop-packaging.md)。更新仅调整仍存在的 Kite 桌面快捷方式，已移除的快捷方式保持缺失。暂存回收开始后，进度页更新当前操作并保留已经达到的总进度。安装和更新完成后，只有勾选「立即打开 Kite」并点击「完成」才启动桌面应用。

安装、更新和卸载共用[向导显示代码](../../../scripts/release/windows-setup/location-dialog.cc)。确认和进度页在标题区显示磨砂黑底圆角 Kite 图标，欢迎和完成页将同一[图标](../app-icon.ico)放大并放在左侧。安装程序和维护启动器使用相同的 Windows 图标资源。

Windows 桌面候选在生成文件清单前，将窗口使用的同一份 ICO 嵌入桌面启动器和桌面 Electron 副本的主图标资源。首次安装会将带图标的启动器复制到稳定的 `bin/kite-desktop.exe`。就地更新保留首次安装的启动器，只随候选切换 Electron 子进程的图标。构建输入中的 Electron 与独立 Terminal 运行时保持各自的图标资源。[图标写入](../../../scripts/release/windows-executable-icon.ts)

2026-12-07 在 Windows x64 构建离线安装包，将同一候选 `cdbb4d616230…` 的归档通过正式 Native 安装命令装入独立目录，再由稳定入口零参数启动。任务管理器中，新进程组从启动时的 2 个进程增至 10 个，进程组及展开后的 9 个 Electron 进程和启动器都显示 Kite 图标。用 Windows 资源 API 提取两个已安装 EXE 的主图标组，8 种尺寸均与窗口 ICO 逐字节一致。本次验证覆盖初装和进程展示。

2026-11-25 在 Windows x64 隔离验证中，首装从确认页返回快捷方式页，再次确认时目录和勾选状态一致，确认前未发布或登记。使用两个不同归档验证更新。新版写入中断时观察到回收进度和失败结果页，旧登记和活动候选保持原值；随后成功更新，核对新入口登记和旧树移除，再卸载验证制品。

2026-11-25 在 Windows x64、150% 显示缩放下，用独立登记的验证安装包依次完成首次安装、原目录更新和卸载。核对欢迎、选项、确认、实际进度和完成页面的图标，并确认卸载清除了验证登记和快捷方式。生产安装包和验证安装包使用同一份已校验的 Native 归档。

Windows Native 发布后，空解包暂存目录和写入安装标记、版本选择所用的暂存目录，在为删除取得原文件句柄时遇到已确认的共享冲突，会在同一次操作内保留安装选择锁，每隔至多 350 毫秒重试，等待上限为 5.5 秒。删除已开始、获取时的句柄关闭未知或另有安装错误时，继续按原错误路径处理。安装其余步骤成功但暂存清理获取超时，安装向导提示关闭占用程序，并在原目录提供「重试」和「取消」。成功重试后才继续登记和创建快捷方式。取舍见 [Windows 暂存清理决定](../../../.agents/notes/implemented/bug-fix/2026-11-15-windows-setup-scratch-retry.md)。

Windows 受管安装解包时，同名普通文件只在本次私有暂存目录内替换。新文件先写入并刷盘，由同卷替换发布到暂存目标，再通过完整候选验证。解包写入或候选验证失败时，安装器用已记录的文件身份和有限清单尝试回收暂存树。回收前核对对象身份和库存，无法确认归属或句柄关闭结果时保留该树。向导用与完成页一致的结果页显示原错误代码、回收结果，以及未确认回收时的回收错误代码。取舍见 [安装失败回收决定](../../../.agents/notes/implemented/bug-fix/2026-11-25-windows-setup-write-recovery.md)。

2026-11-25 在 Windows x64 用空用户目录和仅 Windows 系统目录的进程 PATH 实跑验证向导。同名普通文件替换后安装、登记和快捷方式创建均成功。单独的故障制品在第 387 个文件写入后停止，暂存目录清除后进入失败结果页。目标为外部文件的硬链接时，失败结果页显示写入与回收错误代码，外部文件字节未变。两个失败场景均未发布或登记应用，实测归档为本机 694 文件样本。

2026-11-15 Windows x64 使用同一已校验归档构建生产安装器与独立登记的验证安装器。在两个全新目录驱动验证向导并用真实 Windows 句柄阻止解包暂存目录删除。短时场景在写入 `active` 后继续占用约 1.7 秒，释放后自动清理并进入登记阶段。持续场景约 5.6 秒后显示「重试／取消」，关闭句柄后在同一向导重试成功。两次均核对完成页隐藏进度条、当前用户登记指向对应安装目录，以及开始菜单和桌面快捷方式均指向该目录的 `Kite Desktop.exe`，并通过验证卸载器移除登记及快捷方式。本机操作记录在 `dist/windows-setup-cleanup-retry-20261115`，覆盖首次安装的暂存占用与恢复。

2026-11-12 Windows x64 隔离验证包使用独立安装登记。验证日志记录了安装解包、校验 645 个文件、写入和发布，以及文件占用时等待、释放后重新核验并移除 717 个条目。随后在原路径重新安装并卸载，验证登记已清理。桌面锁屏期间只核对了安装完成页的控件文本，仍需在解锁后观察窗口的完整阶段切换。

2026-11-13 在 Windows x64 使用独立登记实跑首装、原目录更新和卸载。核对了首装选项、更新确认、更新取消、安装与卸载进度和完成页。更新后开始菜单入口可查，手动移除的桌面快捷方式保持缺失。截图验证包在实际计数出现时短暂停留，拍到校验 189 / 645 个文件，以及应用文件被占用、释放后移除 717 / 717 个条目。卸载完成后核对了独立登记、快捷方式和启动器的移除。本机截图在 `dist/windows-setup-ui-20261113/screenshots`。

同日换用分步向导后，另核对欢迎、安装位置、快捷方式、返回保留选择、更新确认与取消。隔离制品实跑首装和卸载，截图捕获校验 181 / 645 个文件与移除 439 / 717 个条目，随后均进入各自的完成页。新布局的本机截图在 `dist/windows-setup-wizard-20261113/screenshots`。

进度条改为按当前操作计量后，在 Windows x64 隔离制品重跑首装和卸载。校验 181 / 645、写入 41 / 647、移除 480 / 717 时的条形分别约为 28%、6%、67%。校验计数来自清单中的文件，写入计数另含两份清单文件，文件经刷盘和关闭才计入。持有共享使用权时显示等待，释放后恢复并进入卸载完成页。截图位于 `dist/windows-setup-progress-20261113/screenshots`，隔离截图包延长了真实进度的停留时间。

改用总进度后，同日在 Windows x64 隔离制品重跑。首装依次捕获校验 40%、写入 75%、登记与快捷方式配置 95%、完成 100%。卸载在文件占用时保持 10%，释放后实际移除 437 / 717 时为 62%，收尾为 98%，完成为 100%。关闭完成页后核对独立登记、活动候选、启动器和快捷方式已移除。截图位于 `dist/windows-setup-overall-20261113/screenshots`，截图包只延长真实阶段和计数的停留时间。

移除完成页进度后，同日在 Windows x64 隔离包重跑安装和卸载。分别观察到 95% 登记及 98% 卸载收尾直接切换到结果页，结果页的截图和控件树均无进度条或百分比。截图位于 `dist/windows-setup-result-20261113/screenshots`。

2026-11-12 Windows x64 本机构建生成 220,193,792 字节的桌面安装 EXE，SHA-256 为 `c756c300fd05e11e27b41bec34297f12e0e3c736c696dc9a80f93c66734cf75f`。候选 `8fd91a51896815438e9fb6183ab9d738f0fe1c49ba90a3da07a7fc7881b6629e` 由正式校验器核对包内 Service 与 Runner V7。使用同一归档生成独立安装登记的验证安装器，测试路径位于仓库外。EXE 使用本地生产配置构建，签名与公开发布资格仍按正式发布门禁核验。

同一候选在两个独立 Profile 启动真实桌面窗口。无 Git 的 PowerShell 组实际观察发送、工具运行、人工批准与拒绝、原 Job 停止以及下一条命令恢复。确认外部写入和联网分别在授权后才产生效果。完整 Git Bash 组实际运行中文管道和工作树查询。两组都从窗口菜单正常退出，核实原 Main 与 Service 死亡并冷读持久终态。卸载移除测试登记、启动器和快捷方式，保留两个测试 Profile，正式安装登记与快捷方式摘要一致。原生权限矩阵归 [Windows Shell 沙箱](../../../docs/active/windows-shell-sandbox.md)。本机原始证据已缺失。

2026-11-12 集成终端 Shell 的本地未签名候选 `0ca18542297ec2b3d344d8ed9d96afabe9dcd292140bd8904bab8000bb44627e` 通过正式制品校验器。Windows x64 安装 EXE 为 220,323,328 字节，SHA-256 为 `585f3e1d4044bb12338f747bfb8f1801ff0558b7b974ff5b8f95418990e14bf8`。同一归档的验证安装器使用独立安装登记与 Profile。设置行为与窗口验证归 [Desktop owner](conversation.md#windows-集成终端-shell)。

## Windows managed Native 当前实现

正式 Main 的数据权限异常与用户明确发起的备份／定点修复归 [Desktop 权限恢复 owner](input-and-startup.md#windows-数据权限预检与恢复)。它位于原可信候选准入之后、Service／SQLite 之前，保留正常私有 ACL、独立使用权与原数据完整性拒绝；不更改安装包 ACL 或创建链。后端和隔离 Main 回归不替代本节完整 installed 窗口／维护资格。

2026-10-17 范围审查的完整 Native候选为 `bc08c49a12bc7c767cd4fb6f68e7e08755dc46721ed8ea771549efadd5bdb2d2`，inner 为 Terminal `e9046c4e26d627ba99875131733a19d16545f71f45c8723af25a37ba88bc6e0a`。官方 Electron 输入73份原文件在 build 前后逐项保持。原整链 r20 中，A/B 两个实际窗口均读取原完整历史、实际 exit0、Main/Service dead、Job0/未Terminate、strict Close 和双 EX；第三次回退 A 时触发原45秒 UIA截止，基础120秒和维护180秒均未扩大。第三冷窗口、恢复后窗口与 installed Native维护没有通过证据，不能以两个窗口或 Node探针授完整资格。

随后只补 bundled 原 manifest 许可来源的 r23 构建及完整校验候选为 `a7f3f3f24136de32437e2b3012d8c82e9de162904f2af06bbeaee7ce6ed61e97`，inner 为 Terminal `9f594260a611c2c5742785daa46cf7a681711fadcce7f5885e5f340e073c7025`。官方73份输入原哈希保持；当前 r23 没有第三冷窗口或维护恢复通过证据，原失败与门禁继续保留。

[Windows installer](../../../scripts/release/windows-native-install.ts)复用明确 archive/prefix 的用户入口。完整布局的 format=2 marker 固定 `kite.exe`、`kite-tui.exe`、`kite-desktop.exe` 和 `native-verifier.mjs`，桌面专用布局固定后两项。`bin/runtime-candidate` 绑定首装候选下的 Electron。完整布局同运行时更新和回退切换 current/previous，运行中的实例继续持原外层和内层使用权。两个 use 键分别为候选 ID 与 `SHA256(ID + NUL + "terminal")`，均位于 prefix 外同一私有协调 namespace。

新 Native 构建将验证脚本、Electron 文件库存和 SHA 固定进 C 前门。验证器用首装候选的 Electron Node 启动，当前活动候选的窗口、CLI/TUI 和配套 Service 使用该活动候选的 Electron。原生 Main 验证 C 创建的真实验证器和验证器创建的真实 Main 两份证书。旧安装使用原版校验器的清单和映像身份。桌面 Setup 可以验证旧安装后以新布局替换，保留同一用户的 Profile。 [旧共享校验器决定](../../../.agents/notes/implemented/simplification/2026-11-11-shared-windows-verifier.md)

Windows release build 由 Bun 生成固定的 Node 验证脚本和静态 C 前门，经明确的构建端口提供给 Desktop builder。源 Terminal 与 Electron 完整原文件 pin 覆盖复制和所有构建 await；Windows 拒绝 links，以私有原 HANDLE 创建／写入／flush，并核全部文件、空目录及实际 SQLite 引擎。Terminal 的 v1 文件库存不记录空目录，[构建复制入口](../scripts/build-native.ts)在私有文件复制后，按已封存的 Worktree 三文件闭包重建准确空 hooks 目录，再交原 verifier；[复制回归](../test/isolated/native-terminal-copy.test.ts)直接调用同一入口，并用真实完整性校验验证缺目录拒绝、重建后摘要一致和非空 hooks 拒绝，Windows 安全 API 替身不授原生构建资格。新副本的 Electron EXE/DLL 使用 APPDIR/System32 静态 import 搜索，C 前门使用 System32。构建新副本时可将严格受限的 RVA v2 delay imports 转为普通 imports，包含实际 GUI Electron；最终仍必须无 delay directory，未知形状、bound／unload、PE不完整或不合格 loader 字段拒绝。Electron 仅另接受准确系统 basename `winspool.drv`／`bthprops.cpl`，不允许任意DRV/CPL、路径或 console 模式豁免。旧 Bun 可执行验证器及其私有编译属于原候选机制。原 publisher 文件不修改，SHA 仍只提供完整性。 [Windows 构建端口](../../../scripts/release/windows-native-build.ts) · [Terminal owner](../../cli/docs/terminal-release.md#windows-managed-terminal-当前实现)

2026-10-17，本机实际 Electron44.3.0 的52组 delay imports 经有界转换后，完整分发内7个EXE/DLL均通过原最终门禁。[真实运行回归](../../../tests/isolated/unified-agent/windows-native-runtime.test.ts)将其复制到新私有输入、保持原分发完整SHA不变，转换副本在空PATH、cwd伪造 `ffmpeg.dll`／`dbghelp.dll`／`USERENV.dll`／`WINSPOOL.DRV`／`bthprops.cpl` 下实际返回准确版本，独立 `node:sqlite` 探针通过；这是运行时与引擎资格，不代替完整 Native 包、可信创建链、Main/Service窗口或安装维护验收。提前加载会让缺失可选系统模块／符号在启动时失败，其他Windows变体仍须实际验证。

同日实际构建并完整验证Native候选 `2f48062728567c921031fd59d031cb5508c94fd4fb648927c7dff243e18f7230`（99个outer清单文件），准确inner为Terminal候选 `5d46e164e8828f78e4cbe7f2cf6d9e26f694c9a472fd59a92953c788c3733261`。使用已安装Electron的72个原始文件创建同字节私有输入，原分发SHA不变；实际MSVC／renderer／四前门及compiled verifier生成完成。公开Native smoke成功，返回 `closure:true`、`electronVersionProbe:true`、`node:sqlite`3.53.4及 `mainLifecycleQualified:false`。实际归档322,733,021字节，SHA256为 `83242758a348a10e33a01cd853b97cc7c3f0e63ddbf6b19612ad1682a800ad5e`，已独立重算。

原完整安装调用者在pack阶段从81.836秒至530.214秒，随后按原120秒基础门禁报 `windows_native_qualification_deadline`；未进入unpack／install／UIA／维护。保留失败私有根与phase记录，不将完整build／smoke／pack当窗口和安装成功，原180秒维护、窗口／命令期限及真实创建链要求均未放宽。

原对象/Node配套修正后，再次实际构建并全量验证新Native `3475591a7e390500999efd7b88fa19e61523d5d6b22f054113911f2404b4407e`（99个outer文件），准确inner为Terminal `16a4041941db8870d828a492adbf6dce37d51704ae18618e7803d613d2687050`。包内Main核实包含原owner借用、准确固定argv、detached Service和原启动/清理错误同时保留。公开smoke再次成功，Electron44.3.0/独立SQLite3.53.4、closure/version为true，仍明确 `mainLifecycleQualified:false`。新实际归档322,733,688字节，SHA256 `097a2baf427b227d731ba2357b75bc788a8d54d5b59b9f998b90d7380ffde998`，已独立重算并核clone manifest身份/sidecar。

新完整调用者仍失败：pack从51.056秒到399.228秒，399.230秒按原120秒门禁拒绝，未进入unpack/install/UIA/维护。该次与整组回归并行，耗时只说明实际这次调用，不能当独立性能基准；资格也不因并行负载豁免。失败根和原阶段记录保留，无正式窗口启动或模型调用，Windows完整安装/窗口/维护资格继续未取得。

已安装 `kite-desktop.exe` 先由 C 清除运行时环境注入并固定实际启动文件。[验证器](../../../scripts/release/entrypoints/windows-native-verifier.ts)取得当前完整的外层和内层文件 pin 与双 SH 后才创建桌面进程。C 用实际创建的验证器 HANDLE 出具第一份私有证书，验证器用实际创建的桌面进程 HANDLE 出具第二份。[Main 原生端口](../native/windows-access/README.md)在 BrowserWindow、Profile、UI SQLite 和 Service 前分别核对真实管道 server/client PID、原 FILETIME 与固定映像，并取得自己的完整文件 pin 和双 SH。Service 再取得独立使用权。缺交接、伪造 parent、漂移或错误证书继续拒绝。

历史 Windows 改写和重命名反例确立了祖先 pin 的 `FILE_TRAVERSE`、普通候选文件 pin 的 `GENERIC_READ` 及区域锁必要的只读权。Main 配套启动通过可信装配端口借用自身已接纳的原生 owner，绑定候选 root、digest、Service 入口、实际 Electron 可执行文件和 build。复制、伪造或已关闭的 owner 拒绝。实际子进程退出未确认时 Main 保留所有权，Service 独立完成原候选准入。 [原生 owner](../native/windows-access/README.md)

Node 适配器从可信装配接收实际 Electron 可执行文件及已准入的 Service 入口。Windows 创建配套进程时保留私有 stdin 和双输出，Main 异常退出时通过 EOF 触发原 Service 清理。2026-10-17 的迁移前原生 owner、Main 借用及 Node 参数测试共 11 项和 74 条断言通过，涵盖真实 Electron/Node-API、父进程异常退出、清理期间 EX 仍 busy、子进程自然退出、UI 锁归属和退出未知的借用反例。新版 Electron Node 配套进程仍待原机完整验证。 [Node 适配器](../electron/node-process.ts) · [历史测试](../test/isolated/node-process.test.ts) · [原对象决定](../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-original-object-sharing.md)

Windows 登记后的独立 Terminal CLI/TUI 转发到 Native 稳定 C 前门。双 prefix SH 内核原 nonce、完整候选和原 ID；内部 expected-candidate 只收窄选择。Native 自身准入若已合法切 B，明确返回 `cli_registration_changed`，不会将已核 A 的证据用于 B；接纳 A 后释放 selection，仍允许正常升级。普通任务与 `kite.exe maintenance` 随该候选进入原业务／离线维护，未增加 journal 自动决定、模型调用或数据回退。

rollback 在发布前完整预检仍由原 nonce 持有的 Terminal；正常 Terminal 卸载后的历史登记不重建旧前门。Native uninstall 取得全部 outer/inner EX 和完整树 DELETE owner，复用 genuine removal 验证，原 nonce CAS 撤销外部前向登记，再逐原对象删除并确认根消失；Profile、配置、项目和独立备份不进入删除输入。opaque transfer／关闭未知保留本调用完整锁组与原资源，所有文件确认关闭后才释放使用权。归档私有 scratch 也只以完整库存的原 DELETE owner 清理。

本机现有Windows有限证据覆盖真实私有ACL下的归档／安装控制、原关闭未知、实际MSVC前门、Bun及上述Electron引擎探针；完整Native包、pipe、Main／Service窗口和installed维护恢复仍按各自实际结果判断，不将有限夹具升级为整链资格。未dispatch hosted Actions。raw `release:native launch --directory` 的 Windows 限制保持，正式 Windows 入口是已安装的稳定前门；desktop 前门当前只接受无附加用户参数的启动。完整用户链必须在 Windows 核普通任务／历史、A→B→A、维护新 Store 原完整结果冷读零重放、准确退出、双 EX 及卸载保数据，才能关闭该平台能力。

[Windows 安装正式调用者](../../../tests/fixtures/unified-agent/windows-native-installation.qualification.ts)现已接入 release-candidate 的 Windows build／verify／smoke 后；[现行 CI 守卫](../../../scripts/check-unified-workspaces.ts)拒绝缺失、错平台、忽略错误、命令替代及前置顺序错误。该 caller 以同一个已核候选归档／解包并删除自己的构建副本，零参数启动稳定 `kite-desktop.exe`，由系统 [UIAutomation driver](../../../tests/fixtures/unified-agent/windows-native-uia.ts)操作实际会话输入、提交和完整回复。退出沿已核实的前台主窗口按 F10 和下方向键打开「应用菜单」，在原进程的原生菜单中展开「文件」后选择「退出」。窗口关闭只隐藏，不能代替退出。

验收源码保基础安装120秒、driver45秒、窗口／操作10秒和独立维护180秒预算。A任务完成后运行中选择同代码合成版本B，原A Main／Service与双SH继续固定；退出后冷启动B、rollback再冷启动A。全部原进程退出、两候选双EX可取得后，从 installed `kite.exe maintenance` backup／inspect／restore／status 恢复新Store，第四个新窗口冷读原完整结果；准确原Command／Run／Execution、sealed输出和Provider恰1独立核对，最后唯一卸载保Core／Native DB／config原字节。该B只改变未发布见证manifest，不计真实跨代码兼容。

进程证据来自本次创建前原Job及成员原HANDLE／FILETIME／实际映像，PPID仅用于在已证成员中定位Main与Service；正常退出另要求 `terminationRequested=false`，防止fixture强制终止掩盖产品收尾失败。MCP公共v3语法保持原投影。源码／本机控制流通过不证明Windows UIA树、菜单、嵌套Job、两跳证书或维护正向运行；完整caller尚未在Windows执行，平台与阶段门禁继续保留。取舍与验收依赖见[Windows调用者提案](../../../.agents/notes/proposed/testing/2026-10-10-windows-native-installed-caller.md)，实际有限证据见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10windows-native-正式安装版本切换与维护调用者源码)。

Windows 注册 CLI/TUI 另由 [完整 installed TUI caller](../../../tests/fixtures/unified-agent/windows-installed-tui.qualification.ts)消费准确 Terminal／Native 候选：同一个独立稳定 `kite-tui.exe` 先用 Terminal，再用登记后的 Native 双层闭包；实际键盘任务、全文／思考、导出、准确取消、草稿及冷读零重放，正常退出须原 Job 未 Terminate／完整 EOF／Job0／双 EX，撤登记和最终卸载保原数据。此调用者已接 release job，但 Windows 实际运行尚未取得，按用户安排交后续 Actions；它不把窗口、真正跨代码切换、Shell／RSS 或阶段资格记为通过。完整合同及预算归 [Terminal owner](../../cli/docs/terminal-release.md#windows-installed-tui-正式调用者)。

历史安装调用者使用显式 `--predecessor=<absolute-original-native>` 真代码分支，由[统一入口](../../../tests/fixtures/unified-agent/windows-cross-version.qualification.ts)调用固定 `4a4c0e440b2098e5b4ec58c5831452773b39228f` 原源码自己的两类 builder。11项锁输入沿[Terminal 输入守卫](../../cli/docs/terminal-release.md#验证边界)核原字节相同或已审查的完整 raw 配对；两份迁移 SQL 仍逐字相同，另核固定 checksum；原两版 `0.1.0`、clean source、不同 commit／candidate／实际 Agent SHA 均独立核对。这是 Windows 独立调用者仍使用的旧基线，只覆盖其0001／0002迁移与DB9；当前完整 Core 0001–0006 迁移的往返兼容资格尚未取得，不能沿用 POSIX 当前固定前驱的结论。原837输入与历史SHA仍保独立legacy守卫，不计DB9旧writer拒绝或已发布predecessor资格。

真分支从零参数稳定 `kite-desktop.exe` 完成 A任务／A原Main与Service alive、双SH时选B／B冷读并明确新任务／回退A冷读B并明确第三任务／最终B冷读全部原历史四窗口，后继真实Provider请求必须含此前完整正文，冷读游标／Provider保持。普通完整短结果与sealed描述符按实际存储分别核原身份／正文／bytes／hash，不要求短正文必须有sealed引用；三任务为完整固定短正文，不授350KiB或17MiB窗口展示资格。四窗原owner自然退出／未Terminate和双EX后，B installed CLI按原backup／inspect／restore新Store／status链执行，再从B第五冷窗口核全部原Command／Run／Execution及结果／出处，Provider恰3；最终只卸载一次并保Core／Native DB／config原字节。显式基础420秒、各独立UIA driver45秒／launch与页面及退出10秒、维护180秒／CLI30秒，取统一绝对期限的更小值，默认120秒／180秒及原95条断言保持。原生Windows整链尚未执行，资格保留；与Terminal共享物化、mandatory CI及真实输入边界归[Terminal owner](../../cli/docs/terminal-release.md#windows-真实代码升级与冷回退调用者)，准确本机修正与证据归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11windows-真实代码升级与冷回退正式调用者)。

## 完整身份与生命周期

[Native verifier](../../service/src/native-runtime-assets.ts)核 outer 的准确普通文件、目录及受限相对框架链接，并独立完整核 inner Terminal。tar 只存普通字节和封闭链接声明；拒绝 traversal、真实 tar links、重复/PAX 冲突、外部 hardlink、篡改及未声明条目，物化后重新核两层。目录中的 Electron 空 locale 也必须在准确清单内。

普通文件的 SHA 沿[Service 只读 leaf](../../service/src/asset-file-hash.ts)核完整内容。通过原大小检查且不超过 64 KiB 的文件保留 `readFileSync`；较大文件逐块读至 EOF，每次完整核验按需分配并复用一个 1 MiB buffer。Main 的同步 `noAsar` 范围继续核物理 archive；初次核验、原双 SH 后复核与 Service 自有准入全部保持。分块内容及两层末字节拒绝由[原 Node-safe 完整测试](../../service/test/isolated/native-runtime-assets.test.ts)核对，实际首屏失败、读取对照与窗口／完整默认资格归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通启动完整回归与制品读取)。

Electron Main 持有 outer/inner 两个 SH。POSIX 辅助进程只关闭继承的句柄副本，避免对共享的文件描述执行 UNLOCK。Service 和共享 Daemon 独立保有两层使用权。Native proof 只接受已核验的内层 `service` 入口或完整候选的 `daemon` 入口，绑定外层 Electron 可执行文件、`native-<digest>` 和外层 manifest。校验器核对 build、entry、runtime 和 manifest 与原启动证明完全一致，默认 Files 保护内外两个完整目录。原进程和资源确认关闭后才释放使用权。卸载先取得所有候选的双 root EX，busy 立即拒绝，不猜 PID 或强杀服务。 [Main 装配](../electron/main.ts) · [启动证据校验](../../service/src/native-runtime-assets.ts)

卸载在原安装 EX 内先核封闭管理结构、准确候选 ID 和 outer/inner 真实目录，再按稳定顺序取得所有候选双 root EX。busy 在内容读取前拒绝；候选同时损坏且使用中时先返回 busy，释放使用权后仍完整核 manifest、文件字节和 digest，损坏不能卸载。全部 EX 持有后完整核每个原候选，删除前再次核管理结构、active/previous 与候选 ID 集合；漂移拒绝，部分取得的租约沿原 finally 释放。原登记 nonce CAS、rename/fsync、数据保留和真实卸载保持，完整验证不靠缓存。

不可变 releases、两行 active 与 previous 只控制后续启动。已运行的进程继续使用原候选。升级与回滚只切换代码指针，保留现有数据。Main 在选 Profile 和打开桌面私有数据库前测量并核对 Electron 内置的 `node:sqlite`。配套 Service 和 SQLite Worker 另按内层清单选用候选自带的动态 `sqlite3`，并在首次访问 Core 前确认版本、`sourceId` 和资产摘要。 [构建时 SQLite 探针](../scripts/build-native.ts) · [SQLite 发布身份](../../../docs/active/release-control.md#sqlite-与可选能力)

## 标准命令登记与卸载恢复

双 prefix 以固定顺序持安装 EX，0600 封闭 metadata 保存 terminalPrefix/nativePrefix/candidateId/nonce。标准独立前门在持有 Terminal SH 后复核双方原 nonce、Native active 与双 root SH，再由已核对的 Native 外层 Electron 运行固定 CLI/TUI 及配套 Service。双方当前候选都须使用 Electron Node。读取不授予其他 Profile 或任意可执行入口。坏登记、nonce 漂移或 active 漂移拒绝，不自动回退。

组合 Native 提供 `kite`、`kite-tui` 和 `kite-desktop`，桌面专用 Native 提供桌面前门。安装更新只更新自己仍拥有的登记，卸载沿原 nonce 撤销。已有登记的组合安装切到桌面专用包时，macOS managed 安装先撤销其原登记，再切换 `active` 并移除 Native 的终端前门。Windows 使用桌面离线安装器的替换路径，旧安装清理时撤销原登记。独立 Terminal 前门继续提供 `kite`、`kite-tui` 和 `kite maintenance`。如果 shell 缓存了已移除的 Native 路径，执行 `hash -r` 或打开新 shell，并通过独立 Terminal 的 `bin` 使用这些命令。macOS managed 安装回退到组合候选时恢复 Native 的终端前门，重新登记需显式执行 `register-cli`。

[登记迁移验证](../../../tests/fixtures/unified-agent/native-terminal-split.qualification.ts)消费独立 Terminal、组合 Native 和默认桌面 Native 三份真实制品。迁移前 Windows x64 以 Bun 1.4.4 验证组合安装切换到桌面专用包，升级前后的 `kite` 均完成任务，独立 `kite-tui` 在 ConPTY 中读取原会话、处理新输入、正常退出并冷重开。三个请求各执行一次。`kite maintenance backup` 和 `inspect` 核同一 Store，Profile 数据库字节一致。迁移后 macOS arm64 已验证三份 Electron Node 制品间的登记与 CLI 切换。发布 CI 在 macOS 和 Windows 执行该验证，新运行时的 Windows 原机链仍待验证。

独立 Terminal 正常卸载后，Native 的反向登记只保留历史归属。省略 `--cli-prefix` 的升级在旧目标已不存在时仅持 Native 安装 EX，继续完整核候选和发布 active；不会锁定或重建旧 Terminal，也不会自动登记后来重建的目录。仍存在的隐式目标以及所有显式目标继续完整验证、固定顺序持锁和 nonce CAS；无效目标拒绝，不能据目录缺失放宽明确登记。Native 回退和卸载保留同一可选前门边界。

回退在双 prefix EX 内固定仍存在且由原 nonce 持有的 Terminal 目标，先完整核其候选与登记身份，再发布 Native active 并更新该目标。已知损坏在发布前拒绝，Native active、反向登记和独立前门登记均保原字节；修复候选后原前门仍可读取原选择，再明确回退。目标已正常卸载时仍可独立回退，后来其他 Native 的 nonce 不被夺回。这一预检不增加跨 prefix 崩溃原子性保证。[登记完整文件](../../../tests/isolated/unified-agent/cli-registration.test.ts)新增真实字节损坏反例并保原五项；有限候选只核安装格式与选择合同，不能代替真实代码升级、窗口或平台资格。

macOS 的[登记完整文件](../../../tests/isolated/unified-agent/cli-registration.test.ts)及[原安装窗口](../../../tests/isolated/unified-agent/native-install-lifecycle.test.ts)已验证这一正常卸载后升级链：原两个真实窗口保完整任务、冷读、Provider恰1、Store metadata／View、回退、双lease退出及卸载保数据。原120秒整例／45秒driver不变；两个候选是同源码版本标记差异，只证明安装选择与当前消费者，不充当真实旧代码兼容、DB9或已发布样本。准确输入和实际失败归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10安装升级与维护关闭所有权)。

## macOS 安装版离线维护

组合 Native 自带 `bin/kite maintenance` 和登记后的独立 Terminal 前门均先核完整候选、持原使用权，再调用同一离线维护入口。已安装命令由选中候选的 Electron Node 执行。明确的 data root/profile 与制品目录分开，维护保持离线。本轮 macOS 源码树外安装用例已用正式 `bin/kite` 备份并恢复到新 Store，原窗口退出后核对所属 Service 已关闭，恢复后的新窗口冷读原历史。 [离线维护入口](../../cli/host/maintenance.ts) · [安装版备份与冷读](../test/isolated/native-background-bundle.test.ts)

迁移前 macOS 的原用例在三次普通窗口退出后，用实际 installer API 安装完整 Native 和独立 Terminal 并登记，实际 `bin/kite` 执行 backup、inspect、真实时钟下的 GC、restore 和 status。DB8 备份为 manifest v17，最近删除保持宽限。过期清理由候选内 Bun 执行外部夹具，调用安装包的公开 `runNativeTerminalCLI` 选择器，仅推进夹具时钟，不修改原时间戳或回执，也不新增生产时钟选项；这一步不冒称实际 bin 等待了七天。

恢复生成新 Store，原目录的 Core／Node 私有 DB 字节和 inode 保留；恢复的私有文件与所选 SQLite 备份快照字节相同，公开只读 Store 核原历史、执行和 Command，旧 Store 身份拒绝。维护期间 Provider 不增加。实际卸载取得所有安装候选 EX，保独立 Profile、配置、项目文件和备份；原三 Service 正常退出、准确所属进程为空、原候选两层 EX 可再取。准确结果归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08native-安装版离线维护)。该有限链不覆盖恢复发布中断的 reconcile、新基线发布后的前版样本、任意版本或全部 W19／三平台资格；DB8 的旧代码运行边界另见下节。

迁移前的[安装版 PC 恢复中断](../../../tests/isolated/unified-agent/native-restore-interruption.test.ts)另补 macOS 的目录缺失入口：现有 source 恢复观察点暂停在旧 Profile 已移走、journal 仍为 prepared，使用候选内 Bun 和所选引擎，真实 SIGKILL。未修改的 installed Main／Service 在持锁和强杀后拒绝业务准入，不创建空 Profile／Core；稳定锁和原目录字节保持，其他 Profile 可用。包内 `bin/kite maintenance status/reconcile` 先绑定原 ID／digest 明确 rollback；同窗重新加载读回原 Store、后来保存的 Session，候选内公开只读 Store 核原 Command 与 Core／配置字节，保留的恢复候选完整字节也保持。窗口及所属 Service 实际退出、Profile 与双制品 EX 已取后，才在同一观察点再次准备恢复，完整执行原 complete 腿：新 Store、备份 Session、准确 Command 不存在、普通退出和唯一卸载保数据。Provider0、180秒整例／45秒单driver／10秒窗口及原 complete 全部断言保持；新增 rollback 不重复完整 Model／问答展示，也不代替 installed restore 全中断矩阵或整个 R07／W19。准确结果见[当时进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10db9-版本切换与安装版维护恢复)，此前仅 complete 的范围保[原证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08安装版-pc-恢复目录缺失边界)。

## 真实代码升级与冷回退

以下记录固定 Bun 前驱的历史组合。当前的版本切换仅在 Electron Node 候选之间进行，使用[安装准入回归](../../../tests/isolated/unified-agent/native-install.test.ts)和[完整安装生命周期](../../../tests/isolated/unified-agent/native-install-lifecycle.test.ts)核对。

[跨代码窗口验收](../../../tests/isolated/unified-agent/native-cross-version.test.ts)补充原同源码版本标记的指针测试。当时 POSIX 完整往返使用 `materializeCurrentSchemaTerminalPredecessor` 固定真实提交 `12628a616e7614cbd60666d71896b1db9f74b0f5`，由其自己的 Terminal／Native builder 构建。12项 manifest／lock／patch 输入逐字节相同，Core format 1 的0001–0006六份迁移同时核原字节和固定 checksum；不把仅同 format major 当成反向读写兼容。旧 `4a4c0e440`、a2b 与837输入守卫及负例保持，不修改旧 reader 或历史候选；Windows 的独立前驱资格不随 POSIX 调整而取得。原源码前后干净、闭包、实际Agent／候选不同、Mac Main／renderer字节差异、源码删除、归档搬迁和原输出删除守卫保持。原a2b的DB7及旧Core schema不被修改，另供安全拒绝反例；3140／Linux1b796只保历史证据。取舍归[兼容前驱决定](../../../.agents/notes/implemented/testing/2026-10-16-schema-compatible-predecessors.md)。

当前兼容冷窗口仅沿原申请 GET 核对回执；`unknown` 收到准确 `applied` 回执后可前进，原请求 body、scope、摘要和业务身份保持。状态校准不增加业务 POST 或 Provider，也不修改下方历史日期记录的当时结论。

2026-10-21合并输入继续沿[Terminal精确原始输入守卫](../../cli/docs/terminal-release.md#验证边界)追加登记：仅 `bun.lock`、UI清单和Agent清单三个当前完整SHA更新至当日审查scope，分别记录Lexical完整resolved闭包、编辑器生产依赖和Workflow Worker资产构建。原三个固定前驱、previous字节、context、11项路径与两份SQL／checksum不变，旧源码仍用自己的lock与builder。Lexical实际依赖增加与Agent仅追加构建分别说明，不借本地短测或Terminal通过宣称Native新整链、Windows原生或完整默认资格。

原a2b／837的legacy workspace投影、SHA和路径隔离按[Terminal owner](../../cli/docs/terminal-release.md#验证边界)保留；历史兼容入口不借用 legacy 投影；只接受原字节相同或同一固定前驱 context 下的准确 raw 配对，两 SQL 仍核原字节及固定 checksum。模型配置在所属Profile与user文件保存同值输入和原字节保护，不改变生产来源选择。

实际 installed `bin/kite-desktop` 启动正式 Main 和配对 Service，经原四窗口完成 A 原任务、升级 B 的新完整正文、冷回退 A 读取 B 全文并继续原会话，再切回 B 冷读三条原任务。当前 B 构建明确选择 `processHostFixture: native-extension-reference`，mini-review只属测试装配；未注册到默认产品。升级时运行中的 A 仍持原 outer／inner且卸载 busy；四次普通退出后全部候选可独占。指针切换与卸载保 Core／Native私有库 inode／完整字节及配置，回退不恢复备份。原正文由真实窗口按钮和 Main／HTTP 完整读取，冷读保原 Command／Run／Model、正文／hash／ref和Store游标；B的352041B全文实际进入回退后新模型。原持久caller不恢复成hot输入，Provider总计3。

当前 macOS 第四个 B 窗口先沿原侧栏产生实际 DB8 的 unknown 移除申请并保存完整私有字节／inode／配置，再沿正式“会话工具→扩展能力”调用 Analyze。唯一成功 POST 的回复丢失后原申请保持 unknown，实际 Node owner 升为 DB9；完整七字段 request／原 body、scope与摘要保持，实际 Core Job完成。首个 finding精确绑定此前独立读取的原 B Model Execution完整result和已核全文的sealed reference，不能把Model preview冒充全文。普通退出后实际包内 `bin/kite maintenance backup/inspect` 核 manifest v18／DB9／原Store，inspect使用backup返回的唯一目录；备份不修改原私有bytes／inode或配置。原两次独立冷窗口随后只交换代码指针：兼容A可读取原DB9草稿与unknown申请，Core三条历史完整GET，原DB9字节保持；切回B保原两类unknown申请，明确原GET查回移除回执与完整扩展Command／Execution／finding／reference。查回不增加POST或Provider，业务事实和读游标保持；六个所属Service普通退出、双EX及最终唯一卸载保数据。此前实际DB8拒绝链只保其[原冻结范围](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08native-db8-真实代码回退)。

2026-10-11历史macOS在Service精确来源入口匹配修复后，原整文件1pass／643条Bun断言／actual0／221.20秒及实际driver断言；原420秒整例／120秒四窗口driver／60秒冷段／15秒窗口保持，同一安装候选最终只卸载一次。准确当前输入、两个原版本完整文件与集成门禁归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)，此前234.736秒及四次真实失败只保[原输入范围](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10db9-版本切换与安装版维护恢复)。该历史结果证明当时两个真实代码候选的限定链；已发布predecessor／T029、任意旧writer、远端Provider和Linux／Windows资格仍各按适用契约核对。生产安装与回退逻辑本片未改，Windows限制保持。

原文件另有独立300秒legacy安全拒绝整例，实际构建a2b Native，两个独立owned Profile分别核当前公共Store生成的0002拒绝，以及原a2b Core0001配当前production PrivateData合法生成DB9后的私有拒绝。前者观察旧Main诊断缺能力，后者实际触达 `draft.read` 的 `draft_storage_unavailable`／callerUnavailable；两者均Provider零、普通退出、准确PID死亡／双EX，并在退出与卸载后核Core／private／Profile和user配置的完整bytes／inode。前者不冒称已执行私有拒绝，后者不复制、恢复或降级Core。当前source owner生成数据的负例不替代首个test的完整当前Native安装资格。

2026-10-19当前macOS主升级场景定向1项/1435条Bun断言/156.58s通过。B输入明确独立工作，保完整352041字节，并以真实public/raw/decision/business/Run/成功Model Source替代按Run数组位置推断；正式lookupInput查回原公开ID，完整ModelInput仍由原Native reader读取。Native journal同步采用共享业务绑定校验，不再要求业务Run.origin等于原public ID；旧技术steer和scope/digest、取消、extension与冷零POST保持。原A/回退A、3次Provider、原历史/bytes/hash/inode、四暖窗口及两DB9冷窗口、备份/安装/回退/卸载/退出双lease及原420/120/60/15秒预算保持。本次定向未运行另一个legacy拒绝case，完整默认的整文件证据归[测试owner](../../../tests/README.md#子-agent-协作-v11-验证)，不由定向主场景推导跨平台或发布资格。

## Linux 真代码升级与冷回退

原完整跨代码文件曾用于 macOS 和 Linux。历史 Linux 组合使用首次接受准确builtin SQLite3.53.2来源的原提交 `1b796e30ab0f3638767095d86d4afd374eae662a`，由该源码自己的Terminal和Native builder生成候选。历史3140前驱在Linux的原来源拒绝保留；不修改旧源码、白名单、版本文字或数据库。相同依赖/基线、源码前后干净及成功删除原源码的守卫继续适用，取舍归[平台前驱决定](../../../.agents/notes/implemented/testing/2026-10-07-platform-real-code-predecessors.md)。所有平台都核实际Agent字节与inner/outer候选不同；Mac两个前端差异断言原样保留。该历史Linux组合实际变化为包内Agent worker，Main制品hash不同、renderer字节相同，不能据此认定renderer逻辑演进已验收。

Linux使用实际Electron dist和manifest executable路径、Node `.mjs`、准确`ps` argv/父PID，仅转发`DISPLAY`/`XAUTHORITY`。[窗口driver](../test/native-cross-version-electron.fixture.ts)四次均显式开启Chromium sandbox并核实际sandbox/contextIsolation=true、nodeIntegration=false及没有no-sandbox。原420秒整例、120秒driver、15秒窗口和上述原Store/Command/Run/Model/正文/caller/零重放/双lease/数据保留断言不变。Canonical Ubuntu Base24.04.5、Docker VM原生arm64、UID501、Bun1.4.2/Electron44.3.0/Node22.21.1/Xvfb实际整文件1pass/374条Bun断言及driver断言，actual0/171.298秒，四次窗口普通退出结束于driver80.070秒。回退后的新任务实收到352041字节B全文，最终卸载保Core/Native DB/config原字节和inode。

准确候选、失败、摘要和阶段回归归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-真实代码升级与冷回退)。历史 release candidate 在 macOS 和 Linux 调用整个文件，Linux 在 Xvfb 中执行。上述结果只适用于当时锁输入和源码；固定 12628a616 的 Linux 兼容组合未取得实测资格。历史Linux arm64两个本地原始代码候选的有限兼容链不替代已发布predecessor/T029、G1 hosted Ubuntu x64、Windows、四Auth/Vault、新signal故障窗口或全部§35/T/E；生产安装、回退和默认宿主Shell语义没有修改。

## Linux arm64 安装生命周期

[原完整安装文件](../../../tests/isolated/unified-agent/native-install-lifecycle.test.ts)现对 macOS/Linux 执行，临时目录使用平台 `tmpdir()`，Electron 发行目录按实际平台定位，Node driver 使用明确 `.mjs`。Linux 只转发显示所需 `DISPLAY`/`XAUTHORITY`；`ps` 使用实际 executable argv 列，仍核准确 Main 父 PID。原 120 秒整例、45 秒 driver、10 秒窗口等待及全部业务/双锁/保数据断言保持。

测试 driver 的正常退出由 Playwright `close()` 发起一次 `app.quit()` 并等待真实 Main 退出，控制用 HTTP 请求明确关闭连接；不调用 `process.exit()` 代替资源清理。2026-10-08 原安装用例在本机以 driver36.428秒自然退出、计时器未触发通过。先前完整默认曾在原45秒窗口失败，耗时包含完整安装校验；定向通过与这次夹具清理不单独证明并发默认图或每个平台通过，当前完整结果归[进度证据](../../../docs/plans/unified-agent-refactor-v1-progress.md)。

[实际 driver](../../../tests/fixtures/unified-agent/native-install-electron.ts)明确 `chromiumSandbox:true`，两次窗口均核全局没有 `--no-sandbox`，且实际 BrowserWindow 的 sandbox/contextIsolation 为 true、nodeIntegration 为 false。Playwright 的 Linux 默认会关闭 Chromium sandbox，因此不能沿默认值取得资格。自有容器使用 [Playwright 官方 seccomp allowlist](https://playwright.dev/docs/docker#crawling-and-scraping)的 namespace 支持，保留 no-new-privileges、无 privileged/额外 capability；不向产品或默认 Shell 注入该容器配置。

迁移前的有限实测为 Canonical Ubuntu Base 24.04.5、Docker VM 原生 aarch64、UID501、Bun1.4.2、Electron44.3.0、Node driver22.21.1、Xvfb。完整归档/解包/搬迁和删除原输出后，实际 installed `bin/kite-desktop` 经默认 Main/renderer/Service完成一次模型任务、冷读、同源码版本指针升级/回滚、正常退出与双锁强杀窗口、最终卸载保 Core/Native DB/config 原字节。[Store写锁等待修复](../../../packages/agent/src/storage/README.md#写锁的有界等待)后重新生成的同布局候选再次通过，Provider 恰1，1pass/25条Bun断言，71.851秒、driver26.455秒；准确 manifest 分别实测独立 builtin `node:sqlite`3.53.4 和 `bun:sqlite`3.53.2。首次76.692秒的原证据另保。当前 Electron Node Service 的 Linux 安装、运行及退出仍须经过对应原生验证，包括 Ubuntu x64 发布作业中的完整 Xvfb 安装文件。

此前 x64 用户空间经 Rosetta 仿真的三轮实际失败分别为旧 Node/ESM driver、45秒 driver、临时55秒driver仍撞原120秒整例。失败证据保留，55秒更改已撤销，没有用仿真失败换取原预算放宽。补齐 git 前的 arm64 设置失败也保留。准确输入、原始日志和正常 owned 收尾见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-native-安装生命周期)。release-candidate 的 Linux 步骤执行整个原文件，Required unit 在 Xvfb 内执行整个默认图；CI 守卫拒绝移除/错平台/echo/过滤或静默关闭显示入口。定义不等于 hosted 通过。

## 公共扩展的安装版正式消费者

[扩展整窗口](../test/isolated/native-extensions-bundle.test.ts) 在制品hash发布前使用固定 `native-extension-reference` 测试装配，将现有mini-review及其可信能力分类加入默认Process Host；分类读取真实页面保存的模式与信任，其他定义继续原默认policy。没有mini-review默认产品入口、额外生产开关或现场改写已发布候选。标准Terminal／Native builder、搬迁和删除原输出、公开installer与 `bin/kite-desktop` 实际launcher保持。

窗口沿正式“会话工具→扩展能力”完成原Model source、schema动作、完整finding、原Mark、明确新business key以及冷原Command／Query；阅读不得增加POST或Model。两个所属Service普通退出后两层EX和保Profile卸载继续检查。准确实际结果与首次权限装配失败归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09正式-native-公共扩展完整能力)。DB9／v18实际Node维护归[维护owner](../../../packages/agent/src/maintenance/README.md#desktop-db9-与-manifest-v18)；DB9已由上述本机真实代码链核旧版拒绝及当前原GET查回；不授予旧writer支持或全部平台资格。

## 验证与限制

2026-11-29，macOS arm64 本机从桌面专用 DMG 安装实际候选。窗口和配套 Service 使用同一份 Electron 44.3.0，内置 Node 为 24.20.0。实窗核对 renderer sandbox、context isolation 和关闭 Node integration，通过输入框向本机登录通道提交 `gpt-6-luna` 的 `medium` 请求，观察运行状态及原回复接管。冷启动只读原轮次，保留一条用户消息和一条回复。展开工具过程后，原文件读取的已保存详情可见。各次正常关闭均核实 Main 和所属 Service 已退出。证据限本机这一候选、模型和任务，真实模型用例独立于[受控回归](../../../tests/README.md#electron-node-运行时回归)。

macOS arm64 已核新版完整 Native 的归档安装、运行中版本选择、零重放冷读、指针回退、两层使用锁和保数据卸载。迁移前的实际 Bun 制品仍可离线验证，新安装入口在创建安装根前拒绝。桌面专用 DMG 已核对文件摘要、完整 Native 清单与 Electron Node 配套 Service，包内没有 TUI 入口。组合候选的工程验证中，已登记 CLI 的请求成功，TUI 显示原历史和输入后未观察到新模型请求。 [安装生命周期](../../../tests/isolated/unified-agent/native-install-lifecycle.test.ts) · [登记生命周期](../../../tests/isolated/unified-agent/cli-registration-lifecycle.test.ts)

[默认宿主 Shell 生命周期](../test/isolated/native-shell-lifecycle-bundle.test.ts)在 macOS 真实安装并删除全部原候选后，三次沿 installed `bin/kite-desktop` 核页面新建后台 Job、完整保存输出、准确停止、Main/Service SIGKILL 后本次 coalition 全树消失及两次冷读零重放。测试不持 fixture SH，实际 Main/Service 持 outer/inner 使用锁；Service 强杀但 Main 仍在时卸载准确 busy，全部退出后两层 EX 均可取得，成功卸载保 Core/Native DB/config 原 inode 和完整字节。它使用生产默认 Service/宿主 Shell；Service 崩溃后的原未完成状态不改写为停止成功。本机安装入口的 Shell 故障组合已有实际证据，不补齐已发布升级样本、其他安装故障或 G1，准确结果归[安装入口进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08默认-shell-实际安装入口与保数据卸载)。

[真实 Native archive/install/lifecycle](../../../tests/isolated/unified-agent/native-install-lifecycle.test.ts)在源码树外删除原候选后启动实际 Electron Main 与所属 Service，验证原数据/cold 读取、升级旧进程固定、双锁强杀窗口、回滚与卸载。[注册验收](../../../tests/isolated/unified-agent/cli-registration-lifecycle.test.ts)核两种 PATH 与真正 80×24 TUI，公共 Store 核三条 Run completed，实际 Provider 3；每次运行中卸载 busy 并保持登记，卸载后原查询、数据库/config/caller bytes 和 cursor 不变。[Files 保护](../../../tests/isolated/unified-agent/native-runtime-protection.test.ts)核 Workspace 中实际 outer/inner 读写保护与邻接正常效果。

[实际安装 stdin](../../../tests/isolated/unified-agent/native-stdin.test.ts)删除构建源后使用 Native 自带 `bin/kite` 启动共享 Daemon，核原问题的空白拒绝与 EOF 等待、新 CLI 进程沿原 Work 回答一次、完整 Provider/历史语义及重复零新 Run/Answer。启动 CLI 退出和工作完成后，Daemon 仍独立阻止卸载；实际 stop/status absent 后才卸载。该证据不包含 Daemon 冷重启或 Electron 窗口。

[有限卸载反例](../../../tests/isolated/unified-agent/native-install.test.ts)使用真实 inner SH 与坏 manifest 验证 busy 优先、失败后的 outer EX 可重新取得、空闲后的完整性拒绝及准确 active/内容保留；两层目录 alias 也拒绝。有限夹具只证明锁与格式合同，真实窗口沿原安装生命周期任务、45 秒 driver 期限与准确退出断言另行运行。

当前 macOS arm64 有 Electron Node 制品的本地窗口、配套 Service、安装生命周期和离线维护实测。迁移前的 Linux arm64 安装与 Windows x64 向导、使用锁和 Shell 证据只适用于当时的候选。新版 Linux 与 Windows Native 生命周期、最终签名制品及完整 T001—T114/E01—E14 仍需各自的实际证据。版本 smoke 只核 executable 和引擎，报告 `mainLifecycleQualified:false`。归档 SHA 和 manifest 提供完整性校验，发布者认证由签名和适用的平台流程核验。

完整闭包、双 prefix nonce CAS 和父 shell cache 的持久理由见[Native 登记决定](../../../.agents/notes/implemented/architecture/2026-10-04-native-complete-closure-and-cli-registration.md)；Node/Bun 引擎独立测量见[SQLite 选择决定](../../../.agents/notes/implemented/architecture/2026-10-04-selected-sqlite-engine-and-worker-identity.md)。Note 状态不能替代上述平台和发布证据。


### Google 连接的首发与内测制品

公开首发不携带 Google 桌面 OAuth 配置；公开包和现有内部候选 CI 均显式关闭注入。Mac DMG 和 Windows Setup 在封装前校验候选的 Electron Main，避免把已携带测试配置的候选误当公开包；拒绝配置错误，不降级为其他凭据。正式 Google 连接另行配置并验收，此时不支持以生产名义注入。

专用 Google 内测制品由可信构建机显式设置 `KITE_GOOGLE_DESKTOP_OAUTH_CHANNEL=internal`、`KITE_GOOGLE_DESKTOP_OAUTH_EXPECTED_CLIENT_ID`（独立固定的测试客户端 ID）和 `KITE_GOOGLE_DESKTOP_OAUTH_FILE`（私有 Desktop JSON 绝对路径）。只接受通过校验且与固定 ID 完全一致的客户端；OAuth 元数据只打入 Electron Main。Desktop 客户端的静态值可从安装包提取，不能用作后台密钥。用户授权令牌、Web 客户端密钥和服务账号密钥不进入制品。内测制品不要上传到公共发行渠道，是否可授权仍由 Google 测试名单控制。
