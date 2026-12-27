# CLI 与 TUI

新执行按[权限契约](../../docs/active/authorization.md)处理。Auto 只在危险 Shell Job 上按需核对任务授权。普通操作沿用本地权限。需要本人决定时仍显示原单次权限卡。旧模型审批状态仅供历史回放。快速模型的用途不再包含审批。

[CLI](host/index.ts) 与 [TUI](host/tui.tsx) 在本地显式选择项目的新会话中使用 Service 的 projectCommandId。显式重新添加已移除的项目时使用新 ID，已登记的同一目录复用现有项目。共享服务固定的工作区、无参数当前目录、恢复和状态读取均不据此授信。显式 --trust-workspace 保留权限控制回执和原范围。

## 生成图片的导出

[CLI](host/file-recovery.ts) 的 `files images` 与 [TUI](host/tui.tsx) 的 `/export image` 共用[原图读取与保存](host/image-export.ts)。用 `generatedImagesOnly` 读取原图专用列表，在同一 Store 和会话内按相同 revision 分页，核对交付标识、唯一文件名和原执行级 PNG 引用。通过 Client 校验原字节后独占创建 Profile 内新文件，失败清理未完成的副本。无目标路径参数，列表、导出和重试不派发生图。[参数回归](test/file-recovery-arguments.test.ts) · [导出回归](test/isolated/image-export.test.ts)

开发 CLI/TUI 在构建后由 `cli:dev`／`tui:dev` 使用已安装 Electron 的 Node.js，私有配套服务和开发 daemon 继承同一可信可执行文件。根正式入口的安装候选和验证边界见 [Terminal owner](docs/terminal-release.md)。

## 普通CLI生命周期验证

可重跑的当前入口见[CLI 宿主生命周期](test/isolated/host-lifecycle.test.ts)。Windows x64／Bun 1.4.4 的单进程探针确认，Bun 父进程用 `child.kill('SIGINT')` 会直接结束管道子进程并报告 130，CLI 的中断监听器未执行。子进程调用 `process.kill(process.pid, 'SIGINT')` 会直接退出 1，中断监听器和驱动的异常处理都未执行。

EOF 夹具保留真实管道关闭，Windows 由测试子进程通过 IPC 触发实际 `SIGINT` 监听器。交互读回执夹具在真实待审批响应即将返回时触发同一监听器。独立 Windows ConPTY 用例从终端发送 Ctrl+C，核对原命令的取消终态先于退出码 130。取消回复丢失用例核对仅提交一次取消，随后从原命令读到取消终态。同组用例同时核对另一 Service 所属工作继续等待，原工具未执行。

