# 会话文件交付

## 生成的图片

[生图工具](../tools/images/generation.ts)接收宿主绑定的生成函数，在普通工具授权后先等候[图片处理器](../tools/images/processor.ts)准入、核对本地资源，远端等待期间释放处理槽。提供商目录发现后、发送生图请求前复核旧进程的退出状态。已知不能校验时零生成请求。远端已返回图片时，校验失败与附件发布未确认分别保留阶段、提供商响应事实和可核对的错误码。未知结果不重发。[故障回归](../../../../apps/service/test/isolated/image-generation.test.ts)核对请求次数和原附件。沿用受监督的图片子进程验证单帧 PNG，限16 MiB、3200万像素和单边16384。交付保留原始字节。返回的 `artifactRefs` 归原 Execution，不设 `modelImages`，后续模型只接收附件名、格式、尺寸和字节数。

[终态登记](../storage/sqlite/output-collection.ts)在同一事务核成功 Tool、原决策的模型与工具绑定、版本和精确 Artifact，再建立 `builtin.files.delivery`。名称由执行身份派生，模型和提供商不能选择本地路径。每次生成独立保留，不按同名替换，不创建 Shell 暂存目录。登记时将交付标为 `generatedImage`。文件库、原图读取、Fork 证明和 GC 继续使用同一份原图。[持久索引](../storage/sqlite/output-file-index.ts)和[无索引查询](../storage/sqlite/output-file-projection.ts)在截取页之前按这一来源分开取数。会话首屏、轮次和会话输出列表默认只读普通交付，`generatedImagesOnly` 专供原图导出，不返回普通文件或 Shell 收集状态。普通 PNG 即使同名或内容相同也保留在原列表。[混合交付回归](../../../../apps/service/test/isolated/output-files.test.ts) · [联验](../../../../apps/service/test/isolated/image-generation.test.ts)

## Shell 文件交付

