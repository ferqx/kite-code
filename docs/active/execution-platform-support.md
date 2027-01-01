# Production execution platform support

状态：active

读取时机：修改 Shell 隔离、进程树监督、网络边界、MCP 本地进程、候选制品或平台资格证据时。

验证：`bun run test:shell:native`、`bun test tests/isolated/unified-agent/formal-optional-capabilities.test.ts tests/isolated/unified-agent/native-runtime-protection.test.ts tests/isolated/unified-agent/unified-platform.test.ts`、`bun run scripts/release/unified-platform-probe.ts`、`bun run scripts/release/unified-platform-verify.ts`；三OS声明和formal verifier由[CI守卫](../../tests/integration/scripts/unified-ci.test.ts)核验，实际run仍必须另验。

三平台 PR 的执行边界反例、平台诊断及源 head 发布候选分别有独立检查；手动平台验证和每次发布候选检查执行 formal verifier。搬迁时按候选清单重建必需的空资产目录（含 Git hooks），复制后重新核对整个闭包。产物位置及当前未获资格的原因见[Agent CI 矩阵](../../tests/agent-ci-coverage.md)。

新建候选的 Shell、浏览器和其他辅助进程由 Electron Node 配套 Service 管理。Bun 继续用于依赖准备、构建和测试。macOS arm64 已实际核对受管 Shell 和浏览器的调用与退出。Windows x64 本机已核 Terminal 内 Node、Runner V7 和原 Job 的工作区写入、外部写入拒绝与清理。本页的 Bun 进程证据对应当时的制品和实现。 [Windows Shell](windows-shell-sandbox.md) · [当前发布范围](release-control.md)

## 当前 V1.3 执行与发行

