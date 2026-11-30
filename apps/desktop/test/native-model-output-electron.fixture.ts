import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import {
  nativeRootPage,
  observeNativeFixtureGeneration,
  waitForNativeFixtureSelection,
} from './native-root-page.fixture';

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

const [outdir, root, dataRoot, storeId, endpoint, electronExecutable, control, serviceEntry] =
  process.argv.slice(2) as [string, string, string, string, string, string, string, string];
function expect(value: unknown) {
  return {
    toBe(expected: unknown) {
      assert.equal(value, expected);
    },
    toBeGreaterThan(expected: number) {
      assert.ok(Number(value) > expected);
    },
    toMatchObject(expected: Record<string, unknown>) {
      for (const [key, child] of Object.entries(expected))
        assert.equal((value as Record<string, unknown>)[key], child);
    },
  };
}
async function bounded<T>(promise: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('native_driver_timeout')), 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function count() {
  return Number(await (await fetch(`${control}/count`)).text());
}
async function waitForModel() {
  await bounded(fetch(`${control}/entered`));
}
let lastPhase = 'launch';
function phase(value: string) {
  lastPhase = value;
  console.error('native_model_output_phase', value, Date.now());
}
phase('launch_begin');
const application = await _electron.launch({
  timeout: 10000,
  executablePath: electronExecutable,
  args: [outdir, `--user-data-dir=${join(root, 'electron-data')}`],
  cwd: outdir,
  env: {
    HOME: root,
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    ...loopbackModelEnvironment(new URL(control)),
  },
});
let servicePid: number | undefined;
const diagnostics: string[] = [];
application.process().stderr?.on('data', (chunk) => diagnostics.push(String(chunk).slice(0, 1000)));
try {
  const page = await nativeRootPage(application, 10000);
  phase('window');
  page.setDefaultTimeout(10000);
  await observeNativeFixtureGeneration(page);
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith('native_permission_attempt ')) console.error(text);
    else console.error('renderer', text.slice(0, 300));
  });
  page.on('pageerror', (error) => console.error('renderer_error', error.message.slice(0, 300)));
  await page.getByRole('button', { name: 'Native A', exact: true }).waitFor();
  await openSessionTools(page);
  await page.getByRole('button', { name: 'Native A', exact: true }).click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="当前会话私有草稿"]',
    );
    return (
      !!input &&
      !input.readOnly &&
      !input.disabled &&
      !document.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled
    );
  });
  await openSessionTools(page);
  const beforeReload = (await page.evaluate(() =>
    window.kiteNative!.request({ method: 'state', generation: 1 }),
  )) as NativeState;
  await page.evaluate(
    async (generation) =>
      await window.kiteNative!.request({
        method: 'draft.write',
        generation,
        sessionId: 's',
        revision: 0,
        content: 'PRIVATE NATIVE DRAFT',
      }),
    beforeReload.generation,
  );
  phase('initial_reload_begin');
  await page.reload();
  await page.getByRole('button', { name: 'Native A', exact: true }).waitFor();
  await openSessionTools(page);
  await page.getByRole('button', { name: 'Native A', exact: true }).click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="当前会话私有草稿"]',
    );
    return (
      !!input &&
      !input.readOnly &&
      !input.disabled &&
      !document.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled
    );
  });
  await openSessionTools(page);
  phase('initial_reload_ready');
  const selected = await waitForNativeFixtureSelection(page, { storeId, sessionId: 's' });
  const generation = selected.generation;
  assert.notEqual(generation, beforeReload.generation);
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
      const verified = (await window.kiteNative!.request({
        method: 'permission.refresh',
        generation,
      })) as NativeState;
      identity(verified);
      if (
        verified.selection!.permissions!.mode.mode !== 'full' ||
        !verified.selection!.permissions!.trust.trusted
      )
        throw Error('permission_fixture_controls_unverified');
    },
    { generation, storeId },
  );
  await selectNativeFixtureModel(page, 'local');
  const sendReady = await waitForNativeFixtureSelection(page, {
    storeId,
    sessionId: 's',
    readyToSend: true,
  });
  assert.equal(sendReady.generation, generation);
  assert.equal(
    sendReady.callerSubmissions?.some((row) => row.request.commandId === 'native-original'),
    false,
  );
  expect(await count()).toBe(0);
  phase('submit_gate_ready');
  const start = await page.evaluate(
    async ({ generation, storeId }) =>
      await window.kiteNative!.request({
        method: 'submit',
        generation,
        sessionId: 's',
        intent: {
          kind: 'run.start',
          expectedStoreId: storeId,
          commandId: 'native-original',
          content: 'harmless local model',
        },
      }),
    { generation, storeId },
  );
  expect(start).toMatchObject({ sessionId: 's' });
  await waitForModel();
  phase('provider_entered');
  expect(await count()).toBe(1);
  const large = await page.evaluate(async (generation) => {
    try {
      await window.kiteNative!.request({
        method: 'draft.write',
        generation,
        sessionId: 's',
        revision: 1,
        content: 'x'.repeat(1048576),
      });
      return 'success';
    } catch (error) {
      return (
        (error as { code?: string; message?: string }).code ??
        (error as { message?: string }).message
      );
    }
  }, generation);
  expect(large).toBe('native_request_too_large');
  expect(await count()).toBe(1);
  const children = nativeServicePids(application.process().pid!, electronExecutable, serviceEntry);
  assert.equal(children.length, 1);
  servicePid = children[0]!;
  process.kill(servicePid, 0);
  phase('live_reload_begin');
  await page.reload();
  await page.getByRole('button', { name: 'Native A', exact: true }).waitFor();
  await openSessionTools(page);
  expect(await count()).toBe(1);
  process.kill(servicePid, 0);
  await page.getByRole('button', { name: 'Native A', exact: true }).click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="当前会话私有草稿"]',
    );
    return (
      !!input &&
      !input.readOnly &&
      !input.disabled &&
      !document.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled
    );
  });
  await openSessionTools(page);
  phase('live_reload_ready');
  expect(await page.getByRole('textbox', { name: '当前会话私有草稿' }).inputValue()).toBe(
    'PRIVATE NATIVE DRAFT',
  );
  // A second real BrowserWindow with the same preload/document is still not the admitted sender.
  const foreignId = await application.evaluate(({ BrowserWindow }, outdir) => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: `${outdir}/preload.cjs`,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    void window.loadFile(`${outdir}/index.html`);
    return window.id;
  }, outdir);
  // Verify the foreign authority directly through its actual renderer JS context after load.
  const denied = await application.evaluate(async ({ BrowserWindow }, id) => {
    const window = BrowserWindow.fromId(id)!;
    await new Promise<void>((resolve) =>
      window.webContents.isLoading()
        ? window.webContents.once('did-finish-load', () => resolve())
        : resolve(),
    );
    const result = await window.webContents.executeJavaScript(
      "window.kiteNative.request({method:'modelOutput.open',generation:1,readId:'foreign',expectedStoreId:'foreign',sessionId:'s',executionId:'foreign'}).then(()=> 'success',e=>e.code||e.message)",
    );
    window.destroy();
    return result;
  }, foreignId);
  expect(denied).toBe('native_sender_denied');
  phase('foreign_denied');
  expect(await count()).toBe(1);
  await fetch(`${control}/release`);
  phase('provider_released');
  await page.getByText('轮次：completed', { exact: true }).waitFor();
  phase('run_completed');
  // Ordinary messages load the same verified full body without a separate reader action.
  phase('automatic_full_read_begin');
  await page.getByText('MODEL OUTPUT COMPLETE TAIL', { exact: true }).waitFor({ timeout: 30000 });
  phase('full_tail_visible');
  expect(await count()).toBe(1);
  process.kill(servicePid, 0);
  expect(await page.getByRole('button', { name: '查看完整回复', exact: true }).count()).toBe(0);
  expect(await page.getByRole('button', { name: '收起完整回复', exact: true }).count()).toBe(0);
  // Exercise the actual closed IPC parser and exact sequential offsets, then release this read.
  phase('protocol_begin');
  const outputState = await waitForNativeFixtureSelection(page, { storeId, sessionId: 's' });
  const executionId = outputState.selection!.executions.find(
    (execution) => execution.kind === 'model',
  )!.id;
  const protocol = await page.evaluate(
    async ({ generation, storeId, executionId }) => {
      const readId = 'probe-read';
      const opened = (await window.kiteNative!.request({
        method: 'modelOutput.open',
        generation,
        readId,
        expectedStoreId: storeId,
        sessionId: 's',
        executionId,
      })) as { wireBytes: string };
      const first = (await window.kiteNative!.request({
        method: 'modelOutput.read',
        generation,
        readId,
        offset: 0,
        limit: 65536,
      })) as { nextOffset: number };
      let bad = 'success';
      try {
        await window.kiteNative!.request({
          method: 'modelOutput.read',
          generation,
          readId,
          offset: 0,
          limit: 1,
        });
      } catch (error) {
        bad = (error as Error).message;
      }
      await window.kiteNative!.request({ method: 'modelOutput.close', generation, readId });
      let closed = 'success';
      try {
        await window.kiteNative!.request({
          method: 'modelOutput.read',
          generation,
          readId,
          offset: first.nextOffset,
          limit: 1,
        });
      } catch (error) {
        closed = (error as Error).message;
      }
      const late = 'late-read';
      await window.kiteNative!.request({
        method: 'modelOutput.open',
        generation,
        readId: late,
        expectedStoreId: storeId,
        sessionId: 's',
        executionId,
      });
      await window.kiteNative!.request({ method: 'detach', generation });
      let stale = 'success';
      try {
        await window.kiteNative!.request({
          method: 'modelOutput.read',
          generation,
          readId: late,
          offset: 0,
          limit: 1,
        });
      } catch (error) {
        stale = (error as Error).message;
      }
      return { wireBytes: opened.wireBytes, bad, closed, stale };
    },
    { generation: outputState.generation, storeId, executionId },
  );
  expect(Number(protocol.wireBytes)).toBeGreaterThan(17 * 1048576);
  expect(protocol.bad).toBe('model_output_offset_invalid');
  expect(protocol.closed).toBe('model_output_read_missing');
  expect(protocol.stale).toBe('native_generation_changed');
  phase('protocol_verified');
  expect(await count()).toBe(1);
  process.kill(servicePid, 0);
  phase('final_reload_begin');
  await page.reload();
  await page.getByRole('button', { name: 'Native A', exact: true }).waitFor();
  await openSessionTools(page);
  await page.getByRole('button', { name: 'Native A', exact: true }).click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="当前会话私有草稿"]',
    );
    return (
      !!input &&
      !input.readOnly &&
      !input.disabled &&
      !document.querySelector<HTMLButtonElement>('[data-permission-trigger]')?.disabled
    );
  });
  await openSessionTools(page);
  await page.getByText('MODEL OUTPUT COMPLETE TAIL', { exact: true }).waitFor({ timeout: 30000 });
  expect(await page.getByRole('button', { name: '查看完整回复', exact: true }).count()).toBe(0);
  expect(await page.getByRole('button', { name: '收起完整回复', exact: true }).count()).toBe(0);
  expect(await count()).toBe(1);
  process.kill(servicePid, 0);
  phase('final_reload_ready');
  const lookup = await page.getByRole('button', { name: '查询原命令', exact: true }).first();
  await lookup.click();
  phase('lookup_begin');
  await page.getByText(/原命令 native-original：terminal/).waitFor();
  phase('lookup_terminal');
  expect(await count()).toBe(1);
  const html = await page.content();
  expect(html.includes(dataRoot)).toBe(false);
  expect(html.includes(endpoint)).toBe(false);
  const exited = new Promise<void>((resolve) =>
    application.process().once('exit', () => resolve()),
  );
  phase('quit_begin');
  await application
    .evaluate(({ app }) => {
      app.quit();
    })
    .catch(() => {});
  await bounded(exited);
  phase('main_exited');
  let stopped = false;
  try {
    process.kill(servicePid, 0);
  } catch (error) {
    stopped = (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
  expect(stopped).toBe(true);
  phase('service_gone');
} catch (error) {
  console.error(
    'native_model_output_error',
    JSON.stringify({
      phase: lastPhase,
      name: error instanceof Error ? error.name : typeof error,
      code:
        error instanceof Error
          ? error.message.match(/(?:^|Error: )([a-z][a-z0-9_]{0,80})(?:$|\n)/)?.[1]
          : undefined,
    }),
  );
  console.error(
    'native_attach',
    await (await nativeRootPage(application, 10000)).evaluate(async () => {
      try {
        return await window.kiteNative!.request({ method: 'attach' });
      } catch (error) {
        return String(error);
      }
    }),
  );
  console.error(
    'native_page',
    (
      await (
        await nativeRootPage(application, 10000)
      )
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(0, 1500),
  );
  application.process().kill('SIGKILL');
  console.error(diagnostics.join('\n').slice(0, 4000));
  throw error;
} finally {
  await fetch(`${control}/release`);
  await application.close().catch(() => {});
  phase('application_closed');
}
