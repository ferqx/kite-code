# 模型工具名称与参数投影

模型提供业务输入，宿主以原回执引用保管准确基线、版本和执行身份。引用不授予权限，不选择最新对象或重放原操作；持久取舍见[准确引用决定](../../../.agents/notes/implemented/architecture/2026-11-08-model-tool-exact-references.md)。

[model-tools.ts](model-tools.ts) 负责 Agent 内部工具名称、参数与模型公开工具表面的转换。[ToolDefinition.model](extensions/index.ts) 只保存纯数据：`name`、`snakeCase`、`parameterNames`、`hidden`、`legacyParameters`、`omitParameters`、`requiredParameters`、可选公开 `inputSchema` 和结果呈现的 `resultVersion`，不接收执行函数、权限对象或第二套工具实现。可选公开 inputSchema 只控制模型表面，Core 仍校验原定义的完整内部输入；它不转换旧字段或新增执行前处理平台。各 leaf 拥有名称、说明与字段选择；实际定义 ID、version、input schema、execute/resume、effects、来源和权限继续由原 owner 负责。

## 结果呈现

工具可在定义顶层提供同步纯函数 `formatModelResult`，并声明 `model.resultVersion`。Runtime 在重建下一次模型历史时核原执行、调用、Session／Run／Store 与当前捕获定义的准确 ID/version，只向 formatter 传冻结的原 `ToolResult` 副本和已核完整读取的 Artifact 正文。未知定义、旧版本、不支持的形状或 formatter 异常保留原呈现；真实 Artifact 身份、读取和完整性失败继续拒绝，不能被展示 fallback 吞掉。

原 owner、Shell 引用和证据正文的 Store／Artifact 读取在纯 formatter 的异常回退范围外完成。压缩后通过执行证据找回旧结果时，同样完整校验嵌套原正文，并沿本次模型准备的取消信号中止读取；缺失或损坏沿既有模型准备失败路径上报，不以成功目录 JSON 替代不可读正文。纯展示不支持某种形状时仍保留完整原结果，包括未知 evidence 限定和外部工具业务字段；有 Artifact 时同时保留已验证的完整正文，不只取 `content`。

目前 [Files](tools/files/README.md) 对工作区读取去除重复 envelope，保留正文、准确基线引用、行窗、分页和未检查范围；普通确定缺失保准确路径及 `exists:false`，不造正文或基线。[child Source 呈现](model-result-presentation.ts)依据原持久 child 配置和执行身份，前置未核验状态、范围与实际原文预览，再给出完整子报告。准确失败的 child 也保此前工具观察、Shell 输出预览及遗漏限制，失败原因使用公开英文说明，不把失败称为此前零效果。未知证据结构保原完整 Source；未覆盖的工作不能被推断为未发生。成功专用 leaf formatter 不处理失败结果；child 呈现并非 leaf formatter。

Windows PowerShell 语法拒绝说明兼容写法，内置文件读取遇到 EACCES 时提示核实文件类型与访问权限，未派发的审批超时保留原回执并提示避免原样重试。

