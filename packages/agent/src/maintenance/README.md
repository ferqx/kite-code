# 显式离线备份

## 桌面数据库版本切换

[正式入口](desktop-upgrade.ts)只信任随包登记的[基线与版本链](desktop-upgrade-policy.ts)。当前只有 0.1.0，启动时仅先恢复待处理的切换，再由各库正常准入。未来跨版本由掌握全链的受信程序在停写后调用，目标旧程序不能自行推测更高版本结构。恢复备份生成新 Store 与保持同一 Store 身份的迁移是两种独立操作。

[离线引擎](desktop-upgrade-sqlite.ts)在 Profile 排他锁内处理受管安装。没有数据库、附属日志和格式标记时无需迁移。程序数据格式相同且没有 SQLite 附属文件时，只读核验原库，无需预留整库副本空间。其他情况复制主文件和 WAL、回滚日志，由 SQLite 在副本恢复，不复用共享内存。检查版本、Core 迁移序列与校验和、DDL、Store ID、完整性及外键。逐步核对 SQL 的 SHA-256 和拒绝条件，在保存点中反向重放，对比各表值及类型，迁移记录的执行时间除外。通过后只保留目标状态。应用语义与跨库引用仍须按每次变更独立验证。

[发布与恢复](desktop-upgrade-journal.ts)在协调目录内写入 desktop-upgrade.json 后才移动原件，最后切换 profile.json。独立离线迁移在核对新旧两组文件后提交。受管安装则把程序清单摘要写入日志，在文件切换完成时写 ready.json。启动程序若匹配目标，重新核对两组文件后将日志移至本次私有目录的 committed.json，保留 original 原件。源程序重新启动时恢复原件，其他制品不能代为提交。未提交时下次启动先核对整组文件，再恢复原件。遇到意外写入、损坏或缺失的必要原件则停止，保留现场。提交后不因旧程序启动而重新使用历史副本。合法恢复库可不带 profile.json，必须从数据库的 storage_meta、迁移记录和对象定义确认来源。已有标记不匹配时仍拒绝，回滚到无标记状态时不额外创建标记。

新切换提交并核对两组文件后，保留本次 original。只对相同 Profile 和 Store、已结束且记录时间超过 7 天的历史切换，逐项核对目录、记录、文件名和摘要，先将记录改名为 retiring.json，再逐个清理已知文件，最后移除记录。中断后可在下次成功提交时续清。没有结束记录、存在冲突或未知文件的现场保留。不会按目录名递归删除，也不清理用户的独立备份。覆盖范围和限制见[升级策略](../../../../docs/plans/2026-12-30-desktop-upgrade.md)。

## 备份准入

Core Store 只接受当前 `formatMajor=1`、完整 SQL、迁移记录与 schema checksum。[备份、检查与恢复](index.ts)只接受闭合 manifest v21。桌面私有库如存在，必须是 DB15。旧格式拒绝读取、升级和恢复，保留原文件。当前格式恢复仍生成新 Store 并保留原来源身份。

备份、GC、审核归档、正文压缩及恢复在持有 Profile 排他锁时复用 [Store 格式检查](../storage/sqlite/connection.ts)。已有 `profile.json` 的格式或校验和异常时，返回 `backup_store_incompatible`，保留原标记和数据库。恢复后的 Profile 可以没有标记，仍须通过数据库校验。

## 离线空间统计

在仓库根目录执行 `bun scripts/operations/store-space.ts --snapshot <已关闭并完成检查点的备份副本路径>`。[统计脚本](../../../../scripts/operations/store-space.ts)使用 SQLite 的只读 immutable 模式和 dbstat，仅输出分组页数折算的字节数，不输出路径、正文或表内字段。仅对不再变化的独立数据库副本使用，不能用于正在运行的 Profile。有非空 WAL 或回滚日志时拒绝统计。大库遍历页结构需要 I/O，宜在空闲时运行。

`reusableBytes` 是数据库内部可以再次分配的空页。`events_and_inline_evidence` 包含游标索引和旧内联证据，`event_history` 包含正式桌面分离保存的不可变历史，`packed_evidence` 包含压缩的轨迹材料和审核归档。`shared_history` 包含共享正文、事件及请求链接，相关索引计入 indexes。历史回收在清空命令请求时解除命令与执行参数链接，事件删除时级联解除事件链接，最后一个链接消失才删除正文。数据库空页可再利用，文件不一定立即缩小。统计不含外部附件、跟踪数据库、缓存和其他独立文件，不执行删除或压缩。

## 模型请求归档的分批回收

[compactProfileModelBodies](model-body-compaction.ts)在选定 Profile 的现有排他锁内，估算或转换旧的大模型请求。估算从经过校验的私有 Core/WAL 副本查询并返回观察到的 Store ID，原数据库保持不变。应用时核同一 Store ID，按批读取并校验旧正文字节，写入缺失分块，验证分块能重建原长度与 SHA，随后提交布局，再复核并释放旧文件。提交后中断留下的原文件可在下次调用时核实并回收。仍被普通附件、执行输出或其他归档物理引用的原文件保持原样。结果分别记录原正文大小、新物理块字节和成功删除的原文件字节；估算不包含文件系统分配取整及 SQLite 索引变化。

[备份](backup.ts)从同次 Core 快照枚举实际媒体和归档布局引用的唯一块。检查核对物理块摘要，并逐份重建逻辑原正文。恢复复制同一组物理块并保留原引用出处；新 Store 的权限校验仍沿原规则。历史清理之后仅有存活正文的物理块受保护，失去最后引用的块沿原宽限和校验回收。[回归](../../test/isolated/maintenance/model-body-compaction.test.ts)覆盖旧文件回收、已提交清单后的接续、只读估算、原 SHA、授权拒绝、独占锁、备份、恢复与 GC。

本机 macOS 的整轮只读回放覆盖 304 份私有模型归档，原正文 3.19 GiB。122 份可分块请求都重建并复核原 SHA，其余正文原样计入。按实际重复块、现有媒体文件、磁盘块取整及保守索引开销估算，新占用约 19 MiB。该估算不写入原 Profile。真实隔离 Profile 的读写、旧归档回收和原回执验证由上述回归覆盖。

## 已完成审批输入的无损归档

macOS 的显式离线入口 [maintainApprovalInputArchive](approval-input-archive.ts) 接受准确 Profile 与 Store。安装包侧的命令为 `maintenance approval-archive --data-root <root> --profile <name> --expected-store <id>`，默认只在一致私有副本上估算。升级到支持归档表的客户端后，明确指定 `--archive-mode archive` 才改选中 Profile；`expand` 可还原原事实全文。任一写入均持 Profile 排他锁；存在活跃 Run、未结算执行或已接收命令时不开始。当前不在启动或自动清理中调用，也不将本机验证外推到 Windows。

只归档已成功的独立审批模型的进度事件中，跨进度重复且可完整核实的 `model_input.input`。事件游标、来源、材料引用、最终审批结果、输出、会话与附件不变。相同摘要须逐字节相等；每次回填须能重建事件原完整序列化字节。Reader 仍先做原 Store、会话、主体和精确证据检查。摘要、存储范围或字节损坏时拒绝该证据，不从当前输入补写。原归档和链接随完整数据库备份复制；只有原历史 GC 真正删除最后一个引用后才移走该私有块。

`expand` 在当前格式中还原原始审批内容。如果操作回报 `repackPending:true`，本轮逻辑归档已提交，但 SQLite 尚未释放文件体积；不得把它报成已经腾出磁盘。当前正式库未迁移，原型体积实测不等于正式发布资格。[真实审批流程](../../test/isolated/execution/authorization-check/compact-input-history.test.ts)核副本估算、归档冷读、主体隔离和还原冷读。

