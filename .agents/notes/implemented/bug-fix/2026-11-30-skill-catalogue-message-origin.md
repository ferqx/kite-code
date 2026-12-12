# Agent Note: 技能目录的模型消息来源

Status: implemented

## Problem

Windows Desktop 的「问候交流」首轮只有用户输入「你好」。当次保存的模型请求把内置 Office 目录包装成另一条 `user` 消息，适配器编码省略本地 `sourceIds`。实际回复随后把目录归为用户发言。装配还可能接纳项目、用户和插件的描述，目录来源决定哪些文本可以进入系统上下文。

## Decision

Service 按实际注册的知识源确定技能目录的消息角色。随 Kite 发布的内置技能摘要进入系统上下文。项目、用户和插件提供的摘要带有 Kite 来源说明，以用户级数据进入请求。Agent 通过技能工具按需加载正文和已声明的资源。

## Alternatives considered

- 给合并目录加来源标签。内置摘要仍占用 `user` 消息位置，模型需要根据正文判断宿主内容的来历。
- 把合并目录放进系统上下文。项目、用户和插件控制的描述也会获得系统级角色。

## Consequences

角色依据实际注册源及宿主签发的上下文类型。两段目录都进入原请求的来源核对及技能用量估算，外部描述中的标签字符作为 JSON 数据编码。技能选择和回执保留范围沿[单次 Skill 选择](../architecture/2026-10-02-per-run-skill-selection.md)与[任务承接与历史压缩](../architecture/2026-11-24-bounded-agent-context.md)。

[产品手册](../../../../docs/handbook/features/extensions.md)描述目录来源与加载时机。[Service owner](../../../../apps/service/README.md#同源-skill-知识目录)记录受控 Responses 回归及实现边界。
