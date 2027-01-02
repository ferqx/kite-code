# 有限宿主外部操作 Journal

`beginHostMutation/finishHostMutation/getHostMutation` 仅供宿主配置/凭据管理审计，不关联 Session owner，不授予执行能力，也不替代配置文件 CAS 或 vault 权威。新增 host_mutation 表是十六张 core 表之外的有限外部操作日志。

begin 核原 Store、commandId、subject、闭合 kind/scope 与 requestDigest。只有 created=true 的首次 pending 登记可由宿主实际执行一次外部 I/O；同 ID 同绑定重试 created=false，pending 只能诊断，不自动重做。finish 是 pending→applied/failed/outcome_unknown 的短事务 CAS，相同终态/receipt 幂等，不同结算冲突；原终态不能被普通失败覆盖。跨原 Store/subject 查询拒绝，readonly get 不写。

支持 config.user.write/config.workspace.write/config.repair/credential.put/credential.revoke。配置 safeRequest 只有 scope/workspaceId?/ifMatch 与 write 的 operationCount；workspace scope 必须准确等于真实 Workspace ID。凭据只留 user scope、os/temporary persistence、revoke 的 vault 规范 opaqueRef，以及显式模型凭据操作的 `credentialOwner:models`。旧请求省略 owner，保持 Profile 默认归属及原有摘要；模型归属纳入完整语义摘要，不能复用旧命令 ID 切换存储。完整操作内容和 credential plaintext 不入数据库；requestDigest 由 Service 的私有 profile HMAC key 对完整语义生成，Store 保存 64hex，不能伪称验证外部文件 CAS。

receipt 为闭合集：普通 config 仅 status/code/etag，modelSettings 的 applied 后继摘要见下文；credential 仅 status/code/opaqueRef/persistence/revoked。opaqueRef 复用 vault 的 credential:UUID 格式，code 是有限原因标识；没有 raw error、secret、配置值或 arbitrary 文件路径字段。所有查询与终态仍属于唯一 Store Worker，不增加自动恢复或后台重试服务。

真实测试 `test/isolated/storage/host-mutations.test.ts` 使用两个 Worker、新临时 profile 与无害 ledger：并发只有一个 created；外部效果后真实 terminal SQL 触发器失败留下 pending，重试不增 ledger；终态不可改写；错误 Store/主体、明文、非法字段与不准确 Workspace scope 拒绝；readonly 重开保持原事实。实际 Config/vault adapter 及 HTTP 管理验证由 Service/config owner 执行。


`permission.mode` 与 `workspace.trust` 是有限宿主控制记录。项目移除标记在原事务生效，项目授权的读取、写入和派发均要求工作区仍有效。原操作回执可查，不能用于新项目。`workspace.trust` 内部请求必须携带宿主核验的逐项读取范围摘要 `scopeHashes`，无额外授权时为空数组。`workspaceOnly: true` 只接受授权请求和空范围数组，写入原意图以核对命令重放。整体摘要仅用于观察范围校验。`readHostControl` 返回原主体/范围下最新 applied 控制与 Decimal64 revision，不接入执行 owner。`PermissionDecision.controlReads` 最多封存三个准确 kind/scope/revision，不含调用者可自报的主体或 parent。最终 [host-control-dispatch.ts](host-control-dispatch.ts) 从实际 Execution→原 Command/root Session/Workspace 派生范围，核实当前 Store 和准确 applied revision；旧 proof 抛出 `permission_control_changed`，与业务必要条件和 human/reviewer proof 同处派发事务。审批接纳后的返回不得删除原控制 read set。真实[SQL/Host 测试](../../../test/isolated/storage/host-control-dispatch.test.ts)覆盖批准后更新、child scope、原 Store 与未知 scope，零未授权 adapter 效果；控制管理的外部请求/HMAC/receipt 与配置权限策略由 Service owner 装配。

运行中动态重判由 [Interaction owner](interaction-operations.ts) 的 owner-only `refreshApproval` 与[check owner](authorization-check.ts) 的 `invalidateAuthorizationCheck` 保存有限准入事实。它们只作用于当前 Store、真实 owner、原 planned 未派发且未取消的准确 Execution，事务复核当前根控制 read set；旧人工卡置 cancelled 并解除旧绑定，只撤销该卡尚未消费的同命令 grant，原 request/source/answer 不改写。唯一派生 `interaction.invalidate/authorization.invalidate` Command 保存 `permission_policy_changed`、原卡／check／target 和当前 policy revision；重复查回，不执行工具或模型。原 check 自身按实际执行状态收束，不能借失效操作假造终态。最终 reviewer gate 只忽略与该 target、check、主体、Store、工作及本次派发 revision 全部相符的失效回执，新的审核和新的人工要求仍独立核实。持久 `host_control.changed` 沿现有 change waits 唤醒，lifecycle 观察不承担审批恢复。

[权限变化时的审核失效](authorization-check.ts)仅由原 owner 对未派发的 planned 目标执行。新控制读数须匹配 Store，模式修订确实改变且信任边界仍成立。原待审或仅此一次的批准连同旧策略和读数保存在内部失效命令中，公开回执只说明目标和变更原因等非私有信息。失效与释放当前审核位置同事务提交，原拒绝或失败不能借此清除。此前的回调不能授权新策略，派发仍按原执行 ID 重新判定。


