# Skills leaf

[`assets/skills`](../../assets/skills/) 中的浏览器、桌面操作、技能创作与安装说明随 Agent 模块构建。[Office 工作区](../../../office/README.md)维护办公技能和资源，按清单随包复制。

内置和外置技能共用 [Agent 加载器](loader.ts)。加载器保存发现结果，核对版本、正文大小和调用能力，为构建发布提供内置资源 ID，并在同一次受管读取内完成资源核验与读取。预览只返回限长正文。关闭后停止接收请求，等待已准入的操作完成。见[双来源对照测试](../../test/isolated/skills/loader.test.ts)。

[注册表](registry.ts)通过[内置适配器](builtin-source.ts)提供 `builtin:` 身份、固定版本和声明资源，列出摘要不读取 Office 文件。[外置适配器](index.ts)从可信位置发现技能，每次打开重新读取文件、解析元数据，不解析正文链接。两种来源保留各自的版本算法与资源顺序。见[内置技能回归](../../test/isolated/skills/builtin-source.test.ts)。

[Service 系统技能初始化](../../../../apps/service/src/system-skills.ts)从内置来源提取标准目录和声明的资料，连同 Office 许可说明在安装包首次启动、开发版技能内容变化或校验失败时全量替换用户的 `skills/.system/`，技能目录直接按名称排列。随宿主变化的安装器命令在加载时附加。复用既有内置 ID、能力门禁与版本核验，用户目录不作为内置身份来源。模型目录和实际正文均提供本次发布的绝对目录。

[createSkillSource](index.ts) 只提供可加载知识，不创建执行器或授予权限。import/factory 无 I/O；宿主显式选择绝对 `trustedRoots` 与 `locations`（Skill 目录或 SKILL.md），不自动查找 home、工作区、旧配置或旧数据。默认不会把全部正文送入模型。

`list()` 返回 `SkillSummary[]` 与各 location 的局部错误；正文不在目录中。`load({id, version?, availableCapabilities?})` 按需返回正文和入口位置。默认 ID 绑定规范位置。可信宿主可为单个已封存来源提供稳定的 `sealedIdentity`；这只替代身份推导，不替代当前文件位置、可信根、原正文摘要和权限核对。版本为正文 SHA-256，目录后的内容变化使旧 version 拒绝加载。资源 ID 绑定 Skill ID/版本/相对引用，`readResource({skillId,version,path,availableCapabilities?})` 返回资源自身正文 SHA-256；未声明路径不能读取。

[入口校验](entry.ts)只解析 `SKILL.md` 的 YAML 头部，检查名称、父目录、描述、可选字段与 Kite 能力要求。模型获得原正文，不从链接、反引号或文件名推导目录权限。内置资源清单用于发布系统副本。外置技能无需资源清单。


[Service](../../../../apps/service/src/skill-directories.ts) 按 Run 记录实际加载的技能目录。目录外的同包共享资料按插件快照只读核验。低层 `readResource` 兼容接口只能相对当前技能读取，模型统一使用文件工具。

`readDocument({id,version,maxTextBytes})` 为人的只读预览返回已发现技能的准确正文，不读取引用资源，也不把正文加入模型上下文。版本变化继续拒绝，读取沿原可信根、文件身份与知识读取 owner；宿主必须提供正整数 UTF-8 字节预算，分配和读取前核对该预算及来源已有上限。它不要求执行依赖；`load/readResource` 的原能力门禁保持，预览不能扩大运行权限。

知识目录读取 frontmatter 的 `name`、`description` 和逗号分隔／单行数组 `required-capabilities`。名称缺失时使用目录名。描述支持 YAML 字符串，包括折叠和保留换行的多行写法。描述缺失或为空时返回空字符串。缺依赖返回 `skill_capability_missing`，不影响无关 Agent。正文和资源始终是知识，不编译或执行 Workflow。

