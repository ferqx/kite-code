# 取消、正常关闭与恢复

取消沿原工作身份进入 Runtime，实际 Model/Tool/Job 各自停止并保存结果；配套 Service 的正常关闭等待 owned 资源 drain。客户端断开、窗口隐藏、明确退出和原任务取消分别处理。

[取消与超时](../agent/tools.md#取消与超时) · [原调用能否接续](../agent/recovery.md#逐个调用决定下一步) · [父轮结束后的恢复](../agent/recovery.md#父轮结束后仍有独立子轮)

实现与局部验证：[恢复手册](../../handbook/features/recovery.md)、[Runtime](../../../packages/agent/README.md)、[会话恢复](../../../packages/agent/src/storage/sqlite/run-resume.README.md)、[Service 生命周期](../../../apps/service/README.md)。

只有真实停止和结果证明才能确认清理。持久活动 Run 不等于 live owner，冷核实在准确锁及事务内结算；未派发与已尝试效果分别保存。未知效果继续封闭新工作，不自动重放工具、不根据进程消失或超时推定失败。