CLI/TUI/Service 与平台/execution/release workflow 已选择新完整 Terminal/Native 闭包。macOS 默认 Shell 现选择宿主 Seatbelt/launchd resource coalition，允许 fork 并核完整 setsid/orphan 后代；Files 保准确 runtimeAssets 与原权限/read-set。非 Full/Full、私有根/祖先、网络及停止的实际范围归 [Jobs owner](../../packages/agent/src/jobs/README.md#默认-macos-宿主-shell)及[执行边界](execution-boundary.md)。显式 POSIX 和固定 confined 保各自合同，不能互借资格。

当前仅支持 Windows 和 macOS。Linux 的 Shell、MCP stdio、独立浏览器、原生构建及安装目标已移除。旧记录仅保留解码和终态判断，不能用于启动新进程。

Windows 按任务选择只读或工作区受限令牌、离线 AppContainer，或按当前模式授权的非提升用户进程，沿用原生 Job 监督。桌面 Service 自动优先完整 Git Bash，明确未发现时选择已核验的最高可用 PowerShell 版本。安装及发布验证见 [Windows Shell](windows-shell-sandbox.md)。[已退役 Workflow](unified-agent-boundary.md#skill-workflow-退役)的核验和补偿证据不授予现行能力资格。

[平台探针](../../scripts/release/unified-platform-probe.ts)在源码目录外运行完整候选包，核对文件与运行资源、SQLite、独立进程与共享租约、Shell 输出、进程树停止、冷启动读取和零重放。diagnostic 只验证这些诊断结果及清理。formal 还要求候选包和[原生进程测试](../../scripts/release/platform-native-evidence.ts)来自同一干净提交，在 CI 中与运行提交一致，并且本机五项 Rust 用例全部通过。覆盖运行权限、授权隔离、回环通信、失败与取消后的清理及双向流量限制。旧报告缺少原生测试记录，只能用于诊断。结论仅适用于报告中的目标环境，不外推至其他系统或安装包。

Windows private Profile/Store/config native实现与普通Workspace scope的边界见[路径owner](../../packages/agent/src/platform/windows-path-security.README.md)；本机POSIX邻接不证明Windows。Windows ArtifactStore 已接入原生 x64 HANDLE 流读写、私有 temporary、protected FR 发布与完整 hash 校验，实际原生执行仍待资格，见[Artifact owner](../../packages/agent/src/artifacts/README.md)。Windows candidate public scope 的 root/parent 多ACE政策与祖先原HANDLE已实现，3个原生场景仍未本机执行。

Windows managed Native 的原生 C 前门以首装候选的 Electron Node 启动验证器。验证器和活动候选的 Electron Main 用两跳实际创建证书和原文件 pin 绑定准入。Main 与配套 Electron Node Service 分别取得 LockFileEx SH。私有 UI 保留原 Profile、UI 目录和主数据库 HANDLE 及 volume/FileID，数据库关闭后再释放。缺少 handoff、证书不符或原对象漂移时在 addon、SQLite、factory 和 Service 启动前拒绝。新版 Windows 安装、维护、原生进程生命周期及发布者认证仍待实机证据。 [原生 owner](../../apps/desktop/native/windows-access/README.md) · [原锁提案](../../.agents/notes/proposed/architecture/2026-10-04-windows-node-owned-profile-and-artifact-leases.md) · [创建链决定](../../.agents/notes/implemented/architecture/2026-10-10-windows-managed-native-admission.md)

Windows stdio MCP 同一正式 Source／connection Job／Tool caller 已接[独立原 Job 后端](../../packages/agent/src/mcp/README.md#windows-stdio-所属-job)源码和 closed v3。绝对 native executable、创建前 Job 归属、原 HANDLE／FILETIME／空树和实际关闭是其准确合同；它不提供 Shell 文件／网络隔离、不覆盖外部系统 broker 代启动，也不计为全部 Runtime 后代观测。本机 ABI mock、macOS 封装消费者及静态构建不代 Windows native资格；Shell 后端与本机原生验证单独归 [Windows active](windows-shell-sandbox.md)，原 RSS／完整观测门禁继续保留。

[transport workflow](../../.github/workflows/runtime-transport-qualification.yml)已接入这五项强制后端案例，并与 release 共用[预装 MSVC/SDK 准备](../../scripts/release/prepare-windows-native-ci.ts)；准确 source head、固定 x64 编译器、环境字节及准备早于消费由[CI反例](../../tests/integration/scripts/unified-ci.test.ts)和[纯准备合同](../../tests/isolated/unified-agent/windows-native-ci.test.ts)核验。缺后端、编译器或 ABI 在 Windows 上失败，只有非 Windows 平台条件才跳过其原生案例。这是接线与本机负例证据，仍不宣称实际 Windows syscall、Native 启动或三平台资格。

正式 Shell 共用三策略与独立 filesystem/network 请求语义。macOS 的 Seatbelt 已实际验证。Windows x64 Service 使用 Runner V7，Git Bash、Windows PowerShell 5.1 与已核实的本机 PowerShell 7 使用对应语法解析器。平台 workflow 包含原/native Shell、共享审批/解析和真实 `web_fetch` 准入测试。执行、审批及生命周期验证范围见 [Windows active](windows-shell-sandbox.md)。各平台安装、RSS、完整观测和正式阶段门禁分别核验。

TUI 的 Workspace 文件候选现分派到私有 POSIX FD／Windows HANDLE 只读端口；公共 scope、完整分页、实际 `.gitignore`、取消和不读候选正文保持。它不使用 Shell 执行权限，也不导出 Agent 的私有 Files I/O。[CLI owner](../../apps/cli/README.md#开发-tui-workspace-文件候选)记录实际平台范围；完整候选、目录记录和平台原生测试在 transport 中分别运行，早于 Shell 权限例。源码与本机 POSIX 结果不改变 Windows 原生、RSS、完整观测或正式阶段门禁。

## 平台与原生证据

操作系统支持、候选包验收和 effectful 执行资格分别核对。D-04 的正式 effectful 生产支持集保持为空。普通候选的启动、正常执行和可安装结果不能替代对应能力及发行资格。旧平台、作用域、验证矩阵和负向证据见[历史版本](https://github.com/ferqx/kite-code/blob/c79ada12a09c5b0d55937081ea10efa37ec6e8d6/docs/active/execution-platform-support.md#历史实现与仍适用的安全约束)。当前发行边界见[候选版本控制](release-control.md#平台与完成约束)。

[平台作业](../../.github/workflows/platform-capability-probe.yml)选择真实目标主机和构建，记录制品及实际运行的来源。独立验证器分别核对诊断与 formal 结果。原生 conformance、必需报告、来源绑定和必需上传缺失时不能授予资格。非目标系统、虚拟兼容环境、模拟夹具、仅源码或仅单平台运行都不能代替指定平台验收。须从相应版本的运行结果核对执行、取消、派发拒绝与真实清理。诊断范围或制品变化时按当前候选及实际平台重新核对受影响的资格。测试不得绕过原生执行选择或清理。

### Windows 10 API 兼容性基线

[Agent Note 0074](../../.agents/notes/implemented/process/2026-08-08-windows-10-api-compatibility-baseline.md) 保留 Windows 10 22H2 (10.0.19045) 作为 API/build baseline。native startup gate 与 release
manifest 会在低于该 baseline 时 fail closed。Windows 10 19045 与 Windows 11 客户端需独立验证。托管 windows-2022（20348）与 windows-2025（26100）为 Windows Server，只能作为服务器回归证据。该 baseline 不会让任一 Windows development backend 成为 production-qualified profile。

[桌面验证](../../.github/workflows/windows-desktop-auto.yml)仅在默认分支手动选择 win10 或 win11。Runner 需为受信任工作流专用、单任务销毁的 x64 Windows 客户端，标签含 kite-ephemeral 与对应系统。预装 Rust、MSVC、Node、Git Bash、Python 和 Chrome，使用独立工作区与普通用户。不要将个人机器或允许不受信任 PR 的共享 Runner 接入。入口交叉核对系统报告的产品类型、构建号与运行时版本，客户端 19045 和 22000 以上分开记录。缺少对应机器、未运行或作业跳过均为未验证。该任务不产生正式资格。

## 候选验证范围

macOS 搬迁诊断夹具使用仓库已固定校验和的 SQLite 源码构建动态库，仍由候选构建器和加载器独立测量身份。实际发布候选和手动正式资格检查保留原有选择与验证。

Windows 诊断进程沿用构建用户的默认所有者约束，工作流参数只统一目录分隔符，不展开别名。搬迁前先创建私有工作区和候选根目录，确保新文件继承受限 ACL。两端搬迁测试都从重新校验的候选解析模块，拒绝候选外的实现，不需要目录链接。原文件清单、两个共享使用锁和独占冲突检查不变。

搬迁诊断要求 macOS 和 Windows 的默认 Shell 各完成一个真实 Job，校验标准输出、标准错误、进程树停止和重开后的原始记录。Windows 不再接受 Shell 不可用的旧结果。macOS 原 Full 场景继续核对两个非空输出流。Windows 托管机不能把提升后的令牌交给原生 Git Bash，改用 Auto 的只读 printf，要求精确输出、空错误流、原记录 read_only 及进程树已停止。首次受限派发需准备 Git 运行库，在候选总时限内最多等原 Shell Run 90 秒，不重复启动。Files 在 Full 模式验证读取运行文件、拒绝无基线覆盖及原文件身份和摘要保持。该诊断不能代替完整授权测试或正式发布资格。

开发服务验证使用独立的 npm 与 pnpm 项目。pnpm 固定包管理器版本、禁用安装脚本并使用 copy 导入，在新的私有夹具内重建原依赖链接关系，拒绝外部链接。除框架启动、更新和取消，还检查 App Router 的真实浏览器开发包、客户端增量编译哈希与新的服务端输出。独立的 Chrome 步骤在 pnpm 夹具上点击 Vite 和 Next.js App Router 的 React 按钮，修改源码，检查更新帧、页面未重载、点击状态保持、Next.js 增量脚本加载及取消后端口关闭。不能从这些用例推导所有框架插件或正式发布资格。

三平台使用独立临时 Node 26.15.1 验证磁盘 ZipFile、只读虚拟模块加载和 Pages 渲染。下载包和解释器均固定摘要，不更改系统 Node。两代 Server 均不构成 MXC 桌面实测。测试版本与资源访问边界见[实施计划](../plans/2026-12-22-deterministic-authorization.md)第 22 节。

平台探针额外编译独立 Rust 测试程序并调用[通用进程库](../../native/process-sandbox/README.md)，覆盖运行时文件选择、隔离、子进程与取消。该测试是后台执行能力证据，不改变默认平台资格、Windows 10 最低构建或客户端审批策略。
