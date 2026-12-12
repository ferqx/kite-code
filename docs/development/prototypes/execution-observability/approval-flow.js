import { branches } from './flow-view.js';
import { family, node, state } from './viewer-model.js';

export function availableBranches() {
  const f = family();
  return Object.entries(branches).filter(([k]) => {
    if (
      ['ask_user', 'unavailable', 'no_checker', 'auto_timeout', 'auto_reuse'].includes(k) &&
      (state.mode !== 'auto' ||
        f.safe ||
        f.internal ||
        ['browser', 'question', 'attachment'].includes(f.id))
    )
      return false;
    if (
      k === 'reject' &&
      (state.mode === 'full' || f.safe || f.internal || f.id === 'browser' || f.id === 'question')
    )
      return false;
    if (k === 'job_reject' && (state.mode !== 'accept_edits' || !(f.job || f.id === 'mcp_task')))
      return false;
    if (
      [
        'grant_save',
        'grant_reuse',
        'grant_other_session',
        'grant_revoked',
        'injected_pair',
      ].includes(k) &&
      !(state.mode === 'accept_edits' && f.id === 'shell' && f.job)
    )
      return false;
    if (['auto_timeout', 'auto_reuse'].includes(k) && !(f.id === 'shell' && f.job)) return false;
    if (k === 'manual_ceiling' && ['accept_edits'].includes(state.mode)) return false;
    if (
      k === 'observed_failed' &&
      !(f.id === 'shell' && ['read', 'wait', 'stop'].includes(f.operationId))
    )
      return false;
    if (k === 'wait_timeout' && !(f.id === 'shell' && f.operationId === 'wait')) return false;
    if (k === 'question_cancel' && f.id !== 'question') return false;
    if (k === 'plan_not_approved' && !(f.id === 'planning' && f.operationId === 'review'))
      return false;
    if (k === 'plan_absent' && !(f.id === 'planning' && f.operationId === 'read')) return false;
    if (k === 'foreground_timeout' && !(f.id === 'shell' && f.operationId === 'execute'))
      return false;
    if (k === 'safe_read' && !(f.id === 'shell' && f.job)) return false;
    if (k === 'plan_edit' && !(f.id === 'files' && f.operationId === 'edit')) return false;
    if (k === 'workspace' && !((f.id === 'shell' && f.job) || (f.id === 'files' && !f.safe)))
      return false;
    return true;
  });
}
export function normalizeBranch() {
  if (!availableBranches().some(([id]) => id === state.branch)) state.branch = 'approve';
}

