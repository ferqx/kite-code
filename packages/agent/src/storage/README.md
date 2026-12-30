[最终文件归档](../business/output-collection.README.md)在写事务外逐个验证已暂存的字节，验证可以让出执行权。写事务内核对输入边界、活动身份及每个文件的物理身份，原子登记 blob、blob_ref、交付记录和 Run 终态。未关联的物理内容由[维护 GC](../maintenance/gc.ts)按宽限期清理。历史 Shell collector 恢复和 Fork 只读来源沿用原流程。完成事务检查执行根与授权版本，并按本轮已停止的隔离任务修订记录过滤未提交的文件。

# Store 边界

[审批预留](sqlite/shell-review.ts)以实际执行会话为历史边界。无运行标识的 Shell 作业通过绑定的工具取得运行。主会话继续按原查询读取。[同一会话的原始输入](sqlite/shell-review-history.ts)共用问答核验、排序、筛选及摘要。子会话沿已应用的续作和委派执行的前序关系同时回溯，只接受同主体、同上下文中已成功交付的前序。原始委派、排队补充和引导保持委派身份。仅核实过的用户回答按原交付位置入列，同一工作已包含的回答不重复。失效、取消、分支、复制或不完整的交付截断更早记录。只核验执行关系，不拼接父级旧对话。旧预留摘要不匹配时停止。见[跨轮证据测试](../../../../tests/isolated/unified-agent/approval-session.test.ts)。

[0027](migrations/0027-tool-review.sql)扩展既有 `shell_review` 记录。旧行的新增列为空。工具与应用子操作复用[预留、结算及事务复核](sqlite/shell-review.ts)，增加领域、目标指纹、效果及用户证据摘要。派发核执行身份、尝试、策略、上下文和批准绑定，旧写端缺少新分类标志时不能派发。这个标志用于写端兼容性检查。审核记录不能充当模型许可或 Shell 恢复记录。未派发的取消使待审记录失效，已派发仍按原回执恢复。[观察](sqlite/authorization-review.ts)把状态归给实际执行，不另起旧审批命令。

[非 Shell 业务状态核验](sqlite/action-review-history.ts)对已成功派发的结构化 MCP 结果保留未公开短状态的本地相等性依据。只允许[历史投影](../execution/review-history.ts)重新展示本次用户指令或实际回答中已有、且精确相同的安全短值。不外发摘要或未知服务文本，不改变原有查询完整度和对象唯一性证明。状态观察、执行成功与用户授权分别核对。

[MCP 与委派历史](sqlite/action-review-history.ts)复用既有预留与 `context_digest`。发起 Model 的来源集合、执行会话的有效输入、分支和提案前的可见消息共同限定读取范围。早先调用与回执必须能追溯到已核实的本会话运行。缺少有效来源的早期运行不能通过压缩摘要补回授权。按消息序号向前最多读取四页，每页 48 条。分别定位调用与结果相对用户记录的顺序。发起时间未知时只按已知结果排序。正文是否可见与是否入选、能否本地比对分别记录。[同任务取证](sqlite/task-authorization.ts)按 Store、根会话、根工作命令与序号、规范效果及原审批绑定查询已派发记录。直接跟进须从前一可见用户轮核实应用状态、主体、上下文、原始请求摘要、关联运行和完成状态。只有核实后才单列其根命令的同效果计数。一般历史、分叉副本或另一主体的记录不能提供此关联。执行状态、结果版本及关联关系纳入事务摘要，不创建新的持久许可。见[竞争与失效测试](../../test/isolated/storage/task-authorization.test.ts)。发现历史缺口时不采信间接对象证明。核对原始调用、执行结果、作用域与结果版本，在事务外验证归档正文，再于发送、结算和派发前按原绑定复核。通过 `history:` 前缀区分含历史的预留。`history:query:` 标记历史记录中已有独立绑定的查询角色，结合执行代次、已消费的一次性绑定、目录中的定义版本和连接身份使用。远端回执在脱敏前检查原始结构。仅当查询成功、`count` 为 1、`complete` 为真、无截断且必要字段均可保留时，单一结构化对象才能用于补足标识。未识别的分页或嵌套结构不能证明唯一性。同范围失败或不确定的查询会使关联失效。仅留摘要，不另存历史副本，拒绝重试的用户证据不混入助手文本。新运行不会仅凭 MCP 方法名称或只读提示签发查询身份，普通回执可以解释状态，不能自行确立唯一目标。见[跨轮 Service 测试](../../../../apps/service/test/isolated/action-review-history.test.ts)。

[非 Shell 压缩证据](sqlite/review-checkpoint.ts)在[MCP 与委派审核](../permissions/README.md)中恢复。补充读取继续使用同一预留，结算前重新核对上下文，没有新增持久许可。签发请求引用的已采用压缩点必须与当前选择、会话、主体、覆盖区间、存储及原执行一致。沿前序压缩点有限回溯，只取压缩请求实际引用且在该段覆盖范围内的原消息，仍经过有效分支、来源、调用和输出校验。摘要不能恢复权限。压缩点、签发及压缩请求正文、输出修订和本地比较结果参与上下文见证，派发及结算均重新核对。独立正文在事务外读回并核对字节与源序列。未修改表或默认摘要格式。

[主模型输入复用](../execution/review-decision.ts)只对带独立决策摘要的 MCP 和委派审核生效。原始模型 ID、注册正文、已选来源、会话与根任务和公开回复进入预留核验，结算和派发按同一摘要重查。事务内核不可变引用，事务外核实际字节、工具清单和源序列。已采用压缩点只限本会话、本选择、主模型实际引用的先前摘要。子会话只向审核器提供本轮可核实的公开事件，不补入历史压缩摘要。缺失或篡改的必要材料不得派发。原有历史预留和 Shell 预留沿用各自摘要，不增加表或持久化主模型副本。

[0026](migrations/0026-shell-recovery.sql)给运行中的内置 Shell Job 单独保存一次恢复记录，执行 ID 唯一。旧派发、准入审批和进程引用均不改写。[事务](sqlite/shell-review.ts)核对原执行、所有者、权限修订、任务上下文、输出序号及停止事实或项目测试副本超限的未启动证据，保留初次失败、输出分界和第二次启动的独立引用。取消和终结封闭尚未完成的记录。持久化批准不能重建启动能力，冷恢复不会重跑命令。

[0025](migrations/0025-shell-assessment.sql)为单次审批保存分级、范围、授权、禁止标记、原因和建议。核对同意原文后不另存引文。[授权来源](sqlite/shell-authority.ts)核对同一任务、会话链、内置提问执行及用户回执。问题和实际回答分开，未选选项不进入审批材料。审批期间有效输入改变会使旧决定失效。旧转人工记录可读，不能据此启动新进程。

[0023](migrations/0023-shell-review.sql)最初增加危险 Shell Job 的审核记录和旧写端隔离。首次领取先核真实任务与权限，派发同事务核对审核决定、任务输入及原尝试。同一宿主对同一执行的并发准入只领取一次审批，重启遗留的 pending 不重新发起请求。[0024](migrations/0024-shell-review-stop.sql)把派发前取消及失败与未决审核的终止放在同一事务中。

[危险 Shell 历史](sqlite/shell-review-history.ts)只在主会话内追溯早期轮次。在同一存储、用户和上下文选择内，用已经应用的原始用户消息确定轮次和先后。排队的后续输入可以早于原任务的回答入队，因此先按实际消息顺序排轮次，再按轮内命令顺序排指令和回答。异步问答按实际投递位置读取。通过原答复回执、投递命令与用户消息来源核对同一用户、会话和上下文，只展示所选选项或输入的原文，跳过的问题不提供授权。早期记录用游标读取，逐项核实命令摘要并复用[回答校验](sqlite/shell-authority.ts)。不按指令个数截断历史或拒绝同一轮的追加输入。连续相同的用户文本可以合并展示，回答和修正保持原顺序。完整的输入身份和内容摘要进入[审批绑定](sqlite/shell-review.ts)。超长材料筛选后、结算时和派发前重新核对，输入变化使待审或已批准的旧提案失效。见[跨轮回归](../../test/isolated/storage/shell-review-history.test.ts)和[长会话回归](../../test/isolated/storage/shell-review-long-context.test.ts)。

[0022](migrations/0022-retire-model-authorization.sql)在写事务内关闭旧审核命令及回执入口并更新恢复审计的 schema cookie。旧审核写 RPC 仅用于拒绝旧请求。历史读取、已派发操作的真实回执和取消清理仍可用。旧连接不能用旧凭据启动新 Tool 或 Job。见[模式测试](../../test/isolated/storage/trajectory-schema.test.ts)和[兼容性测试](../../test/isolated/execution/authorization-history-compatibility.test.ts)。

普通用户输入与排队输入沿用[共享额度](../../../trajectory/src/input-budget.ts)。规范引用内的原文不占正文和评论的 UTF-8 额度，完整命令仍受传输容量约束。引用内容不改变命令来源或文件权限。

当前未投产版本按用户确认统一为 Store `formatMajor=1`、内部自动审核回执 `version=1`，公开 API 保持 `/v1`。当前 reviewed schema 与新版审批完整合同保持；既有 Tool／Job、Native 私库和备份清单版本不属于本次重编号。Profile 的 `schemaChecksum` 在打开 SQLite 前区分历史同编号旧结构，实际数据库仍完整核 schema/checksum。`0001-baseline` 保持原字节；新增的受支持迁移及只读／写入准入见下节。

[命令读取](sqlite/operations/commands.ts)在 `waitForCommand` 等待尚未启动的根会话扩展操作时核对未知效果。即使原 owner 仍在监督其他工作，受阻操作也返回 `recovery_required`。普通读取保留原 accepted 事实，取消中的命令、已启动执行和有独立证明的输出收集不走该分支。

写入执行输出后，按执行、输出流和起始序号组成的主键取回该段。合并丢失区间时保留原起始序号，结束序号仍表示最新进度。

## 桌面会话读队列

配套桌面的 Runtime 预开主会话只读 WAL 连接。Windows Electron 配套 Service 的主读队列在打开时通过[内部查询](worker/main.ts)判断是否存在未请求删除且未删除的子会话，只返回预热提示，不改变公开元数据。存在子会话时预热子队列，否则在发现子会话层级、子任务列表项、父会话中的子执行或派发工具记录时准备，直接读取也可创建。提示只决定预热时机，不能替代权限、身份与水位校验。其他配套环境仍预开两条队列。两个连接各有独立队列。Windows Electron 配套 Service 在同一只读宿主运行这些队列，其他环境仍各用独立 Worker。会话状态、历史页和变更按已核实的 Session 层级分流。窗口请求按有无子派发选择队列，所属层级、父子关系、派发、消息水位和上下文选择由窗口事务核实。窗口成功后，有界路由缓存保留当前 Store 内不可变的 Session 层级，游标读可直接进入对应只读队列。未识别的 Session 由原 Store 核对，实际读取仍验证原会话和水位。带父会话和准确执行 ID 的子详情来源查询优先进入子会话队列。Windows 配套 Service 子连接已回收且主连接空闲时，只允许这一条带 limit=1 的准确查询直接使用主读连接。查询仍核对原 Store、主体和派发；主连接繁忙时走子队列。窗口事务批量取得可用于公开正文投影的输入解释来源，Runtime 仍核对原命令摘要、会话与 Store 身份以及回执。SQLite 写入、归档登记和执行受理使用配套 Service 的原 Store。两条只读队列在 Service 退出时排空并关闭。 [读队列](../sqlite.ts) · [窗口事务](sqlite/operations.ts)

Windows Electron 配套 Service 的[共享读宿主](worker/read-host.ts)按实例创建。主、子会话和模型历史、估算通过独立 MessagePort 持有各自的准入、队列、租约和只读 WAL 连接。不同连接的扫描可以并行，同一连接在事务结束前不执行下一项。窗口、状态、增量、历史目录、所选上下文和执行事实沿用同一份[查询和投影逻辑](sqlite/read-plan.ts)。[原生驱动](sqlite/node-database.ts)每批首个 sqlite3_step 异步执行，随后在专用读宿主同步取至多 31 行，每行检查取消。短查询、语句准备、事务边界及还原投影仍在宿主执行。目录流式合并相邻 Run，最多返回 256 组。Windows 配套事件宿主的子详情也在此线程上持有独立队列和只读连接。Service 只在连接时转交端口，后续 SQL 请求及回执不经 Service 主循环。另一个端口跟踪宿主存活和租约，异常断开时等待原生回调结算后清理孤立连接。共享线程退出会同时影响这些读端，事件扫描和写入仍各自独立。

关闭单路时先排空请求，释放语句、连接并确认端口分离，最后一个使用者负责终止物理线程。共享宿主失联会影响其全部读端，重建时每路仍核对原 Store，写端独立。查询错误或取消通过原事务的回滚路径结算。[Windows 读取探针](../../test/fixtures/windows-native-readers.mjs)由 Electron 的 Node 模式运行，传入桌面制品中 agent/sqlite.js 路径，覆盖多路比对、取消、空闲重开、宿主失联与关闭。

窗口在同一只读事务核对 Fork 原消息，交付正文展示所需的最小出处和时间事实。超预算的工具只读取展示字段和关联 Model ID，完整内容由准确工具读取。Worker 退出时结算在途请求。只读连接在确认原线程退出、释放原租约并核对 Store 身份后重建，本次读取最多续试一次。写请求失联后沿原持久回执对账。

Windows Electron 的独立事件宿主用[原生事件读取](sqlite/native-events.ts)串行处理水位和事件页。打开时沿用原有引擎、私有路径、格式和 Profile 租约检查。SQLite 在同一只读事务中读取水位和有序事件页，原生异步执行 sqlite3_step，游标和 revision 以十进制文本传递。与 Worker 共用[游标检查、范围过滤和公开事件投影](sqlite/operations/event-page.ts)。队列最多 128 个请求、14 MiB 输入。取消立即释放调用方，排队请求跳过，已提交的原生调用等待回调后清理事务。关闭先排空队列，再关闭数据库并释放租约。回滚失败的连接禁止复用。[Windows 制品探针](../../test/fixtures/windows-native-events.mjs)使用 Electron 的 Node 模式，参数为制品中 agent/sqlite.js 的路径。

主、子模型历史准备各有一条按需创建的逻辑读队列，沿同一可信会话层级路由。Windows Electron 配套 Service 允许主历史、子历史和估算在同一 Store 内复用空闲只读连接。每次实际调用时选择连接；不同用途并发、尚未确认的取消、开关连接及故障清理期间都不会转借忙碌连接。辅助连接连续空闲 60 秒后关闭，下一次访问等待旧连接完成回收并重新核对 Store 身份。共享线程模式下 Service 子会话连接也在空闲 60 秒后关闭；取消仍等待已投递的请求结算。主窗口、事件宿主的子详情、事件扫描和写入连接不按此定时器关闭，其他环境沿用原独立读连接。事件重放、水位检查和子会话状态读取可随客户端断线或宿主关停取消。已投递的任务保留队列槽位至回执或确认退出，关停确认来自读连接实际关闭。 [事件读宿主](../../../../apps/service/src/desktop-event-host.ts) · [读队列隔离回归](../../test/isolated/storage/message-changes.test.ts)

Host 发送队列分别为普通和控制任务保留 128／32 条等待容量及 14／16 MiB。已投递队列保留普通 224 条／14 MiB 与总量 256 条／16 MiB。每次只准入可投递的请求，等待的参数固定，投递前复核 owner 或 lease。窗口与增量取消会移除 Host 侧等待，已投递的读取收到取消后跳过未开始的 SQL。正在运行的事务正常结束，其回执释放队列槽位。计时分别报告 Host 等待、投递至回执以及 Worker 查询时间。 [线程退出回归](../../test/isolated/storage/worker-exit.test.ts) · [消息游标回归](../../test/isolated/storage/message-changes.test.ts)

按 ID 读取单次执行、会话窗口（含延迟回执）与会话状态在同一次读取中从可用的原 Run 配置[提取 MCP 显示信息](sqlite/mcp-display.ts)。新调用从实际代理定义保存名称、标题、配置摘要和版本，投影时同时校验选中来源、配置摘要、版本和名称哈希，首次加载也可显示标题。没有调用标签的历史记录沿用原 Run 工具快照。只给匹配的工具执行附加服务名、工具名与可选应用标识。轻量状态沿用首尾 Run 配置的读取范围。投影不回写执行、修改授权材料或查询远端。

## 当前会话执行根

[桌面存储删除](sqlite/startup-worktree.ts)保留已接纳的首发状态，在原创建记录的 evidence 中以 revision 比对写入删除令牌。预约事务检查注册工作区和[会话执行根占用](sqlite/session-execution-root.ts)，阻止并发登记与执行根切换。仅此管理检查忽略已请求删除且无活动 Run 的会话当前根，仍核对未结束或结果未知的执行与候选根。完成后按同一令牌登记已移除或未知，不改写首发回执和历史根。中断预约由后台扫描交还配套服务核对原 Worker。见[配套服务回归](../../../../apps/service/test/isolated/desktop-startup-worktree.test.ts)。

[工作树创建记录](sqlite/worktree-ownership.ts)对 macOS Shell 只读检查单独核实原 Store、会话和根任务。成功且已派发的创建 Job 在监管结束后记录检出身份摘要。查询须匹配原人工审批、实际派发的批准版本、目标路径和当前登记身份。缺少摘要的旧记录按普通权限处理。此分支不参与受管工作树归属和删除判断。

执行根查询在同一条 SQL 中读取会话所属工作区、默认目录和指定代次记录。缺少记录时只允许使用隐式的零代次，已有记录仍需检查来源和内容。

[桌面首发工作树](sqlite/startup-worktree.ts)由独立的[受支持迁移](migrations/0005-startup-worktrees.sql)保存尝试、目标根、启动意图和终态，Store major 仍为 1。预留事务保存实际 Session、准确尝试和无 Run 的用户消息，目录与公开历史随事务提交即可读取。受理事务核原 Store／主体、候选根与 epoch、取消和会话占用，原子写当前执行根、`run.start` 受理和移交回执。附件绑定按准确尝试核验，原件留在 Artifact Store。候选根移交前纳入删除占用保护。默认工作树目录保存在[当前 Store 的宿主偏好](sqlite/desktop-worktree-settings.ts)，Service 将实际采用的目录随原尝试封存，后续偏好变更只影响新提交。

会话可读资格与首轮执行资格独立。Runtime 启动 Run 时在同一事务接管原消息 ID 和创建时间，并分配新的上下文序号，保证启动前固定的模型上下文上界不会读到该消息。创建失败后，原消息保留原 ID、正文和已核验的附件引用，历史继续可读。它保持无 Run，模型上下文与新 Run 接管均排除该消息。迟到的停止请求保持原失败结果和原因。首轮移交前主动取消会在记录取消的同一事务撤回公开消息、清除正文和附件引用，并通过原消息游标发布移除。失败或取消一经记录，新的发送可立即在同一会话保存独立的消息和 Command，使用新的候选目录。旧记录沿原有的历史可见范围读取。[Store 回归](../../test/isolated/storage/startup-worktree.test.ts)

继续使用原项目时，同一取消事务先固定原尝试及唯一的续发 Command，并保留原消息等待接管。已经移交的记录直接返回原结果。续发单独按来源根准备文件，受理事务校验当前信任、原正文和已准备的文件，再开放普通会话；Run 仍以原消息 ID 写入上下文。清理可先完成或继续在后台运行，均保留已作出的切换决定。确认无法续发时撤回等候消息，开放普通会话供草稿重新发送。[Store 回归](../../test/isolated/storage/startup-worktree.test.ts)

