import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { _electron } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import { nativeServicePids } from '../../../tests/fixtures/unified-agent/native-service-process';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';
import { closeNativeSettingsPage, openNativeSettingsPage } from './native-settings-page.fixture';
import { promptText } from './prompt-editor-text.fixture';
import { openSessionTool } from './session-tool-tab.fixture';

async function observedState(
  page: import('playwright').Page,
  accepts: (value: NativeState) => boolean,
  deadline: number,
): Promise<NativeState> {
  for (;;) {
    const value = (await page.evaluate(async () =>
      window.kiteNative!.request({ method: 'state', generation: 1 }),
    )) as NativeState;
    if (accepts(value)) return value;
    if (Date.now() >= deadline) {
      console.error('native_bundle_observation_timeout', {
        sessionId: value.selection?.session.id,
        mode: value.selection?.permissions?.mode.mode,
        unavailable: value.selection?.permissionUnavailable,
        pending: value.selection?.interactions.map(({ id, state }) => ({ id, state })),
        permissionAttempts: value.permissionSubmissions.map(({ kind, phase }) => ({ kind, phase })),
      });
      throw Error('native_bundle_observation_timeout');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function openSessionTools(page: import('playwright').Page) {
  const toggle = page.getByRole('button', { name: '会话工具', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

function originalSessionState(page: import('playwright').Page, sessionId: string) {
  return observedState(
    page,
    (value) =>
      value.selection?.storeId === storeId &&
      value.selection.session.id === sessionId &&
      value.selection.session.workspaceId === 'w' &&
      !value.selection.viewLoading,
    Date.now() + 10000,
  );
}

async function openSettingsCategory(page: import('playwright').Page, name: string) {
  const settings = await openNativeSettingsPage(app!, page);
  const category = settings.getByRole('button', { name, exact: true });
  if (!(await category.isVisible()))
    await settings.locator('.native-settings-back[data-back-to="categories"]').click();
  await category.click();
  return settings;
}

async function readOriginalCacheMetrics(page: import('playwright').Page) {
  const ring = page.locator('.composer-context-usage');
  await page.locator('.composer-context-usage[aria-description*="缓存命中率 40%"]').waitFor();
  assert((await ring.getAttribute('aria-description'))?.includes('缓存命中 200 / 500 tokens'));
  assert.equal(await page.locator('.composer-cache-rate').count(), 0);
  await originalSessionState(page, conversationId);
  assert.equal(await (await fetch(`${control}/count`)).text(), '4');
}

async function readOriginalFileChanges(page: import('playwright').Page) {
  const process = page.locator('.agent-turn-summary').first();
  await process.waitFor();
  const final = page.locator('.agent-turn-final');
  await final.waitFor();
  if ((await process.getAttribute('aria-expanded')) === 'true') await process.click();
  assert.equal(await process.getAttribute('aria-expanded'), 'false');
  await process.click();
  for (const group of await page
    .locator('button.conversation-trace-trigger, .tool-activity-aggregate > .tool-activity-summary')
    .all())
    if ((await group.getAttribute('aria-expanded')) === 'false') await group.click();
  assert.equal(await process.getAttribute('aria-expanded'), 'true');
  assert.equal(await final.count(), 1);
  const source = page.locator('.tool-activity-step').filter({ hasText: 'bundle-source.txt' });
  await source.getByRole('img', { name: '已人工批准', exact: true }).waitFor();
  await openSessionTools(page);
  const history = page.locator('[data-interaction-history]');
  await history.locator(':scope > summary').click();
  const historyPanel = page.getByRole('region', { name: '交互记录', exact: true });
  await historyPanel.getByText(/^已完整读取 \d+ 项交互记录。$/).waitFor();
  const originalApproval = historyPanel
    .locator('details[data-interaction-id]')
    .filter({ hasText: '审批 · 已保存回答' });
  assert.equal(await originalApproval.count(), 1);
  await originalApproval.locator(':scope > summary').click();
  await originalApproval
    .getByText('本次执行已接收该回答；这不表示执行成功。', { exact: true })
    .waitFor();
  assert.equal(
    await originalApproval.getByRole('button', { name: '仅此次', exact: true }).isDisabled(),
    true,
  );
  await history.locator(':scope > summary').click();
  const sentinel = `owned_native_clipboard_${Date.now()}`;
  await app!.evaluate(({ clipboard }, value) => clipboard.writeText(value), sentinel);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw Error('browser_clipboard_fallback_forbidden');
        },
      },
    });
  });
  assert.equal(
    await final
      .getByRole('button', {
        name: '查看完整回复',
        exact: true,
      })
      .count(),
    0,
  );
  assert.equal(await final.getByRole('button', { name: '收起完整回复', exact: true }).count(), 0);
  const copy = final.getByRole('button', { name: '复制本轮Agent回复', exact: true });
  await copy.waitFor();
  assert.equal(
    await page.getByRole('button', { name: '复制本轮Agent回复', exact: true }).count(),
    1,
  );
  await copy.click();
  assert.equal(
    await app!.evaluate(({ clipboard }) => clipboard.readText()),
    'bundled complete\n\n[查看文件](bundled.txt) [查看缺失文件](missing.txt) ' +
      '[查看项目外图片](<' +
      join(home, '下载 样本.jpg') +
      '>)',
  );
  const writtenFile = page.locator('.tool-edit-heading').getByRole('button', {
    name: 'bundled.txt',
    exact: true,
  });
  await writtenFile.waitFor();
  assert.equal(await writtenFile.isEnabled(), true);
  assert.equal(await writtenFile.getAttribute('aria-expanded'), null);
  const failed = page.locator('.tool-activity:not(.tool-activity-aggregate)').filter({
    has: page.locator('.tool-activity-summary').filter({ hasText: 'missing-tool-target.txt' }),
  });
  try {
    await failed.waitFor();
  } catch (error) {
    console.error(
      'native_failed_read_observation',
      JSON.stringify({
        text: (await page.locator('body').innerText()).slice(0, 16000),
        tools: await page.locator('.tool-activity-summary').evaluateAll((rows) =>
          rows.map((row) => ({
            text: row.textContent,
            html: row.outerHTML.slice(0, 4000),
          })),
        ),
        state: await page.evaluate(async () =>
          window.kiteNative!.request({ method: 'state', generation: 1 }),
        ),
      }),
    );
    throw error;
  }
  const failedHeading = failed.locator(':scope > .tool-activity-summary');
  assert.ok((await failedHeading.textContent())!.includes('读取'));
  assert.ok((await failed.getAttribute('aria-label'))!.includes('失败'));
  assert.equal(await failedHeading.getAttribute('data-status'), 'error');
  assert.equal(await failed.locator('button.file-link').count(), 0);
  assert.equal(
    await failed.getByRole('button', { name: 'missing-tool-target.txt', exact: true }).count(),
    0,
  );
  assert.equal(await failed.locator('.tool-step-preview').count(), 0);
  if ((await failedHeading.getAttribute('aria-expanded')) !== 'true') await failedHeading.click();
  await failed.getByRole('region', { name: '工具异常详情', exact: true }).waitFor();
  assert.ok((await failed.locator('.tool-detail').textContent())!.includes('file_not_regular'));
  console.log(
    'native_driver_stage: original tool rows, accurate Files read failure and no file action',
  );
  assert.equal(await page.getByRole('button', { name: '查看文件', exact: true }).count(), 1);
  await page.getByRole('button', { name: '查看缺失文件', exact: true }).click();
  const failure = page.locator('.native-toast-card').filter({
    hasText: '无法打开文件，请确认文件仍存在且可读取。',
  });
  await failure.waitFor();
  assert.equal(await page.locator('.native-file-preview').count(), 0);
  await failure.getByRole('button', { name: '关闭提示', exact: true }).click();
  assert.equal(await failure.count(), 0);
  console.log('native_driver_stage: missing original message link shows scoped file error');
  const externalLink = final.getByRole('button', { name: '查看项目外图片', exact: true });
  const originalLink = await externalLink.elementHandle();
  assert.ok(originalLink);
  await externalLink.click();
  const externalPreview = page.getByRole('region', { name: '预览 下载 样本.jpg', exact: true });
  await externalPreview.waitFor();
  const status = externalPreview.locator('.native-file-preview-state');
  await externalPreview.getByLabel('文件预览加载中').waitFor({ state: 'hidden' });
  assert.equal(await status.isVisible(), false, (await status.allTextContents()).join(' '));
  const imageView = app!.windows().find((candidate) => candidate.url().startsWith('kite-preview:'));
  assert.ok(imageView, 'Expected the native preview page to be open');
  await imageView.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('#image-overview');
    return image?.complete && image.naturalWidth === 12 && image.naturalHeight === 8;
  });
  assert.equal(await failure.count(), 0);
  assert.equal(await final.count(), 1);
  assert.equal(await originalLink.evaluate((link) => link.isConnected), true);
  await page.getByRole('button', { name: '关闭标签页：下载 样本.jpg', exact: true }).click();
  await externalPreview.waitFor({ state: 'hidden' });
  console.log('native_driver_stage: project-external image decoded after a missing-link error');
  assert.equal(await (await fetch(`${control}/count`)).text(), '4');
  const models = await openSettingsCategory(page, '模型提供商');
  await models.getByRole('region', { name: '提供商与模型设置', exact: true }).waitFor();
  const modelFacts = await page.evaluate(async () => {
    return await window.kiteNative!.request({
      method: 'settings.models.read',
      generation: 1,
      scope: 'user',
    });
  });
  assert.ok(modelFacts && 'models' in modelFacts && 'defaultModelId' in modelFacts);
  assert.equal(modelFacts.storeId, storeId);
  assert.equal(
    modelFacts.models.find((model) => model.model === 'fixed')?.id,
    modelFacts.defaultModelId,
  );
  assert.ok(
    modelFacts.models.some((model) => model.model === 'fixed' && model.enabled && model.configured),
  );
  const settings = await openSettingsCategory(page, '常规');
  const editor = settings.getByRole('combobox', {
    name: '默认文件打开位置',
    exact: true,
    disabled: false,
  });
  const preferred = (await editor.textContent())?.trim();
  await editor.click();
  const finder = settings.getByRole('option', { name: 'Finder', exact: true });
  await finder.waitFor();
  const vscode = settings.getByRole('option', { name: 'VS Code', exact: true });
  assert.equal(preferred, (await vscode.count()) ? 'VS Code' : '系统默认应用');
  await finder.click();
  await editor.filter({ hasText: 'Finder' }).waitFor();
  await closeNativeSettingsPage(app!);
  const {
    selection,
    generation,
    historyEpoch = 0,
  } = await originalSessionState(page, conversationId);
  assert.ok(selection);
  const execution = selection.executions.find(
    (row) =>
      row.toolCallId === 'bundled-write' &&
      row.definitionId === 'files.write' &&
      row.definitionVersion === '3' &&
      row.status === 'succeeded',
  );
  assert.ok(execution?.runId);
  const scope = {
    generation,
    viewSelection: selection.viewSelection ?? selection.viewGeneration,
    historyEpoch,
    storeId,
    sessionId: conversationId,
    workspaceId: 'w',
  };
  const delivery = await page.evaluate(
    async ({ scope, executionId, runId, callId, upperSeq }) => {
      const bridge = window.kiteNative!;
      const history = await bridge.request({
        method: 'messages',
        generation: scope.generation,
        expectedStoreId: scope.storeId,
        sessionId: scope.sessionId,
        upperSeq,
        limit: 100,
      });
      if (
        !history ||
        !('messages' in history) ||
        !('highWaterSeq' in history) ||
        history.highWaterSeq !== upperSeq ||
        history.nextAfterSeq !== null
      )
        throw Error('original_file_history_missing');
      const tools = history.messages.filter((message) => message.role === 'tool');
      const written = tools.find(
        (message) =>
          message.runId === runId &&
          message.toolCallId === callId &&
          message.sourceIds?.length === 1 &&
          message.sourceIds[0] === executionId,
      );
      if (!written) throw Error('original_file_message_missing');
      const list = await bridge.request({
        method: 'fileChanges.list',
        generation: scope.generation,
        viewSelection: scope.viewSelection,
        historyEpoch: scope.historyEpoch,
        readId: crypto.randomUUID(),
        messageIds: tools.map((message) => message.id),
      });
      if (!list || !('kind' in list) || list.kind !== 'fileChanges.page' || !('entries' in list))
        throw Error('original_file_change_missing');
      const change = list.entries.find((entry) => entry.messageId === written.id);
      if (!change) throw Error('original_file_change_missing');
      const detail = await bridge.request({
        method: 'fileChanges.detail',
        generation: scope.generation,
        changeId: change.changeId,
        readId: crypto.randomUUID(),
        view: 'snapshot',
      });
      if (!detail || !('changeId' in detail) || detail.kind !== 'fileChanges.detail')
        throw Error('original_file_delivery_missing');
      return { scope: list.scope, operations: list.entries.length, change, detail };
    },
    {
      scope,
      executionId: execution.id,
      runId: execution.runId,
      callId: execution.toolCallId,
      upperSeq: selection.session.nextSeq,
    },
  );
  assert.deepEqual(delivery.scope, scope);
  assert.equal(delivery.operations, 1);
  assert.equal(delivery.change.path, 'bundled.txt');
  assert.equal(delivery.change.operation, 'write');
  assert.equal(delivery.change.openable, true);
  assert.equal(delivery.detail.changeId, delivery.change.changeId);
  assert.equal(delivery.detail.snapshot, true);
  assert.equal(delivery.detail.nextOffset, null);
  const deliveredText = delivery.detail.text;
  assert.equal(deliveredText, 'actual bundled bytes\r\n');
  assert.equal(execution.sessionId, conversationId);
  // The parent compares both window observations with the saved tool result in the stopped Store.
  appendFileSync(
    join(home, 'original-file-deliveries.jsonl'),
    `${JSON.stringify({
      storeId: selection.storeId,
      sessionId: execution.sessionId,
      executionId: execution.id,
      size: Buffer.byteLength(deliveredText, 'utf8'),
      hash: createHash('sha256').update(deliveredText).digest('hex'),
    })}\n`,
    { mode: 0o600 },
  );
  const denied = await page.evaluate(async () => {
    try {
      await window.kiteNative!.request({
        method: 'fileChanges.open',
        generation: 1,
        changeId: 'unobserved',
        editor: 'file-manager',
      });
      return '';
    } catch (error) {
      return (error as Error).message;
    }
  });
  assert.equal(denied, 'file_change_observation_unavailable');
  await openSessionTool(page, '变更');
  const changesPanel = page.locator('.session-changes-content');
  await changesPanel.waitFor();
  await page.getByRole('button', { name: '关闭标签页：变更', exact: true }).focus();
  await page.keyboard.press('Escape');
  await changesPanel.waitFor({ state: 'hidden' });
  const reopenedSettings = await openSettingsCategory(page, '常规');
  assert.equal(
    (
      await reopenedSettings
        .getByRole('combobox', { name: '默认文件打开位置', exact: true, disabled: false })
        .textContent()
    )?.trim(),
    'Finder',
  );
  await closeNativeSettingsPage(app!);
  assert.equal(await (await fetch(`${control}/count`)).text(), '4');
  console.log(
    'native_driver_stage: original file changes, exact saved body, current file action, retained editor choice and GET-only reading',
  );
}

