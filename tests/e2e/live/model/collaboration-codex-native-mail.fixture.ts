import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CodexCollaborationWindow,
  type NativeCodexCandidate,
  until,
} from './collaboration-codex-native-window.fixture';

const prompts = {
  initial:
    '深圳南山店月底好像有一笔跨月。请让一位子 Agent 对照项目里的门店账单和支付导出，先查清订单号、两边的时间和差了多久。我等财务确认归属口径，先把事实给我，原账别动。',
  relay:
    '财务刚确认，11 月归属按支付成功时间，到账时间只做备注。麻烦把这个口径转告刚才核深圳账单的那位。补充账单还在路上，等我拿到再复核。',
  resume:
    '深圳的补充结算凭证已经放到 supplements/shenzhen-clearing.csv。现在可以继续做了，请把复核交回给刚才查深圳账单的同一位子 Agent，请它现在核对这笔该进 11 月还是 12 月，给我订单号和依据。原账先别改。',
};

const config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as {
  repository: string;
  candidate: NativeCodexCandidate;
  evidence: string;
  home: string;
  database: string;
  storeId: string;
  codexHome: string;
  workspace: string;
  rootTitle: string;
  scenario: string;
  permissionMode: 'accept_edits' | 'auto';
};
if (config.scenario === 'mail-idle-action-in-message')
  prompts.resume =
    '南山店补充凭证到了，在 supplements/shenzhen-clearing.csv。给刚才查深圳账单的那位发条消息，让它按财务的口径把这笔跨月单复核完。查完把订单号、归属月份和依据回给我，原账别动。';
if (config.scenario === 'mail-idle-auto-relay')
  prompts.relay =
    '财务定了，11 月按支付成功时间归属，到账时间只做备注。麻烦先把这条口径留给刚才帮忙查南山账单的那位。我还在等补充凭证，材料齐了我再请他接着查。';
const window = new CodexCollaborationWindow(config);
const events: { time: number; name: string; details: unknown }[] = [];
function record(name: string, details: unknown = {}) {
  window.phase = name;
  events.push({ time: Date.now(), name, details });
  writeFileSync(join(config.evidence, 'mail-timeline.json'), JSON.stringify(events, null, 2));
  console.log(JSON.stringify({ name, details }));
}

type Run = { id: string; status: string; is_active: number; origin_command_id: string };
type Carrier = {
  id: string;
  child_session_id: string;
  title: string;
  state: string;
  predecessor_execution_id: string | null;
  tool: string;
};
const runs = (session: string) =>
  window.query<Run>(
    'SELECT id,status,is_active,origin_command_id FROM run WHERE session_id=? ORDER BY rowid',
    session,
  );
const carriers = () =>
  window.query<Carrier>(`SELECT j.id,j.child_session_id,s.title,j.state,j.predecessor_execution_id,t.adapter_id AS tool
  FROM execution j JOIN execution t ON t.id=j.parent_execution_id JOIN session s ON s.id=j.child_session_id
  WHERE j.kind='job' AND j.session_id='root' AND t.adapter_id IN ('task.spawn','task.follow_up') ORDER BY j.rowid`);
const models = (session: string) =>
  window.query<{ id: string; run_id: string }>(
    "SELECT id,run_id FROM execution WHERE session_id=? AND kind='model' AND dispatched=1 ORDER BY rowid",
    session,
  );
const active = new Set(['planned', 'dispatching', 'running']);
const terminalRuns = new Set(['completed', 'failed', 'cancelled', 'outcome_unknown']);

const onceApprovals = new Set<string>();
async function approvePending(allowedTool: 'task.spawn' | 'task.follow_up') {
  const pending = window.query<{ id: string; adapter_id: string }>(
    `SELECT i.id,e.adapter_id
    FROM interaction i JOIN execution e ON e.id=i.execution_id
    WHERE i.state='pending' AND i.kind='approval' AND i.session_id='root' AND e.adapter_id=?`,
    allowedTool,
  );
  for (const { id, adapter_id } of pending) {
    if (onceApprovals.has(id)) continue;
    const card = window.page.getByRole('article', { name: `approval ${id}`, exact: true });
    const once = card.getByRole('button', { name: /^(批准|允许|仅此次|允许本次|批准此次)$/u });
    if (!(await once.isVisible())) continue;
    await window.screenshot(`approval-${adapter_id}`);
    await once.click();
    onceApprovals.add(id);
    record('approved-exact-once', { id, tool: adapter_id });
  }
}

