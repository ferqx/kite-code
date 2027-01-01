# 启动与准入

客户端先固定明确 Profile、Workspace、候选与所需资产，再启动或连接对应 Service。正式入口由根 `agent/tui/desktop/server` 选择新 Terminal/Native；开发入口显式选择独立 development profile。

实现与局部验证：[启动与资产](../local-development.md)、[Service bootstrap](../../../apps/service/src/bootstrap.ts)、[配套进程](../../../apps/service/src/paired.ts)、[CLI 宿主](../../../apps/cli/README.md)。

私有启动握手只证明所选子进程和资产准入；Client 的 Service 身份、公开能力及 Store 仍需核实。help/严格参数拒绝先于 Profile 与 Provider I/O。缺资产不回退旧路径，连接成功不授权工具。