[失败说明](tool-failure-presentation.ts)在原 Tool／call／Session／Run／Store 已核实后，为失败、取消及效果未知标注准确状态；工具拥有的解释使用简洁英文，[固定公开原因表](tool-failure-causes.ts)替代裸码，不用内部执行术语代替原因。未知的非空公开 `ToolResult.content` 作为低信任返回正文保留，不按单词、JSON 或错误码形状删除；没有正文时明确说明未返回错误描述。原业务正文和完整 Artifact 继续保留，不靠正文是散文还是 JSON 猜测是否已经表达失败，也不翻译或删除 stdout／stderr、MCP 业务数据及其他非英文原文。是否未派发只取 Core 的实际派发观察，不信任 leaf 自称未执行；确有未派发证明时明确本次未执行、本次 Tool 作用为零，不能误述为本次效果未知，也不否定此前操作的作用。人工拒绝另核原 human answer，不从裸码猜用户决定；Auto 拒绝核原成功审核的拒绝原因。确认未派发后，反馈保留原理由和建议，提示模型重新核对用户目标、尝试避开被拒效果的授权方案并继续独立工作。建议不授予权限，不能换工具或路径重做被拒操作。完成决策被新用户输入替代时，下一模型明确获知旧决策已过期，须按当前任务重新判断；不据此自动重放原请求。[真实交错回归](../test/isolated/context/store.test.ts)核原取消回执、同一调用与来源及零派发。取消不证明回滚或后台已停，unknown 明确可能已有作用、须核原操作且不得重投。不把任意 details、私有 Error 或 cause 自动加入模型。后台结果 Source 保原来源，已识别的 Shell 与 child 以公开结果呈现，未知结构继续保原完整 JSON；不主动创建新 Model。原存储回执、机器状态、工具／协议版本和准确封存的旧 ModelInput 不改写。[实际 Runtime 回归](../test/isolated/execution/tool-failure-presentation.test.ts)核下一模型、原回执不变、call/source、未派发与已尝试的区分、私有数据和完整错误 Artifact；[失败子结果回归](../test/isolated/business/task/partial-child-failure.test.ts)核此前真实写入、读取及 Shell 诊断仍交给父模型且无重放。

已退役的内置 `read_execution_evidence` 历史模型结果按当前任务、原 Store／Session／Run、执行 ID、状态及完整原结果重新核对，再复用原结果呈现；同名外部 owner 不借用这条能力。识别成功的目录及公开结果呈现不重复内部执行 envelope，不改变原 evidence Tool 的持久结果或原操作；不匹配的投影形状保原结果，实际正文完整性错误继续失败。原 Shell 输出内合法业务 `job` 等字段保持字节，不能按关键词清理。[旧结果兼容回归](../test/isolated/execution/evidence-public-feedback.test.ts)覆盖准确原 Job／Tool、失败17、Unicode 两流、错误任务范围及同名外部 owner，以及压缩后完整、缺失、损坏和读取中取消的正文、未知子证据和外部业务字段保真，原操作只执行一次。

呈现在 [Runtime.modelMessages](runtime.ts) 中完成，早于输入封存、预算估算、续写／重试及压缩；只读 Inspector 读取当时封存的真实输入，不用今天的 formatter 改写旧快照。原 Message、ToolResult、Source、Artifact、邮件携带判断及结果接纳保持原内容和身份。没有生产配置开关或按搜索次数注入的提醒。回归见[真实 Runtime 呈现](../test/isolated/execution/model-result-presentation.test.ts)及[子取证](../test/isolated/business/task/child-tool-evidence.test.ts)。

[原停止结果](model-result-presentation.ts)在后续主模型输入封存前复核近期准确内置发起、控制回执和子派发。只有原目标已核实取消，当前工具结果副本才补充 `observed_outcome: cancelled`。在途或无法确认时保留受理回执。原保存结果和旧 Model 输入保持原样，此次复核不等待后台结算或启动额外模型。[停止状态回归](../test/isolated/business/task/collaboration-surface.test.ts)

只读上下文预测对实际进入所选历史的工具结果核原 Run 捕获的呈现版本。目录中未使用工具的动态定义已释放，不阻断普通无工具回复的预测；实际工具结果无法取得准确动态定义，或重建工具正文与已封存输入不一致时，沿原 `context_estimate_unavailable` 返回，不能把原始长 JSON 误报为模型正在使用的短正文；也不为估算重新解析配置或调用模型。[预测回归](../test/isolated/context/result-presentation-estimate.test.ts)覆盖这条边界。

## 请求、派发与历史

