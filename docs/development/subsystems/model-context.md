# 模型与上下文

模型输入由已提交原历史、上下文选择、来源和冻结配置构造，不等于客户端屏幕。Service 负责实际模型装配，AI adapter 负责传输，中立 Loop 不持有另一套业务完成状态。

| 专题 | 负责范围 |
| --- | --- |
| [模型循环](../flows/model-tool-cycle.md) | 当前机制与局部验证 |
| [AI](../../../packages/ai/README.md) | 当前机制与局部验证 |
| [上下文选择](../../../packages/agent/src/storage/sqlite/context/README.md) | 当前机制与局部验证 |
| [完整请求检查](../../../packages/agent/src/model-body/README.md) | 当前机制与局部验证 |
