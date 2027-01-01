import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { verifyModelInputSnapshot } from '@kite-ai/client';
import { _electron } from 'playwright';
import type { NativeState } from '../src/native-bridge';
import { readNativeCallerRequest } from './native-caller-body.fixture';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';
import { waitForNativeRun } from './native-run-state.fixture';

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [outdir, root, _dataRoot, storeId, _endpoint, electronExecutable, control, bunExecutable] =
  process.argv.slice(2) as [string, string, string, string, string, string, string, string];
const launch = () =>
  _electron.launch({
    executablePath: electronExecutable,
    args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
    cwd: outdir,
    env: { HOME: root!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    timeout: 10000,
  });
let app = await launch();
const pids: number[] = [];
let assertions = 0;
function eq(actual: unknown, expected: unknown) {
  assert.equal(actual, expected);
  assertions++;
}
const count = async () => Number(await (await fetch(`${control}/count`)).text());
async function waitState(
  page: import('playwright').Page,
  predicate: (value: NativeState) => boolean,
) {
  const deadline = Date.now() + 10000;
  for (;;) {
    const value = await page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
    if (predicate(value)) return value;
    if (Date.now() >= deadline) throw Error('native_compression_state_timeout');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
async function quitOwned() {
  const parent = await app.evaluate(() => process.pid);
  const line = String(execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm=']))
    .split('\n')
    .find((line) => {
      const fields = line.trim().split(/\s+/);
      return Number(fields[1]) === parent && fields.slice(2).join(' ') === bunExecutable;
    });
  const pid = Number(line?.trim().split(/\s+/)[0]);
  assert.ok(pid > 0);
  assertions++;
  pids.push(pid);
  await app.evaluate(({ app }) => app.quit());
  await app.close();
  let stopped = false;
  try {
    process.kill(pid, 0);
  } catch {
    stopped = true;
  }
  eq(stopped, true);
}
try {
  let page = await nativeRootPage(app, 10000);
  page.setDefaultTimeout(10000);
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith('native_permission_attempt ')) console.error(text);
  });
  await selectNativeFixtureSession(page, 'Native A', 's');
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await page.waitForFunction(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return (
      state.selection?.session.id === 's' &&
      !state.selection.viewLoading &&
      state.selection.canReadContext
    );
  });
  await page.waitForFunction(
    () =>
      document.querySelector(
        'textarea[aria-label="当前会话私有草稿"]:not([readonly]):not([disabled])',
      ) !== null,
  );
  await openSessionTools(page);
  await page.evaluate(
    async ({ generation, storeId }) => {
      const identity = (state: NativeState) => {
        if (
          state.generation !== generation ||
          state.selection?.storeId !== storeId ||
          state.selection.session.id !== 's' ||
          state.selection.session.workspaceId !== 'w'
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
          const facts = fresh.selection!.permissions!;
          if (
            fresh.permissionSubmissions.some((entry) =>
              ['saved', 'submitting', 'unknown'].includes(entry.phase),
            )
          )
            throw Error('permission_fixture_original_intent_pending');
          if (
            (kind === 'permission.mode' && facts.mode.mode === 'full') ||
            (kind === 'permission.trust' && facts.trust.trusted)
          )
            break;
          const observationId = facts.observationId;
          const before = intentIds(fresh);
          console.error(
            'native_permission_attempt ' +
              JSON.stringify({ kind, attempt, observationId, phase: 'choice' }),
          );
          try {
            await window.kiteNative!.request(
              kind === 'permission.mode'
                ? { method: kind, generation, observationId, mode: 'full', makeDefault: false }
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
      const deadline = Date.now() + 10000;
      for (;;) {
        const verified = (await window.kiteNative!.request({
          method: 'permission.refresh',
          generation,
        })) as NativeState;
        identity(verified);
        const facts = verified.selection!.permissions;
        if (
          !verified.selection!.permissionUnavailable &&
          facts?.mode.mode === 'full' &&
          facts.trust.trusted
        )
          break;
        if (Date.now() >= deadline) throw Error('permission_fixture_controls_unverified');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    { generation: 1, storeId },
  );
  await page.getByText('当前模式：full；默认模式：auto', { exact: true }).waitFor();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  await page.locator('[data-native-history-ready]').waitFor({ state: 'attached' });
  await page.evaluate(() => {
    const events: string[] = [];
    Object.defineProperty(window, '__compressionInputEvents', { value: events });
    document.addEventListener(
      'submit',
      (event) => {
        if (
          (event.target as HTMLFormElement).querySelector(
            '[role="textbox"][aria-label="当前会话私有草稿"]',
          )
        )
          events.push(event.type);
      },
      { capture: true },
    );
  });
  await page.getByRole('textbox', { name: '当前会话私有草稿' }).fill('Original actual user source');
  // One real click waits for current actionability; a prior trial does not reserve the read gate.
  eq(
    await page.getByRole('textbox', { name: '当前会话私有草稿' }).inputValue(),
    'Original actual user source',
  );
  await selectNativeFixtureModel(page, 'local');
  await page.getByRole('button', { name: '发送明确的新轮次' }).click();
  eq(
    await page.evaluate(() => (Reflect.get(window, '__compressionInputEvents') as string[]).length),
    1,
  );
  const submitted = await waitState(page, (state) =>
    state.inputSubmissions.some(
      (item) => item.intent.kind === 'run.start' && item.phase === 'accepted',
    ),
  );
  const firstInputs = submitted.inputSubmissions.filter((item) => item.intent.kind === 'run.start');
  eq(firstInputs.length, 1);
  eq(firstInputs[0]!.sessionId, 's');
  eq(firstInputs[0]!.intent.expectedStoreId, storeId);
  eq(
    (
      (await readNativeCallerRequest(
        page,
        submitted.generation,
        firstInputs[0]!.intent.commandId,
      )) as { content: string }
    ).content,
    'Original actual user source',
  );
  await fetch(`${control}/entered`);
  await fetch(`${control}/release`);
  await waitForNativeRun(page, {
    storeId,
    sessionId: 's',
    commandId: firstInputs[0]!.intent.commandId,
  });
  eq(await count(), 1);
  // The formal compressor requires older settled user history to reduce.
  // Produce that history through the same actual Native input path.
  await page
    .getByRole('textbox', { name: '当前会话私有草稿' })
    .fill('New task: Qualifying second settled user turn');
  await selectNativeFixtureModel(page, 'local');
  await page.getByRole('button', { name: '发送明确的新轮次' }).click();
  await page
    .getByTestId('content')
    .getByText('Second actual answer completing the settled history', { exact: false })
    .waitFor();
  await waitState(
    page,
    (value) =>
      value.selection?.runs.length === 2 && value.selection.runs.every((run) => !run.isActive),
  );
  eq(await count(), 2);
  let panel = page.getByRole('region', { name: '当前所选上下文' });
  await panel.getByRole('button', { name: '读取当前所选上下文' }).click();
  const focus = `${'完整说明。'.repeat(3000)} FULL_FOCUS_TAIL`;
  await panel.getByRole('textbox', { name: '完整压缩重点' }).fill(focus);
  await app.evaluate(
    `(()=>{const original=globalThis.fetch;globalThis.__compactOriginal=original;globalThis.__compactPosts=0;globalThis.fetch=async(input,init)=>{const request=new Request(input,init);if(request.method!=='POST'||!new URL(request.url).pathname.endsWith('/context/compress'))return original(input,init);globalThis.__compactPosts++;const body=Buffer.from(await request.arrayBuffer());const http=process.getBuiltinModule('node:http');return await new Promise((resolve,reject)=>{const outgoing=http.request(request.url,{method:'POST',headers:Object.fromEntries(request.headers)},response=>{response.destroy();outgoing.destroy();reject(new TypeError('owned_compression_response_lost'));});outgoing.on('error',reject);outgoing.end(body);});};})()`,
  );
  await panel.getByRole('button', { name: '明确请求手动压缩' }).click();
  await panel.getByText(/手动压缩：unknown/).waitFor();
  eq(await app.evaluate('globalThis.__compactPosts'), 1);
  await fetch(`${control}/compression-entered`);
  const active = await waitState(
    page,
    (value) => value.selection?.activeCommand?.kind === 'context.compress',
  );
  const compressionId = active.selection!.activeCommand!.id;
  await page
    .getByRole('textbox', { name: '当前会话私有草稿' })
    .fill('New task: Explicit follow-up during original compression');
  await page.getByRole('button', { name: '排队压缩后的输入' }).click();
  await waitState(page, (value) =>
    value.inputSubmissions.some(
      (entry) => entry.intent.kind === 'input.follow_up' && entry.phase === 'accepted',
    ),
  );
  const queued = await page.evaluate(
    async () =>
      (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
  );
  const follow = queued.inputSubmissions.find((value) => value.intent.kind === 'input.follow_up');
  eq(follow?.intent.kind, 'input.follow_up');
  eq(follow?.phase, 'accepted');
  const followRequest = await readNativeCallerRequest(
    page,
    queued.generation,
    follow!.intent.commandId,
  );
  eq(
    followRequest.kind === 'input.follow_up' && followRequest.afterRunId,
    queued.selection!.runs.find((value) => value.isActive)!.id,
  );
  eq(
    followRequest.kind === 'input.follow_up' && followRequest.contextSelectionId,
    queued.selection!.session.contextSelectionId,
  );
  eq(await count(), 3);
  await fetch(`${control}/release-compression`);
  await page.getByText('Next actual answer', { exact: false }).first().waitFor();
  eq(await count(), 4);
  await page.getByRole('button', { name: 'Native B', exact: true }).click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native B', { exact: true })
    .waitFor();
  await page.waitForFunction(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return (
      state.selection?.session.id === 'other' &&
      !state.selection.viewLoading &&
      state.selection.canReadContext
    );
  });
  await page.waitForFunction(
    () =>
      document.querySelector(
        'textarea[aria-label="当前会话私有草稿"]:not([readonly]):not([disabled])',
      ) !== null,
  );
  await openSessionTools(page);
  // The original caller intent remains queryable independently of the current view.
  const lookedUp = await page.evaluate(
    async (commandId) =>
      window.kiteNative!.request({ method: 'lookupCompression', generation: 1, commandId }),
    compressionId,
  );
  assert.ok(lookedUp && 'id' in lookedUp && lookedUp.id === compressionId);
  const original = await page.evaluate(
    async () =>
      (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
  );
  const saved = original.compressionSubmissions?.find(
    (entry) => entry.intent.commandId === compressionId,
  );
  eq(saved?.sessionId, 's');
  eq(saved?.run?.status, 'completed');
  eq(await count(), 4);
  eq(await app.evaluate('globalThis.__compactPosts'), 1);
  await app.evaluate('globalThis.fetch=globalThis.__compactOriginal');
  await page.getByRole('button', { name: 'Native A', exact: true }).click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await page.waitForFunction(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return (
      state.selection?.session.id === 's' &&
      !state.selection.viewLoading &&
      state.selection.canReadContext
    );
  });
  await page.waitForFunction(
    () =>
      document.querySelector(
        'textarea[aria-label="当前会话私有草稿"]:not([readonly]):not([disabled])',
      ) !== null,
  );
  await openSessionTools(page);
  panel = page.getByRole('region', { name: '当前所选上下文' });
  await panel.getByRole('button', { name: '读取当前所选上下文' }).click();
  await panel.getByText(/活动压缩记录/).waitFor();
  const observed = await page.evaluate(
    async () =>
      await window.kiteNative!.request({
        method: 'context.read',
        generation: 1,
        sessionId: 's',
        readId: 'assert-record',
      }),
  );
  const compression =
    observed && 'page' in observed && 'compression' in observed.page
      ? observed.page.compression
      : undefined;
  assert.ok(compression);
  assertions++;
  eq(compression.originStoreId, storeId);
  eq(compression.originSessionId, 's');
  const directory = await page.evaluate(
    async ({ storeId }) =>
      await window.kiteNative!.request({
        method: 'modelInputs.list',
        generation: 1,
        sessionId: 's',
        expectedStoreId: storeId,
        readId: 'compression-model-directory',
        limit: 200,
      }),
    { storeId: storeId! },
  );
  eq(
    directory &&
      'items' in directory &&
      directory.items.some(
        (value) =>
          value.executionId === compression.modelExecutionId &&
          value.originCommandId === compressionId,
      ),
    true,
  );
  const bodies = await (await fetch(`${control}/requests`)).json();
  eq(JSON.stringify(bodies[2]).includes(focus), true);
  eq(
    (await page.locator('main').innerText()).includes(
      'Original actual answer with preserved source',
    ),
    true,
  );
  await page
    .getByRole('textbox', { name: '当前会话私有草稿' })
    .fill('New task: Next explicit user');
  await selectNativeFixtureModel(page, 'local');
  await page.getByRole('button', { name: '发送明确的新轮次' }).click();
  await waitState(
    page,
    (value) =>
      value.selection?.runs.length === 5 && value.selection.runs.every((run) => !run.isActive),
  );
  eq(await count(), 5);
  const nextBodies = await (await fetch(`${control}/requests`)).json();
  eq(
    JSON.stringify(nextBodies[4]).includes('Factual recorded summary of original user and answer'),
    true,
  );
  const recorded = await page.evaluate(async (storeId) => {
    const directory = await window.kiteNative!.request({
      method: 'modelInputs.list',
      generation: 1,
      sessionId: 's',
      expectedStoreId: storeId,
      readId: 'next-input-directory',
      limit: 200,
    });
    if (!directory || !('items' in directory)) throw Error('missing_input_directory');
    const executionId = directory.items.at(-1)!.executionId;
    const opened = await window.kiteNative!.request({
      method: 'modelInput.open',
      generation: 1,
      sessionId: 's',
      expectedStoreId: storeId,
      executionId,
      readId: 'next-recorded-input',
    });
    if (!opened || !('wireBytes' in opened)) throw Error('missing_recorded_input');
    const bytes = new Uint8Array(Number(opened.wireBytes));
    let offset = 0;
    for (;;) {
      const chunk = await window.kiteNative!.request({
        method: 'modelInput.read',
        generation: 1,
        readId: 'next-recorded-input',
        offset,
        limit: 65536,
      });
      if (!chunk || !('data' in chunk) || !('eof' in chunk)) throw Error('missing_input_chunk');
      const raw = atob(chunk.data);
      for (let i = 0; i < raw.length; i++) bytes[offset + i] = raw.charCodeAt(i);
      offset = chunk.nextOffset;
      if (chunk.eof) break;
    }
    await window.kiteNative!.request({
      method: 'modelInput.close',
      generation: 1,
      readId: 'next-recorded-input',
    });
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  }, storeId!);
  const verifiedInput = await verifyModelInputSnapshot(recorded);
  eq(verifiedInput.storeId, storeId);
  eq(verifiedInput.sessionId, 's');
  eq(
    JSON.stringify(verifiedInput).includes('Factual recorded summary of original user and answer'),
    true,
  );
  eq(JSON.stringify(verifiedInput).includes('Next explicit user'), true);
  await panel.getByRole('button', { name: '读取当前所选上下文' }).click();
  await panel.getByRole('button', { name: '预检并重置压缩点' }).click();
  const reset = await waitState(page, (value) =>
    value.compressionSubmissions!.some(
      (entry) => entry.kind === 'reset' && entry.phase !== 'saved' && entry.phase !== 'submitting',
    ),
  );
  const resetId = reset.compressionSubmissions!.find((entry) => entry.kind === 'reset')!.intent
    .commandId;
  const resetDeadline = Date.now() + 10000;
  for (;;) {
    await page.evaluate(
      async (commandId) =>
        await window.kiteNative!.request({ method: 'lookupCompression', generation: 1, commandId }),
      resetId,
    );
    const value = await page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
    if (
      value.compressionSubmissions!.find((entry) => entry.intent.commandId === resetId)?.run
        ?.status === 'completed'
    )
      break;
    if (Date.now() >= resetDeadline) throw Error('native_reset_terminal_timeout');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  await panel
    .getByText(/压缩原轮次：completed/)
    .last()
    .waitFor();
  await panel.getByRole('button', { name: '读取当前所选上下文' }).click();
  await panel.getByText(/无活动压缩点/).waitFor();
  eq((await panel.innerText()).includes(compression.id), false);
  eq(await count(), 5);
  await quitOwned();
  app = await launch();
  page = await nativeRootPage(app, 10000);
  page.setDefaultTimeout(10000);
  await selectNativeFixtureSession(page, 'Native A', 's');
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await page.waitForFunction(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return (
      state.selection?.session.id === 's' &&
      !state.selection.viewLoading &&
      state.selection.canReadContext
    );
  });
  await page.waitForFunction(
    () =>
      document.querySelector(
        'textarea[aria-label="当前会话私有草稿"]:not([readonly]):not([disabled])',
      ) !== null,
  );
  await openSessionTools(page);
  panel = page.getByRole('region', { name: '当前所选上下文' });
  await panel.getByRole('button', { name: '读取当前所选上下文' }).click();
  await panel.getByText(/无活动压缩点/).waitFor();
  eq((await panel.innerText()).includes(compression.id), false);
  eq(await count(), 5);
  const usageTotal = page.locator('.summary-context-total .summary-secondary');
  await page.waitForFunction(
    () =>
      document
        .querySelector('.composer-context-usage')
        ?.getAttribute('aria-label')
        ?.includes('上次实际输入') &&
      /^0 \/ 0 tokens$/.test(
        document
          .querySelector('.summary-context-total .summary-secondary')
          ?.getAttribute('title') ?? '',
      ),
  );
  const beforeSwitch = await usageTotal.getAttribute('title');
  const originalContext = await page.evaluate(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    const selection = state.selection!;
    const page = await window.kiteNative!.request({
      method: 'toolMessages.contextUsage',
      generation: state.generation,
      viewSelection: selection.viewSelection ?? selection.viewGeneration,
      historyEpoch: state.historyEpoch ?? 0,
      readId: crypto.randomUUID(),
      messageIds: [],
    });
    if (page && 'kind' in page && page.kind === 'toolMessages.contextUsage' && 'context' in page)
      return page.context;
    throw new Error('native_context_usage_unavailable');
  });
  const models = await page.evaluate(async () => {
    const facts = await window.kiteNative!.request({
      method: 'conversation.models.read',
      generation: 1,
    });
    if (!facts || !('models' in facts)) throw Error('native_models_unavailable');
    return facts.models;
  });
  const originalModel = models.find((row) => row.model === 'local');
  const alternate = models.find((row) => row.model === 'alternate');
  assert.ok(originalModel && alternate && originalContext);
  eq(originalContext?.modelId, originalModel.id);
  eq(originalContext?.reportedBaseline, true);
  // Reset changed the selected context. Only the last measured input remains
  // authoritative until the next request supplies a compatible baseline.
  eq(originalContext?.forecastUnavailable, true);
  eq(originalContext?.breakdown, undefined);
  eq(originalContext?.totalInputTokens, originalContext?.lastActualInput?.inputTokens);
  eq(beforeSwitch, '0 / 0 tokens');
  await usageTotal.evaluate((element) => {
    const descriptions: string[] = [];
    Reflect.set(window, '__switchContextDescriptions', descriptions);
    new MutationObserver((changes) => {
      for (const change of changes) descriptions.push(change.oldValue ?? '');
      descriptions.push(element.getAttribute('title') ?? '');
    }).observe(element, {
      attributes: true,
      attributeFilter: ['title'],
      attributeOldValue: true,
    });
  });
  await selectNativeFixtureModel(page, 'alternate', undefined, 'local');
  eq(await usageTotal.getAttribute('title'), beforeSwitch);
  const seen = await page.evaluate(
    () => Reflect.get(window, '__switchContextDescriptions') as string[],
  );
  eq(seen.length, 0);
  eq(await count(), 5);
  const composer = page.getByRole('textbox', { name: '当前会话私有草稿' });
  await composer.fill('/compact');
  await page.getByRole('button', { name: '压缩当前会话上下文', exact: true }).click();
  const activeSummary = page.getByRole('status').filter({ hasText: '正在压缩上下文' });
  await activeSummary.waitFor();
  await fetch(`${control}/switched-compression-entered`, { signal: AbortSignal.timeout(15000) });
  const requests = await (await fetch(`${control}/requests`)).json();
  eq(requests[5].model, 'alternate');
  // Switching models carries the current supported effort into compression.
  eq(requests[5].reasoning_effort, 'medium');
  await composer.fill('Draft while the selected model summarizes');
  await fetch(`${control}/release-switched-compression`);
  await waitState(
    page,
    (value) => value.selection?.compressionContextUsage?.modelId === alternate.id,
  );
  await page.getByText(/上下文已压缩/).waitFor();
  eq(await activeSummary.count(), 0);
  assert.match((await usageTotal.getAttribute('title')) ?? '', /\/ 131072 tokens/);
  eq(await composer.inputValue(), 'Draft while the selected model summarizes');
  eq(await count(), 6);
  await page.getByRole('button', { name: 'Native B', exact: true }).click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native B', { exact: true })
    .waitFor();
  await page.waitForFunction(async () => {
    const state = (await window.kiteNative!.request({
      method: 'state',
      generation: 1,
    })) as NativeState;
    return (
      state.selection?.session.id === 'other' &&
      !state.selection.viewLoading &&
      state.selection.canReadContext
    );
  });
  await page.waitForFunction(
    () =>
      document.querySelector(
        'textarea[aria-label="当前会话私有草稿"]:not([readonly]):not([disabled])',
      ) !== null,
  );
  await openSessionTools(page);
  panel = page.getByRole('region', { name: '当前所选上下文' });
  await panel.getByRole('button', { name: '读取当前所选上下文' }).click();
  await panel.getByText('无活动压缩点；重置无需请求模型。', { exact: true }).waitFor();
  await panel.getByRole('button', { name: '预检并重置压缩点' }).click();
  await panel.getByRole('button', { name: '查询原压缩命令与执行' }).click();
  // A lookup is a point-in-time read: accepted may precede creation of the original Run.
  // Keep querying that original command, with the same deadline and no second reset intent.
  const emptyReset = await waitState(
    page,
    (value) =>
      value.compressionSubmissions?.some(
        (entry) => entry.kind === 'reset' && entry.sessionId === 'other',
      ) === true,
  );
  const emptyResetId = emptyReset.compressionSubmissions!.find(
    (entry) => entry.sessionId === 'other',
  )!.intent.commandId;
  const emptyResetDeadline = Date.now() + 10000;
  for (;;) {
    await page.evaluate(
      async (commandId) =>
        await window.kiteNative!.request({ method: 'lookupCompression', generation: 1, commandId }),
      emptyResetId,
    );
    const value = await page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
    const entry = value.compressionSubmissions!.find(
      (entry) => entry.intent.commandId === emptyResetId,
    );
    if (entry?.run?.status === 'completed') {
      eq(entry.run.originCommandId, emptyResetId);
      eq(entry.run.sessionId, 'other');
      break;
    }
    if (Date.now() >= emptyResetDeadline) throw Error('native_empty_reset_terminal_timeout');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await panel.getByText(/压缩原轮次：completed/).waitFor();
  eq(await count(), 6);
  await quitOwned();
  console.log(
    'Native Compression Node assertions:',
    assertions,
    JSON.stringify({ pids, stopped: true, storeId }),
  );
} catch (error) {
  console.error(error);
  console.error('compression_assertion_count', assertions);
  console.error(
    'compression_state',
    await app
      .windows()[0]
      ?.evaluate(async () => {
        const value = (await window.kiteNative!.request({
          method: 'state',
          generation: 1,
        })) as NativeState;
        return { selection: value.selection, submissions: value.compressionSubmissions };
      })
      .catch((error) => error.message),
  );
  console.error(
    'compression_panel',
    await app
      .windows()[0]
      ?.getByRole('region', { name: '当前所选上下文' })
      .innerText()
      .catch(() => ''),
  );
  await app.close().catch(() => {});
  throw error;
}
