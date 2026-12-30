# 统一工具审批

2026-12-30 · **已接入默认审批链路，分平台验收情况见实施结果**。基于当前 Kite 工作树。适用于 Desktop、TUI、CLI 与默认 Service。Web 继续只读。[设计取舍](../../.agents/notes/proposed/architecture/2026-12-30-unified-tool-consent.md)

## 用户看到什么

普通工具确实需要人批时，默认「允许一次」，能安全复用时再提供「允许后续执行」。保留拒绝。卡面显示操作和目标，必要时显示实际风险。菜单不列任务期限、成员、人数、内部 ID 或重复说明。登录、恢复、计划等已有专门确认继续沿用。

「允许后续执行」在这场会话中有效。主 Agent、已有及后来加入的直接子 Agent 均可使用。换轮次或重开同一会话，按现有许可重新核对。新会话和分叉不继承。用户可从现有 TUI 或 CLI 授权目录清除。按本轮约定，Desktop 不增加管理入口。

例子：主 Agent 获准读取一份外部设计稿，后来六名协作者读取同一文件不再询问。编辑它、读旁边的文件或外发内容各自按原策略判断。

## 一份许可，一次匹配

沿用[授权候选](../../packages/agent/src/permission-grants.ts)、[策略交集](../../packages/agent/src/permissions/index.ts)和[现有存储](../../packages/agent/src/storage/sqlite/permission-grants.ts)。工具负责回答“这次操作是否仍在原范围内”。共享层只处理谁可以使用、许可是否有效。直接复用现有会话许可和 [MCP 共享查询](../../packages/agent/src/storage/sqlite/task-read-group.ts)的处理方式，不另建权限中心、缓存表或新协议。

1. 照常判断当前角色、权限模式和工具资格。原来可以直接执行的操作不弹卡。禁止项和必须本人确认的动作保持原规则。自动审核通过不签发用户许可。
2. 需要普通批准时，匹配同一用户、工作区和根会话的有效原许可。命中则执行。未命中时，Service 只提供单次和至多一个已核实的后续范围。客户端只提交原选项 ID。
3. 同一操作并发等待时，先呈现一张卡。选后续后，原决定接纳一次，其他合格请求各自执行并保留回执。选一次只放行当前请求。拒绝按原工作内同一效果处理。取消某个等待者不影响其他请求。合并审批不合并实际操作。
4. 派发前沿用当前版本、撤销和目标复核。范围不符就回到正常判断。已派发但结果未知的操作不自动重做。连接停止后不能凭旧许可重新启动。

## 哪些操作可以复用

| 场景 | 唯一后续范围 |
|---|---|
| 外部文件、图片读取 | 同一真实文件或已批准的图片集合。允许改变读取位置，不能增加文件 |
| 普通文件编辑、写入 | 同一已核实位置的普通更新。沿用冲突和内容损失检查，不附送读取或删除权 |
| 导出、新建工作树 | 沿用已有受限父目录与新建规则。仅当卡面明确显示该目录且执行器能限制范围时提供 |
| Shell | 先只复用同一工作区、同一命令、同一入口和环境。脚本或执行权限变化重新判断。不自动推导命令前缀 |
| 搜索与网页读取 | 普通公开搜索限原服务。读取限同协议、主机和端口。跨来源、敏感内容重新判断 |
| 浏览器与桌面应用 | 核实网站来源或应用后，审批卡只提供「允许访问此网站」或「允许操作此应用」和拒绝。授权在当前会话内有效，切换来源或应用时单独确认。只覆盖原有访问能力。发送、提交、上传等具体行为独立判断 |
| MCP 与插件 | 沿用[已实现范围](2026-12-30-subagent-mcp-permissions.md)。连接和业务分开核对，跨执行者读取要求共同证明与相同输入 |
| 删除、覆盖损失、发布、支付、权限变更、敏感外发或范围不明 | 不提供后续选项。按原规则单次确认、本人办理或拒绝 |

同一工具若只能确定本次目标，就只允许一次。先不做命令相似度、自动学习规则、预算授权或新的管理页面。三档权限模式、沙箱、自动审核和系统提示词保持现状。

## 实施顺序

**第一步，先统一读取。** 从外部文件、图片和网页开始，替换新卡的双人组合与多期限选项。复用现有授权目录和并发答复事务。[Client](../../packages/client/src/approval-options.ts)、[Desktop](../../apps/desktop/src/native-approval.tsx)、[TUI](../../packages/ui/src/tui/approval-panel.tsx) 和 [CLI](../../apps/cli/src/stdio-interactions.ts) 使用同一份可选范围。MCP 作为回归对照。

**第二步，逐项接入其他已有范围。** 从文件更新和准确命令开始，再接浏览器、应用和受限新建。每个工具在自己的规则中判断可复用性。只有目标、权限和步骤已明确的内部 Job 才能消费原决定。未接入工具保持当前行为。

升级后，历史全站许可退出有效目录及执行链路，保留原审批记录。旧网站卡恢复时使用与原请求来源匹配的单站选项及其原 ID。其他旧卡、任务许可、双人授权和工作区规则沿用原范围。已有长期规则保留，普通审批不再签发新的长期规则。升级或回退时遇到无法识别的范围不得扩大使用。

## 实施结果

两步已共用原授权表、策略交集、接纳和派发事务。旧任务、双人及工作区规则仅按原条件使用。单文件写入卡未展示目录授权，后续执行只覆盖准确文件。工作树创建按已展示、可核实的父目录限制。没有更改公共协议版本、用户配置、模型提示或审批层级。

