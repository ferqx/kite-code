import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ElementHandle } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';

const [candidate, home, control, storeId, desktopPackage, electron, serviceEntry] =
  process.argv.slice(2) as [string, string, string, string, string, string, string];
const require = createRequire(desktopPackage);
const { _electron } = require('playwright') as typeof import('playwright');
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
let servicePid: number | undefined;
let phase = 'launch',
  frameNumber = 0;
const frames: { file: string; phase: string; at: number }[] = [];
const historyFrameErrors: { phase: string; at: number; errors: string[] }[] = [];
type HistoryWindow = Window & { __staticCreationButtons?: Record<string, Element> };
let frameTimer: ReturnType<typeof setInterval> | undefined;
let frameSaving: Promise<void> | undefined;
const frameDirectory = join(home, 'process-frames');
mkdirSync(frameDirectory, { recursive: true });
const log = (stage: string, facts = {}) => {
  phase = stage;
  console.log(JSON.stringify({ stage, ...facts }));
};

async function confirmFullPermission() {
  const deadline = Date.now() + 10000;
  for (;;) {
    const dialog = app!.windows().find((page) => page.url().endsWith('/global-dialog.html'));
    if (dialog) {
      await dialog
        .getByRole('alertdialog')
        .getByRole('button', { name: /^(Enable Full|启用完全权限)$/ })
        .click();
      return;
    }
    assert.ok(Date.now() < deadline, 'original global Full permission dialog');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function close() {
  if (!app) return;
  clearInterval(frameTimer);
  await frameSaving;
  writeFileSync(join(frameDirectory, 'manifest.json'), JSON.stringify(frames));
  const owned = app,
    main = owned.process(),
    exit = new Promise<void>((resolve) => main.once('exit', () => resolve()));
  await owned.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await owned.evaluate(({ app }) => app.quit());
  await exit;
  app = undefined;
  assert.equal(main.exitCode, 0, 'normal Electron quit');
  const pid = servicePid;
  if (pid !== undefined) {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    console.log(JSON.stringify({ stage: 'collaboration_native_node_service_exited', pid }));
    servicePid = undefined;
  }
}
try {
  async function launch() {
    app = await _electron.launch({
      executablePath: electron,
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
    page.setDefaultTimeout(10000);
    frameTimer = setInterval(() => {
      if (frameSaving || frameNumber >= 500) return;
      const samplePhase = phase;
      const file = `${String(frameNumber++).padStart(4, '0')}-${samplePhase}.png`;
      frameSaving = page
        .evaluate(() =>
          Object.entries((window as HistoryWindow).__staticCreationButtons ?? {}).flatMap(
            ([name, node]) => {
              const errors: string[] = [];
              const row = node.closest('.child-agent-activity');
              if (!node.isConnected || !row) errors.push(`${name}: original creation disconnected`);
              if (
                node.getAttribute('aria-label') !== `查看子 Agent 详情：${name}` ||
                row?.querySelector('[data-slot="trace-description"]')?.textContent !== '已创建'
              )
                errors.push(`${name}: creation operation changed`);
              if (
                row?.classList.contains('is-running') ||
                row
                  ?.getAnimations({ subtree: true })
                  .some(
                    (animation) =>
                      animation instanceof CSSAnimation && /shimmer/.test(animation.animationName),
                  )
              )
                errors.push(`${name}: historical creation animates`);
              return errors;
            },
          ),
        )
        .then(async (errors) => {
          if (errors.length)
            historyFrameErrors.push({ phase: samplePhase, at: Date.now(), errors });
          await page.screenshot({ path: join(frameDirectory, file) });
        })
        .then(() => {
          frames.push({ file, phase: samplePhase, at: Date.now() });
        })
        .catch(() => {})
        .finally(() => {
          frameSaving = undefined;
        });
    }, 150);
    return page;
  }
  let page = await launch();
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  async function until<T>(read: () => Promise<T>, predicate: (value: T) => boolean, label: string) {
    const end = Date.now() + 15000;
    for (;;) {
      const value = await read();
      if (predicate(value)) return value;
      assert.ok(Date.now() < end, label);
      await page.waitForTimeout(20);
    }
  }
  const creationButtons = new Map<string, ElementHandle<HTMLElement | SVGElement>>();
  const staticHistoryStages: { phase: string; cold: boolean; names: string[] }[] = [];
  async function assertCreationHistory(cold = false) {
    // These are the original completed parent Turn's operation records. Child
    // detail and later follow-up Turns have separate presentation ownership.
    const originalReply = page.locator('article[data-final-reply="true"]').filter({
      has: page.getByText('NATIVE_COLLAB_START_DONE_1', { exact: true }),
    });
    const originalTurn = page.locator('.agent-turn:not(.session-tab-child *)').filter({
      has: originalReply,
    });
    const summary = originalTurn.locator('button.agent-turn-summary');
    await summary.waitFor();
    if ((await summary.getAttribute('aria-expanded')) === 'false') await summary.click();
    const row = originalTurn.getByRole('article', { name: '已创建的子 Agent', exact: true });
    await row.waitFor();
    assert.equal(await row.locator('[data-slot="trace-description"]').innerText(), '已创建');
    assert.deepEqual(await row.locator('.tool-agent-name').allTextContents(), [
      'CHILD_A',
      'CHILD_B',
    ]);
    assert.equal(await row.evaluate((element) => element.classList.contains('is-running')), false);
    assert.equal(await row.getByRole('status').count(), 0);
    for (const name of ['CHILD_A', 'CHILD_B']) {
      const navigation = row.getByRole('button', {
        name: `查看子 Agent 详情：${name}`,
        exact: true,
      });
      assert.equal(await navigation.count(), 1);
      assert.equal(await navigation.getAttribute('aria-expanded'), null);
      const previous = creationButtons.get(name);
      if (previous && !cold)
        assert.equal(
          await navigation.evaluate((node, original) => node === original, previous),
          true,
          `${name} creation link survives child lifecycle`,
        );
      else {
        const node = await navigation.elementHandle();
        assert.ok(node);
        creationButtons.set(name, node);
        await node.evaluate((element, name) => {
          const target = window as HistoryWindow;
          target.__staticCreationButtons ??= {};
          target.__staticCreationButtons[name] = element;
        }, name);
      }
    }
    staticHistoryStages.push({ phase, cold, names: ['CHILD_A', 'CHILD_B'] });
  }
  async function showApproval(id: string) {
    const card = page.getByRole('article', { name: `approval ${id}`, exact: true });
    await until(
      async () => {
        if (await card.isVisible()) return true;
        const next = page.getByRole('button', { name: '下一项审批', exact: true });
        if (await next.count()) await next.click();
        return false;
      },
      Boolean,
      `exact approval ${id} is visible in pager`,
    );
    return card;
  }
  async function select() {
    await page.locator('button.session-row').first().click();
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
    await until(
      state,
      (value) =>
        value.selection?.storeId === storeId &&
        value.selection.session.id === 'collaboration' &&
        !value.selection.viewLoading,
      'selected original root',
    );
    const pids = nativeServicePids(app!.process().pid!, electron, serviceEntry);
    assert.equal(pids.length, 1, 'exact embedded Electron Node Service');
    servicePid = pids[0]!;
    console.log(JSON.stringify({ stage: 'collaboration_native_node_service', pid: servicePid }));
  }
  async function mode(index: number, expected: string) {
    await page.locator('[data-permission-trigger]').click();
    await page.getByRole('menuitemradio').nth(index).click();
    if (expected === 'full') await confirmFullPermission();
    await until(
      state,
      (value) => value.selection?.permissions?.mode.mode === expected,
      `current root mode ${expected}`,
    );
  }
  async function send(content: string) {
    await selectNativeFixtureModel(page, 'fixed');
    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).fill(content);
    const button = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
    await until(() => button.isEnabled(), Boolean, 'ordinary send enabled');
    await button.click();
  }
  await select();
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await page
    .getByRole('checkbox', { name: '我已核对所显示的工作区与读取范围', exact: true })
    .check();
  await page.getByRole('button', { name: '信任所显示的范围', exact: true }).click();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  await mode(2, 'full');
  await send('NATIVE_COLLAB_START');
  await until(
    async () => (await (await fetch(`${control}/state`)).json()) as { held: string[] },
    (value) => ['CHILD_A', 'CHILD_B'].every((id) => value.held.includes(id)),
    'both child Models reached their owned hold',
  );
  const created = await until(
    state,
    (value) =>
      value.selection!.executions.filter((row) => !!row.childSessionId).length === 2 &&
      !value.selection!.runs.some((run) => run.isActive),
    'ordinary parent completed while both children live',
  );
  const carriers = created.selection!.executions.filter((row) => !!row.childSessionId);
  const spawnStore = new DatabaseSync(join(home, '.kite-code/unified-agent/default/core.db'), {
    readOnly: true,
  });
  const originalChildren = new Map<string, (typeof carriers)[number]>();
  try {
    const originalSpawn = spawnStore.prepare(
      "SELECT intent_json,call_id FROM execution WHERE id=? AND session_id='collaboration' AND origin_store_id=? AND adapter_id='task.spawn' AND state='succeeded'",
    );
    for (const child of carriers) {
      const saved = originalSpawn.get(child.parentExecutionId!, storeId)!;
      const input = JSON.parse(String(saved.intent_json)) as { prompt: string; taskName: string };
      assert.equal(input.taskName, input.prompt);
      assert.equal(saved.call_id, input.prompt === 'CHILD_A' ? 'spawn-0' : 'spawn-1');
      originalChildren.set(input.prompt, child);
    }
  } finally {
    spawnStore.close();
  }
  const a = originalChildren.get('CHILD_A'),
    b = originalChildren.get('CHILD_B');
  assert.ok(a && b);
  assert.notEqual(a.childSessionId, b.childSessionId);
  await assertCreationHistory();
  // Tighten within the same accepted children; no child or Run is rebuilt.
  await mode(1, 'auto');
  await fetch(`${control}/release`);
  await until(
    async () =>
      (await (await fetch(`${control}/state`)).json()) as {
        heldChecks: string[];
        titleCalls: number;
      },
    (value) => value.heldChecks.length === 2 && value.titleCalls === 1,
    'both real automatic checks and title model observed',
  );
  await page.getByRole('button', { name: '显示会话摘要', exact: true }).click();
  // Native group sections are labelled through aria-label rather than an inferred role.
  const group = page.locator('.background-execution-group[aria-label="子智能体"]');
  await until(
    () => group.locator('li[data-execution-id]').count(),
    (count) => count === 2,
    'exactly two ordinary children while checks run',
  );
  assert.equal(await group.locator('h3').textContent(), '子智能体');
  assert.deepEqual(
    (
      await group
        .locator('li[data-execution-id]')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-execution-id')))
    ).sort(),
    [a.id, b.id].sort(),
  );
  assert.equal((await state()).directory!.sessions.length, 1);
  assert.equal((await state()).selection!.session.title, '协作审批测试');
  await page.screenshot({ path: join(home, '00-two-children-checks-title.png') });
  log('two_children_with_checks_title', { childIds: [a.id, b.id], count: 2 });
  await page.getByRole('button', { name: '隐藏会话摘要', exact: true }).click();
  await fetch(`${control}/release-checks`);
  const pending = await until(
    state,
    (value) =>
      value.selection!.interactions.filter(
        (card) =>
          card.kind === 'approval' &&
          card.state === 'pending' &&
          [a.childSessionId, b.childSessionId].includes(card.sessionId),
      ).length === 2,
    'both original child actions require accurate human approval',
  );
  const oldA = pending.selection!.interactions.find(
    (card) => card.sessionId === a.childSessionId && card.state === 'pending',
  )!;
  const oldB = pending.selection!.interactions.find(
    (card) => card.sessionId === b.childSessionId && card.state === 'pending',
  )!;
  assert.notEqual(oldA.executionId, oldB.executionId);
  assert.equal(oldA.originStoreId, storeId);
  assert.equal(existsSync(join(home, 'workspace', 'child-a.txt')), false);
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  await page.screenshot({ path: join(home, '01-dual-child-pending.png') });
  log('dual_child_pending', { a: a.id, b: b.id, aRun: oldA.runId, bRun: oldB.runId });
  await page.getByRole('button', { name: '显示会话摘要', exact: true }).click();
  await page
    .locator(`li[data-execution-id="${a.id}"]`)
    .getByRole('button', { name: /^查看子 Agent 详情：/ })
    .click();
  await page
    .locator('.session-tab-child')
    .getByText('等待你的批准', { exact: false })
    .first()
    .waitFor();
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  const hideSummary = page.getByRole('button', { name: '隐藏会话摘要', exact: true });
  if (await hideSummary.isVisible()) await hideSummary.click();
  await group.waitFor({ state: 'hidden' });
  await (await showApproval(oldA.id))
    .getByRole('button', { name: '更多批准方式', exact: true })
    .click();
  const scope = (
    oldA.request as {
      options: { optionId: string; kind: string; presentation: { label: string } }[];
    }
  ).options.find((option) => option.kind === 'scope');
  assert.ok(scope, 'original child card offers a frozen scope');
  const sessionOption = page.getByRole('menuitem', {
    name: '允许后续运行此命令',
    exact: true,
  });
  await sessionOption.waitFor();
  await page.screenshot({ path: join(home, '02-child-session-approval-menu.png') });
  await sessionOption.click();
  log('first_A_answer_clicked');
  // The original Tool decision also authorizes its own uniquely bound Shell Job.
  // There must be no second human decision for the same accepted operation.
  await until(
    async () => (await (await fetch(`${control}/state`)).json()) as { parentReportHeld: boolean },
    (value) => value.parentReportHeld,
    'parent continuation is held after accepting the exact child result',
  );
  // Both approved shell commands must have settled before inspecting their
  // shared output: existence alone can observe the second command's truncate.
  assert.equal(
    readFileSync(join(home, 'workspace', 'child-a.txt'), 'utf8'),
    'A original approved\n',
  );
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  const firstResultCard = page
    .locator('article[data-agent-result-source]')
    .filter({ hasText: 'CHILD_A_DONE_1' });
  await firstResultCard.getByText('CHILD_A_DONE_1', { exact: true }).waitFor();
  const firstResultId = (await firstResultCard.getAttribute('data-agent-result-source'))!;
  assert.ok(firstResultId);
  await until(
    state,
    (value) => value.selection!.runs.some((run) => run.isActive),
    'held parent continuation is admitted in the original Native view',
  );
  assert.equal(await firstResultCard.getAttribute('aria-label'), 'CHILD_A Agent 发送的消息');
  await firstResultCard.getByText('CHILD_A Agent 发送', { exact: true }).waitFor();
  const bubbleAppearance = async (node: ReturnType<typeof page.locator>) =>
    node.evaluate((element) => {
      const style = getComputedStyle(element.querySelector('.user-message-body') ?? element);
      return {
        background: style.backgroundColor,
        borderRadius: style.borderRadius,
        padding: style.padding,
        maxWidth: getComputedStyle(element).maxWidth,
        fontSize: style.fontSize,
      };
    });
  assert.deepEqual(
    await bubbleAppearance(firstResultCard),
    await bubbleAppearance(page.locator('article.message.user').first()),
  );
  assert.equal(await firstResultCard.count(), 1);
  assert.equal(await page.getByText('NATIVE_COLLAB_START_DONE_2', { exact: true }).count(), 0);
  await assertCreationHistory();
  await firstResultCard.hover();
  assert.equal(await firstResultCard.locator('.user-message-body button').count(), 0);
  const firstResultTime = await firstResultCard
    .locator('footer.message-meta time')
    .getAttribute('datetime');
  assert.ok(firstResultTime);
  await firstResultCard.getByRole('button', { name: '复制子 Agent 报告', exact: true }).waitFor();
  await page.screenshot({ path: join(home, '03a-child-result-parent-continuing.png') });
  await page
    .locator('.agent-turn:not(.session-tab-child *)')
    .first()
    .getByRole('button', { name: '查看子 Agent 详情：CHILD_A', exact: true })
    .click();
  await page.locator('.session-tab-child').getByText('CHILD_A_DONE_1', { exact: true }).waitFor();
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  log('child_result_visible_before_parent_reply', {
    sourceId: firstResultId,
    childSessionId: a.childSessionId,
    executionId: a.id,
    childRunId: oldA.runId,
  });
  await fetch(`${control}/release-report`);
  await until(
    state,
    (value) =>
      value.selection!.executions.some((row) => row.id === a.id && row.status === 'succeeded') &&
      !value.selection!.runs.some((run) => run.isActive),
    'A settled and its result parent turn completed',
  );
  const approved = await state();
  await page.getByText('NATIVE_COLLAB_START_DONE_2', { exact: true }).waitFor();
  assert.equal(
    await page.evaluate((sourceId) => {
      const result = document.querySelector(`[data-agent-result-source="${sourceId}"]`)!;
      const replies = [...document.querySelectorAll('article[data-final-reply="true"]')];
      const initial = replies.find((reply) =>
        reply.textContent?.includes('NATIVE_COLLAB_START_DONE_1'),
      )!;
      const resumed = replies.find((reply) =>
        reply.textContent?.includes('NATIVE_COLLAB_START_DONE_2'),
      )!;
      return !!(
        initial.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING &&
        result.compareDocumentPosition(resumed) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    }, firstResultId),
    true,
  );
  for (const original of [oldA]) {
    const submitted = approved.interactionSubmissions.find(
      (entry) => entry.interaction.id === original.id,
    )!;
    assert.equal(submitted.interaction.sessionId, a.childSessionId);
    assert.deepEqual(submitted.intent.answer, {
      kind: 'approval',
      decision: 'approve',
      optionId: scope.optionId,
    });
    assert.equal(submitted.phase, 'accepted');
  }
  assert.equal(
    approved.selection!.interactions.find((card) => card.id === oldB.id)!.state,
    'pending',
  );
  assert.equal(
    approved.selection!.interactions.filter((card) => card.sessionId === a.childSessionId).length,
    0,
  );
  assert.equal(
    readFileSync(join(home, 'workspace', 'session-command.txt'), 'utf8'),
    'approved\napproved\n',
  );
  await assertCreationHistory();
  await showApproval(oldB.id);
  await page.screenshot({ path: join(home, '03-a-completed-b-pending.png') });
  log('same_command_child_scope', {
    sessionId: a.childSessionId,
    siblingSessionId: b.childSessionId,
    optionId: scope.optionId,
    effects: 2,
  });
  await fetch(`${control}/follow?agent=${encodeURIComponent(a.childSessionId!)}`);
  // Continue this work with new instructions while B retains its original work ownership.
  await send('Follow up: NATIVE_COLLAB_FOLLOW');
  await until(
    async () => (await (await fetch(`${control}/state`)).json()) as { held: string[] },
    (value) => value.held.includes('CHILD_A_FOLLOWUP'),
    'ordinary Auto Files has completed while its next original Model is held',
  );
  const followed = await state();
  const nextCarrier = followed.selection!.executions.find(
    (row) => row.childSessionId === a.childSessionId && row.id !== a.id,
  )!;
  assert.ok(nextCarrier);
  assert.equal(nextCarrier.childSessionId, a.childSessionId);
  assert.equal(nextCarrier.status, 'running');
  const followRun = (await (await fetch(`${control}/follow-run`)).json()) as {
    executionId: string;
    sessionId: string;
    runId: string;
    status: string;
  };
  assert.equal(followRun.executionId, nextCarrier.id);
  assert.equal(followRun.sessionId, a.childSessionId);
  assert.equal(followRun.status, 'running');
  const nextRun = followRun.runId;
  assert.ok(nextRun);
  assert.notEqual(nextRun, oldA.runId);
  assert.equal(
    followed.selection!.interactions.filter((card) => card.sessionId === a.childSessionId).length,
    0,
  );
  assert.equal(
    readFileSync(join(home, 'workspace', 'child-a-follow.txt'), 'utf8'),
    'A follow-up approved\n',
  );
  // Re-answering the old Shell card cannot replay or grant authority to the distinct Files operation.
  const lateA = await page.evaluate(
    async ({ id, revision }) => {
      try {
        return await window.kiteNative!.request({
          method: 'interaction.answer',
          generation: 1,
          interactionId: id,
          revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      } catch (error) {
        return { code: (error as { code?: string }).code ?? (error as Error).message };
      }
    },
    { id: oldA.id, revision: oldA.revision },
  );
  assert.equal(
    readFileSync(join(home, 'workspace', 'child-a-follow.txt'), 'utf8'),
    'A follow-up approved\n',
  );
  assert.equal(
    (await state()).selection!.interactions.filter((card) => card.sessionId === a.childSessionId)
      .length,
    0,
  );
  const oldStop = await page.evaluate(async (executionId) => {
    const readId = 'completed-original-A';
    try {
      const opened = (await window.kiteNative!.request({
        method: 'background.open',
        generation: 1,
        readId,
      })) as { observationId: number };
      try {
        return await window.kiteNative!.request({
          method: 'background.stop',
          generation: 1,
          observationId: opened.observationId,
          executionId,
          commandId: 'stop-original-A-after-followup',
        });
      } catch (error) {
        return { code: (error as { code?: string }).code ?? (error as Error).message };
      }
    } finally {
      await window.kiteNative!.request({ method: 'background.close', generation: 1, readId });
    }
  }, a.id);
  assert.equal((oldStop as { code?: string }).code, 'background_stop_unavailable');
  const afterOldStop = await state();
  assert.equal(
    afterOldStop.selection!.interactions.filter((card) => card.sessionId === a.childSessionId)
      .length,
    0,
  );
  assert.equal(
    afterOldStop.selection!.executions.find((row) => row.id === nextCarrier.id)!.cancelRequestedAt,
    null,
  );
  assert.equal(
    afterOldStop.selection!.executions.find((row) => row.id === nextCarrier.id)!.status,
    'running',
  );
  await assertCreationHistory();
  log('same_session_followup_old_answer_isolated', {
    first: a.id,
    next: nextCarrier.id,
    oldRun: oldA.runId,
    newRun: nextRun,
    lateA,
    oldStop,
  });
  await fetch(`${control}/release`);
  assert.equal(
    readFileSync(join(home, 'workspace', 'child-a-follow.txt'), 'utf8'),
    'A follow-up approved\n',
  );
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const overview = page.getByRole('region', { name: '后台总览', exact: true });
  await overview.getByRole('button', { name: '打开后台总览', exact: true }).click();
  const bCard = overview.getByRole('article', { name: `后台执行 · ${b.id}`, exact: true });
  await bCard.waitFor();
  assert.equal(await bCard.getByRole('button', { name: /^停止后台执行/ }).count(), 0);
  await overview.getByRole('button', { name: '关闭后台总览', exact: true }).click();
  // The root Agent handles interruption of its exact child. The overview observes the original work.
  await send('Stop the original CHILD_B work');
  await until(
    state,
    (value) =>
      value.selection!.interactions.find((card) => card.id === oldB.id)?.state !== 'pending',
    'B original pending card revoked by exact stop',
  );
  const lateB = await page.evaluate(
    async ({ id, revision }) => {
      try {
        return await window.kiteNative!.request({
          method: 'interaction.answer',
          generation: 1,
          interactionId: id,
          revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      } catch (error) {
        return { code: (error as { code?: string }).code ?? (error as Error).message };
      }
    },
    { id: oldB.id, revision: oldB.revision },
  );
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  await until(
    state,
    (value) =>
      value
        .selection!.executions.filter((row) => !!row.childSessionId)
        .every((row) => ['succeeded', 'failed', 'cancelled'].includes(row.status)) &&
      !value.selection!.runs.some((run) => run.isActive),
    'all exact child carriers and result turns settled',
  );
  const final = await state();
  assert.equal(final.selection!.executions.find((row) => row.id === b.id)!.status, 'cancelled');
  await assertCreationHistory();
  const originalCreations = page
    .locator('.agent-turn:not(.session-tab-child *)')
    .first()
    .locator('.child-agent-activity');
  await originalCreations.first().scrollIntoViewIfNeeded();
  await originalCreations.last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(home, '03e-static-creation-after-cancel.png') });
  const nextResultCard = page
    .locator('article[data-agent-result-source]')
    .filter({ hasText: 'CHILD_A_FOLLOWUP_DONE_1' });
  await nextResultCard.waitFor();
  const resultMessages = [
    { id: firstResultId, executionId: a.id, content: 'CHILD_A_DONE_1' },
    {
      id: (await nextResultCard.getAttribute('data-agent-result-source'))!,
      executionId: nextCarrier.id,
      content: 'CHILD_A_FOLLOWUP_DONE_1',
    },
  ];
  assert.notEqual(resultMessages[0]!.id, resultMessages[1]!.id);
  assert.equal(await page.locator('article[data-agent-result-source]').count(), 2);
  for (const message of resultMessages) {
    const card = page.locator(`article[data-agent-result-source="${message.id}"]`);
    await card.waitFor();
    assert.equal(await card.count(), 1);
    assert.equal(await card.getByText(message.content, { exact: true }).isVisible(), true);
  }
  assert.equal(
    await firstResultCard.locator('footer.message-meta time').getAttribute('datetime'),
    firstResultTime,
  );
  await page.screenshot({ path: join(home, '03b-child-result-followup.png') });
  assert.equal(final.selection!.executions.find((row) => row.id === a.id)!.cancelRequestedAt, null);
  assert.equal(
    final.selection!.executions.find((row) => row.id === nextCarrier.id)!.cancelRequestedAt,
    null,
  );
  assert.notEqual(
    final.selection!.executions.find((row) => row.id === b.id)!.cancelRequestedAt,
    null,
  );
  await send('NATIVE_COLLAB_ACTIVE');
  await until(
    async () =>
      (await (await fetch(`${control}/state`)).json()) as {
        activeParentHeld: boolean;
        held: string[];
      },
    (value) => value.activeParentHeld && value.held.includes('CHILD_A_ACTIVE'),
    'parent original Turn and exact child both remain active',
  );
  const activeStarted = await until(
    state,
    (value) => {
      const run = value.selection!.runs.find((run) => run.isActive);
      return (
        !!run &&
        value.selection!.executions.some(
          (row) =>
            row.childSessionId === a.childSessionId &&
            row.id !== a.id &&
            row.id !== nextCarrier.id &&
            row.status === 'running' &&
            value.selection!.executions.some(
              (parent) => parent.id === row.parentExecutionId && parent.runId === run.id,
            ),
        )
      );
    },
    'the original active parent and exact running child are projected together',
  );
  const activeRun = activeStarted.selection!.runs.find((run) => run.isActive)!;
  const activeCarrier = activeStarted.selection!.executions.find(
    (row) =>
      row.childSessionId === a.childSessionId && row.id !== a.id && row.id !== nextCarrier.id,
  )!;
  assert.ok(activeRun);
  assert.ok(activeCarrier);
  assert.equal(
    activeStarted.selection!.executions.find((row) => row.id === activeCarrier.parentExecutionId)
      ?.runId,
    activeRun.id,
  );
  log('active_parent_and_child_running', {
    parentRunId: activeRun.id,
    executionId: activeCarrier.id,
  });
  await fetch(`${control}/release`);
  await until(
    state,
    (value) =>
      value.selection!.executions.find((row) => row.id === activeCarrier.id)?.status ===
      'succeeded',
    'child terminal result arrives before the original parent Turn ends',
  );
  await fetch(`${control}/release-active-parent`);
  await until(
    async () => (await (await fetch(`${control}/state`)).json()) as { activeResultHeld: boolean },
    (value) => value.activeResultHeld,
    'original parent reached its next Model after receiving the child result',
  );
  const receivedActive = await until(
    async () =>
      (await (
        await fetch(`${control}/active-intake?execution=${encodeURIComponent(activeCarrier.id)}`)
      ).json()) as { sourceId: string; runId: string; isActive: number; mode: string } | null,
    (value) => value?.runId === activeRun.id && value.mode === 'active' && value.isActive === 1,
    'active intake keeps the exact original parent Run',
  );
  const activeSourceId = receivedActive!.sourceId;
  assert.equal(
    (await state()).selection!.runs.find((run) => run.id === activeRun.id)!.isActive,
    true,
  );
  const activeProcess = page.locator('.agent-turn[data-turn-status="running"]');
  const eventGroup = activeProcess
    .locator('button.conversation-trace-trigger')
    .filter({ hasText: /^等待 Agent 事件$/ });
  const eventReceipt = activeProcess.getByRole('article', {
    name: '等待 Agent 事件 · 成功',
    exact: true,
  });
  await until(
    async () => (await eventGroup.isVisible()) || (await eventReceipt.isVisible()),
    Boolean,
    'the running parent projects its wait_agent receipt',
  );
  const openGroup =
    (await eventGroup.isVisible()) && (await eventGroup.getAttribute('aria-expanded')) === 'false';
  if (openGroup) await eventGroup.click();
  await eventReceipt.waitFor();
  // A single omitted tool opens its result directly. Grouped tools have their
  // own disclosure inside the trace.
  const events = eventReceipt.locator('button.tool-activity-summary');
  const openEvent =
    (await events.isVisible()) && (await events.getAttribute('aria-expanded')) === 'false';
  if (openEvent) await events.click();
  await eventReceipt.getByText(/^收到 [1-9][0-9]* 条子 Agent 事件$/).waitFor();
  assert.equal(
    await page.locator(`article[data-agent-result-source="${activeSourceId}"]`).count(),
    0,
  );
  assert.equal(await page.locator('article[data-agent-result-source]').count(), 2);
  if (openEvent) await events.click();
  if (openGroup) await eventGroup.click();
  await page.screenshot({ path: join(home, '03c-active-result-in-process.png') });
  // Event notifications carry lifecycle facts; the original process links to
  // the exact child carrier for its actual returned body.
  await activeProcess
    .getByRole('button', { name: '查看子 Agent 详情：CHILD_A', exact: true })
    .click();
  await page
    .locator('.session-tab-child')
    .getByText('CHILD_A_ACTIVE_DONE_1', { exact: true })
    .waitFor();
  await page.screenshot({ path: join(home, '03ca-active-result-detail.png') });
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  assert.equal(
    (await state()).selection!.runs.find((run) => run.id === activeRun.id)!.isActive,
    true,
  );
  assert.equal(await page.locator('article[data-agent-result-source]').count(), 2);
  log('active_result_received_without_bubble', {
    parentRunId: activeRun.id,
    executionId: activeCarrier.id,
    sourceId: activeSourceId,
  });
  await fetch(`${control}/release-active-result`);
  await until(
    state,
    (value) =>
      value.selection!.runs.find((run) => run.id === activeRun.id)?.status === 'completed' &&
      !value.selection!.runs.some((run) => run.isActive),
    'the original parent Turn completes without creating a report continuation',
  );
  await page.getByText('NATIVE_COLLAB_ACTIVE_DONE_1', { exact: true }).waitFor();
  assert.equal(await page.locator('article[data-agent-result-source]').count(), 2);
  await assertCreationHistory();
  await page.screenshot({ path: join(home, '03d-active-parent-completed.png') });
  const beforeCold = (await (await fetch(`${control}/state`)).json()) as { calls: number };
  await close();
  page = await launch();
  await select();
  const cold = await state();
  await until(
    () => page.locator('article[data-agent-result-source]').count(),
    (count) => count === resultMessages.length,
    'both accepted results survive cold history once',
  );
  for (const message of resultMessages) {
    const card = page.locator(`article[data-agent-result-source="${message.id}"]`);
    await card.waitFor();
    assert.equal(await card.count(), 1);
    assert.equal(await card.getByText(message.content, { exact: true }).isVisible(), true);
  }
  const coldFirstResult = page.locator(`article[data-agent-result-source="${firstResultId}"]`);
  assert.equal(
    await coldFirstResult.locator('footer.message-meta time').getAttribute('datetime'),
    firstResultTime,
  );
  const coldTasks = cold.selection!.executions.filter(
    (row) =>
      row.childSessionId &&
      row.definitionId === a.definitionId &&
      cold.selection!.executions.some(
        (parent) =>
          parent.id === row.parentExecutionId &&
          ['task.spawn', 'task.follow_up'].includes(parent.definitionId ?? ''),
      ),
  );
  assert.deepEqual(
    coldTasks.map((row) => row.id).sort(),
    [a.id, b.id, nextCarrier.id, activeCarrier.id].sort(),
  );
  assert.equal(
    await page.locator(`article[data-agent-result-source="${activeSourceId}"]`).count(),
    0,
  );
  assert.equal(existsSync(join(home, 'workspace', 'child-b.txt')), false);
  assert.equal(
    ((await (await fetch(`${control}/state`)).json()) as { calls: number }).calls,
    beforeCold.calls,
  );
  assert.equal(
    readFileSync(join(home, 'workspace', 'session-command.txt'), 'utf8'),
    'approved\napproved\n',
  );
  await assertCreationHistory(true);
  await page.screenshot({ path: join(home, '04-cold-reopened.png') });
  assert.deepEqual(
    historyFrameErrors,
    [],
    'original creation history stays static in continuous frames',
  );
  const report = {
    storeId,
    a: a.id,
    b: b.id,
    next: nextCarrier.id,
    agentId: a.childSessionId,
    oldRun: oldA.runId,
    nextRun,
    approvedShellToolId: oldA.executionId,
    approvedOptionId: scope.optionId,
    lateA,
    oldStop,
    lateB,
    calls: beforeCold.calls,
    coldZeroReplay: true,
    staticCreationHistory: true,
    staticHistoryStages,
    historyFrameErrors,
    resultMessages,
    active: { executionId: activeCarrier.id, parentRunId: activeRun.id, sourceId: activeSourceId },
  };
  writeFileSync(join(home, 'collaboration-report.json'), JSON.stringify(report));
  log('six_tool_native_collaboration_complete', report);
  await close();
} catch (error) {
  console.error(error);
  if (app)
    try {
      const page = await nativeRootPage(app, 10000);
      console.error(
        JSON.stringify({
          stage: 'collaboration_failure_state',
          text: (await page.locator('body').innerText()).slice(-10000),
          state: await page.evaluate(
            async () => await window.kiteNative!.request({ method: 'state', generation: 1 }),
          ),
          presentation: await page.evaluate(() => {
            const target = window as typeof window & {
              __backgroundFacts?: unknown;
              __toolFacts?: unknown;
            };
            return {
              background: target.__backgroundFacts,
              tools: target.__toolFacts,
              turns: [...document.querySelectorAll('.agent-turn')].map((node) => node.outerHTML),
            };
          }),
        }),
      );
    } catch {}
  throw error;
} finally {
  await close();
}
