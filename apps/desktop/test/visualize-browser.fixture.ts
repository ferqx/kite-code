import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser, Page } from 'playwright';

async function checkToolbarSurface(page: Page, sides: 1 | 2) {
  const layout = await page.locator('.kv-canvas').evaluate((canvas) => {
    const bounds = canvas.getBoundingClientRect();
    const inside = (el: Element) => {
      const box = el.getBoundingClientRect();
      return (
        box.top >= bounds.top - 1 &&
        box.bottom <= bounds.bottom + 1 &&
        box.left >= bounds.left - 1 &&
        box.right <= bounds.right + 1
      );
    };
    const bars = [...canvas.querySelectorAll('.kv-bar')];
    const controls = canvas.querySelectorAll('.kv-bar button, .kv-compare button');
    return {
      bars: bars.length,
      comparisons: canvas.querySelectorAll('.kv-compare').length,
      contained:
        [...controls].every(inside) &&
        bars.every((bar) => {
          const preview = bar.closest('.kv-pane')!.querySelector('iframe')!;
          return (
            inside(bar) &&
            inside(preview) &&
            Math.abs(bar.getBoundingClientRect().bottom - preview.getBoundingClientRect().top) < 1
          );
        }),
      backdrop: getComputedStyle(canvas, '::before').backgroundImage,
      clipped:
        canvas.scrollWidth > canvas.clientWidth + 1 ||
        canvas.scrollHeight > canvas.clientHeight + 1,
    };
  });
  assert.equal(layout.bars, sides);
  assert.equal(layout.comparisons, sides - 1);
  assert(layout.contained && !layout.clipped, JSON.stringify(layout));
  assert.notEqual(layout.backdrop, 'none');
}

async function copyPreview(page: Page, artifact: string, name: string, side = '') {
  const previous = await page.evaluate(() => window.visualClipboard.count);
  const trigger = page.getByRole('button', { name: `导出${side}设计稿`, exact: true });
  await trigger.click();
  const menu = page.getByRole('menu', { name: `导出${side}设计稿`, exact: true });
  await menu.waitFor();
  assert(
    await menu.evaluate((el) => el.matches('.selection-popup[data-slot="dropdown-menu-content"]')),
  );
  const copy = menu.getByRole('menuitem', { name: '复制图片' });
  assert(await copy.evaluate((el) => el.matches('.selection-option')));
  if (side) assert(await menu.evaluate((el) => !!el.closest('dialog:modal')));
  if (name === 'sidebar') await menu.screenshot({ path: join(artifact, 'download-menu.png') });
  await copy.click();
  await menu.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    (n) => window.visualClipboard.count > n || !!document.querySelector('.kv-error'),
    previous,
  );
  assert.equal(await page.locator('.kv-error').count(), 0);
  const image = await page.evaluate(() => {
    const { width, height, bgra } = window.visualClipboard.bitmap!;
    const cv = document.createElement('canvas');
    cv.width = width;
    cv.height = height;
    const ctx = cv.getContext('2d')!;
    const pixels = ctx.createImageData(width, height);
    const colors = new Set<number>();
    const background = new Set<number>();
    for (let i = 0; i < bgra.length; i += 4) {
      pixels.data[i] = bgra[i + 2]!;
      pixels.data[i + 1] = bgra[i + 1]!;
      pixels.data[i + 2] = bgra[i]!;
      pixels.data[i + 3] = bgra[i + 3]!;
      const color = (bgra[i + 2]! << 16) + (bgra[i + 1]! << 8) + bgra[i]!;
      colors.add(color);
      if ((i / 4) % width < 42) background.add(color);
    }
    ctx.putImageData(pixels, 0, 0);
    return {
      width,
      height,
      shades: colors.size,
      dots: background.size,
      count: window.visualClipboard.count,
      png: cv.toDataURL().split(',')[1]!,
      corner: Array.from(pixels.data.slice(0, 4)),
    };
  });
  await Bun.write(join(artifact, `copied-${name}.png`), Buffer.from(image.png, 'base64'));
  assert.equal(image.count, previous + 1);
  assert(image.dots > 1, 'the copied design lost its canvas pattern');
  assert(
    image.shades > 32 && image.width >= 640 && image.height >= 480,
    JSON.stringify([image.width, image.height, image.shades]),
  );
  assert.equal(await trigger.getAttribute('title'), '图片已复制');
  return image;
}

