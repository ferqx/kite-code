# 运行时执行权与信任边界

状态：active

读取时机：调整执行组接管、连接身份、请求授权、凭据或物理副作用边界时。

验证：[执行权释放](../../packages/agent/test/isolated/storage/session-owner-release.test.ts) · [锁与恢复](../../packages/agent/test/isolated/storage/recovery-lock-release.test.ts) · [权限复用](../../packages/agent/test/isolated/permissions/grant-policy.test.ts)

## 谁能提交结果

| 问题 | 核验位置和限制 |
| --- | --- |
| 谁在请求 | [Service 与 Client](agent-api-contract.md)核对准入、主体、Store 和目标范围。连接、会话列表、展示事件均不授予执行权 |
| 谁能写入 | [Store](../../packages/agent/src/storage/README.md)按根会话执行组、锁、原 owner 和代次核对。不同工作不能借同一个连接互相接管 |
| 谁批准了操作 | [授权](authorization.md)绑定实际请求、审批答复和当前权限。提交前复核读集、来源和取消状态。批准不能扩大工作区、角色或平台能力 |
| 结果能否复用 | 原命令身份、请求摘要、执行回执和持久修订共同约束幂等。已知成功不得重做，未知效果须核实；终态展示不能代替清理证据 |

## 失去执行权

失权后不能用旧身份写入结果或替新持有者宣告停止。本地进程仍负责收尾自己启动的资源，清理不明时保留未知事实。只读观察不触发重放。重新取得写入资格必须经过[执行组核实与接续](../../packages/agent/src/storage/sqlite/run-resume.README.md)，不能仅凭客户端连接恢复判断任务已结束。

## 真实边界

- 进程内的类型、冻结、摘要与版本比较用于发现错配和陈旧请求，无法隔离同一可信进程中的恶意代码。SQLite 校验和与 Artifact 摘要不能替代文件权限、原作用域或可信发布。
- [文件访问](file-reading-shared-boundary.md)保留真实目标与目录身份、链接检查和写入基线。[执行边界](execution-boundary.md)负责平台隔离、受控通信、进程身份、取消和整组清理。PID、进程退出和单条成功消息都不足以证明资源已收回。
- [MCP](mcp-runtime-governance.md)的连接、授权、传输和远端效果各有证据。目标、凭据用途、固定启动参数、环境、传输安全与消息上限须在各自执行边界核验。初始化或 HTTP 成功不能证明一个工具已获准或远端副作用已停止。
- [模型传输](model-provider-boundary.md)核实生效路由与凭据。凭据只在授权用途使用，不写入公开事件、回执、诊断或日志。私有材料与可读投影的区别见[制品存储](private-artifact-storage.md)。
