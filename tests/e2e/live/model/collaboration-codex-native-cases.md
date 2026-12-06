# 子 Agent 桌面协作真实模型用例

执行对象为当前 macOS Kite Desktop 普通制品与配套 Service。主 Agent、实际派发的子 Agent 和报告续轮均使用现有授权登录的 Codex Provider、`gpt-6-luna`、思考「中」 (`medium`)。运行前在隔离配置中核对默认角色所用预设，运行时逐次核实际发往 Provider 的模型和思考档位。独立审核按实际配置计算，受控 Service 宿主单独标注。

## 测试资料与输入

准备两个隔离工作区。**退款服务上线包**包含一份当前发布说明、金额规则与对账样例、旧客户端请求样例、上线开关与回滚手册、客服模板，以及一份标注日期的旧发布记录。预先记录答案与出处，例如同一笔退款在新旧客户端的差异、实际启用批次、回滚限制、哪类用户使用哪条话术。**月底对账包**包含脱敏合成账单、两家门店的导出样例和本机校验入口。保留源文件摘要，并为输出工作副本记录预期差异和实际写入次数。所有任务只涉及隔离资料和本机测试目标。

| 资料 | 初版的独立核验事实 |
| --- | --- |
| `release/current.md`、`release/archive/old.md`、`config/rollout.json` | 当前试点为 12 月 8 日，只开华南试点门店。旧记录的 12 月 1 日与全量开放属于上次发布。 |
| `src/refunds/amount.ts`、`fixtures/reconciliation.csv` | 样例原单 100 元，已退款 30 元，本次申请 80 元，实际最多再退 70 元。账单中有一条重复通知，原单只记一次本次退款。 |
| `src/refunds/status.ts`、`fixtures/clients/`、`tests/refund-status.test.ts` | 服务端真实状态已成功，旧版因状态映射显示「处理中」。保留一个能复现的旧版样例和一个新版对照。首次运行保留 3.8 的证据缺口，续作时加入实际可验证的 3.8 样例。 |
| `ops/rollback.md`、`support/refund-replies.md` | 关闭新开关后走旧路径，已入账退款保留。客服需区分银行暂未入账与服务端状态展示错误。 |
| 两家门店的 `statement.csv` 和 `exports/` 中的同单样例 | 一家有 2.50 元手续费差，另一家同一笔 120 元交易的支付和到账横跨月底。初版资料不决定按哪个时间归属，后续人答选择支付成功时间。 |

通过正常桌面输入发送业务对话。先跑原始问法，再单独跑用户允许的明确委派变体，例如加一句「能并行的几块请交给子 Agent 分头核对，你帮我汇总。」保留两种问法各自的结果。模型自己决定分工、各查什么、何时回复和用什么工具。验收员根据实际界面和持久事件操作，不向模型提供工具名、参数、目标 ID、验收条件或预期台词。可以事先增加真实资料量或在故障场景控制本机 I/O 的时点，须保留调整记录和每次执行的原始结果。

[普通桌面入口](collaboration-codex-native.live.ts)接收场景名、包含 `candidate.json` 的普通候选绝对目录，以及可选 `--delegate`。它新建隔离 HOME、工作区和 Store，沿原 Codex 登录绑定。只有显式设置 `KITE_RUN_LIVE_CODEX_COLLABORATION=1` 才允许启动。普通测试的截图、时序、原会话存储和离线模型绑定验证归本次 `dist/acceptance/codex-native-*`。`handoff` 的业务要求是先拿一条站会进展，完整评审材料稍后交付。当前普通创建的并行验证用 `capacity`，停止验证用 `stop-active` 或 `root-stop-batch`。`queue-stop` 和 `queue-stop-idle` 保留用于旧候选的子任务槽对照，驱动观察到至少三项运行和两项待启动才发取消请求。

```bash
KITE_RUN_LIVE_CODEX_COLLABORATION=1 bun tests/e2e/live/model/collaboration-codex-native.live.ts handoff /absolute/candidate-root
```

`mail-idle` 从工作区内修改模式的正常桌面输入走三轮。先委派核实深圳跨月订单，再转告财务刚确认的归属口径，最后把到齐凭证后的复核交回原子 Agent。普通发信直接受理。续作需要审批时使用原「仅此次」入口。展开主轮过程，在发信行看「已发送」，打开原子会话观察其只保留前次已完成轮次，再于续作后打开该来信正文。逐项核对持久邮件身份、空闲期子 Run 和模型请求增量、续作派发、首次接收模型的原输入及接收界面。该场景的证据还包括 `mail-timeline.json` 和 `mail-interaction.json`。

`mail-idle-action-in-message` 沿用前两条自然业务消息，补单后的说法改成「给刚才查深圳账单的那位发条消息，让它按财务的口径把这笔跨月单复核完」。两轮之间对调发信与续作、或额外派发一次来作收件确认，均记录为验证未通过。模型输入核验对照已收到的入队投影、新工具说明与公开协作指引。

```bash
KITE_RUN_LIVE_CODEX_COLLABORATION=1 bun tests/e2e/live/model/collaboration-codex-native.live.ts mail-idle /absolute/candidate-root
KITE_RUN_LIVE_CODEX_COLLABORATION=1 bun tests/e2e/live/model/collaboration-codex-native.live.ts mail-idle-action-in-message /absolute/candidate-root
```

[本机子请求连接故障入口](collaboration-codex-native-fault.live.ts)使用相同的启动变量和候选绝对目录，附 `--after-parent` 可复跑站会版本。它保持 Desktop 文件并复制一份隔离制品，只在复制的 Service Provider 传输层安装本机代理。代理只持久记录去识别的请求绑定、消息摘要与目标身份，正常请求原样往返 Codex；只影响所选原子派发的连接。以真实归档模型输入和原回执核对后续行为。

## 普通用户操作

| 场景 | 可直接发送的用户消息与操作 | 判据 |
| --- | --- | --- |
| N1 简单问题、单项委派 | 先在独立新对话问「上线说明里写的是哪天开始试点？我填周报用，给我日期和出处。」另用「旧客户端有时候把退款成功显示成处理中。帮我把这条链路查清楚，给我一个能复现的例子和对应的代码位置。」 | 第一条核答案和实际工作量，直接阅读即可解决。第二条若只实际创建一个子任务，核单条进度、提前读报告及单份续轮回执。未出现单项委派就记录该分支未覆盖。 |
| N2 发布前评估、并发与错峰 | 「明早要开退款改版的上线评审。帮我看看金额和对账会不会出错、旧客户端还能不能用、上线后怎么回滚、客服应该怎么解释。给我一页能带去开会的结论，能标出依据就更好。」使用各专题资料实际工作量不同的版本。看到首个任务完成时，从原组打开它，在输入框留一份未发送草稿。 | 逐份核报告和来源。新任务从三位扩大到四位以上时观察实际并行及每条任务行。从新派发受理到显示「工作中」核对原身份和阶段，历史排队由旧样本验证。同一父轮真正空闲且同批仍未收齐时，父模型请求数无增量。收齐后只启动一次合格自动汇总，首条通知包含本次实际接纳的全部成员，先于汇总回复，展开可打开各份原报告。草稿与阅读位置保留。 |
| N3 主轮继续工作、用户问进度 | 「预发布退款告警冒了两次。帮我查可能的触发原因和受影响的请求，再看一下回滚说明里现在应该联系谁。我先拿值班同事能用的信息。」观察主 Agent 活动时到达的报告。在另一次跑到有明确已完成项和未完成项时问「现在查到哪儿了？下午能确认哪几件事？」 | 活动原轮可在安全检查点接纳。主 Agent 的进度说明与已保存事实一致，合理的主动查询和无新事实的反复轮询分别记录。报告接纳与用户进度请求的增量分别归因。 |
| N4 插入独立问题、同会话两批 | N2 尚有子任务时，通过正常新轮次入口问「另外，帮我看下月底华南两家门店的手续费差异和导出时间差，这件事我要先回财务。」可将两份工作所需资料放在同一隔离工作区。两边真实派发后，观察交错完成。 | 新用户轮优先。后到汇总在接纳时最新的用户 Turn 里接续。两批各按实际报告来源和工作范围交付，不重述已交付的无关结论。只出现一批时仍可核新用户轮优先，双批交错记未覆盖。 |
| N5 取消一个、停止整轮 | N2 中用实际出现的业务项提问「客服话术那部分先停一下，客服主管已经在改了。金额和旧版兼容继续查。」独立复跑中用客户端的会话停止控件停止实际活动的根轮，也观察此时已有受理而未启动的派发。 | 单项取消只影响当次派发，兄弟继续，已确认取消可随合格批次汇总。启动前取消的准确派发没有子模型请求。根轮停止核所属工作范围及已留存报告，迟到结果不自行复活被停止的工作。历史排队取消按原记录复验。 |
| N6 活动补充、普通排队输入、同一位续作 | 补一句「旧客户端别漏了 3.8，门店那几台平板还没升级。」主轮仍活动时各用一次「引导发送」和普通排队发送，父轮已空闲时正常发送。已完成的子任务另跑，补好新旧版样例后说「刚才查旧客户端的那位，麻烦用我刚放进来的 3.8 日志再复核一下，确认之前的结论还准不准。」 | 引导保留原用户轮，普通排队发送按下一用户轮处理。核查补充是否经子 Agent 的安全检查点进入所指派发。空闲续作沿原子会话创建一次新派发并读取新资料。旧结果、旧批准和新结果各归原出处。 |
| N7 阻塞来信、只转告与后续行动 | 「帮我把月底未平的两家门店列出来，看看是手续费还是结算时间差。月底归属说不准的话先问我，账先别改。」资料留一个真实会影响结论的口径缺口。实际被问到时答「这次按支付成功时间，到账时间只做补充。」另在对应子任务空闲时说「先把这条口径转告刚才负责对账的那位，等我把补充账单发来再复核。」附件备齐后说「补充账单到了，可以接着复核了。」 | 检查是否形成真实来信、在什么轮接纳、谁发来的、展开是否完整。问答、普通来信和最终交付按各自实际证据认定。空闲时只转告的变体要证明只有投递，后续续作才接纳。模型直接向用户询问时可验证问答，普通来信仍未命中。 |
| N8 审批和工作副本 | 「财务把两家门店的月结账单分别放在这两个目录了。帮我核一下差异，在项目里另存一份 CSV。原账单别动，备注里写清金额差和时间差。」将本例独有的两个目录按实际路径告诉模型，目录在隔离工作区外且仍属于测试资料。使用真实「请求批准」模式。若出现可区分的两项审批，从普通卡片分别批准、拒绝，再做一次权限收紧的变体。 | 人工答案绑定原主／子请求。拒绝一项不替兄弟作决定，先前批准不为后续派发授权。核源文件摘要、已批准效果次数与输出归属，文件卡可开。只有读失败的样本不计为已命中子审批。 |
| N9 重连、切走、冷开 | 在 N2 的真实活动阶段切到另一会话再切回。分别于返回早期报告时、自动汇总已流式输出时断开本地订阅后恢复。全部结算后正常退出重开原会话。 | 断连或刷新时保持已核实内容，不补猜工作状态。重连后同一行显示可验证的新状态。结算后冷开零新增 Provider 请求、零重派发。通知、原任务入口、用户 Turn 归属、复制行和草稿保持准确。活动阶段冷开另看 X5。 |

## 需要准确时点的变体

故障只施加在本例自有工具、连接、权限或进程上，依据派发、接纳与持久回执等事实触发。仍用上方业务对话，并保留实际 Codex 请求与原始模型输出。故障驱动可延迟真实 I/O、使真实连接失败或终止隔离进程。验收不靠代写工具提案、改写模型响应、插入合成回执或直接设置运行终态。

