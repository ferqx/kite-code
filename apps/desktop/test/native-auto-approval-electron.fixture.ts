import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Execution } from '@kite-ai/client';
import { _electron } from 'playwright';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';

const [candidate, home, control, storeId] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
const cases = ['approved', 'rejected', 'manual', 'unavailable', 'stopped'] as const;
const clarified = 'clarified';
const direct = 'workspace';
const records: {
  id: string;
  executionId: string;
  runId: string;
  authorization: Execution['authorization'];
}[] = [];
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
let stopCommandId = '';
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
  async function label(text: string) {
    const heading = page
      .locator('.tool-activity')
      .getByRole('img', { name: text, exact: true })
      .first();
    await until(
      async () => {
        if (await heading.isVisible()) return true;
        await expandRun();
        const collapsed = page
          .locator(
            '.conversation-trace-trigger[aria-expanded="false"], .tool-activity-summary[aria-expanded="false"]',
          )
          .first();
        if (await collapsed.isVisible()) await collapsed.click();
        return heading.isVisible();
      },
      Boolean,
      `original approval label: ${text}`,
    );
    await heading.scrollIntoViewIfNeeded();
    // A nonzero child box can still be clipped by the expanding Turn. Observe
    // the actual visible row before taking evidence or advancing its permission gate.
    await until(
      () =>
        heading.evaluate((element) => {
          const box = element.getBoundingClientRect();
          let top = Math.max(0, box.top),
            bottom = Math.min(window.innerHeight, box.bottom);
          for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            if (getComputedStyle(parent).overflowY === 'visible') continue;
            const clip = parent.getBoundingClientRect();
            top = Math.max(top, clip.top);
            bottom = Math.min(bottom, clip.bottom);
          }
          return box.height > 0 && bottom - top >= box.height - 1;
        }),
      Boolean,
      `original ${text} row is visibly outside animation clipping`,
    );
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
    if (id === 'approved') {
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
    const review = await until(
      async () => {
        const current = await state();
        const rejected = current.inputSubmissions?.find(
          (submission) => submission.sessionId === id && submission.phase === 'failed',
        );
        assert.equal(rejected?.error, undefined, 'original user input was admitted');
        const response = await fetch(`${control}/held?case=${id}`);
        assert.equal(response.status, 200);
        return response.json() as Promise<{
          executionId: string;
          sessionId: string;
          runId: string;
        } | null>;
      },
      Boolean,
      'original reviewer reached its held provider response',
    );
    assert.equal(review?.sessionId, id);
    const pending = await until(
      state,
      (value) =>
        value.selection?.executions.some(
          (execution) =>
            execution.id === review!.executionId &&
            execution.runId === review!.runId &&
            execution.kind === 'tool' &&
            execution.authorization?.dispatched === false,
        ) === true,
      'exact live authorization review',
    );
    const target = pending.selection!.executions.find(
      (execution) => execution.id === review!.executionId,
    )!;
    assert.equal(target.originStoreId, storeId);
    assert.equal(target.sessionId, id);
    assert.equal(target.authorization!.dispatched, false);
    const externalPath = join(home, `auto-${id}.txt`);
    assert.equal(existsSync(externalPath), false);
    assert.ok(pending.selection!.runs.some((run) => run.id === target.runId && run.isActive));
    await expandRun();
    await page.locator('.tool-activity').getByText(externalPath, { exact: true }).waitFor();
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
    if (id === 'manual') {
      await prompt.fill('保留待审批草稿');
      await page.evaluate(() => {
        const frames: string[] = [];
        const sample = () => {
          const footer = document.querySelector('.conversation-footer')!;
          const { top, height } = footer.getBoundingClientRect();
          const mode = footer.querySelector('.native-approval-group') ? 'approval' : 'prompt';
          const frame = JSON.stringify({ mode, top, height });
          if (frames.at(-1) !== frame) frames.push(frame);
          request = requestAnimationFrame(sample);
        };
        let request = 0;
        sample();
        Object.assign(window, {
          finishFooterSample: () => {
            cancelAnimationFrame(request);
            return frames.map((frame) => JSON.parse(frame));
          },
        });
      });
    }
    if (id === 'stopped') {
      await page.getByRole('button', { name: '停止任务', exact: true }).click();
      await until(
        state,
        (value) =>
          value.selection!.runs.some(
            (run) => run.id === target.runId && !run.isActive && run.status === 'cancelled',
          ),
        'original Run cancelled',
      );
      const stopped = await state();
      const original = stopped.callerSubmissions!.find(
        (row) => row.request.kind === 'command.cancel',
      )!;
      assert.equal(original.scope.storeId, storeId);
      assert.equal(original.scope.sessionId, id);
      stopCommandId = original.request.commandId;
      assert.equal((await fetch(`${control}/release?case=${id}`, { method: 'POST' })).status, 200);
    } else {
      assert.equal((await fetch(`${control}/release?case=${id}`, { method: 'POST' })).status, 200);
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
        await approval.getByText('自动审核转人工', { exact: true }).waitFor();
        assert.equal(await prompt.count(), 0);
        const footer = page.locator('.conversation-footer');
        assert.equal(await footer.locator('.permission-trigger, .composer-toolbar').count(), 0);
        assert.equal(await footer.getByRole('button', { name: '停止任务' }).count(), 0);
        assert.ok(
          await footer
            .locator('.interaction-area')
            .evaluate((el) => el.scrollHeight <= el.clientHeight),
        );
        const approve = approval.getByRole('button', { name: '允许编辑', exact: true });
        const deny = approval.getByRole('button', { name: '拒绝', exact: true });
        const shape = (control: typeof approve) =>
          control.evaluate((node) => ({
            radius: getComputedStyle(node).borderTopLeftRadius,
            height: node.getBoundingClientRect().height,
          }));
        assert.deepEqual(await shape(approve), { radius: '9999px', height: 32 });
        assert.deepEqual(await shape(deny), await shape(approve));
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
        await prompt.waitFor();
        assert.equal(await prompt.textContent(), '保留待审批草稿');
        const frames = await page.evaluate(async () => {
          await new Promise(requestAnimationFrame);
          return (
            window as Window &
              typeof globalThis & {
                finishFooterSample: () => { mode: string; top: number; height: number }[];
              }
          ).finishFooterSample();
        });
        console.log(JSON.stringify({ frames }));
        assert.deepEqual(
          frames.map(({ mode }) => mode),
          ['prompt', 'approval', 'prompt'],
        );
        assert.ok(
          frames.every(
            ({ top, height }) =>
              height >= 124 && top + height === frames[0]!.top + frames[0]!.height,
          ),
        );
      }
      await until(
        state,
        (value) =>
          value.selection!.runs.some(
            (run) => run.id === target.runId && !run.isActive && run.status === 'completed',
          ),
        'original Run reached its exact terminal status',
      );
    }
    const finished = await state();
    const original = finished.selection!.executions.find(
      (execution) => execution.id === target.id,
    )!;
    assert.equal(original.runId, target.runId);
    if (id !== 'stopped') await page.getByText(`Original ${id} final`, { exact: true }).waitFor();
    if (id === 'approved') await label('已自动批准');
    else if (id === 'rejected') {
      await label('自动审批未通过');
      assert.equal(original.authorization!.dispatched, false);
      assert.equal(original.status, 'failed');
    } else if (id === 'unavailable') {
      await label('自动审批结果未知');
      assert.equal(original.authorization!.dispatched, false);
      assert.equal(original.status, 'failed');
      assert.ok(!finished.selection!.interactions.some((card) => card.executionId === original.id));
    } else if (id === 'stopped') {
      await label('自动审批已停止');
      assert.equal(original.authorization!.dispatched, false);
    } else await label('已人工批准');
    const effects = id === 'approved' || id === 'manual';
    assert.equal(existsSync(externalPath), effects);
    if (effects) assert.equal(readFileSync(externalPath, 'utf8'), `Actual ${id} effect\r\n雪🙂`);
    await page.screenshot({ path: join(home, `auto-${id}-finished.png`) });
    records.push({
      id,
      executionId: target.id,
      runId: target.runId!,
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
    return response.json() as Promise<{ executionId: string; runId: string } | null>;
  };
  const releaseReview = async () => {
    assert.equal(
      (await fetch(`${control}/release?case=${clarified}`, { method: 'POST' })).status,
      200,
    );
  };
  const rejected = (await until(reviewHeld, Boolean, 'review before the user answered'))!;
  const path = join(home, 'auto-clarified.txt');
  assert.equal(existsSync(path), false);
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
  assert.equal(existsSync(path), false);
  assert.equal(
    waiting.selection!.executions.find((item) => item.id === rejected.executionId)?.status,
    'failed',
  );
  await page.getByText('May I save a separate copy?', { exact: true }).waitFor();
  const choice = page.getByRole('radio', { name: 'Save a separate copy', exact: true });
  assert.equal(await choice.isChecked(), false);
  await page.screenshot({ path: join(home, 'auto-clarified-question.png') });
  await choice.click();
  await page.getByRole('button', { name: '提交回答', exact: true }).click();
  const approved = (await until(
    reviewHeld,
    (value) => value != null && value.executionId !== rejected.executionId,
    'new review after the recorded answer',
  ))!;
  assert.equal(approved.runId, rejected.runId);
  await page.getByRole('button', { name: '提交回答', exact: true }).waitFor({ state: 'hidden' });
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
  assert.equal(
    saved.selection!.executions.find((item) => item.id === approved.executionId)?.authorization
      ?.dispatched,
    false,
  );
  assert.equal(existsSync(path), false);
  await page.screenshot({ path: join(home, 'auto-clarified-checking.png') });
  await releaseReview();
  await page.getByText('Original clarified final', { exact: true }).waitFor();
  assert.equal(await page.getByText('Original clarified final', { exact: true }).count(), 1);
  await label('自动审批未通过');
  await label('已自动批准');
  assert.equal(readFileSync(path, 'utf8'), 'Actual clarified effect\r\n雪🙂');
  await page.screenshot({ path: join(home, 'auto-clarified-finished.png') });
  const clarification = {
    rejectedId: rejected.executionId,
    questionId: question.executionId,
    interactionId: question.id,
    approvedId: approved.executionId,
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
  assert.equal(write?.authorization?.dispatched, true);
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
    authorization: write!.authorization,
  });
  console.log(JSON.stringify({ stage: 'workspace_write_without_review', status: write?.status }));
  answerPosts = await app!.evaluate(
    () => (globalThis as typeof globalThis & { autoAnswerPosts: number }).autoAnswerPosts,
  );
  assert.equal(answerPosts, 2);
  const beforeCold = await (await fetch(`${control}/count`)).text();
  assert.equal(beforeCold, '22');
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
    assert.deepEqual(original.authorization, record.authorization);
    if (record.id === direct) {
      await directFinal().waitFor();
      assert.equal(await directFinal().count(), 1);
      assert.equal(await reviewStatus().count(), 0);
      coldReads++;
      continue;
    }
    await label(
      record.id === 'approved'
        ? '已自动批准'
        : record.id === 'rejected'
          ? '自动审批未通过'
          : record.id === 'stopped'
            ? '自动审批已停止'
            : record.id === 'unavailable'
              ? '自动审批结果未知'
              : '已人工批准',
    );
    coldReads++;
  }
  await select(clarified);
  assert.equal(
    (await state()).selection!.executions.find((item) => item.id === clarification.questionId)
      ?.status,
    'succeeded',
  );
  await label('自动审批未通过');
  await label('已自动批准');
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
    JSON.stringify({ records, stopCommandId, clarification, answerPosts, coldReads }),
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
