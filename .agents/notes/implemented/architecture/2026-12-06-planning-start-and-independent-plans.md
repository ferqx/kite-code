# Agent Note: 计划开工凭证与独立新建

Status: implemented

## Problem

同一个会话为不同任务编写方案时，新计划 ID 的创建也被误当作修订当前方案。实测中第二套方案先触发版本冲突，随后模型自行读取计划或猜测引用。另有获批方案直到实施结束才第一次登记步骤，摘要在实施中无法显示准确进度。

## Decision

独立计划省略旧版本引用。Planning 排查同 ID 的历史记录，再用已读取的会话指针修订保存新版本。修订既有 ID 继续核对准确当前版本。新的交互式及默认实施审核义务在副作用派发前，核验当前获批版本已写入开工进度。同一 Run 的开工标记保留在其进度记录中，桌面通过执行修订重新读取它。

## Alternatives considered

- 为每套方案预先给模型当前引用。模型仍需区分何时引用旧方案，独立创建又会依赖不相关的旧草案。
- 放宽所有版本校验。可能把旧草案覆盖或把已审内容替换为未审内容。
- 只要求模型在提示词中更新步骤。执行工具一旦过早调用，摘要仍可能落后于工作。

## Consequences

同一会话可连续创建多个独立计划，原计划版本与回执仍可读。重新获批的版本重新登记开始进度。历史义务保留原契约。对[压缩后恢复](2026-12-06-verified-planning-progress-after-compaction.md)的核验保持独立。[Planning owner](../../../../packages/agent/src/business/planning/README.md)记录当前实现，[隔离 Service 回归](../../../../apps/service/test/isolated/per-run-planning-configuration.test.ts)核对派发前门禁与版本冲突边界。
