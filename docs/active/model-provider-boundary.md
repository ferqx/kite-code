# 模型 Provider 边界

状态：active

读取时机：修改模型路由、凭据绑定、SDK 适配、模型请求与恢复，或验证实际 Provider 行为时。

验证：[会话协议](../../apps/service/test/isolated/session-model-protocol.test.ts) · [本机登录绑定](../../apps/service/test/isolated/codex-connection.test.ts) · [SDK 请求与流](../../packages/ai/test/sdk.test.ts) · [摘要工具声明](../../packages/ai/test/disabled-summary-tools.test.ts) · [请求编码](../../apps/service/test/isolated/model-request-compression.test.ts) · [派发与正文完整性](../../packages/agent/test/isolated/model-body/model-body.test.ts)。真实服务与发布资格另查[发布规则](release-control.md)。

## 配置、路由与凭据

默认 Service 从用户配置和可信宿主凭据来源绑定模型。公开业务请求只能选择可用模型及受支持的参数。端点与凭据由已核实的模型绑定提供，连接修改经独立的设置入口授权。已配置的兼容端点和本机模型按各自协议校验，Provider 服务行为与发布资格分别核实。连接预设、请求头、思考程度及本机凭据的具体约束归 [Service 模型装配](../../apps/service/README.md#native-provider-与下一次模型绑定)与[本机凭据边界](../../apps/service/README.md#本机凭据与模型绑定)。

同一会话的根运行沿首个实际 Run 封存的模型协议。允许同协议内重新选择，恢复时校验原绑定和原请求。子任务与辅助请求各自核对实际模型绑定。没有实际 Run 的准入失败不绑定协议，缺失原绑定时不得使用当前默认值代替。详见[会话模型协议](../../apps/service/README.md#会话模型协议)和[同轮引导的模型绑定](../development/agent/input.md#引导何时能打断工作)。

凭据留在实际传输端口。账户、来源或实际路由变化时隔离旧私有推理状态。公开错误、日志和普通模型请求证据只保留各自允许的字段。相同端点、模型名或凭据阅读资格不授予其他会话、MCP 或工具权限。[私有制品](private-artifact-storage.md) · [会话日志](session-logging-policy.md)

## 请求、派发与恢复

Agent 通过中立 ModelAdapter 接受 SDK 的流事件和终态。业务模型、摘要与按需审核的用途和是否进入后续派发由各自调用者决定。SDK 消费单次模型尝试，普通重连由 Agent 管理。工具声明只供模型提出调用。兼容协议的函数名编码和返回映射限于 SDK，Core 的原调用身份、权限和持久历史继续配对。[模型执行](../../packages/agent/src/execution/dispatch/model.ts) · [AI 适配器](../../packages/ai/README.md)

Agent 封存实际请求并核对输入、权限和执行身份。获得模型槽后在发送前检查取消。已发送后的取消只有本地约束，服务商停止或完整用量须有相应证据。只有完成校验的响应才可提交工具调用。恢复核对封存正文和原执行阶段，效果未知时依[原调用恢复规则](../development/agent/recovery.md#逐个调用决定下一步)处理。[模型正文](../../packages/agent/src/model-body/README.md) · [调度与失败](../development/agent/loop.md#模型调用)

明确的本地准备错误与 HTTP 401／402／403 结算本次失败。普通传输失败按原轮的重连规则处理。收到已确认的超限信号时，沿原请求的有界减量路径核对是否具备再派发资格。官方 Responses 的编码回退只接受本地压缩失败或明确拒绝该编码的响应，不能依据普通传输错误猜测是否已执行。原文回退仍收到 HTTP 415 时结算格式失败。[请求编码](../../apps/service/src/model-request-compression.ts) · [公开失败分类](../../packages/ai/README.md) · [重连与恢复产品规则](../handbook/features/recovery.md)

## 上下文、摘要与用量

服务商能力影响请求形式和容量，实际工具权限仍由 Agent 及宿主决定。估算请求应计入实际消息、工具声明与输出预留。缓存命中量只来自服务商测量，保持未知与明确零的区别。[上下文专题](../development/agent/context.md) · [用量换算](../../packages/ai/src/usage.ts)

普通自动摘要可在已核实的官方 OpenAI Responses 绑定上复用已经发送且与当前相同的工具声明，前提是计入声明后仍能容纳摘要输入。SDK 发送 `tool_choice: "none"`，摘要仍禁用工具调用和原生搜索。手动摘要、超限恢复和不支持该能力的连接使用空目录。摘要结果能否采用继续按上下文范围、完整性与收益核验。[摘要请求组装](../../packages/agent/src/runtime/compression.ts) · [压缩 owner](../../packages/agent/src/storage/sqlite/context/compression.README.md)

受控本地传输验证请求映射、错误处理与执行边界。各 Provider 的真实端点行为以独立实际验证为准，沿用[开源发布与数据规则](open-source-first-release.md)。
