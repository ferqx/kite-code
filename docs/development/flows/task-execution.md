# 任务提交、执行与终态

CLI/TUI、Desktop 通过公开 Client 保存并提交原完整 Command，Service 解码并交给唯一 Agent Runtime。短命令受理与异步运行分开，模型或工具等待不占控制入口。

[命令如何进入原轮](../agent/input.md#一条输入怎样到达模型) · [何时允许结束](../agent/loop.md#完成条件) · [子任务报告如何返回](../agent/collaboration.md#通信与等待)

实现与局部验证：[Client](../../../packages/client/README.md)、[Service](../../../apps/service/README.md)、[Runtime](../../../packages/agent/src/runtime.ts)、[唯一 Loop](../../../packages/agent/src/loop.ts)、[Store](../../../packages/agent/src/storage/README.md)。

[执行与审批交互原型](../prototypes/execution-observability/README.md)提供工具、后台子 Agent、审批与代表性测试日志的离线查看；流程推演与真实记录分别标明。

accepted 不等于 applied，applied 不等于模型、工具或整个任务成功。Run 完成依赖原 Execution/Job、required 条件与真实结果；子报告与 UI 状态不能自行补全终态。传输结果未知时只查原 ID，不重发或换身份。
