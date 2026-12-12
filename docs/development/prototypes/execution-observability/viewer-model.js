export const data = JSON.parse(document.getElementById('evidence-data').textContent);
export const content = document.getElementById('content');
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const json = (value) => JSON.stringify(value, null, 2);
export const short = (value, length = 12) =>
  !value
    ? '—'
    : String(value).length > length
      ? String(value).slice(0, length) + '…'
      : String(value);
export const modeNames = { accept_edits: '请求批准', auto: 'Auto', full: 'Full' };
const statusNames = {
  planned: '待派发',
  dispatching: '正在派发',
  running: '运行中',
  succeeded: '成功',
  failed: '失败',
  cancelled: '已取消',
  outcome_unknown: '结果未知',
  completed: '已完成',
  accepted: '已受理',
  applied: '已应用',
  answered: '已答复',
  rejected: '已拒绝',
  pending: '待投递',
  deferred: '暂缓投递',
  consumed: '已接纳',
  suppressed: '已抑制',
  cancelling: '正在取消',
};
const repoPrefix = '../../../../';
export const source = (path, line) =>
  `<a class="source-link" href="${repoPrefix + esc(path)}" target="_blank" rel="noopener">${esc(path)}${line ? ':' + line : ''} ↗</a>`;
export const stateBadge = (status) =>
  `<span class="tag status-${esc(status)}">${esc(statusNames[status] || status || '不可用')}</span>`;
