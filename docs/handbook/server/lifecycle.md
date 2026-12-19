# 启动、查看与停止

当前根正式入口已使用通用 Agent V1.3 候选，旧参数、State/stdio 拓扑及旧桌面截图只作历史参考；新入口的实际参数与行为以本页“通用”段落和[当前进度](../../plans/unified-agent-refactor-v1-progress.md)为准，未实现能力不能借旧描述启用。发行、安装与跨平台仍有未取得资格，详见[发布边界](../../active/release-control.md)。

## 默认客户端与源码入口

安装版 `kite-tui` 自动启动同发布包内的配套 Service。CLI 执行任务时使用相同的配套方式。新建制品的配套 Service 和共享 daemon 使用随包 Electron 内置的 Node。Desktop 的配套 Service 以独立进程运行，使用当前窗口所在候选的同一 Electron。显式 `--server <endpoint>` 连接共享 daemon。

Windows 安装版 Kite Desktop、`kite` 任务和 `kite-tui` 启动本地配套服务时，最多等待 60 秒接收服务的启动就绪消息。

源码入口从已构建的候选启动。`bun run tui` 打开 TUI 和配套服务，`bun run server` 显式启动 daemon 并打印同候选的 Web 地址。Bun 继续用于源码构建和测试。启动失败时保留相应退出码。 [构建与运行](../../development/local-development.md)

## 共享 daemon

```sh
kite server start
kite server status --json
kite server restart
kite server restart --cancel
kite web
kite server stop
```

源码将 `kite` 换为 `bun run agent`。start 仅在没有服务时启动；兼容实例可复用，即使 build 不同也不会自动替换，并提示 restart。业务协议不兼容时 start/web 失败，但支持稳定生命周期接口的实例仍可查询、停止和重启。

Windows 上，启动共享 daemon 会等待该子进程报告就绪或退出。按 Ctrl+C 可以结束前台等待。若当时还未确认启动结果，可用 `kite server status` 检查同一实例。

restart 默认只停止空闲实例；存在运行、审批等待或清理中的任务时返回 busy，保留原服务。`--cancel` 明确允许取消该 daemon 的任务并等待清理。stop 沿用取消并停止整个 daemon 的语义。关闭一个共享客户端不等于 stop。

restart 未指定工作区时沿用现存实例；显式 `--workspace` 不匹配则拒绝。没有实例时按 start 默认工作区启动。可用 `--kite-home` 和 `--server` 明确选择目标，不静默改投其他服务。

status 将运行 build、目标 build、业务兼容性与生命周期信息分开显示；`--json` 仅用于 status/web。成功读取 incompatible 状态仍是成功查询，start/restart 只有确认达到目标才成功。`--cancel` 仅用于 restart。

## 升级、退出与失败

安装更新只改变下一次启动的客户端版本。旧 TUI 与旧配套服务继续固定原版本；新打开的 TUI 使用新版本。共享服务需要显式 restart，安装器不替换运行进程。会话数据兼容单独检查，不能把进程重启当作数据迁移。

restart 先校验资源和可检查的存储格式，再请求停止旧实例。停止超时不强杀、不启动替代服务，旧实例可能仍在清理。旧实例已退出而新实例启动失败时，保留明确错误，不自动回滚数据或重启旧版本。通过 status 检查后重试；不删除未知 socket 或数据库。

重启可能改变 Web 地址，以 restart 或 web 的输出为准。旧页面提示版本不匹配时重新加载；旧地址无法访问时重新获取地址。

当前未发布开发阶段遗留、没有生命周期 v1 的实例仍需用匹配客户端停止，或按[排障](troubleshooting.md)核实后显式处理。此一次性边界不通过普通启动自动清理。

实现与剩余发布验证见[实施计划](../../plans/daemon-upgrade-lifecycle.md)。三平台发布资格必须由对应平台测试证明。

## 通用 Agent 开发生命周期

开发 CLI 启动的配套服务或共享 daemon 使用 Electron 内置 Node.js。桌面开发窗口用同一 Electron 运行自己的配套 Service。 [本地开发](../../development/local-development.md)

通用 Agent 开发入口已支持 `bun run cli:dev server start/status/stop/restart` 与 `bun run cli:dev web`。启动前显式构建新 Service 和 Web；默认使用用户目录 `~/.kite-code` 数据根中的 `development` profile，数据库直接位于 `~/.kite-code/development/core.db`，与 CLI/TUI/Desktop/Web 开发入口共用，启动工作目录不改变存储位置。显式 `--data-root` 可选择其他根，旧 checkout 数据的读取方式见[本地开发](../../development/local-development.md)。正式 `kite`、根 `server` 与安装发布入口选择完整候选，开发入口独立选择已构建的 Service 和 profile；不能混用两条入口推断同一实例。

