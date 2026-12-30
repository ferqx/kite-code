# SQLite Runtime Log 只读查询

状态：active

读取时机：修改 Store 格式准入、日志查询、轨迹读取、备份或恢复时。

验证：`bun test packages/agent/test/isolated/storage/trajectory-schema.test.ts packages/agent/test/isolated/storage/preflight.test.ts packages/agent/test/isolated/storage/trajectory-reader.test.ts packages/agent/test/isolated/storage/session-logs.test.ts`。离线维护验证见[维护说明](../../packages/agent/src/maintenance/README.md)。

## 当前格式与只读查询

[连接](../../packages/agent/src/storage/sqlite/connection.ts)在初始化、只读打开、写入打开及发布前核对当前 Profile 标记、完整数据库结构和迁移校验和。只有新库初始化执行建库 SQL。旧库返回 `store_incompatible`，原文件保留。数据库格式准入与会话历史读取分别校验。

[日志查询](../../packages/agent/src/storage/sqlite/session-logs.README.md)基于同一 Store 的游标范围读取原会话记录。每页分别核对主体、会话和请求范围。原始历史保持只读，分页使用固定上界。诊断日志不参与业务回放。

[轨迹读取](../../packages/agent/src/trajectory/README.md)只消费可验证的原事件和材料引用。缺少必要的已封存事实或来源时返回 `history_unavailable`。恢复生成的新 Store 沿用事件的原身份。可选诊断信息缺失时仍遵循当前事件协议。

[维护](../../packages/agent/src/maintenance/README.md)只接受 v21 备份清单与当前完整 Core 格式。桌面私有库如存在，必须为 DB15。明确恢复成功后生成新的 Store，保留原库及业务来源身份。旧清单、旧库和旧执行快照没有读取或接续资格。