async function checkInspector(page: Page, artifact: string) {
  const panel = page.locator('.kv-adjust');
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const measure = async () =>
    panel.evaluate((node) => {
      const area =
        node.closest('dialog:modal')?.querySelector('.kv-canvas') ??
        document.querySelector('.conversation-viewport')!;
      const box = area.getBoundingClientRect();
      const r = node.getBoundingClientRect();
      return {
        x: r.left,
        y: r.top,
        left: r.left - box.left,
        right: box.right - r.right,
        top: r.top - box.top,
        bottom: box.bottom - r.bottom,
        primary: node.contains(document.elementFromPoint(r.x + 20, r.y + 22)),
        overflow:
          node.scrollWidth > node.clientWidth + 1 ||
          node.querySelector('.kv-grid')!.scrollWidth >
            node.querySelector('.kv-grid')!.clientWidth + 1,
      };
    });
  const checkEdges = async (...edges: ('left' | 'right' | 'top' | 'bottom')[]) => {
    const r = await measure();
    assert(
      r.primary && !r.overflow && Math.min(r.left, r.right, r.top, r.bottom) >= 7,
      JSON.stringify(r),
    );
    for (const edge of edges) assert(Math.abs(r[edge] - 8) < 1, JSON.stringify(r));
  };
  const grab = async () => {
    const handle = await panel.locator('.kv-handle > svg').boundingBox();
    const r = await measure();
    assert(handle);
    const x = handle.x + handle.width / 2,
      y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    return { x: x - r.x, y: y - r.y };
  };
  const release = async () => {
    await page.mouse.up();
    await panel.evaluate((node) =>
      Promise.allSettled(node.getAnimations().map((animation) => animation.finished)),
    );
  };
  await click('调整参数');
  await checkEdges();
  const viewport = await page.locator('.conversation-viewport').boundingBox();
  assert(viewport);
  const offset = await grab();
  // Pull gets stronger as the edge approaches, with no hard latch during drag.
  for (const distance of [40, 24, 16]) {
    await page.mouse.move(
      viewport.x + 8 + distance + offset.x,
      viewport.y + 8 + distance + offset.y,
      { steps: 5 },
    );
    const r = await measure();
    assert(r.left > 8 && r.top > 8);
    if (distance === 40) assert(Math.abs(r.left - 48) < 1);
    else assert(r.left < 8 + distance && r.top < 8 + distance, JSON.stringify(r));
  }
  await release();
  await checkEdges('left', 'top');
  const fromEdge = await grab();
  await page.mouse.move(viewport.x + 8 + fromEdge.x + 10, viewport.y + fromEdge.y + 110, {
    steps: 4,
  });
  const off = await measure();
  assert(off.left > 8 && off.left < 18 && off.top > 90, JSON.stringify(off));
  await page.mouse.move(3, 3, { steps: 5 });
  await release();
  await checkEdges('left', 'top');
  await click('收起侧栏');
  await page.waitForFunction(
    () => document.querySelector('.conversation-viewport')!.getBoundingClientRect().left < 3,
  );
  await checkEdges('left', 'top');
  await click('展开侧栏');
  await page.waitForFunction(
    () => document.querySelector('.conversation-viewport')!.getBoundingClientRect().left >= 199,
  );
  await checkEdges('left', 'top');
  await grab();
  await page.mouse.move(1417, 957, { steps: 12 });
  await release();
  await checkEdges('right', 'bottom');
  await page.screenshot({ path: join(artifact, 'inspector-edge.png') });
  await page.locator('.prompt-editor').click();
  await checkEdges('right', 'bottom');
  const preview = page.locator('.kv-frame');
  const input = await preview.evaluate((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument!;
    doc.scrollingElement!.scrollTop = 0;
    const bounds = frame.getBoundingClientRect();
    const search = doc.querySelector('.search input')!.getBoundingClientRect();
    return { x: bounds.x + search.x + 15, y: bounds.y + search.y + 10 };
  });
  await page.mouse.click(input.x, input.y);
  assert(
    await preview.evaluate(
      (frame: HTMLIFrameElement) =>
        document.activeElement === frame &&
        frame.contentDocument!.activeElement?.matches('.search input'),
    ),
  );
  await checkEdges('right', 'bottom');
  await click('紧凑');
  await checkEdges('right', 'bottom');
  await page.getByText('Reply a', { exact: true }).click();
  await checkEdges('right', 'bottom');
  await click('隐藏会话摘要');
  await page.waitForFunction(
    () => document.querySelector('.kv-adjust')!.getBoundingClientRect().right > innerWidth - 10,
  );
  await checkEdges('right', 'bottom');
  await page.setViewportSize({ width: 1100, height: 900 });
  await click('显示会话摘要');
  await page.waitForFunction(() => {
    const summary = document.querySelector(
      '[data-environment-mode="overlay"] > .environment-information',
    );
    return (
      summary &&
      Math.abs(
        summary.getBoundingClientRect().left -
          document.querySelector('.kv-adjust')!.getBoundingClientRect().right -
          8,
      ) < 1
    );
  });
  await page.screenshot({ path: join(artifact, 'inspector-summary.png') });
  await click('隐藏会话摘要');
  await page.setViewportSize({ width: 1420, height: 960 });
  await click('显示会话摘要');
  await page.waitForFunction(
    () => document.querySelector('.kv-adjust')!.getBoundingClientRect().right < innerWidth - 300,
  );
  await checkEdges('right', 'bottom');
  await click('导出设计稿');
  await page.getByRole('menuitem', { name: '复制图片' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  await checkEdges('right', 'bottom');
  await click('隐藏会话摘要');
  await page.setViewportSize({ width: 400, height: 490 });
  await page.waitForFunction(() => {
    const grid = document.querySelector('.kv-adjust .kv-grid');
    // The sidebar finishes restoring its width after the grid starts scrolling.
    const viewport = document.querySelector('.conversation-viewport')!;
    return (
      !!grid &&
      grid.scrollHeight > grid.clientHeight &&
      viewport.getBoundingClientRect().left >= 199
    );
  });
  await checkEdges('left', 'right', 'top', 'bottom');
  const header = await panel.locator('.kv-handle').boundingBox();
  await panel.locator('.kv-grid').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  assert.deepEqual(await panel.locator('.kv-handle').boundingBox(), header);
  await page.screenshot({ path: join(artifact, 'inspector-narrow.png') });
  await page.setViewportSize({ width: 320, height: 540 });
  await checkEdges('left', 'right');
  await page.setViewportSize({ width: 1420, height: 960 });
  await click('显示会话摘要');
  await page.waitForFunction(() => {
    const box = document.querySelector('.kv-adjust')!.getBoundingClientRect();
    return box.width === 315 && box.right < innerWidth - 300;
  });
  await checkEdges('right', 'bottom');
  await click('放大预览');
  await page.locator('.kv-viewer:modal .kv-adjust').waitFor();
  await checkEdges('right', 'bottom');
  await click('对比版本');
  await checkEdges('right', 'bottom');
  await click('调整左侧参数');
  assert.equal(await panel.count(), 1);
  await panel.getByText('调整输入框', { exact: true }).waitFor();
  await click('调整右侧参数');
  await panel.getByText('调整侧边栏', { exact: true }).waitFor();
  await click('结束对比');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const host = await page.locator('.kv-canvas').boundingBox();
  const current = await panel.boundingBox();
  assert(host && current);
  const point = await grab();
  await page.mouse.move(
    host.x + host.width - current.width - 24 + point.x,
    host.y + host.height - current.height - 24 + point.y,
    { steps: 5 },
  );
  await page.mouse.up();
  assert.equal(await panel.evaluate((el) => el.getAnimations().length), 0);
  await checkEdges('right', 'bottom');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await click('退出放大');
  await page.locator('.conversation-container > .kv-inspector-area').waitFor();
  await checkEdges('right', 'bottom');
  await click('收起参数');
  assert.equal(await panel.count(), 0);
  await click('调整参数');
  await click('调整参数');
  assert.equal(await panel.count(), 0);
}

async function checkCanvas(page: Page, artifact: string) {
  const target = page.locator('.kv-frame');
  // Keep the browser's input helpers in the host document. The embedded
  // document is scriptless, including during real pointer and scroll events.
  const bounds = () =>
    target.evaluate((frame: HTMLIFrameElement) => {
      const rail = frame.contentDocument!.querySelector('.rail')!;
      const add = rail.querySelector('header button')!.getBoundingClientRect();
      const box = frame.getBoundingClientRect();
      return {
        left: rail.getBoundingClientRect().left,
        x: box.x + add.x + add.width / 2,
        y: box.y + add.y + add.height / 2,
      };
    });
  const before = await bounds();
  for (let index = 0; index < 5; index++) await page.mouse.click(before.x, before.y);
  const after = await bounds();
  assert(Math.abs(before.left - after.left) < 1);
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await target
      .contentFrame()
      .locator(theme === 'dark' ? 'body[data-dark]' : 'body:not([data-dark])')
      .waitFor();
    const state = await target.evaluate((el: HTMLIFrameElement) => {
      const doc = el.contentDocument!,
        root = doc.documentElement;
      const view = doc.defaultView!;
      const style = (node: Element, pseudo?: string) => view.getComputedStyle(node, pseudo);
      const app = getComputedStyle(el);
      return {
        scheme: style(root).colorScheme,
        scrollable: root.scrollHeight > root.clientHeight,
        width: style(root, '::-webkit-scrollbar').width,
        appWidth: app.getPropertyValue('--ui-scrollbar-width').trim(),
        track: style(root, '::-webkit-scrollbar-track').backgroundColor,
        buttons: style(root, '::-webkit-scrollbar-button').display,
        synced: ['--scrollbar-thumb', '--scrollbar-thumb-hover'].every(
          (name) =>
            !!app.getPropertyValue(name) &&
            app.getPropertyValue(name) === style(root).getPropertyValue(name),
        ),
        canvasScheme: app.colorScheme,
        frameBackground: style(root).backgroundColor,
        framePattern: style(doc.body, '::before').content,
      };
    });
    assert.equal(state.scheme, theme);
    assert(state.synced && state.scrollable);
    assert.equal(state.width, state.appWidth);
    assert.equal(state.buttons, 'none');
    assert.equal(state.track, 'rgba(0, 0, 0, 0)');
    assert.equal(state.canvasScheme, theme);
    assert.equal(state.frameBackground, 'rgba(0, 0, 0, 0)');
    assert.equal(state.framePattern, 'none');
    await checkToolbarSurface(page, 1);
    await page.locator('.kv-canvas').screenshot({ path: join(artifact, `canvas-${theme}.png`) });
  }
  const toolbar = page.locator('.kv-bar');
  const initial = await toolbar.boundingBox();
  await page.mouse.move(after.x, after.y);
  await page.mouse.wheel(0, 90);
  await page.waitForFunction(
    () =>
      (document.querySelector<HTMLIFrameElement>('.kv-frame')?.contentDocument?.scrollingElement
        ?.scrollTop ?? 0) > 0,
  );
  assert.deepEqual(await toolbar.boundingBox(), initial);
}

async function checkInlineLayout(page: Page, width: number) {
  await page.setViewportSize({ width, height: 960 });
  await checkToolbarSurface(page, 1);
  const layout = await page.locator('.kv-slot').evaluate((slot) => {
    const viewport = slot.closest<HTMLElement>('.conversation-viewport')!;
    const padding = getComputedStyle(viewport);
    const available =
      viewport.clientWidth -
      Number.parseFloat(padding.paddingLeft) -
      Number.parseFloat(padding.paddingRight);
    const message = slot.closest('.message')!.getBoundingClientRect();
    const viewer = slot.getBoundingClientRect();
    const bar = slot.querySelector('.kv-bar')!.getBoundingClientRect();
    const frame = slot.querySelector('iframe')!;
    const canvas = frame.getBoundingClientRect();
    // A correct bounding rectangle alone cannot detect clipping by a virtualized row.
    const hit = (x: number) => document.elementFromPoint(x, canvas.top + 40) === frame;
    return {
      available,
      message: message.width,
      viewer: viewer.width,
      center: viewer.left + viewer.width / 2 - (message.left + message.width / 2),
      aligned:
        bar.left === canvas.left &&
        bar.right === canvas.right &&
        viewer.left === bar.left &&
        viewer.right === bar.right,
      interactive: hit(canvas.left + 4) && hit(canvas.right - 4),
      overflow: Math.max(
        slot.scrollWidth - slot.clientWidth,
        viewport.scrollWidth - viewport.clientWidth,
      ),
    };
  });
  assert(Math.abs(layout.message - Math.min(740, layout.available)) < 1, JSON.stringify(layout));
  assert(Math.abs(layout.viewer - Math.min(1024, layout.available)) < 1, JSON.stringify(layout));
  assert(
    Math.abs(layout.center) < 1 && layout.aligned && layout.interactive && layout.overflow < 2,
    JSON.stringify(layout),
  );
}

async function verifySessionRestore(page: Page, artifact: string) {
  const select = (name: string) => page.getByRole('button', { name, exact: true }).first().click();
  const preview = page.frameLocator('.kv-frame').getByRole('textbox', { name: '试用输入框' });
  await preview.fill('切回后保留');
  await select('双行');
  const trace = await page.evaluateHandle(() => {
    const bridge = window.sessionShellFixture.bridge;
    const request = bridge.request.bind(bridge);
    const release: ((fail?: boolean) => void)[] = [];
    bridge.request = async (input) => {
      if (input.method === 'visualize.history') {
        const index = release.length;
        const fail = await new Promise<boolean | undefined>((resolve) => release.push(resolve));
        if (fail) throw Error('obsolete_read');
        const page = await request(input);
        if (
          index === 1 &&
          page &&
          'rows' in page &&
          'kind' in page &&
          page.kind === 'visualize.history'
        ) {
          return {
            ...page,
            rows: page.rows.map((row) =>
              row.runId === 'run-a' ? { ...row, title: '已核验的输入框' } : row,
            ),
          };
        }
        return page;
      }
      return request(input);
    };
    const gaps = new Set<string>();
    let frame = 0;
    const sample = () => {
      const viewport = document.querySelector('.conversation-viewport');
      if (
        viewport instanceof HTMLElement &&
        viewport.checkVisibility({ visibilityProperty: true })
      ) {
        const frames = viewport.querySelectorAll<HTMLIFrameElement>('.kv-frame');
        if (viewport.innerText.includes('Reply a')) {
          const doc = frames[0]?.contentDocument;
          if (frames.length !== 1) gaps.add('missing or duplicate preview');
          if (!doc?.querySelector('.box[data-tall]')) gaps.add('blank or reset layout');
          if (doc?.querySelector('textarea')?.value !== '切回后保留') gaps.add('lost trial');
        } else if (viewport.innerText.includes('Reply b') && frames.length) {
          gaps.add('foreign preview');
        }
      }
      frame = requestAnimationFrame(sample);
    };
    sample();
    return {
      release,
      finish: () => {
        cancelAnimationFrame(frame);
        return [...gaps];
      },
    };
  });
  const away = async () => {
    await select('Session B');
    await page.getByText('Reply b', { exact: true }).first().waitFor();
    assert.equal(await page.locator('.kv-frame').count(), 0);
  };
  await away();
  await page.evaluate(() => window.sessionShellFixture.hold());
  await select('Session A');
  await page.waitForFunction(() => window.sessionShellFixture.pending('selection') === 1);
  await preview.waitFor();
  assert.equal(await preview.inputValue(), '切回后保留');
  assert.equal(await page.locator('.kv-frame').count(), 1);
  await page.evaluate(() => window.sessionShellFixture.resume());
  await page.waitForFunction((t) => t.release.length === 1, trace);
  await page.screenshot({ path: join(artifact, 'restoring.png') });
  await away();
  await select('Session A');
  await page.waitForFunction((t) => t.release.length === 2, trace);
  const resumed = await page.locator('.kv-frame').elementHandle();
  assert(resumed);
  await trace.evaluate((t) => t.release[1]!());
  await page.locator('.kv-frame[title="已核验的输入框 · 第 1 稿"]').waitFor();
  await trace.evaluate((t) => t.release[0]!(true));
  await page.screenshot({ path: join(artifact, 'restored.png') });
  assert(await resumed.evaluate((el) => el.isConnected));
  assert.deepEqual(await trace.evaluate((t) => t.finish()), []);
  assert.equal(await preview.inputValue(), '切回后保留');

  // A cold view has no display to reuse. Its body and preview appear together.
  await page.evaluate(() => window.remountSessionShellFixture());
  await page.waitForFunction((t) => t.release.length === 3, trace);
  await page.locator('[data-presentation-pending]').waitFor({ state: 'attached' });
  assert.equal(await page.getByText('Reply a', { exact: true }).first().isVisible(), false);
  await trace.evaluate((t) => t.release[2]!());
  await preview.waitFor();
  assert.equal(await preview.inputValue(), '');
  assert.equal(await page.locator('.prompt-editor').inputValue(), '已写的草稿');
  await preview.fill('仅在授权期间可见');
  await page.evaluate(() => window.sessionShellFixture.fail(true));
  await page.locator('.kv-frame').waitFor({ state: 'detached' });
  await page.evaluate(() => window.sessionShellFixture.fail(false));
  await page.waitForFunction((t) => t.release.length === 4, trace);
  assert.equal(await page.locator('.kv-frame').count(), 0);
  await trace.evaluate((t) => t.release[3]!());
  await preview.waitFor();
  assert.equal(await preview.inputValue(), '');
  await trace.dispose();
}

export async function verifyVisualize(browser: Browser, url: URL, artifact: string) {
  const page = await browser.newPage({ viewport: { width: 1420, height: 960 }, locale: 'zh-CN' });
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (event) => {
    if (event.type() === 'error' && !event.text().startsWith("Loading the font 'data:font/"))
      errors.push(event.text().slice(0, 200));
  });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const shot = (name: string) => page.screenshot({ path: join(artifact, `${name}.png`) });
  const box = page.locator('.kv-viewer');
  const preview = page.frameLocator('.kv-frame').getByRole('textbox', { name: '试用输入框' });
  const pane = (side: 'left' | 'right') => box.locator(`[data-side=${side}]`);
  const editor = page.locator('.prompt-editor');
  async function checkVisualTrace(name: string) {
    const elapsed = page.getByText(/用时 .*秒/).first();
    const label = page.getByText('可视化设计', { exact: true });
    if (!(await label.isVisible())) await elapsed.click();
    await label.waitFor();
    // Visibility alone can pass while the process disclosure is still clipping the row.
    await page.waitForFunction(
      (el) => {
        const rect = el.getBoundingClientRect();
        const row = el.closest('.tool-activity');
        return (
          rect.height > 0 &&
          [rect.top + 1, rect.bottom - 1].every((y) =>
            row?.contains(document.elementFromPoint(rect.left + rect.width / 2, y)),
          )
        );
      },
      await label.elementHandle(),
    );
    const activity = page.locator('.tool-activity').filter({ has: label });
    assert.equal(await activity.count(), 1);
    assert.equal(await label.count(), 1);
    assert.equal(
      await activity.locator('button, [aria-expanded], .tool-activity-chevron').count(),
      0,
    );
    await label.click();
    assert(await label.isVisible());
    assert.equal(await page.getByText(/"saved":true/).count(), 0);
    assert.equal(await activity.locator('.tool-detail, .tool-detail-scroll').count(), 0);
    await shot(name);
    await elapsed.click();
    await label.waitFor({ state: 'hidden' });
  }
  async function checkLocalPreview() {
    assert.equal(await page.getByText(/草稿尚未确认保存/).count(), 0);
    assert.equal(await page.locator('.kv-quote, .kv-reference, .kv-pane footer').count(), 0);
    assert.equal(
      await page.getByRole('button', { name: /引用.*当前方案|移除设计引用/ }).count(),
      0,
    );
    assert.equal(await editor.inputValue(), '已写的草稿');
  }
  async function download(format: '交互 HTML' | '图表数据 CSV', name: string) {
    await click('导出设计稿');
    const saved = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: format, exact: true }).click();
    const path = join(artifact, name);
    await (await saved).saveAs(path);
    return path;
  }
  const choose = async (label: string, version: number, object?: string) => {
    await click(label);
    const versions = page.locator('.kv-versions.selection-popup[data-slot="selection-popover"]');
    await versions.waitFor();
    if (object) await page.getByRole('tab', { name: object }).click();
    if (object === '输入框' && label === '切换右侧版本') {
      assert(await versions.evaluate((el) => !!el.closest('dialog:modal')));
      await versions.screenshot({ path: join(artifact, 'version-menu.png') });
    }
    await page
      .locator('.kv-list button')
      .filter({ hasText: new RegExp(`^第 ${version} 稿`) })
      .click();
  };
  try {
    await page.goto(new URL('/?visualize', url).href);
    await preview.waitFor();
    await page.waitForFunction(
      () => document.querySelector<HTMLTextAreaElement>('.prompt-editor')?.value === '已写的草稿',
    );
    await editor.fill('已写的草稿。');
    await page.waitForFunction(() =>
      window.sessionShellFixture.requests.some(
        (input) =>
          input.method === 'draft.write' &&
          input.sessionId === 'a' &&
          input.content === '已写的草稿。',
      ),
    );
    await editor.fill('已写的草稿');
    await page.waitForFunction(() =>
      window.sessionShellFixture.requests.some(
        (input) =>
          input.method === 'draft.write' &&
          input.sessionId === 'a' &&
          input.content === '已写的草稿',
      ),
    );
    const restored = await page.evaluate(() =>
      window.sessionShellFixture.bridge.request({
        method: 'draft.read',
        sessionId: 'a',
        generation: 1,
      }),
    );
    assert(restored && 'content' in restored && restored.content === '已写的草稿');
    await checkLocalPreview();
    const originalQuestion = page.getByText('Question a', { exact: true }).first();
    await originalQuestion.hover();
    await click('编辑并重发');
    const edit = page.getByRole('textbox', { name: '编辑用户消息' });
    assert.equal(await edit.inputValue(), 'Question a');
    assert.equal(await page.locator('.kv-reference').count(), 0);
    await edit.fill('只修改正文');
    await page
      .getByRole('form', { name: '编辑并重发' })
      .getByRole('button', { name: '取消' })
      .click();
    await checkLocalPreview();
    await shot('conversation');
    const scroll = () => page.locator('.conversation-viewport').evaluate((e) => e.scrollTop);
    await preview.fill('只留在预览里');
    const original = await page.locator('.kv-frame').elementHandle();
    assert(original);
    await checkInlineLayout(page, 1936);
    await choose('切换此处版本', 1, '侧边栏');
    await page.frameLocator('.kv-frame').getByRole('textbox', { name: '搜索会话' }).waitFor();
    await checkInlineLayout(page, 1936);
    await shot('wide-sidebar');
    await click('对比版本');
    const inlinePair = box.locator('.kv-panes[data-pair]');
    assert.equal((await inlinePair.boundingBox())?.width, 1024);
    await checkToolbarSurface(page, 2);
    await shot('wide-comparison');
    await click('结束对比');
    await click('收起预览');
    assert.equal((await box.locator('.kv-canvas .kv-bar').boundingBox())?.width, 1024);
    assert((await box.locator('.kv-canvas').boundingBox())!.height < 60);
    await click('展开预览');
    await choose('切换此处版本', 1, '输入框');
    // The summary overlays the canvas at narrow widths.
    await click('隐藏会话摘要');
    await checkInlineLayout(page, 800);
    await checkInlineLayout(page, 400);
    await shot('inline-narrow');
    await checkInlineLayout(page, 1420);
    await click('显示会话摘要');
    assert(await original.evaluate((el) => el.isConnected));
    assert.equal(await preview.inputValue(), '只留在预览里');
    await page.evaluate(() => window.sessionShellFixture.refresh(true));
    await page
      .locator('.conversation-cache-entry[aria-busy="true"]')
      .waitFor({ state: 'attached' });
    assert(await original.evaluate((el) => el.isConnected));
    await page.evaluate(() => window.sessionShellFixture.refresh(false));
    await page
      .locator('.conversation-cache-entry[aria-busy="true"]')
      .waitFor({ state: 'detached' });
    assert(await original.evaluate((el) => el.isConnected));
    assert.equal(await preview.inputValue(), '只留在预览里');
    const before = await scroll();
    await click('调整参数');
    await page.getByRole('slider', { name: '圆角' }).press('ArrowRight');
    assert.equal(await page.locator('.kv-range output').filter({ hasText: '23 px' }).count(), 1);
    const handle = await page.locator('.kv-handle').boundingBox();
    assert(handle);
    await page.mouse.move(handle.x + 42, handle.y + 12);
    await page.mouse.down();
    await page.mouse.move(handle.x - 72, handle.y + 42, { steps: 8 });
    await page.mouse.up();
    const moved = await page.locator('.kv-handle').boundingBox();
    assert(moved && moved.x < handle.x - 36);
    await shot('parameters');
    await page.getByRole('textbox', { name: '占位文字' }).fill('');
    await page.keyboard.press('Escape');
    assert.equal(await preview.getAttribute('placeholder'), '给 Kite 发消息…');
    await click('放大预览');
    assert(await box.evaluate((el) => el.matches(':modal')));
    await checkToolbarSurface(page, 1);
    assert.equal(await preview.inputValue(), '只留在预览里');
    await click('对比版本');
    await choose('切换左侧版本', 1, '侧边栏');
    const search = pane('left').frameLocator('iframe').getByRole('textbox', { name: '搜索会话' });
    await search.fill('搜索');
    assert.equal(await pane('left').frameLocator('iframe').locator('.item').count(), 1);
    await choose('切换右侧版本', 2, '输入框');
    const split = box.getByRole('separator', { name: '调整对比区域' });
    const grip = await split.boundingBox(),
      l = await pane('left').boundingBox();
    assert(grip && l);
    await page.mouse.move(grip.x + 6, grip.y + 70);
    await page.mouse.down();
    await page.mouse.move(grip.x - 118, grip.y + 70, { steps: 8 });
    await page.mouse.up();
    assert((await pane('left').boundingBox())!.width < l.width - 90);
    assert.equal(await search.inputValue(), '搜索');
    await checkLocalPreview();
    await checkToolbarSurface(page, 2);
    await shot('comparison');
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    await page.locator('.kv-frame').first().contentFrame().locator('body[data-dark]').waitFor();
    await shot('dark');
    await click('导出左侧设计稿');
    await page.getByRole('menuitem', { name: '复制图片' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    assert(await box.evaluate((el) => el.matches(':modal')));
    assert.equal(await box.locator('.kv-pane').count(), 2);
    const sideImage = await copyPreview(page, artifact, 'sidebar', '左侧');
    const inputImage = await copyPreview(page, artifact, 'composer-pair', '右侧');
    assert(sideImage.width < inputImage.width);
    assert.deepEqual(sideImage.corner, [22, 24, 25, 255]);
    assert.equal(await search.inputValue(), '搜索');
    await choose('切换右侧版本', 1, '输入框');
    assert.equal(
      await pane('right')
        .frameLocator('.kv-frame')
        .getByRole('textbox', { name: '试用输入框' })
        .inputValue(),
      '只留在预览里',
    );
    await page.setViewportSize({ width: 400, height: 820 });
    await page.waitForFunction(
      () => document.querySelector('.kv-split')?.getAttribute('aria-orientation') === 'horizontal',
    );
    await checkToolbarSurface(page, 2);
    await shot('narrow');
    assert(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await page.setViewportSize({ width: 1420, height: 960 });
    await click('结束对比');
    await click('退出放大');
    assert(Math.abs((await scroll()) - before) < 3);
    await checkLocalPreview();
    await page.evaluate(() => {
      window.visualClipboard.fail = true;
    });
    await click('导出设计稿');
    await page.getByRole('menuitem', { name: '复制图片' }).click();
    await page.getByText('图片复制失败，请重试。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.visualClipboard.count), 2);
    await page.evaluate(() => {
      window.visualClipboard.fail = false;
    });
    const withTrial = await copyPreview(page, artifact, 'composer');
    assert.equal(await preview.inputValue(), '只留在预览里');
    await preview.fill('');
    const withoutTrial = await copyPreview(page, artifact, 'composer-empty');
    assert(withTrial.png === withoutTrial.png, 'trial text changed the copied bitmap');
    await preview.fill('只留在预览里');
    await checkLocalPreview();
    const html = await download('交互 HTML', 'composer.html');
    const exported = await Bun.file(html).text();
    assert(!exported.includes('只留在预览里') && !exported.includes('已写的草稿'));
    const offline = await browser.newPage();
    offline.setDefaultTimeout(5000);
    offline.on('pageerror', (error) => errors.push(error.message));
    try {
      await offline.goto(pathToFileURL(html).href);
      assert.notEqual(
        await offline.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage),
        'none',
      );
      await offline.getByRole('textbox', { name: '试用输入框' }).fill('离线试用');
      await offline.getByRole('button', { name: '发送', exact: true }).click();
      assert.equal(await offline.locator('.bubble').innerText(), '离线试用');
    } finally {
      await offline.close();
    }
    await choose('切换此处版本', 2);
    assert(await original.evaluate((el) => el.isConnected));
    await checkLocalPreview();
    await choose('切换此处版本', 1, '按周增量');
    await box
      .frameLocator('iframe')
      .getByRole('button', { name: /第二周/ })
      .click();
    await click('折线图');
    await checkLocalPreview();
    await checkToolbarSurface(page, 1);
    await shot('chart');
    await copyPreview(page, artifact, 'chart');
    const csv = await download('图表数据 CSV', 'chart.csv');
    assert((await Bun.file(csv).text()).includes('"第二周",-5'));
    assert((await Bun.file(csv).text()).includes('"\'=SUM(A1)",-3'));
    await choose('切换此处版本', 2, '按周增量');
    const plot = page.frameLocator('iframe.kv-frame').locator('.plot');
    await plot.evaluate((el) => {
      el.scrollLeft = 72;
    });
    const offset = await plot.evaluate((el) => el.scrollLeft);
    assert(offset > 0);
    const full = await copyPreview(page, artifact, 'wide-chart');
    assert.equal(full.width, 8192);
    assert.equal(await plot.evaluate((el) => el.scrollLeft), offset);
    // The last green bar is well outside the visible scrollport.
    assert(
      await page.evaluate(() => {
        const { bgra, width, height } = window.visualClipboard.bitmap!;
        for (let y = 0; y < height; y++) {
          for (let x = width - 180; x < width; x++) {
            const i = 4 * (y * width + x);
            if (bgra[i + 1]! > bgra[i + 2]! + 36) return true;
          }
        }
        return false;
      }),
    );
    await click('收起预览');
    assert.equal(await box.locator('.kv-frame').isVisible(), false);
    await click('展开预览');
    await page.goto(new URL('/?visualize&fail', url).href);
    await page.getByText('Reply a', { exact: true }).first().waitFor();
    assert.equal(await page.locator('.kv-slot, .kv-error, .kv-frame').count(), 0);
    assert.equal(await page.getByText(/设计稿读取失败|预览加载失败/).count(), 0);
    await checkVisualTrace('original-receipt');
    await page.evaluate(() => window.remountSessionShellFixture());
    await preview.waitFor();
    await checkVisualTrace('preview-trace');
    await verifySessionRestore(page, artifact);
    await page.goto(new URL('/?visualize&forked', url).href);
    await page.locator('.kv-frame').waitFor();
    await checkVisualTrace('forked-trace');
    await choose('切换此处版本', 1, '侧边栏');
    await page.waitForFunction(() =>
      document
        .querySelector<HTMLIFrameElement>('.kv-frame')
        ?.contentDocument?.querySelector('.rail'),
    );
    await checkCanvas(page, artifact);
    const sidebarImage = await copyPreview(page, artifact, 'light-sidebar');
    assert.deepEqual(sidebarImage.corner, [245, 246, 247, 255]);
    await checkInspector(page, artifact);
    await choose('切换此处版本', 1, '输入框');
    await preview.waitFor();
    assert.equal(await page.locator('.kv-viewer').count(), 1);
    await shot('forked-preview');
    assert.deepEqual(errors, []);
    return { verified: true };
  } catch (error) {
    console.error(
      'visualize browser',
      artifact,
      errors.slice(0, 6),
      (await page.locator('body').innerText()).slice(-450),
    );
    await shot('failed');
    throw error;
  } finally {
    await page.close();
  }
}
