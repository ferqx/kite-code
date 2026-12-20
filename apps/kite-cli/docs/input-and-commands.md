# 输入、队列与命令

产品入口：[输入](../../../docs/handbook/clients/tui/guides/input-and-queue.md)、[命令](../../../docs/handbook/clients/tui/reference/commands.md)、[按键](../../../docs/handbook/clients/tui/reference/keyboard.md)。源码：[InputLine](../src/tui/components/InputLine.tsx)、[CtrlSafeTextInput](../src/tui/components/CtrlSafeTextInput.tsx)、[slash handler](../src/tui/hooks/use-slash-command.ts)、[FIFO](../src/tui/prompt-submission-queue.ts)。

非空输入 Enter 只有 InputLine 消费，OutputArea 通过当前 prompt ref 禁止同次 Enter 展开工具。suggestion 只拥有补全，完整命令走主输入提交一次。Modal 可见时隐藏主输入和 suggestion，嵌套 Esc 按局部 owner 返回。

输入使用 display width；软换行优先显式换行、ASCII 空白、脚本边界，最后按可容纳字符。CJK/数字间空格不强制换行；光标预留列，Home/End 按视觉行，跨行移动保持目标列。长粘贴为原子占位，提交还原原文。

新 prompt 的本地 reservation 立即回显并显示 Working，不创建 Server Run identity。durable echo 原位补齐 identity；同文的独立消息不合并。失败只撤销未接受的 pending echo。

目标 Session 存在可引导的活动 Run 时，纯文本优先形成 `steer_turn`，由 Service 在同一 Run/Turn identity 下持久接纳；“等待后台结果”同样属于活动 Run。客户端不能用本地 Working 状态猜测归属。只有 Run 已结束、处于不可引导收尾或输入明确属于后继任务时，才进入按 Session 绑定的 FIFO 与 Footer queued 层。receipt 与 durable user.message 乱序都按稳定 submission identity 收敛为唯一用户块。runtime_busy 使用新 command identity 有界退避，revision_conflict 在同 command identity 等待 authoritative 状态后重试；不能清空队列或取消仍运行的 Subagent。

已接纳主 Run 的完成等待没有客户端总期限，以准确 Run 终态、取消或连接错误收敛；命令受理与 rewind 的等待期限仍按各自操作执行。活动 Run 引导不会创建后继 Run；处理后 required child 仍未终态时可再次进入同一受管等待。真正后继输入的 accepted revision 之前，旧 terminal 不能结束后继 Run。排队 chrome 不参与消息区高度预算，queue-only 更新不能重挂载状态行或改变展开。异步本地命令绑定 Session 与 turn count，不能把迟到结果写入新会话。

命令 metadata、解析与生产 callback 三者共同决定可用性。`/compact reset` 已接入 bootstrap 的 handleContextReset，先预检再清除 active checkpoint；失败保留旧 checkpoint。帮助中 Ctrl+E/`?` 与实际处理的差异记录在开发 backlog，不借文档修改产品代码。

验证：[slash parser](../test/tui-slash-command.test.ts)、[suggestions](../test/slash-suggestions.test.ts)、[FIFO](../test/prompt-submission-queue.test.ts)。

## 当前差异：排队失败的会话归属

上文的 Session 隔离是预期。当前 [TUI 提交回调](../src/tui/index.tsx) 捕获 submittedSessionId 并绑定队列项，但 observeTuiPromptSubmission 的 onFailure 只按 id 移除队列，然后发无 Session 的 LOCAL_TEXT；[reducer](../src/tui/reducers/index.ts) 将它追加到当前视图。因此 A 的排队提交在切换到 B 后失败，错误可能出现在 B。成功路径的身份保护不能证明失败路径同样安全。

修复需让失败投影绑定提交时 Session/queue identity，补充 A 排队→切到 B→延迟失败的断言；[FIFO tests](../test/prompt-submission-queue.test.ts) 只验证队列与回调，尚不能证明集成后的视图隔离。本轮文档修正未改变该实现。
