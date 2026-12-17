# Agent Note: 标准 MCP 预设与证书校验

Status: implemented

## Problem

旧版应用把本机地址、认证编码和 REST 转换绑定到应用身份。同一地址在应用和自定义来源中可能得到不同的访问权，历史证书确认也能改变默认信任范围。

## Decision

[目录预设](../../../../packages/plugins/src/catalogue/standard-mcp.ts)只提供可编辑的初值。应用详情只收集服务地址和必要密钥。用户提交后由应用安装实例持有连接，沿用标准 MCP 传输和工具发现。地址与密钥同版本保存，防止更换目标时沿用旧密钥。HTTPS 只允许通过当前配置的网络开关跳过目标证书校验。此决定替代[桌面插件连接](2026-12-13-native-plugin-connections.md)中的专属协议转换和叶证书确认，保留其他应用的安装绑定、连接所有权和关闭保护。

## Alternatives considered

让用户改填完整的自定义 MCP 表单会重复询问已知配置，且创建的服务脱离应用的安装和管理入口。原有适配器可以兼容非 MCP 接口，代价是每个应用都拥有独立的请求生成和授权路径。仅移除表单也会留下历史指纹和导入证书的信任例外。自动迁移旧密钥还可能把组合凭据交给不同目标。

## Consequences

发布记录保持安装身份。用户在应用表单提交明确的回环地址后可以直连本机高端口。通用 MCP、公开目录、域名解析到回环及内网地址都不能继承这项访问权。旧密钥不会自动转移。原有指纹固定可阻止同一签发者更换叶证书，改用通用 TLS 校验后，正常受信任的证书轮换无需用户确认。验证见[安装回归](../../../../apps/service/test/isolated/agent-marketplace-apps.test.ts)和[传输回归](../../../../apps/service/test/isolated/mcp-http-port.test.ts)。