1. Loop、内部 `ModelRequest.tools` 和持久工具输入保留规范 ID 与参数。Runtime 冻结注册定义及其模型配置，不按公开名称推断工具身份或权限。
2. [UnifiedExecution.model](execution/index.ts) 为本次准确选中的工具建立公开目录，再把公开名称、参数 schema、说明和已重建的模型历史交给任意 `ModelAdapter.stream`。工具 owner 按公开参数描述用法，Service 只补充实际授权和交付范围。[真实发包回归](../../../apps/service/test/isolated/configuration.test.ts)检查三项文件工具的字段和说明。[系统指导](model-context.ts)让新的调用使用当前目录，按 `target` 和 `dispatch_id` 核对协作。
3. 完整返回的模型调用按本次目录查回原定义，并将公开参数转回内部参数后交给原持久和执行链路。未提供的工具、非法公开参数与转换冲突返回工具失败，不能进入真实效果；不完整流式参数也不能派发。
4. `ToolCall.model` 只记录原公开名称、实际发生改名的字段路径和必要错误码；内部 `ToolCall.name/arguments` 仍保存规范形态。下一轮由 `modelToolCall`／`modelToolMessages` 重建原公开调用，不咨询今天的定义，也不为每条历史复制整份 schema。
5. [Model metadata](model-snapshot.ts) 的 `context.toolSurface` 保存当时完整公开工具声明。[MCP 投影](runtime/session-mcp.ts)将固定入口解码到当步真实工具，历史用 `mcpEnvelope` 恢复模型发送的原始参数。私有 `toolBindingIds` 按相同顺序保存内部 ID，防止相同描述和 Schema 的工具交换公开名称。恢复必须提供成对封存的工具表和绑定，不推测别名、不合成旧 MCP 入口。内部 assembly 仍绑定原 ID/version；[Inspector 只读入口](runtime.ts) 从原请求和封存表面恢复当时模型所见，不拿当前目录补齐旧输入。完整正文、scope、EOF/hash 及原读取资格仍由 [Model body owner](model-body/README.md)核实。

参数校验失败时，Core 保持 `invalid_tool_arguments` 和零派发，在原失败回执的 `details.schemaError` 保存本次选中公开 Schema 的校验位置及说明，例如缺少 `version`。若闭合对象包含额外字段，回执可从该位置的公开声明列出有限的允许字段名，帮助模型定位嵌套参数错误。仅拒绝路径复用纯 Schema 编译缓存，不给成功调用增加一次校验、I/O、模型或等待；不回显实参值、任意对象 key、私有异常或完整 Ajv params。下一模型在 Core 已证实未派发时收到该具体反馈，已派发 leaf 自报的同名详情不加入呈现。原调用和封存输入保持，诊断失败沿原通用拒绝，不代填字段、扩大可调用范围或自动重投。验证见[参数投影](../test/isolated/execution/model-tools.test.ts)、[实际失败回路](../test/isolated/execution/tool-failure-presentation.test.ts)与[缺版本计划](../test/isolated/business/planning.test.ts)。

已注册的内置 `task.spawn` v1 若缺顶层 `message`，且可核实错把它放在额外的 `parameters` 对象中，失败回执给出固定的顶层字段提示。该提示由当前公开 Schema 验证，只供模型纠正后重新调用。

新目录不增加旧名称 alias；已保存模型调用按原 descriptor 还原名称和参数，不用今天的目录重写历史。内部操作身份、文件 `base` 和准确执行引用仍是必需合同；Shell 的新模型输入不含 key，改由原 Tool execution ID 派生，历史显式 key 和封存投影保持可解释；公开名称友好不代表执行去重、文件基线或授权可以省略。

上下文估算和压缩同样使用公开名称、schema 与历史；原实测 token 基线和新增消息必须采用同一种表示，私有 `ToolCall.model` 不计入实际模型输入。持久取舍见[模型工具表面决定](../../../.agents/notes/implemented/architecture/2026-10-18-model-tool-presentation.md)。

Shell 当前模型入口以整数 `session_id` 续读或停止，对应原受管 Job。历史短 `shell_id` 仍按保存的调用身份解释，模型回顾旧结果时沿原执行核实状态和输出。宿主从本次停止工具的身份派生取消 Command，保留受理与实际停止的区别。

可信 `RunConfiguration.modelHiddenToolIds` 收窄该 Run 的模型目录。macOS 桌面执行器可用时，新会话从首轮就能直接调用 `browser_execute`。恢复曾按需加载浏览器的会话时，只有原选择、当前来源和定义仍一致才在原目录末尾补入该入口。原子依赖留在宿主，Runtime 继续冻结原定义、来源和派发权限。子任务继承与恢复使用原配置。普通工具实参不能变更此设置。

