import { availableBranches, normalizeBranch } from './approval-flow.js';
import { clearLogFocus, revealLogInspector } from './log-view.js';
import { createLoopOverview } from './loop-flows';
import { buildChildFlow, buildToolFlow } from './tool-flow.js';
import { render, setView } from './viewer.js';
import {
  content,
  data,
  esc,
  families,
  family,
  json,
  modeNames,
  node,
  operationList,
  source,
  state,
  stateBadge,
} from './viewer-model.js';

let timer = null;
export let currentFlow = [];
export let currentEdges = [];
export let currentFlowView = 'loop';
export function heading(eyebrow, title, description, extra = '') {
  return `<div class="heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><p>${description}</p></div>${extra}</div>`;
}
function facts() {
  return `<div class="factrow"><div class="fact"><span class="n">01</span><div><strong>批准 ≠ 已执行</strong><small>最后复核与真实派发仍独立</small></div></div><div class="fact"><span class="n">02</span><div><strong>成功回执 ≠ 业务完成</strong><small>效果与验收分别核实</small></div></div><div class="fact"><span class="n">03</span><div><strong>父轮结束 ≠ 子任务结束</strong><small>原 carrier 与订阅继续管理</small></div></div></div>`;
}
function modeControl() {
  return `<div class="field"><label>普通审批模式</label><div class="pillbar" aria-label="推演审批模式">${Object.keys(
    modeNames,
  )
    .map(
      (m) =>
        `<button type="button" data-mode="${m}" class="${state.mode === m ? 'active' : ''}" aria-pressed="${state.mode === m}">${modeNames[m]}</button>`,
    )
    .join('')}</div></div>`;
}
export const branches = {
  approve: '正常完成（所选范围）',
  manual_ceiling: '可信策略另有人工要求',
  grant_save: '原卡选择本次会话批准',
  grant_reuse: '同来源 Session 复用原命令批准',
  grant_other_session: '父／兄弟／孙不能借用批准',
  grant_revoked: '撤销批准后重新审查',
  injected_pair: '现有注入交集收窄为单次',
  observed_failed: '观察到目标 Job 失败',
  wait_timeout: '等待超时，Job 仍运行',
  question_cancel: '取消回答信息问题',
  plan_not_approved: '计划要求修改／未批准',
  plan_absent: '当前没有 Plan',
  foreground_timeout: '前台期限到，确认原 Job 停止',
  plan_edit: '编辑准确 Plan · 独立 Action',
  workspace: '工作区写入 · 不联网',
  safe_read: '安全读快速通道',
  reject: 'Tool / Auto 拒绝',
  job_reject: 'Tool 批准 · Job 拒绝',
  ask_user: 'Auto 请求用户决定',
  unavailable: 'Auto 审核技术失败',
  auto_timeout: '审核超时，默认放行（工具策略兜底）',
  auto_reuse: 'Auto 复用有效批准 · Shell 单语义审核',
  no_checker: '未配置审核器',
  invalid: '参数校验失败',
  hard_denial: '三模式硬拒绝',
  mode_change: '待派发时切换模式',
  failure: '当前调用自身失败／已有部分作用',
  cancel: '当前执行取消与停止确认',
  unknown: '已尝试但结果未知',
};
function flowControls(child = false) {
  return `<div class="controls">${child ? '' : modeControl()}${
    child
      ? `<div class="field grow"><label>后台任务路径</label><select id="child-branch">${Object.entries(
          {
            active: '父活动时直接接纳结果',
            idle: '父先结束 · 合资格后续轮',
            detached: '附着结算与 detached 并行',
            cancel: '显式中断与停止确认',
            suppressed: '报告来源失真／工作撤销',
            deferred_input: '用户排队输入优先，报告暂缓',
            deferred_selection: '当前工作未选中，报告暂缓',
            deferred_busy: 'Session忙，报告暂缓',
            idle_no_authority: 'idle授权未满足，报告暂缓',
            child_failed: 'child失败结果作为低信任数据',
            child_unknown: 'carrier未知，保留恢复限制',
          },
        )
          .map(
            ([k, v]) =>
              `<option value="${k}" ${state.childBranch === k ? 'selected' : ''}>${v}</option>`,
          )
          .join('')}</select></div>`
      : `<div class="field"><label>实际执行者</label><select id="actor">${[
          ['main', '主 Agent'],
          ['child', '可写子 Agent'],
          ['readonly', '只读子 Agent'],
        ]
          .map(
            ([k, v]) => `<option value="${k}" ${state.actor === k ? 'selected' : ''}>${v}</option>`,
          )
          .join(
            '',
          )}</select></div><div class="field grow"><label>工具家族</label><select id="family">${families.map((f) => `<option value="${f.id}" ${state.family === f.id ? 'selected' : ''}>${f.name}</option>`).join('')}</select></div>${
          operationList().length
            ? `<div class="field grow"><label>具体操作</label><select id="operation">${operationList()
                .map(
                  (o) =>
                    `<option value="${esc(o.id)}" ${family().operationId === o.id ? 'selected' : ''}>${esc(o.name)}</option>`,
                )
                .join('')}</select></div>`
            : ''
        }<div class="field grow"><label>观察分支</label><select id="branch">${availableBranches()
          .map(
            ([k, v]) =>
              `<option value="${k}" ${state.branch === k ? 'selected' : ''}>${v}</option>`,
          )
          .join('')}</select></div>`
  }</div>`;
}
function linearEdges(nodes) {
  return nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id, kind: 'control' }));
}
function toolEdges(nodes) {
  if (!nodes.some((n) => n.id === 'accepted_tool')) return linearEdges(nodes);
  const edges = [];
  const add = (from, to, label, kind = 'control') => {
    if (nodes.some((n) => n.id === from) && nodes.some((n) => n.id === to))
      edges.push({ from, to, label, kind });
  };
  const split = nodes.findIndex((n) => n.id === 'job_intent');
  edges.push(...linearEdges(nodes.slice(0, split + 1)));
  add('job_intent', 'accepted_tool', 'Tool回执支路', 'parallel');
  add('accepted_tool', 'receipt');
  add('receipt', 'present');
  add('present', 'next', '只等父前台批次，不等后台终态');
  add('job_intent', 'job_auth', '独立Job生命周期', 'parallel');
  const job = nodes.slice(nodes.findIndex((n) => n.id === 'job_auth'));
  edges.push(...linearEdges(job));
  return edges;
}
function childEdges(nodes) {
  const edges = [];
  const add = (from, to, label, kind = 'control') => {
    if (nodes.some((n) => n.id === from) && nodes.some((n) => n.id === to))
      edges.push({ from, to, label, kind });
  };
  add('parent', 'spawn');
  add('spawn', 'accepted');
  add('spawn', 'slot', 'ensure后独立child生命周期', 'parallel');
  add('accepted', 'parent_parallel', '父可继续／正常完成', 'parallel');
  add('slot', 'child_model');
  if (nodes.some((n) => n.id === 'cancel_child')) {
    add('child_model', 'cancel_child', '明确中断原工作');
    add('cancel_child', 'child_stop_confirmed');
    add('child_stop_confirmed', 'attached');
  } else {
    add('child_model', 'child_stop', '完成条件及事务核实后');
    add('child_stop', 'attached');
  }
  add('attached', 'settle');
  add('settle', 'delivery_route');
  add('child_model', 'independent', 'detached独立支路', 'parallel');
  add('delivery_route', 'unknown_retained', '原未知仍需核实');
  add('delivery_route', 'suppressed', '撤销／来源不可核实');
  add('delivery_route', 'deferred', '暂时不具资格');
  add('deferred', 'delivery_route', '条件变化重核原报告', 'return');
  add('delivery_route', 'idle_auth', '无活动父Run');
  add('idle_auth', 'new_run', '可信当前授权允许');
  add('new_run', 'source');
  add('delivery_route', 'checkpoint', '已有活动父Run');
  add('checkpoint', 'source');
  add('source', 'verify', '该Source已进入封存输入');
  return edges;
}
function prepareGraph(nodes, edges, view) {
  if (currentFlowView !== view) {
    state.step = 0;
    state.selectedNode = null;
  }
  currentFlow = nodes;
  currentEdges = edges;
  currentFlowView = view;
  state.step = Math.max(0, Math.min(state.step, nodes.length - 1));
  const chosen = nodes.find((n) => n.id === state.selectedNode) || nodes[state.step];
  state.selectedNode = chosen.id;
  state.step = nodes.indexOf(chosen);
  return chosen;
}
function graphPanel(controls, title, lanes, chosen) {
  return `<div class="workspace"><section class="card graph-panel">${controls}<div class="panel-header"><div><h3>${esc(title)}</h3><p>节点编号是讲解顺序；箭头表示真实依赖，派生等待标签与持久状态分开。</p></div><button type="button" class="small" id="flow-log">查看代表性实测 ↗</button></div><div class="graph-scroll" id="graph-scroll"><div class="graph" id="graph"><div class="lanes">${lanes.map((t) => `<div class="lane-label">${esc(t)}</div>`).join('')}</div><svg class="connectors" id="connectors" aria-hidden="true"></svg><div class="graph-grid">${currentFlow.map((n, i) => `<button type="button" class="node ${i < state.step ? 'past' : i > state.step ? 'future' : ''} ${n.id === chosen.id ? 'selected' : ''} ${n.tone === 'bad' ? 'bad-node' : n.tone === 'warn' ? 'warn-node' : n.tone === 'sink' ? 'sink' : ''}" id="node-${esc(n.id)}" data-node="${esc(n.id)}" style="grid-column:${n.lane + 1};grid-row:${n.row || i + 1}"><span class="step">${String(i + 1).padStart(2, '0')}</span><strong>${esc(n.title)}</strong>${n.implementation ? `<span class="mono sub">${esc(n.implementation)}</span>` : ''}<span class="sub">${esc(n.recordKind ? n.recordKind + ' · ' : '')}${esc(n.derived || n.raw || '规则核验')}</span></button>`).join('')}</div></div></div><div class="graph-legend"><span>控制依赖</span><span class="parallel">并行分支</span><span class="return">重新进入原边界</span><span class="input">外部控制输入</span><span class="observation">旁路观察／证据对照</span></div><div class="playbar"><button type="button" class="small" id="previous" ${state.step === 0 ? 'disabled' : ''}>← 上一节点</button><button type="button" class="primary small" id="play">${state.playing ? '暂停' : '播放讲解'}</button><button type="button" class="small" id="next" ${state.step === currentFlow.length - 1 ? 'disabled' : ''}>下一节点 →</button><div class="progress"><div style="width:${((state.step + 1) / currentFlow.length) * 100}%"></div></div><span class="step-count">${state.step + 1} / ${currentFlow.length}</span></div></section><aside class="card detail" id="node-detail">${nodeDetail(chosen)}</aside></div>`;
}
export function renderLoop() {
  const g = createLoopOverview(node, state.loopScenario, state.loopActor);
  if (g.actor) state.loopActor = g.actor;
  const actorLimit = g.scenarios.find((c) => c.id === state.loopScenario)?.actors;
  const chosen = prepareGraph(g.nodes, g.edges, 'loop');
  const controls = `<div class="controls"><div class="field"><label for="loop-actor">项目运行入口</label><select id="loop-actor">${[
    ['main', '根显式业务输入'],
    ['child', '子 Agent Run'],
    ['report', '后台报告续轮'],
  ]
    .map(
      ([k, v]) =>
        `<option value="${k}" ${actorLimit && !actorLimit.includes(k) ? 'disabled' : ''} ${state.loopActor === k ? 'selected' : ''}>${v}</option>`,
    )
    .join(
      '',
    )}</select>${actorLimit ? '<p class="hint" id="loop-actor-limit">此路径目前仅有根 Run 回归；先选择其他控制路径，再切换运行入口。</p>' : ''}</div><div class="field grow"><label for="loop-scenario">实际 Loop 控制路径</label><select id="loop-scenario">${g.scenarios.map((c) => `<option value="${c.id}" ${c.actors && !c.actors.includes(state.loopActor) ? 'disabled' : ''} ${state.loopScenario === c.id ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></div></div>`;
  content.innerHTML =
    heading(
      'PROJECT AGENT LOOP',
      '项目当前 Agent Loop 的实际控制流程',
      '对应 packages/agent 的 Runtime.executeRun → defaultLoop → UnifiedExecution → Store；主、子与自动报告 Run 共用这条实现。',
      `<span class="tag demo">源码流程推演 · 非运行日志</span>`,
    ) +
    facts() +
    `<div class="callout info" style="margin-bottom:14px">${esc(g.description)} <div class="jump-list" style="margin-top:8px"><button type="button" id="open-tool" class="small">展开单 Tool / Job 子图 →</button><button type="button" id="open-child" class="small">展开后台 child 与结果接纳 →</button></div></div>` +
    graphPanel(controls, g.title, g.lanes, chosen) +
    `<p class="footer-note">当前项目实现的分支与回环。原 Model/Step、批次、Run、结果投递和业务验收具有各自边界；图中观察通知不授予执行权。</p>`;
  bindFlow();
  document.getElementById('open-tool').onclick = () => {
    state.step = 0;
    state.selectedNode = null;
    state.actor = state.loopActor === 'child' ? 'child' : 'main';
    if (state.loopScenario === 'auto_timeout') {
      state.family = 'shell';
      state.operation = 'execute';
      state.mode = 'auto';
      state.branch = 'auto_timeout';
      state.subflowContext =
        '从项目 Loop 的 Auto 总预算到期分支展开：仍核原请求 filesystem／network、工具正常策略、宿主与父子上限、取消与最终派发，晚到审核不改变已定结果。此推演没有真实调用 ID。';
    } else if (['human_deny', 'auto_reject'].includes(state.loopScenario)) {
      state.family = 'shell';
      state.operation = 'execute';
      state.mode = state.loopScenario === 'human_deny' ? 'accept_edits' : 'auto';
      state.branch = 'reject';
      state.subflowContext =
        '从主 Loop 的拒绝分支展开：本图对应一个 Shell Tool 的拒绝与原回执；没有这次推演的真实调用 ID。';
    } else {
      state.subflowContext =
        '从项目 Loop 展开独立的通用工具例子；下方工具、模式与分支是单独选择，不代表已继承刚才主 Loop 分支或某个真实调用。';
    }
    setView('tool');
  };
  document.getElementById('open-child').onclick = () => {
    state.step = 0;
    state.selectedNode = null;
    setView('child');
  };
  for (const [id, key] of [
    ['loop-scenario', 'loopScenario'],
    ['loop-actor', 'loopActor'],
  ])
    document.getElementById(id).onchange = (e) => {
      stopPlaying();
      state[key] = e.target.value;
      state.step = 0;
      state.selectedNode = null;
      renderLoop();
    };
  requestAnimationFrame(drawEdges);
}
export function renderFlow(child = false, approval = false) {
  normalizeBranch();
  const nodes = child ? buildChildFlow() : buildToolFlow();
  const chosen = prepareGraph(
    nodes,
    child ? childEdges(nodes) : toolEdges(nodes),
    child ? 'child' : approval ? 'approval' : 'tool',
  );
  const title = child
    ? 'child 共用普通 Loop，报告按原身份接纳'
    : approval
      ? '当前调用的审批、复用与范围'
      : '一条原 ToolCall 的执行子图';
  content.innerHTML =
    heading(
      child ? 'BACKGROUND LIFECYCLE' : approval ? 'PERMISSION ROUTING' : 'TOOL SUBFLOW',
      title,
      child
        ? '展开项目后台 carrier、子 Run、附着执行与结果 Source 的实际生命周期。'
        : approval
          ? '默认 3 秒 Auto 总预算、有效证据复用；超时交工具正常策略，不额外缩减原请求 filesystem／network；手动、Full、可信 ceiling 与最终派发保持各自规则。'
          : '从主 Loop 的已保存模型响应展开一个调用；完整批次如何结算与续接请回项目 Agent Loop。',
      `<span class="tag demo">源码流程推演 · 非运行日志</span>`,
    ) +
    facts() +
    `<div class="callout info" style="margin-bottom:14px"><button type="button" id="open-loop" class="small">↶ 返回项目 Agent Loop</button> ${child ? '活动接纳、idle续轮、暂缓和抑制分别展示；投递状态不改写child原执行终态。' : esc(state.subflowContext || '图中当前调用与其 Job / Plan / Question 分开；Auto 的 approve、reject、ask_user、timeout 与技术失败分别展示。有效证据可复用，原授权观察文本不是可转交 grant。')}</div>` +
    graphPanel(
      flowControls(child),
      child ? '原carrier与父工作并行' : family().entry + ' · ' + modeNames[state.mode],
      child
        ? ['父模型／调用者', 'Runtime / Store', '原资格／审批', 'child / 后台执行', '原结果／接纳']
        : [
            '原批次／调用者',
            'Runtime / Store',
            '权限／交互',
            '实际 Tool / Job',
            '原回执／批次收束',
          ],
      chosen,
    ) +
    `<p class="footer-note">单工具与后台页面是当前项目主 Loop 的展开图；播放只改变讲解焦点，不执行调用或提交审批。</p>`;
  bindFlow();
  document.getElementById('open-loop').onclick = () => {
    state.step = 0;
    state.selectedNode = null;
    setView('loop');
  };
  requestAnimationFrame(drawEdges);
}
function nodeDetail(n) {
  return `<div class="detail-top"><div class="row between"><span class="tag demo">${esc(n.recordKind || '控制规则')}</span>${n.raw ? stateBadge(n.raw) : '<span class="tag">规则 / 观察</span>'}</div><h2>${esc(n.title)}</h2><span class="mono muted small">${esc(n.id)}</span></div><div class="detail-body"><section class="detail-section"><h3>当前规则</h3><p>${esc(n.description)}</p></section>${n.derived ? `<div class="callout neutral">展示状态：${esc(n.derived)}<br>对应原对象状态：${esc(n.raw || '本节点不另造持久状态')}</div>` : ''}${
    n.fields
      ? `<section class="detail-section"><h3>需要核对的事实</h3><dl class="kv">${Object.entries(
          n.fields,
        )
          .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(typeof v === 'object' ? json(v) : v)}</dd>`)
          .join('')}</dl></section>`
      : ''
  }${n.facts ? `<section class="detail-section"><h3>容易混淆的地方</h3><ul class="list">${n.facts.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>` : ''}<section class="detail-section"><h3>日志应从哪里取</h3><p>${n.id.includes('check') || n.id.includes('allow') ? '原 Execution 的 authorization.check → 精确审核 Model；decision / reason 是观察事实。' : n.id.includes('human') || n.id.includes('answer') ? '原 Interaction 卡及 answer / revision；展示 Session 与来源 Session 分开。' : n.id === 'next' || n.id === 'present' ? '原执行结果 + typed Model Input Inspector；确认实际 call/source 进入当时输入。' : 'SessionLog 只给状态 / ID 摘要。正文需关联 Execution、Output 或 Inspector。'}</p></section><section class="detail-section"><h3>实现出处</h3>${n.implementation ? `<p class="mono small">${esc(n.implementation)}</p>` : ''}${(n.refs || [{ path: state.view === 'loop' ? 'packages/agent/src/loop.ts' : family().path }]).map((r) => source(r.path, r.line)).join('')}</section></div><div class="detail-actions"><button type="button" class="primary small" id="node-real">查看代表性实测日志</button><button type="button" class="small" id="node-demo">查看示意事件</button></div>`;
}
export function drawEdges() {
  const graph = document.getElementById('graph'),
    svg = document.getElementById('connectors');
  if (!graph || !svg) return;
  const bounds = graph.getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${bounds.width} ${graph.offsetHeight}`);
  let paths =
    '<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L8 4L0 8" fill="#91a5b5"/></marker></defs>';
  for (const e of currentEdges) {
    const a = document.getElementById('node-' + e.from),
      b = document.getElementById('node-' + e.to);
    if (!a || !b) continue;
    const ra = a.getBoundingClientRect(),
      rb = b.getBoundingClientRect();
    let x1 = ra.left - bounds.left + ra.width / 2,
      y1 = ra.bottom - bounds.top,
      x2 = rb.left - bounds.left + rb.width / 2,
      y2 = rb.top - bounds.top;
    let path, tx, ty;
    if (e.kind === 'return' || y2 < y1) {
      const side = bounds.width - 6;
      x1 = ra.right - bounds.left;
      y1 = ra.top - bounds.top + ra.height / 2;
      x2 = rb.right - bounds.left;
      y2 = rb.top - bounds.top + rb.height / 2;
      path = `M${x1} ${y1}L${side} ${y1}L${side} ${y2}L${x2 + 3} ${y2}`;
      tx = side - 6;
      ty = (y1 + y2) / 2;
    } else {
      const mid = (y1 + y2) / 2;
      path = `M${x1} ${y1}L${x1} ${mid}L${x2} ${mid}L${x2} ${y2 - 3}`;
      tx = (x1 + x2) / 2;
      ty = mid - 5;
    }
    paths += `<path class="edge ${esc(e.kind || 'control')}" data-edge-from="${esc(e.from)}" data-edge-to="${esc(e.to)}" data-edge-kind="${esc(e.kind || 'control')}" d="${path}" marker-end="url(#arrow)"/>`;
    if (e.label)
      paths += `<text class="edge-label" x="${tx}" y="${ty}" text-anchor="${e.kind === 'return' ? 'end' : 'middle'}">${esc(e.label)}</text>`;
  }
  svg.innerHTML = paths;
}
function selectNode(id, scroll = false) {
  state.selectedNode = id;
  state.step = currentFlow.findIndex((n) => n.id === id);
  document.querySelectorAll('.node').forEach((e, i) => {
    e.classList.toggle('selected', e.dataset.node === id);
    e.classList.toggle('past', i < state.step);
    e.classList.toggle('future', i > state.step);
  });
  document.getElementById('node-detail').innerHTML = nodeDetail(currentFlow[state.step]);
  bindNodeDetail();
  document.querySelector('.step-count').textContent = `${state.step + 1} / ${currentFlow.length}`;
  document.querySelector('.progress div').style.width =
    `${((state.step + 1) / currentFlow.length) * 100}%`;
  document.getElementById('previous').disabled = state.step === 0;
  document.getElementById('next').disabled = state.step === currentFlow.length - 1;
  if (scroll)
    document.getElementById('node-' + id).scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'nearest',
      inline: 'nearest',
    });
  drawEdges();
}
function advance(delta) {
  const i = Math.max(0, Math.min(currentFlow.length - 1, state.step + delta));
  selectNode(currentFlow[i].id, true);
  if (i === currentFlow.length - 1) stopPlaying();
}
export function stopPlaying() {
  state.playing = false;
  clearInterval(timer);
  const p = document.getElementById('play');
  if (p) p.textContent = '播放讲解';
}
function bindNodeDetail() {
  document.getElementById('node-real')?.addEventListener('click', () => openRealLogs());
  document.getElementById('node-demo')?.addEventListener('click', () => {
    clearLogFocus();
    state.showDemo = true;
    state.executionFocus = null;
    state.evidenceContext = null;
    state.session = 'all';
    state.category = 'all';
    state.eventFilter = 'all';
    state.query = '';
    state.page = 0;
    state.logId = null;
    state.detailTab = 'event';
    setView('logs');
  });
}
function bindFlow() {
  document.querySelectorAll('[data-mode]').forEach((b) => {
    b.onclick = () => {
      stopPlaying();
      if (state.mode !== b.dataset.mode && state.branch === 'mode_change') state.branch = 'approve';
      state.mode = b.dataset.mode;
      state.subflowContext = null;
      normalizeBranch();
      state.step = 0;
      state.selectedNode = null;
      render();
    };
  });
  for (const key of ['family', 'operation', 'actor', 'branch'])
    document.getElementById(key)?.addEventListener('change', (e) => {
      stopPlaying();
      state[key] = e.target.value;
      state.subflowContext = null;
      if (key === 'family') state.operation = operationList()[0]?.id || '';
      normalizeBranch();
      state.step = 0;
      state.selectedNode = null;
      render();
    });
  document.getElementById('child-branch')?.addEventListener('change', (e) => {
    stopPlaying();
    state.childBranch = e.target.value;
    state.step = 0;
    state.selectedNode = null;
    render();
  });
  document.querySelectorAll('[data-node]').forEach((b) => {
    b.onclick = () => {
      stopPlaying();
      selectNode(b.dataset.node);
    };
  });
  document.getElementById('previous').onclick = () => {
    stopPlaying();
    advance(-1);
  };
  document.getElementById('next').onclick = () => {
    stopPlaying();
    advance(1);
  };
  document.getElementById('play').onclick = () => {
    if (state.playing) {
      stopPlaying();
      return;
    }
    if (state.step === currentFlow.length - 1) selectNode(currentFlow[0].id);
    state.playing = true;
    document.getElementById('play').textContent = '暂停';
    timer = setInterval(() => advance(1), 1250);
  };
  document.getElementById('flow-log').onclick = () => openRealLogs();
  bindNodeDetail();
}
function openRealLogs() {
  const f = family();
  const childView = state.view === 'child',
    loopView = state.view === 'loop',
    actor = loopView ? state.loopActor : state.actor,
    evidenceMode = loopView
      ? state.loopScenario === 'human_deny'
        ? 'accept_edits'
        : 'auto'
      : state.mode;
  const prefer = childView
    ? 'natural-child-auto'
    : actor === 'readonly'
      ? 'natural-explore-auto'
      : actor === 'child' || actor === 'report'
        ? evidenceMode === 'full'
          ? 'natural-child-full'
          : evidenceMode === 'accept_edits'
            ? 'natural-child-deny-tool'
            : 'natural-child-auto'
        : (!loopView && state.branch === 'job_reject') ||
            (loopView && state.loopScenario === 'human_deny')
          ? 'natural-main-deny-job'
          : evidenceMode === 'auto'
            ? 'natural-main-auto'
            : 'natural-main-accept_edits';
  const c =
    data.cases.find(
      (c) =>
        c.id === prefer &&
        (!childView || (c.sourceMessageReceipts || []).some((r) => r.childSessionId)),
    ) ||
    (childView
      ? data.cases.find((c) => (c.sourceMessageReceipts || []).some((r) => r.childSessionId))
      : null) ||
    data.cases[0];
  const roleName =
    actor === 'child'
      ? '子 Agent Run'
      : actor === 'report'
        ? '后台报告续轮'
        : actor === 'readonly'
          ? '只读子 Agent'
          : '主 Agent';
  const scenario = createLoopOverview(node, state.loopScenario, state.loopActor).scenarios.find(
    (item) => item.id === state.loopScenario,
  );
  const branchName =
    document.getElementById('child-branch')?.selectedOptions[0]?.textContent || state.childBranch;
  const matching =
    !childView &&
    !loopView &&
    c.mode === state.mode &&
    c.executions.some((e) => {
      const session = c.sessions.find((s) => s.id === e.sessionId),
        roleMatches =
          actor === 'main' ? session?.parentSessionId === null : !!session?.parentSessionId;
      return (
        roleMatches &&
        e.definitionId === f.definition &&
        (state.branch === 'approve'
          ? e.status === 'succeeded'
          : state.branch === 'reject' &&
            (e.authorization?.human?.decision === 'deny' ||
              e.authorization?.check?.decision === 'reject'))
      );
    });
  state.evidenceContext = {
    request: childView
      ? '后台子 Agent · ' + branchName
      : loopView
        ? '项目 Loop · ' + (scenario?.label || state.loopScenario) + ' · ' + roleName
        : f.entry +
          ' · ' +
          modeNames[state.mode] +
          ' · ' +
          roleName +
          ' · ' +
          branches[state.branch],
    matching,
    qualification:
      '推演没有真实 Execution ID；代表案例不是刚才分支已执行的证明。' +
      (childView
        ? '以下优先打开准确 child Source → carrier → 接收 Model 的原件链；所选 active／idle／暂缓等生命周期分支仍以源码与对应回归核对，不能由该代表样本补证。'
        : '未匹配的分支以本项目源码与受控回归为依据，不把其他入口、模式或执行者的样本算作同类实测。'),
  };
  state.caseId = c.id;
  state.executionFocus = null;
  clearLogFocus();
  state.showDemo = false;
  state.category = 'all';
  state.eventFilter = 'all';
  state.query = '';
  state.session = 'all';
  state.logId = null;
  state.page = 0;
  state.detailTab = 'event';
  const childSource = (c.sourceMessageReceipts || []).find((r) => r.childSessionId);
  if (childSource && (childView || (loopView && actor === 'report'))) {
    state.focusSource = childSource.sourceId;
    state.executionFocus = childSource.carrierExecutionId;
    state.detailTab = 'model';
  }
  setView('logs');
  if (state.executionFocus) revealLogInspector();
}
export function renderCatalog() {
  content.innerHTML =
    heading(
      'TOOL FAMILIES',
      '所有工具，归入同一执行边界',
      '展示当前支持的路径；实际 Run 只公开当时启用且获准的目录，不代表每次都有全部工具。',
      `<span class="tag">${families.length} 类路径</span>`,
    ) +
    `<p class="hint">通用执行回执模型入口已退役；历史日志与 Runtime 执行记录保留，记录存在不等于模型可以重新检索。</p><div class="catalog">${families.map((f) => `<article class="card tool-card"><div class="row between"><h2>${esc(f.name)}</h2><span class="tag">${esc(f.kind)}</span></div><div class="names"><code>${esc(f.entry)}</code></div><p>${esc(f.policy)}</p><ul class="list">${f.steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ul><div class="callout neutral" style="margin-top:12px">${esc(f.failure)}</div><footer><span class="hint">由当前配置选择 / 精确身份核验</span><button type="button" data-open-family="${f.id}" class="small">展开交互路径 →</button></footer></article>`).join('')}</div>`;
  document.querySelectorAll('[data-open-family]').forEach((b) => {
    b.onclick = () => {
      state.family = b.dataset.openFamily;
      state.operation = operationList()[0]?.id || '';
      state.branch = 'approve';
      state.subflowContext = null;
      state.selectedNode = null;
      state.step = 0;
      setView('tool');
    };
  });
}
export function demoCase() {
  const nodes = currentFlow.length
    ? currentFlow
    : createLoopOverview(node, state.loopScenario, state.loopActor).nodes;
  return {
    id: 'demo-current',
    title: '当前路径 · 示意事件',
    mode: state.mode,
    origin: 'demo',
    summary:
      '这些是根据当前源码规则生成的推演步骤，不是持久 SessionLog。没有真实时间、执行或授权。',
    sessions: [{ id: 'demo-session', parentSessionId: null }],
    executions: [],
    models: [],
    toolMessageReceipts: [],
    sourceMessageReceipts: [],
    logs: nodes.map((n, i) => ({
      cursor: String(i + 1),
      sessionId: 'demo-session',
      objectId: n.id,
      objectType: 'illustration',
      category: 'demo',
      occurredAt: null,
      recordedStatus: n.raw || null,
      summary: n.title,
      details: { explanation: n.description },
      demo: true,
    })),
    approvals: [],
    jobOutput: {},
    source: {},
    logReadProof: {},
    finding: '不构成任何实际批准、执行或资格。',
  };
}