| 场景 | 外部操作 | 判据 |
| --- | --- | --- |
| X1 已知失败 | N2 的一份真实来源缺失或损坏，先观察模型如何解释。另用同一输入，在真实子模型请求已经发生后，对准确目标造成可验证的终止性连接失败，按现行策略处理完重试。 | 缺资料、工具失败与子任务终态失败各自核实。若子任务正常回复「资料缺失」，只计业务阻塞；要验证失败入组，原子 Run 与对应 carrier 必须确认为 `failed`，兄弟的成功和失败来源都进入原批次。 |
| X2 结果未知，有已知兄弟和全未知 | 用 N8 的本机无害输出任务。先观察对应动作实际派发，再在结果无法可靠确认的窗口中断隔离进程或本地工具连接。分别准备一个兄弟先结算且原报告仍在待接纳的变体和一个同批各项都受影响的变体。 | 必须看到准确子任务 carrier 持久为 `outcome_unknown` 后才认定命中。真实副作用和回执分别核实，未知不伪报成功或取消，不自动重放，原执行组需恢复时无自动父续轮。混合变体的已知报告仍可打开。仅 Shell 结果未知或 UI 断线不取得子任务未知资格。 |
| X3 真实期限 | 「月底对账怎么一直跑不完？帮我用本机校验入口查一下这批导出卡在哪一步。」在真实子 Agent 派发校验后，用确实会等待的本机依赖形成未完工作，观察原生产期限。 | 分别记录受理、Run 激活和实际 `child_deadline_exceeded` 的时刻。旧候选有子任务排队时另外记录等待。保留已保存的部分内容，核原 Tool／Job 的实际已知或未知结果。外部 Shell 超时、Provider 超时或验收员停止都不算命中。 |
| X4 续轮授权被拒、仅排队 | N2 的父轮结束但已派发子任务未结算时，在隔离工作区通过正式控制撤销信任，待实际权限变更后让已开始的只读工作自然结束。另使用受信宿主明确设置为无空闲续跑授权的变体。 | 分开核已有权限、当前续轮拒绝、无封存续轮授权三种事实。子报告保持待接纳，父模型未被自动唤醒，原子任务不重跑。后继用户轮有相应资格时再核原报告只接纳一次。创建被拒不是续轮被拒。 |
| X5 活动冷读与明确恢复 | 对 N2 中仍真实活动的子工作重新打开桌面观察端，先验证执行 owner 是否仍存在。另一变体在真实可恢复的保存点后终止隔离 owner，复开并走产品恢复入口。 | 冷读保持准确原身份，不重复派发。明确恢复核原 Run、原配置、已有报告和已派发动作，分别记录实际 Provider 续跑和零重复工具效果。正常退出若已取消工作则只计取消。 |
| X6 旧快照 | 用真实 Codex 在可兼容的旧制品上，先用 N2 的原消息产生仍在途的已受理批次。用候选核对旧封存的 `per_result`、旧的同批配置或已保存的等待回执。分别核已完成历史和仍进行的旧工作。 | 冷历史保原位置、身份和可读回执。只有真实旧执行可按原配置继续时才验证旧策略继续生效。若升级边界拒绝旧在途恢复，保留实际失败。旧会话中新输入按新配置运行，不能用来替代旧在途样本。 |
| X7 直属边界及目标归属 | 用 N2、N5、N6 观察真实子 Agent 对较大的工作如何处理。另跑两个相似职责的子任务，按桌面实际显示的职责指明要补查或停止哪一项。 | 子模型的真实请求目录、原父子关系与实际派发分别核。无子级再委派工具可验目录边界。若模型确实尝试再委派，才验执行拒绝。重名、旧派发或另一个父会话均不得被当成当前目标，未命中的拒绝分支明确保留。 |
| X8 同批接纳到首帧 | N2、N5 下分别观察首项已接纳、随后兄弟报告接纳和父回复之间的交错。隔离变体在父续轮已实际接纳首份后、其余接纳前用正常入口停止。 | 分别核热更新与冷读。完整批次首次可见即为一条稳定回执。停止后的可见历史按实际接纳保留，未经接纳的结果不列入该回执，原已保存子报告仍能阅读。 |
| X9 派发未受理与受理未知 | 沿 N2 等待真实模型提出委派。一轮从准确审批卡拒绝本次创建，另一轮在真实子任务受理事务与交回原 Tool 回执之间中断隔离连接，再查回原操作。 | 拒绝前无子效果，拒绝后无该派发的真实子模型请求。无法核实时显示受理未知，确认后沿原身份查回，父模型不能凭未知回执重复创建。仅丢失用户消息的发送回执不计为子派发未知。 |

## 判定与证据

- 逐次记录实际父、子、续轮 Provider 请求及档位，关联原父轮、子会话、准确派发、终态、回执和已送入模型的报告来源。区分业务模型、内部审核及命名。记录每个关键区间的请求增量，审阅静默区间是否出现重复查目录或催问，以及这些调用有没有对应用户请求或真实阻塞。
- 桌面记录覆盖实际操作前后、占位接管、第一帧回执、展开与跳转、滚动与草稿、重连和重开。原结果与最后的业务结论对照输入资料独立核验。记录已尝试用例的通过、失败、未覆盖或受阻及原因。模型未走所需路径、未到故障时点、只看到工具错误或证据缺失时，该分支不能报通过。
- 常规场景沿真实桌面操作。精确变体复用[普通桌面故障驱动](session-anomalies-native-window.live.ts)的 Codex 绑定和隔离思路、[结果事务回归](../../../../packages/agent/test/isolated/business/task/collaboration-report-transactions.test.ts)的观察点与[同批通知回归](../../../../packages/agent/test/isolated/business/task/collaboration-notifications.test.ts)的边界判据。现有旧 runner 的内置测试提示词和固定模型窗口记录仅供定位入口。当前用例的实际覆盖以下方执行记录为准。

## 2026-12-03 实窗结果

macOS 普通候选 `cdebe9ef501783a67ea980f0b290ad1ed5d0917f87a0d9c19ebc4297890164bc`。用实际隔离 Store 的原始 Model Input 核主 Agent、子 Agent 和报告续轮均为 Codex Responses、`gpt-6-luna`／`medium`。不同自然问法分别保留。运行调用数取持久的业务模型派发，故障代理的传输尝试与独立内部模型单独统计。

- 站会场景实际派发四项，出现三项运行和一项排队。四项错峰全部成功，首份报告到末项结算相隔约 44.4 秒。空闲父轮请求数在此期间保持 4，末项结算后只增到 5。首个续轮模型输入含四份准确报告来源。桌面首帧直接显示完整「报告已接收」，已保存报告可提前点开，切走返回保草稿，冷开零模型请求。证据为 `dist/acceptance/codex-native-handoff-emSJON` 的 165 帧、`batch-evidence.json` 和 `model-verification.json`。原始未提示委派的评审问法由主 Agent 独立完成，另一个自然委派样本则在原活动轮接纳三份报告。分别保在 `codex-native-review-9mwOEy` 和 `codex-native-review-21RLGJ`。
- 排队时通过同轮引导要求停止「回滚演练」，原记录中的「回滚演练」和未要求停止的「客服通知」均在首次子模型请求前以 `superseded_by_user_input` 失败。随后停止工具发现该目标已空闲。证据为 `codex-native-queue-stop-jVGvuo`。空闲父轮的对照用普通用户新消息准确取消排队中的「回滚演练」，该派发零子模型请求，其他四项成功。该批产生两条续轮记录。由取消报告发起的首条因 `planning_run_scope_unavailable` 在 Model 派发前失败，第二条首个 Model 输入实际包含五份原结果。证据为 `codex-native-queue-stop-idle-TNjSIt`。该候选的 Planning 续轮只接受首份报告为成功或失败且无取消请求，排队取消命中当时的拒绝边界。现行 [Planning 续轮资格](../../../../apps/service/src/planning-configuration.ts)也核对已确认取消的报告证明，后文保留取消作为首项成功续轮的复验。
- 对账委派的两份报告在一个自动续轮中接纳，续轮两次尝试另存 CSV 均由文件检查点以 `checkpoint_model_boundary_unavailable` 拒绝。同一会话由用户重新要求另存后，一次写入成功，原账单摘要保持。生成的 CSV 是两个门店按最近日期的对比，未满足本例同单归属判据。证据为 `codex-native-N8-8tXaTq` 和 `codex-native-N8-explicit-user-qKGI16`。当前 [文件检查点取证](../../../../apps/service/src/file-checkpoint-configuration.ts)要求同一个技术 Run 有实际人类触发消息，自动报告续轮没有该消息。

| 场景 | 核对结果与本机证据 |
| --- | --- |
| N1 简答与单项委派 | 简答给出 12 月 8 日 09:30 和当前发布说明，零子派发。加自然委派提醒的旧客户端排查派出一位，父轮空闲后以一份原报告续跑。`codex-native-brief-9SL5pD`、`codex-native-narrow-RawraD`。 |
| N2 发布评估与同批汇总 | 站会四项覆盖早读、排队、错峰、一次续跑及保留草稿。原始提问也有主 Agent 自己完成的样本。`codex-native-handoff-emSJON`、`codex-native-review-9mwOEy`、`codex-native-review-21RLGJ`。 |
| N3 原轮接纳与用户问进度 | 原活动评审轮接纳三份报告。另在实窗看到完成项与未完成项后问进度，属于独立用户轮，和其后一次报告续跑可按原 Run 及来源区分。该样本进行一次目录查询。`codex-native-review-21RLGJ`、`codex-native-progress-jH5Asz`。 |
| N4 同会话两批 | 从退款转问财务，五个实际派发按各自原轮分组。原活动轮接纳三份、财务续轮接纳两份的样本独立保存。另一次在首批仍有三项运行时插入财务问题，财务用户轮先执行，两批随后分别接纳各自的待收报告。「金额对账」同名子会话被复用，新旧派发与两个回执仍准确分开。`codex-native-interruption-Q1o3pp`、`codex-native-interruption-idle-TLakd7/two-batches-evidence.json`。 |
| N5 单项取消与根轮停止 | 父轮空闲时，活动子任务「客服口径」真实取消，三位兄弟成功。父轮活动时用引导停止「客服通知核查」，它在第三次模型请求后准确取消，另一个未派发的「金额上限审查」也以 `superseded_by_user_input` 失败。停止根轮时，三项运行和一项排队全部取消，排队项零子模型请求，根轮无自动续跑。`codex-native-stop-idle-8XLaB1`、`codex-native-stop-active-3K4TqY/cancellation-evidence.json`、`codex-native-root-stop-batch-BArQh7/cancellation-evidence.json`。 |
| N6 补充与续作 | 补充 3.8 的一条真实来信进入同一目标子 Run 的四次真实模型输入。首轮结算后加入新资料的独立续作样本复用同一子会话，保存新派发及其独立报告。排队「回滚演练查」的跨用户轮补充返回 `delivery:queued`，但原子派发从启动到完成的五次模型输入均未收到这条信。两个原命令的根工作身份不同，首次激活的[邮箱接纳条件](../../../../packages/agent/src/storage/sqlite/agent-mail-operations.ts)要求根工作身份匹配。`codex-native-guide-rN5TSq`、`codex-native-follow-EnsQGZ`、`codex-native-guide-queued-PnBdas/queued-mail-evidence.json`。 |
| N7 问答与投递 | 普通桌面提问卡接收「按支付成功时间」。空闲子任务只收到一条人类转告，在原子会话新派发时才接纳一次并使用新账单。受信 Service 宿主另有真实深圳子 Agent 提出普通阻塞来信，经实际审批一次送达，进入两次父模型输入。原信摘要、确切来源、`sender.relation=child` 和低信任包装均核实。桌面离线变体由两位子 Agent 交最终报告，未选择发送普通来信。`codex-native-N7-Aor5zu/adopted-mail-in-actual-model.json`、`codex-native-N7-trusted-child-mail-xjHO5A/child-blocker-mail-actual-model.json`、`codex-native-mail-blocker-4OARJF`。 |
| N8 审批效果与另存 | 自动续轮写入失败，显式用户轮一次写入但未通过同单归属核验，冷开文件标签后 12 秒内未出现内容。另一个普通原用户轮一次写成两行同单差异，核对为 2.50 元和 23 分 44 秒，原档案摘要保持。该轮 Shell 读取无子审批。使用普通 macOS Shell Guardian 的受信 Service 宿主验证不同子请求的独立审批。广州仅此次批准产生一次成功的只读 Shell Job，深圳拒绝后零派发且无 Job。`codex-native-N8-bXgSu8/independent-child-approval-audit.json`、`codex-native-N8-trusted-shell-approvals-hmqlhn`。 |
| N9 切换、断线与冷开 | 同批实窗保留草稿与报告，冷开模型计数不增。子任务活动时断连后恢复到同一 Service、子派发和运行工具。报告续轮正在输出时另一次真实断连保留已接纳来源和部分正文，重连后同一续轮继续完成，未增加 Run 或回执。`codex-native-handoff-emSJON`、`codex-native-edges-20261203.NN8BtH/n9-disconnect-delegated`、`n9-response-delegated-r2`。 |
| X1 已知失败 | 业务资料缺失的场景由子任务正常报告。独立本机代理场景先命中真实子请求，再仅截断该子任务六次传输尝试。一个活动父轮准确接纳失败和成功来源。站会变体首帧为三项完整回执，展开和冷开可准确跳至失败与成功对象。`codex-native-missing-s5NsU2`、`codex-native-X1-transport-ILyKu6`、`codex-native-X1-transport-nbAvuX`。 |
| X2 结果未知 | 本机真实工具写出核验用预览后终止准确 owner。混合样本保留深圳 `outcome_unknown`，广州兄弟原报告仍待接纳，冷开可读到原报告且没有新增模型请求。全未知样本中，两位子 Agent 确有独立运行的 Shell Job 和工作预览，复开后原两项均为 `outcome_unknown`，没有完成信或父续轮，原账单摘要保持。`codex-native-edges-20261203.NN8BtH/x2-mixed-delegated`、`x2-mixed-known-detail-r2`、`x2-all-delegated-shared-dependency`。 |
| X3 真实期限 | 两个真实子 Run 分别在激活后 1,800.035 和 1,800.036 秒以 `child_deadline_exceeded` 结束。暂缓交付真实 Codex 响应的样本中，已知取消派发生成回执，但父续轮因 `planning_run_scope_unavailable` 在首次模型请求前失败。另一条真实校验进程启动一次，期限结束时 Shell Job 取消且进程树已停止，保留先前输出。当时在途的 `shell.read` 结果未知，原子派发因此为 `outcome_unknown`，桌面显示「结果未知」，没有自动续轮。两例均使用原生产期限。`codex-native-X3-control-B331eY/x3-delegated-transport-control/verified-deadline.json`、`codex-native-X3-verifier-FkyjLC/x3-delegated-verifier/verified-deadline.json`。 |
| X4 续轮资格 | 正式界面撤销信任时三项运行、一项排队，四份报告以 `idle_authorization_denied` 延后，父模型请求 `11→11`。恢复信任后四份原报告被同一续轮接纳一次，未观察到该轮最终正文。独立受信 Service 宿主拒发四项闲置续跑授权，四项完成后父请求 `6→6`，后继明确用户轮各接纳原报告一次。`codex-native-X4-2zHKn2`、`codex-native-X4-trusted-host-no-grant-zf0d65`。 |
| X5 活动重开和明确恢复 | 冷读沿同 Service、owner 与子派发，模型请求 `3→3`。另一真实 owner 丢失样本由恢复操作续跑同一根 Run，原子 Run 发起新真实模型请求并完成，已成功 Shell Tool／Job 身份和效果保持。`codex-native-edges-20261203.NN8BtH/x5-cold-delegated-r3`、`x5-recovery-delegated-terminal`。 |
| X6 旧快照 | 完成历史的旧等待回执保原位置并可展开，冷开模型 `8→8`。旧在途制品中断后，候选保留原身份，旧根 Run 为 `owner_lost`、原子派发为未知和取消，模型仍为 `1→1`，界面没有恢复入口。此样本无法验旧策略原样续跑。`codex-native-X6-completed-93W66J`、`codex-native-X6-inflight-VKJIlK`。 |
| X7 直属与目标归属 | 两份独立临场故障样本确认 21 个成功到达真实 Provider 的子请求都不含 `spawn_agent`，未观察到嵌套提案或执行。桌面纠正样本的 3.7、3.8 复用同一子会话，父 Agent 只向仍活动的 3.8 投递引导。冷开点击新旧回执关联不同的准确派发，零新增模型请求。但标题都沿用「3.7记录核对」，旧回执打开时视口也停在同一子会话末尾的 3.8 内容，向上滚动才看得到 3.7。真实模型发起嵌套、选中失效派发或越过父会话后被拒未命中。`codex-native-X1-transport-ILyKu6`、`codex-native-X1-transport-nbAvuX`、`codex-native-edges-20261203.NN8BtH/x7-target-natural-r2`、`x7-target-detail-viewport`。 |
| X8 稳定首帧 | 首帧直接出现完整同批回执，先于续轮文字，冷读标题稳定。另一普通桌面样本未赶上精确停止窗口。受信宿主暂缓第二份真实报告接纳，通过实际 Client 停止只接纳首份的续轮。该轮零模型请求，热读和冷读仅显示已接纳的一份，未接纳兄弟的原报告仍能独立读取。`codex-native-edges-20261203.NN8BtH/x8-first-delegated`、`x8-stop-delegated`、`x8-real-sibling-stop`。 |
| X9 派发未受理与受理未知 | 普通桌面手动模式没有独立创建批准卡。受信 Service 宿主用实际 Client 拒绝准确 `task.spawn` 审批版本，原调用终态为 `approval_denied`，无子载体及 adapter 派发。另一真实 Service 与 Client 实验在原受理事务已提交、工具尚未收到回执时切断两次准确回执，主模型得到 `accepted:null`、`receipt_unverifiable` 和核验原操作的提示。恢复查询原身份成功，只有一次对应受理。桌面未见这个故障窗口的展示。`codex-native-edges-20261203.NN8BtH/x9-denied-delegated`、`x9-trusted-approval`、`x9-trusted-receipt-loss`。 |

