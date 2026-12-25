# Agent Note: 工作区执行运行时与原 Job 的职责

Status: implemented

## Problem

Shell、受管预览和工作树会分别创建进程。单次工具回执可能早于进程结束，原命令还可能需要一次独立批准的恢复。若各入口独立维护取消、服务地址和批准，进程身份、工作区及端口复用容易脱节。

## Decision

模型需要最终结果时，Execution Runtime 在一次续读内分段等待原 Job。把每段超时或存储分页交回模型，会让请求数随任务时长或日志条数增长。只有显式限时、需要处理的输入、终态、受管服务就绪或预算外的剩余输出才需要交还控制权。原取消路径和 Run 期限始终有效。未发起等待时，完成信息沿用所属会话下一次有效模型请求，不另建调度器。

Shell 不再向模型公开网络选择项。运行时根据受管 URL 和已解析的程序操作推导需求，沿用授权、进程监督和单次恢复。目标地址与实际联网效果分开核对，受管 GET 仍在连接时检查目标。旧参数仅为兼容保留。见[网络与服务](../../../../packages/agent/src/execution-runtime/README.md#网络与服务)。

在宿主内使用一个按工作区绑定创建的 [Execution Runtime](../../../../packages/agent/src/execution-runtime/README.md)，保留原 Job 身份与 [运行时授权规则](./2026-12-25-shell-runtime-recovery.md)。执行计划持有实际后端和本次上下文。只允许活动宿主在原进程确定停止后交接一次。原生进程监督、网络代理和受管服务按职责复用。独立浏览器及 MCP 继续核实各自专用的退出证据。

[Codex 进程管理器](https://github.com/openai/codex/blob/main/codex-rs/core/src/unified_exec/process_manager.rs)分开管理执行 ID 和运行中的进程，[执行协调器](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/orchestrator.rs)处理沙箱尝试及审批。[Claude Code 沙箱机制](https://code.claude.com/docs/en/sandboxing)区分工具许可、操作系统约束和请求扩大范围。Kite 已有持久化 Job 和授权快照，因此只将活动进程与执行计划放入运行时。

## Alternatives considered

- 让模型提前为所有命令选择网络等级。模型无法看见脚本运行时的全部需求，主动申请宽泛权限和反复重试都会增加风险。默认放开网络也会让不相关的工作区脚本获得出站能力。

- 为每个模块增加独立服务。生命周期和取消将依赖额外的跨进程协议，当前宿主与原生监督已经能提供对应边界。
- 用输出里的 URL 注册服务。程序可以打印任意地址，端口还可能已被复用。受管监听直接核对套接字，普通进程只提供按原进程归属查询的监听事实。
- 在每条命令前测试所有平台能力。会增加普通命令开销，且无法推断脚本内部的全部需求。固定能力在宿主装配时核对，可变监听按需读取。

## Consequences

不同会话允许使用相同的局部标识。工作树与端口的释放按原绑定完成。关闭失败时保留原句柄，禁止通过复制历史记录重新启动。进程存在和应用就绪需要分别验证。Windows 的监听观察仅返回已核验的原 Job 成员，macOS 仅观察已确认身份的原进程组。
