# Profile 使用权与平台锁

[桌面离线转换](../maintenance/desktop-upgrade-journal.ts)与恢复共用 Profile 排他锁，互相拒绝对方的未决日志。发现 desktop-upgrade.json 时，普通访问、继承描述符、Windows 原生桌面访问和备份恢复都必须停止，待可信助手完成核对和恢复。

完整候选 pin 的[原 opaque owner](windows-artifact-scope.ts)可向可信消费层提供已核的类型、大小、FileID 和原 HANDLE 完整读取/SHA；WeakMap 只认原 live 对象，部分关闭即失效，复制或释放对象不授读取权。每次 verifier 仍核实际准确库存、全字节 SHA、原 HANDLE 及当前命名对象的 stamp/ACL。重开探针只请求 metadata 权限，使用期保护仍来自未关闭的 GENERIC_READ/FILE_TRAVERSE 原对象；原 sharing、单链接和 ACL 策略保持。安全描述符与私有批量复制归[私有路径 owner](windows-path-security.README.md)，长期取舍与反例见[闭包成本决定](../../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-bundle-admission-cost.md)。

macOS 的[原 Worker leaf](process/worker-thread.darwin.ts)在可信 preload 中自捕原 Mach send-right，以 pthread／Mach thread ID 独立核身份；父[唯一 owner](process/owned-worker.ts)保原权到 DEAD_NAME，再分别核 thread/task 权准确释放。SEND、thread_info 错误或运行时 close 事件不授死亡，释放未知保原权和原失败，五秒收尾期限不放宽业务执行预算。库只在显式调用时从固定 libSystem lazy-load，import无原生 I/O；不添加全局资源登记或停止其他线程的权。取舍及固定上游依据见[原 Worker Note](../../../../.agents/notes/implemented/bug-fix/2026-10-13-owned-worker-termination.md)。这项本机收尾不解除 Win/Linux、全 Runtime census、VM/RSS 或阶段门禁。

Electron Node 的 Worker 身份获取、关闭信号和原 Mach 线程确认共同计入五秒收尾期限。独立的 [PDF 助手构建](../tools/documents/build-assets.ts)按自身入口定位包内 `storage/worker/observer-preload.js`，共享模块与源码的定位规则保持独立。超过期限返回 `worker_exit_unconfirmed` 并保留已取得的原线程证据。 [固定阻塞 Worker 回归](../../../../tests/e2e/electron-node-runtime.test.ts)

[纯身份入口](../profile.ts) `@kite-ai/agent/profile` 只使用 Node 模块解析 canonical dataRoot、逻辑 profile、稳定 `profileAccessKey` 和路径，import/select 不创建文件或授予锁。显式宿主入口 [profile-access](../profile-access.ts) 由当前宿主调用原生平台端口。公开普通 `acquireProfileAccess(options)` 固定 shared，内部维护-exclusive 入口独立。模块导入不取得锁。

[平台 profile](profile.ts) 在稳定 `.coordination/<profileAccessKey>/profile-use.lock` 上取得 OS 锁，普通 acquire 保持原 namespace 初始化、私有目录、restore journal 和 profile symlink guard。[锁实现](locks.ts) 校验普通文件、非 symlink、单 hardlink、私有权限、宿主 uid 与 path/fd 的 dev/ino 一致。读取和 SQLite 句柄的宿主使用权不能借另一个 Service 进程持锁来代替。

`acquireInheritedProfileAccess({dataRoot,profile,fd})` 专供可信一次性 Profile helper。它只校验已存在的 canonical coordination namespace，不创建新的 namespace/profile；fd 必须准确对应该 profile 的稳定私有锁文件。仅 POSIX darwin 可取得固定 `SH|NB` flock，取得后复核文件并核 journal/profile guard。调用转移的是 helper 所属 fd 副本，任何失败均关闭它；成功返回的 lock release 也只 close。**不得对共享 open file description 执行 LOCK_UN**，否则会提前解除 Node 原 fd 的锁。

POSIX Desktop Main 先打开自己的稳定锁 fd，再以 child stdio 映射为 helper 的继承 fd。当前候选使用已校验的 helper 脚本与同一 Electron 的 Node 模式。 [Main 锁交接](../../../../apps/desktop/electron/profile-access.ts)helper 成功并退出后，锁由 Node 原 fd 持续拥有；正常关闭先 SQLite、后原 fd，helper 失败时宿主也须关闭原 fd。另一个 Service 退出不释放宿主锁。此 leaf 不提供 PID/mtime 锁、常驻 helper、Service 启停、SQLite、配置或执行权限；Desktop 的可信 helper asset 与 Node fd 生命周期由其 owner 实现。

