# 系统组成与运行拓扑

当前正式源码只有根 manifest 中的十个 workspace：Trajectory、Trace SDK、AI、Agent、Client、UI、Service、CLI、Desktop、Web。`apps/kite-cli` 仅保留旧源码，运行依赖已删除，不属于可运行产品。模块职责见[依赖边界](dependencies.md)。

```mermaid
flowchart TD
  T[CLI / TUI] --> C[公开 Client HTTP / SSE]
  W[只读 Web] --> G[只读 Gateway]
  G --> C
  R[Desktop renderer] --> M[Electron main / 具名 IPC]
  M --> C
  C --> S[Service / paired 或显式 daemon]
  S --> A[唯一 Agent Runtime / Loop]
  A --> DB[(当前 Profile / Store)]
  A --> IO[受控 Model / Tool / Job]
  A --> F[原事务 Trajectory facts / typed Reader]
  S --> H[TraceHost / 独立 consumer DB]
  H --> F
  H --> Q[独立 QuickJS / 有限 broker]
  H --> O[独立 OTel / 私有 state 与 spool]
  M --> B[本地轨迹文件 / 独立离线窗口]
```

图中箭头表示业务请求与数据访问，静态 import 方向另见 manifest。CLI/TUI 与 Desktop 的宿主分别拥有其配套 Service 的进程生命周期；私有 bootstrap/发现用于准入，不提供第二条业务通道。显式 daemon 与 Web 的组合由 [Service daemon](../../../apps/service/src/daemon/README.md)负责。

Desktop Main 用同一份 Electron 的 Node 模式启动独立的配套 Service，开发时也沿用实际启动窗口的 Electron。Native 候选的权限辅助进程复用该运行时，Service 内的 Core SQLite 由独立 Worker 持有。Bun 负责源码依赖、构建和测试。运行时选择及安装边界见[桌面发行](../../../apps/desktop/docs/native-release.md)和[本地开发](../local-development.md)。

Service 通过[可信装配](../../../apps/service/src/assembly.ts)和[配置](../../../apps/service/src/configuration.ts)注入模型、权限、工具与平台资源。Agent 的 [Runtime](../../../packages/agent/src/runtime.ts)、[Loop](../../../packages/agent/src/loop.ts)及[Store](../../../packages/agent/src/storage/README.md)共同保持原 Command、Run、Execution 与持久事实；客户端与连接不拥有执行权。

TraceHost只读原事实并管理独立授权、扫描／ACK和队列；第三方guest与可信OTel适配器分别拥有进程，均不取得Runtime mutation或跨库生命周期lease。OTel持久接受和远端结果分开；原Store清理不自动撤回已复制安全副本。离线窗口只读固定本地包，没有Service／Runtime构造入口。接口和资源关闭归 [Trace owner](../../../apps/service/src/trace-extensions/README.md)与[Desktop](../../../apps/desktop/README.md)。

当前 Profile 的数据根、development 与正式候选的选择见[本地开发](../local-development.md)。相同 Profile/Store 也不允许另一进程凭连接成功重放未知请求，写入身份、owner 锁和恢复结算仍由 Store 裁决。

窗口关闭、客户端观察停止、Service drain 和工具进程实际退出是不同事实。正常关闭须等待所属资源收尾；未知结果不能根据 UI 消失或 PID 缺失推定成功。准确边界与资格见[当前契约](../../active/unified-agent-boundary.md)、[Service](../../../apps/service/README.md)和[Desktop](../../../apps/desktop/README.md)。

旧 Host/Kernel/SPI 实现的[历史说明](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/docs/development/architecture/topology.md)只供删除前设计与证据追溯，不能恢复为当前 owner 或运行入口。