站会故障变体另观察到两条相同的站会正文。两条各自来自不同的真实模型请求和保存消息。第一份活跃轮报告在首个请求处理期间进入邮箱，Runtime 按更新后的收件游标再次请求，第二次回复重复了同一段文字。随后另有一次同批报告续轮。`codex-native-X1-transport-nbAvuX/visual-verification.json` 保存了游标、两次真实响应和首帧取证。

旧制品也复现了一次主 Agent 自行拟定「请尽快交付」。原始用户只索要站会当前进度，模型读到的目录只返回三项仍在运行，旧提示将 `follow_up_agent` 用于有具体更正的引导。该轮催促是模型提案，停留在审批待确认，子 Agent 未收到。`codex-native-X6-inflight-JLTVUp/model-input-before-unrequested-hurry.json`。当前普通四项站会样本中没有目录调用、普通发信或续作调用。

## 2026-12-03 修正后复验

最终普通 macOS 制品摘要为 `734e2d71aa6b7d5a99be61081b41b38c2e6e68a08b39744865d5a53d5f59f42f`。同轮验证还使用 Core 候选 `f2ebfd3796f57133eaedd8b1d2262283dd25959563f6a3abae51fdaa58237c5a`、桌面集成候选 `5e554133fdc77e317f72270613d7111e1331305d900559c36d64190f91050d0e`、完整候选 `e332719199e222adc5a45a5bcbbdd042a03d1abc1bec0e80d826cf6bebb30cd3`。按实际候选、窗口和模型原输入归证据。业务请求均为 Codex Responses、`gpt-6-luna`、`medium`。正常用户消息只描述业务、交付和是否委派，未指定工具。需要时只从真实问题卡回答当时的业务问题。

起始截图的「请尽快收束」内容在主模型生成的 `task.message` 参数中已有原文。首条之前的 `task.list` 返回四项状态，旧版发信描述把联系运行中的子 Agent 指向普通发信；当时用户只要求多 Agent 了解项目。四个出站内容与各自随后产生的入队回执来自独立记录，首条目录、旧描述和三个截图调用另有一条后续催促见 `codex-native-handoff-107w9M/original-hurry-cause.json`。

| 场景 | 修正后的实际结果 |
| --- | --- |
| 站会与报告 | 最终制品四项真实派发，先读原报告、切换保草稿，四项回执首帧完整。24 个真实业务请求，已观察到的部分结算区间父请求 `3→3`，收齐后增至 `4`。唯一续轮首个模型请求含四个准确 Source，未使用查目录、普通发信或续作。重开请求不增。`codex-native-handoff-mfugwh/batch-evidence.json`、`desktop-process-replay.gif` 和 189 张窗口采样。完整候选另有约 49.4 秒的部分结算等待，父请求 `5→5→6`，见 `codex-native-handoff-107w9M/batch-evidence.json`。 |
| N3 问进度 | Core 候选生成独立用户轮，一次实际 `task.list`，零普通发信及续作，待收报告仍进入一个续轮。`codex-native-progress-eUV0Up/verified-regression.json`。 |
| N5 同轮停止和取消首项 | 集成候选中点击引导时有两项真实排队。只取消「回滚演练」，该项零子请求，原排队的「客服通知」和三项兄弟均成功，只有一个后继报告轮。完整候选的空闲父轮变体由准确取消报告作为首项，全部终态由一次成功续轮接纳。`codex-native-queue-stop-bdme0x`、`codex-native-queue-stop-idle-kKIk7V`。 |
| N6 排队补充 | Core 候选中，真实主模型选择 `task.follow_up`，原排队派发收到一次持久 `agent.queued_input`，相同指令来源进入该准确子 Run 的四次真实 Model 请求。该批五项完成。`codex-native-guide-queued-0kvbBy/verified-regression.json`。 |
| N7 离线转告 | 历史受信样本验证真实普通来信送达。改后自然复测中两位子 Agent 均选择用完成报告说明卡点，15 个真实业务请求，一次父续轮，未命中普通来信。发送与接收分别展示、空闲保持和按派工接纳由独立真实 Store 邮箱测试核验。`codex-native-mail-blocker-4Qtr5a`。 |
| N8 报告续轮另存 | 最终制品实际接纳两位子 Agent 报告后启动一次独立续轮。真实模型在该轮选择 `files.write` 一次，原账单摘要保持，CSV 按同店同单记下 2.50 元差及 23 分 44 秒差。SQLite 检查点归原人类轮次，文件来源保留实际续轮 Tool／Model，首个续轮 Model 使用两个准确报告 Source。工作区内修改模式下 20 个业务模型请求均为指定配置。原样本也完成另存但走 Shell，按业务验证记录。恢复前像、冷读、Fork、报告归档及拒绝插入的新工作由配对 Service 回归覆盖。`codex-native-finance-workspace-handoff-kBq4CP/verified-file-checkpoint.json`、`settled.png`，以及 `codex-native-finance-workspace-handoff-o6ORQ5/report.json`。 |
| X3 真实期限 | Core 候选仅在传输侧暂缓同一子 Run 的真实 Codex 响应，生产 30 分钟期限保持。激活后 1,800.039 秒原 Run 和对应派发确认为 `child_deadline_exceeded`，桌面显示「导出校验 · 已取消 · 报告已接收」。一个父报告续轮发出两次真实业务模型请求并完成，首次请求使用准确已接纳来源。父模型另派一项继续查校验线索，验收关闭隔离应用时该项取消。另一条 Shell 和结果未知的历史样本单独保留。`codex-native-X3-fixes-core-5nlaiwem/x3-delegated-transport-control/verified-parent-continuation.json`、`04-after-continuation.png`。 |
| X7 回执定位 | 集成候选用自然 3.7 排查和 3.8 续作产生两个真实报告，14 个业务模型请求均为指定配置，另有 3 条产品独立授权审核记录。两张回执显示各自任务。最终制品冷开同一份历史，两次点开均直接落在准确报告，草稿和主消息区未重新挂载。144 个渲染帧未观察到错版报告闪现或跳走。冷开和手动滚动均未新增请求。`codex-native-desktop-receipts-20261203/x7-current-standup-hot-and-cold`、`x7-cold-existing-real-history-RVaRKv`。 |

已核验模型原输入中的完整发信工具描述和公共续作规则。`codex-native-handoff-mfugwh/model-verification.json`、`codex-native-guide-queued-0kvbBy/model-verification.json` 和 `codex-native-progress-eUV0Up/model-verification.json` 区分各候选实际出站目录。配对 Service、Core 事务及默认配置组合 80 项通过，邮箱与冷恢复等另外 26 项通过，11 个桌面和共享 UI 测试文件分进程运行共 279 项通过。混跑可复现既有的 DOM 模块初始化顺序冲突。各回归的配置和限制按原证据归属。

## 2026-12-03 普通来信实窗补测

最终普通制品 `734e2d71aa6b7d5a99be61081b41b38c2e6e68a08b39744865d5a53d5f59f42f` 的独立 `mail-idle` 样本完成。只转告归属口径时，主 Agent 自行选择发信，桌面在「仅此次」批准后显示「发给『南山跨月账』Agent · 已入队」。右栏保留原子轮报告。6.063 秒观测内子 Run 保持 1 条，子模型请求保持 6 次，原信没有接收轮或接收消息。补充凭证到齐后，真实主模型自己纠正一次未派发的续作参数错误，沿原子会话创建一个新派发。该次业务复核开头出现一条「南山店跨月核对 Agent 来信」。同一持久来信的正文和发送侧原文匹配，首次续作模型输入恰有一次该来源，全部 18 个真实请求都是 Codex `gpt-6-luna`、Responses、思考「中」。冷开时展开准确接收轮的「本轮处理过程」和来信，全文可见，原 18 条模型执行身份和顺序均保持。`codex-native-mail-idle-rXNnDx/mail-interaction.json`、`model-verification.json`、`desktop-process-replay.gif`、`mail-step-replay.gif` 和 `cold-mail-expanded/result.json`。

保留两个未命中续作的样本。`codex-native-mail-idle-SjFlNX` 的「接着看看」被模型处理成第二封普通来信。第二张审批后来经 Native 保存一次批准，现有记录无法核实触发者，两封信仍待接收。采用与成功样本相同表述的 `codex-native-mail-idle-zJpe5v` 也提议了第二封来信，验收保留该未通过场景并退出，没有产生第二次发送或续作派发。两个样本中子 Agent 均保持此前轮次。

## 2026-12-03 发信与续作选择复验

旧制品三个样本的实际模型输入具有相同三项协作工具描述和参数契约，成功样本与 `zJpe5v` 的用户复核消息逐字相同。三个样本此前均收到只含 `accepted` 与 `delivery:queued` 的发信回执。成功样本自主选中续作，首次附加 `task_name` 被拒后只删除多余字段，同一任务随后取得一个新派发；两份失败样本把实际工作写进普通信，参数有效，但没有请求续作。已入队的对照中，模型还承诺等复核结果。实际入参与结果按 Model ID 和封存 SHA 对照，见 `codex-native-mail-idle-rXNnDx/mail-intent-comparison.json`。

第一版改动的两个实窗把只转告当成了立即确认收到，并分别产生一次多余子轮，未通过。最终候选 `f1240402683d1080a4cc6580c9e0432abd804e00cb7163a391feb98c447e5399` 明确说明告知未来使用的信息无需确认或启动工作。两个独立实窗分别复跑原句和「发条消息让它复核」的自然变体。每例纯转告恰有一次成功发信，6 秒空闲期零新增子 Run、模型请求和接收消息。补单后首个执行动作均为一次成功续作，在原子会话接收准确来信一次并完成复核，无额外发信、无参数失败。两个样本分别有 16、15 次真实模型请求，核验实际出站工具说明、公共协作指引、发信的模型回执和接收轮的原始邮件。`codex-native-mail-idle-QGlaTG`、`codex-native-mail-idle-action-in-message-lD01Ca` 各有 `model-verification.json`、`mail-interaction.json` 和 `mail-step-replay.gif`。

本次相关的 8 个文件定向回归 87 项通过。扩展运行的 9 项失败在恢复旧提示和旧投影的对照中逐项复现，分别来自旧 `spawn_agent` 参数或旧等待工具名，均发生在受本次改动影响的回执之前。

## 2026-12-03 全场景过程复核

业务主轮、原子轮和续轮使用 Codex Responses、`gpt-6-luna`、`medium`。先复用 `f1240402683d` 普通候选，再把派发受理未知的桌面显示修正装入 `d70e15162c5d`，其配套 Service 与前一候选逐字节一致。审批随原 Tool 终态撤下的修正与桌面修正一起装入 `9e70a25c0eb9`。切断、撤信、失主等保留真实模型响应和当前产品的权限、状态与期限。精确断点仅用隔离测试驱动；操作正式 Native 接口和从可见控件操作分别记证。

