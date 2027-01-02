# MCP 凭据与 HTTP OAuth

状态：active
读取时机：修改 MCP auth schema、共享 CredentialVault、owned OAuth 身份、HTTP header 注入、OAuth Session、callback/browser、认证原结果或来源删除清理时。
验证：`bun run test`、`bun run typecheck`、`bun run check:unified-agent-boundary`。协议、默认装配和取消由 [Session](../../apps/service/test/isolated/mcp-oauth-session.test.ts)、[Actions](../../apps/service/test/isolated/mcp-oauth-actions.test.ts)、[HTTP ownership](../../apps/service/test/isolated/mcp-http-oauth-ownership.test.ts) 和 [Source 集成](../../apps/service/test/isolated/mcp-source-oauth-integration.test.ts)负责；真实平台资格按[进度](../plans/unified-agent-refactor-v1-progress.md)核对。
相关：[当前决定](../../.agents/notes/implemented/architecture/2026-10-05-owned-mcp-oauth-and-original-auth-actions.md)、[原生存储历史理由](../../.agents/notes/implemented/feature/2026-07-16-mcp-credential-store-and-oauth-session.md)、[控制面](mcp-control-plane.md)、[来源配置](mcp-config-management.md)、[Agent MCP](../../packages/agent/src/mcp/README.md)、[Service](../../apps/service/README.md)。

## 一个 Vault 与准确 owned 域

Native 全局设置是独立的用户请求路径：[user-mcp-management](../../apps/service/src/user-mcp-management.ts)以真实 Store／认证 subject／HostMutation 管理认证与设置连接，零 Session／Workspace。其[用户凭据域](../../apps/service/src/user-mcp-credentials.ts)从 Profile、Store、准确用户来源 identity／raw／transport／server／auth-profile 派生，不含当前 Workspace；后续真实任务只在匹配的 user source 下复用它。手工引用的用户批准有独立 closed kind 和 HostMutation proof；consumer 再核准确原操作与绑定摘要。旧 Workspace binding 和项目来源不能自动转成此全局域，用户设置 ready 也不能授予 Tool 权限。以下 Session Action 合同适用于仍使用该入口的实际 Run、TUI 和历史请求。

受管用户来源在确认来源决定后使用共享连接。显式登录、刷新或清理先收束旧传输。OAuth 令牌隐式续期时核对当前 tokenRevision，不能带着旧私有目录使用新令牌发送原请求。旧目录立即失效，再由同一来源资格建立新授权上下文并发现目录。保留用户的来源选择，不重放原业务。手动断开后，凭据刷新本身不能恢复该来源。参见[用户设置回归](../../apps/service/test/isolated/user-mcp-management.test.ts)。

每次保存令牌都会改变私有目录绑定的 `tokenRevision`。同一签发方、同一原凭据且 scope 集合未变的刷新保留 `grantId`，仅用于标识会话许可所属的授权。刷新未返回 scope 时沿用原值。重新登录、清理后重授、授权范围改变都产生新的授权身份。旧 v1 凭据以首次读取的原令牌版本为初始身份，读取本身不改写记录。首次同范围刷新会在 Vault 的 v1 记录内保存可选 `grantId`。早期只接受固定字段的客户端无法读取带此字段的记录，降级时可能需重新授权。参见[续期测试](../../packages/agent/test/isolated/mcp/oauth-provider.test.ts)。

Run 中的 Login 仍是同一个普通 Action：Agent 的 nested Action 端口在 Store 事务核父 Tool、Actor、root work 与活动 Run，并记录父取消边；Service 只装配 HTTP／OAuth port。保存准入不表示认证完成，冷记录缺原热 binding 时仅可观察，不能按当前默认配置重新派发。[真实 nested 验证](../../packages/agent/test/isolated/extensions/nested-actions.test.ts)与[原完整认证终端场景](../../tests/tui-system/scenarios/mcp-authentication.test.ts)覆盖该调用者路径。

生产沿默认 Service 的同一个 [CredentialVault](../../packages/agent/src/config/credentials.ts) 与 [native backend](../../packages/agent/src/config/os-credentials.ts)，只用 `@napi-rs/keyring`，没有 CLI、明文文件或自建加密 fallback。backend 的 available、locked、unavailable 来自实际操作；不可用时 OAuth 依赖局部拒绝，不阻断无关普通任务和 SQL 历史读取。factory/import 不读取保险库。

