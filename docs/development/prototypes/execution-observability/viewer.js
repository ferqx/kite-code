import {
  currentEdges,
  currentFlow,
  currentFlowView,
  drawEdges,
  renderCatalog,
  renderFlow,
  renderLoop,
  stopPlaying,
} from './flow-view.js';
import {
  clearLogFocus,
  filteredLogs,
  renderBoundaries,
  renderLogs,
  selectedCase,
} from './log-view.js';
import { data, json, state, toast } from './viewer-model.js';

export function render() {
  document.querySelectorAll('[data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === state.view);
  });
  document.getElementById('mobile-nav').value = state.view;
  if (state.view === 'loop') renderLoop();
  else if (state.view === 'catalog') renderCatalog();
  else if (state.view === 'logs') renderLogs();
  else if (state.view === 'boundaries') renderBoundaries();
  else renderFlow(state.view === 'child', state.view === 'approval');
}
export function setView(view) {
  stopPlaying();
  state.view = view;
  render();
  window.scrollTo({ top: 0, behavior: 'auto' });
}
export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制原记录');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    toast(ok ? '已复制原记录' : '浏览器未允许复制，请在原 JSON 中选择文本');
  }
}
document.querySelectorAll('[data-view]').forEach((b) => {
  b.onclick = () => setView(b.dataset.view);
});
document.getElementById('mobile-nav').onchange = (e) => setView(e.target.value);
document.getElementById('import-btn').onclick = () =>
  document.getElementById('import-file').click();
