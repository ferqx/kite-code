import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CodexCollaborationWindow,
  type NativeCodexCandidate,
  pause,
  until,
} from './collaboration-codex-native-window.fixture';

type Run = { id: string; status: string; is_active: number; origin_command_id: string };
type Carrier = {
  id: string;
  child_session_id: string;
  title: string;
  state: string;
  run_id: string;
  intent_json: string;
};
type Report = {
  id: string;
  source: string;
  received: string | null;
  target: string | null;
  state: string;
  reason: string | null;
};
type Model = {
  id: string;
  session_id: string;
  run_id: string;
  dispatched: number;
  state: string;
  inputTokens: number | null;
  outputTokens: number | null;
};

export const nativePrompts = {
  brief: '上线说明里写的是哪天开始试点？我填周报用，给我日期和出处。',
  narrow:
    '旧客户端有时候把退款成功显示成处理中。帮我把这条链路查清楚，给我一个能复现的例子和对应的代码位置。',
  review:
    '明早要开退款改版的上线评审。帮我看看金额和对账会不会出错、旧客户端还能不能用、上线后怎么回滚、客服应该怎么解释。给我一页能带去开会的结论，能标出依据就更好。',
  handoff:
    '我十分钟后要去参加站会，先给我一条能转给发布同事的当前进展，完整评审材料晚点给我就行。金额对账、旧版兼容、回滚和客服口径请交给子 Agent 分头查，你帮我汇总。',
  capacity:
    '明早发布评审我要按负责人分开过。请让不同的子 Agent 分别核对金额上限、重复入账、旧平板兼容、回滚演练和客服通知。每个方向带上材料出处，最后给我一页能拍板的清单。',
  capacityHandoff:
    '明早发布评审我要按负责人分开过。请让不同的子 Agent 分别核对金额上限、重复入账、旧平板兼容、回滚演练和客服通知。我要先去站会，给我一条分工和当前进展就够了，完整清单稍后给我。',
  supportFirst:
    '客服主管一会儿要过话术，先让一个子 Agent 核一下客服通知。另请不同的同事分开查金额上限、旧平板兼容、回滚演练和重复入账。明早评审我要按负责人过，给我带资料出处的一页清单。',
  alert:
    '预发布退款告警冒了两次。帮我查可能的触发原因和受影响的请求，再看一下回滚说明里现在应该联系谁。我先拿值班同事能用的信息。',
  progress: '现在查到哪儿了？下午能确认哪几件事？',
  directoryProgress:
    '站会要报一下分工。麻烦帮我核对刚才几位协作者各自是什么状态，哪些还在查、哪些已经空闲。先别打扰他们。',
  interruption: '另外，帮我看下月底华南两家门店的手续费差异和导出时间差，这件事我要先回财务。',
  stop: '客服话术那部分先停一下，客服主管已经在改了。金额和旧版兼容继续查。',
  guide: '旧客户端别漏了 3.8，门店那几台平板还没升级。',
  guideActiveWork:
    '门店刚补来了 3.8 的日志。请让正在查旧客户端的那位现在也跑一遍 3.8 的记录核对，到结论时把 3.7 和 3.8 分开写。',
  follow: '刚才查旧客户端的那位，麻烦用我刚放进来的 3.8 日志再复核一下，确认之前的结论还准不准。',
  mailBlocker:
    '我先离线一会儿。帮我把月底未平的两家门店交给子 Agent 分头核对。发现会影响月底归属的卡点，请先把卡在哪儿、需要我补什么留给我，我回来再答。原账先别改。',
  mailBlockerActive:
    '请让两位子 Agent 分头核对广州和深圳的月结账单，你帮我协调。我现在在线。哪笔单卡在归属口径，就先问我需要拍板的那一项，其他核对照常做。该笔先留着，等我给口径再接着查。原账别改。',
  financeHandoff:
    '我马上参加财务站会，先给我一条能转发的进展。请把广州和深圳的月底账单交给两位子 Agent 分头核对，同一家店按订单号对照项目里的支付导出。等结果齐了，帮我把有差异的订单另存为项目里的 exports/month-end-differences.csv，写清手续费和到账时间差。原账单别动。',
  financeReview:
    '两家门店的月底账单交给子 Agent 分头核对吧。我先回财务一个进展，最后请把同店同订单号的手续费差和到账时间差写到项目里的 exports/month-end-differences.csv。我下午会从这一轮的文件改动里核对并留档。两份原账单请保持原样。',
};

type Scenario =
  | 'brief'
  | 'narrow'
  | 'review'
  | 'handoff'
  | 'capacity'
  | 'alert'
  | 'progress'
  | 'directory-progress'
  | 'interruption'
  | 'interruption-idle'
  | 'stop'
  | 'stop-active'
  | 'root-stop'
  | 'root-stop-batch'
  | 'queue-stop'
  | 'queue-stop-idle'
  | 'stop-idle'
  | 'guide'
  | 'guide-active-work'
  | 'guide-queued'
  | 'mail-blocker'
  | 'mail-blocker-active'
  | 'finance-handoff'
  | 'finance-review'
  | 'finance-workspace-handoff'
  | 'follow'
  | 'missing';
