// Isolated renderer with the real installation store. Authentication and provider replies are local fixtures.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pluginConnectionsFixture } from './plugin-connections.fixture';
import { artifact, browser, server } from './prompt-browser-session.fixture';
import type {} from './prompt-send-browser.fixture';
import { openSettingsCategory } from './settings-geometry.fixture';

// Run with an empty directory first, then reopen the same installation with a
// selected project whose MCP directory is unavailable.
async function clearToken(page: import('playwright').Page) {
  await page.getByRole('button', { name: '管理令牌', exact: true }).click();
  await page.getByRole('menuitem', { name: '清除令牌', exact: true }).click();
}

export async function verifyGlobalPluginAccounts() {
  const f = await pluginConnectionsFixture(true);
  f.state.sessionUnavailable = true;
  const page = await browser.newPage({
    viewport: { width: 1100, height: 780 },
    colorScheme: 'dark',
  });
  const detail = page.locator('.plugin-page-editor');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const close = () => page.getByRole('link', { name: '返回插件', exact: true }).click();
  const openSwitches = async () => {
    await button('打开设置').click();
    await openSettingsCategory(page, '插件');
    const settings = page.locator('.native-settings-layout .plugin-settings');
    await settings.getByRole('switch', { name: '启用插件 Linear' }).waitFor();
    assert.equal(
      await settings
        .locator('.settings-list-row-trigger,[aria-haspopup],.native-settings-detail')
        .count(),
      0,
    );
    assert.deepEqual(await settings.getByRole('button').allTextContents(), []);
  };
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
        if (r.method === 'settings.plugins.publicTools')
          errors.push('Unexpected anonymous request');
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
    assert.equal(await page.getByRole('dialog').count(), 0);
    await detail.getByText(/授权适用于所有工作区/).waitFor();
    await button('安装插件').click();
    await detail.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    assert.deepEqual(f.operations, ['login']);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-browser.png') });
    f.state.callbackReceived = true;
    await detail.getByText('正在完成 Linear 授权…').waitFor();
    assert.equal(await detail.getByText('已授权 Linear', { exact: true }).count(), 0);
    assert.equal(await detail.getByText(/请在系统默认浏览器/).count(), 0);
    f.state.failFirstRead = true;
    f.state.loginComplete = true;
    f.state.callbackReceived = false;
    await detail.getByText('已授权 Linear', { exact: true }).waitFor();
    await detail.getByText('此授权适用于所有工作区。').waitFor();
    assert.equal(await detail.getByRole('alert').count(), 0);
    await detail.locator('[aria-label="读取工具清单"]').waitFor();
    assert.equal(await detail.getByText('示例', { exact: true }).count(), 0);
    assert.equal(await detail.getByRole('button', { name: '查看 Linear 的 MCP 工具' }).count(), 0);
    const info = detail.locator('.plugin-detail-info');
    assert(await info.evaluate((node) => node.hasAttribute('open')));
    const infoWhileLoading = await info.boundingBox();
    await page.screenshot({ path: path.join(artifact, 'plugins-global-loading.png') });
    readTools.resolve();
    await expectFirstRead();
    async function expectFirstRead() {
      const until = Date.now() + 3000;
      while (!f.accountReads.length && Date.now() < until)
        await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(f.accountReads.length, 1);
      await detail.locator('[aria-label="读取工具清单"]').waitFor();
      assert.equal(await detail.getByRole('alert').count(), 0);
    }
    assert.equal(await detail.getByText(/打开一条会话|核对当前插件|返回会话/).count(), 0);
    assert.equal(await detail.getByRole('button', { name: '刷新连接状态' }).count(), 0);
    await detail.locator('.plugin-tools-heading').getByText('8', { exact: true }).waitFor();
    assert.equal(await detail.getByText('示例', { exact: true }).count(), 0);
    assert.deepEqual(await detail.locator('.plugin-tool-preview dt').allTextContents(), [
      'list_projects',
      'get_project',
      'save_comment',
    ]);
    await detail.getByText('查看当前工作区的项目列表。', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, 2);
    assert.ok(infoWhileLoading && Math.abs((await info.boundingBox())!.y - infoWhileLoading.y) < 2);
    assert.deepEqual(f.catalogueReads, []);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-authorized.png') });
    await button('查看 Linear 的 MCP 工具').click();
    await page
      .locator('.plugin-tool-reader')
      .getByText('last_page_tool', { exact: true })
      .waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.plugin-tool-reader').waitFor({ state: 'detached' });
    await close();
    const appCard = (slug: string) => page.locator(`[data-marketplace-entry="kite-apps:${slug}"]`);
    await appCard('linear').getByText('已授权', { exact: true }).waitFor();
    await button('试用 Linear').waitFor();
    assert.equal(await button('连接 Linear').count(), 0);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-cards.png') });
    assert.equal(f.accountReads.length, 2);
    await button('安装 GitHub').click();
    await detail.getByLabel('个人访问令牌').fill('fixture-token');
    await button('保存令牌').click();
    await detail.getByText('已保存令牌', { exact: true }).waitFor();
    assert.equal((await detail.innerText()).includes('fixture-token'), false);
    await detail.locator('.plugin-tools-heading').getByText('8', { exact: true }).waitFor();
    await close();
    await appCard('github').getByText('已保存令牌', { exact: true }).waitFor();
    await button('已安装').click();
    assert.equal(await page.locator('.kite-marketplace-card').count(), 2);
    assert.equal(await page.getByRole('dialog').count(), 0);
    await button('已安装').click();
    await openSwitches();
    const settings = page.locator('.native-settings-layout .plugin-settings-installed');
    await settings.getByText('已授权', { exact: true }).waitFor();
    await settings.getByText('已保存令牌', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(artifact, 'plugins-global-settings.png') });
    assert.equal(f.accountReads.length, 3);
    await button('关闭设置').click();
    await button('查看 Linear 详情').click();
    await detail.getByText('已授权 Linear', { exact: true }).waitFor();
    await detail.locator('.plugin-tools-heading').getByText('8', { exact: true }).waitFor();
    assert.equal(
      calls.some((method) => method.startsWith('settings.plugins.mcp.')),
      false,
    );
    assert.deepEqual(f.operations, ['login']);
    f.state.sessionUnavailable = true;
    f.state.credentialRevision++;
    f.state.toolsFailure = true;
    await page.goto(new URL('?references&plugin-connections', server.url).toString());
    await button('Session A').click();
    await button('插件').click();
    await button('查看 Linear 详情').click();
    await detail.getByText('已授权 Linear', { exact: true }).waitFor();
    await detail.getByRole('alert').filter({ hasText: '暂时无法获取工具列表' }).waitFor();
    assert.equal(await detail.getByText('示例', { exact: true }).count(), 0);
    f.state.toolsFailure = false;
    f.state.refreshOnRead = true;
    f.state.emptyTools = true;
    await detail.getByRole('button', { name: '重试', exact: true }).click();
    await detail.getByText(/暂时无法获取工具列表/).waitFor();
    assert.equal(await detail.getByText('示例', { exact: true }).count(), 0);
    assert.equal(await detail.getByRole('alert').count(), 0);
    f.state.emptyTools = false;
    f.state.refreshOnRead = false;
    assert.deepEqual(f.operations, ['login']);
    assert.equal(await button('管理授权').count(), 0);
    await button('解除授权').click();
    await detail.getByText(/所有工作区都需要重新登录/).waitFor();
    await detail.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(f.operations, ['login']);
    await button('解除授权').click();
    await button('确认解除').click();
    // An already-installed app can also sign in when there is no usable session directory.
    f.state.loginComplete = false;
    const attempts = ['login', 'revoke'];
    for (const [code, message] of [
      ['mcp_oauth_issuer_mismatch', '无法验证授权来源。请重新在外部浏览器中授权。'],
      ['mcp_oauth_token_exchange_failed', '未能用授权码换取访问令牌，请重新授权。'],
      ['mcp_oauth_material_invalid', '应用返回的凭据格式不受支持，本次授权未保存。'],
    ] as const) {
      await button('在外部浏览器授权').click();
      await detail.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
      f.state.callbackError = code;
      await detail.getByRole('alert').filter({ hasText: message }).waitFor();
      assert.equal(await detail.getByRole('alert').count(), 1);
      assert.equal(await button('取消授权').count(), 0);
      assert.equal(await detail.getByText('已授权 Linear', { exact: true }).count(), 0);
      attempts.push('login');
      assert.deepEqual(f.operations, attempts);
      f.state.callbackError = undefined;
    }
    await button('在外部浏览器授权').click();
    await detail.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    assert.equal(await detail.getByRole('alert').count(), 0);
    f.state.loginComplete = true;
    await detail.getByText('此授权适用于所有工作区。').waitFor();
    assert.equal(await detail.getByRole('alert').count(), 0);
    assert.equal(await button('刷新连接状态').count(), 0);
    assert.deepEqual(f.operations, [...attempts, 'login']);
    await close();
    f.state.loginComplete = false;
    f.state.refreshRejected = true;
    await button('查看 Linear 详情').click();
    await button('在外部浏览器重新授权').waitFor();
    assert.equal(await detail.getByText('已授权 Linear', { exact: true }).count(), 0);
    assert.deepEqual(f.operations, [...attempts, 'login']);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-reauthorize.png') });
    await button('在外部浏览器重新授权').click();
    await detail.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    f.state.loginComplete = true;
    await detail.getByText('已授权 Linear', { exact: true }).waitFor();
    assert.equal(await button('在外部浏览器重新授权').count(), 0);
    assert.equal(await detail.getByRole('alert').count(), 0);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login']);
    await button('解除授权').click();
    await button('确认解除').click();
    await button('在外部浏览器授权').waitFor();
    await detail.getByText('部分目录', { exact: true }).waitFor();
    await detail
      .locator('.plugin-tool-preview')
      .getByText('list_issues', { exact: true })
      .waitFor();
    assert.equal(await detail.getByText('示例', { exact: true }).count(), 0);
    await close();
    await appCard('linear').getByText('待连接', { exact: true }).waitFor();
    await appCard('github').getByText('已保存令牌', { exact: true }).waitFor();
    await button('查看 GitHub 详情').click();
    await detail.getByText('已保存令牌', { exact: true }).waitFor();
    await clearToken(page);
    await button('确认清除').click();
    await detail.getByLabel('个人访问令牌').waitFor();
    assert.equal(f.loggedIn.size, 0);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'revoke']);
    await close();
    await appCard('github').getByText('待连接', { exact: true }).waitFor();
    f.state.loginComplete = false;
    await button('连接 Linear').click();
    await detail.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    await close();
    await appCard('linear').getByText('授权处理中', { exact: true }).waitFor();
    const reads = f.accountReads.length;
    f.completeBrowserLogin();
    await appCard('linear').getByText('已授权', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, reads);
    f.state.credentialRevision++;
    f.state.rejectCatalogue = true;
    await button('查看 Linear 详情').click();
    await button('在外部浏览器重新授权').waitFor();
    assert.equal(await detail.getByText('已授权 Linear', { exact: true }).count(), 0);
    await close();
    await appCard('linear').getByText('需重新授权', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, reads + 1);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'revoke', 'login']);
    // An account can settle while only the installed settings list is open.
    f.state.rejectCatalogue = false;
    await button('查看 Linear 详情').click();
    await button('在外部浏览器重新授权').click();
    await page.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    await page.keyboard.press('Escape');
    await appCard('linear').getByText('授权处理中', { exact: true }).waitFor();
    await openSwitches();
    await settings.getByText('授权处理中', { exact: true }).waitFor();
    f.completeBrowserLogin();
    await settings.getByText('已授权', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await appCard('linear').getByText('已授权', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, reads + 1);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'revoke', 'login', 'login']);
    assert.deepEqual(errors, []);
    // Toggling from the switches-only surface updates both kinds of directory entries.
    for (const [enabled, status] of [
      [false, '已停用'],
      [true, '已授权'],
    ] as const) {
      await openSwitches();
      const enable = settings.getByRole('switch', { name: '启用插件 Linear', exact: true });
      assert.equal(await enable.isChecked(), !enabled);
      await enable.click();
      await settings.getByText(status, { exact: true }).first().waitFor();
      assert.equal(await enable.isChecked(), enabled);
      await button('关闭设置').click();
      await appCard('linear').getByText(status, { exact: true }).waitFor();
    }
    await page.getByRole('tab', { name: '技能', exact: true }).click();
    const skill = page.getByRole('button', { name: '查看 整理会议纪要 详情', exact: true });
    await skill.waitFor();
    for (const enabled of [false, true]) {
      await openSwitches();
      const pane = page.locator('.native-settings-layout .plugin-settings');
      await pane.getByRole('tab', { name: '技能', exact: true }).click();
      assert.equal(await pane.getByRole('button').count(), 0);
      const toggle = pane.getByRole('switch', { name: '启用 整理会议纪要', exact: true });
      await toggle.click();
      await pane.locator(`[role=switch][aria-checked="${enabled}"]`).waitFor();
      await button('关闭设置').click();
      await skill.getByText(enabled ? '个人技能' : '个人技能 · 已禁用', { exact: true }).waitFor();
    }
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
    ready,
    catalogueReads,
    accountReads,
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
  const detail = page.locator('.plugin-page-editor');
  const coverImage = () =>
    detail
      .locator('.plugin-cover')
      .evaluate(
        (node) => getComputedStyle(node, '::before').backgroundImage.match(/url\(.*\)/)?.[0],
      );
  const quick = page.locator('.kite-connection-dialog');
  const close = () => page.getByRole('link', { name: '返回插件', exact: true }).click();
  const readGrant = Promise.withResolvers<void>();
  let holdGrant = false;
  try {
    await page.exposeFunction(
      'pluginBrowserRequest',
      async (request: Parameters<typeof respond>[0]) => {
        if (request.method === 'settings.plugins.publicTools')
          errors.push('Unexpected anonymous request');
        if (
          request.method === 'settings.plugins.marketplace.inspect' ||
          request.method === 'settings.plugins.install' ||
          request.method === 'settings.plugins.account'
        ) {
          assert.equal('workspaceId' in request, false);
          assert.equal('sessionId' in request, false);
        }
        if (holdGrant && request.method === 'settings.plugins.mcp.read') await readGrant.promise;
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
    await byName('添加插件').click();
    await page.getByRole('menuitem', { name: '从 GitHub 添加插件' }).click();
    await page.getByPlaceholder('组织/仓库').fill('kite-test/team-notes');
    await byName('检查仓库').click();
    await detail.getByText('包含的内容', { exact: true }).click();
    await byName('查看技能 meeting-notes').click();
    const previewDialog = page.getByRole('dialog', { name: 'meeting-notes 详情' });
    await previewDialog.getByText('整理步骤', { exact: true }).waitFor();
    assert.equal(await previewDialog.getByRole('switch').count(), 0);
    assert.equal(await previewDialog.getByRole('button', { name: '立即试用' }).count(), 0);
    await screenshot('preview-skill');
    await byName('关闭技能详情').click();
    await previewDialog.waitFor({ state: 'detached' });
    await close();
    await byName('放弃更改').click();
    await byName('查看 Notion 详情').waitFor();
    if (width === 640) {
      await page.setViewportSize({ width, height: 540 });
      const catalogue = page.locator('.kite-storefront-scroll');
      const github = byName('查看 GitHub 详情');
      const listTop = await catalogue.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
        return node.scrollTop;
      });
      assert(listTop > 0, 'catalogue scrolls on short windows');
      await github.click();
      await detail.getByRole('heading', { name: 'GitHub', exact: true }).waitFor();
      await close();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('aria-label') === '查看 GitHub 详情',
      );
      assert.equal(await catalogue.evaluate((node) => node.scrollTop), listTop);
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
    const skill = byName('查看 整理会议纪要 详情');
    await skill.click();
    await detail.getByText('先整理会议结论，再按负责人列出待办。').waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await tabs.isVisible(), false);
    await page
      .locator('.session-header .breadcrumb')
      .getByRole('link', { name: '返回技能', exact: true })
      .waitFor();
    assert.equal(await detail.getByRole('link', { name: '返回技能' }).count(), 0);
    const sharedCover = await coverImage();
    assert(sharedCover?.includes('data:image/svg+xml'), 'a skill uses the bundled cover');
    const toggle = detail.getByRole('switch');
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    assert(
      await toggle.evaluate(
        (node) =>
          getComputedStyle(node).backgroundColor !==
          getComputedStyle(node.firstElementChild!).backgroundColor,
      ),
    );
    await screenshot('skill-detail');
    await byName('更多技能操作').click();
    await page.getByRole('menuitem', { name: '复制 Markdown' }).click();
    await page.waitForFunction(async () =>
      (await navigator.clipboard.readText()).includes('先整理会议结论'),
    );
    const trial = detail.getByRole('button', { name: '立即试用' });
    assert(await trial.isEnabled());
    const header = await toggle.boundingBox();
    await toggle.click();
    await detail.getByRole('switch', { checked: false }).waitFor();
    assert(await trial.isDisabled());
    await toggle.click();
    await detail.getByRole('switch', { checked: true }).waitFor();
    await detail.getByText('先整理会议结论，再按负责人列出待办。').waitFor();
    assert(await trial.isEnabled());
    assert.deepEqual(await toggle.boundingBox(), header);
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    await page.keyboard.press('Escape');
    await skill.waitFor();
    assert.equal(await skill.evaluate((node) => node === document.activeElement), true);
    assert.equal(await page.getByPlaceholder('搜索技能').inputValue(), '纪要');
    await tabs.getByRole('tab', { name: '技能', exact: true }).press('ArrowLeft');
    assert.equal(await page.getByPlaceholder('搜索插件').inputValue(), 'GitHub');
    await search.fill('');
    await byName('安装 Linear').waitFor();
    const before = await byName('查看 Linear 详情').boundingBox();
    await byName('查看 Linear 详情').hover();
    assert.deepEqual(await byName('查看 Linear 详情').boundingBox(), before);
    await byName('查看 Notion 详情').click();
    await detail.getByText('v0.1.0', { exact: true }).waitFor();
    assert.equal(await coverImage(), sharedCover, 'app examples reuse the skill cover');
    if (width === 640) {
      await page.setViewportSize({ width, height: 540 });
      const examples = detail.locator('.plugin-prompts');
      assert.equal(await examples.getByRole('button').count(), 3);
      assert(await examples.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      const tools = await detail.locator('.plugin-tools-heading').boundingBox();
      assert(tools && tools.y + tools.height < 540, 'tools are visible on a short window');
      await screenshot('compact');
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(async () => {
        for (let frame = 0; frame < 3; frame++) {
          await new Promise(requestAnimationFrame);
          const article = document.querySelectorAll('.plugin-page-editor article.plugin-entry');
          const header = document.querySelectorAll('.session-header .utility-back-link');
          const footer = document.querySelector('.plugin-detail-info > summary');
          if (
            article.length !== 1 ||
            header.length !== 1 ||
            !footer ||
            footer.getBoundingClientRect().bottom > innerHeight ||
            article[0]!.scrollTop !== 0
          )
            throw new Error('Resizing must preserve a single plugin page and its reading position');
        }
      });
    }
    const info = detail.locator('.plugin-detail-info');
    await info.getByText('来源', { exact: true }).waitFor();
    await screenshot('available');
    if (width === 640) {
      const auth = info.getByText('授权方式', { exact: true });
      await auth.scrollIntoViewIfNeeded();
      assert(await auth.evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight));
      await detail.locator('.plugin-entry').evaluate((node) => node.scrollTo(0, 0));
    }
    await info.locator('summary').hover();
    await screenshot('plugin-info');
    await info.locator('summary').click();
    assert.equal(await info.locator('dl').isVisible(), false);
    await info.locator('summary').press('Enter');
    assert(await info.locator('dl').isVisible());
    const example = detail.getByRole('button', { name: /^复制示例 / }).first();
    const exampleBounds = await example.boundingBox();
    await example.click();
    await detail.getByTitle('已复制').waitFor();
    assert.deepEqual(await example.boundingBox(), exampleBounds);
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      (await example.getAttribute('aria-label'))!.slice('复制示例 '.length),
    );
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    const nested = detail.locator('.plugin-tool-reader');
    const skillDialog = page.getByRole('dialog');
    assert.equal(await detail.locator('.plugin-skill-section').count(), 0);
    await byName('查看 Notion 的 MCP 工具').click();
    await nested.getByText('notion-search', { exact: true }).waitFor();
    assert.equal(await nested.getByText('list_issues', { exact: true }).count(), 0);
    assert.equal(await detail.getByText('示例', { exact: true }).count(), 0);
    await nested.getByText('未标注', { exact: false }).first().waitFor();
    assert.deepEqual(catalogueReads, []);
    await screenshot('public-tools');
    await page.keyboard.press('Escape');
    await nested.waitFor({ state: 'detached' });
    await detail.waitFor();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '查看 Notion 的 MCP 工具',
    );
    await close();
    await byName('安装 Linear').click();
    await detail.getByText('正在打开系统默认浏览器…').waitFor();
    await detail.getByText('v0.1.0', { exact: true }).waitFor();
    await detail.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    assert.deepEqual(operations, ['login']);
    await screenshot('installed');
    await byName('取消授权').click();
    await detail.getByText('操作已取消。').waitFor();
    assert.deepEqual(operations, ['login', 'cancel']);
    await close();
    state.authScopeUnavailable = true;
    await byName('连接 Linear').click();
    await detail.getByRole('alert').filter({ hasText: '插件安装信息已变化' }).waitFor();
    state.authScopeUnavailable = false;
    await byName('刷新连接状态').click();
    await byName('在外部浏览器授权').waitFor();
    assert.deepEqual(operations, ['login', 'cancel']);
    await close();
    await byName('安装 GitHub').click();
    const field = detail.getByLabel('个人访问令牌');
    await field.waitFor();
    await detail.getByText('公开目录', { exact: true }).waitFor();
    await byName('查看 GitHub 的 MCP 工具').click();
    await detail.getByPlaceholder('搜索工具名称和说明').fill('actions_get');
    await detail.getByText('actions_get', { exact: true }).waitFor();
    await byName('查看 GitHub 的 MCP 工具').click();
    await screenshot('github');
    await field.fill('fixture-token');
    assert.equal(await field.getAttribute('type'), 'password');
    await byName('保存令牌').click();
    await detail.getByText('已连接 GitHub', { exact: true }).waitFor();
    assert.equal(await byName('连接 GitHub').count(), 0);
    await detail.locator('.plugin-tools-heading').getByText('8', { exact: true }).waitFor();
    assert.equal(await detail.getByText('公开目录', { exact: true }).count(), 0);
    assert.ok(!(await detail.innerText()).includes('fixture-token'));
    await clearToken(page);
    await byName('确认清除').click();
    await field.waitFor();
    assert.equal(await field.inputValue(), '');
    assert.deepEqual(operations, ['login', 'cancel']);
    await close();
    await byName('已安装').click();
    await byName('查看 Linear 详情').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.deepEqual(await page.locator('.plugin-settings [role=tab]').allTextContents(), [
      '插件',
      '技能',
    ]);
    await screenshot('installed-only');
    await byName('查看 Linear 详情').click();
    await byName('在外部浏览器授权').waitFor();
    await page.getByText('v0.1.0', { exact: true }).waitFor();
    await byName('更多操作').click();
    await page.getByRole('menuitem', { name: '检查更新', exact: true }).click();
    await page.getByText('已是当前 Kite 内置的最新插件版本。').waitFor();
    assert.equal(await page.getByText(/未记录更新来源/).count(), 0);
    await screenshot('update-status');
    const panel = detail;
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
    await panel.getByText('v0.1.0', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await byName('查看 Linear 详情').waitFor();
    assert.equal(await byName('已安装').getAttribute('aria-pressed'), 'true');
    await byName('已安装').click();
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
    await quick.getByRole('button', { name: '关闭', exact: true }).click();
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
    await quick.getByText(/打开系统默认浏览器/).waitFor();
    await screenshot('consent');
    await byName('在外部浏览器授权').click();
    await byName('取消授权').waitFor();
    await screenshot('pending');
    await byName('取消授权').click();
    await quick.getByText('操作已取消。').waitFor();
    assert.deepEqual(operations, ['login', 'cancel', 'login', 'cancel']);
    await byName('在外部浏览器授权').click();
    await quick.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    const controls = quick.locator('.kite-app-controls');
    const position = await controls.boundingBox();
    // Pause both sides of the hand-off so a stale launch prompt or second button cannot flash.
    holdGrant = true;
    state.loginComplete = true;
    const connecting = quick.getByText('已授权。正在连接 Linear…');
    await quick.getByText('已授权 Linear', { exact: true }).waitFor();
    assert.equal(await connecting.count(), 0);
    assert.equal(await byName('在外部浏览器授权').count(), 0);
    assert.equal(await quick.getByText('正在打开系统默认浏览器…').count(), 0);
    assert.deepEqual(await controls.boundingBox(), position);
    readGrant.resolve();
    holdGrant = false;
    await quick.getByText('已连接 Linear').waitFor();
    assert.deepEqual(operations, ['login', 'cancel', 'login', 'cancel', 'login']);
    await screenshot('connected');
    assert.equal(await input.inputValue(), draft);
    await quick.getByRole('button', { name: '引用到对话' }).click();
    await page.locator('.prompt-editor-ink span', { hasText: '@Linear' }).waitFor();
    assert.equal(await input.inputValue(), `${draft} `);
    await screenshot('referenced');
    assert.equal(await page.evaluate(() => window.promptSendFixture.posts.length), 0);
    installBundle();
    await byName('插件').click();
    await byName('查看 team-notes 详情').click();
    await byName('查看技能 meeting-notes').waitFor();
    assert.equal(await coverImage(), sharedCover, 'installed packages reuse the skill cover');
    await screenshot('package-skills');
    const originalTop = await detail.locator('.plugin-entry').evaluate((node) => node.scrollTop);
    await byName('查看技能 meeting-notes').click();
    await page.getByRole('dialog', { name: 'meeting-notes 详情' }).waitFor();
    assert.equal(await detail.locator('.plugin-skill-body').count(), 0);
    await skillDialog.getByText('整理步骤', { exact: true }).waitFor();
    assert.equal((await skillDialog.innerText()).includes('description:'), false);
    const bounds = await skillDialog.boundingBox();
    assert(bounds && bounds.x >= 12 && bounds.x + bounds.width <= width - 12);
    assert(await skillDialog.getByRole('switch').isEnabled());
    assert(await skillDialog.getByRole('button', { name: '立即试用' }).isEnabled());
    await screenshot('package-skill-body');
    await byName('更多技能操作').click();
    await page.getByRole('menuitem', { name: '复制 Markdown' }).click();
    await page.waitForFunction(async () =>
      (await navigator.clipboard.readText()).includes('整理步骤'),
    );
    await page.keyboard.press('Escape');
    await skillDialog.waitFor({ state: 'detached' });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '查看技能 meeting-notes',
    );
    assert.equal(
      await detail.locator('.plugin-entry').evaluate((node) => node.scrollTop),
      originalTop,
    );
    await close();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === '查看 team-notes 详情',
    );
    await byName('查看 Linear 详情').click();
    await byName('查看服务技能').waitFor();
    assert.equal(await coverImage(), sharedCover, 'connected apps keep the same cover');
    assert.deepEqual(catalogueReads, ['tools', 'tools']);
    const scroller = detail.locator('.plugin-entry');
    const inspect = byName('查看 Linear 的 MCP 工具');
    await inspect.scrollIntoViewIfNeeded();
    const scrollTop = await scroller.evaluate((node) => node.scrollTop);
    await inspect.click();
    await nested.getByText('list_issues', { exact: true }).waitFor();
    const rows = nested.locator('.plugin-tool-toggle');
    const toolSearch = nested.getByRole('searchbox');
    const filters = nested.getByRole('group', { name: '按读写权限筛选' });
    assert.equal(await rows.count(), 7);
    await screenshot('tools');
    const firstTool = rows.first();
    assert(
      await firstTool
        .locator('.plugin-tool-summary')
        .evaluate((node) => node.scrollWidth > node.clientWidth),
    );
    await firstTool.click();
    await nested
      .locator('.plugin-tool-description')
      .getByText(/全部任务/)
      .waitFor();
    await screenshot('tool-expanded');
    await byName('复制工具名').click();
    await page.waitForFunction(
      async () => (await navigator.clipboard.readText()) === 'list_issues',
    );
    await firstTool.click();
    assert.equal(await firstTool.getAttribute('aria-expanded'), 'false');
    const searchTop = (await toolSearch.boundingBox())!.y;
    await filters.getByRole('button', { name: /可写/ }).click();
    assert.deepEqual(await nested.locator('.plugin-tool-name').allTextContents(), [
      'save_issue',
      'save_comment',
    ]);
    await toolSearch.fill('标题');
    assert.equal(await rows.count(), 1);
    await filters.getByRole('button', { name: /只读/ }).click();
    assert.equal((await toolSearch.boundingBox())!.y, searchTop);
    await byName('重置筛选').click();
    assert.equal(await toolSearch.inputValue(), '');
    assert.equal(await rows.count(), 7);
    await toolSearch.fill('截止日期');
    assert.equal(await rows.count(), 1);
    await toolSearch.fill('');
    const layout = await scroller.evaluate((node) => {
      const page = node.closest('.kite-plugin-page')!.getBoundingClientRect();
      const article = node.getBoundingClientRect();
      const heading = node.querySelector('.plugin-entry-heading')!.getBoundingClientRect();
      return {
        right: page.right - article.right,
        inner: article.right - heading.right,
        overflow: node.scrollWidth - node.clientWidth,
        scrollable: node.scrollHeight > node.clientHeight,
      };
    });
    assert(
      Math.abs(layout.right) < 1 && layout.inner >= 16 && layout.overflow <= 1 && layout.scrollable,
      JSON.stringify(layout),
    );
    await nested.getByText('未标注', { exact: false }).first().waitFor();
    await rows.last().click();
    assert(
      await nested
        .locator('.plugin-tool-description')
        .evaluate(
          (node) =>
            node.getBoundingClientRect().bottom <=
            node.closest('.plugin-tool-viewport')!.getBoundingClientRect().bottom + 1,
        ),
    );
    await rows.last().click();
    await filters.getByRole('button', { name: /只读/ }).click();
    await byName('加载更多工具').click();
    assert.equal(
      await filters.getByRole('button', { name: /只读/ }).getAttribute('aria-pressed'),
      'true',
    );
    await nested.getByText('last_page_tool', { exact: true }).waitFor();
    await nested.getByRole('searchbox').fill('上一页');
    assert.equal(await rows.count(), 1);
    await page.keyboard.press('Escape');
    await nested.waitFor({ state: 'detached' });
    assert.equal(await scroller.evaluate((node) => node.scrollTop), scrollTop);
    await byName('查看服务技能').click();
    await byName('查看技能 plan-my-day').waitFor();
    await byName('查看技能 plan-my-day').scrollIntoViewIfNeeded();
    await screenshot('mcp-skills');
    await byName('查看技能 plan-my-day').click();
    await byName('读取技能正文').waitFor();
    assert.deepEqual(catalogueReads, ['tools', 'tools', 'tools', 'skills']);
    await byName('读取技能正文').click();
    await skillDialog.getByText('按优先级整理', { exact: true }).waitFor();
    await screenshot('mcp-skill-body');
    await byName('关闭技能详情').click();
    await skillDialog.waitFor({ state: 'detached' });
    await byName('查看技能 project-review，动态').click();
    await byName('读取技能正文').click();
    await skillDialog.getByText('动态正文，服务未提供固定摘要。').waitFor();
    await page.keyboard.press('Escape');
    await skillDialog.waitFor({ state: 'detached' });
    assert.deepEqual(catalogueReads, ['tools', 'tools', 'tools', 'skills', 'skill', 'skill']);
    state.replaceCatalogue = true;
    await byName('刷新技能').click();
    await detail.getByText('暂时无法获取技能列表').waitFor();
    assert.equal(await byName('查看技能 plan-my-day').count(), 0);
    await byName('重试').click();
    await byName('查看技能 plan-my-day').waitFor();
    assert.deepEqual(catalogueReads.slice(-3), ['skills', 'tools', 'skills']);
    state.away = width === 640;
    state.catalogueUnavailable = width !== 640;
    await close();
    const linearCard = page.locator('[data-marketplace-entry="kite-apps:linear"]');
    await linearCard.getByText('已连接', { exact: true }).waitFor();
    const beforeSwitch = operations.slice();
    state.credentialRevision++;
    const previews = accountReads.length;
    await byName('查看 Linear 详情').click();
    await detail.getByText('已连接 Linear').waitFor();
    await detail.locator('.plugin-tools-heading').getByText('8', { exact: true }).waitFor();
    assert.equal(await byName('在当前会话连接').count(), 0);
    assert.equal(await byName('连接 Linear').count(), 0);
    assert.equal(await byName('查看服务技能').count(), 0);
    assert.equal(await detail.getByText('示例', { exact: true }).count(), 0);
    assert.equal(accountReads.length, previews + 1);
    await screenshot('other-session');
    assert.deepEqual(operations, beforeSwitch);
    await close();
    await linearCard.getByText('已连接', { exact: true }).waitFor();
    state.away = false;
    state.catalogueUnavailable = false;
    await byName('查看 Notion 详情').click();
    state.loginComplete = false;
    const beforeNotion = operations.slice();
    await byName('安装插件').click();
    await detail.getByText('请在系统默认浏览器中完成 Notion 授权。').waitFor();
    assert.deepEqual(operations, [...beforeNotion, 'login']);
    const started = operations.slice();
    await close();
    await byName('查看 Notion 详情').click();
    await byName('取消授权').waitFor();
    if (width === 640) state.unknownReadyReads = 1;
    state.loginComplete = true;
    if (width === 640) {
      await detail.getByText('已授权 Notion', { exact: true }).waitFor();
      assert.equal(await byName('连接 Notion').count(), 0);
    }
    await detail.getByText('已连接 Notion').waitFor();
    const id = [...ready].at(-1)!;
    assert.deepEqual(operations, started);
    assert.equal(await byName('连接 Notion').count(), 0);
    state.supportsRevocation = false;
    await byName('解除授权').click();
    await screenshot('unlink-confirm');
    await byName('确认解除').click();
    await detail.getByText(/已清除本机授权。Notion 不支持远程撤销/).waitFor();
    await byName('在外部浏览器授权').waitFor();
    assert.equal(await detail.getByText('已连接 Notion').count(), 0);
    assert.equal(await byName('解除授权').count(), 0);
    await screenshot('unlink-local');
    assert.deepEqual(operations, [...started, 'revoke']);
    await close();
    state.loginComplete = false;
    const beforeLegacy = operations.slice();

    const oldLogin = holdSessionRequest(id, 'mcp.auth.login');
    await byName('查看 Notion 详情').click();
    await detail.getByText('正在申请授权，如需审批请返回会话。').waitFor();
    await byName('返回会话').waitFor();
    assert.equal(await detail.getByText('正在打开系统默认浏览器…').count(), 0);
    assert.deepEqual(operations, beforeLegacy);
    await close();
    oldLogin.phase = 'cancelled';
    const original = holdSessionRequest(id, 'mcp.connect');
    await byName('查看 Notion 详情').click();
    await detail.getByText('连接申请仍在等待处理。可以先在浏览器中授权。').waitFor();
    await screenshot('existing-request');
    await byName('在外部浏览器授权').click();
    await detail.getByText('请在系统默认浏览器中完成 Notion 授权。').waitFor();
    state.loginComplete = true;
    await detail.getByText('已授权。正在连接 Notion，请在会话中查看是否有待审批的请求。').waitFor();
    assert.deepEqual(operations, [...beforeLegacy, 'login']);
    assert.equal(original.phase, 'pending');
    assert.equal(await byName('在外部浏览器授权').count(), 0);
    await close();
    original.phase = 'cancelled';
    state.loginComplete = false;
    const beforeFeishu = operations.slice();
    await byName('查看 飞书 详情').click();
    await byName('安装插件').click();
    await detail.getByText('请在系统默认浏览器中完成 飞书 授权。').waitFor();
    assert.deepEqual(operations, [...beforeFeishu, 'login']);
    await screenshot('feishu-authorize');
    await byName('取消授权').click();
    await detail.getByText('操作已取消。').waitFor();
    state.launchFailed = true;
    await byName('在外部浏览器授权').click();
    await detail.getByRole('alert').filter({ hasText: '无法打开外部浏览器' }).waitFor();
    assert.equal(await detail.getByRole('alert').count(), 1);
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
    assert.equal(await detail.getByText(/暂时无法确认结果/).count(), 1);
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
    await page.close();
    await dispose();
  }
}
