# Agent Note: 删除时解除模型引用

Status: implemented

按[会话独立选模](../architecture/2026-12-27-session-model-selection.md)，保留角色和定时任务引用处理，移除全局默认引用。

## Problem

删除一个提供商时，未来的任务需要停止使用它，已经开始的会话却可能还需要调用原模型。要求用户逐个查找依赖会妨碍删除。

## Decision

替代[连接删除](../architecture/2026-10-16-provider-instance-list-crud.md)和[模型偏好](2026-12-13-provider-model-settings.md)中阻止删除的部分。Service 同次写入解除显式默认及快速模型引用。快速模型被删后跟随默认模型。Desktop 以 Store 和模型 ID 为边界，确认发布后才暂停并解绑对应任务。已开始的运行保留原快照。

## Alternatives considered

- 阻止删除会让已暂停任务和长时间等待的运行也成为障碍。
- 自动给定时任务换模型可能改变成本和数据接收方。
- 提交前解绑会在删除失败后留下错误的暂停状态。

## Consequences

用户需要为暂停的任务明确选定新模型并重新启用。配置文件与本机数据库独立提交，保留原意图直至解绑完成，恢复时按原结果幂等处理。见[定时任务宿主](../../../../apps/desktop/docs/background.md#native-定时任务)。
