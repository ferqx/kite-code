# Agent Note: 普通文件以最终回复中的显式标记交付

Status: implemented
Archived: 2026-12-29

## Problem

只读项目介绍可以同时引用多份说明文档。把每条引用都保存成附件会重复展示正文已有的入口，也会把无关文件写入会话输出和资料空间。已有文件仍可能是用户要求交付的成果。

## Decision

此历史决定已由[类型和本轮时间规则](../../implemented/architecture/2026-12-29-linked-file-times.md)完整替代。当前链接标题没有交付含义。

主会话最终回复中的本地 Markdown 链接和图片以目标标题 `kite:deliver` 声明交付。解析器在调用宿主读取文件前筛选，普通引用沿用正文打开路径。此决定仅替代[最终消息文件关联](../../implemented/architecture/2026-12-28-session-document-requests.md)中的候选选择规则，保留授权复核、身份去重、快照事务、历史查询和输入附件的原有边界。

## Alternatives considered

- 要求本轮发生写入会排除已有成品，也无法从通用程序的写入判断交付意图。
- 按文件类型排除源码和说明文档会漏收需要交付的同类文件，也无法排除只作参考的报告或图片。
- 只隐藏桌面文件卡仍会读取文件并留下归档和资料记录。

## Consequences

未标记的文件即使已保存或被正文称为成果，也不会自动归档。标记不授予读取权限，不改变原文件和历史快照。模型提示词不随本次收集逻辑调整。另有独立交付流程的生图工具保持原行为。

[产品约定](../../../../docs/handbook/features/sessions.md#回复中的文件交付) · [解析与快照](../../../../packages/agent/src/business/output-collection.README.md#shell-文件交付) · [混合引用回归](../../../../apps/service/test/isolated/final-file-links.test.ts)
