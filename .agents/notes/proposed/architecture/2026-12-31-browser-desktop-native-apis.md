# Agent Note: 内置浏览器与电脑操控如何复用官方接口

Status: proposed

## Problem

用户希望 Kite 全面对照 Vercel Labs 的 [agent-browser](https://github.com/vercel-labs/agent-browser) 和 [agent-desktop](https://github.com/vercel-labs/agent-desktop)，优先评估直接复用原生接口。此前移除内置浏览器的官方程序，用户明确给出的原因是安装体积和多一层转发。本次分别核对模型能表达哪些动作、谁执行动作、谁有权选择目标和确认结果。

适用于 Windows x64 和 macOS 配对桌面端的主 Agent。选型已经确认，[实施方案](../../../../docs/plans/2026-12-31-browser-computer-api-parity.md)已部分落地。下文的基线来自选型时的代码和测试。当前能力见[浏览器手册](../../../../docs/handbook/clients/desktop/README.md#agent-浏览器)、[应用授权](../../../../docs/handbook/features/tools-and-approvals.md#桌面应用授权)和[脚本实现](../../../../packages/agent/src/tools/browser/README.md#模型入口)。范围不涉及 Terminal 发行裁剪、外部个人浏览器接管或其他客户端。

2027-01-01 的 Windows x64 WinForms 验证发现，原生选择返回 `delivered_verified` 后，列表的 SelectedIndex 和 GetSelected 已改变，SelectedItem 仍可能保留旧值，且没有 SelectedIndexChanged 事件。因此保留[原生选中验证的范围](../../../../packages/agent/src/tools/windows-computer.ts)，脚本还要读取能证明应用处理结果的独立证据。[实机夹具](../../../../apps/service/test/isolated/windows-computer-native-controls.fixture.ts)同时记录两类读回。

## Proposal

**内置浏览器继续由 Kite 直接控制 Electron 页面。电脑操控继续直接调用随包的 agent-desktop。** 两者以官方动作、参数、结果和失败语义为对照，逐项决定是否支持。优先补能让模型准确定位、判断状态、等待条件和验证结果的能力。

| 取舍 | 内置浏览器 | 电脑操控 |
| --- | --- | --- |
| 默认运行时 | 保留现有页面驱动。官方程序用于开发时的行为对照，不加入桌面专用安装包 | 保留固定 CLI 和平台辅助程序。尽量让官方实现执行控件动作，减少自制的控件特例 |
| 最先补的能力 | 按引用读取控件文字和状态、按条件等待、精确查找 | 保留控件角色、状态和可执行动作，复用 `find`、`get`、`is`、`check`、`uncheck` |
| 入口与权限 | 保留 `browser_execute`、同一后台标签和站点许可 | 保留 `computer_execute`、精确应用授权和窗口复核 |
| 重新考虑的条件 | 上游提供可嵌入的单页实现，或有真实任务证明独有能力值得额外的体积和进程成本 | CLI 启动成本成为实际任务瓶颈，同时库接口能保持准确窗口、引用、权限和停止证明 |

### 当前到底走哪条路径

- **内置网页。** [Service 装配](../../../../apps/service/src/browser-configuration.ts)的 `scripted` 分支在默认配对桌面选择 `createPageDriver`。脚本通过 [Agent 控制器](../../../../packages/agent/src/tools/browser/controller.ts) 和 [Service 单页通道](../../../../apps/service/src/desktop-browser.ts)操作 [Main 持有的页面](../../../../apps/desktop/electron/browser-page-host.ts)。Chromium 负责渲染和提供调试协议（CDP），Kite 实现[可访问性树和引用](../../../../apps/service/src/browser-script/accessibility.ts)、[输入命中与派发](../../../../apps/service/src/browser-script/inputs.ts)、[等待和历史](../../../../apps/service/src/browser-script/page-driver.ts)。隔离脚本不能直接调用 CDP。
- **兼容路径。** [原生适配器](../../../../packages/agent/src/tools/browser/native.ts)仍有版本固定的 daemon 和 `kite-native-page` provider。进程监督仅在符合条件的 macOS 宿主上可用。[移除桌面资产的提交](https://github.com/ferqx/kite-code/commit/985a9f0f864b9184acf75f3a1739306207151ddc)删去了桌面专用包里浏览器的清单、许可和程序。[桌面构建](../../../../scripts/release/desktop-runtime.ts)与[完整 Terminal 依赖复制](../../../../scripts/release/terminal-dependencies.ts)仍有区别。仓库锁有依赖不代表桌面包携带该程序。
- **本机应用。** [Windows 适配](../../../../packages/agent/src/tools/windows-computer.ts)直接以参数数组运行已校验的程序。[macOS 工具](../../../../packages/agent/src/tools/computer.ts)经受限 GUI Job 和[固定 worker](../../../../packages/agent/src/jobs/desktop-app-worker.mjs)调用官方 CLI。两端都只交给脚本部分信息。Windows 快照目前主要投影文字、可点击和可赋值控件，macOS 主要按窗口、状态和唯一名称操作。Kite 另管预览、图像动作、Windows 内联面板和 macOS 文稿保存。这些职责无法通过多注册几个工具消除。

### 能否直接用 npm 包

可以通过 npm 安装和锁定程序。当前两个包都没有可直接导入的 JavaScript 控制 API。2026-12-31 读取 npm 的 [agent-browser](https://registry.npmjs.org/agent-browser/latest) 和 [agent-desktop](https://registry.npmjs.org/agent-desktop/latest) 发布元数据，`latest` 分别为 0.45.1 和 1.4.1，与项目锁定版本一致。两份清单都声明 `bin`，没有 `main`、`module` 或 `exports`，包根也没有默认的 `index.js`。在所属 workspace 可解析各自的 `包名/package.json`。在 Node 24.15.0 和 Bun 1.4.4 分别执行 `await import("agent-browser")` 和 `await import("agent-desktop")`，四次均为 `ERR_MODULE_NOT_FOUND`。

- [浏览器主包](https://github.com/vercel-labs/agent-browser/blob/v0.45.1/package.json)解包仅 378,184 字节。原生程序在按平台选择的可选依赖中。[启动器](https://github.com/vercel-labs/agent-browser/blob/v0.45.1/bin/agent-browser.js)定位并启动原生程序。直接运行二进制可以省掉 Node 启动器，仍然需要原生引擎、daemon 和连接原页的通道。
- [电脑操控包](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/npm/package.json)解包 38,576,841 字节，包含多个平台的程序。[启动器](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/npm/bin/agent-desktop)也会启动子进程。Kite 已只拷贝所需平台的程序和辅助文件，运行时直接调用已校验的二进制。不要将整个 npm 包复制进桌面安装包。若要进程内调用，需另外评估[官方 C 库](https://agent-browser.dev/desktop/ffi)。

### 同一网页直接接官方引擎的可行路径

[官方 provider](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/plugins.rs#L56-L70)可返回 `directPage: true`。[单页连接](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/browser.rs#L1484-L1499)直接初始化已有页面，无需再启动 Chrome。这是复用官方实现时最接近现有产品行为的路径。

```text
当前      Service 页面驱动 → 配对的 Main → 原 WebContents
官方试验  Service → agent-browser daemon → 单页 WebSocket → 配对的 Main → 原 WebContents
```

两条路径共用前面的隔离脚本、Agent 和控制权核验。官方方案中，Job 为每个活动页面持有独立的 daemon 状态和临时目录，provider 只在连接时交付一次限定到该页的地址。同一时间只有一个动作拥有该页。导航、选择标签、弹窗、交还和恢复仍交给 Main 与现有 Job。交还时断开控制通道，保留网页。不得在出错后切换驱动重做输入。

**实际差异会限制能删除的代码。**

1. 官方 [0.45.1 的实现](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/Cargo.toml)提供 Rust CLI。上面的 daemon 动作和传输属于锁定版本的内部接口。[Windows 监听回环 TCP，Unix 使用域套接字](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/daemon.rs#L249-L313)。Windows 需要额外解决私有命令通道、子进程归属、崩溃清理和撤权期间的在途动作。仅有进程 ID、端口或关闭流式预览都不足以确认控制权。
2. [单页 provider 不支持官方域名限制](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/actions.rs#L6470-L6473)。Kite 的站点许可仍须在显式打开或导航前核验。页面跳转不产生新许可。不得为接入官方程序开放整个 Electron 实例的远程调试。
3. [部分上游引用失效后会按角色和名称重新查找](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/element.rs#L860-L884)。Kite 要求原控件失效后重新观察。即使采用原生引擎，仍须保留文档和节点身份检查、输入前复核、字段过滤、验证页交还、弹窗与部分派发回执。原始快照不能直接送进模型或持久记录。
4. 现有 `scripted` 同时影响驱动选择、站点许可声明、输入前复核和结果字段。若试验替换驱动，应先让这些规则独立于驱动选择。直接把开关置为关闭会改变现有行为。

### 包体积与运行成本

2026-12-31 在 Windows x64、Kite `7b2e3b374`、Node 24.15.0、Bun 1.4.4 上检查 [agent-browser 0.45.1](../../../../packages/agent/package.json) 与 [agent-desktop 1.4.1](../../../../apps/service/package.json)。磁盘和时间数据均来自本次隔离实验。实验未改产品代码。

| 按目标平台选择的资产 | 解压后 | 压缩与现状 |
| --- | ---: | --- |
| Windows 浏览器程序、清单和许可 | 24.19 MiB | 单独压缩 9.03 MiB，加入桌面候选包的压缩增量 8.57 MiB，约 3.65% |
| Windows 电脑操控程序和许可 | 4.29 MiB | 单独压缩 1.80 MiB，候选已包含，直接复用不再新增该程序 |
| macOS 浏览器平台包 | arm64 21.40 MiB，x64 23.71 MiB | npm 的 [arm64](https://registry.npmjs.org/@agent-browser%2Fcli-darwin-arm64/0.45.1) 和 [x64](https://registry.npmjs.org/@agent-browser%2Fcli-darwin-x64/0.45.1) 的 `dist.unpackedSize`，未测 DMG |
| macOS 电脑操控程序及 helper | arm64 4.72 MiB，x64 5.52 MiB | 按[构建脚本](../../../../apps/service/scripts/build-desktop-assets.ts)选取锁定包中的同架构文件相加，不含许可和签名变化 |

**Windows 压缩实验。** 使用本机 `dist/windows-setup/joint-review` 的 0.1.0 候选，清单为 `8c06b0731`、`dirty: true`，并非本轮源码的全新构建。校验已有归档摘要及清单内文件，按[桌面归档顺序](../../../../scripts/release/native-archive.ts)读取 2,217 项，分别将原文件集和末尾追加 [agentBrowserRuntimeAssets()](../../../../packages/agent/src/tools/browser/assets.ts) 三个文件的集合传给 [releaseArchiveBytes](../../../../scripts/release/archive-compression.ts)，只在内存生成 `.tar.zst`。对照组 245,993,622 字节，追加后 254,981,145 字节，相差 8,987,523 字节。对照重压与原归档相差 173 字节。此估计没有更新发行清单、重签或构建安装器，不包含未来适配代码的变化。

**浏览器实测。** 系统 Chrome 159.0.8154.113，无头临时配置，Playwright 拦截测试地址并提供本地页面。两路共用同一页、相同的 [createDesktopBrowserClient](../../../../apps/service/src/desktop-browser.ts) 和本地 HTTP 接收器。接收器把请求交给真实 CDP 会话，代替 Electron Main。当前路用源码构建的 `createPageDriver`，官方路以固定 provider 连接原页，关闭并核实流式服务，经 daemon 命令和单页 WebSocket 往返。

- 先按 Main 的 37 项方法名集合试跑。官方快照、`isvisible`、`isenabled`、`gettext` 成功。点击请求 `DOM.getContentQuads` 时被拒，页面收到零次输入。只在夹具增加该方法，官方点击让计数从 0 变为 1。把按钮替换为同名节点，模拟 Service 的 `strictElement` 拒绝输入过程中按名称重新找控件，旧引用未再触发输入。新快照由 `e1` 变为 `e2`。这没有验证生产 Main 的参数、授权和撤权检查。
- 每路预热 3 次，各测 20 次，交替先后顺序。每轮取快照、重新观察目标、点击一次、再取快照核对计数，另用页面计数器独立核实，确认仍是原页。两种大小共 92 次点击含预热，最终计数 92。表内毫秒为中位数及第 95 百分位，单次快照取每轮首次读取。

| 页面与驱动 | 单次快照 | 点击 | 完整一轮 | 每轮页面通道调用 |
| --- | ---: | ---: | ---: | --- |
| 1 个按钮，Kite | 1.97 / 2.67 | 6.98 / 9.48 | 13.19 / 15.46 | 10 次 CDP，8 次页面状态 |
| 1 个按钮，官方 | 10.76 / 13.12 | 51.97 / 54.81 | 85.27 / 97.69 | 46 次 CDP |
| 151 个按钮，Kite | 19.22 / 23.95 | 7.50 / 9.29 | 68.87 / 85.57 | 10 次 CDP，8 次页面状态 |
| 151 个按钮，官方 | 33.69 / 48.09 | 51.55 / 55.09 | 159.06 / 189.94 | 46 次 CDP |

一次已存在页面上的驱动初始化分别约 7 ms 和 133 ms。官方 daemon 在测量末尾的工作集约 14.61 MiB，进程私有字节约 6.69 MiB。另向普通输入框写入合成标记，官方原始快照包含该值，Kite 快照不含。两路均退出并关闭测试页。差值包含官方定位、稳定性检查、序列化和转发，无法全部归因于进程通信。未测模型、网站、真实 Electron、完整审批链路或 macOS，不据此推算整项任务耗时和成功率。

**电脑操控实测。** 只使用独立、不抢焦点的 Windows Forms 测试窗口和一个名为 Review 的复选框。按唯一程序、进程实例和窗口号检查目标。该版 `snapshot.data.window` 在样本中只有 `id` 和 `title`，进程身份由 `list-windows` 提供。先用 `get --property role`、`is --property checked` 和精确 `find` 核对，再取新引用执行 `check`。第一次为 `delivered_verified`，复查已选中。新快照后再次要求同一状态返回 `AlreadyInState`、`not_delivered`，窗口的变更计数仍为 1。该控件宣告的是 `Toggle`，并无名为 `Check` 的原生动作。按能力和当前状态判断，不能靠方法名匹配，也不能用一次普通点击模拟勾选。

同一临时窗口交替对比 CLI 与常驻官方 MCP。每路预热 2 轮，实测 12 轮，每轮 `list-windows --app` 加 `snapshot --window-id … --compact --max-depth 25`，核对同一进程、窗口和完整控件树。直调中位 164.8 ms，范围 156.3–183.9 ms。MCP 中位 140.7 ms，范围 136.4–152.5 ms。此处 MCP 较快，未计服务启动。[该版 MCP 每次仍启动 CLI 子进程](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/src/mcp/call.rs#L68-L83)。现有直调保留逐项授权、参数约束和文本经标准输入传递。优先减少重复枚举和无效轮询，并在实际用户任务上比较额外服务的收益。不得缓存旧窗口来省掉派发前的身份核验。

### 接口与实施边界

模型继续使用两个隔离脚本入口。公开方法、参数、恢复与验证要求随实施方案维护。见[浏览器能力表](../../../../docs/plans/2026-12-31-browser-computer-api-parity.md#浏览器能力表)、[电脑操控能力表](../../../../docs/plans/2026-12-31-browser-computer-api-parity.md#电脑操控能力表)和[权限与扩展能力](../../../../docs/plans/2026-12-31-browser-computer-api-parity.md#六权限与扩展能力)。

2027-01-01 实测直接超视口截图会引起 Chromium 重排。保持原页的做法是先用原视口，只有稳定的简单长页才重放单一绘制层。图层尺寸不能证明页尾已绘制，需要同时核对文本、色块、页尾像素范围及缩放取整。遇到覆盖层、内容缺失或过期则拒绝，不滚动拼接。标注只画在副本。普通下载和同源 Blob 只认原链接，续等不重发。上传的文件选择与站点确认保留在原生窗口。

临时标签的关闭与控制权释放分开。只有显式新建的首次控制可以在系统确认后请求关闭，保留网页否决机会。网页工具的只读提示不能固定实际调用时的注册内容。普通标签仍只读过滤声明。用户明确要求补齐调用能力后，允许在单独确认的新视图内把网站调用视为有副作用的提交。每次重验原主文档、短期声明和已确认参数，未决时禁止新动作。取消必须核到原终态。诊断和环境模拟仍只属于隔离样例。应用轨迹只从本次脚本受控动作生成，避免导入其他原生活动及其参数。

原生节流设置能影响同窗口的其他视图，因此后台保活和冻结使用临时独立容器，只移动原视图。独立窗口关闭时复用同一归还路径，保留页面。实测 Playwright 模拟聚焦时 Chromium 可以接受冻结命令但不暂停。冻结前在隔离世界核实真实隐藏和无焦点，不改动页面的焦点模拟设置。单独用真实 Electron 计时器和生命周期事件验证暂停、主动恢复和到期恢复。

真实模型遇到折叠下拉框和嵌入表单时会把选项当作普通按钮，也可能用父文档定位子控件。沿用原生选项的真实所属关系，框架发现只签发只读候选，避免把子引用并入顶层权限。表单核对限已知编辑，不向模型交付原文。Windows 实测按钮已送达后能读到独立回执，也有未能证实结果的情形。因此区分送达、后续观察和业务效果，审批只依据同轮完整观察间的可核实差异。

表单编辑对比在点击后失效，不能用它判断新脚本是否已提交。故另存短时、带密钥的同轮窗口及按钮身份摘要，在派发前占用，回执延迟或丢失均不放开。该限制只适用于有编辑证据和可识别原生按钮的表单，避免误拦正常翻页和计算器连按。网页嵌入表单等待回执时沿用子文档绑定，不能在替换后的页面寻找同名文本证明上一次操作。

浏览器批量操作沿用单一顶层控制权。并发限于已授权文档中的独立同源子页面和本任务已交还标签的被动元数据，否则切页会导致原有控件及核对依据失效。批次在首个输入前预留条目，在确认点击后单独等待业务回执。由此即使执行器被关闭，后续调用也不会把丢失响应当成未执行。原计划与回执只保留摘要，正文不再复制进进度记录。

电脑批次与浏览器共用持久进度、条件写入及回执比对，独立绑定进程和窗口。无障碍引用随读取失效，不适合作为业务记录主键。每步从原生观察重建目标，只复用精确的业务条件和操作描述。共用按钮不能仅以一次点击送达就解锁，也不能因同一控件服务多项而永久封锁。只有新回执及旧标识消失同时成立，下一项才允许重新申请。

计算后填入的数量不一定在用户原话中。只提供拟填数字无法核实其与当前数据的关系，整窗文本又会暴露无关信息。因此只在原生窗口同一条静态记录能唯一解释差值时提供标签间的关系。该关系可能来自不可信应用，仅供原有审批判断。

窗口几何可按进程实例与窗口前后比对，移动／缩放在单次审核后使用官方程序。只允许不改变前台的操作。[锁定 Windows 程序](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/crates/windows/src/system/window/window_op.rs)最大化和最小化可能涉及前台，故仅在原窗口具备非激活样式、逐次复核并能读取终态时支持。还原使用不激活的原生路径，只从最大化恢复正常尺寸。普通应用授权无法为剪贴板提供可靠的来源和写入时版本保证，也无法单凭显示名证明通知属于获准进程。没有这些约束时不开放全局读写、批量通知和覆盖已有字段。控件“已选中”与应用收到业务事件也应分开，WinForms 实测更新了原生选中项但没有触发应用选择事件。

### 官方接口核对基线

用随包程序执行 `--version`、`--help`、`mcp --help`。在独立临时目录以 MCP `2025-11-25` 初始化，按 `nextCursor` 读取所有 `tools/list` 页面。工具名用于比对，不能推定全部选项、平台或效果已支持。

| 命令 | 目录实测 | 适用边界 |
| --- | ---: | --- |
| `agent-browser mcp` | 36 | 默认组也包含页面执行和关闭等操作 |
| `agent-browser mcp --tools all` | 161，3 页 | [MCP 工具](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/mcp.rs#L730-L743)和 [daemon 动作表](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/command_spec.rs#L95-L273)并非一一对应。后者有 177 行动作定义，包含内部动作 |
| `agent-desktop mcp` | 75，1 页 | [锁定版 CLI](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/README.md#commands)按一级命令统计 61 个，其中 57 个可运行。MCP 展开了子命令 |

全量两组只序列化名称、说明和输入结构分别为 93,293 和 43,814 个 UTF-8 字节。它们适合在升级时对照，不需要在模型首轮全部声明。目录能够列出不等于当前系统、目标控件或许可允许执行。

[官网桌面 MCP 指南](https://agent-browser.dev/desktop/guides/mcp)描述了 `--read-only`、`--compact`、`--allow-headed`。在本机分别将它们作为 `agent-desktop mcp` 的启动参数，1.4.1 均返回 `INVALID_ARGS`、退出码 2。[锁定版命令声明](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/src/mcp/mod.rs#L38-L46)与实测一致。不能依赖这些选项隔离权限。此差异只针对 MCP 启动参数，`snapshot --compact` 可用。

## Alternatives considered

- **直接把两个官方 MCP 服务挂到模型。** 最快获得类型化动作。浏览器 MCP 仍[派生 CLI](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/mcp.rs#L5309-L5314)，桌面 MCP 也保留子进程。原始命令支持的目标、文件和会话远超配对页面或一个应用，还需开发权限过滤与回执适配。暂不采用。
- **浏览器恢复官方 daemon。** 复用上游定位、等待和诊断有价值，单页 provider 已验证可连接。代价见上述对照。服务端仍要保持原授权、精确页面、敏感字段和异常处理。另开完整浏览器会丢失原文档、登录上下文和用户接手位置。暂不替换默认路径，也不引入新下载入口。
- **把官方 Rust 代码裁剪后嵌入。** 浏览器没有在该版本提供等价的公开嵌入库。维护源码分支会将升级、兼容和安全修正转回 Kite，且不能假定裁剪后的体积和速度。若未来出现稳定库，再按同一用例评估。
- **桌面直接链接官方 C 库。** [ABI 7 的 ad_snapshot](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/crates/ffi/include/agent_desktop.h#L1428-L1434)不能指定窗口号，[ad_get_tree_exact](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/crates/ffi/include/agent_desktop.h#L2063-L2076)能绑定窗口但不产生快照引用。现有 npm 制品也没有把动态库作为桌面资产交付。在能保留窗口与引用的前提下，可再对比隔离 worker、库和辅助程序的总体积、权限归属、阻塞取消及耗时。不要把原生阻塞调用直接放到 Electron Main。
- **自行重写所有桌面动作。** 会重复实现 Windows UI Automation 和 macOS 辅助功能中的定位、冲突判断、幂等操作与回读。现有随包 CLI 已具备这部分能力，优先利用它。保留应用内定向视觉动作等差异，只有同一平台证明效果相同才删除特例。

## Acceptance criteria

按[实施与验收](../../../../docs/plans/2026-12-31-browser-computer-api-parity.md#八验证兼容与交付)验证两端等价效果、精确目标、权限和异常收口。保留普通网页无额外原生 daemon、电脑操控沿用固定平台资产的选型前提。若改变这些前提，按上方同条件复核包体积、进程、操作成本和用户可见结果。

## Risks

自研浏览器需要持续维护动态页面、复杂表单、框架和输入行为。每次补功能要在同一目标上核对官方行为与用户可见结果，明确无法对齐的边界。若真实失败集中于某个上游已经解决的动作，优先单独评估该动作的实现和代价。官方桌面适配还受操作系统权限、辅助功能树质量及应用版本影响，保留不可用和需人工处理的结果。新增动作不得因包升级、能力枚举或当前用户选择完全访问而自行开放。
