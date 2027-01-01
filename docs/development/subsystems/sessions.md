# 会话与执行协调

会话与原工作由 Agent Runtime/Store 拥有，Service 负责可信装配和公开请求；Client 与 UI 只保存原意图及读取代次。连接、导航和持久执行状态分别处理。

| 专题 | 负责范围 |
| --- | --- |
| [任务提交与终态](../flows/task-execution.md) | 当前机制与局部验证 |
| [会话与历史](../flows/session-history.md) | 当前机制与局部验证 |
| [Agent Runtime](../../../packages/agent/README.md) | 当前机制与局部验证 |
| [Store 事务](../../../packages/agent/src/storage/README.md) | 当前机制与局部验证 |