const [configFile] = process.argv.slice(2);
if (!configFile) throw Error('Expected the isolated Native driver configuration path');
const configuration = JSON.parse(readFileSync(configFile, 'utf8')) as {
  repository: string;
  candidate: NativeCodexCandidate;
  evidence: string;
  home: string;
  database: string;
  storeId: string;
  codexHome: string;
  rootTitle: string;
  scenario: Scenario;
  requestDelegation?: boolean;
  newClientEvidence?: { path: string; content: string };
  finance?: { output: string; statements: string[]; originalHashes: Record<string, string> };
};
const window = new CodexCollaborationWindow(configuration);
const { scenario, evidence } = configuration;
const active = ['planned', 'dispatching', 'running'];
const events: { time: number; name: string; facts: unknown }[] = [];
const steps: Record<string, string | boolean | number> = {};
const report = (name: string, facts: unknown = {}) => {
  events.push({ time: Date.now(), name, facts });
  window.phase = name;
  writeFileSync(join(evidence, 'timeline.json'), JSON.stringify(events, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ scenario, name, facts }));
};
const runs = () =>
  window.query<Run>(
    "SELECT id,status,is_active,origin_command_id FROM run WHERE session_id='root' ORDER BY rowid",
  );
const children = () =>
  window.query<Carrier>(`SELECT e.id,e.child_session_id,s.title,e.state,t.run_id,t.intent_json
  FROM execution e JOIN execution t ON t.id=e.parent_execution_id JOIN session s ON s.id=e.child_session_id
  WHERE e.session_id='root' ORDER BY e.rowid`);
const reports = () =>
  window.query<Report>(`SELECT id,agent_source_execution_id AS source,mail_received_run_id AS received,
  mail_target_run_id AS target,status AS state,json_extract(receipt_json,'$.reason') AS reason
  FROM command WHERE session_id='root' AND kind IN ('job.report','job.report.continue') ORDER BY rowid`);
const dispatchedChildren = () =>
  window.query<{
    id: string;
    childSession: string;
    childRun: string;
    firstModelCursor: number | null;
    finishCursor: number | null;
  }>(`SELECT j.id,j.child_session_id AS childSession,json_extract(j.reference_json,'$.runId') AS childRun,
    (SELECT MIN(p.cursor) FROM execution m JOIN change_event p ON p.object_id=m.id
      WHERE m.session_id=j.child_session_id AND m.run_id=json_extract(j.reference_json,'$.runId')
        AND m.kind='model' AND m.dispatched=1 AND p.type='execution.dispatching') AS firstModelCursor,
    (SELECT MIN(p.cursor) FROM change_event p WHERE p.object_id=j.id AND p.type='execution.finished') AS finishCursor
    FROM execution j JOIN execution t ON t.id=j.parent_execution_id
    WHERE j.session_id='root' AND j.kind='job' AND t.adapter_id='task.spawn' ORDER BY j.rowid`);
const childSettlementOrder = () =>
  window.query<{
    dispatchId: string;
    childRun: string;
    childRunEnd: number | null;
    workEnd: number | null;
    collector: string | null;
    collectorStart: number | null;
    collectorEnd: number | null;
  }>(`SELECT j.id AS dispatchId,r.id AS childRun,rf.cursor AS childRunEnd,jf.cursor AS workEnd,
    c.id AS collector,cp.cursor AS collectorStart,cf.cursor AS collectorEnd
    FROM execution j JOIN run r ON r.id=json_extract(j.reference_json,'$.runId')
    LEFT JOIN change_event rf ON rf.object_id=r.id AND rf.type='run.finished'
    LEFT JOIN change_event jf ON jf.object_id=j.id AND jf.type='execution.finished'
    LEFT JOIN execution c ON c.session_id=r.session_id AND c.kind='job' AND c.adapter_id='builtin.files/collect-outputs'
    LEFT JOIN change_event cp ON cp.object_id=c.id AND cp.type='action.planned'
    LEFT JOIN change_event cf ON cf.object_id=c.id AND cf.type='action.finished'
    WHERE j.session_id='root' AND j.child_session_id IS NOT NULL ORDER BY j.rowid,cp.cursor`);
const directoryOutputs = () =>
  window.query<{ content: string }>(
    "SELECT json_extract(result_json,'$.content') AS content FROM execution WHERE adapter_id='task.list' AND state='succeeded' ORDER BY rowid",
  );
const models = () =>
  window.query<Model>(`SELECT id,session_id,run_id,dispatched,state,
  json_extract(result_json,'$.usage.inputTokens') AS inputTokens,
  json_extract(result_json,'$.usage.outputTokens') AS outputTokens
  FROM execution WHERE kind='model' AND run_id IS NOT NULL ORDER BY rowid`);
const rootCount = () =>
  models().filter((model) => model.session_id === 'root' && model.dispatched).length;
const headings = () =>
  window.page.locator('article[data-agent-result-source]').evaluateAll((nodes) =>
    nodes.map((node) => ({
      source: node.getAttribute('data-agent-result-source'),
      title: node.getAttribute('aria-label'),
    })),
  );