const [candidate, home, control, storeId, electron, serviceEntry] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
  string,
];
let app: Awaited<ReturnType<typeof _electron.launch>> | undefined, childPid: number | undefined;
let conversationId = 's',
  conversationTitle = 'Native bundled',
  conversationUpdatedAt: number | undefined;
const lockState = async () =>
  (await (await fetch(`${control}/locks`)).json()) as { outer: boolean; inner: boolean };
let themeLaunches = 0;
async function preserveClipboard() {
  const guard = spawn(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', join(dirname(home), 'clipboard-guard.jxa')],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  let output = '',
    diagnostic = '';
  const done = new Promise<{ code: number | null; error?: Error }>((resolve) => {
    guard.once('error', (error) => resolve({ code: null, error }));
    guard.once('close', (code) => resolve({ code }));
  });
  guard.stderr.on('data', (value) => {
    diagnostic += String(value);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      guard.stdout.on('data', (value) => {
        output += String(value);
        if (output.includes('clipboard_saved\n')) resolve();
      });
      guard.once('error', reject);
      guard.once('close', (code) => {
        if (!output.includes('clipboard_saved\n'))
          reject(Error(`clipboard_guard_unavailable:${code}`));
      });
    });
  } catch (cause) {
    guard.stdin.end();
    await done;
    throw cause;
  }
  return async () => {
    guard.stdin.end();
    const result = await done;
    assert.equal(result.code, 0, result.error?.message ?? diagnostic);
    assert.ok(output.includes('clipboard_restored'));
    console.log(
      'native_driver_stage: original OS clipboard contents restored without exporting bytes',
    );
  };
}

