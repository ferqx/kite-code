import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import type { Execution, Message } from '@kite-ai/client';
import { _electron } from 'playwright';
import { askUserReply } from '../../../tests/fixtures/ask-user-reply';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import {
  assertNoReplay,
  observeRestoredRequests,
  restoredRequests,
} from './native-restored-requests.fixture';
import { nativeRootPage } from './native-root-page.fixture';

const [launcher, home, control, originalStoreId, serviceRuntime, serviceEntry] = process.argv.slice(
    2,
  ) as [string, string, string, string, string, string],
  facts = (await (await fetch(`${control}/facts`)).json()) as {
    content: string;
    awaiting: string;
    firstSaved: string;
    questions: { question: string }[];
    answers: { q1: string; q2: string };
  };
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined,
  servicePid: number | undefined,
  forkId = '';
const count = async () => Number(await (await fetch(`${control}/count`)).text());
process.on('SIGTERM', () => {
  if (servicePid)
    try {
      process.kill(servicePid, 'SIGKILL');
    } catch {}
  app?.process().kill('SIGKILL');
  process.exitCode = 1;
});
async function launch(storeId = originalStoreId) {
  app = await _electron.launch({
    executablePath: launcher,
    args: [`--user-data-dir=${join(home, 'electron-data')}`],
    cwd: home,
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...loopbackModelEnvironment(new URL(control!)),
    },
    timeout: 10000,
    chromiumSandbox: true,
  });
  const page = await nativeRootPage(app, 10000);
  page.setDefaultTimeout(10000);
  assert.deepEqual(
    await app.evaluate(({ app, BaseWindow }) => {
      const preferences = (
        (
          BaseWindow.getAllWindows()[0]! as import('../electron/native-root-window').NativeRootWindow
        ).webContents as unknown as {
          getLastWebPreferences(): {
            sandbox?: boolean;
            contextIsolation?: boolean;
            nodeIntegration?: boolean;
          };
        }
      ).getLastWebPreferences();
      return {
        disabled: app.commandLine.hasSwitch('no-sandbox'),
        sandbox: preferences.sandbox,
        contextIsolation: preferences.contextIsolation,
        nodeIntegration: preferences.nodeIntegration,
      };
    }),
    { disabled: false, sandbox: true, contextIsolation: true, nodeIntegration: false },
  );
  await observeRestoredRequests(app, storeId);
  await page
    .getByRole('button', { name: 'Source questions', exact: true })
    .and(page.locator('button.session-row'))
    .waitFor();
  const children = nativeServicePids(app.process().pid!, serviceRuntime, serviceEntry);
  assert.equal(children.length, 1);
  servicePid = children[0]!;
  return page;
}
async function select(page: import('playwright').Page, title: string) {
  await page
    .getByRole('button', { name: title, exact: true })
    .and(page.locator('button.session-row'))
    .click();
  await page.locator('.session-header .breadcrumb').getByText(title, { exact: true }).waitFor();
  if (title === 'Sealed questions' || (title === 'Source questions' && forkId)) {
    await page.getByText('问答后的原任务已完成', { exact: true }).waitFor();
    await selectedState(page, title);
  }
}
async function state(page: import('playwright').Page) {
  return page.evaluate(
    async () =>
      (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
  );
}
async function selectedState(
  page: import('playwright').Page,
  title: string,
  accept: (selection: NonNullable<NativeState['selection']>) => boolean = () => true,
) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const value = await state(page);
    const selection = value.selection;
    if (selection?.session.title === title && !selection.viewLoading && accept(selection))
      return value;
    assert.ok(Date.now() < deadline, `selected current history: ${title}`);
    await page.waitForTimeout(20);
  }
}
async function history(
  page: import('playwright').Page,
  sessionId: string,
  expectedStoreId: string,
  upperSeq?: string,
) {
  // Main owns a single history read lane. Do not replace the renderer's
  // initial read with the audit request while the cold view is still loading.
  await page
    .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
    .waitFor();
  const selection = (await state(page)).selection!;
  assert.equal(selection.session.id, sessionId);
  assert.equal(selection.storeId, expectedStoreId);
  upperSeq ??= selection.session.nextSeq;
  return page.evaluate(
    async ({ expectedStoreId, sessionId, upperSeq }) => {
      const result = await window.kiteNative!.request({
        method: 'messages',
        generation: 1,
        expectedStoreId,
        sessionId,
        upperSeq,
        limit: 32,
      });
      if (!result || !('messages' in result) || result.nextAfterSeq !== null)
        throw Error('original_history_incomplete');
      if (upperSeq !== undefined && result.highWaterSeq !== upperSeq)
        throw Error('original_history_high_water_changed');
      return result.messages;
    },
    { expectedStoreId, sessionId, upperSeq },
  ) as Promise<Message[]>;
}
async function openTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}
type Publication = { questionId: string; interactionId: string };
type SavedRecord = { id: string; answer: string; body: string[] };

