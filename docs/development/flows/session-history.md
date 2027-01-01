# 会话加载与历史阅读

客户端选择会话后开启所属读取代次，通过公开目录、视图、消息变化与完整正文接口读取原事实。Store 保存原消息及稳定顺序；Service 生成公共投影，Client 核作用域、游标和上界后交给 UI。

[消息与历史选择](../agent/input.md#消息与历史) · [读取历史和接管执行权](../agent/recovery.md#从重开会话到接回原轮)

实现与局部验证：[Store 历史](../../../packages/agent/src/storage/README.md)、[Client](../../../packages/client/README.md)、[Desktop](../../../apps/desktop/README.md)、[TUI](../../../packages/ui/src/tui/README.md)。

切换、重连和关闭只取消所属 reader；迟到页面不能覆盖新选择。消息正文追加保持原身份，相同文本不能合并不同输入；SSE 观察不取代完整分页和结果读取。实际验收须覆盖加载、持久记录接管、焦点/阅读位置和恢复全过程。
