import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import type { Execution, Message } from '@kite-ai/client';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';

const [launcher, home, control, originalStoreId, serviceRuntime, serviceEntry] = process.argv.slice(
    2,
  ) as [string, string, string, string, string, string],
  facts = (await (await fetch(`${control}/facts`)).json()) as {
    content: string;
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
async function launch() {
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
  // Observe the actual SDK response; never substitute HTTP facts or Main/renderer consumers.
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__questionAudit={requests:[],executions:[]};globalThis.fetch=async(input,init)=>{const request=new Request(input,init);const path=new URL(request.url).pathname;globalThis.__questionAudit.requests.push(request.method+' '+path);const response=await original(input,init);if(response.ok&&request.method==='GET'&&path.startsWith('/v1/executions/'))globalThis.__questionAudit.executions.push(await response.clone().json());return response;};})()`,
  );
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
async function receipt(
  page: import('playwright').Page,
  original: Message,
  scope: 'source' | 'sealed' = 'source',
) {
  const process = page.getByRole('button', { name: /展开本轮处理过程/ });
  if (await process.count()) await process.click();
  for (const group of await page.locator('.tool-activity-aggregate > .tool-activity-summary').all())
    if ((await group.getAttribute('aria-expanded')) === 'false') await group.click();
  const name = scope === 'sealed' ? '询问用户 · 2 项 · 成功' : '询问了用户 · 成功';
  const row = page.getByRole('article', { name, exact: true });
  await row.waitFor();
  const summary = row.locator('.tool-activity-summary');
  if ((await summary.getAttribute('aria-expanded')) !== 'true') await summary.click();
  await row.locator('.tool-ask-text').first().waitFor();
  assert.deepEqual(
    await row.locator('.tool-ask-text').allTextContents(),
    facts.questions.map(
      (question, index) => `${question.question}：${facts.answers[index === 0 ? 'q1' : 'q2']}`,
    ),
  );
  assert.equal(await page.getByRole('form', { name: 'Questionnaire' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '提交回答', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '取消回答', exact: true }).count(), 0);
  const audit = (await app!.evaluate('globalThis.__questionAudit')) as {
      requests: string[];
      executions: Execution[];
    },
    execution = audit.executions.find((entry) => entry.id === original.sourceIds![0])!;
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
  assert.deepEqual(JSON.parse(original.content).answers, facts.answers);
  assert.equal(await count(), 2);
}
async function records(
  page: import('playwright').Page,
  expected?: { id: string; answer: string; body: string[] },
  sealed = false,
) {
  await openTools(page);
  const details = page.locator('details[data-interaction-history]');
  if ((await details.getAttribute('open')) === null) await details.locator('> summary').click();
  const panel = page.getByRole('region', { name: '交互记录', exact: true });
  await panel.getByText(`已完整读取 ${sealed ? 0 : 1} 项交互记录。`, { exact: true }).waitFor();
  const cards = panel.locator('[data-interaction-id]');
  assert.equal(await cards.count(), sealed ? 0 : 1);
  let saved: { id: string; answer: string; body: string[] } | undefined;
  if (!sealed) {
    const card = cards.first();
    await card.locator('> summary').click();
    const answer = (await card.locator('[data-saved-answer]').textContent())!;
    saved = {
      id: (await card.getAttribute('data-interaction-id'))!,
      answer,
      body: await card.locator('pre').allTextContents(),
    };
    assert.deepEqual(JSON.parse(answer), {
      kind: 'question',
      answers: { q1: 'q1-o1', q2: { text: facts.answers.q2 } },
    });
    for (const question of facts.questions)
      assert.ok(saved.body.some((text) => text.includes(question.question)));
    await card.getByText('本次执行已接收该回答；这不表示执行成功。', { exact: true }).waitFor();
    if (expected) {
      assert.deepEqual(saved, expected);
      await card.getByText('恢复历史，只读。', { exact: true }).waitFor();
    }
    assert.equal(await card.getByRole('button', { name: '提交回答', exact: true }).count(), 0);
    for (const button of await card.getByRole('button').all())
      assert.equal(await button.isDisabled(), true);
  }
  await details.locator('> summary').click();
  await panel.waitFor({ state: 'detached' });
  return saved;
}
async function noWrites(sealed = false) {
  const requests = (await app!.evaluate('globalThis.__questionAudit.requests')) as string[];
  // Current activation reconciles only each explicitly selected Session; it creates no business work.
  const reconciliation = new Set(
    ['s', 'other', forkId]
      .filter(Boolean)
      .map((id) => `POST /v1/sessions/${encodeURIComponent(id)}/reconcile`),
  );
  assert.deepEqual(
    requests.filter((entry) => !entry.startsWith('GET ') && !reconciliation.has(entry)),
    [],
  );
  if (sealed)
    assert.deepEqual(
      requests.filter((entry) => entry.startsWith('GET /v1/runs/')),
      [],
    );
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
  await app!.evaluate('globalThis.__questionAudit.requests=[]');
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill('沿原 PC 问卷填写并保存回答');
  await selectNativeFixtureModel(page, 'fixed');
  await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  await page.getByRole('form', { name: 'Questionnaire' }).waitFor();
  await page.getByRole('radio', { name: facts.answers.q1, exact: true }).check();
  await page.getByRole('button', { name: '下一题', exact: true }).click();
  await page
    .getByRole('navigation', { name: '题目导航' })
    .getByText('2/2', { exact: true })
    .waitFor();
  await page.getByRole('radio', { name: '自定义输入', exact: true }).check();
  await page.getByRole('textbox', { name: '自定义输入', exact: true }).fill(facts.answers.q2);
  assert.equal(
    await page.getByRole('textbox', { name: '自定义输入', exact: true }).inputValue(),
    facts.answers.q2,
  );
  await page.getByRole('button', { name: '提交回答', exact: true }).click();
  await page.getByRole('form', { name: 'Questionnaire' }).waitFor({ state: 'detached' });
  await page.locator('.agent-turn-final').getByText(facts.content, { exact: true }).waitFor();
  // The history feed can paint the final reply before Main's selected View reaches that Run.
  const sourceView = (
    await selectedState(page, 'Source questions', (selection) => {
      const [run] = selection.runs;
      return (
        selection.storeId === originalStoreId &&
        selection.session.id === 's' &&
        !selection.permissionUnavailable &&
        selection.runs.length === 1 &&
        run?.originStoreId === originalStoreId &&
        run.sessionId === 's' &&
        !run.isActive &&
        run.status === 'completed'
      );
    })
  ).selection!;
  const sourceRunId = sourceView.runs[0]!.id;
  const source = await history(page, 's', originalStoreId, sourceView.session.nextSeq),
    original = source.find(
      (message) => message.role === 'tool' && message.toolCallId === 'original-ask-call',
    )!;
  assert.ok(original);
  assert.equal(original.runId, sourceRunId);
  const final = source.at(-1);
  assert.ok(final);
  assert.equal(final.runId, sourceRunId);
  assert.equal(final.role, 'assistant');
  assert.equal(final.status, 'complete');
  assert.equal(final.content, facts.content);
  await receipt(page, original);
  const originalCard = await records(page);
  assert.ok(originalCard);
  const requests = (await app!.evaluate('globalThis.__questionAudit.requests')) as string[];
  assert.equal(
    requests.filter((entry) => /^POST \/v1\/sessions\/s\/interactions\/[^/]+\/answer$/.test(entry))
      .length,
    1,
  );
  const panel = page.getByRole('region', { name: '会话管理', exact: true });
  await panel.getByRole('button', { name: '读取当前会话管理事实', exact: true }).click();
  await panel.getByRole('textbox', { name: '会话管理名称', exact: true }).fill('Sealed questions');
  await panel.getByRole('button', { name: '从当前所选上下文分叉', exact: true }).click();
  const openFork = panel.getByRole('button', { name: '打开已确认分叉', exact: true });
  await openFork.waitFor();
  const forkRequests = (await app!.evaluate('globalThis.__questionAudit.requests')) as string[];
  assert.equal(forkRequests.filter((entry) => entry === 'POST /v1/sessions/s/fork').length, 1);
  await app!.evaluate('globalThis.__questionAudit.requests=[]');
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
    assert.deepEqual(copy.originMessage, {
      storeId: originalStoreId,
      sessionId: 's',
      messageId: message.id,
      runId: message.runId,
    });
    assert.equal(copy.runId, null);
    assert.equal(copy.seq, message.seq);
    assert.equal(copy.content, message.content);
    assert.deepEqual(copy.toolCalls, message.toolCalls);
  }
  await receipt(page, original, 'sealed');
  await records(page, undefined, true);
  assert.equal(await page.locator('.agent-turn-final').count(), 0);
  await noWrites(true);
  await close();
  console.log('native_restored_questionnaire: original UI answer and sealed receipt complete');
  const restored = (await (await fetch(`${control}/restore`, { method: 'POST' })).json()) as {
    storeId: string;
    originalStoreId: string;
  };
  assert.notEqual(restored.storeId, originalStoreId);
  assert.equal(restored.originalStoreId, originalStoreId);
  for (const cold of [false, true]) {
    page = await launch();
    await select(page, 'Sealed questions');
    assert.equal((await state(page)).selection!.storeId, restored.storeId);
    assert.deepEqual(await history(page, forkId, restored.storeId), copies);
    await receipt(page, original, 'sealed');
    await records(page, undefined, true);
    assert.equal(await page.locator('.agent-turn-final').count(), 0);
    await noWrites(true);
    await select(page, 'Other questions');
    assert.equal(await page.locator('.tool-ask-answers').count(), 0);
    await app!.evaluate('globalThis.__questionAudit.requests=[]');
    await select(page, 'Source questions');
    assert.deepEqual(await history(page, 's', restored.storeId), source);
    await receipt(page, original);
    await records(page, originalCard);
    await noWrites();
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
      originalAnswerPosts: 1,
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
          audit: await app.evaluate('globalThis.__questionAudit.requests'),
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
