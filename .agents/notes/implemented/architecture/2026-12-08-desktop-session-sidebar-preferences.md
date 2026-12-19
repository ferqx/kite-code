# Agent Note: 桌面会话侧栏组织归本机显示偏好

Status: implemented

## Problem

置顶与分区组织的是同一桌面 Profile 可见的会话。它们必须在窗口之间保持一致、重开后仍可用，同时保留会话的项目归属、目录身份和执行授权。

## Decision

[Desktop Main](../../../../apps/desktop/electron/main.ts)持有按 Store 区分的[会话侧栏布局](../../../../apps/desktop/electron/session-sidebar.ts)。窗口提交目标 Session 的窄操作，Main 核对所属目录，再基于最新布局作原子替换。新建分区与归入会话落在一次写入内。独立窗口只消费已确认的布局，菜单和列表的读取选择各自持有。

[共享 Sidebar](../../../../packages/ui/src/desktop/Sidebar.tsx)按置顶、分区、项目的顺序投影单一会话行。置顶可暂时覆盖一个归属位置，取消置顶时使用已保存的分区或准确原项目。会话运行、历史和权限继续使用其已核实的业务身份。

## Alternatives considered

- 把布局写入 Agent Store。会把单一桌面视图偏好带入公开目录及其他客户端。
- 单独升级 Profile 私有 SQLite 的 schema。旧制品拒绝未知 schema，个人显示偏好的改动会扩大冷启动兼容影响。
- 存在每个 renderer 的本地存储中。需要另做跨窗口合并，窗口之间的写入可以覆盖无关修改。

## Consequences

布局随同一应用用户数据与 Store 重开。现有 Profile 的离线备份没有覆盖这份桌面显示偏好，恢复到新 Store 不沿用旧布局。在同一窗口和 Profile 之外的权限与执行语义以原会话为准。用户入口及实际验证见[Desktop owner](../../../../apps/desktop/docs/planning-and-settings.md#native-会话管理与分支)。
