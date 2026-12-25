import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron } from 'playwright';
import type { NativeRequest, NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage, selectNativeFixtureSession } from './native-root-page.fixture';

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [outdir, root, storeId, executablePath] = process.argv.slice(2) as string[];
const app = await _electron.launch({
  executablePath,
  args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
  cwd: outdir,
  env: { HOME: root!, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
  timeout: 10000,
});
const watchdog = setTimeout(() => app.process().kill('SIGKILL'), 35000);
const electronExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
  (resolve) => app.process().once('close', (code, signal) => resolve({ code, signal })),
);
let ordinaryExitConfirmed = false;
let originalFailure: unknown;
let cleanupFailure: unknown;
let pageForDiagnostics: import('playwright').Page | undefined;
const quitDialogs: unknown[] = [],
  quitPageErrors: string[] = [];
let quitRequested = false;
const quitReceipt = join(root!, 'ordinary-quit.json');
const quitObservationReceipt = join(root!, 'ordinary-quit-observations.json');
try {
  const page = await nativeRootPage(app, 10000);
  pageForDiagnostics = page;
  console.error('pages_stage', 'window');
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith('pages_quit_dialog ')) {
      const observed = JSON.parse(text.slice('pages_quit_dialog '.length));
      quitDialogs.push(observed);
      console.error(text);
    }
  });
  page.on('pageerror', (error) => {
    if (quitRequested) {
      quitPageErrors.push(error.message);
      console.error('pages_quit_pageerror', error.message);
    }
  });
  await page.evaluate(() => {
    const observation = { phase: 'business', observed: new Set<string>() };
    Reflect.set(window, '__pagesQuitObservation', observation);
    const collect = () => {
      if (observation.phase !== 'quitting') return;
      for (const dialog of document.querySelectorAll('[role="alertdialog"]')) {
        const text = dialog.textContent ?? '';
        if (!/操作未完成|启动未完成/.test(text) || observation.observed.has(text)) continue;
        observation.observed.add(text);
        console.log(`pages_quit_dialog ${JSON.stringify({ phase: observation.phase, text })}`);
      }
    };
    Reflect.set(window, '__pagesCollectQuitDialogs', collect);
    new MutationObserver(collect).observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
  page.setDefaultTimeout(10000);
  const request = async (input: NativeRequest) => {
    const result = await page.evaluate(
      async (text): Promise<{ data: unknown } | { error: string }> => {
        try {
          return { data: await window.kiteNative!.request(JSON.parse(text)) };
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) };
        }
      },
      JSON.stringify(input),
    );
    if ('error' in result) throw Error(result.error);
    return result.data;
  };
  const state = async () => (await request({ method: 'state', generation: 1 })) as NativeState;
  const select = async (id: 's' | 'other') => {
    const previous = (await state()).selection?.viewSelection;
    await selectNativeFixtureSession(page, id, id);
    await page.waitForFunction(
      async ({ id, previous }) => {
        const result = (await window.kiteNative!.request({
          method: 'state',
          generation: 1,
        })) as NativeState;
        const selection = result.selection;
        return (
          selection?.session.id === id &&
          selection.viewSelection !== previous &&
          !selection.viewLoading
        );
      },
      { id, previous },
    );
  };
  await selectNativeFixtureSession(page, 's', 's');
  await app.evaluate(
    ({ app, webContents }, input) => {
      const { writeFileSync } = process.getBuiltinModule('node:fs') as typeof import('node:fs');
      const observations: {
        beforeQuit: boolean;
        rejected: { method: unknown; code: unknown }[];
        dialogs: unknown[];
        observationErrors: string[];
      } = { beforeQuit: false, rejected: [], dialogs: [], observationErrors: [] };
      const publish = () => {
        try {
          writeFileSync(input.observationReceipt, JSON.stringify(observations));
        } catch (error) {
          observations.observationErrors.push(String(error));
        }
      };
      publish();
      const renderer = webContents
        .getAllWebContents()
        .find((candidate) => candidate.getURL() === input.renderer);
      if (!renderer) throw Error('pages_original_window_missing');
      renderer.on('console-message', (_event, ...args: unknown[]) => {
        const first = args[0];
        const message =
          first && typeof first === 'object' ? Reflect.get(first, 'message') : args[1];
        if (typeof message === 'string' && message.startsWith('pages_quit_dialog ')) {
          observations.dialogs.push(message.slice('pages_quit_dialog '.length));
          publish();
        }
      });
      Reflect.set(globalThis, '__pagesQuitObservation', observations);
      app.on('before-quit', () => {
        observations.beforeQuit = true;
        publish();
      });
      const handlers = Reflect.get(renderer.ipc, '_invokeHandlers') as Map<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const actual = handlers?.get(input.channel);
      if (!actual) throw Error('pages_actual_native_handler_missing');
      handlers.set(input.channel, async function (this: unknown, ...args) {
        const method =
          args[1] && typeof args[1] === 'object' ? Reflect.get(args[1], 'method') : null;
        try {
          const reply = await Reflect.apply(actual, this, args);
          if (
            observations.beforeQuit &&
            reply &&
            typeof reply === 'object' &&
            Reflect.get(reply, 'ok') === false
          ) {
            observations.rejected.push({
              method,
              code: Reflect.get(reply, 'code'),
            });
            publish();
            console.log('pages_quit_ipc_rejected', JSON.stringify(observations.rejected.at(-1)));
          }
          return reply;
        } catch (error) {
          if (observations.beforeQuit) {
            observations.rejected.push({ method, code: String(error) });
            publish();
          }
          throw error;
        }
      });
      type Child = {
        pid?: number;
        spawnargs?: string[];
        once(event: string, listener: (code: number | null, signal: string | null) => void): void;
      };
      const owned = (process as unknown as { _getActiveHandles(): Child[] })
        ._getActiveHandles()
        .filter((child) => child.pid && child.spawnargs?.includes(input.entrypoint));
      if (owned.length !== 1) throw Error('pages_actual_service_child_unavailable');
      const child = owned[0]!;
      child.once('close', (code, signal) => {
        writeFileSync(
          input.receipt,
          JSON.stringify({
            pid: child.pid,
            entrypoint: input.entrypoint,
            code,
            signal,
            beforeQuit: observations.beforeQuit,
            ipcRejections: observations.rejected,
          }),
        );
      });
    },
    {
      channel: 'kite:native:request',
      entrypoint: join(root!, 'service.js'),
      renderer: page.url(),
      receipt: quitReceipt,
      observationReceipt: quitObservationReceipt,
    },
  );
  await page
    .getByRole('textbox', { name: '当前会话私有草稿' })
    .fill('40 harmless original Job approvals');
  await selectNativeFixtureModel(page, 'fixed');
  await page.getByRole('button', { name: '发送明确的新轮次' }).click();
  await page.waitForFunction(async () => {
    const state = await window.kiteNative!.request({ method: 'state', generation: 1 });
    return state && 'selection' in state && state.selection?.runs.some((run) => run.isActive);
  });
  console.error('pages_stage', 'run admitted');
  await app.evaluate(
    `(()=>{const old=globalThis.fetch;globalThis.__pagesDirectoryReads=[];globalThis.fetch=async(input,init)=>{const r=new Request(input,init);if(new URL(r.url).pathname.endsWith('/interactions'))globalThis.__pagesDirectoryReads.push({after:new URL(r.url).searchParams.get('afterId'),at:Date.now()});return old(input,init);};})()`,
  );
  // Capture the first page, then let the actual renderer request and publish the replacement.
  await openSessionTools(page);
  const nextPage = page.getByRole('button', {
    name: '下一页待决请求（替换当前窗口）',
    exact: true,
  });
  await nextPage.waitFor();
  await page.waitForFunction(async () => {
    const state = await window.kiteNative!.request({ method: 'state', generation: 1 });
    if (
      !state ||
      !('selection' in state) ||
      !state.selection ||
      state.selection.session.id !== 's' ||
      state.selection.interactionsAfterId === null ||
      state.selection.interactions.length !== 20 ||
      state.selection.executions.filter((value) => value.definitionId === 'fixture.job').length !==
        40
    )
      return false;
    const cache = window as unknown as { pagesStable?: { generation: number; at: number } };
    if (cache.pagesStable?.generation !== state.selection.viewGeneration) {
      cache.pagesStable = { generation: state.selection.viewGeneration, at: performance.now() };
      return false;
    }
    return performance.now() - cache.pagesStable.at >= 250;
  });
  const first = await state();
  assert.equal(first.selection?.interactions.length, 20);
  const firstIds = first.selection!.interactions.map((card) => card.id);
  const firstCursor = first.selection!.interactionsAfterId;
  assert.ok(firstCursor);
  await nextPage.click();
  const shownDeadline = Date.now() + 10000;
  let retryAfter = Date.now() + 1000;
  let shown = await state();
  while (
    shown.selection?.interactionsAfterId !== null ||
    shown.selection.interactions.length !== 20 ||
    shown.selection?.viewLoading ||
    shown.selection?.permissionUnavailable
  ) {
    if (Date.now() > shownDeadline) throw Error('actual_later_page_publish_timeout');
    const selection = shown.selection;
    if (
      Date.now() >= retryAfter &&
      selection &&
      selection.storeId === storeId &&
      selection.session.id === 's' &&
      selection.interactionsAfterId === firstCursor &&
      !selection.viewLoading &&
      (await nextPage.isVisible()) &&
      (await nextPage.isEnabled())
    ) {
      // A concurrent refresh can retire this read before the renderer publishes it.
      await nextPage.click();
      retryAfter = Date.now() + 1000;
    }
    await page.waitForTimeout(20);
    shown = await state();
  }
  assert.equal(shown.selection.storeId, storeId);
  assert.equal(
    shown.selection.interactions.some((card) => firstIds.includes(card.id)),
    false,
  );
  const original = shown.selection!.interactions[0]!;
  console.error('pages_stage', 'renderer next');
  // Forward the actual original POST, then lose only its response. Saved answer identity survives selection changes.
  await app.evaluate(
    `(()=>{globalThis.__pagesFetch=globalThis.fetch;globalThis.__pagesPosts=0;globalThis.__pagesCancels=0;globalThis.fetch=async(input,init)=>{const r=new Request(input,init);const path=new URL(r.url).pathname;if(r.method==='POST'&&path.includes('/cancel'))globalThis.__pagesCancels++;if(r.method==='POST'&&path.includes('/interactions/')&&path.endsWith('/answer')){globalThis.__pagesPosts++;const result=await globalThis.__pagesFetch(input,init);await result.arrayBuffer();throw new TypeError('owned_answer_response_lost');}return globalThis.__pagesFetch(input,init);};})()`,
  );
  await assert.rejects(
    request({
      method: 'interaction.answer',
      generation: 1,
      interactionId: original.id,
      revision: original.revision,
      answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
    }),
    (error) => {
      return error instanceof Error && error.message.includes('network_outcome_unknown');
    },
  );
  console.error('pages_stage', 'lost original answer');
  const saved = (await state()).interactionSubmissions.find(
    (s) => s.interaction.id === original.id,
  )!;
  assert.ok(saved);
  assert.equal(saved.phase, 'unknown');
  const commandId = saved.intent.commandId;
  await select('other');
  await request({ method: 'lookupInteraction', generation: 1, commandId });
  // Accepted ordinary answers move to durable metadata outside the selected Session.
  const recovered = (await state()).answerSubmissions?.find(
    (s) => s.request.commandId === commandId,
  );
  assert.ok(recovered);
  assert.equal(recovered.phase, 'accepted');
  assert.equal(recovered.request.expectedStoreId, storeId);
  assert.equal(recovered.scope.sessionId, 's');
  assert.equal(recovered.interaction.id, original.id);
  assert.equal(recovered.request.expectedRevision, original.revision);
  assert.equal(await app.evaluate('globalThis.__pagesPosts'), 1);
  await app.evaluate('globalThis.fetch=globalThis.__pagesFetch');
  // Closing and switching abort only a pending page query, including a late response.
  for (const change of ['close', 'switch'] as const) {
    await select('s');
    const enteredDeadline = Date.now() + 10000;
    let prepared: { key: string; at: number } | undefined;
    while (true) {
      const observed = await state();
      const selection = observed.selection;
      if (
        observed.generation !== 1 ||
        selection?.storeId !== storeId ||
        selection?.session.id !== 's' ||
        selection.session.workspaceId !== 'w' ||
        selection.interactionsAfterId === null
      )
        throw Error('interaction_pages_read_scope_changed');
      if (
        !selection.viewLoading &&
        !selection.permissionUnavailable &&
        selection.executions.some(
          (execution) => execution.id === original.executionId && execution.status === 'succeeded',
        ) &&
        readFileSync(join(root!, 'ledger'), 'utf8').trim().split('\n').length === 1
      ) {
        const key = JSON.stringify([observed.environmentRevision, selection.viewGeneration]);
        if (prepared?.key !== key) prepared = { key, at: Date.now() };
        else if (Date.now() - prepared.at >= 250) {
          console.error('pages_read_prepared', JSON.stringify({ change, key, effects: 1 }));
          break;
        }
      } else prepared = undefined;
      if (Date.now() >= enteredDeadline) throw Error('interaction_pages_read_prepare_timeout');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await app.evaluate(
      `(()=>{globalThis.__pagesFetch=globalThis.fetch;globalThis.__pagesReadEntered=false;globalThis.__pagesReadAborted=false;const gate=new Promise(r=>globalThis.__pagesRelease=r);globalThis.fetch=async(input,init)=>{const r=new Request(input,init);if(r.method==='GET'&&new URL(r.url).searchParams.has('afterId')&&new URL(r.url).pathname.endsWith('/interactions')){globalThis.__pagesReadEntered=true;r.signal.addEventListener('abort',()=>globalThis.__pagesReadAborted=true,{once:true});await gate;}return globalThis.__pagesFetch(input,init);};})()`,
    );
    let current = await state();
    let pending: Promise<{ value: unknown } | { error: unknown }> | undefined;
    let entered = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (
        current.generation !== 1 ||
        current.selection?.storeId !== storeId ||
        current.selection?.session.id !== 's' ||
        current.selection.session.workspaceId !== 'w' ||
        current.selection.interactionsAfterId === null
      )
        throw Error('interaction_pages_read_scope_changed');
      let pendingSettled = false;
      pending = request({
        method: 'interactions.next',
        generation: 1,
        viewGeneration: current.selection.viewGeneration,
        afterId: current.selection.interactionsAfterId,
      }).then(
        (value) => {
          pendingSettled = true;
          return { value };
        },
        (error: unknown) => {
          pendingSettled = true;
          return { error };
        },
      );
      while (!(await app.evaluate('globalThis.__pagesReadEntered'))) {
        if (pendingSettled) break;
        if (Date.now() >= enteredDeadline) throw Error('interaction_pages_read_enter_timeout');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      entered = (await app.evaluate('globalThis.__pagesReadEntered')) as boolean;
      if (entered) {
        console.error('pages_read_attempt', JSON.stringify({ change, attempt, phase: 'entered' }));
        break;
      }
      const result = await pending;
      if (
        !('error' in result) ||
        !(result.error instanceof Error) ||
        result.error.message !== 'interaction_page_observation_changed'
      ) {
        if ('error' in result) throw result.error;
        throw Error('interaction_pages_read_settled_before_enter');
      }
      console.error(
        'pages_read_attempt',
        JSON.stringify({ change, attempt, phase: 'before_fetch_rejected' }),
      );
      if (attempt === 3) throw result.error;
      if (Date.now() >= enteredDeadline) throw Error('interaction_pages_read_enter_timeout');
      current = await state();
    }
    if (!entered || !pending) throw Error('interaction_pages_read_not_entered');
    assert.equal(await app.evaluate('globalThis.__pagesReadEntered'), true);
    assert.equal(await app.evaluate('globalThis.__pagesReadAborted'), false);
    if (change === 'close')
      await request({
        method: 'interactions.close',
        generation: 1,
        viewGeneration: current.selection!.viewGeneration,
      });
    else await select('other');
    assert.equal(await app.evaluate('globalThis.__pagesReadAborted'), true);
    await app.evaluate('globalThis.__pagesRelease();globalThis.fetch=globalThis.__pagesFetch');
    const result = await pending;
    if ('error' in result) throw result.error;
    const after = await state();
    assert.equal(after.selection?.session.id, change === 'close' ? 's' : 'other');
    assert.equal(
      after.selection?.interactions.some((c) => c.id === original.id),
      false,
    );
  }
  // Finish the remaining original cards through the closed Native bridge, retaining the original Run.
  const originalRun = first.selection!.runs[0]!.id;
  await select('s');
  const answered = new Set([original.id]);
  const drainDeadline = Date.now() + 10000;
  while (answered.size < 40) {
    if (Date.now() >= drainDeadline) throw Error('original_jobs_pending_answers_timeout');
    const current = await state();
    const selection = current.selection;
    if (selection?.session.id !== 's' || selection.storeId !== storeId)
      throw Error('interaction_pages_answer_scope_changed');
    const card = selection.interactions.find((card) => !answered.has(card.id));
    if (selection.viewLoading || selection.permissionUnavailable || !card) {
      await page.waitForTimeout(20);
      continue;
    }
    try {
      await request({
        method: 'interaction.answer',
        generation: 1,
        interactionId: card.id,
        revision: card.revision,
        answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
      });
      answered.add(card.id);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !['native_selection_changed', 'interaction_observation_changed'].includes(error.message) ||
        (await state()).interactionSubmissions.some((row) => row.interaction.id === card.id)
      )
        throw error;
      // These guards rejected the observation before any answer intent was admitted.
      await page.waitForTimeout(20);
    }
  }
  let terminal: NonNullable<NativeState['selection']> | undefined;
  const terminalDeadline = Date.now() + 10000;
  while (Date.now() < terminalDeadline) {
    const current = await state();
    const selection = current.selection;
    if (
      current.generation === 1 &&
      selection &&
      selection.storeId === storeId &&
      selection.session.workspaceId === 'w' &&
      selection.session.id === 's' &&
      !selection.viewLoading &&
      !selection.permissionUnavailable
    ) {
      const run = selection.runs.find((value) => value.id === originalRun);
      const jobs = selection.executions.filter((value) => value.definitionId === 'fixture.job');
      if (
        run?.status === 'completed' &&
        jobs.length === 40 &&
        jobs.every((value) => value.status === 'succeeded')
      ) {
        terminal = selection;
        break;
      }
    }
    await page.waitForTimeout(20);
  }
  assert.ok(terminal, 'same fresh original Run and all 40 Jobs reached terminal status');
  const effectDeadline = Date.now() + 10000;
  while (readFileSync(join(root!, 'ledger'), 'utf8').trim().split('\n').length !== 40) {
    if (Date.now() > effectDeadline) throw Error('original_jobs_effect_timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(readFileSync(join(root!, 'ledger'), 'utf8').trim().split('\n').length, 40);
  assert.equal(await app.evaluate('globalThis.__pagesCancels'), 0);
  console.log(
    'Native interaction pages assertions: passed',
    JSON.stringify({
      storeId,
      originalRun,
      originalInteractionId: original.id,
      originalAnswerCommandId: commandId,
      effects: 40,
      cancellations: 0,
    }),
  );
  quitRequested = true;
  await page.evaluate(() => {
    const observation = Reflect.get(window, '__pagesQuitObservation') as { phase: string };
    observation.phase = 'quitting';
    (Reflect.get(window, '__pagesCollectQuitDialogs') as () => void)();
  });
  // Observe the existing renderer requests across ordinary quit without injecting new work.
  await app.evaluate(({ app }) => app.quit());
  const exit = await electronExit;
  assert.equal(exit.code, 0);
  assert.equal(exit.signal, null);
  const serviceExit = JSON.parse(readFileSync(quitReceipt, 'utf8')) as {
    pid: number;
    entrypoint: string;
    code: number | null;
    signal: string | null;
    beforeQuit: boolean;
    ipcRejections: unknown[];
  };
  assert.equal(serviceExit.entrypoint, join(root!, 'service.js'));
  assert.equal(serviceExit.code, 0);
  assert.equal(serviceExit.signal, null);
  assert.equal(serviceExit.beforeQuit, true);
  const quitObservations = JSON.parse(readFileSync(quitObservationReceipt, 'utf8')) as {
    beforeQuit: boolean;
    rejected: unknown[];
    dialogs: unknown[];
    observationErrors: string[];
  };
  assert.equal(quitObservations.beforeQuit, true);
  assert.deepEqual(quitObservations.dialogs, []);
  assert.deepEqual(quitObservations.observationErrors, []);
  assert.deepEqual(quitDialogs, []);
  assert.deepEqual(quitPageErrors, []);
  ordinaryExitConfirmed = true;
  console.log(
    'Native interaction pages ordinary exit:',
    JSON.stringify({
      electron: exit,
      service: serviceExit,
      quitDialogs,
      quitPageErrors,
      quitObservations,
    }),
  );
} catch (error) {
  originalFailure = error;
  console.error(error);
  if (
    app.process().exitCode === null &&
    app.process().signalCode === null &&
    pageForDiagnostics &&
    !pageForDiagnostics.isClosed()
  )
    console.error(
      (
        await pageForDiagnostics
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 6000),
    );
  app.process().kill('SIGKILL');
} finally {
  clearTimeout(watchdog);
  if (!ordinaryExitConfirmed) {
    try {
      await app.close();
    } catch (cleanup) {
      cleanupFailure = cleanup;
    }
  }
}
if (cleanupFailure)
  throw new AggregateError(
    originalFailure ? [originalFailure, cleanupFailure] : [cleanupFailure],
    'pages_quit_cleanup_failed',
    { cause: originalFailure },
  );
if (originalFailure) throw originalFailure;
