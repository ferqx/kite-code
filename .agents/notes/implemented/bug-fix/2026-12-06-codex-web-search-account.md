# Agent Note: Responses 会话沿用搜索账户

Status: implemented

## Problem

Kite 的原生模型内搜索原先只接受已验证的 OpenAI API Key 连接。用户选择本机 Codex 或第三方 Responses 连接时，搜索服务可能选中另一个已配置的 DeepSeek 账户，即使会话模型和权限均为用户有意选择。

## Decision

当模型连接没有可直接调用的独立搜索接口时，自动模式将新 Responses Run 的普通 `web_search` 封存到已选连接和模型。Codex 绑定本机登录来源，其他 Responses 端点绑定吻合的用户模型配置及其凭据。每次独立请求沿用现有审核、预算和结果记录，并以搜索完成事件验证结果。已获准的官方 OpenAI 模型内搜索继续优先。同一连接的独立搜索和手动选择其他服务见[按提供商绑定独立网页搜索](../feature/2026-12-13-web-search-provider-binding.md)。实现见 [Service 搜索装配](../../../../apps/service/src/web-search-bindings.ts)。

## Alternatives considered

- 在主模型请求中开放原生搜索。此路线无法在提交前获得每条查询并走自动或人工审核。
- 仅禁用 DeepSeek 回退。即使当前 Responses 连接可搜索，用户也会失去普通网页搜索能力。

## Consequences

成功的搜索多一次隔离请求。模型需完成实际搜索才有成功结果，查询失败后也不会转交其他服务。已经接受的历史 Run 按原封存路线恢复。请求、审批与持久证据的验证归[网页搜索流程](../../../../docs/development/flows/web-queries.md)。
