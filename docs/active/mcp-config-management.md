# MCP 配置来源与变更

状态：active
读取时机：修改 MCP 配置来源、schema、路径、Repository mutation、文件 watcher、Supervisor reconcile 或 TUI 配置边界时。
验证：`bun test packages/ui/test/tui/mcp.test.tsx packages/ui/test/tui/mcp-connection.test.tsx apps/cli/test/isolated/tui-mcp-host.test.ts apps/cli/test/isolated/tui-mcp-connection-host.test.ts apps/cli/test/isolated/tui-mcp-connection-restore.test.ts`、`bun run typecheck`、`bun run check:unified-agent-boundary`；默认来源、认证与实际平台资格分别按[Service owner](../../apps/service/README.md)、[MCP owner](../../packages/agent/src/mcp/README.md)与[当前进度](../plans/unified-agent-refactor-v1-progress.md)核对。
相关：[Agent Note 0019](../../.agents/notes/implemented/feature/2026-07-19-mcp-two-config-locations.md)、[Agent Note 0013](../../.agents/notes/implemented/feature/2026-07-16-mcp-credential-store-and-oauth-session.md)、[Agent Note 0014](../../.agents/notes/implemented/feature/2026-07-17-mcp-tool-visibility-and-policy.md)、[Agent Note 0018](../../.agents/notes/implemented/feature/2026-07-19-mcp-tui-select-management-center.md)、[认证契约](mcp-authentication.md)。

## 来源与优先级

项目服务继承[工作区信任](mcp-project-approval.md)。

全局来源位于用户主配置旁的 `~/.kite-code/mcp.json`，所有 Profile 共享文件与修改锁。项目来源为 `.kite-code/mcp.json`。两级主文件中的 agent.mcp 按[资源选择规则](../../packages/agent/src/config/resource-selection.ts)取交集。限定来源只确定候选，当前 Store、Profile、工作区的认证与准入仍独立复核。Profile 备份不覆盖共享声明。

[自定义来源的运行时选择](../../apps/service/src/mcp-sources/create-selection.ts)按实际服务复核声明、规范化传输、物理来源、选中状态、工作区信任与凭据绑定。进入同一[连接审批](../../apps/service/src/permission-configuration.ts)后，准确匹配的用户级和项目级 stdio 启动都能承接同一次批准，远程业务调用另行授权。建立和维持普通连接不依赖其他服务的文件修订。无法读取凭据记录时，依赖该记录的服务不可用。无凭据的用户级 stdio 仍核对其声明和项目同名遮蔽。修改配置、显式替换连接、缺少逐项证明的历史记录仍保留完整读集校验。

新正式/default/CI已使用通用Service。trusted programmatic registry 提供 `mcp.servers` Query、`mcp.server.select` 普通 Action，以及准确原 live connection 的 `mcp.catalogue.refresh`；六字段 read-set 和实际 Workspace identity 进入文件锁/HostMutation复核，不由通用patch注册原始Server。默认用户来源是选定Profile/mcp.json，项目来源是canonical Workspace/.kite-code/mcp.json；同名项目声明即使disabled/invalid/pending/rejected仍遮蔽用户来源，不读旧全局home或转换旧数据。raw原文留宿主私人源，目录只保安全ID/transport/source/digest/status；绑定凭据和实际连接分别是普通Action/Job，不授Tool权限。当前实现与实际三段Ask、漂移前零vault/RPC、默认源码外stdio及nested source child证据归[Service owner](../../apps/service/README.md)、[MCP owner](../../packages/agent/src/mcp/README.md)和[scoped提案](../../.agents/notes/proposed/architecture/2026-10-03-scoped-default-mcp-sources.md)。OAuth/续期与四个普通认证Action已接入同一Vault，原申请及owned清理合同见[认证边界](mcp-authentication.md)。公开child冷恢复、系统浏览器/OAuth PTY及完整平台资格仍按实际证据核验。

