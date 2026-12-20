# Agent Note: 桌面无项目会话的工作目录

Status: implemented

## Problem

用户需要从桌面端直接发送无项目会话。服务要求 Session 关联一个 Workspace，文件、输入和权限也使用该关联校验作用域。

## Decision

首次发送时，桌面宿主按会话 ID 在 Electron 的 `userData/projectless/` 下创建独立目录，再登记内部 Workspace。会话目录的标识在发送重试中保持稳定。已登记目录缺失时以原路径为准，恢复后才能继续首发。已创建会话冷重开时按原 Session 和 Workspace 恢复。无项目准备附件有独立作用域，项目选择器和定时任务仅列出普通项目。

## Alternatives considered

- 把无项目模式实现为清空当前项目选择。用户无法直接发送。
- 让所有无项目会话共用一个目录。文件和执行范围会在会话间共享，无法独立恢复各自的目录。
- 让 Session 脱离 Workspace。现有的首发、附件和执行权限都依赖这一身份，改动会跨出桌面入口。

## Consequences

桌面复用原有创建、提交、权限和回执协议。工作目录独立于会话历史，冷重开沿原路径读取。当前行为与验证见 [Desktop owner](../../../../apps/desktop/README.md#无项目会话) 和 [桌面手册](../../../../docs/handbook/clients/desktop/README.md)。
