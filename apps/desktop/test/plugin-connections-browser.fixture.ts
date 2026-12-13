// Isolated renderer with the real installation store. Authentication and provider replies are local fixtures.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pluginConnectionsFixture } from './plugin-connections.fixture';
import { artifact, browser, server } from './prompt-browser-session.fixture';
import type {} from './prompt-send-browser.fixture';

// Run with an empty directory first, then reopen the same installation with a
// selected project whose MCP directory is unavailable.
export async function verifyGlobalPluginAccounts() {
  const f = await pluginConnectionsFixture(true);
  const page = await browser.newPage({
    viewport: { width: 1100, height: 780 },
    colorScheme: 'dark',
  });
  const dialog = page.locator('.kite-connection-dialog');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const close = () => dialog.getByRole('button', { name: '关闭', exact: true }).click();
  const errors: string[] = [];
  const calls: string[] = [];
  const readTools = Promise.withResolvers<void>();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('popup', () => errors.push('unexpected popup'));
  await page.addInitScript(() => localStorage.setItem('kite.desktop.theme', 'dark'));
  try {
    await page.exposeFunction(
      'pluginBrowserRequest',
      async (r: Parameters<typeof f.respond>[0]) => {
        calls.push(r.method);
        if (r.method === 'settings.plugins.account' && r.operation === 'tools')
          await readTools.promise;
        return f.respond(r);
      },
    );
    await page.goto(
      new URL('?references&plugin-connections&empty-plugin-profile', server.url).toString(),
    );
    await button('插件').click();
    await button('查看 Linear 详情').click();
    await dialog.getByText(/授权适用于所有工作区/).waitFor();
    await button('安装插件').click();
    await dialog.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    assert.deepEqual(f.operations, ['login']);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-browser.png') });
    f.state.callbackReceived = true;
    await dialog.getByText('正在完成 Linear 授权…').waitFor();
    assert.equal(await dialog.getByText('已授权 Linear', { exact: true }).count(), 0);
    assert.equal(await dialog.getByText(/请在系统默认浏览器/).count(), 0);
    f.state.loginComplete = true;
    f.state.callbackReceived = false;
    await dialog.getByText('已授权 Linear', { exact: true }).waitFor();
    await dialog.getByText('此授权适用于所有工作区。').waitFor();
    assert.equal(await dialog.getByRole('alert').count(), 0);
    await dialog.locator('[aria-label="读取工具清单"]').waitFor();
    assert.equal(await dialog.getByText('示例', { exact: true }).count(), 0);
    assert.equal(await dialog.getByRole('button', { name: '查看 Linear 的 MCP 工具' }).count(), 0);
    const info = dialog.locator('.plugin-detail-info');
    const infoWhileLoading = await info.boundingBox();
    await page.screenshot({ path: path.join(artifact, 'plugins-global-loading.png') });
    readTools.resolve();
    assert.equal(await dialog.getByText(/打开一条会话|核对当前插件|返回会话/).count(), 0);
    assert.equal(await dialog.getByRole('button', { name: '刷新连接状态' }).count(), 0);
    await dialog.getByText(/已发现 8 个工具/).waitFor();
    assert.equal(await dialog.getByText('示例', { exact: true }).count(), 0);
    await dialog.getByText(/list_projects · get_project · save_comment/).waitFor();
    assert.equal(f.accountReads.length, 1);
    assert.ok(infoWhileLoading && Math.abs((await info.boundingBox())!.y - infoWhileLoading.y) < 2);
    assert.deepEqual(f.catalogueReads, []);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-authorized.png') });
    await button('查看 Linear 的 MCP 工具').click();
    await page
      .locator('.plugin-reading-dialog')
      .getByText('last_page_tool', { exact: true })
      .waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.plugin-reading-dialog').waitFor({ state: 'detached' });
    await close();
    const appCard = (slug: string) => page.locator(`[data-marketplace-entry="kite-apps:${slug}"]`);
    await appCard('linear').getByText('已授权', { exact: true }).waitFor();
    await button('管理 Linear').waitFor();
    assert.equal(await button('连接 Linear').count(), 0);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-cards.png') });
    assert.equal(f.accountReads.length, 1);
    await button('安装 GitHub').click();
    await dialog.getByLabel('个人访问令牌').fill('fixture-token');
    await button('保存令牌').click();
    await dialog.getByText('已保存令牌', { exact: true }).waitFor();
    assert.equal((await dialog.innerText()).includes('fixture-token'), false);
    await dialog.getByText(/已发现 8 个工具/).waitFor();
    await close();
    await appCard('github').getByText('已保存令牌', { exact: true }).waitFor();
    await button('已安装').click();
    const settings = page.locator('.plugin-settings-installed');
    await settings.getByText('已授权', { exact: true }).waitFor();
    await settings.getByText('已保存令牌', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(artifact, 'plugins-global-settings.png') });
    assert.equal(f.accountReads.length, 2);
    await button('管理插件 Linear').click();
    await page.getByText('已授权 Linear', { exact: true }).waitFor();
    await page
      .locator('.settings-editor-panel')
      .getByText(/已发现 8 个工具/)
      .waitFor();
    assert.equal(
      calls.some((method) => method.startsWith('settings.plugins.mcp.')),
      false,
    );
    assert.deepEqual(f.operations, ['login']);
    f.state.sessionUnavailable = true;
    f.state.toolsFailure = true;
    await page.goto(new URL('?references&plugin-connections', server.url).toString());
    await button('Session A').click();
    await button('插件').click();
    await button('查看 Linear 详情').click();
    await dialog.getByText('已授权 Linear', { exact: true }).waitFor();
    await dialog.getByRole('alert').filter({ hasText: '暂时无法读取工具清单' }).waitFor();
    assert.equal(await dialog.getByText('示例', { exact: true }).count(), 0);
    f.state.toolsFailure = false;
    f.state.refreshOnRead = true;
    f.state.emptyTools = true;
    await dialog.getByRole('button', { name: '重试', exact: true }).click();
    await dialog.getByText(/服务尚未提供工具/).waitFor();
    assert.equal(await dialog.getByText('示例', { exact: true }).count(), 0);
    assert.equal(await dialog.getByRole('alert').count(), 0);
    f.state.emptyTools = false;
    f.state.refreshOnRead = false;
    assert.deepEqual(f.operations, ['login']);
    await button('清除本机授权').click();
    await dialog.getByText(/所有工作区都需要重新登录/).waitFor();
    await button('确认清除').click();
    // An already-installed app can also sign in when there is no usable session directory.
    f.state.loginComplete = false;
    const attempts = ['login', 'clear'];
    for (const [code, message] of [
      ['mcp_oauth_issuer_mismatch', '无法验证授权来源。请重新在外部浏览器中授权。'],
      ['mcp_oauth_token_exchange_failed', '未能用授权码换取访问令牌，请重新授权。'],
      ['mcp_oauth_material_invalid', '应用返回的凭据格式不受支持，本次授权未保存。'],
    ] as const) {
      await button('在外部浏览器授权').click();
      await dialog.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
      f.state.callbackError = code;
      await dialog.getByRole('alert').filter({ hasText: message }).waitFor();
      assert.equal(await dialog.getByRole('alert').count(), 1);
      assert.equal(await button('取消授权').count(), 0);
      assert.equal(await dialog.getByText('已授权 Linear', { exact: true }).count(), 0);
      attempts.push('login');
      assert.deepEqual(f.operations, attempts);
      f.state.callbackError = undefined;
    }
    await button('在外部浏览器授权').click();
    await dialog.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    assert.equal(await dialog.getByRole('alert').count(), 0);
    f.state.loginComplete = true;
    await dialog.getByText('此授权适用于所有工作区。').waitFor();
    assert.equal(await dialog.getByRole('alert').count(), 0);
    assert.equal(await button('刷新连接状态').count(), 0);
    assert.deepEqual(f.operations, [...attempts, 'login']);
    await close();
    f.state.loginComplete = false;
    f.state.refreshRejected = true;
    await button('查看 Linear 详情').click();
    await button('在外部浏览器重新授权').waitFor();
    assert.equal(await dialog.getByText('已授权 Linear', { exact: true }).count(), 0);
    assert.deepEqual(f.operations, [...attempts, 'login']);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-reauthorize.png') });
    await button('在外部浏览器重新授权').click();
    await dialog.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    f.state.loginComplete = true;
    await dialog.getByText('已授权 Linear', { exact: true }).waitFor();
    assert.equal(await button('在外部浏览器重新授权').count(), 0);
    assert.equal(await dialog.getByRole('alert').count(), 0);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login']);
    await button('清除本机授权').click();
    await button('确认清除').click();
    await button('在外部浏览器授权').waitFor();
    await dialog.getByText('示例', { exact: true }).waitFor();
    await close();
    await appCard('linear').getByText('待连接', { exact: true }).waitFor();
    await appCard('github').getByText('已保存令牌', { exact: true }).waitFor();
    await button('查看 GitHub 详情').click();
    await dialog.getByText('已保存令牌', { exact: true }).waitFor();
    await button('清除令牌').click();
    await button('确认清除').click();
    await dialog.getByLabel('个人访问令牌').waitFor();
    assert.equal(f.loggedIn.size, 0);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'clear']);
    await close();
    await appCard('github').getByText('待连接', { exact: true }).waitFor();
    f.state.loginComplete = false;
    await button('连接 Linear').click();
    await dialog.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    await close();
    await appCard('linear').getByText('授权处理中', { exact: true }).waitFor();
    const reads = f.accountReads.length;
    f.completeBrowserLogin();
    await appCard('linear').getByText('已授权', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, reads);
    f.state.rejectCatalogue = true;
    await button('查看 Linear 详情').click();
    await button('在外部浏览器重新授权').waitFor();
    assert.equal(await dialog.getByText('已授权 Linear', { exact: true }).count(), 0);
    await close();
    await appCard('linear').getByText('需重新授权', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, reads + 1);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'clear', 'login']);
    // An account can settle while only the installed settings list is open.
    f.state.rejectCatalogue = false;
    await button('已安装').click();
    await settings.getByText('需重新授权', { exact: true }).waitFor();
    await button('管理插件 Linear').click();
    await button('在外部浏览器重新授权').click();
    await page.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    await page.keyboard.press('Escape');
    await settings.getByText('授权处理中', { exact: true }).waitFor();
    f.completeBrowserLogin();
    await settings.getByText('已授权', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await appCard('linear').getByText('已授权', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, reads + 1);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'clear', 'login', 'login']);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ globalPluginAccounts: true, errors }));
  } catch (e) {
    console.error(
      'account view',
      (await page.locator('body').innerText()).slice(-780),
      calls.slice(-16),
      errors,
    );
    await page.screenshot({ path: path.join(artifact, 'plugins-global-error.png') });
    throw e;
  } finally {
    readTools.resolve();
    await page.close();
    await f.close();
  }
}

