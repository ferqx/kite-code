# Shell 工具平台兼容性

状态：active

读取时机：修改 Shell 选择、进程监督、超时、取消或平台隔离时。

验证：[命令启动](../../packages/agent/test/isolated/jobs/shell-start.test.ts) · [Windows 清理](../../packages/agent/test/isolated/jobs/windows-shell-cleanup.test.ts) · [macOS 宿主](../../packages/agent/test/isolated/jobs/macos-host-shell.test.ts)。另核对类型检查及[对应平台资格](execution-platform-support.md)。隔离测试不能替代原生进程、文件系统与网络边界验证。

## Shell 解析与执行

[Shell 工具](../../packages/agent/src/tools/shell.README.md)负责参数与结果，[Job](../../packages/agent/src/jobs/README.md)负责执行环境、进程与收尾。实际命令、工作区、执行根、环境与授权范围在派发前核实。计划批准不授予 Shell 权限。进入执行的后端必须兑现本次获准的范围。

Windows 桌面默认优先完整 Git for Windows。仅在明确未发现完整安装时，自动选择已核验的最高可用 PowerShell 版本。显式选择 PowerShell 也使用同一版本选择规则。会话封存解释器，已派发的命令按原方式结算。最低系统、受限与原装进程权限见[Windows Shell 沙箱](windows-shell-sandbox.md)。

macOS 默认 Seatbelt 仍使用宿主工具链，进程由原 guardian 监督。Linux 没有正式的新 Shell 派发路径，旧记录按[平台支持](execution-platform-support.md)读取。

## 取消、超时与输出

附着命令受原 Run 的期限和取消约束。前台命令可设置从原 Job 执行开始计的期限，审批与排队时间不计入。显式后台命令和具备独立生命周期的受管服务分别处理。超时或取消后跟踪原进程及其后代，核对实际关闭和资源回收。Windows 按原 Job 的句柄取证，macOS 按原 launchd coalition 和根进程取证。清理未知时保留原结果与恢复事实，不能推定成功或更换解释器重跑。[取消与恢复](cancel-resume-cleanup.md)

输出通过原 Job 的稳定游标读取。终态按原执行证据结算。缺失或省略的输出必须如实反映，接续读取不能引入假换行、改变顺序或把另一执行的输出并入。具体上限、持久记录与回收见[输出目录](../../packages/agent/src/jobs/README.md#宿主输出目录的生命周期)。

## Git Worktree

[工作树工具](../../packages/agent/src/tools/git-worktree/README.md#可信资产与验证)按绑定的运行时选择 Electron Node 或 Bun，固定 Git 和 worker 资产。操作范围、写入授权、结果观察和删除归该工具维护。普通 Shell 或另一平台的工件不能授予 Worktree 的原生监管、重解析点或发行资格。
