# 开发计划

这里只列已经确认并适配当前架构、可以继续实施的仓库研发工作；候选需求与旧方案不混入当前入口。这些 Markdown 计划的交付状态由本次变更与验证判断，不使用产品运行时的 Plan/Task 状态作为研发完成依据。

## 正在实施

[跨平台 Shell 执行统一](2027-01-02-shell-parity.md)已确认，正在实施。

[内置浏览器与电脑操控 API 对标](2026-12-31-browser-computer-api-parity.md)正在分阶段实施。浏览器沿用 Electron 原页，电脑操控复用随包原生程序。按 76 项常规和 27 项隔离操作说明当前入口、平台差异与待验证范围。

[受管 Shell 执行与通用文件交付](2026-12-31-shell-execution-and-delivery.md)已接入工具环境、通用产物、执行决策与流式恢复，跨平台验收仍缺 Windows 原生运行证据。

[桌面升级、降级与数据恢复](2026-12-30-desktop-upgrade.md)以当前 0.1.0 数据结构为起点，说明程序回退、发布路径核对及离线数据迁移。

[统一工具审批](2026-12-30-unified-tool-consent.md)已接入文件、图片、网页、Shell、工作树创建、浏览器和应用审批。下文涉及任务、双人及工作区选项的旧规则只用于兼容原决定。

[子 Agent MCP 权限与连接复用](2026-12-30-subagent-mcp-permissions.md)已补并发连接、授权失效、真实桌面冷重开与终端重连。平台与来源组合限制见[后续审查与验收](2026-12-30-subagent-mcp-permissions.md#后续审查与验收)。

[工具、审批与子 Agent 权限](2026-12-30-tool-permissions.md)四阶段已接入默认 Service。本轮模型边界样例、TUI 补验与 Windows 实机限制见[审查修复与补充验收](2026-12-30-tool-permissions.md#审查修复与补充验收)。

[将按需自动审核扩展到 Shell 以外的工具](2026-12-27-tool-risk-review.md)按实际操作复用危险 Shell 的审核逻辑，已接入受控审核和单次派发，平台与真实模型验收范围见计划。

[PPT 画布编辑](2026-12-22-kite-office.md)覆盖 PPTX 编辑与保存。

[Rust 沙箱与危险 Shell 按需自动审批](2026-12-24-rust-sandbox-shell-review.md)已接入危险命令单次审核。Windows 的原路径动态目录和桌面实测限制见[实施结果](2026-12-24-rust-sandbox-shell-review.md#六实施结果与验证范围)。

[取消通用模型审批](2026-12-22-deterministic-authorization.md)覆盖权限决策、执行隔离、写回、历史迁移及跨平台验收。危险 Shell 按上面的专项方案执行。

[桌面端引用功能](2026-12-22-desktop-references.md)已接入消息选区、办公预览、草稿和精简后的模型输入。平台及真实文件修改验收范围见方案。

[工作区授权与工作树恢复](2026-12-17-workspace-authorization.md)覆盖项目默认信任、工具执行根和跨会话恢复。

[Windows 桌面会话关键路径](2026-12-11-desktop-conversation-critical-path.md)跟踪终态估算、模型历史、独立提交与通知以及可操作首帧的实施与验收。

[Kite 桌面端新对话工作树](2026-12-05-native-new-conversation-worktree.md)记录首发界面、创建与取消、后台清理和平台过程验收。

[Windows 桌面发行制品与 VS Code 对齐](windows-desktop-packaging.md) 描述 User Setup、ZIP、版本化目录和新格式更新的实施顺序。当前已对照微软正式制品的 ZIP 目录及对应安装脚本。

[浏览器统一执行入口与 computer-use 技能](2026-10-28-browser-computer-use.md)的[单工具脚本制品](2026-10-28-browser-computer-use.md#2026-12-13-独立制品中的自研执行器)已完成 macOS 本地验证，macOS 桌面已启用单工具入口。2026-10-31 的连续缩放缺口、旧配置、失败与结果未知记录仍保留。尚未取得完整发布资格。

[子 Agent 协作 V1.1 真实模型验证收束](subagent-collaboration-live-validation.md)：依据当前测试入口补齐仍适用的关键缺口；69 主用例与 80 合同保留为原证据，退役用例不重跑，受控全量、真实模型与平台资格分别验收。

[通用 Agent 一体化重构与持续演进方案](unified-agent-refactor-v1.md)已完成开发交付。[交付设计](unified-agent-refactor-v1-delivery.md)、[能力映射](unified-agent-refactor-v1-capabilities.tsv)和[验证边界](unified-agent-refactor-v1-progress.md#执行目标与阶段边界)区分已实现范围与未通过的资源和平台资格。

[客户端启动、服务生命周期与发布升级规范](daemon-upgrade-lifecycle.md)：阶段 1、2 已完成本机实现与验证，阶段 3 的发布门禁已接入；Linux/Windows hosted 资格仍待验证。覆盖默认 TUI/CLI 配套服务、共享 daemon 与 Web；未来桌面端仅规定接入边界。

[桌面客户端日常体验与发布资格](desktop-client.md)：Electron 本机开发和内部测试持续进行；按[日常体验方向](desktop-client.md#首轮验证后的日常体验方向)逐项核对功能覆盖、交互体验与正式发布条件。迁移前 Tauri 的本机验证仅作历史证据。

[kite 界面与协作体验](kite-client-experience.md)：Figma 主稿使用用户提供的 shadcn 组件文件，Kite 内容集中在客户端页面、交互原型和业务组件三个页面。当前 13 个原型状态和 8 个客户端状态复用已有组件；工具过程按需展开，审批处理后退出操作区。最新修订移除批注，主动添加项目即授权，子 Agent 沿用普通消息并显示回传主 Agent 的结果，资料与产出改为顶部按钮控制的右侧副层。产品要求、实施进展和后续验证边界由方案正文维护；设计完成不代表对应客户端能力已交付。

[后台 Agent 与 Shell 的会话协调方案](background-agent-shell-conversation-coordination.md)：阶段 A–C 与 D0–D3 的已交付路径及受控验收见方案和 owner 文档；真实 Provider、进程恢复及客户端的剩余资格按方案中的准确范围继续核对。[独立 Session Agent Note](../../.agents/notes/implemented/feature/2026-09-26-independent-agent-sessions-and-result-bridge.md)记录取舍，[旧单 Session Agent Note](../../.agents/notes/implemented/feature/2026-09-26-agent-mailbox-and-followup-authority.md)的适用范围已收窄。

## 已实施方案的剩余资格

[自动审批机制与收敛记录](2026-12-28-approval-context.md)汇总从危险 Shell 按需审核到 MCP 与委派审核的设计、实验和验收。已按产品决定启用 C 组，移除旧 MCP 和委派策略。保留真实评测未达标的结论。

[会话存储兼容性与连续性 V1](session-store-compatibility-and-continuity.md)：本次约定的唯一正式入口、已验证格式转换、历史来源归并与原会话保留已实施；Linux 产品入口与 Windows 原生迁移资格仍待单独核对，不能据 macOS 和容器测试推定通过。历史用户库恢复与未来版本兼容分别判断。

## 待核实问题

[Backlog](backlog.md)保存需求、实际差异和必要历史链接。重新确认目标后再制定方案；旧方案全文不作为当前实现步骤。

设计状态与完成后的归位方式见[文档生命周期](../development/documentation.md#当前事实与设计状态)；执行时机由根 AGENTS 定义。
