# Agent Note: 仅为真实危险 Shell Job 评估任务授权

Status: proposed

## Problem

文件和网络范围无法表达用户是否同意放弃工作成果。曾经对父工具和执行 Job 重复审核会产生相反判断，且普通任务也要等待审核模型。

## Proposal

按[确认的实施方案](../../../../docs/plans/2026-12-24-rust-sandbox-shell-review.md)局部替代[零模型审批](../../implemented/architecture/2026-12-22-deterministic-authorization.md)。只在已注册的危险 Shell Job 上调用一次无工具模型，保留其他工具的确定性权限和必须本人作出的决定。使用同一 Run 的连接，单次决定绑定执行身份与权限修订。原生进程只获得已核定范围，审核不能授予额外能力。旧审核不能重新激活。

## Alternatives considered

全量审核增加延迟与上下文外发。仅按工作区写许可执行会放过危险的 Git 清理。把所有无法解析的脚本转人工会打断受限计算。扩大 Windows 继承 ACL 会把新增对象一并放行。选择由本地风险、受限执行能力和单次授权分别处理这些问题。

## Acceptance criteria

普通任务零模型审核，危险命令仅审一次。取消、迟到批准、工作区变化及重启不重复执行。验证 Windows 双方言、撤权与端点隔离及 macOS 实际进程。见[权限说明](../../../../packages/agent/src/permissions/README.md)。

## Risks

语义分类有遗漏和误判风险，需保留人工和实际隔离。独立审批会消耗模型额度。各平台实测覆盖以实施方案记录为准。
