# 通用进程隔离

本库是宿主内部的受限执行入口。授权方提供有效范围标识、允许执行的单个原生映像和完整只读资源集合。库不读取程序语义、安装清单或项目路径，不接收来宾的授权声明。适用策略见[执行边界](../../docs/active/execution-boundary.md)。Windows 默认 Shell 通过原生组件调用 system_image，Resources 的独立测试不能替代产品验证。

仅 native-test 编译的对照夹具 Resources::prepare 接收调用方已验证的相对路径和字节，创建私有映像与只读资源树。总计最多 12001 个文件、384 MiB，映像最多 256 MiB。原始字节仅在对象生命周期内保留。每次调用必须由宿主重新核对授权和内容版本，不得将过期授权标识交给 execute。权限收窄或内容变化时关闭原对象。资源复用必须独占，重新打开并逐项比对；完整性或回收未知的对象不能再次运行。close 返回最终清理结果。

Invocation 只允许字面参数、KITE_INPUT_ 开头的显式环境、临时工作目录及其写权限、子进程策略、断网、最长 300 秒运行期限与取消信号。KITE_RESOURCE_ROOT 指向只读树。execute_stream 支持有界字节输入和 stdout、stderr 有界分流队列。调用方必须及时接收，两路共用预算，超限或接收端停止则回收原进程树。execute 默认空输入，最多排空 1 MiB 输出。首版未提供外部目录直挂、工作区写回、内存配额或受管端口。不能代替完整 Shell Job。

Windows 复用 Runner 的 AppContainer、受限继承句柄、ACL 租约和 Job Object。只允许一个进程或最多 16 个。macOS 使用 Seatbelt，禁用子进程或允许同一映像，回收独立进程组；后者不保证处理主动逃离进程组的后代。两端均不开放网络。平台提供的系统资源不等于宿主显式授予的数据。

在本目录运行 cargo test --locked --features native-test --test process -- --nocapture。样例通过运行时文件决定目标，未链接本库。比较相同读取任务，分别记录初次准备、每次核验、执行和清理，原生执行器测试没有客户端审批观测。Windows 验证沿用 19045 兼容基线。

Offline 阻止来宾与宿主通信。Windows AppContainer 仍可创建套接字并绑定端口，不能承诺 bind 失败。要求禁止监听的 DenyListen 在 Windows 启动前返回 network_unavailable，macOS 由 Seatbelt 拒绝。单独声明 ManagedLoopback 两端均拒绝。实际受管服务与代理由宿主 Job 管理。原生测试分开探测绑定和双向回环连通性。

prepare_cancellable 接收宿主取消标记。准备和复核中每 64 KiB 检查，取消不会交付未核验的映像。Windows 准备与执行共用 Runner 的 19045 下限与私有根创建检查。失败启动、异常退出、重新授权和清理分别在原生夹具核对。

输出消费者不在 I/O 线程内执行。发送失败或额度耗尽时终止任务，确认关闭和清理后才允许下一次执行。Windows 在对象存活期间最多固定 2048 个数据文件。macOS 未改变的非程序文件在身份和纳秒时间复核后省去重复内容读取。每轮记录实际内容读取和创建时的文件身份对照，pinned_peak 只计资源验证持有的文件与目录句柄，不含系统内部对象。

Windows system_image 由默认 Shell 通过原生组件调用。直接执行固定系统控制台映像，私有工作目录起初只有明确输入的只读副本。不存在的操作数保持缺失，程序成功创建后才按指定名称检查与交付。依赖相同的 Job、AppContainer、流预算和回收逻辑。不向系统目录传播 ACL。

Windows execute_original 只接受宿主已绑定的工作区一级目录、程序摘要和有界文件身份。连接现有工作区锁、按句柄的只读授权与中断恢复，直接使用原程序、原 cwd，不把文件正文传到运行器。
