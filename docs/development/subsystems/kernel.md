# Agent 决策、执行与完成

当前唯一 Loop 使用中立模型、输入与执行契约；Run/Execution/Job 和必要条件的最终持久判定归 Agent Store，I/O leaves 只在受控派发边界执行。

| 专题 | 负责范围 |
| --- | --- |
| [唯一 Loop](../../../packages/agent/src/loop.ts) | 当前机制与局部验证 |
| [执行入口](../../../packages/agent/src/execution/index.ts) | 当前机制与局部验证 |
| [Store](../../../packages/agent/src/storage/README.md) | 当前机制与局部验证 |
| [required 条件](../../../packages/agent/src/storage/sqlite/requirements/README.md) | 当前机制与局部验证 |
