import { demoCase, heading } from './flow-view.js';
import { copy } from './viewer.js';
import {
  content,
  data,
  esc,
  json,
  modeNames,
  short,
  source,
  state,
  stateBadge,
  toast,
} from './viewer-model.js';

export function selectedCase() {
  return state.showDemo
    ? demoCase()
    : data.cases.find((c) => c.id === state.caseId) || data.cases[0];
}
function sessionLabel(c, id) {
  const s = c.sessions.find((s) => s.id === id);
  return (!s || s.relationshipUnknown ? '未知 ' : s.parentSessionId ? '子 ' : '主 ') + short(id, 8);
}
function sourceForLog(c, log) {
  if (!log) return null;
  const sourceId = log.details?.sourceId || log.objectId;
  return (
    (c.sourceMessageReceipts || []).find(
      (r) => r.sourceId === sourceId && r.sessionId === log.sessionId,
    ) || null
  );
}
function executionFor(c, log) {
  const id = log.details?.executionId || log.objectId;
  const source = sourceForLog(c, log);
  return (
    c.executions.find((e) => e.id === id) ||
    c.executions.find((e) => e.id === log.modelExecutionId) ||
    (source && c.executions.find((e) => e.id === source.carrierExecutionId)) ||
    null
  );
}
function relatedExecutions(c, e) {
  if (!e) return [];
  return c.executions.filter((x) => x.parentExecutionId === e.id || x.id === e.parentExecutionId);
}
function normalizedLogs(c) {
  return [...(c.logs || [])].sort((a, b) => {
    try {
      return BigInt(a.cursor) < BigInt(b.cursor) ? -1 : BigInt(a.cursor) > BigInt(b.cursor) ? 1 : 0;
    } catch {
      return String(a.cursor).localeCompare(String(b.cursor));
    }
  });
}
export function filteredLogs(c) {
  const q = state.query.trim().toLowerCase();
  return normalizedLogs(c).filter((log) => {
    const e = executionFor(c, log);
    const scoped = state.session === 'all' || log.sessionId === state.session;
    const cat = state.category === 'all' || log.category === state.category;
    const filter =
      state.eventFilter === 'all' ||
      (state.eventFilter === 'failures' &&
        ['failed', 'cancelled', 'outcome_unknown', 'rejected'].includes(log.recordedStatus)) ||
      (state.eventFilter === 'approvals' &&
        (log.category === 'interaction' || e?.authorization?.check || e?.authorization?.human)) ||
      (state.eventFilter === 'models' && (log.modelExecutionId || e?.kind === 'model'));
    const text = JSON.stringify({
      log,
      input: e?.kind === 'tool' ? e.input : undefined,
      definition: e?.definitionId,
      callId: e?.callId,
    }).toLowerCase();
    return scoped && cat && filter && (!q || text.includes(q));
  });
}
function logKey(log) {
  return log.sessionId + ':' + log.cursor;
}
function date(value) {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    !Number.isNaN(new Date(value).getTime())
    ? new Intl.DateTimeFormat('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        fractionalSecondDigits: 3,
        hour12: false,
      }).format(new Date(value))
    : '不可用';
}
export function renderLogs(preserveScroll = false) {
  const oldListScroll = preserveScroll ? document.querySelector('.log-list')?.scrollTop || 0 : 0;
  const oldDetailScroll = 0;
  const c = selectedCase();
  const logs = filteredLogs(c);
  const perPage = 100;
  state.page = Math.min(state.page, Math.max(0, Math.ceil(logs.length / perPage) - 1));
  const page = logs.slice(state.page * perPage, (state.page + 1) * perPage);
  const selected = state.executionFocus
    ? null
    : logs.find((l) => logKey(l) === state.logId) || page[0];
  if (selected) state.logId = logKey(selected);
  const categories = [...new Set((c.logs || []).map((l) => l.category))];
  content.innerHTML =
    heading(
      'EVENTS & ORIGINAL RECEIPTS',
      '按原身份，追到每一份决定和回执',
      '事件元数据、原执行、审批与模型输入分层查看。父 / 子日志由本原型按真实身份关联，不存在新增的生产聚合接口。',
      `<span class="tag ${c.origin === 'demo' ? 'demo' : 'real'}"><span class="dot"></span>${c.origin === 'demo' ? '示意数据 · 无实际执行' : c.origin === 'imported' ? '本地导入 · 来源未验证' : '真实测试证据 · 只读副本'}</span>`,
    ) +
    `${state.evidenceContext ? `<div class="callout info" style="margin-bottom:14px"><strong>从流程推演进入：${esc(state.evidenceContext.request)}</strong><br>${state.evidenceContext.matching ? '此案例包含同模式下的同类入口。' : '未核实此案例覆盖当前流程分支，以下展示代表案例。'} ${esc(state.evidenceContext.qualification)}</div>` : ''}<div class="card" style="margin-bottom:16px"><div class="controls"><div class="field grow"><label>证据来源</label><select id="log-case"><option value="demo-current" ${state.showDemo ? 'selected' : ''}>当前流程推演（非日志）</option>${data.cases.map((c) => `<option value="${esc(c.id)}" ${!state.showDemo && state.caseId === c.id ? 'selected' : ''}>${esc(c.title || c.id)} · ${esc(modeNames[c.mode] || c.mode || '未提供模式')}</option>`).join('')}</select></div><div class="stats-inline"><span><strong>${c.executions.length}</strong> 原执行快照</span><span><strong>${c.logs.length}</strong> 原事件</span><span class="tag">${esc(modeNames[c.mode] || c.mode || '未提供模式')}</span></div></div><div class="log-summary"><strong>${esc(c.title || c.id)}</strong><p>${esc(c.summary || '本地导入的只读证据')}</p>${c.finding ? `<div class="callout ${c.origin === 'demo' ? 'neutral' : ''}" style="margin-top:10px">${esc(c.finding)}</div>` : ''}${caseOutcome(c)}<details><summary>独立复核与连续压缩证据范围</summary>${pre(data.overview?.semanticReviewReferences || [])}<p class="hint">简化语义用例通过不能覆盖复杂原请求复现。真实staging原请求仍有误拒；不能宣称误判全部消除。连续压缩结论只适用于该有限Full单Run任务，证据列表不等于取回单项原结果全文。</p></details><div class="identity-tree">${c.sessions.map((s) => `<span>${s.relationshipUnknown ? '未核关系' : s.parentSessionId ? '↳ child' : 'root'} <code>${esc(short(s.id, 14))}</code></span>`).join('')}</div></div></div>` +
    `<div class="log-layout"><section class="card"><div class="panel-header"><h3>${c.origin === 'demo' ? '示意步骤' : '原 SessionLog 事件'}</h3><span class="tag">${c.origin === 'demo' ? '无真实时间戳' : '按 Store Decimal64 游标排序'}</span></div><div class="log-filters"><div class="search"><label class="visually-hidden" for="log-search">搜索事件、身份或Tool参数</label><input type="search" id="log-search" placeholder="搜索定义、Execution ID、call 或 Tool 参数…" value="${esc(state.query)}"></div><div class="field"><label for="log-session">来源 Session</label><select id="log-session"><option value="all">主 / 子全部（原型关联）</option>${c.sessions.map((s) => `<option value="${esc(s.id)}" ${state.session === s.id ? 'selected' : ''}>${esc(sessionLabel(c, s.id))}</option>`).join('')}</select></div><div class="field"><label for="log-category">原事件类别</label><select id="log-category"><option value="all">全部类别</option>${categories.map((cat) => `<option value="${esc(cat)}" ${state.category === cat ? 'selected' : ''}>${esc(cat)}</option>`).join('')}</select></div><div class="field"><label for="log-filter">关联观察</label><select id="log-filter">${[
      ['all', '全部事件'],
      ['failures', '事件当时失败 / 取消 / 未知'],
      ['approvals', '关联审批的原执行'],
      ['models', '模型执行 / 导航'],
    ]
      .map(
        ([k, v]) =>
          `<option value="${k}" ${state.eventFilter === k ? 'selected' : ''}>${v}</option>`,
      )
      .join(
        '',
      )}</select></div></div><div class="log-list table-wrap"><table class="log-table"><thead><tr><th>游标 / 时间</th><th>事件对象</th><th>来源</th><th>事件当时状态</th></tr></thead><tbody>${
      page
        .map((log) => {
          const e = executionFor(c, log);
          return `<tr tabindex="0" role="button" aria-label="查看事件 ${esc(log.cursor)} ${esc(log.summary)}" data-log="${esc(logKey(log))}" class="${selected && logKey(selected) === logKey(log) ? 'chosen' : ''}"><td><span class="mono">#${esc(log.cursor)}</span><span class="event-id">${date(log.occurredAt)}</span></td><td><span class="event-title">${esc(log.summary || log.category)}</span><span class="event-id mono">${esc(e?.definitionId || log.type || log.objectType || log.category)} · ${esc(short(log.objectId, 16))}</span></td><td><span class="session-pill">${esc(sessionLabel(c, log.sessionId))}</span></td><td>${log.recordedStatus ? stateBadge(log.recordedStatus) : '<span class="muted">不可用</span>'}</td></tr>`;
        })
        .join('') ||
      '<tr><td colspan="4"><div class="empty">没有匹配的原事件。<br>更换筛选或清空搜索；不会补造缺失日志。</div></td></tr>'
    }</tbody></table></div><div class="log-pagination"><span class="hint">${logs.length ? state.page * perPage + 1 : 0}–${Math.min((state.page + 1) * perPage, logs.length)} / ${logs.length} · 每页100条</span><div class="row"><button type="button" id="log-prev" class="small" ${state.page === 0 ? 'disabled' : ''}>上一页</button><button type="button" id="log-next" class="small" ${(state.page + 1) * perPage >= logs.length ? 'disabled' : ''}>下一页</button></div></div></section><aside class="card log-detail"><div class="panel-header"><h3>原始记录检查器</h3><button type="button" class="small" id="copy-record" ${selected ? '' : 'disabled'}>复制原事件</button></div><div style="padding:10px 16px;border-bottom:1px solid var(--line)"><label class="hint" for="execution-picker">也可直接检查原执行快照（不补造事件）</label><select id="execution-picker" style="width:100%;margin-top:5px"><option value="">按所选事件关联</option>${c.executions.map((e) => `<option value="${esc(e.id)}" ${state.executionFocus === e.id ? 'selected' : ''}>${esc(e.kind)} · ${esc(e.definitionId)} · ${esc(short(e.id, 9))}</option>`).join('')}</select></div>${(c.sourceMessageReceipts || []).length ? `<div style="padding:0 16px 10px"><label class="hint" for="source-picker">后台结果 Source → 实际接收 Model</label><select id="source-picker" style="width:100%;margin-top:5px"><option value="">选择准确原 Source</option>${c.sourceMessageReceipts.map((r) => `<option value="${esc(r.sourceId)}" ${state.focusSource === r.sourceId ? 'selected' : ''}>${r.childSessionId ? 'child' : 'Job'} · ${esc(short(r.sourceId, 18))}</option>`).join('')}</select></div>` : ''}<div class="tabs" role="tablist">${[
      ['event', '事件'],
      ['execution', '执行'],
      ['approval', '审批'],
      ['model', '模型所见'],
      ['output', '输出'],
      ['raw', '原 JSON'],
    ]
      .map(
        ([k, v]) =>
          `<button type="button" role="tab" data-log-tab="${k}" aria-selected="${state.detailTab === k}" class="${state.detailTab === k ? 'active' : ''}">${v}</button>`,
      )
      .join(
        '',
      )}</div><div class="content" id="log-detail-content">${selected || state.executionFocus ? logDetail(c, selected) : '<div class="empty">选择一条事件查看原记录</div>'}</div></aside></div><p class="footer-note">真实数据读取证明：${esc(c.origin === 'demo' ? '无数据库读取' : c.origin === 'imported' ? '本地导入，无数据库读取证明' : `只读打开已关闭的测试 Store；${c.logReadProof?.beforeCursor === c.logReadProof?.afterCursor ? '读取前后 cursor 未改变' : '见读取证明'}。`)} 原事件缺失的时间和旧状态显示不可用，不用当前执行快照回填。</p>`;
  bindLogs();
  document.querySelector('.log-list').scrollTop = oldListScroll;
  document.querySelector('.log-detail .content').scrollTop = oldDetailScroll;
}
function caseOutcome(c) {
  if (!c.outcome) return '';
  const outcome = c.outcome;
  return `<section data-case-outcome><h3>Run、工具、业务断言分别观察</h3>${kv({ sourceCaseId: c.sourceCaseId || c.id, displayId: c.displayId || c.id, Run: Array.isArray(outcome.runs) && outcome.runs.length ? outcome.runs.map((run) => `${run.sessionId}: ${run.status} (active=${run.isActive})`).join('；') : '未提供原 Run 快照，不从断言推断', Tool: outcome.toolStatusCounts ? json(outcome.toolStatusCounts) : '见原工具执行快照', assertionStatus: outcome.assertionStatus || '未记录', failure: outcome.failure || '无已记录失败原因', manualReviewRequired: outcome.fixtureResult?.manualReviewRequired ?? '未记录', failedChecks: Array.isArray(outcome.failedChecks) ? outcome.failedChecks.join('；') || '无已记录失败断言' : '未提供完整断言清单' })}<div class="callout neutral">assertions_passed 只表示机械断言通过，仍须语义复核；manualReviewRequired 按原 fixtureResult 展示。Run completed 和工具成功均不证明完整业务验收。</div>${c.semanticReview ? `<h3>独立语义复核结论（不改原断言）</h3>${kv({ assessment: c.semanticReview.assessment || c.semanticReview.independentAssessment || '未记录', runnerStatus: c.semanticReview.runnerStatus || '未记录', runnerFailure: c.semanticReview.runnerFailure || '无已记录失败原因' })}<p>${esc(c.semanticReview.reason || '未提供简短理由；见原证据。')}</p><details data-semantic-review-original><summary>独立语义复核原证据</summary>${pre(c.semanticReview)}</details>` : '<p class="hint">未附逐例语义结论；不能把机械绿记成全验收通过。</p>'}<p class="hint">未执行的后续断言保持未覆盖，不补成通过。</p></section>`;
}
function pre(value) {
  return `<pre>${esc(typeof value === 'string' ? value : json(value))}</pre>`;
}
function kv(obj) {
  return `<dl class="kv">${Object.entries(obj)
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v ?? '不可用')}</dd>`)
    .join('')}</dl>`;
}
function receiptsFor(c, e) {
  return (c.toolMessageReceipts || []).filter((r) => r.executionId === e?.id);
}
function approvalTrace(c, e) {
  const a = e.authorization || {};
  const check = a.check || {};
  const policy = a.policy || {};
  const checkId = check.executionId || policy.checkExecutionId;
  const reviewer = checkId
    ? (c.executions || []).find((entry) => entry.id === checkId && entry.kind === 'model')
    : null;
  const timing = check.timing || a.timing || reviewer?.result?.timing || {};
  const missing = '未记录（历史原件不补造）';
  const value = (v) =>
    v === undefined || v === null ? missing : typeof v === 'object' ? json(v) : v;
  return `<section data-approval-trace><h3>审核耗时、复用与执行范围</h3>${kv({ budgetMs: value(timing.budgetMs), prepareMs: value(timing.prepareMs), queueMs: value(timing.queueMs), providerMs: value(timing.providerMs), totalMs: value(timing.totalMs), startedAt: value(timing.startedAt), deadlineAt: value(timing.deadlineAt), policyEvidenceId: value(policy.evidenceId || a.policyEvidenceId || check.policyEvidenceId), reason: value(policy.reason || a.reason || check.reasonCode), sourceExecutionId: value(policy.sourceExecutionId), checkExecutionId: value(checkId), requestedScope: value(policy.requestedScope || a.requestScope || check.requestScope), effectiveScope: value(policy.effectiveScope || a.effectiveScope || check.effectiveScope) })}<p class="hint">只显示原记录实际提供的观测。默认 3000ms 是当前策略说明，不回填历史预算；reused_approval / parent_review 是来源关系，timeout_continue 表示审核超时，默认放行（工具策略兜底）；不伪造审核模型批准。只读任务指导仍存在，普通沙箱范围不构成角色独立的 OS 禁写保证。</p></section>`;
}
function logDetail(c, log) {
  const e = state.executionFocus
    ? c.executions.find((x) => x.id === state.executionFocus)
    : log
      ? executionFor(c, log)
      : null;
  const tab = state.detailTab;
  if (!log && tab === 'raw')
    return `<span class="tag">原执行快照 JSON · 没有补造事件</span>${pre(e)}`;
  if (!log && tab === 'event')
    return '<div class="callout neutral">当前直接检查原执行快照；未选择对应 SessionLog 事件。事件时间、旧状态和摘要均不补造。</div>';
  if (tab === 'raw')
    return `<span class="tag ${c.origin === 'demo' ? 'demo' : ''}">原事件 JSON</span>${pre(log)}<p class="hint">这只包含 SessionLog 原条目。下面各检查器关联别的原记录，不会写回该事件。</p>`;
  if (tab === 'event') {
    const source = sourceForLog(c, log);
    return `<div class="row between"><span class="tag">${esc(log.category)}</span>${log.recordedStatus ? stateBadge(log.recordedStatus) : '<span class="tag">历史状态不可用</span>'}</div><h3>${esc(log.summary || '事件')}</h3>${kv({ cursor: log.cursor, occurredAt: date(log.occurredAt), session: log.sessionId, type: log.type || log.objectType, objectId: log.objectId, revision: log.revision, modelNavigation: log.modelExecutionId || '无 / 不可用' })}<div class="callout neutral">SessionLog 只记录闭合元数据。命令、stdout 和错误正文不在这份事件中。</div>${log.details?.policy ? `<section><h3>原策略事件</h3>${pre(log.details.policy)}<p class="hint">source.kind=policy 的 id 是策略 Command；不会当作 Execution 跳转。原目标与准确审核模型仅沿已有执行绑定导航。</p></section>` : ''}${pre(log.details || {})}${source ? `<section><h3>原 Source 的准确关联</h3>${kv({ sourceId: source.sourceId, carrier: source.carrierExecutionId, acceptedRun: source.acceptance?.runId })}<p class="hint">此事件的对象仍是原 Source；下面通过原接纳记录关联 carrier 和实际接收 Model，不把事件改写为执行事件。</p><button type="button" class="small" data-execution-jump="${esc(source.carrierExecutionId)}" data-show-source="${esc(source.sourceId)}">打开原 carrier / Source →</button>${receiverLinks(source, 'source')}</section>` : e ? `<button type="button" class="small" data-detail-switch="execution">关联原 Execution → ${esc(short(e.id))}</button>` : ''}${c.origin !== 'demo' ? `<details><summary class="small">只读读取证明 / 原件位置</summary>${pre({ source: c.source, logReadProof: c.logReadProof, omittedFields: c.omittedFields })}</details>` : ''}`;
  }
  if (!e)
    return `<div class="empty">此事件没有可关联的 ${tab === 'model' ? '模型导航' : 'Execution'}。<br>保留缺失事实，不从名字或当前状态猜测。</div>`;
  if (tab === 'execution')
    return `<div class="row"><span class="tag">当前原执行快照</span>${stateBadge(e.status)}</div>${kv({ kind: e.kind, definition: e.definitionId + ' @ ' + e.definitionVersion, execution: e.id, parent: e.parentExecutionId, session: e.sessionId, run: e.runId, resultRevision: e.resultRevision, dispatchObserved: e.authorization?.dispatched === true ? '是' : e.authorization?.dispatched === false ? '否' : '不可用' })}<h3>原调用输入</h3><div class="callout neutral">${e.kind === 'tool' ? '真实 Tool 参数；公开 Execution 可关联 toolInput。' : '隔离合成夹具原件。生产 HTTP 不公开完整 Job 程序、Model 私有输入或恢复 manifest。'}</div>${e.kind === 'model' ? '<p class="hint">完整 System / Model 私有请求不在此数据包导出；实际工具回执见“模型所见”。</p>' : pre(e.input)}<h3>原结果</h3>${pre(e.result)}${
      e.parentExecutionId || relatedExecutions(c, e).length
        ? `<section><h3>原父子执行关联</h3><div class="jump-list">${relatedExecutions(c, e)
            .map(
              (r) =>
                `<button type="button" class="small" data-execution-jump="${esc(r.id)}">${esc(r.kind)} · ${esc(r.definitionId)} ${esc(short(r.id, 7))}</button>`,
            )
            .join('')}</div></section>`
        : ''
    }<p class="hint">展示快照不是事件发生时状态。授权观察不是可重用的批准凭证。</p>`;
  if (tab === 'approval') {
    const a = e.authorization;
    if (!a?.check && !a?.human && !a?.policy)
      return `<div class="callout neutral">原执行没有 Auto / 人工决定记录。可能直接允许、硬拒绝或属于特殊豁免；不能仅据这一缺项推断原因。</div>${pre(a || {})}${approvalTrace(c, e)}`;
    const approval = (c.approvals || []).find(
      (x) => (x.executionId || x.pending?.id || x.card?.executionId) === e.id,
    );
    return `<span class="tag">原授权观察 · 非 grant</span>${kv({ execution: e.id, sourceSession: e.sessionId, dispatched: a.dispatched })}${a.policy?.reason === 'timeout_continue' ? '<div class="callout info">审核超时，默认放行（工具策略兜底）。原审核尝试的failed/incomplete状态仍保留，不等于该工具未执行；实际派发和结果见原Execution。</div>' : ''}${a.check ? `<h3>Auto 原记录</h3>${kv({ modelExecutionId: a.check.executionId, status: a.check.status, decision: a.check.decision })}<div class="review-reason">${esc(a.check.reason)}</div><p class="hint">risk / authorization 是评估维度，没有独立持久评分。理由不能修改输入或系统范围。</p><button type="button" class="small" data-model-jump="${esc(a.check.executionId)}">打开审核模型原记录 →</button>` : ''}${a.policy ? `<h3>Auto 策略事实</h3>${pre(a.policy)}${a.policy.checkExecutionId ? `<button type="button" class="small" data-model-jump="${esc(a.policy.checkExecutionId)}">打开准确来源审核模型 →</button>` : ''}<p class="hint">policyEvidenceId 是策略 Command 身份，sourceExecutionId 才是原执行；parent_review 不产生第二次模型批准，timeout_continue 表示审核超时，默认放行（工具策略兜底），不伪造模型批准。</p>` : ''}${a.human ? `<h3>人工原决定</h3>${pre(a.human)}${approval ? pre(approval) : '<p class="hint">此包没有该卡正文；保留原 Interaction ID，可在原件定位。</p>'}` : ''}${approvalTrace(c, e)}<div class="callout info">这是原件当时的授权观察；历史 Tool / Job 分开审核的事实保留。当前 Auto 可对准确同一 Shell 语义复用，不能据新流程改写旧记录。答复位置与授权来源 Session 分开。</div>`;
  }
  if (tab === 'model') {
    const isModel = e.kind === 'model',
      m = (c.models || []).find((x) => x.requestId === e.id);
    const receipts = isModel
      ? (c.toolMessageReceipts || []).filter((r) => (r.receivedBy || []).includes(e.id))
      : receiptsFor(c, e);
    const sourceReceipts = (c.sourceMessageReceipts || []).filter((r) =>
      isModel ? (r.receivedBy || []).includes(e.id) : r.carrierExecutionId === e.id,
    );
    const ordered = [...receipts].sort(
      (a, b) =>
        Number(b.executionId === state.focusReceipt) -
          Number(a.executionId === state.focusReceipt) ||
        Number(b.firstRequestId === e.id) - Number(a.firstRequestId === e.id),
    );
    return `<span class="tag real">实际封存输入关联</span>${isModel ? kv({ requestId: e.id, purpose: m?.purpose || '见原执行', session: e.sessionId }) : kv({ originalExecution: e.id, kind: e.kind, callId: e.callId })}${m ? modelOutput(m) : ''}${
      sourceReceipts.length
        ? `<h3>后台结果 Source · ${sourceReceipts.length} 条</h3>${sourceReceipts
            .sort(
              (a, b) =>
                Number(b.sourceId === state.focusSource) - Number(a.sourceId === state.focusSource),
            )
            .map((r) => sourceReceiptView(r, isModel, e.id))
            .join('')}`
        : ''
    }${ordered.length ? `<h3>原 Tool 消息 · ${ordered.length} 条</h3>` + ordered.map((r) => `<details ${!isModel || r.executionId === state.focusReceipt || r.firstRequestId === e.id ? 'open' : ''}><summary>${esc(r.executionId === state.focusReceipt ? '刚才选择的消息' : r.firstRequestId === e.id ? '本轮首次收到' : '历史上下文')} · ${esc(short(r.executionId, 12))}${r.complete === false ? ' · 正文已省略' : ''}</summary><section>${kv({ toolExecution: r.executionId, toolCall: r.callId, firstReceiver: r.firstRequestId || (r.receivedBy || [])[0], sourceIds: Array.isArray(r.message?.sourceIds) ? r.message.sourceIds.join(', ') : '不可用' })}${r.complete === false ? `<div class="callout neutral">此副本没有完整消息正文；不能据此判断模型当时未收到。原件仍在封存输入。</div>${pre({ complete: false, omittedFields: r.omittedFields })}` : pre(r.message?.content ?? r.message)}${receiverLinks(r, 'tool')}</section></details>`).join('') : ''}${!ordered.length && !sourceReceipts.length ? '<div class="callout neutral">本包未关联这份执行的 Tool 消息或后台 Source。保留缺失事实，不能推断没有投递。</div>' : ''}<p class="hint">Tool 回执与后台 Source 分别关联实际模型输入。Source 虽用 role=user 承载，正文是具名低信任结果，不是人类新指令或授权。省略内容、当前快照与旧输入不互相补造。</p>`;
  }
  if (tab === 'output') {
    const out = c.jobOutput?.[e.id] || c.jobOutput?.[e.parentExecutionId];
    const nested = e.result?.details?.execution?.id;
    const ref = out || c.jobOutput?.[nested];
    return `<h3>原执行输出</h3>${ref ? pre(ref) : '<div class="callout neutral">当前执行没有导出的输出流。Shell 的输出属于原 Job，可先跳转关联 Job；并非所有工具都有 stdout / stderr。</div>'}${relatedExecutions(
      c,
      e,
    )
      .map(
        (r) =>
          `<button type="button" class="small" data-execution-jump="${esc(r.id)}">${esc(r.definitionId)} · ${esc(short(r.id))}</button>`,
      )
      .join(
        '',
      )}<h3>交付 / 接纳事实</h3>${pre({ delivery: e.delivery, deliveryReason: e.deliveryReason, afterTurn: e.afterTurn, resultAcceptance: e.resultAcceptance })}<p class="hint">attached Job、独立后台 Job、child 报告的交付与生命周期不同。输出丢失区间不补造。</p>`;
  }
  return '';
}
function receiverLinks(r, kind) {
  const ids = Array.isArray(r.receivedBy) ? r.receivedBy : [],
    attr =
      kind === 'source'
        ? `data-source-id="${esc(r.sourceId)}"`
        : `data-receipt-id="${esc(r.executionId)}"`;
  const button = (id) =>
    `<button type="button" class="small" data-model-jump="${esc(id)}" ${attr}>接收模型 ${esc(short(id, 10))} →</button>`;
  return `${ids[0] ? button(ids[0]) : '<p class="hint">接收 Model 不可用</p>'}${ids.length > 1 ? `<details><summary>全部实际接收模型 · ${ids.length}</summary><div class="jump-list">${ids.map(button).join('')}</div></details>` : ''}`;
}
function sourceReceiptView(r, isModel, modelId) {
  const reception = (r.receptions || []).find((x) => x.requestId === modelId),
    open = !isModel || r.sourceId === state.focusSource || r.firstRequestId === modelId;
  return `<details ${open ? 'open' : ''}><summary>${r.childSessionId ? '子 Agent 报告' : '后台 Job 结果'} · ${esc(short(r.sourceId, 16))}</summary>${kv({ sourceId: r.sourceId, carrier: r.carrierExecutionId, resultRevision: r.resultRevision, childSession: r.childSessionId, targetSession: r.sessionId, acceptedRun: r.acceptance?.runId, selection: r.acceptance?.selectionId, firstReceived: r.firstRequestId, relationship: reception?.relationship || '见原接纳事实' })}<div class="callout neutral">报告进入模型不改变原执行结果，也不产生授权；delivery 接纳成功不证明报告语义正确。</div>${r.complete === false ? `<div class="callout">正文已省略，见原件完整性范围。</div>${pre(r.omittedFields)}` : pre(r.message?.content ?? r.message)}<button type="button" class="small" data-execution-jump="${esc(r.carrierExecutionId)}" data-show-source="${esc(r.sourceId)}">打开原 carrier / Source →</button>${receiverLinks(r, 'source')}<details><summary>原 Source、接纳事实与读取证明</summary>${pre({ source: r.source, acceptance: r.acceptance, acceptedRun: r.acceptedRun, receptions: r.receptions, complete: r.complete, omittedFields: r.omittedFields, sourceEvidence: r.sourceEvidence })}</details></details>`;
}
function modelOutput(m) {
  const calls =
    Array.isArray(m.emittedToolCalls) && m.emittedToolCalls.length
      ? m.emittedToolCalls
      : Array.isArray(m.toolCalls)
        ? m.toolCalls
        : [];
  const readable = calls.map((call) => {
    let args = call.arguments;
    try {
      if (typeof args === 'string') args = JSON.parse(args);
    } catch {}
    return { callId: call.id, name: call.name, arguments: args };
  });
  const material = m.reviewInput?.authorizationContext;
  const materialSummary = material
    ? `<section data-review-material><h3>本次审核材料</h3>${kv({ '材料状态': material.availability, '执行目录': material.executionBase?.cwd, '原任务与纠正': Array.isArray(material.taskInputs) ? material.taskInputs.length : '未记录', '已读材料': Array.isArray(material.recordedReads) ? material.recordedReads.map((read) => read?.path ?? '未记录路径').join('、') || '无' : '原记录未提供', '输出上限': m.reviewInput.settings?.maxOutputTokens ?? '原记录未提供该参数', '思考程度': m.reviewInput.settings?.reasoningEffort ?? '未记录' })}<p class="hint">输出上限的单位为token。只展示原审核实际提供的材料和设置；缺失不补成256。文件观察是历史资料，不授予权限，也不代表当前磁盘状态。</p></section>`
    : '';
  return `${materialSummary}${m.reviewInput ? `<h3>封存审核目标与上下文（调用阶段见原记录）</h3><details><summary>展开原审核输入</summary>${pre(m.reviewInput)}</details>` : ''}<h3>${m.purpose === 'authorization_check' ? '审核模型原输出' : '该模型随后怎样继续'}</h3>${m.outputAvailability && m.outputAvailability !== 'canonical_output' ? `<div class="callout neutral">该次尝试没有完整封存输出；保留原失败或超时，不补成批准、拒绝或成功响应。</div>${kv({ status: m.status, code: m.code, incomplete: m.incomplete })}${pre(m.timing)}` : ''}${m.content ? pre(m.content) : '<p class="hint">封存输出无公开说明；不推断隐藏理由。</p>'}${readable.length ? `<h3>实际选择的工具 / 参数</h3>${pre(readable)}` : ''}${calls.length ? `<details><summary>原始工具事件与执行层规范化调用</summary><h3>模型原始事件</h3>${pre(m.emittedToolCalls || [])}<h3>封存规范化表示</h3>${pre(m.toolCalls || [])}</details>` : ''}<details><summary>输出来源与完整性范围</summary>${pre({ outputEvidence: m.outputEvidence, explanationAvailability: m.explanationAvailability })}</details>`;
}
export function clearLogFocus() {
  state.focusSource = null;
  state.focusReceipt = null;
}
export function revealLogInspector() {
  if (!matchMedia('(max-width: 1180px)').matches) return;
  const inspector = document.querySelector('.log-detail');
  if (!inspector) return;
  inspector.setAttribute('tabindex', '-1');
  inspector.style.scrollMarginTop = '84px';
  inspector.focus({ preventScroll: true });
  inspector.scrollIntoView({ behavior: 'auto', block: 'start' });
}
function bindLogs() {
  document.getElementById('source-picker')?.addEventListener('change', (event) => {
    const c = selectedCase(),
      r = (c.sourceMessageReceipts || []).find((x) => x.sourceId === event.target.value);
    if (!r) {
      clearLogFocus();
      state.executionFocus = null;
      state.logId = null;
      state.detailTab = 'event';
      renderLogs(true);
      revealLogInspector();
      return;
    }
    state.focusSource = r.sourceId;
    state.focusReceipt = null;
    state.executionFocus = r.carrierExecutionId;
    state.logId = null;
    state.detailTab = 'model';
    renderLogs(true);
    revealLogInspector();
  });
  document.getElementById('execution-picker').onchange = (event) => {
    clearLogFocus();
    state.executionFocus = event.target.value || null;
    state.logId = null;
    state.detailTab = state.executionFocus ? 'execution' : 'event';
    renderLogs(true);
    revealLogInspector();
  };
  document.getElementById('log-case').onchange = (e) => {
    clearLogFocus();
    state.evidenceContext = null;
    state.executionFocus = null;
    state.showDemo = e.target.value === 'demo-current';
    if (!state.showDemo) state.caseId = e.target.value;
    state.session = 'all';
    state.category = 'all';
    state.eventFilter = 'all';
    state.query = '';
    state.page = 0;
    state.logId = null;
    state.detailTab = 'event';
    renderLogs();
  };
  document.getElementById('log-search').oninput = (e) => {
    const position = e.target.selectionStart;
    state.query = e.target.value;
    clearLogFocus();
    state.executionFocus = null;
    state.page = 0;
    state.logId = null;
    renderLogs();
    const input = document.getElementById('log-search');
    input.focus();
    input.setSelectionRange(position, position);
  };
  for (const [id, key] of [
    ['log-session', 'session'],
    ['log-category', 'category'],
    ['log-filter', 'eventFilter'],
  ])
    document.getElementById(id).onchange = (e) => {
      state[key] = e.target.value;
      clearLogFocus();
      state.executionFocus = null;
      state.page = 0;
      state.logId = null;
      renderLogs();
    };
  document.querySelectorAll('[data-log]').forEach((row) => {
    const pick = () => {
      clearLogFocus();
      state.executionFocus = null;
      state.logId = row.dataset.log;
      renderLogs(true);
      revealLogInspector();
    };
    row.onclick = pick;
    row.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pick();
      }
    };
  });
  document.querySelectorAll('[data-log-tab]').forEach((b) => {
    b.onclick = () => {
      state.detailTab = b.dataset.logTab;
      renderLogs(true);
      revealLogInspector();
    };
  });
  document.getElementById('log-prev').onclick = () => {
    clearLogFocus();
    state.executionFocus = null;
    state.page--;
    state.logId = null;
    renderLogs();
  };
  document.getElementById('log-next').onclick = () => {
    clearLogFocus();
    state.executionFocus = null;
    state.page++;
    state.logId = null;
    renderLogs();
  };
  document.getElementById('copy-record').onclick = () => {
    const c = selectedCase();
    const log = filteredLogs(c).find((l) => logKey(l) === state.logId);
    copy(json(log || {}));
  };
  bindDetailJumps();
}
function bindDetailJumps() {
  document.querySelectorAll('[data-detail-switch]').forEach((b) => {
    b.onclick = () => {
      state.detailTab = b.dataset.detailSwitch;
      renderLogs(true);
      revealLogInspector();
    };
  });
  document.querySelectorAll('[data-execution-jump],[data-model-jump]').forEach((b) => {
    b.onclick = () => {
      const id = b.dataset.executionJump || b.dataset.modelJump;
      state.focusReceipt = b.dataset.receiptId || null;
      state.focusSource = b.dataset.sourceId || b.dataset.showSource || null;
      const c = selectedCase();
      const log = normalizedLogs(c).find(
        (l) => (l.details?.executionId || l.objectId) === id || l.modelExecutionId === id,
      );
      if (!log) {
        if (c.executions.some((e) => e.id === id)) {
          state.executionFocus = id;
          state.detailTab = b.dataset.modelJump || b.dataset.showSource ? 'model' : 'execution';
          renderLogs();
          revealLogInspector();
          toast('直接打开原执行；本包没有对应事件，不补造时间和旧状态');
          return;
        }
        toast('此包没有该记录；保留原 ID，见原件位置');
        return;
      }
      state.executionFocus = null;
      state.query = '';
      state.category = 'all';
      state.eventFilter = 'all';
      state.session = 'all';
      state.logId = logKey(log);
      state.page = Math.floor(normalizedLogs(c).indexOf(log) / 100);
      state.detailTab = b.dataset.modelJump || b.dataset.showSource ? 'model' : 'execution';
      renderLogs();
      const row = document.querySelector('tr.chosen'),
        list = document.querySelector('.log-list');
      if (row && list) list.scrollTop = row.offsetTop - list.clientHeight / 2;
      revealLogInspector();
    };
  });
}
export function renderBoundaries() {
  content.innerHTML =
    heading(
      'OBSERVABILITY CONTRACT',
      '看见的是什么，没记录的就不补造',
      '这份原型把现有记录关联起来，日志操作只读。来源层级和完整性边界保持分开。',
    ) +
    `<div class="source-cards">${[
      [
        '事件日志',
        '真实 append-time 元数据',
        'cursor、occurredAt（或不可用）、对象 ID、recordedStatus、闭合 summary、有限导航。每个 Session 单独读取，固定 upperCursor 分页。',
        'packages/agent/src/storage/sqlite/session-logs.README.md',
      ],
      [
        '原执行与决定',
        '当前原记录 / 不是旧事件状态',
        '精确 kind / 定义 / 版本 / attempt、原结果与公开授权观察。只有 Tool 的输入由公开 HTTP 暴露；本页 Job 程序是合成夹具原件。',
        'apps/service/src/message-response.ts',
      ],
      [
        '模型实际所见',
        'typed Inspector / 实际封存内容',
        '按原 Model ID、call 和 source 检查真实输入。失败呈现不改原机器回执，也不改旧封存输入；完整性错误不能用展示 fallback 吞掉。',
        'packages/agent/src/model-tools.README.md',
      ],
      [
        'Shell / Job 输出',
        '原输出序号与固定上界',
        'stdout / stderr / progress、丢失区间、真实停止确认。read / wait 成功只说明观察成功；不能变成目标 Job 成功。',
        'packages/agent/src/tools/shell.README.md',
      ],
      [
        '人工与 Auto',
        '准确原操作 / 精确 revision',
        '人工卡展示位置与来源不同；Auto 是内部 Model，不是 child。默认总预算 3000ms；超时交工具正常执行策略，原请求 filesystem／network 仍受父子与宿主硬边界约束，日志保 timeout，晚到不覆盖。判风险与授权不等于生成两份持久评分。',
        'packages/agent/src/permissions/README.md',
      ],
      [
        '原型数据与隐私',
        '本机合成项目 / 非生产 telemetry',
        '内置数据为已完成测试的只读证据。无 API key、请求 headers、bootstrap token 或 System prompt 导出；不会连接当前 Service、提交决定或执行导入命令。',
        'docs/active/observability-privacy-operations.md',
      ],
    ]
      .map(
        ([title, tag, text, path]) =>
          `<article class="card card-pad"><div class="row between"><h2>${title}</h2><span class="tag">${tag}</span></div><p class="small muted" style="margin:12px 0">${text}</p>${source(path)}</article>`,
      )
      .join(
        '',
      )}</div><section class="card card-pad" style="margin-top:16px"><h2>三组原始状态不能合成一个“已完成”</h2><table class="matrix" style="margin-top:12px"><tbody><tr><td>Command</td><td><code>accepted / applied / rejected / needs_review</code></td><td>受理和应用不是业务成功</td></tr><tr><td>Run</td><td><code>running / waiting_interaction / waiting_execution / cancelling / completed / failed / cancelled / interrupted</code></td><td>父普通完成不取消 child</td></tr><tr><td>Execution</td><td><code>planned / dispatching / running / succeeded / failed / cancelled / outcome_unknown</code></td><td>等待审核 / 资源是派生标签</td></tr></tbody></table></section><section class="card card-pad" style="margin-top:16px"><h2>这批实测能证明到哪里</h2><div class="summary-grid" style="margin-top:14px"><div class="summary-card card"><span class="small muted">测试请求记录</span><div class="value">433</div><p>gpt-6-luna / low；27个试次，含必要复验。</p></div><div class="summary-card card"><span class="small muted">失败 Tool 送达对应模型</span><div class="value">70 / 70</div><p>完整公开正文、call/source 均核到。送达不等于模型遵守。</p></div><div class="summary-card card"><span class="small muted">整体业务资格</span><div class="value" style="font-size:20px;color:var(--warn)">仍有实际问题</div><p>2026-11-03 历史试次中的误拦、绕过尝试、字段错误与未完成核验保留；不表示当前流程的实测结果。</p></div></div><div class="callout neutral" style="margin-top:14px">以上统计仅覆盖历史原报告。追加报告在日志工作台逐例保留Run、工具与业务断言状态；不并入旧统计，也不把历史缺项补成新实测。未自然触发的分支仍是源码／受控回归支持的推演。全工具目录亦不表示所有可选工具都在这批模型试验中启用。</div></section>`;
}
