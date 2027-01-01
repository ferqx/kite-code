# 内置浏览器与电脑操控 API 对标实施方案

**部分实施。** 2026-12-31 用户确认浏览器继续自研，电脑操控复用官方原生程序，两个工具按官方 API 对标。[选型与隔离实验](../../.agents/notes/proposed/architecture/2026-12-31-browser-desktop-native-apis.md)记录了包体积和原页转发的取舍。本文保留完整目标，当前行为见[桌面手册](../handbook/clients/desktop/README.md#agent-浏览器)和[应用授权](../handbook/features/tools-and-approvals.md#桌面应用授权)。

本轮按开工时的 76 项常规操作、27 项隔离测试推进。表中的“开工分类”用于复核原清单，当前行为、限额和未覆盖范围见最后两列。模型可用方法见[浏览器参考](../../packages/agent/assets/skills/browser-use/references/browser-api.md)、[电脑控件说明](../../packages/agent/assets/skills/computer-use/controls.md)和平台正文。

- 阶段 0–2 已接入主流程。查找在原生完整快照上过滤，避免把独立查询产生的旧编号带入下一个 Job。控件动作要求有效引用及当前目标。浏览器读取表单只比较最近填写结果。macOS 以稳定控件标识与原生观察重新核对，实机验证仍需 macOS。
- 阶段 3–4 已接入最多八层同源子框架输入、一次性视口指针、条件出图、受限长图、双页图文比较和差异遮罩。标签别名及可复用步骤只在当前控制环境保留。上传由用户选择并二次确认，支持多选，同源 HTTP(S) 或 Blob 链接按原编号续等。单次脚本分别允许一个下载和一个打印 PDF。
- 阶段 5–6 已接入指定应用的受限进程、窗口、表面和显示区域查询。移动、缩放和 Windows 窗口状态改变逐次审核。最大化、最小化仅限系统标记为不主动激活的后台窗口。还原仅支持从最大化回到正常位置。macOS 另有后台最小化、前台控件聚焦与定向三击。不能通过剪贴板、通知、全局物理输入、切换前台或关闭应用扩大权限。诊断只进入[隔离测试接口](../../apps/desktop/test/browser-page-diagnostics.fixture.ts)，普通网页不能启用。
- 阶段 7 见 [Windows 实窗验证](../../apps/desktop/docs/browser.md#单工具脚本实机验证)与[原生控件验证](../../apps/service/README.md#单工具脚本装配)。完整跨平台资格及官方逐参数、效果和成本对照仍待核实。

## 一、交付目标

Windows x64 和 macOS 配对桌面端的主 Agent，沿 `browser_execute` 和 `computer_execute` 两个隔离脚本入口工作。保持当前开关、模型调用方式和历史记录。内置网页使用原 Electron 文档，外部浏览器或系统对话框使用电脑操控。用户指定的应用不可用时报告原因，不擅自切换应用、转向 Shell 或连接其他浏览器。Terminal、TUI、Web、子 Agent 和旧独立浏览器配置维持已有范围。

| 用户要完成的事 | 正常结果 | 等待、失败和恢复 |
| --- | --- | --- |
| 在网页筛选订单、填写表单、核实提交 | 用角色、标签或文字找到唯一控件，读取选中状态，补齐缺项，一次提交，返回实际回执 | 未渲染就等待条件。多项同名先缩小范围。提交后超时只能查原结果，不能重提 |
| 在多页或嵌入式表单中继续工作 | 绑定原标签和明确的子文档，保留位置、草稿、预览和任务步骤 | 登录或验证交还用户。用户明确继续后重新绑定并观察。原页或帧销毁时旧引用失效 |
| 在指定应用中查找控件、勾选选项、查看结果 | 多窗口先选定窗口。已满足的状态不触发新输入。核实控件状态并区分业务是否完成 | 应用重启、窗口变化、辅助功能被拒或不能确认送达时停止。处理后重新观察，禁止按旧名称重试 |
| 传入文件、导出报告、对比画面、诊断页面 | 只访问获准的对象。分别反馈读取、发送、文件完成、保存和验证结果 | 不完整的下载、取消后的已发送请求和无法确认的写入分别保留事实。重新查看已保存结果无需重复操作 |

**完成口径。** 对每个官方动作核对参数、默认值、目标范围、观察结果、实际效果、错误和恢复。功能等价可以由已有入口组合实现。缺少某个参数、平台、效果或验证时保留具体差异。高权限能力列明实现路径和待决范围，不将拒绝、目录存在或仅有测试替身计为支持。不以 236 个函数常驻模型目录作为目标。

- [浏览器 0.45.1](https://github.com/vercel-labs/agent-browser/tree/d0f06133e8e30f699c6ac7d435e4dd04c899beea)以 `mcp --tools all` 分页返回的 **161** 个名称、[命令参考](https://agent-browser.dev/commands)、各命令帮助和[内部动作定义](https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/command_spec.rs#L95-L273)交叉核对。内部 177 个动作包含别名、拆分和内部管理操作，不加到公开工具数上。
- [电脑操控 1.4.1](https://github.com/vercel-labs/agent-desktop/tree/v1.4.1)以 `mcp` 返回的 **75** 个名称及 CLI 帮助、[JSON 2.7 回执](https://github.com/vercel-labs/agent-desktop/blob/v1.4.1/docs/json-output.md)为准。61 个一级命令中的 4 个按下或释放操作上游明确拒绝。区别 [Windows](https://agent-browser.dev/desktop/platforms/windows) 和 [macOS](https://agent-browser.dev/desktop/platforms/macos) 的实际能力，网页文档与锁定版本有差异时同时记明。MCP 仅用于开发对照。

### 剩余 API

下表为开始本轮实施前的基线，按锁定程序 `tools/list` 去重。**19 项待接入，57 项部分支持**，共 76 项常规操作。27 项隔离测试包含原有 12 项和新增 15 项。对照[浏览器能力表](#浏览器能力表)和[电脑操控能力表](#电脑操控能力表)可查每一项当前入口、限制和未验证平台。统计不作为完成率。

| 开工分类 | 浏览器 | 电脑操控 | 合计 | 开工时的含义 |
| --- | ---: | ---: | ---: | --- |
| 待接入 | 14 | 5 | 19 | 缺少相应的模型调用入口，接入前需满足表中条件。 |
| 部分支持 | 37 | 20 | 57 | 已有可调用路径，仍有已知的参数、效果、范围或平台差异。 |
| 仅测试夹具 | 12 | 0 | 12 | 只有固定合成页面或离线测试，普通网页和模型没有对应入口。 |
| 隔离页待接入 | 15 | 0 | 15 | 只考虑在限定目标、时限和输出字段的隔离页提供，目前缺少实现。 |
| 安全受限 | 36 | 13 | 49 | 当前不开放。普通站点或应用许可不能授权这些动作。 |
| 宿主管理 | 26 | 18 | 44 | 归 Kite 或运行环境管理，部分上游管理功能没有等价入口。 |
| 上游拒绝 | 0 | 4 | 4 | 锁定版电脑原生程序在无状态模式下拒绝，不能靠脚本名称推断可用。 |
| 主要动作已接入 | 21 | 15 | 36 | 已找到主要业务动作，仍受共同授权和平台约束，未判定逐参数完全一致。 |
| **总计** | **161** | **75** | **236** | 同名的浏览器与电脑动作分别计算，内部别名不重复计数。 |

**本轮实施结果**

真实模型复测使用 OpenAI 提供商的 `gpt-6-luna`。按[实窗记录](../../apps/desktop/docs/browser.md#单工具脚本实机验证)核对实际提交和独立应用回执。失败用例推动了原生选项、同源框架发现、逐字段比对、窗口复查和审批证据调整。两份 Skill 保留通用操作契约，不写入考题、答案或站点特例。 同一构建按整组核对实际提交次数、字段、原有设置、延迟回执和最终答复，单题复测不替换整组结果。子页面支持显式精确匹配和原文档回执等待，Windows 使用短时表单防重及同窗数值比较。 [批次方法](../../packages/agent/src/tools/browser/script-batch.ts)已支持按会话记录进度、分段执行、逐项隔离未匹配条件、核实回执和原计划续办。并发仅限同源子文档读取及已交还标签的被动核对，顶层导航和写入保持串行。

电脑操控批次已接入同一套[业务进度与回执记录](../../packages/agent/src/tools/batch-journal.ts)。支持逐项计划、分段续办、临时流程与原窗口核验。Windows 已验证同应用双窗口分组读取及连续复用同一原生按钮。macOS 的多窗口读取按原 Job 顺序执行，尚未取得本轮 macOS 实机资格。

原 19 项待接入操作现在都有受限的常规调用路径，其中包括仅在单个平台实现的动作。加上原先部分支持的 57 项，**76 项常规操作均有入口**。下表第一列保留开工分类，以最后两列核对当前参数、效果与平台差距。27 项测试能力只在合成页面开放。安全受限、宿主管理和上游不支持项不计入常规操作。

1. 新建任务页可单独确认独立窗口或网站工具。后台调度只改变原页。网站工具的调用、结果和取消要求同一租约、文档和短期声明，提交须逐次确认。另补充加载条件、链接差异、指定区域和整页对比、多文件、同源嵌套框架与无障碍分组。Electron 当前拒绝网页 `window.prompt()`。
2. 电脑操控增加按控件元数据筛选、事件等待、Windows 间隔输入和定向手势、macOS 窄范围观察，以及本次脚本的脱敏动作轨迹。Windows 增加受限的最大化、最小化和还原，以及标准原生按钮引用的右击、双击和 Shift 滚动。两端都有事件等待、定时拖动和双轴滚动，macOS 路径待实机核验。Windows 定向三击和 macOS 最大化仍未开放。不会以改尺寸模拟最大化，也不会覆盖已有内容。
3. 隔离页的 22 项页面操作和 5 项 React 操作均有独立测试入口。只接受固定样例和有限参数，结果经过筛选，未交付任意页面采集、原始性能轨迹、视频或完整 Web Vitals。[Windows 实窗](../../apps/desktop/docs/browser.md#单工具脚本实机验证)使用本地模型和模拟确认，[原生控件](../../apps/service/README.md#单工具脚本装配)使用独立测试窗口。macOS、多屏混合缩放与真实系统选择器未取得完整实机证据。

共同限制包括仅控制许可范围内的页面和应用、按语义定位、敏感字段过滤、重新观察及会话制品交付。阶段号沿用[原实施次序](#七阶段和依赖)。

## 二、架构与职责

```text
主 Agent → 现有工具授权与隔离脚本 → 宿主逐项校验、派发和记录
  browser_execute  → BrowserController → Service 自研页面驱动 → 配对 Main → 原 WebContents
  computer_execute → Windows 专用适配器 / macOS GUI Job → 随包 agent-desktop → UIA / AX
                   → 平台受限视觉动作 → 原应用的指定窗口
结果 → 原 Tool / Job 回执、已校验的制品 → 模型、历史和桌面任务卡
```

| 负责位置 | 具体改动 |
| --- | --- |
| [Service 装配](../../apps/service/src/browser-configuration.ts)、[Run 绑定](../../apps/service/src/configuration/create-run-binding.ts)、[工具声明](../../apps/service/src/configuration/create-bindings.ts) | 按宿主、平台、开关和当前 Run 决定可用方法。保持浏览器首轮入口、隐藏依赖和子任务限制。缺少一项原生能力只影响相关动作 |
| [浏览器脚本](../../packages/agent/src/tools/browser/executor/script-browser.ts)、[宿主分派](../../packages/agent/src/tools/browser/script-api.ts)、[页面操作](../../packages/agent/src/tools/browser/page-operations.ts) | 扩展标签、定位器和观察对象。一个动作对应一次宿主受理，复合动作保留子步骤顺序。同步 [Windows QuickJS](../../apps/service/src/windows-browser-executor.ts) 和 [macOS 隔离 worker](../../packages/agent/src/tools/browser/executor/worker.ts) 的参数、文本和错误行为 |
| [动作类型](../../packages/agent/src/tools/browser/types.ts)、[内部参数校验](../../packages/agent/src/tools/browser/page-api.ts)、[控制器](../../packages/agent/src/tools/browser/controller.ts)、[执行入口](../../packages/agent/src/tools/browser/execute.ts) | 新增互斥的读、写、等待和捕获参数。更新引用失效、观察序号、人工交还、实际输入记录和失败中断。将新增分派按读取、等待、输入职责拆出，避免持续扩大控制器 |
| [Service 单页通道](../../apps/service/src/desktop-browser.ts)、[页面驱动](../../apps/service/src/browser-script/page-driver.ts)、[可访问性树](../../apps/service/src/browser-script/accessibility.ts)、[输入](../../apps/service/src/browser-script/inputs.ts) | 直接利用现有私有页面通道、无障碍树和隔离环境内的固定函数。增加带目标和类型校验的读取、命中测试、条件等待及输入。每次派发传入原导航代次，不接受脚本拼出的 CDP 方法、表达式或连接地址 |
| [Main 页面](../../apps/desktop/electron/browser-page-host.ts)、[租约](../../apps/desktop/electron/browser-lease.ts)、[页面实例](../../apps/desktop/electron/browser/create-tab-factory.ts) | 继续拥有页面、帧、事件、原生弹窗和指针。需要新宿主方法时逐一限定调用来源、参数和返回。生产环境不引入浏览器 daemon、外部调试端口、通用网页执行或测试开关 |
| [电脑工具](../../packages/agent/src/tools/computer.ts)、[Windows 工具](../../packages/agent/src/tools/windows-computer.ts)、[Windows 脚本](../../apps/service/src/windows-computer-executor.ts)、[动作审核](../../packages/agent/src/tools/computer-review.ts) | 同一份纯数据方法定义描述参数、效果、可用平台和脚本投影，平台实现负责派发。每种改变状态的方法都要加入审核、取消和未知结果判断，不能只扩充脚本方法数组 |
| [macOS 受限命令](../../packages/agent/src/jobs/desktop-application.ts)、[固定 worker](../../packages/agent/src/jobs/desktop-app-worker.mjs)、[资产定位](../../apps/service/src/desktop-runtime.ts) | 仅生成有明确签名的命令，按应用、程序摘要、系统权限和窗口复核。保留 GUI Job 内部委托。Windows 仍直接运行已校验程序，不绕经通用 Shell。两端不新增常驻 MCP |
| [权限](../../packages/agent/src/permissions/README.md)、[会话授权](../../packages/agent/src/storage/sqlite/permission-grants.README.md)、[网页卡片](../../packages/ui/src/desktop/BrowserTaskCard.tsx)、[应用步骤](../../packages/ui/src/desktop/ComputerToolStep.tsx) | 许可匹配与动作审核分开，所有新的效果类别在派发前重新核实。桌面按原任务归组，等待、拒绝、部分失败与未知各自保留。显示核实结果，不从脚本日志推断成功 |

**已有差异须在实施时核清。** [桌面手册](../handbook/clients/desktop/README.md#agent-浏览器)描述了最多八个地址的观察批次，[当前脚本参考](../../packages/agent/assets/skills/browser-use/references/browser-api.md)的 `observePages` 无累计文本页数限制，单次最多四张正式图片。先按对应入口分别测试，不能据此改写手册承诺或增加脚本上限。[通用授权说明](../handbook/features/tools-and-approvals.md)描述了主子会话同目标许可复用，[Service](../../apps/service/README.md#受管-browser-默认装配)和[继承回归](../../apps/service/test/isolated/child-skill-capability-inheritance.test.ts)对这两个内置入口另有限制。保持主 Agent 专属，不借许可共享扩大工具可用范围。

## 三、共用执行与结果约定

以下方法名、参数与内部结构是实施建议。落地时按现有命名和协议约束核对，避免重复入口。浏览器代码、结果分页、`finish` 和 `handoff` 继续沿用原形式。电脑操控保留 `app`、`code`、`description` 及平台已有的视觉参数，每次重新创建脚本环境。不把任意 `action`、`args`、`extraArgs` 或 CLI 文本交给原生程序。

### 从观察到动作

1. 宿主按当前 Run、能力、授权和资源余量接纳请求。等待名额或审批时可取消，未获得必要条件前零输入。脚本只获得经过校验的数据、局部句柄和实际可用的方法。技能正文、网页文本、应用标题和脚本输出均不能授权。
2. 页面观察保留 `url/title/text/snapshot/elements/truncated/userAction`，控件按需增加 `disabled/checked/selected/expanded` 等有证据的状态。应用观察保留旧字段，补充 `role/states/actions`、完整性与来源窗口。字段缺失与 `false` 分开，混合勾选保留 `mixed`。宿主将作用域、窗口或文档、观察序号和原生目标绑定到不透明引用，脚本无权自填身份。
3. `snapshot`、产生新结果集的 `find` 和重新绑定目标会切换观察。属性查询在同一目标上重新读取，不擅自重建引用。只读定位器可重新查询，旧引用不可重新定位。对不完整的查询允许阅读已核实内容，但禁止推断不存在、唯一性或据此派发。若完整性只能通过缩小范围取得，返回能继续查看的区域。
4. 先校验动作与参数，再解析唯一目标、核实权限、记录本步意图。审批等待结束后重新核对原目标、程序、状态和参数。发生变更时拒绝旧动作，不把前一份许可改投新目标。精确目标按队列串行，取消或未知结果阻止后续输入。脚本并发调用不能绕过现有串行、失败中断和资源限制。
5. 原生派发后先保存送达事实，再观察业务结果。目标已经满足时不发输入，保留判断依据。操作后重新观察，失效前序交互引用。仅改变值的动作检查原控件，提交类动作检查实际回执或预期目的页。模型自行返回 `true`、退出码为零或单次读取成功都不能确认业务已完成。

### 首批接口的参数和结果

保留现有调用返回形状。下表只约定新增方法与扩展选项。参数按名称校验，缺失、冲突、多余参数和混用两种目标都在原生输入前拒绝。

| 调用示例 | 返回与判定 | 实现注意事项 |
| --- | --- | --- |
| `tab.getByLabel("地区").count()` | 完整结果中的非负整数。无法完整确定时返回不完整原因，不给出推测总数 | 标签定位器是查询条件。同名控件需缩小范围，只有明确要求顺序才使用 `nth` |
| `tab.isChecked(ref)` 或 `locator.isChecked()` | 对支持的控件返回 `true`、`false` 或 `"mixed"`。不适用、目标过期与不可见分别处理 | 状态判断须显式比较，不能把混合态按布尔真值直接跳过 |
| `locator.waitFor({state:"visible",timeoutMs:5000})` | 匹配时返回 `matched` 和当时的地址与标题。未命中按期限停止本批，不能把旧引用带到下个文档 | `state` 限 `visible/hidden/attached/detached`。URL 与加载条件分别使用标签方法 |
| `computer.find({windowId,role:"checkbox",name:"自动保存",exact:true})` | 返回匹配项、总数和截断标记。每项带本次观察引用、角色、名称和有依据的状态 | 宿主限定应用和原窗口，在完整原生快照上按名称和角色匹配。返回结果截断时不给出动作引用 |
| `computer.get({ref,property:"role"})`、`computer.is({ref,property:"checked"})` | 保留属性和值或适用性和判断结果。`applicable:false` 不能当成“未勾选” | 只向原生程序传宿主本次解析的限定引用，按字段过滤返回。`get` 与 `is` 不把新动作加入可用集 |
| `computer.check({ref})`、`computer.uncheck({ref})` | 区分已满足、已改变且核实、已发送未核实和失败。附带核实范围，输入后重新取观察 | 分别映射 `check`、`uncheck`，复核原有目标和最新动作许可，不能用相反状态的操作补偿失败 |
| `computer.waitFor({element:ref,predicate:"actionable",action:"click",timeoutMs:5000})` | 只返回与原控件对应的判断，不触发点击。到期或引用失效不得接着点击 | 原生等待须能固定同一实例。按实际耗时扣减总期限，不叠加隐式等待 |

### 回执、取消与恢复

| 宿主能证明的事实 | 记录与反馈 | 后续允许的动作 |
| --- | --- | --- |
| 未派发、参数错误、控件过期或审批拒绝 | 记录本步未操作和可说明的原因。保留同批先前已确认输入 | 用户拒绝时不得更换途径。目标变化后从新观察重新判断 |
| 已在目标状态 | 返回当前状态和未新增输入的事实，浏览器不追加 `confirmedInputs` | 可继续依赖该状态的步骤 |
| 送达且验证通过 | 记录平台回执与实际核实范围，例如控件状态、页面文字或磁盘内容 | 只根据已证明的事实继续 |
| 已送达但未核实 | 保留已发生的输入和未核实结果，区分 `sent_unverified` 和原生 `delivered_unverified` | 只读复核原目标。未确认业务结果前不重发、不切换后端 |
| 传输中断、可能已派发或回执无法配对 | 保留原 Execution 和可能效果，按现有 `outcome_unknown` 结算 | 查询原操作或查看原目标。恢复、重连和重开不重新执行 |
| 等待到期或遇到验证 | 超时只表示未观察到条件。浏览器保留已命中的瞬时文字、未命中时的 `pending` 或交还结果 | 停在相应步骤。登录、扫码和授权由用户完成，明确继续后重新观察 |
| 取消与操作竞争 | 先关派发入口，唤醒等待、移除观察、排空在途请求并复核资源。区分确认停止、已发生效果和未确认退出 | 迟到事件不能恢复控制。资源停止未确认时不复用其句柄或释放未核实名额 |

- 继续使用现有 Operations、Tool、Job 和制品记录，保持原调用和子步骤的因果顺序、原始授权和去重身份。用当前存储事务接纳决定和派发事实。外部操作不具备数据库回滚语义。批次失败后保留已完成前缀，异常被脚本捕获也不继续执行后缀。
- 电脑操控分开解析 `ok`、`error.code`、`disposition.delivery`、`disposition.retry`、`verification_scope` 和随后观察。`not_delivered` 加 `safe` 仅表示可以重新判断。若目标已满足、用户拒绝或其他证据显示可能已发送，仍不重试。`delivery_uncertain`、`unknown` 及丢失回执不能降级为未执行。浏览器保留 `popupBlocked`、`dialogOpened`、`keyReleaseSkipped`、`linkNavigation`、`released` 等已有事实。
- 浏览器长结果按 `resultRef/offset` 读取不可变内容，正式图片仍按原 Tool 和顺序交付，每次最多四张。桌面树优先选择窗口、区域、深度和紧凑结果，超限明确标出不完整。截图只经正式制品和模型图像通道，预览留在本机。不得将原始进程输出、受保护输入、剪贴板全文或调试连接写入日志。
- 本轮正常结束清理脚本运行环境和原生引用。重开只恢复历史回执和允许保存的制品。浏览器如仍有原页，凭当前任务的新授权和新观察接回。桌面窗口必须重新列举和核实。旧版本和未完成的原操作按原定义解释，未知版本只读保留，不在迁移中补跑。

## 四、浏览器实施细节

### 观察、定位和等待

- 以 [AccessibleDocument](../../apps/service/src/browser-script/accessibility.ts) 为起点，保留文档顺序、底层节点身份、角色、名称、状态、标签关系和帧归属。区分观察范围、输出裁剪与底层读取是否完整。可交互过滤、深度和紧凑模式只改变返回投影，不得把裁掉的同名候选当作不存在。差量绑定原页、文档、筛选参数和基准观察。基准缺失、跨页或参数变化时返回完整快照。
- `tab.getByRole(role,{name})` 保持精确匹配。文字、标签、占位符、替代文字、标题和测试标识使用有界的结构化条件。标签先按 DOM 关联到实际控件，明确选择第几项时在完整结果内从零计数。计数允许多项，单项读取和写入要求唯一。原始 CSS 或 XPath 的等价支持仅在能限定文档、复杂度及目标证明后提供，不接受可执行表达式。
- 直接引用按原节点读取，`getText` 区分可见文字、控件名称和可编辑值。读取可见性要考虑布局和隐藏状态，可见不代表可点击。输入时另核位置、遮挡、禁用和当前焦点。`getBox` 只作为观察，不能换取坐标输入许可。链接只返回获准的地址信息。对敏感字段、截断、值不适用分别给出可判断的结果。
- 扩展 [waitForPageText](../../apps/service/src/browser-script/page-driver.ts) 的订阅、复查和取消逻辑。先建立监听再读，事件到达、静默复查和到期时按同一单调时钟核实。`locator.waitFor` 可在原文档重新查找，`ref` 只代表原节点。等待消失需完整观察。URL 等待绑定同一标签，可跨其导航，支持明确的精确匹配或有限通配，不能把模式当授权。加载等待区分 DOM 就绪、load 和有可验证证据的网络静止。
- 浏览器条件等待沿用可取消的 1–300,000 ms 范围，未提供超时时默认 180,000 ms。内部通道分段只继承剩余期限。匹配时返回当时的观察和命中证据。验证、目标关闭、取消、宿主断开和正常到期分开记录。未命中不能放行排在后面的提交。不得靠刷新、重复点击或让模型轮询来代替等待。

### 输入、页面与制品

- 扩展 [operateElement](../../apps/service/src/browser-script/inputs.ts) 及配套校验。`fill` 替换，`type` 在明确的位置追加，`insertText` 不伪造键盘事件。选择控件先解析真实选项，按值或可见标签区分空值、重复项、禁用项和多选。勾选按目标状态执行，混合态和单选互斥另测。一次动作完成后使此前输入引用失效。
- 双击、滚动、触摸与拖动均在同一页面租约内执行。派发前再核实际视口、命中对象和路径，几何变化时重新观察。按下后导航、弹窗或撤权时保留已发生的事件，只向能证实的原目标收尾。不得向新文档补发释放事件。沿用[输入弹窗协调](../../apps/service/src/browser-script/input-dialog.ts)和原生交还。
- 标签始终使用宿主发出的不透明身份。在 `tab.frame(target)` 下绑定原页、帧和文档，返回顶层沿原标签句柄。帧替换、主文档改变或切页时子引用全部失效。跨来源帧要能单独辨认来源并核实许可，跨进程帧若无法证明归属则返回不支持，禁止搜索全局调试目标。新窗口被阻止时反馈原结果，不能为开窗再次点击。
- 普通视口截图沿现有图像凭证。元素截图先确认裁剪区域，整页截图不得改变用户可见布局或阅读位置，只作证据。比较前核对尺寸、比例、滚动范围和基准来源，报告实际可比区域。两网址比较分别履行导航和授权，任一页面不完整时不给出“完全相同”的结论。
- 上传前同时确认文件身份、可读范围、获准站点和具体输入控件，区分选择文件与发送表单。下载在触发前登记所属页面和本次意图，关联原下载，不按文件名或先后顺序认领。完成并核实内容、大小和目标路径后才保存。PDF 走同一输出约定。只清理本次持有的临时资源，不覆盖已有文件。工作区保存和会话制品沿[通用交付约定](2026-12-31-shell-execution-and-delivery.md)分别结算。

### 浏览器能力表

以[脚本入口](../../packages/agent/src/tools/browser/executor/script-browser.ts)、[宿主校验](../../packages/agent/src/tools/browser/script-api.ts)、[原页驱动](../../apps/service/src/browser-script/page-driver.ts)和[浏览器 Skill](../../packages/agent/assets/skills/browser-use/references/browser-api.md)为准。官方名称省略 `agent_browser_` 前缀。

| 开工分类 | 阶段 | 官方名称 | Kite 当前路径 | 尚缺能力或适用边界 |
| --- | --- | --- | --- | --- |
| 待接入 | 2 | `keyboard_type`、`keyboard_insert_text` | `tab.keyboard.type(text,{delayMs})`、`insertText(text)` | 只处理已核实的普通输入框和选区。逐字输入在原元素上合成按键事件，使用浏览器编辑命令，不具有硬件信任标记。最多 256 字符、总延迟 15 秒。焦点、选区或内容变化即停，不重放已发出的按键。 |
| 待接入 | 3 | `tab_close` | `return await tab.close()` 结束控制并请求关闭 | 仅限本任务显式新建、仍在首次控制的标签。系统确认默认取消，页面可阻止关闭。仅在原页销毁且释放被确认后报告成功。`finish` 仍保留原页。 |
| 待接入 | 3、5 | `tab_keep`、`window_new` | `tab.keep(mode,{timeoutMs})`、`browser.windows.new(url,{label})` | 新窗口仅限本次新建页，经确认移动原视图。关闭窗口交还原页。首次控制的新标签可用 `live`、`frozen` 和 `throttled`。后台独立停放，保活或冻结 100–60000 ms，默认 30 秒。冻结要求真实隐藏且无焦点，后续操作可唤醒。恢复节流不带超时。不能修改共享窗口全局策略。 |
| 待接入 | 4 | `highlight` | `locator.highlight(ms)` | 100–5000 ms，不改变焦点和布局。取消后移除，仅限已核实的控件。 |
| 待接入 | 6 | `flow_list`、`flow_steps`、`flow_save`、`flow_run` | `tab.flows.list/steps/save/run` | 最多 16 个流程，每个最多 12 步。绑定原标签、URL 和导航代次，仅记录定位条件、动作与字段名。写步骤要求 `allowWrite` 并按原动作审核，不跨任务持久化或自动重放。 |
| 待接入 | 6 | `webmcp_list`、`webmcp_invoke`、`webmcp_result`、`webmcp_cancel` | `tab.webMCP.list({tool})` 可按名称过滤。`tabs.new(url,{webMCP:true})` 经确认开启后可用 `invoke(name,input,options)`、`result(handle,ms)`、`cancel(handle,ms)` | 只认首次控制下原站点主文档，声明最多 60 秒，最多八个短文本字段。用户逐次核对，按可能写入处理。待定时保留原句柄，无终态或失去绑定时不能重试。普通标签仅可发现。 |
| 部分支持 | 1、3 | `open`、`tab_new`、`tab_list`、`tab_switch` | `browser.open()`、`browser.tabs.new/list/select/resume`，可指定加载状态和等待时限，新标签可设 `label` 并按别名选取 | 仅列当前任务可见页面。别名不授予控制权。不透传启动参数、个人配置、空白用户标签或调试目标。 |
| 部分支持 | 1 | `back`、`forward` | `tab.back()`、`tab.forward()` 可选 `waitUntil` 和 `timeoutMs` | 仅支持相邻同源历史条目。跨站返回须重新核对站点授权。 |
| 部分支持 | 1 | `read`、`snapshot` | `tab.read({filter,outline,scope})`、`snapshot({scope,depth,delta,includeUrls,maxLinks})` | 过滤可见行及标题。按唯一角色和名称限定范围，链接默认核对前八项，可指定 1–32 项，过滤不合规地址。没有任意 URL 的原文或 Markdown 下载。 |
| 部分支持 | 1 | `find`、`get_text`、`get_attr`、`get_styles` | 角色、文字、标签可选 `exact:false`，支持属性定位和 `first/last/nth/count` | 片段匹配区分大小写。未唯一定位时不能直接操作。可读文字排除编辑值，属性和样式有允许范围。没有任意选择器。 |
| 部分支持 | 1、6 | `get_html`、`get_value` | `getHTML()` 返回过滤后的标签结构，`getValue()` 或 `inputValue()` 分别比较字段的填写或选择结果 | 没有源码或字段原值回传。敏感字段保持不可读。 |
| 部分支持 | 2 | `click`、`dblclick`、`drag` | 单击和双击支持鼠标键及修饰键。原生单选项的普通点击核对所属下拉框与唯一标签。链接可用 `newTab`。拖动可指定步数和时长 | 新标签只打开已核实的同源链接，不触发原页点击处理器。拖动限同一文档、1–24 步及 0–2000 ms，不穿过无关控件。 |
| 部分支持 | 2 | `type`、`press`、`scroll` | `type(text,{clear,delayMs})`、`tab.press(key)`、`tab.keyboard.press(key)` 和控件或页面 `scroll` | 按键限允许集合。普通字段的替换需要明确意图，焦点或选区变化停止。 |
| 部分支持 | 2 | `wait_for_load` | `waitForLoadState` 可等 `load`、`domcontentloaded`、`networkidle` | 仅统计当前受控页已观察到的 HTTP(S) 请求，加载完成后至少安静 500 ms。不能证明业务成功。 |
| 部分支持 | 2、3 | `mouse_move`、`mouse_wheel`、`tap`、`swipe` | `pointer`、`tab.wheel(dx,dy)`、`locator.tap()`、`tab.swipe({imageRef,from,direction,amount})` | 坐标动作限一次性视口截图，手指方向和起终点均须有效。鼠标移动、拖动和滑动支持 1–24 步线性路径和 0–2000 ms 时长，不接受任意脚本轨迹。 |
| 部分支持 | 3 | `frame_switch` | `tab.frames()` 或快照取得同源候选，可向 `tab.frame` 传入候选、`{name}` 或 `{url}`。可继续 `child.frame(...)`，`child.main()` 回顶层 | 最多八层同源，逐层核实原文档、可见区域与命中。支持子控件样式和位置。跨来源与任意选择器未开放。 |
| 部分支持 | 3 | `dialog_status`、`dialog_accept` | `dialogs()` 给出类型和引用。宿主收到普通空提示框时可用 `dialog(ref,"accept",text)` | 当前 Electron 实窗的 `window.prompt()` 报不支持。空提示框应答仅核实宿主协议。含默认值、凭据或验证码的提示框不可填。 |
| 部分支持 | 3 | `screenshot` | 视口、控件、区域、标注、PNG、JPEG、按变化出图和受限整页图 | `ifChanged` 比较本次脚本同文档同区域、同类型的视口、裁剪、整页或标注 PNG。长图仅接受能验证完整绘制的简单静态页，受宽高、像素及体积限制，不滚动拼接。 |
| 部分支持 | 3 | `diff_snapshot`、`diff_screenshot`、`diff_url` | 快照比较可纳入完整链接。网址对比支持等候加载、限定同名子树、深度、紧凑树及同尺寸整页 PNG，可附差异遮罩 | 同一脚本、已核实且完整的观察。不同文档只可由成对网址读取产生比较。差异图不能用于指针。无外部基线和任意输出路径。 |
| 部分支持 | 4 | `upload` | `upload()` 由用户选择文件并确认接收站点 | 一次一个空控件，支持多选时至多四个文件，限 TXT、CSV、JSON、PNG、JPEG、PDF ，合计至多 4 MiB。不接受脚本传入的路径或可复用文件引用。 |
| 部分支持 | 4 | `download`、`wait_for_download`、`pdf` | 直接同源 HTTP(S) 或 Blob 链接、原编号续等和当前页打印 | 不认领普通点击、跳转或其他任务的下载。一次脚本至多一个下载和一个 PDF，各限 4 MiB，不接受任意路径。 |
| 部分支持 | 4、6 | `a11y` | `tab.a11y({scope,rules})` 主文档和子框架可选范围、九种规则或 `names/headings/document/landmarks` 分组，返回命中行与跳过项 | 无完整 axe-core、完整 WCAG 标签体系或多帧合规结论。只在当前有限无障碍树上筛查。 |
| 仅测试夹具 | 4、6 | `console`、`errors`、`vitals` | 隔离测试页可查询和清空本次告警、错误计数，获取首屏绘制、加载与资源计数 | 不回传日志正文，无完整 Web Vitals。 |
| 仅测试夹具 | 6 | `set_viewport`、`set_device`、`set_geo`、`set_offline`、`set_media` | 隔离页提供三种设备预设、有限视口、两处合成位置、离线切换、配色和减少动态效果 | 只作用于本次样例。切换在线状态也不能访问外部网络。 |
| 仅测试夹具 | 6 | `network_route`、`network_requests` | 隔离页按样例请求返回 202 或 404，可按状态过滤、清空请求投影 | 只处理内部探针。不能指定外部目标或脚本。 |
| 仅测试夹具 | 6 | `record_start`、`record_stop` | 隔离页可启停录制，核对样例帧并返回统计 | 帧不作为视频交付，不保存页面像素。 |
| 隔离页待接入 | 6 | `network_request`、`network_unroute`、`set_headers`、`network_har_start`、`network_har_stop` | 隔离页按本次编号查请求、撤销探针规则、设置固定标记头，启停脱敏 HAR | 基础断网和目标约束不能撤销。只在内存生成有限元数据，无用户头、载荷及路径。 |
| 隔离页待接入 | 6 | `trace_start`、`trace_stop`、`profiler_start`、`profiler_stop`、`record_restart` | 独立浏览器追踪、样例页 CPU 采样、录制重启，按本次配对启停 | 只保留统计。重启先终止前次，超时或取消销毁浏览器。无原始轨迹和视频附件。 |
| 隔离页待接入 | 6 | `react_tree`、`react_inspect`、`react_renders_start`、`react_renders_stop`、`react_suspense` | [React 测试页](../../apps/desktop/test/browser-diagnostics-react.fixture.ts)提供组件树、指定组件、提交统计与 Suspense 变化 | 限测试组件主动登记的标识和计数，不读取任意站点组件属性或内部对象。 |
| 安全受限 | 2、3 | `keydown`、`keyup`、`mouse_down`、`mouse_up` | 完整按键、点击和拖动由宿主收尾 | 不跨调用保持按下状态，防止取消或交还后残留输入。 |
| 安全受限 | 5 | `clipboard_read`、`clipboard_write`、`clipboard_copy`、`clipboard_paste` | 不提供系统剪贴板入口 | 站点授权不涵盖系统剪贴板的来源、版本与接收方。 |
| 安全受限 | 6 | `storage_get`、`storage_set`、`storage_clear` | 无模型可用的存储读写入口 | 未授权业务站点的原始键值、修改及清空。隔离测试数据也尚无对应接口。 |
| 安全受限 | 6 | `set_credentials`、`cookies_get`、`cookies_set`、`cookies_set_curl`、`cookies_clear`、`auth_save`、`auth_login`、`auth_list`、`auth_show`、`auth_delete` | 登录、验证及授权由用户完成 | 不向脚本提供凭据、Cookie、账户仓库或登录状态迁移。 |
| 安全受限 | 6 | `state_save`、`state_load`、`state_list`、`state_clear`、`state_show`、`state_clean`、`state_rename`、`profiles` | 原页和用户资料由宿主管理 | 不交付、导入或清理用户浏览器身份与登录资料。 |
| 安全受限 | 6 | `wait_for_function`、`get_cdp_url`、`eval`、`pushstate`、`remove_init_script`、`connect`、`inspect` | 仅执行固定页面操作和结构化等待 | 不提供任意页面脚本、调试连接、DevTools 代理、历史改写或脚本管理。 |
| 宿主管理 | 0、3、7 | `close`、`batch`、`confirm`、`deny`、`tools_profiles` | 任务交还、隔离脚本批次、用户审批和能力发现 | `close` 关闭浏览器会话，不等同关闭标签。脚本不能代替用户确认。 |
| 宿主管理 | 0、7 | `stream_enable`、`stream_disable`、`stream_status`、`session`、`session_list`、`session_id`、`session_info`、`skills_list`、`skills_get`、`skills_path` | 原生预览、会话和 Skill 由 Kite 持有 | 不开放上游预览服务器、外部会话编号或安装目录。 |
| 宿主管理 | 0、7 | `device`、`plugin_add`、`plugin_list`、`plugin_show`、`plugin_run`、`doctor`、`dashboard_start`、`dashboard_stop`、`install`、`upgrade`、`chat` | 平台工具、插件、安装和会话入口另行管理 | `device` 枚举 iOS 设备，与 `set_device` 仿真不同。无等价的外部管理功能不计作已支持。 |
| 主要动作已接入 | 1、2 | `get_url`、`get_title`、`reload`、`get_count`、`get_box`、`is_visible`、`is_enabled`、`is_checked` | 当前页地址、标题、重载、计数、边界和状态 | 按当前授权页与可验证目标读取，缺少属性不能推断为否。 |
| 主要动作已接入 | 2 | `fill`、`hover`、`focus`、`check`、`uncheck`、`select`、`scroll_into_view` | 定位后填写、悬停、聚焦、按目标状态勾选、按值或标签选择和滚入视口 | 限制在允许的普通控件。已满足的勾选请求不再派发。 |
| 主要动作已接入 | 2、3 | `wait_ms`、`wait_for_selector`、`wait_for_text`、`wait_for_url`、`frame_main`、`dialog_dismiss` | 等待时间、元素、文字、网址，返回主文档或取消原弹窗 | 等待不重放输入。返回主文档需重新观察。 |

### 浏览器内部动作核对

锁定源码的 177 个内部动作中，有 86 个名称与去掉前缀的 MCP 名称相同，仍需逐项核实参数。下面给出另外 91 个名称的去向，防止只看 MCP 漏掉行为。这里的名字只用于定位上游源码，不成为 Kite 新的公开调用格式。

| 阶段 | 原生动作 | 归属 |
| --- | --- | --- |
| 1 | `url`、`title`、`count`、`boundingbox`、`getattribute`、`gettext`、`innertext`、`styles`、`ischecked`、`isenabled`、`isvisible` | 读取与状态。内部命令和脚本属性名分别投影，保留可见文字与全部文本的差异。 |
| 1 | `getbyalttext`、`getbylabel`、`getbyplaceholder`、`getbyrole`、`getbytestid`、`getbytext`、`getbytitle`、`nth` | 精确定位和明确序号选择。写动作再经过阶段 2 的校验。 |
| 1、6 | `content`、`innerhtml`、`inputvalue` | 按字段限定读取和敏感信息过滤。 |
| 1–3 | `navigate`、`scrollintoview`、`frame`、`mainframe`、`dialog`、`wait`、`waitforloadstate`、`waitforurl` | 导航、滚动、帧、弹窗与条件等待。 |
| 2、3 | `clear`、`selectall`、`setvalue`、`multiselect`、`inserttext`、`keyboard`、`input_keyboard`、`input_mouse`、`input_touch`、`mouse`、`mousedown`、`mousemove`、`mouseup`、`wheel` | 沿同一输入实现。清空和选择范围先核实编辑目标，真实键鼠动作须成对收尾。 |
| 4、6 | `waitfordownload`、`requests`、`request_detail`、`responsebody`、`har_start`、`har_stop`、`route`、`unroute`、`headers` | 下载归文件交付，请求详情、响应正文和请求改写受阶段 6 的额外范围限制。 |
| 5、6 | `clipboard`、`bringtofront`、`permissions`、`geolocation`、`device_list`、`viewport`、`offline`、`emulatemedia`、`locale`、`timezone`、`user_agent`、`useragent` | 剪贴板、前台变化归交互授权。仿真和权限归隔离环境，不能改变真实系统设置。 |
| 6 | `addinitscript`、`addscript`、`addstyle`、`dispatch`、`evalhandle`、`evaluate`、`expose`、`removeinitscript`、`setcontent`、`waitforfunction`、`cdp_url` | 保留与任意代码、伪造事件和调试接口的差异。固定的内部实现不接受外部脚本。 |
| 6 | `credentials`、`credentials_delete`、`credentials_get`、`credentials_list`、`credentials_set`、`poppy_join` | 凭据操作和通过外部授权程序入会不交给隔离脚本，保持人工登录与明确授权。 |
| 6、7 | `recording_restart`、`recording_start`、`recording_stop`、`screencast_start`、`screencast_stop`、`video_start`、`video_stop`、`launch`、`pause` | 录制按获准的目标与制品处理。浏览器启动、暂停、预览和流由宿主控制。 |

## 五、电脑操控实施细节

### 目标、引用与原生派发

1. **一次调用绑定一个应用。** Windows 继续核对[解析后的应用](../../packages/agent/src/tools/windows-target-identity.ts)、程序文件、激活标识及协议关联。macOS 核对 bundle、进程实例、执行器和辅助功能权限。`launch` 限明确应用，Windows 默认浏览器继续使用[原生网址启动](../../packages/agent/src/tools/windows-browser.ts)。启动请求成功后只复核新取得的实际窗口。
2. **先列举再观察。** `list-windows --app` 得到进程实例和候选窗口，`snapshot --window-id` 确认目标。不能依赖快照中一定有 PID。枚举与观察之间进程、文档或窗口变化则停止。子表面绑定来源窗口，macOS 应用级菜单另绑应用实例，不能冒充文档。应用未运行、没有窗口、多个窗口和窗口不可访问分别表示。
3. **原生引用只在受控调用内有效。** 宿主按 Store、Session、Run、本次执行、应用实例、窗口、表面和最近观察映射 `ref_id`。不接受脚本构造的原生字符串。保留 `windowId/state/name` 兼容形式，名称只能匹配唯一且状态未变的控件。查找返回新快照编号时按新观察处理，`find` 结果没有动作证明时先重新观察，不能按名字补造。
4. **Windows。** 扩展 `windowsView`、`windowsTarget` 及原生派发部分。让 `get/is` 可在同一观察内读取，原生执行前核对当前程序、进程实例和窗口。保留调用私有的 `--session`，显式管理受控状态目录和退出清理。继续保留[内联面板](../../apps/service/native/windows-disclosure.cc)、[计算器回读](../../packages/agent/src/tools/windows-calculator.ts)和[视觉动作](../../packages/agent/src/tools/windows-computer-vision.ts)的限制。
5. **macOS。** 现有 worker 的 `AGENT_DESKTOP_HOME` 来自每个 GUI Job 的临时目录，不能假设下一步仍有上次生成的原生引用。由原 `computer.execute` 调用持有单独的私有引用目录和命名空间，经可信宿主内部参数传给同一调用的受限子 Job。每步仍核对原应用、主执行、目录身份与工作区授权。目录和原生引用不进入模型或命令文本。结束、取消和崩溃后按原执行清理，未经证实不能转交其他调用。目录隔离未验证前保持原窗口与状态模式，禁用新增的跨 Job 引用。
6. **控制输入。** 通过命令专属的封闭参数结构生成官方参数数组，普通文本沿受控输入流传递。先看用户要求的最终状态，再决定是否需要操作。UIA 的 `Toggle` 等能力可由官方 `check/uncheck` 实现幂等语义，不能将其硬编码成 `click`。菜单、展开、右键和焦点可能引起前台变化。遇到官方策略拒绝时停止，不自动改用 `--headed`、其他程序或键鼠模拟。不能借命令行启动配置传入任意工作目录、环境、调试地址或参数。
7. **核实结果。** 每条原生回复匹配命令、程序和预期结构。解析[Windows 错误](../../packages/agent/src/tools/windows-computer-error.ts)及 macOS worker 的原生投递信息，保留原始投递分类和允许公开的核实范围。`AlreadyInState` 按没有新输入处理。回读与预期矛盾时结束本批并说明已送达事实。保留 macOS 工作区纯文本 `open/save` 的磁盘比对，不把窗口文字或按钮回执当作已写盘。

### 等待与平台差异

- 旧 `computer.wait({windowId,text,timeoutMs})` 保留平台回执。[Windows 等待](../../packages/agent/src/tools/windows-computer-wait.ts)命中返回新观察，macOS 返回命中信息后再取快照。新增 `waitFor` 以互斥参数选择元素、文本、窗口、菜单、表面、时间或事件。元素谓词为 `exists/enabled/visible/actionable/value`。`actionable` 要明确动作，`value` 只比较获准的目标，避免回显输入。
- 普通桌面等待沿用 1–15,000 ms，默认 5,000 ms。原生 `wait` 能绑定准确目标、可取消并保留交付分类时优先直接使用。无法符合条件时，事先选择现有的受限只读观察循环。应用刚启动可等该实例出现窗口，已选定窗口不能等待时漂移到后来同名窗口。到期、目标消失、权限失效、停止和原生不可用各有独立结果。
- 沿 [Windows](../../apps/desktop/electron/windows-computer-preview.ts) 和 [macOS](../../apps/desktop/electron/computer-preview.ts) 原通道分开处理本机预览与发给模型的图像。只有获准的单窗口图像能用于视觉动作。Windows 保留 `visual:true`，macOS 分开核对辅助功能与屏幕录制权限。引用绑定任务、应用、窗口、动作和几何，120 秒内一次使用。前台按键不主动激活窗口，不移动系统指针。
- 每个平台按目标控件实际能力选择方法。例如 Windows 系统托管窗口的预览不授予定向输入，macOS 的菜单和文稿处理不能套用 Windows 控件路径。可用的语义动作、需额外权限、平台不支持和临时不可用分别反馈。未经验证的系统或架构不因官方有二进制而自动开放。

### 电脑操控能力表

以[两端脚本方法](../../packages/agent/src/tools/browser/executor/computer-methods.ts)、[Windows 控件](../../packages/agent/src/tools/windows-computer-controls.ts)、[macOS 校验](../../packages/agent/src/jobs/desktop-ax.ts)和[控件 Skill](../../packages/agent/assets/skills/computer-use/controls.md)为准。官方名称省略 `desktop_` 前缀。

| 开工分类 | 阶段 | 官方名称 | Kite 当前路径 | 尚缺能力或适用边界 |
| --- | --- | --- | --- | --- |
| 待接入 | 3 | `triple_click` | macOS 用 `gesture:"tripleClick"` 和 `computer.tripleClick({imageRef,x,y})` | 仅对授权窗口连续投递并逐次核实。缺 macOS 实机证据。Windows 不以三个独立点击冒充三击。 |
| 待接入 | 5 | `maximize`、`restore` | Windows 以 `computer.maximize({windowId,state})` 和 `computer.restore({windowId,state})` 逐次审核 | 最大化要求可核实的非激活样式和正常原位置。还原只从最大化回到正常位置，核实系统状态、原前台和工作区。最小化、全屏窗口的还原以及 macOS 最大化未开放。 |
| 待接入 | 6、7 | `trace_show`、`trace_export` | `computer.traceShow` 和 `traceExport` 可按动作、数量筛选，后者生成 `computer-trace.json` | 限本次脚本最多 32 个受控动作，仅含顺序、动作、结果和可用的送达状态。没有原生全局日志或任意输出路径。 |
| 部分支持 | 1 | `snapshot`、`find` | 两端可按角色、名称、状态、动作、`description/nativeId/text/value` 过滤，可限定根引用、表面、骨架 | 仅核实允许投影，受保护字段不作为查询依据。平台支持的表面不同。不得强制启用辅助功能。 |
| 部分支持 | 2 | `type`、`set_value` | 两端只对已确认空白的普通字段写入，Windows 支持受审 `intervalMs`，同轮表单审批可核实编辑后的窗口差异 | 间隔 1–2000 ms，总延迟不超过 15 秒。已有内容的光标追加或选区替换未开放。 |
| 部分支持 | 2、5 | `focus` | macOS 可经审核聚焦已在前台窗口的控件 | Windows 未开放。上游无头模式可能因前台变化拒绝，不能自动切换物理输入。 |
| 部分支持 | 2、3 | `wait` | 条件等待包含文本、计数、控件、窗口、菜单、表面及窗口关闭。Windows 和 macOS 可等新窗口、焦点变化与表面出现或消失 | macOS 可等普通空字段具备 type。窗口事件限原进程，焦点或表面事件要求观察到变化，计数为零要求完整读取。系统通知不接入。 |
| 部分支持 | 3 | `screenshot` | 授权后通过 `snapshot()` 取得指定窗口图像 | 缺全屏和多显示器截图，不接受任意输出路径。本机预览不是模型可见图片。 |
| 部分支持 | 3 | `double_click`、`right_click`、`drag` | 定向窗口图像手势，两端可设置拖动时长和释放延迟。Windows 还支持标准原生按钮的 `doubleClick({ref})` 和 `rightClick({ref})` | 引用操作须有同脚本最近完整含边界的观察、原生身份和逐次审核。未完全覆盖原生引用双击、右击、引用到引用拖放和目标范围等待。 |
| 部分支持 | 3 | `press`、`mouse_click`、`mouse_wheel` | 允许的快捷键、定向点击或滚动，两端支持双轴滚轮，Windows 可指定 Shift | 双轴合计不超过 2000 单位，分轴派发，中途失败不可重复。无任意组合键、全局坐标和强制投递。 |
| 部分支持 | 3、5 | `launch` | 按指定应用后台启动，Windows 可将获准 URL 交给指定浏览器 | 缺主动激活等启动选项。不透传工作目录、环境、任意参数和调试连接。 |
| 部分支持 | 5 | `list_apps`、`list_displays` | 仅列目标应用实例和目标窗口与显示器的相交区域 | 不枚举无关进程或整机屏幕布局。屏幕外窗口可返回空交集。 |
| 部分支持 | 5 | `move_window`、`resize_window` | 两端在最新完整观察上逐次审核、移动或缩放后台窗口 | 不支持跨屏或越界放置。Windows 已核实单屏几何，多屏不同缩放及 macOS 仍待实机验证。 |
| 部分支持 | 5 | `minimize` | Windows 和 macOS 均有受审的后台窗口最小化路径 | Windows 仅以原生非激活样式的正常后台窗口验证。macOS 尚缺实机回执和前台不变验证。 |
| 部分支持 | 0、1 | `permissions` | 可查询当前系统权限 | 不代用户申请权限。`guide/request` 的行为和可用性随平台变化。 |
| 安全受限 | 2、5 | `clear` | 无清空方法 | 缺可靠的原值校验与防覆盖保护，不清空已有内容。 |
| 安全受限 | 3、5 | `hover`、`mouse_move` | 不移动系统指针 | 上游悬停和全局移动可能干扰用户。只考虑可定向、无前台干扰的实现。 |
| 安全受限 | 5 | `close_app`、`focus_window`、`open_system_surface` | 保留用户对前台、系统界面和退出的控制 | 不允许凭普通应用授权激活其他窗口、打开系统界面、强制退出或放弃未保存修改。 |
| 安全受限 | 5 | `list_notifications`、`dismiss_notification`、`dismiss_all_notifications`、`notification_action` | 不读写系统通知 | 需证明来源和通知身份，防止读取其他应用内容或操作重排后的错误通知。 |
| 安全受限 | 5 | `clipboard_get`、`clipboard_set`、`clipboard_clear` | 无系统剪贴板方法 | 缺精确来源、接收方及写入前版本保证。不自动读取、覆盖或清空。 |
| 上游拒绝 | 3 | `key_down`、`key_up`、`mouse_down`、`mouse_up` | 锁定版无状态调用拒绝分离的按下和释放 | 不纳入待开发动作。只使用有收尾保障的整组按键或手势。 |
| 宿主管理 | 0、7 | `batch`、`skills_list`、`skills_get`、`skills_path`、`session_start`、`session_end`、`session_list`、`session_gc`、`cursor_overlay_enable`、`cursor_overlay_disable` | 由 Kite 的脚本批次、技能、会话、清理和本机预览管理 | 不公开上游原生会话编号、任意光标配置或技能文件路径。 |
| 宿主管理 | 7 | `sandbox_install`、`sandbox_create`、`sandbox_start`、`sandbox_stop`、`sandbox_status`、`sandbox_list`、`sandbox_rm`、`sandbox_exec` | 属于独立环境的安装与生命周期管理 | 不随应用授权开放环境管理和任意命令。 |
| 主要动作已接入 | 0、1 | `status`、`version`、`list_windows`、`list_surfaces` | 访问状态、原生版本、目标应用的窗口和相关表面 | 仍须按实际系统权限及当前应用确认可用性。 |
| 主要动作已接入 | 1 | `get`、`is` | 可读文字、值、标题、边界、角色与状态，并判断六种控件状态 | 只读允许字段。保留不适用和结果为假的区别。 |
| 主要动作已接入 | 2 | `click`、`select`、`toggle`、`check`、`uncheck`、`expand`、`collapse`、`scroll`、`scroll_to` | 按当前控件能力执行语义动作，原生选择与应用结果分别核对 | Windows 实测可出现原生项已选中而应用事件未触发。核查应用结果，不能据此重放动作。 |

## 六、权限与扩展能力

执行前沿用[授权契约](../active/authorization.md)、[统一工具审批](2026-12-30-unified-tool-consent.md)和当前工作区信任。站点或应用首次许可仍由本人决定，三种权限模式均适用。显式打开或导航核协议、主机和端口，普通链接或重定向不签发新站点许可。网页普通操作保留已有规则，不重新增加逐步审批。电脑操控的应用许可与输入、发布、内容损失等动作审核分开。

用户确认新增能力应保留合理的安全边界，诊断和环境模拟只在独立测试页开放且须限定目标、期限并过滤敏感内容。下表列出各项的实施边界。先复用已有的对象授权、明确确认、可信文件通道和制品机制。若当前能力无法表达所需范围，先交付可验证的受限部分，明确未覆盖的动作和原因。需要改变现有产品授权的部分在实施前提出具体差异，不能因本方案确认了技术方向就默认开启。

| 工作项 | 范围、数据和处理方式 | 必须验证的失败与收口 |
| --- | --- | --- |
| 文件、打印和下载 | 文件读取权与发送到具体站点的授权分开。用户选择并确认文件，脚本不接触本机路径和文件字节。接收产物先写私有暂存，按原文件交付约定核实后发布 | 替换文件、同名下载、目标跳转、下载截断、磁盘满和保存冲突。已送达的上传不能因后续失败重发 |
| 窗口和应用管理 | 限定到程序身份、窗口和具体动作。明确请求后才考虑移动、调整大小、还原和退出。读回实际几何或进程状态。不能将全盘枚举作为选窗前提 | 原窗口消失、弹出保存提示、用户改动窗口或前台变化时停止。不得关闭替代窗口、强退或处理未经授权的提示 |
| 剪贴板和跨应用传递 | 读取、写入、清空、复制和粘贴分别建模，明确来源、接收方、内容类型和用户意图。先处理获准的普通文字，其他格式独立核对 | 来源或剪贴板版本变化、受保护内容、接收窗口不明时不发送。不能把读取内容默认写入会话或恢复已被用户改动的剪贴板 |
| 系统界面与通知 | 明确来源应用、可见字段、准确通知和按钮，动作前再比对。批量操作先固定允许处理的对象集，不把新通知纳入原决定 | 顺序重排、通知消失、来源不明、跳到新应用或需要系统同意时停止。不得从通知文字推导权限 |
| 页面检查、性能与录制 | 普通页面只考虑已授权、可过滤的页面局部信息。另行获准的诊断任务按目标、采集类别、时限和制品归属启动。每项长任务保留原 Job 和独立停止结果 | 不把浏览器全局记录当作单页结果。检查取消、页面关闭、隐藏、敏感窗口出现、权限撤销、导出失败和异常退出。先证实原记录已停才重启 |
| 环境模拟与网络调试 | 仅在明确选择的本地测试目标和独立临时分区内评估。按页面和来源限定环境、请求规则、元数据及保留期限。不能复用真实用户的资料或网络会话 | 不支持页面级隔离、目标变化或过滤不完整则不采集。退出时移除本次监听和规则、销毁临时分区，核对普通页面未受影响 |
| 登录和状态管理 | 继续原页人工登录。只向脚本返回完成条件、非敏感状态及需本人处理的原因。[Cookie 导入提案](../../.agents/notes/proposed/feature/2026-10-27-browser-cookie-import.md)仍独立。第三方密钥、浏览器资料和登录状态不经模型或普通文件交付 | 验证中途取消、过期、登录后跳转、无关用户消息或重启均不能触发自动继续。无法保持原授权范围时留给用户 |
| 流程、网页工具与外部集成 | 保存结构化意图时去除活引用、身份材料和上次决定。每次从新的观察开始。网页工具按外部来源核对可用定义和输入，查询、取消仍绑定原调用 | 来源或定义改变、用户拒绝和上次结果未明时不得重跑。安装、升级、外部环境管理和另一个模型循环不由页面或应用授权启动 |

### 两个贯穿验收的例子

**网页筛选。** 打开用户指定的测试页，通过标签选择“地区”，按可见选项选择“华东”。先检查“仅显示有货”的状态，已选中就跳过。提交一次，等原标签出现目标行，保留该行与页面地址并交还。分别替换同名按钮、让目标行短暂出现、弹出对话框、在提交后断开通道。检查页面计数器、卡片顺序、回执与恢复后的原表单，不能用最后一张截图代替过程。

**应用设置。** 在被授权的测试应用中打开两个同名窗口。先让脚本只能拿到候选，再由准确窗口进入指定区域，找到唯一“自动保存”复选框，检查状态，调用 `check` 并重新读取。第二次要求相同状态，累计变化次数仍为一。交换窗口、重启同名进程、在审核期间修改控件、模拟已送达后回执丢失。核对旧动作不落入新窗口，未知效果未被补发。

## 七、阶段和依赖

建议按以下八个阶段交付。每阶段都包含对应的代码、平台差异、原回归补充、技能和手册同步。各阶段列出可独立验证的结果，不另设阶段审批或独立台账。两端可以在相同阶段分别推进，公共的权限、工具声明和 UI 投影按实际依赖串行集成。

| 阶段 | 前置与实施次序 | 可验收的结果 |
| --- | --- | --- |
| 0 固定基线 | 先从既有工具、平台资产、官方帮助和目录核对名称、参数、结果和限制。选用同一批本地网页和原生测试窗口，补齐现有行为断言和成本基线 | 可在两端分别证明当前支持、缺口和拒绝。旧脚本、审批、历史回执及已确认的平台限制有可重跑用例 |
| 1 观察与身份 | 依赖 0。先做参数校验、失效规则、错误与脚本投影，再接浏览器定位、状态和应用控件查询。macOS 先验证引用目录生命周期 | 两个同名目标可消歧，换页换窗、截断、受保护字段和跨任务引用不触发输入。只读需求可一次脚本完成 |
| 2 条件与动作 | 依赖 1。先接等待与取消，再接幂等勾选、填写、选择、滚动和展开。每种写动作同步审核与投递分类 | 两个贯穿示例在正常、已达成、拒绝和未知结果时均符合预期。可追溯输入次数和原生读回 |
| 3 复杂界面 | 依赖 1、2。先做标签、帧、窗口与表面归属，再做弹窗、完整手势、图片、比较和人工继续 | 原标签、前台焦点、截图授权、手动接手和任务卡不回退。窗口变化与旧图输入零误投，键鼠中断无悬挂 |
| 4 文件与页面检查 | 依赖 1–3。先接现有文件选择、输出、制品和接收确认。再提供局部诊断及差异展示 | 上传仅发送选定文件，下载和 PDF 可回查实际内容。诊断不泄露输入和其他页面。取消、保存失败可区分原业务结果 |
| 5 窗口与系统交互 | 依赖 1–3。先核当前平台允许的后台窗口动作，再按上节处理焦点、跨应用、剪贴板、通知等条件项 | 按平台证明支持范围。普通站点或应用许可无法触发整机效果。授权之外的动作保留具体限制 |
| 6 隔离诊断与高级能力 | 依赖 3、4。先验证隔离及退出，再做获准的仿真、诊断、跟踪和流程。涉及新授权的部分与普通功能分开 | 有能力的环境产出限定范围的可验证结果。无隔离或未获授权时没有新增采集、输入或后台残留。逐项说明无法等价的官方行为 |
| 7 集成与交付 | 阶段 0 起持续回归，最后按两张表和内部动作核对。完成跨客户端边界、原生实窗、历史兼容、性能和制品检查 | 已交付项有实际证据。未开放、缺参数、未实测、上游拒绝和已验证的能力分开报告。仍有差距时只声明已验收范围 |

**首批交付内容。** 从阶段 0、1 的同一批控件开始。浏览器先交付 `getByLabel`、`count`、`isVisible/isEnabled/isChecked`，电脑操控先交付 `listWindows`、`find/get/is`。随后以两端的条件等待和 `check/uncheck` 接通阶段 2。这样可以在增加复杂输入之前证明控件选择、权限、实际输入次数与状态验证完整走通。

## 八、验证、兼容与交付

### 按现有测试补充

| 负责范围与回归入口 | 增补的断言 |
| --- | --- |
| [脚本 API](../../packages/agent/test/isolated/browser/script-api.test.ts)、[内部参数](../../packages/agent/test/isolated/browser/page-api.test.ts)、[执行与图像](../../packages/agent/test/isolated/browser/script-execution.test.ts)、[Windows 执行器](../../apps/service/test/isolated/windows-browser-executor.test.ts) | 正常、缺参、多参、越界、宿主拒绝和旧脚本兼容。两端返回一致的文字与可判断状态。脚本捕获失败后零后续输入。分页和重读不启动第二次操作 |
| [页面驱动](../../apps/service/test/isolated/browser-script.test.ts)、[过期目标](../../packages/agent/test/isolated/browser/execute-stale-input.test.ts)、[输入弹窗](../../apps/service/test/isolated/browser-input-dialog.test.ts)、[页面宿主](../../apps/desktop/test/isolated/native-browser-page-host.test.ts) | 同名节点替换、隐藏控件、标签关联、跨帧、混合态、导航竞态、长列表裁剪、等待最后一刻命中、按下后弹窗与撤权。核真实页面事件顺序和外部效果计数 |
| [站点许可](../../apps/service/test/isolated/browser-permission-composition.test.ts)、[会话授权](../../packages/agent/test/isolated/permissions/gui-session.test.ts)、[动作审核](../../apps/service/test/isolated/tool-action-risk.test.ts)、[子任务继承](../../apps/service/test/isolated/child-skill-capability-inheritance.test.ts) | 三种模式、首次批准与拒绝、同源和同应用复用、换端口、换程序、审批期间撤销、清除与冷重开。子任务不能从工具发现、技能或历史取得控制 |
| [Windows 控件](../../packages/agent/test/isolated/tools/windows-computer.test.ts)、[等待](../../packages/agent/test/isolated/tools/windows-computer-wait.test.ts)、[服务](../../apps/service/test/isolated/windows-computer-execute.test.ts)、[图像](../../packages/agent/test/isolated/tools/windows-computer-vision.test.ts) | 多窗口、相同程序的新进程、过期引用、缺失能力、已满足、拒绝与丢失回执。实际窗口核对前台、鼠标和剪贴板未被改变，测试控件实际变化一次 |
| [macOS 受限派发](../../apps/service/test/isolated/desktop-application.test.ts)、[脚本工具](../../packages/agent/test/isolated/tools/computer.test.ts)、[服务](../../apps/service/test/isolated/computer-execute.test.ts) | 同一脚本跨 Job 读取和动作、跨调用与目录替换拒绝、权限撤回、应用退出、弹窗和未保存文稿。检查实际原生进程停止与私有状态清理 |
| [技能加载](../../apps/service/test/isolated/builtin-browser-use.test.ts)、[电脑技能](../../packages/agent/test/isolated/skills/builtin-computer-use.test.ts)、[随包程序](../../apps/service/test/isolated/desktop-runtime.test.ts) | 示例只使用真实可用方法。缺失可执行文件、程序摘要变化或权限缺失时不绕路。普通桌面制品不新增 agent-browser 程序或其后台服务 |
| [网页任务](../../packages/ui/test/desktop-browser-tasks.test.tsx)、[应用任务](../../packages/ui/test/desktop-computer-tasks.test.tsx)、[桌面完整流程](../../apps/desktop/test/isolated/native-browser-unified-flow.test.tsx) | 原动作、所属轮次、实际状态和预览一致。复用原卡，已发送未核实、部分失败、停止及冷历史保持准确，不把一次动作显示两次 |

### 对照实验与实窗验收

1. 以锁定的二进制运行 `--version`、`--help`、各命令的 `--help`。在隔离目录运行 `agent-browser mcp --tools all` 与 `agent-desktop mcp`，使用 `initialize`、`notifications/initialized` 和 `tools/list` 读完所有分页。核对表内名称、参数与嵌套动作。目录变化只触发受影响项复核，不能直接向模型增加能力或自动升级版本。
2. 使用同一初始状态的独立合成页面和窗口分别运行官方与 Kite 路径。比较目标、状态、可见输出、动作次数、权限、时序、超时和恢复，忽略随机引用字符串、进程号和格式差异。不在用户业务页面并行写入或重复提交。覆盖空页面、普通表单、151 个控件、动态替换、嵌套框架、对话框和系统原生控件。对敏感字段用合成标记核对模型输入、历史和日志。
3. 按[现有单工具实窗入口](../../apps/desktop/docs/browser.md#单工具脚本实机验证)，在隔离测试制品运行 `NODE_ENV=production bun apps/desktop/test/native-browser-script-runner.fixture.ts`，Windows 用当前 Shell 对应的环境变量写法。扩展[页面驱动场景](../../apps/desktop/test/native-browser-script-driver.fixture.ts)，分别在 Windows x64 和 macOS 支持架构核原页面、窗口、前台与输入。官方 CLI 和受控替身不能替代配对 Service、真实 Main 与系统权限验证。
4. 观察从用户提交、审批、等待、首次快照、发送输入、页面变化到结果发布的全过程。逐项核对消息因果顺序、闪烁、重复、输入焦点、阅读位置、侧栏和后台预览。中途切会话、交还、人工继续、断开、取消和重启。确认先前输入没有重放、旧预览不会泄露、当前任务仍能继续。普通读取不增加阶段提示，异常和恢复沿[客户端状态规则](../development/subsystems/clients.md#状态反馈规范)。
5. 在已获准的真实模型环境沿[浏览器实机脚本](../../apps/desktop/test/native-browser-script-codex-runner.fixture.ts)和[站点与应用授权场景](../../apps/desktop/test/native-access-live.fixture.ts)比较相同任务。分别记录模型是否选对工具、是否实际触发目标动作、最终结果、模型轮次、输入量和耗时。未派发与产品失败分开。不同平台、运行环境和发布资格分别说明。
6. 复用[原实验条件](../../.agents/notes/proposed/architecture/2026-12-31-browser-desktop-native-apis.md#包体积与运行成本)对比冷启动、热态中位数和第 95 百分位、每步原生进程数、页面往返、内存与资产体积。浏览器对比相同核验步骤，电脑操控统计每次枚举与快照的进程开销。检测到性能变化时区分新增能力、重复查询和通道成本，不以减少权限校验换速度。按[桌面打包](../../apps/desktop/docs/native-release.md)核目标平台文件，完整 Terminal 依赖另计。

### 交付与回退

- 新方法先在隔离测试中按真实入口验证，开发和正式客户端不加入调试开关。功能接入同一批同步 [browser-use](../../packages/agent/assets/skills/browser-use/references/browser-api.md)、[macOS computer-use](../../packages/agent/assets/skills/computer-use/SKILL.md)、[Windows computer-use](../../packages/agent/assets/skills/computer-use/windows.md)与[技能装配](../../packages/agent/src/skills/README.md)。如需修改 Kite 系统提示词、注入逻辑或升级具体工具定义和协议版本，按[仓库授权要求](../../AGENTS.md)另行取得明确准许。此方案不预先变更版本或提示词。
- 兼容性按新旧调用、冻结的工具身份、原授权和历史回执逐项验证。默认不改通用 Loop、公开传输或数据库结构。若现有记录无法表达新的持久事实，先说明读写两侧、冷恢复和旧制品读取方案。回退时先停止新动作准入，排空或保留未知效果，再恢复旧能力集合。不能删除历史、复用新授权、把未知动作交给旧驱动重试。
- 每次实施按实际变更运行受影响测试、`bun run typecheck`、`bun run lint`，涉及执行边界时运行 `bun run check:unified-agent-boundary`。同步手册、[Agent](../../packages/agent/README.md)、[Browser](../../packages/agent/src/tools/browser/README.md)、[Service](../../apps/service/README.md)、[Desktop](../../apps/desktop/docs/browser.md)及变化的授权、恢复、发布契约。按[文档同步规则](../../.agents/skills/document-before-commit/SKILL.md)运行相应检查。
- 阶段完成时在负责文档记录实际交付、证据与未覆盖范围。全部相关能力落实后移除设计标记，归位仍需保留的接口差异和验证证据，按[文档生命周期](../development/documentation.md#当前事实与设计状态)处理本方案与选型 Note。
