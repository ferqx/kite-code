# Agent Note: 只接受当前持久格式与 MCP 协议

Status: implemented

## Problem

用户要求保留旧数据原件，同时停止解析旧格式和继续旧操作。以缺字段推断版本会混淆未完成操作、不可核实来源和正常空结果。协商旧握手还会在服务发现失败后产生额外请求。

## Decision

按[恢复手册](../../../../docs/handbook/features/recovery.md)只接纳当前 Store、DB15 和清单 v21。拒绝旧格式，不就地升级或改绑操作。MCP 固定 2026-07-28，不回退到 initialize。当前格式的未决副作用继续按原身份核实。仅凭 Shell 说明文字改变不能否定已验证的名称、版本、归属和参数结构。

## Alternatives considered

- [按会话懒迁移](2026-08-25-silent-session-format-compatibility.md)能保留更多可读历史，但需要额外读入旧内容，违背本次保留原件并拒读的要求。
- [受控旧库转换](2026-09-27-scope-source-store-migration-admission.md)缩小了写入者检查范围，但仍需解析旧来源并发布替代数据库。本次移除这种转换，现行锁和恢复身份检查继续生效。
- [未发布阶段切换](2026-08-23-pre-release-clean-cutover-module-boundaries.md)的单一读写边界适用于本次决定。协议不兼容时直接报错，避免失败后重复初始化。

## Consequences

旧资料需用支持原格式的软件处理。新客户端不转换旧记录，也不保证连接只支持旧握手的服务。当前外部文件标准、合法可选字段及断线时的结果未知状态仍须按各自语义处理。
