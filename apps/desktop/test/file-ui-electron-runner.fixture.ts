import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { _electron } from 'playwright';
import { build } from 'vite';
import type {} from './file-ui-electron.fixture';

const repository = resolve(import.meta.dir, '../../..');
const cache = join(repository, '.cache');
mkdirSync(cache, { recursive: true });
const root = mkdtempSync(join(cache, 'file-ui-electron-'));
await build({
  root: resolve(import.meta.dir, '..'),
  configFile: false,
  envFile: false,
  plugins: [react(), tailwindcss()],
  base: './',
  logLevel: 'error',
  define: { __KITE_DESKTOP_TEST_DIAGNOSTICS__: 'false', 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: join(root, 'dist'),
    emptyOutDir: false,
    lib: {
      entry: join(import.meta.dir, 'file-ui-electron.fixture.tsx'),
      formats: ['es'],
      fileName: 'fixture',
      cssFileName: 'fixture',
    },
  },
});
await Bun.write(
  join(root, 'dist/index.html'),
  '<html><head><meta charset="utf-8"><title>Isolated Electron synthetic file UI</title><link rel="stylesheet" href="./fixture.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="./fixture.js"></script></body></html>',
);
await Bun.write(
  join(root, 'main.cjs'),
  `const {app,BrowserWindow}=require('electron');app.whenReady().then(()=>{const window=new BrowserWindow({width:1200,height:850,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});window.loadFile(${JSON.stringify(join(root, 'dist/index.html'))});});app.on('window-all-closed',()=>app.quit());`,
);
const require = createRequire(import.meta.url);
const env = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
);
for (const name of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH', 'BUN_OPTIONS'])
  delete env[name];
const app = await _electron.launch({
  executablePath: require('electron'),
  args: [join(root, 'main.cjs'), `--user-data-dir=${join(root, 'electron-data')}`],
  env,
  cwd: repository,
});
const stages: unknown[] = [];
const errors: string[] = [];
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForFunction(() => !!window.fileUiFixture);
  const checkpoint = async (stage: string) => {
    await page.waitForTimeout(300);
    const file = join(root, `${stage}.png`);
    const tools = stage.startsWith('tools-')
      ? await page.locator('[data-file-ui-fixture]').boundingBox()
      : null;
    await page.screenshot({
      path: file,
      ...(tools
        ? {
            clip: {
              x: tools.x - 20,
              y: tools.y - 14,
              width: Math.min(tools.width, 400) + 40,
              height: tools.height + 28,
            },
          }
        : {}),
    });
    const state = await page.evaluate(() => {
      const fixture = window.fileUiFixture.snapshot();
      return {
        fixture,
        text: document.querySelector('[data-file-ui-fixture]')?.textContent?.slice(0, 300),
        buttons: [...document.querySelectorAll('[data-file-ui-fixture] button')].map((x) => ({
          text: x.textContent,
          label: x.getAttribute('aria-label'),
          expanded: x.getAttribute('aria-expanded'),
        })),
        readers: [...document.querySelectorAll('.file-diff')].map((x) => ({
          rect: x.getBoundingClientRect().toJSON(),
          rows: x.querySelectorAll('.diff-output > *').length,
        })),
      };
    });
    stages.push({ stage, file, state });
    console.log(JSON.stringify({ stage, file, state }));
  };
  const select = async (next: Parameters<typeof window.fileUiFixture.select>[0]) => {
    await page.evaluate((next) => window.fileUiFixture.select(next), next);
    await page.waitForTimeout(100);
  };
  const fixture = page.locator('[data-file-ui-fixture]');
  for (const kind of ['edit', 'write'] as const) {
    await select(`running-${kind}`);
    const file = fixture.getByRole('button', { name: 'src/desktop-reasoning-turns.test.tsx' });
    const original = await file.elementHandle();
    const before = await original!.boundingBox();
    await checkpoint(`running-${kind}`);
    await select(`completed-${kind}`);
    assert.equal(await original!.evaluate((node) => node.isConnected), true);
    assert.equal(await fixture.locator('.file-diff, [aria-expanded]').count(), 0);
    assert.equal(
      await fixture.locator('.tool-edit-heading .tool-label').textContent(),
      kind === 'edit' ? '已编辑' : '已写入',
    );
    const after = await original!.boundingBox();
    assert.equal(after?.y, before?.y);
    if (kind === 'edit') assert.equal(after?.x, before?.x);
    assert.equal(after?.height, before?.height);
    await file.click();
    assert.ok(
      (await page.evaluate(() => window.fileUiFixture.snapshot())).events.includes(
        'editor:src/desktop-reasoning-turns.test.tsx',
      ),
    );
    await checkpoint(`completed-${kind}`);
    await select(`failed-${kind}`);
    await fixture.locator('button.tool-activity-summary').click();
    await fixture.getByText('synthetic operation failed', { exact: true }).waitFor();
    if (kind === 'edit')
      assert.equal(
        await fixture.locator('.tool-activity-summary .tool-label').textContent(),
        '编辑失败',
      );
    await checkpoint(`failed-${kind}`);
  }
  await select('running-tools');
  await page.mouse.move(20, 20);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  const scenarios = [
    {
      id: 'read',
      labels: ['读取文件', '已读取文件'],
      targets: ['src/desktop-reasoning-turns.test.tsx', 'src/desktop-reasoning-turns.test.tsx'],
      selector: 'button.file-link',
    },
    {
      id: 'plan',
      labels: ['写入方案', '已写入方案'],
      targets: ['交付检查方案', 'plan-v1.md'],
      selector: 'button.file-link',
    },
    {
      id: 'web-single',
      labels: ['读取网页', '已查询'],
      targets: ['example.test/guide', 'example.test/guide'],
      selector: '.tool-activity-summary',
    },
    {
      id: 'web',
      labels: ['读取网页', '已读取 2/3 页'],
      targets: ['多个页面'],
      selector: 'button.tool-activity-summary',
    },
    {
      id: 'agent',
      labels: ['向【交付复核】发送消息', '向【交付复核】发送消息'],
      selector: 'button.tool-activity-summary',
    },
  ];
  const checkTargetGap = async (
    label: ReturnType<typeof fixture.locator>,
    target: ReturnType<typeof fixture.locator>,
  ) => {
    const [titleBox, targetBox] = await Promise.all([label.boundingBox(), target.boundingBox()]);
    assert.ok(titleBox && targetBox);
    assert.equal(targetBox.x - (titleBox.x + titleBox.width), 6);
  };
  const rows = await Promise.all(
    scenarios.map(async (scenario) => {
      const row = fixture.locator(`[data-operation="${scenario.id}"]`);
      const button = row.locator(scenario.selector);
      const label = row.locator('.tool-label');
      const target = row.locator('.tool-step-target');
      const interactive = scenario.selector.startsWith('button');
      await label.waitFor();
      assert.equal(await label.textContent(), scenario.labels[0]);
      if (interactive) assert.equal(await button.isDisabled(), true);
      if (scenario.targets) {
        assert.equal(await target.textContent(), scenario.targets[0]);
        await checkTargetGap(label, target);
      }
      return {
        ...scenario,
        row,
        button,
        label,
        target,
        interactive,
        element: (await button.elementHandle())!,
        heading: (await label.elementHandle())!,
        icon: (await row.locator('svg').first().elementHandle())!,
        box: await row.boundingBox(),
      };
    }),
  );
  await checkpoint('tools-running');
  await select('completed-tools');
  for (const row of rows) {
    assert.equal(await row.element.evaluate((node) => node.isConnected), true);
    assert.equal(await row.heading.evaluate((node) => node.isConnected), true);
    assert.equal(await row.icon.evaluate((node) => node.isConnected), true);
    assert.equal(await row.label.textContent(), row.labels[1]);
    if (row.interactive) assert.equal(await row.button.isEnabled(), true);
    assert.equal((await row.row.boundingBox())?.y, row.box?.y);
    if (row.targets?.[1]) {
      assert.equal(await row.target.textContent(), row.targets[1]);
      await checkTargetGap(row.label, row.target);
    } else {
      assert.equal(await row.target.count(), 0);
    }
  }
  await checkpoint('tools-completed');
  await rows[0]!.button.click();
  await rows[1]!.button.click();
  await rows[3]!.button.click();
  await rows[3]!.row.getByText('读取失败（HTTP 404）', { exact: true }).waitFor();
  await rows[4]!.button.click();
  await rows[4]!.row.getByText('复核交付清单。', { exact: true }).waitFor();
  await rows[4]!.row.getByRole('button', { name: '查看子 Agent 详情：交付复核' }).click();
  const completedEvents = (await page.evaluate(() => window.fileUiFixture.snapshot())).events;
  assert.deepEqual(completedEvents.slice(-3), [
    'read:src/desktop-reasoning-turns.test.tsx',
    'plan:plan-v1.md',
    'child:next-work',
  ]);
  await select('completed-edit');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 750));
  await checkpoint('narrow-edit');
  assert.deepEqual(errors, []);
  writeFileSync(
    join(root, 'report.json'),
    JSON.stringify(
      {
        passed: true,
        root,
        kind: 'real Electron BrowserWindow; synthetic provider and bridge; production components and CSS',
        stages,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ passed: true, root }));
} catch (error) {
  const page = await app.firstWindow();
  await page.screenshot({ path: join(root, 'failed.png') });
  writeFileSync(
    join(root, 'report.json'),
    JSON.stringify({ passed: false, error: String(error), root, stages, errors }, null, 2),
  );
  throw error;
} finally {
  await app.close();
}
