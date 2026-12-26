# 普通 ask_user Tool

工具说明引导模型在需要关键答案或用户明确要求互动提问时调用。根会话里的原生普通提问默认为异步，不新增模型工具或 mode 参数。选项题建议提供 3 个有意义的选项，可按问题实际需要调整。支持直接传非空字符串，也保留带说明的对象。客户端已有自定义输入，模型无需追加「其他」等兜底项。这是生成指引，运行时不按选项文案过滤答案。

模型工具名保持 `ask_user`，可信 model 元信息启用声明属性的 snake_case 投影。题目、选项和答案正文保留原值。纯文本、单选和多选使用同一个 question 和回答端口。

整份请求的原 schema 是 `oneOf`：闭合题目 object 或明确的 `const:null` 取消选项。客户端可在未填完问题时提交这个原 null 值；Core 仍保存普通 question answer，公开 `answer_saved.cancelled:false`，不取消 Run。原生异步问题的跳过只在原卡记录决定；不新增会话消息、不触发模型、不替用户选择。该信息取消与原工作 signal 取消分别保留，不增加专用 DTO、Interaction kind 或恢复入口。

公开 `@kite-ai/agent/ask-user` 的 `createAskUserExtension()` 纯工厂登记 `builtin.ask-user@1` 与 `ask_user@1`，import 和工厂不打开资源。可信根会话对准确原生 leaf 提供 `ToolContext.postQuestion`。单题保存后立即返回 `{status:"pending",interactionId}`。同一调用含多题时，经内部 `postQuestions` 一次事务发布独立题卡，返回 `{status:"pending",questions:[{questionId,interactionId},…]}`。每张卡只接受原 `qN` 的答案或该题跳过，不等待其他题。回执只表示问题已发出；不挂住 Tool 或 Model loop。旧单卡和阻塞宿主不迁移。自定义宿主未装配该入口时保留普通 `requestInput` 合同。

模型输入是闭合 `{questions}`，包含 1–3 题。每题使用闭合 `{question,options?,multiple?}`。省略 `options` 或传 `[]` 产生纯文本题，客户端直接呈现输入框。选项题接受非空字符串、闭合 `{label,description,recommended?}` 对象或两者混合；字符串只作为标签，不生成说明或推荐。选项数不再固定为 3–4 个。通用问卷的大小、schema 节点与多选提交上限仍适用。同一问卷可混合题型。`multiple` 是可选布尔值，在有选项时仅 `true` 启用多选，缺省或 `false` 为单选。题文和文案 trim 后须非空。`recommended` 是可选布尔值，每题至多一项为 `true`，推荐项可位于任意位置。模型不能指定内部 ID、自由输入开关或旧单题顶层字段。自有解析失败在发出信息请求前返回已知失败，不把未发生的效果记为未知。

每题生成原 `q1…q3`、`qN-oM` ID，通过有限原 JSON Schema 请求答案。纯文本题直接声明闭合 `{text:string}`。选项题用 `anyOf` 组合现有选项与自由回答。单选提交原选项 ID，多选提交至少一个且互不重复的原选项 ID，数组上界为该题选项数。选项题只填写自定义答案时，也提交闭合 `{text:string}`。多选也可提交 `{text:string,choices:string[]}`，其中 `choices` 复用无重复的 ID 数组约束。`text` 的 `minLength:1` 和准确 `pattern:'\\S'` 在 Core 保存前拒绝空白；不 trim 或截短合格答案。已保存的问题按原 schema 作答。`request.recommendedOptions` 单独保存由题目 ID 到明确推荐选项 ID 的映射，没有推荐时记录空映射。客户端仍须明确作答。

原问题答案仅提供信息。单选 ID 映射为原 label，多选 ID 数组映射为原 label 数组。组合回答将自定义原文附在所选文案数组末尾，自由回答保留原空格、Unicode 和多行。原生异步问题不阻止当前轮次结束。真实作答进入同一会话：有运行中的轮次就沿引导输入在批次安全点交付，否则开始一条普通后续轮次；两种情况都引用原卡和原 Tool，不改写原回执。旧同步宿主的 Tool 结果继续使用 `{answer,answers}`。持久 Interaction 保留原 ID、ID 数组或含原文的原答案对象。

本 leaf 没有外部效果。原 `requestInput` 抛出准确 `cancel_requested`，且异常与已取消 signal 的原 reason 同对象时，返回 cancelled。未取消的问答执行可将已确认的 `question_schema_invalid`、`interaction_answer_invalid` 和 `interaction_not_found` 作为原 Tool 的失败结果返回。其他异常继续由 Core 分类。客户端答复命令的未知回执继续查询原身份。通用恢复与接纳边界由 [Interaction owner](../../storage/sqlite/interactions/README.md)负责。

[Service 默认装配](../../../../../apps/service/README.md)负责实际注册、根默认选择、版本与 options 校验、可信零效果权限分类，以及 child ToolSet 排除；leaf 不取得当前 Session 的父子管理权。JSONC 禁用或移除只影响后续选择，已准入 Run 的定义与问题保持原绑定。

[leaf 测试](../../../test/isolated/tools/ask-user.test.ts)核纯工厂、canonical 解析、真实 Core/SQLite 的纯文本和选项答案、自由 ID 碰撞、空白拒绝、原取消及冷读取。实际默认 compatible Provider、Client 与源码外 TUI 资格归 [Service](../../../../../apps/service/test/isolated/ask-user-configuration.test.ts)和[CLI PTY](../../../../../apps/cli/test/isolated/tui-question-pty.test.ts)，日志与未验证范围见[实施进度](../../../../../docs/plans/unified-agent-refactor-v1-progress.md)。
