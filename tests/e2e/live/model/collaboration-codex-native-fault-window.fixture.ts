import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CodexCollaborationWindow,
  type NativeCodexCandidate,
  until,
} from './collaboration-codex-native-window.fixture';

type Carrier = {
  id: string;
  child_session_id: string;
  title: string;
  state: string;
  child_run_id: string | null;
  child_run_status: string | null;
  parent_run_id: string;
};
type Wire = {
  model: string;
  effort: string;
  tools: string[];
  rootRequest: boolean;
  upstreamStatus?: number;
  transportClosed?: boolean;
  parentCompletedAtClose?: boolean;
  directChild?: {
    model_id: string;
    run_id: string;
    parent_run_id: string;
    carrier_id: string;
    child_session_id: string;
  };
};
type Receipt = { execution_id: string; receiving_run: string; state: string; source_id: string };
const configuration = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as {
  repository: string;
  candidate: NativeCodexCandidate;
  evidence: string;
  home: string;
  database: string;
  storeId: string;
  codexHome: string;
  transportEntry: string;
  originalDigest: string;
  prompt: string;
  afterParent: boolean;
};
const window = new CodexCollaborationWindow(configuration);
const reportPath = join(configuration.evidence, 'report.json');
const events: { at: number; phase: string; facts: unknown }[] = [];
function checkpoint(phase: string, facts: unknown) {
  window.phase = phase;
  events.push({ at: Date.now(), phase, facts });
  console.log(JSON.stringify({ phase, facts }));
  writeFileSync(join(configuration.evidence, 'timeline.json'), JSON.stringify(events, null, 2), {
    mode: 0o600,
  });
}
function transport(): { fault?: NonNullable<Wire['directChild']>; attempts: Wire[] } {
  try {
    return JSON.parse(readFileSync(configuration.transportEntry, 'utf8'));
  } catch {
    return { attempts: [] };
  }
}
const carriers = () =>
  window.query<Carrier>(`SELECT e.id,e.child_session_id,s.title,e.state,
    origin.run_id parent_run_id,r.id child_run_id,r.status child_run_status
  FROM execution e
  JOIN execution origin ON origin.id=e.parent_execution_id AND origin.session_id='root'
  JOIN session s ON s.id=e.child_session_id AND s.parent_id='root'
  LEFT JOIN run r ON r.session_id=s.id AND r.origin_command_id='child-start-'||e.id
  WHERE e.session_id='root' AND e.kind='job' ORDER BY e.rowid`);
const receipts = () =>
  window.query<Receipt>(`SELECT
    json_extract(request_json,'$.executionId') execution_id,
    json_extract(request_json,'$.targetRunId') receiving_run,
    status state, json_extract(receipt_json,'$.sourceId') source_id
  FROM command WHERE session_id='root' AND kind='job_result.consume' ORDER BY seq`);
const rootRuns = () =>
  window.query<{ id: string; status: string; is_active: number; origin_command_id: string }>(
    "SELECT id,status,is_active,origin_command_id FROM run WHERE session_id='root' ORDER BY rowid",
  );
const toolFacts = () =>
  window.query(`SELECT session_id,run_id,adapter_id definition_id,state
  FROM execution WHERE kind='tool' ORDER BY rowid`);
const nestedProposals = () =>
  window.query(`SELECT model.id,model.session_id,model.run_id
    FROM execution model
    JOIN session child ON child.id=model.session_id AND child.parent_id='root'
    JOIN json_each(COALESCE(json_extract(model.result_json,'$.modelToolCalls'),
      json_extract(model.result_json,'$.toolCalls'),'[]')) call
    WHERE model.kind='model' AND json_extract(call.value,'$.name')='spawn_agent'
    ORDER BY model.rowid`);
const rootFinished = () => window.page.locator('article[data-final-reply="true"]').count();
const resultGroups = () => window.page.locator('article[data-agent-result-group]');
const modelFacts = () =>
  window.query(`SELECT id,session_id,run_id,dispatched,state,
    json_extract(result_json,'$.code') code,
    json_extract(model_snapshot_json,'$.adapter.provider.family') provider,
    json_extract(model_snapshot_json,'$.adapter.provider.modelId') model,
    json_extract(model_snapshot_json,'$.adapter.settings.reasoningEffort') effort
  FROM execution WHERE kind='model' AND run_id IS NOT NULL ORDER BY rowid`);

