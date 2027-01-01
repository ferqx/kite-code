# 模型、工具与后续工作

Service 明确注入模型与工具，Agent 从已核验的原历史、上下文选择、来源与冻结配置构造请求。AI adapter 负责中立消息/流与 SDK 传输，唯一 Loop 消费完整保存的模型结果。

[组装本次请求](../agent/context.md#一次请求如何组装) · [循环如何推进](../agent/loop.md) · [同批工具的调度](../agent/tools.md#并发与调度)

实现与局部验证：[模型上下文](../../../packages/agent/src/model-context.ts)、[AI](../../../packages/ai/README.md)、[模型正文](../../../packages/agent/src/model-body/README.md)、[工具表面](../../../packages/agent/src/model-tools.README.md)。

工具参数只有在完整模型响应保存后才能派发；工具声明、权限检查、最终派发与结果结算各自核准确身份。部分流、取消和未知效果不提交成可重放成功；完整输出及私有 continuation 沿原 Artifact 边界保存，预览不是全文。