开发命令保留上面的复用、固定工作区、空闲重启和明确取消语义。默认地址按原 profile 选择当前用户私有 Unix socket；`--server` 指定准确本地 socket，不接受 HTTP URL。status/stop/web 在没有实例时不创建目录或启动 Service；web 缺席返回错误。已有兼容实例的 start 复用不要求目标构建存在；真正启动或重启才验证目标文件。普通 start 在 Store 损坏时仍启动安全诊断服务，状态明确为数据不可用，业务读取返回错误而非空列表；restart 则先只读检查目标 Store 格式，失败保留旧实例。

开发CLI任务与TUI可显式连接这个socket，操作分别见[CLI共享连接](../cli/commands.md#通用开发入口连接共享服务)和[TUI共享连接](../clients/tui/getting-started.md#通用开发-tui-的共享连接)。省略共享客户端的工作区参数沿用daemon原工作区，显式不一致则拒绝。

私有端口只交付原身份与 HTTP 连接信息，业务和关闭使用公共 Client。父启动客户端退出不会停止 daemon。正常 stop 等待原 PID/启动身份实际退出；关闭后身份暂不可读时继续核对原进程，不能据此宣称已经退出。持续无法确认会返回身份不明错误，清理失败保留原资源；不会重复关闭、强杀或启动替代实例。当前真实完整验证限 macOS；Linux/Windows 尚未取得完整平台资格。

Windows x64 正式安装入口的Daemon源码现已接本机当前用户私有 named pipe。默认地址按真实SID和原profile固定，status JSON的endpoint可直接用于共享CLI/TUI的 `--server`；显式地址只接受 `\\.\pipe\kite-daemon-<小写字母、数字或连字符>`，不接受远端pipe、HTTP URL或自动改投。相同默认/显式地址指向同一记录，absent状态不建目录。正式启动和 restart 预检使用所选候选绑定的运行时和独立使用权；未具备候选证明的Windows开发制品明确返回 `daemon_artifact_unqualified`。运行中的旧候选继续固定原实例，安装指针切换只影响后续启动；stop以原kernel进程HANDLE确认退出。源码和有限mock不证明实际Windows安全、detach或完整用户链，原生资格按[发布边界](../../active/release-control.md)保留。

空闲关闭在服务内重新检查：运行、审批等待、后台工作、写入准备或清理中都会返回 busy，保留原服务。明确取消关闭只处理该实例拥有的工作；同 profile 的另一服务及其已接管命令不会因本实例退出被取消。普通历史读取不等于忙碌任务，但关闭会等待已有读取结束再释放数据库。

取消关闭受理后，当前实例停止接纳新的模型和工具派发。桌面在后台检查可以保留的原网页审批时，这项限制仍然生效。

尚未读完的附件上传也属于该实例的在途请求：取消关闭会中止其读取并等待原调用结算，不等待上传方继续发送，也不把关闭造成的提前结束认作上传成功。已完整读取并进入发布的上传仍按原申请完成收尾，资源释放不早于其结算。

普通配套客户端退出通过原父连接请求停止，并等待所拥有的服务保存终态和清理资源；配套 launcher 没有默认5秒强杀期限。配套服务收到 SIGINT／SIGTERM 也执行同一收尾。启动输入尚未完成时停止，不创建业务数据；已开始装配则先完成并清理原资源。[桌面退出](../clients/desktop/README.md)确认后立即关闭窗口，Main 保留所属资源在后台等待清理，完成后自行退出，不因二十秒到期强杀或再次提示。明确强制退出或可信宿主指定的强制回收仍可能中断保存，这类结果保持待核实，不从进程消失补写成功。共享客户端断开继续只释放其连接，不停止 daemon。

关闭受理不等于已经退出。若回复丢失，只查询原实例状态；不能凭旧回复重发或转向新实例。清理未确认时显示 `drain_failed`，保留诊断和数据使用锁，维护仍可能返回 busy。进程实际退出才是宿主可确认的完成事实。关闭普通 Client 网络不会触发此关闭操作。

实现、隔离进程验证与当前平台范围见[Service owner](../../../apps/service/README.md)和[V1.3 实施进度](../../plans/unified-agent-refactor-v1-progress.md)。

通用 Terminal 或完整 Native 安装后，可用 `<prefix>/bin/kite server start|status|stop` 操作该 profile 的服务。daemon 由所选制品的 Electron 内置 Node 启动。安装和回退只接受 Electron Node 制品。daemon 持有候选的使用锁。升级和回滚选择下一次启动的候选，运行中的 daemon 继续使用原候选并阻止卸载。停止使用公开的 `server stop`。 [终端制品说明](../../../apps/cli/docs/terminal-release.md)
