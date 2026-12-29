import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Execution } from '@kite-ai/client';
import { _electron } from 'playwright';
import type { NativeState } from '../src/native-bridge';
import {
  cases,
  expectedRequests,
  external,
  stopped as isStopped,
} from './native-auto-approval-cases.fixture';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';

const [candidate, home, control, storeId] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];

const clarified = 'clarified';
const direct = 'workspace';
const records: {
  id: string;
  executionId: string;
  runId: string;
  status: Execution['status'];
  authorization: Execution['authorization'];
}[] = [];
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
const stopCommandIds: string[] = [];
let answerPosts = 0,
  coldReads = 0;
try {
  async function launch() {
    app = await _electron.launch({
      executablePath: join(candidate, 'electron/Electron.app/Contents/MacOS/Electron'),
      args: [join(candidate, 'app'), `--user-data-dir=${join(home, 'electron-data')}`],
      cwd: home,
      env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      chromiumSandbox: true,
      timeout: 10000,
    });
    const page = await nativeRootPage(app, 10000);
    page.setDefaultTimeout(10000);
    page.on('pageerror', (error) => console.error('auto_renderer_error', error.message));
    return page;
  }
  let page = await launch();
  let selectedId: string | undefined;
  const parentRun = (execution: Execution, executions: readonly Execution[]) => {
    if (execution.definitionId === 'files.write') return execution.runId;
    const parent = executions.find((item) => item.id === execution.parentExecutionId);
    assert.equal(parent?.definitionId, 'shell.execute');
    return parent.runId;
  };
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  async function until<T>(read: () => Promise<T>, test: (value: T) => boolean, message: string) {
    const deadline = Date.now() + 10000;
    for (;;) {
      const value = await read();
      if (test(value)) return value;
      assert.ok(Date.now() < deadline, message);
      await page.waitForTimeout(20);
    }
  }
  async function select(id: string) {
    console.log(JSON.stringify({ stage: 'select_original', id }));
    if (selectedId !== id) {
      const nav = page.getByRole('navigation', { name: '当前项目会话', exact: true });
      const target = nav.getByRole('button', { name: `Auto ${id}`, exact: true });
      const more = nav.getByRole('button', { name: '展开更多', exact: true });
      await target.or(more).first().waitFor();
      if (!(await target.isVisible()) && (await more.isVisible())) await more.click();
      await target.click();
    }
    await until(
      state,
      (value) =>
        value.selection?.storeId === storeId &&
        value.selection.session.id === id &&
        !value.selection.viewLoading &&
        !!value.selection.permissions,
      `original Session ready: ${id}`,
    );
    const hideSummary = page.getByRole('button', { name: '隐藏会话摘要', exact: true });
    if (await hideSummary.isVisible()) {
      await hideSummary.click();
      await page.getByRole('button', { name: '显示会话摘要', exact: true }).waitFor();
    }
    await page.mouse.move(20, 20);
    selectedId = id;
  }
  async function mode(index: number) {
    await page.locator('[data-permission-trigger]').click();
    await page.getByRole('menuitemradio').nth(index).click();
  }
  async function modeRead(expected: string) {
    await until(
      state,
      (value) => value.selection?.permissions?.mode.mode === expected,
      `original mode ${expected}`,
    );
    assert.equal((await state()).selection?.permissions?.mode.defaultMode, 'auto');
  }
  async function respondToFullConfirmation(name: RegExp) {
    const dialog = await until(
      async () => app!.windows().find((window) => window.url().endsWith('/global-dialog.html')),
      Boolean,
      'original global Full confirmation',
    );
    await dialog!.getByRole('alertdialog').getByRole('button', { name }).click();
  }
  async function expandRun() {
    const process = page.locator('.agent-turn-summary').first();
    await process.waitFor();
    if ((await process.getAttribute('aria-expanded')) !== 'true') await process.click();
  }
  await select('approved');
  assert.equal((await state()).selection!.permissions!.trust.trusted, false);
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await page
    .getByRole('checkbox', { name: '我已核对所显示的工作区与读取范围', exact: true })
    .check();
  await page.getByRole('button', { name: '信任所显示的范围', exact: true }).click();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  assert.equal(await page.locator('[data-permission-trigger]').isDisabled(), false);
  await mode(0);
  await modeRead('accept_edits');
  await mode(2);
  await respondToFullConfirmation(/^(Cancel|取消)$/);
  await modeRead('accept_edits');
  await mode(2);
  await respondToFullConfirmation(/^(Enable full access|启用完全访问)$/);
  await modeRead('full');
  await mode(0);
  await modeRead('accept_edits');
  await toggle.click();
  assert.equal(await (await fetch(`${control}/count`)).text(), '0');
  await app!.evaluate(() => {
    const target = globalThis as typeof globalThis & { autoAnswerPosts: number };
    target.autoAnswerPosts = 0;
    const original = target.fetch;
    target.fetch = Object.assign(
      (...args: Parameters<typeof original>) => {
        const path = new URL(args[0] instanceof Request ? args[0].url : String(args[0])).pathname;
        if (args[1]?.method === 'POST' && /\/interactions\/[^/]+\/answer$/.test(path))
          target.autoAnswerPosts++;
        return original(...args);
      },
      { preconnect: original.preconnect },
    );
  });
  for (const id of cases) {
    await select(id);
    await selectNativeFixtureModel(page, 'fixed');
    const file = id === 'manual' || external(id);
    if (id === 'manual') {
      await mode(0);
      await modeRead('accept_edits');
    } else if (id === 'approved') {
      await mode(1);
      await modeRead('auto');
    } else await modeRead('auto');
    await page
      .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
      .fill(`NATIVE AUTO ${id.toUpperCase()} original task`);
    await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
    console.log(JSON.stringify({ stage: 'original_input_sent', id }));
    const view = await state();
    console.log(
      JSON.stringify({
        stage: 'original_pending_view',
        id,
        unavailable: view.selection?.permissionUnavailable,
        runs: view.selection?.runs.map((run) => ({ id: run.id, status: run.status })),
        executions: view.selection?.executions.map((execution) => ({
          id: execution.id,
          kind: execution.kind,
          status: execution.status,
          authorization: execution.authorization,
        })),
      }),
    );
    if (id !== 'manual')
      await until(
        async () => (await fetch(`${control}/held?case=${id}`)).json(),
        Boolean,
        'original reviewer reached its held provider response',
      );
    const pending = await until(
      state,
      (value) =>
        value.selection?.executions.some(
          (execution) =>
            execution.definitionId === (file ? 'files.write' : 'shell.command') &&
            !execution.authorization?.dispatched,
        ) === true,
      'exact execution before dispatch',
    );
    const target = pending.selection!.executions.find(
      (execution) => execution.definitionId === (file ? 'files.write' : 'shell.command'),
    )!;
    assert.equal(target.originStoreId, storeId);
    assert.equal(target.sessionId, id);
    assert.equal(target.status, 'planned');
    assert.notEqual(target.authorization?.dispatched, true);
    const externalPath = join(home, file ? '' : 'workspace', `auto-${id}.txt`);
    assert.equal(existsSync(externalPath), !file);
    const runId = parentRun(target, pending.selection!.executions);
    assert.ok(pending.selection!.runs.some((run) => run.id === runId && run.isActive));
    if (id !== 'manual') {
      assert.equal(pending.selection!.interactions.length, 0);
      if (external(id)) {
        await until(
          state,
          (value) =>
            value.selection?.executions.some(
              (e) => e.id === target.id && e.authorization?.check?.status === 'running',
            ) === true,
          'external write review in progress',
        );
        await page.mouse.move(20, 20);
        const pendingReview = page
          .locator('.tool-activity')
          .getByRole('img', { name: '正在自动审批', exact: true });
        await pendingReview.waitFor();
        assert.equal(await pendingReview.count(), 1);
        assert.equal(
          await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).isVisible(),
          true,
        );
        assert.equal(await page.getByRole('region', { name: '需要人工审批' }).count(), 0);
      } else {
        await expandRun();
        await page
          .locator('.tool-activity')
          .getByText(`rm auto-${id}.txt`, { exact: true })
          .waitFor();
      }
    }
    console.log(
      JSON.stringify({
        stage: 'original_check_observed',
        id,
        executionId: target.id,
        reviewer: target.authorization?.check?.status,
      }),
    );
    await page.screenshot({ path: join(home, `auto-${id}-checking.png`) });
    const prompt = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
    if (id === 'approved') {
      const rows = page.locator('.composer-queue-row');
      const measure = async (count: number) => {
        await until(
          () => rows.count(),
          (n) => n === count,
          'queue count',
        );
        const box = await page.locator('form.composer').evaluate(async (el) => {
          await new Promise(requestAnimationFrame);
          const { height, bottom } = el.getBoundingClientRect();
          return { height, bottom, overflow: el.scrollHeight - el.clientHeight };
        });
        console.log('footer', count, box);
        assert.equal(box.overflow, 0);
        assert.ok(box.height >= 124);
        return box;
      };
      const initial = await measure(0);
      let previous = initial;
      for (const [index, name] of ['alpha', 'beta', 'gamma'].entries()) {
        await prompt.fill(`补充当前任务的 ${name} 说明，保留原任务上下文。`);
        await page.getByRole('button', { name: '排队后续输入', exact: true }).click();
        const next = await measure(index + 1);
        assert.ok(next.height > previous.height);
        assert.equal(next.bottom, initial.bottom);
        previous = next;
      }
      await page.screenshot({ path: join(home, 'auto-queue.png') });
      for (const count of [2, 1, 0]) {
        await page.getByRole('button', { name: '删除排队消息', exact: true }).last().click();
        previous = await measure(count);
      }
      assert.deepEqual(previous, initial);
    }
    if (isStopped(id)) {
      await app!.evaluate(`(() => {
        globalThis.__stopCommandId = undefined;
        if (globalThis.__trackingStop) return;
        globalThis.__trackingStop = true;
        const original = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
          const request = new Request(input, init);
          if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/commands')) {
            const command = await request.json();
            if (command.kind === 'command.cancel') globalThis.__stopCommandId = command.commandId;
          }
          return original(input, init);
        };
      })()`);
      await page.getByRole('button', { name: '停止任务', exact: true }).click();
      await until(
        state,
        (value) =>
          value.selection!.runs.some(
            (run) => run.id === runId && !run.isActive && run.status === 'cancelled',
          ),
        'original Run cancelled',
      );
      const stopped = await state();
      const original = stopped.callerSubmissions?.find(
        (row) =>
          row.scope.storeId === storeId &&
          row.scope.sessionId === id &&
          row.request.kind === 'command.cancel',
      );
      stopCommandIds.push(
        original?.request.commandId ??
          ((await app!.evaluate('globalThis.__stopCommandId')) as string),
      );
      assert.equal((await fetch(`${control}/release?case=${id}`, { method: 'POST' })).status, 200);
    } else {
      if (id !== 'manual')
        assert.equal(
          (await fetch(`${control}/release?case=${id}`, { method: 'POST' })).status,
          200,
        );
      if (id === 'manual') {
        const waiting = await until(
          state,
          (value) =>
            value.selection!.interactions.some(
              (card) => card.executionId === target.id && card.state === 'pending',
            ),
          'original fallback approval',
        );
        const card = waiting.selection!.interactions.find(
          (card) => card.executionId === target.id && card.state === 'pending',
        )!;
        assert.equal(card.sessionId, id);
        assert.equal(card.originStoreId, storeId);
        assert.equal(existsSync(externalPath), false);
        const approval = page.getByRole('region', { name: '需要人工审批', exact: true });
        await approval.getByText('写入文件', { exact: true }).waitFor();
        assert.equal(await prompt.count(), 0);
        const footer = page.locator('.conversation-footer');
        assert.equal(await footer.locator('.permission-trigger, .composer-toolbar').count(), 0);
        assert.equal(await footer.getByRole('button', { name: '停止任务' }).count(), 0);
        assert.ok(
          await footer
            .locator('.interaction-area')
            .evaluate((el) => el.scrollHeight <= el.clientHeight),
        );
        const approve = approval.getByRole('button', { name: '允许一次', exact: true });
        const deny = approval.getByRole('button', { name: '拒绝', exact: true });
        assert.ok(await approve.isEnabled());
        assert.ok(await deny.isEnabled());
        assert.equal(await approval.locator('.approval-application').count(), 0);
        await page.screenshot({ path: join(home, `auto-${id}-fallback.png`) });
        const command = approval.locator('.approval-command');
        await command.hover();
        const request = page.locator('.approval-command-tooltip code');
        await request.waitFor();
        assert.equal(await request.textContent(), externalPath);
        await page.screenshot({ path: join(home, 'auto-hover.png') });
        const bounds = (await deny.boundingBox())!;
        await page.mouse.move(bounds.x + 10, bounds.y + 10, { steps: 12 });
        await request.waitFor({ state: 'hidden' });
        await command.focus();
        await request.waitFor();
        assert.equal(await request.textContent(), externalPath);
        await page.keyboard.press('Escape');
        await approve.click();
        await approval.waitFor({ state: 'hidden' });
      }
      await until(
        state,
        (value) =>
          value.selection!.runs.some(
            (run) => run.id === runId && !run.isActive && run.status === 'completed',
          ),
        'original Run reached its exact terminal status',
      );
    }
    const finished = await state();
    const original = finished.selection!.executions.find(
      (execution) => execution.id === target.id,
    )!;
    assert.equal(original.runId, target.runId);
    if (!isStopped(id)) await page.getByText(`Original ${id} final`, { exact: true }).waitFor();
    const effects = id === 'approved' || id === 'external' || id === 'manual';
    // Session state exposes the final job status. The complete dispatch receipt is checked in the cold Store.
    assert.equal(original.status, effects ? 'succeeded' : isStopped(id) ? 'cancelled' : 'failed');
    assert.equal(existsSync(externalPath), file ? effects : !effects);
    if (external(id)) {
      assert.equal(
        await page.getByText(`Original ${id} final`, { exact: true }).count(),
        isStopped(id) ? 0 : 1,
      );
      assert.equal(finished.selection!.interactions.length, 0);
      assert.equal(await page.getByRole('region', { name: '需要人工审批' }).count(), 0);
      assert.equal(
        await page
          .locator('.tool-activity')
          .getByRole('img', { name: '正在自动审批', exact: true })
          .count(),
        0,
      );
    }
    if (file && effects)
      assert.equal(readFileSync(externalPath, 'utf8'), `Actual ${id} effect\r\n雪🙂`);
    else {
      assert.equal(finished.selection!.interactions.length, 0);
      if (!file && !effects) assert.equal(readFileSync(externalPath, 'utf8'), 'original fixture');
    }
    await page.screenshot({ path: join(home, `auto-${id}-finished.png`) });
    records.push({
      id,
      executionId: target.id,
      runId: runId!,
      status: original.status,
      authorization: original.authorization,
    });
    console.log(
      JSON.stringify({
        stage: 'original_auto_case',
        id,
        status: original.status,
        authorization: original.authorization,
      }),
    );
  }
  await select(clarified);
  await selectNativeFixtureModel(page, 'fixed');
  await modeRead('auto');
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill('NATIVE AUTO CLARIFIED original task');
  await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  const reviewHeld = async () => {
    const response = await fetch(`${control}/held?case=${clarified}`);
    assert.equal(response.status, 200);
    if (!(await response.json())) return null;
    const executions = (await state()).selection!.executions;
    const job = executions
      .filter((item) => item.definitionId === 'shell.command' && item.status === 'planned')
      .at(-1);
    return job ? { executionId: job.id, runId: parentRun(job, executions) } : null;
  };
  const releaseReview = async () => {
    assert.equal(
      (await fetch(`${control}/release?case=${clarified}`, { method: 'POST' })).status,
      200,
    );
  };
  const rejected = (await until(reviewHeld, Boolean, 'review before the user answered'))!;
  const path = join(home, 'workspace', 'auto-clarified.txt');
  assert.equal(existsSync(path), true);
  await releaseReview();
  const waiting = await until(
    state,
    (value) =>
      value.selection?.interactions.some(
        (card) => card.kind === 'question' && card.state === 'pending',
      ) === true,
    'original clarification questionnaire visible',
  );
  const question = waiting.selection!.interactions.find(
    (card) => card.kind === 'question' && card.state === 'pending',
  )!;
  assert.equal(question.runId, rejected.runId);
  assert.equal(existsSync(path), true);
  assert.equal(
    waiting.selection!.executions.find((item) => item.id === rejected.executionId)?.status,
    'failed',
  );
  await page.getByText('May I remove the selected copy?', { exact: true }).waitFor();
  const choice = page.getByRole('radio', { name: 'Remove the selected copy', exact: true });
  assert.equal(await choice.isChecked(), false);
  await page.screenshot({ path: join(home, 'auto-clarified-question.png') });
  await page.getByText('Awaiting clarification', { exact: true }).waitFor();
  await until(
    state,
    (value) =>
      value.selection?.runs.some(
        (run) => run.id === rejected.runId && run.status === 'completed',
      ) === true,
    'original Run completed before the independent answer',
  );
  await choice.click();
  const approved = (await until(
    reviewHeld,
    (value) => value != null && value.executionId !== rejected.executionId,
    'new review after the recorded answer',
  ))!;
  assert.notEqual(approved.runId, rejected.runId);
  await choice.waitFor({ state: 'hidden' });
  const saved = await until(
    state,
    (value) =>
      value.selection?.executions.some(
        (item) => item.id === question.executionId && item.status === 'succeeded',
      ) === true && value.selection.executions.some((item) => item.id === approved.executionId),
    'the completed questionnaire and its subsequent review are visible',
  );
  assert.ok(
    !saved.selection!.interactions.some(
      (card) => card.id === question.id && card.state === 'pending',
    ),
  );
  const pendingApproval = saved.selection!.executions.find(
    (item) => item.id === approved.executionId,
  );
  assert.equal(pendingApproval?.status, 'planned');
  assert.notEqual(pendingApproval.authorization?.dispatched, true);
  assert.equal(existsSync(path), true);
  await page.screenshot({ path: join(home, 'auto-clarified-checking.png') });
  await releaseReview();
  await page.getByText('Original clarified final', { exact: true }).waitFor();
  assert.equal(await page.getByText('Original clarified final', { exact: true }).count(), 1);
  assert.equal(existsSync(path), false);
  await page.screenshot({ path: join(home, 'auto-clarified-finished.png') });
  const clarification = {
    rejectedId: rejected.executionId,
    originalRunId: rejected.runId,
    questionId: question.executionId,
    interactionId: question.id,
    approvedId: approved.executionId,
    runId: approved.runId,
  };
  console.log(JSON.stringify({ stage: 'clarification_answer_reviewed', ...clarification }));
  await select(direct);
  await selectNativeFixtureModel(page, 'fixed');
  await modeRead('auto');
  const workspacePath = join(home, 'workspace', 'auto-workspace.txt');
  const draft = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
  const task = 'NATIVE AUTO WORKSPACE original task';
  const reviewStatus = () =>
    page.locator('.tool-activity').getByRole('img', { name: /自动审核|自动审批/ });
  const directFinal = () => page.getByText('Original workspace final', { exact: true });
  assert.equal(existsSync(workspacePath), false);
  await draft.fill(task);
  await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
  await page.getByText(task, { exact: true }).waitFor();
  const directDone = await until(
    async () => {
      const view = (await state()).selection!;
      assert.equal(view.interactions.length, 0);
      assert.equal(await reviewStatus().count(), 0);
      assert.ok(view.executions.every((entry) => !entry.authorization?.check));
      return view;
    },
    (view) => view.runs.some((run) => !run.isActive && run.status === 'completed'),
    'ordinary workspace write completed in Auto',
  );
  const [write] = directDone.executions.filter((execution) => execution.kind === 'tool');
  assert.equal(directDone.executions.filter((execution) => execution.kind === 'tool').length, 1);
  assert.equal(write?.status, 'succeeded');
  assert.equal(readFileSync(workspacePath, 'utf8'), 'Actual workspace effect\r\n雪🙂');
  await directFinal().waitFor();
  await expandRun();
  const created = page.locator('.tool-activity').getByText('已创建文件', { exact: true });
  await created.waitFor();
  assert.equal(await created.count(), 1);
  assert.equal(await reviewStatus().count(), 0);
  assert.equal(await directFinal().count(), 1);
  await page.screenshot({ path: join(home, 'auto-workspace-finished.png') });
  records.push({
    id: direct,
    executionId: write!.id,
    runId: write!.runId!,
    status: write!.status,
    authorization: write!.authorization,
  });
  console.log(JSON.stringify({ stage: 'workspace_write_without_review', status: write?.status }));
  answerPosts = await app!.evaluate(
    () => (globalThis as typeof globalThis & { autoAnswerPosts: number }).autoAnswerPosts,
  );
  assert.equal(answerPosts, 2);
  const beforeCold = await (await fetch(`${control}/count`)).text();
  assert.equal(beforeCold, String(expectedRequests));
  await app!.evaluate(({ app }) => app.quit());
  await app!.close();
  app = undefined;
  page = await launch();
  selectedId = undefined;
  for (const record of records) {
    await select(record.id);
    const original = (await state()).selection!.executions.find(
      (execution) => execution.id === record.executionId,
    )!;
    assert.equal(original.status, record.status);
    assert.equal(original.sessionId, record.id);
    assert.deepEqual(original.authorization, record.authorization);
    if (record.id === direct) {
      await directFinal().waitFor();
      assert.equal(await reviewStatus().count(), 0);
      assert.equal(await directFinal().count(), 1);
    } else if (!isStopped(record.id)) {
      await page.getByText(`Original ${record.id} final`, { exact: true }).waitFor();
    }
    if (external(record.id)) {
      if (isStopped(record.id)) await page.getByText('你已停止', { exact: true }).waitFor();
      const labels = await reviewStatus().evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('aria-label')),
      );
      console.log(JSON.stringify({ stage: 'restored_check', id: record.id, labels }));
      if (isStopped(record.id)) assert.deepEqual(labels, ['自动审批已停止']);
      assert.equal(
        await page
          .locator('.tool-activity')
          .getByRole('img', { name: '正在自动审批', exact: true })
          .count(),
        0,
      );
      assert.equal(
        await page.getByText(`Original ${record.id} final`, { exact: true }).count(),
        isStopped(record.id) ? 0 : 1,
      );
      assert.equal(await page.getByRole('region', { name: '需要人工审批' }).count(), 0);
      assert.equal(existsSync(join(home, `auto-${record.id}.txt`)), record.id === 'external');
      await page.screenshot({ path: join(home, `auto-${record.id}-cold.png`) });
    }
    coldReads++;
  }
  await select(clarified);
  assert.equal(
    (await state()).selection!.executions.find((item) => item.id === clarification.questionId)
      ?.status,
    'succeeded',
  );
  assert.equal(await page.getByText('Original clarified final', { exact: true }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '提交回答', exact: true }).count(), 0);
  await page.screenshot({ path: join(home, 'auto-clarified-cold.png') });
  coldReads++;
  assert.equal(await (await fetch(`${control}/count`)).text(), beforeCold);
  await app!.evaluate(({ app }) => app.quit());
  await app!.close();
  app = undefined;
  writeFileSync(
    join(home, 'auto-report.json'),
    JSON.stringify({ records, stopCommandIds, clarification, answerPosts, coldReads }),
  );
  console.log(
    JSON.stringify({
      stage: 'original_auto_cold',
      answerPosts,
      coldReads,
      providerCalls: Number(beforeCold),
    }),
  );
} catch (error) {
  console.error('original_auto_driver_failure', error);
  if (app) {
    const root = await nativeRootPage(app, 1000).catch(() => undefined);
    if (root) {
      const failed = await root
        .evaluate(
          async () =>
            (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
        )
        .catch(() => undefined);
      console.error(
        'auto state',
        JSON.stringify({
          runs: failed?.selection?.runs.map((item) => [item.id, item.status, item.isActive]),
          executions: failed?.selection?.executions.map((item) => [
            item.id,
            item.definitionId,
            item.status,
            item.runId,
            item.parentExecutionId,
          ]),
        }),
      );
      const text = await root
        .locator('body')
        .innerText({ timeout: 1000 })
        .catch(() => '');
      console.error('original_auto_visible_state', text.slice(-2000));
      await root
        .screenshot({ path: join(home, 'auto-failure.png'), timeout: 3000 })
        .catch(() => {});
    }
  }
  for (const id of [...cases, clarified])
    await fetch(`${control}/release?case=${id}`, { method: 'POST' }).catch(() => {});
  throw error;
} finally {
  if (app) {
    // Failure cleanup acknowledges only this isolated fixture's pending-work
    // quit confirmation; business assertions have already failed above.
    await app
      .evaluate(({ app, dialog }) => {
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
        app.quit();
      })
      .catch(() => {});
    await app.close().catch(() => {});
  }
}
