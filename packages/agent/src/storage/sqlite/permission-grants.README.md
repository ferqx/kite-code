# 任务、会话与工作区范围授权

[同根 MCP 复用](task-read-group.ts)不能将同一会话、同一注册下被本地策略版本拒绝的授权转成单次答案。冻结策略绑定不再相等时需重新批准。用户提交后续许可后到原执行接纳前，待办列表暂时隐藏由原答复覆盖的申请。原始交互仍可按 ID 读取，其他客户端的第二次共享答复按版本冲突处理。清除、取消和失效的原答复不得锁住新申请。见[并发与撤销](../../../test/isolated/child/mcp-family.test.ts)。

[借用复核](mcp-borrow.ts)要求原连接、活跃 Job、真实委派、根工作与父子 Run 均属于当前 Store，原启动命令与载体保存的角色和版本必须一致。原 `child.start` 的角色约束也用于会话读取许可。签发后更换角色、取消、删除或替换载体不能延续调用资格。

新版统一使用 [GrantCandidate/GrantOffer/ApprovalOption](../../permission-grants.ts)。Shell 同命令、Files 精确位置 edit/write 和 Worktree action 范围由各工具 owner 计算，可信宿主登记实际定义对象与准确 kind/id/version；通用 Interaction 和 SQL 不解析命令、文件路径或 Git 领域规则。无可信规则时只提供单次。公开请求为 `options`，批准答案只交原卡 `optionId`，拒绝只交 deny，不读取旧 `grants/grant` 答案或旧授权记录。

[任务候选](../../permission-grants.ts)为旧许可匹配在普通会话候选的 scope 中附加 task。根工作命令和序号取自[实际执行上下文](../../execution/dispatch/core.ts)，并进入 scopeDigest。子任务由根权限控制记录提供父会话标识。选项交集、原卡和目录保留完整范围，派发事务核实执行记录、当前活动 Run、取消边界及当前授权。仅向工具适配器交付已验证的领域范围。授权目录、查找与派发均要求原 Tool 的 Run 仍处于活动状态。无独立 Run 的附着 Job 核对父 Tool 的 Run。原 Run 结束后，旧授权从目录和查找结果消失，历史决定仍可追溯。相同根工作内再次唤醒同一个空闲子 Agent 也不能重新激活原任务授权。[引导输入](input-operations.ts)在应用事务中撤销原工作已有的任务许可，包括该工作下的直接子会话。普通会话许可不随引导批量撤销。

[旧组合选项](task-read-group.ts)按原两张卡、同根工作、原始参数、参与者和修订验证。只保留旧卡答复与消费，不再生成组合选项。

[受限 Shell 长期规则](../../permissions/shell-workspace-grant.ts)使用 builtin.shell.workspace-command，只供工作区内修改模式下的受限根会话消费旧许可。先核[解析器与真实程序](../../permissions/shell.ts)，再限定 Git 的 ls-remote 对准确 HTTPS 仓库查询 HEAD 或单个 refs/heads/ 分支。禁止额外选项、复合命令、脚本和重定向。相同 Store、用户、工作区、项目根、解析资产、程序、网络范围和仓库配置身份才可匹配。来源会话删除、清除或定义失效都阻止消费。旧 session-command、persistent-prefix、task-command 交接契约不重新启用。

原卡完整冻结候选、展示、capability bindings、各消费能力的稳定 policyBindings、原 Execution/attempt/inputDigest、完整 policyRevision 和控制读集。客户端不能提交 scope、bindings 或有效期。`answerInteraction` 仅保存答案；实际 owner 的 `acceptInteractionDecision` 在原事务核原卡与选项成员、来源、当前完整 revision、必要条件和 freshness，保存 accepted revision、grant、Session epoch 和事件。接纳失败整体回滚，已保存答案仍可查询。`kind:once`、deny、question、plan_review、Auto 模型批准和 Full 直接放行不创建 grant，独立访问确认按原卡选项处理。

owner 的单次执行确认复用原 approval Interaction 的 `once` 答案，不产生 grant。其 `executionConfirmation` 证明由真实 owner 预声明，最终事务分别核当前调用或同父调用的准确内部步骤；不能借 Session 授权目录、普通 question/plan_review 回执或其他 Run 转换取得。原历史请求和答案保持只读字节，新计划答案不接受 mode；细节归[Interaction owner](interactions/README.md)。

`permission_grant` 保留原 Store/subject/真实 Session/Workspace、来源 kind/definition/version、原完整 inputDigest、Interaction/accepted revision/Execution、seq 和撤销状态，新增 `scope_digest/payload_json` 保存规范范围及原冻结选项。来源定义不改成消费定义。payload 必须与原卡被选范围完整相等；当前实际能力必须是 frozen bindings 的成员，不允许把多个 grant 拼成一次调用。能力与策略集合放在同一小型 payload，不增加规则注册表、第二套授权状态机或使用表。

