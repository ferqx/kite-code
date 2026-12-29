# Windows Main 独立使用权

候选 factory 把原 manifest SHA 绑定实际候选 ID，独立核每份原文件的完整 SHA；原 owner 每次 verify 还重新枚举准确文件、祖先目录及声明空目录，拒绝未知、缺项、改类型或 reparse。初始 Node 完整内容／语义验证保留，Main 后续只复用自身 genuine owner 的持续 read/no-write/no-delete pin、原 identity、有效 ACL、闭合库存和双 SH；配套 Service 仍独立完整准入。构建使用静态 CRT 与 `/O2`，不新增运行期入口或测试 export。新增活句柄期间创建未知子项的[真实原实现反例](../../test/isolated/windows-node-access.test.ts)使用独立 C++ 测试制品，不绕过正式 factory 的父进程／证书门禁。

内层 v1 清单以 `worker.js`、`empty-bunfig.toml` 和 `manifest.json` 三份已核 Worktree 资产声明 `empty-hooks`。Main 的原生 factory 依这三个准确路径取得该目录的原对象，校验它为空，并把它加入每次闭合枚举。新候选的 worker 由 Electron Node 运行，清单仍包含 `empty-bunfig.toml`，用于校验原资产集合。 [Native owner](../../docs/native-release.md#windows-managed-native-当前实现) · [Worktree 运行参数](../../../../packages/agent/src/tools/git-worktree/protocol.ts)

Main 核实原 broker 映像后，在独立的完整文件扫描之前读取两跳证书。整个扫描期间保留原 broker 进程对象，父校验器继续持完整候选的文件与使用权。Main 的 factory 完成文件、闭合库存和自己的两层使用锁校验后才返回可用 owner。

本地 DOS 输入仍先按原规则拒绝设备/UNC、相对、dot、歧义后缀与非法组件。内部文件 API 使用 extended-length 前缀，支持完整 npm 清单和私有 Profile 的长路径，不依赖 Electron manifest 或机器注册表；最终路径仍去除系统前缀后逐字核原 canonical 路径。命名管道证书不经过该适配，ACL、FileID、reparse/单链接、共享和关闭门禁保持。真实长路径与设备输入反例进入[原 Node-API 测试](../../test/isolated/windows-node-access.test.ts)，理由归[原对象决定](../../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-original-object-sharing.md)。

原 HANDLE 的 owner/DACL 现以 `GetKernelObjectSecurity` 读取 self-relative descriptor，逐项保留原 SID、DACL/control、ACE 与有效 grant 策略。C 前门、Node-API 与 Bun 采用相同查询语义；继承标志的高层展示差异不能授予额外权利，实时 ACL 变化仍由原对象/当前探针拒绝。Main 的独立 SH、完整内容核验和原资源关闭门禁保持，取舍归[闭包成本决定](../../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)。

[固定 Node-API source](access.cc)为 Windows x64 Main 提供 `artifactShared(root)`、`profileShared(dataRoot,profile)` 和 `candidateShared(root,prefix,id,files,handoff)`。它们自己派生固定 sibling/coordination lock，固定 byte 0/length 1 的真实 LockFileEx SH；不接收 arbitrary HANDLE、lockPath、mode、SID 或 ACL。正式 candidate 用 prefix 外 outer ID／inner SHA 两个独立 use 键；Main 与配套 Service 分别取得自己的 SH，继承/DuplicateHandle 不作为 Windows 锁所有权。

[启动预检](profile-permissions.h)覆盖 Profile 使用锁及数据库迁移锁。打开目标或读取属性被拒绝、占用时只报告受影响路径和原因，不授予修复能力。所有者完整授权之外的只读授权也可能来自同一 SID，仍须按[显式权限恢复](../../docs/input-and-startup.md#windows-数据权限预检与恢复)先备份再定点移除。

Profile factory在 Main 启动 child 前核 canonical dataRoot、原 current SID 私有目录/锁与 restore journal，固定 SHA256(dataRoot + NUL + profile) 协调键。新 namespace只使用 private CREATE_NEW descriptor，普通准入仍对既有不安全对象拒绝且不修 ACL；没有打开 core/UI 数据库。Artifact factory采用公共可读候选政策，root/parent核 current SID owner及DACL，current SID、SYSTEM、Administrators之外只允许读/执行；保留整个原祖先 HANDLE，拒绝 reparse、link/identity漂移和delete sharing。原 sibling锁仍要求严格private普通单链接对象。

独立的 Main-only `profilePermissions(dataRoot,profile)` 只检查固定所选 Profile 元数据；异常返回封存原对象的 observation，不启动 Service 或打开 SQLite。明确用户选择后 observation 的单次 `repair()` 才可调用[有限维护实现](profile-permissions.h)：只移除原私有对象额外的只读授权，先 Flush 私有 CREATE_NEW 权限备份，保原 root/target FileID 与 ACL 快照和数据根排他 pin，按原 HANDLE 改 DACL 后重核。正常 factory 不调用它；可写暴露、foreign owner、链接、deny／未知授权、未保护目录、busy、漂移或备份失败继续拒绝。该维护不递归传播到子项，不接 arbitrary path/SID/ACL/HANDLE；原 Lease 与维护 observation 使用独立 N-API type tag，互借 receiver 拒绝。完整职责、UI 流程与验证归 [Desktop owner](../../docs/input-and-startup.md#windows-数据权限预检与恢复)。

Node hash 读取完成到 `require(path)` 之间不能自行绑定原 Windows 对象。新安装的原生 C 前门先固定自身、验证脚本和首装候选的 Electron 库存，再以该 Electron 的 Node 模式运行验证器。验证器在创建活动候选的 Electron Main 前取得完整 outer/inner 原文件和双 SH。Main 在该保护下调用 candidate factory，独立核对大小、EOF、SHA、ACL、FileID 与空目录，再取得自己的双 SH。C 到验证器及验证器到 Main 各提供 32 字节原创建证书，交接使用两个私有地址。factory 从管道取得实际 server PID、原进程 HANDLE 和 FILETIME，并按安装格式核对首装候选的 Electron 或旧验证器映像。证书分别绑定原 helper 和当前 Main。缺 handoff 仍拒绝 `native_windows_bootstrap_unqualified`，仅有 PPID、marker 或映像名无法取得准入。 [前门构建](../../../../scripts/release/windows-native-build.ts)

Main 在 BrowserWindow、Profile/UI SQLite 和 Service 子进程前取得候选使用权，并在子进程启动时保持自己的 SH。成功的 Service 必须提供实际 Store 身份。新版 Service 用活动候选自身的 Electron Node，独立取得其使用锁。数据库、所属子进程、探针、管道事件、OVERLAPPED 和原文件确认关闭后才释放 Main 的双 SH。取消、超时或关闭未确认时保留原资源和使用权。子进程明确退出后，OS 释放其拥有的 HANDLE。 [配套子进程入口](../../electron/node-process.ts)

[Main 入口](../../electron/main.ts)先解析正式 Windows 候选的交接，再注册预览 scheme。缺少交接时，[启动负例](../../test/isolated/windows-node-access.test.ts)在实际 Windows Node 子进程中断言返回 `native_windows_bootstrap_unqualified`，并核对 scheme 注册、读取应用路径、原生模块加载、factory 和子进程启动各为零。有效交接仍走原候选身份与证书核验。

祖先HANDLE请求FILE_TRAVERSE以真实阻止rename；属性读取不作为使用期pin。锁文件仅以GENERIC_READ运行LockFileEx SH，与完整只读candidate pin兼容，UI数据库保持原READ/WRITE。JS [原Main facade](../../electron/windows-native-candidate.ts)只允许WeakMap内原live owner向配套启动器借用，绑定原 root、ID、Service 入口、可执行文件和 build，原Service退出未兑现时close拒绝。Node适配器保私有管道并让Windows Service脱离libuv默认强杀Job，Main异常死亡后仍实际EOF清理。取舍与反例归[原对象决定](../../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-original-object-sharing.md)。

Node-API ABI使用原样的 Node v22.21.1官方四header，默认明确NAPI_VERSION=8；[builder](../../scripts/build-windows-access.ts)核固定SHA，`decltype`引用官方签名，注册使用官方NAPI_MODULE_INIT宏。有限NAPI symbols仅从当前原exe解析；没有PATH/native库fallback或手写Windows/Node结构。builder只接受明确canonical absolute `KITE_WINDOWS_MSVC` 编译器与其已配置SDK环境，/MT静态CRT，输出固定 `windows-access.node`，已装Main不编译代码。缺编译器、资产、symbol或unsupported平台明确拒绝。

显式 `desktop:dev` 在调用 builder 前由[开发环境准备](../../../../scripts/development/windows-desktop-environment.ts)复用完整 x64 环境，或用已安装 vswhere／VsDevCmd 初始化有限构建环境，核实际编译器及 SDK 后设置上述明确路径。它复用 CI 的环境白名单、Unicode 解码与闭合 batch 命令，保持 CI runner 准入和正式 builder 合同；仅修改该次开发进程环境，工具缺失不自动安装。操作与错误归[本地开发](../../../../docs/development/local-development.md)，准备／复用／拒绝证据见[开发入口测试](../../../../tests/isolated/unified-agent/development-desktop.test.ts)。

Windows transport/release CI在真实消费之前调用[有限准备脚本](../../../../scripts/release/prepare-windows-native-ci.ts)，从固定已安装vswhere/VsDevCmd取得x64环境，核实际compiler和SDK文件，只发布构建白名单并清空CL注入变量。CMD Unicode/fatal解码保完整非ASCII路径，不打印环境；不下载工具、不为installed Main发现或编译代码。[完整后端文件](../../test/isolated/windows-node-access.test.ts)已进入Windows transport及release installer-contracts，编译器/资产/ABI缺失不能skip。准确source pin、完整consumer命令和顺序由[CI测试](../../../../tests/integration/scripts/unified-ci.test.ts)核验；准备与静态调度结果不能替代实际后端。

官方依据：[Node v22.21.1 node_api.h](https://github.com/nodejs/node/blob/v22.21.1/src/node_api.h)、[js_native_api.h](https://github.com/nodejs/node/blob/v22.21.1/src/js_native_api.h)、[Node-API](https://nodejs.org/api/n-api.html)、[Electron native modules](https://github.com/electron/electron/blob/main/docs/tutorial/using-native-node-modules.md)、[LockFileEx](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-lockfileex)。四header的MIT许可保存在[include/LICENSE](include/LICENSE)。

2026-10-17 Windows x64/MSVC/Electron44.3.0 实际执行迁移前的完整后端文件 8 项通过，涵盖独立 Bun Service 与 Node Main 的双 SH、私有 UI SQLite、父进程异常终止后的 EOF／清理保锁／自然退出、GC 和缺真实 broker 拒绝。另两个原 Main 借用／Node 固定 argv 文件合计三项通过。新版 Electron Node Service 的实机准入、窗口退出和安装维护仍待 Windows x64 原机验证。 [Native owner](../../docs/native-release.md#windows-managed-native-当前实现)

固定 UI 路径 `desktop-private/data.sqlite` 的私有创建与核验由已绑定的 Profile lease 提供。准备成功到 SQLite 关闭期间保留原 Profile 和 `desktop-private` 目录 HANDLE、原主数据库 HANDLE 和 volume/FileID，并禁止删除这些原对象。重复 prepare 拒绝，verify 复核原 ACL、普通文件及单链接。可变 WAL、SHM 和 journal 只核对当前私有普通文件，允许正常 checkpoint。关闭失败保留未关闭资源，主数据库 HANDLE 确认关闭后才释放祖先，GC 和进程退出只关闭原 lease 或进程拥有的 HANDLE。

设计与待验状态见[原生 Main 使用权提案](../../../../.agents/notes/proposed/architecture/2026-10-04-windows-node-owned-profile-and-artifact-leases.md)。当前后端只接 canonical local-drive 路径；UNC/device namespace与ARM64未提供实现资格，不能由此缩写完整平台完成定义。


独立审查指出的UI prepare→SQLite身份窗口沿原retention保持；Windows实际反例仍核同SID替代、原FileID和释放后成功。加载前交接已由固定C和两跳证书接线，不能退回事后hash/manifest或PPID相同。整包构建及上述后端与完整installed正常/切换/维护恢复、发布者认证分开；后者仍未验收，取舍和原边界见[Native创建链决定](../../../../.agents/notes/implemented/architecture/2026-10-10-windows-managed-native-admission.md)。

## Office 历史副本只读使用权

[固定Office扩展](office-access.h)只接受genuine、live且已preparePrivateUi的原Profile lease，宿主只传固定root、64位摘要稿ID及0–100版本的有限文件名。它不创建目录或文件，不接任意路径、SID、ACL或HANDLE，不提供Office写锁、flush与修权限接口。owner-only DACL定义账户边界，不承诺隔离同SID恶意进程或管理员。每个guard独立取得同原协调锁SH并固定完整祖先；原Profile关闭后，已取得的guard保自己的使用权，新请求拒绝。

历史文件以read/no-write/no-delete HANDLE覆盖元数据、query、hash及流读取，拒绝reparse、hardlink、宽权限、异主和身份漂移。reader没有batch/publish或原件恢复；close等待实际子进程及流关闭。测试和资格归[Desktop owner](../../docs/window-and-navigation.md#办公输出文件)，取舍见[Office历史决定](../../../../.agents/notes/implemented/architecture/2026-11-11-windows-office-private-leases.md)。

## 窗口外观

桌面 Main 通过 `applyWindowAcrylic` 为较早 Windows 的自有顶层窗口设置 DWM 毛玻璃。后端检查句柄长度和进程归属，结合系统偏好应用模糊和客户区玻璃，两项成功时才返回透明可用。renderer 通过当前窗口外观查询读取材质配置，窗口句柄和材质操作留在 Main。该入口与上述租约、ACL、清单及发布准入分别运作。[窗口外观 owner](../../docs/input-and-startup.md#windows-原生-mica)


## 地址建议

[地址弹层](address-popup.h)的 `addressSuggestions` 由[桌面 Main](../../electron/browser-address-popup.ts)调用。它只接受当前 UI 线程所属进程的顶层窗口，显示时还要求该窗口处于前台。单独传入所属窗口可关闭它的弹层。Win32 非激活弹窗承载系统列表框，按窗口 DPI 及显示器工作区定位，采用系统菜单字体和高对比度设置。每次最多更新六项，鼠标选择通过异步回调只返回行号。筛选和键盘高亮在原窗口更新，输入焦点保留在 Root。窗口句柄、绘制和原生回调均留在 Main。
