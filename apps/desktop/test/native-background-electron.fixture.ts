import { strict as assert } from 'node:assert';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import {
  type ObservedNativeRequest,
  unexpectedSessionWrites,
} from './native-request-observation.fixture';
import { nativeRootPage, nativeRootWithChild } from './native-root-page.fixture';

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

type Physical = ObservedNativeRequest & {
  query: string;
  body?: string;
  bytes?: number;
  responseStoreId?: string;
  executionOrigins?: { id: string; originStoreId: string }[];
  model?: {
    sessionId: string;
    runId: string;
    executionId: string;
    contentBytes: number;
    matchesOriginal: boolean;
    complete: boolean;
  };
};
type Globals = typeof globalThis & { backgroundPhysical: Physical[] };
const [candidate, home, originalStoreId, control, serviceRuntime, serviceEntry] =
  process.argv.slice(2) as string[];
const { unicode, stopPrompt, stopCallId } = JSON.parse(
  readFileSync(join(home!, 'original-background.json'), 'utf8'),
) as { unicode: string; stopPrompt: string; stopCallId: string };
const started = Date.now(),
  pids: number[] = [];
const stage = (name: string, facts = {}) => {
  const line = JSON.stringify({ stage: name, elapsedMs: Date.now() - started, ...facts });
  appendFileSync(join(home!, 'background-stages.log'), `${line}\n`);
  console.log(line);
};
let storeId = originalStoreId!;
const sessionWrites = (requests: Physical[]) =>
  unexpectedSessionWrites(requests, storeId, ['original-root', 'newer-root']);
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined, childPid: number | undefined;
async function launch(removalPending = false) {
  app = await _electron.launch({
    executablePath: join(candidate!, 'electron/Electron.app/Contents/MacOS/Electron'),
    args: [join(candidate!, 'app'), `--user-data-dir=${join(home!, 'electron-data')}`],
    cwd: home,
    env: {
      HOME: home!,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...loopbackModelEnvironment(new URL(control!)),
    },
    timeout: 15000,
  });
  const page = await nativeRootPage(app, 15000);
  stage('root_renderer', { url: page.url(), windows: app.windows().map((window) => window.url()) });
  page.setDefaultTimeout(15000);
  if (removalPending)
    await page.getByRole('button', { name: '查询项目移除结果', exact: true }).waitFor();
  else await page.getByRole('button', { name: 'Original Background', exact: true }).waitFor();
  const children = nativeServicePids(app.process().pid!, serviceRuntime!, serviceEntry!);
  assert.equal(children.length, 1);
  childPid = children[0]!;
  assert.ok(childPid);
  pids.push(childPid);
  await page.context().tracing.start({ screenshots: true, snapshots: true });
  await app.evaluate((_, originalText) => {
    const global = globalThis as Globals;
    const expected = Buffer.from(originalText);
    global.backgroundPhysical = [];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const url = new URL(String(args[0]));
        const row: Physical = {
          path: url.pathname,
          query: url.search,
          method: args[1]?.method ?? 'GET',
          ...(typeof args[1]?.body === 'string' ? { body: args[1].body } : {}),
        };
        if (row.method === 'POST' && row.path === '/internal/desktop/startup-worktree') {
          const { operation, expectedStoreId, sessionId } = JSON.parse(row.body ?? '{}');
          if (sessionId === 'original-root' || sessionId === 'newer-root')
            row.startup = { operation, expectedStoreId };
        }
        global.backgroundPhysical.push(row);
        const response = await original(...args);
        if (response.ok && /background|messages|model-output/.test(url.pathname)) {
          const text = await response.clone().text();
          row.bytes = Buffer.byteLength(text);
          const value = JSON.parse(text);
          row.responseStoreId = value.storeId;
          if (url.pathname === '/v1/background-executions')
            row.executionOrigins = value.items.map(
              ({ execution }: { execution: { id: string; originStoreId: string } }) => ({
                id: execution.id,
                originStoreId: execution.originStoreId,
              }),
            );
          if (url.pathname.endsWith('/model-output'))
            row.model = {
              sessionId: value.sessionId,
              runId: value.runId,
              executionId: value.executionId,
              contentBytes: Buffer.byteLength(value.output.content),
              matchesOriginal: Buffer.from(value.output.content).equals(expected),
              complete: value.output.complete,
            };
        }
        return response;
      },
      { preconnect: original.preconnect },
    );
  }, unicode);
  stage('owned_service', { childPid, electronPid: app.process().pid });
  return page;
}
async function close() {
  if (!app) return;
  const owned = app,
    exit = new Promise<void>((resolve) => owned.process().once('exit', () => resolve()));
  await owned.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  await owned.evaluate(({ app }) => app.quit());
  await exit;
  app = undefined;
  if (childPid) {
    assert.throws(() => process.kill(childPid!, 0));
    stage('ordinary_exit_service_absent', { childPid });
  } else stage('ordinary_exit_service_unobserved');
  childPid = undefined;
}
try {
  let page = await launch();
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, label: string) {
    const end = Date.now() + 20000;
    for (;;) {
      const value = await read();
      if (ok(value)) return value;
      assert.ok(Date.now() < end, label);
      await page.waitForTimeout(30);
    }
  }
  async function select(title: string, id: string) {
    await page.getByRole('button', { name: title, exact: true }).click();
    await page
      .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
      .waitFor();
    await until(
      state,
      (value) => value.selection?.session.id === id && !value.selection.viewLoading,
      'original selection',
    );
    assert.equal((await state()).selection?.storeId, storeId);
  }
  async function authorize() {
    await openSessionTools(page);
    const permissions = page.getByRole('region', { name: '权限与工作区信任', exact: true });
    if (!(await permissions.innerText()).includes('信任状态：trusted')) {
      await permissions
        .getByRole('checkbox', { name: '我已核对所显示的工作区与读取范围', exact: true })
        .check();
      await permissions.getByRole('button', { name: '信任所显示的范围', exact: true }).click();
      await permissions.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
    }
    await permissions.locator('input[name="permission-mode"][value="full"]').check();
    await permissions.getByRole('button', { name: '保存模式选择', exact: true }).click();
    await permissions.getByText(/^当前模式：full；默认模式：/).waitFor();
  }
  async function send(content: string) {
    await selectNativeFixtureModel(page, 'fixed');
    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).fill(content);
    const button = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
    await until(
      async () => button.isEnabled(),
      (value) => value,
      'send enabled',
    );
    await button.click();
  }
  const overview = () => page.getByRole('region', { name: '后台总览', exact: true });
  const card = (id: string) =>
    overview().getByRole('article', { name: `后台执行 · ${id}`, exact: true });
  const log = (id: string) =>
    card(id).getByRole('region', { name: `子 Agent 完整日志 · ${id}`, exact: true });
  async function assertCompleteLogBody(id: string) {
    const bodies = log(id).locator('article .typeset');
    const formatted = unicode.trimEnd();
    const read = async () =>
      (await bodies.allTextContents()).filter((text) => text === unicode || text === formatted);
    // The verified plain body retains its final newline until the Markdown worker commits.
    const first = await read();
    assert.equal(
      first.length,
      1,
      'exact complete original Unicode model output, no preview truncation',
    );
    if (first[0] === unicode) {
      await until(
        read,
        (texts) => texts.length === 1 && texts[0] === formatted,
        'complete Unicode body after Markdown preparation',
      );
      stage('complete_child_log_formatted', { id });
    }
    assert.equal(await log(id).getByRole('alert').count(), 0);
  }
  async function fullLog(id: string) {
    await log(id).getByRole('button', { name: '读取完整子日志', exact: true }).click();
    await log(id)
      .getByText(/^已完整读取子会话日志。/)
      .waitFor();
    assert.ok((await log(id).innerText()).includes(`原会话 ${completed.childSessionId} 截至序号`));
    await assertCompleteLogBody(id);
  }
  const count = () =>
    fetch(`${control}/count`).then((response) => response.json()) as Promise<{
      count: number;
      held: string[];
    }>;
  await select('Original Background', 'original-root');
  await authorize();
  await send('ORIGINAL_PARENT');
  await until(
    count,
    (value) =>
      ['UNICODE_CHILD', 'STOP_CHILD', 'DETACHED_CHILD'].every((key) => value.held.includes(key)),
    'three default worker child SDKHTTP calls held',
  );
  const originalState = await until(
    state,
    (value) =>
      value.selection!.runs.some((row) => row.status === 'completed') &&
      value.selection!.executions.filter((row) => !!row.childSessionId).length === 3,
    'ordinary parent completed while three accepted children remain live',
  );
  const originalRun = originalState.selection!.runs.find((row) => row.status === 'completed')!;
  const tasks = originalState.selection!.executions.filter((row) => !!row.childSessionId);
  assert.equal(tasks.length, 3);
  // Execution and child Session IDs are original durable facts, not manufactured lifecycle rows.
  const taskKeys = tasks.map((row) => ({ id: row.id, childSessionId: row.childSessionId }));
  stage('ordinary_parent_completed_with_live_children', {
    runId: originalRun.id,
    status: originalRun.status,
    taskKeys,
  });
  await fetch(`${control}/release/UNICODE_CHILD`);
  const settled = await until(
    state,
    (value) =>
      value.selection!.executions.some((row) => !!row.childSessionId && row.status === 'succeeded'),
    'one original child settled',
  );
  const completed = settled.selection!.executions.find(
    (row) => !!row.childSessionId && row.status === 'succeeded',
  )!;
  assert.equal(
    settled.selection!.runs.find((row) => row.id === originalRun.id)!.status,
    'completed',
  );
  const spawnStore = new DatabaseSync(join(home!, '.kite-code/unified-agent/default/core.db'), {
    readOnly: true,
  });
  const originalChildren = new Map<string, string>();
  let stopTarget: string | undefined;
  try {
    const originalSpawn = spawnStore.prepare(
      "SELECT intent_json,result_json,call_id FROM execution WHERE id=? AND session_id='original-root' AND origin_store_id=? AND adapter_id='task.spawn' AND state='succeeded'",
    );
    for (const child of tasks) {
      const saved = originalSpawn.get(child.parentExecutionId!, originalStoreId!)!;
      const input = JSON.parse(String(saved.intent_json)) as { prompt: string; taskName: string };
      assert.equal(input.taskName, input.prompt);
      const spawnIndex = ['UNICODE_CHILD', 'STOP_CHILD', 'DETACHED_CHILD'].indexOf(input.prompt);
      assert.ok(spawnIndex >= 0);
      assert.equal(saved.call_id, `original-${spawnIndex}`);
      originalChildren.set(input.prompt, child.id);
      if (input.prompt === 'STOP_CHILD') {
        const details = JSON.parse(String(saved.result_json)).details;
        assert.equal(details.accepted, true);
        assert.equal(details.agent_id, child.childSessionId);
        assert.match(details.target, /^a[1-9][0-9]*$/);
        stopTarget = details.target;
      }
    }
  } finally {
    spawnStore.close();
  }
  assert.equal(originalChildren.size, 3);
  assert.equal(originalChildren.get('UNICODE_CHILD'), completed.id);
  const stopId = originalChildren.get('STOP_CHILD');
  const detachedId = originalChildren.get('DETACHED_CHILD');
  assert.ok(stopId && detachedId && stopTarget);
  const stopChild = tasks.find((row) => row.id === stopId)!;
  const originalStopExecutions = (commandId: string) => {
    const db = new DatabaseSync(join(home!, '.kite-code/unified-agent/default/core.db'), {
      readOnly: true,
    });
    try {
      return db
        .prepare(
          'SELECT id,session_id,run_id,origin_store_id,origin_command_id,adapter_id,state,intent_json,result_json FROM execution WHERE call_id=? AND origin_command_id=? ORDER BY id',
        )
        .all(stopCallId, commandId);
    } finally {
      db.close();
    }
  };
  // One completed child stays readable while the remaining dispatches hold
  // its batch. Check the durable receipt before opening the read-only log.
  const reportFor = async (executionId: string) => {
    const db = new DatabaseSync(join(home!, '.kite-code/unified-agent/default/core.db'), {
      readOnly: true,
    });
    try {
      return db
        .prepare(`
        SELECT status, json_extract(receipt_json, '$.outcome') AS outcome,
               json_extract(receipt_json, '$.reason') AS reason,
               json_extract(receipt_json, '$.runId') AS runId
        FROM command
        WHERE session_id='original-root' AND origin_store_id=? AND kind='job.report'
          AND json_extract(receipt_json, '$.executionId')=?`)
        .get(originalStoreId!, executionId);
    } finally {
      db.close();
    }
  };
  const deferred = await until(
    () => reportFor(completed.id),
    (row) => row?.reason === 'child_batch_pending',
    'the first child report waits for the other two original dispatches',
  );
  assert.equal(deferred!.status, 'accepted');
  assert.equal(deferred!.outcome, 'report_deferred');
  assert.deepEqual(
    (await state()).selection!.runs.map((run) => run.id),
    [originalRun.id],
  );
  const beforeEnvironment = (await count()).count;
  const showEnvironment = page.getByRole('button', { name: '显示会话摘要', exact: true });
  if (await showEnvironment.isVisible()) await showEnvironment.click();
  const environment = page.getByRole('region', { name: '会话摘要', exact: true });
  await environment.locator(`[data-execution-id="${completed.id}"]`).getByRole('button').click();
  const childPane = await nativeRootWithChild(page);
  await childPane.getByRole('region', { name: '子 Agent 详情', exact: true }).waitFor();
  await childPane
    .locator('.session-tab-child .model-output-message .message-markdown')
    .first()
    .waitFor();
  assert.equal(
    (await state()).selection!.session.id,
    'original-root',
    'child navigation retains original control target',
  );
  assert.equal(
    await childPane
      .locator('.session-tab-child')
      .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
      .count(),
    0,
  );
  assert.equal(
    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).count(),
    1,
    'parent composer remains available beside readonly child',
  );
  const childDetail = childPane.locator('.session-tab-child');
  await childDetail.locator('.model-output-message .message-markdown').first().waitFor();
  assert.equal(
    await childDetail.getByRole('button', { name: '查看完整回复', exact: true }).count(),
    0,
  );
  assert.equal(
    await childDetail.getByRole('button', { name: '收起完整回复', exact: true }).count(),
    0,
  );
  // The first visible paragraph is a preview. Markdown removes only the final
  // paragraph newline. Compare every byte of the settled text, including the
  // offscreen nodes, against the fixture's original UTF-8 payload.
  const rendered = Buffer.from(unicode.slice(0, -1));
  const body = childDetail.locator(
    '.model-output-message:not([aria-busy="true"]) .message-markdown',
  );
  const readComplete = async () =>
    (await body.allTextContents()).filter((text) => Buffer.from(text).equals(rendered));
  await until(
    readComplete,
    (matches) => matches.length === 1,
    'retained child conversation renders the complete original Unicode body',
  );
  const viewport = childDetail.locator('.conversation-viewport');
  const initialScroll = await viewport.evaluate((element) => element.scrollTop);
  for (const edge of ['start', 'end'] as const) {
    await viewport.evaluate((element, position) => {
      element.scrollTop = position === 'start' ? 0 : element.scrollHeight;
    }, edge);
    const visible = await body.evaluate((element, position) => {
      const viewport = element.closest('.conversation-viewport')!;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
      const node = position === 'start' ? nodes[0]! : nodes.at(-1)!;
      const offset = position === 'start' ? 0 : node.length - 1;
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const rect = range.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      return rect.height > 0 && rect.top < bounds.bottom && rect.bottom > bounds.top;
    }, edge);
    assert.ok(visible, `child body ${edge} is in view`);
    assert.equal(
      (await readComplete()).length,
      1,
      'scrolling preserves the complete original body',
    );
  }
  await viewport.evaluate((element, top) => {
    element.scrollTop = top;
  }, initialScroll);
  stage('child_unicode_body_verified', {
    originalBytes: Buffer.byteLength(unicode),
    renderedBytes: rendered.length,
  });
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  await page.getByText('ORIGINAL_PARENT_DONE', { exact: true }).first().waitFor();
  assert.equal(
    (await count()).count,
    beforeEnvironment,
    'environment and child return create no Provider work',
  );
  stage('retained_environment_child_navigation', {
    childSessionId: completed.childSessionId,
    provider: beforeEnvironment,
  });
  await select('Newer Background', 'newer-root');
  await authorize();
  await send('NEWER_PARENT');
  await until(count, (value) => value.held.includes('NEWER_CHILD'), 'newer original task held');
  const newerState = await until(
    state,
    (value) =>
      value.selection!.executions.some((row) => !!row.childSessionId) &&
      value.selection!.runs.some((row) => row.status === 'completed') &&
      !value.selection!.runs.some((row) => row.isActive),
    'newer ordinary parent completed with its live child retained',
  );
  const newerTask = newerState.selection!.executions.find((row) => !!row.childSessionId)!;
  const beforeReadonly = (await count()).count;
  const readOnlyStart = await app!.evaluate(
    () => (globalThis as Globals).backgroundPhysical.length,
  );
  await openSessionTools(page);
  await overview().getByRole('button', { name: '打开后台总览', exact: true }).click();
  await card(completed.id).waitFor();
  assert.match(await card(completed.id).innerText(), /· succeeded/);
  assert.match(
    await card(stopId).innerText(),
    new RegExp(`原父轮次 ${originalRun.id} · completed`),
  );
  const savedOutput = card(completed.id).getByRole('region', {
    name: `Job 已保存输出 · ${completed.id}`,
    exact: true,
  });
  await savedOutput.getByRole('button', { name: '读取完整已保存输出', exact: true }).click();
  await savedOutput.getByText('已完整读取截至输出序号 1 的已保存内容。', { exact: true }).waitFor();
  const progressRows = savedOutput.locator('ol[aria-label="已保存输出记录"] > li');
  assert.equal(await progressRows.count(), 1);
  assert.equal(await progressRows.first().getAttribute('data-stream'), 'progress');
  const childProgress = JSON.parse(await progressRows.first().locator('pre').innerText()) as {
    childSessionId: string;
    runId: string;
  };
  assert.equal(childProgress.childSessionId, completed.childSessionId);
  assert.equal(typeof childProgress.runId, 'string');
  assert.equal(await savedOutput.getByRole('alert').count(), 0);
  await savedOutput.getByRole('button', { name: '关闭输出', exact: true }).click();
  await fullLog(completed.id);
  assert.ok(
    (await log(completed.id).innerText()).includes(childProgress.runId),
    'original saved child Run matches complete child log',
  );
  await select('Original Background', 'original-root');
  await select('Newer Background', 'newer-root');
  await card(completed.id).waitFor();
  await log(completed.id).getByRole('button', { name: '关闭子日志', exact: true }).click();
  assert.equal(await log(completed.id).locator('pre').count(), 0);
  await fullLog(completed.id);
  await overview().getByRole('button', { name: '刷新后台总览', exact: true }).click();
  await card(stopId).waitFor();
  assert.equal(
    await card(stopId)
      .getByRole('button', { name: /^停止后台执行/ })
      .count(),
    0,
  );
  assert.equal(
    (await count()).count,
    beforeReadonly,
    'directory/full log/refresh create no Provider work',
  );
  const readonlyPhysical = await app!.evaluate(() => (globalThis as Globals).backgroundPhysical);
  assert.deepEqual(
    sessionWrites(readonlyPhysical.slice(readOnlyStart)),
    [],
    'overview, full log, close and refresh add no business mutations',
  );
  const beforeStop = readonlyPhysical.length;
  await overview().getByRole('button', { name: '关闭后台总览', exact: true }).click();
  await select('Original Background', 'original-root');
  await send(stopPrompt);
  await page.getByText('ORIGINAL_STOP_DONE', { exact: true }).waitFor();
  const stopPhysical = await app!.evaluate(() => (globalThis as Globals).backgroundPhysical);
  const stops = sessionWrites(stopPhysical.slice(beforeStop));
  assert.equal(stops.length, 1, 'one original parent input for the requested stop');
  assert.equal(stops[0]!.method, 'POST');
  assert.equal(stops[0]!.path, '/v1/sessions/original-root/commands');
  const stopBody = JSON.parse(stops[0]!.body!);
  assert.equal(stopBody.content, stopPrompt);
  assert.equal(stopBody.expectedStoreId, storeId);
  const stopExecutions = originalStopExecutions(stopBody.commandId);
  assert.equal(stopExecutions.length, 1);
  const stopExecution = stopExecutions[0]!;
  assert.equal(stopExecution.session_id, 'original-root');
  assert.equal(stopExecution.origin_store_id, originalStoreId);
  assert.equal(stopExecution.adapter_id, 'task.interrupt');
  assert.equal(stopExecution.state, 'succeeded');
  assert.equal(JSON.parse(String(stopExecution.intent_json)).agentId, stopTarget);
  const result = JSON.parse(String(stopExecution.result_json)).details;
  assert.equal(result.accepted, true);
  assert.equal(result.agent_id, stopChild.childSessionId);
  assert.equal(result.outcome, 'cancel_requested');
  const stopJournal = (await state()).callerSubmissions!.filter(
    (row) => row.request.commandId === stopBody.commandId,
  );
  assert.equal(stopJournal.length, 1, 'original stop instruction journal retained');
  assert.equal(stopJournal[0]!.scope.sessionId, 'original-root');
  assert.equal(stopJournal[0]!.scope.storeId, storeId);
  await openSessionTools(page);
  await overview().getByRole('button', { name: '打开后台总览', exact: true }).click();
  await until(
    async () => card(stopId).innerText(),
    (value) => /· cancelled/.test(value),
    'original requested child cancelled',
  );
  assert.match(await card(detachedId).innerText(), /· running/);
  assert.doesNotMatch(await card(detachedId).innerText(), /停止已请求/);
  assert.match(await card(newerTask.id).innerText(), /· running/);
  assert.doesNotMatch(await card(newerTask.id).innerText(), /停止已请求/);
  stage('exact_original_stop', {
    stopId,
    detachedId,
    newerId: newerTask.id,
    stops,
    interruptExecutionId: stopExecution.id,
  });
  await fetch(`${control}/release/all`);
  await select('Original Background', 'original-root');
  const accepted = await until(
    () => reportFor(completed.id),
    (row) => row?.status === 'applied',
    'the deferred child report is received after the remaining dispatches settle',
  );
  assert.ok(accepted!.outcome === 'report_received' || accepted!.outcome === 'report_started');
  await until(
    state,
    (value) =>
      value.selection!.runs.find((row) => row.id === originalRun.id)?.status === 'completed' &&
      value.selection!.runs.some(
        (row) => row.id === accepted!.runId && row.status === 'completed',
      ) &&
      value
        .selection!.executions.filter((row) => !!row.childSessionId)
        .every((row) => ['succeeded', 'failed', 'cancelled'].includes(row.status)) &&
      !value.selection!.runs.some((row) => row.isActive),
    'original parent and reliable result continuations settled after precise stop',
  );
  await select('Newer Background', 'newer-root');
  await until(
    state,
    (value) => !value.selection!.runs.some((row) => row.isActive),
    'newer parent settled',
  );
  await overview().getByRole('button', { name: '刷新后台总览', exact: true }).click();
  await until(
    async () => card(detachedId).innerText(),
    (value) => /· succeeded/.test(value),
    'detached task settled through original provider gate',
  );
  await until(
    async () => card(newerTask.id).innerText(),
    (value) => /· succeeded/.test(value),
    'newer task settled through original provider gate',
  );
  await overview().getByRole('button', { name: '关闭后台总览', exact: true }).click();
  assert.equal(await overview().getByRole('article').count(), 0);
  const physical = await app!.evaluate(() => (globalThis as Globals).backgroundPhysical);
  assert.ok(
    physical.some(
      (row) =>
        row.model &&
        row.model.sessionId === completed.childSessionId &&
        row.model.complete &&
        row.model.matchesOriginal,
    ),
  );
  assert.deepEqual(
    sessionWrites(physical.slice(stopPhysical.length)),
    [],
    'settlement and navigation never resubmit a stop',
  );
  await page.context().tracing.stop({ path: join(home!, 'window-trace.zip') });
  const originalServicePid = childPid!;
  await close();
  const restoreResponse = await fetch(`${control}/restore?pid=${originalServicePid}`);
  assert.equal(restoreResponse.status, 200, await restoreResponse.clone().text());
  const baseline = (await restoreResponse.json()) as {
    cursor: string;
    calls: number;
    desktopUserVersion: number;
    originalStoreId: string;
    restoredStoreId: string;
  };
  assert.equal(baseline.originalStoreId, originalStoreId);
  assert.equal(baseline.desktopUserVersion, 12);
  assert.notEqual(baseline.restoredStoreId, originalStoreId);
  storeId = baseline.restoredStoreId;
  stage('restored_cold_launch', {
    originalStoreId,
    restoredStoreId: storeId,
    cursor: baseline.cursor,
  });
  const callsBeforeCold = (await count()).count;
  assert.equal(baseline.calls, callsBeforeCold);
  page = await launch();
  await select('Newer Background', 'newer-root');
  await openSessionTools(page);
  await overview().getByRole('button', { name: '打开后台总览', exact: true }).click();
  await card(completed.id).waitFor();
  for (const id of [...tasks.map((row) => row.id), newerTask.id]) {
    await card(id).getByText(`原 Store ${originalStoreId}`, { exact: true }).waitFor();
    await card(id).getByText('恢复历史，只读。当前连接已使用新 Store。', { exact: true }).waitFor();
    assert.equal(
      await card(id)
        .getByRole('button', { name: `停止后台执行 · ${id}`, exact: true })
        .count(),
      0,
    );
  }
  const coldJournal = (await state()).callerSubmissions!.filter(
    (row) => row.request.commandId === stopBody.commandId,
  );
  assert.equal(coldJournal.length, 1);
  assert.equal(coldJournal[0]!.scope.storeId, originalStoreId);
  assert.equal(coldJournal[0]!.scope.sessionId, 'original-root');
  assert.deepEqual(originalStopExecutions(stopBody.commandId), stopExecutions);
  assert.match(await card(stopId).innerText(), /· cancelled/);
  assert.equal(coldJournal[0]!.request.expectedStoreId, originalStoreId);
  assert.equal(coldJournal[0]!.request.commandId, stopBody.commandId);
  const coldSavedOutput = card(completed.id).getByRole('region', {
    name: `Job 已保存输出 · ${completed.id}`,
    exact: true,
  });
  await coldSavedOutput.getByRole('button', { name: '读取完整已保存输出', exact: true }).click();
  await coldSavedOutput
    .getByText('已完整读取截至输出序号 1 的已保存内容。', { exact: true })
    .waitFor();
  const coldProgress = coldSavedOutput.locator('ol[aria-label="已保存输出记录"] > li');
  assert.equal(await coldProgress.count(), 1);
  assert.equal(await coldProgress.first().getAttribute('data-stream'), 'progress');
  assert.deepEqual(
    JSON.parse(await coldProgress.first().locator('pre').innerText()),
    childProgress,
  );
  assert.equal(await coldSavedOutput.getByRole('alert').count(), 0);
  await fullLog(completed.id);
  assert.ok((await log(completed.id).innerText()).includes(childProgress.runId));
  await log(completed.id).getByRole('button', { name: '刷新子日志', exact: true }).click();
  // Refresh preserves the last complete facts while loading; their old heading
  // cannot prove the new physical GET and full transfer have finished.
  await until(
    () => app!.evaluate(() => (globalThis as Globals).backgroundPhysical),
    (rows) => rows.filter((row) => row.model?.runId === childProgress.runId).length >= 2,
    'second complete original child ModelOutput response',
  );
  await until(
    () => log(completed.id).getAttribute('aria-busy'),
    (busy) => busy !== 'true',
    'complete original child log read',
  );
  await log(completed.id)
    .getByText(/^已完整读取子会话日志。/)
    .waitFor();
  await assertCompleteLogBody(completed.id);
  await overview().getByRole('button', { name: '刷新后台总览', exact: true }).click();
  await card(completed.id).waitFor();
  const coldPhysical = await app!.evaluate(() => (globalThis as Globals).backgroundPhysical);
  assert.deepEqual(sessionWrites(coldPhysical), [], 'cold observation cannot replay writes');
  const coldDirectory = coldPhysical.filter(
    (row) => row.path === '/v1/background-executions' && row.responseStoreId !== undefined,
  );
  assert.ok(coldDirectory.length > 0);
  for (const row of coldDirectory) {
    assert.equal(new URLSearchParams(row.query).get('storeId'), storeId);
    assert.equal(row.responseStoreId, storeId);
    assert.ok(
      row.executionOrigins!.every((execution) => execution.originStoreId === originalStoreId),
    );
  }
  const childModels = coldPhysical.filter(
    (row) => row.path.endsWith('/model-output') && row.model?.runId === childProgress.runId,
  );
  assert.ok(childModels.length >= 2, 'original child full ModelOutput read and refresh');
  for (const row of childModels) {
    assert.equal(new URLSearchParams(row.query).get('storeId'), storeId);
    assert.equal(row.responseStoreId, storeId);
    assert.equal(row.model!.sessionId, completed.childSessionId);
    assert.equal(row.model!.contentBytes, Buffer.byteLength(unicode));
    assert.equal(row.model!.matchesOriginal, true);
    assert.equal(row.model!.complete, true);
  }
  assert.ok(
    coldPhysical.some((row) => row.path === `/v1/sessions/${completed.childSessionId}/messages`),
  );
  assert.ok(coldPhysical.some((row) => row.path.includes(`/executions/${completed.id}/output`)));
  const coldProviderCalls = (await count()).count;
  assert.equal(coldProviderCalls, callsBeforeCold);
  await page.context().tracing.stop({ path: join(home!, 'cold-trace.zip') });
  const baselineProofResponse = await fetch(`${control}/verify-cold-baseline`);
  assert.equal(baselineProofResponse.status, 200);
  const beforeRemovalSnapshot = await baselineProofResponse.json();
  const removedDirectory = (await state()).directory!;
  const workspace = removedDirectory.workspaces.find((w) => w.id === 'w')!;
  assert.ok(removedDirectory.workspaces.some((w) => w.id === 'other-workspace'));
  const targetRoots = removedDirectory.sessions.filter((s) => s.workspaceId === workspace.id);
  assert.ok(targetRoots.length >= 2);
  writeFileSync(join(home!, 'workspace', 'retained-project-file'), 'original project bytes');
  await app!.evaluate(() => {
    // The completed cold observation is already retained in coldPhysical.
    // Measure removal controls from their own original operation boundary.
    (globalThis as Globals).backgroundPhysical = [];
  });
  const workspaceMore = page.getByRole('button', {
    name: `${workspace.name} 更多操作`,
    exact: true,
  });
  const removalDialogPage = await until(
    async () => app!.windows().find((view) => view.url().endsWith('/global-dialog.html')),
    (view) => !!view,
    'real workspace confirmation window',
  );
  const removalDialog = removalDialogPage!.getByRole('alertdialog', {
    name: `移除项目“${workspace.name}”？`,
    exact: true,
  });
  const keepProject = removalDialog.getByRole('button', { name: '保留项目', exact: true });
  const confirmRemove = removalDialog.getByRole('button', { name: '移除项目', exact: true });
  const openRemoval = async () => {
    await page.locator('.space-heading').filter({ has: workspaceMore }).hover();
    await workspaceMore.click();
    await page.getByRole('menuitem', { name: `移除 ${workspace.name}`, exact: true }).click();
    await removalDialog.waitFor();
  };
  await openRemoval();
  await until(
    () => keepProject.evaluate((button) => button.ownerDocument.activeElement === button),
    (focused) => focused,
    'default focus keeps the project',
  );
  assert.match(await removalDialog.innerText(), /未结束或结果未知的执行证据会继续保留/);
  assert.match(await removalDialog.innerText(), /不会删除工作目录中的文件/);
  await keepProject.click();
  await removalDialog.waitFor({ state: 'hidden' });
  const cancellation = await app!.evaluate(() => (globalThis as Globals).backgroundPhysical);
  assert.equal(cancellation.filter((r) => r.method === 'POST').length, 0);
  assert.ok((await state()).directory!.workspaces.some((w) => w.id === workspace.id));
  await app!.evaluate((_electron, workspaceId) => {
    const original = globalThis.fetch;
    let drop = true;
    globalThis.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const response = await original(...args);
        if (
          drop &&
          args[1]?.method === 'POST' &&
          new URL(String(args[0])).pathname === `/v1/workspaces/${workspaceId}/remove` &&
          response.ok
        ) {
          drop = false;
          throw Error('owned lost removal reply');
        }
        return response;
      },
      { preconnect: original.preconnect },
    );
  }, workspace.id);
  await openRemoval();
  await confirmRemove.click();
  await page.getByText('移除结果待确认。', { exact: true }).waitFor();
  const removalLookup = () => page.getByRole('button', { name: '查询项目移除结果', exact: true });
  await removalLookup().waitFor();
  const unknown = (await state()).workspaceRemovalSubmissions!.find(
    (r) => r.workspaceId === workspace.id,
  )!;
  assert.equal(unknown.phase, 'unknown');
  assert.equal(unknown.storeId, storeId);
  assert.ok(unknown.commandId);
  const removalPhysical = await app!.evaluate(() => (globalThis as Globals).backgroundPhysical);
  const removePosts = removalPhysical.filter((r) => r.method === 'POST');
  assert.equal(removePosts.length, 1);
  assert.equal(removePosts[0]!.path, `/v1/workspaces/${workspace.id}/remove`);
  assert.deepEqual(JSON.parse(removePosts[0]!.body!), {
    expectedStoreId: storeId,
    commandId: unknown.commandId,
  });
  await close();
  page = await launch(true);
  const coldRemoval = (await state()).workspaceRemovalSubmissions!.find(
    (r) => r.commandId === unknown.commandId,
  )!;
  assert.equal(coldRemoval.phase, 'unknown');
  assert.equal(coldRemoval.storeId, storeId);
  assert.equal(coldRemoval.workspaceId, workspace.id);
  assert.equal(
    (await app!.evaluate(() => (globalThis as Globals).backgroundPhysical)).filter(
      (r) => r.method === 'POST',
    ).length,
    0,
  );
  await removalLookup().click();
  await page
    .getByRole('menuitem', { name: `查看 ${unknown.label} 的移除结果`, exact: true })
    .click();
  await until(
    state,
    (value) =>
      value.workspaceRemovalSubmissions?.some(
        (r) => r.commandId === unknown.commandId && r.phase === 'applied',
      ) === true,
    'cold original removal receipt',
  );
  await page.locator('.native-toast-card').getByText('项目已移除', { exact: true }).waitFor();
  const applied = (await state()).workspaceRemovalSubmissions!.find(
    (r) => r.commandId === unknown.commandId,
  )!;
  assert.equal(applied.receipt!.deletedRoots, targetRoots.length);
  assert.ok(applied.receipt!.deletedSessions > targetRoots.length);
  assert.equal(applied.receipt!.stopConfirmed, false);
  assert.equal(applied.receipt!.originStoreId, storeId);
  await until(
    state,
    (value) =>
      value.directory?.unavailable === false &&
      !value.directory.workspaces.some((w) => w.id === workspace.id),
    'removed directory',
  );
  const removed = (await state()).directory!;
  assert.ok(removed.workspaces.some((w) => w.id !== workspace.id));
  assert.ok(removed.sessions.every((s) => s.workspaceId !== workspace.id));
  assert.equal(
    await page.getByRole('button', { name: 'Original Background', exact: true }).count(),
    0,
  );
  const lookupPhysical = await app!.evaluate(() => (globalThis as Globals).backgroundPhysical);
  assert.equal(lookupPhysical.filter((r) => r.method === 'POST').length, 0);
  assert.ok(
    lookupPhysical.some(
      (r) => r.path === `/v1/workspaces/${workspace.id}/removals/${unknown.commandId}`,
    ),
  );
  await app!.evaluate(
    ({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    },
    join(home!, 'workspace'),
  );
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  await until(
    state,
    (value) =>
      value.directory?.workspaces.some(
        (w) => w.rootUri === workspace.rootUri && w.id !== workspace.id,
      ) === true,
    're-add same directory with a fresh identity',
  );
  assert.equal(
    readFileSync(join(home!, 'workspace', 'retained-project-file'), 'utf8'),
    'original project bytes',
  );
  assert.equal((await count()).count, coldProviderCalls);
  const removalReport = {
    beforeRemovalSnapshot,
    unknown,
    applied,
    removePosts,
    lookupPhysical,
    targetRoots: targetRoots.map((s) => s.id),
    retainedFiles: true,
    providerCalls: coldProviderCalls,
    normalColdReopen: true,
  };
  writeFileSync(join(home!, 'workspace-removal-report.json'), JSON.stringify(removalReport));
  stage('workspace_removal_original_sidebar_cold_GET_and_readd', {
    commandId: applied.commandId,
    deletedRoots: applied.receipt!.deletedRoots,
    deletedSessions: applied.receipt!.deletedSessions,
    posts: removePosts.length,
    retainedFiles: true,
    providerCalls: coldProviderCalls,
  });
  await page.context().tracing.stop({ path: join(home!, 'workspace-removal-cold-trace.zip') });
  await close();
  writeFileSync(
    join(home!, 'background-report.json'),
    JSON.stringify({
      pids,
      originalStoreId,
      restoredStoreId: storeId,
      childSessionId: completed.childSessionId,
      childRunId: childProgress.runId,
      physical,
      coldPhysical,
      callsBeforeCold,
      coldProviderCalls,
      executionIds: [...tasks.map((row) => row.id), newerTask.id],
      stoppedId: stopId,
    }),
  );
  stage('complete', {
    originalStoreId,
    restoredStoreId: storeId,
    childSessionId: completed.childSessionId,
    childRunId: childProgress.runId,
    stoppedId: stopId,
    fullUnicodeBytes: Buffer.byteLength(unicode),
    coldCursor: baseline.cursor,
    pids,
  });
} catch (error) {
  if (app) {
    const windows = app.windows();
    writeFileSync(
      join(home!, 'window-failure-urls.json'),
      JSON.stringify({
        error: String(error),
        windows: windows.map((page) => page.url()),
      }),
    );
    // Startup may fail before network instrumentation or tracing exists. Capture
    // each available renderer independently so a missing diagnostic cannot hide it.
    for (const [index, page] of windows.entries()) {
      try {
        writeFileSync(
          join(home!, `window-failure-${index}.txt`),
          await page.locator('body').innerText(),
        );
      } catch {}
      try {
        await page.screenshot({
          path: join(home!, `window-failure-${index}.png`),
          fullPage: true,
          timeout: 5000,
        });
      } catch {}
      try {
        writeFileSync(
          join(home!, `window-failure-${index}-state.json`),
          JSON.stringify(
            await page.evaluate(async () =>
              window.kiteNative
                ? window.kiteNative.request({ method: 'state', generation: 1 })
                : null,
            ),
          ),
        );
      } catch {}
    }
    try {
      writeFileSync(
        join(home!, 'background-failure-physical.json'),
        JSON.stringify(await app.evaluate(() => (globalThis as Globals).backgroundPhysical ?? [])),
      );
    } catch {}
    for (const page of windows) {
      try {
        await page.context().tracing.stop({ path: join(home!, 'window-failure-trace.zip') });
        break;
      } catch {}
    }
    stage('failure', { error: String(error) });
  }
  await fetch(`${control}/release/all`).catch(() => {});
  try {
    await close();
  } catch {}
  throw error;
} finally {
  writeFileSync(join(home!, 'background-owned-pids.json'), JSON.stringify(pids));
  if (childPid)
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {}
  if (app) {
    const owned = app,
      timer = setTimeout(() => owned.process().kill('SIGKILL'), 2000);
    try {
      await owned.close();
    } finally {
      clearTimeout(timer);
    }
  }
}
