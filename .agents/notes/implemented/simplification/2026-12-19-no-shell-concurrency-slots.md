# Agent Note: Remove built-in Shell concurrency slots

Status: implemented

## Problem

内置 Shell 原由每个会话分配四个进程许可。第五个任务即使已具备实际派发授权，也要等前一个任务完成清理。扩大数字无法消除这个限制。

## Decision

调度层识别持久 Job 的可信内置 Shell 来源，移除其通用进程许可请求和逐会话 Shell 许可池。冻结描述符保留旧字段，不借调度变更改变历史或恢复身份。通用进程资源仍受可信宿主的 `processConcurrency` 约束，内置 Shell 不使用该配置。权限、取消、原生进程范围、暂存文件和未知效果回读仍按各自现行约束处理。

### 2026-12-20 直接派发读取

移除进程名额后，通用派发仍假设每项操作都会排队。同一只读命令在 Tool 提交和 Job 启动时分别执行准入与派发两轮策略。现在默认宿主在两处独立判断，仅当本层无需等待、策略直接允许且控制版本齐全时，直接进入上下文、必要条件和 [Store 事务核对](../architecture/2026-10-02-persisted-permission-controls-and-dispatch-read-set.md)。派发前的撤销和权限变化仍有效。任何审批、策略注入、资源等待或不完整证明都保留分阶段复核。

不跨 Tool 和 Job 共享授权，因为后者才确定实际进程和沙箱范围。也不跨调用缓存授权，否则信任变化可能沿用旧结论。该取舍缩短了正常读取路径，但不承诺审核与系统进程启动耗时。验证见[准入回归](../../../../packages/agent/test/isolated/execution/tool-dispatch-admission.test.ts)。

### 2026-12-20 一次性 Runner 池（已于 2026-12-21 停用）

配套 Windows 桌面在后台启动尚未接收请求的 Runner。仅在原 Job 获准后才交接给单条命令。空闲数量随处理器、内存和近期请求变化，缺少备用进程时直接启动。关闭只处理仍在池内的进程。这样可以提前支付 Windows 创建进程的成本，代价是少量常驻内存和后台补充工作。

不复用执行过命令的 Shell 或 Runner，以免继承工作目录、环境和安全上下文。也不让新命令等待空位，否则备用数量会成为新的并发限制。本节的预启动策略已由下述决定替代。

### 2026-12-21 Windows Runner 按需启动

为避免空闲时常驻多个进程及后台补充工作，配套桌面和其他 Windows 调用方统一在每条命令获准后创建独立 Runner，执行结束后回收。接受每次创建进程的启动开销，保留命令间隔离和无固定并发槽的设计。见[运行规则](../../../../packages/agent/src/jobs/README.md)和[回归测试](../../../../packages/agent/test/isolated/jobs/windows-shell.test.ts)。

## Alternatives considered

- 提高上限：固定数值会在更大批次再次排队。
- 并入通用进程池：会让已经获准的独立 Shell 争用视觉和其他进程的资源。
- 改写冻结描述符：把纯调度变更扩展为历史恢复合同变更，非必要。

## Consequences

不同 Shell Job 可以占用更多本机资源，同一工作区继续共享文件和 Git 状态。系统资源、共享状态锁和每项执行的安全约束不变。验证见 [Agent owner](../../../../packages/agent/README.md) 和 [逐会话回归](../../../../packages/agent/test/isolated/tools/shell/process-capacity.test.ts)。
