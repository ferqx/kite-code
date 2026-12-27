import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { chromium, type Locator } from 'playwright';
import { build } from 'vite';
import { copyDesktopFileIconAssets } from '../../../packages/ui/scripts/desktop-file-icon-assets';
import type {} from './file-diff-browser.fixture';

const cache = resolve(import.meta.dir, '../../../.cache');
mkdirSync(cache, { recursive: true });
const artifact = mkdtempSync(join(cache, 'file-diff-')),
  output = join(artifact, 'dist');
await build({
  root: resolve(import.meta.dir, '..'),
  configFile: false,
  envFile: false,
  plugins: [react(), tailwindcss()],
  base: './',
  logLevel: 'error',
  define: { __KITE_DESKTOP_TEST_DIAGNOSTICS__: 'false', 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: output,
    emptyOutDir: false,
    lib: {
      entry: join(import.meta.dir, 'file-diff-browser.fixture.tsx'),
      formats: ['es'],
      fileName: 'fixture',
      cssFileName: 'fixture',
    },
    target: 'esnext',
  },
});
await copyDesktopFileIconAssets(output);
// Build-only validates the real component/CSS artifact where Chromium is unavailable.
if (process.argv.includes('--build-only')) {
  const css = await Bun.file(join(output, 'fixture.css')).text();
  assert.ok(css.includes('.file-diff-split-row'));
  assert.ok(css.includes('.workspace-change-tree'));
  assert.ok(css.includes('@container'));
  writeFileSync(
    join(artifact, 'report.json'),
    JSON.stringify(
      {
        passed: true,
        stage: 'production-build-only',
        browserExecuted: false,
        output,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ stage: 'production-build-only', output }));
  process.exit(0);
}
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const name = new URL(request.url).pathname;
    if (name === '/')
      return new Response(
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
        { headers: { 'content-type': 'text/html' } },
      );
    if (name === '/favicon.ico') return new Response(null, { status: 204 });
    const path = resolve(output, `.${name}`);
    return path.startsWith(output + sep)
      ? new Response(Bun.file(path))
      : new Response(null, { status: 404 });
  },
});
const browser = await chromium
  .launch({
    headless: true,
    ...(existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }),
    chromiumSandbox: true,
  })
  .catch((error: unknown) => {
    writeFileSync(
      join(artifact, 'report.json'),
      JSON.stringify({ passed: false, stage: 'browser-launch', error: String(error) }, null, 2),
    );
    server.stop(true);
    throw error;
  });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, locale: 'zh-CN' });
const errors: string[] = [],
  stages: unknown[] = [];
