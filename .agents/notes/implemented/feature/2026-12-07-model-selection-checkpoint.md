# Agent Note: 模型选择的生效时点

Status: implemented

## Problem

主轮、默认子 Agent 和模型搜索曾从不同配置位置取模型预设。子任务可以在父轮手动改变推理档位后因搜索绑定不匹配而无法创建。引导和恢复同样缺少传递用户新选择的边界。

## Decision

在新轮启动、原轮应用明确引导或明确恢复后的首个新模型请求时采用用户选择。运行中的工具批次和已封存请求保持原配置。默认子角色从生效的父轮快照继承模型预设。Store 保存切换前的绑定和发布位置，以便从准确父工具恢复已受理的旧派发。

## Alternatives considered

选择器每次变化时立即热切会让并发批次接收到不同模型。仅在下一 Run 重新读取设置会使原轮引导无法使用新选择。把引导转换成新 Run 会改变原消息与工具批次的归属。

## Consequences

用户可以在原会话内控制何时采用新模型。旧派发和恢复仍证明自己的配置和权限。对照用例核对本机 Service 的实际请求参数，并覆盖冷恢复前的封存请求和恢复后新请求。

[执行手册](../../../../docs/handbook/features/models-and-configuration.md) · [实际引导回归](../../../../apps/service/test/isolated/run-model-selection.test.ts) · [冷恢复回归](../../../../apps/service/test/isolated/run-resume.test.ts)
