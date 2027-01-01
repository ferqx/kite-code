# 本机 Service 与会话生命周期

状态：active

读取时机：调整本机配套服务、共享 daemon、桌面启动、退出和 Store 兼容边界时。

验证：[配套接入](../../apps/service/test/isolated/paired.test.ts) · [关闭](../../apps/service/test/isolated/paired-shutdown.test.ts) · [启动恢复](../../packages/agent/test/isolated/recovery/run-resume-group-runtime.test.ts)

## 当前拓扑

CLI 和 TUI 默认启动同候选的配套 Service。显式指定服务地址时连接共享 daemon，不能在连接失败后静默切换到另一个实例。桌面主进程持有配套服务与具名 IPC，渲染进程不取得底层执行权。Web 通过只读网关访问已开放的范围。各进程关系见[运行拓扑](../development/architecture/topology.md)，启动参数、共享服务与重启见[生命周期手册](../handbook/server/lifecycle.md)。

连接建立后，客户端通过[公开 Client](../../packages/client/README.md)读取和提交请求。打开历史、事件重连和接管执行分别处理。读到活动轮不代表可以接管它。原请求是否已提交无法确认时，按原身份查询，不自动重新派发。

## 执行与退出

当前 [Service](../../apps/service/README.md) 负责进程准入和资源收尾。客户端断开不等于取消原任务。停机、强杀和正常结束按[取消及恢复契约](cancel-resume-cleanup.md)分别核验；只有取得原执行组写入资格的持有者可以提交终态。共享服务的升级和候选切换遵守[发布约束](release-control.md)，不能凭安装成功推断运行中进程已替换。

桌面新对话工作树使用配套 Service 为当前 Store 保存的持久根。配套 Service 按已封存的原路径恢复或清理未结束的尝试。[工作树首发归属与清理](../../apps/service/README.md#会话执行工作树)

## Store 与版本

当前 Profile 使用 [Store 预检](../../packages/agent/src/storage/README.md)确认文件身份、格式、完整 SQL 和校验和。普通服务持有共享使用锁，离线维护在排他锁内核对原库及备份。旧库与未完成的恢复事务分别报告错误。

执行权、控制版本和工作区信任按[运行时权限边界](runtime-authority-boundary.md)独立核实。会话兼容与离线维护见[数据与访问](../handbook/server/data-and-access.md)。
