# 本地开发与验证

[Agent 能力与 CI 验证矩阵](../../tests/agent-ci-coverage.md)列出默认分片、平台、发布检查与本地真模型验证的范围和证据。

Windows 桌面开发构建在当前 Service 目录生成计算机控制所需的 QuickJS 运行文件，无需预先构建 Service 的 dist 或开启追踪。Desktop 开发入口在每个独立 Service 版本内准备 Agent Browser 的当前 guardian 与隔离代码 worker 资产；源码 locator 的拒绝规则保持，具体接线和验证范围见 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)。锁定 CLI 运行组件及系统 Chrome／Chromium 仍须先准备；开发构建不自动下载浏览器、不导入现有 Profile，只读观察也不会启动 Browser Job。

Electron 模式将 Registry 固定启动器生成在当前 Service 版本的 Agent MCP 模块旁，由相同版本的模块定位。开发和制品构建均通过该位置装配受管本地环境配置。[Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

仓库使用 Bun 1.4.4；本地类型检查、Required 与运行时／qualification workflow 均固定该版本，配套 `@types/bun` 也固定1.4.4。Windows 原1.4.3与新1.4.4的定向对照和既有失败归[测试体系](../../tests/README.md#运行时升级与模型连接池)；原平台／发布资格不会因 pin 或连接池接线更新而获得。先 `bun install --frozen-lockfile`，再 `bun run build` 构建所有 workspace。切换分支后若 Service 提示 agent-desktop 缺失或版本不符，重新执行上述安装和构建命令。macOS [SQLite 构建](../../packages/agent/scripts/build-node-sqlite.ts)优先沿用显式设置的 `SDKROOT`，未设置时使用 `xcrun --sdk macosx` 选择配套工具链和 SDK。正式源码入口依赖完整候选，运行前执行 `bun run release:build`；显式开发入口需要已构建的 workspace 资产，Desktop 另从当前 Service 源码构建独立开发版本。当前资格范围见[进度证据](../plans/unified-agent-refactor-v1-progress.md)。

源码安装的 postinstall 会构建 [Files Node-API companion](../../packages/agent/native/files/README.md)，期间显示三个构建阶段及实时 Cargo 诊断，完成后显示资产路径。安装脚本会在 PATH 和 Cargo 的 bin 目录查找 rustup，按 [Files 构建说明](../../packages/agent/native/files/README.md) 自动准备 Rust 1.97.1。首次下载需要访问 static.rust-lang.org，失败后检查网络和用户目录写权限，再运行 `bun i`。仍需本机 linker；Windows x64 使用 MSVC Build Tools，macOS 使用 Xcode Command Line Tools，Linux 使用 GNU C 工具链。使用 `--ignore-scripts` 安装后，先显式运行 `bun run build:files-native` 再执行文件工具测试。正式 Agent build 会把同一原生模块、ABI/hash manifest 和许可证放进制品；用户机器不需要 Rust。运行期缺失资产明确失败，不能依靠源码或即时编译回退。

`bun install` 的 postinstall 会准备源码运行使用的 ripgrep。已有 `packages/agent/dist/jobs/shell.js` 时，还会修复随包的 OfficeCLI、rg、许可证和 `manifest.json`。OfficeCLI 和 rg 分别复用 `.cache/officecli-assets` 与 `.cache/ripgrep-assets` 中的有效文件。缓存缺失或校验失败时，安装或构建从 GitHub 获取对应平台的固定发行资产，校验后写入缓存。Windows 使用系统的 `tar.exe` 读取已校验的 ripgrep ZIP。使用 `--ignore-scripts` 会跳过安装阶段的资产准备。全新检出在安装依赖后执行 `bun run build` 生成开发所需的完整产物。 [共用资产准备入口](../../packages/agent/src/jobs/prepare-shell-tools.ts)

`bun run build` 准备开发 Service 所需的文档资产，包括固定版本且经摘要校验的 OfficeCLI 可执行文件、Office 与 PDF 技能、PDF.js 分页 Worker 和 Noto Sans SC 字体。Terminal 和 Native 打包使用同一构建入口。执行 OfficeCLI 技能时，受管 Shell 从随包工具目录解析 `officecli`。 [文档资产边界](../../packages/agent/src/tools/documents/README.md#固定资产与执行边界)

Required 的纯静态 `quality` 作业使用 `bun install --frozen-lockfile --ignore-scripts`，不需要 Rust，也不准备 Files 原生资产。安装后以 Actions 的 `working-directory: apps/web` 执行 `bun run build`，生成公开 `./assets` 的实际默认导出 `apps/web/dist/assets.js`，再执行原全部质量门禁；缺少该导出仍由工作区守卫拒绝。该准备只构建 Web，不执行整个 workspace build。其他运行时测试、qualification、发布和普通源码安装继续执行 postinstall，不能照搬 quality 的安装方式后直接运行文件工具。

quality 仅缓存 `BUN_INSTALL_CACHE_DIR` 指定的下载目录，位于 runner 临时目录。quality 的下载目录和 unit 的浏览器目录均由首个准备步骤从 `RUNNER_TEMP` 写入 `GITHUB_ENV`，供后续步骤使用；job 级 `env` 不引用尚不可用的 `runner` context。不缓存 `node_modules`、workspace 构建或原生资产。不可变 cache action 的 key 包含 OS、架构、Bun1.4.4、lock、根及各正式工作区的 manifest、registry 配置和 patches；不使用较宽 restore key。命中和未命中都执行原 frozen install、Web 准备与全部检查，不能把 cache hit 当作依赖或边界验证通过。

| 目标 | 命令 | 说明 |
| --- | --- | --- |
| 正式 Terminal 候选 | `bun run release:build` | 生成 `dist/unified-terminal`；实际 SQLite 引擎选择与依赖条件见 Terminal owner |
| TUI | `bun run tui --workspace .` | 固定新 Terminal 候选；stdin/stdout 均须为 TTY |
| CLI | `bun run agent run --workspace . --task "任务"` | 同一候选的公开 Client；模型配置与工作区信任仍须满足 |
| 正式 daemon/Web | `bun run server` | 先显式启动候选 daemon，再读取 Web 地址；不自动构建缺失资源 |
| CLI 开发 | `bun run cli:dev run --task "任务"` | 已构建 Service 与独立 development profile |
| TUI 开发 | `bun run tui:dev --workspace .` | 同一 development profile 与 Ink；`--thread <id>` 选择原 Session |
| Desktop 开发 | `bun run desktop:dev` | 先安装锁定 Electron 并完成 workspace 构建。窗口、配套 Service 共用 Electron Node，Bun 负责开发构建与源码监听 |
| 只读 Web 开发 | `bun run web:dev` | 已构建 Service/Web assets、development profile 与只读 Gateway |
| Native 候选 | `bun run release:build --product native` | macOS arm64 和 Windows x64 默认构建桌面专用候选。Linux 先构建独立 Terminal。使用 `--terminal` 可显式构建组合候选，启动和 Windows 构建条件见 [Native owner](../../apps/desktop/docs/native-release.md#构建与安装) |
| Desktop 定向验证 | `bun run test:desktop:native` | 新 Native bundle/process/Files 的隔离实际场景，使用本地固定 Provider |
| Native 安装生命周期 | `bun run test:desktop:window` | 新完整 Native 的源码外安装、升级、强杀、回滚与卸载；具体资格见 Native owner |
| 默认测试 | `bun run test` | 与 `test:unified-agent` 共用[正式工作区清单](../../scripts/runtime-workspaces.ts) 和有限 root safety 计划，最多四槽；独占场景串行 |
| Linux Required 分片清单 | `KITE_TEST_SCOPE=required-agent bun run test --list` | 八分片运行 Agent、Service、Client SDK、可移植组件和打包合同；Windows/macOS 桌面检查及证据范围见[矩阵](../../tests/agent-ci-coverage.md)。 |
| 本地 TUI 系统诊断 | `bun run test:tui:system` | 现有 TUI 旅程与宿主用例；支持 `--list` 和 `KITE_TUI_SYSTEM_SHARD=0/4` 至 `3/4`，详见测试 owner |
| 类型检查 | `bun run typecheck` | Bun 1.4.4；单进程检查根项目与各工作区的独立配置 |
| 工作区与依赖边界 | `bun run check:runtime-packages`、`bun run check:core-boundary` | 工作区清单、正式消费闭包与源代码依赖边界 |
| 文档 | `bun run check:docs`、`bun run check:docs-impact` | 结构检查与实际影响语义核对 |
| 首发证据 | `bun run check:plan-evidence` | 独立历史证据消费者，不代替当前 §35 资格 |

类型检查执行 `bun check -b -p tsconfig.typecheck.json`；[聚合配置](../../tsconfig.typecheck.json)只含空 `files` 和根项目与[工作区清单](../../scripts/runtime-workspaces.ts)对应的有序 references。每个项目仍用自己的 include/exclude、严格选项和类型环境；不把源码合成一个项目，也不递归发现目录。任一项目类型错误仍返回非零，聚合检查可以一起报告多个项目错误。各包的 `bun check -p tsconfig.json` 与[原 workspace runner](../../scripts/run-runtime-workspace-script.ts)仍可独立使用；pre-commit 仍只检查根配置。Bun 1.4.4 内置检查器标识为 TypeScript 7.0.2；保留项目的 TypeScript 5.9.3，供边界检查、测试发现使用 compiler API，并供编辑器使用，不再作为默认类型门禁。类型库语义差异、文件清单与失败路径对照归[测试体系](../../tests/README.md#类型检查)。

`check:runtime-packages` 检查正式工作区的清单、公开 exports、正式脚本、聚合类型检查清单和 CI 消费闭包，并调用与 `check:core-boundary` 相同的[依赖边界守卫](../../scripts/check-unified-agent-boundary.ts)，同时覆盖默认源码和额外正式入口。Required quality、pre-commit 与 `check:pre-release-architecture` 各只调用一次这一合并入口，独立边界命令保留。合并 CLI 输出原覆盖计数、pending 与未取得发布资格提示；拒绝条件保持，聚合清单缺少、重复、越界或覆盖项目设置也会失败。守卫仅在本次调用内复用已解析的模块图、workspace manifest、候选文件的存在／类型与实际路径结果，包括缺失候选；入口策略仍分别检查，每个条件导出分支仍解析，并核实际路径是否越界或指向旧模块。下一次调用重新读取源码、清单和链接，不跨运行缓存通过结论。回归覆盖[共享与循环依赖、入口策略及缓存失效](../../tests/isolated/scripts/unified-agent-boundary.test.ts)、[独立／合并拒绝对照](../../tests/integration/scripts/unified-workspaces.test.ts)和[CI 消费闭包](../../tests/integration/scripts/unified-ci.test.ts)。

正式 Terminal 默认使用 `~/.kite-code/unified-agent/default`。CLI、TUI、Desktop 和 Web 开发入口的默认数据根为当前用户的 `~/.kite-code`，与 checkout 和启动工作目录无关；其 `development` profile 位于 `~/.kite-code/development`，数据库直接位于 `~/.kite-code/development/core.db`，会话、制品、草稿和偏好随 profile 保存。CLI/TUI/Web 可用 `--data-root <绝对路径>` 明确选择其他数据根，优先于默认值。原 checkout 的 `.kite-code/unified-development` 数据保持原位，不自动迁移；需要读取时显式选择该旧数据根。模型配置仍统一读取 `~/.kite-code/kite-code.jsonc`。测试必须使用所属临时 home/workspace/profile/endpoint，按 harness 清理。

Desktop 服务热重载跟踪 `packages/agent/assets/skills/` 以及 [Office 工作区](../../packages/office/README.md)的源码、构建脚本和资源。开发和生产构建均从当前 Office 资源清单校验并复制文件，修改 Office 文件需同步清单中的长度和 SHA-256。服务启动时核对用户的系统技能副本，见[技能目录](../handbook/features/extensions.md)。

Desktop 开发启动和热重载都在独立目录编译当前工作区导出、Node 模块解析器和 Service。[构建入口](../../scripts/development/desktop-reload.ts)不复制工作区的旧 `dist`。渲染界面由 Vite 热更新。[Office 隔离预览](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)独立重建并刷新空闲预览，编辑中的 PPT 请先保存再重新打开。修改 Main、preload、开发宿主、工具链或锁文件后重启 `desktop:dev`。

[开发缓存](../../scripts/development/runtime-cache.ts)按原生文件模块、Shell 与文档、工作进程、桌面辅助程序分别保存在 `.cache/desktop-dependencies`。输入包含平台、架构、Bun 版本、各组源码与构建配置。macOS 的 Shell 组还核对 `koffi.node` 的内容摘要，并将原生绑定和监督进程一起复制到同一代 Service。独立工作树的 Git worker 在 macOS 同样按桌面资产构建，子进程不依赖开发目录的模块解析器。Windows Runner 还核对 Rust 版本，桌面辅助程序核对工具链和安装文件。缓存命中时核对文件清单、内容和可执行权限，再复制到本代目录。缺失或损坏的组重新构建，构建失败或验证失败时拒绝新版本，运行中的 Service 保持不变。SQLite 使用[独立缓存](../../scripts/development/desktop-sqlite.ts)，复用前核对引擎清单与动态库。

[运行验证](../../scripts/runtime-dependencies.ts)使用本代 Electron Node 和临时用户目录，每次核对 Service 加载、SQLite 和原生文件读写、工具及工作进程文件。Windows 另验上下文计算。首次或相关输入变化时，还会执行受管 Shell、跨命令暂存、OfficeCLI 建稿及工作进程测试。Windows 使用 PowerShell，并在 Git Bash 可用时验证该后端。验证不调用外部模型，不打开用户项目。根 `bun run build` 和[生产候选](../active/release-control.md#当前发行与源身份)始终执行完整验证。[回归测试](../../tests/e2e/electron-node-runtime.test.ts)

日常开发可使用 npm 调用同一 Bun 脚本：

```sh
npm run build
npm run cli:dev -- run --workspace . --task "任务"
npm run tui:dev -- --workspace .
npm run desktop:dev
```

四个开发入口使用同一 development profile；任务仍需要已配置模型和工作区信任。CLI/TUI 修改代码后退出客户端，重新执行 `npm run build` 并启动。Desktop 每次启动编译 Main/preload，在 checkout 的 `.cache/unified-desktop-*` 临时应用目录运行，由本地 Vite 提供 renderer；退出后清理该次应用目录和开发服务器，会话、设置和显式保存的草稿保留在用户目录的开发 profile。

需要验证 OAuth 或其他系统凭据时，用 `npm run desktop:dev -- --data-root /absolute/test-directory` 隔离桌面资料与 Electron 数据，保留系统的 `HOME`。在 macOS 上改写 `HOME` 会让进程找不到默认钥匙串，不能作为授权验收的隔离方式。

从干净 checkout 用 `bun install --frozen-lockfile` 安装锁定的 Electron，再运行 `bun run build` 和 `bun run desktop:dev`。桌面开发宿主使用 Bun 编译并监听源码，窗口、Service 和 POSIX Profile 助手均使用窗口所选的 Electron。`bun run test:runtime:node` 在已构建 checkout 中测试 Electron Node 的 HTTP 转发、流式回复、SQLite 冷读取与 Desktop 的实际 PDF Worker。部分 Playwright 实窗用例从 `PATH` 查找 `node` 运行测试驱动，驱动再启动被测 Electron。 [运行时测试](../../tests/e2e/electron-node-runtime.test.ts) · [双 Main 实窗驱动](../../apps/desktop/test/isolated/answer-journal-electron.test.ts)

Desktop 在准备 Electron／Vite 前先只读预检这个实际 development Profile。遇到 `store_incompatible` 时取得该 Profile 的独占使用锁并重新核对，在交互终端展示备份位置、历史隔离和全局模型配置保留说明，询问是否备份后新建。只有明确输入 `y`／`yes`（不区分大小写）才将旧目录整体改名保留在同一数据根的 `development-backup-<时间戳>-<随机标识>`，然后继续启动；Service 按原流程创建干净的 development 数据。回车、其他回答、Ctrl+C 或关闭输入均取消；非交互环境返回 `development_profile_confirmation_required`，不自动接受。旧会话、附件和 Profile 内配置保留在备份中，不会出现在新环境；数据根中的全局模型配置保持原位。兼容数据直接复用，不询问或反复备份。其他客户端仍在使用、恢复日志待处理、访问／I/O 失败或无法完整改名备份时停止，不清库、不强杀其他进程；占用时关闭使用同一 Profile 的客户端再重试。此确认后自动处置仅限 `desktop:dev`，不是旧数据迁移能力，正式客户端和其他开发入口的格式检查保持。具体实现与回归归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)。

macOS 上，若 Apple SQLite 因冷库缺少 WAL／SHM 而无法只读打开，`desktop:dev` 会在独占使用锁内复查，补建私有空 WAL 后重试。预检通过时继续使用原开发 Profile 和会话历史。触发条件见 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)。

Desktop 的主页面与全局确认框均由该 Vite 服务提供，启动时预热页面模块，不另做这两页的生产构建。Vite 跳过 `apps/desktop/.cache` 生成目录的文件监听，避免开发启动时逐项注册缓存文件。终端会分项输出准备／构建耗时，并在真实 Service 就绪后输出总耗时。初次依赖优化与本机文件系统状态仍会影响耗时。具体构建边界及本机前后对照归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)。

构建完成后，终端继续输出 `Service shell_runtime/configuration/store/runtime/http` 的开始、完成或失败及耗时，最后输出 Electron／Service 握手耗时；阶段日志不包含路径、凭据或原始服务输出。`desktop:dev` 的 Service bootstrap 与连接等待各有30秒上限，外层父控制仍最多等待45秒；编译时间不计入 Service 的等待期限。Windows 首次准备 Git Bash 会复制并校验两套运行时，优化后的并发文件处理仍完整核对资产；后续启动保留副本并重新校验。

Windows 上，预检遇到原生私有权限拒绝时，`desktop:dev` 使用新构建的原生组件检查实际受影响的对象。仅在确认是额外读取授权时，终端才显示对象路径和权限备份路径。明确输入 `y`／`yes` 后，组件备份原 ACL，移除该对象的额外读取授权，并重新核验。成功后继续原 Store 预检。回车或拒绝会退出，非交互终端需要重新以交互方式运行。所有者不符、存在写入授权或目录正在使用时继续拒绝。正式 Native 窗口的处理方式见[桌面手册](../handbook/clients/desktop/README.md)。

单独构建 Agent workspace 会清空 `packages/agent/dist`，其中的 Electron Node SQLite 引擎由仓库根构建在最后一步生成。已有 workspace 构建时，`desktop:dev` 遇到 SQLite 引擎缺件会优先复用 `.cache/desktop-sqlite` 中的桌面开发缓存。首次没有可用缓存时，只编译仓库固定的 SQLite 源码，缺少源码缓存时下载并核对摘要。终端会提示正在编译，此时无需手动运行全量构建。

`desktop:dev` 在打开窗口前，用同一 Electron 的独立 Node 进程检查实际 Service 版本、所选的 workspace 导入及其 SQLite 引擎。检查无需打开 Profile 数据库。缺失导出、模块或引擎加载失败会阻止启动，并在终端保留具体诊断。OfficeCLI、rg 或其清单缺失或校验失败时，终端提示用 `bun install` 修复已有构建的工具，或用 `bun run build` 重建。Electron 的父控制连接只有在实际 Service 握手、连接及 Native caller 初始化成功后才报告就绪。初次失败返回非零并等待所属进程退出，再清理应用目录。

页面、组件和样式（包括共享 UI）使用 Vite／React Fast Refresh，保存后即时更新，通常保留组件的页面状态；不能进行 Fast Refresh 的模块由 Vite 重新加载。Service、Agent、AI、Client、Trajectory 和 Plugins 的 `src` 源码保存后合并连续变更，构建到新的私有 Service 版本并再次检查运行时加载。是否重启由这些源码的内容摘要决定。检查失败保持旧服务，修正保存后可再次检查。在同一 Electron 窗口内关闭并核实旧配套服务实际退出，再按新 SHA／build 身份准入新服务并重载页面。有活动任务时推迟切换，复用已构建的版本，每两秒检查一次。新保存会替换待切换版本，空闲后才自动重载。Service 重载会重置页面内存中的未保存状态，持久数据保留。

开发 Service 在私有版本目录编译 workspace 的当前导出、SQLite Worker 与迁移，并复用已构建的 Shell 等原生资产。迁移 SQL 的改动也触发服务重建。该版本的 Node Worker 通过生成的预加载器解析其 workspace 依赖。PDF 解析器、Canvas 和 Sharp 由 Agent 已安装依赖提供。开发版本按实际解析的 Sharp 入口确认其包清单，Files 将对应的原生依赖目录纳入保护。相同源码内容不触发构建。新 Service 完成握手、旧服务退出且窗口重载得到确认后，开发宿主清理旧版本目录。编译或加载检查失败会删除未使用的版本，切换结果待确认时保留可能仍被使用的目录。 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)

Vite 以 middleware 模式接入宿主拥有的 loopback HTTP／WebSocket 服务，不另接管 SIGTERM 或 stdin EOF。退出由开发宿主统一收尾，信号处理器保留到清理完成，等待所属 Electron 退出后再删除该次应用目录。Service 编译／加载检查失败时旧服务继续运行，修正代码再保存即可重试。启动、收尾或回执无法确认时终端报告失败，停止该实例的后续自动切换；请完全退出并重新运行开发命令后检查结果。Main／preload（包括由其导入打包的 `src` 共享 helper）、原生模块、构建脚本或依赖清单变更仍需退出后重新启动。Browser 隔离 Worker 和 SQLite Worker 随 Service 版本重建；其余 workspace Worker 沿所属资产要求重建。需要更新包资产时先执行 `npm run build`，依赖清单变更先安装依赖。UI／Service 热更新只属于显式开发入口，正式 Native 仍加载固定制品。实现与验证归[Desktop owner](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)。

切换分支或 workspace 清单变更后，先重新执行 `bun install --frozen-lockfile`，确保 `node_modules/@kite-ai/*` 链接当前工作区；缺少这些链接会在启动前报 `Cannot find module '@kite-ai/cli/host'`。

Windows x64 的 Desktop 开发入口还会构建 Node 原生权限模块，需要已安装 [Microsoft C++ Build Tools](https://learn.microsoft.com/en-us/cpp/overview/acquire-msvc) 的 C++ 桌面开发工具和 Windows SDK。普通 PowerShell 可直接启动：

```powershell
npm run desktop:dev
```

[开发环境准备](../../scripts/development/windows-desktop-environment.ts)先复用完整的 x64 C++ 构建环境；否则通过 Visual Studio Installer 自带的 [vswhere](https://github.com/microsoft/vswhere/wiki/Examples) 定位最新已安装 C++ 工具，再调用 `VsDevCmd.bat -arch=x64 -host_arch=x64`。仅将编译所需的环境白名单导入本次进程，核编译器与 Windows SDK 文件，设置 canonical absolute `KITE_WINDOWS_MSVC` 并清空 `CL`／`_CL_` 注入参数；调用者的 PowerShell 和系统环境不变。已有显式编译器路径保留，路径无效返回 `windows_desktop_compiler_override_invalid`。

帮助、严格参数拒绝和缺应用资产先于工具探测；准备失败不创建该次应用目录或进入 Profile。缺 C++ 工具或 SDK 返回 `windows_desktop_build_tools_unavailable` 并提示安装，初始化失败返回 `windows_desktop_build_environment_failed`；入口不自动安装系统工具。应用临时目录继续由 Windows 原生权限接口创建，满足 Native 构建器的私有 ACL 校验。此自动准备仅用于 `desktop:dev`，正式 Native 构建仍按其 owner 要求提供明确编译环境。

Windows 的 `desktop:dev` 在构建／创建应用目录前执行 [Electron 权限预检](../../scripts/development/windows-electron-permissions.ts)：解析当前安装包和实际 `electron.exe`，核对 `dist/version` 与包版本，逐项检查公开运行资源的 ACL。缺少 `ALL RESTRICTED APPLICATION PACKAGES`（`S-1-15-2-2`）读取／执行权限时，自动向该物理 `dist` 及其现有文件／子目录补齐非继承 RX，并输出修复项数；已具备权限时保持只读。重新安装或切换 Electron 版本后，下次启动自动检查新目录，无须重做手动授权。此项处理[上游报告的 Windows 沙箱初始化问题](https://github.com/electron/electron/issues/51761)，其典型表现为 GPU／renderer 在页面前以 `-2147483645`（`0x80000003`）退出。

预检固定目录与文件句柄，在任何 ACL 写入前拒绝目录联接、符号链接、硬链接及该 SID 的显式拒绝。仅追加缺少的 RX，不重置原 ACL、所有者或继承设置；包目录、项目源码、开发应用目录、Profile、数据库和正式候选的权限不变。该读取权限也允许其他受限应用包读取这份公开 Electron 发行资源，不授予写入权限。浏览器沙箱、上下文隔离和原生数据私有校验保持启用；非 Windows 平台跳过 ACL 准备。

范围异常返回 `development_electron_runtime_scope_invalid`，显式拒绝返回 `development_electron_permissions_denied`，无权修复或检查失败返回 `development_electron_permissions_failed`；入口停止启动，不自动提权、不覆盖拒绝规则。请确认 Electron 是当前依赖安装生成的独立物理目录及本用户有修改其 ACL 的权限，再重装依赖或修复安装策略后重试。帮助、无效参数和缺 built Service 仍先于这一步返回。

`tui:dev`、`desktop:dev` 与正式客户端强制使用普通用户界面，测试专用调试功能不得在 dev／prod 出现。TUI 公开参数拒绝 `--test-ui-diagnostics`；自动化只能从测试目录的入口向可信 host 显式传 `testDiagnostics:true`。Desktop 开发和普通正式 renderer 的构建常量固定为 false，传入组件参数也不能开启；DOM fixture 或单独测试制品可以显式启用。共享 UI 不以 `NODE_ENV` 等环境名自动开启诊断。测试诊断只影响展示，原权限、scope、未知结果和制品校验不变。

`npm run agent` 和 `npm run tui` 选择 `npm run release:build` 生成的正式 Terminal 候选。`npm run desktop` 选择 `npm run release:build -- --product native` 生成的 Native 候选。Linux 的 Native 构建先准备 Terminal。缺失候选时返回 `terminal_bundle_unavailable` 或 `native_bundle_unavailable` 和准备命令。源码变化不会自动更新候选。重新构建前先退出使用它的客户端，将旧候选目录移出默认路径，再构建新的候选。

2026-10-26 已删除旧 Desktop、Service、Web 及旧 Runtime/Kernel/contract 等 workspace，同时清理其独占的测试、构建和发布脚本；旧架构只保留 [apps/kite-cli](../../apps/kite-cli/README.md) 供源码阅读。其依赖闭包已删除，不再提供旧 library 导入、构建或普通启动。旧命令的拒绝行为和旧制品证据属于[删除前历史](https://github.com/ferqx/kite-code/tree/d5407cfe4319c5a84d530f63b1d0a0123218ad34/scripts)，不作为当前命令列表。正式和开发入口只使用上表的新架构；删除旧源码不改变 unknown、数据保护、平台或发布门禁。

`cli:dev`、`tui:dev` 和 `web:dev` 核对所选 Electron 与已构建 Service 入口的 SHA，再通过私有 bootstrap 准入。缺失资产时保留启动错误。help/version 与参数拒绝先于 Profile 或 Provider I/O。开发入口 SHA 只标识所选入口，完整发行资格另行核对。

开发 CLI 的 `run/resume` 消费公开 Client；`resume` 在原 Session 输入新任务，冷接续原 Run 使用明确 recovery 命令。`--skill` 只选已配置知识，Workflow 使用明确 `--activate-skill`。首次 mutation 前保存完整原申请，回执未知只查原 ID。stdin EOF 保留原待人工作；Ctrl+C 精确取消原 work。显式 `--server` 连接所选 data root 的原共享服务，不读取本地 Service 资产。`caller list` 和 `files intents` 仍先连接服务，不是离线查询。参数和退出码见[CLI 手册](../handbook/cli/commands.md)，真实 argv 证据见[CLI owner](../../apps/cli/README.md)。

开发 TUI 的 `Ctrl+R` 选择 Session，`Ctrl+N` 创建同 Workspace 新 Session，`Ctrl+E` 选择执行详情；原未知 Command 由自动观察只读核对，`Ctrl+L` 无操作，不刷新、查询或清屏。普通 Esc 或一次 Ctrl+C 精确取消活动原工作；一秒内两次独立 Ctrl+C 沿正常退出保存草稿，原生合并批次不当双击退出。Shift+Tab 在各面板焦点下只切下一次输入的计划意图。stdin EOF、PTY 关闭和 SIGHUP 停止输入与观察；`Ctrl+Q` 或明确 SIGTERM 关闭本宿主拥有的 paired Service。当前命令与持久草稿、Files 恢复和终态等待见[命令参考](../handbook/clients/tui/reference/commands.md)及[CLI/TUI owner](../../apps/cli/README.md)。当前原 52 个真实终端旅程的完整文件证据及其余 60 个宿主文件的默认回归归[进度](../plans/unified-agent-refactor-v1-progress.md)，本机结果不取得 Linux/Windows 或完整 §35 资格。

`web:dev` 使用新只读 Gateway，不发现旧 daemon。它只接受可选 `--data-root <绝对路径>`，stdout 输出 Browser 地址。关闭浏览器结束读取；launcher EOF、Ctrl+C 或 SIGTERM 清理其所属 Service/Gateway。只读范围和资产条件见[Web owner](../../apps/web/README.md#新开发-web-宿主入口)。

`bun run cli:dev`、`bun run tui:dev` 和 `bun run web:dev` 由 Bun 启动固定的 Electron Node 入口，workspace 预加载器使用文件 URL。构建阶段校验并编译固定的 Core SQLite 3.53.4 原生源码。macOS arm64 的 Electron 44.3.0（Node 24.20.0）实测覆盖 Browser 的隔离代码执行器及 Git Worktree 的列表、创建和删除。Windows x64 已执行开发 CLI/TUI 帮助、PDF Worker 和配套 Service 的启动及退出。代理用例和受管 Shell 的实测范围见[运行时回归](../../tests/README.md#electron-node-运行时回归)与 [Windows Shell 验收](../active/windows-shell-sandbox.md#当前运行与原生验证)。

## 制品与启动验证

[`ensure-web`](../../scripts/development/ensure-web.ts) 先验证两个闭合 CLI 调用，再经固定 Terminal 依次执行 `server start` 和 `web`；任一步非零即保留退出码。回归见[release tools 测试](../../tests/isolated/unified-agent/release-tools.test.ts)，显式服务操作见[生命周期](../handbook/server/lifecycle.md)。源码入口忽略安装登记；已安装标准前门可按明确 nonce 登记 Native，具体规则见[Native owner](../../apps/desktop/docs/native-release.md)。

Terminal 的构建、归档、安装和 lease 见[终端制品说明](../../apps/cli/docs/terminal-release.md)。Electron Node 候选构建并核对固定的 Core SQLite 3.53.4 动态库和实际 sourceId。旧 Bun 制品的引擎可按原清单离线核验。

平台支持、完整默认 Shell、原生 Windows 和发行证明分别按[发布边界](../active/release-control.md)核对。当前完整默认 effectful platform 缺资格会被 formal verifier 拒绝，进程监督不能被称为操作系统沙箱。

## 修改与验证

先运行所属 workspace 的相关测试。跨包协议、持久化、授权或恢复变化再扩大到对应边界与 qualification；Web build 不能代替 TUI PTY，fixture 通过不能外推原生平台支持。测试分层和真实模型调用约束见[测试入口](../../tests/README.md)。只修改文档不默认调用真实 Provider 或外部服务。

Required quality job 运行 `bun run format:check`（Biome check），同时检查格式、imports 和启用的 lint；hook 的 staged 输入、平台与制品资格仍独立验证。失败先核对产品要求、当前合同和实际断言，不能削弱仍有效的约束。CLI 参数变化同步手册和相关测试，不提交本地 checkpoint、临时产物或密钥。

生产 TypeScript 不用 `as any` 绕过约束，也不以 `as unknown as T` 代替判别联合守卫；`catch` 未知错误先收窄。外部 SDK 必要断言限制在适配边界并说明原因，测试 mock 不扩散为生产接口。`man` 的直接提交由[本地分支守卫](../../scripts/check-protected-branch.ts)和 [Required workflow](../../.github/workflows/required.yml)限制，合并/cherry-pick 按实际守卫核对。

## 提交消息

Git 提交的标题和正文统一使用英文。标题简洁说明改动，例如 `fix(desktop): preserve reading position across sessions`。正文按需说明原因和影响。署名保留作者原名。

[本地 commit-msg 钩子](../../lefthook.yml)和 [Required 的 quality 作业](../../.github/workflows/required.yml)共用[提交消息检查](../../scripts/check-commit-message.ts)。本地检查待提交的消息，CI 检查 PR 或推送新增的提交。首次推送新分支时没有旧分支基线，只检查最新提交。

检查会拒绝缺少英文描述的标题和含非拉丁文字的说明。使用拉丁字母的其他语言仍需作者和评审者核对。