默认 Service 的主对话沿用首次派发的常驻工具列表和顺序。文件、命令和会话协作等常用工具直接公开。允许发现时，工作树、图片生成、可视化、插件和远端工具按需加载。[工具检索](runtime/tool-discovery.ts)先按来源与名称过滤，再用 BM25 对名称、说明与参数名排序，保留完整别名和部分关键词匹配。工具检索每页默认 5 项，最多 20 项。准确工具名优先，弱相关的单词重合不会挤入高相关的多词结果。翻页使用同一筛选条件和原 `next_cursor`，本页命中项优先保留。找不到服务和重名分别返回 `source_not_found` 和 `ambiguous_source`，两者均不派发。匹配回执提供名称、简短说明和下一步指引。成功命中的延迟工具在下一步按当前绑定、版本和参数结构追加，本地与远端两组各保留最多 20 个，预算核算使用同一目录。触发淘汰的搜索回执用 `no_longer_loaded` 列出退出的函数名、原用途和重查参数，提示按准确名称重新搜索，保存的原回执不变。模型按实际声明直接调用普通工具。连接、资源读取和提示词获取沿用各自的授权判定。旧会话的 `search_mcp`、`call_mcp` 历史仍按原绑定重建。已冻结的 MCP 入口允许跨轮更新来源，首轮不保存后续发现的上限。执行时按当前目录解码并核对首轮的公开定义、内部定义和所属扩展，失配时返回 `tool_not_available`。单独的摘要和审批请求保留各自的目录。工作区失效时，[会话前缀](runtime/session-prefix.ts)临时保留首份清单与本步实际绑定中名称、定义及归属均匹配的工具，保持原顺序。预算和模型请求使用同一筛选，目录恢复后沿用首份绑定。普通配置停用不会改写清单。子任务容量变化和已发送停止回执的后续确认均追加，保留原有消息。

当前 Task 冷恢复逐字核验原 Model 的完整工具目录、能力快照、指纹和 Source，不转换升级前的旧工具声明。说明、schema 或版本变化不能凭同名工具通过恢复；原输入和已完成历史继续按保存的 descriptor 读取，不改写为当前目录。[当前版本冷恢复回归](../test/isolated/recovery/child-message-resume.test.ts)核原审批和唯一效果，以及目录与快照漂移拒绝。

## 字段转换规则

`snakeCase:true` 只转换 JSON Schema 明确声明的 `properties`，并同步该节点的 `required`；组合分支按本次实际实参选择，仅保留激活且存在的字段规则。`parameterNames` 使用内部字段点路径指定公开 key，例如 `offset → start_line`、`limit → max_lines`，数组元素配置路径用 `*`，实际调用记录具体元素索引，避免改变 opaque 兄弟元素。记录的路径是输入字段位置，不是对象内容的搜索替换。

`legacyParameters` 从新模型的工具列表隐藏曾公开的顶层参数，解码时按原约束校验。它不允许使用从未公开的内部参数。`omitParameters` 按内部顶层字段名收窄公开入口，`requiredParameters` 将已声明且未移除的顶层字段设为公开必填，不能添加不存在的字段。它们只约束本次模型 schema，合法输入最终仍转回原定义校验；当前六个协作工具使用各自的闭合 schema。

没有声明属性的任意 JSON 保持原样，包括 Task 的 `input`、prompt 的 `arguments`、远端 MCP schema 和 schema/default 等数据。模型投影不递归猜测业务 key，也不修改 JSON Schema 关键字。需要字段改名的 schema 若包含无法支持的 `$ref`，明确拒绝，不能只改表面或偷偷放宽校验。

`anyOf` 多个匹配分支产生不同字段映射时，该调用明确失败；`if/not` 谓词内的 `properties` 自身需要改名时，装配明确拒绝。只含 `required` 的条件和名称不变的 `kind` 判别仍支持。每份实际变换的 schema 独立校验，纯名称投影不重复编译远端 MCP schema，不合并不同工具的 `$id` 空间。