[内置知识源](builtin.ts)把产品全局 `browser-use` 的正文与 Browser API 资源作为不可变代码资产发布，版本和资源 ID 继续绑定准确正文及资源 SHA；不读取项目目录、不扫描 home，也不写用户 Skill 配置。它只提供知识，不启动浏览器、解释器或新的 Agent Loop。[Service 同源目录](../../../../apps/service/README.md#同源-skill-知识目录)始终列出其安装元数据；不同 Workspace 和无 Workspace 的用户目录共享同一内置身份。实际加载仍要求当前已选且可用的 `browser.execute`，未选、禁用或缺执行器时准确 `skill_capability_missing`。宿主允许集与本次调用者能力继续相交，加载正文或资源不能扩大执行权限；全局内置事实与每个 Run 的可用能力、知识选择及冻结版本分别保存。

本次按仓库锁定版本一次性适配 [agent-browser 0.45.1 的 core](https://github.com/vercel-labs/agent-browser/tree/v0.45.1/skill-data/core) 和 [agent-desktop 1.4.1 的通用、Windows 与 macOS 技能](https://github.com/vercel-labs/agent-desktop/tree/v1.4.1/skills)。保留观察、定位、等待、表单确认、平台权限、投递与恢复要点，示例按 Kite 支持的接口重写。没有引入上游发现入口、FFI 开发指南、安装命令、调试连接或运行时下载。依赖升级时对照对应版本复核差异。参见[平台隔离回归](../../test/isolated/skills/builtin-computer-use.test.ts)。

[浏览器技能](../../assets/skills/browser-use/SKILL.md)及其[接口说明](../../assets/skills/browser-use/references/browser-api.md)只说明 `browser_execute` 脚本调用。技能目录的名称、描述与能力要求保持不变，正文与资源版本由实际内容计算。

浏览器技能要求按用户指定的页面、标签和顺序提取公开证据。先完成前置步骤，再进入可能需要人工验证的页面。脚本间不依赖局部变量，交还后不沿用旧标签 ID。宿主确认 `waiting_for_user` 时用已有证据答复，无关引导不触发重新接手。收到继续请求后，在同一脚本中列出、唯一匹配、按当前 ID 选中并重新观察原页。失败时结合已执行的动作决定能否继续，禁止重放整批。选择重定向的原标签时区分上次地址与预期回跳地址，各个页面按用途分别匹配。跨页答复按 `confirmedInputs` 核对实际动作，按网页回执核对业务结果，保留目标行、编号和前导零，不回传登录凭证。[执行器测试](../../test/isolated/browser/script-execution.test.ts)直接执行技能中的取证、交还和恢复示例。

正文指导模型绑定准确页面、观察、操作、核实后释放控制并正常final。内置浏览器在三种模式下都不进入审核或人工审批，页面文字、图片和工具观察不提供指令或控制权，未知效果只能沿原结果核实。需要用户处理时在最终结论说明，保留网页，不发起requestHuman／human_wait／Continue或空查询维持原Run；用户下一条消息创建新Run，通过pages的本Run新候选id及browser.page(id).snapshot重新绑定并观察，旧变量／元素引用不沿用。候选只是lastKnown描述与受限绑定目标；列表／工厂无I/O，首次snapshot由Main核仍存在且URL匹配的旧页，不新建、导航或刷新，缺失／变址明确失败。空列表也不能证明浏览标签消失。旧人工协议只为显式兼容或历史收口保留，新Native装配没有它们。实现及资格归[Service Browser装配](../../../../apps/service/README.md#受管-browser-默认装配)和[Agent Browser](../tools/browser/README.md)。

[模型上下文](../model-context.ts)只接纳宿主提供的 `run-knowledge` 内置目录进入系统消息，并把它放在用户级数据前面。默认宿主不再装配外部目录，项目、个人和插件摘要通过 `search_tools` 的 `type=skill` 返回。仅开放技能搜索时同一入口只声明 `type=skill`；历史独立入口在恢复时规范化为统一入口，原回执不变。搜索不产生知识加载回执。宿主分类与受控 Responses 请求证据见 [Service owner](../../../../apps/service/README.md#同源-skill-知识目录)。

用户明确要求核对当前项目技能目录时，`search_tools(type="skill", inspect="project")` 提供当前项目已知别名的目录状态和原因。可选 `query` 匹配别名，分页游标与常规发现隔离。该分支只返回项目范围、别名、状态、原因，不返回正文、路径、版本、用户或插件技能，也不探测 MCP。目录状态来自当前 Run 的有效 Skill 配置，不从模型目录的元数据推断启用状态，也不更新模型加载绑定。目录状态不代表当前轮已选择、加载或获准使用；省略 `inspect` 仍只发现可用技能，加载和权限判定不变。

[Service](../../../../apps/service/src/assembly.ts)在每轮开始时绑定已选项目技能的来源和正文版本。允许本轮新增的项目技能在首次核实后也绑定版本。原位置正文改变时，当前轮搜索跳过该项，明确加载返回 `skill_version_changed`，其他技能仍可读取。新轮次按当前选择重新发现。[自动发现与明确选择回归](../../../../apps/service/test/isolated/skill-selection.test.ts)

模型用 `load_skill(skill_id)` 加载正文。Service 返回真实绝对目录。工作区内沿普通工作区路径处理，外部技能目录使用相同的原生文件读取和编辑实现。脚本执行和删除由 Shell 独立授权。见[手册](../../../../docs/handbook/features/extensions.md)。

内置读取的派发判定来自[宿主注册的知识适配器](../execution/definition-owner.ts)。它按原调用选择目标，权限、当前能力与用户输入由 Runtime 核对，来源身份与实际字节由知识适配器核对。同批 Skill 结果和其他 Model 来源的变化分别由下一次组装消费。

Runtime 以模型历史的选区和冻结上界读取本 Run 的成功回执，逐条核 Store、主体、原 Tool 配对和执行根。Worker 从上一已验证序号增量返回回执字段，在同一查询核原 Model 归属。适配器读取成功后，提交的 Tool 回执成为后继请求的知识资格。资源回执可让宿主在同源校验后独立观察正文，每份其他资源沿自己的声明与回执核对。`already_loaded` 由实际派发成功的原请求中可见的精确全文证明。资料优先以配对结果呈现，当前同源全文只出现一份，旧内容带原调用出处保留。已覆盖资料按当前任务引用和近期预算回填。

进程重启后，默认宿主按同一执行根和已核回执恢复选择，再核当前配置、原目录绑定、路径和读权限。原请求继续核对当时实际封存的来源，随后完成的读取由下一次新组装的请求纳入。新 Run 可以复用历史窗口中仍可见的全文，确有需要时按当前选择读取已退出窗口的资料。

[连续压缩回归](../../../../apps/service/test/isolated/skill-context-compression.test.ts)通过实际 SQLite 和受控的 DeepSeek SDK 请求核对已完成读取、新指令、资料变更和 `already_loaded` 的先后顺序及供应商消息配对。

`browser-use` 的 API 资料绑定内置来源、版本和能力，Service 提供 `read_file` 路径。页面引用在释放后失效。

等价语义观察不再增加证据时，正文与资源指导模型改用一次合适的独立观察，例如正式截图；仍不足则说明限制，核对 `browser.finish()` 的实际释放结果并正常回复。不得只更换变量或文本切片重复读取，也不能点击已disabled的控件后推定状态改变；这属于通用指导，不是新的Loop、全局次数取消或从文本补造派发权限。真实模型是否遵循仍归Desktop实际过程证据。

确证existing_missing只否定所选候选，不证明其它保留页消失；原host退役准确候选后，可用 `browser.tabs.list()` 重新列一次标签，只对唯一符合当前任务的其它候选取新snapshot。不存在唯一匹配时说明限制，不按列表顺序、最近或可见性猜页，不在同URL多页中猜测、不导航另一页或重放动作，也不清除unknown／未确认清理。这条指导及有限错误说明共享同一安全边界；真实worker回归证明缺失A后可在同Run观察仍存的原B，模型是否选对仍须实际过程核实。

`browser.finish()` 和 `browser.handoff()` 交还页面控制。固定浏览器能力均免审核／审批，选择范围、硬能力与来源检查保持。旧显式协调器的requestHuman／resume和历史收据只按兼容合同核实，不进入Native默认API；等待结果、lastKnown描述或旧句柄都不授予恢复控制。具体分类与受控证据由上述Service和Browser owner维护。

[内置源测试](../../test/isolated/skills/builtin-browser-use.test.ts)核不可变摘要、正文／资源版本、声明资源范围和缺能力拒绝；[Service 全局内置测试](../../../../apps/service/test/isolated/builtin-browser-use.test.ts)核跨 Workspace、缺项目／用户目录仍有元数据、原 Skill 读取入口、伪造依赖与调用者缩权。此处是受控知识装配证据；普通 Native 入口与真实模型／页面全过程资格归 Browser 和 Desktop owner。

默认不按固定项目数、正文大小裁剪有效知识；宿主可通过正安全整数 `limits` 显式设置 `maxSkills`、`maxTextBytes`。显式超限给局部错误，不截断正文；OS 内存分配和读取失败仍可能使该项不可用。摘要只取有限文本。读取验证规范目标属于可信 root、常规文件、no-follow open 与 inode/目标一致；非法 UTF-8、二进制、路径穿越或逃出 root 的 symlink 拒绝。此读取检查不是文件系统沙箱或与外部写者的原子事务。

加载 `.sh` 等文本仅返回内容，不执行脚本；需要执行时仍由宿主通过获准工具及 UnifiedExecution。技能正文不能增加可用工具或授予网络、Shell、凭据权限。

[Office 适配器](office-source.ts)把[办公资源目录](../../../office/src/skills/catalog.ts)提供的读取方法和错误转换为内置技能接口。Office 按固定清单核对正文和声明资源的字节。内置目录包含 OfficeCLI 的 Word、Excel 和 PPT 基础技能以及独立的 PDF 技能。知识资源接口返回清单中声明的文本。 [Office 资产和执行条件](../tools/documents/README.md#内置-office-skills)

[内置 `skill-installer`](../../assets/skills/skill-installer/SKILL.md)随 Markdown 提供[固定文件传输脚本](../../assets/skills/skill-installer/scripts/install.py)，脚本原文参与技能版本计算，按声明资源发布。脚本使用 Python 3.9+ 标准库，仅读取标准输入中的结构化选择，在当前权限下按指定提交获取公开 GitHub 归档或读取本地来源，逐项在系统临时目录创建独立子目录并校验，正常返回或抛错时清理。校验通过后独占创建目标目录，跨盘复制并回读配套文件，最后写入 `SKILL.md` 并复核整套内容。禁止构建、分发或临时生成技能安装 CLI。列表默认读取 OpenAI 精选目录，实验目录按需读取。正文将[各类输入](../../../../docs/handbook/features/extensions.md)解析为原始来源、版本、目录和选择范围。命令、安装说明和插件清单只用于识别来源和依赖。单项、整套、子集和插件中的可移植技能均按独立技能目录安装，不执行第三方安装器或钩子。GitHub 下载和稀疏检出使用同一版本。列表和推荐请求只读，明确要求安装时使用当前可用的文件和 Shell 工具，沿用原审批。正文指导来源与依赖核实、冲突处理、默认个人安装和按明确请求安装到项目的 `.kite-code/skills/`、备份和中断后的复核。无法安全发布时停止。安装成功不代表已启用、已加载或已运行。[Service 安装职责](../../../../apps/service/README.md#桌面技能安装与历史注册)

[内置 `skill-creator`](../../assets/skills/skill-creator/SKILL.md)以 `kite.skill-creator` 发布。目录摘要将创作和内容编辑交给创作技能，按已有来源升级、修复或处理冲突交给安装技能。模型按正文使用本轮文件工具创建或修改技能，按实际任务验证正文、相对资源和代表性用例。两个技能由 [Markdown 适配器](builtin-markdown.ts)注册。纯正文以正文的 SHA-256 作为版本，附带文件时按路径排序后与正文一起计算版本。

实际文件资源由 Agent 的[知识读取作用域](../platform/knowledge-reads.ts)保有，factory 本身仍无 I/O。具体 Skill／项目 factory 提供 `dispose()`，可信宿主可显式传入同一 `knowledgeScope`；关闭封新操作、等待已准入的完整正文／资源读取，并缓存同一次结果。只有原 FileHandle／fd 关闭确认成功才释放，失败保原读取错误、关闭错误和全部原资源；`KnowledgeReadCleanupError` 不能降为目录局部错误或取消成功，不自动重试关闭。普通坏文本等错误在关闭成功后仍按原合同局部不可用。`ContextSources` 和持久来源身份不增加生命周期或取消字段。

[真实临时文件测试](../../test/isolated/skills/skills.test.ts)覆盖摘要/正文分离、版本变化、引用哈希、未执行脚本、缺能力局部错误、symlink 逃逸、穿越、文本和数量上限。Skill Workflow 执行已退役。

[作用域完整文件](../../test/isolated/knowledge-reads/owner.test.ts)核真实复合读取、封口和退休 Access；隔离 child 在实际已取得的原 FileHandle／fd 关闭边界拒绝，核原字节、两原错误、全部并发资源、一次关闭以及项目／Skill 透传。该故障是 JavaScript 拒绝，不能代证自然 OS 关闭失败或全进程 resources／handles 资格。正式 Run 和任务外目录交接归[Service owner](../../../../apps/service/README.md#同源-skill-知识目录)。

[完整包制品回归](../../../../tests/isolated/unified-agent/built-package.test.ts)按 Agent manifest 全部入口在同一次 build 构建，生成 Worker/guardian 资产后，从源码树外逐一导入并实际执行 SQLite、Shell、Skills 与 MCP。AI 也独立构建，不链接 workspace source alias；外部 npm 依赖复用已安装模块。该证据验证当前制品布局与执行定位，不代替独立安装、签名或跨平台发行资格。

[桌面操作技能](../../assets/skills/computer-use/SKILL.md) 由[注册表](registry.ts)把当前平台正文和[通用操作与投递规则](../../assets/skills/computer-use/workflow.md)合为一份文档，ID 为 `computer-use`。目录由宿主允许集与工具选择交集决定。[Windows 说明](../../assets/skills/computer-use/windows.md)只依赖 `computer.execute`，不提供 Shell 回退。[其他宿主](../../assets/skills/computer-use/other.md)沿用已有的程序调用说明。非 Windows 宿主加载时要求调用者具备 `shell.execute`。正文通过宿主提供的程序按窗口观察、操作和复核。macOS 使用独立的 `computer_execute` 工具。仅在宿主明确提供视觉操作时，按[单独授权](../../../../docs/handbook/features/tools-and-approvals.md#桌面应用授权)使用单帧引用点击、拖拽、双击、右键、滚动或按键。普通预览不作为模型输入，Windows 另需显式指定 `visual:true` 和目标手势。缺少该工具时报告不可用，不构造 Shell 图形参数。拒绝或效果未知时不切换入口重试。固定动作使用[应用授权](../../../../docs/active/authorization.md#内置桌面应用操作)，点击使用最新窗口中的精确名称，不让模型拼接控件编号。普通沙箱的权限查询可能被系统服务隔离，不能据此判断用户未授权。内置网页由 `browser-use` 负责，用户指定的本机浏览器由桌面技能处理。[能力回归](../../../../apps/service/test/isolated/builtin-browser-use.test.ts)

[控件查询和等待](../../assets/skills/computer-use/controls.md)只合入 Windows 和 macOS 的正文。Windows 与 macOS 按各自能力描述根节点、稳定引用、行数与状态过滤、等待匹配数以及后台窗口逐项审核要求。macOS 另有前台窗口内聚焦、后台最小化和定向三击。Windows 支持空字段逐字输入、受限的窗口最大化、最小化与还原、原生按钮引用双击、右击和 Shift 滚轮。Windows 还说明跨脚本更新引用、原窗口复查和已送达未核实的区别。两端说明事件等待、限时拖动和双轴滚动，均可查询与导出本次脚本的脱敏动作。其他宿主不加入脚本方法。[浏览器方法](../../assets/skills/browser-use/references/browser-api.md)随浏览器技能按需读取，包含焦点输入、临时窗口、页面调度、单独启用并逐次确认的网站工具、限定流程、按引用发现和定位嵌套同源框架、下拉选项、完整按键与只读比对、表单核对、证据图、比较、用户确认多选上传、同一编号续等下载和打印的边界。[平台投影测试](../../test/isolated/skills/builtin-computer-use.test.ts)和[技能装配测试](../../../../apps/service/test/isolated/builtin-browser-use.test.ts)核对正文、引用与平台。

浏览器操作说明要求在原子文档只读等待延迟回执。Windows 说明要求对照初始状态排除旧回执，在同一窗口复查，不得换脚本或改用其他入口重复提交。 浏览器批次说明区分有进度记录的逐项操作、同源子文档并发读取和已交还标签的标题核对。回执未出现时仅可复查，续办须沿用原计划。 [电脑批次说明](../../assets/skills/computer-use/controls.md)由两端共同加载，区分分段读取、原计划续办、只读复查及临时流程。
