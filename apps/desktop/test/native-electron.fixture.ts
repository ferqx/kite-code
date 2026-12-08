import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';
import { _electron } from 'playwright';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import {
  nativeRootPage,
  observeNativeFixtureGeneration,
  selectNativeFixtureSession,
  waitForNativeFixtureSelection,
} from './native-root-page.fixture';
import { closeNativeSettingsPage, openNativeSettingsPage } from './native-settings-page.fixture';

async function openSettings(rootPage: import('playwright').Page) {
  const page = await openNativeSettingsPage(application, rootPage);
  const category = page
    .getByRole('navigation', { name: '设置分类', exact: true })
    .getByRole('button', { name: '提供商与模型', exact: true });
  if ((await category.getAttribute('aria-pressed')) !== 'true') await category.click();
  return page;
}
async function openConnectionModels(page: import('playwright').Page, label: string) {
  const catalog = page.getByRole('button', { name: `管理 ${label} 的模型`, exact: true });
  await catalog.waitFor();
  if ((await catalog.getAttribute('aria-expanded')) !== 'true') await catalog.click();
}

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

async function verifyNativeSessionWindow(
  application: ElectronApplication,
  primary: Page,
  generation: number,
) {
  const originalPages = new Set(application.windows());
  const originalOwners = await application.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows().map((owner) => owner.id),
  );
  assert.equal(originalOwners.length, 1);
  const draft = primary.getByRole('textbox', { name: '当前会话私有草稿' });
  assert.equal(await draft.inputValue(), 'PRIVATE NATIVE DRAFT');
  const manage = async (page: Page, title: string, action: string) => {
    await page.getByRole('button', { name: title, exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: action, exact: true }).click();
  };
  const unread = primary.locator('.session-row[aria-label="Native B"] .session-unread-dot');
  await manage(primary, 'Native B', '标记为未读');
  await unread.waitFor({ state: 'attached' });
  await primary.getByRole('button', { name: 'Native B', exact: true }).click({ button: 'right' });
  await primary.getByRole('menuitem', { name: '重命名', exact: true }).waitFor();
  assert.equal(await primary.getByRole('menuitem', { name: '在新窗口中打开' }).count(), 0);
  await primary.keyboard.press('Escape');
  await primary.evaluate(
    async ({ generation, expectedStoreId }) =>
      window.kiteNative!.request({
        method: 'session.window.open',
        generation,
        expectedStoreId,
        sessionId: 'other',
      }),
    { generation, expectedStoreId: storeId },
  );
  const deadline = Date.now() + 10000;
  let secondary: Page | undefined;
  while (!secondary && Date.now() < deadline) {
    secondary = application
      .windows()
      .find((candidate) => !originalPages.has(candidate) && candidate.url() === primary.url());
    if (!secondary) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(secondary, 'A second root renderer opens');
  await secondary
    .locator('.session-header .breadcrumb')
    .getByText('Native B', { exact: true })
    .waitFor();
  await unread.waitFor({ state: 'detached' });
  await primary
    .locator('.session-header .breadcrumb')
    .getByText('Native A', { exact: true })
    .waitFor();
  const ownerIds = await application.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows().map((owner) => owner.id),
  );
  assert.equal(ownerIds.length, 2);
  const secondaryOwner = ownerIds.find((id) => !originalOwners.includes(id));
  assert.ok(secondaryOwner);
  assert.equal(await draft.inputValue(), 'PRIVATE NATIVE DRAFT');

  await manage(secondary, 'Native A', '置顶');
  const pinned = primary.getByRole('region', { name: '置顶', exact: true });
  await pinned.getByRole('button', { name: 'Native A', exact: true }).waitFor();
  await secondary
    .getByRole('region', { name: '置顶', exact: true })
    .getByRole('button', { name: 'Native A', exact: true })
    .waitFor();
  const closed = secondary.waitForEvent('close');
  await application.evaluate(
    ({ BaseWindow }, id) => BaseWindow.fromId(id)?.close(),
    secondaryOwner,
  );
  await closed;
  assert.deepEqual(
    await application.evaluate(({ BaseWindow }) =>
      BaseWindow.getAllWindows().map((owner) => owner.id),
    ),
    originalOwners,
  );
  assert.equal(await draft.inputValue(), 'PRIVATE NATIVE DRAFT');
  await pinned.getByRole('button', { name: '取消置顶 Native A', exact: true }).press('Enter');
  await pinned.waitFor({ state: 'hidden' });
  await primary
    .getByRole('region', { name: '项目', exact: true })
    .getByRole('button', { name: 'Native A', exact: true })
    .and(primary.locator(':focus'))
    .waitFor();
  console.log(
    'Native session window: two physical windows, independent navigation, shared pin, owned close',
  );

  await primary.getByRole('button', { name: 'Native B', exact: true }).click({ button: 'right' });
  await primary.getByRole('menuitem', { name: '新建分区…', exact: true }).click();
  const createSection = primary.getByRole('dialog', { name: '新建分区', exact: true });
  await createSection.getByRole('textbox', { name: '分区名称' }).fill('实窗分区');
  await createSection.getByRole('button', { name: '创建分区', exact: true }).click();
  const section = primary.getByRole('region', { name: '实窗分区', exact: true });
  await section
    .getByRole('button', { name: 'Native B', exact: true })
    .and(primary.locator(':focus'))
    .waitFor();
  const openSectionMenu = async () => {
    await section.getByRole('button', { name: '实窗分区', exact: true }).click({ button: 'right' });
  };
  await manage(primary, 'Native B', '标记为未读');
  await unread.waitFor({ state: 'attached' });
  await openSectionMenu();
  await primary.getByRole('menuitem', { name: '全部标为已读', exact: true }).click();
  await unread.waitFor({ state: 'detached' });
  await openSectionMenu();
  await primary.getByRole('menuitem', { name: '移除分区', exact: true }).click();
  await section.waitFor({ state: 'detached' });
  await primary
    .getByRole('region', { name: '项目', exact: true })
    .getByRole('button', { name: 'Native B', exact: true })
    .waitFor();
  assert.equal(await draft.inputValue(), 'PRIVATE NATIVE DRAFT');
  console.log('Native section: bulk read and remove preserve the original conversation');
}

