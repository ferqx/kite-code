import assert from 'node:assert/strict';
import path from 'node:path';
import { type Browser, expect, type Locator } from 'playwright/test';
import type {} from './session-shell-browser.fixture';
import { measureControlAlignment } from './session-shell-geometry.fixture';
import { openSessionTool } from './session-tool-tab.fixture';

export async function expectSettingsClear(rail: Locator, input: Locator) {
  const clear = rail.getByRole('button', { name: '清除搜索' });
  const idleBorder = await input.evaluate((node) => getComputedStyle(node).boxShadow);
  const expectTransparentFocus = async () => {
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(input).toHaveCSS('box-shadow', idleBorder);
  };
  await expect(clear).toHaveCount(0);
  await input.click();
  await expectTransparentFocus();
  await input.pressSequentially('213213');
  await expectTransparentFocus();
  await expect(clear.locator('svg')).toBeVisible();
  await clear.click();
  await expect(input).toHaveValue('');
  await expectTransparentFocus();
  await expect(clear).toHaveCount(0);
  await input.fill('外观');
  await input.press('Tab');
  await expect(clear).toBeFocused();
  await clear.press('Escape');
  await expect(input).toHaveValue('');
  await expectTransparentFocus();
}

export async function expectSettingsInsets(primary: Locator, category: Locator) {
  const insets = (row: Locator) =>
    row.evaluate((node) => {
      const rail = node.closest('.sidebar, .native-settings-rail')!.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      return [rect.left - rail.left, rail.right - rect.right];
    });
  for (const platform of ['macos', 'windows']) {
    await primary.page().evaluate((value) => {
      document.documentElement.dataset.platform = value;
    }, platform);
    assert.deepEqual(await insets(category), await insets(primary));
  }
}

