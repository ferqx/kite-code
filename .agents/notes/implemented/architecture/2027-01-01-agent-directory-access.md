# Agent Note: Agent 按操作授权目录访问

Status: implemented

## Problem

Service 曾向 Files 注入工作区 Git 目录、Profile、协调目录、浏览器与运行资产清单。即使当前权限模式允许操作，文件工具仍会按位置拒绝。Shell 又按另一份目录清单限制访问，受管搜索会额外排除匹配项。仅豁免已加载的 Skill 无法解决同一目录在不同工具中行为不一致的问题。

## Decision

[Service](../../../../apps/service/src/file-checkpoint-configuration.ts) 和 [Agent SDK](../../../../packages/agent/src/tools/files/README.md) 不设受保护目录。SDK 移除了目录和单文件清单、只读目录配置及 Skill 专用投影。宿主在统一权限系统中决定调用范围，原生引擎不再按位置二次裁决。文件、图片、Shell 和搜索依照[权限模式](../../../../docs/handbook/features/tools-and-approvals.md#权限模式)、当前执行根、工具集合、角色与已批准范围运行。内置搜索保留调用方的参数。运行时清单用于启动和身份验证。托管附件按具体内容地址和原会话核实，计划文件按当前计划核实，不对相邻文件附加限制。操作系统限制和受限执行副本继续生效。

读取和搜索观察当前文件。新建排他发布，覆盖使用同路径已确认的完整版本。编辑按当前文字匹配，只核实本次操作的目标与并发变化。冲突通过工具回执返回模型，当前 Run 可以继续。文件工具不自动重试，不使用工作区锁或全局版本表。

本决定替代[工作区文件授权](2026-12-07-auto-workspace-file-authorization.md)、[外部写入](2026-11-05-full-mode-external-file-mutations.md)和[外部读取](2026-11-16-private-external-file-read.md)以及[本机登录来源](2026-10-24-local-codex-authentication.md)和[宿主 Shell](2026-10-07-macos-host-shell-owned-coalition.md)、[文件恢复](2026-10-03-file-checkpoint-original-source-and-current-restore.md)和[原始 Skill 来源](2026-10-10-profile-workflow-read-only-original-source.md)中按目录设置拒绝或例外的约定。原审批、快照、文件基线与副作用未知时不重放的理由仍适用。

## Alternatives considered

- 逐类给 Skill 和其他目录增加例外会继续让文件、Shell 和搜索对同一位置作出不同判断。
- 取消原生文件身份和版本检查会使已批准的操作写入后来被替换的目标，无法保留原文件一致性合同。

## Consequences

在有效权限允许时，Agent 可以变更 Git 元数据、应用配置和运行文件，可能影响当前运行或后续启动。搜索结果由实际参数和工具默认规则决定。核对[同轮文件冲突](../../../../apps/service/test/isolated/file-conflict-continuation.test.ts)、[文件及审批](../../../../apps/service/test/isolated/full-external-files.test.ts)、[只读子任务搜索](../../../../apps/service/test/isolated/child-permissions.test.ts)和[原生 Shell](../../../../packages/agent/test/isolated/jobs/macos-host-shell.test.ts)的本地回归。
