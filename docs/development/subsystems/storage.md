# 持久化与恢复

Agent Store 保存原 Command、Run、Execution、消息与业务记录，具名事务裁决准入和结算；完整正文由准确 scope 的不可变 Artifact 保存。只读观察不能自动修复、补结果或恢复派发权。

Desktop 的配套 Service 在 Electron 内置 Node 中运行 Agent Store，Core 仍由独立 Worker 管理 SQLite 连接、短事务和原请求回执。Desktop Main 自己的私有界面数据使用另一数据库。引擎封存、请求确认和维护的范围分别以下列 owner 为准。

| 专题 | 负责范围 |
| --- | --- |
| [Store](../../../packages/agent/src/storage/README.md) | 当前机制与局部验证 |
| [SQLite 引擎](../../../packages/agent/src/sqlite-engine.README.md) | Core 引擎资产、只读准入及运行时验证 |
| [Artifact](../../../packages/agent/src/artifacts/README.md) | 当前机制与局部验证 |
| [会话核实与恢复](../../../packages/agent/src/storage/sqlite/run-resume.README.md) | 当前机制与局部验证 |
| [离线维护](../../../packages/agent/src/maintenance/README.md) | 当前机制与局部验证 |
| [取消链路](../flows/cancellation-recovery.md) | 当前机制与局部验证 |
