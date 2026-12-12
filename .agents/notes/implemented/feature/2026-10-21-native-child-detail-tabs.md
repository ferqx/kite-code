# Agent Note: Native 子 Agent 详情使用侧栏标签

Status: implemented

## Problem

用户要求子 Agent 详情通过侧栏 tab 打开。原页面将整个主阅读根投影切成子日志，暂停父历史和辅助读取，并隐藏输入与审批。沿用这套切换仅更换容器，会使主页面标题、草稿与当前读取仍依赖子详情，无法同时观察父工作和子结果。稳定协作者还可能有多个 carrier，仅以子 Session 识别标签会混淆任务。

## Decision

在现有 SessionTabs 增加只读子详情标签，以准确子 Session／Execution 去重，与网页和变更共用右侧栏。重复打开选择已有标签。[桌面标签数量决定](../architecture/2026-11-27-desktop-tab-count.md)替代原共享上限。父会话保持原 readingKey、标题、正文、输入、审批和环境卡，其原有读取与操作门禁继续运行。

[NativeChildDetail](../../../../apps/desktop/src/native-child-detail.tsx)复用 Conversation、轮次／工具投影和已核实的 ModelOutput 快照。[环境 owner](../../../../apps/desktop/src/native-environment.tsx)拥有当前活动子 reader 和有界已验证数据缓存。主、子标签共享窗口 UI 线程，沿 ConversationCache 的预算保留各自的已读消息树，切出同步释放其活动 reader。回切根据相同目标的持久游标校准。父／子同时显示时，全选快捷键按事件目标、焦点与选区确定所属阅读区。

标签归属固定稳定的 Store／父 Session；generation、history epoch 和 viewSelection 仍属于环境读取 scope，变化时释放旧读取并重新核准当前目标。两种身份不能混用，否则同一活动标签在 reset 后不会再次报告选择，可能永久停在加载。子正文保留与操作资格分开：ConversationActivityContext 接入当前父读取门禁、准确子事实及校准状态，权限丢失时保留展示但撤销复制／正文读取；仅轮次或工具元数据失败不遮住已核正文。

独立原生子视图曾让父 Renderer 挂起时的子视图继续绘制，代价是另设一个页面进程，并向 Main 交接视口、目标令牌和首帧回执。隐藏 WebContentsView 一度因拿不到布局尺寸而无法交接。用户澄清隔离边界在 Agent 的执行、读取和展示计算线程。现在展示准备按 Agent 分配 [Web Worker](../../../../apps/desktop/src/native-history-preparation.ts)，交互和合成留在同一 Renderer。共享的 UI 线程被占住时，两棵消息树都要等它恢复。

窄窗首次打开子标签时，[SessionPage](../../../../packages/ui/src/desktop/SessionPage.tsx)在空间足够且详情栏仍为零宽时请求原最小分栏宽度。主、子视口在同一分栏布局中按实际宽高重排。长轮次的离屏空间沿实测行高保留，切换和缩放使用同一消息锚点。

本决定部分替代[原主子阅读生命周期](../architecture/2026-10-15-native-session-reading-lifecycle.md)中进入子详情暂停父页与仅一个可见阅读区的选择。准确 carrier、固定水位、取消、迟到隔离和缓存／解析预算继续适用。主、子会话复用 [DOM KeepAlive 决定](../architecture/2026-10-19-native-conversation-dom-cache.md)的有界树和阅读状态。

## Alternatives considered

1. 将旧子页面直接塞入标签而仍切换主投影：无法保留主会话标题、输入和并行读取，未采用。
2. 只按稳定子 Session 复用标签：同一协作者的新任务可能覆盖原 carrier 详情，未采用。
3. 每个已开子标签保持完整消息树和 reader：会在隐藏标签中保留大正文、解析 owner 和读取；当前一份环境观察及有界数据缓存已能支持按需重入，未采用。
4. 为子详情新建服务 API 或独立后台订阅：原环境 reader 已提供准确身份与完整正文，不需要扩大读取与协议边界。

## Consequences

父会话与当前子详情最多同时连接两棵可见消息树。子标签切换仍可能重建 DOM；已验证正文与阅读状态缓存有界，不承诺全部标签零重建。侧栏开合、网页隔离、准确停止、未知结果和真实执行不改变。当前行为与验证由[桌面手册](../../../../docs/handbook/clients/desktop/README.md)、[UI owner](../../../../packages/ui/README.md)和[Native owner](../../../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)维护。

[标签生命周期回归](../../../../packages/ui/test/isolated/desktop-session-tabs.test.tsx)核准确去重、共享容量与活动挂载；[Native 导航回归](../../../../apps/desktop/test/isolated/native-session-navigation-dom.test.tsx)核父正文／草稿保持、并行更新、权限与代次恢复及迟到读取隔离；[全选回归](../../../../packages/ui/test/isolated/desktop-message-copy.test.tsx)核双阅读区快捷键归属。真实 Electron 流式窗口与平台限制仍以 Native owner 的实际执行记录为准。