async function receipt(page: import('playwright').Page, original: Message, messages: Message[]) {
  const turn = page.locator('.conversation-trace-turn').filter({
    has: page.getByText(facts.awaiting, { exact: true }),
  });
  const toggle = turn
    .locator('button.agent-turn-summary')
    .and(page.locator('.conversation-cache-entry:not([aria-disabled]):not([aria-busy]) button'));
  await toggle.waitFor();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await turn.locator('.agent-turn-content').waitFor();
  for (const group of await page.locator('.tool-activity-aggregate > .tool-activity-summary').all())
    if ((await group.getAttribute('aria-expanded')) === 'false') await group.click();
  const row = page.getByRole('article', { name: '询问了用户 · 成功', exact: true });
  await row.waitFor();
  assert.equal(await row.count(), 1);
  const publication = JSON.parse(original.content) as { status: string; questions: Publication[] };
  assert.deepEqual(publication, {
    status: 'pending',
    questions: [
      { questionId: 'q1', interactionId: publication.questions[0]!.interactionId },
      { questionId: 'q2', interactionId: publication.questions[1]!.interactionId },
    ],
  });
  assert.notEqual(publication.questions[0]!.interactionId, publication.questions[1]!.interactionId);
  const replies = messages.filter((message) => message.inputKind === 'interaction.answer');
  assert.equal(replies.length, 2);
  for (const [index, reply] of replies.entries()) {
    const { questionId, interactionId } = publication.questions[index]!;
    const question = facts.questions[index]!.question;
    const answer = index === 0 ? facts.answers.q1 : facts.answers.q2;
    assert.equal(reply.role, 'user');
    assert.equal(reply.status, 'complete');
    assert.ok(reply.originCommandId);
    assert.deepEqual(reply.sourceIds, [reply.originCommandId, original.sourceIds![0]]);
    assert.deepEqual(askUserReply(reply.content), {
      kind: 'ask_user.reply',
      originRunId: original.runId,
      interactionId,
      status: 'answered',
      questions: [{ questionId, question, answer: index === 0 ? answer : { text: answer } }],
    });
    const body = page
      .locator('[data-message-id]')
      .and(page.locator('.message.user'))
      .filter({
        has: page.getByText(question, { exact: true }),
      });
    await body.waitFor();
    assert.equal(await body.count(), 1);
    assert.deepEqual(await body.locator('.grid.gap-3 > div > div').allTextContents(), [
      question,
      answer,
    ]);
    assert.ok(!(await body.innerText()).includes(interactionId));
  }
  assert.equal(await page.getByRole('form', { name: '问题表单' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '提交回答', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '跳过', exact: true }).count(), 0);
  assert.equal(await count(), 4);
  return publication.questions;
}
async function originalExecution(original: Message) {
  const executions = (await app!.evaluate('globalThis.__restoredAudit.executions')) as Execution[];
  const execution = executions.find((entry) => entry.id === original.sourceIds![0]);
  assert.ok(execution);
  assert.equal(execution.originStoreId, originalStoreId);
  assert.equal(execution.sessionId, 's');
  assert.equal(execution.runId, original.runId);
  assert.equal(execution.definitionId, 'ask_user');
  assert.equal(execution.definitionVersion, '1');
  assert.equal(execution.status, 'succeeded');
  const result = execution.result;
  assert.ok(result && typeof result === 'object' && !Array.isArray(result));
  assert.equal(result.outcome, 'succeeded');
  assert.equal(result.content, original.content);
  return execution.id;
}

