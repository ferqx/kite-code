import assert from 'node:assert/strict';
import path from 'node:path';
import { type Browser, expect, type Locator, type Page } from 'playwright/test';
import type {} from './session-shell-browser.fixture';
import { measureControlAlignment } from './session-shell-geometry.fixture';

async function expectNavigationAlignment(buttons: Locator) {
  const rows = await measureControlAlignment(buttons);
  assert.ok(rows.length > 0);
  const baselineOffset = rows[0]!.baselineOffset;
  for (const row of rows) {
    assert.equal(row.icons.length, 1, `${row.label} icon count`);
    assert.equal(row.icons[0]!.width, 14, `${row.label} icon size`);
    assert.ok(Math.abs(row.icons[0]!.offset) < 0.1, `${row.label} icon center`);
    assert.ok(Math.abs(row.labelOffset) < 0.1, `${row.label} label center`);
    assert.ok(Math.abs(row.baselineOffset - baselineOffset) < 0.02, `${row.label} label baseline`);
  }
  return rows.map(({ label }) => label);
}

export async function verifySidebarNavigationState(browser: Pick<Browser, 'newPage'>, url: string) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 750 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${url}?page-navigation=windows&worktree-navigation&manage-sessions`);
    const title = page.locator('.session-header .breadcrumb strong');
    const taskTitle = page.getByRole('heading', { name: '定时任务', exact: true });
    const project = (name: string | RegExp) => page.locator('.space-row').filter({ hasText: name });
    const worktree = project('Worktree project');
    const workspace = project(/^Workspace$/);
    const tasks = page.getByRole('button', { name: '定时任务', exact: true });
    const session = (name: string) => page.getByRole('button', { name, exact: true });
    const back = page.getByRole('button', { name: '后退', exact: true });
    const draft = page.locator('.composer [role="textbox"]');
    const tabs = page.getByRole('button', { name: '浏览面板', exact: true });
    const strip = page.getByRole('tablist', { name: '浏览面板标签页' });
    const details = page.locator('#details');
    const viewport = page.locator('.conversation-viewport');
    const userMessage = viewport.getByRole('article', { name: '用户消息' });
    const observe = () =>
      page.evaluate(async () => {
        for (let frame = 0; frame < 8; frame++) await new Promise(requestAnimationFrame);
      });
    await expect(title).toHaveText('Session A');
    await expect(draft).toBeEditable();
    await draft.fill('Sidebar navigation draft A');
    await page.waitForFunction(() =>
      window.sessionShellFixture.requests.some(
        (request) =>
          request.method === 'draft.write' && request.content === 'Sidebar navigation draft A',
      ),
    );

    const monitor = await page.evaluateHandle(() => {
      const directory = document.querySelector(
        '.workspace-directory [data-slot="scroll-area-viewport"]',
      );
      const frames = [] as Array<{
        title: string;
        projects: (string | null)[];
        sameDirectory: boolean;
        detailsWidth: number;
        expanded: string | null | undefined;
        selectedTab: string | null | undefined;
        messages: (string | null)[];
        draft: string | null | undefined;
        scroll: number | undefined;
      }>;
      let frame = 0;
      const capture = () => {
        frames.push({
          title:
            document.querySelector('.scheduled-page h1, .session-header .breadcrumb strong')
              ?.textContent ?? '',
          projects: Array.from(document.querySelectorAll('.space-row'), (row) =>
            row.getAttribute('aria-expanded'),
          ),
          sameDirectory:
            directory ===
            document.querySelector('.workspace-directory [data-slot="scroll-area-viewport"]'),
          detailsWidth: document.querySelector('#details')!.getBoundingClientRect().width,
          expanded: document.querySelector('.session-tabs-toggle')?.getAttribute('aria-expanded'),
          selectedTab: document.querySelector(
            '#session-tabs:not([hidden]) [role="tab"][aria-selected="true"]',
          )?.textContent,
          messages: Array.from(
            document.querySelectorAll('.conversation-viewport [aria-label="用户消息"] p'),
            (row) => row.textContent,
          ),
          draft: document.querySelector('.composer [role="textbox"]')?.textContent,
          scroll: document.querySelector('.conversation-viewport')?.scrollTop,
        });
        frame = requestAnimationFrame(capture);
      };
      frame = requestAnimationFrame(capture);
      return { frames, stop: () => cancelAnimationFrame(frame) };
    });

    await worktree.click();
    await tasks.click();
    await expect(taskTitle).toBeVisible();
    await expect(title).toHaveCount(0);
    await expect(worktree).toHaveAttribute('aria-expanded', 'false', { timeout: 1500 });
    await expect(workspace).toHaveAttribute('aria-expanded', 'true');
    await observe();
    await back.click();
    await expect(title).toHaveText('Session A');
    await expect(draft).toBeEditable();
    await expect(draft).toHaveText('Sidebar navigation draft A');
    await expect(worktree).toHaveAttribute('aria-expanded', 'false');
    await worktree.click();

    await tabs.click();
    await expect(strip.getByRole('tab')).toHaveCount(1);
    const addPage = page.getByRole('button', { name: '新建标签页', exact: true });
    const closeBrowse = page.getByRole('button', { name: '关闭浏览面板', exact: true });
    const divider = page.locator('.session-tabs-heading .session-dock-action-divider');
    const [addBounds, closeBounds, dividerBounds] = await Promise.all([
      addPage.boundingBox(),
      closeBrowse.boundingBox(),
      divider.boundingBox(),
    ]);
    assert.ok(addBounds && closeBounds && dividerBounds);
    assert.ok(addBounds.x + addBounds.width < dividerBounds.x);
    assert.ok(dividerBounds.x + dividerBounds.width < closeBounds.x);
    await addPage.click();
    await expect(strip.getByRole('tab')).toHaveCount(2);
    await expect(strip.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
    const tabIdentity = async () =>
      (await strip.getByRole('tab').nth(1).getAttribute('id'))?.split('-trigger-').at(-1);
    const activeTab = await tabIdentity();
    await viewport.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(viewport).toHaveJSProperty('scrollTop', 0);
    const switchStart = await monitor.evaluate(({ frames }) => frames.length);
    await page.evaluate(() => window.sessionShellFixture.hold());
    await session('Session B').click();
    await expect(title).toHaveText('Session B');
    await page.waitForFunction(() => window.sessionShellFixture.pending('selection') === 1);
    await expect
      .poll(() => details.evaluate((node) => node.getBoundingClientRect().width), { timeout: 1500 })
      .toBe(0);
    await expect(strip).toBeHidden();
    await observe();
    await page.evaluate(() => window.sessionShellFixture.resume());
    await expect(draft).toBeEditable();
    await expect(userMessage.getByText('Question b', { exact: true })).toBeVisible();

    await page.evaluate(() => window.sessionShellFixture.hold());
    await session('Session A').click();
    await expect(title).toHaveText('Session A');
    await page.waitForFunction(() => window.sessionShellFixture.pending('selection') === 1);
    await expect(tabs).toHaveAttribute('aria-expanded', 'true', { timeout: 1500 });
    await expect(draft).toHaveText('Sidebar navigation draft A');
    await observe();
    await page.evaluate(() => window.sessionShellFixture.resume());
    await expect(draft).toBeEditable();
    await expect(strip.getByRole('tab')).toHaveCount(2);
    assert.ok(activeTab?.startsWith('browser-'));
    assert.equal(await tabIdentity(), activeTab);
    await expect(strip.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(viewport).toHaveJSProperty('scrollTop', 0);

    const frames = await monitor.evaluate(({ frames }) => frames);
    const scheduled = frames.filter((frame) => frame.title === '定时任务');
    const switched = frames.slice(switchStart);
    const sessionB = switched.filter((frame) => frame.title === 'Session B');
    const returned = switched
      .slice(switched.findIndex((frame) => frame.title === 'Session B'))
      .filter((frame) => frame.title === 'Session A');
    assert.ok(scheduled.length >= 8 && sessionB.length >= 8 && returned.length >= 8);
    assert.ok(frames.every((frame) => frame.sameDirectory));
    assert.ok(scheduled.every((frame) => frame.projects.includes('false')));
    assert.ok(
      sessionB.every(
        (frame) =>
          frame.detailsWidth === 0 &&
          frame.expanded === 'false' &&
          !frame.selectedTab &&
          frame.messages.length <= 1 &&
          frame.messages.every((text) => text === 'Question b'),
      ),
      JSON.stringify(sessionB),
    );
    assert.ok(
      returned.every(
        (frame) =>
          frame.detailsWidth > 0 &&
          frame.expanded === 'true' &&
          frame.messages.length === 1 &&
          frame.messages[0] === 'Question a' &&
          frame.draft === 'Sidebar navigation draft A' &&
          frame.scroll === 0,
      ),
      JSON.stringify(returned),
    );

    await closeBrowse.click();
    await expect(tabs).toHaveAttribute('aria-expanded', 'false');
    await expect(tabs).toBeFocused();
    await tasks.click();
    await expect(taskTitle).toBeVisible();
    await expect(title).toHaveCount(0);
    await back.click();
    await expect(title).toHaveText('Session A');
    await expect(tabs).toHaveAttribute('aria-expanded', 'false');
    await expect(draft).toBeEditable();
    await tabs.click();
    await expect(strip.getByRole('tab')).toHaveCount(2);
    assert.equal(await tabIdentity(), activeTab);

    const changes = page.getByRole('button', { name: '变更', exact: true });
    const changesPanel = page.getByRole('complementary', { name: '变更', exact: true });
    await changes.click();
    await expect(changesPanel).toBeVisible();
    await expect(strip).toBeVisible();
    assert.equal(await tabIdentity(), activeTab);
    const panelDivider = page.getByRole('separator', { name: '调整变更面板高度' });
    await expect(panelDivider).toBeVisible();
    await changesPanel.getByRole('button', { name: '关闭变更', exact: true }).click();
    await expect(changesPanel).toBeHidden();
    await expect(strip).toBeVisible();
    assert.equal(await tabIdentity(), activeTab);
    await closeBrowse.click();
    await expect(strip).toBeHidden();

    // A standalone Changes dock opens wide. With Browse already open its 320px
    // allocation is intentionally preserved and cannot shrink further.
    await changes.click();
    await expect(changesPanel).toBeVisible();
    await expect(strip).toBeHidden();
    await observe();
    const handle = page.getByRole('separator', { name: '会话详情栏宽度' });
    const initialWidth = await details.evaluate((node) => node.getBoundingClientRect().width);
    const bounds = (await handle.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 100);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 110, bounds.y + 100, { steps: 8 });
    await page.mouse.up();
    const width = await details.evaluate((node) => node.getBoundingClientRect().width);
    assert.ok(width > 320 && initialWidth - width > 50, JSON.stringify({ initialWidth, width }));

    await session('Session B').click();
    await expect(draft).toBeEditable();
    await tabs.click();
    await expect(strip).toBeVisible();
    const widthStart = await monitor.evaluate(({ frames }) => frames.length);
    for (const name of ['Session A', 'Session B', 'Session A']) {
      await page.evaluate(() => window.sessionShellFixture.hold());
      await session(name).click();
      await expect(title).toHaveText(name);
      await page.waitForFunction(() => window.sessionShellFixture.pending('selection') === 1);
      await observe();
      await page.evaluate(() => window.sessionShellFixture.resume());
      await expect(draft).toBeEditable();
      await observe();
    }
    const widthFrames = await monitor.evaluate(({ frames, stop }, start) => {
      stop();
      return frames.slice(start).map(({ title, detailsWidth }) => ({ title, detailsWidth }));
    }, widthStart);
    assert.ok(widthFrames.length >= 24);
    assert.ok(
      widthFrames.every((frame) => Math.abs(frame.detailsWidth - width) < 1),
      JSON.stringify({ width, widthFrames }),
    );
    await expect(changesPanel).toBeVisible();
    const dockWidth = () => details.evaluate((node) => node.getBoundingClientRect().width);
    await page.setViewportSize({ width: 900, height: 750 });
    await expect.poll(dockWidth).toBeLessThan(width - 50);
    await expect(changesPanel).toBeVisible();
    await page.setViewportSize({ width: 820, height: 750 });
    await expect.poll(dockWidth).toBe(0);
    await expect(changesPanel).toBeHidden();
    await page.setViewportSize({ width: 1200, height: 750 });
    await expect.poll(async () => Math.abs((await dockWidth()) - width)).toBeLessThan(1);
    await expect(changesPanel).toBeVisible();
    await expect(draft).toHaveText('Sidebar navigation draft A');
    assert.deepEqual(errors, []);
    return {
      case: 'sidebar navigation state',
      frames: frames.length,
      scheduled: scheduled.length,
      sessionB: sessionB.length,
      returned: returned.length,
      width,
      widthFrames: widthFrames.length,
    };
  } finally {
    await page.close();
  }
}

export async function verifyScheduledTaskLayout(browser: Browser, url: string, artifact: string) {
  const cases = [];
  for (const platform of ['macos', 'windows'] as const) {
    const page = await browser.newPage({
      viewport: { width: 972, height: 780 },
      colorScheme: platform === 'macos' ? 'dark' : 'light',
      locale: 'zh-CN',
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.goto(`${url}?page-navigation=${platform}&utility-layout&scheduled-layout`);
      await page.getByRole('button', { name: '定时任务', exact: true }).click();
      const list = page.getByRole('region', { name: '定时任务列表' });
      const card = list.getByRole('article', { name: '每周报告', exact: true });
      const search = page.getByRole('searchbox', { name: '搜索定时任务' });
      await search.fill('每周报告');
      await expect(list.getByRole('article')).toHaveCount(1);
      await expect(card.getByText(/^下次 /)).toBeVisible();
      await expect(card.getByText('已完成')).toHaveCount(0);
      await expect(card.getByText('1 次运行')).toBeVisible();
      const dot = card.locator('.scheduled-card-completion-dot');
      await expect(dot).toHaveCount(0);
      const sizes = [];
      for (const width of [972, 800, 650, 510, 1440]) {
        await page.setViewportSize({ width, height: 780 });
        await expect(search).toBeFocused();
        await expect(search).toHaveValue('每周报告');
        const geometry = await card.evaluate(async (element) => {
          await new Promise(requestAnimationFrame);
          const card = element.getBoundingClientRect();
          const parts = [
            ...element.querySelectorAll(
              '.scheduled-card-title, .scheduled-card-project, .scheduled-card-schedule, .scheduled-card-history, .scheduled-card-actions',
            ),
          ].map((node) => node.getBoundingClientRect());
          return {
            card: card.width,
            list: element.parentElement!.getBoundingClientRect().width,
            overflow: element.scrollWidth - element.clientWidth,
            background: getComputedStyle(element).backgroundColor,
            border: getComputedStyle(element).borderWidth,
            hasRoom:
              parts.length === 5 &&
              parts.every(
                (box, i) =>
                  box.left >= card.left &&
                  box.right <= card.right &&
                  parts
                    .slice(i + 1)
                    .every(
                      (other) =>
                        box.bottom <= other.top ||
                        other.bottom <= box.top ||
                        box.right <= other.left ||
                        other.right <= box.left,
                    ),
              ),
          };
        });
        await page.screenshot({ path: path.join(artifact, `scheduled-${platform}-${width}.png`) });
        assert.equal(geometry.card, geometry.list, JSON.stringify({ width, geometry }));
        assert.equal(geometry.overflow, 0);
        assert.equal(geometry.background, 'rgba(0, 0, 0, 0)');
        assert.equal(geometry.border, '0px');
        assert.ok(geometry.hasRoom, `task fields overlap at ${width}`);
        sizes.push({ width, ...geometry });
      }
      await search.clear();
      const columns = () =>
        list.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
      await expect.poll(columns).toBe(1);
      await expect(list.getByRole('article')).toHaveCount(10);
      await page.setViewportSize({ width: 800, height: 780 });
      await expect.poll(columns).toBe(1);
      const taskViewport = page
        .locator('.scheduled-scroll [data-slot="scroll-area-viewport"]')
        .first();
      const beforeScroll = await search.boundingBox();
      await taskViewport.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      assert.ok((await taskViewport.evaluate((node) => node.scrollTop)) > 0);
      assert.deepEqual(await search.boundingBox(), beforeScroll);
      await search.fill('每周报告');
      await expect(taskViewport).toHaveJSProperty('scrollTop', 0);
      await page.setViewportSize({ width: 650, height: 780 });
      const more = card.getByRole('button', { name: '每周报告的更多操作' });
      const moreIcon = more.locator('svg');
      const openTask = card.getByRole('button', { name: '每周报告', exact: true });
      await page.mouse.move(10, 50);
      await expect(moreIcon).toBeHidden();
      const idleBounds = await card.boundingBox();
      await openTask.hover();
      await expect(moreIcon).toBeVisible();
      const muted = await moreIcon.evaluate((icon) => getComputedStyle(icon).color);
      await expect
        .poll(() => card.evaluate((row) => getComputedStyle(row, '::after').opacity))
        .toBe('1');
      await more.hover();
      await expect(moreIcon).not.toHaveCSS('color', muted);
      await expect(more).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(more).toHaveCSS('border-width', '0px');
      await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      assert.deepEqual(await card.boundingBox(), idleBounds);
      await page.mouse.move(10, 50);
      await expect
        .poll(() => card.evaluate((row) => getComputedStyle(row, '::after').opacity))
        .toBe('0');
      await page.evaluate(() => {
        const { bridge } = window.sessionShellFixture;
        const request = bridge.request.bind(bridge);
        bridge.request = async (input) => {
          const response = await request(input);
          if (input.method !== 'scheduled.list' || !response || !('runs' in response))
            return response;
          if (response.kind !== 'scheduled.tasks' || !response.runs[0]) return response;
          return {
            ...response,
            tasks: response.tasks.map((task) =>
              task.id === response.runs[0]!.taskId
                ? {
                    ...task,
                    prompt:
                      '整理每周进展\n汇总本周的提交\n标记风险\n核对负责人\n列出待办\n给出下周计划',
                  }
                : task,
            ),
            runs: [
              { ...response.runs[0], id: 'new-completed-run', sessionId: 'a' },
              {
                ...response.runs[0],
                id: 'failed-run',
                sessionId: 'missing',
                error: 'model_failed',
                status: 'failed' as const,
              },
              ...response.runs,
            ],
          };
        };
      });
      await expect(dot).toBeVisible({ timeout: 8000 });
      await expect(moreIcon).toBeHidden();
      await expect(openTask).toHaveAttribute('aria-description', '有新完成的运行');
      await expect(card.getByText('3 次运行')).toBeVisible();
      await expect(card.getByText(/已完成|运行失败/)).toHaveCount(0);
      await card.screenshot({ path: path.join(artifact, `scheduled-unread-${platform}.png`) });
      await card.hover();
      await expect(dot).toBeHidden();
      await expect(moreIcon).toBeVisible();
      await card.screenshot({
        path: path.join(artifact, `scheduled-unread-hover-${platform}.png`),
      });
      await page.mouse.move(10, 50);
      await expect(dot).toBeVisible();
      await more.focus();
      await expect(moreIcon).toBeVisible();
      await more.press('Enter');
      await expect(page.getByRole('menuitem', { name: '编辑', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await openTask.press('Enter');
      await expect(page.getByRole('heading', { name: '每周报告', exact: true })).toBeFocused();
      const detail = page.getByRole('region', { name: '每周报告', exact: true });
      await expect(detail.getByText('已完成', { exact: true })).toHaveCount(2);
      await expect(detail.getByText('运行失败', { exact: true })).toBeVisible();
      await expect(detail.getByRole('heading', { name: '运行记录', exact: true })).toHaveCount(0);
      const historyRegion = detail.getByRole('region', { name: '运行记录', exact: true });
      await expect(historyRegion).toBeVisible();
      const prompt = detail.locator('.scheduled-detail-prompt');
      const expand = detail.getByRole('button', { name: '查看说明' });
      await expect(expand).toHaveAttribute('aria-expanded', 'false');
      await expect(prompt).toBeHidden();
      const toggleBounds = await expand.boundingBox();
      const historyBounds = await historyRegion.boundingBox();
      assert.ok(historyBounds);
      await expand.click();
      const collapse = detail.getByRole('button', { name: '收起说明' });
      await expect(collapse).toHaveAttribute('aria-expanded', 'true');
      assert.deepEqual(await collapse.boundingBox(), toggleBounds);
      await expect(prompt).toBeVisible();
      await expect(prompt).toContainText('给出下周计划');
      await collapse.press('Enter');
      await expect(expand).toBeFocused();
      await expect(prompt).toBeHidden();
      assert.deepEqual(await historyRegion.boundingBox(), historyBounds);
      const reason = historyRegion.getByText('模型回复失败，请查看会话。');
      const status = historyRegion.getByRole('button', { name: '运行失败' });
      await expect(reason).toBeHidden();
      await expect(status).toHaveAttribute('aria-expanded', 'false');
      const firstRun = historyRegion.getByRole('listitem').first();
      const openSession = firstRun.getByRole('button', { name: '打开会话：Session A' });
      await page.mouse.move(10, 50);
      await expect(openSession).toHaveCSS('opacity', '0');
      await expect(historyRegion.getByRole('button', { name: '打开会话', exact: true })).toHaveCSS(
        'opacity',
        '1',
      );
      const idleRun = await firstRun.boundingBox();
      await firstRun.hover();
      await expect(openSession).toHaveCSS('opacity', '1');
      const hoverInsets = await firstRun.evaluate((row) => {
        const hover = getComputedStyle(row, '::after');
        return [hover.insetInlineStart, hover.insetInlineEnd];
      });
      assert.deepEqual(hoverInsets, ['0px', '0px']);
      const idleIcon = await openSession
        .locator('svg')
        .evaluate((icon) => getComputedStyle(icon).color);
      await openSession.hover();
      await expect(openSession.locator('svg')).not.toHaveCSS('color', idleIcon);
      await expect(openSession).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      assert.deepEqual(await firstRun.boundingBox(), idleRun);
      await page.mouse.move(10, 50);
      await expect(openSession).toHaveCSS('opacity', '0');
      await firstRun.getByRole('button', { name: 'Session A', exact: true }).focus();
      await expect(openSession).toHaveCSS('opacity', '1');
      await page.keyboard.press('Tab');
      await expect(openSession).toBeFocused();
      await expect(openSession).toHaveCSS('opacity', '1');
      for (const width of [1440, 972, 510]) {
        await page.setViewportSize({ width, height: 630 });
        await status.scrollIntoViewIfNeeded();
        const statusBounds = await status.boundingBox();
        await status.click();
        await expect(reason).toBeVisible();
        assert.deepEqual(await status.boundingBox(), statusBounds);
        await status.press('Enter');
        await expect(reason).toBeHidden();
        await expect(status).toBeFocused();
        const layout = await detail.evaluate(async (element) => {
          await new Promise(requestAnimationFrame);
          const facts = element.querySelector('.scheduled-detail-facts')!.getBoundingClientRect();
          const content = element.querySelector('.scheduled-detail-history')!;
          const bounds = content.getBoundingClientRect();
          const columns = content.querySelector('.scheduled-history-columns')!;
          const header = columns.getBoundingClientRect();
          const labels = [...columns.children].map((label) => label.getBoundingClientRect());
          const rows = [...content.querySelectorAll('li')];
          const firstRow = rows[0]!;
          const title = firstRow.querySelector('.scheduled-run-title')!;
          const status = firstRow.querySelector('.scheduled-run-status')!;
          const fields = [title, status, ...firstRow.querySelectorAll('.scheduled-run-time')].map(
            (node) => node.getBoundingClientRect(),
          );
          const wide = bounds.width > 760;
          return {
            aligned:
              bounds.left === facts.left &&
              header.left === bounds.left &&
              header.right === bounds.right &&
              labels[0]!.left === bounds.left + 8 &&
              fields[0]!.left === labels[0]!.left &&
              firstRow.getBoundingClientRect().top === header.bottom &&
              rows.every((row) => {
                const box = row.getBoundingClientRect();
                return box.left === header.left && box.right === header.right;
              }),
            ordered:
              fields.length === 4 &&
              (wide
                ? fields.every((field, i) => field.left === labels[i]!.left)
                : labels[1]!.width === 0 && fields[2]!.top >= fields[1]!.bottom),
            actionsCentered: rows.every((row) => {
              const body = row.querySelector('.scheduled-run-content')!.getBoundingClientRect();
              const action = row.querySelector('.scheduled-open-run')!.getBoundingClientRect();
              return (
                Math.abs(action.top + action.height / 2 - body.top - body.height / 2) < 1 &&
                action.left >= body.right &&
                action.right <= bounds.right
              );
            }),
            noCollisions: fields.every((box, i) =>
              fields
                .slice(i + 1)
                .every((other) => box.right <= other.left || box.bottom <= other.top),
            ),
            noOverflow: [element, content, ...rows].every(
              (node) => node.scrollWidth <= node.clientWidth,
            ),
            noRowBorders: rows.every((row) => getComputedStyle(row).borderWidth === '0px'),
            headerBorder: getComputedStyle(columns).borderBottomWidth,
            titleSize: getComputedStyle(title).fontSize,
            statusSize: getComputedStyle(status).fontSize,
            factsGap: bounds.top - facts.bottom,
          };
        });
        assert.deepEqual(
          layout,
          {
            aligned: true,
            ordered: true,
            actionsCentered: true,
            noCollisions: true,
            noOverflow: true,
            noRowBorders: true,
            headerBorder: '1px',
            titleSize: '14px',
            statusSize: '12px',
            factsGap: 24,
          },
          JSON.stringify({ platform, width, layout }),
        );
        await detail.screenshot({
          path: path.join(artifact, `scheduled-run-layout-${platform}-${width}.png`),
        });
      }
      const history = historyRegion.getByRole('list');
      await expect(
        history.getByRole('button', { name: '打开会话：Session A', exact: true }),
      ).toBeVisible();
      await expect(
        history.getByRole('button', { name: '打开会话：Session B', exact: true }),
      ).toBeVisible();
      await expect(history.getByRole('button', { name: '打开会话', exact: true })).toHaveCount(1);
      await expect(history.locator('.scheduled-run-title')).toHaveText(['Session A', 'Session B']);
      await expect(history.getByRole('button', { name: 'Session A', exact: true })).toBeVisible();
      await expect(history.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
      await history.screenshot({
        path: path.join(artifact, `scheduled-run-titles-${platform}.png`),
      });
      await page.getByRole('link', { name: '返回定时任务' }).click();
      await expect(openTask).toBeFocused();
      await expect(dot).toHaveCount(0);
      await expect(moreIcon).toBeVisible();
      await expect(search).toHaveValue('每周报告');
      await page.setViewportSize({ width: 510, height: 630 });
      const create = page.getByRole('button', { name: '新建', exact: true });
      await create.click();
      const createDialog = page.getByRole('dialog', { name: '新建定时任务' });
      await expect(createDialog.getByRole('textbox', { name: /名称/ })).toBeFocused();
      await expect(createDialog.getByRole('button', { name: '权限', exact: true })).toHaveText(
        '自动审核',
      );
      await page.keyboard.press('Escape');
      await expect(create).toBeFocused();

      await more.click();
      await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
      const editDialog = page.getByRole('dialog', { name: '编辑定时任务' });
      const permissions = editDialog.getByRole('button', { name: '权限', exact: true });
      await expect(permissions).toHaveText('跟随默认');
      await permissions.click();
      const permissionMenu = page.getByRole('menu', { name: '权限' });
      await expect(permissionMenu.getByText('如何处理操作请求？', { exact: true })).toHaveCount(0);
      await expect(permissionMenu.locator('small')).toHaveCount(0);
      await expect(permissionMenu.getByRole('menuitemradio')).toHaveText([
        '跟随默认',
        '工作区内修改',
        '自动审核',
        '完全访问',
      ]);
      await permissionMenu.screenshot({
        path: path.join(artifact, `scheduled-permission-menu-${platform}.png`),
      });
      await expect(
        page.getByRole('menuitemradio', { name: '跟随默认', exact: true }),
      ).toHaveAttribute('aria-checked', 'true');
      await permissionMenu.getByRole('menuitemradio', { name: '完全访问', exact: true }).click();
      await expect(permissionMenu).toHaveCount(0);
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(permissions).toBeFocused();
      await expect(permissions).toHaveText('完全访问');

      await editDialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(more).toBeFocused();
      await more.press('Enter');
      await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
      await expect(permissions).toHaveText('跟随默认');
      await permissions.press('Enter');
      await permissionMenu
        .getByRole('menuitemradio', { name: '完全访问', exact: true })
        .press('Enter');
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(permissions).toHaveText('完全访问');
      await expect(editDialog.getByRole('textbox', { name: /名称/ })).toHaveValue('每周报告');
      const project = editDialog.getByRole('button', { name: '项目', exact: true });
      await project.click();
      await page.getByRole('menuitemradio', { name: '不关联项目', exact: true }).click();
      await expect(project).toHaveText('不关联项目');
      await page.screenshot({ path: path.join(artifact, `scheduled-permissions-${platform}.png`) });
      await editDialog.getByRole('button', { name: '保存', exact: true }).click();
      await expect(editDialog).toHaveCount(0);
      await expect(more).toBeFocused();
      await more.press('Enter');
      await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
      await expect(permissions).toHaveText('完全访问');
      await expect(project).toHaveText('不关联项目');
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await expect(card.getByText('不关联项目', { exact: true })).toBeVisible();

      assert.deepEqual(errors, []);
      cases.push({ platform, sizes, permission: 'full' });
    } finally {
      await page.close();
    }
  }
  return cases;
}

export async function verifyPageNavigation(
  browser: Browser,
  url: string,
  artifact: string,
  windowHeaderOnly = false,
) {
  const sidebarState = windowHeaderOnly
    ? undefined
    : await verifySidebarNavigationState(browser, url);
  const cases = [];
  for (const platform of ['windows', 'macos'] as const) {
    const page = await browser.newPage({
      viewport: { width: 800, height: 730 },
      deviceScaleFactor: platform === 'macos' ? 2 : 1,
      colorScheme: platform === 'windows' ? 'dark' : 'light',
    });
    const errors: string[] = [];
    page.on('pageerror', (cause) => errors.push(cause.message));
    try {
      await page.goto(`${url}?page-navigation=${platform}&utility-layout`);
      const bar = page.locator('.native-window-titlebar');
      const back = bar.getByRole('button', { name: '后退', exact: true });
      const forward = bar.getByRole('button', { name: '前进', exact: true });
      const toggle = bar.locator('.sidebar-toggle');
      const search = bar.getByRole('button', { name: '搜索会话', exact: true });
      const layout = page.locator('#client-layout');
      const macHeader = page.locator('.client-main-panel > .session-header');
      const taskHeader =
        platform === 'windows'
          ? bar.locator('.native-window-session > .session-header')
          : macHeader;
      const titlebarAlignment = () =>
        bar.locator('.session-header-heading').evaluate((heading) => {
          const divider = getComputedStyle(heading, '::before');
          return {
            title: heading.querySelector('strong')!.getBoundingClientRect().left,
            divider: heading.getBoundingClientRect().left + Number.parseFloat(divider.left),
            width: divider.width,
          };
        });
      const macTitlebarLayout = () =>
        bar.evaluate((toolbar) => {
          const header = document.querySelector('.client-main-panel > .session-header')!;
          const heading = header.querySelector('.breadcrumb strong')!.getBoundingClientRect();
          const headerBounds = header.getBoundingClientRect();
          const search = toolbar.querySelector('.session-search-trigger')!;
          const searchIconRight = Math.max(
            ...Array.from(
              search.querySelectorAll('svg path'),
              (path) => path.getBoundingClientRect().right,
            ),
          );
          const divider = getComputedStyle(toolbar, '::after');
          const toolbarLeft = toolbar.getBoundingClientRect().left;
          const dividerLeft =
            divider.content === 'none'
              ? document.querySelector('#navigation-resize')!.getBoundingClientRect().left
              : toolbarLeft + Number.parseFloat(divider.left);
          const dividerRight = dividerLeft + Number.parseFloat(divider.width);
          const headerStyle = getComputedStyle(header);
          const actions = [...header.querySelectorAll(':scope > button')].map((button) =>
            button.getBoundingClientRect(),
          );
          return {
            title: heading.left,
            titleInset: heading.left - headerBounds.left,
            dividerLeft,
            searchIconGap: dividerLeft - searchIconRight,
            headerHeight: headerBounds.height,
            outline: headerStyle.boxShadow,
            actionGap: [
              actions[1]!.left - actions[0]!.right,
              headerBounds.right - actions.at(-1)!.right,
            ],
            divider:
              divider.content === 'none'
                ? null
                : {
                    dimensions: [divider.width, divider.height, divider.marginBlockStart],
                    gaps: [
                      dividerLeft - search.getBoundingClientRect().right,
                      heading.left - dividerRight,
                    ],
                  },
          };
        });
      const draft = page.locator('.composer .prompt-editor');
      const title = page.locator('.breadcrumb strong');
      const taskTitle = page.getByRole('heading', { name: '定时任务', exact: true });
      const utilityControlSizes = (section: Locator) =>
        section.evaluate((node) => {
          const measure = (selector: string) => {
            const control = node.querySelector(selector);
            if (!control) return undefined;
            const computed = getComputedStyle(control);
            return [computed.fontSize, control.getBoundingClientRect().height];
          };
          return {
            title: measure('h1'),
            search: measure('.utility-page-search input'),
            filter: measure('.utility-page-toolbar :is([role="tab"], button)'),
            action: measure('.utility-page-heading button'),
          };
        });
      const utilityFilterAppearance = (section: Locator) =>
        section
          .locator('.utility-page-filters')
          .first()
          .evaluate((group) => {
            const active = ':is([aria-selected="true"], [aria-pressed="true"])';
            const selected = getComputedStyle(group.querySelector(`button${active}`)!);
            const inactive = getComputedStyle(group.querySelector(`button:not(${active})`)!);
            return {
              gap: getComputedStyle(group).columnGap,
              radius: selected.borderTopLeftRadius,
              inactiveRadius: inactive.borderTopLeftRadius,
              selectedBackground: selected.backgroundColor,
              inactiveBackground: inactive.backgroundColor,
              selectedBorder: selected.borderTopColor,
            };
          });
      const titlebarBottomBorderWidth = () =>
        bar.evaluate((toolbar) => {
          const content = toolbar.parentElement!.querySelector('.native-window-content')!;
          const fallback = getComputedStyle(toolbar, '::before');
          const anchored = getComputedStyle(content, '::after');
          return fallback.content === 'none'
            ? anchored.borderBottomWidth
            : fallback.borderBottomWidth;
        });
      const titlebarSidebarSeam = () =>
        bar.evaluate((toolbar) => {
          const handle = document.querySelector('#navigation-resize')!;
          const upper = getComputedStyle(toolbar, '::after');
          const lower = getComputedStyle(handle, '::before');
          const toolbarBounds = toolbar.getBoundingClientRect();
          const handleBounds = handle.getBoundingClientRect();
          return (
            upper.content !== 'none' &&
            upper.backgroundColor === lower.backgroundColor &&
            upper.width === lower.width &&
            Math.abs(toolbarBounds.x + Number.parseFloat(upper.left) - handleBounds.x) < 0.5 &&
            Math.abs(toolbarBounds.bottom - handleBounds.top) < 0.5
          );
        });
      const content = (id: string) => page.getByText(`Question ${id}`, { exact: true });
      await expect(content('a')).toBeVisible();
      await expect(draft).toBeEditable();
      await expect(back).toBeDisabled();
      await expect(forward).toBeDisabled();
      await expect(search).toBeVisible();
      if (platform === 'windows') {
        await search.press('Enter');
        await expect(search).toHaveAttribute('aria-expanded', 'true');
        await page.evaluate(() => window.dismissFixtureSearch?.());
        await expect(search).toBeFocused();
      }
      await draft.fill('Draft stays with A');
      await page.locator('.conversation').evaluate((node) => {
        node.scrollTop = 0;
      });
      const before = await bar.evaluate((node) => {
        const buttons = [
          ...node.querySelectorAll(':scope > button, nav button, .native-window-search button'),
        ].map((button) => {
          const { x, y, width, height } = button.getBoundingClientRect();
          const icon = button.querySelector('svg')?.getBoundingClientRect();
          const style = getComputedStyle(button);
          return {
            name: button.getAttribute('aria-label') ?? button.textContent,
            x,
            y,
            size: [width, height],
            right: x + width,
            centerY: y + height / 2,
            iconSize: icon ? [icon.width, icon.height] : undefined,
            iconCenterY: icon ? icon.y + icon.height / 2 : undefined,
            iconInlineInset: icon ? [icon.left - x, x + width - icon.right] : undefined,
            appRegion: style.getPropertyValue('-webkit-app-region'),
          };
        });
        const navigation = node.querySelector('nav')!;
        const add = document.querySelector('.nav-label .space-add')!;
        const addBounds = add.getBoundingClientRect();
        const addIcon = add.querySelector('svg')!.getBoundingClientRect();
        const sidebar = document.querySelector('#navigation')!.getBoundingClientRect();
        const hitAreas = [
          ...document.querySelectorAll('.native-window-navigation-hit-areas > span'),
        ].map((area) => {
          const { x, y, width, height } = area.getBoundingClientRect();
          return {
            x,
            y,
            size: [width, height],
            region: getComputedStyle(area).getPropertyValue('-webkit-app-region'),
          };
        });
        return {
          buttons,
          hitAreas,
          top: node.getBoundingClientRect().top,
          bottom: node.getBoundingClientRect().bottom,
          sidebarInsets: {
            start: buttons[0]!.x - sidebar.left,
            end: sidebar.right - buttons.at(-1)!.right,
          },
          contentTop: document
            .querySelector('.native-window-content > .kite-client.shell')!
            .getBoundingClientRect().top,
          addProjectSize: [addBounds.width, addBounds.height],
          addProjectInlineInset: [addIcon.left - addBounds.left, addBounds.right - addIcon.right],
          drag: getComputedStyle(node).getPropertyValue('-webkit-app-region'),
          navigationRight: navigation.getBoundingClientRect().right,
        };
      });
      assert.deepEqual(
        before.buttons.map(({ name }) => name),
        platform === 'windows'
          ? ['应用菜单', '收起侧栏', '后退', '前进', '搜索会话']
          : ['收起侧栏', '后退', '前进', '搜索会话'],
      );
      const rowY = before.buttons[0]!.centerY;
      assert.ok(
        before.buttons.every(
          ({ centerY, appRegion }) => centerY === rowY && appRegion === 'no-drag',
        ),
      );
      assert.equal(before.drag, 'drag');
      const iconButtons = before.buttons;
      for (const button of iconButtons) {
        assert.deepEqual(button.iconSize, [14, 14]);
        assert.deepEqual(button.size, before.addProjectSize);
        assert.deepEqual(button.iconInlineInset, before.addProjectInlineInset);
        assert.equal(button.iconCenterY, rowY);
        assert.equal(button.y - before.top, before.bottom - button.y - button.size[1]!);
      }
      if (platform === 'macos') {
        assert.deepEqual(
          iconButtons.map(({ x }) => x),
          [80, 108, 136, 164],
        );
        assert.equal(before.sidebarInsets.end, 8);
        assert.deepEqual(
          before.hitAreas,
          iconButtons.map(({ x, y, size }) => ({ x, y, size, region: 'no-drag' })),
        );
      } else {
        assert.deepEqual(before.hitAreas, []);
        for (const button of iconButtons) {
          assert.equal(button.y - before.top, 6);
          assert.equal(before.contentTop - button.y - button.size[1]!, 6);
        }
        for (let index = 1; index < iconButtons.length; index++)
          assert.equal(iconButtons[index]!.x - iconButtons[index - 1]!.right, 11);
        const { start, end } = before.sidebarInsets;
        assert.ok(Math.abs(start - end) < 0.5);
      }
      const expandedAlignment = platform === 'windows' ? await titlebarAlignment() : undefined;
      if (platform === 'windows') {
        const handle = page.locator('#navigation-resize');
        const dividerColors = () =>
          handle.evaluate((node) => {
            const titlebar = document.querySelector('.native-window-titlebar')!;
            return [
              getComputedStyle(titlebar, '::after').backgroundColor,
              getComputedStyle(node, '::before').backgroundColor,
            ];
          });
        const idle = await dividerColors();
        const box = (await handle.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + 100);
        await expect(handle).toHaveAttribute('data-separator', 'hover');
        assert.deepEqual(await dividerColors(), idle);
        await expect.poll(dividerColors).toEqual(['rgb(128, 128, 128)', 'rgb(128, 128, 128)']);
        await page.mouse.move(box.x + 30, box.y + 100);
        assert.deepEqual(await dividerColors(), idle);
      }
      let collapsedAlignment: Awaited<ReturnType<typeof titlebarAlignment>> | undefined;
      const macExpanded = platform === 'macos' ? await macTitlebarLayout() : undefined;
      if (macExpanded) {
        const searchRight = iconButtons.at(-1)!.right;
        assert.equal(macExpanded.titleInset, 16);
        assert.ok(Math.abs(macExpanded.titleInset - macExpanded.searchIconGap) < 2);
        assert.equal(macExpanded.dividerLeft - searchRight, 8);
        assert.equal(macExpanded.divider, null);
        assert.equal(macExpanded.headerHeight, 48);
        assert.deepEqual(macExpanded.actionGap, [8, 8]);
        assert.match(macExpanded.outline, /-1px.*inset/);
      }
      await page.setViewportSize({ width: 1100, height: 730 });
      await page.getByRole('button', { name: '变更', exact: true }).click();
      const dockHeader = page.locator('#session-changes-panel .session-dock-heading');
      await expect(dockHeader).toBeVisible();
      const dockBounds = (await dockHeader.boundingBox())!;
      if (macExpanded) {
        const sessionBounds = (await page
          .locator('.client-main-panel > .session-header')
          .boundingBox())!;
        assert.deepEqual(
          [dockBounds.y, dockBounds.height],
          [sessionBounds.y, sessionBounds.height],
        );
        assert.equal(
          await dockHeader.evaluate((node) =>
            getComputedStyle(node).getPropertyValue('-webkit-app-region'),
          ),
          'drag',
        );
      } else {
        assert.equal(dockBounds.height, 42);
      }
      await dockHeader.getByRole('button', { name: '关闭变更', exact: true }).click();
      await expect(dockHeader).toBeHidden();
      await page.setViewportSize({ width: 800, height: 730 });
      const navigationScreenshot = path.join(artifact, `page-navigation-${platform}.png`);
      if (macExpanded) {
        await page.screenshot({
          path: navigationScreenshot,
          clip: { x: 0, y: 0, width: 800, height: macExpanded.headerHeight },
        });
      } else {
        await bar.screenshot({ path: navigationScreenshot });
      }

      await page.evaluate(() => {
        const scheduledBorders: string[] = [];
        const taskViewIssues: string[] = [];
        const frames: {
          title: string;
          x: number;
          searchCount: number;
          titlebarSearch: boolean;
          sidebarWidth: number;
          navigationSurfaceWidth: number;
          sidebarOpen: boolean;
          buttons: number[][];
          searchRight: number;
          titleLeft: number;
          contentLeft: number;
          underlineLeft: number;
          dividerLeft: number;
          dividerWidth: number;
          macShortDividerLeft: number | null;
          rows: string[];
        }[] = [];
        const tick = () => {
          const breadcrumb = document.querySelector('.session-header .breadcrumb');
          const title = breadcrumb?.querySelector('strong');
          const pageTitle = title ?? document.querySelector('.scheduled-page h1');
          const toggle = document.querySelector('.native-window-titlebar .sidebar-toggle');
          const sidebar = document.querySelector('#navigation');
          const windowFrame = document.querySelector('.native-window-frame');
          const toolbar = document.querySelector('.native-window-titlebar');
          const heading = document.querySelector('.session-header-heading');
          const content = document.querySelector('.client-content-frame');
          const windowContent = document.querySelector('.native-window-content');
          const searches = document.querySelectorAll('button[aria-label="搜索会话"]');
          if (document.querySelector('main.scheduled-tasks-page') && toolbar && windowContent) {
            const taskTitles = document.querySelectorAll(
              '.scheduled-scroll:not([inert]) .scheduled-page h1, .scheduled-detail h1',
            );
            if (taskTitles.length !== 1) taskViewIssues.push(`Task views: ${taskTitles.length}`);
            const hasTaskDetail = !!document.querySelector('.scheduled-detail');
            const returnLinks = document.querySelectorAll('.scheduled-back-link');
            if (
              returnLinks.length !== Number(hasTaskDetail) ||
              (hasTaskDetail && !returnLinks[0]?.closest('.session-header'))
            )
              taskViewIssues.push('Task return link outside its navigation state');
            const toast = document.querySelector('.native-toast-card')?.textContent;
            if (toast) taskViewIssues.push(toast);
            if (document.documentElement.dataset.platform === 'macos') {
              const header = document.querySelector('.client-main-panel > .session-header');
              scheduledBorders.push(header ? getComputedStyle(header).boxShadow : 'missing header');
            } else {
              const fallback = getComputedStyle(toolbar, '::before');
              const border =
                fallback.content === 'none' ? getComputedStyle(windowContent, '::after') : fallback;
              scheduledBorders.push(border.borderBottomWidth);
            }
          }
          if (
            breadcrumb &&
            pageTitle &&
            toggle &&
            sidebar &&
            windowFrame &&
            toolbar &&
            heading &&
            content &&
            windowContent
          ) {
            const divider = getComputedStyle(heading, '::before');
            const macDivider = getComputedStyle(toolbar, '::after');
            const underline = getComputedStyle(windowContent, '::after');
            const rows = [...document.querySelectorAll('.conversation')].flatMap(
              (node) => (node.textContent ?? '').match(/Question [ab]/g) ?? [],
            );
            frames.push({
              title: pageTitle.textContent ?? '',
              x: toggle.getBoundingClientRect().x,
              searchCount: searches.length,
              titlebarSearch: !!searches[0]?.closest('.native-window-titlebar'),
              sidebarWidth: sidebar.getBoundingClientRect().width,
              navigationSurfaceWidth: Number.parseFloat(
                getComputedStyle(windowFrame, '::after').width,
              ),
              sidebarOpen: toggle.getAttribute('aria-expanded') === 'true',
              buttons: [
                ...toolbar.querySelectorAll('nav button, .native-window-search button'),
              ].map((button) => {
                const { x, y } = button.getBoundingClientRect();
                return [x, y];
              }),
              searchRight: searches[0]?.getBoundingClientRect().right ?? 0,
              titleLeft: (title ?? breadcrumb).getBoundingClientRect().left,
              contentLeft: content.getBoundingClientRect().left,
              underlineLeft: Number.parseFloat(underline.left),
              dividerLeft: heading.getBoundingClientRect().left + Number.parseFloat(divider.left),
              dividerWidth: Number.parseFloat(divider.width),
              macShortDividerLeft:
                macDivider.content === 'none'
                  ? null
                  : toolbar.getBoundingClientRect().left + Number.parseFloat(macDivider.left),
              rows,
            });
          }
          frame = requestAnimationFrame(afterLayout);
        };
        let timer: number | undefined;
        // Sample the painted position after the titlebar's ResizeObserver has run.
        const afterLayout = () => {
          timer = window.setTimeout(tick, 0);
        };
        let frame = requestAnimationFrame(afterLayout);
        Reflect.set(window, 'navigationFrames', () => {
          cancelAnimationFrame(frame);
          clearTimeout(timer);
          return { frames, scheduledBorders, taskViewIssues };
        });
      });
      if (platform === 'windows') {
        // Keep the transition long enough to check the search before the sidebar settles.
        await page.locator('.kite-client.shell').evaluate((shell) => {
          (shell as HTMLElement).style.setProperty('--sidebar-motion-duration', '420ms');
        });
      }
      await toggle.click();
      await expect(toggle).toHaveAccessibleName('展开侧栏');
      await expect(search).toBeVisible();
      await expect(toggle).toBeFocused();
      await search.click();
      await expect(search).toHaveAttribute('aria-expanded', 'true');
      await expect(title).toHaveText('Session A');
      await expect(back).toBeDisabled();
      await page.evaluate(() => window.dismissFixtureSearch?.());
      await expect(search).toHaveAttribute('aria-expanded', 'false');
      await expect(search).toBeFocused();
      if (expandedAlignment) {
        await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
        collapsedAlignment = await titlebarAlignment();
        assert.equal(collapsedAlignment.divider, 200);
        assert.ok(Math.abs(collapsedAlignment.title - expandedAlignment.title) < 0.5);
        const separators = await bar.evaluate((toolbar) => {
          const session = toolbar.querySelector('.native-window-session')!;
          const heading = session.querySelector('.session-header-heading')!;
          const left = getComputedStyle(heading, '::before');
          const right = getComputedStyle(session, '::after');
          const style = (divider: CSSStyleDeclaration) => [
            divider.height,
            divider.marginBlockStart,
            divider.borderLeftWidth,
            divider.borderLeftColor,
          ];
          const actions = [...session.querySelectorAll('.session-header > button')];
          const lastAction = actions.at(-1)!.getBoundingClientRect();
          const dividerRight =
            session.getBoundingClientRect().right - Number.parseFloat(right.right);
          const captionStart = toolbar.getBoundingClientRect().right - 144;
          return {
            left: style(left),
            right: style(right),
            gaps: [
              dividerRight - Number.parseFloat(right.width) - lastAction.right,
              captionStart - dividerRight,
            ],
          };
        });
        assert.deepEqual(separators.left, separators.right);
        assert.deepEqual(separators.left.slice(0, 3), ['18px', '11px', '1px']);
        assert.deepEqual(separators.gaps, [8, 8]);
        await bar.screenshot({
          path: path.join(artifact, 'page-navigation-windows-collapsed.png'),
        });
      }
      let macCollapsed: Awaited<ReturnType<typeof macTitlebarLayout>> | undefined;
      if (macExpanded) {
        await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
        macCollapsed = await macTitlebarLayout();
        assert.equal(macCollapsed.title, macExpanded.title);
        assert.equal(macCollapsed.dividerLeft, macExpanded.dividerLeft);
        assert.deepEqual(macCollapsed.actionGap, [8, 8]);
        assert.deepEqual(macCollapsed.divider, {
          dimensions: ['1px', '18px', '15px'],
          gaps: [8, 16],
        });
        await page.screenshot({
          path: path.join(artifact, 'page-navigation-macos-collapsed.png'),
          clip: { x: 0, y: 0, width: 800, height: 48 },
        });
      }
      await toggle.click();
      await expect(toggle).toHaveAccessibleName('收起侧栏');
      if (platform === 'windows') {
        await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
        await expect(search).toBeVisible();
        await expect(toggle).toBeFocused();
        const openWidth = await page.locator('#navigation').evaluate((sidebar) => {
          return sidebar.getBoundingClientRect().width;
        });
        await toggle.click();
        await page.waitForFunction((width) => {
          const current = document.querySelector('#navigation')?.getBoundingClientRect().width;
          return current !== undefined && current > 0 && current < width - 1;
        }, openWidth);
        await expect(search).toBeVisible();
        await toggle.click();
        await expect(search).toBeVisible();
        await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
      }
      await page.getByRole('button', { name: 'Session B', exact: true }).click();
      await expect(content('b')).toBeVisible();
      await expect(draft).toBeEditable();
      await page.getByRole('button', { name: '定时任务', exact: true }).click();
      await expect(taskTitle).toBeVisible();
      await expect(title).toHaveCount(0);
      await expect(page.getByRole('searchbox', { name: '搜索定时任务' })).toBeVisible();
      const scheduledSizes = await utilityControlSizes(page.locator('.scheduled-page'));
      const taskFilters = page.getByRole('tablist', { name: '筛选定时任务' });
      const allTasks = taskFilters.getByRole('tab', { name: '全部定时任务' });
      const activeTasks = taskFilters.getByRole('tab', { name: '已启用定时任务' });
      const pausedTasks = taskFilters.getByRole('tab', { name: '已暂停定时任务' });
      const taskToolbar = page.locator('.scheduled-page-header');
      const taskList = page.getByRole('region', { name: '定时任务列表' });
      const emptyResults = page.getByRole('heading', { name: '无匹配定时任务' });
      await expect(taskList).toBeVisible();
      await expect(taskToolbar).toHaveCSS('border-block-end-width', '1px');
      const toolbarBounds = await taskToolbar.boundingBox();
      await allTasks.focus();
      await page.keyboard.press('ArrowRight');
      await expect(activeTasks).toHaveAttribute('aria-selected', 'true');
      await expect(emptyResults).toBeVisible();
      await expect(taskToolbar).toHaveCSS('border-block-end-width', '1px');
      await expect(page.locator('.scheduled-filter-empty')).toHaveCSS(
        'border-block-start-width',
        '0px',
      );
      assert.deepEqual(await taskToolbar.boundingBox(), toolbarBounds);
      await page.keyboard.press('End');
      await expect(pausedTasks).toHaveAttribute('aria-selected', 'true');
      await expect(pausedTasks).toHaveCSS('outline-style', 'solid');
      await expect(taskList).toBeVisible();
      await expect(taskToolbar).toHaveCSS('border-block-end-width', '1px');
      assert.deepEqual(await taskToolbar.boundingBox(), toolbarBounds);
      const taskSearch = page.getByRole('searchbox', { name: '搜索定时任务' });
      await taskSearch.fill('无此任务');
      await expect(emptyResults).toBeVisible();
      assert.deepEqual(await taskToolbar.boundingBox(), toolbarBounds);
      await page.getByRole('button', { name: '清除筛选' }).click();
      await expect(taskSearch).toBeFocused();
      await expect(taskList).toBeVisible();
      await expect(allTasks).toHaveAttribute('aria-selected', 'true');
      await pausedTasks.focus();
      await page.keyboard.press('Home');
      await expect(allTasks).toHaveAttribute('aria-selected', 'true');
      const scheduledFilterAppearance = await utilityFilterAppearance(
        page.locator('.scheduled-page'),
      );
      assert.equal(scheduledFilterAppearance.gap, '6px');
      assert.equal(scheduledFilterAppearance.radius, '999px');
      assert.equal(scheduledFilterAppearance.inactiveRadius, scheduledFilterAppearance.radius);
      assert.notEqual(
        scheduledFilterAppearance.selectedBackground,
        scheduledFilterAppearance.inactiveBackground,
      );
      if (platform === 'windows') {
        assert.equal(await titlebarBottomBorderWidth(), '0px');
      } else {
        await expect(macHeader).toHaveCSS('box-shadow', 'none');
      }
      await page.screenshot({ path: path.join(artifact, `scheduled-titlebar-${platform}.png`) });

      await pausedTasks.click();
      await taskSearch.fill('整理每周进展');
      const task = taskList.getByRole('button', { name: '每周报告', exact: true });
      const horizontalBounds = (element: Locator) =>
        element.evaluate((node) => {
          const { left, right } = node.getBoundingClientRect();
          return { left, right };
        });
      const listEdges = await horizontalBounds(taskList);
      const taskViewport = page.locator(
        '.scheduled-surface > .scheduled-scroll [data-slot="scroll-area-viewport"]',
      );
      await task.scrollIntoViewIfNeeded();
      const listScroll = await taskViewport.evaluate((viewport) => viewport.scrollTop);
      assert.ok(listScroll > 0);
      await task.press('Enter');
      const details = page.getByRole('region', { name: '每周报告', exact: true });
      const detailHeading = details.getByRole('heading', { name: '每周报告', exact: true });
      await expect(detailHeading).toBeFocused();
      assert.deepEqual(await horizontalBounds(details), listEdges);
      await expect(forward).toBeDisabled();
      await back.click();
      await expect(task).toBeFocused();
      await expect(taskSearch).toHaveValue('整理每周进展');
      await expect(taskViewport).toHaveJSProperty('scrollTop', listScroll);
      await expect(pausedTasks).toHaveAttribute('aria-selected', 'true');
      await expect(details).toHaveCount(0);
      await forward.click();
      await expect(detailHeading).toBeFocused();
      const returnToTasks = taskHeader.getByRole('link', { name: '返回定时任务' });
      const returnArrow = returnToTasks.locator('svg');
      await expect(returnToTasks).toHaveCSS('padding-inline-start', '0px');
      await expect(returnToTasks).toHaveCSS('text-decoration-line', 'none');
      await expect(returnToTasks).toHaveCSS('-webkit-app-region', 'no-drag');
      await expect(returnArrow).toBeVisible();
      await expect(returnArrow).toHaveAttribute('aria-hidden', 'true');
      const returnEdges = await horizontalBounds(returnToTasks);
      assert.equal(returnEdges.left, (expandedAlignment ?? macExpanded)?.title);
      assert.equal((await horizontalBounds(returnArrow)).left, returnEdges.left);
      const returnBounds = (await returnToTasks.boundingBox())!;
      assert.equal(returnBounds.y + returnBounds.height / 2, rowY);
      await page.screenshot({ path: path.join(artifact, `scheduled-detail-${platform}.png`) });

      const editTask = details.getByRole('button', { name: '编辑', exact: true });
      const editDialog = page.getByRole('dialog', { name: '编辑定时任务' });
      await editTask.click();
      await expect(editDialog.getByRole('textbox', { name: '名称', exact: true })).toBeFocused();
      await page.mouse.click(
        returnBounds.x + returnBounds.width / 2,
        returnBounds.y + returnBounds.height / 2,
      );
      await expect(editDialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(editTask).toBeFocused();
      if (platform === 'windows') {
        await search.focus();
        await page.keyboard.press('Tab');
      } else {
        await detailHeading.focus();
        await page.keyboard.press('Shift+Tab');
      }
      await expect(returnToTasks).toBeFocused();
      await expect(returnToTasks).toHaveCSS('outline-style', 'solid');
      await page.keyboard.press('Enter');
      await expect(details).toHaveCount(0);
      await expect(task).toBeFocused();
      await expect(pausedTasks).toHaveAttribute('aria-selected', 'true');
      await expect(taskSearch).toHaveValue('整理每周进展');
      await expect(taskViewport).toHaveJSProperty('scrollTop', listScroll);
      await expect(forward).toBeEnabled();

      await taskSearch.fill('整理每月进展');
      const monthlyTask = taskList.getByRole('button', { name: '每月报告', exact: true });
      const monthlyHeading = page.getByRole('heading', { name: '每月报告', exact: true });
      await monthlyTask.click();
      await expect(monthlyHeading).toBeFocused();
      await expect(forward).toBeDisabled();
      await back.click();
      await expect(monthlyTask).toBeFocused();
      await forward.click();
      await expect(monthlyHeading).toBeFocused();
      await back.click();
      await expect(forward).toBeEnabled();
      await taskList.getByRole('button', { name: '每月报告的更多操作' }).click();
      await page.getByRole('menuitem', { name: '删除', exact: true }).click();
      await page
        .getByRole('group', { name: '确认删除定时任务' })
        .getByRole('button', { name: '删除', exact: true })
        .click();
      await expect(monthlyTask).toHaveCount(0);
      await expect(forward).toBeDisabled();
      await taskSearch.clear();
      await allTasks.click();
      await task.click();

      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
      const collapsedReturn = await horizontalBounds(returnToTasks);
      assert.equal(collapsedReturn.left, (collapsedAlignment ?? macCollapsed)?.title);
      assert.ok(collapsedReturn.left >= (await horizontalBounds(search)).right);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
      await page.setViewportSize({ width: 800, height: 285 });
      const detailViewport = page.locator(
        '.scheduled-detail-page [data-slot="scroll-area-viewport"]',
      );
      const scrolled = await detailViewport.evaluate((viewport) => {
        viewport.scrollTop = viewport.scrollHeight;
        return viewport.scrollTop;
      });
      assert.ok(scrolled > 0);
      assert.deepEqual(await returnToTasks.boundingBox(), returnBounds);
      await page.setViewportSize({ width: 800, height: 730 });
      await returnToTasks.click();

      const create = page.getByRole('button', { name: '新建', exact: true });
      const dialog = page.getByRole('dialog', { name: '新建定时任务' });
      const editorName = dialog.getByRole('textbox', { name: '名称', exact: true });
      const backBounds = (await back.boundingBox())!;
      const sidebarBounds = (await page
        .getByRole('button', { name: '新对话', exact: true })
        .boundingBox())!;
      await create.click();
      await expect(editorName).toBeFocused();
      const [dialogTitle, dialogClose] = await Promise.all([
        dialog.getByRole('heading', { name: '新建定时任务' }).boundingBox(),
        dialog.getByRole('button', { name: '关闭', exact: true }).boundingBox(),
      ]);
      assert.ok(dialogTitle && dialogClose);
      assert.ok(
        Math.abs(dialogTitle.y + dialogTitle.height / 2 - dialogClose.y - dialogClose.height / 2) <
          0.5,
      );
      await editorName.fill('窗口遮罩检查');
      const createLabelOffset = await dialog
        .getByRole('button', { name: '创建', exact: true })
        .evaluate((button) => {
          const bounds = button.getBoundingClientRect();
          const label = button.querySelector('.button-label')!.getBoundingClientRect();
          return label.left + label.width / 2 - bounds.left - bounds.width / 2;
        });
      assert.ok(Math.abs(createLabelOffset) < 0.5, `Create label offset: ${createLabelOffset}px`);
      const overlay = page.locator('.scheduled-dialog-overlay');
      const { width, height } = page.viewportSize()!;
      assert.deepEqual(await overlay.boundingBox(), { x: 0, y: 0, width, height });
      for (const { x, y, width, height } of [backBounds, sidebarBounds]) {
        const point = { x: x + width / 2, y: y + height / 2 };
        assert.equal(
          await overlay.evaluate(
            (node, point) => document.elementFromPoint(point.x, point.y) === node,
            point,
          ),
          true,
        );
        await page.mouse.click(point.x, point.y);
        await expect(dialog).toBeVisible();
        await expect(editorName).toBeFocused();
      }
      if (platform === 'windows') {
        await page.keyboard.press('F10');
        await page.keyboard.press('Alt+f');
        assert.equal(await page.evaluate(() => window.fixtureWindowMenu?.opened), 0);
        await page.evaluate(() => window.fixtureWindowMenu?.dispatch('new-conversation'));
        await expect(editorName).toBeFocused();
      }
      await page.keyboard.press('Tab');
      assert.equal(await dialog.evaluate((node) => node.contains(document.activeElement)), true);
      await expect(editorName).toHaveValue('窗口遮罩检查');
      const outsideToastCanReceiveClicks = await page.evaluate(() => {
        const toast = document.createElement('div');
        toast.className = 'native-toast';
        const card = document.createElement('div');
        card.className = 'native-toast-card';
        card.textContent = '后台操作失败';
        toast.append(card);
        document.body.append(toast);
        const { x, y, width, height } = card.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, y + height / 2);
        toast.remove();
        return toast.contains(hit);
      });
      assert.equal(outsideToastCanReceiveClicks, false);
      await page.screenshot({ path: path.join(artifact, `scheduled-modal-${platform}.png`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(create).toBeFocused();
      if (platform === 'windows') {
        await page.keyboard.press('Alt+f');
        await expect.poll(() => page.evaluate(() => window.fixtureWindowMenu?.opened)).toBe(1);
      }

      await page.evaluate(() => window.sessionShellFixture.hold());
      await back.click();
      await expect(title).toHaveText('Session B');
      if (platform === 'windows') {
        assert.equal(await titlebarBottomBorderWidth(), '1px');
      } else {
        assert.equal((await macTitlebarLayout()).outline, macExpanded?.outline);
      }
      await page.waitForFunction(() => window.sessionShellFixture.pending('selection') === 1);
      await expect(content('b')).toBeVisible();
      await expect(content('a')).toHaveCount(0);
      await back.click();
      await expect(title).toHaveText('Session A');
      await expect(content('a')).toBeVisible();
      await expect(draft).toHaveText('Draft stays with A');
      await expect(content('b')).toHaveCount(0);
      await page.evaluate(() => window.sessionShellFixture.resume());
      await expect(draft).toBeEditable();
      await expect(page.locator('.conversation')).toHaveJSProperty('scrollTop', 0);
      await expect(back).toBeDisabled();
      await forward.focus();
      await expect(forward).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(content('b')).toBeVisible();
      await expect(forward).toBeFocused();
      await forward.click();
      await expect(taskTitle).toBeVisible();
      await expect(title).toHaveCount(0);
      await forward.click();
      await expect(detailHeading).toBeFocused();
      await expect(forward).toBeDisabled();
      await page.evaluate(() => window.sessionShellFixture.hold());
      const openRun = details.getByRole('button', { name: '打开会话：Session B', exact: true });
      const runTitle = details.getByRole('button', { name: 'Session B', exact: true });
      await runTitle.click();
      await page.waitForFunction(() => window.sessionShellFixture.pending('selection') === 1);
      await expect(detailHeading).toBeVisible();
      await expect(runTitle).toBeDisabled();
      await expect(openRun).toBeDisabled();
      await page.evaluate(() => window.sessionShellFixture.resume());
      await expect(content('b')).toBeVisible();
      await back.click();
      await expect(detailHeading).toBeFocused();
      await expect(forward).toBeEnabled();
      await returnToTasks.click();
      await expect(taskTitle).toBeVisible();
      const {
        frames: capturedFrames,
        scheduledBorders,
        taskViewIssues,
      } = await page.evaluate(() => Reflect.get(window, 'navigationFrames')());
      assert.ok(scheduledBorders.length > 0);
      assert.deepEqual([...new Set(scheduledBorders)], [platform === 'macos' ? 'none' : '0px']);
      assert.deepEqual([...new Set(taskViewIssues)], []);
      const frames = capturedFrames as {
        title: string;
        x: number;
        searchCount: number;
        titlebarSearch: boolean;
        sidebarWidth: number;
        navigationSurfaceWidth: number;
        sidebarOpen: boolean;
        buttons: number[][];
        searchRight: number;
        titleLeft: number;
        contentLeft: number;
        underlineLeft: number;
        dividerLeft: number;
        dividerWidth: number;
        macShortDividerLeft: number | null;
        rows: string[];
      }[];
      assert.ok(frames.length > 10);
      assert.ok(frames.some((frame) => !frame.sidebarOpen && frame.sidebarWidth > 0));
      assert.ok(frames.some((frame) => frame.sidebarWidth === 0));
      const sidebarToggleX = before.buttons.find(({ name }) => name === '收起侧栏')!.x;
      const searchRight = before.buttons.find(({ name }) => name === '搜索会话')!.right;
      const navigationPositions = before.buttons.map(({ x, y }) => [x, y]);
      for (const frame of frames) {
        assert.equal(frame.x, sidebarToggleX);
        assert.equal(frame.searchCount, 1);
        assert.equal(frame.titlebarSearch, true);
        assert.equal(frame.searchRight, searchRight);
        assert.ok(frame.titleLeft >= frame.searchRight);
        if (macExpanded) {
          assert.ok(Math.abs(frame.titleLeft - macExpanded.title) < 0.05, JSON.stringify(frame));
          assert.deepEqual(frame.buttons, navigationPositions);
          if (!frame.sidebarOpen) {
            assert.equal(frame.macShortDividerLeft, macExpanded.dividerLeft);
          }
        }
        if (expandedAlignment) {
          assert.ok(Math.abs(frame.navigationSurfaceWidth - frame.sidebarWidth) < 0.05);
          assert.ok(
            Math.abs(frame.titleLeft - expandedAlignment.title) < 0.5,
            JSON.stringify(frame),
          );
          assert.ok(Math.abs(frame.dividerLeft - expandedAlignment.divider) < 0.5);
          assert.equal(frame.dividerWidth, Number.parseFloat(expandedAlignment.width));
          assert.ok(Math.abs(frame.underlineLeft - frame.contentLeft) < 0.05);
        }
        const expected =
          frame.title === 'Session A'
            ? 'Question a'
            : frame.title === 'Session B'
              ? 'Question b'
              : undefined;
        assert.ok(frame.rows.length <= 1 && frame.rows.every((row) => row === expected));
      }
      await page.reload();
      await expect(content('a')).toBeVisible();
      await expect(back).toBeDisabled();
      await expect(forward).toBeDisabled();
      if (collapsedAlignment) {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const grip = (await page.locator('#navigation-resize').boundingBox())!;
        await page.mouse.move(grip.x + grip.width / 2, grip.y + 100);
        await page.mouse.down();
        await page.mouse.move(grip.x + 48, grip.y + 100, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => (await titlebarAlignment()).title).toBeGreaterThan(250);
        const resizedAlignment = await titlebarAlignment();
        await toggle.click();
        await expect(search).toBeVisible();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
        await expect.poll(titlebarAlignment).toEqual(collapsedAlignment);
        assert.equal(
          await page.locator('#navigation').evaluate((sidebar) => sidebar.getAnimations().length),
          0,
        );
        await toggle.click();
        await expect(search).toBeVisible();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
        const reopenedAlignment = await titlebarAlignment();
        assert.ok(Math.abs(reopenedAlignment.title - resizedAlignment.title) < 1);
        assert.ok(Math.abs(reopenedAlignment.divider - resizedAlignment.divider) < 1);
      }
      if (macCollapsed) {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const grip = (await page.locator('#navigation-resize').boundingBox())!;
        await page.mouse.move(grip.x + grip.width / 2, grip.y + 100);
        await page.mouse.down();
        await page.mouse.move(grip.x + 100, grip.y + 100, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => (await macTitlebarLayout()).title).toBeGreaterThan(300);
        const resized = await macTitlebarLayout();
        assert.ok(Math.abs(resized.titleInset - 16) < 0.05);
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
        const collapsed = await macTitlebarLayout();
        assert.equal(collapsed.title, macCollapsed.title);
        assert.equal(collapsed.dividerLeft, macCollapsed.dividerLeft);
        assert.deepEqual(collapsed.divider?.gaps, [8, 16]);
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
        const reopened = await macTitlebarLayout();
        assert.ok(Math.abs(reopened.title - resized.title) < 1);
        assert.equal(reopened.divider, null);
      }
      await page.setViewportSize({ width: 800, height: 730 });
      await page.getByRole('button', { name: '资料空间', exact: true }).click();
      const libraryHeading = page.getByRole('heading', { name: '全部资料', exact: true });
      await expect(libraryHeading).toBeVisible();
      await expect(page.locator('.session-header')).toHaveCount(0);
      if (platform === 'windows') {
        assert.equal(await titlebarBottomBorderWidth(), '0px');
        await expect.poll(titlebarSidebarSeam).toBe(true);
      }
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(layout).not.toHaveAttribute('data-animate-width', 'true');
      const barBounds = (await bar.boundingBox())!;
      assert.ok((await libraryHeading.boundingBox())!.y >= barBounds.y + barBounds.height);
      const librarySearch = page.getByRole('searchbox', { name: '搜索资料' });
      const libraryScroll = page.locator('.output-library-scroll');
      await page.locator('.output-library-files > li[data-index="0"]').waitFor();
      const oldTop = await libraryScroll.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
        return node.scrollTop;
      });
      assert.ok(oldTop > 0);
      await page.locator('.output-library-files > li[data-index="31"]').waitFor();
      const readFrames = await libraryScroll.evaluateHandle((viewport) => {
        const frames: { painted: boolean; top: number; pending: boolean }[] = [];
        let frame: number;
        const record = () => {
          const bounds = viewport.getBoundingClientRect();
          const painted = [...viewport.querySelectorAll('.output-library-file')].some((file) => {
            const rect = file.getBoundingClientRect();
            return rect.top < bounds.bottom && rect.bottom > bounds.top && file.checkVisibility();
          });
          frames.push({
            painted,
            top: viewport.scrollTop,
            pending: !!viewport.querySelector('.output-library-results[inert][aria-busy="true"]'),
          });
          frame = requestAnimationFrame(record);
        };
        record();
        return () => {
          cancelAnimationFrame(frame);
          return frames;
        };
      });
      await librarySearch.fill('报告');
      const documents = page.getByRole('button', { name: '文档', exact: true });
      await documents.press('Space');
      await expect(documents).toHaveAttribute('aria-pressed', 'true');
      await expect(documents).toHaveCSS('outline-style', 'solid');
      await page.waitForFunction(() =>
        window.sessionShellFixture.requests.some(
          (request) =>
            request.method === 'outputs.library' &&
            request.search === '报告' &&
            request.category === 'documents',
        ),
      );
      await expect(page.locator('.output-library-results')).not.toHaveAttribute(
        'aria-busy',
        'true',
      );
      await expect(page.locator('.output-library-files > li[data-index="0"]')).toBeInViewport();
      const filterFrames = await readFrames.evaluate((finish) => finish());
      await readFrames.dispose();
      assert.ok(
        filterFrames.every((frame) => frame.painted),
        'no empty frame between results',
      );
      assert.ok(filterFrames.some((frame) => frame.pending && frame.top === oldTop));
      assert.equal(await libraryScroll.evaluate((node) => node.scrollTop), 0);
      const secondFile = page.locator('.output-library-files > [data-index="1"]');
      await expect(secondFile).toBeVisible();
      const moreFile = secondFile.locator('.output-library-row-menu');
      const rowPaint = () =>
        secondFile.evaluate((row) => {
          const toolbar = document.querySelector('.output-library-toolbar')!;
          const more = getComputedStyle(row.querySelector('.output-library-row-menu')!);
          const { x, y, width, height, right } = row.getBoundingClientRect();
          return {
            bounds: [x, y, width, height],
            aligned: Math.abs(right - toolbar.getBoundingClientRect().right) < 0.5,
            fills: [getComputedStyle(row).backgroundColor, more.backgroundColor],
            borders: [getComputedStyle(row).borderWidth, more.borderWidth],
            divider: getComputedStyle(row, '::before').content,
            color: more.color,
          };
        });
      await page.mouse.move(0, 0);
      await expect(moreFile).toHaveCSS('opacity', '0');
      const idleRow = await rowPaint();
      assert.equal(idleRow.aligned, true);
      assert.equal(idleRow.divider, 'none');
      assert.deepEqual(idleRow.fills, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
      assert.deepEqual(idleRow.borders, ['0px', '0px']);
      await secondFile.locator('.output-library-name').hover();
      await expect(moreFile).toHaveCSS('opacity', '1');
      assert.deepEqual(await rowPaint(), idleRow);
      const hoverOpacity = () =>
        secondFile.evaluate((row) => getComputedStyle(row, '::after').opacity);
      await expect.poll(hoverOpacity).toBe('1');
      await moreFile.hover();
      const iconRow = await rowPaint();
      assert.notEqual(iconRow.color, idleRow.color);
      assert.deepEqual(iconRow, { ...idleRow, color: iconRow.color });
      assert.equal(await hoverOpacity(), '1');
      await page.screenshot({ path: path.join(artifact, `output-library-${platform}.png`) });
      await page.mouse.move(0, 0);
      await expect(moreFile).toHaveCSS('opacity', '0');
      assert.equal(await hoverOpacity(), '0');
      await secondFile.locator('.output-library-file').focus();
      await expect(moreFile).toHaveCSS('opacity', '1');
      await secondFile.locator('.output-library-file').press('Tab');
      await expect(moreFile).toBeFocused();
      await expect(moreFile).toHaveCSS('opacity', '1');
      if (platform === 'windows') {
        for (const width of [650, 1440]) {
          await page.setViewportSize({ width, height: 730 });
          await secondFile.locator('.output-library-file').click();
          const preview = page.getByRole('complementary', { name: '资料预览', exact: true });
          await expect(preview).toBeVisible();
          const details = page.locator('#details');
          if (width === 650) await expect(details).toHaveCSS('position', 'absolute');
          else await expect(details).not.toHaveCSS('position', 'absolute');
          await expect.poll(titlebarBottomBorderWidth).toBe('1px');
          await page.screenshot({
            path: path.join(artifact, `output-library-preview-${width}.png`),
          });
          await preview.getByRole('button', { name: '关闭', exact: true }).click();
          await expect(preview).toHaveCount(0);
          await expect.poll(titlebarBottomBorderWidth).toBe('0px');
          await expect(librarySearch).toHaveValue('报告');
        }
        await page.setViewportSize({ width: 800, height: 730 });
      }
      const librarySizes = await utilityControlSizes(page.locator('.output-library-header'));
      assert.deepEqual(librarySizes.title, scheduledSizes.title);
      assert.deepEqual(librarySizes.search, scheduledSizes.search);
      assert.deepEqual(librarySizes.filter, scheduledSizes.filter);
      assert.deepEqual(
        await utilityFilterAppearance(page.locator('.output-library-header')),
        scheduledFilterAppearance,
      );
      await back.click();
      await expect(title).toHaveText('Session A');
      if (platform === 'windows') assert.equal(await titlebarBottomBorderWidth(), '1px');

      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await page.getByRole('button', { name: '插件', exact: true }).click();
      const marketplace = page.locator('.kite-marketplace');
      await expect(marketplace.getByRole('heading', { name: '插件', exact: true })).toBeVisible();
      await expect(marketplace.getByRole('searchbox', { name: '搜索' })).toBeVisible();
      await expect(page.locator('.session-header')).toHaveCount(0);
      if (platform === 'windows') {
        assert.equal(await titlebarBottomBorderWidth(), '0px');
        await expect.poll(titlebarSidebarSeam).toBe(true);
      }
      assert.deepEqual(await utilityControlSizes(marketplace), scheduledSizes);
      await marketplace.getByPlaceholder('搜索 MCP Registry').fill('reports');
      const installedCard = marketplace.locator(
        '[data-marketplace-entry="registry:io.example/summary-notes"]',
      );
      const catalogueCard = marketplace.locator(
        '[data-marketplace-entry="registry:io.example/file-catalogue"]',
      );
      await expect(installedCard.getByRole('button', { name: /更多操作/u })).toBeVisible();
      await expect(catalogueCard.locator('.kite-marketplace-card-meta')).toHaveText('MCP');
      for (const width of [800, 1440]) {
        await page.setViewportSize({ width, height: 730 });
        for (const card of [installedCard, catalogueCard]) {
          const { height, offsets } = await card.evaluate((element) => {
            const center = (node: Element) => {
              const bounds = node.getBoundingClientRect();
              return bounds.top + bounds.height / 2;
            };
            return {
              height: element.getBoundingClientRect().height,
              offsets: [
                '.kite-plugin-identity',
                '.kite-marketplace-card-copy',
                '.kite-marketplace-card-actions',
              ].map((selector) => center(element.querySelector(selector)!) - center(element)),
            };
          });
          assert.ok(
            offsets.every((offset) => Math.abs(offset) < 0.5),
            JSON.stringify({ width, offsets }),
          );
          if (width === 800 && card === installedCard) assert.ok(height < 76);
        }
      }
      await page.setViewportSize({ width: 800, height: 730 });
      const more = installedCard.getByRole('button', { name: /更多操作/u });
      await more.press('Enter');
      await expect(page.getByRole('menuitem', { name: '卸载', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await installedCard.hover();
      await installedCard.screenshot({
        path: path.join(artifact, `marketplace-card-${platform}.png`),
      });
      const clawHub = marketplace.getByRole('button', { name: 'ClawHub', exact: true });
      await clawHub.click();
      await expect(clawHub).toHaveAttribute('aria-pressed', 'true');
      await expect(clawHub).toHaveCSS(
        'background-color',
        scheduledFilterAppearance.selectedBackground,
      );
      await expect(marketplace.getByPlaceholder('搜索 ClawHub')).toBeVisible();
      await page.mouse.move(600, 350);
      assert.deepEqual(await utilityFilterAppearance(marketplace), scheduledFilterAppearance);
      await page.screenshot({ path: path.join(artifact, `plugins-${platform}.png`) });
      await page.setViewportSize({ width: 650, height: 650 });
      const marketplaceSearch = marketplace.getByRole('searchbox', { name: '搜索' });
      const sources = marketplace.getByRole('group', { name: '市场来源' });
      const [marketplaceBox, searchBox, sourceBox] = await Promise.all([
        marketplace.boundingBox(),
        marketplaceSearch.boundingBox(),
        sources.boundingBox(),
      ]);
      assert.ok(marketplaceBox && searchBox && sourceBox);
      assert.ok(Math.abs(marketplaceBox.width - searchBox.width) < 0.5);
      assert.ok(searchBox.y >= sourceBox.y + sourceBox.height);
      await back.click();
      await expect(title).toHaveText('Session A');
      for (const width of [650, 800, 1440]) {
        await page.setViewportSize({ width, height: 730 });
        const layouts: number[][] = [];
        for (const [navigation, heading, searchName] of [
          ['定时任务', '定时任务', '搜索定时任务'],
          ['资料空间', '全部资料', '搜索资料'],
          ['插件', '插件', '搜索'],
        ]) {
          await page.getByRole('button', { name: navigation, exact: true }).click();
          await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
          await expect(
            page.getByRole('searchbox', { name: searchName, exact: true }),
          ).toBeVisible();
          layouts.push(
            await page.locator('main .utility-page-heading').evaluate((heading) => {
              const column = heading.getBoundingClientRect();
              const main = heading.closest('main')!.getBoundingClientRect();
              const search = heading
                .parentElement!.querySelector('input[type="search"]')!
                .getBoundingClientRect();
              const firstFilter = heading.parentElement!.querySelector(
                '.utility-page-toolbar :is([role="tab"], button)',
              )!;
              return [
                column.left - main.left,
                main.right - column.right,
                column.top,
                search.x,
                search.y,
                search.width,
                firstFilter.getBoundingClientRect().top,
              ];
            }),
          );
        }
        const [reference, ...others] = layouts;
        assert.ok(
          Math.abs(reference![0]! - reference![1]!) < 0.5,
          JSON.stringify({ width, layouts }),
        );
        for (const geometry of others) {
          assert.ok(
            geometry.every((value, index) => Math.abs(value - reference![index]!) < 0.5),
            JSON.stringify({ width, layouts }),
          );
        }
      }
      await page.getByRole('button', { name: '新对话', exact: true }).click();
      const newConversation = page.locator('.new-conversation-page');
      await expect(newConversation).toBeVisible();
      await expect(title).toHaveCount(0);
      if (platform === 'macos') {
        const dragRegion = () =>
          newConversation.evaluate((node) => {
            const style = getComputedStyle(node, '::before');
            return [style.content, style.height, style.getPropertyValue('-webkit-app-region')];
          });
        assert.deepEqual(await dragRegion(), ['""', '48px', 'drag']);
        await toggle.click();
        await expect(toggle).toHaveAccessibleName('展开侧栏');
        assert.deepEqual(await dragRegion(), ['""', '48px', 'drag']);
        await search.click();
        await expect(search).toHaveAttribute('aria-expanded', 'true');
        await page.evaluate(() => window.dismissFixtureSearch?.());
        await expect(search).toBeFocused();
      } else {
        await expect(bar).toHaveCSS('-webkit-app-region', 'drag');
      }
      assert.deepEqual(errors, []);
      cases.push({ platform, before, frames, scheduledBorders, errors });
    } finally {
      await page.close();
    }
  }
  return sidebarState ? [sidebarState, ...cases] : cases;
}

function sampleDialogOpening(dialog: Locator) {
  return dialog.evaluate((element) => {
    const snapshot = () => {
      const input = element.querySelector('input');
      return {
        layout: [
          element,
          ...element.querySelectorAll('h2, p[id]:not(.sr-only), input, button'),
        ].map((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return [x, y, width, height];
        }),
        title: input?.value,
        text: element.textContent,
      };
    };
    const frames: ReturnType<typeof snapshot>[] = [];
    let nextFrame = 0;
    const sample = () => {
      if (!element.isConnected) return;
      frames.push(snapshot());
      nextFrame = requestAnimationFrame(sample);
    };
    Reflect.set(element, 'finishOpeningSample', () => {
      cancelAnimationFrame(nextFrame);
      return [...frames, snapshot()];
    });
    sample();
  });
}

async function assertStableDialogOpening(
  dialog: Locator,
  titles?: { initial: string; final: string },
) {
  const frames = await dialog.evaluate(
    (element) =>
      Reflect.get(element, 'finishOpeningSample')() as {
        layout: number[][];
        title?: string;
        text: string;
      }[],
  );
  const first = frames[0]!;
  assert.ok(frames.length > 1);
  if (titles) {
    assert.equal(first.title, titles.initial);
    assert.equal(frames.at(-1)?.title, titles.final);
  } else assert.doesNotMatch(first.text, /Renamed B/);
  for (const frame of frames) {
    assert.deepEqual(frame.layout, first.layout);
    assert.equal(frame.text, first.text);
    assert.doesNotMatch(frame.text, /正在核对/);
  }
}

export async function verifySessionRowActions(browser: Browser, url: string, artifact: string) {
  const deletionNavigation = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 740 }, colorScheme });
    const errors: string[] = [];
    page.on('pageerror', (cause) => errors.push(cause.message));
    try {
      await page.goto(`${url}?manage-sessions=1`);
      const editor = page.locator('.composer textarea');
      const row = (name: string) => page.getByRole('button', { name, exact: true });
      const rowElement = (name: string) => page.locator(`.session-row[aria-label="${name}"]`);
      const open = async (name: string, action: string) => {
        await row(name).click({ button: 'right' });
        await page.getByRole('menuitem', { name: action, exact: true }).click();
      };
      const pending = (phase: string) =>
        page.waitForFunction((phase) => window.sessionShellFixture.pending(phase) === 1, phase);
      const release = (phase: string) =>
        page.evaluate((phase) => window.sessionShellFixture.release(phase), phase);
      const frame = page.locator('.session-header');
      await page.getByText('Reply a', { exact: true }).waitFor();
      await editor.fill('Keep this draft');
      await page.mouse.move(700, 300);
      const headerTitle = frame.locator('.breadcrumb strong');
      const titleAppearance = () =>
        headerTitle.evaluate((node) => {
          const background = getComputedStyle(node.parentElement!.parentElement!).backgroundColor;
          const { color } = getComputedStyle(node);
          const { x, y, width, height } = node.getBoundingClientRect();
          return { background, color, bounds: [x, y, width, height] };
        });
      const idleTitle = await titleAppearance();
      await headerTitle.hover();
      assert.deepEqual(await titleAppearance(), idleTitle);
      await frame.locator('.breadcrumb').hover();
      assert.deepEqual(await titleAppearance(), idleTitle);
      await page.mouse.move(700, 300);
      assert.deepEqual(await titleAppearance(), idleTitle);
      await row('Session B').click({ button: 'right' });
      const panel = page.locator('.session-menu[role="menu"]');
      await panel.waitFor();
      await page.mouse.move(700, 300);
      await expect(panel).toBeVisible();
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await expect(row('Session B')).toBeFocused();
      await row('Session A').focus();
      await page.keyboard.press('ArrowDown');
      assert.equal(
        await row('Session B').evaluate((node) => node === document.activeElement),
        true,
      );
      const focusedHeading = page.locator('.session-heading').filter({ has: row('Session B') });
      await expect(focusedHeading).toHaveCSS('outline-width', '2px');
      await expect(focusedHeading).toHaveCSS('outline-offset', '-2px');
      await expect(row('Session B')).toHaveCSS('outline-style', 'none');
      assert.equal(await rowElement('Session A').getAttribute('aria-current'), 'page');
      await focusedHeading.screenshot({
        path: path.join(artifact, `session-row-focus-${colorScheme}.png`),
      });
      await page.keyboard.press('Tab');
      assert.equal(
        await focusedHeading.evaluate((node) => node.contains(document.activeElement)),
        false,
      );
      await page.keyboard.press('Shift+Tab');
      await expect(row('Session B')).toBeFocused();
      await page.keyboard.press('Shift+F10');
      await panel.waitFor();
      assert.deepEqual(await panel.getByRole('menuitem').allTextContents(), ['重命名', '删除']);
      assert.equal(await rowElement('Session A').getAttribute('aria-current'), 'page');
      assert.equal(await panel.evaluate((node) => getComputedStyle(node).borderRadius), '16px');
      await page.screenshot({ path: path.join(artifact, `session-menu-${colorScheme}.png`) });

      await page.evaluate(() => {
        window.sessionShellFixture.hold();
        const current = document.querySelector('.composer textarea');
        const mutations = {
          frames: [] as { a: boolean; draft: string; same: boolean }[],
          done: false,
        };
        Reflect.set(window, 'sessionFrames', mutations);
        const sample = () => {
          if (mutations.done) return;
          const editor = document.querySelector<HTMLTextAreaElement>('.composer textarea');
          mutations.frames.push({
            a: !!document.querySelector('[aria-label="Session A"][aria-current="page"]'),
            draft: editor?.value ?? '',
            same: current === editor,
          });
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await panel.getByRole('menuitem', { name: '重命名' }).press('Enter');
      const rename = page.getByRole('dialog', { name: '重命名会话' });
      const title = rename.getByRole('textbox', { name: '会话名称' });
      await pending('session-observation');
      await sampleDialogOpening(rename);
      const save = rename.getByRole('button', { name: '保存' });
      assert.equal(await title.evaluate((node) => node === document.activeElement), true);
      await title.fill('Renamed B');
      assert.equal(await save.isDisabled(), true);
      await release('session-observation');
      await expect(save).toBeEnabled();
      await assertStableDialogOpening(rename, { initial: 'Session B', final: 'Renamed B' });
      await title.press('Enter');
      await pending('session-mutation');
      await expect(rename.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
      assert.equal(await rowElement('Session B').count(), 1);
      await page.keyboard.press('Escape');
      assert.equal(await rename.isVisible(), true);
      await page.evaluate(() => {
        const observer = new MutationObserver(() => {
          if (document.querySelector('.native-toast-card'))
            Reflect.set(window, 'sawRenameToast', true);
        });
        observer.observe(document.body, { childList: true, subtree: true });
        Reflect.set(window, 'finishRenameToastSample', () => {
          observer.disconnect();
          return Reflect.get(window, 'sawRenameToast');
        });
      });
      await release('session-mutation');
      await row('Renamed B').waitFor();
      await rename.waitFor({ state: 'hidden' });
      assert.deepEqual(await page.locator('.native-toast-card').allTextContents(), []);
      assert.equal(
        await page.evaluate(() => Reflect.get(window, 'finishRenameToastSample')()),
        undefined,
      );

      await page.evaluate(() => window.sessionShellFixture.resume());
      await open('Renamed B', '删除');
      const remove = page.getByRole('dialog', { name: '删除会话？' });
      const deleted = page
        .locator('.native-toast-card[role="status"]')
        .filter({ hasText: '会话已删除' });
      await expect(remove.getByText(/聊天记录将被删除/)).toBeVisible();
      assert.equal(
        await remove
          .getByRole('button', { name: '取消' })
          .evaluate((node) => node === document.activeElement),
        true,
      );
      await remove.getByRole('button', { name: '取消' }).click();
      await remove.waitFor({ state: 'hidden' });
      assert.equal(await rowElement('Renamed B').count(), 1);
      await expect(deleted).toHaveCount(0);

      await page.evaluate(() => {
        window.sessionShellFixture.hold();
        window.sessionShellFixture.loseNextSessionReceipt();
      });
      await open('Renamed B', '删除');
      await pending('session-observation');
      await sampleDialogOpening(remove);
      const deleteButton = remove.getByRole('button', { name: '删除', exact: true });
      const deleteSpinner = deleteButton.locator('[data-slot="spinner"]');
      assert.equal(await deleteButton.isDisabled(), true);
      await expect(deleteSpinner).toBeHidden();
      await release('session-observation');
      await expect(deleteButton).toBeEnabled();
      await assertStableDialogOpening(remove);
      const idleDeleteBounds = await deleteButton.boundingBox();
      await deleteButton.click();
      await pending('session-mutation');
      await expect(deleteSpinner).toBeVisible();
      await expect(deleteSpinner).toHaveCSS('animation-name', 'loading-ring-rotate');
      await expect(deleteButton).toHaveAttribute('aria-busy', 'true');
      assert.deepEqual(await deleteButton.boundingBox(), idleDeleteBounds);
      await page.keyboard.press('Escape');
      await expect(remove).toBeVisible();
      await expect(deleted).toHaveCount(0);
      assert.equal(await rowElement('Renamed B').count(), 1);
      await release('session-mutation');
      await remove.waitFor({ state: 'hidden' });
      await row('Renamed B').waitFor({ state: 'hidden' });
      await page.locator('.native-toast-card').getByText('会话操作结果待确认。').waitFor();
      await expect(deleted).toHaveCount(0);
      const lookup = row('查询会话操作结果');
      await lookup.waitFor();
      await lookup.click();
      await page.getByRole('menuitem', { name: '删除 · Renamed B' }).click();
      await pending('session-lookup');
      await expect(deleted).toHaveCount(0);
      await release('session-lookup');
      await lookup.waitFor({ state: 'hidden' });
      await expect(rowElement('Renamed B')).toHaveCount(0);
      await expect(page.locator('.native-toast-card')).toHaveCount(1);
      await expect(deleted.getByText('会话已删除', { exact: true })).toBeVisible();
      const observed = await page.evaluate(() => {
        const sample = Reflect.get(window, 'sessionFrames');
        sample.done = true;
        return {
          frames: sample.frames as { a: boolean; draft: string; same: boolean }[],
          requests: window.sessionShellFixture.requests,
        };
      });
      assert.ok(observed.frames.length > 10);
      assert.ok(
        observed.frames.every(({ a, draft, same }) => a && draft === 'Keep this draft' && same),
      );
      assert.equal(observed.requests.filter(({ method }) => method === 'select').length, 0);
      assert.equal(
        observed.requests.filter(({ method }) => method === 'session.directory.submit').length,
        2,
      );
      const lookupRequest = observed.requests.find(
        ({ method }) => method === 'lookupSessionMutation',
      );
      const deleteRequest = observed.requests.find(
        (request) =>
          request.method === 'session.directory.submit' && request.mutation.kind === 'delete',
      );
      assert.equal(
        lookupRequest?.method === 'lookupSessionMutation' ? lookupRequest.commandId : undefined,
        deleteRequest && 'observationId' in deleteRequest
          ? `session-command-${deleteRequest.observationId}`
          : undefined,
      );

      await page.evaluate(() => window.sessionShellFixture.resume());
      await open('Session A', '重命名');
      await page.evaluate(() => window.sessionShellFixture.withdraw());
      await rename.getByText('会话暂不可用，等待连接恢复。').waitFor();
      await title.fill('Discard while disconnected');
      assert.equal(await rename.getByRole('button', { name: '重新核对' }).isDisabled(), true);
      await page.evaluate(() => window.sessionShellFixture.restoreConnection());
      await rename.getByText('会话暂不可用，等待连接恢复。').waitFor({ state: 'hidden' });
      await rename.getByRole('button', { name: '重新核对' }).click();
      await rename.getByRole('button', { name: '保存' }).waitFor();
      assert.equal(await title.inputValue(), 'Discard while disconnected');
      await page.keyboard.press('Escape');
      assert.equal(await editor.inputValue(), 'Keep this draft');

      await open('Session A', '重命名');
      await title.fill('Renamed A');
      await expect(save).toBeEnabled();
      await page.evaluate(() => {
        const bridge = window.sessionShellFixture.bridge;
        const original = bridge.request.bind(bridge);
        bridge.request = async (request) => {
          if (request.method !== 'session.directory.submit') return original(request);
          bridge.request = original;
          await new Promise<void>((resolve) => Reflect.set(window, 'rejectSessionRename', resolve));
          throw Error('session_observation_changed');
        };
      });
      await title.press('Enter');
      await expect(save).toBeDisabled();
      const renameFailure = rename.locator('.native-toast');
      await expect(renameFailure).toHaveCount(0);
      await page.evaluate(() => Reflect.get(window, 'rejectSessionRename')());
      await expect(renameFailure).toContainText('会话状态已变化，请重新核对。');
      await expect(title).toBeFocused();
      await expect(title).toHaveValue('Renamed A');
      await renameFailure.getByRole('button', { name: '关闭提示' }).click();
      await expect(renameFailure).toHaveCount(0);
      await rename.getByRole('button', { name: '重新核对' }).click();
      await expect(save).toBeEnabled();
      await expect(title).toHaveValue('Renamed A');
      await page.keyboard.press('Escape');

      await page.evaluate(() => window.sessionShellFixture.loseNextSessionReceipt());
      await open('Session A', '重命名');
      await title.fill('Renamed A');
      await save.click();
      await row('Renamed A').waitFor();
      await rename.waitFor({ state: 'hidden' });
      await page.locator('.native-toast-card').getByText('会话操作结果待确认。').waitFor();
      await lookup.click();
      await page.getByRole('menuitem', { name: '重命名 · Session A' }).click();
      await lookup.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.native-toast-card').count(), 0);
      await open('Renamed A', '删除');
      await expect(deleteButton).toBeEnabled();
      await expect(deleted).toHaveCount(0);
      await page.evaluate(() => {
        const bridge = window.sessionShellFixture.bridge;
        const original = bridge.request.bind(bridge);
        bridge.request = async (request) => {
          if (request.method !== 'session.directory.submit') return original(request);
          bridge.request = original;
          await new Promise<void>((resolve) => Reflect.set(window, 'rejectSessionDelete', resolve));
          throw Error('session_observation_changed');
        };
      });
      await deleteButton.click();
      await expect(deleteSpinner).toBeVisible();
      await page.evaluate(() => Reflect.get(window, 'rejectSessionDelete')());
      await expect(deleteSpinner).toHaveCount(0);
      await expect(remove.locator('.native-toast')).toContainText('会话状态已变化，请重新核对。');
      await expect(deleted).toHaveCount(0);
      await expect(rowElement('Renamed A')).toHaveCount(1);
      await remove.getByRole('button', { name: '重新核对' }).click();
      await expect(deleteButton).toBeEnabled();
      await page.screenshot({ path: path.join(artifact, `session-delete-${colorScheme}.png`) });
      await page.evaluate(() => window.sessionShellFixture.hold());
      await deleteButton.click();
      await pending('session-mutation');
      await expect(deleteButton).toBeDisabled();
      await expect(deleteSpinner).toBeVisible();
      await expect(editor).toHaveValue('Keep this draft');
      await expect(page.getByText('Reply a', { exact: true })).toBeVisible();
      await page.evaluate(() => window.sessionShellFixture.resume());
      await page.locator('.new-conversation-page').waitFor();
      await expect(frame.locator('.session-header')).toHaveCount(0);
      await row('Renamed A').waitFor({ state: 'hidden' });
      await expect(remove).toBeHidden();
      await expect(deleted.getByText('会话已删除', { exact: true })).toBeVisible();
      assert.equal(await page.getByText('Reply a', { exact: true }).count(), 0);
      await expect(deleted).toHaveCount(0, { timeout: 8000 });
      await expect(page.locator('.new-conversation-page')).toBeVisible();
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
    deletionNavigation.push(await verifyObservedSessionDeletion(browser, url, colorScheme));
  }
  return { sessionRowActions: ['light', 'dark'], deletionNavigation };
}

async function verifyObservedSessionDeletion(
  browser: Browser,
  url: string,
  colorScheme: 'light' | 'dark',
) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 740 }, colorScheme });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${url}?manage-sessions=1&worktree-navigation=1&page-navigation=macos`);
    await expect(page.locator('article.message[data-message-id="m-a"]')).toBeVisible();
    await page.getByRole('button', { name: 'Session B', exact: true }).click();
    await expect(page.locator('article.message[data-message-id="m-b"]')).toBeVisible();
    const editor = page.locator('.composer textarea');
    await editor.fill('Draft owned by Session B');
    const newPage = page.locator('.new-conversation-page');
    const back = page.getByRole('button', { name: '后退', exact: true });
    await expect(back).toBeEnabled();
    await page.evaluate(() => window.sessionShellFixture.deleteSessionFromService('a'));
    await expect(page.locator('.session-row[aria-label="Session A"]')).toHaveCount(0);
    await expect(page.locator('.session-row[aria-label="Session B"]')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(editor).toHaveValue('Draft owned by Session B');
    await expect(newPage).toHaveCount(0);
    await expect(back).toBeDisabled();

    const frames = await page.evaluate(async () => {
      const samples: { page: string; oldReply: boolean; header: boolean }[] = [];
      while (samples.length < 30) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const oldReply = !!document.querySelector('article.message[data-message-id="m-b"]');
        const newConversation = !!document.querySelector('.new-conversation-page');
        samples.push({
          page: newConversation ? 'new' : oldReply ? 'session' : 'empty',
          oldReply,
          header: !!document.querySelector('.session-header'),
        });
        if (samples.length === 5) window.sessionShellFixture.deleteSessionFromService('b');
      }
      return samples;
    });
    const phases = [...new Set(frames.map((sample) => sample.page))];
    assert.deepEqual(phases, ['session', 'new']);
    assert.ok(frames.every((sample) => sample.oldReply === (sample.page === 'session')));
    assert.ok(frames.every((sample) => sample.header === (sample.page === 'session')));
    assert.ok(
      frames
        .slice(frames.findIndex((sample) => sample.page === 'new'))
        .every((sample) => sample.page === 'new'),
    );
    await expect(newPage).toBeVisible();
    await expect(newPage.getByRole('button', { name: '项目', exact: true })).toHaveText(
      'Worktree project',
    );
    await expect(page.locator('.session-row[aria-label="Session B"]')).toHaveCount(0);
    await expect(back).toBeDisabled();
    const newDraft = page.getByRole('textbox', { name: '新对话草稿' });
    await expect(newDraft).toBeEditable();
    await expect(newDraft).toHaveValue('');
    await expect(page.locator('.native-toast-card')).toHaveCount(0);
    await page.evaluate(() => window.remountSessionShellFixture());
    await expect(newPage.getByRole('button', { name: '项目', exact: true })).toHaveText(
      'Worktree project',
    );
    await expect(newDraft).toBeEditable();
    await expect(page.locator('article.message[data-message-id="m-b"]')).toHaveCount(0);
    assert.equal(
      await page.evaluate(() =>
        window.sessionShellFixture.requests.some(({ method }) =>
          ['session.directory.submit', 'conversation.create', 'submit'].includes(method),
        ),
      ),
      false,
    );
    assert.deepEqual(errors, []);
    return { colorScheme, frames: frames.length, phases, project: 'Worktree project' };
  } finally {
    await page.close();
  }
}