page.on('pageerror', (error) => errors.push(error.message));
try {
  await page.goto(`${server.url.toString()}#turn`);
  const finish = page.getByText('切换轮次状态');
  await finish.waitFor();
  const summary = page.locator('.turn-diff-toggle');
  assert.equal(await summary.count(), 0);
  await finish.click();
  await summary.waitFor({ timeout: 4000 });
  assert.equal(await summary.count(), 1);
  assert.equal(await summary.getAttribute('aria-expanded'), 'false');
  const checkPosition = async () => {
    const time = await page
      .locator('.message:has(> .turn-diff) > .message-meta time')
      .boundingBox();
    const toggle = await summary.boundingBox();
    assert.ok(time && toggle);
    assert.ok(toggle.x >= time.x + time.width, JSON.stringify({ time, toggle }));
    assert.ok(Math.abs(toggle.y + toggle.height / 2 - time.y - time.height / 2) < 2);
  };
  await checkPosition();
  const footerTextStyle = (node: Element) => {
    const { fontSize, color } = getComputedStyle(node);
    return { fontSize, color };
  };
  assert.deepEqual(
    await summary.evaluate(footerTextStyle),
    await page.locator('.message:has(> .turn-diff) > .message-meta time').evaluate(footerTextStyle),
  );
  assert.match(await summary.innerText(), /2 个文件/);
  assert.match(await summary.innerText(), /差异不完整/);
  assert.equal(await page.locator('.turn-diff-file').count(), 0);
  await summary.click();
  const previews = page.locator('.turn-diff-heading > button:first-child');
  assert.equal(await previews.count(), 2);
  assert.equal(await page.locator('.turn-diff-file .file-diff').count(), 0);
  for (const preview of await previews.all()) {
    assert.equal(await preview.getAttribute('aria-expanded'), 'false');
    await preview.click();
  }
  await page.getByText('无法读取历史快照。').waitFor();
  await page.locator('.turn-diff-file .file-diff').waitFor();
  assert.equal(await page.getByText('仅显示部分差异').count(), 0);
  await page.getByRole('button', { name: 'search.test.ts', exact: true }).click();
  await page
    .locator(
      '#session-changes-panel [data-current] .workspace-change-toggle[aria-expanded="true"] [title="search.test.ts"]',
    )
    .waitFor({ timeout: 4000 });
  await page.getByRole('button', { name: '关闭变更' }).click();
  await page.locator('#session-changes-panel').waitFor({ state: 'detached' });
  assert.equal(await summary.getAttribute('aria-expanded'), 'true');
  await page.getByText('重新读取差异').click();
  await summary.getByText('+31').waitFor();
  assert.equal(await summary.count(), 1);
  assert.equal(await summary.getAttribute('aria-expanded'), 'true');
  await page.getByText('useSearch.ts', { exact: true }).first().waitFor();
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(artifact, 'turn.png') });
  await checkPosition();
  const turnCard = page.locator('.turn-diff-list');
  assert.equal(await turnCard.locator('[data-slot="file-tree-icon"]').count(), 2);
  assert.equal(await turnCard.getByText('−0', { exact: true }).count(), 0);
  assert.equal(await turnCard.getByText('新建', { exact: true }).count(), 0);
  assert.equal(await turnCard.getByText('+23', { exact: true }).count(), 1);
  await turnCard.screenshot({ path: join(artifact, 'card-dark.png') });
  const initialBounds = await turnCard.boundingBox();
  await turnCard.locator('.turn-diff-name').first().hover();
  assert.deepEqual(await turnCard.boundingBox(), initialBounds);
  await page.mouse.move(0, 0);
  const theme = page.locator('.kite-client').first();
  await theme.evaluate((node) => {
    node.classList.remove('dark');
    node.setAttribute('data-theme', 'light');
  });
  await page.waitForTimeout(250);
  await turnCard.screenshot({ path: join(artifact, 'card-light.png') });
  await page.setViewportSize({ width: 640, height: 850 });
  await page.waitForTimeout(300);
  await turnCard.screenshot({ path: join(artifact, 'card-narrow.png') });
  const ends = await turnCard
    .locator('.turn-diff-counts')
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().right));
  assert.equal(ends[0], ends[1]);
  assert.equal(await turnCard.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
  await page.setViewportSize({ width: 1600, height: 950 });
  await theme.evaluate((node) => {
    node.classList.add('dark');
    node.setAttribute('data-theme', 'dark');
  });
  assert.equal(await page.locator('.turn-diff-file').count(), 2);
  assert.equal(await page.locator('.turn-diff-file .file-diff-toolbar:visible').count(), 0);
  assert.equal(await page.getByText('查看完整差异').count(), 0);
  const filenames = page.locator('.turn-diff-name');
  const panel = page.locator('#session-changes-panel .workspace-changes');
  await filenames.first().click();
  await panel
    .locator('[data-current] .workspace-change-toggle[aria-expanded="true"] [title="useSearch.ts"]')
    .waitFor({ timeout: 4000 });
  assert.equal(await page.locator('.turn-diff-file .file-diff').count(), 2);
  await filenames.first().click();
  assert.equal(await page.locator('#session-changes-panel').count(), 1);
  assert.equal(await page.getByRole('tab', { name: /useSearch.ts/ }).count(), 0);
  assert.equal(
    await page.getByRole('button', { name: '变更', exact: true }).getAttribute('aria-expanded'),
    'true',
  );
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(artifact, 'turn-detail.png') });
  await filenames.last().click();
  await panel
    .locator(
      '[data-current] .workspace-change-toggle[aria-expanded="true"] [title="search.test.ts"]',
    )
    .waitFor({ timeout: 4000 });
  assert.equal(await panel.locator('.workspace-change-toggle[aria-expanded="true"]').count(), 2);
  await page.getByRole('button', { name: '收起 useSearch.ts 预览' }).click();
  assert.equal(await page.locator('.turn-diff-file .file-diff').count(), 1);
  await filenames.first().click();
  await panel
    .locator('[data-current] .workspace-change-toggle[aria-expanded="true"] [title="useSearch.ts"]')
    .waitFor({ timeout: 4000 });
  assert.equal(await page.locator('.turn-diff-file .file-diff').count(), 1);
  assert.equal(await panel.getByText('本轮差异').count(), 0);
  assert.equal(await panel.getByText('工作区变更').count(), 0);
  await page.getByRole('button', { name: '关闭变更' }).click();
  await panel.waitFor({ state: 'detached', timeout: 4000 });
  assert.equal(await summary.getAttribute('aria-expanded'), 'true');
  await finish.click();
  await summary.waitFor({ state: 'detached' });
  await finish.click();
  await summary.getByText('+31').waitFor({ timeout: 4000 });
  assert.equal(await summary.count(), 1);
  assert.equal(await page.getByText(/已修复。现在/).count(), 0);
  assert.equal(await summary.getAttribute('aria-expanded'), 'false');
  assert.equal(await turnCard.count(), 0);
  await page.screenshot({ path: join(artifact, 'cancelled.png') });
  assert.equal(await page.locator('textarea.prompt-editor').inputValue(), '保留草稿');
  assert.deepEqual(errors, []);
  await page.goto(`${server.url.toString()}?history#turn`);
  await summary.waitFor({ timeout: 4000 });
  assert.equal(await summary.getAttribute('aria-expanded'), 'false');
  assert.equal(await turnCard.count(), 0);
  await page.screenshot({ path: join(artifact, 'history.png') });
  assert.deepEqual(errors, []);
  if (process.argv.includes('--turn-only')) {
    console.log(JSON.stringify({ stage: 'turn-diff', passed: true, artifact }));
    await browser.close();
    server.stop(true);
    process.exit(0);
  }
  await page.goto('about:blank');
  await page.goto(server.url.toString());
  await page.waitForFunction(() => !!window.fileDiffFixture);
  const pending = async (method: string, count = 1) =>
    page.waitForFunction(
      ({ method, count }) =>
        window.fileDiffFixture.snapshot().pending.filter((item) => item === method).length >= count,
      { method, count },
    );
  const release = async (method: string, fail = false) => {
    await pending(method);
    await page.evaluate(({ method, fail }) => window.fileDiffFixture.release(method, fail), {
      method,
      fail,
    });
  };
  const checkpoint = async (stage: string) => {
    await page.waitForTimeout(250);
    const snapshot = await page.evaluate(() => ({
      ...window.fileDiffFixture.snapshot(),
      readers: [...document.querySelectorAll('.file-diff')].map((reader) => ({
        scope: reader.getAttribute('data-scope'),
        layout: reader.getAttribute('data-layout'),
        rows: reader.querySelectorAll('.diff-output > *').length,
        folds: reader.querySelectorAll('.file-diff-fold').length,
      })),
      status: [...document.querySelectorAll('[role="status"],[role="alert"]')].map(
        (e) => e.textContent,
      ),
      detailsWidth: document.querySelector('#details')?.getBoundingClientRect().width,
      contentWidth: document.querySelector('#content-layout')?.getBoundingClientRect().width,
      draft: document.querySelector<HTMLTextAreaElement>('textarea.prompt-editor')?.value,
    }));
    assert.deepEqual(errors, []);
    const file = join(artifact, `${stage}.png`);
    await page.screenshot({ path: file });
    stages.push({ stage, snapshot, file });
    console.log(JSON.stringify({ stage, snapshot, file }));
    return snapshot;
  };
  const operation = page.locator('[data-operation-fixture]');
  const workspace = page.locator('.workspace-changes');
  const lineTotals = workspace.locator('.workspace-change-line-totals');
  const toolbar = workspace.locator('.workspace-changes-toolbar');
  const closeChanges = workspace.getByRole('button', { name: '关闭变更', exact: true });
  const searchButton = toolbar.getByRole('button', { name: '搜索变更文件', exact: true });
  const searchField = page.getByRole('combobox', { name: '搜索文件名或路径' });
  const searchResults = page.getByRole('listbox', { name: '变更文件搜索结果' });
  const searchOptions = searchResults.getByRole('option');
  const detail = workspace.locator('.workspace-change-editor');
  const fileHeading = detail.locator('[data-current] .workspace-change-file-heading');
  const list = detail.locator('.workspace-change-list');
  const sourceToggle = detail.getByRole('button', { name: 'src/example.ts', exact: true });
  const newToggle = detail.getByRole('button', { name: 'new.txt', exact: true });
  const expandFirst = async () => {
    assert.equal(await detail.locator('.workspace-change-toggle[aria-expanded="true"]').count(), 0);
    assert.ok(
      !(await page.evaluate(() => window.fileDiffFixture.snapshot())).pending.includes(
        'workspaceChanges.detail',
      ),
    );
    await sourceToggle.press('Enter');
    assert.equal(await sourceToggle.getAttribute('aria-expanded'), 'true');
  };
  const checkHeaderAlignment = async () => {
    const alignment = await workspace.evaluate((root) => {
      const file = root.querySelector('.workspace-change-file-heading strong')!;
      const fileBar = file.closest('.workspace-change-file-bar, .file-diff-toolbar')!;
      const filesButton = root.querySelector('.workspace-change-files .dock-section-toggle')!;
      const left = fileBar.getBoundingClientRect();
      const right = filesButton.getBoundingClientRect();
      return {
        stacked: !!root.querySelector('.workspace-changes-body[data-stacked]'),
        height: left.height,
        topDifference: Math.abs(left.top - right.top),
        leftFont: getComputedStyle(file).fontSize,
        rightFont: getComputedStyle(filesButton).fontSize,
      };
    });
    assert.equal(alignment.height, 32);
    if (!alignment.stacked) assert.ok(alignment.topDifference <= 1, JSON.stringify(alignment));
    assert.ok(Number.parseFloat(alignment.leftFont) >= Number.parseFloat(alignment.rightFont));
  };
  const source = workspace.getByRole('treeitem', { name: /^src\/example\.ts，/ });
  const newFile = workspace.getByRole('treeitem', { name: /^new\.txt，/ });
  const width = () =>
    page.locator('#details').evaluate((node) => node.getBoundingClientRect().width);
  const recheckOnFocus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const openChanges = async () => {
    await page.getByRole('button', { name: '变更', exact: true }).click();
    await pending('workspaceChanges.list');
  };
  await checkpoint('initial-lazy');
  assert.deepEqual((await page.evaluate(() => window.fileDiffFixture.snapshot())).events, []);
  const edited = operation.locator('.tool-edit-heading');
  assert.equal(await edited.locator('.tool-label').textContent(), '已编辑');
  await edited.getByRole('button', { name: 'src/example.ts', exact: true }).click();
  assert.ok(
    (await page.evaluate(() => window.fileDiffFixture.snapshot())).events.includes(
      'editor:src/example.ts',
    ),
  );
  assert.equal(await operation.locator('.file-diff').count(), 0);
  assert.equal(await edited.locator('[aria-expanded]').count(), 0);
  await page.getByText('查看本次交付的文件', { exact: true }).click();
  await release('fileChanges.detail');
  await page.getByText('ORIGINAL HISTORICAL SNAPSHOT', { exact: true }).waitFor();
  assert.equal(await operation.locator('.file-diff').count(), 0);
  await checkpoint('snapshot-separate');

  await page.setViewportSize({ width: 2560, height: 950 });
  for (const stage of ['changes-wide-window-open', 'changes-wide-window-reopen']) {
    const frames = await page
      .getByRole('button', { name: '变更', exact: true })
      .evaluate(async (button) => {
        const details = document.getElementById('details')!;
        const widths = [details.getBoundingClientRect().width];
        (button as HTMLButtonElement).click();
        for (let frame = 0; frame < 10; frame++) {
          await new Promise(requestAnimationFrame);
          widths.push(details.getBoundingClientRect().width);
        }
        return widths;
      });
    assert.ok(frames[0]! < 1 && frames.every((width) => width <= 961), JSON.stringify(frames));
    assert.ok(Math.abs(frames.at(-1)! - 960) < 1, JSON.stringify(frames));
    await release('workspaceChanges.list');
    await source.waitFor();
    const layout = await checkpoint(stage);
    assert.ok(Math.abs(layout.detailsWidth! - 960) < 1);
    await closeChanges.click();
    await workspace.waitFor({ state: 'hidden' });
  }
  await page.setViewportSize({ width: 1600, height: 950 });

  await openChanges();
  await release('workspaceChanges.list');
  assert.equal(
    await closeChanges.evaluate(
      (button) => button.previousElementSibling?.getBoundingClientRect().height,
    ),
    18,
  );
  await source.waitFor();
  assert.equal(await lineTotals.count(), 0);
  const rowCounts = sourceToggle.locator('.workspace-change-line-counts');
  assert.equal(
    await workspace.locator('.workspace-change-tree .workspace-change-line-counts').count(),
    0,
  );
  assert.equal(await list.locator('.workspace-change-toggle[aria-expanded="false"]').count(), 77);
  assert.equal(await list.getByText('选择文件查看差异').count(), 0);
  assert.deepEqual(await rowCounts.locator('[data-delta]').allTextContents(), [
    '+1836348',
    '−433759',
  ]);
  assert.equal(await source.getAttribute('aria-description'), '新增 1836348 行，删除 433759 行');
  assert.ok(
    await sourceToggle.evaluate((row) => {
      const label = row.querySelector('.workspace-change-file-heading')!.getBoundingClientRect();
      const counts = row.querySelector('.workspace-change-line-counts')!.getBoundingClientRect();
      return counts.left >= label.right && counts.right < row.getBoundingClientRect().right;
    }),
  );
  assert.equal(await workspace.getByRole('button', { name: '刷新变更', exact: true }).count(), 0);
  assert.equal(await workspace.getByText('范围说明', { exact: true }).count(), 0);
  assert.equal(await workspace.getByText(/不代表 Agent 的贡献/).count(), 0);
  const standardOpen = await checkpoint('changes-standard-window-open');
  const bar = sourceToggle.locator('..');
  assert.equal(await toolbar.getByRole('button', { name: 'Git 操作' }).count(), 0);
  await bar.locator('[aria-haspopup="menu"]').click();
  await page.getByRole('menuitem', { name: '复制相对路径', exact: true }).waitFor();
  assert.deepEqual(await page.getByRole('menuitem').allTextContents(), [
    '复制相对路径',
    '复制文件名',
  ]);
  await checkpoint('read-only-file-menu');
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  const testFileHover = async () => {
    const bounds = (await bar.boundingBox())!;
    const viewport = (await list.boundingBox())!;
    assert.ok(Math.abs(bounds.x - viewport.x) < 1);
    assert.ok(Math.abs(bounds.width - (await list.evaluate((element) => element.clientWidth))) < 1);
    await page.mouse.move(0, 0);
    const rest = await bar.evaluate((node) => getComputedStyle(node).backgroundColor);
    const hover = [];
    for (const target of [
      '.workspace-change-chevron',
      'strong',
      '.workspace-change-line-counts',
      '.workspace-change-locate',
      '[aria-haspopup="menu"]',
    ]) {
      const box = (await bar.locator(target).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await bar.evaluate((node) =>
        Promise.allSettled(
          node.getAnimations({ subtree: true }).map((animation) => animation.finished),
        ),
      );
      const [background, ...buttons] = await bar.evaluate((node) =>
        [node, ...node.querySelectorAll('button')].map(
          (element) => getComputedStyle(element).backgroundColor,
        ),
      );
      assert.ok(
        buttons.every((color) => color === 'rgba(0, 0, 0, 0)'),
        JSON.stringify({ target, buttons }),
      );
      assert.notEqual(background, rest);
      hover.push(background);
      assert.deepEqual(await bar.boundingBox(), bounds);
    }
    assert.equal(new Set(hover).size, 1);
    await page.mouse.move(0, 0);
    assert.equal(await bar.evaluate((node) => getComputedStyle(node).backgroundColor), rest);
  };
  await testFileHover();
  await sourceToggle.hover();
  await workspace.screenshot({ path: join(artifact, 'hover-files.png') });
  assert.ok(Math.abs(standardOpen.detailsWidth! / standardOpen.contentWidth! - 0.62) < 0.02);
  assert.equal(await detail.locator('.file-diff').count(), 0);
  const folder = workspace.getByRole('treeitem', { name: 'src/', exact: true });
  const tree = workspace.getByRole('tree');
  const lastFile = tree.getByRole('treeitem', { name: /^unknown\.kite-fixture，/ });
  assert.equal(await tree.locator('[data-change-id]').count(), 77);
  assert.equal(await workspace.getByRole('navigation', { name: '文件树分页' }).count(), 0);
  await folder.focus();
  await page.keyboard.press('End');
  assert.equal(await lastFile.evaluate((row) => row === document.activeElement), true);
  assert.ok((await tree.evaluate((element) => element.scrollTop)) > 0);
  await workspace.screenshot({ path: join(artifact, 'workspace-all-files-bottom.png') });
  await page.keyboard.press('Home');
  assert.equal(
    await tree
      .getByRole('treeitem')
      .first()
      .evaluate((row) => row === document.activeElement),
    true,
  );
  assert.ok(
    await tree.evaluate(
      (element) => element.scrollTop <= Number.parseFloat(getComputedStyle(element).paddingTop),
    ),
  );
  assert.equal((await page.evaluate(() => window.fileDiffFixture.snapshot())).pending.length, 0);
  const expectIcon = async (row: typeof folder, file: string) => {
    const icon = row.locator('[data-slot="file-tree-icon"]');
    assert.equal(await icon.getAttribute('aria-hidden'), 'true');
    await icon.evaluate(async (node, expected) => {
      const source = getComputedStyle(node).backgroundImage;
      const url = /^url\("(.*)"\)$/.exec(source)?.[1];
      if (!url || new URL(url).pathname !== `/file-tree-icons/${expected}`)
        throw new Error(`Expected ${expected}, received ${source}`);
      const image = new Image();
      image.src = url;
      await image.decode();
    }, file);
  };
  assert.equal(await workspace.getByRole('tree').getAttribute('data-slot'), 'file-tree');
  await expectIcon(folder, 'folder-src-open.svg');
  await expectIcon(
    workspace.getByRole('treeitem', { name: '.github/workflows/', exact: true }),
    'folder-gh-workflows-open.svg',
  );
  await folder.focus();
  await folder.press('Enter');
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  await expectIcon(folder, 'folder-src.svg');
  assert.equal(await source.count(), 0);
  await folder.press('Space');
  assert.equal(await folder.getAttribute('aria-expanded'), 'true');
  assert.equal(
    await folder.evaluate((trigger) => {
      const group = document.getElementById(trigger.getAttribute('aria-owns') ?? '');
      return group?.getAttribute('role') === 'group' && !!group.querySelector('[data-change-id]');
    }),
    true,
  );
  assert.equal(await source.getAttribute('data-slot'), 'button');
  for (const [rowName, file, status] of [
    [/^src\/example\.ts，/, 'typescript.svg', 'M, M'],
    [/^src\/components\/WorkspaceFileList\.tsx，/, 'react_ts.svg', 'A, M'],
    [/^src\/styles\/workspace\.css，/, 'css.svg', 'M'],
    [/^docs\/notes\/workspace-diff-behavior\.md，/, 'markdown.svg', 'M'],
    [/^new\.txt，未跟踪$/, 'document.svg', 'U'],
    [/^Dockerfile，/, 'docker.svg', 'M'],
    [/^bun\.lock，/, 'bun.svg', 'M'],
    [/^\.gitignore，/, 'git.svg', 'M'],
    [/^\.config\/graphqlrc\.json，/, 'graphql.svg', 'M'],
    [/^notes\/roadmap\.pdf，/, 'pdf.svg', 'M'],
    [/^src\/types\.d\.ts，/, 'typescript-def.svg', 'M'],
    [/^scripts\/release\.go，/, 'go.svg', 'M'],
    [/^src\/backend\.rs，/, 'rust.svg', 'M'],
    [/^photo\.png，/, 'image.svg', 'M'],
    [/^archive\.zip，/, 'zip.svg', 'M'],
    [/^unknown\.kite-fixture，/, 'file.svg', 'M'],
  ] as const) {
    const row = workspace.getByRole('treeitem', { name: rowName });
    await expectIcon(row, file);
    assert.equal(await row.locator('.workspace-change-tree-status').textContent(), status);
  }
  await source.click();
  await pending('workspaceChanges.detail');
  assert.equal(await fileHeading.locator('strong').textContent(), 'example.ts');
  assert.equal(await fileHeading.getAttribute('title'), 'src/example.ts');
  await expectIcon(fileHeading, 'typescript.svg');
  await checkHeaderAlignment();
  await checkpoint('workspace-detail-loading');
  await newFile.click();
  assert.equal(await list.locator('[aria-expanded="true"].workspace-change-toggle').count(), 2);
  assert.deepEqual((await page.evaluate(() => window.fileDiffFixture.snapshot())).pending, [
    'workspaceChanges.detail',
  ]);
  await sourceToggle.click();
  assert.equal(await sourceToggle.getAttribute('aria-expanded'), 'false');
  await newFile.click();
  assert.equal(await newToggle.getAttribute('aria-expanded'), 'true');
  await pending('workspaceChanges.detail', 2);
  await release('workspaceChanges.detail');
  assert.equal(await detail.locator('.file-diff').count(), 0);
  await release('workspaceChanges.detail');
  await detail.getByText('NEW FILE CONTENT', { exact: true }).waitFor();
  assert.equal(await fileHeading.locator('strong').textContent(), 'new.txt');
  await expectIcon(fileHeading, 'document.svg');
  assert.match((await newFile.getAttribute('aria-label'))!, /未跟踪/);
  assert.equal(await detail.locator('.file-diff').count(), 1);
  assert.equal(await detail.getByText(/CURRENT WORKSPACE ONLY/).count(), 0);
  await checkpoint('collapsed-file-late-result');
  const layoutOptions = toolbar.getByRole('group', { name: '差异布局' });
  const singleLayout = toolbar.getByRole('button', { name: '单栏', exact: true });
  const splitLayout = toolbar.getByRole('button', { name: '双栏', exact: true });
  assert.equal(await detail.getByRole('group', { name: '差异布局' }).count(), 0);
  assert.equal(await singleLayout.locator('svg').count(), 1);
  assert.equal(await singleLayout.textContent(), '');
  const outline = () =>
    layoutOptions.evaluate((group) => {
      const style = getComputedStyle(group);
      return [style.borderInlineEndWidth, style.borderInlineEndStyle, style.borderEndEndRadius];
    });
  const splitOutline = await outline();
  assert.equal(splitOutline[0], '1px');
  assert.equal(splitOutline[1], 'solid');
  assert.ok(Number.parseFloat(splitOutline[2]!) > 0);
  assert.equal(
    await splitLayout.evaluate((button) => getComputedStyle(button).borderLeftWidth),
    '0px',
  );
  await singleLayout.click();
  assert.deepEqual(await outline(), splitOutline);
  assert.equal(
    await singleLayout.evaluate((button) => getComputedStyle(button).borderRightWidth),
    '0px',
  );
  assert.equal(await singleLayout.getAttribute('aria-pressed'), 'true');
  assert.equal(await splitLayout.getAttribute('aria-pressed'), 'false');
  await source.click();
  await release('workspaceChanges.detail');
  await detail.locator('.file-diff[data-layout="unified"]').nth(1).waitFor();
  assert.equal(await detail.locator('.file-diff[data-layout="unified"]').count(), 2);
  await checkpoint('two-files-expanded');
  const edges = await bar.evaluate((element) => {
    const preview = element.nextElementSibling!;
    const top = (node: Element) => Number.parseFloat(getComputedStyle(node).borderTopWidth);
    return {
      borders: [element, ...element.querySelectorAll('button')].map((node) => [
        top(node),
        getComputedStyle(node).boxShadow,
      ]),
      seam: top(preview) + top(preview.querySelector('.file-diff')!),
    };
  });
  assert.ok(
    edges.borders.every(([edge, shadow]) => edge === 0 && shadow === 'none'),
    JSON.stringify(edges),
  );
  assert.equal(edges.seam, 1);
  await newToggle.press('Space');
  assert.equal(await newToggle.getAttribute('aria-expanded'), 'false');
  await source.click();
  await detail.locator('.file-diff[data-layout="unified"]').waitFor();
  assert.equal(await fileHeading.locator('strong').textContent(), 'example.ts');
  assert.equal(await fileHeading.getAttribute('title'), 'src/example.ts');
  assert.match((await source.getAttribute('aria-label'))!, /已暂存修改 · 未暂存修改/);
  assert.equal(await detail.locator('.file-diff-toolbar').count(), 0);
  assert.equal(await detail.locator('.diff-added').count(), 2);
  assert.equal(await detail.locator('.diff-removed').count(), 2);
  assert.equal(await rowCounts.textContent(), '+1836348−433759');
  assert.equal(await detail.locator('.file-diff-sides').count(), 0);
  assert.equal(await detail.locator('.file-diff-old-number').count(), 0);
  const unifiedChange = detail.locator('.file-diff-unified-row:has(.diff-removed)').first();
  assert.equal(await unifiedChange.locator('.file-diff-number').textContent(), '16');
  assert.equal(await source.getAttribute('aria-selected'), 'true');
  await source.evaluate((node) =>
    Promise.allSettled(node.getAnimations().map((animation) => animation.finished)),
  );
  assert.match(await source.evaluate((node) => getComputedStyle(node).boxShadow), /inset/);
  await source.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(
    await source.evaluate(
      (node) => node.matches(':focus-visible') && getComputedStyle(node).outlineStyle === 'solid',
    ),
    true,
  );
  assert.equal(await detail.locator('.file-diff-meta').count(), 0);
  assert.equal(await detail.locator('.file-diff-hunk-separator').count(), 1);
  const foldedRows = await detail.locator('.diff-output > *').count();
  assert.ok((await detail.locator('.file-diff-fold').count()) > 0);
  const beforeFold = (await page.evaluate(() => window.fileDiffFixture.snapshot())).events.length;
  const fold = detail.locator('.file-diff-fold').first();
  const beforeExpand = await fold.boundingBox();
  await fold.press('Enter');
  assert.equal(await fold.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await fold.boundingBox(), beforeExpand);
  assert.ok(await fold.evaluate((button) => button === document.activeElement));
  assert.ok((await detail.locator('.diff-output > *').count()) > foldedRows);
  assert.equal(
    (await page.evaluate(() => window.fileDiffFixture.snapshot())).events.length,
    beforeFold,
  );
  await checkpoint('retained-context-expanded');
  await detail.getByRole('button', { name: '收起 9 行', exact: true }).click();
  assert.equal(await fold.getAttribute('aria-expanded'), 'false');
  assert.equal(await detail.locator('.diff-output > *').count(), foldedRows);
  await splitLayout.click();
  assert.equal(await detail.locator('.file-diff-meta').count(), 0);
  assert.equal(await fileHeading.locator('strong').textContent(), 'example.ts');
  const splitGeometry = await detail
    .locator('.file-diff-split-row')
    .last()
    .evaluate((row) => {
      const viewport = row.closest('.tool-diff-viewport')!;
      const rightHeading = row
        .closest('.file-diff')!
        .querySelector('.file-diff-sides span + span')!;
      return {
        viewWidth: viewport.clientWidth,
        contentWidth: viewport.scrollWidth,
        cellHeight: row.lastElementChild!.getBoundingClientRect().height,
        dividerGap: Math.abs(
          rightHeading.getBoundingClientRect().left -
            row.lastElementChild!.getBoundingClientRect().left,
        ),
      };
    });
  assert.ok(
    splitGeometry.contentWidth <= splitGeometry.viewWidth + 1,
    JSON.stringify(splitGeometry),
  );
  assert.ok(splitGeometry.cellHeight > 44, JSON.stringify(splitGeometry));
  assert.ok(splitGeometry.dividerGap < 1, JSON.stringify(splitGeometry));
  assert.equal(await searchButton.getAttribute('data-slot'), 'button');
  assert.equal(await layoutOptions.getAttribute('data-slot'), 'button-group');
  assert.deepEqual(await detail.locator('.file-diff-sides span').allTextContents(), [
    'HEAD',
    '当前工作区',
  ]);
  const foldRow = detail.getByRole('button', { name: '展开 9 行', exact: true }).first();
  const arrowBounds = (await foldRow.locator('svg').boundingBox())!;
  const textBounds = (await foldRow.locator('span').boundingBox())!;
  assert.ok(textBounds.x - arrowBounds.x - arrowBounds.width >= 6);
  assert.ok(
    Math.abs(arrowBounds.y + arrowBounds.height / 2 - textBounds.y - textBounds.height / 2) < 1,
  );
  await checkpoint('workspace-split-context');
  await workspace.screenshot({ path: join(artifact, 'workspace-changes-preview.png') });

  const separator = await page.locator('#details-resize').boundingBox();
  assert.ok(separator);
  await page.mouse.move(separator.x + separator.width / 2, separator.y + separator.height / 2);
  await page.mouse.down();
  await page.mouse.move(separator.x + 150, separator.y + separator.height / 2, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const resized = await width();
  assert.ok(Math.abs(resized - standardOpen.detailsWidth!) > 80);
  await recheckOnFocus();
  await release('workspaceChanges.list');
  await release('workspaceChanges.detail');
  await detail.locator('.file-diff[data-layout="split"]').waitFor();
  assert.ok(Math.abs((await width()) - resized) < 2);
  await checkpoint('refresh-keeps-user-width');
  assert.equal(await searchField.count(), 0);
  await searchButton.press('Enter');
  await searchField.waitFor();
  assert.ok(await searchField.evaluate((input) => input === document.activeElement));
  assert.ok((await searchOptions.count()) > 50);
  assert.ok(await searchResults.evaluate((list) => list.scrollHeight > list.clientHeight));
  assert.equal(await searchOptions.first().getAttribute('aria-selected'), 'true');
  const nextActive = await searchOptions.nth(1).getAttribute('id');
  await searchField.press('ArrowDown');
  await page.waitForFunction(
    (id) =>
      document
        .querySelector('.workspace-change-search input')
        ?.getAttribute('aria-activedescendant') === id,
    nextActive,
  );
  const eventsBeforeSearch = await page.evaluate(() => window.fileDiffFixture.snapshot().events);
  await searchField.fill('new.txt');
  assert.equal(await searchOptions.count(), 1);
  assert.equal(await source.getAttribute('aria-selected'), 'true');
  assert.equal(await newFile.count(), 1);
  assert.equal(await detail.locator('.file-diff').count(), 1);
  assert.deepEqual(
    await page.evaluate(() => window.fileDiffFixture.snapshot().events),
    eventsBeforeSearch,
  );
  await searchField.press('Escape');
  await searchField.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === '搜索变更文件',
  );
  assert.equal(await source.getAttribute('aria-selected'), 'true');
  await searchButton.click();
  assert.equal(await searchField.inputValue(), '');
  await searchField.fill('new.txt');
  await searchOptions.getByText('new.txt', { exact: true }).click();
  await searchField.waitFor({ state: 'hidden' });
  await release('workspaceChanges.detail');
  await detail.getByText('NEW FILE CONTENT', { exact: true }).waitFor();
  assert.equal(await newFile.getAttribute('aria-selected'), 'true');
  await detail.getByRole('button', { name: 'Dockerfile', exact: true }).click();
  await pending('workspaceChanges.detail');
  await closeChanges.click();
  await release('workspaceChanges.detail');
  await workspace.waitFor({ state: 'detached' });
  await checkpoint('close-late-response');
  await page.getByRole('button', { name: '变更', exact: true }).click();
  await release('workspaceChanges.list');
  await source.waitFor();
  await page.waitForFunction(
    (previousWidth) =>
      Math.abs(
        (document.querySelector('#details')?.getBoundingClientRect().width ?? 0) - previousWidth,
      ) < 2,
    resized,
  );
  assert.ok(Math.abs((await width()) - resized) < 2);
  await checkpoint('reopen-keeps-user-width');

  await recheckOnFocus();
  await pending('workspaceChanges.list');
  await page.evaluate(() => window.fileDiffFixture.switchSession());
  await openChanges();
  await pending('workspaceChanges.list', 2);
  await release('workspaceChanges.list');
  assert.equal(await workspace.getByRole('treeitem').count(), 0);
  await checkpoint('session-switch-old-response');
  await release('workspaceChanges.list');
  await source.click();
  await release('workspaceChanges.detail');
  await detail.locator('.file-diff').waitFor();
  await checkpoint('workspace-current');
  await recheckOnFocus();
  await release('workspaceChanges.list', true);
  await workspace.getByRole('alert').waitFor();
  await checkpoint('workspace-failed');
  await closeChanges.click();
  await workspace.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '变更', exact: true }).click();
  await release('workspaceChanges.list');
  await source.waitFor();
  if (
    (await page.evaluate(() => window.fileDiffFixture.snapshot())).pending.includes(
      'workspaceChanges.detail',
    )
  )
    await release('workspaceChanges.detail');
  await checkpoint('workspace-recovered');
  // A manually sized dock hides when the window cannot fit it. Size it first.
  async function resizeDock(target: number) {
    const split = (await page.locator('#details-resize').boundingBox())!;
    const x = split.x + split.width / 2;
    const y = split.y + split.height / 2;
    const delta = (await width()) - target;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 12 });
    await page.mouse.up();
    assert.ok(Math.abs((await width()) - target) < 3);
  }
  await resizeDock(340);
  await page.setViewportSize({ width: 1100, height: 800 });
  await workspace.locator('.workspace-changes-body[data-stacked]').waitFor();
  await workspace.screenshot({ path: join(artifact, 'stacked-files.png') });
  await testFileHover();
  await folder.click();
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  await bar.locator('.workspace-change-locate').click();
  await source.waitFor();
  assert.equal(await source.evaluate((node) => node === document.activeElement), true);
  assert.equal(await sourceToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await source.getAttribute('aria-selected'), 'true');
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => document.body.setAttribute('data-fixture-copy', value),
      },
    }),
  );
  for (const [action, value] of [
    ['复制相对路径', 'src/example.ts'],
    ['复制文件名', 'example.ts'],
  ] as const) {
    await bar.locator('[aria-haspopup="menu"]').click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
    await page.waitForFunction(
      (text) => document.body.getAttribute('data-fixture-copy') === text,
      value,
    );
    assert.equal(await sourceToggle.getAttribute('aria-expanded'), 'false');
  }
  await checkpoint('narrow-workspace');
  const lastToggle = list.locator('.workspace-change-toggle').last();
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await lastToggle.click();
  await pending('workspaceChanges.detail');
  await release('workspaceChanges.detail');
  await list.locator('.file-diff').waitFor();
  await checkpoint('bottom-row-expanded');
  assert.ok(
    await list.evaluate(
      (el) =>
        el.getBoundingClientRect().bottom -
          el.querySelector('.workspace-change-preview')!.getBoundingClientRect().top >
        100,
    ),
  );
  await lastToggle.click();
  await source.click();
  await release('workspaceChanges.detail');
  await list.locator('.file-diff').waitFor();
  await newFile.click();
  await release('workspaceChanges.detail');
  await detail.getByText('NEW FILE CONTENT', { exact: true }).waitFor();
  await checkpoint('narrow-adjacent-files');
  assert.ok(
    await newToggle.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const prior = button
        .closest('li')!
        .previousElementSibling!.querySelector('.tool-diff-viewport')!;
      return (
        prior.getBoundingClientRect().bottom <= box.top &&
        button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      );
    }),
  );
  await newToggle.click();
  await sourceToggle.click();
  await list.evaluate((el) => (el.scrollTop = 0));
  await searchButton.click();
  await searchField.fill('missing');
  await page.getByText('没有匹配的变更文件', { exact: true }).waitFor();
  assert.equal(await searchOptions.count(), 0);
  await searchField.press('Enter');
  assert.equal(await searchField.count(), 1);
  await checkpoint('narrow-file-search');
  await searchField.fill('new.txt');
  await searchField.press('Enter');
  await searchField.waitFor({ state: 'hidden' });
  await detail.getByText('NEW FILE CONTENT', { exact: true }).waitFor();
  await newToggle.click();
  await source.click();
  if (
    (await page.evaluate(() => window.fileDiffFixture.snapshot())).pending.includes(
      'workspaceChanges.detail',
    )
  )
    await release('workspaceChanges.detail');
  await detail.locator('.file-diff').waitFor();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    document.documentElement.style.colorScheme = 'light';
    document.querySelector('.kite-client')?.classList.remove('dark');
    document.querySelector('.kite-client')?.setAttribute('data-theme', 'light');
  });
  await expectIcon(workspace.getByRole('treeitem', { name: /^bun\.lock，/ }), 'bun_light.svg');
  await checkpoint('light-workspace');
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.colorScheme = 'dark';
    document.querySelector('.kite-client')?.classList.add('dark');
    document.querySelector('.kite-client')?.setAttribute('data-theme', 'dark');
  });
  const history = workspace.getByRole('region', { name: '提交历史', exact: true });
  const menu = workspace.getByRole('button', { name: /^变更范围：/ });
  await workspace.getByRole('heading', { name: '变更', exact: true }).waitFor();
  assert.equal(await menu.textContent(), '未提交变更');
  const arrowOffset = await menu.evaluate((button) => {
    const center = ({ top, height }: DOMRect) => top + height / 2;
    return Math.abs(
      center(button.querySelector('.pill-select-label')!.getBoundingClientRect()) -
        center(button.querySelector('svg')!.getBoundingClientRect()),
    );
  });
  assert.ok(arrowOffset <= 0.5, `Range selector chevron offset: ${arrowOffset}px`);
  await page.setViewportSize({ width: 1780, height: 900 });
  await resizeDock(860);
  await workspace.locator('.workspace-changes-body:not([data-stacked])').waitFor();
  await workspace.evaluate((root) => {
    const editor = root.querySelector('.workspace-change-editor')!.getBoundingClientRect();
    const files = root.querySelector('.workspace-change-files')!.getBoundingClientRect();
    const commits = root.querySelector('.workspace-change-history')!.getBoundingClientRect();
    if (!(editor.right <= files.left && files.bottom <= commits.top && files.left === commits.left))
      throw Error('Expected diff on the left and two stacked navigation regions on the right');
  });
  const searchButtonBox = (await searchButton.boundingBox())!;
  const splitLayoutBox = (await splitLayout.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  assert.ok(menuBox.x < splitLayoutBox.x && splitLayoutBox.x < searchButtonBox.x);
  assert.ok(Math.abs(searchButtonBox.y - splitLayoutBox.y) <= 1);
  await searchButton.click();
  await checkpoint('wide-file-search');
  await searchField.press('Escape');
  await searchField.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === '搜索变更文件',
  );
  await menu.press('Enter');
  const worktreeOption = page.getByRole('menuitemradio', { name: '未提交变更', exact: true });
  const allChangesOption = page.getByRole('menuitemradio', { name: /^全部变更/ });
  const compareBaseOption = page.getByRole('menuitem', { name: /^比较基准/ });
  assert.equal(await worktreeOption.getAttribute('aria-checked'), 'true');
  assert.equal(await allChangesOption.getAttribute('aria-checked'), 'false');
  const allChangesHint = allChangesOption.getByText('相对 main', { exact: true });
  assert.equal(await allChangesHint.isVisible(), true);
  assert.equal(await compareBaseOption.getByText('main', { exact: true }).isVisible(), true);
  assert.equal(await page.getByRole('menuitem', { name: '提交历史', exact: true }).count(), 0);
  const selectionMark = (await worktreeOption.locator('svg').boundingBox())!;
  const branchArrow = (await compareBaseOption.locator('svg').boundingBox())!;
  const uncheckedHint = (await allChangesHint.boundingBox())!;
  assert.ok(
    Math.abs(uncheckedHint.x + uncheckedHint.width - branchArrow.x - branchArrow.width) <= 0.5,
  );
  assert.ok(
    Math.abs(selectionMark.x + selectionMark.width / 2 - branchArrow.x - branchArrow.width / 2) <=
      0.5,
  );
  await checkpoint('comparison-menu-standard');
  await compareBaseOption.press('ArrowRight');
  const mainOption = page.getByRole('menuitemradio', { name: 'main', exact: true });
  assert.equal(await mainOption.getAttribute('aria-checked'), 'true');
  const branchMenu = page.locator('.workspace-change-submenu');
  const branchViewport = branchMenu.locator('[data-slot="selection-menu-viewport"]');
  await branchViewport.waitFor();
  const menuBounds = (await branchMenu.boundingBox())!;
  const viewportBounds = (await branchViewport.boundingBox())!;
  assert.equal(await branchMenu.evaluate((node) => getComputedStyle(node).overflowY), 'hidden');
  assert.ok(viewportBounds.y > menuBounds.y);
  assert.ok(viewportBounds.y + viewportBounds.height < menuBounds.y + menuBounds.height);
  assert.ok(viewportBounds.x + viewportBounds.width < menuBounds.x + menuBounds.width);
  assert.ok(await branchViewport.evaluate((node) => node.scrollHeight > node.clientHeight));
  await branchViewport.hover();
  await page.mouse.wheel(0, 200);
  await page.waitForFunction(
    () =>
      (document.querySelector('.workspace-change-submenu [data-slot="selection-menu-viewport"]')
        ?.scrollTop ?? 0) > 0,
  );
  await mainOption.press('End');
  await page.waitForFunction(() => document.activeElement?.textContent === 'origin/feature-40');
  assert.ok(await branchViewport.evaluate((node) => node.scrollTop > 0));
  await checkpoint('branch-menu-scroll');
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.activeElement?.textContent === 'main');
  assert.equal(await branchViewport.evaluate((node) => node.scrollTop), 0);
  await mainOption.press('ArrowLeft');
  await allChangesOption.press('Enter');
  await detail.getByRole('status', { name: '正在读取比较结果' }).waitFor();
  assert.equal(await detail.locator('.file-diff').count(), 0);
  assert.equal(await lineTotals.count(), 0);
  await release('workspaceChanges.list');
  await expandFirst();
  await release('workspaceChanges.detail');
  await detail.getByText('BRANCH COMPARISON', { exact: true }).waitFor();
  assert.equal(await rowCounts.textContent(), '+42−13');
  assert.deepEqual(await detail.locator('.file-diff-sides span').allTextContents(), [
    '基准版本',
    '当前工作区',
  ]);
  assert.equal(
    await detail.locator('.file-diff-sides span').first().getAttribute('title'),
    '共同基点',
  );
  await checkpoint('branch-review');
  await menu.press('Enter');
  assert.equal(await allChangesOption.getAttribute('aria-checked'), 'true');
  const checkedHint = (await allChangesHint.boundingBox())!;
  const allChangesMark = (await allChangesOption.locator('svg').boundingBox())!;
  assert.ok(checkedHint.x + checkedHint.width < allChangesMark.x);
  await checkpoint('comparison-menu-selected');
  await compareBaseOption.press('ArrowRight');
  assert.equal(await mainOption.getAttribute('aria-checked'), 'true');
  const alternateBase = page.getByRole('menuitemradio', { name: 'origin/feature-40', exact: true });
  await alternateBase.click();
  await release('workspaceChanges.list');
  await expandFirst();
  await release('workspaceChanges.detail');
  await detail.getByText('BRANCH COMPARISON', { exact: true }).waitFor();
  await menu.press('Enter');
  assert.equal(
    await compareBaseOption.getByText('origin/feature-40', { exact: true }).isVisible(),
    true,
  );
  await worktreeOption.click();
  await release('workspaceChanges.list');
  await menu.press('Enter');
  assert.equal(
    await allChangesOption.getByText('相对 origin/feature-40', { exact: true }).isVisible(),
    true,
  );
  await allChangesOption.click();
  await release('workspaceChanges.list');
  await expandFirst();
  await release('workspaceChanges.detail');
  await detail.getByText('BRANCH COMPARISON', { exact: true }).waitFor();

  const older = history.getByRole('button', { name: /^Add workspace reader，提交/ });
  await older.click();
  await pending('workspaceChanges.list');
  await history.getByRole('button', { name: /^Refine workspace review，提交/ }).click();
  await pending('workspaceChanges.list', 2);
  await release('workspaceChanges.list');
  assert.equal(await detail.locator('.file-diff').count(), 0);
  assert.equal(await lineTotals.count(), 0);
  await release('workspaceChanges.list');
  await expandFirst();
  await release('workspaceChanges.detail');
  await detail.getByText('SELECTED COMMIT', { exact: true }).waitFor();
  assert.equal(await rowCounts.textContent(), '+1−1');
  assert.deepEqual(await detail.locator('.file-diff-sides span').allTextContents(), [
    '提交前',
    '所选提交',
  ]);
  assert.equal(await older.getAttribute('aria-pressed'), 'false');
  assert.equal(
    await history
      .getByRole('button', { name: /^Refine workspace review，提交/ })
      .getAttribute('aria-pressed'),
    'true',
  );
  const historyScroll = history.locator('.workspace-change-history-scroll');
  assert.equal(await history.getByRole('button', { name: '显示更早提交' }).count(), 0);
  assert.ok((await history.getByRole('listitem').count()) < 30);
  await historyScroll.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await release('workspaceChanges.list');
  await historyScroll.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await history.getByRole('button', { name: /^Initial commit，提交/ }).waitFor();
  await release('workspaceChanges.detail');
  await historyScroll.evaluate((element) => {
    element.scrollTop = 0;
  });
  await checkpoint('commit-review');

  await menu.click();
  assert.equal(await worktreeOption.getAttribute('aria-checked'), 'false');
  await worktreeOption.click();
  await release('workspaceChanges.list');
  await source.click();
  await release('workspaceChanges.detail');
  await detail.getByText(/CURRENT WORKSPACE ONLY/).waitFor();
  const files = workspace.getByRole('region', { name: '变更文件导航' });
  const filesToggle = files.getByRole('button', { name: '变更文件', exact: true });
  const historyToggle = history.getByRole('button', { name: '提交历史', exact: true });
  const fileCount = filesToggle.locator('.dock-section-count');
  const commitCount = historyToggle.locator('.dock-section-count');
  const fileTree = files.getByRole('tree', { name: '变更文件', exact: true });
  const commitList = history.getByRole('list');
  const waitForNavigationMotion = () =>
    workspace
      .locator('.workspace-changes-body[data-navigation-animating]')
      .waitFor({ state: 'detached' });
  assert.ok(
    await fileTree.evaluate(
      (tree) =>
        tree.classList.contains('scroll-fade-y') && getComputedStyle(tree).maskImage !== 'none',
    ),
  );
  assert.ok(
    await commitList.evaluate(
      (list) =>
        list.parentElement?.classList.contains('scroll-fade-y') &&
        getComputedStyle(list.parentElement).maskImage !== 'none',
    ),
  );
  const navigatorSplit = workspace.getByRole('separator', {
    name: '调整文件列表和提交历史的高度',
  });
  const wideSplit = workspace.getByRole('separator', { name: '调整差异区和导航区的宽度' });
  const narrowSplit = workspace.getByRole('separator', { name: '调整差异区和导航区的高度' });
  const eventsBeforeResize = await page.evaluate(() => window.fileDiffFixture.snapshot().events);
  const size = async (pane: Locator, axis: 'width' | 'height') => (await pane.boundingBox())![axis];
  const dragSplit = async (
    handle: Locator,
    pane: Locator,
    axis: 'width' | 'height',
    delta: number,
  ) => {
    const start = await size(pane, axis);
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (axis === 'width' ? delta : 0), y + (axis === 'height' ? delta : 0), {
      steps: 8,
    });
    assert.equal(await handle.getAttribute('data-separator'), 'active');
    const during = await size(pane, axis);
    assert.ok((during - start) * Math.sign(delta) > 10, `Expected ${axis} to change during drag`);
    await page.mouse.up();
    assert.notEqual(await handle.getAttribute('data-separator'), 'active');
    assert.ok(Math.abs((await size(pane, axis)) - during) <= 1);
  };
  await wideSplit.waitFor();
  assert.equal(await wideSplit.getAttribute('aria-orientation'), 'vertical');
  await dragSplit(wideSplit, detail, 'width', -64);
  const newWidth = await size(detail, 'width');
  await wideSplit.press('ArrowRight');
  assert.ok((await size(detail, 'width')) > newWidth);
  const wideRatio = Number(await wideSplit.getAttribute('aria-valuenow'));
  await dragSplit(navigatorSplit, files, 'height', 54);
  await checkpoint('wide-review-resize');
  const wideFilesHeight = await size(files, 'height');
  const sectionMotion = page.evaluate(async () => {
    const section = document.querySelector('.workspace-change-history')!;
    const startHeight = section.getBoundingClientRect().height;
    return new Promise((resolve) => {
      const deadline = performance.now() + 3000;
      const sample = () => {
        const height = section.getBoundingClientRect().height;
        if (height < startHeight - 1 && height > 37) resolve(true);
        else if (performance.now() >= deadline) resolve(false);
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
  });
  await commitCount.click();
  assert.ok(await sectionMotion);
  await waitForNavigationMotion();
  assert.equal(await historyToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await commitList.isVisible(), false);
  assert.equal(await navigatorSplit.getAttribute('aria-disabled'), 'true');
  assert.ok((await size(files, 'height')) > wideFilesHeight);
  await historyToggle.press('Enter');
  await waitForNavigationMotion();
  assert.equal(await historyToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await commitList.isVisible(), true);
  assert.ok(Math.abs((await size(files, 'height')) - wideFilesHeight) <= 1);

  const retainedDiff = (await detail.locator('.file-diff').elementHandle())!;
  const retainedFile = (await source.elementHandle())!;
  const retainedHistory = (await history.elementHandle())!;
  await resizeDock(340);
  await page.setViewportSize({ width: 960, height: 760 });
  await narrowSplit.waitFor();
  assert.equal(await narrowSplit.getAttribute('aria-orientation'), 'horizontal');
  await checkHeaderAlignment();
  await fileHeading.locator('strong').hover();
  const narrowHeader = await fileHeading.evaluate((heading) => {
    const label = heading.querySelector('strong')!;
    const toolbar = heading.closest('.workspace-change-file-bar')!;
    const locate = toolbar.querySelector('.workspace-change-locate')!;
    const centerY = (element: Element) => {
      const { y, height } = element.getBoundingClientRect();
      return y + height / 2;
    };
    return {
      text: label.textContent,
      hoverPath: heading.matches(':hover') ? heading.getAttribute('title') : null,
      whiteSpace: getComputedStyle(label).whiteSpace,
      overflow: getComputedStyle(label).textOverflow,
      locateOffset: Math.abs(centerY(heading) - centerY(locate)),
    };
  });
  assert.equal(narrowHeader.text, 'example.ts');
  assert.equal(narrowHeader.hoverPath, 'src/example.ts');
  assert.equal(narrowHeader.whiteSpace, 'nowrap');
  assert.equal(narrowHeader.overflow, 'ellipsis');
  assert.ok(narrowHeader.locateOffset <= 1);
  const locateButton = detail.getByRole('button', { name: '在目录树中定位 src/example.ts' });
  assert.equal(await locateButton.getAttribute('data-size'), 'icon-xs');
  assert.equal(await locateButton.locator('svg').getAttribute('aria-hidden'), 'true');
  await locateButton.hover();
  assert.ok(
    await locateButton.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const icon = button.querySelector('svg')!.getBoundingClientRect();
      return (
        Math.abs(box.x + box.width / 2 - icon.x - icon.width / 2) <= 1 &&
        Math.abs(box.y + box.height / 2 - icon.y - icon.height / 2) <= 1
      );
    }),
  );
  await workspace.evaluate((root) => {
    const editor = root.querySelector('.workspace-change-editor')!.getBoundingClientRect();
    const files = root.querySelector('.workspace-change-files')!.getBoundingClientRect();
    const commits = root.querySelector('.workspace-change-history')!.getBoundingClientRect();
    if (!(editor.bottom <= files.top && files.bottom <= commits.top))
      throw Error('Expected the narrow diff, files, and history to stack vertically');
  });
  await checkpoint('narrow-review');
  await dragSplit(narrowSplit, detail, 'height', -60);
  const newHeight = await size(detail, 'height');
  await narrowSplit.press('ArrowDown');
  assert.ok((await size(detail, 'height')) > newHeight);
  const narrowRatio = Number(await narrowSplit.getAttribute('aria-valuenow'));
  const historyHeight = await size(history, 'height');
  await dragSplit(navigatorSplit, files, 'height', -42);
  assert.ok((await size(history, 'height')) > historyHeight);
  await navigatorSplit.press('Home');
  assert.ok((await size(files, 'height')) >= 95);
  await navigatorSplit.press('End');
  assert.ok((await size(history, 'height')) >= 79);
  await navigatorSplit.press('ArrowUp');
  await checkpoint('narrow-review-resize');
  const narrowFilesHeight = await size(files, 'height');
  const narrowHistoryHeight = await size(history, 'height');
  const narrowDiffHeight = await size(detail, 'height');
  const fileScroll = await fileTree.evaluate((tree) => {
    tree.scrollTop = 120;
    return tree.scrollTop;
  });
  assert.ok(fileScroll > 0);
  for (const [toggle, count, section] of [
    [filesToggle, fileCount, files],
    [historyToggle, commitCount, history],
  ] as const) {
    const headerBounds = (await toggle.boundingBox())!;
    const sectionBounds = (await section.boundingBox())!;
    assert.ok(Math.abs(headerBounds.x - sectionBounds.x) <= 1);
    assert.ok(Math.abs(headerBounds.width - sectionBounds.width) <= 1);
    await count.hover();
    assert.ok(await toggle.evaluate((button) => button.matches(':hover')));
    assert.equal(
      await toggle.evaluate((button) => getComputedStyle(button).backgroundColor),
      'rgba(0, 0, 0, 0)',
    );
  }
  await fileCount.hover();
  await page.mouse.down();
  const pressedSection = await filesToggle.evaluate(async (button) => {
    button.getBoundingClientRect();
    await Promise.allSettled(button.getAnimations().map((animation) => animation.finished));
    return {
      active: button.matches(':active'),
      background: getComputedStyle(button).backgroundColor,
    };
  });
  await page.mouse.up();
  assert.deepEqual(pressedSection, { active: true, background: 'rgba(0, 0, 0, 0)' });
  await waitForNavigationMotion();
  assert.equal(await filesToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await fileTree.isVisible(), false);
  assert.equal(await lineTotals.isVisible(), false);
  assert.equal(await navigatorSplit.getAttribute('aria-disabled'), 'true');
  assert.ok((await size(history, 'height')) > narrowHistoryHeight);
  await historyToggle.press('Space');
  await waitForNavigationMotion();
  assert.equal(await historyToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await commitList.isVisible(), false);
  assert.equal(await files.getByText(/\d+ 个文件/).isVisible(), true);
  assert.equal(await commitCount.isVisible(), true);
  assert.equal(await size(files, 'height'), await size(history, 'height'));
  assert.equal(await narrowSplit.getAttribute('aria-disabled'), 'true');
  assert.ok((await size(detail, 'height')) > narrowDiffHeight);
  const focusedSection = await historyToggle.evaluate((button) => {
    const style = getComputedStyle(button);
    return {
      focused: button.matches(':focus-visible'),
      background: style.backgroundColor,
      outlineOffset: style.outlineOffset,
    };
  });
  assert.deepEqual(focusedSection, {
    focused: true,
    background: 'rgba(0, 0, 0, 0)',
    outlineOffset: '-2px',
  });
  await checkpoint('narrow-review-collapsed-sections');
  await filesToggle.press('Space');
  await waitForNavigationMotion();
  assert.equal(await filesToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await fileTree.isVisible(), true);
  assert.deepEqual(await rowCounts.locator('[data-delta]').allTextContents(), [
    '+1836348',
    '−433759',
  ]);
  await historyToggle.press('Enter');
  await waitForNavigationMotion();
  assert.equal(await historyToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await navigatorSplit.getAttribute('aria-disabled'), null);
  assert.equal(await narrowSplit.getAttribute('aria-disabled'), null);
  assert.ok(Math.abs((await size(detail, 'height')) - narrowDiffHeight) <= 1);
  assert.ok(Math.abs((await size(files, 'height')) - narrowFilesHeight) <= 1);
  assert.ok(Math.abs((await size(history, 'height')) - narrowHistoryHeight) <= 1);
  assert.equal(await fileTree.evaluate((tree) => tree.scrollTop), fileScroll);

  await navigatorSplit.focus();
  await page.setViewportSize({ width: 1780, height: 900 });
  assert.ok(await navigatorSplit.evaluate((node) => node === document.activeElement));
  await resizeDock(860);
  await wideSplit.waitFor();
  assert.ok(
    Math.abs(Number(await wideSplit.getAttribute('aria-valuenow')) - wideRatio) <= 2,
    'Expected the wide split to recover its adjusted ratio',
  );
  await resizeDock(340);
  await navigatorSplit.focus();
  await page.setViewportSize({ width: 960, height: 760 });
  await narrowSplit.waitFor();
  assert.ok(await navigatorSplit.evaluate((node) => node === document.activeElement));
  assert.ok(
    Math.abs(Number(await narrowSplit.getAttribute('aria-valuenow')) - narrowRatio) <= 2,
    'Expected the narrow split to recover its adjusted ratio',
  );
  for (const pane of [retainedDiff, retainedFile, retainedHistory]) {
    assert.equal(await pane.evaluate((node) => node.isConnected), true);
  }
  assert.equal(await source.getAttribute('aria-selected'), 'true');
  const restored = await checkpoint('restored-review-splits');
  assert.deepEqual(restored.events, eventsBeforeResize);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(
    await historyToggle.evaluate((button) =>
      Number.parseFloat(getComputedStyle(button).getPropertyValue('--sidebar-motion-duration')),
    ),
    0,
  );
  await historyToggle.press('Enter');
  await waitForNavigationMotion();
  assert.equal(await historyToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await commitList.isVisible(), false);
  await historyToggle.press('Enter');
  await waitForNavigationMotion();
  assert.equal(await commitList.isVisible(), true);
  assert.equal(await page.locator('textarea.prompt-editor').inputValue(), 'Unsent original draft');
  await page.setViewportSize({ width: 2700, height: 950 });
  await resizeDock(860);
  await page.evaluate(() => window.fileDiffFixture.enableSummary());
  await release('workspaceChanges.list');
  await page.getByRole('button', { name: '关闭会话摘要', exact: true }).waitFor();
  const changeRow = page.locator('button.summary-change-row');
  const summaryTotals = changeRow.locator('.summary-change-line-counts');
  await summaryTotals.waitFor();
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), [
    '+1836349',
    '−433759',
  ]);
  assert.equal(await changeRow.getByText('77 个变更文件', { exact: true }).isVisible(), true);
  assert.equal(await workspace.isVisible(), true);
  assert.equal(await lineTotals.count(), 0);
  const summaryBounds = await page.locator('.environment-information').boundingBox();
  const changesBounds = await workspace.boundingBox();
  assert.ok(
    summaryBounds && changesBounds && summaryBounds.x + summaryBounds.width <= changesBounds.x + 1,
  );
  await checkpoint('summary-with-worktree-line-totals');

  await menu.click();
  await allChangesOption.click();
  await pending('workspaceChanges.list');
  await changeRow.getByText('— 个变更文件', { exact: true }).waitFor();
  assert.equal(await summaryTotals.count(), 0);
  assert.equal(await changeRow.locator('..').getAttribute('aria-busy'), 'true');
  await checkpoint('summary-awaiting-new-comparison');
  await release('workspaceChanges.list');
  await changeRow.getByText('1 个变更文件', { exact: true }).waitFor();
  assert.equal(await fileCount.textContent(), '1 个文件');
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), ['+42', '−13']);
  await expandFirst();
  await release('workspaceChanges.detail');
  await detail.getByText('BRANCH COMPARISON', { exact: true }).waitFor();
  await checkpoint('summary-matches-branch');

  await history.getByRole('button', { name: /^Refine workspace review，提交/ }).click();
  await release('workspaceChanges.list');
  await summaryTotals.getByText('+1', { exact: true }).waitFor();
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), ['+1', '−1']);
  await expandFirst();
  await release('workspaceChanges.detail');
  await detail.getByText('SELECTED COMMIT', { exact: true }).waitFor();
  await closeChanges.click();
  await workspace.waitFor({ state: 'hidden' });
  assert.equal(await changeRow.getByText('1 个变更文件', { exact: true }).isVisible(), true);
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), ['+1', '−1']);
  await checkpoint('summary-retains-commit-after-close');

  await changeRow.click();
  await pending('workspaceChanges.list');
  await menu.getByText('提交 11111111', { exact: true }).waitFor();
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), ['+1', '−1']);
  await release('workspaceChanges.list');
  assert.equal(await sourceToggle.getAttribute('aria-expanded'), 'true');
  await release('workspaceChanges.detail');
  await detail.getByText('SELECTED COMMIT', { exact: true }).waitFor();
  await menu.click();
  await compareBaseOption.press('ArrowRight');
  await page.getByRole('menuitemradio', { name: 'origin/feature-39', exact: true }).click();
  await release('workspaceChanges.list');
  await pending('workspaceChanges.lineStats');
  await changeRow.getByText('6274 个变更文件', { exact: true }).waitFor();
  assert.equal(await fileCount.textContent(), '6274 个文件');
  assert.equal(await summaryTotals.count(), 0);
  assert.equal(await rowCounts.count(), 0);
  await expandFirst();
  await release('workspaceChanges.detail');
  await detail.getByText('BRANCH COMPARISON', { exact: true }).waitFor();
  await checkpoint('summary-file-count-before-line-counts');
  await release('workspaceChanges.lineStats');
  await rowCounts.waitFor();
  assert.equal(await rowCounts.textContent(), '+42−13');
  await summaryTotals.waitFor();
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), [
    '+1234567',
    '−98765',
  ]);
  assert.equal(await fileCount.textContent(), '6274 个文件');
  assert.equal(await tree.getAttribute('data-virtual'), 'true');
  const mountedFileCount = () => tree.locator('[data-change-id]').count();
  const expectTreeFocus = (id: string) =>
    page.waitForFunction(
      (target) => document.activeElement?.getAttribute('data-tree-id') === target,
      id,
    );
  assert.ok((await mountedFileCount()) < 80);
  await source.focus();
  await page.keyboard.press('Home');
  await expectTreeFocus('directory:large/');
  const largeFolder = tree.getByRole('treeitem', { name: 'large/', exact: true });
  await page.keyboard.press('ArrowLeft');
  assert.equal(await largeFolder.getAttribute('aria-expanded'), 'false');
  assert.equal(await tree.getByRole('treeitem', { name: /^large\/file-0\.txt，/ }).count(), 0);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expectTreeFocus('file:large/file-0.txt');
  const firstLarge = tree.getByRole('treeitem', { name: /^large\/file-0\.txt，/ });
  assert.equal(await firstLarge.getAttribute('aria-setsize'), '6273');
  assert.equal(await firstLarge.getAttribute('aria-posinset'), '1');
  assert.equal(await firstLarge.getAttribute('aria-level'), '2');
  assert.equal(
    await firstLarge.evaluate((item) => item.parentElement?.getAttribute('role')),
    'group',
  );
  await tree.hover();
  await page.mouse.wheel(0, 100_000);
  await tree
    .getByRole('treeitem', { name: /^large\/file-31\d{2}\.txt，/ })
    .first()
    .waitFor();
  await expectTreeFocus('file:large/file-0.txt');
  assert.ok((await mountedFileCount()) < 80);
  assert.equal(await tree.locator('[role="treeitem"][tabindex="0"]').count(), 1);
  assert.equal(await detail.getByText('BRANCH COMPARISON', { exact: true }).isVisible(), true);
  await checkpoint('virtual-file-tree-middle');
  await page.keyboard.press('End');
  await expectTreeFocus('file:src/example.ts');
  assert.ok(await tree.evaluate((element) => element.scrollTop > 150_000));
  await page.keyboard.press('Home');
  await expectTreeFocus('directory:large/');
  assert.ok(await tree.evaluate((element) => element.scrollTop < 10));
  await searchButton.click();
  await searchField.fill('file-6272.txt');
  await searchOptions.getByText('file-6272.txt', { exact: true }).click();
  await release('workspaceChanges.detail');
  await detail
    .locator('.workspace-change-file-heading')
    .getByText('file-6272.txt', { exact: true })
    .waitFor();
  const tail = tree.getByRole('treeitem', { name: /^large\/file-6272\.txt，/ });
  await tail.waitFor();
  assert.equal(await tail.getAttribute('aria-selected'), 'true');
  assert.ok((await mountedFileCount()) < 80);
  await checkpoint('virtual-file-tree-tail-selection');
  const tailPosition = () =>
    list.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const selected = node.querySelector('[data-current]')!;
      return {
        header: selected.getBoundingClientRect().top - bounds.top,
        bodyVisible:
          bounds.bottom -
          selected.querySelector('.workspace-change-preview')!.getBoundingClientRect().top,
      };
    });
  await detail.screenshot({ path: join(artifact, 'review-branch-file.png') });
  const tailStart = await tailPosition();
  assert.ok(tailStart.bodyVisible > 100, JSON.stringify(tailStart));

  const context = list.locator('[data-index="6273"] .file-diff-fold').first();
  await context.click();
  await menu.focus();
  await list.evaluate((el) => (el.scrollTop = 32000));
  await context.waitFor({ state: 'detached' });
  // Evict the last file's cached body while leaving it expanded.
  for (let index = 1000; index < 1013; index++) {
    const toggle = list.locator(`[data-index="${index}"] .workspace-change-toggle`);
    await toggle.click();
    await release('workspaceChanges.detail');
    await toggle.locator('..').locator('..').locator('.file-diff').waitFor();
    await toggle.click();
  }
  await menu.focus();
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await release('workspaceChanges.detail');
  await context.waitFor();
  assert.equal(await context.getAttribute('aria-expanded'), 'true');
  await context.click();
  await list.locator('[data-index="6273"] .workspace-change-locate').click();
  await tail.click();
  await checkpoint('context-restored-after-scroll');
  const tailCounts = list.locator('[data-current] .workspace-change-line-counts');
  assert.ok(await list.evaluate((element) => element.scrollTop > 150000));
  assert.ok((await list.locator('li').count()) < 80);
  const readEvents = () =>
    page.evaluate(
      () =>
        window.fileDiffFixture
          .snapshot()
          .events.filter((event) => event === 'workspaceChanges.list').length,
    );
  const reads = await readEvents();
  await changeRow.evaluate((row) => {
    const frames: string[] = [];
    const sample = () => {
      frames.push(
        [...row.querySelectorAll('[data-delta]')].map((node) => node.textContent).join(''),
      );
      row.setAttribute('data-fixture-count-frames', JSON.stringify(frames));
    };
    new MutationObserver(sample).observe(row, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    sample();
  });
  await recheckOnFocus();
  await release('workspaceChanges.list');
  await pending('workspaceChanges.lineStats');
  await recheckOnFocus();
  await recheckOnFocus();
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), [
    '+1234567',
    '−98765',
  ]);
  assert.equal(await tailCounts.textContent(), '+100−20');
  assert.equal(await fileCount.textContent(), '6274 个文件');
  assert.equal(await tail.getAttribute('aria-selected'), 'true');
  assert.equal(await fileHeading.getByText('file-6272.txt', { exact: true }).isVisible(), true);
  await checkpoint('same-comparison-refresh-retains-verified-counts');
  await release('workspaceChanges.lineStats');
  await summaryTotals.getByText('+1234568', { exact: true }).waitFor();
  assert.equal(await tailCounts.textContent(), '+101−20');
  await release('workspaceChanges.detail');
  await detail.locator('.file-diff').waitFor();
  await checkpoint('same-comparison-refresh-replaces-counts');
  const frames = JSON.parse((await changeRow.getAttribute('data-fixture-count-frames')) ?? '[]');
  assert.deepEqual([...new Set(frames)], ['+1234567−98765', '+1234568−98765']);
  assert.equal(await readEvents(), reads + 1);

  await closeChanges.click();
  await workspace.waitFor({ state: 'hidden' });
  await changeRow.getByText('6274 个变更文件', { exact: true }).waitFor();
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), [
    '+1234568',
    '−98765',
  ]);
  await changeRow.click();
  await release('workspaceChanges.list');
  await pending('workspaceChanges.lineStats');
  await summaryTotals.getByText('+1234568', { exact: true }).waitFor();
  await checkpoint('reopening-retains-verified-counts');
  await closeChanges.click();
  await workspace.waitFor({ state: 'hidden' });
  await release('workspaceChanges.lineStats');
  await summaryTotals.getByText('+1234568', { exact: true }).waitFor();
  await checkpoint('summary-retains-full-totals-after-close');

  const client = page.locator('[data-fixture-session]');
  const originalSession = await client.getAttribute('data-fixture-session');
  assert.ok(originalSession);
  await changeRow.click();
  await release('workspaceChanges.list');
  await pending('workspaceChanges.lineStats');
  await summaryTotals.getByText('+1234568', { exact: true }).waitFor();
  const sourceTreeOffset = await tree.evaluate((element) => element.scrollTop);
  assert.ok(sourceTreeOffset > 0);
  await checkpoint('session-switch-source-stats-pending');

  await client.evaluate((element) => {
    const frames: string[] = [];
    const sample = () => {
      if (element.getAttribute('data-fixture-session') !== 'switch-target') return;
      const totals = element.querySelectorAll('.summary-change-row [data-delta]');
      frames.push([...totals].map((node) => node.textContent).join(''));
      element.setAttribute('data-fixture-switch-counts', JSON.stringify(frames));
    };
    new MutationObserver(sample).observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-fixture-session'],
    });
  });
  const priorCloses = await page.evaluate(
    () =>
      window.fileDiffFixture.snapshot().events.filter((event) => event === 'workspaceChanges.close')
        .length,
  );
  await page.evaluate(() => window.fileDiffFixture.switchSession('switch-target'));
  await workspace.waitFor({ state: 'hidden' });
  await changeRow.getByText('1 个变更文件', { exact: true }).waitFor();
  await summaryTotals.getByText('+9', { exact: true }).waitFor();
  await page.waitForFunction(
    (before) =>
      window.fileDiffFixture.snapshot().events.filter((event) => event === 'workspaceChanges.close')
        .length > before,
    priorCloses,
  );
  await changeRow.click();
  await pending('workspaceChanges.list');
  await release('workspaceChanges.lineStats');
  assert.equal(await tree.getByRole('treeitem').count(), 0);
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), ['+9', '−2']);
  await checkpoint('session-switch-discards-old-line-stats');

  await release('workspaceChanges.list');
  await tree.getByRole('treeitem', { name: /^target-only\.txt，/ }).waitFor();
  assert.deepEqual(await summaryTotals.locator('[data-delta]').allTextContents(), ['+9', '−2']);
  const switchFrames: string[] = JSON.parse(
    (await client.getAttribute('data-fixture-switch-counts')) ?? '[]',
  );
  assert.deepEqual([...new Set(switchFrames)], ['+9−2']);
  await checkpoint('session-switch-target-verified');

  const readsBeforeReturn = await readEvents();
  await client.evaluate((element, session) => {
    const samples = new Set<string>();
    const sample = () => {
      if (element.getAttribute('data-fixture-session') !== session) return;
      const pane = element.querySelector('.workspace-changes');
      if (!pane) return;
      const state = {
        tree: !!pane.querySelector('[role="tree"]'),
        busy: pane.matches('[aria-busy="true"]') || !!pane.querySelector('[aria-busy="true"]'),
        alert: !!pane.querySelector('[role="alert"]'),
        totals: [...element.querySelectorAll('.summary-change-row [data-delta]')].map(
          (node) => node.textContent,
        ),
      };
      samples.add(JSON.stringify(state));
      element.setAttribute('data-fixture-return-states', JSON.stringify([...samples]));
    };
    new MutationObserver(sample).observe(element, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-fixture-session', 'aria-busy'],
    });
  }, originalSession);
  await page.evaluate(
    (session) => window.fileDiffFixture.switchSession(session, true),
    originalSession,
  );
  await workspace.waitFor({ state: 'visible' });
  const previewSummary = page.locator('.summary-change-row');
  const previewTotals = previewSummary.locator('.summary-change-line-counts');
  await previewSummary.getByText('6274 个变更文件', { exact: true }).waitFor();
  await previewTotals.getByText('+1234568', { exact: true }).waitFor();
  assert.equal(await readEvents(), readsBeforeReturn);
  await workspace
    .locator('.workspace-change-range')
    .getByText('全部变更 · origin/feature-39', { exact: true })
    .waitFor();
  assert.equal(
    await workspace.locator('.workspace-change-files .dock-section-count').textContent(),
    '6274 个文件',
  );
  assert.deepEqual(await previewTotals.locator('[data-delta]').allTextContents(), [
    '+1234568',
    '−98765',
  ]);
  const previewTree = workspace.locator('.workspace-change-tree');
  assert.equal(
    await previewTree
      .locator('[data-tree-id="file:large/file-6272.txt"]')
      .getAttribute('aria-selected'),
    'true',
  );
  assert.ok((await previewTree.locator('[data-change-id]').count()) < 80);
  assert.ok(
    Math.abs((await previewTree.evaluate((element) => element.scrollTop)) - sourceTreeOffset) < 32,
  );
  await checkpoint('session-switch-original-cache-visible');
  await page.evaluate(() => window.fileDiffFixture.finishSwitch());
  await release('workspaceChanges.list');
  await pending('workspaceChanges.lineStats');
  assert.equal(await tail.getAttribute('aria-selected'), 'true');
  assert.equal(await summaryTotals.getByText('+1234568', { exact: true }).isVisible(), true);
  await release('workspaceChanges.lineStats');
  await pending('workspaceChanges.detail');
  await release('workspaceChanges.detail');
  await detail.locator('.file-diff').waitFor();
  await fileHeading.getByText('file-6272.txt', { exact: true }).waitFor();
  await checkpoint('session-switch-original-rechecked');
  const tailRestored = await tailPosition();
  assert.ok(
    tailRestored.bodyVisible > 100 && Math.abs(tailRestored.header - tailStart.header) < 2,
    JSON.stringify({ tailStart, tailRestored }),
  );
  const returnStates = JSON.parse(
    (await client.getAttribute('data-fixture-return-states')) ?? '[]',
  ).map((sample: string) => JSON.parse(sample));
  const recheckedTotals = await summaryTotals.locator('[data-delta]').allTextContents();
  assert.notDeepEqual(recheckedTotals, ['+1234568', '−98765']);
  assert.deepEqual(returnStates, [
    { tree: true, busy: false, alert: false, totals: ['+1234568', '−98765'] },
    { tree: true, busy: false, alert: false, totals: recheckedTotals },
  ]);
  writeFileSync(
    join(artifact, 'report.json'),
    JSON.stringify(
      { browser: browser.version(), passed: true, stages, returnStates, errors },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  server.stop(true);
}