持久前缀的稳定策略摘要不带来源会话标识及其模式版本，保留当前模式、工作区信任版本、执行环境和权限范围，原始审核和当前审核均独立核验宿主封存的环境摘要。

`scopeDigest` 覆盖 rule/contract、规范 scope 和完整排序 bindings。路径段与 argv 等有意义数组保序；展示文字不充当等价键，但随批准来源保真保存。稳定 `reuseRevision` 由真实策略快照、Session、mode/trust/control revision、能力与效果上限、rule/contract/scope 和工具行为配置生成，正文、baseline、单次 inputDigest 与单次完整 decision revision 不进入该稳定结构。edit/write 的两个真实定义各有绑定：从 edit 签发，write 只比较 write 的当前稳定绑定，同时仍保存 write 本次完整 revision。文件内容与 baseline 变化不自动撤销位置授权，当前冲突仍由原文件适配器以零发布拒绝。

[普通 Host/父子/Planning 合成](../../permissions/README.md)要求所有真实参与方提供稳定复用能力，包括 already allowed 一方；双方待批候选精确相交 rule/contract/scope/bindings。任一方只允许单次、硬拒绝或无法描述未来能力上限时不提供联合范围。`satisfiesCheck:true` 是明确覆盖本方默认审核的许可；缺省不替代 checker。独立 checker 及其明确人工要求继续执行，审核批准、拒绝与技术失败各保原合同。隐藏展示选项不会撤销同一可信范围当前仍允许消费的 grant。

消费时 `getPermissionGrant` 按真实 Session 与 scopeDigest 查询，明确的持久前缀按工作区查询，核原卡、原 accepted revision、原 payload、当前消费能力及其稳定 revision。返回的私有 `GrantUse` 含原 grant/accepted revision、完整原 offer、本次 binding/reuseRevision 和原授权的签发序号 `seq`；本次 Execution/attempt/inputDigest、完整 decision revision、control/必要条件和仍必要的 checker/policy evidence 沿原 DispatchInput 传递。它不是公开 JSON token 或新的执行接口。取得资源并重核当前策略与真实领域事实后，`markDispatching` 在原 SQL 事务复核 owner、原批准、范围、消费 binding、稳定绑定、签发序号、撤销状态、控制与原必要读集，再同事务保存使用依据并标记派发。SQL 不运行领域 I/O，也不能锁住外部文件系统。

Shell 普通会话许可仍使用 builtin.shell.exact-command，只匹配精确命令。在已核工作区根执行的单个受支持脚本还绑定直接入口文件及常见包管理清单和锁文件的身份、大小与时间。复杂脚本或无法核实的脚本路径不提供此许可。这里不保证任意脚本的全部间接依赖均可分析。授权版本变化后重新核对原来源，不把旧决定解释成另一条许可。

MCP 工具进入适配器后仍可能等待共享请求槽。[出队复核](operations/commands.ts)按原 Execution 的持久派发记录重核实际执行组、会话、Run、工具、参数摘要、取消、许可、人工决定、权限控制与拒绝。此时清除对应 grant 会使尚未发送的 RPC 停止，保留已进入适配器的派发记录和未尝试外部调用的结果。独立宿主仍借用原会话连接时，还会复核该次借用所依赖的连接许可。其他消费者独立结算。见[授权撤销](../../../test/isolated/storage/permission-grants.test.ts)和[排队请求](../../../test/isolated/mcp/mcp.test.ts)。

范围批准写入答案后，到 owner 接纳前仍可能发生清除。[清除事务](permission-grants.ts)按原卡选项与实际可见范围，在 permission_grant_change 标记已答未接纳的范围决定，包括本会话、指定只读组合及同工作区长期规则。应用新引导也会标记本工作下尚未接纳的任务决定。重交原答案只查历史。owner 不能再用该答案签发授权，未答卡、单次选择与范围外的其他会话不受影响。首次派发必须持有原卡准确授权 ID 和范围，缺失时不能当作单次批准。

目录 epoch 仍为列举和清除提供一致性。其他授权的签发或撤销不会改写本条签发序号。clear 先提交时，已撤销的原授权在最终事务被 `permission_grant_changed` 拒绝，零 adapter 派发；dispatch 先提交则原效果可能继续，撤销只阻止以后派发。已派发失败、取消、owner 丢失与 unknown 沿原恢复合同，不能用 grant 重放效果。未派发完成决定因 steer 退休时，取消原卡、撤销该卡派生 grant 与推进原 Session epoch 共用原输入事务；其他会话级授权和原批准历史保留。

