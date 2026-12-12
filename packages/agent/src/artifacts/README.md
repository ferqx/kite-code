# 不可变 Artifact leaf

公开 `@kite-ai/agent/artifacts` import 不打开资源。宿主显式选择 profile、Store 与读写范围；知道 hash 或文件路径不能取得引用授权。发布按照临时私有文件、完整 hash/size、必要同步、不覆盖的不可变文件发布、完整内容复核和 Store 登记的顺序进行。POSIX 保留原 hardlink 分支；原 writer 在减权与 file fsync 后只关闭一次，再不覆盖发布并同步移除 temp，随后才做完整复核、目录 fsync 与 Store 登记。临时别名清理会改变同 inode 的 ctime，不能留到登记 await 后，否则已登记读流或另一次 Worker 复核可能因宿主自己的清理被拒绝。writer 关闭抛错时不重试数字 fd，也不删除未确认关闭的临时路径，保持原异常顺序。失败可能留下孤立已发布字节，不能成功引用缺失内容。MIME 属于准确引用，同字节多 MIME 引用共享一个物理 Blob，原引用 metadata 不可更改。

`publishStream` 接受具 scope 的发布 metadata 和 Iterable/AsyncIterable<Uint8Array>；每次移交块在写入前复制为最多 64 KiB 的工作块。总大小使用 Decimal64，限制只来自 SQLite signed integer 表示资格与真实 IO，不设旧 16 MiB 或累计产物额度。source 异常、取消或非法 chunk 会清理临时文件且不登记引用。`publish(Uint8Array)` 是完整 bytes 的便利入口，会复制调用时数据，受真实内存能力影响。

