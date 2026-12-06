# Agent Note: 计划版本独立保存文件

Status: implemented

## Problem

旧计划的版本记录和审阅各有身份，但同一计划 ID 的多次写入曾复用一个 `plan.md` 路径。修订会覆盖该路径上的旧正文，读取文件无法直接核对同一方案的多个版本。

## Decision

Planning 在原 Store、Session 和计划 ID 的目录内为每次成功保存创建带会话版本号的 Markdown 文件。普通文件工具编辑仍沿 Planning owner 保存，已授权的来源文件只用来计算新正文和核对基线。发布日志保存新目标，完成记录及当前指针沿原 CAS。备份清点按照每个不可变记录的文件路径纳入版本。 [Planning owner](../../../../packages/agent/src/business/planning/README.md)

## Alternatives considered

- 继续覆盖 `plan.md`，由 SQLite 或预览回执保存旧正文。这样仍无法通过旧文件路径核对当时的实际字节。
- 为每次编辑生成新的计划 ID。修订需要保留原方案的身份和审核关系，单独的文件路径足以隔离文件内容。
- 迁移已有 `plan.md`。原文件可能包含外部修改或仍由旧回执引用，迁移会改变旧记录的行为，也无法还原曾被覆盖的历史字节。

## Consequences

新版本会增加受管文件数量，已有备份与清理继续按登记路径工作。旧 `plan.md` 保持原路径及字节。已占用的目标文件和发布结果未知的边界继续需要核实，恢复仅确认准确发布记录或补齐从未创建的新目标。