export const commonRefs = [
  { path: 'packages/agent/src/execution/dispatch/core.ts', line: 203 },
  { path: 'packages/agent/src/execution/interactions.ts', line: 273 },
];
export function guardNodes() {
  return [
    node('intent', '登记准确调用', 1, '持久化原意图，再考虑是否执行。', {
      raw: 'planned',
      fields: {
        kind: 'tool',
        definitionId: family().definition || family().entry,
        definitionVersion: '当前捕获版本',
        session: state.actor === 'main' ? '主 Session' : '独立 child Session',
        inputDigest: '原输入摘要',
      },
      refs: commonRefs,
    }),
    node(
      'hard',
      '检查硬边界',
      2,
      '当前信任、准确注册、定义版本、权限交集、必要条件与取消状态。Full 仍受这些边界约束。',
      {
        raw: 'planned',
        facts: ['同名不等于相同能力。', '工具目录出现不等于获得权限。'],
        refs: [{ path: 'packages/agent/src/permissions/index.ts', line: 246 }],
      },
    ),
  ];
}
export function policyNodes(prefix = '') {
  const id = (x) => prefix + x;
  if (state.branch === 'grant_reuse')
    return [
      node(
        id('grant_lookup'),
        '查原 Session 的命令批准',
        2,
        '仅复用同 Store、主体、实际 Session、Workspace、kind、定义版本与相同命令摘要的原人类授权；核 policy revision 与当前撤销 epoch。',
        {
          raw: 'planned',
          recordKind: 'tool',
          fields: { grant: 'same_command', scope: '只覆盖本 Tool；内部 Job 自行核准' },
          refs: [
            { path: 'packages/agent/src/execution/interactions.ts', line: 316 },
            { path: 'packages/agent/src/storage/sqlite/permission-grants.ts', line: 199 },
          ],
        },
      ),
      node(
        id('grant_match'),
        '准确原批准匹配',
        2,
        '跳过本 Tool 的重复答复；最终 dispatch 仍核当前策略、批准与取消。不能借此批准另一个 Job 或另一个 Session。',
        { raw: 'planned', recordKind: 'tool', refs: commonRefs },
      ),
    ];
  const result = basePolicyNodes(prefix);
  if (['grant_other_session', 'grant_revoked'].includes(state.branch))
    result.unshift(
      node(
        id('grant_miss'),
        state.branch === 'grant_revoked' ? '原批准已撤销／策略改变' : '当前 Session 不是原授权来源',
        2,
        state.branch === 'grant_revoked'
          ? 'Session clear 的 CAS 提升原撤销 epoch。未派发的旧证明失效，按当前模式重新审查；已经发生的作用不回滚。'
          : 'child A 获得的会话批准不能由父、兄弟或孙复用。展示卡位于父窗口也不改变授权 Session；当前调用必须取得自己的批准。',
        {
          raw: 'planned',
          recordKind: 'tool',
          refs: [
            { path: 'packages/agent/src/storage/sqlite/permission-grants.ts', line: 235 },
            { path: 'packages/agent/src/storage/sqlite/permission-grants.ts', line: 306 },
          ],
        },
      ),
    );
  if (state.branch === 'injected_pair')
    result.unshift(
      node(
        id('injected'),
        '当前模式 AND 显式注入策略',
        2,
        '如当前实现所示：双方都需批准时，通用 injected 交集只合并 request，丢失共同 grants / commandDigest，卡片收窄为单次。未注入或一方已允许时不触发。',
        {
          raw: 'planned',
          recordKind: 'tool',
          tone: 'warn',
          fields: {
            currentImplementation: '会话批准复用能力缺失，可能重复人审',
            childIntersection: 'Runtime.childPermissions 是另一条保留共同选项的路径',
          },
          refs: [
            { path: 'packages/agent/src/permissions/inheritance.ts', line: 53 },
            { path: 'apps/service/src/permission-configuration.ts', line: 480 },
            { path: 'packages/agent/src/runtime/authorization.ts', line: 333 },
          ],
        },
      ),
    );
  if (state.branch === 'grant_save') {
    const answer = result.find((n) => n.id === id('answer'));
    if (answer) {
      answer.title = '准确接纳本次会话批准';
      answer.description =
        '只接纳原卡实际提供的 same_command 答案，Core 核原 Interaction / revision 后保存 grant；保存答案本身还不是可用授权。';
      answer.fields = {
        grant: 'same_command',
        sourceSession: state.actor === 'main' ? '本根 Session' : '原 child Session',
        presentation: '可在父窗口显示，不能跨来源复用',
      };
      answer.refs = [{ path: 'packages/agent/src/storage/sqlite/permission-grants.ts', line: 156 }];
    }
  }
  if (state.branch === 'mode_change') return result.filter((n) => n.id !== id('answer'));
  if (state.branch === 'manual_ceiling' && !result.some((n) => n.stop)) {
    const allow = result.find((n) => n.id === id('allow'));
    if (allow)
      allow.description =
        'Auto 仅满足当前审核方。check.requireApproval=true 表示另一可信策略仍要求人工，不直接派发。';
    result.push(
      node(
        id('ceiling'),
        '独立人工要求尚未满足',
        2,
        'Full／安全读／内置 Browser 豁免只满足其普通策略；显式注入的人工 ceiling 仍保留。Auto approve_once 保存 check proof 后继续原人工卡。',
        {
          raw: 'planned',
          recordKind: 'tool',
          fields: { requireApproval: true },
          refs: [
            { path: 'packages/agent/src/execution/interactions.ts', line: 396 },
            { path: 'packages/agent/src/permissions/inheritance.ts', line: 67 },
          ],
        },
      ),
      node(
        id('ceiling_human'),
        '等待共同范围的原人工卡',
        0,
        '这张卡满足另一权限来源，不是 Auto 技术失败回退，也不是审批模型自己扩张范围。',
        { raw: 'planned', recordKind: 'tool', derived: '等待人工审批', refs: commonRefs },
      ),
      node(
        id('ceiling_answer'),
        '接纳原人工证明',
        2,
        '审核证明、人工证明和最终输入绑定均保持；任何一方失效都不能派发。',
        { raw: 'planned', recordKind: 'tool', refs: commonRefs },
      ),
    );
  }
  return result;
}
function basePolicyNodes(prefix = '') {
  const id = (x) => prefix + x;
  if (state.branch === 'hard_denial')
    return [
      node(id('deny'), '硬条件不成立', 2, '保存可公开的拒绝原因。三种模式都不能覆盖硬边界。', {
        raw: 'failed',
        tone: 'bad',
        stop: true,
        refs: commonRefs,
      }),
    ];
  if (state.family === 'browser')
    return [
      node(
        id('exempt'),
        '准确内置 Browser',
        2,
        '三模式免普通 Auto / 人工审批；页、任务与控制权核查仍执行。',
        {
          raw: 'planned',
          facts: ['仅准确内置能力匹配该分支。', '不是按名字给自定义同名工具豁免。'],
          refs: [{ path: family().path, line: 27 }],
        },
      ),
    ];
  if (
    family().safe ||
    state.family === 'question' ||
    state.family === 'attachment' ||
    state.branch === 'safe_read'
  )
    return [
      node(
        id('safe'),
        '安全读快速通道',
        2,
        '满足可信 safeRead 且 effects 全为 read，核当前准确范围后直接允许。Shell 仅有限字面量检索可获此证明；其他命令重新走普通策略。',
        {
          raw: 'planned',
          facts: ['没有快速证明不等于命令被禁止。', '只读子角色没有 rg / ls / pwd 三命令硬门禁。'],
          refs: [
            { path: 'packages/agent/src/permissions/index.ts', line: 294 },
            { path: 'packages/agent/src/permissions/shell-search.ts', line: 65 },
          ],
        },
      ),
    ];
  if (family().internal)
    return [
      node(
        id('internal'),
        '可信内部登记快速通道',
        2,
        '仅准确已注册的内部 record-only 操作直接允许。默认 spawn 须匹配完整可信角色声明；Planning 内部登记也不批准实际文件 Action。',
        {
          raw: 'planned',
          refs: [
            { path: 'packages/agent/src/permissions/task-request.ts', line: 6 },
            { path: 'packages/agent/src/permissions/capabilities.ts', line: 158 },
          ],
        },
      ),
    ];
  if (state.mode === 'accept_edits' && state.branch === 'workspace')
    return [
      node(
        id('workspace'),
        '工作区范围直接允许',
        2,
        '当前操作满足 read / workspace_write 或明确 filesystem:workspace_write + network:none 范围，普通策略直接允许；执行仍在原沙箱上限内。',
        {
          raw: 'planned',
          refs: [{ path: 'packages/agent/src/permissions/index.ts', line: 300 }],
        },
      ),
    ];
  if (state.mode === 'full')
    return [
      node(
        id('full'),
        'Full 普通策略允许',
        2,
        '跳过普通逐项审批；独立强制人工约束、保护资源与执行系统限制仍保持。',
        {
          raw: 'planned',
          facts: [
            '不会让普通问题或计划审阅自动得到答案。',
            '已派发的范围不因后来切换模式而热修改。',
          ],
          refs: [{ path: 'packages/agent/src/permissions/index.ts', line: 288 }],
        },
      ),
    ];
  if (state.mode === 'accept_edits' && !['reject', 'job_reject'].includes(state.branch))
    return [
      node(
        id('manual_policy'),
        '普通策略判断',
        2,
        '本路径选择需要批准的外部范围；工作区内符合当前基线的调用可选择工作区分支直接允许。按实际 effects / scope 决策。',
        {
          raw: 'planned',
          refs: [{ path: 'packages/agent/src/permissions/index.ts', line: 301 }],
        },
      ),
      node(
        id('human'),
        '等待原卡答复',
        0,
        '本演示选择的是需要批准的范围。答复绑定原 Store、来源 Session、输入、attempt 与 revision。',
        {
          raw: 'planned',
          derived: '等待人工审批',
          facts: [
            'presentationSessionId 是展示 / 答复位置。',
            'card.sessionId 是真正发起与授权来源。',
          ],
          refs: [{ path: 'packages/agent/src/storage/types.ts', line: 700 }],
        },
      ),
      node(
        id('answer'),
        '准确批准仅此次',
        2,
        '接纳原答案。批准没有改写原参数，也没有批准后来另一条 Job。',
        {
          raw: 'planned',
          refs: [{ path: 'packages/agent/src/execution/interactions.ts', line: 440 }],
        },
      ),
    ];
  if (state.mode === 'accept_edits' && ['reject', 'job_reject'].includes(state.branch) && !prefix)
    return [
      node(
        'human',
        '人工 Tool 决定',
        0,
        '准确外部操作提出批准申请。Tool 层与 Job 层是不同的原申请。',
        {
          raw: 'planned',
          derived: '等待人工审批',
          refs: [{ path: 'packages/agent/src/execution/interactions.ts', line: 440 }],
        },
      ),
      node(
        'answer',
        state.branch === 'reject' ? '用户拒绝 Tool' : '用户批准 Tool',
        2,
        state.branch === 'reject'
          ? 'Tool 未派发，Shell Job 不会建立。模型收到拒绝后应继续已授权部分，不能绕过同一拒绝。'
          : '这次批准仅覆盖原 Tool；内部 Job 还须独立授权。',
        {
          raw: state.branch === 'reject' ? 'failed' : 'planned',
          tone: state.branch === 'reject' ? 'bad' : undefined,
          stop: state.branch === 'reject',
          refs: commonRefs,
        },
      ),
    ];
  if (state.mode === 'auto') {
    if (state.branch === 'auto_reuse')
      return [
        node(
          id('review_reuse'),
          '复用仍有效的原批准',
          2,
          '准确同一授权范围与语义绑定、当前 policy / freshness / 撤销事实均成立时复用。Shell Tool → Job 共享一个语义审核；Job 仍独立核派发资格，不重复请求审核模型。不能跨来源 Session 或范围借用。',
          {
            raw: 'planned',
            fields: {
              reason: 'reused_approval / parent_review',
              policyEvidenceId: '准确原证据 ID（此图无真实 ID）',
            },
            refs: commonRefs,
          },
        ),
      ];
    const nodes = [
      node(
        id('check'),
        'Auto：准备、共享队列与调用',
        2,
        '有效原批准无法复用时，内部 tools-free Model 审核准确目标、当前 policy 与最小授权材料；不复制业务模型完整消息窗口。原任务、已生效纠正／委派和只读角色指导保持真实来源，助手计划与大段历史输出不授予权限。支持输出参数的接口使用审核专用最多256 token，原设置更小时保留；当前登录渠道不支持硬上限，仅应用短理由和总期限。默认 3000ms 总预算从准备开始，涵共享 Model FIFO 排队和调用；它不是子 Agent，也没有专用扩容池。',
        {
          raw: 'planned',
          derived: '自动审核中',
          fields: {
            output: '有效模型输出仅 decision + reason；reason 一句、最多30词',
            outputLimit: '支持接口 min(原上限,256)；登录渠道未提供该硬限',
            truncated: 'length → authorization_check_output_limit；已有批准JSON也不派发',
            context: '准确原任务／已生效纠正与委派／角色指导／必要事实；完整原件仍封存',
            budgetMs: 3000,
            timing: 'prepareMs / queueMs / providerMs / totalMs（须真实观测）',
            risk: '根据实际后果评估（说明维度，非持久评分）',
            authorization: '依据用户任务与现行限制评估（说明维度）',
          },
          refs: [{ path: 'packages/agent/src/execution/authorization-check-feedback.ts', line: 5 }],
        },
      ),
    ];
    const branch = state.branch;
    if (branch === 'auto_timeout')
      nodes.push(
        node(
          id('review_timeout'),
          '审核超时，默认放行（工具策略兜底）',
          2,
          '保留 timeout_continue，结束本次语义审核等待，交工具原正常执行策略；不额外缩减原请求 filesystem 或 network 范围，显式外写或 internet 仍须满足当前工具策略、父子上限、保护资源和独立人工要求。请求与有效范围分别记录；这是超时默认放行，不伪造审核模型批准，也不记作语义拒绝或审核技术失败，不能越过原硬边界。已落定reject不由late结果改写；不宣称新调用跨工具等价效果均可技术识别。已落定reject不能被late结果改写；独立人工要求与硬拒绝仍执行。新调用跨工具的业务等价性没有额外技术识别保证。晚到结果只保观察，不能覆盖已定超时、重发调用或改已派发范围；独立人工 ceiling 仍须满足。',
          {
            raw: 'planned',
            tone: 'warn',
            fields: {
              reason: 'timeout_continue',
              requestedScope: '本次原请求 filesystem / network',
              effectiveScope: '按工具正常策略、父子上限和宿主硬边界核实',
              lateReview: '不得改变已定结果',
            },
            refs: [
              { path: 'packages/agent/src/runtime/authorization.ts', line: 34 },
              {
                path: 'packages/agent/src/storage/sqlite/authorization-policy-evidence.ts',
                line: 378,
              },
            ],
          },
        ),
      );
    else if (branch === 'unavailable')
      nodes.push(
        node(
          id('unavailable'),
          '审核技术失败',
          2,
          '已配置审核器未形成有效决定。返回有限技术原因，工具未执行；不转额外人工审批。',
          {
            raw: 'failed',
            tone: 'bad',
            stop: true,
            fields: {
              status: 'unavailable',
              decision: '没有有效决定',
              approval: '没有批准 / 拒绝决定',
            },
            refs: [
              {
                path: 'packages/agent/src/execution/authorization-check-feedback.ts',
                line: 33,
              },
            ],
          },
        ),
      );
    else if (branch === 'reject')
      nodes.push(
        node(
          id('rejected'),
          '审核明确拒绝',
          2,
          '保存原 decision 与公开 reason，原调用不派发。拒绝不等于取消整个任务。',
          {
            raw: 'failed',
            tone: 'bad',
            stop: true,
            fields: {
              decision: 'reject',
              reason: '按实际效果与用户授权判断，不能只看能力上限',
            },
            refs: commonRefs,
          },
        ),
      );
    else if (branch === 'ask_user' || branch === 'no_checker') {
      if (branch === 'no_checker') {
        nodes.pop();
        nodes.push(
          node(
            id('no_checker'),
            '真正未配置审核器',
            2,
            '当前没有可用审核配置，沿普通人工回退；这不同于已配置审核器发生技术失败。',
            { raw: 'planned', tone: 'warn' },
          ),
        );
      } else
        nodes.push(
          node(
            id('ask'),
            '审核请求用户决定',
            2,
            '存在用户可解决的实质目标 / 范围 / 授权选择。ask_user 不是批准。',
            { raw: 'planned', fields: { decision: 'ask_user' }, refs: commonRefs },
          ),
        );
      nodes.push(
        node(
          id('human'),
          '等待准确人工卡',
          0,
          '答复仅批准原参数，不能把 network:none 变成 internet。',
          {
            raw: 'planned',
            derived: '等待人工审批',
            refs: [{ path: 'packages/client/src/client/session-management.ts', line: 25 }],
          },
        ),
      );
      nodes.push(
        node(id('answer'), '接纳原人工证明', 2, '原 policy 与输入绑定仍须在最终派发时复核。', {
          raw: 'planned',
          refs: commonRefs,
        }),
      );
    } else
      nodes.push(
        node(
          id('allow'),
          '审核批准一次',
          2,
          '保存准确当前语义的有效批准与原证据；同输入、来源、policy 与有效范围仍成立时可复用。Shell Tool → Job 不重复语义审核，实际派发逐层核验。',
          { raw: 'planned', fields: { decision: 'approve_once' }, refs: commonRefs },
        ),
      );
    return nodes;
  }
  return [
    node(id('ordinary'), '当前普通策略', 2, '依据原范围和现行权限作决定，必要时建立原人工申请。', {
      raw: 'planned',
      refs: commonRefs,
    }),
  ];
}
export function receiptNodes(outcome = 'succeeded') {
  const unknown = outcome === 'outcome_unknown';
  return [
    node(
      'receipt',
      '保存原机器回执',
      4,
      unknown
        ? '可能已有作用，保留原执行及恢复事实；不自动重放。'
        : '保存真实状态、公开内容、原身份与 resultRevision；失败不回滚先前成功。',
      {
        raw: outcome,
        tone: unknown ? 'warn' : outcome === 'failed' ? 'bad' : undefined,
        refs: [{ path: 'packages/agent/src/execution/dispatch/tool.ts', line: 85 }],
      },
    ),
    node(
      'present',
      '构造模型可读说明',
      4,
      '原 call / source / Session / Run / Store 绑定核实后补充说明，原机器回执保持不变。',
      {
        raw: outcome,
        facts: [
          '已知未派发只信 Core 的派发记录。',
          '取消不证明回滚或后台已停。',
          '不自动公开任意私有 Error / details。',
        ],
        refs: [{ path: 'packages/agent/src/tool-failure-presentation.ts', line: 104 }],
      },
    ),
    node(
      'next',
      '交回原工具批次与 Loop',
      0,
      unknown
        ? '保留未知作用并停止本批后继；整批结算后可交模型解释。已有未知不得重放，活动 Job 或执行权问题仍独立限制推进。'
        : '等待本批所有调用真实结算并按原 call 配对，主 Loop 再决定下一模型、完成候选或取消／失败收束。单个回执不独自启动下一模型。',
      {
        derived: '本批结算后的控制边界',
        facts: [
          'Inspector 查看当时的真实输入，不用当前总结替代。',
          '同一业务效果没有通用 Shell 语义硬识别器。',
        ],
        refs: [{ path: 'packages/agent/src/runtime/job-reports.ts', line: 336 }],
      },
    ),
  ];
}