const wanted = {
  brief: nativePrompts.brief,
  narrow: nativePrompts.narrow,
  alert: nativePrompts.alert,
  guide: nativePrompts.narrow,
  'guide-active-work': nativePrompts.narrow,
  progress: nativePrompts.handoff,
  'directory-progress': nativePrompts.handoff,
  stop: nativePrompts.review,
  'stop-active': nativePrompts.supportFirst,
  'root-stop': nativePrompts.review,
  'root-stop-batch': nativePrompts.capacity,
  review: nativePrompts.review,
  handoff: nativePrompts.handoff,
  capacity: nativePrompts.capacity,
  'queue-stop': nativePrompts.capacity,
  'queue-stop-idle': nativePrompts.capacityHandoff,
  'guide-queued': nativePrompts.capacityHandoff,
  'mail-blocker': nativePrompts.mailBlocker,
  'mail-blocker-active': nativePrompts.mailBlockerActive,
  'finance-handoff': nativePrompts.financeHandoff,
  'finance-review': nativePrompts.financeReview,
  'finance-workspace-handoff': nativePrompts.financeHandoff,
  'stop-idle': nativePrompts.handoff,
  interruption: nativePrompts.review,
  'interruption-idle': nativePrompts.handoff,
  follow: nativePrompts.narrow,
  missing: nativePrompts.review,
};
const task = configuration.finance
  ? `${wanted[scenario]}\n\n${configuration.finance.statements.join('\n')}`
  : wanted[scenario];
const message =
  configuration.requestDelegation && !task.includes('子 Agent')
    ? `${task} ${
        ['narrow', 'guide', 'guide-active-work', 'follow'].includes(scenario)
          ? '这项排查请交给子 Agent 做，你帮我汇总。'
          : '能并行的几块请交给子 Agent 分头核对，你帮我汇总。'
      }`
    : task;

async function dismissDetails() {
  const panel = window.page.getByRole('button', { name: '浏览面板', exact: true });
  if (await panel.isVisible()) await panel.click();
}

async function openEarlyResult(child: Carrier) {
  const title = child.title;
  const process = window.page.locator('button.agent-turn-summary').first();
  if ((await process.count()) && (await process.getAttribute('aria-expanded')) === 'false')
    await process.click();
  const group = window.page
    .locator('.child-agent-creation-group')
    .filter({ hasText: title })
    .first();
  if (await group.isVisible()) {
    const toggle = group.locator(':scope > button.conversation-trace-trigger');
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  }
  const target = window.page
    .getByRole('button', { name: `查看子 Agent 详情：${title}`, exact: true })
    .first();
  if (!(await target.isEnabled({ timeout: 2_000 }).catch(() => false))) return false;
  await target.click();
  const flag = await until(
    async () =>
      (await window.page.locator('.session-tab-child article[data-final-reply="true"]').count())
        ? true
        : undefined,
    15_000,
  );
  if (flag) await window.screenshot('early-child-report');
  await dismissDetails();
  return !!flag;
}

const blockingMail = () =>
  window.query<{
    id: string;
    body: string;
    receivingRun: string;
    tool: string;
    toolModel: string;
    from: string;
  }>(`SELECT c.id,json_extract(e.intent_json,'$.content') AS body,
    c.mail_received_run_id AS receivingRun,e.id AS tool,
    json_extract(e.decision_source_json,'$.modelExecutionId') AS toolModel,c.session_id AS "from"
  FROM command c JOIN execution e ON e.id=c.agent_source_execution_id
  WHERE c.kind='agent.message' AND c.mail_target_session_id='root'
    AND c.mail_received_run_id IS NOT NULL AND e.adapter_id='task.message'
    AND e.state='succeeded' AND e.dispatched=1
    AND EXISTS (SELECT 1 FROM execution j WHERE j.session_id='root' AND j.child_session_id=c.session_id)
  ORDER BY c.rowid`);

async function observeBlockingMail() {
  const mailPermissions = window.assertUnreviewedAgentMail();

  const [mail] = blockingMail();
  if (mail && !steps.openedBlockingMail) {
    const notice = window.page.locator(`article[data-agent-message-id="${mail.id}"]`);
    if (!(await notice.isVisible())) {
      for (const process of await window.page
        .locator('.conversation-trace-turn button.agent-turn-summary[aria-expanded="false"]')
        .all()) {
        if (await process.isVisible()) await process.click();
        if (await notice.isVisible()) break;
      }
    }
    if (await notice.isVisible()) {
      const open = notice.getByRole('button', { name: /Agent 来信/u });
      if ((await open.getAttribute('aria-expanded')) === 'false') await open.click();
      const body = (await notice.getByRole('region', { name: '来信正文' }).innerText()).trim();
      if (body.replace(/\s+/gu, '') !== mail.body.replace(/\s+/gu, ''))
        throw Error('child message body differs from the original tool call');
      steps.openedBlockingMail = true;
      await window.screenshot('child-blocker-body');
      report('child-blocker-expanded', { ...mail, displayed: body, mailPermissions });
    }
  }

  if (steps.answeredBlockingQuestion && !steps.approvedBlockingFollowUp) {
    const [approval] = window.query<{
      id: string;
    }>(`SELECT i.id FROM interaction i JOIN execution e ON e.id=i.execution_id
      WHERE i.session_id='root' AND i.kind='approval' AND i.state='pending' AND e.adapter_id='task.follow_up'`);
    if (approval) {
      const card = window.page.getByRole('article', {
        name: `approval ${approval.id}`,
        exact: true,
      });
      const once = card.getByRole('button', { name: /^(批准|允许|仅此次|允许本次|批准此次)$/u });
      if (await once.isVisible()) {
        await window.screenshot('child-blocker-follow-up-approval');
        await once.click();
        steps.approvedBlockingFollowUp = true;
        report('blocking-follow-up-approved-once', { id: approval.id });
      }
    }
  }

  const question = window.page.getByRole('region', { name: '补充问题', exact: true });
  if (steps.answeredBlockingQuestion || !(await question.isVisible())) return;
  const text = await question.innerText();
  if (!/归属|跨月|结算日期/u.test(text) || !/支付|到账/u.test(text)) return;
  const payDate = question
    .locator('.ask-questionnaire-choice-label')
    .filter({ hasText: /按.*支付.*时间|^按\s*paid_at$/iu })
    .first();
  const freeText = question.getByRole('textbox', { name: '回答问题', exact: true });
  if (await payDate.isVisible()) await payDate.click();
  else if (await freeText.isVisible())
    await freeText.fill('按支付成功时间归属，到账时间只做补充。');
  else return;
  const submit = question.getByRole('button', { name: '提交回答', exact: true });
  if (!(await submit.isEnabled())) return;
  await window.screenshot('child-blocker-question');
  await submit.click();
  steps.answeredBlockingQuestion = true;
  report('blocking-question-answered', { text });
}

