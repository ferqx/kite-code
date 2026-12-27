# Agent Note: 会话独立选择执行模型

Status: implemented

## Problem

同一个用户目录可以连接多个付费账号和协议。设置中的默认值、桌面记住的上次选择和目录首项可能让一次没有明确选模的操作发往其他账号。切换终端模型还可能影响其他项目，或让问题回答的续答与原会话协议冲突。

## Decision

连接、启停和模型参数仍属于[用户配置](2026-10-15-single-user-configuration.md)。模型选择只属于当前会话。新会话由用户明确选择，客户端不读写跨会话推荐。终端选模只保存到当前会话，明确提交的模型进入原请求。没有显式模型的普通对话只允许从当前主体、会话及上下文的业务请求恢复选择。请求实际派发后中断也能保留该选择。压缩和行内编辑仍要求自己的有效来源。

[整组回答](2026-12-27-async-ask-grouped-reply.md)与[旧分题回答](2026-12-26-async-ask-independent-answers.md)沿用相同的模型校验，原回答回执继续证明投递身份。当前凭据、权限、模型身份及首轮协议独立核验。搜索测试可显式指定本会话模型，验证资格仍绑定原会话。保留旧回执的解析，拒绝新的全局默认写入。读取配置无副作用，后续模型设置保存清理旧字段。

## Alternatives considered

- 只隐藏设置控件会留下配置文件、终端和未指定模型的 API 路径。
- 自动选择唯一可用的模型仍会在新增、移除或重新启用连接后改变请求目标。
- 要求每次显式传模型会让已有会话的继续输入和异步回答无法沿用原选择。

## Consequences

旧调用方第一次创建工作时需明确提供模型，未选择返回 `model_selection_required`。选择失效需要用户重选。该决定仅取代[桌面下一轮选择](2026-10-06-native-provider-intents-and-next-run-selection.md)、[模型目录](../feature/2026-12-13-provider-model-settings.md)和[删除绑定](../feature/2026-12-21-model-removal-bindings.md)中涉及全局默认的部分。原提交追踪、定时任务绑定和已启动请求保持不变。参见[产品手册](../../../../docs/handbook/features/models-and-configuration.md)和[服务契约](../../../../apps/service/README.md#会话模型协议)。
