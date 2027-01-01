# 权限与审批

[机制地图](../agent-mechanisms.md) · [设计取舍](decisions.md#并发与授权) · [精简判断](simplification.md#权限与审批)

**遇到“为什么又要批准”，先看这次实际要做的事、上一次批准的范围，以及两次之间有哪些条件变化。** 能发现工具、获准执行、操作已经成功，分别需要不同依据。

**查一张审批卡。** 先看操作属于哪种模式，再找原执行、等待期间变化的策略和实际批准范围。计划获批后仍须通过工具权限检查。返回[工具派发](tools.md#一次调用如何落地)。

## 三种模式怎么选

以受信任工作区、工具已启用、没有匹配的既有授权为前提。下表给出普通路径，特殊目标仍按[产品手册](../../handbook/features/tools-and-approvals.md#权限模式)与平台能力判断。

| 操作 | 请求批准 `accept_edits` | 自动审批 `auto` | 完全访问 `full` |
| --- | --- | --- | --- |
| 普通工作区文件读写 | 直接 | 直接，识别到数据损失等风险时另判 | 直接，保留文件身份与版本检查 |
| 普通外部文件 | 通常人工批准 | 按目标、范围与风险审核 | 宿主允许范围内直接 |
| Shell | 已核实的常规查询可直接执行，越界写入、联网等由实际 Job 申请 | 普通或符合隔离条件的操作可直接执行，危险命令按需审核 | 免常规审批，独立人工确认仍有效 |
| 普通公开网页读取 | 人工批准 | 通常直接 | 通常直接，仍核网络与重定向范围 |
| MCP 业务工具 | 通常人工批准 | 按当前工具和参数核实实际影响 | 普通操作可直接执行，仍受独立确认条件约束 |
| 内置浏览器新站点、电脑应用新目标 | 按网站来源或应用身份确认 | 同左 | 同左 |
| 内置子任务协调 | 核协作者及角色后免常规审批 | 同左 | 同左 |

桌面把 `accept_edits` 称为「工作区内修改」。三档都不能扩大未登记的能力、替代工作区信任、跨过只读角色上限或取消工具明确要求的本人确认。例子包括识别出的实际丢弃 Git 修改、强制重置或强推覆盖。Windows 已核实的受限查询和真实启动原装 Git Bash 用户进程分开判断，后者在请求批准与 Auto 下逐次确认。初审未在 Windows 运行。[平台规则](../../active/windows-shell-sandbox.md)

## 一次操作经历哪些判断

```text
已登记的真实能力和本次输入
        ↓
工作区信任、宿主限制、父子权限、Planning 与目标约束
        ↓
按操作选择直接允许、已有许可、自动审核、人工确认或拒绝
        ↓
必要时等待依赖和资源，核对期间发生的变化
        ↓
Store 核原决定、作用范围、撤销与取消状态 → 提交派发
```

这是职责图，各工具分支的判断顺序不同。[Service](../../../apps/service/src/permission-configuration.ts)描述实际操作并组合策略，[权限模块](../../../packages/agent/src/permissions/index.ts)生成决定和可供选择的范围，[交互处理](../../../packages/agent/src/execution/interactions.ts)处理审核、复用与答复，[执行核心](../../../packages/agent/src/execution/dispatch/core.ts)在产生效果前提交派发。

以 Shell 为例，Tool 获准登记命令，实际 Job 还要核对准备启动的程序、目录和访问范围。两条权限记录不代表弹了两张卡，也不代表调用了两次审核模型。[执行确认](../../../packages/agent/test/isolated/execution/execution-confirmation.test.ts)只能覆盖原操作和由可信定义明确声明的内部步骤。

## 自动审核何时发生

普通操作先走程序规则。宿主识别出需要评估的风险，且没有独立人批要求时，才进入相应审核路径。危险 Shell 主要在实际命令 Job 上审核，文件、网页、图像和 MCP 等业务风险多在工具层判断。默认按需审核使用本轮模型，可能增加延迟和模型用量。长历史的证据筛选或一次补充查证可能产生额外请求，不能用最终审核结论的条数推算模型调用次数。审核使用原请求、用户指令与答复、实际目标和可核实的证据。工具说明、模型转述或委派内容都不能自行补足用户许可。

| 审核结果 | 这一项接下来怎样处理 |
| --- | --- |
| 批准 | 仅覆盖本次准确操作。派发前仍复核目标与当前限制，不签发通用会话许可 |
| 明确拒绝 | 保存拒绝原因，本次不派发。独立操作各自判断，不取消整轮 |
| 无有效答案、超时或技术失败 | 保留未执行和技术原因，不伪造用户拒绝，不自动追加人工卡 |
| 审核期间权限变化 | 原审核可能失效。若新策略要求人批，正在进行的审核不直接转成人工卡。其他未派发请求按所属分支重新准入 |

相同操作再被提出时，当前[拒绝记录处理](../../../packages/agent/src/storage/sqlite/shell-review.ts)会在适用范围核对同一根工作、实际效果和用户依据。匹配已核实的明确拒绝时可返回 `action_review_repeated`，无需重新调用审核模型。技术失败不等于明确拒绝。MCP 与浏览器还有[准确效果复核](../../../packages/agent/src/storage/sqlite/interaction-operations.ts)。更换执行者或权限模式本身不能抹掉原拒绝。缩小实际读取范围等实质变化要按新目标判断。

[风险审核测试](../../../apps/service/test/isolated/tool-action-risk.test.ts)覆盖两次请求、一次审核、两次均未派发。[拒绝反馈测试](../../../apps/service/test/isolated/action-refusal-feedback.test.ts)区分相同和更窄的范围。[Shell 超时测试](../../../apps/service/test/isolated/shell-review.test.ts)核对没有新增人工卡或启动命令。

## 人工批准的范围和生效时间

| 用户行为 | 实际效力 |
| --- | --- |
| 回答问题、认可计划 | 提供信息或确认业务方案，未授予执行工具的权限 |
| 允许一次 | 只覆盖原卡对应的执行。相同参数的新调用不会自动继承 |
| 允许后续执行 | 只在工具提供了可核实范围时出现。同一会话内每次按目标、能力和当前策略重新匹配。新会话和分叉要重新判断 |
| 允许连接 | 允许对应 MCP 连接。项目声明信任、连接、具体查询或写入分别判断 |
| 允许访问此网站、允许操作此应用 | 按当前会话的网站来源或应用身份匹配，不能推及另一个站点、应用或整台电脑 |
| 拒绝、撤销、停止 | 拒绝回答原申请，撤销影响后续许可使用，停止控制相应工作的生命周期。均不回滚已发生的效果 |

[选项生成](../../../packages/agent/src/permission-grants.ts)决定卡片上可选择的范围。客户端只回传原选项 ID。旧任务和工作区许可仍有匹配路径，不能据此推断新卡开放了这些范围。TUI 和 CLI 提供授权查看、清除入口，桌面操作以对应版本的手册为准。

用户点下批准之后还有两个重要时点。

1. **接纳答案。** 用户提交时先记录答案。执行方核对原卡、选项、目标、策略和必要条件后才接纳，符合条件时才签发可复用许可。
2. **提交派发。** 即使之前找到了许可，尚未派发时仍要核对它是否已经撤销。等待期间更换文件、收紧权限或停止操作都可能使旧决定失效。重开时核对原卡和原结果，不能把已批准当作已执行。

[撤销测试](../../../packages/agent/test/isolated/execution/permission-grants.test.ts)分别覆盖答复后接纳前、已取得依据但派发前的清除操作。[恢复测试](../../../packages/agent/test/isolated/recovery/live-approval-crash.test.ts)覆盖审批期间中断后的原申请接续。

## 主子 Agent 怎样共享许可

主 Agent 和符合条件的直接子 Agent 可以在同一会话内使用准确匹配的范围许可，包括之后新建的直接协作者。实际消费仍受[父子策略交集](../../../packages/agent/src/runtime/child-agents.ts)和[角色限制](../../../apps/service/src/child-permissions.ts)约束。子任务不能通过切换为 Full 取得父任务缺少的能力。

例如父任务已批准一次 MCP 连接。子任务可能复用连接资格，但仍要核实角色、本次服务登记、查询及参数。若另有可共享查询许可，符合范围的并发申请可沿用原答复。换收件人、改变参数或超出原范围不能直接沿用。不同服务独立判断，取消一个等待者不等于关闭其他任务的连接。[共享许可测试](../../../packages/agent/test/isolated/child/mcp-family.test.ts) · [跨执行者审核测试](../../../apps/service/test/isolated/subagent-mcp-review.test.ts)

## 答复与派发的核验范围

| 范围 | 已经共享的工作 | 仍须独立核验 |
| --- | --- | --- |
| 已合并匹配 | [权限继承](../../../packages/agent/src/permissions/inheritance.ts)、[业务约束](../../../packages/agent/src/permissions/constraints.ts)与[父子权限](../../../packages/agent/src/runtime/child-agents.ts)都调用[授权匹配](../../../packages/agent/src/permission-grants.ts)。先取首个范围摘要匹配的选项，再按能力种类、ID 和版本读取绑定 | 各策略独立组合。未命中返回 `null`，不从后续同范围选项借用能力。[回归](../../../packages/agent/test/isolated/permissions/grant-policy.test.ts)区分 `requireApproval: false` 和字段缺失 |
| 已复用签发记录 | [共享授权查找](../../../packages/agent/src/storage/sqlite/task-read-group.ts)把同一事务读到的签发卡、原执行和已解析的请求与答复交给[授权核验](../../../packages/agent/src/storage/sqlite/permission-grants.ts)。已解析的授权选项也可直接用于本次核验 | 保留来源筛选、原选项和修订核对。另一次派发事务仍重新读取 |
| 已合并卡片解析 | [接纳和派发](../../../packages/agent/src/storage/sqlite/interaction-operations.ts)各自在本次校验中复用审批请求和答复 | [交互入口](../../../packages/agent/src/execution/interactions.ts)跨等待或授权查找仍须读取最新状态 |
| 保留跨会话唤醒 | [权限等待](../../../packages/agent/src/execution/interactions.ts)按事件页复核。另一根会话的 `command.accepted` 也可能改变共享宿主策略。普通消息不会触发这条复核。全局控制变化和游标过期仍须重读 | [子任务待批反例](../../../packages/agent/test/isolated/execution/live-permission-mode.test.ts)中，另一根会话的命令撤销共享权限，原卡取消且工具没有派发。只看目标和持有者的会话 ID 会漏掉撤销；最终派发检查无法及时解除等待 |

优先减少相同输入和同一事务内的重复处理。一次审核、一次人工答复和一次最终派发复核各自负责不同事实，建议用已答未接纳时撤销、等待中切换权限和跨子任务共享三组反例，核实简化后仍然只执行获准的原操作。