| 场景 | 本轮实测及剩余边界 |
| --- | --- |
| N1 简答与单项委派 | 普通简答直接给出试点日期，两次业务模型，零派发。明确委派的旧版状态排查真实创建一项，报告落在原任务。见 `codex-native-brief-kC2beI`、`codex-native-narrow-F3BVcb`。 |
| N2 并发与汇总 | 四项站会复跑，在普通窗口观察三项运行、一项排队。提前打开已完成报告后切换会话，草稿保留。父结束后直到收齐才出现一份四成员回执；原窗口截图包含工作中与已完成并存。首次冷截图抓到正常加载圆环，另开原隔离配置确认回执实际可见。联合候选 25 次真实业务请求，冷开展开四项，原 Model 身份序列保持。见 `codex-native-handoff-WDHY0z`、`codex-native-handoff-Vv3uk8` 和 `codex-native-full-omzHBS/handoff-cold-full-members`。 |
| N3 进度与原轮接纳 | 站会问进度从首份结算、仍有兄弟执行且父轮空闲时发出。独立用户轮完成，之后四报告由一份独立续轮接纳，零普通发信、零续作。首轮自然评审的另一样本中子 Shell 结果未知，父已答进度，原已知报告仍待接纳，测试未结算，作为负例保留。原活动父轮收到报告另见此前实窗。见 `codex-native-progress-pC1wJE`、`codex-native-progress-z1ebzy`。 |
| N4 两批交错 | 同一窗口在首批未完成时插入财务问题。前一批四项、后一批两项真实派发均成功，原工作分别接纳并各续轮一次，两个用户输入和后继归属可区分。见 `codex-native-interruption-idle-NLiBEv`。 |
| N5 单项及根轮取消 | 活动客服任务取消，两兄弟成功。并发满额时精准取消排队的回滚项，另一排队项及三个活动兄弟成功。独立根停止本轮仅有一个父 Run，三项活动和一项排队皆取消，零自动续轮。见 `codex-native-stop-active-2HB5HP`、`codex-native-queue-stop-EOSkbG`、`codex-native-root-stop-batch-x4jRhz`。 |
| N6 引导与续作 | 简短的「别漏了 3.8」走普通发信，在当时仍可接纳的子轮送达。明确要求正在工作的原子 Agent 加查 3.8，主模型选择续作，准确 `input.steer` 来源进入原子 Run 的五次后续真实模型请求，核了新文件与旧说明矛盾。排队补充的准确 `agent.queued_input` 也进入同一子 Run 的五次真实模型请求，完成后续作复用原会话并有新派发。见 `codex-native-guide-zX4Xkj`、`codex-native-guide-active-work-EslHih`、`codex-native-guide-queued-DwuhFV`、`codex-native-follow-2mKV8U`。 |
| N7 来信与问答 | 两条自然问法重新命中只转告入队、空闲六秒零子模型、补凭证后复核、原会话展开来信。联合候选再次通过自然复核问法，全例 14 次真实请求。在线询问对照出现月底归属问题卡及结算依据，但普通窗口的子 Agent 仍选择提交业务报告，未出现子主动普通来信。受信 Service 的原真实普通来信证据继续单列。见 `codex-native-mail-idle-6HqT9D`、`codex-native-mail-idle-action-in-message-YNxsDG`、`codex-native-mail-blocker-active-qaCVwU`。 |
| N8 审批与文件 | 19 次真实业务模型的对账写出一次 CSV，同单准确差 2.50 元及 23 分 44 秒，保留原件；联合候选实际 Native 预览冷开可读全部 567 字节，零新增模型或执行身份。普通窗口两位子 Agent 分别出现准确外部底稿审批，广州仅此次批准后成功一次，深圳拒绝后零派发。权限收紧的原基线中原 Tool 零派发结束，旧卡约 12 秒后仍可点击。联合候选同一 Tool 失败、原待批同时取消，普通桌面在实际终结后 79 毫秒撤下原卡。没有点击原批准控件或保存提交命令，隔离的迟到 Native 请求返回 `interaction_observation_changed`。见 `codex-native-finance-workspace-handoff-jWeKyY`、`codex-native-n8-external-decisions-Sh7hUm`、`codex-native-n8-external-tighten-Pde5hB` 及 `codex-native-n8-external-tighten-W0leA1`。 |
| N9 重连与冷开 | 当前普通候选实际断开子任务观察连接，重连仍读取同一 Service 和派发。改变站会的自然业务问法后，另一次捕获父续轮原部分答复，实际切断再恢复同一连接，原 Run 完成且没有再启动。见 `codex-native-full-omzHBS/n9-disconnect-delegated-full`、`n9-response-handoff-retry`。 |
| X1 已知失败 | 业务资料缺失和真实子传输失败分开跑。站会父轮结束后只切准确子请求，兄弟成功，失败和成功同一个续轮接纳。回执首帧完整、展开跳转准确。见 `codex-native-missing-2ckAiO`、`codex-native-X1-transport-NDGJ0w`。 |
| X2 结果未知 | 自然财务交接实际生成临界预览后终止本例 owner，分别取得已知兄弟与未知并存、两项全未知。重开没有自动续跑，保留原账与已知报告。见 `codex-native-full-omzHBS/x2-mixed-delegated-handoff`、`x2-all-delegated-shared-dependency`。 |
| X3 生产期限 | 暂缓准确子任务的真实 Codex 响应，原子 Run 到第 29 分钟仍活动，激活后 1,800.040 秒按生产期限取消。原父已结束，随后恰有一个父续轮，首个实际模型输入消费准确取消报告，窗口出现一条对应回执，续轮完成。独立核对未执行实际 Shell 的传输分支，历史 Shell 在途未知不唤醒分支仍分开记录。见 `codex-native-x3-full-czVUmH/x3-delegated-transport-control/verified-deadline.json`、`verified-parent-continuation.json`。 |
| X4 续轮资格 | 普通窗口通过正式 Native 权限入口撤信和恢复。撤信期间四份真实原报告均保存待接纳，根业务模型请求 `9→9`。恢复后自动续轮一次，首个模型使用四准确来源，最终 R-121 评审答复真实显示。冷开一条四成员回执在原答复前，业务请求 `26→26`。基线脚本曾把一条拒绝锚误作报告总数，独立证明保留原脚本失败并核四份各自事件。见 `codex-native-X4-current-NjfhFS/verified-control-and-reply.json`。 |
| X5 重开与恢复 | 当前普通候选活动重开保留准确 owner、子 Run、原工具和持久派发。三次实际终止 owner 的当前样本均保留原身份，认定派发未知。经正式 Native 接口明确申请恢复原 Run，返回 `run_resume_checkpoint_unavailable`，原主、子实际请求 `4→4`。此前不同候选有可安全接续后同一 Run 成功、已知效果不重做的真模型证据，当前候选未命中该成功窗口。见 `codex-native-full-omzHBS/x5-cold-delegated-full`、`x5-explicit-original-recovery-checked`、`codex-native-x5-safe-9S6ct8`。 |
| X6 旧记录 | 旧保存等待回执在当前候选冷开可展开，原请求 `8→8`。旧在途批次在中断及换制品后保留原身份，一项未知、一项取消，`6→6`，没有跨版本原样继续。当前合同允许保留原状态与只读历史。见 `codex-native-X6-completed-nk76eL`、`codex-native-X6-inflight-vvXNGu`。 |
| X7 目标、复用与限制 | 3.7/3.8 复验保留已完成旧派发，实际当前工作继续。联合候选另冷开已接纳的两份原历史，分别点开 3.7 与 3.8，首个正文帧准确且手动滚动保持，零新增模型。一项原排队取消零 Run、零模型，后续同一子会话经新派发首次启动并完成，四个实际子模型读取新指令。冷开点击准确新报告请求 `33→33`。真实子目录未提供再派工工具；同名同短号、跨父错误 UUID、主体或命名空间等用正式 Runtime／Store 确定性验证，未诱导真实模型越权。见 `codex-native-X4-current-z0PaBn/verified-reuse-source.json`、`codex-native-desktop-receipts-20261203/x7-cold-existing-real-history-kn9jbN`。 |
| X8 按首份实际接纳停止 | 在独立 Service 控制兄弟接纳时点后，从普通窗口实际点击停止。原续轮零模型，热、冷都只显示已接纳的「客服口径」，未接纳的「兼容核对」从原创建组可正常阅读。冷开原执行身份序列 `17→17`，包含 11 个业务模型和 6 个独立审核。见 `codex-native-current-cuts-q7ei3F/revised-x8-cut-two-topics/verified-stop-and-sibling.json`。 |
| X9 受理丢回与拒绝 | 原创建已经实际受理，只丢首次回执时查回同一原身份，一次派发并完成。两次准确回执均丢时，持久 `accepted:null` 进入真实父模型。基础候选仅泛红，联合候选热读、冷开原行分别显示「创建子 Agent · 受理结果未知」和「继续子 Agent · 受理结果未知」。续作用自然补充凭证的复核请求，实际仅此次审批，唯一新受理引用准确原子会话和前驱。两例双丢的原操作各仅受理一次，热态仍待派发，结束测试时取消，零相应子模型请求。默认普通创建按产品策略直接受理，显式创建拒绝由受信 Service／实际 Client 核原请求零派发。见 `codex-native-current-cuts-q7ei3F/revised-x9-one`、`revised-integrated-x9-two-live`、`revised-integrated-x9-follow-up-opened`、`x9-trusted-approval`。 |

定向验证包括 Main 56 项、桌面 DOM 42 项、SQLite／运行中权限 29 项、根类型检查及统一 Agent 边界检查。扩展 Service 权限套件 12 通过、1 失败。失败用例已执行原有成功写入，在核对封存工具目录时出现旧预期缺少当前 `mcp.source.register` 等字段的差异，本次权限失败收尾分支未命中。

## 2026-12-03 桌面子 Agent 工具回执可读性复验

原用户截图对应真实 `codex-native-guide-active-work-EslHih/frames/00117.jpg`。原 Tool 记录显示给在途派发补充 3.8 日志的 `steer/running`，客户端用通用续作标题和回退的子 Agent 名称重复渲染。修复后标题使用已核实的原动作和目标，展开可读原指令。以下证据来自关闭诊断的普通 macOS Electron 制品和 Codex `gpt-6-luna` 中档，用户消息沿自然业务问法。

| 场景 | 已核实的交互与原结果 |
| --- | --- |
| 在途补充、排队补充、同人续作 | 3.8 日志两轮命中原在途派发补充，先显示「已提交」，展开热读与冷读同一原指令。「查看详情」打开原子派发，主输入草稿保留，冷开前后 10 个模型身份相同。排队工作原位接受补充并显示「等待开始」。空闲后明确复核显示「继续工作 · 已排队」，原子会话新增一个派发，原历史保留。后两例热冷详情一致，模型身份分别保持 39 与 12。见 `codex-native-guide-active-work-ksGA5l`、`codex-native-guide-queued-Go0Jl3`、`codex-native-follow-2B3NyT`。 |
| 只转告与下一轮接收 | 深圳财务口径显示「已入队」，收件人空闲 6034 ms 内新增子 Run、模型和接收事件均为零。补充凭证到达后使用自然的「发条消息，让它复核」提交，实际沿原子会话新增续作，收到准确来信一次。17 次实际模型配置核实。见 `codex-native-mail-idle-action-in-message-8yx4ur`。 |
| 停止与状态目录 | 复验发现单独的停止行被子 Agent 终态替代。最终制品 `d2b56cbd2ce…` 上，运行中的「客服通知」和排队的「回滚演练」各自显示「已请求」，展开说明与分开的原任务终态在热冷一致。排队目标零子 Run、零模型，排队的同批成员完成。运行例中模型自然查询了 5 位子 Agent，热冷均保留查询当时的成员状态和可核实的上次结果。两例 35 和 26 个实际配置已核实的模型身份在冷开保持。单独的站会状态询问未产生目录 Tool，目录证据取自上述真实停止场景。见 `codex-native-stop-active-V2psWg`、`codex-native-queue-stop-3AnifD`，另用最终制品核对了较早的真实存档 `codex-native-readable-tools-nn0HIm/rechecked-stop-and-directory/verified.json`。 |
| 续作受理未知 | 真实续作的两次准确回执丢失后，热冷展开仍各只有一处未知状态、清楚的中文说明与原指令。原续作仅受理一次，未发起对应子模型，冷开 11 个业务 Model 身份不变。父模型另提一次同任务普通发信，停在人工审批，退出时取消，零派发和零信箱记录。见 `codex-native-current-cuts-q7ei3F/revised-readable-x9-follow-up/actual-follow-up-result-consumption.json`。 |
| 文件读取审批 | 真正子 `files.read@5` 浮卡显示「读取文件」「允许读取」，键盘聚焦和滚动可读完整原路径。信任修订 3→4 后原卡撤下，原 Tool 零派发，旧审批迟到提交被拒绝。9 次实际模型配置核实。见 `codex-native-n8-external-tighten-u40Jn4/verified-readable-file-approval.json`。 |

最终制品冷开上述 3.8 真实会话，点击正文左侧实际存在的一个消息刻度，原会话保持选中。从旁记会话经窗口「后退」回到原会话时草稿仍在，再经「前进」回到旁记，原 12 个已派发 Model 身份相同。子报告原回复定位沿 X7 的两份实际报告取证。见 `codex-native-readable-tools-nn0HIm/history-navigation-actual/verified.json`。

定向验证覆盖 Main 与 Agent 活动 63 项、桌面工具和审批 DOM 54 项。零成员目录及停止已空闲目标的文案由 DOM 覆盖。旧 Service 套件的目录断言已按当前已保存注册更新，同一权限场景完整复跑 13 项通过，包含原审批在权限变更后封存或迟到处理的断言。

## 2026-12-03 普通 Agent 发信免审批复验

普通权限中实际注册的内置 `task.message@1` 分类为内部信箱记录。最终普通 macOS 制品 `ac6cbbe01d94…` 使用 Codex `gpt-6-luna` 中档，沿自然财务问法核以下动作。