[model-schema.ts](model-schema.ts)仅按完整 JSON 内容复用模型参数投影与分支匹配的 Ajv 编译结果；每个 schema 仍有独立 registry 和私有副本，同 `$id` 的不同正文及本地 `$ref` 不混用。缓存按 LRU 最多128项，键串 UTF-8 合计1MiB、单键64KiB；超出接纳预算、非纯 JSON／访问器等情况保原完整编译路径，不拒绝工具。实际调用只消费本次同步校验结果，不缓存参数、字段映射、权限或文件事实。新 Run 的 schema 改动产生新键，旧 caller 修改 schema 不能污染复用结果。[缓存回归](../test/isolated/execution/model-schema.test.ts)核内容复用、引用隔离、修改、数量／键字节淘汰与非缓存路径；[参数投影](../test/isolated/execution/model-tools.test.ts)和[分支回归](../test/isolated/execution/model-tools-branches.test.ts)继续拥有目录、碰撞和 opaque JSON 语义。

[共享缓存原语](schema-cache.ts)只复用纯 JSON 内容键和上述 LRU 预算；Model 仍按内容读取新键，并以 `allErrors:false` 使用独立 registry。Tool／Extension 输入校验另由 `InputSchemaCompiler` 保持 `allErrors:true`：先以弱对象身份复用原 validator，只有所有对象与数组均冻结、无 `$id`／任意引用／`$schema`／锚点的匿名 JSON Schema 才按准确 `JSON.stringify`（保属性顺序）复用独立编译器。未冻结任一节点、布尔 Schema、注册／引用或不可缓存内容继续使用原共享 Ajv，保留 const／enum 对原对象的引用、跨定义引用和原编译错误；不按 Tool ID／version 合并。LRU 淘汰断开独立编译器的强引用，仍存活的 Schema 对象经 WeakMap 保留原 validator；不缓存实参或权限事实。[输入校验回归](../test/isolated/execution/schema-cache.test.ts)覆盖这两类身份、引用与错误边界、数量／键字节淘汰，以及实际 Runtime 封存后的 Shell Tool／Job Schema 资格。

显式公开名称须为最多 64 字符的 lowercase snake_case 标识。一次准确目录中的名称碰撞、同一对象的字段碰撞和不存在的显式字段路径均拒绝；`hidden:true` 只从模型声明目录移除，内部注册和可信调用资格仍由原合同核实，不通过隐藏授予额外权限。

同一对象跨 `allOf` 的字段声明按来源及替代分支选择核对，碰撞检测不依赖分支遍历顺序，也不枚举组合；互斥分支可分别使用可逆映射。只有名称变化的 MCP/自定义工具直接深拷贝原 schema，不遍历或重编译远端字段，合法空字段和 opaque JSON 保持。

## 当前公开名称