async function assertSealedReads(sourceRunIds: ReadonlySet<string>) {
  await assertNoReplay(app!, forkId);
  const requests = await restoredRequests(app!);
  const forkSelection = requests.findIndex(({ path }) =>
    path.startsWith(`/v1/sessions/${forkId}/`),
  );
  assert.ok(forkSelection >= 0);
  for (const [index, { method, path }] of requests.entries()) {
    if (!path.startsWith('/v1/runs/')) continue;
    // A cold window may reselect the source before the explicit Fork click.
    assert.ok(index < forkSelection);
    assert.equal(method, 'GET');
    assert.ok(sourceRunIds.has(path.slice('/v1/runs/'.length)));
    assert.ok(requests.slice(0, index).some(({ path }) => path === '/v1/sessions/s/state'));
  }
}
async function records(
  page: import('playwright').Page,
  publication: Publication[],
  expected?: SavedRecord[],
  sealed = false,
) {
  await openTools(page);
  const details = page.locator('details[data-interaction-history]');
  if ((await details.getAttribute('open')) === null) await details.locator('> summary').click();
  const panel = page.getByRole('region', { name: '交互记录', exact: true });
  const expectedCount = sealed ? 0 : publication.length;
  await panel.getByText(`已完整读取 ${expectedCount} 项交互记录。`, { exact: true }).waitFor();
  assert.equal(await panel.locator('[data-interaction-id]').count(), expectedCount);
  const records: SavedRecord[] = [];
  if (!sealed) {
    for (const [index, item] of publication.entries()) {
      const card = panel.locator(`[data-interaction-id="${item.interactionId}"]`);
      await card.locator('> summary').click();
      const answer = (await card.locator('[data-saved-answer]').textContent())!;
      const saved = {
        id: (await card.getAttribute('data-interaction-id'))!,
        answer,
        body: await card.locator('pre').allTextContents(),
      };
      assert.deepEqual(JSON.parse(answer), {
        kind: 'question',
        answers: index === 0 ? { q1: 'q1-o1' } : { q2: { text: facts.answers.q2 } },
      });
      assert.ok(saved.body.some((text) => text.includes(facts.questions[index]!.question)));
      await card.getByText('本次执行已接收该回答；这不表示执行成功。', { exact: true }).waitFor();
      if (expected) await card.getByText('恢复历史，只读。', { exact: true }).waitFor();
      assert.equal(await card.getByRole('button', { name: '提交回答', exact: true }).count(), 0);
      for (const button of await card.getByRole('button').all())
        assert.equal(await button.isDisabled(), true);
      records.push(saved);
    }
    if (expected) assert.deepEqual(records, expected);
  }
  await details.locator('> summary').click();
  await panel.waitFor({ state: 'detached' });
  return records;
}
async function close() {
  const pid = servicePid!;
  await app!.evaluate(({ app }) => app.quit());
  await app!.close();
  app = undefined;
  assert.throws(() => process.kill(pid, 0));
  servicePid = undefined;
  assert.deepEqual(await (await fetch(`${control}/unlocked`)).json(), { unlocked: true });
}
try {
  let page = await launch();
  await select(page, 'Source questions');
  await openTools(page);
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith('native_permission_attempt ')) console.error(text);
  });
  await page.evaluate(
    async ({ generation, storeId, sessionId, workspaceId }) => {
      const identity = (state: NativeState) => {
        if (
          state.generation !== generation ||
          state.selection?.storeId !== storeId ||
          state.selection.session.id !== sessionId ||
          state.selection.session.workspaceId !== workspaceId
        )
          throw Error('permission_fixture_identity_changed');
      };
      const intentIds = (state: NativeState) =>
        JSON.stringify(state.permissionSubmissions.map((row) => row.intent.commandId).sort());
      for (const kind of ['permission.mode', 'permission.trust'] as const) {
        for (let attempt = 1; attempt <= 3; attempt++) {
          const fresh = (await window.kiteNative!.request({
            method: 'permission.refresh',
            generation,
          })) as NativeState;
          identity(fresh);
          const observationId = fresh.selection!.permissions!.observationId;
          const before = intentIds(fresh);
          console.error(
            'native_permission_attempt ' +
              JSON.stringify({ kind, attempt, observationId, phase: 'choice' }),
          );
          try {
            await window.kiteNative!.request(
              kind === 'permission.mode'
                ? {
                    method: kind,
                    generation,
                    observationId,
                    mode: 'accept_edits',
                    makeDefault: false,
                  }
                : { method: kind, generation, observationId, trusted: true },
            );
            console.error(
              'native_permission_attempt ' +
                JSON.stringify({ kind, attempt, observationId, phase: 'success' }),
            );
            break;
          } catch (error) {
            if (!(error instanceof Error) || error.message !== 'permission_observation_changed')
              throw error;
            const after = (await window.kiteNative!.request({
              method: 'state',
              generation,
            })) as NativeState;
            identity(after);
            if (intentIds(after) !== before) throw Error('permission_fixture_intent_changed');
            console.error(
              'native_permission_attempt ' +
                JSON.stringify({ kind, attempt, observationId, phase: 'pre_intent_rejected' }),
            );
            if (attempt === 3) throw error;
          }
        }
      }
    },
    { generation: 1, storeId: originalStoreId, sessionId: 's', workspaceId: 'w' },
  );
  await page.getByText('当前模式：accept_edits；默认模式：auto', { exact: true }).waitFor();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  await app!.evaluate('globalThis.__restoredAudit.requests=[]');
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill('沿原 PC 问卷填写并保存回答');
  await selectNativeFixtureModel(page, 'fixed');
  await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  const form = page.getByRole('form', { name: '问题表单' });
  await form.waitFor();
  const progress = page.getByRole('navigation', { name: '题目导航' });
  await progress.getByText('1/2', { exact: true }).waitFor();
  const settled = async (runCount: number, pendingCount: number, content: string) => {
    await page.locator('.agent-turn-final').getByText(content, { exact: true }).waitFor();
    const current = await selectedState(
      page,
      'Source questions',
      (selection) =>
        selection.storeId === originalStoreId &&
        selection.session.id === 's' &&
        !selection.permissionUnavailable &&
        selection.runs.length === runCount &&
        selection.runs.every(
          (run) =>
            run.originStoreId === originalStoreId &&
            run.sessionId === 's' &&
            !run.isActive &&
            run.status === 'completed' &&
            run.finishedAt !== null,
        ) &&
        selection.interactions.filter((card) => card.state === 'pending').length === pendingCount,
    );
    return current.selection!;
  };
  const initial = await settled(1, 2, facts.awaiting);
  const sourceRun = initial.runs[0]!;
  const sourceRunId = sourceRun.id;
  const cards = initial.interactions.filter((card) => card.state === 'pending');
  assert.equal(cards.length, 2);
  assert.equal(await count(), 2);
  for (const card of cards) {
    assert.equal(card.definitionId, 'ask_user');
    assert.equal(card.runId, sourceRunId);
    assert.equal(card.executionId, cards[0]!.executionId);
    assert.equal(card.originStoreId, originalStoreId);
    assert.equal(card.answer, null);
  }
  await form.getByText(facts.questions[0]!.question, { exact: true }).waitFor();
  await form.getByRole('radio', { name: `${facts.answers.q1}（推荐）`, exact: true }).click();
  await form.getByText(facts.questions[1]!.question, { exact: true }).waitFor();
  await progress.waitFor({ state: 'detached' });
  await settled(2, 1, facts.firstSaved);
  assert.equal(await count(), 3);
  await form.getByRole('radio', { name: '自定义输入', exact: true }).check();
  const editor = form.getByRole('textbox', { name: '自定义输入', exact: true });
  await editor.fill(facts.answers.q2);
  assert.equal(await editor.inputValue(), facts.answers.q2);
  await form.getByRole('button', { name: '提交回答', exact: true }).click();
  await form.waitFor({ state: 'detached' });
  const sourceView = await settled(3, 0, facts.content);
  const source = await history(page, 's', originalStoreId, sourceView.session.nextSeq),
    original = source.find(
      (message) => message.role === 'tool' && message.toolCallId === 'original-ask-call',
    )!;
  assert.ok(original);
  assert.equal(original.runId, sourceRunId);
  const final = source.at(-1);
  assert.ok(final);
  assert.equal(
    final.runId,
    source.filter((message) => message.inputKind === 'interaction.answer').at(-1)!.runId,
  );
  assert.equal(final.role, 'assistant');
  assert.equal(final.status, 'complete');
  assert.equal(final.content, facts.content);
  const publication = await receipt(page, original, source);
  assert.deepEqual(
    publication.map(({ interactionId }) => interactionId).sort(),
    cards.map(({ id }) => id).sort(),
  );
  assert.deepEqual(original.sourceIds, [cards[0]!.executionId]);
  const answers = source.filter((message) => message.inputKind === 'interaction.answer');
  const runs = new Map(sourceView.runs.map((run) => [run.id, run]));
  assert.equal(runs.size, 3);
  assert.equal(new Set([sourceRunId, ...answers.map((answer) => answer.runId)]).size, 3);
  for (const answer of answers) {
    assert.ok(answer.runId && runs.has(answer.runId));
    assert.equal(answer.answerDeliveryKind, 'input.follow_up');
  }
  const executionId = await originalExecution(original);
  const originalCards = await records(page, publication);
  assert.equal(originalCards.length, 2);
  const requests = await restoredRequests(app!);
  assert.deepEqual(
    requests
      .filter(
        ({ method, path }) =>
          method === 'POST' && /^\/v1\/sessions\/s\/interactions\/[^/]+\/answer$/.test(path),
      )
      .map(({ path }) => path),
    publication.map(({ interactionId }) => `/v1/sessions/s/interactions/${interactionId}/answer`),
  );
  const panel = page.getByRole('region', { name: '会话管理', exact: true });
  await panel.getByRole('button', { name: '读取当前会话管理事实', exact: true }).click();
  await panel.getByRole('textbox', { name: '会话管理名称', exact: true }).fill('Sealed questions');
  await panel.getByRole('button', { name: '从当前所选上下文分叉', exact: true }).click();
  const openFork = panel.getByRole('button', { name: '打开已确认分叉', exact: true });
  await openFork.waitFor();
  const forkRequests = await restoredRequests(app!);
  assert.equal(
    forkRequests.filter(({ method, path }) => method === 'POST' && path === '/v1/sessions/s/fork')
      .length,
    1,
  );
  await app!.evaluate('globalThis.__restoredAudit.requests=[]');
  await openFork.click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Sealed questions', { exact: true })
    .waitFor();
  await page.getByText('问答后的原任务已完成', { exact: true }).waitFor();
  const fork = await selectedState(page, 'Sealed questions');
  forkId = fork.selection!.session.id;
  assert.notEqual(forkId, 's');
  const copies = await history(page, forkId, originalStoreId);
  assert.equal(copies.length, source.length);
  for (const [index, copy] of copies.entries()) {
    const message = source[index]!;
    const run = message.runId ? runs.get(message.runId) : undefined;
    const completedReply = message.role === 'assistant' && !message.toolCalls?.length;
    assert.deepEqual(copy.originMessage, {
      storeId: originalStoreId,
      sessionId: 's',
      messageId: message.id,
      runId: message.runId,
      ...(completedReply && {
        completedReply: true,
        turnTiming: { startedAtMs: run!.createdAt, finishedAtMs: run!.finishedAt },
      }),
    });
    assert.equal(copy.runId, null);
    assert.equal(copy.seq, message.seq);
    assert.equal(copy.content, message.content);
    assert.deepEqual(copy.toolCalls, message.toolCalls);
    assert.deepEqual(copy.sourceIds, message.sourceIds);
    assert.equal(copy.inputKind, message.inputKind);
    assert.equal(copy.originCommandId, message.originCommandId);
  }
  await receipt(page, original, copies);
  await records(page, publication, undefined, true);
  await page.locator('.agent-turn-final').getByText(facts.content, { exact: true }).waitFor();
  await assertSealedReads(new Set(runs.keys()));
  await close();
  console.log('native_restored_questionnaire: original UI answer and sealed receipt complete');
  const restored = (await (
    await fetch(`${control}/restore`, { method: 'POST', body: executionId })
  ).json()) as {
    storeId: string;
    originalStoreId: string;
  };
  assert.notEqual(restored.storeId, originalStoreId);
  assert.equal(restored.originalStoreId, originalStoreId);
  for (const cold of [false, true]) {
    page = await launch(restored.storeId);
    await select(page, 'Sealed questions');
    assert.equal((await state(page)).selection!.storeId, restored.storeId);
    assert.deepEqual(await history(page, forkId, restored.storeId), copies);
    await receipt(page, original, copies);
    await records(page, publication, undefined, true);
    await page.locator('.agent-turn-final').getByText(facts.content, { exact: true }).waitFor();
    await assertSealedReads(new Set(runs.keys()));
    await select(page, 'Other questions');
    assert.equal(await page.locator('.tool-ask-answers').count(), 0);
    for (const question of facts.questions)
      assert.equal(await page.getByText(question.question, { exact: true }).count(), 0);
    await app!.evaluate('globalThis.__restoredAudit.requests=[]');
    await select(page, 'Source questions');
    assert.deepEqual(await history(page, 's', restored.storeId), source);
    await receipt(page, original, source);
    await records(page, publication, originalCards);
    await assertNoReplay(app!, forkId);
    await close();
    console.log(
      `native_restored_questionnaire: restored ${cold ? 'cold' : 'first'} source/Fork read and owned exit`,
    );
  }
  console.log(
    JSON.stringify({
      sourceFreeInstalled: true,
      originalQuestionnaire: true,
      originalAnswersPreserved: true,
      originalReadonlyInteractionPreserved: true,
      sealedInteractionsNotInferred: true,
      sealedAndRestoredSource: true,
      explicitFork: true,
      coldRead: true,
      provider: await count(),
      originalAnswerPosts: publication.length,
      restoredBusinessPosts: 0,
      sealedSourceRunGets: 0,
      ordinaryOwnedExit: true,
    }),
  );
} catch (error) {
  if (app)
    try {
      const page = await nativeRootPage(app, 1_000);
      console.error(
        'native_restored_questionnaire_failure',
        JSON.stringify({
          selection: (await state(page)).selection?.session.id,
          audit: await app.evaluate('globalThis.__restoredAudit.requests'),
          visible: await page.locator('body').innerText(),
        }),
      );
    } catch {}
  throw error;
} finally {
  if (app)
    try {
      await app.close();
    } catch {
      app.process().kill('SIGKILL');
    }
  if (servicePid)
    try {
      process.kill(servicePid, 'SIGKILL');
    } catch {}
}
