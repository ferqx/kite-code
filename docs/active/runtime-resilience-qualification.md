# Runtime 韧性与 bounded soak 资格门禁

状态：active

读取时机：修改执行恢复、取消收尾、配套服务生命周期、持续负载或发布中的韧性验证时。

验证：按影响运行 `bun run test:runtime:fault`、`bun run test:runtime:soak`、`bun run test:runtime:transport` 或 `bun run test:tui:system`。正式持续负载与平台资格见下文。

## 持久化恢复与收尾

执行恢复以原 Store 的命令、执行、结果和执行权为依据。只读历史与订阅重连不会接管执行。派发前须持久确认原尝试和执行权。进程强杀或响应丢失后，按原请求身份查回，核对已经确认的结果和原执行是否仍可接续。已经派发而效果无法核实的工作保留未知，禁止重放。回归应覆盖原标识、已提交历史、接管前后的变化和零重复效果。[持久化与恢复](../development/agent/recovery.md) · [取消与接续契约](cancel-resume-cleanup.md)

配套 Service 的启动帧及父进程生命周期与业务传输分别验证。CLI／TUI 从同一候选启动服务，通过启动帧取得 HTTP 和事件端点。正常退出与中断应分别核对实际进程、输出收尾、原租约和离线维护交接。请求停止或收到应用级回执后，仍须核实原进程或 Worker 的终态。清理未知时保留原锁与原错误。[配套服务实现](../../apps/service/src/paired.ts) · [Store 关闭契约](../../packages/agent/src/storage/README.md#store-关闭未确认时的锁归属) · [生命周期回归](../../apps/service/test/isolated/paired-shutdown.test.ts)

模型传输夹具核对 429／503、流式片段和中止的单次实际尝试。SQLite 的 `SQLITE_FULL` 由独立 pager 的实际页数限制造成，公共 Store 的日志故障由写入 trigger 验证事务回滚及恢复，分别保留证据。SQLite 写锁在原写入内有界等待，持续持锁仍报告 `SQLITE_BUSY`，不重发业务请求。[故障断言](../../scripts/runtime/unified-soak-cases.ts) · [Store 写锁](../../packages/agent/src/storage/README.md#写锁竞争的正常等待)

## 诊断与正式资格

| 范围 | 当前入口与证明 |
| --- | --- |
| 故障回归 | `bun run test:runtime:fault`。覆盖原派发与恢复、进程交接及清理失败。 |
| 本机持续负载诊断 | `bun run test:runtime:soak` 使用 `ci` profile，跑一个外层轮次。v2 固定覆盖长历史与显式调度、子任务取消、模型传输、MCP、Runtime 强杀、SQLite／日志故障及真实 TUI 生命周期。 |
| Required CI | `runtime-fault-soak` 运行故障测试并另外收集 `desktop-ci` 的六类有界诊断。适用客户端与 CI 范围见[验证入口](../../tests/agent-ci-coverage.md)。 |
| 正式持续负载 | [手动工作流](../../.github/workflows/runtime-resilience-qualification.yml)使用 macos-15，运行 `unified-soak.ts --profile=qualification`，归档实际报告并由 `unified-soak-verify.ts` 独立判定。 |

正式资格固定 seed 1729、八轮外层运行，每轮各场景保留一个预热点和八个测量点。每轮持续工作至少 450 秒，完整范围为 60 至 168 分钟，单次操作维持 180 秒上限。持续负载使用同一冻结候选的默认服务，按实际工作区间的并集累计，构建、固定等待和并行重复计时不计入。显式并发、等待、取消释放、完整输出、重连与冷读各核真实结果。旧隐式累计预算和固定工具步数不进入当前矩阵。[运行器](../../scripts/runtime/unified-soak.ts) · [持续负载验证](../../scripts/runtime/unified-soak-continuous.ts)

正式报告绑定实际工作流、运行次数、候选和干净 checkout 的同一提交，以及 probe／sampler 摘要。验证器核对闭合 v2 报告、每个场景的实际断言和原清理证据。单次诊断、旧 v1 报告、局部功能通过或构建通过都不能转授正式资格。报告仅收集验证用元数据，按私有路径和权限写入，不收录提示词、凭据或工具正文。[报告与判定](../../scripts/runtime/unified-soak-report.ts) · [隐私边界](observability-privacy-operations.md)

## 原生观测与未取得的资格

同一进程的测量序列须绑定原生出生身份。原 Job／probe 的退出、实际 reap、输出 EOF 和内核中原身份已消失或确已更换，按各自收据核验。相同数字 PID、缺少采样、终止请求发出或单次退出码均不能独立证明清理。Shell、MCP stdio 和两个配套 Service 的独立收据，只覆盖各自原 Job 或宿主。采样涉及的 FD、listener、RSS 与未观测到的活跃资源分别记录。[原生观测](../../scripts/runtime/unified-soak-native.ts) · [MCP 原 Job 证据](../../scripts/runtime/unified-soak-mcp-handoff.ts) · [Service 资源证据](../../scripts/runtime/unified-soak-service-resources.ts)

资源增长门槛保留 RSS 32 MiB，以及活跃资源、FD、listener 和句柄各 2。跳过预热后，以首个测量点为基准，连续三点超限，或至少六次增长且末点超限，均为实际失败。完整采集各已完成阶段与最终报告使用同一增长判定。真实失败、清理未知或必需指标缺项不能记为通过。[增长判定与回归](../../scripts/runtime/unified-soak-report.ts) · [报告回归](../../tests/isolated/unified-agent/unified-soak.test.ts)

- **完整正式资格仍阻断。** Bun 的完整活跃资源、句柄与整个 Runtime 所属后代的出生身份证据仍缺失。macOS 默认 Shell 和持续负载已有独立证据，其他平台仍需对应资格。当前 formal verifier 要求匹配的 macOS arm64／Bun 1.4.4 工作流证据，并仍拒绝缺项。Windows／Linux 的执行、安装和 transport 证据按其原平台与候选分别核对。[发布资格](release-control.md#平台与完成约束) · [正式验证器](../../scripts/runtime/unified-soak-verify.ts)
- **既有 macOS RSS 失败保留。** 原同进程生命周期负载报告 `+115.203125 MiB`，原始临时目录已缺失。移除 SQL 语句额外缓存后，另一次 450 秒单轮负载报告 `+166.609375 MiB`，两次均超过 32 MiB。两次输入及负载不可作为直接因果对照。另有源码外默认 Shell 持续负载组件实际取得 482073 毫秒工作区间并集及冷读零重放，只覆盖该组件。[原 macOS 记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12原生命周期的-vm-调用观察与严格读取) · [后续单轮记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-13actions-恢复接线与-sql-语句缓存-owner-收尾) · [默认 Shell 组件记录](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07macos-默认宿主-shell-与持续负载)
- **开发交付与完整资格按各自范围判定。** 已确认的实施交付覆盖业务与清理。完整资源和发布证据缺项、既有失败及原 V1.3 §35 退出条件继续保留。具体复现和待验证项归当前进度和原责任文档。[开发交付与验证边界](../plans/unified-agent-refactor-v1-progress.md#执行目标与阶段边界)

资格预检发现缺项时，默认只进行单轮诊断。仅在需要采集完整工作负载时，macOS 可使用 `bun run scripts/runtime/unified-soak.ts --profile=qualification --collect-blocked --output="${TMPDIR%/}/kite-full-soak/report.json"`。报告目录由当前用户独占写入，禁止直接使用共享目录。完整采集仍执行原场景、计时、身份、清理及已支持的数值增长检查。诊断或采集检查均通过时，报告仍保留资格缺项并为 `inconclusive`。负载实际失败时，报告为 `failed`。两者均退出 1。

## 历史证据

退役 Runtime 的实现、KASD 阶段记录及历史平台矩阵由原提交保存。旧报告结构与验证器仍供相应 retained evidence 和隔离测试读取，当前工作流使用上面的 v2 入口。[原资格文档](https://github.com/ferqx/kite-code/blob/c79ada12a09c5b0d55937081ea10efa37ec6e8d6/docs/active/runtime-resilience-qualification.md) · [历史报告模型](../../scripts/runtime/fault-soak-report.ts) · [历史验证器](../../scripts/runtime/verify-fault-soak-qualification.ts)