export async function expectNavigationAlignment(buttons: Locator) {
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
    await page.goto(
      `${url}?page-navigation=windows&worktree-navigation&manage-sessions&workspace-git`,
    );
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

    await openSessionTool(page, '变更');
    const changesPanel = page.locator('.session-changes-content');
    await expect(changesPanel).toBeVisible();
    await expect(strip).toBeVisible();
    await expect(strip.getByRole('tab')).toHaveCount(3);
    await page.getByRole('button', { name: '关闭标签页：变更', exact: true }).click();
    await expect(changesPanel).toBeHidden();
    await expect(strip).toBeVisible();
    assert.equal(await tabIdentity(), activeTab);
    await closeBrowse.click();
    await expect(strip).toBeHidden();

    // A standalone Changes dock opens wide. With Browse already open its 320px
    // allocation is intentionally preserved and cannot shrink further.
    await openSessionTool(page, '变更');
    await expect(changesPanel).toBeVisible();
    await expect(strip).toBeVisible();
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
      // Returning from Tasks can reuse a completed turn while selection is pending.
      await page.evaluate(() => window.sessionShellFixture.setActive(false));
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
      await page.getByRole('button', { name: '浏览面板', exact: true }).click();
      const dockHeader = page.locator('#session-tabs .session-tabs-heading');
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
      await dockHeader.getByRole('button', { name: '关闭浏览面板', exact: true }).click();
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
            const returnLinks = document.querySelectorAll(
              '.scheduled-tasks-page .utility-back-link, .session-header .utility-back-link',
            );
            if (
              returnLinks.length !== Number(hasTaskDetail) ||
              (hasTaskDetail && !returnLinks[0]?.closest('.session-header'))
            )
              taskViewIssues.push('Task return link outside its navigation state');
            const toast = document.querySelector('.native-toast-card')?.textContent;
            if (
              toast &&
              !(
                toast === '定时任务已删除' &&
                !document.querySelector('.scheduled-card[aria-label="每月报告"]')
              )
            )
              taskViewIssues.push(toast);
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
      await expect(page.locator('.native-toast-card')).toHaveText('定时任务已删除');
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
      await expect(dialog.getByRole('heading', { name: '新建定时任务' })).toBeVisible();
      await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toHaveCount(0);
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
        // The centered form can cover the middle of the sidebar button in narrow windows.
        const point = { x: x + Math.min(12, width / 2), y: y + height / 2 };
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
      const resizedTitle = (await (expandedAlignment ? titlebarAlignment() : macTitlebarLayout()))
        .title;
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
      assert.deepEqual(await utilityControlSizes(marketplace), {
        ...scheduledSizes,
        action: [scheduledSizes.action![0], 36],
      });
      const categories = marketplace.getByRole('tablist', { name: '插件分类' });
      await expect(categories.getByRole('tab')).toHaveText(['应用', '技能', 'MCP']);
      const linear = marketplace.locator('[data-marketplace-entry="kite-apps:linear"]');
      const searchPlugins = marketplace.getByPlaceholder('搜索应用');
      await searchPlugins.fill('Linear');
      await expect(marketplace.locator('.kite-marketplace-card')).toHaveCount(1);
      await expect(linear.getByRole('button', { name: '连接 Linear' })).toBeVisible();
      const verifyPluginHeader = async (label: string) => {
        const link = taskHeader.getByRole('link', { name: label, exact: true });
        await expect(link).toBeVisible();
        await expect(page.locator('main .utility-back-link')).toHaveCount(0);
        await expect(link).toHaveCSS('-webkit-app-region', 'no-drag');
        await expect(link).toHaveCSS('text-decoration-line', 'none');
        const bounds = (await link.boundingBox())!;
        assert.equal(bounds.x, resizedTitle);
        assert.equal(bounds.y + bounds.height / 2, rowY);
        assert.equal((await horizontalBounds(link.locator('svg'))).left, resizedTitle);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        return link;
      };
      const linearDetails = linear.getByRole('button', { name: '查看 Linear 详情', exact: true });
      await linearDetails.click();
      const toPlugins = await verifyPluginHeader('返回插件');
      await page.screenshot({ path: path.join(artifact, `plugin-detail-${platform}.png`) });
      await toPlugins.click();
      await expect(linearDetails).toBeFocused();
      await expect(searchPlugins).toHaveValue('Linear');
      await expect(taskHeader).toHaveCount(0);
      await linearDetails.click();
      await verifyPluginHeader('返回插件');
      await back.click();
      await expect(linearDetails).toBeFocused();
      await categories.getByRole('tab', { name: '技能' }).click();
      await expect(marketplace.getByRole('button', { name: '查看 示例 Skill 详情' })).toBeVisible();
      await expect(marketplace.getByPlaceholder('搜索技能')).toHaveValue('');
      const skillDetails = marketplace.getByRole('button', { name: '查看 示例 Skill 详情' });
      await skillDetails.click();
      const toSkills = await verifyPluginHeader('返回技能');
      await toSkills.click();
      await expect(skillDetails).toBeFocused();
      await expect(taskHeader).toHaveCount(0);
      await categories.getByRole('tab', { name: '应用', exact: true }).click();
      await expect(searchPlugins).toHaveValue('Linear');
      for (const width of [800, 1440]) {
        await page.setViewportSize({ width, height: 730 });
        const measure = await linear.evaluate((element) => {
          const center = (selector: string) => {
            const rect = element.querySelector(selector)!.getBoundingClientRect();
            return rect.top + rect.height / 2;
          };
          return [
            '.kite-plugin-identity',
            '.kite-marketplace-card-copy',
            ':scope > button:not(.kite-marketplace-card-entry)',
          ].map(center);
        });
        assert.ok(Math.max(...measure) - Math.min(...measure) < 1);
      }
      await linear.hover();
      await linear.screenshot({ path: path.join(artifact, `marketplace-card-${platform}.png`) });
      await page.mouse.move(600, 350);
      assert.deepEqual(await utilityFilterAppearance(marketplace), scheduledFilterAppearance);
      await searchPlugins.fill('');
      await page.mouse.move(600, 350);
      await page.screenshot({ path: path.join(artifact, `plugins-${platform}.png`) });
      await page.setViewportSize({ width: 650, height: 650 });
      const marketplaceSearch = marketplace.locator('.plugin-settings-search-actions');
      await expect(marketplaceSearch).toBeVisible();
      const sources = categories;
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
          ['插件', '插件', '搜索应用'],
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
              const input = heading.parentElement!.querySelector('input[type="search"]')!;
              const search = (
                input.closest('.plugin-settings-search-actions') ?? input
              ).getBoundingClientRect();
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
        const shortDividerContent = () =>
          bar.evaluate((node) => getComputedStyle(node, '::after').content);
        const dragRegion = () =>
          page.locator('.client-main-panel[data-page="new-conversation-page"]').evaluate((node) => {
            const style = getComputedStyle(node, '::before');
            return [style.content, style.height, style.getPropertyValue('-webkit-app-region')];
          });
        assert.deepEqual(await dragRegion(), ['""', '48px', 'drag']);
        assert.equal(await shortDividerContent(), 'none');
        await toggle.click();
        await expect(toggle).toHaveAccessibleName('展开侧栏');
        assert.deepEqual(await dragRegion(), ['""', '48px', 'drag']);
        assert.equal(await shortDividerContent(), 'none');
        await search.click();
        await expect(search).toHaveAttribute('aria-expanded', 'true');
        await page.evaluate(() => window.dismissFixtureSearch?.());
        await expect(search).toBeFocused();
        await toggle.click();
        await expect(toggle).toHaveAccessibleName('收起侧栏');
        assert.equal(await shortDividerContent(), 'none');
        await page.getByRole('button', { name: 'Session A', exact: true }).click();
        await expect(title).toHaveText('Session A');
        assert.equal(await shortDividerContent(), 'none');
        await toggle.click();
        await expect(toggle).toHaveAccessibleName('展开侧栏');
        assert.equal(await shortDividerContent(), '""');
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

export function sampleDialogOpening(dialog: Locator) {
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

export async function assertStableDialogOpening(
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
