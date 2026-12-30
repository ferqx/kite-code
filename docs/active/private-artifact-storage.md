# Private immutable Artifact storage

状态：active

读取时机：修改 Model、Capability、Filesystem preimage、Sandbox preparation 或 Subagent private Artifact 的 ref、路径、schema、发布、读取、retention 或 GC 时。

验证：`bun test packages/builtin-runtime/test/isolated/private-immutable-artifacts.test.ts tests/integration/model-artifacts.test.ts tests/isolated/runtime/capability-artifacts.test.ts packages/builtin-runtime/test/persistence/filesystem-preimage-artifacts.test.ts apps/kite-service/test/subagent-artifacts.test.ts`、`bun run typecheck`、`bun run check:core-boundary`。

相关：[Agent Note 0056](../../.agents/notes/implemented/architecture/2026-07-30-metadata-first-data-boundaries.md)、[Agent Note 0109](../../.agents/notes/implemented/testing/2026-08-18-model-invocation-evidence-and-replay.md)、[Agent Note 0127](../../.agents/notes/implemented/simplification/2026-08-23-remove-rav1-speculative-authority.md)、`model-provider-boundary.md`。

2026-10-26 已按用户要求删除除 `apps/kite-cli` 外的旧架构模块。当前实现由[现行 workspace 边界](unified-agent-boundary.md)及各现行 owner 定义；本文指向删除前固定 revision 的源码、旧模块机制和旧测试仅供历史追溯，不再是可运行入口。仍适用的授权、未知结果、恢复、数据保护与发布资格约束继续生效，删除源码不表示这些门禁已经通过。

## 当前统一 Agent 的轨迹材料

只读取具有当前协议身份的轨迹和交付记录。原 Store、会话或定位符无法验证时拒绝读取。历史操作记录不再生成交付文件，维护清理只处理 Planning 登记的工作文件和可回收缓存。

[Trajectory Evidence](../../packages/agent/src/trajectory/README.md)封存原 Model input／output head、Files 原变更 receipt、Tool result 和 Job 输出检查点，不新增 Blob ref 生命周期或“未采用 head”GC。已登记不可变引用按原 Session 保留；独立登记但没有成为业务 head 的合法 Artifact 不因本功能清理，未登记物理 orphan 沿原 GC。恢复保留原事实来源和材料身份，新提交使用新 Store 来源。

第一方读取经过相应 typed owner，通用 Artifact 权限不能下载私有模型封装／opaque continuation。每份公开 view 有独立 SHA／总长／转换标记，分片重核原来源和主体；缺失／损坏／回收明确失败，不以当前行或当前磁盘补旧游标。轨迹导出只复制选择时获准的公开 view，离线打开不初始化 Runtime、不恢复旧执行。消费者已复制的自包含材料与原生命周期分离，未来外发仍受独立任务／Trace grant 约束。

## 当前办公交付与编辑边界