[真实文件与冷重开](../../apps/service/test/isolated/external-file-approval.test.ts)覆盖一次批准后的 100 次读取和读写分离。[父子会话](../../packages/agent/test/isolated/child/bindings.test.ts)覆盖两种首批发起者、十名并发与十名后加入者、单次和拒绝。既有 [Shell 回归](../../apps/service/test/isolated/shell-configuration.test.ts)验证内部 Job 不重问和命令变化。[终端实测](../../apps/cli/test/isolated/tui-permissions-host.test.ts)覆盖授权目录、清除和模式切换。[子任务 PTY](../../tests/tui-system/scenarios/subagent-approval.test.ts)核对单次、拒绝、Esc 和 Ctrl-C。[桌面回归](../../apps/desktop/test/isolated/native-approval-dom.test.tsx)核对新旧菜单与原 ID，macOS [原生窗口](../../apps/desktop/test/native-child-mcp-window.fixture.ts)验证 MCP 授权、拒绝与冷重开。Windows 实机与普通工具的完整原生窗口组合仍需独立验证。

[待办归并](../../packages/client/src/approval-options.ts)保留原始调用记录，网站的打开和导航、同一应用的不同操作按核实范围各自合并。[主子访问回归](../../packages/agent/test/isolated/child/access-consent.test.ts)覆盖并发允许、拒绝、后来加入者与清除后重新询问。读同一文件可改变偏移，其他普通操作还匹配输入。MCP 只合并相同输入、边界与共享证明。单次答复或退出后其余申请可继续处理。[并发拒绝和单条撤销](../../packages/agent/test/isolated/child/mcp-family.test.ts)验证拒绝不再要求第二次点击，撤销另一条许可不影响后加入者。[应用授权](../../apps/service/test/isolated/computer-execute.test.ts)核对 macOS 原生状态操作，父子 Job 复用另由固定适配器验证。

[实际窗口与模型](../../apps/desktop/test/native-access-live.fixture.ts)使用两个临时会话、两个不同端口的回环站点、Calculator 和 TextEdit。新站点和新应用分别确认一次。同来源不同路径、返回原来源以及同一应用的下一次查询复用许可。两名直接子 Agent 分别执行页面读取与应用状态查询，须核对真实访问记录与原授权派生回执，不能只看模型回答。第二个会话独立验证拒绝及新轮重新申请。

2026-12-30 在 macOS arm64 使用 OpenAI Responses、`gpt-6-luna`、中等思考及工作区内修改模式实测。四次页面访问（A → A → B → A）仅询问两次。应用状态查询（Calculator → Calculator → TextEdit）仅询问两次。两个直接子 Agent 分别读取了新页面标题和计算器状态，没有新增用户审批。第二个会话拒绝网站或应用后均未执行对应操作，新任务另行申请并成功。最终一次完整运行共 9 项场景、8 次人工选择，归档输入核实 25 次模型调用。另一次探索中，模型在拒绝后选择停止，未调用工具，没有计为审批复用。验收按原工作核对模型及工具记录。没有实际发起调用的场景标为未覆盖，系统能力不可用单独注明，已经执行的审批与效果不符才计入产品失败。辅助功能状态为 `denied`，只确认状态查询和授权链路，不覆盖窗口输入。三档模式的换站重问以及自动模式下跨站拒绝后停止由[独立 Service 回归](../../apps/service/test/isolated/desktop-browser-authorization-runtime.test.ts)验证。

退出历史全站授权后，使用同一模型及思考档位复验。主轮 22 次模型调用中，8 个场景有完整执行证据。网站拒绝后的新任务未发起工具调用，记录为未覆盖。另用 `--site-recovery` 进行了 4 次模型调用，确认拒绝页面没有访问记录，同来源的新页面在独立授权后仅访问一次。两轮合计覆盖 9 个场景。应用内点击与输入仍受 macOS 辅助功能权限限制。[旧卡恢复](../../apps/desktop/test/isolated/native-access-consent-dom.test.tsx)和[冷重开授权目录](../../packages/agent/test/isolated/storage/permission-grants.test.ts)另用固定数据验证。

## 验收矩阵

| 场景 | 预期 |
|---|---|
| 同站点打开与导航、同应用多次操作 | 只确认一次。跨端口、应用或独立会话分别询问。子任务复用同一来源时不取得父页面控制权 |
| 同一文件读取 100 次，跨轮次和冷重开 | 选择后续后只批准一次，重开不重放 |
| 十名并发、十名后加入，分别从主或子发起 | 一份原许可，主会话与二十名子任务各有回执。只选一次时其他请求仍待判断 |
| 两端同时回答、单个等待者退出、批准后派发前清除 | 不重复签发，不影响独立工作，撤销后未派发调用为零 |
| 换文件、来源、账号、脚本或改成写入 | 原授权不匹配。只读角色不能取得编辑权 |
| 三档权限、独立业务确认与旧卡恢复 | 不新增普通直行审批，不跳过专门确认，旧授权不扩大 |
| Desktop、TUI、CLI、Web | 实窗和终端核焦点、草稿、取消和重开。CLI 无输入保持等待，Web 无授权入口 |

扩展[既有共享授权测试](../../packages/agent/test/isolated/child/mcp-family.test.ts)、[存储回归](../../packages/agent/test/isolated/storage/permission-grants.test.ts)和[客户端校验](../../packages/client/test/isolated/permission-grants.test.ts)。实施时按实际交付同步[工具手册](../handbook/features/tools-and-approvals.md)、[授权契约](../active/authorization.md)和相关模块文档。

产品调研参考 [Codex 的单次与会话决定](https://developers.openai.com/codex/app-server)、[Claude Code 的操作范围](https://code.claude.com/docs/en/permissions)及 [Gemini CLI 的参数匹配](https://geminicli.com/docs/reference/policy-engine/)。跨 Agent 共享范围按 Kite 已确认的需求确定。