async function readOriginalWindowActions(page: import('playwright').Page) {
  assert.equal(await page.evaluate(() => typeof window.kiteNative?.writeClipboardText), 'function');
  assert.equal(
    await page.evaluate(() => typeof window.kiteNative?.toggleWindowMaximize),
    'function',
  );
  const before = await (await fetch(`${control}/count`)).text();
  const initial = await app!.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows()[0]!.isMaximized(),
  );
  await page.locator('.session-header').dispatchEvent('mousedown', { button: 0, detail: 1 });
  assert.equal(
    await app!.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.isMaximized()),
    initial,
  );
  for (const target of [!initial, initial]) {
    await page.locator('.session-header').dispatchEvent('mousedown', { button: 0, detail: 2 });
    const deadline = Date.now() + 10000;
    for (;;) {
      if (
        (await app!.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.isMaximized())) ===
        target
      )
        break;
      assert.ok(Date.now() < deadline, 'original header zoom did not settle');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  assert.equal(await (await fetch(`${control}/count`)).text(), before);
  console.log(
    'native_driver_stage: original header callback and actual window maximize/unmaximize with zero Model work',
  );
}
async function readOriginalTheme(page: import('playwright').Page, cold: boolean) {
  assert.equal(await page.evaluate(() => typeof window.kiteNative?.setTheme), 'function');
  console.log('native_theme_before_unemulated', {
    native: await app!.evaluate(({ nativeTheme }) => ({
      preference: nativeTheme.themeSource,
      dark: nativeTheme.shouldUseDarkColors,
    })),
    renderer: await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      mediaDark: matchMedia('(prefers-color-scheme: dark)').matches,
    })),
  });
  // Playwright defaults media to light. Remove that override to observe the real Native engine.
  await page.emulateMedia({ colorScheme: null });
  assert.equal(
    await page.evaluate(
      async () => (await window.kiteNative!.getWindowAppearance!()).backgroundMaterial,
    ),
    'vibrancy',
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.windowMaterial),
    'vibrancy',
  );
  const before = await (await fetch(`${control}/count`)).text();
  async function matches(preference: 'dark' | 'light' | 'system') {
    const deadline = Date.now() + 10000;
    let appearance: {
      preference: 'dark' | 'light' | 'system';
      dark: boolean;
      background: string;
    };
    for (;;) {
      appearance = await app!.evaluate(({ BaseWindow, nativeTheme }) => ({
        preference: nativeTheme.themeSource,
        dark: nativeTheme.shouldUseDarkColors,
        background: BaseWindow.getAllWindows()[0]!.getBackgroundColor(),
      }));
      if (
        appearance.preference === preference &&
        // Electron reports transparent black as RGB on macOS; material and CSS are checked too.
        appearance.background.toLowerCase() === '#000000'
      )
        break;
      assert.ok(Date.now() < deadline, `original window theme did not settle: ${preference}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await page.waitForFunction(
      (dark) =>
        document.documentElement.dataset.theme === (dark ? 'dark' : 'light') &&
        document.documentElement.style.colorScheme === (dark ? 'dark' : 'light'),
      appearance.dark,
    );
    assert.equal(
      await page.evaluate(
        () => getComputedStyle(document.querySelector('.kite-client.shell')!).backgroundColor,
      ),
      'rgba(0, 0, 0, 0)',
    );
    assert.equal(
      await page.evaluate(
        () => getComputedStyle(document.querySelector('.client-main-panel')!).backgroundColor,
      ),
      appearance.dark ? 'rgb(29, 29, 29)' : 'rgb(255, 255, 255)',
    );
  }
  async function choose(preference: 'dark' | 'light' | 'system', label: string) {
    const settings = await openNativeSettingsPage(app!, page);
    const appearance = settings.getByRole('button', { name: '外观', exact: true });
    if (!(await appearance.isVisible()))
      await settings.locator('.native-settings-back[data-back-to="categories"]').click();
    await appearance.click();
    const option = settings.getByRole('radio', { name: label, exact: true });
    await settings.locator('label.theme-option').filter({ has: option }).click();
    await matches(preference);
    await settings.getByRole('radio', { name: label, exact: true, checked: true }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('kite.desktop.theme')), preference);
    await closeNativeSettingsPage(app!);
  }
  assert.equal(
    await page.evaluate(() => localStorage.getItem('kite.desktop.theme') ?? 'system'),
    cold ? 'dark' : 'system',
  );
  await matches(cold ? 'dark' : 'system');
  await choose('light', '浅色');
  await choose('system', '跟随系统');
  // Drive the real Electron appearance engine, without changing the user's OS settings.
  await app!.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark';
  });
  await matches('dark');
  await app!.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'light';
  });
  await matches('light');
  await app!.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'system';
  });
  await matches('system');
  await choose('dark', '深色');
  assert.equal(await (await fetch(`${control}/count`)).text(), before);
  console.log(
    'native_driver_stage: appearance settings, window background, engine updates and cold preference with zero Model work',
  );
}

async function launch() {
  console.log('native_driver_stage: launch');
  app = await _electron.launch({
    executablePath: electron,
    args: [join(candidate, 'app'), `--user-data-dir=${join(home, 'electron-data')}`],
    cwd: home,
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
      ...loopbackModelEnvironment(new URL(control!)),
    },
    timeout: 10000,
  });
  const page = await nativeRootPage(app, 10000);
  page.on('pageerror', (error) => console.error('native_bundle_renderer_error', error.message));
  console.log('native_driver_stage: window');
  page.setDefaultTimeout(10000);
  await page
    .getByRole('button', { name: conversationTitle, exact: true })
    .and(page.locator('button.session-row'))
    .click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText(conversationTitle, { exact: true })
    .waitFor();
  await openSessionTools(page);
  await page.locator('.composer').waitFor();
  const layout = await page.evaluate(async () => {
    await document.fonts.ready;
    const shell = document.querySelector('.kite-client.shell')!;
    const composer = document.querySelector('.composer')!;
    const shellBounds = shell.getBoundingClientRect(),
      inputBounds = composer.getBoundingClientRect();
    return {
      height: shellBounds.height,
      inputVisible:
        inputBounds.width > 0 && inputBounds.height > 0 && inputBounds.bottom <= innerHeight,
      stylesheet: [...document.styleSheets].some((sheet) => sheet.href?.startsWith('file:')),
      startupStyles: [...document.styleSheets].some((sheet) => {
        try {
          return [...sheet.cssRules].some((rule) => rule.cssText.includes('.desktop-startup'));
        } catch {
          return false;
        }
      }),
      startupVisible: !!document.querySelector('main[aria-label="kite 启动页"]'),
      nativeBridge: !!window.kiteNative,
      legacyBridge: 'kiteDesktop' in window,
    };
  });
  assert.ok(layout.height >= 700);
  assert.equal(layout.inputVisible, true);
  assert.equal(layout.stylesheet, true);
  assert.equal(layout.startupStyles, true);
  assert.equal(layout.startupVisible, false);
  assert.equal(layout.nativeBridge, true);
  assert.equal(layout.legacyBridge, false);
  await readOriginalTheme(page, themeLaunches++ > 0);
  await readOriginalWindowActions(page);
  console.log(
    'native_driver_stage: retained startup styles, completed directory, desktop layout, compiled CSS/fonts and current bridge',
  );
  console.log('native_driver_stage: selection');
  const state = await originalSessionState(page, conversationId);
  if (conversationUpdatedAt !== undefined)
    assert.equal(
      state.directory?.sessions.find((session) => session.id === conversationId)?.activity
        ?.updatedAt,
      conversationUpdatedAt,
    );
  const children = nativeServicePids(app.process().pid!, electron, serviceEntry);
  assert.equal(children.length, 1);
  childPid = children[0]!;
  assert.deepEqual(await lockState(), { outer: true, inner: true });
  console.log('native_driver_stage: locks held');
  return page;
}
let restoreClipboard: (() => Promise<void>) | undefined;
let clipboardFailure: unknown;
try {
  restoreClipboard = await preserveClipboard();
  let page = await launch();
  const retainedDraft = 'source-free retained draft\n雪🙂';
  await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).fill(retainedDraft);
  await page.getByRole('button', { name: '定时任务', exact: true }).click();
  const schedules = page.getByRole('region', { name: '定时任务', exact: true });
  await schedules.waitFor();
  assert.equal(
    await page.getByRole('textbox', { name: '当前会话私有草稿', exact: true }).count(),
    0,
  );
  assert.equal(await page.getByRole('button', { name: '工作台', exact: true }).count(), 0);
  await schedules.getByRole('button', { name: '新建', exact: true }).click();
  const scheduledEditor = page.getByRole('dialog', { name: '新建定时任务', exact: true });
  await scheduledEditor.getByRole('textbox', { name: '名称', exact: true }).fill('原页面任务草稿');
  await scheduledEditor
    .getByRole('textbox', { name: '任务说明', exact: true })
    .fill('核对原项目\n🙂');
  const projectChoice = scheduledEditor.getByRole('button', { name: '项目', exact: true });
  const current = await observedState(page, (state) => !!state.directory, Date.now() + 10000);
  if (current.directory!.canStartProjectless) {
    assert.equal((await projectChoice.textContent())?.trim(), '不关联项目');
    assert.equal(await scheduledEditor.getByRole('button', { name: '更多设置' }).count(), 0);
  }
  await projectChoice.click();
  const projectPicker = page.getByRole('dialog', { name: '项目', exact: true });
  const projects = projectPicker.locator('.project-search-option');
  const workspace = projectPicker.getByRole('button', { name: 'Native bundled', exact: true });
  await workspace.waitFor();
  assert.deepEqual(await projects.allTextContents(), [
    'Native bundled',
    ...(current.directory!.canStartProjectless ? ['不关联项目'] : []),
  ]);
  await workspace.click();
  assert.equal((await projectChoice.textContent())?.trim(), 'Native bundled');
  const location = scheduledEditor.getByRole('button', { name: '运行位置', exact: true });
  assert.equal(await location.count(), 0);
  await scheduledEditor.getByRole('button', { name: '重复频率', exact: true }).click();
  await page.getByRole('menuitemradio', { name: '每周', exact: true }).click();
  const weekday = scheduledEditor.getByRole('button', { name: /^运行星期：/ });
  await weekday.click();
  await page.getByRole('menuitemradio', { name: '星期一', exact: true }).click();
  assert.equal(await weekday.getAttribute('aria-label'), '运行星期：星期一');
  // Invalid draft must not create work; complete CRUD has its own isolated suite.
  await scheduledEditor.getByRole('textbox', { name: '名称', exact: true }).fill('');
  assert.equal(
    await scheduledEditor.getByRole('button', { name: '创建', exact: true }).isDisabled(),
    true,
  );
  await scheduledEditor
    .locator('form')
    .evaluate((form) => (form as HTMLFormElement).requestSubmit());
  assert.equal(await page.locator('.scheduled-card').count(), 0);
  await scheduledEditor.getByRole('button', { name: '取消', exact: true }).click();
  await scheduledEditor.waitFor({ state: 'hidden' });
  await page
    .getByRole('button', { name: 'Native bundled', exact: true })
    .and(page.locator('button.session-row'))
    .click();
  assert.equal(
    await promptText(page.getByRole('textbox', { name: '当前会话私有草稿', exact: true })),
    retainedDraft,
  );
  const afterSchedule = await originalSessionState(page, 's');
  assert.equal(afterSchedule.inputSubmissions.length, 0);
  assert.equal(afterSchedule.creationSubmissions.length, 0);
  assert.equal(await (await fetch(`${control}/count`)).text(), '0');
  await openSessionTools(page);
  console.log(
    'native_driver_stage: scheduled page, invalid draft blocked, exact draft and zero work',
  );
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
                    mode: 'auto',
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
    { generation: 1, storeId: storeId, sessionId: 's', workspaceId: 'w' },
  );
  // Wait for the actual rendered original scope, not merely the Main reply.
  await page.getByText('当前模式：auto；默认模式：auto', { exact: true }).waitFor();
  await page.getByText(/^工作区：w；信任状态：trusted；版本：/).waitFor();
  await page
    .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
    .waitFor();
  await page.evaluate(() => {
    const events: { type: string; focused: boolean }[] = [];
    Object.defineProperty(window, '__bundleInputEvents', { value: events });
    document.addEventListener(
      'submit',
      (event) => {
        if (
          (event.target as HTMLFormElement).querySelector(
            '[role="textbox"][aria-label="当前会话私有草稿"], [role="textbox"][aria-label="新对话草稿"]',
          )
        )
          events.push({ type: event.type, focused: document.hasFocus() });
      },
      { capture: true },
    );
  });
  const prepareButton = page.getByRole('button', {
    name: '在 Native bundled 中新建对话',
    exact: true,
  });
  await prepareButton.focus();
  await prepareButton.press('Enter');
  assert.equal(await page.locator('.new-conversation-welcome button').count(), 0);
  await page.getByRole('textbox', { name: '新对话草稿' }).fill('manually prepared draft');
  assert.equal(
    await page.getByRole('textbox', { name: '新对话草稿' }).inputValue(),
    'manually prepared draft',
  );
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  assert.equal(
    await page.getByRole('textbox', { name: '新对话草稿' }).inputValue(),
    'manually prepared draft',
  );
  const beforeFirst = await page.evaluate(
    async () =>
      (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
  );
  assert.equal(beforeFirst.creationSubmissions.length, 0);
  assert.equal(beforeFirst.inputSubmissions.length, 0);
  await page
    .getByRole('textbox', { name: '新对话草稿' })
    .fill('write one real bundled file using ../bundle-source.txt');
  assert.equal(
    await page.getByRole('textbox', { name: '新对话草稿' }).inputValue(),
    'write one real bundled file using ../bundle-source.txt',
  );
  await selectNativeFixtureModel(page, 'fixed');
  const permission = page.locator('[data-permission-trigger]');
  await permission.click();
  await page.getByRole('menuitemradio', { name: /工作区内修改/ }).click();
  await permission.filter({ hasText: '工作区内修改' }).waitFor();
  await page.getByRole('button', { name: '发送首条消息' }).click();
  assert.equal(
    await page.evaluate(() => (Reflect.get(window, '__bundleInputEvents') as unknown[]).length),
    1,
  );
  console.log('native_driver_stage: submitted');
  // The first card, two session switches, the approved read and the mode
  // change are separate operations. Each observation starts at its own action.
  const approvals: string[] = [],
    deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await page.locator('.agent-turn-final').isVisible()) break;
    const approve = page.locator(
      'article[aria-label^="approval "] button[aria-description="仅批准此次"]',
    );
    if (await approve.isVisible()) {
      const state = await page.evaluate(
          async () =>
            (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
        ),
        card = state.selection?.interactions.find(
          (value) => value.state === 'pending' && value.definitionId === 'files.read',
        );
      if (!card) {
        console.log(
          'native_driver_card_projection',
          JSON.stringify(
            state.selection?.interactions.map((value) => ({
              id: value.id,
              state: value.state,
              definitionId: value.definitionId,
            })),
          ),
        );
        await page.waitForTimeout(20);
        continue;
      }
      if (!approvals.includes(card.id)) {
        // The original card may remain visible after submitting its answer;
        // only an unanswered card requires its tool's pending approval label.
        const process = page.locator('.agent-turn-summary[aria-expanded="false"]').first();
        if (await process.count()) await process.click();
        const read = page
          .locator('.tool-activity-summary')
          .filter({ has: page.getByRole('img', { name: '等待人工审批', exact: true }) });
        while (!(await read.isVisible())) {
          // The interaction card can precede the saved process metadata. Expand
          // the real process when it arrives, within the same original deadline.
          const pendingProcess = page.locator('.agent-turn-summary[aria-expanded="false"]').first();
          if (await pendingProcess.count()) await pendingProcess.click();
          for (const group of await page
            .locator(
              'button.conversation-trace-trigger, .tool-activity-aggregate > .tool-activity-summary',
            )
            .all())
            if ((await group.getAttribute('aria-expanded')) === 'false') await group.click();
          if (Date.now() >= deadline) {
            console.error(
              'native_pending_write_failure',
              JSON.stringify({
                text: (await page.locator('body').innerText()).slice(0, 12000),
                toolRows: await page.locator('.tool-activity-summary').evaluateAll((rows) =>
                  rows.map((row) => ({
                    text: row.textContent,
                    html: row.outerHTML.slice(0, 5000),
                  })),
                ),
                state: await page.evaluate(async () =>
                  window.kiteNative!.request({ method: 'state', generation: 1 }),
                ),
              }),
            );
          }
          assert.ok(
            Date.now() < deadline,
            'original pending read metadata and group became visible',
          );
          await page.waitForTimeout(20);
        }
        assert.ok(!(await read.textContent())!.includes('等待人工审批'));
        if (approvals.length === 0) {
          const pendingRow = page
            .getByRole('button', { name: /^(write one|File write)$/ })
            .and(page.locator('button.session-row'));
          await pendingRow.getByText('待用户输入', { exact: true }).waitFor();
          const actualSession = state.selection!.session.id;
          await page
            .getByRole('button', { name: 'Native bundled', exact: true })
            .and(page.locator('button.session-row'))
            .click();
          await page
            .locator('.session-header .breadcrumb')
            .getByText('Native bundled', { exact: true })
            .waitFor();
          assert.equal(await pendingRow.getByText('待用户输入', { exact: true }).isVisible(), true);
          const reading = await observedState(
            page,
            (value) => value.selection?.session.id === 's' && !value.selection.viewLoading,
            Date.now() + 10000,
          );
          assert.equal(reading.selection?.session.id, 's');
          const activity = reading.directory!.sessions.find(
            (session) => session.id === actualSession,
          )!.activity!;
          assert.equal(activity.pendingInteractions, 1);
          assert.equal(activity.run!.id, state.selection!.runs.find((run) => run.isActive)!.id);
          assert.equal(activity.updatedAt! > 0, true);
          assert.equal(
            await page.locator('button.session-row[aria-label]').first().getAttribute('aria-label'),
            await pendingRow.getAttribute('aria-label'),
          );
          assert.equal(await (await fetch(`${control}/count`)).text(), '1');
          await pendingRow.click();
          await approve.waitFor();
          const original = await observedState(
            page,
            (value) =>
              value.selection?.session.id === actualSession &&
              !value.selection.viewLoading &&
              !value.selection.permissionUnavailable &&
              !!value.selection.permissions &&
              value.selection.interactions.some((interaction) => interaction.id === card.id),
            Date.now() + 10000,
          );
          assert.equal(original.selection?.session.id, actualSession);
          assert.equal(original.selection?.permissions?.mode.mode, 'accept_edits');
          assert.ok(
            original.selection?.interactions.some((interaction) => interaction.id === card.id),
          );
          console.log(
            'native_driver_stage: non-selected original pending activity, real time, retained sorting and GET-only navigation',
          );
        }
        approvals.push(card.id);
        const article = page.getByRole('article', { name: `approval ${card.id}`, exact: true });
        assert.ok((await article.innerText()).includes(join(home, 'bundle-source.txt')));
        const originalApproval = article.getByRole('button', { name: '允许一次', exact: true });
        assert.equal(await originalApproval.getAttribute('aria-description'), '仅批准此次');
        await originalApproval.click();
        await observedState(
          page,
          (value) =>
            value.selection?.executions.some(
              (row) => row.id === card.executionId && row.status === 'succeeded',
            ) === true,
          Date.now() + 10000,
        );
        await permission.click();
        await page.getByRole('menuitemradio', { name: /自动审批/ }).click();
        await observedState(
          page,
          (value) =>
            value.selection?.session.id === state.selection?.session.id &&
            value.selection?.permissions?.mode.mode === 'auto' &&
            !value.selection.permissionUnavailable,
          Date.now() + 10000,
        );
        assert.equal((await fetch(`${control}/auto-ready`, { method: 'POST' })).status, 204);
        break;
      }
    }
    await page.waitForTimeout(20);
  }
  console.log(
    'native_driver_actual_facts',
    JSON.stringify(
      await page.evaluate(async () => {
        const state = (await window.kiteNative!.request({
          method: 'state',
          generation: 1,
        })) as NativeState;
        return {
          executions: state.selection?.executions.map((value) => ({
            id: value.id,
            definitionId: value.definitionId,
            status: value.status,
            result: value.result,
            authorization: value.authorization,
          })),
          interactions: state.selection?.interactions.map((value) => ({
            id: value.id,
            state: value.state,
            definitionId: value.definitionId,
          })),
          selection: state.selection?.session.id,
          runs: state.selection?.runs.map((run) => ({ id: run.id, status: run.status })),
          inputs: state.inputSubmissions.map((row) => ({
            commandId: row.intent.commandId,
            phase: row.phase,
            error: row.error,
          })),
          events: Reflect.get(window, '__bundleInputEvents'),
        };
      }),
    ),
  );
  await page.locator('.agent-turn-final').waitFor();
  assert.equal(approvals.length, 1);
  console.log('native_driver_stage: completed');
  assert.equal(
    readFileSync(join(home, 'workspace/bundled.txt'), 'utf8'),
    'actual bundled bytes\r\n',
  );
  assert.equal(await (await fetch(`${control}/count`)).text(), '4');
  const afterFirst = await observedState(
    page,
    (value) => {
      const original = value.creationSubmissions[0];
      const selection = value.selection;
      const activity = value.directory?.sessions.find(
        (session) => session.id === original?.input.sessionId,
      )?.activity;
      return (
        original?.phase === 'created' &&
        selection?.storeId === storeId &&
        selection.session.id === original.input.sessionId &&
        !selection.viewLoading &&
        !value.directory?.unavailable &&
        activity?.run?.status === 'completed' &&
        !activity.run.isActive &&
        activity.pendingInteractions === 0
      );
    },
    Date.now() + 10000,
  );
  assert.equal(afterFirst.creationSubmissions.length, 1);
  assert.equal(afterFirst.creationSubmissions[0]!.phase, 'created');
  conversationId = afterFirst.creationSubmissions[0]!.input.sessionId;
  conversationTitle = 'File write';
  assert.equal(afterFirst.selection?.session.id, conversationId);
  assert.equal(afterFirst.inputSubmissions.length, 1);
  assert.equal(afterFirst.callerSubmissions?.length, 1);
  assert.equal(
    await page
      .getByText('write one real bundled file using ../bundle-source.txt', { exact: true })
      .count(),
    1,
  );
  await page.getByText('正在发送', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.getByText('正在发送', { exact: true }).count(), 0);
  console.log('native_driver_stage: deferred original preparation and one exact first send');
  await readOriginalCacheMetrics(page);
  await page
    .getByRole('button', { name: 'Native bundled', exact: true })
    .and(page.locator('button.session-row'))
    .click();
  await page
    .locator('.session-header .breadcrumb')
    .getByText('Native bundled', { exact: true })
    .waitFor();
  await page
    .getByText('历史已完整读取至固定高水位；当前执行事实仍须核实。', { exact: true })
    .waitFor();
  await page.locator('.composer-context-usage[aria-description*="暂无缓存用量数据"]').waitFor();
  assert.equal(await page.locator('.composer-cache-rate').count(), 0);
  await originalSessionState(page, 's');
  await page
    .getByRole('button', { name: conversationTitle, exact: true })
    .and(page.locator('button.session-row'))
    .click();
  await readOriginalCacheMetrics(page);
  console.log(
    'native_driver_stage: original cumulative cache usage, absent samples labelled and GET-only Session scope',
  );
  await readOriginalFileChanges(page);
  // Capture the complete public directory after result/command publication and all reading checks.
  // An earlier completed Run snapshot may precede its final durable command event.
  const settledDirectory = await page.evaluate(
    async () => await window.kiteNative!.request({ method: 'directory', generation: 1 }),
  );
  assert.ok(settledDirectory && 'sessions' in settledDirectory);
  conversationUpdatedAt = settledDirectory.sessions.find(
    (session) => session.id === conversationId,
  )!.activity!.updatedAt!;
  assert.ok(conversationUpdatedAt > 0);
  const old = childPid!;
  await app!.evaluate(({ app }) => app.quit());
  await app!.close();
  console.log('native_driver_stage: quit');
  app = undefined;
  assert.throws(() => process.kill(old, 0));
  childPid = undefined;
  assert.deepEqual(await lockState(), { outer: false, inner: false });
  page = await launch();
  assert.equal(await (await fetch(`${control}/count`)).text(), '4');
  await readOriginalCacheMetrics(page);
  console.log(
    'native_driver_stage: original persisted cache usage after cold launch and zero replay',
  );
  await readOriginalFileChanges(page);
  await page.evaluate(
    async (sessionId) =>
      await window.kiteNative!.request({
        method: 'messages',
        generation: 1,
        sessionId,
        limit: 50,
      }),
    conversationId,
  );
  assert.equal(await (await fetch(`${control}/count`)).text(), '4');
  process.kill(childPid!, 'SIGSTOP');
  app!.process().kill('SIGKILL');
  await new Promise<void>((resolve) => app!.process().once('exit', () => resolve()));
  app = undefined;
  assert.deepEqual(await lockState(), { outer: true, inner: true });
  process.kill(childPid!, 'SIGKILL');
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const locks = await lockState();
    if (!locks.outer && !locks.inner) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(await lockState(), { outer: false, inner: false });
  childPid = undefined;
  console.log(
    JSON.stringify({
      approvals: approvals.length,
      businessModelCalls: Number(await (await fetch(`${control}/count`)).text()),
      sourceFree: true,
      normalQuit: true,
      mainKilledChildRetainsBoth: true,
    }),
  );
} finally {
  try {
    await restoreClipboard?.();
  } catch (cause) {
    clipboardFailure = cause;
    console.error('native_clipboard_restore_failed');
  }
  if (childPid) {
    try {
      process.kill(childPid, 'SIGKILL');
    } catch {}
  }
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
if (clipboardFailure) throw clipboardFailure;
