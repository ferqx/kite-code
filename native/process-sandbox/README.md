# 通用进程隔离

默认 Shell 调度和独立原生试验分别验收，范围见[平台实测](../../docs/plans/2026-12-24-rust-sandbox-shell-review.md#六实施结果与验证范围)。

Windows 受限控制台的私有输入按 Files 原生身份及内容复核，Bun stat 只与同源标识比较。PowerShell 使用固定程序启动。Git Bash 在严格 AppContainer 内初始化 MSYS 时访问全局对象目录失败，已知等价的字面文件表达式由[隔离工作进程](../windows-sandbox-runner/src/file_expression.rs)执行，支持复制、静默比较、输出和布尔、管道、顺序组合。没有可证明等价的执行方式时沿用原审批，失败不在宿主重试。

本库是宿主内部的受限执行入口。授权方提供有效范围标识、允许执行的单个原生映像和完整只读资源集合。库不读取程序语义、安装清单或项目路径，不接收来宾的授权声明。适用策略见[执行边界](../../docs/active/execution-boundary.md)。Windows 默认 Shell 通过原生组件调用 system_image，Resources 的独立测试不能替代产品验证。

仅 native-test 编译的对照夹具 Resources::prepare 接收调用方已验证的相对路径和字节，创建私有映像与只读资源树。总计最多 12001 个文件、384 MiB，映像最多 256 MiB。原始字节仅在对象生命周期内保留。每次调用必须由宿主重新核对授权和内容版本，不得将过期授权标识交给 execute。权限收窄或内容变化时关闭原对象。资源复用必须独占，重新打开并逐项比对；完整性或回收未知的对象不能再次运行。close 返回最终清理结果。

Invocation 只允许字面参数、KITE_INPUT_ 开头的显式环境、临时工作目录及其写权限、子进程策略、断网、最长 300 秒运行期限与取消信号。KITE_RESOURCE_ROOT 指向只读树。execute_stream 支持有界字节输入和 stdout、stderr 有界分流队列。调用方必须及时接收，两路共用预算，超限或接收端停止则回收原进程树。execute 默认空输入，最多排空 1 MiB 输出。首版未提供外部目录直挂、工作区写回、内存配额或受管端口。不能代替完整 Shell Job。

Windows 复用 Runner 的 AppContainer、受限继承句柄、ACL 租约和 Job Object。只允许一个进程或最多 16 个。macOS 使用 Seatbelt，禁用子进程或允许同一映像，回收独立进程组；后者不保证处理主动逃离进程组的后代。两端均不开放网络。平台提供的系统资源不等于宿主显式授予的数据。

[Windows 目录视图](src/projection.rs)在运行时从 System32 加载可选 ProjFS。工作区根的离线本地控制台程序显式传入目录且未绑定原路径 DLL 时，保留原程序，在私有只读工作目录按原相对参数访问数据。只列出选中范围，查询时核实路径、所有者和链接，按首次观察到的身份和大小读取。单次按需提供的数据总量为 384 MiB。新名称可见，已缓存内容不保证实时刷新。结束时先停止进程树，关闭新查询，按从深到浅的顺序用 [PrjDeleteFile](https://learn.microsoft.com/en-us/windows/win32/api/projectedfslib/nf-projectedfslib-prjdeletefile) 清除本次占位符，撤权并停止提供程序，删除空目录。详见[原生回归](tests/projection.rs)。缺少组件或依赖原路径的调用沿用固定只读租约。

在本目录运行 cargo test --locked --features native-test --test process -- --nocapture。样例通过运行时文件决定目标，未链接本库。比较相同读取任务，分别记录初次准备、每次核验、执行和清理，原生执行器测试没有客户端审批观测。Windows 验证沿用 19045 兼容基线。

Offline 阻止来宾与宿主通信。Windows AppContainer 仍可创建套接字并绑定端口，不能承诺 bind 失败。要求禁止监听的 DenyListen 在 Windows 启动前返回 network_unavailable，macOS 由 Seatbelt 拒绝。单独声明 ManagedLoopback 两端均拒绝。实际受管服务与代理由宿主 Job 管理。原生测试分开探测绑定和双向回环连通性。

prepare_cancellable 接收宿主取消标记。准备和复核中每 64 KiB 检查，取消不会交付未核验的映像。Windows 准备与执行共用 Runner 的 19045 下限与私有根创建检查。失败启动、异常退出、重新授权和清理分别在原生夹具核对。

输出消费者不在 I/O 线程内执行。发送失败或额度耗尽时终止任务，确认关闭和清理后才允许下一次执行。Windows 在对象存活期间最多固定 2048 个数据文件。macOS 未改变的非程序文件在身份和纳秒时间复核后省去重复内容读取。每轮记录实际内容读取和创建时的文件身份对照，pinned_peak 只计资源验证持有的文件与目录句柄，不含系统内部对象。

Windows system_image 由默认 Shell 通过原生组件调用。直接执行固定系统控制台映像，私有工作目录起初只有明确输入的只读副本。不存在的操作数保持缺失，程序成功创建后才按指定名称检查与交付。依赖相同的 Job、AppContainer、流预算和回收逻辑。不向系统目录传播 ACL。

文件表达式与公网代理使用同一套[工作进程副本](src/windows.rs)。原生组件在启动前核对宿主绑定的 kite-windows-runner.exe 及摘要，持有拒写和拒删除的原句柄，复制到新的私有目录并复核副本。授权只覆盖副本目录的读取和执行。进程树停止后撤销租约并删除副本。系统防护服务只提供网络租约，开发版和已安装版的程序字节可以不同。

Windows execute_original 接收宿主绑定的工作区根或一级工作子目录、映像摘要、明确文件与目录身份。显式目录按枚举顺序逐项固定，目录项类型只作提示，按打开的句柄检查对象并拒绝敏感项、链接和超限目录。核验、授权与回收使用同一个固定句柄，恢复账本只保存身份和排序后对象集合的摘要。内容由进程自行打开。系统程序只有在参数保留末尾斜杠时才能选取目录。新加入的对象不继承授权。系统程序保持单进程，根目录内的项目程序允许同一 Job 内的受限子进程。连接现有工作区锁、按句柄的只读授权与中断恢复，直接使用原程序、原 cwd，不把文件正文传到运行器。原生控制台启动、运行及退出期间使用同一防护服务管道，丢失租约时停止进程树，拒绝输出交付。

macOS 默认 Shell 由 guardian 使用 [spawn_owned](src/mac.rs) 将已授权的映像、完整参数和环境交给 posix_spawn。launchd 监督、子进程观测、停止和回收仍由原 guardian 持有。仅 native-test 编译进程组对照路径。

Windows 根目录受限程序的显式 public 请求通过[多连接通道](src/tunnel.rs)接入已有宿主 CONNECT 代理。此时只允许固定的工作区根和程序映像，不接收附加文件、目录和模块授权。运行器的通道进程只在当前离线容器内收发字节，与业务进程同属一个 Job，共用 16 个进程的预算。未授权时不创建套接字或代理环境变量。见[网络边界](../../docs/active/windows-shell-sandbox.md#公网代理通道)。