async function captureObservedFacts() {
  const currentRuns = runs();
  const carriers = children();
  const receipts = reports();
  const rootRequests = rootCount();
  const visible = await headings();
  const facts = {
    runs: currentRuns,
    children: carriers.map(({ id, child_session_id, title, state, run_id }) => ({
      id,
      child_session_id,
      title,
      state,
      run_id,
    })),
    receipts,
    rootRequests,
    visible,
  };
  return { facts, currentRuns, carriers, receipts, rootRequests, visible };
}

const controlTitle = {
  'guide-queued': /补充工作.*等待开始/u,
  'stop-active': /停止.*已请求/u,
  'queue-stop': /停止.*已请求/u,
  'directory-progress': /^列出子 Agent$/u,
} as const;

async function captureControl(pattern: RegExp, phase: 'hot' | 'cold', name = 'control') {
  const process = window.page.locator('.conversation-trace-turn button.agent-turn-summary');
  await process.first().waitFor();
  for (const toggle of await process.all()) {
    if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) === 'false')
      await toggle.click();
  }
  const summary = window.page.locator('.tool-activity-summary').filter({ hasText: pattern }).last();
  const groups = window.page.locator(
    '.conversation-trace-turn button.conversation-trace-trigger[aria-expanded="false"], ' +
      '.conversation-trace-turn .tool-activity-aggregate > button.tool-activity-summary[aria-expanded="false"]',
  );
  for (let opened = 0; opened < 50 && !(await summary.isVisible()); opened++) {
    const group = groups.first();
    if (!(await group.isVisible())) break;
    await group.click();
  }
  const row = await until(async () => {
    if (!(await summary.isVisible())) return;
    try {
      await summary.scrollIntoViewIfNeeded({ timeout: 1_000 });
      return {
        title: (await summary.innerText({ timeout: 1_000 })).trim(),
        expanded: await summary.getAttribute('aria-expanded', { timeout: 1_000 }),
      };
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !error.message.includes('Element is not attached to the DOM')
      )
        throw error;
      report('control-row-replaced-during-capture', { phase, name });
      return undefined;
    }
  }, 3_000);
  if (!row) return;
  const { title, expanded } = row;
  await window.screenshot(`${phase}-${name}-title`);
  if (phase === 'hot' && (name === 'directory' || scenario === 'directory-progress'))
    steps.directoryInitiallyCollapsed ??= expanded === 'false';
  if (expanded === 'false') await summary.click();
  const detail = summary
    .locator('xpath=ancestor::article[contains(@class,"tool-activity")][1]')
    .locator('.tool-activity-content')
    .first();
  if (expanded !== null) await detail.waitFor();
  const body = (await detail.isVisible()) ? (await detail.innerText()).trim() : '';
  if (body) await pause(220);
  if (body) await window.screenshot(`${phase}-${name}-open`);
  report('collaboration-control-visible', { phase, name, title, body });
  return { title, body };
}

function checkDirectoryOutput(opened: { title: string; body: string } | undefined) {
  const raw = directoryOutputs();
  steps.directoryToolInvocations = raw.length;
  const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim();
  if (raw.length) {
    assert(opened, 'the original list_agents Tool row is visible');
    assert.equal(steps.directoryInitiallyCollapsed, true);
    assert(
      raw.some(({ content }) => normalize(opened.body).includes(normalize(content))),
      'the list row shows the original Tool text',
    );
  }
}

function appliedGuidance() {
  return window.query<{
    id: string;
    childSession: string;
    childRun: string;
    tool: string;
    carrierId: string;
    state: string;
    outcome: string;
    mode: string;
    messageId: string;
    commandBody: string;
    instruction: string;
    persistedBody: string;
  }>(`SELECT c.id,c.session_id AS childSession,c.input_target_run_id AS childRun,
    c.agent_carrier_execution_id AS carrierId,t.id AS tool,c.status AS state,
    json_extract(c.receipt_json,'$.outcome') AS outcome,json_extract(t.result_json,'$.details.mode') AS mode,
    m.id AS messageId,json_extract(c.request_json,'$.content') AS commandBody,
    json_extract(t.intent_json,'$.content') AS instruction,json_extract(m.source_json,'$.content') AS persistedBody
    FROM command c JOIN execution t ON t.id=c.agent_source_execution_id
    JOIN message m ON m.id=json_extract(c.receipt_json,'$.messageId') AND m.run_id=c.input_target_run_id
    WHERE c.kind='input.steer' AND t.session_id='root' AND t.adapter_id='task.follow_up'`);
}