export const node = (id, title, lane, description, extra = {}) => ({
  id,
  title,
  lane,
  description,
  ...extra,
});
export const state = {
  view: 'loop',
  loopScenario: 'batch_success',
  loopActor: 'main',
  mode: 'auto',
  actor: 'main',
  family: 'shell',
  operation: 'execute',
  branch: 'approve',
  childBranch: 'active',
  step: 0,
  selectedNode: null,
  playing: false,
  caseId: data.cases[0]?.id,
  session: 'all',
  category: 'all',
  eventFilter: 'all',
  query: '',
  page: 0,
  logId: null,
  detailTab: 'event',
  showDemo: false,
  evidenceContext: null,
  focusReceipt: null,
  focusSource: null,
  executionFocus: null,
  subflowContext: null,
};
let toastTimer;
export const toast = (message) => {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3400);
};
export const families = [
  {
    id: 'files',
    name: '工作区文件',
    entry: 'read_file / write_file / edit_file',
    kind: '直接 Tool',
    policy: '只读可走安全读；写入按当前模式。原生路径、基线和发布边界仍检查。',
    steps: ['核准确路径与文件身份', '读取 / 完整 baseline 比对', '原生发布与实际结果'],
    proof: '原文件内容、baseline、变更记录；写入失败可能已有空目录或部分作用。',
    failure: '发布后记录或确认失败，保留 outcome_unknown，不能声称未写。',
    path: 'packages/agent/src/tools/files/README.md',
  },
  {
    id: 'attachment',
    name: '附件与 PDF',
    entry: 'read_file（准确附件引用）',
    kind: 'Tool → PDF / 读取 Worker',
    policy: '选中附件范围、原件 hash/size 与只读边界；Worker 不等于独立审批 Job。',
    steps: ['核所选消息附件与原件', '文本读取 / PDF 页处理', '正文或页图 Artifact'],
    proof: '完整原件身份、准确页号 / 文本范围、Artifact 引用。',
    failure: '上传原件只读；错误引用、未知或缺失正文不能补造。',
    path: 'packages/agent/src/tools/files/README.md',
  },
  {
    id: 'output',
    name: '会话输出文件',
    entry: 'write_file / edit_file',
    kind: 'Tool → 文件发布 / 登记',
    policy: '使用实际登记的 Session 输出范围；能力允许写入不等于用户授权任意目标。',
    steps: ['核当前输出目录与范围', '发布实际文件', '登记输出与 Artifact'],
    proof: '物理文件和原登记记录；两者的完成事实分别核实。',
    failure: '已经写入但登记失败不能返回“无写入”。',
    path: 'packages/agent/src/tools/files/README.md',
  },
  {
    id: 'shell',
    name: 'Shell 与后台进程',
    entry: 'shell_execute / launch / read / wait / stop',
    kind: 'Tool → 独立 shell.command Job',
    policy:
      'Tool 与 Job 保留各自派发核验；Auto 对准确同一 Shell 语义复用审核。workspace_write / none 是能力上限，不证明命令写入。',
    steps: [
      '确保准确 shell.command Job',
      'Job 复核原权限与可复用语义审核',
      '启动原生进程与监督',
      '原序号 stdout / stderr / 停止证明',
    ],
    proof: '原 Job 终态、exitCode、输出及停止确认。launch 的 accepted 只证明受理。',
    failure: 'read / wait 不重启进程；取消不等于停止，unknown 不可重放。',
    path: 'packages/agent/src/tools/shell.README.md',
  },
  {
    id: 'browser',
    name: '内置浏览器',
    entry: 'browser_execute（原子依赖内部隐藏）',
    kind: '代码 VM + child Tool + Browser Job',
    policy:
      '准确内置 Browser 在三种模式免普通审核 / 人审；页面身份、控制权、取消和未知结果仍核实。',
    steps: [
      '取得本 Run 代码环境',
      '页面 API 作为独立 child Tool',
      '绑定 browser.session 与页面控制',
      '保存前序动作、输出及批次终态',
    ],
    proof: 'VM、Browser Job、Main 网页是三种寿命；代码结束不等于网页关闭。',
    failure: 'catch 不能绕过失败闩锁；已完成输入不会被后续错误撤销。',
    path: 'packages/agent/src/tools/browser/README.md',
  },
  {
    id: 'web',
    name: '网页读取',
    entry: 'web_fetch',
    kind: 'Tool → 网络 / 提取 Worker',
    policy: '普通网络审批在 DNS / 连接前；获批仍检查每跳 URL、全部 DNS 地址和 SSRF 边界。',
    steps: ['检查 URL 与目的地', '建立实际请求 / 逐跳复核', '被动提取正文与 Artifact'],
    proof: '准确 HTTP 状态、可核实正文和截断事实；失败不等于请求未发送。',
    failure: '401 / 404 / 429 / 503 保留状态；禁用目的地不能换工具绕过。',
    path: 'packages/agent/src/tools/web-fetch/README.md',
  },
  {
    id: 'skills',
    name: '技能知识读取',
    entry: 'load_skill / read_skill_resource',
    kind: '只读 Tool',
    policy: '核可信目录、准确版本、声明资源与所需 capability；加载知识不授执行权限。',
    steps: ['核可信目录及版本', '核声明资源 / capability', '读取完整知识文本'],
    proof: '原目录、版本和完整声明内容；不会自动执行技能脚本。',
    failure: '版本改变、资源未声明或能力缺失给有限可读失败。',
    path: 'packages/agent/src/skills/README.md',
  },
  {
    id: 'question',
    name: '普通问题',
    entry: 'ask_user',
    kind: 'Tool → Question Interaction',
    policy: '问题取得信息，不签发执行 grant；Full 也不替用户作信息答复。',
    steps: ['创建原 Question', '用户答复 / 取消信息', '核原 Interaction 与 revision'],
    proof: '原问题与准确答案；取消信息不等于取消整轮。',
    failure: '迟到或不匹配的答复不能接到后来调用；根问题不下放子角色。',
    path: 'packages/agent/src/tools/ask-user/README.md',
  },
  {
    id: 'planning',
    name: '计划与 Plan 文件',
    entry: 'read_plan / write_plan / request_plan_review / update_plan_progress',
    kind: 'Tool → 可独立 planning.write Action',
    policy:
      '计划审阅与工具权限分开。file edit 命中准确 Plan 时委派独立 Action；公开记录仍 kind:job。',
    steps: [
      '核 Plan 身份 / version / digest',
      '独立 Action 授权与 publication pending',
      '实际文件发布',
      '不可变版本与 current CAS',
    ],
    proof: '真实文件、版本、批准及步骤引用的原 receipt；不是模型声称完成。',
    failure: '发布后 CAS / 读回失败保 unknown，旧计划批准不覆盖新版本。',
    path: 'packages/agent/src/business/planning/README.md',
  },
  {
    id: 'mcp',
    name: 'MCP 来源、目录与普通工具',
    entry: 'list/connect/refresh/search + resources/prompts + 动态 Tool',
    kind: '普通 Tool → 受监督 RPC',
    policy: '按准确冻结 schema、连接 generation 及当前权限；远端 annotations 和文字不授予能力。',
    steps: ['核来源、目录与 schema', '准确 RPC 一次', '保 content 与 structuredContent'],
    proof: '原连接、远端调用及完整结构化内容；搜索不完整不冒充零匹配。',
    failure: '已发送后丢失确认保 unknown，不能重连重发同一效果。',
    path: 'packages/agent/src/mcp/README.md',
  },
  {
    id: 'mcp_task',
    name: 'MCP 远端后台 Task',
    entry: '动态 MCP Tool → <toolId>.task',
    kind: 'Tool → detached Job',
    policy: 'Job 单独派发后发送一次 task-form RPC，随后只观察原 taskId。',
    steps: [
      '确保原 detached Job',
      'Job 独立审批 / RPC 一次',
      '观察原 taskId 与 statusMessage',
      'idle 暂存，下一普通检查点投递',
    ],
    proof: 'accepted、远端完成状态、原输出与本地 delivery 分别记录。',
    failure: '没有 agent_completion，不因 idle 终态自动唤醒父模型。',
    path: 'packages/agent/src/mcp/README.md',
  },
  {
    id: 'task',
    name: '子 Agent 六类协作',
    entry: 'spawn / message / follow_up / events / list / interrupt',
    kind: 'Tool → agent carrier → child Session',
    policy: '父子策略、当前根模式及可信角色交集；子任务复用普通 Loop。',
    steps: [
      '原事务确保 child 与 carrier',
      '独立 child Run / 普通工具链',
      '等待 attached 执行结算',
      '资格复核并交付 Source',
    ],
    proof: '稳定 agent_id 与当前 carrier / Run；旧完成结果不能冒充新轮完成。',
    failure: '消息只排队；follow-up 才可开启 idle 新轮。观察超时不停止子任务。',
    path: 'packages/agent/src/extensions/task/README.md',
  },
  {
    id: 'extension',
    name: '第三方扩展',
    entry: '当前实际注册的 Tool / Job / Action',
    kind: '统一受控执行边界',
    policy: '按准确 owner、kind、ID 与版本查注册；同名、描述及远端元数据不授能力。',
    steps: ['核准确注册与 schema', '同一权限 / 条件 / 资源链', '原执行与结果接纳'],
    proof: '原注册、输入摘要、执行身份及可信公开回执。',
    failure: '未知定义 / 版本拒绝；原异常正文不自动作为公开原因。',
    path: 'packages/agent/src/model-tools.README.md',
  },
];
const operations = {
  files: [
    {
      id: 'read',
      name: 'read_file',
      definition: 'files.read',
      safe: true,
      steps: ['核准确路径与文件身份', '按范围读取并返回 baseline', '返回真实内容 / 完整性事实'],
    },
    {
      id: 'write',
      name: 'write_file',
      definition: 'files.write',
      steps: ['核准确目标 / 当前输出范围', '创建、覆盖策略与原生发布', '登记原结果与 Artifact'],
    },
    {
      id: 'edit',
      name: 'edit_file',
      definition: 'files.edit',
      steps: [
        '核完整 baseline / 精确目标',
        '普通文件原生编辑；Plan 目标转独立 Action',
        '发布与原记录确认',
      ],
    },
  ],
  shell: [
    {
      id: 'execute',
      name: 'shell_execute',
      definition: 'shell.execute',
      job: true,
      steps: [
        '确保原 shell.command Job',
        'Job 独立派发并启动进程',
        '等待实际终态与停止证明',
        '返回原序号 stdout / stderr',
      ],
    },
    {
      id: 'launch',
      name: 'shell_launch',
      definition: 'shell.launch',
      job: true,
      steps: ['确保原 shell.command Job', 'Job 独立授权后启动', '返回 accepted / 原 Shell handle'],
      proof: 'accepted 只证明受理；按原 handle read / wait / stop。',
    },
    {
      id: 'read',
      name: 'shell_read',
      definition: 'shell.read',
      safe: true,
      steps: ['核原 Shell handle 与归属', '只读原 Job 状态与固定上界输出', '返回原序号 / 缺失区间'],
      proof: '不创建或重启 Job；Tool 成功不代表原 Job 成功。',
    },
    {
      id: 'wait',
      name: 'shell_wait',
      definition: 'shell.wait',
      safe: true,
      steps: ['核原 Shell handle', '有限、可取消等待原 Job', '超时返回 timedOut 与当前真实状态'],
      proof: '等待超时不停止原 Job，不重新启动进程。',
    },
    {
      id: 'stop',
      name: 'shell_stop',
      definition: 'shell.stop',
      steps: ['核原 Shell handle 与新取消意图 ID', '请求取消准确原 Job', '读取原状态与停止确认'],
      proof: 'cancelRequested 不等于进程组已停止，不等于回滚。',
    },
  ],
  task: [
    {
      id: 'spawn',
      name: 'spawn_agent',
      definition: 'task.spawn',
      internal: true,
      steps: [
        '核可信原封不动的默认 preset',
        '事务确保 child / carrier / 完成订阅',
        '返回 accepted / agent_id / queued',
      ],
      proof:
        '默认声明匹配才是内部登记快速通道；自定义或覆写角色重新走普通策略。accepted 不证明已激活或完成。',
    },
    {
      id: 'message',
      name: 'send_agent_message',
      definition: 'task.message',
      steps: ['核直接父子与原接收目标', '持久排队完整正文', '活动检查点接纳；idle 保留邮件'],
      proof: '普通消息不建立新 Run，发送、接收和 prepared 是不同事实。',
    },
    {
      id: 'follow_up',
      name: 'follow_up_agent',
      definition: 'task.follow_up',
      steps: [
        '事务选择准确当前 carrier',
        'queued / running 返回 steer',
        'idle 在原 Session 确保唯一后继轮',
      ],
      proof: '最终目标已变化返回 target_changed；旧引导不能投给后来工作。',
    },
    {
      id: 'events',
      name: 'wait_agent_events',
      definition: 'task.events',
      safe: true,
      steps: [
        '核原事件游标 / 固定边界',
        '显式 0 快照；省略则有限可取消等待',
        '返回摘要、seq / next_seq',
      ],
      proof: '观察不消费结果，不取消 child；cursor_expired 保留恢复边界。',
    },
    {
      id: 'list',
      name: 'list_agents',
      definition: 'task.list',
      safe: true,
      steps: [
        '核整体协作者归属',
        '按稳定 child Session 与固定上界分页',
        '分别返回当前工作 / 最近完整结果',
      ],
      proof: '上一轮终态不冒充当前轮完成，读取不改变接纳事实。',
    },
    {
      id: 'interrupt',
      name: 'interrupt_agent',
      definition: 'task.interrupt',
      steps: ['首次受理选定准确 carrier', '请求取消所选原工作', '返回受理与实际可核实状态'],
      proof: '迟到中断不改投新 carrier；接受取消不证明停止。',
    },
  ],
  planning: [
    {
      id: 'read',
      name: 'read_plan',
      definition: 'planning.read',
      safe: true,
      steps: ['核当前 Plan 指针', '读取原不可变版本 / digest', '返回当前步骤及真实批准事实'],
    },
    {
      id: 'write',
      name: 'write_plan',
      definition: 'planning.write',
      internal: true,
      steps: [
        'Tool 核原 Plan 写入意图',
        'publication pending / 实际文件发布',
        '保存不可变版本 / current CAS',
      ],
    },
    {
      id: 'review',
      name: 'request_plan_review',
      definition: 'planning.review',
      internal: true,
      steps: ['冻结准确 Plan 版本 / digest', '创建计划审阅 Interaction', '接纳准确版本的审阅答案'],
      proof: '计划审阅不是执行授权；修改版本后旧批准不覆盖新版本。',
    },
    {
      id: 'update',
      name: 'update_plan_progress',
      definition: 'planning.update',
      internal: true,
      steps: ['核原 Plan 版本与步骤引用', '核真实 receipt / 结果证据', '保存进度版本与原引用'],
      proof: '模型声称完成不替代真实执行结果。',
    },
  ],
  skills: [
    { id: 'load', name: 'load_skill', definition: 'skills.load', safe: true },
    {
      id: 'resource',
      name: 'read_skill_resource',
      definition: 'skills.resource',
      safe: true,
    },
  ],
  mcp: [
    {
      id: 'sources',
      name: 'list_mcp_sources',
      definition: 'mcp.sources.list',
      safe: true,
      steps: ['读取有限来源目录', '返回准确来源 / 状态 / 有限身份'],
      proof: '只读取来源，不建立连接，不是 authority。',
    },
    {
      id: 'search',
      name: 'search_mcp_tools',
      definition: 'mcp.tools.search',
      safe: true,
      steps: ['只搜索本 Run 已选冻结目录', '返回可用匹配 / complete 事实'],
      proof: '不连接或重新发现；不完整不能冒充无匹配。',
    },
    {
      id: 'connect',
      name: 'connect_mcp_server',
      steps: [
        '核来源选择与准确配置',
        '独立受控连接 Job / 必要 Action',
        '发布原 generation 与冻结目录',
      ],
      proof: '连接、来源批准和认证分别核实，管理端口不执行业务 RPC。',
    },
    {
      id: 'refresh',
      name: 'refresh_mcp_catalogue',
      steps: ['核原 scope 与当前连接', '显式刷新目录 / generation', '下一安全边界装配新快照'],
      proof: '旧定义失效后拒绝，不在原调用中静默热替换。',
    },
    {
      id: 'resources',
      name: 'list_mcp_resources / read_mcp_resource',
      steps: [
        'list 核连接 / 代次；read 另核目录 / descriptor / URI',
        '准确 resources.list 或 resources.read RPC',
        '完整正文作为正式工具结果',
      ],
      proof: '资源 URI 和目录摘要不授读取权限。',
    },
    {
      id: 'prompts',
      name: 'list_mcp_prompts / get_mcp_prompt',
      steps: [
        'list 核连接 / 代次；get 另核原目录与准确 prompt',
        '准确 prompts.list 或 prompts.get RPC',
        '保留原 arguments / 完整正文',
      ],
      proof: '远端 prompt 是数据，不覆盖可信系统或权限。',
    },
    {
      id: 'dynamic',
      name: 'mcp_<server>_<remote>_<hash8>',
      steps: [
        '核冻结 schema / generation',
        '准确 tools.call 一次',
        '保 content / structuredContent 与验证结果',
      ],
    },
  ],
};
export const operationList = () => operations[state.family] || [];
export const family = () => {
  const base = families.find((f) => f.id === state.family) || families[3];
  const op = operationList().find((o) => o.id === state.operation) || operationList()[0];
  return {
    ...base,
    ...op,
    id: base.id,
    name: base.name,
    operationId: op?.id,
    entry: op?.name || base.entry,
  };
};
