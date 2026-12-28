# Agent Note: Worktree 持久默认目录与普通 Shell 路径政策

Status: implemented

## Problem

工作树只要求显式路径时，Agent 容易选择系统临时目录，关机或系统清理会丢失唯一工作副本。默认用户目录又与此前 Shell 对整个用户配置／Profile 根的遮挡冲突。用户确认默认使用 ~/.kite-code/worktrees，并移除普通 Shell 附加路径保护，仅保留非常危险系统级命令兜底；之后明确创建只走 git_worktree 的要求通过模型提示词表达。

## Decision

create 可省略 path，可信 Host 从 homedir() 捕获默认根，按来源／Session／key 稳定派生最终目标；显式路径优先，remove 保持准确路径必填。原意图不回填，resolvedTarget 单独首次冻结；授权从原 Run 的配置核根和路径，包含直接 child 的配置包装。同 key 先查原记录及 ref，默认设置变化不重发。默认父目录只在原获批 mutation Job 中逐级创建，首个 mkdir 后即保存副作用；失败保留原现场。临时目录与真实路径别名在 Tool 和 worker 复核，历史回执／既有临时树的安全删除仍可读取。

普通 Service 不再自动注入 Profile、配置、认证、Browser、controlBase 和整运行目录的路径遮挡，风险材料读取也不按这些位置额外拒绝。已有批准范围、系统危险命令兜底、执行资产身份、Linux 原生启动必要的准确 binary RO、进程监管、取消和 unknown 保持。自定义宿主显式权限和 confined 合同没有由普通默认行为变更覆盖；Files／Native 文件保护不变。

2026-12-18 更新：为允许同一会话跨工作树执行，原先只用 git_worktree 创建的指导已取消。需要自动进入时用专用工具；保留执行根时可经普通 Shell 创建持久工作树，核实后逐次传 workdir 和绝对文件路径。调用方需持续指定目标，外部文件不进入原工作区检查点。原持久路径要求和审批边界保留，禁止绕过拒绝或重复未知操作。不新增 Shell AST 命令拒绝或宣称能拦截任意程序间接调用。当前完整规则归[Worktree owner](../../../../packages/agent/src/tools/git-worktree/README.md)、[Shell owner](../../../../packages/agent/src/tools/shell.README.md)、[Jobs owner](../../../../packages/agent/src/jobs/README.md)和[工具手册](../../../../docs/handbook/features/tools-and-approvals.md)。

2026-12-28 更新，macOS 沙箱的普通 Shell 现在可为单次外部工作树创建申请准确目标。实际并发复测中，Agent 用 `git worktree add` 在原项目同级创建，命令获准之后仍被系统拒绝。用户确认把决定放在权限层。仅对能静态核实且由宿主固定重建的命令授予这一范围，审批和派发核对同一来源、提交、路径和父目录身份。创建后继续保留原执行根。此项增量不更改[可信项目的受管创建](../architecture/2026-12-17-project-shell-trust.md)和原有 Full 权限。详见[权限边界](../../../../docs/active/authorization.md)。

后续实测中，同一任务已经获批并创建检出，Agent 在新目录检查文件和 Git 状态却按原目录判为越界。独立审核器只看到要求等待批准的用户输入，因而再次阻止检查。宿主现在核对已派发的准确审批和检出身份，仅在同一任务中对能完整验证的只读操作使用新目录。这样保留每次写入的独立决策，避免把批准当成通用用户授权转述给模型。缺少可核实的历史记录时仍按原权限处理。见[创建和只读检查回归](../../../../apps/service/test/isolated/shell-worktree-create.test.ts)。

该决定部分调整[原 Worktree 决定](2026-11-06-git-worktree-tool.md)的显式创建路径边界，并补充[业务批准与通知决定](2026-11-06-worktree-business-authorization-and-notification.md)的默认目标证明。原重叠拒绝、删除保护、业务批准复用、消息、原 owner 恢复及平台资格继续适用；工具与协议版本没有升级。

## Alternatives considered

- 在工具检索说明中引导模型优先切换受管工作树可以让一轮实验完成，但合法的同级路径仍会在派发后失败，且用户要求保留 Shell 创建语义。已撤去这段附加引导。
- 给整段脚本或父目录授予写入范围会使其他项目暴露于本次批准。改为保留命令展示，仅给一次 Job 的固定创建过程增加指定新目录。
- 保留仅显式路径：不能提供一致持久落点，用户已要求默认目录。
- 默认根绕到另一用户目录：能避开旧保护，却不符合用户指定位置；按已确认政策移除普通 Shell 自动遮挡。
- 按新 Execution 或时间分配路径：同 key 重放或配置变化会生成新副本，无法保持原已接纳意图，未采用。
- 在 prepare 或 Host 配置阶段预建根：会在原 mutation 批准和监督之外产生副作用，未采用。
- 以 AST 拦截所有 Shell 间接创建：现有分析不能追踪任意 Python／Node 程序；用户明确选择提示词路线，没有新增这种限制。
- 移除所有沙箱与运行证明：用户调整的是普通附加路径政策，未取消已批准范围或原监管／恢复合同，不采用。

## Consequences

普通 Shell 在现有已批范围内可以访问以前被遮挡的配置和 Profile，文件工具仍保自己的保护。[可信项目授权](../architecture/2026-12-17-project-shell-trust.md)已为 macOS 的受管创建增加精确授权，显式外部目标仍需原权限；默认选择不自动扩为 full_access。目录创建失败可能留下父目录，不能递归清理；通知与原回执不因默认路径产生额外 authority。

验证归[Worktree 回归](../../../../packages/agent/test/isolated/tools/git-worktree/README.md)、[Service](../../../../apps/service/README.md)和[真实模型入口](../../../../tests/e2e/live/model/README.md)。Bun 会缓存启动 HOME，测试必须在子进程启动时隔离，并在任何 Git 变更前核对 homedir；运行中修改环境不构成隔离证明。所有 live case 均使用启动隔离；在源码 Git 摘要、合成仓库和 Provider 之前，沿原受管 Shell 运行独立只读预检并核完整关闭，避免监管不可用时先产生 Git 变更。预检与收证取消不授予继续执行权，业务和关闭错误分别保留；这只是隔离测试夹具，不新增产品 Runtime、Job 类型或审批。历史中断或缺失原终态保持 unknown，不因新样本通过改写。
