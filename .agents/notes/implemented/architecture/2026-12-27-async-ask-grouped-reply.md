# Agent Note: 同次异步提问统一提交

Status: implemented

## Problem

同次提问包含多个相关决定时，回答第一题就会触发模型回复。用户改选或补充其余答案时，模型可能已根据部分信息开始工作，历史也会出现多条消息。

## Decision

按[桌面问答](../../../../docs/handbook/clients/desktop/README.md)与[终端问答](../../../../docs/handbook/clients/tui/guides/approvals-and-questions.md)的整组提交要求，[普通问答工具](../../../../packages/agent/src/tools/ask-user/README.md)每次调用发布一张卡。每个题号都必须有原值或明确跳过的 null。客户端在提交前保留选择和修改，服务一次校验、保存并投递所有实际答案。全部跳过只保存决定。

这项决定取代[逐题提交](2026-12-26-async-ask-independent-answers.md)中新多题默认拆卡和逐题发送的部分。不同次提问各有原执行和提交身份。旧卡按原请求结算，仍保留各自的回执、[会话选模](2026-12-27-session-model-selection.md)和[引导中断](2026-12-27-steer-stream-interruption.md)边界。

## Alternatives considered

- 逐题发送再合并显示，模型仍可能在收到第一题后开始工作。
- 等待几秒合并相邻答复，无法判断用户是否已经选完，还会延迟单题。
- 允许省略未回答的键，服务就无法区分漏答和主动跳过。

## Consequences

未提交的多题草稿只在客户端保留。提交失败能修改整组，未知回执只核对同一个命令。原轮可继续独立工作或正常结束。每次提问共用既有单卡的大小与校验上限。[桌面回归](../../../../apps/desktop/test/isolated/native-questionnaire-bundle.test.ts)和[终端回归](../../../../apps/cli/test/isolated/tui-question-pty.test.ts)核对中间步骤零提交与最终单条消息，[冷恢复回归](../../../../packages/agent/test/isolated/recovery/async-question-resume.test.ts)同时核对新旧卡。
