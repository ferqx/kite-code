# Kite Agent 机制地图

Kite 把用户请求记录为命令，在会话中启动或继续一轮工作。模型提出下一步，宿主核对权限并执行工具，再把结果交回模型。成功完成一轮工作还要满足相应的完成条件。中途断开时，Kite 先核实原工作进展，再决定能否接续。

| 你现在想做什么 | 从哪里开始 |
| --- | --- |
| 看懂整个 Agent | 先走完下面这个例子。想看进程分布，再读[运行拓扑](architecture/topology.md) |
| 判断某条规则为什么存在、以前放弃过什么 | 到[设计取舍](agent/decisions.md)找当初的问题、反例和重新考虑的条件 |
| 解决问题，判断旧逻辑能否删除 | 先找[负责这件事的模块](#核心设计原则)，再用[精简判断](agent/simplification.md)核对哪些工作可以合并 |

## 一条消息走过的路径

以“更新两份文档，检查链接，然后把结果给我”为例。**Session** 保存这段对话，**Command** 标识一次请求，**Run** 标识一轮工作，**Execution** 跟踪一次调用尝试，包括它是否已经派发。一次 Run 可以有多次模型调用和工具调用。

```mermaid
flowchart TD
    A[用户提交请求] --> B[服务核对命令身份和会话目标]
    B --> C[启动新轮或继续原轮]
    C --> D[组装本次上下文]
    D --> E[请求模型]
    E -->|输出到达上限且符合续写条件| D
    E -->|提出工具调用| F[按依赖调度并核对权限]
    F -->|需要人工决定| G[等待原申请答复]
    G -->|重新核对条件| F
    F -->|获准| M[执行工具]
    M --> H[记录调用结果]
    F -->|自动拒绝| H
    G -->|人工拒绝普通工具| N[停止绑定轮次并保留真实回执]
    H --> D
    E -->|准备结束| I{满足完成条件吗}
    I -->|需要继续处理| D
    I -->|有明确依赖| J[等待结果或新输入]
    J -->|等待超时或依赖状态变化| I
    J -->|已接纳新输入| D
    I -->|满足| K[结算原轮并交付]
    I -->|缺少必要证据且无法推进| L[保留结果并说明失败]
```

1. **收到请求。** 客户端保存原命令身份，Service 提交给 Runtime。请求已受理时，两份文档可能都还没有改。
2. **决定怎么做。** Runtime 选取历史、指令和工具，Loop 请求模型。模型提出读文件、编辑、检查链接等调用。工具可见只说明模型可以提出请求。
3. **执行和反馈。** 两个独立目标可以分别推进。若第一份已写入、第二份遇到版本冲突，模型可以重读第二份后再决定。若写入已经派发但结果未知，先核实原操作，不能盲目重写。
4. **判断是否完成。** 模型给出回复后，Runtime 仍核对待处理输入、必要依赖和计划回执。文件写入、检查点保存、作为附件交付各有自己的结果。

**Store 贯穿全程。** 它保存命令、执行、答复和结果。重新打开客户端时，显示历史、恢复观察和接管执行权是三件事。[身份与状态详解](architecture/identities-state.md) · [查看执行与审批的交互示例](prototypes/execution-observability/README.md)

## 核心设计原则

[MCP 连接与目录](../active/mcp-control-plane.md)由 Service 持有。执行系统记录每次实际业务请求，按[原授权范围](agent/permissions.md)判断是否需要人工确认。连接驻留不延长会话的命令轮询。

**从产生事实的位置查起。** 客户端表达意图和展示结果，Service 装配可用能力，Runtime 组织执行，Store 核实并提交持久事实。能从已有记录得出的结论，优先由负责模块计算。

| 遇到的问题 | 谁决定，依据是什么 | 深入阅读 |
| --- | --- | --- |
| 又发了一句话，进哪一轮？ | 输入准入按原会话、目标轮和历史选择投递。引导、后继和内部答复分开处理 | [输入与会话](agent/input.md) |
| 模型答完，为什么还没结束？ | Loop 处理模型和工具的往返，Runtime 检查真实回执与必要条件 | [执行循环](agent/loop.md) |
| 模型实际看到了哪些内容？ | 组装器按本次选择、来源和预算生成请求。压缩和恢复必须识别同一边界 | [上下文](agent/context.md) |
| 两个调用能否并行，谁在等谁？ | 调度器依据目标冲突、依赖和可用资源安排调用 | [工具与调度](agent/tools.md) |
| 已经点过允许，为什么还要检查？ | 派发时核对原批准范围与当前权限。等待期间文件、策略或工具可能变化 | [权限与审批](agent/permissions.md) |
| 子任务结束了，父轮为什么没收到？ | 邮箱记录投递与消费，调度决定是否激活，完成条件决定是否等待 | [多 Agent 协作](agent/collaboration.md) |
| 崩溃后能否重做？ | 按原执行记录区分尚未派发、已确认和效果未知。核实执行组后才判断接续资格 | [持久化与恢复](agent/recovery.md) |

想直接读源码，沿 [Service 提交入口](../../apps/service/src/http/server/register-sessions.ts) → [命令准入](../../packages/agent/src/runtime/commands.ts) → [Run 装配与完成](../../packages/agent/src/runtime/execute-run.ts) → [Loop](../../packages/agent/src/loop.ts) → [派发](../../packages/agent/src/execution/dispatch/core.ts) 查一次调用。需要确认结果是否已经生效时，回到 [Store](../../packages/agent/src/storage/README.md)。

## 沿一个异常查到底

- **工具一直在转。** 从[一次调用如何落地](agent/tools.md#一次调用如何落地)看最后一步。还没派发就查[等待条件](agent/tools.md#并发与调度)或[批准范围](agent/permissions.md#人工批准的范围和生效时间)。已经派发就查原执行和结果。
- **有人建议恢复连续失败五次就停止。** 先看[现在如何处理失败](agent/loop.md#工具调用)，再读[为什么撤掉硬停](agent/decisions.md#失败与等待)，最后确认[哪些旧字段仍有消费者](agent/simplification.md#旧逻辑还能删吗)。
- **同一条记录读了两次。** 找到两次读取之间发生的事，再对照[可复用的场景](agent/simplification.md#实测能省多少)和[不能合并的反例](agent/simplification.md#必须保留的边界)。

本图说明默认 Service 与通用 Agent 的关系。产品预期查[产品手册](../handbook/README.md)，精确实现查 [Agent](../../packages/agent/README.md) 和 [Service](../../apps/service/README.md)，跨包约束查[契约目录](subsystems/contracts.md)。[文档分工](documentation.md#kite-agent-文档分工)说明改动后应更新哪里，具体触发条件见[仓库规则](../../AGENTS.md#工程约束)。