document.getElementById('import-file').onchange = async (event) => {
  const files = [...event.target.files];
  if (!files.length) return;
  try {
    const imported = [];
    const loose = {
      executions: [],
      models: [],
      logs: [],
      sessions: [],
      toolMessageReceipts: [],
      sourceMessageReceipts: [],
      approvals: [],
      jobOutput: {},
    };
    for (const file of files) {
      if (file.size > 30 * 1024 * 1024) throw Error('单文件超过30MB，请使用有限证据包');
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object')
        throw Error('需要证据对象、执行数组或 SessionLogPage，不能导入空值或普通文本');
      if (Array.isArray(parsed.cases)) {
        for (const c of parsed.cases) {
          if (!Array.isArray(c.logs) || !Array.isArray(c.executions) || !Array.isArray(c.sessions))
            throw Error('证据包缺少 logs / executions / sessions');
          imported.push({
            ...c,
            id: 'import-' + Date.now() + '-' + imported.length,
            title: '本地导入 · ' + (c.title || c.id || file.name),
            origin: 'imported',
          });
        }
      } else if (Array.isArray(parsed) && parsed.every((x) => x.kind && x.definitionId)) {
        loose.executions.push(...parsed);
      } else if (Array.isArray(parsed.entries)) {
        loose.logs.push(...parsed.entries);
        if (parsed.sessionId) loose.sessions.push({ id: parsed.sessionId, parentSessionId: null });
      } else
        throw Error(
          '支持本页导出的证据包、evidence.json、executions.json或SessionLogPage；不把任意JSON猜成日志',
        );
    }
    if (loose.executions.length || loose.logs.length) {
      const ids = [
        ...new Set(
          [
            ...loose.executions.map((e) => e.sessionId),
            ...loose.logs.map((e) => e.sessionId),
          ].filter(Boolean),
        ),
      ];
      loose.sessions = ids.map((id) => ({
        id,
        parentSessionId: null,
        relationshipUnknown: true,
      }));
      imported.push({
        ...loose,
        id: 'import-' + Date.now(),
        title: '本地导入记录',
        mode: 'unknown',
        origin: 'imported',
        summary:
          '只导入了所选文件；未提供的模型输入、审批或事件正文保持不可用。来源关系未验证，不猜父子身份。',
        finding: '导入数据仅显示，不执行命令、不当作授权。',
        source: { files: files.map((f) => f.name) },
        omittedFields: ['未选择的原件'],
      });
    }
    if (!imported.length) throw Error('没有可导入的有限记录');
    for (const c of imported) {
      for (const key of [
        'logs',
        'executions',
        'sessions',
        'models',
        'toolMessageReceipts',
        'sourceMessageReceipts',
        'approvals',
      ]) {
        c[key] = c[key] ?? [];
        if (
          !Array.isArray(c[key]) ||
          c[key].some((x) => !x || typeof x !== 'object' || Array.isArray(x))
        )
          throw Error(key + ' 必须是记录数组');
      }
      if (
        c.logs.some(
          (x) =>
            typeof x.sessionId !== 'string' ||
            !/^\d+$/.test(String(x.cursor)) ||
            typeof x.objectId !== 'string',
        )
      )
        throw Error('事件缺少有效 sessionId / cursor / objectId');
      if (c.executions.some((x) => typeof x.id !== 'string' || typeof x.kind !== 'string'))
        throw Error('执行缺少有效 id / kind');
      if (c.sessions.some((x) => typeof x.id !== 'string')) throw Error('Session 缺少有效 id');
      if (
        c.models.some((m) =>
          ['toolCalls', 'emittedToolCalls'].some(
            (key) =>
              m[key] != null &&
              (!Array.isArray(m[key]) || m[key].some((x) => !x || typeof x !== 'object')),
          ),
        )
      )
        throw Error('模型工具调用必须是对象数组');
      if (
        (c.sourceMessageReceipts || []).some(
          (r) =>
            typeof r.sourceId !== 'string' ||
            typeof r.carrierExecutionId !== 'string' ||
            !Array.isArray(r.receivedBy) ||
            r.receivedBy.some((id) => typeof id !== 'string') ||
            (r.receptions != null &&
              (!Array.isArray(r.receptions) ||
                r.receptions.some((entry) => !entry || typeof entry !== 'object'))),
        )
      )
        throw Error('Source缺少有效身份／接收模型数组');
      if (c.toolMessageReceipts.some((x) => x.receivedBy != null && !Array.isArray(x.receivedBy)))
        throw Error('receivedBy 必须是数组');
      c.jobOutput = c.jobOutput || {};
      if (typeof c.jobOutput !== 'object' || Array.isArray(c.jobOutput))
        throw Error('jobOutput 必须是对象');
    }
    data.cases.push(...imported);
    clearLogFocus();
    state.caseId = imported[0].id;
    state.executionFocus = null;
    state.evidenceContext = null;
    state.executionFocus = null;
    state.showDemo = false;
    state.logId = null;
    state.session = 'all';
    state.category = 'all';
    state.query = '';
    state.eventFilter = 'all';
    state.page = 0;
    setView('logs');
    toast('本地导入完成；没有联网或执行任何内容');
  } catch (error) {
    toast('导入失败：' + error.message);
  } finally {
    event.target.value = '';
  }
};
document.getElementById('export-btn').onclick = () => {
  const c = selectedCase();
  if (!c) {
    toast('没有当前记录');
    return;
  }
  const selected = filteredLogs(c);
  const bundle = {
    format: 'kite-execution-prototype',
    exportedAt: new Date().toISOString(),
    qualification: '本地只读原型导出；不是授权或实时日志连接',
    cases: [{ ...c, logs: selected }],
  };
  const url = URL.createObjectURL(new Blob([json(bundle)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'execution-evidence-view.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
  toast('已导出当前筛选事件及关联证据；不改变原记录');
};
window.addEventListener('resize', () => requestAnimationFrame(drawEdges));
render();
window.__prototypeInspect = () => ({
  view: state.view,
  mode: state.mode,
  family: state.family,
  loopScenario: state.loopScenario,
  loopActor: state.loopActor,
  flowView: currentFlowView,
  edges: currentEdges,
  nodeFacts: currentFlow.map((n) => ({
    id: n.id,
    raw: n.raw,
    recordKind: n.recordKind,
    derived: n.derived,
  })),
  nodes: currentFlow.map((n) => n.id),
  step: state.step,
  cases: data.cases.map((c) => ({
    id: c.id,
    logs: c.logs.length,
    executions: c.executions.length,
    sources: (c.sourceMessageReceipts || []).length,
  })),
  selectedLog: state.logId,
});
