# Agent Note: Auto 共享普通工作区文件的基础授权

Status: implemented

默认 Agent 按目录位置拒绝访问的部分已由[按操作授权目录访问](2027-01-01-agent-directory-access.md)取代。文件身份、审批和已确认效果的约定继续适用。

## Problem

同一普通文件修改在「工作区内修改」中直接执行，在 Auto 中却每次调用审核模型。默认 Service 在审核等待期间未派发原修改。用户选择 Auto 时无法从客户端看出这项差别，手册和历史设计也采用了不同的边界。

## Decision

按[手册权限模式](../../../../docs/handbook/features/tools-and-approvals.md#权限模式)给请求批准和默认 Auto 同一项基础授权，即可核实的普通工作区文件读写。Files 在外部及专用适配器之后，使用当前会话执行根和现有原生元数据检查核实普通写入、编辑的目标。默认共享策略只对本方标记免审，独立策略与显式注入的审核配置继续沿各自合同执行。

## Alternatives considered

- 对所有 Files 免审会把外部目标及未经核实的路径一并放行。
- 将所有标记为 `workspace_write` 的能力在 Auto 直接执行会影响 Shell 和独立策略。文件范围由可信 Files 装配逐次核实。
- 继续逐项审核工作区内修改会使普通编辑依赖审核模型，并保留两种模式的基础授权差异。

## Consequences

原生只读检查在同一个执行根核对路径和已存在的父目录。新建目标缺少父目录时，实际派发后的原生 create-only 写入仍负责逐级安全创建。信任、父子能力、Planning、保护路径、目标和基线继续逐次复核。核验不足的调用沿原策略处理，普通外部审批和私有读取快照保持原合同。

[默认 Files 回归](../../../../apps/service/test/isolated/full-external-files.test.ts)核真实 Service、原生 I/O 与受控审核服务中的工作区内外读写、基线冲突和保护路径。[工作树恢复回归](../../../../apps/service/test/isolated/worktree-read-recovery.test.ts)核恢复后写入当时绑定的工作树，并验证未调用审核模型。[Terminal PTY](../../../../apps/cli/test/isolated/tui-host.test.ts)核直接写入、外部待批取消和断开时的原回执。

macOS arm64 的 [Native 候选回归](../../../../apps/desktop/test/isolated/native-auto-approval-bundle.test.ts)用受控本地模型观察外部目标等待、通过、拒绝、转人工和取消，以及普通工作区写入无审核或审批卡、成功回执只显示一次。重新打开七个原会话后仍读取原记录，审核及业务请求计数保持22次。

延续[历史工作区授权边界](../simplification/2026-08-24-mode-aware-workspace-authorization-boundary.md)对普通工作区文件的范围取舍，当前 Shell 与 Git 仍由各自的 owner 定义。此前的[外部读取快照决定](2026-11-16-private-external-file-read.md)继续适用。