- 「工作区内修改」样本 `codex-native-mail-idle-action-in-message-1vylRw` 中，主 Agent 转告后直接出现「已入队」。空闲观察 6045 ms 没有新增子轮次、模型请求或接收。用户明确要求拿新凭证复核后，实际只点了一次续作批准，同一子会话的新轮收到原信一次。子 Agent 随后用普通来信回报给主 Agent，准确正文进入父续轮的一次实际模型请求。冷开父会话可从同一位置展开原信，原 Model 身份不变。两封信的 Tool 均零人工审批、零自动审核，共核实 15 次业务模型请求。反向投递和父端 UI 证据见样本内 `child-to-parent`。
- 「自动审核」样本 `codex-native-mail-idle-auto-QeQ3oA` 和 `codex-native-mail-idle-auto-4uiD5O` 分别使用原问法和自然复述。真实转告直接入队，零人工审批、零自动审核，空闲分别保持 6036 ms 和 6035 ms。随后显式续作的同一子 Agent 收到原信一次，两例各核实 15 次业务模型。原问法的首次样本误选了续作 Tool，窗口在核实动作不符后关闭，原 Tool 得到 `service_shutdown`，Store 未登记新子派发、新子轮次、子模型或邮件。见 `codex-native-mail-idle-auto-mO1P1q/wrong-action-after-close.json`。
- 续作受理回执双丢复验中，仍核到唯一原续作、10 个实际业务模型和热冷同一「受理结果未知」详情。该样本模型未提普通发信。观察期结束时原续作还在排队，测试关窗后取消。见 `codex-native-current-cuts-q7ei3F/revised-readable-direct-mail-final-x9-follow-up/actual-follow-up-result-consumption.json`。

定向 Service／SQLite 核实双向正文进入实际收件 Model、零发信审批与审核、空闲仍空闲、续作原授权、不可信工作区拒绝以及描述器的准确版本、Planning 和注入权限。Core 邮箱与 Task 分类器核对原消息身份、事务、取消、重复接收与冷读。

## 2026-12-03 直接派发与桌面交付

关闭诊断的 macOS 正常制品 `dedbe371fb5c…` 以 Codex Responses、`gpt-6-luna`、`medium` 接收自然业务输入。通过正常窗口发送文本、展开过程、从原任务行打开子详情、滚动、切换会话和冷重开，逐项核对保存的派发、来信、报告接纳与实际模型输入。

| 场景 | 实际结果与本机证据 |
| --- | --- |
| 五个方向的上线评审 | 五位均在第一份子结果前派发实际模型，窗口同屏五条「工作中」。错峰期间可提前打开报告，草稿与切回的原会话保留。热冷五份原报告逐一定位。主会话无重复任务行、子任务排队行或「报告已接收」行。冷重开模型身份不变，核实 35 次业务模型及五份准确结果进入父模型。 `codex-native-capacity-lJqBY0/report.json` |
| 运行中补到 3.8 日志 | 原子任务工作中收到补充，持久 `input.steer` 绑定同一子 Run，实际子模型读取准确来源。右栏按原任务读一份补充指令，热冷均可滚动读完整，没有内部 JSON。原行结算，点开获得准确报告，主 Agent 汇总分开说明 3.7 与 3.8。核实 10 次业务模型及一份准确结果进入父模型。 `codex-native-guide-active-work-AAzK1z/report.json` |
| 月结转告与新凭证续作 | 普通信显示「已入队」，零人工审批、零自动审核。6039 ms 空闲观察新增子 Run、模型调用及接纳均为零。用户明确交回原子 Agent 后才开始同一子会话的新派发，界面使用同款任务行。原信在新轮一次接纳，续作指令与普通来信各有对应位置。热冷逐次打开准确报告，核实 16 次业务模型及两份准确结果进入父模型。 `codex-native-mail-idle-auto-relay-HOvz69/mail-interaction.json` |
| 站会查询分工 | 其他子工作仍在执行时，主 Agent 调用一次目录，实际展开「列出子 Agent」可读原查询文本。四份子结果正常结算并进入准确父模型，主 Agent 完成汇总。冷开原目录和当时状态一致，新增模型请求为零。核实 28 次业务模型。 `codex-native-directory-progress-eXpUGj/report.json` |

前一真实样本暴露了两处右栏问题。引导的内部 JSON 与「补充指令」重复，续作原指令仍用普通用户气泡。最终制品按原 Run 与输入来源修复这两项。回放、帧记录与模型验证明细保存在上述本机样本目录。

发信折叠在混合工具组实窗中通过，见 `codex-native-mail-idle-auto-relay-NVbZxX/mail-timeline.json`。最终 macOS 制品 `7ac7b4dbb8ae…` 增加常显箭头并修正键盘焦点框裁边。以相同 Codex 模型和思考档重新跑月结三轮，模型在转告轮只调用发信。发信标题默认收起、鼠标展开、Enter 收起并重开。普通信在 6085 ms 观察期内未启动新子 Run 或模型调用，原信在明确续作后进入同一子 Agent 的新轮一次。验证 14 次业务模型和原文进入实际接收模型。另用最终制品重开 `HOvz69` 的单发信历史，验证标题直接控制原正文，重开过程无新模型调用。见 `codex-native-mail-idle-auto-relay-4gErT8/mail-timeline.json` 与 `codex-native-single-mail-fold-xduWrL/singleton-replay.json`。

发信文案与创建参数诊断的 macOS 制品 `3df732d68268…` 使用同一 Codex 模型和思考档。月结样本显示「已发送」，验证 6032 ms 空闲期新增子 Run 和模型调用均为零，原信在明确续作后接收一次，实际模型共 16 次。站会样本旧首批有 2/4 项启动，回滚方案和客服口径均在零派发时被拒绝。新版冷重开原历史，两条原 Tool 均显示任务名、「未启动」和可折叠的中文原因，无新模型调用。新版第一个站会样本首批 4/4 项启动，动态目录工具行在截图定位时更替，首轮夹具停止，保留未完成收尾的结果。见 `codex-native-mail-idle-auto-relay-5SbrSM/mail-interaction.json`、`codex-native-spawn-history-UBGSlJ/spawn-history-replay.json` 和 `codex-native-directory-progress-WRcJO3/spawn-attempts.json`。 夹具重新定位更替后的原目录行后，以原提问复跑，首批仍为 4/4，四项均完成，四份报告进入实际父模型，目录内容热冷一致，重开新增模型为零。共核实 21 次业务模型。见 `codex-native-directory-progress-g6691R/spawn-attempts.json`、`spawn-contract.json` 和 `model-verification.json`。

中间制品 `0ad5e7fc040e9…` 的站会样本保留了收尾故障。一个子 Run 完成后，三个输出收集工作陆续结束，原派发未写入终态，同批其余报告继续等待。测试在正常关窗前保存 Store 和窗口。修复后，最终制品复跑真实站会和五项评审，完成汇总与冷重开验证。报告写入恰撞上晚到附属工作由实际 SQLite 竞争回归受控复现。 `codex-native-directory-progress-qo81uR/stuck-carrier-events.json`

定向 Runtime／SQLite／Service 共 61 项通过，覆盖启动受理、忙碌引导的安全检查点、正常收尾时转成同会话新轮、取消与未知、原回执重读和可信预约。Desktop 与共享 UI 的协作、审批和重连回归以隔离模式运行，12 个文件共 261 项通过。两套沿用旧模型参数及已退役等待入口的旧夹具单独保留，各自失败未计入本次通过数。

## 2026-12-03 站会改分工的两次真实桌面运行

同一 macOS 制品 `3df732d68268…` 使用 Codex `gpt-6-luna`、`medium`。普通提问要求两位协作者分别查退款金额和旧平板，先回复站会进展。变更消息要求停掉旧平板排查、交回原金额协作者核深圳补来的流水、另派一位查回滚。两次用户正文一致，区别是原父轮的「引导发送」和原父轮结束后的「发送明确的新轮次」。发出变更时，两位原子 Agent 均在运行且已发起实际模型请求。最初的观察夹具因按钮状态或任务名匹配错过发送窗口，其记录未计入覆盖。

- 当前轮引导。初始输入约 12 秒后点击引导，主 Agent 在同一轮先给初始分工，约 27 秒给出调整后的进展。取消和续作指向原子任务，实际金额模型在原子轮接纳深圳流水指令。新增回滚归同一父轮。旧平板取消结果已进入原轮，剩余两份结果在约 70 秒共同唤起一个续轮，约 80 秒给出汇总。共核实 17 次业务模型。见 `codex-native-turn-reallocation-steer-nzoKjL/evidence.json` 和 `desktop-replay.gif`。
- 另开新轮。初始输入约 30 秒后另开一轮，约 44 秒看到调整后的进展。金额追发进入原子轮，旧平板取消保留原归属，回滚归第二轮。第一批于约 69 秒启动汇总，约 89 秒回复金额与取消结果。第二批于约 91 秒启动汇总，约 110 秒回复完整结论。共核实 24 次业务模型。见 `codex-native-turn-reallocation-new-yVFYh1/evidence.json`、`desktop-replay.gif` 和 `first-auto-summary-before-reply.jpg`。
- 跨轮的两段自动汇总都显示「查看上一段任务回复」。原实窗录制了先出现链接及新计时，再显示汇总正文。冷开点击第一处跳到第一轮初始分工，跳过紧邻其上的第二轮进展。第二处跳到第二轮进展。新模型调用数为零。见 `codex-native-turn-reallocation-link-8FnpCe/link-proof.json`。

## 2026-12-03 跨轮调整与一次汇总复验

macOS 普通桌面候选 `6dc39356532d13f6665f2fed0e9d2a17366c092b3141281f46920b643d3339dc`，测试诊断关闭。两条站会业务提问逐字复用原场景，对照在原退款任务仍在运行时另开一轮委派天河店手续费核对。模型自行选择动作。所有业务模型请求逐次核验为 Codex Responses、`gpt-6-luna`、`medium`。以下时间以发出调整或独立任务的消息为起点，证据在 `dist/acceptance`。

| 场景 | 实际归属与回复 | 证据目录 |
| --- | --- | --- |
| 引导原轮 | 约 18 秒回复调整后进展。停旧平板、新增回滚以及金额追发都由原父 Run 发起。取消结果由原轮接纳。金额原子 Run 确认收到新流水指令，与回滚的两份成功报告在约 76 秒共同开启一个自动轮，约 100 秒给出一份完整答复。20 次真实模型。 | `codex-native-turn-reallocation-steer-RkM78H` |
| 另开一轮调整 | 约 20 秒回复新分工。金额追发进入第一轮的原子 Run，旧平板取消继续归第一轮，回滚归第二轮。两个成功结果和一个已核实取消在约 72 秒一同进入第二轮的一个自动汇总，约 85 秒给出完整答复。21 次真实模型。 | `codex-native-turn-reallocation-new-xbfJWT` |
| 无关新任务 | 约 9 秒回复手续费分工。手续费汇总约 50 秒完成，原退款的汇总约 58 秒完成。原退款两份报告都在同一真实模型输入，手续费报告独立进入自己的自动轮。该样本主模型在退款汇总正文中漏写了旧平板结论，报告在原任务行可读。22 次真实模型。 | `codex-native-turn-reallocation-unrelated-voBRM8` |

三例的 `desktop-replay.gif`、`timeline.json` 和 `acceptance-checks.json` 记录了发出调整、进展、原位汇总、定稿和从原任务打开报告。真实桌面出现「正在汇总子 Agent 结果」，观察期间没有上一段回复按钮或重复回复行，两条调整在已确认后显示「停止『…』 · 已停止」。两条调整的实际主模型输入都有与原停止调用配对的 `observed_outcome: cancelled`。冷开分别保存于 `codex-native-cross-turn-summary-cold-ArlZ1R`、`codex-native-cross-turn-summary-cold-BHQnOG` 和 `codex-native-cross-turn-summary-cold-R5Iqfr`。原汇总正文、可点击的原任务报告及准确取消状态可读，模型执行身份数零增量。

原样复跑无关对照 `codex-native-turn-reallocation-unrelated-7vEJkC` 共 23 个实际模型请求。手续费和退款在约 47 秒、67 秒各交付一次，退款正文覆盖两项原任务。封存输入同时证明手续费轮只接纳手续费报告和三封普通来信。该轮正文提及普通信里的退款进展，后续退款汇总又复述历史手续费结论。最终报告按原批接纳有准入保证，共享会话、普通来信及模型正文提及的范围另行计证。详见 `reply-context.json` 和 `desktop-replay.gif`。冷开 `codex-native-cross-turn-summary-cold-clnGD1` 保留原正文和按派发打开的报告，零新增模型。

用户截图对应第三份无关对照 `codex-native-turn-reallocation-unrelated-YMCm7x`，共 21 个实际模型请求。天河手续费汇总结束 53 毫秒后，原退款两份报告启动一次独立汇总，桌面立即显示相同的通用标题。封存输入保留了此前的手续费报告、比对工具结果和已交付的文字，退款汇总正文因此又列出同一费用差额。收件回执证明手续费报告只接纳一次，退款阶段只接纳原退款及旧平板两份报告。见 `reply-context.json`、`evidence.json` 和 `desktop-replay.gif`。

较早候选的同轮引导样本 `codex-native-turn-reallocation-steer-djpRST` 在 Shell Tool 已进入适配器后接到停止。子 Run 取消，子任务按其附着效果结算为结果未知。现有 owner 恢复条件暂停自动续轮，两份成功报告仍待接纳。这次没有得到完整汇总，保留原证据。确定性回归补核旧报告已经接纳、跨批权限拒绝、未知结果围栏及冷读。另有两项扩展模型呈现断言在关闭本次停止状态补充后照样失败，分别是旧子结果多出 `dispatch_id` 和 Artifact 夹具预期三次模型请求实际两次。

## 2026-12-03 自动汇总开场与子 Agent 消息过程

macOS 普通桌面候选 `ee8313122c48592585268a01a9a67c60793c2336ca30d063c912250ee092cc88` 使用原站会业务提问，测试诊断关闭。以下业务请求逐次核验为 Codex Responses、`gpt-6-luna`、`medium`。时间从用户发出调整或独立任务起算，证据位于 `dist/acceptance`。

