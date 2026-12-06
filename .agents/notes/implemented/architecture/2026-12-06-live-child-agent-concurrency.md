# Agent Note: Child Agent concurrency for active Runs

Status: implemented

## Problem

默认 Service 的内置创建和续作绕过了旧的每父 Run 名额。用户需要通过全局配置调整新轮次的并发上限，正在运行的轮次继续使用原上限，超额创建明确拒绝。配置修改需要保留模型的稳定系统提示词、工具定义及原恢复身份。

## Decision

默认 Service 在新轮次启动时从用户配置文件顶层读取并封存 `maxSubagents`。名额由同一 Runtime 统一计数，实际准入用原父轮上限先预留再建立持久子派发，恢复已受理的原派发时重新计入。主模型有创建工具时，Runtime 在新请求末尾附本轮上限和当前可用名额，封存后的请求沿用原正文。原 Tool/Job 授权与准确回执查询继续约束真实派发。

## Alternatives considered

- 每个父 Run 单独计数。多个根会话会各自取得全部名额。共用占用数仍允许每轮保留自己的启动配置。
- 每次派发以当前文件为准。这样会改变活动轮次后续操作的准入结果，用户要求活动轮次沿用原上限。
- 把上限写入系统提示或创建工具说明。每次调额都会改变稳定定义，且说明本身无法防止并行调用超额。
- 为超额的新派发创建排队记录。用户要求创建立即拒绝，排队会留下已经受理的子身份并延后结果。

## Consequences

同一 Service 内，新旧轮次可以使用不同上限，但都从实际在途任务计算可用名额。独立运行的 Service 分别计数。下调可暂时低于已受理数量，随后从真实结算释放名额。此决定取代[旧架构配置决定](../bug-fix/2026-09-27-configurable-immediate-subagent-admission.md)中每轮累计预算和随配置改写系统提示的做法，保留每轮冻结、满额立即拒绝和既有恢复边界。[手册](../../../../docs/handbook/features/models-and-configuration.md) · [Task owner](../../../../packages/agent/src/extensions/task/README.md)