[实际隔离测试](../../test/isolated/profile-access/profile-access.test.ts)使用 Node 原 fd 和真实 Bun helper，验证双 shared、维护-exclusive 拒绝、无关子进程退出、helper close/exit 后原 fd 保持、正常 close 和 SIGKILL 仅释放所属副本，另核 foreign fd、hardlink、宽权限、journal、symlink 和失败 fd 关闭。当前实测环境是 macOS，Node 22.21.1/Bun 1.4.2；Windows inherited fd 明确不支持。普通 Windows 原 LockFileEx 与路径安全条件没有改变。

Windows 短写锁在调用 `CreateFileW` 时使用[本地长路径转换](windows-local-file-path.ts)，继续按原路径核对文件身份和私有 ACL。固定 Electron Node 的 [CLI 代理回归](../../../../tests/e2e/electron-node-runtime.test.ts)使用会让会话协调锁超过 MAX_PATH 的私有用户目录。

`acquireProfileDataLock(access, 'tui_private')` 是公开 leaf 的固定 TUI 私有数据短写锁能力。只接受平台实际取得、原对象未替换且仍 live 的 shared `ProfileAccess`；复制对象、已关闭 lease、maintenance-exclusive、未知 purpose 都在打开目标前拒绝。取得短锁前重核原共享锁的文件身份、coordination 私有目录、profile路径与恢复journal，固定目标为同一外部namespace的 `tui-private.lock`，以现有平台锁取得 nonblocking exclusive；busy立即失败，不等待、不升级profile权限、不接收任意路径。

短锁复用同一权限、owner、symlink、hardlink与fd/path安全检查，不复制FFI。内部记录它与原共享锁的生命周期：短锁未关闭时，原共享lease release抛 `profile_data_lock_in_use` 并保锁；调用者须在短写操作的finally先release短锁，再关闭原profilelease。短锁成功关闭后才解除该依赖；单独关闭短锁不会关闭共享lease，也不会授予maintenance或SQLite权限。Windows继续要求原显式路径安全端口，本轮新短锁实际资格只覆盖macOS。

[固定短锁测试](../../test/isolated/profile-access/data-lock.test.ts)以同进程独立真实OS描述符核对竞争立即busy、另一profile独立、短锁优先关闭和共享lease保持，以及伪造/closed/exclusive authority、未知purpose、宽权限、links、journal与被修改coordination的拒绝和原字节保留。测试不执行模型、工具或外部进程。

`assertProfileAccess(access)` 复用同一实际 authority、live shared lease、coordination、profile 路径和恢复 journal 检查，不创建短锁、不扩大权限。可信宿主在已有 configuration 文件锁下写终端偏好时，以它核实 profile 使用权仍有效；复制对象或释放后的 lease 不能继续读写。原 `acquireProfileDataLock` 使用同一检查，仍管理自己的固定短锁与父子释放顺序。

