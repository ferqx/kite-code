# 持久化与恢复

[机制地图](../agent-mechanisms.md) · [设计取舍](decisions.md#上下文与恢复) · [精简判断](simplification.md#持久化与恢复)

记住三个问题即可。**已经提交了什么？现在谁能写？下一步有没有可能重复产生效果？** 分别查业务记录、根会话执行权、每次调用的派发与结果证据。界面最后显示的一条消息只能回答其中一部分。

例如模型同时提出 A、B 两次调用。A 等待审批，B 已成功，随后进程退出。重开历史可以展示两者。核实失主时要保存原边界。若原轮仍可接续，就接回 A 的原审批并承接 B 的结果。若 B 只有派发记录，恢复方不能假定它尚未执行，也不能照原批次再发一次。[产品约定](../../handbook/features/recovery.md) · [并行接续测试](../../../packages/agent/test/isolated/recovery/parallel-resume-runtime.test.ts)

**从中断位置定位。** 先区分[客户端重连与服务接管](#从重开会话到接回原轮)，再看[单个调用的结果](#逐个调用决定下一步)。父轮已完成也要查[仍在运行的独立子轮](#父轮结束后仍有独立子轮)。

## 一轮请求留下什么

| 想查的事实 | 从哪里读 | 为什么单独保留 |
| --- | --- | --- |
| 用户请求是否被接纳、哪一轮在执行 | [Store](../../../packages/agent/src/storage/README.md) 的 Command、Run、Session | 命令回执可查回。一次接续有自己的命令，仍指向原 Run |
| 哪一步做过什么 | Execution、审批与答案、Message、需要外部生命周期管理的 Job | 一轮可有多次尝试。消息可先显示部分内容，工具也可乱序完成 |
| 重连后从哪儿继续读 | [提交事件](../../../packages/agent/src/storage/sqlite/operations/core.ts)的 `change_event` 游标 | 与业务变更同事务提交。订阅端推进读取位置，不能据此授予执行权 |
| 事发当时能证明什么 | [会话日志](../../../packages/agent/src/storage/sqlite/session-logs.ts)的有限元数据、[轨迹](../../../packages/agent/src/storage/sqlite/trajectory-facts.ts)的关联事实和证据 | 详细模式在原事务封存。事后业务行可能已变，缺失的历史证据不能拿今天的状态补齐 |
| 输入、输出和附件正文在哪里 | [Artifact](../../../packages/agent/src/artifacts.ts) 的不可变内容与[引用登记](../../../packages/agent/src/storage/sqlite/artifact-operations.ts) | 先封存字节，再用短事务登记作用域和发布事实。相同内容可共享存储，能否读取仍取决于引用归属。私有模型正文不开放为普通下载 |

**日用桌面和评测的写入量不同。** [配套服务](../../../apps/service/src/process-service.ts)在[正式日用目录](../../../apps/service/src/evaluation-profile.ts)同时启用 `compactDesktopHistory` 与 `leanHistory`，后者优先。新事件保留有序通知，跳过详细轨迹和日志采集。开发或隔离评测可以保存详细历史。存储说明中的紧凑详细格式仍有读取用途，不能按它估算每次日用写入。[统一读取](../../../packages/agent/src/storage/sqlite/trajectory-reader.ts)保留旧证据，证据不够时返回 `history_unavailable`。

用固定模型跑一次“提出只读工具 → 得到结果 → 回答”，在两个空库各执行一次。两边都是 1 个完成的 Run、3 条成功的 Execution、4 条消息和 21 条变更事件。详细库有 9 条 `trajectory_evidence`，精简库为 0。两边 `recorded_event` 视图都能读到 21 条。这个样例说明**事件可读与详细证据齐全是两件事**，行数随工作负载变化。[历史模式对照测试](../../../packages/agent/test/isolated/storage/evaluation-history.test.ts)

## 几种容易混淆的检查点

| 名称 | 恢复时回答的问题 |
| --- | --- |
| [模型输出进度](../../../packages/agent/src/model-output/README.md) | 原 Execution 已经保存了多少输出？可展示前缀，不能用残缺参数调用工具 |
| [上下文来源记录](../../../packages/agent/src/source-request-journal.ts) | 下一次模型请求可以沿用哪些材料？增量记录只在压缩结果提交后切换窗口 |
| [失主核实记录](../../../packages/agent/src/storage/sqlite/session-reconciliation.ts) | 哪一代主子执行已经按中断结算？`session_reconciliation` 保存结算前的恢复边界，避免按结算后的取消状态猜测原现场 |
| [Run 接续检查点](../../../packages/agent/src/storage/sqlite/run-resume-operations.ts) | 原组的哪些操作可以继续？从业务行和适用的原边界计算，绑定摘要供最终接管核对。增量审计记录帮助核对已检查的历史 |
| [文件检查点](../../../packages/agent/src/business/file-checkpoints/README.md) | 哪次文件变更有前像和发布证据？恢复文件是独立操作，有自己的请求和结果 |
| [备份与还原](../../../packages/agent/test/isolated/maintenance/restore.test.ts) | 整个 Store 如何恢复到备份版本？不能据此撤销外部服务或文件系统已经发生的效果 |

## 从重开会话到接回原轮

| 触发 | 实际动作 |
| --- | --- |
| 历史 GET、订阅、只读 Web、TUI 观察流重连 | 读取或重建视图。调用方丢了受理回执时，先用原请求身份查回 |
| Native 重选或恢复连接、TUI 明确选中、CLI 继续已有会话、新输入准入 | `reconcileSession` 核实整个根会话组。原持有者仍在时不抢占。确认失主后结算并保存原边界，也可能推进已接纳的待处理输入 |
| [桌面配套服务启动](../../../packages/agent/src/runtime/recovery.ts) | 按根会话核实[仍有活动轮的执行组](#父轮结束后仍有独立子轮)。锁仍忙时等待，接续只针对本次看到的原根 Run。有待处理输入时优先走其准入路径 |
| [显式中止遗留工作](../../../packages/agent/src/storage/sqlite/recovery-operations.ts) | `session.recover` 按证据结束旧工作，补齐可证明的历史，放弃原接续边界 |
| [接续原轮](../../../packages/agent/src/runtime/resume.ts) | `run.resume` 保留原 Run、调用身份和已确认结果。重新装配配置，准备原审批和未完成工作，最终事务通过后才接管 |
| 正常发送新任务 | [命令准入](../../../packages/agent/src/runtime/commands.ts)核实旧组、承接可证明的历史，再开始新轮。仅改标题保留接续机会。成功 Rewind 切换历史选择时结束旧接续资格，未知效果仍会阻止回退 |

**为什么已经检查过还要再查？** [根会话的 OS 锁](../../../packages/agent/src/sqlite.ts)约束进程间排他持有，SQLite 的 owner 和 generation 约束哪一代请求仍可写。释放时先撤销数据库写入资格，原生解锁失败也不能让旧代复活。状态核实先读已有回执和候选，有遗留工作才尝试取得原锁并核对身份。接续还要跨越异步准备期，期间可能有取消、其他命令或记录变化。准备租约和最终事务各自有作用，最终仍需比较原组、代次和检查点。[释放失败测试](../../../packages/agent/test/isolated/storage/session-owner-release.test.ts) · [接管期间变化](../../../packages/agent/test/isolated/recovery/run-resume-audit.test.ts)

## 逐个调用决定下一步

| 最后可以核实的事实 | 允许的后续动作 |
| --- | --- |
| 模型请求已封存、未派发 | 来源一致时可沿用。仅允许重组的项目指令或同源技能内容变化时，证明无派生效果后取消旧尝试，在原轮登记后继请求 |
| 普通模型请求已尝试但中断 | [核对没有派生 Tool 或 Job](../../../packages/agent/src/storage/sqlite/recovery-audit-validation.ts)后保留原片段，建立有重试关系的新尝试。原生联网搜索、[图片生成](../../../packages/agent/src/execution/image-window-recovery.ts)另核效果 |
| 模型已完成，工具尚未派发 | 沿用完整响应、调用标识和输入。等待审批的操作接回原申请并复核当前条件。已拒绝或取消的操作不重新提请 |
| 工具结果已保存 | 承接原结果。文件发布后中断须查[原发布证据](../../../packages/agent/test/isolated/recovery/files-publish-crash.test.ts)，不能只比较现在的文件内容 |
| 工具仍在运行或已派发 | 仅在原记录封存了匹配版本的恢复能力且当前实现支持时接回原执行。无法证明结果就保留 `outcome_unknown`，不自动重做 |
| 外部 Job 需要核实 | [显式对账](../../../packages/agent/test/isolated/recovery/job-reconcile-runtime.test.ts)查询原目标，另存证据，保留原未知结果。普通 [Shell Job](../../../packages/agent/src/jobs/README.md)没有通用冷对账能力 |

**同一 Tool 的接续资格只在本次检查内复用。** [Store 检查恢复边界](../../../packages/agent/src/storage/sqlite/run-resume-operations.ts)时，先筛选派发中或运行中且未请求取消的 Tool，再用已解码的原 Run 配置匹配工具 ID、定义版本和非空恢复版本。同一行的结论同时用于拒绝不合格操作和选入可接续记录。尚未派发的计划、已完成的回执与效果未知的调用仍分别处理。

准备和接管之间可能发生取消或记录变化。[Runtime](../../../packages/agent/src/runtime/recovery.ts)仍核对原模型调用和输入，[实际派发](../../../packages/agent/src/execution/dispatch/tool.ts)仍核对当前实现的恢复回调、版本和执行权。不能将这次资格判断跨事务缓存。[版本与取消回归](../../../packages/agent/test/isolated/recovery/run-resume-store.test.ts) · [执行组中断回归](../../../packages/agent/test/isolated/recovery/run-resume-group-runtime.test.ts)

## 恢复时如何还原原工具清单

**当时选了什么，查原 Run。现在能否使用，查当前策略。** [Runtime 的工具清单](../../../packages/agent/src/runtime/capabilities.ts)记录了实际选入的工具 ID、所属扩展和版本。[工作区能力快照](../../../apps/service/src/assembly.ts)记录装配时的工作区能力，范围不含宿主另行注册的本地 MCP 结果读取工具。两者不能互相替代。

1. **原轮接续或重选模型。** [Service](../../../apps/service/src/configuration/create-configuration.ts)从原 Run 取清单，恢复子任务时取原委派载体封存的清单。活动轮重选模型使用活动 Run 自己的配置。[装配入口](../../../apps/service/src/configuration/create-run-binding.ts)只在原清单有同一 ID、扩展和版本且当前仍允许时，自动选回 `mcp.result.read`。空闲子轮收到新委派时按新任务装配。[完整配置比较](../../../packages/agent/src/runtime/resume.ts)和[原制品归属检查](../../../packages/agent/src/mcp/result-delivery.ts)仍然生效。读本地结果不要求恢复旧连接。
2. **网页审批遇到目录不可用。** 首轮就缺目录时，按原来可用的工具清单接续。首轮有目录、重启前才丢失时，仅为原网页审批装配所需网页工具。两种场景都要认回原调用，批准后只派发一次。查看审批卡不能推断下一次模型请求的完整工具清单。[配套服务回归](../../../apps/service/test/isolated/web-approval-recovery.test.ts)
3. **已修复的差异。** `c79ada12a` 误用工作区快照判断本地读取工具，导致[六个冷接续场景](../../../apps/service/test/isolated/run-resume.test.ts)报 `run_configuration_mismatch`，首轮无目录的网页审批也未接回。现在直接使用已保存的原清单，无需改写旧记录。[装配对照](../../../apps/service/test/isolated/mcp-source-default-configuration.test.ts)覆盖原工具缺失、同名异主、版本变化和项目禁用。

## 旧输入记录在哪里被拒绝

[读取恢复来源](../../../packages/agent/src/runtime/recovery.ts)时，内联记录与外置正文都必须先通过[模型请求身份校验](../../../packages/agent/src/model-request-identity.ts)。只要存在 `humanInputInterpretation` 字段，即使值为 `null`，读取也会返回 `resume_checkpoint_unavailable`。准备检查点时无需再判断同一字段。[原轮接续测试](../../../packages/agent/test/isolated/recovery/run-resume-runtime.test.ts)先核对带旧字段的副本，再接续未经改动的原请求。

[接续入口](../../../packages/agent/src/runtime/resume.ts)对已退役的输入处理命令和 Run 仍返回 `input_processing_removed`。[派发](../../../packages/agent/src/storage/sqlite/human-work-control.ts)和[历史投影](../../../packages/agent/src/storage/sqlite/trajectory-message.ts)独立读取原记录，保留各自的检查。旧解释字段与续作格式是两件事，没有 Artifact 端口的[宿主](../../../packages/agent/src/runtime/execute-run.ts)仍会写入续作 v2。

## 父轮结束后仍有独立子轮

父轮可以先正常结束，独立子轮继续工作。桌面配套服务启动时，**组内还有活动轮就要核实，只有符合原条件的根轮才能自动接续**。无需先选中会话或发送新消息。

- [启动查询](../../../packages/agent/src/storage/sqlite/operations/dispatch.ts)按原根会话去重、分页。子轮只标记组内仍有工作，不能占用根轮的接续 ID。多个子轮也只返回一个根候选。[分页与身份回归](../../../packages/agent/test/isolated/storage/startup-worktree.test.ts)
- [启动调度](../../../packages/agent/src/runtime/recovery.ts)在旧进程持锁时等待。首次只见父轮时，等待期间可能新启动独立子轮。同代的父轮即使已结束，释放锁后也要先核实整组，再判断原父轮能否接续。沿用[整组核实](../../../packages/agent/src/storage/sqlite/session-reconciliation.ts)。如果父轮已完成，没有根轮可接续，父轮保持完成。旧代次的子轮标记不能用于核实换代后的新工作。
- [真实强杀回归](../../../packages/agent/test/isolated/recovery/run-resume-group-runtime.test.ts)覆盖强杀后再启动、先启动等待锁再强杀，以及等待中才启动子轮、父轮先完成再强杀。修复前扫描结束后子轮仍为运行中。修复后原子轮记为 `interrupted / owner_lost`，保留已落盘的回复片段和成功工具结果。无法确认结果的子任务载体保留 `outcome_unknown`，再次启动不重做效果。

## 核实历史与接管执行权

**工作树切换中断。** 已派发的单次 `git.worktree` use 或 exit 经[核实未发布](../../../packages/agent/src/storage/sqlite/recovery-outcome.ts)后，旧执行根继续生效。[显式中断](../../../packages/agent/src/storage/sqlite/recovery-operations.ts)立即配对原调用。[重开](../../../packages/agent/src/storage/sqlite/reconciliation-admission.ts)先记取消，接纳新输入时再配对。原始历史只保存一条取消回执，不完整的调用组仍退出后续模型选区，只留下中断摘要。创建和删除的未知效果不套用此规则。[准备前后与重复提交回归](../../../packages/agent/test/isolated/storage/session-execution-root.test.ts)

| 范围 | 已经共享的工作 | 仍须独立核验 |
| --- | --- | --- |
| 已合并候选读取 | [新输入](../../../packages/agent/src/runtime/commands.ts)与[显式中止](../../../packages/agent/src/runtime/recovery.ts)各自在一次 [SQLite 读取](../../../packages/agent/src/storage/sqlite/recovery-history.ts)内还原边界并返回工具历史和停止的模型批次。两种入口的候选范围不同。同次合并观察中，工具历史和停止批次指向同一会话的同一模型执行时，共用已核验的完整输出，仍分别核对调用与批次证明 | [回归](../../../packages/agent/test/isolated/recovery/history-followup-runtime.test.ts)覆盖一次读取及旧 Store 分读。单 Run 停止仍单查。保留原始模型输出验证、写事务[复核与未知效果不重放](../../../packages/agent/test/isolated/recovery/run-resume-store.test.ts) |
| 保留最终效果检查 | [接管事务](../../../packages/agent/src/storage/sqlite/run-resume-operations.ts)命中准备阶段的已验证快照时，`originalScope` 跳过执行行扫描。此时关闭旧模型前的 [效果检查](../../../packages/agent/src/storage/sqlite/recovery-audit-validation.ts)是该事务写入前唯一一次。其他连接写入使快照失效时，才会在重扫期间多查一次 | 重扫与接管之间可能清理遗留工作。不能沿用准备阶段的判断。[故障注入回归](../../../packages/agent/test/isolated/recovery/run-resume-audit.test.ts)在准备期间加入关联效果，提交必须拒绝，保留原模型与未完成命令。写入后的审计不能替代这次检查 |
| 已减少历史加载 | [CLI](../../../apps/cli/host/index.ts)继续已有会话与 [TUI](../../../apps/cli/host/tui.tsx)明确选中时请求[轻量核实](../../../packages/client/src/client/permissions-and-recovery.ts)。有 `session_state` 时前后读状态，子会话另核根身份。旧服务回退到 View，SDK 默认不变 | [TUI](../../../apps/cli/host/tui-session.ts)用不带正文的 View 获取当前会话执行记录和水位，消息按页读取。子面板仍需内嵌消息。保留核实后刷新、分页出错、游标过期重建及[原命令回执查回](../../../apps/cli/test/isolated/tui-recovery-host.test.ts) |

**正文损坏。** [正文损坏用例](../../../packages/agent/test/isolated/model-body/model-body.test.ts)区分了工具抛错与成功发布后读取失败，后者不能抹掉已发生的成功。
