import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { nativeFixtureModelId, selectNativeFixtureModel } from './native-model-selection.fixture';
import {
  nativeRootPage,
  observeNativeFixtureGeneration,
  selectNativeFixtureSession,
  waitForNativeFixtureSelection,
} from './native-root-page.fixture';
import { waitForNativeRun } from './native-run-state.fixture';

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
  console.error('native_model_input_phase', value);
}
phase('launch');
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
  page.setDefaultTimeout(10000);
  await observeNativeFixtureGeneration(page);
  phase('window');
  await page.evaluate(() => {
    localStorage.setItem('kite.ui.language', 'zh-CN');
    window.dispatchEvent(new Event('kite:languagechange'));
  });
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith('native_permission_attempt ')) console.error(text);
    else console.error('renderer', text.slice(0, 300));
  });
  page.on('pageerror', (error) => console.error('renderer_error', error.message.slice(0, 300)));
  const initial = await selectNativeFixtureSession(page, 'Native A', 's');
  assert.equal(initial.selection?.storeId, storeId);
  await openSessionTools(page);
  await page.waitForFunction(() => {
    const draft = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="当前会话私有草稿"]',
    );
    return !!draft && !draft.readOnly && !draft.disabled;
  });
  await page.evaluate(
    async (generation) =>
      await window.kiteNative!.request({
        method: 'draft.write',
        generation,
        sessionId: 's',
        revision: 0,
        content: 'PRIVATE NATIVE DRAFT',
      }),
    initial.generation,
  );
  phase('initial_reload');
  await page.reload();
  await page
    .getByRole('navigation', { name: '当前项目会话', exact: true })
    .getByRole('button', { name: 'Native A', exact: true })
    .click();
  const selected = await waitForNativeFixtureSelection(page, { storeId, sessionId: 's' });
  const generation = selected.generation;
  assert.notEqual(generation, initial.generation);
  await openSessionTools(page);
  phase('permission_controls');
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
    },
    { generation, storeId },
  );
  const observed = (await page.evaluate(
    async (generation) => window.kiteNative!.request({ method: 'permission.refresh', generation }),
    generation,
  )) as NativeState;
  assert.equal(observed.generation, generation);
  await selectNativeFixtureModel(page, 'local');
  const ready = await waitForNativeFixtureSelection(page, {
    storeId,
    sessionId: 's',
    readyToSend: true,
  });
  assert.equal(ready.generation, generation);
  assert.equal(ready.selection?.permissions?.mode.scopeSessionId, 's');
  assert.equal(ready.selection?.permissions?.trust.workspaceId, 'w');
  assert.equal(
    ready.callerSubmissions?.some((row) => row.request.commandId === 'native-original'),
    false,
  );
  expect(await count()).toBe(0);
  phase('submit_original');
  const start = await page.evaluate(
    async ({ generation, storeId, modelId }) =>
      window.kiteNative!.request({
        method: 'submit',
        generation,
        sessionId: 's',
        intent: {
          kind: 'run.start',
          expectedStoreId: storeId,
          commandId: 'native-original',
          modelId,
          content: 'harmless local model',
        },
      }),
    { generation, storeId, modelId: await nativeFixtureModelId(page, generation, 'local') },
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
        content: 'x'.repeat(1048576 + 1),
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
  phase('live_reload');
  process.kill(servicePid, 0);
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
      "window.kiteNative.request({method:'attach'}).then(()=> 'success',e=>e.code||e.message)",
    );
    window.destroy();
    return result;
  }, foreignId);
  expect(denied).toBe('native_sender_denied');
  expect(await count()).toBe(1);
  await fetch(`${control}/release`);
  phase('run_completion');
  await page
    .getByText('NATIVE STREAM START NATIVE STREAM END', { exact: true })
    .first()
    .waitFor({ timeout: 15000 });
  await waitForNativeRun(page, { storeId, sessionId: 's', commandId: 'native-original' });
  const lookup = await page.getByRole('button', { name: '查询原命令', exact: true }).first();
  await lookup.click();
  await page.getByText(/原命令 native-original：terminal/).waitFor();
  expect(await count()).toBe(1);
  // A read counter belongs only to this main's real public HTTP client.
  await application.evaluate(`(() => {
    const original=globalThis.fetch;globalThis.__inputReads=0;
    globalThis.fetch=(input,init)=>{const request=new Request(input,init);if(new URL(request.url).pathname.endsWith('/model-input'))globalThis.__inputReads++;return original(input,init);};
  })()`);
  phase('model_input_confirmation');
  const logs = page.getByRole('region', { name: 'Runtime logs' });
  const log = logs.locator('details').first();
  await log.locator('summary').click();
  await log.getByRole('button', { name: /检查原 Model 输入/ }).press('Enter');
  await page.getByRole('button', { name: '确认读取原始输入', exact: true }).waitFor();
  await openSessionTools(page);
  assert.equal(await application.evaluate('globalThis.__inputReads'), 0);
  await page.getByRole('button', { name: '确认读取原始输入', exact: true }).press('Enter');
  const inspector = page.getByRole('region', { name: '模型调用' });
  await inspector
    .getByText(/harmless local model/)
    .first()
    .waitFor();
  assert.ok((await inspector.innerText()).includes('harmless local model'));
  assert.ok((await inspector.innerText()).includes('适配器 kite.sdk / 1'));
  assert.ok((await inspector.innerText()).includes('提供商 openai-compatible / local'));
  assert.ok((await inspector.innerText()).includes('最终发送授权'));
  assert.ok((await inspector.innerText()).includes('native-original'));
  assert.equal(await application.evaluate('globalThis.__inputReads'), 1);
  assert.equal(await count(), 1);
  await inspector.getByRole('button', { name: '关闭模型检查器', exact: true }).press('Enter');
  assert.equal(await inspector.getByRole('heading', { name: '概览', exact: true }).count(), 0);
  // Clicking the same original log after closing opens a fresh confirmation only.
  await log.getByRole('button', { name: /检查原 Model 输入/ }).press('Enter');
  await inspector.getByRole('button', { name: '确认读取原始输入', exact: true }).waitFor();
  assert.equal(await application.evaluate('globalThis.__inputReads'), 1);
  await application.evaluate(`(() => {
    const original=globalThis.fetch;
    globalThis.__inputEntered=new Promise(resolve=>globalThis.__inputEnter=resolve);
    const gate=new Promise(resolve=>globalThis.__inputRelease=resolve);
    globalThis.fetch=async(input,init)=>{const request=new Request(input,init);const response=await original(input,init);if(new URL(request.url).pathname.endsWith('/model-input')){globalThis.__inputEnter();await gate;}return response;};
  })()`);
  await inspector.getByRole('button', { name: '确认读取原始输入', exact: true }).press('Enter');
  await application.evaluate('globalThis.__inputEntered');
  phase('stale_model_input');
  await page.getByRole('button', { name: 'Native B', exact: true }).click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native B', { exact: true })
    .waitFor();
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="当前会话私有草稿"]',
    );
    return !!input && !input.readOnly && !input.disabled;
  });
  await openSessionTools(page);
  await application.evaluate('globalThis.__inputRelease()');
  assert.equal(await application.evaluate('globalThis.__inputReads'), 2);
  assert.equal(await page.getByRole('heading', { name: '概览', exact: true }).count(), 0);
  await page.getByRole('button', { name: '模型调用', exact: true }).press('Enter');
  await page.getByText('暂无模型调用记录', { exact: true }).waitFor();
  assert.equal(await count(), 1);
  await page.reload();
  await page.getByRole('button', { name: 'Native A', exact: true }).click();
  assert.equal(await page.getByRole('heading', { name: '概览', exact: true }).count(), 0);
  assert.equal(await count(), 1);
  const html = await page.content();
  expect(html.includes(dataRoot)).toBe(false);
  expect(html.includes(endpoint)).toBe(false);
  const exited = new Promise<void>((resolve) =>
    application.process().once('exit', () => resolve()),
  );
  await application
    .evaluate(({ app }) => {
      app.quit();
    })
    .catch(() => {});
  await bounded(exited);
  let stopped = false;
  try {
    process.kill(servicePid, 0);
  } catch {
    stopped = true;
  }
  expect(stopped).toBe(true);
} catch (error) {
  console.error(
    'native_model_input_error',
    lastPhase,
    error instanceof Error ? error.stack : error,
  );
  const rootPage = await nativeRootPage(application, 1000).catch(() => undefined);
  console.error(
    'native_state',
    await rootPage
      ?.evaluate(async () => {
        const generation = (window as Window & { nativeFixtureRendererGeneration?: number })
          .nativeFixtureRendererGeneration;
        if (!generation) return undefined;
        try {
          const state = (await window.kiteNative!.request({
            method: 'state',
            generation,
          })) as NativeState;
          return {
            generation,
            selection: state.selection?.session.id,
            loading: state.selection?.viewLoading,
            permissionsUnavailable: state.selection?.permissionUnavailable,
            runs: state.selection?.runs.map(({ id, status }) => ({ id, status })),
            caller: state.callerSubmissions?.map(({ request, phase }) => ({
              id: request.commandId,
              phase,
            })),
          };
        } catch (error) {
          return String(error);
        }
      })
      .catch(() => undefined),
  );
  console.error(
    'native_page',
    (
      await rootPage
        ?.locator('body')
        .innerText()
        .catch(() => '')
    )?.slice(0, 1500),
  );
  application.process().kill('SIGKILL');
  console.error(diagnostics.join('\n').slice(0, 4000));
  throw error;
} finally {
  await fetch(`${control}/release`);
  await application.close().catch(() => {});
}