export async function verifyPluginConnections(theme: 'light' | 'dark', width: number) {
  const {
    respond,
    state,
    operations,
    holdSessionRequest,
    journal,
    catalogueReads,
    installBundle,
    close: dispose,
  } = await pluginConnectionsFixture(true);
  const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme: theme });
  const errors: string[] = [];
  const popups: string[] = [];
  page.on('popup', (popup) => popups.push(popup.url()));
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.url().startsWith('https:'))
      errors.push('unexpected renderer navigation');
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(6500);
  await page.addInitScript((value) => localStorage.setItem('kite.desktop.theme', value), theme);
  await page.addInitScript(() => {
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(value: string) {
          copied = value;
        },
        async readText() {
          return copied;
        },
      },
    });
  });
  const screenshot = (name: string) =>
    page.screenshot({
      path: path.join(artifact, `plugins-${theme}-${width}-${name}.png`),
    });
  const byName = (name: string) => page.getByRole('button', { name, exact: true });
  const input = page.locator('textarea.prompt-editor');
  const dialog = page.locator('.kite-connection-dialog');
  const close = () => dialog.getByRole('button', { name: '关闭', exact: true }).click();
  const readGrant = Promise.withResolvers<void>();
  const startConnection = Promise.withResolvers<void>();
  let holdGrant = false;
  try {
    await page.exposeFunction(
      'pluginBrowserRequest',
      async (request: Parameters<typeof respond>[0]) => {
        if (
          request.method === 'settings.plugins.marketplace.inspect' ||
          request.method === 'settings.plugins.install' ||
          request.method === 'settings.plugins.account'
        ) {
          assert.equal('workspaceId' in request, false);
          assert.equal('sessionId' in request, false);
        }
        if (holdGrant && request.method === 'settings.plugins.mcp.read') await readGrant.promise;
        if (
          holdGrant &&
          request.method === 'settings.plugins.mcp.submit' &&
          request.operation === 'connect'
        ) {
          await page.evaluate(() => {
            Reflect.set(window, 'pluginConnectionPaused', true);
          });
          await startConnection.promise;
        }
        return respond(request);
      },
    );
    await page.goto(new URL('?references&plugin-connections', server.url).toString());
    await byName('Session A').click();
    await input.fill('待整理的需求');
    await byName('插件').click();
    await byName('安装 Linear').waitFor();
    assert.equal(await page.locator('.kite-marketplace-card').count(), 4);
    await screenshot('home');
    if (width === 640) {
      await page.setViewportSize({ width, height: 540 });
      await byName('安装 GitHub').focus();
      for (let index = 0; index < 7; index++) {
        await page.keyboard.press('Shift+Tab');
        const covered = await page.evaluate(() => {
          const button = document.activeElement!.getBoundingClientRect();
          const controls = document
            .querySelector('.kite-marketplace-controls')!
            .getBoundingClientRect();
          return button.top < controls.bottom - 1 || button.bottom > innerHeight + 1;
        });
        assert.equal(covered, false, 'focused plugin must remain outside the sticky controls');
      }
      await page.setViewportSize({ width, height: 850 });
    }
    const search = page.getByPlaceholder('搜索插件');
    await search.fill('GitHub');
    await byName('安装 Linear').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.kite-marketplace-card').count(), 1);
    const tabs = page.getByRole('tablist', { name: '插件分类' });
    assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['插件', '技能']);
    await tabs.getByRole('tab', { name: '插件', exact: true }).press('ArrowRight');
    await byName('查看 整理会议纪要 详情').waitFor();
    await page.getByPlaceholder('搜索技能').fill('纪要');
    await screenshot('skills');
    await tabs.getByRole('tab', { name: '技能', exact: true }).press('ArrowLeft');
    assert.equal(await page.getByPlaceholder('搜索插件').inputValue(), 'GitHub');
    await search.fill('');
    await byName('安装 Linear').waitFor();
    const before = await byName('查看 Linear 详情').boundingBox();
    await byName('查看 Linear 详情').hover();
    assert.deepEqual(await byName('查看 Linear 详情').boundingBox(), before);
    await byName('查看 Notion 详情').click();
    await dialog.getByText('插件版本 0.1.0', { exact: true }).waitFor();
    await screenshot('available');
    const example = dialog.getByRole('button', { name: /^复制示例 / }).first();
    const exampleBounds = await example.boundingBox();
    await example.click();
    await dialog.getByTitle('已复制').waitFor();
    assert.deepEqual(await example.boundingBox(), exampleBounds);
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      (await example.getAttribute('aria-label'))!.slice('复制示例 '.length),
    );
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    const nested = page.locator('.plugin-reading-dialog');
    await byName('查看 Notion 的 MCP 工具').click();
    await nested.getByText('notion-search', { exact: true }).waitFor();
    await nested.getByText('可写', { exact: false }).first().waitFor();
    assert.deepEqual(catalogueReads, []);
    await screenshot('tool-samples');
    await page.keyboard.press('Escape');
    await nested.waitFor({ state: 'detached' });
    await dialog.waitFor();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '查看 Notion 的 MCP 工具',
    );
    await close();
    await byName('安装 Linear').click();
    await dialog.getByText('正在打开系统默认浏览器…').waitFor();
    await dialog.getByText('插件版本 0.1.0', { exact: true }).waitFor();
    await dialog.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    assert.deepEqual(operations, ['login']);
    await screenshot('installed');
    await byName('取消授权').click();
    await dialog.getByText('操作已取消。').waitFor();
    assert.deepEqual(operations, ['login', 'cancel']);
    await close();
    state.authScopeUnavailable = true;
    await byName('连接 Linear').click();
    await dialog.getByRole('alert').filter({ hasText: '插件安装信息已变化' }).waitFor();
    state.authScopeUnavailable = false;
    await byName('刷新连接状态').click();
    await byName('在外部浏览器授权').waitFor();
    assert.deepEqual(operations, ['login', 'cancel']);
    await close();
    await byName('安装 GitHub').click();
    const field = dialog.getByLabel('个人访问令牌');
    await field.waitFor();
    await screenshot('github');
    await field.fill('fixture-token');
    assert.equal(await field.getAttribute('type'), 'password');
    await byName('保存令牌').click();
    await dialog.getByRole('button', { name: '连接 GitHub' }).waitFor();
    assert.ok(!(await dialog.innerText()).includes('fixture-token'));
    await byName('清除令牌').click();
    await byName('确认清除').click();
    await field.waitFor();
    assert.equal(await field.inputValue(), '');
    assert.deepEqual(operations, ['login', 'cancel']);
    await close();
    await byName('已安装').click();
    await byName('管理插件 Linear').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.deepEqual(await page.locator('.plugin-settings [role=tab]').allTextContents(), [
      '插件',
      '技能',
    ]);
    await screenshot('settings');
    await byName('管理插件 Linear').click();
    await byName('在外部浏览器授权').waitFor();
    await page.getByText('插件版本 0.1.0', { exact: true }).waitFor();
    await byName('检查更新').click();
    await page.getByText('已是当前 Kite 内置的最新插件版本。').waitFor();
    assert.equal(await page.getByText(/未记录更新来源/).count(), 0);
    await screenshot('settings-detail');
    const panel = page.locator('.settings-editor-panel');
    const samples = panel.locator('.plugin-examples');
    assert.deepEqual(
      await samples.evaluate((root) => {
        const group = root.getBoundingClientRect();
        return Array.from(root.querySelectorAll('button'), (node) => {
          const rect = node.getBoundingClientRect();
          return (
            rect.top >= group.top &&
            rect.bottom <= group.bottom &&
            rect.width > 0 &&
            rect.height > 0
          );
        });
      }),
      [true, true, true],
    );
    const settingsTools = byName('查看 Linear 的 MCP 工具');
    await settingsTools.click();
    await nested.getByText('list_issues', { exact: true }).waitFor();
    // Escape during the opening frame must not back out of the parent editor.
    await page.keyboard.press('Escape');
    await nested.waitFor({ state: 'detached' });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '查看 Linear 的 MCP 工具',
    );
    await panel.getByText('插件版本 0.1.0', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await byName('管理插件 Linear').waitFor();
    await page.keyboard.press('Escape');
    await byName('Session A').click();
    assert.equal(await input.inputValue(), '待整理的需求');
    const draft = '待整理的需求 @Linear';
    await input.fill(draft);
    const candidate = page.getByRole('option', { name: '连接 Linear' });
    await candidate.waitFor();
    await screenshot('mentions');
    await page.evaluate(() => {
      const trace: string[] = [];
      const observe = () => {
        const element = document.querySelector('.kite-connection-dialog');
        const input = document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor');
        const frame = JSON.stringify([
          element?.querySelectorAll('[role=alert]').length ?? 0,
          element?.querySelectorAll('.kite-app-controls').length ?? 0,
          input?.value,
        ]);
        if (trace.at(-1) !== frame) trace.push(frame);
        if (!element && trace.length > 1) return;
        requestAnimationFrame(observe);
      };
      Object.assign(window, { pluginFrames: trace });
      requestAnimationFrame(observe);
    });
    await input.press('Enter');
    await byName('在外部浏览器授权').waitFor();
    assert.deepEqual(operations, ['login', 'cancel']);
    await page.waitForFunction(() =>
      Reflect.get(window, 'pluginFrames')?.some((entry: string) => JSON.parse(entry)[1] === 1),
    );
    await close();
    await page.waitForFunction(() => document.activeElement?.matches('textarea.prompt-editor'));
    assert.equal(await input.inputValue(), draft);
    const frames = await page.evaluate(() => Reflect.get(window, 'pluginFrames') as string[]);
    for (const frame of frames) {
      const [alerts, panels, text] = JSON.parse(frame);
      assert.ok(alerts === 0 && panels <= 1 && text === draft, frame);
    }
    await input.fill('待整理的需求 ');
    await input.fill(draft);
    await candidate.click();
    await byName('在外部浏览器授权').waitFor();
    await dialog.getByText(/打开系统默认浏览器/).waitFor();
    await screenshot('consent');
    await byName('在外部浏览器授权').click();
    await byName('取消授权').waitFor();
    await screenshot('pending');
    await byName('取消授权').click();
    await dialog.getByText('操作已取消。').waitFor();
    assert.deepEqual(operations, ['login', 'cancel', 'login', 'cancel']);
    await byName('在外部浏览器授权').click();
    await dialog.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    const controls = dialog.locator('.kite-app-controls');
    const position = await controls.boundingBox();
    // Pause both sides of the hand-off so a stale launch prompt or second button cannot flash.
    holdGrant = true;
    state.loginComplete = true;
    const connecting = dialog.getByText('已授权。正在连接 Linear…');
    await dialog.getByText('已授权 Linear', { exact: true }).waitFor();
    assert.equal(await connecting.count(), 0);
    assert.equal(await byName('在外部浏览器授权').count(), 0);
    assert.equal(await dialog.getByText('正在打开系统默认浏览器…').count(), 0);
    assert.deepEqual(await controls.boundingBox(), position);
    readGrant.resolve();
    await page.waitForFunction(() => Reflect.get(window, 'pluginConnectionPaused') === true);
    await connecting.waitFor();
    assert.deepEqual(await controls.boundingBox(), position);
    assert.equal(await byName('连接 Linear').count(), 0);
    startConnection.resolve();
    holdGrant = false;
    await dialog.getByText('已连接 Linear').waitFor();
    assert.deepEqual(operations, ['login', 'cancel', 'login', 'cancel', 'login', 'connect']);
    await screenshot('connected');
    assert.equal(await input.inputValue(), draft);
    await dialog.getByRole('button', { name: '引用到对话' }).click();
    await page.locator('.prompt-editor-ink span', { hasText: '@Linear' }).waitFor();
    assert.equal(await input.inputValue(), `${draft} `);
    await screenshot('referenced');
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    installBundle();
    await byName('插件').click();
    await byName('查看 team-notes 详情').click();
    await byName('查看技能 meeting-notes').waitFor();
    await screenshot('package-skills');
    await byName('查看技能 meeting-notes').click();
    await nested.getByText('整理步骤', { exact: true }).waitFor();
    assert.equal((await nested.innerText()).includes('description:'), false);
    await screenshot('package-skill-body');
    await byName('关闭详情').click();
    await nested.waitFor({ state: 'detached' });
    await close();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '查看 team-notes 详情',
    );
    await byName('查看 Linear 详情').click();
    await byName('查看服务技能').waitFor();
    assert.deepEqual(catalogueReads, ['tools']);
    const scroller = dialog.locator('.plugin-detail-body');
    const inspect = byName('查看 Linear 的 MCP 工具');
    await inspect.scrollIntoViewIfNeeded();
    const scrollTop = await scroller.evaluate((node) => node.scrollTop);
    await inspect.click();
    await nested.getByText('list_issues', { exact: true }).waitFor();
    await screenshot('tools');
    await nested.getByText('未标注', { exact: false }).first().waitFor();
    await byName('加载更多工具').click();
    await nested.getByText('last_page_tool', { exact: true }).waitFor();
    await nested.getByRole('searchbox').fill('上一页');
    assert.equal(await nested.locator('dt').count(), 1);
    await page.keyboard.press('Escape');
    await nested.waitFor({ state: 'detached' });
    assert.equal(await scroller.evaluate((node) => node.scrollTop), scrollTop);
    await byName('查看服务技能').click();
    await byName('查看技能 plan-my-day').waitFor();
    await byName('查看技能 plan-my-day').scrollIntoViewIfNeeded();
    await screenshot('mcp-skills');
    await byName('查看技能 plan-my-day').click();
    await byName('读取技能正文').waitFor();
    assert.deepEqual(catalogueReads, ['tools', 'tools', 'skills']);
    await byName('读取技能正文').click();
    await nested.getByText('按优先级整理', { exact: true }).waitFor();
    await screenshot('mcp-skill-body');
    await byName('关闭详情').click();
    await nested.waitFor({ state: 'detached' });
    await byName('查看技能 project-review，动态').click();
    await byName('读取技能正文').click();
    await nested.getByText('动态正文，服务未提供固定摘要。').waitFor();
    await byName('关闭详情').click();
    await nested.waitFor({ state: 'detached' });
    assert.deepEqual(catalogueReads, ['tools', 'tools', 'skills', 'skill', 'skill']);
    state.replaceCatalogue = true;
    await byName('刷新技能').click();
    await dialog.getByText('服务技能读取失败，请检查连接后重试。').waitFor();
    assert.equal(await byName('查看技能 plan-my-day').count(), 0);
    await byName('重试').click();
    await byName('查看技能 plan-my-day').waitFor();
    assert.deepEqual(catalogueReads.slice(-3), ['skills', 'tools', 'skills']);
    state.away = true;
    await close();
    const linearCard = page.locator('[data-marketplace-entry="kite-apps:linear"]');
    await linearCard.getByText('已授权', { exact: true }).waitFor();
    const beforeReconnect = operations.slice();
    await byName('查看 Linear 详情').click();
    await dialog.getByText('已授权 Linear').waitFor();
    await dialog.getByText(/已发现 8 个工具/).waitFor();
    assert.equal(await dialog.getByText('示例', { exact: true }).count(), 0);
    assert.equal(await byName('查看服务技能').count(), 0);
    assert.deepEqual(operations, beforeReconnect);
    await screenshot('other-session');
    await byName('在当前会话连接').click();
    await dialog.getByText('已连接 Linear').waitFor();
    await byName('查看服务技能').waitFor();
    assert.deepEqual(operations, [...beforeReconnect, 'connect']);
    assert.deepEqual(catalogueReads.slice(-2), ['tools', 'tools']);
    await close();
    await linearCard.getByText('已连接', { exact: true }).waitFor();
    await byName('查看 Notion 详情').click();
    state.loginComplete = false;
    const beforeNotion = operations.slice();
    await byName('安装插件').click();
    await dialog.getByText('请在系统默认浏览器中完成 Notion 授权。').waitFor();
    assert.deepEqual(operations, [...beforeNotion, 'login']);
    const started = operations.slice();
    await close();
    await byName('查看 Notion 详情').click();
    await byName('取消授权').waitFor();
    state.loginComplete = true;
    await dialog.getByRole('button', { name: '连接 Notion' }).waitFor();
    assert.deepEqual(operations, started);
    await dialog.getByRole('button', { name: '连接 Notion' }).click();
    await dialog.getByText('已连接 Notion').waitFor();
    state.supportsRevocation = false;
    await byName('撤销授权').click();
    await byName('确认撤销').click();
    await dialog.getByText(/服务不支持远程撤销/).waitFor();
    await dialog.getByText('已连接 Notion').waitFor();
    await byName('清除本机授权').click();
    await byName('确认清除').click();
    await byName('在外部浏览器授权').waitFor();
    assert.deepEqual(operations.slice(-3), ['connect', 'revoke', 'clear']);
    await close();
    state.loginComplete = false;
    const beforeLegacy = operations.slice();
    const id = [...journal.values()].at(-1)!.serverId!;
    const oldLogin = holdSessionRequest(id, 'mcp.auth.login');
    await byName('查看 Notion 详情').click();
    await dialog.getByText('正在申请授权，如需审批请返回会话。').waitFor();
    await byName('返回会话').waitFor();
    assert.equal(await dialog.getByText('正在打开系统默认浏览器…').count(), 0);
    assert.deepEqual(operations, beforeLegacy);
    await close();
    oldLogin.phase = 'cancelled';
    const original = holdSessionRequest(id, 'mcp.connect');
    await byName('查看 Notion 详情').click();
    await dialog.getByText('连接申请仍在等待处理。可以先在浏览器中授权。').waitFor();
    await screenshot('existing-request');
    await byName('在外部浏览器授权').click();
    await dialog.getByText('请在系统默认浏览器中完成 Notion 授权。').waitFor();
    state.loginComplete = true;
    await dialog.getByText('已授权。正在连接 Notion，请在会话中查看是否有待审批的请求。').waitFor();
    assert.deepEqual(operations, [...beforeLegacy, 'login']);
    assert.equal(original.phase, 'pending');
    assert.equal(await byName('在外部浏览器授权').count(), 0);
    await close();
    original.phase = 'cancelled';
    state.loginComplete = false;
    const beforeFeishu = operations.slice();
    await byName('查看 飞书 详情').click();
    await byName('安装插件').click();
    await dialog.getByText('请在系统默认浏览器中完成 飞书 授权。').waitFor();
    assert.deepEqual(operations, [...beforeFeishu, 'login']);
    await screenshot('feishu-authorize');
    await byName('取消授权').click();
    await dialog.getByText('操作已取消。').waitFor();
    state.launchFailed = true;
    await byName('在外部浏览器授权').click();
    await dialog.getByRole('alert').filter({ hasText: '无法打开外部浏览器' }).waitFor();
    assert.equal(await dialog.getByRole('alert').count(), 1);
    assert.deepEqual(operations, [...beforeFeishu, 'login', 'cancel', 'login']);
    await screenshot('external-unavailable');
    state.launchFailed = false;
    state.loginUnknown = true;
    await byName('在外部浏览器授权').click();
    await byName('核对原操作').waitFor();
    const unknown = operations.slice();
    const observed = state.lookups;
    await close();
    await byName('查看 飞书 详情').click();
    await byName('核对原操作').waitFor();
    // An unknown browser result stays inert until the user requests the original.
    assert.equal(state.lookups, observed);
    assert.equal(await dialog.getByText(/暂时无法确认结果/).count(), 1);
    await byName('核对原操作').click();
    await page.waitForFunction(
      () => document.querySelector('.kite-app-controls')?.getAttribute('aria-busy') === 'false',
    );
    assert.equal(state.lookups, observed + 1);
    assert.deepEqual(operations, unknown);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    assert.deepEqual(popups, []);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ theme, width, operations, errors }));
  } catch (error) {
    await screenshot('error');
    console.error(
      'focused',
      await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 180)),
    );
    console.error((await page.locator('body').innerText()).slice(-900), errors, operations);
    throw error;
  } finally {
    readGrant.resolve();
    startConnection.resolve();
    await page.close();
    await dispose();
  }
}