Windows TUI 的 `retainProfileTuiPrivateOperation(access,writeLock?)` 只接受上述原 shared authority 和由其取得的原 `tui_private` EX。先通过 WeakMap 做无 I/O 归属检查、把操作挂到原锁 resource guard，再执行可能打开原生探针的 `assertProfileAccess`／live lock 复核；复制 authority 在文件验证前拒绝。普通失败撤销本次 state，准确 Close 未确认（包括嵌套 cause／AggregateError）保同次原 SH／EX 和首次原因，随后 release 拒绝交接，不重新取得数字 HANDLE。读取只保 SH，写入的 EX 关闭成功后仍遵守原父子关系；它不授任意路径或维护能力。原生记录与消费者分别归 [Windows leaf](windows-path-security.README.md#tui-私有记录端口)和 [CLI owner](../../../../apps/cli/README.md#windows-tui-私有持久化)，本机验证期 mock 不代实际 Windows 资格。

## 制品使用权

显式宿主 leaf [artifact-access](../artifact-access.ts) 提供 `acquireArtifactAccess({root,mode})`，校验 canonical、owner 与不可被组/其他用户写入的目录；POSIX／非 managed candidate 在候选外的固定 sibling `.use-<basename>.lock` 上复用原 OS shared/exclusive 锁，Windows managed 规则见下方安装协调。macOS 制品和 Profile 的共享锁统一由 [runtime](runtime.ts) 只读打开，初始化方仅在路径不存在时尝试创建。桌面 Main 的 Profile 锁和会话观察只接受已有文件。打开失败或身份校验失败时不改用其他锁。排他访问保持原有读写要求。import 不 acquire；它不授予 Profile、Store 或执行权限。CLI/TUI 与独立 Service 各持自己的 shared lease，卸载者必须取得每个候选的 exclusive lease；退出前不靠另一个进程代持。当前实际资格为 macOS，Windows 不由此推定通过；新 POSIX 安装器与独立 profile 生命周期见[终端 owner](../../../../apps/cli/docs/terminal-release.md)。

Windows 宿主使用独立的 [public candidate scope](windows-artifact-scope.ts)，不把 POSIX mode/uid 当作原生权限证据。候选 root 与 parent 的原 HANDLE owner 必须是当前 Token SID；普通继承读/执行 ACE 可保留，写入、删除、修改权限/owner 和 directory delete-child 仅允许当前 SID、SYSTEM 与 Administrators。未知 ACE 类型、其他主体的写 grant、null DACL、reparse 与不一致的 volume/file identity 拒绝；deny ACE 不抵消不可信 allow，inherit-only grant 也不能把不可信写权交给后续子对象。它不要求私有 Profile 的精确 protected/current-SID-only FA，不修改候选、Workspace 或已有目录的 ACL。

scope 保留已核验的整个原目录祖先链 HANDLE，允许 read/write sharing、拒绝 delete sharing，直到该候选的原 shared/exclusive lease 结束；root/parent 另外复核 owner/DACL。既有固定 sibling lock 仍使用 private 文件策略与真实 LockFileEx。内部 attachment 保留原 FileLock 对象和 live authority；失败只清理自己已经打开的句柄，scope 关闭失败不报告完整释放，后续 release 重试未关闭的资源。原 Profile 父子锁依赖保持；Windows 严格关闭顺序见下文。scope 不验证 immutable inventory 或授予执行权限，完整制品校验仍由消费 owner 负责。

2026-10-17 本机 [Windows scope 测试](../../test/isolated/artifact-access/windows-scope.test.ts)整文件5项通过、1项原POSIX专用skip：核普通读ACL、真实文件改写/祖先重命名阻止、宽写/错owner/junction/hardlink拒绝、双独立Bun holder及原HANDLE关闭未知。不同owner反例只读现有OS目录，不要求普通用户拥有改变owner的特权。此candidate scope不补齐完整installer或Node/Electron inherited使用权；原生权限与共享模式依据 [Microsoft 文件安全与访问权](https://learn.microsoft.com/en-us/windows/win32/fileio/file-security-and-access-rights)、[CreateFileW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew)和 [ACCESS_MASK](https://learn.microsoft.com/en-us/windows/win32/secauthz/access-mask)。

使用期pin须请求实际读取/遍历权：文件为GENERIC_READ，祖先为FILE_TRAVERSE。仅属性HANDLE的共享标志不能证明上述保护；区域锁以GENERIC_READ执行原LockFileEx SH/EX，避免不必要的WRITE与真正只读候选pin冲突。原生scope逐项核持有HANDLE的最终准确路径并复用同步scratch，完整内容验证另保原库存/哈希；取舍与原生反例归[原对象决定](../../../../.agents/notes/implemented/bug-fix/2026-10-17-windows-original-object-sharing.md)。

`acquireInheritedArtifactAccess({root,fd})` 为可信一次性制品 helper 提供固定 shared 使用权。它与普通入口共用 canonical root、原 owner、root/parent 禁止组或其他用户写入与安全 basename 检查；目标仍是固定 sibling `.use-<basename>.lock`，不接任意 lock path、mode、Profile、Store 或执行参数。仅采用 darwin 的 inherited fd；非法 root/alias、foreign inode、symlink、hardlink、宽 lock mode、busy 或 unsupported 平台均关闭 helper 已接管的有效 fd。非法数字 descriptor 在接管前拒绝。

POSIX Desktop Main 以 no-follow 打开准确 sibling fd，通过 child stdio 将副本交给由同一 Electron 运行的制品 helper。 [Main 制品锁交接](../../../../apps/desktop/electron/artifact-access.ts)helper 复用原 path/fd dev/ino、uid、private regular/nlink1 检查和 `SH|NB`，成功 release 或退出只 close 自己的副本，绝不 `LOCK_UN`；helper SIGKILL 同样不解除 Node 原 open file description 的 shared lock。宿主必须在实际制品使用结束后关闭原 fd，不能靠另一 Service/helper 代持。helper 失败时宿主另负责关闭其原 fd。这个协议不持续 pin root directory inode，也不验证制品内容 inventory；固定可信 helper 二进制、摘要、真实 launcher scope 和卸载流程仍由消费 owner 核验。

[Artifact 隔离测试](../../test/isolated/artifact-access/artifact-access.test.ts) 使用实际 Node→Bun fd 继承，验证 helper release/exit/SIGKILL、两个 holder 的 close/父 SIGKILL 隔离、same-basename foreign scope、替换 inode、alias/links/mode 与所有有效 fd 失败关闭；源码树外 public `@kite-ai/agent/artifact-access` compiled leaf 的 shared/exclusive probes 亦无 TS fallback。unsupported platform 仅做受控分支关闭反例，不是 Windows 资格。当前真实 OS 资格为本机 macOS；Windows inherited fd 不支持。测试不授予 Profile、SQLite、Model 或执行权限，不代替完整 installer/Native 生命周期验收。

Windows 维护使用独立的 private Profile 文件政策和原稳定排他锁，已接入原文件/祖先 pin、FA metadata 与 FR media 分角色验证、GENERIC_WRITE flush 与 same-volume write-through move；它不借 public candidate scope 授权。显式 GC 的 `retainWindowsGcArtifact` 仅接受生成媒体名字，以同一原 DELETE/READ HANDLE 完整 EOF/hash、实际 ChangeTime/mtime及身份复核后删除，保 FR/FA 和原目录角色；原对象、路径复核探针及所有祖先 strict Close 未确认都保资源，由 maintenance owner 保 Profile EX。完整行为、SQL/FD 生命周期和原生未验范围归[maintenance owner](../maintenance/README.md#windows-维护文件端口与验收边界)；当前 macOS 类型与邻接通过不能证明 Windows 运行或安装资格。

[Windows 安装协调](windows-installation-coordination.ts)为正式 Terminal／Native prefix 在安装树外建立稳定私有 sibling namespace，selection 锁与每个 64 字符十六进制 candidate ID 的 use 锁从同一已核 marker 派生。Native outer 使用原 candidate ID，inner 使用 `SHA256(id + NUL + "terminal")`；Bun、installer 与 Node 原生端口使用相同规则。`acquireArtifactAccess` 核 closed Native v2 marker 和四个稳定 bootstrap 文件声明，再取得对应外部 use 锁并保留原候选 scope；它仍不代替消费 owner 的全量文件／摘要准入。卸载不能通过关闭重开普通 scope 借出删除权限。删除专用端口与安装选择归 release／CLI owner，外部 namespace 不随安装树删除，Profile 数据不由制品使用锁管理。实际 Windows 完整 Native 资格仍待验，当前源码入口归[Native owner](../../../../apps/desktop/docs/native-release.md#windows-managed-native-当前实现)。

显式 [完整文件 pin](windows-candidate-files.ts) `retainWindowsCandidateFiles(root, relativeFiles)` 接受消费 owner 从已验 closed manifest 取得的路径；不自动把所有 artifact lease 扩成全树 pin。它复用上述 public candidate ACL，拒绝 reparse、hardlink、别名与非法 relative 路径，沿原 HANDLE 保留所有 nested 目录与每个普通文件，share READ only、拒绝 WRITE／DELETE。复核 volume／FileID、creation／LastWrite、size／link 与路径映射；LastAccessTime 不作为不可变字段，因为读取可改变它。关闭成功才移除所属记录，失败的原 HANDLE 保留，不以 JS 对象或目录存在代替关闭事实。

Windows 的 attached 与无 attachment 锁都只在原 `CloseHandle` 成功后结束实际 region：attachment 必须先确认完整关闭，不先执行 `UnlockFileEx`；scope 失败保留 region，原 HANDLE 关闭失败也保留同一 HANDLE 与 DLL 供重试，已成功关闭的 attachment 不重复关闭。原 Profile 父子释放约束与 POSIX 锁合同保持。[原 Windows scope 测试](../../test/isolated/artifact-access/windows-scope.test.ts)新增隔离 FFI mock，核 scope／原 HANDLE 关闭失败时模拟 region 仍拒绝竞争 EX、同原 HANDLE 重试及幂等；mock 不替代原生 Windows 句柄与 ACL 证据。

[Windows 私有路径端口](windows-path-security.ts)的 `copyPrivateFile` 从原只读 HANDLE 读到 EOF 并复核完整原 size／身份，source 可采用上述 public ACL，不修权限；target 以当前 Token SID 的 protected DACL 和 CREATE_NEW 原 HANDLE 创建。`writePrivateArtifactFile` 接受最多 1 GiB 的明确制品字节，普通 `writePrivateFile` 的原 8 MiB 边界不变。复制与写入使用有限块及短写循环、FlushFileBuffers、原对象／parents 复核和严格关闭，完整内容 SHA 仍由制品消费 owner 核对。`movePrivateEntry` 保留原 source 身份，在同卷通过同步 write-through 原生 move 发布，不采用跨卷 copy 或按 POSIX mode 假验证权限。

原私有单文件撤销使用 [Windows private removal](windows-private-file-removal.ts) 的原 DELETE HANDLE／祖先 pin／FileID 和严格关闭，只删除已经核准的登记文件；完整安装树删除仍归安装 removal owner。登记调用的所有 prefix EX 共享同次关闭确认，任一原资源关闭未知时保留全部 EX，不能只保护发生错误的一侧。

这些端口与源码／mock 邻接验证只是当前实现边界，不能声明原生 Windows 安装或完整资源退出资格；Windows Native、Daemon、GC、PTY 及跨代码版本完整链仍待对应原生验收。metadata 的纯 Node／POSIX 读取与显式 Windows acquire 分离；[锁端口](locks.ts)在执行原生调用时经[原生桥接](native-ffi.ts)加载固定系统库。Electron Node 使用候选或开发闭包中的 Koffi，Bun 测试继续使用自身 FFI。Windows 系统 DLL、ACL、原 HANDLE 和关闭确认仍由原端口管理。

Windows Electron Node 的 C 字符串读取先用系统 C 运行库取得字节数，再复制定长字节并按 UTF-8 解码。Electron 44.3.0 上，直接调用 Koffi 的字符串解码会使进程退出。修复覆盖安装、配套进程和命名管道读取当前用户 SID 的路径。[原机回归](../../../../tests/isolated/unified-agent/windows-native-runtime.test.ts)使用封装后的 Electron 创建私有目录，并核对实际 SQLite 和原 Windows Job 的退出。

[Darwin Browser owner](../tools/browser/README.md)复用以下launchd／coalition原语及同包guardian资产，以独立Browser label／nonce监督原daemon和Chrome；不借用Shell或MCP能力，不从PID枚举或注册移除推导完整停止。Darwin目录扫描另以持有父FD的原生相对接口实现。

## Shell guardian 与 macOS confinement

[Shell Job owner](../jobs/README.md)负责固定 launcher、Seatbelt、资产/目录新鲜度及 macOS 运行范围。私有 [owned-child port](process/darwin-owned-child.ts)保留准确原根直到真实停止证明与精确回收，所有结束入口加入同一次 closing。普通 POSIX 只监督原组、confined 固定拒绝 fork；默认宿主另由[launchd broker](process/darwin-launchd-supervisor.ts)创建独占 resource coalition，[coalition port](process/darwin-owned-coalition.ts)以原 guardian 身份、内核 task count 和原 pidversion 信号核允许 fork/setsid 的完整后代。控制秘密、父 EOF/SIGKILL、准确注册清理与实际测试范围归 Jobs owner；数值 PGID、PID 枚举或 bootout 本身不构成全树证明。当前 Desktop 配套 Service 的 broker 和 guardian 由同一 Electron 的 Node 模式启动。受管子进程读取固定的运行时资产，macOS 可读范围包含该 Electron 的实际 Frameworks。冷 import 不加载系统库，持久 reference 只供核实原事实。

owned-child的非阻塞pipe每轮通过 `readSync` 读取最多32KiB，使用同次原生异常保存的错误，避免在FFI返回和JS转换之后再取线程errno。`EAGAIN`／`EINTR`只继续原轮询，其他错误沿原helper失败收束；node:fs不接管FD的关闭或原根所有权。真实暂态错误后的errno干扰、完整双流与准确reap由[原生回归](../../test/isolated/jobs/darwin-owned-child.test.ts)验证；自然负载EPERM的历史触发源仍未知。

共享 launchd broker 在创建原私有目录后，控制 socket 的 listen、plist 写入与 bootstrap 同属启动收尾。失败先等待控制 server 的实际关闭；尚未 attempt bootstrap 时只按原 dev／ino 清理准备目录，已 attempt 且业务尚未派发时须沿准确原 label／domain 撤销并核 `print` code 113，不能把 bootstrap 回复失败当成未登记。控制关闭或准确撤销未确认时保原目录和首次错误；业务已可能派发时不据此制造 transport `ended`。原0600私有失败记录保存有限 message／causeCode／syscall／address 和原8KiB stderr，不记录配置或秘密。[启动回归](../../test/isolated/jobs/darwin-launchd-startup.test.ts)只覆盖原 listen 拒绝与 bootstrap 回复未确认两项准备缺口；完整 MCP／Shell 和正式安装调用者的本机资格归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-stdio-完整连接与正常退出)。

## 所属进程的只读身份观察

公开 [process-observation](../process-observation.ts) leaf 由 Shell、MCP 与 Service 的实际 effect owner 显式调用，共享 [owned-process-observation](process/owned-process-observation.ts) 的 Darwin libproc PPID／sec／usec 读取与原 birth 对比。import 不打开 native 库；只有实际观察才加载，非 Darwin 或无法取得原身份时保存有限 unavailable。原 birth 一致为 alive，准确不同为 reused，只有内核 ESRCH 确认 absent；不能从读取失败推断进程已退出。该 leaf 不启动、枚举或发送信号，也不授予 Task／Job、Profile 或恢复 authority。

观察身份与停止所有权分别由 [Jobs owner](../jobs/README.md)和[MCP owner](../mcp/README.md)定义。各纯 decoder 只核有限历史数据和原 binding，冷读取不调用 native observer，也不把 PID 重新构造成控制句柄。完整构建的每个公开 leaf 由[源码树外 consumer](../../../../tests/isolated/unified-agent/built-package.test.ts)解析实际产物；运行证据仍只覆盖本机平台和对应 owner 的原流程。

Windows 私有 [owned-child](process/windows-owned-child.ts)新增 `retainMembers()`，只从自己的原Job有界读取成员，逐个持原QUERY／SYNC HANDLE并核FILETIME、Job成员资格与完整映像；Toolhelp的parentPid只定位这些已证成员，不提供创建证明或停止权。获取／关闭失败保同一原owner，parent关闭后成员inspect为uncertain。`readEvidence().job.terminationRequested`记录实际请求TerminateJobObject，供[Native正式安装caller](../../../../tests/fixtures/unified-agent/windows-native-installation.qualification.ts)把普通退出与fixture清理区分；原stop／I/O／unknown合同保持。[原完整Job文件](../../test/isolated/jobs/windows-owned-child.test.ts)保既有断言／预算，新增原成员与自然退出要求；本机mock通过、实际Windows case尚未执行。这不补齐整个Runtime descendant census、activeResources／handles、RSS或平台资格。

2026-10-27共享 [launchd broker](process/darwin-launchd-supervisor.ts) 的guardian输入改为完整NDJSON／严格UTF-8：唯一terminal后仍保留串行处理链，收到EOF并关闭后才移除注册和转发终态；额外／截断帧、异常关闭和错误均sticky失败。terminal后2秒未见完整EOF／close即unknown，避免等待无期限。Shell及MCP guardian均发送terminal后自行退出，broker仅在对端EOF后关闭写半部；[三目的fake通道回归](../../test/isolated/jobs/darwin-launchd-channel.test.ts)覆盖延迟回调、半关闭、缺EOF／close和损坏尾部，不启动launchctl、socket监听或业务进程。修正后的真实Shell／MCP／Browser资格尚未复验，旧MCP间歇失败不据此归因。

macOS guardian 的 [owned-child](process/darwin-owned-child.ts) 将原有管道写端交给已绑定的 Rust 伴随组件。组件持有本次 argv 和环境的原生内存，直接创建原进程，返回 PID 后由 guardian 继续观测和最终回收。独立打包 Shell 必须携带相同构建的 native/files。
