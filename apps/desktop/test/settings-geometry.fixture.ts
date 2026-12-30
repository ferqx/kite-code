import assert from 'node:assert/strict';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import type {} from './session-shell-browser.fixture';

export async function openSettingsCategory(page: Page, name: string) {
  const rail = page.locator('.native-settings-rail');
  await rail.waitFor({ state: 'attached' });
  if (!(await rail.isVisible()))
    await page.locator('.native-settings-back[data-back-to="categories"]').click();
  await rail.getByRole('button', { name, exact: true }).click();
}

async function openPluginMcpAdd(page: Page) {
  await page.getByRole('tab', { name: 'MCP', exact: true }).click();
  await page
    .locator('.utility-page-heading')
    .getByRole('button', { name: '添加 MCP', exact: true })
    .click();
}

export async function verifySettingsSelectPlacement(page: Page) {
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  const shell = dialog.getByRole('combobox', { name: '集成终端 Shell', exact: true });
  await shell.getByText('Git Shell', { exact: true }).waitFor();
  const snapshot = () =>
    dialog.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const menu = node.querySelector('[role="listbox"]')?.getBoundingClientRect();
      return {
        layout: {
          scrollLeft: node.scrollLeft,
          scrollWidth: node.scrollWidth,
          labelX: node.querySelector('.settings-row strong')!.getBoundingClientRect().x,
          closeX: node.querySelector('.native-settings-close')!.getBoundingClientRect().x,
        },
        contained:
          !menu ||
          (menu.left >= bounds.left &&
            menu.right <= bounds.right &&
            menu.top >= bounds.top &&
            menu.bottom <= bounds.bottom),
      };
    });
  const before = await snapshot();
  await shell.click();
  const powershell = dialog.getByRole('option', { name: 'PowerShell 5.1.26100.10068' });
  await powershell.waitFor();
  assert.deepEqual(await snapshot(), before);
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(
    () => document.activeElement?.textContent === 'PowerShell 5.1.26100.10068',
  );
  assert.deepEqual(await snapshot(), before);
  await page.keyboard.press('Escape');
  await dialog.getByRole('listbox').waitFor({ state: 'hidden' });
  assert.deepEqual(await snapshot(), before);
  // The select releases its focus scope after the popup is detached.
  await page.waitForFunction(
    (node) => node === document.activeElement,
    await shell.elementHandle(),
    { timeout: 1000 },
  );
  assert.equal(await shell.evaluate((node) => node === document.activeElement), true);
}

export async function verifyPromptLayout(page: Page) {
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first();
  const measure = async (section: string, action: string) => {
    await button(section).click();
    if (section === '插件') await page.getByRole('tab', { name: '应用', exact: true }).click();
    await button(action).click();
    const dialog = page.locator('.dialog-prompt');
    await dialog.waitFor();
    const draft = dialog.locator('input').first();
    assert.equal(await dialog.getByRole('button', { name: '关闭', exact: true }).count(), 0);
    const colors = () =>
      dialog.locator('.dialog-footer > button').evaluateAll((buttons) =>
        buttons.map((button) => {
          const style = getComputedStyle(button);
          return [style.backgroundColor, style.color, style.borderRadius];
        }),
      );
    const initial = await colors();
    assert.notEqual(initial[0]![0], initial[1]![0]);
    await draft.fill('example/repository');
    if (section === '定时任务') await dialog.locator('textarea').fill('检查项目');
    await page.mouse.move(0, 0);
    const sizes = [];
    for (const width of [1200, 420]) {
      await page.setViewportSize({ width, height: 520 });
      assert.equal(await draft.inputValue(), 'example/repository');
      const metrics = await dialog.evaluate((el) => {
        const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
        const header = rect('.dialog-header');
        const body = el.querySelector<HTMLElement>('.dialog-body')!;
        const content = body.getBoundingClientRect();
        const footer = rect('.dialog-footer');
        const icon = el.querySelector('.dialog-title > :first-child')!;
        const iconStyle = getComputedStyle(icon);
        const logo = icon.querySelector('.kite-plugin-brand-icon');
        const mark = logo && getComputedStyle(logo);
        body.scrollTop = body.scrollHeight;
        return {
          width: el.getBoundingClientRect().width,
          title: rect('.dialog-title').height,
          titleSize: getComputedStyle(el.querySelector('.dialog-title')!).fontSize,
          icon: icon.getBoundingClientRect().width,
          visibleMark: mark
            ? mark.maskImage !== 'none' && mark.backgroundColor === iconStyle.color
            : icon instanceof SVGSVGElement,
          unframed:
            iconStyle.borderTopWidth === '0px' &&
            iconStyle.boxShadow === 'none' &&
            iconStyle.backgroundColor === 'rgba(0, 0, 0, 0)' &&
            iconStyle.color === getComputedStyle(icon.parentElement!).color,
          input: rect('input').height,
          gaps: [content.top - header.bottom, footer.top - content.bottom],
          atRightEdge: [content, header].every(
            (box) =>
              Math.abs(
                box.right - el.getBoundingClientRect().left - el.clientLeft - el.clientWidth,
              ) < 1,
          ),
          buttons: Array.from(
            el.querySelectorAll('.dialog-footer > button'),
            (b) => b.getBoundingClientRect().height,
          ),
          fixed:
            header.top === rect('.dialog-header').top &&
            footer.bottom === rect('.dialog-footer').bottom,
          visible:
            header.top >= 16 &&
            footer.bottom <= innerHeight - 16 &&
            el.scrollWidth <= el.clientWidth,
          scrolled: body.scrollTop > 0,
        };
      });
      const { scrolled, ...layout } = metrics;
      if (section === '定时任务') assert(scrolled);
      const gap = width >= 640 ? 20 : 12;
      assert.deepEqual(layout, {
        width: Math.min(608, width - 32),
        title: 32,
        titleSize: '18px',
        icon: width >= 640 ? 20 : 16,
        visibleMark: true,
        unframed: true,
        input: 32,
        gaps: [gap, gap],
        atRightEdge: true,
        buttons: [32, 32],
        fixed: true,
        visible: true,
      });
      sizes.push({ layout, initial, filled: await colors() });
    }
    await draft.clear();
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1200, height: 520 });
    return sizes;
  };
  assert.deepEqual(await measure('定时任务', '新建'), await measure('插件', '添加插件'));
}

