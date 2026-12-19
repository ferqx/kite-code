# Agent Note: Shell 等待时长和后台运行意图

Status: implemented

## Problem

Windows 已安装客户端的一轮只读排查中，17 条短命令的首次回执都在实际进程启动前返回。桌面把这些数字会话续读也列在「后台 Shell」，等待审核和资源就会使普通命令进入服务列表。

## Decision

`exec_command` 公开已有 `background` 布尔值，默认普通命令。工具描述与参数说明约定，只有需要留在后台的耗时任务或持续服务才设为 true。`wait_ms` 对两种用途都只决定本次等待，原数字句柄继续负责读取和停止。

2026-12-10 已安装 Windows 客户端曾读到本地服务的 URL，之后对同一个仍运行的 Job 连续等待空页。数字 `poll_command` 改用原 Store 可读输出、终态或期限完成观察。输出事件只负责唤醒，读端仍沿模型已见回执的原游标续读。启动等待和停止证明继续取原 Job 终态。 [续读实现](../../../../packages/agent/src/tools/shell.README.md)

桌面摘要匹配真实父 Tool 的显式后台请求或历史 `shell.launch`，实际 Job 运行后才显示，停止中保留到结算。普通命令的续读仍沿原工具行接收。此决定部分替代 [数字 Shell 会话](2026-11-24-desktop-shell-continuation.md) 的环境卡入栏条件，保留原回执身份、输出合并和只读目录证据。直接父来源约束沿 [原环境卡设计](2026-10-20-background-shell-origin-filter.md)。

## Alternatives considered

- 省略 `wait_ms` 就启动后台服务。普通命令已依赖省略时的默认值，容易因模型漏填而改变用途。
- 延长首轮等待后再按未结算入栏。等待审批或较慢的构建仍会进入服务列表。
- 续读复用启动的终态等待。常驻服务仍在运行时，已保存的就绪输出会滞留到等待期限。复用持久变更唤醒既能及时交付，也能从原记录核对实际输出。

## Consequences

参数记录模型声明的启动意图，Job 的真实启动和结算由原执行监督确定。普通命令可以在对话轮次结束后继续运行。服务是否已就绪继续从输出或后续检查核实。普通数字会话、准确停止、旧历史和恢复继续使用原 Tool 与 Job。详见 [工具手册](../../../../docs/handbook/features/tools-and-approvals.md) 和 [Desktop owner](../../../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)。

[Windows 原生 Job 回归](../../../../apps/service/test/isolated/windows-original-bash-consent.test.ts)核显式后台 HTTP 服务交回数字会话、回环请求可用、取消后原进程树停止并关闭监听。桌面过程用隔离 Chrome 的受控目录核验，正式安装制品另有交付边界。
