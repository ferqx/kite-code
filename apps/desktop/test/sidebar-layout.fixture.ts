import assert from 'node:assert/strict';
import path from 'node:path';
import { type Browser, expect, type Locator, type Page } from 'playwright/test';
import type {} from './session-shell-browser.fixture';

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
      await page.setViewportSize({ width: 510, height: 500 });
      const create = page.getByRole('button', { name: '新建', exact: true });
      await create.click();
      const createDialog = page.getByRole('dialog', { name: '新建定时任务' });
      const taskName = createDialog.getByRole('textbox', { name: /名称/ });
      await expect(taskName).toBeFocused();
      await expect(taskName).toHaveAttribute('placeholder', '输入任务名称');
      await expect(taskName).toHaveValue('');
      await taskName.fill('晨间问候');
      await expect(createDialog.locator('input[name="name"]:placeholder-shown')).toHaveCount(0);
      await taskName.clear();
      await expect(createDialog.locator('input[name="name"]:placeholder-shown')).toBeVisible();
      const createProject = createDialog.getByRole('button', { name: '项目', exact: true });
      const settings = createDialog.getByRole('button', { name: '更多设置', exact: true });
      await expect(createProject).toHaveText('不关联项目');
      await expect(settings).toHaveCount(0);
      await expect(createDialog.getByText('运行位置')).toHaveCount(0);
      const picker = page.getByRole('dialog', { name: '项目', exact: true });
      const projectSearch = picker.getByRole('textbox', { name: '搜索项目' });
      const noProject = picker.getByRole('button', { name: '不关联项目', exact: true });
      await createProject.click();
      await expect(projectSearch).toBeFocused();
      await expect(noProject).toHaveAttribute('aria-pressed', 'true');
      await projectSearch.fill('missing');
      await expect(picker.getByRole('button', { name: /添加项目/ })).toHaveCount(0);
      await expect(picker.getByText('没有匹配的项目')).toBeVisible();
      await expect(noProject).toBeVisible();
      await projectSearch.press('Escape');
      await expect(createProject).toBeFocused();
      await createProject.click();
      await expect(projectSearch).toHaveValue('');
      await projectSearch.fill('  WORKSpacE ');
      await projectSearch.press('Enter');
      await expect(createProject).toHaveText('Workspace');
      await expect(createProject).toBeFocused();
      await expect(createDialog).toBeVisible();
      await settings.click();
      const options = page.getByRole('dialog', { name: '更多设置', exact: true });
      const tree = options.getByRole('switch', { name: '新建工作树' });
      const branch = options.getByRole('button', { name: '起始分支' });
      await expect(tree).not.toBeChecked();
      await expect(branch).toHaveCount(0);
      await tree.click();
      await expect(branch).toHaveText('跟随当前分支');
      await branch.click();
      await expect(page.getByRole('menuitemradio', { name: /main/ })).toHaveCount(1);
      await page.getByRole('menuitemradio', { name: 'release/next' }).click();
      await expect(branch).toHaveText('release/next');
      await expect(branch).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(options).toHaveCount(0);
      await expect(settings).toBeFocused();
      await expect(createDialog.getByText('工作树 · release/next')).toBeVisible();
      await page.screenshot({ path: path.join(artifact, `scheduled-branch-${platform}.png`) });
      await createProject.click();
      await noProject.click();
      await expect(settings).toHaveCount(0);
      await expect(createDialog.getByText('工作树 · release/next')).toHaveCount(0);
      const scrollport = async (dialog: Locator) => {
        await expect(dialog.getByRole('button', { name: '错过运行时' })).toHaveCount(0);
        const time = (await dialog.locator('input[type="time"]').boundingBox())!;
        const zone = (await dialog.getByRole('button', { name: '时区' }).boundingBox())!;
        expect(zone.x).toBeGreaterThan(time.x + time.width);
        expect(Math.abs(zone.y - time.y)).toBeLessThan(1);
        const result = await dialog.evaluate((node) => {
          const body = node.querySelector<HTMLElement>('.dialog-body')!;
          const footer = node.querySelector('.dialog-footer')!;
          const top = footer.getBoundingClientRect().top;
          body.scrollTop = body.scrollHeight;
          return {
            gap:
              node.getBoundingClientRect().left +
              node.clientLeft +
              node.clientWidth -
              body.getBoundingClientRect().right,
            horizontalOverflow: body.scrollWidth - body.clientWidth,
            scrolled: body.scrollTop > 0,
            fixed: footer.getBoundingClientRect().top === top,
          };
        });
        expect(Math.abs(result.gap)).toBeLessThan(1);
        expect(result.horizontalOverflow).toBe(0);
        expect(result.scrolled).toBe(true);
        expect(result.fixed).toBe(true);
      };
      await scrollport(createDialog);
      await expect(
        createDialog.getByRole('button', { name: '权限：自动审批', exact: true }),
      ).toHaveText('自动审批');
      const taskModel = createDialog.locator('[data-model-trigger]');
      await expect(createDialog.locator('[data-effort-trigger]')).toHaveCount(0);
      await expect(createDialog.getByText('请选择模型。')).toHaveCount(0);
      await taskModel.click();
      const models = page.getByRole('dialog', { name: '模型与思考程度', exact: true });
      const modelSearch = models.getByRole('combobox');
      const modelList = models.locator('[data-model-scroll]');
      await expect(modelSearch).toBeFocused();
      await expect(modelList).toHaveCSS('height', '124px');
      await expect(models.getByRole('slider')).toHaveCount(0);
      await models.getByRole('option', { name: '选择模型 model-b' }).click();
      const effort = models.getByRole('slider', { name: '思考程度' });
      await expect(effort).toHaveAttribute('aria-valuetext', '中');
      await expect(modelList).toHaveCSS('height', '124px');
      await modelSearch.fill('no-such-model');
      await expect(models.getByRole('option')).toHaveCount(0);
      await expect(modelList).toHaveCSS('height', '124px');
      await expect(effort).toBeInViewport({ ratio: 1 });
      await modelSearch.clear();
      await effort.press('End');
      await expect(effort).toHaveAttribute('aria-valuetext', '高');
      await page.screenshot({ path: path.join(artifact, `scheduled-effort-${platform}.png`) });
      await page.keyboard.press('Escape');
      await expect(models).toHaveCount(0);
      await expect(taskModel).toBeFocused();
      await expect(taskModel).toHaveAccessibleName(
        '模型：Model B Extended Reasoning Route，思考程度：高',
      );
      await page.keyboard.press('Escape');
      await expect(create).toBeFocused();

      await more.click();
      await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
      const editDialog = page.getByRole('dialog', { name: '编辑定时任务' });
      await scrollport(editDialog);
      const permissions = editDialog.getByRole('button', { name: /^权限：(跟随默认|完全访问)$/ });
      await expect(permissions).toHaveText('跟随默认');
      await permissions.click();
      const permissionMenu = page.getByRole('menu', { name: '权限' });
      await expect(permissionMenu.getByText('如何处理操作请求？', { exact: true })).toHaveCount(0);
      await expect(permissionMenu.locator('small')).toHaveCount(0);
      await expect(permissionMenu.getByRole('menuitemradio')).toHaveText([
        '跟随默认',
        '工作区内修改',
        '自动审批',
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
      await expect(projectSearch).toBeFocused();
      await expect(picker.getByRole('button', { name: /添加项目/ })).toHaveCount(0);
      await noProject.click();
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

export async function verifyWindowsBackdropLayout(
  page: Page,
  url: string,
  theme: 'light' | 'dark',
) {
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
          navigationTopGap:
            panels[2]!.querySelector('.primary-navigation')!.getBoundingClientRect().top -
            panels[2]!.getBoundingClientRect().top,
          brandVisible: mark.getClientRects().length > 0,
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
      assert.equal(
        mode.contentBackground,
        theme === 'dark' ? 'rgb(24, 24, 24)' : 'rgb(255, 255, 255)',
      );
      assert.equal(mode.toolbarBackground, 'rgba(0, 0, 0, 0)');
      assert.equal(mode.sidebarBackground, 'rgba(0, 0, 0, 0)');
      assert.equal(mode.brandVisible, false);
      assert.equal(mode.navigationTopGap, 8);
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
      assert.doesNotMatch(closedAppearance.icon, /fill="currentColor"/);
      assert.match(openAppearance.icon, /fill="currentColor"/);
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
  await expect(page.locator('.new-conversation-welcome h1')).toBeVisible();
  await expect(page.locator('.new-conversation-welcome svg')).toHaveCount(0);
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
        const welcome = document
          .querySelector('.new-conversation-welcome')!
          .getBoundingClientRect();
        const panel = document.querySelector('.client-main-panel')!.getBoundingClientRect();
        return {
          blank: alpha(welcome.x + welcome.width / 2, welcome.y + welcome.height / 3),
          footer: alpha(panel.x + 4, panel.bottom - 10),
        };
      },
      `data:image/png;base64,${image.toString('base64')}`,
    );
    assert.equal(samples.blank, 255);
    assert.equal(samples.footer, 255);
  }
  await page.getByRole('button', { name: 'Session A', exact: true }).click();
  await expect(editor).toHaveValue('Draft A');
  return results;
}