仅 config.user.write 的 user 范围可携封闭 `modelSettings` 安全 marker，仅 `{expectedReadSet:{userEtag,workspaceEtag,explicitDigest,effectiveDigest},operation:{kind:"enabled",modelId,enabled}|{kind:"effort",modelId,reasoningEffort}}`，其中 effort 为有限枚举或 null。仅 user scope 额外支持 `{kind:"contextWindow",modelId,contextWindowTokens}` 和 `{kind:"providerEfforts",connectionId,choices}`。上下文接受正安全整数，连接 ID 为 64 位小写十六进制标识，可选档位只接受非空且无重复的六档子集。两个值都可用 null 清除覆盖。完整操作参与同 ID 校验。userEtag 必须与 ifMatch 一致，workspaceEtag 必须为空。旧的默认模型、角色和项目级标记在写入、读取、完成时均被拒绝。未知 purpose/字段、隐藏主体和坏 hash 被接纳前拒绝。同 ID 下 marker 任一事实改变都冲突。Core只验证这些普通配置审计数据和原身份，不判断模型有效性、不新增调度或业务表；完整候选规则属于 Service Settings。模型 applied 回执可额外保存封闭 `postReadSet:{userEtag,workspaceEtag,explicitDigest,effectiveDigest}`，三个非空摘要均为 64hex，userEtag 必须等于同回执 etag，workspaceEtag 必须为 null。该字段只属于实际 modelSettings purpose 的 applied 终态；provider、普通 config、credential 以及 failed/unknown 不得携带。旧无此字段的 applied 回执继续可读，但不提供安全续写证明；字段不改变原 marker 或授予自动重做权限。Core 只校验有限语法与原范围，不计算外部候选摘要。 [host-mutations tests](../../../test/isolated/storage/host-mutations.test.ts) 验证恶意 marker 零接纳、原事实不可替换。


config.user.write 的 user scope 可携封闭 providerSettings，与 modelSettings 互斥且 operationCount:1。marker 恰含原四字段 readSet（workspaceEtag 必须 null、userEtag 等于 ifMatch）和 {provider,connectionId,baseURL,modelNames,credential,protocol?,kind?,name?,initialModelSettings?,removeModelNames?,modelChanges?,effortChoices?}；provider 为四个明确字符串值，可选 protocol 仅为 chat-completions／responses 并参与完整原意图身份、connectionId 为 null/64hex、URL 无 userinfo/query/hash，credential 为 keep/replace/none。新建连接或给已有连接新增模型时允许非空 `initialModelSettings`；[共享校验](../../config/model-settings.ts)按准确名称核对 `modelNames` 的不重复子集、布尔启用值、可选显示别名和可选正安全整数上下文长度。已有模型可在 modelChanges 中用 newName 指定新的模型 ID、单独修改 alias 或用 null 清除别名，服务另拒绝指向连接已有模型的名称。删除已有连接中的精确模型时允许非空 `removeModelNames`；同一共享校验要求其只用于已有连接 upsert、名称去重且首尾无空白、不超过 256 字符、不含换行或 NUL、与 `modelNames` 不重叠，服务拒绝未知名称，成功时清理对应默认、快速模型角色与用户配置偏好。Core 不接受秘密、路径、主体或隐藏 Workspace。原 Store/subject/command/kind/scope/完整 marker 与 HMAC digest 绑定不变。

receipt grammar 由持久原 marker 决定，分开核 credentialState:unchanged|stored|outcome_unknown 与 configurationState:not_attempted|published|outcome_unknown。opaqueRef 当且仅当 stored；applied 必须 published/已知凭据/etag，failed 两介质必须已知且无etag，unknown 至少一个介质未知。普通 config/credential receipt 不接受该复合格式。Core 只记录结果，不核 vault I/O、不回滚、不自动重发；实际配置合法性与两个介质发布属于 Service owner。[真实 Worker 测试](../../../test/isolated/storage/host-mutations.test.ts)核原 marker、身份冲突、秘密/authority拒绝和对应终态。

Provider marker可选kind为upsert/remove、可选name为有限非控制字符名称；省略kind兼容原保存。remove须准确connectionId、credential=none、空modelNames且不接受removeModelNames，秘密仍不进入safe_request。写入前的闭合集与维护codec一致；实际Worker正反例核命名／Responses身份、同ID变更冲突、坏删除请求和非法removeModelNames零journal行。删除连接及删除模型都沿同一原命令身份、read-set和未知结果查询，不用新命令重放。


## 用户 MCP 启动依据

用户明确添加、启用、连接或重连成功后，[Service 设置入口](../../../../../apps/service/src/user-mcp-management.ts)在原配置操作回执中记录 `sourceDecision`，只含 serverId 和实际来源、原始声明及有效传输的组合摘要。Store 核对原操作类型、服务身份与字段，Service 核对当前目标、启用、凭据和业务消费者。该证据不签发工具权限，也不重做原配置操作。

[readUserMcpDecisions](host-mutation-operations.ts) 在原 Store、主体及 user 范围内按接受顺序选择每个服务的最新决定。手动断开、禁用或移除已登记且清理尚未确认时，旧启动资格也不能复活。仅有旧连接回执、未经确认的配置文件或 Agent 声明时，等待用户明确启用或连接。验证见[回执闭合和停止意图](../../../test/isolated/storage/host-mutations.test.ts)与[冷启动及凭据轮换](../../../../../apps/service/test/isolated/user-mcp-management.test.ts)。
