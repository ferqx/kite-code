import assert from 'node:assert/strict';
import { realpathSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import type { ElectronApplication } from 'playwright';

console.log('driver-start');
const require = createRequire(process.argv[2]!);
const { _electron } = require('playwright') as typeof import('playwright');
const directory = process.argv[3]!;
const executable = process.argv[4];
assert.ok(executable && isAbsolute(executable), 'browser_fixture_exact_executable_required');
const runtime = process.argv[5];
assert.ok(runtime === 'macos-resize' || runtime === 'stock', 'browser_fixture_runtime_required');
let electron: ElectronApplication | undefined;
let phase = 'launch';
let scenarioFailed = false;
const diagnostic = (kind: string, error?: unknown) => {
  // Record the original failure before close can hide it. Do not print assertion
  // values, Playwright messages, or stack paths; they can contain local data.
  const location =
    error instanceof Error ? error.stack?.match(/[/\\]driver\.mjs:(\d+):(\d+)\b/) : undefined;
  const category =
    error instanceof assert.AssertionError
      ? 'assertion'
      : error instanceof Error && error.name === 'TimeoutError'
        ? 'playwright-timeout'
        : error === undefined
          ? undefined
          : 'error';
  writeSync(
    2,
    `browser_fixture_diagnostic:${JSON.stringify({
      kind,
      phase,
      scenarioFailed,
      category,
      line: location && Number(location[1]),
      column: location && Number(location[2]),
    })}\n`,
  );
};
const driverTimeoutMs = process.env.GITHUB_ACTIONS === 'true' ? 120_000 : 60_000;
const timeout = setTimeout(() => {
  writeSync(2, 'browser_fixture_timeout\n');
  diagnostic('driver-timeout');
  process.exit(1);
}, driverTimeoutMs);
try {
  electron = await _electron.launch({
    executablePath: executable,
    args: [join(directory, 'main.cjs'), directory],
    timeout: 20000,
  });
  assert.equal(
    realpathSync(await electron.evaluate(() => process.execPath)),
    realpathSync(executable),
    'browser_fixture_executable_changed',
  );
  if (runtime === 'macos-resize')
    assert.equal(
      await electron.evaluate(({ app }) =>
        app.commandLine.getSwitchValue('enable-features').split(',').includes('CATransactionV2'),
      ),
      true,
      'browser_fixture_resize_policy_missing',
    );
  electron.process().stderr?.on('data', (chunk) => console.error(String(chunk)));
  const page = await electron.firstWindow();
  console.log('first-window');
  page.setDefaultTimeout(6000);
  page.on('pageerror', (error) => console.error('renderer_error', error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Loading the font'))
      console.error('console', message.text().slice(0, 400));
  });
  page.on('requestfailed', (request) =>
    console.error('request_failed', request.url(), request.failure()),
  );
  await page.waitForLoadState('load');
  assert.equal(
    await electron.evaluate(() => {
      const window = globalThis.browserTabsHostFixture.window;
      window.show();
      // Windows can consume the first show according to the launcher's hidden
      // STARTUPINFO. Admit the actual visible test window before checking pixels.
      if (process.platform === 'win32' && !window.isVisible()) window.show();
      return window.isVisible() && !window.isMinimized();
    }),
    true,
  );
  await page.reload();
  await page
    .getByRole('button', { name: '浏览面板', exact: true })
    .waitFor()
    .catch(async (error) => {
      console.error(await page.content());
      console.error(await electron!.evaluate(() => globalThis.browserTabsHostFixture.hits));
      throw error;
    });
  phase = 'browser-scenario';
  const rendererUrl = page.url();
  const changesToggle = page.getByRole('button', { name: '变更', exact: true });
  const browseToggle = page.getByRole('button', { name: '浏览面板', exact: true });
  const changesAside = page.locator('#session-changes-panel');
  const browserAside = page.locator('#session-tabs');
  await changesToggle.click();
  await changesAside.waitFor();
  assert.equal(await page.locator('#session-dock-tabs').count(), 0);
  await browseToggle.click();
  const startAddress = browserAside.getByRole('combobox', { name: '搜索或输入网址', exact: true });
  await startAddress.waitFor();
  const stacked = await startAddress.evaluate(async (input) => {
    const samples = [];
    for (let frame = 0; frame < 4; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const changes = document.getElementById('session-changes-panel')!.getBoundingClientRect();
      const browser = document.getElementById('session-tabs')!.getBoundingClientRect();
      const address = input.getBoundingClientRect();
      samples.push({
        gap: browser.top - changes.bottom,
        heightDifference: Math.abs(browser.height - changes.height),
        addressReceivesInput:
          document.elementFromPoint(
            address.left + address.width / 2,
            address.top + address.height / 2,
          ) === input,
      });
    }
    return samples;
  });
  assert.ok(
    stacked.every(
      ({ gap, heightDifference, addressReceivesInput }) =>
        gap >= 0 && gap <= 2 && heightDifference <= 1 && addressReceivesInput,
    ),
    JSON.stringify(stacked),
  );
  const firstEmptyTab = await browserAside.getByRole('tab').getAttribute('id');
  await changesToggle.click();
  await changesAside.waitFor({ state: 'hidden' });
  assert.equal(await browserAside.getByRole('tab').getAttribute('id'), firstEmptyTab);
  await startAddress.click();
  assert.equal(await startAddress.evaluate((input) => input === document.activeElement), true);
  console.log(
    'browser_changes_first_pass: first tab and address visible across split and changes close',
  );
  // Reset the fixture before the existing browser-first navigation scenarios.
  await page.reload();
  await browseToggle.waitFor();

  await page.getByRole('link', { name: 'Excalidraw', exact: true }).click();
  await page.getByRole('link', { name: 'Stirling-PDF', exact: true }).focus();
  await page.keyboard.press('Enter');
  const externalDeadline = Date.now() + 6000;
  let externalUrls = await electron.evaluate(() => globalThis.browserTabsHostFixture.externalUrls);
  while (externalUrls.length < 2 && Date.now() < externalDeadline) {
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    externalUrls = await electron.evaluate(() => globalThis.browserTabsHostFixture.externalUrls);
  }
  assert.deepEqual(externalUrls, [
    'https://github.com/excalidraw/excalidraw',
    'https://github.com/Stirling-Tools/Stirling-PDF',
  ]);
  await page.getByRole('link', { name: '跳转', exact: true }).click();
  assert.equal(
    await page
      .getByRole('heading', { name: '目标', exact: true })
      .evaluate((node) => node === document.activeElement),
    true,
  );
  assert.equal(page.url(), rendererUrl);
  assert.equal(electron.windows().length, 1);
  assert.equal(await page.getByText('链接后保留的回复。', { exact: true }).count(), 1);
  const origin = await electron.evaluate(() => globalThis.browserTabsHostFixture.origin);
  await page.evaluate((origin) => window.browserTabsFixture.setMessageLinkOrigin(origin), origin);
  const replyLink = page.getByRole('link', { name: '回复链接', exact: true });
  const promptLink = page.getByRole('link', { name: '用户链接', exact: true });
  await replyLink.waitFor();
  await browseToggle.click();
  const messageTab = browserAside.getByRole('tab');
  const messageTabId = await messageTab.getAttribute('id');
  assert.ok(messageTabId);
  await replyLink.click();
  const checkMessageTab = async (title: string, path: string) => {
    await browserAside.getByRole('tab', { name: title, exact: true }).waitFor();
    await page.waitForFunction(
      (url) => document.querySelector<HTMLInputElement>('#session-tabs input')?.value === url,
      `${origin}/${path}`,
    );
    assert.equal(await messageTab.getAttribute('id'), messageTabId);
    return electron!.evaluate(async ({ WebContentsView }, url) => {
      const { window, rootView } = globalThis.browserTabsHostFixture;
      const deadline = Date.now() + 6000;
      do {
        const views = window.contentView.children.filter(
          (view): view is InstanceType<typeof WebContentsView> =>
            view instanceof WebContentsView && view !== rootView,
        );
        if (views.some((view) => view.getVisible() && view.webContents.getURL() === url))
          return views.length;
        await new Promise((resolve) => setTimeout(resolve, 20));
      } while (Date.now() < deadline);
      throw Error('message_link_page_not_visible');
    }, `${origin}/${path}`);
  };
  assert.equal(await checkMessageTab('Page One', 'message-one'), 1);
  await browseToggle.click();
  await browserAside.waitFor({ state: 'hidden' });
  await promptLink.press('Enter');
  assert.equal(await checkMessageTab('Page Two', 'message-two'), 1);
  const slowLink = page.getByRole('link', { name: '加载缓慢的链接', exact: true });
  await slowLink.click();
  await page.waitForFunction(
    (url) => document.querySelector<HTMLInputElement>('#session-tabs input')?.value === url,
    `${origin}/slow-message-link`,
  );
  assert.equal(await messageTab.getAttribute('id'), messageTabId);
  await replyLink.click({ button: 'middle' });
  assert.equal(await checkMessageTab('Page One', 'message-one'), 1);
  assert.equal(await browserAside.getByRole('tab').count(), 1);
  assert.deepEqual(
    await electron.evaluate(() => globalThis.browserTabsHostFixture.externalUrls),
    externalUrls,
  );
  assert.equal(await electron.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length), 1);
  console.log(
    'browser_message_links_pass: single tab across mouse, keyboard, collapse and loading',
  );
  await browserAside.getByRole('button', { name: '关闭标签页：Page One', exact: true }).click();
  await browserAside.waitFor({ state: 'hidden' });
  await page.reload();
  await browseToggle.waitFor();
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  const rail = page.getByRole('complementary', { name: '浏览面板', exact: true });
  await rail.getByRole('tab').waitFor();
  assert.equal(await page.getByRole('button', { name: '文件变更', exact: true }).count(), 0);
  assert.equal(await rail.getByRole('tab').count(), 1);
  const tools = page.locator('.session-header');
  const changes = tools.getByRole('button', { name: '变更', exact: true });
  const trajectory = tools.getByRole('button', { name: '执行轨迹', exact: true });
  await changes.waitFor();
  await trajectory.waitFor();
  assert.equal(await rail.getByRole('button', { name: '变更', exact: true }).count(), 0);
  // The ordinary rail opens at its 300px minimum, where history buttons are
  // intentionally hidden. After opening, widen it using its keyboard handle.
  await page.waitForFunction(
    () => document.getElementById('content-layout')?.dataset.animateWidth !== 'true',
  );
  let railWidth = await rail.evaluate((node) => node.getBoundingClientRect().width);
  for (let presses = 0; railWidth < 380 && presses < 4; presses++) {
    await page.locator('#details-resize').press('ArrowLeft');
    await page.waitForFunction(
      (previous) => document.getElementById('details')!.getBoundingClientRect().width > previous,
      railWidth,
    );
    railWidth = await rail.evaluate((node) => node.getBoundingClientRect().width);
  }
  assert.ok(
    railWidth >= 380 && railWidth <= 640,
    `browser_fixture_history_rail_width:${railWidth}`,
  );
  assert.equal(await rail.getByRole('button', { name: '后退', exact: true }).count(), 0);
  const address = () => rail.getByRole('combobox', { name: '搜索或输入网址', exact: true });
  const blankLayout = await address().evaluate((input) => {
    const pane = input.closest('[data-new-tab]')!.getBoundingClientRect();
    const address = input.getBoundingClientRect();
    return {
      offset: address.top - pane.top,
      width: address.width,
      paneWidth: pane.width,
      radius: Number.parseFloat(getComputedStyle(input).borderTopLeftRadius),
      icon: !!input.previousElementSibling?.matches('.native-browser-new-tab-search-icon'),
    };
  });
  assert.ok(blankLayout.offset >= 20, 'new_tab_address_stays_in_content');
  assert.ok(blankLayout.width >= blankLayout.paneWidth - 48, 'new_tab_address_fills_rail');
  assert.ok(blankLayout.radius >= 24 && blankLayout.icon, 'new_tab_address_has_search_field_style');
  await address().fill(`${origin}/one`);
  await address().press('Enter');
  await rail.getByRole('tab', { name: 'Page One', exact: true }).waitFor();
  await rail.getByRole('button', { name: '后退', exact: true }).waitFor();
  const firstTabId = await rail
    .getByRole('tab', { name: 'Page One', exact: true })
    .getAttribute('id');
  assert.ok(firstTabId, 'original_browser_tab_identity_missing');
  const firstTab = rail.locator(`[id=${JSON.stringify(firstTabId)}]`);
  const inspect = () =>
    electron!.evaluate(({ WebContentsView }) => {
      const { window: owner, rootView } = globalThis.browserTabsHostFixture;
      if (rootView.webContents !== owner.webContents) throw Error('fixture_root_owner_changed');
      return owner.contentView.children
        .filter(
          (view): view is InstanceType<typeof WebContentsView> =>
            view instanceof WebContentsView && view !== rootView,
        )
        .map((view) => ({
          id: view.webContents.id,
          url: view.webContents.getURL(),
          bounds: view.getBounds(),
          visible: view.getVisible(),
        }));
    });
  const geometryDeadline = Date.now() + 6000;
  let first = (await inspect())[0]!;
  while (
    (!first ||
      first.url !== `${origin}/one` ||
      !first.visible ||
      first.bounds.width <= 100 ||
      first.bounds.height <= 100) &&
    Date.now() < geometryDeadline
  ) {
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    first = (await inspect())[0]!;
  }
  assert.equal(first.visible, true);
  assert.equal(first.url, `${origin}/one`);
  assert.equal((await inspect()).length, 1);
  assert.ok(first.bounds.width > 100 && first.bounds.height > 100);
  // Do not yield while resizing the group. RRP's ResizeObserver hasn't
  // converted its old percentages yet, which is the transient painted state
  // that displaced the right border on Windows with a real page open.
  phase = 'stable-pixel-split-before-observer';
  const firstLayout = await page.locator('#content-layout').evaluate((group) => {
    const dock = group.querySelector('#details')!;
    const main = group.querySelector('#content')!;
    const original = group.style.cssText;
    const snapshot = () => ({
      dock: dock.getBoundingClientRect().width,
      main: main.getBoundingClientRect().width,
      group: group.getBoundingClientRect().width,
    });
    const prior = snapshot();
    try {
      // Bypass the parent flex box's shrinking so this changes the measured group.
      group.style.flex = 'none';
      group.style.width = `${prior.group + 160}px`;
      return { prior, immediate: snapshot() };
    } finally {
      group.style.cssText = original;
    }
  });
  const { prior, immediate } = firstLayout;
  assert.ok(prior.dock >= 319, 'loaded_dock_open_for_pixel_split');
  assert.ok(immediate.group - prior.group > 100, 'pixel_split_resize_was_applied');
  assert.ok(Math.abs(immediate.dock - prior.dock) < 0.1, 'dock_width_stable_before_observer');
  assert.ok(
    Math.abs(immediate.main - prior.main - (immediate.group - prior.group)) < 0.1,
    'main_column_absorbs_window_width',
  );
  phase = 'native-address-focus';
  const toolbar = rail.locator('.native-browser-toolbar');
  const toolbarBounds = await toolbar.boundingBox();
  const nativeAddressList = process.platform === 'win32' || process.platform === 'darwin';
  // A CDP click can focus the DOM field while the native window is inactive.
  // The platform picker requires both the window and its Root view to own focus.
  if (nativeAddressList)
    await electron.evaluate(async ({ app }) => {
      const { window, rootView } = globalThis.browserTabsHostFixture;
      if (process.platform === 'darwin' && !window.isFocused()) app.focus({ steal: true });
      window.focus();
      rootView.webContents.focus();
      const deadline = Date.now() + 2000;
      while (!window.isFocused() || !rootView.webContents.isFocused()) {
        if (Date.now() >= deadline) throw Error('browser_fixture_native_focus_missing');
        await new Promise((resolve) => setTimeout(resolve, 16));
      }
    });
  phase = 'native-address-suggestions';
  const recent = await page.evaluate(async () =>
    (await window.kiteNative?.browserHistory?.())?.slice(0, 6),
  );
  assert.equal(recent?.[0], `${origin}/one`);
  await address().blur();
  await address().click();
  const expectSuggestions = async (count: number, active = -1) => {
    if (!nativeAddressList) return;
    assert.deepEqual(
      await electron!.evaluate(
        async (_api, expected) => {
          const snapshot = globalThis.browserTabsHostFixture.suggestions;
          for (let i = 0; i < 100; i++) {
            if (snapshot.count === expected.count && snapshot.active === expected.active) break;
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          return snapshot;
        },
        { count, active },
      ),
      { count, active },
    );
    assert.equal(await address().evaluate((input) => input.hasAttribute('list')), false);
  };
  if (nativeAddressList) {
    await expectSuggestions(recent!.length);
    assert.equal(await rail.getByRole('option').first().textContent(), `${origin}/one`);
    assert.equal(await address().evaluate((input) => input === document.activeElement), true);
  } else {
    await page.waitForFunction((value) => {
      const field = document.querySelector<HTMLInputElement>(
        '#session-tabs .native-browser-address',
      );
      return field === document.activeElement && field?.list?.options[0]?.value === value;
    }, `${origin}/one`);
  }
  assert.deepEqual(await toolbar.boundingBox(), toolbarBounds);
  assert.deepEqual((await inspect())[0]?.bounds, first.bounds);
  // Send real key events to Root, also exercising Chromium's fallback picker.
  const nativeKey = async (key: string) => {
    await electron!.evaluate((_api, keyCode) => {
      const root = globalThis.browserTabsHostFixture.rootView.webContents;
      root.sendInputEvent({ type: 'keyDown', keyCode });
      root.sendInputEvent({ type: 'keyUp', keyCode });
    }, key);
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
  };
  await nativeKey('Down');
  await expectSuggestions(recent!.length, 0);
  await nativeKey('Escape');
  await expectSuggestions(0);
  assert.equal(await address().evaluate((node) => node === document.activeElement), true);
  assert.equal(await rail.isVisible(), true);
  assert.equal(await address().inputValue(), `${origin}/one`);
  const beforePick = await electron.evaluate(() => globalThis.browserTabsHostFixture.hits['/one']!);
  await address().fill('/one');
  if (nativeAddressList) {
    await expectSuggestions(1);
    assert.equal(await address().inputValue(), '/one');
  } else {
    await page.waitForFunction(() => {
      const field = document.querySelector<HTMLInputElement>(
        '#session-tabs .native-browser-address',
      );
      return field?.value === '/one' && field.list?.options.length === 1;
    });
  }
  assert.deepEqual((await inspect())[0]?.bounds, first.bounds);
  await nativeKey('Down');
  await expectSuggestions(1, 0);
  await nativeKey('Enter');
  await expectSuggestions(0);
  await page.waitForFunction(
    (url) =>
      document.querySelector<HTMLInputElement>('#session-tabs .native-browser-address')?.value ===
      url,
    `${origin}/one`,
  );
  assert.equal(
    await electron.evaluate(async (_api, before) => {
      const { hits } = globalThis.browserTabsHostFixture;
      for (let i = 0; i < 100 && hits['/one'] === before; i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      return hits['/one'];
    }, beforePick),
    beforePick + 1,
  );
  assert.deepEqual(await toolbar.boundingBox(), toolbarBounds);
  await address().blur();
  phase = 'browser-scenario';
  if (process.platform === 'win32') {
    await page.locator('.native-browser-viewport[data-native-browser-frame="true"]').waitFor();
    const decorations = await electron.evaluate(() =>
      globalThis.browserTabsHostFixture.window.contentView.children
        .filter((view) => !('webContents' in view))
        .map((view) => ({ visible: view.getVisible(), bounds: view.getBounds() })),
    );
    assert.equal(decorations.length, 1);
    assert.equal(decorations[0]!.visible, true);
    assert.ok(decorations[0]!.bounds.x >= first.bounds.x - 4);
    assert.ok(decorations[0]!.bounds.x < first.bounds.x);
  }
  const isolation = await electron.evaluate(async ({ webContents }, id) => {
    const owner = globalThis.browserTabsHostFixture.window;
    const contents = webContents.fromId(id);
    if (!contents || contents === owner.webContents) throw Error('fixture_exact_page_missing');
    const view = owner.contentView.children.find(
      (view) => 'webContents' in view && view.webContents === contents,
    ) as typeof globalThis.browserTabsHostFixture.rootView | undefined;
    if (!view) throw Error('fixture_exact_page_view_missing');
    await owner.webContents.session.cookies.set({
      url: globalThis.browserTabsHostFixture.origin,
      name: 'app_only',
      value: 'private',
    });
    const preferences = (
      view.webContents as typeof view.webContents & {
        getLastWebPreferences(): Electron.WebPreferences;
      }
    ).getLastWebPreferences();
    view.webContents.openDevTools();
    return {
      preferences,
      devToolsOpened: view.webContents.isDevToolsOpened(),
      sameSession: view.webContents.session === owner.webContents.session,
      persistent: view.webContents.session.isPersistent(),
      globals: await view.webContents.executeJavaScript(
        '[typeof window.kiteNative, typeof require, typeof process]',
      ),
      cookies: await view.webContents.executeJavaScript('document.cookie'),
    };
  }, first.id);
  assert.equal(isolation.preferences.sandbox, true);
  assert.equal(isolation.preferences.contextIsolation, true);
  assert.equal(isolation.preferences.nodeIntegration, false);
  assert.equal(isolation.preferences.webviewTag, false);
  assert.equal(isolation.devToolsOpened, false);
  assert.ok(!isolation.preferences.preload);
  assert.equal(isolation.sameSession, false);
  assert.equal(isolation.persistent, false);
  assert.deepEqual(isolation.globals, ['undefined', 'undefined', 'undefined']);
  assert.ok(!isolation.cookies.includes('app_only'));

  // A genuinely pending engine document must outlive the former application
  // deadline and display its exact page when the server finally completes it.
  await rail.getByRole('button', { name: '新建标签页', exact: true }).click();
  await address().fill(`${origin}/slow-document`);
  await address().press('Enter');
  await rail.getByRole('tab', { name: 'Slow document', exact: true }).waitFor();
  const slowTabId = await rail
    .getByRole('tab', { name: 'Slow document', exact: true })
    .getAttribute('id');
  assert.ok(slowTabId, 'slow_browser_tab_identity_missing');
  const slowTab = rail.locator(`[id=${JSON.stringify(slowTabId)}]`);
  await electron.evaluate(async () => {
    while (!globalThis.browserTabsHostFixture.hits['/pending-script'])
      await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const slow = (await inspect()).find((v) => v.id !== first.id)!;
  await new Promise((resolve) => setTimeout(resolve, 12100));
  assert.equal(await rail.getByRole('status', { name: '网页加载中', exact: true }).count(), 1);
  assert.equal(await rail.getByRole('alert').count(), 0);
  assert.equal(await rail.getByText('网页显示尚未确认，请刷新或重新输入地址。').count(), 0);
  assert.equal((await inspect()).find((v) => v.id === slow.id)!.visible, false);
  // A delayed application layout must retire the paint, not fail the engine's
  // healthy document. Only the real Root bounds notification resumes display.
  const rootBounds = await electron.evaluate(() => {
    const root = globalThis.browserTabsHostFixture.rootView;
    const bounds = root.getBounds();
    root.setBounds({ ...bounds, width: bounds.width - 1 });
    return bounds;
  });
  await electron.evaluate(() => globalThis.browserTabsHostFixture.releaseSlowDocuments());
  await electron.evaluate(
    async ({ webContents }, id) =>
      webContents
        .fromId(id)!
        .executeJavaScript(
          'new Promise(resolve => document.readyState === "complete" ? resolve(true) : addEventListener("load", () => resolve(true), {once:true}))',
        ),
    slow.id,
  );
  assert.equal(await rail.getByRole('status', { name: '网页加载中', exact: true }).count(), 1);
  assert.equal(await rail.getByRole('alert').count(), 0);
  await electron.evaluate((_, bounds) => {
    globalThis.browserTabsHostFixture.rootView.setBounds(bounds);
  }, rootBounds);
  await page.locator('.native-browser-start:visible').waitFor({ state: 'hidden' });
  assert.equal((await inspect()).find((v) => v.id === slow.id)!.visible, true);
  assert.equal(
    await electron.evaluate(
      async ({ webContents }, id) =>
        webContents.fromId(id)!.executeJavaScript('document.body.innerText'),
      slow.id,
    ),
    'Slow document',
  );
  // Explicitly stopping a second blocked document must not synthesize a
  // display failure; its committed DOM may finish without another dom-ready.
  await address().fill(`${origin}/slow-document`);
  await address().press('Enter');
  await electron.evaluate(async () => {
    while ((globalThis.browserTabsHostFixture.hits['/pending-script'] ?? 0) < 2)
      await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await rail.getByRole('button', { name: '停止加载', exact: true }).click();
  await page.locator('.native-browser-start:visible').waitFor({ state: 'hidden' });
  assert.equal(await rail.getByRole('alert').count(), 0);
  assert.equal((await inspect()).find((v) => v.id === slow.id)!.visible, true);
  assert.equal(
    await electron.evaluate(() => globalThis.browserTabsHostFixture.hits['/slow-document']),
    2,
  );
  await address().fill(`${origin}/slow-response`);
  await address().press('Enter');
  await electron.evaluate(async () => {
    while (!globalThis.browserTabsHostFixture.hits['/slow-response'])
      await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await rail.getByRole('button', { name: '停止加载', exact: true }).click();
  await rail.getByRole('status').filter({ hasText: '已停止加载' }).waitFor();
  assert.equal(await rail.getByRole('alert').count(), 0);
  await address().fill(`${origin}/one`);
  await address().press('Enter');
  await slowTab.filter({ hasText: 'Page One' }).waitFor();
  assert.equal(await rail.getByRole('tab', { name: 'Page One', exact: true }).count(), 2);
  assert.equal(await slowTab.getAttribute('aria-selected'), 'true');
  assert.equal(await firstTab.getAttribute('aria-selected'), 'false');
  await page.locator('.native-browser-start:visible').waitFor({ state: 'hidden' });
  await slowTab
    .locator('..')
    .getByRole('button', { name: '关闭标签页：Page One', exact: true })
    .click();
  await slowTab.waitFor({ state: 'detached' });
  await firstTab.waitFor();
  assert.equal(
    (await inspect()).some((view) => view.id === slow.id),
    false,
  );
  assert.equal((await inspect()).find((view) => view.id === first.id)?.visible, true);

  // The browser error page keeps the native failed document and history;
  // website-supplied HTTP errors remain ordinary website content.
  await rail.getByRole('button', { name: '\u65B0\u5EFA\u6807\u7B7E\u9875', exact: true }).click();
  await address().fill(`${origin}/one`);
  await address().press('Enter');
  await page.waitForFunction(
    () => document.querySelector('[role="tab"][data-state="active"]')?.textContent === 'Page One',
  );
  await address().fill(`${origin}/engine-failure`);
  await address().press('Enter');
  await rail
    .getByRole('heading', { name: '\u65E0\u6CD5\u8BBF\u95EE\u6B64\u7AD9\u70B9', exact: true })
    .waitFor();
  const failedPage = (await inspect()).find(
    (v) => v.id !== first.id && v.url === `${origin}/engine-failure`,
  );
  assert.ok(failedPage, 'native_failed_document_missing');
  assert.equal(failedPage.visible, false);
  const engineError = await electron.evaluate(
    async ({ webContents }, id) =>
      webContents
        .fromId(id)!
        .executeJavaScript('({href:location.href,text:document.body.innerText})'),
    failedPage.id,
  );
  assert.equal(engineError.href, 'chrome-error://chromewebdata/');
  assert.equal(engineError.text, '');
  assert.equal(await rail.getByRole('alert').count(), 1);
  assert.equal(await rail.getByText('ERR_EMPTY_RESPONSE', { exact: true }).count(), 1);
  assert.equal(await address().inputValue(), `${origin}/engine-failure`);
  await rail.getByRole('button', { name: '\u540E\u9000', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('[role="tab"][data-state="active"]')?.textContent === 'Page One',
  );
  await address().fill(`${origin}/site-404`);
  await address().press('Enter');
  await rail.getByRole('tab', { name: 'Site supplied 404', exact: true }).waitFor();
  assert.equal(await rail.getByRole('alert').count(), 0);
  assert.equal(
    await electron.evaluate(
      async ({ webContents }, id) =>
        webContents.fromId(id)!.executeJavaScript('document.body.innerText'),
      failedPage.id,
    ),
    'Site supplied 404',
  );
  await address().fill(`${origin}/engine-failure`);
  await address().press('Enter');
  await rail
    .getByRole('heading', { name: '\u65E0\u6CD5\u8BBF\u95EE\u6B64\u7AD9\u70B9', exact: true })
    .waitFor();
  await electron.evaluate(() => {
    globalThis.browserTabsHostFixture.recoverEnginePage = true;
  });
  await rail.getByRole('button', { name: '\u91CD\u65B0\u52A0\u8F7D', exact: true }).click();
  await rail.getByRole('tab', { name: 'Recovered engine page', exact: true }).waitFor();
  assert.equal(
    (await inspect()).find((v) => v.id === failedPage.id)?.url,
    `${origin}/engine-failure`,
  );
  await rail
    .getByRole('button', {
      name: '\u5173\u95ED\u6807\u7B7E\u9875\uFF1ARecovered engine page',
      exact: true,
    })
    .click();
  await rail.getByRole('tab', { name: 'Page One', exact: true }).waitFor();
  assert.equal((await inspect()).find((v) => v.id === first.id)?.visible, true);
  const clickGuest = (selector: string) =>
    electron!.evaluate(
      async ({ webContents }, input) => {
        await webContents
          .fromId(input.id)!
          .executeJavaScript(
            `document.querySelector(${JSON.stringify(input.selector)}).click()`,
            true,
          );
      },
      { id: first.id, selector },
    );
  phase = 'native-tab-favicons';
  const expectTabIcon = (red: number) =>
    page.waitForFunction(
      (value) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          '[role="tab"][data-state="active"] .session-tab-site-icon canvas',
        );
        return canvas?.getContext('2d')?.getImageData(8, 8, 1, 1).data[0] === value;
      },
      red,
      { timeout: 4000 },
    );
  await expectTabIcon(0x22);
  await clickGuest('#next');
  await rail.getByRole('tab', { name: 'Page Two', exact: true }).waitFor();
  await expectTabIcon(0xcc);
  await rail.getByRole('button', { name: '后退', exact: true }).click();
  await rail.getByRole('tab', { name: 'Page One', exact: true }).waitFor();
  await expectTabIcon(0x22);
  await rail.getByRole('button', { name: '前进', exact: true }).click();
  await rail.getByRole('tab', { name: 'Page Two', exact: true }).waitFor();
  await expectTabIcon(0xcc);
  phase = 'native-history-reload';
  const beforeReload = await electron.evaluate(
    () => globalThis.browserTabsHostFixture.hits['/two']!,
  );
  await rail.getByRole('button', { name: '刷新网页', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('[role="tab"][data-state="active"]')?.textContent === 'Page Two',
  );
  await electron.evaluate(async () => {
    for (let i = 0; i < 100 && globalThis.browserTabsHostFixture.hits['/two']! < 2; i++)
      await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(
    (await electron.evaluate(() => globalThis.browserTabsHostFixture.hits['/two']!)) > beforeReload,
  );
  await rail.getByRole('button', { name: '新建标签页', exact: true }).click();
  await rail.getByRole('tab', { name: 'Page Two', exact: true }).click();
  const verifySplit = async (expectedOrder: readonly string[]) => {
    const rects = await page
      .locator('#details .session-dock-panels .right-sidebar:visible')
      .evaluateAll((panels) =>
        panels.map((panel) => {
          const { top, bottom, left, width, height } = panel.getBoundingClientRect();
          return { id: panel.id, top, bottom, left, width, height };
        }),
      );
    assert.deepEqual(
      rects.map((rect) => rect.id),
      expectedOrder,
    );
    for (const [index, rect] of rects.entries()) {
      assert.ok(rect.height > 0);
      assert.equal(rect.left, rects[0]!.left);
      assert.equal(rect.width, rects[0]!.width);
      if (index > 0) {
        const gap = rect.top - rects[index - 1]!.bottom;
        assert.ok(gap >= -1 && gap <= 2, JSON.stringify(rects));
      }
    }
    const viewport = await rail
      .locator('.session-tab-content[data-state="active"] .native-browser-viewport')
      .boundingBox();
    assert.ok(viewport && viewport.height > 0);
    const deadline = Date.now() + 6000;
    let browser = (await inspect()).find((view) => view.id === first.id);
    const matchesViewport = () =>
      browser?.visible &&
      Math.abs(browser.bounds.y - viewport.y) <= 2 &&
      Math.abs(browser.bounds.height - viewport.height) <= 2;
    while (!matchesViewport() && Date.now() < deadline) {
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      );
      browser = (await inspect()).find((view) => view.id === first.id);
    }
    assert.ok(matchesViewport(), JSON.stringify({ browser, viewport, rects }));
    assert.equal(browser?.url, `${origin}/two`);
    return rects;
  };
  const verifyEvenSplit = async (order: readonly string[]) => {
    // The dock registers its new pane constraints before balancing on the next frame.
    // Capture the split and native viewport together after that layout commit.
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    const panels = await verifySplit(order);
    const heights = panels.map(({ height }) => height);
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 1, JSON.stringify(panels));
    return panels;
  };
  await verifySplit(['session-tabs']);
  await changes.click();
  const changesPanel = page.getByRole('region', { name: '变更内容' });
  await changesPanel.waitFor();
  const upperAndLower = ['session-tabs', 'session-changes-panel'];
  const beforeResize = await verifyEvenSplit(upperAndLower);
  const heightDivider = page.getByRole('separator', { name: '调整变更面板高度' });
  assert.equal(await heightDivider.getAttribute('aria-orientation'), 'horizontal');
  const dividerLine = () =>
    heightDivider.evaluate((divider) => {
      const line = getComputedStyle(divider, '::before');
      return { color: line.backgroundColor, height: line.height };
    });
  const idleLine = await dividerLine();
  assert.equal(idleLine.height, '2px');
  await heightDivider.focus();
  await page.keyboard.press('ArrowDown');
  const afterKeyboard = await verifySplit(upperAndLower);
  assert.ok(afterKeyboard[0]!.height > beforeResize[0]!.height);
  assert.ok(afterKeyboard[1]!.height < beforeResize[1]!.height);
  const line = await heightDivider.boundingBox();
  assert.ok(line);
  await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2);
  assert.notEqual((await dividerLine()).color, idleLine.color);
  await page.mouse.down();
  try {
    await page.mouse.move(line.x + line.width / 2, line.y - 40, { steps: 4 });
    const duringDrag = await verifySplit(upperAndLower);
    assert.ok(duringDrag[0]!.height < afterKeyboard[0]!.height - 20);
    assert.ok(duringDrag[1]!.height > afterKeyboard[1]!.height + 20);
  } finally {
    await page.mouse.up();
  }
  const afterDrag = await verifySplit(upperAndLower);
  assert.ok(afterDrag[0]!.height < afterKeyboard[0]!.height - 20);
  await rail.getByRole('tab', { name: '新标签页', exact: true }).click();
  await rail.getByRole('tab', { name: 'Page Two', exact: true }).click();
  const afterTabSwitch = await verifySplit(upperAndLower);
  assert.deepEqual(
    afterTabSwitch.map((panel) => panel.height),
    afterDrag.map((panel) => panel.height),
  );
  await trajectory.click();
  const trajectoryPanel = page.getByRole('region', { name: '执行轨迹', exact: true });
  await trajectoryPanel.waitFor();
  await verifyEvenSplit(['session-tabs', 'session-changes-panel', 'session-trajectory-panel']);
  const headings = await page.locator('.session-dock-heading:visible').evaluateAll((headers) =>
    headers.map((header) => {
      const { height, right } = header.getBoundingClientRect();
      const title = header.querySelector('h2');
      const first = title ?? header.querySelector('[role="tablist"]')!;
      const close = header.querySelector('button.right-sidebar-close')!;
      const divider = close.previousElementSibling?.matches('.session-dock-action-divider')
        ? close.previousElementSibling.getBoundingClientRect().height
        : 0;
      return {
        label: title?.textContent ?? null,
        titleLeft: first.getBoundingClientRect().left,
        background: getComputedStyle(header).backgroundColor,
        height,
        closeInset: right - close.getBoundingClientRect().right,
        divider,
      };
    }),
  );
  assert.deepEqual(
    headings.map(({ label }) => label),
    [null, '变更', '执行轨迹'],
  );
  assert.deepEqual(
    headings.map(({ divider }) => divider),
    [18, 0, 18],
  );
  const expectedHeadingHeight = process.platform === 'darwin' ? 48 : 42;
  for (const { label, titleLeft, background, height, closeInset } of headings) {
    if (label) assert.ok(Math.abs(titleLeft - headings[1]!.titleLeft) < 0.1);
    assert.equal(background, 'rgba(0, 0, 0, 0)');
    assert.equal(
      height,
      expectedHeadingHeight,
      `dock heading height for ${label} on ${process.platform}`,
    );
    assert.ok(Math.abs(closeInset - 8) < 0.1);
  }
  assert.deepEqual(await page.evaluate(() => window.browserTabsFixture.readers()), {
    mounted: 1,
    closed: 0,
  });
  await rail.getByRole('button', { name: '关闭浏览面板', exact: true }).click();
  await rail.waitFor({ state: 'hidden' });
  assert.equal(await changesPanel.isVisible(), true);
  assert.equal(await trajectoryPanel.isVisible(), true);
  await tools.getByRole('button', { name: '浏览面板', exact: true }).click();
  await rail.getByRole('tab', { name: 'Page Two', exact: true }).waitFor();
  await verifyEvenSplit(['session-changes-panel', 'session-trajectory-panel', 'session-tabs']);
  await changes.click();
  await changesPanel.waitFor({ state: 'hidden' });
  await verifyEvenSplit(['session-trajectory-panel', 'session-tabs']);
  await trajectoryPanel.getByRole('button', { name: '关闭执行轨迹', exact: true }).click();
  await trajectoryPanel.waitFor({ state: 'hidden' });
  await page.locator('#session-trajectory-panel[hidden]').waitFor({ state: 'attached' });
  await verifySplit(['session-tabs']);
  await page.waitForFunction(() => {
    const readers = window.browserTabsFixture.readers();
    return readers.mounted === readers.closed;
  });
  const inactiveReaders = await page.evaluate(() => window.browserTabsFixture.readers());
  console.log(
    'browser_vertical_dock_pass: equal defaults, retained manual heights, mouse and keyboard resize, independent close, exact page retained',
  );
  const retainedRail = page.getByRole('complementary', {
    name: '浏览面板',
    exact: true,
    includeHidden: true,
  });
  const retainedTabs = await retainedRail
    .getByRole('tab', { includeHidden: true })
    .allTextContents();
  assert.deepEqual(retainedTabs, ['Page Two', '新标签页']);
  const priorVisibleDockWidth = await page
    .locator('#details')
    .evaluate((node) => node.getBoundingClientRect().width);
  for (const width of [520, 1280]) {
    await electron.evaluate(
      (_api, width) => globalThis.browserTabsHostFixture.window.setContentSize(width, 800),
      width,
    );
    if (width === 520) {
      await page.waitForFunction(
        () => document.getElementById('details')?.getBoundingClientRect().width === 0,
      );
      await rail.getByRole('tab', { name: 'Page Two', exact: true }).waitFor({ state: 'hidden' });
    } else {
      await rail.getByRole('tab', { name: 'Page Two', exact: true }).waitFor();
      await page.waitForFunction(
        (width) =>
          Math.abs(document.querySelector('#details')!.getBoundingClientRect().width - width) < 0.5,
        priorVisibleDockWidth,
      );
    }
    const deadline = Date.now() + 6000;
    let view = (await inspect())[0]!;
    while (
      (width === 520
        ? view.visible
        : !view.visible || view.bounds.width <= 100 || view.bounds.height <= 100) &&
      Date.now() < deadline
    ) {
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      );
      view = (await inspect())[0]!;
    }
    assert.equal(view.id, first.id);
    assert.equal(view.url, `${origin}/two`);
    assert.equal(
      view.visible,
      width !== 520,
      JSON.stringify({
        view,
        width,
        dock: await page
          .locator(
            '#details, [data-session-dock], [id="session-dock-tabs"], .native-browser-viewport',
          )
          .evaluateAll((nodes) =>
            nodes.map((node) => ({
              id: node.id,
              className: node.className,
              style: node.getAttribute('style'),
              bounds: node.getBoundingClientRect().toJSON(),
              hidden: node.closest('[hidden]') !== null,
            })),
          ),
      }),
    );
    if (width !== 520) assert.ok(view.bounds.width > 100 && view.bounds.height > 100);
    assert.equal(
      await page
        .getByRole('button', { name: '浏览面板', exact: true })
        .getAttribute('aria-expanded'),
      String(width !== 520),
    );
    assert.deepEqual(
      await retainedRail.getByRole('tab', { includeHidden: true }).allTextContents(),
      retainedTabs,
    );
    assert.deepEqual(
      await page.evaluate(() => window.browserTabsFixture.readers()),
      inactiveReaders,
    );
  }
  // Preserve the exact native document when the UI changes its Root-local
  // owner. The returning inventory supplies its original tab ID, not a URL guess.
  await page.waitForFunction(() => {
    const details = document.getElementById('details');
    return (
      !!details &&
      !details
        .parentElement!.getAnimations({ subtree: true })
        .some(
          (animation) =>
            animation instanceof CSSTransition &&
            ['width', 'flex-grow', 'flex-basis'].includes(animation.transitionProperty) &&
            animation.playState === 'running',
        )
    );
  });
  await page.locator('.native-browser-start:visible').waitFor({ state: 'hidden' });
  const retainedInventory = await page.evaluate(async () => {
    const draft = window.browserTabsFixture.draft();
    return window.kiteNative!.restoreBrowserDraft!(draft);
  });
  assert.equal(retainedInventory.pages.length, 1);
  const retainedPage = retainedInventory.pages[0]!;
  assert.ok(retainedPage.pageToken);
  const readRetainedDocument = () =>
    electron!.evaluate(async ({ webContents }) => {
      const retained = globalThis.browserTabsHostFixture.retained!;
      const contents = retained.contents;
      return {
        id: contents.id,
        exactContents: webContents.fromId(contents.id) === contents,
        exactFrame: contents.mainFrame === retained.frame,
        visible: retained.view.getVisible(),
        bounds: retained.view.getBounds(),
        viewport: await contents.executeJavaScript(
          `({width:innerWidth,height:innerHeight,documentHeight:document.documentElement.scrollHeight,readingOffset:document.querySelector('#reading').offsetTop})`,
        ),
        document: await contents.executeJavaScript(
          `({timeOrigin:performance.timeOrigin,value:document.querySelector('#retained').value,scrollY,readingTop:document.querySelector('#reading').getBoundingClientRect().top})`,
        ),
      };
    });
  await electron.evaluate(async ({ webContents }, id) => {
    const fixture = globalThis.browserTabsHostFixture;
    const contents = webContents.fromId(id)!;
    const view = fixture.window.contentView.children.find(
      (view) => 'webContents' in view && view.webContents === contents,
    ) as NonNullable<typeof fixture.retained>['view'];
    if (!view) throw Error('fixture_exact_retained_view_missing');
    fixture.retained = { contents, view, frame: contents.mainFrame };
    await contents.executeJavaScript(
      `new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
        document.querySelector('#retained').value='keep this exact form';scrollTo(0,420);
        requestAnimationFrame(resolve);
      })))`,
    );
  }, first.id);
  const beforeScope = await readRetainedDocument();
  assert.equal(beforeScope.exactContents, true);
  assert.equal(beforeScope.exactFrame, true);
  assert.equal(beforeScope.document.value, 'keep this exact form');
  assert.equal(beforeScope.document.scrollY, 420);
  const beforeScopeHits = await electron.evaluate(
    () => globalThis.browserTabsHostFixture.hits['/two'],
  );
  await page.evaluate(() => window.browserTabsFixture.setScope('session-b'));
  await electron.evaluate(async () => {
    const retained = globalThis.browserTabsHostFixture.retained!;
    for (let i = 0; i < 100 && retained.view.getVisible(); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const hiddenScope = await readRetainedDocument();
  assert.equal(hiddenScope.id, first.id);
  assert.equal(hiddenScope.exactContents, true);
  assert.equal(hiddenScope.exactFrame, true);
  assert.equal(hiddenScope.visible, false);
  assert.deepEqual(hiddenScope.document, beforeScope.document);
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  await rail.getByRole('tab', { name: '新标签页', exact: true }).waitFor();
  assert.equal(await rail.getByRole('tab').count(), 1);
  assert.equal((await inspect()).length, 1);
  const otherOwnerDenied = await page.evaluate(async (id) => {
    try {
      await window.kiteNative!.browserRequest!({
        action: 'state',
        id,
        draft: window.browserTabsFixture.draft(),
      });
      return false;
    } catch {
      return true;
    }
  }, retainedPage.id);
  assert.equal(otherOwnerDenied, true);
  await page.evaluate(() => window.browserTabsFixture.setScope('session-a'));
  await rail.getByRole('tab', { name: 'Page Two', exact: true }).waitFor();
  await electron.evaluate(async () => {
    const retained = globalThis.browserTabsHostFixture.retained!;
    for (let i = 0; i < 100 && !retained.view.getVisible(); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
  });
  const restoredScope = await readRetainedDocument();
  assert.equal(restoredScope.id, first.id);
  assert.equal(restoredScope.exactContents, true);
  assert.equal(restoredScope.exactFrame, true);
  assert.equal(restoredScope.visible, true);
  const {
    scrollY: originalScrollY,
    readingTop: originalTop,
    ...originalReading
  } = beforeScope.document;
  const {
    scrollY: restoredScrollY,
    readingTop: restoredTop,
    ...restoredReading
  } = restoredScope.document;
  assert.deepEqual(restoredReading, originalReading);
  assert.ok(Math.abs(restoredTop - originalTop) <= 1, 'visible reading anchor moved');
  const sameViewport =
    restoredScope.viewport.width === beforeScope.viewport.width &&
    restoredScope.viewport.height === beforeScope.viewport.height;
  if (sameViewport) assert.equal(restoredScrollY, originalScrollY);
  else {
    // A different native viewport reflows this document. Preserve the exact
    // visible reading anchor and verify the browser's compensating scroll.
    assert.notDeepEqual(
      [restoredScope.bounds.width, restoredScope.bounds.height],
      [beforeScope.bounds.width, beforeScope.bounds.height],
    );
    assert.ok(Number.isFinite(restoredScrollY) && restoredScrollY >= 0);
    assert.ok(
      restoredScrollY <= restoredScope.viewport.documentHeight - restoredScope.viewport.height,
    );
    const reflow = restoredScope.viewport.readingOffset - beforeScope.viewport.readingOffset;
    assert.ok(Math.abs(restoredScrollY - originalScrollY - reflow) <= 1);
  }
  console.log(
    'browser_reading_restore',
    JSON.stringify({
      before: { bounds: beforeScope.bounds, ...beforeScope.document },
      restored: { bounds: restoredScope.bounds, ...restoredScope.document },
    }),
  );
  phase = 'restored-draft-inventory';
  const restoredInventory = await page.evaluate(() =>
    window.kiteNative!.restoreBrowserDraft!(window.browserTabsFixture.draft()),
  );
  assert.deepEqual(
    restoredInventory.pages.map(({ id }) => id),
    [retainedPage.id],
  );
  assert.equal(restoredInventory.pages[0]!.pageToken, retainedPage.pageToken);
  assert.equal(
    await electron.evaluate(() => globalThis.browserTabsHostFixture.hits['/two']),
    beforeScopeHits,
  );
  phase = 'hide-restored-browser';
  await rail.getByRole('button', { name: '关闭浏览面板', exact: true }).click();
  await rail.waitFor({ state: 'hidden' });
  assert.equal(
    await electron.evaluate(async () => {
      const view = globalThis.browserTabsHostFixture.retained!.view;
      for (let i = 0; i < 100 && view.getVisible(); i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      return view.getVisible();
    }),
    false,
  );
  phase = 'hidden-guest-popup-choice';
  await clickGuest('#popup');
  await tools.getByRole('button', { name: '浏览面板', exact: true }).click();
  await page
    .getByTitle('网页请求打开新页面。请在页面选项选择打开方式。', { exact: true })
    .waitFor();
  const awaitingChoice = await readRetainedDocument();
  assert.equal(awaitingChoice.exactContents, true);
  assert.equal(awaitingChoice.exactFrame, true);
  assert.deepEqual(awaitingChoice.document, restoredScope.document);
  assert.equal(
    await electron.evaluate(() => globalThis.browserTabsHostFixture.hits['/two']),
    beforeScopeHits,
  );
  assert.equal(await electron.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length), 1);
  phase = 'browser-request-isolation';
  const rejected = await page.evaluate(async () => {
    try {
      await window.kiteNative!.browserRequest!({
        action: 'navigate',
        id: 'invalid-protocol',
        input: 'file:///C:/private.txt',
        draft: window.browserTabsFixture.draft(),
      });
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(rejected, true);
  assert.equal((await inspect()).length, 1);
  const foreign = await electron.evaluate(
    async ({ BrowserWindow }, preload) => {
      const fixture = globalThis.browserTabsHostFixture;
      const window = new BrowserWindow({
        show: false,
        webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      try {
        await window.loadURL(`${fixture.origin}/foreign`);
        return await window.webContents.executeJavaScript(
          `window.kiteNative.browserRequest({action:'navigate',id:'foreign',input:'https://example.com'}).then(()=> 'allowed', error=>error.message)`,
        );
      } finally {
        window.destroy();
      }
    },
    join(directory, 'preload.cjs'),
  );
  assert.equal(foreign, 'native_sender_denied');
  phase = 'unsupported-download-and-close';
  await clickGuest('#download');
  await rail.getByRole('alert').filter({ hasText: '暂不支持下载' }).waitFor();
  await rail.getByRole('button', { name: '关闭标签页：Page Two', exact: true }).click();
  await electron.evaluate(async ({ webContents }, id) => {
    for (let i = 0; i < 100 && webContents.fromId(id); i++)
      await new Promise((r) => setTimeout(r, 20));
  }, first.id);
  assert.equal(
    await electron.evaluate(({ webContents }, id) => !!webContents.fromId(id), first.id),
    false,
  );
  // Only the explicit tab X destroyed it. A later owner change creates no
  // replacement document and is not another destruction mechanism.
  await page.evaluate(() => window.browserTabsFixture.setScope('session-b'));
  await page.waitForFunction(() => window.browserTabsFixture.draft() === 'b'.repeat(32));
  const browserToggle = page.getByRole('button', { name: '浏览面板', exact: true });
  if ((await browserToggle.getAttribute('aria-expanded')) !== 'true') await browserToggle.click();
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="浏览面板"]')?.getAttribute('aria-expanded') ===
      'true',
  );
  await rail.getByRole('tab', { name: '新标签页', exact: true }).waitFor();
  assert.equal(await rail.getByRole('tab').count(), 1);
  assert.equal((await inspect()).length, 0);
  const tabStrip = rail.getByRole('tablist', { name: '浏览面板标签页', exact: true });
  const waitForTabFade = (start: boolean, end: boolean) =>
    page.waitForFunction(
      ([start, end]) => {
        const strip = document.querySelector('.session-tabs-list')!;
        const style = getComputedStyle(strip);
        const hasFade = (edge: string) =>
          Number.parseFloat(style.getPropertyValue(`--scroll-fade-${edge}`)) > 0;
        return hasFade('s') === start && hasFade('e') === end;
      },
      [start, end],
    );
  await waitForTabFade(false, false);
  for (const theme of ['dark', 'light']) {
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    await page.screenshot({ path: join(directory, `sidebar-${theme}.png`) });
  }
  const newTab = rail.getByRole('button', { name: '新建标签页', exact: true });
  const chat = page.locator('.client-main-panel > main');
  const originalMessage = page.getByText('链接后保留的回复。', { exact: true });
  const chatNotices = chat.locator('[role="alert"], [role="status"]:text("标签页已满")');
  const manyTabs = new Map<string, number>();
  phase = 'create-ten-tabs';
  for (let index = 1; index <= 10; index++) {
    if (index > 1) await newTab.click();
    const url = `${origin}/tab-${index}`;
    await address().fill(url);
    await address().press('Enter');
    await rail.getByRole('tab', { name: `Fixture Tab ${index}`, exact: true }).waitFor();
    const deadline = Date.now() + 6000;
    let visible = (await inspect()).filter((view) => view.visible);
    while ((visible.length !== 1 || visible[0]?.url !== url) && Date.now() < deadline) {
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      );
      visible = (await inspect()).filter((view) => view.visible);
    }
    assert.deepEqual(
      visible.map((view) => view.url),
      [url],
    );
    manyTabs.set(url, visible[0]!.id);
    assert.equal(await rail.getByRole('tab').count(), index);
    assert.equal(await newTab.isEnabled(), true);
    assert.equal(await chatNotices.count(), 0);
    assert.equal(await originalMessage.count(), 1);
  }
  phase = 'verify-ten-tab-strip';
  const lastTab = rail.getByRole('tab', { name: 'Fixture Tab 10', exact: true });
  const closeLast = rail.getByRole('button', { name: '关闭标签页：Fixture Tab 10', exact: true });
  const observeTenthViewport = async (step: 'before-scroll' | 'after-scroll' | 'timeout') => {
    const currentId = manyTabs.get(`${origin}/tab-10`)!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const snapshot = await Promise.race([
        Promise.all([
          lastTab.evaluate((tab) => {
            const controls = tab.getAttribute('aria-controls');
            const panel = controls && document.getElementById(controls);
            const viewport = panel ? panel.querySelector('.native-browser-viewport') : null;
            const box = (element: Element | null) => {
              const rect = element?.getBoundingClientRect();
              return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
            };
            return {
              id: tab.id,
              controls,
              selected: tab.getAttribute('aria-selected'),
              panelState: panel ? panel.getAttribute('data-state') : null,
              panelBounds: box(panel || null),
              viewportBounds: box(viewport),
              busy: viewport?.getAttribute('aria-busy') ?? null,
            };
          }),
          electron!.evaluate(({ WebContentsView }, id) => {
            const { window: owner, rootView, frameSamples } = globalThis.browserTabsHostFixture;
            const children = owner.contentView.children;
            const view = children.find(
              (child): child is InstanceType<typeof WebContentsView> =>
                child instanceof WebContentsView && child.webContents.id === id,
            );
            return {
              id,
              present: !!view,
              bounds: view?.getBounds() ?? null,
              visible: view?.getVisible() ?? null,
              loading: view?.webContents.isLoading() ?? null,
              loadingMainFrame: view?.webContents.isLoadingMainFrame() ?? null,
              frameSample: frameSamples.get(id) ?? null,
              aboveRoot: view ? children.indexOf(view) > children.indexOf(rootView) : null,
            };
          }, currentId),
        ]),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 1000);
        }),
      ]);
      writeSync(2, `browser_fixture_viewport:${JSON.stringify({ step, snapshot })}\n`);
    } catch {
      diagnostic('viewport-observation-failed');
    } finally {
      clearTimeout(timer);
    }
  };
  assert.equal(await tabStrip.evaluate((strip) => getComputedStyle(strip).scrollbarWidth), 'none');
  await waitForTabFade(true, false);
  await observeTenthViewport('before-scroll');
  await tabStrip.evaluate((strip) => {
    strip.scrollLeft = 0;
  });
  await waitForTabFade(false, true);
  await tabStrip.evaluate((strip) => {
    strip.scrollLeft = (strip.scrollWidth - strip.clientWidth) / 2;
  });
  await waitForTabFade(true, true);
  await tabStrip.evaluate((strip) => {
    strip.scrollLeft = strip.scrollWidth;
  });
  await waitForTabFade(true, false);
  assert.equal(
    await lastTab.evaluate((node) => {
      const tab = node.closest('.session-tab')!.getBoundingClientRect();
      const strip = node.closest('[role="tablist"]')!.getBoundingClientRect();
      return tab.left >= strip.left - 1 && tab.right <= strip.right + 1;
    }),
    true,
  );
  phase = 'wait-tenth-viewport-ready';
  await rail
    .locator('.native-browser-viewport[aria-busy="false"]:visible')
    .waitFor()
    .catch(async (error) => {
      diagnostic('viewport-wait-failed', error);
      await observeTenthViewport('timeout');
      if (process.platform === 'win32') {
        const url = `${origin}/tab-10`;
        const id = manyTabs.get(url)!;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const paint = await Promise.race([
            electron!.evaluate(
              async ({ webContents }, { id, url }) => {
                const content = webContents.fromId(id);
                if (!content || content.isDestroyed() || content.getURL() !== url) return null;
                const throttling = content.getBackgroundThrottling();
                const sample = await content.executeJavaScript(
                  `(() => {
                  if (location.href !== ${JSON.stringify(url)}) return null;
                  return {
                    paints: performance.getEntriesByType('paint').map(({ name, startTime }) => ({ name, startTime })),
                    visibility: document.visibilityState,
                    width: innerWidth,
                    height: innerHeight,
                    scale: devicePixelRatio,
                  };
                })()`,
                );
                return !content.isDestroyed() && content.getURL() === url
                  ? { throttling, sample }
                  : null;
              },
              { id, url },
            ),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), 500);
            }),
          ]);
          writeSync(2, `browser_fixture_timeout_paint:${JSON.stringify(paint)}\n`);
        } catch {
          diagnostic('viewport-observation-failed');
        } finally {
          clearTimeout(timer);
        }
      }
      throw error;
    });
  await observeTenthViewport('after-scroll');
  phase = 'screenshot-ten-tabs';
  await page.screenshot({ path: join(directory, 'sidebar-ten-tabs.png') });
  const layout = () =>
    page.evaluate(() => ({
      toolbarTop: Array.from(document.querySelectorAll('.native-browser-toolbar'))
        .find((toolbar) => toolbar.getClientRects().length)
        ?.getBoundingClientRect().top,
      conversationTop: document.querySelector('.client-main-panel > main')?.getBoundingClientRect()
        .top,
    }));
  const beforeClose = await layout();
  assert.equal(typeof beforeClose.toolbarTop, 'number');
  assert.equal(typeof beforeClose.conversationTop, 'number');
  await page.evaluate(() => window.browserTabsFixture.holdNextClose());
  await closeLast.click();
  await lastTab.waitFor({ state: 'detached' });
  assert.equal(await rail.getByRole('alert').count(), 0);
  assert.equal(await chatNotices.count(), 0);
  assert.deepEqual(await layout(), beforeClose);
  assert.equal(await page.evaluate(() => window.browserTabsFixture.failHeldClose()), true);
  await lastTab.waitFor();
  assert.equal(await rail.getByRole('alert').count(), 0);
  assert.equal(await chatNotices.count(), 0);
  assert.equal(await originalMessage.count(), 1);
  assert.deepEqual(await layout(), beforeClose);
  await page.screenshot({ path: join(directory, 'sidebar-close-recovery.png') });
  await closeLast.click();
  await lastTab.waitFor({ state: 'detached' });
  assert.equal(await rail.getByRole('alert').count(), 0);
  assert.deepEqual(await layout(), beforeClose);
  manyTabs.delete(`${origin}/tab-10`);
  await page.getByRole('button', { name: '浏览面板', exact: true }).click();
  await rail.waitFor({ state: 'hidden' });
  await page.reload();
  await page.waitForFunction(() => !!window.browserTabsFixture);
  await page.evaluate(() => window.browserTabsFixture.setScope('session-b'));
  await rail.getByRole('tab', { name: 'Fixture Tab 9', exact: true }).waitFor();
  assert.equal(await rail.getByRole('tab').count(), 9);
  assert.equal(await chatNotices.count(), 0);
  assert.equal(await originalMessage.count(), 1);
  assert.deepEqual(new Map((await inspect()).map((view) => [view.url, view.id])), manyTabs);
  if (process.platform === 'darwin') {
    await page.evaluate(() => {
      document.documentElement.dataset.platform = 'macos';
      document.documentElement.dataset.windowMaterial = 'vibrancy';
    });
    for (const theme of ['dark', 'light']) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      await page.getByRole('button', { name: '收起侧栏', exact: true }).click();
      await page.waitForFunction(
        () =>
          document.querySelector('.session-header')!.getBoundingClientRect().x < 1 &&
          document.querySelector('.client-panels')!.getAttribute('data-animate-width') !== 'true',
      );
      const region = await page.evaluate(() => {
        const header = document.querySelector('.session-header')!;
        const placeholder = document.querySelector('.session-sidebar-toggle')!;
        const button = document.querySelector('.desktop-sidebar-toggle button')!;
        const bounds = button.getBoundingClientRect();
        const space = placeholder.getBoundingClientRect();
        return {
          header: getComputedStyle(header).getPropertyValue('-webkit-app-region'),
          button: getComputedStyle(button).getPropertyValue('-webkit-app-region'),
          hitsButton: button.contains(
            document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
          ),
          containsButton:
            space.left <= bounds.left &&
            space.right >= bounds.right &&
            space.top <= bounds.top &&
            space.bottom >= bounds.bottom,
        };
      });
      assert.equal(region.header, 'drag');
      assert.equal(region.button, 'no-drag');
      assert.equal(region.hitsButton, true);
      assert.equal(region.containsButton, true);
      await page.getByRole('button', { name: '展开侧栏', exact: true }).click();
      await page.getByRole('button', { name: '收起侧栏', exact: true }).waitFor();
      await page.waitForFunction(
        () => document.querySelector('.session-header')!.getBoundingClientRect().x >= 199,
      );
    }
  }
  for (let index = 9; index >= 2; index--) {
    await rail
      .getByRole('button', { name: `关闭标签页：Fixture Tab ${index}`, exact: true })
      .click();
  }
  assert.equal(await rail.getByRole('tab').count(), 1);
  await waitForTabFade(false, false);
  console.log('assertions-complete');
} catch (error) {
  scenarioFailed = true;
  diagnostic('scenario-failed', error);
} finally {
  if (electron) {
    phase = 'electron-close';
    console.log('electron-close-begin');
    // Diagnose a stuck graceful close without extending the driver watchdog.
    const closeTimeout = setTimeout(() => {
      diagnostic('close-timeout');
      process.exit(1);
    }, 5000);
    try {
      await electron.close();
      console.log('electron-closed');
    } catch (error) {
      diagnostic('close-failed', error);
      process.exit(1);
    } finally {
      clearTimeout(closeTimeout);
    }
  }
  clearTimeout(timeout);
}
if (scenarioFailed) process.exitCode = 1;
else {
  console.log(`browser_electron_artifacts:${directory}`);
  console.log(
    'browser_electron_pass: external reply links, keyboard, fragments, navigation, history, readers, resize, exact owner hide/restore, form/reading retention, isolation, foreign IPC, popup, download, explicit destruction, ten real tabs, close recovery, nine-tab Root reload',
  );
}