规则按静态可信装配启用，没有 registry generation 或激活控制面。规则缺失或合同不兼容期间不消费；恢复相同兼容规则时，尚未 clear 且满足当前策略的原授权可以再用。规则暂时切换不是用户撤销；clear 的单调 epoch 和 revoked_seq 使已经撤销的授权永不复活。语义不兼容的规则必须更换已确认合同身份，不猜测兼容。

默认 Shell 的 commandDigest 只是 Shell scope 中的领域事实，仍绑定完整命令、cwd/env、runner/资产、范围、timeout 与定义，不做前缀或模糊等价。准确 Tool → 自身 Job 的 [policy evidence](authorization-policy-evidence.ts) 引用同一结构化 grant，并核真实父链、owner、Run、命令/范围证明、当前 epoch 和稳定许可。只有明确允许 grant 满足默认审核的 binding 才沿该桥继续；不伪造当前脚本材料已经审核，不传播到独立 Job 或其他 Session。Worktree 的原 prepare/mutation 桥独立核完整计划与冻结范围，create 的固定 base commit/父目录身份失配时零 mutation；普通单次和 Auto 免审不新增范围取证。

`listPermissionGrants` 是纯查询，固定原 Store/subject/Session，以持久 change seq 固定 upper 做每页最多200项的 keyset 分页，不按总量淘汰。目录投影提供 rule/contract/scope、消费工具 bindings、展示与原批准出处，不暴露私有主体或完整 policyBindings。期间 clear 可移除撤销项，客户端须核当前 revision。`clearPermissionGrants` 使用观察 revision 做 CAS、原 commandId 幂等，HostMutation 与撤销在同一事务提交；响应未知只查原 command。关闭客户端不清除已保存授权。新版库与审核格式不读取、转换、清空或改写旧用户库，格式检查在只读 preflight 拒绝不支持的格式。

实现入口为 [grant SQL](permission-grants.ts)、[Interaction Gate](../../execution/interactions.ts)、单条失效写入 revoke 并更新原行，只有会话清空写入 clear。MCP 目录从原审批策略投影服务和工具名称，不改授权内容。拒绝同工作相同 MCP 效果时，其他匹配待办在同一事务内结束。

[接纳事务](interaction-operations.ts) 与 [最终派发](operations.ts)。2026-11-06，macOS／Bun1.4.4 当前工作树：以 `bun test --parallel=1 --max-concurrency=1` 完整执行 [Execution grant](../../../test/isolated/execution/permission-grants.test.ts)、[Store grant](../../../test/isolated/storage/permission-grants.test.ts)、[策略](../../../test/isolated/permissions/policy.test.ts)、[稳定绑定/AND](../../../test/isolated/permissions/grant-policy.test.ts)、[检查选项](../../../test/isolated/permissions/auto-check.test.ts)、[Planning约束](../../../test/isolated/permissions/constraints.test.ts)、[输入事务](../../../test/isolated/storage/inputs.test.ts)、[完成边界](../../../test/isolated/execution/completion-refresh.test.ts)和[父子绑定](../../../test/isolated/child/bindings.test.ts)，114项／1582断言通过。覆盖跨定义不同正文和完整 revision、第三工具拒绝、真实独立 checker 的批准／拒绝与必须人工、所有 AND 参与方、clear 派发竞争、201条以上授权分页、冷只读零重放及实际事务故障回滚。全仓 typecheck、文档结构检查通过；本机固定模型与 SQLite 证据不代替真实模型性能、客户端全过程或其他平台资格。

`builtin.mcp.session-connection` 只绑定核实的 `mcp.connect`。同根会话按准确服务身份匹配。后续连接通过原会话授权派生当前执行的决定，连接 Job 只接收本次父执行的证明。授权与进程的生命周期分离，撤销阻止后续派生。是否能借用仍在运行的传输由[借用事务](mcp-borrow.ts)独立核实。

`builtin.mcp.session-tool` 限明确封闭的查询。新卡仅有单次与「允许后续执行」，没有可复用候选时只保留单次。原申请人在原会话与同一来源授权和工具定义下按[候选](../../permissions/mcp-session.ts)限定的查询词和翻页范围使用。缺少共同证明时，该许可仅供本会话使用。

[同根会话共享](task-read-group.ts)只认新卡的 family 选项。签发与消费均校验 Store、用户、工作区、根会话、调用者、执行、尝试、输入和策略。普通工具按 scopeDigest 匹配，MCP 跨注册须具备共同只读证明和相同输入。每个执行者仍需自己的本地候选、有效委派与当前权限。派生答复只供本次调用，适配器使用本地核实的目标限制。工作树内部步骤可复核运行中的原父工具。指定应用的 shell.command Job 经已派发的原工具核对所在 Run 和直接委派，仍使用 Job 自己的绑定和目标。

