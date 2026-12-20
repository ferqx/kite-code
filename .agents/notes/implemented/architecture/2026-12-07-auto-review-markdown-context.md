# Agent Note: 自动审核采用有序会话与准确待审动作

Status: implemented

## Problem

业务模型能根据上一轮助手提出的选项理解用户回复的「2」，通用审核模型却只收到当前回复和作为背景的旧用户输入。两方看到的对话证据不同，审核模型无法确认用户指的是哪个方案。

## Decision

默认通用 Auto 在共享审批层组装有序的英文 Markdown 请求。宿主按准确待审调用截取完整可见对话，核实消息与问答来源，并附同会话最新获批计划、当前约束和本次工具原始参数。已有审核系统指引和独立 Shell 审核合同继续适用。技术边界与请求示例归[权限 owner](../../../../packages/agent/src/permissions/README.md#默认通用-auto-审核请求)和[授权溯源](../../../../docs/active/authorization.md)。

## Alternatives considered

- 在审批层解析「2」等固定格式。可以处理相邻的编号问答，但无法可靠解释用户省略的条件和跨轮引用。
- 只传最近几轮对话。实现成本低，早先的助手回答、用户选择或限制可能被丢掉。
- 回放历史工具调用和结果，或另外维护工具结果索引供回查。会扩大请求与维护范围，用户确定以对话和本次待审操作为正文材料。

## Consequences

用户的简短选择可以对应先前的助手回复。完整来源可能触及审核渠道的输入上限，超限沿原技术失败路径反馈。会话和计划逐行引用，长回复从原输出归档恢复。审核请求与目标绑定并封存，恢复时使用原正文。批准的是准确工具调用，派发继续核对实际权限与目标。

[默认 Files 回归](../../../../apps/service/test/isolated/full-external-files.test.ts)覆盖长回复、原请求复读和参数绑定。[Planning 回归](../../../../apps/service/test/isolated/per-run-planning-configuration.test.ts)覆盖同会话最近批准及之后的未批准草稿。[Desktop 回归](../../../../apps/desktop/test/isolated/native-auto-approval-bundle.test.ts)覆盖问答、审批结果和重新打开后的原会话记录。macOS 上原生 Kite Desktop 的 GPT-6 Luna 实测批准选中操作，并拒绝受控业务返回的未选操作。
