# 开源候选版本控制

状态：active

读取时机：修改新 Terminal/Native manifest、构建、安装注册、SQLite selection、三平台 workflow、rollback 或发布状态时。

验证：`bun run check:runtime-packages`、`bun run check:unified-agent-boundary`、`bun test tests/integration/scripts/unified-ci.test.ts tests/isolated/unified-agent/release-tools.test.ts`、`bun run release:build`、`bun run release:verify`、`bun run release:smoke`、`bun run check:docs`、`bun run check:docs-impact`。具体平台范围见[实施证据](../plans/unified-agent-refactor-v1-progress.md)。

2026-10-26 已按用户要求删除除 `apps/kite-cli` 外的旧架构模块。当前实现由[现行 workspace 边界](unified-agent-boundary.md)及各现行 owner 定义；本文指向删除前固定 revision 的源码、旧模块机制和旧测试仅供历史追溯，不再是可运行入口。仍适用的授权、未知结果、恢复、数据保护与发布资格约束继续生效，删除源码不表示这些门禁已经通过。

## 本轮发行范围

本轮暂不发行 TUI。桌面分发使用桌面专用制品，macOS arm64 对应 `KiteDesktop-arm64.dmg`，Windows x64 对应 `KiteDesktopSetup.exe`。含 TUI 的独立 Terminal 和组合 Native 继续用于开发及 CI 工程验证，包含当前仍使用组合布局的 Linux Native。 [桌面安装包](../../apps/desktop/docs/native-release.md#构建与安装)

本轮桌面验收覆盖安装、启动、配套 Service、更新、退出与用户数据保护。TUI 交互及 PTY 结果继续记录在工程验证中。正式分发仍需取得所发安装包的原机验证和适用的签名资格。

## 桌面 PR 与 Beta 制品

[Required 的桌面作业](../../.github/workflows/required.yml)在 Windows x64 与 macOS arm64 上分别构建。构建成功后，浏览器、模型偏好、图片、文件窗口及平台专属检查分别运行；某项失败不跳过其他检查，也不将失败记为通过。文件窗口用例成功时仍核对其报告与截图。现有 macOS Electron 用例包含配套 Service 和固定响应回合，Windows Office 用例不替代已安装应用的 Agent 回合。

[桌面 Beta 候选](../../.github/workflows/desktop-beta-candidate.yml)为手动触发的内部出包入口，只在 `main` 按该次触发固定的提交构建 Windows x64 Setup 和 macOS arm64 DMG。包、SHA-256 和来源记录一起留在 Actions，不自动创建 Release。该入口不取正式签名凭据，也不授予安装或发布资格；正式 macOS 候选继续使用 [Developer ID 与公证入口](../../apps/desktop/docs/native-release.md#macos-dmg)。最终安装验收、签名检查与分发核对同一份安装包摘要。Windows Server 的构建和测试结果不作为 Windows 10 的安装证据。

[macOS 签名候选](../../.github/workflows/macos-signed-candidate.yml)在 `main` 手动触发，通过独立的 GitHub 环境取得 Developer ID 和公证凭据。成功时向 Actions 上传已附票的 DMG、摘要及提交和公证记录。最终 Finder 安装验收和公开发行继续使用同一份已核验摘要的制品。

Windows Beta 与本机共用安装包构建入口准备并校验固定的 Zstandard 源码归档。 [Windows 安装包构建](../../apps/desktop/docs/native-release.md)

## 当前发行与源身份

桌面开发入口和新建 Terminal、Native 候选使用 Electron 自带的 Node。独立 Terminal 带完整 Electron，Native 的窗口、配套 Service、权限辅助进程和组合包的 CLI 复用外层 Electron。依赖准备、构建、测试以及仓库内的 `bun run release:*` 管理命令继续使用 Bun。已安装的 `kite maintenance` 和普通 CLI 由选中候选的 Electron Node 执行，安装运行无需另装 Bun 或 Node。 [Native 发行 owner](../../apps/desktop/docs/native-release.md) · [迁移取舍](../../.agents/notes/implemented/architecture/2026-11-29-electron-node-runtime.md)

安装、CLI 登记、发布冒烟和回退只接收 Electron Node 候选。旧 Bun 清单保留供离线核验和受管卸载。切换边界调整前，macOS 本机已验证同 schema 的 Bun 与 Electron Node 安装切换和冷回退。固定 Bun 前驱资格用例在 `bun.lock` 校验处中止，这一历史失败在迁移前提交 `882feda01` 也可复现。 [当前准入决定](../../.agents/notes/implemented/architecture/2026-11-29-electron-node-release-boundary.md)

Marketplace Registry 的 Node、npm 和 uv 由现有 inner 制品清单保护。npm 闭包使用普通文件归档，候选继续沿原清单格式与安装器的目录约束。Service 只有在准确连接已获批准后才在 Profile 准备并校验 npm 闭包。Windows 本机核对了受管资产、便携准备和真实工具调用，完整签名候选和旧版在位升级仍须经相应消费入口验证。[Native 发行 owner](../../apps/desktop/docs/native-release.md)

Required quality 与运行时／正式资格 workflow 当前均固定 Bun1.4.4，由[CI 基线守卫](../../tests/integration/scripts/ci-bun-baseline.test.ts)核对。聚合类型检查仍覆盖原根与八 workspace，`check:runtime-packages` 一次完成清单／正式消费／默认及额外入口边界检查；pre-commit 与 pre-release architecture 同样去除重复扫描。独立边界命令及原拒绝条件保留，CI 负例逐项确认输入确实变异后再核拒绝。本机 Windows1.4.3→1.4.4定向对照及既有失败归[测试体系](../../tests/README.md#运行时升级与模型连接池)；版本 pin 和源码回归不授予 hosted、三平台、installed 或发布资格，候选仍须实际核对所选 Electron Node、SQLite sourceId 和完整 inventory。

quality 安装禁用 lifecycle scripts，并显式构建 Web 以准备公开资产导出；不运行 Files Rust 构建或全 workspace build，原全部质量检查及顺序保持在该准备之后。只缓存按平台、Bun和完整依赖输入隔离的下载目录，hit不跳过安装或门禁，不复用 workspace／原生构建产物。运行时／发布作业仍用原安装方式，Files 的固定编译、ABI／来源／binary hash 与许可证要求保持。冷安装步骤与守卫单次缓存边界归[本地开发](../development/local-development.md)，实际冷安装和负例证据归[测试体系](../../tests/README.md#质量作业冷安装与边界缓存)。

此前 Windows CI 固定 Bun1.4.3、Linux/macOS及formal基线保留1.4.2，Windows采用上游对 `--tsconfig-override` directory-mismatch 的修复。该旧Windows隔离输入的官方 ZIP SHA 为 `0bf84e808552beea67bf1202a287a35c6c825d837b287b3f8e9dd513dba35d3d`；本轮同一ZIP已复核，1.4.3与1.4.4内嵌SQLite均实测为原已审查的3.53.4及同一sourceId，未扩展来源白名单。当前CI已按上述对照选择1.4.4；固定配置、零意外stderr、PE/System32/no-delay和SQLite精确来源门禁保持。旧构建/测试事实与固定1.4.2的实验resource-census补丁仍只代表其原历史范围，不授新基线的资源或跨平台资格。

Windows 的原 HANDLE 内容读取、同进程完整 pin 复用、安全描述符查询和私有批量复制减少重复开销；每次完整内容验证保全库存/全 SHA；Bun 借用继续用原句柄复验全部内容，Main 的独立准入后则以持续强 pin、重新枚举、原 identity/ACL 与双 SH 代替同进程重复哈希，子 Service 仍独立完整准入。分享模式、每文件 Flush、严格关闭与原超时保持。普通 JS 依赖按各 workspace 明确声明内联，生成物拒绝残余 bare import，保原 manifest 字节、声明与许可全文；React/React DOM、动态资源、原生资产和 optional/peer 仍按真实图处理。理由与已拒绝的降门限/过滤警告/cwd pivot 方案归[闭包成本决定](../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)。完整安装 caller 使用当前用户模型配置，并单独保旧 Profile 原字节作维护证据；新的 B manifest 目录在复制前私有创建，不修既有 ACL。当前真实资格与未通过门禁只由对应 Terminal/Native owner 的实测记录认定。

Windows发布合同现以真实私有ACL、平台锁位置与链接拒绝夹具验证，完整Terminal／Native验证器保留精确64位文件身份；固定Bun配置参数和构建期Electron导入转换已接实际运行回归。Windows物理npm图使用真实共同祖先复用准确源节点，全部解析边与资源原字节继续核对。实际整包、安装期限与未取得资格由[Terminal owner](../../apps/cli/docs/terminal-release.md#windows-managed-terminal-当前实现)和[Native owner](../../apps/desktop/docs/native-release.md#windows-managed-native-当前实现)负责；有限测试或工具smoke时限不替代正式120秒安装、窗口、维护和退出门禁。

Windows原对象pin现以实际读取/遍历权限建立共享保护，区域锁保持只读SH/EX；Native配套的固定argv、同Main原生owner借用和Node/libuv退出Job接线已修正。子Service仍独立完整准入，退出未知保原使用权；真实反例、可信装配边界和未取得资格归[原对象决定](../../.agents/notes/implemented/bug-fix/2026-10-17-windows-original-object-sharing.md)及上述owners，不把Node探针或有限控制测试计为installed完成。

2026-10-26 已按用户明确要求删除旧 Desktop、Service、Web 与其余旧 Runtime/contract workspace，以及仅服务旧实现的脚本和测试；旧架构只保留 `apps/kite-cli` 的历史源码，其运行依赖闭包已移除。此前仅拒绝普通入口、保留历史 import API 和旧 Web 的范围已被本次删除决定取代，准确取舍见[删除决定](../../.agents/notes/implemented/architecture/2026-10-26-remove-legacy-modules-retain-kite-cli.md)。旧制品与原数据保全证据可按固定 revision 追溯；当前 Terminal/Native 继续只消费新架构，删除旧源码不证明 RSS、完整观测、三平台或 §35 门禁通过。

[通用 canonical JSON](../../scripts/release/canonical-json.ts)与[artifact layout](../../scripts/release/artifact-layout.ts)由脚本目录直接负责，不再 re-export 旧 Service。通用 evidence、Gate、SBOM、provenance、rollback、admission 及独立 verifier 继续保留，原身份校验与拒绝条件不变；这些工具可读取其明确支持的 retained metadata，不能据此登记当前 Terminal/Native 或三平台资格。旧 OSS producer、installer、App Server 调用方仍删除。

根 workspaces 精确为 AI、Agent、Client、UI、Service、CLI、Desktop、Web。正式 CLI/TUI 固定完整 Terminal，Desktop 固定完整 Native；独立 source/development 显式入口不发现旧发布包或旧用户数据。业务通过唯一 HTTP/SSE Client；私有 bootstrap/发现只负责配套进程，不是第二业务 carrier。

[Files Node-API companion](../../packages/agent/native/files/README.md)由 Agent build 使用固定 Rust／Cargo.lock 和明确本机目标编译，与 ABI／来源／binary hash manifest 及第三方许可证一起进入同一 Terminal／Native 完整 inventory。运行期不找编译器、源码、环境或旧 FFI 替代；正式 Service 保护加载器及整个资产目录。源码构建需要 Rust/linker，用户运行制品不需要；Windows 使用静态 CRT。搬迁 Bun/Node 与完整 Agent 包的通过不代替整产品 installed／publisher／三平台资格，实际 Windows 候选仍须经过原 ACL 和完整 manifest 验证。

[OfficeCLI](../../packages/agent/src/jobs/officecli-runtime.ts) 和 [ripgrep](../../packages/agent/src/jobs/ripgrep.ts) 由 Agent build 按平台和架构选择固定的上游发行资产。缓存与下载均按各自固定的大小和 SHA-256 校验，ripgrep 另校验解包后的可执行文件。当前目标仅封存自己的程序，PPTX、XLSX 和 DOCX 三项 OfficeCLI 技能与许可及第三方声明一同进入 Terminal／Native inventory。macOS 签名刷新包内实际摘要，清单保留上游摘要。运行期直接读取随包工具目录。实际制品与环境范围归 [Shell owner](../../packages/agent/src/jobs/README.md) 和 [办公资源 owner](../../packages/agent/src/tools/documents/README.md)。

2026-11-18 目录改名和技能改编后，重建本机 Windows x64 Native 候选与归档。核对包内 `docx`、`pptx`、`xlsx` 的正文摘要，以及 OfficeCLI 程序和上游许可文件。[配套程序打包回归](../../packages/agent/test/isolated/jobs/ripgrep-package.test.ts)可重跑仓库外启动、配套 OfficeCLI 查找、版本读取与完整性校验。

2026-11-18 目录收敛后重建本机 Windows x64 Native 候选与归档。包内 OfficeCLI 技能目录与 inventory 均只含三种基础格式。独立 PDF 资源、OfficeCLI 1.0.161 可执行文件及许可通过完整性核验，归档 SHA-256 与构建记录一致。

2026-11-18 技能目录收敛前，本机 Windows x64 Native 候选与归档通过核验，内含官方 OfficeCLI 1.0.161 Windows x64 程序和 11 个已调整的技能。真实 OpenAI `gpt-6.1-terra`／medium／Full 在同源码的隔离 Kite 开发客户端用 PowerShell 7.6.9 与 Git Shell 各跑一次五页 PPT。两轮都直接调用随包程序，无安装和版本探测。包括子任务在内的 14 条 Shell 命令全部成功并确认清理，工具审批、驻留残留与持续占用均为零。两份成品经 PowerPoint 逐页打开并通过 Kite 冷预览。PowerShell 首次预览检查曾超时，后续冷检的空格匹配误判在复测脚本中纠正。macOS 与 Linux 的资产映射已核对上游发布元数据，平台实包验收仍按各自发行入口。

2026-10-16 本机 Windows 的 companion／完整 Agent 包搬迁已实际通过，准确命令与范围归 [Files owner](../../packages/agent/src/tools/files/README.md#node-api-文件后端)。2026-10-17，Bun1.4.2 的受限 RVA delay imports 在新 console 副本中提前物化为普通 imports，私有 Bun 子进程编译 verifier，C 中间输出与源目录 pin 分离；最终仍强制无 delay directory、System32 导入与原 ACL／完整 manifest。实际 Windows Terminal 整包39,306文件已构建并全量核验，候选自带 Bun／CLI／Files 已执行；准确身份、命令、验证及旧 POSIX 夹具限制归 [Terminal owner](../../apps/cli/docs/terminal-release.md#windows-managed-terminal-当前实现)。不据此授完整 installed、Native、其他平台或发布资格。

显式 `desktop:dev` 可由 builder 固定开发 loopback renderer／nonce 和独立认证父控制连接，用于 UI Fast Refresh 与 Service 新字节重载；只允许明确 development 资产，正式 candidate 拒绝开发配置。重载在原配套服务退出0后使用新 SHA／build 身份准入，保留原 Profile／Store／申请并保持零自动重放，未知关闭或回执不启动后续替代。Vite 不服务 Profile 或私有应用资源，父认证 token 不进入 renderer／argv／日志。当前实现及仅开发模式的 Windows 实际证据归[Desktop owner](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)，不扩展正式 Runtime protection、installed Main 加载政策或三平台资格。

显式 `desktop:dev` 的启动准备可在原 Profile EX 使用锁内，经交互终端明确确认后，把不兼容的 development 目录完整改名备份，再由 Service 初始化新开发数据；默认拒绝，取消和非交互环境不处理原数据，占用、恢复日志、访问失败或备份失败仍拒绝。此处置不迁移授权事实、不改 Store 格式版本、不放宽最终准入，也不适用于正式候选或 Service 热重载，具体行为归上述 Desktop owner。

macOS `desktop:dev` 的冷库兼容处理在 development Profile 的 EX 使用锁内补建缺失的空 WAL，并重跑原只读预检。正式候选沿用其固定 SQLite 引擎与原制品准入。触发条件归 [Desktop owner](../../apps/desktop/docs/input-and-startup.md#开发热更新与服务重载)。

Windows `desktop:dev` 在构建前可向当前 npm Electron 的独立物理 `dist` 追加受限应用包读取／执行权限；完整预检拒绝链接、硬链接和适用的拒绝 ACE，权限已满足时不写入。该准备只属于显式开发入口，不覆盖项目、私有应用目录、Profile 或正式候选，也不关闭浏览器沙箱。范围、实现与重装后实际沙箱验证归 [Desktop owner](../../apps/desktop/README.md)；正式 Runtime protection、installed Main 和发布安装 ACL 契约保持。

Windows Native 的正常启动继续拒绝不安全数据对象。正式候选完成原可信制品准入后，Main 在 Service／SQLite 之前检查所选 Profile 的固定目录与数据库元数据，提供本地默认退出和明确重查。只有 current SID 私有对象仅多出读取授权时，用户主动选择的独立维护才可先持久化私有 ACL 备份、取得数据根排他 pin 并重核原 root/target FileID／ACL 后定点改 DACL；不递归传播、接收 renderer 授权、提权、修复可写暴露或自动恢复旧授权。busy、漂移、备份失败及结果／关闭未知保持拒绝，成功后仍走原全部准入。操作及有限验证归 [Desktop 权限恢复 owner](../../apps/desktop/docs/input-and-startup.md#windows-数据权限预检与恢复)，不据此授完整 Windows 安装或发布资格。

macOS arm64 的新开发应用与Native候选在独立副本内应用固定Electron44.3.0的resize修正，原依赖和版本不变。候选在SQLite探针及完整清单生成前完成补丁、ad-hoc重签及全payload复核；Main在ready前核实际加载Framework与构建证明，才选择配套CA策略。最终签名字节和CodeResources仍受原完整manifest、搬迁校验与双使用锁保护；启动、安装和回退不修改已封存候选。准确来源、拒绝边界和未取得的正式签名／公证／平台资格归[Native owner](../../apps/desktop/docs/native-release.md#构建与安装)，持久取舍归[resize决定](../../.agents/notes/implemented/bug-fix/2026-11-02-macos-electron-resize.md)。

完整候选只物化生成 exports 真正需要的解析边。当前唯一内联的核心图标依赖归[UI build owner](../../packages/ui/README.md#原桌面展示层)：其他 external／peer、原 exports／CSS与准确许可保持，builder拒绝残留该包的外部引用。复制器不能以内联声明跳过 peer、optional或workspace；新闭包的全部文件仍纳入原manifest和每次独立完整校验。此构建收束不改变三次准入、双使用锁或平台完成约束。

Terminal 从锁定的 `@agent-browser/cli-*` 可选依赖中校验当前目标的原生程序，连同版本标记物化到 `agent-browser/bin`，不重复交付各平台包。`tree-sitter-bash` 仍按目标复制原生文件。桌面应用的浏览器使用 Electron 页面与隔离脚本 worker，桌面运行时无需另行复制 `agent-browser`。两类制品可用 `.tar.zst` 的长距离匹配压缩，以同一 SHA、解压边界和闭合 tar 规则准入。具体范围和验证归 [Terminal owner](../../apps/cli/docs/terminal-release.md#制品闭包与身份)。

Native非development renderer的React／JSX模式由[builder](../../apps/desktop/scripts/build-native.ts)固定为production，不继承测试调用进程环境；显式测试诊断常量独立封存，普通dev／prod关闭要求保持，Vite开发服务器仍走原开发分支。原child-stream真实资产守卫与窗口门禁核开发栈不混入正式renderer，具体范围归[Native发行owner](../../apps/desktop/docs/native-release.md)。此修正不改变候选身份、完整库存或平台发布资格。

桌面专用安装包的 Service 由 Bun 构建为 Node 目标，经候选内自己的模块映射启动。生产候选使用固定的本地 renderer，开发控制连接只在开发构建中启用。Windows 旧版已验证仓库外安装，新版仍需通过同一原机验证。 [Native 发行 owner](../../apps/desktop/docs/native-release.md#构建与安装)

`release:build` / `verify` / `smoke` / `install` 使用[新工具](../../scripts/release/unified.ts)。默认 product 为 terminal，Native 明确 `--product native`。两种制品分别有完整 manifest 和文件哈希。macOS arm64 和 Windows x64 的 Native 默认构建桌面专用运行时，`--terminal` 选择完整组合候选，Linux 沿用完整 Terminal。桌面专用 Service 复用窗口的 Electron，CLI/TUI 由独立 Terminal 交付。回退目标也须通过 Electron Node 准入，具体边界归 [Native 发行 owner](../../apps/desktop/docs/native-release.md#构建与安装)。archive SHA 绑定压缩字节，candidate ID 绑定 manifest；未签名 checksum 不证明发布者身份、provenance、公证或 attestation。 可信Native MCP测试候选仅由builder固定`native-mcp-loopback`选项在构建前写入专用ProcessHost和可选公开证书，所有字节纳入同一inventory/digest；普通生产main/daemon未选择该选项。其loopback/TLS测试网络必须声明productionDefaultNetwork=false，不能将默认browser/backend/permissions装配或局部窗口通过冒称完整生产/平台资格。

`bun run release:windows-setup` 串联同一 Windows 桌面专用构建、归档校验和离线安装器生成。Windows 桌面构建还会用随包 Node 加载已打包的 Service，实测上下文统计和压缩计算。Worker 无法加载、无结果或两条路径结果不一致时构建失败。普通安装位置的 Bun 与 Electron 按源码构建依赖准备为单次私有副本，候选权限及完整性校验应用于私有构建输入与后续产物。Windows 的 Terminal 构建命令也为默认 Electron 准备私有副本。参数和产物见 [Native 发行 owner](../../apps/desktop/docs/native-release.md#构建与安装)和 [Terminal 发行 owner](../../apps/cli/docs/terminal-release.md)。

Windows 安装包在私有解包树中替换同名普通文件。写入或验包失败时，以本次写入的对象身份和有限库存回收。失败结果页报告回收结果和错误代码，并提供与暂存文件分开保存的本地安装日志。长文件路径在 Win32 文件调用边界处理，详见 [Native 发行 owner](../../apps/desktop/docs/native-release.md#构建与安装)。

Native 的 Word、Excel、PPT 浏览器渲染脚本进入完整制品库存。标准 Terminal 与 Native 均包含四个固定 Office Skill、PDF helper 和独立字体。 [文档资产边界](../../packages/agent/src/tools/documents/README.md#固定资产与执行边界)

Terminal 中的独立 Web 使用与开发入口相同的[生产构建](../../apps/web/build-assets.ts)。HTML、JavaScript 和 CSS 三个固定资产及其 manifest 纳入候选库存，Daemon 核对选定清单及字节后交给只读 Gateway。 [Web 资产验证](../../apps/web/README.md#有限可信资产)

`bun run release:macos-dmg` 将 arm64 桌面专用 Native 候选放入可拖拽的 `Kite.app`，并在只读映像中提供指向 `/Applications` 的快捷方式。制品保留桌面服务和本平台运行资源，构建核验排除 `node_modules`、CLI/TUI 和独立 Terminal Web 入口。Finder 管理复制、替换和移到废纸篓，应用启动继续验证包内候选。指定 Developer ID 身份和公证 profile 时，从源码构建并在计算清单摘要前签署内部程序。外层 DMG 完成公证、附票和校验后生成最终摘要。Developer ID 实机证据及正式发布仍走原门禁。构建参数和实机证据归 [Native 发行 owner](../../apps/desktop/docs/native-release.md#macos-dmg)。

候选 workflow 显式 checkout PR head repository/head SHA，只读权限、关闭持久凭据，verify 传 `--source-commit <实际head> --clean-source true`。第三方 actions 固定40位 commit，Bun 固定1.4.4。工作树 dirty、源提交不符或实际文件/链接/目录/引擎变化拒绝，不把 merge ref、版本文字或旧三平台记录作为当前候选身份。当前 fault-soak 与完整 blocked collection 同样要求1.4.4，原迭代、期限、source／receipt／资源拒绝门禁不变；历史1.4.2记录保留其原环境，不能替代新基线证据。

release candidate 在 macOS 与 Linux 运行原[完整 installed Terminal 测试](../../tests/isolated/unified-agent/terminal-bundle.test.ts)，包含实际 CLI/TUI、升级/回滚、lease 与卸载保数据；Linux 分支继续核 selected 引擎、双 Worker WAL 和实际安装 maintenance。正式消费者守卫要求双方平台及准确完整命令，拒绝 Mac-only、echo 与过滤到零案例。workflow 接入不表示该原生平台已执行通过。

release candidate 在 Terminal 和完整 Native 均完成 build／verify／smoke 后，于三平台执行完整的 [Terminal](../../tests/isolated/unified-agent/terminal-install.test.ts)与 [Native](../../tests/isolated/unified-agent/native-install.test.ts) 安装准入测试。用例核对旧 Bun 候选拒绝及 active 不变，原 Electron Node 制品的真实安装、升级、回退、关闭与保数据卸载继续由各平台完整消费者验证。固定 Bun 前驱调用已退出当前发布和默认测试。CI 守卫核对准入步骤完整命令与顺序，拒绝条件跳过、过滤或忽略失败。

## Win/Linux 后续 Actions 接线

下表记录当前已接的完整消费者及其验收范围。按用户2026-10-13最新安排，Win/Linux 本阶段只验收 Actions 配置完整并注明未实测，无需本轮实际运行；不以原系统结果作为当前实施收尾前置。本轮不触发 Actions，也不将接线标为平台通过。正式安装／版本／维护链消费同一 release job 的准确 Terminal／Native 候选，MCP 使用独立 stdio job，避免前一安装步骤失败使该独立能力根本未执行。两者均绑定原 PR head repository／SHA、完整历史和关闭持久凭据。

同一 transport 三端矩阵在八 workspace build 后独立执行原 Run 恢复、Job report 恢复、Job reconcile 与 `recovery-preparation-ownership` 四份完整文件，补齐 Windows 无根完整default job时遗漏的正式恢复消费者；原15分钟job、完整文件／断言／预算和所有原guard保持，没有新增矩阵或平台条件。实际执行状态为未运行，后续失败不得排除用例或改为容错。

| 用户入口与完整能力 | Windows 消费者 | Linux 消费者 | 原验收条件 |
| --- | --- | --- | --- |
| installed CLI/TUI／Desktop 正式安装 | [Terminal](../../tests/fixtures/unified-agent/windows-terminal-installation.qualification.ts)、[Native](../../tests/fixtures/unified-agent/windows-native-installation.qualification.ts)、[TUI](../../tests/fixtures/unified-agent/windows-installed-tui.qualification.ts) | [Terminal](../../tests/isolated/unified-agent/terminal-bundle.test.ts)、[Native](../../tests/isolated/unified-agent/native-install-lifecycle.test.ts)／Xvfb | 原归档／源码外稳定前门、真实任务／完整结果、冷读及准确进程／双使用锁退出 |
| installed 前门升级／冷回退 | 上述正式安装消费者 | 上述正式安装消费者 | 已核验的 Electron Node 候选切换、原 Store 与完整历史、后续工作和冷读零重放 |
| 默认 MCP Source／公共 Client 连接与工具调用 | `test:runtime:stdio` 原 Windows Job 整例及 [sealed 默认 Source](../../apps/service/test/isolated/mcp-source-packaged-default.test.ts) | 同 alias 的原 Linux namespace／SDK 整例及同 sealed 文件 | 完整工具结果、准确停止／取消、原树／宿主关闭、正常 Service 退出与冷原对象零重放；缺后端直接失败 |
| installed `maintenance` 备份／核验／恢复／状态 | 原 Terminal caller 和原 Native caller 的独立维护链 | 原 Terminal bundle 的完整安装维护分支 | backup／inspect／restore 新 Store／status、旧来源拒绝、原数据保全及恢复后读取；Native 平台专有整例仍保原适用范围 |
| installed `uninstall` 保数据退出 | 上述原 Terminal／Native／TUI消费者 的最终卸载 | 上述原 Terminal／Native 完整文件的最终卸载 | busy 拒绝、全部原 owner 退出／候选 EX后唯一卸载，外部 Core／Native DB与配置按原断言保全 |

release／Required 的 Linux 消费者显式准备 `build-essential bubblewrap xvfb`；独立 stdio、platform probe 和 transport 准备 `build-essential bubblewrap`。Windows 的 release／stdio／platform probe 保原[MSVC 准备入口](../../scripts/release/prepare-windows-native-ci.ts)，缺项直接失败。它们不关闭 Chromium／namespace sandbox，不将 macOS-only 窗口或恢复中断 fixture 宣作 Win/Linux 已运行。

transport 的共享 TUI 命令保持三平台完整文件，追加 composer／Workflow 问题／Planning，不过滤 Windows。Workflow 夹具与原 CLI 消费者已选择正式 built 默认 Service；Linux 准备与构建顺序由原 CI guard 核验。Windows 缺合格 script verifier 的门禁继续失败，不用替身、平台 skip 或局部绿色推导阶段退出；测试方法归[CLI owner](../../apps/cli/README.md#开发-tui-输入编辑)。

transport 另接Tools查看、Source修改／批准、强制重连、Auth、配置与冷配置七个完整MCP独立Bun进程，以及paired／shared Skills目录、正式Terminal导出／正文、默认三题问答、完整权限授权和Workspace文件候选。Windows MSVC准备及当前八workspace构建先于消费，这些完整调用者先于原transport／shared测试；不依赖Shell的导出／问答先于权限，原测试未移除。首DB前选择已审查候选engine的Source／重连／导出不能与已开库测试共进程；Mac原固定版本与nonMac准确builtin审查身份各保合同，manifest绑定保持。CI guard拒逐一漏文件／过滤／平台条件及合并进程。正式导出保包内Bun／TUI／Service及OS真实子进程来源，POSIX准确0600／Windows同文件原生隐私校验，不修ACL或换开发宿主；权限例保正式默认Shell与真实Reviewer。Windows Shell和POSIX文件候选后端缺项仍失败，独立能力不以缺后端为替身或资格。本机正常通过不替代fault cleanup、系统Vault／浏览器或原生平台资格；准确方法、原期限和运输资源差异归[CLI owner](../../apps/cli/README.md#tui-原生滚动与清屏)。Skills共享Windows保原SID pipe及绑定原Profile／instance的Lifecycle退出，POSIX仍保真实SIGTERM；原完整页／零效果／时限不改。RSS／完整观测与阶段完整回归仍保门禁。

transport追加普通Work中断冷查询、独立Job停止冷恢复及完整CLI library三个独立完整文件。Work在权限前取得独立资格，Job／library以封闭默认paired Service及公开trust／Full消费正式Shell，不重建Mac专用工厂；Windows缺后端以实际shell_unavailable失败。POSIX SIGKILL断言保持，Windows同丢回应屏障后caller-only原生dispatcher0、异常退出和PID gone由持有caller的父／driver核实，另持Service／同胞不得终止。它们保原申请、物理socket loss、冷原GET／零POST／另一Job无取消及30秒整例，正常本机不能代全Runtime后代清理或Win/Linux资格；当前范围归[CLI owner](../../apps/cli/README.md#tui-普通-caller-的持久原意图)。原CI guard与原transport／shared命令仍独立执行，无阶段门禁放宽。

transport另增正式paired／shared CLI argv、普通CLI与TUI有限caller port三类原请求恢复三个独立整文件，均不依赖Shell、在权限例之前。argv选择真实构建／核验Terminal的runtimeProtection／daemon／Web，原SQLite只读查询由准确候选engine独立进程执行；手工manifest已退役。原请求、prepared零POST／实际POST毁回应、冷首GET毁回应和同ID只查／零重发、完整Tool审批与原Run完成正例均保持。原30秒／全部断言不改，实际进程强制结束与正常关闭分开记录；Windows使用实际所属进程原生退出证据，不伪造SIGKILL，未知所属退出不删除身份或资产。各完整caller保持独立Bun命令和原CI guard，实际方法与失败归[CLI owner](../../apps/cli/README.md#普通-cli-caller-的持久原申请)；本机绿色及三端接线均不代Windows/Linux原生或阶段退出。

transport续接完整TUI Session／Fork／Context维护、paired／shared模型／effort和三类主机状态三个独立整文件，当前八workspace build／Windows MSVC之后、原transport／shared14之前；这些无Shell依赖链均在权限例前。原开发前门或runTUIHost和开发默认Service／raw daemon装配如实保持，状态的owned-status／Shell unavailable不可被候选默认事实替代，不把开发诊断资格包装成installed protection。三套Python驱动退役，原42个Bun静态断言、20项Python检查及40秒／步骤／6＋3秒期限保持；实际Service出生身份／正常退出、shared detach存活和原Daemon异常退出分开，unknown保身份／错误／根。CI guard逐一拒漏命令／过滤／平台条件及合并进程；准确方法与本机红绿归[CLI owner](../../apps/cli/README.md#开发-tui-模型设置)。Win/Linux实际结果、原生后端、RSS／完整观测和阶段回归门禁继续保持，本轮不dispatch。

transport另接[完整原生滚动](../../apps/cli/test/isolated/tui-scrollback-pty.test.ts)，现22个完整独立caller进程；该无Shell依赖文件在权限前，同样不加平台条件。Python／POSIX transport与Windows skip退役为共享Bun PTY／ConPTY，真实resize、原始hex／31检查点／完整问答编辑和原断言／20秒预算保持。原TSX有限UI port不改，此文件不授Service／Provider或installed资格；实际所属正常退出与强退分开，方法及原生未验范围归[CLI owner](../../apps/cli/README.md#tui-原生滚动与清屏)。原Win/Linux后端、RSS、完整观测及阶段全回归门禁保持，接线不代执行。

[日志 shell](../../scripts/ci/logged-shell.ts)保原 run 正文和 native shell 退出语义，release 验证及独立 stdio 的 shell／MCP 日志步骤各有准确 `dist/unified-evidence/*.log`。stdout／stderr 原字节同时透传控制台；日志写入、外部命令、信号或关闭失败保持非零。日志采用排他创建，artifact 用 `always()`／`if-no-files-found:error` 保存；不上传临时 Profile 内容。stdio 的 sealed 文件在自己的 fresh Bun 测试进程选择候选引擎，避免与 source 测试的进程全局 SQLite 冲突；全10文件与原断言／期限保持，详情归[测试入口](../../tests/README.md)。

整个 release job 从30分钟调整为60分钟，为构建、原Windows19分钟真代码整链和其余原安装／维护／TUI调用者留聚合时间；没有取得 hosted 超时证据，也没有放宽任何 fixture 的原期限。原 `always()` formal platform verifier、soak8外层／60—168分钟、RSS 32MiB与出生后代／activeResources／handles门禁保持。静态接线或本机局部通过不构成 G1、P6／§35／P7 或整体 V1.3 退出。

Windows Native 构建与 transport 原生后端测试在消费编译器前调用[有限 CI 准备脚本](../../scripts/release/prepare-windows-native-ci.ts)。脚本只使用 runner 已安装的固定 vswhere/VsDevCmd、明确 x64 host/target、实际 canonical `cl.exe` 和对应 SDK header/library；缺项失败，不下载或从 PATH 查编译器。vswhere 按 UTF-8、CMD `SET` 按 `/u` 的 UTF-16LE 完整解码，坏字节拒绝；只向 `GITHUB_ENV` 保存十个构建变量、编译器及清空的 `CL`/`_CL_`，不打印原环境。transport 也固定原 PR head/repository 和完整历史。静态守卫核准备顺序及完整三文件 Windows 命令，`echo` 或过滤到零案例不能代替五项 Node 后端执行。本机18项80断言证明解码与调度负例，未运行 Windows 编译；准备成功不改变正式 Main 的加载前身份拒绝或平台完成条件。

同一 release job 在完整 Native build／verify／smoke 后消费准确候选的 [Windows 安装窗口调用者](../../tests/fixtures/unified-agent/windows-native-installation.qualification.ts)：零参数稳定前门、真实页面任务、运行中版本选择、普通菜单退出、两次版本冷读，以及安装版 CLI 备份／新 Store 恢复／再次窗口冷读和保数据卸载。系统 UIAutomation 只操作已核原 Main，Job 的实际成员／原 HANDLE／FILETIME 保证退出观察，强制 Terminate 不计普通退出。CI 守卫拒绝删步骤、错平台／候选、过滤、忽略失败及先于完整制品准入运行；原 POSIX 整例和其他必需门禁保持。合成 B 只核同代码版本选择，不授真实跨代码资格；Windows 实际窗口、交互桌面／UIA、维护及资源仍待原生执行，原 RSS／完整观测门禁不被这条源码接线关闭。具体合同与预算归 [Native owner](../../apps/desktop/docs/native-release.md#windows-managed-native-当前实现)。

## 历史 OSS 工具与明确验收

本节只记录删除前的旧工具及原验收约束，链接固定到当时版本。当前 checkout 不再提供这些脚本或 library；当前发行仍使用根 `release:*` 与 Terminal/Native owner，历史资格不自动转授。

删除前，旧OSS普通构建／核验／smoke三个脚本和旧installer的status／install／rollback／uninstall曾统一经[历史退役leaf](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/scripts/development/retired-entrypoints.ts)在旧依赖和任何archive／prefix／Profile前返回 `legacy_release_entrypoint_retired`／2，只显示当前命令，不自动转发旧参数或选择新数据。正式build／verify／smoke／install和版本操作继续由上方新Terminal／Native负责；此普通入口收束不以RSS／观测或整体阶段退出为前置，也不证明三平台资格。

[旧installer导入入口](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/scripts/release/install-oss-candidate.ts)在删除前的非main导入中保留原五个函数、常量和类型；原方法及prefix安全／锁／Windows发布／卸载检查在[同目录历史实现](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/scripts/release/historical-install-oss-candidate.ts)，`import.meta.dir`根与OS默认home语义不变，同步方法不包装Promise。删除前的[OSS manifest／producer库](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/scripts/release/oss-candidate.ts)仅供历史追溯；对应旧脚本与旧library消费者现已删除；保留不等于现行发行资格，不供新基线writer。

原smoke的完整verify／install／CLI／TUI／daemon／MCP／切换／回退／卸载与失败清理，按原字节保于[明确历史qualification脚本](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/scripts/release/historical-smoke-oss-candidate.ts)。它记录删除前针对原旧制品的显式验收，不在当前 checkout 提供可运行入口，也不被根命令、当前CI或默认测试选择。原[历史source检查](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/tests/release/supply-chain-workflow.test.ts)只更新读取真正installer实现的路径，全部原Windows发布断言／次数保持。synthetic测试制品和非生产信任标记不属于旧产品authority，不因文件名删除。

实际七条普通调用保archive、旧prefix和Profile，历史API的source／实际bundle胶水及字节证明归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13旧-oss-发布普通调用者完整退役)。这些历史证据不代完整旧OS资格或§35整体完成；当时保留旧Web的范围已被2026-10-26删除决定取代。

## 安装、登记与使用权

Windows 同 job 另必须执行 [installed TUI 完整调用者](../../tests/fixtures/unified-agent/windows-installed-tui.qualification.ts)，准确传入两个已 build／verify／smoke 的 Terminal／Native 路径。独立前门及登记 Native 选择各沿真实 ConPTY／所选候选 TUI／Service 完成提交、完整阅读／思考、导出、精确取消、草稿、正常退出与冷读零重放；guard 保两种选择的完整顺序及禁止忽略失败。原九份 TUI 私有文件已迁入 current-SID 原生记录端口，验证期和发布期 Close 未确认保原 Profile／数据锁，格式／codec／容量不变。源码、本机 POSIX／mock 与 CI 守卫不代原生资格；Windows/Linux 实际验证按用户最新安排后置，Windows 由用户后续独立验证；现有 Actions 接线保留，无本轮 dispatch。完整合同归 [Terminal owner](../../apps/cli/docs/terminal-release.md#windows-installed-tui-正式调用者)，RSS／观测、Shell 原合同和阶段门禁保持。

Windows managed Terminal 新实现先以 [MSVC 准备](../../scripts/release/prepare-windows-native-ci.ts) 构建原生前门及独立 verifier，再按编译时摘要核对首装候选的整个 Electron 目录和验证脚本。release candidate 把准备放在 Terminal build 前，并接显式 [Windows qualification](../../tests/fixtures/unified-agent/windows-terminal-installation.qualification.ts) 的准确绝对候选参数；[守卫](../../scripts/check-unified-workspaces.ts)核顺序、Windows predicate、完整消费与禁止静默失败。该工具覆盖安装/实际 paired Run/指针切换/冷读/保数据卸载，另要求同一正式 `kite.exe` 在真实 Run 时维护 busy、退出后的 backup/inspect/status/restore/status/GC 和新 Store 完整原历史冷读零重放。GC只核引用/近期保留与旧 Store 拒绝，过宽限原对象删除另归维护 owner 的原生用例；标签 B 与 TUI help 不替代跨代码或 PTY。现有 common whole、Native 和 always formal verifier 保持，Windows 原 POSIX fixture 合同及 Native 未资格仍可能实际失败，不排除或削弱它们。原生执行按用户最新安排后置，Windows 由用户后续独立验证；现有 Actions 接线保留，未 dispatch；完整源码与待验范围归 [Terminal owner](../../apps/cli/docs/terminal-release.md#windows-managed-terminal-当前实现)。

同一Windows工具现还必须调用[installed Daemon整链](../../tests/fixtures/unified-agent/windows-daemon-qualification.ts)，原120秒/30秒预算保持：真实当前SID pipe/原记录/进程birth，B运行中rollbackA只改变后续选择，原B reuse/SH，完整共享Model、client仅detach、busy拒绝与明确cancel后原HANDLE实际dead，新A原完整历史零重放、正常stop及全EX/保数据卸载。有限FFI mock和本机POSIX回归不代Windows原生结果；Native加载前guard、Shell/MCP/PTY、RSS/完整观测与阶段强制门禁继续保留。

明确 archive/prefix、managed marker、独立安装 EX、不可变 releases 和两行 active/current/previous 约束保持。prefix 不能是根目录、用户 home、repo root、symlink/reparse 或未标记的内容。物化与指针发布经完整校验和各平台实际发布屏障；POSIX 使用 fsync/rename，Windows 使用原私有 HANDLE/Flush 和同卷 write-through。不原地覆盖已存在候选，不替换用户 Profile 或数据。POSIX 的四个 Node/Bun/Electron 注入环境键在固定入口清除；Windows 原生前门在验证器启动前清理注入环境，再为自己的 Electron Node 子进程设置运行模式。

每个运行者持准确原 candidate SH，Service/daemon 独立保活。Native 私有保护只允许已核 inner 清单中的 `service` 及组合包的 `daemon`，并核同一 Native build、outer digest 和清单绑定的外层 Electron 可执行文件。旧候选离线按 inner 的 Bun 记录核对。Electron Main 持有 outer/inner 两层使用权。POSIX 继承 helper 仅关闭副本，Windows Main 和 Service 分别通过原生准入取得自己的 LockFileEx。清理失败保原事实和使用权。更新只影响后续启动，回滚只交换代码指针。卸载完整枚举管理树并持所有候选 EX；任何 live lease 都 busy，不猜 PID 或强杀。未知条目、坏 active、坏候选和损坏登记均拒绝。

Native 卸载在安装 EX 内先核封闭结构和两层真实目录，再取得所有候选双 root EX；busy 在完整内容读取前拒绝。所有 EX 持有后完整核原候选 bytes/digest，删除前复核原 active/previous 和候选集合，漂移拒绝；空闲损坏仍拒绝，部分租约沿 finally 释放。该顺序只处理遵守安装锁及使用锁的合作进程，不增加对绕过锁的同用户写入保证。

Native 可显式向合法独立 Terminal prefix 注册完整 CLI/TUI 闭包。双方当前候选都须使用 Electron Node，并复核登记 nonce、active 与完整物理树。POSIX 已注册前门通过 Native 外层固定的 Electron 运行 CLI/TUI 与配套 Service。Windows 转交 Native C 前门，并以所核对的候选 ID 防止登记读取与实际准入之间的版本漂移。Windows 旧 Bun 前门需要重装，已有 Profile 位于安装根外。卸载以原登记 nonce 撤销绑定。已缓存且删除的 Native 命令路径由当前 shell 刷新。

Windows managed Native 的 format=2 marker 绑定原生前门和固定验证脚本。Node 安装记录首装候选并由 C 核对其 Electron 库存和 SHA。验证器取得活动候选的全部原文件和两层 SH 后创建桌面进程。Main 在启动窗口、访问 Profile、UI SQLite 和创建配套 Service 前核两跳实际创建证书、原进程 FILETIME、完整 bytes 和自身双 SH。完整归档采用私有原 HANDLE copy、Flush 和同卷发布。卸载以全部候选双 EX 和完整原 DELETE owner 移除管理树，保留外部 Profile。关闭未知保留本次调用的所有权。新运行时仍待 Windows 原机验证。 [Native owner](../../apps/desktop/docs/native-release.md#windows-managed-native-当前实现)

新建 Windows x64 Native 只包含外层一份 Electron。独立 Terminal 包含自己的 Electron。完整 Native 的内层库存由所选 Terminal 去除独立启动资产后生成，保留原业务模块和运行版本。旧 Windows Bun 清单及其前门可按原格式作受管卸载核验。 [Native owner](../../apps/desktop/docs/native-release.md#windows-managed-native-当前实现)

Windows x64 离线 EXE 消费桌面专用 Native 归档。Setup 从已校验的归档提取 Electron 并启动 Node 安装脚本，维护启动器将相同来源的已安装 Electron 复制到私有暂存目录后运行卸载脚本。当前用户登记、目录选择、原目录更新、暂存占用重试和 Profile 保留沿用原安装流程。新链的实际向导和退出过程仍待原机验证。 [Native owner](../../apps/desktop/docs/native-release.md#构建与安装)

正常卸载独立 Terminal 不阻止 Native 自带入口及后续升级。隐式历史登记目标已不存在时，升级仅锁 Native，并保留历史反向登记；不重建前门或自动重新登记。显式目标与仍存在的隐式目标保持原完整验证、双 prefix 锁和 nonce CAS。

Native 回退在双 prefix EX 内固定仍由原 nonce 持有的既存 Terminal，完整预检先于 active 发布，随后只更新该固定目标。已知损坏拒绝且 active／双方登记原字节保持；目标缺失时独立回退、其他 Native 归属及登记最终复核保持。该顺序只封闭发布前可发现的损坏，不提供跨 prefix 崩溃原子性；实际实现与有限反例归[Native owner](../../apps/desktop/docs/native-release.md#标准命令登记与卸载恢复)。

正式 CLI／Native 离线维护使用同一调用内资源 owner；SQLite strict-close 或原句柄关闭未确认时保留原资源、Profile EX 与相关临时目录至实际宿主退出。正常关闭才允许清理和交出维护权，错误返回不充当关闭证明。恢复 journal、新 Store及来源 fencing保持；维护owner和平台验收边界见[维护合同](../../packages/agent/src/maintenance/README.md)。

原 Terminal／Native 跨代码兼容链固定真实提交 `4a4c0e440b2098e5b4ec58c5831452773b39228f`：11项原始锁输入逐一核对，除原字节相同外，仅接受[Terminal owner](../../apps/cli/docs/terminal-release.md#验证边界)登记的固定前驱／当前输入完整 raw SHA 配对；0001／0002 SQL 仍分别核原字节与固定 checksum。双方均支持同一闭合schema后，经原installed A→B→A→B核同Store、原任务身份、B完整正文和后续真实工作；原source／builder／实际代码差异、期限、普通退出／EX和卸载保数据守卫保持。不以format major相同推导旧代码可读新增迁移，也不删除审计／恢复旧库制造兼容。当时组合的结果按[Terminal](../../apps/cli/docs/terminal-release.md#验证边界)／[Native](../../apps/desktop/docs/native-release.md#真实代码升级与冷回退) owner核对，历史通过不自动授予新组合、已发布样本或其他平台资格。

原a2b／837前驱、历史SHA和精确workspace投影继续保留legacy输入守卫；a2b实际Terminal／Native拒绝反例分别核Core0002与privateDB9的安全拒绝、Provider零增量、普通退出、准确身份及原bytes／inode不变。Core先拒绝的窗口不冒充private路径已核，两类Native反例使用独立Profile，不复制／恢复／降级数据。原完整冷回退中的正文、身份、零重放和数据保护移入同schema兼容链，原Mac Main／renderer实际字节差异要求保持。

用户2026-10-16确认保留事务内恢复审计并明确版本兼容边界；完整取舍归[兼容前驱决定](../../.agents/notes/implemented/testing/2026-10-16-schema-compatible-predecessors.md)。原 legacy 投影仍只供其准确历史输入。2026-10-18用户确认另为三个已提交的构建／实际依赖增量及本轮 live 脚本增加有限 raw 配对准入；它不把不同输入标为 identical，不改旧源码或固定前驱，也不容许未知依赖变化。Windows 调用者沿同一独立守卫，11项原始 hash、两 SQL 原字节及固定 checksum、原1140000ms期限保持，源码接线不授原生资格。

## SQLite 与可选能力

macOS 完整 Native 的安装版离线维护已沿实际 Native 自带／登记后的 `bin/kite` 验证 DB8／manifest v17 的 backup、inspect、真实宽限 GC、restore 和 status；过期 GC 单独使用安装包公开 Host 选择器与外部夹具时钟，未更改生产时钟或存储时间。原目录保字节／inode，恢复产生新 Store并拒绝旧身份，维护零 Provider 增量；实际卸载保独立数据。范围归[Native owner](../../apps/desktop/docs/native-release.md#macos-安装版离线维护)，原五动作不代证全平台资格；同一维护前门现另核当前DB9／v18 backup／inspect，以及目录缺失时明确rollback→Native原Store读取→实际退出→原complete腿，准确消费者范围归同一owner。DB9运行回退另由下述真实代码组合核对。

新基线前版样本遵循 V1.3 D08。2026-10-08 只读核对原仓库 Releases：四份记录中三份为 draft，唯一公开预发布为 [v0.1.0-alpha-2](https://github.com/ferqx/kite-code/releases/tag/v0.1.0-alpha-2)，发布于 2026-08-20；其远端 tag 与本地原对象一致，commit `20e83747c4c7d1f992dc96af0360266193498c7f` 仍是旧 `src/index.ts` 产品。当前没有已发布的新基线前版，T029 在首发前没有适用样本；不为满足该项迁移、读取或执行旧 Store/State。新基线发布后持续向后兼容的要求保持，本地真实代码候选仍不能冒充已发布样本。此前macOS沿当时源码与SQL基线的真实DB8原申请捕获、正式扩展唯一动作产生DB9和包内v18备份，切回不识别DB9的原DB7 a2b6441f候选：旧Native私有操作明确拒绝，兼容Core三条原历史仍完整只读，原DB9 bytes／inode／配置保留；切回当前候选才明确GET原移除与扩展Command、完整Execution／finding／reference，零新增POST或模型调用。此前DB8拒绝证据只保其原冻结范围。六个 Service 普通退出和最终卸载保数据已核，范围归[Native owner](../../apps/desktop/docs/native-release.md#真实代码升级与冷回退)。它不提供任意版本的写入兼容或自动数据降级许可。

Electron Node Terminal 和 Native 的配套 Service 在 Core 和 SQLite Worker 中使用候选内的动态 `sqlite3`。内层清单保存 driver、linkage、version、`sourceId` 和引擎清单 SHA。Native 外层记录桌面私有数据库使用的 Electron 内置 `node:sqlite`。构建对候选内的实际引擎分别测量，正式启动在首次打开数据库前核对包内引擎，Worker 复核所选引擎。开发模式允许缺少发行资产，已选资产损坏或不完整时拒绝。 [Core 构建探针](../../scripts/release/terminal-bundle.ts) · [Native 构建探针](../../apps/desktop/scripts/build-native.ts)

WAL qualification 以官方已知修复/确证 backport、实际 sourceId 与多连接 WAL/备份恢复为依据，不以“最新”或永久 minimum 放行。当前已审查来源为 [SQLite3.51.3](https://www.sqlite.org/releaselog/3_51_3.html)、[SQLite3.53.2](https://sqlite.org/releaselog/3_53_2.html)与[SQLite3.53.4](https://www.sqlite.org/releaselog/3_53_4.html)；精确集合由[release identity](../../apps/service/src/sqlite-release-assets.ts)负责。新制品按固定来源构建并核对 SQLite 3.53.4 动态库，原 Bun 引擎只适用于历史制品核验；任一实际引擎不符合集合即拒绝资格。

默认 macOS Shell 已接入宿主 Seatbelt/launchd coalition，真实默认 candidate 保存原 Job 输出/全树停止并可 cold 读取零重放。它不授予跨平台生产 sandbox 或完整资源/release 资格；Files runtimeAssets 保护、原权限/read-set 与不盲重放仍强制。Win/Linux 原生验证按用户最新安排后置，Windows 由用户后续独立验证；现有 Actions 接线保留，当前不从 macOS 扩大支持集合。通用 OS keyring smoke 保 CI 双 gate/实际随机 namespace；Native 本机资格只使用本任务临时 Profile 的准确独立 account，保存后准确 revoke/remove，再由 fresh backend 核 absence。MCP 外联网只在明确 live gate 开启时执行；自有 loopback 范围归 [Native owner](../../apps/desktop/docs/planning-and-settings.md#native-mcp-完整设置)。

历史 Windows release job 接入过[完整真实代码调用者](../../tests/fixtures/unified-agent/windows-cross-version.qualification.ts)，复用该job准确Terminal／Native和固定4a4c兼容前驱的两份原builder；11项锁输入沿同一原字节／精确 raw 配对守卫，两份 Core 迁移仍核准确原字节与固定 checksum，实际Agent字节／candidate与clean来源独立核，不以版本标签推导兼容。原同代码、Native维护和TUI caller均保留，新步骤位于其后；整个release job现为60分钟／always formal与完整准入保持，所有原fixture期限保持，统一1140000ms绝对期限包括物化、Terminal三任务／冷读、Native四基础窗口／三任务和installed新Store恢复后第五窗口／单次卸载。前驱已支持DB9，不计DB9拒旧／已发布样本／T029；本机源码和读取证据不授Windows或Linux原生资格。实际入口、预算和来源归[Terminal owner](../../apps/cli/docs/terminal-release.md#windows-真实代码升级与冷回退调用者)，平台验收按用户最新安排后置，Windows 由用户后续独立验证；该固定 Bun 前驱步骤已退出当前发布。

## 平台与完成约束

2026-10-14用户已要求Windows本机实测，前文“由用户后续验证／未实测”为对应旧轮次的范围记录。当前八workspace build通过，原默认中断，26份独立完整专项12文件通过／14失败；Files／媒体错误87、普通Workspace配置、恢复／ConPTY与夹具缺口、原生编译器缺失仍在，候选构建另实际拒绝artifact scope。因此当前Windows是已实测但未通过，完整安装／版本切换／Native窗口／卸载及hosted G1仍未取得；Linux、RSS和完整观测范围不变。具体命令、修复及证据统一归[本机进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-14windows-本机首次实际验证)，不以本机失败改写产品承诺或正式guard。

G0 需要当前产品正确性、安全、安装、取消和恢复的实际证据。G1 仍要求 GitHub-hosted macOS、Ubuntu、Windows 原生构建、安装和进程验证。PTY 适用于含 TUI 的工程候选。正式桌面分发另核最终安装包的适用签名资格及原机安装、更新和退出。 [本轮发行范围](#本轮发行范围) · [发布候选工作流](../../.github/workflows/release-candidate.yml)

本轮 macOS arm64 已核 Electron Node Terminal 的归档搬迁、安装、受管 Shell 和 daemon/Web，以及两种 Native 布局、本地窗口、实际配套 Service 退出、冷读和离线维护。Linux Native 继续采用完整 Terminal，发布工作流在 Ubuntu 上以 Xvfb 执行原生安装回归。此前 Ubuntu x64 仿真维护和 Linux arm64/Xvfb 安装对应迁移前候选，新运行时仍待 Linux 原生验证。 [历史 Terminal 维护范围](../../apps/cli/docs/terminal-release.md#linux-当前引擎与安装维护链) · [Native 安装证据](../../apps/desktop/docs/native-release.md#验证与限制)

2026-11-30，Windows x64 本机复验了 Electron Node Terminal 与桌面离线包。范围覆盖两种 Shell 的原生受限运行、Terminal 安装与 daemon/Web 生命周期，以及桌面验证安装器的独立登记、实窗首启、流式回复、冷读、正常退出和保数据卸载。修复长路径记录并取消 daemon 启动上限后，Terminal smoke 验证启动、同一实例的状态与 Web、停止及缺席确认。完整向导、正式发行账户、安装版 TUI 与跨代码版本流程另有门禁。安装器保留标准 PATH。历史 Bun x64 后端结果对应其各自候选。 [Terminal 证据](../../apps/cli/docs/terminal-release.md#构建与操作) · [桌面证据](../../apps/desktop/docs/native-release.md#windows-x64-离线安装) · [Windows Shell](windows-shell-sandbox.md)

同日复现并修复正式 Windows 安装的无提示退出。已在真实正式安装原位更新并打开窗口，并用隔离安装核对保留普通附加文件、缺少必要文件和文件摘要不一致时的实际启动结果。macOS 普通启动路径移除客户端目录遍历，当前验证为模拟平台契约测试。 [Native 启动证据](../../apps/desktop/docs/native-release.md#windows-x64-离线安装)

平台 workflow 的源码外 Files/资产/SQLite/锁及 macOS 默认 Shell 诊断只证明报告范围；formal verifier 仍拒完整 effectful platform 缺资格。正式 soak 保固定8外层/≥60分钟/168分钟上界、混合场景、资源观测与后代身份要求；单次 macOS 450秒默认 continuous 组件不能代替整体资格。V1.3 D17 退役旧隐式累计预算，实际显式并发、取消和输出策略场景不重建旧资金账本。runner 保闭合 v2 七类 CI；当前 continuous 的实际默认 producer/时长证据与剩余资源条件归[韧性 owner](runtime-resilience-qualification.md)。失败及未知清理保原证据。

旧 KASD [三平台 run33659494358](https://github.com/ferqx/kite-code/actions/runs/33659494358)只绑定其历史 implementation head，不证明新八 workspace。旧来源/字段不再用于当前发行。依赖补丁仍由 manifest/lock固定，不能绕过安装补丁。完整 V1.3 的37能力、T001—T114/E01—E14及§35仍由[计划](../plans/unified-agent-refactor-v1.md)与实际能力映射核对，状态保持 implementing。

## Git Worktree 运行资产

Terminal 和 Native 携带 Git Worktree 独立 worker、原配置、空 hooks 目录和 SHA-256 清单，使用候选的 Electron Node 运行 worker。仍使用原工具、Job、Runtime 和 manifest 版本。空目录由已封存的三文件集合派生，在解包和 Windows Native 私有复制后重建，完整核对目录、文件及祖先。本轮 macOS 已核实际 Job，Linux 与 Windows 的 Node worker 和完整发行资格仍需各自实机证据。 [Terminal owner](../../apps/cli/docs/terminal-release.md) · [Native owner](../../apps/desktop/docs/native-release.md#windows-managed-native-当前实现) · [Worktree owner](../../packages/agent/src/tools/git-worktree/README.md)
