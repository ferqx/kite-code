import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron } from 'playwright';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeDraft, NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';
import { promptText } from './prompt-editor-text.fixture';

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [candidate, home, control, storeId, observer, electronExecutable, serviceEntry] =
  process.argv.slice(2) as [string, string, string, string, string, string, string];
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
let childPid: number | undefined;
const startedAt = performance.now();
type TextInputEvent = {
  type: string;
  target: string;
  text?: string;
  value?: unknown;
  disabled?: unknown;
  trusted: boolean;
  focused: boolean;
  time: number;
};
try {
  app = await _electron.launch({
    executablePath: electronExecutable,
    args: [
      '-r',
      observer,
      join(candidate, 'app'),
      `--user-data-dir=${join(home, 'electron-data')}`,
    ],
    cwd: home,
    env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    timeout: 10000,
  });
  const page = await nativeRootPage(app, 10000);
  await page.bringToFront();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => console.error('questionnaire_renderer_error', error.message));
  await page.evaluate(() => {
    const target = window as typeof window & { questionnaireEvents: TextInputEvent[] };
    target.questionnaireEvents = [];
    for (const type of ['input', 'change', 'click', 'submit'])
      document.addEventListener(
        type,
        (event) => {
          const element = event.target as HTMLElement;
          if (
            !element
              .closest('form')
              ?.querySelector('[role="textbox"][aria-label="当前会话私有草稿"]')
          )
            return;
          target.questionnaireEvents.push({
            type,
            target: element.tagName,
            text: element.textContent?.slice(0, 160),
            value: 'value' in element ? element.value : undefined,
            disabled: 'disabled' in element ? element.disabled : undefined,
            trusted: event.isTrusted,
            focused: document.hasFocus(),
            time: performance.now(),
          });
          if (target.questionnaireEvents.length > 16) target.questionnaireEvents.shift();
        },
        true,
      );
  });
  await selectNativeFixtureSession(page, 'Question A', 'a');
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Question A', { exact: true })
    .waitFor();
  await openSessionTools(page);
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  assert.equal((await state()).selection?.storeId, storeId);
  const children = nativeServicePids(app.process().pid!, electronExecutable, serviceEntry);
  assert.equal(children.length, 1);
  childPid = children[0]!;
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
    { generation: 1, storeId: storeId, sessionId: 'a', workspaceId: 'w' },
  );
  // Main completion precedes the renderer's watch publication and history read.
  await page.getByText('当前模式：accept_edits；默认模式：auto', { exact: true }).waitFor();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  // Observe actual HTTP submissions without changing their responses or authority.
  await app.evaluate(() => {
    const target = globalThis as typeof globalThis & {
      questionnairePosts: number;
      answerIds: Record<string, string>;
    };
    target.questionnairePosts = 0;
    target.answerIds = {};
    const original = target.fetch;
    target.fetch = Object.assign(
      (...args: Parameters<typeof original>) => {
        const [input, init] = args;
        const match = /\/interactions\/([^/]+)\/answer$/.exec(new URL(String(input)).pathname);
        if (init?.method === 'POST' && match) {
          target.questionnairePosts++;
          target.answerIds[decodeURIComponent(match[1]!)] = JSON.parse(String(init.body)).commandId;
        }
        return original(...args);
      },
      { preconnect: original.preconnect },
    );
  });
  const posts = () =>
    app!.evaluate(
      () => (globalThis as typeof globalThis & { questionnairePosts: number }).questionnairePosts,
    );
  async function select(name: 'Question A' | 'Question B') {
    await page.bringToFront();
    await selectNativeFixtureSession(page, name, name === 'Question A' ? 'a' : 'b');
    await page.locator('.session-header .breadcrumb').getByText(name, { exact: true }).waitFor();
  }
  async function completed(runId: string) {
    const deadline = Date.now() + 10000;
    for (;;) {
      const current = await state();
      if (current.selection?.runs.some((run) => run.id === runId && run.status === 'completed'))
        return;
      assert.ok(Date.now() < deadline, 'original Run did not complete');
      await page.waitForTimeout(20);
    }
  }
  async function start(content: string, originalDraft: string, modelRequest: number) {
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
    await page.evaluate(() => {
      (window as typeof window & { questionnaireEvents: TextInputEvent[] }).questionnaireEvents =
        [];
    });
    const input = page.getByRole('textbox', { name: '当前会话私有草稿' });
    await input.fill(content);
    assert.equal(await promptText(input), content);
    await selectNativeFixtureModel(page, 'fixed');
    await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
    assert.equal(
      await page.evaluate(
        () =>
          (
            window as typeof window & { questionnaireEvents: TextInputEvent[] }
          ).questionnaireEvents.filter((event) => event.type === 'submit').length,
      ),
      1,
    );
    const deadline = Date.now() + 10000;
    while (Number(await (await fetch(`${control}/count`)).text()) !== modelRequest) {
      assert.ok(Date.now() < deadline, 'original Model request was not received');
      await page.waitForTimeout(20);
    }
    await input.fill(originalDraft);
    assert.equal(await promptText(input), originalDraft);
    // The existing explicit private draft save is the cross-session Main draft contract.
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
    await page.getByRole('button', { name: '保留草稿', exact: true }).click();
    const savedDeadline = Date.now() + 10000;
    for (;;) {
      const saved = await page.evaluate(
        async () =>
          (await window.kiteNative!.request({
            method: 'draft.read',
            generation: 1,
            sessionId: 'a',
          })) as NativeDraft | null,
      );
      if (saved?.content === originalDraft) break;
      assert.ok(Date.now() < savedDeadline, 'original Main draft was not saved');
      await page.waitForTimeout(20);
    }
    assert.equal((await fetch(`${control}/continue?request=${modelRequest}`)).status, 200);
    await page.getByRole('form', { name: '问题表单' }).waitFor();
    const cards = (await state()).selection!.interactions.filter(
      (value) => value.kind === 'question' && value.state === 'pending',
    );
    assert.equal(cards.length, 3);
    for (const card of cards) {
      assert.equal(card.definitionId, 'ask_user');
      assert.equal(card.runId, cards[0]!.runId);
      assert.equal(card.executionId, cards[0]!.executionId);
    }
    assert.equal(await page.getByRole('button', { name: '停止原命令', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: /^取消原申请/ }).count(), 0);
    assert.equal(await page.getByRole('button', { name: /^停止原 Job/ }).count(), 0);
    assert.equal(await promptText(input), originalDraft);
    await completed(cards[0]!.runId!);
    await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).waitFor();
    assert.equal(await input.isEditable(), true);
    assert.equal(await promptText(input), originalDraft);
    const choices = page.locator('.questionnaire-content:visible');
    await choices.locator('.questionnaire-choice').last().waitFor();
    assert.ok(await choices.evaluate((list) => list.scrollHeight <= list.clientHeight + 1));
    return ['q1', 'q2', 'q3'].map((questionId) => {
      const card = cards.find(
        (item) =>
          (item.request as { schema: { oneOf: { required: string[] }[] } }).schema.oneOf[0]!
            .required[0] === questionId,
      );
      assert.ok(card);
      return card;
    });
  }
  const mainDraft = '  原主草稿🙂\n保留空格  ';
  const first = await start('Complete original Native questionnaire', mainDraft, 1);
  const questionProgress = page.getByRole('navigation', { name: '题目导航' });
  assert.equal(await page.getByRole('radio', { checked: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '提交回答', exact: true }).count(), 0);
  const firstChoice = page.getByRole('radio', { name: 'Alpha（推荐）', exact: true });
  await page
    .locator('.questionnaire-choice')
    .filter({ has: firstChoice })
    .getByText('Alpha（推荐）', { exact: true })
    .waitFor();
  const description = await firstChoice.getAttribute('aria-describedby');
  assert.ok(description);
  const descriptionText = page.locator(`[id="${description}"]`);
  assert.equal(await descriptionText.isVisible(), false);
  const information = page.getByRole('button', { name: 'Alpha（推荐）的说明' });
  const baseline = await information.evaluate((button) => {
    const row = button.closest('.questionnaire-choice')!;
    const bounds = row.getBoundingClientRect();
    const style = getComputedStyle(row);
    const expected = bounds.top + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
    const icon = button.querySelector('svg')!.getBoundingClientRect();
    return Math.abs(icon.top + icon.height / 2 - expected);
  });
  assert.ok(baseline <= 1, `Question choice info icon is off the first line by ${baseline}px`);
  const tooltip = page.locator('.questionnaire-choice-tooltip');
  await information.hover();
  await tooltip.waitFor();
  assert.equal(
    await tooltip.evaluate((element) => element.firstChild?.textContent),
    'Full original description\nUnicode 尾部',
  );
  await page.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'hidden' });
  assert.equal(await firstChoice.isChecked(), false);
  await page.getByRole('button', { name: '下一题', exact: true }).click();
  await questionProgress.getByText('2/3', { exact: true }).waitFor();
  await page.getByRole('button', { name: '下一题', exact: true }).click();
  await questionProgress.getByText('3/3', { exact: true }).waitFor();
  assert.equal(await page.getByText(/还有\s*\d+\s*题待答/).count(), 0);
  assert.equal(await page.getByRole('button', { name: '提交回答', exact: true }).count(), 0);
  await page.getByText('自定义输入', { exact: true }).filter({ visible: true }).click();
  const custom = page.getByRole('textbox', { name: '自定义输入', exact: true });
  assert.equal(await custom.evaluate((input) => input === input.ownerDocument.activeElement), true);
  await custom.fill(' \n ');
  assert.equal(
    await page.getByRole('button', { name: '提交回答', exact: true }).isDisabled(),
    true,
  );
  assert.equal(await posts(), 0);
  const text = '  q3-o1🙂é\n保持 空格  ';
  await custom.fill(text);
  await select('Question B');
  await page.getByRole('form', { name: '问题表单' }).waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('form', { name: '问题表单' }).count(), 0);
  await select('Question A');
  await questionProgress.getByText('1/3', { exact: true }).waitFor();
  await page.getByRole('button', { name: '上一题', exact: true }).click();
  assert.equal(
    await page.getByRole('textbox', { name: '自定义输入', exact: true }).inputValue(),
    text,
  );
  await questionProgress.getByText('3/3', { exact: true }).waitFor();
  async function settled(pending: number, answered: number, requests: number) {
    const end = Date.now() + 10000;
    for (;;) {
      const current = (await state()).selection!;
      if (
        current.interactions.filter((c) => c.state === 'pending').length === pending &&
        current.runs.filter((r) => r.status === 'completed').length ===
          requests - (answered > 3 ? 2 : 1)
      )
        break;
      assert(Date.now() < end, 'answer did not settle');
      await page.waitForTimeout(20);
    }
    assert.equal(await posts(), answered);
    assert.equal(Number(await (await fetch(control + '/count')).text()), requests);
  }
  await page.getByRole('button', { name: '上一题', exact: true }).click();
  await questionProgress.getByText('2/3', { exact: true }).waitFor();
  assert.equal(await posts(), 0);
  await page.getByRole('radio', { name: 'q1-o1（推荐）', exact: true }).click();
  await settled(2, 1, 3);
  await questionProgress.getByText('2/2', { exact: true }).waitFor();
  assert.equal(await custom.inputValue(), text);
  await page.getByRole('button', { name: '上一题', exact: true }).click();
  await firstChoice.click();
  await settled(1, 2, 4);
  assert.equal(await questionProgress.count(), 0);
  assert.equal(await custom.inputValue(), text);
  await page.getByRole('button', { name: '提交回答', exact: true }).click();
  await settled(0, 3, 5);
  await page.getByRole('form', { name: '问题表单' }).waitFor({ state: 'detached' });
  assert.equal(
    await promptText(page.getByRole('textbox', { name: '当前会话私有草稿' })),
    mainDraft,
  );
  const cancelDraft = '  取消问卷前的主草稿\n雪🙂  ';
  const second = await start(
    '新任务：Cancel only this Native questionnaire and continue its task',
    cancelDraft,
    6,
  );
  assert.notEqual(second[0]!.runId, first[0]!.runId);
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: '跳过', exact: true }).click();
    await settled(2 - i, 4 + i, 7);
  }
  await page.getByRole('form', { name: '问题表单' }).waitFor({ state: 'detached' });
  assert.equal(
    await promptText(page.getByRole('textbox', { name: '当前会话私有草稿' })),
    cancelDraft,
  );
  const answerIds = await app.evaluate(
    () => (globalThis as typeof globalThis & { answerIds: Record<string, string> }).answerIds,
  );
  const cards = [...first, ...second].map((card) => {
    const commandId = answerIds[card.id];
    assert.ok(commandId);
    return {
      id: card.id,
      runId: card.runId,
      executionId: card.executionId,
      commandId,
    };
  });
  await select('Question B');
  await select('Question A');
  assert.equal(await posts(), 6);
  assert.equal(await (await fetch(`${control}/count`)).text(), '7');
  const owned = app;
  const exit = new Promise<void>((resolve) => owned.process().once('exit', () => resolve()));
  await owned.evaluate(({ app }) => app.quit());
  await exit;
  app = undefined;
  assert.throws(() => process.kill(childPid!, 0));
  writeFileSync(
    join(home, 'questionnaire-report.json'),
    JSON.stringify({ cards, posts: 6, childPid }),
  );
  childPid = undefined;
  console.log(
    JSON.stringify({
      sourceFree: true,
      defaultService: true,
      answered: 3,
      informationCancelled: 3,
      providerRequests: 7,
      originalRunsCompleted: 2,
    }),
  );
} catch (error) {
  const failureAtDriverMs = performance.now() - startedAt;
  console.error('questionnaire_failure_time', JSON.stringify({ failureAtDriverMs }));
  if (app)
    try {
      const page = await nativeRootPage(app, 1000);
      const stateRequestedAtDriverMs = performance.now() - startedAt;
      const sampledState = await page.evaluate(async () => {
        const current = (await window.kiteNative!.request({
          method: 'state',
          generation: 1,
        })) as NativeState;
        return {
          generation: current.generation,
          historyEpoch: current.historyEpoch,
          directory: current.directory
            ? {
                storeId: current.directory.storeId,
                unavailable: current.directory.unavailable === true,
                workspaces: current.directory.workspaces.length,
                sessions: current.directory.sessions.length,
              }
            : null,
          startup: {
            busy: document
              .querySelector('main[aria-label="kite 启动页"]')
              ?.getAttribute('aria-busy'),
            error: document.querySelector('[role="alert"]')?.textContent,
          },
          session: current.selection?.session.id,
          runs: current.selection?.runs.map((run) => ({ id: run.id, status: run.status })),
          interactions: current.selection?.interactions.map((card) => ({
            id: card.id,
            revision: card.revision,
            state: card.state,
          })),
          answers: current.interactionSubmissions.map((row) => ({
            commandId: row.intent.commandId,
            phase: row.phase,
          })),
          inputSubmissions: current.inputSubmissions.map((row) => ({
            commandId: row.intent.commandId,
            phase: row.phase,
          })),
          events: (window as typeof window & { questionnaireEvents: TextInputEvent[] })
            .questionnaireEvents,
          draft: document.querySelector('textarea')?.value,
          focused: document.hasFocus(),
          active: document.activeElement?.outerHTML,
        };
      });
      const stateCompletedAtDriverMs = performance.now() - startedAt;
      const earlyObservation = await app
        .evaluate(
          () =>
            (
              globalThis as typeof globalThis & {
                nativeStartupEarlyObservation?: {
                  installedAtMainMs: number;
                  capacity: number;
                  overflow: number;
                  records: unknown[];
                };
              }
            ).nativeStartupEarlyObservation ?? null,
        )
        .catch(() => null);
      console.error(
        'questionnaire_actual_failure',
        JSON.stringify({
          failureAtDriverMs,
          stateRequestedAtDriverMs,
          stateCompletedAtDriverMs,
          traceReadCompletedAtDriverMs: performance.now() - startedAt,
          startupObservation: {
            installation: earlyObservation ? 'before_main_module' : 'unavailable',
            endBoundary: 'response_headers',
            ...earlyObservation,
          },
          state: sampledState,
          visible: await page.locator('body').innerText(),
        }),
      );
      await page.screenshot({
        path: join(home, 'kite-native-questionnaire-window-failure-20261006.png'),
        fullPage: true,
      });
    } catch (diagnostic) {
      console.error('questionnaire_diagnostic_unavailable', diagnostic);
    }
  throw error;
} finally {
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