async function verifySessionSidebarOrganization(
  browser: Browser,
  url: string,
  artifact: string,
  colorScheme: 'light' | 'dark',
) {
  const page = await browser.newPage({
    viewport: { width: colorScheme === 'dark' ? 820 : 1100, height: 760 },
    colorScheme,
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(`${url}?manage-sessions=1&session-sidebar=1`);
    const editor = page.locator('.composer textarea');
    const projectList = page.getByRole('region', { name: '项目', exact: true });
    const row = (name: string) => page.getByRole('button', { name, exact: true });
    const sessionRow = (name: string) => page.locator(`.session-row[aria-label="${name}"]`);
    const menuItem = (name: string) => page.getByRole('menuitem', { name, exact: true });
    const contextMenu = page.locator('.session-menu[role="menu"]');
    const section = page.getByRole('region', { name: '验收记录', exact: true });
    const pinned = page.getByRole('region', { name: '置顶', exact: true });
    const projectToggle = projectList.getByRole('button', { name: '项目列表', exact: true });
    const pinToggle = pinned.getByRole('button', { name: '置顶', exact: true });
    const pin = page.getByRole('button', { name: '置顶 Session B', exact: true });
    const unpin = pinned.getByRole('button', { name: '取消置顶 Session B', exact: true });
    const sectionToggle = section.getByRole('button', { name: '验收记录', exact: true });
    const primaryActions = [
      '重命名',
      '置顶',
      '标记为未读',
      '新建分区…',
      '从当前会话创建分支',
      '复制为 Markdown',
      '永久删除',
    ];
    const open = async (name: string) => {
      await row(name).click({ button: 'right' });
      await menuItem('重命名').waitFor();
    };
    const sectionDialog = page.getByRole('dialog', { name: '新建分区', exact: true });
    const sectionName = sectionDialog.getByRole('textbox', { name: '分区名称' });
    const saveSection = sectionDialog.getByRole('button', { name: '创建分区', exact: true });
    const keepOriginalView = async () => {
      await expect(page.getByText('Reply a', { exact: true })).toBeVisible();
      await expect(sessionRow('Session A')).toHaveAttribute('aria-current', 'page');
      await expect(editor).toHaveValue('Keep the original draft');
    };
    const foldContent = async (toggle: Locator) => {
      const id = await toggle.getAttribute('aria-controls');
      assert.ok(id);
      return page.locator(`[id="${id}"]`);
    };
    const verifyFoldMotion = async (
      toggle: Locator,
      expanded: boolean,
      key?: 'Enter' | 'Space',
    ) => {
      const content = await foldContent(toggle);
      await content.evaluate((element) => {
        const heights: number[] = [];
        let frame = 0;
        const sample = () => {
          heights.push(element.getBoundingClientRect().height);
          frame = requestAnimationFrame(sample);
        };
        sample();
        Reflect.set(element, 'finishFoldSample', () => {
          cancelAnimationFrame(frame);
          return [...heights, element.getBoundingClientRect().height];
        });
      });
      if (key) await toggle.press(key);
      else await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', String(expanded));
      assert.equal(await content.evaluate((element: HTMLElement) => element.inert), !expanded);
      await expect
        .poll(() => content.evaluate((element) => element.getAnimations().length))
        .toBe(0);
      const heights = await content.evaluate(
        (element) => Reflect.get(element, 'finishFoldSample')() as number[],
      );
      const [before] = heights;
      const after = heights.at(-1);
      const fullHeight = expanded ? after : before;
      assert.equal(expanded ? before : after, 0);
      assert.ok(fullHeight && heights.some((height) => height > 0 && height < fullHeight));
    };
    await expect(editor).toBeEditable();
    await editor.fill('Keep the original draft');
    await expect(projectList.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await page.mouse.move(700, 300);
    await expect(pin).toHaveCSS('opacity', '0');
    await expect(pin).toHaveCSS('pointer-events', 'none');
    const rowWidths = () =>
      sessionRow('Session B').evaluate((node) => ({
        session: node.clientWidth,
        heading: node.parentElement!.clientWidth,
      }));
    const idleWidths = await rowWidths();
    assert.equal(idleWidths.session, idleWidths.heading);
    await row('Session B').hover();
    await expect(pin).toHaveCSS('opacity', '1');
    const pinIcon = await pin.locator('svg').innerHTML();
    assert.ok((await rowWidths()).session < idleWidths.session);
    await page.mouse.move(700, 300);
    await expect(pin).toHaveCSS('opacity', '0');
    assert.deepEqual(await rowWidths(), idleWidths);
    await row('Session B').focus();
    await page.keyboard.press('Tab');
    await expect(pin).toBeFocused();
    await expect(pin).toHaveCSS('opacity', '1');
    await expect(
      page.locator('.session-heading').getByRole('button', { name: /更多操作/u }),
    ).toHaveCount(0);
    await open('Session A');
    await menuItem('从当前会话创建分支').click();
    await expect(contextMenu).toBeHidden();
    const forkDenied = page.getByRole('status').filter({
      hasText: '会话或子 Agent 正在运行，结束后可以创建分支。',
    });
    await expect(forkDenied).toBeVisible();
    await forkDenied.getByRole('button', { name: '关闭提示' }).click();
    await expect(row('Session A（分支）')).toHaveCount(0);
    await keepOriginalView();
    await open('Session B');
    assert.deepEqual(await contextMenu.getByRole('menuitem').allTextContents(), primaryActions);
    await expect(contextMenu.locator('[aria-haspopup="menu"]')).toHaveCount(0);
    await page.screenshot({ path: path.join(artifact, `session-context-menu-${colorScheme}.png`) });
    await menuItem('新建分区…').click();
    await sectionName.fill('验收记录');
    await sectionDialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(sectionDialog).toHaveCount(0);
    await expect(section).toHaveCount(0);
    await keepOriginalView();

    await open('Session B');
    await menuItem('新建分区…').click();
    await sectionName.fill('验收记录');
    await page.evaluate(() => {
      window.sessionShellFixture.hold();
      window.sessionShellFixture.rejectNextSidebarWrite();
    });
    await saveSection.click();
    await page.waitForFunction(() => window.sessionShellFixture.pending('sidebar-change') === 1);
    await expect(saveSection).toBeDisabled();
    await expect(section).toHaveCount(0);
    await expect(sessionRow('Session B')).toBeVisible();
    await page.evaluate(() => window.sessionShellFixture.resume());
    await expect(saveSection).toBeEnabled();
    await expect(sectionName).toHaveValue('验收记录');
    await expect(page.locator('.native-toast-card')).toBeVisible();
    await saveSection.click();
    await expect(sectionDialog).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await expect(sessionRow('Session B')).toHaveCount(1);
    await expect(projectList.getByRole('button', { name: 'Session B', exact: true })).toHaveCount(
      0,
    );

    await page.evaluate(() => window.sessionShellFixture.hold());
    await row('Session B').hover();
    await pin.click();
    await page.waitForFunction(() => window.sessionShellFixture.pending('sidebar-change') === 1);
    await expect(pin).toBeDisabled();
    await expect(section.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await keepOriginalView();
    await page.evaluate(() => window.sessionShellFixture.resume());
    await page.mouse.move(700, 300);
    await expect(unpin).toHaveCSS('opacity', '0');
    const pinnedIdleWidths = await rowWidths();
    assert.equal(pinnedIdleWidths.session, pinnedIdleWidths.heading);
    await row('Session B').hover();
    await expect(unpin).toHaveCSS('opacity', '1');
    assert.notEqual(await unpin.locator('svg').innerHTML(), pinIcon);
    await expect(pinned.getByRole('button', { name: 'Session B', exact: true })).toBeFocused();
    await expect(sessionRow('Session B')).toHaveCount(1);
    const groupPlacement = await page.evaluate(() => {
      const groups = ['置顶', '验收记录', '项目'].map((name) =>
        document.querySelector(`section[aria-label="${name}"]`),
      );
      return {
        sameParent: groups.every((group) => group?.parentElement === groups[0]?.parentElement),
        inlinePositions: groups.map(
          (group) =>
            group
              ?.querySelector(':scope > .sidebar-navigation-heading .session-section-toggle > span')
              ?.getBoundingClientRect().left,
        ),
        topPositions: groups.map((group) => group?.getBoundingClientRect().top),
        bottomPositions: groups.map((group) => group?.getBoundingClientRect().bottom),
      };
    });
    assert.ok(groupPlacement.sameParent);
    assert.ok(groupPlacement.inlinePositions.every((left) => left !== undefined));
    assert.equal(new Set(groupPlacement.inlinePositions).size, 1);
    const [pinTop, sectionTop, projectTop] = groupPlacement.topPositions;
    const [pinBottom, sectionBottom] = groupPlacement.bottomPositions;
    assert.ok(pinTop != null && sectionTop != null && projectTop != null);
    assert.ok(pinTop < sectionTop && sectionTop < projectTop);
    assert.ok(pinBottom != null && sectionBottom != null);
    assert.equal(sectionTop - pinBottom, 8);
    assert.equal(projectTop - sectionBottom, 8);
    const expectTransparentHeading = async (toggle: Locator) => {
      await expect(toggle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(toggle).toHaveCSS('background-image', 'none');
      await expect(toggle).toHaveCSS('box-shadow', 'none');
    };
    for (const toggle of [pinToggle, sectionToggle, projectToggle]) {
      await toggle.hover();
      await expectTransparentHeading(toggle);
      await page.mouse.down();
      try {
        assert.ok(await toggle.evaluate((element) => element.matches(':active')));
        await expectTransparentHeading(toggle);
      } finally {
        await page.mouse.move(700, 300);
        await page.mouse.up();
      }
      await toggle.focus();
      await expectTransparentHeading(toggle);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(toggle).toBeFocused();
      assert.ok(await toggle.evaluate((element) => element.matches(':focus-visible')));
      await expectTransparentHeading(toggle);
      await expect(toggle).toHaveCSS('outline-style', 'solid');
      const arrowGap = await toggle.evaluate((element) => {
        const label = element.querySelector('span')!.getBoundingClientRect();
        const arrow = element.querySelector('svg')!.getBoundingClientRect();
        return arrow.left - label.right;
      });
      assert.ok(arrowGap >= 0 && arrowGap <= 8);
    }
    await editor.focus();
    await page.screenshot({
      path: path.join(artifact, `session-sidebar-organized-${colorScheme}.png`),
    });
    await verifyFoldMotion(pinToggle, false);
    await expect(row('Session B')).toBeHidden();
    const workspaceToggle = projectList.getByRole('button', { name: 'Workspace', exact: true });
    await expect(workspaceToggle).toBeVisible();
    await verifyFoldMotion(pinToggle, true, 'Enter');
    await expect(row('Session B')).toBeVisible();
    await verifyFoldMotion(workspaceToggle, false);
    await expect(row('Session A')).toBeHidden();
    await verifyFoldMotion(projectToggle, false);
    await expectTransparentHeading(projectToggle);
    await expect(workspaceToggle).toBeHidden();
    await expect(projectList.getByRole('button', { name: '添加项目', exact: true })).toBeVisible();
    await expect(row('Session B')).toBeVisible();
    await keepOriginalView();
    await verifyFoldMotion(projectToggle, true, 'Space');
    await expect(workspaceToggle).toHaveAttribute('aria-expanded', 'false');
    await verifyFoldMotion(workspaceToggle, true, 'Enter');
    await expect(row('Session A')).toBeVisible();
    if (colorScheme === 'dark') {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const content = await foldContent(workspaceToggle);
      await expect(content).toHaveCSS('transition-property', 'none');
      await workspaceToggle.click();
      assert.equal(await content.evaluate((element) => element.getBoundingClientRect().height), 0);
      await workspaceToggle.press('Enter');
      await expect(row('Session A')).toBeVisible();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    }

    await open('Session B');
    await expect(menuItem('取消置顶')).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(menuItem('取消置顶')).toBeHidden();
    await page.evaluate(() => {
      window.sessionShellFixture.hold();
      window.sessionShellFixture.rejectNextSidebarWrite();
    });
    await row('Session B').hover();
    await unpin.click();
    await page.waitForFunction(() => window.sessionShellFixture.pending('sidebar-change') === 1);
    await expect(unpin).toBeDisabled();
    await expect(pinned.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await keepOriginalView();
    await page.evaluate(() => window.sessionShellFixture.resume());
    await expect(unpin).toBeEnabled();
    await unpin.click();
    await expect(pinned).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Session B', exact: true })).toBeFocused();
    await keepOriginalView();
    await verifyFoldMotion(sectionToggle, false);
    await expect(row('Session B')).toBeHidden();
    await verifyFoldMotion(sectionToggle, true, 'Space');
    await expect(row('Session B')).toBeVisible();

    await expect
      .poll(() =>
        page.evaluate(async () => {
          const draft = await window.sessionShellFixture.bridge.request({
            method: 'draft.read',
            generation: 1,
            sessionId: 'a',
          });
          return draft && 'content' in draft ? draft.content : undefined;
        }),
      )
      .toBe('Keep the original draft');
    await page.evaluate(() => window.remountSessionShellFixture());
    await expect(section.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await keepOriginalView();
    await open('Session B');
    await expect(
      contextMenu.getByRole('menuitemradio', { name: '验收记录', exact: true }),
    ).toHaveAttribute('aria-checked', 'true');
    await menuItem('移出分区').click();
    await expect(projectList.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();

    await open('Session B');
    await menuItem('标记为未读').click();
    const unreadDot = sessionRow('Session B').locator('.session-unread-dot');
    await page.mouse.move(700, 300);
    await expect(unreadDot).toBeVisible();
    await expect(unreadDot).toHaveCSS('width', '8px');
    await row('Session B').hover();
    await expect(unreadDot).toHaveCSS('display', 'none');
    await expect(pin).toHaveCSS('opacity', '1');
    await expect(sessionRow('Session B')).toHaveAttribute('aria-description', /未读/u);
    await page.mouse.move(700, 300);
    await expect(unreadDot).toBeVisible();
    await open('Session B');
    await menuItem('标记为已读').click();
    await expect(unreadDot).toHaveCount(0);
    await expect(contextMenu).toBeHidden();
    await row('Session B').focus();
    await page.keyboard.press('Shift+F10');
    await expect(menuItem('重命名')).toBeFocused();
    await page.keyboard.press('End');
    await expect(menuItem('永久删除')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(menuItem('复制为 Markdown')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(contextMenu).toBeHidden();
    await keepOriginalView();
    const targetOperations = await page.evaluate(() =>
      window.sessionShellFixture.requests.filter(
        (request) =>
          request.method === 'session.window.open' ||
          request.method === 'session.directory.copyMarkdown',
      ),
    );
    assert.deepEqual(targetOperations, [
      { method: 'session.directory.copyMarkdown', generation: 1, sessionId: 'b' },
    ]);

    const openSectionMenu = async (name: string, viaMore = false) => {
      const group = page.getByRole('region', { name, exact: true });
      const heading = group.getByRole('button', { name, exact: true });
      if (viaMore) {
        await heading.hover();
        await group.getByRole('button', { name: `${name} 更多操作`, exact: true }).click();
      } else {
        await heading.click({ button: 'right' });
      }
      const menu = page.getByRole('menu', { name: `${name} 更多操作`, exact: true });
      await menu.waitFor();
      return menu;
    };
    const initialMenu = await openSectionMenu('验收记录', true);
    assert.deepEqual(await initialMenu.getByRole('menuitem').allTextContents(), [
      '重命名',
      '全部标为已读',
      '新建分区',
      '移除分区',
    ]);
    await expect(menuItem('全部标为已读')).toBeDisabled();
    await page.screenshot({
      path: path.join(artifact, `session-section-menu-${colorScheme}.png`),
    });
    await menuItem('新建分区').click();
    await sectionName.fill('空分区');
    await saveSection.click();
    const emptySection = page.getByRole('region', { name: '空分区', exact: true });
    await expect(emptySection).toBeVisible();
    await expect(emptySection.locator('.session-row')).toHaveCount(0);

    await sectionToggle.click();
    await expect(sectionToggle).toHaveAttribute('aria-expanded', 'false');
    await openSectionMenu('验收记录');
    await expect(
      page.locator('section[aria-label="验收记录"] .session-section-toggle'),
    ).toHaveAttribute('aria-expanded', 'false');
    await menuItem('重命名').click();
    const renameSection = page.getByRole('dialog', { name: '重命名分区' });
    const renameName = renameSection.getByRole('textbox', { name: '分区名称' });
    const renameSave = renameSection.getByRole('button', { name: '保存', exact: true });
    await expect(renameName).toHaveValue('验收记录');
    await expect(renameName).toBeFocused();
    await renameName.fill('空分区');
    await renameSave.click();
    await expect(renameSection.getByRole('alert')).toContainText('已有同名分区');
    await expect(renameName).toHaveValue('空分区');
    await renameName.fill('交付检查');
    await renameSave.click();
    const renamedSection = page.getByRole('region', { name: '交付检查', exact: true });
    const renamedToggle = renamedSection.getByRole('button', { name: '交付检查', exact: true });
    await expect(renamedToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(section).toHaveCount(0);
    await renamedToggle.press('Enter');
    for (const name of ['Session A', 'Session B']) {
      await open(name);
      await contextMenu.getByRole('menuitemradio', { name: '交付检查', exact: true }).click();
      await expect(renamedSection.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await open('Session B');
    await menuItem('置顶').click();
    await expect(pinned.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    for (const name of ['Session A', 'Session B']) {
      await open(name);
      await menuItem('标记为未读').click();
      await expect(sessionRow(name).locator('.session-unread-dot')).toHaveCount(1);
    }
    await page.mouse.move(700, 300);
    await expect(unreadDot).toBeVisible();
    await expect(unpin).toHaveCSS('opacity', '0');
    await pinned.screenshot({ path: path.join(artifact, `pinned-unread-${colorScheme}.png`) });
    await row('Session B').hover();
    await expect(unreadDot).toHaveCSS('display', 'none');
    await expect(unpin).toHaveCSS('opacity', '1');
    await pinned.screenshot({ path: path.join(artifact, `pinned-hover-${colorScheme}.png`) });
    await page.mouse.move(700, 300);
    await expect(unreadDot).toBeVisible();
    await expect(unpin).toHaveCSS('opacity', '0');
    await openSectionMenu('交付检查');
    await menuItem('全部标为已读').click();
    await expect(page.locator('.session-unread-dot')).toHaveCount(0);
    await openSectionMenu('交付检查');
    await expect(menuItem('全部标为已读')).toBeDisabled();
    await menuItem('移除分区').click();
    await expect(renamedSection).toHaveCount(0);
    await expect(projectList.getByRole('button', { name: 'Session A', exact: true })).toBeVisible();
    await expect(pinned.getByRole('button', { name: 'Session B', exact: true })).toBeVisible();
    await expect(projectToggle).toBeFocused();
    await expect(emptySection).toBeVisible();
    await keepOriginalView();

    await open('Session B');
    await menuItem('从当前会话创建分支').click();
    await expect(row('Session B（分支）')).toBeVisible();
    await expect(sessionRow('Session B（分支）')).toHaveAttribute('aria-current', 'page');
    await expect(row('Session B')).toBeVisible();
    assert.deepEqual(errors, []);
    return { colorScheme, groupPlacement, targetOperations };
  } finally {
    await page.close();
  }
}

async function rowActionColors(action: Locator) {
  return action.evaluate((button) => {
    const sample = document.createElement('span');
    button.append(sample);
    try {
      sample.style.color = 'var(--muted-foreground)';
      const muted = getComputedStyle(sample).color;
      sample.style.color = 'var(--foreground)';
      return { muted, highlighted: getComputedStyle(sample).color };
    } finally {
      sample.remove();
    }
  });
}

async function verifySpinnerAfterReorder(page: Page, url: string) {
  await page.goto(`${url}?turn-notifications=1`);
  const rows = page.locator('.session-row');
  const running = page.locator('.session-row [aria-label="会话运行中"]');
  await rows.first().waitFor();
  await page.evaluate(() => {
    window.sessionShellFixture.setTurn('a', 'running', 'run-a', 1000);
    window.sessionShellFixture.setTurn('b', 'completed');
  });
  await expect(running).toHaveCount(1);
  const before = await running.elementHandle();
  await page.evaluate(() => window.sessionShellFixture.setTurn('b', 'running', 'later-b', 2000));
  await expect(rows.first()).toHaveAttribute('aria-label', 'Session B');
  await expect(running).toHaveCount(2);
  assert.equal(await before?.evaluate((node) => node.isConnected), true);
  const frames = await running.evaluateAll(async (nodes) => {
    const result = [];
    for (let frame = 0; frame < 6; frame++) {
      await new Promise(requestAnimationFrame);
      result.push(nodes.map((node) => node.getAnimations()[0]?.currentTime));
    }
    return result;
  });
  assert.ok(frames.every(([first, second]) => typeof first === 'number' && first === second));
}

async function verifySessionRowLoading(page: Page) {
  const row = page.locator('.session-row[aria-label="Session B"]');
  const spinner = row.locator('[data-slot="spinner"][aria-label="会话运行中"]');
  const title = row.locator('.nav-copy');
  await spinner.waitFor();
  const spinnerTimes = () =>
    page.locator('.session-row [data-slot="spinner"]').evaluateAll((nodes) =>
      nodes.map((node) => {
        const animation = node
          .getAnimations()
          .find(
            (item) => item instanceof CSSAnimation && item.animationName === 'loading-ring-rotate',
          );
        return { start: animation?.startTime, time: animation?.currentTime };
      }),
    );
  const verifySharedPhase = async () => {
    const times = await spinnerTimes();
    assert.ok(times.length >= 2);
    assert.ok(times.every(({ start, time }) => start === 0 && typeof time === 'number'));
    assert.ok(times.every(({ time }) => time === times[0]?.time));
  };
  await verifySharedPhase();
  await page.evaluate(() => window.sessionShellFixture.setTurn('b', 'completed'));
  await spinner.waitFor({ state: 'detached' });
  await page.evaluate(() => window.sessionShellFixture.setTurn('b', 'running', 'later-b'));
  await spinner.waitFor();
  await verifySharedPhase();
  assert.ok(
    await row.evaluate((node) => node.clientWidth === node.parentElement!.clientWidth),
    'the session button fills the whole row',
  );
  const loadingPosition = () =>
    spinner.evaluate((node: HTMLSpanElement) => [node.offsetLeft, node.offsetTop]);
  await expect(spinner).toHaveCSS('width', '14px');
  await expect(spinner).toHaveCSS('animation-name', 'loading-ring-rotate');
  const bounds = await title.boundingBox();
  assert.ok(bounds);
  const position = await loadingPosition();
  const sample = async (phase: string, loading = true) => {
    if (loading) {
      await expect(spinner).toBeVisible();
      assert.deepEqual(await loadingPosition(), position, phase);
      assert.deepEqual(await title.boundingBox(), bounds, phase);
    } else {
      await expect(spinner).toBeHidden();
      await expect(spinner).toHaveCSS('position', 'absolute');
      await verifySharedPhase();
      const hovered = await title.boundingBox();
      assert.ok(hovered);
      assert.deepEqual(hovered, { ...bounds, width: hovered.width }, phase);
      assert.ok(hovered.width > bounds.width, 'the hidden indicator releases its space');
    }
    assert.equal(await row.getAttribute('aria-description'), '正在工作', phase);
    return { phase, loading };
  };
  const phases = [await sample('idle')];
  await row.hover();
  phases.push(await sample('hovered', false));
  assert.equal(
    await page.locator('.session-row[aria-label="Session A"] [data-slot="spinner"]').isVisible(),
    true,
  );
  await page.mouse.move(1100, 650);
  phases.push(await sample('pointer left'));
  await verifySharedPhase();
  await row.click({ button: 'right' });
  const menu = page.locator('.session-menu[role="menu"]');
  await menu.waitFor();
  await page.mouse.move(1100, 650);
  phases.push(await sample('menu open'));
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await expect(row).toBeFocused();
  phases.push(await sample('menu closed and session focused'));
  return phases;
}

async function verifyWindowsBackdropLayout(page: Page, url: string, theme: 'light' | 'dark') {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`${url}?settings-geometry=1&manage-sessions=1`);
  await expect(page.locator('.native-window-titlebar')).toBeVisible();
  const results = [];
  const measure = () =>
    page.evaluate(() => {
      const html = document.documentElement;
      const previousMaterial = html.dataset.windowMaterial;
      const selectors = [
        '.native-window-titlebar',
        '.client-panels',
        '#navigation .client-sidebar-panel',
        '.client-content-frame',
        '.session-header',
        '.composer',
        '#details',
      ];
      const panels = selectors.map((selector) => {
        const panel = document.querySelector(selector);
        if (!panel) throw Error(`Missing Windows layout element: ${selector}`);
        return panel;
      });
      const pixel = document.createElement('canvas').getContext('2d')!;
      const alpha = (color: string) => {
        pixel.clearRect(0, 0, 1, 1);
        pixel.fillStyle = color;
        pixel.fillRect(0, 0, 1, 1);
        return Math.round((pixel.getImageData(0, 0, 1, 1).data[3]! * 100) / 255);
      };
      const mark = panels[2]!.querySelector('.brand > svg')!;
      const modes = (['mica', 'acrylic', 'none'] as const).map((material) => {
        html.dataset.windowMaterial = material;
        const workspace = getComputedStyle(panels[1]!);
        const navigationPanel = panels[2]!.closest('#navigation')!;
        const windowFrame = panels[0]!.parentElement!;
        const navigationSurface = getComputedStyle(windowFrame, '::after');
        const contentSurface = getComputedStyle(windowFrame, '::before');
        return {
          material,
          tintAlpha: alpha(navigationSurface.backgroundColor),
          markAlpha: Array.from(mark.querySelectorAll('path'), (path) =>
            alpha(getComputedStyle(path).fill),
          ),
          layout: panels.map((panel) => {
            const { x, y, width, height } = panel.getBoundingClientRect();
            return [x, y, width, height];
          }),
          navigationBlur: navigationSurface.backdropFilter,
          navigationWidth: navigationPanel.getBoundingClientRect().width,
          navigationSurfaceWidth: Number.parseFloat(navigationSurface.width),
          contentSurfaceLeft: Number.parseFloat(contentSurface.left),
          toolbarBackground: getComputedStyle(panels[0]!).backgroundColor,
          sidebarBackground: getComputedStyle(panels[2]!).backgroundColor,
          contentSurfaceBackground: contentSurface.backgroundColor,
          contentBackground: getComputedStyle(panels[3]!).backgroundColor,
          radius: workspace.borderRadius,
          shadow: workspace.boxShadow,
          outline: getComputedStyle(panels[1]!, '::after').content,
        };
      });
      html.dataset.windowMaterial = previousMaterial;
      return modes;
    });
  const verifyLayout = async (width: number) => {
    // The native titlebar updates its divider offset on the next layout frame.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    const modes = await measure();
    const mica = modes[0]!;
    assert.deepEqual(mica.layout[0], [0, 0, width, 40]);
    assert.deepEqual(mica.layout[1], [0, 40, width, 810]);
    const header = page.locator('.native-window-titlebar .session-header');
    await expect(header.locator('.breadcrumb strong')).toBeVisible();
    await expect(page.locator('.client-main-panel .session-header')).toHaveCount(0);
    const headerGeometry = await header.evaluate((node) => {
      const title = node.querySelector('strong')!.getBoundingClientRect();
      const actions = [...node.querySelectorAll<HTMLButtonElement>('button')].map((button) => {
        const { height, right, top } = button.getBoundingClientRect();
        return {
          right,
          center: top + height / 2,
          region: getComputedStyle(button).getPropertyValue('-webkit-app-region'),
        };
      });
      const panel = document.querySelector<HTMLElement>('.client-main-panel')!;
      const host = node.parentElement!;
      const separator = getComputedStyle(host, '::after');
      const toolbar = host.parentElement!;
      const underline = getComputedStyle(toolbar.nextElementSibling!, '::after');
      const heading = node.querySelector('.session-header-heading')!;
      const divider = getComputedStyle(heading, '::before');
      const resizeGrip = getComputedStyle(
        document.querySelector('#navigation-resize')!,
        '::before',
      );
      const contentLeft = panel.getBoundingClientRect().left;
      const navigationRight = document.querySelector('#navigation')!.getBoundingClientRect().right;
      return {
        y: title.top + title.height / 2,
        actions,
        contentOffset: panel.style.getPropertyValue('--session-header-height'),
        background: getComputedStyle(host).backgroundColor,
        separator: [separator.height, separator.right, separator.borderLeftWidth],
        titleInset: title.left - contentLeft,
        divider: [divider.top, divider.bottom, divider.height, divider.width],
        dividerOffset:
          heading.getBoundingClientRect().left + Number.parseFloat(divider.left) - navigationRight,
        dividerMatchesResizeGrip: divider.backgroundColor === resizeGrip.backgroundColor,
        underline: [
          Number.parseFloat(underline.left) - contentLeft,
          underline.bottom,
          underline.borderBottomWidth,
        ],
      };
    });
    assert.equal(headerGeometry.y, 20);
    assert.equal(headerGeometry.contentOffset, '0px');
    assert.equal(headerGeometry.background, 'rgba(0, 0, 0, 0)');
    assert.deepEqual(headerGeometry.separator, ['18px', '-9px', '1px']);
    assert.deepEqual(headerGeometry.divider, ['0px', '0px', '40px', '1px']);
    assert.ok(Math.abs(headerGeometry.dividerOffset) < 0.05, JSON.stringify(headerGeometry));
    assert.equal(headerGeometry.dividerMatchesResizeGrip, true);
    const navigationResize = page.locator('#navigation-resize');
    const handle = (await navigationResize.boundingBox())!;
    await page.mouse.move(handle.x + 0.5, handle.y + 60);
    await expect
      .poll(() =>
        navigationResize.evaluate((node) => {
          const body = getComputedStyle(node, '::before');
          const titlebar = getComputedStyle(
            document.querySelector('.native-window-titlebar')!,
            '::after',
          );
          return [body.width, body.backgroundColor, titlebar.width, titlebar.backgroundColor];
        }),
      )
      .toEqual(['1px', 'rgb(128, 128, 128)', '1px', 'rgb(128, 128, 128)']);
    await page.mouse.move(100, 125);
    assert.ok(Math.abs(headerGeometry.titleInset - 16) < 0.05);
    assert.equal(headerGeometry.underline[1], '810px');
    assert.equal(headerGeometry.underline[2], '1px');
    assert.ok(Math.abs(Number(headerGeometry.underline[0])) < 0.05);
    assert.ok(headerGeometry.actions.length > 0);
    assert.ok(
      headerGeometry.actions.every(
        ({ right, center, region }) =>
          right <= width - 144 && center === 20 && region === 'no-drag',
      ),
    );
    for (const mode of modes) {
      assert.deepEqual(mode.layout, mica.layout, `${width}px ${mode.material}`);
      assert.equal(mode.radius, '0px');
      assert.equal(mode.shadow, 'none');
      assert.equal(mode.outline, 'none');
      assert.notEqual(mode.contentBackground, 'rgba(0, 0, 0, 0)');
      assert.equal(mode.toolbarBackground, 'rgba(0, 0, 0, 0)');
      assert.equal(mode.sidebarBackground, 'rgba(0, 0, 0, 0)');
      assert.equal(mode.contentSurfaceBackground, mode.contentBackground);
      assert.ok(Math.abs(mode.navigationSurfaceWidth - mode.navigationWidth) < 0.05);
      assert.ok(Math.abs(mode.contentSurfaceLeft - mode.navigationWidth) < 0.05);
      assert.equal(mode.navigationBlur === 'none', mode.material === 'none');
      const solid = mode.material === 'none';
      assert.equal(mode.tintAlpha, solid ? 100 : theme === 'dark' ? 55 : 60);
      assert.deepEqual(
        mode.markAlpha,
        solid ? [100, 100, 100] : theme === 'dark' ? [50, 85, 31] : [46, 85, 65],
      );
    }
    return modes;
  };
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 850 });
    results.push({ width, detailsOpen: false, modes: await verifyLayout(width) });
    if (width === 1280) {
      const tabs = page.getByRole('button', { name: '浏览面板', exact: true });
      const tabsAppearance = () =>
        tabs.evaluate((button) => ({
          background: getComputedStyle(button).backgroundColor,
          icon: button.querySelector('svg')!.innerHTML,
        }));
      const closedAppearance = await tabsAppearance();
      await tabs.click();
      await expect(tabs).toHaveAttribute('aria-expanded', 'true');
      await expect(
        page.locator('#session-tabs').getByRole('button', { name: '关闭浏览面板', exact: true }),
      ).toBeVisible();
      const selectedTab = page.getByRole('tab', { selected: true });
      const activeChip = page.locator('#session-tabs .session-tab[data-active="true"]');
      await expect(activeChip).toHaveCSS('border-top-width', '0px');
      await expect(activeChip).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await selectedTab.press('ArrowLeft');
      await expect(selectedTab).toHaveCSS('outline-width', '2px');
      await expect
        .poll(async () => (await page.locator('#details').boundingBox())?.width)
        .toBeGreaterThan(0);
      results.push({ width, detailsOpen: true, modes: await verifyLayout(width) });
      await page.mouse.move(600, 300);
      const openAppearance = await tabsAppearance();
      assert.equal(openAppearance.icon, closedAppearance.icon);
      await expect
        .poll(async () => (await tabsAppearance()).background)
        .not.toBe(closedAppearance.background);
      await tabs.click();
      await expect(tabs).toHaveAttribute('aria-expanded', 'false');
      await expect(tabs).toBeFocused();
      await page.mouse.move(600, 300);
      await expect.poll(tabsAppearance).toEqual(closedAppearance);
    }
  }
  await page.locator('.primary-navigation .new-session').click();
  await expect(page.locator('.welcome-kite')).toBeVisible();
  const editor = page.locator('.composer textarea');
  const composer = page.locator('form.composer');
  await editor.evaluate((node) => node.blur());
  const fill = await composer.evaluate((node) => getComputedStyle(node).backgroundColor);
  await expect(composer).toHaveCSS('border-width', '0px');
  await expect(composer).toHaveCSS('box-shadow', 'none');
  await editor.click();
  await expect(editor).toBeFocused();
  await expect(composer).toHaveCSS('box-shadow', 'none');
  await expect(composer).toHaveCSS('border-width', '0px');
  await expect(composer).toHaveCSS('background-color', fill);

  // Computed fill alone cannot catch an opaque panel hiding the material below the SVG.
  for (const material of ['mica', 'acrylic', 'none'] as const) {
    await page.evaluate((value) => {
      document.documentElement.dataset.windowMaterial = value;
    }, material);
    const image = await page.screenshot({ omitBackground: true, scale: 'css' });
    const samples = await page.evaluate(
      async (src) => {
        const bitmap = new Image();
        bitmap.src = src;
        await bitmap.decode();
        const ctx = document.createElement('canvas').getContext('2d')!;
        const alpha = (x: number, y: number) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.drawImage(bitmap, Math.floor(x), Math.floor(y), 1, 1, 0, 0, 1, 1);
          return ctx.getImageData(0, 0, 1, 1).data[3]!;
        };
        const sail = document.querySelector<SVGGElement>('.kite-sail')!;
        const wing = new DOMPoint(146, 42).matrixTransform(sail.getScreenCTM()!);
        const blank = new DOMPoint(70, 30).matrixTransform(sail.getScreenCTM()!);
        const panel = document.querySelector('.client-main-panel')!.getBoundingClientRect();
        return {
          wing: alpha(wing.x, wing.y),
          blank: alpha(blank.x, blank.y),
          footer: alpha(panel.x + 4, panel.bottom - 10),
        };
      },
      `data:image/png;base64,${image.toString('base64')}`,
    );
    assert.equal(samples.blank, 255);
    assert.equal(samples.footer, 255);
    if (material === 'none') assert.equal(samples.wing, 255);
    else assert.ok(Math.abs(samples.wing / 255 - (theme === 'light' ? 0.46 : 0.5)) < 0.01);
  }
  await page.getByRole('button', { name: 'Session A', exact: true }).click();
  await expect(editor).toHaveValue('Draft A');
  return results;
}

async function verifyWorkspaceName(page: Page, url: string, artifact: string, theme: string) {
  await page.goto(`${url}?worktree-navigation=1&rename-workspaces=1`);
  const project = page.locator('.workspace-group').first();
  const row = project.locator('.space-row');
  const more = project.locator('.space-more');
  const edit = page.getByRole('menuitem', { name: '编辑名称', exact: true });
  const dialog = page.getByRole('dialog', { name: '编辑项目名称' });
  const input = dialog.getByRole('textbox', { name: '项目名称' });
  const draft = page.locator('.composer textarea');
  await expect(draft).toHaveValue('Draft A');
  await expect(row).toHaveText('Workspace');
  const expanded = await row.getAttribute('aria-expanded');

  await row.hover();
  const actions = project.locator('.sidebar-actions button');
  await expect(actions).toHaveCount(2);
  await expect(actions.nth(0)).toHaveAccessibleName('Workspace 更多操作');
  await expect(actions.nth(1)).toHaveAccessibleName('在 Workspace 中新建对话');
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Workspace 更多操作', exact: true });
  await expect(menu.getByRole('menuitem')).toHaveText(['编辑名称', '移除项目']);
  await expect(row).toHaveAttribute('aria-expanded', expanded!);
  await menu.screenshot({ path: path.join(artifact, `sidebar-${theme}-rename-menu.png`) });
  await edit.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Workspace');
  assert.deepEqual(
    await input.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd]),
    [0, 9],
  );
  await input.fill('取消的名称');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(row).toHaveText('Workspace');

  await page.keyboard.press('Enter');
  await expect(edit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await input.fill('   ');
  await input.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('请输入项目名称。');
  await expect(input).toBeFocused();
  await page.evaluate(() => {
    const bridge = window.sessionShellFixture.bridge;
    const original = bridge.request.bind(bridge);
    bridge.request = async (request) => {
      if (request.method !== 'workspace.rename') return original(request);
      bridge.request = original;
      await new Promise<void>((resolve) => Reflect.set(window, 'settleRename', resolve));
      throw Error('workspace_name_unavailable');
    };
  });
  const name = '项目显示名';
  await input.fill(name);
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await expect(row).toHaveText('Workspace');
  await page.evaluate(() => Reflect.get(window, 'settleRename')());
  const failureToast = dialog.locator('.native-toast');
  await expect(failureToast).toContainText('项目名称保存失败，请重试。');
  await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveValue(name);
  await expect(row).toHaveText('Workspace');
  await page.screenshot({ path: path.join(artifact, `sidebar-${theme}-rename-retry.png`) });
  await failureToast.getByRole('button', { name: '关闭提示' }).click();
  await expect(failureToast).toHaveCount(0);

  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(row).toHaveText(name);
  await expect(row).toHaveAttribute('aria-expanded', expanded!);
  await expect(project.getByRole('button', { name: 'Session A', exact: true })).toBeVisible();
  await expect(draft).toHaveValue('Draft A');
  await expect(page.locator('.workspace-group').nth(1).locator('.space-row')).toHaveText(
    'Worktree project',
  );
  await page.screenshot({ path: path.join(artifact, `sidebar-${theme}-rename-saved.png`) });

  await page.reload();
  await expect(row).toHaveText(name);
  await expect(draft).toHaveValue('Draft A');
  await row.hover();
  await project.getByRole('button', { name: `在 ${name} 中新建对话`, exact: true }).click();
  const trigger = page.getByRole('button', { name: '项目', exact: true });
  await expect(trigger).toHaveText(name);
  await expect(draft).toBeEditable();
  await expect(draft).toBeFocused();
  await trigger.click();
  const search = page.getByRole('textbox', { name: '搜索项目' });
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(search).toHaveCSS('border-width', '0px');
  await expect(search).toHaveCSS('box-shadow', 'none');
  await search.fill(name);
  await page.keyboard.press('Tab');
  await search.focus();
  await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(search).toHaveCSS('outline-style', 'none');
  const selected = page.locator('.project-search-option[aria-pressed="true"]');
  await expect(selected).toHaveText(name);
  await expect(selected).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await search.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveText(name);
}

async function verifyLeftDividerResize(page: Page) {
  const divider = page.locator('#navigation-resize');
  const drag = async (delta: number) => {
    const box = (await divider.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + 100;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 6 });
    await page.mouse.up();
  };
  const initial = (await divider.boundingBox())!;
  await drag(48);
  const resized = (await divider.boundingBox())!;
  assert.ok(resized.x > initial.x + 30);
  await page.mouse.dblclick(resized.x + resized.width / 2, resized.y + 100);
  await expect(page.getByRole('button', { name: '收起侧栏', exact: true })).toBeVisible();
  assert.equal((await divider.boundingBox())?.x, resized.x);
  await drag(initial.x - resized.x);
  assert.ok(Math.abs((await divider.boundingBox())!.x - initial.x) < 1);
}

async function verifyRightDividerFeedback(page: Page) {
  const tabs = page.getByRole('button', { name: '浏览面板', exact: true });
  await tabs.click();
  await page.waitForFunction(
    () => (document.querySelector('#details')?.getBoundingClientRect().width ?? 0) >= 280,
  );
  const divider = page.locator('#details-resize');
  const line = () =>
    divider.evaluate((node) => {
      const { backgroundColor, width } = getComputedStyle(node, '::before');
      return { backgroundColor, width };
    });
  await page.mouse.move(100, 125);
  const idle = await line();
  const hover = { backgroundColor: 'rgb(128, 128, 128)', width: '1px' };
  const dragging = { ...hover, width: '3px' };
  assert.notEqual(idle.backgroundColor, hover.backgroundColor);
  const box = (await divider.boundingBox())!;
  const x = box.x + 0.5;
  const y = box.y + 60;
  await page.mouse.move(x, y);
  await expect(divider).toHaveAttribute('data-separator', 'hover');
  assert.deepEqual(await line(), idle);
  await page.mouse.move(x + 40, y);
  assert.deepEqual(await line(), idle);

  await page.mouse.move(x, y);
  await expect.poll(line).toEqual(hover);
  await page.mouse.move(x, -10);
  assert.deepEqual(await line(), idle);

  await page.mouse.move(x, y);
  await expect.poll(line).toEqual(hover);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(line).toEqual(idle);
  await page.mouse.move(x, y + 1);
  await expect(divider).toHaveAttribute('data-separator', 'hover');
  assert.deepEqual(await line(), idle);
  await page.mouse.down();
  assert.deepEqual(await line(), dragging);
  await page.mouse.move(x - 44, y);
  await expect(divider).toHaveAttribute('data-separator', 'active');
  await expect.poll(line).toEqual(dragging);
  await divider.dispatchEvent('pointercancel', { pointerType: 'mouse', pointerId: 1 });
  await expect.poll(line).toEqual(idle);
  await page.mouse.up();

  const resized = (await divider.boundingBox())!;
  assert.ok(resized.x < box.x - 30);
  const tabsStrip = page.getByRole('tablist', { name: '浏览面板标签页' });
  await page.mouse.dblclick(resized.x + 0.5, y);
  await expect(tabsStrip).toBeVisible();
  assert.equal((await divider.boundingBox())?.x, resized.x);
  await page.mouse.move(resized.x + 0.5, y);
  await expect.poll(line).toEqual(hover);
  await page.mouse.move(resized.x + 40, y);
  await expect.poll(line).toEqual(idle);
  await tabs.click();
  await expect(divider).toHaveAttribute('aria-disabled', 'true');
}

async function verifyReadingColors(page: Page, theme: 'light' | 'dark') {
  // Exercise the normal reading state before pending messages or overlays are introduced.
  const gray = (light: number, dark: number) => {
    const level = theme === 'light' ? light : dark;
    return `rgb(${level}, ${level}, ${level})`;
  };
  await expect(page.getByText('Reply a', { exact: true })).toHaveCSS('color', gray(34, 224));
  await expect(page.locator('.client-main-panel')).toHaveCSS('background-color', gray(255, 29));
  await expect(page.locator('.user-message-body')).toHaveCSS('background-color', gray(238, 50));
  await expect(page.locator('form.composer')).toHaveCSS('background-color', gray(242, 46));
  const send = page.locator('.composer-action');
  await expect(send).toHaveCSS('background-color', gray(37, 222));
  await expect(send.locator('svg')).toHaveCSS('color', gray(255, 29));
  // A delayed fill can leave the new arrow almost invisible against the previous fill.
  await expect(send).toHaveCSS('transition-property', 'none');
  await expect(page.locator('.session-row.selected')).toHaveCSS('color', gray(34, 224));
  await expect(page.locator('.composer textarea.prompt-editor')).toHaveCSS('font-size', '13px');
}

/** Exercise Native pending transitions with actual Sidebar controls and production CSS. */
export async function verifySidebarActions(browser: Browser, url: string, artifact: string) {
  const cases = [];
  for (const theme of ['light', 'dark'] as const) {
    const organization = await verifySessionSidebarOrganization(browser, url, artifact, theme);
    const page = await browser.newPage({
      viewport: { width: 1280, height: 850 },
      colorScheme: theme,
    });
    const errors: string[] = [];
    page.on('pageerror', (cause) => errors.push(cause.message));
    try {
      await verifySpinnerAfterReorder(page, url);
      await page.goto(`${url}?worktree-navigation=1&manage-sessions=1`);
      await page.waitForFunction(() => {
        const model = document.querySelector<HTMLButtonElement>('[data-model-trigger]');
        return model && !model.disabled;
      });
      await verifyLeftDividerResize(page);
      await verifyRightDividerFeedback(page);
      const sessionLoading = await verifySessionRowLoading(page);
      await page.evaluate(() => window.sessionShellFixture.setActive(false));
      await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).waitFor();
      await verifyReadingColors(page, theme);
      const rowActions = '.space-new-session,.space-more';
      const selector = `.session-search-trigger,.space-add,${rowActions}`;
      const search = page.getByRole('button', { name: '搜索会话', exact: true });
      const add = page.getByRole('button', { name: '添加项目', exact: true });
      const appearance = (button: Locator) =>
        button.evaluate((node) => {
          const { backgroundColor, borderRadius, boxShadow, color, height, width } =
            getComputedStyle(node);
          const icon = node.querySelector('svg')!;
          return {
            backgroundColor,
            borderRadius,
            boxShadow,
            color,
            height,
            width,
            iconSize: [getComputedStyle(icon).width, getComputedStyle(icon).height],
          };
        });
      await page.evaluate((selector) => {
        const original = [...document.querySelectorAll(selector)].map((node) => ({
          node,
          parent: node.parentElement,
        }));
        Reflect.set(window, 'readSidebarActions', () =>
          [...document.querySelectorAll<HTMLButtonElement>(selector)].map((node, index) => {
            const parent = node.parentElement!;
            const buttonOpacity = Number(getComputedStyle(node).opacity);
            const groupOpacity = Number(getComputedStyle(parent).opacity);
            return {
              opacity: buttonOpacity * groupOpacity,
              buttonOpacity,
              groupOpacity,
              disabled: node.disabled,
              same: node === original[index]?.node && parent === original[index].parent,
            };
          }),
        );
      }, selector);
      type ActionSample = {
        opacity: number;
        buttonOpacity: number;
        groupOpacity: number;
        disabled: boolean;
        same: boolean;
      };
      const read = () =>
        page.evaluate(() => Reflect.get(window, 'readSidebarActions')() as ActionSample[]);
      const shown = async (target: string, opacity: number) => {
        await page.waitForFunction(
          ({ target, opacity }) =>
            [...document.querySelectorAll(target)].every(
              (node) =>
                Number(getComputedStyle(node).opacity) *
                  Number(getComputedStyle(node.parentElement!).opacity) ===
                opacity,
            ),
          { target, opacity },
        );
      };
      const hidden = () => shown(rowActions, 0);
      // Keep the real Native handlers, holding only the external picker/submission response.
      await page.evaluate(() => {
        const bridge = window.sessionShellFixture.bridge;
        const original = bridge.request.bind(bridge);
        bridge.request = async (request) => {
          if (request.method === 'workspace.pick' || request.method === 'submit') {
            Reflect.set(window, 'sidebarHeldMethod', request.method);
            await new Promise<void>((resolve) =>
              Reflect.set(window, 'releaseSidebarAction', resolve),
            );
            Reflect.set(window, 'sidebarHeldMethod', null);
            return null; // Cancel picker / unconfirmed submission, then recover normally.
          }
          return original(request);
        };
      });
      await page.mouse.move(1100, 650);
      await hidden();
      const initial = await read();
      assert.deepEqual(
        initial.map((item) => item.opacity),
        [1, 1, 0, 0, 0, 0],
      );
      const header = page.locator('.nav-label');
      const headerStyle = await appearance(search);
      assert.deepEqual(await appearance(add), headerStyle);
      await header.screenshot({ path: path.join(artifact, `sidebar-${theme}-header-idle.png`) });
      await search.hover();
      await expect
        .poll(async () => (await appearance(search)).backgroundColor)
        .not.toBe(headerStyle.backgroundColor);
      await search.evaluate(async (node) => {
        await Promise.all(node.getAnimations().map((animation) => animation.finished));
      });
      const hoverStyle = await appearance(search);
      await add.hover();
      await expect.poll(() => appearance(add)).toEqual(hoverStyle);
      await header.screenshot({ path: path.join(artifact, `sidebar-${theme}-header-hover.png`) });
      await page.mouse.move(1100, 650);
      await expect.poll(() => appearance(add)).toEqual(headerStyle);
      await search.focus();
      await page.keyboard.press('Tab');
      await expect(add).toBeFocused();
      assert.equal(await add.evaluate((node) => node.matches(':focus-visible')), true);
      await page.keyboard.press('Shift+Tab');
      await expect(search).toBeFocused();
      // Even a stronger button opacity must not take ownership of row visibility.
      const override = await page.addStyleTag({ content: `${rowActions}{opacity:.65!important}` });
      await hidden();
      const overridden = await read();
      assert.ok(
        overridden.slice(2).every((item) => item.buttonOpacity === 0.65 && item.groupOpacity === 0),
      );
      await override.evaluate((node) => node.parentNode?.removeChild(node));
      // Clicking Add must not reveal either workspace's actions while the picker is open.
      await page.locator('.composer textarea').click();
      await add.click();
      await page.waitForFunction(
        () => Reflect.get(window, 'sidebarHeldMethod') === 'workspace.pick',
      );
      await expect(add).toBeDisabled();
      const picking = await read();
      assert.deepEqual(
        picking.slice(0, 2).map((item) => item.opacity),
        [1, 1],
      );
      assert.ok(picking.slice(1).every((item) => item.disabled));
      assert.ok(picking.slice(2).every((item) => item.opacity === 0));
      await page.mouse.move(1100, 650);
      await header.screenshot({ path: path.join(artifact, `sidebar-${theme}-header-picker.png`) });
      await page.locator('.space-heading').first().hover();
      await shown('.workspace-group:first-child .space-new-session', 1);
      assert.ok((await read()).slice(4).every((item) => item.opacity === 0));
      await page.evaluate(() => Reflect.get(window, 'releaseSidebarAction')());
      await expect(add).toBeEnabled();
      await page.locator('.composer textarea').click();
      await hidden();
      // Sample every painted frame through sending, pending and response recovery.
      await page.evaluate(() => {
        const read = Reflect.get(window, 'readSidebarActions') as () => ActionSample[];
        const state = { active: true, frames: [] as ActionSample[][] };
        Reflect.set(window, 'sidebarActionFrames', state);
        const tick = () => {
          if (!state.active) return;
          state.frames.push(read());
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      // Send the fixture's saved draft so this case can focus on the pending submission.
      const draft = page.locator('.composer textarea');
      await expect(draft).toHaveValue('Draft A');
      await page.getByRole('button', { name: '发送明确的新轮次', exact: true }).click();
      await page.waitForFunction(() => Reflect.get(window, 'sidebarHeldMethod') === 'submit');
      await expect(add).toBeDisabled();
      await page.screenshot({ path: path.join(artifact, `sidebar-${theme}-sending.png`) });
      await page.evaluate(() => Reflect.get(window, 'releaseSidebarAction')());
      await expect(add).toBeEnabled();
      await expect(draft).toHaveValue('Draft A');
      await hidden();
      const frames = await page.evaluate(() => {
        const state = Reflect.get(window, 'sidebarActionFrames');
        state.active = false;
        return state.frames as ActionSample[][];
      });
      assert.ok(frames.some((frame) => frame.slice(1).every((item) => item.disabled)));
      assert.ok(frames.some((frame) => frame.slice(1).every((item) => !item.disabled)));
      assert.ok(
        frames.every(
          ([search, add, ...rows]) =>
            rows.length === initial.length - 2 &&
            search?.same &&
            search.opacity === 1 &&
            add?.same &&
            add.groupOpacity === 1 &&
            add.opacity === 1 &&
            rows.every(
              (item) =>
                item.opacity === 0 &&
                item.groupOpacity === 0 &&
                item.same &&
                item.buttonOpacity === 1,
            ),
        ),
      );
      const projectMore = page.locator('.space-more').first();
      const projectNew = page.locator('.space-new-session').first();
      const projectActionInset = () =>
        projectNew.evaluate((button) => {
          const row = button.closest('.space-heading')!.getBoundingClientRect();
          return row.right - button.getBoundingClientRect().right;
        });
      assert.equal(await projectActionInset(), 4);
      const moreIcon = projectMore.locator('svg');
      const newIcon = projectNew.locator('svg');
      const colors = await rowActionColors(projectMore);
      await page.locator('.space-row').first().hover();
      await expect(moreIcon).toHaveCSS('color', colors.muted);
      await expect(newIcon).toHaveCSS('color', colors.muted);
      await projectMore.hover();
      await expect(moreIcon).toHaveCSS('color', colors.highlighted);
      await expect(newIcon).toHaveCSS('color', colors.muted);
      await projectNew.hover();
      await expect(moreIcon).toHaveCSS('color', colors.muted);
      await expect(newIcon).toHaveCSS('color', colors.highlighted);
      assert.equal(await projectActionInset(), 4);
      await page
        .locator('.space-heading')
        .first()
        .screenshot({
          path: path.join(artifact, `sidebar-${theme}-project-action-hover.png`),
        });
      await page.mouse.move(1100, 650);

      // Keyboard access still reveals an otherwise hidden row.
      await page.locator('.space-row').first().focus();
      await page.keyboard.press('Tab');
      await expect(projectMore).toBeFocused();
      await expect(moreIcon).toHaveCSS('color', colors.muted);
      await page.keyboard.press('Tab');
      await expect(projectNew).toBeFocused();
      assert.equal(await projectActionInset(), 4);
      await expect(newIcon).toHaveCSS('color', colors.muted);
      await shown('.workspace-group:first-child .space-new-session', 1);
      assert.ok((await read()).slice(4).every((item) => item.opacity === 0));
      await page.locator('.space-heading').first().hover();
      await page.locator('.space-more').first().click();
      await page.mouse.move(1100, 650);
      assert.equal(
        await page.locator('.space-heading').first().getAttribute('data-menu-active'),
        'true',
      );
      assert.ok((await read()).slice(2, 4).every((item) => item.opacity === 1));
      await page.keyboard.press('Escape');
      await page.locator('.composer textarea').click();
      await hidden();
      assert.deepEqual(errors, []);
      assert.ok((await read()).every((item) => item.same));

      const tasks = page.getByRole('button', { name: '定时任务', exact: true });
      const plugins = page
        .getByRole('navigation', { name: '主要导航' })
        .getByRole('button', { name: '插件', exact: true });
      const newSession = page.getByRole('button', { name: '新对话', exact: true });
      const session = page.getByRole('button', { name: 'Session A', exact: true });
      const current = page.locator('#navigation [aria-current="page"]');
      const transparent = 'rgba(0, 0, 0, 0)';
      const highlightBackground =
        theme === 'light' ? 'rgba(0, 0, 0, 0.04)' : 'rgba(255, 255, 255, 0.05)';
      const selectedBackground =
        theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.09)';
      const expectNavigationBackground = async (target: Locator, color: string) => {
        await expect(target).toHaveCSS('background-color', color);
        await expect(target).toHaveCSS('background-image', 'none');
      };
      const expectPressBackground = async (
        action: Locator,
        background: string,
        idle: string,
        target = action,
      ) => {
        await action.hover();
        await expectNavigationBackground(target, background);
        await page.mouse.down();
        try {
          assert.equal(await action.evaluate((node) => node.matches(':active')), true);
          await expectNavigationBackground(target, background);
        } finally {
          await page.mouse.move(1100, 650);
          await page.mouse.up();
        }
        await expectNavigationBackground(target, idle);
      };
      const spaceHeadingRow = page.locator('.space-heading').first();
      const space = spaceHeadingRow.locator('.space-row');
      await expectPressBackground(space, highlightBackground, transparent, spaceHeadingRow);
      const sessionHeading = page.locator('.session-heading').filter({ has: session });
      await expectPressBackground(session, selectedBackground, selectedBackground, sessionHeading);
      for (const action of [newSession, tasks, plugins]) {
        await expectNavigationBackground(action, transparent);
        await expectPressBackground(action, highlightBackground, transparent);
      }
      const navigationFrames = await tasks.evaluateHandle((button) => {
        const navigation = button.closest('#navigation')!;
        const samples: {
          current: boolean;
          background: string;
          tint: string;
          currentCount: number;
        }[] = [];
        const state = { recording: true, samples };
        const sample = () => {
          if (!state.recording) return;
          const style = getComputedStyle(button);
          samples.push({
            current: button.getAttribute('aria-current') === 'page',
            background: style.backgroundColor,
            tint: style.backgroundImage,
            currentCount: navigation.querySelectorAll('[aria-current="page"]').length,
          });
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        return state;
      });
      await tasks.click();
      await expect(page.locator('.scheduled-page')).toBeVisible();
      await page.mouse.move(1100, 650);
      await expect(current).toHaveText('定时任务');
      await expectNavigationBackground(tasks, selectedBackground);
      await expect(tasks.locator('.button-label')).toHaveCSS('font-weight', '400');
      await expectPressBackground(tasks, selectedBackground, selectedBackground);

      await page.getByRole('button', { name: '新建', exact: true }).click();
      const name = page.getByRole('textbox', { name: '名称', exact: true });
      await name.click();
      await name.fill('定时任务草稿');
      await expect(name).toBeFocused();
      await expect(current).toHaveText('定时任务');
      await expectNavigationBackground(
        page.locator('.scheduled-tasks-navigation'),
        selectedBackground,
      );
      await page.screenshot({ path: path.join(artifact, `sidebar-${theme}-scheduled-editor.png`) });
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await expect(name).toBeHidden();
      await expectNavigationBackground(tasks, selectedBackground);

      await plugins.click();
      await expect(page.locator('.kite-plugin-storefront h1')).toHaveText(/插件$/u);
      await page.mouse.move(1100, 650);
      await expect(current).toHaveText('插件');
      await expectNavigationBackground(plugins, selectedBackground);
      await expectNavigationBackground(tasks, transparent);
      await expect(tasks.locator('.button-label')).toHaveCSS('font-weight', '400');

      await session.click();
      await expect(current).toHaveText('Session A');
      await expectNavigationBackground(plugins, transparent);
      await expectNavigationBackground(tasks, transparent);
      await expect(draft).toHaveValue('Draft A');
      await expect(page.getByText('Reply a', { exact: true })).toHaveCount(1);
      const scheduledNavigation = await navigationFrames.evaluate((state) => {
        state.recording = false;
        return state.samples;
      });
      await navigationFrames.dispose();
      assert.ok(scheduledNavigation.some((frame) => frame.current));
      for (const frame of scheduledNavigation) {
        assert.ok(frame.currentCount <= 1);
        if (frame.current) {
          assert.equal(frame.background, selectedBackground);
          assert.equal(frame.tint, 'none');
        }
      }

      await page.evaluate(() => {
        const fixture = window.sessionShellFixture;
        for (const id of ['c', 'd', 'e', 'f', 'g']) fixture.registerSession(id);
        const request = fixture.bridge.request.bind(fixture.bridge);
        fixture.bridge.request = async (input) => {
          const result = await request(input);
          if (!result || !('directory' in result) || !result.directory) return result;
          return {
            ...result,
            directory: {
              ...result.directory,
              workspaces: [
                ...result.directory.workspaces,
                { id: 'empty', name: 'Empty workspace', rootUri: 'file:///empty' },
              ],
            },
          };
        };
        fixture.publish();
      });
      const navigationColor = await tasks.evaluate((node) => getComputedStyle(node).color);
      const currentColor = theme === 'light' ? 'rgb(34, 34, 34)' : 'rgb(224, 224, 224)';
      assert.equal(navigationColor, theme === 'light' ? 'rgb(70, 70, 70)' : 'rgb(191, 191, 191)');
      const headingColor = theme === 'light' ? 'rgb(94, 94, 94)' : 'rgb(172, 172, 172)';
      const moreSessions = page.getByRole('button', { name: '展开更多', exact: true });
      const emptySpace = page.getByText('暂无聊天', { exact: true });
      const expectNavigationColor = async (labels: Locator, color = navigationColor) => {
        const labelsAndColors = await labels.evaluateAll((nodes) =>
          nodes.map((node) => ({
            selected: !!node.closest('[aria-current="page"], [aria-pressed="true"]'),
            actual: getComputedStyle(node).color,
          })),
        );
        assert.ok(labelsAndColors.length > 0);
        for (const { selected, actual } of labelsAndColors)
          assert.equal(actual, selected ? currentColor : color);
      };
      await expect(moreSessions).toBeVisible();
      await expect(emptySpace).toBeVisible();
      const directoryLabels = page.locator('.workspace-directory .nav-copy strong');
      const projectHeading = page
        .getByRole('complementary', { name: '项目与会话' })
        .locator('.nav-label');
      await expect(projectHeading.locator('> span')).toHaveText('项目');
      await expect(projectHeading.locator('> span')).toHaveCSS('color', headingColor);
      await expectNavigationColor(directoryLabels);
      await expect(moreSessions).toHaveCSS('color', navigationColor);
      await expect(emptySpace).toHaveCSS('color', navigationColor);
      await expectPressBackground(moreSessions, highlightBackground, transparent);
      await moreSessions.hover();
      await expectNavigationBackground(moreSessions, highlightBackground);
      await page.locator('#navigation').screenshot({
        path: path.join(artifact, `sidebar-${theme}-navigation-color.png`),
      });
      await moreSessions.click();
      await expect(moreSessions).toBeHidden();
      await expectNavigationBackground(sessionHeading, selectedBackground);
      await expectNavigationColor(directoryLabels);
      const unselectedSession = page.locator('.session-heading:not(.selected)').first();
      await expect(session.locator('.nav-copy strong')).toHaveCSS('font-weight', '400');
      await expect(unselectedSession.locator('.nav-copy strong')).toHaveCSS('font-weight', '400');
      await expectPressBackground(
        unselectedSession.locator('.session-row'),
        highlightBackground,
        transparent,
        unselectedSession,
      );

      const rowStyle = (row: Locator) =>
        row.evaluate((node) => {
          const { height, paddingInlineStart, columnGap, borderRadius, fontSize, fontWeight } =
            getComputedStyle(node);
          return { height, paddingInlineStart, columnGap, borderRadius, fontSize, fontWeight };
        });
      const headingStyle = (heading: Locator) =>
        heading.evaluate((node) => {
          const { height, paddingInlineStart, fontSize, fontWeight } = getComputedStyle(node);
          return { height, paddingInlineStart, fontSize, fontWeight };
        });
      const primaryRow = await rowStyle(tasks);
      const primaryHeading = await headingStyle(projectHeading);
      assert.deepEqual(await rowStyle(page.locator('.space-row').first()), primaryRow);
      const primaryActions = page.locator('.primary-navigation .sidebar-navigation-row');
      assert.deepEqual(await expectNavigationAlignment(primaryActions), [
        '新对话',
        '资料空间',
        '定时任务',
        '插件',
      ]);
      await page.getByRole('button', { name: '打开设置', exact: true }).click();
      const settingsLabels = page.locator(
        '.native-settings-rail-heading, .native-settings-rail nav button > span',
      );
      const settingsHeadings = page.locator(
        '.native-settings-rail .sidebar-navigation-heading > span',
      );
      const appearanceCategory = page.getByRole('button', { name: '外观', exact: true });
      const generalCategory = page.getByRole('button', { name: '常规', exact: true });
      await expect(appearanceCategory).toBeVisible();
      await expectNavigationColor(settingsLabels);
      await expectNavigationColor(settingsHeadings, headingColor);
      const settingsActions = page.locator('.native-settings-rail .sidebar-navigation-action');
      await expectNavigationAlignment(settingsActions);
      await page.locator('html').evaluate((node) => {
        node.dataset.platform = 'windows';
      });
      await page.setViewportSize({ width: 1280, height: 851 });
      const dialogPixelTop = await page
        .getByRole('dialog', { name: '设置', exact: true })
        .evaluate((node) => node.getBoundingClientRect().top * window.devicePixelRatio);
      assert.ok(Math.abs(dialogPixelTop - Math.round(dialogPixelTop)) < 0.01);
      await expectNavigationAlignment(settingsActions);
      assert.deepEqual(await rowStyle(appearanceCategory), primaryRow);
      assert.deepEqual(
        await headingStyle(
          page.locator('.native-settings-rail .sidebar-navigation-heading').first(),
        ),
        primaryHeading,
      );
      const settingsGroup = page
        .locator('.native-settings-rail section.sidebar-navigation-list')
        .first();
      await expect(settingsGroup).toHaveCSS('row-gap', '2px');
      await expectNavigationBackground(generalCategory, selectedBackground);
      await expectPressBackground(generalCategory, selectedBackground, selectedBackground);
      await expectPressBackground(appearanceCategory, highlightBackground, transparent);
      await expectNavigationBackground(generalCategory, selectedBackground);
      await appearanceCategory.click();
      await expect(appearanceCategory).toHaveAttribute('aria-pressed', 'true');
      await expectNavigationBackground(appearanceCategory, selectedBackground);
      await expectNavigationBackground(generalCategory, transparent);
      await page.mouse.move(1100, 650);
      await expectNavigationBackground(appearanceCategory, selectedBackground);
      await expectNavigationColor(settingsLabels);
      await expectNavigationColor(settingsHeadings, headingColor);
      const themeChoice = (name: string) => page.getByRole('radio', { name, exact: true });
      const system = themeChoice('跟随系统');
      const light = themeChoice('浅色');
      const dark = themeChoice('深色');
      const themeRoot = page.locator('html');
      await expect(system).toBeChecked();
      const preview = page.locator('.theme-preview');
      const previews = await preview.evaluateAll((nodes) =>
        nodes.map((item) =>
          Array.from(item.querySelectorAll('svg'), (svg) => getComputedStyle(svg).backgroundColor),
        ),
      );
      const day = 'rgb(255, 255, 255)';
      const night = 'rgb(29, 29, 29)';
      assert.deepEqual(previews, [[day, night], [day], [night]]);
      await preview.nth(2).click();
      await expect(dark).toBeChecked();
      await expect(themeRoot).toHaveAttribute('data-theme', 'dark');
      await dark.press('ArrowLeft');
      await expect(light).toBeFocused();
      await expect(light).toBeChecked();
      await expect(themeRoot).toHaveAttribute('data-theme', 'light');
      assert.equal(await page.evaluate(() => localStorage.getItem('kite.desktop.theme')), 'light');
      await light.press('ArrowLeft');
      await expect(system).toBeChecked();
      await expect(themeRoot).toHaveAttribute('data-theme', theme);
      assert.equal(await page.evaluate(() => localStorage.getItem('kite.desktop.theme')), 'system');
      await page.locator('.native-settings-rail').screenshot({
        path: path.join(artifact, `sidebar-${theme}-settings-color.png`),
      });
      await page.setViewportSize({ width: 800, height: 850 });
      const settingsBack = page.locator('.native-settings-back');
      await expect(settingsBack).toBeVisible();
      await expect(settingsBack).toHaveCSS('color', navigationColor);
      await settingsBack.click();
      await expect(appearanceCategory).toBeFocused();
      await expectNavigationBackground(appearanceCategory, selectedBackground);
      await expectNavigationColor(settingsLabels);
      await expectNavigationColor(settingsHeadings, headingColor);
      await expectNavigationAlignment(settingsActions);
      await page.getByRole('button', { name: '关闭设置', exact: true }).click();
      await expect(draft).toHaveValue('Draft A');
      const windowsBackdrops = await verifyWindowsBackdropLayout(page, url, theme);
      await verifyWorkspaceName(page, url, artifact, theme);
      assert.deepEqual(errors, []);
      cases.push({
        theme,
        sessionLoading,
        initial,
        overridden,
        picking,
        frames,
        scheduledNavigation,
        organization,
        windowsBackdrops,
        errors,
      });
    } finally {
      await page.close();
    }
  }
  const touch = await browser.newPage({ hasTouch: true, isMobile: true });
  try {
    await touch.goto(`${url}?worktree-navigation=1&rename-workspaces=1`);
    await touch.waitForFunction(() => document.querySelector('.space-more'));
    assert.equal(await touch.evaluate(() => matchMedia('(hover: none)').matches), true);
    assert.ok(
      await touch
        .locator('.space-add,.space-new-session,.space-more')
        .evaluateAll((nodes) =>
          nodes.every(
            (node) =>
              Number(getComputedStyle(node).opacity) *
                Number(getComputedStyle(node.parentElement!).opacity) ===
              1,
          ),
        ),
    );
    await touch.evaluate(() => {
      const bridge = window.sessionShellFixture.bridge;
      const original = bridge.request.bind(bridge);
      bridge.request = async (request) => {
        if (request.method !== 'workspace.pick') return original(request);
        await new Promise<void>((resolve) => Reflect.set(window, 'releaseSidebarPicker', resolve));
        return null;
      };
    });
    await touch.getByRole('button', { name: '添加项目', exact: true }).click();
    await touch.waitForFunction(
      () => document.querySelector<HTMLButtonElement>('.space-add')!.disabled,
    );
    assert.ok(
      await touch
        .locator('.space-add,.space-new-session,.space-more')
        .evaluateAll((nodes) =>
          nodes.every(
            (node) =>
              (node as HTMLButtonElement).disabled &&
              Number(getComputedStyle(node).opacity) === 1 &&
              Number(getComputedStyle(node.parentElement!).opacity) === 1,
          ),
        ),
    );
    await touch.evaluate(() => Reflect.get(window, 'releaseSidebarPicker')());
    await touch.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('.space-add')!.disabled,
    );
  } finally {
    await touch.close();
  }
  return cases;
}