## Trajectory 原事实的维护

完整数据库复制原样保留 `trajectory_fact_json`、事实中的原来源身份和 `trajectory_enabled_after_cursor`，包括未知新事实字节；维护不解释或回填历史。恢复仅沿原规则更换当前 Store、提高通知 floor 并结算活动行，不重写旧事实或格式边界。后续新事实由新 Store 的业务事务记录。

历史 GC 仍按原完整 Session 组／Workspace 清理：原事件连同事实列一起删除，覆盖依据沿用同事务的现有历史收集标记。全局维护事件使用显式列清单，事实列为空；其他 Session 的保留事件不因通知 floor 提升而消失。Artifact 仍沿原 `blob_ref` 引用闭包保留，没有新增未采用引用或 head 可达性回收。

[备份回归](../../test/isolated/maintenance/backup.test.ts)核 WAL、超过安全整数的边界及未知事实原字节；[恢复回归](../../test/isolated/maintenance/restore.test.ts)核新 Store 下旧事实／边界保持，GC 的实际历史与材料边界继续由[原回归](../../test/isolated/maintenance/gc.test.ts)覆盖。格式迁移和只读准入归[Store owner](../storage/README.md#trajectory-事实格式与一次性边界)。

## Shell 临时目录回收

[离线回收](output-staging.ts)和 Service 启动共用[临时目录恢复](../jobs/scratch-recovery.ts)。只处理协调目录中独立登记的对象，复核允许的父目录与原目录身份。临时目录与登记均不进入备份，数据恢复不会重新附加未交付的草稿。执行状态未知、证据缺失或身份发生变化时保留。

## 会话工作文件与 manifest v21

[工作文件 owner](working-files.ts)只从 `builtin.planning.record` 的计划文档和发布记录提取准确路径。清单 `workingFiles` 记录文件清单摘要、长度和数量，无登记时为 `null`。

[路径校验](../tools/session-output-path.ts)只接受 Planning 文件路径，核对 Store 和会话哈希、登记集合及物理路径。JSONL 清单逐行验证路径和实际文件摘要。

备份在原 Profile EX 下复制实际当前字节，并在全部复制后复核源文件，包含尚未再次交付的修改。缺失文件保存为明确 null proof；inspect 核准确登记集合、无额外文件、无链接、全字节 hash／size，restore 不以旧 Plan 或 Artifact 快照补造缺失当前文件。新 Store 保留来源相对定位与历史事实，外部漂移继续阻断 Plan 批准。解析 cache 不属于备份必需资产。

GC 只在 Planning 文件目录与派生文档缓存内回收失去登记且超过宽限期的对象。其他会话目录内的文件保留原样。

[清单](manifest.ts)列出全部当前资产，包含 `skill-workflow.jsonc`、配置与 UI 资料、各类调用意图和三份 MCP 配置文件。每项必须标明路径和是否存在，缺失项保留元数据，摘要及适用的格式为 `null`。验证同时检查清单和实际文件树。

`@kite-ai/agent/maintenance` 的 [createProfileBackup / inspectProfileBackup](index.ts) 是宿主明确调用的维护入口，导入不打开资源。创建只接收明确 profile 和目标目录，不借用已打开 Store 的 shared 权限。它取得 profile 外部稳定 `profile-use.lock` 的 exclusive 权限；busy 立即返回，不强杀 Service，不升级现有共享锁。未完成恢复 journal 和 SQLite rollback journal 均拒绝开始。目标禁止落在原 profile 或 `.coordination` 内。

backup、inspect、restore／reconcile 和 GC 在各自调用的资源 owner 内执行。所有维护 SQLite 连接沿实际 `close(true)` 确认后才解除占用；原文件描述符、目录句柄、Windows 私有 pin 与临时发布句柄也只在实际关闭成功后解除。关闭未确认时，owner 强引用未关闭对象及原 Profile EX，保留相关 staging／scratch，直到实际宿主退出；失败返回不等于允许另一个维护者接入。文件描述符先确认关闭，再释放相应 Windows pin；已关闭的 fd 不保留旧映射，防止复用时误关联。SQL／文件处理与其原关闭同时失败时保留最初处理错误和关闭错误，原多项关闭仍全部尝试；这不宣称所有外层目录删除与 lease release 的组合错误均已覆盖。资源 owner 不修改备份格式、SQL、恢复四阶段、新 Store／来源 fencing 或任务重放边界；Windows 实现接入仍不代表原生平台资格。

[原GC文件](../../test/isolated/maintenance/gc.test.ts)的有限子进程用例确认实际连接仍可查询时同Profile backup返回busy、另一Profile可用；原宿主实际退出后备份与冷读原Store／Session／Command和媒体恢复，原Core字节保持。原全部断言／预算、46段SQL和四阶段协议保持。2026-10-10受影响的19份维护完整文件与正式安装／包内维护链已按原默认任务验证，Windows原两例按原定义跳过；准确范围见[进度](https://github.com/ferqx/kite-code/blob/6b35a9d9e871737354117ec4d56acdd470722c40/docs/plans/unified-agent-refactor-v1-progress.md#2026-10-10安装升级与维护关闭所有权)，不提升平台或整个W19／V1.3状态。

[backup.ts](backup.ts) 在原 profile-use 排他锁内，先由 [files.ts](files.ts) 将完整 Core DB 与实际存在的 WAL 配对复制到本次私有 scratch，只打开该副本，核原 schema/capture 后执行 `VACUUM INTO` 生成一致候选。原 DB/WAL 的完整字节、存在状态及 dev/ino/ctime/size/mode/uid/nlink 在配对采集、每次复制之后和 SQL 回调前后重新核对；缺失 WAL 不创建替代，原 SHM 不复制，任何变化均拒绝发布。SQL 不打开原库，因此关闭后没有副文件的原 Profile 不会因只读 SQLite 连接而新建 WAL/SHM。scratch 在后续候选验证和发布前删除，不进入备份树。

候选的 `blob_ref` 与 `blob` 决定被引用媒体，以 64KiB 块复制并核对完整长度与 SHA-256。Store、来源 ID、业务序列和未知原始文本保持原值；VACUUM 可能重分配没有 INTEGER PRIMARY KEY 的物理 rowid，备份不把它当业务身份。数据库必须匹配显式受支持结构的准确闭合 schema/checksum，通过 integrity/FK 检查；capture checksum 绑定实际 reviewed 结构，未知或未受支持历史迁移链拒绝。只读维护不升级旧库；恢复生成新 Store 后旧证明不能授予执行权，原来源/未知状态继续保留。清单和媒体清单使用 Decimal64 计数、摘要与准确引擎版本/source ID。DB/WAL 完整复制增加临时磁盘占用和读取成本；复制在异步分块检查点响应取消，同步 SQL 不能抢占。配对守卫不声称阻止不遵守应用锁的外部写入者。

仅本次创建的私有 staging 会在失败时删除。数据库、媒体、清单完成验证和 fsync 后才发布 `ready.json`，最后将 staging 改名到独立备份目录并同步父目录。检查备份重新核对数据库、媒体清单、每个媒体完整 hash 和目录内容，不能仅凭 ready 标记认定有效。文件要求私有、当前主体持有、非软链接、单一硬链接；媒体不可写。检查失败不会修改原 profile。

[assets.ts](assets.ts) 独立采集实际 profile 的 `config.jsonc`、三份 raw MCP 配置、`desktop-private/data.sqlite`、`ui/tui.json`、`ui/preferences.jsonc` 和明确的请求 journal，每项记录 path、present、capturedAt 与完整 proof；缺文件记录 absent，不创建替代配置/UI。配置保留精确原字节，包括 BOM、注释、未知字段、credentialRef 和损坏 JSONC；不解析或 redact，也不读取 vault。原配置本身可能包含敏感内容，清单明确 `configurationMayContainSensitiveContent:true`，备份 0600，不承诺原配置没有秘密。Desktop UI 沿同一私有 DB/WAL 配对复制 helper，只在 scratch 上执行 VACUUM INTO 和格式读取；校验 application_id 1263888689、准确 v1 两表、v2 三表、v3 四表、v4 五表、v5 六表、v6 八表、v7 九表或 v8／v9 十表 schema、实际 user_version 与 integrity/FK，单独记录格式和采集时间。未知 UI 格式/rollback journal 拒绝，源 DB/WAL 完整指纹、实体与缺失副文件状态保持。配置、Core、UI 各有采集边界，不宣称跨介质同一瞬间原子。兼容闭合 manifest v2–v18；准确版本与资产白名单按首段契约验证。

清单排除 credentials、credential vault、未列入白名单的宿主私有文件、coordination 和 locks。Desktop私有库是明确的采集例外，不复制该目录其他文件。TUI 的真实用户数据由 CLI host 持久 owner 写入 `ui/tui.json`；清单分别记录存在、采集时间、完整摘要及 `{version:1}` 格式。严格核对完整 JSON、Decimal64、原 Store/Workspace/Session 与 scope hash；完整文本原字节保存，不改绑新 Store。真实终端偏好由 CLI host 的独立 owner 写入 `ui/preferences.jsonc`；备份按原始 JSONC 字节记录存在、采集时间和 proof，包括注释、未知字段及损坏文件，不解析或修复偏好，不创建缺失文件。恢复仍保原字节。`ui` 目录仅白名单采集 `tui.json`、`preferences.jsonc`、`recovery.json`、仅 v4–v17 的 `caller-intents.json`、仅 v6–v17 的 `file-recovery-intents.json`、仅 v8–v17 的 `mcp-selection-intents.json`、仅 v9–v17 的 `mcp-connection-intents.json`、仅 v10–v17 的 `mcp-source-approval-intents.json`、仅 v11–v17 的 `mcp-reconnection-intents.json` 和仅 v12–v17 的 `mcp-source-mutation-intents.json`，不复制其他文件；新增偏好资产不放宽 `tui.json` 的严格格式验证。未发布基线的 closed v2 manifest 必须带独立 `tuiPreferences` 项；旧缺项清单拒绝，不猜测偏好存在或提供旧格式兼容。本入口不派发旧任务或提供在线GC。完整并发安全要求每个打开UI库的Node宿主也持同外置profile共享使用权至库关闭；该宿主生命周期与平台资格由Desktop/平台owner独立实际验证，不能仅据复制测试认定完成。

SQLite 官方 [VACUUM 说明](https://www.sqlite.org/lang_vacuum.html) 定义 `VACUUM INTO` 为一致快照，提示中断可能留下损坏候选、非整数主键 rowid 可变，并说明 synchronous FULL 的输出同步。实现仍独立验证与同步，不以命令完成代替发布证明。实际发行 SQLite/驱动版本、已知缺陷、Linux/Windows、安装包和强杀发布窗口仍需 W19/W20 资格验证；Windows Bun x64 文件端口已接入，原生验收与正式安装资格尚未取得，具体见下节。

Linux 迁移前的已安装 Terminal 用固定 Bun 内置 SQLite 3.53.2 验证了两 Worker 的 24 次并发 WAL 写。实际 CLI 的 backup、inspect 保留原数据库字节，恢复后冷读核到新 Store、原历史和配置。status 无未完成 journal，模型调用为零，`profileComplete:false`。当时的环境和当前 Electron Node 候选的验证范围见 [Terminal owner](../../../../apps/cli/docs/terminal-release.md)。

SQLite 的[只读 WAL 说明](https://www.sqlite.org/wal.html#read_only_databases)允许只读连接在可写目录创建 WAL/SHM；[文件复制说明](https://www.sqlite.org/howtocorrupt.html#_backup_or_restore_while_a_transaction_is_active)要求没有活动事务并保留配对 WAL。当前复制依赖已关闭数据库和现有排他 Profile 权，保留严格源检查；不以 immutable 忽略 WAL、原库 checkpoint、预热连接或 GC 消除变化。2026-10-05 通过公开 Artifact SH/reverify 和引擎选择，在首个 DB 前实际装载候选 SQLite 3.51.3 / `2026-03-13 10:38:09 737ae4a34738ffa0c3ff7f9bb18df914dd1cad163f28fd6b6e114a344fe6d618`，原两份维护文件顺序通过 9项84断言与15项264断言。真实 Core `Store.close` 和 Desktop owner 关闭后，没有重开原库预热；backup/inspect 保原完整字节及 WAL/SHM 缺失，已有 WAL 的提交事实、133份原草稿/unknown creation、17MiB媒体与取消无ready保持。精确输入与日志见[当前进度](../../../../docs/plans/unified-agent-refactor-v1-progress.md)；未注入跨文件实体替换 barrier 或 scratch/lease 清理故障，不据此完成发行和三平台资格。

[真实引擎测试准备](../../../../tests/fixtures/unified-agent/qualified-sqlite-fixture.ts)现由两份原文件各自在首 DB/Worker 前构建真实公开 SQLite engine leaf，复用正式 release builder 与公共 initializer核准确 version/sourceId、库字节和 selection；已有外部 selected 资产只复验，不删除。新 setup hook 有限60秒，原业务5秒/30秒预算保持；文件最后 DB/Store 关闭后才清理自有资产。它只供默认 runner 的每文件独立进程，loaded selection不能reset，不声明清理后同进程继续另一文件可用。2026-10-05无需外部preload实际两文件24项348断言通过，自有引擎均为上述3.51.3，清理确认。

独立默认进程的[Source资产验证](../../test/isolated/maintenance/mcp-source-approval-intents.test.ts)实测本机未合格默认引擎为3.51.0、下述原sourceId；public Store严格关闭后Core DB290816字节、WAL0字节、SHM32768字节都已存在。create/inspect后逐项核全部presence及已存在文件完整bytes不变，再单独验证新Store恢复原Source意图；4项70断言通过。两种引擎范围合计三个文件28项418断言，第27轮当前534文件/432唯一主任务完整默认已通过；没有通过删除副文件、预热原库或跳过断言制造absence。

2026-10-02 本机 Bun 1.4.2 的实际引擎返回 `3.51.0` / `2025-06-12 13:14:41 f0ca7bba1c5e232e5d279fad6338121ab55af0c8c68c84cdfb18ba5114dcaapl`，与 [官方 3.51.0](https://www.sqlite.org/releaselog/3_51_0.html) 的 source ID 不同，不能据版本名认定供应商分支已经包含官方修复。[官方 WAL-reset 缺陷说明](https://www.sqlite.org/wal.html#walreset) 指明多连接同时写入/checkpoint 的相关缺陷在 3.51.3 及后续版本修复；本机供应商补丁映射尚未验证。当前离线备份取得排他应用锁且不对原库写入/checkpoint，其测试通过仅证明上述范围，不能替代整体多连接 WAL 与发行引擎资格。

[隔离验证](../../test/isolated/maintenance/backup.test.ts) 在 macOS、Bun 1.4.2 使用真实 SQLite/WAL、17MiB 媒体、超过 2^53 的业务序列和未知原文；验证原文件未变、媒体完整性、第二进程占锁、其他 profile 可取得锁、缺媒体/硬链接/取消失败无 ready、restore journal 和 SQL journal 拒绝、数据库/清单/媒体篡改拒绝。测试不打开用户旧数据、凭据库或 Provider。执行：`bun test packages/agent/test/isolated/maintenance/backup.test.ts`。

同一测试还按 `root=src` 构建独立 maintenance leaf，并复制现行 `storage/migrations` 的完整闭合迁移链，从源码树外 consumer 通过包名导入实际创建和检查备份。这证明源码与 bundle 下的迁移资产相对位置；临时制品不替代完整发行包、安装和平台资格。关闭及失败预检回归加入后，2026-10-02 备份、恢复、同 Store 显式 recovery/强杀及取消组合实际通过 28 项测试、306 个断言。

## Windows 维护文件端口与验收边界

Windows x64 的维护叶和开发 CLI 接入同一私有文件端口。安装版 `kite.exe` 按候选准入后，用包内 Electron Node 执行备份、检查、恢复和原 journal 决定。Profile 外的稳定 LockFileEx 文件保存共享使用权和维护排他权。Windows 安装、退出和维护仍待原机验收。 [Windows 制品入口](../../../../apps/cli/docs/terminal-release.md)

[files.ts](files.ts) 的私有读端口在 Node/Bun FD 生命周期内保留 [Windows 原文件与祖先 HANDLE](../platform/windows-path-security.ts)：实际 current SID、FA DACL、regular、nlink1、非 reparse 和 volume/file identity 决定准入，祖先拒绝 delete sharing，文件拒绝 write/delete sharing。关闭前重核身份、ACL、完整长度和时间；Native close 失败保留未关闭资源以便重试。读取完整资产不使用配置 scope reader 的 8MiB 上限，各资产原有 128 records/16MiB、fatal UTF-8、闭合字段及内部摘要校验仍独立执行。只读 Core/UI SQL 连接另保留同一原文件 pin 至 `Database.close(true)`；SQL 仍只打开维护 scratch 或候选，原库及其 WAL 不由 SQL 打开。

媒体采用已有的 [Windows immutable publisher](../platform/windows-artifact-files.ts)，完整 64KiB 流、EOF/hash/size 与精确 protected current-SID FR DACL 保持；仅新 temporary 可减权，既有 blob 不修 ACL。普通 metadata 仍要求 FA，不能借只读媒体政策放宽配置、journal 或锁。新媒体 writer 使用 write-through 原 HANDLE，在关闭前完成 flush 和相对 no-overwrite rename。

Windows GC 现使用同一模块的固定 `retainWindowsGcArtifact`，仅接受 published hash 或生成的 `.publish-UUID`。在原 Profile EX 内，从首次打开即持 DELETE/READ 原文件 HANDLE 与全部祖先，文件 share READ only；published 精确 FR、temporary 精确 FA，私有媒体父目录保 FA，不修改现有权限。由父目录 delete-child 权限取得删除准入，完整 EOF／published SHA 和实际 ChangeTime／LastWriteTime 均从同一 HANDLE 核对；普通 deny-delete reader 不进入删除窗口。删除沿原 HANDLE 的 `FileDispositionInfo`，实际 Close 且原路径明确消失后才计数。文件、祖先及路径复核探针的 Close 未确认时保原资源；取得端口尚未返回的关闭未知也使维护 owner 保 pending 与 Profile EX，不能返回 collected 或交锁。[API依据](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle)、[父目录删除权限](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-deletefile)。

私有 metadata 以具有 GENERIC_WRITE 的原生文件句柄调用 [FlushFileBuffers](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-flushfilebuffers)。ready、journal 和 Profile 目录切换使用 [MoveFileExW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw) 的 WRITE_THROUGH，保持 same-volume，不允许 COPY_ALLOWED 或 deferred reboot；祖先保留至移动结束，发布路径须仍对应原 source HANDLE。`syncDirectory` 在 Windows 只核私有目录，持久发布依赖上述文件和 move 屏障，没有 POSIX directory-fsync 或断电资格承诺。最后 path 核验和路径 move 仍不构成对不合作编辑器的原子 CAS；失败或未知发布保原 journal 和目录，不自动选择恢复决定。

[Windows 维护测试](../../test/isolated/maintenance/windows.test.ts) 通过实际 CLI argv 设计覆盖 backup/inspect/restore/status、17MiB 原媒体、超过8MiB完整 caller 元数据、源 DB/副文件 presence 与 bytes、busy、原 Store fencing、旧目录与凭据排除、准确 journal digest 的 complete/rollback。它使用开发 CLI 和自有 selected engine，journal 中断来自内部确定性窗口，不冒称 installed、Native UI 或 SIGKILL 全矩阵。与 [原生 pin 测试](../../test/isolated/windows-path-security/default.test.ts) 一起仅按平台 skip；在 Windows 不因 backend/engine 不可用跳过。本机 macOS 的运行结果只证明 POSIX 行为与惰性 import，Windows 案例未执行。当前取舍和剩余验收见[维护提案](../../../../.agents/notes/proposed/architecture/2026-10-07-windows-maintenance-file-publication.md)。

新增公共 GC 原生用例只推进维护时钟，使用真实 publisher 的 FR orphan 与 FA temporary，核过宽限原对象删除、引用／近期媒体和完整 Core／配置／caller 字节保留，准确 Store／busy 拒绝及关闭后冷读。独立 [FFI 控制流用例](../../test/isolated/windows-gc/default.test.ts) 只证明同原 HANDLE 读取／删除、完整 EOF 授权和未知关闭保留，不计 Windows ABI／DACL 资格。正式 Windows 安装版前门另由 [qualification](../../../../tests/fixtures/unified-agent/windows-terminal-installation.qualification.ts) 要求真实 busy→backup→inspect→status→新 Store restore→status→GC→冷读零重放；该前门 GC 只核近期／引用保留和旧 Store 拒绝，不假造过宽限删除。原生执行按用户顺序留重构后 Actions，当前没有 dispatch；`profileComplete:false`、原 SQL／恢复协议和整阶段门禁保持。

## 显式恢复与 journal

[restore.ts](restore.ts) 的 `restoreProfileBackup({profile,expectedStoreId,backup:{directory,manifest},intent:'replace_with_selected_backup'})` 绑定当前观察的 Store、完整已选备份清单和明确数据回退意图。预检不初始化缺失目标 profile。完整备份重新验证后，整个候选准备、切换、校验与 journal 完成都持有同一个外置 profile-use 排他锁。当前目录保留为独立 `.preserved-<restoreId>`，候选置于 `.restore-<restoreId>`；任何失败不会先删除原数据。

候选生成新 Store ID，并将 replayFloor 移到其现有最后 cursor，所有旧 expectedStoreId 写入失效。旧 accepted Command 改为 needs_review；活动 Run 中断并清除 is_active；旧 planned/dispatching/running Execution 保守标为 outcome_unknown；pending interaction 取消。已完成 receipt、原业务 ID、来源 Store 和 namespace 原文保持不变，owner 解除并增加 generation。原副本 planned 不证明外部效果从未派发，不能改为未执行成功。旧来源 Execution 不取得新 Store 执行资格；当前 Store 的 outcome_unknown 仍阻止取得新 owner。

恢复后的Context读取仍按新Store准入，已保存结果来源保原Execution／revision／origin；消费者不能把原出处不等于当前Store当作非法来源。Core核当前Session／selection与准确原Execution，正式TUI／Web完整读取的修正及真实HTTP／Cookie冷读范围归[CLI owner](../../../../apps/cli/README.md)和[Web owner](../../../../apps/web/README.md#按需只读诊断)，不改维护格式或授予旧工作执行权。

owner 门禁只在 root `session.create` 来源与当前 Store 不同的准确恢复根范围内，将旧来源 Execution 作为只读历史；这不构成一般 cross-Store 豁免。普通同 Store 创建的根经显式 recovery 后，跨来源 outcome_unknown 仍阻止 owner；恢复后的新 Store Execution 产生 unknown 也仍阻止 owner。三种情况均有独立断言。

维护 journal 只有 `prepared → old_moved → published → verified` 四个持久步骤，不是运行期执行状态机。它记录原/new Store、稳定 profileAccessKey、选定备份清单、准确生成目录名以及原目录/候选全内容和权限摘要。每步写入、改名与父目录均同步。普通 `openSqliteStore` 见 journal 拒绝打开或初始化；维护专用取得函数只用于同一外部锁内核实它。

`inspectProfileRestore({profile})` 只读返回 `{journal,digest}`。显式 `reconcileProfileRestore({profile,restoreId,expectedJournalDigest,decision:'complete'|'rollback'})` 重新取得同一个排他锁，必须匹配调用者所观察 ID/摘要，再核对完整目录摘要和数据库 Store。仅接受原目录未移出、原目录已保留/候选未发布、或候选已发布这三种准确组合，不能仅凭目录存在推测；未知内容保持 journal 和拒开状态。complete 发布并验证选定新 Store；rollback 将准确旧目录换回，并保留未采用候选。原目录和候选都不会被无条件删除。

[恢复验证](../../test/isolated/maintenance/restore.test.ts) 实际使用第二进程和 SIGKILL 覆盖 prepared、新目录身份提交后、旧目录移出后及 journal 更新前后、候选发布后及 journal 更新前后、最终 verified 之后，以及 journal 删除完成后仍持锁的窗口。锁持有时普通入口 busy；未完成 journal 的窗口强杀后拒开且不创建空 profile；journal 已完成窗口强杀后冷打开取得完整新 Store。其他 profile 仍可取得锁。测试还验证旧来源与缺 key 不重做、同 Store unknown 门禁保留、明确新工作成功，以及备份后真实 Tool 写外置计数一次，恢复后旧 Store 重试不增加计数或 Model。这里的成功不完成平台、引擎补丁、安装包、真实用户恢复或整个 R01/R07/W19 资格。

macOS 另有[实际 installed PC 消费者](../../../../tests/isolated/unified-agent/native-restore-interruption.test.ts)核旧目录已移出、journal 更新前的同一内部观察点：持锁与真实 SIGKILL 后，默认 Main／配对 Service 均拒绝业务准入，不创建空 Profile／Core；安装版 status／显式 complete 绑定准确 journal ID／digest，随后原窗口重新加载读回原 Session／新 Store，稳定外置锁及保留数据保持。只有 fault publisher 使用 source seam，安装版消费者与维护入口未打补丁；其他窗口沿上述 Core 证据，不将这条有限补充当作安装版全矩阵。完整边界归[Native owner](../../../../apps/desktop/docs/native-release.md#macos-安装版离线维护)。

restore候选现在发布DB、引用媒体以及备份明确存在的原config/UI资产；原当前目录整体仍保留。资产完整hash及UI格式先验证，候选全目录digest包含它们，最终切换仍沿原journal。不改UI draft.store_id、原scope/草稿ID或creation.input.expectedStoreId/commandId/phase；冷读保原身份，不自动重放creation。旧Store草稿关联由Native原ID读取/明确unavailable处理，不能改标成新Store。未采集的私有文件与凭据仍不出现在新profile，GC和engine/平台资格未完成。

[资产验证](../../test/isolated/maintenance/assets.test.ts) 使用实际Node/Desktop私有库owner与真实外置共享lease，采集133条草稿和unknown creation，恢复新Store后冷Node读取得相同原scope/创建身份；包含raw坏JSONC/敏感fixture字节、完整proof、缺失/篡改/额外文件、坏UI schema/app/version/物理格式/journal、链接/权限与取消失败无ready。七个SIGKILL窗口现携config/Desktop UI/TUI原草稿与preferences原始字节；complete取备份133条/原配置/原偏好，rollback取后续134条/后续配置/后续偏好。CLI维护测试也从源码树外built包实际恢复这些资产。此验证不访问用户vault或付费Provider；媒体原字节和旧origin仍需Root的公共Artifact/Model端口联验，不能代替其他调用者证据。

Store Worker 在发送 close 回执前调用 `Database.close(true)`，完成 prepared statements 与 SQLite handle 的释放，之后才释放外部锁；默认 close(false) 可延迟底层连接释放到 GC。该取舍遵循 [Bun SQLite 关闭说明](https://bun.com/docs/runtime/sqlite#close-throwonerror-boolean-false)，不能用 Worker terminate/close 事件或 sleep 代替数据库资源已关闭的证明。多种导出查询后立即关闭再备份的实际回归核对原 DB/WAL 字节保持不变。

`openDatabase` 失败、只读 preflight 与 baseline 临时库也使用严格 close，保证错误返回/维护锁交接之前不遗留 SQLite 连接。失败预检后恢复 supported fixture 字节并立即创建备份的回归保持实际文件断言。旧 SIGKILL Model fixture 因缺 Artifact publisher 无法到达 readiness 的失败独立修复：现在用真实原 scope ArtifactStore 发布，核对 4096 preview 和完整 68KiB 原正文、hash、incomplete 与原执行身份；没有降低原全文或强杀门槛。

TUI 采集、inspect 和 restore 均拒绝坏格式、缺失/篡改、额外备份 UI 文件、软/硬链接及非私有父目录。TUI 文本的16MiB文件/4096记录边界失败保字节，没有静默淘汰或截断。恢复新 Store 后保留旧草稿原身份，仅由客户端显式只读目录访问；当前 Store 输入不会自动加载旧 Store 草稿。草稿编辑、共享profile lease与短写锁的生命周期由 [CLI owner](../../../../apps/cli/README.md) 负责。

Native 与 CLI/TUI 的未决恢复意图属于明确 UI 资产。[assets.ts](assets.ts) 对 `ui/recovery.json` 采用独立的有限 v1 验证：262144 UTF-8 字节、最多128条 `{intent,phase}`，全部层封闭字段，公开 run/interrupt/report 请求准确 shape、命令 ID 唯一、原 Store/Session/Run/report/Command 不重标；未知格式、authority extras、重复或超限拒绝，不作为空 journal。采集前及副本后均验证，manifest v3 的 `tuiRecovery` 记录真实存在、完整摘要与 `{version:1}`；缺失不创建。Desktop v2 journal 随准确 SQLite 一致副本保存，manifest 的 userVersion 与副本实际版本必须相同，不能以声明替代实际格式；恢复行逐条校验有限身份/phase与128未决上限。Agent 维护代码不依赖 Desktop/CLI/UI workspace。

恢复后保留原 scope 和请求身份。新 Store 只允许查询原 ID，不重新提交旧请求。

## 普通 caller 请求的离线字节资产

普通 steer 的可选 `queuedInputCommandId` 只在 Desktop DB15 caller 语法中保留，核对准确 ID 并计入两种摘要。

CLI/TUI v1 文件的 [caller-intents.ts](caller-intents.ts) 是维护私有结构验证器，仅使用 Node 与 Agent 自身端口，无 Client/CLI/UI workspace 依赖。它核对完整 fatal UTF-8、closed v1 文档与 intent/scope/request/target/draft 字段、既有五种公开 Start/Steer/FollowUp/CancelCommand/CancelExecution 请求结构、全局原 commandId 唯一、128 records/16MiB 既有 caller 边界，以及准确原 Store/Workspace/Session、subject、目标与 Decimal64 draft revision。模型选择、skills、extensionInputs 使用当前公开 DTO 原有限字段约束，input 完整 JSON 不另加 count/depth/工作正文配额。

源与副本均必须实际私有 0600、当前 UID、regular、nlink1、非 symlink；父目录私有，缺实际 O_NOFOLLOW 支持拒绝。打开 FD 前后核对 inode/size/ctime/owner/mode，采集/inspect/restore 再验证完整文件 proof。恢复保留原请求、Plan extension input、正文 Unicode/换行、scope/subject/目标、两种原摘要、phase、draft 与原字节，不换成新 Store，也不发 POST。既有五类请求的 bodyDigest/requestDigest 只按 lowercase SHA-256 元数据结构保存，不重算或改写，不把它们当 Core receipt、查询许可或权限；调用者冷 lookup 仍独立核原命令/subject/requestDigest。

`builtin.mcp.sources` 的四类固定认证请求核对完整请求摘要及去除 Store 和命令标识的规范请求摘要，不允许草稿字段。

[回归](../../test/isolated/maintenance/caller-intents.test.ts)覆盖原始请求字节、原身份、完整 JSON、闭合格式、路径安全、损坏拒绝及旧清单拒绝。

[桌面请求校验](desktop-callers.ts)按 `caller_intents` 逐行核对主键、完整请求、调用范围及两种摘要。保留已完成记录和未决记录，不按当前读取窗口裁剪历史。

这些本地结构与摘要只证明原请求身份。恢复生成新 Store 时保留原 scope 和请求字节，不重发请求，不授予执行权限。

## 文件恢复请求的独立离线资产

[文件恢复请求校验](file-recovery-intents.ts)分别核对 CLI/TUI 的闭合 v1 文档和桌面私有库中的 `file_recovery_intents`。每个请求保留原 scope 和请求摘要。

维护核全部层的准确字段集合、Decimal64、canonical device/inode、scope 与 leg 对应关系、both 第二步开始必须 Code 已成功，以及原两请求的 canonical Core SHA-256。Code 摘要按实际 `extension.invoke` 的 `actionId`；Fork 按 `session.create` 的原 `fork.sourceSessionId/expectedContextSelectionId/boundary`，不能只移除 HTTP request 外层 IDs。对象键逐项核 membership 和数量，不能用拼接字符串比较。完整 UTF8、Unicode 标题、CRLF、数组顺序和原 state 字节保存；DB 用实际 BLOB hex 拒绝替换解码。文件要求 0600、当前 UID、regular、nlink1、no-follow，并在打开 FD 前后核身份、长度、时间和权限；源与副本、inspect 与 restore 都独立复验完整 proof。

这些本地结构和 digest 不成为 Service receipt、Code 当前成功证明或 POST 许可。备份和恢复不会序列化热 permit、答人类 Ask、执行旧请求、换 IDs 或把 A 请求改成 B。新 Store 下冷读只保留原 scope 与部分已知状态；继续执行由客户端重新核当前身份、原命令/实际 carrier 和必要的当前文件预览。该资产不扩大 `coverage.profileComplete:false`、vault 排除或原 UI 格式白名单。

[文件恢复回归](../../test/isolated/maintenance/file-recovery-intents.test.ts)覆盖原请求身份、恢复后范围及旧清单拒绝。

取舍见[原边界与独立意图资产](../../../../.agents/notes/implemented/architecture/2026-10-04-file-recovery-boundary-and-intent-assets.md)；完整客户端实施状态仍由[完整恢复设计](../../../../.agents/notes/implemented/architecture/2026-10-03-sealed-readonly-fork-sources-and-file-restore.md)和对应 owner 维护。

## 原人类答案请求的独立离线资产

[桌面回答校验](desktop-answers.ts)核对 `answer_intents` 的原始请求、身份、阶段及摘要。

每行核完整 closed scope/subject/interaction/request/phase，原 SQL PK 等于 request.commandId，原 Store 与 expectedStoreId、revision 一致，三个答案种类的准确请求字段、全记录 commandId 与 Store/Interaction/revision 唯一。实际 BLOB hex 对照 UTF8 原字节，单记录 JSON 4MiB；不设表总行数或累计字节额度。完整校验每行，既不截断已完成记录也不静默删除 unknown。完整请求 bodyDigest 与准确 interaction.answer Core requestDigest 重新计算，observationDigest/subject 仅保存既有身份元数据，不能推导 Service receipt、查询许可或首次 POST 权。

当前审批答复与 Desktop journal 使用同一闭合形状：工具审批 approve 必须保存原 `optionId`，deny 不携带选项；旧 `grant`、缺选项及额外字段即使重算摘要也拒绝。计划实施或修改答复带非空 `feedback` 时可保存 `asUserMessage: true`，跳过与空白答复拒绝该字段。DB5 与 manifest v7 保持原格式，备份和恢复逐字节保留答复、原申请身份和摘要，冷读零 HTTP。

原回答随同桌面私有库的完整副本保存。新 Store 不接管旧请求的提交资格。

[回答回归](../../test/isolated/maintenance/desktop-answers.test.ts)核对原答案、主体和摘要及公开恢复的原始字节。

## MCP 选择意图的独立离线资产

[MCP 选择申请](mcp-selection-intents.ts)使用固定 `ui/mcp-selection-intents.json` v1 语法，保留完整原始记录与授权范围，独立核验摘要和文件身份。

## MCP 连接申请的独立离线资产

[MCP 连接申请](mcp-connection-intents.ts)核对固定 `ui/mcp-connection-intents.json` v1 语法，保留原 JSON、来源、主体、摘要和阶段。新 Store 不执行原申请。

## MCP 来源决定申请的独立离线资产

[来源决定申请](mcp-source-approval-intents.ts)核对 `ui/mcp-source-approval-intents.json` v1 语法和清单的 `mcpSourceApprovalIntents` 资产项。

记录闭合完整原intent/subject/bodySha256/requestSha256/phase；intent含原Session/Workspace/full identity与准确extension.invoke/builtin.mcp.sources/mcp.source.approve/1 request，input只有mcp-64hex serverId和六字段Source readSet，各文件identity/etag/error保持。error沿string|null，无新增字段长度规则；完整request与去Store/Command的Core request分别重算SHA，Command ID全文件唯一。128条/16MiB/fatal UTF-8/private owner/mode/no-follow/single-link/held stat适用于原文件、复制候选与inspect；submitting/pending/saved/failed/cancelled/unknown都原样保留，不淘汰未知、不恢复hot prepare权。

## MCP 重连申请的独立离线资产

[重连申请](mcp-reconnection-intents.ts)核对 `ui/mcp-reconnection-intents.json` v1 语法和清单的 `mcpReconnectionIntents` 资产项。

closed document最多128条/16MiB，记录保完整原S/W/physical identity、本次reconnect request与准确前一C/R的flat targetRequest、subject、两种SHA及phase；原ref恰六字段、closed Source/static replacement与完整read-set分别验证。完整body与Core request摘要重算，unknown不淘汰；私有owner/mode、no-follow/单硬链、held实体、fatal UTF8与inner proof分别核验。

## MCP 来源条目变更申请的独立离线资产

[来源变更申请](mcp-source-mutation-intents.ts)核对 `ui/mcp-source-mutation-intents.json` v1 语法和清单的 `mcpSourceMutationIntents` 资产项。

文档闭合 `{version:1,records}`，每条完整 intent/subjectId/bodySha256/requestSha256/phase。intent 包含原 Session/Workspace/physical identity 和固定 `extension.invoke / builtin.mcp.sources / mcp.source.add|mcp.source.remove / 1` 请求；basic entry、六字段 Source read-set、移除的 serverId/raw digest 与 CLI codec 使用同一有限 grammar。完整 body 及去 Store/Command 的公开 canonical request 分别重算 SHA；全文件 Command 唯一，128 条/16MiB，unknown 不驱逐。fatal UTF-8、private owner/mode、no-follow/单硬链及 held FD 实体前后复验适用于源、候选、inspect 与 restore。

## 既有 Caller 资产中的认证申请

[caller-intents.ts](caller-intents.ts) 在 fixed-auth 语法下只接四个 `builtin.mcp.sources` Auth invoke，definitionVersion 为1，input恰serverId与完整source read-set；原五类 Caller 继续各自闭合。body/request digest、原Store/subject/Session/target与phase按原资产校验，热首次POST许可不进入备份。只在实际含Auth的同一 caller 文件时优先v13；旧manifest/v2–v12与Desktop旧请求语法即使重算外层proof也不能藏入Auth。

恢复生成新Store后保完整原bytes/IDs/subject/SHA/phase，不重标、执行或授予POST/批准/Vault权限。当前 [资产测试](../../test/isolated/maintenance/caller-intents.test.ts) 与 [CLI契约](../../../../apps/cli/test/isolated/caller-auth-contract.test.ts)验证实际A→B和HTTP前Store/subject拒绝；维护不复制owned凭据。当前协议与客户端分别由[认证active](../../../../docs/active/mcp-authentication.md)和[CLI owner](../../../../apps/cli/README.md)维护。

## Desktop 配置和模型路由

[配置校验](desktop-configurations.ts)核对 `configuration_intents` 和 `model_routes` 的闭合结构。保存查询元数据、原请求和会话模型偏好。

[桌面 caller 校验](desktop-callers.ts)重算完整请求摘要。启动及跟进请求允许当前思考档位，其他请求不接受该字段。

## Desktop MCP 请求

桌面原请求保存在 `mcp_intents`。会话插件操作和全局操作分别使用当前各自的闭合结构。

每条 state 精确为 `{version:1,sessionId,workspaceId,workspaceIdentity,subjectId,request,targetRequest,bodySha256,requestSha256,phase}`。身份为闭合 opaque ID，workspaceIdentity 与摘要为 SHA-256；phase 仅 `submitting|pending|completed|failed|cancelled|outcome_unknown`。完整 request 保留原 Store 与 Command，仅接纳十二类闭合 MCP 动作：选择、连接、目录刷新、重连、来源批准、凭据绑定、来源增加/删除及四类 Auth。bodySha256 对完整请求 canonical JSON，requestSha256 仅排除 expectedStoreId/commandId；对象递归排序，数组顺序保留。targetRequest 仅重连存在，保存先前连接或重连请求；核原 Store、Session、Server 与 carrierKey，禁止嵌套历史；先前 carrier Command 不要求等于初始 operationRef Command。

同表另接受显式全局 `{version:2,scope:user,subjectId,request,bodySha256,requestSha256,phase}`，request 恰 `{storeId,commandId,expectedReadSet,operation}`，不含 Session／Workspace。read-set 为 SHA-256，operation 使用用户 MCP 有限闭合 grammar，秘密、URL 认证参数和任意原 JSON 拒绝；body 摘要覆盖完整请求，request 摘要仅排除 storeId／commandId。两个版本按每行 16MiB 验证（无跨历史累计上限），manifest 仍按实际资产使用 v15／v16，创建／inspect／restore 保同一版本与原字节。Native v2 冷行保持已严格保存的 completed／failed／cancelled，未决行只投影 unknown；恢复不自动 GET／POST，查回必须使用原 ID。原 v1 请求与恢复规则保持，项目记录不因出现在同表而成为全局配置或取得新 authority。

[校验](desktop-mcp.ts)核对主键、精确字段、类型、枚举、摘要、重复命令和完整 UTF-8 字节。

## Profile MCP 配置资产

`mcpConfiguration`、`mcpApprovals` 和 `mcpAuthBindings` 分别对应 `mcp.json`、`mcp-approvals.json` 和 `mcp-auth-bindings.json`。清单始终保留三项元数据。

采集、inspect 与 restore 复用原 private owner／0600／no-follow／单硬链／held entity 和完整 SHA／Decimal64 bytes 守卫。raw bytes 包括 BOM、CRLF、注释、unknown、opaque refs和坏 JSONC／UTF8，维护不解析、修补或重写；实际消费时仍由配置 parser 拒绝原损坏内容。每个文件单独采集，不承诺三个文件或 Core／UI 同一原子瞬间。`configurationMayContainSensitiveContent:true` 保持，raw source 中既有 inline secrets 可能随原文备份，Vault 正文、项目 `.kite-code/mcp.json`、协调与锁均不采集。当前目录仍由恢复 journal 整体保留。

恢复生成新 Store 且替换 physical Profile，原 source／decision／credential-ref 文本和 Core Question／Command／Execution 的出处保持。现有[来源 leaf](../config/README.md#private-mcp-sources-and-approval-metadata)核当前完整 binding scope：无认证用户来源沿原信任规则可用；旧项目决定和 credential binding 在新 Store 中不匹配，必须经过当前普通 Action及真实 Question 才准入。旧决定不删除或 retag，新记录追加并保持原记录。元数据读取不查 Vault presence，不连接、不调用 Model、不恢复热 POST 权。当前 Interaction 列表仍按当前 origin Store 过滤，不能从旧 Question 留存推导它已成为当前待决卡；完整原记录保存在恢复 Core 内。

## Desktop 工作区移除请求

[桌面私库](../../../../apps/desktop/electron/private-data.ts)在初始化时创建 `workspace_removal_intents`，记录原请求及作用域。

[desktop-workspaces.ts](desktop-workspaces.ts)按准确 SQL、主键等于原 commandId、fatal UTF-8 和闭合 `request/workspaceId/subjectId/label/phase` 语法核原申请；128项／256KiB、同 Store／Workspace 一个 pending、原 UUID／Store／主体字节不可修改。它只证明完整采集和结构，不授予 POST。restore 生成新 Store，冷 Native 显示旧 unknown，原 Store不匹配时在 HTTP 前拒绝查询，不 retag、不重做。旧草稿／Caller／配置／MCP 全部原 codec 同时核对，未知表、字段或数据库格式拒绝采集。

## Desktop 扩展请求

[校验](caller-intents.ts)核对公共扩展请求的命名空间、版本、完整 scope、主体、Session target、原主键、阶段和规范摘要。

## 显式无引用附件 GC

公开 [collectProfileGarbage](gc.ts)接明确 Profile、准确 `expectedStoreId` 和可选 `gracePeriodMs`／signal，默认7天、可选1–365天。它取得与 Service／Native／backup 相同的外置稳定 profile-use 排他权；busy立即失败，不升级共享锁或强杀进程，未完成恢复／rollback journal拒绝。私有 DB/WAL副本核基线、完整性／FK 和当前 Store；副本回调及原源证明结束后，才允许以验证过的无跟随读写连接修改原 Core。

[历史清理事务](gc-history.ts)处理具有原 `removal@1`、全部成员 tombstone且超过宽限期的 Workspace，以及仍登记空间内单独删除的完整root执行组。活动 Run、planned／dispatching／running／outcome_unknown Execution或accepted／needs_review Command保留整个空间的原证据，结果以 `retainedUnsettledWorkspaces` 说明；最近空间以 `retainedRecentWorkspaces` 说明。正常 Fork沿同一 Workspace创建，整空间内的来源链可一起清理；空间外的实际关系引用及未支持的扩展 scope明确拒绝，不能破坏存活数据或扫描任意JSON猜引用。

单会话执行组同样须全部成员tombstone并过宽限，活动／未知／待核对工作保留整组。`retainedRecentSessionGroups`、`retainedUnsettledSessionGroups` 和 `retainedReferencedSessionGroups` 分别说明宽限、未结算与来源依赖留存；`purgedSessionGroups` 仅计单独清理的组，`purgedSessions` 包含空间批次与单组成员。真实Fork创建的typed来源边和闭合关系共同决定依赖：即使没有Message aliases，存活分支也保留全部祖先。依赖保留向祖先传播；全部删除且符合条件的来源链可在同一事务清理。候选集合只在连接内存的TEMP表中存在，不增加持久表／基线。任意业务JSON不形成媒体授权或清理依赖。

一个SQL事务删除 Message／parts、Context、Interaction／grant、Session扩展记录、输出与Blob授权引用，并清除保留 Command／Run／Execution中的输入、配置、结果和恢复正文。保留 Session tombstone／stop boundary、原申请ID／subject／Store／digest／receipt、运行与执行终态及去重事实；不改写 unknown，也不把受理变成停止确认。原 Workspace receipt不变，metadata另存闭合空间 `historyCollection@1` 或单组 `sessionHistoryCollection@1` 的root→时间映射；已有单组清理时间不因后来空间清理改写。准确 Session读返回可选 `historyPurgedAt`，公开 DTO与PC旧页槽位可说明正文已清理。删除通知正文时同时提高 `replay_floor` 并发布一个全局维护事件，旧游标须重新取快照；其他空间的业务历史保留。

事务开启 `secure_delete`，提交后checkpoint／VACUUM／再次truncate WAL并同步文件和目录；已清理标记也让后续显式调用重做这段物理收尾。SQL错误回滚，提交后的取消或后续文件错误不返回 collected；已提交正文清理和已完成unlink不承诺跨介质回滚。该过程清除当前Core的历史页与WAL，不擦除独立备份、系统快照或项目文件。原不可变回执中的必要小型控制信息仍保留；Desktop私有未发送草稿和原意图资产不修改。

附件扫描生成的 `blobs/<2hex>/<64hex>`、同分片内的扩展名链接和 `.publish-UUID` 临时文件。原件仍须是无链接跳转、单硬链的只读文件。扩展名链接只接受同一所有者、单链接、目标为同目录同一摘要的相对路径。完整预检通过后才允许删除，回收原件前先解除对应链接。备份按摘要只保存一份原件，恢复时根据已核对的导入记录重建名称，恢复日志对链接单独核验。清理后仍被 `blob_ref` 或 `execution_output` 引用的附件保留，包括其他空间与未结束执行的正文。ctime／mtime均过宽限、published内容全量SHA及原实体再核通过才unlink并同步父目录；temporary沿同宽限／实体规则清理。没有新候选或既有清理标记时，孤儿回收不写原Core。

[真实 GC／离线 argv 测试](../../test/isolated/maintenance/gc.test.ts)用选定SQLite3.51.3核原owner busy／Store／宽限／引用／备份／Core字节、hostile预检零SQL和文件删除、取消，以及实际Runtime完成正文和同空间Fork清理、外部关系拒绝、原回执与去重／迟到新建封锁、未知Execution原证据完整保留。测试只推进维护时钟，不改真实mtime／ctime。当前 macOS证据覆盖POSIX端口；Windows GC原对象端口已接源码、原生验收未运行，详见上节。新增实际Runtime单组测试核live Fork空历史祖先保留、最后依赖删除后同批清链、原delete receipt／控制快照／digest及其他空间登记保留、unknown组Core完整bytes不变。macOS installed Native／登记前门的实际 DB8／v17 五项常用维护、过期 GC 的安装包 Host 选择器范围见[Native owner](../../../../apps/desktop/docs/native-release.md#macos-安装版离线维护)。DB9 原代码回退的本机有限运行边界另见[Native owner](../../../../apps/desktop/docs/native-release.md#真实代码升级与冷回退)；其余恢复发布窗口与完整W19／三平台资格仍按[进度](../../../../docs/plans/unified-agent-refactor-v1-progress.md)闭合；新基线前版样本的当前适用范围归[release control](../../../../docs/active/release-control.md#sqlite-与可选能力)。

模型运行配置现由 Service 唯一读取用户根目录 `~/.kite-code/kite-code.jsonc`，不属于 Profile 备份资产。这里保留的 `config.jsonc` 采集/恢复仅用于原 Profile 资产与已有清单兼容，不被当前 Service 解析；恢复 Profile 不覆盖或迁移全局用户文件，也不授予凭据。决定见[单用户配置 Note](../../../../.agents/notes/implemented/architecture/2026-10-15-single-user-configuration.md)。

## Desktop 定时任务

任务和冻结快照使用相同的调度语法及思考档位约束。权限模式必须明确，终态必须保存结算标记。

独立工作树只允许有项目的任务。可选分支必须为有效的本地短分支名。固定时区若存在必须等于任务时区。无项目的运行使用 `projectless-shared`。

[定时任务校验](desktop-schedules.ts)检查 `scheduled_tasks` 和 `scheduled_task_runs`，只有暂停的任务可以缺少模型 ID。运行快照始终要求有效模型 ID。

备份和恢复保留原任务 Store 与 Command／Session 身份，不改写为新授权；Native 在新Store拒绝自动和手动执行旧任务。恢复后用户可明确编辑保存任务到当前Store，旧运行结果仍留原身份、只供历史阅读，不阻止新绑定运行。维护仍以原字节容量检查备份；超容量旧历史需先由用户明确清理已结算任务，不能借只读展示兼容性发表超限备份。DB10不新增 Core schema，Core按当前完整迁移链校验。[真实Node DB10备份恢复测试](../../test/isolated/maintenance/desktop-schedules-profile.test.ts)核原文件字节保持、manifest19 inspect、实际新Store恢复、冷读快照及零Service请求，并核完整迁移checksum、原恢复证书与执行来源不重绑、新Store拒绝旧Run接续；[闭合manifest测试](../../test/isolated/maintenance/desktop-schedules.test.ts)覆盖改标签拒绝及严格行格式。

## Desktop DB15 与 manifest v21

只接受 DB15，校验完整表和索引定义、数据库摘要及业务行。当前备份统一使用 v21。

[采集](assets.ts)在 Profile 排他锁内复制数据库及其 WAL，复核原文件身份和摘要。只对副本结算 WAL，保留 caller 原行顺序。[独立验证](desktop-private.ts)核对输入队列、已读轮次、工作树启动记录、冻结附件分块和引用位置。

恢复保留私有库及附件、原 Store、Session、队列阶段和草稿修订，随 Core 与已登记工作文件一起在恢复事务内切换。新 Store 建立自身执行权限。

[维护回归](../../test/isolated/maintenance/desktop-private.test.ts)覆盖 DB15 与 WAL、备份恢复、损坏拒绝以及 DB10 至 DB14 的原文件保留。

## 会话核实 checkpoint 的维护

当前 baseline 的 `session_reconciliation` 是同 Store 原执行组接续的私有边界，备份保留；恢复为新 Store 时清除全部行，原 Session／Command／结果出处保留，旧 checkpoint 不成为新授权。历史 major 1 旧结构的 0001／0002／0003 迁移链不再接纳或升级。GC 随实际回收 root 删除其 checkpoint，不扩大其他组范围；原 secure_delete／VACUUM／WAL 清理继续覆盖私有内容。安全导出固定白名单不含该表。[恢复](../../test/isolated/maintenance/restore.test.ts)、[GC](../../test/isolated/maintenance/gc.test.ts)、[备份](../../test/isolated/maintenance/backup.test.ts)与[格式核验](../../test/isolated/recovery/run-resume-audit-migration.test.ts)核各自边界，完整语义归[状态 owner](../storage/sqlite/run-resume.README.md#会话恢复时的状态核实)。
