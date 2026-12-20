# Agent Note: DeepSeek 新思考沿普通会话显示

Status: implemented

## Problem

官方 DeepSeek Chat 的原 `reasoning_content` 只用于加密续接。适配器不发公开思考事件，即使提供商确实返回正文，Desktop 对话也没有可展开的思考消息。用户明确要求新的正文不加密，旧正文不需要补录。

## Decision

同一份实际 `reasoning_content` 分片驱动普通思考事件和 DeepSeek 续接。续接的新正文为明文，原执行身份、连接、原回复、有序工具调用及思考正文共同参与 HMAC 校验。旧密文可在原连接继续使用，普通思考历史仍只读取实际保存的公开输出。实现与验证见 [AI owner](../../../../packages/ai/README.md#deepseek-chat-工具续接) 和 [Model 输出 owner](../../../../packages/agent/src/model-output/README.md)。

## Alternatives considered

- 保留新续接密文，只增加一个明文展示副本。正文已经按用户要求进入普通历史，新密文没有必要。
- 接受无认证明文。这样会丢掉对原连接、助手响应和有序工具调用的内容核对，错误的正文可能被回传。
- 补录旧会话的思考。用户确认只处理新消息，旧归档不需要改写。

## Consequences

Desktop 复用普通思考的显示、展开和历史读取。后续带工具的请求可回传匹配原绑定且校验通过的完整正文。私有续接结构仍沿原授权边界保存和读取。
