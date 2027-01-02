# Desktop 与 Native 制品

Excel 预览只展示已保存的计算值。缺少缓存的公式在原单元格中显示不可用，原公式保留。正文中的文件链接沿用消息绑定与归档快照，见[文件交付](../../docs/handbook/features/sessions.md#回复中的文件交付)。

文件工具的历史打开操作按原执行身份读取目录，切换工作树不改变旧记录的目标。MCP 大文本在用户展开原记录并请求全文时才按已核验的原制品读取。超长 CSV 行可通过原文查看，表格翻页沿完整记录边界推进。项目暂时不可用时仍可读取已保存的会话图表。

新执行按[权限契约](../../docs/active/authorization.md)处理。默认 Auto 会审核危险 Shell Job 和已接入的非 Shell 风险操作。等待、拒绝和执行结果归属原操作。普通操作沿用本地权限。需要本人决定时仍显示原单次权限卡。旧模型审批状态仅供历史回放。快速模型的用途不再包含审批。

[新增桌面语言](../../packages/i18n/README.md)只涉及语言包与注册信息。主窗口和设置页共用 [UI 语言偏好](../../packages/ui/src/desktop/i18n.tsx)。[原生宿主](electron/native-language-host.ts)向隔离的辅助窗口同步语言并更新菜单，[预加载脚本](electron/native-language-preload.ts)连接偏好与窗口。独立设置页只能请求更改，主窗口写入本机存储并读回确认后，原生宿主才向各窗口发布选择。查看器只能读取。见[原生窗口测试](test/native-language.test.ts)和[语言扩展和词条插值校验](../../packages/i18n/test/language.test.ts)。主窗口保存 kite.ui.language，切换时保留编辑器和会话。完全访问确认沿用原决策通道，主进程与独立窗口校验允许的语言值，确认内容使用应用内固定译文。见[设置与草稿回归](test/isolated/native-new-conversation-dom/settings.cases.tsx)和[确认回归](test/isolated/native-full-permission-dialog.test.ts)。

[产品手册](../../docs/handbook/clients/desktop/README.md) · [本地启动](../../docs/development/local-development.md) · [原生制品](docs/native-release.md)

## 从操作定位代码

[授权卡](src/native-approval.tsx)核原始定义、站点或应用标识及同一任务范围，选择只回传原选项。[交互测试](test/isolated/native-access-consent-dom.test.tsx)覆盖单次、任务、会话与错配目标。

| 场景 | 入口与职责 | 回归 |
| --- | --- | --- |
| [交互设计稿](docs/conversation.md#交互设计稿) | [会话读取](src/visualize/session.tsx)将当前选择下的版本挂在各自的回复下，[主进程](electron/caller/request.ts)核验读取前后身份 | [预览、对比、草稿隔离和导出](test/isolated/visualize-browser.test.ts)与[复制图片](test/native-window-ipc.test.ts) |
| 启动、重连、切换会话 | [窗口装配](src/native.tsx)保持 Hook 顺序。[页面状态](src/desktop/use-desktop-state.tsx)持有实例，[会话选择](src/desktop/use-session-selection.tsx)按代次接收快照 | [切换与草稿](test/isolated/native-session-shell-dom.test.tsx) |
| 首次发送与后续输入 | [首发](src/desktop/use-first-submission.tsx)在创建前排除项目缺失和明确撤销，失败后保留原命令身份的条件见[首发与草稿](docs/input-and-startup.md)。[输入](src/desktop/use-conversation-input.tsx)核对待处理消息与交互 | [新对话](test/isolated/native-new-conversation-dom.test.tsx) |
| 工具搜索 | [搜索回执](electron/tool-message-fact.ts)和[桌面展示](src/native-tool-facts.tsx)按原执行身份展示搜索目标。工具和服务未命中用普通文字显示，保留服务未派发记录。参数越界、重名冲突和连接失败仍显示错误。 | [工具消息](test/isolated/native-tool-messages-dom.test.tsx) |
| 阅读历史与工具回执 | [工具读取](src/native-tool-messages.tsx)从 Main 补读窗口中只有摘要的 Shell 记录。[重试关系](../../packages/ui/src/model-retry.ts)按同一工作和可核验的执行前驱识别被替代的正文，允许中间尝试没有输出，不用文本相似度合并。已派发命令中断且尚无消息时，按原执行显示结果未知；消息到达后只保留回执。[消息投影](src/desktop/use-transcript.tsx)、[展示](src/desktop/use-message-presentation.tsx)和[会话页面](src/desktop/render-session-page.tsx)交给[共享 UI](../../packages/ui/README.md) | [消息接管](test/isolated/native-transcript-dom.test.tsx) |
| 主进程读写 | [IPC 注册](electron/native-ipc.ts)检查发送者，[请求解码](electron/decode-native-request.ts)核字段。[调用者](electron/caller/core.ts)保留连接与所有权，[请求分派](electron/caller/request.ts)在读写前后核代次 | [主进程](test/native-caller.test.ts)、[权限](test/native-permissions.test.ts) |
| 浏览器和工作区变更 | [浏览器注册](electron/native-browser.ts)、[页面生命周期](electron/browser/register-pages.ts)与[工作区读取](electron/workspace-changes/core.ts)、[会话环境与工作树](docs/background.md#native-当前会话环境信息与子详情) | [工作树摘要与差异](test/isolated/activity-checkout.test.ts) · [浏览器捕获](test/isolated/native-browser-capture.test.ts) |
| Electron 窗口回归 | [驱动构建](test/native-driver-build.fixture.ts)从源码解析相对导入。[主窗口](test/native-root-page.fixture.ts)按页面身份和会话选择等待就绪。[固定模型](test/native-fixed-model.fixture.ts)提供隔离的只读模型目录 | [审批分页](test/isolated/interaction-pages-electron.test.ts)、[冷启动请求核对](test/native-restored-requests.fixture.ts) |
| 长会话与大输出 | [渲染探针](test/conversation-commit-probe.fixture.ts)只在测试构建中记录完整消息序列。[大输出夹具](test/native-large-output.fixture.ts)核对窗口显示的正文 | [首屏](test/initial-render-performance-browser-runner.fixture.ts)、[切换缓存](test/session-cache-performance-browser-runner.fixture.ts)、[分叉](test/isolated/native-sessions-electron.test.ts) |

## 实现专题

- [运行时、窗口与导航](docs/window-and-navigation.md)
- [执行观察与轨迹](docs/trajectory.md)
- [输入、启动与系统集成](docs/input-and-startup.md)
- [会话、工具与消息渲染](docs/conversation.md)
- [生成图片与原图预览](docs/conversation.md#生成图片)
- [审批、输入区与会话目录](docs/session-controls.md)
- [按项目查看和管理归档会话](docs/session-controls.md#会话归档)
- [定时任务、子会话与后台工作](docs/background.md)
- [计划、草稿、模型与设置](docs/planning-and-settings.md)
- [浏览器控制与验证边界](docs/browser.md)
- [办公预览、网页搜索与插件](docs/preview-and-plugins.md)

### 大会话首次构建

[渲染与分段接管](docs/conversation.md#大会话首次构建)保留历史记录所引用的验证范围。

### 无项目会话

[无项目范围](src/native-projectless.ts)与[新对话准备及首次发送](docs/session-controls.md#native-新对话准备与首次发送)共同决定首次提交的归属。

### 插件与技能

Desktop 从 Service 获取模型与 MCP 设置。[Main](electron/caller/settings.ts)在确认当前项目或选中会话时[后台预热](electron/caller/directory.ts)。同一观察代次内连续选择同一工作区只需一次预热。切换项目时取消旧的观察请求，断线重开后重新确认。普通状态查询不会重新启动失败服务，显式刷新只传经核实的目标 ID。启动不遍历历史项目，界面和会话不等待就绪响应。全局服务定义保存在用户主文件旁的 `mcp.json`，名称引用和项目遮蔽见[配置范围](../../docs/handbook/features/models-and-configuration.md#配置范围)。Main 校验操作回执时区分全局和项目同名服务，审批与认证仍绑定当前 Profile。项目技能的文件观察和修改使用 `.kite-code/kite-code.jsonc` 的 `skillSources`，按读取版本比对后发布。

[插件页](src/native-plugins-page.tsx)与[插件设置](docs/preview-and-plugins.md#native-插件设置)共用插件安装记录和技能目录。[项目技能目录](src/project-skills-provider.tsx)在桌面窗口取得可用项目列表后异步读取，在项目列表变化、任务结束、切回窗口、保存设置及操作项目技能时刷新。技能页复用结果，读取失败不阻塞工作区或其他栏目。主侧栏负责详情、安装与管理，设置只显示列表、状态和启用开关。内置应用的安装和账号授权在同一配置下全局生效，没有打开项目或会话也可管理。内置应用启动时自动恢复账号工具目录，未关联项目也可试用，`@` 引用要求当前项目连接就绪。实际执行仍核对对应权限。插件目录和设置共用授权与连接状态。插件状态使用服务就绪结果，切换会话不发起重连。详情优先展示当前工作区可复用连接的实际工具。内置应用详情按版本读取随包工具目录，无需安装、授权或匿名连接。飞书、Notion 和 GitHub 显示「公开目录」，Linear 只列出官方文档明确介绍的常用工具，标为「部分目录」。预览不会授予工具权限。插件包和 MCP 服务实际提供的技能可在弹窗中阅读。安装或更新前，点「包含的内容」中的技能可只读预览和复制正文。只有已安装版本的包内技能提供启用开关和「立即试用」。授权后工具列表只显示账号实际清单。没有可展示的工具或服务技能时，分别显示「暂时无法获取工具列表」或「暂时无法获取技能列表」。已授权的内置应用没有活动会话时也可预览账号的工具清单。插件包内技能和按需读取的 MCP 服务技能分别展示。入口与操作见[桌面手册](../../docs/handbook/clients/desktop/README.md#插件)。