export async function verifySettingsGeometry(browser: Browser, url: string, artifact: string) {
  const cases = [];
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [500, 800, 1000, 1020, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 560 }, colorScheme: theme });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      try {
        await page.goto(`${url}?settings-geometry=1`);
        await page.getByRole('button', { name: '打开设置', exact: true }).click();
        await openSettingsCategory(page, '常规');
        const rowHeight = await page
          .locator('.kite-language-picker')
          .evaluate((row) => row.getBoundingClientRect().height);
        await openSettingsCategory(page, '存储');
        const storage = page.locator('.settings-storage');
        const positions = await storage.evaluate(async (section) => {
          const frames = new Set<string>();
          const deadline = performance.now() + 5000;
          do {
            await new Promise(requestAnimationFrame);
            const controls = [...section.querySelectorAll('.storage-total, .storage-entry button')];
            frames.add(controls.map((node) => node.getBoundingClientRect().top).join(','));
          } while (section.ariaBusy === 'true' && performance.now() < deadline);
          return [...frames];
        });
        assert.equal(positions.length, 1, JSON.stringify(positions));
        assert.equal(await storage.getAttribute('aria-busy'), 'false');
        assert.equal(await storage.locator('dl').count(), 1);
        assert.equal(await storage.locator('details').count(), 0);
        assert.ok(await storage.evaluate((node) => node.scrollWidth <= node.clientWidth));
        const track = storage.locator('.storage-bar');
        assert.equal(await track.evaluate((node) => node.clientHeight), 8);
        const segments = track.locator('span');
        const ratios = await segments.evaluateAll((nodes) =>
          nodes.map(
            (node) =>
              node.getBoundingClientRect().width /
              (node.parentElement!.getBoundingClientRect().width - 2 * (nodes.length - 1)),
          ),
        );
        assert.equal(ratios.length, 4);
        assert.ok(Math.abs(ratios[1]! - 720 / 1024) < 0.001);
        const labels = storage.locator('.storage-legend dt');
        const layout = await storage.evaluate((section, expectedHeight) => {
          const legend = section.querySelector('.storage-legend')!;
          const columns = getComputedStyle(legend).gridTemplateColumns.split(' ').length;
          const fits = [...legend.querySelectorAll('dt,dd')].every(
            (el) => el.scrollWidth <= el.clientWidth,
          );
          const entries = [...section.querySelectorAll('.storage-entry')];
          const aligned =
            entries.length === 2 &&
            entries.every((row) => {
              const button = row.querySelector('button')!.getBoundingClientRect();
              const label = row.querySelector('span')!.getBoundingClientRect();
              return (
                row.getBoundingClientRect().height === expectedHeight &&
                button.left > label.right &&
                button.right === row.getBoundingClientRect().right
              );
            });
          return { columns, fits, aligned, width: legend.clientWidth };
        }, rowHeight);
        assert.equal(layout.columns, layout.width >= 640 ? 4 : layout.width >= 320 ? 2 : 1);
        assert.ok(layout.fits && layout.aligned, JSON.stringify(layout));
        const appearance = () =>
          storage.locator('.storage-bar span, .storage-legend dt').evaluateAll((nodes) =>
            nodes.map((node) => {
              const style = getComputedStyle(node);
              return [style.opacity, style.fontWeight, style.color, style.backgroundColor];
            }),
          );
        await storage.locator('.storage-total').hover();
        const baseline = await appearance();
        for (const target of [labels.nth(1), segments.first()]) {
          await target.hover();
          await page.evaluate(() => new Promise(requestAnimationFrame));
          assert.deepEqual(await appearance(), baseline);
          assert.equal(await storage.locator('[data-active]').count(), 0);
        }
        await storage.locator('[data-manage="storageTrees"]').click();
        await page.locator('.worktree-settings .settings-worktree-controls').waitFor();
        assert.equal(await storage.count(), 0);
        assert.equal(
          await page.locator('.native-settings-rail nav button[aria-pressed="true"]').textContent(),
          '工作树',
        );
        const list = page.locator('.storage-management');
        await list.locator('.settings-list-row').first().waitFor();
        const typography = (element: Element) => {
          const style = getComputedStyle(element);
          return [style.fontSize, style.fontWeight];
        };
        assert.deepEqual(
          await list.locator('h3').evaluate(typography),
          await page.locator('.settings-worktree-row label strong').evaluate(typography),
        );
        const rows = list.locator('.settings-list-row');
        const deletes = rows.locator('.settings-list-row-actions button');
        assert.equal(await deletes.count(), 3);
        assert.equal(await list.locator('input, .storage-footer').count(), 0);
        assert.equal(await list.locator('.settings-list-row-actions button:disabled').count(), 0);
        assert.ok(
          await rows.evaluateAll((nodes) =>
            nodes.every((node) => {
              const text = node
                .querySelector('.settings-list-row-content')!
                .getBoundingClientRect();
              const action = node.querySelector('button')!.getBoundingClientRect();
              return (
                node.scrollWidth <= node.clientWidth &&
                text.right <= action.left &&
                action.right <= node.getBoundingClientRect().right
              );
            }),
          ),
        );
        await deletes.first().click();
        await deletes.first().waitFor();
        assert.equal(await rows.count(), 3);
        assert.equal(await list.getByRole('button', { name: '存储', exact: true }).count(), 0);
        await openSettingsCategory(page, '归档');
        if (width === 1280) {
          const dialog = page.locator('.native-settings-floating');
          const resize = async (width: number, height: number) => {
            await page.setViewportSize({ width, height });
            const box = (await dialog.boundingBox())!;
            assert(box.x >= 16 && box.y >= 19);
            assert(Math.abs(box.x * 2 + box.width - width) < 1);
            assert(Math.abs(box.y * 2 + box.height - height) <= 1);
            return box;
          };
          const normal = await resize(1100, 800);
          const wide = await resize(1360, 800);
          const tall = await resize(1360, 1050);
          assert(wide.width > normal.width && wide.height === normal.height);
          assert(tall.height > wide.height && tall.width === wide.width);
          await resize(width, 560);
        }
        const filters = page.locator('.archive-filters');
        await filters.waitFor();
        const fields = await filters.locator('.ui-form-control').evaluateAll((controls) =>
          controls.map((node) => {
            const box = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            const icon = node.parentElement!.querySelector('svg')!.getBoundingClientRect();
            return {
              top: box.top,
              height: box.height,
              radius: style.borderRadius,
              font: style.fontSize,
              background: style.backgroundColor,
              border: style.borderWidth,
              inset: style.paddingInlineStart,
              icon: [icon.width, icon.left - box.left, icon.top - box.top],
            };
          }),
        );
        assert.equal(fields.length, 3);
        const [search, period, project] = fields;
        assert.equal(search!.height, 32);
        assert.equal(search!.radius, '8px');
        assert.deepEqual(project, period);
        assert.deepEqual(period, { ...search, top: period!.top });
        assert.equal(search!.top === period!.top, width !== 500);
        assert.ok(await filters.evaluate((node) => node.scrollWidth <= node.clientWidth));
        await openSettingsCategory(page, '执行环境');
        await verifySettingsSelectPlacement(page);
        const worktree = page.locator('.settings-worktree-controls');
        const save = worktree.getByRole('button', { name: '保存', exact: true });
        const browse = worktree.getByRole('button', { name: '浏览', exact: true });
        await browse.waitFor();
        const [saveBox, browseBox, labelBox] = await Promise.all([
          save.boundingBox(),
          browse.boundingBox(),
          save.locator('.button-label').boundingBox(),
        ]);
        assert.ok(saveBox && browseBox && labelBox);
        assert.equal(saveBox.width, browseBox.width);
        assert.ok(Math.abs(labelBox.x + labelBox.width / 2 - saveBox.x - saveBox.width / 2) < 0.5);
        await openSettingsCategory(page, '模型提供商');
        await page.evaluate(() => {
          const read = () => {
            const rect = (selector: string) => {
              const node = document.querySelector<HTMLElement>(selector);
              if (!node) return null;
              const box = node.getBoundingClientRect();
              return {
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                scrollTop: node.scrollTop,
                scrollHeight: node.scrollHeight,
                clientHeight: node.clientHeight,
              };
            };
            return {
              frame: rect('.native-settings-workspace')!,
              rail: rect('.settings-editor-panel')!,
              heading: rect('.settings-editor-panel .native-settings-detail-header'),
              body: rect('.right-sidebar-editor-body'),
              footer: rect('.right-sidebar-editor-footer'),
            };
          };
          const state = { active: true, read, frames: [read()] };
          Object.assign(window, { settingsGeometry: state });
          const sample = () => {
            state.frames.push(read());
            if (state.active) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        });
        const read = () => page.evaluate(() => window.settingsGeometry.read());
        await page.getByRole('button', { name: '新增提供商', exact: true }).click();
        await page.waitForTimeout(220);
        const opened = await read();
        const expectedWidth = opened.frame.width;
        assert(Math.abs(opened.rail.width - expectedWidth) < 1, 'provider uses the shared default');
        assert.equal(opened.body!.scrollTop, 0, 'first focus keeps the top of the form');
        await page.getByRole('textbox', { name: '提供商名称', exact: true }).dblclick();
        const focused = await read();
        assert.equal(focused.rail.scrollTop, 0, 'focus cannot scroll the outer rail');
        await page.getByRole('button', { name: '添加模型', exact: true }).click();
        await page.getByRole('textbox', { name: '模型名称', exact: true }).click();
        // At wider sizes the textbox itself fits. Scroll through the remaining
        // help text before checking which of the nested panes actually moved.
        await page.mouse.wheel(0, 160);
        await page.waitForFunction(() => window.settingsGeometry.read().body!.scrollTop > 0);
        const scrolled = await read();
        assert(scrolled.body!.scrollTop > 0, 'long forms scroll inside the body');
        assert.equal(scrolled.footer!.y, opened.footer!.y, 'footer stays visible while reading');
        await page.getByRole('button', { name: '取消添加模型', exact: true }).click();
        const providerName = page.getByRole('textbox', { name: '提供商名称', exact: true });
        await providerName.fill('保留提供商草稿');
        const providerNode = await providerName.elementHandle();
        await page.getByRole('button', { name: '取消', exact: true }).click();
        await page.getByRole('button', { name: '继续编辑', exact: true }).click();
        assert.equal(await providerName.inputValue(), '保留提供商草稿');
        assert(await providerName.evaluate((node, original) => node === original, providerNode));
        await page.screenshot({ path: path.join(artifact, `settings-${theme}-${width}.png`) });
        await page.getByRole('button', { name: '取消', exact: true }).click();
        await page.getByRole('button', { name: '放弃更改', exact: true }).click();
        await page.waitForTimeout(220);
        await page.getByRole('button', { name: '新增提供商', exact: true }).click();
        await page.waitForTimeout(220);
        assert.equal((await read()).body!.scrollTop, 0, 'reopening starts at the top');
        await page.getByRole('button', { name: '取消', exact: true }).click();
        await page.waitForTimeout(220);
        const frames = await page.evaluate(() => {
          window.settingsGeometry.active = false;
          return window.settingsGeometry.frames;
        });
        for (const frame of frames) {
          assert(Math.abs(frame.frame.x - opened.frame.x) < 1, 'navigation stays fixed');
          assert(Math.abs(frame.frame.width - opened.frame.width) < 1, 'outer gutter stays fixed');
          assert.equal(frame.frame.scrollTop, 0, 'content frame never scrolls');
          assert.equal(frame.rail.scrollTop, 0, 'rail never scrolls');
          if (!frame.heading || !frame.body || !frame.footer) continue;
          assert(Math.abs(frame.heading.y - frame.frame.y) < 1, 'header aligns with the frame');
          assert(Math.abs(frame.rail.height - frame.frame.height) < 1, 'rail fits the frame');
          assert(frame.rail.scrollHeight <= frame.rail.clientHeight + 1, 'no outer overflow');
          assert(
            Math.abs(frame.footer.y + frame.footer.height - frame.frame.y - frame.frame.height) < 1,
            'footer aligns with the bottom of the frame',
          );
          assert(frame.body.y + frame.body.height <= frame.footer.y + 1, 'body stays above footer');
        }
        assert.equal(
          await page
            .locator('.native-settings-rail')
            .getByRole('button', { name: '应用', exact: true })
            .count(),
          0,
        );
        await page.getByRole('button', { name: '关闭设置', exact: true }).click();
        await page.getByRole('button', { name: '插件', exact: true }).click();
        const detailWidth = (selector: string) =>
          page
            .locator('.plugin-page-editor')
            .locator(selector)
            .evaluate((node) => {
              if (node.scrollWidth > node.clientWidth + 1)
                throw new Error('Plugin page content exceeds its column');
              return node.getBoundingClientRect().width;
            });
        await openPluginMcpAdd(page);
        await page.waitForTimeout(220);
        const mcpWidth = await detailWidth('.native-settings-detail-header');
        assert(
          mcpWidth > 0 && mcpWidth < width && !(await page.getByRole('dialog').count()),
          'MCP uses the page',
        );
        const mcpName = page.getByRole('textbox', { name: '名称', exact: true });
        await mcpName.fill('保留MCP草稿');
        const mcpNode = await mcpName.elementHandle();
        await mcpName.press('Tab');
        assert.equal(await mcpName.inputValue(), '保留MCP草稿');
        assert(await mcpName.evaluate((node, original) => node === original, mcpNode));
        await mcpName.fill('');
        await page.getByRole('link', { name: '返回 MCP', exact: true }).click();
        await page.getByRole('tab', { name: '技能', exact: true }).click();
        await page.getByRole('button', { name: '查看 示例 Skill 详情', exact: true }).click();
        await page.getByText('按议程整理会议结论。', { exact: true }).waitFor();
        const skillsWidth = await detailWidth('article.plugin-entry');
        assert(
          Math.abs(skillsWidth - mcpWidth) < 1 && !(await page.getByRole('dialog').count()),
          'Skill uses the same page',
        );
        const reading = page.locator('article.plugin-entry');
        await reading.getByRole('switch', { name: '启用 示例 Skill' }).waitFor();
        assert(
          (await reading.locator('header h2 + .plugin-entry-summary').textContent())?.endsWith(
            '便于参会者快速回顾。',
          ),
          'long skill descriptions follow the title in the cover',
        );
        const summary = reading.locator('header h2 + .plugin-entry-summary');
        assert(
          await summary.evaluate(
            (node) =>
              node.getAttribute('title') === node.textContent &&
              getComputedStyle(node).webkitLineClamp === '3' &&
              node.clientHeight <= 3 * parseFloat(getComputedStyle(node).lineHeight) + 1,
          ),
        );
        assert.equal(await reading.locator('.skill-reading .plugin-entry-summary').count(), 0);
        await page.screenshot({ path: path.join(artifact, `skill-detail-${theme}-${width}.png`) });
        const returnLink = page.getByRole('link', { name: '返回技能', exact: true });
        const top = await returnLink.boundingBox();
        const viewport = reading.locator('.skill-reading-viewport');
        const heading = await reading.locator('header').boundingBox();
        await viewport.press('End');
        await page.waitForFunction(() => {
          const entry = document.querySelector('.skill-reading-viewport');
          return (
            entry &&
            entry.scrollTop > 0 &&
            entry.scrollTop + entry.clientHeight >= entry.scrollHeight - 1
          );
        });
        assert.deepEqual(await reading.locator('header').boundingBox(), heading);
        assert.equal(await reading.evaluate((node) => node.scrollTop), 0);
        assert.deepEqual(await returnLink.boundingBox(), top, 'return link stays in the header');
        assert(
          await reading
            .locator('.skill-document li:last-child')
            .evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight),
        );
        await returnLink.click();
        await page.getByRole('button', { name: '定时任务', exact: true }).click();
        await page.getByRole('button', { name: '新建', exact: true }).click();
        const scheduledDialog = page.getByRole('dialog', { name: '新建定时任务' });
        await scheduledDialog.waitFor();
        const frame = page.locator('.scheduled-dialog-layer');
        const bounds = async () => {
          const [outer, inner] = await Promise.all([
            frame.boundingBox(),
            scheduledDialog.boundingBox(),
          ]);
          assert(outer && inner);
          assert(Math.abs(inner.width - Math.min(608, outer.width - 32)) < 1);
          assert(Math.abs(inner.x + inner.width / 2 - outer.x - outer.width / 2) < 1);
          return inner;
        };
        const taskWidth = (await bounds()).width;
        const draft = scheduledDialog.getByRole('textbox', { name: '名称', exact: true });
        assert(await draft.evaluate((node) => node === document.activeElement));
        await draft.fill('保留表单草稿');
        const originalDraft = await draft.elementHandle();
        for (const width of [800, 1280, 1440]) {
          await page.setViewportSize({ width, height: 560 });
          await bounds();
          assert.equal(await draft.inputValue(), '保留表单草稿');
          assert(await draft.evaluate((node, original) => node === original, originalDraft));
          assert(
            await scheduledDialog.getByRole('button', { name: '创建', exact: true }).isVisible(),
          );
        }
        await scheduledDialog.getByRole('button', { name: '取消', exact: true }).click();
        await scheduledDialog.waitFor({ state: 'hidden' });
        const newTask = page.getByRole('button', { name: '新建', exact: true });
        await page.waitForFunction(() => document.activeElement?.textContent === '新建');
        await newTask.click();
        await scheduledDialog.waitFor();
        assert.equal(await draft.inputValue(), '');
        await bounds();
        await page.screenshot({
          path: path.join(artifact, `scheduled-width-${theme}-${width}.png`),
        });
        if (width === 1280) {
          await scheduledDialog.getByRole('button', { name: '取消', exact: true }).click();
          await verifyPromptLayout(page);
        }
        assert.deepEqual(errors, []);
        const result = {
          settings: true,
          theme,
          width,
          opened,
          focused,
          scrolled,
          mcpWidth,
          skillsWidth,
          taskWidth,
          frames,
          errors,
        };
        await Bun.write(
          path.join(artifact, `settings-${theme}-${width}.json`),
          JSON.stringify(result, null, 2),
        );
        cases.push(result);
      } finally {
        await page.close();
      }
    }
  }
  return cases;
}

