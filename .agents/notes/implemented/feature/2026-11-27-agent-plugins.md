# Agent Note: Agent Plugins 1.0 in Desktop settings

Status: implemented

## Problem

用户需要直接使用符合 Agent Plugins 1.0 的公开 GitHub 仓库，同时保留原有的独立 MCP 和技能。此前两个设置入口分离，不提供标准包的添加与工作区启用。

## Decision

桌面从用户指定的公开 GitHub 仓库根目录导入 Agent Plugins 1.0。安装记录把包内技能和 MCP 作为同一版本发布，不复制或迁移用户的自定义配置。核验通过的组件才可供工作区选择。后续的[安装许可决定](../architecture/2026-12-03-installed-mcp-source-permission.md)明确了来源许可和连接权限。

直接导入使用[按仓库名发布的单份包](2026-12-01-agent-plugin-github.md)，受管版本沿用[原子发布与恢复](../architecture/2026-12-02-plugin-publication.md)。用户明确确认后才会更新，历史封存依赖的内容必须仍可核验。入口与应用的关系见[插件与连接](../architecture/2026-12-13-native-plugin-connections.md)。

原 Run 封存稳定的版本定位和知识 ID，读回相同原包的技能，不依赖 Profile 的绝对路径；旧式封存保留准确的同 Profile 读取方式，不回填或猜测新位置。历史回执不授予新版权限。磁盘记录不可读或版本更新时，旧客户端拒绝写入而不把记录当成缺失。

安装由本地文件持有，不另建数据库注册表。外部删除或无法识别的数据在发现时过滤，不自动重装或更新。显式写入不覆盖无法核验的现存记录。

## Alternatives considered

- 将包内容复制为独立用户技能或 MCP 会混淆来源、生命周期和授权。包记录与自定义记录分离。
- 首次交付延后插件 STDIO，保留既有平台进程管理要求。后续在[受管 STDIO 决定](2026-12-01-managed-plugin-stdio.md)中复用已有平台进程链。
- 匿名 GitHub REST 查默认分支可能触发限额。优先使用[Git 浅克隆](2026-12-01-agent-plugin-github.md)，归档路径仍需核验提交。

## Consequences

[桌面入口](../../../../docs/handbook/clients/desktop/README.md#插件)与[Service owner](../../../../apps/service/README.md#agent-plugins-受管来源)分别记录实际范围。Mac、Windows 的普通制品从公开仓库导入了两个 Skill，并在独立 GPT-6 Luna 场景各按需读取一次合成 Skill；最终 Windows 实窗验证了空版本字段和 900×780 窗口页脚。Mac 受控 TLS 实窗在同一会话拒绝一个来源、批准另一个来源，分别沿原连接审批并核对实际发现 RPC；Windows 实窗验证拒绝后没有连接。受控 TLS 不代表外部 OAuth 或生产网络验证，真实模型不进入 Actions。