默认 Service 由[最终回复解析器](../runtime/final-files.ts)选择本地 Markdown 文件链接和图片。`fileLinks` 忽略引用块、删除线、代码及片段。引用式链接和图片取首个有效定义。所有链接按首次出现的顺序去重，标题不影响收集条件和次序。先按[可自动交付的类型](../../../../docs/handbook/features/sessions.md#回复中的文件交付)筛选。解析器对目标解码一次并检查最后一个扩展名，忽略大小写，不用正文标签或父目录推断类型。源码、配置和未识别类型不占候选配额，保留原链接供用户打开。

通过类型筛选的链接统一由[宿主](../../../../apps/service/src/file-checkpoint-configuration.ts)检查受控文件句柄的创建时间和最后写入时间。内置工具、隔离脚本和其他程序写入的文件使用相同规则。窗口自所属用户轮次激活至本次收尾开始，包含首尾毫秒，对整批固定。未命中窗口的引用只核对元数据，不读取内容。读取快照前在实际句柄复核时间，拒绝窗口之后的新版本。创建时间不可用时只认最后写入时间，访问时间与元数据变更时间不参与判定。

每条回复最多检查 1,000 个候选链接，按规范路径和文件身份去重后最多交付 100 个文件，单文件最多 256 MiB，累计最多 1 GiB。每次读取前按单文件上限和批次剩余字节数取较小值，读取后再核对实际长度。超额文件不扣减额度，后续候选继续参与筛选。字节额度用尽后仍可收集空文件。已核验的同对象链接保留每个目标与原消息绑定的摘要，达到文件数量上限后只核验别名。缺失或无法解析的单项直接跳过。外部路径使用独立摘要，避免与工作区同名文件混淆。消息 ID、模型执行 ID、路径摘要与内容摘要区分版本。不可变字节先暂存，在完成事务内共同登记会话引用与交付记录。失败、取消或有待处理的新输入时，本次尝试不登记。同一批文件必须沿用同一授权上下文。提交时再核对执行根、工作区信任和权限模式版本。当前轮隔离写入失败时，排除仍匹配原文件身份与基线摘要的旧版本。后续原地修复内容或替换文件后重新核验。

最终附件暂存发生普通写入异常或回执丢失时，[收尾逻辑](../runtime/final-files.ts)只补试该文件一次。宿主沿同一链接、同一时间窗和原字节上限重新读取，逐项核对工作区、执行根、当前授权修订、文件对象、路径与内容摘要。全部匹配才使用同一引用 ID 再次暂存。取消、不可重试的身份或完整性错误不触发补试。无法核实原版本或补试失败时，保留已完成的工具结果，整批不登记。原轮次以 `final_file_delivery_failed` 标明交付失败，能安全展示时附带文件名。不会重做文件编辑、Shell 命令或模型请求。执行快照发布失败仍由原工具回执单独记录。[同文件编辑和批次回归](../../../../apps/service/test/isolated/final-file-links.test.ts) · [身份、授权与取消边界](../../../../apps/service/test/isolated/final-file-boundaries.test.ts)

以下是显式启用旧收集器时的流程，保留历史交付读取和恢复语义。

`output-collection.ts` 装饰已有 `builtin.files` namespace，增加宿主短 Action 与 detached collector Job，不增加模型工具或更改现有工具版本。Runtime 只转发宿主准备 port、执行 owner 和 Artifact stream；文件 I/O 不进入 Runtime 依赖闭包。

宿主收集、模型轮次与不可变快照分离的取舍见[宿主交付决定](../../../../.agents/notes/implemented/architecture/2026-11-11-host-output-snapshots.md)与[未知结果下的归档决定](../../../../.agents/notes/implemented/bug-fix/2026-11-30-output-collection-with-unknown-effects.md)。

### 通用程序交付

任意获准的 Shell 进程或子进程均可在当前 Job 的 `KITE_OUTPUT_DIR` 生成一个或多个文件。普通目录写入与专用助手沿用相同的收集、拒绝和重试规则。macOS 生产者仅有输出目录来源时，宿主在启动引用中记录 `outputDirectoryOnly`。核实生产者和父调用后，默认取回使用归档，不把同名工作区文件当成原件。既有来源证明和旧交付的来源回溯保留。新任务明确选中归档作为附件时，按原有输入准备建立独立工作副本。[通用 Shell 交付测试](../../../../apps/service/test/isolated/shell-resources.test.ts)

## 同任务同路径的当前产物

独立 `stage` 会把工作区子目录中的文件放到各自交付目录的顶层。两次交付都有已确认的工作区路径时，[可见集合](../storage/sqlite/output-file-projection.ts)还要核对原相对路径摘要。不同目录下的同名文件即使字节相同也分别保留。同一路径仍按下述串行关系处理。来源摘要只随成功生产者的准确结果版本和预期单文件登记。列表中的显示键与正文顺序都不能改变快照的读取身份。[同名交付与恢复回归](../../../../apps/service/test/isolated/shell-document-delivery.test.ts)

仅原轮次 Run 已 completed／failed／cancelled 且不再 active 时，列表在分页前按原 Store／Session／Run 与完整相对路径投影当前产物，不按 basename、发布时间或 UUID 推断版本。只有两份产物均来自成功 producer、collection 完整 ready、producer result revision 匹配，且后续根 Tool 的 `execution.planned` cursor 晚于旧 producer 的 `completed_cursor`，才用后续产物替代旧卡。同一 Tool 内并发子任务、重叠执行、缺少原始顺序证明、不同 Run／目录以及 legacy／Fork 不据名称猜测替代。轮次运行中、等待、取消中或 interrupted 尚可恢复时保留全部产物；单次模型调用结束不等于轮次结束。失败、unknown 和未完整收集不能替代既有成功交付；旧 collector 迟到或重试不改变 producer 因果顺序。三产物偏序中只隐藏有明确成功后继的记录，仍保留互相并发的后继。

最终回复链接、模型生成图像和 Shell 交付使用 `delivery/` 记录。普通工作区写入不自动登记为交付。

列表可见集合现由 Store 在原 delivery／collection 变化及 Run 终态的同一写事务内持久维护，使用原 extension_record 的私有 output-index 逐项记录；不在每次打开会话时重新计算串行替代关系，不删除 delivery 或 Artifact。已有精确 `OutputFileTarget` 继续解析原字节，不暗中重定向到另一个版本；重新读取历史列表取得当前投影。客户端须按同一 revision 原子刷新已加载分页，不能把新的去重结果追加到旧列表而复活旧卡。

## 生命周期

宿主在平台准备开始前以 `prepareOutputStaging` 创建 Profile coordination 下私有持久 base。每个真实 `shell.command` Job 在 spawn 前创建 `out`，登记原 producer、准确父 Tool/Run 和目录身份，再注入 `KITE_OUTPUT_DIR`。平台仅移交已登记暂存目录的递归删除责任，进程、supervisor、IPC 和真实停止证明不变。

Shell 向模型说明 `KITE_OUTPUT_DIR` 归本次 Job。跨调用复用的中间文件放在[受管临时目录](../jobs/README.md#跨调用临时目录)。验证后将成品保存到工作区或指定位置，再复制到交付 Job 的目录。收集器不接管任务临时目录。`publish` 生成的新文件与 `stage` 提交的已有文件均沿相同的归档和失败恢复路径。版本取回使用原交付记录定位工作区原件或归档，不自行生成新的交付记录。失败的生产 Job 中即使已有文件，也没有成功归档所需的终态证明。

目录身份区分两个 owner：producer 的 `allocation.identity` 保持原 LaunchIdentity，供平台启动与清理；`allocation.outputIdentity` 的 device/inode 在准备时从正式 Files native 持有的 root 采集，后续收集使用同一 native 身份域完整比较。Windows 保留全部64位 volume 与128位 FileID，不把 Bun lstat 的较窄设备号当成相同格式，不截断或仅比较低位。原 path/canonical、目录类型、无链接检查和 native root/逐组件句柄验证仍分别执行；身份不依赖内存缓存，句柄不进入持久记录。

主、子 Agent 共用 Profile coordination 的 staging 基目录，但每条真实 Shell Job 各自持有私有目录与 `out`，物理路径不嵌套于父会话缓存。归属由原 Store／Session／Run／producer 和目录身份登记；不能据同一父目录合并产物或扫描普通 Workspace 文件。

内部 Job 结束后沿原 owner 根会话唤醒。仅已持真实根 owner 的 pump 通过原 Store 私有 accepted-command 查询分页补取同根下、完整来源证明成立的 child 收集短 Action；每条命令仍在自己的 Session 做 dispatch 检查与执行，不派发任意 child 业务命令。显式 child 收集重试也唤醒同一根 pump，避免两个 pump 并发接纳同一命令。已成功 producer 的准确宿主收集命令及其 detached collector 以持久 allocation、原主体、确定性 command、当前 attempt 和原成功 result revision 为来源证明，不再借业务 child carrier 的存活或期限；短 Action 不自动挂业务 carrier。普通同名 Action／Job、任意 runless 命令和其他 child 操作均无此例外。原物理 owner／Store 身份、取消／删除／execution fence 和 collector 当前权限（含 workspace trust、注入拒绝）继续核验；不扩大子 Agent 工具能力或绕过 Full 的独立审批约束。

取消采用准确 collection 当前 attempt 的私有 `dispatchRootWorkSeq`，初次来自原 producer 的根 work；不能拿 child 局部 command seq 与根 Stop 水位比较。`includeBackground` 按完整来源证明补收高局部序号的维护命令／Job，最终派发也核同一根水位。只有明确的 `retryOutputCollection` 在原 revision CAS 事务内为实际根 Session 分配新序号并提升该水位；自动 cold 恢复不提升，旧记录缺字段时回退原 producer。这样 Stop 阻断旧归档，而 Stop 后明确重试可只整理原 staging、不恢复业务 child、不重跑 Shell。短 Action 已知权限拒绝与 collector 拒绝均保原 Execution／result revision，补收口无普通重试；冷恢复不能把既有拒绝改写为 owner_lost 或重新开放重试。

成功 producer 的 `finishExecution` 事务原子登记 pending 与确定性 `extension.invoke` command。同一执行组里其他已持久的未知结果可以与归档并存。实际 root owner 的读取、取得与释放都核对原命令、当前 attempt、成功 producer 和暂存登记。Desktop 冷开按原主体分页发现待归档命令，宿主只运行已核实的归档工作，后续用户输入沿原派发入口。物理锁、仍活跃的执行、待恢复的原历史、停止和权限边界继续核验。失败或未知 producer 不交付残留文件。短 Action 只 ensure detached `builtin.files/collect`，collector 使用 runtime serial key，不声明 model/process slot、不设置 after-turn。准确来源的收集 Job 不投递业务邮箱，也不进入后台业务目录；名称相同不能取得例外。

默认 Service 只把宿主实际创建的 collector Job 注册到 runless 全局能力，不把它加入模型 Run 能力。每次授权通过同一只读 Store 事务核原短 Action、operation request/receipt、主体、Store/Session/rootWork、成功 producer 与 allocation，再核当前 attempt/startCommand 与请求和持久 intent 完全一致；描述 revision 绑定该证明。准确来源成立后才给 `effects: ['read','record_write']`、`safeRead: false`、`internalRecordOnly: true`：读取已绑定的自有 staging、将 payload 存为原 Store 私有 Artifact/业务记录，以及清理原自有暂存都属于内部归档。它不授权用户任意目标、普通 Files 编辑、另存或继续修改，不授予网络、进程或新的模型能力。`auto`、`accept_edits` 和 `full` 均沿既有 policy 完成归档，仍受当前 Workspace trust 和注入权限 ceiling 约束；不按名称通用豁免。

首次完整扫描冻结最多100文件、1000个总目录项、8层、单文件256MiB、单批1GiB。扫描和读取复用 Files native 持有目录句柄及逐组件 `openAt`，拒绝链接、外部硬链接和特殊文件。collector 向每次 `listAt` 传入剩余总目录项预算；native 在 Unix 迭代器／Windows 固定64KiB批缓冲中逐项扣减，含保护过滤前的条目，遇到首个超额项即拒绝，不先构造完整目录数组。错误映射为 `output_entry_limit`，未完整扫描不冻结部分集合。每次 native 枚举前后及字节流均让出事件循环并检查取消；仍不能为同步 OS／文件系统调用承诺硬时延上限。64KiB读取块通过原 `publishStream` 发布；读前后核设备、inode、大小、mtime/ctime。重试不扩大冻结集合，不重跑 producer，已交付文件按原记录复用。

每次交付固定 fileId 由 Store/Session/collection/相对路径计算；ref固定为 `output-file-<fileId>`，session作用域继承原主体。每文件提交验证原ref与活跃 collector，并单独幂等增加计数。部分成功保留可读文件，未完成项仍为失败；成功空目录不显示整理提示。

## 存储与读取

交付列表在原分页和来源校验后直接返回已登记元数据，不解析每一项的 locator 或打开归档正文。单文件解析和下载继续使用原准确 Artifact 引用。Desktop 实际打开预览时重新准入并校验完整字节，再由已核验快照识别类型。 [HTTP 回归](../../../../apps/service/test/isolated/output-files.test.ts)

[SQLite owner](../storage/sqlite/output-collection.ts)只使用原 extension_record，按 `collection/<seq20>/<producer>` 与 `delivery/<seq20>/<producer>/<fileId>` 键范围查询。`OutputFileTarget` 持久保留 locator；resolve 为准确点查，不靠文件名、后缀扫描或内存映射授权。公开 summary 不含原始路径或 ArtifactReference。路径分组和内容摘要按请求提供，指定 Run 或首窗还可按[客户端请求](../../../client/README.md#精确办公文件交付)附带正文链接的匹配键。指定 Run 的点击查询还可用 `includeStagingKey` 从原收集记录的 `allocation.outputIdentity.path` 与交付的 `relativePath` 派生完整路径摘要。只核对同一主体、Store、Session、Run 和生产 Job 的非继承记录，不读临时文件或将路径写入新记录。读取事务 revision 为原 lastChangeCursor。

可见集合的 output-index 只保存原 delivery locator，不复制文件正文、不改变 OutputFileTarget、公开分页／revision 或工具版本。delivery、collection 和 Run 状态事实的事务提交前按受影响原 Run 更新索引；collection 晚于 Run 结束、部分交付及明确重试仍更新原轮，不把“轮次结束”当成永久冻结。原文件名、媒体类型、大小及 scope 继续从准确 delivery 读取，权限门禁在索引读取之前执行。派生索引不产生新的业务事件，原事件与索引同时可见。读取原交付和收集变更时，Store 核对原 Session、触发产物的 Execution 和 Run 的本地起始命令序号。三者相符时，公开通知可带原 Run ID 供列表定向校准，文件读取资格仍以原范围核验为准。

读写 Store 启动时，从当前交付记录补建缺失或过期的派生索引。每个 Session 的索引与水位在同一事务提交。只有源事件水位与事务前的索引水位一致时才增量更新，否则重建该 Session 的完整索引。只读查询在索引缺失或过期时按当前交付记录投影。索引记录类型或版本未知时，Store 打开返回 `store_incompatible`。已打开的 Store 在读到或刷新此类记录时返回 `output_index_unsupported`，保留原记录。Fork 和恢复从目标交付记录建立索引，删除和 GC 沿原 Session 记录生命周期。

最近交付按来源轮次倒序，单轮按原命令序号限定范围。分页和解析只接受当前 delivery 键及定位符，旧游标和定位符明确拒绝。

Fork只 rebuild已交付记录，保原 readonlySources，省略allocation/collection。Shell的session ref仅在可验证原delivery、producer、allocation一致时准入既有只读Fork证明；不是任意session ref读取豁免。继承文件返回原ref，调用方在验证target后按原reference.sessionId读取。

## 恢复与清理

只在取得物理Session owner后，完整核原短Action、operation receipt、执行rootWork、subject、producer成功及allocation，再恢复失主collector/短Action。不会把未知Shell按名称放行；用户明确取消不自动重启。owner门禁按50项分批检查，不再依赖LIMIT3的单标题假设。只读列表不取得恢复权限。

已知 collector 在 adapter 前失败或取消时，原终态事务以相同来源证明把当前 collection 收口为可见 failed，保留已经交付的文件和数量。权限拒绝固定公开 code 为 `output_collection_permission_denied`，不暴露私有 details、不提供普通重试；其私有 `cleanupAfter` 独立保留7天，到期清理不依赖重试资格。冷 owner 对旧 pending/未绑定的准确拒绝只补收口，不改原 Execution result/revision、不增加 attempt 或 command；旧 attempt 迟到拒绝不能覆盖新 attempt，unknown 不进入这个已知失败分支。

ready后立即清理原身份目录；可重试 I/O 失败保留7天并显示retryUntil。Profile GC持有原维护锁，按准确allocation及producer/collector终态清理ready/过期staging；未知执行保留，过期查询显示output_staging_expired。原件Artifact保持既有引用GC。native句柄close未知保留I/O对象并交付unknown监督结果，不伪装为已关闭。

旧 allocation 不自动迁移或从当前路径补造缺失身份：只有原持久 device/inode 与完整 native 身份相同才可收集；Windows 旧窄身份不匹配时继续 `output_root_changed`，保留原失败事实与暂存保留规则。POSIX 旧身份若与 native 相同则仍可读取。此修复复用现有字段，不改变公共 LaunchIdentity、记录格式或协议版本；GC与成功清理仍只使用 producer 的原身份。

## 验证

2026-11-30，macOS arm64／Bun 1.4.4，以真实 SQLite、受控浏览器结果与实际 Shell 验证。主会话和子会话在同组已有未知结果时仍交付准确快照。桌面冷开接续原已接受的归档，原未知 Execution 保持相同，Shell 与模型调用未重放，相似命令 ID 和未派发的普通 Action 均未执行。原实现的主会话与冷开用例均停在空文件列表。[归档回归](../../test/isolated/execution/output-collection.test.ts)与[默认 Service 权限用例](../../../../apps/service/test/isolated/output-collection.test.ts)共 41 项通过。同机使用 [Desktop 文件卡浏览器夹具](../../../../apps/desktop/test/native-history-presentation-browser-runner.fixture.ts) 的 `--turn-outputs` 核对亮暗主题、已完成正文先到、文件卡补到原轮、原历史文件卡和阅读位置保持。浏览器夹具使用受控读取回执。

2026-11-16，macOS arm64／Bun 1.4.4，`test/isolated/execution/output-collection.test.ts` 整文件30项／328断言通过。新增持久读模型回归核首次列表读取前已存可见集合、环境 recent／turn 两种查询冷读零因果重投影、真实 same-Loop child 独立 scope、原主体与 locator 拒绝、源事实和索引原子回滚、补建中断／并发 source commit、旧新 writer 跨 Run 交错、Run 状态依赖与私有格式失效修复。真实 Bash subprocess、SQLite／Files native／Artifact 夹具保留原模型与 Shell 调用次数；不代替完整 Native UI 的开关会话、参考区稳定性验收。Agent typecheck通过。只读旧库或旧 writer 已写但未修复时仍明确退回原元数据投影，不把未完成补建声称为持久索引命中。

历史首次补建成本随既有 source metadata 与 delivery 数量增长，每个 Session 原子落盘并以50个 Session 分页；每次读写 Store 启动仍核历史 source frontier，正常 GET 仍核当前权限、事实水位及分页，不承诺零数据库读取或固定时延。这里不扫描 Workspace、不启动 collector，也不重新调用模型或 Shell。

`test/isolated/execution/output-collection-identity.test.ts` 以真实 Files native 核完整身份持久化/重开、volume高32位与FileID高64位篡改拒绝、替换目录与directory link拒绝、旧lstat身份不回填，以及真实字节流收集和原producer清理。2026-11-11 Windows x64／Bun1.4.4，该文件7项／21断言及既有preparation文件3项／9断言通过，Agent typecheck通过。此定向夹具的Runtime/持久化port为受控替身，JSON往返不代替SQLite或完整Service验收；本轮未执行POSIX回归，也不取得受管Shell或办公UI资格。原Windows Service失败现场不因新allocation修复而被改写。

目录扫描回归核1000项准确上限、单目录超限、剩余预算为零时遇到嵌套项及取消让出；[native 测试](../../native/files/src/lib.rs)另核10,000项目录仅访问预算加一项、保护项计数和原持有目录能力。数量边界与真实平台执行范围见 [Files native owner](../../native/files/README.md#构建与验证)。

`apps/service/test/isolated/output-collection.test.ts`（仓库根相对路径）以默认 Service 全局 authorizer、真实 HTTP/SQLite/Artifact 核三种模式无额外审批/模型调用、伪造 operation/attempt、撤销 trust 和注入拒绝；producer 仍为隔离 Bash/fixed-model 夹具，不代替受管 Shell。

`test/isolated/execution/output-collection.test.ts` 另核拒绝零 adapter 可见失败、无重试、保留已交付文件、冷收口零重放及到期清理保未知；使用真实 Bash subprocess、SQLite Worker、native Files和Artifact，覆盖双文件二进制、空输出、producer失败、链接拒绝、ref已发布但记录未提交、冻结集合缺项、Fork原快照和物理owner冷恢复/明确取消。`test/isolated/jobs/output-collection-preparation.test.ts` 和Linux preparation回归覆盖清理责任移交和持久base位于Workspace内。真实macOS/Windows未在Linux环境验收；修复前本工作树的Linux完整受管native smoke与既有普通Full测试均出现shell_owned_cleanup_unconfirmed；后者未配置outputCollection或Office资产，但不是旧revision独立制品的基线对照，不能据此排除本次调用配置变化。当时真实Desktop同样在namespace已接纳、root/G就绪未完成时返回unknown；固定错误标记无法唯一定位native失败步骤，当前PID消失也不改写原结果。这些历史失败保留。后续mount owner最小修复在Linux x64非root实测8项244断言通过，新隔离Desktop的真实Shell也已Exit0并确认监督树停止，具体范围归[Jobs owner](../jobs/README.md)。不能由subprocess fixture或单次Shell通过推导完整办公UI、跨平台或安装发布资格。

2026-11-11，Linux x64／Bun 1.4.4 以 `bun packages/agent/test/isolated/execution/output-collection.measure.ts /tmp/kite-output-measurement` 实测同一真实 subprocess fixture，逐例保存原始请求、单调时钟和RSS采样JSON。空命令 `true` 开关收集交替顺序各5次、每次新进程：宿主准备配对增量中位4.696ms；原Run完成配对增量中位3.641ms，范围−120.570至138.268ms，调度噪声较大，不据此承诺稳定总开销。producer终态事务返回至collection ready事务返回中位为空99.387ms、32MiB 978.450ms、64MiB 1952.935ms，后两者各3次。32／64MiB收集区间宿主RSS采样峰值中位161.168／163.766MiB，较终态时分别增加38.582／42.578MiB；2ms采样包括SQLite Worker和native，排除生产者子进程，不能视为内存硬上限。计时排除Runtime启动和事后完整Artifact流式回读核验。全部16例均为2次固定模型请求，空输出的请求正文仅归一化不稳定身份和夹具路径后完全相同，均无交付fileId或collector回执注入；用量计数是夹具常量，不是实测Provider token。该测量不取得受管平台或Desktop体验资格。

默认 Service 已移除 Files 会话 `outputDirectory` 工具入口及模型指导。普通 Shell 和 Files 写入都不会自动发布附件，仅按[最终回复收集条件](#shell-文件交付)归档。生图沿原工具登记。当前交付记录与不可变引用仍可查询。

2026-11-15 macOS／Bun 1.4.4，新增默认 Service 持久权限、受控 Provider 与真实受监督 Shell 回归核主／子 Full 无审批交付、子任务结束后归档、两个子任务同名隔离、普通 Workspace 文件不采集、unsafe link 失败后仅重试原 staging、根／子高局部序号 Stop 后明确重试，以及短 Action 权限拒绝的真实 Store 冷收口保真。Core 已有 output collector／native identity／物理 owner 恢复回归保持。此证据不等于另一台电脑现场复现、Windows/Linux执行或完整 Native UI 验收。真实 Store 冷 owner 回归另核：readonly 查询零恢复／零写，合法根派发取得物理 owner 后自动处理 child pending collector，已取消者不重启，不重跑模型／Shell，结束后根物理 owner 可交给另一实例。归档不会仅因打开只读列表而开始。