Windows 的项目来源发布在 host 明确选择的普通 Workspace scope 内通过原生 `writeScopeFile` 新建私有临时文件，持有原父 HANDLE，复核叶子 private ACL、单链接及路径身份并 Flush；不要求或修改工作区目录的私有 ACL。Profile 声明、认证元数据和凭据继续采用私有父目录政策，工作区内容不因此成为授权。完整写入边界与反例归[配置 owner](../../packages/agent/src/config/README.md)和[Windows 路径 owner](../../packages/agent/src/platform/windows-path-security.README.md)。

## 当前 TUI 的有限选择

新 `/mcp` 通过共享UI的[MCP port/panel](../../packages/ui/src/tui/README.md#mcp-安全目录与原选择意图)和[CLI host](../../apps/cli/README.md#tui-mcp-目录与配置选择)接固定Query及普通Server选择Action。上下/Enter/Esc、可见刷新/原结果查询与独立user/project范围确认保原Select取舍；Query零Model/连接/凭据。准确Command受理仅pending，保存确认须原subject/Store/requestSHA、成功Execution binding及真实HostMutation applied/CAS receipt和原GET一致；发布后SQLreceipt故障继续unknown，不重POST。JSONC注释与未知字段保留，外部CAS冲突零修改，普通Ask批准前零修改。

CLI host 现在独立持久保存 `ui/mcp-selection-intents.json@1`。成功 durable prepare 才允许当前首次 POST；原 body/request SHA、subject、Store/Session/Workspace/identity 与冲突判定在短写锁内核实，同 ID 或冷记录只查原 GET，128/16MiB 不淘汰 unknown。冷列表与详情提供全部同 Session 原 ID，空或失败目录也可用键盘选择；选择本身不查询，显式“查询原操作”才 GET。历史读取不要求 Server/物理 Workspace 仍存在，新修改继续核当前 identity 与完整 read-set。关闭/切 Session 只停读取，原结果不授予新的权限，成功 GET 不清 SSE stale。

当前 Ink15项501断言和源码外真实 PTY1项21断言证明键盘可达、范围确认、原 active Run/审批/history/draft 保留；冷 Host 的物理 socket 丢失/SIGKILL 和历史查回、journal 边界另由[CLI owner](../../apps/cli/README.md#tui-mcp-目录与配置选择)记录。维护 closed v8 以独立 Agent codec 采集完整原字节；旧 v2–v7 白名单不扩大，换 Store 恢复不重绑身份、不自动 GET/POST，详见[维护 owner](../../packages/agent/src/maintenance/README.md#mcp-选择意图的独立离线资产)。[真实冷重开 TUI](../../apps/cli/test/isolated/tui-mcp-cold-pty.test.ts)当前1项44断言覆盖首轮真实两申请、正常 Ctrl+Q 与同 Profile/Store/subject/Session/Workspace 空目录逐键选择第二原 ID，再显式 GET-only；冷轮所有 POST/Model/Run/凭据/RPC/取消均零。它限 macOS paired 正常退出，独立于物理丢响应/SIGKILL 的 cold Host，未涵盖全部异常收尾。原工具详情已由不可变metadata和公共reader补齐；完整认证、强制重连、增删、正式安装及三平台仍未闭合。产品预期和当前可执行步骤见[MCP指南](../handbook/clients/tui/guides/mcp-and-skills.md)。

公开 Service 的[冷后显式新连接](../../apps/service/test/isolated/mcp-cold-reconnect.test.ts)当前1项65断言通过：同 Profile/Store 的旧历史 GET 不连接，新 key 经新的独立 Action/Job Ask 后发现新目录并完成真实 Tool，旧 record 不被替换连接污染，source 漂移阻止派发。该本机 auth:none/loopback 正常 paired 关闭资格由[Service owner](../../apps/service/README.md)维护；它没有增加面板重连、认证或增删功能，也不证明崩溃接管和三平台。

## 当前显式连接与原申请

[用户设置来源决定](../../packages/agent/src/storage/sqlite/host-mutations-README.md#用户-mcp-启动依据)绑定原 Store、主体、服务与实际来源摘要。Service 每次启动只恢复当前主体确认过、仍启用且与当前目标匹配的用户来源。Agent 写入的声明、手改文件、旧版缺少目标证明的回执与单独的配置选择均不足以启动。手动断开在重启后持续生效，明确重新连接或启用后恢复。用户决定不扩展到项目来源或其他主体。见[冷启动和断开回归](../../apps/service/test/isolated/user-mcp-management.test.ts)。

Native 用户级自定义表单现通过独立 HostMutation Add 保存结构化 STDIO 参数／非秘密环境值／命名环境传递／工作目录，以及 HTTP 非秘密标头／命名 Bearer 和标头变量。命令名只在保存时解析为准确可执行程序，Windows 传输后端继续只收绝对 `.exe`，不增加 Shell fallback。新标头和宿主环境引用仅限用户来源，项目条目明确拒绝；普通 Session Source Add 工具的 basic 输入、原定义版本与工作区信任规则保持。完整字段、秘密隔离、持久校验与实际平台证据归[Service owner](../../apps/service/README.md#自定义-mcp-表单与启动配置)。

新面板的可见Request connection经独立确认，只申请普通 `builtin.mcp/mcp.connect@1`；准确selected/admitted/available来源与完整Workspace目录在Host复核，来源捕获与实际connection Job仍沿Service普通许可和最后派发检查。accepted不等ready，warm可复用原Job；原ready、当前live/currentGeneration和created/reused独立。有限只读 `mcp.connection@1` 核原Action/Job/parent/ref/inputDigest，完整envelope≤16KiB，不输出transport、凭据或定义正文。holder unavailable时generation为null，原ready不变。

独立 `ui/mcp-connection-intents.json@1` 沿private/Profile/data-lock/CAS持久保存原request/subject/身份/摘要/phase。128条/16MiB与Store+Session+Server未知冲突在prepare前核实；冷或既有记录只有原GET，不恢复首次POST权。空/failed/removed目录仍可选择同Session原ID，选择零GET、明确Check才查询；换Store/subject在HTTP前拒绝。closed backup v9只在资产实际存在时创建，v8及所有旧白名单不扩大，恢复保原bytes和A身份。实际Host A→B已有list/lookup/duplicate submit全HTTP0、RPC0增量、原cursor/bytes保持资格。

当前普通实际Host4/90、Query3/106（含stop pending/unknown）、journal5/174、维护4/37、UI与Select/Tools/preferences邻接38/699和源码外80×24当前PTY1/61分别保各自范围。当前候选暖新建/复用、同Store冷原GET与明确新申请、shared detach保持live和正常清理均已验证；中文固定文案与外部metadata保真由Ink单独核实，当前实际PTY为英文。异常cleanup、强制warm重连、完整认证/增删和三平台未由本片完成。精确合同及证据归[Agent](../../packages/agent/src/mcp/README.md#原连接申请的有限事实)、[CLI](../../apps/cli/README.md#tui-mcp-显式连接与原申请)、[TUI](../../packages/ui/src/tui/README.md#mcp-显式连接与原申请)与[maintenance](../../packages/agent/src/maintenance/README.md#mcp-连接申请的独立离线资产)。

## 项目来源决定与历史读取

默认服务不读取旧的项目来源决定。项目来源目录为只读，按工作区信任和启用状态自动接入。

## 强制重连的来源、发布与恢复边界

新正式TUI以独立普通 `builtin.mcp/mcp.reconnect@1`替换准确当前live holder，普通connect继续同来源暖复用。target与新replacement分别证明：旧Run host-selected server只证明选择，当前Source完整capture/read-set/config由Service独立准入，static只核factory固定config，不能互换或改写旧Run snapshot。完整协议和holder发布归[Agent owner](../../packages/agent/src/mcp/README.md#强制重连持久发布与原事实)，可信resolver归[Service](../../apps/service/README.md#当前来源的强制重连准入)。

旧owned transport实际stop与原Job持久transportStopped成立后才ensure新Job。R和新Job许可独立；旧停新deny/drift/fail保持旧停止事实，无自动恢复。阶段CAS只是索引，结果提交前保private publishing fence；完整原R succeeded与真实新Job/catalogue证明后才发布Step/wire/live。Query按成功事实后await该私有确认，cold旧ready不重建ticket。未提交原Action的Core串行边界与实际故障复验单独保进度，不以目录ready代证。

新建立失败的ready拒绝不代替Job持久终态：producer仅在建立/preflight失败或已结束路径沿原ref、signal和既有timeout等待，再核完整stopped/unopened证明。仍live的新holder若发布失败继续unknown/quarantine；等待未确认也保unknown，迟到Job终态不追改原R。这个收尾边界不新增恢复权、Query写入或通用Execution模式，真实屏障与超时验证由[MCP owner](../../packages/agent/src/mcp/README.md#强制重连持久发布与原事实)维护。

原重连Query闭合有限事实≤16KiB，历史零Source/Workspace文件/vault/transport/Model/补写。Caller独立原intent journal与ordinary journal同短锁核Store+S+Server未确认冲突；只有本次durable prepare可首次POST，cold/duplicate仅原GET，foreign身份全部HTTP前拒绝。条件v11保存原bytes/subject/SHA/phase，旧v2–v10白名单不扩大，新Store不retag或授热权利。操作归[TUI手册](../handbook/clients/tui/guides/mcp-and-skills.md#强制重连与原申请)，Caller与维护归[CLI](../../apps/cli/README.md#tui-mcp-强制重连与原申请)及[maintenance](../../packages/agent/src/maintenance/README.md#mcp-重连申请的独立离线资产)。当前有限真实范围、失败和未验证窗口沿[进度](../plans/unified-agent-refactor-v1-progress.md)记录，OAuth/续期、增删、持续Soak及三平台另验。

## 来源条目增删的发布与原结果边界

普通 `builtin.mcp.sources/mcp.source.add@1` 与 `mcp.source.remove@1`只变更准确来源条目。Add 为闭合 basic name/无凭据 HTTP URL/绝对 STDIO command；同层已有名称拒绝，trusted 原 E 的 creation marker 参与 raw fingerprint，旧批准不能在同配置重新新增时复活。Remove 核准确 effective source/serverId/raw digest/read-set，current preview 把 project 移除后显露的安全 user 声明单列。项目新增仍需独立 Source 批准，UI Confirm 和普通 Action 审批不授来源或 Tool 权限。

[Source leaf](../../packages/agent/src/config/README.md#private-mcp-sources-and-approval-metadata)持固定排序的 user/project/approval/binding 短 OS 锁重读完整六字段 read-set，真实 publication callback 复核 canonical root/entity/variables/abort，准确 JSONC 语法编辑保未触及 fields/env/comments/CRLF。临时文件 fsync、rename、directory sync/read-back 与 SQL Mutation 分属非原子介质；发布后错误保 outcome_unknown，不能重 POST、改 key 或用当前文件修造成功。非合作外部编辑者的最后检查至 rename race 和移根 scratch 限制保留。

[Service owner](../../apps/service/README.md#来源条目增删与原文件回执)从实际 Session/Workspace/Store、原 C/subject/requestDigest、真实 root-work E/definition/input/dispatch 和准确 HostMutation scope 证明 producer。历史 `mcp.source.mutation.result@1 {commandId}`只读原持久 SQL，saved 须完整 finalization、原 result binding、applied Mutation 与准确 leaf old/new ETag、marker/raw digest 全部一致；phase、C applied 或当前文件单独不证明发布。历史 Query ≤16KiB、actions/artifactRefs 空，零当前 Source/physical Workspace 文件、Vault、transport、Model 或补写。

[Caller Source 文件边界](../../apps/cli/host/mcp-source-journal-files.ts)只管理来源配置变更的原申请。新请求先持久化，结果未知时保留原标识，不自动重发。

条件 [backup v12](../../packages/agent/src/maintenance/README.md#mcp-来源条目变更申请的独立离线资产)保完整原 bytes、subject、Store/S/请求摘要/phase，新 Store 不改标、不授热权利；旧 v2–v11 的准确白名单不扩大。产品操作归[来源条目增删](../handbook/clients/tui/guides/mcp-and-skills.md#来源条目增删与原申请)，源码外真实键盘、物理 POST/GET 丢回复、当前统一与完整默认的准确输入和限制归[进度](../plans/unified-agent-refactor-v1-progress.md)。

当前 Remove 在原身份/read-set与同一个实际协调器下预检准确 owned OAuth 后端，再发布声明，最后本地清理。共享手工 Bearer 保留；disable、shadow或手工声明修改不清凭据，也不停止原连接。credentialCleanup 独立记录not_attempted/not_needed/completed/failed/outcome_unknown；实际声明已发布但清理失败时，原Mutation仍applied、Execution保unknown，有限历史phase saved只证明声明发布，reason与cleanup明确部分结果。历史只原SQL、零Source/W/Vault，不能补清理、回滚或重POST。持续Soak、完整T/E与三平台仍按[当前进度](../plans/unified-agent-refactor-v1-progress.md)核验。

## 当前 OAuth 配置与普通认证

[认证owner](mcp-authentication.md)使用同一个CredentialVault的owned域：显式oauth只携有限profile/scopes/clientId/opaque clientSecretRef，省略HTTP auth的auto资格只来自当前进程同域真实401；none/manual不升级。认证metadata与原始来源留host private，列表与历史不公开URL/secret/body。工作区信任、普通Auth Action许可、实际连接Job和Tool权限分开。恢复/提前refresh只消费已存材料，不打开callback/browser或DCR，401不自动重放。

四个Auth Action输入闭合serverId/full expectedReadSet，原C/E即持久意图与效果回执；status只当前安全presence，result只原SQL证明。TUI复用caller-intents资产，Review/独立Confirm、cold选择零GET、明确Check原查询、显式execution.cancel，成功后连接另行申请。只在实际caller文件含Auth时选v13，旧v2–v12及其他独立Source journal不扩大；恢复保原身份与字节，不恢复热POST权。

## 配置变更的约束

修改前核对目标文件身份、来源和条目版本，冲突时不得覆盖。保留无关 JSONC 字节、注释、环境引用和文件权限。临时文件与目标同目录，写入和替换须满足文件安全约束。保存项目条目不代表批准。

项目策略只能收紧工具可见性、审批与重试，不能借声明降低效果等级或增加执行资格。未知字段不授予正文访问或外发许可。凭据引用、OAuth 和清理边界见[认证契约](mcp-authentication.md)。

文件变化只提示重新读取。来源或配置改变后，即使工具参数定义相同，也要按[当前调用契约](mcp-runtime-governance.md)复核连接代次、工具身份和授权。不得自动重放已登记、结果未知或正在完成的外部写入。

## Profile MCP 原配置恢复

Profile 备份保留历史 `mcp.json` 和 `mcp-auth-bindings.json` 的原字节，不备份全局配置或工作区文件。恢复后按当前工作区信任和凭据身份核实可用性。

恢复的新 Store和 physical Profile继续现有完整 binding scope核验，无认证用户来源保留配置并按当前 Store 的有效用户决定确定启动资格，项目和 credential旧决定不匹配；当前普通 Action／Question追加新记录，旧 proof保持原 Store／Session／Interaction。冷 source GET不连接、查 Vault或重放。源码外 installed CLI→默认 Service A/B/B-cold的实际范围与 credential transport未派发限制归 owner和[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07profile-mcp-配置备份恢复)。此新资产不扩大普通 caller grammar或把原申请升级为当前权限。