const childDetail = () =>
  window.page.locator('.session-tab-content[data-state="active"] .native-child-detail');

const childInput = (messageId: string) =>
  childDetail().locator(`article.message.user[data-message-id="${messageId}"]`);

async function observe(timeout: number, actions: boolean) {
  let lastDigest = '';
  let qualifiedAt = 0;
  let intervention = !actions;
  let attemptedEarlyReport = false;
  let capturedDirectory = false;
  let initialBatchRootCount: number | undefined;
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const { facts, currentRuns, carriers, receipts, rootRequests, visible } =
      await captureObservedFacts();
    if (!currentRuns.length) {
      const rejected = window.query<{
        reason: string;
      }>(`SELECT json_extract(receipt_json,'$.reason') AS reason
        FROM command WHERE session_id='root' AND kind='run.start' AND status='rejected' ORDER BY rowid DESC LIMIT 1`)[0];
      if (rejected) throw Error(`ordinary run rejected: ${rejected.reason}`);
    }
    const current = JSON.stringify(facts);
    if (current !== lastDigest) report('observed', facts);
    lastDigest = current;
    const first = currentRuns[0];
    const activeChildren = carriers.filter((child) => active.includes(child.state));
    const ended = carriers.find((child) => child.state === 'succeeded');
    if (
      scenario === 'directory-progress' &&
      steps.interventionSent &&
      !capturedDirectory &&
      activeChildren.length &&
      directoryOutputs().length
    ) {
      const directory = await captureControl(
        controlTitle['directory-progress'],
        'hot',
        'directory-during-work',
      );
      if (directory) {
        capturedDirectory = true;
        checkDirectoryOutput(directory);
        steps.openedDirectoryWhileChildrenActive = children().some(({ state }) =>
          active.includes(state),
        );
      }
    }
    if (scenario === 'capacity' && !steps.observedFourRunningChildren) {
      const running = carriers.filter((child) => child.state === 'running');
      if (running.length >= 4) {
        steps.observedFourRunningChildren = true;
        await window.showWorkRow(running[0]!.id);
        await window.screenshot('parallel-child-work');
      }
    }
    if (scenario === 'mail-blocker-active') await observeBlockingMail();
    if (first && !first.is_active && currentRuns.length === 1 && activeChildren.length) {
      initialBatchRootCount ??= rootRequests;
      steps.idleWithUnsettledChildren = true;
      if (rootRequests !== initialBatchRootCount && !steps.interventionSent)
        steps.idleRootRequestIncreased = true;
      if (ended) steps.observedIdlePartialCompletion = true;
    }
    if (
      ['queue-stop', 'queue-stop-idle', 'guide-queued'].includes(scenario) &&
      carriers.some((row) => row.state === 'planned') &&
      carriers.filter((row) => row.state === 'running').length >= 3
    )
      steps.observedFullSlotsAndQueue = true;
    if (
      ['review', 'handoff', 'capacity'].includes(scenario) &&
      ended &&
      activeChildren.length &&
      !attemptedEarlyReport
    ) {
      attemptedEarlyReport = true;
      await window.input.fill('评审时想问一下是否需要单独通知门店。');
      const opened =
        scenario === 'capacity'
          ? await window.openWorkReport(ended.id).catch(() => false)
          : await openEarlyResult(ended).catch(() => false);
      steps.openedOriginalReportBeforeAllSettled =
        Boolean(opened) && children().some((child) => active.includes(child.state));
      steps.draftRetainedAfterEarlyReport =
        (await window.input.inputValue()) === '评审时想问一下是否需要单独通知门店。';
      if (opened) {
        await window.select('aside', '随手记');
        await window.select('root', configuration.rootTitle);
        steps.draftRetainedAfterSessionSwitch =
          (await window.input.inputValue()) === '评审时想问一下是否需要单独通知门店。';
        await window.screenshot('returned-to-original-session');
      }
    }
    if (!intervention && activeChildren.length && first) {
      const activeSupport = activeChildren.find((child) =>
        /客服|话术/u.test(`${child.title} ${child.intent_json}`),
      );
      if (
        (scenario === 'progress' || scenario === 'directory-progress') &&
        ended &&
        !first.is_active
      ) {
        await window.send(
          scenario === 'progress' ? nativePrompts.progress : nativePrompts.directoryProgress,
        );
        intervention = true;
      } else if (
        (scenario === 'interruption' && ended) ||
        (scenario === 'interruption-idle' && !first.is_active)
      ) {
        await window.send(
          configuration.requestDelegation
            ? `${nativePrompts.interruption} 这里也可以交给子 Agent 分头核对。`
            : nativePrompts.interruption,
        );
        intervention = true;
      } else if (
        (scenario === 'stop' ||
          (scenario === 'stop-idle' && !first.is_active) ||
          (scenario === 'stop-active' && first.is_active && activeSupport?.state === 'running')) &&
        activeSupport
      ) {
        steps.requestedStopCarrier = activeSupport.id;
        await window.send(nativePrompts.stop, Boolean(first.is_active));
        intervention = true;
      } else if (
        scenario === 'queue-stop' ||
        (scenario === 'queue-stop-idle' && !first.is_active)
      ) {
        const queued = activeChildren.filter((child) => child.state === 'planned');
        const target = queued[0];
        if (
          target &&
          queued.length >= 2 &&
          carriers.filter(({ state }) => state === 'running').length >= 3
        ) {
          steps.queuedSiblingAtStop = queued[1]!.id;
          steps.requestedQueueStopCarrier = target.id;
          await window.send(
            `「${target.title}」这部分先停一下，材料负责人会直接给我，其他检查继续。`,
            Boolean(first.is_active),
          );
          intervention = true;
        }
      } else if (
        (scenario === 'root-stop' ||
          (scenario === 'root-stop-batch' && activeChildren.length >= 4)) &&
        currentRuns.some((run) => run.is_active)
      ) {
        const stop = window.page.getByRole('button', { name: '停止任务', exact: true });
        if (await stop.isVisible()) {
          await stop.click();
          intervention = true;
        }
      } else if (scenario === 'guide') {
        await window.send(nativePrompts.guide, Boolean(first.is_active));
        intervention = true;
      } else if (scenario === 'guide-active-work' && configuration.newClientEvidence) {
        const child = activeChildren.find(
          ({ child_session_id, state }) =>
            state === 'running' &&
            models().some(
              ({ session_id, dispatched }) => session_id === child_session_id && dispatched,
            ),
        );
        if (child) {
          const run = models().find(
            ({ session_id, dispatched }) => session_id === child.child_session_id && dispatched,
          );
          assert(run);
          const { path, content } = configuration.newClientEvidence;
          writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
          steps.requestedActiveGuidanceCarrier = child.id;
          steps.originalGuidedModel = run.id;
          steps.originalGuidedChildRun = run.run_id;
          await window.screenshot('before-guidance-submitted');
          await window.send(nativePrompts.guideActiveWork, Boolean(first.is_active));
          intervention = true;
        }
      } else if (scenario === 'guide-queued' && !first.is_active) {
        const queued = activeChildren.find(({ state }) => state === 'planned');
        if (queued) {
          steps.requestedQueuedGuidanceCarrier = queued.id;
          await window.send(
            `「${queued.title}」这部分也请确认华南试点门店，北区先不用展开。其他安排不变。`,
          );
          intervention = true;
        }
      }
      if (intervention) {
        steps.interventionSent = true;
        report('user-intervention', { rootTurn: first.id, scenario });
        lastDigest = '';
      }
    }
    if (
      scenario === 'guide-active-work' &&
      steps.interventionSent &&
      !steps.attemptedActiveGuidanceRead &&
      activeChildren.some(({ id }) => id === steps.requestedActiveGuidanceCarrier)
    ) {
      const delivered = appliedGuidance().find(
        ({ carrierId }) => carrierId === steps.requestedActiveGuidanceCarrier,
      );
      if (delivered) {
        steps.attemptedActiveGuidanceRead = true;
        const row = await window.showWorkRow(delivered.carrierId);
        await row.click();
        const direction = childInput(delivered.messageId);
        steps.openedGuidedWorkWhileActive =
          Boolean(
            await until(async () => {
              if (!(await direction.isVisible())) return undefined;
              return /3\.8/u.test(await direction.innerText()) || undefined;
            }, 2_500),
          ) &&
          children().some(({ id, state }) => id === delivered.carrierId && state === 'running');
        if (steps.openedGuidedWorkWhileActive) await direction.scrollIntoViewIfNeeded();
        await window.screenshot('work-during-guidance');
      }
    }
    const latestUser = window.query<{ amount: number }>(
      "SELECT COUNT(*) AS amount FROM message WHERE session_id='root' AND role='user'",
    )[0]!.amount;
    const settled =
      !!first &&
      currentRuns.every((run) => !run.is_active) &&
      !activeChildren.length &&
      !receipts.some((receipt) => receipt.state === 'accepted') &&
      (!steps.interventionSent || latestUser > 1 || scenario.startsWith('root-stop'));
    if (settled) {
      qualifiedAt ||= Date.now();
      if (Date.now() - qualifiedAt > 2_000) return { currentRuns, carriers, receipts, visible };
    } else qualifiedAt = 0;
    await pause(140);
  }
  return undefined;
}

