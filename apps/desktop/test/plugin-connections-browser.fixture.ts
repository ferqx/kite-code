// Isolated renderer with the real installation store. Authentication and provider replies are local fixtures.
import assert from 'node:assert/strict';
import path from 'node:path';
import { appConnectionGuides, apps as bundledApps } from '@kite-ai/plugins';
import type { NativeGoogleWorkspaceRequest } from '../src/google-workspace-bridge';
import { pluginConnectionsFixture } from './plugin-connections.fixture';
import {
  artifact,
  browser,
  server,
  verifyPrimaryButtonPress,
} from './prompt-browser-session.fixture';
import type {} from './prompt-send-browser.fixture';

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
    assert.equal(
      await page
        .locator('.native-settings-rail')
        .getByRole('button', { name: '应用', exact: true })
        .count(),
      0,
    );
    await button('关闭设置').click();
    await button('已安装').click();
    await page.getByRole('switch', { name: '启用应用 Linear' }).waitFor();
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
    // A fractional toolbar height must not move the sticky rail between long and empty lists.
    await page.setViewportSize({ width: 1680, height: 1140 });
    const zoom = await page.addStyleTag({ content: 'html { zoom: 1.5 }' });
    const rail = page.locator('.plugin-app-categories');
    await button('查看 Linear 详情').waitFor();
    const railTop = () => rail.evaluate((nav) => nav.getBoundingClientRect().top);
    const initialTop = await railTop();
    await button('已安装').click();
    await page.locator('.plugin-app-results .plugin-settings-empty').waitFor();
    assert.equal(await railTop(), initialTop);
    await button('已安装').click();
    await button('查看 Linear 详情').waitFor();
    assert.equal(await railTop(), initialTop);
    await zoom.evaluate((style) => style.parentNode?.removeChild(style));
    await page.setViewportSize({ width: 1100, height: 780 });
    await button('查看 Linear 详情').click();
    assert.equal(await page.getByRole('dialog').count(), 0);
    await detail.getByText(/授权适用于所有工作区/).waitFor();
    await button('连接').click();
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
    await appCard('linear').getByText('已安装', { exact: true }).waitFor();
    await button('试用 Linear').waitFor();
    assert.equal(await button('连接 Linear').count(), 0);
    await page.screenshot({ path: path.join(artifact, 'plugins-global-cards.png') });
    assert.equal(f.accountReads.length, 2);
    await button('连接 GitHub').click();
    await detail.getByLabel('个人访问令牌').fill('fixture-token');
    await button('连接').click();
    await detail.getByText('已保存令牌', { exact: true }).waitFor();
    assert.equal((await detail.innerText()).includes('fixture-token'), false);
    await detail.locator('.plugin-tools-heading').getByText('8', { exact: true }).waitFor();
    await close();
    await appCard('github').getByText('已安装', { exact: true }).waitFor();
    assert.equal(await button('已安装').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.getByRole('dialog').count(), 0);
    await openSwitches();
    const settings = page.locator('.kite-plugin-page .plugin-settings-installed');
    await settings.getByText('已授权', { exact: true }).waitFor();
    await settings.getByText('已保存令牌', { exact: true }).waitFor();
    for (const row of await settings.locator('.settings-list-row-trigger').all()) {
      const bounds = await row.evaluate((button) =>
        Array.from(button.children, (child) => {
          const { left, right, top, bottom } = child.getBoundingClientRect();
          return { left, right, top, bottom };
        }),
      );
      const [icon, info, status] = bounds;
      assert.ok(icon && info);
      assert.ok(icon.right < info.left && info.left - icon.right < 32, JSON.stringify(bounds));
      if (status) assert.ok(status.left >= info.right || status.top >= info.bottom);
    }
    await page.screenshot({ path: path.join(artifact, 'plugins-global-settings.png') });
    assert.equal(f.accountReads.length, 3);
    await button('已安装').click();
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
    await appCard('linear').getByText('已安装', { exact: true }).waitFor();
    await appCard('github').getByText('已安装', { exact: true }).waitFor();
    await button('查看 GitHub 详情').click();
    await detail.getByText('已保存令牌', { exact: true }).waitFor();
    await clearToken(page);
    await button('确认清除').click();
    await detail.getByLabel('个人访问令牌').waitFor();
    assert.equal(f.loggedIn.size, 0);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'revoke']);
    await close();
    await appCard('github').getByText('已安装', { exact: true }).waitFor();
    f.state.loginComplete = false;
    await button('管理 Linear').click();
    await button('在外部浏览器授权').click();
    await detail.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    await close();
    await appCard('linear').getByText('已安装', { exact: true }).waitFor();
    const reads = f.accountReads.length;
    f.completeBrowserLogin();
    await appCard('linear').getByText('已安装', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, reads);
    f.state.credentialRevision++;
    f.state.rejectCatalogue = true;
    await button('查看 Linear 详情').click();
    await button('在外部浏览器重新授权').waitFor();
    assert.equal(await detail.getByText('已授权 Linear', { exact: true }).count(), 0);
    await close();
    // The market shows installation and the available action. Reauthorization
    // is explained in the detail, and a rejected account cannot offer a trial.
    await appCard('linear').getByText('已安装', { exact: true }).waitFor();
    await button('管理 Linear').waitFor();
    assert.equal(await button('试用 Linear').count(), 0);
    assert.equal(f.accountReads.length, reads + 1);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'revoke', 'login']);
    // An account can settle while the installed view is active.
    f.state.rejectCatalogue = false;
    await button('查看 Linear 详情').click();
    await button('在外部浏览器重新授权').click();
    await page.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    await page.keyboard.press('Escape');
    await appCard('linear').getByText('已安装', { exact: true }).waitFor();
    await openSwitches();
    await settings.getByText('授权处理中', { exact: true }).waitFor();
    f.completeBrowserLogin();
    await settings.getByText('已授权', { exact: true }).waitFor();
    await button('已安装').click();
    await appCard('linear').getByText('已安装', { exact: true }).waitFor();
    assert.equal(f.accountReads.length, reads + 1);
    assert.deepEqual(f.operations, [...attempts, 'login', 'login', 'revoke', 'login', 'login']);
    assert.deepEqual(errors, []);
    // Toggling inside the installed view updates the discovery cards as well.
    for (const [enabled, status] of [
      [false, '已停用'],
      [true, '已授权'],
    ] as const) {
      await openSwitches();
      const enable = settings.getByRole('switch', { name: '启用应用 Linear', exact: true });
      assert.equal(await enable.isChecked(), !enabled);
      await enable.click();
      await settings.getByText(status, { exact: true }).first().waitFor();
      assert.equal(await enable.isChecked(), enabled);
      await button('已安装').click();
      await appCard('linear').getByText('已安装', { exact: true }).waitFor();
      await button(enabled ? '试用 Linear' : '管理 Linear').waitFor();
    }
    await page.getByRole('tab', { name: '技能', exact: true }).click();
    const skill = page.getByRole('button', { name: '查看 整理会议纪要 详情', exact: true });
    await skill.waitFor();
    for (const enabled of [false, true]) {
      await skill.click();
      const toggle = page.getByRole('switch', { name: '启用 整理会议纪要', exact: true });
      await toggle.click();
      await page
        .locator(`[role=switch][aria-label="启用 整理会议纪要"][aria-checked="${enabled}"]`)
        .waitFor();
      await page.keyboard.press('Escape');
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

export async function verifyPluginConnections(
  theme: 'light' | 'dark',
  width: number,
  focus?: 'catalogue-icons' | 'google-connect',
) {
  const {
    respond,
    state,
    operations,
    holdSessionRequest,
    ready,
    catalogueReads,
    catalogueServers,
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
  const close = () => page.getByRole('link', { name: '返回插件', exact: true }).click();
  const readGrant = Promise.withResolvers<void>();
  let holdGrant = false;
  let googleConfigured = focus === 'google-connect';
  const googleConnected = new Set<string>();
  try {
    await page.exposeFunction(
      'pluginBrowserRequest',
      async (request: Parameters<typeof respond>[0] | NativeGoogleWorkspaceRequest) => {
        if (
          request.method === 'settings.googleWorkspace.read' ||
          request.method === 'settings.googleWorkspace.import' ||
          request.method === 'settings.googleWorkspace.connect' ||
          request.method === 'settings.googleWorkspace.disconnect'
        ) {
          if (request.method === 'settings.googleWorkspace.import') googleConfigured = true;
          if (request.method === 'settings.googleWorkspace.connect')
            googleConnected.add(request.service);
          if (request.method === 'settings.googleWorkspace.disconnect')
            googleConnected.delete(request.service);
          return {
            kind: 'settings.googleWorkspace',
            configured: googleConfigured,
            clientMode: focus === 'google-connect' ? 'kite' : 'personal',
            ...(focus !== 'google-connect' && { canImportClient: true }),
            services: ['drive', 'calendar', 'docs', 'sheets', 'gmail'].map((service) => ({
              service,
              state: googleConnected.has(service) ? 'connected' : 'not_connected',
              ...(googleConnected.has(service) ? { toolCount: 2 } : {}),
            })),
          };
        }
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
    await byName('连接 Linear').waitFor();
    assert.equal(
      await page.locator('.kite-marketplace-card').count(),
      bundledApps.filter(({ retired }) => !retired).length +
        appConnectionGuides.filter((entry) => entry.googleServices?.length).length,
    );
    const cardTitle = page.locator('.kite-marketplace-card-title strong').first();
    await cardTitle.waitFor({ state: 'attached' });
    assert.deepEqual(
      await cardTitle.evaluate((node) => {
        const { fontSize, lineHeight } = getComputedStyle(node);
        return [fontSize, lineHeight];
      }),
      ['15px', '22px'],
    );
    const identity = (id: string) =>
      page.locator(`[data-marketplace-entry="kite-apps:${id}"] .kite-plugin-identity`);
    for (const id of [
      'zhihu',
      'tencent-docs',
      'feishu',
      'buffer',
      'zhipu-search',
      'maxcompute-cn',
    ]) {
      assert.equal(await identity(id).getAttribute('data-brand'), id);
      const icon = identity(id).locator('.kite-plugin-brand-icon');
      await icon.waitFor();
      assert.ok(await icon.evaluate((element) => element.getBoundingClientRect().width >= 16));
      assert.equal(await identity(id).textContent(), '');
      assert.notEqual(
        await icon.evaluate((element) => getComputedStyle(element).backgroundImage),
        'none',
      );
    }
    const panda = identity('pandadoc').locator('.kite-plugin-brand-icon');
    await panda.waitFor();
    assert.notEqual(
      await panda.evaluate((element) => getComputedStyle(element).backgroundImage),
      'none',
    );
    assert.equal(
      await identity('firecrawl').evaluate((element) => getComputedStyle(element).backgroundColor),
      'rgb(38, 38, 38)',
    );
    for (const name of ['Hugging Face', 'Pixso', '墨刀']) await byName(`连接 ${name}`).waitFor();
    for (const id of ['pixso', 'modao']) {
      const mark = identity(id).locator('.kite-plugin-brand-icon');
      await mark.waitFor();
      assert.notEqual(
        await mark.evaluate((element) => getComputedStyle(element).backgroundImage),
        'none',
      );
    }
    for (const name of [
      '腾讯云开发',
      'Intercom（美国站）',
      'Intercom（欧洲站）',
      '阿里云百炼联网搜索',
      '智谱 ZRead',
      '观测云 OWL（杭州）',
      '稿定设计',
    ]) {
      assert.equal(await byName(`连接 ${name}`).count(), 0);
    }
    assert.equal(await page.getByText('需手动接入', { exact: true }).count(), 0);
    await screenshot('catalogue-icons');
    if (focus === 'catalogue-icons') return;
    if (focus === 'google-connect') {
      await byName('连接 Google Drive').click();
      const google = detail.getByRole('region', { name: 'Google Drive 连接' });
      await google.getByRole('button', { name: '连接 Google Drive' }).waitFor();
      assert.equal(await google.getByRole('listitem').count(), 3);
      assert.equal(await google.getByRole('button', { name: '导入客户端配置' }).count(), 0);
      assert.equal(await google.getByRole('button', { name: '检查状态' }).count(), 0);
      assert.ok(!(await google.innerText()).includes('OAuth JSON'));
      await google.getByRole('button', { name: '连接 Google Docs' }).click();
      await google.getByRole('button', { name: '断开 Google Docs' }).waitFor();
      assert.equal(await google.getByRole('button', { name: '连接 Google Drive' }).count(), 1);
      assert.equal(await google.getByRole('button', { name: '连接 Google Sheets' }).count(), 1);
      assert.deepEqual(errors, []);
      await screenshot('google-connect');
      return;
    }
    for (const [slug, name] of [
      ['linear', 'Linear'],
      ['gitee', 'Gitee'],
    ]) {
      const card = page.locator(`[data-marketplace-entry="kite-apps:${slug}"]`);
      await card.getByRole('button', { name: `连接 ${name}`, exact: true }).waitFor();
      assert.doesNotMatch(await card.innerText(), /浏览器授权|需令牌|待连接/);
    }
    await page.getByPlaceholder('搜索应用').fill('GLM Coding Plan API Key');
    await byName('连接 智谱联网搜索').waitFor();
    assert.equal(await byName('连接 智谱 ZRead').count(), 0);
    assert.equal(await page.locator('.kite-marketplace-card').count(), 1);
    await page.getByPlaceholder('搜索应用').fill('');
    const brandedGitLab = page.locator(
      '[data-marketplace-entry="kite-apps:gitlab"] [data-brand="gitlab"] .kite-plugin-brand-icon',
    );
    assert.notEqual(
      await brandedGitLab.evaluate((icon) => getComputedStyle(icon).maskImage),
      'none',
    );
    const figmaCard = page.locator('[data-marketplace-entry="guide:figma"] [data-brand="figma"]');
    assert.equal(await figmaCard.count(), 0);
    const category = page.getByRole('navigation', { name: '应用分类' });
    const all = category.getByRole('button', { name: '全部分类', exact: true });
    assert.equal(
      await category.getByRole('button', { name: '地图与出行', exact: true }).count(),
      0,
    );
    const creator = category.getByRole('button', { name: '设计与内容创作', exact: true });
    const rail = await category.boundingBox();
    const grid = await page.locator('.kite-marketplace-grid').boundingBox();
    assert.ok(rail && grid);
    const categorySize = await category.evaluate((nav) => ({
      vertical: getComputedStyle(nav).display === 'grid',
      overflow: nav.scrollWidth - nav.clientWidth,
      clipped: [...nav.querySelectorAll('button')].some(
        (button) =>
          button.scrollWidth > button.clientWidth + 1 ||
          button.scrollHeight > button.clientHeight + 1,
      ),
    }));
    if (categorySize.vertical) assert.ok(categorySize.overflow <= 1);
    assert.equal(categorySize.clipped, false);
    if (width === 640) assert.ok(rail.y + rail.height <= grid.y);
    else assert.ok(rail.x + rail.width <= grid.x && rail.y < grid.y + grid.height);
    const viewport = page.locator('#plugin-directory');
    await viewport.hover({ position: { x: 310, y: 440 } });
    await page.mouse.wheel(0, 660);
    await page.waitForFunction(() => {
      const scroll = document.querySelector('#plugin-directory');
      const header = document.querySelector('.kite-marketplace-controls')?.getBoundingClientRect();
      const navigation = document.querySelector('.plugin-app-categories')?.getBoundingClientRect();
      return (
        !!scroll &&
        scroll.scrollTop >= 500 &&
        !!header &&
        !!navigation &&
        navigation.top >= header.bottom - 1 &&
        navigation.top <= header.bottom + 25
      );
    });
    await screenshot('category-pinned');
    assert.equal(await all.getAttribute('aria-pressed'), 'true');
    assert.notEqual(
      await all.evaluate((button) => getComputedStyle(button).backgroundColor),
      await creator.evaluate((button) => getComputedStyle(button).backgroundColor),
    );
    assert.ok((await creator.locator('svg[aria-hidden="true"]').count()) >= 1);
    await creator.focus();
    await creator.press('Enter');
    assert.equal(await creator.getAttribute('aria-pressed'), 'true');
    assert.equal(await all.getAttribute('aria-pressed'), 'false');
    await byName('连接 Buffer').waitFor();
    assert.equal(await byName('查看 Canva 接入指南').count(), 0);
    await byName('已安装').click();
    await page.getByText('这个分类还没有安装应用。').waitFor();
    await byName('已安装').click();
    await byName('连接 Buffer').waitFor();
    await all.click();
    await page.getByPlaceholder('搜索应用').fill('国内');
    assert.equal(await byName('查看 阿里云云效 详情').count(), 0);
    assert.equal(await byName('查看 MiniMax Coding Plan 接入指南').count(), 0);
    await byName('连接 腾讯文档').waitFor();
    assert.equal(await byName('查看 GitLab.com 详情').count(), 0);
    await page.getByPlaceholder('搜索应用').fill('');
    await screenshot('home');
    for (const name of ['Google Workspace', 'Google Docs', 'Google Sheets'])
      assert.equal(await byName(`连接 ${name}`).count(), 0);
    for (const name of ['Google Drive', 'Google Calendar', 'Gmail'])
      await byName(`连接 ${name}`).waitFor();
    await byName('连接 Google Drive').click();
    const googlePanel = detail.getByRole('region', { name: 'Google Drive 连接' });
    await googlePanel.getByRole('button', { name: '导入客户端配置' }).waitFor();
    assert.equal(await googlePanel.getByRole('listitem').count(), 0);
    assert.equal(await googlePanel.getByRole('button', { name: '检查状态' }).count(), 0);
    await googlePanel.getByRole('button', { name: '导入客户端配置' }).click();
    await googlePanel.getByText('各项服务单独授权，可分别断开。').waitFor();
    assert.equal(await googlePanel.getByRole('listitem').count(), 3);
    const googleRow = googlePanel.getByRole('listitem').first();
    assert.equal(await googleRow.evaluate((row) => getComputedStyle(row).display), 'flex');
    assert.equal(
      await googlePanel.getByRole('list').evaluate((list) => getComputedStyle(list).listStyleType),
      'none',
    );
    assert.equal(await googlePanel.getByText('未连接', { exact: true }).count(), 3);
    await googlePanel.getByRole('button', { name: '连接 Google Docs' }).click();
    await googlePanel.getByRole('button', { name: '断开 Google Docs' }).waitFor();
    await googlePanel.getByRole('button', { name: '连接 Google Sheets' }).click();
    await googlePanel.getByRole('button', { name: '断开 Google Sheets' }).waitFor();
    await googlePanel.getByRole('button', { name: '断开 Google Docs' }).click();
    await googlePanel.getByRole('button', { name: '连接 Google Docs' }).waitFor();
    assert.equal(await googlePanel.getByRole('button', { name: '断开 Google Sheets' }).count(), 1);
    await screenshot('google-drive-connection');
    await close();
    await byName('连接 Gmail').click();
    const gmailPanel = detail.getByRole('region', { name: 'Gmail 连接' });
    await gmailPanel.getByText('未连接', { exact: true }).waitFor();
    assert.equal(await gmailPanel.getByRole('listitem').count(), 1);
    assert.equal(await gmailPanel.getByRole('button', { name: '导入客户端配置' }).count(), 0);
    await gmailPanel.getByRole('button', { name: '连接 Gmail' }).click();
    await gmailPanel.getByRole('button', { name: '断开 Gmail' }).waitFor();
    await screenshot('gmail-connection');
    await close();
    await byName('连接 Google Calendar').click();
    const calendarPanel = detail.getByRole('region', { name: 'Google Calendar 连接' });
    await calendarPanel.getByText('未连接', { exact: true }).waitFor();
    assert.equal(await calendarPanel.getByRole('listitem').count(), 1);
    assert.deepEqual([...googleConnected].sort(), ['gmail', 'sheets']);
    await close();
    await byName('添加插件').click();
    assert.equal(await page.getByRole('menu').count(), 0);
    const addDialog = page.locator('.plugin-add-dialog');
    await addDialog.waitFor();
    assert.equal(await detail.locator('form').count(), 0);
    assert.equal(
      await addDialog
        .getByRole('textbox', { name: '仓库地址', exact: true })
        .evaluate((field) => field.ownerDocument.activeElement === field),
      true,
    );
    assert.equal(
      await addDialog
        .getByRole('textbox', { name: '仓库地址', exact: true })
        .getAttribute('placeholder'),
      '仓库链接或 owner/repo',
    );
    await screenshot('github-plugin-placeholder');
    await addDialog.getByRole('button', { name: '指定版本', exact: true }).click();
    await addDialog.getByText(/留空使用默认分支/).waitFor();
    await addDialog.getByRole('button', { name: '指定版本', exact: true }).click();
    await addDialog
      .getByRole('textbox', { name: '仓库地址', exact: true })
      .fill('kite-test/team-notes');
    await screenshot('github-plugin-source');
    await addDialog.getByRole('button', { name: '检查仓库' }).click();
    await addDialog.getByRole('heading', { name: 'team-notes' }).waitFor();
    assert.equal(
      await addDialog.getByRole('textbox', { name: '仓库地址', exact: true }).count(),
      0,
    );
    await screenshot('github-plugin-preview');
    await addDialog.getByText('包含的内容', { exact: true }).click();
    await byName('查看技能 meeting-notes').click();
    const previewDialog = page.getByRole('dialog', { name: 'meeting-notes 详情' });
    await previewDialog.getByText('整理步骤', { exact: true }).waitFor();
    assert.equal(await previewDialog.getByRole('switch').count(), 0);
    assert.equal(await previewDialog.getByRole('button', { name: '立即试用' }).count(), 0);
    await screenshot('preview-skill');
    await byName('关闭技能详情').click();
    await previewDialog.waitFor({ state: 'detached' });
    const promptLayout = (dialog: Element) => {
      const style = getComputedStyle(dialog);
      const title = getComputedStyle(dialog.querySelector('.dialog-title')!);
      if (title.userSelect !== 'text') throw Error('Dialog title cannot be selected');
      return {
        width: style.width,
        padding: style.padding,
        gap: style.rowGap,
        title: title.fontSize,
        icon: title.getPropertyValue('--dialog-title-icon-size'),
        button: getComputedStyle(dialog.querySelector('.dialog-footer > button')!).height,
      };
    };
    const previewLayout = await addDialog.evaluate(promptLayout);
    await addDialog.getByRole('button', { name: '取消', exact: true }).click();
    const discard = page.locator('.native-settings-discard');
    const discardLayout = await discard.evaluate(promptLayout);
    assert.equal(discardLayout.width, '420px');
    assert.equal(discardLayout.title, '18px');
    assert.equal(discardLayout.title, previewLayout.title);
    assert.equal(discardLayout.button, previewLayout.button);
    assert.equal(await discard.locator('.dialog-title svg').count(), 0);
    assert(await discard.getByRole('button', { name: '关闭', exact: true }).isVisible());
    assert(await byName('继续编辑').evaluate((button) => document.activeElement === button));
    await byName('继续编辑').click();
    await addDialog.getByRole('button', { name: '修改来源' }).click();
    assert.equal(
      await addDialog.getByRole('textbox', { name: '仓库地址', exact: true }).inputValue(),
      'kite-test/team-notes',
    );
    await page.keyboard.press('Escape');
    await byName('放弃更改').click();
    await addDialog.waitFor({ state: 'detached' });
    assert.equal(
      await byName('添加插件').evaluate((button) => button.ownerDocument.activeElement === button),
      true,
    );
    await byName('查看 Notion 详情').waitFor();
    if (width === 640) {
      await page.setViewportSize({ width, height: 540 });
      const catalogue = page.locator('.kite-storefront-scroll');
      const github = byName('查看 GitHub 详情');
      assert(await catalogue.evaluate((node) => node.scrollHeight > node.clientHeight));
      await github.scrollIntoViewIfNeeded();
      const listTop = await catalogue.evaluate((node) => node.scrollTop);
      await github.click();
      await detail.getByRole('heading', { name: 'GitHub', exact: true }).waitFor();
      await close();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('aria-label') === '查看 GitHub 详情',
      );
      assert.equal(await catalogue.evaluate((node) => node.scrollTop), listTop);
      await byName('连接 GitHub').focus();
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
    const search = page.getByPlaceholder('搜索应用');
    await search.fill('GitHub');
    await byName('连接 Linear').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.kite-marketplace-card').count(), 1);
    const tabs = page.getByRole('tablist', { name: '插件分类' });
    assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['应用', '技能', 'MCP']);
    await tabs.getByRole('tab', { name: '应用', exact: true }).press('ArrowRight');
    await byName('查看 整理会议纪要 详情').waitFor();
    const addSkill = byName('添加技能');
    assert.equal(await addSkill.locator('svg').count(), 1, 'skill action has no hidden chevron');
    await page.getByPlaceholder('搜索技能').fill('纪要');
    await addSkill.click();
    const recommend = page.getByRole('menuitem', { name: '按需求推荐技能' });
    await recommend.waitFor();
    await page.getByRole('menuitem', { name: '从本地导入' }).waitFor();
    await screenshot('skills-add');
    await page.keyboard.press('Escape');
    await recommend.waitFor({ state: 'hidden' });
    assert.equal(await page.getByPlaceholder('搜索技能').inputValue(), '纪要');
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
    assert.equal(await trial.getAttribute('data-slot'), 'button');
    assert.equal(await trial.getAttribute('data-variant'), 'default');
    assert(
      await trial.evaluate((button) => {
        const style = getComputedStyle(button);
        return style.borderRadius === style.getPropertyValue('--button-radius').trim();
      }),
      'the skill trial action uses the shared button radius',
    );
    await verifyPrimaryButtonPress(trial);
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
    assert.equal(await page.getByPlaceholder('搜索应用').inputValue(), 'GitHub');
    await search.fill('');
    await byName('连接 Linear').waitFor();
    await byName('查看 Linear 详情').scrollIntoViewIfNeeded();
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
    await byName('连接 Linear').click();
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
    await byName('连接 GitHub').click();
    const field = detail.getByLabel('个人访问令牌');
    await field.waitFor();
    await detail.getByText('公开目录', { exact: true }).waitFor();
    await byName('查看 GitHub 的 MCP 工具').click();
    await detail.getByPlaceholder('搜索工具名称和说明').fill('actions_get');
    await detail.getByText('actions_get', { exact: true }).waitFor();
    await byName('查看 GitHub 的 MCP 工具').click();
    await screenshot('github');
    assert.equal(await byName('连接').isEnabled(), false);
    await field.fill('fixture-token');
    assert.equal(await field.getAttribute('type'), 'password');
    await byName('连接').click();
    await detail.getByText('已连接 GitHub', { exact: true }).waitFor();
    assert.equal(await byName('连接 GitHub').count(), 0);
    await detail.locator('.plugin-tools-heading').getByText('8', { exact: true }).waitFor();
    assert.equal(await detail.getByText('公开目录', { exact: true }).count(), 0);
    assert.ok(!(await detail.innerText()).includes('fixture-token'));
    const [github] = ready;
    assert.ok(github);
    assert.deepEqual(catalogueServers, [github]);
    assert.deepEqual(catalogueReads, ['tools']);
    await clearToken(page);
    await byName('确认清除').click();
    await field.waitFor();
    assert.equal(await field.inputValue(), '');
    assert.deepEqual(operations, ['login', 'cancel']);
    await close();
    await byName('查看 Linear 详情').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.deepEqual(await page.locator('.plugin-settings [role=tab]').allTextContents(), [
      '应用',
      '技能',
      'MCP',
    ]);
    await screenshot('storefront-after-install');
    await byName('查看 Linear 详情').click();
    await byName('在外部浏览器授权').waitFor();
    await page.getByText('v0.1.0', { exact: true }).waitFor();
    assert.equal(await byName('更多操作').count(), 0);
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
    assert.equal(await byName('已安装').getAttribute('aria-pressed'), 'false');
    await byName('Session A').click();
    assert.equal(await input.inputValue(), '待整理的需求');
    const draft = '待整理的需求 @Linear';
    await input.fill(draft);
    await page.getByText('暂无匹配项', { exact: true }).waitFor();
    assert.equal(await page.getByRole('option', { name: /Linear/ }).count(), 0);
    assert.equal(await page.getByText('待连接的插件').count(), 0);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await input.inputValue(), draft);
    await screenshot('mentions');
    await input.press('Escape');
    await byName('插件').click();
    await byName('查看 Linear 详情').click();
    await byName('在外部浏览器授权').click();
    await byName('取消授权').click();
    await detail.getByText('操作已取消。').waitFor();
    assert.deepEqual(operations, ['login', 'cancel', 'login', 'cancel']);
    await byName('在外部浏览器授权').click();
    await detail.getByText('请在系统默认浏览器中完成 Linear 授权。').waitFor();
    holdGrant = true;
    state.loginComplete = true;
    await detail.getByText('已授权 Linear', { exact: true }).waitFor();
    assert.equal(await byName('在外部浏览器授权').count(), 0);
    assert.equal(await detail.getByText('正在打开系统默认浏览器…').count(), 0);
    readGrant.resolve();
    holdGrant = false;
    await detail.getByText('已连接 Linear').waitFor();
    assert.deepEqual(operations, ['login', 'cancel', 'login', 'cancel', 'login']);
    const [linear] = ready;
    assert.ok(linear && linear !== github);
    const linearReads = () => catalogueReads.filter((_, i) => catalogueServers[i] === linear);
    await screenshot('connected');
    await close();
    await byName('Session A').click();
    assert.equal(await input.inputValue(), draft);
    await input.fill('待整理的需求 ');
    await input.fill(draft);
    await page.getByRole('option', { name: /Linear/ }).waitFor();
    await input.press('Enter');
    await page.locator('.prompt-editor-ink span', { hasText: '@Linear' }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await input.inputValue(), `${draft} `);
    assert.deepEqual(catalogueServers, [github, linear]);
    assert.deepEqual(linearReads(), ['tools']);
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
    assert.deepEqual(catalogueServers, [github, linear, linear]);
    assert.deepEqual(linearReads(), ['tools', 'tools']);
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
    assert.deepEqual(linearReads(), ['tools', 'tools', 'tools', 'skills']);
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
    assert.deepEqual(linearReads(), ['tools', 'tools', 'tools', 'skills', 'skill', 'skill']);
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
    await byName('连接').click();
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
    await byName('连接').click();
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
    await close();
    await category.getByRole('button', { name: '项目管理', exact: true }).click();
    const todoistCard = page.locator('[data-marketplace-entry="kite-apps:todoist"]');
    assert.equal(await todoistCard.getByText('浏览器授权', { exact: true }).count(), 0);
    const todoistMark = todoistCard.locator('[data-brand="todoist"] .kite-plugin-brand-icon');
    assert.match(await todoistMark.evaluate((node) => getComputedStyle(node).maskImage), /^url\(/);
    await todoistCard.getByText(/官方授权包含任务读写权限/).waitFor();
    await category.getByRole('button', { name: '开发工具', exact: true }).click();
    await byName('连接 Gitee').waitFor();
    await category.getByRole('button', { name: '云服务与运维', exact: true }).click();
    const renderCard = page.locator('.kite-marketplace-card').filter({
      has: byName('连接 Render'),
    });
    const renderIcon = renderCard.locator('[data-brand="render"] .kite-plugin-brand-icon');
    await renderIcon.waitFor();
    assert.match(await renderIcon.evaluate((node) => getComputedStyle(node).maskImage), /^url\(/);
    await byName('连接 Render').click();
    const renderKey = detail.getByLabel('Render 工作空间 API Key', { exact: true });
    await renderKey.waitFor();
    assert.equal(await renderKey.getAttribute('type'), 'password');
    assert.equal(await byName('连接').isEnabled(), false);
    await close();
    assert.equal(await byName('配置 观测云 OWL（杭州）').count(), 0);
    const research = category.getByRole('button', { name: '搜索与调研', exact: true });
    await research.click();
    await byName('连接 智谱联网搜索').waitFor();
    await byName('连接 Perplexity').waitFor();
    assert.equal(await byName('配置 阿里云百炼联网搜索').count(), 0);
    await byName('连接 Tavily').click();
    const tavilyKey = detail.getByLabel('Tavily API Key', { exact: true });
    await tavilyKey.waitFor();
    assert.equal(await tavilyKey.getAttribute('type'), 'password');
    assert.equal(await byName('连接').isEnabled(), false);
    await close();
    await byName('连接 Firecrawl').click();
    const firecrawlKey = detail.getByLabel('API Key', { exact: true });
    await firecrawlKey.waitFor();
    assert.equal(await firecrawlKey.getAttribute('type'), 'password');
    assert.equal(
      await detail.getByRole('link', { name: '获取令牌' }).getAttribute('href'),
      'https://docs.firecrawl.dev/mcp-server',
    );
    assert.equal(await byName('连接').isEnabled(), false);
    await screenshot('firecrawl-api-key');
    state.rejectTokenSave = true;
    await firecrawlKey.fill('fixture-token');
    await byName('连接').click();
    await detail
      .getByRole('alert')
      .filter({ hasText: /系统凭据/ })
      .waitFor();
    assert.equal(await firecrawlKey.inputValue(), 'fixture-token');
    await close();
    await byName('已安装').click();
    assert.equal(await byName('管理应用 Firecrawl').count(), 0);
    await byName('已安装').click();
    await byName('连接 Firecrawl').click();
    state.rejectTokenSave = false;
    await firecrawlKey.fill('fixture-token');
    await byName('连接').click();
    await detail.getByText('已连接 Firecrawl', { exact: true }).waitFor();
    assert.ok(!(await detail.innerText()).includes('fixture-token'));
    await close();
    await byName('已安装').click();
    await byName('管理应用 Firecrawl').waitFor();
    await byName('已安装').click();
    await all.click();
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

export async function verifyTokenInstallationForm() {
  const f = await pluginConnectionsFixture(true);
  f.state.sessionUnavailable = true;
  const page = await browser.newPage({ viewport: { width: 1100, height: 780 } });
  const detail = page.locator('.plugin-page-editor');
  const operations: string[] = [];
  const saved: string[] = [],
    cancelled: string[] = [];
  page.setDefaultTimeout(8000);
  try {
    await page.exposeFunction(
      'pluginBrowserRequest',
      async (request: Parameters<typeof f.respond>[0]) => {
        operations.push(request.method);
        if (request.method === 'settings.plugins.account') {
          if (request.operation === 'save' && request.attemptId) saved.push(request.attemptId);
          if (request.operation === 'cancelConnection') cancelled.push(request.attemptId);
        }
        return f.respond(request);
      },
    );
    await page.goto(
      new URL('?references&plugin-connections&empty-plugin-profile', server.url).toString(),
    );
    await page.getByRole('button', { name: '插件', exact: true }).click();
    await page.getByRole('button', { name: '连接 Memos', exact: true }).click();
    const field = detail.getByLabel('Memos Access Token', { exact: true });
    const install = detail
      .locator('.plugin-entry-heading .plugin-entry-actions')
      .getByRole('button', { name: '连接', exact: true });
    await field.waitFor();
    assert.equal(await detail.locator('form button[type=submit]').count(), 0);
    await page.screenshot({ path: path.join(artifact, 'token-install-heading.png') });
    assert.equal(await install.isEnabled(), false);
    await field.fill('bad value');
    assert.equal(await install.isEnabled(), false);
    assert.equal(operations.includes('settings.plugins.install'), false);
    await detail.getByLabel('服务地址', { exact: true }).fill('https://example.org/mcp');
    await field.fill('fixture-token');
    f.state.expectedSecret = 'https://example.org/mcp|fixture-token';
    f.state.rejectTokenSave = true;
    await install.click();
    await detail
      .getByRole('alert')
      .filter({ hasText: /系统凭据/ })
      .waitFor();
    assert.equal(await field.inputValue(), 'fixture-token');
    assert.equal(await detail.getByRole('button', { name: '保存令牌' }).count(), 0);
    f.state.rejectTokenSave = false;
    f.state.holdTokenConnection = true;
    await page.clock.install();
    await install.click();
    await install.getByRole('timer').waitFor();
    await page.waitForFunction(
      () => document.querySelector('[role="timer"]')?.textContent === '59s',
    );
    assert(await install.isDisabled());
    await page.clock.fastForward(59000);
    const timeout = page
      .locator('.native-toast-card')
      .getByText('连接超时，请检查令牌和网络后重试。', { exact: true });
    await timeout.waitFor();
    assert.equal(await timeout.count(), 1);
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.equal(await install.getByRole('timer').count(), 0);
    assert(await install.isEnabled());
    assert.deepEqual(cancelled, [saved[1]]);
    await page.screenshot({ path: path.join(artifact, 'token-timeout-toast.png') });
    assert.equal(await field.inputValue(), 'fixture-token');
    await install.click();
    await install.getByRole('timer').waitFor();
    await page.waitForFunction(
      () => document.querySelector('[role="timer"]')?.textContent === '59s',
    );
    await page.getByRole('link', { name: '返回插件', exact: true }).click();
    await field.waitFor({ state: 'detached' });
    await page.clock.fastForward(61000);
    assert.deepEqual(cancelled, [saved[1], saved[2]]);
    assert.equal(await timeout.count(), 0);
    f.state.holdTokenConnection = false;
    await page.getByRole('button', { name: '连接 Memos', exact: true }).click();
    await detail.getByLabel('服务地址', { exact: true }).fill('https://example.org/mcp');
    await field.fill('fixture-token');
    await install.click();
    await field.waitFor({ state: 'detached' });
    await detail.getByRole('heading', { name: 'Memos', exact: true }).waitFor();
    assert.equal(operations.filter((method) => method === 'settings.plugins.install').length, 1);
    assert.equal(operations.includes('settings.plugins.mcp.submit'), false);
    await page.getByRole('link', { name: '返回插件', exact: true }).click();
    await page.getByRole('button', { name: '已安装', exact: true }).click();
    await page.getByRole('button', { name: '管理应用 Memos', exact: true }).waitFor();
    await page.screenshot({ path: path.join(artifact, 'token-install-done.png') });
  } catch (error) {
    console.error(await detail.innerText().catch(() => ''), operations);
    throw error;
  } finally {
    await page.close();
    await f.close();
  }
}
