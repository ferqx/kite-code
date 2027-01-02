# MCP 传输、调用与结果

状态：active

读取时机：调整 MCP 传输、工具调用、凭据、取消与结果核验时。

验证：[HTTP 传输](../../apps/service/test/isolated/mcp-http-port.test.ts) · [工具权限](../../apps/service/test/isolated/mcp-tool-permissions.test.ts) · [资源与提示](../../apps/service/test/isolated/mcp-resources-prompts.test.ts)

Agent 和 Service 共用官方 MCP TypeScript SDK v2 的客户端、传输接口和协议校验。[连接适配器](../../packages/agent/src/mcp/README.md)统一使用 `server/discover`，只允许 `2026-07-28`。[HTTP 端口](../../apps/service/src/mcp-http-port.ts)仍逐次核对目标和凭据，STDIO 仍由原宿主监督进程。[内置账号工具预览](mcp-authentication.md)使用单独的短时 HTTP 传输，只允许服务发现、取消通知和工具列表读取，不登记活动连接或工具执行。工具派发、取消和未知结果继续按原执行记录判定。

目录、连接与配置分别见[连接查询](mcp-control-plane.md)、[来源和发布](mcp-config-management.md)。实际派发前重核服务身份、工具定义与版本、有效目录代次、参数、工作区信任和当前授权。远端声明、工具名称和历史描述均不授予权限。

## HTTP 与凭据

远程 MCP HTTP 和 OAuth 仅在域名的 1 至 64 个系统 DNS 候选全部属于 `198.18.0.0/15` 或 `2001:2::/48` 且地址族匹配时，使用 [共享解析逻辑](../../apps/service/src/mcp-dns.ts)向固定的 Cloudflare HTTPS 解析服务查询 A 和 AAAA。仅发送域名，沿用操作的网络策略，独立验证解析服务证书。字面 IP 和混合结果不触发复核。复核后仍须通过全部候选检查，失败或取消不得使用原虚拟地址连接。

Remote HTTP connect、discovery、resource、Tool 与 OAuth operation 使用逐 operation admission，绑定 canonical Workspace、execution/network boundary、canonical endpoint/revision 与 invocation/tool-call identity。Custom fetch 每个 redirect hop 都重验 DNS、private destination、exact host allowlist 与 pinned address，不继承 ambient proxy credential。

HTTP Tool dispatch 对最终 arguments 只执行一次深冻结 JSON-safe bounded snapshot。schema validation、secret inspection、argument digest 与 SDK wire 都消费同一 snapshot；accessor、custom `toJSON`、symbol、sparse/extended array、cycle、unsupported prototype、超 depth/node/character 或 credential-shaped content 在 transport 前拒绝。此检查用于阻止 secret 泄漏和 TOCTOU，不签发 DataOrigin、EgressAuthority、permit、receipt 或 nonce ledger。

空或非空合法参数都不需要第二套 content-egress authority。Tool effects approval、execution boundary、HTTP endpoint/TLS 与 credential broker 已分别覆盖真实边界；不得恢复 `RemoteMcpEgressPermit`、`mcp.egress_decided` 或相关 feature flag。

凭据只按授权的用途和目标交给对应传输。禁止把原始秘密写入客户端状态、事件、回执或日志。认证和撤销语义见[认证契约](mcp-authentication.md)。

## 本地进程与清理

Windows stdio 源码沿同一 Source／SQL connection Job／最终 wire 准入，独立 guardian 使用创建前归属的原 Job 和 process HANDLE。closed v3 只描述原 Job 成员、FILETIME、root wait、空树、guardian 实际 reap 与原观察 HANDLE 关闭；旧 Darwin v1／v2 严格合同保持，冷读取不创建 HANDLE。它不借用旧 Host／Rust carrier，不授 Shell filesystem／network ceiling，不证明外部 broker 工作或远端 Tool 停止。当前实现与验收范围归[MCP owner](../../packages/agent/src/mcp/README.md#windows-stdio-所属-job)，实际 Windows 资格仍待验证。

历史 Linux stdio 进程记录保留严格解码，当前只在 Windows 与 macOS 启动本地 stdio。

macOS 正式 stdio 的启动准备现沿[共享 platform owner](../../packages/agent/src/platform/README.md#shell-guardian-与-macos-confinement)核原控制关闭、bootstrap attempt 与准确标签撤销，保原首次错误；未知清理不成为 ended，RPC取消仍只取消原请求，准确 owned stop 才结束连接。原完整连接／Tool／取消／正常退出和维护后 cold 原结果的本机证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-11macos-mcp-stdio-完整连接与正常退出)，不扩 Windows／Linux 或整体阶段资格。

启动参数、工作目录、环境和通信边界由可信宿主核实，禁止直接继承全部环境或在调用失败后切换到另一启动路径。保留消息上限、原进程归属和终态证明。取消请求不代表远端已停止；结果无法确认时保留未知，禁止重复派发。真实平台与持续运行资格见[验证边界](runtime-resilience-qualification.md)。
