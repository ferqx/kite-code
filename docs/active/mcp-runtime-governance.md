# MCP Runtime Governance

状态：active

读取时机：修改当前MCP目录、动态Tool/Task最终wire、transport、credential或未知结果边界时；旧provider治理合同仅作历史核对。

验证：`bun run typecheck`、`bun run check:core-boundary`、`bun run check:runtime-packages`、`bun run check:unified-api`与当前根默认测试；具体MCP/Service/Caller实际断言和平台范围沿对应owner及[当前进度](../plans/unified-agent-refactor-v1-progress.md)核对。

相关：[Agent Note 0127](../../.agents/notes/implemented/simplification/2026-08-23-remove-rav1-speculative-authority.md)、[Agent Note 0131](../../.agents/notes/implemented/simplification/2026-08-24-whole-workspace-sandbox-admission.md)、`mcp-control-plane.md`、`mcp-authentication.md`、`mcp-project-approval.md`。

委派调用分别核验父子 Run 的原目录和权限。异步任务按原会话、绑定及参数值一次性派发。根会话存在未知效果时，等待受阻且尚未启动的扩展命令会返回 `recovery_required`，原命令与未知结果均保留。见[任务票据](../../packages/agent/src/mcp/tasks.ts)、[重连故障注入](../../packages/agent/test/isolated/mcp/reconnection.test.ts)和[凭据隔离](../../apps/service/test/isolated/mcp-credentials.test.ts)。

2026-12-14 在 macOS arm64、Bun 1.4.4 上分组验证，Agent 219 项、Service 288 项、桌面与客户端 284 项、存储和输出收集 50 项、CLI 48 项通过。Linux 和 Windows 原生用例共跳过 4 项。Agent 串行复验，CLI 中依赖独立 SQLite 初始化的文件分进程执行。回环协议使用固定模型，未验证第三方线上账号或完整发布制品。

[MCP 协议与认证作业](../../.github/workflows/mcp-conformance.yml)沿用 Bun `1.4.4`。运行 `bun run test:mcp:conformance` 时，本机两个 Streamable HTTP 端点、固定模型和隔离 Store 产生可检查的目录、工具结果、错误及重连证据。作业另运行 stdio／HTTP、资源／提示、Bearer 与 OAuth 测试，使用原生 keyring 的验证仍由独立系统作业负责。详见[验证矩阵](../../tests/agent-ci-coverage.md)。

2026-10-26 已按用户要求删除除 `apps/kite-cli` 外的旧架构模块。当前实现由[现行 workspace 边界](unified-agent-boundary.md)及各现行 owner 定义；本文指向删除前固定 revision 的源码、旧模块机制和旧测试仅供历史追溯，不再是可运行入口。仍适用的授权、未知结果、恢复、数据保护与发布资格约束继续生效，删除源码不表示这些门禁已经通过。

## 当前通用 Agent 边界

Agent 和 Service 共用官方 MCP TypeScript SDK v2 的客户端、传输接口和协议校验。协议协商由[连接适配器](../../packages/agent/src/mcp/README.md)根据来源身份选择。用户设置和普通来源直接初始化，只有受管插件可以主动探测新协议。SDK 的协议兼容不扩大来源权限。[HTTP 端口](../../apps/service/src/mcp-http-port.ts)仍逐次核对目标和凭据，STDIO 仍由原宿主监督进程。[内置账号工具预览](mcp-authentication.md)使用单独的短时 HTTP 传输，只允许协议协商、初始化及取消通知和工具列表读取，不登记活动连接或工具执行。工具派发、远端 Task 取消和未知结果继续按原执行记录判定。