单条失效写入 revoke 并更新原行，只有会话清空写入 clear。MCP 目录从原审批策略投影服务和工具名称，不改授权内容。拒绝同工作相同 MCP 效果时，其他匹配待办在同一事务内结束。

[接纳事务](interaction-operations.ts)在原申请人复核人工答复并签发许可后，一次处理已等待的匹配请求。后到请求在创建事务内检查同一来源。匹配者只保存其本地单次决定及原卡引用 `mcpReadSource` 或 `sessionGrantSource`，接纳和派发时分别重验原许可及本地策略，不新增可继续派生的许可。原卡在根目录只出现一次，根查看子授权时额外投影 `familyRootSessionId`，不更改原范围或摘要。根清除覆盖未接纳的原答复和已签发许可。使用者本地清除后也不能重新采用清除前的原卡。已明确拒绝的效果继续阻断。见[并发、后到、跨轮及撤销](../../../test/isolated/child/mcp-family.test.ts)。

`builtin.gui.session` 由会话审批卡的范围选项创建，沿用普通授权的主体、会话、策略绑定与撤销流程。内置浏览器另用 `builtin.browser.session`，按已批准的来源匹配，同会话内对打开和导航有效。网站和指定应用的新卡只签发该范围选项。旧全站授权在有效目录和复用查询中过滤，不能再签发或派发。冷重开沿用相同规则，无需改写历史行。派生消费仍按单次记账，不再签发许可，历史单次决定也不升级。拒绝站点或应用时，事务内一并结束同一工作、同一范围、已经待审的申请。后续新操作继续按原有拒绝匹配规则处理。脚本内部无独立 Run 的打开和导航须通过同存储、同会话和同工作的已派发 `browser.execute@1` 找到原 Run，再核对主子关系。精确应用额外匹配 app 和宿主身份摘要。旧版按应用自动审核的记录不满足这份人工许可。

`builtin.shell.desktop-application` 人工授权沿原会话 grant。查询在同一主体、会话和清除版本内先匹配应用范围摘要，不对所有应用共用固定条数上限。Auto 只复用已核实的[应用范围](../../../../../docs/active/authorization.md#内置桌面应用操作)，不伪造人工审批记录。首次直接审核并派发时封存应用范围和最近一次会话清除序号。后续查找和派发事务分别核对同会话、同主体的成功 Job、原审核决定、撤销、当前范围和稳定策略绑定。清除后旧审核不能再次命中。通用 GUI 命令不能使用该授权。

动态 MCP 普通查询在 Auto 下只从同一根工作内成功派发并完成的[原始审核](mcp-query-evidence.ts)复用。原审核须低风险、高授权、范围匹配且未禁止。同会话核对原 Run、完整策略与动作。跨会话另要求同用户和工作区、相同的任务原文、来源及接收者共同证明。直接子会话还要逐一核对原派发的委派审核、载体和任务内容。引导、续作或缺少证明时不跨执行者复用。[策略贡献](../../permissions/mcp-evidence.ts)逐项核对本地注册、工具版本及允许的查询。查找和派发均核验原批准、效果、完整输入、审核器、根及本地清除代次。复用记录本身不能作为新来源，也不写入人工授权列表。每次业务调用都独立派发和回执。

[明确拒绝](interaction-operations.ts)按同根工作、主体和宿主识别的同一效果关联。人工拒绝核对已应用的答案命令与原申请，模型拒绝核对已完成的审核评估。重新申请、Auto 审核与最终派发均要检查，清除许可、切换执行者或改成 Full 不会删除拒绝。浏览器只在宿主核实相同公开资源及操作后才关联拒绝，其他对象不受影响。超时、取消或工具返回文本不充当拒绝。见[独立策略与接收者反例](../../../test/isolated/permissions/mcp-session.test.ts)、[父子授权与拒绝](../../../test/isolated/child/bindings.test.ts)和[服务层父子调用](../../../../../apps/service/test/isolated/subagent-mcp-review.test.ts)。

验证入口包括[任务内复用、接纳前清除、首次派发凭据、引导与撤销](../../../test/isolated/execution/permission-grants.test.ts)、[三名并发子任务的两项许可与同根续作失效](../../../test/isolated/child/bindings.test.ts)、[工作区冷重开与变更](../../../test/isolated/execution/workspace-command-grant.test.ts)、[真实 Shell 解析与脚本变化](../../../test/isolated/permissions/shell-flat-input.test.ts)以及[客户端目录边界](../../../../client/test/isolated/permission-grants.test.ts)。固定执行器不发出真实网络请求，平台命令能力按各自环境验证。
