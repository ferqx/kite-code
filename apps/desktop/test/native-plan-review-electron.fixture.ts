import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Interaction, InteractionAttachment, Json } from '@kite-ai/client';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeDraft, NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';

import { promptText } from './prompt-editor-text.fixture';

type ReviewPolicy = {
  review: {
    reference: InteractionAttachment['reference'];
    hash: string;
    planRecordRevision: string;
    originStoreId: string;
    executionId: string;
  };
};
export type PlanRequest = {
  planId: string;
  version: string;
  digest: string;
  policy?: ReviewPolicy;
};
export type ApprovalRequest = {
  definitionId: string;
  definitionVersion: string;
  approvalRequestDigest: string;
  policy?: ReviewPolicy;
};
type RecordedInteraction<Request> = Pick<Interaction, 'id' | 'executionId'> & {
  runId: string;
  sessionId: string;
  request: Request;
  commandId: string;
};
export type PlanReviewReport = {
  cards: (Omit<RecordedInteraction<PlanRequest>, 'commandId'> & {
    commandId?: string;
    decision?: string;
    version: string;
  })[];
  runs: {
    sessionId: string;
    id: string;
    status: 'completed' | 'failed' | 'cancelled';
    commandId: string;
  }[];
  management: (RecordedInteraction<ApprovalRequest> & {
    definitionId: string;
    completeHash?: string;
  })[];
  planningExecutions: NonNullable<NativeState['selection']>['executions'][number][];
  filesApprovals: RecordedInteraction<Interaction['request']>[];
};
function jsonObject(value: Json): Record<string, Json> {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, Json>;
}
function planRequest(card: Interaction): PlanRequest {
  const request = jsonObject(card.request);
  assert.equal(typeof request.version, 'string');
  assert.equal(typeof request.digest, 'string');
  return request as PlanRequest;
}

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

type MainDraftEvent = {
  type: string;
  target: string;
  text: string;
  value?: string;
  disabled?: boolean;
  trusted: boolean;
  focused: boolean;
  draft: string | null;
  history: string;
  time: number;
};
type MainDraftProbe = {
  sessionId: string;
  expected: string;
  beforeSave?: { sessionId: string; history: string; enabled: boolean; value: string };
  lastRead?: NativeDraft | null;
  lastReadError?: string;
};
type DiagnosticWindow = typeof window & {
  planMainEvents: MainDraftEvent[];
  planMainProbe?: MainDraftProbe;
};

const [candidate, home, control, storeId, evidenceDirectory, runtime, serviceEntry] =
  process.argv.slice(2) as [string, string, string, string, string, string, string];
const startedAt = performance.now();
let currentStage = 'launch';
const stage = (name: string, facts: Record<string, unknown> = {}) => {
  currentStage = name;
  console.log(
    JSON.stringify({ stage: name, elapsedMs: Math.round(performance.now() - startedAt), ...facts }),
  );
};
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
let childPid: number | undefined;
let observationTimer: ReturnType<typeof setInterval> | undefined;
let observation: Promise<void> | undefined;
const frames: {
  file: string;
  stage: string;
  elapsedMs: number;
  visible: string;
  scroll: { top: number; height: number; viewport: number }[];
}[] = [];
const cards: PlanReviewReport['cards'] = [],
  runs: PlanReviewReport['runs'] = [],
  management: PlanReviewReport['management'] = [],
  planningExecutions: import('@kite-ai/client').Execution[] = [],
  filesApprovals: PlanReviewReport['filesApprovals'] = [];