let failure: string | undefined;
let cleanExit = true;
let reachedSettlement = false;
const opened: {
  carrierId: string;
  label: string | null;
  exactTab: boolean;
  originalContentLoaded: boolean;
}[] = [];
let receiptFirstFrame: {
  source: string | null;
  title: string | null;
  expanded: string | null;
}[] = [];
try {
  await window.launch();
  await window.select('root', '退款上线评审');
  checkpoint('window-ready', {});
  await window.selectLuna();
  await window.send(configuration.prompt);
  checkpoint('natural-prompt-submitted', {
    prompt: configuration.prompt,
    model: 'gpt-6-luna',
    effort: 'medium',
    afterParent: configuration.afterParent,
  });
  let last = '';
  let settledAt: number | undefined;
  reachedSettlement = Boolean(
    await until(async () => {
      const wire = transport();
      const observed = {
        carriers: carriers(),
        rootRuns: rootRuns(),
        acceptedResults: receipts(),
        target: wire.fault,
        faultAttempts: wire.attempts.filter(({ transportClosed }) => transportClosed).length,
      };
      const digest = JSON.stringify(observed);
      if (digest !== last) checkpoint('observed', observed);
      last = digest;
      if (!receiptFirstFrame.length && (await resultGroups().count())) {
        receiptFirstFrame = await resultGroups().evaluateAll((groups: Element[]) =>
          groups.map((group) => ({
            source: group.getAttribute('data-agent-result-source'),
            title: group.getAttribute('aria-label'),
            expanded: group.querySelector(':scope > button')?.getAttribute('aria-expanded') ?? null,
          })),
        );
        await window.screenshot('first-result-group');
      }
      const activeCarrier = observed.carriers.some(({ state }) =>
        ['planned', 'dispatching', 'running'].includes(state),
      );
      if (
        observed.rootRuns.length &&
        observed.rootRuns.every(({ is_active }) => !is_active) &&
        !activeCarrier &&
        (await rootFinished())
      ) {
        settledAt ??= Date.now();
        if (Date.now() - settledAt >= 1500) return true;
      } else settledAt = undefined;
      return undefined;
    }, 300_000),
  );
  await window.screenshot('settled');
  const wire = transport();
  const target = carriers().find(({ id }) => id === wire.fault?.carrier_id);
  if (target && (await resultGroups().count()) === 1) {
    const group = resultGroups().first();
    const toggle = group.locator(':scope > button');
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    const received = receipts().filter(({ state }) => state === 'applied');
    const receivingRun = received.find(
      ({ execution_id }) => execution_id === target.id,
    )?.receiving_run;
    const successfulSibling = carriers().find(
      (peer) =>
        peer.parent_run_id === target.parent_run_id &&
        peer.state === 'succeeded' &&
        received.some(
          ({ execution_id, receiving_run }) =>
            execution_id === peer.id && receiving_run === receivingRun,
        ),
    );
    for (const child of [target, successfulSibling]) {
      if (!child) continue;
      const row = group.getByRole('button', {
        name: `查看子 Agent 详情：${child.title}`,
        exact: true,
      });
      if ((await row.count()) !== 1) continue;
      const label = await row.getAttribute('aria-description');
      await row.click();
      const tab = await until(async () => {
        for (const entry of await window.page.getByRole('tab').all()) {
          const id = await entry.getAttribute('id');
          if (id?.includes(child.id) && id.includes(child.child_session_id)) return id;
        }
        return undefined;
      }, 6000);
      let originalContentLoaded = false;
      if (tab) {
        const detail = window.page.locator(
          '.native-child-detail .conversation-viewport[aria-busy="false"]',
        );
        const message = detail.locator(
          child.state === 'succeeded'
            ? 'article[data-final-reply="true"]'
            : 'article[data-message-id]',
        );
        originalContentLoaded = Boolean(
          await until(async () => ((await message.count()) > 0 ? true : undefined), 10_000),
        );
        await window.screenshot(`opened-${child.state}`);
        const close = window.page.getByRole('button', {
          name: `关闭标签页：${child.title}`,
          exact: true,
        });
        if ((await close.count()) === 1) await close.click();
      }
      opened.push({ carrierId: child.id, label, exactTab: !!tab, originalContentLoaded });
    }
  }
} catch (error) {
  failure = error instanceof Error ? error.message.split('\n')[0] : 'unknown_error';
  checkpoint('error', { failure });
  await window.screenshot('error').catch(() => {});
} finally {
  await window.close().catch(() => {
    cleanExit = false;
  });
  const wire = transport();
  const outcome = carriers();
  const sources = receipts();
  const target = outcome.find(({ id }) => id === wire.fault?.carrier_id);
  const targetAttempts = wire.attempts.filter(
    ({ directChild }) => directChild?.carrier_id === target?.id,
  );
  const consumedTarget = sources.find(
    (row) => row.execution_id === target?.id && row.state === 'applied',
  );
  const linkedSiblings = outcome.filter(
    (peer) => peer.parent_run_id === target?.parent_run_id && peer.state === 'succeeded',
  );
  const sameRunSources = sources.filter(
    ({ state, receiving_run }) =>
      state === 'applied' && receiving_run === consumedTarget?.receiving_run,
  );
  const consumedSibling = sameRunSources.find(({ execution_id }) =>
    linkedSiblings.some(({ id }) => id === execution_id),
  );
  const firstReceiptSource = receiptFirstFrame[0]?.source;
  const receiptHistory = window.receiptFrames.filter(({ source }) => source === firstReceiptSource);
  const receiptMembers = outcome.filter(({ id }) =>
    sameRunSources.some(({ execution_id }) => execution_id === id),
  );
  const runs = rootRuns();
  const childRequests = wire.attempts.filter(
    ({ directChild, upstreamStatus }) => directChild && upstreamStatus === 200,
  );
  const checks = {
    verifiedTargetRequest: targetAttempts.some(
      (attempt) => attempt.upstreamStatus === 200 && attempt.transportClosed,
    ),
    terminalChildAndCarrierFailed:
      target?.state === 'failed' && target.child_run_status === 'failed',
    linkedSiblingSucceeded: linkedSiblings.length > 0,
    bothResultsConsumedInSameRun: Boolean(consumedTarget?.receiving_run && consumedSibling),
    firstFaultAfterParentCompleted: targetAttempts.some(
      (attempt) => attempt.upstreamStatus === 200 && attempt.parentCompletedAtClose,
    ),
    receivedInContinuation:
      !!consumedTarget?.receiving_run &&
      consumedTarget.receiving_run !== target?.parent_run_id &&
      runs.some(({ id, status }) => id === consumedTarget.receiving_run && status === 'completed'),
    exactlyOneVisibleResultGroup:
      receiptFirstFrame.length === 1 &&
      receiptFirstFrame[0]?.expanded === 'false' &&
      new Set(window.receiptFrames.map(({ source }) => source)).size === 1,
    firstFrameContainsEveryAcceptedChild:
      receiptMembers.length > 1 &&
      !!receiptHistory[0] &&
      receiptMembers.every(({ title }) => receiptHistory[0]?.title.includes(title)),
    exactResultNavigation:
      opened.length === 2 &&
      opened.every(({ exactTab, originalContentLoaded }) => exactTab && originalContentLoaded),
    failureLabelOnExactResult:
      opened.find(({ carrierId }) => carrierId === target?.id)?.label === '失败',
    realChildCatalogues: childRequests.length,
    childCatalogueOmitsCreation:
      childRequests.length > 0 &&
      childRequests.every(({ tools }) => !tools.includes('spawn_agent')),
    parentCatalogueIncludesCreation: wire.attempts.some(
      ({ tools, rootRequest, upstreamStatus }) =>
        rootRequest && upstreamStatus === 200 && tools.includes('spawn_agent'),
    ),
    actualNestedOperations: toolFacts().filter(
      (tool) => tool.session_id !== 'root' && tool.definition_id === 'task.spawn',
    ).length,
    actualNestedProposals: nestedProposals().length,
  };
  const result = {
    originalDigest: configuration.originalDigest,
    isolatedDigest: configuration.candidate.digest,
    reachedSettlement,
    cleanExit,
    failure,
    checks,
    outcome,
    sources,
    opened,
    receiptFirstFrame,
    receiptTimeline: window.receiptFrames,
    rootRuns: runs,
    modelFacts: modelFacts(),
    toolFacts: toolFacts(),
    pageErrors: window.errors,
  };
  writeFileSync(reportPath, JSON.stringify(result, null, 2), { mode: 0o600 });
  checkpoint('recorded', { reachedSettlement, cleanExit, failure, checks });
  if (
    failure ||
    !cleanExit ||
    !reachedSettlement ||
    !checks.verifiedTargetRequest ||
    !checks.terminalChildAndCarrierFailed ||
    !checks.linkedSiblingSucceeded ||
    !checks.bothResultsConsumedInSameRun ||
    (configuration.afterParent &&
      (!checks.firstFaultAfterParentCompleted ||
        !checks.receivedInContinuation ||
        !checks.exactlyOneVisibleResultGroup ||
        !checks.firstFrameContainsEveryAcceptedChild ||
        !checks.exactResultNavigation ||
        !checks.failureLabelOnExactResult))
  )
    process.exitCode = 1;
}