2026-11-10，Windows x64／Bun1.4.4，按原CLI计划排除61个TUI／Ink／PTY交互文件，执行34任务／74文件：25任务通过／9失败，235pass／20fail／26skip，整体返回1。原根批次41文件164项通过，包含原128条journal的300秒专用时限；未改原时限。9个失败文件的20个失败均在独立HEAD对照重现；Skill缓存诊断确认原5秒进程期限先得到143，后续EBUSY不覆盖该原错误。维护4项在同一发布依赖复制的symlink EPERM处失败，尚未运行CLI；其余旧问答schema、冷恢复断言、长输出时限和原生收尾限制保留，不宣称全量或发布资格。默认实际argv／paired的42个进程场景及标题取消／真实退出证据归[Service测量](../service/README.md#生命周期性能测量)；TUI候选仍未交付。本机原始证据已缺失。

## 会话历史读取

当前 [TUI Host](host/tui.tsx) 通过[会话读取器](host/tui-session.ts)分别读取执行、历史、操作准入和其他展示信息。首次打开会话按 View 的 `nextSeq` 上界分页读完整历史。支持 `message_changes` 的服务随后按变更游标合并消息更新和删除，保持同一条消息的序号；分页失败保留上一份完整历史，游标过期或服务不支持增量时重读完整基线。Host 持有单次事件流，断线先撤销活动与操作资格，再核实同一 Service 和 Store 后重开；[观察恢复](host/tui-observation.ts)在 ready 后重建读取基线并刷新原会话。[只读工作区观察](host/tui-workspace-observer.ts)也允许读取增量历史和核实连接，继续拒绝写入和未列入允许列表的方法。操作准入读取失败时，已经核实的历史仍可阅读。定向回归见[历史](test/tui-history.test.ts)、[会话读取](test/tui-session.test.ts)与[只读工作区](test/tui-workspace-observer.test.ts)。

2026-11-11，Windows x64／Bun 1.4.4，`83fcdcb87` 加当前 TUI 工作树。定向 11 个完整文件共 143 项通过。隔离共享 Service 的实际 80×24 PTY 连续观察 14 个变化帧，核对同序号正文更新时未增加完整历史扫描、断线时撤下活动提示并保留正文和草稿、重连后恢复观察、任务完成及正常退出后的冷重开。整个过程仅有一次原模型调用，TUI 未重发任务，重开后正文和草稿各保留一份。缺失工作区的只读增量路径由上述组合回归验证，共享 Service 的 PTY 结果仅覆盖其原工作区有效时的终端过程。本机原始证据已缺失。

2026-11-09，Windows x64／Bun1.4.4，`4a527742c` 加当时工作树的历史记录报告历史读取与[观察回归](test/tui-observation.test.ts)共8项／31断言，以及全仓 typecheck、公开 API、测试归属、文档结构／影响和跨包边界检查通过。CLI owned 全量运行出现本地 HTTP `network_outcome_unknown` 及临时目录硬链接 `EPERM`，宿主复验四个普通分片共205项通过／5项跳过，首个独占 ask-user-stdio 文件20项通过／3项失败后停止，失败涉及默认问答参数校验与 waiting_interaction。该历史记录未取得完整回归或真实 PTY 过程验收资格。

2026-11-07，macOS arm64／Bun1.4.4，源码3402文件／`2273a30b…a9ed`：普通 CLI stdio 与 TUI80×24 分别以真实 `gpt-6-luna/medium` 完成三模式计划人答，六个 Run completed、六个 Shell Tool/自身 Job 成功且各精确效果一次，零 failed/unknown Execution。每端5个唯一原答案（3计划及Manual两张工具卡），无 mode／重复 POST；Auto 各一次 low/default5000 reviewer（CLI1721ms、TUI2156ms），Full零工具卡／reviewer。CLI Manual与TUI Auto实际丢202并离线，原未知状态保留，恢复后查原 Command、不重答；TUI待计划时权限面板可达，取消 Full 确认仍保 Auto 与同卡。正常退出及冷读核 CLI 3Run/41Exec/5Interaction/19Command、TUI3/45/5/19全行摘要与6效果相同，无进程残留。32个CLI阶段及61个TUI viewport/ANSI阶段、`final-audit.json`／`network-audit.json`／冷前后摘要在本机 `/private/tmp/kite-luna-plan-business-terminal-a7b9146b-79ff-44e5-848b-36dd9ccaf782/`。本轮未另起任务补做活动 Ctrl+C，活动取消复用已有固定PTY／Native资格；不外推其他平台或完整安装。

当前测试夹具在隔离应用HOME前固定Rust工具链缓存，并按实际Windows ACL／junction／file URL建立测试前提；128条journal、四workspace构建与大正文等待按[测试体系](../../tests/README.md)提供硬件余量。恢复夹具持有同一只读WAL观察连接，逐原调用核SDK wire身份；[三类调用者强杀](test/isolated/caller-kind-crash.test.ts)整例预算现为120秒，仍核实际原生退出、原申请和零重发。下文既有30秒等记录对应原提交的实际资格，不代表本轮全部Windows或安装验收通过。

新建普通会话由 [ensureSession](host/index.ts)保存空 title 的未命名标记，再按[共享自动命名](../../docs/handbook/features/sessions.md#自动命名)由默认 Service 装配的 Agent 扩展保存可读名称。命名使用同一 Session 下无 Run 的内部 Model 调用，CLI／TUI 的原正文读取和模型展示接口保持；[真实 argv 回归](test/isolated/host.test.ts)核17MiB完整原回复、命名一次及继续／只读零额外命名。

原 TUI 的真实终端用例现在经[统一入口](../../scripts/run-unified-tui-system-tests.ts)完整运行在新 UI／Host／Client／Service／Agent 上。配套模式保每个 TUI 独立 Service 实例；显式 `--server` 才连接正式 Daemon，多个客户端可读取同一新 Store／Session，退出只断开共享连接。`/status` 的 stdio／unix／pipe 来自实际可信连接选择，成功配对提示还需核实原实例；不从平台名称猜连接，也不显示凭据、PID 或私有地址。

原 `readSession` 继续只读。CLI 的 [ensureSession](host/index.ts) 在原 Session／Workspace 核验后、继续已有会话前调用 `reconcileSessionState`；TUI 由 [Host port](host/tui.tsx) 在明确选中时调用，普通事件刷新与观察流重连跳过核实，只读 workspace observer 不获写入能力。失败不隐式继续任务，TUI 保历史并后台重新观察；普通会话不在消息区外追加错误或临时核对提示。Host 的 SSE 在原 cursor 身份下持续退避重连，原提交丢回应由控制器自动查询原 ID，不重复 POST。首次引导 POST 若明确返回 `input_target_stopped` 的4xx准入拒绝，原本地申请保存为 rejected，保留草稿并只读刷新；该窄分类不适用于网络丢回应、5xx或后续 GET 失败。活 owner 保持；后端结算与原 Run 接续归[恢复 owner](../../packages/agent/src/storage/sqlite/run-resume.README.md#会话恢复时的状态核实)。[CLI 准入回归](test/session-reconciliation.test.ts)核目标、工作区拒绝、只读跳过与失败停止，TUI 顺序由[选择器回归](../../packages/ui/test/tui/session-chooser.test.tsx)核对。

[草稿文件](host/tui-drafts.ts)在原 Scope 的写锁内核 CAS；两个编辑器的完整正文相同且实际版本不早于请求时，只返回原记录，不追加写入。不同正文、以空覆盖他人正文、未来版本及不同 Store／Workspace／Session 仍拒绝。正式 `/exit` 先准确消费控制命令，再保存其余草稿；保存失败继续阻止退出，后来编辑不能被恢复的退出命令覆盖。

历史 Kite Store9/11、State26 不作导入来源；原 Store9/11 旧格式转换按 D08 不适用，对应旅程改验当前 Core 的历史重开／维护，State26 保实际旧文件保留与新 Profile 隔离反例，不宣称旧格式兼容。当前新 Store 的校验、历史分页、重启恢复、维护及版本切换照常沿公共接口。三端 PTY／ConPTY 接线与[实际执行范围](../../docs/plans/unified-agent-refactor-v1-progress.md)分别记录，Win／Linux 实测仍后置。

MCP 终端隔离测试通过 [Bun 构建夹具](test/fixtures/mcp-bun-bundle.ts)匹配测试宿主的 Bun 入口和 SQLite 驱动。该路径只验证测试宿主，正式 Electron 制品需独立验证。

Source 审批 Host、完整安全分页和跨 Session 原申请 journal 已接入；新申请与历史读取的当前边界见[Source owner](#tui-mcp-项目来源决定与原申请)。同 Store 与错 Store 源码外键盘及当前完整默认图已通过，本片取舍和有限资格见[Source 决定](../../.agents/notes/implemented/architecture/2026-10-05-original-mcp-source-approval-intent-assets.md)。

新 `@kite-ai/cli` 的业务调用依赖 Client；宿主离线维护直接调用 Agent maintenance leaf。根 `agent` / `tui` / `prod:tui` 已固定选择新 Terminal 候选，开发入口仍显式使用 development profile。旧源码不参与正式/default/CI 调度；能力保真与三平台资格按手册和当前进度分别核对。

权限控制的薄入口位于 [permissions.ts](src/permissions.ts)。`getPermissionMode/getWorkspaceTrust` 只读显示当前事实；`setPermissionMode/setWorkspaceTrust` 接收明确原 Store、目标、commandId、观察 revision 及模式/default 或信任摘要的封存请求。`runNonInteractive` 支持 `permission-mode <session> {"storeId":...}`、`workspace-trust <workspace> {"storeId":...}`、`set-permission-mode <root-session> <request-json>` 和 `set-workspace-trust <workspace> <request-json>`，只接受该三项参数及生成契约中的闭合 JSON。保存成功的退出码 0 只证明控制事务已 applied，不表示创建或完成了 Run。失败为 1，结果未知为 2。

显式前台调用可使用 `createStdioPermissionReader(input?)` 配合 `promptPermissionMode/promptWorkspaceTrust`，导入或创建 reader 不读取输入。提示先显示准确原身份、CAS 版本与实际读取范围，再接受一行明确选择；模式可输入 `accept_edits/auto/full`（请求批准／自动审核／完全访问），加 ` default` 才修改用户默认值，信任使用 `trust/untrust`。子会话只读展示继承的根模式；需要明确选根才能保存。EOF、空行、未完成行、无效 UTF-8、超过 256 字节或未提供的选项均返回 not_submitted/3；Ctrl+C 返回 130，`dispose()` 释放本地监听，均不创建控制意图或取消工作。响应丢失只用原 commandId/Store 查询 `lookupPermissionOutcome`，不重发、不刷新授权后换版本提交。CAS 冲突保留原选择与请求，下一次选择须由用户明确发起。

[permissions.test.ts](test/permissions.test.ts) 启动公开 production `Service main` 的真实 paired 子进程与临时 SQLite，验证默认保存、信任/撤销、竞争 CAS、EOF/取消/输入边界及严格非交互参数，Run/Execution 数量始终为零。实际写入提交后强制关闭自有 socket，CLI 仅查回原回执，数据库只保留一次控制写入；与 HTTP/Native Client 三文件组合 12 tests、113 assertions 通过。此可调用接口尚未切换正式 CLI/TUI 命令或构成 PTY/三平台终端资格。

[src/index.ts](src/index.ts) 提供 `run`、`invokeExtension`、`queryExtension`、非交互 `runNonInteractive` 与当前前台操作的 `withCtrlC`。launcher 注入已经选择并准入的 Client；参数不包含 token，CLI 不复制 Runtime 或配套进程协议。非交互参数为 operation、sessionId、JSON request；query 另带 extensionId/queryId。

输出分别打印 `accepted <原 command ID>` 和真实 `terminal`。HTTP 202 不产生成功退出；CLI 查询原 Command 与其 Run/Action Execution，准备下一 attempt 的 predecessor 终态不能冒充本次完成。退出码：0 成功、1 失败、2 结果未知、130 用户取消/已确认取消。缺省前台等待没有隐式总期限；只有明确提供 `timeoutMs` 才限制本地等待，超时不取消已受理的 Service 工作。等待超时及网络结果不明保留原身份，不重放意图。

普通输入已封存为需澄清时，CLI 输出原 command ID、完整 clarification 及准确解释出处，以 `needs_clarification`／退出码 3 返回。公开命令保持 accepted、业务 Run 为空；JSON Work 的 outcome 不把解释轮当业务 Run。它不进入审批 stdin、不制造 Interaction、不取消原工作；重新观察只查原输入，后续由新的真实输入澄清归属。此已知待输入状态与结果未知、真实待审批分别处理，配套／共享宿主沿原退出生命周期收尾。[回归](test/ordinary-command-http.test.ts)核真实 HTTP/SQLite、冷 GET-only、无替代提交和原待决范围。

Ctrl+C 保存中断意图，并用原 `expectedStoreId`/commandId 精确提交一次 cancel；即使尚无 runId，也不取消别的当前 Run。执行终态与 cancel 受理分开输出。`CommandOutcome.cancellationAttempted` 只在实际尝试提交原取消请求后为 true（丢失回执也保留）；宿主跨观察轮次依据该事实停止再次提交，不能以 signal 已 aborted 推断取消已经发送。信号在异步读取 Interaction 期间到达而本轮先返回 waiting 时，下一次观察仍须处理该取消意图。配套进程真实退出由 launcher 独立拥有，网络断开不停止 Service。

共享进程同时观察同一 journal 时，[本地观察器](host/caller-journal.ts)验证已保存的原意图并直接返回重复 phase。实际 phase 变化仍在锁内重新读取和保存，重复轮询期间其他调用者的写锁不会使前台观察提前退出。

验证：`bun run --cwd apps/cli typecheck`、`build`、`test` 和根 [thin-clients](../../tests/isolated/unified-agent/thin-clients.test.ts) 真实 Service 测试。P2 非交互调用者不替代 P5 完整终端交互或三平台发行验收。

P3 `CLIOptions.answerInteraction` 是宿主显式注入的异步回答接口，参数为当前真实 Interaction 与网络截止 signal；CLI 不自行打开 stdin。运行期间读取原根 Session 的 pending 页，处理一次 ID/revision（包括实际 child 来源的根投影），回答固定原 presentationSessionId/Store/ID/revision 与稳定 answer commandId。输出 `answer saved`、`answer accepted; execution pending` 与最终实际 Run/Execution 分开；丢失回答响应只查询保存的 answer command，不重新提交。

没有 handler、handler 返回 undefined、handler 失败或回答回执无法核实时，返回 `waiting_interaction`、退出码 3 和原 unresolved Interaction；不打印 terminal success，不停止 Run。返回值可附原 `answerIntent` 供调用者核对，输出不打印 answer 内容。显式 Ctrl+C 仍只取消原 work command，handler 的等待会被中断；网络 detach/退出等待不会隐式停止任务。每次 pending 查询最多 20 卡，沿实际 nextAfterId 完整读取后才筛选原 work；重复 ID、外来 Store/presentation Session、无进展或非法游标局部失败，不进入回答 handler。无 Run 的 nested Job 从持久原 parentExecutionId 链核对所属 work，不能用当前活动 Run 代替。回答 intent 原身份保留。

[test/interactions.test.ts](test/interactions.test.ts) 使用临时实际 SQLite Worker、固定模型、loopback Service/Client，验证审批后真实 tool requestInput、内部 choice 值、最终 Run 完成，以及未回答退出和 Desktop 原目标回答。此为薄客户端可调用的交互接口，不是正式 TUI/PTy/Electron/P5 验收。

真实子进程 fixture 通过公开 `@kite-ai/service/main` 的 `runServiceProcess` 注入确定模型与无害工具；测试 launcher 通过公开 `@kite-ai/service/paired` 传私有启动 JSON，实际 SQLite Worker 与 HTTP 命令仍走同一 Runtime。该过程测试验证 approval/question 与外置临时 ledger，未调用收费 Provider。CLI 只匹配原 work 的持久 runId/childSessionId/parentExecutionId 因果关系，不把同根旧后台 Interaction 改投给新 work 的 handler。

Context 公共薄接口（`rewindContext` 仅选择上下文，不提供 Files 文件回退；用户三范围入口见下文）：`getContext(sessionId, ContextQuery, options)` 读取一个有界页；`rewindContext(sessionId, SelectContextRequest, options)` 与 `includeHistoricalResult(sessionId, executionId, IncludeResultRequest, options)` 接收显式固定 Store/selection/commandId 的请求。`runNonInteractive` 增加 `context <session> <query-json>`、`rewind <session> <request-json>` 与 `include <session> <request-json> <execution-id>`。分页调用者保持 selection/highWater，并分别推进消息和来源游标，不把历史列表误作当前选择。

正式 TUI 的 `/context` 与管理读取沿 [getCompleteContext](src/context.ts) 穷尽两条游标。备份恢复后的请求仍使用当前 Store 准入，已保存 `resultSources` 的 `originStoreId` 保留原出处；它不必等于当前 Store，也不提供旧工作执行资格。Service／Core 核准确 Session、selection 与原 Execution／resultRevision／origin，聚合继续拒绝其他 Session、重复来源和选择／上界漂移。[真实恢复消费者](../../tests/isolated/unified-agent/restored-context.test.ts)核实际 A→B 恢复后的两次冷 HTTP 读取、完整结果和原命令保持、零重放；实际 PTY 入口与恢复 HTTP 的证据分别保准确范围，见[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后完整-context-正式消费者)。

TUI 的下一请求估算沿现有 Host 查询。冷重开时，Service 对同一上下文复用普通回合结算统计，TUI 继续核对原请求身份和当前观察游标。旧记录或变化后的窗口仍读取实时估算。 [估算 owner](../../packages/agent/src/context-estimate.README.md#回合结算)

写入请求返回 `ContextOutcome`，保存原 request、Session 和准确 execution ID；applied 退出码 0 仅表示配置上下文事务落定，不代表模型已消费/执行成功。相同 Client/commandId 的重复提交不再发请求；同 ID 不同内容拒绝。未知响应只查询保存的原 Command，结果仍未知则返回原 intent（退出码 2），可用 `lookupContextOutcome` 显式再次读取，不能自动换 ID、Store、选择或改绑目标。Rewind 仍要求 idle；活动 include 必须由调用者明确封存 `targetRunId`，不从当前视图猜测。原 accepted/result_queued 返回 queued（退出码 2），只表示等待原 Run checkpoint；原 Command applied 才表示来源已纳入，不能把 202 当完成。CLI 不自行创造 steer。每 Client 最多保留 128 个写入意图。

[test/context.test.ts](test/context.test.ts) 的自有结束标记由 fixture 直接读取，原 4 秒完成观察与 15 秒整例预算保持；失败诊断保最后实际 Job 状态与标记存在性，不猜完成。[该场景](test/context.test.ts)通过公开 paired launcher 启动实际 Service 子进程与 SQLite Worker：Job 完成后 Rewind suppressed，Desktop 显式 include 与 CLI 重复 include 只保存同一 source，原外置 ledger 一次，固定模型保持两次请求；另行 startRun 才以准确 source ID/原 execution 在第三次请求读到结果。未调用收费模型，未建立完整 TUI/PTy 或 Context 压缩资格。

plan_review 使用同一显式回答回调：收到原 Interaction 后，approve/deny/revise 都是纯业务决定，仅携带 kind/decision 与可选 feedback，不选择或修改权限模式。新请求不提供 allowedModes，带旧 mode 的答案、旧请求格式或过长反馈明确保留等待状态，且不发起回答写入。三种权限模式都必须由用户明确答复。输出明确 `review information saved / tool permissions unchanged`；原审批、required evaluator 与实际派发资格不由计划答复替代。迟到答复可能按协议保存 answer_saved/cancelled:true 历史，Core 不接受该 decision，也不复活执行。

[test/plan-review.test.ts](test/plan-review.test.ts) 以实际 SQLite Worker/Core、loopback HTTP 与固定模型验证 approve/deny/revise 绑定同一原 Tool execution/attempt，业务答案不修改当前权限，下一 Tool 仍受原独立权限检查；duplicate Desktop 回答一次，取消后的迟到历史答复无新模型或额外 ledger 效果。此证据不建立正式 Electron/TUI/PTy 或全计划业务完成资格。

当原人工卡含公开完整附件时，`answerInteraction` handler 仅在 SDK 对原 scope 全量读取、完整 SHA-256 和严格 UTF-8 校验成功后调用，context 提供 `completeAttachment:{identity,text,reference}`。没有 handler 或读取失败时返回已知 waiting_interaction，零回答 mutation/工具效果；无强制 stdin、无正文永久缓存。附件读取/网络脱离不停止 Run，显式用户取消仍精确取消原 Command。普通无附件卡保留原 callback 行为。

[test/large-attachments.test.ts](test/large-attachments.test.ts) 通过实际 Core Auto ask_user、SQLite、ArtifactStore 和本机 HTTP 验证超过 17 MiB 完整正文到 handler、损坏失败不调用 handler，以及随后批准只产生一次原效果。当前 SDK 仍整份 Uint8Array/字符串分配，物理内存限制未被消除；该证据不是正式 TUI/PTy 验收。

公开 `createStdioInteractionHandler({input?,write?})` 提供显式选择的前台 stdio 回答适配器，调用者将其 `answerInteraction` 传给 `run`/`invokeExtension`，结束后调用 `dispose()` 释放输入监听。导入 CLI 或未注入 handler 不读取 stdin。缺省输入是 stdin，提示写到 stderr，与 accepted/terminal 输出分开；调用者也可注入独立 Readable 和提示输出。提示展示原 Store、Session、presentation root、Run、Execution、attempt、Interaction/revision 和完整请求；完整附件仅在既有全量 scope/hash/UTF-8 验证成功后展示。JSON 转义保留正文并防止终端控制字符直接执行。

每个答案必须是完成的一行：审批输入 `approve` 时，选取原请求 `options` 中 `kind:once` 的原 `optionId`；输入 `approve <optionId>` 时，只能选择原卡已经提供的准确选项。提示展示每项原始 label 与完整 details，Shell、文件及 worktree 范围共用这套合同，不从命令名或输入重建范围。批准发送 `{kind:'approval',decision:'approve',optionId}`，拒绝输入 `deny` 且只发送 deny；旧 `grant` 答案与 `grants` 请求不再解析。缺少合法单次选项或未知 optionId 保持 waiting；问题输入符合原 `request.schema` 的 JSON，使用原内部 choice ID；计划审阅输入 `approve`、`deny` 或 `revise <反馈>`；`approve auto` 等旧模式语法不提交答案。计划信息不授予 Tool 权限。问题表单支持有限 object/array/string/number/integer/boolean/null、const/enum、oneOf/anyOf、required 和长度/数值边界；pattern 仅支持准确非空白扫描 `\S`。组合先核所有分支，再按原 JSON 值判断；未知或畸形分支整卡拒绝。未知 schema 关键字、陌生模式、无答案、未完成行或 EOF 均保留 `waiting_interaction`，不默认批准、不发起 answer mutation。输入每行最多 64 KiB、待消费行最多 16；超出时停止本地读取并保留等待，不截断成答案。此上限仅约束人工答案输入，不裁剪请求或附件正文。

适配器只消费一个前台回答。回答仍由 CLI 封存原 Store/Interaction/revision 并通过根投影提交；原 child 身份不改写成当前 Session。Ctrl+C 中断本地输入后仍由 CLI 精确取消原 work command，迟到输入不复活任务；`dispose()`、EOF、网络脱离和明确等待 timeout 均不关闭 Service 或取消 Runtime。

[test/stdio-interactions.test.ts](test/stdio-interactions.test.ts) 使用真实 paired Service、临时 SQLite 与固定模型验证 stdio 批准后 question 内部值、终态、EOF/空行/不支持输入、原 Command 精确取消、超过 17 MiB 全附件、附件读取被取消时零回答/零工具效果、显式 timeout 后工作继续，以及实际超过 30 秒仍能完成的缺省等待。真实同 Loop child 的原卡通过 presentation root 回答；CLI 按从 child 到 root 的实际 ancestry 和 carrier 的 parentExecutionId 找到原 work，不依赖 carrier 的空 runId 或当前活动 Run。[test/stdio-unit.test.ts](test/stdio-unit.test.ts) 独立核对纯业务答案、旧模式语法拒绝、问题 schema 子集、输入边界和同根旧 child 卡排除。此前 macOS 固定模型验证为 CLI 受影响测试 25 项／209 个断言通过（显式排除已执行的长等待项），另有真实约 30.3 秒长等待项／3 个断言通过。该可调用 stdio 闭环未建立正式 `kite run` 的原生 stdin、三平台终端或完整交互体验资格。

[test/stdio-grants.test.ts](test/stdio-grants.test.ts) 独立核对冻结的 options/optionId、仅此次默认、准确原 child/展示根/决定版本提示、deny 不带 optionId，以及未提供选项、plan/question、非法输入和 EOF 不能制造会话授权。stdio 不保存权限缓存；真正的 grant 保存/clear 和执行资格仍由原 Store 的 Core/Service 决定，此适配器不代表正式 TUI/PTY 迁移。

2026-11-06 macOS／Bun1.4.4 的隔离真实 `runSelectedCLI` 前台进程与完整 paired Service 逐步观察了同一套合同：`approve` 连续两行只保存一次单次答案、不建 grant；准确范围 optionId 批准一次后，下一冷进程同命令不新增审核或人工卡；原 `runNonInteractive` 授权目录读取完整资源／工具／出处，按观察 revision 明确 clear 后，同命令重新出现新卡。答案提交后刻意丢失回执时保持原 command 的 `outcome_unknown`，恢复连接后沿原读取收敛，未重复 POST，实际效果仅一次。另一次新卡在真实 SIGINT 后取消、无额外效果。每次进程关闭与同 Store 冷读的原结果和清除事实保持。固定 high 审核器只控制人工路径，实际命令只写隔离目录；这证明当前可调用 stdio 与 Host 闭环，不扩大正式安装 argv、真实模型分类或其他平台资格。

活动 include 的真实配对证据见 [test/context-active.test.ts](test/context-active.test.ts)：原 Run 等待时保存准确目标，checkpoint 前无来源，后续 Model 使用准确 source ID；历史 Job ledger 不重放。失效响应只查询原意图的有限测试见 [test/context-intent.test.ts](test/context-intent.test.ts)。

`host/main.ts` 的 `trace <events.jsonl> [--turn N] [--format json]` 在读取配套 Service 制品和选择 profile 之前进入 [src/trace.ts](src/trace.ts)，由宿主读取用户明确给定的文件，纯参数模块只接收该文件字节。整份内容通过严格 UTF-8 与逐行完整 JSON 校验后才输出；任何坏尾行都失败，不把已解析前缀当成功。未知记录与字段可读，JSON 输出保留原数值字面量；缺省文本将 ANSI、NUL、C1 和双向控制字符转义，不执行日志内容。

`--turn` 优先使用记录明确正整数 `turn`；没有该字段时，沿已校验的 `runtime.turn.started` 原日志分段顺序选择第 N 轮，文本注明这是日志轮次而非 Runtime 身份，不从 turnId 文本猜测。该读取不发现服务、联网、启动 Service/Provider 或重放事件。[test/isolated/trace.test.ts](test/isolated/trace.test.ts) 的真实 argv 子进程拦截网络与子进程启动，验证原旧 JSONL 词汇、未知内容、坏 UTF-8/尾行和终端安全输出；正式旧 CLI/TUI 入口切换仍由整体门禁负责。

新宿主的重复 `--skill <名称或ID>` 通过原 `run.start` Command 的 `selectedSkills` 选择默认 Service 已配置、已发现的真实 Skill，配对与共享模式使用同一公开契约，不把参数解释为路径或新的可信 root。名称须唯一，名称与 ID 指向同项时去重；未知/重名在凭据读取和 Provider 请求前持久拒绝原 Command，CLI 严核原回执并输出转义后的原因，不改用别的 Skill 或重发。未传 `--skill` 时保持 Service 原配置行为。

选择只缩小当前 Run 的 catalogue、sources、Tool lookup 和封存配置，不隐式启用 `skills.load`、运行资源脚本、扩大文件/网络范围或记录信任。已选择普通 `skills.load` 的宿主可按需读取全文，仍走真实权限与 UnifiedExecution；CLI 不复制发现器或 Skill manager。[test/isolated/host-skills.test.ts](test/isolated/host-skills.test.ts) 的知识场景使用实际 argv、构建 Service、临时 SQLite 与本机固定 compatible endpoint，验证完整正文/原来源、两 Run 独立 ID/hash 快照、unknown/ambiguous 原拒绝与零 Provider，以及未信任时零 Tool 派发、零脚本。完整资源操作与正式 CLI/TUI 制品切换仍由整体资格负责。

Workflow 执行及 `--activate-skill` 已退役；CLI `--skill` 仍选择普通知识，TUI `/skills` 保留只读目录。旧激活选项在解析阶段拒绝，通用 Planning 输入和原命令查询继续可用。

2026-10-19本机原[argv host](test/isolated/host.test.ts)、[Skill host](test/isolated/host-skills.test.ts)与[101轮管理](test/isolated/session-context-management.test.ts)分别2项60断言5.47秒、7项85断言6.69秒、1项335断言5.77秒通过。resume明确Follow up同工作，第二Skill与管理探针明确原独立New task；实际public/raw/decision/business/Run及Model Source逐条核验。17MiB完整正文、两份Skill快照、原2+1与4+1业务/标题Provider、101业务+1压缩/202消息/分页Fork/Rewind/reset/delete/丢回执和原45/15/30秒整例预算保持。输入已applied后继续观察准确业务Run终态，不能以原公共输入受理或数组位置代替完成。

原[状态宿主](test/isolated/status-host.test.ts)与[共享 argv](test/isolated/shared-cli.test.ts)整文件共7项278断言通过：独立 hold 明确新工作，resume 明确继续当前工作，核实际业务/Run/Model Source和准确 held Tool。原只读状态零效果、peer 保持、超过84KiB正文、detach/cancel和预算不变。[普通 caller 宿主](test/isolated/cli-caller-host.test.ts)整文件3项100断言通过，完整 Unicode/combining/CRLF 请求明确独立业务并核完整 JSON/digest/Source；前两项物理 POST 丢回执、SIGKILL 与冷 GET 场景保持。局部结果不替代整轮默认门禁。

开发 TUI 宿主见 [host/tui.tsx](host/tui.tsx) 与 [host/tui-main.ts](host/tui-main.ts)。公开 `/tui-host` 的 `runTUIHost` 接收明确 `artifact/dataRoot/profile/workspace/thread` 和独立宿主退出 signal；`/tui-main` 提供纯 `parseTUIArguments` 与 `runTUIProcess`。help/version 和非终端拒绝均先于 profile 创建；没有制品 source fallback、隐式服务发现、argv token 或权限模式猜测；显式 `server` 选择既有共享服务。配对启动校验既有 Service/Bun SHA、profile/instance/build/API/capabilities，私有 bootstrap 不打印到终端。

CLI/TUI 开发入口默认使用当前用户的 `~/.kite-code` 数据根和 `development` profile，数据库直接位于 `~/.kite-code/development/core.db`；`runTUIProcess` 未传数据根时也使用同一用户路径，不以 `cwd` 推导。显式 `--data-root` 优先于宿主提供值和默认根。完整目录结构与旧 checkout 数据的读取方式见[本地开发](../../docs/development/local-development.md)。

制品的普通文件、非软链和准确 SHA 校验在各平台保留；POSIX 另要求执行位，Windows 按原生进程启动语义接纳选定的 Bun `.exe`，不以缺失 Unix 执行位拒绝。此检查不替代发行制品的原生保护与 lease。[制品测试](test/artifact.test.ts)核当前真实 Bun、错误摘要、非文件与改写字节；模型 PTY 使用同一宿主校验。

当前正式与开发 TUI 已迁入原 Ink 的纯展示组件、菜单、首次配置和主屏消费，业务仍通过公共 Server port：Header 使用实际 Workspace URI、公开模型配置和当前权限读取，局部不可用不造成功事实。主输入、选择面板、完整结果与帮助沿[UI owner](../../packages/ui/src/tui/README.md#原-ink-展示与明确测试诊断)。[onboarding host](host/tui-onboarding.ts)用原 Trust、Provider、enabled/default CAS 与 GET 原 mutation 接首次配置；已有模型没有默认时可在原界面恢复，秘密不进入冷 intent。原刷新同时调用 [live output](host/tui-live-output.ts)、[Shell tails](host/tui-job-tails.ts) 和 [progress](host/tui-progress.ts)，验证原身份并接完整 Model、有限五行／16KiB tail、准确 child views、批准计划和实际压缩阶段；每次 tail 最多两页且沿原 cursor 前进，清理释放所属缓存，没有新轮询器。[MCP tool labels](host/tui-tool-labels.ts)只读既有完整 metadata、核 definition/version／name hash 后显示原工具名称；服务名来自同 Store／Session／Run 的冻结 `snapshot.mcp.sources`，须唯一选中且 configDigest 与原 metadata 相符，不读取当前目录补历史名称。静态 programmatic Server 只使用同 Run `snapshot.mcp.servers` 唯一选中且摘要相符的原 ID 作为名称，来源生成的 hash ID 不走该回退。默认直接子任务只接固定 role wrapper 和原 parent scope／carrier／root-work 继承关系，缺失、冲突或无法核实的更深来源降为 MCP 加原工具名。主标签缓存只保当前目标且结束 clear；[session reader](host/tui-session.ts)的 jobs domain 为每个已核子视图独立读标签，避免使父 labels domain 失效，可选子名称使用独立250ms读取预算，超时只结束该名称读取，局部失败仍交付原子视图与 Shell tails，不取消 jobs owner；迟到名称不回填已发布结果，Abort 与切会话沿原观察门禁处理。标签只作展示，零连接／RPC。会话目录使用实际公共 activity 时间／路径／状态，不制造旧 UI 日期。普通启动不常驻开发横幅、原回执和机器 ID；开发和正式启动都拒绝 `--test-ui-diagnostics`；仅测试 fixture 或可信 host 的 `testDiagnostics:true` 可启用诊断展示，不改变业务链。原 caller、审批、取消、草稿、观察与生命周期门禁不变，纯参数测试见[test/tui-arguments.test.ts](test/tui-arguments.test.ts)。

[tui-display](host/tui-display.ts)经公共 Client 读取完整 pending-input 目录、准确 Model input 的有限模型/档位事实及已保存 usage；不保留请求正文，不读旧 metadata。目录无冻结上界参数，所以跨页 observation 变化明确 unavailable，不冒充完整队列。实际 active Run 与下一 Workspace 默认分开，optional display 读取失败不阻完整会话或创造配置。usage 按同一成功 Model/Run/message 去重，缺 cache 不补零。

混合页中的 Context `result.include` 只推进原 cursor，不冒充用户正文；文本队列仍分别显示 steer/follow-up。公共 response 联合与真实原请求保持一致，修复原仅两种 request 造成的 503；Storage/Runtime 的原消费队列不被过滤或重写。

[tui-timing](host/tui-timing.ts)穷尽固定 view.snapshotCursor 的公共 session log，仅保当前有限 view 执行的 dispatch/finish 时间；原 Store、定义/版本、Run 和两端必须一致，replay 缺口、无时间、旧 Store 及异常保持 unavailable。不采集系统或性能数据，不把 UI 第一次看到执行当开始。display reader 只保一份当前模型事实和一份执行版本相同的 timing，原请求与全量日志不进入缓存。

Ctrl+C 的整轮取消优先原活动 Run，而不是最近 pending steer/follow-up；该输入 command 的取消 authority 只取消输入自身。两次独立 Ctrl+C 的 quit 使用既有宿主 draft flush/paired stop 或 shared disconnect，正常保存失败仍保编辑器；EOF/SIGHUP 仍只是输入结束。具体功能和普通/诊断分流由[UI owner](../../packages/ui/src/tui/README.md#原-ink-展示与明确测试诊断)负责。新增公共展示事实的分页、来源、有限缓存与去重验证见[display 测试](test/isolated/tui-display.test.ts)和[timing 测试](test/isolated/tui-timing.test.ts)，真实宿主仍用原 [tui-host](test/isolated/tui-host.test.ts)、[models-host](test/isolated/tui-models-host.test.ts)和[finishing-input](test/isolated/tui-finishing-input-host.test.ts)的全部断言；本机证据不扩大到 Win/Linux 实测或阶段退出。

宿主复用公开 `@kite-ai/ui/tui` 的单一 controller，读取同 Workspace 的完整固定上界 Session 目录和会话历史；原审批附件与 Model 正文经公共 SDK 全量验证后才显示。活动输入封存准确 Run/context selection，空闲输入创建新 Run；批准保存不等于执行完成，未知仅查询原 Command，不换 ID 或重发。`Ctrl+R` 选已有 Session，`Ctrl+N` 创建同 Workspace 新 Session（未确认创建时再次按键只查询原 ID），`Ctrl+K` 查询原未知工作，`Ctrl+C` 精确取消原工作且不退出共享 Service。`Ctrl+Q` 或明确 SIGTERM 才退出并关闭本宿主拥有的 paired Service；普通 paired close 等待原 Service 完成终态保存和资源收尾，不再默认5秒强杀。Service 自身收到 SIGINT／SIGTERM 也进入同一 drain；共享连接的原 detach 语义保持。stdin EOF 停止视图读与输入，保留原等待任务且不默认批准，直到明确宿主退出。切换会话不取消旧工作。

下述有限 slash 路由及紧随其后的 5 项／56 个断言记录早期开发宿主切片，只证明当时的宿主生命周期。当前 UI 功能以上述“当前正式与开发 TUI”说明和[UI owner](../../packages/ui/src/tui/README.md#原-ink-展示与明确测试诊断)为准，不再沿用早期切片的未完成状态。旧路径整体退役和三平台资格仍由整体门禁负责。开发入口的 buildId 只证明配套 Service entry 的准确 SHA，不是完整发行 candidate 身份。[test/isolated/tui-host.test.ts](test/isolated/tui-host.test.ts) 通过真实 argv/PTy 和构建 Service 验证宿主生命周期；平台与测试结果以实际验证记录为准。

本切片在 macOS 的真实 POSIX PTY 验证为 5 项／56 个断言：纯参数与无终端前置拒绝；三条实际 `scripts/development/unified-tui.ts` 路径使用 built Service、临时 SQLite/profile、仅本机固定 compatible SDK。正常路径核实 9 MiB 文件的完整末尾进入下一实际 Model 请求、显式读取 360025 字节完整输出尾、同 Workspace 新 Session/已有 Session 选择；取消路径双次 Ctrl+C 不批准、不产生原文件效果；EOF 路径在明确退出前仍 `waiting_interaction`、零 accepted，SIGTERM 后由所属 Service drain。三个路径均核实原 Service PID 消失、同 profile 可重新准入且没有额外 Model 请求。PTY 主端关闭带来的 SIGHUP/输出 EIO 只结束观察，不冒充用户退出；SIGTERM listener 保留到异步清理完成，避免 Ink 信号转发提前结束 drain。此证据不覆盖 Linux/Windows、复杂输入/粘贴合并、多平台屏幕滚动或源码树外完整发行资格。

开发 CLI 管理入口由纯参数层先核对生成的 closed DTO，再按是否明确提供 `--server <本地socket>` 选择既有共享 Service 或配套 Service：`session rename|delete|fork <sessionId> --input '<request-json>'`，以及 `context read|rewind|include|compact|reset <sessionId> --input '<request-json>'`；include 还须 `--execution <原ID>`。`--data-root`/互斥旧高级 profile 参数仍只选择宿主根，不提供权限。JSON 必须明确原 Store、command、revision/selection，宿主不猜当前 ID；未知字段或不完整输入在资产/profile I/O 前拒绝。读取仍走已准入公共 HTTP，不直接读取 SQL。

[src/session-management.ts](src/session-management.ts) 保存最多 128 个完整原意图，不丢弃未知；重复只读原 Command，不第二次 POST、不换 Store/选择。rename/delete 核对原控制版本；delete 的 `delete_requested`、退出码 2 明确停止尚未确认，文件不回滚。Fork 核对新 Session、原来源/选择及准确 namespaceReport；omittedExtensionState 如实表示是否有省略。空来源的报告为空、标记为 false，未登记规则的实际记录默认 omit；复制或重建不将旧正文引用改绑新作用域。compress/reset 的 Command applied 只是创建维护 Run，只有准确原 Run completed 才报告完成；失败/未知保留原身份；读取或提交前 Ctrl+C 只结束本地等待，已核实原管理事实后才精确请求取消原 command，冲突或无法核实的意图不猜测取消。配套宿主结束按其所属生命周期清理，共享宿主结束只断开网络。`getCompleteContext` 固定选择/上界，独立推进消息与 resultSources 游标，已结束流不本地追加，不按总数裁剪；接口没有禁用已结束流字段，后页保持其最终游标。

共享管理不解析配套资产，也不启动替代实例；开发 selector 和 `runCLIProcess` 同样延迟资产解析。连接固定原 profile/instance/build/Store，目标必须为 daemon 原 Workspace 的 root Session，以完整 Workspace 目录的 canonical root URI 核对，不接受另一工作区或 child Session。Fork 回执另核原来源 Session/selection 与实际新 Session；取消不能因复用冲突的命令 ID 而作用于其他既有操作。SIGTERM 中断所属读取和取消请求后只 dispose 本 Client，daemon 与其他客户端工作保持。测试见 [shared-management.test.ts](test/isolated/shared-management.test.ts)，包含实际 argv、零资产 resolver、物理丢回执仅一次 POST、准确取消与跨 Workspace 冲突反例。

开发 TUI 明确路由 `/new`、`/resume`、`/context`、`/rewind`、`/compact [focus]`、`/compact reset`、`/status`、`/exit`（`/quit`/`/q`），以及开发管理词汇 `/session rename <title>`、`/session delete confirm`、`/session fork <title>`。陌生或本阶段不支持的旧 slash 保留草稿并局部报 unavailable，不发送 Model。`/new` 可复用无用户消息的空 Session；当前 Session 删除受理后创建新空 Session，但不假称旧 work 已停止。Context 面板只展示当前选择，绝不是原 Model 输入 Inspector；`/rewind` 另走下文 Files 三范围目录，实际 Fork/Code 提交保留静止门禁与准确边界，Include 保存准确结果 revision 与实际 active Run（如存在），queued 不显示已纳入。维护 Run 期间普通文本使用原 Run/context selection 的 follow-up，而不是 steer 压缩执行。切换、EOF 不批准、不取消别的工作；关闭 Context 面板只 abort 所属读取。

正式 Terminal 和开发 TUI 共用 `/resume` 搜索与删除确认。host 的 `readSessionControl` 只调用已准入 Client 的 `getView` 并核固定 Workspace，不加载目标历史、不选中目标，也不初始化 Model。默认保留后，明确 D 确认沿既有 Session 管理提交/查询，保存准确目标与原 control revision；关闭确认只 abort 所属读取。删除其他会话不会切换或取消当前原 Run，当前会话受理删除后新建空 Session。失回复只查原命令，不自动重发；该选择器没有新增持久 journal、Workspace 删除 API 或 Store baseline。验收见[正式候选共享终端](../../tests/isolated/unified-agent/formal-terminal-entrypoints.test.ts)，实际候选、80×24 PTY、公共 Client/HTTP 和 SQLite 同时核默认零写、准确另一目标仅一次删除、当前活动原 Run 保留与最终完成。

两入口也共用 `/context requests` 和 Context K 的 [原申请列表](../../packages/ui/src/tui/management-requests-panel.tsx)。[Host 装配](host/tui.tsx)只传完整原意图与可选读取 signal；Include／Context select 直接构造原查询输入，不再持有仅在 POST 回应后填充的重复结果 map，故尚未收到回应也可查询原 ID。原公共 helper 继续核 Command 的 Store/Session/kind，Include 保 targetRun/result revision，compression/reset 另核准确原 Run；同一 signal 传到这些 GET。面板查询没有新建／选择 Session、重投或取消副作用，原 chooser 的显式删除完成路径仍保持。当前实际键盘与范围证据归 [TUI owner](../../packages/ui/src/tui/README.md)，不是已安装制品或三平台完整资格。

新验证见 [纯 Context 分页](test/context-pagination.test.ts)、[实际管理 HTTP](test/isolated/session-context-management.test.ts)、[真实开发 argv](test/isolated/management-argv.test.ts) 与 [实际管理 PTY](test/isolated/tui-management-host.test.ts)。HTTP fixture 物理丢弃已提交 rename 响应后核对原 ID/零重发，并读取 202 条真实消息；压缩使用实际 Model/Run 终态，缺可信 expanded preflight 的 reset 准确失败并保留旧点。该开发消费者资格不等于正式旧 CLI/TUI 切换、复杂终端编辑或 Linux/Windows/全发行资格。

[管理完整文件](test/isolated/tui-management-host.test.ts)现以[共享Bun驱动](test/fixtures/tui-management-driver.ts)替代Python／POSIX驱动，实际执行原 `scripts/development/unified-tui.ts`，参数／默认built Service／完整Model输入不改。[被动preload](test/fixtures/tui-management-observation.ts)仅观察准确Service真实Bun.spawn／PID／kernel birth／实际exit，所有调用参数和stdio原样转发。普通完整任务、rename、Context、held手动压缩focus与原全文、维护期间准确follow-up、明确查回、reset失败保旧点、只读rewind前后相同、未知slash草稿、Fork原身份／selection／namespace／extensions、delete受理／stop未确认及Ctrl+Q／冷同前门 `/exit` 均保持。19个原Bun expect及两个原Python正常退出检查保留；40秒整例／10秒观察／500ms pump／6秒观察＋3秒exit/EOF join不变，两所属Service实际code0与同birth dead另核。缺Service观察仍独立清理持有TUI，原错误与cleanup errors不覆盖、unknown保根和身份。macOS最终1pass／19expects／11.70秒，平台接线不代Win/Linux原生或安装版资格；证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12tui-完整管理模型设置与主机状态的三端测试)。

本管理切片的最终资格分组记录：CLI 参数/完整 Context 分页与 Ink/port 组合 21 项／398 个断言；实际公共 HTTP 与真实 argv 管理 2 项／146 个断言；原 active include/Context 意图回归 4 项／56 个断言；原开发宿主 5 项／56 个断言与 UI 实际 PTY 3 项／19 个断言保持。新增管理 PTY 1 项／11 个断言独立验证完整 focus/原正文到压缩请求、维护期间 follow-up、后续请求来源、原命令 GET 和有限 slash，结果以该实际测试日志为准，不累加成平台完整资格。

开发 TUI 的 `/permissions` 与运行／审批／问卷中的 Ctrl+P 接公共 Native permission_controls：独立读取当前模式/default、实际 Workspace 信任范围与完整 fixed-upper same_command 目录，不等待 Model 结束。上下选择模式、D 选择未来默认、T/U 信任/撤销、C 清除准确所选 Session；每次先核对原观察再显式 Enter 确认。R 只刷新、K 只核实原未知 mutation；child 模式只读继承，clear 不隐式跨 Session。实际 Store/revision/command/hash 冻结，重复、丢响应和 scope 切换均不第二次写入，128 个未知不淘汰。控制 applied 仅证明事务保存，不证明执行成功。

原 approval 上下键只选择原卡实际 offered 项，Enter 无选择时不回答；same_command 不从 nested policy、计划审阅、question 或 Model 授权推造。卡片身份和 decision revision 改变时旧选择不复用。[permission-intent.test.ts](test/permission-intent.test.ts) 覆盖 201 个 grants 完整分页、改变 epoch 拒绝、invalid_response 原查询与未知容量；[permissions.test.ts](test/permissions.test.ts) 7 项／56 个断言含真实 SQLite CAS/重启控制、零执行以及物理丢失已提交 clear 响应后的单 POST/原 GET。

[实际权限 PTY](test/isolated/tui-permissions-host.test.ts) 和[共享驱动](test/fixtures/tui-permissions-driver.ts) 使用 built 默认 Service、正式平台 Shell、真实 Reviewer 与临时 SQLite/ledger，保原空 Enter 零批准、Tool/Job 独立 same_command、换 operation key 复用、准确清除后再审批及原卡取消。新增第四个原待批 Run 经 Ctrl+P 切 Full，原卡无答案失效，同 Run 原 Tool 与后续等待正常完成。业务 Model 精确10次、审核4次、文件恰好三行，批准答案仍仅原两条；本机整例1项／51断言通过。原10秒读取、5秒 Job 卡、200／400ms 等待、6＋3秒正常退出及40秒整例保持，实际 TUI exit0／EOF 和所属 Service 退出同时核验。该证据限本机 macOS；Windows 缺正式 Shell 后端继续失败关闭，不能由共享驱动推定其他平台资格。

SSE ready、权限控制事件和首次／跨会话选择会重新读取当前权限，不要求打开面板；合法根模式事件更新 child 继承显示，明确用户 default 及实际 Workspace trust 变化按相应范围刷新。读取和在途保存身份分离，旧回包不覆盖新 scope 或吞掉原保存回执。

SSE reset 仅重开一条观察：先读取原 Store 全局 snapshotCursor 基线，再完整读取目录及所选事实，使用 Client startAfter 作为读取起点；快照不推进 lastAppliedCursor。实际回调成功前 EOF 仍沿该起点，成功事件/checkpoint 才 ACK；Store 改变保失联，不重绑旧意图。[tui-observation.test.ts](test/tui-observation.test.ts) 核对顺序、无 ACK、wrong Store、失败与 abort。正式 CLI/TUI 现消费同一 host，前门选择和登记见[正式前门](#正式前门与-native-登记)；上述观察与 PTY 证据限本机 macOS 固定 SDK，不代表 Linux、Windows 或完整终端设置体验。

开发 TUI `/export` 不带参数，导出当时已加载对话的 Markdown，而不是 raw Session backup。UI 只提供原 Store/Session/generation 与已加载文本；[宿主 exporter](host/tui-export.ts) 使用已选 profile 的用户配置目录（当前实际 `profilePath/config.jsonc` 所在目录），生成 `session-<时间>-<随机ID>.md`，以 exclusive 0600 写入，完整写入并关闭后才报告路径。renderer 和 Model 不能提供写路径。运行中冻结原文本，Tool 卡、审批、完整诊断不保证包含；未加载全文只保真实 preview 并明确说明，导出不发额外 body GET，不启动/重放任务。切换会话的迟到结果不报告到新会话；取消/失败移除本次不完整文件，显示 Export failed。

[文件测试](test/isolated/tui-export.test.ts) 验证真实 9MiB 全文／reasoning 尾部、0600、原 Store／abort／写失败；共享 [serializer／controller 测试](../../packages/ui/test/tui/export.test.ts)验证准确 loaded 身份、未读正文零 GET 与迟到隔离。[标准 80×24 PTY](test/isolated/tui-export-host.test.ts)和[驱动](test/fixtures/tui-export-driver.ts)使用完整 Terminal 候选的正式 `entrypoints/tui.js`、包内 Bun／Service 和默认 Profile，从 checkout 外启动。完整 reader 同时加载正文和 reasoning；终端核三百万字符原正文、空 Enter 收起／展开准确尾部工具及 Artifact refs，两次真实 Markdown 核首次文件不变、完整正文与原 reasoning、新路径回执、模型准确两次／审核零次、原 DB 与 Service 正常退出／同 Profile 冷重开。POSIX 核两文件准确 0600；Windows 用实际原生 verifyFile 核同两文件隐私与身份，不修 ACL 或将 mode 位当资格。所属 Service 沿原 POSIX ps／Windows CIM 子进程来源取得。只有本例明确使用流式实际终端字节观察，其他 PTY 默认 screen 不变；流式观察不声明光标几何资格。按原完整正文及当次 composer／同步帧结束衔接按键，保跨 chunk、清屏及写入前 checkpoint；30 秒观察／导出、6＋3 秒退出和 90 秒整例预算保持。已取消的 Ctrl+T 入口不再作为测试要求，完整 reasoning 的来源与导出断言继续保留。实际执行结果及原失败记录归[本轮进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。它不取得 Win/Linux 原生、安装指针切换或 GUI 终端资格；正式 Terminal 的完整能力及旧路径退役仍由整体门禁负责。

恢复后的主会话与 sealed Fork 通过同一 [host 完整 reader](host/tui.tsx)读取原 Model，不再把原出处 Store 与当前连接 Store 等同。公共 Client/Core 证明原来源，TUI 独立核当前响应 Store、原 Session/Run/Execution 与完整摘要；Ctrl+O 首次读取和已加载导出均只消费原结果，完整 reasoning 由 reader 保存，完成后的思考保持收起。[实际两次冷恢复整例](../../tests/isolated/unified-agent/restored-tui-model-output.test.tsx)核 Ink 按键、完整正文/思考/calls/metadata、当前 cursor、切换/卸载迟到取消与全 GET/零重放，透明 export port 仅核原 serializer；原正式 Terminal PTY 另核真实 9 MiB/0600 文件及自身正常退出。这些范围不合称 installed 恢复 PTY；准确资格与未闭门禁归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-tui-完整-model-输出与导出)。

仅显式指定已保存 Session、核同 Store／Session／Workspace／原 rootUri 且物理根确实 ENOENT、用户配置仍有效时，Host 的[只读恢复](host/tui-workspace-observer.ts)允许历史与原结果查询。独立 observer 状态不补 Trust／Model ready；固定 Client 读方法名单保完整正文、Artifact、Query 与网络观察／清理，所有业务／审批／配置写入及未知方法拒绝。根目录恢复后当前进程仍只读，重新打开才能重新准入；普通启动、非缺失错误与错误 Scope 不借用此入口。

当前 [TUI Host](host/tui.tsx)与正式 Terminal 共用 Kitty 键盘启用及普通错误页；Enter／Esc 确认异常退出返回非零，`waitUntilExit` 防止渲染器结束后宿主悬挂，正常草稿保存和 paired／shared 收尾仍由原 owner 执行。[异常真实 PTY](test/isolated/tui-render-failure-host.test.ts)核原 Service 存活、明确退出、键盘恢复与正常清理。

[显示读取](host/tui-display.ts)复用现有完整 Model 输入查询，准确远端模型名来自同请求 adapter 元数据或唯一同冻结配置。上下文分子优先用准确原 Execution 的已返回 `inputTokens`，缺失时用独立纯估算 leaf；窗口／输出预算保持原冻结事实。不可变输入可缓存，实测用量每次观察重新叠加，因此运行中首次估算不会遮住后来返回的统计，合法 0 也覆盖估算；新调用没有用量时不借旧调用的实测值。当前 View 中准确终态 Model 的已收用量含失败／取消尝试并按原 ID 去重；Fork 消息仍核原出处，有限 View 不承诺完整会话账单。[Host 回归](test/isolated/tui-display.test.ts)核状态变化、缺失／无效回退、0、新调用、跨来源及累计去重。Host 另提供准确下一模型 ID，防止空闲切换时误用旧占比。MCP 详情沿现有查询提供真实状态、合格计数与配置位置，live catalogue 穷尽游标并核同源后才交付完整集合；不添加后台 RPC 或权限判断。

## TUI 原生滚动与清屏

[原生滚动 PTY](test/isolated/tui-scrollback-pty.test.ts)通过当前公共 TUI 源码、有限 UI port 和实际80×24 PTY字节驱动已安装 headless VT。三轮90个完成正文标记、40个活动正文、35行待决问题与60行选项描述各出现一次；各场景明确从底部上滚100行，状态更新、键盘编辑及改选不重发原材料、不清原生历史且保留阅读位置。折叠的179字符 paste、显式12行自由输入及150字符软换行分别核显示与单光标；复杂 question 再核完整30项Unicode JSON paste与显式12行JSON编辑。40→80列重排、同会话正文替换、`/clear`、同会话刷新与跨会话切换核原正文、输入栏和显示基线，原 snapshot 及零业务 mutation 同时核对。

[共享滚动驱动](test/fixtures/tui-scrollback-driver.ts)使用同一Bun PTY／Windows ConPTY和真实 `terminal.resize`，退役Python／POSIX驱动及Windows skip；原有限TSX port不改。原始data hex、resize顺序和31个检查点交给原独立20,000行headless VT，保41个静态断言及20秒整例、4秒ACK、50ms pump／150ms ACK后排空、全部键序与停顿。正常stop必须原held fixture exit0／EOF及原host回执；父进程独立核原kernel birth已dead。故障仍按原3秒TERM＋3秒KILL收尾，父进程不响应时保原失败、身份与有界强退错误，强退不计正常。本机完整运行与准确输入归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12完整原生滚动的三端测试)。该有限port资格不代表默认Service、Provider、安装制品或GUI终端；三端接线不代Win/Linux实际运行，RSS／完整资源门禁保持。

共享 UI 的当前材料版本、原顺序与剩余动态长尾限制由[TUI owner](../../packages/ui/src/tui/README.md)维护。源码外[默认问题PTY](test/isolated/tui-question-pty.test.ts)和[共享驱动](test/fixtures/tui-question-driver.ts)核实际默认Tool／Service／compatible Provider与三题原答案，Python驱动已退役。题目／完整选项仍核该步骤实际输出字节；题号／选择／可交互状态核当前80×24画面，普通按键要求新帧，原空Enter明确保留当前帧并由公共Client核原卡仍pending／答案0。原九次control、选项文案不泄内部ID、Unicode多行与首尾空格、两次返回／草稿保留、自由原文等于ID的独立含义、最终唯一Answer及原Run完成均保持。原41个静态Bun expect全同，macOS原整例1pass／125expects／10.08秒；原10秒步骤／12秒control／6＋3秒退出及180秒整例保持，strict流式UTF-8、排他证据文件fsync及所属Service真实退出核实。候选Bun／compiled host与临时credential backend的原夹具不改，系统tmpdir与Windows junction／USERPROFILE仅修测试路径；这不是系统Vault或安装版资格。上方大正文PTY继续正式Terminal候选入口，保Ctrl+O全文、两次导出、正常退出及Service冷重开。完整范围、真实红绿与未闭门禁归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12正式-terminal-导出和默认问答的完整三端测试)。

## CLI 普通问题 stdin

默认 ask_user 的根 schema 提供闭合题目 object 或 `const:null`。多题一次提交，每个原题号都要有答案或明确跳过的 `null`。整行 `null` 或逐题全部跳过时，异步卡结算且没有消息或模型请求。同步宿主的 leaf 仍返回 `{cancelled:true}`。空行／EOF 仍等待，显式 Ctrl+C 仍精确取消原 work。该区别由默认工厂 stdio 用例核对，完整 Native 正常答复与源外 TUI 的原资格仍按下文范围保留。

[默认 ask_user stdio 测试](test/isolated/ask-user-stdio.test.ts)沿真实默认 Process configuration、compatible Provider、Service/SQLite、公开 Client/CLI 与注入 Readable 回答 canonical 三题。纯空白先保持原卡 pending、零 Answer；合法输入随后一次提交，持久原选项 ID 和闭合自由对象，续答时模型请求和历史记录都包含选项文案及原 Unicode、多行和空格。自由原文与选项 ID 同字时仍保留自由输入。EOF、未知 schema 和重复观察不建立新的回答权。该测试使用公开源码入口和有限 Readable。

[完整 Native 安装 stdin](../../tests/isolated/unified-agent/native-stdin.test.ts)另沿真实包内 `bin/kite`、共享 Daemon 与系统 pipe 验证。无效纯空白和 EOF 退出3并保原卡，随后新 CLI 进程以原 Work 身份提交唯一答案；内部选项 ID 与文案分离，自由原文即使等于 ID 也保持原对象，Provider 与历史保 Unicode、多行和首尾空格。重复行及已完成原 Work 不增 Answer/Run/Provider；共享 Daemon 独立持原候选使用锁，明确停止并确认 absent 后才卸载。此安装证据限 macOS arm64、新 CLI 进程和普通停止，不外推 Daemon 冷重启、丢回复、窗口或其他平台。

## TUI 普通问题步骤

正式 Terminal 与 `tui:dev` 消费同一个 [TuiSession 问题面板](../../packages/ui/src/tui/README.md)，有限原 schema 可生成单题和多步骤选择/自由回答。默认普通 [ask_user Tool](../../packages/agent/src/tools/ask-user/README.md)生产 1–3 题；请求、schema、内部 ID 与用户原文仍来自原 Interaction，不复用旧 Runtime 的 questions payload。返回上题保留后题草稿，按 Alt+S 可标记原题跳过，最后一步才通过原 caller host 提交一次 Answer。回执未知仍只查询原命令。选项保原 ID，明确 Custom 保闭合 `{text}` 原对象，避免同字自由文被解释成选项。stdio 仍按其有限 JSON 输入子集传原值。

[源码外真实 PTY](test/isolated/tui-question-pty.test.ts)使用公共 Terminal candidate builder、实际默认 Process configuration 与普通 ask_user、真实 Service/SQLite/Client 和 80×24 键盘。Profile 不显式列出 Tool，键盘确认 Workspace trust 与 Ask；本机 compatible Provider 发出 canonical 三题，并核后续真实请求中的文案与自由原文。测试验证推荐标记、无默认答案、多题回退改选、Unicode/首尾空格/多行 paste、自由 ID 碰撞、各中间步骤零 Answer，以及最终原卡唯一答案、原 Tool/Run 完成、GET-only 观察、正常 Ctrl+Q 和所属 Service 清理。临时 credential backend 不证明 OS vault；不建立收费 Provider、正式安装、异常退出或其他平台资格。

[原 Workflow PTY](https://github.com/ferqx/kite-code/blob/840f71b315e5b2a48f370449ddb3dd5048dfdee8/apps/cli/test/isolated/tui-workflow-question-host.test.ts)已改为真实 decision/detail 步骤键序；replan/waive 的丢 Answer 响应和首 GET 丢回执仍只查询原答案命令，取消仍准确作用原 Run。既有[配对](../../packages/ui/test/isolated/tui/paired.test.ts)与[子会话](../../packages/ui/test/isolated/tui/child-permissions.test.ts)保持完整正文、原卡身份、取消及 EOF 零批准断言，仅更新已支持问题的选择键序。实际范围、冻结版本与日志见[总体进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。

## 开发 CLI 离线维护

当前安装版 Terminal、Native 组合候选与开发 CLI 使用同一离线维护入口。实际 Desktop DB11–13 由 manifest v21 保存与恢复。MCP 配置、审批记录和认证绑定沿各自的原字节合同采集。Profile 恢复后，原记录保留出处，项目批准与凭据绑定按当前 Store 核实。 [维护 owner](../../packages/agent/src/maintenance/README.md#desktop-db1113-与-manifest-v21)

[源码外安装恢复](../../tests/isolated/unified-agent/profile-mcp-restore.test.ts)已实际执行正式 builder→install→删除原 candidate→CLI create/inspect/restore→默认 Service A/B/B-cold。公开 Client 保原决定和 C/E、重新回答当前两份 Question并显式启动/停止 stdio；冷读取 GET-only／cursor保持、Provider0、项目原文和旧目录保留、准确 owned退出与卸载保 Profile。credential transport 未派发，不作为 OS Vault／OAuth 或三平台资格。

Linux 迁移前的固定 Bun 候选曾用实际安装版 CLI 验证离线维护和公共 Store 冷读取，涵盖旧历史、配置、生成新 Store 和零模型调用。原结果及仿真环境范围见 [Terminal owner](docs/terminal-release.md)。当前 Electron Node 候选的 Linux 原机资格仍待验证。

Workflow 的独立开关文件 `skill-workflow.jsonc` 作为 `skillWorkflowConfiguration` 原字节资产采集。JSON coverage 明确列出该项，保留注释、未知字段及损坏 JSONC，不解析或启用特性；缺失保持 absent，恢复保原字节。它不改变 `profileComplete:false` 或凭据排除范围。

Windows x64 的开发 CLI 和安装版标准命令接入原生私有文件端口。安装版由原生前门验证候选后用随包 Electron Node 执行维护。[准确 argv 用例](../../packages/agent/test/isolated/maintenance/windows.test.ts)覆盖备份、检查、恢复、状态与明确 journal 决定。当前 Electron Node 安装与完整维护仍待 Windows 原机验收。

[host/maintenance.ts](host/maintenance.ts) 接入公开 `@kite-ai/agent/maintenance`，不启动 Service、Provider 或执行任务。命令及用户操作见[手册](../../docs/handbook/cli/commands.md#通用开发入口离线维护)。[纯参数层](src/arguments.ts) 要求显式绝对 data root/profile、选定备份与原观察身份；恢复及 journal 完成/回退另要求独立 `--confirm-data-loss`，未知、重复、缺值及相对路径在 I/O 前拒绝。help 和只读 status 不初始化 profile 或 coordination；开发 selector 原样转发这些参数，无需 Service 资产。正式 Native 自带／登记后的前门先核完整制品并持使用权，macOS 五项常用维护及 DB8／v17 的实际安装资格由[Native owner](../desktop/docs/native-release.md#macos-安装版离线维护)维护；help 不再把共用离线入口仅标为 development。

`maintenance gc --data-root <绝对根> --profile <名称> --expected-store <原Store> [--grace-period-ms <毫秒>]` 显式调用无引用附件回收；默认宽限7天，可选1–365天。它核原 Store，保所有仍被 Core 引用的历史，当前 macOS 实际 argv／busy／完整 bytes／取消证据由[GC owner](../../packages/agent/src/maintenance/README.md#显式无引用附件-gc)负责，Windows 原对象删除端口已接源码；安装前门验收只核近期／引用保留及旧 Store 拒绝，过宽限删除由独立 Windows 公共维护用例只推进维护时钟，原生两范围均待验。

`maintenance compact-model-bodies` 默认估算旧请求正文的可回收字节并返回 Store ID。使用 `--apply --expected-store` 核准同一 Profile 后逐份验证、提交并释放原正文文件。实现与回归归[维修入口](../../packages/agent/src/maintenance/README.md#模型请求归档的分批回收)。

backup/restore/reconcile/GC 复用 Agent 外置 profile-use exclusive OS 锁；busy 非零退出且不结束所属进程。status 只输出 journal 观察，reconcile 绑定其中准确 restoreId/digest 和 complete/rollback；普通任务入口不会自动修复未完成 journal。失败只打印有限错误码，不输出 raw stack 或配置正文。

当前 JSON 明确 `coverage.profileComplete:false`：包括SQLite、被引用不可变媒体，以及分别采集的实际config.jsonc原字节和Desktop私有UI一致副本；缺文件如实记录absent，TUI未提交文本由真实 `ui/tui.json` owner 纳入采集，遗留的 `ui/preferences.jsonc` 仍按完整原字节采集，当前用户主文件中的终端显示偏好不随 Profile 还原（含损坏 JSONC，不静默修复）。原配置可能含敏感内容，0600保存，不解析vault或自动redact。恢复保留旧目录，发布备份中实际存在的config/UI，保留原草稿和创建身份；credentials/vault及未采集私有文件仍缺失，不能把该命令解释为完整W19/profile资格。底层身份、fencing、目录发布与 engine/platform 资格见 [maintenance owner](../../packages/agent/src/maintenance/README.md)。

`coverage.desktopUi.supportedUserVersions` 仍输出 DB1–9。实际备份资产及其闭合格式以选定 manifest 为准，DB11–13 对应 v21。源码外 maintenance fixture 沿正式 `packages:external` 构建公开入口并复制实际 npm 闭包，构造失败先确认 Store 关闭才清理所属目录。四个 argv 场景分别验证原字节、原身份、busy 和准确 journal 决定。

[test/maintenance-arguments.test.ts](test/maintenance-arguments.test.ts) 核对闭合词汇；[真实离线 argv](test/isolated/maintenance.test.ts) 在源码树外临时 built workspace 包、真实 SQLite 与第二进程验证 create/inspect/restore、旧 Store 拒绝、冷读零 Run/Execution、busy、失败不建库及 exact journal complete/rollback。消费进程没有 Service 运行资产，未使用 source fallback、收费 Provider 或用户数据。此本机 macOS/Bun 证据不建立 Linux/Windows 或完整发行资格。

## Windows TUI 私有持久化

Windows x64 的正式 TUI 现通过 [固定私有文件 host](host/windows-tui-private-files.ts)读写原九份 `ui/*.json`：caller、recovery、draft、Files recovery、MCP selection／connection／reconnection／source approval／source mutation。各 journal 与两个跨 journal reader 继续拥有原完整 codec、请求身份、容量和冲突规则；Windows 分支先于 POSIX uid／mode／fsync 分支选择原生端口，不修改格式或用户按键。本页九份私有记录相关的 owner／mode、exclusive 0600、文件及目录 fsync 细节描述 POSIX 实现；Windows 的实际权限和发布屏障以本节及 [platform owner](../../packages/agent/src/platform/windows-path-security.README.md#tui-私有记录端口)为准。

原生读取 pin 原文件和祖先 HANDLE，以当前 SID 私有 DACL、普通单链接、完整 EOF／size／身份复核代替 POSIX 位；八份文件保原 16 MiB，recovery 读上限仍为 262144 字节。写入使用原 `tui_private` EX、私有 CREATE_NEW temporary、完整短写／Flush、同步 owner recheck、原字节 SHA／etag CAS、同卷 write-through move 和完整读回。已确认未发布时只撤销本次核准的原 temporary，不按路径递归删除；创建或关闭未知不推定已清理，也不自动重试。最后一次复核与 move 不构成对不合作编辑器的原子 CAS，Windows 不声称目录 fsync 或断电持久性。

Profile facade 先核原 authority 和短锁归属并挂资源 guard，再做可能打开探针的权限／活锁复核。读取关闭未知保原 Profile SH，写入关闭未知保同次原 SH／EX，保首次原因并拒绝锁交接；正常确认关闭才撤 guard。没有 HTTP／Model 指定路径、SID 或锁的通道。[私有文件完整测试](test/isolated/windows-tui-private-files.test.ts)的本机 mock／平台拒绝不代 Windows 原生资格；正式安装后提交、全文／思考、导出、精确取消、草稿与冷读完整调用者归 [Terminal owner](docs/terminal-release.md#windows-installed-tui-正式调用者)，实际 Win/Linux 验收按用户安排交后续 GitHub Actions。

## 开发 TUI 持久草稿

[文件 owner](host/tui-drafts.ts) 和 [编辑接缝](host/tui-draft-port.ts) 只持久真实未提交文本，按原 Store、Workspace、Session 的完整身份隔离。编辑180ms合并保存，切换、EOF与正常退出先同步最后编辑；成功accepted/applied才以原编辑revision清除，迟到成功不能删除并发新输入（包括改动后又改回相同文本）。失败和unknown保原文；核实原Command后成功仍按原revision清除，不重发。没有持久主题、语言、队列、审批答案或执行意图。

宿主在配对Service启动前、或显式共享连接准入成功后取得独立 `@kite-ai/agent/profile-access` 共享lease，直到UI文件操作完成且宿主退出才释放；Service死亡保留宿主、编辑器及lease，不自动发送草稿。每次短写锁使用同coordination的固定 `tui-private.lock`，atomic/CAS、600文件/700父目录、完整UTF-8 JSON与Decimal64，损坏格式不重建。并发冲突保本地内存与磁盘各自原文，不采纳新revision自动覆盖。正常Ctrl+Q或`/exit`最后保存失败会阻止退出并显示 `tui_draft_save_failed_exit_blocked`；SIGTERM强制退出若保存失败返回1，强杀不保证尚未落盘的文本。

`/drafts`列出已落盘非空草稿身份和ID；`/draft <id>`只读显示原全文与关联current/unavailable，不把原文插入当前输入或重绑。尚未保存或冲突的本地编辑仍在当前composer，目录不能冒称它已经落盘。删除Session或恢复换Store保原文本；旧Store草稿不会自动成为新Store输入。文件16MiB、4096记录含空文本revision记录的限额会明确失败保原字节，没有静默淘汰/截断。180ms合并避免每键重写大文件，退出只在保存成功后关闭。

[真实文件/CAS测试](test/tui-drafts.test.ts) 验证9MiB完整尾部、100次快速编辑仅一次文件发布、冲突/坏格式/权限/软硬链接及明确容量失败；[UI测试](../../packages/ui/test/tui/drafts.test.ts) 核对冷scope、迟到成功、ABA、原目录只读与unknown。[源码树外built PTY](test/isolated/tui-drafts-host.test.ts) 使用自有临时profile和固定loopback模型，验证冷重开最后编辑、Service SIGKILL后仍持共享lease/维护busy、新Store恢复原文不改标及零Provider调用。此资格限本机macOS，不完成正式旧TUI切换或三平台发行。

该 PTY 复用[现有 TUI 夹具编译](test/fixtures/file-recovery-profile.ts)的 Ink/React 依赖接线，保留已安装 npm 模块边界，避免 bundle 将可选 DevTools 变成顶层导入；启动时禁止 Bun 自动安装。临时目录按系统选择并 realpath，Windows 依赖目录使用 junction；[草稿驱动](test/fixtures/tui-drafts-pty.ts)以 Bun 原生 PTY／ConPTY 替代 POSIX Python，三端执行同一冷草稿、lease、恢复和冲突断言。macOS／Linux 强制关闭仍发送真实 SIGTERM；Windows 只在[测试 fixture](test/isolated/tui-drafts.fixture.ts)的私有 IPC 触发同一已注册关闭处理器并核确认、最后保存与退出码1，这不证明 Windows OS 信号投递。产品退出码和 PTY EOF 分别核对，保原12／8／5秒及45秒整例预算；下载缓存、强制清理和 workflow 定义均不计正常退出或平台通过证据。

开发 `cli:dev server start|restart` 由 [unified-cli selector](../../scripts/development/unified-cli.ts)提供私有 `resolveArtifact` 回调，只有真正启动或重启预检时才读取目标构建。`server status/stop`、`web` 和已经兼容的 `server start` 复用不依赖目标资产存在；absent 状态查询/停止不创建 profile、启动 Service 或调用 Provider。该回调属于可信宿主，不进入 argv 或公共业务 schema。Daemon 启动与 paired Service 一样显式传递可信宿主的用户 HOME（Windows 同时传 USERPROFILE），使统一用户模型配置不因子进程丢失环境而改读其他目录；该路径不由公共启动请求提供。

daemon 制品选择固定 `apps/service/dist/daemon-main.js` 与 `apps/web/dist/manifest.json`，核真实常规文件和 canonical Web 目录、准确字节 SHA；buildId 同时绑定 paired entry 摘要、daemon entry 摘要和 Web manifest 摘要。manifest 内容的有限资产资格仍由实际 daemon preflight 校验，不把摘要当目录授权。缺失/链接资产在需要 launch 时明确失败，不读取源码 fallback。默认 run/resume 及 session/context 的 paired selector 保持原 entry/executable 准入与 buildId；显式共享 run/resume 不选择配套资产。

[development-cli.test.ts](../../tests/isolated/unified-agent/development-cli.test.ts)保留实际配对构建、完整原任务输出与一次本地模型请求，并补纯只读零资产选择、惰性启动失败、真实原实例兼容复用零目标构建、entry/manifest 字节变更及链接拒绝。此开发入口适配不代表正式发行 CLI/daemon 切换或三平台资格。

[host/daemon.ts](host/daemon.ts)通过私有 socket／Windows pipe 核原 reservation/PID 启动身份，随后只用公共 Lifecycle Client 查询与关闭。start兼容复用不替换build；restart先核目标资产并运行目标只读Store预检，再一次if_idle或明确cancel。未确认原PID退出不启动替代，不以超时强杀；start不自动删除dead/未知endpoint。workspace省略沿用原实例，显式不一致拒绝。status输出分开记录running/target build；未选择目标构建时target为null，不能编造当前安装版本。

Windows installed `kite.exe server start/status/web/stop/restart` 和显式共享 `--server` 已接同一正式调用者源码。父launcher先完整candidate SH／原文件pin、固定Bun参数，实际Daemon在endpoint／Store前取得自己的使用权；stop沿原process HANDLE确认准确birth退出，原实例未知时保记录与使用权。裸开发Daemon缺少runtimeProtection会明确拒绝，完整安装qualification要求B运行／A回退仍复用原B、共享普通Model、busy／明确cancel、新A原完整结果冷读和正常退出／双EX；真实Windows原生执行尚未验收。严格pipe词汇、安全与本机mock限度见[Daemon owner](../service/src/daemon/README.md)，正式安装链归[Terminal release](docs/terminal-release.md)。

一次原shutdown之后，启动身份暂不可读仍按既有15秒检查窗口只读观察原PID/start；后来的真实dead证明才允许成功，持续uncertain到检查点仍 `daemon_identity_uncertain`，drain_failed仍保资源。HTTP观察最多单次一秒，末次等待和调度可越过检查点，不承诺硬15秒退出；不新增POST、信号、清理或替代启动。最初发现与dead endpoint清理继续使用原严格身份规则。[真实原Job核实](test/isolated/job-reconcile-host.test.ts)保paired/shared、同原请求及一次外部效果；受控一次观察故障后成功，持续故障后失败，两次明确关闭分别POST=1，fixture清理另核真实kernel原身份退出。当前1例43断言、19.12s；原含daemon-host的10文件默认shard另33例297断言通过，具体冻结输入与自然/受控红见[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。观察故障注入不等于真实kernel窄窗或安装/其他平台资格。

[test/daemon-host.test.ts](test/daemon-host.test.ts)实际构建公开四包manifest并启动所属子进程：默认与显式endpoint缺席零路径创建、lazy resolver零无关调用、准确原实例复用、web只观测、坏目标保留旧服务、实际busy与cancel重启、原Workspace保留及冷启动零Model。该macOS资格未覆盖未知handoff与所有故障窗口，也不完成正式release入口迁移。生命周期编排与共享业务连接分别验证，不能以此证明正式调用者已切换。

## 开发 CLI/TUI 共享连接

[shared-service.ts](host/shared-service.ts) 是私有宿主接缝：只在显式 `--server` 路径动态载入 Service daemon bootstrap，再通过公共 Client 核对启动前选定的 profile、API major 与必需能力，以及私有通道固定的原 instance/build。它返回已准入 ServerInfo 和原 canonical Workspace；不要求正在运行的 build 与客户端安装一致。显式 workspace 经 realpath 核对，省略时不使用调用者 cwd 改绑；原 thread 仍须属于这个 Workspace。

共享 `close()` 幂等且只释放本 Client 网络，没有 PID、exited Promise、launcher 或 shutdown。CLI run/resume 在共享模式跳过所有配套资产选择，waiting/unknown 返回准确非零状态和原 intent，不进入依赖 paired.exited 的保活循环。宿主 SIGTERM 只 detach；用户 Ctrl+C 继续走原 command 精确取消。TUI 连接成功后才取得独立 profile-use lease，保留原 draft owner 与 SSE reset/readbaseline/ACK 语义；失联不采用替代 daemon，退出释放网络和自己的 UI 文件资源。

共享 `--skill` 要求原 Service 发布 `run_skill_selection`，选择随本次原 Command 保存，不修改 daemon 全局配置。未传该选项时省略选择字段，保持配置目录；每次 `run/resume` 独立选择。原 ID 的查询和未知回执处理保留同一选择，不重新 POST。正式候选也复用该共享路径；macOS 本机验证不扩展为三平台资格。

共享验证分别位于[连接准入](test/isolated/shared-service.test.ts)、[实际 CLI 子进程](test/isolated/shared-cli.test.ts)与[实际 TUI PTY](test/isolated/tui-shared-host.test.ts)。连接测试包括原实例/能力/工作区拒绝、多个客户端断开后 held Run 继续、安全诊断无假 Store，以及没有 Service/node_modules 的包外宿主导入。CLI 组合验证已有 paired 完整输出、开发 selector、无 Service 资产的离线维护；共享 SIGTERM 同时覆盖模型等待和保持 stdin 开放的真实人工提问，后者先 dispose 本地 answer reader，保留原 pending Interaction。测试均使用自有临时 profile、固定模型与所属进程；精确结果归[实施进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。

TUI 观察不可用独立于快照读取失败：SSE 出错而 HTTP 仍健康时，刷新或切换不能清掉持续观察失联。宿主只由公共 Client 已校验的原 Store `onReady` 恢复观察状态；reset 先取得原读取基线和完整事实，不能因为失联标志阻止这次必要只读恢复。snapshot 成功不推进事件 ACK，也不使停止的 observer 看起来正常。

## 开发 TUI 模型设置

TUI 的 `/model` 和首次向导把明确选中的可用模型交给当前会话。直接引导和明确恢复在提交时核对选择与思考档位。运行中的原调用和已派发的子任务沿用原绑定。命令行新会话应传 `--model <ID>`，已有会话省略时由 Service 核对同一会话的选择。

`host/tui.tsx` 将公共 `listAllSkills(workspaceId,{storeId,signal})` 接入 `/skills`。全部页使用原准入 Store 与当前 Workspace，在固定目录 revision 下完整收集；宿主不扫描 Skill 文件、读取正文或制造执行请求。目录仅展示普通知识 metadata；R 刷新，Esc/Ctrl+C 释放所属读取。配对/共享使用同一方法，退出按已有所属生命周期处理。

[模型 controller 测试](../../packages/ui/test/tui/models.test.tsx) 核对 stale、原观察、迟到与原查询；[实际 PTY 测试](test/isolated/tui-models-host.test.ts) 使用自有临时 profile、固定本机 compatible Provider 和标准 80×24 终端验证真实按键。最终资格与失败过程记录于[实施进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。此接入不扩展 Native 的有限设置 IPC，也不代表远端模型发现或正式旧 TUI 切换完成。

2026-10-15 Windows x64／Bun 1.4.2 的同一完整模型文件 3pass／23expects：paired 与 shared 均经首次信任页真实确认，读取自有用户模型文件，原 held Run 使用 one，保存默认 two/effort high 后下一 Run 使用 two/high；POST2、原 GET1、模型 Mutation2 与正常退出保持。shared 退出不停止原 daemon，随后由原生命周期身份正常关闭。夹具的 Profile/UI 目录用同一平台私有目录工具创建，不改宿主 ACL；驱动在原 10秒观察预算内并行观察重复保存的短暂拒绝提示，不以旧累计画面代替当前状态。普通无诊断 [Ink PTY](test/isolated/tui-ink-host.test.ts)另 1pass／7expects，核首次信任、原完整正文、一次实际请求与所属退出；这些是 Windows 本机有限证据，不替代 macOS/Linux 或安装版资格。

该[完整模型文件](test/isolated/tui-models-host.test.ts)的paired／shared两个40秒整链及原有限CAS review现消费[共享驱动](test/fixtures/tui-models-driver.ts)。原held Run仍model one；default改two的首次POST已收到response后抛原owned_lost_reply，明确查询前重复保存阻挡；effort high不影响原Run，原完成one／下一真实Run two/high、POST2／原GET1／HostMutation2保持。这是原回应后异常注入，不冒称物理socket毁损。18个原Bun expect及六项原Python检查等义保留，10秒观察／150ms key／5秒provider／6＋3秒退出不改；真实runTUIHost及默认开发Service／SQLite、开发raw daemon装配保持，Windows使用SID pipe和原Profile／instance的公共Lifecycle。paired实际TUI／同birth Service正常0，shared TUI detach保daemon live后其所属普通退出另核；unknown保错误和根。macOS完整3pass／23expects／10.44秒；新增退出观察误用pid-only onLaunched的真实红已保留并改透明真实spawn观察，准确范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12tui-完整管理模型设置与主机状态的三端测试)。

2026-10-19该模型整文件3项73断言12.15秒通过；后续独立探针明确New task，并沿public/raw/business/Run核实际one与two/high封存配置和成功Model原Source，原2POST/1GET/丢回执CAS/paired与shared退出及全部预算保持。[权限PTY整文件](test/isolated/tui-permissions-host.test.ts)另1项40断言15.57秒，第二、第三轮明确独立工作，核3/3/1业务Model、准确第三业务Command取消；原7业务+3审核、两效果两答案、grant2→clear0及40秒整例保持。两个证明Runtime只以deny-all读取原Model输入，前后cursor不变，不参与实际Service授权。

开发 `job reconcile <root-session> --input <ReconcileJobRequest JSON> [--server <local socket>]` 使用原 profile/Workspace 的配对或共享 Service。input 固定 `kind:"job.reconcile"`、expectedStoreId、commandId、executionId、expectedResultRevision，不能提交 adapter、关联或结果。`src/job-reconcile.ts` 在输出中保存准确原意图，丢回应只 GET 原 Command，同一 Client/commandId 不重复 POST；闭合回执必须匹配原 Store/Session/Execution/revision。verified退出0，已知拒绝1，unresolved/accepted/坏回执/未知2。0只证明核实，不表示原 Run 已恢复或工具重新执行。

Ctrl+C 中止该客户端的查询等待并返回130；共享模式仅detach，不取消原 Job 或其他工作。配套模式仍由所属进程关闭机制排空。`lookupJobReconcile` 可显式再查原申请；没有自动重发或后台轮询核实。CLI resume继续新任务、maintenance reconcile核实离线恢复journal，两者语义不变。[协议和参数](test/job-reconcile.test.ts)与[实际编译argv配对/共享宿主](test/isolated/job-reconcile-host.test.ts)分别验证丢回执/坏身份及冷外部ledger只查询一次、零重复效果与所属进程清理。

## 开发 CLI/TUI 宿主状态

`run --execution-status|--release-status|--telemetry-status` 支持配对与显式共享 Service。连接需要实际 `host_status`，使用 Client 的同一有限诊断；共享模式不选择配套资产、不停 daemon，配对退出只清理本次所属 Service。stdout 只输出一个 `{identity,scope,execution|release|telemetry}` JSON；原信任意图与宿主收尾提示使用 stderr，未知信任回执仍只查原 ID。

状态查询先定位准确 Workspace，显式 thread 必须已存在且匹配选定 Workspace。未信任时拒绝；只有显式 `--trust-workspace` 才注册缺失 Workspace 并保存原 revision/身份的信任 CAS，不创建 Session/Run 或发送任务。已信任的查询不新增业务记录。Store 不可用时只读无 scope 的安全诊断，输出 unavailable 并退出2；不尝试建库替代或信任写入。模型/Skill/权限任务选项不因状态读取而执行或改写 Session。

开发 TUI `/status` 通过有限 status port 调用同一 HTTP GET。host固定原 profile显示名和paired/shared模式，复核准入身份后只向UI传有限事实；观察流状态与诊断GET分开，GET成功不清除SSE失联。关闭或切换只释放所属读取，失败保最后确认事实并标当前unknown；不会取消Run或关闭Service。面板使用明确字段，不把完整DTO序列化到终端，更不显示token、endpoint或本机路径。该状态迁移不证明正式release/sandbox/exporter装配已具备。

[真实编译CLI状态](test/isolated/status-host.test.ts)验证配对/共享三flag、纯JSON、信任CAS、坏配置、原scope与零Provider/凭据backend访问；[真实80×24 TUI](test/isolated/tui-status-host.test.ts)验证paired/shared、读取失败重试与daemon强杀后的unknown，原运行和所属进程分别核实。

该[TUI状态完整文件](test/isolated/tui-status-host.test.ts)现用[共享Bun驱动](test/fixtures/tui-status-driver.ts)执行paired／shared／shared-loss三条原40秒链。原Build owned-status与Shell unavailable诊断保留，不能改成正式候选身份或删除不可用检查；当前built开发Service／raw daemon／有限Web／默认SQLite如实保留，未伪造runtimeProtection。原scope／Store、GET失败保最后确认事实／重读、daemon真实强杀后unknown、SECRET／private path／access key／endpoint不展示、零Model／Run／Execution／cancel、正常TUI退出与shared daemon不被detach关闭保持。五个原Bun静态expect及十二项Python检查保留，10秒观察／6＋3秒退出不变。Windows由实际持有daemon的父进程原生taskkill /pid /f并等真实异常退出／ESRCH，POSIX仍SIGKILL；正常收尾Windows沿准确bootstrap的Lifecycle，POSIX仍SIGTERM。分类依据实际exited，不能以信号退出时可能仍null的exitCode字段假称存活；正常和abrupt回执分开，unknown保所属根。macOS3pass／11expects／3.88秒；正常关闭检查误套已强杀daemon的红已保留并修正，原断言不删。证据与未验范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12tui-完整管理模型设置与主机状态的三端测试)，不代正式安装／三平台／持续资源资格。

## 开发 TUI Skill 目录

`host/tui.tsx` 将公共 `listAllSkills(workspaceId,{storeId,signal})` 接入 `/skills`。全部页使用原准入 Store 与当前 Workspace，在固定目录 revision 下完整收集；宿主不扫描 Skill 文件、读取正文或制造执行请求。仅确认 `skill_workflow_catalogue/run_extension_inputs` 两项能力时设置 `workflow:'manual'` 和 port 的 `workflowActivation`；无能力仍保持原知识目录。目录面板仅查看 metadata、独立 Workflow 资格与有限原因；R 刷新，Esc/Ctrl+C 释放所属读取。配对/共享使用同一方法，退出按已有所属生命周期处理。

共享 UI controller 只读取普通 Skill 知识目录，不生成 Skill 激活命令；MCP prompt 的动态选择仍由独立原目录负责。原 Store、目录 revision、scope、草稿和 unknown Command 查询边界保持。

同一[完整目录文件](test/isolated/tui-skills-host.test.ts)现沿[共享Bun驱动](test/fixtures/tui-skills-driver.ts)运行paired／shared两例，内嵌Python及Python sqlite3驱动已退役。304真实来源完整分页、同revision／唯一ID、available／disabled／broken／missing、首尾导航、held首page迟到隔离、Session b实际文件刷新、关闭重开与四次五张真实SQLite表只读计数相等保持，原14个Python assert完整迁入Node。知识查看仍零Model／脚本效果；paired所属Service退出，shared TUI退出仅detach且原daemon仍live。系统tmpdir／标准file URL、Windows USERPROFILE／正式SID pipe与私有失败IPC接线；Windows结束测试时用启动前已选Profile／instance绑定的公共Lifecycle if_idle核实际exit0，POSIX保真实SIGTERM。原10秒step、5秒held、100／200ms实际等待、6＋3退出和40秒整例不变；macOS原完整文件2pass／10expects／4.46秒，最后仅Windows身份绑定补正由CLI完整类型核实，原生资格仍后置。

## 开发 TUI 显示偏好

`/theme` 与 `/language` 使用本机宿主 [tui-preferences.ts](host/tui-preferences.ts)，通过 UI 的有限 preference port 读写用户 `~/.kite-code/kite-code.jsonc` 的 ui 对象。默认 `language: system`、`colorPreset: blue`、`theme: dark`；基础 `theme` 支持手工配置 dark/light。语言可选 system、zh-CN、en-US，配色可选 teal、blue、purple、cyan、mono。macOS 的 system 优先有界读取 AppleLanguages，再使用 Intl locale；其他平台使用 Intl。该新数据基线不读取旧用户目录，也不写模型用户文件 `~/.kite-code/kite-code.jsonc`。

宿主持续持有 profile shared lease，读取和发布时核实原真实使用权、私有路径及文件；实际保存复用 configuration leaf 的稳定短文件锁、完整字节 SHA CAS、JSONC 单字段编辑和持久原子替换，保留无关字段与可保留注释。损坏、非法值、links、宽权限或失效 lease 局部拒绝。旧 revision 冲突不自动重试；另一个终端写入后需重新读取再明确选择。保存失败保留原显示值，发布后无法确认则报告有限 unknown 原因并允许重读。偏好文件纳入维护备份原字节资产，文件锁本身不进入备份。

设置属于当前 profile 的终端显示，不随 Session 切换、不依赖 SSE 写入准入，不提交 Command、Run、Model 或权限。关闭选择器不取消业务工作。正式 Terminal 和开发入口使用同一 host/renderer。[TerminalHost](host/tui.tsx)只经 UI 公共 `translateTuiLabel` 翻译宿主固定快捷键和创建提示；未知原创建回执保准确原 ID，不改变原查回操作。所有业务正文、命令 JSON、机器值和错误原因保原文。

原[完整偏好 PTY](test/isolated/tui-preferences-host.test.ts)在 macOS paired/shared 两模式核真实语言保存后的宿主提示、空 Job 目录、显式恢复、只读文件恢复和 Unicode bracketed paste；原保存失败旧配色/语言、profile 冷重开、Provider1、五张业务表计数不增加及所属 Service 正常关闭/共享 detach 的断言保持。中文输入显示和原正文保真另有 UI 回归，实际版本与阶段完整默认见[实施进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08正式-tui-的语言提示与原始内容)；该本机资格不证明其他平台或完整 V1.3 退出。

该完整文件现共用 [CLI 测试 PTY 原语](test/fixtures/tui-pty.ts)与[偏好驱动](test/fixtures/tui-preferences-pty.ts)，三端保原真实ANSI配色、保存失败旧值、原英文正文、两次宿主退出与五张业务表的五次计数一致。SQLite使用真实只读连接；Unicode粘贴数量按码点计算，保原Python语义。Windows共享端点选择正式SID named pipe，POSIX保持显式socket；临时目录和workspace file URL按宿主选择。Windows shared测试收尾绑定原bootstrap profile／instance，经公共Lifecycle `if_idle`在9秒内等待原daemon正常exit0，POSIX仍保真实SIGTERM；仅网络回执未知可以继续核实际退出，身份或业务拒绝不吞掉。10秒读取、6＋3秒TUI正常退出、40秒整例保持。三端CI执行同一完整文件，当前实际结果仍限macOS。

## 通用终端候选安装

新 `release:terminal` 的构建、完整 npm/固定 Bun 闭包、归档、安装、升级、回滚和使用锁卸载见[终端制品 owner](docs/terminal-release.md)。安装入口使用完整候选身份与独立 `default` profile；真实 macOS 搬迁与生命周期已验证，根正式入口已切换，完整跨平台资格仍待取得。

## 问题与嵌套审批

CLI 保持原 Command 的 Store／Session／Run scope。嵌套 Job 的审批继续沿真实 parent Execution 链核准确归属；陌生 scope、循环、缺失事实和未知结果不能通过回答其他卡片继续。Workflow 核验问题及其专用夹具已随执行能力移除。

## 显式冷恢复消费者

报告回执 `report_deferred` 显示为 `deferred`，CLI 退出 2；它保留原申请与原因，不读取 null Run ID，不误报失败、抑制或结果未知。日志保该 phase，冷查回只 GET 原申请；权限与人工工作优先顺序仍由 Service 决定。[日志与 caller 回归](test/recovery-journal.test.ts)覆盖暂缓、重开、原 ID 查询和零重新提交。

开发宿主提供 `recovery run <root-session> --input <ResumeRunRequest JSON>`、`recovery report <root-session> <original report Command ID> --input <ResumeJobReportRequest JSON>` 和 `recovery interrupt <root-session> --input <RecoverSessionRequest JSON>`。`resume` 继续表示已有会话的新 follow-up。Run 和 report 目标必须明确提供，提交前分别实际读取原 `getRun` / `getCommand` 并核对 ID、Store、Session；report 还须是原 `job.report`，不会从有限 view、活动 Run 或 pending input 目录猜目标。interrupt 只接受 `decision:interrupt`，公共请求不接受 owner generation、lease 或其他私有执行权。

[src/recovery.ts](src/recovery.ts) 封存原 Store、Session、commandId 和目标请求。CLI 和 TUI host 使用 [recovery-journal.ts](host/recovery-journal.ts) 在首次 POST 前持久发布 `ui/recovery.json`；闭合 version 1、最多 128 条、256 KiB，只有原公共 ID、目标、明确 interrupt 决定和 caller phase，不保存凭据或私有执行权，也不构成 Core 权威。宿主持有公开 profile-use lease，使用 `tui_private` 数据锁与私有权限、身份核验和 fsync 原子发布。冲突、满槽、坏文件、链接或不可用使用权局部拒绝且零 POST；未知和已确认申请均不自动驱逐，关闭面板不等于终态。旧 Store/Session 身份永久保留，不能重标到恢复后的新 Store。

`recovery list <root-session> --input '{"expectedStoreId":"..."}'` 读取当前原 scope 的 caller 目录；`recovery lookup <original-session> --input '{"expectedStoreId":"...","commandId":"..."}'` 按保存申请只 GET 原命令，也接受完整封存 `RecoveryIntent`。冷进程中的 submitting/accepted 只作为待核实意图，不重复提交。TUI `/recovery` 通过有限 host port 恢复未决记录；组件不开文件，切换/关闭不丢原 unknown，回到原会话主界面后自动只读核对原申请。

回执须通过公共专用 decoder 与原 command/Store/Session/目标绑定；恢复 Run 再读取准确原 Run 并核对 originCommandId，report Run 的来源仍是原报告 command。`resumed` / `applied` 不表示模型完成。CLI [原 Run 观察器](src/index.ts) 固定原 runId/originCommandId，持续读取实际生命周期并复用原审批、question、附件和严格原答案回执；嵌套 Job 沿持久 parent chain 核归属。只读正常观察没有隐性总期限，Ctrl+C 结束本次等待、退出 130，零普通 work cancel。非交互 EOF 或未知原答案不能证明完成，仍活动时明确输出观察结束与 paired 所属 Service 收尾/shared detach；退出 0 仅在实际 completed 或无未知执行的显式中断回执，1 为明确失败/抑制，2 为受理/待交互/未知。中断回执保留实际 Tool/Model 未知列表，不把原未知效果改成成功。

[recovery-host.test.ts](test/isolated/recovery-host.test.ts) 使用编译默认 Service、固定 loopback SDK、普通 Ask 原 files.write 审批和 disposable owned SQLite，在原 Service SIGKILL 后验证接续/中断、一次 POST 与首次原 GET 丢回执；编译 paired/shared CLI 核原卡一次回答、准确决定 revision、原 Run 完成或中断、保存目录与冷 reference lookup、零 cancel 与重复效果。[tui-recovery-host.test.ts](test/isolated/tui-recovery-host.test.ts) 使用真实 80×24 PTY，另验证 TUI 宿主 SIGKILL、配对 Service 退出和冷进程从 durable journal 只原 GET，Ctrl+C 停止所属读取，关闭面板后的自动原回执核对保留原 scope。

恢复 PTY 的 Run、interrupt 与 report 窗口在原查询中发送 Ctrl+C，关闭面板后等自动原 ID 查询，沿同一原请求检查结果；暖/冷独立申请、原审批、单 POST、原 GET 与实际 Run/效果断言保持。共享 [恢复面板](../../packages/ui/src/tui/recovery-panel.tsx)区分控制批次与 bracketed paste，原材料和当前控件分别按其实际输出核对。完整默认负载及 scoped 结果归[总体进度](../../docs/plans/unified-agent-refactor-v1-progress.md)，不由驱动等待或有限组件反例推定全平台恢复资格。

该完整恢复文件已移除POSIX Python驱动，由[恢复驱动](test/fixtures/tui-recovery-pty.ts)使用共用Bun PTY／ConPTY。生成宿主经现有编译夹具处理标准file URL与真实Ink/React闭包，不回退源码。10秒读取、6＋3秒退出及30秒整例保持；冷强杀先核原Service存活，POSIX实际SIGKILL／Windows所属树强制终止后核host exit、PTY EOF与原Service消失，保原6秒Service期限。冷原Store／Session／commandId、唯一warm POST、cold零POST与原GET均保留；正常退出必须0与EOF。三端CI接线和本机macOS证据分别记录，Win/Linux实际资格仍待后续执行。

[recovery-report-host.test.ts](test/isolated/recovery-report-host.test.ts) 与同一 PTY fixture 使用显式 program-host afterTurn policy、冻结 reader 角色/model/Task 与真实原 `job.report`：父 Run 已完成，独立 Child Job 批准且效果一次，冷恢复只生成唯一来源绑定的 report Run，report completion 通过原 ledger/SQLite 核实。该隔离测试宿主只将准确内部 `builtin.task/task@1` 显式置于模型表面，保留原定义、schema、版本、权限和恢复屏障；初始、step及恢复共用同一真实全局定义，普通配置没有启用旧协议的开关。该证据负责内部typed报告恢复，普通六工具的结果接纳归[Task owner](../../packages/agent/src/extensions/task/README.md)。当前 macOS 开发资格不代表全部公共报告、崩溃窗口或其他平台。

## 开发 TUI 输入编辑

通用 UI composer 提供原 scope 的 grapheme 光标、视觉行导航、历史、固定 slash 候选与真正 bracketed paste；CLI host 继续保存原完整 draft，输入层不扫描文件或取得业务执行权。[80×24 composer fixture](test/isolated/tui-composer-host.test.ts) 使用默认编译 Service、同 Store 明确新 Session、普通 Ask 与实际 loopback SDK relay，核对中文/emoji/combining中间编辑、原完整 CRLF/LF 粘贴一次提交、块删除、补全零提前 POST、真实 held Model 时多行草稿落盘、历史与会话切换，以及原审批一次回答后的 SQLite 完成。relay只保持并转发真实 SDK 响应，不伪造业务成功。

同一完整文件现用[共享 PTY composer 驱动](test/fixtures/tui-composer-pty.ts)替代 Python／POSIX。三次会话切换仍在原10秒内核当前解析后的完整画面、原 Session、选择器与准确高亮原 ID，不从被清除的历史命中。普通 material wait 保同次按键后输出；真实 held draft 5秒、100ms key pump、6＋3秒正常退出及30秒整例保持。原12项 Python 检查映射为 native assert，Bun 业务断言、完整编辑／粘贴、POST2／Provider3和两份会话草稿保持。macOS 完整原文件实际1pass／12expects／7.73秒，Win/Linux 源码与 workflow 接线不算原生通过，准确冻结证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12composerworkflow-问题和-planning-完整三端测试)。

原已中断 Session 的后继输入曾在 composer 诊断中暴露未闭合 Tool history，真实失败日志已交 Core owner；本 fixture 的新明确 Session 资格不能替代那个恢复场景。文件补全、全部输入队列与完整正式终端切换仍分别待闭合。

开发 TUI `Ctrl+B` 已接 UI 的独立 pending 卡选择器。CLI host 保持原 Store 的完整分页公共目录与完整 artifact reader；选择和各卡草稿仅属 UI，POST 仍固定原展示 Session/card/revision，不从父 Run 或有限 view 推导权限。UI 的 [真实四卡 PTY](../../packages/ui/test/isolated/tui/pending-cards.test.ts) 使用 configured Core/Service 证明 sibling/root/ordinary required Job 的独立原作用域与完整附件；实际 `skill.workflow.verify` 默认工厂资格继续由本包 Workflow question/compensation fixture 单独提供。

[Workflow question PTY](https://github.com/ferqx/kite-code/blob/840f71b315e5b2a48f370449ddb3dd5048dfdee8/apps/cli/test/isolated/tui-workflow-question-host.test.ts)和[共享驱动](https://github.com/ferqx/kite-code/blob/840f71b315e5b2a48f370449ddb3dd5048dfdee8/apps/cli/test/fixtures/tui-workflow-question-pty.ts)保 replan／waive／cancel 完整流程。最终答复仍在原10秒内核当前完整原 Session、第二题与完整 Answer 后单次 Enter；旧累计画面不证明输入 ready。原独立审批、一次 Answer POST、物理丢原回应／首 GET、按同一原 ID 自动查询、完整答案／proof／attempt／revision／原 Run 终态及40秒整例保持。自动原回执核对不清理正文；最终 Model 正文检查仅接受原 Question 最后 Enter 开启的独立实际字节窗口，原查询期间仍保完整正文，不能读取此前任意输出或用数据库完成代正文。真实默认 native 首次 waive 红及修正后原3case／70expects归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12composerworkflow-问题和-planning-完整三端测试)。生产输入守卫、schema与权限保持；Ctrl+L 已移除，显式 /clear 仍只清理显示。

[Workflow 夹具](https://github.com/ferqx/kite-code/blob/840f71b315e5b2a48f370449ddb3dd5048dfdee8/apps/cli/test/fixtures/workflow-question-profile.ts)的 macOS 专用 supervisor／programmatic Service wrapper 已退役，TUI 和原[CLI JSON replan／waive](https://github.com/ferqx/kite-code/blob/840f71b315e5b2a48f370449ddb3dd5048dfdee8/apps/cli/test/isolated/workflow-question-host.test.ts)统一消费实际构建的 `@kite-ai/service/main.js`。正式装配自行选择合格后端；Linux 需要原 native init／Bubblewrap，Windows 缺 verifier 后端继续 fail closed，不能以普通 runner 或 skip 代替。Planning 无 Skill，不再因复用该夹具而装配 macOS 专用验证器。

正式与开发 TUI 的 `/background` 由 [host](host/tui.tsx)仅接公共 SDK getExecution、getRun、listExecutionOutput、getView、listMessages、getModelOutput、cancelExecution/getCommand。UI 不获得 profile 文件、私有 ledger 或新的执行权。当前 Store 准入和原 Job 出处分开封存；恢复历史目录只读，输出与 child 读取保原 ID/definition/version 和完整原结果。child 日志沿实际 carrier/parent chain、原 Message/Model Execution/Run 与公共 child Session 关系核原 scope，Model 全文仍由当前 Store 的 SDK 完整 reader 校验。停止仅允许当前来源的准确活动 Job，独立于父 Run；响应未知只查原 Command。输出 gap 保持原事实，关闭读取和切会话不取消执行；正式 host 的持久停止意图沿[普通 caller](#tui-普通-caller-的持久原意图)，不提供 caller port 的有限组件只有内存意图。

[真实恢复读取](../../tests/isolated/unified-agent/restored-tui-background.test.tsx)核实际 A→B 维护恢复、两次冷 HTTP、目录只读标记、220 项原输出/gap、完整 child Model 原文与零重放；它调用同一 TUI controller/reader 及公共 host 端口，但不称实际 installed 恢复 PTY。原 Job/child PTY 和下面的持久停止 host PTY 保各自完整文件、按键、断言及期限，正式 getRun 接线已类型核实；准确红绿、复用范围及剩余退出条件归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10恢复后-tui-后台任务完整读取)。

UI 的 [真实 Job/child PTY](../../packages/ui/test/isolated/tui/executions.test.ts) 在 80×24 与 owned Service 证明原 Job 选择性停止、两条独立完整保留输出/gap、父 Run 完成后完整分页 child 历史和具名外置 Model 正文。实际线端一条停止 POST、原 Command 两条 GET，以及另一 Job 零取消和正常成功分别核验；该资格使用 configured harmless host policy，未覆盖默认 Shell adapter 或应用强杀后的 Job stop 意图持久化。

开发 TUI 的 `/plan`、`/plan <任务>` 与 Shift+Tab 复用公共 extensionInputs，不增加 profile/权限写入端口。空操作只切换原 Store/Workspace/Session 的下一次草稿；Planning 正文 POST 为 run.start 或原 Run 后的 input.follow_up，原 unknown 保冻结意图并只查询原 Command。模式不成为默认 Full 或跨会话授权。

[tui-planning-host.test.ts](test/isolated/tui-planning-host.test.ts) 的 slash-task/draft-mode/active-queued/scope-draft 四个真实 80×24 场景使用[共享 Planning 驱动](test/fixtures/tui-planning-pty.ts)、系统临时目录、标准 file URL 与真实 built 默认 Service，显式替换 owned 配置为 files.read/write 和固定兼容 Model，无 Skill 参与。原 Full 下先写失败；约143KB真实 Plan Artifact 由公共 SDK 完整读取一次，首 answer POST/首原 GET 丢回应后仍只有一条原答案及原 GET 两次。SQLite 核实际决定 revision、原 Run Planning snapshot、单次写入、真实 planning.update 效果 receipt/completePlan 与最终 completed；所属 Service 正常收尾。该 canonical disposable workspace 不替代普通路径 alias 平台资格，active-queued 实际冻结原 Run/selection，明确独立新计划意图后，原Run在安全边界收束，随后沿实际业务回执运行唯一新rootWork规划；scope-draft 保另一原 Session 未提交文字与 Planning 模式，零另 Session Run。原8秒 wait／Run、100ms key pump、6＋3秒正常退出及30秒整例保持；原41个Bun断言和6项Python检查保留。本轮macOS原完整4case实际4pass／152expects／43.77秒，active-queued另核准确public/raw/decision/business及原plan extensionInputs，父原两次Model与规划权限上限分别保持；客户端强杀后的申请意图查回、其他平台原生或完整正式旧入口仍未由此资格覆盖。

## 开发 TUI Workspace 文件候选

[host/file-candidates.ts](host/file-candidates.ts) 实现 UI 的有限 readonly port；renderer 只给原 Store/Session/Workspace、query 和 opaque cursor，不能给 FS root。host 用实际 getView/listWorkspaces 核原身份，再交给私有[平台读取端口](host/file-candidate-filesystem.ts)：[POSIX](host/file-candidate-posix.ts)保持祖先逐段 no-follow openat 和目录 FD，[Windows](host/file-candidate-windows.ts)以原父 HANDLE 相对打开和枚举。两者只读取相对文件名及同目录 `.gitignore`，不读取候选文件正文；公共层继续拥有 scope、ignore、匹配、完整分页和取消。固定排除与隐藏项保留；每个目录的 .gitignore 配置仅由同目录原 FD／HANDLE no-follow 打开，核 regular/nlink/严格 UTF-8/前后事实，使用直接声明且精确锁定的 ignore 5.3.2 保留 comments/negation/嵌套 scope。坏配置、符号链接及变化子树明确 unavailable，不读取外部目标；目录更换/原 SDK scope 改变失败。配置按块读取并响应取消，候选目录没有首 500/8 项裁剪或新目录 quota；匹配排序后用固定 snapshot 完整分页。

[test/isolated/tui-file-candidates-host.test.ts](test/isolated/tui-file-candidates-host.test.ts) 的真实 owned Service/SDK/SQLite 与[共享80×24 PTY驱动](test/fixtures/tui-file-candidates-driver.ts)核对 605 文件穷尽、嵌套 ignore、坏 UTF-8/硬链/外部 symlink、中文空格与精确闭合普通文本。Tab、Esc 后编辑及候选 Ctrl+C 只影响本地读取，网络零 POST、files Session 零 Run、固定 provider 不增请求；真实另一 Workspace 的延迟原页不发布到新草稿。独立 built adapter 在源码目录外解析同一已安装 ignore@5.3.2 资产，不以 transitive/root import 绕过依赖声明。文件引用只是普通输入文本，未自动转成附件读取或 Model source。POSIX 保原物理 quote/backslash 文件名与精确草稿；Windows 使用合法的中文空格文件名，仍核真实 Tab 和 JSON quoted 草稿，非法物理文件名不伪称 Windows 资格；转义 token 合同仍由原[共享 Composer 测试](../../packages/ui/test/tui/file-candidates.test.tsx)负责。原23个 Bun expect、7个 Python 检查和10秒读取／5秒草稿／每键100ms／6＋3秒退出／30秒整例保持，另核实际所属 Service 启动与正常退出。原完整整例及预算保持；Windows 只读后端的源码接线、[三端记录解码](test/file-candidate-windows-records.test.ts)和[平台原生验证](test/isolated/file-candidate-windows-native.test.ts)不能替代 Windows 实际运行。当前 Linux／Windows 原生和完整正式旧入口仍未资格通过，准确证据归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12权限授权和-workspace-文件候选的完整三端测试)。

Windows 源码当前覆盖 x64 本地盘符 Workspace；UNC 和其他架构仍明确拒绝，未取得支持资格。Windows 读取端口参考[普通 Files 的原 HANDLE 合同](../../packages/agent/native/files/README.md)中的 `NtCreateFile`／身份／目录枚举 API；Files 已迁入 Node-API，TUI 候选仍由自己的只读 owner 实现，不跨包导入私有 `WorkspaceFileIo`，也不取得 Files 的写入、SID 或恢复能力。它沿普通 Workspace 既有 DACL 读取，固定 `.gitignore` 从原 HANDLE 读到 EOF 并核单链接及前后事实；reparse、类型不明、对象变化和关闭未知明确失败。DLL 惰性初始化，POSIX 导入不执行 Windows native I/O。[官方目录记录定义](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_both_dir_info)和[相对对象打开](https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntcreatefile)只说明 API 合同，实际平台资格仍后置。原 Workspace Files／Windows Shell／私有 Profile 政策保持各自 owner。

### TUI 普通 caller 的持久原意图

[TUI caller port](host/caller-port.ts) 与 [私有 journal](host/caller-journal.ts) 在首次发送普通 `run.start`、`input.steer`、`input.follow_up`（包含单次 Plan/Workflow envelope）、原 `command.cancel` 和准确 `execution.cancel` 前，持久发布独立 `ui/caller-intents.json` version 1。每条完整保存原 Store/Workspace/Session、认证 subject、Command ID、精确 target、完整闭合请求、完整正文 SHA 与公共 canonical request SHA；另存原草稿 ID/revision/text SHA，不把它作为新的执行权限。摘要及文件操作只属于 Node host；UI 不打开文件或取得 token/generation。私有文件 0600/regular/nlink1、目录 0700、公开 profile-use 与 `tui_private` 锁、UTF-8/etag CAS、write/fsync/rename/dir fsync 均在首次 POST 前完成。

容量为 128 条和整文件 16 MiB，属于本地私有元数据限制；满槽、容量、冲突、损坏、链接或使用权失败明确拒绝且零 POST，不裁正文或驱逐未确认记录。首次 POST 权只由成功新建记录获得并只消费一次；同 ID 已有记录（包括尚无服务端回执的 submitting）一律只 GET。冷 submitting/accepted 转 unknown，丢回执、缺失或错误证明保持原 unknown。查回精确核原 Command kind/Store/Session/subject/requestDigest、原 Session 的 Workspace，以及 Work receipt 的实际 Run/originCommand 或 steer target/context；cancel requested 仅表示请求取消，applied Work 不表示 Run 已完成。

`/recovery` 列出所有保存 caller，以箭头选择，Ctrl+V 查看完整冻结请求；Ctrl+D 仅显式清除已核实 applied/rejected。Ctrl+C/关闭面板只停本次读取，关闭后回原会话由已有退避自动只读查询原 Command；Ctrl+L 无操作，切 Session 不改原身份。查回不会清理冷进程新草稿或单次 Plan 开关。原 caller 的取消优先保原 Command scope，Job 停止另核准确原新鲜 Job，零借父 Run 或另一 Job。有限端口的局部 prepare 失败保留输入，允许用户解决容量后明确新申请。普通 CLI JSON Work 入口共用下述有限 caller port。

真实资格由 [Work强杀PTY](test/isolated/tui-caller-intents-host.test.ts)、[三种原请求强杀](test/isolated/caller-kind-crash.test.ts)、[大正文／容量／身份反例](test/isolated/caller-port-host.test.ts)和[Job Stop强杀PTY](test/isolated/tui-caller-job-stop.test.ts)分别证明。Work保默认compiled paired Service／实际runTUIHost及[共享驱动](test/fixtures/tui-caller-intents-driver.ts)：prepared持久后实际POST0、POST真实提交／回应丢失后中断，冷只查原ID；首GET物理丢回应后仍第二次同GET，完整UTF-8／CRLF／scope／subject、原申请及Model不增加保持。Job的[夹具](test/fixtures/caller-job-profile.ts)已退役进程内Runtime／自定义Mac Shell／可信策略，改封闭built默认paired Service、真实平台Shell及公开Workspace trust／Full；[共享驱动](test/fixtures/tui-caller-job-driver.ts)保两个独立Job、原父Run已完成、准确仅一Job停止、实际cancel POST丢回应／caller强杀／冷两原GET零POST及sibling仍running／Model2。它仍是生产TUI／controller／caller port的有限宿主，非daemon bootstrap或全部Job supervisor崩溃窗口。原POSIX SIGKILL保持；Windows在同提交屏障后由实际持有caller的父／driver作caller-only taskkill，核dispatcher0／异常exit／PID gone，不伪造POSIX信号，也不强杀另持Service和同胞。移除Job的Mac skip，缺Windows正式Shell仍以实际shell_unavailable失败。原10秒读取／5秒loss／100ms pump及每例30秒保持，Work冷正常6＋3秒、Job冷6秒保持；11＋15个原Bun expect及原Python检查保留，本机Work2pass／26expects、Job1pass／16expects。实际Journal／wire／SQLite与所属PID收尾证据和平台范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12普通申请和独立-job-停止恢复的完整三端测试)；三种请求及Workflow其他崩溃窗仍按各自原资格，未由本轮扩张。

[三种原请求恢复](test/isolated/caller-kind-crash.test.ts)现保实际TUI有限caller port／默认built paired Service，完整steer、follow-up与原Command cancel的Unicode／CRLF／extensionInputs、原Run／context／scope、POST回应实际毁损、caller和原Service强制退出、冷首GET物理丢回应及再查同ID零POST均保。它不是键盘PTY窗口，不能代证全部界面或Workflow业务完成。原POSIX自发SIGKILL及断言保持；Windows在同prepared／物理POST loss后保持实际caller，由所属父进程caller-only native dispatcher核成功、实际异常退出及ESRCH，Service同样等待所属实际退出后才冷开。每例30秒及全部原断言保持，并直接核两次physical loss，避免结果unknown单独充当运输证据。实际证据和未闭合门禁归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12正式-cli-argv-和三类原请求恢复的三端测试)。

Offline maintenance v4 的 `assets.callerIntents` 与 CLI `caller_intents` 覆盖声明包含原有限私有资产；旧 v2/v3 白名单保持，展示不声明 profileComplete，也不将 UI 保存请求升级为 Core 执行 ledger。正式旧 TUI 入口、Linux/Windows 平台和其他 caller 强杀窗口仍按独立资格记录。

### 普通 CLI caller 的持久原申请

通用 CLI 的 `run/resume`、显式 Workflow 激活，以及有限 JSON 入口共用 [caller port](host/caller-port.ts) 和 `ui/caller-intents.json` v1。该文件保存原五类请求与四种固定Auth invoke、原 Store/Session/Workspace/subject/Command ID、准确 target、完整 body SHA 与公共 canonical request SHA；普通 CLI 不伪造 UI draft。首次 POST 必须在 journal write/fsync/etag CAS/rename/目录 fsync 后，已有 ID（包括 prepared 且查不到回执）只能 GET 原 Command，不换 ID 补发。128 槽、16 MiB 是该私有整文件的明确容量；未知记录不驱逐，正文不截断，满额/坏文件/硬链失败零 POST。存储格式、profile-use 锁和 Caller 维护资产与 TUI 共用；实际含固定 Auth 时采用闭合 v13，旧 v4–v12 请求文法保持，没有新增服务端任务 quota。

有限词法如下，均支持原 `--data-root`/`--kite-home` 与显式 `--server`：

```sh
kite work <sessionId> --input '<闭合 Caller DTO JSON：原五类或四固定 Auth>'
kite caller list <sessionId> --input '{"expectedStoreId":"原Store","workspaceId":"原Workspace"}'
kite caller lookup <sessionId> --input '<directory 中的完整原 intent JSON>'
```

`work` 接受原五类DTO及四个固定Auth invoke：builtin.mcp.sources、definitionVersion1、mcp.auth.login/refresh/clear/revoke，input恰serverId/full expectedReadSet。没有 URL、任意 action、私有 owner/generation 或通用 HTTP 转发。`lookup` 在资产/profile I/O 前检查闭合 intent 与摘要，随后要求本地完整原记录相等；缺记录、改正文/Store/Workspace/subject、原 GET 缺失或无法核实都保 unknown，永不补 POST。`list` 只返回原 Store/Session/Workspace 的本地申请；不是 Command/报告目录。读取关闭或 Ctrl+C 不清记录。`work run.start/input.follow_up` 依次输出完整 `caller.intent`、原 `caller.receipt`、只观察原 Command 的 `work.event` 与 `work.outcome` JSON；原申请得到实际 Run 后继续原审批、question 和完整输出生命周期，准确 Run completed 才成功退出。queued follow-up 持续查原 Command 与其实际 Run，不借当前 active Run。其他取消及Auth work和caller查询输出有限receipt/directory JSON；Auth applied仅是原Command结果，须另核mcp.auth.result，不能宣称Token保存；它们的 applied 只证明原回执，`cancel_requested` 不称目标已 cancelled。生命周期提示与原卡输入提示留给 stderr。退出 1 表示原失败或明确 prepare 未发 POST 的局部失败，2 表示尚未完成/unknown；非交互 EOF 或信号结束观察保留原记录。shared 仅 detach；paired 明确提示所属 Service 收尾可能中断仍活动的工作。

普通 `run/resume` 继续原实际分支：resume 选择 Session 后发起新 Work，并非冷恢复；普通路径构造 `run.start`，显式 Workflow 激活遇到实际 active Run 才构造冻结原 Run/context 的 follow-up。本片不改变活动处理。完整 Workflow/Plan `extensionInputs` 随原请求保存。Ctrl+C 取消是新的持久 `command.cancel` 申请，目标固定原 Work Command；paired 后续观察仍通过原 caller port，不跳过摘要/subject 检查。`runNonInteractive` 的 run/work 需要宿主提供 durable caller port；裸 Client 不具有本地持久申请权限，其他旧查询/管理语义保持。

实际资格见 [普通argv](test/isolated/cli-caller-host.test.ts)、[三种原caller强杀](test/isolated/cli-caller-kinds.test.ts)、[library与准确Job Stop](test/isolated/cli-caller-library.test.ts)、[有限参数](test/caller-arguments.test.ts)。argv使用compiled默认Service、固定本机compatible provider和owned profile，保paired／shared宿主强杀、prepared实际POST0、POST／首GET物理丢回执、完整UTF-8／CRLF Workflow申请及scope／body／subject漂移零POST。该Workflow例仍只证明原interrupted Run的queued／accepted申请与查回，不称完整业务终态。独立actual main argv正例经一次原Tool审批／真实文件效果、Provider3，核原Command的实际Run completed后才关闭Service。library三个原整例现随Job夹具消费封闭默认paired Service／真实平台Shell及公开trust／Full，原完整申请、唯一取消、原父Run完成与sibling不取消、128槽／坏文件／硬链本地拒绝零POST／原字节保持均保；原38个Bun expect保持，Windows另用真实caller-only native终止而非伪造SIGKILL。因共享装配改变完整整文件已复验，macOS3pass／38expects；准确范围与未闭合平台归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12普通申请和独立-job-停止恢复的完整三端测试)。此资格不替代Native、Win/Linux实际运行、正式全部旧入口或§35能力退出。

[正式argv完整文件](test/isolated/cli-caller-host.test.ts)的 paired／shared 恢复用例通过当前规划输入执行真实 Terminal build 和验证，消费实际runtime／daemon／Web／runtimeProtection，手工拼装daemon manifest已退役。Windows沿正式SID pipe；完整原请求、prepared POST0、真实POST和首GET丢回应、所有身份／正文反例及原查询保持。测试宿主已开开发SQLite，故候选 WAL 只由候选自带的 Electron Node 进程在首DB前选择准确已核engine／manifest并持SH执行原readonly SQL；不删WAL或改数据库设置。actual main正例仍调用runCLIProcess，经原Tool审批、唯一文件效果、Provider3和准确原Run completed后正常退出。[三类普通CLI恢复](test/isolated/cli-caller-kinds.test.ts)仍沿正式createCLICallerPort，不冒称argv或键盘：同原Service强制退出、冷同ID两GET／零POST和唯一Command保持，Windows实际原生dispatch／异常exit／ESRCH另核。标准file URL／junction及原生所属收尾替代POSIX假设，不扩故障矩阵或原预算；argv失败收尾保原出生身份至真实dead，未知不删所属资产。详细运行证据、首次SQLite真实红和平台范围归[本轮进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12正式-cli-argv-和三类原请求恢复的三端测试)。

该原整文件保持原顺序准备：开发Service fixture成功后，Terminal完整candidate在其所属根内构建，spawn同步失败落入原收尾。它在默认完整制品独占队列运行，准备仍计入各30秒testcase，不缓存旧输入或减少每链十二次cold caller。每次caller持续保存stdout／stderr、实际退出／信号／阶段；Service实际spawn的出生身份在onLaunched之前即观察，后者成功时仍核同一原PID／start。缺回执不再裸读PID文件覆盖早期退出，未知归属或未确认退出保owner和根。原完整三例／41静态断言、POSIX真实SIGKILL与Windows同屏障native终止、效果／原申请／零重发和各30秒保持。builder异常终止仅有父退出证明，不据此授全部后代资源资格；真实红、原生整文件及组合验收范围归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12默认-task-汇报与-planning-权限单点装配)。

TUI 的原 Question 取消复用 [caller port](host/caller-port.ts) 和同一 `execution.cancel` 持久申请。仅当前卡的闭合 Question proof 才允许 Host 重新读取并核 pending 状态、Store／Session／原 Execution、revision、definition 及 presentation／工作区关系；不能把 Tool 问答误当 Job，也不能借卡片名称取消任意执行。缺证明仍走原 Job 专属 guard，冷／重复申请仍只查原 ID，没有新 wire 或 journal 格式；该取消固定原 Execution，不取消整 Run。[原 Esc 旅程](../../tests/tui-system/scenarios/ask-user-esc.test.ts)核纯问答取消后同 Run 模型继续，其他适配器的未知效果保持。

## Files 三范围恢复 caller

[Files host](host/file-recovery.ts) 用真实公共 SDK 的恢复点目录、完整详情与 recovery boundary 绑定当前 Store/Session/Workspace/subject/selector。[参数解析](src/arguments.ts) 提供 `files checkpoints|list <session>`、`files detail <session> <checkpoint>`、`files restore <session> <checkpoint> --scope=session|code|both`，以及 `files intents <session>`、`files lookup|continue <session> --input '<完整原 intent JSON>'`。session 创建实际 Fork；code 只恢复文件；both 先等待原 Code Job 的明确成功，再由用户明确 continue 原 Fork。Action applied 或 launch succeeded 均不代替 Job/逐文件 journal 成功。Code 的普通独立 Ask 经完整原卡回答，不能借原 Tool、会话模式或 Fork 来源授予权限。

[独立 journal](host/file-recovery-intents.ts) 将完整原点、原 scope、所有 Code/Fork Command、restore/newSession IDs、完整请求与摘要在首次 POST 前 fsync 到 `ui/file-recovery-intents.json@1`。它沿 profile-use/private-data 锁、0600 regular/no-follow/nlink1、etag CAS、rename/目录 fsync 发布。两 leg 分别保存；冷 prepared/submitting/unknown 只查原 Command/status，没有热 permit 或自动 POST。同 restore ID 不重写，unknown 不驱逐；Store 变更保留原身份并只读，不能重标新 Store。lookup 不开始第二 leg；continue 仍核当前真实身份和 selector，both 另核原 Code 成功与 fresh detail 每 path unchanged。外部编辑或后来完成的 distinct Run 可拒绝 Fork，保留 Code succeeded/Fork not_started，零 Code 重做。最后 detail 读取与 Fork 之间的外部编辑竞争未由全局文件锁消除。

`files.restore` 输出完整冻结 intent 与原 outcome；所有请求成功 exit 0、失败 exit 1、pending/unknown/部分完成 exit 2。EOF/信号只停止本地读取，不发取消 Job/Run。TUI 共用同一 host，renderer 不持 profile/token/文件权限，操作见 [TUI 恢复指南](../../docs/handbook/clients/tui/guides/cancellation-and-recovery.md)。

原 TUI `/rewind` 的[面板](../../packages/ui/src/tui/file-recovery-panel.tsx)保目录选择、只读预览、范围选择与提交的独立步骤：目录 Enter 只读预览并进入确认，默认 both，1/2/3 依次选择 both／session／code，确认页 Enter 才申请；独立 diff reader 的 Enter 不提交。目录与预览引用用户原消息；分叉历史只通过准确 Store/Session/messageId 的唯一 `originMessage` 匹配原恢复点，不凭同名正文推定来源。处理中有普通状态提示，A 返回原审批后仍需重新进入目录，以 L/R 查回原申请；both 的 Code 成功仍不自动派发 Fork，C 才明确继续第二步。

Host 的 `readCompletion` 只读重核原成功 Code/Fork 的完整证明，按已验证 restore journal 中实际 restored/removed 的文件计数，排除 unchanged；不使用预览长度、不另写 journal、不生成热许可。保存的 succeeded phase 按合同不降级，因此该读取用私有观察副本重新核原 Command、Execution、checkpoint、每文件 postimage 与 Fork receipt，历史成功不能替代当前证明。[controller](../../packages/ui/src/tui/controller.ts)仅在同原 Store/Session/Workspace、当前原 intent 和 generation 仍匹配时消费结果；both 两腿已确认成功且完成证明有效后，才切换准确新 Session、关闭面板并显示实际恢复数量。缺少、错误、未知或迟到证明不显示完整成功，切换后的会话不被旧完成结果覆盖。

实际 [argv 三范围](test/isolated/file-recovery-argv.test.ts)、[CLI SIGKILL](test/isolated/file-recovery-crash.test.ts)、[物理丢回执](test/isolated/file-recovery-lost-replies.test.ts) 与 [第二 leg 漂移](test/isolated/file-recovery-second-leg-drift.test.ts) 使用源码外 compiled argv/default compiled Service、独立 HOME/profile、真实 SQLite/SDK 和固定兼容 Provider。真实 [80×24 PTY](test/isolated/tui-file-recovery.test.ts)、[另外两范围](test/isolated/tui-file-recovery-scopes.test.ts)、[TUI 丢回执](test/isolated/tui-file-recovery-lost-replies.test.ts) 与 [TUI 强杀冷恢复](test/isolated/tui-file-recovery-crash.test.ts) 验证目录/三范围选择、独立 Ask、原 GET 与明确第二 leg。[原连续回退旅程](../../tests/tui-system/scenarios/file-rewind.test.ts)另经当前 Host/Service 实际验证 V4→V3→V2、两次明确审批与第二步、恢复后的来源点、新会话及准确文件数量，恢复不增加 Model 调用；[完成证明反例](test/file-recovery-port.test.ts)与[controller 来源隔离](../../packages/ui/test/tui/file-recovery.test.tsx)保当前证明缺失及迟到结果边界。

四份 TUI 文件共用 [Files 恢复驱动](test/fixtures/file-recovery-pty.ts)，其Bun PTY／ConPTY、完整当前画面、EOF／退出与树终止现归 [CLI 测试公共原语](test/fixtures/tui-pty.ts)，与普通恢复、偏好和MCP连接复用；各驱动继续拥有业务流程与原预算。Files保全部原业务断言及每次等待20秒、正常退出10＋3秒、整例70／80秒预算。当前卡片以 headless 解析后的完整终端缓冲判定，包含超过24行的正文；同一次输入后已清除的旧 render 不能满足等待，审批排除条件也检查完整当前画面。仅原 `material` 断言读完整输出流；[画面回归](test/file-recovery-pty.test.ts)核长卡与有／无同步标记的清屏效果。强杀前核原 Service PID 存活，POSIX 杀所属进程组、Windows `taskkill /t /f` 杀宿主子树，并分别核宿主退出、PTY EOF 与原 Service 消失；关闭旧 PTY 后冷启动，保两腿完整请求相等、Fork未开始及冷读取零POST。正常 Ctrl+Q 必须 exit0 与完整EOF。平台差异只在这些原语，HOME与Windows USERPROFILE均属独立临时数据。

宿主编译保留已安装 Ink/React 依赖，不以 TS fallback 代替编译窗口；[编译夹具](test/fixtures/file-recovery-profile.ts)将生成入口的标准 file URL 解析回本机路径，依赖目录在 Windows 用 junction。[三端 transport workflow](../../.github/workflows/runtime-transport-qualification.yml)构建当前八workspace后执行全部四文件与画面回归，不删断言或过滤场景。本机资格仍限 macOS，Win/Linux 原生待后续 Actions，不代表正式旧 TUI 切换、Native 或阶段退出；Files 捕获范围由业务 owner 定义，不能扩称 Shell/外部编辑的完整 workspace snapshot。

## 正式前门与 Native 登记

`bun run agent` / `tui` 固定使用 `dist/unified-terminal` 的完整候选；先构建依赖和该候选。显式 source/candidate 选择不读取安装登记。独立安装的 `bin/kite` / `kite-tui` 前门可由 Native 安装器显式登记：它持原 Terminal 使用锁，复核双方 nonce、Native active 与完整 outer/inner 闭包；POSIX 执行 Native 包内 Bun 和固定 CLI/TUI。Windows 源码则转交 Native 稳定 C 前门，以内部 expected candidate 复核原选择，漂移在子进程／Profile 之前明确拒绝。Native 自身完整准入成功后才允许后续指针切换，其配套 Service 独立持同一完整闭包。Windows 原生资格仍待验，具体边界归[Native owner](../desktop/docs/native-release.md#windows-managed-native-当前实现)。

登记更新、撤销和原子指针的负责边界见[终端制品](docs/terminal-release.md)与[Native 制品](../desktop/docs/native-release.md)。纯帮助、版本、trace 及非 TTY 拒绝保持在业务准入之前。三条真实 CLI/TUI Work 已通过公共 Store 原 Command→Run 终态核对；本机证据限 macOS，不代表完整 §35 或其他平台。

待决分页当前验证见[CLI 纯页守卫](test/interaction-pages.test.ts)、[真实 40 Job 卡](test/isolated/interaction-pages.test.ts)及[真实原 work 后页](test/isolated/interaction-pages-original-work.test.ts)。后者保留先前已完成 Run 的 20 个 detached Job 审批待决，在后一原 Run 的 question 确实仍位于第二页时由 CLI 回答；回答时再次读取首页仍为原 20 卡，原 question 只产生一次效果且后一 Run completed。不能将先答完前页后移到首页的卡计为后页答复。

## TUI MCP 目录与配置选择

[原目录工具描述查看](../../packages/agent/src/mcp/README.md#原工具-metadata-的不可变保存与查看)通过公共 `decodeMcpToolsSnapshots`、`decodeMcpToolsPage` 与 `readMcpToolDescriptor` 接线。Host核当前准入 Store/subject/Session，原snapshot origin/generation/indexDigest与准确startIndex，nextAfterKey严格超过原请求afterKey；filtered空页可以前进。完整descriptor沿原publisher Artifact scope读取，currentStore与历史origin分别绑定，查询没有POST/连接/凭据或业务取消。

[Host有限端口测试](test/mcp-tools-port.test.ts)与新Ink/原15MCP组合25/550/0；其Artifact callback属于受控接线fixture，真实HTTP完整字节由Client独立40/128证明。[源码外80×24实际PTY](test/isolated/tui-mcp-tools-pty.test.ts)当前两份独立Profile并发各1/43/0、12.34s/12.33s：两代暖/冷各自选择后页Tool，完整EOF/hash后键盘到inputSchema及metadata tail，各保8份原帧。UI HTTP分别817/796条、全部GET，原RPC各4未增加，Model/credential0，四次公共getView各原Session均无Run。真实default scoped source的connect与refresh取得三个独立Ask，冷轮移除源仍读原metadata；此前832GET/cold422属于原先独立source窗口。

该candidate使用默认1MiB MCP frame预算，实际schema约714KiB；Agent与Client超过1MiB原body分别有独立资格，不将这份PTY称为大于1MiB wire。正常暖/冷TUI与所属Service均确认退出，cleanup=true并删除ownedroot。默认全图曾暴露API完成早于TUI渲染、输入被待决卡吞掉的fixture竞态；现在在原10s内等最新完整Ink帧的准确原refresh result executionId、metadata及无审批Composer后才输入，不用旧累计画面提前命中。原180s期限、43断言和helper保持。此前默认来源、GET、按键及64cells行断开红日志保留；异常timeout/throw/SIGKILL清理未因正常退出取得资格。当前Tool查看不代替认证、重连、增删或三平台发行。

同一[Tools完整文件](test/isolated/tui-mcp-tools-pty.test.ts)现使用[共享Bun PTY驱动](test/fixtures/tui-mcp-tools-pty.ts)，系统tmpdir／标准file URL／Windows junction和USERPROFILE只适配运输层。当前完整parsed render核原refresh ExecutionID／toolsMetadata／无审批Composer及每代后页Tool33，两暖冷代共8份metadata／schema尾帧；原23个Bun expect表达式和三次SDK独立Ask保持。原10秒步骤、12秒control、6＋3秒正常退出、9秒清理及180秒整例不变，诊断文件写失败仍继续清理所属host，不能放过未知清理。实际macOS原整例1pass／43expects／12.46秒，RPC4、Model／credential0、全UI GET及暖冷所属Service退出有原packet证明。Windows私有IPC仅停止测试driver进入finally，不证明OS信号；本机通过与三端源码接线不代原生资格。

[tui-mcp.ts](host/tui-mcp.ts)仅通过公共Client接固定 `mcp.servers` Query、`mcp.server.select@1`普通Action与原Command/Execution/HostMutation GET。完整安全目录与UI选择合同归[TUI owner](../../packages/ui/src/tui/README.md#mcp-安全目录与原选择意图)；host不接原始Server配置或secret，读取零连接/凭据/Model。点击时封存实际Store/Session/Workspace/identity、完整read-set、server/enabled/scope和commandId；请求SHA按实际Core canonical input核，不能用HTTP bodyDigest互换。

accepted Command保持pending；配置已保存须原subject/Store/Command kind/request SHA、原Action版本/Execution及成功结果binding、真实原config mutation请求摘要/安全CAS marker/applied receipt和公共HostMutation GET全部一致。派发失败只有明确effectAttempted:false才显示known failed；发布后SQLite receipt故障仍unknown，lookup只有原GET，不重POST或换CAS。

独立 [intent codec](host/mcp-selection-intents.ts) 与 [journal](host/mcp-selection-journal.ts) 持有 `ui/mcp-selection-intents.json@1`，不扩展普通五类 caller、答案或 Files 格式。首次 POST 前保存完整原 subject、Store/Session/Workspace/identity、Command/request、body/request SHA 和 phase；同一短 data lock 内复核冲突与容量，再经私有 temp/fsync、原 etag CAS、rename/目录同步和重读验证。最多128条、整文件16MiB，未知不淘汰；既有或冷记录永无 prepare 的热 POST 权利。冷列表按未知意图显示，由用户选择原 ID 后显式 GET；换 Store 或 subject 不匹配在 GET 前拒绝。历史 GET 不依赖当前目录或物理 Workspace 仍存在；新修改仍须核当前实际 Workspace identity 与完整 read-set。

[真实MCP Host测试](test/isolated/tui-mcp-host.test.ts)使用实际default Service/SQLite/loopback、owned config与临时credentialBackend，4项43断言通过：JSONC注释/未知值保留，原POST丢回执后单Command/Execution与只GET，实际CAS drift零修改，普通Ask批准前零修改，发布后真实HostMutation SQL故障保unknown。丢响应hook转发实际SDK后报网络未知，不宣称物理socket破坏。当前安全Query、有限启停与原Tools查看不覆盖OAuth、重连或增删；真实PTY及平台资格另按[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)保留。

[真实冷 Host](test/isolated/tui-mcp-cold.test.ts)以源码外编译 caller、物理 relay socket 丢失和准确 SIGKILL 核预 POST 与已提交两个窗口，同 Profile 冷查只 GET 原 Command/Execution/HostMutation；Server 移除和 Workspace 改名后仍能查询历史，fresh drift 零 POST。实际 [80×24 PTY](test/isolated/tui-mcp-pty.test.ts)核一份真实 MCP 修改、后续 active Run、原审批/history/drafts 保留及关闭/刷新/clear 隔离。 返回Main/clear后核当前待决输入与原卡公开事实，不要求同版本Static材料重印；当前1项21断言、9.83s，原四次Provider、一份配置POST、零MCP RPC与效果/草稿断言保持。独立 [journal 测试](test/mcp-selection-journal.test.ts)核128/16MiB、重复身份、scope冲突和坏文件。[冷重开真实80×24 TUI](test/isolated/tui-mcp-cold-pty.test.ts)由首轮真实键盘生成两份原选择并独立批准原 Job，正常 Ctrl+Q 后同 Profile/Store/subject/Session/Workspace 再开真实空目录。上下/Enter 选择第二原 ID 时零查询，再明确 Check 才唯一 GET 第二原 Command 并核原 Execution/HostMutation；冷轮所有 POST、Model、Run、凭据、MCP RPC 与取消均零，所属 TUI/Service 逐 PID ESRCH。控制端只观察/批准原卡，不代替被测试的 TUI 提交或导航。异常收尾交给仍持有实际PTY的Bun driver；未确认退出保留根并失败，不对历史数字 PID/PGID 发 fallback 信号，该异常分支未完整资格验证。当前这些实际证据均在 macOS；私有文件 owner/mode/no-follow 路径不能据此冒称 Windows 或 sealed default-main/full release 资格。备份 v8 的字节与外来 Store 冷读取由[维护 owner](../../packages/agent/src/maintenance/README.md#mcp-选择意图的独立离线资产)单独验证。

该MCP选择/清屏PTY在发送slash Enter前，先排空自有PTY已到字节，并在原10秒内核最新完整Ink帧的准确当前草稿及非Loading状态；累计历史中的`/mcp`不是输入就绪证明。原180秒整例、21断言、两次管理面板和原副作用检查保持，当前原完整文件10.88秒通过；默认负载暴露的第二次slash/Enter混入草稿反例和当前全量结果归[总体进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-08sqlite-请求内语句释放与仍失败的-rss)。

完整[配置与清屏](test/isolated/tui-mcp-pty.test.ts)和[冷配置恢复](test/isolated/tui-mcp-cold-pty.test.ts)现分别用[选择驱动](test/fixtures/tui-mcp-selection-driver.ts)及[冷驱动](test/fixtures/tui-mcp-cold-driver.ts)，两段内嵌Python退役、两个实际Service helper字节不改。配置例保原waiting_interaction／Command／Card revision、历史与另一Session私有草稿；MCP修改先accepted等待原Run完成，再接受独立Job Ask，只有一个原配置POST及一次实际文件效果。Esc／refresh／保存工具快照子 reader 的 Ctrl+C／clear／草稿 clear 不取消第二原待决 Run 或删完整历史；MCP 根面板的 Ctrl+C 仍请求取消原整轮，原完整终端字节及清屏后的原action字节窗口保持。cold例保两次真实enable／disable、原HostMutation／journal，再在实际空目录选择第二原ID零GET、明确Check只查原Command／Execution／Mutation、冷全部POST0及RPC／credential／admit0。系统tmpdir／Windows junction和USERPROFILE适配三端；POSIX真实getpgid核原PGID=PID，Windows记录持有PTY的实际process-tree ownership，不能伪造PGID或以强杀当normal。原10／12／6＋3／故障5／180秒不改；macOS完整文件分别1pass／23expects／10.50秒、1pass／44expects／10.66秒，正常Ctrl+Q／EOF及所属PID退出保持。共享异步parser替代POSIX select／read-burst，不称运输资源实现逐字节等价；Win/Linux和fault cleanup仍需真实资格。

## TUI MCP 项目来源决定与原申请

[Source Host](host/tui-mcp-source-approval.ts)只用公开 Client 查询 `mcp.sources@1`、提交普通 `builtin.mcp.sources/mcp.source.approve@1` 和读取 `mcp.source.result@1`，通过可选 `TuiMcpPort.source` 接入共享 TUI。当前目录核真实 serverInfo Store/subject、Session 未删、完整 `listAllWorkspaces` 和 canonical root/dev/ino；来源每页25项、完整 envelope64KiB、累计8192项/16MiB。所有页的完整六字段 Source readSet、registryRevision、errors 必须相等，ID严格递增、cursor前进；失败不交付部分complete。正常errors为准确四文件键对象，unavailable为非空有限代码数组，不改变backend合同。Source ID沿原名称生成，不能从invalid安全显示名反推。

新申请重新完整读取并核对原observed及 `input.expectedReadSet`；项目transport/source binding有效且workspace read error为空才prepare，不要求admitted/enabled。Source readSet与管理readSet不互换：scopeDigest、user、workspace、approvalEtag、bindingEtag、variablesDigest及各文件的identity/etag/error完整保存，error沿string|null，无新增单字段长度合同；整体仍有预算。当前源码通过准确keycount与membership核闭合对象，拒绝带逗号的替代键。

[意图codec](host/mcp-source-approval-intents.ts)及[journal](host/mcp-source-approval-journal.ts)独立持有 `ui/mcp-source-approval-intents.json@1`。闭合intent保存原S/W/full workspaceIdentity和完整request；record另保subject、完整bodySHA、去expectedStoreId/commandId的Core requestSHA及phase。只在成功私有durable prepare后本次调用首次POST；重复或冷记录只原GET。同Store+Workspace+Server的submitting/pending/unknown跨Session和fingerprint阻止新申请；128条/16MiB不淘汰unknown，saved/failed/cancelled不降级。原Profile-use lease、短data lock、no-follow/private/owner/single-link、held stat、etag CAS、exclusive temp/fsync/rename/目录sync和重读保持。临时文件删除失败仍进入独立finally释放短写锁，该异常故障位置尚未注入资格。

历史list只恢复原意图为unknown、零HTTP；显式lookup或duplicate核原subject/Store/完整journal identity后才GET原Command和有限Query，不读取当前物理Workspace/source，不补POST。结果再次匹配原Command digest/status/receipt Execution、原Execution inputDigest/definition/Store/S、八字段proof、确定性mutation ID/subject及实际终态。Command.applied、journal终态或部分mutation均不能单独证明saved；跨读窗口不一致保unknown，下次准确原GET确认。

[真实Host](test/isolated/tui-mcp-source-approval-host.test.ts)当前7项817断言与[journal](test/mcp-source-approval-journal.test.ts)5项44断言通过，固定28个当前owner文件、原runner4/isolated max1/no-orphans与parent umask022；实际103来源/102 Workspace、原approved/rejected/cancel、scope/source漂移零POST、跨Session冲突、wrong subject零GET、同Store冷移走物理W、公开v10 A→B后list/lookup/duplicate所有HTTP0。真实发布完成后relay物理断POST回执，冷原GET再断socket仍unknown，随后duplicate只GET确认同原proof/mutation且总POST1；Model/vault/MCP RPC均0。有限页budget另用真实public scope/row模板的合成328页核8192正/8193负，不冒称8193真实producer及时资格；先前真实8193来源20s测试超时、原runner106.892s排空的红日志保留。字段别名、64KiB/16KiB envelope和坏原proof等反例分别核所述范围。 初次POST后的Command GET与有限Query可能跨状态变化，不能强求立即pending；fixture只提交一次，再在既有8s预算内明确GET同一原ID等待准确pending，不改生产unknown守卫。

[源码外当前80×24 PTY](test/isolated/tui-mcp-source-approval-pty.test.ts)实际1项280断言通过，原runner排空16.249s。公开terminal builder/verifier与真实Root Git生成独立candidate；父进程在首DB/Worker前通过Artifact SH、锁内重验与公开引擎选择装载同candidate实际SQLite3.51.3，Service依赖按实际owner解析核验。真实键盘分别完成approved/rejected/cancel的独立Review、普通审批和原Source Question，初始空Enter未增加Answer；暖窗准确3个Source Action POST、3个普通approval Answer及3个Source Question Answer。先移除source文件，再移动物理Workspace，两次冷窗各逐一选择三个原ID，选择零结果GET，明确Check后每项恰1个原Command GET及原Query；两窗UI POST均0，原proof/Execution/mutation保持。随后公开v10 create/inspect/restore生成B，真实B终端显示A的三个原Store/Command/Session，明确Check全部保持unknown且原Command/result lookup HTTP0、POST0；正常B目录启动GET允许，fixture确认original_store_mismatch，公开fact不伪造额外reason。四窗journal4977原字节及SHA保持，Model/凭据/MCP RPC/Run均0。

首个冷原决定本来已选中，只在核准原Command/Store/Session明细后沿用同步完整帧；后两项等待实际明细切换。明确Check已证明的同一unknown明细可沿用无变化帧，不当作新server receipt。观察器的wire记录POST attempt早于受理提交，准确404/command_not_found仅在原10s内继续GET同ID，其他错误立即失败，不重POST。原10/12/6+3/180s与全部业务断言保持。四个TUI正常Ctrl+Q，seed与四窗共五份所属Service退出收据匹配，ownedroot及parentHOME删除。之前的重选、父引擎未选择、原只读维护创建副文件和观察窗口红证据分别保留，不回推未观测的精确因果。本轮未测Store change cursor、异常清理fault、Screen emulator、中文或Linux/Windows；cursor合同由上面的真实Host另核。当前正常Root/八workspace构建与类型检查通过，观察器修正后的CLI类型检查再通过；第27轮534文件/432唯一主任务完整默认实际exit0、734.039s排空，准确冻结和其余未验证范围见[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。

2026-10-07的完整回归另保留一次Source Question Enter发生在Loading帧且没有答案POST的真实失败。当前fixture先核原Question ID/Session静态历史，再在空Enter、选择和一次正式Enter前核最新完整footer的当前Session、准确选择与非Loading；Ink静态历史不要求每次footer刷新重印。原期限、三个独立决定及零重发断言保持，生产输入不改。修正后原完整文件1pass/281assert、14.472s、五份所属Service正常退出；原红、初版错误观察及完整冷/foreign证据归[当前进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-07linux-native-安装生命周期)。

同一[Source批准完整文件](test/isolated/tui-mcp-source-approval-pty.test.ts)现用[共享Bun驱动](test/fixtures/tui-mcp-source-approval-driver.ts)，移除内嵌Python／POSIX PTY依赖。原approved／rejected／cancel、独立Review／Confirm／普通Ask／Source Question、空Enter零答案、cold removed／missing／foreign四窗完整行为保持；90个原Bun expect及55次原control顺序保全。空Enter沿已核原Question的Idle／none画面继续观察，原控制另核同ID仍pending且零答案，任何新画面覆盖；它不是新server receipt。首次移植的超时及异常Service收尾未确认保留，不由正常绿推定fault cleanup。实际macOS1pass／281expects／17.77秒，四次Ctrl+Q／EOF／exit0及五Service收尾确认，公开当前backup v16保5109原journal字节／SHA和原Store身份；上面的v10是较早资格范围。原10／12／6＋3／180秒不改，原build没有另设60秒窗口。系统tmpdir、Windows junction／USERPROFILE及失败私有IPC／真实树清理接线完成，nonMac按公共审查身份核准确builtin engine，全部原manifest绑定保持；Win/Linux、系统Vault和异常清理资格仍按实际门禁。

## TUI MCP 显式连接与原申请

[connection host](host/tui-mcp-connection.ts)只通过公共Client申请普通 `builtin.mcp/mcp.connect@1`、GET原Command与有限 `mcp.connection@1` Query，不建第二Runtime。新提交核真实serverInfo Store/subject、Session、`listAllWorkspaces`完整目录、物理canonical root/dev/ino、当前完整安全目录等于原observed，并要求准确Server admitted/selected/available。原read-set只核新申请来源观察，不伪装为connect input CAS；最终来源捕获和派发仍由Service核实。目录附加的名称、当前连接与能力数量仅用于展示，连接提交先剥离这些字段，再对完整来源快照、Store、Session、Workspace 和 read-set 核对；展示信息不阻断合法原申请，也不提供连接资格。历史读取不要求当前Source或物理Workspace仍存在。

[独立codec](host/mcp-connection-intents.ts)与[journal](host/mcp-connection-journal.ts)保存 `ui/mcp-connection-intents.json@1`，不扩大五类caller、答案、Files或旧MCP选择格式。每条闭合完整原request/subject/Store/Session/Workspace/identity、body/request SHA和有限phase；只有本进程成功durable prepare才有原首次POST权，重复/冷记录只查原GET。沿Profile-use lease、短data lock、private/no-follow/单链接/实体、16MiB/128、etag CAS、temp/fsync/rename/目录同步和重读。冲突域Store+Session+Server，unknown不淘汰；ready/failed journal终态不降级，cold list只恢复原意图为unknown，不当当前结果证明。

原Command须准确originStore/subject/Session/kind/requestDigest，applied receipt指向原Action；Query核Action inputDigest、definition/version、原operationRef六字段、实际connection Job/parent和created key关系。完整Display envelope≤16KiB，不传transport、credential或definitions正文。accepted只pending；ready、current live和新建/复用独立，带detached operation的失败不清unknown。stored intent与当前Store或subject不同在任何GET前拒绝，不替换ID/key；丢回应、404或坏结果只unknown。

[journal实际文件测试](test/mcp-connection-journal.test.ts)5项174断言通过。[真实DefaultService/SQLite/HTTP Host](test/isolated/tui-mcp-connection-host.test.ts)4项90断言通过：两个普通Ask前零RPC、真实新建及warm复用、同Store冷removed-source原GET不重POST、明确cold新申请、实际丢调用方回应与冷duplicate GET-only、source漂移/foreign主体Store/坏有限结果拒绝。第四例实际102个Workspace，旧首100页不含当前w，而完整目录核验仍新建连接；准确legacy方法调用计数为0。控制端仅批准实际原卡，Model、credential、Run均0；丢回应hook不是物理socket破坏。

[实际Host备份恢复](test/isolated/tui-mcp-connection-restore.test.ts)当前1项48断言、637ms：通过正式权限管理为准确Session/Workspace保存Full/trusted并核applied、原mutation ID和当前revision；注入policy仍是能力上限。真实连接ready后停Service/Runtime/Store、关journal并释放Profile lease，公开create/inspect/restore v16生成B。原771字节journal、A身份/Command/subject/SHA/ready保持；B以实际serverInfo重新准入，list/选原ID、lookup和duplicate submit均HTTP GET/POST/其他0、peer RPC保持2、Model/credential0、cursor和原bytes不变。原8秒等待与30秒整例、正常所属关闭及ownedroot清理保持，没有新B连接或重标。原失败发生在初始Auto审批待决、尚未进入备份，生产权限和恢复逻辑未改；此例独立于下面同Store冷TUI。

[此前源码外80×24 PTY](test/isolated/tui-mcp-connection-pty.test.ts)1项61断言、10.85s，在固定文案locale修复后的fresh构建上，通过真实键盘暖申请、warm复用、paired退出、removed-source冷空目录选第二原ID零GET、显式原查回零POST，再恢复owned source并独立确认新申请。warm UI HTTP GET126/POST2、cold GET197/POST1，最后cold POST来自明确新确认；原查回ready但live=false，新申请新Job/created=true。Model/credential/Run0。shared TUI exit0时held Service仍live，随后持有的subprocess handle SIGTERM关闭并exit0；两TUI exit0、paired ESRCH、cleanupConfirmed=true、ownedroot删除。candidate `e25977303279ce68fc182f4db8f11030b9cde2c183d4717aed7774920de76212`，helper `b84e4e2fc7d02b2e2c1d81a3c940781a70d10140d1d13eb300d93d881ed288d5`，packet SHA `cbb47d49834713512c77dc0a2d378cf3a83c6edbfe013722a370c2452eab082b`。实际原IDs与分段计数保存在owned packet；红日志和旧sourcewindow保留。本例为英文实际终端，中文固定文案与外部metadata保真由[UI实际Ink测试](../../packages/ui/src/tui/README.md#mcp-显式连接与原申请)单独证明；正常生命周期不推定timeout/SIGKILL/异常cleanup或其他平台。v9原字节维护由[maintenance owner](../../packages/agent/src/maintenance/README.md#mcp-连接申请的独立离线资产)负责；完整OAuth、强制warm重连、增删与三平台仍未闭合。

当前Source入口整合后的同一[connection PTY](test/isolated/tui-mcp-connection-pty.test.ts)明确选observed Server与原ID明细，适配新增Project sources/Review行。恢复原申请后按当前完整帧的选项标签进行有限导航，不再按固定两次Up推定Check位置；实际公开candidate 1项71断言、10.67s排空通过。保原普通申请、warm复用、原冷GET、独立新Confirm、shared detach与paired cleanup；准确原Store/Session核验、helper字节和原业务预算保持。旧菜单导航红与最新有限通过分别见[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)，当前完整默认资格独立核对。

同一完整文件现用[连接驱动](test/fixtures/tui-mcp-connection-pty.ts)及共享Bun PTY／ConPTY替代Python。菜单已经在目标位置时直接核当前选择，实际移动后仍要求新画面，不从被擦除的raw render证明状态。shared启动和显式连接使用同一endpoint selection，Windows为正式SID named pipe；macOS保短socket临时路径，Linux使用系统临时目录。Windows正常收尾绑定原bootstrap profile／instance调用公共Lifecycle `cancel`并等待原held daemon exit0；macOS/Linux仍发真实SIGTERM。原10秒步骤、12秒control、6＋3秒正常退出和180秒整例不变；warm新建／复用、cold两原ID选择和明确原GET、独立新申请、Model／credential0、shared detach与paired ESRCH断言保留。三端workflow接线不代原生运行资格。

## TUI MCP 强制重连与原申请

[Host](host/tui-mcp-reconnection.ts)在任何新HTTP前核own journal、原subject/Store/S、完整flat targetRequest与本次closed request。Review读取原Command/connection或RQuery的真实live/generation，再完整分页读取当前Workspace/Source并核physical identity与read-set。prepare前及首次POST前再次核同一完整观察；当前Host预算为8192项/16MiB、Source25项分页/64KiB envelope，不用管理目录32项预算截断来源。历史lookup只原Command与有限RQuery，不依赖source文件或physical Workspace仍存在。

[实际事件刷新](host/tui.tsx)明确标识同Session后台历史读取，[controller](../../packages/ui/src/tui/controller.ts)在健康原scope保留独立Review；显式选Session、Workspace变化、离线或失败快照仍失效。原Host完整fresh核验与普通Action/Job审批不变。PTY驱动读取当前完整帧的全部原ID，排除旧回执并核本次Command；控制HTTP等待期间持续排空PTY，且下一次 `/mcp` 等当前非Loading composer。新ID出现本身不证明durable prepare或POST，真正受理与原审批仍由公开Client读取核证；原10秒业务/帧及12秒控制期限保持。

独立[reconnection journal](host/mcp-reconnection-journal.ts)保存 `ui/mcp-reconnection-intents.json@1` 的intent/subjectId/bodySha256/requestSha256/phase。body与Core canonical请求摘要分别重算；targetRequest保准确前一普通C或R完整request，不递归嵌套。只有成功私有durable prepare的本次进程可首次POST；cold/duplicate仅原GET，foreign Store/subject在全部HTTP前拒绝。128条/16MiB不淘汰unknown。

[共用文件边界](host/mcp-transport-journal-files.ts)沿Profile-use lease与同一短 `tui-private.lock`核ordinary/reconnection未确认冲突，保no-follow、owner/mode、单硬链、held实体、fatal UTF8、etag CAS、exclusive temp、fsync/rename/目录sync。同Store+S+Server跨两个journal仍冲突，不能靠两个内存Map绕过。维护通过公共v11保存完整原bytes，新Store不retag、不授原HTTP或热权利。

[真实Host](test/isolated/tui-mcp-reconnection-host.test.ts)、[物理回执丢失](test/isolated/tui-mcp-reconnection-recovery.test.ts)、[公开A→B恢复](test/isolated/tui-mcp-reconnection-restore.test.ts)当前8项143断言与此前[journal](test/mcp-reconnection-journal.test.ts)6项181断言分别维护其范围。Source在新Job独立Ask后改变原字节，真实SQLite终态提交被屏障拦住时原R仍pending；释放后公开原查回failed，实际新Job revision=1且零新initialize，producer完整收尾归[MCP owner](../../packages/agent/src/mcp/README.md#强制重连持久发布与原事实)。原30秒用例/8秒等待预算、Host与Query协议保持。约700KiB完整Unicode/CRLF descriptor沿默认1MiB Source frame预算，不称大于1MiB wire。原POST受理后与冷首GET实际毁socket；unknown阻两类新申请，原Store恢复拒绝全部HTTP，原metadata/journal bytes/cursor和零Model/vault/Tool保持。

[源码外80×24测试](test/isolated/tui-mcp-reconnection-pty.test.ts)经公开Root builder与实际Git构建独立candidate，最新整例实际1项226断言、13.87s原runner正常排空。真实键盘完成ordinary A、warm B、R1独立Confirm/Action与Job批准、R2以原R1为target并独立拒绝新Job；准确旧terminal/transportStopped早于新open，暖窗4次UI POST、两组initialize/tools-list，原ready与旧停新失败分别保留。Source与physical Workspace移除后的冷窗选择原ID零GET，明确Check只原Command/Query两GET、UI POST0；公开v11 A→B后原申请7317bytes/SHA保持，B明确查回仍在全部原HTTP前拒绝。两冷窗Store cursor均保持，Model/凭据/Tool效果零；所属服务与TUI正常退出、candidate lease和ownedroot释放。早期导航/答案失败保在[总体进度](../../docs/plans/unified-agent-refactor-v1-progress.md)，异常清理、持续Soak、OSvault和Linux/Windows仍按各实际窗口验收。

同一[强制重连完整文件](test/isolated/tui-mcp-reconnection-pty.test.ts)现用[共享Bun驱动](test/fixtures/tui-mcp-reconnection-driver.ts)替代内嵌Python。ordinary A／warm B、R1批准与R2独立拒绝replacement Job、冷removed／foreign的原ID选择零查询和明确原查回、公开v11换Store原HTTP前拒绝、原bytes／SHA／cursor保持；110个原Bun expect和15次control顺序不变。保原目标carrier与实际新Command相等核验、子面板返回真实MCP父帧后再关主面板，以及仅已核同一unknown detail的无变化观察。Mac固定3.51.3断言仍执行，nonMac新增公共准确identity／builtin核验；候选version／sourceId／selection绑定仍无条件。macOS原完整文件1pass／226expects／17.82秒，三次正常Ctrl+Q／EOF与四份Service收尾、candidate lease释放和root删除；原10／12／6＋3／60秒build／180秒整例保持。Windows失败通过私有IPC进入finally，实际树终止只记normal=false，不能称正常退出或OS信号资格；原生平台和fault cleanup保持未验。

## TUI MCP 来源条目增删与原申请

共享 controller 的来源目录与原申请读取各有独立 lifetime；原 ID 的选择和明确查回不取消当前目录查询。同 Session 历史刷新保留实际 Reading，关闭或切 Session/Workspace 取消所属 Reader，已经提交的原 Action/Job 与审批继续。原源码外窗口 Add→查回→Remove、cold removed和foreign恢复验证这一交接，实际资格见[共享 TUI](../../packages/ui/src/tui/README.md#mcp-来源条目增删与原申请)和[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。

[独立 Host](host/tui-mcp-source-mutation.ts)接普通 `builtin.mcp.sources/mcp.source.add@1`、`mcp.source.remove@1`，当前 `mcp.source.entry.preview` 与历史 `mcp.source.mutation.result` Query。提交核真实 Store/subject/Session、完整 Workspace 目录、canonical root/dev/ino、同版本完整 Source 分页及六字段 read-set；当前读取预算为 8192 项/16MiB。Add 只接受闭合 basic 名称、HTTP URL 或绝对 STDIO command，不收 args/env/headers/auth/Tool policy；Remove 核准确 source/raw digest 和安全 fallback，不让当前目录替代原删除身份。

[原 intent codec](host/mcp-source-mutation-intents.ts)与[journal](host/mcp-source-mutation-journal.ts)保存独立 `ui/mcp-source-mutation-intents.json@1`，闭合每条完整 intent/subjectId/bodySha256/requestSha256/phase。完整 body 与公开 canonical request 分别重算摘要；128 条/16MiB 不淘汰 unknown。只有本次完整 durable prepare 有一次原 POST 权，cold、已有或 duplicate 仅查原 ID。选择原记录零 GET，明确 Check 只原 Command 与有限历史 Query；foreign Store/subject 在原 HTTP 前拒绝，关闭及切 Session 不取消 Action、Run 或审批。

[共享 Source 文件边界](host/mcp-source-journal-files.ts)在同一 `tui_private` 短锁内核变更与批准的原 closed 文件。原 Store 中同一来源文件的未确认修改跨 Session 阻挡，user 来源跨 Workspace，project 来源按准确原 source identity；批准的两层 read-set 与变更目标 identity 相交时也拒绝。坏 sibling、跨 journal 重复 Command、容量和 private/no-follow/held identity 失败均零新 POST。selection 的配置介质、ordinary/forced transport 的既有 unknown guard 继续独立；raw 修改不修复、重绑或重放其效果。

saved 必须同时核准确原 Command/subject/requestDigest、原 E 的 definition/version/inputDigest/root-work、完整结果 finalization、HostMutation applied 与 leaf 的 old/new ETag 和 marker/raw digest。failed/cancelled 仅在匹配原终态及完整零 publication 证明时解除未知，阶段字符串不作成功证明；不完整 receipt、404、丢回复或准备下一 attempt 保 unknown。Query 内部读取私有 Mutation 证明，公共配置管理 API 的同名方法不用于伪造此审计。

[codec/journal 测试](test/mcp-source-mutation.test.ts)、[有限 Host 反例](test/tui-mcp-source-mutation.test.ts)、[真实默认 Service 恢复测试](test/isolated/tui-mcp-source-mutation-recovery.test.ts)分别覆盖本地冲突/容量、closed 原事实和物理 socket 丢 POST/首 GET 回复。恢复测试实际 Add/Remove 各只有一个 POST，冷 caller 明确 lookup 得到原 saved 后 duplicate 仍仅 GET，游标、来源字节与唯一 Mutation 保持；Remove 读取 52 个来源的三页及 101 个 Workspace，目标不在首页。它证明同进程 caller/journal/Profile lease 冷重开，不声明 SIGKILL。

[源码外 80×24 PTY](test/isolated/tui-mcp-source-mutation-pty.test.ts)沿真实 public terminal builder、Git、完整 candidate 和首 DB 前 selected SQLite 3.51.3，逐键 Add、Remove、Review/Confirm 与独立普通审批。移除 project 前明确显示 user fallback；新 project 保存仍 pending 独立来源批准。Source 与 physical Workspace 移除后的原选择零 GET、明确 Check 两原 GET、POST 0；公开 v12 create/inspect/restore 至新 Store 后保原 journal bytes/IDs，明确查回零原 HTTP。准确冻结、原失败、最新复验、正常退出和当前完整默认由[总体进度](../../docs/plans/unified-agent-refactor-v1-progress.md)记录。source-entry saved只证明声明发布，当前可选credentialCleanup单独表示owned本地清理；真实OS浏览器、OAuth PTY、持续Soak与三平台仍按各实际证据核验。

## TUI MCP HTTP 认证与原申请

[Auth host](host/tui-mcp-auth.ts)以当前完整Source snapshot/read-set核四个固定普通Action，prepare/submit复用同一[caller port](host/caller-port.ts)和ui/caller-intents.json，没有新Auth journal。首次POST仍需当前durable prepare；cold/duplicate只原GET，Store/subject在HTTP前实核。canonical Caller只闭合这四种Auth，不成为任意invoke转发；原五类请求类型继续供旧Desktop语法。

status只当前safe policy/backend/presence。lookup核原Caller C/subject/request digest/receipt Execution，再核mcp.auth.result的完整binding/input digest/phase/authStatus/effectAttempted；Command applied单独不显示认证成功。history无当前Source/W/Vault读取，新Clear/Revoke仍需fresh Source/read-set，不能借历史越域。pending/unknown阻同scope冲突，cancel用同一execution.cancel普通申请。

TUI先Review再独立Enter确认，成功提示凭据保存和另行连接；冷选择零GET，明确Check才查原Caller/Query，关闭/切S只停Reader。现有asset实际含Auth才选v13，旧manifest/请求语法不扩大，A→B保原bytes/身份且不授新HTTP许可。[Host](test/isolated/tui-mcp-auth.test.ts)、[Caller契约](test/isolated/caller-auth-contract.test.ts)和[Ink](../../packages/ui/test/tui/mcp-auth.test.tsx)各保实际范围；当前默认图与历史红见[进度](../../docs/plans/unified-agent-refactor-v1-progress.md)。

同一[来源修改完整文件](test/isolated/tui-mcp-source-mutation-pty.test.ts)现用[共享Bun驱动](test/fixtures/tui-mcp-source-mutation-driver.ts)替代独立Python驱动；原Service／CLI helper字节不改。Add／Remove、Review／Confirm与独立Ask、移除Source及Workspace后的冷原ID只查、公开v12换Store拒绝原读取、3532原journal字节与SHA、三次Ctrl+Q／EOF及四份Service正常收尾保持。16次原控制调用与93个原Bun expect表达式保持；原10／12／6＋3／60秒build／120秒整例不改。Mac固定3.51.3断言仍执行；nonMac按正式审查表校验真实builtin engine的准确version／sourceId，全部平台继续核原候选manifest绑定，不以自报版本或availability skip放行。原evidence排他新建、POSIX no-follow与fd fsync／close保持，Windows强制失败清理记录normal=false。实际macOS1pass／274expects／15.68秒；原生平台、系统Vault／浏览器和持续Soak仍按原门禁。

Tools、Source修改／批准、强制重连、Auth、配置与冷配置七个完整MCP消费者，以及paired／shared Skills目录、正式Terminal导出／正文、默认问答、普通申请冷恢复、正式paired／shared CLI argv、三类普通CLI／TUI原请求恢复、完整Session／Context管理、模型／effort设置、主机状态、完整原生滚动、权限、独立Job停止恢复、完整CLI library和文件候选在[transport workflow](../../.github/workflows/runtime-transport-qualification.yml)各用独立Bun进程运行。先准备Windows MSVC和当前八workspace构建；不依赖Shell的导出／问答／普通Work、原caller恢复、管理／模型／状态、完整滚动和只读文件候选先于权限，Job／library消费正式Shell，随后保原transport与shared14。Source、重连和导出的首Database前候选engine选择不能与已开库测试合并。CI guard拒逐一漏命令／过滤／平台条件、合并进程及把旧transport前置，原所有测试保留。Windows Shell 缺项仍真实失败；文件候选只读后端已接源码，原生结果仍待后续实际验证，不从接线取得资格；准确输入、复用及门禁归[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-12普通申请和独立-job-停止恢复的完整三端测试)。

[源码外80×24 Auth PTY](test/isolated/tui-mcp-auth-pty.test.ts)经公开 terminal builder、实际 paired Service/Runtime/SQLite 与 Client，真实键盘依次完成 Login、Refresh、Revoke、Login、Clear 的 Review 与独立 Enter Confirm。五个原 Command/Execution 唯一，UI仅五次 Auth POST；每次普通 Ask 核准确原 Execution/definition/revision，由 observer SDK 回答 approve_once，不能称为键盘审批。受控 AS 实际经过 discovery、两次 DCR/PKCE/callback、token、refresh 和 revoke，MCP RPC/Model均零，没有自动连接。

同Profile/Store/subject/Session冷重开前实际移除Source与physical Workspace；选择准确第二原ID零原结果GET，明确Check后该次实际仅原Command与mcp.auth.result两GET、POST零，AS与Vault操作数保持。最新完整Ink帧的可见目标用于导航，保原10s步骤、12s control及180s测试预算。暖/冷TUI和seed/warm/cold Service均有正常退出与所属清理确认。该本机资格使用临时Vault和fetch callback opener，系统浏览器、原生OAuth Vault组合、异常cleanup、cursor不变、A→B及Linux/Windows仍须各自实际证据。

此[Auth完整文件](test/isolated/tui-mcp-auth-pty.test.ts)现沿[共享Bun驱动](test/fixtures/tui-mcp-auth-driver.ts)运行，唯一Python driver已退役，实际Service helper字节未改。60个原Bun expect、五个Auth Action的Review／Confirm与独立SDK Ask、两次DCR／PKCE／callback、token／refresh／revoke、零MCP RPC／Model及暖冷原查回保持；macOS最终1pass／101expects／18.25秒。最终源码复核补齐原retain语义：只有已核当前完整同Command／Store／Session明细才可用于无变化Enter的同ID等待，fresh画面立即覆盖；此次六次选择都等真实新画面，不称retained no-op分支资格。两次Ctrl+Q／EOF／exit0、三个Service正常收尾与ownedroot删除已确认；原10／12／6＋3／9秒driver清理／180秒整例保持。Windows用junction／USERPROFILE和私有IPC，异常真实树清理记normal=false；系统Vault／浏览器及Win/Linux原生资格不由本窗口推导。三个本轮移植的Python select／read-burst／1MiB raw窗改为共享异步PTY parser，trace512条、frame32768个UTF-16单元与终端screen仍有界，但运输资源实现不是逐字节等价，不据此放宽原RSS／完整观测门禁。

[普通 Ink 真实入口](test/isolated/tui-ink-host.test.ts)使用正式 `runTUIProcess`、默认 Service／Client、临时 Profile 和本机 compatible SSE，保持普通界面。macOS arm64／Bun 1.4.4 的 80×24 PTY 分别暂停首个 POST、模型思考、正文和迟到的实时读取，逐帧核对用户回显、思考与完整回复接管、新草稿保留，以及整个过程的状态、警告和原生历史。冷重开核对原用户消息、回复和草稿；`/new` 在创建回执未到时保留新输入并禁止旧会话提交。[宿主](host/tui.tsx)先选定新会话，再异步刷新目录。真实 Service 保留唯一业务模型请求、SQLite 完整原文、独立名称发布和两次正常退出。该窗口的逐帧证据覆盖本机普通 TUI。

MCP 目录自动认证观察使用独立 `readDirectory`，只在真实 target.loginAllowed 资格成立时读取安全状态。不具资格的未 challenge auto HTTP 返回有限 unavailable 分支，不探 Vault、不推断凭据存在性；显式 Auth／Remove 和冷原 ID 查回仍走原端口。协议装配及来源校验归 [Service](../service/README.md)；目录与原 credential 零读取门禁由真实终端用例保留。

TUI display 分别保留原请求输入、动态 `nextContext` 与累计实际 `usage`。Host 优先读取完整会话累计与基于已保存上下文的下一请求预测，核原请求／模型／Run／Store／Session；查询失败时只保留标为 observed 的有限实际用量，动态预测不可用。不可变原输入缓存不会遮住后来收到的 usage 或新增工具结果。已选模型变化时用同一读回的本地分项合计生成下一请求估算，并采用新模型的可用输入预算。新的 `/compact` 申请携带当前观察到的模型 ID。具体口径见 [Core](../../packages/agent/src/context-estimate.README.md)，展示见[上下文指南](../../docs/handbook/clients/tui/guides/context-and-compaction.md)。

普通输入生命周期使用 Client 的 `readOrdinaryCommandApplication`：原公开 ID 保持取消／查询身份，真实业务 Run 可有不同 origin；活动同工作补充仍沿准确业务回执绑定原 Run。进度输入 `human_input_observed` 在顶层 runId=null 时从真实 succeeded ordinary Model 的 observation 收束，答案读取保留原 public ID 与实际 execution／message，不能构造假 Run。纯控制 observed 无正文时不补造答案；技术收束 `human_work_deferred` 不打印业务成功。Host caller 原 requestDigest／subject／Store／Session 核验保留，HTTP 请求形状不变。[真实 HTTP／SQLite 测试](test/ordinary-command-http.test.ts)核首次工作、第二项公开／业务 ID 分离和进度 Model 的三个真实调用；[有限 CLI 回归](test/ordinary-command.test.ts)核业务等待与活动 Run 的观察收束。

Windows [CLI](host/main.ts) 支持 `kite sandbox status`，仅交互终端可主动 `kite sandbox enable` 或 `kite sandbox remove`。发送任务不请求安装。共享宿主核实实际可用性，见[使用说明](../../docs/handbook/features/tools-and-approvals.md#windows-沙箱服务)。
