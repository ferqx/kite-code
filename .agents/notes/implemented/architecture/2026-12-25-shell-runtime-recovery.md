# Agent Note: 沙箱运行时拒绝与第二次进程启动

Status: implemented

## Problem

有些测试只有运行后才知道需要监听、执行临时程序或应用新的系统隔离策略。第一次失败前可能已经修改文件或向外部系统提交请求。一次原生执行的同意与只允许整个操作运行一次，约束的对象不同。

## Decision

保留[首次准入决定](./2026-12-24-rust-sandbox-shell-review.md)。在原 Job 内确认进程树已停止、命令非零退出和具体权限拒绝线索后，宿主按最小可行范围提出一次新的执行。原生运行的影响包含真实目录和当前用户权限。只有无法在原沙箱内再应用 Seatbelt 时才提出该范围。独立审批核对首次实际权限、用户最近授权、扩大范围的必要性和整条命令重复执行的后果。发生副作用的可能性须结合实际操作判断，不能仅凭验证工作已部分完成推断不可重复。

[Codex 执行协调器](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/orchestrator.rs#L345-L498)根据沙箱拒绝、审批策略及保留的文件约束决定能否发起新尝试。[Claude Code 的沙箱说明](https://code.claude.com/docs/en/sandboxing)将沙箱外运行交给当前权限模式决定。Kite 在受信任 Auto 中沿用已有无工具审批器，限制一次并保留进程监督。详见[授权契约](../../../../docs/active/authorization.md)。

## Alternatives considered

- 所有权限错误都直接切换原生进程。文件本身的访问限制、主动打印的错误和程序失败都可能被误当成授权，且可能重复写入。
- 只允许在 Seatbelt 里追加文件或网络规则。适合监听和临时程序，无法解决已经应用 Seatbelt 的进程再次应用 Seatbelt。
- 由主 Agent 再提交一次命令。原任务的停止、取消和输出位置会与新调用分离，旧批准也无法说明用户是否接受重复执行的后果。

## Consequences

首次进程和恢复进程共用一个 Job 及输出游标，分别记录执行范围。审核需要额外模型调用，取消、撤权、已有交付物或无法取得明确裁决时保留初次结果。只有活动宿主能启动第二个进程，持久记录仅用于核对。不能从程序输出证明所有外部效果，也无法回滚已经产生的变化。macOS 的本机监听规则允许绑定通配地址，需要把这个影响告知审批器。

[真实进程回归](../../../../apps/service/test/isolated/shell-recovery.test.ts)核对进程、监督、权限变化和终态。[模型回放](../../../../tests/e2e/live/model/shell-recovery.live.ts)用合成任务区分次数、重复影响及撤回。