| 负责模块／内部工具 | 模型工具名称 | 主要字段选择 |
| --- | --- | --- |
| `files.read` | `read_file` | `path,offset?,limit?`。UTF-8 源码和工程文本按行读取，起始行从 1 开始。文档和表格走受管 Shell |
| `files.write/edit` | `write_file`、`edit_file` | `path,content` 或 `path,old_string,new_string,replace_all?`。宿主从本次封存请求选用准确同路径基线 |
| `shell.execute/read/stop` | `exec_command`、`poll_command`、`terminate_session` | 启动使用 `cmd,workdir?,background?,wait_ms?,max_output_tokens?,description?,network?`。启用图形能力的 macOS 桌面宿主用 `gui` 接收供审批展示的应用名称（如 `gui:Electron`），原 `cmd` 每次按当前权限模式单独审核或审批。续读和停止用整数 `session_id`，续读可指定 `wait_ms` 和输出上限 |
| 普通问题、网页 | `ask_user`、`web_fetch` | 问题保留闭合 `{questions}`；网页使用 `max_chars/timeout_ms` |
| `task.spawn/follow_up/message/interrupt` | `spawn_agent`、`follow_up_agent`、`send_agent_message`、`interrupt_agent` | `spawn_agent(task_name,message,agent_type?)`。后续用 `target` 指定协作者，发消息和续派使用 `message`。子 Agent 发信省略 `target` 时由运行时核验并投递给直接父级，兼容显式 `parent` |
| `task.events` | `wait_agent` | 仅在原目录开放的父轮使用。`{}` 等待该轮原派发，`{dispatch_ids}` 等待指定派发，`{timeout_ms}` 有限观察父邮箱 |
| `task.list` | `list_agents` | `list_agents()` 返回直接子 Agent 的名称、稳定 `target` 和当前状态，每个子 Agent 一行 |
| `planning.write/review/update` | `write_plan`、`request_plan_review`、`update_plan_progress` | 进度 Tool 由 owner 绑定本次 Run；模型使用已保存回执或运行时提供的准确计划和进度引用，宿主核对原版本、摘要与进度修订 |
| `browser.execute` | `browser_execute` | 隔离脚本使用 `code` 和可选的 `description`；大结果使用原回执 `resultRef`、`offset` 分页，不重放动作。桌面浏览器操作只使用这个常驻入口。 |
| `skills.search` | `search_tools` 的 `type=skill` 分支，技能单独开放时用 `search_skills` | 可选 `query`、`limit`、`cursor`，只返回已选且可用的外部技能摘要。统一入口用 `skill_guides` 标识结果，另列当前仍待加载的内置函数名，提示切回工具搜索时不沿用技能游标和页长。 |
| `skills.load` | `load_skill` | `id → skill_id`，版本由宿主选定并核验。资料统一由 `read_file` 读取。 |
| 统一工具发现 | `search_tools` | `query` 按用途排序，`name` 精确选择，`source` 筛选 builtin、mcp 或 plugin。 `type` 默认 tool，另支持 source、resource、prompt。对资源或提示词目录按 connection_ref 定位，先绑定原位置再过滤结果。 |
| MCP 资源和提示词 | `call_tool` | 必须指定 `type` 为 resource 或 prompt。将原 resource_ref 或 prompt_ref 放入 name，只有提示词接受字符串参数。 |
| Worktree | `git_worktree` | 模型只公开 `create`（成功后进入）和 `exit`（返回且不删除）；内部回执与原恢复动作保持 |
| 动态 MCP Tool | 直接调用 | 函数名使用实际声明的 `mcp_<server>_<remote>_<hash8>`，按声明直接传递远端业务参数。 来源和远端名称清理、转小写并限制片段长度，摘要绑定完整原身份；原远端 schema 与 RPC 名称/参数完全保留 |

Shell 的可选 `description` 用于展示，浏览器和技能工具根据实际操作生成界面标签。远端 MCP 与自定义工具保留各自业务参数。

文件、Shell、Task 和 MCP 的完整参数、输出与生命周期分别归各 leaf README；本表不是另一份执行 schema。目录查看、文件查找与正文搜索由 Shell 完成，搜索使用内置 rg；原三个文件检索模型工具和五个验证工具已删除，历史记录不会重新开放它们。MCP 搜索范围不因改名扩大。

Files 的目录与检索 API 仍服务客户端文件候选等内部读取，不注册为模型工具。read_file 的结果呈现、完整正文和分页归 [Files owner](tools/files/README.md)。spawn_agent 的默认角色及可选 agent_type 说明取实际注册角色，不从名称猜能力；当前目录和封存表面分别表达现在与当时事实。Shell 本地引用缺失由 [Shell leaf](tools/shell.README.md)返回有限失败，不改变派发状态或未知效果。

## 工具选择与职责