try {
  app = await _electron.launch({
    executablePath: runtime,
    args: [join(candidate, 'app'), `--user-data-dir=${join(home, 'electron-data')}`],
    cwd: home,
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...loopbackModelEnvironment(new URL(control)),
    },
    timeout: 10000,
  });
  const page = await nativeRootPage(app, 10000);
  mkdirSync(evidenceDirectory, { recursive: true });
  observationTimer = setInterval(() => {
    if (observation) return;
    observation = (async () => {
      const file = `${String(frames.length).padStart(4, '0')}.png`;
      const snapshot = await page.evaluate(() => ({
        visible: document.body.innerText.slice(-12000),
        scroll: [...document.querySelectorAll<HTMLElement>('*')]
          .filter(
            (element) =>
              element.scrollHeight > element.clientHeight + 1 &&
              element.clientHeight > 100 &&
              ['auto', 'scroll'].includes(getComputedStyle(element).overflowY),
          )
          .map((element) => ({
            top: element.scrollTop,
            height: element.scrollHeight,
            viewport: element.clientHeight,
          })),
      }));
      await page.screenshot({ path: join(evidenceDirectory, file) });
      frames.push({
        file,
        stage: currentStage,
        elapsedMs: Math.round(performance.now() - startedAt),
        ...snapshot,
      });
    })()
      .catch((error) => console.error('plan_observation_failure', String(error)))
      .finally(() => {
        observation = undefined;
      });
  }, 180);
  stage('window_ready', { electronPid: app.process().pid });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => console.error('plan_renderer_error', error.message));
  await page.evaluate(() => {
    const target = window as DiagnosticWindow;
    target.planMainEvents = [];
    for (const type of ['input', 'change', 'click', 'submit'])
      document.addEventListener(
        type,
        (event) => {
          const element = event.target as HTMLElement;
          const form = element.closest('form');
          if (!form?.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]')) return;
          target.planMainEvents.push({
            type: event.type,
            target: element.tagName,
            text: (element.textContent ?? '').slice(0, 160),
            ...('value' in element ? { value: String(element.value) } : {}),
            ...('disabled' in element ? { disabled: Boolean(element.disabled) } : {}),
            trusted: event.isTrusted,
            focused: document.hasFocus(),
            draft: form.querySelector('textarea')?.value ?? null,
            history:
              Array.from(document.querySelectorAll('[role="status"]'))
                .map((value) => value.textContent ?? '')
                .find((value) => value.startsWith('历史')) ?? '',
            time: performance.now(),
          });
          if (target.planMainEvents.length > 16) target.planMainEvents.shift();
        },
        true,
      );
  });
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  async function select(id: string) {
    const current = await selectNativeFixtureSession(page, `Plan ${id.toUpperCase()}`, id);
    assert.equal(current.selection!.storeId, storeId);
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
  }
  async function until<T>(
    read: () => Promise<T>,
    test: (value: T) => boolean,
    message: string,
  ): Promise<T> {
    const deadline = Date.now() + 15000;
    for (;;) {
      const value = await read();
      if (test(value)) return value;
      assert.ok(Date.now() < deadline, message);
      await page.waitForTimeout(20);
    }
  }
  async function readResult(execution: import('@kite-ai/client').Execution) {
    assert.ok(execution.resultRevision);
    const resultRevision = execution.resultRevision;
    const reply = await until(
      async () => {
        const current = await state();
        const selection = current.selection;
        assert.ok(selection?.session.id === execution.sessionId);
        assert.equal(selection.storeId, execution.originStoreId);
        if (selection.viewSelection === undefined || current.historyEpoch === undefined)
          return undefined;
        try {
          return await page.evaluate((request) => window.kiteNative!.request(request), {
            method: 'execution.result' as const,
            generation: current.generation,
            viewSelection: selection.viewSelection,
            historyEpoch: current.historyEpoch,
            executionId: execution.id,
            resultRevision,
          });
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes('native_selection_changed'))
            throw error;
          return undefined;
        }
      },
      (value) => value !== undefined,
      `original execution result not readable: ${execution.id}`,
    );
    assert.ok(reply && 'kind' in reply && reply.kind === 'execution.result' && 'result' in reply);
    return reply.result as typeof execution.result;
  }
  await select('a');
  assert.equal((await state()).selection?.storeId, storeId);
  const children = nativeServicePids(app.process().pid!, runtime, serviceEntry);
  assert.equal(children.length, 1);
  childPid = children[0];
  stage('owned_service_pid', { childPid });
  // Only observe outgoing original HTTP answers; preserve all responses and authority.
  await app.evaluate(() => {
    const target = globalThis as typeof globalThis & { planPosts: number };
    target.planPosts = 0;
    const original = target.fetch;
    target.fetch = Object.assign(
      (...args: Parameters<typeof original>) => {
        if (
          args[1]?.method === 'POST' &&
          /\/interactions\/[^/]+\/answer$/.test(new URL(String(args[0])).pathname)
        )
          target.planPosts++;
        return original(...args);
      },
      { preconnect: original.preconnect },
    );
  });
  const posts = () =>
    app!.evaluate(() => (globalThis as typeof globalThis & { planPosts: number }).planPosts);
  const metadata = (await (await fetch(`${control}/metadata`)).json()) as {
    feedback: string;
    bodyText: string;
  };
  async function establishAutoMode(sessionId: string, requireNewMutation = false) {
    const panel = page.getByRole('region', { name: '权限与工作区信任', exact: true });
    const exactScope = (value: NativeState) => {
      const selection = value.selection;
      const facts = selection?.permissions;
      return (
        selection?.storeId === storeId &&
        selection.session.id === sessionId &&
        !selection.viewLoading &&
        !selection.permissionUnavailable &&
        facts?.mode.sessionId === sessionId &&
        facts.mode.scopeSessionId === sessionId &&
        facts.trust.workspaceId === 'w' &&
        facts.trust.trusted &&
        !value.permissionSubmissions.some((entry) =>
          ['saved', 'submitting', 'unknown'].includes(entry.phase),
        )
      );
    };
    const before = await until(state, exactScope, 'exact selected permission scope not ready');
    const facts = before.selection!.permissions!;
    const scopeText = (value: NativeState) => {
      const mode = value.selection!.permissions!.mode;
      return `会话：${sessionId}；权限范围：${sessionId}；版本：${mode.revision} / ${mode.defaultRevision}`;
    };
    await panel.getByText(scopeText(before), { exact: true }).waitFor();
    const beforeIds = new Set(before.permissionSubmissions.map((entry) => entry.intent.commandId));
    if (!requireNewMutation && facts.mode.mode === 'auto') {
      const unchanged = await state();
      assert.ok(exactScope(unchanged));
      assert.equal(unchanged.selection!.permissions!.mode.mode, 'auto');
      assert.equal(unchanged.selection!.permissions!.mode.revision, facts.mode.revision);
      assert.equal(unchanged.selection!.permissions!.mode.defaultMode, 'auto');
      assert.deepEqual(
        unchanged.permissionSubmissions.map((entry) => entry.intent.commandId),
        before.permissionSubmissions.map((entry) => entry.intent.commandId),
      );
      stage('permission_auto_already_applied_no_new_mutation', {
        sessionId,
        scopeSessionId: facts.mode.scopeSessionId,
        revision: facts.mode.revision,
        defaultRevision: facts.mode.defaultRevision,
      });
      return;
    }
    const radio = panel.locator('input[type=radio][value=auto]');
    const save = panel.getByRole('button', { name: '保存模式选择', exact: true });
    await until(
      async () => {
        const current = await state();
        if (!exactScope(current)) return false;
        if (!(await panel.getByText(scopeText(current), { exact: true }).isVisible())) return false;
        if (!(await radio.isEnabled())) return false;
        if (!(await radio.isChecked())) await radio.check();
        const afterChoice = await state();
        return (
          exactScope(afterChoice) &&
          scopeText(afterChoice) === scopeText(current) &&
          (await radio.isChecked()) &&
          (await save.isEnabled())
        );
      },
      (ready) => ready,
      'exact permission choice not ready on current panel',
    );
    await save.click();
    const applied = await until(
      async () => {
        const current = await state();
        const added = current.permissionSubmissions.filter(
          (entry) => !beforeIds.has(entry.intent.commandId),
        );
        assert.ok(added.length <= 1, 'permission choice created duplicate original mutations');
        const mutation = added[0];
        if (mutation) {
          assert.equal(mutation.kind, 'permission.mode');
          assert.equal(mutation.sessionId, sessionId);
          assert.equal(mutation.rootSessionId, sessionId);
          assert.equal(mutation.workspaceId, 'w');
          assert.equal(mutation.intent.expectedStoreId, storeId);
          assert.ok(
            !['unknown', 'failed'].includes(mutation.phase),
            'original permission mutation not applied',
          );
        }
        return { current, mutation };
      },
      ({ current, mutation }) =>
        mutation?.phase === 'applied' &&
        exactScope(current) &&
        current.selection!.permissions!.mode.mode === 'auto' &&
        current.selection!.permissions!.mode.defaultMode === 'auto',
      'original permission mode mutation not applied to exact scope',
    );
    assert.equal(applied.mutation!.receipt?.state, 'applied');
    assert.equal(applied.mutation!.receipt?.commandId, applied.mutation!.intent.commandId);
    stage('permission_auto_new_original_mutation_applied', {
      sessionId,
      commandId: applied.mutation!.intent.commandId,
      revision: applied.current.selection!.permissions!.mode.revision,
    });
  }
  // Establish workspace trust and then Auto using the actual forms before any Model request.
  await openSessionTools(page);
  await page
    .getByRole('checkbox', { name: '我已核对所显示的工作区与读取范围', exact: true })
    .check();
  await page.getByRole('button', { name: '信任所显示的范围', exact: true }).click();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  await establishAutoMode('a', true);
  async function approvePlanningManagement(expectedRunId?: string) {
    const current = await state();
    const card = current.selection!.interactions.find(
      (card) => card.kind === 'approval' && card.state === 'pending',
    );
    if (!card) return;
    const requestObject = jsonObject(card.request);
    assert.equal(typeof requestObject.definitionId, 'string');
    assert.equal(typeof requestObject.definitionVersion, 'string');
    const request = requestObject as ApprovalRequest;
    assert.ok(card.runId);
    assert.ok(
      ['planning.write', 'planning.review', 'planning.update'].includes(request.definitionId),
      'only exact Planning management approvals may be handled here',
    );
    assert.equal(request.definitionVersion, '1');
    assert.equal(card.originStoreId, storeId);
    assert.equal(card.presentationSessionId, current.selection!.session.id);
    assert.equal(card.sessionId, current.selection!.session.id);
    const run = current.selection!.runs.find((run) => run.id === card.runId)!;
    assert.ok(run?.isActive);
    if (expectedRunId) assert.equal(card.runId, expectedRunId);
    assert.equal(
      await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).count(),
      0,
    );
    let completeHash: string | undefined;
    if (request.policy?.review) {
      const original = request.policy.review.reference;
      assert.equal(original.scope.kind, 'execution');
      assert.equal(original.scope.id, card.executionId);
      await page.getByRole('button', { name: 'Load complete attachment', exact: true }).click();
      await page.locator('[data-complete-attachment="verified"]').waitFor();
      const text = (await page.locator('[data-complete-attachment="verified"]').textContent())!;
      const bytes = Buffer.from(text);
      completeHash = createHash('sha256').update(bytes).digest('hex');
      assert.equal(String(bytes.length), original.size);
      assert.equal(completeHash, request.approvalRequestDigest);
      const complete = JSON.parse(text);
      assert.equal(complete.definitionId, request.definitionId);
      assert.equal(complete.definitionVersion, request.definitionVersion);
      if (request.definitionId === 'planning.write')
        assert.equal(complete.input.body, metadata.bodyText);
    }
    await page.getByRole('button', { name: '仅此次', exact: true }).click();
    const accepted = await until(
      state,
      (value) =>
        value.interactionSubmissions.some(
          (row) => row.interaction.id === card.id && row.phase === 'accepted',
        ) &&
        !value.selection!.interactions.some((row) => row.id === card.id && row.state === 'pending'),
      'original management approval not accepted',
    );
    const submission = accepted.interactionSubmissions.find(
      (row) => row.interaction.id === card.id,
    )!;
    management.push({
      id: card.id,
      runId: card.runId,
      sessionId: card.presentationSessionId,
      executionId: card.executionId,
      definitionId: request.definitionId,
      request,
      completeHash,
      commandId: submission.intent.commandId,
    });
  }
  async function waitForPlan(expectedRunId?: string, excludedId?: string) {
    stage('plan_wait_enter', { expectedRunId, excludedId });
    const current = await until(
      async () => {
        const current = await state();
        if (
          current.selection!.interactions.some(
            (card) => card.kind === 'approval' && card.state === 'pending',
          )
        ) {
          await approvePlanningManagement(expectedRunId);
          return state();
        }
        return current;
      },
      (value) =>
        value.selection?.storeId === storeId &&
        !value.selection.viewLoading &&
        !value.selection.permissionUnavailable &&
        value.selection.interactions.some(
          (card) =>
            card.kind === 'plan_review' &&
            card.state === 'pending' &&
            card.id !== excludedId &&
            (!expectedRunId || card.runId === expectedRunId),
        ),
      'exact original Plan review missing',
    );
    await page
      .locator('.conversation-footer')
      .locator('.plan-review-composer, .plan-review-placeholder')
      .waitFor();
    stage('plan_wait_complete', {
      sessionId: current.selection!.session.id,
      interactions: current
        .selection!.interactions.filter(
          (card) => card.kind === 'plan_review' && card.state === 'pending',
        )
        .map((card) => ({ id: card.id, runId: card.runId, executionId: card.executionId })),
    });
    return current;
  }
  async function start(id: string, mainDraft: string) {
    stage('start_enter', { sessionId: id });
    await select(id);
    if (id !== 'a') {
      await establishAutoMode(id);
    }
    await selectNativeFixtureModel(page, 'fixed');
    if (id === 'b') {
      const parentCount = Number(await (await fetch(`${control}/count`)).text());
      await page
        .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
        .fill('NATIVE_PARENT_B hold original active Run');
      await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
      await until(
        async () => Number(await (await fetch(`${control}/count`)).text()),
        (n) => n === parentCount + 1,
        'original parent Model missing',
      );
      await until(
        state,
        (value) => value.selection!.runs.some((run) => run.isActive),
        'original active Run missing',
      );
    }
    await page.evaluate(
      ({ sessionId, expected }) => {
        const target = window as DiagnosticWindow;
        target.planMainEvents = [];
        target.planMainProbe = { sessionId, expected };
      },
      { sessionId: id, expected: mainDraft },
    );
    const count = Number(await (await fetch(`${control}/count`)).text());
    const input = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
    const originalTask = `${id === 'b' ? '新任务：' : ''}NATIVE_PLAN_${id.toUpperCase()} exact original task`;
    await input.fill('/plan');
    await input.press('Enter');
    await page.getByRole('button', { name: '关闭计划模式' }).waitFor();
    assert.equal(await promptText(input), '', 'the slash command only arms the draft');
    await input.fill(originalTask);
    assert.equal(await promptText(input), originalTask, 'complete original task before submission');
    await page
      .getByRole('button', { name: id === 'b' ? '排队新的计划任务' : '发送计划任务', exact: true })
      .click();
    if (id === 'b') {
      await until(
        state,
        (value) =>
          value.callerSubmissions!.some(
            (row) => row.scope.sessionId === 'b' && row.request.kind === 'input.follow_up',
          ),
        'queued original Plan receipt missing',
      );
      assert.equal((await fetch(`${control}/continue?request=${count}`)).status, 200);
    }
    await until(
      async () => Number(await (await fetch(`${control}/count`)).text()),
      (value) => value === count + 1,
      'original Model request missing',
    );
    stage('initial_model_held', { sessionId: id, providerRequest: count + 1 });
    await input.fill(mainDraft);
    assert.equal(await promptText(input), mainDraft);
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
    const saveButton = page.getByRole('button', { name: '保留草稿', exact: true });
    await until(
      async () => !(await saveButton.isDisabled()),
      Boolean,
      'original Main save never became enabled',
    );
    assert.equal(await promptText(input), mainDraft);
    assert.equal((await state()).selection?.session.id, id);
    await page.evaluate(async () => {
      const target = window as DiagnosticWindow;
      const current = (await window.kiteNative!.request({
        method: 'state',
        generation: 1,
      })) as NativeState;
      const input = document.querySelector<HTMLElement>(
        '[role="textbox"][aria-label="当前会话私有草稿"]',
      )!;
      const button = Array.from(input.closest('form')!.querySelectorAll('button')).find(
        (value) => value.textContent === '保留草稿',
      )!;
      target.planMainProbe!.beforeSave = {
        sessionId: current.selection!.session.id,
        history:
          Array.from(document.querySelectorAll('[role="status"]'))
            .map((value) => value.textContent ?? '')
            .find((value) => value.startsWith('历史')) ?? '',
        enabled: !button.disabled,
        value: input.innerText,
      };
    });
    await saveButton.click();
    assert.equal(
      await page.evaluate(
        () =>
          (window as DiagnosticWindow).planMainEvents.filter(
            (event) => event.type === 'click' && event.text === '保留草稿',
          ).length,
      ),
      1,
    );
    const savedMainDraft = await until(
      () =>
        page.evaluate(async (sessionId) => {
          const target = window as DiagnosticWindow;
          try {
            const value = (await window.kiteNative!.request({
              method: 'draft.read',
              generation: 1,
              sessionId,
            })) as NativeDraft | null;
            target.planMainProbe!.lastRead = value;
            target.planMainProbe!.lastReadError = undefined;
            return value;
          } catch (error) {
            target.planMainProbe!.lastReadError =
              error instanceof Error ? error.message : String(error);
            throw error;
          }
        }, id),
      (value) => value?.content === mainDraft,
      'Main draft not durably saved',
    );
    stage('main_draft_saved', {
      sessionId: id,
      revision: savedMainDraft!.revision,
      value: savedMainDraft!.content,
    });
    assert.equal((await fetch(`${control}/continue?request=${count + 1}`)).status, 200);
    const current = await waitForPlan();
    const card = current.selection!.interactions.find(
      (value) => value.kind === 'plan_review' && value.state === 'pending',
    )!;
    assert.ok(card);
    assert.equal(await input.count(), 0);
    assert.equal(
      await page.getByRole('button', { name: '停止任务', exact: true }).count(),
      0,
      'the review shows its own skip and implementation actions',
    );
    assert.equal(existsSync(join(home, 'workspace', `blocked-${id}-1.txt`)), false);
    stage('start_complete', {
      sessionId: id,
      runId: card.runId,
      interactionId: card.id,
      managementApprovals: management.length,
    });
    return card;
  }
  async function capture(card: Interaction, decision?: string) {
    assert.ok(card.runId);
    const request = planRequest(card);
    stage('capture_enter', {
      sessionId: card.presentationSessionId,
      runId: card.runId,
      interactionId: card.id,
      decision,
    });
    const current = await until(
      state,
      (value) =>
        !decision ||
        value.interactionSubmissions.some(
          (row) => row.interaction.id === card.id && row.phase === 'accepted',
        ),
      'original answer receipt missing',
    );
    const submission = current.interactionSubmissions.find((row) => row.interaction.id === card.id);
    cards.push({
      id: card.id,
      runId: card.runId,
      executionId: card.executionId,
      sessionId: card.presentationSessionId,
      version: request.version,
      request,
      decision,
      commandId: submission?.intent.commandId,
    });
    stage('capture_complete', {
      sessionId: card.presentationSessionId,
      runId: card.runId,
      interactionId: card.id,
      decision,
      commandId: submission?.intent.commandId,
    });
  }
  async function done(
    id: string,
    runId: string,
    status: PlanReviewReport['runs'][number]['status'],
    mainDraft: string,
  ) {
    stage('done_enter', { sessionId: id, runId, status });
    const current = await until(
      async () => {
        const current = await state();
        if (
          current.selection!.interactions.some(
            (card) => card.kind === 'approval' && card.state === 'pending',
          )
        ) {
          await approvePlanningManagement(runId);
          return state();
        }
        return current;
      },
      (value) => value.selection!.runs.some((run) => run.id === runId && run.status === status),
      'original Run terminal missing',
    );
    stage('original_run_terminal', { sessionId: id, runId, status });
    const submission = current.inputSubmissions.find(
      (row) =>
        row.sessionId === id && row.intent.kind === (id === 'b' ? 'input.follow_up' : 'run.start'),
    )!;
    runs.push({ sessionId: id, id: runId, status, commandId: submission.intent.commandId });
    for (const execution of current.selection!.executions.filter(
      (execution) =>
        execution.runId === runId &&
        execution.kind === 'tool' &&
        ['planning.write', 'planning.review', 'planning.update'].includes(execution.definitionId),
    )) {
      assert.equal(execution.originStoreId, storeId);
      assert.equal(execution.sessionId, id);
      assert.equal(execution.definitionVersion, '1');
      assert.equal(execution.authorization?.dispatched, true);
      planningExecutions.push({ ...execution, result: await readResult(execution) });
    }
    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).waitFor();
    assert.equal(
      await promptText(page.getByRole('textbox', { name: '当前会话私有草稿', exact: true })),
      mainDraft,
    );
    stage('done_complete', {
      sessionId: id,
      runId,
      status,
      restoredMainDraft: await promptText(
        page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }),
      ),
    });
  }
  async function assertWorkspaceWrite(id: string, runId: string) {
    const current = await state();
    const effects = current.selection!.executions.filter(
      (execution) =>
        execution.runId === runId &&
        execution.definitionId === 'files.write' &&
        execution.status === 'succeeded',
    );
    assert.equal(effects.length, 1);
    const effect = effects[0]!;
    assert.equal(effect.originStoreId, storeId);
    assert.equal(effect.sessionId, id);
    assert.equal(effect.definitionVersion, '3');
    assert.equal(effect.status, 'succeeded');
    assert.equal(effect.authorization?.dispatched, true);
    assert.equal(effect.authorization?.human, undefined);
    assert.equal(
      current.selection!.interactions.filter(
        (card) => card.kind === 'approval' && card.executionId === effect.id,
      ).length,
      0,
    );
    assert.equal(await page.getByRole('button', { name: '仅此次', exact: true }).count(), 0);
    assert.equal(
      readFileSync(join(home, 'workspace', `effect-${id}.txt`), 'utf8'),
      `approved ${id} exact effect\n雪🙂`,
    );
  }
  const mainDraft = '  原 Main 草稿🙂\n空格必须恢复  ';
  const first = await start('a', mainDraft);
  assert.ok(first.runId);
  const firstRequest = planRequest(first);
  assert.ok(firstRequest.policy);
  const approve = page.getByRole('button', { name: '实施此计划', exact: true });
  const skip = page.getByRole('button', { name: '跳过', exact: true });
  const composer = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
  const reviewReplies = page.locator('[data-input-kind="interaction.answer"]');
  const livePlan = page.getByRole('region', { name: '计划内容', exact: true });
  const review = page
    .locator('.conversation-footer')
    .getByRole('region', { name: '计划审阅', exact: true });
  await page.locator('.plan-review-placeholder').waitFor();
  assert.equal(await review.count(), 0);
  assert.equal(await livePlan.getByRole('region', { name: '计划审阅', exact: true }).count(), 0);
  await composer.waitFor({ state: 'hidden' });
  assert.ok(Number(firstRequest.policy.review.reference.size) > 32768);
  assert.equal(firstRequest.policy.review.originStoreId, storeId);
  assert.equal(firstRequest.policy.review.executionId, first.executionId);
  assert.ok((await approve.count()) === 0 || (await approve.isDisabled()));
  assert.equal(await skip.count(), 0);
  assert.equal(await posts(), management.length);
  await livePlan.getByRole('button', { name: '读取完整计划', exact: true }).click();
  const hideSummary = page.getByRole('button', { name: '隐藏会话摘要', exact: true });
  if (await hideSummary.isVisible()) await hideSummary.click();
  await livePlan.getByText('展开完整计划', { exact: true }).click();
  await livePlan.getByLabel('完整计划正文', { exact: true }).waitFor();
  const completePlan = JSON.parse(
    (await page.locator('[data-complete-attachment="verified"]').textContent())!,
  );
  assert.equal(completePlan.body, metadata.bodyText);
  assert.equal(completePlan.planId, firstRequest.planId);
  assert.equal(completePlan.version, 1);
  assert.equal(completePlan.digest, firstRequest.digest);
  assert.deepEqual(completePlan.steps, [
    { id: 'write', title: 'Write the approved file and verify its receipt' },
  ]);
  assert.match(
    await page.getByLabel('完整计划正文', { exact: true }).innerText(),
    /原完整正文尾部/,
  );
  assert.match(
    await page.getByLabel('计划步骤', { exact: true }).innerText(),
    /Write the approved file/,
  );
  const reviewInput = review.getByRole('textbox', { name: '审阅意见', exact: true });
  const panel = page.locator('.plan-review-composer');
  const reviewLayout = () =>
    panel.evaluate((el) => {
      const skip = el.querySelector('button')!.getBoundingClientRect();
      const input = el.querySelector('textarea')!.getBoundingClientRect();
      return {
        height: el.getBoundingClientRect().height,
        overflow: el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth,
        skipLeft: skip.left - el.getBoundingClientRect().left,
        skipHeight: skip.height,
        inline:
          input.right <= skip.left &&
          Math.abs(input.top + input.height / 2 - skip.top - skip.height / 2) < 1,
        sizes: [...el.querySelectorAll('h3, textarea, button')].map(
          (node) => getComputedStyle(node).fontSize,
        ),
      };
    });
  const emptyLayout = await reviewLayout();
  assert.equal(emptyLayout.height, 124);
  assert.equal(emptyLayout.overflow, false);
  assert.equal(emptyLayout.skipHeight, 32);
  assert.equal(emptyLayout.inline, true);
  assert.deepEqual(emptyLayout.sizes, ['13px', '13px', '13px', '13px']);
  await reviewInput.fill(metadata.feedback);
  assert.deepEqual(await reviewLayout(), emptyLayout);
  const revise = review.getByRole('button', { name: '发送修改建议', exact: true });
  await revise.waitFor();
  assert.equal(await approve.count(), 0);
  await select('b');
  assert.equal(await page.getByRole('region', { name: '计划审阅', exact: true }).count(), 0);
  await select('a');
  // Selection invalidates the original complete-read proof; explicitly read again.
  if (await livePlan.getByRole('button', { name: '读取完整计划', exact: true }).count())
    await livePlan.getByRole('button', { name: '读取完整计划', exact: true }).click();
  await revise.waitFor();
  assert.equal(
    await page.getByRole('combobox', { name: 'Plan review mode', exact: true }).count(),
    0,
  );
  assert.equal(await promptText(reviewInput), metadata.feedback);
  await revise.click();
  await capture(first, 'revise');
  const secondState = await waitForPlan(first.runId, first.id);
  const second = secondState.selection!.interactions.find(
    (card) => card.kind === 'plan_review' && card.state === 'pending',
  )!;
  assert.notEqual(second.id, first.id);
  assert.equal(planRequest(second).version, '2');
  await composer.waitFor({ state: 'hidden' });
  await review.waitFor();
  assert.equal(
    await page.getByRole('combobox', { name: 'Plan review mode', exact: true }).count(),
    0,
  );
  assert.equal(await promptText(reviewInput), '');
  assert.equal(await reviewReplies.count(), 1);
  assert.equal(await approve.isDisabled(), false);
  assert.equal(existsSync(join(home, 'workspace', 'blocked-a-2.txt')), false);
  assert.equal(existsSync(join(home, 'workspace', 'effect-a.txt')), false);
  assert.equal(await posts(), management.length + 1);
  await approve.click();
  await capture(second, 'approve');
  await done('a', second.runId!, 'completed', mainDraft);
  await assertWorkspaceWrite('a', second.runId!);
  assert.equal(await reviewReplies.filter({ hasText: '开始实施此计划' }).count(), 1);
  const postsBeforeHistory = await posts();
  const history = page.locator('[data-interaction-history]');
  await history.locator(':scope > summary').click();
  const historyPanel = page.getByRole('region', { name: '交互记录', exact: true });
  await historyPanel.getByText(/^已完整读取 \d+ 项交互记录。$/).waitFor();
  const originalReview = historyPanel.locator(`[data-interaction-id="${first.id}"]`);
  await originalReview.locator(':scope > summary').click();
  await originalReview.getByText('已回复', { exact: true }).waitFor();
  await originalReview.getByRole('button', { name: '读取完整计划', exact: true }).click();
  await originalReview.getByText('展开完整计划', { exact: true }).click();
  await originalReview.getByLabel('完整计划正文', { exact: true }).waitFor();
  await originalReview.getByText('完整原附件', { exact: true }).click();
  await originalReview.locator('[data-complete-attachment="verified"]').waitFor();
  const completeRecord = await originalReview
    .locator('[data-complete-attachment="verified"]')
    .textContent();
  assert.equal(JSON.parse(completeRecord!).body, metadata.bodyText);
  assert.equal(
    Buffer.byteLength(completeRecord!),
    Number(firstRequest.policy.review.reference.size),
  );
  assert.equal(
    await originalReview.getByRole('button', { name: '实施此计划', exact: true }).count(),
    0,
  );
  assert.equal(await reviewReplies.count(), 2);
  assert.equal(await posts(), postsBeforeHistory);
  await history.locator(':scope > summary').click();
  const bDraft = '  B 原草稿 雪🙂  ';
  const b = await start('b', bDraft);
  assert.equal(await approve.isDisabled(), false);
  await approve.click();
  await capture(b, 'approve');
  await done('b', b.runId!, 'completed', bDraft);
  await assertWorkspaceWrite('b', b.runId!);
  const dDraft = '拒绝原 Main 草稿';
  const d = await start('d', dDraft);
  const deniedModelsBeforeAnswer = Number(
    await (await fetch(`${control}/count?sessionId=d`)).text(),
  );
  await skip.click();
  await capture(d, 'deny');
  await done('d', d.runId!, 'cancelled', dDraft);
  const deniedState = await state();
  assert.equal(deniedState.selection!.session.id, 'd');
  assert.equal(deniedState.selection!.runs.find((run) => run.id === d.runId)!.isActive, false);
  const deniedReview = deniedState.selection!.executions.find(
    (execution) => execution.id === d.executionId,
  )!;
  assert.equal(deniedReview.status, 'succeeded');
  const deniedResult = jsonObject((await readResult(deniedReview))!);
  assert.equal(deniedResult.content, '用户拒绝了该计划，已停止本轮对话');
  assert.deepEqual(deniedResult.control, { kind: 'stop_work' });
  assert.deepEqual(deniedResult.details, {
    status: 'not_approved',
    decision: 'deny',
  });
  assert.equal(await reviewReplies.count(), 0);
  assert.equal(
    Number(await (await fetch(`${control}/count?sessionId=d`)).text()),
    deniedModelsBeforeAnswer,
  );
  assert.equal(
    deniedState.selection!.executions.some(
      (execution) =>
        execution.runId === d.runId &&
        execution.definitionId === 'files.write' &&
        execution.status === 'succeeded',
    ),
    false,
  );
  assert.equal(existsSync(join(home, 'workspace', 'denied-effect.txt')), false);
  assert.equal(existsSync(join(home, 'workspace', 'denied-effect.txt')), false);
  const cDraft = '取消原 Main 草稿';
  const c = await start('c', cDraft);
  await capture(c);
  const cCommand = (await state()).callerSubmissions!.find(
    (row) => row.scope.sessionId === 'c' && row.request.kind === 'run.start',
  )!.request.commandId;
  const providerRequestsBeforeCancel = Number(await (await fetch(`${control}/count`)).text());
  stage('original_cancel_before_click', {
    sessionId: 'c',
    runId: c.runId,
    commandId: cCommand,
    history: await page.getByRole('status').allTextContents(),
    observedRuns: (await state()).selection?.runs.map((run) => ({
      id: run.id,
      status: run.status,
    })),
  });
  await page.evaluate(
    async ({ targetCommandId, storeId }) => {
      const bridge = window.kiteNative!;
      const current = (await bridge.request({ method: 'state', generation: 1 })) as NativeState;
      const commandId = crypto.randomUUID();
      await bridge.request({
        method: 'caller.prepare',
        generation: current.generation,
        sessionId: 'c',
        intent: { kind: 'command.cancel', expectedStoreId: storeId, commandId, targetCommandId },
      });
      await bridge.request({ method: 'caller.submit', generation: current.generation, commandId });
    },
    { targetCommandId: cCommand, storeId },
  );
  stage('original_cancel_clicked', { sessionId: 'c', runId: c.runId, commandId: cCommand });
  const cancelState = await state();
  stage('original_cancel_observed', {
    sessionId: cancelState.selection?.session.id,
    runs: cancelState.selection?.runs.map((run) => ({ id: run.id, status: run.status })),
    cancellations: cancelState.inputSubmissions
      .filter((row) => row.intent.kind === 'command.cancel')
      .map((row) => ({ commandId: row.intent.commandId, phase: row.phase, command: row.command })),
  });
  await done('c', c.runId!, 'cancelled', cDraft);
  assert.equal(
    Number(await (await fetch(`${control}/count`)).text()),
    providerRequestsBeforeCancel,
  );
  assert.ok(
    planningExecutions.some(
      (row) => row.definitionId === 'planning.write' && row.status === 'succeeded',
    ),
  );
  assert.ok(
    planningExecutions.some(
      (row) => row.definitionId === 'planning.review' && row.status === 'succeeded',
    ),
  );
  assert.ok(
    planningExecutions.some(
      (row) => row.definitionId === 'planning.update' && row.status === 'succeeded',
    ),
  );
  assert.equal(management.length, 0, 'record-only Planning Tools need no ordinary human approval');
  assert.equal(filesApprovals.length, 0);
  const expectedPosts = management.length + 4 + filesApprovals.length;
  assert.equal(await posts(), expectedPosts);
  stage('all_ui_assertions_complete', {
    planDecisions: 4,
    managementApprovals: management.length,
    filesApprovals: filesApprovals.length,
    answerPosts: expectedPosts,
  });
  clearInterval(observationTimer);
  observationTimer = undefined;
  await observation;
  const owned = app;
  const exit = new Promise<void>((resolve) =>
    owned.process().once('exit', (code, signal) => {
      stage('electron_exit_event', { electronPid: owned.process().pid, childPid, code, signal });
      resolve();
    }),
  );
  stage(
    'quit_all_original_work_facts',
    (await (await fetch(`${control}/quit-facts`)).json()) as Record<string, unknown>,
  );
  const exitChoicePath = join(home, 'plan-review-exit-choice.json');
  // The explicit quit path must never ask a second question after the user exits.
  await owned.evaluate(({ dialog }) => {
    Reflect.set(globalThis, 'ownedExitPromptCount', 0);
    dialog.showMessageBox = (async () => {
      Reflect.set(
        globalThis,
        'ownedExitPromptCount',
        Number(Reflect.get(globalThis, 'ownedExitPromptCount')) + 1,
      );
      throw Error('explicit_quit_must_not_prompt');
    }) as typeof dialog.showMessageBox;
  });
  const explicitQuitStarted = Date.now();
  stage('quit_requested', { electronPid: owned.process().pid, childPid });
  await owned.evaluate(
    ({ app, BaseWindow }, { path, rendererURL }) => {
      const write = process.getBuiltinModule('node:fs')
        .writeFileSync as typeof import('node:fs').writeFileSync;
      const root = BaseWindow.getAllWindows().find((window) => {
        const contents = Reflect.get(window, 'webContents') as
          | import('electron').WebContents
          | undefined;
        return contents?.getURL() === rendererURL;
      });
      if (!root?.isVisible()) throw Error('native_quit_root_not_visible');
      root.once('hide', () => {
        write(
          path,
          JSON.stringify({
            calls: Reflect.get(globalThis, 'ownedExitPromptCount'),
            visible: root.isVisible(),
            via: 'explicit-quit',
          }),
        );
      });
      app.quit();
    },
    { path: exitChoicePath, rendererURL: page.url() },
  );
  stage('quit_call_returned');
  let quitDeadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      exit,
      new Promise<never>((_resolve, reject) => {
        quitDeadline = setTimeout(
          () => reject(Error('explicit_quit_exceeded_five_seconds')),
          Math.max(0, explicitQuitStarted + 5000 - Date.now()),
        );
      }),
    ]);
  } finally {
    if (quitDeadline) clearTimeout(quitDeadline);
  }
  stage('quit_completed', { childPid, elapsedMs: Date.now() - explicitQuitStarted });
  app = undefined;
  assert.throws(() => process.kill(childPid!, 0));
  stage('owned_service_closed', { childPid });
  const exitChoice = JSON.parse(readFileSync(exitChoicePath, 'utf8'));
  assert.equal(exitChoice.calls, 0);
  assert.equal(exitChoice.visible, false);
  stage('explicit_exit_choice', exitChoice);
  assert.equal(
    Number(await (await fetch(`${control}/count`)).text()),
    providerRequestsBeforeCancel,
  );
  writeFileSync(
    join(evidenceDirectory, 'plan-review-report.json'),
    JSON.stringify({
      cards,
      runs,
      management,
      planningExecutions,
      filesApprovals,
      expectedPosts,
      childPid,
      exitChoice,
      providerRequestsBeforeCancel,
    }),
  );
  childPid = undefined;
  console.log(
    JSON.stringify({
      sourceFree: true,
      defaultService: true,
      planReviews: 4,
      independentToolApprovals: filesApprovals.length,
      managementApprovals: management.length,
      answerPosts: expectedPosts,
      completed: 2,
      deniedDiagnostic: 1,
      explicitlyCancelled: 2,
    }),
  );
} catch (error) {
  if (app)
    try {
      const page = app.windows()[0]!;
      console.error(
        'plan_actual_failure',
        JSON.stringify({
          state: await page.evaluate(async () => {
            const state = (await window.kiteNative!.request({
              method: 'state',
              generation: 1,
            })) as NativeState;
            return {
              session: state.selection?.session.id,
              mainDraft: {
                events: (window as DiagnosticWindow).planMainEvents,
                probe: (window as DiagnosticWindow).planMainProbe,
                visibleValue: Array.from(document.querySelectorAll('textarea')).find((value) =>
                  value.closest('label')?.textContent?.includes('当前会话私有草稿'),
                )?.value,
              },
              runs: state.selection?.runs.map((run) => ({ id: run.id, status: run.status })),
              interactions: state.selection?.interactions.map((card) => ({
                id: card.id,
                kind: card.kind,
                state: card.state,
                executionId: card.executionId,
                runId: card.runId,
                revision: card.revision,
                request: card.request,
                answer: card.answer,
              })),
              executions: state.selection?.executions
                .filter((execution) => execution.kind === 'tool')
                .map((execution) => ({
                  id: execution.id,
                  runId: execution.runId,
                  definitionId: execution.definitionId,
                  status: execution.status,
                  result: execution.result,
                })),
              inputs: state.inputSubmissions.map((row) => ({
                commandId: row.intent.commandId,
                phase: row.phase,
              })),
            };
          }),
          visible: (await page.locator('body').innerText()).slice(-16000),
        }),
      );
      await page.screenshot({
        path: join(home, 'kite-native-plan-window-failure.png'),
        fullPage: true,
      });
    } catch {}
  throw error;
} finally {
  if (observationTimer) clearInterval(observationTimer);
  await observation;
  writeFileSync(join(evidenceDirectory, 'frames.json'), JSON.stringify(frames));
  if (childPid)
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {}
  if (app) {
    const owned = app;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        owned.close(),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            owned.process().kill('SIGKILL');
            resolve();
          }, 2000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
