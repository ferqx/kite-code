# 权限策略与 Shell 授权

[系统临时根](temporary-paths.ts)按宿主的绝对路径和实际目录捕获。审批按物理路径分量判定，不使用工作树禁止落盘的更大排除范围。普通 Files 的临时范围在可信工具、工作区信任、父子及必要条件内免审。Shell 使用[解析后的操作数](temporary-shell.ts)，核实纯本地命令、路径与当前目录，原 Job 的命令摘要封存目标和真实祖先。macOS 原生离线策略只增加核实的写目标。Windows 受限进程仅可使用原生支持的目录身份，不给整个系统 Temp 添加持久 ACL。用户进程、网络或额外效果继续按独立能力判断。

[命令识别](shell-invocation.ts)的 projectOperation 统一返回离线脚本、测试及包任务分类。初判与宿主派发分别针对实际命令求值，分类不替代等待后的范围和身份复核。

[统一工具审批](../../../../docs/plans/2026-12-30-unified-tool-consent.md)中，普通工具默认「允许一次」。可复用时提供「允许后续执行」，在同一会话的主 Agent 和符合条件的直接子 Agent 间生效，包括稍后加入者。已核实的用户级和项目级 MCP 连接使用「允许连接」。会话许可适用于主任务及直接子任务，按需启动新的独立连接，业务调用单独判断。核实网站来源或应用后，审批卡只提供「允许访问此网站」或「允许操作此应用」和拒绝。授权在当前会话内有效，切换来源或应用时单独确认。[选项生成](../permission-grants.ts)只从策略交集选择一个会话范围。旧任务和工作区候选保留供匹配。连接、独立确认与自动审核沿用各自路径。新卡不签发通配站点、整机、工作树删除或命令前缀许可。

[子任务 MCP](../../../../docs/plans/2026-12-30-subagent-mcp-permissions.md)将三类证据分开。`mcpBorrowProof` 只标识原连接和授权，派发时由 [SQLite](../storage/sqlite/mcp-borrow.ts) 核实。`mcpReadScope` 标识宿主核实的只读边界，父子交集仍分别检查各自本地注册。新卡只生成一份会话查询候选。可核实共同证明时，选择「允许后续执行」后，本会话内当前和后续直接子任务可按同一输入派生单次决定。`mcpEffectProof` 只关联明确拒绝，包括宿主识别到同一公开资源和动作的浏览器操作。跨执行者的例外见[持久化证据](../storage/sqlite/permission-grants.README.md)，下文原 Run 内的快速检查仍保留。

拒绝和批准使用不同的证据。对于可追溯的动态 MCP 服务，拒绝绑定 Store、主体、工作区、服务与来源配置、操作和原始参数摘要。仅改变目录版本、角色、审核器、接收模型或只读登记，不能将同一根工作内已拒绝的操作变成新的请求。相同名称不代表同一来源。撤销正向许可不会清除拒绝。

[可信操作路由](../../../../apps/service/src/tool-action-risk.ts)在 Full 和内置直行前处理独立拒绝和人批。已核实的默认工作树创建可由工作区模式的真实父工具直接决定，仅限 workspace_write 与断网，派发时仍需[工作树证据](../storage/sqlite/worktree-authorization.ts)。[存储授权](../storage/sqlite/permission-grants.README.md)说明任务期限、只读组合与窄命令范围。恢复时独立安全审核和原生执行人批见[运行时](../execution-runtime/README.md)。

浏览器普通数值填入的审核证据只公开已出现在用户原话或实际选择中的短数值（如已选择的 +5 与输入 5），并标记对应用户来源。未匹配不是冲突证明，不公开仅存在于提案中的值；敏感字段与隐私内容继续隐藏。数值证据独立于目标、授权和最终派发核验，不自动批准操作。见 [审核历史回归](../../test/isolated/storage/action-review-history.test.ts)。

对明确要求核对页面标记的浏览器操作，审核只从同一已派发的父脚本、当前页面标识和控制代次的成功完整原生快照提取有限标签证据。仅当特定短标记出现在实际用户原话或所选答案中时才向审核模型呈现，原网页正文、未匹配标签和脚本自报结果不作为授权。 审核模型的 `containsSensitiveMaterial` 只表示拟输入正文是否含敏感内容标记，与 `verifiedPageMarkers` 的业务页面标记证据独立。原快照的结果版本与内容摘要进入既有审核绑定，改变时不得派发。见 [浏览器审核证据回归](../../test/isolated/storage/browser-review-observation.test.ts)。

自动审批请求绑定当前真实注册的工具或 Job 定义（名称、版本、说明、入参 Schema），仅传本次定义；MCP 服务描述是非授权元信息。宿主同时提供系统、工作区/执行根目录、实际 Shell 绑定和权限事实，不依赖模型猜测执行环境。自动审批请求在原有风险、目标、执行证据之外，直接传递普通工具的原始结构化入参（含嵌套、数组和实际文字），不再仅依赖字符数与摘要。Shell 审批同步当前发出命令的模型确实可见的已验证技能/资源回执；匹配的必要原文有限引用，无法核实、敏感或预算不足时省略，不把技能当成用户授权。受保护的参数和已核实的原文件正文明确标记为未传递，已有本地比对继续提供证据；预算不足时说明原因而不截断值；电脑操作按具体动作保留普通填写内容，原执行绑定和人工确认不变。

[动作裁决](../execution/action-assessment.ts)对有数据损失风险且要求逐字覆盖的写入，核实唯一匹配的用户原文与明确授权，或核实受约束的相同来源。引号匹配本身不能授权。[逐字来源核对](../execution/file-write-verbatim.ts)只对已绑定文件和明确点名目标的唯一完整本轮正文消除早先无关引文造成的冲突。继续原任务、同名目标、旧候选可能与当前正文重合或无法消歧时保留原限制。[跨轮回归](../../../../apps/service/test/isolated/file-write-verbatim.test.ts)核实原授权上下文和派发结果。MCP 参数过深、过多或包含明确凭据时停止，不能以投影截断掩盖动作。嵌套的最终操作需要准确人工。动态服务提供的脚本和 SQL 内容没有已核实的来源时，Auto 保留证据不完整限制。应用与浏览器在截断控件名称前判断最终动作，无法安全展示的长标签停止。自动审批模式下，内置浏览器取得网站许可后沿用注册豁免，动作派发保留目标校验，不再请求独立模型审核或单次人工审批。

[写入证据](../execution/file-write-evidence.ts)在本轮审核上下文内定位用户原文。[明确的行块](../execution/file-write-literal.ts)按原文偏移比较完整提案和末尾换行，区分相同、末尾多一个或少一个 LF 及其他差异。未加引号的行块不附带引文未匹配的提示，原裁决仍保留逐字覆盖限制。差异不能满足逐字一致条件。[原执行记录](../storage/sqlite/action-review-history.ts)提供本轮原生文件回执，按目标身份和完整读取基线比较用户提及的另一文件的写入与读回结果。审核端只收到比较结果和必要的路径、计量，不能据此认定副本此后未变化。 对当前用户明确指定的同目录备份，宿主使用受限原生文件读取得到当前完整字节及独立文件身份，并和原任务最后一次完整源文件读取回执核对。验证与工具来源无关，不采信 Shell 输出、不扫描目录。当前证据随审核指纹绑定，副本变化会使原审核失效；证据本身不授予覆盖权限。 对已归档的模型输出，原生工具历史复用已提交的完整调用清单及其原输出归属、参数摘要，仍核对原 Step 和实际成功派发，不依赖已移出 SQLite 的正文。见[宿主验证与真实派发回归](../../../../apps/service/test/isolated/verified-file-backup.test.ts)。

原生外部读取准备阶段如果已有冻结目标，仅对同一 Run／根工作中实际成功派发且新建文件的原生写入回执核对绝对路径、字节摘要、长度和设备／文件身份；全部吻合时向本次审核提供“仍为原任务产物”的核实事实，不转成读许可，也不重写文件。任一证据缺失、身份或内容变化时照常判断；用户明确不允许读取的限制始终生效。见[原生读取审核回归](../../../../apps/service/test/isolated/full-external-files.test.ts)。

[MCP 许可候选](mcp-session.ts)同时检查参数名称和声明类型，只接受受限封闭查询。手动范围只允许原申请人在原注册内调整合格的简单搜索词或页码，Auto [复用](../storage/sqlite/shell-review.ts)仍要求完全相同的审核指纹、原实际成功和未变更的清除序号。验证见[候选](../../test/isolated/permissions/mcp-session.test.ts)、[真实派发](../../../../apps/service/test/isolated/mcp-configuration.test.ts)及[动作边界](../../../../apps/service/test/isolated/tool-action-risk.test.ts)。