正式/default/CI已使用八workspace通用Agent与Service。当前MCP生命周期、原catalogue、Source、强制重连与最终wire准入由[Agent MCP owner](../../packages/agent/src/mcp/README.md)承担，可信来源/transport装配归[Service](../../apps/service/README.md)，共享TUI与薄Caller分别归[UI](../../packages/ui/src/tui/README.md)和[CLI](../../apps/cli/README.md)。原Query不恢复transport或许可，独立Action/Job沿同一Execution；恢复与发布不变量见[当前跨包合同](mcp-config-management.md#强制重连的来源发布与恢复边界)。

Windows stdio 源码沿同一 Source／SQL connection Job／最终 wire 准入，独立 guardian 使用创建前归属的原 Job 和 process HANDLE。closed v3 只描述原 Job 成员、FILETIME、root wait、空树、guardian 实际 reap 与原观察 HANDLE 关闭；旧 Darwin v1／v2 严格合同保持，冷读取不创建 HANDLE。它不借用旧 Host／Rust carrier，不授 Shell filesystem／network ceiling，不证明外部 broker 工作或远端 Tool 停止。当前实现与验收范围归[MCP owner](../../packages/agent/src/mcp/README.md#windows-stdio-所属-job)，实际 Windows 资格仍待验证。

Linux stdio 同一 caller 已接原 PID namespace／direct-exec 源码，MCP 保原 command／args／cwd／env、文件／设备与网络；独立 fd3 控制及 fd4 有界配置不进入业务 argv。实际 stdin 入队前在 ready await 后同步复核原来源和 signal；取消控制不排在业务写后，写失败仍失败，停止由原 wait／ECHILD／pidfd死亡／wrapper exit-close／EOF／全部 FD 关闭合取裁决。closed v4 纯读原六身份和 namespace receipt，保旧版本严格分支；Linux 资产关闭 unknown 阻正常 Profile／Store／candidate 释放。完整合同与本机／待验范围归[MCP owner](../../packages/agent/src/mcp/README.md#linux-stdio-所属-namespace)，不能由源码或 macOS 邻接宣布 Linux 原生、资源或阶段资格。

下列Manager/Supervisor/provider/control snapshot名称与旧workspace路径记录历史装配和仍需核对的理由，不能作为当前owner、正式运行或测试调度入口。认证、旧policy替代、远端取消、持续Soak与三平台尚有未闭合范围，按[总体进度](../plans/unified-agent-refactor-v1-progress.md)核对，不从旧Note implemented状态推定新功能已交付。

macOS 正式 stdio 的启动准备现沿[共享 platform owner](../../packages/agent/src/platform/README.md#shell-guardian-与-macos-confinement)核原控制关闭、bootstrap attempt 与准确标签撤销，保原首次错误；未知清理不成为 ended，RPC取消仍只取消原请求，准确 owned stop 才结束连接。原完整连接／Tool／取消／正常退出和维护后 cold 原结果的本机证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-stdio-完整连接与正常退出)，不扩 Windows／Linux 或整体阶段资格。

## 唯一 owner 与 binding

MCP 的 connect/discovery/read、Manager/Supervisor、auth/credential、transport、write governance 与结果归一化都由 `packages/builtin-runtime/src/mcp/` 拥有。App 只组合配置、execution/network boundary、共享 CredentialBroker 和 neutral Host process port；Host 只拥有 generic process/network mechanism。不存在 Core/SDK direct caller、第二 Manager 或 App-side Tool decision。

动态能力只有在 `capabilityCatalog` 与 `mcpRuntimeBinding` 都开启时才可执行。Model-visible name 必须匹配当前 capability binding、turn、descriptor revision 与 input schema；Runtime 调用 `McpRuntimeProvider.callCapability()`，Supervisor/Manager 在 transport 前再次核对 current generation、availability、revision 和 schema。展示名永远不被解析为执行身份。

Catalog snapshot 是不可变、版本化的。`list_changed`、disable/remove、config/approval drift 或成功 rediscovery 会替换 snapshot；旧 binding 不原地更新并 fail closed。Tool Search/inventory/resource discovery 只读 snapshot，不触发 readiness 或 transport。

## HTTP transport

远程 MCP HTTP 和 OAuth 仅在域名的 1 至 64 个系统 DNS 候选全部属于 `198.18.0.0/15` 或 `2001:2::/48` 且地址族匹配时，使用 [共享解析逻辑](../../apps/service/src/mcp-dns.ts)向固定的 Cloudflare HTTPS 解析服务查询 A 和 AAAA。仅发送域名，沿用操作的网络策略，独立验证解析服务证书。字面 IP 和混合结果不触发复核。复核后仍须通过全部候选检查，失败或取消不得使用原虚拟地址连接。

Remote HTTP connect、discovery、resource、Tool 与 OAuth operation 使用逐 operation admission，绑定 canonical Workspace、execution/network boundary、canonical endpoint/revision 与 invocation/tool-call identity。Custom fetch 每个 redirect hop 都重验 DNS、private destination、exact host allowlist 与 pinned address，不继承 ambient proxy credential。

HTTP Tool dispatch 对最终 arguments 只执行一次深冻结 JSON-safe bounded snapshot。schema validation、secret inspection、argument digest 与 SDK wire 都消费同一 snapshot；accessor、custom `toJSON`、symbol、sparse/extended array、cycle、unsupported prototype、超 depth/node/character 或 credential-shaped content 在 transport 前拒绝。此检查用于阻止 secret 泄漏和 TOCTOU，不签发 DataOrigin、EgressAuthority、permit、receipt 或 nonce ledger。

空或非空合法参数都不需要第二套 content-egress authority。Tool effects approval、execution boundary、HTTP endpoint/TLS 与 credential broker 已分别覆盖真实边界；不得恢复 `RemoteMcpEgressPermit`、`mcp.egress_decided` 或相关 feature flag。

## stdio transport

Builtin Manager 不导入 `StdioClientTransport`、`cross-spawn`，也不展开 `process.env`。它只把 exact server/revision/command/args/cwd 与显式 safe env 交给 `McpStdioProcessPort`；Host-owned wrapper 是唯一 spawn owner。Production composition 未提供合格 process port 时 local stdio fail closed，spawn=0。

Host wrapper 先验证 strict `RuntimeControlFrame`，再启动 exact MCP child；ready/terminal control frame 绑定 domain、peer、invocation 与 monotonic sequence。control channel 不包含 secret/HMAC/bootstrap key，也不传给实际 child。公开 JSON-RPC 数据不设固定单行或累计字节额度，分段解析先拆帧再处理，连续传输通过 consumer／stdin 背压等待。私有 control frame 仍有单帧格式／解析边界；wrong peer/invocation、replay、unknown/truncated/oversized control frame、child pre-ready exit 或 cleanup unknown 都 fail closed。背压不删除或裁短已接受的 MCP 内容。

command、path-like argv 与 cwd 在 Host port 前经过 protected-path/effective Workspace 检查。canonical Workspace
member 无论名称是否为 `.git`、`.env` 或 Agent/MCP 配置都允许进入后续 process/surface gate；Workspace 外
未批准路径、Workspace drift 或 config revision drift 必须保持 Host spawn 为 0。HTTP 不套用 stdio control frame；其真实性来自真实 TLS/OAuth/network boundary。

## Credential

TUI/App composition 只构造一个共享 Builtin CredentialBroker，并注入 Supervisor、Manager、AuthCoordinator 与 OAuth provider。OS keyring/Native store 只是 broker 的私有机制；production consumer 不自行 `new NativeMcpCredentialStore`，不读取 `process.env` secret，不传 raw `material.secret`。

跨 operation 只传 project/provider/profile/purpose/expiry/revocation 的 opaque handle。Broker 仅在构造 HTTP auth header 或 OAuth request 的使用点短暂物化 secret；Event、Snapshot、CapabilityResult、Notification、diagnostic 和日志不得包含 secret。Memory store 只供显式测试。

## Policy 与 result

Execution capability surface 在 disclosure 和 dispatch 前应用 filesystem/network/external-state ceiling；approval 不能扩大该 ceiling。Visibility 顺序为 `enabledTools` allowlist → `disabledTools` denylist → exact per-tool override。Remote annotation 默认不可信；只有显式 trusted source 的 `readOnlyHint` 可把 effective effect 收紧到 read-only，不能降低 local minimum approval。

Project MCP declaration 在 transport construction 前通过 Workspace/source/name/raw-config digest approval。pending/rejected/changed/invalid 项不进入 Manager。Execution approval、annotation trust 和 Tool approval 是三个独立事实。

MCP protocol result 被归一化为 `@kite-ai/runtime-contract` 的唯一 JSON-safe `CapabilityResult`。每个真实 Tool attempt 在协议请求前 durable ack；已知 terminal 写入 private Capability Artifact，并与 Tool terminal 原子提交。write/unknown effect 在 dispatch 后缺可信 terminal 时保持 `execution_unknown`，不因 SDK/provider error 自动重放。Safe-read retry 仍要求新的 Runtime attempt acknowledgement。

`McpSupervisor` 是唯一 App-facing control plane；Runtime 只依赖 `McpRuntimeProvider`，TUI 只依赖 App controller 和 immutable control snapshot。Generation token 阻止 late connect/discovery/list-changed 恢复旧能力。实际 Provider action 使用持久 Runtime interaction；模型前不再产生 required-provider 全局准入。历史 admission 记录只在已授权的继续入口按来源与执行证据处理，不能写用户 waiver 或创造 descriptor、binding、availability。

## 禁止事项

- production direct SDK stdio spawn、ambient env spread、raw credential config；
- App/Controller 的第二次 MCP Tool decision；
- DataOrigin/EgressAuthority、Remote MCP permit/receipt、egress nonce table；
- 把 MCP initialize、remote annotation、Tool approval 或 HTTP status 当成 transport authenticity；
- transport/Artifact/persistence failure后的自动 fallback、双写或第二 owner。
> 路径同步：live/runtime 验证引用当前无版本命名的 state/store 实现路径。
> Architecture gate: `bun run check:pre-release-architecture` validates production naming and the single App composition root before release-stage changes.
