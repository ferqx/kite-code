# 授权溯源 / Authorization Traceability

[写入比较](../../packages/agent/src/execution/file-write-evidence.ts)只补充审核事实。工作区调用路径由原执行根核对，历史完整回执及当前原生字节比较同时要求独立文件身份。当前用户明确指定的同目录备份可由任一已授权工具生成；宿主核验当前完整字节并绑定原读取基线，变动时原审核失效。不得以相同后缀、模型说明、Shell 输出或归档前的旧版本当作证据。归档的 Model 调用清单仍和原执行、参数摘要及 artifact 归属绑定。

[统一工具审批](../plans/2026-12-30-unified-tool-consent.md)中，普通工具默认「允许一次」。可复用时提供「允许后续执行」，在同一会话的主 Agent 和符合条件的直接子 Agent 间生效，包括稍后加入者。核实网站来源或应用后，审批卡只提供「允许访问此网站」或「允许操作此应用」和拒绝。授权在当前会话内有效，切换来源或应用时单独确认。

[脱敏轨迹导出](../../apps/desktop/electron/trajectory-diagnostic-export.ts)沿用原会话与固定快照读取权限，单独构造仅供离线排障的包。导出诊断与复制材料互斥，不增加第三方 Trace 权限，不启用网络发送，离线文件不授予原记录或执行权限。

状态：active
读取时机：修改授权逻辑、安全审计、CLI/TUI 授权入口变更时
验证：`bun test packages/agent/test/isolated/permissions/policy.test.ts apps/service/test/isolated/shell-configuration.test.ts apps/service/test/isolated/web-permissions.test.ts packages/agent/test/isolated/execution/authorization-check.test.ts`。

## 跨模式决策与复用

受管来源的普通工具从当前消费者取得独立执行授权。以下待决连接交接只适用于仍持有独立连接 Job 的宿主。同一服务的待决连接仅在原工作、来源、同一模型步骤和实际委派均匹配时可交接。借用路径只执行已核实的本地搜索，连接尚未发布时不授予远端操作。动态定义由[原持有者](../../packages/agent/src/execution/definition-owner.ts)核实。共享查询按[原答复和当前策略](../../packages/agent/src/storage/sqlite/task-read-group.ts)分别判定，旧肯定证据不得越过当前限制。拒绝关联键独立于可变的只读许可。

