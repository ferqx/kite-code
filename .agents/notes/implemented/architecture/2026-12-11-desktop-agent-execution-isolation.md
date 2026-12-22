# Agent Note: 桌面主会话与子 Agent 的运行和读取隔离

Status: implemented

## Problem

桌面主会话历史查询、子详情读取和执行写入曾共用一个 SQLite Worker，主会话与子详情也曾共用一个 Renderer。父会话的长历史读取会占用子详情更新所需的队列，主页面排版或脚本阻塞会同时停止已打开的子详情刷新和工具交互。拆分这些队列后，实际 Windows 采样又发现读取模型历史存档的同步句柄和 ACL 检查会占用 Service 事件循环，拖延其他 Run 的输出落盘和子详情补读。

## Decision

Windows Electron 配套 Service 已将每个活动 Run 的独立 Loop Worker 调整为[按 Run 异步调度和按需借用文件线程](2026-12-21-windows-desktop-worker-memory.md)。其他配套环境保留独立 Loop Worker。模型上下文及准确请求留在执行该请求的 Service 端。Windows 将实测占用事件循环的存档整读、内存块发布和模型请求归档文件 I/O 交给当前 Run 独占的文件 Worker。原 Store 继续核对作用域、验证物理结果并提交写入。Worker 丢失时收束该 Run 的在途工作，未确认的文件效果沿原清理门禁处理。Agent 间派发、输入、结果及取消通过现有命令、回执和事件传递。SQLite 主、子读取使用独立只读 WAL 连接与 Worker。窗口验证的不可变会话层级可直接为后续游标读选队列。

同一 Electron 窗口的 Renderer 提交主、子会话的 DOM、焦点和原生布局。每个正在展示的 Agent 由 Store 和 Session 确定 Web Worker 归属，用于消息投影和长 Markdown，子历史的纯解码沿其原会话归属执行。线程按类型复用同一生命周期规则，包括有界等待、作业取消、故障结算和空闲回收。宿主以同一窗口的准确选择核对读权限和文件操作。

主子模型历史保留各自的 SQLite 逻辑读队列。Windows 配套 Service 在没有在途操作时可以[复用和回收辅助连接](2026-12-21-windows-desktop-worker-memory.md)，并发时仍分离。Service 核实上下文事实后，将纯计数和分类交给有界的计算 Worker。压缩请求优先取得下一位置，统计可以稍后恢复，权限、任务效果及持久提交保留各自的宿主。

本决定扩展 [Native 会话读取生命周期](2026-10-15-native-session-reading-lifecycle.md) 和 [桌面视口历史](2026-11-14-desktop-viewport-history.md) 的执行与传输边界。它继续采用原水位、增量语义和阅读锚点。

## Alternatives considered

- 曾使用同窗复用的子详情 WebContentsView，让子 DOM 能独立提交。跨进程布局和手势协调扩大了原生边界。当前选择在同一个 Renderer 中做布局和交互，把纯计算按 Agent 迁出 UI 线程。
- 在同一 SQLite Worker 提高子查询优先级。能减少尚未开始的任务等待，正在执行的父查询仍占用该连接。
- 每个子标签长期持有各自的 WebContentsView。同窗标签切换会分配更多 Chromium 进程及缓存，活动 Run 已有独立执行状态，标签阅读状态由会话身份保存。
- 将 Provider 和所有工具整体迁入新进程。当前采样将争用定位到已授权存档的 Windows 物理文件操作。优先移动该阶段，并保留宿主适配器及 SQLite 写入的现有归属和恢复协议。

## Consequences

独立 Worker 有首次分配与内存成本。SQLite 写入、权限、Provider 和工具仍共享 Service 所管理的资源边界，窗口 Renderer 忙时会同时延迟主子 DOM 提交。输出文件操作仍由宿主使用当前父会话的文件权限。逐帧故障测试和未验证范围记录在 [Desktop owner](../../../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)，事件及检查点回归见 [Core 测试](../../../../packages/agent/test/isolated/execution/run-loop-thread.test.ts)。

配套主、子会话保留独立只读队列。Windows Electron 的子会话队列已改为[按已有子会话和读取需求预热](2026-12-21-windows-desktop-worker-memory.md)，仅替代此前无条件预开的决定。已核实的目录项可作为只读查询提示，当前身份和水位校验决定窗口何时可显示。子详情共享会话首窗结构，通过有界数据交付到当前窗口。 [首窗读取](../../../../apps/desktop/docs/conversation.md#大会话首次构建)