async function checkMcpScroll(page: Page, selector: string) {
  const pane = page.locator('.kite-plugin-page');
  const scroll = pane.locator(selector);
  const bounds = await pane.boundingBox();
  const area = await scroll.boundingBox();
  assert(bounds && area);
  assert(
    Math.abs(area.x + area.width - bounds.x - bounds.width) < 1,
    'scrollbar reaches the page edge',
  );
  assert(await scroll.evaluate((node) => node.scrollWidth <= node.clientWidth));
}

export async function verifyMcpSettingsProduct(browser: Browser, url: string, artifact: string) {
  const cases = [];
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [500, 800, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 650 }, colorScheme: theme });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      try {
        await page.goto(`${url}?settings-geometry=1`);
        await page.getByRole('button', { name: '插件', exact: true }).click();
        const readListRow = (selector: string) =>
          page
            .locator(selector)
            .first()
            .evaluate((row) => {
              const trigger = row.querySelector<HTMLElement>(
                '.settings-list-row-trigger,.settings-list-row-content',
              )!;
              const info = trigger.querySelector('.provider-instance-info')!;
              const style = getComputedStyle(row),
                control = getComputedStyle(trigger),
                marker = getComputedStyle(row, '::before');
              return {
                background: style.backgroundColor,
                triggerBackground: control.backgroundColor,
                separator: style.borderBottomWidth,
                triggerBorder: control.borderBottomWidth,
                padding: control.padding,
                titleSize: getComputedStyle(info.querySelector('strong')!).fontSize,
                descriptionSize: getComputedStyle(info.querySelector('span')!).fontSize,
                overflow: row.scrollWidth > row.clientWidth,
                markerWidth: marker.width,
                markerHeight: marker.height,
              };
            });
        const toolbarAction = page.locator(
          '.utility-page-heading .kite-marketplace-toolbar-actions button',
        );
        const styleOfAction = () =>
          toolbarAction.evaluate((node) => {
            const style = getComputedStyle(node);
            return [
              style.height,
              style.backgroundColor,
              style.borderRadius,
              node.getBoundingClientRect().right,
            ];
          });
        const appActionStyle = await styleOfAction();
        await page.getByRole('tab', { name: 'MCP', exact: true }).click();
        await page.getByRole('button', { name: '添加 MCP', exact: true }).waitFor();
        assert.deepEqual(await styleOfAction(), appActionStyle);
        const refreshMcp = page.getByRole('button', { name: '刷新自定义连接' });
        await refreshMcp.waitFor();
        const section = page.locator('.mcp-settings-embedded .catalogue-section');
        const group = await section.locator('.provider-directory-heading').first().boundingBox();
        const sectionBox = await section.boundingBox();
        const refreshBox = await refreshMcp.boundingBox();
        assert(
          group &&
            sectionBox &&
            refreshBox &&
            group.y - sectionBox.y >= 12 &&
            Math.abs(group.x + group.width - refreshBox.x - refreshBox.width) < 1,
          'MCP heading has space above and refresh is right aligned',
        );
        await page.screenshot({ path: path.join(artifact, `mcp-list-${theme}-${width}.png`) });
        await checkMcpScroll(page, '.kite-storefront-scroll');
        const serviceRow = page.getByRole('button', { name: '管理 Knowledge', exact: true });
        await serviceRow.hover();
        const hoveredRow = await readListRow('.mcp-settings .settings-list-row');
        assert.equal(hoveredRow.triggerBackground, 'rgba(0, 0, 0, 0)');
        await serviceRow.click();
        const mcpRow = await readListRow('.mcp-settings .settings-list-row');
        assert.equal(
          mcpRow.triggerBackground,
          'rgba(0, 0, 0, 0)',
          'row owns one background across trigger and actions',
        );
        assert.equal(mcpRow.separator, '1px');
        assert.equal(mcpRow.triggerBorder, '0px', 'no second separator under the trigger');
        assert.equal(mcpRow.overflow, false);
        assert.equal(mcpRow.background, 'rgba(0, 0, 0, 0)', 'selection keeps the page background');
        assert.equal(mcpRow.markerWidth, '2px');
        assert.equal(mcpRow.markerHeight, '16px');
        const panel = page.locator('.plugin-page-editor');
        await panel.getByText('搜索知识库中的文档与参考资料。', { exact: true }).waitFor();
        assert.equal(await panel.getByText('Knowledge', { exact: true }).count(), 1);
        assert.equal(await panel.getByRole('button', { name: '查看工具', exact: true }).count(), 0);
        assert.equal(await panel.getByRole('button', { name: '检查状态', exact: true }).count(), 0);
        assert.equal(await panel.getByRole('button', { name: '建立连接', exact: true }).count(), 0);
        const searchTool = panel.getByRole('button', { name: 'search_knowledge', exact: true });
        const description = searchTool.getByText('搜索知识库中的文档与参考资料。', { exact: true });
        const toolColors = () =>
          searchTool.evaluate(async (node) => {
            const parts = [node, ...node.querySelectorAll('strong, .mcp-tool-summary > span, svg')];
            const read = () =>
              parts.map((part) => {
                const style = getComputedStyle(part);
                return [style.backgroundColor, style.color, style.borderColor];
              });
            const initial = read();
            await Promise.all(
              node
                .getAnimations({ subtree: true })
                .map((animation) => animation.finished.catch(() => {})),
            );
            return [initial, read()];
          });
        await panel.locator('h2').hover();
        const idle = await toolColors();
        assert.equal(idle[1]?.[0]?.[0], 'rgba(0, 0, 0, 0)');
        await searchTool.locator('strong').hover();
        assert.deepEqual(await toolColors(), idle);
        await description.hover();
        assert.deepEqual(await toolColors(), idle);
        await page.screenshot({ path: path.join(artifact, `mcp-${theme}-${width}-hover.png`) });
        await description.click();
        const schema = panel.locator('[data-mcp-schema="input"]');
        await schema.waitFor();
        await checkMcpScroll(page, '.right-sidebar-editor-body');
        assert(await schema.evaluate((node) => node.scrollWidth <= node.clientWidth));
        await page.screenshot({ path: path.join(artifact, `mcp-${theme}-${width}-expanded.png`) });
        await schema.click();
        assert.deepEqual(await toolColors(), idle);
        await searchTool.hover({
          position: { x: (await searchTool.boundingBox())!.width - 10, y: 20 },
        });
        assert.deepEqual(await toolColors(), idle, 'expanded tool stays neutral over the arrow');
        await searchTool.press('Enter');
        assert(
          await searchTool.evaluate((node) => {
            const style = getComputedStyle(node);
            return (
              node.matches(':focus-visible') &&
              parseFloat(style.outlineWidth) > 0 &&
              parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth) <= 0
            );
          }),
          'keyboard outline stays inside the scrolling pane',
        );
        await page.screenshot({ path: path.join(artifact, `mcp-${theme}-${width}-focus.png`) });
        await schema.waitFor({ state: 'hidden' });
        await searchTool.dblclick();
        assert.equal(
          await page.locator('.plugin-page-editor .native-settings-detail').count(),
          1,
          'double-click stays on the MCP page',
        );
        await panel.getByRole('button', { name: '更多操作', exact: true }).click();
        await panel.getByRole('menuitem', { name: '删除 MCP', exact: true }).waitFor();
        const menu = await panel.getByRole('menu').boundingBox();
        assert(menu && menu.x >= 0 && menu.x + menu.width <= width + 1, 'menu stays in viewport');
        await page.screenshot({ path: path.join(artifact, `mcp-${theme}-${width}-menu.png`) });
        await page.keyboard.press('Escape');
        assert.equal(await panel.getByRole('menu').count(), 0, 'first Escape closes only menu');
        assert.equal(
          await panel.getByRole('complementary', { name: 'Knowledge', exact: true }).count(),
          1,
          'menu Escape keeps detail open',
        );
        await panel.getByRole('button', { name: '更多操作', exact: true }).click();
        await panel.getByRole('menuitem', { name: '删除 MCP', exact: true }).click();
        await panel.getByText('删除 MCP？', { exact: true }).waitFor();
        await panel.getByRole('button', { name: '取消', exact: true }).click();
        await page.getByRole('link', { name: '返回 MCP', exact: true }).click();
        await page.getByRole('button', { name: '管理 Research', exact: true }).click();
        await panel.getByRole('button', { name: '登录', exact: true }).click();
        await panel.getByRole('button', { name: '取消登录', exact: true }).waitFor();
        assert.equal(
          await panel.locator('[aria-label="MCP 操作结果"]').count(),
          0,
          'login uses its original action, without a progress card',
        );
        assert.equal(await panel.getByRole('button', { name: '查看结果', exact: true }).count(), 0);
        await panel.getByRole('button', { name: '取消登录', exact: true }).click();
        await panel.getByRole('button', { name: '登录', exact: true }).click();
        await panel.getByText('已登录', { exact: true }).waitFor();
        assert.equal(
          await panel.getByRole('button', { name: '建立连接', exact: true }).isEnabled(),
          true,
          'login does not connect automatically',
        );
        await panel.getByRole('button', { name: '建立连接', exact: true }).click();
        await panel.getByText('搜索知识库中的文档与参考资料。', { exact: true }).waitFor();
        const geometry = await panel.evaluate((node) => ({
          width: node.getBoundingClientRect().width,
          overflow: node.scrollWidth > node.clientWidth,
          bodyOverflow: [
            ...node.querySelectorAll<HTMLElement>('.right-sidebar-editor-body,.mcp-tool-list'),
          ].some((el) => el.scrollWidth > el.clientWidth),
        }));
        const controls = await panel.evaluate((node) => ({
          enableDirection: getComputedStyle(node.querySelector('.mcp-enable')!).flexDirection,
          toolAlignment: getComputedStyle(node.querySelector('.mcp-tool-trigger')!).justifyContent,
          toolBorder: getComputedStyle(node.querySelector('.mcp-tool-trigger')!).borderBottomWidth,
        }));
        const positions = await panel.evaluate((node) => {
          const bounds = (selector: string) =>
            node.querySelector(selector)!.getBoundingClientRect();
          const icon = bounds('.mcp-settings-service-icon');
          const title = bounds('h2');
          const address = bounds('h3');
          const actions = bounds('.native-settings-detail-actions');
          return {
            titleGap: title.left - icon.right,
            menuOffset: Math.abs(actions.top + actions.height / 2 - icon.top - icon.height / 2),
            addressHeight: address.height,
          };
        });
        assert(
          positions.titleGap > 0 && positions.titleGap <= 20,
          'service title follows its icon',
        );
        assert(positions.menuOffset < 2, 'service menu stays in the title row');
        assert(positions.addressHeight <= 24, 'short service addresses fit on one line');
        assert.equal(controls.enableDirection, 'row');
        assert.equal(controls.toolAlignment, 'space-between');
        assert.equal(
          controls.toolBorder,
          '0px',
          'tool items own a single separator below their description',
        );
        assert.equal(geometry.overflow, false);
        assert.equal(geometry.bodyOverflow, false);
        const frameWidth = await page
          .locator('.plugin-page-detail')
          .evaluate((node) => node.clientWidth);
        assert(Math.abs(geometry.width - frameWidth) < 1);
        await page.screenshot({ path: path.join(artifact, `mcp-${theme}-${width}-connected.png`) });
        if (width === 1280) {
          await page.getByRole('link', { name: '返回 MCP', exact: true }).click();
          await openPluginMcpAdd(page);
          await panel.getByRole('textbox', { name: '名称', exact: true }).fill('fixture-server');
          await panel
            .getByRole('textbox', { name: 'URL 或命令', exact: true })
            .fill('https://tools.example.com/mcp');
          await panel.getByRole('button', { name: '添加', exact: true }).click();
          await panel.getByRole('button', { name: '取消添加', exact: true }).waitFor();
          assert.equal(await panel.locator('[aria-label="MCP 操作结果"]').count(), 0);
          assert.equal(
            await panel.getByRole('textbox', { name: '名称', exact: true }).isEnabled(),
            false,
          );
          await page.getByRole('button', { name: '管理 fixture-server', exact: true }).waitFor();
          assert.equal(
            await panel.getByRole('textbox', { name: '名称', exact: true }).count(),
            0,
            'completed add closes its form',
          );
          await page.getByRole('button', { name: '管理 fixture-server', exact: true }).click();
          await panel.getByRole('button', { name: '更多操作', exact: true }).click();
          await panel.getByRole('menuitem', { name: '删除 MCP', exact: true }).click();
          await panel.getByRole('button', { name: '确认当前 MCP 操作', exact: true }).click();
          assert.equal(
            await panel
              .getByRole('switch', { name: '启用 fixture-server', exact: true })
              .isEnabled(),
            false,
          );
          assert.equal(await panel.locator('[aria-label="MCP 操作结果"]').count(), 0);
          // The list is hidden behind the editor until the deletion completes.
          await panel.locator('.native-settings-detail').waitFor({ state: 'detached' });
          await page.getByRole('tab', { name: 'MCP', exact: true }).waitFor();
          await page
            .getByRole('button', { name: '管理 fixture-server', exact: true })
            .waitFor({ state: 'detached' });
          assert.equal(
            await panel.getByRole('complementary').count(),
            0,
            'completed delete closes its detail',
          );
        }
        const back = page.getByRole('link', { name: '返回 MCP', exact: true });
        if (await back.isVisible()) await back.click();
        const options = page.locator('.kite-plugin-page .plugin-settings');
        await options.getByRole('tab', { name: 'MCP', exact: true }).click();
        await options.getByRole('switch', { name: '启用 Knowledge' }).waitFor();
        assert.equal((await readListRow('.mcp-settings .settings-list-row')).overflow, false);
        await options.getByRole('tab', { name: '技能', exact: true }).click();
        await options.getByRole('button', { name: '查看 示例 Skill 详情', exact: true }).waitFor();
        assert.equal(await options.getByRole('switch', { name: '启用 示例 Skill' }).count(), 0);
        const skillRow = await options
          .locator('.kite-marketplace-card')
          .first()
          .evaluate((row) => ({
            overflow: row.scrollWidth > row.clientWidth,
          }));
        assert.equal(skillRow.overflow, false);
        await page.screenshot({ path: path.join(artifact, `skills-${theme}-${width}-list.png`) });
        assert.deepEqual(errors, []);
        cases.push({ theme, width, geometry, menu, mcpRow, skillRow, errors });
      } finally {
        await page.close();
      }
    }
  }
  return cases;
}