资料空间跨会话分页读取同一 Store、同一主体的已登记交付。查询在分页前核根会话的创建主体及子会话的原 carrier 关系。会话移除覆盖下级来源，单文件目录移除按当前主体及精确交付记录持久化，原件、引用和会话交付沿现有保留规则。打开、导出和再次提交沿精确 Output target 及原会话权限。Native 缩略图只从当前目录查询已接纳的图片生成，先走原产物读流并核完整字节摘要，再由隔离解码器生成有界 PNG／WebP。新目录查询、连接或目录代次变化会使旧准入失效。 [Desktop owner](../../apps/desktop/docs/window-and-navigation.md#办公输出文件)

Native Office 单纯预览不创建编辑副本。上传与交付 PPT 首次保存时，Main 在用户通过系统「另存为」窗口选择的新路径排他创建工作副本。快捷键保存仅替换当前预览绑定且身份与摘要仍一致的副本，手动导出只写新文件，不回写私有原件或旧历史。本机路径打开的 .pptx 由桌面画布独立核验并保存到原路径。放映仅把当前页像素交给本次预览的临时观众窗口，备注留在隔离画布中，不创建演示文件。旧 `desktop-private/office-editor` 保留宿主私有不可变历史的读取路径，绑定原授权 target、revision 和 SHA。Main 校验历史索引、当前指针和副本摘要后读取确切版本，预览从该份 PPTX 渲染；缺失或损坏不可用原件替代。Windows 从原 attached Profile 派生固定只读命名空间与独立使用权，核真实 ACL 和原对象 HANDLE，不提供创建目录或新版本、写锁、flush 或修权限入口。旧副本发送仍经 InputFile 稳定 import 与工作副本流程。PPT 的 Inline AI 只发送当前可编辑数据，不提交文件引用或写入聊天。其他格式的局部请求引用原输出，Main 冻结选区与原 SHA，并核注册引用和独立提交正文后复用原 journal；不消费普通聊天草稿。独立可信 sandbox 输入 View 与不可信预览 DOM 分离，预览仅接 manifest 与固定 isolated-world 交互，两者均无 Native bridge；选区描述本身不是授权。平台证据归 [Desktop owner](../../apps/desktop/docs/window-and-navigation.md#办公输出文件)。

Shell 自动产物沿[输出 owner](../../packages/agent/src/business/output-collection.README.md)登记现有不可变 Artifact，文件身份独立于正文消息；绑定精确生产者与原 Run，不把交付清单注入模型上下文。Fork只继承可验证原引用，不复制执行中的收集权。用户保存先从原引用流式写临时文件，完整SHA/size核实后发布；中断、陈旧引用或校验失败不产生完成文件。

上传附件发起预览修改请求时，Main 从原消息已核实的附件版本读取字节，以新命令标识导入字节一致的工作输入。原附件、原输入记录和历史消息保留，工作副本使用现有权限与提交记录。回复路径的请求核对原文件摘要并发送路径引用，沿用会话对原路径的现有权限。

普通附件预览从原消息重新解析已保存版本或本机路径引用。原件流在私有临时文件校验完整摘要后才进入隔离预览，PDF 派生页可由配对服务按已保存引用在原会话权限内生成。文本翻页等后续读取沿原标签复核准入。 [桌面实现](../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)

MP4 播放只为当前隔离预览登记准确的私有快照资源，播放器的范围请求无法传入文件路径或更换来源。读取前复核原标签资格，撤销、离开或关闭时取消正在传输的读取。GIF 播放只交付隔离进程生成的有界动图副本。

Native父会话展示子 Agent 导出时，只从原授权后台目录的 carrier／Run 链派生显示关系，不创建父 delivery、不改原 child Artifact 或读取 scope。Main把子文件读取准入绑定当前父选择、主体、Store、原 child Session／Run和准确target，不能以相同主体、名字、路径、结果邮件或缓存成员集合代替子树授权。目录更新与连接／选择变化撤销旧准入；保存、预览、整理重试和明确输入导入分别核原来源，不把只读展示等同于执行权限。实现及受控验证归[Desktop产物来源](../../apps/desktop/docs/window-and-navigation.md#子-agent-文件归属与父会话呈现)。

助手正文链接经[同轮路径核验](../../apps/desktop/docs/conversation.md#原消息文件路径与常规摘要)唯一命中交付文件时，与文件卡共用准确的 `OutputFileTarget`。暂存路径摘要仅用于匹配，不能授权读取私有目录。交付文件的默认打开和定位优先使用当前主会话核实的最新工作区原件，外部编辑作用于原件。历史版本、无法核实来源的交付、上传附件及终端交接继续使用按原授权来源导出的下载目录独立副本。SVG 通过离线预览读取已核实原件或归档。预览或外部应用均不接收 Artifact 私有存储路径。另存仍使用宿主选定的目的地。见 [Desktop 预览工具栏](../../apps/desktop/docs/preview-and-plugins.md#预览工具栏与修改请求)。

继续修改必须经合法 input import 与[工作副本端口](../../packages/agent/src/tools/input-working-files.ts)，持久映射绑定原 command/import，命令受理后不覆盖用户编辑；不能直接写历史Blob或把私有Blob目录加入普通Shell写范围。Preview只消费原不可变快照，外部HTML/脚本不进入主Renderer。桌面隔离、导航和缓存限制归[Desktop owner](../../apps/desktop/README.md)。这不改变既有私有模型正文的下载禁令或Artifact GC授权。

## 历史存储模型

`packages/builtin-runtime/src/model/private-immutable-artifacts.ts` 是共享的私有、不可变、内容寻址原语。每个实例必须在App注入的durable
backend与filesystem root之间二选一；不能同时写两者或运行时fallback。当前default与daemon App Server production注入Session Store专用表且不fallback；
下面的root只保留给Builtin owner-local测试：

```text
model-artifacts/{surfaces,responses,provider-options}/
capability-artifacts/results/
filesystem-preimages/preimages/
sandbox-preparations/plans/
subagent-tasks/{requests,tasks}/
subagent-continuations/continuations/
subagent-lifecycles/handles/
```

Store 9对应`model_artifacts`、`plan_artifacts`、`capability_artifacts`、`filesystem_preimage_artifacts`、
`sandbox_preparation_artifacts`、`subagent_task_artifacts`、`subagent_lifecycle_artifacts`与`subagent_continuation_artifacts`。
`filesystem_preimage_artifacts`是mutation ready-before-commit evidence；它与Session checkpoint用的`runtime_file_preimages`不是同一领域，
不得合表或相互 fallback；当前存储与恢复边界见[Runtime Authority](runtime-authority-boundary.md)及[SQLite Artifact owner](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/runtime-storage-sqlite/docs/queries-and-artifacts.md)。

Store11 引入私有 `subagent_checkpoint_artifacts`、`agent_followup_admission_artifacts` 与 `agent_mail_bodies`，分别保存子 Agent 续轮上下文、已受理续轮授权快照和私有消息正文；当前 Store15 沿用相同的私有引用与读取授权边界，并解除这些子 Run 私有产物的旧单件字节上限。旧格式只在受维护保护的私有候选中转换，不能在普通业务读取中静默改写。Agent 邮箱事件只保存 ref、digest 与来源，正文读取仍要求准确 Session 执行 handle、活动 task 和模型 invocation 准入证明；当前正式 App Server 已开放模型可见邮箱及受控续轮，实际事务与跨线程投递见 [SQLite 事务 owner](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/runtime-storage-sqlite/docs/transactions-and-state.md)。

旧同 Session 邮箱表保留但其生产能力开关关闭；当前独立子 Session 的结果和消息 Artifact 必须绑定准确子线程、父线程接收意图及投递 receipt。不可变 ref 与 digest 不能自证跨 Session 权限或父结果已接纳。子终态 Artifact 可以先于父接纳持久存在，待投递记录须可恢复；父确认丢失时只重放投递回执，不重新执行子任务或复制正文到 canonical Event。多 App Server owner 尚无完整跨 Session 可达性快照，Artifact GC 保持关闭。

`capability_artifacts`以`(invocation_id, evidence_digest)`作为同一invocation内的不可变结果身份；resumable subagent可以先提交partial结果、
再以不同evidence digest提交terminal结果。相同tuple的exact retry幂等，换ref或正文则冲突；不得恢复为`invocation_id`单列唯一，否则会把
合法continuation误判为Artifact冲突。

Host `ArtifactPort` 只提供 type-erased namespace registry；它不统一 ref/schema，不读取正文，也不把 Notification 或 Mailbox fact 当成 Artifact receipt。Builtin 是每种正文 schema 与交叉绑定的唯一 owner，App 只注入 access object。

## Ref 与完整性

内容寻址 private Artifact 的重复发布保留首次创建时间，其余身份、正文与稳定元数据必须完全相同；完整 Store 写入规则与真实 backend 回归见 [Artifact owner](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/runtime-storage-sqlite/docs/queries-and-artifacts.md)。

Artifact ref 只包含 path-free `artifactId`、封闭 `kind`、`sha256:` integrity identifier 与 UTF-8 byte length。ID 和 integrity identifier 都从 domain-separated canonical bytes 的 SHA-256 得到；它们用于内容寻址、损坏检测和 identity mixup 检测，不是密码学 authenticity，也不抵御能够改写文件并重算 digest 的同用户 attacker。

Runtime 不创建或加载 `model-artifacts.key`、installation integrity key 或其他 Artifact secret。不存在 key loss 启动终态、wrong-key reader、替代 key 生成或无 Artifact dispatch fallback。真实 API credential/OAuth secret 不允许进入 Artifact ref 或正文。

所有 reader 都重新验证 exact ref shape、kind、byte length、canonical JSON、domain schema 和 Runtime receipt/expected owner identity。missing、tamper、unknown field、cross-kind/cross-attempt/cross-child splice 或 digest drift 都 fail closed。Artifact 不能自证其 Runtime owner。

## Legacy文件系统边界

受管 root 必须是 owner-only、非 link、非 broad root 的 canonical directory。POSIX 目录/文件分别为 `0700`/`0600`；Windows 应用 owner-only、禁继承 ACL。root、partition 与操作期间的 ancestry 固定 dev/inode；symlink、hardlink、祖先替换、owner/permission 漂移或未知条目全部拒绝。

发布使用同目录 `O_EXCL` no-follow 临时文件、file fsync、atomic rename、严格回读与目录 fsync。同内容并发发布收敛到同一 ref；发布前失败没有可读取 Artifact，发布后目录 fsync 前失败留下完整内容但本次仍返回 typed failure。读取使用 no-follow descriptor 并在前后重验文件和目录 identity。

Store 9 backend不解析root/path或创建Artifact目录；它按领域调用同一writer connection上的typed table port，并在返回ref前用同一Builtin
reader重新readback canonical bytes。Plan的既有path字段在DB backend中只是`kite.sqlite#...`逻辑位置，不能交给filesystem API。

KASD Session Store复用相同typed table/ref contract，每次Artifact mutation必须位于一个active Session execution scope并
通过该Session的generation/revision transaction。Artifact正文仍是内容寻址的独立CAS事实，不建立第二份Session ownership registry。由于当前
Artifact表没有可证明完整的跨Session reachability snapshot，多App Server owner显式禁用全部Artifact GC；首次真实GC需求必须另行设计
maintenance barrier，不能由任一App Server自行扫描后删除。

带回执的根 Session 树删除是窄范围例外：Store 在同一写事务中收集树内已保存的 typed Artifact ref，删除整棵树后只清理可证明不再被保留 Store 行引用的候选正文。共享 ref、归属不明的孤立正文保留；该操作不启用常规全库 GC，也不承诺物理覆写。当前实现与验证见 [SQLite Artifact owner](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/runtime-storage-sqlite/docs/queries-and-artifacts.md)。

Model、Capability result 和 filesystem preimage 私有 Artifact 不再施加旧默认 16 MiB 单件上限；Capability store 的旧 `maxArtifactBytes` 参数保留源兼容但不作为写入拒绝额度。独立子 Run 的私有 Task／结果／lifecycle／continuation／checkpoint／followup admission Artifact 在 Store15 也不再施加旧单件固定字节上限。这些 Artifact 均须满足 canonical 格式、内容摘要、准确字节长度、所属执行权与物理存储检查；容量规则不能代替完整性验证。回归见 [Capability Artifact](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/builtin-runtime/test/capability-artifact-size.test.ts) 与 [filesystem preimage](https://github.com/ferqx/kite-code/blob/d5407cfe4319c5a84d530f63b1d0a0123218ad34/packages/builtin-runtime/test/persistence/filesystem-preimage-artifacts.test.ts)。

## Runtime 生命周期

- Model Gateway 在 Provider attempt 前持久化 Surface ref；成功 response 必须写入 Response ref。五种模型 purpose 共用同一 Gateway owner。
- Capability success/known failure 写入 result Artifact，并与 Tool terminal 在 Runtime transaction 中交叉绑定；publish uncertain 按 external dispatch certainty 收敛为 unknown。
- Filesystem mutation 在零写入 prepare 后保存完整 preimage，ready ack 成功后才可签发 commit grant。
- Sandbox allocating prepare 保存 exact plan/cleanup recovery payload，ready ack 前不得 spawn；restore 先严格回读并绑定外层 invocation facts。
- Subagent request/task/continuation/lifecycle handle 只以 private ref 进入 Runtime；正文、child message 与完整 continuation 不进入 Event、Session Logger 或遥测。

Browser Model Context Inspector是`model_surface`的额外read-only生产消费者，但不成为Artifact reader：Service先从可见Session的exact
`model.invocation_prepared` event取得ref，继续使用Builtin `ModelArtifactStore.readSurface`验证ref、canonical JSON与schema，再交叉绑定integrity、
route fingerprint和purpose，最后投影有界Public DTO。Browser不取得ref、Artifact body通用读取能力、path或GC authority；response/Provider-options
Artifact也不由该入口读取。

## Reachability 与 GC

GC 只接受 `complete=true` 的可达性 union，必须覆盖所有 retained Session 与 fork。扫描先完整验证 reachable ref、目录身份和 entry budget，再按稳定顺序删除超过 minimum retention 的 unreachable Artifact。缺失 reachable ref、未知条目、symlink/hardlink、身份漂移、scan limit 或不完整快照都会在任何删除前 fail closed。

Runtime restore/fork 对已完成 Model invocation 严格回读 Surface/Response；证据缺失或损坏保留已确认 transcript，但禁止 strict replay。pending attempt 按 durable attempt ack 收敛为 undispatched/unknown，不自动重放。