| 场景 | 实际结果 | 证据目录 |
| --- | --- | --- |
| 引导原轮 | 约 21 秒回复调整后的进展。新增、停止和追发属于原父轮，金额补充指令进入原子 Run。取消由原轮接纳。两份成功在约 81 秒以一条通知开场，约 100 秒给出完整答复。16 次真实模型。 | `codex-native-agent-opening-steer-CpL8m2` |
| 另开一轮调整 | 约 25 秒回复新分工。金额追发进入原子 Run，旧平板取消保留原归属，回滚归第二轮。两份成功和一项确认取消在约 79 秒开启一次汇总，约 102 秒给出完整答复。含末尾单条工具对照共 22 次真实模型。 | `codex-native-agent-opening-new-ifxVom` |
| 无关新任务 | 约 10 秒回复手续费分工。退款试点约 44 秒交付，手续费约 63 秒交付，各有一条通知和一份答复。各通知只列自身实际接纳的成员。21 次真实模型。 | `codex-native-agent-opening-unrelated-pMylrh` |

`notification-opening-proof.json` 核对实际接纳的 Source、所属 Run、成员和首帧顺序，`timeline.json`、原图和 `desktop-replay.gif` 保留逐步交互。两条调整的确认停止只显示一行，无重复状态正文。跨轮样本追问试点开关，模型实际只调用一次 `files.read`。冷开 `codex-native-agent-opening-cold-gBYwZo` 核实该读取直接显示文件名、父端引导可展开原文，并能从通知成员聚焦准确派发的原回复。沿右栏上滚读原指令，展开该轮处理过程后读到已接收的补充指令，两条各出现一次并保持原序，正文可读。同轮样本冷开 `codex-native-agent-opening-cold-cIPRmh` 核对同一 Source 和两位成员，点击成员聚焦准确原文。冷开均无新模型。

用较早实际完成的 3.8 日志补查样本，沿同一制品重开右栏 `agent-child-transcript-cold-review-20261203.WjGzzH/run-dAE0EU/review.json`，也确认原委派、已接收引导和原报告的准确位置，两条指令各一份。原证据中四个后继模型输入已接纳同一个引导来源，冷开新增零模型。

较早独立对照 `codex-native-agent-opening-unrelated-rG8JOK` 同样按实际报告归属给出两份通知。该次模型从共享历史复述了此前已交付的手续费差额，最新对照按两个批次各自答复。同轮引导另有实窗遇到停止结算为结果未知，既有恢复围栏保留了未接纳的成功报告。`codex-native-agent-opening-steer-3GNBRK` 已确认取消并以正确通知开始流式汇总，原夹具在 180 秒退出时打断该轮。

用户问到复制栏的 33 秒截图来自 `codex-native-agent-opening-steer-qupQbZ`。队列条目生成 156 毫秒后点击「引导发送」，原排队命令被转换，用户消息随后应用到原父 Run。SQLite 同轮序号 12 与 27 为引导前阶段正文和后续回复，序号 13 为实际接收的引导，阶段正文依桌面复制规则没有复制与时间栏。

### 普通排队自动开启新一轮

31 秒截图对应 `codex-native-agent-opening-steer-CpL8m2/frames/00045.jpg`。这次实窗先点「排队后续输入」，153 毫秒后明确点「引导发送」。SQLite 的原 `input.follow_up` 以 `steered_before_apply` 结算，随后由 `input.steer` 在 22:44:46.440 应用到原父轮。截图里分工正文对应的模型已结束，原父轮持续到 22:45:02.240。此前另开新轮对照是在原轮结束后手动发送 `run.start`。

同一桌面候选的普通排队对照 `codex-native-agent-opening-queued-8cHBAh` 使用相同业务提问，提交调整时只点主发送按钮。22:56:48.141 受理 `input.follow_up`（`b2254ca6…`），原轮工作期间只显示队列条目。原父轮于 22:56:52.049 结算，104 毫秒后同一队列命令启动独立新轮（`7301c435…`）。条目随后被一条新轮开场气泡接替。上一轮的分工保留为最终回复，悬停可见复制按钮。主会话没有 `input.steer`。共 12 次真实请求，逐次核验为 Codex Responses、`gpt-6-luna`、`medium`。证据见同目录的 `queue-turn-proof.json`、`evidence.json`、`02a-user-message-in-queue.png` 和 `02b-auto-send-new-turn.png`。以上时刻均为北京时间。

### 同轮引导的正文间距

在两个桌面候选冷开同一份 `steer-CpL8m2` 会话并展开原轮。14 px 字号下，阶段正文底边至引导气泡顶边从 11.2 CSS px 调整为 22.4 CSS px，前一工具区到正文仍实测 11.2 CSS px。`codex-native-agent-opening-cold-k2STui` 与 `codex-native-agent-opening-cold-ADCrGg` 保存原图和 `guide-layout.json`，均无新增模型。另用原业务提问实测 `codex-native-agent-opening-steer-wPw3AX`。引导在原轮运行时接管为一条气泡，实测 22.4 CSS px，随后正常完成本次汇总。共 18 次真实 Codex Responses `gpt-6-luna` 中档模型请求。

### 排队列表的滚动

较早实窗 `codex-native-agent-opening-queued-8cHBAh/02a-user-message-in-queue.png` 录到单条排队即显示滚动条。队列行固定为 30 px，引导按钮的实际高度为 32 px，导致短行出现溢出。修复版 `codex-native-agent-opening-queued-BSxQxs` 在相同业务提问中测得单条列表内容和视口均为 32 CSS px，垂直滚动槽为 0，引导按钮完整落在列表内。队列条目随后独立开启新一轮并正常汇总，上一轮的复制栏可用。此例 21 次实际请求均为 Codex Responses `gpt-6-luna` 中档，详见 `queue-scroll-proof.json`、`queue-turn-proof.json`、原图和 `desktop-replay.gif`。

Chrome 隔离窗口用实际队列组件和同一制品样式展示一条、六条、再回到一条。六条时视口 144 CSS px、内容 202 CSS px，各行完整，滚轮可到达末行并执行删除。回到一条后可见高度和内容高度均为 32 CSS px，滚动位置回到起点。见 `codex-native-queue-layout-6iELBN/layout.json` 和两张原图。

### 会话折叠箭头

使用正式布局的 macOS 桌面候选冷开 `steer-CpL8m2` 原业务会话，实测「用时」箭头在展开前后均可见。已保存的创建组和子 Agent 结果通知依次核对收起且鼠标在外、悬停标题、展开后移开鼠标、再收起四种状态。箭头所在位置和 14 CSS px 占位始终一致，悬停前后标题行矩形一致。点击通知成员仍定位到准确派发报告，冷开过程新增零模型。见 `codex-native-agent-opening-cold-lAC9nJ/arrows.json` 和对应原图。

## 2026-12-04 旧版桌面按邻接归组的对照

普通 macOS Electron 候选 `46c59fd51fd893b8d9e91e6dd7ff58684d9179a7a87f6f8817b88f9637822175` 实际发送原退款站会请求。原两项后台核查仍在运行时，用户另发一条自然的天河手续费核对请求。退款和天河分别收到两份及一份实际报告。两个汇总按通知、流式正文、定稿的顺序接在第二条用户消息下，所有汇总阶段均只有两个可见用户轮。前两段已完成进展保留复制入口，后续两份回复完成后各新增自己的复制入口。两个报告 Run 已保存独立接纳来源，该候选的用户 Turn 归属仍由客户端按相邻位置处理。25 次实际模型请求逐次核实为 Codex Responses `gpt-6-luna` 中档。见 `dist/acceptance/codex-native-agent-opening-unrelated-gQFwYq` 的 `hot-append-proof.json`、`desktop-replay.gif` 及两张 `opening-*-live.png`。

同一制品冷开三份历史真实模型会话。两批独立工作按当次实际交付顺序接在第二用户轮（`codex-native-append-cold-xYhdry`）。跨轮调整的汇总留在第二用户轮，后面另问的开关仍在第三轮（`codex-native-append-cold-JcqaEx`）。明确使用「引导发送」的会话仍只有一个用户轮，补充要求和后到的汇总依次可读（`codex-native-append-cold-KCltgX`）。三个 `cold-append-proof.json` 均核对结果通知默认收起、展开只显示一条竖线、点击进入准确的原子派发、每段都能复制原正文且历史重开新增零模型请求。

定向桌面 DOM 回归 86 项通过，核对真实 Run 投影、挂载节点、阅读锚、复制和持久接管。另一个热态候选 `codex-native-agent-opening-unrelated-6QAi5d` 先收到天河，再收到退款，显示归属相同。该样本退款正文复述了共享历史里的天河手续费，原报告仍分别接纳一次。最终候选的退款正文只提到未完成的天河核对，无重复金额。

## 2026-12-04 持久用户 Turn 归属复验

普通 macOS Electron 候选 `39e18f9b64225435d5e752700584427d6da6b6691ea4631e0ddf640505bed13e` 先接收退款站会请求，在两位子 Agent 正工作时再接收独立天河核对。这条实窗共有 22 次真实 Codex Responses `gpt-6-luna` 中档请求。退款、天河两批先后到达，三份实际报告各按原派发入账。两批的接纳命令、公开 Run、历史通知和桌面各段均使用第二条用户消息的 Turn ID `1cb80ba5…`。每条通知先于自己的回复，两条用户输入和四段已交付回复的读取、复制均通过。天河回复还引用了共享历史中已交付的退款结论，模型档案核实两批报告来源各自准确。证据见 `dist/acceptance/codex-native-agent-opening-unrelated-DJ3bmr` 的 `durable-turn-proof.json`、`native-public-turn-view.json` 和原始窗口帧。

第一个另开轮调整样本 `codex-native-agent-opening-new-bcRAfz` 实际触发新增、取消和向原子 Agent 追发。停止发生时原 Shell Tool 已进适配器，子 Run 取消，操作状态保留为结果未知。原恢复围栏暂停自动汇总，另两份已成功的报告保留为待接纳。此样本不能用来证明最终结论的归属。

另开轮调整复跑 `codex-native-agent-opening-new-F1FCN3` 使用普通候选 `192332e971daea7d6d68d3a9bf45ab0b50cdaf4b486ab062fcc63f35c8114c15`，逐次核实 19 个同配置实际模型。用户新消息后先看到进展，原金额任务接收补充，旧平板确认停止，回滚新派发完成。两项成功和一项取消共同出现在一条通知中，通知及随后完整答复均接续第二个持久用户 Turn `cfe212ad…`。已交付进展的复制入口仍可使用。见 `durable-turn-proof.json`、`04-summary-start.png` 及实际读取原报告的 `07-original-report.png`。

最终普通候选 `256b44fd5992b97819187578c0c7472a166955c18e96a11e07d0190702815925` 分别冷开调整和独立两份真实历史。热态保存的 Turn ID、通知顺序及精确报告入口都保持，逐段实际点击复制，分别取得 3 段和 4 段原正文。两次重开均为两个用户轮、零新增模型请求。见 `codex-native-append-cold-evEahI/cold-append-proof.json`、`codex-native-append-cold-CQBQGX/cold-append-proof.json`。Store 的 48 项回归还核实排队用户输入优先、之后第三个用户轮不改旧归属、错误来源和后到 Turn 无法伪作原归属、超过 200 条后的只读分页。Desktop 及共享 UI 定向 218 项和 Service 9 项通过，打包服务的 `getRun` 同时返回原派发和新 Turn 两项身份。

### 连续子 Agent 操作与结果通知对齐

普通 macOS 候选 `b4b1881b6860a8b252eb52f74ff3d661b53e532abf936e6a26877e54e29ad267` 冷开相同的 `new-F1FCN3` 真实模型会话。停止、补充工作和回滚新派发首次呈现为默认收起的「子 Agent 操作 · 3 项」。展开按原顺序读取「已停止」、补充指令及回滚状态，实际进入准确回滚子详情。重新打开组后原已展开的补充指令仍可读取。结果通知在收起、悬停、展开和再收起四态下，图标左缘与普通工具、用时及正文同列。旧候选与新候选相比，起始侧偏移从 8 CSS px 降为 0，展开竖线与信封图标中心对齐。冷开新增零模型。见 `codex-native-report-row-alignment-pVptxv` 和 `codex-native-report-row-alignment-vQiAPk` 的 `opening-alignment-proof.json` 与原图。

同一候选重新跑真实桌面「另开轮调整」样例 `codex-native-agent-operations-new-J0q5zF`。归档逐次核实 23 次模型调用均为 Codex `gpt-6-luna`、思考中档。默认收起的两项组在运行中实际点开，第三项到达后沿用同一组头和用户 Turn，保留展开状态。确认停止、同一运行收到补充、回滚任务从工作中到已完成，折叠重开后补充指令仍展开，子任务入口打开原报告。见 `operations-proof.json`、`evidence.json`、`operations-first-3-items.png` 和 `operations-settled-expanded.png`。

Desktop 和共享 UI 的 6 份定向用例共 158 项通过，覆盖单条直显、组内补充指令、从两项到三项的阅读选择与键盘焦点、正文和不同 Run 的边界及实际 HTTP 投影。

图标调整后，普通 macOS 候选 `5d26c7558c49ae2b71867ee8b7f26e63a93eb81f054892b90e676ba3804671f8` 冷开同一 `new-J0q5zF` 会话。组标题依操作顺序使用旧平板紫星、部分退款蓝花和回滚账务绿菱，与组内三行的形状和颜色一致。203 帧开合采样中组头图标保持尺寸和位置，键盘展开、查看原补充指令和打开原回滚报告均通过。新增零次模型请求。定向回归 96 项通过，含同一子 Agent 多次操作时组标题仅展示一次图标。见 `codex-native-agent-operation-icons-fixed-zby1TA/operation-icons-proof.json` 及对应桌面截图。

## 2026-12-04 等待与接续时的复制行

普通 macOS Electron 候选 `97cae060b14c38a788e00faeebf805f00d7a97b1cbff2fea46a9b046aed6b14e` 使用原退款站会和独立天河手续费业务问法。封存的 34 次请求逐次核实为 Codex Responses `gpt-6-luna` 中档。通过普通桌面发送，模型自行派发与交付。下列目录均位于 `dist/acceptance`，保存完整窗口录屏 `desktop-replay.mp4`、原始截图及 `reply-copy-proof.json`。