export async function verifyRequiredNameField(dialog: Locator, name: string) {
  const input = dialog.getByRole('textbox', { name, exact: true });
  await expect(input).toHaveAttribute('required', '');
  await expect(input).toHaveAttribute('placeholder', name);
  await expect(dialog.locator('.dialog-field > label, .dialog-title svg')).toHaveCount(0);
  await expect(dialog.locator('.dialog-description')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
  await expect(dialog).toHaveCSS('width', '420px');
  await expect(dialog.locator('.dialog-title')).toHaveCSS('font-size', '18px');
  await expect(input).toHaveCSS('height', '32px');
  const buttons = dialog.locator('.dialog-footer > button');
  await expect(buttons).toHaveCount(2);
  await expect(buttons.first()).toHaveAttribute('data-variant', 'outline');
  await expect(buttons.last()).toHaveAttribute('data-variant', 'default');
  for (const button of await buttons.all()) await expect(button).toHaveCSS('height', '32px');
}

export async function verifyWorkspaceName(
  page: Page,
  url: string,
  artifact: string,
  theme: string,
) {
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
  const platform = theme === 'dark' ? 'windows' : 'macos';
  await page.evaluate((value) => {
    document.documentElement.dataset.platform = value;
  }, platform);
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Workspace 更多操作', exact: true });
  const folder = platform === 'macos' ? '在 Finder 中显示' : '在文件资源管理器中显示';
  await expect(menu.getByRole('menuitem')).toHaveText(['编辑名称', folder, '移除项目']);
  await menu.getByRole('menuitem', { name: folder }).click();
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(document.documentElement.dataset.openedProject!)),
    {
      method: 'workspace.openProjectFolder',
      generation: 1,
      expectedStoreId: 'store',
      workspaceId: 'w',
    },
  );
  await expect(draft).toHaveValue('Draft A');
  await row.click({ button: 'right' });
  await expect(row).toHaveAttribute('aria-expanded', expanded!);
  await menu.screenshot({ path: path.join(artifact, `sidebar-${theme}-rename-menu.png`) });
  await edit.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Workspace');
  await verifyRequiredNameField(dialog, '项目名称');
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

