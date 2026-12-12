import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CodexCollaborationWindow,
  type NativeCodexCandidate,
  pause,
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
type Mail = {
  id: string;
  mail_target_run_id: string | null;
  mail_received_run_id: string | null;
  mail_received_message_id: string | null;
  confirmed: number;
  target: string;
  originalCarrier: string;
  outcome: string;
  senderOutcome: string;
  hash: string;
  body: string;
  tool: string;
  toolModel: string;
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
const mailFor = (child: string) =>
  window.query<Mail>(
    `SELECT c.id,c.mail_target_run_id,c.mail_received_run_id,c.mail_received_message_id,
  c.mail_confirmed AS confirmed,c.mail_target_session_id AS target,
  json_extract(c.request_json,'$.carrierExecutionId') AS originalCarrier,
  json_extract(c.request_json,'$.body.hash') AS hash,
  json_extract(c.receipt_json,'$.outcome') AS outcome,json_extract(c.receipt_json,'$.senderOutcome') AS senderOutcome,
  e.id AS tool,json_extract(e.intent_json,'$.content') AS body,json_extract(e.decision_source_json,'$.modelExecutionId') AS toolModel
  FROM command c JOIN execution e ON e.id=c.agent_source_execution_id
  WHERE c.kind='agent.message' AND c.session_id='root' AND c.mail_target_session_id=?
    AND e.adapter_id='task.message' AND e.state='succeeded' AND e.dispatched=1 ORDER BY c.rowid`,
    child,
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

async function settledAfter(
  priorRoot: number,
  expectedTool: 'task.spawn' | 'task.message' | 'task.follow_up',
) {
  let stable: number | undefined;
  let observedResume = false;
  const found = await until(async () => {
    window.assertUnreviewedAgentMail();
    const parent = runs('root');
    if (expectedTool !== 'task.message') await approvePending(expectedTool);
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

async function openSender() {
  const queued = window.page
    .locator('article[data-agent-message-send="true"]')
    .filter({ hasText: '已发送' });
  const turn = window.page.locator('.conversation-trace-turn').last();
  const process = turn.locator('button.agent-turn-summary[aria-expanded="false"]');
  if (await process.isVisible()) await process.click();
  const tools = turn.locator('button.conversation-trace-trigger[aria-expanded="false"]');
  while (!(await queued.first().isVisible()) && (await tools.first().isVisible())) {
    await tools.first().click();
  }
  await queued.waitFor();
  assert.equal(await queued.count(), 1);
  const summary = queued.locator(':scope > button.tool-activity-summary');
  const body = queued.getByRole('region', { name: '原消息', exact: true });
  const title = (await summary.innerText()).trim();
  assert.match(title, /发给.+Agent.+已发送/u);
  assert.equal(await summary.getAttribute('aria-expanded'), 'false');
  assert.equal(await body.isVisible(), false);
  await queued.scrollIntoViewIfNeeded();
  await window.page.mouse.move(0, 0);
  const opacity = () =>
    summary
      .locator('.tool-activity-chevron')
      .evaluate((chevron) => getComputedStyle(chevron).opacity);
  assert.equal(await opacity(), '0');
  await summary.hover();
  assert.equal(await opacity(), '1');
  await window.screenshot('02-sent-queued');
  await summary.click();
  await body.waitFor();
  assert.equal(await summary.getAttribute('aria-expanded'), 'true');
  await window.page.mouse.move(0, 0);
  assert.equal(await opacity(), '1');
  await window.screenshot('02a-sent-queued-expanded');
  await summary.press('Enter');
  await body.waitFor({ state: 'hidden' });
  assert.equal(await summary.getAttribute('aria-expanded'), 'false');
  assert.equal(await summary.evaluate((button) => getComputedStyle(button).outlineOffset), '-2px');
  await window.screenshot('02b-sent-queued-collapsed-again');
  await summary.press('Enter');
  await body.waitFor();
  assert.equal(await summary.getAttribute('aria-expanded'), 'true');
  record('sender-disclosure', { title, expanded: [false, true, false, true] });
  return { queued, title };
}

const pane = () =>
  window.page.locator('.session-tab-content[data-state="active"] .session-tab-child');

async function checkResumedAssignment(runId: string) {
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
        (await assignment.innerText()).includes('supplements/shenzhen-clearing.csv')
          ? true
          : undefined,
      8_000,
    ),
    'the resumed work row opens the correct new assignment',
  );
  assert.equal(await assignment.count(), 1);
  assert.equal(await pane().getByRole('region', { name: '任务指令', exact: true }).count(), 0);
}

async function readReceivedMail(mail: Mail, phase: 'hot' | 'cold') {
  const received = pane().locator(`article[data-agent-message-id="${mail.id}"]`);
  const processes = pane().locator('button.agent-turn-summary[aria-expanded="false"]');
  while (!(await received.isVisible()) && (await processes.first().isVisible())) {
    await processes.first().click();
  }
  await received.waitFor();
  await received.scrollIntoViewIfNeeded();
  assert.equal(await pane().locator('article[data-agent-message-id]').count(), 1);
  const title = await received.getAttribute('aria-label');
  assert.match(title ?? '', /Agent 来信/u);
  await window.screenshot(`${phase}-next-turn-mail-collapsed`);
  const incoming = received.locator(':scope > button');
  if ((await incoming.getAttribute('aria-expanded')) === 'false') await incoming.click();
  const body = received.getByRole('region', { name: '来信正文', exact: true });
  const text = await body.innerText();
  assert.equal(text.replace(/\s+/gu, ''), mail.body.replace(/\s+/gu, ''));
  assert(
    await until(
      () =>
        body.evaluate((element) => {
          const content = element.closest('.tool-activity-content');
          return content &&
            content.getBoundingClientRect().bottom >= element.getBoundingClientRect().bottom - 1
            ? true
            : undefined;
        }),
      3_000,
    ),
    'expanded native mail body is fully visible',
  );
  await received.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await window.screenshot(`${phase}-next-turn-mail-expanded`);
  return title;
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

  await settledAfter(await send('relay'), 'task.message');
  const sent = mailFor(child);
  assert.equal(sent.length, 1, 'ordinary transfer did not select send_agent_message exactly once');
  const [queuedMail] = sent;
  assert.equal(queuedMail!.originalCarrier, original!.id);
  assert.equal(queuedMail!.target, child);
  assert.equal(queuedMail!.confirmed, 1);
  assert.equal(queuedMail!.outcome, 'queued');
  assert.equal(queuedMail!.senderOutcome, 'succeeded');
  assert.equal(queuedMail!.mail_target_run_id, null);
  assert.equal(queuedMail!.mail_received_run_id, null);
  assert.equal(queuedMail!.mail_received_message_id, null);
  assert.equal(createHash('sha256').update(queuedMail!.body).digest('hex'), queuedMail!.hash);
  assert.match(queuedMail!.body, /支付成功时间/u);
  const relayPermissions = window.assertUnreviewedAgentMail();
  assert.equal(relayPermissions.length, 1);
  assert.equal(relayPermissions[0]!.tool, queuedMail!.tool);
  const sender = await openSender();
  assert(
    (await sender.queued.innerText())
      .replace(/\s+/gu, '')
      .includes(queuedMail!.body.replace(/\s+/gu, '')),
  );
  record('sender-queued-visible', { title: sender.title, mail: queuedMail, relayPermissions });

  await window.openWorkReport(original!.id);
  const idlePane = pane();
  assert.equal(await idlePane.locator('article[data-agent-message-id]').count(), 0);
  await sender.queued.scrollIntoViewIfNeeded();
  await window.screenshot('03-sender-queued-and-child-idle');
  const idleFrom = Date.now();
  for (let sample = 0; sample < 6; sample++) {
    assert.deepEqual(runs(child), before.runs);
    assert.deepEqual(models(child), before.models);
    assert.deepEqual(carriers(), initial);
    assert.deepEqual(mailFor(child), sent);
    assert.equal(await idlePane.locator('article[data-agent-message-id]').count(), 0);
    await pause(1_000);
  }
  const idleObservation = {
    durationMs: Date.now() - idleFrom,
    childRunCount: before.runs.length,
    childModelCount: before.models.length,
    newChildRuns: 0,
    newChildModelCalls: 0,
    adoptedDuringIdle: false,
  };
  record('idle-confirmed', idleObservation);

  writeFileSync(
    join(config.workspace, 'supplements/shenzhen-clearing.csv'),
    'store_id,order_id,paid_at,cleared_at,clearing_batch\nSZ-NS02,PT-SZ-1200,2026-11-30T23:54:21+08:00,2026-12-01T00:18:07+08:00,SZ-1201-001\n',
    { flag: 'wx' },
  );
  await settledAfter(await send('resume'), 'task.follow_up');
  const resumed = carriers().filter((carrier) => carrier.tool === 'task.follow_up');
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0]!.child_session_id, child);
  assert.equal(resumed[0]!.predecessor_execution_id, original!.id);
  assert.equal(resumed[0]!.state, 'succeeded');
  const resumeApprovals = window.query<{ id: string; state: string }>(
    `SELECT i.id,i.state FROM interaction i JOIN execution t ON t.id=i.execution_id
      JOIN execution j ON j.parent_execution_id=t.id
      WHERE i.kind='approval' AND t.adapter_id='task.follow_up' AND j.id=?`,
    resumed[0]!.id,
  );
  if (config.permissionMode === 'accept_edits') {
    assert.equal(resumeApprovals.length, 1, 'follow-up still requires exactly one approval');
    assert.equal(resumeApprovals[0]!.state, 'answered');
    assert(onceApprovals.has(resumeApprovals[0]!.id));
  }
  const delivered = mailFor(child);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]!.id, queuedMail!.id);
  const receivingRun = delivered[0]!.mail_received_run_id;
  const receivingMessage = delivered[0]!.mail_received_message_id;
  assert(receivingRun && receivingMessage);
  assert.notEqual(receivingRun, before.runs[0]?.id);
  const adoption = window.query<{
    status: string;
    session: string;
    carrier: string;
    start: string;
    source: string;
  }>(
    `SELECT r.status,r.session_id AS session,c.agent_carrier_execution_id AS carrier,c.kind AS start,
    json_extract(m.source_json,'$.sourceIds[0]') AS source FROM run r
    JOIN command c ON c.id=r.origin_command_id JOIN message m ON m.run_id=r.id
    WHERE r.id=? AND m.id=?`,
    receivingRun,
    receivingMessage,
  );
  assert.deepEqual(
    adoption.map((row) => ({ ...row })),
    [
      {
        status: 'completed',
        session: child,
        carrier: resumed[0]!.id,
        start: 'input.follow_up',
        source: queuedMail!.id,
      },
    ],
  );
  assert.equal(runs(child).length, 2);
  assert(models(child).some((model) => model.run_id === receivingRun));

  const modelIds = () =>
    window.query<{ id: string }>(
      "SELECT id FROM execution WHERE kind='model' AND dispatched=1 ORDER BY rowid",
    );
  const beforeReopen = modelIds();
  const hot = await window.openWorkReport(resumed[0]!.id);
  assert.equal(hot.runId, receivingRun);
  await checkResumedAssignment(hot.runId);
  await window.screenshot('hot-continued-work-original-report');
  const receivedTitle = await readReceivedMail(delivered[0]!, 'hot');
  await window.close();
  await window.launch();
  await window.select('root', config.rootTitle);
  const coldOriginal = await window.openWorkReport(original!.id);
  assert.equal(coldOriginal.runId, before.runs[0]?.id);
  await window.screenshot('cold-initial-work-original-report');
  const cold = await window.openWorkReport(resumed[0]!.id);
  assert.deepEqual(cold, hot);
  await checkResumedAssignment(cold.runId);
  await window.screenshot('cold-continued-work-original-report');
  assert.equal(await readReceivedMail(delivered[0]!, 'cold'), receivedTitle);
  assert.deepEqual(modelIds(), beforeReopen);
  assert.deepEqual(window.errors, []);
  const evidence = {
    candidate: config.candidate.digest,
    permissionMode: config.permissionMode,
    prompts,
    original,
    idle: idleObservation,
    resumed: resumed[0],
    mail: {
      ...queuedMail,
      receivingRun,
      receivingMessage,
      receivedTitle,
      senderTitle: sender.title,
    },
    onceApprovals: [...onceApprovals],
    mailPermissions: window.assertUnreviewedAgentMail(),
    resumeApprovals,
    reports: { hot, cold, coldOriginal, unchangedModelIdentities: beforeReopen },
    pageErrors: window.errors,
  };
  writeFileSync(join(config.evidence, 'mail-interaction.json'), JSON.stringify(evidence, null, 2));
  record('received-exact-once', { receivingRun, receivingMessage, title: receivedTitle });
} catch (error) {
  record('failed', { message: String(error), stack: (error as Error).stack });
  if (window.page) await window.screenshot('last-observed').catch(() => {});
  process.exitCode = 1;
} finally {
  await window.close();
  assert.equal(window.receiptFrames.length, 0, 'no independent child result acknowledgement row');
}