export async function verifyMcpFailureFeedback(browser: Browser, url: string, artifact: string) {
  const cases = [];
  for (const theme of ['light', 'dark'] as const)
    for (const width of [500, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 650 }, colorScheme: theme });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      try {
        await page.goto(`${url}?settings-geometry=1&mcp-errors=1`);
        await page.getByRole('button', { name: '插件', exact: true }).click();
        await page.getByRole('tab', { name: 'MCP', exact: true }).click();
        const panel = page.locator('.plugin-page-editor');
        for (const [name, message] of [
          ['Knowledge', 'HTTP 404'],
          ['Research', 'HTTP 404'],
        ]) {
          await page.getByRole('button', { name: `管理 ${name}`, exact: true }).click();
          const detailHeading = panel.locator('.mcp-detail-heading');
          await panel.evaluate(async (node) => {
            await Promise.all(
              node
                .getAnimations({ subtree: true })
                .map((animation) => animation.finished.catch(() => {})),
            );
          });
          const headingBefore = await detailHeading.boundingBox();
          const retryBefore = await panel
            .getByRole('button', { name: '重试连接', exact: true })
            .boundingBox();
          await panel.getByRole('button', { name: '重试连接', exact: true }).click();
          await panel.getByText(new RegExp(message!)).waitFor();
          assert.equal(await panel.getByText(/示例域名/).count(), 0);
          const hint = await panel.locator('[aria-label="MCP 操作结果"]').boundingBox();
          const content = await panel.locator('.catalogue-empty-note').boundingBox();
          assert.ok(
            hint && content && hint.y >= content.y + content.height,
            'failure follows the detail content',
          );
          assert.deepEqual(
            await detailHeading.boundingBox(),
            headingBefore,
            'failure does not move the service heading',
          );
          assert.deepEqual(
            await panel.getByRole('button', { name: '重试连接', exact: true }).boundingBox(),
            retryBefore,
            'failure does not move the retry button',
          );
          await panel.getByRole('button', { name: '重试连接', exact: true }).click();
          assert.equal(
            await panel.locator('[aria-label="MCP 操作结果"]').count(),
            1,
            'repeated failures have one current notice',
          );
          assert.equal(
            await panel.getByRole('button', { name: '关闭提示', exact: true }).count(),
            1,
          );
          await page.getByRole('link', { name: '返回 MCP', exact: true }).click();
          assert.equal(
            await page.locator('[aria-label="MCP 操作结果"]').count(),
            0,
            'closed editor failures do not move into the list',
          );
          assert.equal(await page.getByText(/HTTP 404/).count(), 0);
          await page.screenshot({
            path: path.join(artifact, `mcp-failure-closed-${theme}-${width}-${name}.png`),
          });
          const otherName = name === 'Knowledge' ? 'Research' : 'Knowledge';
          await page.getByRole('button', { name: `管理 ${otherName}`, exact: true }).click();
          assert.equal(
            await page.getByText(/HTTP 404/).count(),
            0,
            'another source does not inherit the error',
          );
          await page.getByRole('link', { name: '返回 MCP', exact: true }).click();
          await page.getByRole('button', { name: `管理 ${name}`, exact: true }).click();
          await panel.getByText(new RegExp(message!)).waitFor();
          await panel.getByRole('button', { name: '更多操作', exact: true }).click();
          assert.deepEqual(
            await panel.getByRole('menuitem').allTextContents(),
            ['删除 MCP'],
            'a stopped failed connection is not disconnectable',
          );
          await page.keyboard.press('Escape');
          await page.screenshot({
            path: path.join(artifact, `mcp-failure-${theme}-${width}-${name}.png`),
          });
          await panel.getByRole('button', { name: '关闭提示', exact: true }).click();
          assert.equal(
            await panel.locator('[aria-label="MCP 操作结果"]').count(),
            0,
            'closing a grouped hint does not expose older failures',
          );
          assert.deepEqual(
            await detailHeading.boundingBox(),
            headingBefore,
            'dismissing failure keeps the service heading in place',
          );
          assert.equal(await panel.evaluate((node) => node.scrollWidth > node.clientWidth), false);
          await page.getByRole('link', { name: '返回 MCP', exact: true }).click();
        }
        assert.deepEqual(errors, []);
        cases.push({ theme, width, errors });
      } finally {
        await page.close();
      }
    }
  return cases;
}