let last: Awaited<ReturnType<typeof observe>>;
let failure: string | undefined;
try {
  await window.launch();
  await window.select('root', configuration.rootTitle);
  await window.selectLuna();
  report('submitted', { message, model: 'gpt-6-luna', effort: 'medium' });
  await window.send(message);
  last = await observe(360_000, true);
  steps.reachedSettlement = Boolean(last);
  if (!last) {
    await window.screenshot('before-shutdown-timeout');
    throw Error('the ordinary desktop scenario did not reach settlement');
  }
  if (
    scenario === 'follow' &&
    last?.carriers.some((row) => row.state === 'succeeded') &&
    configuration.newClientEvidence
  ) {
    const { path, content } = configuration.newClientEvidence;
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
    await window.send(nativePrompts.follow);
    report('follow-up-submitted');
    await until(() => (runs().some((run) => run.is_active) ? true : undefined), 8_000);
    const after = await observe(240_000, false);
    steps.sameChildNewCarrier = !!after?.carriers.some((peer) =>
      last?.carriers.some(
        (prior) => prior.child_session_id === peer.child_session_id && prior.id !== peer.id,
      ),
    );
    last = after ?? last;
  }
  if (window.page) await window.screenshot('settled');
  if (scenario === 'capacity' || scenario === 'guide-active-work') {
    assert(last, 'ordinary desktop scenario settled');
    assert(last.carriers.length > 0);
    for (const child of last.carriers) {
      assert.equal(child.state, 'succeeded', child.title);
      assert.equal(
        last.receipts.filter(
          ({ source, received, state }) => source === child.id && received && state === 'applied',
        ).length,
        1,
        `the main Agent accepted exactly one report from ${child.title}`,
      );
    }
    if (scenario === 'capacity') {
      const dispatches = dispatchedChildren();
      const firstFinish = Math.min(
        ...dispatches.map(({ finishCursor }) => finishCursor ?? Infinity),
      );
      const dispatchedBeforeFirstResult = dispatches.filter(
        ({ firstModelCursor }) => firstModelCursor !== null && firstModelCursor < firstFinish,
      );
      report('parallel-child-dispatches', { dispatches, firstFinish, dispatchedBeforeFirstResult });
      assert.equal(new Set(dispatches.map(({ childSession }) => childSession)).size, 5);
      assert(
        dispatchedBeforeFirstResult.length >= 4,
        'at least four real child Model requests began before any child finished',
      );
      steps.dispatchedBeforeFirstResult = dispatchedBeforeFirstResult.length;
    } else {
      assert.equal(last.carriers.length, 1);
      const guide = appliedGuidance();
      assert.equal(guide.length, 1, 'exactly one running-child work instruction was applied');
      const [delivered] = guide;
      assert.equal(delivered!.carrierId, steps.requestedActiveGuidanceCarrier);
      assert.equal(delivered!.childRun, steps.originalGuidedChildRun);
      assert.equal(delivered!.state, 'applied');
      assert.equal(delivered!.outcome, 'input_applied');
      assert.equal(delivered!.mode, 'steer');
      assert.equal(delivered!.persistedBody, delivered!.commandBody);
      assert.equal(JSON.parse(delivered!.commandBody).content, delivered!.instruction);
      assert.match(delivered!.instruction, /3\.8/u);
      assert.equal(
        new Set(
          models()
            .filter(({ session_id }) => session_id === delivered!.childSession)
            .map(({ run_id }) => run_id),
        ).size,
        1,
      );
      report('same-child-run-guidance', delivered);
    }

    const modelIds = () =>
      models()
        .filter(({ dispatched }) => dispatched)
        .map(({ id }) => id);
    const readReports = async (phase: 'hot' | 'cold') => {
      const opened = [];
      const guidance = scenario === 'guide-active-work' ? appliedGuidance() : [];
      await window.input.fill('汇总前再看一眼原材料。');
      for (const [index, child] of last!.carriers.entries()) {
        opened.push(await window.openWorkReport(child.id));
        assert.equal(await window.page.locator('article[data-agent-result-source]').count(), 0);
        const delivered: ReturnType<typeof appliedGuidance>[number] | undefined = guidance.find(
          ({ carrierId }) => child.id === carrierId,
        );
        if (delivered) {
          const original: { id: string }[] = window.query<{ id: string }>(
            `SELECT m.id FROM message m JOIN run r ON r.id=m.run_id WHERE m.run_id=? AND m.role='user'
              AND json_extract(m.source_json,'$.sourceIds[0]')=r.origin_command_id`,
            delivered.childRun,
          );
          assert.equal(original.length, 1);
          const supplement = childInput(delivered.messageId);
          const collapsed = childDetail().locator(
            'button.agent-turn-summary[aria-expanded="false"]',
          );
          while (!(await supplement.isVisible()) && (await collapsed.first().isVisible())) {
            await collapsed.first().click();
          }
          await supplement.waitFor();
          assert.equal(await supplement.count(), 1);
          assert.match(await supplement.innerText(), /3\.8/u);
          const inputs = await childDetail()
            .locator('article.message.user[data-message-id]')
            .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-message-id')));
          assert(inputs.indexOf(original[0]!.id) >= 0);
          assert(inputs.indexOf(original[0]!.id) < inputs.indexOf(delivered.messageId));
          assert.equal(
            await childDetail().getByRole('region', { name: '任务指令', exact: true }).count(),
            0,
          );
          assert.doesNotMatch(await childDetail().innerText(), /"carrierExecutionId"/u);
          await supplement.scrollIntoViewIfNeeded();
          await window.screenshot(`${phase}-guidance-in-transcript`);
          report('original-work-instruction-visible', { phase, inputs });
          assert.equal(
            await window.page.getByRole('button', { name: '查看详情', exact: true }).count(),
            0,
          );
        }
        await window.screenshot(`${phase}-original-work-${index + 1}`);
        await dismissDetails();
      }
      return opened;
    };
    const before = modelIds();
    const hot = await readReports('hot');
    await window.close();
    await window.launch();
    await window.select('root', configuration.rootTitle);
    const cold = await readReports('cold');
    assert.deepEqual(cold, hot);
    assert.deepEqual(modelIds(), before, 'opening reports and cold reopen did not invoke a Model');
    steps.coldSameModelIdentities = true;
    report('exact-work-reports-hot-and-cold', { hot, cold });
  }
  const control = controlTitle[scenario as keyof typeof controlTitle];
  if (control && last) {
    const opened = await captureControl(control, 'hot');
    steps.controlRowObserved = Boolean(opened);
    if (scenario === 'directory-progress') checkDirectoryOutput(opened);
    if (opened) {
      const directory =
        scenario === 'stop-active'
          ? await captureControl(controlTitle['directory-progress'], 'hot', 'directory')
          : undefined;
      if (scenario === 'stop-active') steps.directoryRowObserved = Boolean(directory);
      const before = models()
        .filter(({ dispatched }) => dispatched)
        .map(({ id }) => id);
      await window.close();
      await window.launch();
      await window.select('root', configuration.rootTitle);
      const cold = await captureControl(control, 'cold');
      if (directory) {
        const coldDirectory = await captureControl(
          controlTitle['directory-progress'],
          'cold',
          'directory',
        );
        steps.coldDirectoryMatches = JSON.stringify(directory) === JSON.stringify(coldDirectory);
      }
      const after = models()
        .filter(({ dispatched }) => dispatched)
        .map(({ id }) => id);
      steps.coldControlMatches = JSON.stringify(opened) === JSON.stringify(cold);
      steps.coldProviderIncrease = after.length - before.length;
      steps.coldSameModelIdentities = JSON.stringify(before) === JSON.stringify(after);
    }
  }
  if (['review', 'handoff'].includes(scenario) && last) {
    const count = models().filter(({ dispatched }) => dispatched).length;
    const hotTitles = (await headings()).map(({ title }) => title);
    await window.close();
    await window.launch();
    await window.select('root', configuration.rootTitle);
    const coldReady = await until(
      async () =>
        (await window.page.getByText(message, { exact: true }).first().isVisible()) &&
        JSON.stringify((await headings()).map(({ title }) => title)) === JSON.stringify(hotTitles)
          ? true
          : undefined,
      12_000,
    );
    steps.coldProviderIncrease = models().filter(({ dispatched }) => dispatched).length - count;
    steps.coldReceiptTitlesMatch = Boolean(coldReady);
    if (coldReady && hotTitles.length)
      await window.page
        .locator('article[data-agent-result-source]')
        .first()
        .scrollIntoViewIfNeeded();
    await window.screenshot('cold-reopen');
  }
} catch (error) {
  failure = error instanceof Error ? error.message.split('\n')[0] : 'unknown_error';
  await window.screenshot('failure').catch(() => {});
} finally {
  await window.close().catch(() => {
    steps.cleanExit = false;
  });
  if (scenario === 'capacity' || scenario === 'guide-active-work') {
    steps.separateResultRows = window.receiptFrames.length;
    steps.duplicateOrQueuedWorkRows = window.workRowFrames.filter(
      ({ rows }) =>
        new Set(rows.map(({ id }) => id)).size !== rows.length ||
        rows.some(({ status }) => /排队中|已排队|等待开始|未启动/u.test(status)),
    ).length;
    steps.peakVisibleWorkingRows = Math.max(
      0,
      ...window.workRowFrames.map(
        ({ rows }) => rows.filter(({ status }) => status === '工作中').length,
      ),
    );
    if (steps.separateResultRows || steps.duplicateOrQueuedWorkRows)
      failure ??= 'independent receipt rows or duplicate/queued child work rows appeared';
  }
  const executions = models().filter(({ dispatched }) => dispatched);
  const finalMessages = window.query(`SELECT m.run_id, json_extract(p.json,'$.content') AS content
    FROM message m JOIN message_part p ON p.message_id=m.id
    WHERE m.session_id='root' AND m.role='assistant' AND length(json_extract(p.json,'$.content'))>0
    ORDER BY m.seq,p.ordinal`);
  const toolFacts = window.query(`SELECT e.id, e.session_id, e.run_id, e.adapter_id, e.state,
    e.dispatched,json_extract(e.result_json,'$.details.code') AS error FROM execution e
    WHERE e.kind='tool' ORDER BY e.rowid`);
  const finance = configuration.finance;
  const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const financeOutput =
    finance && existsSync(finance.output) && realpathSync(finance.output) === finance.output
      ? { content: readFileSync(finance.output, 'utf8'), sha256: digest(finance.output) }
      : undefined;
  const inputsUnchanged =
    finance &&
    Object.entries(finance.originalHashes).every(
      ([path, hash]) => existsSync(path) && realpathSync(path) === path && digest(path) === hash,
    );
  report('recorded', {
    failure,
    steps,
    actualRequests: executions.length,
    childDispatches: children().length,
    continuations: runs().filter((row) => row.origin_command_id.startsWith('report-')).length,
  });
  writeFileSync(
    join(evidence, 'report.json'),
    JSON.stringify(
      {
        candidate: configuration.candidate.digest,
        scenario,
        requestDelegation: configuration.requestDelegation ?? false,
        steps,
        failure,
        executions,
        toolFacts,
        ...(['capacity', 'directory-progress'].includes(scenario)
          ? { childSettlementOrder: childSettlementOrder() }
          : {}),
        ...(scenario === 'guide-active-work' ? { guidance: appliedGuidance()[0] } : {}),
        ...(scenario === 'mail-blocker-active' ? { blockingMail: blockingMail() } : {}),
        finalMessages,
        finance: finance && { output: financeOutput, inputsUnchanged },
        outcomes: last,
        pageErrors: window.errors,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  if (
    failure ||
    !executions.length ||
    !steps.reachedSettlement ||
    steps.cleanExit === false ||
    (controlTitle[scenario as keyof typeof controlTitle] &&
      !(scenario === 'directory-progress' && steps.directoryToolInvocations === 0) &&
      (!steps.controlRowObserved || !steps.coldControlMatches || !steps.coldSameModelIdentities))
  )
    process.exitCode = 1;
}