const [outdir, root, dataRoot, storeId, endpoint, electronExecutable, control, serviceEntry] =
  process.argv.slice(2) as [string, string, string, string, string, string, string, string];
function expect(value: unknown) {
  return {
    toBe(expected: unknown) {
      assert.equal(value, expected);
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
const started = performance.now();
const phase = (name: string) =>
  console.log(
    `native_electron_driver_phase:${name}:elapsed_ms=${Math.round(performance.now() - started)}`,
  );
phase('launch');
const application = await _electron.launch({
  timeout: 10000,
  executablePath: electronExecutable,
  args: [outdir, `--user-data-dir=${join(root, 'electron-data')}`],
  cwd: outdir,
  env: { HOME: root, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
});
let servicePid: number | undefined;
let observedGeneration = 1;
const diagnostics: string[] = [];
application.process().stderr?.on('data', (chunk) => diagnostics.push(String(chunk).slice(0, 1000)));
try {
  const page = await nativeRootPage(application, 10000);
  page.setDefaultTimeout(10000);
  await observeNativeFixtureGeneration(page);
  const nativeA = page
    .getByRole('navigation', { name: '当前项目会话', exact: true })
    .getByRole('button', { name: 'Native A', exact: true });
  const title = page.locator('.session-header .breadcrumb').getByText('Native A', { exact: true });
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith('native_permission_attempt ')) console.error(text);
    else console.error('renderer', text.slice(0, 300));
  });
  page.on('pageerror', (error) => console.error('renderer_error', error.message.slice(0, 300)));
  phase('root-ready');
  await nativeA.waitFor();
  await page.locator('.new-conversation-page').waitFor();
  expect(await page.getByRole('button', { name: '会话工具', exact: true }).count()).toBe(0);
  let settingsPage = await openSettings(page);
  const settings = settingsPage.getByRole('region', { name: '提供商与模型设置' });
  await openConnectionModels(settingsPage, 'OpenAI-compatible');
  await settingsPage
    .getByRole('dialog', { name: 'OpenAI-compatible 的模型管理', exact: true })
    .getByRole('switch', { name: '启用模型 local', exact: true })
    .waitFor();
  expect(
    await settingsPage
      .getByRole('dialog', { name: 'OpenAI-compatible 的模型管理', exact: true })
      .getByRole('switch', { name: '启用模型 local', exact: true })
      .isChecked(),
  ).toBe(true);
  const localConnection = settings.locator('.provider-instance').filter({
    has: settingsPage.getByRole('button', { name: '管理 OpenAI-compatible 的模型', exact: true }),
  });
  await localConnection.waitFor();
  expect(await localConnection.count()).toBe(1);
  await settingsPage
    .getByRole('dialog', { name: 'OpenAI-compatible 的模型管理', exact: true })
    .getByRole('switch', { name: '启用模型 local', exact: true })
    .waitFor();
  expect(await settings.locator('.settings-model-current').count()).toBe(0);
  expect(await settings.getByRole('button', { name: '默认模型', exact: true }).count()).toBe(0);
  expect(await count()).toBe(0);
  await closeNativeSettingsPage(application);
  await selectNativeFixtureSession(page, 'Native A', 's');
  await title.waitFor();
  await openSessionTools(page);
  settingsPage = await openSettings(page);
  await openConnectionModels(settingsPage, 'OpenAI-compatible');
  await settingsPage
    .getByRole('dialog', { name: 'OpenAI-compatible 的模型管理', exact: true })
    .getByRole('switch', { name: '启用模型 local', exact: true })
    .waitFor();
  const modelFacts = await page.evaluate(async () =>
    window.kiteNative!.request({
      method: 'settings.models.read',
      generation: 1,
      scope: 'user',
    }),
  );
  assert.ok(modelFacts && 'models' in modelFacts);
  assert.equal(modelFacts.storeId, storeId);
  assert.equal(modelFacts.workspaceId, undefined);
  const configuredLocal = modelFacts.models.find((model) => model.id === 'local');
  assert.equal(configuredLocal?.configured, true);
  assert.equal(configuredLocal?.enabled, true);
  assert.equal(JSON.stringify(modelFacts).includes(endpoint), false);
  assert.equal(await count(), 0);
  console.log('Native Settings read Node assertions: 6; original scope and zero Model');
  phase('settings-checked');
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
  await page.reload();
  await nativeA.waitFor();
  await closeNativeSettingsPage(application);
  await nativeA.click();
  await title.waitFor();
  await openSessionTools(page);
  const selected = await waitForNativeFixtureSelection(page, { storeId, sessionId: 's' });
  phase('session-window-begin');
  await verifyNativeSessionWindow(application, page, selected.generation);
  phase('session-window-confirmed');
  const generation = selected.generation;
  assert.notEqual(generation, beforeReload.generation);
  observedGeneration = generation;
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
          const observationId = fresh.selection!.permissions!.observationId;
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
  // An applied trust receipt precedes publication of its refreshed read facts.
  // Read that exact scope before submit can prepare workspace access again.
  let permissions = (await page.evaluate(
    async (generation) =>
      await window.kiteNative!.request({ method: 'permission.refresh', generation }),
    generation,
  )) as NativeState;
  const permissionDeadline = Date.now() + 10000;
  for (;;) {
    assert.equal(permissions.generation, generation);
    assert.equal(permissions.selection?.storeId, storeId);
    assert.equal(permissions.selection?.session.id, 's');
    assert.equal(permissions.selection?.session.workspaceId, 'w');
    const facts = permissions.selection?.permissions;
    if (facts) {
      assert.equal(facts.mode.storeId, storeId);
      assert.equal(facts.mode.sessionId, 's');
      assert.equal(facts.mode.scopeSessionId, 's');
      assert.equal(facts.trust.storeId, storeId);
      assert.equal(facts.trust.workspaceId, 'w');
    }
    if (
      facts?.mode.mode === 'full' &&
      facts.trust.trusted &&
      permissions.selection.viewLoading === false &&
      permissions.selection.permissionUnavailable !== true
    )
      break;
    assert.ok(
      Date.now() < permissionDeadline,
      'original full and trusted permissions read settled',
    );
    await page.waitForTimeout(25);
    permissions = (await page.evaluate(
      async (generation) => await window.kiteNative!.request({ method: 'state', generation }),
      generation,
    )) as NativeState;
  }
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
  phase('model-received');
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
  expect(children.length).toBe(1);
  servicePid = children[0]!;
  process.kill(servicePid, 0);
  await page.reload();
  await nativeA.waitFor();
  expect(await count()).toBe(1);
  process.kill(servicePid, 0);
  await closeNativeSettingsPage(application);
  await nativeA.click();
  await title.waitFor();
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
  await page
    .getByText('NATIVE STREAM START NATIVE STREAM END', { exact: true })
    .first()
    .waitFor({ timeout: 15000 });
  await page.getByText('轮次：completed', { exact: true }).waitFor();
  const lookup = await page.getByRole('button', { name: '查询原命令', exact: true }).first();
  await lookup.click();
  await page.getByText(/原命令 native-original：terminal/).waitFor();
  expect(await count()).toBe(1);
  const html = await page.content();
  expect(html.includes(dataRoot)).toBe(false);
  expect(html.includes(endpoint)).toBe(false);
  phase('request-natural-quit');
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
  } catch (error) {
    stopped = (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
  expect(stopped).toBe(true);
  phase('natural-quit-and-service-reaped');
  console.log('Native Settings read owned Service:', JSON.stringify({ servicePid, stopped }));
} catch (error) {
  console.error('native_error', error instanceof Error ? error.stack : error);
  const page = await nativeRootPage(application, 1000).catch(() => undefined);
  console.error(
    'native_state',
    await page?.evaluate(async (generation) => {
      try {
        return await window.kiteNative!.request({ method: 'state', generation });
      } catch (error) {
        return String(error);
      }
    }, observedGeneration),
  );
  console.error(
    'native_page',
    (
      await page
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
  phase('driver-cleanup');
  await application.close().catch(() => {});
  phase('driver-cleanup-complete');
}
