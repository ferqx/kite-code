# 开始使用 TUI

当前根正式入口已使用通用 Agent V1.3 候选，旧参数、State/stdio 拓扑及旧桌面截图只作历史参考；新入口的实际参数与行为以本页“通用”段落和[当前进度](../../../plans/unified-agent-refactor-v1-progress.md)为准，未实现能力不能借旧描述启用。发行、安装与跨平台仍有未取得资格，详见[发布边界](../../../active/release-control.md)。


TUI 适合在终端中发起任务、查看执行过程并处理审批。需要可交互终端、可用模型配置，以及对工作区的访问权限。它不会自动打开 Web。

本轮暂不发行 TUI。下面的启动方法适用于源码开发及工程验证。 [本轮发行范围](../../../active/release-control.md#本轮发行范围)

## 第一次任务

开发入口从已安装的 Electron 取得 Node.js，`bun install --frozen-lockfile` 和 `bun run build` 会准备所需依赖和产物。 [本地开发](../../../development/local-development.md)

1. 在仓库根目录执行 `bun install --frozen-lockfile` 和 `npm run build`，开发时用 `npm run tui:dev -- --workspace .`。如果使用正式源码命令 `npm run tui`，还须先执行 `npm run release:build` 生成默认Terminal候选。已安装版本直接使用 `kite-tui`，自动启动发布包内配套服务，无需 Bun 或先运行 server start。
2. 如果工作区尚未信任，先阅读范围并明确确认；默认退出，不确认不会开始任务。
3. 没有可用默认模型时，按原首次配置向导选择 Provider、连接、模型并保存凭据；已有配置可选择原模型并启用／设为默认。密码输入保持遮罩，保存结果未知时先查询原申请。配置错误时修正，不把启动失败当成空会话。
4. 输入一个明确任务，例如“只阅读项目，解释启动入口”，按 Enter 提交。消息出现后，状态栏显示 `Working`。
5. 若出现问题或审批，在当前面板作答。最终结果出现后，等待运行状态结束；正文已经出现不必然表示工具和执行都已收尾。

模型可通过 `/model` 修改。第一次使用建议先做只读任务，再尝试文件修改。权限模式见[审批指南](guides/approvals-and-questions.md)。

## 离开与再次进入

`/exit` 退出终端界面。退出与取消当前任务是不同操作：希望停止执行时先按 Ctrl+C 并等待取消结果。已有会话可从 `/resume` 查找；默认自有服务随客户端退出而关闭并清理执行；显式连接共享 daemon 时只断开连接。退出不删除会话，也不等于回滚已经修改的文件。

默认 TUI 使用自己启动的本机 App Server；显式连接已有 daemon 的方式见[服务手册](../../server/lifecycle.md)。源码与安装版本可能使用不同会话数据位置，不要用“列表为空”判断数据已删除。

继续阅读[界面导览](interface.md)、[输入与排队](guides/input-and-queue.md)和[命令参考](reference/commands.md)。

安装升级只影响新打开的客户端；正在运行的 TUI 与服务仍固定原版本。配套服务缺失或版本不符时修复安装，不通过结束无关 daemon 绕过。

## 通用开发 TUI 的共享连接

`bun run tui:dev --data-root <绝对根路径> --server <本地socket>` 显式连接已经启动、使用同一 data root 的开发 daemon；启动方式见[通用 Agent 开发生命周期](../../server/lifecycle.md#通用-agent-开发生命周期)。省略 `--server` 仍启动本客户端拥有的配套 Service。正式 `bun run tui` 和安装入口保持完整候选选择。

共享连接固定原 daemon 的 profile、实例和工作区；省略 `--workspace` 沿用 daemon 工作区，显式不一致或选择其他工作区的会话会拒绝。连接缺席或不兼容时不启动替代服务，也不创建空 profile。`Ctrl+Q`、`/exit`、EOF 或宿主 SIGTERM 只保存未提交文本并断开此客户端；`Ctrl+C` 仍准确取消原工作。

服务失联后保留最后确认的内容和未提交文本，显示失联；不会重新发现另一 daemon、改绑原意图或自动发送草稿。原实例的 SSE 缺口仍按读取基线重新读取，已确认事件之后才推进观察游标。UI 保留自己的数据使用锁直到退出，因此服务已经退出也不代表离线维护可以立即取得独占使用权。当前实际资格限本机 macOS，完整终端与三平台发行验证仍未完成。


如果只有事件流失效而普通读取仍可用，手动刷新可以更新读到的内容，但界面会继续标记失联；单次读取成功不表示后续事件已恢复。只有原服务的事件观察重新确认就绪后，才清除此失联状态。

新通用终端候选的 `<prefix>/bin/kite-tui` 使用制品所带 Electron 的 Node.js 启动，默认使用 `~/.kite-code/unified-agent` 下的 `default` profile，并沿用上述配套服务与共享连接行为。构建、安装及当前本机验证范围见[终端制品说明](../../../../apps/cli/docs/terminal-release.md)。