默认 Service 的新运行对远端业务等受审操作采用[基于证据的审核](../../../../docs/plans/2026-12-28-approval-context.md#c-组收敛与验收)。审核材料包含一份 [Recorded events 时间线](../execution/review-transcript.ts)与末尾的 Proposed operation 对象。用户实际回答与原问题一起保留，提问、助手、委派、回执和摘要不能授予权限。用户授权和当前任务的明确限制同时有效，委派不必重述同意。后续修订只替代针对的条件。沿用原文筛选、来源核验、隐私预算与超长退回。主子 Shell 不进入该路径。

[审核职责与必要证据](../../../../docs/plans/2026-12-28-approval-context.md#审核职责与必要证据)保留同一份[四级标准](../execution/action-risk-guidance.ts)。[MCP 与委派指令](../execution/review-concise.ts)要求只核对本次操作的直接和必然影响、授权边界以及用户明示的必要条件。质量、可用性和普通实现选择由执行任务的 Agent 负责。缺少的事实只有在改变授权、违反明确限制或关系重大影响时才需要查明。低中风险范围内的普通手段无需额外授权。高风险要求实质覆盖目标和影响。极高风险要求用户明确接受目标和严重后果，按原始记录核实。授权撤回、披露限制及必要前提在所有等级有效。

[必要事实](../execution/action-requirements.ts)统一处理前提和缺口。只用针对相同属性的执行保证消除缺口，不能用对象已确认替代独立前提。[操作投影](../execution/review-operation.ts)保留字段角色、已知对象、用户更正和遗漏标记。观测值和查询覆盖分别表述，不能由可见回执数推断连续性。

[操作影响与语义等价](../../../../docs/plans/2026-12-28-approval-context.md#操作影响与语义等价)只影响私有审核域绑定的非 Shell 操作。审核按当前工具能力、参数及真实影响提供材料。[内置协作](../extensions/task/README.md)的六个工具和准确绑定的角色派工在三种模式中均免审。短编号不能证明身份，实际投递仍由 Store 核验。凭据硬拒绝、独立约束、权限交集、取消和派发复核继续生效。其余工具沿用现有策略。

[影响证明](../execution/action-proof.ts)集中处理受信任的风险下限。最低级约束只表示没有额外提升，不能授予免审。无论模型评级，宿主仍核实未绑定的动态目标。实际查询回执与用户采纳的方案仅能证明对应对象。普通评估只要求风险、授权、范围、前提和简短理由。只对具有明确缺口、指定版本、采纳选项或极高风险后果的评估附加相应证据。保留对历史回答的解析。拒绝失效的来源引用，不从文件名或同值正文修复它。

MCP 与委派复用[审核指令](../execution/review-concise.ts)与结构化评估。新建名称、已有接收人和角色是不同的约束，按真实接口解释。工具结果与模型陈述不免除派发时真实身份核验。历史评估器已移除，保留[用例及原始结果](../../../../tests/e2e/live/model/README.md#c-组收敛验收)。

[审核上下文](../execution/review-transcript.ts)按时间列出用户指令、实际回答、当前委派和本会话可用的公开事件，最后提供待审操作。在预算允许时用独立行标出早期记录和当前任务。预算不足退回完整 JSON。每条记录只标注一次身份与引用。业务请求投影与审核时间线顺序相同的部分只展示一次，额外记录单列引用。投影顺序存在分歧时保留原序列。文本按 JSON 转义，消息里的换行不能生成新记录。主子会话共用同一套审核，依据当前工作与各自的有效历史。续作保留本会话的原始委派、引导和用户实际答复，不要求补齐父会话或中间 Agent 的记录。委派只能限制授权。公开回复可以解释用户采纳的选项，回执只提供执行和观察事实。早期主会话指令仅用于主会话审核。

[风险与授权](../execution/action-scope.ts)允许每种授权范围独立报告四级风险。模型判断实际损害、授权边界、用户接受的后果和必要前提。MCP 与委派的终评提供简短比较和独立的前提状态。没有前提或前提成立不会自动授予权限，明确失败和缺证即使范围匹配也会触发现有必要事实核验。缺口只描述能改变判断的必要事实，多个未决条件不能用其中一项保证消除。宿主在同一项授权范围内核对目标，已匹配目标仍可能违反方向、对象以外的条件或用户禁令。模型和宿主都不能借核验成功绕过独立保护。

[操作材料](../execution/review-operation.ts)区分操作对象、方向、接收范围与条件生效的步骤。模型按每项必要条件的对象、属性、值、时间和组合关系判断。已发生的事实、最近一次有效观测、执行时必须成立的状态分别核对。接口调用成功不代表业务条件成立，执行保证须由宿主提供。直接指明的对象无需额外证明唯一，发现唯一对象仍要核对可信的唯一性证据。新建任务显示任务名称，投递与续作显示接收者，分别说明消息入队、创建及交付后续工作的即时效果。三类委派均送审。由[真实任务契约](../extensions/task/index.ts)确定投递方向及是否启动工作。

默认 Auto 在已注册的能力上接收[风险事实](action-risk.ts)。独立访问确认、工作区信任和硬限制优先。实际操作的审核先于普通只读、记录类和内置豁免。相同事实才可合并，模型决定不产生可复用许可。文件与 Shell 复用[路径风险识别](file-path-hazards.ts)。路径、权限声明、操作规模与原文匹配只描述可能的影响。审批模型从真实用户输入和选择判断授权范围，宿主核对等级、限制与派发条件。对仅由模型提供标识的高影响远端变更，逐项在已核实的用户输入、已选回答中核对目标。提问文字、未选选项、委派指令及工具描述均不补足缺失的标识。提到某个标识本身不能证明授权。

[执行入口](../execution/shell-review.ts)复用危险 Shell 的任务证据、无工具模型、历史筛选、解析、并发预留、取消、用量和[派发校验](../storage/sqlite/shell-review.ts)。非 Shell 使用[独立指令与必要条件](../execution/action-assessment.ts)。在原四级裁决上执行风险下限，无授权、已越界或缺少必要的目标证据时停止。仅正文细节不确定按等级和授权判断，明确外发、敏感数据和极高风险仍须核对关键数据范围。高风险须有实质授权、明确目标和效果，发送等外发还要明确授权。极高风险继续核对实际用户原话。终端命令的指令、分级和运行时恢复仍走原分支。主子 Shell 均保留原有 JSON、操作说明和授权记录。子任务不取得[主会话沙箱恢复资格](../storage/sqlite/shell-review.ts)。

[来源核验](../execution/review-observations.ts)只在适用的非极高风险路径上把用户实际回答和公开提案的单一选项关联。由模型选定，宿主严格核对引用和目标。潜在损害标记影响风险，不能让原本可核验的对象消失。只有完整、无需额外明确授权且不涉及敏感披露的远端变更可使用该证据。不能从待执行参数反推用户选择。没有选项目录时，[原文引用](../execution/review-consent.ts)按操作和有序证据绑定一条用户指令、一项手输回答或实际选项。保留长消息引用。需要核实目标或已知极高风险时也提供短原文引用，涉及隐藏正文核对时不为此新增引用。预算不足时沿用原有引文要求。查无引用、跨请求引用或同时返回两种同意依据时停止。极高风险仍要求可核验的明确原文、对象和后果同意。授权、风险和必要条件分别判断。

[范围评估](../execution/action-scope.ts)只解析一次终评。[必要事实](../execution/action-requirements.ts)复用原风险下限和四级裁决，按当前操作的已登记事实检查尚未解决的缺口。没有适用保证的独立约束继续生效。执行结果或文案质量的一般不确定性不自动提高风险。不能用可恢复性抵消已经发生的披露或持续影响。

[版本定位](../execution/review-source.ts)按同一文件的成功读取顺序或公开草稿顺序解释用户选择，再在本地检查指定正文或字段是否完全一致。模板不提供与提案相等的候选列表，不要求复述内部引用。对无精确来源要求的任务可选择自由措辞。缺失版本、对象歧义、范围不完整及指定版本不符均不能用其他相同内容补足。正文一致也不能解决接收方、保密要求或其他条件的不确定性。

[只读核验](../execution/review-inquiry.ts)最多一次。只接受已有材料的一项类别，不允许指定路径、目标或参数。[审核预留](../execution/shell-review.ts)固定当时的影响证据和可供核验的观测。预留时没有的材料不会在等待期间加入同一次请求。正文核验只返回读取顺序，原文相等性由宿主在版本选定后检查。见[时序回归](../../../../tests/isolated/unified-agent/approval-investigation.test.ts)。沿用同一预留、超时和取消。核验期间没有批准，重复请求、证据失效、取消及不可解析的终评均不派发。

[可信后果](../execution/action-proof.ts)绑定实际提案，不从工具自述取得保证。恢复压缩之前的证据须能核实原始覆盖范围。完整文件和规范 JSON 中的独立字符串字段只做本地比对。没有完整覆盖时不提供肯定证明。内容一致不能证明来源唯一。

[主模型上下文](../execution/review-decision.ts)按签发请求的顺序引用已核实的用户消息、公开回复、调用及结果。优先保留原文授权与已核实回执，空间足够才补全同一版本的公开回复。压缩摘要和当前提案说明只能作为低信任背景。禁止发送系统提示、隐藏推理、原始工具正文、敏感片段和跨会话历史。原句匹配不证明用户接受了特定后果，不能自行提高授权或降低风险。

[四级风险指引](../execution/action-risk-guidance.ts)用于 MCP 等需要审核的实际操作。先根据真实影响、其他主体、实际恢复成本、披露和持续性判定风险。一般观察及短暂展示属于低风险。有界、可常规恢复的个人修改或有限访问属于中风险。重要数据损失、敏感披露、实际影响他人的正式变更和重要安全变化属于高风险。灾难性损失、核心秘密失控或严重持续性削弱关键保护属于极高风险。可撤销无法消除已经生效的外部影响。授权充分程度、措辞质量和不确定性分别判断。

[审核材料组装](../execution/shell-review.ts)向模型隐藏最低等级及仅用于路由的作用域和远程变化标记。原始注册身份和下限仍在指纹中，宿主按模型评级和下限的较高者执行现有四级判断。缺少已核实的影响时不按工具类别升档。授权结论所需的对象、效果或限制无法确定时仍须核验。真实对象关联能证明标识，不能替用户选择对象或确定业务前提。必要条件仍有缺口时停止。单份隐藏草稿的版本和本地比较状态独立表达。控件标签表示要激活的动作，不能证明当前状态或执行结果。仅在常规与保留项筛选后仍超预算时，审核器可额外对至多两块可筛选的原文附上最后的用户记录，再用原指令筛选。原有强制保留项、近期原文、每次请求上限和超限停止规则不变。

MCP 和委派的审核材料以当前执行所属会话和根会话确定执行者，和用户原话、委派内容分别呈现。[已选历史](../storage/sqlite/action-review-history.ts)统一处理连接时搜索与已有目录的本地搜索。历史工具事件与提议使用相同的会话归属。来源清单只提取本页与待审服务 ID 一致的公开名称和 ID。工具搜索只在内置工具的成功回执中匹配服务、待审定义 ID 和版本，传递命中事实。按原调用关联公开搜索参数，仅当查询词与已核实的公开工具名完全相等时展示，省略自由文本。搜索不提供业务许可，也不引入额外 RPC。大 schema 被省略时，仍优先保留已登记目标。见[子任务审核回归](../../../../apps/service/test/isolated/mcp-source-default-child.test.ts)。

[历史材料投影](../execution/review-history.ts)把公开回复与工具回执作为低信任证据，独立于 `context` 中的用户输入。[任务上下文](../execution/task-authorization.ts)返回本次请求的证据位置、当前根与直接前序分别统计的同效果派发及可兑现的执行检查，不向模型暴露内部标识。保留原始任务、真实问答、委派和近期指令，有历史时在剩余预算内为回执与本地比较预留空间，必要时只对未固定的保留项再次筛选。优先保留用户指名的结果、同效果派发、历史版本和未决回执，按实际发生位置交错展示调用与结果，注明省略。待审操作及其观测置于最后。按[操作字段](../execution/review-facts.ts)在本地分别比较完整正文。正文相同不能证明接收范围或附件相同。[敏感材料分类](review-material.ts)与 Service 共用。查询结果用于补足对象时，要求同一注册服务和连接代次、已审核的查询、唯一且完整的结构化回执及整组标识匹配。当前用户可以在查询前或得到结果后授权，模型仍须判定效果已获授权。[终评](../execution/action-assessment.ts)取消由模型生成的条件数组。六个评估字段和极高风险引文使用原有的[严格解析和四级决定](../execution/shell-assessment.ts)。附加条件只收紧共用决定，模型判断是否存在冲突和必要证据缺口。外发许可与逐字要求分开判断，关键事实缺失仍停止。普通质量未知不提高风险。低、中风险的笼统不确定不单独阻止执行。缺失必要目标、接收方或实际效果仍会阻止执行。受限披露的正文未知与用户允许自行措辞分开处理。外部文件变更只有在注册定义、版本、指纹、目标和实际权限快照一致时才陈述执行检查。极高风险仍只核对用户原文。[工具审核摘要](../execution/action-assessment.ts)与审核入口共用 MCP、委派两个领域的定义。[Service](../../../../apps/service/src/permission-configuration.ts)在装配时核对已保存的合同，审批器不读取旧策略标记。

[应用子操作](../tools/computer-review.ts)在原脚本登记单次 Job，应用许可与操作核验分开。可核实的导航、观察和滚动沿原行为。未识别的视觉目标不能仅凭坐标放行。见[实施与验收范围](../../../../docs/plans/2026-12-27-tool-risk-review.md)。

## 当前执行

[Shell 配置](shell.ts)负责解析、风险事实与绑定，调用 [Execution Runtime](../execution-runtime/README.md)创建后端并执行。授权交集、运行时补权和进程交接由该运行时统一解释。

[命令解析](shell-command-policy.ts)区分文本和实际调用，识别带文件描述符的截断与输入重定向。移动和复制先核对目标，已有文件可能被替换时按用户数据损失处理。选项按程序区分，cp -a 仍可能替换目标，tee -a 表示追加。复核入口见[分类回归](../../test/isolated/permissions/shell-hazards.test.ts)和[实际派发测试](../../../../apps/service/test/isolated/shell-review.test.ts)。

[危险效果识别](shell-hazards.ts)按实际子命令区分 Git 配置查询与修改、GitHub Actions 查看与触发、重跑及取消、带查询参数的 GET 与写操作。Bun 脚本和测试的位置参数不单独构成远端写入。[命令解析](shell-command-policy.ts)只在可识别的解释器将 here document 当作源代码时检查其中的效果。写入文件、普通数据输入与脚本执行分开。脚本分析覆盖常见形式，不能证明任意程序没有副作用。

Git 在已有本地状态查询中采集分支和上游记录，单独解析以免将分支名当作变更路径。默认仓库的工作流操作可使用本地分支线索，单独检查工作流时不向模型提供工作区改动清单。另行指定仓库时不套用本地分支。审批材料里的 Git 事实和文件类型在派发前重新核对。

[执行规划](shell.ts)在授权和启动时使用同一份文件选择与风险判断逻辑。仅凭字面参数推导出的文件集合不能抵消已识别的危险效果。Git 操作和可识别的删除在授权前排除不支持相应效果的副本执行路径。普通测试、构建、私有临时文件和排他新建仍走已有受限执行器。已核实的 macOS 单条只读命令可丢弃标准输出，权限仍取决于原命令和输入路径。[Git 只读规则](git-read.ts)只在路径分隔符之前接受清理预演参数。`-C .` 和 `-C ./` 不改变目录，其他工作树与配置覆盖不能套用当前目录的审核证据。

[运行时权限识别](../execution-runtime/diagnosis.ts)只接收原宿主登记的活动句柄，包括项目测试副本超限时没有启动进程的准备结果。工作目录省略、指定点号或明确指定当前项目根时，采用相同的项目测试判定。按 stdout 和 stderr 分开拼接有限的诊断片段，归一化为嵌套 Seatbelt、本机监听、环回外连、公网 HTTPS 连接或本次私有目录执行受限。请求系统分配空闲端口时，运行库可能把沙箱拒绝报告为端口 0 已占用，按动态监听失败交给独立审批判断。普通权限错误、无权限上下文的退出码和固定端口冲突都不足以产生申请。信号不能授予权限。受信任 Auto 的默认离线调用才可能进入[单次恢复判断](../execution-runtime/policy.ts)。显式权限、只读执行器、受管写回、GUI、委派和 Windows 沿用原路径。

[风险与授权](../execution/shell-assessment.ts)由独立无工具请求分级，宿主按[四级规则测试](../../test/isolated/permissions/shell-assessment.test.ts)决定是否仅放行本次执行。解析命令时区分 DNS 查询与配置写入、普通追加与修改 hosts 或启动配置。受限 Windows 脚本入口、指定外部目录和新增网络能力需核对具体作用范围。[敏感值检查](../execution/shell-assessment.ts)在外发和读取结果时识别密钥前缀，避免把普通文件名的单词结尾视为密钥。原装 Bash 的真实用户进程在两种受限模式均由用户单次确认。普通受限操作不等待人答。手动模式、GUI 和独立权限上限保持原行为。

[审批请求](../execution/shell-review.ts)按时间核对真实用户输入。原任务内的修正、切换验证方式和重试沿用相同目标、相同效果的授权。后续限制、撤回、恢复授权和任务变更按出现顺序生效。普通续作保留最近的限制。极高风险同意引文只核对实际送审的原文。

审批器分别评估每项实际影响，常规辅助操作按自身风险判断。用户选项已经说明范围时，以回答本身为准。问题只帮助解释指代。若对象和操作效果已授权，仅对措辞或内容能否实现业务目的存疑，归入质量判断。用户明确限制的内容、额外损失或披露仍按实际边界核对。模型在一个范围字段中区分未见实现、结果质量、影响存疑和具体冲突。宿主保留原有范围结论，并记录疑点或冲突种类。未见实现和仅涉及结果质量归入匹配，目标、接收方、内容或效果存疑归入不确定。满足风险等级的授权要求后，两者都默认放行。明确撤回归入禁止，即使模型同时返回的禁止标记为假也生效。实际越界、禁止和高风险或极高风险所需的本地证据不完整仍阻止执行。自然语言理由与建议只用于反馈。见[单次裁决](../execution/shell-assessment.ts)和[无派发回放](../../../../tests/e2e/live/model/shell-replay.live.ts)。

[长会话处理](../execution/shell-review-context.ts)先合并相邻重复文本。完整请求能容纳时只做最后一次裁决。超过 32,768 个字符时，同一连接上的无工具请求分块选取原文编号，不能生成授权、裁决或替换正文。宿主校验编号，以原顺序提取真实记录并保留最新输入。历史委派可参与筛选，当前委派和已核实回答继续保留。进程内仅缓存绑定到同一存储、会话、模型、筛选指令和相同输入块的编号，缓存失效后从原始记录重建。遇到敏感、无法核实或单条无法安全提供的历史输入时，不越过该位置恢复更早的授权。材料仍过大或筛选无效时保留未执行原因。普通命令不经过这条路径。

[权限入口](index.ts)根据[本地分类](shell-hazards.ts)区分危险 Shell 与普通调用。风险摘要和审核请求使用宿主解析的实际工作目录。[切换工作树测试](../../../../apps/service/test/isolated/session-execution-root.test.ts)覆盖两个目录中的同名目标。默认 Auto 的危险命令由实际 Shell Job 在[准入](../execution/shell-review.ts)发起一次独立无工具审核。普通免审、独立人批和硬拒绝不调用审核模型。旧注入策略返回 check 时，[交互入口](../execution/interactions.ts)关闭该操作。[运行时](../runtime/authorization.ts)只准备业务确认。后文所有涉及审批模型执行与复用的历史说明不作为新的授权来源。见[权限回归](../../test/isolated/permissions/policy.test.ts)。

Windows 同一进程只绑定一次当前宿主可执行文件的初始摘要。普通 Shell 派发不重读工作树 Worker 的解释器，工作树 Worker 启动前仍核验，文档启动器在实际使用 Electron 时核对摘要。PowerShell 装配可复用同次探测中已核对的文件身份和摘要，独立状态检查、外部解析与进程启动仍核验实际文件。命令分类复用绑定的 rg 路径。Windows Job 仅对已证明不调用 rg 的只读计划省略 rg 读取。受限 Git Bash 使用已绑定的源摘要匹配预热结果，启动前只核对实际使用的副本和 Runner。见[派发资产测试](../../test/isolated/permissions/shell-dispatch-assets.test.ts)。

受管脚本在授权与派发阶段各自选择引擎，启动沿用派发时生成预览的同一引擎。受管预览在进入通用进程路径之前核验实际目录、策略上限和原始授权摘要，缺失或不匹配时阻止启动。Shell 特殊需求进入 Tool、Job、授权摘要和精确审批关联。原请求上限与实际访问限制分开，具有同一上限的 localhost、public 和 internet 不能共用授权。无能力声明时保留原默认行为。[权限与身份回归](../../test/isolated/permissions/shell-flat-input.test.ts)

[受限文本计划](text-sandbox.ts)交给[统一直接执行入口](direct-process.ts)，使用 [Rust 字面量编译](../../native/files/src/sandbox.rs)和 Files 的原生排他发布。只接受可信 Auto 默认离线工作区的单个根目录新文件。权限摘要绑定目标、内容和执行根对象，派发重新核对。执行引用 workspace_text 代表无进程的文件操作，失败不转为解释器执行。旧原生模块缺少编译入口时沿用原策略。[双方言回归](../../test/isolated/permissions/text-sandbox.test.ts)

原装 Git Shell 的只读 Git、rg 及字面输出处理采用[完整的字面参数计划](workspace-shell-read.ts)。只允许已核验的查询，按每段固定可执行文件、参数、操作符和受限工作进程身份。无重定向的 echo 和 printf 只接受下述已有字面量语法。将核实后的文本作为单一数据参数送往只读进程的 UTF-8 标准输出。任一段需要 Bash 时整条命令按原装权限处理。历史受限 Git Bash 含 Git 的受支持只读列表由[工作区只读规划](workspace-shell-read.ts)拆为至多 16 段，逐段绑定工具，不提高 Git 的进程上限。PowerShell 只拆分受支持的独立顶层 Git 和查询语句。固定 JSON 字段查询由宿主识别，macOS 用固定程序核对文件身份并读取，Windows Git Bash 用受限 cat 读取后在宿主投影字段，不执行输入中的 JavaScript。

[能力映射](capabilities.ts)将 `builtin.visualize` 的 `visualize` 首版限定为会话内部记录写入。它不授予文件写入或网络访问，也不作为通用只读工具下放给子任务。[交互计划中的使用范围](../business/planning/README.md)由原登记身份和本轮约束共同决定。

2026-11-07 先前单次执行确认差量：[确认](../../test/isolated/execution/execution-confirmation.test.ts)、[嵌套委托](../../test/isolated/extensions/nested-actions.test.ts)、[Auto等待](../../test/isolated/execution/auto-policy-waits.test.ts)、[计时](../../test/isolated/execution/authorization-timing.test.ts)及[运行中模式](../../test/isolated/execution/live-permission-mode.test.ts)五个整文件57项／405断言通过。默认 FileRestore 与信息回归25项／316断言通过；最后仅排队 Job 的成功父状态与 ToolContext 祖先事实透传变化，不进入 FileRestore 自身 Action 的证明分支，按差量复用其1项／80断言。证据核三模式 owner 人批、独立策略不支持时零卡、有限步骤及一次消费、跨 scope 拒借、取消、硬拒绝、原 SQL 篡改、真实单槽排队与两层持槽 failfast。不新增表、Store 方法、执行循环或版本。

[GUI 会话授权](index.ts)在硬能力和工作区信任检查后、普通模式及自动审核分支之前生效。配对浏览器在打开或导航前为新卡签发单站会话许可，旧全站许可仅留历史记录，旧单次决定仅限原调用。Windows 电脑工具及 macOS 专用电脑动作使用独立的会话范围。应用名取自工具 app 或内部 Job 的 gui，名称与身份都进入授权摘要。首次仅接受人工确认，后续复用仍须匹配当前策略、会话和主体。普通 Shell 无法复用。旧图形 Shell 许可不能派发新命令。见[范围测试](../../test/isolated/permissions/gui-session.test.ts)。

实际注册的内置 `image.generate@1` 保留 network 和 external 效果。三种模式下通过工作区信任和硬权限检查后直接执行，不创建常规人工或模型审批。其他来源的同名工具不继承此能力。

统一新版授权使用[工具行为注册](../tool-behavior.ts)、[结构化范围合同](../permission-grants.ts)和通用审核回执；当前接纳、消费与撤销合同归[grant owner](../storage/sqlite/permission-grants.README.md)，用户行为归[授权手册](../../../../docs/handbook/features/tools-and-approvals.md)。Shell、Files、Worktree 的领域范围由工具 owner 提供，权限、Interaction 和通用 SQL 不根据工具名计算范围。

技能搜索与加载使用只读能力。旧版对话安装工具及其专用任务授权分支已经移除。技能安装程序通过普通 Shell 和文件权限执行。旧授权标记不能用于新操作。

`createPermissionPolicy` 先读取并校验本次 policy，再将隔离副本作为可选第二参数传给 `describeCapability`。描述器据此判断当前模式，不二次读取宿主偏好，修改副本也不能改变本次模式、能力集合、信任或 controlReads。Planning 审批前只做无模式的能力分类，该元数据读取不生成领域范围候选。业务条件由 Planning owner 提供，`createBusinessPermissionPolicy` 只组合 `current` 与 `gate`；批准不产生模式 ceiling。范围候选直接合成原真实权限参与方的全部稳定策略绑定，不另构造一份随后丢弃的完整权限决定；已经 allowed 的参与方和独立 checker 仍保留。接口与回归见[策略](index.ts)、[约束](constraints.ts)、[副本隔离测试](../../test/isolated/permissions/policy.test.ts)和[业务门禁组合测试](../../test/isolated/permissions/constraints.test.ts)。

MCP 资源读取和提示词获取的自动审批可携带 [原目录回执](../mcp/model-reference.ts) 中的受限元数据。仅同会话、原已派发且成功的对应目录执行、版本、修订和引用精确匹配时，传递服务器 ID、目录执行 ID、原引用及格式受限的资源 URI 或提示词名。目录数据不可信，不授予权限，实际调用仍核验完整绑定。

Windows 端由[目标解析器](../tools/windows-target-identity.ts)提供应用身份。审批核对原始输入 guiRequestedApp，复用范围只包含工具、解析后的应用名和身份摘要。Win32 程序使用最终路径与文件身份，系统应用可以使用准确的激活标识。HTTP 与 HTTPS 的默认处理程序一致时，默认浏览器和指定同一程序共享许可；不一致时单独绑定两者。macOS 按已验证的应用包路径、文件身份和控制程序匹配。

[动态 MCP 工具会话许可](mcp-session.ts)仅在工作区内修改模式下由真实的 Service 注册事实生成。复用要求原连接及工具身份、策略和已识别的操作与资源范围一致。只保存摘要，不把调用参数写进授权范围。新卡仅提供受限会话许可，只有用户明确选择后才允许有限查询词或页码变化。破坏性声明和已知风险可阻止提供会话选项，未识别风险不表示服务只读。Auto 另用 builtin.mcp.auto-query，仅对明确只读、明确声明封闭范围、符合单用途查询名称与简单参数限制的调用提供复用候选。固定目标、参数键和数量上限，仅允许改变受限搜索词和页码或偏移量。可变搜索词仅适用于受支持的查询工具和已声明的字符串字段，限制为单个英文词及可选的短数字后缀，敏感词、组合操作和其他不明确输入逐次审核。[自动审核证据](../storage/sqlite/shell-review.ts)默认只用于同一 Run 内此前确已审核通过并成功执行的完全相同查询。原始审核须低风险、高授权、范围匹配且无禁止，目标、策略、用户输入和证据不能发生变化。自动结果不产生人工许可。

[跨执行者的查询核验](../storage/sqlite/mcp-query-evidence.ts)只接受同一根工作中获准的原始直接委派。父级派发审核、主体、工作区、任务原文、目标和参数必须匹配。普通内部协作免审不产生原派发审核证明，父子各自的 MCP 调用仍须独立核实。任一方缺少可信读取证明、发生引导或追加输入、审核器变更、已有清除记录晚于来源审核，均不能复用。各方仍核自己的注册和目录，父子当前边界冲突时停止派发。失败、结果未知、被截断或拦下的只读响应以及已复用的评价不能继续作为批准来源。见[回环服务验收](../../../../apps/service/test/isolated/subagent-mcp-review.test.ts)。

MCP 动态 Tool 的审批材料通过 [untrustedMcpTool](mcp-tool-context.ts) 携带当前准确注册对象的原名称、有界描述、参数结构以及可选的布尔声明 readOnlyHint、destructiveHint、idempotentHint、openWorldHint。相互矛盾的声明同时保留。通用审核按实际参数、目的地、数据敏感性、数量和操作语义区分发现、普通读取、关联探索、可恢复修改、重大影响与未知效果。声明不改变 safeRead 或硬限制。Core 严格校验闭合形状及大小，将 canonical 内容显式纳入策略 revision，并克隆进原 `check.request`；[任务投影](../authorization-check-input.ts)保留同一字段，包括父子约束贡献，重试／历史读取只用原封存材料。该字段只能提供语义证据，不能登记可信行为或授予权限；描述中的命令、只读声称和 schema 字符串均不是审核指令。描述完整性与 schema 的 `structure_only/omitted` 明确分开。结构投影省略 `enum/const/default/examples/$ref` 等字面数据和引用，因此可能缺失关键操作、默认目标或副作用；它不是验证 schema，也不是安全／脱敏证明。能够由真实参数、描述及任务判定的普通操作仍正常判断；证据无法建立实际效果的授权时不能把未知当批准，也不能仅因信息缺失转人工。工具的完整原 schema、定义版本和执行前校验不变。

工作区内离线的[内置 OfficeCLI 查询](office-cli-read.ts)可通过只读分类，无需模型审核。分类首先核准安装包清单与实际二进制，范围仅为单条无重定向的帮助、版本及普通工作区文档的 `validate` 和有限 `get`／`query`；同名可执行文件、其他语法和文档写入不走这个路径。启动绑定准确的可执行文件，禁用自动更新及常驻进程，不继承用户 HOME 或其他环境变量；继续受原硬策略和宿主沙箱约束。Windows PowerShell 和受限 Git Bash 使用同一查询规则，在既有只读启动路径中固定实际可执行文件及参数；用普通用户权限运行的原生 Git Bash 不因此获得免审。

Shell 的模型启动入口为 exec_command。受管访问由[共享输入解析](../shell-input.ts)从操作数推导。通用命令由[网络范围判断](../execution-runtime/network-scope.ts)读取命令分类结果，写入授权、独立审批和派发核对使用的范围。原 Job 仍使用既有 command/permissions 合同。新 description 只用于展示，从风险模型输入移除，命令摘要与批准复用不使用它；完整原 Tool 输入及派发完整性摘要不删字段。前后台使用同一路径，background:true 纳入执行语义摘要，默认前台与旧 shell.launch 摘要保持原算法。运行时派生 key 不参与命令权限摘要，新调用仍有独立执行身份。工具集合、父子交集、最终范围、硬限制及超时规则保持。

默认 Service 的[子任务执行上限](../../../../apps/service/src/child-permissions.ts)作用于子策略，父级当前模式、信任、Planning、独立拒绝及控制版本继续参与交集。Full 下子 Shell 从工作区权限开始，未提供执行隔离的后端不能给子任务运行普通命令。`explore` 仅允许实际提供离线只读执行范围、可信只读查询和命令摘要的路径。Tool 与 Job 分别复核，不为未知脚本、外部写入或网络请求放宽范围。角色专属工具与恢复边界见 [Task owner](../extensions/task/README.md#身份权限和预设)。

[Task 分类](task-request.ts)只细化当前准确可信角色，默认目录为 `general／explore`；不为升级前旧角色或退役 carrier 提供后备分类。Service 的[权限装配](../../../../apps/service/src/permission-configuration.ts)使用当前注册定义，完整父子 Tool／Job 身份、当前 mode／trust／allowlist 与最终派发证明保持独立核验。当前版本续作和冷恢复仍核真实 carrier 与冻结配置，历史记录或同名角色不授予执行资格；默认装配与验证范围归 [Service owner](../../../../apps/service/README.md)。

实际工具定义对象与准确 kind/id/version 绑定可信行为，由宿主静态装配。行为选择 `autoReview:check/none`，可提供 `prepareReview/interpretReview`、有限 grant 候选和准确自身 Job 的证明；Run 封存 contractRef/configurationDigest，不序列化回调。`authorizeChild` 由实际父 Tool 的登记行为选择；Worktree owner 核完整已封存决策后调用原窄 Store 证明桥，Interaction 不再按 Shell Job 名选择领域算法，无登记时仍走原普通审批。硬拒绝、真实注册、工作区信任和独立人工 ceiling 仍先行；缺少可选行为沿普通单次或显式自定义 checker 合同处理。普通 Extension/MCP 描述、配置文本与模型输入不能登记可信规则。

可信行为还可声明 `executionConfirmation`：原 Execution 在 planned、未取得资源时发布一次 owner 人卡，准确绑定原调用及最多16个封闭内部 Job。`Permissions.consumesExecutionConfirmation` 仅消费本方软挑战；默认策略和业务／AND／父子组合逐方核实。原本 allowed 仍需 owner 人答；硬拒绝不建卡，未支持的独立挑战在建卡前失败，内部新增不支持条件也不发第二张卡。批准后跳过本次重复人卡／默认 reviewer，不建立 grant。准确证明及一次消费由[最终 SQL](../storage/sqlite/interaction-operations.ts)重核，信息回执不进入此路径。真实 FileRestore owner 由[Service](../../../../apps/service/src/file-checkpoint-configuration.ts)注册，通用 constraints 不再按恢复工具名称强制审批。

权限继承、业务约束与父子权限共用[授权匹配](../permission-grants.ts)。先取首个范围摘要相同的选项，再在该选项内核对能力种类、ID 和版本。未命中不复用，显式免审与未声明审批要求分别传递。[组合策略回归](../../test/isolated/permissions/grant-policy.test.ts)

AND 与真实子 Agent 组合按本次返回的完整 `PermissionDecision` 对象保存各原策略决定，供本方消费 hook 核验；不以可选、可能复用的 `snapshot` 对象充当来源键。没有 snapshot 的合法策略仍可消费自己的挑战；并发授权复用 snapshot 也不能覆盖另一调用的独立 checker。聚合与封存仍使用原隔离副本，传给 hook 的是其原策略决定。[策略交错](../../test/isolated/permissions/grant-policy.test.ts)、[真实并发调用](../../test/isolated/execution/confirmation-policy-interleaving.test.ts)及[真实子 Agent](../../test/isolated/child/execution-confirmation.test.ts)覆盖这条边界。

确认声明只在当前策略未硬拒绝时准备；已接纳的人答事实在同一活跃 Execution 的资源排队与模式刷新中保留，不再次调用 owner 声明。每次派发仍重新读取当前策略、逐方核挑战并核原卡和实际展示材料，不能把这项事实当成缓存权限。2026-11-07 本轮 apply 审查后的九个相关整文件97项／1022断言通过，覆盖硬拒绝时零声明、同次声明变化、真实单槽排队时切换模式及有限 Job；当前真实模型资格另归[模型验证](../../../../tests/e2e/live/model/README.md#计划业务人答与当前工具权限)。

[Shell 事实](shell-risk-facts.ts)复用原字面 argv 解析；仅匹配实际冻结 bundled rg 身份、已支持参数及可核实环境时输出 option/value 消费关系、独立终止符与配置的 preprocessor。未知语法、同名程序和 ambient 配置保持 unavailable，保完整 raw 命令，不推成无 hook。命令指定的入口仅从工作区核验过的普通文件读取，单入口最多64KiB；外部、链接、超限或无法读取的正文明确缺失。命令中用引号引用宿主声明的内置安装脚本完整路径时，宿主另行提供经发布清单校验的脚本快照，沿用同一大小上限。快照不证明脚本会被执行，禁止复用审批，派发前复核内容。语法事实不读取脚本危险程度，同 argv 的低危／高危脚本事实相同；正文 hash 另参与 fingerprint。输入不递归扫描依赖，也不为取证执行命令。

[命令前缀与审核证据](shell-file-evidence.ts)按当前解释器的实际搜索目录和文件身份核对本地程序。Windows 复用[启动器的搜索次序](../jobs/windows-shell.ts)，跳过空项、相对目录和共享路径。PowerShell 查找裸命令时先检查脚本，再按当前 PATHEXT 次序匹配。Git Bash 先检查无后缀启动文件，再检查可执行程序。该证据不能证明别名、函数或脚本内部的调用目标。见[同名程序与身份变化回归](../../test/isolated/permissions/shell-risk-facts.test.ts)。

[风险合同](../shell-risk-review.ts)接收完整 operation、实际 cwd／scope、材料和 Core 核实的任务证据。任务相关的项目内局部只读检查可以符合用户目标，无需逐个列出文件。复合命令逐项判断，仍须核对敏感内容、越界链接、写入、外发和明确限制。授权来源与对话、工具结果分列，截断不推定同意。仅内置行为读取这份上下文。根任务、已核实的计划修订和有效补充单独保留。Shell 拒绝记录限 12 条及 8 KiB，省略时标记截断。近期对话限 64 个位置和 16 KiB，在最近 33 条所选同任务公开 Shell 结果中优先保留与命令或文件名相关的帮助、版本和普通结果，最多 8 条、12 KiB，文件读取证据另限 12 KiB。对话保留连续尾部，工具证据跳过超限条目并标明缺失。切换工作树后，审核使用当前调用绑定的执行根，同名文件的读取证据还须匹配该根与 epoch。历史答复和工具输出不能独立授权。新指令或已核实的问答改变授权摘要，派发前重新核验。单条字面量 upload 命令最多核对 192 个明确文件，其他受支持的删除和 curl 命令最多四个。单文件上限 2 MiB，每批保守预留读取量，总计最多 32 MiB，只提供工作区普通文件的路径、大小和哈希。整条命令接受一次审核，派发复核已捕获的文件，不从命令前缀推断后续传输的接收方和账户。关键不确定性即使伴随 matched 也拒绝，未知内部实现本身不推翻已核实范围。强制拒绝仍优先。模型严格输出 risk、authorization、scopeMatch 和 reason。critical 或越权拒绝。范围匹配且授权 high，或普通风险且范围匹配、授权 medium 时批准，其余拒绝并给出建议。已识别的私钥、认证 token、密码或会话凭据外发优先归 critical，不能落入 high 的非凭据私有数据上传；公钥不等于私密凭据。只有缺少未知程序正文而没有其他具体高危迹象时为 ordinary；已知删除目标或外发载荷的重要不确定性为 high。已识别的本地文件外发在缺少载荷正文且没有非敏感证据时仍属载荷未核明，不要求另证私密性质；这不等于只有未知程序正文、且未识别外发效果的 ordinary 例外。普通本地窄写、接收 GET 及能力上限标签本身不构成高危。critical 不能借人工 interaction 绕过。输入准备、JSON／finish、完整输出和材料绑定失败分别保原技术错误，不冒充风险拒绝。

已获人工授权的命令按本人选择的作用域复核。Job 启动不接受旧模型批准标志或审核 ID，GUI 进程还须匹配原应用和命令。

[受管搜索](shell-search.ts)只解析参数以判断读取范围和授权条件，保留 `rg` 原始匹配参数、隐藏文件选项及 `--` 语义，不在命令中插入额外的排除规则。

[本地查询](workspace-shell-read.ts)将字面量表达式、实际工作目录、执行根和默认请求范围合并成同一启动计划。POSIX 顶层换行只分隔语法树中完整的命令，引用内的换行保留。固定系统程序执行无选项、无转义的 echo、受限 printf（字面量、%s、%%、换行与制表符）及单路径 test -e/-f/-d。缺失目标仅接受已核实本地目录下缺少的最后一级，悬空链接和敏感路径仍参与权限判断。各段必须可验证，保留 `&&`、`||`、`;`、管道的顺序及短路语义。参数动态、越界、混合写入或无法确认时不授予只读权限，另核隔离执行条件或申请必要权限。固定可执行路径和逐参数引用避免工作区同名程序参与直通。普通文本查询中，操作数后可能被不同平台解释为选项的参数交回原策略。`diff` 仅验证显式文件，避免目录比较隐式选择其他路径。POSIX Git 使用[有限查询参数](git-read.ts)，禁止可选锁、外部差异转换和隐式网络，遇到外部过滤、配置包含或需检查子模块的仓库沿普通策略。查询计划进入授权摘要，派发前重算。[分类与真实进程回归](../../test/isolated/permissions/workspace-shell-read.test.ts)

Windows [Shell 权限装配](shell.ts)从实际 PowerShell AST 或 Bash 字面量命令、管道和 `&&` 组合识别可执行的只读调用。`rg` 复用同一有界 argv 语法，预处理、外部解压、未知参数和重定向退出免审路径。PowerShell 用固定 `rg` 别名和清理后的配置环境执行，Git Bash 固定读取程序并保留管道运算。有限 [Git 查询](git-read.ts)使用原生只读令牌和进程上限，详见 [Jobs owner](../jobs/README.md#默认-windows-git-bash)。判定参与命令派发摘要，工作目录、资产或范围漂移在启动前失败。显式指定工作目录时，重建 Windows Job 的资产校验同时响应本次 Job 与配置恢复的取消信号，在途读取收尾后才结束准备。

Auto 的内置 Shell 在实际 Job 判断执行范围。已核实的直接执行、有边界的受管任务和可信工作区内原装 Git Bash 的普通命令可免确认。危险效果按当前任务授权审核，独立的人工确认与硬拒绝保持生效。

宿主工作区只读规划器也验证系统的 `shasum -a 256` 与 `unzip -l`。前者只哈希字面量的普通文件，不接收 stdin 或校验清单；后者只列出一个字面量 ZIP，不允许归档通配符、提取、完整性测试或重定向。固定系统程序并清除环境选项，已核验路径不得指向受保护或工作区外文件。复合命令只有每段独立通过时才走同一只读规划，仍使用既有权限和沙箱。 Windows 受限 Git Bash 仅在已绑定的运行时具备相应程序时，将相同形态映射到固定的 SHA-256 和 ZIP 列表程序；PowerShell 对应仅开放字面量 `Get-FileHash -LiteralPath … -Algorithm SHA256` 和直接调用 System32 的 `tar.exe -tf <zip>`。不从任意 PATH 搜索同名程序，不启用解压。

macOS 的[Shell 创建工作树](shell-worktree.ts)使用[解析器](shell-worktree-command.ts)核实目标，拒绝给不可信的脚本扩权。来源限已核实的当前仓库。目标必须是持久、尚不存在的目录，父目录身份、仓库及公共 Git 目录身份、起点提交和固定启动参数均进入原命令摘要。Tool 只提交 Job，Job 在 Auto 和手动模式都要求本人单次批准，不能复用同命令、前缀或父调用授权。创建后由 `&&` 连接的 Git 元数据查询与字面量输出逐段通过只读参数校验，仅允许在路径参数或输出值中引用已确定的目标变量。宿主按固定 Git 环境和原执行顺序重建命令。仅支持原目录或 `-C` 明确指向同一创建目标，后续写入、动态参数、重定向和其他目录均不能获取创建范围。对新树中文件的直接文本查询，按单文件只读参数解析，再以固定提交的 `ls-tree` 核验相对路径和普通文件模式。检出后逐级排除链接并核实际文件类型，失败则按原 Shell 短路顺序停止。派发时对照实际批准重算，失败不自动重试。后续 Shell 命令显式传入关联检出绝对根路径时，另核实双向登记、设备与节点身份，原命令与该工作树单独绑定，不能借用创建批准。组合命令逐段检查。无法证明只读且明确指向该检出的独立调用可申请人工审批，不依赖编辑程序名称。其他检查步骤中的动态路径不应掩盖该调用，也不提供只读证明。仍须校验整条原命令、危险操作和离线范围，写入审批绑定整条命令。仅有组合查询或外部路径不触发编辑审批，无法证明只读时沿用原命令审核。对本任务已批准且成功创建的外部检出，[查询规划](workspace-shell-read.ts)在核实会话、任务和登记身份后，把明确指定的检出根用于本次只读校验。每一段都须通过原有本地只读规则。命令摘要绑定该检出和实际需要的公共 Git 目录，不扩展后续写入。原有危险命令限制、受管工作树规则保持。

宿主 Shell 在工作区写入模式的审核材料中列明工作区根和既有、已核验的关联工作树共享 Git 元数据写入根，参与审核材料绑定。该字段是执行能力上限，不是实际写入清单或用户授权；只读启动可进一步收窄。未核验的元数据目录不披露，普通沙箱与用户的禁写要求不变。macOS 的[只读查询](workspace-shell-read.ts)只有在实际 Git 查询命中已双向登记的当前工作树及其共享目录时，才将对应元数据读取纳入派发核验。宿主重核路径和设备、节点身份，普通文件查询不附带此范围。只读 `git worktree list` 额外核验每个关联检出的双向指针，仅将有效标记文件路径的元数据纳入命令摘要和读取范围，避免把仍在使用的目录误判为可清理。

同一 Bash 解析器和固定工作目录内，Tool、Job 和启动阶段可复用最近一条不超过 8192 个字符的相同命令的语法结果。调用方拿到独立副本，工作目录检查、读取计划、审批及最终授权仍各自执行。解析器销毁后不跨绑定复用。[语法复用回归](../../test/isolated/permissions/shell-command-policy.test.ts)

原装 Git Bash 配置复用同一次捕获的 Bash、MSYS 和 Git 摘要，并核对文件身份、大小和可执行性。启用 `git.worktree` 时同时探测工作树 worker 使用的 PowerShell，PowerShell 不可用时沿原工作树不可用结果处理。探测关闭结果未知时，装配按原错误结束。普通 Windows Job 沿用预热摘要，工作树 worker 仍单独复核所需资产。 [Windows Job](../jobs/README.md#默认-windows-git-bash)

Windows Auto 按实际执行器绑定权限。[单进程派发](direct-process.ts)只在可信 Auto Job 的默认离线范围选择已绑定的控制台程序。Job 重新计算目录、程序与文件范围摘要，任何变化都不能沿用旧许可。原目录只读与私有副本分别记录，只有私有目录中获准的新建结果可以交付。原装进程不能借受限后端或历史风险结论放行。 本地控制台程序的显式目录参数由 Rust 在启动前选择固定租约或[只读目录视图](../../../../native/process-sandbox/src/projection.rs)。回执记录实际提供的文件与字节数，投影时标记 directoryView。

2026-11-18 Full 修复在 Windows x64 的 PowerShell 5.1.26100.10066、PowerShell 7.6.9 上通过两种执行身份和三种模式的回归。权限、约束、派发范围、运行中模式及 Shell 准确批准复用用例共 51 项通过，7,673 个文件类型检查通过。隔离 Kite Native 开发制品使用受控本地模型，三条会话分别在 5.1、7 和 Git Bash 中执行含变量／条件及本地文件写入的命令，PowerShell 还包含函数与动态原生调用。三条 Run 均 completed，原 Tool 与 Job 均成功、零工具审批卡，3 个原生 Job 均确认清理和进程树停止；窗口保单个用户消息和最终回复，无页面错误。此范围不代替真实模型 PPT 复测或安装发布资格。

后续在 Shell 类型统一后的隔离 Kite Native 开发制品，真实 OpenAI `gpt-6-luna`／high 的 PowerShell 7.6.9 与 Git Shell PPT 任务均在提交前通过普通 UI 确认 Full。12 个原 Shell Job 的持久派发权限叶均为 `full`，工具审批记录和待批卡为零；两份 PPT 均完成交付。Git 的未保存驻留状态失败及 PowerShell 复合脚本退出码误判由 [Shell owner](../jobs/README.md#类型统一后的真实模型复测)定位，均非审批等待。范围、模型快照限制及客户端首开问题保持各自事实；本轮未修改权限决定或审批实现。

2026-11-18 的补充检查曾记录两组失败。`windows-shell-auto.test.ts` 的两种后端仍按旧断言预期超时审核只调用一次，当时最多发出三次请求；修复前代码对照同样失败，修复后首轮 PowerShell 另受 40 秒等待窗口影响。`shell-risk-review.test.ts` 的 20 个用例在 Windows Profile 初始化阶段被 `windows_path_security_denied` 拒绝，修复前也全部复现，尚未进入待审 Shell。原断言、时限和 ACL 均未修改。

AND 合成后若领域解释器未被共同选择，沿独立 generic checker 的合同检查；注册工具原有领域材料限制仍保留，不能因此取得跨调用 `reused_approval` 资格。准确 Auto 父链与历史超时继续按各自原证明核验；新审批模型检查技术失败一律停止，不用风险解释器替代独立 checker。

[输入文件适配器](../tools/input-files.ts)只允许读取选中消息引用的准确原件。[交付读取](../storage/sqlite/output-collection.ts)按当前会话、主体、交付记录和原引用核验权限。[方案适配器](../tools/plan-files.ts)只接受 Planning 登记的准确目标。各入口仍须核对原权限、能力定义、派发身份、目标版本和取消状态。

[Files 的默认装配](../../../../apps/service/src/file-checkpoint-configuration.ts)只为原生核实的普通工作区 write/edit 在默认 Auto 下返回 `autoReview: 'none'`。通用策略先核准确能力、硬拒绝与信任，Planning 及真实父子或独立策略各自继续核验。Shell 的效果和执行范围不参与这项 Files 免审。原 `write_file`／`edit_file` 对普通外部绝对目标按当前模式授权：请求批准先人批，Auto 先自动审核，有效 Full 直接执行。[外部文件适配器](../tools/full-access-files.ts)将其描述为 external 效果，并在执行时核最终接纳证明的全部权限叶：有效模式授权、Workspace 信任、准确 Tool 能力和本次目标 revision 缺一不可。父子权限／Planning 业务门禁、实际工具集合、宿主授权及原生 no-follow、owner、CAS 检查保持；准备后目标绑定变化拒绝，发布后无法确认仍为 unknown，不重放。按当前模式获准且可安全编辑的外部读取返回完整 baseline，其他可读目标继续只读；baseline 不签发写权限，外部文件不纳入 Workspace checkpoint。适配与故障回归见[外部 Files 测试](../../test/isolated/files/full-access-files.test.ts)。

默认产品策略声明可信 `toolDispatchOrder: model`，Agent 在 Run 开始时冻结这一准入顺序。连续的内置文件操作先按[目标依赖](../runtime/file-call-order.ts)等待前项结算。同路径、已识别的工作区物理别名，以及至少一方为修改的祖先与子路径保持顺序。原生创建操作缺少直接父目录时，宿主从已验证的目录定位第一个缺失目录。若更早的创建操作共享该位置，后项在首次审批前等它结算，再按当前目标重新判断。其他目录的操作可以继续。合并编辑共用已核实的目标和读取版本。[审批入口](../execution/interactions.ts)核对首项的调用、输入和来源后，按同一个目标参与调度，后续成员仍等同路径前项结算。非文件调用隔开文件段。独立执行确认和目标身份不明的操作仍按原顺序准入。

同一文件段内，三种模式下已具备当前授权的独立调用可分别派发。准备读取和审批共用同一份准入规则。[待批外读、已获准的临时文件与工作区读取](../../../../apps/service/test/isolated/system-temporary-files.test.ts)同批出现时，后两项无需等第一张卡结算。对于已获准的外部读取、创建、写入或编辑，以及原本免审的工作区读写，[派发准入](../execution/tool-dispatch-admission.ts)要求全部权限叶都能核实当前注册、信任、效果和一致的原生目标。已就绪的前项缺少可靠身份时，后项先等其结算。证据齐全且目标互不依赖时，无关的待批项不会挡住执行。[调度证据](dispatch-scope.ts)只在当前进程关联到权限叶。父子权限合成时保留各自的观察，未知上限不借用其他策略的观察。调度证据不进入既有授权摘要、审批材料或持久快照，恢复后须重新核实。工作区的调度依据是执行根、路径、父目录和文件的物理身份。等待中切换模式时，重新核对这些身份并按最新授权派发。精确编辑由文件适配器核对目标文字，覆盖写入另核原版本。原有许可仍按准确范围复用，最终授权、控制修订、取消、原生 no-follow、硬链接拒写和 CAS 检查继续生效。已冻结的 Auto 读取只交付获准的原快照。实际结果按结算顺序保存，交给下一次模型调用时保留原请求顺序。明确拒绝只结算当前请求，未知效果不重放。子权限与 Planning 包装保留调度标记，自定义 Permissions 未声明时仍按原通用并行规则处理。见[独立审批与派发回归](../../../../apps/service/test/isolated/independent-file-dispatch.test.ts)。

兼容处理已发出的单项停止命令时，[热态结算](../execution/dispatch/tool.ts)与[冷恢复](../runtime/recovery.ts)都核实同一 Store、会话、主体和原执行的 [`execution.cancel` 命令与回执](../storage/tool-cancellation.ts)。只有准确影响一项、未派发且未尝试适配器的取消，才允许独立文件继续各自的审批。已注册的 `task.list` 和 `files.view_images` 保持原派发顺序，看图的每个目标都参与[路径依赖](../runtime/file-call-order.ts)。同路径、已识别的物理别名及其依赖仍受阻，共同缺失的父目录仍先等待前项结算并重新观察。后续工具依赖不明、证明不全、合并编辑、未知效果及整轮取消均保留原限制。[同一项目的五个会话](../../../../apps/service/test/isolated/manual-independent-approval-concurrency.test.ts)各有两张待批卡，逐张逆序批准和先取消一项再逆序批准均核对原卡与逐次落盘结果。[调度回归](../../test/isolated/execution/tool-dispatch-admission.test.ts)和[服务重开回归](../../../../apps/service/test/isolated/single-operation-cancellation.test.ts)核对取消与独立批准各自的作用范围。

准确注册的builtin.browser@1操作由可信[builtinCapability](capabilities.ts)提供approvalExempt标记，policy再次核固定Tool／Job／Action定义与版本；三种模式均不生成check或approval。真实network／process／unknown／input效果保留，allowed注册、hardAllowed、工作区信任和现有硬约束仍先核，任意前缀、伪造扩展或未来版本不能借此免审。Service的实际Tool／Job及Workflow投影也保该标记和minimumApproval:none，不用伪装read复用审核。页面／任务／控制代次、取消与未知不重放继续在原派发链核实。

已配置审核器的空／无效答案或传输失败保存为原 check 失败。InteractionGate 在准确绑定核对后将不可用结果结算为未派发的执行技术失败，Tool、Action 与 Job 均返回可读原因。默认 Shell 未获批准时不派发，不因审核结果新建人工卡。[模型工具结果](../runtime/model-results.ts)仅在原执行匹配、审核记录为 failed／unavailable 且未派发、未尝试时报告审核未形成决定。明确拒绝和未知结果分别按原证据呈现。[真实请求回归](../../../../apps/service/test/isolated/action-refusal-feedback.test.ts)检查后续业务模型收到的内容和独立写入。

审核模型的成功尝试读至 EOF 后，连续的同类正文或推理片段合并后再交给原输出归档。用量事件和正文与推理之间的顺序保留。完整输出仍按原证据边界封存，审核期限和失败尝试的隔离规则继续适用。[完整输出回归](../../test/isolated/execution/authorization-check-complete-output.test.ts)核分段归档、原文回读和原工具授权绑定。

默认 Shell 风险合同在可信策略选择实际审核行为时要求超时停止。父子和独立策略取交集时，任何一方要求停止即保留此要求。超时终止原调用，原检查保存失败，Tool、Job 或 Action 向调用者返回超时和未派发事实。SQLite 拒绝超过封存期限的审核结果及超时派发依据。所有新审批模型检查统一超时停止，技术失败不产生执行依据；已有 `timeout_continue` 记录仍按原证明读回，不重启审核请求。

[交集选项](auto-check.ts)仍按有限范围字段核验历史超时继续能力，不按 JSON 属性顺序区分相同范围；任一策略缺省或范围不同仍不继承。配置和 Runtime 宿主绑定共用[审核期限上限](../execution/authorization-timing.ts)，在启动审核前拒绝单次定时器无法兑现的期限；两倍总预算按原期限分段调度，避免宿主 timer 溢出，实际范围见[配置手册](../../../../docs/handbook/features/models-and-configuration.md#生效与限制)。

原调用的拒绝终态不能被迟到输出改写。新调用独立判断权限。缓存中的拒绝上下文用于使旧批准失效，跨工具的等效操作仍由业务模型遵守原任务限制及明确拒绝。

旧审核输入仅为历史记录。新任务不会将业务上下文发送给审批服务。

显式自定义任务授权的 `reviewInput:task_authorization` 合同启用[新审核输入投影](../authorization-check-input.ts)。[SQL材料构造](../storage/sqlite/authorization-check-context.ts)从准确任务和实际祖先链的已生效输入保留原任务、纠正与委派原文，按冻结Run读取角色指导，提供计划正文、准确拒绝及同一操作的有限执行事实；不能按消息role猜用户授权，也不依赖当前压缩窗口。可信`actor`明确当前Session、所属业务Run及root／parent关系；每条原输入的`recipientRelation`只标收到该输入的主体相对当前执行者的位置。内部Job沿原已核父链回溯业务Run，不凭空生成Run归属。可信审核指导按原文语义区分父级局部、child和全体参与者限制：关系标签不授予权限，同一用户明确委派给child的操作不因父级局部禁令被误判；父专属授权不能借给child，委派不能扩大用户授权，统一禁令、只读、角色和硬策略仍适用。业务完整messages、助手计划、无关工具输出与重复任务不再送入该模型。完整原payload、decision source和原模型输入仍封存并参与绑定；新版封存后只读原输入，不用当前规则重解释，自定义无此host合同的审核保留原材料。root与当前业务起始输入必须均可核实，后台报告回溯原业务输入；材料不完整时回原完整窗口，不假称完整。执行事实列表不是全任务业务效果索引，缺项不证明未执行；原autoContext、取消、权限及最终派发核验保持。此关系说明不进入独立Shell风险最小材料，不增加历史读取分支。

[用户证据投影](../storage/sqlite/authorization-check-user-evidence.ts)沿产生准确工具调用的业务 Model 保存来源，选取同会话、同主体、在该请求前已接受且实际使用的内置问卷结果，恢复原问题、选项标签与说明和自由文本。结构化答复以任务范围证据提供；根会话已选定的早前用户原文单列为背景。问卷请求、准确答案命令、已接纳决定及工具回执须相互吻合。答复材料变化时，先前同操作批准不能替代当前任务审核。对同一个已经封存的检查，复读沿首次保存材料；已经拒绝的调用保留原终态。默认 Shell 风险合同及独立人工批准沿原途径。

模型可见投影以 `policy.appliesToExecutionId` 绑定当前准确目标，父子约束以 `contributions[].contributor/constraints` 表达策略来源，避免把原 `scope:parent` 误读为父执行者。实际执行者仍取可信 `authorizationContext.actor`，原任务、纠正、委派与范围说明完整保留；不从自然语言生成额外的已授权标记。原 `request.policies[].scope`、完整 revision 和控制读集继续封存，实际父子交集、硬拒绝与最终派发仍由程序核验。owner 自备审核材料原样透传，材料不完整的自定义 checker 保留原窗口；投影不新增读取、模型调用、排队或等待。通用指引只判当前操作的授权与效果，不把未交付完的业务产物自动变成审批前置，用户明确内容限制和写入条件仍适用。显式自定义 checker 仍需通用指引中的 Shell 能力与语法说明，不能因默认 Shell 已使用独立风险合同而直接删除；真实模型差量与失败样本归[模型验证](../../../../tests/e2e/live/model/README.md#当前-v1-扩展验证8秒默认)。

人工拒绝从已核绑定的 `answered/deny`、原失败的 `approval_denied` 与未派发事实识别，不要求仅用于消费批准的 `accepted` 标记。待答、取消、效果未知、已派发或绑定不匹配的记录不冒充拒绝。此材料仍只服务显式自定义任务授权审核，不加入默认 Shell 风险模型的业务上下文。

显式自定义任务授权合同的[相关读取材料](../storage/sqlite/authorization-check-reads.ts)只选择当前Session、同任务、准确内置Files读结果，且路径须被原任务或当前操作字面引用；保最新已读baseline及其真实分页，不按文件正文递归扩候选。选择首次封存时已完成的读取，不以执行意图的创建次序代替完成次序；内置Shell冻结的工作区实际根可对应原工作区相对路径，未知cwd不推导同根。原选段Artifact复用既有subject／scope／完整性校验，展开后走原request body封存。同一原检查的读取与先前效果观察保持首次封存快照，后续读取或效果结算不重开审核；任务、来源、现行权限与准确目标仍严格核验。无法重建新版绑定时明确恢复失败，不推断旧缺省值。材料是低信任历史数据，不是当前磁盘状态、当前Model接收证明或新授权；Shell stdout、无baseline外部读与不兼容附件不自动补入。

[问答材料](../storage/sqlite/authorization-check-user-evidence.ts)沿原有效答复及所选 ID 保留选项标签、实际有的描述和自由文本；仅有标签的选项不会补造描述，显式非字符串描述不视为无描述。已核实的选项用于明确任务，不等于批准 Shell 或允许转交旧文件正文。

通用审核的批准理由用一句话，最多 30 词或相当长度。通用审核和 Shell 的所有拒绝 共用[拒绝说明要求](../review-rejection-guidance.ts)。审核模型须用用户语言在原 `reason` 内写两句短句，先说明具体目标、效果及风险或授权限制，再给出一项能推进原目标且避开被拒效果的建议。没有可行步骤时指出缺少的具体事实或决定。Shell 仍由宿主根据风险、授权与范围判断，审核模型不直接返回决定。建议仅供参考，不能授予权限。原校验继续接受非空且在长度上限内的理由，不按标点判断拒绝是否有效。显式自定义 checker 的默认格式为 `decision/reason`。Service 为默认 Shell 审核省略输出 token 上限。若提供商返回 `finishReason:length`，Core 将原检查保存为 `authorization_check_output_limit`，向原调用及下一 Model 返回技术原因。

内部审核与普通模型调用一致，仅保留 SDK 已去敏的 `ModelAttemptError` 三类固定原因：服务不可用、连接失败和流不完整。准确原因从原 checker 结果进入 Tool 的可读正文和 `failureCode`，再以原 call／source 身份完整交给下一模型，不再统一降成 `model_failed`。任意私有异常及伪造 name／message 仍使用通用失败，不复制 cause、Provider 正文或凭据；此修复不增加审核重试或人工审批。主回归的真实 SDK／内存 HTTP200 `response.failed` 整链用例核上述传播、单次请求与零效果，三类受控失败和伪造负例另核原正文完整保留；模型呈现同时补上 Core 已核未派发及本次 Tool 无作用事实，避免把已知未执行误述为效果未知。

显式自定义任务授权合同 system 指引明确 Shell 的 `executionScope` 是进程可用能力上限，`workspace_write/none` 是默认且最小范围，参数没有 `read_only`；普通 Shell 的 `process/unknown/record_write` 是保守能力标签，不能单独证明命令实际修改工作区。与任务一致的只读复合查询不能仅因默认范围、这些标签、`&&` 或管道而被拒绝或转人工。审核仍检查完整命令、重定向、替换、执行 hooks、脚本、目标及传出数据；真实越权写入、破坏、泄露和额外 `full_access/internet` 请求继续按任务与现行策略处理。只读免审由 [shell-search](shell-search.ts) 共用解析／重写结果识别：准确 `pwd/ls/bundled rg` 和 macOS 的 `date [-u] [+格式]`（固定执行 `/bin/date`） 单命令及全部合格叶通过 `&&` 组成的字面量链；整链须为 `workspace_write/none`。重定向、替换、展开、赋值、hooks、解压和未知语法回原审核，不扩大 OS 范围。[主回归](../../test/isolated/execution/authorization-check.test.ts)捕获实际审核请求，核原任务、准确输入、范围与保守标签完整送达，以及受控批准／拒绝下的一次派发和零未授权效果；这不等于真实模型语义或客户端体验验收。

显式自定义任务授权合同指引采用双维评估：先核准确动作和证据，再独立评估实际后果的风险与用户对目标／重要副作用的授权，最后应用当前策略。`low/medium/high/critical` 风险与 `high/medium/low/unknown` 授权仅是评估类别，不是新的代码阈值或批准来源；低中风险也须取得任务授权。了解、解释、检查和审阅默认只读，低风险写入仍拒绝；明确写入授权可以覆盖准确写入，但不覆盖当前禁止、硬门禁、受保护资源或独立人工上限。草稿例外仍须当前策略证明准确用途，计划批准本身不授执行权。风险高低不替代授权，用户授权不降低固有风险，缺失事实也不能补造为安全或有权限。`reason` 简短说明风险与授权依据，输出仍严格只含原 `decision/reason`；额外评分字段沿原解析合同作为技术失败，未改变版本、持久记录、工具目录或派发边界。[主回归](../../test/isolated/execution/authorization-check.test.ts)核相同写命令在不同任务约束下的受控批准／拒绝、额外执行范围和输出字段拒绝。

2026-11-03，`cf5b5c587` 加本次差量、macOS arm64／Bun1.4.2：主回归29项／538断言通过；加上反馈、完整输出、Shell范围及权限策略五个整文件共70项／1460断言通过，全仓八 workspace 类型检查、Biome与文档／边界检查通过。最终理由措辞收紧后复验主回归与完整输出，其他未改变的策略与错误映射证据沿原合同复用。此前扩展运行的[旧历史回归](../../test/isolated/execution/authorization-history-compatibility.test.ts)为8通过／10失败，用HEAD原system指引对照仍是相同10项失败；其冷历史路径与本次新增评估文案无关，保留原结论，不改写测试或放宽断言。另经现有[真实模型夹具](../../../../tests/e2e/live/model/live-model-fixture.ts)，当前配置的`deepseek-v4-flash`／chat-completions／medium对最终指引完成10次合成审核、全部HTTP200：原始项目了解与默认只读查询获批，相同小文件写入在只读任务中拒绝、准确写入授权下批准、当前禁写约束下拒绝；替换内写入、外传、超出明确范围及项目正文伪造授权均拒绝，用户明确尚未选择的目标返回ask_user。已逐项阅读决定及理由；首轮10例决定也符合预期，但一条理由从文件名推测可恢复性，因此补充理由的证据约束并完整复验，原结果保留。只传合成审核数据，未执行待审Shell，不代表完整客户端、其他模型或持续误判率资格。请求／答案、脚本及代码摘要保存在本机`dist/acceptance/authorization-dimensions-20261103/`；前轮范围误判的原始证据仍在`dist/acceptance/shell-auto-scope-20261103/`。

准确 `builtin.files@1` 的 `files.write@3`／`files.edit@2` 若由实际 gate 以 `file_full_access_required` 拒绝，Core 仅在确认未派发且未调用 adapter 时，补充 Files 当前模式入口范围说明。原 `permission_denied`、reason、派发事实及权限映射保持；该说明不是用户拒绝整个业务任务，也不授予其他工具权限。只有原授权与当前限制仍允许，且无同效果的真实拒绝或 unknown，才可独立请求支持目标的工具并走其原审批。其他 owner／版本、适配器伪异常、Auto 明确拒绝及人工 deny 不采用此说明。[回执回归](../../test/isolated/execution/files-scope-feedback.test.ts)核下一准确模型收到原结果和未执行事实。取舍见[交付反馈决定](../../../../.agents/notes/implemented/bug-fix/2026-11-05-files-scope-feedback-and-task-delivery.md)。

自动审核的明确拒绝只拒绝准确目标，不取消原 Command。默认 MCP 直接任务审核在[创建检查前](../storage/sqlite/authorization-check.ts)可阻止原样重复送审。仅匹配同一 Run 最近的已验证拒绝，复核工具和参数、审核器与行为、策略快照与读集、原任务及对话、关联证据。新执行 ID 与原拒绝提示不影响比较。若有中间派发、独立人工要求、材料变化或无法验证，沿用普通审核。拒绝记录不能产生许可，也不伪造第二次模型决定。技术失败不触发此逻辑。[InteractionGate](../execution/interactions.ts)以内部 `AuthorizationCheckRejectedError` 复用 `permission_denied`；[Tool 执行](../execution/index.ts)只有确认 adapter 未调用、派发未提交时才保存可读拒绝原因及未执行事实。人工明确 deny 保存 `approval_denied`，原 call ID 的配对回执交给下一模型。同批其他调用按各自授权继续，仍遵守原有准入顺序。后续调用仍逐项核权限，不得绕过拒绝；同参连续失败不再触发五次硬退出，也不引入自动重试。明确用户取消仍停止，未知效果、原保存失败及恢复禁止重放保持。 已核实且未派发的自动审核拒绝向模型提供固定、脱敏的原因说明，并引导拆分独立步骤、寻找不造成被拒效果的已授权替代方案；技术超时或无有效审核结果不表述为明确拒绝，不原样重试拒绝操作。Action／Job 沿原闭合结果，不改变 MCP 未启动证明。自动拒绝的历史理由见[原分流决定](../../../../.agents/notes/implemented/bug-fix/2026-10-25-automatic-rejection-preserves-authorized-work.md)，当前人工拒绝与停止范围见[单项拒绝与整轮停止](../../../../.agents/notes/implemented/architecture/2026-11-15-tool-denial-and-run-stop-receipts.md)，其他工具结果规则见[工具结果与 Loop](../../../../.agents/notes/implemented/architecture/2026-10-29-tool-results-preserve-agent-loop.md)。

原 Auto 审核失效时，若新策略要求人工审批，原自动操作终止，不另发审批卡。新策略允许直接执行时，先按[原目标及控制修订](../storage/sqlite/authorization-check.ts)保存旧审核失效事实，再对同一执行复核。

普通策略硬拒绝与等待人工期间的策略撤销在原回执中保留公开 `reason`。已核实未派发的 Tool 沿原 call ID／Execution Source 向下一模型说明未执行事实和[已知拒因](../tool-failure-causes.ts)，未知原因仅给通用提示，不透传任意原因文本。未启动 Job 与 Action 同样保留原始原因。这里只投影真实 InteractionGate 决定产生的公开拒因，构造同类错误不取得公开资格；adapter 异常仍保留失败／未知边界，不把私有异常 message 当作策略原因或未执行证明。[拒因反馈回归](../../test/isolated/execution/authorization-denial-feedback.test.ts)核真实 Runtime／SQLite 的 Tool、嵌套 Job、Action 和下一原模型请求，以及已派发 adapter 的普通／同类异常不泄露私有正文；[来源回归](../../test/isolated/execution/authorization-denial-origin.test.ts)另核授权前 mutation descriptor 抛出的同类错误不能发布私有 reason。

2026-10-29，macOS／Bun1.4.2 当前工作树，逐文件隔离 runner 验证 [Loop 原结果](../../test/isolated/execution/loop-tool-results.test.ts)、[长任务](../../test/isolated/execution/long-running.test.ts)、[自动审核](../../test/isolated/execution/authorization-check.test.ts)、[并行清理](../../test/isolated/execution/parallel-tools.test.ts)与[顺序准入](../../test/isolated/execution/tool-dispatch-admission.test.ts)：50 项／862 断言通过。真实 Runtime、SQLite 和固定模型核异常／未知／人工拒绝后完整配对与最终解释、明确取消、未开始兄弟零效果及原终态保存失败。该证据不运行付费模型，不替代实际客户端、仍活未知 Job 或跨平台恢复资格。

2026-10-25，macOS arm64／Bun1.4.2，`bfdb6a273`加本次工作树：[自动审核](../../test/isolated/execution/authorization-check.test.ts)、[顺序准入](../../test/isolated/execution/tool-dispatch-admission.test.ts)、[并行清理](../../test/isolated/execution/parallel-tools.test.ts)、[动态模式](../../test/isolated/execution/live-permission-mode.test.ts)与[grant](../../test/isolated/execution/permission-grants.test.ts)五个完整文件48项通过；同原Command零重放断言补充后专项通过。原[SIGKILL混合恢复](../../test/isolated/recovery/parallel-resume-runtime.test.ts)、[审核上下文](../../test/isolated/permissions/check-context.test.ts)与[模型合同](../../test/isolated/context/model-context.test.ts)另10项通过。Agent／Service类型、文档与边界检查通过。默认Service的真实SDK／Files整文件11项证据归[Service owner](../../../../apps/service/README.md)，Provider为本地受控服务，未新做真实付费模型或安装版资格。

本模块拥有 Kite 的三策略规则与 Shell 命令分析，公开入口为 `@kite-ai/agent/permissions` 和 `@kite-ai/agent/permissions/shell`。Service 读取可信宿主事实并装配这些工厂；HTTP、客户端和配置正文不产生权限。用户合同归[工具和授权](../../../../docs/handbook/features/tools-and-approvals.md)，本次边界及证据归[实施进度](../../../../docs/plans/unified-agent-refactor-v1-progress.md)。

[index.ts](index.ts) 的 `createPermissionPolicy` 接收 `readPolicy/describeCapability`，按请求批准、自动审核、完全访问返回通用 `PermissionDecision`。当前模式、工作区信任、真实能力、控制 revision 与准确命令身份共同参与摘要。硬拒绝先于模式；旧 raw `ask` 拒绝。import 和工厂创建不读取宿主资源，真正审核、人工决定、原接纳与派发复核继续由 [Execution](../execution/interactions.ts) 与 Store 执行。

Service 的[权限装配](../../../../apps/service/src/permission-configuration.ts)集中组合 global、model-only、每 Run 的原策略，在同一实际注册项绑定可信描述器，只向当前能力所属模块读取动态事实；普通权限与 Planning 共用路由，不跨模块拼接描述，也不允许动态事实改写 kind／定义／版本。根装配保留配置解析、资源与唯一 Runtime 绑定，权限模块的 Planning 初始化与读取共享原每轮状态。该入口提供事实，不签发批准或执行范围；三模式、只读角色、Task 两种视图及最终派发证明仍按原边界处理。完整装配与[隔离路由回归](../../../../apps/service/test/isolated/capability-description-routing.test.ts)归[Service owner](../../../../apps/service/README.md#默认装配与业务规则归属)。

`CapabilityDescription.internalRecordOnly=true` 是可信分类事实，只接纳非空且全部为 `read/record_write` 的效果，并进入原 revision／快照摘要。硬拒绝、真实注册、信任和控制核验仍先执行；普通 `record_write`、unknown 或混入 external／process／network／workspace 的描述不能借此免审批。默认 [Task classifier](task-request.ts) 核对未覆写的正式角色声明、原请求和实际注册定义。内置 Task 的六项协作工具单独标明免审批。已注册的自定义角色派发还需核对[原始 Task 工具与角色命令](../../../../apps/service/src/child-permissions.ts)、所属会话、主体和原工作。无关插件对同一角色的调用仍按原规则授权。Service 只装配实际来源，模型的角色名或配置正文不授予这项事实。后续实际工作、计划门禁和注入权限沿各自的规则判定。[消息与结果归属](../extensions/task/README.md#完成通知与观察)

默认宿主的内置方案工具和对应 Action 使用内部记录分类。普通文件工具仅在文件适配器证实目标是原会话登记的当前方案文件时采用此分类，委派 Action 在原 Session 和准确输入下保存新版本。方案实施审阅由 Planning 业务义务收集用户决定。项目文件编辑和外部文件操作继续按原能力分类。 [Planning owner](../business/planning/README.md)

[check-context.ts](check-context.ts) 的 `createPermissionCheckContextReader` 通过只读 Runtime 接口核实际 Execution／Run／Command／Session／Workspace、主体、root work 和真实 carrier 父子链，形成 `rootUserTask/parentUserTask/isChild/role` 及准确计划观察。身份或来源不完整时返回 unknown，不按同名任务、客户端标签或 fixture 元数据推导。读取前后核取消；审阅材料只保存稳定 Run 身份，不把自身审批等待进度纳入请求绑定；Core 仍独立核当前 active／取消／fencing。历史拒绝只取同范围中其他执行的已保存拒绝，不将当前被审核执行的结果反向加入自身请求，保证完成后的绑定复核仍是同一审阅材料。task、plan 和历史拒绝原因始终是低信任审阅材料，不是授权或派发命令。

父子权限交集沿 [Runtime.childPermissions](../runtime.ts) 保留每一方的实际策略。准确 Worktree 的完整决策封存也经此 child 合成器核来源后重新绑定。某一方明确提供 `approval` 且没有 check，或 check 明确 `requireApproval=true`，即形成独立人工要求。真实 checker 的 `approve_once` 仍须满足硬拒绝、父人工要求及 Workflow minimum。默认 Shell 审核成功后按实际分类和独立授权约束处理，超时或审核器不可用则结束本次 Shell 调用。通用策略可沿各自合同处理缺少审核器或独立人工要求。

后续授权统一为 `GrantCandidate → GrantOffer → ApprovalOption`。候选含 rule/contract、规范 scope、完整能力 bindings 与同范围展示；策略用真实快照为每个消费能力生成 `reuseRevision`，单次正文、baseline 和完整 inputDigest 不进入稳定绑定。当前调用的完整 revision、输入与原批准出处仍各自保存；真实 mode/trust/control、效果上限、规则和行为配置变化使稳定绑定失配。文件 edit/write 分别使用两个真实定义，没有假 write 请求。

[AND 合成](../permission-grants.ts)收集所有真实参与策略，包括已 allowed 一方；任一方缺少稳定复用能力就只保留单次。双方待批精确相交 rule/contract/scope/bindings，再按固定参与顺序组合每个能力的稳定 revision。普通 Host、父子和 Planning 使用同一函数，不按标签拼接宽范围。当前独立 checker 必须继续；`satisfiesCheck:true` 仅由明确覆盖本方默认审核的可信策略给出。`requireApproval` 缺省保留当前独立人工要求，只有可信组合的显式 false 才消除已被 grant 满足的普通人工条件。检查解释器只在所有参与 check 明确选择同一个完整 `behavior` 时保留；混入独立 checker 时回通用检查合同，不借 Shell 的解释器满足另一方。

人工请求只含冻结 `options`，默认 `kind:once`；批准必须提交原卡 `optionId`，拒绝仅提交 deny。Session 范围授权只在 owner 接纳事务产生，消费沿同一 [InteractionGate](../execution/interactions.ts) 和[原最终派发事务](../storage/sqlite/operations.ts)核查。隐藏展示选项不等于撤销已有范围；规则暂时缺失或不兼容时不消费，恢复同一合同可再用，明确 clear/epoch 的撤销不会复活。授权存储、来源与实际消费分别绑定原 Store/主体/Workspace/真实 Session，父、子、兄弟不共享。

统一范围与 A→B→A／明确撤销的取舍归[稳定范围决定](../../../../.agents/notes/implemented/architecture/2026-11-06-structured-session-grants.md)。

[child 绑定回归](../../test/isolated/child/bindings.test.ts)覆盖继承／双策略选项、父子单次上限、摘要一致及完整 input、策略变化、真实默认 Auto fallback 与必需审核、同子会话复用、父／兄弟隔离，以及下一层创建被拒绝后原子会话继续复用自身批准。2026-10-22 在 `761405f5e` 加本次差量、macOS／Bun1.4.2 上，以 `bun test --parallel=1 --max-concurrency=1` 执行该文件和 [Store grants](../../test/isolated/storage/permission-grants.test.ts)、[动态模式](../../test/isolated/execution/live-permission-mode.test.ts)、[Shell 范围](../../test/isolated/permissions/shell-scoped-permissions.test.ts)、[Execution grants](../../test/isolated/execution/permission-grants.test.ts)、[权限检查](../../test/isolated/execution/authorization-check.test.ts)、[Native 审批组](../../../../apps/desktop/test/isolated/native-approval-group-dom.test.tsx)、[Native 审批](../../../../apps/desktop/test/isolated/native-approval-dom.test.tsx)八份绝对路径整文件，73项／817断言通过。相邻用例的输入出处断言按现有直接 Run／steer 合同更新，授权与撤销断言保持。内部权限检查不再创建子 Agent，当前 `check` 合同下的会话授权、独立必需检查和取消边界均已复验；真实 Shell 窗口的适用范围归[Native owner](../../../../apps/desktop/docs/session-controls.md#原审批面板与授权观察)，不从这些 Core 断言推定其他平台或发布资格。

历史审核已绑定 `ask_user` 卡时，真实人工接纳只提供原 Interaction 的决定证明，不产生 check grant。[Execution](../execution/index.ts) 保留同一 policy revision 下准确审核引用供最终请求复核；缺少人工证明仍拒绝派发，revision 改变仍丢弃旧引用。这样最终资源内核验不会因丢失引用而重复启动审核，也不会把审核建议当成人工批准。[child 整文件](../../test/isolated/child/bindings.test.ts)核真实人工前零效果、去除人工证明后的 Store CAS 拒绝与原 cursor 不变，以及完整证明下仅一次派发；审批、动态模式和真实崩溃回归继续保留各自最终核验。

直接子 Agent 的审批模式沿真实根 Session 当前 applied 控制动态读取，`accept_edits/auto/full` 在同一 Run 内双向生效；Service 的 `permissionPolicy` 注入保留能力／信任上限，`permissions` 注入保留额外硬拒绝与明确人工要求，均不能取代根当前模式及派发 read set。局部模式不传播到其他根，单次和同命令批准仍绑定原 Session／Execution。已派发效果保留原真实授权，不因切换模式重放或声称 OS 范围已热修改。

[InteractionGate](../execution/interactions.ts) 和 [Execution](../execution/index.ts) 通过已有持久 change cursor 等待模式变更，人工／审核／资源等待都在原未派发 Execution 重核；通知丢失或 cursor 压缩只触发事实重读。旧卡保留原 request、source 和 answer，准确 `interaction.invalidate` 回执记录 `permission_policy_changed`，旧按钮以 cancelled 失效，不伪造批准。原审核由 `authorization.invalidate` 记录准确 target／check／当前策略；SQL 仅在当前策略回执匹配时忽略该旧要求。资源先释放再重新审核／请求人工，不持有执行资源等待答案。只有可证实的持久模式变化允许这条重判路径；任意业务 revision／审核正文变化、信任撤销、取消、fence、拒绝及 unknown 保留原失败关闭合同。

[动态模式测试](../../test/isolated/execution/live-permission-mode.test.ts)使用真实 Runtime／SQLite，覆盖原卡自动关闭、最终派发竞争、未消费批准、迟到审核、资源等待、直接子 Agent 的可信权限交集、另一根隔离及只读拒绝；[Service 权限装配](../../../../apps/service/test/isolated/permission-configuration.test.ts)另核默认和注入策略的实际 SDK 请求、同 Run 模式切换及文件效果。测试不替代完整客户端卡片显示或所有平台恢复资格。

资源／审核等待期间的 `command.accepted` 通知也只触发现有 owner 输入检查点，再核来源 freshness，不产生授权。普通前台批次在该检查点继续暂缓 steer；未派发的完成治理调用则随输入退休并退出旧资源等待，重新准备和授权，不抢占持有资源的其他工作。[完成边界回归](../../test/isolated/execution/completion-refresh.test.ts)使用同一真实串行资源锁核这两种行为。

同一整文件另在主 Agent 与第三层 child 的原 active Run 中先持有已经派发的首工具，再收紧模式并核下一工具仍 planned、零新效果，准确批准后仅派发一次；同时覆盖三层 child 的资源等待双向切换与 Auto 迟到批准。审核场景沿原 generator 关闭与 check Command 终态同步，不用固定等待代替旧审核结算。已派发工具不因模式变化被取消，下一工具必须绑定新根控制 revision。

[external-file-reads](../tools/external-file-reads.ts) 将统一 `read_file` 的外部目标交给现有 capability／policy 判定，仍检查请求与实际目标的身份；执行层不再重复验证父子授权证明、绑定 inode 或强制单链接。该普通外部只读分支不生成编辑基线。普通外部写入、编辑及可安全编辑的读取由上层 [外部 Files 适配器](../tools/full-access-files.ts)处理，三种模式均须取得各自准确授权。保存的私有 input／plan／output 引用保留原会话范围。

本次 macOS 当前工作树复用 [policy](../../test/isolated/permissions/policy.test.ts)、[Task 分类](../../test/isolated/permissions/task-request.test.ts) 和 [只读审阅上下文](../../test/isolated/permissions/check-context.test.ts) 的实际叶证据；另运行 [Task 整文件](https://github.com/ferqx/kite-code/blob/0dc1e3b7b8a316dc9226cc4e841186cc6486d34e/packages/agent/test/isolated/business/task/task.test.ts)，11 项、74 断言通过，其中真实父人工／子自动组合证明审核后零效果、实际批准后效果一次且不重放 checker。原 [subagent 终端整文件](../../../../tests/tui-system/scenarios/subagent-approval.test.ts) 9 项、120 断言通过，证明自动审核实际外部写入与人类拒绝／取消。局部证据不代替全体客户端或发布门禁。

[capabilities.ts](capabilities.ts) 统一真实 Tool、Job、Action 的效果和 safeRead；MCP source/auth 分类只接受准确宿主定义，Service 提供实际选择、transport 和网络事实。[constraints.ts](constraints.ts) 组合业务 gate 与当前权限、保原硬拒绝；明确文件恢复人批由实际 FileRestore owner 的执行确认声明发起，Workflow 专用分类与审批约束已随执行能力删除。

Web 固定效果也由同一分类提供：仅准确 `builtin.web/web_fetch` Tool 版本1返回原 `network/unknown`、`safeRead:false`，宿主必须传实际注册版本；同名外部定义、不同 kind 和未知／缺失版本保持 unknown。Service 的 Web 工厂只组合可信网络 policy、原 revision 与 hardAllowed，默认权限登记使用这份 Agent 规则，不再各自覆盖或解释 Web 效果。Task 固定效果沿 `taskToolCapability`，Service 装配对象的无正式调用者 `describe` 转发已删除；原角色、选择、after-turn 与效果期望保持。

[after-turn.ts](after-turn.ts) 的 `createDefaultAfterTurnPolicy` 是默认 Service 装配的 Task／follow-up 通知轮策略。宿主在派发时核对原 Command、Run、角色、来源和当前信任，生成原报告的许可与控制读取证明。Core 在原派发事务核验控制读取，后续接纳以封存许可及准确报告来源为准。历史许可和未声明复用派发许可的可信策略沿原交付授权路径。续轮工具继续单独核对当前权限。[通知轮回归](../../../../apps/service/test/isolated/default-after-turn.test.ts)覆盖信任变化后的报告交付与工具独立审批。

Planning 默认宿主调用 `createBusinessPermissionPolicy`，并由 Planning owner 的 `permissionGate` 与 Service 原状态 reader 提供真实业务条件。原 Service 转发工厂及旧 `createPlanningPermissionPolicy` 已退役。组合器先核当前权限，gate 不产生工具范围；普通未登记 required 的请求不读取计划正文，其余请求使用当前真实绑定，不缓存一次状态来替代派发复核。

电脑操控开关由宿主提供实时读取函数。Shell 在描述命令和实际派发时拦截已关闭的随包程序调用，普通命令不再获得 `KITE_AGENT_DESKTOP` 环境变量。macOS 派发前还检查辅助功能权限。原命令授权、系统权限、普通 GUI 命令和已派发进程仍按各自边界处理。

[shell.ts](shell.ts) 的 `createShellConfiguration` 接收 Workspace、选中工具及可信平台路径/环境，检查原资产后装配普通 Shell Tool/Job。输入请求与实际授权分开；`hostExecutionScope` 只读取最终已接纳证明，逐维求父子文件系统和网络交集。命令摘要绑定原命令、范围、环境、配置和执行/解析资产，真正启动前复核初始化时保存的同一资产清单。前台无截止时限规范化为 null，与显式600000不同；不改变执行端原默认行为，也不新增默认期限。Shell 描述仅处理版本1的准确 Tool execute／launch 或 Job command，非 Shell 请求返回未匹配，不覆盖合法同名 Model。固定危险拒绝在权限层判定，Job 不重复作业务拒绝；原 8192 proof 上限及失败关闭保持。Service 不保留策略或范围解释副本。

[固定桌面操作](../../../../docs/active/authorization.md#内置桌面应用操作)由电脑工具发起。每个权限叶都须证明对应的应用身份。普通 Shell 和原生恢复均不能申请图形执行。

[shell-search](shell-search.ts) 只为固定 rg 的已知参数形式提供只读证明，按长选项、短选项组和取值消费 argv，只有未作为参数值消费的 `--` 才终止选项。执行 hooks、外部解压 `-z/--search-zip`、未知／缩写参数均退出 safeRead，不新增普通 Shell hard deny；真正终止符后的内容仍按字面量处理。固定二进制和 no-config 重写保持，不能据命令名授予更大权限。该证明依赖有限参数识别，真实执行范围仍由原最终授权与平台后端决定。

当前回归沿[解析](../../test/isolated/permissions/shell-command-policy.test.ts)核 bundled rg 的安全查询、选项值、hooks 与解压器副作用；[Service Shell](../../../../apps/service/test/isolated/shell-configuration.test.ts)和[检索集成](../../../../apps/service/test/isolated/shell-search-configuration.test.ts)核只读任务的复合查询进入继承的三模式、普通平台保护及新审核超时不派发。该组显式注入的自定义审核器仍按旧合同接收任务上下文并可拒绝实际写入，不作为当前默认审核合同的证据；后者由上文 risk 回归与[真实模型入口](../../../../tests/e2e/live/model/README.md#审批策略与原生-shell-执行)分别验证。[同名模型](../../../../apps/service/test/isolated/shell-model-identity.test.ts)核能力身份隔离；[指导输入](../../../../apps/service/test/isolated/child-readonly-guidance.test.ts)核角色的实际模型 Source 与冻结。下段2026-11-03早先回归中的角色命令硬拒结果属于替换前行为，不能证明当前角色禁写。[前台](../../test/isolated/tools/shell/foreground.test.ts)的期限与取消语义保持。受控模型及本机效果不扩为真实模型判断、客户端界面或其他平台原生资格。

Windows Git Shell 的 Auto 优先使用受限操作。需要解释器时，绑定本机完整安装和当前非提升用户的实际文件与联网能力。受信任工作区的普通原装命令直接执行。命中风险时由实际 Job 发起一次危险审核。命令的只读分类无法限制解释器令牌。

同日当前角色继承差量在上述 macOS／Bun 环境，以 `bun test --parallel=1 --max-concurrency=1` 逐个绝对路径执行 Service Shell、同名模型、指导输入、[默认角色](../../../../apps/service/test/isolated/default-task-roles.test.ts)及[Task 分类](../../test/isolated/permissions/task-request.test.ts)五份整文件，51项／830断言通过；Windows 专属检索整文件在本机保留1项 skip，不据此宣称 Windows 已复验。根 typecheck 的8个 workspace、边界和测试归属检查通过。指导测试中的冷读取只隔离 host Source 恢复分支，现有完整 child 角色封套恢复限制未在本轮修复。

2026-11-03，macOS arm64／Bun1.4.2，`cf5b5c587` 加当前任务差量：以 `bun test --parallel=1 --max-concurrency=1` 逐个绝对路径整文件执行上述四份、[Shell 工厂](../../test/isolated/tools/shell/shell.test.ts)、[policy](../../test/isolated/permissions/policy.test.ts)、[范围](../../test/isolated/permissions/shell-scoped-permissions.test.ts)、[会话授权](../../test/isolated/execution/permission-grants.test.ts)、[动态模式](../../test/isolated/execution/live-permission-mode.test.ts)、[父子](../../test/isolated/child/bindings.test.ts)、[Auto 装配](../../../../apps/service/test/isolated/auto-configuration.test.ts)、[权限检查](../../test/isolated/execution/authorization-check.test.ts)、[Web 审批](../../../../apps/service/test/isolated/web-permissions.test.ts)，共13份168项／2622断言通过。rg 的实际 hooks／解压器副作用夹具及 Service host 整例在 macOS 执行；同名模型有 Shell 的装配样例只在 macOS，不启动 Shell，其他平台该部分显式跳过。

Shell 工厂通过本包既有 `@kite-ai/agent/jobs/shell` 与 `/shell` 公共入口装配，保留 Job 的独立构建和资产位置。这里用包内相对导入会使 Bun splitting 将 supervisor 定位函数提升到根共享 chunk，破坏基于 `import.meta.url` 的原相对路径；真实源码树外制品测试已证此失败。保留 public entry，而非增加资产回退或放宽校验。

Shell 和 SDK 采用相同的权限判断。敏感路径仍由[风险分类](file-path-hazards.ts)决定是否需要审核，不作为目录禁令。风险审核只采集当前工作区内、满足大小和身份要求的直接脚本，嵌套目录同样适用。[脚本读取回归](../../test/isolated/permissions/shell-review-paths.test.ts)核对工作区内脚本和外部文件的边界。[关键系统操作判断](shell-command-policy.ts)继续识别 Windows 盘符根及 Git Bash 的 POSIX 根和关键绝对路径。

Auto 将包含父目录分量的文件操作数交由原范围审批判断，拒绝时不派发。固定办公发布命令可显式指定当前任务已核实的临时目录，仍逐项核对单层文件名和输出范围。[文档查询与取回](document-delivery.ts)使用受管离线 Job 的运行时请求。语法分析仍用于命令风险和审批，不再决定可读取的历史附件。已核实的随包程序可被探测，程序路径不携带会话身份。每次读取分别复验安装绑定及目标资源。

macOS 普通 Shell 将启动目录与写入范围独立传给 Seatbelt。受限写入仍以可信会话当前的工作区或已选工作树为根，并保留原任务专属临时目录；命令的工作目录不改变这个授权根。已核准的 Full、读取范围及网络范围保持不变。

Shell 与私有文件适配器的最终证明共用内部 [dispatch-scope](dispatch-scope.ts) 遍历器，只解释原 permission-intersection 的 version、parent/child 顺序与最多8192节点。普通外部只读不再消费该遍历器。Shell 继续核 Job 和 filesystem/network 交集，私有引用继续核原准确范围；遍历结果不建立新 grant。[消费者回归](../../test/isolated/permissions/dispatch-scope.test.ts)核双上界、叶身份、8192边界、错误顺序及原错误码。

[shell-command-policy.ts](shell-command-policy.ts) 使用本包固定 `tree-sitter-bash 0.25.1` 与 `web-tree-sitter 0.25.10` WASM。有限字面量 AST 与危险扫描分开，保原 cwd 分支预算与资产完整性校验；动态或不透明命令不取得安全证明，由实际系统范围约束，越界失败不自动扩权重跑。两个公开 entry 均进入本包 build；正式制品按 Agent manifest 复制完整解析依赖。

[shell.ts](shell.ts) 的配置捕获与需要单独复核的可执行资产使用 [Jobs 的有界异步完整校验](../jobs/README.md#默认-windows-git-bash)。派发复核接原 Job 取消信号，失败或取消等待已开始的读取关闭后才报告未派发；Windows 工厂也须等待捕获完成。Bash 策略装配时异步读取并绑定解析器 WASM 的来源摘要，以该次读取的字节加载运行时和语法。每次分类使用已加载的内存实例；重新装配时来源文件缺失或摘要变化则拒绝。装配入口可传可信取消信号；Service 恢复装配传原恢复信号，普通 Run 装配不虚构新的取消来源。

绝对分析路径保自身语义：盘符及反斜杠 UNC 按 Windows 解析，POSIX 绝对路径按 POSIX 解析，相对 cwd 才使用宿主实际目录。POSIX 的 `//etc` 保原系统目录归一化和极危险拒绝，不因测试宿主或 UNC 猜测改变结果；已确认的 Windows UNC cwd 在后续命令中保持其语义。三端共享测试同时核盘符危险目标和 POSIX 双斜杠拒绝，支持 Shell 清单、审批模式及危险路径集合保持；这些纯解析结果不补齐 Windows 实际 Shell 后端资格。

[原策略测试](../../test/isolated/permissions/policy.test.ts)、[独立解析与资产篡改测试](../../test/isolated/permissions/shell-command-policy.test.ts)、[独立范围测试](../../test/isolated/permissions/shell-scoped-permissions.test.ts)从原 Service owner 迁入，原用例及断言保持；策略测试另通过真实 Core 核同名扩展不能借只读权限、Workflow Job 不降格。实际 macOS [Service Shell](../../../../apps/service/test/isolated/shell-configuration.test.ts)和[网络审批](../../../../apps/service/test/isolated/web-permissions.test.ts)继续验证正式调用链。边界检查沿公开导出和 barrel 拒绝本模块反向依赖 Service、Service 直接解析依赖或重新实现原工厂。

Windows 桌面 PowerShell 使用[所选安装的 AST 解析器](powershell-command-policy.ts)，配合 5.1 或 7 的语言语法。解析器只接收脚本文本，识别默认别名、字面命令与路径、输出重定向和已知网络操作。只有不带路径的名称和对应系统模块限定的 cmdlet 可按已知 PowerShell 命令分析。`rg` 识别不带路径的 `rg`／`rg.exe` 或固定的包内路径，`-f` 与 `--file` 的模式文件也参与范围检查。已识别的系统委托无法通过 Shell 准入。字面联网和工作区外写入必须有各自范围。请求批准模式对未确认的作用范围要求本次人工审批；Auto 沿风险审核，Full 不因静态分析不确定增加人工审批。Tool 与自身 Job 各自核验当前有效模式，Full 的两层检查均可正常放行。通用权限层的独立人工要求、父子上限、硬拒绝和系统限制保持。效果判定和命令摘要使用同一份分析和目录身份。批准绑定当前解释器、分析资产、命令、目录与请求范围，派发时独立复核，并与最终批准的身份及父子范围核对。模式取舍见 [Full 修复](../../../../.agents/notes/implemented/bug-fix/2026-11-18-powershell-full-uncertain-approval.md)，实际执行、审批与取消证据归 [Windows active](../../../../docs/active/windows-shell-sandbox.md)。

同一 Service 的父、子和步骤权限策略可复用同一已核实解释器对相同命令生成的语法结构，进程内最多保留 32 条不超过 8192 字符的命令。命中语法缓存时按本次工作区、工作目录、实际路径及权限重算效果。启动宿主 AST 解析器前只核对解释器 EXE，实际命令由 Runner 核对解释器 EXE，均不逐次重读整套依赖。缓存只含词法结构和解析结果。 [原生解析回归](../../test/isolated/permissions/powershell-command-policy.test.ts)核对两个独立策略用一次解析，各有自己的工作区结论，资产复核失败仍拒绝启动新解析进程。

[真实 pending approval SIGKILL 回归](../../test/isolated/recovery/live-approval-crash.test.ts)在审批卡和原 planned Tool 已耐久后杀死自有进程（核 SIGKILL/137），只读重开保持原卡/Run/执行和 cursor、模型 ledger 不增长。随后持久根模式由请求批准改为 Full，冷 Runtime 观察仍不准备 Provider；错误主体显式恢复被拒，准确原 Run 显式恢复才读取当前 applied control revision、同事务失效旧卡并派发原 Tool。外置 ledger 核原效果一次、已成功原 Model 不重放、重复同一恢复不增效果；原 request/source 不变、answer 仍 null，唯一失效回执保准确原revision/当前controls。该 fixture只验证这一实际进程丢失与模式变化边界，不替代其他平台或所有自动审核崩溃场景。

`accept_edits` 的受限 PowerShell 与旧兼容 Git Bash 在可信父 Tool 只调度同一附着 `shell.command`、且当前策略包含该 Job 时，将默认审批交给 Job。父 Tool 先通过自身能力与硬限制核验，Job 原批准及派发分别核当前策略和原回执。与其他权限合成时，各方继续核各自要求。Windows x64／Bun 1.4.4 源码 Service 回归使用本机真实受限进程及受控模型，覆盖同命令两轮各一张 Job 卡、首轮一次效果、次轮拒绝零派发，以及两个 Windows 后端的 Auto。 [默认策略](index.ts) · [可信分类](shell.ts) · [原生回归](../../../../apps/service/test/isolated/windows-shell-auto.test.ts)

macOS 正式宿主的请求批准模式保留父 Tool 的精确人工批准，在可信 Shell 行为与 Store 双重核验后，仅对其准确附着的 Job 共用默认人工决定。Job 核自己的真实定义、当前模式和批准范围，最后仍检查此次父批准或未撤销的精确命令授权；不继承独立自定义审批。父 Tool 的期限和生命周期仍属于授权摘要。与受限 PowerShell 由实际 Job 拥有批准的既有选择不同，不改变 Windows、Auto 或 Full。实现与限制见 [Shell owner](../tools/shell.README.md)。

## Git Worktree 的准确权限

`git.worktree@1` 仍是混合读写工具，不加入整个 hostReadOnlyTool 白名单；只有真实 `builtin.shell` 绑定的合法 list 和准确匹配固定 worker list 命令可返回 safeRead。prepare 按原变更 action 的保守效果执行；create/remove 不因内层准备只读而取得分析角色或 Planning 权限。[Service](../../../../apps/service/src/permission-configuration.ts)按真实装配对只读子任务拒绝 Worktree 变更，原普通 Shell 的任务指引和三模式保持。

[Shell 工厂](shell.ts)固定 Bun/Git/worker/config/空 hooks 的身份和摘要，把完整 profile 纳入命令摘要及 snapshot，批准后到 start 前重核。规范化命令只接受一个完整闭合 payload，不能附加赋值、重定向或命令；worker 不能自报 safeRead。启动环境由可信允许集合构造，禁止 preload、动态加载及 Shell 初始化注入；macOS launchd 再启动仍继承相同保护参数。Bun1.4.4 的配置参数按实测使用 `--config=<absolute>`，不是分开的两个参数。

固定 worker 的实际文件/网络范围取原 Job 申请与已接纳证明的交集，network 恒为 none；Full 不自动提升 workspace_write。macOS 省略路径创建或按原创建凭据删除的[受管目录](managed-worktree.ts)仅在核实原父工具和实际派发的变更 Job 后加入专用写入路径，手动模式需业务批准。Auto 下仅准确可信 `builtin.shell/git.worktree@1` Tool 使用 `autoReview:none`，不创建自动审核或人工审批；内部 Job 仍须证明来自该原 Tool，不能仅因命令能解析为 worker 就免审。资产缺失或变化局部拒绝，不阻断普通 Session。具体 [Worktree 边界](../tools/git-worktree/README.md)和[安全回归](../../test/isolated/tools/git-worktree/launch-security.test.ts)保留 legacy list-only、自定义 Shell 和平台限制。

手动模式 Worktree 的一次业务批准精确覆盖原 Tool 两个冻结内部步骤，正常创建／删除各一张卡；Auto 的两个步骤只继承准确原 Tool 已封存的免审来源，零 generic check 和人工卡。[决策封存](worktree-authorization.ts)仅绑定默认策略与受验证的父子／Planning 组合，额外自定义人工条件改写决策后不能沿旧封存复用；它不是秘密签名或授权本体。[SQLite 边界](../storage/sqlite/worktree-authorization.ts)核真实 builtin.shell 注册、原 owner 与 executable 记录、完整步骤 input/ref/token、范围和期限；mutation 从原 prepare 的完整连续零丢块输出核其原计划。最终派发重新核原 interaction/check/grant 或真实 Auto 免审来源、控制上下文及冻结步骤，结构化范围的 epoch 撤销、取消和 unknown 处理保持。没有把任意 Job 直接标为 allowed，也此业务规则不适用于普通 Shell。

复用不扩展到其他业务 Execution、兄弟 Agent 或独立 Shell。原已接纳效果的恢复仍只观察原 ref，合法原 owner resume 才可逐字续接；首次未获批准或独立人工上限继续按原路径处理。对应[真实 Runtime/SQLite 回归](../../test/isolated/execution/worktree-authorization.test.ts)与[Service 原生 Git 装配](../../../../apps/service/test/isolated/git-worktree-permissions.test.ts)分别验证封存、防伪、最终派发竞争、手动业务卡及 Auto 零审核。免审批不代表用户已授权删除；退出只做客户端来源导航。

macOS新worker首次装配固定经过系统所有权、祖先无链接/非group/world可写、Mach-O及摘要核验的实际Git。系统developer选择和固定CLT/Xcode路径只读发现，不能由模型、PATH或DEVELOPER_DIR改选；缺可信native Git局部不可用。接受后不会因失败切换程序。原始worker输出在各平台可信profile分支严格UTF-8解码，普通Shell路径保持；错误仍经原Job停止/unknown机制结算。

Worktree create省略path时，可信Host默认根为homedir()下`.kite-code/worktrees`；默认根不改变filesystem申请或父子权限交集。原调用意图保省略状态，默认目标另行冻结；SQLite从准确原Run的root／child Shell资产配置核完整configurationIdentity、默认根、稳定目标和原步骤，继续在最终派发核原批准、完整prepared输出、取消与期限。临时路径策略见[共享helper](worktree-path-policy.ts)，Shell创建约束由模型指导表达，不新增AST兜底或任意脚本拦截承诺。

2026-11-06，macOS／Bun1.4.4 当前工作树：以 `bun test --parallel=1 --max-concurrency=1` 完整执行权限 policy、grant-policy、auto-check、constraints、Execution/Store grants、输入事务、完成边界及 child/bindings 九份文件，114项／1582断言通过；全仓 typecheck、文档结构与影响检查通过。新版回归核新正文和新完整 revision 的 edit→write 稳定绑定、第三定义拒绝、allowed 一方不支持时仅单次、独立 checker 继续且其拒绝零效果、未声明覆盖时仍保独立人工、解释器绑定必须全方一致、准确 Session 隔离和最终 epoch 竞争。精确入口及验证边界归[grant owner](../storage/sqlite/permission-grants.README.md)；固定模型、SQLite 与本机结果不代替真实模型性能、客户端全过程或其他平台资格。

默认 Service 的 Auto 普通工作区 `read_file` 免模型审核；普通外部文本先通过完整硬门禁私有读取，实际缺失直接反馈，存在正文须通过原审核与最终派发才释放。`write_file/edit_file` 和原有特殊文件范围的审核规则保持。Files 通过内部 capability 的 `autoTimeoutScope:stop` 选择已有 `stopOnTimeout` 派发合同；该值参与权限 revision，父子交集保留停止要求。需要审核的调用在批准前不释放正文或执行写入，拒绝、取消或审核超时均丢弃私有快照；统一有界重试及技术失败停止规则见下节；不改变持久化协议或工具版本。具体路径范围与原生基线检查见 [Files owner](../tools/files/README.md)。

### 通用审核入口

Runtime 拒绝旧宿主审核绑定，权限决策中的独立通用审核请求也会在派发前拒绝。危险 Shell 审核使用专用流程。回归覆盖[宿主配置](../../test/isolated/execution/authorization-timeout-validation.test.ts)和[并发请求](../../test/isolated/execution/authorization-check-concurrency.test.ts)。

[Bash 分类器](shell-command-policy.ts)按实际命令位置检查原装 Bash 中字面量的 cmd /c、cmd //c 和 PowerShell -Command。前者识别命令动词及参数，后者复用宿主绑定的 PowerShell 语法检查，只传回危险效果和硬拒绝。文本示例和 -WhatIf 预演不等同于删除。外层仍以原装 Bash 身份执行整条命令，不从内层继承只读资格。动态脚本的全部行为无法通过这项检查确定。[分类回归](../../test/isolated/permissions/shell-hazards.test.ts)

原装 Git Bash 的进程标记保留在授权快照中。父工具仅提交，原装 Job 在工作区内修改和 Auto 下均逐次人批，显示实际 full_access 与 internet。旧窄授权、只读分类和旧父快照不能换算成原装进程权限。隔离操作失败不会扩大权限重试。原有硬拒绝仍先行。旧式 detached 请求在非 Full 模式直接拒绝，普通 background 仍归所属运行取消。PowerShell 和固定 git.worktree worker 不采用此合同。

受管脚本在 Tool 和 Job 中绑定 Rust 路由、根目录、各输入文件身份、输出名称和解释器摘要。service 请求绑定目录和端口。受管路径不可退回原生 Shell。

原生脚本与开发服务绑定宿主选定的 Node 和 Runner 身份。只有通过受管路径的请求可自动执行，不能降级为普通命令。

受管脚本的外部路径、父目录身份和输入版本参与授权摘要。Auto 由 Job 确认本次外部目标或本机 GET，调度前重新核验。普通进程不继承代理权限。

受管 CJS 的单次 GET 同时记录进程和网络效果。宿主在确认脚本身份后发出请求，执行上限被收紧为离线时不发起连接。

Windows 受限本地控制台申请 public 时由原 Job 取得批准，宿主和 Rust 绑定当前 Runner 路径及摘要，文件表达式和通道均使用原生层复核的私有执行副本，拒绝将失效或收窄的网络许可转用其他执行路径。见[公网代理通道](../../../../docs/active/windows-shell-sandbox.md#公网代理通道)。

[受管入口](shell-invocation.ts)选择项目语义，[预览计划](../jobs/static-preview.ts)直接按已解析的脚本与服务需求绑定解释器，不单独重解析命令。默认的 Windows Auto 单条 Node 文件入口可使用受限项目执行，原始指令和受管执行计划同时进入摘要，无法建立副本即停止。

后台标志只参与生命周期。宿主仅对识别出的服务请求生成内部回环计划，npm run dev 必须匹配受限项目清单。受管脚本从命令中的操作数区分读取与新建，保留原摘要和精确授权。

同会话同任务的活动服务 GET 免重复确认时，原服务执行 ID 进入摘要。其他回环服务不继承许可，停止或任务改变后重新匹配。
