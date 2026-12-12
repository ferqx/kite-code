import { commonRefs, guardNodes, policyNodes, receiptNodes } from './approval-flow.js';
import { family, node, state } from './viewer-model.js';

export function buildToolFlow() {
  const f = family();
  const steps = [
    node(
      'command',
      '本批原 Run / Step / Model',
      0,
      state.actor === 'main'
        ? '单工具子图从原模型响应中的一个 ToolCall 展开，不会为每个调用新建 Run 或重调模型。'
        : '独立 Session 与普通 Loop；根当前模式和父子策略交集仍生效。',
      { refs: [{ path: 'packages/agent/src/runtime/execute-run.ts' }] },
    ),
    node(
      'catalog',
      '核本步已捕获的工具目录',
      1,
      '按准确注册 owner / kind / ID / version 和父子工具交集装配；只读指导在模型输入中生效。',
      { refs: [{ path: 'packages/agent/src/extensions/task/roles.ts', line: 49 }] },
    ),
  ];
  const readOnlyAvailable =
    f.id === 'attachment' ||
    (f.id === 'files' && f.operationId === 'read') ||
    (f.id === 'shell' && ['execute', 'launch', 'read', 'wait'].includes(f.operationId)) ||
    (f.id === 'planning' && f.operationId === 'read') ||
    f.id === 'skills';
  if (
    (state.actor !== 'main' && f.id === 'question') ||
    (state.actor === 'readonly' && !readOnlyAvailable)
  )
    return steps.concat(
      [
        node(
          'not_exposed',
          '当前子角色目录未开放',
          1,
          '该准确工具不进入当前子角色的模型目录。即使调用同名入口也不能取得能力，三种模式均不改变此交集。',
          {
            raw: 'failed',
            tone: 'bad',
            refs: [{ path: 'packages/agent/src/extensions/task/roles.ts', line: 49 }],
          },
        ),
        node(
          'unavailable_call',
          '若模型仍提交不可用调用',
          0,
          '按 tool_not_available / 能力校验失败回传；不创建实际适配器调用或内部 Job。',
          { raw: 'failed', tone: 'bad' },
        ),
      ],
      receiptNodes('failed'),
    );
  steps.push(
    node(
      'model',
      '完整响应中的准确 ToolCall',
      0,
      '完整 Model 回复已经保存。按其 callId、声明参数及本步实际目录还原准确内部定义；同批其他调用由主 Loop 管理。',
      {
        raw: 'running',
        refs: [{ path: 'packages/agent/src/model-tools.README.md', line: 17 }],
      },
    ),
    node(
      'schema',
      '参数 / 来源核验',
      1,
      '不完整流式参数不会派发；未知工具、非法 schema 或映射冲突成为 Tool 失败。',
      { raw: 'planned', refs: [{ path: 'packages/agent/src/model-tools.ts' }] },
    ),
  );
  if (state.branch === 'invalid')
    return steps.concat(
      [
        node(
          'invalid',
          '参数校验失败',
          1,
          '没有调用适配器。返回具体校验类别与纠正方向；原样重交同样无效。',
          { raw: 'failed', tone: 'bad' },
        ),
      ],
      receiptNodes('failed'),
    );
  steps.push(...guardNodes());
  if (state.actor === 'readonly')
    steps.push(
      node(
        'readonly',
        '只读任务与目录约束',
        0,
        '可信只读指导与工具目录交集在模型选工具前已生效。此节点说明约束来源；不是角色独立的 OS 禁写 / 禁网拦截。Shell 仍走继承的普通模式和沙箱。',
        {
          raw: 'planned',
          tone: 'warn',
          refs: [{ path: 'packages/agent/src/extensions/task/README.md', line: 18 }],
        },
      ),
    );

  if (state.branch === 'hard_denial') return steps.concat(policyNodes(), receiptNodes('failed'));
  steps.push(...policyNodes());
  if (steps.some((x) => x.stop)) return steps.concat(receiptNodes('failed'));
  if (state.branch === 'mode_change')
    return steps.concat([
      node(
        'change',
        '待派发时切换模式',
        0,
        '根模式持久 revision 更新，原待批证明不能复用；释放资源后按新 revision 重新进入权限分流。已派发操作不热改范围。',
        {
          raw: 'planned',
          derived: '重新决策',
          tone: 'warn',
          refs: [{ path: 'packages/agent/src/execution/dispatch/core.ts', line: 542 }],
        },
      ),
      node(
        'reroute',
        '回到新模式的权限入口',
        2,
        '在上方切换目标模式查看新分支；只有新分流真正允许且最终复核通过才可派发。这里停止推演，不沿旧批准继续执行。',
        { raw: 'planned', derived: '等待新决策' },
      ),
    ]);
  steps.push(
    node(
      'resource',
      '等待执行资源',
      1,
      '授权后申请资源。等待可取消，控制变更需在资源外重新决策。',
      {
        raw: 'planned',
        derived: '资源排队',
        refs: [{ path: 'packages/agent/src/execution/dispatch/core.ts', line: 230 }],
      },
    ),
    node(
      'recheck',
      '最终复核与提交',
      2,
      '重核原批准、输入、来源、必要条件、取消和当前 revision；事务提交真正 dispatch。',
      {
        raw: 'dispatching',
        facts: ['此处不能新开审核或人工等待。', '授权观察不是可转交使用的 grant。'],
        refs: [{ path: 'packages/agent/src/execution/dispatch/core.ts', line: 542 }],
      },
    ),
  );

  if (state.family === 'question') {
    steps.push(
      node(
        'question',
        '创建原信息问题',
        3,
        '已派发的 ask_user 经 requestInput 创建 Question；取得信息，不签发执行 grant。',
        { raw: 'running', recordKind: 'tool', refs: [{ path: f.path }] },
      ),
    );
    if (state.branch === 'cancel')
      return steps.concat(
        [
          node(
            'question_stopped',
            '原 Question／Tool 真正取消',
            2,
            'Interaction 被取消或当前 Tool 执行取消，保存该 Tool cancelled；后续 Loop 是否结束由 Run 控制信号决定。',
            {
              raw: 'cancelled',
              recordKind: 'tool',
              refs: [{ path: 'packages/agent/src/tools/ask-user/index.ts', line: 145 }],
            },
          ),
        ],
        receiptNodes('cancelled'),
      );
    if (state.branch === 'failure' || state.branch === 'unknown')
      return steps.concat(receiptNodes(state.branch === 'unknown' ? 'outcome_unknown' : 'failed'));
    steps.push(
      node(
        'information',
        state.branch === 'question_cancel' ? '用户取消回答信息' : '取得准确原问题答复',
        4,
        state.branch === 'question_cancel'
          ? 'requestInput 正常返回 null，Tool succeeded + cancelled:true。只是未取得信息，不取消整个 Run。'
          : '核原 Interaction / revision，返回真实答案。Full 也不替用户填写信息。',
        {
          raw: 'succeeded',
          recordKind: 'tool',
          fields:
            state.branch === 'question_cancel' ? { cancelled: true } : { answer: '原人类信息' },
          refs: [{ path: 'packages/agent/src/tools/ask-user/index.ts', line: 166 }],
        },
      ),
    );
    return steps.concat(receiptNodes());
  }
  if (state.branch === 'plan_edit')
    steps.push(
      node(
        'plan_action',
        '准确 Plan 目标委派 Action',
        1,
        '只有 file edit 命中准确 Plan 目标才 invokeActionFromTool；原生 write_plan 本身直接调用业务发布逻辑。',
        {
          raw: 'planned',
          fields: { kind: 'job', parentExecutionId: '原 files.edit Tool' },
          refs: [{ path: 'apps/service/src/file-checkpoint-configuration.ts', line: 505 }],
        },
      ),
      node(
        'plan_action_auth',
        '独立 Action 权限与最后复核',
        2,
        '按原父绑定、当前 policy、准确输入和必要条件独立准入。Tool 的批准不能替代这次 Action 授权。',
        { raw: 'dispatching', refs: commonRefs },
      ),
      node(
        'plan_publish',
        'Plan 实际发布与 CAS',
        3,
        'publication pending → 实际文件发布 → 不可变版本 / current CAS；发布后失败须保留已有作用或未知。',
        {
          raw: 'running',
          refs: [{ path: 'packages/agent/src/business/planning/README.md' }],
        },
      ),
    );
  if ((f.operationId === 'launch' && f.id === 'shell') || f.id === 'mcp_task')
    return buildAsyncJobFlow(steps, f);
  if (f.job) {
    steps.push(
      node(
        'tool_start',
        'Tool 已进入执行',
        3,
        'Tool 确保原 Job。此时尚不能断言原生进程 / RPC 已发生。',
        { raw: 'running' },
      ),
      node(
        'job_intent',
        '独立 Job 意图',
        1,
        f.id === 'shell'
          ? 'shell.command@1 单独保存；只有 Job.start 启动进程。'
          : '<toolId>.task 独立 detached Job，绑定原 task-form RPC。',
        {
          raw: 'planned',
          fields: { kind: 'job', parentExecutionId: '原 Tool ID' },
          refs: [{ path: f.path }],
        },
      ),
    );
    if (state.branch === 'job_reject') {
      steps.push(
        node(
          'job_card',
          '原 Job 单独审批',
          2,
          'Tool 已批准，Job 仍未派发。Job 的准入与原 Tool 是不同的检查。',
          { raw: 'planned', derived: '等待 Job 审批' },
        ),
        node(
          'job_deny',
          'Job 被拒绝',
          2,
          '原 Job 不启动，外层 Tool 返回失败并携带原 Job 原因。不能由“Tool 已执行”推断进程已启动。',
          {
            raw: 'failed',
            tone: 'bad',
            fields: { toolDispatched: true, jobDispatched: false },
          },
        ),
      );
      return steps.concat(receiptNodes('failed'));
    }
    steps.push(
      node(
        'job_auth',
        'Job 授权 / 最终复核',
        2,
        '对准确 Job 仍核当前策略、资源、取消与最终提交。Auto 校验同一 Shell 语义的原证据后复用 parent_review / timeout_continue，不再重复问模型；手动和 Full 保持原准入规则。',
        { raw: 'dispatching', refs: commonRefs },
      ),
    );
  }
  const executionSteps = f.job ? f.steps.slice(1) : f.steps;
  executionSteps.forEach((text, i) => {
    steps.push(
      node(
        'leaf_' + i,
        text,
        i === executionSteps.length - 1 ? 4 : 3,
        i === executionSteps.length - 1 ? f.proof : i === 0 ? f.policy : f.failure,
        { raw: 'running', refs: [{ path: f.path }] },
      ),
    );
  });
  if (state.branch === 'observed_failed')
    steps.push(
      node(
        'observed_job',
        '成功观察原 Job failed',
        4,
        '原 Job 的 failed 是被读取的数据；shell_read / wait / stop 的调用自身若正常完成，仍为 succeeded。',
        {
          raw: 'failed',
          recordKind: 'job',
          refs: [{ path: 'packages/agent/src/tools/shell.ts', line: 189 }],
        },
      ),
    );
  if (state.branch === 'wait_timeout')
    steps.push(
      node(
        'wait_timeout',
        '观察等待达到上限',
        4,
        'shell_wait 正常返回 timedOut:true 及原 Job 当前状态；不停止、不重启 Job。',
        {
          recordKind: 'tool',
          fields: { timedOut: true, jobState: '仍取原真实状态' },
          refs: [{ path: 'packages/agent/src/tools/shell.ts', line: 222 }],
        },
      ),
    );
  if (f.id === 'shell' && f.operationId === 'stop' && state.branch === 'approve')
    steps.push(
      node(
        'cancel_requested',
        '仅受理原 Job 取消请求',
        4,
        'shell_stop 调用成功 + cancelRequested:true，只报告当前持久事实。没有停止证明就不声称 Job cancelled。',
        {
          recordKind: 'tool',
          fields: { cancelRequested: true, stopConfirmed: '由原 Job 后续证据决定' },
          refs: [{ path: 'packages/agent/src/tools/shell.ts', line: 258 }],
        },
      ),
    );
  if (state.branch === 'plan_not_approved')
    steps.push(
      node(
        'plan_not_approved',
        '计划 revise / deny 正常答复',
        4,
        '原 request_plan_review 正常完成，Tool succeeded，业务 status:not_approved；这不是工具权限拒绝，不终止同批兄弟调用。',
        {
          recordKind: 'plan',
          fields: { status: 'not_approved', decision: 'revise / deny' },
          refs: [{ path: 'packages/agent/src/business/planning/index.ts', line: 795 }],
        },
      ),
    );
  if (state.branch === 'plan_absent')
    steps.push(
      node(
        'plan_absent',
        '正常读取：当前无 Plan',
        4,
        'read_plan 返回 succeeded；current / plan 为 null。这不是工具失败，也不是已经有计划。',
        {
          recordKind: 'plan',
          fields: { current: null, plan: null },
          refs: [{ path: 'packages/agent/src/business/planning/index.ts', line: 562 }],
        },
      ),
    );
  if (state.branch === 'foreground_timeout')
    steps.push(
      node(
        'deadline',
        '前台执行期限到达',
        2,
        '仅从首次观察原 Job dispatching / running 起算；审批及资源等待不扣预算。期限到仍只取消原 Job并等待停止确认。',
        {
          raw: 'running',
          recordKind: 'job',
          refs: [{ path: 'packages/agent/src/tools/shell-foreground.ts', line: 121 }],
        },
      ),
      node(
        'deadline_stopped',
        '原 Job 已确认 cancelled',
        4,
        '本场景已取得停止证据；Job cancelled，前台 Tool failed + timedOut:true，不把期限到误当作业务成功。',
        {
          raw: 'cancelled',
          recordKind: 'job',
          fields: { toolOutcome: 'failed', timedOut: true },
          refs: [{ path: 'packages/agent/src/tools/shell-foreground.ts', line: 121 }],
        },
      ),
    );
  if (state.branch === 'cancel')
    steps.push(
      node(
        'cancel',
        '请求停止原执行',
        2,
        '取消请求已受理，还须等原执行及后代的真实停止确认；不等于回滚。',
        { raw: 'running', derived: '正在取消 · 尚未确认停止', tone: 'warn' },
      ),
      node(
        'stop_confirmed',
        '核实原执行停止',
        1,
        '本分支假设取得原执行及后代的终止证明，才能保存 cancelled；若无法确认，应选择结果未知路径。',
        { raw: 'cancelled', tone: 'warn' },
      ),
    );
  if (f.id === 'mcp_task')
    steps.push(
      node(
        'mcp_delivery',
        'idle 仅保 pending',
        4,
        '普通远端 Task 不创建 agent_completion。下次普通模型检查点才消费原结果，不主动新开父轮。',
        {
          raw: 'succeeded',
          facts: ['与后台子 Agent 的订阅续轮不同。'],
          refs: [{ path: f.path, line: 226 }],
        },
      ),
    );
  const outcome =
    state.branch === 'unknown'
      ? 'outcome_unknown'
      : ['failure', 'foreground_timeout'].includes(state.branch)
        ? 'failed'
        : state.branch === 'cancel'
          ? 'cancelled'
          : 'succeeded';
  return steps.concat(receiptNodes(outcome));
}
function buildAsyncJobFlow(steps, f) {
  const shell = f.id === 'shell',
    outcome =
      state.branch === 'job_reject' || state.branch === 'failure'
        ? 'failed'
        : state.branch === 'unknown'
          ? 'outcome_unknown'
          : state.branch === 'cancel'
            ? 'cancelled'
            : 'succeeded';
  steps.push(
    node(
      'tool_start',
      'Tool 确保原后台 Job',
      3,
      '保存原 Job 引用和受理事实，不等待 Job 的批准、启动或终态。',
      {
        raw: 'running',
        refs: [
          {
            path: shell ? 'packages/agent/src/tools/shell.ts' : 'packages/agent/src/mcp/tasks.ts',
            line: shell ? 86 : undefined,
          },
        ],
      },
    ),
    node(
      'job_intent',
      '独立 Job 已受理',
      1,
      shell
        ? '原 shell.command 可以仍 planned；精确 ensure 不重新启动。'
        : '原 detached Job 受理；实际 RPC 尚须独立派发。',
      { raw: 'planned', fields: { kind: 'job', parentExecutionId: '原 Tool ID' } },
    ),
    node(
      'accepted_tool',
      'Tool 返回 accepted / ref',
      4,
      '这份 Tool 成功只证明受理；并不证明后台已获批、已启动或成功。Job 后续失败不改写此 Tool 成功。',
      { raw: 'succeeded' },
    ),
    ...receiptNodes(),
  );
  steps.push(
    node(
      'job_auth',
      '后台 Job 独立决策',
      2,
      '以下是并行的 Job 生命周期，可能与 Tool 回执交错。Auto 对同一 Shell 语义复用原证据，手动和 Full 保持原规则；各模式仍核必要条件、资源和最后复核。',
      {
        raw: 'planned',
        derived:
          state.branch === 'job_reject'
            ? '等待原 Job 审批'
            : state.mode === 'auto' && shell
              ? '同语义审核复用 / 最终核验'
              : 'Job 单独准入',
        refs: commonRefs,
      },
    ),
  );
  if (state.branch === 'job_reject')
    steps.push(
      node(
        'job_deny',
        '用户拒绝原 Job',
        2,
        '原 Job 未派发；已成功受理的 Tool 不回滚，后续读取原引用才能核实这次失败。',
        { raw: 'failed', tone: 'bad', fields: { toolSucceeded: true, jobDispatched: false } },
      ),
    );
  else {
    steps.push(
      node(
        'job_dispatch',
        'Job 真正派发',
        3,
        shell
          ? '原生监督进程在此启动；shell_launch 没有前台 execution_timeout_ms。受理、实际运行和停止证明分开保存。'
          : '发送一次 task-form RPC，随后只观察原 taskId，不重投。',
        { raw: 'running' },
      ),
    );
    if (state.branch === 'cancel')
      steps.push(
        node(
          'cancel',
          '请求取消准确原 Job',
          2,
          '仅保存取消意图；本路径取得真实停止证明后才结算 cancelled，未确认必须保留未知。',
          { raw: 'running', derived: '正在取消' },
        ),
      );
    steps.push(
      node(
        'job_terminal',
        '保存后台 Job 原终态',
        4,
        'Tool 的受理状态、后台执行状态和真实业务结果分开保存。此前作用不会因为失败而回滚。',
        {
          raw: outcome,
          tone: outcome === 'failed' ? 'bad' : outcome === 'outcome_unknown' ? 'warn' : undefined,
        },
      ),
    );
  }
  steps.push(
    node(
      'later_observation',
      shell ? '随后 read / wait 原 handle' : '原 result Source 等待检查点',
      1,
      shell
        ? '模型可自然选择 shell_read / shell_wait；这些观察工具走自己的执行链，不会重新启动 Job。'
        : '普通 MCP 远端 Task 没有 agent_completion；idle 只保 pending，下一普通模型检查点才投递，不主动建立新父轮。',
      {
        raw: 'planned',
        derived: '后续独立观察 / 接纳',
        refs: [{ path: f.path, line: shell ? undefined : 226 }],
      },
    ),
    node(
      'later_model',
      '模型核原 Job 结果',
      0,
      '只有真实观察 / 接纳内容进入当时模型输入，才能讨论它是否理解原因；不能由先前 accepted 推断已完成。',
      { derived: '后续模型仅消费真正接纳的原结果' },
    ),
  );
  return steps;
}
export function buildChildFlow() {
  const b = state.childBranch;
  const stopped = b === 'cancel';
  const carrierState = stopped
    ? 'cancelled'
    : b === 'child_failed'
      ? 'failed'
      : b === 'child_unknown'
        ? 'outcome_unknown'
        : 'succeeded';
  const steps = [
    node(
      'parent',
      '父模型提交准确 spawn call',
      0,
      '这一 Tool 属于父模型的原批次；下列 child lifecycle 不是另一个专用 Agent Loop。',
      { refs: [{ path: 'packages/agent/src/extensions/task/index.ts', line: 241 }] },
    ),
    node(
      'spawn',
      '原事务确保 child / carrier',
      1,
      '准确 invocation 绑定 child Session、原 Command、carrier、冻结配置和 agent_completion 订阅；重试查询原受理。',
      {
        raw: 'planned',
        recordKind: 'job',
        refs: [{ path: 'packages/agent/src/extensions/task/index.ts', line: 241 }],
      },
    ),
    node(
      'accepted',
      'spawn Tool 返回 accepted / queued',
      0,
      '只证明受理。父前台批次可以结算并继续模型，也可完成自己的普通 Run；不会因此取消已受理 child。',
      { raw: 'succeeded', recordKind: 'tool' },
    ),
    node(
      'slot',
      '原 carrier 等槽位 / 激活准入',
      2,
      '排队保持 planned；可信配置中的 child 期限从激活起计算，当前默认30分钟，不扣排队。',
      { raw: 'planned', recordKind: 'job', derived: '等槽位 / 原权限准入' },
    ),
    node(
      'child_model',
      'child 调用同一个 defaultLoop',
      3,
      'Runtime.executeRun 为 child 装配普通 Loop；共用 step 输入、批次执行、完成与恢复边界，省略根显式输入的两个业务生命周期钩子。',
      {
        raw: 'running',
        recordKind: 'run',
        refs: [{ path: 'packages/agent/src/runtime/execute-run.ts', line: 1425 }],
      },
    ),
    node(
      'parent_parallel',
      b === 'idle' || b.startsWith('deferred') || b === 'idle_no_authority'
        ? '父轮可先完成 / 排队用户输入'
        : '父继续其他工作 / 只读观察',
      0,
      '这是独立支路。事件观察不消费完整报告，父轮完成不等于取消 child；新用户工作优先于 idle 报告续轮。',
      {
        recordKind: 'run',
        derived: '与 child 并行',
        refs: [{ path: 'packages/agent/src/storage/sqlite/job-report-operations.ts', line: 688 }],
      },
    ),
  ];
  if (stopped)
    steps.push(
      node(
        'cancel_child',
        '请求中断首次选中的原 carrier',
        2,
        'interrupt_agent 绑定准确当前工作；请求已受理不能证明原进程或 attached 后代已停止。',
        {
          raw: 'running',
          recordKind: 'job',
          derived: '请求取消，停止未确认',
          refs: [{ path: 'packages/agent/src/extensions/task/README.md', line: 28 }],
        },
      ),
      node(
        'child_stop_confirmed',
        '核实原工作停止',
        1,
        '本场景取得原终止证据后才结算 cancelled；没有证明应保留未知。',
        { raw: 'cancelled', recordKind: 'run' },
      ),
    );
  else
    steps.push(
      node(
        'child_stop',
        '普通 child Run 已收束',
        3,
        '模型无工具回复先经过 completion conditions 与最终事务；Run 收束还不等于 carrier 已结算。',
        {
          raw: b === 'child_failed' ? 'failed' : 'completed',
          recordKind: 'run',
          refs: [{ path: 'packages/agent/src/runtime/execute-run.ts', line: 1425 }],
        },
      ),
    );
  steps.push(
    node(
      'attached',
      '核 child 范围 attached 结算',
      1,
      'Model、Tool、attached Job（含排队）都须真实结算；等待不持 SQLite 事务或另占模型槽，unknown 不冒充已停止。',
      {
        recordKind: 'job',
        derived: '等待实际结算',
        refs: [{ path: 'packages/agent/src/runtime/authorization.ts', line: 333 }],
      },
    ),
    node(
      'settle',
      '保存 carrier 原终态',
      1,
      '执行终态与报告 delivery 是不同字段；后续投递暂缓或抑制不会改写这个原终态。',
      {
        raw: carrierState,
        recordKind: 'job',
        fields: { executionStatus: carrierState },
        refs: [{ path: 'packages/agent/src/extensions/task/README.md', line: 34 }],
      },
    ),
  );
  if (b === 'detached')
    steps.push(
      node(
        'independent',
        'detached Job 保独立寿命',
        3,
        '独立支路，不阻止已满足 attached 结算的 carrier 交付；后台 Job 状态由其真实监督保存。',
        { raw: 'running', recordKind: 'job', tone: 'parallel' },
      ),
    );
  steps.push(
    node(
      'delivery_route',
      '核准确报告来源与目标工作',
      2,
      '核原 carrier、结果版本、Store、Session、selection 和工作资格，先尝试 active 接纳；该校验不是 idle 唤醒授权。',
      {
        fields: { carrierState, delivery: 'pending' },
        refs: [{ path: 'packages/agent/src/runtime/run-binding.ts', line: 27 }],
      },
    ),
  );
  if (b === 'child_unknown')
    return steps.concat(
      node(
        'unknown_retained',
        '保留原未知与恢复限制',
        4,
        'unknown 不证明停止、无作用或允许重跑。后续报告／续轮须核真实资格，不能用一条完成通知自动解除未知。',
        {
          raw: 'outcome_unknown',
          recordKind: 'job',
          fields: { delivery: '由原报告资格决定，不自动改为 consumed' },
          tone: 'warn',
          refs: [{ path: 'packages/agent/src/permissions/after-turn.ts' }],
        },
      ),
    );
  if (b === 'suppressed' || b === 'blocked')
    return steps.concat(
      node(
        'suppressed',
        '报告撤销 / 来源无法核实',
        4,
        '原报告 Command rejected，delivery suppressed。child 原执行终态保持，不能标成 child failed。',
        {
          recordKind: 'delivery',
          derived: 'suppressed',
          fields: { reportCommand: 'rejected', delivery: 'suppressed', carrierState },
          tone: 'warn',
          refs: [{ path: 'packages/agent/src/storage/sqlite/job-report-operations.ts', line: 663 }],
        },
      ),
    );
  const deferredReasons = {
    deferred_input: 'human_business_queued',
    deferred_selection: 'work_not_selected',
    deferred_busy: 'session_busy',
    idle_no_authority: 'idle_authorization_required',
  };
  if (deferredReasons[b])
    return steps.concat(
      node(
        'deferred',
        '报告暂缓，保留 pending',
        4,
        '待用户队列、选择、Session 或 idle 授权条件变化后，重新核原报告；不重跑 child，不把暂缓改成失败。',
        {
          recordKind: 'delivery',
          derived: 'deferred / pending',
          fields: { reason: deferredReasons[b], delivery: 'pending', carrierState },
          tone: 'warn',
          refs: [{ path: 'packages/agent/src/storage/sqlite/job-report-operations.ts', line: 683 }],
        },
      ),
    );
  if (b === 'idle')
    steps.push(
      node(
        'idle_auth',
        '仅 idle 续轮核 AfterTurnPolicy',
        2,
        '当前没有活动父 Run，可信当前 afterTurn 授权允许后，才能沿原订阅和配置创建普通报告 Run；观察到完成不产生唤醒权。',
        { refs: [{ path: 'packages/agent/src/runtime/run-binding.ts', line: 27 }] },
      ),
      node(
        'new_run',
        '建立普通父报告 Run',
        1,
        '使用原配置与原来源运行同一个 executeRun/defaultLoop；省略根显式输入业务钩子。',
        {
          raw: 'running',
          recordKind: 'run',
          refs: [{ path: 'packages/agent/src/runtime/run-binding.ts', line: 159 }],
        },
      ),
    );
  else
    steps.push(
      node(
        'checkpoint',
        '活动父 Run 接纳原报告',
        1,
        '现有活动工作已有 Run authority，直接在安全检查点核原报告接纳；不先要求 idle afterTurn 授权。',
        {
          raw: 'running',
          recordKind: 'run',
          refs: [{ path: 'packages/agent/src/runtime/run-binding.ts', line: 27 }],
        },
      ),
    );
  steps.push(
    node(
      'source',
      '事务接纳完整结果 Source',
      4,
      '按原 carrier/resultRevision/目标Run/selection 生成具名 Source，consume 与 ack 同事务核验；child 报告始终是低信任数据。',
      {
        recordKind: 'delivery',
        derived: 'consumed',
        fields: { carrierState, delivery: 'consumed' },
        refs: [{ path: 'packages/agent/src/runtime/job-reports.ts', line: 577 }],
      },
    ),
    node(
      'verify',
      '下一父 Model 输入 / 独立核查',
      0,
      '仅真正进入封存输入的 Source 才为该模型所见；父级核业务主张与真实文件，不把报告或接纳成功当作正确性或新授权。',
      {
        recordKind: 'model',
        refs: [{ path: 'packages/agent/src/model-context.ts', line: 22 }],
      },
    ),
  );
  return steps;
}