export async function verifyMcpCustomForms(browser: Browser, url: string, artifact: string) {
  const cases = [];
  for (const theme of ['light', 'dark'] as const)
    for (const width of [500, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: theme });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      try {
        await page.goto(`${url}?settings-geometry=1`);
        await page.getByRole('button', { name: '插件', exact: true }).click();
        await openPluginMcpAdd(page);
        const panel = page.locator('.plugin-page-editor');
        await panel.locator('.mcp-auth-fields').waitFor();
        await checkMcpScroll(page, '.right-sidebar-editor-body');
        const aligned = await panel.evaluate((node) =>
          [
            '.native-settings-heading',
            '.mcp-connection-fields',
            '.right-sidebar-editor-footer',
          ].map((selector) => {
            const rect = node.querySelector(selector)!.getBoundingClientRect();
            return [Math.round(rect.left), Math.round(rect.right)];
          }),
        );
        assert.deepEqual(aligned[0], aligned[1]);
        assert.deepEqual(aligned[1], aligned[2]);
        const [name, transport, address, auth, token] = await panel
          .locator('.mcp-connection-fields .provider-field, .mcp-auth-fields .provider-field')
          .evaluateAll((fields) => fields.map((field) => field.getBoundingClientRect().toJSON()));
        if (width === 1280) {
          assert.equal(name.top, transport.top);
          assert.equal(auth.top, token.top);
          assert.equal(transport.right, address.right);
          assert.equal(transport.left, token.left);
        } else {
          assert(transport.top > name.bottom);
          assert(token.top > auth.bottom);
        }
        assert(address.top > transport.bottom);
        await panel.getByRole('combobox', { name: '类型', exact: true }).click();
        await page.getByRole('option', { name: 'STDIO 本地命令', exact: true }).click();
        await panel.getByLabel('名称', { exact: true }).fill('server-memory');
        await panel.getByLabel('URL 或命令', { exact: true }).fill('npx');
        for (const [index, value] of [
          '-y',
          'obsolete',
          '@modelcontextprotocol/server-memory',
        ].entries()) {
          await panel.getByRole('button', { name: '＋ 添加参数', exact: true }).click();
          await panel.getByLabel(`参数 ${index + 1}`, { exact: true }).fill(value);
        }
        await panel.getByRole('button', { name: '删除参数 2', exact: true }).click();
        assert.equal(
          await panel.getByLabel('参数 2', { exact: true }).inputValue(),
          '@modelcontextprotocol/server-memory',
        );
        await panel.getByRole('button', { name: '＋ 添加环境变量', exact: true }).click();
        await panel.getByLabel('环境变量名称 1', { exact: true }).fill('MEMORY_FILE_PATH');
        await panel.getByLabel('环境变量值 1', { exact: true }).fill('C:\\Data\\memory.jsonl');
        await panel.getByRole('button', { name: '＋ 添加变量', exact: true }).click();
        await panel.getByLabel('环境变量传递 1', { exact: true }).fill('SERVICE_TOKEN');
        await panel.getByLabel('工作目录', { exact: true }).fill('~/code');
        await panel.getByLabel('工作目录', { exact: true }).blur();
        const body = panel.locator('.right-sidebar-editor-body');
        const header = panel.locator('.native-settings-detail-header');
        const footer = panel.locator('.right-sidebar-editor-footer');
        const headerBox = await header.boundingBox();
        const footerBox = await footer.boundingBox();
        await body.evaluate((node) => node.scrollTo(0, 0));
        await body.hover({ position: { x: (await body.boundingBox())!.width - 12, y: 40 } });
        await page.mouse.wheel(0, 800);
        await page.waitForFunction(
          () => document.querySelector('.right-sidebar-editor-body')!.scrollTop > 0,
        );
        assert.deepEqual(await header.boundingBox(), headerBox);
        assert.deepEqual(await footer.boundingBox(), footerBox);
        const controls = await panel.locator('input:not([type="hidden"])').evaluateAll((nodes) =>
          nodes.map((node) => {
            const style = getComputedStyle(node);
            return {
              background: style.backgroundColor,
              border: style.borderWidth,
              shadow: style.boxShadow,
              radius: style.borderRadius,
              height: node.getBoundingClientRect().height,
            };
          }),
        );
        assert.ok(controls.length >= 8);
        assert.equal(controls[0]!.border, '0px');
        assert.equal(controls[0]!.shadow, 'none');
        assert.ok(
          controls.every((control) => JSON.stringify(control) === JSON.stringify(controls[0])),
          `repeated inputs share the common control appearance: ${JSON.stringify(controls)}`,
        );
        await panel.getByLabel('名称', { exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(artifact, `mcp-custom-stdio-${theme}-${width}.png`),
        });
        await panel.getByRole('combobox', { name: '类型', exact: true }).click();
        await page.getByRole('option', { name: '流式 HTTP', exact: true }).click();
        assert.equal(await panel.getByLabel('URL 或命令', { exact: true }).inputValue(), '');
        await panel
          .getByLabel('URL 或命令', { exact: true })
          .fill('https://tools.example.test/mcp');
        await panel.getByLabel('Bearer 令牌环境变量', { exact: true }).fill('MCP_BEARER_TOKEN');
        await panel.getByRole('button', { name: '＋ 添加标头', exact: true }).click();
        await panel.getByLabel('标头名称 1', { exact: true }).fill('X-Client');
        await panel.getByLabel('标头值 1', { exact: true }).fill('kite');
        await panel.getByRole('button', { name: '＋ 添加变量', exact: true }).click();
        await panel.getByLabel('来自环境变量的标头名称 1', { exact: true }).fill('X-Api-Key');
        await panel.getByLabel('来自环境变量的标头值 1', { exact: true }).fill('MCP_API_KEY');
        await panel.getByLabel('名称', { exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(artifact, `mcp-custom-http-${theme}-${width}.png`),
        });
        assert.equal(await panel.evaluate((node) => node.scrollWidth > node.clientWidth), false);
        await panel.getByRole('combobox', { name: '类型', exact: true }).click();
        await page.getByRole('option', { name: 'STDIO 本地命令', exact: true }).click();
        assert.equal(await panel.getByLabel('URL 或命令', { exact: true }).inputValue(), 'npx');
        assert.equal(
          await panel.getByLabel('参数 2', { exact: true }).inputValue(),
          '@modelcontextprotocol/server-memory',
        );
        if (theme === 'dark' && width === 1280) {
          await panel.getByRole('button', { name: '添加', exact: true }).click();
          await panel
            .getByLabel('名称', { exact: true })
            .isDisabled()
            .then((value) => assert.equal(value, true));
          await page.getByRole('button', { name: '管理 server-memory', exact: true }).waitFor();
          await panel.waitFor({ state: 'hidden' });
        }
        assert.deepEqual(errors, []);
        cases.push({ theme, width, controls, errors });
      } finally {
        await page.close();
      }
    }
  return cases;
}

type SettingsGeometryState = {
  frame: { x: number; y: number; width: number; height: number; scrollTop: number };
  rail: {
    width: number;
    height: number;
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
  };
  heading: { y: number } | null;
  body: { y: number; height: number; scrollTop: number } | null;
  footer: { y: number; height: number } | null;
};
declare global {
  interface Window {
    settingsGeometry: {
      active: boolean;
      read: () => SettingsGeometryState;
      frames: SettingsGeometryState[];
    };
  }
}