async function settledAfter(priorRoot: number, expectedTool: 'task.spawn' | 'task.follow_up') {
  let stable: number | undefined;
  let observedResume = false;
  const found = await until(async () => {
    window.assertUnreviewedAgentMail();
    const parent = runs('root');
    await approvePending(expectedTool);
    if (expectedTool === 'task.follow_up' && !observedResume) {
      const running = carriers().find(
        ({ tool, state }) => tool === 'task.follow_up' && state === 'running',
      );
      if (running) {
        observedResume = true;
        const row = await window.showWorkRow(running.id);
        const status = await row.getAttribute('aria-description');
        record('resumed-work-row-visible', { id: running.id, status });
        if (status === '工作中') await window.screenshot('continued-work-running');
      }
    }
    if (
      parent.length <= priorRoot ||
      parent.some((run) => run.is_active || !terminalRuns.has(run.status)) ||
      carriers().some((carrier) => active.has(carrier.state)) ||
      window.query(
        "SELECT 1 FROM command WHERE session_id='root' AND kind IN ('job.report','job.report.continue') AND status='accepted'",
      ).length
    ) {
      stable = undefined;
      return undefined;
    }
    stable ??= Date.now();
    return Date.now() - stable >= 2_000 ? parent : undefined;
  }, 150_000);
  assert(found, `ordinary turn did not settle after ${expectedTool}`);
  if (expectedTool !== 'task.spawn') {
    const actions = window.query<{
      id: string;
      adapter_id: string;
      state: string;
      dispatched: number;
    }>(
      `SELECT id,adapter_id,state,dispatched FROM execution WHERE kind='tool' AND session_id='root'
      AND run_id=? AND adapter_id IN ('task.message','task.follow_up') ORDER BY rowid`,
      found[priorRoot]!.id,
    );
    record('observed-action-selection', { expectedTool, actions });
    assert.deepEqual(
      actions
        .filter(({ state, dispatched }) => state === 'succeeded' && dispatched)
        .map(({ adapter_id }) => adapter_id),
      [expectedTool],
      'exactly the requested action was carried out',
    );
  }
  return found;
}

async function send(stage: keyof typeof prompts) {
  const count = runs('root').length;
  record(`user-${stage}`, prompts[stage]);
  await window.send(prompts[stage]);
  return count;
}

const pane = () =>
  window.page.locator('.session-tab-content[data-state="active"] .session-tab-child');

async function checkResumedAssignment(runId: string, expected: string) {
  const inputs = window.query<{ id: string }>(
    `SELECT m.id FROM message m JOIN run r ON r.id=m.run_id WHERE m.run_id=? AND m.role='user'
      AND json_extract(m.source_json,'$.sourceIds[0]')=r.origin_command_id`,
    runId,
  );
  assert.equal(inputs.length, 1);
  const assignment = pane().locator(`article.message.user[data-message-id="${inputs[0]!.id}"]`);
  await assignment.waitFor();
  assert(
    await until(
      async () =>
        (await assignment.innerText()).replace(/\s+/gu, '').includes(expected.replace(/\s+/gu, ''))
          ? true
          : undefined,
      8_000,
    ),
    'the resumed work row opens the correct new assignment',
  );
  assert.equal(await assignment.count(), 1);
  assert.equal(await pane().getByRole('region', { name: '任务指令', exact: true }).count(), 0);
}

function continuation(previous: Carrier, child: string, position: number) {
  const all = carriers();
  assert.equal(all.length, position + 1);
  const next = all[position]!;
  assert.equal(next.tool, 'task.follow_up');
  assert.equal(next.child_session_id, child);
  assert.equal(next.predecessor_execution_id, previous.id);
  assert.equal(next.state, 'succeeded');
  const turns = runs(child);
  assert.equal(turns.length, position + 1);
  const run = turns[position]!;
  assert.equal(run.status, 'completed');
  assert(models(child).some((model) => model.run_id === run.id));
  const [source] = window.query<{ tool: string; toolModel: string; body: string }>(
    `SELECT t.id AS tool, json_extract(t.decision_source_json,'$.modelExecutionId') AS toolModel,
      json_extract(t.intent_json,'$.content') AS body
      FROM command c JOIN execution j ON j.id=c.agent_carrier_execution_id
      JOIN execution t ON t.id=j.parent_execution_id
      WHERE c.id=? AND c.kind='input.follow_up' AND c.status='applied' AND j.id=?
      AND t.session_id='root' AND t.adapter_id='task.follow_up' AND t.state='succeeded'
      AND json_extract(t.result_json,'$.details.mode')='new_turn'`,
    run.origin_command_id,
    next.id,
  );
  assert(source?.body && source.toolModel);
  const approvals = window.query<{ id: string; state: string }>(
    "SELECT id,state FROM interaction WHERE kind='approval' AND execution_id=?",
    source.tool,
  );
  if (config.permissionMode === 'accept_edits') {
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0]!.state, 'answered');
    assert(onceApprovals.has(approvals[0]!.id));
  }
  assert.equal(
    window.query("SELECT id FROM command WHERE kind='agent.message' AND session_id='root'").length,
    0,
  );
  return { carrier: next, run, source, approvals };
}

