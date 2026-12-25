# Execution Runtime

[ExecutionRuntime](index.ts) 是每个宿主工作区绑定持有的执行入口，沿用原 Job、Session、工作目录和授权。Shell 工具负责参数、整数会话和结果展示。[运行时等待](observation.ts)复用[扩展宿主](../extensions/host/action.ts)对原 Job 的可中断观察。前台和后台启动有独立的等待预算。默认续读每段最多观察 30 秒，段间不请求模型，也不重置所属 Run 的期限。显式等待到期不改变进程生命周期。

受管服务在绑定后发布首个地址，默认续读等待这条输出，已交付时直接返回快照。普通进程的日志不触发就绪。用户输入可提前结束等待，取消观察不代替进程树停止证明。宿主把已经核对的命令、目录、范围、后端及 Job 上下文组合成 ExecutionPlan。计划只在内存中使用，环境与可执行文件由后端闭包持有。执行 ID 在本会话内先占用再启动，清理确认后释放。启动失败但返回句柄时保留清理责任。

[执行协调器](coordinator.ts)只协调活动进程的交接。首次失败后，[诊断](diagnosis.ts)提取有限的拒绝类别，[策略](policy.ts)复核权限和可重复性，经过 Store 的独立单次批准后才允许启动新进程。新进程须匹配原句柄、命令、目录、上下文和本次 [grant](grants.ts)。首次与恢复进程共享输出和取消关系。恢复进程不会再次进入恢复，持久记录不能重建启动权。

## 平台与生命周期

- [后端工厂](backends.ts)装配 macOS、Windows 和显式 POSIX 适配器。[授权交集](authority.ts)从派发证据取得范围，[沙箱](sandbox.ts)和 [Seatbelt 编译入口](seatbelt.ts)执行范围。原装 Windows Git Bash 使用完整安装及原非提升用户权限，沿用 [Windows 执行边界](../../../../docs/active/windows-shell-sandbox.md)。
- [能力检测](capabilities.ts)读取宿主配置和当前进程的 Seatbelt 状态。探针不可用时标记未知，保留原生启动核验。检测不授予权限。已知宿主受限或配置自定义保护路径时不建议原生恢复。仅 Service 标记的自带资源可以列入单次原生审批，审批材料须说明当前用户可能修改这些文件。无法提前确定测试内部是否使用嵌套隔离时，仍以首次执行事实判断。
- [进程监督](process-supervisor.ts)将退出与管道关闭分开，并按原进程处理取消。Worktree 和 OfficeCLI 复用 Shell 执行计划。独立 Git 子进程、内置浏览器和 MCP 复用适用的监督原语，保留各自的守护进程、进程树证明和授权。没有增加常驻服务。

## 网络与服务

[网络范围判断](network-scope.ts)与受管 GET 共用目标语法。只接受单个回环 HTTP 目标或受支持的公网 HTTPS 目标，禁止把混合目标退到通用联网。普通进程根据解析出的调用、远端变更和 PowerShell 网络事实选择范围。描述、任意参数中的 URL 和程序输出都不能直接授权。权限摘要、审核材料和实际派发使用同一解析逻辑。原装 Git Bash 保留当前用户权限，Windows 普通进程不承诺按域名或本机地址隔离。

macOS Auto 工作区的公网代理只允许连接本次回环端口。[Seatbelt](../../../../native/process-policy/src/seatbelt.rs) 允许代理进程查询系统证书验证服务，保留 TLS 校验。程序不支持代理或证书不可信时返回错误。

[网络代理](network-broker.ts)和受管预览共用[端口管理](ports.ts)。受管服务从实际绑定的回环套接字登记地址。默认端口冲突时可以让系统分配空闲端口，明确指定端口时保留失败。工作区绑定、会话、根任务、路径前缀与存活状态共同限制访问。关闭监听、取消或复用端口会使旧记录失效。浏览器控制连接和代理凭证不加入预览目录。

普通进程的 listeners 查询必须持有原运行句柄。macOS [按进程组读取](listeners.ts)前后复核原进程出生身份。Windows [核对原 Job 成员](windows-listeners.ts)的活动句柄与系统 TCP 监听表。返回的监听事实仅用于观察，无法证明应用就绪或授予连接权限。无法确认时返回未知。查询按需进行，普通命令不扫描端口。

[回归](../../test/isolated/jobs/execution-runtime.test.ts)覆盖并发、句柄、清理和端口归属。[Service 恢复测试](../../../../apps/service/test/isolated/shell-recovery.test.ts)覆盖真实进程交接与拒绝。