普通宿主的实际默认目录来自 [Service defaults](../../../apps/service/src/configuration-defaults.ts)。默认选择 Files 读写、图片读取、问题、网页及可用的协作工具。内置 Task 注册六项，常规 Service 新父轮隐藏 `wait_agent`，默认五项对父模型可见。Shell、Git 工作树和两个 Skill 读取入口按宿主能力选择。`read_file/write_file/edit_file` 都支持准确的普通工作区外路径：请求批准模式取得本次人工批准，Auto 按实际审核结果，Full 按有效权限执行；父子限制与受保护资源不因此放宽。macOS 桌面只公开 `browser_execute`，内部操作按原来源核验。最小嵌入配置仍只默认提供问题工具。名称表同时列可选能力，不是每次 Run 的固定清单；Planning、Skill 和 MCP 仍按配置、能力及权限选择。旧 Task 工具和专用 required-result 机制已删除，不保留模型调用入口；上文已保存的证据结果只保历史读取。

工具按独立操作及可观察结果划分，不把模型填写的结论包装成事实来源。研究状态工具及其 records/context、权限例外和导出入口已撤回。计划工具管理步骤、批准和版本；专用验证工具已移除，检查通过普通 Shell 执行并如实报告。

`list_agents` 只在最近结果属于当前派发时附上结果状态。内部记录保留最近结果的派发引用，完整报告经独立结果来源投递。已封存开放 `wait_agent` 的父轮仍沿原回执推进邮箱观察位置。工具适用范围归 [Task owner](extensions/task/README.md#完成通知与观察)。

## 验证边界

验证应捕获实际 Adapter 收到的公开名称/schema，发出公开调用后核对真实内部定义和准确参数，再核下一轮历史与 Inspector。当时定义变化、同名碰撞、非法字段、opaque JSON、大正文及拒权零效果分别验证，不能只比较两份同源 schema。

验收入口包括[真实 Runtime 与上下文基线](../test/isolated/execution/model-tools.test.ts)、[组合分支](../test/isolated/execution/model-tools-branches.test.ts)、[真实 Service 读改与审批](../../../apps/service/test/isolated/configuration.test.ts)、[模型快照](../test/isolated/model-snapshot/metadata.test.ts)、[Inspector](../test/isolated/model-input/inspector.test.ts)、[MCP 实际调用](../test/isolated/mcp/mcp.test.ts)、[MCP 搜索](../test/isolated/mcp/interactive-discovery.test.ts)与 [资源模型提示](../test/isolated/mcp/resource-model-source.test.ts)。其中 CamelCase MCP 用例通过真实 stdio 核公开名小写、原 schema 的 `projectId` 和 RPC 的原远端名称/参数保持；其他受影响固定模型 fixture 使用当前公开合同，旧内部名调用不是兼容资格。

[真实模型工具测试](../../../tests/e2e/live/model/README.md)另以显式门禁调用现有默认模型，使用合成工作区验证文件读改写、公开历史和单子任务的准确等待/结果。它不进入默认测试发现；运行次数、超时、凭据和报告边界归该入口。固定模型与本机 HTTP 的通过不能替代真实 Provider 结果，真实单模型通过也不外推其他模型。

Skill Workflow 的六个工具和专用外部文件三个工具已移除定义及宿主装配；旧名称没有 alias。`read_file` 的外部读取由 [external-file-reads](tools/external-file-reads.ts) 在同一定义下核准确授权与原生身份，不做外部项目指令发现；普通外部修改由[外部文件适配器](tools/full-access-files.ts)复用 `write_file/edit_file`，在请求批准、Auto 和 Full 三种模式下分别取得准确人工批准、自动审核或有效直接授权；适配器的历史名称不代表 Full-only 限制。Files 不接受 Shell 的权限申请字段，读取基线也不授予后续修改权。

模型元数据可用 `model.inputSchema` 声明内部字段到当前模型的闭合输入形态。表面先核公开输入，Core 仍核准确 Tool 的内部输入。文件写入和技能去重从本次封存 Model 请求中验证真实原回执，原权限、尝试与恢复归各执行 owner。

对声明 legacyParameters 的 Shell，解码依据内部 schema 和相同的字段投影，发布依据公开 schema。隐藏字段在条件谓词中的必填约束仍然有效，避免误拒绝后台调用。顶层 network 可选，旧 access 和 filesystem 仅参与解码，宿主内部继续核对路径与服务边界。