手工 secret 继续使用 `credential:<uuid>`。OAuth 使用同 Vault 的闭合 `mcp.oauth` owned scope，account 是 domain-separated SHA-256；普通 UUID 接口不能访问它。Service 从真实 Profile access key、原 Store、Workspace/physical identity、Source identity、Server、raw/transport digest 和 auth profile 导出 owned 身份。同 Workspace 后续 Session 可复用准确材料，Session/Execution/当前权限仍独立核验；新 Store、同路径换根或 Source 漂移不自动承接旧材料。

[OAuth provider](../../packages/agent/src/mcp/oauth-provider.ts) 只把 tokens、dynamic client information、discovery state、时间及 tokenRevision 写入 owned account。PKCE verifier 和随机 state 仅在当前 flow 内存中。完整材料最多 64KiB。保存和读取都检查 Bearer 类型与 8000 字符上限。除原有的 [Bearer 格式](https://www.rfc-editor.org/rfc/rfc6750.html#section-2.1)外，兼容 [Workers OAuth Provider](https://github.com/cloudflare/workers-oauth-provider/blob/main/storage-schema.md) 的三段式访问令牌。仅允许两个冒号分隔的三个非空段，每段仅含 ASCII 字母、数字和 `-._~`。令牌作为整体原样发送，不解码、不拆取身份、不放宽其他标头规则。原生 put 已开始后的取消或错误保持 publication unknown，不能据取消推断零写入。

Windows owned 材料在同一 OS 后端内使用有界分段，解决单项 UTF-16 的2560字节限制；格式、固定槽清理与完整性核对归[配置 owner](../../packages/agent/src/config/README.md#同-vault-的-owned-oauth-材料)。中断／混合写入仍拒绝读取并保持原未知语义，不形成文件回退、第二套Vault或跨项原子性承诺。

同一个 [Broker](../../packages/agent/src/mcp/credentials.ts) 发放短期 opaque handle；header materialization 再读准确 scope 和原 tokenRevision。清理后重新登录得到新 revision，旧连接不能借用新 Token。删除失败会阻断本 Vault 当前 authority；其他 Vault 可能仍看到实际残留，不宣称跨进程删除成功。秘密不进 Command、Event、SSE、普通结果、JSONC 或 UI。

## 配置与自动资格

用户级自定义 MCP 可保存 `bearerTokenEnv` 和 `headersFromEnv` 的明确变量名；归一化后的私人 auth 为 `environment`，只表示外部变量引用，不查询 Vault、不报告已登录，也不取得 OAuth 自动资格。用户 Source 的原完整摘要／HostMutation 与连接准入通过后，私有 HTTP port 才逐请求读取这些名字并复核 freshness，协议保留头与重复头拒绝；实际值不进配置、SQL、journal、registry或普通结果。敏感 literal 键仍拒绝，缺失值局部失败且零对应 RPC，401不转为浏览器授权。工作区信任不能授予项目条目读取宿主环境；项目中的这些字段明确拒绝，既有 owned OAuth 与手工 Bearer 绑定不变。STDIO 的显式变量传递与最小系统环境归[Service owner](../../apps/service/README.md#自定义-mcp-表单与启动配置)。

受管 Marketplace Registry 支持固定 HTTPS 端点的 Bearer、受支持的 API Key 及有限的多标头凭据组。配对 Desktop 通过私有 Service 端口管理独立的 `mcp.registry` Vault 记录。多项凭据完整保存、轮换和清除，归属绑定完整标头集合及准确端点。授权连接在发送前复核来源、端点和材料版本。401 提示检查已保存凭据。具体范围、验证与平台限制见 [Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)。

受管插件以已核验的安装记录提供当前配置内的默认来源许可。项目配置继承工作区信任。实际连接使用所属工作区的权限，并在解析凭据前核对当前安装、端点和配置。见[安装来源许可的取舍](../../.agents/notes/implemented/architecture/2026-12-03-installed-mcp-source-permission.md)。

本地 Registry 环境变量使用同一命名空间下按安装实例和准确版本内容隔离的凭据组。候选组写入独立槽并完整读回后，当前来源才切换材料版本。旧批准不能用于新的派发。应用环境在来源及连接获准后解析，依赖下载工具使用独立环境。设置读回名称和存在状态。已运行的第三方进程仍须沿所属连接的生命周期停止。[Service 负责文档](../../apps/service/README.md#agent-plugins-受管来源)

HTTP raw auth 接受 none、有限手工 Bearer credential 或 oauth。OAuth 只保存 profile label `credentialRef`、可选 scopes/clientId 和 opaque `clientSecretRef:credential:<uuid>`；拒绝 inline clientSecret。metadata 私人保留，不成为批准、Vault 或浏览器许可。stdio 不接受 auth。

显式 oauth 的 enabled/admitted Source 可经新的普通 Login Action 请求认证。在普通认证 Action 中，省略 auth 的 HTTP 是 auto 候选，只有当前进程、同一 owned 域的实际 401 才允许 Login，并可使用响应中经校验的 resource metadata URL/scopes；资格不持久化。显式 none 或 manual credential 不升级。普通 401 只记录有限 login/reauth required，零 browser、callback、DCR 或原 RPC 重发。

用户设置的其他 HTTP 失败只发布有限错误类别供客户端解释原因，不携 SDK message、远端响应体或响应头；404、403、限流与服务端错误不取得 Login 资格，也不自动打开浏览器、重新认证或重发原 RPC。认证资格继续只取决于上述 policy 和实际401观察。

## 普通认证 Action 与历史

`builtin.mcp.sources` 注册 `mcp.auth.login/refresh/clear/revoke@1`，输入恰 `{serverId,expectedReadSet}`。每次核真实 Command、subject、Store、Session、原 runless Execution、完整 input digest、当前 Source 和 Workspace；普通执行许可与工作区信任分别检查。四动作与后台恢复/刷新共享实际 Service 的 WorkspaceSerialLocks，lease 保持到原 owned 操作结算。

桌面内置账号、用户设置和来源认证共用[授权会话](../../apps/service/src/mcp-oauth-session.ts)。协议步骤和 401 质询解析使用官方 `@modelcontextprotocol/client` v2，凭据格式由 `@modelcontextprotocol/core` v2 校验。只消费 Bearer 质询的元数据和权限范围。传输协商、工具定义和本机凭据记录版本保持不变。

- Login 确认 Vault 可用后，在 127.0.0.1 随机端口监听回调。记录本次发现的 `issuer` 与 `authorization_response_iss_parameter_supported`，拒绝格式错误的声明。已配置的 `clientId` 或同一签发方的已保存注册可以复用。需要注册时使用 SDK 的原生客户端元数据，注册与浏览器申请使用相同权限范围。准备好 PKCE 后才调用系统浏览器。
- [回调](../../apps/service/src/mcp-oauth-session.ts)核对 GET、Host、路径、参数唯一性、当前一次性 `state` 和来源有效性。按 [MCP 授权响应校验](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#authorization-response-validation)与 [RFC 9207 §2.4](https://www.rfc-editor.org/rfc/rfc9207.html#section-2.4)，成功和拒绝授权的回调都须校验 `iss`。声明支持时必须返回，未声明时可以省略。只要返回，就将表单解码后的值与本次记录的签发方逐字比较，保留大小写、端口和尾斜杠差异。若缺少必需的 `iss` 或值不符，已匹配的登录以 `mcp_oauth_issuer_mismatch` 结束，不换码、不保存凭据、不采信远端拒绝原因。无关请求不消耗本次登录。
- TLS保持原URL身份与证书验证；IP literal不发送IP-valued SNI，域名保原SNI。单张公开测试证书只在可信host显式loopback选项下接纳，不进入source配置/环境或系统证书库；该测试网络必须在制品构建前固定并计入摘要。
- 连接时只在凭据临近过期时主动刷新。刷新和撤销先核对已记录的签发方，变更后不发送原有授权材料。显式登录可以在新的签发方重新注册，原有固定客户端配置不能随签发方变化而迁移。未提供授权元数据的旧服务沿用资源声明中的授权服务器地址，无依据的 `iss` 仍会被拒绝。
- 登录或刷新得到有效凭据后才一次写入令牌及其发现信息。服务端拒绝换码或刷新时不清除旧凭据，不重发授权码，也不自动打开浏览器。若内置应用的刷新授权已失效，[账号状态](../../apps/service/src/plugin-accounts.ts)只对当前凭据版本提示重新登录。该状态只在本次服务运行期间有效，不能代替普通来源所需的真实 401。
- Clear 只删除准确本地 owned account。Revoke 仅在明确请求且 AS 有 revocation endpoint 时以 POST body 撤销，再本地清理；不支持时保留 tokens/client information 并报告 not supported。
- timeout/cancel 清当前 verifier、listener、owned network sockets 和 opener helper，不重试。native put/remove、远端 revoke 请求已开始，或 helper/lock/network 清理未确认时保留原 outcome unknown；取消不能反推零效果。

认证完成、连接 ready 和 Tool 权限分别证明。认证不自动 reconnect/discovery，不重放旧 Tool 或 Task；新连接由现有普通 connect/reconnect 入口独立申请。普通 connect 首次失败留下的隔离，仅在原 parent/Job 全身份、真实终态及同一 owned transport 已停止后允许新的普通申请；reconnect 的未知 stop/publication fence 不因此解除。失败建立的原结果保存当次冻结 configDigest，原 Query 仅由闭合父结果及准确新建 Job 的持久停止证明分类 failed，不借当前来源或 live 状态。owned 观察沿原 closed codec 核原 binding，失败 replacement 使用新摘要；观察不可用不代替实际停止。旧失败缺摘要、终态未提交或停止未知保持 unknown，查回不重放原连接或远端效果；实现与验收归 [MCP owner](../../packages/agent/src/mcp/README.md#原连接申请的有限事实)。

`mcp.auth.status@1` 读当前安全 policy、backend status 和 presence，零 OAuth network/browser。`mcp.auth.result@1 {commandId}` 只读原 SQL Command/Execution/Session 与完整最终回执，保原 binding、authStatus、effectAttempted 和有限 reason；零当前 Source、physical Workspace、Vault、transport、Model 或补写。Command applied 单独不足以证明认证成功。原 Login 可在这份原最终结果中携 `ownedLauncher`：closed v1 固定完整 Auth binding、实际 owner／launcher PPID／Darwin birth，以及原 Bun `exited`／signal／reap 和 kernel 状态；覆盖 `oauth-launcher-only`，浏览器本体是 external。只有真实所属 child 的 exit 生成 reap，不把 null／error／listener close 当作退出。无 launcher 的原结果保持旧六字段，严格新字段继续进入完整 finalization digest；公开 Auth Query 九字段 payload 保持，完整 proof 沿原 Execution GET 读取；查询只读历史、不重新观察内核、不执行登录或恢复。URL／state／code／PKCE／token／argv／env 不进入这份有限事实，观察不可用不改变已发生认证效果。实际实现归[Service owner](../../apps/service/README.md)。

## 来源删除与客户端

Remove 对准确 owned 域先检查后端可用性，声明发布后才本地清理。文件发布与删除凭据不是事务：`mcp.source.mutation.result` 的 saved 只证明声明发布，独立 credentialCleanup 区分未尝试、无需清理、completed、failed 和 outcome unknown。清理失败保留已删声明与原证明，不回滚文件、不默认 remote revoke。manual shared Bearer 保留；disable、shadow、手工改配置不删除凭据，已有请求和已解析 header 无法撤回。

全局用户 Remove 沿同一原则清理准确 user owned 域，与真实 Run 共用认证串行锁；原 HostMutation 的 `configuration:published` 与操作 `outcome_unknown` 分别保留文件成功和凭据清理未确认事实。旧 ID 只查询原结果，不重做清理；具体用户选择与合成回归归 [Service owner](../../apps/service/README.md#http-oauth-与原认证结果)。

共享 TUI 的 HTTP Source 详情提供 Authentication；四动作先 Review，再独立 Enter Confirm。只显示安全状态和原 IDs，成功提示另行申请重连。原申请复用 `ui/caller-intents.json`，冷列表和选择零 GET，明确 Check 才查原 Caller 与有限结果；未知先核原申请，不重 POST。关闭、Esc、Ctrl+C 和切 Session 仅结束 Reader，取消业务需准确原 execution.cancel 独立申请。
桌面内置应用的账号授权在当前 Profile 和 Store 内全局生效。已验证安装绑定的内置应用由客户端自动连接，同一 Store 内可跨工作区复用。就绪检查要求当前传输、安装来源和账号凭据仍有效。调用方独立验证工作区来源选择、配置与工具权限，不同工作区不共享审批结果。安装飞书、Linear 或 Notion 或明确选择登录后，[桌面配对服务](../../apps/service/src/plugin-authorization-handler.ts)核对内置身份、安装实例、版本、服务和 HTTPS 端点，调用[系统默认浏览器](../../apps/service/src/mcp-oauth-browser.ts)。账号入口无需工作区、会话、连接 Job 或 401，不能传入地址、调用工具或批准会话请求。授权 URL 不进入 Renderer，打开失败时不回退到内置网页。有效回调只通知客户端已收到授权码。换码和本机凭据写入成功后，[结果页](../../apps/service/src/plugin-authorization-page.ts)才确认保存。页面禁止缓存、外部资源和来源转发，只显示固定文案，并在原页面移除地址栏的回调参数。换码失败、凭据格式无效及保存结果未知分别处理，原始响应和凭据不进入回执。GitHub 使用同一安装的 Registry Bearer，只有保存动作接收令牌，读取不回显。

[配对 Service](../../apps/service/src/profile-app-connections.ts)独立持有内置应用的账户传输。服务启动、授权完成及保存令牌后按 Store、安装实例与服务标识合并建连。令牌应用首次连接由桌面生成单次请求标识，保存和取消均绑定当前 Store、插件、服务及安装实例。超时或返回时只中止该标识对应的未完成建连，不清除已保存凭据，不中断已就绪或其他请求建立的连接。该传输仅使用经核实的内置 HTTPS 端点，不持有任何工作区或会话上下文。插件列表仅读取本机账号摘要，不消耗登录、清除和撤销操作的回执。未授权的内置应用详情直接使用按版本随附的本地目录，不请求匿名接口。独立的 `publicTools` 接口只接收 Store 和内置条目 ID，由 Service 从内置目录解析固定 HTTPS 地址，匿名握手并读取工具清单。此操作无需安装，不读取凭据、不调用工具，也不改变连接状态。服务返回 401 或 403 时标记需要授权。[桌面详情](../../apps/desktop/src/native-plugin-mcp-settings.tsx)只观察后台连接状态，不提交会话连接申请。账号回执不能替代会话准入、来源确认或审批。已有待处理或结果未知的申请时不重复提交。已授权的内置应用在详情中优先展示当前工作区可复用的活动工具目录。没有活动目录时，[账号工具预览](../../apps/service/src/plugin-account-tools.ts)仅用已保存的账号访问该安装固定的 HTTPS 端点。凭据仅供这次读取，允许按原规则刷新。预览不发起交互登录，不读取技能或资源，不授予工作区或会话权限。读取工具时自动续期成功或服务拒绝 OAuth 凭据后，详情重新核对授权状态。后续清除或撤销使用新读取的一次性回执。账号变更中止旧读取，过期结果不得交给新安装或新凭据使用。

[内置账号凭据](../../apps/service/src/plugin-accounts.ts)跨工作区使用同一串行锁和凭据所有者。工作区旧 OAuth 记录不自动共享。兼容版本保留安装实例，停用、版本变化和重装会使在途回调失效。重装不能读取上次安装的凭据。取消绑定原安装和操作标识。服务关闭时停止等待。「解除授权」针对全部项目共用的账号。内置应用在同一账号锁内先请求撤销，只有明确不支持远程撤销时才改用本机清除。失败和结果未知不按不支持处理。普通 MCP 认证 Action 仍按原资格和审批执行。

打开插件详情时可只读核对已保存的原操作。仅对确认在途的操作继续查询，不重发连接、登录、清除或撤销请求。结果未知保留原操作和手动核对入口。内置应用只有在原安装、操作和凭据代次仍匹配，且后端确认本次授权写入或本机删除时，才可据此完成原凭据操作。远端撤销和资源清理结果未知时，不能由本机凭据状态推断成功。取消须绑定同一已知操作。桌面自定义插件的远程 MCP 登录弹框仅可取消当前会话中该服务可取消的原登录命令；取消与完成竞争时核对原命令，不继续连接或自动撤销已有授权。确认解除前说明本机清除范围，远端不支持时提示用户到服务商处取消访问。只有当前会话就绪检查通过才可引用。见[桌面连接](../../apps/desktop/docs/preview-and-plugins.md#native-插件设置)。

Native MCP 设置通过有限 Main manager封存完整非秘密原申请；四Auth先Review/Confirm再走独立普通Job Ask，原结果沿正式Query核C/E/binding，连接另行申请。冷列表零GET/POST、明确Check只查原ID；未知在当前Store阻止另一次写入。Native来源发表已确认但cleanup失败/未知时保原声明证据和总体unknown。[Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-mcp-完整设置)负责实际窗口资格，DB7/manifest15原字节备份恢复由独立maintenance codec验证。

现有 Caller 资产实际含 Auth 请求时选择 closed backup v13，没有新增认证 journal。旧 v2–v12 请求语法和物理白名单保持；恢复保原字节、Store/subject/Session/phase，不能授予新 POST、审批或 Vault 权限。[维护 owner](../../packages/agent/src/maintenance/README.md)负责准确格式。

## 资格范围

本机[源码外 Auth PTY](../../apps/cli/test/isolated/tui-mcp-auth-pty.test.ts)已核真实键盘五次 Review/Confirm、受控 AS 的实际 OAuth wire，以及移除 Source/physical Workspace 后的冷原结果读取；普通 Ask 由 observer SDK 回答。完整范围归[CLI owner](../../apps/cli/README.md#tui-mcp-http-认证与原申请)。受控 AS、fetch callback opener、临时 Vault 与 Ink/Host 不建立真实外部 AS、系统浏览器、原生 OAuth Vault 组合、异常 PTY 清理或三平台资格。实际 macOS synthetic native owned CRUD 与 fresh-Vault 删除确认有独立进度证据；Windows/Linux owned 路径仍需实际验证。

现行 [workflow](../../.github/workflows/mcp-native-keyring-smoke.yml)以 CI-only [native credential test](../../tests/isolated/unified-agent/native-credential-platform.test.ts)检查新正式候选的普通凭据，不能从其存在推导本轮 OAuth 资格。旧 Phase 3 的[历史证据](https://github.com/ferqx/kite-code/blob/8aa02d4ca07350f37d3805c17ac9f10bf828e6a9/docs/space/execution/completed/2026-07-16-mcp-auth-phase3.md)只属旧 Manager/Store/TUI，不承接为当前实现证明。


[Native人工系统浏览器入口](../../apps/desktop/scripts/qualify-native-mcp-browser.ts)已取得本机macOS默认Chrome与默认OS vault组合资格：四项Auth、准确原Login取消、真实document导航/PKCE、fresh Service复用、冷原GET零POST和清理后fresh absence全部通过最终passed及原wire/report。自有HTTPS准备页到达后才启动原Login的默认opener与120秒callback；若出现浏览器证书提示仍由用户处理，没有fetch callback替代或系统信任修改。本机固定loopback/测试证书不代表生产默认网络、外部AS/账号或其他平台；完整边界归[Desktop owner](../../apps/desktop/docs/planning-and-settings.md#native-mcp-完整设置)，准确运行证据归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07native-mcp-chrome-与默认-vault-验收)。

目录自动观察通过严格可选 onlyLoginEligible=true 消费既有目标登录资格；不具资格的未 challenge auto HTTP 返回有限 eligible:false，而不是凭据缺失或失败结论，保持零 Vault 读取。显式安全状态、Remove 清理和原 ID 结果查询保原输入及行为。CLI 完整 envelope 与 Source／目标 Scope 校验继续有效；过滤只归 Service 接口装配，不产生 Agent 权限策略。
