# 通用终端候选制品

本页负责 V1.3 新 CLI/TUI 的候选构建、搬迁与安装。根 `agent`、`tui`、`prod:tui`、`server` 与 `release:build/verify/smoke/install` 已使用新候选工具；`release:terminal` 保留明确 Terminal 操作入口。新候选的本机通过不继承旧制品的三平台资格。实际执行证据与未完成范围见[实施进度](../../../docs/plans/unified-agent-refactor-v1-progress.md)。

当前包含 TUI 的完整 Terminal 候选用于开发和工程验证。 [本轮发行范围](../../../docs/active/release-control.md#本轮发行范围)

## 构建与操作

新建 Terminal 候选携带完整 Electron，CLI/TUI、配套 Service 和 daemon 使用其内置 Node。安装入口从当前候选启动固定程序，归档保存 Electron 的空资源目录和 POSIX 受限相对链接。安装、登记和回退只接收 Electron Node 候选。旧 Bun 候选的原清单仍供离线核验及受管卸载。macOS arm64 已实际核对新候选归档搬迁、安装、受管 Shell、daemon 和 Web 的启动及退出。 [当前发布边界](../../../docs/active/release-control.md)

Windows x64 的 Terminal 源码构建命令先将项目安装的 Electron 复制到候选输出父目录下的独立私有暂存区。缺少 Windows 运行时会先由锁定的 Electron npm 包安装。原候选校验应用于私有输入与生成的制品，构建结束按库存回收暂存区。输出父目录仍需通过原权限预检。

2026-11-30，Windows x64 在 `38eb928bf` 加修复工作树上，用经摘要校验的私有 Electron 44.3.0 输入构建并校验 Terminal 归档和 16,628 个清单文件。此 checkout 默认 Electron 输入的 ACL 被候选准入拒绝，复验通过 [Terminal 构建入口](../../../scripts/release/terminal-bundle.ts)选择独立的私有输入。隔离安装版 `kite.exe --version` 和 `kite-tui.exe --help` 均退出 0。安装版 daemon 约 43 秒启动，状态与 Web 对应同一实例，Web 返回 HTTP 200，停止后状态为 `absent`。隔离卸载保留 SQLite 原字节。原 [release smoke](../../../scripts/release/release-smoke.ts) 的 daemon 启动在 20 秒处超时。完整安装版 ConPTY、版本切换和发布资格仍由各自门禁验证。

同日取消 Windows 共享 daemon 的启动帧和 smoke 启动命令计时上限，并修复隔离用户目录下的 265 字符记录路径。本机 smoke 通过入口、启动、同实例状态、Web HTTP 200、停止及缺席确认。Windows x64、Electron Node 24.20.0 下交替运行优化前后各三次，16,628 文件准入的中位耗时由 9.95 秒降至 8.77 秒，覆盖原文件取得、完整文件库存与 SHA 校验和启动前的 HANDLE、ACL 复核。[取舍与范围](../../../.agents/notes/implemented/bug-fix/2026-11-30-windows-electron-node-startup.md)

优化后的同一候选重跑了构建、归档、按 SHA-256 解包和受管安装。安装前门验证 `kite.exe --version` 与 `kite-tui.exe --help`。本次安装版共享 daemon 启动约 40.4 秒，状态对应同一实例，Web HTTP 200，正常停止后确认 `absent`。受管卸载移除了前门并保留该 Profile 的 SQLite 原字节。

2026-11-29 本机在仅含系统目录的 PATH 下检查安装版 CLI 的流式请求、受管 Shell 和 daemon/Web 生命周期。本次准入调整前，经真实安装指针核对过 Electron Node → 旧 Bun → Electron Node，三次均确认原 daemon 退出。搬迁后的 [平台诊断](../../../scripts/release/unified-platform-probe.ts) 核对普通文件读写、制品内资产原 inode 和摘要、受管 Shell 全树停止、双使用锁、SQLite 3.53.4 和冷读零重放。

准入调整前，同日本机以迁移前干净提交的 Bun 候选与 Electron Node 候选安装并登记，验证五种混用操作都在写入两个 active 或登记之前拒绝。解除登记并同步切换两侧后，实际 CLI 完成 Bun、Electron Node、回退 Bun 三轮请求，原 Store ID 和 SQLite 文件 inode 一致，前一版本的回复实际进入后续请求的模型上下文。独立 Terminal 的归档搬迁、安装、真实 TUI、受管 Git Worktree 和 daemon 停止也已通过。 [登记回归](../../../tests/isolated/unified-agent/cli-registration.test.ts) · [归档安装用例](../../../tests/isolated/unified-agent/terminal-bundle.test.ts)

POSIX Terminal 构建为锁定 `agent-browser` 包中当前宿主的原生程序设置 `0755`，校验 inventory 时使用制品中的实际权限。源依赖及其他包文件按各自的权限规则处理。

Git Worktree 的独立 `tools/git-worktree/worker.js`、无 preload 配置、SHA256 manifest 与空 hooks 目录由 Agent 的同一次 build 发布，Terminal 在 build 时严格校验并纳入原文件库存。空目录由准确 worker/config/manifest 三文件闭包派生；现有 manifest v1不变，搬迁、Windows Native 私有复制和 Native/Terminal 解包只重建这个固定空目录，缺失、内容或链接都不能取得能力。Windows原生 pin 同时固定这份派生目录，保持原祖先和文件验证。

2026-11-06，`8e350f99` 加本轮差量、macOS arm64／Bun1.4.4／Git2.54.0，[完整 Terminal bundle](../../../tests/isolated/unified-agent/terminal-bundle.test.ts)1项1923断言通过：全新构建、归档、源码输出删除、重定位和临时安装后，用安装Bun/公开包和真实SQLite执行 `git_worktree` list/create/remove→5个原Shell Job，完整帧返回真实仓库、创建内容和删除事实，并确认新分支保留，再继续原CLI/daemon/维护旅程。隔离子进程显式使用回环测试代理旁路，避免本机OS SOCKS配置在到达受控Provider前拒绝；生产代理规则未改。macOS Git实际程序在首次Host装配封存，避免Apple调度桩的沙箱外xcrun缓存写入；未扩大权限或放宽异常stderr门禁。Linux/Windows实机制品、完整三平台资格仍未取得。

同日测试修复后，Terminal 整文件3项／1939断言通过，包含真实安装三 action 与只读控制子进程的取消／硬停止负例。Git 准备使用封闭环境、空 global/system 配置与模板/hooks；Git 源和目标保存在仓库持久夹具内，与普通安装目录的成功清理隔离。Worktree 探针超时先沿原 Runtime cancel/drain 收尾并保存阶段、原记录及 ref，必要硬停止只能记 unknown，不能计业务通过；失败默认保留安装目录、HOME、原脚本与资产。其他平台继续归档和资产断言，新增 Worktree 原生探针仅在 macOS 实际执行，没有模拟 Linux／Windows 通过。[完整包测试](../../../tests/isolated/unified-agent/built-package.test.ts)另2项／213断言通过，新增实际 manifest／worker/config SHA 和普通空 hooks 检查，覆盖篡改、文件替代、非空目录与链接负例。

2026-10-24 Windows x64／Bun 1.4.3 会话文件变更的本轮 Terminal 回归已通过。共享 CLI Plan HTTP 回归2项43断言、UI 计划／审核4文件12项71断言，以及真实 [TUI Host](../test/isolated/tui-host.test.ts) 4项54断言已通过。原 Python `termios` 驱动已由 Windows ConPTY／POSIX PTY 共用夹具承接，中文、emoji 与组合字符按真实 console cell 核对，原正文及退出断言保持。[Caller 恢复](../test/isolated/tui-caller-intents-host.test.ts)的 prepared／post-lost 两例、[显式恢复](../test/isolated/tui-recovery-host.test.ts)的原 Run／中断、两种冷重开与报告共五例，以及 [paired 配置](../test/isolated/tui-preferences-host.test.ts)已分别通过。冷启动的 Session reconciliation 独立核对原 Store、Session、准确代次和派生命令身份；丢失回应仅查原申请，业务 POST 和模型不重放。启动先结束旧待批状态，只有用户明确接续且后端验证原边界后才独立回答原审批。

[Planning](../test/isolated/tui-planning-host.test.ts)完整原生回归已通过5项181断言：Unicode probe 与四个原场景全部完成，各场景仍在原30秒内；空闲时实际 Ctrl+L 不新增任何 HTTP 请求，当前完整画面和阅读窗口不变。源码 Host 的9 MB完整正文／导出对照通过1项19断言、65.03秒，核三百万字、折叠展开、两次冻结导出、Windows 私有 ACL 与正常退出，原各30秒期限保持。[正式完整正文／导出](../test/isolated/tui-export-host.test.ts)从整合后的主仓库全新构建通过1项539断言、78.35秒，原90秒总期限与各30秒步骤期限保持。完整资源、三百万字真实终端绘制、折叠展开、两份冻结导出和同两文件原生 ACL 均通过；原 Host 退出0、其 Service 确认结束后，同 Profile 新 paired owner 在72.885秒开始重开、77.271秒就绪、77.401秒完成关闭。模型调用恰两次、审核零次，成功清理候选。保留的27,624,507字节原生终端记录、原阶段时间及正常退出回执覆盖这次完整流程。[MCP 选择](../test/isolated/tui-mcp-pty.test.ts)原完整例已通过1项29断言，核当前普通 `run.start` 原 Command／Run 因果及零 MCP RPC；[Source Review](../test/isolated/tui-mcp-source-approval-pty.test.ts)原完整例通过1项343断言，实际完成暖态批准、拒绝、取消，冷移除与缺失 Workspace 的原结果读取，以及 v16 备份恢复到新 Store 后拒绝旧申请；四个 Host 正常退出、五个 Service 的原关闭回执全部确认。正常暖／冷启动的两次 Session reconciliation 单独核 Store、Session、冻结代次、确定命令 ID 和完整请求摘要；暖态业务请求仍恰九次、冷态零次，缺失 Workspace 的只读 observer 全部 POST 为零，模型、MCP RPC、凭据与地址解析均为零。最新布局已恢复专用面板完整边界，原180秒整例与步骤期限保持。Windows [Shell Job caller](../test/isolated/tui-caller-job-stop.test.ts)在创建 Job 前被真实 `shell_unavailable` 拒绝；[Workflow Question](https://github.com/ferqx/kite-code/blob/840f71b315e5b2a48f370449ddb3dd5048dfdee8/apps/cli/test/isolated/tui-workflow-question-host.test.ts)三例在首次 Work 前被 `workflow_verifier_unavailable` 拒绝，尚未进入相应 TUI 恢复驱动。两者保留独立平台资格限制，不以假后端或缩减原断言代替。

合并远端 `04ce2863f` 后，同环境重新构建并执行上述正式整例，先在87.34秒因最终目录清理失败而失败：539断言及原 Host／Service 退出、重开／关闭均已完成，但夹具启动 PowerShell 查询子进程时，在隔离 HOME 创建了受保护的 INetCache 目录及 junction；准确进程查询没有遗留进程，失败目录保留，不记为通过。夹具现用 Windows 原生进程快照只读枚举同一父进程的直接子进程，保留原存活／退出断言，并仅在清理成功后输出 `retainedRoot: null`。修复后全新候选通过1项539断言、88.53秒，原90秒及各30秒期限保持；原 Host 正常退出0、Service 确认结束，同 Profile 在83.201秒开始重开、87.598秒就绪、87.734秒关闭，模型调用两次、审核零次，候选目录清理成功。保留27,634,105字节终端流及阶段／退出回执；此前78.35秒证据继续只对应合并前的源码。

合并前通过的原生终端记录另沿阶段边界复核：首次 live、元数据接管及第一次导出没有清屏，之后三次重绘分别对应完整正文、折叠与展开；每次均只有一份完整三百万字及原尾部、一条相同身份的用户消息。Tool 展示按展开、折叠、恢复展开变化，最终输入区与光标恢复，没有额外清屏循环或重复历史。原始流没有逐帧时间戳，不据此承诺瞬时画面的停留时长。

本轮候选内的 [PDF Worker 实际 probe](../test/fixtures/terminal-pdf-assets.ts)已使用候选 Bun、候选公开 Files export 和其真实 Worker，在空 PATH／NODE_PATH 下核英文、中文 CMap、分页标签、旋转 PNG 尺寸及一次错误后的继续读取；不从源码运行时回退。该资源闭包证据与 [Files owner](../../../packages/agent/src/tools/files/README.md)的解析验证均不能替代完整终端、搬迁或安装验收。

上述正式通过之前，整合后主仓库的两次全新候选均在原90秒失败：第一次执行521断言，仅确认资源和首份 preview，完整正文、第二次导出与正常退出未确认；第二次执行537断言，已确认全部绘制／导出及原 Host／Service 正常退出，但最后同 Profile 新 paired owner 的重开／关闭未完成。两次失败的准确进程身份查询均无遗留进程，候选与已有证据保留，不能追记为通过。随后移除已证明重复的 Windows 逐文件操作、修正无样式行序列化并采用有界 workspace 构建，经同一完整入口重新构建，才取得本次539断言、78.35秒及最后重开／关闭的通过结果；原时限、正文、权限和恢复断言始终保持。

会话文件新增固定 PDF.js 6.4.299、Canvas 1.0.10 及平台原生依赖。Agent manifest 构建包含 `tools/documents/pdf-worker.js`／摘要；Terminal 继续通过现有依赖闭包物化 parser 的字体、CMap、WASM 与 Canvas，不在运行时下载。本轮源码解析与独立候选 PDF 资源读取已通过，具体解析与错误恢复边界见 [Files owner](../../../packages/agent/src/tools/files/README.md)。这些结果不授予完整搬迁／安装资格，仍按本页独立资格范围记录，不能复用没有这些新资产的旧候选证据。

本地图片工具新增固定Sharp0.35.5及平台native依赖，Agent build产出`tools/images/image-child.js`／摘要，运行时不下载。当前源码树外离线闭包验证实际复制Sharp及已安装平台companion，在空PATH／NODE_PATH下读取并核缺失／篡改拒绝；证据归[Files owner](../../../packages/agent/src/tools/files/README.md#当前验证与性能)。这不是完整Terminal候选构建、搬迁或安装结果；包含新增图片资产的完整制品资格仍须单独取得。

Windows 的完整原文件 owner 现可由同进程 verifier/归档复用；每次仍扫描准确库存、全部 SHA 和原对象/ACL，复制、错根、关闭或部分关闭的对象不提供权利。归档从原 HANDLE 读完整字节，压缩后复验保持。私有批量写入仅合并祖先持有，CREATE_NEW、每文件 Flush 和关闭未知保资源的合同保持。AI/Agent/Service/UI 的[明确普通 JS 构建声明](../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)减少重复 npm 文件，React/React DOM、原生资产、WASM 和 jsdom 动态资源仍完整物化；构建扫描残余 bare import，并保安装声明图的原 manifest 摘要和许可全文。CLI renderer 与 hooks 共用 UI 的 Ink 入口。安装前门的错误出口优先保留有界业务 `code`（如 `owner_busy`），未知细节仍只返回原封闭 fallback；不把维护忙拒绝误写成注册失败。

根 `npm run agent`／`npm run tui` 使用固定 `dist/unified-terminal`，先执行 `npm run release:build`。缺候选路径现沿同一结构化资产错误返回 `terminal_bundle_unavailable` 并说明构建／开发命令；纯帮助、版本和非TTY拒绝仍先于候选与Profile访问。取锁、完整闭包验证和原finally释放保持，不自动构建或转向源码。日常源码调整使用 `npm run build` 后 `npm run cli:dev`／`npm run tui:dev`，步骤见[本地开发](../../../docs/development/local-development.md)。

在已经安装仓库依赖的 checkout 中，当前 CI 使用 Bun 1.4.4；本轮 Windows 定向对照范围见[运行时升级记录](../../../tests/README.md#运行时升级与模型连接池)，各平台完整发行资格仍须独立取得。所有目标路径由调用者明确指定；构建与解包目录、归档和校验 sidecar 必须不存在，安装 prefix 必须是新的目录或本工具已经标记的安装根。下例的占位路径需要替换；SHA256 使用 pack 返回的准确值。

```sh
bun run release:terminal build --directory /absolute/output/candidate
bun run release:terminal verify --directory /absolute/output/candidate
bun run release:terminal pack --directory /absolute/output/candidate --archive /absolute/output/terminal.tar.gz
bun run release:terminal install --archive /absolute/output/terminal.tar.gz --sha256 <SHA256> --prefix /absolute/install/kite-terminal
/absolute/install/kite-terminal/bin/kite --help
/absolute/install/kite-terminal/bin/kite-tui --help
bun run release:terminal rollback --prefix /absolute/install/kite-terminal
bun run release:terminal uninstall --prefix /absolute/install/kite-terminal
```

[命令入口](../../../scripts/release/terminal.ts)先核对完整参数。`install` 先在自己创建的临时目录验证并解包，再发布到明确 prefix，最后清理该临时目录。`unpack --archive … --sha256 … --directory …` 可独立物化候选；它不安装。archive SHA256 与 candidate ID 不同：前者绑定压缩字节，后者绑定完整 manifest 字节。输出 JSON 保留这两个实际身份，不从版本文字推导身份。

安装器不修改 PATH、shell 配置或应用数据，也不启动、停止或替换已有服务。POSIX 运行入口是明确 prefix 下的 `bin/kite`、`bin/kite-tui`，Windows x64 的新实现使用 `bin/kite.exe`、`bin/kite-tui.exe`；无需系统 Bun。Windows 原生资格尚未取得，具体范围见下节。默认数据根为 `~/.kite-code/unified-agent`、profile 为 `default`，不读取旧正式配置或数据库。测试必须显式使用隔离 `--data-root`、工作区与固定 Provider。运行参数及 paired/shared 行为复用 [CLI owner](../README.md)，安装不会补齐尚未迁移的旧产品能力。

## 制品闭包与身份

构建器生成 Trajectory、Trace SDK、AI、Agent、Client、UI、Service 和 CLI 的运行代码。新建 POSIX 候选封入锁定的 Electron 分发、SQLite Worker、迁移、Shell/MCP 监督资源、Web extractor 和 Web 静态资产。Workspace 的 exports 指向构建后的 JS，CLI/TUI 通过公开 CLI 子路径加载并保留各 workspace 的 npm 解析位置。 [构建器](../../../scripts/release/terminal-bundle.ts)

Windows 同次候选最多并发构建两个 workspace；每个包只读取源码／已安装依赖，并写入自己的准确 outdir，同一包内的 build segments 保持串行。任一失败后不再领取其他包，等待全部在途包及其原子进程退出后才执行原失败清理；退出结果未知返回 `terminal_build_close_unconfirmed` 并保留候选。POSIX 仍逐包构建。许可全文、残余 import 扫描、exports、完整库存和 SHA／原生权限 verifier 均不跳过，也不复用旧候选。真实子进程[顺序与失败回归](../../../tests/isolated/unified-agent/terminal-workspace-build.test.ts)核最多两包、六份独立原输出、逐包段顺序，以及一包失败后原兄弟包完成、所有原进程确实退出才清理。

Windows 候选测试由现有私有目录夹具创建 `root/build/candidate`；准确 `root` 与 `build` 均属当前 SID 私有 DACL，避免将系统 Temp 的宽权限当作候选父目录资格。已有目录不被修复权限，原祖先／对象／ACL 准入保持。[构建子进程](../../../scripts/release/terminal-bundle.ts)在原有限 PATH／LANG 之外仅传递调用者显式设置的 `CARGO_HOME`、`RUSTUP_HOME`，隔离应用 HOME 不另选新工具链；正式候选测试核隔离 HOME 未生成 `.cargo`／`.rustup`。这不改变运行时资产选择或授予任意环境变量透传。

清单物化的 Windows 完整字节读取现使用至多8个异步 reader，每个复用1 MiB缓冲区，逐文件读到 EOF 并计算完整 SHA-256，实际字节数必须与本次库存大小一致；增长、截断或读取失败均拒绝。所有 reader 都完成关闭尝试后才允许失败清理，关闭结果未知时保留整个候选并返回 `terminal_inventory_close_unconfirmed`。此处不再重复改写不能证明 Windows 私有性的 POSIX mode；完整原生对象／ACL／库存／SHA verifier 仍在清单生成后执行。POSIX 原 chmod 和完整读取路径保持，不缓存旧源证明或跨构建摘要。

本机诊断中，补齐已内联 UI 依赖声明后，一份候选由15,170文件减至4,267文件；优化前约36.44秒库存阶段中 `readFileSync` 占35.40秒，热读同候选约1.81秒，说明冷文件读取是当次瓶颈。500个新建同类文件的有界并发对照为436毫秒、串行为2,344毫秒，完整 SHA 相同；原生逐文件 pin／hash 对照更慢，未采用。异步读取后的实际完整候选约33秒生成 manifest、约46秒进入 Provider／PTY，这些是该机器和候选的分段观测，不是跨平台性能承诺或90秒整例通过。定向故障验证覆盖打开失败、读取失败、增长、截断和关闭失败：正常路径最多8个原 reader，其他失败均等待所有已打开对象关闭，关闭未知保留候选。

[依赖复制器](../../../scripts/release/terminal-dependencies.ts)按已安装包的物理依赖图复制实际版本、正文、资源与许可证；每个包保留自己的依赖边，支持 peer、多版本、alias 与循环。POSIX 只允许指向候选内部的相对链接。Windows 采用全部普通文件的物理展开，以实际共同 `node_modules` 祖先放置每个查找名的确定默认源节点；版本或 peer context 冲突仍在局部放置准确源节点，原本缺失的 optional／peer 名称不提升。保留资源及许可证，不按版本文本合并不同源节点；同版本循环复用原祖先，无法有限表达的多版本遮蔽循环明确拒绝。它不在运行时搜索 checkout、全局 node_modules 或 PATH Bun；manifest 固定实际文件字节，并不证明 npm 来源或锁文件真实性。

Windows 文件复制复用目录递归已创建的父目录，由原生 CopyFile 保留源只读属性，不再逐文件重复创建同一父目录或改写 POSIX mode；包根、目录与链接分支的创建和拒绝检查保持，最终原生 ACL／对象身份／全部 SHA 验证保持。POSIX 原路径不变。本机600个实际依赖文件、共4.34 MB的两轮正反序对照中，原复制为695／728毫秒，去掉两项重复操作后为453／469毫秒；3,600份目标逐一核完整 SHA、mode 和原生私有权限，只读与可写源的 Windows 文件属性也一致。这是局部成本证据，不能代替完整候选的原90秒门禁。

发行构建按目标平台和架构物化多平台包的原生资产。`agent-browser` 从锁定的可选平台依赖中选择当前目标的原生程序，物化到主包的 `bin` 下，Linux 还按 glibc 或 musl 选择。`tree-sitter-bash` 复制当前目标的 `prebuilds`，同时保留 Shell 策略使用的 WASM。原 npm 入口、manifest、许可和其余资源按原图复制。Native 随内含 Terminal 交付同一闭包，[物化回归](../../../tests/isolated/unified-agent/terminal-dependency-materialization.test.ts)核对目标目录和保留文件的原字节。浏览器运行资格见 [Browser owner](../../../packages/agent/src/tools/browser/README.md#范围与可用性)。

共享 UI 的 Desktop 产物已内联唯一的 `@hugeicons/core-free-icons`；builder扫描全部生成 JS，拒绝残留该包或子路径的外部引用，然后从生成 UI manifest 与该 workspace 的复制边中移除这条已内联普通依赖。peer、optional、workspace 不能借此跳过；其他 npm 包若真正依赖它仍按原图复制。UI exports、其他解析边和原许可证继续保留，详见[UI build owner](../../../packages/ui/README.md#原桌面展示层)。新闭包的每个实际文件仍由同一完整 verifier 核验，未添加运行时豁免或内容缓存。

UI 的 [bundled 声明](../../../packages/ui/scripts/bundled-dependencies.ts)另补 `github-slugger`、`lowlight`、`mermaid`：它们已在实际 Desktop JS 内联，移除的是多余 npm 复制边。候选 [Markdown 资产验证](../test/fixtures/terminal-markdown-assets.ts)扫描全部生成 JS，核三包没有残余外部 import，并检查各包原 manifest、许可／通知全文及 Desktop 许可文件的准确字节。KaTeX 仍按外部依赖物化，CSS 与其全部引用字体逐字核对；不因图减小省略这些资源或 native／PDF 依赖。

manifest 中声明的裸 npm 名称必须按包自己的实际解析位置复制，即使与 builtin 同名；`punycode` 包的 `punycode/` 调用不由 runtime builtin 代替。只省略显式 `node:`/`bun:` 依赖，必需包缺失拒绝构建，不从 builtin 名称推导可用。实际候选 JSDOM/parser 的运行资格与文件清单完整性分别核验。

[完整选择器](../host/terminal-artifact.ts)核对闭合 manifest、native platform/arch、每个文件大小/SHA256/mode、目录祖先与链接实际目标。未知文件、空目录、外部 hardlink、循环或外部 symlink、缺失资源与篡改均拒绝。manifest 的 source commit/dirty 是构建诊断；完整制品身份由 manifest 和它约束的字节给出。清单及 archive sidecar 均未签名，完整性不能等同发布者身份或生产资格。

[归档器](../../../scripts/release/terminal-archive.ts)只写普通 tar 文件，POSIX 链接以 manifest 声明保存。解包先核明确传入的 archive SHA，再拒绝 traversal、真实 tar link、重复路径、坏 PAX 与文件/链接祖先冲突；POSIX 重建已核对的内部链接后再次完整验证；Windows 清单与解包均拒绝链接，并以当前 SID 私有 DACL 新建对象。默认解压字节上限 1 GiB，API 可明确指定其他正整数；这是外部归档输入边界，不是 Agent 执行额度。归档/sidecar 使用排他创建，拒绝覆盖既有文件或链接。归档与安装输出不能位于输入候选内部，包括现存祖先别名。

`--archive` 可选择 `.tar.zst` 或 `.tar.gz`。Zstandard 的长距离匹配可复用相隔较远的相同字节，适用于 Bun 运行时与 standalone 校验器中的公共代码。安装和解包按压缩头识别格式，Zstandard 要求一个完整帧和不超过 128 MiB 的窗口。两种压缩都进入同一 tar 解析、默认 1 GiB 解压上限和完整清单校验。[归档回归](../../../tests/isolated/unified-agent/terminal-archive.test.ts)覆盖字节回读、截断、串联帧及输出上限。

## POSIX 安装生命周期

安装器使用独立 `.install.lock`、managed marker、`releases/<candidateId>` 和唯一两行 `active` 文件；两行分别为 current 与 previous。新候选在独立 stage 复制、完整校验，文件和目录自底向上 fsync 后 rename，同步 releases，再持久发布 active。新安装根的父目录项也同步。已存在候选只复验，不原地覆盖；失败前已经存在的 active 不被改成未校验候选。

安装启动脚本只读取一次 active，清除 `NODE_PATH`、`NODE_OPTIONS`、`BUN_OPTIONS` 和 `ELECTRON_RUN_AS_NODE`，再经固定入口以包内 Electron 的 Node 模式运行。候选缺少该入口时，前门返回 `electron_node_runtime_required`。业务启动取得同一候选的 shared 使用锁再执行完整核验。纯帮助、版本、trace 和 TUI 非终端拒绝仍在完整验证和 profile 创建前返回。独立 Service 与 daemon 各持有使用锁，CLI 退出后，仍在运行的 daemon 会阻止卸载。 [Agent 平台](../../../packages/agent/src/platform/README.md)

升级只影响后续启动，原进程保持原 candidate。回滚完整验证 previous 并确认其使用 Electron Node 后交换指针；它不恢复旧数据库或回放业务意图，本轮只验证相同新基线格式的候选组合，不宣称任意未来格式均可回滚。用户应先通过原实例的公开 `server stop` 结束要卸载的 daemon。卸载完整枚举已管理内容、拒绝未知条目/坏 active/坏候选，取得所有候选 exclusive 使用锁后重命名安装根再删除；任何 live lease 都立即拒绝，不强杀或猜测进程。独立 profile 数据保留。

## Windows managed Terminal 当前实现

当前CI基线已按[运行时对照](../../../tests/README.md#运行时升级与模型连接池)选择Bun1.4.4；实际Windows sealed Bun、固定配置与standalone verifier在原1.4.3和新1.4.4均通过。两版内嵌SQLite均为原已审查3.53.4/sourceId，精确来源及原PE／System32／no-delay规则未放宽。此定向结果不替代下述完整安装／维护、Native或三平台门禁；历史候选和旧资源census保持原环境范围。

2026-10-17 范围审查按[因果分组](../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md#scope-review)核对连续任务，撤回 Linux/macOS CI、formal soak 和实验 census 的版本迁移，只保 Windows Bun1.4.3；工具 smoke 恢复原每命令20秒。同进程借用新增库存反例先红后绿，许可记录补保完整原 manifest，不能以摘要代替仅在 manifest 内的声明。

审查使用完整候选 `e9046c4e26d627ba99875131733a19d16545f71f45c8723af25a37ba88bc6e0a`（2,225文件）。真实安装 r22 已通过归档、安装、一次 Model、冷读、原媒体/config/preferences 的 backup/inspect/status/restore/GC，再实际 start/status/Web；之后在原110秒业务截止拒绝。失败 stop 于113.596秒返回0，原 HANDLE 确认为 dead 且 record 撤除，总120秒未扩大；这不是完整 daemon/安装通过。Native 的第三冷窗口和维护仍受[其原门禁](../../desktop/docs/native-release.md#windows-managed-native-当前实现)阻断。更早记录保原输入范围，不覆盖本轮未执行或失败的分支。

补齐原 manifest 许可来源后，r23 完整构建及校验候选为 `9f594260a611c2c5742785daa46cf7a681711fadcce7f5885e5f340e073c7025`（仍2,225文件）。五个 bundled workspace 的481份原 manifest 均核准确SHA及通知全文，其中7份只有 manifest 许可声明，不能省略。修正跨平台测试路径后，原发布八个完整文件在 Windows 40pass／6原平台skip／0fail，包含原20秒每命令 smoke；这不把上一候选的 installed／TUI 失败改记为 r23 通过。

Windows x64 的 [安装 owner](../../../scripts/release/windows-terminal-install.ts)提供 build、pack、install、rollback 和 uninstall 命令。prefix 使用当前 SID 持有的准确本地盘符路径。UNC、短名别名、reparse、hardlink、未知条目和其他用户可写权限都会被拒绝。format=2 marker 固定首个候选的 `kite.exe`、`kite-tui.exe` 和 `terminal-verifier.mjs`。私有 `bin/runtime-candidate` 记录该候选的摘要。后续同运行时安装更新及回退只发布 current/previous。使用旧 Bun 前门的安装需要重新安装到 Electron Node 前门，原 Profile 保存在安装目录之外。

固定 `kite.exe` 和 `kite-tui.exe` 由原生第一阶段提供。它清理注入环境，固定自身、`terminal-verifier.mjs` 和首装候选的 Electron 完整目录，再以这份 Electron 的 Node 模式启动验证器。验证器恢复调用方目录，取得 selection SH 后核对 marker、current、使用锁和完整清单。独立模式执行活动 Terminal 的 Electron Node，Native 登记模式在核对双方安装锁、登记及选中的两个候选后，将已核 ID 转交 Native C 前门。已安装 `kite maintenance` 与 `kite server` 都使用所选候选的 Electron Node，帮助和版本同样通过准入。子进程生命周期保留原文件和使用权，关闭未知保留原所有者。 [原生前门](../../../scripts/release/native/terminal-launcher.cc) · [Node 验证器](../../../scripts/release/entrypoints/windows-terminal-verifier.ts) · [Native owner](../../desktop/docs/native-release.md#windows-managed-native-当前实现)

第一阶段使用静态 CRT。构建器继续要求闭合系统 DLL import、无 delay import 与 `DependentLoadFlags=0x800`。这些前门约束要求 Windows 10 RS1+。 [构建器](../../../scripts/release/build-windows-terminal-launcher.ts) · [Microsoft 编译器合同](https://learn.microsoft.com/en-us/cpp/build/reference/dependentloadflag?view=msvc-170)

以下两段记录迁移前的 Bun 验证器。旧版对私有 console 副本及 compiled helper 使用完整 pin，并将经严格验证的 RVA v2 delay descriptors 转为普通 import descriptors。转换只复用原 delay descriptor 的只读非执行存储，保留原 IAT／INT 地址、代码、节布局、文件长度和 Bun 嵌入程序。bound／unload 状态、未知属性、路径或重复 DLL、别名／重叠／重定位冲突、空间不足、缺字段均拒绝，转换后的 delay directory 必须为空。原 Bun 不修改，不能修复任意既有 ACL 或补造 LoadConfig。实测 Bun 1.4.2 的 11 组 delay imports 可转换。 [历史构建决定](../../../.agents/notes/implemented/bug-fix/2026-10-16-windows-bun-eager-system-imports.md)

旧版 `compileWindowsVerifier` 在持续 pin 的私有 Bun 子进程中编译，关闭配置自动加载，等待实际退出后核对输出权限。Bun 1.4.2 的编译产物沿用编译进程 executable 的权限，单独传 `compile.executablePath` 无法保证输出私有。standalone 的 `import.meta.main` 为 false，共享入口按安装映像名分派 Terminal 或 Native。旧制品以 `windows-frontdoor/terminal-verifier.exe`、`native-verifier.sha256` 和 `bin/terminal-verifier.exe` 绑定验证器，组合 Native 复用同一验证器字节。C 编译中间文件单独暂存。历史 Bun 运行参数固定 `--config=<包内空配置>` 与 `--tsconfig-override=<包内配置>`，实际回归同时核对入口正文已经执行及 cwd preload 未运行。 [旧验证器入口](../../../scripts/release/entrypoints/windows-verifier-main.ts)

验证器以 BigInt 的 `dev/ino` 比较 NTFS 原文件身份，保留单链接、完整 hash 和库存、ACL 与原 HANDLE 检查。

Windows 归档与安装有限夹具使用真实私有 SID 目录、junction／hardlink 拒绝反例、ACL 宽权限反例和准确 `.exe` 资产及外部协调锁位置；不靠 `chmod` 代证 Windows 权限。跨平台专用测试的夹具时限允许真实 Windows I/O；[release smoke](../../../scripts/release/release-smoke.ts)采用 Windows 私有 pipe、空 PATH、固定配置及原每命令20秒预算，保原实际 daemon／Web／stop 断言。该预算不改变下面 installed qualification 的120秒整链／30秒命令，准备阶段超时也明确失败，不计完整安装通过。精确身份、夹具与共同祖先的取舍归[发布合同决定](../../../.agents/notes/implemented/testing/2026-10-17-windows-release-contracts.md)。

selection EX、候选 use SH/EX 位于 prefix 外的稳定私有协调目录，卸载后仍保留同一键，不与 Profile 混用。安装 stage 也在该目录，以本调用登记的有限库存清理；复制使用新私有文件、真实短写/Flush，完整验证后同卷原生移动并读回 active。Windows syncDirectory 不冒称 POSIX fsync 或断电持久性。运行 A 时发布 B 不替换 A 的权威；父 CLI 与实际 paired Service 分别持原候选 SH/完整文件 pin，至实际子进程退出才关闭。精确 HANDLE 关闭未知时保真实锁，不以 error 当关闭证明。

卸载在 selection EX 和全部候选 EX 下，以完整库存一次取得原 DELETE-purpose 对象，whole verifier 复用同一 owner，而不关闭后重开普通 scope；核 bootstrap、全部候选与原指针后按原对象逐叶删除，确认原根消失才释放。取得 DELETE owner 后清理未知或删除部分完成都保 EX 至准确收尾/宿主退出，没有递归路径删除兜底。安装与卸载不接收应用 data-root，因此原用户 DB/config 保留。损坏拒绝、版本切换和未知发布不自动选择恢复方向；本实现没有补造通用断电修复。

2026-10-17，在基于 `af6cfad2` 的本任务未提交 diff、Windows x64／Bun1.4.2／Rust1.97.1 MSVC 环境，实际 `buildTerminalBundle` 使用新建私有目录内与当前 Bun 完整 SHA 一致的输入，构建并完整验证39,306文件候选 `a1526b6e56d892a0271b5b00f8b9077a73ba56d0d6027d0ece170064b19387f3`；实际 C 第一阶段与 compiled verifier 已生成并通过原 PE 门禁。该同包 verifier 真实启动后执行原准入，缺安装身份以1及 `terminal_windows_frontdoor_invalid` 拒绝，未超时或强制终止。原 nvm 输入权限不合格的拒绝保持，不修改原安装 ACL。候选自带 Bun 在空 PATH、隔离 cwd 下执行 `entrypoints/cli.js --help/--version`，并通过候选公开 Files 入口创建、发布、完整读回和删除1,450,000字节 Unicode 文件；不引用源码、编译器或内部未导出模块。

`bun test tests/isolated/unified-agent/windows-terminal-launcher.test.ts tests/isolated/unified-agent/windows-terminal-runtime.test.ts` 整文件6项116断言通过：真实 Bun 与 standalone 在 cwd／EXE目录同名 DLL 阴影下运行 SQLite、crypto、HTTP，source删除后嵌入程序继续运行，未封闭输入和覆盖既有输出均拒绝；另实际编译 Terminal／Native 两个正式 verifier entry，缺少安装身份必须执行原准入并以1拒绝。根 typecheck、边界、workspace／测试归属、文档检查及 CI 合同21项332断言通过。扩展执行 release job 的旧有限安装／归档合同在 Windows 有32项失败，涉及 `/private/tmp`、POSIX mode／fixture 布局，不能计为通过；本轮未改变这些独立夹具，也未 dispatch Actions。

同一候选的实际 gzip 归档为153,902,005字节，SHA256为 `a258e36039ca2e0ce78874bbf20a78055c81cc76a523cf33440c3b5adbffd35c`。实际 `packTerminalBundle`／`unpackTerminalBundle` 完成普通归档、私有逐文件物化及搬迁后的全量验证，39,306清单文件和 candidate ID 保持一致；搬迁后再次执行上述空 PATH 的 CLI／1,450,000字节 Files 探针和同包 verifier 原身份拒绝，均自然退出，未超时或强制终止。将三个准确前门文件复制到新私有 `bin` 后，实际 C→verifier 创建链自然退出1并报 `terminal_windows_install_identity_mismatch`，证明正确进入原安装身份检查；这项缺 marker 的拒绝不代替正式安装验收。

后续基于 `4172d483` 的本任务未提交工作树构建并全量验证新候选 `5d46e164e8828f78e4cbe7f2cf6d9e26f694c9a472fd59a92953c788c3733261`，共同祖先布局为22,309清单文件。完整锁图4项／142,679条断言核每条原解析边、所有资源字节、缺失optional与搬迁解析；同包公开Files入口在空PATH下通过1,500,000字节Unicode创建／完整读回／删除，Node-API资产的Bun／Node搬迁及损坏拒绝另有2项／55断言通过。Bun1.4.2的 `--tsconfig-override` 仍会输出实际已观察的内部directory-mismatch诊断，未隐藏或移除固定配置。

再修正实际HANDLE共享保护后，新建Terminal候选 `16a4041941db8870d828a492adbf6dce37d51704ae18618e7803d613d2687050`（22,309清单文件）已实际MSVC构建并全量验证。原生最终路径在持原祖先下核验，不再JS逐叶重复预先realpath；完整内容扫描在Windows使用native realpath，保同一canonical/别名、single-link、精确身份、全字节SHA与库存检查。候选文件请求真实GENERIC_READ，祖先请求FILE_TRAVERSE，锁文件仅请求LockFileEx所需读取权，不放宽write/delete sharing。五个完整归档/安装控制文件再次32pass/283断言；这是有限32项测试，原失败集合中的完整smoke仍另计。原对象反例、C/Node-API同步与Native配套生命周期归[持久决定](../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-original-object-sharing.md)。

该新候选实际归档126,006,927字节，SHA256为 `a1d705f90eada7403e87ccdd8d5556ffcffb7ad2bd580535121f4e0b87d2aa86`，已独立重算核对。完整Windows安装调用者在392.121秒的pack准备后以原120秒门禁拒绝，尚未进入unpack／install；这是失败证据，不计安装通过。原七文件重跑为35pass／6项原POSIX平台skip／1fail，原32项失败中31项已修复；剩余完整smoke已实际定位 `daemon_startup_unknown`，原15秒确认前完整准入尚未结束，随后递归清理又被live对象拒绝。失败smoke现保留原错误、清理错误、私有根和原lease，不能据stop返回absent删除仍在启动的对象；[隔离回归](../../../tests/isolated/unified-agent/release-smoke-ownership.test.ts)核两种反例。3个准确本轮测试实例之后均经公开stop及原FILETIME核为dead，未强杀开发桌面或删除未知根。正式120秒／30秒命令、业务准入及原关闭期限不变，当前完整Windows安装资格未取得。

最终七文件再次整跑为35pass/6项原平台skip/1fail、374断言；fresh smoke使用新候选 `661143b2ce99036c591f7b505fbaff834d87d2d8171ecdce0fcf697407ee325b`，全例443.771秒，仍保原 `daemon_startup_unknown` 与实际Bun directory-mismatch诊断。失败没有再被递归删除错误覆盖，原私有根和lease保留；晚到的同次daemon随后按准确build/profile/workspace/pipe hash/原FILETIME匹配，经公开stop返回0并核原birth为dead，准确候选已无live进程，未删除证据或终止开发桌面。原32项失败仍剩该整包smoke一项，不能把五文件有限32项全绿表述为全部问题已解决。

其他构建和整组回归结束后，单独对 `16a40419…` 执行原完整Terminal安装caller，仍在275.019秒的pack准备后以原120秒门禁拒绝，未进入unpack/install。实际归档126,008,695字节，SHA256 `c7c6218b18591301962cb6415f0c2668c521972eaf47f38a66ed8178d6c71fb9`，已独立核完整字节/sidecar/clone manifest。另对同候选22,310项原字节逐项核SHA后在内存单独计时，读取3.203秒、Bun.Archive constructor3.442秒、bytes完成6.746秒；该诊断不含准入/原对象/发布，不能代正式pack或安装资格，只用于把后续排查聚焦到完整准入和原生对象路径。没有据此删除跨await复核或扩大门禁。

完整 installed 生命周期仍须独立执行。显式 [qualification 工具](../../../tests/fixtures/unified-agent/windows-terminal-installation.qualification.ts)消费已构建候选，核前门、环境拒绝、真实 paired Run、A 保锁时发布 B／回退及冷读零重放、全部 EX 和卸载保数据。真实 Run 期间 busy backup 拒绝，退出后以同一 `kite.exe` 完成 backup／inspect／status／restore／status／GC及新 Store 原完整历史冷读，核原媒体和 config／preferences 字节、旧 Store 拒绝与零重放。前门 GC 只核 referenced／recent保留，过宽限删除由维护 owner 的 Windows 公共用例单独验收。

正式 Daemon 使用当前 SID 私有 pipe、原 record 和 kernel process HANDLE，保留 HTTP 生命周期和共享 CLI 准入。安装版 `kite server` 先核选中候选，以其 Electron Node 启动固定 daemon 入口。启动父持候选 SH 和原文件 pin 至子进程实际退出或准确交接。Daemon 与只读 preflight 在 endpoint/Store 前取得独立使用权，pipe、record 或候选关闭未知时保留原所有者。现有验收覆盖 B 的 start/status/Web、回退 A 时继续复用 B、共享 Model、detach 和 busy、明确 cancel restart 后原进程退出、新 A 冷读零重放、正常 stop 及两候选 EX。新版 Windows 原机仍待执行该链。 [Daemon 编排](../host/daemon.ts) · [安装版 Daemon 验收](../../../tests/fixtures/unified-agent/windows-daemon-qualification.ts)

B仅修改manifest版本标签，TUI仅help/version；此工具即使通过也不代证跨代码、PTY、Native、Shell/stdio MCP、完整恢复发布窗口或RSS。release candidate准确命令和先MSVC后Terminal build顺序保持，按用户安排留重构后Actions验证。本机mock/依赖布局/PE字节只证各自断言；长期取舍及未完成验收见[安装提案](../../../.agents/notes/proposed/architecture/2026-10-10-windows-managed-terminal-frontdoor.md)和[私有Daemon决定](../../../.agents/notes/implemented/architecture/2026-10-02-daemon-private-bootstrap.md)。

## Windows installed TUI 正式调用者

独立 [完整 TUI qualification](../../../tests/fixtures/unified-agent/windows-installed-tui.qualification.ts)消费 release job 的准确 Terminal／Native 已构建候选，先安装 Terminal，再把 Native 注册到同一个稳定 `kite-tui.exe`。两种选择各使用实际所选候选内的 SQLite reader／Electron Node／TUI／Service，分别核同一 Store 的独立原会话；不借源码 Store 或全局运行时。前门环境和 Workspace 预加载污染不进入产品，用户 HOME／Profile 保持私有。原仅 help/version 的 Windows installation 工具仍保其原范围，完整 PTY 由这条单独必需调用者负责。

每种选择沿真实键盘完成普通任务、普通界面的完整正文自动读取、含已加载原思考的 Markdown 导出、准确原第二项任务 Ctrl+C、未提交 Unicode 草稿及 Ctrl+Q 正常退出；同一稳定前门冷启动读原草稿、全文／思考和完整 Command／Run／Execution，Provider／持久游标／journal／配置零重放与原字节保持。该 qualification 不启用测试诊断，最新 VT 解析缓冲按原全文与唯一尾标记绑定 complete Message，核完整正文及完成后的 Thinking 摘要；完整思考以原输出及导出逐字核验，不要求屏幕展开，也不能拿历史 stdout 确认当前画面。诊断模式的精确 ID 展示及 preview→Ctrl+O 读取门禁由[隔离 host 测试](../test/isolated/tui-host.test.ts)验证。第二项已取消 Model 的合法未完成 preview 保留。

[ConPTY driver](../../../tests/fixtures/unified-agent/windows-installed-tui-pty-driver.ts)由 [PTY owner](../../../tests/fixtures/unified-agent/windows-installed-tui-pty.ts)通过创建前原 Windows Job 启动，再执行真实 80×24 `Bun.Terminal`。原成员 HANDLE／FILETIME／映像核 TUI／Service 和注册 Native 前门归属，数字 PID 只定位已证成员；普通退出须产品／PTY exit0、全部有序输出和 EOF、原 Job0／wait／strict Close 且未请求 Terminate，强制收尾不计成功。各模式独立 120 秒、每 PTY 30 秒、写操作最多 10 秒，失败保首次错误和原 owner。

运行命令为 `bun run tests/fixtures/unified-agent/windows-installed-tui.qualification.ts --terminal=<absolute-terminal> --native=<absolute-native>`；workflow 在双方完整 build／verify／smoke 后强制执行，守卫拒绝删步骤、错候选／平台、过滤、忽略失败和顺序错误。最后 Native 撤登记恢复独立前门，两者卸载保原 Store／配置／九份 TUI 私有数据。该链未切换两个真实代码候选，不代跨代码、Shell／MCP、完整恢复发布窗口、RSS／全资源或阶段门禁。当前 macOS 仅完成源码／CI／适用原测试，Win/Linux 实机按用户安排交后续 GitHub Actions；[持久取舍](../../../.agents/notes/proposed/testing/2026-10-11-windows-installed-tui-caller.md)与 [准确证据](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11windows-installed-tui-私有持久化与正式调用者)保资格未闭合。

## Windows 真实代码升级与冷回退调用者

以下保留固定 Bun 前驱的历史组合及原调用合同。当前发布使用 Electron Node 的安装、版本选择和维护整链，固定 Bun 前驱已退出发布门禁。

[统一调用者](../../../tests/fixtures/unified-agent/windows-cross-version.qualification.ts)消费同 release job 已 build／verify／smoke 的准确 Terminal／Native，核对 Native 内层保留的相同运行资产和清单。固定 [兼容前驱](../../../tests/fixtures/unified-agent/compatible-predecessor-input.ts) 为 `4a4c0e440b2098e5b4ec58c5831452773b39228f`，仍核对审核过的锁输入和原迁移摘要。该前驱仅支持当时的 `0001`／`0002` 基线。遇到跨运行时比较时，调用者先证实原 prefix 拒绝直接切换并保留 active，再让两个独立安装依次冷读和续写同一隔离 Store。同运行时仍经过原指针回退验证。当前 Windows 原生资格待实际执行。

[Terminal 链](../../../tests/fixtures/unified-agent/windows-terminal-cross-version.qualification.ts)从稳定 `kite.exe` 执行 A 原任务，原 A paired CLI／Service 和使用锁仍 live 时选择 B，正常退出后 B 读取原历史并明确继续，再冷回退 A 读取 B、继续原会话，最终 B 冷读全部三任务。B 的352041 UTF-8字节完整 Unicode 正文必须实际进入回退后 A 的新 Provider 请求。各自安装候选的公开 Runtime 读取普通完整短正文及 sealed 长正文，核原 Store／Command／Run／Execution、完整 body／bytes／hash／出处及 readonly 游标；正式 `context read` 核完整原消息身份，不冒称该页面打印 sealed 全文。冷读零模型重放，指针切换不恢复数据；原 Job／HANDLE／FILETIME核进程，成功必须实际 exit0、双流 EOF、自然 Job0／未 Terminate、严格 Close、所有候选 EX及唯一卸载保原 DB／config。

执行 `bun run tests/fixtures/unified-agent/windows-cross-version.qualification.ts --terminal=<absolute-terminal> --native=<absolute-native>`；统一绝对期限1140000ms，分别保物化180秒、Terminal360秒／每命令30秒、Native基础420秒和维护180秒，并包含收尾。原同代码安装120秒、TUI及POSIX调用者／预算／断言保持；原 CI 步骤位于三条 Windows caller 之后，曾核准确双输入、六个无条件 build／verify／smoke、真实 Windows matrix／MSVC 和顺序。当前源码与macOS读取验证不授Windows原生资格；当前原生安装和回退按 [发布门禁](../../../docs/active/release-control.md#winlinux-后续-actions-接线) 验证。Native窗口与维护行为归[Native owner](../../desktop/docs/native-release.md#windows-managed-native-当前实现)，准确证据归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11windows-真实代码升级与冷回退正式调用者)。

## 验证边界

macOS arm64 实测新版 Terminal 从归档搬迁后安装、升级、回退并保数据卸载。迁移前的实际 Bun 1.4.4 制品离线核验通过，新的安装和 smoke 入口均拒绝该制品，拒绝安装时未创建安装根。

当前使用[新版安装准入](../../../tests/isolated/unified-agent/terminal-install.test.ts)核对旧运行时拒绝，并通过[真实安装链](../../../tests/isolated/unified-agent/terminal-bundle.test.ts)核对 Electron Node 候选的版本切换、数据和退出。以下固定前驱组合及锁输入记录供历史追溯。

2026-10-26 全量修复重新核对了前驱资格：POSIX 完整往返改用真实提交 `12628a616e7614cbd60666d71896b1db9f74b0f5`，其12项 manifest／lock／patch 输入全部与当前原字节一致，六份 `0001`–`0006` SQL 同时核历史字节、当前字节及固定 checksum。该版本早于当前 Model 输出公共投影修复，仍须证明实际 Agent／候选不同、原源码干净及由自身 builder 构建；没有改写旧 reader 或数据库。旧 `4a4c0e440` 只有当时的恢复审计迁移，不能再把它当作当前新增迁移后的可回退版本；其原输入守卫和历史证据继续保留。Windows 的独立前驱／平台资格不随 POSIX 调整而取得。

同轮对原三个历史 context 的锁输入追加封闭配对：新增 Markdown／PDF 依赖、Radix 清理 patch 和准确 PDF live 脚本；原当前 SHA 仍保留为历史合法配对。163项新增 resolved 条目逐一核对，原 resolved 条目仅有 `highlight.js@10.7.3` 从根移至 `cli-highlight/highlight.js`，其完整 URL／依赖／integrity 保持。当前独有 Radix patch 以独立 `additionalCurrentInputs` 核准确路径和完整 SHA，不伪造旧声明；旧11项输入及 SQL 拒绝边界不放宽。开发依赖镜像仅排除 renderer 所属准确 `.vite`／`.vite-desktop-dev` 真实生成目录，符号链接和其他非链接依赖仍走原守卫。

完整选择器与独立 Service／Daemon 使用[同一 Terminal verifier](../../service/src/runtime-assets.ts)，普通资产完整 SHA 的大小文件分流与多块／短尾拒绝证据归[Service owner](../../service/README.md)。目录、链接、实际引擎与使用锁守卫保持；当前正式入口的分段时钟及完整默认结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09普通启动完整回归与制品读取)。

原有本机资格为 macOS arm64、Bun 1.4.2；新增 Linux 当前安装链见下节。macOS 实际验证包括：搬迁后删除原输出、独立 HOME/PATH、两个安装入口、固定模型一次实际 Run、SQLite Worker 读回原历史、共享 daemon/TUI PTY、升级/回滚原实例固定、live 使用时拒绝卸载、停止后卸载和独立用户数据保持。测试入口：

- [真实 bundle 与生命周期](../../../tests/isolated/unified-agent/terminal-bundle.test.ts)
- [真实代码升级与冷回退](../../../tests/isolated/unified-agent/terminal-cross-version.test.ts)
- [安装负例](../../../tests/isolated/unified-agent/terminal-install.test.ts)、[归档负例](../../../tests/isolated/unified-agent/terminal-archive.test.ts)
- [依赖闭包](../../../tests/isolated/unified-agent/terminal-dependencies.test.ts)、[完整选择器](../../../tests/isolated/unified-agent/terminal-artifact.test.ts)

原 bundle 生命周期测试的同源码版本标记只证明指针机制。历史[跨代码版本整例](../../../tests/isolated/unified-agent/terminal-cross-version.test.ts)固定真实兼容前驱 `12628a616e7614cbd60666d71896b1db9f74b0f5`，由其原源码和原 builder 生成候选；12项 lock／workspace／patch 输入全部逐字相同，`0001`–`0006` 六份 SQL 另核双方原字节和各自固定 checksum。下文旧前驱的封闭配对继续用于其历史守卫及不兼容拒绝链，当时的完整往返另核同字节要求。format major 1 不代表任意迁移版本互通，只有双方实际支持同一闭合 schema 才进入 A→B→A→B 兼容链。两者 productVersion 均为 `0.1.0`，实际 Agent 字节及候选 ID 必须不同；原 npm 闭包、干净旧源码、原 builder、源码删除、归档搬迁与输出删除守卫保持。不能修改旧 reader、恢复旧 DB 或删除审计 schema 来获得兼容。取舍归[兼容前驱决定](../../../.agents/notes/implemented/testing/2026-10-16-schema-compatible-predecessors.md)。

2026-10-18用户确认增加[精确原始输入守卫](../../../tests/fixtures/unified-agent/predecessor-reviewed-input.ts)：`compatible`、`terminal_legacy`、`windows_legacy` 分别绑定各自固定前驱，仅为 `bun.lock`、根 package、Agent／AI／UI／Service 六项准确路径登记双方完整 SHA-256。它只承认 `eeea65f5f` 的 Responses OpenAI 声明及两个完整 resolved 包、`9ff6904a0` 的构建／UI 声明、`bcf70ce84` 的 session-title 入口，以及本轮 `test:model:tools:live` 准确脚本行。OpenAI `4.0.19` 与其嵌套 provider-utils `5.0.12` 是实际依赖新增，不能称为声明投影或依赖未变。其余五项原输入保持逐字比较；两 SQL 不进入此例外。2026-10-19（UTC）真实模型测试新增 `test:model:collaboration:live` 后，根 package 的完整当前 SHA 更新为 `4c7e7320475e5c030c4221e30f408bb21b290de5a4c73fcd830f5efb4f0e4a14`，仅该路径的审查 scope 更新为当日，并在 provenance 登记第二条准确 live 脚本及增量；其余五项配对、原前驱字节和 SQL 校验保持。缺失、重复、改名、追加命令及未知字节仍拒绝，不能普遍忽略 scripts。

2026-10-21合并后的追加审查仅更新以下三份当前完整blob，scope为 `approved_input_increments_2026_10_21`；三个固定前驱、各自previous SHA／context、11项路径和两份SQL／固定checksum保持。Lexical是实际生产依赖增量：来自 `5dba8a6bd5fe348aef130f83694b0453e98833ea` 的7项0.52依赖和31个新增resolved条目，原resolved条目字节保持；Agent清单来自 `044df65ff6bffadc4ae4087a0a866b823d9a87e6`，仅追加Workflow Worker资产构建，Agent依赖未变。其余已审查增量及原选择理由继续适用，不把全部变化称为声明或依赖未变。

| 当前输入 | 完整SHA-256 | 新增provenance增量 |
| --- | --- | --- |
| `bun.lock` | `86bb93efcf29c05bb8f9b2c2960a90dd67d4b9a879f321a1fe244d39e0f135cc` | `lexical_exact_resolved_closure` |
| `packages/ui/package.json` | `777e18f2641afd02e2a7df4499b90a28d8eb6d6c7440699ee2f0d3b0b6bf43d6` | `lexical_editor_dependencies` |
| `packages/agent/package.json` | `0afd9b278174c2bad61cd471981a5975b97635aa0eb939899fba165562cc13c0` | `workflow_contract_assets_build` |

本轮精确配对pure guard为6项／360断言，Terminal输入守卫10项／318断言、Windows输入守卫7项／251断言；原Terminal跨代码整文件2项／406断言通过。这些局部结果不授Windows运行、Native完整链或合并后的默认全量资格。

守卫不做 JSON 归一化、字段忽略或旧源码改写；任一未知字节、错路径或与固定 context 不对应的原始 blob 均拒绝；共享同字节 blob 按各自固定调用上下文核验。provenance 在全部11项原 raw SHA／当前 raw SHA 之外，独立记录 `reviewedInputIncrements` 的非 identical 标签、准确前驱、审查 scope、提交和增量；这里的提交列表只解释本轮追加审查，既有 legacy 映射理由仍归其原 matcher／refinement。旧源码继续使用自己的 manifest、lock 和 builder，当前锁不写回旧源码。原反例与[配对单元](../../../tests/isolated/unified-agent/predecessor-reviewed-input.test.ts)分别核历史映射和新例外；本地代码比较不授已发布前驱或其他平台资格。

原冻结 `a2b6441f`／`837a2b8c` 的 legacy 输入继续保留[精确声明投影](../../../tests/fixtures/unified-agent/predecessor-workspace-declarations.ts)：既有审查快照的 POSIX 六项 raw byteequal、五项准确映射，Windows 七项 raw byteequal、四项映射；原历史 SHA、source-entry 路径隔离与全字节拒绝断言不变。当前兼容入口不借用这些 legacy 投影；除原字节相同外，只接受下述独立的完整 raw 配对例外，两迁移仍固定原字节。原映射理由与历史证据仍归[前驱决定](../../../.agents/notes/implemented/testing/2026-10-07-platform-real-code-predecessors.md)。夹具保留 Profile／user 两份模型输入及原字节保护。

两类前驱依赖镜像均不消费开发 renderer 声明的准确缓存目录 `apps/desktop/node_modules/.vite-desktop-dev`，只跳过该路径的真实目录，不清理当前缓存。该路径若为符号链接仍走原映射与逃逸检查，其他非链接依赖仍拒绝，旧 builder 继续核实际依赖闭包。

实际安装前门依次完成 A 任务、升级 B 后新任务、正常停止后回退 A 并冷读 B 的完整正文、A 继续原会话、再切换 B 冷读全部原记录。公共 Client 与各自候选内只读 Store 核同一 Store、原 Command/Run/Model 身份和正文/ref/hash；352041 UTF-8 字节 Unicode 正文也完整进入回退后的新模型请求。冷 GET 不增加模型请求或持久游标，四次启动为不同实例；公开 stop 核准确 PID/startIdentity 已退出、全部安装候选 EX 可取，卸载保留原数据库 inode、完整字节和配置。没有恢复旧数据库。2026-10-11当时的macOS在Service精确来源入口匹配修复后，原完整文件1pass／336条Bun断言／actual0／118.88秒，原360秒整例／30秒命令不变；当时准确输入与结果归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)。此前126.184秒只保[原输入范围](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10db9-版本切换与安装版维护恢复)，249.85秒结果也只保原冻结组合；原失败和历史阶段完整默认结果归[原进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07terminal-真实代码升级与冷回退)。

原 a2b Terminal 另有独立240秒拒绝整例：当前公共 Runtime 生成真实0002和已完成原历史，经实际安装旧 CLI／旧 Store leaf 核 `store_incompatible`、诊断 `data_unavailable`、原历史拒绝，旧进程正常退出后核EX、原Core／配置bytes与inode、当前完整View／cursor不变；不恢复或复制数据库。

历史跨代码测试曾沿默认 isolated 每文件进程、进程内 concurrency=1 运行，可与其他隔离文件共享槽；构建输出、旧 clone、reader、安装和数据均位于自有临时根。Linux arm64 的历史 1b796 组合沿完整文件通过336条Bun断言，实际0／60.741秒；该结果只适用于当时锁输入与源码。固定 12628a616 的 Linux 兼容组合未取得实测资格。原整例期限为 360 秒，命令期限为 30 秒。准确环境、候选、失败和执行归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-真实代码升级与冷回退)。release candidate现对macOS/Linux另调用整个跨代码文件，守卫拒绝错误平台、关闭、echo或过滤命令。原生平台CI仍待执行，Windows 安装源码与待验资格归上节。已发布旧样本、断电恢复、平台签名、生产sandbox/exporter、全部平台资格及完整T/E仍未由本机Terminal组合证明。

## Linux 当前引擎与安装维护链

当前 Bun 1.4.2 Linux x64 实测 builtin SQLite 3.53.2，sourceId 为 `2026-06-03 19:12:13 d6e03d8c777cfa2d35e3b60d8ec3e0187f3e9f99d8e2ee9cac695fd6fcdf1a24`。[官方发布说明](https://sqlite.org/releaselog/3_53_2.html)确认该准确来源包含 WAL-reset 修复；[release identity](../../service/src/sqlite-release-assets.ts)将其加入已审查集合，未知版本、近似哈希和不符 linkage 仍拒绝，不用版本区间代替来源核验。

原[完整 bundle 测试](../../../tests/isolated/unified-agent/terminal-bundle.test.ts)以平台 `tmpdir()` 创建自有根，保留原 120 秒预算和全部断言。在 Ubuntu 24.04.4 x64 用户环境实际完成构建、归档搬迁与删除原输出、installed CLI/TUI、一次固定模型任务、daemon/PTY、升级和回滚指针、live lease 拒绝卸载、正常停止及最终卸载保数据。其升级候选仍来自同源码改 productVersion，不能由此认定 Linux 真实跨代码冷回退。

Linux 分支的[源码外公共 Store reader](../../../tests/fixtures/unified-agent/terminal-bundle-store.ts)由 installed candidate 的 Bun 执行，裸 imports 只解析该候选。两个真实 Worker 交替并发完成 24 次 WAL 写入，再以实际 `bin/kite maintenance backup/inspect/restore/status` 核原 Store、manifest 引擎和源数据库完整字节。恢复生成新 Store，cold readonly 核原 Workspace/Session/Message/Execution、Session owner generation 精确加一且 owner 清空、配置原字节及无残留 restore journal；维护与冷查回不增加原一次模型调用。原最终卸载保数据库和配置断言继续执行。

本机有限结果为 1 pass、2545 条 Bun 断言、84.250 秒，运行于 Apple Silicon Docker Linux VM 中的 x64 仿真环境。它不替代 GitHub-hosted 原生 Ubuntu CI、Native、Windows、已发布 predecessor/T029、真实跨代码组合或完整持续负载。release candidate CI 已在 macOS 和 Linux 调用整个原测试，守卫拒绝 Mac-only、echo 和过滤到零案例；实际执行与原失败归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-当前-terminal-安装与维护链)。该 Linux 测试环境不接入默认 Shell，普通 Shell 保留宿主执行语义。

## 发布引擎与双发行包选择

`release:build` 默认生成 `dist/unified-terminal`，供独立 CLI/TUI 使用。`release:build --product native` 构建桌面候选，显式 `--terminal` 可组合交付，默认布局和平台范围见 [Native 发行说明](../../desktop/docs/native-release.md#构建与安装)。`release:verify --source-commit <40位提交> --clean-source true` 核实际源提交及 clean 事实，参数在任何制品或 Profile I/O 前验证。正式发布要求源码干净。

Terminal manifest 的 `sqlite` 固定 driver、linkage、实际 version/sourceId 与 engine manifest SHA。新建 Electron Node 制品编译固定的 SQLite 3.53.4 动态库，实测 sourceId 后封存引擎清单。安装时校验实际文件和清单，Worker 独立验证同一选择。旧 Bun 3.51.3 动态库和各平台 builtin 记录仍由原候选清单核对。

标准安装前门可显式登记完整 Native 闭包。双方当前候选均须使用 Electron Node，prefix 的 nonce、active、managed marker 与完整 manifest 必须一致。注册后的 `kite` 及其配套 Service 使用 Native 外层 Electron，独立模式使用自己的候选。升级/回滚仅更新自己仍拥有的登记，卸载仅以原 nonce 撤销，不删除另一安装后写入的登记。已有进程保持原候选与使用锁。源码/显式 candidate 不参与自动登记选择。 [Native 登记与恢复](../../desktop/docs/native-release.md#标准命令登记与卸载恢复)

Native 明确回退时，仍由其 nonce 持有的既存 Terminal 必须在 Native active 发布前通过双 EX 内的完整预检；损坏拒绝且双方登记及原选择保持。修复后原独立前门继续可用，再明确回退更新选择。正常卸载目标和其他 Native 的登记仍按原归属处理，验证范围见同一 owner。

真实当前引擎测试覆盖 source-free 默认 sidecar、两个 Worker、24 次并发 WAL 写、准确备份/恢复至新 Store 和 cold readonly/preflight。新注册资格使用 fresh 完整候选与 80×24 TUI，Provider 3，三条原 Command→Run 均 completed；损坏 nonce、运行中卸载 busy、cold 原 scope/bytes/cursor 与卸载恢复分别核实。旧源码 Apple SQLite 3.51.0 读取该 WAL 的真实 `SQLITE_CANTOPEN` 已保留，未通过删除 WAL 或改 journal mode 掩盖；该源码引擎不属于正式候选资格。

包内选择、准确 sourceId 与 Worker 不重复设置 loader 的原因见[SQLite 引擎决定](../../../.agents/notes/implemented/architecture/2026-10-04-selected-sqlite-engine-and-worker-identity.md)。Windows private Profile 与普通 Workspace scope 的实现/待验边界见[路径策略提案](../../../.agents/notes/proposed/architecture/2026-10-04-windows-private-and-workspace-scope-paths.md)，不能据 POSIX 邻接放行 Windows 制品。