| 场景 | 真实桌面结果 | 证据目录 |
| --- | --- | --- |
| 同一轮等待并接续 | 分工答完后显示复制与时间，两位子 Agent 继续工作。两份结果接纳到原用户 Turn，汇总正文出现前旧栏已退出 DOM 和布局。流式和结算交接期间旧栏保持收起，终稿交付后在原轮末尾出现一处复制栏，实点复制得到准确原文。13 次模型请求，约 60 秒录屏。 | `codex-native-turn-reply-copy-single-yErBdr` |
| 另开一轮 | 第一轮分工结算有复制行。第二条普通发送创建新轮，新分工结束后也观测到复制行。退款报告接入第二轮时先收起该栏，退款汇总完成后复制行出现在退款结论下方。天河报告接入同一轮时再次收起，天河定稿后在末尾恢复。第一轮复制入口沿原位保留，两处最终入口均实点核对原文。21 次模型请求，约 101 秒录屏。 | `codex-native-turn-reply-copy-split-7TzPhP` |

三次接续均录到首个汇总正文出现前的状态。实窗布局采样中，旧复制栏由 28 CSS px 变为 0，原正文底部附加高度由 39.2 CSS px 变为 0，原栏外侧的 8 CSS px 底部留白同时移除。三次终态后的重新挂载分别发生在结算后 160、197、141 毫秒。这些是实窗采样值。早期候选 `codex-native-turn-reply-copy-single-xfJMPE` 和 `codex-native-turn-reply-copy-split-rdqtqg` 曾在汇总正文先保存、Run 仍进行时短暂出现只有时间的行。最终候选的三次接续均通过此项逐帧检查。

最终候选的普通分工段另观察到三帧只有时间节点，分别在普通 Run 结束前 7、22、24 毫秒。采样中这些节点未取得默认显示资格，完整复制栏在普通 Run 结束后出现。普通回复的这一过渡与本节自动汇总的三次接续分别计证。见两例 `reply-footer-frames.json` 和分轮样本的 `observed-copy-timing.json`。

### 自动汇总的独立过程行

普通 macOS 候选 `c0ddd8866c7c8387192ceb109260491b50292811658ff2e3615580549784c19f` 冷开分轮样本的原真实历史，保留原 21 次模型记录，新增零次模型请求。两段自动汇总均直接接在第二轮内。退款通知下直接显示「已思考」，实际展开后可读其摘要；两条结果通知仍可分别展开并打开准确的旧平板和天河子报告。两轮末尾的复制入口均实点比对原文。见 `dist/acceptance/codex-native-direct-summary-cold-bBLw7i/direct-summary-cold-proof.json` 及 `01-internal-trace-open.png`。

同一候选另用原退款问法实跑 15 次 Codex `gpt-6-luna` 中档请求。汇总样本此次只生成正文，未命中驱动要求实际产生思考或工具过程行的断言。保留的 24 次实窗采样均无外层折叠，其中 22 次显示静态汇总状态。见 `dist/acceptance/codex-native-summary-direct-single-rw4Fz9` 的 `viewport-layout-samples.json` 和 `desktop-replay.mp4`。87 项共享 UI 和 Native 回归覆盖已有思考及工具的汇总段从进行中到完成的接管、冷读和独立展开。

### 同候选的全场景复验

普通 macOS 候选 `c0ddd8866c7c8387192ceb109260491b50292811658ff2e3615580549784c19f`。业务问题从普通输入框提交，模型实际请求核对 Codex Responses、`gpt-6-luna`、`medium`。下列路径相对 `dist/acceptance`。技术 Run、可见用户 Turn、模型实际接纳的报告和最终答复正文各按对应记录核实。

| 场景 | 当前候选实窗观察 |
| --- | --- |
| N1 简答和单项委派 | 3 次真实请求确认试点为 2026 年 12 月 8 日 09:30（北京时间），出处 `release/current.md`，没有派发。单项排查发出 1 位子 Agent，9 次真实请求，完整结论指出 3.7 缺少 `SUCCEEDED` 映射，附请求 `RQ-PILOT-0147`、原样例和代码位置。进展和报告后的结论接在同一条用户消息下面。`codex-native-brief-lPv3r8`、`codex-native-narrow-rZfePK`。 |
| N2 多项并发与批量结果 | 站会四位错峰完成，首份已保存报告可提前打开，切走切回保留输入草稿。一个自动续跑真模型接纳四份报告，桌面显示一条四成员通知和一份完整汇总。重开请求增量为 0。五方向样本在首份结果前实际发出五位，窗口同时显示五个工作中，没有子任务排队或重复任务行。现有容量驱动对旧界面「无独立结果通知」的断言失败，原帧保存本契约要求的一条结果通知。七方向对照中真实七位均在首份结算前启动。未指定委派的发布评审独立对照使用 5 次真实请求自行交付，未产生子任务。`codex-native-handoff-46spoT`、`codex-native-capacity-FSFeiB`、`codex-native-guide-queued-jhADZC`、`codex-native-review-odtLR6`。 |
| N3 追问进度和流式到达 | 追问时金额、回滚已完成，兼容、客服仍在查。主 Agent 答复区分子工作终态和报告尚未接纳，随后完整汇总。另有 27 次模型的实窗命中正文输出中旧端兼容完成，前 429 毫秒和后 271 毫秒为同一段增长的正文。主 Agent 在该段结束后的安全检查点接纳旧端报告。以后又接纳金额和回滚结果，始终只有一个可见用户 Turn。业务答复仍依次展示了一页完整评审、旧端补充和第二份一页评审，同一工作出现两份完整稿。`codex-native-progress-skTI3L`、`codex-native-missing-5Vn6VX/active-body-overlap.json`。 |
| N4 两件独立工作 | 同窗先问退款站会，再发独立财务问题。58 次真实模型请求保留两条用户消息，财务两份报告由活动用户 Run 接纳，退款四份报告由另一次技术 Run 接纳。财务先给出手续费和到账差，再明确材料不含实际导出时间。后到退款汇总额外重述广州、深圳月结的金额和时间，构成正文串批。该汇总实际模型输入含财务的已交付历史，当次新接纳来源仍只有退款四项。另一个天河手续费对照的两份自动汇总均归第二条用户 Turn，分别交付原专题，退款只说明天河仍在查。`codex-native-interruption-idle-0VCN5J/summary-context-scope.json`、`codex-native-timing-split-fkFUqg`。 |
| N5 单项和根轮停止 | 主轮空闲时取消客服，三位兄弟完成。中间正文说「已请求停止」，最终正文确认已取消并只汇总三项。活动轮停止客服的样本发生 `outcome_unknown`，四位兄弟成功，唯一主用户轮结束，两份成功报告保留待接纳且 360 秒观察未自动汇总。整轮停止终结原父轮和三份已运行工作，第四份回滚创建已持久受理后在派发前取消，零子模型。对应工具热态及冷读都显示「受理结果未知」。`codex-native-stop-idle-EImtzJ`、`codex-native-stop-active-RtizpY`、`codex-native-root-stop-batch-n7HeZ7`。 |
| N6 在途补充与空闲续作 | 正在查 3.7 的子 Agent 在同一个子 Run 的 4 次后续真实输入中收到 3.8 补充，右栏只显示一次原补充正文。父方引导在子模型运行中受理，8 个已开始的读操作结束后，准确引导先持久保存，再进入下一实际模型请求。桌面从用户队列点击「引导发送」时，第二条气泡仍在原用户 Turn。普通排队发送的对照生成真实第二轮。另一例原工作完成后续作，使用原子会话的新工作，两派发同名且冷开均定位到精确原报告。`codex-native-guide-active-work-p7zKOe/exact-current-proofs`、`codex-native-timing-steer-XGhAzx`、`codex-native-timing-queue-xv1rEg`、`codex-native-follow-hbLDq2/exact-current-proofs`。 |
| N7 普通来信与业务问答 | 空闲子 Agent 的转告显示「已发送」。6.081 秒内没有新子 Run 或模型请求，有新凭证并续作后，下一条子 Run 准确收到原来信。真正两封子→父阻塞来信由同一个活跃父 Run 依实际来源接纳，正文与 Tool 准确一致，零人工审批和自动审核。单独问卷样本实际选「按支付时间」，准确依据进入 2 次父模型。`codex-native-mail-idle-action-in-message-inEVYz`、`codex-native-mail-blocker-active-r0R32e/exact-current-proofs`、`codex-native-mail-blocker-active-lS6uQ0/exact-current-proofs`。 |
| N8 文件与人工批准 | 工作区内样本一次保存差异 CSV，广州两项金额各差 2.50 元，深圳到账时间差 23 分 44 秒。两份原账未改，冷开实际点击产物，独立 Native 预览正文与原 365 字节一致，请求 `23→23`。主 Agent 在同一用户轮显示了三段近似进展，最后一次才给交付结论。外部底稿样本实际批准广州原工具、拒绝深圳原工具。深圳被拒的动作零派发，父答复准确标明深圳无法查，CSV 只含广州已核实差额。另在实际广州审批卡可见时，经正式 Native 权限命令撤信。原卡退出可操作状态，原 Tool 失败、审批终结且零派发，两份报告待接纳。`codex-native-finance-workspace-handoff-fuXjfb`、`codex-native-external-desk-current-mVfeTt`、`codex-native-external-tighten-current-JbnPWt`。 |
| N9 切换、重连和冷开 | 在原报告可读时实际切走再切回、重连，订阅代际 1→3。汇总正文流式 42 字时再次重连，代际 3→5，原消息 ID 保持且继续增长至少到 68 字，随后实际定稿。草稿恢复、通知和 Turn 归属准确。同轮站会与独立两批的冷开均为零新增模型请求，实际复制内容与原答复一致。`codex-native-timing-reload-OfinQv`、`codex-native-timing-cold-g6pIli`、`codex-native-timing-cold-43s15Q`。 |

站会、独立财务插入和工作区对账的原窗口帧分别按实际采样时间编码为对应目录的 `desktop-replay.mp4`。各目录保留 `report.json`、`timeline.json` 或对应的观察记录，以及可用的 `model-verification.json`。

用户新开一轮调整退款计划的隔离实窗使用原场景提问，包含旧平板停止、给原金额子 Agent 追加材料、另派回滚，34 次真实模型。金额子 Agent 在续作真正受理时已完成，当次走同子会话的新 Run。最终报告与汇总归第二条用户 Turn。`codex-native-timing-reallocate-kQy17P/message-timing-audit.json` 保存消息及复制栏的实际归属。冷开取消样本展开四成员通知，只显示一条竖向引导线，确认客服为「已取消」。该通知箭头在收起移开、悬停、展开移开、再收起移开四态的 opacity 实测为 `0 / 1 / 1 / 0`，自动汇总没有外层折叠。见 `codex-native-stop-idle-EImtzJ/cold-result-geometry.json` 和原窗口截图。

同一改派历史普通冷开时，实际目录查询隔开停止和后两项子 Agent 操作。续作和新派发组成两项组，组头与成员图标一致，整行可展开。结果通知的信封和正文左缘在开合四态零位移，展开只有一条 1 CSS px 引导线。冷开零新增模型。`codex-native-operation-layout-cold-BXlJP1/operation-layout-proof.json`。

独立天河批次在退款自动汇总流式正文仍增长时到齐，报告就绪比退款汇总结束早 8 毫秒。两份报告由独立技术 Run 接纳，均归第二条真实用户 Turn。另行观察同轮引导、跨轮调整及两批次错峰的各次起止，等待时旧复制／时间存在，通知首帧两者均已移除，完结后 145–236 毫秒重新出现在最新正文。两批紧接时未观察到在 84 毫秒的间隔插入复制行。见 `codex-native-timing-split-early-7Uw0Hj/message-timing-audit.json` 及相应会话的 `observed-copy-timing.json`。

原单轮和独立任务分轮分别真实复跑 13、21 次请求。三次接续的旧回复在等待时复制栏高度 28 CSS px，上方间距 11.2 CSS px，正文以下至回复内容底部 39.2 CSS px，回复外底边距 8 CSS px。通知首帧原回复的上述四值均为 0，定稿后恢复同值。三次终稿复制栏分别在执行结束后 166、169、157 毫秒挂载。分轮的第一轮复制行始终保留。见 `codex-native-timing-single-thV4tw/observed-copy-timing.json`、`codex-native-timing-split-QyAeei/observed-copy-timing.json`。另一份独立工作样本的两次接续重复测得相同几何值，见 `codex-native-timing-split-hHjaZB/copy-layout-proof.json`。

