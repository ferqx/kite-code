# 桌面客户端维护规则

- [会话权限切换](../../docs/handbook/clients/desktop/README.md#会话权限切换)是已确认的产品约定。涉及权限选择器、会话读取或摘要的改动，必须保留权限原位更新和无关内容稳定的行为。例行重构不得改变该约定或放宽断言。行为变更须由用户明确提出。
- 改动上述路径时复用[桌面权限回归](test/isolated/permission-switch-browser.test.ts)和[主进程回归](test/native-permissions.test.ts)。[实现说明](docs/session-controls.md#原会话输入区权限与停止)记录回执确认、冲突回读和各自的读取边界。
