# Agent Note: Remove built-in Shell concurrency slots

Status: implemented

## Problem

内置 Shell 原由每个会话分配四个进程许可。第五个任务即使已具备实际派发授权，也要等前一个任务完成清理。扩大数字无法消除这个限制。

## Decision

调度层识别持久 Job 的可信内置 Shell 来源，移除其通用进程许可请求和逐会话 Shell 许可池。冻结描述符保留旧字段，不借调度变更改变历史或恢复身份。通用进程资源仍受可信宿主的 `processConcurrency` 约束，内置 Shell 不使用该配置。权限、取消、原生进程范围、暂存文件和未知效果回读仍按各自现行约束处理。

## Alternatives considered

- 提高上限：固定数值会在更大批次再次排队。
- 并入通用进程池：会让已经获准的独立 Shell 争用视觉和其他进程的资源。
- 改写冻结描述符：把纯调度变更扩展为历史恢复合同变更，非必要。

## Consequences

不同 Shell Job 可以占用更多本机资源，同一工作区继续共享文件和 Git 状态。系统资源、共享状态锁和每项执行的安全约束不变。验证见 [Agent owner](../../../../packages/agent/README.md) 和 [逐会话回归](../../../../packages/agent/test/isolated/tools/shell/process-capacity.test.ts)。
