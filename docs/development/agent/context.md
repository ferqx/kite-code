# 上下文管理

[机制地图](../agent-mechanisms.md) · [设计取舍](decisions.md#上下文与恢复) · [精简判断](simplification.md#上下文管理)

会话保存了哪些事实、当前轮激活了哪些来源、这次实际发送了哪些内容，是三个不同的问题。

排查材料缺失时，先确认[选中的消息及来源](#一次请求如何组装)，再核对[指令预算](#压缩如何识别裁剪后的指令)与[压缩覆盖范围](#上下文压缩)。必要时查原模型输入正文。

## 一次请求如何组装

```text
接收新输入、邮件和 Job 结果 → 选择当前模型与可用能力
                          ↓
             选择历史、摘要和配对的工具结果
                          ↓
             捕获指令、知识、扩展与运行状态
                          ↓
             组装消息，和上次实际发送的前缀对齐
                          ↓
        预估窗口 → 必要时缩短工具历史或生成摘要
                          ↓
             核对最终消息、工具声明和请求容量 → 发送
```

[请求装配](../../../packages/agent/src/runtime/execute-run.ts)从 Store 选择历史，界面上的消息列表不能直接还原模型请求。下面是常规新会话的逻辑顺序，具体服务商还会按接口转换。

| 请求中的材料 | 进入方式 | 易混淆的地方 |
| --- | --- | --- |
| 系统段 | 可信宿主提供 Kite 基础指令、适用的内置技能目录等 | 默认会话沿用首次实际派发的系统段。不能从一次局部文件检查生成初始快照 |
| 指令文件 | 在系统段后按作用域排列，作为用户级材料交给模型 | 桌面「系统提示词」是用量分组，也统计项目指令、计划和运行状态，不能据此推断消息角色 |
| 动态材料 | 已加载的技能、资源、环境、计划、子任务角色等按本次选择加入 | 扩展贡献被限定在自己的命名空间并按用户级材料处理。内部字段 `after_history` 也不能直接当作最终顺序 |
| 会话历史 | 原用户输入、选中摘要、模型回答和按调用配对的结果 | 结果完成顺序可能不同于调用顺序。给模型的节选与原持久记录可以不同 |
| 工具声明 | 随请求单独提供名称、说明与参数结构，也占输入窗口 | 可见、可解码、当前获准执行分开判断 |

[基础组装](../../../packages/agent/src/model-context.ts)先排来源再接历史。[续聊前缀](../../../packages/agent/src/runtime/session-prefix.ts)按持久身份对齐已经发送的消息，更新当前指令块，把新增动态材料放在尚未发送的历史之前。发布新摘要或重置窗口时重新对齐。前缀复用不能证明服务商命中了缓存，也不能据此扣减实际输入用量。[前缀测试](../../../packages/agent/test/isolated/context/session-prefix.test.ts)

### 跨 Run 的会话前缀复用

普通新用户轮和子 Agent 自动汇总可以复用已发送的历史前缀。Planning 从当前实际 Run 和批准记录贡献用户级 `<runtime-state>` 观察，运行状态槽最多一个。对 `builtin.planning:runtime:<Run ID>` 来源，只有首行和该来源的 Run ID 一致时，投影才用固定的 `run: current host-bound Run` 代替首行。若只报告关闭状态及标准说明，模型收到的块仅保留 `plan_requirement: {"status":"disabled"}`。其他计划状态和额外观察正常呈现。[状态投影](../../../packages/agent/src/model-context.ts) · [Planning 来源](../../../packages/agent/src/business/planning/README.md#计划与真实来源)

宿主仍保存原来源、真实 Run ID 和决策依据，工具派发与恢复沿原事实核对。剥离封存前缀时只匹配准确的来源与位置，同文的用户消息仍属于历史。[投影与剥离回归](../../../packages/agent/test/isolated/context/model-context.test.ts) · [位置与缓存取舍](../../../.agents/notes/implemented/architecture/2026-11-14-agent-context-and-completion-delivery.md)

验证实际命中时应对照所用模型、档位、消息前缀和工具目录，保留相邻父请求间隔与期间的子调用，以 Provider 返回的输入和命中量为准。[本机绑定串行复跑和 DeepSeek 对照](../../../tests/e2e/live/model/collaboration-codex-native-cases.md#同一自动汇总场景的串行复跑)

## 用户指令

以首次操作 `src/ui/main.ts` 为例。个人目录和实际项目根先提供基础规则。Kite 按目标路径发现 `src/`、`src/ui/` 的规则，不递归扫描整个项目，也不从聊天、搜索命中或任意 Shell 脚本猜测目标。

| 事件 | 规则何时生效 |
| --- | --- |
| 读取文件 | 实际派发后激活目录规则，下一次模型决策可见。参数不合法、被拒绝或派发前取消不会激活 |
| 首次直接编辑、写入或指定 Shell 工作目录 | 获准后发现尚未呈现的新规则，先让旧决定失效，再把规则交给模型。新决定仍需正常准入 |
| 下一轮独立任务 | 沿用会话已读快照，子目录由新一轮按需激活。之前访问过某目录，不会让它的规则自动覆盖其他工作 |
| 会话中修改或新建规则文件 | 已检查目录沿用首次结果，包括当时没有文件的情况。尚未检查的目录首次访问才读。要采用已检查目录的新内容，需新建会话 |
| 子任务、分叉、重开 | 子任务继承已有快照并自行激活。分叉只继承分叉点已知的部分。恢复依据已保存来源和回执，不用今天的磁盘状态改写当时的决定 |

当前明确要求优先，更接近目标的目录规则优先于上层，项目优先于个人，同目录 `AGENTS.md` 优先于 `CLAUDE.md`。默认每文件最多自动读前 64 KiB，保留完整 UTF-8 字符。所有指令文件合计按模型窗口的 10% 分配，最多 16,384 Token，未知窗口按 16,384 处理。超限优先保留具体目录规则，截断或省略会提示。**已激活不等于全文送达。**

[产品规则](../../handbook/features/models-and-configuration.md) · [来源快照](../../../apps/service/src/instruction-sources.ts) · [派发前发现](../../../packages/agent/src/execution/dispatch/core.ts) · [配对服务及分叉测试](../../../apps/service/test/isolated/assembly-http.test.ts)

## Skills / MCP

1. **发现。** 技能目录提供名称与摘要，项目、个人、插件或 MCP 技能可按需查找。动态 MCP 工具按搜索结果披露。[工具声明映射](../../../packages/agent/src/model-tools.README.md)负责模型可见名称与参数。
2. **加载。** 成功读取后，已选 Skill 正文或资源才成为知识材料。相同正文同时存在于来源和原工具结果时，可把请求中的工具正文缩为带归属的引用。相同资源也可由原回执承载。原始结果仍保留。[正文去重测试](../../../packages/agent/test/isolated/context/model-context.test.ts)
3. **调用。** 原固定工具表、当前可用能力和已披露的动态工具共同约束请求。工作区短暂不可用时可以缩减可用工具。遇到过期的远端定义要核对原服务、目录代次和声明，不能自动换一条连接执行。发现与加载均不授予权限。

[Service 捕获技能正文](../../../apps/service/src/assembly.ts)时，已保留的正文沿用原回执。需要重新读取的技能先按 ID 去重并排序，再按本次选择逐项读取。同一 ID 在一次捕获中最多读一次，下一次捕获仍可读取最新内容。原来每次捕获新建的正文缓存没有第二次命中机会，已移除。拒绝判断发生在去重前，重复记录仍可复用该判断。[重复读取对照](../../../apps/service/test/isolated/assembly.test.ts) · [读取清理失败](../../../apps/service/test/isolated/knowledge-cleanup-ownership.test.ts)

同一请求内正文只出现一次、后续请求沿用相同前缀、服务商对重复输入计费，是三个独立问题。要核对某次读取是否真的重复发送，应比较该请求里来源正文、对应工具回执和最终参数。[技能跨压缩测试](../../../apps/service/test/isolated/skill-context-compression.test.ts)

## 上下文压缩

| 机制 | 什么时候使用 | 是否需要摘要模型 |
| --- | --- | --- |
| [大结果节选](../../../packages/agent/src/context-estimate.ts) | 所选消息超过输入限制时，对特别大的回执和最新一批结果按预算保留内容 | 否 |
| [重复工具历史精简](../../../packages/agent/src/runtime/tool-history-optimization.ts) | 自动压缩前，尝试缩短可核实的重复文件读取或日志。保留近期调用及引用依据，收益满足条件才采用 | 否 |
| [历史摘要](../../../packages/agent/src/runtime/compression.ts) | 自动策略选中可压缩历史，或用户手动压缩。新摘要通过验证和发布后才改变所选历史 | 默认需要 |
| [重置窗口](../../../packages/agent/src/runtime/compression.ts) | 核实可以安全展开旧历史后，切回原历史 | 不调用摘要模型，不重做工具操作 |

默认自动策略以窗口的 80% 为初始阈值，可配置，并受可用输入容量限制。估算还考虑安全余量，因此界面占比未达到 80% 也可能触发。超过阈值只是开始判断。固定材料过大、缺少可压缩历史或摘要收益不足时，仍要判断原请求能否发送。[压缩策略](../../../apps/service/src/compression-configuration.ts)

[覆盖范围](../../../packages/agent/src/compression-window.ts)区分已概括历史与保留的近期消息。有效原用户输入、引导、父级委派及必要回执按对应规则保留。摘要请求不额外注入用户级指令文件，后续业务请求从独立快照重新组装它们。取消、输入变化或摘要验收失败不能让半份摘要生效。旧输入仍容得下时可以沿用，否则要报告容量或恢复失败。[自动压缩测试](../../../apps/service/test/isolated/compression-automatic-configuration.test.ts)

同一获批 Run 采用摘要后，Planning 依当前修订、步骤状态和真实执行回执贡献独立来源。摘要仍只覆盖对话历史，原批准、进度和执行证据沿各自记录核对。涉及新副作用的调用仍须在派发时核实计划进度已按原请求或其他有效证据呈现。[计划进度核验](../../../packages/agent/src/business/planning/README.md#计划与真实来源)

**压缩。** [自动压缩](../../../packages/agent/src/runtime/compression.ts)接续时只给未变化的原窗口让出一次普通决策机会。用实际选入历史的消息序号判断有无新内容，恢复命令本身不算新消息。[强杀回归](../../../packages/agent/test/isolated/recovery/run-resume-repeated-runtime.test.ts)核对新工具结果可以重新触发摘要。原窗口已确认超限且无可用减量结果时仍按原超限结束。

## 大内容处理

[Artifact](../../../packages/agent/src/artifacts.ts)可保存原件，模型当前看到的可能只是节选、引用、分页或图像观察结果。图片已有发送回执只证明交付过，不能证明模型正确理解了每个像素。压缩时需要区分已经交付和仍待观察的图片。

看 Token 用量时区分[三个数字](../../../packages/agent/src/context-estimate.README.md)。累计用量统计历次执行，最近输入取服务商实际报告，下一次输入是预测。模型路由、消息、工具和顺序符合条件时可以用实测输入加增量估算。改写、删除、重排或换模型后可能需要重新估算。压缩产生的摘要请求本身也有成本。

## 哪些变化会让模型重新决定

[模型派发前](../../../packages/agent/src/runtime/execute-run.ts)核对输入代次、能力和来源。工具还需加上自己的准确目标与参数。受信任的独立读取可以发现新目录规则并留给下一次模型，不必一律取消整批。已使用的关键来源发生变化则可能让尚未派发的旧调用退出。已派发项仍按原事实结算。[批次测试](../../../packages/agent/test/isolated/context/tool-batch-freshness.test.ts)

[来源请求日志](../../../packages/agent/src/source-request-journal.ts)记录恢复时应核对哪些请求。若未派发的原模型请求因符合条件的来源变动失效，可以在原轮准备替代请求。已派发决定仍保留当时的输入。[替换前后中断测试](../../../packages/agent/test/isolated/recovery/run-resume-repeated-runtime.test.ts)核对替代请求只派发一次。它与模型收到的消息、磁盘上的当前文件各有不同用途。恢复检查原身份、顺序和引用，防止缺失依据时重放旧操作。[长任务测试](../../../apps/service/test/isolated/long-run-sources.test.ts)覆盖 257 次不同文件读取和冷历史核对。

## 压缩如何识别裁剪后的指令

**组装和压缩使用同一份冻结模型配置、同一个指令预算算法。** [默认压缩器](../../../apps/service/src/compression-configuration.ts)用本次模型 ID 和 Run 配置调用[指令预算函数](../../../packages/agent/src/context-estimate.ts)。没有单独指定模型 ID 时沿用 Run 记录的模型。压缩触发阈值只决定何时评估，不决定指令裁剪长度。

以 32,000 Token 窗口、7,000 个汉字的项目指令和一条真实用户消息为例。指令预算为 3,200，组装后的作用域说明、裁剪文件和用户消息都使用 `user` 角色。旧策略按默认的 16,384 还原前缀，把三条都当作历史。现在[前缀匹配](../../../packages/agent/src/model-context.ts)只剥离前两条。这里修正的是摘要准备和计数，不能据此推断过去多调用了模型。

| 环节 | 本例应得到的结果 |
| --- | --- |
| 自动判断 | 即使测量值达到阈值，唯一的用户输入需要保留时也没有可缩历史。原请求容得下就继续，已确认溢出则报告空间不足 |
| 手动或自动准备 | 一条用户消息不足以单独准备摘要。后来新增的真实消息即使与文件同文、同来源 ID，也仍计入历史 |
| 摘要替换计数 | 优先使用 Core 已算好的替换消息。独立估算时计入实际指令前缀、保留消息和摘要，避免漏算固定开销 |

同一次自动判断只还原一次历史。[默认压缩回归](../../../apps/service/test/isolated/compression-window.test.ts)核对以上三处，[预算与身份测试](../../../packages/agent/test/isolated/context/model-context.test.ts)覆盖主子轮窗口、旧完整指令块和真实消息。摘要覆盖范围仍由 Core 确定。

## 容量检查与最终授权

[容量检查](../../../packages/agent/src/execution/dispatch/model.ts)与[最终授权](../../../packages/agent/src/execution/dispatch/core.ts)之间有权限判断和模型槽等待。此前的 17 MiB 隔离测量中，同一请求两次各读取 17,827,617 字节。在打开前复制内联输入或封存描述。[外置正文](../../../packages/agent/src/runtime/model-storage.ts)重新核验并解码后直接交给授权，不再对整份请求做一次 JSON 序列化和解析。保留等待后对原引用、字节和完整性的核验。最终授权回调修改输入不能改变发送或持久化的请求。[隔离与损坏回归](../../../packages/agent/test/isolated/model-body/model-body.test.ts)。