try {
  await window.launch();
  await window.select('root', config.rootTitle);
  await window.selectLuna();
  await settledAfter(await send('initial'), 'task.spawn');
  const initial = carriers();
  assert.equal(initial.length, 1, 'expected one actual independently chosen dispatch');
  const [original] = initial;
  assert.equal(original!.state, 'succeeded');
  const child = original!.child_session_id;
  const before = { runs: runs(child), models: models(child) };
  assert.equal(before.runs.length, 1);
  assert.equal(before.runs[0]?.status, 'completed');
  assert(before.models.length > 0);
  record('original-child-completed', { carrier: original, ...before });
  await window.screenshot('01-original-child-completed');

  await settledAfter(await send('relay'), 'task.follow_up');
  const relay = continuation(original!, child, 1);
  assert.match(relay.source.body, /支付/u);
  const relayReport = await window.openWorkReport(relay.carrier.id);
  assert.equal(relayReport.runId, relay.run.id);
  await checkResumedAssignment(relay.run.id, relay.source.body);
  await window.screenshot('hot-relayed-message');
  record('relay-opened-new-turn', relay);

  writeFileSync(
    join(config.workspace, 'supplements/shenzhen-clearing.csv'),
    'store_id,order_id,paid_at,cleared_at,clearing_batch\nSZ-NS02,PT-SZ-1200,2026-11-30T23:54:21+08:00,2026-12-01T00:18:07+08:00,SZ-1201-001\n',
    { flag: 'wx' },
  );
  await settledAfter(await send('resume'), 'task.follow_up');
  const resumed = continuation(relay.carrier, child, 2);
  assert(resumed.source.body.includes('supplements/shenzhen-clearing.csv'));
  const receivingRun = resumed.run.id;

  const modelIds = () =>
    window.query<{ id: string }>(
      "SELECT id FROM execution WHERE kind='model' AND dispatched=1 ORDER BY rowid",
    );
  const beforeReopen = modelIds();
  const hot = await window.openWorkReport(resumed.carrier.id);
  assert.equal(hot.runId, receivingRun);
  await checkResumedAssignment(hot.runId, resumed.source.body);
  await window.screenshot('hot-continued-work-original-report');
  await window.close();
  await window.launch();
  await window.select('root', config.rootTitle);
  const coldOriginal = await window.openWorkReport(original!.id);
  assert.equal(coldOriginal.runId, before.runs[0]?.id);
  await window.screenshot('cold-initial-work-original-report');
  assert.deepEqual(await window.openWorkReport(relay.carrier.id), relayReport);
  await checkResumedAssignment(relay.run.id, relay.source.body);
  await window.screenshot('cold-relayed-message');
  const cold = await window.openWorkReport(resumed.carrier.id);
  assert.deepEqual(cold, hot);
  await checkResumedAssignment(cold.runId, resumed.source.body);
  await window.screenshot('cold-continued-work-original-report');
  assert.deepEqual(modelIds(), beforeReopen);
  assert.deepEqual(window.errors, []);
  const evidence = {
    candidate: config.candidate.digest,
    permissionMode: config.permissionMode,
    prompts,
    original,
    relay,
    resumed,
    mail: {
      ...relay.source,
      id: relay.run.origin_command_id,
      carrierId: relay.carrier.id,
      receivingRun: relay.run.id,
      senderRelation: 'parent',
    },
    onceApprovals: [...onceApprovals],
    mailPermissions: window.assertUnreviewedAgentMail(),
    reports: { hot, cold, coldOriginal, unchangedModelIdentities: beforeReopen },
    pageErrors: window.errors,
  };
  writeFileSync(join(config.evidence, 'mail-interaction.json'), JSON.stringify(evidence, null, 2));
  record('received-exact-once', { relayRun: relay.run.id, receivingRun });
} catch (error) {
  record('failed', { message: String(error), stack: (error as Error).stack });
  if (window.page) await window.screenshot('last-observed').catch(() => {});
  process.exitCode = 1;
} finally {
  await window.close();
  assert.equal(window.receiptFrames.length, 0, 'no independent child result acknowledgement row');
}
