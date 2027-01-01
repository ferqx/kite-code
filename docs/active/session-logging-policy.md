# 会话日志与隐私

状态：active

读取时机：调整会话日志元数据、历史读取、正文访问或清理时。

验证：当前会话日志运行 `bun test ./packages/agent/test/isolated/storage/session-logs.test.ts ./apps/service/test/isolated/session-logs.test.ts`；轨迹参数／独立授权／离线检查运行 `bun test ./apps/service/test/isolated/trajectory-workbench-compat.test.ts`；私有存储权限使用 `bun run scripts/runtime/unified-session-log-acl.ts`，另运行 `bun run typecheck`。

## 当前实现与历史记录范围

正式桌面默认使用[精简写入](../../packages/agent/src/storage/README.md#生产精简模式)。保留业务记录与通知游标。未封存的轨迹范围返回 `history_unavailable`。开发环境和[隔离评测](../development/agent-release-evaluations/README.md)可以启用详细采集。

[轨迹证据](../../packages/agent/src/trajectory/README.md)复用同一事件已记录的身份和输出水位。[模型正文和决策来源](../../packages/agent/src/model-body/README.md)可按分片无损压缩。评估占用时分别计算数据库页和去重后的外部文件。

[轨迹证据存储](../../packages/agent/src/storage/migrations/0014-trajectory-evidence.sql)分开保存压缩材料和常读事件摘要。离线统计分别核算事件、证据、执行状态、索引及数据库空页。见[离线空间统计](../../packages/agent/src/maintenance/README.md#离线空间统计)。

[会话日志](../../packages/agent/src/storage/sqlite/session-logs.README.md)按游标读取已保存的私有元数据和不可变历史。日志页和轨迹页分别执行原授权校验。

[Trajectory Reader](../../packages/agent/src/trajectory/README.md)是独立历史接口，按原事件游标封存准确历史，保留原 Session Log 五字段 envelope、payload 与通知 floor 合同；不将 SessionLogPage 改名冒充完整轨迹。事件页无跨请求 lease，逐页核主体／范围，Evidence 才持分块资源。独立 Trace 消费及外发需要自己的 grant，按[观测隐私边界](observability-privacy-operations.md#用户授权的-trace-产品通道)核对，普通历史读取不隐式授权外发。

轨迹工作台的完整前缀索引只保规范安全事件、关系、时间、有限 usage／压缩 accounting、原 owner 封存的闭合第一方 display 和准确材料引用；display 仅包含有界公开消息摘要、显式工具执行描述、安全目标与准确关联，不展开请求、输出或私有 checkpoint。筛选、元数据搜索与概述不读取完整正文，也不把这些元数据复制成 Session Logger 内容。原 Tool 的公开执行参数通过独立 `tool_input` 材料在原事务封存，工具 typed 结果只经原定义／版本白名单投影；它们不扩大旧日志 metadata allowlist，不包含 Model 请求封装、Job 程序或恢复清单。界面移除生命周期列表不删除原事件、phase、修订、材料或导出，旧记录也不从当前业务行追补。新材料／旧 V1 与授权负向边界由[兼容回归](../../apps/service/test/isolated/trajectory-workbench-compat.test.ts)核验，完整协议与投影归[Trajectory owner](../../packages/trajectory/README.md)。

[0016 共享历史正文](../../packages/agent/src/storage/README.md#正式桌面的共享历史正文)保留已封存事件、版本和逐次取证能力。正文仅在原作用域授权后按事件读取。相同摘要不授予跨会话访问。离线回收按最后一个引用释放。评测使用[独立账户与评测工作区](../development/agent-release-evaluations/README.md)，不从日用库识别并删除疑似评测数据。

[请求引用](../../packages/agent/src/storage/migrations/0017-request-bodies.sql)允许命令、执行及历史取证共用不可变输入。事件读取按封存版本展开引用，回收同时核对事件和请求两类归属。

[索引事实](../../packages/agent/src/storage/migrations/0019-indexed-facts.sql)复用同一游标的封存字段。轨迹身份以原 Store 和游标为准，无法验证来源时拒绝读取。

日志和轨迹只公开对应投影允许的字段。保持正文、凭据和私有路径的读取限制，禁止把调试输出当作另一套持久记录。无法核实原授权时不交付内容；日志缺失不推翻已提交的业务事实。访问、分页和清理规则由[会话日志](../../packages/agent/src/storage/sqlite/session-logs.README.md)及[私有制品](private-artifact-storage.md)共同约束。
