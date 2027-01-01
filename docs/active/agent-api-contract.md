# Service API 与客户端契约

状态：active

读取时机：调整公开请求、响应、事件、投影或轨迹读取范围时。

验证：[客户端测试](../../packages/client/test) · [轨迹与证据](../../apps/service/test/isolated/trajectory-evidence.test.ts) · [Trace 授权](../../apps/service/test/isolated/trace-grants.test.ts)

## 请求与响应

[Service schema](../../apps/service/src/http/schema/index.ts)定义公开协议。[Client](../../packages/client/README.md)消费生成的业务类型与校验器，按连接能力和 Store 身份准入。新增请求字段要沿生成链核对发送方和接收方。响应保留新增字段，业务仍核对请求身份、范围和回执一致性。原命令结果未知时保留请求身份，禁止以新 ID 自动重发。

服务端从已准入连接取得主体，客户端自报身份不能扩大权限。Web 的只读能力、敏感正文读取与原生客户端的执行能力分别核验，见[Web 查询](../development/flows/web-queries.md)。读取历史必须保留原 Store、会话、游标和快照上界。分页、正文和 Artifact 继续受原权限及读取限额约束，不能用展示数据签发操作。

## 当前 Trajectory 与 Trace 管理

当前同源 [Service schema](../../apps/service/src/http/schema/index.ts)与生成 Client 新增 `trajectory`、`trajectory_evidence`、`trace_extensions` 可选能力，已有 API major、工具定义版本与 Session Logs 合同保持。事件 open 固定 upper，后页携带同范围／filter及排他 after，每页短事务重新准入；返回空匹配页仍可推进 scannedThrough，穷尽不证明完整或终态。Evidence 独立按精确 event/ref/version/atCursor 授权，连续块绑定 view SHA／长度与读取 epoch，取消／撤销停止后续块。

规范事件可选封存原 Model／Context 的有限压缩身份与 automatic／manual 分类，以及 Interaction 的 approval／question／plan_review 分类；这些字段在当前事件协议中可选。来源身份缺失或无法核验时拒绝读取。Desktop 默认四类视图只筛选展示与详情页，不改变底层读取 scope、原父子关系、保存或导出范围；API major、事实格式和 Projector 版本保持。

独立`message`事实封存原消息身份、角色、序号、修订及完成状态，正文经独立`message` Evidence沿原授权与准确版本读取。消息事件和正文分别受Trace grant中的eventKinds与evidenceKinds显式约束，现有授权不会自动包含新类型；第三方messageRef沿安装域和可证原消息出处做opaque映射，不输出原messageId或正文属性。用户消息和Agent回复是默认树的对话上下文，旧事实没有消息身份时不重建历史；各协议版本保持原值。

Trace 管理只提供具名安装／配置／grant／启停／更新／卸载、历史任务／DLQ与用途凭据操作，不接受自报主体、宿主路径或通用 secret resolve。历史 fromSequence／toSequence 均为包含边界，Host 转换为Reader的排他 after；暂停／继续保持首次 upper。安装／配置不自动启用，Full 模式不授予外发，Host ACK 与 OTel 远端结果分别报告。准确当前合同归 [Trace owner](../../apps/service/src/trace-extensions/README.md)与[Client](../../packages/client/README.md)。

同源轨迹索引可包含第一方 `display.outputPresence`，只绑定原事件准确公开输出的正文存在性、工具调用数量与完整性。没有该字段的事实保持未知，不从正文预览或加载状态推断为空；原消息、材料与父子关系不删除。生成 schema／Client／离线包同步保留该可选值，第三方 Trace 继续排除 `display`，既有 grant、API major、事件与材料版本均不变。