export async function verifyLeftDividerResize(page: Page) {
  const divider = page.locator('#navigation-resize');
  const drag = async (delta: number) => {
    const box = (await divider.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + 100;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 6 });
    await expect
      .poll(async () => (await divider.boundingBox())!.x)
      .toBeCloseTo(x - box.width / 2 + delta, 0);
    await expect(divider).toHaveCSS('cursor', 'col-resize');
    // The separator owns the pointer without changing the cursor over the whole document.
    await expect(page.locator('.prompt-editor')).not.toHaveCSS('cursor', /^(ew|col)-resize$/);
    await page.mouse.up();
    await expect(divider).not.toHaveAttribute('data-separator', 'active');
  };
  const initial = (await divider.boundingBox())!;
  await drag(48);
  const resized = (await divider.boundingBox())!;
  assert.ok(resized.x > initial.x + 30);
  const viewport = page.viewportSize()!;
  // Sample before ResizeObserver corrects the previous percentage split.
  const samples = await page.evaluateHandle(() => {
    const navigation = document.querySelector('#navigation')!;
    const row = navigation.querySelector('.session-row')!;
    const widths: number[] = [];
    const sample = () =>
      widths.push(row.isConnected ? navigation.getBoundingClientRect().width : 0);
    window.addEventListener('resize', sample);
    return () => {
      window.removeEventListener('resize', sample);
      return widths;
    };
  });
  for (const width of [1080, 860, 800, 980, viewport.width]) {
    await page.setViewportSize({ ...viewport, width });
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  }
  const widths = await samples.evaluate((finish) => finish());
  await samples.dispose();
  assert.ok(
    widths.length >= 5 && widths.every((width) => Math.abs(width - resized.x) < 1),
    JSON.stringify({ resized, widths }),
  );

  await page.mouse.dblclick(resized.x + resized.width / 2, resized.y + 100);
  await expect(page.getByRole('button', { name: '收起侧栏', exact: true })).toBeVisible();
  assert.equal((await divider.boundingBox())?.x, resized.x);
  await drag(initial.x - resized.x);
  assert.ok(Math.abs((await divider.boundingBox())!.x - initial.x) < 1);
}

export async function verifyRightDividerFeedback(page: Page) {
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

export async function verifyReadingColors(page: Page, theme: 'light' | 'dark') {
  // Exercise the normal reading state before pending messages or overlays are introduced.
  const gray = (light: number, dark: number) => {
    const level = theme === 'light' ? light : dark;
    return `rgb(${level}, ${level}, ${level})`;
  };
  await expect(page.getByText('Reply a', { exact: true })).toHaveCSS('color', gray(34, 224));
  await expect(page.locator('.client-main-panel')).toHaveCSS('background-color', gray(255, 24));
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