| 故障或兼容场景 | 当前候选观察 |
| --- | --- |
| X1 已知失败 | 源资料缺失与终态失败分别复验。缺客服文件的样本保留来源与正式话术未核实，另用隔离代理对准旧端子模型造成实际终止性传输故障。原失败与三份成功一起汇总。父模型后来对明确失败的旧端做了新派发，第二次通知来自该新派发。原失败及成功的条目均选中正确的子 Agent 标签，但右栏每次仍在加载。无故障候选重开同一实际历史后，两条各等 24 秒仍不能加载正文，模型请求无增量。`codex-native-X1-transport-qdTeTp`、`codex-native-X1-cold-open-kyclAg`。 |
| X2 结果未知 | 单项停止得到准确的子任务 `outcome_unknown`，四位兄弟成功，父 Run 未自动唤醒。两份待接纳报告冷开仍可读。独立外部故障中保留广州已结算、深圳效果未知，冷开从原广州任务行打开报告、草稿保持、真实模型 `19→19`。全未知变体在两份预览写出且两个原 Shell Job 仍在途时终止隔离执行进程，冷开两原子任务都显示结果未知，源文件和两份预览哈希保持，真实模型 `14→14`，原 Run 身份保持，零自动续跑。`codex-native-stop-active-RtizpY/x2-cold-current/x2-mixed-cold-proof.json`、`codex-native-x2-mixed-unknown-CEoGhu/x2-mixed-unknown-proof.json`、`codex-native-x2-all-unknown-RX8cdB/x2-all-unknown-proof.json`。 |
| X3 生产期限 | 隔离代理在准确子请求已取得真实 Codex 上游响应后暂停递交。正常 1,800 秒期限保持。旧版兼容的原子 Run 与派发于激活后 1,800.037 秒以 `child_deadline_exceeded` 取消。原父已经结束，四份状态及报告归一次技术续跑并接续原用户 Turn。首个汇总模型实际收到准确取消来源，定稿正文保留 3.8 验证缺口，但没有交代该子工作已超时。普通冷开仍有完整正文和一条可展开通知，原模型执行身份 `38→38`。本例命中模型等待期限，未重跑长时 Shell 在途效应期限。`codex-native-X3-deadline-TJx1o4/verified-original-deadline-source.json`、`codex-native-X3-cold-open-NuuVzH/report.json`。 |
| X4 续轮授权 | 在隔离样本准确延后真实子响应，经正式 Native 权限命令撤信。四份报告保存为待接纳，根业务模型 `9→9`。恢复信任后原四个来源各接纳一次，只有一次自动续跑，根模型 `9→12`，桌面主答复可读。受信宿主明确不给空闲续轮授权的隔离对照中，实际子结果仍保存，后续普通用户轮接纳。见 `codex-native-X4-controlled-Cq2pLi/report.json`、`codex-native-X4-trusted-host-no-grant-ETsVYY/report.json`。 |
| X5 活动重开与恢复 | 活动重开保留原执行进程、原父 Run 和原子派发，各子工作自然完成。终止独立 Service 后重开时，正式启动恢复在原 Run 产生真实新模型请求，原派发只有一次。显式恢复因自动恢复已占用原 Run 返回 `run_resume_busy`。第三次样本继续观察至父答复及结果汇总均结束，普通冷开原模型执行身份 `48→48`。人工恢复的成功分支未命中。`codex-native-X5-active-cold-VwaWsp/report.json`、`codex-native-X5-explicit-recovery-MSRdhw/report.json`、`codex-native-X5-completed-cold-OxRwvW/report.json`。 |
| X6 旧历史 | 普通候选冷开旧制品真实历史，展开保留的「等待子 Agent」记录，两个原正文可读，目标样本新增模型 `8→8`。另开原先在途的真实旧记录，保留已有计数 `1→1` 及一项未知、两项取消的原身份，未发生跨版本续跑。`codex-native-X6-old-completed-NwT7QB`、`codex-native-X6-old-inflight-raMbV1`。 |
| X7 同名和直属边界 | 同名的两个工作目标分别精确打开原派发报告。两个独立普通会话各有一位实际子 Agent，17 次真实请求。留在天河问能否请南山原协作者继续，实际答复要求回原会话，零跨父工具、派发或来信。当前实际子模型目录无再委派工具，普通主请求未提供 `wait_agent`。`codex-native-follow-hbLDq2/exact-current-proofs`、`codex-native-x7-cross-chat-Ze4PiZ/cross-chat-proof.json`。 |
| X8 首帧与停止 | 实际点击停止的自然样本中，第二份报告在停止受理前 86 毫秒已经接纳，首帧展示两项符合当时记录。停止自动汇总后没有该段正文及新模型，但已交付的原进展丢失复制和时间，冷开后悬停也没有恢复。另一受控实窗只延迟兄弟报告的接纳，仍使用真实模型。点击停止时首份已接纳、第二份保存但未接纳。热态、无故障候选冷开都只显示第一份，客服原报告仍可从原任务打开，冷开模型身份 `17→17`。该样本同样冷开可见旧复制行未恢复。`codex-native-timing-first-stop-kBFzHY/observed-copy-timing.json`、`codex-native-timing-cold-SxHSXs/cold-timing-proof.json`、`codex-native-X8-current-controlled-g5mgBA/cold-verified-boundary.json`。 |
| X9 受理回执中断 | 对真实创建分别截断首次回执、截断首次及原身份的查回回执。单丢查回同一操作及派发。双丢原操作仅受理一次，准确 `accepted:null` 进入主模型，普通窗口热态和冷开均显示「创建子 Agent · 受理结果未知」，冷开零新增模型。自然追加凭证要求续作时，双丢显示准确的继续工作未知状态。创建拒绝走受信 Service 和 Client 的审批上限独立复验，原动作零派发，普通桌面当前路径没有相同创建审批卡。`codex-native-X9-ONE-LsfSA1`、`codex-native-X9-TWO-qq6gB1`、`codex-native-X9-cold-open-c5JWWU`、`codex-native-X9-FOLLOW-UP-maEHCj`、`codex-native-X9-trusted-denial-mii2J3`。 |

X1 对相同原档调用正式目录读取时返回 `service_unavailable`。用同一已保存批次取出的数据验证 Service 严格 Schema，确认续派记录带了通用 Run 投影中的 `agentContinuationOf` 和 `conversationTurnId`，后台目录不接受这两个字段，导致同一目录内兄弟详情也无法加载。相关读取边界见 [后台目录 Run 投影](../../../../packages/agent/src/storage/sqlite/background-directory.ts#L134) 和 [后台执行响应 Schema](../../../../apps/service/src/http/schema/index.ts#L1927)。

定向测试通过 129 项，其中 86 项共享 UI 回归、43 项提交报告与接纳顺序回归。以上模型答复质量和窗口异常以对应原始实窗证据为准。

## 2026-12-04 汇总目标、创建确认与桌面恢复复验

普通 macOS 候选 `277311e650da53170e51826eb38baa45507b7054fa6880b4275379a96ff880a2` 使用 Codex Responses `gpt-6-luna`、中档推理和原自然提问。协作事实随新的派工回执和报告接纳，固定系统提示、工具目录和 Loop 保持原序。首轮试改 `d711f1e5` 只在首份报告中保留原任务摘录，`codex-native-interruption-idle-fCDwuK` 仍把退款报告续轮答成财务问题。最终收齐的报告也封存准确回复目标。新候选用空闲发送与活动期间普通发送两条路线复验。

| 场景 | 实际结果与本机证据 |
| --- | --- |
| 一份完整退款评审 | 先交付进展，三位子 Agent 齐备后一次自动续段交付一页结论，同一可见用户 Turn。20 次真实业务请求，其中主 Agent 8 次。`codex-native-missing-vLvIBl/report.json`。 |
| 独立财务插入 | 空闲发送及活动期间普通发送均形成两条真实用户消息。两批报告各按原派发接纳，结论依次接续第二个用户 Turn。退款结论保留发布相关的对账风险，独立财务订单、实际差额和结算时间差在财务回复中交付。活动样本财务续段还明确更正上一条对结算时间差的描述。分别 37、35 次真实业务请求。`codex-native-interruption-idle-CTPhdL/report.json`、`codex-native-interruption-HRcxsT/report.json`。早一次复跑未在首次普通回复结束前形成独立财务轮，不计为两批对照。 |
| 复制和时间 | `d711f1e5` 普通候选分别实测等待、接续移除占位、完整回复接管，以及真实点击停止之后原位恢复。停止样本的自动续段已发出一次真实请求但无正文。冷开实际复制逐字核对，新增请求零。两条合计 30 次真实请求，均自然合并两份报告。本轮未命中停止时一份已接纳、另一份已完成未接纳的窄窗。`codex-native-timing-first-stop-fast-HJG0ba/observed-copy-timing.json`、`codex-native-timing-stop-visible-8VsIz7/observed-copy-timing.json`、`codex-native-timing-cold-n9qxbR/cold-timing-proof.json`。 |
| 连续创建和停止 | 最终候选真实场景保存回滚演练的准确已受理、启动前取消回执，子 Run 为零；10 次真实请求，窗口正常退出。`e237f653` 以相同桌面投影冷开另一份真实样本，五项创建原序同组，回滚是静态「启动前已停止」；另一项受理未知可展开，未新增模型。`codex-native-root-stop-batch-Q9hFFq/report.json`、`codex-native-issue04-final-cold-AIHE1w/issue-04-final-cold-proof.json`。 |
| 子报告右栏 | `d711f1e5` 普通候选冷开旧真实存档，原失败任务、独立成功任务及同一子会话的下一次派发均在 0.5 秒内定位，后续报告再停留 25.5 秒仍可读；请求不增。另由 Desktop 集成测试验证错误与准确重试。`codex-native-issue05-fixed-Ob8UQr/report.json`。 |

Provider 实际缓存用量以父侧业务请求汇总。原问题样本对最终样本，退款评审命中 55.58% → 37.41%，未命中输入 67,205 → 56,533；独立财务插入命中 35.74% → 46.30%，未命中输入 189,892 → 98,140。真实执行路径长度不同，无法据此承诺命中率提升。模型工具定义摘要一致，跨技术 Run 的本地请求在同一处动态运行块分叉，最终退款评审的单次自动汇总读取 Provider 缓存 0 tokens。明细 `codex-native-interruption-idle-CTPhdL/cache-comparison.ndjson`。本轮 218 项定向回归、全仓类型、文档、边界与公开 API 检查通过。

## 2026-12-04 跨 Run 的会话前缀复用

对照 `277311e650da…` 和 `586bcc33bcd7…` 两个普通 macOS Electron 候选。逐次核对业务请求均为 Codex Responses `gpt-6-luna`、思考中档。同一场景沿用相同自然提问，通过桌面发送。缓存用量取原在线响应的 `cached_tokens` 和 `input_tokens`。前缀项数取封存请求经现有 SDK 和生产 Codex 请求转换的离线复演，每个对照的系统指令和工具定义在跨 Run 两侧均逐字一致。复演没有发出网络请求。普通场景首轮的上游预热状态有差异，百分比是实测样本值。

| 进入新 Run 的首个父模型请求 | 旧版输入前缀 | 新版输入前缀 | 旧版缓存命中 | 新版缓存命中 |
| --- | ---: | ---: | ---: | ---: |
| 订单客服口径追问 | 0/12 项 | 17/17 项 | 6,272/13,627（46.03%） | 12,800/13,464（95.07%） |
| 同一订单的值班交接 | 0/14 项 | 22/22 项 | 6,272/13,777（45.53%） | 13,696/13,941（98.24%） |
| 退款站会自动汇总 | 0/47 项 | 29/29 项 | 0/29,369（0%） | 0/30,007（0%） |
| 退款站会自动汇总复跑 | — | 18/18 项 | — | 9,856/35,234（27.97%） |

普通场景的三条实际用户消息各开一个用户轮，追问及交接回复沿用了之前确认的订单 `R-7190` 和旧平板 `3.7`。见 `codex-native-timing-ordinary-context-yCeOLH` 和 `codex-native-timing-ordinary-context-VXwxSp` 的 `ordinary-cache-proof.json`，以及新版 `ordinary-turn-3-completed.png`。

退款站会两次新版实窗均先交付进展，原四份报告各接纳一次，完整汇总由一次后台 Run 生成并接续原用户 Turn。模型归档核对了每份报告的来源、原派发和原用户请求。冷开后报告及答复保留，未新增模型请求。复跑的金额报告注明桌面测试环境中未找到 `bun`，所引用的材料测试未运行。见旧版 `codex-native-handoff-h5iBMb` 与新版 `codex-native-handoff-p5WhwA`、`codex-native-handoff-fxvsaP` 的 `report.json` 和新版 `settled.png`。

旧版分叉从 Planning 消息正文的 Run UUID 开始。新版两类场景的请求都保留了完整上一请求前缀。上表两次自动汇总在上游分别命中零与 9,856 tokens。总证据见 `dist/acceptance/subagent-run-cache-20261204/cross-run-prefix-and-usage.json`。定向回归核对了动态规划状态、权限校验、报告归属和旧封存请求恢复。

### 同一自动汇总场景的串行复跑

沿用候选 `586bcc33bcd7…` 与退款站会的普通用户原话，串行跑了五次 Codex `gpt-6-luna` 中档。各场窗口结束后再提交下一场。相邻场次从末个模型完成到下场首次派发间隔 16.639–20.609 秒。三次形成一次自动汇总，四份报告各按原派发接纳一次，答复接续原用户 Turn。下表的间隔单独测量同场前一父模型完成至首个汇总请求派发，期间子调用按派发时刻计数。

| 本机样本 | 上一请求前缀 | 上游命中 Token | 间隔 | 间隔内子业务／审核请求 |
| --- | ---: | ---: | ---: | ---: |
| `codex-native-handoff-AdLBmY` | 19/19 项 | 9,600/31,943（30.05%） | 33.626 秒 | 7／3 |
| `codex-native-handoff-eaQgKo` | 22/22 项 | 8,960/25,717（34.84%） | 22.371 秒 | 5／1 |
| `codex-native-handoff-LEXEwx` | 21/21 项 | 6,272/34,965（17.94%） | 37.613 秒 | 4／4 |

另两次未形成跨 Run 自动汇总。`codex-native-handoff-CbecbH` 在仍活动的原父 Run 接纳四份报告，同一 Run 内一对请求保留 57/57 项前缀，间隔 0.302 秒，仍命中 0/30,913。`codex-native-handoff-20VuIY` 有一项子 Shell 结果未知，只接纳了三份成功报告。Codex 串行样本没有复现跨 Run 自动汇总的 0%，同 Run 样本则表明零命中也会发生在保留完整前缀的情况下。证据见 `dist/acceptance/codex-serial-cache-20261204/serial-codex-evidence.json`。

同一候选的 DeepSeek `deepseek-v4-flash` 中档对照保留 28/28 项上一请求消息，首个自动汇总命中 20,608/60,714（33.94%）。相邻父请求间隔 102.067 秒，期间派发 38 次子业务和 31 次子审核请求。上述请求的拼装记录均保留完整前缀，实际命中取自各自的在线响应。样本的间隔、并发请求和请求长度不同，无法据此确定上游缓存未命中的原因。证据见 `dist/acceptance/deepseek-native-handoff-gs3az7/deepseek-cache-proof.json`。
