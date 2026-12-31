# Agent Note: 默认启用 MCP 与委派的证据审核

Status: implemented

## Problem

[子 Agent MCP 权限提案](../../proposed/architecture/2026-12-30-subagent-mcp-permissions.md)已在受限范围实施。保留独立委派判断和执行者本地证据。限定跨执行者复用已核实的同一查询。

[原非 Shell 提案](../../proposed/architecture/2026-12-27-tool-risk-review.md)和[上下文提案](../../proposed/architecture/2026-12-28-approval-context.md)留下两条处理路径。相同分工只因措辞不同就可能直接执行或触发高风险审核。远端工具的命名与自述也不足以证明查询身份。原方案还把新旧摘要一路传到具体操作，导致同一运行里的审核规则需要逐次分辨。

## Decision

[内部协作免审决定](2027-01-01-agent-coordination-permissions.md)已取代下文关于内置子 Agent 投递和委派需要独立审核的部分。实际 MCP 操作、外部委派和原始审核证明的要求仍适用。

[工具权限提案](../../proposed/architecture/2026-12-30-tool-permissions.md)已在默认 Service 局部实施。保留自由文本证据审核，为宿主结构化事件和有界查询分别减少重复审核。

用户在 `7ef4d71af` 后明确要求启用新策略，随后要求一并移除旧兼容。[审核入口](../../../../packages/agent/src/execution/shell-review.ts)直接按操作领域选择本会话的证据审核。保留四级标准、已确认指令和证据表达。新建、权限刷新、恢复与子任务使用同一个[合同摘要](../../../../packages/agent/src/execution/action-assessment.ts)。只在[读取配置](../../../../apps/service/src/permission-configuration.ts)时检查合同一致性，不在运行或委派中传递旧策略标记。上述两篇提案中其他领域及历史评测结论保留各自范围。

## Alternatives considered

- 保留两种可执行的审核策略会让同一操作继续依赖措辞和旧模型材料。按本次决定移除旧分支。
- 直接换掉已保存的摘要会改变运行的授权和派发依据。最初仅在 MCP 或委派前检查旧绑定，以便恢复其他工具。按最终决定移除这条兼容分支，统一沿用配置不匹配的处理。

## Consequences

旧运行的合同不匹配时不能继续恢复，即使当时只在等待 Shell。已保存的会话记录仍可读。本次切换时普通投递与委派也会产生一次独立审核。未知来源的远端结果可以解释状态，无法自行证明唯一对象。[真实评测](../../../../tests/e2e/live/model/README.md#c-组收敛验收)仍未达到两项误差目标。启用依据是后续明确决定。验证涵盖[合同校验](../../../../apps/service/test/isolated/tool-action-risk.test.ts)、[实际 MCP 调用](../../../../apps/service/test/isolated/mcp-configuration.test.ts)和[桌面委派](../../../../apps/desktop/test/isolated/native-child-stream-electron.test.ts)。[收敛记录](../../../../docs/plans/2026-12-28-approval-context.md#默认策略切换)保留本次切换与原验收的区别。
