# Agent Note: 任务运行期间的商店插件卸载

Status: implemented

## Problem

商店插件的卸载复用了版本切换的全 Profile 空闲检查。无关会话中的普通任务、其他连接或停止期间新接纳的命令都会要求用户之后重试。

## Decision

卸载按 Store 与插件 ID 隔离新连接，再在写锁外停止该插件持有的连接并读回其原 Job 的停止证明。原安装摘要在登记隔离及撤下注册时分别核对，临时写锁竞争原地等待。其他任务照常受理与执行。停止无法核实时保留原安装及受影响连接的隔离。此决定部分替代 [Marketplace V1 生命周期](../../proposed/architecture/2026-12-02-marketplace-v1-plugin-lifecycle.md) 和 [任务运行期间的插件启停](2026-12-03-plugin-enablement-during-work.md) 中卸载沿用全局空闲检查的选择。更新与回退的空闲检查继续适用。

## Alternatives considered

- 沿用全局空闲检查并自动等待所有工作完成。无关任务可持续接纳，导致卸载长期无结果。
- 先移动安装目录再停止连接。Windows 的所属进程可能仍持有工作目录，缺少停止证明时不会发布移除。
- 取消整个会话或配置的工作。用户请求针对准确插件，其他任务无需受到影响。

## Consequences

目标插件正在使用的连接会关闭，远程操作按原持久证据结算。安装目录与运行数据在准确注册撤下后清理。配对发布测试覆盖任务运行期间卸载和停止期间新命令保持接纳，生命周期测试覆盖在途请求、迟到开启及停止未知。[Service owner](../../../../apps/service/README.md#agent-plugins-受管来源)