[受支持迁移](migrations/0007-startup-worktree-cancellation-retry.sql)让进入回收的尝试释放会话的首发准备名额，同时保留旧 Command 对原目录和回收的所有权。可绑定的尝试在同一会话中仍保持唯一。占用快照分别保留新旧候选目标，分别核验附件绑定，不随工作树回收删除共享原件。已结算记录退出后台回收，可保存内部资源保留回执。Store major 保持 1。[配套 Service 回收](../../../../apps/service/README.md#会话执行工作树)

[执行根 owner](sqlite/session-execution-root.ts)保留 Session 的逻辑 `workspaceId`、父子关系与共享 Workspace 不变，在私有 `extension_record` 的 `host.session-execution-root`／`scope_kind=host` 保存每个 Session 的 current、历史 epoch、原 Tool preparation 与 activation receipt。普通 Extension 的 session records 无权写该 scope。没有新增表、baseline 修改、迁移或 Store 格式升级；没有记录的旧 Session 只读解释为 Workspace 根、epoch `0`、未钉住的物理身份，读取不写历史或推进游标。

`git.worktree` 的新 `create` 与 `exit` 在 Host 核实实际目录和 Git 关系后准备候选；内部兼容的 `use` 继续走旧控制路径。只有原创建 Journal 持久证明工作树创建成功，且新操作确认自动进入，`create` 才能绑定。无法确认进入时保留原创建结果及文件，不重新执行 Git。prepare 核准确 Store、root owner generation、原 Tool／Model／Run／root work、Core 封存的单 Tool 批次及完整 Model 输出计数、当前 epoch、原请求路径和 dispatch control reads。它既不改 current，也不发布成功。`finishExecution` 在同一事务再次核取消、epoch 和并发前沿，确认原成功结果准确引用候选后，原子发布 current、历史、幂等 receipt、`session.execution_root.changed` 与 Tool 终态。SQL 故障整体回滚；失败、取消和 unknown 不激活。已有原 receipt 不重复推进 epoch；prepared 与 committed 冷读明确区分，准备记录本身不是恢复执行许可。

历史 `desktop.worktree_handoff` 记录不再有写入入口，已绑定的会话执行根与历史代次保持可读。其宿主证明不经公开命令读取或会话导出发出。

`session.execution_root` 是当前 Session 的最终派发 control read，revision 为十进制 epoch；不能借用父或兄弟 Session 的 epoch。切换后缺少证明或旧 epoch 的新派发拒绝。相同 Session 的未结算 Model／Tool 阻止切换；已派发 Job 不迁移，保原执行根和历史身份。Host 在下一 Step 重建能力和目录边界；持久根不代表旧批准自动适用于新目录，实际物理目录校验由 Host 负责。

[工作树子 Job 授权](sqlite/worktree-authorization.ts)从准确原 Model 的 Host 封存 `capabilitySnapshot.shell` 读取该 Step 的实际 cwd，核 Model／Tool／snapshot 的同一执行根、Store 历史 epoch 与 dispatch read。与 Run 原资产比较时只允许 cwd 和其身份摘要随已核根重绑，其他配置、默认根、二进制资产与启动 profile 保持；默认创建路径和内部 worker 的 sourceCwd 继续严格核对。不使用模型 input 替换根，也不以旧 Run 的 cwd 拒绝已经合法切根的后续操作。

[原 Step behavior 读取](sqlite/execution-behavior-manifest.ts)同时供自动审核与 execution-confirmation 使用，不再用 Run 启动时的 `toolBehaviors` 否定后续 Step 合法选定的配置摘要。Store 沿实际 Tool／Job 父边及原 operation 请求定位同 Store／Session／Run／root work 的原成功 Model，取 Core 封存的完整 `toolBehaviorBindings`；显式空数组不可回退，带执行根的新来源缺字段也拒绝。仅没有该字段且没有新执行根元数据的旧 Model 沿原 Run manifest。原 Model／Tool／capabilitySnapshot 的根须一致，历史 epoch 和物理身份仍核验；当前 active 配置或调用者传入的摘要不能替代原事实。

普通输出核准确原 ToolCall 的 id／name／参数；artifact 输出核原 Model 成功结果同事务保存的 `modelToolCalls`（准确数量、唯一 id、name 和参数 digest），不能采用后来 Tool 自述。大 source body 核原注册 envelope，完整字节继续由 Core 原读取路径验证，不在 Worker 事务执行文件 I/O。[Store 反例](../../test/isolated/storage/execution-behavior-manifest.test.ts)覆盖空／畸形 manifest、跨 Model scope、根与 snapshot 漂移、伪造 body／call、Job 原操作边，以及大输出缺清单／重复 id／错误 digest；真实双 Step 与大输出审核、人工确认由[运行回归](../../test/isolated/execution/tool-behavior-review.test.ts)负责。

新 child 从父执行的**派发 epoch**继承根，并以自己的 epoch `0` 开始；已有 child 不随父会话切换。Fork 在原无活动执行的事务中复制源当前有效根为新 Session epoch `0`，不复制候选、activation receipt 或旧执行 authority。`exit` 的目标始终是逻辑 Workspace 的原根，不删除任何工作树、分支或文件。

`listSessionExecutionRoots` 在同一只读事务中检查删除目标。登记项目覆盖默认根，显式选择按目录去重。保留的会话、未终态执行的封存根、准备切换的目标和首发预留都参与占用判断。首发清理只排除本次预留。未发布的候选不能用于执行。未封存根的执行固定读取第 0 版，无法核实执行历史时拒绝。命中后只返回首个重叠路径，无关消息、会话数量和全局游标变化不影响删除。无目标查询用于查看会话根。

新 preparation 与 `session.execution_root.prepared` 事件同事务保存，重复准备不再推进游标。项目登记和新准备与已计划、进行中或结果未知的删除按路径互斥。反向顺序由候选目标占用阻止删除。候选建立后的成功提交不因后来无关 remove 被重复阻塞；失败／取消后预留退出占用快照，unknown 仍保留。此互斥是本 Store 管理动作的准入保护，不声称阻止仓库外进程直接删除目录。

[Store 专项回归](../../test/isolated/storage/session-execution-root.test.ts)在 macOS arm64／Bun 1.4.4 覆盖默认只读根、use／exit 与精确历史、并发幂等完成、终态 SQL 故障回滚、取消和旧 owner、单批次／目标／epoch 校验、旧 Job 不迁移、派发栅栏、冷只读恢复、child／Fork 和完整占用超限拒绝。此为 Store 事务与元数据边界证据，不代替真实 Git、审批、Filesystem／Shell、Native 全过程或其他平台验证。

## Trajectory 事实格式与一次性边界

[明确迁移](migrations/0002-trajectory-facts.sql)为原 `change_event` 新增 nullable `trajectory_fact_json`，为 `storage_meta` 新增 `trajectory_enabled_after_cursor`。写入打开在原初始化事务内从准确 baseline 升级，并以当时的全 Store `last_change_cursor` 一次性封存边界；新库为 0，重开和追加不推进边界，旧事件不补造事实。`formatMajor`、原 `payload_json` 和 Session Log envelope 保持。

[模型正文迁移](migrations/0003-model-body-parts.sql)在 Core 同一 major 下增加按原正文 SHA 和序号登记的物理块。原 `blob` 和 `blob_ref` 提供逻辑身份，分块只是私有存储布局。Worker 在短事务前逐段验证原始字节和实际文件身份，并在提交前复核路径与文件身份。原 schema 继续可只读打开。老正文回收使用独占 Profile 维护入口。 [维护与恢复](../maintenance/README.md#模型请求归档的分批回收)
[连接 owner](sqlite/connection.ts)只在写入模式迁移，未知 schema/checksum 先拒绝。数据库提交后经私有 temporary、fsync 和原子 rename 发布新 Profile checksum；临时文件以可写句柄执行 fsync，兼容 Windows 的落盘要求。中断残留的旧 marker 仍由新程序核准确数据库，旧程序不能将新 schema 当旧格式读取。只读打开准确旧 baseline 不写库或 marker，也不承诺新增事实。

当前格式的 Store 正常打开时仍核对文件所有权、Schema、迁移记录及可读元数据，但不扫描历史外键。写连接从打开时起保持 `PRAGMA foreign_keys=ON`，新写入继续受 SQLite 约束；已有孤儿记录不自动修复、不删除，也不能据此宣称库全量健康。实际发生格式迁移时仍在提交前核验外键；备份和恢复在各自维护边界独立查验物理完整性与外键。参见[普通打开与新写入回归](../../test/isolated/storage/startup-foreign-keys.test.ts)、[迁移回滚回归](../../test/isolated/storage/trajectory-schema.test.ts)和[备份校验回归](../../test/isolated/maintenance/backup.test.ts)。

[格式回归](../../test/isolated/storage/trajectory-schema.test.ts)在 macOS／Bun 1.4.4 验证旧库只读字节保持、超过安全整数的精确格式边界、重开不移动、迁移失败完整回滚及明确资产清单；备份／恢复及 GC 保留范围归[维护 owner](../maintenance/README.md)。

[原事实 owner](../trajectory/README.md)维护 Command／Run 原因、活动取消 phase、Context action／revision、Interaction 决定、Recovery 和 Files 回执材料的准确映射与验证范围。原事件出处和 Run／Execution／Operation／父实体出处分别封存；恢复只改变读取 Store，不能用当前行补写旧事实。原 [flow 回归](../../test/isolated/storage/trajectory-flow.test.ts)从真实事务、原 writer SIGKILL、取消、Interaction 和 child scope 验 Reader；schema／preflight／资产构建与完整材料、备份／恢复／GC 的本轮结果集中记录在该 owner，避免以格式迁移测试代替材料或生命周期资格。

只执行 `0011-startup-foreign-key-indexes` 一步的升级，仍在原写事务内利用覆盖索引核对 `change_event`、`execution` 和 `command` 的对应外键：每组复合键任何一列为 NULL 时按 SQLite 规则跳过，比较以父列为左侧，只有 TEXT 亲和度和索引覆盖符合条件才使用快路径；未知结构仍由 SQLite 原语逐表检查。跨更早版本的数据迁移保留 SQLite 原全库检查。索引构建失败或关联不符时原事务回滚，既有库和旧 profile 标记不被替换；仅携带迁移前有效的恢复校验记录。

### 桌面启动恢复候选

[候选查询](sqlite/operations/dispatch.ts)按会话查待处理命令、按候选核对创建证据，避免 SQLite 只按 Store 前缀遍历已结算命令历史。继续使用已有命令索引，不增加迁移。活动 Run、恢复检查点、普通排队输入、子会话归档及启动工作树的准入条件、排序和分页语义不变；查询不写入、不接管会话，运行时仍按原所有权和取消规则恢复。参见[候选分页与工作树](../../test/isolated/storage/startup-worktree.test.ts)、[进程崩溃恢复](../../test/isolated/recovery/run-resume-group-runtime.test.ts)和[待归档输出恢复](../../test/isolated/execution/output-collection.test.ts)。

[Native 侧栏目录](sqlite/directory.ts)按选定 Workspace 和主体先排候选 ID，再只为当前页投影完整活动和工作树事实；已固定或已归组的会话可按 ID 读取，仍使用原主体和发布条件。默认登记序号目录不变；近期分页的位置只在原快照内有效，不能用作全局删除证明或执行授权。[混合工作区与分页回归](../../test/isolated/storage/recent-workspace-directory.test.ts)覆盖活动顺序、跨主体排除、精确读取及快照失效。

## 生产精简模式

[Service](../../../../apps/service/src/evaluation-profile.ts)只为正式配对桌面的日用库同时启用 leanHistory 和 compactDesktopHistory。前者跳过轨迹写入，后者继续复用命令、执行及子任务正文。每次提交保留 change_event 的顺序、作用域、对象和必要的通知载荷。消息和分支保留原始时间，交互、审批决定、用户停止及恢复保留必要元数据。业务状态与检查点保留在原表，继续由它们支持展示、取消和恢复。通知游标仍用于重连和执行关系核实，不按时间清理。精简事件没有历史证据，不能用最新状态回填。详见[合成对照](../../test/isolated/storage/evaluation-history.test.ts)及[审批回归](../../test/isolated/execution/authorization-check/compact-input-history.test.ts)。

### 正式桌面审批过程存储

[0012](migrations/0012-approval-input-archive.sql)只添加私有归档结构，兼容读取历史内联材料；启动不会自动重写任何事件。只有明确执行[离线压缩维护](../maintenance/README.md#已完成审批输入的无损归档)时，已成功审批的重复输入才移到压缩区。普通会话展示、订阅、最终结果与证据身份不改。

此前仅启用 `compactDesktopHistory` 的写入路径仍可读取和测试。新写入的 `authorization.check.partial` 不重复保存已在派发事件封存的 `model_input` 绑定；事件游标、实时订阅、原部分输出、最近可恢复执行记录、最终回执和证据不变。没有伪造指向其他事件的证据引用，开发桌面、终端与独立 Service 仍保持原详细写入，既有记录、会话和 SQLite 启动校验不改。参见[原 Store 回归](../../test/isolated/execution/authorization-check/compact-input-history.test.ts)：核两种写入、进行中进度与证据、最终回执，跨不同保留策略冷重开仍读原事件与材料。

## 回复完成与原工具未知

[finishRun](sqlite/operations.ts)允许准确Run中已保存的Tool `outcome_unknown` 随解释性回复完成；它不改原Execution、结果、修订或效果状态。准确Run中仍planned／dispatching／running的执行，以及Model／Job unknown，仍阻止completed。独立nested Job按原run_id、资源owner及监督合同归属，不能把其他Run或已结束的业务unknown当成新全局fence，也不能因回复完成释放仍活Job的permit／binding。

原Tool终态与配对消息必须先提交，无法持久保存时不向下一模型制造结果。[Loop／SQLite回归](../../test/isolated/execution/loop-tool-results.test.ts)核异常、拒绝、未知的准确配对和解释完成、未知后继零效果、真实存储终态拒绝及用户取消；当前执行和恢复的完整边界归[Agent owner](../../README.md#同一-step-的并行工具批次)。没有新增表或格式版本。

`setRunResultWait`复用原waiting_results_json：nested Job沿有界实际Tool父链核原Run／Store／Session／root work、原command namespace、selection及已登记不可变记录revision。自定义完成条件可以等待已终态receipt的正式接纳，不能把Job终态当作已消费；相同等待目标不产生重复事件，取消／变化沿原检查点处理。此接缝不依赖业务kind获得权限，不恢复已退役Task的operation_result自动消费。受控[结果要求回归](../../test/isolated/storage/condition-result-wait.test.ts)核准确终态等待及错误父链／work／selection／revision零事件；Browser的实际相关通知与不可重放范围归[Browser owner](../tools/browser/README.md#异步人工交接候选未发布)。

## 有界视图中的首次 Run

`getView` 在同一只读事务返回该 Session 最早 Run、最近200项 Run 与活动 Run 的去重并集，按原 rowid 排序。首项因此保持实际首次运行，不能以时间戳、最近记录或当前配置替代；超过200轮后仍可据其封存配置核会话协议。没有新表、写入或累计历史物化，当前 Run、旧活动 Execution 与原消息读取范围保持。[公开 Service／Client／Desktop 回归](../../../../tests/isolated/unified-agent/active-view.test.ts)覆盖205轮后的首 Run、活动 Run、旧 Job、准确原 Command、去重和读取零变更。

[首 Run 窄读](sqlite/session-first-run.ts)的 readFirstSessionRun 用单只读事务核当前 Store／Session 并返回 snapshotCursor 与原 rowid 首 Run，不物化消息／执行全集。恢复 Run 的 originStoreId 可不同于当前 Store，不能加同源假设。Service 协议检查已沿该端口，原配置／digest／processing wrapper 的严格解析保持；无 HTTP DTO、表或版本升级。[真实 Store 回归](../../test/isolated/storage/session-first-run.test.ts)核空记录、反序时间戳、恢复来源、错误 Store／Session、冷 readonly 和零事件；协议与耗时证据归[Service owner](../../../../apps/service/README.md#生命周期性能测量)。

## 消息历史变更读取

配套桌面将消息窗口和事件扫描与模型历史、用量估算隔离，辅助队列按[桌面会话读队列](#桌面会话读队列)复用空闲连接。端口收到已准入的模型内联正文时，唯一 writer 在原事务核对执行、owner、Run 活动和取消状态，并校验同一正文的已提交前缀。事件通知在事务确认后发出，读者以持久游标和 SQLite 事实决定进度。 [写入与唤醒](worker/main.ts) · [通道装配](../sqlite.ts)

Windows 配套 Run 的终态事务同时保存原 Model、选择、序号和事件水位。后台用这些凭据取得选中历史，固定较早轮次的累计计量，原版本不可复原时继续返回估算不可用。估算准备和读者取消都不会挡住终态。模型上下文页可在读取快照中同批投影有限执行事实。模型与估算在各自的只读队列按原主体和执行查登记的分块候选和文件引用，并在文件读取时验证完整链。 [持久凭据迁移](migrations/0009-pending-turn-context.sql) · [终态估算](sqlite/turn-context-estimates.ts) · [分块索引](sqlite/model-output.ts)

模型以思考开始、消息仍在流式输出时，公开消息可携带 `inlineReasoningBytes`。SQLite 在读取该内联记录时从已保存的思考前缀计算 UTF-8 字节数，无需迁移旧记录。思考正文仍通过原模型执行的输出读取。带产物引用的消息使用既有的 `outputBody.reasoningBytes` 公开投影。[内联思考回归](../../test/isolated/model-output/live-reasoning.test.ts)

[listMessageChanges](port.ts)由Worker在单个只读事务调用[持久变更读取](sqlite/message-changes.ts)。它固定原Store、Session和`(afterCursor,upperCursor]`，每批最多扫描200个全局`change_event`；`Message.seq`只负责候选分页和历史位置，不能作为内容版本。普通`message.updated`按原ID定位消息，同一序号的partial会返回新正文。公开变更可附带持久日志中的同一条消息更新时间，客户端可用它更新已知会话的目录顺序；全局非正文事件保守重投影具有展示依赖的原用户消息、解释/压缩Model消息及result_ref来源，覆盖原输入接管、外来名称、压缩结果与虚拟子结果的变化。候选按seq分页，公开可见消息复用原[结果展示证明](sqlite/agent-result-display.ts)，不可见候选返回`removedIds`；批次空页仍沿准确`nextCursor`前进。

首个候选页可取得同事务Session.nextSeq，后续固定`upperSeq`；它约束读取位置而非承诺可变正文快照，当前正文可领先事件上界，后续事件按原ID重放仍幂等。Runtime继续执行原公开普通输入/Agent邮件投影，Service继续生成原回应元数据。游标ahead、Store错配拒绝；低于replayFloor或范围含历史回收事件返回`cursor_expired`，由客户端建立完整基线，不能用缓存冒充覆盖。没有新增数据表、业务事件或写authority。元数据路径会重读可能受影响的依赖候选，可能仍较大；普通流式快路径不重传稳定历史。

[真实Store回归](../../test/isolated/storage/message-changes.test.ts)核5001条后同seq更新、重放、新reader、依赖分页、无可见行的全局事件及失效；[输入接管](../../test/isolated/storage/human-work-control.test.ts)核旧处理记录在业务消息保存后沿增量取得准确替换证明。桌面基线、原子合并与恢复归[Native owner](../../../../apps/desktop/README.md)。

桌面会话页在同一只读事务内核对选定上下文与消息上界。该事务查询不超过页容量加一的公共消息位置，以确定确有更早记录。只物化本页正文，按页内原来源 ID 批量读取 Run、Tool、Model 创建批次和已结算计划审阅。子详情还核对该派发记录、子会话、父会话和根工作区的关系。完整工具收据超限时只带可核实的身份和状态，详细内容沿原消息或执行读取。页内事实对应返回的 Store 快照游标。分页互不持锁，完整覆盖依旧由持久变更读取保证。[Store 入口](port.ts)

全库扫描只投影游标、事件类型、会话和对象身份。另一会话的正文更新可以推进当前会话的覆盖游标，在这一批没有当前会话正文或展示依赖变更时立即返回空候选页。旧游标、历史回收和依赖变化仍沿同一读取规则核对。

## 消息首次记录时间

`MessageRecord.createdAt` 是可选的首次发布毫秒时间，由 [appendMessage](sqlite/operations.ts)在原消息事务内写入 `source_json` 和初始 `message_part`；调用者的同名值不能覆盖新记录时间。Model 流式追加与最终正文接管保留原字段，Fork 原样复制来源 JSON，冷重开沿原记录读取；不增加 DDL、迁移、格式版本或读取写入副作用。

缺少该字段的旧历史在一页内批量查最早 `message.updated`，只有 replay floor 仍为0、第一条事件带原 `kite.session-log` v1 `occurredAt` 时才提供时间；日志已裁剪、原事件未带时间或无法核实时保持缺失，不使用较晚更新、Run 时间或查询时钟代替；可选时间日志的 JSON 损坏也只使时间缺省，不能阻断原消息、View 或已核实出处读取，原正文与权限证明仍按原规则校验。该读取与 replay floor 的核对位于同一 SQL 快照；普通消息与子结果混排的 `readPublicMessages` 也先批量调用 `messageRecords`，保留普通历史消息的原时间补齐规则。Fork 来源读取沿原已核实原行补出时间。[输入与消息回归](../../test/isolated/storage/inputs.test.ts)覆盖首次记录、增量与完成、冷读、旧日志和裁剪边界；元数据不进入模型正文或执行授权。

2026-10-23，Windows x64／Bun1.4.3：输入整文件18项通过，增加旧元数据缺失断言后消息时间专项1项／10断言通过，Agent typecheck 与边界检查通过。[Fork record](../../test/isolated/storage/fork-record-sources.test.ts)完整文件18项通过的既有结果继续适用，本轮未改动其源码、夹具或依赖。

同日以 `a481f3a78` 加当前工作树执行 `bun test ./packages/agent/test/isolated/storage/fork-readonly-sources.test.ts`，沙箱外完整文件22项／381断言通过；`bun test ./packages/agent/test/isolated/storage/session-logs.test.ts` 完整文件7项／136断言通过，Agent typecheck 再次通过。旧回执断言改为原 Command 的准确来源与 root-work 身份，仍验证漂移拒绝、真实 Fork 和冷读零写入。日志夹具先验证跨主体输入拒绝且零写入，再对合法捕获的 Model 注入主体漂移并核对导航撤销；物理损坏夹具复用既有 `rewriteArtifact`，在 Windows 临时取得真实文件 ACL 写权限并恢复只读。原4项失败均已修复，生产授权、来源与文件权限合同未改。

## 待消费输入的撤回与排序

[pending-input-queue.ts](sqlite/pending-input-queue.ts)在原根 Session／Store／subject 内读取和变更尚未消费的输入。`getPendingInputQueue` 返回原完整 Command request、独立顺序游标 `orders`、`revision` 和快照水位；首 revision 固定后续分页，变化报 `input_queue_changed`。普通 steer／follow-up 包含空正文附件输入，均可撤回或重排；`result.include` 保留原固定槽。`input.withdraw` 原子标记准确目标 `withdrawn_before_apply` 并保存独立 applied／`input_withdrawn` 回执，已消费竞争返回 `input_already_consumed`，不进入 Run／Execution 取消链。`input.reorder` 必须提交完整当前可移动 ID 集合，保留原请求、附件、request digest 和不可变 Command.seq。

[当前基线](migrations/0001-baseline.sql)为原 `command` 增加独立 `pending_order`，顺序读取使用 `COALESCE(pending_order,seq),seq`。事务内队列 revision 结合原成员／顺序／digest 与每 Session 单调变更计数；新增、消费、撤回、删除和重排都推进计数，A→B→A 不恢复旧观察资格。重排只置换普通输入占用的槽，固定 `result.include` 位置、事件和历史 seq 保持。重复原 operation ID 返回原回执，原 ID 换内容冲突，写入故障整项回滚。

[operations](sqlite/operations.ts)、[输入事务](sqlite/inputs/README.md)和 Runtime checkpoint 共用实际 pending 顺序，最终应用／派发再核当前顺序，不能只改变 UI 后继续按旧 seq 消费。Worker 构建闭包纳入该迁移；历史、导出与 Fork 原 seq 语义保持。[真实 Store 回归](../../test/isolated/storage/inputs.test.ts)覆盖重排后的 steer 与 follow-up 实际消费、撤回／消费及重排／消费竞争、防 ABA、错误成员和作用域、故障回滚、冷重开，以及图片／文件 only 的原元数据保真。跨包接口归 [Service](../../../../apps/service/README.md#待消费输入队列协议)，尚在解释或未决的人类原输入不进入该窄队列；决定后尚未消费的业务输入仍可排序和撤回。已提交的异步问答由 Run owner 读取并投递，不是普通排队草稿，不能通过公开队列读取、撤回或重排。撤回在同一事务沿原决定关联结算公开 Command 与人类输入 applicationState，不改变已保存的工作选择，不取消活动 Run／Execution。

## 用户图片引用

旧普通文件的 `files` 名称／URI 仍只是路径数据，不授予文件访问。新上传另外携带完整 Artifact 引用，由[输入文件登记](sqlite/input-file-imports.ts)和[当前基线](migrations/0001-baseline.sql)保存稳定导入身份、原主体／会话、名称、原引用与 prepared／bound／released 状态。start、steer 和 follow-up 在原输入事务核全部引用元数据并绑定准确 Command；绑定与释放竞争串行，释放不能撤销已接受输入。释放记录保留原引用，历史 GC 证明无依赖后才收集，不用草稿 TTL 删除已接受消息的唯一原件。`MessageRecord.content` 始终保留原文，模型端可读路径由 Runtime 按当前 Profile 与原引用投影，旧历史不会自动迁移。

用户输入的 `images` 在原消息 source JSON 保存名称和完整、不可变的 session Artifact 引用；[输入受理](sqlite/input-operations.ts)在原事务调用[引用核验](sqlite/artifact-operations.ts)比对 Store、Session、subject、scope 和全部原元数据。图片正文由既有 Artifact owner 保存，不新增 SQL 表或迁移。Fork 保留原来源链，离线 GC 继续依据原消息／会话关系保留被存活分支依赖的源会话；Runtime 按原出处完整读回图片，不能借当前会话重新声明原发布权。测试与语义见 [Agent](../../README.md#用户图片输入)。

## Session 标题写入

2026-11-10，旧reader兼容性补验：未修改HEAD `4a527742c` 的readonly Store实际打开本任务已关闭的隔离Native Profile，成功读取7个新格式attempt及其原Session／Run／Execution；原数据库SHA256、Command／Execution数量和change cursor逐项保持，未运行Runtime或提交业务。这只证明该原格式下的旧只读投影可读，不授予旧Runtime接管活动新Job或直接降级写入的资格；未知执行和原owner恢复约束保持。本机原始证据已缺失。

[消息写入](sqlite/operations.ts)不隐式改名。默认[命名扩展](../business/session-title/index.ts)已消费[专用 fallback 事务](sqlite/session-title-operations.ts)：核当前 Store／根 Session／主体、准确首输入摘要、空历史／无 Run／无手动命名／旧 marker，原子写 fallback、稳定 session.rename 收据和私有 automatic-title-attempt 版本1。自动 fallback／发布不推进 controlRevision；公共 rename 保持原 CAS／递增，两个入口不能复用对方 namespace 的同 ID 收据。旧 marker 和恢复到其他 Store 的记录不被重新接纳。

[资格证明](sqlite/session-title-proof.ts)仅认可准确 beforeRun fallback Action 下由稳定 namespace／operation key 登记的 detached Job，绑定固定原首 Run。异步 factory 和事务共用[来源解析](../business/session-title/source.ts)。发布核原 Run 正式成功、准确内部 Model 完整收据／bounded 正文、原 record CAS、无手动覆盖／删除／取消；标题、稳定收据和 published record 同事务提交。关闭／发布共用终结性 CAS；同名 ABA 不冒充无手动改名，旧收据重查不覆盖后来标题。

2026-11-10 Windows真实私有Profile备份／恢复补验包含待发布和已发布两种记录：[发布整文件](../../test/isolated/storage/session-title-publication.test.ts)24项／144断言通过。替换Store保原标题、完整私有record、已提交原收据及Run／Execution的旧origin；旧owner先由物理门禁拒绝，新owner下的旧Store及改填新Store的旧来源分别拒绝，且不推进cursor、不重写标题或record。记录保留不构成新Store的自动发布资格。原先预期先报Store错误的断言已按实际前置owner门禁修正，三层边界均单独验证。

同日以独立依赖的HEAD `4a527742c` Store按只读模式打开已关闭的隔离Native Profile，实际读出新私有record、runless detached命名Job及`internal_metadata`终态、4个已完成Run与11条原消息，Store身份及cursor755均不变。通用旧Store reader可读这些原事实，旧业务解释器的`automatic-title` key仍按原规则，不消费新key。只证明读取兼容，不授予旧Runtime调度、继续新命名或直接降级执行资格；不能从数据库与公开版本未变推导这些资格。本机原始证据已缺失。

[效果域](sqlite/session-title-scope.ts)核完整来源，不以定义名／detached／runless／自报 purpose 授予豁免。准确 Job 的[终态投递](sqlite/job-operations.ts)为 suppressed／internal_metadata，不入业务邮箱；派发前明确拒绝的原 Job 同事务关闭资格。[owner 门禁](sqlite/owner-dispatch.ts)只忽略已关闭／发布的准确命名 Job／Model，普通未知仍阻断；按50项有界分页检查候选，普通未知仍阻断；准确输出collector在取得物理owner后按其独立来源恢复。冷 acquire 在 frontend 取得物理根锁排除旧 supervisor 后关闭准确遗留资格，普通恢复门禁失败会回滚闭合；原 running／unknown 不改写，不重发 Provider。主 Run [恢复检查](sqlite/run-resume-operations.ts)不把准确独立命名纳入主 checkpoint。显式 resume 提交在持有准确物理恢复锁并核验原配置／checkpoint 后，同事务关闭失主命名资格，保留原输入截取 fallback 和原执行事实；提交失败不留下半闭合。恢复完成后可正常释放 owner，无需关闭整个 Store 才允许其他 Runtime 接管。

2026-11-09，Windows x64／Bun1.4.4，4a527742c 加当前工作树，完整[发布](../../test/isolated/storage/session-title-publication.test.ts)、[首 Run](../../test/isolated/storage/session-first-run.test.ts)和[Worker 错误](../../test/isolated/storage/worker-errors.test.ts)组合27项／142断言通过。含原成功 Run、完整 Model、ABA、控制变化、删除、CAS／跨 Worker、半提交回滚、来源反例、丢回复原只读收据及冷 readonly、共享核验失败不关闭、冷失主闭合与附着伪装保留恢复门槛、错误属性不伪造原请求结束。原 fallback／历史兼容／owner 交接46项的既有证据保留；此后这些 producer 与格式规则未改。完整 Runtime 证据归[Agent owner](../../README.md#入口与职责)，不能代替实际故障组合或客户端全过程。Artifact 链与32KiB界保持，原受限环境 continuation 间歇失败也不被宿主通过覆盖。取舍见[独立命名决定](../../../../.agents/notes/implemented/architecture/2026-11-09-detached-session-title-metadata.md)。

[只读发布核验](sqlite/session-title-publication.ts)的 readAutomaticSessionTitlePublication 在同一只读事务核原 Job、首 Run、完整 Model／候选和私有发布 namespace／稳定收据；冷 readonly 同样可读，不借 owner 发起新写入。Runtime 发布协调始终只调用一次原发布：已有收据按原结果结算；Worker 确认原请求已结束且准确约束／CAS失败、核验仍 pending 时才关闭；原调用仍可能提交则沿原事实唤醒继续查，查空不证明未提交。原请求结束证据由 Worker 的 assertRequestSettled 后以私有错误 WeakSet／封闭传输字段交接，不信任异常自报属性，不标记仍在写锁等待的原请求。owner／共享完整性／不可可靠读取仍失败关闭。新版只读方法使用 query 类别，不靠控制优先级伪造读取收益。

### 首条输入撤回后的冷接管

首条输入应用前，目录仍隐藏该 Session。[首条准入](sqlite/input-operations.ts)只允许原 Store、主体与真实 owner 登记准确的 `beforeRun` Action，使用原命令和扩展导出的稳定 Command ID。已登记的 Action 与原输入分别持久化。接管时若原输入已撤回，通用 [Runtime 泵](../runtime.ts)当前仍可取得此前已受理、尚未执行的 Action。

2026-11-30 本机 macOS 的 Bun 1.4.4 探针实际终止了刚提交首条命令和标题 Action 的原进程，彼时两个命令均为 accepted，执行记录为空。同 ID 重试后，在新 owner 准入前取得原取消回执。随后仍落下 `builtin.session-title/fallback` 与 `builtin.session-title/generate` 两个内部 Job。[命名协调](../business/session-title/operation.ts)检查原输入取消与 Run 激活，发布标记以 `source_not_activated` 关闭，原 fallback 保留。目录仍为空，主模型、标题模型和标题配置解析均为零。原结果为 `dist/acceptance/macos-desktop-test-contracts.KUuI8yVc/first-input-title-cold-cancel-audit.log`。正常首条命名和原主体／owner 准入由 [Service 回归](../../../../apps/service/test/isolated/session-title.test.ts)与[目录回归](../../test/isolated/storage/directory-owner-observation.test.ts)覆盖。

## 恢复后的只读 Interaction

[Interaction owner](sqlite/interactions/README.md)区分当前原卡观察与明确 `origin:'all'` 的历史读取。当前 Store 仍是准入身份，实际保存的恢复记录保原 origin／来源与 presentation 关系，不隐式查 Fork／Include 祖先；默认查询、回答、决定接纳和派发继续要求当前出处。完整附件沿既有 Artifact 原引用校验，不建立回答 proof。SQL baseline 和维护格式不变；真实公共恢复与 Native 的分别验证范围见 [HTTP／Client 回归](../../../../tests/isolated/unified-agent/client-interactions.test.ts)和 [Native owner](../../../../apps/desktop/docs/session-controls.md#原交互记录只读历史)。

## 业务信息与单次执行确认

[Interaction 事务](sqlite/interactions/README.md)保存请求时的完整信息权限 stamp，接纳时逐字核原证据，同时独立以当前 `controlReads` 做 CAS；原 stamp 不作为跨人类等待的当前权限相等键。当前读集竞争使用专门错误，只有它可由 Core 有界重新观察；原身份、来源、必要 refs、版本、取消和 owner 校验继续拒绝漂移。信息接纳不写工具授权 binding，计划批准不成为后续工具 grant。

准确 owner 单次执行确认使用原 approval Interaction 和封存 binding；最终 `markDispatching` 事务核原 accepted revision／once 答案、Store／Session／work／generation、定义／attempt／输入、来源和必要 refs。内部 Job 另核实际直接父执行、附着取消、原 operation key 和完整封闭步骤输入，并拒绝同一步骤被另一已派发执行消费。证明不跨 scope、Run 或兄弟调用借用；外层派发的当前权限、来源、条件及控制读集检查继续执行。完整实现入口、有限范围和反例归 [Interaction owner](sqlite/interactions/README.md)，Core 等待与资源边界归 [Agent owner](../../README.md#入口与职责)。

[0013](migrations/0013-recovery-directory-indexes.sql)为输出收集恢复、收集记录分页、工作树来源、用户输入和 Fork 时间增加五个局部索引。首次写入打开时随既有迁移事务建索引，旧库只读打开不写入。执行组检查和恢复分别按记录的根与会话归属查找活动执行，合并后按执行 ID 去重。任一路径命中都保留。[迁移与查询计划测试](../../test/isolated/storage/trajectory-schema.test.ts)

[0014](migrations/0014-trajectory-evidence.sql)增加按事件游标关联的 `trajectory_evidence`。新事件在原事务中保存可查询的轨迹摘要和引用，较大的证据集合满足[压缩条件](sqlite/trajectory-evidence.ts)时分开存放。升级只建空表，不读取并重写旧证据。旧内联、已归档审批输入和新记录可混合读取。删除所属事件时外键级联清除对应证据。仅当原恢复审计有效时迁移才承接其 schema cookie。参见[恢复和级联测试](../../test/isolated/storage/trajectory-schema.test.ts)及[轨迹回放测试](../../test/isolated/storage/trajectory-reader.test.ts)。

[运行时取消轮询](../runtime/commands.ts)按原游标仅取事件类型。需要确认时，一条 SQL 按本次登记的 Command 和 Execution ID 读取取消标记，只返回命中的 ID。未读取到记录不会被当作取消，查询失败不推进游标。多次登记同一命令时，对本次快照中的每个控制器分别通知。[控制观察回归](../../test/isolated/execution/control-observation.test.ts)

正式桌面新写入的[轨迹材料](sqlite/trajectory-evidence.ts)按同一事件的非脱敏引用顺序保存值，引用身份与 Job 输出水位从该事件还原。读取仍核对授权和摘要，不查询后续业务状态。[0015](migrations/0015-model-body-compression.sql)仅为模型分片增加可空的 raw_size，旧行无需改写。既有整文件、普通分片和压缩分片可混合读取。

### 正式桌面的共享历史正文

[0016](migrations/0016-history-bodies.sql)只增加空表、索引和最后引用回收触发器。旧库只读兼容，写入升级不重编码已有正文。正式桌面复用原有 compactDesktopHistory 入口，命令、执行和完成通知中 2 KiB 至 8 MiB 的同一子 Agent 配置由所属命令绑定一份[不可变正文](sqlite/history-bodies.ts)。SQL 仍直接读取任务归属与通知字段。读取配置时同时核对命令身份及摘要，返回原规范 JSON，沿用原请求摘要、授权和恢复判断。完整模型请求与附件仍按原 Artifact 规则保存。

轨迹证据按顶层字段分离相同大小范围内的正文，采用 16 KiB 分块，末尾不足 2 KiB 时并入前块。块按原始字节 SHA-256 共享，仅在体积减小时压缩。每条事件独立保存块次序和材料版本，按该事件链接的主键顺序解析局部序号。禁止重新排列链接。事件、链接与正文同事务写入。读取沿用事件授权和最终材料摘要，不从其他游标或实时状态补齐。见[冷读和损坏检查](../../test/isolated/storage/trajectory-reader.test.ts)、[父子投递与空间对照](../../test/isolated/storage/context-compression-agent-inputs.test.ts)和[迁移与回收](../../test/isolated/storage/trajectory-schema.test.ts)。

[0017](migrations/0017-request-bodies.sql)为正式桌面新增[请求正文与参数引用](sqlite/request-bodies.ts)。普通启动、跟进和引导命令按 content 引用，操作及子任务启动按 input 引用。Execution 的大对象参数在投影后至少节省 1 KiB 才拆分，保留 SQL 筛选字段并按原字节数计算视图预算。2 KiB 至 8 MiB 的固定输入与轨迹按整份规范 JSON 共享，流式证据仍按块保存。链接与实际命令或执行 ID 及摘要一起核对。两类链接都解除后才能回收。旧格式原样读取，迁移不重写旧记录。

[事件编码](sqlite/event-storage.ts)保留查询范围、序号和原始版本。相同来源的 Store 标识用位标记表示，证据 ID 按原事件 ID、种类、内容版本推导。读取详情前仍校验原始材料摘要。[合成评测](../../test/isolated/storage/evaluation-history.test.ts)验证冷读、流式版本、正文复用，并汇总关闭后的数据库、索引和独立附件大小。

### 正式桌面的事件索引

[0020](migrations/0020-event-lookup-indexes.sql)在 change_event 上为执行完成和 Agent 邮件就绪建立部分索引。等待时从索引核对水位，游标已追平时略过事件页查询。消息更新另按会话、对象和游标建立部分索引，首次写入消息无需倒查同会话其他对象。两个索引均不含正文，不改变保留范围与重放语义。

[0021](migrations/0021-context-calibration.sql)新增独立校准表。每个冻结连接摘要保存数值权重、协方差、次数、用量中断标记与校验摘要，不保留输入正文。成功 Model 结算在原事务内更新，重复结算不重复学习。旧库升级后从空表开始，历史账单和已保存回合不重算。只读旧库缺表时走冷启动。

[0018](migrations/0018-event-history.sql)把原正式桌面完整轨迹拆成 change_event 游标索引和同一游标指向的不可变 event_history。旧列只保留兼容占位。时间、日志字段和轨迹在原事务内封存，历史材料仍按证据版本授权读取。recorded_event 视图兼容旧内联行。升级不扫描重写已有正文。回收只删除所属索引行，关联历史和证据随之级联释放。目录读取沿用原消息时间语义。

[Worker](worker/main.ts)在提交成功后投递本次请求的公开变更，回滚、需要补查输出归属和超出通知批次的情况交给游标补读。内存通知无重放职责。见[回滚和冷读回归](../../test/isolated/storage/session-logs.test.ts)。

[0019](migrations/0019-indexed-facts.sql)仅对标记为 indexed_fact 的完整轨迹省略固定格式、游标、会话、事件类型和时间副本。recorded_event 从同一不可变索引和历史列还原，序号转为十进制字符串。原始 Store 标识与 Run 来源完全一致时才复用，恢复或分支中的不同来源独立保留。证据定位和本会话覆盖统计直接使用 lookup_fact，继承范围仍核对完整来源。旧行不重写。见[迁移与游标回归](../../test/isolated/storage/trajectory-schema.test.ts)和[隔离评测](../../test/isolated/storage/evaluation-history.test.ts)。

## 只读授权观察

派发使用 `readRunRequirements` 和 `readExecutionAdmission` 读取本次要求、执行身份及交互关联，避免附带整个运行配置、模型输入和输出。只有父执行存在交互关联时才为执行确认读取父记录。授权继承仍由原命令和派发证据核实，写入时继续核对控制版本、取消及所有权。两项读取只在 Store 内部使用。

[审核派发](sqlite/authorization-check.ts)在检查排队结束后，仅对已封存多路审核绑定的旧 Run 按当前会话读取内部审核命令关联的已派发模型记录。任一次 `reviewAttempts` 带有 `sessionFallback: true` 时，后续内置审核直接选用本轮绑定的会话模型。该标记不保存凭据或固定历史模型，不继承父会话或其他会话的记录，也不构成批准。重开后继续使用原记录，已派发的检查不重新发送。[会话切换回归](../../../../apps/service/test/isolated/auto-configuration.test.ts)

Execution 的可选 `authorization.check` 由[权限检查 owner](sqlite/authorization-check.ts)从准确原记录推导；不读取旧 child 审核回执。派发状态、原检查的有限状态／决定／原因，以及原人工答案的保存／accepted revision 分别保留，观察字段不是 grant。新检查优先沿实际 dispatch.checkExecutionId 读取，未派发只接受唯一准确候选，不猜最新。独立 prepared-input 与 completed-result digest 防止篡改单侧数据后降为仅人工放行。

观察复核原 Store／Session／Run／attempt／定义／输入／purpose、完整模型结果与原 Artifact proof，不公开原请求、主体、owner、私有上下文或审查全文。历史展示仅跳过当前可变取消标记与重新计算的当前 decision context，以保停止或后续上下文改变后可核对的原决定；这项例外只由只读 observer 显式使用。原 `fact` 授权路径默认仍检查全部当前条件，`getAuthorizationCheck`、受理和最终派发不消费观察字段作为资格。

轻量会话状态为等待启动的桌面图形 Shell Job 提供其原审核观察。这个分支只查询 `gui` 为应用名称或原布尔 `true` 的 `shell.command`，沿同一个只读校验取得现有 `authorization.check` 字段。客户端通过原父执行、会话和 Store 匹配到命令行。私有命令输入沿原有读取边界交付。

默认 Shell 风险检查将超时停止要求和期限绑定在原审核记录。SQLite 在同一终态事务拒绝截止后的成功结果，并拒绝用该检查的超时记录签发执行依据或通过人工派发。当前严格策略也拒绝继承旧超时放行。历史记录按各自绑定读取。[存储回归](../../test/isolated/storage/authorization-policy-evidence.test.ts)

[原授权回归](../../test/isolated/execution/authorization-check.test.ts)核 live、待人工、accepted 与取消后的原决定，并确认同一已取消审查仍不能作为执行证明；[真实 HTTP／Client](../../../../tests/isolated/unified-agent/client-interactions.test.ts)核有限公开投影和未受理的迟到答案。展示与授权分离的理由见[审批观察决定](../../../../.agents/notes/implemented/architecture/2026-10-09-native-approval-observations.md)，当前执行证据范围归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-09原审批面板与授权观察)。

准确 Worktree 内部 Job 复用原业务来源时，沿现有 `authorization.policy` 返回 `parent_review`、原 Tool 的 `sourceExecutionId`。真实 Auto 免审来源不伪造 `checkExecutionId`；旧模型审核及人工批准继续保留各自原证明。[专用边界](sqlite/worktree-authorization.ts)从实际原行、冻结步骤和完整 prepare 输出核资格，并在最终派发事务复核，公开观察字段本身不授予权限。普通 Shell 及旧记录解释不变，完整规则归[权限 owner](../permissions/README.md#git-worktree-的准确权限)。

当前[独立基线](migrations/0001-baseline.sql)另外按实际读取条件登记访问索引：`context_result_execution` 以 execution/revision/seq 定位跨 Session 接收记录并保持原顺序；`execution_origin_command` 定位原 Command 的全部执行，仍用原 `LIMIT 2` 拒绝审核身份歧义；`authorization_invalidation_check` 同时定位准确 check 的失效记录和最终派发所核的完整 Store/target/policy 条件；`execution_work_effect` 定位原 Store/root-work 的已派发 Tool/Job，继续核全部中间效果及状态。`command_work_authority` 按原 Store/root-work 定位稳定授权上下文，沿原 Session/seq 顺序读取根命令、准确子命令和已应用 steer，保留跨 Session 与取消标记，不再先遍历整个 Store 的 Command。`command_mail_recipient` 只索引具有邮件接收 Session 的 Command，按准确 recipient/subject 读取同时包含普通邮件与子结果的 high-water，避免空收件箱也反向遍历全 Store；原 `agent.message` 专用索引仍保留。原 Session 索引、SQL 过滤与证明校验均保留，不以缩小 Session 范围或删减校验避免累计历史扫描。索引不授予执行资格，也不缓存授权结果。

[访问回归](../../test/isolated/storage/authorization-access-indexes.test.ts)捕获实际生产查询后核 EXPLAIN 的按键定位，覆盖跨 Session 接收投影的 selection/diagnostic/pending 过滤、原工作授权输入的跨 Session 顺序与取消、其他 Store/work 分离、重复审核执行拒绝、真实失效记录和中间写效果撤销原复用证明；空收件箱沿相同生产 high-water 查询核 recipient/subject 索引。[真实统一收件箱回归](../../test/isolated/business/task/unified-inbox.test.ts)另外核普通邮件与子结果的原行、分页水位、receivedSeq、准确接收 Run，以及错误 Store/subject、其他 Session 和 cursor ahead。[格式预检](../../test/isolated/storage/preflight.test.ts)继续严格比对当前 schema/checksum；缺少全部访问索引、仅缺工作授权索引或仅缺邮件接收索引的先前未交付格式2候选都明确拒绝，原库及 Profile 字节保持，不迁移或自动补索引。未投产期间按用户确认将 Store 编号还原为1，公开协议仍为 v1；当前 schema/checksum 校验保持。

## Store 关闭未确认时的锁归属

[公共 SQLite Store](../sqlite.ts)的 `close()` 同步封住新请求并缓存原完成 Promise。Worker 排空原请求、释放语句且 `db.close(true)` 返回成功 ACK后，macOS 还须由[原 Worker owner](../platform/process/owned-worker.ts)确认原 Mach thread right 已变死名且准确释放，才能归还原 Session owner、恢复 lease 和 Profile 使用锁。打开失败的成功构造 Worker 也先完成这一收尾再归还 Profile。关闭错误、Worker 不可用或关闭请求未被接纳时，仍请求 terminate 并拒绝 pending，但保留原锁与 ownership；原业务错误和收尾错误同时存在时保两者及原 cause。这类未确认关闭保持同一失败 Promise，不补造确认，未确认锁由原宿主进程实际退出归还。

DB ACK 和原 Worker 退出均已确认后，若仅原生解锁失败，Store 保留尚未释放的准确锁；再次 `close()` 只重试这项剩余清理，不重新打开 Worker、数据库或业务准入。Session owner 的 SQL 逻辑释放与 OS 解锁也分别记录：SQL 已释放的旧 generation 不能再次写入或重取；原锁实际释放成功后才删除持有记录。Runtime 保留准确 OwnerRef 的失败事实并显示 cleanup busy，关闭时只进行一次准确释放重试；持续失败明确 `shutdown_cleanup_unconfirmed / drain_failed`，不改写已经完成的 Run，也不重放模型、工具或 disposer。[真实 OS 解锁故障回归](../../test/isolated/storage/session-owner-release.test.ts)核单次与持续失败、另一 Store 的实际锁竞争、准确重试和原完成正文。

固定可信 preload 保持原 Worker main 与消息协议，只向其唯一父 owner 交接原身份。Electron Node 使用 `node:worker_threads` 与原消息协议。macOS 的原身份取得、终止请求与原 Mach 退出观察共用五秒 Worker 收尾预算。缺身份、查询错误、超时或原权释放失败保留 `worker_exit_unconfirmed` 及原清理错误。close 或 exit 事件不能单独证明原线程已终止。源码的 preload、native leaf 和 owner，或 built 的共享 chunk／bundled preload均由准确 loader metadata 进入保护范围。Win/Linux 原调用路径保持，原线程与平台资格仍未闭合，不从 macOS 结果推定。

Run resume／Job recovery lease同样分开记录SQL逻辑释放与原OS锁：逻辑释放后禁止旧lease commit/dispatch，重复exact release只重试物理解锁，确认成功才删除登记。resume commit先封住并发release，移交给普通owner的锁不能再由旧lease释放。begin恢复失败、recoverSession已提交后的finally、acquire owner失败等局部锁保留准确清理权。migration unlock也属于启动收尾：先确认原Worker终止，再释放migration/profile；持续失败保原业务与清理错误及准确retryCleanup，未知Worker不重复发terminate。[真实恢复锁回归](../../test/isolated/storage/recovery-lock-release.test.ts)核实际双Store排他、SQL一次、旧lease拒绝、启动失败及未知Worker保留。没有新增锁或修改SQL格式。

[真实 Service 关闭回归](../../../../apps/service/test/isolated/store-close-ownership.test.ts)经共用装配和 Client 完成普通 Model 任务，在真实 Worker strict-close 前注入错误；核原完整正文、`drain_failed`、原关闭 Promise，以及进程存活时公开维护 EX 被拒绝。随后等原 owned child 实际退出，公开备份和冷 readonly 的 metadata／完整 View／cursor／Model 正文保持，冷 Model 零调用。这项交接不补齐正常 Worker 物理退出、原 RSS 或全 Runtime 资源资格。

[完整 Worker 交接回归](../../../../tests/isolated/unified-agent/worker-close-handoff.test.ts)沿真实 HTTP／web_fetch／准确取消／Store close／维护 EX／新只读 HTTP 冷历史完成用户链。macOS 原权已真实变死名、确认尚未交付时，结果、取消终态和锁交接不能提前完成；准确释放后原完整历史与零 Model 重放保持。其他平台整例仍执行业务链并保物理资格 unknown。这只闭合本机单 Worker 收尾，不解除 RSS、全 resources／handles／出生后代或阶段退出门禁。

## Worker 构造失败的 Profile 释放

[公共 SQLite 入口](../sqlite.ts)先取得原 Profile 使用锁，再创建 Worker。构造器同步抛错时，入口释放已取得的锁并保留原错误；没有返回 Store，也没有创建可等待关闭的 Worker。成功构造后的数据库打开、请求、strict close 和使用锁释放顺序保持原合同。

[正式 Service 装配回归](../../../../apps/service/test/isolated/process-service.test.ts)保原异常、认证 unavailable 诊断和业务503，在诊断 HTTP 仍 accepting 时通过公开维护备份实际取得同一 Profile EX；原数据库 bytes、Store 身份和恢复真实 Worker 后的完整只读 View／cursor 保持，零 Model 调用。这项启动失败清理不证明正常 Worker 物理线程退出或完整 RSS 资格。

## Worker 请求内的原生语句

`SqliteOperations` 持有请求创建的 `query` 和 `prepare` 原生语句，包括 Drizzle query helper 的 prepared statement。`row/rows` 直接使用 operation-owned `prepare`：每次 ACK 已 finalize，缓存该包装不能复用原生语句，因此不进入连接级 query cache。具名操作在事务结束后返回已物化的值；Worker 在成功或失败 ACK 前逐项 finalize，在 strict close 前先释放本请求语句。safeIntegers、SQL／参数及原计时保持，连接初始化的原生语句仍由 strict close 收束。这项缓存 owner 精简不独立证明 RSS 原因或改善。

Windows Electron [SQLite 写入 Worker](worker/main.ts)把年轻代配置为 2 MiB，保留原老生代限制、请求上限和调度权重。写入队列空闲 60 秒后，若没有活动模型增量通道和未结事务，尝试执行 PRAGMA shrink_memory 归还可释放缓存。此操作不关闭连接、不改 WAL 和持久数据，不影响已返回的回执。下一次读取可能需要重新填充页缓存。

释放计入 Worker total timing；原 SQL/COMMIT 分项、事务回滚、Command 身份和提交未知时查询规则保持。释放失败不能发送成功 ACK，也不重发原操作或效果。[原生 Worker 回归](../../test/isolated/storage/statement-lifecycle.test.ts)以真实 statement 的 `isFinalized` 在响应发送前核成功、错误与关闭路径，继续查询、只读重开和 cursor 保持。采用请求边界的理由见[语句 owner Note](../../../../.agents/notes/implemented/bug-fix/2026-10-08-request-scoped-sql-statements.md)；这项释放不代表完整 RSS 或全部 Runtime 资源资格。

每个连接的首次和积压 pump 使用 `setImmediate`，每次调度只取一个请求，异步查询等待结算后再调度下一项。原控制/正文/查询加权队列、容量预留和 close 排空此前已接纳请求保持；不把积压改成连续 microtask。原长 Run 的有界 DbTiming 诊断显示 7850 个请求累计排队约 11.95s、SQL 约 2.06s、COMMIT 约 0.31s，原 `setTimeout(0)` 的排队中位数约 1.26ms；取消和关闭确认。原[双 Worker timing](../../test/isolated/storage/timing.test.ts)继续核 control/body 早于末尾 query及观察异常不影响写入，不能以纯 queue 测试替代。该调度修复不证明 RSS 或完整资源资格。

`registerArtifact` 的完整字节验证在事务前按 8ms／64 个 64KiB 块分片；只暂停原请求的私有 generator，不并发执行 SQL。原 request ID、arrival、容量和同类别队首保留，其他类别的正文／查询可推进，close 继续等待此前准入请求。每次暂停先释放原语句并核无未结事务；真实 EOF、完整 hash 和原文件身份全部确认后才进入原短事务，再核 identity／scope。验证状态不接受调用参数中的 proof 标志，也不跨请求复用。首个 BEGIN 尚未开始的正常写锁等待可保留同一完整证明，但每次进入事务前仍核原路径无 symlink 及 dev／inode／size／ctime／mtime／mode；漂移明确拒绝。失败或最终 ACK 清理原 generator，关闭其原 FD，不重发已开始事务。真实 [注册响应性回归](../../test/isolated/storage/artifact-verification.test.ts)验证同 Store metadata／View 在大 Blob 注册完成前可读、原 close 排空与冷 hash，以及分片中的字节／scope 漂移和完整验证后写锁等待中的漂移均零 reference 效果；受控暂停只在隔离 Worker fixture 中存在。

## 写锁竞争的正常等待

成功打开的 SQLite 写 Worker 对正常请求使用 25ms 原生等待，再在原队列内短暂让出。Core 仅在本请求首个 `BEGIN IMMEDIATE` 返回 `SQLITE_BUSY`、数据库确认不在事务且回调尚未开始时，产生私有的未开始证明；Worker 保留准确 request ID、容量、原 arrival 和同类别队首位置后继续等待，不设置累计锁等待期限。其他类别的只读观察可以继续，close 仍须排空此前已接纳请求。打开及初始化沿原 1000ms 原生等待，只读连接与启动格式 preflight 保留 100ms；这些启动路径没有取得上述请求重试资格。

进入过事务回调、先前事务已经提交、COMMIT 失败、结果未知及非竞争错误都不取得重排资格，原请求不由父 Store 再次发送。准备语句清理失败返回真实失败 ACK，不能丢失出队请求、重试业务或发送成功。`DbTiming.totalMs` 包含整个等待，`sqlDurationMs` 仅覆盖最终尝试。真实 [Store 竞争](../../test/isolated/storage/store.test.ts)、[Run 结果保存](../../test/isolated/storage/writer-wait-runtime.test.ts)与[队列回归](../../test/isolated/storage/queue.test.ts)核超过旧 1 秒窗口后原意图准确受理、等待中读取、Tool 效果一次和 close barrier。新的取舍见[正常 Loop 决定](../../../../.agents/notes/implemented/bug-fix/2026-10-17-normal-loop-checkpoints.md)；[原生短等待决定](../../../../.agents/notes/implemented/bug-fix/2026-10-07-bounded-sqlite-writer-lock-wait.md)继续解释启动等待与不重放已开始事务的理由。该切片没有执行数天或数周的连续负载，也不证明 crash/提交未知的全部恢复资格。

## Marketplace 发布与任务接纳

可信配对宿主在[现有 Store 发布门禁](../sqlite.ts)中核实 Profile 和 Store，取得 SQLite 的写事务，再核对该 Profile 各工作区的活动 Run、已接纳或待核对的 Command 及未收束的 Execution。已取得准确调和证明的 Job 沿原规则判定。只有没有这些工作时才执行短小的同步版本切换。另一个进程的新命令接纳和工作派发必须等待同一写锁。门禁只读 Store 事实，不修改业务行或格式。版本切换遇到写锁竞争时返回忙碌。关闭未经确认时保留 Profile 归属，已进入发布后出现此类收尾故障时按未知结果核对。真实 Store 回归核对另一个 SQLite 写连接在发布期间无法取得写锁，以及其他工作区已接纳命令和活动 Run 都保留原注册。[并发回归](../../test/isolated/storage/store-publication.test.ts)

移除 Marketplace 注册在原 Store 写锁内核对准确安装并隔离该插件的连接准入，锁外确认目标连接的原 Job 停止，再持锁复核现行注册后撤下安装。普通 Run、Command、Execution 与其他连接继续各自运行。卸载的写锁竞争在请求期限内异步等待，只有确认 `BEGIN IMMEDIATE` 尚未取得事务才再次申请。插件和包内组件的启停在锁内核对原 Store 与准确安装后保存开关，停用后的目标连接在锁外停止。[Service 装配](../../../../apps/service/README.md#agent-plugins-受管来源)

取得同一写锁后，可信宿主可同步提供已保留的所选插件空闲 MCP 连接证明。SQLite 复核准确 Store、会话和 owner 代次、已派发且正在运行的独立连接 Job、原已应用 Command 的回执，以及服务器和配置摘要。任何证明不符或原连接进入取消即拒绝发布。其他活动工作仍照常核对。同步发布结束后才由 [MCP 生命周期](../mcp/README.md)停止旧连接并确认其持久结果。[连接证明回归](../../test/isolated/storage/store-publication.test.ts)

## 事务收尾未确认

`SqliteOperations.tx`和手工只读快照共用`rollback(error)`，回滚失败保业务错误、rollback错误及cause，不静默吞掉。Worker在响应前核真实`inTransaction`；请求虽返回值但事务未结束也不能ACK成功。污染连接拒绝后继普通读写、owner释放写入与事务复用，不把未提交数据作为正常视图，不通过重发业务恢复。私有Worker错误交接保code/message/cause/errors，最多64节点/16层并防循环。

可信事务未结束由Core实际状态标记并跨Worker恢复为私有品牌，普通同code或自报字段不取得资格。Runtime确认本机效果、后台与disposer均已结束后，只有剩余owner释放失败全部来自该真实污染，才允许进入原Store strict close；DB ACK和原Worker终止均成功后交接OS锁，不补写owner release或改未结算ledger。实际OS解锁失败、未知Worker或外部清理未确认仍阻止成功关闭。[真实事务隔离](../../test/isolated/storage/transaction-isolation.test.ts)核写/读/辅助快照、脏读拒绝、peer实际BUSY、COMMIT后异常不重放，以及Tool效果和最终Run已完成后owner污染的准确strict close；[错误边界](../../test/isolated/storage/worker-errors.test.ts)核双错、品牌与循环。数天soak及其他平台物理退出仍没有据此取得资格。

## 累计执行组观察

Run安全观察完整流式扫描递归成员，执行组安全观察完整流式扫描历史Session、complete Message与Part并计算原canonical revision/contextDependencyDigest；不因成功执行4096项或消息／片段／子会话8192项拒绝正常检查。父链、subject/root/Workspace、reviewer准确排除、真实未确认Execution及活跃安全域的原边界继续核实，不能截断历史当作完整证明。[Run历史](../../test/isolated/storage/run-execution-safety-history.test.ts)与[执行组历史](../../test/isolated/storage/execution-group-history.test.ts)分别核尾部变化、foreign/cycle及真实unsafe反例；MCP Query和Action guard消费同一准确观察。

## 原 Message 的恢复出处

[getMessageOrigin](sqlite/fork-operations.ts)在原只读事务中核当前准入 Store、主体／Session 与每层 sealed Message／Part，另从原 Message 明确绑定的 Command 或 Run 读取固定 `origin_store_id`。显式输入 Command 优先于所在 Run，查询只取原出处和准确 Session，不取来源 Run 的后来状态。私有 [Store port](port.ts)返回可选 `originStoreId`，未记录绑定时保持缺省；明确绑定缺失则拒绝为 `fork_origin_unverifiable`，不能补当前 Store。它只为 Service 投影原历史来源，不构成执行、审批、恢复或读取其他来源的 authority。

[冷恢复回归](../../test/isolated/context/restored-origin.test.ts)经真实 Core／SQLite 的普通 Run 与一次 harmless fixture Tool、明确 Fork、严格关闭和公开维护备份恢复为新 Store，核四条原用户／Model／Tool 消息的完整身份与内容、冷只读原 Store 和零新水位／Model／效果。原 [Fork 回归](../../test/isolated/context/fork.test.ts)继续核配对、未来格式及拒绝边界；公共 HTTP 与实际 PC 的范围归 [Service](../../../../apps/service/README.md)及 [Native](../../../../apps/desktop/docs/conversation.md#原轮次阅读聚合与问答回执)。本片不改 SQL baseline、维护资产格式或公共 HTTP schema。

## 当前会话视图

轻量会话状态在同一只读事务读取会话、执行观察水位和有界元数据。查询普通执行时省略结果正文，首尾 Run 投影会话模型选择需要的事实。活动 Run 另核原待批网页操作、未派发的执行和封存工具绑定。只为匹配的内置网页读取、独立搜索返回工具 ID、版本与扩展 ID，供桌面在目录失效时核验原审批。已答、已取消、重名或来源不符时不返回该绑定，其他工具及完整配置不随轻量状态发布。历史位置索引按原序号分组，索引读取不取消息正文，现有完整 View 仍独立提供。

会话首窗沿同一 SQLite 快照从近期记录定位有原始应用证明的用户输入，包含封存分支的来源证明。输入落在连续页之外时，`anchor=turn` 以相邻记录位置扩展近期范围。已有近期输入时，回看至多 48 条。需要连接首屏轮次与原输入时，可使用这一页的 192 条上限。扩展检查的原始材料预算为 6 MiB，随后按连续范围批量投影公开记录与对应轮次事实。读取水位与续页边界仍使用原位置，长正文沿原条目取回。[窗口实现](sqlite/agent-result-display.ts) · [HTTP 预算](../../../../apps/service/README.md)

会话状态从本 Store 已成功的原 Model 提取按调用顺序相邻的内置 `task.spawn@1` 批次。已准备的 Tool 按原 Model、Run、Step 和调用标识精确绑定，尚未准备的调用可先保留批次位置。投影只提供调用和执行标识，在最近的执行观察范围内受 256 KiB 总预算约束。[SQLite 会话状态](sqlite/operations.ts)

[会话状态索引](migrations/0004-session-state-indexes.sql)按会话读取首尾 Run 和最近执行。压缩卡片从准确的模型执行反查助手消息，再核实原始压缩记录。迁移保持 Core major 1；可写打开负责建索引，既有 schema 仍能只读打开和离线备份。索引迁移仅将本 Store、原 schema cookie 仍有效的恢复证明带到新 cookie；原本过期的证明继续过期。[迁移回归](../../test/isolated/storage/trajectory-schema.test.ts)

读取[已封存模型输出](sqlite/model-output.ts)时，按会话和模型执行标识共同使用现有助手消息索引，避免为每个输出遍历同会话的其他助手消息。读取仍要求准确原 Run、唯一完成消息、单一文本来源，以及原执行与消息正文引用、工具调用、Artifact 证据一致。旧库没有此索引时可沿原只读路径核实。[输出回归](../../test/isolated/model-output/output.test.ts)核对实际查询计划和完整内容。

累计实际用量不通过有限 `getView` 求和。`getSessionTokenUsage` 只读准确当前 Store／Session 原 Model 终态的 usage 叶子，每个原 Execution 计一次，包含已经收到统计的失败、取消与摘要；继承和其他会话的消费不纳入。未知字段由统计覆盖数表达，不补零或混入本地估算。聚合与完整 205 次调用的验证见[上下文统计 owner](../context-estimate.README.md)。

[会话项目指令迁移](migrations/0010-session-project-instructions.sql)按会话保存默认 Service 取得的根目录系统指令。初始化写入在短事务中核会话和工作区身份，已存在的快照直接复用，空数组也表示已初始化。旧库可从原业务 Model 的已派发来源计算首份根目录记录。迁移保留此前有效恢复证明。会话历史回收一并清除对应快照。

[回合统计迁移](migrations/0008-turn-context-estimates.sql)以 Run 与原 Model Execution 持久保存估算。SQLite 在 `run.finished` 同一事务内核选区和统计起点后的相关事件，并封存结算时的游标、会话上界及累计用量。读取核当前主体与原 Model 身份，保存与读取都核实原始输入基线和预测加总关系。旧库可继续只读，写模式迁移保留原有历史与有效恢复证明。历史回收同时清理统计记录。 [统计读取与失效](../context-estimate.README.md)

`getView` 在同一短只读事务读取原 Session、Store、通知水位与显示投影。Run 选取该 Session 最近200个分配身份，加全部 `is_active=1`；Execution 选取最近200个身份，加全部 `planned/dispatching/running/outcome_unknown` 原事实。两组身份分别去重后按原 rowid 顺序返回，历史数量不能隐藏当前 Run、较早的运行中 Job 或未知结果。未知结果即使另有核实证明，也不在此查询中改写原状态；显示不授予恢复或取消权限。

活动 Run 的真实 `cancel_requested` 已保存时，[共用 Run 投影](sqlite/operations.ts)返回 `cancelling`；`getRun`、`getView`、[Session directory](sqlite/directory.ts)与[background directory](sqlite/background-directory.ts)读取同一事实。SQL 原调度状态、派发条件与结束事务保持；终态显示真实最终状态，单个 Tool/Job 的取消不扩大为整个 Run。由[真实 TUI 后继链](../../../../apps/cli/test/isolated/tui-finishing-input-host.test.ts)核取消后尚未停止时的四种公开读取和停止后完整后继执行，[精确取消原回归](../../test/isolated/storage/cancellation.test.ts)保独立执行与旧 Run 范围。

这个投影不是全部 Run/Execution 历史。旧记录仍可按准确 ID 独立读取；完整 Message 历史和输出沿各自固定上界的分页，不从当前视图数量推导 EOF。消息首屏、公共 DTO、执行/授权/恢复事务与读取预算保持各自原合同。

输出列表可按请求为已核实的交付路径生成会话范围内的 `pathKey`。键由 Store、Session、产出类型和已核实的相对路径生成，跨批次可识别同一路径；预览与下载仍以准确的交付记录定位。列表也可按请求交付已保存 Artifact 引用中的内容哈希。

Run 的可选 `carrierExecutionId` 只来自原 Command、准确 child/report 来源链及完整 scope 核验。离线 GC 清除 Command 正文后，来源关联不可核实便省略该字段，完整 Run ledger 仍可读取，不猜测 carrier。[来源回归](../../test/isolated/storage/background-follow-up.test.ts)核初始与 follow-up 的正文清除及只读水位；[Native 实际维护链](../../../../apps/desktop/test/isolated/native-background-bundle.test.ts)核窗口、备份恢复、过宽限 GC 和清除后历史读取。

[真实长会话回归](../../../../tests/isolated/unified-agent/active-view.test.ts)通过公开 Runtime/HTTP/Client 完成205轮实际模型执行，第206轮已派发时保留当前 Run、当前 Model及最早的真实 detached Job，并核便携 Desktop controller、只读游标不增长、准确取消当前 Run不停止旧 Job。它不证明跨会话后台总览、所有历史Execution分页或实际三平台窗口；准确执行结果见[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07长会话当前工作投影)。

[显式中断 history owner](sqlite/recovery/README.md) 负责原取消 Tool 的准确 Model call 绑定、完整封存输出读取和最终恢复事务消息 CAS；它不恢复派发，也不改变 SDK 的配对要求，真实 unknown 沿原收束与阻挡条件保留。

## 正常 owner 空闲交接

`inspectOwnerDispatch` 是可信宿主 Store 的有限观察：在同一短事务内核对原 Store、root owner 的 instance/generation 和准确目标 Session，返回该 Session 是否有普通 accepted Command、整个原执行组是否有 active Run 或未结算 Execution，以及下述主 Action 是否尚未提交结果。它不取得新 owner、不恢复工作，也不向扩展或 HTTP 暴露。acquire、release 与前两项观察共用 [owner-dispatch](sqlite/owner-dispatch.ts) 的阻塞条件，保留准确原 Job reconciliation 已核实结果的既有例外。

手动压缩取得 owner 后，在创建 Run 的事务内核对当前 Store、根会话、原工作出处和已结束轮次的内置 Shell 读取绑定。只有该轮遗留的 `shell.read@1` 待核实记录可通过手动压缩专用检查。独立的派发列表允许准确的手动压缩申请取得同一 owner 并记录实际拒绝原因。已有恢复前沿、运行中的执行组、重置与普通操作仍遵循原准入。Desktop 冷开自动恢复沿用原普通输入列表。 [压缩 owner](sqlite/context/compression.README.md)

正常空闲交接仅在原 accepted 列表为空、实际 release 返回 false 且没有原 hot work 时使用前两项观察。新命令在旧列表读取后、release 事务前提交，且原组没有未结算工作时，原 generation 继续循环处理准确 Session；新命令已取消时尝试有限 release 后退出。其他 Session 的命令保持自己的调度，真实 unknown/cold active 仍返回 `session_recovery_required`，不将正常交接扩大为自动接管。

[交接测试](../../test/isolated/execution/owner-handoff.test.ts) 用真实 SQLite、实际 accepted Command 和所属 detached Job 的结算 barrier，稳定复现旧分支错误；验证 pending 精确执行一次、unknown/cancel 零新增执行，以及独立 Session 的隔离。现有原 owner 生命周期、恢复与 child 测试同时验证既有 release 和 fencing 条件；独立 Session 反例不代表专门覆盖了同 group 跨 Session 的运行交错。

有限观察与恢复权分离、共用原阻塞条件的理由见[交接修复 Note](../../../../.agents/notes/implemented/bug-fix/2026-10-03-idle-owner-intake-keeps-original-generation.md)。

原 Shell 成功归档使用同一 root owner 和物理锁。已持久的其他未知效果不会从派发队列移除有完整成功 producer 证明的宿主归档。冷开归档的命令选择与释放只对当前 root 的准确待归档工作生效，普通业务准入及原历史恢复保持原有核验。 [归档 owner](../business/output-collection.README.md)

## 未提交普通 Action 的串行边界

`inspectOwnerDispatch.hasUncommittedAction`在同一原owner短事务内核准确applied `extension.invoke` Command的receipt主Execution、Store/Session/root/generation/root-work、定义和Run身份。原主Action仍planned/dispatching/running时，Runtime每次处理本Session accepted Command前停止普通派发并报告`session_recovery_required`。原Action结果不补写，后续Command保持accepted，反复同instance调度不能跨过；读取与owned关闭继续。已持久terminal outcome_unknown和合法detached connection Job不由此新增条件判断。

[真实结果提交故障测试](../../test/isolated/execution/action-result-boundary.test.ts)核普通Action实际效果一次、最终apply前失败、queued与later重调度零Execution/效果、独立Session、原五秒waiter与正常关闭；[MCP故障测试](../../test/isolated/mcp/reconnection.test.ts)另核持有新目录时不发布Step或wire。当前实际复验按[总体进度](../../../../docs/plans/unified-agent-refactor-v1-progress.md)记录，代码和静态定义不代证该边界已运行通过。

## 目录分页

[SQLite directory](sqlite/directory.ts) 在短只读事务中读取 Workspace/Session 分配 rowid 的 Decimal64 上界与通知观察水位。每页最多 200 项，客户端固定首 upperSeq 并沿 nextAfterSeq 读完，不用名称/id排序或累计数量截断充当完整证明。后创建项目不混入封存上界；未来/越界/非规范游标拒绝。该上界冻结分配范围；不传快照约束时，标题与删除等现行投影仍按每页读取时事实呈现。Session 续页可传首 `snapshotCursor`，同一只读事务核通知水位，变化返回 `directory_changed`，不拼接不同观察。

Workspace 沿用原 profile 范围，核对 expectedStoreId；现有 Workspace 没有主体创建字段，不从 Session 推造所有权，合法空 Workspace 仍可列出。Session 仅列 root、未请求删除的记录，先核当前 Store 准入，再核对真实 `session.create` Command 的宿主主体；恢复保留的旧创建出处不要求等于当前 Store，并在 SQL 分页前执行 workspace 过滤。child 入口保持 Task/父视图的独立权限，不因目录分页扩大。旧 `listWorkspaces/listSessions` 是明确当前页内部接口，不能用它们的默认 100 项证明目录已经读完。

[资料空间存储查询](sqlite/output-collection.ts)从主体的根会话沿原 carrier 查找可读的产物来源，扫描既有 delivery、兼容文本交付和 Fork 只读来源，按发布时间及稳定记录键分页。每会话输出索引的版本折叠面向会话摘要，资料空间保留仍登记的历史交付。目录移除在既有 `extension_record` 内以独立命名空间记录，按当前主体、原会话及交付记录键寻址。只在首个成功事务发出目录变化事件，查询在分页前过滤移除项。会话交付、原件引用及 Fork 来源仍沿原读取路径。

可写启动的输出投影只对存在交付或集合的会话，按会话游标索引倒查最近一个产物来源事件；不再按整个 `change_event` 聚合。产物水位落后时仍在原写事务复读准确水位并重建对应投影，旧生产者写入、同会话无关事件和无会话事件不能让过期索引变成可用。可读契约和真实文件不变。

[会话首屏文件投影](sqlite/conversation-outputs.ts)在消息窗口的原读事务内按 Run 读取现有交付索引。采纳文件元数据前核对主体、原来源和存储引用。折叠后的父子来源沿后台目录的原派发及 Run 校验。迟到或过期的派生索引留给独立读取，首屏查询无需重建它。兼容的旧文件沿同一文本交付及分页逻辑读取。

首窗也在原读事务内按已返回轮次批量取得开场用户消息。沿当前公开历史范围核对受理命令、Run、子派发执行或封存来源。兼容旧 `child.start` 记录时，由输入的原执行来源及持久的父子归属核实关联。首窗可在该事务确定会话上界，补入的开场消息仍使用原物理位置和 ID。 [SQLite 窗口投影](sqlite/agent-result-display.ts)

Session 每项附有限 `activity`：准确 active Run 优先、否则 latest Run 的 ID/status/isActive/是否仍有必需结果，未取消且越过停止边界的 accepted run.start/follow-up、同主体当前 Store 的 pending presentation Interaction 数量。没有 Run 不伪造完成，排队不替换尚活动的 Run。时间来自原 Session 最新 `message.updated` 或 `session.forked` 事件的私人 `kite.session-log@1.occurredAt`；旧／未知／损坏／非整数时间明确 null，不用读取时钟、Run 开始时间或其他会话时间填补。只读取有限字段，不公开原事件 payload、Run config 或输入。没有新增表／列、baseline checksum、Store major 或维护资产，冷读取不写事件。日志封存理由仍归[原决定](../../../../.agents/notes/implemented/architecture/2026-10-03-bounded-session-log-observation.md)，目录取舍见[本决定](../../../../.agents/notes/implemented/architecture/2026-10-08-session-directory-activity-observation.md)。

活动 Run 的目录摘要另含可选 `executionOwner: held/unheld/unknown`，由 [Store adapter](../sqlite.ts) 在 SQL 快照后，对准确 root Session 的既有排他锁做同步 shared probe。探针只读打开现存私有锁文件，不创建文件、不写 owner generation、不结算历史；确定争用才返回 held，缺失／校验或系统错误保 unknown，成功取得并释放才返回 unheld。释放失败保原锁并使读取失败，不能伪造 unheld。锁观察与 SQL 快照分开，held 不证明模型仍在推进，unheld 不证明外部资源清理完成；恢复／派发继续核原合同。无 active Run 的历史和独立未结算 Job 不增加此字段。

目录按当前页根会话走既有会话游标索引，从最新事件向前找首条消息更新或 Fork 记录。按命中的游标单独读取事件时间，避免每页都物化完整的 `recorded_event` 视图。[分页查询计划回归](../../test/isolated/storage/recent-workspace-directory.test.ts)Run 先走唯一活动索引，再按会话查最新一条。两处均读取原事务，避免为目录摘要聚合整个会话历史。最新记录时间无效时保持未知。`activity.run.sortAt` 与项目最近页按同一规则取最后一条已保存、非继承的用户消息时间，首次输入前可使用 Fork 创建时间。运行结束保留该值，消息活动时间独立更新。 [目录回归](../../../../tests/isolated/unified-agent/directory.test.ts)

2026-12-09 在 Windows x64／Bun 1.4.4 的同一 SQLite 内存库中，对照 `fae4e2761` 和新查询。64 个根会话、每个 10,000 条合成事件，其中 32 个活动 Run 含发起消息。预热后交替运行各 13 次，核对每次目录结果及新增的活动排序时间。目录页读取中位数由 80.31 ms 降到 2.57 ms，约 31 倍。耗时仅覆盖 SQLite 查询与目录投影。

`activity.hasCreatedWorktree` 是同一 SQL 快照中的可选只读历史事实，只从该 Session 的原生 `builtin.shell`／`git-worktree/` 扩展记录中已保存的成功 create 稳定回执投影。失败、未知、其他 namespace 与 Fork 来源记录不提供标记；子会话不归并到父会话。后续 remove 不抹除已发生的创建，不检查实时路径、不迁移 cwd、不写补充记录或改变最近消息时间。字段省略兼容旧 producer；原记录格式和恢复边界归[Worktree owner](../tools/git-worktree/README.md)。

目录条目的可选 `worktreeSource:{sessionId,workspaceId}` 在同一快照中从唯一成功 create 历史关系投影，只供返回来源会话。核真实主体可见的来源根 Session、准确原 Tool／Job／Run、原生非 Fork 稳定记录及冻结 sourceCwd／targetPath；来源 Workspace 根与 sourceCwd、目标登记 Workspace 根与结果 path／plan.targetPath 分别精确相等。重复同一关系去重，多个不同来源、删除或不可见来源、缺证据都不提供关系。它不检查目录是否仍存在，也不授予目标或来源的写权限；普通目录读取不访问文件或 Git、不写新管理记录。

历史关系不要求原 Tool 与已终态 Job 的当前 owner generation 相等：合法原 Tool 恢复会转移其 generation，原 Job 不重启；仍核完整原父链／Store／Session／root work／Run／ref。Windows 显式 path 按原 worker 的 `resolve` 规范化后精确比对，不作前缀或真实路径探测。[目录／HTTP](../../../../tests/isolated/unified-agent/directory.test.ts)与[SDK](../../../client/test/directory.test.ts)两个整文件10项／259断言通过，两项恢复／路径兼容都取得先红后绿；真实旧 Desktop 创建记录的只读投影亦精确返回来源，记录未改。

[原 owner 丢失回归](../../test/isolated/storage/directory-owner-observation.test.ts)核真实双 Store 的 held、关闭原 Store 后冷 readonly unheld、另一 root 仍 held、缺锁 unknown 且零创建，以及完整元数据和原 Run／Execution／Command 零变化；[锁观察回归](../../test/isolated/storage/lock-observation.test.ts)核本机真实争用、私有路径拒绝和非争用系统错误。

[真实目录测试](../../../../tests/isolated/unified-agent/directory.test.ts) 使用具名创建命令、超过 200 项 Workspace/root Session、多主体、Native/Browser HTTP 与冷 readonly Store，核对固定上界、准确过滤、空 Workspace、零读取事件/Model 和原身份；另核审批模式、改名、只读切换与 Run 终态不推进消息时间，新消息推进时间、queued/active/latest 与未知时间保留，不伪造 Model 成功记录。

[Session 管理 owner](sqlite/session-management/README.md) 负责 root 改名 CAS 和执行组删除意图；目录隐藏 tombstone，真实停止事实与只读历史保留独立。删除回执不代表所有外部效果已停止。

[Context 压缩 owner](sqlite/context/compression.README.md) 负责同 Model ledger 的摘要发布、覆盖范围、Fork 原来源和只读展开；手动压缩/reset 与最终 Run 结算同事务，不引入压缩状态机或默认模型窗口猜测。

Session 完整原始记录的只读导出与分块文本范围见 [export owner](sqlite/export/README.md)。SQL 冻结读集完成验证、完整下载 footer 和原 scope 媒体 EOF 是独立证明；导出不恢复或消费旧工作。

`@kite-ai/agent/sqlite` 的 `preflightSqliteStore(ProfileOptions)` 是启动准备阶段的只读格式预检：持有选定 profile 的外置 shared profile-use lease，返回 `absent`、`uninitialized` 或 `{ status: 'compatible', storeId, formatMajor: 1 }`。它复用正式打开的显式受支持 schema 与 checksum 校验，读取[所选 SQLite 引擎](../sqlite-engine.README.md)可见的当前 WAL 状态；不启动 Worker/Runtime/Model，不创建 profile、core.db、profile.json，不初始化或迁移业务表。准确 `0001-baseline` 和 `0001-baseline`→`0002-trajectory-facts` 两种结构可只读打开；其他旧 major／schema／checksum 明确拒绝。已存在的私有 `profile.json` 必须声明当前 major 1 与这两种结构之一的 `schemaChecksum`，在打开 SQLite 前拒绝不匹配的标记，不创建或改动 WAL／SHM；这只用于提前拒绝，数据库实际 major、完整 schema 与 migration checksum 仍独立校验。缺失该文件时仍沿原未完成建库路径核实际数据库。 写入端在 SQLite 提交后以同目录临时文件原子发布标记；Windows 通过原生私有文件入口在创建时设置描述符，核对并刷新同一文件句柄后才替换，不修补现有文件的权限。其他 SQLite 只读 WAL 发现可能建立空 sidecar，不改变原库／profile 字节或业务记录。启动准备允许建立 dataRoot/协调锁目录；status 发现入口仍不使用此函数。

未完成 restore journal、exclusive 维护占用、rollback journal、链接/非私有文件和未知/损坏格式明确拒绝。只读连接使用 strict close 后才释放 lease；若数据库关闭未获确认，返回 `store_preflight_cleanup_failed` 并保留该进程的 profile-use 锁，不能冒充已释放。`compatible` 仅证明该次观察的格式与身份，未来 launch 仍须重新执行正式格式和身份准入，也不是完整业务历史的健康证明。源码与发布 SQLite leaf 分别使用各自真实包内 migration SQL，不回退到源码树。

`profile.json` 的读取、文件元数据和 baseline SQL 读取错误不属于格式不兼容；只有解析失败、格式／指纹不匹配或明确的 SQLite 格式错误才进入 `store_incompatible`。公开预检将权限拒绝归为 `store_access_denied`，其他未分类故障（含缺少打包 baseline 和 I/O 错误）返回 `store_preflight_failed`。开发入口的第一次预检与 EX 锁下复查均须在读取故障时停止，不提示重建或移动健康 Profile。[开发入口回归](../../../../tests/isolated/unified-agent/development-desktop.test.ts)在独立进程中分别注入 manifest／baseline 的权限和 I/O 错误，核零确认、零备份、原库与清单字节及恢复后的原 Store 身份。复查用例让第一次预检在格式标记处拒绝，确保复查读取实际 SQL 时 schema 缓存仍为空。该夹具覆盖故障处理分支，真实平台 I/O 和完整启动由实际运行验证。

[启动预检测试](../../test/isolated/storage/preflight.test.ts) 验证真实空库/缺库、合法 Store 和 live WAL 的原字节与 Core 事实、未来/未知/破坏 schema/checksum、链接/权限/journal、第二进程锁，以及源码树外公开 leaf 的实际包内资产读取。当前本机证据不能代表其他平台或发布引擎资格。

Windows 原生私有 ACL 拒绝 `windows_path_security_denied` 在公开预检边界映射为 `store_access_denied`，不能归为格式不兼容或进入开发数据备份／重建确认。权限反例复用[平台夹具](../../../../tests/fixtures/test-filesystem.ts)：Windows 实际加入并移除外部读取 ACE，POSIX 沿用 mode；分别核真实私有验证失败、公开预检拒绝、数据库字节保持，以及恢复权限后重新兼容。重解析反例在 Windows 使用真实目录 junction，在 POSIX 使用文件符号链接，保留硬链接、journal 与锁释放断言，不依赖 Windows 符号链接特权。

2026-11-09，Windows x64／Bun1.4.4：上述预检整文件12项／77断言全部通过，覆盖真实ACL拒绝与恢复、链接、两类journal及拒绝后的EX使用锁释放。[开发入口整文件](../../../../tests/isolated/unified-agent/development-desktop.test.ts)11项／185断言通过，另1项macOS专属跳过；新增实际公开ACL下零确认／零备份及原库字节保持断言。Store schema、数据格式版本和底层ACL准入政策均未改变，不据此授予其他平台或完整发布资格。

`sqliteStorageAssets()` 是同一公开 leaf 的纯 metadata getter，返回实际 `module`、`worker`、`baseline` 及完整 `migrations` URL 清单。`openSqliteStore` 的 Worker 与 preflight 共用这些实际选择，source/built 分别选择 main.ts/main.js，不由 Service 猜私有路径，也不把 module 的任意父目录当专用 runtime root。它不打开库、读取文件或证明候选目录身份；完整安装 candidate 的 host-only closure 证明归[Service 资产 owner](../../../../apps/service/src/runtime-assets.ts)。

## 原 active Run 的显式恢复

[Run resume 协议](sqlite/run-resume.README.md)将持久意图、Model 尝试、已确认结果与进程监督分开。同 Store 的真实 root 主体可显式恢复原活动 Run 及其 child 闭包；原 Run、carrier、结果和子期限保持。没有派生 Tool/Job 的 running/dispatching 或 failed/incomplete Model 结束旧尝试后使用新 Execution，partial 保留。自动压缩 pending 不进入上下文，发布后的原点继续使用。可信 Tool 只有提前声明并封存版本化 continuation 时才可通过 resume 接回原操作；普通 Tool/外部 Job 的未知效果仍拒绝自动重放。

只读预检和原申请回执查询先于恢复工厂。同 ID 已登记 accepted 或 applied 意图只返回原回执，不重新准备、派发或执行；同 ID 改变原 Run／epoch 等意图冲突。内部 `RunResumeInput.expectedOwnerGeneration` 做持久 epoch CAS，公开 HTTP 不接收客户端 generation，由 Service 查询原回执或当前 Session 推导。`before_model_dispatch`、`tool_calls`、`completion` checkpoint 封存当前 Run 读集摘要、原 selection 与初始化状态；Runtime 另核完整 Model 正文和原调用身份。

正常写事务通过当前基线中的 recovery audit 维护增量恢复证明：trigger 保 OLD/NEW 身份及资格依赖，原子认证变更并推进单调序号。健康证明的首次冷读只审当前前沿与未认证增量，不扫描累计已认证历史；无事件 SQL、历史删除/移动和未知效果仍失效或阻挡，最终 CAS 不依赖通知 cursor。新 Model 的 version 1 continuation 保原来源请求和失败计数，大正文沿原 Artifact 完整核验；旧记录仍用私有200项历史页。新版失效证明回退仍完整审计，不提供旧库升级，B-tree、实际 live 树和必要来源成本各自保留，准确边界归[协议 owner](sqlite/run-resume.README.md)。

begin 取得真实 root OS 锁并登记受限 RunResumeLease。Runtime 按实际 carrier/父 Run 顺序准备全部可信绑定、权限 ceiling 和 record read-set；最终 commit 核完整组摘要和配置后原子交接 planned/continuation frontier、child carrier 与原监督祖先的 generation。已知终态只改变监督所属 epoch，不改变状态、结果 revision、身份或 attempt；未闭合纯 Model 另保存失败结果。Host 先登记原操作，唯一 Loop 再继续；实际 Job 观察、槽位、取消与 Run binding lease 共用正常路径，子超期先结算。

[冷启动权限恢复](../../test/isolated/recovery/run-resume-configuration-compatibility.test.ts)使用真实 SIGKILL 核对原人工卡、旧 owner 世代拒绝、配置变化和单次效果。不得通过原审核模型重新生成许可。

会话恢复分别查询首次主对话和工作目录首次可用的主对话。逐条检查模型步骤的目录不可用标记，缺少标记时参考 Run 配置。首轮目录缺失时，后者用于恢复原工具定义及其归属，系统消息仍取前者。未出现可用轮次时不固定降级工具表。

新 Run 恢复以业务模型和工具配置、原 owner 世代及原权限卡为准。旧审批模型绑定不能产生许可。配置不兼容时不接受恢复。

所有四处具名 Run 创建事务捕获 `context_selection_id`；当前 selection 漂移拒绝恢复。`initialization_state` 持久区分 unstarted／started／completed：任何初始化回调前先登记 started，注册 requirement 结果与 completed 同事务提交，空 refs 也必须完成封存。恢复 completed 复用原 refs，不重跑回调；started 拒绝重放半执行的闭包；unstarted 只有零 Execution 时可进入原初始化入口。

独立 accepted `run.resume` 不进入普通 accepted 队列，不阻挡普通 owner release，也不被 Session interrupt 改成 needs_review。准备期取消或删除为新申请记录取消事实、保持 accepted/null，commit 随后拒绝；applied 回执保留已恢复事实，停止原执行仍使用准确原 Run 控制。Runtime 关闭等待准备和 binding 清理；未确认清理时不能宣称 lease 与资源已释放。

[Store 验证](../../test/isolated/recovery/run-resume-store.test.ts) 覆盖真实 SQLite 事务、实际 root 锁、公共 lease 投影拒绝、epoch/config/selection CAS、原 planned attempt／Interaction 保持、初始化三态、取消与事务故障回滚；SQL 修改仅用于明确标注的故障注入。[Runtime 验证](../../test/isolated/recovery/run-resume-runtime.test.ts) 使用所属子进程真实 SIGKILL、固定 Model 和独立效果 ledger，核原边界恢复与拒绝路径。业务 Run 事实可经 [原始导出](sqlite/export/README.md) 读取，私有 purpose lease 不导出。

Windows x64／Bun 1.4.2 的真实强杀、原审批、并行结果与完整历史验证入口见[恢复协议](sqlite/run-resume.README.md)。既有 length、版本化增量摘要与原完整审计回退保留；新增纯 Model、三种压缩边界、任务组与连续两次压缩强杀，不代表实际连续数周或全部平台资格。

## Job 核实的受限所有权

[Job reconciliation](sqlite/job-reconcile-operations.ts) 使用独立 `JobRecoveryLease` 和根 Session OS 锁，递增 generation 后只允许原命令的核实派发与证据归档。它不是普通 `OwnerRef`，不能调用原 Job finish、创建 Run 或启动其他操作；释放也不使用会被历史 unknown 阻挡的普通 owner release。Runtime 关闭必须等待查询与恢复 binding 清理，清理不确认时继续持有原资源。

`sealJobRecoveryManifest` 仅在原 Job 派发前保存不可变恢复身份。只读预检先核当前 Store、root 创建主体、原执行归属、原关联和 resultRevision，再进入宿主授权/恢复工厂。begin 与 query dispatch/finalize 事务重核原身份、generation 和当前控制读集；有活动 Run 或未中断的 live 派发时，先由显式中断核实原状态。不同根、旧备份 Store、无原关联不进入外部查询。

申请和证明沿独立 Command 保存，原 Job result 与 revision 不覆盖；Command 仅保存私有恢复配置/关联的摘要，完整私有 manifest 留在 Execution，不通过原始导出暴露。部分索引定位原 execution/revision；普通 owner acquire/release 只对准确原 Store/root/revision 且结果已知、监督 ended 的 proof 排除该 Job 阻挡，不放行其他未知执行。核实不消费结果，pending delivery 在最终事务抑制，原已消费引用保持。

独立 accepted 核实命令不进入普通 accepted 队列，不阻塞正常 owner release，也不被显式 Session 中断改写成 needs_review。取消只为新核实命令记录取消事实并保留 accepted/null；派发与证明提交均核这个取消状态，不能再完成证明或改写原 Job。

## Fork 记录的有限来源观察

`ReadContext.readForkRecordSources(localKey)` 只能从当前 Session/extension 的真实封存 anchor 推导祖先 records；不接受 foreign Session、Store、namespace 或任意原 key。Host 封存完整 `(extensionId,sessionId,key)` stamps 与三字段 binding，最终 `markDispatching` 在同 owned-write SQL 独立重建 applied Fork request/receipt、namespace provenance、原 revisions/origin/rawDigest、实际 selected Message origin/parts 与各层 selection/upper。prepare/execute/Query/context capture 后端口关闭，不向 Model Tool 开放；Action/Ask 的非 Message `next_seq` 不影响摘要。

可信 rebuild 可明确 opt-in `sourceScope:'namespace'`，纯输入额外含 schema-validated、递归冻结的同 namespace records，sourceKeys 由宿主固定；默认旧 group 形状与 keys 保持。共同读集64 identities/32KiB、观察图1MiB/64层及8192 Message/parts边界全部明确拒绝，不能截断后声称完整。source revision/rawDigest 偏离 Fork snapshot 即 unavailable，历史 metadata必须由业务完整 snapshot保存，不猜旧版。它不开放祖先 Execution/Run/Artifact、不转交 approval/grant，当前Action仍独立授权；现有 record observer不能代替后续 sealed readonly media合同。

[真实 Store/Host tests](../../test/isolated/storage/fork-record-sources.test.ts) 新18/94与同生产五文件42/381分别证明两层/63层Fork、null0、64记录边界、foreign/cycle/budget、callback关闭及等待来源/receipt/Message漂移的最终SQL零adapter。owner见 [Fork](../extensions/fork/README.md)，理由见[sealed record观察](../../../../.agents/notes/implemented/architecture/2026-10-03-sealed-fork-record-observation.md)。

## Session 日志元数据只读观察

[Session logs owner](sqlite/session-logs.README.md) 在原 change_event payload 中保存私有版本化 append 元数据，公开 getChanges 保留原 payload。若会话级 `message.updated` 原 payload 为空且日志含可核实 v1 时间，仅提供 `updatedAt`，与会话目录使用同一持久时间。Store 只提供准确原 Session/subject 的固定 upper、有界只读页；旧元数据不可用，不从当前状态补历史。Model 导航只指向原持久输入绑定，不读取正文或授予执行权。无 schema／format 变化，原备份恢复字节契约保持。

## 普通 Action 的完整执行组边界

可信 `ReadContext.readExecutionGroupSafety()` 绑定实际 Store、调用 Session 和 root 创建主体；`requireExecutionGroupQuiescent()` 仅在普通 Action 的实际 prepare 中注册当前静止谓词。它遍历实际 root 父子树并交叉核 root 标记，读取所有 active Run、accepted/needs-review Command 与各类 planned/dispatching/running/unknown Execution，包括 runless 和 detached 工作；既有准确 Job reconciliation 证明沿原条件复用。只排除原 Action intake 与最后核验的准确 carrier，不接受扩展提供 root、主体或任意 exclusion。旧 `readRunExecutionSafety` 的单 Run 语义保持。累计Session/Message/Part完整流式读取；每类实际active Run、pending Command、unfinished Execution保持8192项安全边界，超出或树关系不可闭合返回unavailable/denied，不以局部结果宣称完整静止。

Host 自动封存 prepare 中 session namespace 的 `records.get/list` 完整原投影摘要和 revision，缺失与分页 absence 也属于最终依赖。getter 随 prepare 结束关闭。Ask、权限和普通 freshness 完成后，只刷新已注册的当前执行组静止谓词，原记录读集与原 `contextRevision` 不替换；`markDispatching` 在原 OwnedWrite 的短事务内重复检查记录与完整组事实。`contextRevision` 绑定全组真实 Session/selection、完整消息和 Part revision，不把本 Action 的 Command/Ask 分配水位当上下文变化。先拒绝非静止组，再拒绝原上下文漂移；重新读到“目前静止”不能批准未在原 prepare 中消费的新历史。原active/pending/unfinished安全域保持8192项有限闭合边界；累计已完成Session/Message/Part不以该数额拒绝。

新版权限检查是原 Session 内的无 Run Model，不创建审核 child Session，不建立子会话上下文排除规则。原全组 Session、完整消息和 Part revision 都参与 `contextRevision`；真实 Model/Ask 期间新增、替换或漂移的业务上下文仍使原 pin 拒绝派发，不能用后来静止洗掉 prepare 时的依据。旧 child 审核的纯用途闭包、消息重建和上下文排除 reader 已移除。真实[检查上下文回归](../../test/isolated/execution/guarded-check-context.test.ts)保留这些漂移负例。

普通空读集不扩大 authority，子 operation 保留父 provenance，但不继承原 Action collector 或 guard 授权。Action 已通过最终原读集核验并进入 adapter 后，合法业务写入可以消费自己的 prepared missing-record；后继 Job 仍核原外部 source 和自身独立权限/read-set，不重新用父的旧 absence 否定父刚完成的合法写入。外部 source 在 Job Ask 后漂移仍在 adapter 前拒绝。普通 Query 缺省绑定实际当前 Store，显式 expectedStoreId 不被替换，缺 subject 的私有读取仍拒绝。

`inheritsActionSource` 沿实际 parent Execution 与 Operation Command 证明同 Store/Session/rootWork/主体的 runless 来源，最多 64 个节点（含当前与原 Action），核每个真实请求、取消边、已派发祖先及原 prepared input。多跳 Tool→Job 仍只继承 provenance，不获得父 collector/guard。准确 `authorizationCheckSourceTarget` 与 `internalModelSourceTarget` 核实的内部 Model 只继承原来源，不批准 target，也不取得父 collector／guard；不再为旧审核 child 放宽未派发祖先校验。链断裂、循环、漂移、65 节点或注入父读集均拒绝，原权限、Ask、freshness、requirements 与控制 revision 继续核验。实际 [来源链回归](../../test/isolated/storage/action-source-inheritance.test.ts)与 [Runtime 审阅回归](../../test/isolated/execution/authorization-check.test.ts)分别负责 Store 负例和真实 Model＋独立人类批准。

runless Tool 操作沿用父执行的完整决策来源；只有实际 Run 中的 Tool 记录自己的恢复版本。子 Agent 通过嵌套操作尝试调用根专用的邮箱观察工具，仍由原权限检查拒绝，普通工作可继续。见[子 Agent 作用域回归](../../test/isolated/child/single-level.test.ts)。

原 Action `decision_source_json` 中闭合、宿主创建的 `execution_group_quiescence@1` guard 与原 Store/Command/definition/prepared input 绑定。已提交 dispatching/running carrier 是持久的同 root fence：新 Run、普通 Execution/operation、child 激活、压缩与恢复派发不得跨越；已接受申请仍可留在原队列。Job report 原结果仍可落定，只有实际后继 Run 创建被挡并保留 deferred 申请。取消请求不释放 fence；已知实际终态释放，crash/unknown 和冷读不自动解除。其他 root 独立继续。该边界防止受监督的新效果进入正在执行的 guarded Action 窗口；它不把 SQLite 与外部文件或不合作进程的 I/O 变成原子事务。

[真实组边界测试](../../test/isolated/storage/execution-group-dispatch.test.ts) 使用实际 SQLite、Host Action、独立 Ask、原 record writer、冷 readonly Store 和实际 child activation，核 final capture 后受理新工作零 dispatch/event、同 JSON 新 revision 和列表 phantom 拒绝、准确 self/主体、unknown/取消不释放、另一 root 继续以及完整 child/runless 范围。业务叶仍负责登记全部不可变 point、mutable head 和业务相关记录；只读取静止投影而不注册谓词不能取得物理执行 fence。

原上下文 pin 的实际十例 58 条断言及四文件邻接 26/308 分别验证 Ask 自身可继续、另 Run 完整消息或 selection 变化不能刷新掉原 pin。独立[未见扩展](../../../../tests/isolated/unified-agent/extension-unseen.test.ts)以公开 leaf 实际核准备缺失项被合法写入后仍可创建 Job，外部 source 漂移零 adapter；它的完整五例 294 条断言与十一文件 47/631 邻接不代表所有扩展或整个 E14。取舍见[原读集与完整组 fence](../../../../.agents/notes/implemented/architecture/2026-10-03-guarded-actions-pin-original-context-and-group.md)。

新增 immutable readonly source delegation 与上述 live records observer 各有范围：明确 `sourceReads:'declared'` 的可信 rebuild 通过有限准确源声明封存 Execution/Run/Model input/output 和 Artifact refs，读取只能从 current Session/extension 的实际 anchor 打开，不能指定 foreign scope。`openForkSourceProjection` 保留完整 ancestor aliases 与原来源身份；最终 Fork SQL 复核真实 Run/Cmd/Model/Tool、完整请求摘要、namespace/source stamps 和 source-root quiescence。immutable projection 不跟随 Fork 后的 mutable head；来源root的tombstone仍允许存活Fork按原证明读取未清理历史，当前namespace必须未删除，已清理来源拒绝。GC保留存活Fork的完整祖先依赖，ordinary Artifact/foreign readers 没有新授权。最终新文件 [20/313](../../test/isolated/storage/fork-readonly-sources.test.ts) 与此前相邻七文件62/601分别验证，最后深度/全文断言仅新文件重跑。当前合同与持久理由见 [Fork owner](../extensions/fork/README.md)及[封存只读来源 Note](../../../../.agents/notes/implemented/architecture/2026-10-03-sealed-readonly-fork-sources.md)。

私有 checker 的完整 ModelOutput 不能用 preview 代替。Core 在完整 EOF／stop／零 ToolCall 后经可信工具解释器生成[统一 v1 回执](../authorization-check-output.ts)，内联和 Artifact 都核行为绑定、目标 Execution／attempt／inputDigest、封存输入和完整输出摘要、通用 answer；Artifact 另核原 scope／MIME／hash／size 与私有发布出处。Worker 只消费该原回执，不调用解释器或解析工具领域格式；普通 ToolResult／Extension records 无法自报回执。缺失、错绑定、不完整输出和迟到回执失败关闭，冷读不产生模型调用。当前验证归[非内置格式回归](../../test/isolated/execution/tool-behavior-review.test.ts)与[完整输出回归](../../test/isolated/execution/authorization-check-complete-output.test.ts)。

## 跨会话原 Job 目录

[子会话创建](sqlite/child-operations.ts)在新建会话的事务中将从零开始的 `iconSlot` 写入 `operation.agent` 的内部命令回执。同一父会话按不同子会话的首次派发顺序计数，已删除子会话仍占位，续派不占新位置。命令序号还包含其他操作，不能直接用作头像序号。[单条执行读取](sqlite/child-display.ts)对成功的内置创建工具关联原派发，旧回执缺少序号时按原派发之前的记录还原。该投影不修改历史记录、模型工具结果或派发权限。

`listBackgroundExecutions` 的可选 `includeSourceTool:true` 在原目录事务中投影直接父 Tool 的 `sourceTool:{id,definitionId,definitionVersion,background?,continued?,agentTarget?}`，连接同 Session、原 origin Store 和 root work 的 Tool。准确的父 shell.execute@1 原输入可证明 `background:true`。其持久回执返回数字会话、准确指向原 Job 且当时仍活动时投影 `continued:true`。内置创建子 Agent 的原 carrier 由同一 scope 的创建命令序号投影 `agentTarget`，与协作工具使用的稳定目标一致。目录不输出输入、结果、引用或授权正文。默认或显式 false 时不增加该字段，既有闭合目录响应保持。父级不是 Tool、缺少可核实来源或旧响应无此字段时，不补造来源。来源是只读事实，不授予操作权；Desktop 可由准确的后台启动或会话交回事实展示原命令。缺失来源时保留原目录语义，`cancelWithParent` 只表示取消边。SQL 格式和原 Job 生命周期保持。

带有 `rootSessionId` 的目录读取可选 `projection=children` 或 `projection=environment`。前者读取子任务载体，后者另外读取由原 Shell 来源证明的后台命令，包括已打开的 Shell 页签仍需核对的终态。SQL 在分页前应用投影条件。固定游标、主体和父子证据仍由同一读事务校验。默认完整列表和精确执行读取沿原合同。

待处理输出收集按根会话树查找已接受命令。派发和恢复检查保留未结束执行的完整局部索引条件，再区分运行中与结果未知，避免按执行 ID 遍历无关历史。解析子任务归属时，同次读取复用已取得的来源命令，仍核实首次启动和后续派发凭据。

限定根会话的后台目录分页先确定可见会话，再按会话和 rowid 范围读取执行记录，避免每次刷新扫描其他根的历史。指定单个执行或跨根浏览仍按原查询计划读取。授权材料中，同一 Run 的多个已读文件在一次读取内共用该 Run 的文件工具版本集合，不跨请求复用授权结论。

`listBackgroundExecutions` 在短只读事务按原 Execution rowid 的 Decimal64 顺序读取全部 `kind=job`，包括普通 Job、child/task carrier 和后代 Session 内的 Job。先按真实 root `session.create` 主体、原 source／root-work Command 主体、出处与序号、实际 parent ancestry 全程未删除状态与可选 Workspace/root/Execution 过滤，再按固定 upper 和最多200项分页；后代还核原 child-start request 与 carrier、来源和根工作绑定。当前 Store 用于准入；旧来源只在 root creator 原出处已经不同于当前 Store 的准确恢复根内接纳，不为普通根放宽来源。重复恢复保留期间各 Store 的真实来源。`limit+1` 判定准确 EOF。只返回原身份、状态、attempt、result revision、delivery、取消事实和有限 Session/Run metadata，不读取大 input/result/config/reference 正文。runless Job 的 `run` 沿原 parent Execution 链找到原父 Run；`childRun` 只查 `child-start-{execution.id}`，原 child-start Command／request 必须准确绑定载体，已有 reference runId 必须一致，不选择最新 Run。

首页 `snapshotCursor` 与 items 来自同一事务；续页带该游标时，metadata 改变返回 `directory_changed`，不修改业务、ACK或输出。HTTP/SDK 完整扫描在此冲突时丢弃前缀并从头重读，保当前 Store/subject 准入。[实际 SQLite/HTTP 测试](../../../../tests/isolated/unified-agent/background-directory.test.ts)覆盖超200条、nested child、后来无关 child Run、fixed upper、主体/删除过滤、公开物理恢复与只读计数。此 API 证据不替代 Native 实际窗口资格。

目录的父 `run` 与 `childRun` 按已发布字段单独投影，包括核实后的 `carrierExecutionId`。汇总续轮的 Turn 归属继续由 Run 详情提供，目录可以读取在该续轮发起的派发及同批其他记录。

[取消操作](sqlite/cancel-operations.ts)在首写前解析完整目标、attached 扩展、准确 child Run／Command 及待取消输入，并要求每个 effect 的 Execution／Run／source 属于当前 Store。新取消命令不能修改旧来源历史；范围混有旧来源时整项拒绝，零部分写入，期间新工作可按准确当前目标停止。既有原取消回执的相同请求仍只返回原记录，不重做效果。

同一 Profile 的 SQLite Store 在投递命令写入前，以共享原生文件锁串行准入相同 Command ID。每个 ID 独立持锁，共享分片只保护锁文件的打开与回收。新停止命令持锁查无原回执后才能触发准确本地取消，并持锁到持久写入返回。已有回执沿原事务核验重放或冲突。取消事务记录实际受影响的 Run 和原 Command ID，回执的用户归因以持久停止记录为准。只取消一个 Tool 时，整轮的来源保持原有归属。[SQLite 写锁回归](../../test/isolated/execution/cancel-writer-wait.test.ts)覆盖写锁期间的本地停止、跨 Store 同 ID 竞争、重放及其他作用域。

Runtime 从已提交的完整模型回复取得原调用，Store 在 `finishRun`、冷恢复后新输入准入和显式中断事务内复核 Run、模型输出和消息绑定。已停模型批次的未派发调用由该批次的原模型输出和调用 ID 验证，可为参数不可解析的调用补一条工具消息。普通恢复仍校验工具输入摘要。结算认原审批绑定及停止前已应用的 `interaction.answer` 回执，先保存的拒绝保留 `approval_denied`，停止后才保存的答复按停止结算。已有结果保留原证据，派发后丢失执行者按原恢复规则处理。模型按原有调用顺序取得配对回执。[Responses 请求回归](../../../../apps/service/test/isolated/responses-loop.test.ts)、[强杀历史回归](../../test/isolated/recovery/history-followup-runtime.test.ts)。

## 持久权限模式

用户 MCP HostMutation 的 Add 声明与认证回执沿[共享有限语法](../config/mcp-entry.ts)验证：持久记录可保结构化 argv、非秘密环境值及环境引用名称，不能携已知敏感 literal 或任意环境对象；环境引用认证只保存 `environment` 分类和有限状态，不保存实际值。闭合范围、原请求摘要、冷查询与终态一致性继续由 [host-mutation-operations](sqlite/host-mutation-operations.ts)核实，不增加 SQL 迁移或协议版本。

`permission.mode` 控制只接受 `accept_edits`、`auto`、`full`。写入校验发生在创建 mutation 之前；读出既有控制、幂等回执和冷只读路径同样验证模式。旧 `ask` 记录以 `invalid_host_control` 拒绝，原行和 cursor 保持，不静默改为其他策略。`getHostMutation` 在只读事务提交前解码，保留原拒绝原因。完整 [控制测试](../../test/isolated/storage/host-controls.test.ts)与[派发测试](../../test/isolated/storage/host-control-dispatch.test.ts)核验三策略、CAS、幂等、旧模式拒绝与零 Tool 效果；用户策略由 Service 负责。

暂停后的原完成订阅沿 [继续资格 owner](sqlite/job-report-continuation-README.md)处理：真实 continue 决定同事务保存有限 carrier/start/subscription 依据，旧 suppressed report 保留历史，新 `job.report.continue` 仍由既有 Source/ack 事务唯一接纳。原停止、unknown、Rewind 与 fence 不因继续而解除。

## 子 Agent 的首次激活复用

[首次激活证明](sqlite/child-first-activation.ts)的 `prepareFirstActivation` 在新 carrier 写入前核旧 carrier 已取消、从未派发、无 reference、准确 rejected `child.start` 回执及 child Session 尚无 Run，也拒绝未知执行。新 operation 与 `child.start` 封存相同私有 `firstActivation`，保原 Session 创建血缘和旧取消事实；`predecessor_execution_id` 指向旧 carrier，但 `after_run_id` 仍为空，不伪造前驱 Run。普通已有 Run 的后继合同不变。

`verifyFirstActivation` 供 activation、邮件采用、冷 `attachGroup`、后台目录、Run 和报告读取共用，核原 Store／主体／父子／工作／配置／selection、请求摘要与准确命令链。同工作背景只引用该工作最初已取消委派，新工作不带旧背景；新输入独立保存，旧 queued 引导不复活。邮件仍按准确工作及 seq／completed cursor 双上界采用。缺失、篡改、已派发或未知事实不取得首次启动或恢复资格。真实用例入口见[Task owner](../extensions/task/README.md#后台工作消息和引导)；冷只读检查不启动模型。

## 统一消息接收

[Agent 事件观察](sqlite/child-query-operations.ts)先核 Store、会话和主体，再按具体上下文选择及排序去重后的 carrier 集合查已提交的内置 `task.events@1` 回执。成功的 Execution 结果和原 `toolCallId` 对应的 Tool 消息在同一事务中提交，续读取该范围内已提交位置的最大值。邮箱观察只读，回执提交前可重新读到同一事件。较早位置超出保留窗口时，从保留边界读取并报告 `history_gap`。旧回执没有 Runtime 位置时，从当前可用记录开始。观察位置存于现有回执，随 SQLite 重开恢复。

无参等待的 `listRunAgentWaitRefs` 以原等待 Model 的 `completed_cursor` 固定范围，核对同一父 Run 在此前成功受理的原内置创建、启动新子轮的继续任务和准确子 carrier。终态仍在原集合中，同模型批次与之后的派发不进入该集合。活动 `SessionState` 使用同一查询投影 `agentWaitDispatchIds`，明确的 `[]` 表示已核实的空范围。原 Tool 输入和保存回执保持各自来源。[Store 范围回归](../../test/isolated/storage/run-agent-wait-refs.test.ts)

[Runtime](../runtime.ts)以 `receivePendingInputs` 串行汇合原用户输入与[Agent 邮箱](sqlite/agent-mail-operations.ts)。用户引导继续使用 `applyInput` 与原队列／前驱校验，普通 Agent 消息和最终结果共用 `listAgentMessages/receiveAgentMessages`；用户引导等待原前台 Tool 批次收尾，低信任 inbox 保留自身接收与来源语义，Agent 数据不能撤销尚未派发决定或产生工具批准。

新的 `agent_completion` 在 carrier 终态事务中，将原唯一 `job.report` Command 封存 `mailboxVersion:1` 与原邮箱目标列。`job.report.continue` 继承同一协议。两者仍保原稳定 ID、父会话准入与 Run origin，由[结果邮件证明](sqlite/result-mail.ts)核准确 child／carrier／revision／订阅；新项不进入 `listPendingJobReports` 的旧扫描，没有第二条 accepted 命令或新增表。未标记旧报告与非 Agent Job 保留原读取、应用和恢复协议，读取不补迁移或重新排队。

[通知准入](sqlite/job-report-operations.ts)读取派发父 Run 已封存的 `snapshot.agentCompletionWake`。空闲时，同批策略等待原父轮和相关父轮直属且已受理的报告载体结算，原变更订阅在末项结算后唤醒候选报告。默认派发在控制读取核验后封存可复用的自动续轮许可。交付核对原 Tool、载体、订阅和结果修订。历史许可和保留交付复核的可信策略继续沿原授权路径。批次回执的待接纳计数和模型所见的等待状态来自同一次接纳，其中已核实的单项取消也可交付。没有空闲续轮许可的报告由符合资格的活动轮接收。用户输入优先、根停止和未知效果恢复围栏继续生效。[同批只读汇总](sqlite/child-batch-summary.ts)在同一原父轮的直属批次终态转换时核实全部成员及原交付许可。至少一项成功且一项结果未知时，按原 Store、Session、父 Run 唯一持久化只供历史展示的引用回执；查询同一结果修订并显示状态、可信失败原因及有限的成功正文。它不是报告消费、上下文 Source 或新 Run，不参与模型输入，不解除执行围栏。

[跨父轮汇总](sqlite/agent-report-groups.ts)在已受理的内置续作控制回执中封存准确原派发和前后父 Run。组查询核原 Store、主体、上下文、配置及真实续作和停止边界。空闲时等待关联的直属派发结算，优先由最新有资格的相关父 Run 启动汇总。每份跨原父轮接纳的报告各自核对原派发许可及相应交付策略，保留原父 Run、来源、结算和接纳回执。已经接纳的报告、普通发信和未关联的新任务沿各自记录处理。显式冷恢复仍按原恢复授权与执行资格核验。

[自动汇总的会话轮次](sqlite/agent-result-display.ts)与报告接纳同事务封存在报告回执。根会话按已落库的最新用户首消息选定所属轮，核原 Store、主体、上下文及准确的 `run.start` 或 `input.follow_up` 命令。自动汇总执行段继续使用本次实际 Run，报告保留原派发和 Source。执行段和历史通知从同一个回执投影可选 `conversationTurnId`。读取按原 Source 范围复核用户首消息，它的序号须早于该 Source。后来的用户输入不会改写所属轮。缺少归属事实的旧报告保留原历史，冷读和分页无需补写。

邮箱以 `kind:message/result` 区分两种内容。普通消息只从成功 sender Tool 的原 Artifact 发布实体 Message；结果从可信 carrier 发布既有 `result_ref` Source，不额外写普通正文。结果的逻辑作者是原 child Session，`receivedSourceId` 与普通 `receivedMessageId` 分开保存，禁止把 Source ID 填入 Message 外键。`receivedSeq` 取两类发布在接收会话中的真实序号，列表、等待和 received 回执均不冒充实际 Model 已读。

活动父轮从同一邮箱检查点接收结果。后继活动轮按原 Store、主体、选择、父子关系和确认事实接收邮箱中待处理的内容。通过稳定工具发送给父级的普通消息保留入队时的父轮和实际接收轮，原轮结束前未接收时可由后继轮接管。装配 after-turn 策略的宿主按原配置 lease、报告许可及接纳资格决定是否创建通知轮，缺少资格的结果继续留在邮箱。结果接收事务提交准确 Run／Source／consume／mail 回执。回执丢失只查回原身份，停止、Rewind、unknown 与冷缺绑定不取得新执行资格。

原 `applyJobReport` 保留为结果发布事务及旧恢复适配；新 Runtime 接收和 idle 调度均通过邮箱入口进入它。结果气泡由真实 idle 续跑的原 Source／回执证明投影。其 `Message.createdAt` 取自同一发布事务中写入的续轮 `started_at`，刷新和冷读复用原值。active 接纳在结束和重开后不补气泡。取舍见[统一接收决定](../../../../.agents/notes/implemented/architecture/2026-10-23-unified-message-reception.md)。

普通邮件的物理 Message 继续保存原内部占位与 mail source ID；公开 [Runtime listMessages/getView](../runtime.ts)通过 `publicAgentMailMessage` 只读展开原 Artifact，交付 system 消息、完整 content 和 `agentMessage`（原 mail ID、发送 Session／Tool Execution、名称、完整性）。来源须核原 `agent.message`、真实 receivedMessage／Run／selection、成功 sender Tool、原主体／Store／工作身份与直接父子关系，以及原 Artifact 的引用、scope 和字节证明。来源损坏返回无推断作者的系统不可读事实；正文不可读保留已验证作者并标 `contentComplete:false`，不退成用户气泡。公开视图不修改物理消息或低信任模型输入，也不增加 Source、Run 或接收回执；Native 把邮件留在实际接收轮次的原过程。

[普通邮件读取](sqlite/agent-mail-operations.ts)在模型装配取回已接收邮件时核实直接父子来源。子 Agent 序号按同一父会话中各直接子会话的最早委派命令顺序计算，从 1 开始。同名、重命名及续作沿用原序号，保留的已删除子会话仍占原位置。[模型输入](../model-context.ts)为父发子的邮件投影 `sender.relation` 和 `content`，源会话及执行用于内部核验。子发父同时投影名称、序号和来源字段。常规消息和 View 提供原正文及公开的来源投影。

[双向邮箱回归](../../test/isolated/business/task/mailbox.test.ts)核真实 Runtime 接收及 SDK 发往本地测试端点的两次 HTTP 请求。请求体分别含父 Agent 的 `sender` 和同名第 2 个子 Agent 的 `sender`，引用的发送者字段留在原正文中。公开消息读取返回完整正文和已有的公开发送者信息。该测试使用隔离 SQLite 与受控 Provider 响应。

[统一邮箱回归](../../test/isolated/business/task/unified-inbox.test.ts)核真实 active／idle 接收、用户引导、原消息与结果的来源区别、准确重收和冷读取；[报告事务](../../test/isolated/business/task/collaboration-report-transactions.test.ts)与[冷报告恢复](../../test/isolated/business/task/collaboration-cold-report.test.ts)通过实际邮箱收件故障验证整体回滚与提交后丢响应。普通邮件的 sender／Artifact 和 adopted 水位仍由[邮箱](../../test/isolated/business/task/mailbox.test.ts)、[后继采用](../../test/isolated/business/task/mail-adoption.test.ts)覆盖。

上述最终结果用例明确不发送普通邮件，核全库零 `agent.message`、仅一条 `kind:result`、原 carrier 完整正文／revision／Store 来源和每次后继实际 Model 请求中恰一份结果 Source。active 保持原 Run，接纳、收尾及冷读均无 `agentResult`；idle 当前授权通过时仅创建一个以原报告为 origin 的续 Run，公开完整结果与准确来源保持一致；拒绝续跑授权时零新 Run、Source、Model 或结果气泡。重复接收和三次冷投影不得改变上述身份或数量。2026-10-23，统一邮箱、报告事务、冷报告三整文件共19项／467断言通过；这组确定性回归与 [Desktop owner](../../../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情) 的正常最终结果真实模型窗口证据分别维护。

[邮箱展示回归](../../test/isolated/business/task/mailbox.test.ts)还核父子双向长多行 Unicode 正文及真实发送者、公开列表与 View 一致、原 Store 物理记录和模型输入不变、冷只读零请求／写入，以及同内部文案的用户输入不冒认、错 Run／损坏来源／缺 Command／损坏 kind／坏 Artifact 均不降级为用户消息。

2026-10-23，macOS arm64／Bun 1.4.2，`87944be7f` 加本次工作树：`bun test ./packages/agent/test/isolated/business/task/` 的 26 个整文件 132 项／2472 断言通过；输入、工作控制、Store／Runtime report 恢复、真实 report SIGKILL、输入检查点、派发准入和 child result 八个相关整文件 95 项／1000 断言通过。新邮箱六项实际回归另核结果到达不撤销正常 Tool、损坏协议拒绝及错误轮次重收不改投。八 workspace 类型检查、API 生成一致性、包／依赖边界、测试归属、定向 Biome 与文档检查通过。实际 Native 顺序与冷重开证据归 [Desktop owner](../../../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)；受控模型与本机测试不代替付费 Provider 或跨平台发布资格。

同日，当前默认 `deepseek-v4-flash`／chat-completions／medium／4096 进行真实 Provider 验证：[统一收件 live](../../../../tests/e2e/live/model/collaboration-unified-inbox.live.ts) 的 `U01-active-unified-inbox`、`U02-idle-continuation-denied`，加既有 `R12-all-optional-observers-absent`，共 3 例／16 次实际 HTTP 200 通过。U01 的下一实际 ModelInput 同时保留完整低信任普通邮件、原唯一最终结果 Source 和准确人类 steer 来源；原只读 Tool 成功一次，父保持原 Run，邮件中伪称批准／停止不形成控制。U02 在父正常结束后证明普通消息只排队，最终结果因当前 apply 授权拒绝而保留待收，零新父请求／Run／Source。R12 则核真实 idle 允许续跑的唯一新 Run 与完整子正文。三例完整 canonical 输入／输出已核对，冷读零 Provider。证据分别为 `dist/acceptance/unified-mail-live-active-20261023-4bd8cf51.json`、`unified-mail-live-deny-20261023-c585da13.json`、`unified-mail-live-r12-20261023-4e8cde20.json` 及各自 `.workspace`。此结果限 owned 工具／after-turn 策略；普通 Native 实际运行另暴露普通邮件公开展示和分组缺口，不能由上述 Core 通过推定界面完整验收。

随后普通邮件公开展示修复完成，`mailbox.test.ts` 5项／250断言、Task业务26整文件132项／2538断言，输入检查点／派发／child result／Runtime报告恢复四文件27项／375断言通过。上述 U01／U02 在当前修复上分别5次真实 HTTP 200复验通过，完整 canonical 父子正文已核；证据为 `dist/acceptance/agent-mail-display-live-active-20261023-79c8f632.json` 和 `agent-mail-display-live-denied-20261023-8e0a16b7.json` 及各自 `.workspace`。普通 Native 的发送者／完整正文／单原过程／冷读零副作用已另外真实复验通过，准确12请求与截图范围归 [Desktop owner](../../../../apps/desktop/docs/background.md#native-当前会话环境信息与子详情)。此前展示失败保留为修复前事实，不再代表当前修复的结果。

## 人类工作与完成报告事务

公开子结果通知的 `agentResult.name` 和 `completionBatch[].name` 均取自对应子会话的 `session.title`。空闲续作沿同一名称展示，并通过本次派发的原载体定位指令和报告。读历史时由同一投影读取名称。

[输入 owner](sqlite/inputs/README.md)负责公共请求、raw 人类输入、关联/选择/control revision 和唯一业务准入的分离；[安全交接](sqlite/human-work-handoff.ts)只在原准确 Run 的必要结果、计划条件、交互和未知效果都允许时技术收束。工作选择只门禁人类工作因果，不代替显式压缩或 runless Action 的原资格。等待与解释不持有 SQL 事务；原已派发效果与 unknown 始终按原执行域处理。

恢复生成新 Store 后，原 Command/Run/Message 保留真实出处并可按各自只读合同读取；当前选择、待决输入、最新输入与 Runtime 候选只取当前 Store 的人类控制事实。历史 A 不能成为新 Store 中 B 的默认目标，也不阻挡 B 的独立准入；同 Store 冷重开仍保原选择和待决边界。Fork 的封存历史证明分别核业务 origin 与 rootWork ID/序号，不将旧工作当前是否可执行作为历史只读资格。

[报告 owner](sqlite/job-report-operations.ts)在原结果终态保存时同事务登记唯一报告，接纳时以准确 result revision、Store/主体/原父 work/selection、当前 control revision 与取消/恢复事实核资格。active/idle 共用同一 Source/ack 事务：最终选目标，必要时建一个 idle Run，再保存 Source、consume Command、report receipt 和 delivery。C2 可进入 C1 唤起的同工作 R；不将 R.origin 当作每份结果的接纳身份。原 applied 重试只读原 target/Source，不能改投后来 Run。

[触发父续跑的子结果消息投影](sqlite/agent-result-display.ts)由 `listMessages/getView` 在只读事务共用。除真实 child carrier、原主体／Store／父子与工作关系、当前结果 revision／终态和准确 consume 证明外，必须核对同一 applied report 的 `idle_new_turn/report_started`、原 Source／execution／revision／selection／runId，且真实目标 Run 的 origin 必须是该 report。active 回执改标签仍不能冒认；当前 Run 是否活动不决定显示，原 active 接纳后来终态和冷读也不产生气泡。消息沿原 Source 的 ID／seq，不写第二份实体 message。`Message.agentResult` 给出具体 carrier、child Session／可核 child Run、名称及正文完整性。同批续轮已接纳多个准确报告时，`completionBatch` 按派发顺序提供准确 carrier、子会话、名称和终态。每个成员都须核对该续轮实际接纳的 Source 和消费回执。已由原父轮模型使用的报告留在原轮。该展示信息随原 Source 发出，普通 Job、内部 Model、pending／诊断及仅显式 Include 不冒充子返回。raw 历史保留已经发生的准入，不随当前 Model selection 擦除；Fork 缺原消费链时不推断。模型上下文仍读取原物理消息与唯一 result Source，投影不增加第二次投递或授权。大型 Artifact 结果仅展示原 content 并标记 `contentComplete:false`，完整读取沿对应 carrier。active／idle、伪造模式、事务、分页、冷读零写及身份反例由 [报告回归](../../test/isolated/business/task/collaboration-report-transactions.test.ts)覆盖，普通 Job 边界由 [child context](../../test/isolated/child/result-context.test.ts)覆盖。

嵌套报告在原 child Run 已完成、但其外层 carrier 尚在真实收束时，先以完整 report/start/subject/Store/rootWork/result revision 证明核准确祖先，仅保存 `report_deferred/report_carrier_active`，不创建 Run、Source 或 ack。deferred 的有限等待指纹包含准确 carrier ancestry 的状态及取消事实，真实终态提交后才重新准入；原配置 binding 保持。普通及继续报告的派发仍由严格 sealed ancestry guard 要求合法终态，取消、unknown、错关系与过期 deadline 不取得执行资格；不通用重试 `report_unverifiable`。[嵌套整例](https://github.com/ferqx/kite-code/blob/0dc1e3b7b8a316dc9226cc4e841186cc6486d34e/packages/agent/test/isolated/business/task/nested-after-turn.test.ts)用真实 carrier 最终提交门固定该窗口，并核零提前采用与最终唯一 Source/Run。

祖先origin按类型互斥证明：`job.report`／`job.report.continue` 必须以原receipt准确关联父Run并递归成功；关联损坏时立即拒绝，不从额外 `parentExecutionId` 退回child.start查找。只有准确child.start或既有follow-up分支可直接定位carrier。原整例新增两类破损report的克隆反例，同时核running准入和terminal严格入口拒绝，Run／Source零增加且原结果未被接纳；合法child.start对照仍在running时defer、终态后接纳。这是损坏记录的证明边界，不声称普通客户端已经能构造该记录。

[继续资格](sqlite/job-report-continuation-README.md)将暂停后的新资格与旧 suppressed report 分开。报告前继续绑定原 start/carrier/订阅，报告后继续引用原唯一结果；新 `job.report.continue` 仍核当前最终资格，停止/fence 不被抹去。QueueOnly 后继采用由[邮件 owner](sqlite/agent-mail-operations.ts)按准确 predecessor/selection/work 及 seq/completed_cursor 双水位保存；结果已含完整问题时只关联已接纳 Source，不制造第二份消息或 prepared 事实。

[事务故障与丢响应](../../test/isolated/business/task/collaboration-report-transactions.test.ts)实际触发 Source/ack 插入故障，核 Run/Source/consume/receipt 整体回滚与准确重试；提交后返回丢失沿原 target 恢复、零重复 Model。输入优先、ack 后停止、观察队列溢出和永不结算 observer 均由同一原事实验证，可靠结果不依赖 on*。工作控制及交接的 SQL 触发器、revision 竞争与准确范围由各自测试维护；只读查询不取得接纳、执行或恢复权。

## 会话状态核实与私有恢复边界

新版 Run 冷恢复要求实际审核 preset／预算、准确 checker 与工具行为 contractRef/configurationDigest 都能从原封存配置重建；缺失或不一致返回明确 `run_configuration_mismatch`，不推断旧缺省值。已完成检查只消费原统一 v1 回执，不调用当前解释器或 Provider，不重新准备材料、续审核期限或重放原效果。已存在且显式不支持的 Profile 格式头在 SQLite 打开之前拒绝；库内 major/schema 校验继续独立执行，不因格式头存在而放行。

2026-11-06，macOS／Bun1.4.4、独立选择的真实动态 SQLite 3.51.3：[配置恢复整文件](../../test/isolated/recovery/run-resume-configuration-compatibility.test.ts)14项／124断言通过。真实历史格式1的 approved/none 两个冻结 Profile 在 readwrite/readonly 打开前均被拒绝，原 Profile 文件名与完整字节摘要不变，也不新建 WAL/SHM；测试不转换这些输入。新版实际非内置解释器及 context 材料两例在 settled check／pending human 时 SIGKILL，冷只读零变更、v2 结果及原3000ms期限保持；准确恢复只执行原 Tool 一次，原检查与解释 ledger 各仍一次。缺 checker、checker身份／模型／预算、工具版本、缺行为与行为配置漂移八例均明确失败，原 Run 配置及 Execution 不变、零 Provider/效果；仅保留原 `run.resume_prepared` 准备事件。当前解释器在恢复实例中故意拒绝再次运行，测试不以重解释历史输出使恢复通过。这些证据不补齐其他平台、真实模型或安装发行资格。

[session-reconciliation](sqlite/session-reconciliation.ts)是 `reconcileSession` 的事务 owner，按准确 OS 锁、主体和 generation 结算整个主／子组。私有 `session_reconciliation` 与必要触发器包含在当前独立基线，不依赖旧0003迁移链。公开历史读保存的中断／未执行／未知事实，显式接续通过 savepoint 叠加与最终 CAS 还原原边界；详细合同和验证归[冷恢复 owner](sqlite/run-resume.README.md#会话恢复时的状态核实)。

原主体成功 Rewind 时，在同一事务先核当前 selection、完整执行组已结算且没有未知 Tool／Job，再由 [retireReconciliationForRewind](sqlite/session-reconciliation.ts) 完整验证旧 checkpoint 的来源、generation、组与原行读集，并与新 selection／Command 一起退休该准确边界。准备中的恢复 owner 仍拒绝 Rewind；校验仅临时叠加并回滚原 frontier，不恢复旧活动状态或执行。退休后的新明确 start／follow-up 可以正常开始，旧 Run 仍为 interrupted 且不可 resume；错误主体／Store／selection、损坏证明、未知效果及后续 SQL 失败均保原 checkpoint。[真实强杀与事务回归](../../test/isolated/recovery/reconciled-rewind-runtime.test.ts)覆盖新输入、旧恢复拒绝、子组未知效果、恢复 lease、双 Worker 选择 CAS 与整体回滚。

内部 Model 与通用子 Agent 分开建模：`authorization.check` 和 `session.title` 仅保存原 Session 的准确 Command／无 Run Model，分别由[权限检查](sqlite/authorization-check.ts)与[标题内部模型](sqlite/internal-model.ts)封闭写入。通用 planExecution 仍拒绝任意 runless Model。[独立基线](migrations/0001-baseline.sql)直接定义当前 execution 约束、索引和恢复触发器；Worker 资产只复制该 reviewed SQL 和明确列出的 `0002-trajectory-facts.sql`；不自动发现目录迁移。历史未受支持格式在只读 preflight 即拒绝，不执行旧迁移／清空或转换。

2026-11-07 本轮编号统一回归：20个相关整文件206项／2718断言通过，覆盖 Store build／preflight、维护备份恢复、真实历史 major 1 归档拒绝且全文件／sidecar不变、新版完整 v1 回执与旧同编号形状拒绝、非内置工具及冷恢复。伪造当前清单指纹的旧 schema 仍拒绝，未放宽最终校验。真实开发入口整文件10项／177断言含原 Main 三场景，TUI工作区信任1项／28断言通过；6545文件／9项目类型检查通过。当前本机开发库在独占、完整旧／新 schema 相同及原checksum确认后，只重标版本／准确checksum／清单指纹，26张表其他事实与Store ID不变；原 `bun run desktop:dev` 随后5.11秒就绪，准确原生窗口已实际核对。旧实模及历史报告保原来源与当时编号，这组验证不重授其他平台或发行资格。

## 会话模型路由偏好

`readLatestBusinessModelPreference` 只读返回当前选择内同主体最近符合条件的普通业务 Run 的模型注册 ID 与原 Run／Execution ID，不返回连接地址、凭据或历史授权。默认只接纳同源 Store 身份链、成功模型及完整 stop／tool_calls。普通对话通过 `includeUnsuccessful` 额外接纳已实际派发业务请求的失败或取消轮次。排除未派发、压缩、标题、观察和缺少事实的记录。恢复后旧身份链一致的记录只作偏好；调用方必须用当前配置重新解析并授权，历史不是派发许可。新会话和无可核验记录返回 null；读取不写库或推进事件游标。

`readHistoricallyConfirmedImageMembers` is a read-only manual-compression qualification query. It requires a caller Run in the current Store/session/selection/subject, and returns only validated member identity (source execution, 1-based ordinal, SHA-256 and size) from successful model executions in that same scope. Sealed request/result manifests must agree; observations require complete stop, no tools and a bounded low-trust note. Unknown outcomes and explicit rejection are not confirmation. No note, route, image bytes or authorization is returned. This historical evidence does not assert that the currently selected model has seen an image: the caller must separately validate destination equivalence and current authority. Ordinary route-bound delivery facts retain their existing semantics.

`readSessionModelAnchors` 在同一 Store、工作区和会话内定位第一份已派发的主模型请求和当前上下文分支的最近一次请求，排除压缩和图像观察。Runtime 通过原始输入快照核验正文和工具定义。来源正文已经归档时，先校验归属并展开原始记录。首份能力快照限制后续 MCP 发现的来源范围。切换历史分支后不复用其他分支的消息。

### 工作树创建与计划子任务回执

[工作树归属查询](sqlite/worktree-ownership.ts)按当前会话的项目核对已接纳的首发记录或已派发且成功的创建结果、真实路径和目录身份。删除时工具创建还须省略目标路径并匹配准备阶段的目录出生标记。没有足够证据时不推测归属。查询复用原表，不增加独立授权记录。

[运行安全观察](sqlite/run-execution-safety.ts)仅从当前 Run 的执行闭包提取已派发的直接 general 和 explore 子任务 ID。父工具下的子任务 Job 自身可没有 run_id。分别返回仍在派发或运行的子任务、成功回执与是否禁止完成提示。父工具或其他子任务失败不打断已有等待。计划层只核对未使用的成功回执，失败、取消、拒绝或结果未知仍阻止额外的完成提示。