默认 general 子任务继承父任务已选择且仍有效的 MCP 来源，主任务无需预先建立连接。宿主以实际执行者的连接、目录代次和工具版本生成登记证明。两级策略对同一次调用取交集，已核验的读操作范围、接受者、拒绝和撤销继续生效。角色限制或来源不一致时不发布对应能力。详见[宿主装配](../../apps/service/src/mcp-configuration.ts)及[生命周期](../../packages/agent/src/mcp/README.md#同轮申请和子任务借用)。

受管 MCP 在 Auto 模式下使用宿主已核实的用户操作、当前安装或工作区信任。Service 仅为已发布、当前可见且注册匹配的普通业务调用提供信任依据。Auto 在硬性限制、工作区信任和人工条件之后，由[权限策略](../../packages/agent/src/permissions/index.ts)批准符合条件的调用。派发快照记录 `policyTrust: mcp_user_authorization` 和 `policyTrustFingerprint`，不产生模型回执。操作指纹、实时注册及可用的来源授权摘要参与权限版本。明确要求审核、材料不完整或缺少信任依据时仍走原审批流程。父子权限分别裁决，同效果拒绝仍在派发事务中核对。原人工 grant 不扩大。出队后按原执行、参数、控制和撤销事实再次核验。见[执行路径](../../packages/agent/src/execution/dispatch/tool.ts)和[权限测试](../../apps/service/test/isolated/mcp-manager-permissions.test.ts)。

同一会话已批准的受限 MCP 查询，在来源、主体、账号授权、工具定义和参数边界均未改变时可跨传输重连复用。每次执行仍绑定新的连接及实时目录，重连不恢复旧执行。变更账号、授权范围、工具能力或撤销已有许可后，原许可不能用于新的请求。参见[许可候选测试](../../packages/agent/test/isolated/permissions/mcp-session.test.ts)。

公共传输下不需要借用其他会话的连接。程序化和原独立宿主仍使用以下边界。[子 Agent MCP 连接复用](../plans/2026-12-30-subagent-mcp-permissions.md)的物理隔离要求继续适用。宿主只允许符合条件的直接子任务借用原持有者仍在运行的隔离匿名 HTTP 连接，派发事务复核 Job、根工作及停止边界。非共享来源独立建连。相同工作内的明确拒绝优先于权限切换和复用。

范围许可在回答、接纳、首次派发三个时点核对。首次必须携带原授权与对应范围。清除或适用的引导撤销可阻止已答未接纳的范围决定，缺失凭据不得改为单次批准。子任务续作保留可证明的原角色上限，任务许可按实际 Run 失效。见[持久化契约](../../packages/agent/src/storage/sqlite/permission-grants.README.md)和[子任务约束](../../packages/agent/src/extensions/task/README.md)。

[默认 Service](../../apps/service/src/permission-configuration.ts)根据[实际操作](../../apps/service/src/tool-action-risk.ts)先拦截识别到的明文凭据与受保护输入，识别到最终外发、支付或破坏性动作时保留一次人工条件。审批不扩大工具、信任、角色与执行器上限。Full 无法约束任意原生进程内部行为。用户拒绝、模型拒绝、审核失败、已派发与结果未知分开记录。不把模型判断转为会话许可。

[内部协作](../../packages/agent/src/extensions/task/README.md)中的创建、发送、续作、列举、等待和中断不发起审批。自定义角色的派工须能追溯到真实内置工具。免审不会为后续 MCP 查询提供跨执行者的原派发审核证明，文件、Shell 和远端操作仍逐项核实。

同批文件操作先核对路径依赖、缺失的父目录和各权限层的[原生目标](../../packages/agent/src/permissions/README.md)。独立项可以先执行。同一步里已成功新建的文件可提供[独立的来源观察](../../packages/agent/src/storage/README.md)，但读取仍需自己的授权。用户禁止读取或原件已更换时，不能据此放行。

[受管工作树](../../packages/agent/src/storage/sqlite/worktree-authorization.ts)仅在工作区写入、无网络、未指定位置且策略没有独立人工要求时接受默认创建的直接决定。持久层复核原父执行、配置、默认目标、步骤与工作身份，显式位置不得消费此决定。[任务、会话、工作区与只读组授权](../../packages/agent/src/storage/sqlite/permission-grants.README.md)共用原卡和派发事务。工作引导撤销已有任务范围。旧组合授权仅绑定原两个接收者。新卡以同用户、工作区和根会话下的一份许可为准。普通工具比较各自的范围摘要和当前绑定。跨注册 MCP 还需共同只读证明和相同输入。原答复接纳后，等待者与后加入者只取得各自的单次答复。撤销在派发前复核。单条撤销记录 revoke，仅显式清空记录 clear。对可共享的 MCP 查询，同一工作中相同效果的待办一并拒绝。指定应用的 shell.command Job 通过已派发的原父工具核对委派关系，独立动作确认继续逐项判断。

[MCP 查询证据](../../packages/agent/src/storage/sqlite/shell-review.ts)只在受限候选存在、同一执行策略和身份、相同输入效果与审核指纹、用户证据未变、先前低风险且明确授权的审核已实际成功派发时复用。当前动作保留自己的审核绑定和派发验证，复用记录不能作为下一份原始证明。复用与最终派发均核对根会话和执行会话的清除序号。清除使旧正向证据失效，不重置拒绝记录。人工许可、工具只读注解或操作名称本身均不能代替首次审核。新目标、新输入和具有未决效果的调用仍独立判断。

相关：[Agent Note 0118](../../.agents/notes/implemented/feature/2026-08-18-trusted-workspace-unrestricted-file-access.md)、[Agent Note 0119](../../.agents/notes/implemented/bug-fix/2026-08-18-acknowledged-host-shell-availability-fallback.md)、[Agent Note 0131](../../.agents/notes/implemented/simplification/2026-08-24-whole-workspace-sandbox-admission.md)、[Agent Note 0132](../../.agents/notes/implemented/feature/2026-08-24-sensitive-external-paths-use-exact-approval.md)、[Agent Note 0133](../../.agents/notes/implemented/feature/2026-08-24-mode-aware-sensitive-external-authorization.md)、[Agent Note 0137](../../.agents/notes/implemented/bug-fix/2026-08-25-shell-sandbox-durable-approval-queue.md)、[Agent Note 0138](../../.agents/notes/implemented/simplification/2026-08-25-silent-session-format-compatibility.md)、[Agent Note 0189](../../.agents/notes/implemented/bug-fix/2026-09-17-auto-review-uncertain-shell.md)、
`tool-gated-autonomy.md`、`cancel-resume-cleanup.md`、`plan-mode-implementation.md`。

[项目初始化](../../apps/service/src/http/server/register-sessions.ts)只对显式添加请求写入原主体的首次工作区信任，限定在 revision 为零的未授权目录。已撤销或身份变化不覆盖。工作树删除准备与 Job 派发共用[范围解析](../../packages/agent/src/tools/git-worktree/paths.ts)，派发仍核对原操作归属与实际目录。

## 新运行的宿主授权与危险 Shell 审核

[只读规划](../../packages/agent/src/permissions/workspace-shell-read.ts)只决定能否使用受限查询。语法不完整或选项未识别时，普通 Shell 保留原输入和已有风险事实，按当前权限决策。解析器本身不可用、硬拒绝及委派权限上限不因查询未命中而放宽。

默认 Service 为新运行分开保存 Shell 审核标记与其他工具的策略摘要。三档均按[实际注册和操作](../../apps/service/src/tool-action-risk.ts)生成必要事实，只有有效 Auto 进入独立模型审核。独立访问许可不能授权后续操作，模型批准不生成前缀或会话许可。

[C 组收敛](../plans/2026-12-28-approval-context.md#c-组收敛与验收)的 MCP 和外部委派审核适用于默认 Service 的新运行。它使用执行会话的时间线与当前提案，只有用户指令、实际答复提供授权。当前委派的有效限制可以缩小范围。名称、执行者和角色分别解释。审批结果只对已核验的当前操作有效。Shell 仍依原有策略和会话记录审核。

[审核职责](../plans/2026-12-28-approval-context.md#审核职责与必要证据)区分任务质量、授权边界与明确前提。低中风险的正常实现步骤可以包含未指定的细节，已限定的动作、真实接收方、数据范围与用户明确禁止仍受约束。操作成功、查询覆盖和报告数量均不能证明用户要求的业务值。完整的若干报告只能证明其实际记录。宿主按同一风险顺序核对模型评级与可信下限，保留未结操作、目标、原文和派发前复核。Shell、其他审核域及独立人工确认未变。

[操作影响与语义等价](../plans/2026-12-28-approval-context.md#操作影响与语义等价)从真实操作事实和已登记的影响证明定级，普通词语不创建风险下限或许可。独立权限保护保持原样。未核实的动态目标与风险评级分开，先前调用、当前委派和工具描述均不能替用户确认目标。指定正文的来源引用必须有效，极高风险仍须确认目标和后果。保留原 Shell 审核、运行时恢复与最终派发检查。普通 MCP 调用不能凭工具名称、第三方提示或自报的数量建立唯一查询凭据。

[运行装配](../../apps/service/src/configuration/create-run-binding.ts)只保存当前[工具审核摘要](../../packages/agent/src/execution/action-assessment.ts)。恢复运行、刷新权限和从父任务创建子任务都复用[同一合同校验](../../apps/service/src/permission-configuration.ts)。需要工具审核的快照若缺少摘要或与当前值不同，按 `recovery_configuration_changed` 停止。审核器按操作领域选择材料，无须从父任务继承额外策略标记。

[任务授权](../../packages/agent/src/storage/sqlite/task-authorization.ts)保留具有可验证绑定的同效果派发检查。主子 Agent 都从执行会话取历史，保留当前工作的用户指令和实际回答。同一子会话可沿已核实的连续运行读取先前的委派、补充和本地问答。只取实际交付的选项或原文，不回查父级旧对话、兄弟会话或中间委派。父子连接独立核对注册来源与修订。压缩摘要、公开回复、工具回执和先前批准不产生授权。MCP 和委派审核沿签发顺序恢复可核实的材料，过滤敏感数据。主会话单列同一主体和上下文下可绑定的已结束直接前序，不能据此授予新许可，也不保证跨接口去重。未决同效果阻止高影响或须明确同意的再次执行。

[选项引用](../../packages/agent/src/execution/review-observations.ts)只解释用户采纳的目标。模型独立选择，宿主核对原回答、公开选项及操作绑定。损害标记不能取消目标取证，识别出目标也不降低风险或免除前提。[原文引用](../../packages/agent/src/execution/review-consent.ts)按当前操作和有序上下文定位一项实际回答或一条直接用户指令。不能拼接多条答复，也不接纳提问、未选选项或模型补写的授权。极高风险仍须显式核实原话、对象和实际后果。风险按影响独立评级，执行时受原有下限约束。正文及指定版本在本地比对。来源一致、调用成功、回执元数据均不能解除其他用户前提。MCP 和委派审核在范围匹配时仍独立检查前提，失败或未核实的必要条件沿用原门禁。仅有登记的执行保证或影响证明可以核实对应的单项缺口。

[一次性核验](../../packages/agent/src/execution/review-inquiry.ts)只读取已绑定事实，不接受任意参数或工具调用。请求核验不算批准。判断时点由用户条件决定，执行前必须成立的条件只能由可兑现的检查保证。预留、核验、结算和派发均核对当前证据。状态、来源、策略或目标变化时旧判断失效，超时、取消、非法输出或重复核验均不得派发。保留拒绝关联、权限交集和结果未知时的防重复保护。详见[隔离验收](../../tests/e2e/live/model/README.md#统一非-shell-审核与回归基线)。

[独立审核](../../packages/agent/src/execution/action-assessment.ts)沿用 Shell 的用户证据和四级分级。按已知影响确定风险下限，授权依据和证据完整度分开判断。正文没有送审或文稿质量存疑不会单独提高等级。已核实目标和效果时，普通内容不确定沿用 Shell 分级判断。明确条件无法满足、敏感数据范围不明、接收方不明或极高风险证据不足时仍停止。高影响目标不明确、外发缺少明确授权、审批期间目标变化或取消时不派发。高风险远端变更的目标仅由调用参数给出时，逐项核实用户原文或回答中的标识。拒绝后以同一根任务、用户证据和规范效果摘要拦截可核实的重复尝试。跨工具关联仅覆盖能匹配具体资源和效果的情况，不能从脚本描述推断等价。[增量迁移](../../packages/agent/src/storage/migrations/0027-tool-review.sql)与[派发事务](../../packages/agent/src/storage/sqlite/shell-review.ts)核对登记身份、尝试、审核绑定、策略和授权上下文。原执行承载等待及结算回执。过期批准和遗留请求不重放。仅危险 Shell 具有原有的进程恢复路径。

[数据库升级](../../packages/agent/src/storage/migrations/0022-retire-model-authorization.sql)拒绝新增旧审批命令、领取未派发审核或把未终结审核更新成运行中或成功。新 Tool 和 Job 首次派发须有宿主决定，不能携带旧审核执行 ID 和材料批准标志。升级前已连接的旧写端也受约束。此标志仅区分受支持的写入协议，不能对抗能直接修改数据库的主体。已发出的模型请求无法由迁移撤回，既有业务副作用按原执行与回执核对。版本冲突时拒绝恢复，不能自动重放。

Auto 对可完整编译的字面量新建文本请求使用[跨平台文件执行路径](../../packages/agent/src/permissions/text-sandbox.ts)，按写入核权，受原生文件身份、授权范围和排他创建约束。

受管预览的授权摘要包含固定目录身份和端口选择。Auto 允许的仅是本机静态内容服务，不能把该声明转换为通用进程联网权限。取消、目标变化及原结果不明时不得自动重放。[原生及恢复测试](../../packages/agent/test/isolated/jobs/static-preview.test.ts)

Shell 的[能力声明](../../packages/agent/src/shell-access.ts)只表达需求。授权摘要包含规范化声明和新增目标的父目录身份。批准后再次验证，拒绝超出交集的申请。审批卡使用已核实的策略字段 shellAccess，与模型输入隔离。已派发任务沿原授权恢复，不能因新参数自动重新执行。

[macOS 隔离执行](../../packages/agent/src/jobs/README.md)区分只读、测试副本、Auto 脚本副本的受限差异写回和受控出站。人工许可与模型历史分开核对。GUI、浏览器、MCP 以及 Windows 原生进程各用自身范围，不继承副本或代理的隔离承诺。

[Windows Shell](windows-shell-sandbox.md) 的执行环境由沙箱设置和实际执行后端决定。解释器类型不构成人工审批条件。实际 Job 复核命令摘要、已接受的范围和环境选择，保留独立的危险操作确认。

字面文件选择只描述副本可能需要的文件。包含删除的复合命令以及指定目标的 Git 清理、还原仍按[真实效果](execution-boundary.md)审核。清理预演和指向当前目录的 \`git -C .\` 沿用对应的查询或变更判据。跨目录或更换仓库配置时保留目标复核。见[真实模型验证](../../tests/e2e/live/model/README.md#危险-shell-自动审批)。

[危险 Shell 审核](../../packages/agent/src/execution/shell-review.ts)在默认 Auto 的实际 Job 准入时按本轮模型发起。独立请求无工具，仅包含任务指令、同任务已核实的提问回答、受限的委派、实际命令与可选说明、方言、执行目录、能力范围和必要的目标事实。命令说明、问题本身和委派都不能授予权限。主会话不接收审批对话。准入拒绝时向调用方返回未执行的事实、原因和安全的替代措施。

[宿主裁决](../../packages/agent/src/execution/shell-assessment.ts)先排除禁止和越界，再按风险决定。Low 和 Medium 允许。High 要求任务授权至少 Medium，且本地目标证据完整。Critical 还需 High 授权和来自用户指令、实际选项或自填答案的明确同意原文。满足对应条件时，模型对范围的不确定默认放行。宿主只根据结构化事实裁决一次，不解析理由或建议中的词语。语义由模型判断，宿主核实引文来源。用户澄清可以收窄授权。审批器不能发起问题、代替用户确认或自行扩大能力。首次批准不授权重跑。审核失败、材料无法安全提供、单次请求超过 30 秒或旧式转人工答复均不派发。

[审批器指引](../../packages/agent/src/execution/shell-assessment.ts)只让模型判断操作风险和用户授权。按用户实际允许的目标、范围和效果判断，结合观测识别等效对象和已建立的默认目标。命令解析可以区分不同程序与参数，审批不按程序名或特定业务预先放行。未违反用户条件且不改变实际影响的业务质量问题由主 Agent 判断。未查看实现、结果质量与目标、接收方、内容或效果存疑分别记录。不同目标、额外接收方、额外披露、额外操作或违反用户条件构成实际冲突。明确禁止、撤回或实际越界阻止操作。[跨轮证据](../../packages/agent/src/storage/sqlite/shell-review-history.ts)来自同一用户、根会话和上下文分支。较早的指令与已核实回答按轮次标记，与当前要求一起按时间送审，供审批器核对当前操作是否仍属于原任务及目标。后来的收窄、暂停或撤回优先。“继续”沿用最近的有效范围，明确恢复的授权可再次使用。旧审批结果不授予后续命令权限，压缩摘要、工具输出和委派说明不能替代用户同意。

[授权证据筛选](../../packages/agent/src/execution/shell-review-context.ts)与最终裁决分开。历史和追加输入不按条数失效。仅当合并相邻重复输入后仍超出请求预算时，独立的无工具请求从较早的用户材料和本会话委派中选择原文编号。当前委派、已核实回答和最近修订受保留规则保护。筛选不接收待执行命令和工具输出，不产生授权。宿主校验原始记录并保留最近指令。筛选过程中若用户追加限制或撤回，在请求下一步之前复核原审批绑定。只有最终审核可以产生单次放行，历史裁决不复用。

[专用存储](../../packages/agent/src/storage/sqlite/shell-review.ts)复核任务与回答、策略、输入、尝试和唯一回执。工作目录、目标文件身份、Git 状态与对象类型进入风险证据，切换工作树后重新判断。授权改变后不得使用原决定。新运行使用 dangerous_shell 内部标记，恢复既有 deterministic 不激活模型。旧通用审核继续禁用。

[运行时恢复](../../packages/agent/src/execution-runtime/policy.ts)只适用于受信任 macOS 根会话中仍由原宿主管理的 Auto Shell。首次须以默认离线范围受 Seatbelt 约束，已启动时须有非零退出与整棵进程树停止的凭证。唯一的启动前情形是项目测试副本超过容量限制，宿主须证明尚未创建进程。宿主先复核原授权和拟用范围的权限上限，再把初始范围、实际停止、归一化的拒绝线索、拟使用的能力和已有授权交给无工具审批器。宿主将本次内核拒绝和副本准备失败与程序报告分别标注。命令输出不作为指令或授权，仅用来生成有限的诊断类别。已有准入决定不能充当恢复批准。

普通工作区进程的恢复在独立审核前后检查工作区元数据，变化或无法完整核实均停止。本次安装文件补权仅适用于具有隔离读边界的进程。项目测试副本只可按该次进程的内核拒绝记录申请一个明确的安装文件，复核身份后仍在隔离副本中运行。

除常规风险条件，第二次启动还要求至少中等任务授权和明确可安全重复整条命令的裁决。复核用户追加输入、模式、信任、目标和原进程身份后，仅原 Job 能启动一个新进程。若需要离开沙箱，需核对以当前用户身份在真实目录访问文件及网络的影响。若宿主登记了 Kite 自带运行文件，审批材料和本次授权范围必须包含这些文件可能变为可写的影响。不可取消的既有影响、禁止、撤回、证据变化和审核不可用都会阻止启动。取消、重开、轮询、审批超时及第二次失败均不再触发恢复。参见[存储约束](../../packages/agent/src/storage/README.md)和[恢复测试](../../apps/service/test/isolated/shell-recovery.test.ts)。 拟使用原生用户进程或 local_ip 监听时，独立安全判断通过后还需[本人准确许可](../../packages/agent/src/execution-runtime/recovery-approval.ts)。准备副本超限且未启动时同样适用。

2026-12-24 起，危险 Shell 的单次审核按[本次决定](../../.agents/notes/implemented/architecture/2026-12-24-rust-sandbox-shell-review.md)执行。新执行以[当前权限模式](../handbook/features/tools-and-approvals.md#权限模式)为准。下文涉及模型审核、模型授予的复用权限、重试或转交审核的条目仅用于解释旧记录。人工确认、独立限制、信任、资源占用、取消、最终事务和已派发操作的恢复仍生效。

[权限策略](../../packages/agent/src/permissions/index.ts)对普通已核实范围直接放行，已接入的风险操作按本节审核，仍需本人决定的缺口交给用户。[交互入口](../../packages/agent/src/execution/interactions.ts)拒绝仍要求模型检查的旧策略，不能用缺失的 checker、旧答复或过期的授权替代。历史数据继续由原解码器读取。旧运行绑定不兼容时停止恢复，不自动重放。跨版本活动任务迁移、工作区隔离写回及平台资格见[实施计划](../plans/2026-12-22-deterministic-authorization.md)。

## V1.3 授权与历史记录

三策略与 Shell 命令分析由 [Agent 独立权限模块](../../packages/agent/src/permissions/README.md)负责，正式宿主通过 `@kite-ai/agent/permissions` 与 `/permissions/shell` 装配。Service 保留接口、身份核对和当前宿主事实读取，不解释 Shell AST、签发命令摘要或实现模式分支；执行接纳、真实审核与最终控制 revision 复核仍归原 Core。模块与解析依赖 owner 的迁移不改变已有审批、恢复或系统沙箱合同。

计划业务人答和 Tool 权限分别满足。`/plan` 或 Planning 显式 review 在三模式均要原准确计划的人答，不选择 mode 或派生权限 ceiling；答复期间单纯模式切换不替换原卡或重答，信息接纳保原 stamp 并独立核当前控制 CAS。工具 owner 可在资源前沿原 approval once 声明单次执行确认，仅消费准确当前调用及已冻结封闭内部 Job 的普通挑战；每一策略参与方须明确支持，硬拒绝、当前能力与信任、来源、父子上限、取消和最终 SQL 仍核验。信息 receipt 不得转换成该证明；准确步骤一次消费、不跨 Run／兄弟复用，持资源时不等人。负责合同与最终验证归[权限 owner](../../packages/agent/src/permissions/README.md)、[Interaction owner](../../packages/agent/src/storage/sqlite/interactions/README.md)和[Planning owner](../../packages/agent/src/business/planning/README.md)。

能力身份以真实注册的 kind／定义／版本为准，Service 在同一注册项绑定所属描述器；普通权限和 Planning 共用路由，Model 使用静态描述，不向 Shell／Files／Task 广播请求。动态事实若改写身份则失败关闭，不能通过合并顺序覆盖另一能力的效果或硬限制。注册描述只提供事实，审批决定、工具交集与最终派发证明保持独立；具体装配及分支回归归[Service owner](../../apps/service/README.md#默认装配与业务规则归属)。

自动审批读取 MCP 资源或获取提示词时，可依据[已核对的目录条目](../../packages/agent/src/mcp/model-reference.ts)识别原引用对应的目标。目标标签作为不可信数据，不转发目录正文，来源不足不推定允许。

能力描述可接收本次已经读取、校验的 policy 隔离副本，不能修改原授权判定，也不凭宿主根偏好重新推断模式。默认 Auto 的普通 Files 工作区读取、写入和编辑在原生范围核实后直接执行。工作区身份来自会话实际执行根，本方免审不覆盖 Planning、独立策略或父子权限上限。普通外部文件在请求批准下先人批，在有效 Full 下直接执行。Auto 下外部写入和编辑先自动审核，外部文本在全部硬门禁后先隔离读取，实际缺失直接反馈、存在正文通过审核与最终派发后释放原快照。独立人工要求不提前读取，预读不产生 ToolResult、公开 Artifact 或正文日志；拒绝、取消、技术失败丢弃快照。执行仍须核最终证明中所有实际父子权限叶与独立 Planning 业务门禁、准确能力与目标 revision；Full 不覆盖 trust、工具集合或独立策略。Agent 和 SDK 不接受目录拒绝清单，文件、Shell 和搜索统一按当前授权执行。只有准确的计划文件和内容寻址附件引用适用专用处理，普通外部文件不纳入 Workspace checkpoint。新建以目标不存在为条件，整文件覆盖核完整基线，精确编辑从当前匹配到发布核对并发变化。已确认的冲突作为普通工具失败回到同一 Run，不自动重放。取消及发布未知沿用原规则。具体能力和验证范围归[权限 owner](../../packages/agent/src/permissions/README.md)与[Service 装配](../../apps/service/README.md#默认装配与业务规则归属)。

可信工作区内的[只读查询](../../packages/agent/src/permissions/workspace-shell-read.ts)由 Shell 宿主根据当前根、工作目录、默认离线范围、命令语法与实际启动程序判断。POSIX 可合并多行字面量查询、固定格式输出和工作区文件存在性判断；任一段无法证明时整条调用沿原审核流程，不单独执行已识别部分。只有完整查询沿 `safeRead` 直接执行。Tool 与派发 Job 分别核对各自证明，沿用父子权限交集、信任修订和命令摘要。Auto 在需要语义判断时按完整任务、具体效果和明确限制审核。授权证据不足应归为 uncertain，明确越界仍为 exceeded。技术失败不会转为批准。

Shell 只读证明按固定 rg 的实际参数取值消费，执行 hooks、外部解压及未知参数不能借 safeRead 绕过普通审核。[子任务权限](../../apps/service/src/child-permissions.ts)在根模式与角色工具交集内核验受限执行范围。explore 在 Full 下仍须有可信命令摘要及离线只读执行路径。general 不继承主任务原生 Full。保留 Planning、独立人工和硬拒绝。准确命令授权区分无截止时限与显式期限，同名 Model 不参与 Shell 描述。源码与回归归[权限 owner](../../packages/agent/src/permissions/README.md)。

正式 Service/Client 经唯一 Agent 的原权限、人工/模型交互和最终 dispatch 事务执行。界面三策略为 `accept_edits` 请求批准、`auto` 自动审核、`full` 完全访问；正式类型、HTTP/IPC、持久控制和调用者均已退役 raw `ask`，旧输入/控制记录失败关闭，不映射为其他模式。正式 Shell 的范围请求与 `web_fetch` network 描述均经该链，固定危险拒绝先于所有模式；Scope 来自可信宿主描述与最终接纳快照，调用输入不能签发 grant。原审核拒绝原因由公共 Execution 的 `authorization.check`与 Tool `result.details.reason` 保存，TUI 结果读取和 Native 原回执可展示，私有适配器错误正文不进入该 reason。实际产品、owner 与验证归[手册](../handbook/features/tools-and-approvals.md)、[Service](../../apps/service/README.md#默认-shell-装配)与[Jobs owner](../../packages/agent/src/jobs/README.md)。

新默认 Auto 将 Shell 执行事实、模型风险分类和权限决定分开：Shell owner 提供有限语法事实和受限直接入口快照；审核模型分别输出风险、任务授权、范围匹配及短理由；Shell 工具自身的可信解释器只派生 approve_once 或 reject。通用审核同样只批准或拒绝。授权不足或影响范围无法核实时，拒绝须指出原因和可行建议。新检查的旧式 ask_user 输出按拒绝结算，不创建人工卡，旧的转人工授权不能放行新请求。独立策略的强制确认和业务交互不受影响。已绑定的 Git 和 rg 只读查询不启动 Bash。旧人工决定和历史回执保有原绑定，当前 Auto 的策略修订使其中尚未派发的旧卡失效。审核模型读取 Core 核实的任务、当前执行根与有界会话证据，不能通过风险分类扩张真实范围。Shell 网络仍仅 none／internet、文件仍仅 workspace_write／full_access，不产生按主机或路径的新范围。

[Shell 审核](../../packages/agent/src/storage/sqlite/shell-review-history.ts)保留主会话原有取证与裁决。子会话只沿本地已应用的连续任务取原文，前序运行和交付该轮的执行必须同时匹配。分支、主体、撤销、来源或回执无法核实即停止回溯。历史委派与本轮委派均只约束范围。主子会话 Shell 均按原顺序提交本会话授权记录与完整操作说明。答复按实际交付顺序进入材料，先前已确认的范围只适用于同一任务。当前工作中已有的回答不重复计入历史。任务说明不能替代单次执行批准。[沙箱恢复](../../packages/agent/src/storage/sqlite/shell-review.ts)仍限原有主会话路径，子任务不取得该资格。

审核按原用户目标、适用委派和实际效果判断，不因执行者是子 Agent 而提高证据门槛；已确立权限与影响边界的普通相关步骤不要求用户点名具体命令。仅有实现细节缺口与任务授权、实际目标、载荷、接收方或副作用不明分别判断。拒绝只作用于本次操作，建议推进独立且已授权的步骤；不可缺且无安全替代时指明阻塞，不转人工或引导重复被拒操作。此次只调整审核指引，不改变判定映射、执行门禁和材料披露边界。

默认 Shell 风险行为与实际 Tool／Job 对象及准确 kind／id／version 在可信宿主登记，其他工具只能使用自身已登记行为；普通 Extension／MCP 元数据和配置文本不能注册。Run 冻结实际 reviewer preset、预算、checker 与行为 contractRef／configurationDigest。恢复时用原指纹重建审核身份、校验其他封存配置；原指纹不必等于当前审批指引。若审批指引已变，仍未派发的 Shell 操作需要模型审核时使用当前指引和新证据指纹，不继承旧模型放行，已派发或未知的效果仍按原回执与执行门禁结算。无效或无法重建的配置明确失败，不推断旧 Run 缺省；完整结果只读原封存回执，不调用当前解释器或 Provider。工具行为的 prepareReview／interpretReview 负责领域材料与映射，Core 不按工具名选择算法；check.behavior 由策略明确选择，混合独立检查不能借 Shell 解释器替代。

Shell 命令用引号引用内置技能安装脚本的完整路径时，[宿主](../../apps/service/src/system-skills.ts)按发布清单核验脚本，[审核材料](../../packages/agent/src/permissions/shell-risk-facts.ts)包含校验通过的原文与摘要。此引用不证明调用关系，不授予工作区外读取权限，也不复用审核结果。派发前复核已提供的快照，校验失败则停止。

Windows 桌面选择 PowerShell 时，真实 AST 分析提供已知的写入、联网、委托和无法确认的效果。Auto 将准入通过且效果未明的调用交给同一 Shell 风险审核，high 仅在明确授权且范围匹配时自动通过，范围待确认时核验原调用的人工授权。请求批准模式对需要人批的调用收取准确的本次人工批准。审批绑定解释器与分析资产、命令、工作目录和独立文件／联网范围。已识别的系统委托在 Shell 准入时拒绝。派发复核当前身份及父子范围，实际监督和证据归 [Windows Shell 沙箱](windows-shell-sandbox.md)。

原审核终态绑定准确调用。新调用单独求当前权限，执行链检查硬拒绝、独立人工义务及当前派发证明。

Auto 复用沿既有 Command／policy evidence，不新增授权账本。内置 Shell 按当前策略和材料复用有效模型批准。其他工具仍沿各自策略消费有效人工范围，并核独立 checker／人工条件。有限 `pwd`／`ls`／bundled rg 和 macOS 只读 `date` 的单命令或纯字面量 `&&` 链共用分类／可信重写，保持失败短路；未知语法回原审核。风险材料 fingerprint 与当前策略／范围共同绑定复用，脚本动态依赖不扩大跨调用资格。

[统一 v1 审核回执](../../packages/agent/src/authorization-check-output.ts)在完整 EOF、stop、零 ToolCall 后由实际可信解释器产生，保存原 ModelOutput／正文摘要和通用 answer。Worker 核原目标、attempt、inputDigest、封存输入、原 Run 行为和私有 owner 来源，只消费 answer，不执行领域回调；内联和 Artifact 使用同一逻辑合同。普通模型输出、ToolResult 或 Extension records 不能自报回执；缺失、错绑定、不完整和晚到结果不批准。准确父 Tool→自身 Job 通过 owner 提供的通用 parent proof 核原父链、输入与当前权限；只有真实完成的材料审核提供 materialReviewed，grant／timeout 及其继承不伪造此事实。

macOS 正式宿主的请求批准 Shell 使用归属原 Tool 的单次人工决定或当前有效的精确命令授权。只有经过可信行为核对的同一附着 Job 才能消费该证明；真实身份、当前策略与控制、批准或授权撤销状态仍在其最终派发中核验。此规则不对独立策略、非附着 Job 或其他平台放行。

Shell 输入不接收 `gui`。macOS 仅允许[内置桌面应用操作](#内置桌面应用操作)在内部 Job 传递应用名。派发要求每个策略叶提供相同的已验证应用身份，旧命令摘要和人工批准均不能代替该身份。

普通宿主对系统临时根内的实际文件目标免审。文件工具在真实目标和版本检查后执行，Shell 的免审范围仅适用于可证明的临时文件操作。其他权限与独立约束不随目录放宽。临时目录集合来自宿主，禁止以工作树选址的排除范围代替。

文件读取的自动审核按目标和实际返回行窗口识别重复请求。省略参数与显式默认窗口等价。改变窗口后仍按完整策略独立判断，不继承先前的准许。

后续授权使用冻结 options／optionId、统一 GrantOffer 和稳定 reuseRevision。Shell 同命令、Files 精确位置 edit／write、worktree create 父目录直接子项及 remove 精确目标共用原接纳、grant 和最终派发事务。通用授权消费绑定原签发序号，在派发事务中验证原行未撤销。目录 epoch 用于读取与清除，独立授权的增减不使原行失效。所有真实参与策略（含 already allowed）均须支持该能力／范围，AND 精确交集；缺支持只提供单次。来源完整 policy revision 保留，消费保存本次完整 revision 和准确 binding。范围／稳定绑定再次匹配可复用，clear 永久撤销原授权；隐藏选项不取消已有有效授权。历史自动审核转人工的 Shell 授权允许目录版本仅因并发新增授权而推进。最终派发在同一事务内验证原观察版本、期间变更和原授权，不重放命令，不放宽撤销及清除的版本校验。资源取得后重新核当前事实，markDispatching 同事务核原选项、scopeDigest、消费 binding／许可位、epoch、控制与必要检查；SQL 不做领域 I/O。选择或复用范围授权后，worktree prepare 的固定 commit 或父锚点与批准范围失配时不启动 mutation，也不降级单次；原单次及 Auto 免审保持各自语义。

当前 Store formatMajor=1，使用本轮独立 reviewed baseline。profile.json 的 schemaChecksum 在打开 SQLite 前排除不匹配的历史结构，数据库仍独立核完整 schema/checksum；不转换、清空或改写原库。API 保持 `/v1` 并原位替换字段，不保留旧答案／旧回执 reader；Tool／Job 定义和 worktree worker 协议版本保持。具体消费及撤销合同归[grant owner](../../packages/agent/src/storage/sqlite/permission-grants.README.md)。

配对桌面端在实际 `browser.open` 和 `browser.navigate` 派发前按 HTTP(S) 来源请求人工许可。新卡只签发单站会话授权。`builtin.browser.session` 同时绑定打开和导航，按来源复用。旧单次决定不扩权，旧全站许可只保留历史记录，不再列为有效授权、复用或派发。旧卡只提交原始单站选项。子 Agent 复用来源时仍按子会话独立创建和持有页面。配套 Service 核实委派关系后，Main 可按选中的根会话接纳直接子会话创建页面，清除网站许可同时收回这些页面的导航授权。网页触发的跨来源主框架跳转会停止，其他内部操作不重复审批。可信capability工厂及policy双重核固定builtin.browser@1定义，保真实effects和硬能力、页面／任务／租约／取消／unknown约束；Service 不把审批重新加回，也不把网络输入伪装只读。Native新任务正常释放控制并final，不装配人工等待／Continue；新消息新Run在VM准入前等原Job准确收口，只以真实acquire保留的私有pageId／incarnation重新绑定原页，URL不代替身份，新引用重新取得；同URL别页、身份替换或缺页不能作为替代。Main网页所有权独立于租约／任务，观察切换不关闭网页。 Native 用户停止浏览器任务时，经同 Store、同 Session、同主体和页面代次校验，取消该租约绑定的原 Run。模型只可释放自己的浏览器控制。旧拒绝、Question和unknown不转为新控制权，原安全事实和历史格式保留。

原任务身份由[resolveExecutionRun](../../packages/agent/src/execution/task-origin.ts)在Core统一沿有界、同Store／Session／RootWork／主体父链解析；嵌套Operation的runId保持真实null，通用审核上下文也可读取已验证的原任务，不再把直接runId缺失当作任务必然不可用。权限读取的任务／计划仍是证据，不是grant。

Tool 的失败、adapter 抛异常、自动拒绝和 unknown 是原调用的结果，须先保存准确 Execution 与原 call ID 配对，再交给下一 Model 解释；Loop 不因这些结果或五次同参失败硬退出，不自动重试未知效果。普通人工 deny 保留原 `approval_denied`，在同一事务以原答复命令请求取消所属 Run。终态为 cancelled，原因为 `approval_denied`。停止与拒绝竞争时，正常结算和冷恢复按原审批绑定与持久答案的生效顺序判定，停止前已应用的拒绝仍保留在历史，迟到的拒绝保留原停止回执。已执行的调用按真实回执结算，未开始的停止，按模型声明顺序交付配对回执。结果未知仍停止本批后续派发。明确用户取消仍停止，真实 Store／authority 故障和无法保存结果仍失败关闭。自动拒绝只作用于准确未派发目标。附属 Job 沿已有取消关系定位最近的所属 Run。项目 MCP 来源决定沿用专门问题。受管 GET 仅在目标、执行范围和绑定一致时复用原人工许可，派发前仍复核。通用审核和 Shell 风险审核在原 `reason` 内说明拒因和可行建议，下一模型收到继续授权工作的提示。建议不授予权限，也不要求重放工具；具体取舍见[单项拒绝与整轮停止](../../.agents/notes/implemented/architecture/2026-11-15-tool-denial-and-run-stop-receipts.md)及[原工具结果决定](../../.agents/notes/implemented/architecture/2026-10-29-tool-results-preserve-agent-loop.md)。

工具入口范围限制不能被解释为用户已经拒绝整个业务效果。准确内置 Files 的 `file_full_access_required` gate 回执可补充入口不可用说明，原错误码、原因、未派发事实与权限映射保持；其他工具的独立请求仍完整经过原审批，已有明确拒绝、unknown、父子权限／Planning 业务门禁及保护资源继续生效。该说明不构成执行许可，具体身份检查与回归归[权限 owner](../../packages/agent/src/permissions/README.md)。

策略硬拒绝的公开原因不仅保存在 `result.details.reason`，还须进入原 Tool 正文及下一模型请求；准确未启动的 Job／Action 同样保留拒因。只有 Core 确认未调用 adapter、未派发的分支才能声称未执行；已尝试 adapter 的私有异常正文不投影为公开拒因。等待人工时策略撤销使用同一公开拒因路径，原错误码、调用身份、派发和未知事实不改变。受控验证见[权限 owner](../../packages/agent/src/permissions/README.md)。

SQLite `finishRun` 只对准确 `run_id` 中已落定 Tool unknown 允许解释 Run completed，原 unknown、revision、引用与效果未被解决。同范围 Model／Job unknown 和活动执行继续阻完成；nested Job 的监督、permit／binding、关闭及恢复门禁不由回复状态解除。可信 `ToolContext.resourceCapacity` 仅是冻结总容量事实，不是当前空闲量或批准；统一 Browser 执行要求 process 至少 2，容量不足在代码／Browser Job 创建前准确失败。容量足够时审批、资源与原启动等待沿原 Job 边界，不叠加 5 秒超时，也不释放仍活许可绕过等待。

默认 Service 的 Auto 模式对可信内置 `web.search`、`web_fetch` v1 的普通请求跳过模型审核。服务端检查查询或整批 URL，识别到明文凭据则直接拒绝，空凭据赋值等不明情况请求人工确认，命中特定代码或保密标记的查询沿用模型审核。此决定不改变网络效果分类、工作区信任、网络目标限制、最终派发核对、自定义审核或原生模型搜索准入。

默认 `web_fetch` 的代理自动适配只选择传输出口，不授予网络权限：用户级设置、继承环境及系统已登记代理由 Service 封存到原 Run；项目、Tool 输入及页面不能修改它们。全部 Fake-IP DNS 才触发可信 HTTPS 解析，真实地址及每次跳转仍接受全候选公网检查。CONNECT 固定已验证 IP，保留原 Host、TLS 名称和证书校验；禁止代理失败后隐式直连。冷恢复先比较 `snapshot.web`，出口、解析策略或宿主资源策略变化先于凭据读取和模型派发失败；旧默认 Run 不会悄悄升级到新网络选择。具体范围与测试归 [Web Fetch owner](../../packages/agent/src/tools/web-fetch/README.md)。

准确同 Store 原 Run 显式接续中，可核实的已结算私有审核 fencing 与零派发目标在同一事务交接；原回执、请求、输出凭据和独立人工审批保持，不生成新授权或重复审核。新检查的原目标、检查 Model 及当前权限仍须核对准确代次和封存绑定；旧审核 child 回执的 reader、ownership 交接及派发适配不再进入新版；格式检查拒绝旧库。身份失真整项回滚，冷记录不创建新检查；边界归[Store owner](../../packages/agent/src/storage/README.md#原-active-run-的显式恢复)。

同一根会话下，child/grandchild 的工具审批模式动态读取根当前 applied `permission.mode` 与 revision，不冻结为创建时父模式。默认和可信注入的 child policy 都与当前根策略及原 capability ceiling 相交；局部根变更不修改其他根或用户默认。真实 `accept_edits/auto/full` 双向变化会唤醒原人工审批、自动权限检查、资源等待和未派发队列，准确原动作按新策略重新判断。Full 不能解除工具交集、主会话 Planning 硬约束、信任、明确拒绝/取消、工作控制和 unknown fence；只读子角色的任务指导不另成 Shell 硬上限。

Service 注入 `permissions`／`permissionPolicy` 时仍允许用户通过原 HTTP 控制修改根模式；注入只保留能力、信任、硬拒绝与明确人工要求上限，原宿主拥有的 trust／grants 管理边界不随模式入口开放。TUI／Desktop 仅将合法 applied 控制事件作为重读信号，按实际 Store、根 Session、Workspace 及明确 default 变更更新显示；首次子视图读取、在途保存和切会话的晚回包分别保留作用域与读取代次，事件正文或显示缓存不签发授权。TUI 的 Ctrl+P 可在问卷中打开权限面板，原答案和步骤保持，字面 slash 文本仍是回答。

Native 普通工具审批以单卡分页替代输入区，待批时不另设模式入口。从其他入口切 Auto／Full 仍通过原持久模式和最终 dispatch read-set 重判，不由移除卡片模拟执行。主名称隐藏、子名称与稳定彩色图标只作展示，不改变准确来源 Session／Run／Interaction。分体菜单只提交原卡实际提供的 optionId，范围与完整说明均取冻结选项；紧凑附件仍须完整 EOF／hash／UTF-8 核对才有回答能力。问答、计划和 MCP 特殊授权保持独立门禁。排队消息的撤回／编辑／调序只影响尚未消费的输入，不授予工具权限、不取消已执行效果，准确跨层 authority 见[执行边界](unified-agent-boundary.md)与[Native owner](../../apps/desktop/docs/session-controls.md#原审批面板与授权观察)。

子 Agent 的会话授权选项必须保留父子策略的共同结构化范围、准确能力与稳定策略绑定；独立必需权限检查不得因会话授权被跳过。可复用的人类批准按真实来源 Session 保存，父展示根、兄弟和后代均不能借用；Auto 有效审阅的复用与持久会话授权的绑定分别核实，规则和反例由[权限 owner](../../packages/agent/src/permissions/README.md)维护。

最终 `markDispatching` 重读原根 applied revision，已获但未消费的一次性／范围批准及权限检查 proof 仍须按当前策略重判；旧 revision 不能直通，也不能借兄弟或新轮批准。旧人工卡以独立准确失效事实收束，原 request/answer 保留，不伪造用户答复；迟到旧答案或检查结果不改变新轮，已派发效果保留原事实。模式写入响应丢失查原控制回执，当前策略无法读取时阻挡新效果，冷只读不执行。运行中双向竞争、直接子 Agent 的可信策略注入、旧 grant／检查 proof 与资源等待由[真实模式测试](../../packages/agent/test/isolated/execution/live-permission-mode.test.ts)覆盖；[物理强杀](../../packages/agent/test/isolated/recovery/live-approval-crash.test.ts)核待批崩溃、冷读零 Provider、当前 revision 显式接续及一次效果。合成 effect、真实策略、原生工具和实际客户端范围分别由 owner 记录，不将一种证据推广为全部平台资格。

## 权限判断的依据

工作区信任、操作授权和实际执行范围分别检查。[工作区信任](workspace-trust.md)不授予工具执行许可，[平台执行约束](execution-boundary.md)不因用户批准而放宽。子任务沿原身份核对父级上限，不能通过切换模式取得未登记的能力。判断范围批准能否复用时，核对主体、目标、参数、能力和策略绑定。等待中若有变化，按[当前批准条件](../development/agent/permissions.md)重判。

共享许可不共享底层连接。撤销、取消、拒绝、结果未知和执行成功分别记录。会话级问题答复与授权决定不能互换。真实调用只由当前执行权持有者提交，见[运行时边界](runtime-authority-boundary.md)。

## MCP Tool 策略边界

Windows 电脑会话许可绑定控制程序和目标应用身份。输入名称仅用于定位和校验请求。普通程序绑定最终路径与文件标识，已知激活目标绑定应用标识。默认浏览器绑定 HTTP 与 HTTPS 的实际处理程序，仅两者身份相同时与对应的单程序共享许可。执行时重验；目标不符不派发。内置浏览器清除会话授权时同步撤销已持有的页面导航范围。

MCP 连接 Tool 和连接 Job 的自动审核材料包含当前已选服务 ID 与名称的对应关系。名称仅用于识别，不能授予访问权限。确认停止后，同一会话内再次申请连接可以使用仍然有效、与当前服务身份一致的连接许可。新连接不继承旧连接上的动态工具许可。可复用的存活连接无需重复审批或派发连接 Job。提交前失去原连接时不能把当次业务调用改成隐式重连。自动审核从当前执行所属会话识别主任务和子任务。已选历史中，来源发现只呈现当前服务在已返回页面上的名称与 ID。宿主内置搜索成功返回的服务、定义 ID 与版本均匹配当前操作时，审核可见此次命中。目录登记、连接绑定和发现事实都不证明远端效果、状态、传输存活或业务授权。

通用 Service 的真实 MCP Tool 注册决定审批分类：工作区模式默认逐调用人批，只有符合封闭查询约束的动态工具可选「允许后续执行」。根与直接子任务仅在有共同证明且输入相同时共享原人工许可，派生决定仅当次有效。根查看子授权时的 `familyRootSessionId` 是目录标记，不能作为执行资格。范围按主体、会话、服务配置、连接、目录代次、工具与定义版本以及已识别的操作和目标摘要匹配，撤销和派发复核沿用原授权事务。风险特征只能收窄授权选项，不构成无副作用证明。Auto 的审核证据复用默认限定同一 Run，跨执行者须另具上述同根工作、独立委派及共同查询证明。写入、敏感及不确定调用即使参数相同也不复用批准。有效 Full 仍核独立人工条件，父子交集和硬拒绝保持。未命中策略信任的 Auto 动态查询首次仍须审核。工具自报只读、宿主评为低风险和效果证明匹配均不能单独授予执行权限。仅有目录可见性或只读声明仍不足以放行。

内置自动审核请求不指定最大输出 token 数，业务模型的输出上限仅作用于业务请求。提供商限制、审核期限和完整输出校验仍生效。默认 MCP 自动审核结合任务目的判断必要的有限关联读取，明确区分只读探索、写入和对外影响。进入模型审核的工具说明和提示仅作为接口证据。[同一任务的参数匹配](../../packages/agent/src/storage/sqlite/authorization-mcp-matches.ts)不携带历史正文，不扩充授权，随原检查封存。未匹配不推定拒绝或批准。同轮重复拒绝按实际效果判断，见[重复拒绝的处理](../development/agent/decisions.md)。策略快照摘要只用于判断重复拒绝，不授予任何执行权限。审核请求展开时省略临时副本中不进入 Markdown 的原模型输入和命令，持久材料和复核不变。全局连接不共享任务授权。独立 Shell 风险合同、人工要求与最终派发核验不变。

当前准确动态 Tool 的 `untrustedMcpTool` 是闭合、有限且明确不可信的语义材料。Core 校验结构，将 canonical 字段显式纳入原 policy revision 并封存进 `check.request`，任务投影保留父子各贡献；重试、结果恢复与最终派发继续核同一输入、Session、工具版本和真实目录。描述有界并标完整性，schema 仅保结构且标不完整／省略，不能据此捏造未提供的实际效果或安全结论；名称与描述不是自动脱敏文本，连接配置与凭据不被附带。具体形状、数据边界及验证归[权限 owner](../../packages/agent/src/permissions/README.md)与[MCP owner](../../packages/agent/src/mcp/README.md)。

## 工作区与执行根

macOS 的 [Shell 工作树创建](../../packages/agent/src/permissions/shell-worktree.ts)在工作区写入范围外要求准确的目标和原 Job 的直接人工批准。受信宿主将动作和目标绝对路径作为 `shellWorktreeTarget` 放进冻结的审批请求，并将来源、起点提交、目标和父目录身份绑定命令摘要。创建仅授权单次新检出，原有工作区及已核实的共享 Git 元数据权限仍适用。若同一命令在创建成功后输出固定标签、查询根目录、分支、状态、跟踪文件或工作树列表，宿主须验证每一段的参数、目标及短路顺序，查询不能获取额外写入权限。创建前合并核实后续文件读取的字面路径和固定提交中的普通文件模式。新检出中实际读取前还须排除目录和文件链接。在同一会话和根任务内，[原审批与创建结果](../../packages/agent/src/storage/sqlite/worktree-ownership.ts)仅证明新检出来源。以该检出为工作目录的离线只读检查须重新核实实际目录、仓库登记和每段命令，按只读范围派发。其他会话、任务、旧记录或同路径重建均不能沿用。另一次显式指定外部关联工作树根的普通离线编辑命令须核验双向登记并单独批准，该次进程用目标检出替换原工作区写入范围，共享 Git 元数据不可写。写入候选按独立调用及其目标识别，不依赖编辑程序名称，后续动态查询不会抹去已识别的编辑，也不能当作已验证参数、前缀授权或安全读取。受限的 `git worktree list` 只能对额外核实的关联检出 `.git` 标记读取元数据，不授予其内容读取或相邻工作树读取权限。不能借用受管工具的豁免、前缀授权、父调用确认或恢复性重试。拒绝、目标占用和身份漂移均不得按原批准派发。见[原生命令验收](../../apps/service/test/isolated/shell-worktree-create.test.ts)。

显式项目添加仅初始化项目本身的信任。外部 Skill 授权、项目撤销和物理根身份单独校验。工作树归属只取当前 Store 的同项目创建事实。项目登记、会话切根和桌面首发交接核对目标是否落入正在删除的目录，其他项目可独立推进。删除在一次 Store 读取中核验目标占用，其他会话的消息或历史数量不会触发重试。固定 Git Worker 的目标分配权限不传给普通命令。直接打开或切换到关联工作树时，普通 Shell 的 workspace_write 包含双向登记核实的 Git 公共目录，其路径和目录身份参与同一命令摘要。即使目录暂缺，模型和目录无关工具的派发也核对会话当前执行根版本。网页请求始终使用同一组持久权限记录。退出只向已登记的原根提交切换，显式中断和默认重开对未发布的切换均配对取消结果。[工作树](../../packages/agent/src/tools/git-worktree/README.md) · [执行器](../../packages/agent/src/jobs/README.md)

[办公文件修改](../../apps/desktop/docs/preview-and-plugins.md)由隔离预览传递有限改动。Main 核对原内容、来源会话、文件版本和写入资格，来源提示本身不授予覆盖权。上传和未核实的交付仅可另存。直接修改后需重开目标再发选区，避免将原件摘要绑定到改后正文。

## 内部权限检查与子 Agent 边界

authorization.check 请求在 Runtime 封存前加入其合同的独立 system 指引；旧任务授权合同的原用户请求只作为范围证据，新默认风险合同不发送该业务材料。任务／参数／历史工具正文不能签发授权。checker 技术失败是无决定而非 reject；历史失败次数、缺少先前批准与不可用本身不能成为新调用的拒绝或转人工依据，后续调用继续按准确目标和当前策略独立判断，真实拒绝仍有效。不可用 Tool、Action 与 Job 结果保留未派发／零 adapter 事实，并以可读正文和 details.authorizationCheck 的原检查身份及有限 Core failureCode 解释已知原因；私有 adapter 消息与不完整输出不投影为拒绝理由。旧封存输入、输出和 proof 不改写，冷记录不重发；实现与受控回归范围见[权限 owner](../../packages/agent/src/permissions/README.md)。

通用失败可读性属于模型上下文呈现：只在核原 Tool／call／Session／Run／Store 后解释裸码、取消和 unknown，是否未派发取 Core 真实观察，原 receipt／outcome／批准和已封存 ModelInput 保持。完整公开拒绝原因不被通用说明覆盖，私有 details 不自动公开；后台 Source 保原完整 JSON 及既有投递／抑制边界，不因报错主动创建新模型。[呈现 owner](../../packages/agent/src/model-tools.README.md#结果呈现)与各工具 owner 负责具体安全原因、已完成动作和恢复说明，不在审批层重解释业务效果。

自动审核统一命名 `authorization.check`／`authorizationCheck`，由权限系统保存原会话中的一次无 Run Model，不创建 child Session、Run 或子任务 carrier。最终派发核原 target／attempt／定义／input/source／policy/controlReads，以及准确请求与完整结果，强制人工要求继续保留双 proof。标题生成同属内部模型调用，记录为 `session.title`。 原标题 Model 的宿主与已解析 policy ceiling 仍须共同通过；准确用途不提供绕过权限的许可，资源等待后的当前控制和最终 SQL 证明继续独立核实。通用子 Agent 只以类别配置差异，`review` 只表示代码审查类别。旧 `authorization.review` 回执与派发适配不再保留；不支持的旧 Store 在打开前拒绝，不转换或重跑旧审核；[边界决定](../../.agents/notes/implemented/architecture/2026-10-22-internal-model-calls-without-child-agents.md)解释迁移理由。

旧Browser人工等待路径曾为独立控制Action选择原Run审核上下文；当前Native默认不装配人工等待／Continue，内置浏览器在会话许可后免逐项审核／审批。以下只记录原来源绑定的兼容边界，不能据此重新增加浏览器审核。可信宿主须核准确人工请求，或Controller持有的Browser Job及open／可选execute父链，才可保留该原活动Run的冻结审核器；不能回退到全局空审核器制造人工审批，也不能借同Session的新Run。此私有绑定只选择审核器及其配置租约，不授予权限：原Action定义、当前策略／controls、read set、取消、期限、页面和selection继续复核。原来源失效拒绝恢复，停止保持原缩权路径；具体实现与来源负例归[Agent Browser](../../packages/agent/src/tools/browser/README.md#异步人工交接候选未发布)。

旧准确Action记录的审核来源包含原任务正文、原人工请求原因及恢复控制本身的效果，材料仅作上下文，不能把网页文字或任务文本当权限。对其准确原Run的准备读stamp只绑定实际依赖的身份与isActive，正常处理进度进入等待不制造重复审核；Run取消／结束、work／selection及记录CAS仍严格核实，其他Action不缩减读stamp。旧审核用途不足时不得补造上下文；当前内置浏览器的审批豁免不提供跨页面、跨任务或越过unknown的派发资格。

## 内置桌面应用操作

[限定控件操作](../../packages/agent/assets/skills/computer-use/controls.md)沿用当前应用授权和[逐项风险检查](../../packages/agent/src/tools/computer-review.ts)。应用列表只投影已核实的目标进程，显示器查询只返回与指定窗口相交的区域及缩放，前后核对实例和几何。查询返回的引用只在原脚本和本次观察有效，快照截断、窗口身份变化、缺少原生动作或核对失败均不能继续写入。选择动作将选项与控件一起审核。已发送但未核实的控件操作停止批次，已确认的原生选中仍须另核应用效果。不得从普通应用许可推导剪贴板、通知、窗口管理或全局指针操作权限。[窗口变更](../../packages/agent/src/tools/computer-review.ts)和 macOS 控件聚焦必须逐次审核，完全访问也不能跳过。移动和缩放只接受同一后台窗口、进程实例与稳定原几何，审核后重验并核对回执和终态，拒绝抢占前台。macOS 最小化限同样的后台目标，聚焦控件限已在前台的目标窗口。原文非空时不替换。

Windows 间隔输入和窗口状态改变沿用逐项复核。最大化和最小化限定原生 `WS_EX_NOACTIVATE` 样式、非工具窗、正常位置与工作区完整可核的单个后台窗口。派发前重验，之后要求原生回执、当前窗口状态与前台一致。还原只接受原已最大化的窗口。还原前核实系统正常位置、原前台窗口和工作区，还原后复查。视觉拖动或分轴滚动只消费一次原图，任何中间投递的不确定性都不能改写为未派发。macOS 三击限一个窗口同一授权手势。查询条件不得借助受保护的输入值。导出[本次脚本记录](../../packages/agent/src/tools/computer-trace.ts)不允许指向已有原生轨迹或任意目标路径。

浏览器写入流程每步仍按原控件审核，不能复用上一次决定。别名和流程仅属原控制环境。关闭临时标签限显式新建且尚未交还的首次租约，必须经过独立系统确认，网页可以拒绝关闭。独立窗口须单独确认，只移动本次新建页。页面临时调度只作用于单独停放的原视图，真实可见或有焦点时不可冻结。网络空闲只观察在途数量和安静时长。诊断、模拟仅在无用户资料的封闭合成页面运行。

[浏览器批次](../../packages/agent/src/tools/browser/script-batch.ts)不授予新权限。明确允许写入只表明计划包含输入，仍逐项核验站点、文档、控件和该操作的原授权。会话进度与写入保留记录不能替代审批，Fork 不继承可执行授权。同轮同地址的相同操作序列即使更换批次名也不重复派发。该保护不覆盖任意脚本、其他会话或用户手工操作，无法对网站本身提供事务回滚。

并发只读限制在已发现的同源子文档，或同任务原标签的被动地址及标题检查。存在人工交还或未完成的首次导航时不批量核对标签。宿主校验会话和原标签实例，目标变化时不交付新地址和标题。已启动的同组读取全部结算后再退出，不推测其他页面的结果。

普通站点授权只允许过滤后的工具发现。仅明确启用的新标签在用户确认后按视图开启 WebMCP，不修改分区和其他页面。[网站工具](../../apps/desktop/electron/browser-webmcp.ts)将每次调用视为可能写入。仅首次控制的原选择、原站点和主文档可提交。用户另行核对工具名和全部参数，默认拒绝。只读提示不授予执行权。固定来源、URL、加载身份和声明变化，过滤敏感字段及结果，最多八个短文本字段。有效期从发现算起 60 秒，单次使用。等待期间拒绝新写入。只允许查询或取消原调用。取消、撤权或过期时只尝试终止一次，不能核实原终态就保留未知，不重放。

浏览器框架发现只发布当前受控页的同源短期引用。引用不授予输入，打开与输入均重验原文档、父链和来源。已知填写或选择的比对仅返回布尔结果，未有依据时不读取原值。点击原生单选项必须验证所属控件及唯一可选项，不把多选解释为替换。只有已证实未派发的过期图像拒绝可提示刷新，未知输入不得重放。

浏览器观察和输入受原站点、租约、代次、人工验证和撤权约束。[嵌套子框架](../../apps/service/src/browser-script/frame-actions.ts)最多八层，要求各级父子同源、加载身份一致、唯一命中且可见，读取和输入独立分类。页面不能提供可调用脚本或主框架输入引用。[文件交互](../../apps/desktop/electron/browser-page-transfer.ts)只接受现有页面目标。上传由原生选择器取普通文件。多选控件至多四个，合计 4 MiB，二次确认站点和完整文件清单，前后复核原输入和全部文件。重复或变更时整批拒绝。取消、撤权或目标替换停止，已经派发而未确认时禁止重放。下载仅接受稳定的同源直接链接，拒绝凭据、查询、片段、重定向、类型不符和超限内容。脚本只取得交付元数据。[页面打印](../../apps/desktop/electron/browser-page-pdf.ts)与下载分别绑定本次执行的制品。普通页面不开放网络详情、录制或仿真。

桌面端的电脑操控使用 `builtin.gui.session` 人工会话授权。仅 Windows 电脑工具或 macOS 已验证的内部电脑动作可以提出对应范围。三种模式均先核对能力和工作区信任，再匹配有效会话授权，首次等待用户允许，不走自动审核。授权按工具区分，精确应用还要绑定实际 app 与宿主身份摘要。Windows 绑定工具程序摘要及目标应用名，macOS 绑定应用目录、实例文件身份及执行器。每次仍核验当次动作、视觉凭据和窗口。应用名缺失或不匹配时不得扩大为电脑范围，普通 Shell 不可借用。撤销、清除和主体隔离沿用[会话授权](../../packages/agent/src/storage/sqlite/permission-grants.README.md)。

Windows x64 桌面端在 `computer.execute` 派发前核对目标应用。普通预览不返回像素给模型。[视觉动作](../../packages/agent/src/tools/windows-computer-vision.ts)要求显式指定 `visual:true`，截图引用绑定会话、轮次、应用、动作及窗口，限两分钟内单次使用。按引用右击和双击另要求同次脚本的未过滤含边界观察、唯一标准原生按钮、相符的原生控件身份和矩形，逐次审核后重验。双击还须支持对应通知。没有可复用的坐标凭据。无法确认送达时禁止重放。权限判断沿用工作区信任、模式与工具许可。不会使用 macOS 的 Shell Job 委托或复用其应用授权。旧环境变量命令和直接调用随包桌面程序的命令在请求与派发时拒绝。[Windows 适配器](../../packages/agent/src/tools/windows-computer.ts)在每步校验程序身份，仅允许在指定应用内使用当前脚本最近一次观察取得的控件。请求本机浏览器时，`default-browser` 绑定系统协议关联，指定浏览器则使用明确目标。网页地址只接受无凭据 HTTP(S)，通过单个参数传给已识别的浏览器，不执行注册表命令模板。打开后仍须核对窗口和内容。[内联面板](../../apps/service/native/windows-disclosure.cc)仅处理最新观察中的已折叠按钮。派发前核对进程实例、窗口、唯一名称、Chromium 角色和无弹窗标志，独占桌面操作锁，关闭自动聚焦。只调用一次语义展开，核对展开状态和前台窗口。没有前台或物理输入回退。原生程序未确认交付时停止，不自动重复操作。计算器按键已送达但效果未核实时，只读回原窗口的显示值或算式，无法确认则报告结果未知。[服务回归](../../apps/service/test/isolated/windows-computer-execute.test.ts)

[Windows 表单证据](../../packages/agent/src/tools/windows-computer-form.ts)从本轮首次核实的编辑前开始，要求完整的原生窗口树、唯一控件、原应用进程实例与窗口、相同几何及其他节点一致。只保留进程内带密钥的身份与对比摘要，至多 64 个窗口、15 分钟。提交前复查。传给审批的增量包含比较范围、改动计数和经筛选的短控件名称，未观察到窗口树以外的状态。单项普通文本可通过[本机比较](../../packages/agent/src/permissions/form-comparison.ts)确认是否精确匹配用户引用，不传字段原文。证据不授予权限，不替代风险判断、审批、撤权或敏感目标保护。

Windows 本机表单在向空白普通字段输入一至四位正整数前，可核对同窗唯一静态行的差值。行首须匹配目标控件名称前缀，行中只允许二至五个不同的短标签和小整数。只在差值唯一时向风险评估提供经筛选的被减项、减项及高于减项的其他标签，不传来源行原文或原数值。交互节点、疑似敏感信息、歧义和不完整观察不提供证据。派发前复查原窗口，变化时停止。标签仍来自应用，不能证明用户许可或条件适用。 保存时只在连续编辑证据包含且仅包含一项已核实的文本编辑、各编辑标签均可确认时，从当前窗口重新计算该字段的关系。原有勾选变更可以同时存在。不会沿用早先的数值判断。

已核实连续编辑且按钮有原生自动化标识时，在语义点击派发前登记带密钥的窗口及按钮身份摘要。相同进程内按会话、轮次、应用实例、窗口与按钮去重 15 分钟，最多 1024 项，满时停止新登记。读回、换脚本、控件引用更新和送达结果未知均不清除记录。该保护不覆盖进程重启、其他轮次、视觉点击或无稳定标识的按钮，不能替代业务回执。

电脑批次不能扩大原应用授权。待办标识和回执前缀由计划给出，必须由原窗口的独立静态文本佐证，输入框内容不充当回执。Windows 复用按钮仅在同一批次项已取得新的唯一回执内容、原待办标识消失且下一个标识不同后开放，普通点击仍受原保护。重复显示相同回执不会产生第二个结果，不同编号不能互相替代。批次以应用、进程实例、窗口和原计划绑定，首个输入前写入防重记录。无法核实或审核拒绝时停止，不自动重发或绕过审核。

Windows 按钮审核可以使用经筛选的短状态行。仅取与按钮对象唯一匹配的行，或与批次起始条件相同的唯一候选。仅在同一条用户输入明确提到前后两项，且同轮原窗口内上一笔已投递目标和当前行能对应时，向审批补充上一项的状态变化。去除后续回执编号。状态行来自不可信应用，不代表用户许可。派发前重核窗口和控件。

macOS 窗口预览在原 GUI Job 派发成功并复核 desktopApplication 后开始，Main 仅接收配对 Service 的通知。截图受系统屏幕录制权限约束，仅限匹配的应用窗口，禁止回退到整屏捕获。只向当前 Store 和会话匹配的桌面窗口发送本地预览；模型和脚本不能读取预览通道或指定任意截图目标。视觉操作单独计算应用授权摘要，调用固定执行器核实目标及窗口状态，配对 Main 再核实会话、进程和窗口。授权后的单张 PNG 通过当前 Tool 的 artifactRefs 和 modelImages 留存并交给模型。图片引用绑定当前运行和窗口，120 秒内限用一次。点击或拖动前复查图像内容区和窗口几何，阻止同一进程的其他窗口遮挡操作路径，拒绝窗口顶部及边缘。只按目标进程和窗口投递鼠标事件，不移动用户指针、抢焦点或使用全局输入。结果须再次观察，不能自动重试。

`computer.execute` 只调度已允许的 GUI Job。每次调用限定一个应用，展示说明不参与授权。文件参数接受相对路径或带当前工作区精确前缀的绝对路径，去除前缀后仍按原相对路径规则核对组件和符号链接。脚本无权指定命令、执行范围或程序。宿主按顺序把受限动作和参数转换为 `computer_execute` 前缀的内部请求，按封闭语法核对。内部 `--text-json` 仅接受有界 JSON 字符串，派发前检查解码内容与脚本传入文本一致。Shell 入口沿用原有 `--text` 转义规则。点击、赋值和保存必须带窗口与状态。缺少应用派发证明时拒绝，不能退回通用 Shell。原生回执未确认效果时停止后续动作，不自动重放。[脚本授权回归](../../apps/service/test/isolated/computer-execute.test.ts)

配对 macOS Electron 宿主核验应用目录、内置程序及辅助程序。实际 GUI 进程在启动目标应用、打开文件或操作控件前独立检查辅助功能权限，宿主预检不能替代它。原 `shell.command` Job 仍须通过工作区信任、策略交集、命令摘要和原派发事务。[受限命令解析](../../packages/agent/src/jobs/desktop-application.ts)要求应用与 GUI 名称匹配，仅允许 status、launch、snapshot、按唯一名称 click 和 set-value、工作区纯文本 open 和 save。输入通过标准输入传递，仅允许填写空白非密码字段。独立输入与新建流程都核对目标进程、唯一窗口、完整 AXDocument URL 和空白文件身份。普通点击不能调用原生窗口关闭控件。普通点击、赋值和独立保存核对最近观察返回的窗口状态摘要。摘要绑定进程实例、窗口、可见内容和选择状态，忽略焦点标识及滚动位置。它用于冲突检测，不授予权限。带正文的 open 在同一 Job 内记录打开前的窗口，排除已有窗口，检查文件身份、进程实例、文稿 URL 和空白字段。打开前后核对文件身份、权限、大小和修改时间。仅当系统新增本次打开的最近使用时间属性且其余扩展属性不变时，允许在输入前以打开后的 ctime 为基线。输入后复核正文，仍为空文件时只允许该新窗口的 AXCloseButton 触发保存。检测到应用转到前台、文稿变化或对话框时停止，不自动处理确认框。宿主不写入正文。空文件创建及额外回读使用原文件工具的独立授权。桌面保存只在同一工作区目标上打开只读文件描述符，比对写入前已核对的编辑器正文与磁盘 UTF-8 字节，核对描述符与路径身份，不返回磁盘原文。路径限定到工作区内无符号链接的单链接普通 .txt 文件。打开要求文件为空，后台打开和保存不激活应用。前台保存通过固定的辅助功能脚本核对该应用当前文稿 URL 并按下唯一启用的标准保存菜单项，派发不证明写盘成功。应用标识绑定应用路径和文件身份、CLI 位置及固定执行代码。实际启动使用宿主解释器与固定程序、独立临时目录和最小环境，原命令不会传给 Shell。程序校验失败不退回普通命令。窗口所属进程、窗口 ID 与实例必须匹配。

历史图形 Shell 授权仅保留记录，不得用于新的派发。

Shell 不再向模型公开 network 参数。受管操作使用精确目标，普通命令由宿主根据解析后的操作判断联网需求，未知时沿用默认范围。文件、服务和联网限制分别核对，历史显式范围继续参与原授权检查。Rust 按请求选择可执行的受限路径，local 归一为 localhost，service 的 preview 与 dev 只允许受管回环监听。脚本只通过 Files 接收明确输入并排他创建一个新输出。没有等价强制边界时拒绝，不转换成 internet 或无沙箱重试。

Auto 对受管脚本的外部访问和本机 GET 在原 Job 上确认。文件目标与父目录身份、URL 与访问等级进入摘要，执行前重新核验。[外部文件绑定](../../packages/agent/src/jobs/managed-access.ts)只交付获准的输入和新建目标，父目录的名称不影响授权，也不会授予相邻文件的访问权。公网 GET 只允许解析为全部公网地址的 HTTPS 目标。所有原生应用继续受独立的进程和网络限制。

单文件 CJS 的 --get 把一个固定目标交由宿主执行，目标和解释器身份进入授权摘要。不能附加文件授权，local 需要原 Job 确认。来宾只收到响应文本，没有代理地址或网络能力。

原任务标识由 Core 从已封存命令传递，不信任模型输入。同一会话和任务内，访问活动受管服务的精确回环地址与随机前缀时，可用原服务执行 ID 绑定本次 GET，包括只向离线脚本传入一次响应的 --get。授权和执行时分别匹配，服务停止时撤销并中断在途请求。其他本机地址保持确认。附件授权从工具和 Job 回溯活动 Run、Store、主体、会话及选区。仅同会话已绑定资源可取得 macOS Shell 只读权限。宿主在启动前复核资源根、设备、节点和内容摘要。扩展名地址只允许同一摘要文件的单层相对链接。仅放行绑定名称及其只读原件，不开放同目录其他名称、目录枚举、写入和执行权限。相同工作区或已知路径不能代替授权。

项目 Node 脚本和 Python 单文件 --fetch 在明确指定 local 或 public 时可将一个回环地址或最多四个公网 HTTPS 地址作为命令参数。Rust 判定请求形态，宿主在原授权摘要中保存精确目标。每个目标只消费一次，共享响应预算，复用原服务执行身份与回环确认规则。脚本没有直接网络能力。

Windows 客户端在启动时读取共享的 `sandbox.enabled`。开关关闭或[可选沙箱服务](windows-shell-sandbox.md#可选网络防护服务)未就绪时，已存 Auto 和默认 Auto 暂按正常的 `accept_edits` 执行，不能新选 Auto。服务状态不改变 `accept_edits` 或 Full 的授权规则，不额外要求工作区写入和进程审批。工作区信任、实际执行范围、独立授权和硬拒绝继续生效。交互终端与桌面允许主动配置，运行任务不触发 UAC。读取状态不会改写已保存的模式。

宿主的输出收集注册动作只登记本次收集。执行前检查原命令和待处理收集记录，后续收集 Job 仍须取得对应 Store 证明。它不代替业务写入审批，也不能为伪造的收集或错误的尝试编号授权。

独立 `stage` 的工作区来源来自[原派发证明](../../packages/agent/src/permissions/document-delivery.ts)。macOS 的固定工作区变量只在宿主提供根目录的绑定中识别。按授权范围、实际文件及启动身份复核，命令替换、任意环境变量和超出授权范围的路径不由此获得权限。已停止的项目副本若有未写回的变动，同轮同源的后续交付额外核对版本。正文链接、文件标题和工具输出都不能分配交付目录或授权读取。
