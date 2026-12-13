# Agent Note: 桌面用户技能的发布与卸载

Status: implemented

## Problem

用户选择的技能包含入口和配套文件。安装中断、同名冲突和卸载都不能破坏其他来源的技能。

## Decision

从桌面目录选择器或会话授权的安装请求取得技能后，宿主核对文件并写入用户技能根。发布入口文件前完整准备配套文件，独占预留目录保护已有同名数据。桌面入口见[插件与技能](../architecture/2026-12-13-native-plugin-connections.md)。

卸载从用户安装项详情明确确认。Main 核对目录与已读正文版本，将整项移入系统废纸篓或回收站。此前安装的用户目录条目沿相同规则卸载，内置技能与显式配置保留各自来源边界。

Service 将这个专用目录的技能纳入现有用户目录、可信项目目录及任务装配。显式配置继续按原可信根解析。安装项在任务绑定中记录原目录标识和正文版本，继承与恢复沿原任务选择。安装只发布本地知识文件。现有模型工具、资源读取和任务权限继续控制实际使用。

用户级技能纳入[全局设置](../architecture/2026-10-24-user-global-extension-settings.md)和[只读目录](../architecture/2026-10-07-native-readonly-skill-catalogue.md)。目录与[正文预览](2026-11-04-native-skill-document-preview.md)保持原公开读取边界。

## Alternatives considered

- 调用上游 `skills` CLI。它能处理更多源，但会引入外部命令与运行依赖，且其通用安装位置和联接行为超出 Kite 的专用用户目录。
- 安装后编辑用户 JSONC。用户配置仍适合显式管理自定义来源，专用安装目录可直接完成发现，避免文件安装和配置编辑成为两个需要一起恢复的写入。
- 递归永久删除安装目录。系统废纸篓可以保留正文和配套文件供用户恢复，移动失败时由界面反馈。

## Consequences

专用目录支持重开后重新发现，未发布入口文件的目录不参与装配。配套脚本的使用仍受任务权限控制。详见[桌面验证](../../../../apps/desktop/docs/planning-and-settings.md#用户技能添加与卸载)和 [Service](../../../../apps/service/README.md#同源-skill-知识目录)。