异步发布在64块或8ms工作预算后让出真实事件循环，并复核原取消信号；Windows 重复 Blob 采用的完整回读也由原 HANDLE／目录 owner 分片推进，同步维护调用仍消费同一完整证明。没有在最后权限／发布 CAS 内增加让出，也没有跳过完整 EOF/hash/identity。大图链路暴露的连续同步写入因此可取消；[发布回归](../../test/isolated/artifacts/nonblocking-publish.test.ts)核在物理发布前取消、无登记／无目标 Blob、后续成功和完整重复采用。[性能范围](../tools/files/README.md#当前验证与性能)不对同步系统调用承诺实时上限。

`readStream` 先核准确 Store、Session、subject 和 scope，再 no-follow 打开只读不可变 Blob，逐块完整核 hash、size 和 FD 前后 identity。**只有成功 EOF 才证明完整内容**；提前停止、取消或末尾校验错误不能把已接收前缀称为全文。消费者必须完成迭代或调用 iterator.return，close 会排空真实在途操作后释放 profile 使用权。`read` 便利入口收集完整 bytes 并在成功完整校验后返回。

POSIX [文件读取](../artifacts-files.ts)为三类消费者保持同一完整验证：公开chunks按剩余大小分配独占chunk，每块最多64KiB，已yield字节不复用；内部verify只持一个最多64KiB的scratch；完整read在opened真实大小／身份通过后直接填充一个目标buffer，不保chunk列表后再concat。三者到达声明大小后仍做1字节真实EOF探测，再核完整hash／size／ctime；增长、截断或元数据变化拒绝，异常及iterator.return／throw均关闭FD。完整read仅受运行时连续Buffer能力限制，无法分配时明确 `artifact_content_unavailable`，流式读取没有新增累计内容额度。Windows原生读取与完整read的原路径保持，本轮POSIX优化不构成Windows新资格。

公开 `read`、`readReference`、`readStream` 和发布后的完整回读异步消费同一验证器，每64KiB推进一块，累计8ms或64块后让出真实事件循环，并在继续读取前核原取消信号。`Promise` 或流的微任务交接不能代替这个检查点。原FD／HANDLE与活动票据一直保留到完整EOF、取消或提前return实际关闭；`close`不抢先关闭在途句柄。整个正文仍需逐字节读取、计算摘要并核对最终身份，单次系统调用和连续结果分配不承诺实时延迟。显式同步文件辅助入口保留原合同；异步分片不授予正文前缀完整资格，也不缓存授权或跳过验证。

[缓冲区回归](../../test/isolated/artifacts/artifact-files.test.ts)在独立子进程内核实际分配、短读UTF-8、公开chunk所有权、三种消费者的EOF／hash／size／immutable／symlink／inode／ctime门禁与关闭。18字节tiny完整读的Buffer.alloc累计由131072降至19字节；200000字节verify由327680降至65537字节，完整read为200001字节且concat为零。这是局部分配证据，不等于RSS或整机footprint降幅；原接纳队列、scope与引用授权保持。取舍见[完整验证与有界工作内存](../../../../.agents/notes/implemented/architecture/2026-10-16-bounded-verified-file-reads.md)。

[本地响应性回归](../../test/isolated/artifacts/nonblocking-read.test.ts)在真实完整Blob读取中核宏任务和Store查询进展、三种读取的中途取消、原FD关闭、提前结束、关闭排空与中途篡改拒绝；范围和预取消在正文IO前拒绝。Windows原生场景仍需实际平台运行，不由POSIX的FD观察替代。

`readReference({expectedStoreId, reference})` 在同一个在途读取中实时查询准确 scope 的登记引用，逐项保持完整原 metadata（含出处、MIME、hash 和 size）的 canonical 相等，再沿同一完整文件验证返回 bytes；不缓存引用或授权。`expectedStoreId` 是当前连接准入，`reference.storeId` 是原引用出处，恢复后不能互换。中立 `ArtifactContentStore` 将这个入口设为可选：Runtime 使用它避免先查询、再由默认 `read` 重复查询同一引用；未提供该入口的自定义端口保留原 Runtime metadata 校验与 `read` 路径。包装读取的端口需要明确包装所提供的两个入口，不能把一个入口的阻塞或取消钩子当作另一个入口也已执行。Runtime 在读取前后仍核取消并复核完整 bytes 的 size/hash，发布、owner 守卫和每段持久检查点保持。

每个 Artifact Store 最多接纳8个活动操作，其中读取最多6个，为真实输出发布保留进展空间。其余操作进入可取消的有界队列：最多64项、读取最多32项，排队 metadata 与已知字节数组合计预算16MiB。这是内部正式票据保留量，不是单个或累计 Artifact 的大小限制；空闲时的大文件仍可完整发布。超出预算的调用等待共享容量通知，不因正常拥塞返回 `artifact_busy`，也不重试已经发生的发布或登记。每批最多连续交接4个发布后给等待读取机会，避免读取洪峰误伤模型发布，也避免发布持续饿死读取。惰性 source 闭包和调用方保留的 Promise／载荷不由这个队列预算计量，不能据此承诺任意无限并发的常量内存。

`read`、`readReference` 和 `readStream` 均接受 `AbortSignal`；Runtime 的正文读取与发布取消沿中立端口传递。排队期间取消立即移除票据，溢出等待也立即结束，不再查询 Store；已接纳的读取仍遵守原完整文件校验与取消边界。scope 和 metadata 在调用时封存，signal 不传入 Worker。 公开 Runtime.readArtifact 的普通／legacy 引用查询同样先剥离 signal，只把纯范围参数交给 SQLite；读取前后检查取消，实际 Artifact 读取继续收到同一 signal。取消只结束该次读取，不取消原业务、改写视图或推进水位；[真实 Runtime 回归](../../test/isolated/artifacts/context.test.ts)核未取消 signal 的完整二进制读取与预取消隔离。`publish(Uint8Array)` 保持调用时bytes：排队预算足够时立即复制，超预算时同步按64KiB块写入未发布的私有snapshot，再等待容量；封存成功后关闭writer和目录句柄，等待期间只保原路径与identity/size/change。活动槽内重开并完整复核，最后清理snapshot，不持文件句柄或permit等待其他许可，也不提前发布Blob或登记引用。

close 拒绝新操作，唤醒尚未取得正式票据的调用为 `artifact_closed`，等待这些调用清理snapshot，并排空已接纳活动及队列后才释放Profile使用权。原生snapshot关闭未确认时保原错误和资源，不重复关闭旧数字fd/HANDLE；停止新准入，close明确 `artifact_snapshot_cleanup_unconfirmed`并保Profile锁，不能误报成功。原8/6并发、公平交接和完整EOF/hash/scope均保持。保留参数与公平性的理由见[原有界接纳决定](../../../../.agents/notes/implemented/architecture/2026-10-15-artifact-admission-backpressure.md)，正常拥塞继续等待的取舍见[正常Loop决定](../../../../.agents/notes/implemented/bug-fix/2026-10-17-normal-loop-checkpoints.md)。[真实背压回归](../../test/isolated/artifacts/backpressure.test.ts)核104个并发发布、bytes/scope封存、排队取消、关闭排空、单次真实Model输出完成和未确认关闭。

Store 登记使用同一固定scratch的完整验证器，不把整 Blob 分配到 Worker 事务中。正式 Worker 每8ms或64块把尚未进入事务的原登记请求退回同类别队首，让正文／查询类别继续；原request ID、arrival、容量和close barrier保持，没有并发执行SQL或接受caller传入的已验证标记。实际完整EOF后才进入原短事务，再核Store／scope。证明跨首个BEGIN等待保留时，提交前仍核实际路径及dev／ino／size／ctime／mtime／mode，漂移拒绝；最终ACK或错误关闭原生成器。直接同步Operations调用保持同步完整验证。具体队列与[真实大Blob／漂移回归](../../test/isolated/storage/artifact-verification.test.ts)归[Store owner](../storage/README.md)。Windows x64 使用下面的固定原生实现；其他 Windows architecture 仍明确 unsupported。本机 macOS 证据不代表 Windows/Linux、独立安装或跨平台发行资格。

Windows [内部媒体 leaf](../platform/windows-artifact-files.ts)仅在实际调用时加载固定 System DLL，读取当前 token SID，不接受 caller HANDLE、SID、ACL 或 DLL。Profile/blob 目录仍用原 [Windows 私有路径政策](../platform/windows-path-security.README.md)，未改变 Profile/config 的 FA DACL。实际流写入使用原子 CREATE_NEW 私有 temporary 和原 HANDLE，每块最多 64 KiB，保 signed-64 总字节计数。只有这个新建 temporary 可通过 SetSecurityInfo 减权为 protected currentSID-only FILE_GENERIC_READ；已有对象 ACL 不修复。owner 主动改 ACL 与 POSIX owner 主动 chmod 类似，不属于防御同一 owner 的独立安全边界。

媒体读写在每层目录核验无重解析路径，打开阻止删除共享的目录 HANDLE，再对保留 HANDLE 和按路径独立重开的对象核对身份及原私有 DACL。发布复用临时文件已经持有的 Profile 和 blobs 目录 HANDLE，并单独持有目标哈希目录。原子重命名前后重新核验三层目录，目标相对路径绑定到实际哈希目录 HANDLE。缺失目录由发布流程准备。完整读取后重核原目录及文件，逐段核文件长度、EOF、变更时间和摘要。每个模型输出段都重新核验自身路径与范围。[真实 Windows 回归](../../test/isolated/artifacts/windows.test.ts)核实持有中的 blobs 目录不能移走、临时扩大目录 ACL 会拒绝发布、扩大哈希目录 ACL 会拒绝读入和发布，恢复 ACL 后可从原引用读回字节。本机 Windows x64 运行通过 4 项，共 75 个断言。

这项独立 FR 政策、不覆盖发布和 SQL 失败保 orphan 的原因见[媒体发布提案](../../../../.agents/notes/proposed/architecture/2026-10-04-windows-artifact-handle-publication.md)。原生 Windows 资格尚未完成，提案状态不把本机 POSIX 证据扩大到 Windows。

publication 保留 Profile、blobs、hash-prefix 的目录 HANDLE 并禁止 DELETE sharing，原目标身份在调用前后核验。固定 System `ntdll.dll` 的 `NtSetInformationFile(FileRenameInformation=10)` 使用保留的 hash-prefix HANDLE 和相对 hash 名，`ReplaceIfExists=false`，不使用路径式源 rename、跨卷复制或覆盖。本机实际 Win32 wrapper 对该 relative RootDirectory 形式返回 error 87；原生入口保留原目录约束。只有 `STATUS_OBJECT_NAME_COLLISION` 走既有 blob 的完整 EOF/hash 核验，其他 NTSTATUS（包括 pending）均不冒充完成。正常最终文件必须 regular、非 reparse、nlink1、currentSID owner 和精确只读 DACL；读前后还核原 HANDLE/当前路径 volume/file identity、change time、完整 size/hash。reader 允许原可信 publisher 的旧 WRITE/DELETE HANDLE 完成 flush，新写打开仍被只读 DACL拒绝；读取时变更依靠完整 EOF与最终 identity/hash 复核拒绝。提前 return 或失败也关闭文件和全部保留目录 HANDLE。原生类型与用户态入口依据 [NtSetInformationFile](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/nf-ntifs-ntsetinformationfile)。

2026-10-15 本机 Windows x64/Bun 1.4.2 的完整 Windows 文件为 4 pass、1 项 POSIX-only skip、64 断言，覆盖真实 SQL orphan、同 hash 双进程、完整冷读及两处所属进程强杀。硬链接攻击夹具仅由 owner 临时授予自身 FA 以创建链接，在断言前恢复原精确 FR；删除链接也明确经过 owner grant/restore，原 nlink、宽 ACL 和完整性断言保留。默认 Service 长任务另核大模型输入封存和压缩继续。这些证据不代替 installed／全部 paired／断电或持续数周资格。

temporary 在 rename 前后通过原 writer HANDLE FlushFileBuffers，关闭 writer 后才完整复核并登记 SQL reference。未发布 temporary 的清理由原先获得 DELETE 权限的 HANDLE执行 FileDispositionInfo，FR减权后也不修 ACL；已发布文件在后续失败中仅留下 orphan，不删除。正常 API 返回与进程强杀窗口不等于断电证明：微软的 [FlushFileBuffers](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-flushfilebuffers)契约只明确指定文件的缓冲写出；本实现未证明 Windows power-loss 下的 directory durability，也不声称 SQLite/文件系统原子事务。no-overwrite/目录 HANDLE 语义依据 [FILE_RENAME_INFO](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_rename_info)和 [SetFileInformationByHandle](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle)，不是将 MoveFileEx 旗标冒充 POSIX directory fsync。

[Windows 专项](../../test/isolated/artifacts/windows.test.ts)在 actual win32 必须执行原生正文/取消/close drain、SQL失败 orphan、错误 hash、hardlink/宽 ACL/junction和进程强杀；没有 backend availability skip。源码树外编译公共 Store/Artifact 两进程同 hash与冷只读在本机也运行，Node/POSIX import 验证不加载 DLL。Windows 原生场景未在本机运行，不能把本机非 Windows skip 当资格；实际 Windows CI结果仍须独立提供。强杀第二窗口准确是内部 native publication 后、SQL reference 提交前，不冒充已成功的公共发布。

验证位于 [scope/发布回归](../../test/isolated/artifacts/artifacts.test.ts)、[大流式正文](../../test/isolated/artifacts/stream.test.ts)及[真实 Core Files 大正文](../../test/isolated/files/large.test.ts)。发布回归核八个活动槽、有界队列／超载、排队取消、发布进展、读写公平、关闭排空和真实双进程；大流式正文仍完整读取，不把排队预算当内容截断线。原回归另有一例只延迟真实 Worker 已提交的登记回执：公开读流取首块后让原发布完成，再完整读取 EOF，核完整正文／hash与目标 inode／ctime保持。这证明本宿主登记后的延迟清理竞争修复，不把 POSIX link→unlink 的跨进程两 syscall短可见窗口称为已消除；原完整 hash／size／mode／inode／ctime守卫不放宽。准确原红、完整回归与资格范围归[本轮进度](../../../../docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11native-完整历史校准与正文解析)。多主子流的实际压力证据归[Service owner](../../../../apps/service/README.md#多主子会话流与读取压力)。流式 Artifact、完整文件产物与模型实际正文输入是不同事实；[Runtime 正文交接](../model-body/README.md)用准确原 scope 验证和实际 Model 回执分别证明后者，引用自身不代替全文。

恢复后的 `expectedStoreId` 只校验当前连接准入；返回引用的 `storeId` 保留真实 `blob_ref.origin_store_id`。执行 scope 另核引用出处与原 Execution/Command 一致，Session、subject、准确 scope 校验不变。旧引用不能在新 Store 重新登记或重绑定；发布、执行和 owner 资格仍要求当前 Store。实际恢复读、新 Run 展开与跨出处拒绝见[恢复正文回归](../../test/isolated/restored-media/read.test.ts)。


私有 ModelRequest 可以采用[分块归档](../model-body/README.md)，外部引用始终核对原完整长度、SHA 和出处。普通 Artifact 的文件路径和媒体读取继续沿原物理表示。分块只沿原授权请求读取；没有独立可供客户端申请的媒体引用。备份存储实际唯一块，检查时逐份验证完整逻辑请求，GC 从保留的原请求向各块保留引用。 [离线维护](../maintenance/README.md#模型请求归档的分批回收)
